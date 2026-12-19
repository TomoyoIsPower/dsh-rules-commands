import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = readFileSync(join(root, 'lib/client.js'), 'utf8');

const FRAGMENT = Symbol('Fragment');

function loadClient(overrides = {}) {
  let loaded = null;
  const state = { useStateIndex: 0 };
  const React = {
    Fragment: FRAGMENT,
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity) };
    },
    useState(initial) {
      const index = state.useStateIndex;
      state.useStateIndex += 1;
      const value = Object.prototype.hasOwnProperty.call(overrides, index)
        ? overrides[index]
        : (typeof initial === 'function' ? initial() : initial);
      return [value, () => {}];
    },
    useEffect() {},
    useCallback(fn) { return fn; },
    useRef(initial) { return { current: typeof initial === 'function' ? initial() : initial }; },
  };
  const windowObj = { __ModuleLoader__: { load(entry) { loaded = entry; } } };
  vm.runInNewContext(source, { window: windowObj, console, fetch: async () => { throw new Error('fetch must not run during render'); } }, { filename: 'client.js' });
  const exports = loaded.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected require: ${name}`);
  });
  return { loaded, exports, React, state };
}

function makeCtx(locale = 'zh-CN') {
  return {
    localeId: locale,
    get(name) {
      if (name === 'locale') {
        return {
          getLocale: () => ({ active: this.localeId, revision: 1 }),
          subscribe: () => () => {},
        };
      }
      return null;
    },
    slots: {
      inject(key, callback) { callback(); return () => {}; },
      register(options, component) {
        this.registered.push({ options, component });
        return () => {};
      },
      registered: [],
    },
  };
}

function register(ctx, locale = 'zh-CN') {
  const { loaded, exports, state } = loadClient();
  ctx.localeId = locale;
  exports.apply(ctx);
  return { loaded, exports, state };
}

function renderPage({ locale = 'zh-CN', overrides = {}, withData = true, extra = {} } = {}) {
  const merged = withData ? { 1: fakeState, 2: false, ...overrides, ...extra } : { ...overrides, ...extra };
  const { exports, state } = loadClient(merged);
  const ctx = makeCtx(locale);
  exports.apply(ctx);
  const main = ctx.slots.registered.find((entry) => entry.options.name === 'main');
  state.useStateIndex = 0;
  const tree = main.component({ clientContext: ctx });
  return { tree, ctx };
}

const fakeState = {
  ok: true,
  rules: [
    { id: 'r1', title: '中文优先', body: '始终使用简体中文回答。', enabled: true, createdAt: '', updatedAt: '' },
    { id: 'r2', title: '旧规则', body: '这条已经关闭。', enabled: false, createdAt: '', updatedAt: '' },
  ],
  commands: [
    { id: 'c1', name: 'hello', description: '热情的问候', template: '请热情地欢迎：$ARGUMENTS', enabled: true, registered: true, registrationError: '' },
    { id: 'c2', name: 'old', description: '已停用的命令', template: '旧模板', enabled: false, registered: false, registrationError: '' },
    { id: 'c3', name: 'boom', description: '注册失败的例子', template: 'boom', enabled: true, registered: false, registrationError: 'command "boom" is already registered' },
  ],
  files: {
    dshHome: 'C:/Users/example/.dsh',
    agentsFile: 'C:/Users/example/.dsh/AGENTS.md',
    rulesFile: 'C:/Users/example/.dsh/rules-commands/rules.json',
    commandsFile: 'C:/Users/example/.dsh/rules-commands/commands.json',
    backupDir: 'C:/Users/example/.dsh/rules-commands/backups',
  },
  agentsMd: {
    exists: true, managed: true, markerError: '', size: 2048,
    content: '# 手写规则\n\n不要删除。\n\n<!-- dsh-rules-commands:begin -->\n### 中文优先\n\n始终使用简体中文回答。\n<!-- dsh-rules-commands:end -->\n',
    contentTruncated: false, unmanagedText: '# 手写规则\n\n不要删除。\n\n\n', unmanagedTruncated: false,
  },
  runtime: {
    registered: ['hello'],
    failures: { boom: 'command "boom" is already registered' },
    otherCommands: [{ name: 'compact', description: 'Compact older conversation history', hint: '' }],
    loadProblem: '',
  },
  limits: {},
  message: '已完成。',
};

function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { for (const child of node) findAll(child, predicate, out); return out; }
  if (typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  if (node.children) findAll(node.children, predicate, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (typeof node === 'object' && node.children) return textOf(node.children);
  return '';
}

function byClass(tree, className) {
  return findAll(tree, (node) => typeof node.props.className === 'string' && node.props.className.split(/\s+/u).includes(className));
}

function byId(tree, id) {
  return findAll(tree, (node) => node.props.id === id);
}

test('module registers under its package id and exposes inject/apply', () => {
  const { loaded, exports } = loadClient();
  assert.equal(loaded.id, 'dsh-rules-commands');
  assert.deepEqual(Array.from(exports.inject), ['slots']);
  assert.equal(typeof exports.apply, 'function');
});

test('apply registers a main panel and a sidebar entry that follow the host locale', () => {
  const ctx = makeCtx('zh-CN');
  register(ctx, 'zh-CN');
  assert.equal(ctx.slots.registered.length, 2);
  const main = ctx.slots.registered.find((entry) => entry.options.name === 'main');
  const side = ctx.slots.registered.find((entry) => entry.options.name === 'sidebar.panellist');
  assert.ok(main && side);
  assert.equal(main.options.key, 'rules-commands');
  assert.equal(side.options.id, 'rules-commands');
  assert.equal(side.options.order, 6);
  assert.equal(main.options.label(), '规则与命令');
  assert.equal(side.options.label(), '规则与命令');
  assert.equal(main.options.inject().clientContext, ctx);
  assert.equal(typeof main.component, 'function');
  assert.equal(typeof side.component, 'function');

  ctx.localeId = 'en-US';
  assert.equal(main.options.label(), 'Rules & Commands');
  assert.equal(side.options.label(), 'Rules & Commands');
});

test('sidebar icon is an original 24px-grid SVG that follows currentColor and active state', () => {
  const ctx = makeCtx('zh-CN');
  register(ctx, 'zh-CN');
  const side = ctx.slots.registered.find((entry) => entry.options.name === 'sidebar.panellist');
  const icon = side.component({ size: 18, active: true });
  assert.equal(icon.type, 'svg');
  assert.equal(icon.props.width, 18);
  assert.equal(icon.props.height, 18);
  assert.equal(icon.props.viewBox, '0 0 24 24');
  assert.equal(icon.props.stroke, 'currentColor');
  assert.equal(icon.children.length, 4);
  const idle = side.component({ size: 16, active: false });
  assert.equal(idle.props.width, 16);
  assert.ok(idle.props.strokeWidth < icon.props.strokeWidth);
  assert.equal(icon.props['aria-hidden'], 'true');
});

test('first render shows the localized loading state without calling fetch', () => {
  const { tree, ctx } = renderPage({ withData: false });
  assert.equal(ctx.localeId, 'zh-CN');
  assert.ok(byClass(tree, 'dsh-rc-page').length === 1);
  assert.ok(byClass(tree, 'dsh-rc-spinner').length === 1);
  assert.match(textOf(tree), /规则与命令/);
  assert.match(textOf(tree), /正在加载/);

  const english = renderPage({ withData: false, locale: 'en-US' });
  assert.match(textOf(english.tree), /Rules & Commands/);
  assert.match(textOf(english.tree), /Loading/);
});

test('rules view renders the list, switches, status text, counts and file preview', () => {
  const { tree } = renderPage({});
  const text = textOf(tree);
  assert.match(text, /中文优先/);
  assert.match(text, /始终使用简体中文回答。/);
  assert.match(text, /旧规则/);
  assert.match(text, /已启用 · 已写入 AGENTS.md/);
  assert.match(text, /已禁用 · 仅保留在规则库/);
  assert.match(text, /1\/2/);
  const switches = findAll(tree, (node) => node.type === 'button' && node.props.role === 'switch');
  assert.equal(switches.length, 2);
  assert.equal(switches[0].props['aria-checked'], true);
  assert.equal(switches[1].props['aria-checked'], false);
  assert.match(switches[0].props['aria-label'], /中文优先/);
  assert.equal(byClass(tree, 'dsh-rc-item').length, 2);
  const tabs = findAll(tree, (node) => node.type === 'button' && node.props.role === 'tab');
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0].props['aria-selected'], true);
  assert.equal(tabs[1].props['aria-selected'], false);
  assert.match(text, /查看 AGENTS\.md 原文/);
  assert.match(text, /新建规则/);
  assert.match(text, /自动备份目录/);
  assert.match(text, /保留最近 20 份/);
  assert.ok(byClass(tree, 'dsh-rc-file-pre').length === 1);
});

test('commands view renders registered, disabled and failed states, template preview and other commands', () => {
  const { tree } = renderPage({ overrides: { 4: 'commands' } });
  const text = textOf(tree);
  assert.match(text, /\/hello/);
  assert.match(text, /\/old/);
  assert.match(text, /\/boom/);
  assert.match(text, /已注册 · 可在输入框使用/);
  assert.match(text, /已禁用 · 未注册，内容保留/);
  assert.match(text, /未注册/);
  assert.match(text, /注册失败：command "boom" is already registered/);
  assert.match(text, /请热情地欢迎：\$ARGUMENTS/);
  assert.match(text, /其他已注册命令（1）/);
  assert.match(text, /Compact older conversation history/);
  assert.equal(byClass(tree, 'dsh-rc-snippet').length, 3);
  assert.equal(byClass(tree, 'dsh-rc-inline-error').length, 1);
  assert.equal(findAll(tree, (node) => node.type === 'details').length, 1);
  assert.ok(text.includes('1/3'), 'commands count should show registered/total');
  const tabs = findAll(tree, (node) => node.type === 'button' && node.props.role === 'tab');
  assert.equal(tabs[1].props['aria-selected'], true);
});

test('empty states explain the next action and point at the add buttons', () => {
  const empty = {
    ...fakeState, rules: [], commands: [],
    agentsMd: { ...fakeState.agentsMd, exists: false, size: 0, content: '' },
    runtime: { registered: [], failures: {}, otherCommands: [], loadProblem: '' },
  };
  const rules = renderPage({ extra: { 1: empty, 2: false } });
  let text = textOf(rules.tree);
  assert.match(text, /还没有规则/);
  assert.match(text, /新建第一条规则/);
  assert.match(text, /回答始终使用简体中文/);
  assert.match(text, /AGENTS\.md 预览（首次保存规则后生成）/);

  const commands = renderPage({ overrides: { 4: 'commands' }, extra: { 1: empty, 2: false } });
  text = textOf(commands.tree);
  assert.match(text, /还没有自定义命令/);
  assert.match(text, /新建第一条命令/);
  assert.match(text, /\$ARGUMENTS/);
});

test('rule editor shows controlled title/body fields, enabled switch and save/cancel buttons', () => {
  const editor = { kind: 'rule', id: null, title: '', body: '', enabled: true };
  const { tree } = renderPage({ overrides: { 7: editor } });
  assert.equal(findAll(tree, (node) => node.type === 'form' && node.props.className === 'dsh-rc-editor').length, 1);
  const title = byId(tree, 'dsh-rc-rule-title');
  const body = byId(tree, 'dsh-rc-rule-body');
  assert.equal(title.length, 1);
  assert.equal(title[0].props.value, '');
  assert.equal(body.length, 1);
  assert.equal(body[0].type, 'textarea');
  assert.equal(title[0].props.autoFocus, true);
  const text = textOf(tree);
  assert.match(text, /新建规则/);
  assert.match(text, /标题/);
  assert.match(text, /规则正文/);
  assert.match(text, /保存/);
  assert.match(text, /取消/);
  assert.match(text, /启用（保存后写入 AGENTS\.md，下一轮生效）/);
  assert.equal(byClass(tree, 'dsh-rc-list').length, 0, 'the list is hidden while editing');
  assert.equal(byClass(tree, 'dsh-rc-file').length, 0, 'file preview is hidden while editing');
  assert.equal(byClass(tree, 'dsh-rc-empty').length, 0);
  const buttons = findAll(tree, (node) => node.type === 'button');
  const submit = buttons.find((node) => node.props.type === 'submit');
  assert.ok(submit);
  assert.match(textOf(submit), /保存/);
  // Editing an existing rule carries its values.
  const editing = renderPage({ overrides: { 7: { kind: 'rule', id: 'r1', title: '中文优先', body: '始终使用简体中文回答。', enabled: false } } });
  assert.equal(byId(editing.tree, 'dsh-rc-rule-title')[0].props.value, '中文优先');
  assert.equal(byId(editing.tree, 'dsh-rc-rule-body')[0].props.value, '始终使用简体中文回答。');
  const editSwitch = findAll(editing.tree, (node) => node.type === 'button' && node.props.role === 'switch').find((node) => node.props['aria-label'] === '启用（保存后写入 AGENTS.md，下一轮生效）');
  assert.ok(editSwitch);
  assert.equal(editSwitch.props['aria-checked'], false);
  assert.match(textOf(editing.tree), /编辑规则/);
});

test('command editor shows name, description, template and handles the saving state', () => {
  const editor = { kind: 'command', id: 'c1', name: 'hello', description: '热情的问候', template: '请热情地欢迎：$ARGUMENTS', enabled: true };
  const { tree } = renderPage({ overrides: { 4: 'commands', 7: editor } });
  assert.equal(byId(tree, 'dsh-rc-cmd-name').length, 1);
  assert.equal(byId(tree, 'dsh-rc-cmd-name')[0].props.value, 'hello');
  assert.equal(byId(tree, 'dsh-rc-cmd-desc')[0].props.value, '热情的问候');
  const template = byId(tree, 'dsh-rc-cmd-template')[0];
  assert.equal(template.type, 'textarea');
  assert.equal(template.props.value, '请热情地欢迎：$ARGUMENTS');
  assert.equal(byId(tree, 'dsh-rc-cmd-name')[0].props.autoFocus, true);
  assert.equal(byClass(tree, 'dsh-rc-list').length, 0, 'the list is hidden while editing');
  assert.equal(findAll(tree, (node) => node.type === 'details').length, 0);
  const text = textOf(tree);
  assert.match(text, /编辑命令/);
  assert.match(text, /\$ARGUMENTS/);
  assert.match(text, /\$1…\$9/);
  assert.match(text, /启用（保存后立即注册，可在输入框使用）/);
  const submit = findAll(tree, (node) => node.type === 'button').find((node) => node.props.type === 'submit');
  assert.equal(submit.props.disabled, false);

  const saving = renderPage({ overrides: { 4: 'commands', 6: 'save', 7: editor } });
  const savingSubmit = findAll(saving.tree, (node) => node.type === 'button').find((node) => node.props.type === 'submit');
  assert.equal(savingSubmit.props.disabled, true);
  assert.match(textOf(savingSubmit), /保存中/);
  assert.equal(byId(saving.tree, 'dsh-rc-cmd-name')[0].props.disabled, true);
});

test('success/error notice, form errors, marker errors and delete confirmation are rendered with roles', () => {
  const notice = renderPage({ overrides: { 5: { kind: 'ok', text: '规则「中文优先」已保存。' } } });
  const okNotice = byClass(notice.tree, 'dsh-rc-notice')[0];
  assert.ok(okNotice);
  assert.equal(okNotice.props.role, 'status');
  assert.match(textOf(okNotice), /规则「中文优先」已保存。/);
  assert.equal(byClass(notice.tree, 'dsh-rc-notice-close').length, 1);

  const errorView = renderPage({ extra: { 1: { ...fakeState, runtime: { ...fakeState.runtime, loadProblem: '命令数据文件已损坏，无法解析。' } }, 2: false } });
  const errNotices = byClass(errorView.tree, 'dsh-rc-notice');
  assert.ok(errNotices.some((node) => node.props.role === 'alert'));
  assert.match(textOf(errorView.tree), /命令数据文件已损坏/);

  const marker = renderPage({ extra: { 1: { ...fakeState, agentsMd: { ...fakeState.agentsMd, markerError: 'AGENTS.md 中的规则托管标记不完整。' } }, 2: false } });
  assert.match(textOf(marker.tree), /规则托管标记不完整/);

  const confirming = renderPage({ overrides: { 9: { kind: 'rule', id: 'r1' } } });
  const danger = findAll(confirming.tree, (node) => node.type === 'button' && typeof node.props.className === 'string' && node.props.className.includes('dsh-rc-btn-danger'));
  assert.equal(danger.length, 1);
  assert.match(textOf(danger[0]), /确认删除/);
  assert.match(textOf(confirming.tree), /取消/);
  assert.match(textOf(confirming.tree), /即将删除规则「中文优先」/);
  assert.match(textOf(confirming.tree), /自动备份目录/);
  assert.equal(findAll(confirming.tree, (node) => node.type === 'button' && node.props['aria-label'] === '确认删除规则：中文优先').length, 1);

  const formError = renderPage({ overrides: { 7: { kind: 'rule', id: null, title: 'x', body: 'y', enabled: true }, 8: '规则标题不能为空。' } });
  const errorBox = findAll(formError.tree, (node) => node.props.className === 'dsh-rc-form-error');
  assert.equal(errorBox.length, 1);
  assert.equal(errorBox[0].props.role, 'alert');
  assert.match(textOf(errorBox[0]), /规则标题不能为空/);
});

test('English dictionary covers the same keys as Chinese, with no empty value', () => {
  const dictStart = source.indexOf('const DICT = {');
  const zhStart = source.indexOf('zh: {', dictStart);
  const enStart = source.indexOf('en: {', zhStart);
  const end = source.indexOf('\n    };', enStart);
  assert.ok(dictStart >= 0 && zhStart > dictStart && enStart > zhStart && end > enStart);
  const zhBlock = source.slice(zhStart, enStart);
  const enBlock = source.slice(enStart, end);
  const keysOf = (block) => [...block.matchAll(/^\s*'([a-z0-9.]+)':/gmu)].map((match) => match[1]);
  const zh = keysOf(zhBlock);
  const en = keysOf(enBlock);
  assert.ok(zh.length > 50, `expected a substantial dictionary, got ${zh.length}`);
  assert.deepEqual(new Set(zh), new Set(en));
  assert.equal(zh.length, new Set(zh).size, 'duplicate Chinese keys');
  assert.equal(en.length, new Set(en).size, 'duplicate English keys');
  // Both dictionaries are non-empty for every key.
  const values = (block) => [...block.matchAll(/^\s*'[a-z0-9.]+':\s*(['"])(.*)\1,\s*$/gmu)].map((match) => match[2]);
  for (const value of values(zhBlock)) assert.ok(value.trim().length > 0);
  for (const value of values(enBlock)) assert.ok(value.trim().length > 0);
});

test('styles use only public theme tokens, no literal colors, and no private harness imports', () => {
  const cssMatch = source.match(/const CSS = `([\s\S]*?)`;/u);
  assert.ok(cssMatch, 'CSS template literal expected');
  const css = cssMatch[1];
  assert.equal(/#[0-9a-f]{3,8}\b/iu.test(css), false, 'no hex colors');
  assert.equal(/\brgba?\s*\(|\bhsla?\s*\(/iu.test(css), false, 'no rgb/hsl colors');
  assert.equal(css.includes('${'), false, 'CSS must not contain template interpolation');
  const vars = [...css.matchAll(/var\((--[a-z0-9-]+)/gu)].map((match) => match[1]);
  assert.ok(vars.length > 50);
  for (const name of vars) assert.ok(name.startsWith('--dsw-alias-'), `unexpected custom property ${name}`);
  assert.equal(css.includes('.dsh-mcp-'), false, 'must not style or reuse another plugin private classes');
  const requires = [...source.matchAll(/require\(([^)]+)\)/gu)].map((match) => match[1].trim());
  assert.deepEqual(requires, ["'react'"]);
  assert.equal(/@deepseek-ai\//u.test(source), false, 'client does not import private harness packages');
});

test('unsaved draft confirmation appears inline with discard and keep-editing actions', () => {
  const dirtyEditor = {
    kind: 'rule', id: null, title: 'Draft', body: '', enabled: true,
    original: { title: '', body: '', enabled: true },
  };
  const { tree } = renderPage({ overrides: { 7: dirtyEditor, 10: { action: 'close' } } });
  const banner = byClass(tree, 'dsh-rc-discard');
  assert.equal(banner.length, 1);
  assert.equal(banner[0].props.role, 'alert');
  assert.match(textOf(banner[0]), /有尚未保存的更改/);
  const labels = findAll(banner[0], (node) => node.type === 'button').map((node) => textOf(node));
  assert.ok(labels.includes('放弃更改'));
  assert.ok(labels.includes('继续编辑'));
  assert.equal(byId(tree, 'dsh-rc-rule-title')[0].props.value, 'Draft');
  assert.equal(byClass(tree, 'dsh-rc-list').length, 0);
});

test('a pristine editor shows no unsaved-changes prompt', () => {
  const pristine = {
    kind: 'rule', id: 'r1', title: '中文优先', body: '始终使用简体中文回答。', enabled: true,
    original: { title: '中文优先', body: '始终使用简体中文回答。', enabled: true },
  };
  const { tree } = renderPage({ overrides: { 7: pristine } });
  assert.equal(byClass(tree, 'dsh-rc-discard').length, 0);
});

test('command cards hide a derived description and name the command and consequence when confirming deletion', () => {
  const custom = {
    ...fakeState,
    commands: [
      { id: 'c1', name: 'summary', description: '请用一句话总结：', template: '请用一句话总结：$ARGUMENTS', enabled: true, registered: true, registrationError: '' },
      { id: 'c2', name: 'custom', description: '独立的自定义简介', template: 'Summarize: $ARGUMENTS', enabled: true, registered: true, registrationError: '' },
    ],
    runtime: { registered: ['summary', 'custom'], failures: {}, otherCommands: [], loadProblem: '' },
  };
  const dedupe = renderPage({ overrides: { 4: 'commands' }, extra: { 1: custom, 2: false } });
  const txt = textOf(dedupe.tree);
  assert.equal((txt.match(/请用一句话总结：/gu) || []).length, 1, 'derived description should not be echoed when the template already shows it');
  assert.match(txt, /独立的自定义简介/);
  assert.ok(txt.includes('2/2'), 'registered commands count should reflect the two active commands');

  const confirming = renderPage({ overrides: { 4: 'commands', 9: { kind: 'command', id: 'c1' } }, extra: { 1: custom, 2: false } });
  const note = byClass(confirming.tree, 'dsh-rc-confirm-note');
  assert.equal(note.length, 1);
  assert.match(textOf(note[0]), /即将删除命令 \/summary/);
  assert.match(textOf(note[0]), /无法撤销/);
  assert.equal(findAll(confirming.tree, (node) => node.type === 'button' && node.props['aria-label'] === '确认删除命令：summary').length, 1);
});
