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
  const isTab = (node) => node.type === 'button' && node.props.role === 'tab';
  const tabs = findAll(tree, (node) => isTab(node) && node.props['aria-controls'] === 'dsh-rc-tabpanel');
  assert.equal(tabs.length, 2);
  assert.equal(tabs[0].props['aria-selected'], true);
  assert.equal(tabs[1].props['aria-selected'], false);
  assert.deepEqual(tabs.map((tab) => textOf(tab).trim()), ['规则', '命令'], 'top-level menu tabs show only their label, never a count');
  assert.equal(findAll(tabs, (node) => node.props.className === 'dsh-rc-count').length, 0, 'no count badge inside the Rules/Commands menu tabs');
  const scopeTabs = findAll(tree, (node) => isTab(node) && node.props['aria-controls'] === 'dsh-rc-scope-panel');
  assert.equal(scopeTabs.length, 1, 'with no directories there is exactly one scope tab: Global');
  assert.equal(scopeTabs[0].props['aria-selected'], true);
  assert.match(textOf(scopeTabs[0]), /全局/);
  assert.match(textOf(scopeTabs[0]), /1\/2/, 'the count badge belongs to the scope sub-tab');
  assert.equal(byClass(scopeTabs[0], 'dsh-rc-count').length, 1);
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
  assert.equal(findAll(tree, (node) => node.type === 'details' && !String(node.props.className || '').includes('dsh-rc-imports')).length, 1);
  assert.equal(byClass(tree, 'dsh-rc-imports').length, 1, 'external command sources are shown in their own collapsible block');
  assert.ok(text.includes('1/3'), 'commands count should show registered/total');
  const tabs = findAll(tree, (node) => node.type === 'button' && node.props.role === 'tab' && node.props['aria-controls'] === 'dsh-rc-tabpanel');
  assert.equal(tabs[1].props['aria-selected'], true);
  assert.deepEqual(tabs.map((tab) => textOf(tab).trim()), ['规则', '命令'], 'top-level menu tabs never show a count badge');
  assert.equal(findAll(tabs, (node) => node.props.className === 'dsh-rc-count').length, 0);
  const scopeTabs = findAll(tree, (node) => node.type === 'button' && node.props.role === 'tab' && node.props['aria-controls'] === 'dsh-rc-scope-panel');
  assert.match(textOf(scopeTabs[0]), /1\/3/, 'the registered/total count remains on the Global scope sub-tab');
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

/* ─────────────────────────── automatic DSH workspaces ─────────────────────────── */

const ZETA_PATH = 'D:\\work\\zeta';
const ALPHA_PATH = 'D:\\work\\alpha';
const DEFAULT_WS_PATH = 'D:\\work\\default-workspace';

const zetaState = {
  id: 'w-zeta',
  name: 'Zeta 项目',
  path: ZETA_PATH,
  exists: true,
  rules: [
    { id: 'zr1', title: 'Zeta 规则', body: 'Zeta 使用 tabs。', enabled: true, createdAt: '', updatedAt: '' },
    { id: 'zr2', title: 'Zeta 关闭规则', body: '这条在 Zeta 中关闭。', enabled: false, createdAt: '', updatedAt: '' },
  ],
  commands: [
    { id: 'zc1', name: 'review', description: 'Zeta 审查', template: '审查 Zeta 的改动：$ARGUMENTS', enabled: true, registered: true, registrationError: '' },
    { id: 'zc2', name: 'broken', description: 'Zeta 注册失败的命令', template: 'boom', enabled: true, registered: false, registrationError: 'scoped register refused' },
    { id: 'zc3', name: 'draft', description: 'Zeta 停用的命令', template: '草稿模板', enabled: false, registered: false, registrationError: '' },
  ],
  files: {
    dshHome: 'C:/Users/example/.dsh',
    agentsFile: `${ZETA_PATH}\\AGENTS.md`,
    rulesFile: 'C:/Users/example/.dsh/rules-commands/workspaces/key-zeta/rules.json',
    commandsFile: 'C:/Users/example/.dsh/rules-commands/workspaces/key-zeta/commands.json',
    backupDir: 'C:/Users/example/.dsh/rules-commands/workspaces/key-zeta/backups',
  },
  agentsMd: {
    exists: true, managed: true, markerError: '', size: 1024,
    content: '# Zeta 手写说明\n\n<!-- dsh-rules-commands:begin -->\n### Zeta 规则\n\nZeta 使用 tabs。\n<!-- dsh-rules-commands:end -->\n',
    contentTruncated: false, unmanagedText: '# Zeta 手写说明\n\n', unmanagedTruncated: false,
  },
  runtime: {
    registered: ['review'],
    failures: { broken: 'scoped register refused' },
    otherCommands: [{ name: 'compact', description: 'Should stay hidden in a workspace scope', hint: '' }],
    loadProblem: '',
    activeAgents: 2,
  },
};

const alphaState = {
  ...zetaState,
  id: 'w-alpha',
  name: 'alpha',
  path: ALPHA_PATH,
  exists: false,
  rules: [{ id: 'ar1', title: 'Alpha 规则', body: 'Alpha 正文', enabled: true, createdAt: '', updatedAt: '' }],
  commands: [{ id: 'ac1', name: 'alpha-only', description: 'Alpha 命令', template: 'Alpha 模板 $ARGUMENTS', enabled: true, registered: true, registrationError: '' }],
  files: {
    ...zetaState.files,
    agentsFile: `${ALPHA_PATH}\\AGENTS.md`,
    backupDir: 'C:/Users/example/.dsh/rules-commands/workspaces/key-alpha/backups',
  },
  agentsMd: { ...zetaState.agentsMd, exists: false, size: 0, content: '', unmanagedText: '', managed: false },
  runtime: { registered: ['alpha-only'], failures: {}, otherCommands: [], loadProblem: '', activeAgents: 0 },
};

const defaultWsState = {
  ...zetaState,
  id: 'w-default',
  name: '默认工作区',
  path: DEFAULT_WS_PATH,
  exists: true,
  rules: [],
  commands: [],
  files: { ...zetaState.files, agentsFile: `${DEFAULT_WS_PATH}\\AGENTS.md`, backupDir: 'C:/Users/example/.dsh/rules-commands/workspaces/key-default/backups' },
  agentsMd: { ...zetaState.agentsMd, exists: false, size: 0, content: '', unmanagedText: '', managed: false },
  runtime: { registered: [], failures: {}, otherCommands: [], loadProblem: '', activeAgents: 0 },
};

const stateWithWorkspaces = { ...fakeState, workspaces: [zetaState, alphaState, defaultWsState] };

function scopeTabButtons(tree) {
  return findAll(tree, (node) => node.type === 'button' && node.props.role === 'tab' && node.props['aria-controls'] === 'dsh-rc-scope-panel');
}

function menuTabButtons(tree) {
  return findAll(tree, (node) => node.type === 'button' && node.props.role === 'tab' && node.props['aria-controls'] === 'dsh-rc-tabpanel');
}

function allButtonTexts(tree) {
  return findAll(tree, (node) => node.type === 'button').map((node) => textOf(node).trim());
}

function assertNoManualDirectoryControls(tree) {
  const texts = allButtonTexts(tree);
  for (const text of texts) {
    assert.doesNotMatch(text, /添加目录|移除目录|确认移除|添加独立目录|Add directory|Remove directory/i);
  }
  assert.equal(byId(tree, 'dsh-rc-dir-path').length, 0, 'no manual path input is rendered');
  assert.equal(byClass(tree, 'dsh-rc-dir-form').length, 0, 'no add-directory form is rendered');
  assert.equal(byClass(tree, 'dsh-rc-scope-add').length, 0, 'no add-directory button exists');
  assert.equal(findAll(tree, (node) => node.props['aria-label'] && /移除独立目录|添加独立目录|Remove independent directory|Add an independent directory/.test(node.props['aria-label'])).length, 0);
}

test('scope tabs mirror DSH workspaces automatically in exact returned order, with Global first and no manual add/remove controls', () => {
  const { tree } = renderPage({ extra: { 1: stateWithWorkspaces, 2: false } });
  const scopeTabs = scopeTabButtons(tree);
  assert.equal(scopeTabs.length, 4, 'Global + three automatically discovered workspaces');
  assert.deepEqual(scopeTabs.map((tab) => tab.props['aria-selected']), [true, false, false, false]);
  assert.match(textOf(scopeTabs[0]), /全局/);
  assert.match(textOf(scopeTabs[0]), /1\/2/, 'global rules count is enabled/total');
  assert.equal(textOf(scopeTabs[1]).includes('Zeta 项目'), true, 'workspace display names come from the state');
  assert.match(textOf(scopeTabs[1]), /1\/2/, 'Zeta rules count is its own enabled/total');
  assert.equal(textOf(scopeTabs[2]).includes('alpha'), true);
  assert.match(textOf(scopeTabs[2]), /1\/1/);
  assert.equal(textOf(scopeTabs[3]).includes('默认工作区'), true);
  assert.equal(textOf(scopeTabs[3]).trim(), '默认工作区', 'empty workspace has no count pill');
  assert.equal(scopeTabs[1].props.title, ZETA_PATH, 'workspace tabs expose the full path as a tooltip');
  assert.equal(scopeTabs[2].props.title, ALPHA_PATH);
  assert.equal(scopeTabs[3].props.title, DEFAULT_WS_PATH);
  assert.equal(scopeTabs[0].props.title, '全局');
  assert.equal(menuTabButtons(tree).length, 2, 'the menu tabs Rules/Commands remain a separate tablist layer');
  assert.deepEqual(menuTabButtons(tree).map((tab) => textOf(tab).trim()), ['规则', '命令']);
  assert.equal(findAll(menuTabButtons(tree), (node) => node.props.className === 'dsh-rc-count').length, 0, 'top menu tabs have no count pills');
  let text = textOf(tree);
  assert.match(text, /中文优先/, 'default view shows global rules');
  assert.ok(!text.includes('Zeta 规则') && !text.includes('Alpha 规则'), 'workspace rules are not mixed into the Global tab');
  assert.ok(!text.includes('当前工作区：'), 'no workspace meta strip on the Global tab');
  assertNoManualDirectoryControls(tree);
  assert.ok(!source.includes('/directories/add') && !source.includes('/directories/remove'), 'client never calls manual directory routes');
  assert.ok(source.includes('Array.isArray(data.workspaces)'), 'workspaces come straight from the API state');

  // The order is not sorted/alphabetized by the client: reordering the state reorders the tabs verbatim.
  const reordered = { ...stateWithWorkspaces, workspaces: [defaultWsState, zetaState, alphaState] };
  const reorderedTree = renderPage({ extra: { 1: reordered, 2: false } }).tree;
  const reorderedTabs = scopeTabButtons(reorderedTree);
  assert.deepEqual(reorderedTabs.map((tab) => textOf(tab).trim().split(/\s+/u)[0] === '全局' ? '全局' : tab.props.title), [ '全局', DEFAULT_WS_PATH, ZETA_PATH, ALPHA_PATH ]);
  assert.deepEqual(scopeTabButtons(tree).map((tab) => tab.props.title), ['全局', ZETA_PATH, ALPHA_PATH, DEFAULT_WS_PATH], 'original order stays as returned by Host');

  // With the Commands menu active the same scope tabs show command counts for each scope.
  const commands = renderPage({ extra: { 1: stateWithWorkspaces, 2: false, 4: 'commands' } });
  const commandScopeTabs = scopeTabButtons(commands.tree);
  assert.match(textOf(commandScopeTabs[0]), /1\/3/, 'global commands count uses enabled-and-registered/total');
  assert.match(textOf(commandScopeTabs[1]), /1\/3/, 'Zeta has one effective command of three');
  assert.match(textOf(commandScopeTabs[2]), /1\/1/);
  assert.equal(textOf(commandScopeTabs[3]).trim(), '默认工作区');
  assert.deepEqual(menuTabButtons(commands.tree).map((tab) => tab.props['aria-selected']), [false, true]);
  assertNoManualDirectoryControls(commands.tree);
});

test('selecting a workspace tab shows only that workspace rules, read-only path meta, statuses, backups and scoped counts', () => {
  const { tree } = renderPage({ overrides: { 11: 'w-zeta' }, extra: { 1: stateWithWorkspaces, 2: false } });
  const text = textOf(tree);
  assert.match(text, /Zeta 规则/);
  assert.match(text, /Zeta 使用 tabs。/);
  assert.match(text, /Zeta 关闭规则/);
  assert.match(text, /已启用 · 已写入该工作区的 AGENTS\.md/);
  assert.match(text, /已禁用 · 仅保留在规则库/);
  assert.ok(!text.includes('中文优先') && !text.includes('旧规则'), 'global rules are not shown under a workspace tab');
  assert.ok(!text.includes('Alpha 规则') && !text.includes('默认工作区还没有'), 'other workspaces are separate tabs');
  assert.match(text, /工作区规则 · D:\\work\\zeta\\AGENTS\.md/);
  assert.match(text, /当前工作区：/);
  assert.ok(text.includes(ZETA_PATH), 'the active workspace full path is visible');
  assert.ok(text.includes('查看 AGENTS.md 原文'), 'workspace rules expose their own AGENTS.md preview');
  assert.ok(text.includes(`${ZETA_PATH}\\AGENTS.md`));
  assert.ok(text.includes('C:/Users/example/.dsh/rules-commands/workspaces/key-zeta/backups'), 'backup location is the workspace data directory');
  assert.ok(text.includes('保留最近 20 份'));
  assert.equal(byClass(tree, 'dsh-rc-file-pre').length, 1);
  assert.equal(byClass(tree, 'dsh-rc-item').length, 2);
  const scopeTabs = scopeTabButtons(tree);
  assert.deepEqual(scopeTabs.map((tab) => tab.props['aria-selected']), [false, true, false, false]);
  const menuTabs = menuTabButtons(tree);
  assert.equal(menuTabs[0].props['aria-selected'], true);
  assert.equal(textOf(menuTabs[0]).trim(), '规则', 'the Rules menu label has no count attached');
  assert.equal(findAll(menuTabs, (node) => node.props.className === 'dsh-rc-count').length, 0);
  assert.match(textOf(scopeTabs[1]), /1\/2/, 'the count badge stays on the selected workspace scope sub-tab');
  assert.match(text, /新建规则/);
  assertNoManualDirectoryControls(tree);
  assert.ok(!text.includes('移除目录'), 'no remove-directory action is shown for an automatically discovered workspace');
  const meta = byClass(tree, 'dsh-rc-scope-meta');
  assert.equal(meta.length, 1);
  assert.equal(findAll(meta[0], (node) => node.type === 'button').length, 0, 'the workspace meta strip is read-only');
});

test('commands under a workspace tab show only that workspace commands with workspace statuses and editor labels', () => {
  const { tree } = renderPage({ overrides: { 4: 'commands', 11: 'w-zeta' }, extra: { 1: stateWithWorkspaces, 2: false } });
  const text = textOf(tree);
  assert.match(text, /\/review/);
  assert.match(text, /\/broken/);
  assert.match(text, /\/draft/);
  assert.ok(!text.includes('/hello') && !text.includes('/old') && !text.includes('/boom'), 'global custom commands are not shown in a workspace tab');
  assert.match(text, /已启用 · 仅在工作区会话中生效/);
  assert.match(text, /注册失败：scoped register refused/);
  assert.match(text, /已禁用 · 未注册，内容保留/);
  assert.match(text, /Zeta 审查/);
  assert.match(text, /审查 Zeta 的改动：\$ARGUMENTS/);
  assert.ok(text.includes('工作区命令 · Zeta 项目'));
  assert.ok(!text.includes('其他已注册命令'), 'the read-only global command list is only shown for the Global scope');
  assert.ok(!text.includes('Should stay hidden in a workspace scope'));
  assert.equal(byClass(tree, 'dsh-rc-snippet').length, 3);
  assert.equal(byClass(tree, 'dsh-rc-inline-error').length, 1);
  const menuTabs = menuTabButtons(tree);
  assert.equal(menuTabs[1].props['aria-selected'], true);
  assert.equal(textOf(menuTabs[1]).trim(), '命令', 'the Commands menu label has no count attached');
  assert.equal(findAll(menuTabs, (node) => node.props.className === 'dsh-rc-count').length, 0);
  assert.deepEqual(scopeTabButtons(tree).map((tab) => tab.props['aria-selected']), [false, true, false, false]);
  assert.match(textOf(scopeTabButtons(tree)[1]), /1\/3/, 'the count badge stays on the selected workspace scope sub-tab');
  const switches = findAll(tree, (node) => node.type === 'button' && node.props.role === 'switch');
  assert.equal(switches.length, 3);
  assert.ok(switches.some((node) => node.props['aria-label'] === '启用命令：review'));
  assertNoManualDirectoryControls(tree);

  const wsCommandEditor = { kind: 'command', scopeId: 'w-zeta', id: 'zc1', name: 'review', description: 'Zeta 审查', template: '审查 Zeta 的改动：$ARGUMENTS', enabled: true };
  const editingCommand = renderPage({ overrides: { 4: 'commands', 11: 'w-zeta', 7: wsCommandEditor }, extra: { 1: stateWithWorkspaces, 2: false } });
  assert.match(textOf(editingCommand.tree), /编辑命令/);
  const cmdSwitch = findAll(editingCommand.tree, (node) => node.type === 'button' && node.props.role === 'switch')[0];
  assert.equal(cmdSwitch.props['aria-label'], '启用（保存后仅在该工作区的会话中注册）');
  assert.equal(findAll(editingCommand.tree, (node) => node.props.id === 'dsh-rc-cmd-name').length, 1);
  assert.equal(byClass(editingCommand.tree, 'dsh-rc-list').length, 0);
  assertNoManualDirectoryControls(editingCommand.tree);

  const wsRuleEditor = { kind: 'rule', scopeId: 'w-zeta', id: 'zr1', title: 'Zeta 规则', body: 'Zeta 使用 tabs。', enabled: true };
  const editingRule = renderPage({ overrides: { 11: 'w-zeta', 7: wsRuleEditor }, extra: { 1: stateWithWorkspaces, 2: false } });
  assert.match(textOf(editingRule.tree), /编辑规则/);
  const ruleSwitch = findAll(editingRule.tree, (node) => node.type === 'button' && node.props.role === 'switch')[0];
  assert.equal(ruleSwitch.props['aria-label'], '启用（保存后写入该工作区的 AGENTS.md，由 DSH 按项目指令加载）');
  assertNoManualDirectoryControls(editingRule.tree);
});

test('empty workspace states, missing-directory warning, duplicate titles and stale scope fallback are handled automatically', () => {
  const emptyState = {
    ...stateWithWorkspaces,
    workspaces: [{
      ...zetaState,
      rules: [],
      commands: [],
      runtime: { registered: [], failures: {}, otherCommands: [], loadProblem: '', activeAgents: 0 },
      agentsMd: { ...zetaState.agentsMd, exists: false, size: 0, content: '', unmanagedText: '', managed: false },
    }],
  };
  const rules = renderPage({ overrides: { 11: 'w-zeta' }, extra: { 1: emptyState, 2: false } });
  let text = textOf(rules.tree);
  assert.match(text, /这个工作区还没有规则/);
  assert.match(text, /例如该项目的编码约定/);
  assert.match(text, /新建第一条规则/);
  assert.ok(text.includes('AGENTS.md 预览（首次保存规则后生成）'));
  assert.equal(scopeTabButtons(rules.tree).length, 2, 'only Global + the one discovered workspace are rendered');
  const commands = renderPage({ overrides: { 4: 'commands', 11: 'w-zeta' }, extra: { 1: emptyState, 2: false } });
  text = textOf(commands.tree);
  assert.match(text, /这个工作区还没有命令/);
  assert.match(text, /例如 \/review/);
  assert.match(text, /新建第一条命令/);

  // Missing workspace directory: explicit warning plus unavailable tab style, no manual removal action; rest remains usable.
  const missing = renderPage({ overrides: { 11: 'w-alpha' }, extra: { 1: stateWithWorkspaces, 2: false } });
  text = textOf(missing.tree);
  assert.match(text, /Alpha 规则/);
  assert.ok(text.includes(`工作区目录不存在或不可访问：${ALPHA_PATH}。请恢复该目录后再修改规则；或在 DSH 侧栏的工作区列表中移除该工作区。`));
  const warning = findAll(missing.tree, (node) => node.props.role === 'alert' && typeof node.props.className === 'string' && node.props.className.includes('dsh-rc-scope-warning'));
  assert.equal(warning.length, 1);
  assert.equal(findAll(warning[0], (node) => node.type === 'button').length, 0, 'the warning has no remove button');
  assert.equal(scopeTabButtons(missing.tree)[2].props.className.includes('is-missing'), true);
  assert.equal(scopeTabButtons(missing.tree)[1].props.className.includes('is-missing'), false);
  assertNoManualDirectoryControls(missing.tree);

  // Two workspaces with the same title use their full paths as tab labels to stay distinguishable.
  const clone = { ...zetaState, id: 'w-clone', path: 'E:\\other\\zeta', files: { ...zetaState.files, agentsFile: 'E:\\other\\zeta\\AGENTS.md' } };
  const duplicates = renderPage({ extra: { 1: { ...stateWithWorkspaces, workspaces: [zetaState, clone] }, 2: false } });
  const dupTabs = scopeTabButtons(duplicates.tree);
  assert.equal(dupTabs.length, 3);
  assert.equal(textOf(dupTabs[1]).includes(ZETA_PATH), true);
  assert.equal(textOf(dupTabs[2]).includes('E:\\other\\zeta'), true);
  assert.deepEqual(dupTabs.map((tab) => tab.props['aria-selected']), [true, false, false]);

  // A workspace id that no longer exists (for example removed in DSH since the last state read) falls back to Global.
  const stale = renderPage({ overrides: { 11: 'removed-workspace-id' }, extra: { 1: stateWithWorkspaces, 2: false } });
  text = textOf(stale.tree);
  assert.match(text, /中文优先/);
  assert.ok(!text.includes('Zeta 规则'));
  assert.deepEqual(scopeTabButtons(stale.tree).map((tab) => tab.props['aria-selected']), [true, false, false, false]);
  assertNoManualDirectoryControls(stale.tree);
});

test('automatic workspace UI keeps English copy, exposes no manual directory management and wires quiet periodic sync', () => {
  const english = renderPage({ locale: 'en-US', overrides: { 11: 'w-zeta' }, extra: { 1: stateWithWorkspaces, 2: false } });
  const enText = textOf(english.tree);
  assert.match(enText, /Global/);
  assert.match(enText, /Workspace rules/);
  assert.match(enText, /Current workspace:/);
  assert.match(enText, /written to this workspace/);
  assert.match(enText, /discovered automatically from DSH/);
  assert.match(enText, /same order as the sidebar/);
  assert.ok(!enText.includes('独立目录'));
  assert.ok(!enText.includes('添加独立目录'));
  assert.ok(!enText.includes('移除目录'));
  assertNoManualDirectoryControls(english.tree);
  assert.equal(scopeTabButtons(english.tree).length, 4);
  assert.deepEqual(scopeTabButtons(english.tree).map((tab) => tab.props.title), ['Global', ZETA_PATH, ALPHA_PATH, DEFAULT_WS_PATH]);
  assert.deepEqual(menuTabButtons(english.tree).map((tab) => textOf(tab).trim()), ['Rules', 'Commands'], 'English top-level menu tabs have no count badges either');
  assert.equal(findAll(menuTabButtons(english.tree), (node) => node.props.className === 'dsh-rc-count').length, 0);

  const enCommands = renderPage({ locale: 'en-US', overrides: { 4: 'commands', 11: 'w-zeta' }, extra: { 1: stateWithWorkspaces, 2: false } });
  const enCommandsText = textOf(enCommands.tree);
  assert.match(enCommandsText, /Enabled · available only in this workspace/);
  assert.match(enCommandsText, /Workspace commands · Zeta 项目/);
  assert.ok(!enCommandsText.includes('Add directory') && !enCommandsText.includes('Remove directory'));
  assertNoManualDirectoryControls(enCommands.tree);

  assert.ok(source.includes('setInterval(sync, 3000)'), 'open panel quietly re-reads state so workspace changes/reordering appear automatically');
  assert.ok(source.includes("win.addEventListener('focus', sync)"), 'returning focus to the window refreshes workspace tabs');
  assert.ok(source.includes('stateVersionRef'), 'stale background responses are ignored');
});

const externalRule = {
  id: 'r-ext', title: 'API 规则', body: '仅适用于 API 路径。', enabled: false, createdAt: '', updatedAt: '',
  source: { tool: 'cursor', label: 'Cursor', path: '.cursor/rules/api.mdc', reviewReason: 'conditional', meta: 'globs=src/api/**' },
};
const externalCommand = {
  id: 'c-ext', name: 'review', description: 'Review code', template: 'Review this: $ARGUMENTS',
  enabled: true, registered: true, registrationError: '',
  source: { tool: 'claude', label: 'Claude Code', path: '.claude/commands/review.md' },
};
const externalImports = {
  records: [
    { key: 'rule|dsh|AGENTS.md', kind: 'rule', tool: 'dsh', toolLabel: 'DeepSeek Harness', path: 'AGENTS.md', state: 'native', targetLabel: '', reviewReason: '', importedAt: '' },
    { key: 'rule|cursor|.cursor/rules/api.mdc', kind: 'rule', tool: 'cursor', toolLabel: 'Cursor', path: '.cursor/rules/api.mdc', state: 'disabled', targetLabel: 'API 规则', reviewReason: 'conditional', importedAt: '' },
    { key: 'command|claude|.claude/commands/review.md', kind: 'command', tool: 'claude', toolLabel: 'Claude Code', path: '.claude/commands/review.md', state: 'enabled', targetLabel: '/review', reviewReason: '', importedAt: '' },
    { key: 'command|claude|.claude/commands/deploy.md', kind: 'command', tool: 'claude', toolLabel: 'Claude Code', path: '.claude/commands/deploy.md', state: 'disabled', targetLabel: '/deploy', reviewReason: 'syntax', importedAt: '' },
    { key: 'command|claude|.claude/commands/old.md', kind: 'command', tool: 'claude', toolLabel: 'Claude Code', path: '.claude/commands/old.md', state: 'removed', targetLabel: '', reviewReason: '', importedAt: '' },
  ],
  summary: {
    at: '2026-12-19T12:00:00.000Z', scope: 'global', scanned: 5, skipped: 0, importedRules: 1, importedCommands: 2,
    review: 1, native: 1, issues: [{ kind: 'rule', path: '.cursor/rules/bad.mdc', message: '解析失败：示例错误。' }],
  },
  loadProblem: '',
};
const externalState = {
  ...fakeState,
  rules: [...fakeState.rules, externalRule],
  commands: [...fakeState.commands, externalCommand],
  imports: externalImports,
};

test('rules view tags imported rules with their origin and explains conditional review; external rule sources list only rule records', () => {
  const { tree } = renderPage({ extra: { 1: externalState, 2: false } });
  const text = textOf(tree);
  assert.match(text, /导入自 Cursor · \.cursor\/rules\/api\.mdc/u);
  assert.match(text, /条件规则：原工具仅在特定路径、模式或场景下应用/u);
  assert.match(text, /外部规则来源（2）/u, 'one native rule file plus one imported conditional rule');
  assert.match(text, /DSH 原生已加载 · 不重复导入/u);
  assert.match(text, /已导入 · 待人工确认/u);
  assert.match(text, /对应条目：API 规则/u);
  assert.match(text, /上次扫描：新增导入规则 1 条、命令 2 条；需人工确认 1 条；DSH 原生规则文件 1 个；问题 1 个。/u);
  assert.match(text, /解析失败：示例错误。/u);
  assert.ok(!text.includes('.claude/commands/review.md'), 'command source records are filtered out of the rules section');
  assert.ok(!text.includes('已导入并启用'), 'commands records do not leak into the rules source list');
  const section = byClass(tree, 'dsh-rc-imports')[0];
  assert.ok(section, 'external rule sources live in a collapsible section');
  assert.equal(section.type, 'details');
  assert.equal(textOf(findAll(section, (node) => node.type === 'summary')[0]).trim(), '外部规则来源（2）');
  const rows = byClass(section, 'dsh-rc-import-row');
  assert.equal(rows.length, 2);
  assert.equal(textOf(rows[0]).includes('AGENTS.md'), true);
  assert.equal(textOf(rows[1]).includes('.cursor/rules/api.mdc'), true);
  const buttons = findAll(section, (node) => node.type === 'button');
  assert.equal(buttons.length, 1);
  assert.match(textOf(buttons[0]), /立即扫描外部来源/u);
  assert.equal(typeof buttons[0].props.onClick, 'function');
  // Top-level tabs still carry no counts after imported items increase the scope totals.
  assert.deepEqual(menuTabButtons(tree).map((tab) => textOf(tab).trim()), ['规则', '命令']);
  assert.equal(findAll(menuTabButtons(tree), (node) => node.props.className === 'dsh-rc-count').length, 0);
  assert.equal(textOf(menuTabButtons(tree)[0]).includes('3'), false);
});

test('commands view tags imported commands and shows review, removed and enabled states from command records only', () => {
  const { tree } = renderPage({ overrides: { 4: 'commands' }, extra: { 1: externalState, 2: false } });
  const text = textOf(tree);
  assert.match(text, /导入自 Claude Code · \.claude\/commands\/review\.md/u);
  assert.match(text, /外部命令来源（3）/u, 'enabled, syntax-reviewed disabled and removed command records');
  assert.match(text, /已导入并启用/u);
  assert.match(text, /已导入 · 待人工确认/u);
  assert.match(text, /该命令使用了原工具专属的执行或文件注入语法/u);
  assert.match(text, /已忽略 · 导入的条目已删除/u);
  assert.match(text, /对应条目：\/deploy/u);
  assert.ok(!text.includes('.cursor/rules/api.mdc'), 'rule source records are filtered out of the commands section');
  const section = byClass(tree, 'dsh-rc-imports')[0];
  const rows = byClass(section, 'dsh-rc-import-row');
  assert.equal(rows.length, 3);
  assert.match(textOf(rows[0]), /Claude Code.*\.claude\/commands\/review\.md.*已导入并启用/u);
  assert.match(textOf(rows[1]), /已导入 · 待人工确认/u);
  assert.match(textOf(rows[1]), /该命令使用了原工具专属的执行或文件注入语法/u);
  assert.match(textOf(rows[2]), /已忽略 · 导入的条目已删除/u);
  // Only the command-specific syntax review note appears here; the conditional-rule note stays on the rules tab.
  const reviewNotes = byClass(tree, 'dsh-rc-import-review');
  assert.equal(reviewNotes.length, 1);
  assert.match(textOf(reviewNotes[0]), /该命令使用了原工具专属的执行或文件注入语法/u);
  assert.ok(!text.includes('条件规则：原工具仅在特定路径'), 'the rules section is not rendered on the commands tab');
});

test('external import UI is localized in English and keeps the quiet poll separate from scanning', () => {
  const rules = renderPage({ locale: 'en-US', extra: { 1: externalState, 2: false } });
  const rulesText = textOf(rules.tree);
  assert.match(rulesText, /External rule sources \(2\)/u);
  assert.match(rulesText, /Imported from Cursor · \.cursor\/rules\/api\.mdc/u);
  assert.match(rulesText, /Imported · needs review/u);
  assert.match(rulesText, /Conditional rule: the original tool applied it only to specific paths/u);
  assert.match(rulesText, /Loaded natively by DSH · not imported again/u);
  assert.match(rulesText, /Last scan: 1 rule\(s\) and 2 command\(s\) newly imported; 1 need review; 1 native DSH rule file\(s\); 1 issue\(s\)\./u);
  assert.match(rulesText, /Item: API 规则/u);
  assert.match(rulesText, /Scan external sources now/u);
  const commands = renderPage({ locale: 'en-US', overrides: { 4: 'commands' }, extra: { 1: externalState, 2: false } });
  const commandsText = textOf(commands.tree);
  assert.match(commandsText, /External command sources \(3\)/u);
  assert.match(commandsText, /Imported from Claude Code · \.claude\/commands\/review\.md/u);
  assert.match(commandsText, /Imported and enabled/u);
  assert.match(commandsText, /Imported · needs review/u);
  assert.match(commandsText, /This command uses tool-specific execution or file-injection syntax/u);
  assert.match(commandsText, /Ignored · imported item was deleted/u);
  assert.match(commandsText, /Item: \/deploy/u);

  assert.ok(source.includes("requestJson('GET', '/state?scan=1')"), 'opening or refreshing the panel triggers a scan');
  assert.ok(source.includes("requestJson('POST', '/imports/scan', { scope: activeScopeId })"), 'the manual scan button is scoped and authenticated through the same API');
  assert.ok(source.includes("requestJson('GET', '/state')"), 'the quiet periodic poll keeps using the read-only state route');
  assert.match(source, /setInterval\(sync, 3000\)/u);
});
