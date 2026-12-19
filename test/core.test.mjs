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
import { join } from 'node:path';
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
