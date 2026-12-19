import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import * as core from '../lib/core.js';
import * as importer from '../lib/importer.js';
import { apply, API_PREFIX } from '../index.js';

function put(root, rel, text) {
  const file = join(root, ...rel.split('/'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, 'utf8');
  return file;
}

/** Fake command registry with a global layer and one scoped layer per agent. */
function createFakeRuntime() {
  const globalMap = new Map();
  const scopedMaps = new Map();
  const runtime = {
    globalMap,
    scopedMaps,
    throwScopedNames: new Set(),
    throwGlobalNames: new Set(),
    scope(agent) {
      let map = scopedMaps.get(agent);
      if (!map) { map = new Map(); scopedMaps.set(agent, map); }
      return {
        register(definition) {
          if (runtime.throwScopedNames.has(definition.name)) throw new Error(`scoped register refused "${definition.name}"`);
          if (map.has(definition.name)) throw new Error(`command "${definition.name}" is already registered in this scope`);
          map.set(definition.name, definition);
          return () => { if (map.get(definition.name) === definition) map.delete(definition.name); };
        },
      };
    },
    clearAgent(agent) { scopedMaps.delete(agent); },
    register(definition) {
      if (runtime.throwGlobalNames.has(definition.name)) throw new Error(`global register refused "${definition.name}"`);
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
        .sort((left, right) => (left.name < right.name ? -1 : 1));
    },
    seed(name, description = '内置命令') {
      globalMap.set(name, { name, description, handler: () => ({ kind: 'success' }) });
    },
  };
  return runtime;
}

function setup(t, prepare) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-rules-import-host-'));
  const userHome = join(root, 'home');
  const dshHome = join(userHome, '.dsh');
  const agentsHome = join(userHome, '.agents');
  mkdirSync(dshHome, { recursive: true });
  mkdirSync(agentsHome, { recursive: true });
  const commands = createFakeRuntime();
  commands.seed('compact', '内置 compact');
  const records = [];
  const registry = {
    records,
    list() { return records.map((record) => ({ ...record })); },
    add({ id, path, title = '' }) { records.push({ id, path, title }); },
  };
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
  const dispose = () => {
    while (disposers.length > 0) {
      try { disposers.pop()(); } catch { /* ignore */ }
    }
  };
  const env = { root, userHome, dshHome, agentsHome, store: core.createStore(dshHome), commands, registry, ctx };
  if (typeof prepare === 'function') prepare(env);
  apply(ctx, { dshHome, userHome, agentsHome });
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
  t.after(() => { dispose(); rmSync(root, { recursive: true, force: true }); });
  return { ...env, routes, route, call, addAgent, dispose };
}

const workspaceOf = (json, id) => json.workspaces.find((workspace) => workspace.id === id);
const stateCommand = (state, name) => state.commands.find((command) => command.name === name);

test('startup import registers user-level commands globally and project commands only in their workspace; failures roll back to disabled', async (t) => {
  let alphaPath = '';
  let betaPath = '';
  const env = setup(t, (fixture) => {
    const { root, userHome, registry } = fixture;
    alphaPath = join(root, 'projects', 'alpha');
    betaPath = join(root, 'projects', 'beta');
    mkdirSync(alphaPath, { recursive: true });
    mkdirSync(betaPath, { recursive: true });
    registry.add({ id: 'w-alpha', path: alphaPath, title: 'Alpha' });
    registry.add({ id: 'w-beta', path: betaPath, title: 'Beta' });

    put(userHome, '.dsh/AGENTS.md', '# Native DSH\n\nKeep me natively.\n');
    put(userHome, '.claude/CLAUDE.md', '# Global Claude rules\n\nAlways be kind.\n');
    put(userHome, '.claude/commands/global-ping.md', '---\ndescription: Global ping\n---\nPing global: $ARGUMENTS\n');
    put(userHome, '.claude/commands/compact.md', '---\ndescription: My compact\n---\nMy own compact: $ARGUMENTS\n');
    put(userHome, '.claude/commands/explode.md', 'Explode globally: $ARGUMENTS\n');
    put(userHome, '.claude/commands/deploy.md', '---\ndescription: Deploy\n---\nRun !`git status`, then deploy.\n');
    put(userHome, '.codex/prompts/explain.md', 'Explain $ARGUMENTS simply.\n');

    put(alphaPath, 'AGENTS.md', '# Alpha handwritten\n\nKeep alpha.\n');
    put(alphaPath, 'CLAUDE.md', '# Alpha native Claude\n\nLoaded by DSH itself.\n');
    put(alphaPath, '.claude/CLAUDE.md', '# Alpha private\n\nUse strict mode.\n');
    put(alphaPath, '.cursor/rules/api.mdc', '---\ndescription: API rule\nglobs: src/**\n---\nUse REST.\n');
    put(alphaPath, '.claude/commands/scoped-ping.md', '---\ndescription: Scoped ping\n---\nPing workspace: $ARGUMENTS\n');
    put(alphaPath, '.claude/commands/global-ping.md', '---\ndescription: Workspace shadow\n---\nWorkspace shadows global: $ARGUMENTS\n');
    put(alphaPath, '.gemini/commands/audit.toml', 'description = "Audit"\nprompt = "Audit dependencies: {{args}}"\n');
  });
  const { commands, call, addAgent } = env;

  const base = await call('GET', '/state');
  assert.equal(base.status, 200);
  assert.equal(base.json.ok, true);
  const global = base.json;
  assert.equal(global.rules.length, 1);
  assert.equal(global.rules[0].title, 'Global Claude rules');
  assert.equal(global.rules[0].enabled, true);
  assert.equal(global.rules[0].source.label, 'Claude Code');
  assert.equal(global.rules[0].source.path, '~/.claude/CLAUDE.md');
  const agentsText = readFileSync(join(env.dshHome, 'AGENTS.md'), 'utf8');
  assert.ok(agentsText.startsWith('# Native DSH\n\nKeep me natively.\n'));
  assert.match(agentsText, /### Global Claude rules\n\nAlways be kind\./u);
  assert.equal(global.imports.loadProblem, '');
  assert.equal(global.imports.summary.scope, 'global');
  assert.equal(global.imports.summary.importedRules, 1);
  assert.equal(global.imports.summary.importedCommands, 5);
  assert.equal(global.imports.summary.review, 1, 'deploy command held for syntax review');
  assert.equal(global.imports.summary.native, 1);
  assert.ok(global.imports.records.some((record) => record.path === '~/.dsh/AGENTS.md' && record.state === 'native'));
  assert.equal(global.imports.records.some((record) => record.tool === 'dsh' && record.state === 'enabled'), false);

  // Global user-level commands register globally; a built-in external name is avoided by renaming.
  assert.equal(commands.globalMap.get('global-ping').description, 'Global ping');
  assert.equal(commands.globalMap.get('compact-2').description, 'My compact');
  assert.equal(commands.globalMap.get('compact').description, '内置 compact', 'the built-in/different-plugin command is untouched');
  assert.equal(commands.globalMap.has('explode'), true);
  assert.equal(commands.globalMap.has('deploy'), false, 'syntax-review command is disabled and never registered');
  assert.equal(commands.globalMap.has('explain'), true);
  assert.equal(global.runtime.registered.includes('global-ping'), true);
  assert.equal(global.runtime.registered.includes('compact-2'), true);
  assert.equal(global.runtime.registered.includes('explode'), true);
  assert.equal(stateCommand(global, 'deploy').enabled, false);
  assert.equal(stateCommand(global, 'deploy').source.reviewReason, 'syntax');
  assert.equal(global.commands.some((command) => command.name === 'compact'), false);
  assert.equal(global.runtime.otherCommands.some((command) => command.name === 'compact'), true, 'built-in compact stays listed as another registered command');

  // Agents: alpha gets workspace commands through its scope layer; beta gets neither alpha's commands nor global-layer leakage.
  const alphaAgent = addAgent('a1', alphaPath);
  const betaAgent = addAgent('b1', betaPath);
  const alphaScoped = commands.scopedMaps.get(alphaAgent);
  assert.deepEqual([...alphaScoped.keys()].sort(), ['audit', 'global-ping', 'scoped-ping']);
  assert.equal(alphaScoped.get('global-ping').description, 'Workspace shadow');
  assert.equal(commands.globalMap.get('global-ping').description, 'Global ping');
  assert.equal(commands.find(betaAgent, 'global-ping').description, 'Global ping');
  assert.equal(alphaScoped.has('deploy'), false);
  assert.equal(alphaScoped.has('explode'), false);
  assert.equal(commands.scopedMaps.get(betaAgent)?.size ?? 0, 0, 'beta has no scoped registrations of its own');
  assert.equal(commands.globalMap.has('scoped-ping'), false, 'workspace commands are never registered globally');
  assert.equal(commands.globalMap.has('audit'), false);
  assert.equal(commands.find(alphaAgent, 'scoped-ping').description, 'Scoped ping');
  alphaAgent.followup = (message) => { alphaAgent.lastFollowup = message; };
  const result = commands.find(alphaAgent, 'audit').handler({ agent: alphaAgent, rawInput: 'security' });
  assert.equal(result.kind, 'success');
  assert.equal(alphaAgent.lastFollowup.content[0].text, 'Audit dependencies: security');

  const afterAgents = await call('GET', '/state');
  const alpha = workspaceOf(afterAgents.json, 'w-alpha');
  const beta = workspaceOf(afterAgents.json, 'w-beta');
  assert.equal(alpha.name, 'Alpha');
  assert.deepEqual(alpha.rules.map((rule) => [rule.title, rule.enabled]), [['Alpha private', true], ['API rule', false]]);
  assert.equal(alpha.rules[1].source.reviewReason, 'conditional');
  assert.equal(alpha.rules[1].source.path, '.cursor/rules/api.mdc');
  assert.equal(alpha.commands.length, 3);
  assert.equal(stateCommand(alpha, 'scoped-ping').registered, true);
  assert.equal(stateCommand(alpha, 'global-ping').registered, true);
  assert.equal(stateCommand(alpha, 'audit').registered, true);
  assert.equal(stateCommand(alpha, 'audit').description, 'Audit');
  assert.equal(alpha.runtime.activeAgents, 1);
  assert.equal(alpha.imports.loadProblem, '');
  assert.equal(alpha.imports.summary.scope, 'workspace');
  assert.equal(alpha.imports.summary.importedRules, 2);
  assert.equal(alpha.imports.summary.importedCommands, 3);
  assert.equal(alpha.imports.summary.review, 1);
  assert.equal(alpha.imports.summary.native, 2);
  assert.deepEqual(alpha.imports.records.filter((record) => record.state === 'native').map((record) => record.path).sort(), ['AGENTS.md', 'CLAUDE.md']);
  const alphaAgentsText = readFileSync(join(alphaPath, 'AGENTS.md'), 'utf8');
  assert.ok(alphaAgentsText.startsWith('# Alpha handwritten\n\nKeep alpha.\n'));
  assert.match(alphaAgentsText, /### Alpha private\n\nUse strict mode\./u);
  assert.equal(alphaAgentsText.includes('Use REST.'), false, 'conditional Cursor rule stays out of AGENTS.md');
  assert.equal(alphaAgentsText.includes('Loaded by DSH itself.'), false, 'native CLAUDE.md is not duplicated into AGENTS.md');
  assert.equal(readFileSync(join(alphaPath, 'CLAUDE.md'), 'utf8'), '# Alpha native Claude\n\nLoaded by DSH itself.\n');
  assert.equal(beta.rules.length, 0);
  assert.equal(beta.commands.length, 0);
  assert.equal(beta.imports.records.length, 0);
  assert.equal(beta.runtime.registered.length, 0);
  assert.equal(afterAgents.json.rules.some((rule) => rule.title === 'Alpha private'), false, 'workspace rules never leak into global state');
  assert.equal(afterAgents.json.commands.some((command) => command.name === 'scoped-ping'), false);
});

test('startup rolls back a refused global registration to disabled; a later refused scoped registration does the same in its workspace', async (t) => {
  let alphaPath = '';
  const env = setup(t, (fixture) => {
    const { root, userHome, registry } = fixture;
    alphaPath = join(root, 'projects', 'alpha');
    mkdirSync(alphaPath, { recursive: true });
    registry.add({ id: 'w-alpha', path: alphaPath, title: 'Alpha' });
    put(userHome, '.claude/commands/explode.md', 'Explode globally: $ARGUMENTS\n');
    put(userHome, '.claude/commands/healthy.md', 'Healthy globally: $ARGUMENTS\n');
    fixture.commands.throwGlobalNames.add('explode');
    put(alphaPath, '.claude/commands/scoped-ok.md', 'Workspace healthy: $ARGUMENTS\n');
  });
  const { commands, call } = env;
  commands.throwScopedNames.add('clash');
  const base = await call('GET', '/state');
  const global = base.json;
  assert.equal(global.rules.length, 0);
  const explode = stateCommand(global, 'explode');
  assert.ok(explode, 'the refused import stays in the library as a disabled, reviewable item');
  assert.equal(explode.enabled, false);
  assert.equal(explode.registered, false);
  assert.equal(explode.source.reviewReason, 'registration');
  assert.equal(global.imports.summary.importedCommands, 2);
  assert.equal(global.imports.summary.review, 1);
  assert.equal(global.imports.summary.issues.length, 1);
  assert.match(global.imports.summary.issues[0].message, /\/explode 注册失败.*已自动禁用/u);
  assert.equal(global.imports.records.find((record) => record.path === '~/.claude/commands/explode.md').state, 'disabled');
  assert.equal(global.imports.records.find((record) => record.path === '~/.claude/commands/explode.md').reviewReason, 'registration');
  assert.equal(commands.globalMap.has('explode'), false);
  assert.equal(commands.globalMap.has('healthy'), true);
  assert.equal(stateCommand(global, 'healthy').registered, true);

  const alphaAgent = env.addAgent('a1', alphaPath);
  assert.deepEqual([...commands.scopedMaps.get(alphaAgent).keys()], ['scoped-ok']);
  assert.equal(commands.find(alphaAgent, 'healthy').description.length > 0, true);

  // New project source whose scoped registration is refused by the fake runtime.
  put(alphaPath, '.claude/commands/clash.md', '---\ndescription: Clash\n---\nClash in workspace: $ARGUMENTS\n');
  const scanned = await call('POST', '/imports/scan', { scope: 'w-alpha' });
  assert.equal(scanned.status, 200);
  assert.equal(scanned.json.ok, true);
  assert.match(scanned.json.message, /工作区「Alpha」扫描完成：新增导入规则 0 条、命令 1 条/u);
  assert.match(scanned.json.message, /其中 1 条需人工确认（已暂存为禁用）/u);
  assert.match(scanned.json.message, /1 个问题详见外部来源列表/u);
  const alpha = workspaceOf(scanned.json, 'w-alpha');
  const clash = stateCommand(alpha, 'clash');
  assert.equal(clash.enabled, false);
  assert.equal(clash.registered, false);
  assert.equal(clash.registrationError, '', 'a rolled-back command is not left as a permanently failing enabled item');
  assert.equal(clash.source.reviewReason, 'registration');
  assert.equal(commands.scopedMaps.get(alphaAgent).has('clash'), false);
  assert.equal(alpha.imports.summary.importedCommands, 1);
  assert.equal(alpha.imports.summary.review, 1);
  assert.equal(alpha.imports.summary.issues.length, 1);
  assert.match(alpha.imports.summary.issues[0].message, /\/clash 注册失败.*已自动禁用/u);
  assert.equal(alpha.imports.records.find((record) => record.path === '.claude/commands/clash.md').reviewReason, 'registration');
  // A normal state poll keeps the rolled-back state stable.
  const stable = workspaceOf((await call('GET', '/state')).json, 'w-alpha');
  assert.equal(stateCommand(stable, 'clash').enabled, false);
  assert.equal(stateCommand(stable, 'scoped-ok').registered, true);

  // Once the conflict is gone the user can enable the imported command by hand.
  commands.throwScopedNames.delete('clash');
  const enabled = await call('POST', '/commands/toggle', { scope: 'w-alpha', id: clash.id, enabled: true });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.json.ok, true);
  const reenabled = workspaceOf(enabled.json, 'w-alpha');
  assert.equal(stateCommand(reenabled, 'clash').enabled, true);
  assert.equal(stateCommand(reenabled, 'clash').registered, true);
  assert.equal(commands.scopedMaps.get(alphaAgent).has('clash'), true);
  assert.equal(reenabled.imports.records.find((record) => record.path === '.claude/commands/clash.md').state, 'enabled');
});

test('panel open/refresh and the manual scan API pick up new sources; quiet polls do not scan; guards and one-time import semantics hold', async (t) => {
  let alphaPath = '';
  const env = setup(t, (fixture) => {
    const { root, registry } = fixture;
    alphaPath = join(root, 'projects', 'alpha');
    mkdirSync(alphaPath, { recursive: true });
    registry.add({ id: 'w-alpha', path: alphaPath, title: 'Alpha' });
  });
  const { commands, addAgent, call, userHome } = env;

  const initial = await call('GET', '/state?scan=1');
  assert.equal(initial.status, 200);
  assert.equal(initial.json.rules.length, 0);
  assert.equal(initial.json.commands.length, 0);
  assert.equal(initial.json.imports.summary.importedRules, 0);
  assert.equal(initial.json.imports.summary.importedCommands, 0);
  assert.equal(workspaceOf(initial.json, 'w-alpha').rules.length, 0);

  // Files appear after startup.
  put(userHome, '.claude/commands/late-global.md', 'Late global: $ARGUMENTS\n');
  put(userHome, '.claude/commands/explode-manual.md', 'Explode in manual scan: $ARGUMENTS\n');
  put(alphaPath, 'CLAUDE.md', '# Later native\n\nNative alpha instructions.\n');
  put(alphaPath, '.claude/commands/late-scoped.md', 'Late scoped: $ARGUMENTS\n');
  put(alphaPath, '.cursor/rules/late-rule.mdc', '# Late rule\n\nApplies everywhere.\n');
  const alphaAgent = addAgent('a1', alphaPath);
  commands.throwGlobalNames.add('explode-manual');

  // Quiet periodic poll: `/state` without scan must not read external files or import anything.
  const quiet = await call('GET', '/state');
  assert.equal(quiet.status, 200);
  assert.equal(quiet.json.commands.length, 0);
  assert.equal(workspaceOf(quiet.json, 'w-alpha').rules.length, 0);
  assert.equal(workspaceOf(quiet.json, 'w-alpha').commands.length, 0);
  assert.equal(commands.globalMap.has('late-global'), false);
  assert.equal(commands.scopedMaps.get(alphaAgent).size, 0);

  // Open/Refresh (`scan=1`) imports both scopes.
  const opened = await call('GET', '/state?scan=1');
  assert.equal(opened.status, 200);
  assert.equal(stateCommand(opened.json, 'late-global').registered, true);
  assert.equal(commands.globalMap.has('late-global'), true);
  const manualFailure = stateCommand(opened.json, 'explode-manual');
  assert.equal(manualFailure.enabled, false);
  assert.equal(manualFailure.source.reviewReason, 'registration');
  assert.equal(commands.globalMap.has('explode-manual'), false);
  assert.equal(opened.json.imports.summary.importedCommands, 2);
  assert.equal(opened.json.imports.summary.review, 1);
  const alphaOpened = workspaceOf(opened.json, 'w-alpha');
  assert.deepEqual(alphaOpened.rules.map((rule) => [rule.title, rule.enabled]), [['Late rule', true]]);
  assert.equal(stateCommand(alphaOpened, 'late-scoped').registered, true);
  assert.equal(commands.scopedMaps.get(alphaAgent).has('late-scoped'), true);
  assert.equal(commands.globalMap.has('late-scoped'), false);
  assert.equal(alphaOpened.imports.summary.native, 1, 'only the pre-existing CLAUDE.md was native at scan time');
  assert.equal(alphaOpened.imports.records.some((record) => record.path === 'CLAUDE.md' && record.state === 'native'), true);
  assert.match(readFileSync(join(alphaPath, 'AGENTS.md'), 'utf8'), /### Late rule\n\nApplies everywhere\./u);
  assert.equal(readFileSync(join(alphaPath, 'AGENTS.md'), 'utf8').includes('Native alpha instructions.'), false);

  // Repeating the scan is idempotent and does not duplicate registrations.
  const again = await call('GET', '/state?scan=1');
  assert.equal(again.json.imports.summary.importedRules, 0);
  assert.equal(again.json.imports.summary.importedCommands, 0);
  assert.equal(workspaceOf(again.json, 'w-alpha').imports.summary.importedRules, 0);
  assert.equal(workspaceOf(again.json, 'w-alpha').imports.summary.importedCommands, 0);
  assert.equal(again.json.commands.filter((command) => command.name === 'late-global').length, 1);
  assert.equal(workspaceOf(again.json, 'w-alpha').rules.filter((rule) => rule.title === 'Late rule').length, 1);
  assert.equal(commands.globalMap.has('late-global'), true);

  // Manual scan API guards.
  const wrongMethod = await call('GET', '/imports/scan');
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, 'POST');
  const crossOrigin = await call('POST', '/imports/scan', { scope: 'global' }, { origin: 'https://evil.example' });
  assert.equal(crossOrigin.status, 403);
  assert.match(crossOrigin.json.error, /跨源/u);
  const crossSite = await call('POST', '/imports/scan', { scope: 'global' }, { 'sec-fetch-site': 'cross-site' });
  assert.equal(crossSite.status, 403);
  const badScope = await call('POST', '/imports/scan', { scope: 'missing-workspace' });
  assert.equal(badScope.status, 400);
  assert.match(badScope.json.error, /工作区不存在/u);
  const badType = await call('POST', '/imports/scan', { scope: 42 });
  assert.equal(badType.status, 400);
  assert.equal(commands.globalMap.has('late-global'), true);

  // Scope-limited manual scan: only the named workspace is scanned.
  put(userHome, '.claude/commands/fresh-global.md', 'Fresh global: $ARGUMENTS\n');
  put(alphaPath, '.claude/commands/fresh-ws.md', 'Fresh workspace: $ARGUMENTS\n');
  const scanWorkspace = await call('POST', '/imports/scan', { scope: 'w-alpha' });
  assert.equal(scanWorkspace.status, 200);
  assert.equal(scanWorkspace.json.ok, true);
  assert.match(scanWorkspace.json.message, /工作区「Alpha」扫描完成：新增导入规则 0 条、命令 1 条/u);
  assert.equal(stateCommand(workspaceOf(scanWorkspace.json, 'w-alpha'), 'fresh-ws').registered, true);
  assert.equal(commands.globalMap.has('fresh-global'), false, 'workspace scan did not scan the global scope');
  assert.equal(scanWorkspace.json.commands.some((command) => command.name === 'fresh-global'), false);
  assert.equal(workspaceOf(scanWorkspace.json, 'w-alpha').imports.summary.scope, 'workspace');

  const scanGlobal = await call('POST', '/imports/scan', { scope: 'global' });
  assert.equal(scanGlobal.status, 200);
  assert.match(scanGlobal.json.message, /全局作用域扫描完成：新增导入规则 0 条、命令 1 条/u);
  assert.equal(commands.globalMap.has('fresh-global'), true);
  assert.equal(stateCommand(scanGlobal.json, 'fresh-global').registered, true);
  assert.equal(scanGlobal.json.imports.summary.scope, 'global');

  // Manual scan returns the complete fresh panel state in the same shape as GET /state.
  assert.equal(scanGlobal.json.workspaces.length, 1);
  assert.equal(Array.isArray(scanGlobal.json.workspaces[0].imports.records), true);

  // Deleting an imported command and scanning again does not resurrect it.
  const freshId = stateCommand(scanGlobal.json, 'fresh-global').id;
  const removed = await call('POST', '/commands/delete', { scope: 'global', id: freshId });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.ok, true);
  assert.equal(commands.globalMap.has('fresh-global'), false);
  const afterDeleteScan = await call('POST', '/imports/scan', { scope: 'global' });
  assert.equal(afterDeleteScan.status, 200);
  assert.equal(afterDeleteScan.json.commands.some((command) => command.name === 'fresh-global'), false);
  assert.equal(commands.globalMap.has('fresh-global'), false);
  const removedRecord = afterDeleteScan.json.imports.records.find((record) => record.path === '~/.claude/commands/fresh-global.md');
  assert.equal(removedRecord.state, 'removed');
  assert.match(afterDeleteScan.json.message, /新增导入规则 0 条、命令 0 条/u);
});

test('a corrupt import ledger is reported per scope without breaking panel state or other scopes', async (t) => {
  let alphaPath = '';
  const env = setup(t, (fixture) => {
    const { root, registry } = fixture;
    alphaPath = join(root, 'projects', 'alpha');
    mkdirSync(alphaPath, { recursive: true });
    registry.add({ id: 'w-alpha', path: alphaPath, title: 'Alpha' });
  });
  const { call } = env;
  // Corrupt the workspace ledger and add a perfectly valid source there.
  put(alphaPath, '.claude/commands/good.md', 'Good command: $ARGUMENTS\n');
  mkdirSync(dirname(importer.importsFile(core.createWorkspaceStore(env.store, { id: 'w-alpha', path: alphaPath }))), { recursive: true });
  writeFileSync(importer.importsFile(core.createWorkspaceStore(env.store, { id: 'w-alpha', path: alphaPath })), '{broken', 'utf8');
  const state = await call('GET', '/state?scan=1');
  assert.equal(state.status, 200);
  assert.equal(state.json.ok, true);
  assert.equal(state.json.imports.loadProblem, '', 'global scope unaffected');
  const alpha = workspaceOf(state.json, 'w-alpha');
  assert.match(alpha.imports.loadProblem, /导入记录文件已损坏/u);
  assert.equal(alpha.rules.length, 0);
  assert.equal(alpha.commands.length, 0);

  const manual = await call('POST', '/imports/scan', { scope: 'w-alpha' });
  assert.equal(manual.status, 400);
  assert.equal(manual.json.ok, false);
  assert.match(manual.json.error, /导入记录文件已损坏/u);
  const after = await call('GET', '/state');
  assert.equal(after.status, 200);
  assert.match(workspaceOf(after.json, 'w-alpha').imports.loadProblem, /导入记录文件已损坏/u);
  assert.equal(after.json.workspaces.length, 1);
});
