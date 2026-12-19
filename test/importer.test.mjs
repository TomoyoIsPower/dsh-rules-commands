import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as core from '../lib/core.js';
import * as importer from '../lib/importer.js';

function freshRoot(t, name) {
  const root = mkdtempSync(join(tmpdir(), `dsh-rules-import-${name}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function put(root, rel, text) {
  const file = join(root, ...rel.split('/'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, 'utf8');
  return file;
}

function putBytes(root, rel, bytes) {
  const file = join(root, ...rel.split('/'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return file;
}

/** Workspace-scope fixture: isolated user home, workspace root and plugin stores. */
function workspaceFixture(t, name = 'ws') {
  const root = freshRoot(t, name);
  const userHome = join(root, 'home');
  mkdirSync(userHome, { recursive: true });
  const workspace = join(root, 'project');
  mkdirSync(workspace, { recursive: true });
  const dshHome = join(root, 'dsh-home');
  const base = core.createStore(dshHome);
  const store = core.createWorkspaceStore(base, { id: 'ws-1', path: workspace });
  return { root, userHome, workspace, dshHome, base, store };
}

const commandNamed = (list, name) => list.find((item) => item.name === name);
const ruleTitled = (list, title) => list.find((item) => item.title === title);

test('frontmatter and Gemini TOML parsers handle the shapes used by rule and command files', () => {
  const fm = importer.splitFrontmatter([
    '---',
    'description: "Code review"',
    'globs: src/**/*.ts',
    'alwaysApply: false',
    '---',
    '# Heading',
    'Body text',
  ].join('\n'));
  assert.deepEqual(fm.data, { description: 'Code review', globs: 'src/**/*.ts', alwaysapply: 'false' });
  assert.equal(fm.body, '# Heading\nBody text');

  const folded = importer.splitFrontmatter('---\ndescription: >\n  A long\n  description\npaths:\n  - src/**\n---\nBody');
  assert.equal(folded.data.description, 'A long description');
  assert.equal(folded.data.paths, 'src/**');
  assert.equal(folded.body, 'Body');

  const plain = importer.splitFrontmatter('# Just markdown\n\n---\nNot frontmatter');
  assert.deepEqual(plain.data, {});
  assert.match(plain.body, /^# Just markdown/u);

  const toml = importer.parseGeminiToml([
    '# Gemini command',
    'description = "Summarize code"',
    'prompt = """',
    'Review {{args}} carefully.',
    'Quotes: \\"yes\\" and unicode: \\u4e2d\\u6587',
    '"""',
    'other = [1, 2, 3]',
    '',
  ].join('\n'));
  assert.equal(toml.description, 'Summarize code');
  assert.equal(toml.prompt, 'Review {{args}} carefully.\nQuotes: "yes" and unicode: 中文\n');

  const literal = importer.parseGeminiToml("description = 'Literal'\nprompt = '''Line one\n{{args}}\n'''\n");
  assert.equal(literal.description, 'Literal');
  assert.equal(literal.prompt, 'Line one\n{{args}}\n');
  assert.throws(() => importer.parseGeminiToml('prompt = "unterminated'), /未闭合/u);
});

test('command-name normalisation flattens namespaces and resolves collisions deterministically', () => {
  assert.equal(importer.normalizeImportedName('frontend/Component.v2'), 'frontend-component-v2');
  assert.equal(importer.normalizeImportedName('123'), 'cmd-123');
  assert.equal(importer.normalizeImportedName('???'), 'command');
  assert.equal(importer.normalizeImportedName('Café Report'), 'cafe-report');
  const long = importer.normalizeImportedName('a'.repeat(80));
  assert.equal(long.length, 48);
  const used = new Set(['review', 'review-2']);
  assert.equal(importer.uniqueImportedName('review', used), 'review-3');
  assert.equal(importer.uniqueImportedName('fresh', used), 'fresh');
  used.add('review-3');
  assert.equal(importer.uniqueImportedName('review', used), 'review-4');
});

test('global scope imports user-level Claude, Codex, Gemini and OpenCode sources once; native DSH files are marked not copied', (t) => {
  const root = freshRoot(t, 'global');
  const userHome = join(root, 'home');
  const dshHome = join(userHome, '.dsh');
  const agentsHome = join(userHome, '.agents');
  const store = core.createStore(dshHome);

  put(userHome, '.dsh/AGENTS.md', '# Native DSH rules\n\nHandled by DSH itself.\n');
  put(userHome, '.agents/AGENTS.md', '# Shared native rules\n\nAlso loaded by DSH.\n');
  put(userHome, '.claude/CLAUDE.md', '# Global Claude rules\n\nAlways be kind.\n');
  put(userHome, '.claude/commands/review.md', [
    '---',
    'description: Review code',
    'argument-hint: "[path]"',
    'allowed-tools: Read, Grep',
    '---',
    '# Code review',
    'Please review: $ARGUMENTS',
    '',
  ].join('\n'));
  put(userHome, '.claude/commands/frontend/component.md', '---\ndescription: Build a component\n---\nCreate component $ARGUMENTS\n');
  put(userHome, '.claude/commands/deploy.md', '---\ndescription: Deploy\n---\nRun !`git status` first, then deploy $ARGUMENTS.\n');
  put(userHome, '.codex/prompts/explain.md', 'Explain $ARGUMENTS in simple terms.\n');
  put(userHome, '.gemini/commands/summarize.toml', 'description = "Summarize text"\nprompt = "Summarize this: {{args}}"\n');
  put(userHome, '.gemini/commands/nested/sub.toml', 'description = "Nested Gemini"\nprompt = """\nDo nested work for {{args}}.\n"""\n');
  put(userHome, '.config/opencode/command/opencode-review.md', '---\ndescription: OpenCode review\n---\nReview with OpenCode: $ARGUMENTS\n');

  const first = importer.importExternalSources(store, { userHome, dshHome, agentsHome, now: '2026-12-19T12:00:00.000Z' });
  assert.equal(first.changed, true);
  assert.equal(first.summary.scope, 'global');
  assert.equal(first.summary.importedRules, 1);
  assert.equal(first.summary.importedCommands, 7);
  assert.equal(first.summary.review, 1, 'claude bash-injection command is held back for review');
  assert.equal(first.summary.native, 2);
  assert.deepEqual(first.summary.issues, []);

  const rules = core.readRules(store);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].title, 'Global Claude rules');
  assert.equal(rules[0].body, 'Always be kind.');
  assert.equal(rules[0].enabled, true);
  assert.equal(rules[0].source.tool, 'claude');
  assert.equal(rules[0].source.label, 'Claude Code');
  assert.equal(rules[0].source.path, '~/.claude/CLAUDE.md');
  const agents = readFileSync(join(dshHome, 'AGENTS.md'), 'utf8');
  assert.match(agents, /### Global Claude rules\n\nAlways be kind\./u);
  assert.equal(core.unmanagedText(agents).includes('Handled by DSH itself.'), true, 'hand-written native content stays outside the managed block');
  assert.equal(core.renderRulesBlock(rules).includes('Handled by DSH itself'), false, 'native DSH AGENTS.md must not be copied into the managed block');
  assert.equal(readFileSync(join(agentsHome, 'AGENTS.md'), 'utf8'), '# Shared native rules\n\nAlso loaded by DSH.\n');

  const commands = core.readCommands(store);
  assert.equal(commands.length, 7);
  const review = commandNamed(commands, 'review');
  assert.equal(review.description, 'Review code');
  assert.equal(review.template, '# Code review\nPlease review: $ARGUMENTS');
  assert.equal(review.enabled, true);
  assert.equal(review.description.includes('argument-hint'), false);
  assert.equal(review.source.path, '~/.claude/commands/review.md');

  const namespaced = commandNamed(commands, 'frontend-component');
  assert.equal(namespaced.enabled, true);
  assert.equal(namespaced.description, 'Build a component');
  assert.equal(namespaced.source.originalName, 'frontend/component');

  const deploy = commandNamed(commands, 'deploy');
  assert.equal(deploy.enabled, false);
  assert.equal(deploy.source.reviewReason, 'syntax');
  assert.match(deploy.template, /!`git status`/u, 'unsafe syntax is preserved verbatim for manual rewriting, never executed');

  const explain = commandNamed(commands, 'explain');
  assert.equal(explain.enabled, true);
  assert.equal(explain.template, 'Explain $ARGUMENTS in simple terms.');
  assert.ok(explain.description.length > 0);

  const summarize = commandNamed(commands, 'summarize');
  assert.equal(summarize.enabled, true);
  assert.equal(summarize.description, 'Summarize text');
  assert.equal(summarize.template, 'Summarize this: $ARGUMENTS');
  assert.equal(commandNamed(commands, 'nested-sub').template, 'Do nested work for $ARGUMENTS.');
  assert.equal(commandNamed(commands, 'opencode-review').description, 'OpenCode review');

  const records = importer.readImportRecords(store);
  assert.equal(records.length, 10, '1 rule + 7 commands + 2 native markers');
  assert.equal(records.filter((record) => record.status === 'native').length, 2);
  assert.deepEqual(records.filter((record) => record.status === 'native').map((record) => record.path).sort(), ['~/.agents/AGENTS.md', '~/.dsh/AGENTS.md']);
  const described = importer.describeImportRecords(records, rules, commands);
  assert.equal(described.find((record) => record.path === '~/.claude/commands/deploy.md').state, 'disabled');
  assert.equal(described.find((record) => record.path === '~/.claude/commands/deploy.md').reviewReason, 'syntax');
  assert.equal(described.find((record) => record.path === '~/.claude/commands/review.md').state, 'enabled');
  assert.equal(described.find((record) => record.path === '~/.dsh/AGENTS.md').state, 'native');

  // A second scan is a no-op: recorded sources are skipped and nothing is written again.
  const snapshotBefore = readFileSync(join(dshHome, 'AGENTS.md'), 'utf8');
  const second = importer.importExternalSources(store, { userHome, dshHome, agentsHome, now: '2026-12-19T12:10:00.000Z' });
  assert.equal(second.changed, false);
  assert.equal(second.summary.importedRules, 0);
  assert.equal(second.summary.importedCommands, 0);
  assert.equal(second.summary.review, 0);
  assert.equal(second.summary.skipped, 8);
  assert.equal(second.summary.native, 2);
  assert.equal(core.readCommands(store).length, 7);
  assert.equal(readFileSync(join(dshHome, 'AGENTS.md'), 'utf8'), snapshotBefore);
  assert.equal(importer.readImportRecords(store).length, 10);

  // Imported items are copies owned by the plugin: later source edits do not rewrite them.
  put(userHome, '.claude/commands/review.md', '---\ndescription: Changed upstream\n---\nChanged template.\n');
  const third = importer.importExternalSources(store, { userHome, dshHome, agentsHome });
  assert.equal(third.changed, false);
  assert.equal(commandNamed(core.readCommands(store), 'review').template, '# Code review\nPlease review: $ARGUMENTS');

  // Deleting an imported item never resurrects it on a later scan; the ledger keeps the source as handled.
  core.deleteCommand(store, explain.id);
  const fourth = importer.importExternalSources(store, { userHome, dshHome, agentsHome });
  assert.equal(fourth.changed, false);
  assert.equal(commandNamed(core.readCommands(store), 'explain'), undefined);
  const afterDelete = importer.describeImportRecords(importer.readImportRecords(store), core.readRules(store), core.readCommands(store));
  assert.equal(afterDelete.find((record) => record.path === '~/.codex/prompts/explain.md').state, 'removed');
});

test('workspace scope imports project rule and command files into their own scope and never duplicates DSH-native rules', (t) => {
  const fx = workspaceFixture(t, 'workspace');
  const { userHome, workspace, store } = fx;
  const nativeAgents = '# Team rules\n\nHand-written AGENTS content.\n';
  put(workspace, 'AGENTS.md', nativeAgents);
  put(workspace, 'CLAUDE.md', '# Project Claude\n\nShould not be duplicated.\n');
  put(workspace, 'AGENTS.local.md', '# Local overlay\n\nLocal only.\n');
  put(workspace, 'CLAUDE.local.md', '# Claude local\n\nClaude local only.\n');

  put(workspace, '.claude/CLAUDE.md', '# Project Claude private\n\nUse TypeScript strict mode.\n');
  put(workspace, '.cursorrules', 'Prefer small functions.\n');
  put(workspace, '.cursor/rules/style.mdc', '---\ndescription: Code style\nalwaysApply: true\n---\n# Style\n\nUse two spaces.\n');
  put(workspace, '.cursor/rules/api.mdc', '---\ndescription: API rules\nglobs: src/api/**\n---\nUse REST.\n');
  put(workspace, '.windsurfrules', 'Keep commits focused.\n');
  put(workspace, '.github/instructions/tests.instructions.md', '---\napplyTo: "**/*.test.ts"\ndescription: Test rules\n---\nAlways test edge cases.\n');
  put(workspace, '.clinerules/workflows/release.md', '---\ndescription: Release workflow\n---\nCut a release for $ARGUMENTS.\n');
  put(workspace, '.clinerules/testing.md', '---\npaths: test/**\n---\nWrite tests first.\n');
  put(workspace, '.roo/rules-code/coding.md', 'Use the code mode conventions.\n');
  put(workspace, '.kiro/steering/deploy.md', '---\ninclusion: manual\n---\n# Deploy steering\n\nManual only.\n');
  put(workspace, '.continue/rules/naming.md', '---\nalwaysApply: true\n---\nUse descriptive names.\n');
  put(workspace, 'GEMINI.md', '# Gemini rules\n\nUse concise answers.\n');

  put(workspace, '.roo/commands/refactor.md', '---\ndescription: Refactor code\n---\nRefactor $ARGUMENTS\n');
  put(workspace, '.opencode/command/explain.md', 'Explain this code: $ARGUMENTS\n');
  put(workspace, '.github/prompts/unit.prompt.md', '---\ndescription: Unit tests\n---\nWrite unit tests for $ARGUMENTS\n');
  put(workspace, '.gemini/commands/audit.toml', 'description = "Audit deps"\nprompt = "Audit dependencies. Focus: {{args}}"\n');
  put(workspace, '.windsurf/workflows/review.md', '---\ndescription: Wind review\n---\n// turbo\nRun checks for $ARGUMENTS.\n');
  put(workspace, '.cursor/commands/ship.md', 'Ship $ARGUMENTS now.\n');

  const result = importer.importExternalSources(store, { userHome, workspacePath: workspace, now: '2026-12-19T13:00:00.000Z' });
  assert.equal(result.changed, true);
  assert.equal(result.summary.scope, 'workspace');
  assert.equal(result.summary.importedRules, 11);
  assert.equal(result.summary.importedCommands, 7);
  assert.equal(result.summary.review, 6, '5 conditional rules + 1 turbo workflow');
  assert.equal(result.summary.native, 4);
  assert.deepEqual(result.summary.issues, []);

  const rules = core.readRules(store);
  assert.equal(rules.length, 11);

  const privateClaude = ruleTitled(rules, 'Project Claude private');
  assert.equal(privateClaude.enabled, true);
  assert.equal(privateClaude.source.tool, 'claude');
  assert.equal(privateClaude.source.path, '.claude/CLAUDE.md');

  const legacyCursor = ruleTitled(rules, '.cursorrules');
  assert.equal(legacyCursor.enabled, true);
  assert.equal(legacyCursor.body, 'Prefer small functions.');
  assert.equal(legacyCursor.source.path, '.cursorrules');

  const cursorAlways = ruleTitled(rules, 'Style');
  assert.equal(cursorAlways.enabled, true);
  assert.equal(cursorAlways.source.path, '.cursor/rules/style.mdc');
  assert.equal(cursorAlways.body, 'Use two spaces.');
  assert.equal(ruleTitled(rules, '.windsurfrules').enabled, true);
  assert.equal(ruleTitled(rules, '.windsurfrules').body, 'Keep commits focused.');

  const apiRule = ruleTitled(rules, 'API rules');
  assert.equal(apiRule.enabled, false);
  assert.equal(apiRule.source.reviewReason, 'conditional');
  assert.match(apiRule.source.meta, /globs=src\/api\/\*\*/u);
  assert.equal(apiRule.body, 'Use REST.');

  const testRule = ruleTitled(rules, 'Test rules');
  assert.equal(testRule.enabled, false);
  assert.match(testRule.source.meta, /applyTo=\*\*\/\*\.test\.ts/u);

  const clineRule = ruleTitled(rules, 'testing');
  assert.equal(clineRule.enabled, false);
  assert.equal(clineRule.source.tool, 'cline');
  assert.match(clineRule.source.meta, /paths=test\/\*\*/u);
  assert.equal(ruleTitled(rules, 'release'), undefined, 'Cline workflows are commands, not rules');

  const rooMode = ruleTitled(rules, 'coding');
  assert.equal(rooMode.enabled, false);
  assert.equal(rooMode.source.tool, 'roo');
  assert.equal(rooMode.source.meta, 'mode=code');

  const kiro = ruleTitled(rules, 'Deploy steering');
  assert.equal(kiro.enabled, false);
  assert.match(kiro.source.meta, /inclusion=manual/u);
  assert.equal(ruleTitled(rules, 'naming').enabled, true);
  assert.equal(ruleTitled(rules, 'Gemini rules').enabled, true);
  assert.equal(ruleTitled(rules, 'Gemini rules').source.tool, 'gemini');

  // DSH-native files are only marked as natively loaded; none of them becomes a plugin rule.
  for (const native of ['AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md']) {
    assert.equal(rules.some((rule) => rule.source && rule.source.path === native), false, `${native} must not be imported as a rule`);
  }
  const records = importer.readImportRecords(store);
  assert.deepEqual(records.filter((record) => record.status === 'native').map((record) => record.path).sort(), ['AGENTS.local.md', 'AGENTS.md', 'CLAUDE.local.md', 'CLAUDE.md']);

  // AGENTS.md: hand-written text preserved, one backup taken for the whole batch, only enabled rules written.
  const agentsText = readFileSync(join(workspace, 'AGENTS.md'), 'utf8');
  assert.ok(agentsText.startsWith(nativeAgents), 'hand-written content must stay byte-for-byte at the top');
  assert.match(agentsText, /### Project Claude private\n\nUse TypeScript strict mode\./u);
  assert.match(agentsText, /### Style\n\nUse two spaces\./u);
  assert.equal(agentsText.includes('Deploy steering'), false, 'conditional manual-only rules stay out of AGENTS.md until confirmed');
  assert.equal(agentsText.includes('Manual only.'), false, 'conditional rules stay out of AGENTS.md until confirmed');
  assert.equal(agentsText.includes('Use REST.'), false, 'globs-scoped rules stay out of AGENTS.md until confirmed');
  assert.equal(agentsText.includes('Should not be duplicated.'), false, 'native CLAUDE.md must not be copied into AGENTS.md');
  assert.equal(readFileSync(join(workspace, 'CLAUDE.md'), 'utf8'), '# Project Claude\n\nShould not be duplicated.\n');
  const backups = readdirSync(store.backupDir);
  assert.equal(backups.length, 1, 'the whole rule batch is committed with a single backup');
  assert.equal(readFileSync(join(store.backupDir, backups[0]), 'utf8'), nativeAgents);

  const commands = core.readCommands(store);
  assert.equal(commands.length, 7);
  const release = commandNamed(commands, 'release');
  assert.equal(release.enabled, true);
  assert.equal(release.description, 'Release workflow');
  assert.equal(release.template, 'Cut a release for $ARGUMENTS.');
  assert.equal(release.source.tool, 'cline');
  assert.equal(commandNamed(commands, 'refactor').description, 'Refactor code');
  const explain = commandNamed(commands, 'explain');
  assert.equal(explain.enabled, true);
  assert.equal(explain.description.length > 0, true);
  const unit = commandNamed(commands, 'unit');
  assert.equal(unit.description, 'Unit tests');
  assert.equal(unit.template, 'Write unit tests for $ARGUMENTS');
  assert.equal(commandNamed(commands, 'audit').template, 'Audit dependencies. Focus: $ARGUMENTS');
  const windReview = commandNamed(commands, 'review');
  assert.equal(windReview.enabled, false);
  assert.equal(windReview.source.reviewReason, 'syntax');
  assert.match(windReview.template, /^\/\/ turbo/mu);
  assert.equal(commandNamed(commands, 'ship').enabled, true);

  const described = importer.describeImportRecords(records, rules, commands);
  assert.equal(described.find((record) => record.path === '.cursor/rules/api.mdc').state, 'disabled');
  assert.equal(described.find((record) => record.path === '.cursor/rules/api.mdc').reviewReason, 'conditional');
  assert.equal(described.find((record) => record.path === '.cursor/rules/api.mdc').targetLabel, 'API rules');
  assert.equal(described.find((record) => record.path === '.claude/commands/missing.md'), undefined);

  // Second pass: nothing new, no writes, no extra backup.
  const second = importer.importExternalSources(store, { userHome, workspacePath: workspace });
  assert.equal(second.changed, false);
  assert.equal(second.summary.importedRules, 0);
  assert.equal(second.summary.importedCommands, 0);
  assert.equal(readdirSync(store.backupDir).length, 1);
  assert.equal(readFileSync(join(workspace, 'AGENTS.md'), 'utf8'), agentsText);

  // Enabling a previously held conditional rule by hand works and writes it into AGENTS.md.
  core.toggleRule(store, apiRule.id, true);
  assert.match(readFileSync(join(workspace, 'AGENTS.md'), 'utf8'), /Use REST\./u);
  const enabledView = importer.describeImportRecords(importer.readImportRecords(store), core.readRules(store), core.readCommands(store));
  assert.equal(enabledView.find((record) => record.path === '.cursor/rules/api.mdc').state, 'enabled');
});

test('name collisions with stored commands, reserved external names and sibling imports are renamed instead of overwritten', (t) => {
  const fx = workspaceFixture(t, 'names');
  const { userHome, workspace, store } = fx;
  core.saveCommand(store, { name: 'review', description: 'Existing hand-made command', template: 'Existing template', enabled: false });
  put(workspace, '.claude/commands/Review.md', 'Claude review: $ARGUMENTS');
  put(workspace, '.cursor/commands/review.md', 'Cursor review: $ARGUMENTS');
  put(workspace, '.opencode/command/help.md', 'Project help: $ARGUMENTS');
  put(workspace, '.github/prompts/My Long Command.prompt.md', 'Long command: $ARGUMENTS');
  put(workspace, '.roo/commands/123.md', 'Numeric command: $ARGUMENTS');
  const result = importer.importExternalSources(store, {
    userHome, workspacePath: workspace, reservedCommandNames: ['help', 'compact', 'review'],
  });
  assert.deepEqual(result.summary.issues, []);
  const commands = core.readCommands(store);
  assert.equal(commands.length, 6);
  assert.equal(commandNamed(commands, 'review').template, 'Existing template');
  assert.equal(commandNamed(commands, 'review-2').template, 'Claude review: $ARGUMENTS');
  assert.equal(commandNamed(commands, 'review-3').template, 'Cursor review: $ARGUMENTS');
  assert.equal(commandNamed(commands, 'help-2').template, 'Project help: $ARGUMENTS');
  assert.equal(commandNamed(commands, 'my-long-command').template, 'Long command: $ARGUMENTS');
  assert.equal(commandNamed(commands, 'cmd-123').template, 'Numeric command: $ARGUMENTS');
  assert.equal(result.summary.importedCommands, 5);
  const records = importer.readImportRecords(store);
  const importedName = (path) => {
    const record = records.find((item) => item.path === path);
    return commands.find((command) => command.id === record.targetId).name;
  };
  assert.equal(importedName('.claude/commands/Review.md'), 'review-2');
  assert.equal(importedName('.cursor/commands/review.md'), 'review-3');
  assert.equal(records.find((record) => record.path === '.github/prompts/My Long Command.prompt.md').originalName, 'My Long Command');
  assert.equal(commands.slice(2).every((command) => command.enabled), true);
});

test('invalid, binary, oversized and marker-bearing sources are skipped with issues while valid siblings still import', (t) => {
  const fx = workspaceFixture(t, 'invalid');
  const { userHome, workspace, store } = fx;
  const BEGIN = core.BEGIN_MARKER;
  put(workspace, '.cursor/rules/marker.mdc', `# Marker rule\n\n${BEGIN}\n\nbad\n`);
  put(workspace, '.cursor/rules/empty.mdc', '---\ndescription: Only frontmatter\n---\n   \n');
  put(workspace, '.cursor/rules/huge.mdc', `# Huge\n\n${'x'.repeat(core.LIMITS.ruleBody + 10)}`);
  put(workspace, '.claude/commands/empty.md', '---\ndescription: Nothing here\n---\n');
  put(workspace, '.claude/commands/oversized.md', 'x'.repeat(core.LIMITS.commandTemplate + 1));
  put(workspace, '.gemini/commands/broken.toml', 'prompt = "unterminated');
  putBytes(workspace, '.claude/commands/binary.md', Buffer.from([0x00, 0x01, 0x02, 0x44, 0x4f, 0x4e, 0x45]));
  put(workspace, '.claude/commands/valid.md', 'Do the thing: $ARGUMENTS');
  put(workspace, '.cursor/rules/valid.mdc', '# Valid rule\n\nWorks as expected.\n');

  const result = importer.importExternalSources(store, { userHome, workspacePath: workspace });
  assert.equal(result.summary.importedRules, 1);
  assert.equal(result.summary.importedCommands, 1);
  assert.equal(result.summary.review, 0);
  assert.equal(core.readRules(store).length, 1);
  assert.equal(ruleTitled(core.readRules(store), 'Valid rule').enabled, true);
  assert.equal(core.readCommands(store).length, 1);
  assert.equal(commandNamed(core.readCommands(store), 'valid').template, 'Do the thing: $ARGUMENTS');
  const messages = result.summary.issues.map((issue) => `${issue.path}: ${issue.message}`).join('\n');
  assert.match(messages, /marker\.mdc.*托管区块标记/u);
  assert.match(messages, /empty\.mdc.*没有可导入的规则正文/u);
  assert.match(messages, /huge\.mdc.*上限/u);
  assert.match(messages, /commands\/empty\.md.*没有提示词正文/u);
  assert.match(messages, /oversized\.md.*上限/u);
  assert.match(messages, /broken\.toml.*解析失败/u);
  assert.match(messages, /binary\.md.*不是文本内容/u);
  assert.equal(result.summary.issues.length, 7);
  // Failed sources are not recorded as handled: only the two valid imports appear in the ledger.
  assert.equal(importer.readImportRecords(store).length, 2);
  assert.equal(readFileSync(join(workspace, '.cursor/rules/marker.mdc'), 'utf8').includes(BEGIN), true, 'source files are never modified');
});

test('rule capacity is reported without losing files and the skipped source imports after space is freed', (t) => {
  const fx = workspaceFixture(t, 'capacity');
  const { userHome, workspace, store } = fx;
  put(workspace, '.cursor/rules/new.mdc', '# Late rule\n\nImports after cleanup.\n');
  core.addRulesBatch(store, Array.from({ length: core.LIMITS.rules }, (_, index) => ({
    title: `Existing ${index + 1}`, body: 'x', enabled: false,
  })));
  const full = importer.importExternalSources(store, { userHome, workspacePath: workspace });
  assert.equal(full.summary.importedRules, 0);
  assert.equal(full.summary.issues.length, 1);
  assert.match(full.summary.issues[0].message, /规则数量已达上限/u);
  assert.equal(core.readRules(store).length, core.LIMITS.rules);
  assert.equal(importer.readImportRecords(store).some((record) => record.status === 'imported'), false, 'capacity-refused source is not recorded as handled');

  core.deleteRule(store, core.readRules(store)[0].id);
  const retried = importer.importExternalSources(store, { userHome, workspacePath: workspace });
  assert.equal(retried.changed, true);
  assert.equal(retried.summary.importedRules, 1);
  assert.deepEqual(retried.summary.issues, []);
  assert.equal(ruleTitled(core.readRules(store), 'Late rule').enabled, true);
  assert.equal(importer.readImportRecords(store).filter((record) => record.status === 'imported').length, 1);
});

test('a corrupted import ledger fails loudly; registration rollback helper disables only the failed command', (t) => {
  const fx = workspaceFixture(t, 'ledger');
  const { userHome, workspace, store } = fx;
  mkdirSync(store.dataDir, { recursive: true });
  writeFileSync(importer.importsFile(store), '{not json', 'utf8');
  assert.throws(() => importer.readImportRecords(store), core.UserError);
  assert.throws(() => importer.importExternalSources(store, { userHome, workspacePath: workspace }), /已损坏/u);
  writeFileSync(importer.importsFile(store), JSON.stringify({ version: 1, records: [] }), 'utf8');

  put(workspace, '.claude/commands/failme.md', 'Fail registration please.');
  put(workspace, '.claude/commands/fine.md', 'Works fine.');
  const result = importer.importExternalSources(store, { userHome, workspacePath: workspace });
  assert.equal(result.summary.importedCommands, 2);
  const failme = commandNamed(core.readCommands(store), 'failme');
  const marked = importer.markImportedCommandForReview(store, failme.id, 'registration');
  assert.equal(marked.enabled, false);
  assert.equal(marked.source.reviewReason, 'registration');
  assert.equal(commandNamed(core.readCommands(store), 'failme').enabled, false);
  assert.equal(commandNamed(core.readCommands(store), 'fine').enabled, true);
  const described = importer.describeImportRecords(importer.readImportRecords(store), core.readRules(store), core.readCommands(store));
  const record = described.find((item) => item.path === '.claude/commands/failme.md');
  assert.equal(record.state, 'disabled');
  assert.equal(record.reviewReason, 'registration');
  assert.equal(importer.markImportedCommandForReview(store, 'missing-id', 'registration'), null);
});
