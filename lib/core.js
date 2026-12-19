/**
 * dsh-rules-commands — host-side pure logic.
 *
 * Owns the stores under `$DSH_HOME/rules-commands/`:
 *   - rules.json     the panel's global rule library (title / body / enabled)
 *   - commands.json  global custom slash commands (name / description / template / enabled)
 *   - workspaces/<path-key>/  per-DSH-workspace rule libraries, command libraries and backups
 *
 * Rules are materialised into a managed block inside `$DSH_HOME/AGENTS.md`
 * (the user-global instruction file read by DSH). Everything outside the block
 * is left byte-for-byte untouched. Every write to AGENTS.md first backs up the
 * current file. Commands are registered by the host entry; this module only
 * stores them and expands their prompt templates.
 *
 * The list and order of DSH workspaces are owned by DSH's `workspaceRegistry`;
 * this module never stores a directory list. For a workspace supplied by the
 * host it derives the workspace's own stores from the canonical path. Enabled
 * workspace rules are materialised into a managed block inside
 * `<workspace>/AGENTS.md`, which DSH loads for sessions working in that
 * directory or beneath it. The host registers workspace commands only for
 * agents whose working directory is inside a currently registered workspace.
 *
 * No DSH runtime imports: this file is unit-testable with plain Node.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const DATA_DIR_NAME = 'rules-commands';
export const BEGIN_MARKER = '<!-- dsh-rules-commands:begin -->';
export const END_MARKER = '<!-- dsh-rules-commands:end -->';
export const STORE_VERSION = 1;

export const LIMITS = Object.freeze({
  ruleTitle: 120,
  ruleBody: 100_000,
  rules: 200,
  commandName: 48,
  commandDescription: 160,
  commandTemplate: 100_000,
  commands: 200,
  backupKeep: 20,
  agentsPreview: 200_000,
});

const COMMAND_NAME_RE = /^[a-z][a-z0-9_-]*$/u;

/** An error whose message is safe and useful to show in the panel. */
export class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UserError';
  }
}

function errText(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Resolve all files owned by one store rooted at a DSH home directory. */
export function createStore(dshHome) {
  if (typeof dshHome !== 'string' || dshHome.trim() === '') {
    throw new TypeError('createStore(dshHome): dshHome must be a non-empty string');
  }
  const home = resolve(dshHome);
  const dataDir = join(home, DATA_DIR_NAME);
  return {
    home,
    dataDir,
    rulesFile: join(dataDir, 'rules.json'),
    commandsFile: join(dataDir, 'commands.json'),
    backupDir: join(dataDir, 'backups'),
    agentsFile: join(home, 'AGENTS.md'),
    workspacesDir: join(dataDir, 'workspaces'),
  };
}

/** Atomic-enough write: temp file in the same directory, then rename over the target. */
export function writeAtomic(file, text) {
  mkdirSync(resolve(file, '..'), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, text, 'utf8');
    renameSync(temp, file);
  } catch (error) {
    try { rmSync(temp, { force: true }); } catch { /* best effort */ }
    throw new UserError(`写入失败（${file}）：${errText(error)}`);
  }
}

function readMaybe(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return null;
    throw new UserError(`读取失败（${file}）：${errText(error)}`);
  }
}

function readJsonFile(file, label) {
  const raw = readMaybe(file);
  if (raw === null) return null;
  try {
    return JSON.parse(raw.replace(/^\uFEFF/u, ''));
  } catch {
    throw new UserError(`${label}已损坏，无法解析。请修复该文件或从备份恢复：${file}`);
  }
}

function jsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Provenance kept on rules and commands that were imported from an external
 * tool. Only these whitelisted string fields survive storage, so a stored item
 * can never smuggle arbitrary nested data into snapshots. Returns null when no
 * usable provenance is present.
 */
export function sanitizeSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const cut = (value, limit) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');
  const source = {};
  const fields = {
    tool: 40,
    label: 60,
    path: 500,
    originalName: 160,
    reviewReason: 40,
    meta: 300,
    importedAt: 40,
  };
  for (const [key, limit] of Object.entries(fields)) {
    const value = cut(raw[key], limit);
    if (value !== '') source[key] = value;
  }
  return Object.keys(source).length === 0 ? null : source;
}

/* ────────────────────────────── rules store ────────────────────────────── */

/** Read the rule library. Missing file → empty list; malformed root → UserError. */
export function readRules(store) {
  const parsed = readJsonFile(store.rulesFile, '规则数据文件');
  if (parsed === null) return [];
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? parsed.rules : undefined;
  if (!Array.isArray(list)) throw new UserError('规则数据文件格式无法识别（缺少 rules 数组）。');
  const seen = new Set();
  const rules = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.id !== 'string' || item.id === '' || seen.has(item.id)) continue;
    if (typeof item.title !== 'string' || typeof item.body !== 'string') continue;
    seen.add(item.id);
    const source = sanitizeSource(item.source);
    rules.push({
      id: item.id,
      title: item.title,
      body: item.body,
      enabled: item.enabled !== false,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      ...(source === null ? {} : { source }),
    });
  }
  return rules;
}

function writeRulesFile(store, rules) {
  writeAtomic(store.rulesFile, jsonText({ version: STORE_VERSION, rules }));
}

/** Render the managed AGENTS.md block for the given rule library. */
export function renderRulesBlock(rules) {
  const lines = [
    BEGIN_MARKER,
    '<!-- 本区块由「规则与命令」面板维护；区块外内容保留原样，手工改动区块会被下次保存覆盖。 -->',
    '',
  ];
  const enabled = rules.filter((rule) => rule.enabled !== false);
  if (enabled.length === 0) {
    lines.push('<!-- 当前没有启用的规则 -->', '');
  } else {
    for (const rule of enabled) {
      lines.push(`### ${rule.title}`, '');
      const body = rule.body.trim();
      if (body !== '') lines.push(body, '');
    }
  }
  lines.push(END_MARKER);
  return lines.join('\n');
}

/** Locate the single managed block, if any. Throws on partial/duplicated markers. */
export function locateManagedBlock(text) {
  if (typeof text !== 'string') return null;
  const begin = text.indexOf(BEGIN_MARKER);
  const end = text.indexOf(END_MARKER);
  if (begin === -1 && end === -1) return null;
  if (begin === -1 || end === -1 || end < begin) {
    throw new UserError(
      'AGENTS.md 中的规则托管标记不完整（begin/end 必须成对且顺序正确）。请先手工修复或删除残留标记，面板不会覆盖可疑文件。',
    );
  }
  const secondBegin = text.indexOf(BEGIN_MARKER, begin + BEGIN_MARKER.length);
  const secondEnd = text.indexOf(END_MARKER, end + END_MARKER.length);
  if (secondBegin !== -1 || secondEnd !== -1) {
    throw new UserError('AGENTS.md 中存在多组规则托管标记。请只保留一组，或手工合并后再保存。');
  }
  return { begin, end: end + END_MARKER.length };
}

/** Produce the next AGENTS.md text, preserving everything outside the managed block. */
export function mergeManagedBlock(existingText, rules) {
  const block = renderRulesBlock(rules);
  if (existingText === null) return `${block}\n`;
  const range = locateManagedBlock(existingText);
  if (range !== null) return existingText.slice(0, range.begin) + block + existingText.slice(range.end);
  if (existingText === '') return `${block}\n`;
  let separator = '\n\n';
  if (existingText.endsWith('\n\n') || existingText.endsWith('\r\n\r\n')) separator = '';
  else if (existingText.endsWith('\n')) separator = '\n';
  return `${existingText}${separator}${block}\n`;
}

/** Text outside the managed block (what the panel never rewrites). */
export function unmanagedText(existingText) {
  if (existingText === null) return '';
  let range = null;
  try { range = locateManagedBlock(existingText); } catch { return existingText; }
  if (range === null) return existingText;
  return existingText.slice(0, range.begin) + existingText.slice(range.end);
}

function backupAgents(store, existingText) {
  if (existingText === null) return null;
  mkdirSync(store.backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const name = `AGENTS.md-${stamp}-${randomBytes(2).toString('hex')}.bak`;
  writeFileSync(join(store.backupDir, name), existingText, 'utf8');
  pruneBackups(store.backupDir);
  return name;
}

function pruneBackups(backupDir) {
  let names;
  try { names = readdirSync(backupDir); } catch { return; }
  const ours = names.filter((name) => /^AGENTS\.md-.*\.bak$/u.test(name)).sort();
  const excess = ours.length - LIMITS.backupKeep;
  for (let i = 0; i < excess; i += 1) {
    try { rmSync(join(backupDir, ours[i]), { force: true }); } catch { /* best effort */ }
  }
}

/* ────────────────────────────── workspace scopes ────────────────────────────── */

/** Case-normalised comparison key for a directory path (Windows paths are case-insensitive). */
function directoryKey(path) {
  const absolute = resolve(path);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

/** Whether `candidate` is `root` itself or lies beneath it. Both paths are resolved first. */
export function isWithinDirectory(candidate, root) {
  if (typeof candidate !== 'string' || typeof root !== 'string') return false;
  const rel = relative(directoryKey(root), directoryKey(candidate));
  if (rel === '') return true;
  if (isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

/** Whether `path` currently exists and is a directory. Never throws. */
export function directoryExists(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** Short display name for a workspace path (its final segment), used when DSH has no title. */
export function directoryLabel(path) {
  const absolute = resolve(path);
  return basename(absolute) || absolute;
}

/**
 * Deterministic storage name for the rules/commands of one DSH workspace.
 * Derived from the canonical directory path, so reordering, retitling or
 * removing/re-adding the workspace registration never orphans its data.
 */
export function workspaceStorageKey(path) {
  return createHash('sha256').update(directoryKey(path), 'utf8').digest('hex').slice(0, 24);
}

/**
 * Store paths for one DSH workspace: its own rule library, command library and
 * backups under the plugin home, and its AGENTS.md inside the workspace directory.
 * The workspace list itself is owned by DSH's workspaceRegistry, not by this plugin.
 */
export function createWorkspaceStore(baseStore, workspace) {
  if (!workspace || typeof workspace !== 'object' || typeof workspace.path !== 'string' || workspace.path.trim() === '') {
    throw new TypeError('createWorkspaceStore(baseStore, workspace): workspace must have a path');
  }
  const workspacePath = resolve(workspace.path);
  const dataDir = join(baseStore.workspacesDir, workspaceStorageKey(workspacePath));
  return {
    home: baseStore.home,
    dataDir,
    rulesFile: join(dataDir, 'rules.json'),
    commandsFile: join(dataDir, 'commands.json'),
    backupDir: join(dataDir, 'backups'),
    agentsFile: join(workspacePath, 'AGENTS.md'),
    workspacePath,
    workspaceId: typeof workspace.id === 'string' ? workspace.id : '',
  };
}

/** The registered workspace that owns `cwd`, or null. The most specific path wins if workspaces overlap. */
export function matchWorkspaceScope(workspaces, cwd) {
  if (!Array.isArray(workspaces) || typeof cwd !== 'string' || cwd.trim() === '') return null;
  const absolute = resolve(cwd);
  let best = null;
  let bestLength = -1;
  for (const workspace of workspaces) {
    if (!workspace || typeof workspace.path !== 'string') continue;
    if (!isWithinDirectory(absolute, workspace.path)) continue;
    const length = directoryKey(workspace.path).length;
    if (length > bestLength) {
      best = workspace;
      bestLength = length;
    }
  }
  return best;
}

/** Whether a store's workspace directory is still present. Global stores have no workspacePath. */
export function workspaceStoreAvailable(store) {
  if (!store || typeof store.workspacePath !== 'string') return true;
  return directoryExists(store.workspacePath);
}

function assertWorkspaceUsable(store) {
  if (workspaceStoreAvailable(store)) return;
  throw new UserError(`工作区目录不存在或不可用：${store.workspacePath}。请恢复该目录后再修改规则；规则库本身未被改动。`);
}

/** Commit a rule library: write rules.json and the managed AGENTS.md block, with backup + rollback. */
function commitRules(store, nextRules) {
  assertWorkspaceUsable(store);
  const existingAgents = readMaybe(store.agentsFile);
  const nextAgents = mergeManagedBlock(existingAgents, nextRules); // may throw before anything is written
  const previousRulesRaw = readMaybe(store.rulesFile);
  const backup = backupAgents(store, existingAgents);
  try {
    writeRulesFile(store, nextRules);
    writeAtomic(store.agentsFile, nextAgents);
  } catch (error) {
    try {
      if (previousRulesRaw === null) rmSync(store.rulesFile, { force: true });
      else writeAtomic(store.rulesFile, previousRulesRaw);
    } catch { /* keep original error */ }
    try {
      if (existingAgents === null) rmSync(store.agentsFile, { force: true });
      else writeAtomic(store.agentsFile, existingAgents);
    } catch { /* keep original error */ }
    throw error;
  }
  return { backup };
}

function checkMarkers(...values) {
  for (const value of values) {
    if (typeof value === 'string' && (value.includes(BEGIN_MARKER) || value.includes(END_MARKER))) {
      throw new UserError('规则内容不能包含面板的托管区块标记。');
    }
  }
}

function normalizeRuleTitle(value) {
  if (typeof value !== 'string') throw new UserError('规则标题不能为空。');
  const title = value.trim();
  if (title === '') throw new UserError('规则标题不能为空。');
  if (/[\r\n]/u.test(title)) throw new UserError('规则标题不能包含换行；较长的说明请写在正文里。');
  if (title.length > LIMITS.ruleTitle) throw new UserError(`规则标题最多 ${LIMITS.ruleTitle} 个字符。`);
  return title;
}

function normalizeRuleBody(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new UserError('规则正文必须是文本。');
  const body = value.trim();
  if (body.length > LIMITS.ruleBody) throw new UserError(`规则正文最多 ${LIMITS.ruleBody} 个字符。`);
  return body;
}

/** Create or update one rule. Returns `{ rule, created, backup }`. */
export function saveRule(store, input) {
  const data = input && typeof input === 'object' ? input : {};
  const current = readRules(store);
  const id = typeof data.id === 'string' ? data.id : '';
  const title = normalizeRuleTitle(data.title);
  const body = normalizeRuleBody(data.body);
  checkMarkers(title, body);
  const enabledInput = typeof data.enabled === 'boolean' ? data.enabled : undefined;
  const now = new Date().toISOString();
  let rule;
  let next;
  let created;
  if (id !== '') {
    const index = current.findIndex((item) => item.id === id);
    if (index === -1) throw new UserError('这条规则不存在，可能已经被删除。请刷新后重试。');
    rule = {
      ...current[index],
      title,
      body,
      updatedAt: now,
      ...(enabledInput === undefined ? {} : { enabled: enabledInput }),
    };
    next = current.slice();
    next[index] = rule;
    created = false;
  } else {
    if (current.length >= LIMITS.rules) throw new UserError(`规则数量已达上限（${LIMITS.rules} 条）。`);
    rule = {
      id: randomUUID(),
      title,
      body,
      enabled: enabledInput !== false,
      createdAt: now,
      updatedAt: now,
    };
    next = [...current, rule];
    created = true;
  }
  const { backup } = commitRules(store, next);
  return { rule, created, backup };
}

/**
 * Append several validated rules in ONE commit: a single backup, one rules.json
 * write and one AGENTS.md write. Used by the external importer so importing a
 * batch of rules cannot push the pre-import AGENTS.md out of the backup window.
 * Validation is all-or-nothing: a bad draft throws before anything is written.
 */
export function addRulesBatch(store, drafts) {
  if (!Array.isArray(drafts)) throw new TypeError('addRulesBatch(store, drafts): drafts must be an array');
  const current = readRules(store);
  if (current.length + drafts.length > LIMITS.rules) {
    throw new UserError(`规则数量已达上限（${LIMITS.rules} 条）。`);
  }
  const now = new Date().toISOString();
  const added = [];
  for (const draft of drafts) {
    const data = draft && typeof draft === 'object' ? draft : {};
    const title = normalizeRuleTitle(data.title);
    const body = normalizeRuleBody(data.body);
    checkMarkers(title, body);
    const source = sanitizeSource(data.source);
    added.push({
      id: randomUUID(),
      title,
      body,
      enabled: data.enabled !== false,
      createdAt: now,
      updatedAt: now,
      ...(source === null ? {} : { source }),
    });
  }
  if (added.length === 0) return { rules: [], backup: null };
  const { backup } = commitRules(store, [...current, ...added]);
  return { rules: added, backup };
}

/** Enable or disable one rule. Disabled rules keep their text in rules.json but leave AGENTS.md. */
export function toggleRule(store, id, enabled) {
  if (typeof id !== 'string' || id === '') throw new UserError('缺少要操作的规则 id。');
  if (typeof enabled !== 'boolean') throw new UserError('enabled 必须是布尔值。');
  const current = readRules(store);
  const index = current.findIndex((item) => item.id === id);
  if (index === -1) throw new UserError('这条规则不存在，可能已经被删除。请刷新后重试。');
  const rule = { ...current[index], enabled, updatedAt: new Date().toISOString() };
  const next = current.slice();
  next[index] = rule;
  const { backup } = commitRules(store, next);
  return { rule, backup };
}

/** Delete one rule. */
export function deleteRule(store, id) {
  if (typeof id !== 'string' || id === '') throw new UserError('缺少要删除的规则 id。');
  const current = readRules(store);
  const removed = current.find((item) => item.id === id);
  if (removed === undefined) throw new UserError('这条规则不存在，可能已经被删除。请刷新后重试。');
  const next = current.filter((item) => item.id !== id);
  const { backup } = commitRules(store, next);
  return { rule: removed, backup };
}

/* ────────────────────────────── commands store ────────────────────────────── */

/** Read the command store. Missing file → empty list; malformed root → UserError. */
export function readCommands(store) {
  const parsed = readJsonFile(store.commandsFile, '命令数据文件');
  if (parsed === null) return [];
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? parsed.commands : undefined;
  if (!Array.isArray(list)) throw new UserError('命令数据文件格式无法识别（缺少 commands 数组）。');
  const seenIds = new Set();
  const seenNames = new Set();
  const commands = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.id !== 'string' || item.id === '' || seenIds.has(item.id)) continue;
    if (typeof item.name !== 'string' || typeof item.template !== 'string') continue;
    if (!COMMAND_NAME_RE.test(item.name) || item.name.length > LIMITS.commandName) continue;
    if (seenNames.has(item.name)) continue;
    seenIds.add(item.id);
    seenNames.add(item.name);
    const source = sanitizeSource(item.source);
    commands.push({
      id: item.id,
      name: item.name,
      description: typeof item.description === 'string' && item.description.trim() !== ''
        ? item.description
        : defaultCommandDescription(item.template, item.name),
      template: item.template,
      enabled: item.enabled !== false,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      ...(source === null ? {} : { source }),
    });
  }
  return commands;
}

/** Write the command list as-is (also used by the host for rollback after a registration conflict). */
export function writeCommands(store, commands) {
  writeAtomic(store.commandsFile, jsonText({ version: STORE_VERSION, commands }));
}

function normalizeCommandName(value) {
  if (typeof value !== 'string') throw new UserError('命令名不能为空。');
  let name = value.trim();
  if (name.startsWith('/')) name = name.slice(1);
  if (name === '') throw new UserError('命令名不能为空。');
  if (name.length > LIMITS.commandName) throw new UserError(`命令名最多 ${LIMITS.commandName} 个字符。`);
  if (!COMMAND_NAME_RE.test(name)) {
    throw new UserError('命令名需以小写字母开头，只能包含小写字母、数字、连字符（-）或下划线（_）。');
  }
  return name;
}

function normalizeCommandDescription(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new UserError('命令说明必须是文本。');
  const description = value.replace(/\s+/gu, ' ').trim();
  if (description.length > LIMITS.commandDescription) {
    throw new UserError(`命令说明最多 ${LIMITS.commandDescription} 个字符。`);
  }
  return description;
}

function normalizeCommandTemplate(value) {
  if (typeof value !== 'string') throw new UserError('命令模板不能为空。');
  const template = value.trim();
  if (template === '') throw new UserError('命令模板不能为空。写下要发给 AI 的提示词。');
  if (template.length > LIMITS.commandTemplate) throw new UserError(`命令模板最多 ${LIMITS.commandTemplate} 个字符。`);
  return template;
}

/** One-line description derived from the template's first non-empty line. */
export function defaultCommandDescription(template, name) {
  const firstLine = String(template ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line !== '') ?? '';
  // Strip Markdown lead-ins and parameter placeholders so the menu summary
  // stays readable instead of echoing "$ARGUMENTS" back to the user.
  const compact = firstLine
    .replace(/^[#>\-*\s]+/u, '')
    .replace(/\$(?:ARGUMENTS|[1-9])(?![A-Za-z0-9_])/gu, '')
    .replace(/\s+/gu, ' ')
    .replace(/\s+([，。；：、,.;:!?！？])/gu, '$1')
    .trim();
  const source = compact !== '' ? compact : `自定义命令 /${name}`;
  return source.length > 72 ? `${source.slice(0, 72)}…` : source;
}

/** Create or update one custom command. Returns `{ command, created }`. */
export function saveCommand(store, input) {
  const data = input && typeof input === 'object' ? input : {};
  const current = readCommands(store);
  const id = typeof data.id === 'string' ? data.id : '';
  const name = normalizeCommandName(data.name);
  const template = normalizeCommandTemplate(data.template);
  let description = normalizeCommandDescription(data.description);
  if (description === '') description = defaultCommandDescription(template, name);
  const enabledInput = typeof data.enabled === 'boolean' ? data.enabled : undefined;
  const duplicate = current.find((item) => item.name === name && item.id !== id);
  if (duplicate !== undefined) throw new UserError(`已经存在名为 /${name} 的命令，请换一个名字。`);
  const now = new Date().toISOString();
  let command;
  let next;
  let created;
  if (id !== '') {
    const index = current.findIndex((item) => item.id === id);
    if (index === -1) throw new UserError('这条命令不存在，可能已经被删除。请刷新后重试。');
    command = {
      ...current[index],
      name,
      description,
      template,
      updatedAt: now,
      ...(enabledInput === undefined ? {} : { enabled: enabledInput }),
    };
    next = current.slice();
    next[index] = command;
    created = false;
  } else {
    if (current.length >= LIMITS.commands) throw new UserError(`命令数量已达上限（${LIMITS.commands} 条）。`);
    const source = sanitizeSource(data.source);
    command = {
      id: randomUUID(),
      name,
      description,
      template,
      enabled: enabledInput !== false,
      createdAt: now,
      updatedAt: now,
      ...(source === null ? {} : { source }),
    };
    next = [...current, command];
    created = true;
  }
  writeCommands(store, next);
  return { command, created };
}

/** Enable or disable one custom command. The host re-registers or unregisters it. */
export function toggleCommand(store, id, enabled) {
  if (typeof id !== 'string' || id === '') throw new UserError('缺少要操作的命令 id。');
  if (typeof enabled !== 'boolean') throw new UserError('enabled 必须是布尔值。');
  const current = readCommands(store);
  const index = current.findIndex((item) => item.id === id);
  if (index === -1) throw new UserError('这条命令不存在，可能已经被删除。请刷新后重试。');
  const command = { ...current[index], enabled, updatedAt: new Date().toISOString() };
  const next = current.slice();
  next[index] = command;
  writeCommands(store, next);
  return { command };
}

/** Delete one custom command. */
export function deleteCommand(store, id) {
  if (typeof id !== 'string' || id === '') throw new UserError('缺少要删除的命令 id。');
  const current = readCommands(store);
  const removed = current.find((item) => item.id === id);
  if (removed === undefined) throw new UserError('这条命令不存在，可能已经被删除。请刷新后重试。');
  writeCommands(store, current.filter((item) => item.id !== id));
  return { command: removed };
}

/**
 * Expand a custom command template with the text typed after the command name.
 *
 * Placeholders: `$ARGUMENTS` (all arguments) and `$1`…`$9` (whitespace-separated
 * positional arguments). A template without placeholders sends itself and
 * appends non-empty input on a new line. A placeholder template invoked without
 * the arguments it needs returns `{ ok: false }` so nothing incomplete is sent.
 *
 * @param {string} template
 * @param {string} rawInput text following `/name`
 * @param {string} name command name, used in usage errors
 */
export function renderCommandTemplate(template, rawInput, name = '') {
  const source = String(template ?? '');
  const input = String(rawInput ?? '').trim();
  const hasAll = /\$ARGUMENTS(?![A-Za-z0-9_])/u.test(source);
  const hasPositional = /\$[1-9](?![0-9])/u.test(source);
  if (!hasAll && !hasPositional) {
    const text = input === '' ? source : `${source}\n${input}`;
    return { ok: true, text, mode: input === '' ? 'plain' : 'append' };
  }
  if (input === '') {
    return {
      ok: false,
      error: `命令 /${name} 需要参数：请在命令后输入内容再执行，例如 /${name} 你的内容`,
    };
  }
  const slots = input.split(/\s+/u).filter((part) => part !== '');
  let missing = null;
  const expanded = source.replace(/\$(ARGUMENTS|[1-9])(?![A-Za-z0-9_])/gu, (whole, key) => {
    if (key === 'ARGUMENTS') return input;
    const index = Number(key) - 1;
    if (index >= slots.length) {
      if (missing === null) missing = key;
      return whole;
    }
    return slots[index];
  });
  if (missing !== null) {
    return {
      ok: false,
      error: `命令 /${name} 需要第 $${missing} 个参数，但只收到 ${slots.length} 个参数。请补全后重试，例如 /${name} 参数1 参数2`,
    };
  }
  return { ok: true, text: expanded, mode: 'placeholders' };
}

/* ────────────────────────────── snapshots ────────────────────────────── */

function preview(text, limit) {
  if (text.length <= limit) return { text, truncated: false };
  return { text: `${text.slice(0, limit)}\n…（内容过长，已截断显示）`, truncated: true };
}

/**
 * Complete panel state: both stores plus a read-only view of AGENTS.md.
 * A malformed managed block is reported as `agentsMd.markerError` instead of
 * failing the whole panel, so the user can inspect the file and fix it.
 */
export function snapshot(store) {
  const rules = readRules(store);
  const commands = readCommands(store);
  let agentsText = null;
  try { agentsText = readMaybe(store.agentsFile); } catch (error) { throw error; }
  let markerError = '';
  let range = null;
  if (agentsText !== null) {
    try { range = locateManagedBlock(agentsText); } catch (error) {
      markerError = error instanceof UserError ? error.message : errText(error);
    }
  }
  const fullUnmanaged = agentsText === null ? '' : (range === null
    ? agentsText
    : agentsText.slice(0, range.begin) + agentsText.slice(range.end));
  const content = agentsText === null ? preview('', LIMITS.agentsPreview) : preview(agentsText, LIMITS.agentsPreview);
  const unmanaged = preview(fullUnmanaged, LIMITS.agentsPreview);
  return {
    rules,
    commands,
    files: {
      dshHome: store.home,
      agentsFile: store.agentsFile,
      rulesFile: store.rulesFile,
      commandsFile: store.commandsFile,
      backupDir: store.backupDir,
    },
    agentsMd: {
      exists: agentsText !== null,
      managed: range !== null,
      markerError,
      size: agentsText === null ? 0 : Buffer.byteLength(agentsText, 'utf8'),
      content: content.text,
      contentTruncated: content.truncated,
      unmanagedText: unmanaged.text,
      unmanagedTruncated: unmanaged.truncated,
    },
    limits: LIMITS,
  };
}
