import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import * as core from '../lib/core.js';
import { apply, API_PREFIX } from '../index.js';

/**
 * Fake DSH command runtime with two layers:
 *   - globalMap: registrations made through the root `ctx.commands`
 *   - scopedMaps: one map per agent, populated only through
 *     `agent.ctx.inject(['commands'], scope => scope.commands.register(...))`
 * Effective views merge the scoped layer over the global layer per agent.
 */
function createFakeRuntime() {
  const globalMap = new Map();
  const scopedMaps = new Map();
  const runtime = {
    globalMap,
    scopedMaps,
    throwScopedNames: new Set(),
    throwScopedWhen: null,
    scope(agent) {
      let map = scopedMaps.get(agent);
      if (!map) { map = new Map(); scopedMaps.set(agent, map); }
      return {
        register(definition) {
          if (runtime.throwScopedNames.has(definition.name) || (typeof runtime.throwScopedWhen === 'function' && runtime.throwScopedWhen(agent, definition))) {
            throw new Error(`scoped register refused "${definition.name}"`);
          }
          if (map.has(definition.name)) throw new Error(`command "${definition.name}" is already registered in this scope`);
          map.set(definition.name, definition);
          return () => { if (map.get(definition.name) === definition) map.delete(definition.name); };
        },
      };
    },
    clearAgent(agent) { scopedMaps.delete(agent); },
    register(definition) {
      if (globalMap.has(definition.name)) throw new Error(`command "${definition.name}" is already registered`);
      globalMap.set(definition.name, definition);
      return () => { if (globalMap.get(definition.name) === definition) globalMap.delete(definition.name); };
    },
    find(agent, name) {
      if (agent) {
        const scoped = scopedMaps.get(agent);
        if (scoped && scoped.has(name)) return scoped.get(name);
      }
      return globalMap.get(name);
    },
    list(agent) {
      const merged = new Map(globalMap);
      const scoped = agent ? scopedMaps.get(agent) : undefined;
      if (scoped) for (const [name, definition] of scoped) merged.set(name, definition);
      return [...merged.values()]
        .map((definition) => ({ name: definition.name, description: definition.description, ...(definition.input ? { input: definition.input } : {}) }))
        .sort((a, b) => (a.name < b.name ? -1 : 1));
    },
    seed(name, description = '内置命令') {
      globalMap.set(name, { name, description, handler: () => ({ kind: 'success' }) });
    },
  };
  return runtime;
}

/** Fake of DSH's workspaceRegistry: ordered records exposing id / path / title. */
function createFakeWorkspaceRegistry() {
  const records = [];
  return {
    records,
    list() { return records.map((record) => ({ ...record })); },
    add({ id, path, title = '' }) {
      if (records.some((record) => record.id === id)) throw new Error(`duplicate workspace id ${id}`);
      records.push({ id, path, title });
    },
    remove(id) {
      const index = records.findIndex((record) => record.id === id);
      if (index === -1) return false;
      records.splice(index, 1);
      return true;
    },
    rename(id, title) {
      const record = records.find((item) => item.id === id);
      if (!record) throw new Error(`unknown workspace ${id}`);
      record.title = title;
    },
    /** Reorder durable records exactly as the given id sequence. */
    reorder(ids) {
      assert.deepEqual([...ids].sort(), records.map((record) => record.id).sort());
      records.sort((left, right) => ids.indexOf(left.id) - ids.indexOf(right.id));
    },
  };
}

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-rules-host-workspace-'));
  const commands = createFakeRuntime();
  const registry = createFakeWorkspaceRegistry();
  const routes = [];
  const disposers = [];
  const listeners = new Map();
  const agents = new Map();
  const ctx = {
    commands,
    get(serviceName) { return serviceName === 'workspaceRegistry' ? registry : undefined; },
    webServer: {
      register(route) {
        routes.push(route);
        return () => { const index = routes.indexOf(route); if (index !== -1) routes.splice(index, 1); };
      },
    },
    effect(callback) {
      const dispose = callback();
      if (typeof dispose === 'function') disposers.push(dispose);
      return dispose;
    },
    logger: { warn() {} },
    on(event, listener) {
      const list = listeners.get(event) || [];
      list.push(listener);
      listeners.set(event, list);
      return () => { const index = list.indexOf(listener); if (index !== -1) list.splice(index, 1); };
    },
    agents: { list: () => [...agents.values()], get: (id) => agents.get(id) },
    workingDirectory: { get: (session) => (typeof session.cwd === 'string' ? session.cwd : '') },
  };
  const emit = (event, ...args) => {
    for (const listener of [...(listeners.get(event) || [])]) listener(...args);
  };
  const addAgent = (id, cwd) => {
    const session = { id, cwd, header: { cwd } };
    const agent = { id, session, followups: [], followup(message) { this.followups.push(message); } };
    agent.ctx = {
      inject(deps, callback) {
        assert.deepEqual(Array.from(deps), ['commands']);
        let disposed = false;
        const fiber = {
          dispose() {
            if (disposed) return Promise.resolve();
            disposed = true;
            commands.clearAgent(agent);
            return Promise.resolve();
          },
        };
        callback({ commands: commands.scope(agent) });
        return fiber;
      },
    };
    agents.set(id, agent);
    emit('agent/created', { agent });
    return agent;
  };
  const changeCwd = (agent, next) => {
    agent.session.cwd = next;
    emit('session/event', agent.session, { type: 'workspace-root/change', data: { cwd: next } });
  };
  const disposeAgent = (agent) => {
    agents.delete(agent.id);
    emit('agent/disposed', { agent });
  };
  const dispose = () => {
    while (disposers.length > 0) {
      try { disposers.pop()(); } catch { /* ignore */ }
    }
  };
  t.after(() => { dispose(); rmSync(home, { recursive: true, force: true }); });
  apply(ctx, { dshHome: home, userHome: join(home, 'user-home') });
  const route = routes[0];
  const call = async (method, path, payload, headers = {}) => {
    const text = payload === undefined ? '' : (typeof payload === 'string' ? payload : JSON.stringify(payload));
    const req = Readable.from(text === '' ? [] : [Buffer.from(text, 'utf8')]);
    req.method = method;
    req.url = `${API_PREFIX}${path}`;
    req.headers = { host: '127.0.0.1:3613', ...(text === '' ? {} : { 'content-type': 'application/json' }), ...headers };
    const res = {
      statusCode: 200,
      headers: {},
      writableEnded: false,
      destroyed: false,
      body: undefined,
      setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
      end(body) { this.body = body; this.writableEnded = true; },
    };
    await route.handler(req, res);
    let json = null;
    try { json = JSON.parse(res.body); } catch { /* non-JSON body */ }
    return { status: res.statusCode, headers: res.headers, body: res.body, json };
  };
  return {
    home, store: core.createStore(home), commands, registry, ctx, routes, agents,
    addAgent, changeCwd, disposeAgent, emit, dispose, call,
  };
}

function freshRoot(t, name) {
  const root = mkdtempSync(join(tmpdir(), `dsh-rules-${name}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function workspaceOf(res, id) {
  return res.json.workspaces.find((workspace) => workspace.id === id);
}

test('workspaces mirror DSH registry order automatically; rules stay per workspace and survive reorder, rename and re-add', async (t) => {
  const env = setup(t);
  const root = freshRoot(t, 'workspaces-rules');
  const alpha = join(root, 'alpha');
  const beta = join(root, 'beta');
  const gamma = join(root, 'gamma');
  mkdirSync(alpha);
  mkdirSync(beta);
  mkdirSync(gamma);
  const manual = '# 手写的 Alpha 说明\n\n请保留这一段。\n';
  writeFileSync(join(alpha, 'AGENTS.md'), manual, 'utf8');

  // Deliberately not alphabetical and with titles/basenames mixed: exact registry order must be preserved.
  env.registry.add({ id: 'w-beta', title: 'Beta 工作区', path: beta });
  env.registry.add({ id: 'w-alpha', title: '', path: alpha });
  env.registry.add({ id: 'w-gamma', title: 'Gamma 的标题', path: gamma });

  let res = await env.call('GET', '/state');
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.ok, true);
  assert.equal(Object.hasOwn(res.json, 'directories'), false, 'manual directory list is gone from the API');
  assert.deepEqual(res.json.workspaces.map((workspace) => [workspace.id, workspace.name, workspace.path]), [
    ['w-beta', 'Beta 工作区', resolve(beta)],
    ['w-alpha', 'alpha', resolve(alpha)],
    ['w-gamma', 'Gamma 的标题', resolve(gamma)],
  ], 'workspace tabs follow registry.list() order, with title falling back to the directory basename');
  assert.deepEqual(res.json.rules, [], 'top-level rules remain the global scope');
  let snap = workspaceOf(res, 'w-alpha');
  assert.equal(snap.exists, true);
  assert.equal(snap.agentsMd.exists, true);
  assert.equal(snap.agentsMd.managed, false);
  assert.equal(snap.agentsMd.content, manual);
  assert.equal(snap.files.agentsFile, join(resolve(alpha), 'AGENTS.md'));
  assert.equal(snap.files.rulesFile, join(env.store.workspacesDir, core.workspaceStorageKey(alpha), 'rules.json'));
  assert.equal(snap.files.backupDir, join(env.store.workspacesDir, core.workspaceStorageKey(alpha), 'backups'));
  assert.deepEqual(snap.rules, []);
  assert.deepEqual(snap.commands, []);
  assert.deepEqual(snap.runtime.registered, []);
  assert.deepEqual(snap.runtime.otherCommands, []);
  assert.equal(snap.limits.backupKeep, 20);

  // Old manual directory endpoints are gone: no way to add/remove scopes by hand.
  res = await env.call('POST', '/directories/add', { path: alpha });
  assert.equal(res.status, 404);
  res = await env.call('POST', '/directories/remove', { id: 'w-beta' });
  assert.equal(res.status, 404);
  res = await env.call('GET', '/directories/add');
  assert.equal(res.status, 404);

  // Rule in beta: stored and materialised only in beta/AGENTS.md.
  res = await env.call('POST', '/rules/save', { scope: 'w-beta', title: 'Beta 规则', body: '只在 Beta 中遵守。' });
  assert.equal(res.status, 200, res.body);
  assert.match(res.json.message, /工作区「Beta 工作区」/);
  assert.deepEqual(res.json.rules, [], 'global rules stay empty');
  snap = workspaceOf(res, 'w-beta');
  assert.deepEqual(snap.rules.map((rule) => rule.title), ['Beta 规则']);
  const betaRuleId = snap.rules[0].id;
  let betaAgents = readFileSync(snap.files.agentsFile, 'utf8');
  assert.ok(betaAgents.includes('### Beta 规则\n\n只在 Beta 中遵守。'));
  assert.equal(existsSync(env.store.agentsFile), false, 'global AGENTS.md is not created by a workspace rule');
  assert.ok(existsSync(join(env.store.workspacesDir, core.workspaceStorageKey(beta))));
  assert.equal(existsSync(env.store.backupDir), false, 'workspace backups live under the workspace data directory');

  // Rule in alpha preserves hand-written content; a global rule stays in the global file.
  res = await env.call('POST', '/rules/save', { scope: 'w-alpha', title: 'Alpha 规则', body: '只在 Alpha 中遵守。' });
  assert.equal(res.status, 200, res.body);
  const alphaRuleId = workspaceOf(res, 'w-alpha').rules[0].id;
  let alphaAgents = readFileSync(join(resolve(alpha), 'AGENTS.md'), 'utf8');
  assert.ok(alphaAgents.startsWith(manual));
  assert.ok(alphaAgents.includes('### Alpha 规则\n\n只在 Alpha 中遵守。'));
  res = await env.call('POST', '/rules/save', { title: '全局规则', body: '全局正文。' });
  assert.equal(res.status, 200, res.body);
  assert.deepEqual(res.json.rules.map((rule) => rule.title), ['全局规则']);
  const globalText = readFileSync(env.store.agentsFile, 'utf8');
  assert.ok(globalText.includes('全局正文。') && !globalText.includes('Beta 规则') && !globalText.includes('Alpha 规则'));
  betaAgents = readFileSync(join(resolve(beta), 'AGENTS.md'), 'utf8');
  assert.ok(betaAgents.includes('Beta 规则') && !betaAgents.includes('Alpha 规则') && !betaAgents.includes('全局正文。'));
  assert.equal(existsSync(join(resolve(gamma), 'AGENTS.md')), false, 'other workspaces are untouched');
  assert.equal(existsSync(join(env.store.workspacesDir, core.workspaceStorageKey(gamma))), false);

  // Toggle only beta's rule; global and alpha stay in effect.
  res = await env.call('POST', '/rules/toggle', { scope: 'w-beta', id: betaRuleId, enabled: false });
  assert.equal(res.status, 200, res.body);
  assert.match(res.json.message, /该工作区的 AGENTS\.md/);
  assert.equal(workspaceOf(res, 'w-beta').rules[0].enabled, false);
  betaAgents = readFileSync(join(resolve(beta), 'AGENTS.md'), 'utf8');
  assert.ok(!betaAgents.includes('Beta 规则') && betaAgents.includes(core.BEGIN_MARKER));
  assert.ok(readFileSync(join(resolve(alpha), 'AGENTS.md'), 'utf8').includes('Alpha 规则'));
  assert.ok(readFileSync(env.store.agentsFile, 'utf8').includes('全局正文。'));
  res = await env.call('POST', '/rules/toggle', { scope: 'w-beta', id: betaRuleId, enabled: true });
  assert.equal(res.status, 200, res.body);
  assert.ok(readFileSync(join(resolve(beta), 'AGENTS.md'), 'utf8').includes('只在 Beta 中遵守。'));

  // Delete alpha's rule only.
  res = await env.call('POST', '/rules/delete', { scope: 'w-alpha', id: alphaRuleId });
  assert.equal(res.status, 200, res.body);
  assert.match(res.json.message, /工作区「alpha」/);
  assert.deepEqual(workspaceOf(res, 'w-alpha').rules, []);
  alphaAgents = readFileSync(join(resolve(alpha), 'AGENTS.md'), 'utf8');
  assert.ok(!alphaAgents.includes('Alpha 规则') && alphaAgents.includes('请保留这一段。'));
  assert.equal(workspaceOf(res, 'w-beta').rules.length, 1);
  assert.equal(res.json.rules.length, 1);

  // DSH reorders/renames workspaces in the registry: the next state read mirrors the order and title with no migration.
  env.registry.reorder(['w-gamma', 'w-beta', 'w-alpha']);
  env.registry.rename('w-beta', 'Beta 新名字');
  res = await env.call('GET', '/state');
  assert.equal(res.status, 200, res.body);
  assert.deepEqual(res.json.workspaces.map((workspace) => [workspace.id, workspace.name]), [
    ['w-gamma', 'Gamma 的标题'],
    ['w-beta', 'Beta 新名字'],
    ['w-alpha', 'alpha'],
  ]);
  assert.equal(workspaceOf(res, 'w-beta').rules[0].title, 'Beta 规则', 'rename keeps the rule library attached to the same path');
  assert.equal(readFileSync(join(resolve(beta), 'AGENTS.md'), 'utf8').includes('只在 Beta 中遵守。'), true);

  // Unknown or wrong-typed scope ids are rejected as JSON validation errors.
  res = await env.call('POST', '/rules/save', { scope: 'no-such-workspace', title: 'X', body: 'Y' });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /这个工作区不存在或已从 DSH 工作区列表中移除/);
  res = await env.call('POST', '/rules/save', { scope: 123, title: 'X', body: 'Y' });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /scope 必须是/);
  res = await env.call('POST', '/rules/delete', { scope: 'no-such-workspace', id: 'r' });
  assert.equal(res.status, 400);

  // Removing a workspace from DSH removes its tab; the project file/rule library are left in place, and re-adding the same path resumes them.
  assert.equal(env.registry.remove('w-beta'), true);
  res = await env.call('GET', '/state');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.workspaces.map((workspace) => workspace.id), ['w-gamma', 'w-alpha']);
  res = await env.call('POST', '/rules/toggle', { scope: 'w-beta', id: betaRuleId, enabled: false });
  assert.equal(res.status, 400);
  const betaDataAfterRemoval = readFileSync(join(env.store.workspacesDir, core.workspaceStorageKey(beta), 'rules.json'), 'utf8');
  assert.ok(readFileSync(join(resolve(beta), 'AGENTS.md'), 'utf8').includes('只在 Beta 中遵守。'), 'removing a workspace from DSH does not delete its files or AGENTS.md');
  env.registry.add({ id: 'w-beta-readded', title: 'Beta 回归', path: beta });
  res = await env.call('GET', '/state');
  assert.equal(res.status, 200);
  assert.equal(workspaceOf(res, 'w-beta-readded').name, 'Beta 回归');
  assert.equal(workspaceOf(res, 'w-beta-readded').rules[0].title, 'Beta 规则');
  assert.equal(workspaceOf(res, 'w-beta-readded').rules[0].enabled, true);
  assert.ok(betaDataAfterRemoval.includes('Beta 规则'));

  // A registered workspace whose directory vanished is flagged unavailable and refuses rule writes.
  const vanishing = join(root, 'vanishing');
  mkdirSync(vanishing);
  env.registry.add({ id: 'w-vanishing', title: '', path: vanishing });
  rmSync(vanishing, { recursive: true, force: true });
  res = await env.call('GET', '/state');
  assert.equal(workspaceOf(res, 'w-vanishing').exists, false);
  res = await env.call('POST', '/rules/save', { scope: 'w-vanishing', title: '不能写', body: '目录不存在' });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /工作区目录不存在或不可用/);
  assert.equal(existsSync(join(env.store.workspacesDir, core.workspaceStorageKey(vanishing))), false);

  // No workspaceRegistry service at all: graceful empty list, global scope still works.
  const emptyEnv = setup(t);
  const originalGet = emptyEnv.ctx.get;
  emptyEnv.ctx.get = () => undefined;
  Object.defineProperty(emptyEnv.ctx, 'workspaceRegistry', { value: undefined, configurable: true });
  res = await emptyEnv.call('GET', '/state');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.workspaces, []);
  emptyEnv.ctx.get = originalGet;
});

test('workspace commands register only in the scoped layer of matching agents, shadow global names and stay isolated between workspaces', async (t) => {
  const env = setup(t);
  const root = freshRoot(t, 'commands-workspace');
  const alpha = join(root, 'alpha');
  const beta = join(root, 'beta');
  mkdirSync(alpha);
  mkdirSync(beta);
  env.commands.seed('compact', 'Compact older conversation history');
  env.registry.add({ id: 'w-alpha', title: 'Alpha 工作区', path: alpha });
  env.registry.add({ id: 'w-beta', title: 'Beta 工作区', path: beta });

  const inAlpha = env.addAgent('a1', alpha);
  const inAlphaSub = env.addAgent('aSub', join(alpha, 'packages', 'app'));
  const inBeta = env.addAgent('b1', beta);
  const outside = env.addAgent('out', join(root, 'elsewhere'));
  assert.equal(env.commands.globalMap.size, 1, 'only the seeded built-in exists globally at first');
  for (const agent of [inAlpha, inAlphaSub, inBeta, outside]) {
    assert.equal(env.commands.scopedMaps.get(agent)?.size || 0, 0, 'no workspace commands exist before any are saved');
  }

  // Global command: registers in the global layer only; no per-agent layer is populated for it.
  let res = await env.call('POST', '/commands/save', { name: 'global-cmd', description: '全局命令说明', template: '全局模板 $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.runtime.registered.includes('global-cmd'), true);
  assert.deepEqual(res.json.commands.map((command) => command.name), ['global-cmd']);
  assert.equal(env.commands.globalMap.has('global-cmd'), true);
  for (const agent of [inAlpha, inAlphaSub, inBeta, outside]) {
    assert.equal(env.commands.scopedMaps.get(agent)?.size || 0, 0);
    assert.equal(env.commands.find(agent, 'global-cmd').description, '全局命令说明');
  }

  // Workspace command: only agents whose cwd is inside alpha (including subdirectories) receive it.
  res = await env.call('POST', '/commands/save', { scope: 'w-alpha', name: 'review', description: 'Alpha 审查', template: '请审查当前目录的改动：$ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.match(res.json.message, /仅在工作区「Alpha 工作区」下的会话中可用/);
  assert.deepEqual(res.json.commands.map((command) => command.name), ['global-cmd'], 'top-level commands remain the global scope');
  let alphaSnap = workspaceOf(res, 'w-alpha');
  assert.deepEqual(alphaSnap.commands.map((command) => command.name), ['review']);
  assert.equal(alphaSnap.commands[0].registered, true);
  assert.equal(alphaSnap.commands[0].registrationError, '');
  assert.deepEqual(alphaSnap.runtime.registered, ['review']);
  assert.equal(env.commands.globalMap.has('review'), false, 'workspace commands are never registered globally');
  const alphaReviewId = alphaSnap.commands[0].id;
  assert.equal(env.commands.find(inAlpha, 'review').description, 'Alpha 审查');
  assert.equal(env.commands.find(inAlphaSub, 'review').description, 'Alpha 审查');
  for (const agent of [inBeta, outside]) assert.equal(env.commands.find(agent, 'review'), undefined);
  assert.deepEqual(env.commands.list(outside).map((descriptor) => descriptor.name), ['compact', 'global-cmd']);
  assert.deepEqual(env.commands.list(inAlpha).map((descriptor) => descriptor.name), ['compact', 'global-cmd', 'review']);

  // Invocation from an agent inside alpha sends the rendered template to that agent; missing args send nothing.
  let result = env.commands.find(inAlpha, 'review').handler({ rawInput: ' 重点看安全 ', agent: inAlpha });
  assert.equal(result.kind, 'success');
  assert.equal(inAlpha.followups.length, 1);
  assert.equal(inAlpha.followups[0].content[0].text, '请审查当前目录的改动：重点看安全');
  assert.equal(inAlpha.followups[0].role, 'user');
  assert.deepEqual(inAlpha.followups[0].source, { kind: 'user' });
  assert.equal(typeof inAlpha.followups[0].id, 'string');
  result = env.commands.find(inAlphaSub, 'review').handler({ rawInput: ' src ', agent: inAlphaSub });
  assert.equal(result.kind, 'success');
  assert.equal(inAlphaSub.followups[0].content[0].text, '请审查当前目录的改动：src');
  result = env.commands.find(inAlpha, 'review').handler({ rawInput: '', agent: inAlpha });
  assert.equal(result.kind, 'error');
  assert.match(result.text, /需要参数/);
  assert.equal(inAlpha.followups.length, 1, 'missing required arguments must not send anything');
  // Defence in depth: even the scoped handler refuses to fire for an agent outside its workspace.
  result = env.commands.find(inAlpha, 'review').handler({ rawInput: '越界', agent: inBeta });
  assert.equal(result.kind, 'error');
  assert.match(result.text, /仅在已注册工作区/);
  assert.equal(inBeta.followups.length, 0);

  // Another workspace may reuse the same command name; each scope keeps its own definition.
  res = await env.call('POST', '/commands/save', { scope: 'w-beta', name: 'review', description: 'Beta 审查', template: 'BETA REVIEW: $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.find(inAlpha, 'review').description, 'Alpha 审查');
  assert.equal(env.commands.find(inBeta, 'review').description, 'Beta 审查');
  assert.equal(env.commands.find(inAlphaSub, 'review').description, 'Alpha 审查');
  const betaReviewId = workspaceOf(res, 'w-beta').commands[0].id;
  result = env.commands.find(inBeta, 'review').handler({ rawInput: ' pr ', agent: inBeta });
  assert.equal(result.kind, 'success');
  assert.equal(inBeta.followups[0].content[0].text, 'BETA REVIEW: pr');
  assert.equal(env.commands.globalMap.has('review'), false);

  // Inside alpha a workspace command may intentionally shadow the global command; outside alpha the global stays in effect.
  res = await env.call('POST', '/commands/save', { scope: 'w-alpha', name: 'global-cmd', description: 'Alpha 专用覆盖', template: 'ALPHA OVERRIDE $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.globalMap.get('global-cmd').description, '全局命令说明', 'the global registration itself is untouched');
  assert.equal(env.commands.find(inAlpha, 'global-cmd').description, 'Alpha 专用覆盖');
  assert.equal(env.commands.find(inAlphaSub, 'global-cmd').description, 'Alpha 专用覆盖');
  assert.equal(env.commands.find(inBeta, 'global-cmd').description, '全局命令说明');
  assert.equal(env.commands.find(outside, 'global-cmd').description, '全局命令说明');
  result = env.commands.find(inAlpha, 'global-cmd').handler({ rawInput: 'x', agent: inAlpha });
  assert.equal(result.kind, 'success');
  assert.equal(inAlpha.followups.at(-1).content[0].text, 'ALPHA OVERRIDE x');
  result = env.commands.find(inBeta, 'global-cmd').handler({ rawInput: 'y', agent: inBeta });
  assert.equal(result.kind, 'success');
  assert.equal(inBeta.followups.at(-1).content[0].text, '全局模板 y');

  // Editing replaces the handler in every matching agent.
  res = await env.call('POST', '/commands/save', { scope: 'w-alpha', id: alphaReviewId, name: 'review', description: 'Alpha 审查', template: '新版审查：$ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  result = env.commands.find(inAlpha, 'review').handler({ rawInput: 'diff', agent: inAlpha });
  assert.equal(result.kind, 'success');
  assert.equal(inAlpha.followups.at(-1).content[0].text, '新版审查：diff');
  result = env.commands.find(inAlphaSub, 'review').handler({ rawInput: 'file', agent: inAlphaSub });
  assert.equal(result.kind, 'success');
  assert.equal(inAlphaSub.followups.at(-1).content[0].text, '新版审查：file');

  // Renaming removes the old scoped name from alpha's agents and leaves beta's same-name command alone.
  res = await env.call('POST', '/commands/save', { scope: 'w-alpha', id: alphaReviewId, name: 'inspect', description: 'Alpha 审查', template: '新版审查：$ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.find(inAlpha, 'review'), undefined);
  assert.equal(env.commands.find(inAlphaSub, 'inspect').description, 'Alpha 审查');
  assert.equal(env.commands.find(inBeta, 'review').description, 'Beta 审查');
  assert.equal(env.commands.globalMap.has('review'), false, 'beta commands never leak into the global layer');

  // Disabling / enabling alpha's command affects only alpha's agents.
  res = await env.call('POST', '/commands/toggle', { scope: 'w-alpha', id: alphaReviewId, enabled: false });
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.find(inAlpha, 'inspect'), undefined);
  assert.equal(env.commands.find(inAlphaSub, 'inspect'), undefined);
  assert.equal(env.commands.find(inBeta, 'review').description, 'Beta 审查');
  alphaSnap = workspaceOf(res, 'w-alpha');
  assert.equal(alphaSnap.commands.find((command) => command.name === 'inspect').enabled, false);
  assert.equal(alphaSnap.commands.find((command) => command.name === 'inspect').registered, false);
  res = await env.call('POST', '/commands/toggle', { scope: 'w-alpha', id: alphaReviewId, enabled: true });
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.find(inAlpha, 'inspect').description, 'Alpha 审查');
  result = env.commands.find(inAlphaSub, 'inspect').handler({ rawInput: 'again', agent: inAlphaSub });
  assert.equal(result.kind, 'success');
  assert.equal(inAlphaSub.followups.at(-1).content[0].text, '新版审查：again');

  // Deleting beta's command unregisters it from beta's agents only.
  res = await env.call('POST', '/commands/delete', { scope: 'w-beta', id: betaReviewId });
  assert.equal(res.status, 200, res.body);
  assert.match(res.json.message, /工作区「Beta 工作区」/);
  assert.equal(env.commands.find(inBeta, 'review'), undefined);
  assert.deepEqual(workspaceOf(res, 'w-beta').commands, []);
  assert.equal(env.commands.find(inAlpha, 'inspect').description, 'Alpha 审查');
  assert.equal(env.commands.globalMap.has('global-cmd'), true);
  assert.equal(workspaceOf(res, 'w-alpha').commands.some((command) => command.name === 'global-cmd'), true);
});

test('scoped registrations follow cwd changes, workspace registry changes, late agents and disposal', async (t) => {
  const env = setup(t);
  const root = freshRoot(t, 'lifecycle-workspace');
  const alpha = join(root, 'alpha');
  const beta = join(root, 'beta');
  const gamma = join(root, 'gamma');
  mkdirSync(alpha);
  mkdirSync(beta);
  mkdirSync(gamma);
  env.registry.add({ id: 'w-alpha', title: 'Alpha', path: alpha });
  env.registry.add({ id: 'w-beta', title: 'Beta', path: beta });
  env.registry.add({ id: 'w-gamma', title: 'Gamma', path: gamma });

  // The agent exists before commands are saved.
  const mover = env.addAgent('mover', join(root, 'unrelated'));
  assert.equal(env.commands.scopedMaps.get(mover)?.size || 0, 0);

  let res = await env.call('POST', '/commands/save', { scope: 'w-alpha', name: 'focus', template: 'FOCUS ALPHA: $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  res = await env.call('POST', '/commands/save', { scope: 'w-beta', name: 'focus', template: 'FOCUS BETA: $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  res = await env.call('POST', '/commands/save', { scope: 'w-gamma', name: 'gamma-cmd', template: 'GAMMA: $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.find(mover, 'focus'), undefined);
  assert.equal(env.commands.find(mover, 'gamma-cmd'), undefined);

  // Moving into alpha (a subdirectory) registers alpha's definition.
  env.changeCwd(mover, join(alpha, 'nested', 'work'));
  assert.equal(env.commands.find(mover, 'focus').description, 'FOCUS ALPHA:');
  let result = env.commands.find(mover, 'focus').handler({ rawInput: 'a', agent: mover });
  assert.equal(result.kind, 'success');
  assert.equal(mover.followups.at(-1).content[0].text, 'FOCUS ALPHA: a');

  // Moving to beta swaps the registration rather than leaving alpha's handler behind.
  env.changeCwd(mover, beta);
  assert.equal(env.commands.find(mover, 'focus').description, 'FOCUS BETA:');
  result = env.commands.find(mover, 'focus').handler({ rawInput: 'b', agent: mover });
  assert.equal(result.kind, 'success');
  assert.equal(mover.followups.at(-1).content[0].text, 'FOCUS BETA: b');

  // Moving outside every registered workspace removes workspace commands again.
  env.changeCwd(mover, root);
  assert.equal(env.commands.find(mover, 'focus'), undefined);
  assert.equal(env.commands.scopedMaps.get(mover)?.size || 0, 0);

  // An agent created later inside alpha immediately gets alpha's commands.
  const late = env.addAgent('late', alpha);
  assert.equal(env.commands.find(late, 'focus').description, 'FOCUS ALPHA:');
  result = env.commands.find(late, 'focus').handler({ rawInput: 'late', agent: late });
  assert.equal(result.kind, 'success');
  assert.equal(late.followups[0].content[0].text, 'FOCUS ALPHA: late');

  // Saving another alpha command while an agent already lives there registers it live.
  env.changeCwd(mover, join(alpha, 'src'));
  res = await env.call('POST', '/commands/save', { scope: 'w-alpha', name: 'later', template: 'ADDED LATER: $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.find(mover, 'later').description, 'ADDED LATER:');
  assert.equal(env.commands.find(late, 'later').description, 'ADDED LATER:');
  assert.equal(env.commands.globalMap.has('later'), false);

  // Workspace registry removals are picked up by the state refresh (opening/refreshing/polling the panel).
  env.changeCwd(mover, gamma);
  assert.equal(env.commands.find(mover, 'gamma-cmd').description, 'GAMMA:');
  const staleGamma = env.commands.find(mover, 'gamma-cmd');
  assert.equal(env.registry.remove('w-gamma'), true);
  res = await env.call('GET', '/state');
  assert.equal(res.status, 200, res.body);
  assert.deepEqual(res.json.workspaces.map((workspace) => workspace.id), ['w-alpha', 'w-beta']);
  assert.equal(env.commands.find(mover, 'gamma-cmd'), undefined, 'removing a workspace from DSH unregisters its commands on refresh');
  result = staleGamma.handler({ rawInput: 'ghost', agent: mover });
  assert.equal(result.kind, 'error');
  assert.match(result.text, /仅在已注册工作区/);
  assert.equal(mover.followups.at(-1).content[0].text, 'FOCUS BETA: b', 'the stale handler never sends a prompt after workspace removal');

  // Re-adding a workspace at the same path (even with a new registry id/title) resumes its stored command on the next refresh.
  env.registry.add({ id: 'w-gamma-2', title: 'Gamma 重新加入', path: gamma });
  res = await env.call('GET', '/state');
  assert.equal(res.status, 200);
  assert.equal(workspaceOf(res, 'w-gamma-2').name, 'Gamma 重新加入');
  assert.equal(workspaceOf(res, 'w-gamma-2').commands[0].name, 'gamma-cmd');
  assert.equal(env.commands.find(mover, 'gamma-cmd').description, 'GAMMA:');
  result = env.commands.find(mover, 'gamma-cmd').handler({ rawInput: 'back', agent: mover });
  assert.equal(result.kind, 'success');
  assert.equal(mover.followups.at(-1).content[0].text, 'GAMMA: back');

  // Reordering workspaces does not disturb agent registrations; order is purely DSH-owned display order.
  env.registry.reorder(['w-beta', 'w-gamma-2', 'w-alpha']);
  res = await env.call('GET', '/state');
  assert.deepEqual(res.json.workspaces.map((workspace) => workspace.id), ['w-beta', 'w-gamma-2', 'w-alpha']);
  assert.equal(env.commands.find(mover, 'gamma-cmd').description, 'GAMMA:');
  assert.equal(env.commands.find(late, 'focus').description, 'FOCUS ALPHA:');

  // Removing alpha from the registry withdraws its commands from every live alpha agent on refresh.
  env.registry.remove('w-alpha');
  res = await env.call('GET', '/state');
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.find(late, 'focus'), undefined);
  assert.equal(env.commands.find(late, 'later'), undefined);
  assert.equal(env.commands.find(mover, 'focus'), undefined);
  assert.equal(env.commands.find(mover, 'gamma-cmd').description, 'GAMMA:');

  // Disposing an agent unregisters it; other agents continue to work.
  env.disposeAgent(late);
  assert.equal(env.commands.scopedMaps.has(late), false);
  assert.equal(env.commands.find(mover, 'gamma-cmd').description, 'GAMMA:');

  // Teardown removes every registration this plugin owns.
  env.dispose();
  assert.equal(env.commands.globalMap.size, 0);
  assert.equal(env.commands.scopedMaps.size, 0);
});

test('workspace command registration failures are rolled back and reported without affecting other scopes', async (t) => {
  const env = setup(t);
  const root = freshRoot(t, 'rollback-workspace');
  const alpha = join(root, 'alpha');
  mkdirSync(alpha);
  env.registry.add({ id: 'w-alpha', title: 'Alpha', path: alpha });
  const agent = env.addAgent('a1', alpha);
  const workspace = { id: 'w-alpha', path: alpha };
  const workspaceStore = core.createWorkspaceStore(env.store, workspace);

  env.commands.throwScopedNames.add('boom');
  let res = await env.call('POST', '/commands/save', { scope: 'w-alpha', name: 'boom', template: '会失败的命令' });
  assert.equal(res.status, 409, res.body);
  assert.equal(res.json.ok, false);
  assert.match(res.json.error, /无法在工作区中注册/);
  assert.deepEqual(core.readCommands(workspaceStore), [], 'the stored command list is rolled back');
  assert.equal(env.commands.globalMap.has('boom'), false);
  assert.equal(env.commands.find(agent, 'boom'), undefined);
  env.commands.throwScopedNames.delete('boom');

  // A good command registers, then an update that fails registration restores the old definition.
  res = await env.call('POST', '/commands/save', { scope: 'w-alpha', name: 'good', template: 'GOOD OLD: $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  const goodId = workspaceOf(res, 'w-alpha').commands[0].id;
  env.commands.throwScopedWhen = (who, definition) => who === agent && definition.name === 'good' && definition.description === 'GOOD NEW:';
  res = await env.call('POST', '/commands/save', { scope: 'w-alpha', id: goodId, name: 'good', template: 'GOOD NEW: $ARGUMENTS' });
  assert.equal(res.status, 409, res.body);
  assert.match(res.json.error, /无法在工作区中注册/);
  assert.equal(core.readCommands(workspaceStore)[0].template, 'GOOD OLD: $ARGUMENTS');
  assert.equal(env.commands.find(agent, 'good').description, 'GOOD OLD:');
  let result = env.commands.find(agent, 'good').handler({ rawInput: 'x', agent });
  assert.equal(result.kind, 'success');
  assert.equal(agent.followups.at(-1).content[0].text, 'GOOD OLD: x');
  res = await env.call('GET', '/state');
  assert.equal(res.status, 200);
  assert.equal(workspaceOf(res, 'w-alpha').commands[0].registered, true);
  assert.equal(workspaceOf(res, 'w-alpha').commands[0].registrationError, '');
  env.commands.throwScopedWhen = null;

  // A disabled command can be stored; enabling it is refused and rolled back while registration fails.
  res = await env.call('POST', '/commands/save', { scope: 'w-alpha', name: 'later', template: 'LATER: $ARGUMENTS', enabled: false });
  assert.equal(res.status, 200, res.body);
  const laterId = workspaceOf(res, 'w-alpha').commands.find((command) => command.name === 'later').id;
  assert.equal(env.commands.find(agent, 'later'), undefined);
  env.commands.throwScopedNames.add('later');
  res = await env.call('POST', '/commands/toggle', { scope: 'w-alpha', id: laterId, enabled: true });
  assert.equal(res.status, 409, res.body);
  assert.match(res.json.error, /无法在工作区中启用/);
  assert.equal(core.readCommands(workspaceStore).find((command) => command.name === 'later').enabled, false);
  assert.equal(env.commands.find(agent, 'later'), undefined);
  env.commands.throwScopedNames.delete('later');
  res = await env.call('POST', '/commands/toggle', { scope: 'w-alpha', id: laterId, enabled: true });
  assert.equal(res.status, 200, res.body);
  assert.equal(env.commands.find(agent, 'later').description, 'LATER:');
  assert.equal(env.commands.find(agent, 'good').description, 'GOOD OLD:', 'the other workspace command was never disturbed');

  // Global conflict rules are unchanged: a global registration failure is rejected in the global store.
  env.commands.seed('compact', '内置');
  res = await env.call('POST', '/commands/save', { name: 'compact', template: '全局冲突' });
  assert.equal(res.status, 409, res.body);
  assert.match(res.json.error, /已被系统或其他插件占用/);
  assert.deepEqual(core.readCommands(env.store), []);
  res = await env.call('GET', '/state');
  assert.equal(workspaceOf(res, 'w-alpha').commands.length, 2);
});
