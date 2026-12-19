/**
 * dsh-rules-commands — Host half.
 *
 * Registers the stored custom commands with DSH's official human-command
 * registry (`ctx.commands`) and exposes a small authenticated HTTP API under
 * `/dsh-rules-commands/api` for the rules & commands panel in the Web GUI.
 *
 * Standalone plugin: it registers its own sidebar entry and main page through
 * DSH's official slots and depends only on DSH services.
 */
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as core from './lib/core.js';

export const name = 'rules-commands';
export const inject = ['commands', 'webServer'];

/** Same-origin, authenticated API prefix. `webServer` routes default to auth: required. */
export const API_PREFIX = '/dsh-rules-commands/api';

const MAX_BODY_BYTES = 512 * 1024;
const INPUT_HINT = '可带参数：$ARGUMENTS 表示全部参数，$1…$9 表示按空格分隔的第 N 个参数';
const POST_ROUTES = new Set([
  '/rules/save',
  '/rules/toggle',
  '/rules/delete',
  '/commands/save',
  '/commands/toggle',
  '/commands/delete',
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (status, message) => {
      if (settled) return;
      settled = true;
      reject(new HttpError(status, message));
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        fail(413, '请求体过大（上限 512 KB）。');
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        reject(new HttpError(400, '请求体为空。'));
        return;
      }
      let parsed;
      try { parsed = JSON.parse(text); } catch {
        reject(new HttpError(400, '请求体不是有效的 JSON。'));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(new HttpError(400, '请求体必须是一个 JSON 对象。'));
        return;
      }
      resolve(parsed);
    });
    req.on('error', (error) => fail(400, `读取请求失败：${errorText(error)}`));
  });
}

/** Same-origin guard for state-changing POSTs (auth itself is enforced by DSH webServer). */
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string' && site === 'cross-site') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || origin === '' || origin === 'null') return false;
  try {
    const parsed = new URL(origin);
    const host = req.headers.host;
    return typeof host !== 'string' || parsed.host === host;
  } catch {
    return false;
  }
}

function resolveHome(config) {
  if (config && typeof config === 'object' && typeof config.dshHome === 'string' && config.dshHome.trim() !== '') {
    return config.dshHome;
  }
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== '') return process.env.DSH_HOME;
  return join(homedir(), '.dsh');
}

function signatureOf(command) {
  return JSON.stringify([command.name, command.description, command.template]);
}

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx, config = {}) {
  let store;
  try {
    store = core.createStore(resolveHome(config));
  } catch (error) {
    ctx.logger?.warn?.('[dsh-rules-commands] cannot resolve DSH home: %s', errorText(error));
    throw error;
  }

  /** name → { dispose, signature } for commands this instance registered. */
  const registered = new Map();
  /** name → registration error message for enabled commands that failed to register. */
  const failures = new Map();
  /** Non-empty when the stored command list cannot be read. */
  let loadProblem = '';

  const handlerFor = (command) => (invocation) => {
    const rendered = core.renderCommandTemplate(command.template, invocation.rawInput ?? '', command.name);
    if (!rendered.ok) return { kind: 'error', text: rendered.error };
    if (!invocation.agent || typeof invocation.agent.followup !== 'function') {
      return { kind: 'error', text: '当前宿主不支持向会话发送消息，无法执行自定义命令。' };
    }
    try {
      invocation.agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: rendered.text }],
        source: { kind: 'user' },
      });
    } catch (error) {
      return { kind: 'error', text: `发送自定义命令 /${command.name} 失败：${errorText(error)}` };
    }
    return { kind: 'success', text: `已发送自定义命令 /${command.name} 给当前会话。` };
  };

  const unregisterAll = () => {
    for (const [, entry] of registered) {
      try { entry.dispose(); } catch { /* already disposed by plugin teardown */ }
    }
    registered.clear();
    failures.clear();
  };

  /**
   * Reconcile the live registrations with commands.json. Unchanged commands
   * stay registered; changed/removed/disabled ones are unregistered first, then
   * new ones are registered. A conflict with another plugin is recorded in
   * `failures` instead of breaking this plugin.
   */
  const refreshCommands = () => {
    let list;
    try {
      list = core.readCommands(store);
    } catch (error) {
      loadProblem = errorText(error);
      return;
    }
    loadProblem = '';
    const desired = new Map();
    for (const command of list) {
      if (command.enabled) desired.set(command.name, command);
    }
    for (const [commandName, entry] of [...registered]) {
      const target = desired.get(commandName);
      if (target === undefined || signatureOf(target) !== entry.signature) {
        try { entry.dispose(); } catch { /* disposal must not block reconciliation */ }
        registered.delete(commandName);
      }
    }
    failures.clear();
    for (const [commandName, command] of desired) {
      if (registered.has(commandName)) continue;
      try {
        const dispose = ctx.commands.register({
          name: command.name,
          description: command.description,
          input: { hint: INPUT_HINT },
          handler: handlerFor(command),
        });
        registered.set(commandName, { dispose, signature: signatureOf(command) });
      } catch (error) {
        failures.set(commandName, errorText(error));
      }
    }
    if (failures.size > 0) {
      ctx.logger?.warn?.(
        '[dsh-rules-commands] %d custom command(s) failed to register: %s',
        failures.size,
        [...failures.keys()].join(', '),
      );
    }
  };

  /** All global commands from DSH and other plugins, excluding names this store owns. */
  const listOtherCommands = (ownNames) => {
    try {
      const list = ctx.commands.list(undefined);
      if (!Array.isArray(list)) return [];
      return list
        .filter((descriptor) => descriptor && typeof descriptor.name === 'string' && !ownNames.has(descriptor.name))
        .map((descriptor) => ({
          name: descriptor.name,
          description: typeof descriptor.description === 'string' ? descriptor.description : '',
          hint: descriptor.input && typeof descriptor.input.hint === 'string' ? descriptor.input.hint : '',
        }));
    } catch {
      return [];
    }
  };

  const snapshot = () => {
    const base = core.snapshot(store);
    const own = new Set(base.commands.map((command) => command.name));
    return {
      ...base,
      commands: base.commands.map((command) => ({
        ...command,
        registered: registered.has(command.name),
        registrationError: failures.get(command.name) || '',
      })),
      runtime: {
        registered: [...registered.keys()].sort(),
        failures: Object.fromEntries(failures),
        otherCommands: listOtherCommands(own),
        loadProblem,
      },
    };
  };

  /** Is `commandName` held by DSH or another plugin (not by this instance)? */
  const externalConflict = (commandName) => {
    if (registered.has(commandName)) return null;
    try {
      const existing = ctx.commands.find(undefined, commandName);
      if (existing !== undefined) return `命令 /${commandName} 已被系统或其他插件占用，请换一个名字。`;
    } catch { /* rely on register() error handling */ }
    return null;
  };

  /** Restore the previous stored command list after a failed registration. */
  const rollbackCommands = (previous, loggerMessage) => {
    try {
      core.writeCommands(store, previous);
      refreshCommands();
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-rules-commands] ${loggerMessage}: %s`, errorText(error));
    }
  };

  /** Handle one API request. */
  const handleRequest = async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      if (!parsed.pathname.startsWith(API_PREFIX)) {
        sendJson(res, 404, { ok: false, error: '接口不存在。' });
        return;
      }
      let route = parsed.pathname.slice(API_PREFIX.length);
      while (route.length > 1 && route.endsWith('/')) route = route.slice(0, -1);

      if (route === '/state') {
        if (method !== 'GET') {
          res.setHeader('allow', 'GET');
          sendJson(res, 405, { ok: false, error: '该接口只支持 GET。' });
          return;
        }
        sendJson(res, 200, { ok: true, ...snapshot() });
        return;
      }

      if (!POST_ROUTES.has(route)) {
        sendJson(res, 404, { ok: false, error: '接口不存在。' });
        return;
      }
      if (method !== 'POST') {
        res.setHeader('allow', 'POST');
        sendJson(res, 405, { ok: false, error: '该接口只支持 POST。' });
        return;
      }
      if (!sameOrigin(req)) {
        sendJson(res, 403, { ok: false, error: '跨源请求已被拒绝。' });
        return;
      }
      const body = await readJsonBody(req);

      if (route === '/rules/save') {
        const result = core.saveRule(store, body);
        const message = result.created ? `规则「${result.rule.title}」已保存。` : `规则「${result.rule.title}」已更新。`;
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/rules/toggle') {
        const result = core.toggleRule(store, body.id, body.enabled);
        const message = result.rule.enabled
          ? `已启用规则「${result.rule.title}」，它已写回 AGENTS.md。`
          : `已禁用规则「${result.rule.title}」，它已从 AGENTS.md 移除，但内容保留在规则库中。`;
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/rules/delete') {
        const result = core.deleteRule(store, body.id);
        sendJson(res, 200, { ok: true, message: `已删除规则「${result.rule.title}」。`, ...snapshot() });
        return;
      }
      if (route === '/commands/save') {
        const previous = core.readCommands(store);
        const existing = typeof body.id === 'string' ? previous.find((item) => item.id === body.id) : undefined;
        const enabledWanted = typeof body.enabled === 'boolean' ? body.enabled : existing ? existing.enabled : true;
        const rawName = typeof body.name === 'string' ? body.name.trim().replace(/^\//u, '') : '';
        if (enabledWanted && rawName !== '') {
          const conflict = externalConflict(rawName);
          if (conflict !== null) {
            sendJson(res, 409, { ok: false, error: conflict });
            return;
          }
        }
        const saved = core.saveCommand(store, body);
        const command = saved.command;
        refreshCommands();
        if (command.enabled && (failures.has(command.name) || !registered.has(command.name))) {
          const reason = failures.get(command.name) || '命令未能注册';
          rollbackCommands(previous, 'could not restore commands after a registration conflict');
          sendJson(res, 409, { ok: false, error: `命令 /${command.name} 无法注册：${reason}` });
          return;
        }
        let message = `命令 /${command.name} 已${saved.created ? '创建' : '更新'}`;
        message += command.enabled
          ? `并生效，在输入框输入 /${command.name} 即可使用。`
          : '；当前为禁用状态，尚未注册。';
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/commands/toggle') {
        const previous = core.readCommands(store);
        const target = typeof body.id === 'string' ? previous.find((item) => item.id === body.id) : undefined;
        if (target !== undefined && body.enabled === true) {
          const conflict = externalConflict(target.name);
          if (conflict !== null) {
            sendJson(res, 409, { ok: false, error: conflict });
            return;
          }
        }
        const toggled = core.toggleCommand(store, body.id, body.enabled);
        refreshCommands();
        const command = toggled.command;
        if (command.enabled && (failures.has(command.name) || !registered.has(command.name))) {
          const reason = failures.get(command.name) || '命令未能注册';
          rollbackCommands(previous, 'could not restore commands after a failed enable');
          sendJson(res, 409, { ok: false, error: `无法启用 /${command.name}：${reason}` });
          return;
        }
        const message = command.enabled
          ? `命令 /${command.name} 已启用，现在可在输入框输入 /${command.name} 使用。`
          : `命令 /${command.name} 已禁用，它不再出现在 / 菜单中，但内容保留。`;
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/commands/delete') {
        const result = core.deleteCommand(store, body.id);
        refreshCommands();
        sendJson(res, 200, { ok: true, message: `命令 /${result.command.name} 已删除，并从可用命令中移除。`, ...snapshot() });
        return;
      }
      sendJson(res, 404, { ok: false, error: '接口不存在。' });
    } catch (error) {
      if (error instanceof core.UserError) {
        sendJson(res, 400, { ok: false, error: error.message });
        return;
      }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { ok: false, error: error.message });
        return;
      }
      ctx.logger?.warn?.('[dsh-rules-commands] request failed: %s', errorText(error));
      sendJson(res, 500, { ok: false, error: `操作失败：${errorText(error)}` });
    }
  };

  ctx.effect(() => {
    refreshCommands();
    return () => { unregisterAll(); };
  }, 'rules-commands: command registration');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: (req, res) => handleRequest(req, res),
  }), 'rules-commands: web api');
}
