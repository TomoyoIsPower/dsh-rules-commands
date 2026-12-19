import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import * as core from '../lib/core.js';
import { apply, API_PREFIX } from '../index.js';

function createFakeCommands() {
  const map = new Map();
  return {
    map,
    throwOnRegister: new Set(),
    register(definition) {
      if (this.throwOnRegister.has(definition.name)) {
        throw new Error(`register refused "${definition.name}"`);
      }
      if (map.has(definition.name)) throw new Error(`command "${definition.name}" is already registered`);
      map.set(definition.name, definition);
      return () => { if (map.get(definition.name) === definition) map.delete(definition.name); };
    },
    find(_agent, name) { return map.get(name); },
    list(_agent) {
      return [...map.values()]
        .map((definition) => ({ name: definition.name, description: definition.description, ...(definition.input ? { input: definition.input } : {}) }))
        .sort((a, b) => (a.name < b.name ? -1 : 1));
    },
    seed(name, description = '内置命令') {
      map.set(name, { name, description, handler: () => ({ kind: 'success' }) });
    },
  };
}

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-rules-host-'));
  const store = core.createStore(home);
  const commands = createFakeCommands();
  const routes = [];
  const disposers = [];
  const ctx = {
    commands,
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
  return { home, store, commands, routes, ctx, dispose, route, call };
}

test('apply registers only enabled stored commands and removes them on teardown', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-rules-startup-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = core.createStore(home);
  const enabled = core.saveCommand(store, { name: 'hello', template: '请热情地欢迎：$ARGUMENTS' });
  const disabled = core.saveCommand(store, { name: 'off', template: '不要注册我' });
  core.toggleCommand(store, disabled.command.id, false);

  const env = setup(t);
  // setup used its own home; build a second environment against the prepared home.
  const commands = createFakeCommands();
  const routes = [];
  const disposers = [];
  const ctx = {
    commands,
    webServer: {
      register(route) {
        routes.push(route);
        return () => { const index = routes.indexOf(route); if (index !== -1) routes.splice(index, 1); };
      },
    },
    effect(callback) { const d = callback(); if (typeof d === 'function') disposers.push(d); return d; },
    logger: { warn() {} },
  };
  apply(ctx, { dshHome: home, userHome: join(home, 'user-home') });
  assert.deepEqual([...commands.map.keys()], ['hello']);
  const definition = commands.map.get('hello');
  assert.equal(definition.name, 'hello');
  assert.equal(typeof definition.handler, 'function');
  assert.match(definition.input.hint, /\$ARGUMENTS/);

  const followups = [];
  const result = definition.handler({ rawInput: ' 世界 ', agent: { followup(message) { followups.push(message); } } });
  assert.equal(result.kind, 'success');
  assert.equal(followups.length, 1);
  const message = followups[0];
  assert.equal(typeof message.id, 'string');
  assert.ok(message.id.length >= 16, 'message id must be a real random UUID');
  assert.equal(message.role, 'user');
  assert.deepEqual(message.content, [{ type: 'text', text: '请热情地欢迎：世界' }]);
  assert.deepEqual(message.source, { kind: 'user' });

  const missing = definition.handler({ rawInput: '   ', agent: { followup() { throw new Error('must not send incomplete prompt'); } } });
  assert.equal(missing.kind, 'error');
  assert.match(missing.text, /需要参数/);

  while (disposers.length > 0) disposers.pop()();
  assert.equal(commands.map.size, 0, 'all commands must be unregistered when the plugin disposes');
  assert.equal(routes.length, 0);
  assert.equal(env.routes.length, 1);
  void enabled;
});

test('the route is a prefix route with required authentication', (t) => {
  const { route, routes, call } = setup(t);
  assert.equal(routes.length, 1);
  assert.equal(route.kind, 'prefix');
  assert.equal(route.path, API_PREFIX);
  assert.equal(route.auth, 'required');
  assert.equal(typeof route.handler, 'function');
  void call;
});

test('HTTP rules flow: create, update, disable, enable, delete', async (t) => {
  const { call, store } = setup(t);
  let res = await call('GET', '/state');
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.deepEqual(res.json.rules, []);
  assert.equal(res.json.agentsMd.exists, false);
  assert.equal(res.json.runtime.loadProblem, '');

  res = await call('POST', '/rules/save', { title: '中文优先', body: '始终使用简体中文回答。' });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.ok, true);
  assert.match(res.json.message, /已保存/);
  assert.equal(res.json.rules.length, 1);
  assert.equal(res.json.rules[0].enabled, true);
  const id = res.json.rules[0].id;
  let agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.includes('### 中文优先\n\n始终使用简体中文回答。'));

  res = await call('POST', '/rules/save', { id, title: '中文优先（修订）', body: '所有回答都用简体中文。', enabled: true });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.rules[0].title, '中文优先（修订）');
  agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.includes('所有回答都用简体中文。'));
  assert.ok(!agents.includes('始终使用简体中文回答。'));

  res = await call('POST', '/rules/toggle', { id, enabled: false });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.rules[0].enabled, false);
  agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(!agents.includes('所有回答都用简体中文。'));
  assert.ok(!agents.includes('中文优先（修订）'));

  res = await call('POST', '/rules/toggle', { id, enabled: true });
  assert.equal(res.status, 200, res.body);
  assert.ok(readFileSync(store.agentsFile, 'utf8').includes('所有回答都用简体中文。'));

  res = await call('POST', '/rules/delete', { id });
  assert.equal(res.status, 200, res.body);
  assert.deepEqual(res.json.rules, []);
  agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(!agents.includes('中文优先（修订）'));
  assert.ok(agents.includes(core.BEGIN_MARKER));

  // Validation error is returned as JSON, not a crash.
  res = await call('POST', '/rules/save', { title: '   ', body: 'x' });
  assert.equal(res.status, 400);
  assert.equal(res.json.ok, false);
  assert.match(res.json.error, /标题不能为空/);

  // Method / route guards.
  res = await call('GET', '/rules/save');
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, 'POST');
  res = await call('POST', '/state', {});
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, 'GET');
  res = await call('POST', '/nope', {});
  assert.equal(res.status, 404);
  res = await call('GET', '/nope');
  assert.equal(res.status, 404);
});

test('existing AGENTS.md content is preserved when saved through the API', async (t) => {
  const { call, store } = setup(t);
  const original = '# 手写规则\n\n不要删除这段。\n';
  writeFileSync(store.agentsFile, original, 'utf8');
  const res = await call('POST', '/rules/save', { title: '新增规则', body: '新增正文' });
  assert.equal(res.status, 200, res.body);
  const agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.startsWith(original));
  assert.ok(agents.includes('### 新增规则'));
  assert.ok(res.json.agentsMd.unmanagedText.includes('不要删除这段。'));
  assert.equal(res.json.agentsMd.content, agents);
});

test('HTTP commands flow: create → registered → invoke → disable → enable → rename → delete', async (t) => {
  const { call, commands, store } = setup(t);
  commands.seed('compact', 'Compact older conversation history');

  let res = await call('GET', '/state');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.commands, []);
  assert.deepEqual(res.json.runtime.otherCommands.map((c) => c.name), ['compact']);

  res = await call('POST', '/commands/save', { name: 'hello', description: '', template: '请热情地欢迎：$ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.commands.length, 1);
  const created = res.json.commands[0];
  assert.equal(created.name, 'hello');
  assert.equal(created.registered, true);
  assert.equal(created.registrationError, '');
  assert.equal(created.description, '请热情地欢迎：');
  assert.ok(res.json.runtime.registered.includes('hello'));
  assert.deepEqual(res.json.runtime.otherCommands.map((c) => c.name), ['compact']);
  assert.ok(commands.map.has('hello'));
  assert.equal(commands.map.has('compact'), true, 'must not touch built-in commands');
  assert.equal(existsSync(store.commandsFile), true);

  let followups = [];
  let invocationResult = commands.map.get('hello').handler({ rawInput: ' 新朋友 ', agent: { followup(message) { followups.push(message); } } });
  assert.equal(invocationResult.kind, 'success');
  assert.equal(followups[0].content[0].text, '请热情地欢迎：新朋友');

  res = await call('POST', '/commands/toggle', { id: created.id, enabled: false });
  assert.equal(res.status, 200, res.body);
  assert.equal(res.json.commands[0].enabled, false);
  assert.equal(res.json.commands[0].registered, false);
  assert.equal(commands.map.has('hello'), false, 'disabled command must not be registered');
  assert.equal(commands.map.has('compact'), true);
  assert.equal(core.readCommands(store)[0].template, '请热情地欢迎：$ARGUMENTS', 'content is kept while disabled');

  res = await call('POST', '/commands/toggle', { id: created.id, enabled: true });
  assert.equal(res.status, 200, res.body);
  assert.equal(commands.map.has('hello'), true);
  assert.equal(res.json.commands[0].registered, true);

  // Editing keeps the same command name but replaces the handler with the new template.
  res = await call('POST', '/commands/save', { id: created.id, name: 'hello', template: '更新后的 $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  followups = [];
  commands.map.get('hello').handler({ rawInput: '内容', agent: { followup(message) { followups.push(message); } } });
  assert.equal(followups[0].content[0].text, '更新后的 内容');

  // Rename.
  res = await call('POST', '/commands/save', { id: created.id, name: 'welcome', template: '欢迎 $ARGUMENTS' });
  assert.equal(res.status, 200, res.body);
  assert.equal(commands.map.has('hello'), false);
  assert.equal(commands.map.has('welcome'), true);
  assert.ok(res.json.runtime.registered.includes('welcome'));
  assert.ok(!res.json.runtime.registered.includes('hello'));

  // Missing placeholder arguments never call followup.
  invocationResult = commands.map.get('welcome').handler({ rawInput: ' ', agent: { followup() { throw new Error('must not send'); } } });
  assert.equal(invocationResult.kind, 'error');

  res = await call('POST', '/commands/delete', { id: created.id });
  assert.equal(res.status, 200, res.body);
  assert.deepEqual(res.json.commands, []);
  assert.equal(commands.map.has('welcome'), false);
  assert.equal(commands.map.has('compact'), true);

  // Invalid name → 400, unknown id → 400.
  res = await call('POST', '/commands/save', { name: 'Bad Name', template: 'x' });
  assert.equal(res.status, 400);
  assert.equal(res.json.ok, false);
  res = await call('POST', '/rules/toggle', { id: 'missing', enabled: false });
  assert.equal(res.status, 400);
});

test('a name held by another plugin is rejected before saving; a registration-time conflict is rolled back', async (t) => {
  const { call, commands, store } = setup(t);
  commands.seed('rules', '占用的命令名');
  let res = await call('POST', '/commands/save', { name: 'rules', template: '我的规则命令' });
  assert.equal(res.status, 409, res.body);
  assert.equal(res.json.ok, false);
  assert.match(res.json.error, /已被系统或其他插件占用/);
  assert.equal(existsSync(store.commandsFile), false, 'no store write on a pre-checked conflict');

  // A command that only fails inside register() must be rolled back from the store.
  commands.throwOnRegister.add('boom');
  res = await call('POST', '/commands/save', { name: 'boom', template: '会注册失败的命令' });
  assert.equal(res.status, 409, res.body);
  assert.equal(res.json.ok, false);
  assert.match(res.json.error, /无法注册/);
  res = await call('GET', '/state');
  assert.deepEqual(res.json.commands, []);
  assert.deepEqual(core.readCommands(store), []);
  assert.equal(commands.map.has('boom'), false);
  assert.equal(commands.map.has('rules'), true);

  // A disabled command with the colliding name can be stored; enabling it is refused.
  commands.throwOnRegister.delete('boom');
  res = await call('POST', '/commands/save', { name: 'safe', template: '无害内容' });
  assert.equal(res.status, 200, res.body);
  const id = res.json.commands[0].id;
  await call('POST', '/commands/toggle', { id, enabled: false });
  commands.seed('safe', '后来被其他插件占用');
  res = await call('POST', '/commands/toggle', { id, enabled: true });
  assert.equal(res.status, 409, res.body);
  assert.match(res.json.error, /已被系统或其他插件占用/);
  assert.equal(core.readCommands(store)[0].enabled, false, 'refused enable must leave the command disabled');
  assert.equal(commands.map.get('safe').description, '后来被其他插件占用', 'other plugin command must stay untouched');
});

test('HTTP guards: malformed JSON, oversized body, wrong types and cross-origin', async (t) => {
  const { call, commands } = setup(t);
  let res = await call('POST', '/rules/save', '{ broken');
  assert.equal(res.status, 400);
  assert.equal(res.json.ok, false);
  assert.match(res.json.error, /JSON/);

  res = await call('POST', '/rules/save', '[]');
  assert.equal(res.status, 400);
  assert.match(res.json.error, /JSON 对象/);

  res = await call('POST', '/rules/save', '');
  assert.equal(res.status, 400);
  assert.match(res.json.error, /为空/);

  res = await call('POST', '/rules/save', { title: 'A', body: 'B' }, { origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  assert.equal(res.json.ok, false);

  res = await call('POST', '/rules/save', { title: 'A', body: 'B' }, { 'sec-fetch-site': 'cross-site' });
  assert.equal(res.status, 403);

  // Same-origin with explicit port must be accepted.
  res = await call('POST', '/commands/save', { name: 'sameorigin', template: 'ok' }, { origin: 'http://127.0.0.1:3613', 'sec-fetch-site': 'same-origin' });
  assert.equal(res.status, 200, res.body);
  const id = res.json.commands[0].id;
  await call('POST', '/commands/delete', { id });

  res = await call('POST', '/commands/toggle', { id: 'x', enabled: 'yes' });
  assert.equal(res.status, 400);
  assert.ok(commands.map.size === 0);

  const huge = JSON.stringify({ title: 'x', body: 'y'.repeat(600 * 1024) });
  res = await call('POST', '/rules/save', huge);
  assert.equal(res.status, 413);
  assert.equal(res.json.ok, false);
});

test('a malformed command store is reported via runtime.loadProblem without breaking other features', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-rules-badstore-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = core.createStore(home);
  mkdirSync(store.dataDir, { recursive: true });
  writeFileSync(store.commandsFile, '{ nope', 'utf8');
  const commands = createFakeCommands();
  const routes = [];
  const ctx = {
    commands,
    webServer: { register(route) { routes.push(route); return () => {}; } },
    effect(callback) { return callback(); },
    logger: { warn() {} },
  };
  apply(ctx, { dshHome: home, userHome: join(home, 'user-home') });
  const req = Readable.from([]);
  req.method = 'GET';
  req.url = `${API_PREFIX}/state`;
  req.headers = { host: '127.0.0.1:3613' };
  const res = { statusCode: 0, headers: {}, writableEnded: false, destroyed: false, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; this.writableEnded = true; } };
  await routes[0].handler(req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).ok, false);
  assert.match(JSON.parse(res.body).error, /已损坏/);
  assert.equal(readFileSync(store.commandsFile, 'utf8'), '{ nope');
});
