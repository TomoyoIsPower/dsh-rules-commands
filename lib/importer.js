/**
 * dsh-rules-commands — external rules & commands importer.
 *
 * Scans well-known hand-written rule and command files of other AI coding
 * tools inside a single scope:
 *   - the global scope scans the user's home directory (`userHome`);
 *   - a workspace scope scans only that workspace's root directory.
 *
 * External files are only READ. Everything imported is copied into this
 * plugin's own stores (rules.json / commands.json) for the matching scope, and
 * enabled rules are materialised through `core.addRulesBatch` into the usual
 * managed block of that scope's AGENTS.md. Source files are never edited,
 * moved or executed.
 *
 * DSH's native instruction loader already reads `AGENTS.md`, `CLAUDE.md`,
 * `AGENTS.local.md` and `CLAUDE.local.md` (global `~/.dsh/AGENTS.md` and
 * `~/.agents/AGENTS.md`). Those files are recorded as `native` and are NOT
 * copied again, so their text is never injected twice.
 *
 * Every source file is imported at most once per scope: `imports.json` keeps a
 * record keyed by `kind|tool|relative-path`. Later scans skip recorded sources,
 * including sources whose imported item the user later deleted (state
 * `removed`) — deleted imports are never resurrected automatically. Imported
 * items are plain plugin items from then on and are not updated when the
 * source file changes.
 *
 * Rules that only apply conditionally in their original tool (Cursor globs,
 * Copilot applyTo, Kiro inclusion, Roo mode rules, …) and commands that use
 * tool-specific shell/file injection syntax are imported DISABLED and marked
 * with a review reason. The user decides whether to enable them.
 *
 * No DSH runtime imports and no third-party dependencies: plain Node only.
 */
import {
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import * as core from './core.js';

const { LIMITS, UserError } = core;

export const IMPORTS_VERSION = 1;
export const MAX_SOURCE_BYTES = 1024 * 1024;
export const MAX_FILES_PER_TREE = 400;
export const MAX_SCAN_DEPTH = 8;
export const MAX_ISSUES = 80;

export const TOOL_LABELS = Object.freeze({
  dsh: 'DeepSeek Harness',
  claude: 'Claude Code',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  copilot: 'GitHub Copilot',
  cline: 'Cline',
  roo: 'Roo Code',
  continue: 'Continue',
  kiro: 'Kiro',
  gemini: 'Gemini CLI',
  codex: 'Codex CLI',
  opencode: 'OpenCode',
});

/* ────────────────────────────── source tables ────────────────────────────── */

/** Whole-file rules under the scope root (directories with these names are handled by trees). */
const PROJECT_RULE_FILES = [
  { tool: 'claude', path: '.claude/CLAUDE.md' },
  { tool: 'cursor', path: '.cursorrules' },
  { tool: 'windsurf', path: '.windsurfrules' },
  { tool: 'copilot', path: '.github/copilot-instructions.md' },
  { tool: 'cline', path: '.clinerules' },
  { tool: 'gemini', path: 'GEMINI.md' },
];

const GLOBAL_RULE_FILES = [
  { tool: 'claude', path: '.claude/CLAUDE.md' },
  { tool: 'gemini', path: '.gemini/GEMINI.md' },
  { tool: 'codex', path: '.codex/AGENTS.md' },
  { tool: 'opencode', path: '.config/opencode/AGENTS.md' },
];

/** Rule directories under the scope root. `exts` are lowercase filename suffixes. */
const PROJECT_RULE_TREES = [
  { tool: 'claude', dir: '.claude/rules', exts: ['.md'] },
  { tool: 'cursor', dir: '.cursor/rules', exts: ['.mdc', '.md'] },
  { tool: 'windsurf', dir: '.windsurf/rules', exts: ['.md'] },
  { tool: 'copilot', dir: '.github/instructions', exts: ['.instructions.md'] },
  { tool: 'cline', dir: '.clinerules', exts: ['.md'], excludeTop: ['workflows'] },
  { tool: 'roo', dir: '.roo/rules', exts: ['.md'] },
  { tool: 'continue', dir: '.continue/rules', exts: ['.md'] },
  { tool: 'kiro', dir: '.kiro/steering', exts: ['.md'] },
];

const GLOBAL_RULE_TREES = [
  { tool: 'claude', dir: '.claude/rules', exts: ['.md'] },
];

const PROJECT_COMMAND_TREES = [
  { tool: 'claude', dir: '.claude/commands', exts: ['.md'], format: 'markdown' },
  { tool: 'cursor', dir: '.cursor/commands', exts: ['.md'], format: 'markdown' },
  { tool: 'windsurf', dir: '.windsurf/workflows', exts: ['.md'], format: 'markdown' },
  { tool: 'copilot', dir: '.github/prompts', exts: ['.prompt.md'], format: 'markdown' },
  { tool: 'cline', dir: '.clinerules/workflows', exts: ['.md'], format: 'markdown' },
  { tool: 'roo', dir: '.roo/commands', exts: ['.md'], format: 'markdown' },
  { tool: 'gemini', dir: '.gemini/commands', exts: ['.toml'], format: 'toml' },
  { tool: 'opencode', dir: '.opencode/command', exts: ['.md'], format: 'markdown' },
];

const GLOBAL_COMMAND_TREES = [
  { tool: 'claude', dir: '.claude/commands', exts: ['.md'], format: 'markdown' },
  { tool: 'codex', dir: '.codex/prompts', exts: ['.md'], format: 'markdown', depth: 0 },
  { tool: 'gemini', dir: '.gemini/commands', exts: ['.toml'], format: 'toml' },
  { tool: 'opencode', dir: '.config/opencode/command', exts: ['.md'], format: 'markdown' },
];

/** Files loaded natively by DSH's project instruction chain (registry order: base, then local overlay). */
const PROJECT_NATIVE_RULES = ['AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md'];

/** Roo Code mode-specific rule folders `.roo/rules-<mode>/` (conditional on the active mode). */
const ROO_MODE_RULES = { tool: 'roo', parent: '.roo', prefix: 'rules-', exts: ['.md'] };

/* ────────────────────────────── small utilities ────────────────────────────── */

class SkipError extends Error {}

function errText(error) {
  return error instanceof Error ? error.message : String(error);
}

function toPosix(path) {
  return String(path).split(sep).join('/');
}

/** `~/relative` when `absolute` is inside `homeRoot`, otherwise the absolute path in POSIX form. */
function displayHomePath(homeRoot, absolute) {
  const rel = relative(homeRoot, absolute);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`)) return toPosix(absolute);
  return `~/${toPosix(rel)}`;
}

function cleanInline(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

function clip(value, limit) {
  const text = String(value ?? '');
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
}

function statOf(path) {
  try { return statSync(path); } catch { return null; }
}

function isRegularFile(path) {
  const stat = statOf(path);
  return stat !== null && stat.isFile();
}

function isDirectory(path) {
  const stat = statOf(path);
  return stat !== null && stat.isDirectory();
}

/* ────────────────────────────── frontmatter & TOML ────────────────────────────── */

/**
 * Split a leading YAML frontmatter block from Markdown. Only simple `key: value`
 * scalars, quoted strings and literal/folded blocks are needed for the rule and
 * command metadata this importer reads. Keys are returned lowercased. A file
 * without a complete `---` … `---` opener is treated as plain Markdown.
 */
export function splitFrontmatter(text) {
  const source = String(text ?? '').replace(/^\uFEFF/u, '');
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(source);
  if (match === null) return { data: {}, body: source };
  const data = {};
  const lines = match[1].split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(?:#|$)/u.test(line)) continue;
    const pair = /^([A-Za-z0-9_.-]+)[ \t]*:[ \t]*(.*)$/u.exec(line);
    if (pair === null) continue;
    const key = pair[1].toLowerCase();
    let value = pair[2].trim();
    if (/^[|>][+-]?$/u.test(value)) {
      const folded = value.startsWith('>');
      const collected = [];
      let next = index + 1;
      for (; next < lines.length; next += 1) {
        if (/^[ \t]+/u.test(lines[next]) || lines[next].trim() === '') {
          collected.push(lines[next].replace(/^[ \t]{1,4}/u, ''));
        } else break;
      }
      index = next - 1;
      value = collected.join(folded ? ' ' : '\n').trim();
      data[key] = value;
      continue;
    }
    if (value === '') {
      // YAML list form, e.g. `paths:` followed by indented `- src/**` entries.
      const collected = [];
      let next = index + 1;
      for (; next < lines.length; next += 1) {
        if (/^[ \t]+\S/u.test(lines[next])) collected.push(lines[next].trim());
        else break;
      }
      if (collected.length > 0) {
        index = next - 1;
        data[key] = collected.map((entry) => entry.replace(/^-[ \t]+/u, '')).join(', ');
        continue;
      }
    }
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1)
        .replace(/\\n/gu, '\n')
        .replace(/\\t/gu, '\t')
        .replace(/\\"/gu, '"')
        .replace(/\\\\/gu, '\\');
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1).replace(/''/gu, "'");
    }
    data[key] = value;
  }
  return { data, body: source.slice(match[0].length) };
}

/**
 * Focused TOML reader for Gemini CLI custom commands (`.toml`):
 * returns the top-level string values of `prompt` and `description`.
 * Supports basic/literal strings and their multi-line forms. Other top-level
 * keys are tolerated and skipped.
 */
export function parseGeminiToml(text) {
  const input = String(text ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
  const length = input.length;
  let at = 0;
  const values = {};
  const isBlank = (ch) => ch === ' ' || ch === '\t';
  const skipToLineEnd = () => { while (at < length && input[at] !== '\n') at += 1; };
  const skipBlanks = () => { while (at < length && isBlank(input[at])) at += 1; };

  const readBasic = (multiline) => {
    const quote = multiline ? '"""' : '"';
    at += quote.length;
    if (multiline && input[at] === '\n') at += 1;
    let out = '';
    while (at < length) {
      if (multiline ? input.startsWith('"""', at) : input[at] === '"') {
        at += quote.length;
        return out;
      }
      const ch = input[at];
      if (ch === '\\') {
        at += 1;
        const esc = input[at];
        at += 1;
        if (esc === 'n') out += '\n';
        else if (esc === 't') out += '\t';
        else if (esc === 'r') out += '\r';
        else if (esc === 'b') out += '\b';
        else if (esc === 'f') out += '\f';
        else if (esc === '"') out += '"';
        else if (esc === '\\') out += '\\';
        else if (esc === 'u' || esc === 'U') {
          const size = esc === 'u' ? 4 : 8;
          const hex = input.slice(at, at + size);
          if (!new RegExp(`^[0-9a-fA-F]{${size}}$`, 'u').test(hex)) throw new Error('TOML 中的 Unicode 转义无效。');
          out += String.fromCodePoint(parseInt(hex, 16));
          at += size;
        } else if (multiline && (esc === '\n' || esc === ' ' || esc === '\t')) {
          // Line-ending backslash: trim the newline and following whitespace.
          while (at < length && isBlank(input[at])) at += 1;
          if (input[at] !== '\n') throw new Error('TOML 多行字符串中的续行转义无效。');
          at += 1;
          while (at < length && (isBlank(input[at]) || input[at] === '\n')) at += 1;
        } else throw new Error(`TOML 中不支持的转义：\\${esc}`);
      } else {
        if (!multiline && ch === '\n') throw new Error('TOML 字符串未闭合。');
        out += ch;
        at += 1;
      }
    }
    throw new Error('TOML 字符串未闭合。');
  };

  const readLiteral = (multiline) => {
    const quote = multiline ? "'''" : "'";
    at += quote.length;
    if (multiline && input[at] === '\n') at += 1;
    const end = input.indexOf(quote, at);
    if (end === -1) throw new Error('TOML 字符串未闭合。');
    const out = input.slice(at, end);
    at = end + quote.length;
    return out;
  };

  while (at < length) {
    skipBlanks();
    if (at >= length) break;
    if (input[at] === '\n' || input[at] === '#') {
      skipToLineEnd();
      if (input[at] === '\n') at += 1;
      continue;
    }
    if (input[at] === '[') { // Table header: not used by Gemini commands; skip it.
      skipToLineEnd();
      continue;
    }
    const keyMatch = /^[A-Za-z0-9_-]+/u.exec(input.slice(at));
    if (keyMatch === null) {
      skipToLineEnd();
      continue;
    }
    const key = keyMatch[0];
    at += key.length;
    skipBlanks();
    if (input[at] !== '=') {
      skipToLineEnd();
      continue;
    }
    at += 1;
    skipBlanks();
    let value;
    if (input.startsWith('"""', at)) value = readBasic(true);
    else if (input.startsWith("'''", at)) value = readLiteral(true);
    else if (input[at] === '"') value = readBasic(false);
    else if (input[at] === "'") value = readLiteral(false);
    else {
      // Non-string value (boolean / number / array): not needed by the importer.
      if (input[at] === '[') {
        let depth = 0;
        while (at < length) {
          const ch = input[at];
          at += 1;
          if (ch === '[') depth += 1;
          else if (ch === ']') {
            depth -= 1;
            if (depth === 0) break;
          }
        }
      } else {
        skipToLineEnd();
      }
      value = undefined;
    }
    skipBlanks();
    if (input[at] === '#') skipToLineEnd();
    if (input[at] === '\n') at += 1;
    if ((key === 'prompt' || key === 'description') && typeof value === 'string') values[key] = value;
  }
  return {
    prompt: typeof values.prompt === 'string' ? values.prompt : '',
    description: typeof values.description === 'string' ? values.description : '',
  };
}

/* ────────────────────────────── rule & command parsing ────────────────────────────── */

const META_LABELS = {
  alwaysapply: 'alwaysApply',
  always_apply: 'alwaysApply',
  globs: 'globs',
  paths: 'paths',
  applyto: 'applyTo',
  trigger: 'trigger',
  inclusion: 'inclusion',
  description: 'description',
  type: 'type',
};

function metaText(data, keys) {
  const parts = [];
  for (const key of keys) {
    const raw = data[key];
    if (typeof raw !== 'string') continue;
    const value = cleanInline(raw);
    if (value === '') continue;
    parts.push(`${META_LABELS[key] || key}=${clip(value, 90)}`);
  }
  return clip(parts.join('; '), 300);
}

/**
 * Decide whether a rule is unconditionally active in its original tool.
 * Anything path/mode/model dependent is returned as `always: false` so the
 * importer keeps it disabled for manual review instead of silently widening
 * its scope to the whole workspace.
 */
function classifyRule(desc, data) {
  const tool = desc.tool;
  const has = (key) => Object.prototype.hasOwnProperty.call(data, key);
  const get = (key) => (typeof data[key] === 'string' ? data[key].trim() : '');
  const truthy = (key) => /^(?:true|yes|1)$/iu.test(get(key));
  const alwaysKey = has('alwaysapply') ? 'alwaysapply' : (has('always_apply') ? 'always_apply' : '');
  if (desc.conditionalHint === true) {
    const meta = metaText(data, ['globs', 'paths', 'applyto', 'trigger', 'inclusion', 'description']);
    return { always: false, meta: meta || (desc.modeName ? `mode=${desc.modeName}` : '') };
  }
  switch (tool) {
    case 'cursor':
    case 'continue': {
      if (alwaysKey !== '') {
        return truthy(alwaysKey)
          ? { always: true, meta: '' }
          : { always: false, meta: metaText(data, ['alwaysapply', 'globs', 'paths', 'description']) || 'alwaysApply=false' };
      }
      if (get('globs') || get('paths') || get('applyto')) {
        return { always: false, meta: metaText(data, ['globs', 'paths', 'applyto', 'description']) };
      }
      if (get('description')) return { always: false, meta: metaText(data, ['description']) };
      return { always: true, meta: '' };
    }
    case 'windsurf': {
      const trigger = get('trigger').toLowerCase();
      if (trigger !== '' && !['always_on', 'always', 'true'].includes(trigger)) {
        return { always: false, meta: metaText(data, ['trigger', 'globs', 'description']) };
      }
      return { always: true, meta: '' };
    }
    case 'copilot': {
      const applyTo = get('applyto');
      if (applyTo !== '' && !['**', '*', '**/*'].includes(applyTo)) {
        return { always: false, meta: metaText(data, ['applyto', 'description']) };
      }
      return { always: true, meta: '' };
    }
    case 'claude':
    case 'cline': {
      if (get('paths') || get('globs')) return { always: false, meta: metaText(data, ['paths', 'globs', 'description']) };
      return { always: true, meta: '' };
    }
    case 'roo': {
      return { always: true, meta: '' };
    }
    case 'kiro': {
      const inclusion = get('inclusion').toLowerCase();
      if (inclusion !== '' && inclusion !== 'always') {
        return { always: false, meta: metaText(data, ['inclusion', 'description']) };
      }
      return { always: true, meta: '' };
    }
    default: {
      for (const key of ['globs', 'paths', 'applyto', 'trigger', 'inclusion']) {
        if (get(key)) return { always: false, meta: metaText(data, [key, 'description']) };
      }
      if (alwaysKey !== '') {
        return truthy(alwaysKey)
          ? { always: true, meta: '' }
          : { always: false, meta: metaText(data, ['alwaysapply', 'globs', 'paths', 'description']) };
      }
      return { always: true, meta: '' };
    }
  }
}

/** Split a leading top-level Markdown H1 from the rest of the rule text. */
function splitLeadingHeading(text) {
  const lines = String(text).replace(/\r\n?/gu, '\n').split('\n');
  let index = 0;
  while (index < lines.length && lines[index].trim() === '') index += 1;
  if (index >= lines.length) return { heading: '', body: '' };
  const match = /^[ \t]*#[ \t]+(.+?)[ \t]*#*[ \t]*$/u.exec(lines[index]);
  if (match !== null && cleanInline(match[1]) !== '') {
    return { heading: cleanInline(match[1]), body: lines.slice(index + 1).join('\n') };
  }
  return { heading: '', body: lines.slice(index).join('\n') };
}

function ruleFallbackTitle(desc, rel) {
  const name = rel.split('/').pop() || 'rule';
  if (desc.keepExt === true) return name;
  return name.replace(/\.instructions\.md$/iu, '').replace(/\.(?:mdc|md)$/iu, '') || name;
}

function parseRule(desc, rawText, rel, displayPath) {
  const { data, body: content } = splitFrontmatter(rawText);
  const { heading, body } = splitLeadingHeading(content);
  let title = heading || cleanInline(data.description || '') || ruleFallbackTitle(desc, rel);
  title = clip(cleanInline(title), LIMITS.ruleTitle);
  if (title === '') title = ruleFallbackTitle(desc, rel);
  const bodyText = body.trim();
  if (bodyText === '') throw new SkipError('文件中没有可导入的规则正文，已跳过。');
  if ([...bodyText].length > LIMITS.ruleBody) {
    throw new SkipError(`规则正文超过 ${LIMITS.ruleBody} 个字符的上限，已跳过。`);
  }
  if ([title, bodyText].some((value) => value.includes(core.BEGIN_MARKER) || value.includes(core.END_MARKER))) {
    throw new SkipError('内容包含本面板的托管区块标记，已跳过。');
  }
  const { always, meta } = classifyRule(desc, data);
  return {
    key: `rule|${desc.tool}|${rel}`,
    kind: 'rule',
    tool: desc.tool,
    label: TOOL_LABELS[desc.tool] || desc.tool,
    path: displayPath,
    title,
    body: bodyText,
    enabled: always,
    reviewReason: always ? '' : 'conditional',
    meta,
  };
}

/** Normalise a source command name into the plugin's command-name grammar. */
export function normalizeImportedName(raw) {
  let name = String(raw ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^[-_]+|[-_]+$/gu, '');
  if (name === '') name = 'command';
  if (!/^[a-z]/u.test(name)) name = `cmd-${name}`;
  if (name.length > LIMITS.commandName) {
    name = name.slice(0, LIMITS.commandName).replace(/[-_]+$/gu, '') || 'command';
  }
  return name;
}

/** Pick a free command name: `base`, then `base-2`, `base-3`, … within the length limit. */
export function uniqueImportedName(base, used) {
  const isUsed = (value) => (used instanceof Set ? used.has(value) : used.includes(value));
  if (!isUsed(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const tail = `-${suffix}`;
    const stem = base.slice(0, Math.max(1, LIMITS.commandName - tail.length)).replace(/[-_]+$/gu, '') || 'cmd';
    const candidate = `${stem}${tail}`;
    if (!isUsed(candidate)) return candidate;
  }
}

function rawCommandName(rel, exts) {
  const parts = rel.split('/');
  let last = parts.pop() || '';
  const lower = last.toLowerCase();
  const sorted = [...exts].sort((left, right) => right.length - left.length);
  const ext = sorted.find((suffix) => lower.endsWith(suffix)) || '';
  if (ext !== '') last = last.slice(0, last.length - ext.length);
  return [...parts, last].filter((part) => part !== '').join('/');
}

/** Tool-specific execution syntax that this plain-text plugin cannot honour. */
function commandSyntaxReview(tool, format, template) {
  if (format === 'toml') {
    return /!\{|@\{/u.test(template) ? 'syntax' : '';
  }
  if (/!`[^`\r\n]+`/u.test(template) || /(^|\n)[ \t]*!(?!\[)\S/u.test(template)) return 'syntax';
  if (tool === 'windsurf' && /^[ \t]*\/\/[ \t]*turbo\b/imu.test(template)) return 'syntax';
  return '';
}

function parseCommand(desc, rawText, rel, displayPath, nameRel) {
  let data = {};
  let template = '';
  if (desc.format === 'toml') {
    const parsed = parseGeminiToml(rawText);
    data = { description: parsed.description };
    template = parsed.prompt.replace(/\{\{\s*args\s*\}\}/gu, '$ARGUMENTS');
  } else {
    const parsed = splitFrontmatter(rawText);
    data = parsed.data;
    template = parsed.body.replace(/\r\n?/gu, '\n');
  }
  template = template.trim();
  if (template === '') throw new SkipError('命令文件没有提示词正文，已跳过。');
  if ([...template].length > LIMITS.commandTemplate) {
    throw new SkipError(`命令模板超过 ${LIMITS.commandTemplate} 个字符的上限，已跳过。`);
  }
  const reviewReason = commandSyntaxReview(desc.tool, desc.format, template);
  const originalName = rawCommandName(nameRel || rel, desc.exts);
  const description = clip(cleanInline(data.description || ''), LIMITS.commandDescription);
  return {
    key: `command|${desc.tool}|${rel}`,
    kind: 'command',
    tool: desc.tool,
    label: TOOL_LABELS[desc.tool] || desc.tool,
    path: displayPath,
    originalName,
    baseName: normalizeImportedName(originalName),
    template,
    description,
    enabled: reviewReason === '',
    reviewReason,
    meta: '',
  };
}

/* ────────────────────────────── scanning ────────────────────────────── */

/**
 * Scan one scope WITHOUT touching any store.
 *
 * @param {object} options
 * @param {string} options.userHome        user's home directory (required for the global scope)
 * @param {string} [options.workspacePath]  workspace root; when present the scan is for that workspace only
 * @param {string} [options.dshHome]        DSH home (global scope: native $DSH_HOME/AGENTS.md)
 * @param {string} [options.agentsHome]     shared agents home (global scope: native <agentsHome>/AGENTS.md)
 * @returns {{ candidates: object[], native: { kind: string, tool: string, label: string, path: string }[], issues: object[] }}
 */
export function scanExternalSources(options = {}) {
  const isWorkspace = typeof options.workspacePath === 'string' && options.workspacePath.trim() !== '';
  const workspacePath = isWorkspace ? resolve(options.workspacePath) : '';
  const userHome = typeof options.userHome === 'string' && options.userHome.trim() !== '' ? resolve(options.userHome) : '';
  if (!isWorkspace && userHome === '') throw new TypeError('scanExternalSources: userHome is required for the global scope');
  const root = isWorkspace ? workspacePath : userHome;
  const candidates = [];
  const native = [];
  const issues = [];

  const addIssue = (kind, path, message) => {
    if (issues.length < MAX_ISSUES) issues.push({ kind, path, message });
  };
  const display = (absolute) => (isWorkspace ? toPosix(relative(root, absolute)) : displayHomePath(root, absolute));

  const pushNative = (absolute) => {
    if (!isRegularFile(absolute)) return;
    const path = isWorkspace ? toPosix(relative(root, absolute)) : displayHomePath(root, absolute);
    if (native.some((item) => item.path === path)) return;
    native.push({ kind: 'rule', tool: 'dsh', label: TOOL_LABELS.dsh, path });
  };

  if (isWorkspace) {
    for (const rel of PROJECT_NATIVE_RULES) pushNative(join(root, ...rel.split('/')));
  } else {
    const dshHome = typeof options.dshHome === 'string' && options.dshHome.trim() !== '' ? resolve(options.dshHome) : '';
    const agentsHome = typeof options.agentsHome === 'string' && options.agentsHome.trim() !== '' ? resolve(options.agentsHome) : '';
    if (dshHome !== '') pushNative(join(dshHome, 'AGENTS.md'));
    if (agentsHome !== '') pushNative(join(agentsHome, 'AGENTS.md'));
  }

  if (!isDirectory(root)) {
    addIssue('scan', isWorkspace ? root : '~', `扫描目录不存在或不可访问：${root}`);
    return { candidates, native, issues };
  }

  const inspectFile = (desc, absolute, rel, nameRel) => {
    const shown = display(absolute);
    let stat;
    let buffer;
    try {
      stat = statSync(absolute);
      if (!stat.isFile()) return;
      if (stat.size > MAX_SOURCE_BYTES) {
        addIssue(desc.kind, shown, `文件超过 ${Math.round(MAX_SOURCE_BYTES / 1024)} KB，已跳过导入。`);
        return;
      }
      buffer = readFileSync(absolute);
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') return;
      addIssue(desc.kind, shown, `读取失败：${errText(error)}`);
      return;
    }
    if (buffer.includes(0)) {
      addIssue(desc.kind, shown, '文件看起来不是文本内容，已跳过导入。');
      return;
    }
    const text = buffer.toString('utf8').replace(/^\uFEFF/u, '');
    try {
      const parsed = desc.kind === 'rule'
        ? parseRule(desc, text, rel, shown)
        : parseCommand(desc, text, rel, shown, nameRel);
      candidates.push(parsed);
    } catch (error) {
      addIssue(desc.kind, shown, error instanceof SkipError ? error.message : `解析失败：${errText(error)}`);
    }
  };

  /* Whole-file rules. */
  const ruleFiles = isWorkspace ? PROJECT_RULE_FILES : GLOBAL_RULE_FILES;
  for (const item of ruleFiles) {
    const absolute = join(root, ...item.path.split('/'));
    const desc = { ...item, kind: 'rule', keepExt: true };
    if (!isRegularFile(absolute)) continue;
    inspectFile(desc, absolute, item.path);
  }

  /* Tree sources: directories walked recursively in lexical order. */
  const walkTree = (desc, relDir, modeName = '') => {
    const startAbsolute = join(root, ...relDir.split('/'));
    const startStat = statOf(startAbsolute);
    if (startStat === null || !startStat.isDirectory()) return;
    const maxDepth = typeof desc.depth === 'number' ? desc.depth : MAX_SCAN_DEPTH;
    const exts = desc.exts.map((ext) => ext.toLowerCase());
    const descWithHints = {
      ...desc,
      kind: desc.kind || 'rule',
      conditionalHint: modeName !== '' ? true : undefined,
      modeName,
    };
    let files = 0;
    let limitReported = false;
    const visit = (absoluteDir, depth) => {
      let entries;
      try {
        entries = readdirSync(absoluteDir, { withFileTypes: true });
      } catch (error) {
        addIssue(descWithHints.kind, display(absoluteDir), `无法读取目录：${errText(error)}`);
        return;
      }
      entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (entry.name === '.git' || entry.name === 'node_modules') continue;
          if (depth === 0 && Array.isArray(desc.excludeTop) && desc.excludeTop.includes(entry.name)) continue;
          if (depth < maxDepth) visit(join(absoluteDir, entry.name), depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        const lower = entry.name.toLowerCase();
        if (!exts.some((ext) => lower.endsWith(ext))) continue;
        if (files >= MAX_FILES_PER_TREE) {
          if (!limitReported) {
            limitReported = true;
            addIssue(descWithHints.kind, display(startAbsolute), `目录内文件数量超过扫描上限（${MAX_FILES_PER_TREE}），其余文件未扫描。`);
          }
          return;
        }
        files += 1;
        const absolute = join(absoluteDir, entry.name);
        const rel = toPosix(relative(root, absolute));
        // Command names come from the path INSIDE the tool's command directory
        // (e.g. `.claude/commands/frontend/component.md` → `frontend/component`).
        inspectFile(descWithHints, absolute, rel, toPosix(relative(startAbsolute, absolute)));
      }
    };
    visit(startAbsolute, 0);
  };

  const ruleTrees = isWorkspace ? PROJECT_RULE_TREES : GLOBAL_RULE_TREES;
  for (const item of ruleTrees) walkTree({ ...item, kind: 'rule' }, item.dir);

  if (isWorkspace) {
    // Roo Code mode-specific rules: .roo/rules-<mode>/**
    const parentAbsolute = join(root, ...ROO_MODE_RULES.parent.split('/'));
    const parentStat = statOf(parentAbsolute);
    if (parentStat !== null && parentStat.isDirectory()) {
      let entries = [];
      try { entries = readdirSync(parentAbsolute, { withFileTypes: true }); } catch (error) {
        addIssue('rule', display(parentAbsolute), `无法读取目录：${errText(error)}`);
      }
      entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
      for (const entry of entries) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        if (!entry.name.startsWith(ROO_MODE_RULES.prefix)) continue;
        walkTree({ ...ROO_MODE_RULES, kind: 'rule' }, `${ROO_MODE_RULES.parent}/${entry.name}`, entry.name.slice(ROO_MODE_RULES.prefix.length));
      }
    }
  }

  const commandTrees = isWorkspace ? PROJECT_COMMAND_TREES : GLOBAL_COMMAND_TREES;
  for (const item of commandTrees) walkTree({ ...item, kind: 'command' }, item.dir);

  return { candidates, native, issues };
}

/* ────────────────────────────── import records ────────────────────────────── */

export function importsFile(store) {
  return join(store.dataDir, 'imports.json');
}

function errTextSafe(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Read the import ledger of one scope. Missing file → empty list; malformed → UserError. */
export function readImportRecords(store) {
  const file = importsFile(store);
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return [];
    throw new UserError(`导入记录文件读取失败（${file}）：${errTextSafe(error)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/u, ''));
  } catch {
    throw new UserError(`导入记录文件已损坏，无法解析。请修复或删除该文件后重试：${file}`);
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? parsed.records : undefined;
  if (!Array.isArray(list)) throw new UserError('导入记录文件格式无法识别（缺少 records 数组）。');
  const text = (value, limit) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');
  const seen = new Set();
  const records = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const key = text(item.key, 900);
    if (key === '' || seen.has(key)) continue;
    if (item.kind !== 'rule' && item.kind !== 'command') continue;
    const status = item.status === 'native' ? 'native' : 'imported';
    const targetId = text(item.targetId, 100);
    if (status === 'imported' && (targetId === '' || item.kind !== 'command' && item.kind !== 'rule')) continue;
    seen.add(key);
    const label = text(item.label, 60);
    const tool = text(item.tool, 40);
    records.push({
      key,
      kind: item.kind,
      tool,
      label: label || TOOL_LABELS[tool] || tool || 'DSH',
      path: text(item.path, 500),
      status,
      importedAt: text(item.importedAt, 40),
      ...(status === 'native' ? {} : { targetId }),
      ...(text(item.originalName, 160) ? { originalName: text(item.originalName, 160) } : {}),
      ...(text(item.reviewReason, 40) ? { reviewReason: text(item.reviewReason, 40) } : {}),
      ...(text(item.meta, 300) ? { meta: text(item.meta, 300) } : {}),
    });
  }
  return records;
}

export function writeImportRecords(store, records) {
  const text = `${JSON.stringify({ version: IMPORTS_VERSION, records }, null, 2)}\n`;
  core.writeAtomic(importsFile(store), text);
  return records;
}

/**
 * Add UI-facing state and a current target label to ledger records.
 * States: native | enabled | disabled (with reviewReason) | removed.
 */
export function describeImportRecords(records, rules, commands) {
  const ruleList = Array.isArray(rules) ? rules : [];
  const commandList = Array.isArray(commands) ? commands : [];
  return records.map((record) => {
    const base = {
      key: record.key,
      kind: record.kind,
      tool: record.tool,
      toolLabel: record.label || TOOL_LABELS[record.tool] || record.tool || 'DSH',
      path: record.path || '',
      importedAt: record.importedAt || '',
      ...(record.originalName ? { originalName: record.originalName } : {}),
      ...(record.meta ? { meta: record.meta } : {}),
    };
    if (record.status === 'native') return { ...base, state: 'native', targetLabel: '', reviewReason: '' };
    const list = record.kind === 'rule' ? ruleList : commandList;
    const target = list.find((item) => item && item.id === record.targetId);
    if (target === undefined) return { ...base, state: 'removed', targetLabel: '', reviewReason: '' };
    const reviewReason = (target.source && target.source.reviewReason) || record.reviewReason || '';
    return {
      ...base,
      state: target.enabled ? 'enabled' : 'disabled',
      targetLabel: record.kind === 'rule' ? target.title : `/${target.name}`,
      reviewReason,
    };
  });
}

/** Disable an imported command that failed to register and remember why (e.g. `registration`). */
export function markImportedCommandForReview(store, id, reviewReason) {
  const commands = core.readCommands(store);
  const index = commands.findIndex((item) => item.id === id);
  if (index === -1) return null;
  const current = commands[index];
  if (!current.enabled && current.source && current.source.reviewReason === reviewReason) return current;
  const updated = {
    ...current,
    enabled: false,
    updatedAt: new Date().toISOString(),
    source: { ...(current.source || {}), reviewReason },
  };
  const next = commands.slice();
  next[index] = updated;
  core.writeCommands(store, next);
  return updated;
}

/* ────────────────────────────── import one scope ────────────────────────────── */

/**
 * Scan one scope (global when `options.workspacePath` is absent, otherwise the
 * given workspace) and import newly discovered sources into `store`.
 *
 * @param {object} store                 scope store from core.createStore/createWorkspaceStore
 * @param {object} options
 * @param {string} options.userHome
 * @param {string} [options.workspacePath]
 * @param {string} [options.dshHome]
 * @param {string} [options.agentsHome]
 * @param {Iterable<string>} [options.reservedCommandNames] names already taken by DSH/other plugins (global scope)
 * @param {string} [options.now] ISO timestamp override (tests)
 * @returns {{ changed: boolean, records: object[], summary: object }}
 */
export function importExternalSources(store, options = {}) {
  const now = typeof options.now === 'string' && options.now !== '' ? options.now : new Date().toISOString();
  const isWorkspace = typeof options.workspacePath === 'string' && options.workspacePath.trim() !== '';
  const scope = isWorkspace ? 'workspace' : 'global';
  const scan = scanExternalSources({
    userHome: options.userHome,
    ...(isWorkspace ? { workspacePath: options.workspacePath } : {}),
    ...(typeof options.dshHome === 'string' && options.dshHome.trim() !== '' ? { dshHome: options.dshHome } : {}),
    ...(typeof options.agentsHome === 'string' && options.agentsHome.trim() !== '' ? { agentsHome: options.agentsHome } : {}),
  });

  const records = readImportRecords(store).map((record) => ({ ...record }));
  const known = new Set(records.map((record) => record.key));
  const issues = scan.issues.map((issue) => ({ ...issue }));
  const addIssue = (kind, path, message) => {
    if (issues.length < MAX_ISSUES) issues.push({ kind, path, message });
  };
  let changed = false;

  for (const item of scan.native) {
    const key = `rule|dsh|${item.path}`;
    if (known.has(key)) continue;
    known.add(key);
    changed = true;
    records.push({
      key,
      kind: 'rule',
      tool: 'dsh',
      label: item.label,
      path: item.path,
      status: 'native',
      importedAt: now,
    });
  }

  const rules = core.readRules(store);
  const commands = core.readCommands(store);
  const usedNames = new Set(commands.map((command) => command.name));
  if (options.reservedCommandNames) {
    for (const name of options.reservedCommandNames) {
      if (typeof name === 'string' && name !== '') usedNames.add(name);
    }
  }

  const ruleDrafts = [];
  const commandDrafts = [];
  const makeSource = (candidate) => ({
    tool: candidate.tool,
    label: candidate.label,
    path: candidate.path,
    importedAt: now,
    ...(candidate.originalName ? { originalName: candidate.originalName } : {}),
    ...(candidate.meta ? { meta: candidate.meta } : {}),
    ...(candidate.reviewReason ? { reviewReason: candidate.reviewReason } : {}),
  });

  let skipped = 0;
  for (const candidate of scan.candidates) {
    if (known.has(candidate.key)) {
      skipped += 1;
      continue;
    }
    if (candidate.kind === 'rule') {
      if (rules.length + ruleDrafts.length >= LIMITS.rules) {
        addIssue('rule', candidate.path, `规则数量已达上限（${LIMITS.rules} 条），未导入。`);
        continue;
      }
      ruleDrafts.push({
        candidate,
        draft: {
          title: candidate.title,
          body: candidate.body,
          enabled: candidate.enabled,
          source: makeSource(candidate),
        },
      });
    } else {
      if (commands.length + commandDrafts.length >= LIMITS.commands) {
        addIssue('command', candidate.path, `命令数量已达上限（${LIMITS.commands} 条），未导入。`);
        continue;
      }
      const name = uniqueImportedName(candidate.baseName, usedNames);
      usedNames.add(name);
      commandDrafts.push({ candidate, name });
    }
  }

  let importedRules = 0;
  let importedCommands = 0;
  let review = 0;

  const recordRule = (candidate, rule) => {
    known.add(candidate.key);
    importedRules += 1;
    if (!rule.enabled) review += 1;
    changed = true;
    records.push({
      key: candidate.key,
      kind: 'rule',
      tool: candidate.tool,
      label: candidate.label,
      path: candidate.path,
      targetId: rule.id,
      status: 'imported',
      importedAt: now,
      ...(candidate.reviewReason ? { reviewReason: candidate.reviewReason } : {}),
      ...(candidate.meta ? { meta: candidate.meta } : {}),
    });
  };

  if (ruleDrafts.length > 0) {
    try {
      const outcome = core.addRulesBatch(store, ruleDrafts.map((item) => item.draft));
      outcome.rules.forEach((rule, index) => recordRule(ruleDrafts[index].candidate, rule));
    } catch {
      // All-or-nothing validation failed unexpectedly: retry individually so one
      // bad draft cannot block the rest.
      for (const item of ruleDrafts) {
        try {
          const outcome = core.addRulesBatch(store, [item.draft]);
          recordRule(item.candidate, outcome.rules[0]);
        } catch (error) {
          addIssue('rule', item.candidate.path, `导入失败：${errTextSafe(error)}`);
        }
      }
    }
  }

  for (const { candidate, name } of commandDrafts) {
    try {
      const outcome = core.saveCommand(store, {
        name,
        description: candidate.description,
        template: candidate.template,
        enabled: candidate.enabled,
        source: makeSource(candidate),
      });
      known.add(candidate.key);
      importedCommands += 1;
      if (!outcome.command.enabled) review += 1;
      changed = true;
      records.push({
        key: candidate.key,
        kind: 'command',
        tool: candidate.tool,
        label: candidate.label,
        path: candidate.path,
        originalName: candidate.originalName,
        targetId: outcome.command.id,
        status: 'imported',
        importedAt: now,
        ...(candidate.reviewReason ? { reviewReason: candidate.reviewReason } : {}),
      });
    } catch (error) {
      addIssue('command', candidate.path, `导入失败：${errTextSafe(error)}`);
    }
  }

  if (changed) writeImportRecords(store, records);

  return {
    changed,
    records,
    summary: {
      at: now,
      scope,
      scanned: scan.candidates.length,
      skipped,
      importedRules,
      importedCommands,
      review,
      native: scan.native.length,
      issues,
    },
  };
}
