/**
 * dsh-rules-commands — Host half.
 *
 * Registers stored custom commands with DSH's official human-command registry
 * (`ctx.commands`) and exposes a small authenticated HTTP API under
 * `/dsh-rules-commands/api` for the rules & commands panel in the Web GUI.
 *
 * Two kinds of scopes exist:
 *   - global (`scope: "global"`): rules live in $DSH_HOME/AGENTS.md and commands
 *     are registered globally with `ctx.commands.register()`.
 *   - DSH workspaces: discovered automatically from the official
 *     `workspaceRegistry` service in the registry's durable display order; this
 *     plugin stores no directory list of its own. For each workspace, rules live
 *     in <workspace>/AGENTS.md as a managed block, and enabled commands are
 *     registered ONLY through `agent.ctx.inject(['commands'], …)` for live
 *     agents whose DSH working directory is inside a currently registered
 *     workspace. Registrations are recomputed on agent creation,
 *     working-directory changes (`workspace-root/change` session events),
 *     configuration changes, and every `/state` read (used by the panel's
 *     mount/manual/periodic refresh to pick up workspace list/order changes).
 *
 * Directory command registrations use DSH's documented per-agent scope layer,
 * so they are visible in that agent's `/` menu and shadows a same-name global
 * command only for that agent. Nothing is registered globally for them.
 *
 * Standalone plugin: it registers its own sidebar entry and main page through
 * DSH's official slots and depends only on DSH services.
 *
 * It can also discover hand-written rules and commands kept by other AI coding
 * tools (see lib/importer.js). Newly discovered sources are imported once per
 * scope into this plugin's own stores; DSH-native instruction files are marked
 * as already loaded and never copied again.
 */
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import * as core from './lib/core.js';
import * as importer from './lib/importer.js';

export const name = 'rules-commands';
export const inject = ['commands', 'webServer', 'agents', 'workingDirectory'];

/** Same-origin, authenticated API prefix. `webServer` routes default to auth: required. */
export const API_PREFIX = '/dsh-rules-commands/api';

const SCOPE_GLOBAL = 'global';
const MAX_BODY_BYTES = 512 * 1024;
const INPUT_HINT = '可带参数：$ARGUMENTS 表示全部参数，$1…$9 表示按空格分隔的第 N 个参数';
const POST_ROUTES = new Set([
  '/rules/save',
  '/rules/toggle',
  '/rules/delete',
  '/commands/save',
  '/commands/toggle',
  '/commands/delete',
  '/imports/scan',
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

/** Home directory scanned for user-level external rules and commands (configurable for tests). */
function resolveUserHome(config) {
  if (config && typeof config === 'object' && typeof config.userHome === 'string' && config.userHome.trim() !== '') {
    return resolve(config.userHome);
  }
  return homedir();
}

/** Shared agents home whose AGENTS.md DSH loads natively alongside $DSH_HOME/AGENTS.md. */
function resolveAgentsHome(config, userHome) {
  if (config && typeof config === 'object' && typeof config.agentsHome === 'string' && config.agentsHome.trim() !== '') {
    return resolve(config.agentsHome);
  }
  if (typeof process.env.DSH_AGENTS_HOME === 'string' && process.env.DSH_AGENTS_HOME.trim() !== '') return process.env.DSH_AGENTS_HOME;
  return join(userHome, '.agents');
}

function signatureOf(command) {
  return JSON.stringify([command.name, command.description, command.template]);
}

/** Signature including the owning workspace, so moving between workspaces re-registers the handler. */
function scopedSignatureOf(workspaceId, command) {
  return JSON.stringify([workspaceId, command.name, command.description, command.template]);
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
  const userHome = resolveUserHome(config);
  const agentsHome = resolveAgentsHome(config, userHome);
  /** scopeId → summary of the latest import scan (per-scope counts and issues). */
  const importSummaries = new Map();
  /** scopeId → message when the latest automatic import scan failed for that scope. */
  const importErrors = new Map();

  /** Global registrations: name → { dispose, signature }. */
  const registered = new Map();
  /** Global failures: name → registration error message for enabled global commands that failed to register. */
  const failures = new Map();
  /** Non-empty when the global stored command list cannot be read. */
  let loadProblem = '';

  /**
   * Live agents this plugin attached scoped registrations to.
   * agent → {
   *   scope: the injected child context with `commands` bound to this agent's scope,
   *   fiber: the inject fiber (disposing it removes every scoped registration),
   *   registered: Map<name, { dispose, signature, workspaceId }>,
   *   failures: Map<name, message>,
   *   workspaceId: id of the registered workspace owning this agent's cwd, or null,
   *   disposed: boolean,
   * }
   */
  const agentStates = new Map();

  /** Current DSH working directory of an agent (recorded session cwd when the service is unavailable). */
  const cwdOf = (agent) => {
    if (!agent || !agent.session) return '';
    try {
      const service = ctx.workingDirectory;
      if (service && typeof service.get === 'function') {
        const value = service.get(agent.session);
        if (typeof value === 'string' && value !== '') return value;
      }
    } catch { /* fall back to the session header below */ }
    try {
      const header = agent.session.header;
      if (header && typeof header.cwd === 'string') return header.cwd;
    } catch { /* no usable cwd */ }
    return '';
  };

  /**
   * DSH's registered workspaces in the registry's durable display order.
   * `workspaceRegistry` is an optional service; read it on demand so workspace
   * additions, removals, renames and reordering are reflected without any
   * plugin-side directory list or saved order.
   */
  const readWorkspaces = () => {
    let registry = null;
    try {
      if (typeof ctx.get === 'function') registry = ctx.get('workspaceRegistry');
      if (!registry && ctx.workspaceRegistry === undefined) return [];
      if (!registry) registry = ctx.workspaceRegistry;
    } catch { return []; }
    if (!registry || typeof registry.list !== 'function') return [];
    let records;
    try {
      records = registry.list();
    } catch (error) {
      ctx.logger?.warn?.('[dsh-rules-commands] cannot read workspaceRegistry.list(): %s', errorText(error));
      return [];
    }
    if (!Array.isArray(records)) return [];
    const seen = new Set();
    const workspaces = [];
    for (const record of records) {
      if (!record || typeof record !== 'object') continue;
      if (typeof record.path !== 'string' || record.path.trim() === '') continue;
      let canonical;
      try { canonical = resolve(record.path); } catch { continue; }
      const pathKey = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
      if (seen.has(pathKey)) continue;
      seen.add(pathKey);
      const title = typeof record.title === 'string' ? record.title.trim() : '';
      const id = typeof record.id === 'string' && record.id !== '' ? record.id : canonical;
      workspaces.push({ id, path: canonical, name: title || core.directoryLabel(canonical) });
    }
    return workspaces;
  };

  /** Import records + latest scan summary for one scope, safe to attach to a snapshot. */
  const importsViewFor = (targetStore, scopeId, rules, commands) => {
    let records = [];
    let loadProblem = '';
    try {
      records = importer.describeImportRecords(importer.readImportRecords(targetStore), rules, commands);
    } catch (error) {
      loadProblem = errorText(error);
    }
    const scanProblem = importErrors.get(scopeId) || '';
    if (scanProblem !== '') loadProblem = loadProblem === '' ? scanProblem : `${scanProblem}\n${loadProblem}`;
    const summary = importSummaries.get(scopeId) || null;
    return {
      records,
      summary: summary === null ? null : { ...summary, issues: summary.issues.map((issue) => ({ ...issue })) },
      loadProblem,
    };
  };

  const handlerFor = (command, workspace = null) => (invocation) => {
    if (workspace !== null) {
      // Defence in depth: even if a registration outlives a cwd change or a
      // workspace removal by a tick, a workspace command never fires outside
      // sessions whose cwd is inside that currently registered workspace.
      let current = null;
      try {
        current = core.matchWorkspaceScope(readWorkspaces(), cwdOf(invocation.agent));
      } catch { current = null; }
      if (current === null || current.id !== workspace.id) {
        return {
          kind: 'error',
          text: `命令 /${command.name} 仅在已注册工作区「${workspace.name}」（${workspace.path}）下的会话中可用。`,
        };
      }
    }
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
   * Reconcile the GLOBAL live registrations with the global commands.json.
   * Unchanged commands stay registered; changed/removed/disabled ones are
   * unregistered first, then new ones are registered. A conflict with another
   * plugin is recorded in `failures` instead of breaking this plugin.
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

  /**
   * Recompute ONE agent's workspace-scoped registrations from its current
   * working directory and the currently registered DSH workspaces. Runs on
   * agent creation, `workspace-root/change`, configuration changes, and state
   * refreshes (which are how workspace list/order changes are picked up).
   */
  const reconcileAgent = (agent) => {
    const state = agentStates.get(agent);
    if (!state || state.disposed || !state.scope) return;
    let workspace = null;
    let desired = new Map();
    try {
      const workspaces = readWorkspaces();
      workspace = core.matchWorkspaceScope(workspaces, cwdOf(agent));
      if (workspace !== null) {
        const workspaceStore = core.createWorkspaceStore(store, workspace);
        const list = core.readCommands(workspaceStore);
        for (const command of list) {
          if (!command.enabled) continue;
          desired.set(command.name, {
            command,
            workspace,
            signature: scopedSignatureOf(workspace.id, command),
          });
        }
      }
    } catch (error) {
      // Unreadable configuration: expose no stale workspace commands for this agent.
      workspace = null;
      desired = new Map();
      ctx.logger?.warn?.('[dsh-rules-commands] cannot resolve workspace commands: %s', errorText(error));
    }
    state.workspaceId = workspace === null ? null : workspace.id;
    for (const [commandName, entry] of [...state.registered]) {
      const target = desired.get(commandName);
      if (target === undefined || target.signature !== entry.signature) {
        try { entry.dispose(); } catch { /* disposal must not block reconciliation */ }
        state.registered.delete(commandName);
      }
    }
    state.failures.clear();
    for (const [commandName, target] of desired) {
      if (state.registered.has(commandName)) continue;
      try {
        // `state.scope` is a child of `agent.ctx` that injected `commands`:
        // registering through it creates a DSH layer scoped to exactly this agent.
        const definition = {
          name: target.command.name,
          description: target.command.description,
          input: { hint: INPUT_HINT },
          handler: handlerFor(target.command, target.workspace),
        };
        const dispose = state.scope.commands.register(definition);
        state.registered.set(commandName, {
          dispose,
          signature: target.signature,
          workspaceId: target.workspace.id,
        });
      } catch (error) {
        state.failures.set(commandName, errorText(error));
      }
    }
    if (state.failures.size > 0) {
      ctx.logger?.warn?.(
        '[dsh-rules-commands] %d workspace-scoped command(s) failed to register for a session in %s: %s',
        state.failures.size,
        workspace ? workspace.path : '(none)',
        [...state.failures.keys()].join(', '),
      );
    }
  };

  /** Re-register global and every per-agent scoped command against the current stores. */
  const refreshAll = () => {
    refreshCommands();
    for (const agent of [...agentStates.keys()]) reconcileAgent(agent);
  };

  /** Attach a per-agent inject fiber to a live agent. Its callback runs once `commands` is ready. */
  const bindAgent = (agent) => {
    if (!agent) return;
    if (agentStates.has(agent)) {
      reconcileAgent(agent);
      return;
    }
    let inject = null;
    try { inject = agent.ctx && typeof agent.ctx.inject === 'function' ? agent.ctx.inject.bind(agent.ctx) : null; } catch { inject = null; }
    if (inject === null) return;
    const state = {
      agent,
      scope: null,
      fiber: null,
      registered: new Map(),
      failures: new Map(),
      workspaceId: null,
      disposed: false,
    };
    agentStates.set(agent, state);
    try {
      const fiber = inject(['commands'], (scope) => {
        if (agentStates.get(agent) !== state || state.disposed) return;
        state.scope = scope;
        reconcileAgent(agent);
      });
      state.fiber = fiber;
    } catch (error) {
      agentStates.delete(agent);
      ctx.logger?.warn?.('[dsh-rules-commands] cannot attach workspace-scoped commands to an agent: %s', errorText(error));
    }
  };

  const unbindAgent = (agent) => {
    const state = agentStates.get(agent);
    if (!state) return;
    agentStates.delete(agent);
    state.disposed = true;
    for (const [, entry] of [...state.registered]) {
      try { entry.dispose(); } catch { /* owner may already be disposing */ }
    }
    state.registered.clear();
    state.failures.clear();
    state.scope = null;
    state.workspaceId = null;
    const fiber = state.fiber;
    state.fiber = null;
    if (fiber && typeof fiber.dispose === 'function') {
      try {
        const outcome = fiber.dispose();
        if (outcome && typeof outcome.catch === 'function') {
          outcome.catch((error) => ctx.logger?.warn?.('[dsh-rules-commands] agent scope cleanup failed: %s', errorText(error)));
        }
      } catch (error) {
        ctx.logger?.warn?.('[dsh-rules-commands] agent scope cleanup failed: %s', errorText(error));
      }
    }
  };

  const findAgentForSession = (session) => {
    if (!session) return null;
    try {
      if (ctx.agents && typeof ctx.agents.get === 'function') {
        const viaRegistry = ctx.agents.get(session.id);
        if (viaRegistry && agentStates.has(viaRegistry)) return viaRegistry;
      }
    } catch { /* fall back to the live states below */ }
    for (const [agent, state] of agentStates) {
      if (state.agent && state.agent.session === session) return agent;
    }
    return null;
  };

  /** Registration failures of workspace commands aggregated across agents currently inside that workspace. */
  const failuresForWorkspace = (workspaceId) => {
    const out = {};
    for (const state of agentStates.values()) {
      if (state.workspaceId !== workspaceId) continue;
      for (const [name, message] of state.failures) out[name] = message;
    }
    return out;
  };

  /** Names owned by DSH or other plugins in the global layer, excluding commands stored by this plugin. */
  const reservedGlobalCommandNames = (targetStore) => {
    let own = new Set();
    try { own = new Set(core.readCommands(targetStore).map((command) => command.name)); } catch { /* reported by the importer */ }
    const reserved = new Set();
    try {
      const list = ctx.commands.list(undefined);
      if (Array.isArray(list)) {
        for (const descriptor of list) {
          if (descriptor && typeof descriptor.name === 'string' && descriptor.name !== '' && !own.has(descriptor.name)) {
            reserved.add(descriptor.name);
          }
        }
      }
    } catch { /* no list access: register()-time failure handling still protects the store */ }
    return reserved;
  };

  /**
   * Import newly discovered external sources into one scope and reconcile the
   * live registrations. An imported command that fails its first registration
   * is rolled back to disabled and marked with review reason "registration".
   */
  const importIntoScope = (target, reason) => {
    const reserved = target.workspace === null ? reservedGlobalCommandNames(target.store) : undefined;
    const result = importer.importExternalSources(target.store, {
      userHome,
      dshHome: store.home,
      agentsHome,
      ...(target.workspace === null ? {} : { workspacePath: target.workspace.path }),
      ...(reserved === undefined ? {} : { reservedCommandNames: reserved }),
    });
    if (result.changed) refreshAll();
    let summary = result.summary;
    const failed = [];
    try {
      const commands = core.readCommands(target.store);
      for (const record of result.records) {
        if (record.kind !== 'command' || record.status !== 'imported') continue;
        const command = commands.find((item) => item.id === record.targetId);
        if (command === undefined || !command.enabled) continue;
        let failure = '';
        if (target.workspace === null) {
          if (failures.has(command.name) || !registered.has(command.name)) {
            failure = failures.get(command.name) || '命令未能注册';
          }
        } else {
          const workspaceFailures = failuresForWorkspace(target.workspace.id);
          if (Object.prototype.hasOwnProperty.call(workspaceFailures, command.name)) {
            failure = workspaceFailures[command.name] || '命令未能注册';
          }
        }
        if (failure !== '') {
          importer.markImportedCommandForReview(target.store, command.id, 'registration');
          failed.push({ name: command.name, reason: failure });
        }
      }
    } catch (error) {
      ctx.logger?.warn?.('[dsh-rules-commands] could not verify imported command registration: %s', errorText(error));
    }
    if (failed.length > 0) {
      refreshAll();
      summary = {
        ...summary,
        review: summary.review + failed.length,
        issues: [
          ...summary.issues,
          ...failed.map((item) => ({
            kind: 'command',
            path: `/${item.name}`,
            message: `导入的命令 /${item.name} 注册失败，已自动禁用并标为需人工确认：${item.reason}`,
          })),
        ],
      };
    }
    importSummaries.set(target.scopeId, summary);
    importErrors.delete(target.scopeId);
    return summary;
  };

  /**
   * Scan the global scope and every currently registered workspace. Failures in
   * one scope are recorded for that scope only and never break the panel or the
   * other scopes.
   */
  const runAutoImport = (reason = 'auto') => {
    const targets = [{ store, workspace: null, scopeId: SCOPE_GLOBAL }];
    for (const workspace of readWorkspaces()) {
      try {
        targets.push({ store: core.createWorkspaceStore(store, workspace), workspace, scopeId: workspace.id });
      } catch (error) {
        ctx.logger?.warn?.('[dsh-rules-commands] cannot prepare import scope for %s: %s', workspace.id, errorText(error));
      }
    }
    for (const target of targets) {
      try {
        importIntoScope(target, reason);
      } catch (error) {
        const message = errorText(error);
        importErrors.set(target.scopeId, message);
        ctx.logger?.warn?.('[dsh-rules-commands] import scan failed for %s: %s', target.scopeId, message);
      }
    }
  };

  /** Human-readable summary returned by the manual scan route. */
  const importMessage = (summary, workspace) => {
    const where = workspace ? `工作区「${workspace.name}」` : '全局作用域';
    const parts = [`${where}扫描完成：新增导入规则 ${summary.importedRules} 条、命令 ${summary.importedCommands} 条`];
    if (summary.review > 0) parts.push(`其中 ${summary.review} 条需人工确认（已暂存为禁用）`);
    if (summary.native > 0) parts.push(`识别到 ${summary.native} 个 DSH 原生已加载的规则文件（不重复导入）`);
    if (summary.issues.length > 0) parts.push(`${summary.issues.length} 个问题详见外部来源列表`);
    return `${parts.join('；')}。`;
  };

  const workspaceState = (workspace) => {
    const workspaceStore = core.createWorkspaceStore(store, workspace);
    const base = core.snapshot(workspaceStore);
    const workspaceFailures = failuresForWorkspace(workspace.id);
    let activeAgents = 0;
    for (const state of agentStates.values()) {
      if (state.workspaceId === workspace.id) activeAgents += 1;
    }
    const commands = base.commands.map((command) => {
      const hasFailure = Object.prototype.hasOwnProperty.call(workspaceFailures, command.name);
      return {
        ...command,
        // Enabled workspace commands are active as soon as they are stored: they
        // are applied to any matching agent and to every matching agent created later.
        registered: command.enabled && !hasFailure,
        registrationError: workspaceFailures[command.name] || '',
      };
    });
    return {
      ...base,
      id: workspace.id,
      name: workspace.name,
      path: workspace.path,
      exists: core.directoryExists(workspace.path),
      commands,
      imports: importsViewFor(workspaceStore, workspace.id, base.rules, commands),
      runtime: {
        registered: commands.filter((command) => command.enabled && command.registered).map((command) => command.name),
        failures: workspaceFailures,
        otherCommands: [],
        loadProblem: '',
        activeAgents,
      },
    };
  };

  /** All global commands from DSH and other plugins, excluding names this store owns globally. */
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

  /**
   * Complete state for the panel. Top-level `rules/commands/files/agentsMd/runtime`
   * stay the GLOBAL scope; `workspaces` lists every currently registered DSH
   * workspace in the workspaceRegistry's durable order, each with the same
   * per-scope fields plus its registry id, display name, path and availability.
   * When a workspace's data file cannot be read the error propagates as JSON error.
   */
  const snapshot = () => {
    const workspaces = readWorkspaces().map(workspaceState);
    const base = core.snapshot(store);
    const own = new Set(base.commands.map((command) => command.name));
    const commands = base.commands.map((command) => ({
      ...command,
      registered: registered.has(command.name),
      registrationError: failures.get(command.name) || '',
    }));
    return {
      ...base,
      commands,
      runtime: {
        registered: [...registered.keys()].sort(),
        failures: Object.fromEntries(failures),
        otherCommands: listOtherCommands(own),
        loadProblem,
      },
      imports: importsViewFor(store, SCOPE_GLOBAL, base.rules, commands),
      workspaces,
    };
  };

  /** Is `commandName` held by DSH or another plugin in the GLOBAL layer (not by this instance)? */
  const externalConflict = (commandName) => {
    if (registered.has(commandName)) return null;
    try {
      const existing = ctx.commands.find(undefined, commandName);
      if (existing !== undefined) return `命令 /${commandName} 已被系统或其他插件占用，请换一个名字。`;
    } catch { /* rely on register() error handling */ }
    return null;
  };

  /** Restore the previous stored command list after a failed registration. */
  const rollbackCommands = (targetStore, previous, loggerMessage) => {
    try {
      core.writeCommands(targetStore, previous);
      refreshAll();
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-rules-commands] ${loggerMessage}: %s`, errorText(error));
    }
  };

  /** Resolve a request's `scope` field to the global store or a currently registered workspace store. */
  const scopeTarget = (scopeValue) => {
    if (scopeValue === undefined || scopeValue === null || scopeValue === '' || scopeValue === SCOPE_GLOBAL) {
      return { store, workspace: null, scopeId: SCOPE_GLOBAL };
    }
    if (typeof scopeValue !== 'string') throw new core.UserError('scope 必须是 "global" 或已注册工作区 id。');
    const workspace = readWorkspaces().find((item) => item.id === scopeValue);
    if (workspace === undefined) throw new core.UserError('这个工作区不存在或已从 DSH 工作区列表中移除。请刷新后重试。');
    return { store: core.createWorkspaceStore(store, workspace), workspace, scopeId: workspace.id };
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
        // Sync first: opening/refreshing the panel must pick up workspace
        // additions, removals, renames and reordering from DSH immediately,
        // and apply/withdraw workspace commands for live agents accordingly.
        // With `scan=1` (panel open, manual refresh) newly found external rules
        // and commands are imported first; the quiet periodic poll omits it.
        if (parsed.searchParams.get('scan') === '1') runAutoImport('panel');
        refreshAll();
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

      /* ── rules ── */
      if (route === '/rules/save') {
        const target = scopeTarget(body.scope);
        const result = core.saveRule(target.store, body);
        let message;
        if (target.workspace) {
          const label = target.workspace.name;
          message = result.created
            ? `规则「${result.rule.title}」已保存到工作区「${label}」。`
            : `规则「${result.rule.title}」已在工作区「${label}」中更新。`;
        } else {
          message = result.created ? `规则「${result.rule.title}」已保存。` : `规则「${result.rule.title}」已更新。`;
        }
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/rules/toggle') {
        const target = scopeTarget(body.scope);
        const result = core.toggleRule(target.store, body.id, body.enabled);
        let message;
        if (target.workspace) {
          message = result.rule.enabled
            ? `已启用规则「${result.rule.title}」，它已写回该工作区的 AGENTS.md。`
            : `已禁用规则「${result.rule.title}」，它已从该工作区的 AGENTS.md 移除，但内容保留在规则库中。`;
        } else {
          message = result.rule.enabled
            ? `已启用规则「${result.rule.title}」，它已写回 AGENTS.md。`
            : `已禁用规则「${result.rule.title}」，它已从 AGENTS.md 移除，但内容保留在规则库中。`;
        }
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/rules/delete') {
        const target = scopeTarget(body.scope);
        const result = core.deleteRule(target.store, body.id);
        const message = target.workspace
          ? `已从工作区「${target.workspace.name}」删除规则「${result.rule.title}」。`
          : `已删除规则「${result.rule.title}」。`;
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }

      /* ── commands ── */
      if (route === '/commands/save') {
        const target = scopeTarget(body.scope);
        const previous = core.readCommands(target.store);
        const existing = typeof body.id === 'string' ? previous.find((item) => item.id === body.id) : undefined;
        const enabledWanted = typeof body.enabled === 'boolean' ? body.enabled : existing ? existing.enabled : true;
        const rawName = typeof body.name === 'string' ? body.name.trim().replace(/^\//u, '') : '';
        // Global commands must not collide with DSH/other plugins. Directory commands
        // may share a name: DSH's per-agent layer intentionally shadows the global
        // definition only for sessions inside that directory.
        if (target.workspace === null && enabledWanted && rawName !== '') {
          const conflict = externalConflict(rawName);
          if (conflict !== null) {
            sendJson(res, 409, { ok: false, error: conflict });
            return;
          }
        }
        const saved = core.saveCommand(target.store, body);
        const command = saved.command;
        refreshAll();
        if (command.enabled) {
          if (target.workspace) {
            const failure = failuresForWorkspace(target.workspace.id)[command.name] || '';
            if (failure !== '') {
              rollbackCommands(target.store, previous, 'could not restore workspace commands after a registration conflict');
              sendJson(res, 409, { ok: false, error: `命令 /${command.name} 无法在工作区中注册：${failure}` });
              return;
            }
          } else if (failures.has(command.name) || !registered.has(command.name)) {
            const reason = failures.get(command.name) || '命令未能注册';
            rollbackCommands(target.store, previous, 'could not restore commands after a registration conflict');
            sendJson(res, 409, { ok: false, error: `命令 /${command.name} 无法注册：${reason}` });
            return;
          }
        }
        let message;
        if (target.workspace) {
          const label = target.workspace.name;
          message = `命令 /${command.name} 已${saved.created ? '创建' : '更新'}`;
          message += command.enabled
            ? `并生效，仅在工作区「${label}」下的会话中可用。`
            : '；当前为禁用状态，尚未注册。';
        } else {
          message = `命令 /${command.name} 已${saved.created ? '创建' : '更新'}`;
          message += command.enabled
            ? `并生效，在输入框输入 /${command.name} 即可使用。`
            : '；当前为禁用状态，尚未注册。';
        }
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/commands/toggle') {
        const target = scopeTarget(body.scope);
        const previous = core.readCommands(target.store);
        const targetCommand = typeof body.id === 'string' ? previous.find((item) => item.id === body.id) : undefined;
        if (target.workspace === null && targetCommand !== undefined && body.enabled === true) {
          const conflict = externalConflict(targetCommand.name);
          if (conflict !== null) {
            sendJson(res, 409, { ok: false, error: conflict });
            return;
          }
        }
        const toggled = core.toggleCommand(target.store, body.id, body.enabled);
        refreshAll();
        const command = toggled.command;
        if (command.enabled) {
          if (target.workspace) {
            const failure = failuresForWorkspace(target.workspace.id)[command.name] || '';
            if (failure !== '') {
              rollbackCommands(target.store, previous, 'could not restore workspace commands after a failed enable');
              sendJson(res, 409, { ok: false, error: `无法在工作区中启用 /${command.name}：${failure}` });
              return;
            }
          } else if (failures.has(command.name) || !registered.has(command.name)) {
            const reason = failures.get(command.name) || '命令未能注册';
            rollbackCommands(target.store, previous, 'could not restore commands after a failed enable');
            sendJson(res, 409, { ok: false, error: `无法启用 /${command.name}：${reason}` });
            return;
          }
        }
        let message;
        if (target.workspace) {
          const label = target.workspace.name;
          message = command.enabled
            ? `命令 /${command.name} 已启用，仅在工作区「${label}」下的会话中可用。`
            : `命令 /${command.name} 已禁用，它不再在工作区「${label}」中提供，但内容保留。`;
        } else {
          message = command.enabled
            ? `命令 /${command.name} 已启用，现在可在输入框输入 /${command.name} 使用。`
            : `命令 /${command.name} 已禁用，它不再出现在 / 菜单中，但内容保留。`;
        }
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/commands/delete') {
        const target = scopeTarget(body.scope);
        const result = core.deleteCommand(target.store, body.id);
        refreshAll();
        const message = target.workspace
          ? `命令 /${result.command.name} 已从工作区「${target.workspace.name}」删除，该目录下的会话不再提供它。`
          : `命令 /${result.command.name} 已删除，并从可用命令中移除。`;
        sendJson(res, 200, { ok: true, message, ...snapshot() });
        return;
      }
      if (route === '/imports/scan') {
        const target = scopeTarget(body.scope);
        let summary;
        try {
          summary = importIntoScope(target, 'manual');
        } catch (error) {
          importErrors.set(target.scopeId, errorText(error));
          throw error;
        }
        sendJson(res, 200, { ok: true, message: importMessage(summary, target.workspace), ...snapshot() });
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
    const offs = [];
    if (typeof ctx.on === 'function') {
      const on = (event, listener) => {
        try {
          const off = ctx.on(event, listener);
          if (typeof off === 'function') offs.push(off);
        } catch (error) {
          ctx.logger?.warn?.('[dsh-rules-commands] cannot listen to %s: %s', event, errorText(error));
        }
      };
      on('agent/created', ({ agent }) => { bindAgent(agent); });
      on('agent/disposed', ({ agent }) => { unbindAgent(agent); });
      on('session/event', (session, event) => {
        if (!event || event.type !== 'workspace-root/change') return;
        const agent = findAgentForSession(session);
        if (agent !== null) reconcileAgent(agent);
      });
    }
    refreshCommands();
    if (ctx.agents && typeof ctx.agents.list === 'function') {
      try {
        for (const agent of [...ctx.agents.list()]) bindAgent(agent);
      } catch (error) {
        ctx.logger?.warn?.('[dsh-rules-commands] cannot enumerate live agents: %s', errorText(error));
      }
    }
    for (const agent of [...agentStates.keys()]) reconcileAgent(agent);
    // Automatic discovery at startup: import new external rules/commands once
    // per scope, then reconcile registrations again when anything changed.
    runAutoImport('startup');
    return () => {
      while (offs.length > 0) {
        try { offs.pop()(); } catch { /* listener owner may be gone */ }
      }
      for (const agent of [...agentStates.keys()]) unbindAgent(agent);
      agentStates.clear();
      unregisterAll();
    };
  }, 'rules-commands: command registration');

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: (req, res) => handleRequest(req, res),
  }), 'rules-commands: web api');
}
