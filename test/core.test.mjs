import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as core from '../lib/core.js';

function fresh(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-rules-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, store: core.createStore(home) };
}

test('empty store: snapshot has no rules, no commands, no AGENTS.md', (t) => {
  const { store } = fresh(t);
  const snap = core.snapshot(store);
  assert.deepEqual(snap.rules, []);
  assert.deepEqual(snap.commands, []);
  assert.equal(snap.agentsMd.exists, false);
  assert.equal(snap.agentsMd.managed, false);
  assert.equal(snap.agentsMd.markerError, '');
  assert.equal(existsSync(store.agentsFile), false);
});

test('saving rules materialises a managed block in AGENTS.md and keeps the library', (t) => {
  const { store } = fresh(t);
  const first = core.saveRule(store, { title: '中文优先', body: '始终使用简体中文回答。' });
  assert.equal(first.created, true);
  assert.equal(first.rule.enabled, true);
  let agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.includes(core.BEGIN_MARKER));
  assert.ok(agents.includes(core.END_MARKER));
  assert.ok(agents.includes('### 中文优先'));
  assert.ok(agents.includes('始终使用简体中文回答。'));

  const second = core.saveRule(store, { title: '安全边界', body: '- 不泄露凭据\n- 不执行破坏性命令' });
  assert.equal(second.created, true);
  agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.indexOf('### 中文优先') < agents.indexOf('### 安全边界'));
  assert.equal(agents.split(core.BEGIN_MARKER).length - 1, 1);

  const snap = core.snapshot(store);
  assert.equal(snap.rules.length, 2);
  assert.equal(snap.agentsMd.managed, true);
  assert.equal(snap.agentsMd.markerError, '');
  assert.equal(snap.agentsMd.unmanagedText.trim(), '');
});

test('updating a rule replaces its title/body without disturbing siblings', (t) => {
  const { store } = fresh(t);
  const a = core.saveRule(store, { title: 'A', body: 'alpha' });
  core.saveRule(store, { title: 'B', body: 'beta' });
  const updated = core.saveRule(store, { id: a.rule.id, title: 'A2', body: 'alpha-2' });
  assert.equal(updated.created, false);
  assert.equal(updated.rule.id, a.rule.id);
  const agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(!agents.includes('### A\n'));
  assert.ok(agents.includes('### A2\n\nalpha-2'));
  assert.ok(agents.includes('### B\n\nbeta'));
  assert.equal(core.readRules(store).length, 2);
});

test('disabling a rule removes it from AGENTS.md but keeps it in rules.json; enabling restores it', (t) => {
  const { store } = fresh(t);
  const a = core.saveRule(store, { title: '可关闭规则', body: '这是一条可关闭的规则正文' });
  core.saveRule(store, { title: '常驻规则', body: '常驻正文' });
  const off = core.toggleRule(store, a.rule.id, false);
  assert.equal(off.rule.enabled, false);
  let agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(!agents.includes('可关闭规则'));
  assert.ok(!agents.includes('这是一条可关闭的规则正文'));
  assert.ok(agents.includes('常驻正文'));
  const stored = core.readRules(store);
  assert.equal(stored.length, 2);
  assert.equal(stored.find((r) => r.id === a.rule.id).enabled, false);
  const on = core.toggleRule(store, a.rule.id, true);
  assert.equal(on.rule.enabled, true);
  agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.includes('### 可关闭规则'));
  assert.ok(agents.includes('这是一条可关闭的规则正文'));
});

test('deleting rules removes them everywhere and leaves a valid empty block', (t) => {
  const { store } = fresh(t);
  const a = core.saveRule(store, { title: 'A', body: 'alpha' });
  const b = core.saveRule(store, { title: 'B', body: 'beta' });
  core.deleteRule(store, a.rule.id);
  assert.deepEqual(core.readRules(store).map((r) => r.title), ['B']);
  core.deleteRule(store, b.rule.id);
  const agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.includes(core.BEGIN_MARKER));
  assert.ok(agents.includes(core.END_MARKER));
  assert.ok(!agents.includes('### A'));
  assert.ok(!agents.includes('### B'));
  assert.equal(core.snapshot(store).agentsMd.managed, true);
  assert.throws(() => core.deleteRule(store, b.rule.id), /不存在/);
});

test('existing AGENTS.md content is preserved byte-for-byte outside the managed block', (t) => {
  const { store } = fresh(t);
  const custom = '# 我自己的说明\n\n这段文字不能被面板改动。\n\n- 第一条\n- 第二条\n';
  writeFileSync(store.agentsFile, custom, 'utf8');
  core.saveRule(store, { title: '面板规则', body: '面板正文' });
  let agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.startsWith(`${custom}\n${core.BEGIN_MARKER}`), 'original text must stay intact before the block');
  assert.equal(agents.slice(agents.indexOf(core.END_MARKER) + core.END_MARKER.length), '\n');
  const snap = core.snapshot(store);
  assert.ok(snap.agentsMd.unmanagedText.startsWith('# 我自己的说明\n\n这段文字不能被面板改动。'));
  assert.equal(snap.agentsMd.unmanagedText.includes('面板规则'), false);

  core.saveRule(store, { title: '第二条面板规则', body: '第二段正文' });
  agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.startsWith(custom));
  assert.equal(agents.split(core.BEGIN_MARKER).length, 2, 'must not append a second block');
  assert.equal((agents.match(/^# 我自己的说明$/gmu) || []).length, 1);
});

test('a file without the managed block that ends with one newline is extended without changing it', (t) => {
  const { store } = fresh(t);
  writeFileSync(store.agentsFile, 'existing\n', 'utf8');
  core.saveRule(store, { title: 'R', body: 'b' });
  const agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.startsWith(`existing\n\n${core.BEGIN_MARKER}`));
});

test('partial or duplicated managed markers are refused and the file is left untouched', (t) => {
  const { store } = fresh(t);
  const broken = `# 原文件\n\n${core.BEGIN_MARKER}\n### 残留\n`;
  writeFileSync(store.agentsFile, broken, 'utf8');
  assert.throws(() => core.saveRule(store, { title: 'X', body: 'x' }), /托管标记不完整/);
  assert.equal(readFileSync(store.agentsFile, 'utf8'), broken);
  assert.equal(existsSync(store.rulesFile), false, 'no partial store write on refusal');
  const snap = core.snapshot(store);
  assert.match(snap.agentsMd.markerError, /托管标记不完整/);
  assert.equal(snap.agentsMd.managed, false);

  const doubled = `${core.BEGIN_MARKER}\n${core.END_MARKER}\n${core.BEGIN_MARKER}\n${core.END_MARKER}\n`;
  writeFileSync(store.agentsFile, doubled, 'utf8');
  assert.throws(() => core.saveRule(store, { title: 'X', body: 'x' }), /多组/);
  assert.equal(readFileSync(store.agentsFile, 'utf8'), doubled);
});

test('every AGENTS.md write leaves a timestamped backup; old backups are pruned', (t) => {
  const { store } = fresh(t);
  writeFileSync(store.agentsFile, '# 原始规则\n', 'utf8');
  const r = core.saveRule(store, { title: 'R', body: 'v1' });
  let backups = readdirSync(store.backupDir).filter((n) => n.endsWith('.bak'));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(store.backupDir, backups[0]), 'utf8'), '# 原始规则\n');
  assert.ok(r.backup && r.backup.startsWith('AGENTS.md-'));
  for (let i = 0; i < 25; i += 1) core.toggleRule(store, r.rule.id, i % 2 === 0);
  backups = readdirSync(store.backupDir).filter((n) => n.endsWith('.bak'));
  assert.ok(backups.length <= core.LIMITS.backupKeep, `expected <= ${core.LIMITS.backupKeep} backups, got ${backups.length}`);
  assert.ok(backups.length >= core.LIMITS.backupKeep, 'newer backups must be kept');
});

test('rule validation rejects empty titles, newlines, oversized values and marker injection', (t) => {
  const { store } = fresh(t);
  assert.throws(() => core.saveRule(store, { title: '   ', body: 'x' }), /标题不能为空/);
  assert.throws(() => core.saveRule(store, { title: 'a\nb', body: 'x' }), /不能包含换行/);
  assert.throws(() => core.saveRule(store, { title: 'x'.repeat(core.LIMITS.ruleTitle + 1), body: 'x' }), /最多/);
  assert.throws(() => core.saveRule(store, { title: 'ok', body: `${core.END_MARKER}\nhack` }), /不能包含/);
  assert.throws(() => core.saveRule(store, { title: 'ok', body: 'x'.repeat(core.LIMITS.ruleBody + 1) }), /最多/);
  assert.equal(existsSync(store.agentsFile), false);
  const saved = core.saveRule(store, { title: '仅标题', body: '   ' });
  assert.equal(saved.rule.body, '');
  assert.ok(readFileSync(store.agentsFile, 'utf8').includes('### 仅标题'));
});

test('leave rule body formatting intact (only outer whitespace is trimmed)', (t) => {
  const { store } = fresh(t);
  const body = '第一行\n\n- 列表一\n- 列表二\n  - 嵌套\n\n```js\nconst x = 1;\n```';
  core.saveRule(store, { title: '格式', body: `\n${body}\n` });
  const agents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(agents.includes(`### 格式\n\n${body}\n`));
});

test('commands: save, read, rename, toggle, delete and persistence', (t) => {
  const { store } = fresh(t);
  const created = core.saveCommand(store, { name: '/hello', description: '', template: '请热情地欢迎我。' });
  assert.equal(created.created, true);
  assert.equal(created.command.name, 'hello');
  assert.equal(created.command.enabled, true);
  assert.equal(created.command.description, '请热情地欢迎我。');
  assert.equal(existsSync(store.commandsFile), true);
  assert.deepEqual(core.readCommands(store).map((c) => c.name), ['hello']);

  const renamed = core.saveCommand(store, { id: created.command.id, name: 'hi', template: '请热情地欢迎我。', enabled: true });
  assert.equal(renamed.command.name, 'hi');
  assert.equal(renamed.command.id, created.command.id);
  assert.deepEqual(core.readCommands(store).map((c) => c.name), ['hi']);

  const second = core.saveCommand(store, { name: 'summarize', template: '请用一句话总结：$ARGUMENTS' });
  assert.equal(second.command.description, '请用一句话总结：');
  assert.throws(() => core.saveCommand(store, { name: 'hi', template: 'dupe' }), /已经存在/);

  const disabled = core.toggleCommand(store, created.command.id, false);
  assert.equal(disabled.command.enabled, false);
  assert.equal(core.readCommands(store).find((c) => c.name === 'hi').enabled, false);

  assert.throws(() => core.toggleCommand(store, 'missing', true), /不存在/);
  core.deleteCommand(store, created.command.id);
  assert.deepEqual(core.readCommands(store).map((c) => c.name), ['summarize']);
  assert.throws(() => core.deleteCommand(store, created.command.id), /不存在/);
});

test('command validation: name rules, description default/limit, template limits', (t) => {
  const { store } = fresh(t);
  for (const bad of ['', '1abc', 'BadName', 'has space', 'a/b', 'dot.name', '中文命令', '-dash', 'x'.repeat(core.LIMITS.commandName + 1)]) {
    assert.throws(() => core.saveCommand(store, { name: bad, template: 't' }), (err) => err instanceof core.UserError, `name ${JSON.stringify(bad)} should fail`);
  }
  for (const good of ['a', 'hello-world', 'hello_world', 'a1', 'x'.repeat(core.LIMITS.commandName)]) {
    const saved = core.saveCommand(store, { name: good, template: 't' });
    assert.equal(saved.command.name, good);
    core.deleteCommand(store, saved.command.id);
  }
  assert.throws(() => core.saveCommand(store, { name: 'x', template: '   ' }), /模板不能为空/);
  assert.throws(() => core.saveCommand(store, { name: 'x', template: 't'.repeat(core.LIMITS.commandTemplate + 1) }), /最多/);
  assert.throws(() => core.saveCommand(store, { name: 'x', template: 't', description: 'd'.repeat(core.LIMITS.commandDescription + 1) }), /最多/);

  const derived = core.saveCommand(store, { name: 'derive', template: '\n\n  ## 总结下面这段文字  \n第二行' });
  assert.equal(derived.command.description, '总结下面这段文字');
  const longDefault = core.saveCommand(store, { name: 'longish', template: '长'.repeat(200) });
  assert.ok(longDefault.command.description.length <= 73);
  assert.ok(longDefault.command.description.endsWith('…'));
  const explicit = core.saveCommand(store, { name: 'explicit', template: 'hello', description: '  自定义   说明  ' });
  assert.equal(explicit.command.description, '自定义 说明');
});

test('template expansion: plain templates and appended arguments', () => {
  assert.deepEqual(core.renderCommandTemplate('请热情地欢迎我。', '', 'hello'), { ok: true, text: '请热情地欢迎我。', mode: 'plain' });
  assert.deepEqual(core.renderCommandTemplate('请生成周报', ' 本月收入 5 万 ', 'weekly'), { ok: true, text: '请生成周报\n本月收入 5 万', mode: 'append' });
  assert.deepEqual(core.renderCommandTemplate('echo $10', 'x', 'ten'), { ok: true, text: 'echo $10\nx', mode: 'append' });
});

test('derived command descriptions drop placeholder syntax and stay readable', () => {
  assert.equal(core.defaultCommandDescription('请用一句话总结：$ARGUMENTS', 'summarize'), '请用一句话总结：');
  assert.equal(core.defaultCommandDescription('$ARGUMENTS', 'only'), '自定义命令 /only');
  assert.equal(core.defaultCommandDescription('Compare $1 and $2', 'cmp'), 'Compare and');
  assert.equal(core.defaultCommandDescription('Use $10 for flags', 'flags'), 'Use $10 for flags');
  assert.equal(core.defaultCommandDescription('  ## 总结下面这段文字  \n第二行', 'sum'), '总结下面这段文字');
});

test('template expansion: $ARGUMENTS and $1..$9, including missing argument errors', () => {
  assert.equal(core.renderCommandTemplate('请总结：$ARGUMENTS', '  本周   工作进展 ', 'sum').text, '请总结：本周   工作进展');
  const twice = core.renderCommandTemplate('第一处：$ARGUMENTS；第二处：$ARGUMENTS', 'A B', 'twice');
  assert.equal(twice.ok, true);
  assert.equal(twice.text, '第一处：A B；第二处：A B');
  assert.deepEqual(core.renderCommandTemplate('/compare $1 vs $2', 'rust go', 'compare'), { ok: true, text: '/compare rust vs go', mode: 'placeholders' });
  assert.equal(core.renderCommandTemplate('重复 $1 和 $1', 'same', 'repeat').text, '重复 same 和 same');
  assert.equal(core.renderCommandTemplate('混合 $1 与 [$ARGUMENTS]', 'one two three', 'mix').text, '混合 one 与 [one two three]');
  const missing1 = core.renderCommandTemplate('请用一句话总结：$ARGUMENTS', '   ', 'summarize');
  assert.equal(missing1.ok, false);
  assert.match(missing1.error, /需要参数/);
  assert.match(missing1.error, /\/summarize/);
  const missing2 = core.renderCommandTemplate('/compare $1 vs $2', 'onlyone', 'compare');
  assert.equal(missing2.ok, false);
  assert.match(missing2.error, /\$2/);
  assert.equal(core.renderCommandTemplate('第二参数:$2 第一参数:$1', 'a b', 'swap').text, '第二参数:b 第一参数:a');
});

test('a malformed data file fails loudly and is never overwritten', (t) => {
  const { store } = fresh(t);
  mkdirSync(store.dataDir, { recursive: true });
  writeFileSync(store.rulesFile, '{ not valid json', 'utf8');
  writeFileSync(store.commandsFile, '[]', 'utf8');
  assert.throws(() => core.saveRule(store, { title: 'T', body: 'B' }), /已损坏/);
  assert.equal(readFileSync(store.rulesFile, 'utf8'), '{ not valid json');
  assert.equal(existsSync(store.agentsFile), false);

  writeFileSync(store.rulesFile, '{"rules":"nope"}', 'utf8');
  assert.throws(() => core.readRules(store), /格式无法识别/);
});

test('readers tolerate legacy shapes and skip invalid stored entries', (t) => {
  const { store } = fresh(t);
  mkdirSync(store.dataDir, { recursive: true });
  writeFileSync(store.rulesFile, JSON.stringify([
    { id: 'r1', title: 'T', body: 'B' },
    { id: 'r1', title: 'duplicate-id', body: 'drop' },
    { id: 'r2', title: 7, body: 'drop' },
  ]), 'utf8');
  assert.deepEqual(core.readRules(store).map((r) => r.id), ['r1']);
  assert.equal(core.readRules(store)[0].enabled, true);

  writeFileSync(store.commandsFile, JSON.stringify({
    version: 1,
    commands: [
      { id: 'c1', name: 'good', description: '', template: 'hello' },
      { id: 'c2', name: 'Bad Name', template: 'bad' },
      { id: 'c3', name: 'good', template: 'duplicate name' },
      { id: 'c4', name: 'empty-desc', template: '' },
    ],
  }), 'utf8');
  const cmds = core.readCommands(store);
  assert.deepEqual(cmds.map((c) => c.name), ['good', 'empty-desc']);
  assert.equal(cmds[1].description, '自定义命令 /empty-desc');
});

test('atomic writes leave no temporary files behind', (t) => {
  const { store } = fresh(t);
  core.saveRule(store, { title: 'A', body: 'b' });
  core.saveCommand(store, { name: 'cmd', template: 'hello' });
  const leftovers = readdirSync(store.dataDir).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  const homeLeftovers = readdirSync(store.home).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(homeLeftovers, []);
});

test('first save writes no backup file (nothing existed) but later saves do', (t) => {
  const { store } = fresh(t);
  const a = core.saveRule(store, { title: 'A', body: 'b' });
  assert.equal(a.backup, null);
  assert.equal(existsSync(store.backupDir), false);
  const b = core.saveRule(store, { title: 'B', body: 'c' });
  assert.ok(b.backup);
  assert.equal(readdirSync(store.backupDir).length, 1);
});

/* ─────────────────────────── DSH workspace scopes ─────────────────────────── */

function freshDir(t, name) {
  const root = mkdtempSync(join(tmpdir(), `dsh-rules-${name}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('workspace stores: key derives from the canonical path, ignores title and registry id, and lives under workspaces/', (t) => {
  const { store } = fresh(t);
  const alpha = freshDir(t, 'alpha');
  const beta = freshDir(t, 'beta');
  assert.equal('directoriesFile' in store, false, 'the plugin no longer owns a saved directory list');
  assert.equal(store.workspacesDir, join(store.dataDir, 'workspaces'));
  const keyAlpha = core.workspaceStorageKey(alpha);
  assert.match(keyAlpha, /^[a-f0-9]{24}$/);
  assert.equal(core.workspaceStorageKey(resolve(alpha)), keyAlpha);
  assert.notEqual(core.workspaceStorageKey(beta), keyAlpha);
  if (process.platform === 'win32') {
    assert.equal(core.workspaceStorageKey(alpha.toUpperCase()), keyAlpha, 'storage key is case-insensitive on Windows paths');
  }
  assert.equal(core.directoryLabel(join(alpha, 'packages', 'My Project')), 'My Project');
  assert.equal(core.directoryLabel(alpha), alpha.slice(alpha.lastIndexOf('\\') + 1), 'falls back to the final path segment of the workspace path');
  assert.equal(core.directoryExists(alpha), true);

  const first = core.createWorkspaceStore(store, { id: 'workspace-1', path: alpha, title: '旧标题' });
  const renamedAndOtherId = core.createWorkspaceStore(store, { id: 'workspace-99', path: alpha, title: '新标题' });
  assert.equal(first.dataDir, join(store.workspacesDir, keyAlpha));
  assert.equal(first.rulesFile, join(first.dataDir, 'rules.json'));
  assert.equal(first.commandsFile, join(first.dataDir, 'commands.json'));
  assert.equal(first.backupDir, join(first.dataDir, 'backups'));
  assert.equal(first.agentsFile, join(resolve(alpha), 'AGENTS.md'));
  assert.equal(first.workspacePath, resolve(alpha));
  assert.equal(first.workspaceId, 'workspace-1');
  assert.equal(renamedAndOtherId.dataDir, first.dataDir, 'retitling or re-registering the same directory keeps its data');
  assert.equal(renamedAndOtherId.rulesFile, first.rulesFile);
  assert.equal(core.workspaceStoreAvailable(first), true);
  assert.equal(core.workspaceStoreAvailable(store), true, 'the global store has no workspacePath and is always available');

  const second = core.createWorkspaceStore(store, { id: 'workspace-2', path: beta });
  assert.notEqual(second.dataDir, first.dataDir);
  assert.equal(second.workspaceId, 'workspace-2');
  assert.throws(() => core.createWorkspaceStore(store, {}), /must have a path/);
});

test('workspace rules and commands are isolated from global and other workspaces and write only the workspace AGENTS.md', (t) => {
  const { store } = fresh(t);
  const alpha = freshDir(t, 'alpha');
  const beta = freshDir(t, 'beta');
  const manual = '# 项目手写规则\n\n保留我。\n';
  writeFileSync(join(alpha, 'AGENTS.md'), manual, 'utf8');
  const alphaStore = core.createWorkspaceStore(store, { id: 'w-alpha', path: alpha });
  const betaStore = core.createWorkspaceStore(store, { id: 'w-beta', path: beta });
  assert.equal(existsSync(alphaStore.rulesFile), false, 'creating a workspace store does not create data files');
  assert.equal(existsSync(store.agentsFile), false);

  const saved = core.saveRule(alphaStore, { title: 'Alpha 项目规则', body: 'Alpha 使用 tabs 缩进。' });
  let alphaAgents = readFileSync(alphaStore.agentsFile, 'utf8');
  assert.ok(alphaAgents.startsWith(manual), 'hand-written workspace content is preserved byte-for-byte');
  assert.ok(alphaAgents.includes('### Alpha 项目规则\n\nAlpha 使用 tabs 缩进。'));
  assert.ok(alphaAgents.includes(core.BEGIN_MARKER) && alphaAgents.includes(core.END_MARKER));
  assert.equal(existsSync(store.agentsFile), false, 'saving a workspace rule never touches the global AGENTS.md');
  assert.deepEqual(core.readRules(store), []);
  assert.equal(existsSync(store.rulesFile), false);
  assert.deepEqual(core.readRules(alphaStore).map((rule) => rule.title), ['Alpha 项目规则']);
  assert.equal(existsSync(betaStore.rulesFile), false);
  assert.equal(existsSync(betaStore.agentsFile), false);
  assert.ok(saved.backup, 'writing an existing workspace AGENTS.md leaves a backup of the original');
  assert.equal(readdirSync(alphaStore.backupDir).length, 1);
  assert.ok(alphaStore.backupDir.startsWith(store.workspacesDir));
  assert.equal(existsSync(store.backupDir), false, 'the global backup directory is not used for workspace rules');

  core.saveRule(store, { title: '全局规则', body: '全局正文。' });
  core.saveRule(betaStore, { title: 'Beta 项目规则', body: 'Beta 正文。' });
  const globalAgents = readFileSync(store.agentsFile, 'utf8');
  assert.ok(globalAgents.includes('全局正文。'));
  assert.ok(!globalAgents.includes('Alpha 项目规则') && !globalAgents.includes('Beta 项目规则'));
  alphaAgents = readFileSync(alphaStore.agentsFile, 'utf8');
  assert.ok(alphaAgents.includes('Alpha 项目规则') && alphaAgents.includes('保留我。'));
  assert.ok(!alphaAgents.includes('全局正文。') && !alphaAgents.includes('Beta 正文。'));
  const betaAgents = readFileSync(betaStore.agentsFile, 'utf8');
  assert.ok(betaAgents.includes('Beta 项目规则') && !betaAgents.includes('Alpha 项目规则') && !betaAgents.includes('全局正文。'));

  core.toggleRule(alphaStore, saved.rule.id, false);
  alphaAgents = readFileSync(alphaStore.agentsFile, 'utf8');
  assert.ok(!alphaAgents.includes('Alpha 项目规则') && alphaAgents.includes('保留我。'));
  assert.equal(core.readRules(alphaStore)[0].enabled, false);
  assert.ok(readFileSync(betaStore.agentsFile, 'utf8').includes('Beta 项目规则'));
  assert.ok(readFileSync(store.agentsFile, 'utf8').includes('全局正文。'), 'toggling a workspace rule never affects global rules');
  core.toggleRule(alphaStore, saved.rule.id, true);
  assert.ok(readFileSync(alphaStore.agentsFile, 'utf8').includes('Alpha 使用 tabs 缩进。'));

  core.saveCommand(alphaStore, { name: 'only-here', template: 'Alpha 命令：$ARGUMENTS' });
  core.saveCommand(betaStore, { name: 'beta-only', template: 'Beta 命令' });
  core.saveCommand(store, { name: 'global-cmd', template: '全局命令' });
  assert.deepEqual(core.readCommands(alphaStore).map((command) => command.name), ['only-here']);
  assert.deepEqual(core.readCommands(betaStore).map((command) => command.name), ['beta-only']);
  assert.deepEqual(core.readCommands(store).map((command) => command.name), ['global-cmd']);
  assert.equal(core.renderCommandTemplate(core.readCommands(alphaStore)[0].template, '参数', 'only-here').text, 'Alpha 命令：参数');
  assert.ok(alphaStore.commandsFile.startsWith(store.workspacesDir));

  // Data stays attached to the canonical path: same path with a new registry id/title still reads the saved rule.
  const again = core.createWorkspaceStore(store, { id: 'new-id', path: alpha });
  assert.deepEqual(core.readRules(again).map((rule) => rule.title), ['Alpha 项目规则']);
  assert.deepEqual(core.readCommands(again).map((command) => command.name), ['only-here']);
});

test('workspace rule writes are refused when the workspace directory is missing or its AGENTS.md markers are malformed', (t) => {
  const { store } = fresh(t);
  const gone = freshDir(t, 'gone');
  const goneStore = core.createWorkspaceStore(store, { id: 'w-gone', path: gone });
  rmSync(gone, { recursive: true, force: true });
  assert.equal(core.directoryExists(goneStore.workspacePath), false);
  assert.equal(core.workspaceStoreAvailable(goneStore), false);
  assert.throws(() => core.saveRule(goneStore, { title: '不能写', body: '目录不存在' }), /工作区目录不存在或不可用/);
  assert.equal(existsSync(goneStore.rulesFile), false, 'failed save leaves no rule library behind');
  assert.equal(existsSync(goneStore.agentsFile), false, 'the panel never recreates a vanished workspace directory');

  const broken = freshDir(t, 'broken');
  const original = `${core.BEGIN_MARKER}\n手工只写了一半，没有结束标记。\n`;
  writeFileSync(join(broken, 'AGENTS.md'), original, 'utf8');
  const brokenStore = core.createWorkspaceStore(store, { id: 'w-broken', path: broken });
  assert.throws(() => core.saveRule(brokenStore, { title: '新规则', body: '不应覆盖可疑文件' }), /托管标记/);
  assert.equal(readFileSync(brokenStore.agentsFile, 'utf8'), original, 'malformed AGENTS.md is never overwritten');
  assert.equal(existsSync(brokenStore.rulesFile), false);
});

test('matchWorkspaceScope matches a workspace and its subdirectories, respects path-segment boundaries and prefers the most specific path', () => {
  const root = resolve(tmpdir(), 'dsh-workspace-match');
  const work = { id: 'work', path: join(root, 'work') };
  const workspace = { id: 'workspace', path: join(root, 'workspace') };
  const workspaces = [work, workspace];
  assert.equal(core.matchWorkspaceScope(workspaces, work.path), work);
  assert.equal(core.matchWorkspaceScope(workspaces, join(work.path, 'src', 'deep')), work);
  assert.equal(core.matchWorkspaceScope(workspaces, workspace.path), workspace);
  assert.equal(core.matchWorkspaceScope(workspaces, join(root, 'work-other')), null, 'a sibling sharing a name prefix is not inside');
  assert.equal(core.matchWorkspaceScope(workspaces, root), null, 'a parent of a registered workspace is outside');
  assert.equal(core.matchWorkspaceScope(workspaces, ''), null);
  assert.equal(core.matchWorkspaceScope([], work.path), null);
  assert.equal(core.isWithinDirectory(join(work.path, '..', 'elsewhere'), work.path), false);
  if (process.platform === 'win32') {
    assert.equal(core.matchWorkspaceScope(workspaces, work.path.toUpperCase()), work, 'Windows paths compare case-insensitively');
  }
  // If DSH happens to contain overlapping workspaces, the most specific path owns the session.
  const parent = { id: 'parent', path: work.path };
  const child = { id: 'child', path: join(work.path, 'packages', 'app') };
  assert.equal(core.matchWorkspaceScope([child, parent], join(child.path, 'src')).id, 'child');
  assert.equal(core.matchWorkspaceScope([parent, child], join(child.path, 'src')).id, 'child');
});
