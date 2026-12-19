window.__ModuleLoader__.load({
  id: 'dsh-rules-commands',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const PANEL_ID = 'rules-commands';
    const API_BASE = '/dsh-rules-commands/api';

    /* ─────────────────────────────── icons ─────────────────────────────── */

    const PATHS = {
      entry: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9.5 12l2 2-2 2', 'M13 16h2.5'],
      doc: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9 11h6', 'M9 15h6'],
      terminal: ['M5 7l4 4-4 4', 'M12 16h7'],
      plus: ['M12 5v14', 'M5 12h14'],
      refresh: ['M19 12a7 7 0 1 1-2.05-4.95', 'M19 4v4h-4'],
      docTerminal: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9.5 12l2 2-2 2', 'M13 16h2.5'],
      folder: ['M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h7A1.5 1.5 0 0 1 19 8.5v9A1.5 1.5 0 0 1 17.5 19h-13A1.5 1.5 0 0 1 3 17.5z'],
    };

    function Glyph(props) {
      const paths = PATHS[props.name] || [];
      const size = props.size || 16;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: props.strokeWidth || 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block', flex: 'none' },
        },
        paths.map((d, index) => h('path', { key: index, d })),
      );
    }

    /** Sidebar global-panel icon. Owner props: { size, active }. */
    function EntryIcon(props) {
      const size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 18;
      const active = Boolean(props && props.active);
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: active ? 1.9 : 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block' },
        },
        PATHS.entry.map((d, index) => h('path', { key: index, d })),
      );
    }

    /* ─────────────────────────────── i18n ─────────────────────────────── */

    const DICT = {
      zh: {
        'entry.label': '规则与命令',
        'page.eyebrow': '全局与工作区的规则、自定义命令',
        'page.title': '规则与命令',
        'page.subtitle': '管理全局规则与自定义 /命令，也可以按 DSH 工作区分别配置：全局规则写入 ~/.dsh/AGENTS.md、命令全局可用；工作区的规则写入该工作区的 AGENTS.md、命令只在工作目录位于该工作区的会话中生效。工作区列表自动取自 DSH 本地工作区，顺序与侧栏一致；打开面板或刷新时会自动扫描其他工具或手写的规则与命令文件并导入新增来源。',
        'refresh': '刷新',
        'refreshing': '刷新中…',
        'loading': '正在加载…',
        'retry': '重试',
        'dismiss': '关闭提示',
        'load.error.title': '面板加载失败',
        'tab.rules': '规则',
        'tab.commands': '命令',
        'rules.info.title': '全局规则 · ~/.dsh/AGENTS.md',
        'rules.info.body': '启用的规则会写入 AGENTS.md 中由本面板维护的区域，由 DSH 在下一轮对话时读取；该区域之外的手工内容原样保留。每次写入前自动备份。',
        'rules.new': '新建规则',
        'rules.empty.title': '还没有规则',
        'rules.empty.body': '写下希望 AI 始终遵守的全局规则，例如「回答始终使用简体中文」。启用后会写入 ~/.dsh/AGENTS.md。',
        'rules.empty.action': '新建第一条规则',
        'rules.status.on': '已启用 · 已写入 AGENTS.md',
        'rules.status.off': '已禁用 · 仅保留在规则库',
        'rules.noBody': '（没有正文，仅标题会写入 AGENTS.md）',
        'rules.file.summary': '查看 AGENTS.md 原文（{size}）',
        'rules.file.summaryMissing': 'AGENTS.md 预览（首次保存规则后生成）',
        'rules.file.missing': '当前尚不存在，首次保存规则时会创建',
        'rules.file.path': '文件位置：{path}',
        'rules.file.note': '由本面板维护的区域会随规则自动生成；区域外的手工内容始终原样保留。',
        'rules.file.backups': '自动备份目录：{path}（保留最近 {count} 份）。需要恢复时，把对应备份文件复制回 AGENTS.md 即可。',
        'rules.file.notCreated': 'AGENTS.md 尚未创建。保存第一条规则后，这里会显示生成的内容。',
        'rules.file.unmanaged': '区块外的手工内容：{count} 个字符（保留不动）。',
        'rules.file.truncated': '文件较大，以上仅为截断显示；面板仍管理完整文件。',
        'commands.info.title': '自定义命令 · 全局可用',
        'commands.info.body': '把常用提示词保存成 /命令：在输入框输入 /名字 即可触发，内容会作为消息发给当前会话的 AI。',
        'commands.new': '新建命令',
        'commands.empty.title': '还没有自定义命令',
        'commands.empty.body': '把常用提示词做成 /命令，例如把「请用一句话总结：$ARGUMENTS」保存为 /summarize。启用后立即在输入框可用。',
        'commands.empty.action': '新建第一条命令',
        'commands.status.active': '已注册 · 可在输入框使用',
        'commands.status.disabled': '已禁用 · 未注册，内容保留',
        'commands.status.error': '未注册',
        'commands.error.prefix': '注册失败：',
        'commands.other.title': '其他已注册命令（{count}）',
        'commands.other.note': '这些命令来自 DSH 或其他插件，此处只读展示。为避免冲突，自定义命令不能与它们同名。',
        'editor.newRule': '新建规则',
        'editor.editRule': '编辑规则',
        'editor.newCommand': '新建命令',
        'editor.editCommand': '编辑命令',
        'editor.escape': 'Esc 取消',
        'editor.save': '保存',
        'editor.saving': '保存中…',
        'editor.cancel': '取消',
        'editor.discardPrompt': '有尚未保存的更改。',
        'editor.discard': '放弃更改',
        'editor.keepEditing': '继续编辑',
        'field.title': '标题',
        'field.titlePlaceholder': '例如：回答语言',
        'field.body': '规则正文',
        'field.bodyPlaceholder': '例如：始终使用简体中文回答，代码与命令保持原样。',
        'field.name': '命令名',
        'field.namePlaceholder': '例如 summarize',
        'field.nameHelp': '全小写，以字母开头；可用数字、连字符和下划线。例如 summarize、weekly-report。',
        'field.description': '说明（可选）',
        'field.descriptionPlaceholder': '留空时自动取模板第一行',
        'field.descriptionHelp': '显示在 / 命令菜单里的一行简介。',
        'field.template': '模板',
        'field.templatePlaceholder': '例如：请用一句话总结：$ARGUMENTS',
        'field.templateHelp': '占位符：$ARGUMENTS 表示全部参数，$1…$9 表示按空格分隔的第 N 个参数。模板含占位符但未带参数时不会发送；不含占位符时，参数会追加到末尾。',
        'field.enabledRule': '启用（保存后写入 AGENTS.md，下一轮生效）',
        'field.enabledCommand': '启用（保存后立即注册，可在输入框使用）',
        'action.edit': '编辑',
        'action.delete': '删除',
        'action.confirmDelete': '确认删除',
        'action.cancel': '取消',
        'confirm.deleteRule': '即将删除规则「{title}」',
        'confirm.deleteRule.note': '删除后会同时从规则库和 AGENTS.md 中移除；删除前的 AGENTS.md 已存入自动备份目录，可手工取回。',
        'confirm.deleteCommand': '即将删除命令 /{name}',
        'confirm.deleteCommand.note': '删除后会永久移除这条命令并注销 /{name}，无法撤销；如仍需要，请先记下模板内容。',
        'aria.ruleSwitch': '启用规则：{title}',
        'aria.commandSwitch': '启用命令：{name}',
        'aria.editRule': '编辑规则：{title}',
        'aria.editCommand': '编辑命令：{name}',
        'aria.deleteRule': '删除规则：{title}',
        'aria.deleteCommand': '删除命令：{name}',
        'aria.confirmDeleteRule': '确认删除规则：{title}',
        'aria.confirmDeleteCommand': '确认删除命令：{name}',
        'scope.label': '规则与命令的作用域',
        'scope.global': '全局',
        'scope.current': '当前工作区：',
        'scope.missing': '工作区目录不存在或不可访问：{path}。请恢复该目录后再修改规则；或在 DSH 侧栏的工作区列表中移除该工作区。',
        'rules.info.title.dir': '工作区规则 · {path}',
        'rules.info.body.dir': '启用的规则写入该工作区下 AGENTS.md 的托管区块，由 DSH 作为该工作区及其子目录的项目指令加载；其他工作区与全局规则不受影响。区块外的手工内容原样保留，每次写入前自动备份。',
        'rules.empty.title.dir': '这个工作区还没有规则',
        'rules.empty.body.dir': '写下属于这个工作区的规则，例如该项目的编码约定。启用后会写入该工作区下的 AGENTS.md，由 DSH 在该工作区及其子目录的项目指令中加载。',
        'rules.status.on.dir': '已启用 · 已写入该工作区的 AGENTS.md',
        'commands.info.title.dir': '工作区命令 · {name}',
        'commands.info.body.dir': '这里的命令只在工作目录位于该工作区（含子目录）的会话中生效，不会出现在其他工作区或全局会话里；在该工作区内与全局命令同名时会覆盖全局命令。',
        'commands.empty.title.dir': '这个工作区还没有命令',
        'commands.empty.body.dir': '为这个工作区创建专属 /命令，例如 /review。启用后只在工作目录位于该工作区（含子目录）的会话中可用。',
        'commands.status.dir.active': '已启用 · 仅在工作区会话中生效',
        'field.enabled.rule.dir': '启用（保存后写入该工作区的 AGENTS.md，由 DSH 按项目指令加载）',
        'field.enabled.command.dir': '启用（保存后仅在该工作区的会话中注册）',
        'err.network': '无法连接宿主服务：{detail}',
        'err.auth': '未通过宿主认证，请刷新页面后重试。',
        'err.unknown': '操作失败，请稍后重试。',
        'notice.saved': '已完成。',
        'imports.title.rules': '外部规则来源（{count}）',
        'imports.title.commands': '外部命令来源（{count}）',
        'imports.note.rules': '自动扫描其他工具或用户手写的规则文件：无条件的规则直接导入并启用（写入当前作用域的 AGENTS.md）；带路径、模式、模型等触发条件的规则只导入为禁用，需人工确认后再启用。只读取并复制文本，不修改源文件；每个来源只自动导入一次。DSH 原生已加载的 AGENTS.md、CLAUDE.md 等不会重复导入。',
        'imports.note.commands': '自动扫描其他工具或用户手写的命令文件并导入当前作用域：纯文本命令直接启用并注册；含原工具专属 shell 或文件注入语法的命令只导入为禁用，需人工确认。只读取并复制文本，不执行源文件中的任何脚本，也不修改源文件；每个来源只自动导入一次。DSH 内置和其他插件在运行时注册的命令无法读取模板，仍由它们各自提供。',
        'imports.scan': '立即扫描外部来源',
        'imports.scanning': '扫描中…',
        'imports.summary': '上次扫描：新增导入规则 {rules} 条、命令 {commands} 条；需人工确认 {review} 条；DSH 原生规则文件 {native} 个；问题 {issues} 个。',
        'imports.empty': '尚未在当前作用域发现其他工具或手写的规则/命令文件。',
        'imports.state.native': 'DSH 原生已加载 · 不重复导入',
        'imports.state.enabled': '已导入并启用',
        'imports.state.disabled': '已导入 · 已禁用',
        'imports.state.review': '已导入 · 待人工确认',
        'imports.state.removed': '已忽略 · 导入的条目已删除',
        'imports.origin': '导入自 {tool} · {path}',
        'imports.target': '对应条目：{target}',
        'imports.review.conditional': '条件规则：原工具仅在特定路径、模式或场景下应用。本插件只支持作用域级规则，已暂存为禁用；请确认是否在整个作用域启用。',
        'imports.review.syntax': '该命令使用了原工具专属的执行或文件注入语法，本插件不会执行这些语法，已暂存为禁用；请改写为纯文本提示词后再启用。',
        'imports.review.registration': '该命令在导入时无法注册（可能与当前会话中的其他命令冲突），已暂存为禁用；请改名或处理冲突后再启用。',
        'imports.issues.title': '扫描问题（{count}）',
      },
      en: {
        'entry.label': 'Rules & Commands',
        'page.eyebrow': 'Global and workspace rules & custom commands',
        'page.title': 'Rules & Commands',
        'page.subtitle': 'Manage global rules and custom /commands, or configure each DSH workspace separately: global rules are written to ~/.dsh/AGENTS.md and work everywhere; workspace rules are written to that workspace’s AGENTS.md and its commands work only in sessions whose working directory is inside it. Workspaces are discovered automatically from DSH in the same order as the sidebar. Opening or refreshing the panel also scans hand-written rule and command files from other tools and imports new sources.',
        'refresh': 'Refresh',
        'refreshing': 'Refreshing…',
        'loading': 'Loading…',
        'retry': 'Retry',
        'dismiss': 'Dismiss',
        'load.error.title': 'Could not load the panel',
        'tab.rules': 'Rules',
        'tab.commands': 'Commands',
        'rules.info.title': 'Global rules · ~/.dsh/AGENTS.md',
        'rules.info.body': 'Enabled rules are written to the area this panel maintains inside AGENTS.md and read by DSH on the next turn; hand-written content outside it is kept as written. Every write is backed up first.',
        'rules.new': 'New rule',
        'rules.empty.title': 'No rules yet',
        'rules.empty.body': 'Write a global rule the AI should always follow, for example “Always answer in Simplified Chinese.” Enabled rules are written to ~/.dsh/AGENTS.md.',
        'rules.empty.action': 'Create your first rule',
        'rules.status.on': 'Enabled · written to AGENTS.md',
        'rules.status.off': 'Disabled · kept in the rule library only',
        'rules.noBody': '(No body — only the title is written to AGENTS.md)',
        'rules.file.summary': 'View AGENTS.md ({size})',
        'rules.file.summaryMissing': 'AGENTS.md preview (created after the first saved rule)',
        'rules.file.missing': 'not created yet; the first saved rule creates it',
        'rules.file.path': 'File: {path}',
        'rules.file.note': 'The area maintained by this panel is regenerated with your rules; hand-written content outside it is always preserved.',
        'rules.file.backups': 'Automatic backups: {path} (most recent {count} kept). To restore, copy a backup file back to AGENTS.md.',
        'rules.file.notCreated': 'AGENTS.md does not exist yet. Save your first rule and its generated content appears here.',
        'rules.file.unmanaged': 'Hand-written content outside the block: {count} characters (left untouched).',
        'rules.file.truncated': 'The file is large; this is a truncated preview. The panel still manages the full file.',
        'commands.info.title': 'Custom commands · available globally',
        'commands.info.body': 'Save a reusable prompt as a /command: type /name in the composer and its content is sent to the AI in the current session.',
        'commands.new': 'New command',
        'commands.empty.title': 'No custom commands yet',
        'commands.empty.body': 'Turn a reusable prompt into a /command — for example save “Summarize in one sentence: $ARGUMENTS” as /summarize. Enabled commands are available in the composer immediately.',
        'commands.empty.action': 'Create your first command',
        'commands.status.active': 'Registered · available in the composer',
        'commands.status.disabled': 'Disabled · not registered, content kept',
        'commands.status.error': 'Not registered',
        'commands.error.prefix': 'Registration failed: ',
        'commands.other.title': 'Other registered commands ({count})',
        'commands.other.note': 'These commands come from DSH or other plugins and are shown for reference. To avoid collisions, a custom command cannot reuse their names.',
        'editor.newRule': 'New rule',
        'editor.editRule': 'Edit rule',
        'editor.newCommand': 'New command',
        'editor.editCommand': 'Edit command',
        'editor.escape': 'Esc to cancel',
        'editor.save': 'Save',
        'editor.saving': 'Saving…',
        'editor.cancel': 'Cancel',
        'editor.discardPrompt': 'You have unsaved changes.',
        'editor.discard': 'Discard changes',
        'editor.keepEditing': 'Keep editing',
        'field.title': 'Title',
        'field.titlePlaceholder': 'e.g. Response language',
        'field.body': 'Rule body',
        'field.bodyPlaceholder': 'e.g. Always answer in Simplified Chinese; keep code and commands unchanged.',
        'field.name': 'Command name',
        'field.namePlaceholder': 'e.g. summarize',
        'field.nameHelp': 'Lowercase, starting with a letter; digits, hyphens and underscores are allowed. For example summarize or weekly-report.',
        'field.description': 'Description (optional)',
        'field.descriptionPlaceholder': 'Leave empty to use the first line of the template',
        'field.descriptionHelp': 'A one-line summary shown in the / command menu.',
        'field.template': 'Template',
        'field.templatePlaceholder': 'e.g. Summarize in one sentence: $ARGUMENTS',
        'field.templateHelp': 'Placeholders: $ARGUMENTS is all arguments; $1…$9 are whitespace-separated positional arguments. A placeholder template invoked without its arguments sends nothing; without placeholders, arguments are appended on a new line.',
        'field.enabledRule': 'Enabled (saved to AGENTS.md, applies next turn)',
        'field.enabledCommand': 'Enabled (registered on save, usable in the composer)',
        'action.edit': 'Edit',
        'action.delete': 'Delete',
        'action.confirmDelete': 'Confirm delete',
        'action.cancel': 'Cancel',
        'confirm.deleteRule': 'About to delete rule “{title}”',
        'confirm.deleteRule.note': 'It will be removed from both the rule library and AGENTS.md. AGENTS.md as it was before this deletion is kept in the automatic backup folder for manual recovery.',
        'confirm.deleteCommand': 'About to delete command /{name}',
        'confirm.deleteCommand.note': 'This permanently removes the command and unregisters /{name}; it cannot be undone. Copy the template first if you may need it again.',
        'aria.ruleSwitch': 'Enable rule: {title}',
        'aria.commandSwitch': 'Enable command: {name}',
        'aria.editRule': 'Edit rule: {title}',
        'aria.editCommand': 'Edit command: {name}',
        'aria.deleteRule': 'Delete rule: {title}',
        'aria.deleteCommand': 'Delete command: {name}',
        'aria.confirmDeleteRule': 'Confirm deleting rule: {title}',
        'aria.confirmDeleteCommand': 'Confirm deleting command: {name}',
        'scope.label': 'Rules and commands scope',
        'scope.global': 'Global',
        'scope.current': 'Current workspace:',
        'scope.missing': 'The workspace directory does not exist or is not accessible: {path}. Restore it before changing rules, or remove this workspace from the DSH sidebar.',
        'rules.info.title.dir': 'Workspace rules · {path}',
        'rules.info.body.dir': 'Enabled rules are written to the managed block in AGENTS.md inside this workspace and loaded by DSH as project instructions for this workspace and its subdirectories; other workspaces and global rules are unaffected. Hand-written content outside the block is preserved, and every write is backed up first.',
        'rules.empty.title.dir': 'No rules for this workspace yet',
        'rules.empty.body.dir': 'Write rules that belong to this workspace, such as the coding conventions for this project. Enabled rules are written to AGENTS.md inside this workspace and loaded by DSH as project instructions for it and its subdirectories.',
        'rules.status.on.dir': 'Enabled · written to this workspace’s AGENTS.md',
        'commands.info.title.dir': 'Workspace commands · {name}',
        'commands.info.body.dir': 'These commands work only in sessions whose working directory is inside this workspace (including subdirectories); they do not appear in other workspaces or global sessions. Inside this workspace a same-name command replaces the global one.',
        'commands.empty.title.dir': 'No commands for this workspace yet',
        'commands.empty.body.dir': 'Create a /command just for this workspace, for example /review. Enabled commands are available only in sessions whose working directory is inside this workspace (including subdirectories).',
        'commands.status.dir.active': 'Enabled · available only in this workspace’s sessions',
        'field.enabled.rule.dir': 'Enabled (saved to AGENTS.md inside this workspace and loaded by DSH as project instructions)',
        'field.enabled.command.dir': 'Enabled (registered only for sessions in this workspace)',
        'err.network': 'Could not reach the host service: {detail}',
        'err.auth': 'Host authentication failed. Refresh the page and try again.',
        'err.unknown': 'Something went wrong. Please try again.',
        'notice.saved': 'Done.',
        'imports.title.rules': 'External rule sources ({count})',
        'imports.title.commands': 'External command sources ({count})',
        'imports.note.rules': 'Automatically scans rule files written by hand or by other tools. Unconditional rules are imported and enabled (written to the AGENTS.md of this scope); rules with path, mode or model conditions are imported disabled for manual review. Text is only read and copied; source files are never modified. Each source is imported automatically at most once. AGENTS.md, CLAUDE.md and other files DSH already loads natively are not imported twice.',
        'imports.note.commands': 'Automatically scans hand-written or other-tool command files and imports them into this scope. Plain-text commands are enabled and registered immediately; commands using tool-specific shell or file injection syntax are imported disabled for manual review. Text is only read and copied; nothing in a source file is executed and source files are never modified. Each source is imported automatically at most once. Commands registered at runtime by DSH or other plugins expose no template and remain provided by them.',
        'imports.scan': 'Scan external sources now',
        'imports.scanning': 'Scanning…',
        'imports.summary': 'Last scan: {rules} rule(s) and {commands} command(s) newly imported; {review} need review; {native} native DSH rule file(s); {issues} issue(s).',
        'imports.empty': 'No rule or command files from other tools or hand-written sources were found in this scope yet.',
        'imports.state.native': 'Loaded natively by DSH · not imported again',
        'imports.state.enabled': 'Imported and enabled',
        'imports.state.disabled': 'Imported · disabled',
        'imports.state.review': 'Imported · needs review',
        'imports.state.removed': 'Ignored · imported item was deleted',
        'imports.origin': 'Imported from {tool} · {path}',
        'imports.target': 'Item: {target}',
        'imports.review.conditional': 'Conditional rule: the original tool applied it only to specific paths, modes or situations. This plugin supports scope-wide rules only, so it was imported disabled. Confirm before enabling it for the whole scope.',
        'imports.review.syntax': 'This command uses tool-specific execution or file-injection syntax that this plugin does not run, so it was imported disabled. Rewrite it as a plain-text prompt before enabling.',
        'imports.review.registration': 'This command could not be registered during import (it may collide with another command in the current session), so it was imported disabled. Rename it or resolve the conflict before enabling.',
        'imports.issues.title': 'Scan issues ({count})',
      },
    };

    function translate(ctx, key, params) {
      let lang = 'zh';
      try {
        const locale = ctx && typeof ctx.get === 'function' ? ctx.get('locale') : null;
        const snapshot = locale && typeof locale.getLocale === 'function' ? locale.getLocale() : null;
        const active = snapshot && typeof snapshot.active === 'string' ? snapshot.active : '';
        if (active !== '') lang = active.toLowerCase().startsWith('zh') ? 'zh' : 'en';
      } catch { /* fall back to Chinese */ }
      const dict = DICT[lang] || DICT.zh;
      let text = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : (DICT.zh[key] || key);
      if (params) {
        for (const name of Object.keys(params)) text = text.split(`{${name}}`).join(String(params[name]));
      }
      return text;
    }

    function useI18n(ctx) {
      const [, setRevision] = useState(0);
      useEffect(() => {
        let unsubscribe = null;
        try {
          const locale = ctx && typeof ctx.get === 'function' ? ctx.get('locale') : null;
          if (locale && typeof locale.subscribe === 'function') {
            unsubscribe = locale.subscribe(() => setRevision((value) => value + 1));
          }
        } catch { /* locale is optional */ }
        return () => { try { if (typeof unsubscribe === 'function') unsubscribe(); } catch { /* ignore */ } };
      }, [ctx]);
      return useCallback((key, params) => translate(ctx, key, params), [ctx]);
    }

    /* ─────────────────────────────── api ─────────────────────────────── */

    async function requestJson(method, path, payload) {
      const init = { method, credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
      if (payload !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(payload);
      }
      let response;
      try {
        response = await fetch(`${API_BASE}${path}`, init);
      } catch (error) {
        return { ok: false, network: true, error: error && error.message ? error.message : String(error) };
      }
      let parsed = null;
      try { parsed = await response.json(); } catch { parsed = null; }
      if (parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean') {
        if (parsed.ok === true && response.ok) return parsed;
        const hasError = typeof parsed.error === 'string' && parsed.error !== '';
        return { ...parsed, ok: false, status: response.status, auth: !hasError && (response.status === 401 || response.status === 403) };
      }
      if (response.status === 401 || response.status === 403) return { ok: false, auth: true, status: response.status, error: '' };
      return { ok: false, status: response.status, error: `HTTP ${response.status}` };
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    /** Comparable snapshot of the fields that make an editor draft dirty. */
    function editorDraftKey(draft) {
      return JSON.stringify([
        draft.title ?? '', draft.body ?? '', draft.name ?? '', draft.description ?? '', draft.template ?? '',
        draft.enabled !== false,
      ]);
    }

    function isEditorDirty(editor) {
      return Boolean(editor && editor.original && editorDraftKey(editor) !== editorDraftKey(editor.original));
    }

    /** Display label for a workspace tab: DSH's workspace title, or the full path when two titles collide. */
    function scopeDisplayName(workspaces, workspace) {
      const name = typeof workspace.name === 'string' && workspace.name !== '' ? workspace.name : workspace.path;
      const duplicate = workspaces.some((other) => other && other.id !== workspace.id && (other.name || other.path) === name);
      return duplicate ? workspace.path : name;
    }

    /** Count pill for one scope and one menu: enabled rules / total, or effective commands / total. */
    function scopeCount(snapshot, kind) {
      const list = snapshot && Array.isArray(snapshot[kind]) ? snapshot[kind] : [];
      if (list.length === 0) return '';
      const active = kind === 'rules'
        ? list.filter((item) => item.enabled).length
        : list.filter((item) => item.enabled && item.registered).length;
      return `${active}/${list.length}`;
    }

    /** Localized explanation key for an imported item that was held back for review. */
    const REVIEW_KEYS = {
      conditional: 'imports.review.conditional',
      syntax: 'imports.review.syntax',
      registration: 'imports.review.registration',
    };

    function reviewKeyFor(reason) {
      return typeof reason === 'string' && Object.prototype.hasOwnProperty.call(REVIEW_KEYS, reason) ? REVIEW_KEYS[reason] : '';
    }

    /* ─────────────────────────────── page ─────────────────────────────── */

    function RulesCommandsPage(props) {
      const ctx = props ? props.clientContext : null;
      const t = useI18n(ctx);
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(true);
      const [loadError, setLoadError] = useState('');
      const [tab, setTab] = useState('rules');
      const [notice, setNotice] = useState(null);
      const [busy, setBusy] = useState('');
      const [editor, setEditor] = useState(null);
      const [formError, setFormError] = useState('');
      const [confirmDelete, setConfirmDelete] = useState(null);
      const [discardPrompt, setDiscardPrompt] = useState(null);
      const [scope, setScope] = useState('global');
      const dataRef = useRef(null);
      dataRef.current = data;
      const stateVersionRef = useRef(0);
      const busyRef = useRef('');
      const loadingRef = useRef(true);
      busyRef.current = busy;
      loadingRef.current = loading;
      const workspaces = data && Array.isArray(data.workspaces) ? data.workspaces : [];
      const activeWorkspace = scope !== 'global'
        ? (workspaces.find((item) => item && item.id === scope) || null)
        : null;
      const activeScopeId = activeWorkspace ? activeWorkspace.id : 'global';
      const isWorkspaceScope = activeWorkspace !== null;
      const view = activeWorkspace || data || {};

      const describeError = useCallback((res) => {
        if (!res) return t('err.unknown');
        if (res.network) return t('err.network', { detail: res.error || '' });
        if (res.auth && !res.error) return t('err.auth');
        return res.error || t('err.unknown');
      }, [t]);

      const load = useCallback(async () => {
        const seq = ++stateVersionRef.current;
        loadingRef.current = true;
        setLoading(true);
        // Opening the panel or pressing Refresh scans external rule/command
        // sources first (Host-side `scan=1`); the quiet poll below stays read-only.
        const res = await requestJson('GET', '/state?scan=1');
        if (seq !== stateVersionRef.current) {
          loadingRef.current = false;
          setLoading(false);
          return;
        }
        loadingRef.current = false;
        if (res.ok === true) {
          setData(res);
          setLoadError('');
          if (!dataRef.current) setNotice(null);
        } else {
          const text = describeError(res);
          if (dataRef.current) setNotice({ kind: 'err', text });
          else setLoadError(text);
        }
        setLoading(false);
      }, [describeError]);

      useEffect(() => { load(); }, [load]);

      // Workspace tabs mirror DSH's live workspace registry: while the panel
      // stays open, quietly re-read state so adding/removing/reordering/renaming
      // workspaces in the sidebar updates tabs and their order automatically.
      // The Host also reconciles command registrations on every /state read.
      const syncQuietly = useCallback(async () => {
        if (loadingRef.current || busyRef.current !== '' || !dataRef.current) return;
        const seq = ++stateVersionRef.current;
        const res = await requestJson('GET', '/state');
        if (seq !== stateVersionRef.current) return;
        if (res && res.ok === true) {
          setData(res);
          setLoadError('');
        }
      }, []);

      useEffect(() => {
        const sync = () => {
          if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
          syncQuietly();
        };
        const timer = setInterval(sync, 3000);
        const doc = typeof document !== 'undefined' ? document : null;
        const win = typeof window !== 'undefined' ? window : null;
        if (win && typeof win.addEventListener === 'function') win.addEventListener('focus', sync);
        if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', sync);
        return () => {
          clearInterval(timer);
          if (win && typeof win.removeEventListener === 'function') win.removeEventListener('focus', sync);
          if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', sync);
        };
      }, [syncQuietly]);

      const applyOutcome = useCallback((res, inForm) => {
        if (res && res.ok === true) {
          stateVersionRef.current += 1;
          setData(res);
          setNotice({ kind: 'ok', text: res.message || t('notice.saved') });
          if (inForm) { setEditor(null); setFormError(''); setDiscardPrompt(null); }
          return true;
        }
        const text = describeError(res);
        if (inForm) setFormError(text);
        else setNotice({ kind: 'err', text });
        return false;
      }, [describeError, t]);

      const doSwitchTab = (next) => {
        setTab(next);
        setEditor(null);
        setFormError('');
        setDiscardPrompt(null);
        setConfirmDelete(null);
        setNotice(null);
      };

      const doSwitchScope = (next) => {
        setScope(next);
        setEditor(null);
        setFormError('');
        setDiscardPrompt(null);
        setConfirmDelete(null);
        setNotice(null);
      };

      const requestSwitchTab = (next) => {
        if (next === tab) return;
        if (isEditorDirty(editor)) {
          setDiscardPrompt({ action: 'switch', tab: next });
          return;
        }
        doSwitchTab(next);
      };

      const requestSwitchScope = (next) => {
        if (busy !== '' || next === activeScopeId) return;
        if (isEditorDirty(editor)) {
          setDiscardPrompt({ action: 'scope', scopeId: next });
          return;
        }
        doSwitchScope(next);
      };

      const requestCloseEditor = () => {
        if (busy !== '') return;
        if (isEditorDirty(editor)) {
          setDiscardPrompt({ action: 'close' });
          return;
        }
        setEditor(null);
        setFormError('');
        setDiscardPrompt(null);
      };

      const confirmDiscard = () => {
        const pending = discardPrompt;
        setDiscardPrompt(null);
        if (!pending) return;
        if (pending.action === 'switch') doSwitchTab(pending.tab);
        else if (pending.action === 'scope') doSwitchScope(pending.scopeId);
        else { setEditor(null); setFormError(''); }
      };

      const openNewRule = () => {
        setTab('rules');
        setEditor({ kind: 'rule', scopeId: activeScopeId, id: null, title: '', body: '', enabled: true, original: { title: '', body: '', enabled: true } });
        setFormError('');
        setDiscardPrompt(null);
        setNotice(null);
        setConfirmDelete(null);
      };
      const openEditRule = (rule) => {
        setEditor({
          kind: 'rule', scopeId: activeScopeId, id: rule.id, title: rule.title, body: rule.body, enabled: rule.enabled,
          original: { title: rule.title, body: rule.body, enabled: rule.enabled },
        });
        setFormError('');
        setDiscardPrompt(null);
        setNotice(null);
        setConfirmDelete(null);
      };
      const openNewCommand = () => {
        setTab('commands');
        setEditor({
          kind: 'command', scopeId: activeScopeId, id: null, name: '', description: '', template: '', enabled: true,
          original: { name: '', description: '', template: '', enabled: true },
        });
        setFormError('');
        setDiscardPrompt(null);
        setNotice(null);
        setConfirmDelete(null);
      };
      const openEditCommand = (command) => {
        setEditor({
          kind: 'command', scopeId: activeScopeId, id: command.id, name: command.name, description: command.description,
          template: command.template, enabled: command.enabled,
          original: { name: command.name, description: command.description, template: command.template, enabled: command.enabled },
        });
        setFormError('');
        setDiscardPrompt(null);
        setNotice(null);
        setConfirmDelete(null);
      };
      const updateEditor = (patch) => setEditor((current) => (current ? { ...current, ...patch } : current));

      const toggleItem = async (kind, item, next) => {
        if (busy !== '') return;
        setBusy(`toggle:${kind}:${item.id}`);
        setNotice(null);
        setConfirmDelete(null);
        try {
          const res = await requestJson('POST', kind === 'rule' ? '/rules/toggle' : '/commands/toggle', { scope: activeScopeId, id: item.id, enabled: next });
          applyOutcome(res, false);
        } finally {
          setBusy('');
        }
      };

      const deleteItem = async (kind, item) => {
        if (busy !== '') return;
        setBusy(`delete:${kind}:${item.id}`);
        setNotice(null);
        try {
          const res = await requestJson('POST', kind === 'rule' ? '/rules/delete' : '/commands/delete', { scope: activeScopeId, id: item.id });
          if (applyOutcome(res, false)) {
            setConfirmDelete(null);
            setEditor((current) => (current && current.id === item.id ? null : current));
            setFormError('');
          }
        } finally {
          setBusy('');
        }
      };

      const submitEditor = async (event) => {
        event.preventDefault();
        if (!editor || busy !== '') return;
        setBusy('save');
        setFormError('');
        setDiscardPrompt(null);
        const base = { scope: editor.scopeId || 'global', ...(editor.id ? { id: editor.id } : {}), enabled: editor.enabled };
        const payload = editor.kind === 'rule'
          ? { ...base, title: editor.title, body: editor.body }
          : { ...base, name: editor.name, description: editor.description, template: editor.template };
        try {
          const res = await requestJson('POST', editor.kind === 'rule' ? '/rules/save' : '/commands/save', payload);
          applyOutcome(res, true);
        } finally {
          setBusy('');
        }
      };

      const scanImports = async () => {
        if (busy !== '') return;
        setBusy('scan');
        setNotice(null);
        setConfirmDelete(null);
        try {
          const res = await requestJson('POST', '/imports/scan', { scope: activeScopeId });
          applyOutcome(res, false);
        } finally {
          setBusy('');
        }
      };

      /* ── small builders (no hooks) ── */

      const switchEl = (checked, disabled, onToggle, ariaLabel) => h(
        'button',
        {
          type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': ariaLabel,
          className: `dsh-rc-switch${checked ? ' is-on' : ''}`,
          disabled, onClick: onToggle,
        },
        h('span', { className: 'dsh-rc-switch-knob' }),
      );

      const renderNotice = () => {
        if (!notice) return null;
        const ok = notice.kind === 'ok';
        return h(
          'div',
          { className: `dsh-rc-notice${ok ? '' : ' is-err'}`, role: ok ? 'status' : 'alert' },
          h('span', { className: 'dsh-rc-notice-dot', 'aria-hidden': 'true' }),
          h('span', { className: 'dsh-rc-notice-text' }, notice.text),
          h('button', {
            type: 'button', className: 'dsh-rc-notice-close', 'aria-label': t('dismiss'), title: t('dismiss'),
            onClick: () => setNotice(null),
          }, '×'),
        );
      };

      const field = (id, label, control, help) => h(
        'div',
        { className: 'dsh-rc-field' },
        h('label', { className: 'dsh-rc-label', htmlFor: id }, label),
        control,
        help ? h('p', { className: 'dsh-rc-help' }, help) : null,
      );

      const renderEditor = () => {
        if (!editor) return null;
        const isRule = editor.kind === 'rule';
        const isDisabled = busy !== '';
        const headingKey = isRule
          ? (editor.id ? 'editor.editRule' : 'editor.newRule')
          : (editor.id ? 'editor.editCommand' : 'editor.newCommand');
        const editorInDirectory = typeof editor.scopeId === 'string' && editor.scopeId !== '' && editor.scopeId !== 'global';
        const enabledKey = isRule
          ? (editorInDirectory ? 'field.enabled.rule.dir' : 'field.enabledRule')
          : (editorInDirectory ? 'field.enabled.command.dir' : 'field.enabledCommand');
        const inputs = isRule
          ? [
              field('dsh-rc-rule-title', t('field.title'), h('input', {
                id: 'dsh-rc-rule-title', className: 'dsh-rc-input', type: 'text', autoComplete: 'off', autoFocus: true,
                value: editor.title, maxLength: 120, placeholder: t('field.titlePlaceholder'), disabled: isDisabled,
                onChange: (event) => updateEditor({ title: event.target.value }),
              })),
              field('dsh-rc-rule-body', t('field.body'), h('textarea', {
                id: 'dsh-rc-rule-body', className: 'dsh-rc-textarea', rows: 7,
                value: editor.body, placeholder: t('field.bodyPlaceholder'), disabled: isDisabled,
                onChange: (event) => updateEditor({ body: event.target.value }),
              })),
            ]
          : [
              field('dsh-rc-cmd-name', t('field.name'), h('div', { className: 'dsh-rc-name-wrap' },
                h('span', { className: 'dsh-rc-prefix', 'aria-hidden': 'true' }, '/'),
                h('input', {
                  id: 'dsh-rc-cmd-name', className: 'dsh-rc-input', type: 'text', autoComplete: 'off', spellCheck: false, autoFocus: true,
                  value: editor.name, maxLength: 49, placeholder: t('field.namePlaceholder'), disabled: isDisabled,
                  onChange: (event) => updateEditor({ name: event.target.value }),
                }),
              ), t('field.nameHelp')),
              field('dsh-rc-cmd-desc', t('field.description'), h('input', {
                id: 'dsh-rc-cmd-desc', className: 'dsh-rc-input', type: 'text', autoComplete: 'off',
                value: editor.description, maxLength: 160, placeholder: t('field.descriptionPlaceholder'), disabled: isDisabled,
                onChange: (event) => updateEditor({ description: event.target.value }),
              }), t('field.descriptionHelp')),
              field('dsh-rc-cmd-template', t('field.template'), h('textarea', {
                id: 'dsh-rc-cmd-template', className: 'dsh-rc-textarea is-code', rows: 8,
                value: editor.template, placeholder: t('field.templatePlaceholder'), disabled: isDisabled,
                onChange: (event) => updateEditor({ template: event.target.value }),
              }), t('field.templateHelp')),
            ];
        return h(
          'form',
          {
            className: 'dsh-rc-editor', onSubmit: submitEditor, 'aria-label': t(headingKey),
            onKeyDown: (event) => {
              if (event.key === 'Escape' && busy === '') {
                event.preventDefault();
                if (discardPrompt) setDiscardPrompt(null);
                else requestCloseEditor();
              }
            },
          },
          h('div', { className: 'dsh-rc-editor-head' },
            h('h2', { className: 'dsh-rc-editor-title' }, t(headingKey)),
            h('span', { className: 'dsh-rc-editor-hint' }, t('editor.escape')),
          ),
          formError ? h('div', { className: 'dsh-rc-form-error', role: 'alert' }, formError) : null,
          discardPrompt
            ? h('div', { className: 'dsh-rc-discard', role: 'alert' },
                h('span', { className: 'dsh-rc-discard-text' }, t('editor.discardPrompt')),
                h('div', { className: 'dsh-rc-discard-actions' },
                  h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-sm dsh-rc-btn-danger', onClick: confirmDiscard }, t('editor.discard')),
                  h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-sm', onClick: () => setDiscardPrompt(null) }, t('editor.keepEditing')),
                ),
              )
            : null,
          inputs,
          h('div', { className: 'dsh-rc-editor-row' },
            h('div', { className: 'dsh-rc-editor-enable' },
              switchEl(editor.enabled, isDisabled, () => updateEditor({ enabled: !editor.enabled }), t(enabledKey)),
              h('span', { onClick: () => { if (!isDisabled) updateEditor({ enabled: !editor.enabled }); } }, t(enabledKey)),
            ),
            h('div', { className: 'dsh-rc-editor-actions' },
              h('button', { type: 'button', className: 'dsh-rc-btn', disabled: isDisabled, onClick: requestCloseEditor }, t('editor.cancel')),
              h('button', { type: 'submit', className: 'dsh-rc-btn dsh-rc-btn-primary', disabled: isDisabled },
                busy === 'save' ? t('editor.saving') : t('editor.save')),
            ),
          ),
        );
      };

      const infoBlock = (kind) => {
        const isRule = kind === 'rule';
        const titleKey = isRule
          ? (isWorkspaceScope ? 'rules.info.title.dir' : 'rules.info.title')
          : (isWorkspaceScope ? 'commands.info.title.dir' : 'commands.info.title');
        const bodyKey = isRule
          ? (isWorkspaceScope ? 'rules.info.body.dir' : 'rules.info.body')
          : (isWorkspaceScope ? 'commands.info.body.dir' : 'commands.info.body');
        const titleParams = isWorkspaceScope
          ? (isRule
              ? { path: (view.files && view.files.agentsFile) || `${activeWorkspace.path}/AGENTS.md` }
              : { name: scopeDisplayName(workspaces, activeWorkspace) })
          : undefined;
        return h('div', { className: 'dsh-rc-info' },
          h('div', { className: 'dsh-rc-info-main' },
            h('div', { className: 'dsh-rc-info-icon' }, h(Glyph, { name: isRule ? 'doc' : 'terminal', size: 16 })),
            h('div', { className: 'dsh-rc-info-copy' },
              h('div', { className: 'dsh-rc-info-title' }, t(titleKey, titleParams)),
              h('div', { className: 'dsh-rc-info-text' }, t(bodyKey)),
            ),
          ),
          h('div', { className: 'dsh-rc-info-actions' },
            h('button', {
              type: 'button', className: 'dsh-rc-btn dsh-rc-btn-primary',
              disabled: busy !== '' || editor !== null || loading,
              onClick: isRule ? openNewRule : openNewCommand,
            }, h(Glyph, { name: 'plus', size: 14 }), t(isRule ? 'rules.new' : 'commands.new')),
          ),
        );
      };

      const renderEmpty = (kind) => {
        const isRule = kind === 'rule';
        const titleKey = isRule
          ? (isWorkspaceScope ? 'rules.empty.title.dir' : 'rules.empty.title')
          : (isWorkspaceScope ? 'commands.empty.title.dir' : 'commands.empty.title');
        const bodyKey = isRule
          ? (isWorkspaceScope ? 'rules.empty.body.dir' : 'rules.empty.body')
          : (isWorkspaceScope ? 'commands.empty.body.dir' : 'commands.empty.body');
        return h('div', { className: 'dsh-rc-empty' },
          h('div', { className: 'dsh-rc-empty-art' }, h(Glyph, { name: 'docTerminal', size: 26 })),
          h('div', { className: 'dsh-rc-empty-title' }, t(titleKey)),
          h('p', { className: 'dsh-rc-empty-body' }, t(bodyKey)),
          h('button', {
            type: 'button', className: 'dsh-rc-btn dsh-rc-btn-primary', disabled: busy !== '',
            onClick: isRule ? openNewRule : openNewCommand,
          }, t(isRule ? 'rules.empty.action' : 'commands.empty.action')),
        );
      };

      const renderActions = (kind, item, labelKey, ariaArgs) => {
        const confirming = confirmDelete && confirmDelete.kind === kind && confirmDelete.id === item.id;
        const isDisabled = busy !== '';
        if (confirming) {
          return h(React.Fragment, null,
            h('button', {
              type: 'button', className: 'dsh-rc-btn dsh-rc-btn-sm dsh-rc-btn-danger', disabled: isDisabled,
              'aria-label': t(kind === 'rule' ? 'aria.confirmDeleteRule' : 'aria.confirmDeleteCommand', ariaArgs.params),
              onClick: () => deleteItem(kind, item),
            }, t('action.confirmDelete')),
            h('button', {
              type: 'button', className: 'dsh-rc-btn dsh-rc-btn-sm', disabled: isDisabled,
              onClick: () => setConfirmDelete(null),
            }, t('action.cancel')),
          );
        }
        return h(React.Fragment, null,
          h('button', {
            type: 'button', className: 'dsh-rc-btn dsh-rc-btn-sm dsh-rc-btn-ghost', disabled: isDisabled,
            'aria-label': t(ariaArgs.editKey, ariaArgs.params),
            onClick: () => (kind === 'rule' ? openEditRule(item) : openEditCommand(item)),
          }, t('action.edit')),
          h('button', {
            type: 'button', className: 'dsh-rc-btn dsh-rc-btn-sm dsh-rc-btn-ghost', disabled: isDisabled,
            'aria-label': t(ariaArgs.deleteKey, ariaArgs.params),
            onClick: () => { setConfirmDelete({ kind, id: item.id }); setNotice(null); },
          }, t('action.delete')),
        );
        void labelKey;
      };

      const renderRuleItem = (rule) => {
        const confirming = confirmDelete && confirmDelete.kind === 'rule' && confirmDelete.id === rule.id;
        const source = rule.source && typeof rule.source === 'object' ? rule.source : null;
        const originText = source ? t('imports.origin', { tool: source.label || source.tool || '', path: source.path || '' }) : '';
        const reviewKey = source && !rule.enabled ? reviewKeyFor(source.reviewReason) : '';
        return h(
          'article',
          { key: rule.id, className: `dsh-rc-item${rule.enabled ? '' : ' is-off'}` },
          h('div', { className: 'dsh-rc-item-main' },
            h('div', { className: 'dsh-rc-item-top' },
              switchEl(rule.enabled, busy !== '', () => toggleItem('rule', rule, !rule.enabled), t('aria.ruleSwitch', { title: rule.title })),
              h('div', { className: 'dsh-rc-item-heading' },
                h('div', { className: 'dsh-rc-item-title' }, rule.title),
                h('div', { className: 'dsh-rc-item-meta' },
                  h('span', { className: `dsh-rc-status${rule.enabled ? ' is-on' : ''}` }, rule.enabled
                    ? t(isWorkspaceScope ? 'rules.status.on.dir' : 'rules.status.on')
                    : t('rules.status.off')),
                  originText !== '' ? h('span', { className: 'dsh-rc-origin' }, originText) : null,
                ),
              ),
            ),
            h('p', { className: `dsh-rc-item-body${rule.body ? '' : ' is-empty'}` }, rule.body || t('rules.noBody')),
            reviewKey !== '' ? h('p', { className: 'dsh-rc-import-note', role: 'note' }, t(reviewKey)) : null,
            confirming
              ? h('p', { className: 'dsh-rc-confirm-note', role: 'status' },
                  h('strong', { className: 'dsh-rc-confirm-title' }, t('confirm.deleteRule', { title: rule.title })),
                  h('span', { className: 'dsh-rc-confirm-note-text' }, t('confirm.deleteRule.note')),
                )
              : null,
          ),
          h('div', { className: 'dsh-rc-item-actions' },
            renderActions('rule', rule, 'rule', { editKey: 'aria.editRule', deleteKey: 'aria.deleteRule', params: { title: rule.title } }),
          ),
        );
      };

      const renderCommandItem = (command) => {
        const stateClass = !command.enabled ? '' : (command.registered ? ' is-on' : ' is-err');
        const stateLabel = !command.enabled
          ? t('commands.status.disabled')
          : (command.registered
              ? t(isWorkspaceScope ? 'commands.status.dir.active' : 'commands.status.active')
              : t('commands.status.error'));
        const registrationError = command.enabled && !command.registered ? (command.registrationError || '') : '';
        const confirming = confirmDelete && confirmDelete.kind === 'command' && confirmDelete.id === command.id;
        const source = command.source && typeof command.source === 'object' ? command.source : null;
        const originText = source ? t('imports.origin', { tool: source.label || source.tool || '', path: source.path || '' }) : '';
        const reviewKey = source && !command.enabled ? reviewKeyFor(source.reviewReason) : '';
        const description = typeof command.description === 'string' ? command.description.trim() : '';
        const descriptionKey = description.replace(/…$/u, '').trim();
        // Do not echo the template as a second description line when the summary was derived from it.
        const showDescription = description !== '' && !(command.template.trim().startsWith(descriptionKey));
        return h(
          'article',
          { key: command.id, className: `dsh-rc-item${command.enabled ? '' : ' is-off'}` },
          h('div', { className: 'dsh-rc-item-main' },
            h('div', { className: 'dsh-rc-item-top' },
              switchEl(command.enabled, busy !== '', () => toggleItem('command', command, !command.enabled), t('aria.commandSwitch', { name: command.name })),
              h('div', { className: 'dsh-rc-item-heading' },
                h('div', { className: 'dsh-rc-item-title dsh-rc-cmd-name' }, `/${command.name}`),
                h('div', { className: 'dsh-rc-item-meta' },
                  h('span', { className: `dsh-rc-status${stateClass}` }, stateLabel),
                  originText !== '' ? h('span', { className: 'dsh-rc-origin' }, originText) : null,
                ),
              ),
            ),
            showDescription ? h('p', { className: 'dsh-rc-item-body' }, description) : null,
            h('pre', { className: 'dsh-rc-snippet' }, command.template),
            registrationError ? h('div', { className: 'dsh-rc-inline-error', role: 'alert' }, t('commands.error.prefix') + registrationError) : null,
            reviewKey !== '' ? h('p', { className: 'dsh-rc-import-note', role: 'note' }, t(reviewKey)) : null,
            confirming
              ? h('p', { className: 'dsh-rc-confirm-note', role: 'status' },
                  h('strong', { className: 'dsh-rc-confirm-title' }, t('confirm.deleteCommand', { name: command.name })),
                  h('span', { className: 'dsh-rc-confirm-note-text' }, t('confirm.deleteCommand.note')),
                )
              : null,
          ),
          h('div', { className: 'dsh-rc-item-actions' },
            renderActions('command', command, 'command', { editKey: 'aria.editCommand', deleteKey: 'aria.deleteCommand', params: { name: command.name } }),
          ),
        );
      };

      const renderFileDetails = () => h(
        'details',
        { className: 'dsh-rc-file' },
        h('summary', null, t(view.agentsMd.exists ? 'rules.file.summary' : 'rules.file.summaryMissing', { size: view.agentsMd.exists ? formatBytes(view.agentsMd.size) : '' })),
        h('div', { className: 'dsh-rc-file-path' }, t('rules.file.path', { path: view.files.agentsFile })),
        h('p', { className: 'dsh-rc-file-note' }, t('rules.file.note')),
        h('p', { className: 'dsh-rc-file-note' }, t('rules.file.backups', {
          path: (view.files && view.files.backupDir) || '~/.dsh/rules-commands/backups',
          count: (data.limits && data.limits.backupKeep) || 20,
        })),
        view.agentsMd.exists
          ? h('pre', { className: 'dsh-rc-file-pre' }, view.agentsMd.content)
          : h('p', { className: 'dsh-rc-file-note' }, t('rules.file.notCreated')),
        view.agentsMd.exists && view.agentsMd.unmanagedText.trim() !== ''
          ? h('p', { className: 'dsh-rc-file-note' }, t('rules.file.unmanaged', { count: view.agentsMd.unmanagedText.length }))
          : null,
        view.agentsMd.contentTruncated ? h('p', { className: 'dsh-rc-file-note' }, t('rules.file.truncated')) : null,
      );

      const renderOtherCommands = () => {
        if (isWorkspaceScope) return null;
        const others = view.runtime && Array.isArray(view.runtime.otherCommands) ? view.runtime.otherCommands : [];
        if (others.length === 0) return null;
        return h('details', { className: 'dsh-rc-more' },
          h('summary', null, t('commands.other.title', { count: others.length })),
          h('p', { className: 'dsh-rc-file-note' }, t('commands.other.note')),
          h('div', { className: 'dsh-rc-other-list' },
            others.map((item) => h('div', { className: 'dsh-rc-other-row', key: item.name },
              h('code', { className: 'dsh-rc-other-name' }, `/${item.name}`),
              h('span', { className: 'dsh-rc-other-desc' }, item.description || ''),
            )),
          ),
        );
      };

      /** External rule/command sources of the current scope plus the latest scan summary. */
      const renderImports = (kind) => {
        const info = view.imports && typeof view.imports === 'object' ? view.imports : {};
        const allRecords = Array.isArray(info.records) ? info.records : [];
        const records = allRecords.filter((record) => record && record.kind === kind);
        const summary = info.summary && typeof info.summary === 'object' ? info.summary : null;
        const issues = summary && Array.isArray(summary.issues) ? summary.issues : [];
        const scanning = busy === 'scan';
        const titleKey = kind === 'rule' ? 'imports.title.rules' : 'imports.title.commands';
        const noteKey = kind === 'rule' ? 'imports.note.rules' : 'imports.note.commands';
        const renderRow = (record) => {
          const reasonKey = record.state === 'disabled' ? reviewKeyFor(record.reviewReason) : '';
          const stateName = record.state === 'native' || record.state === 'enabled' || record.state === 'removed'
            ? record.state
            : 'disabled';
          const stateKey = reasonKey !== '' ? 'imports.state.review' : `imports.state.${stateName}`;
          return h('div', { className: 'dsh-rc-import-row', key: record.key || `${record.path}-${record.targetLabel || ''}` },
            h('div', { className: 'dsh-rc-import-row-main' },
              h('div', { className: 'dsh-rc-import-row-top' },
                h('span', { className: 'dsh-rc-import-tool' }, record.toolLabel || record.tool || 'DSH'),
                h('code', { className: 'dsh-rc-import-path' }, record.path || ''),
              ),
              record.targetLabel ? h('div', { className: 'dsh-rc-import-target' }, t('imports.target', { target: record.targetLabel })) : null,
              reasonKey !== '' ? h('div', { className: 'dsh-rc-import-review' }, t(reasonKey)) : null,
            ),
            h('span', { className: `dsh-rc-import-state is-${stateName}${reasonKey !== '' ? ' is-review' : ''}` }, t(stateKey)),
          );
        };
        return h('details', { className: 'dsh-rc-more dsh-rc-imports' },
          h('summary', null, t(titleKey, { count: records.length })),
          h('p', { className: 'dsh-rc-file-note' }, t(noteKey)),
          h('div', { className: 'dsh-rc-import-tools' },
            h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-sm', disabled: busy !== '', onClick: scanImports },
              h(Glyph, { name: 'refresh', size: 13 }), scanning ? t('imports.scanning') : t('imports.scan')),
            summary ? h('span', { className: 'dsh-rc-import-summary' }, t('imports.summary', {
              rules: summary.importedRules || 0,
              commands: summary.importedCommands || 0,
              review: summary.review || 0,
              native: summary.native || 0,
              issues: issues.length,
            })) : null,
          ),
          info.loadProblem ? h('div', { className: 'dsh-rc-inline-error dsh-rc-import-error', role: 'alert' }, info.loadProblem) : null,
          records.length === 0
            ? h('p', { className: 'dsh-rc-file-note' }, t('imports.empty'))
            : h('div', { className: 'dsh-rc-other-list dsh-rc-import-list' }, records.map(renderRow)),
          issues.length > 0
            ? h('div', { className: 'dsh-rc-import-issues' },
                h('div', { className: 'dsh-rc-import-issues-title' }, t('imports.issues.title', { count: issues.length })),
                h('ul', null, issues.map((issue, index) => h('li', { key: `issue-${index}` },
                  `${issue && issue.path ? `${issue.path}：` : ''}${issue && issue.message ? issue.message : String(issue)}`,
                ))),
              )
            : null,
        );
      };

      const renderScopeBar = () => {
        const entries = [
          { key: 'global', label: t('scope.global'), snapshot: data, title: t('scope.global') },
          ...workspaces.map((workspace) => ({
            key: workspace.id,
            label: scopeDisplayName(workspaces, workspace),
            snapshot: workspace,
            title: workspace.path,
          })),
        ];
        return h('div', { className: 'dsh-rc-scopes', role: 'tablist', 'aria-label': t('scope.label') },
          entries.map((entry) => {
            const selected = entry.key === activeScopeId;
            const count = scopeCount(entry.snapshot, tab);
            const missing = entry.key !== 'global' && entry.snapshot && entry.snapshot.exists === false;
            return h('button', {
              key: `scope-${entry.key}`,
              type: 'button',
              role: 'tab',
              id: `dsh-rc-scope-tab-${entry.key}`,
              'aria-selected': selected,
              'aria-controls': 'dsh-rc-scope-panel',
              title: entry.title,
              className: `dsh-rc-scope${selected ? ' is-selected' : ''}${missing ? ' is-missing' : ''}`,
              disabled: busy !== '',
              onClick: () => requestSwitchScope(entry.key),
            },
              h(Glyph, { name: entry.key === 'global' ? 'entry' : 'folder', size: 14 }),
              h('span', { className: 'dsh-rc-scope-label' }, entry.label),
              count !== '' ? h('span', { className: 'dsh-rc-count' }, count) : null,
            );
          }),
        );
      };

      const renderScopeMeta = () => {
        if (!isWorkspaceScope) return null;
        const workspace = activeWorkspace;
        return h('div', { className: 'dsh-rc-scope-meta' },
          h('div', { className: 'dsh-rc-scope-path-row' },
            h('span', { className: 'dsh-rc-scope-meta-label' }, t('scope.current')),
            h('code', { className: 'dsh-rc-scope-path' }, workspace.path),
          ),
          workspace.exists === false
            ? h('div', { className: 'dsh-rc-notice is-err dsh-rc-scope-warning', role: 'alert' },
                h('span', { className: 'dsh-rc-notice-dot', 'aria-hidden': 'true' }),
                h('span', { className: 'dsh-rc-notice-text' }, t('scope.missing', { path: workspace.path })),
              )
            : null,
        );
      };

      /* ── assembled view ── */

      const header = h('header', { className: 'dsh-rc-head' },
        h('div', { className: 'dsh-rc-head-main' },
          h('div', { className: 'dsh-rc-eyebrow' }, t('page.eyebrow')),
          h('h1', { className: 'dsh-rc-title' }, t('page.title')),
          h('p', { className: 'dsh-rc-sub' }, t('page.subtitle')),
        ),
        h('div', { className: 'dsh-rc-head-actions' },
          h('button', { type: 'button', className: 'dsh-rc-btn', disabled: loading, onClick: () => load() },
            h(Glyph, { name: 'refresh', size: 14 }), loading ? t('refreshing') : t('refresh')),
        ),
      );

      if (!data) {
        const state = loading
          ? h('div', { className: 'dsh-rc-state', role: 'status' },
              h('div', { className: 'dsh-rc-spinner', 'aria-hidden': 'true' }),
              h('div', null, t('loading')),
            )
          : h('div', { className: 'dsh-rc-state is-error', role: 'alert' },
              h('div', { className: 'dsh-rc-state-title' }, t('load.error.title')),
              h('div', null, loadError || t('err.unknown')),
              h('button', { type: 'button', className: 'dsh-rc-btn', disabled: loading, onClick: () => load() }, t('retry')),
            );
        return h(React.Fragment, null,
          h('style', null, CSS),
          h('div', { className: 'dsh-rc-page' }, h('div', { className: 'dsh-rc-wrap' }, header, state)),
        );
      }

      const rules = Array.isArray(view.rules) ? view.rules : [];
      const commands = Array.isArray(view.commands) ? view.commands : [];

      // Top-level menu tabs (Rules / Commands) never show counts. Count pills
      // belong only to the scope sub-tabs below them (Global / each workspace).
      const renderTab = (key, label, iconName) => h('button', {
        type: 'button', role: 'tab', id: `dsh-rc-tab-${key}`, 'aria-selected': tab === key, 'aria-controls': 'dsh-rc-tabpanel',
        className: 'dsh-rc-tab', disabled: busy !== '', onClick: () => requestSwitchTab(key),
      }, h(Glyph, { name: iconName, size: 15 }), h('span', null, label));

      const tabs = h('div', { className: 'dsh-rc-tabs', role: 'tablist', 'aria-label': t('page.title') },
        renderTab('rules', t('tab.rules'), 'doc'),
        renderTab('commands', t('tab.commands'), 'terminal'),
      );

      const ruleEditing = editor && editor.kind === 'rule';
      const commandEditing = editor && editor.kind === 'command';
      const rulesPanel = h('section', { id: 'dsh-rc-tabpanel', role: 'tabpanel', 'aria-labelledby': 'dsh-rc-tab-rules' },
        infoBlock('rule'),
        view.agentsMd && view.agentsMd.markerError
          ? h('div', { className: 'dsh-rc-notice is-err', role: 'alert' },
              h('span', { className: 'dsh-rc-notice-dot', 'aria-hidden': 'true' }),
              h('span', { className: 'dsh-rc-notice-text' }, view.agentsMd.markerError))
          : null,
        ruleEditing
          ? renderEditor()
          : h(React.Fragment, null,
              rules.length === 0 ? renderEmpty('rule') : h('div', { className: 'dsh-rc-list' }, rules.map(renderRuleItem)),
              renderFileDetails(),
              renderImports('rule'),
            ),
      );

      const commandsPanel = h('section', { id: 'dsh-rc-tabpanel', role: 'tabpanel', 'aria-labelledby': 'dsh-rc-tab-commands' },
        infoBlock('command'),
        commandEditing
          ? renderEditor()
          : h(React.Fragment, null,
              commands.length === 0 ? renderEmpty('command') : h('div', { className: 'dsh-rc-list' }, commands.map(renderCommandItem)),
              renderOtherCommands(),
              renderImports('command'),
            ),
      );

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', { className: 'dsh-rc-page' },
          h('div', { className: 'dsh-rc-wrap' },
            header,
            tabs,
            renderNotice(),
            view.runtime && view.runtime.loadProblem
              ? h('div', { className: 'dsh-rc-notice is-err', role: 'alert' },
                  h('span', { className: 'dsh-rc-notice-dot', 'aria-hidden': 'true' }),
                  h('span', { className: 'dsh-rc-notice-text' }, view.runtime.loadProblem))
              : null,
            renderScopeBar(),
            renderScopeMeta(),
            h('div', { id: 'dsh-rc-scope-panel', role: 'tabpanel', 'aria-label': t('scope.label') },
              tab === 'rules' ? rulesPanel : commandsPanel,
            ),
          ),
        ),
      );
    }

    /* ─────────────────────────────── styles ─────────────────────────────── */

    const CSS = `
.dsh-rc-page,.dsh-rc-page *{box-sizing:border-box}
.dsh-rc-page{height:100%;min-height:0;overflow-y:auto;display:flex;flex-direction:column;padding:16px 20px 24px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px}
.dsh-rc-wrap{width:100%;max-width:1240px;margin:0 auto;padding:4px 2px 40px;display:flex;flex-direction:column;min-width:0}
.dsh-rc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:16px}
.dsh-rc-head-main{min-width:0}
.dsh-rc-eyebrow{font-size:13px;line-height:20px;letter-spacing:.04em;color:var(--dsw-alias-label-secondary);margin-bottom:6px}
.dsh-rc-title{margin:0 0 6px;font-size:26px;line-height:34px;font-weight:650;letter-spacing:-.01em;color:var(--dsw-alias-label-primary)}
.dsh-rc-sub{margin:0;max-width:700px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-head-actions{flex:none;display:flex;align-items:center;gap:8px;padding-top:20px}
.dsh-rc-btn{appearance:none;-webkit-appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:22px;font-weight:500;padding:7px 13px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;transition:background .12s ease,border-color .12s ease,opacity .12s ease}
.dsh-rc-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-secondary)}
.dsh-rc-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsh-rc-btn:disabled{opacity:.45;cursor:default}
.dsh-rc-btn-primary{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-primary);color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-rc-btn-primary:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-primary);opacity:1}
.dsh-rc-btn-sm{padding:4px 10px;font-size:13px;line-height:20px;border-radius:8px}
.dsh-rc-btn-ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
.dsh-rc-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:transparent;color:var(--dsw-alias-label-primary)}
.dsh-rc-btn-danger{color:var(--dsw-alias-state-error-primary)}
.dsh-rc-btn-danger:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-state-error-primary)}
.dsh-rc-tabs{display:flex;align-items:center;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l1);margin-bottom:16px}
.dsh-rc-tab{appearance:none;-webkit-appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:14px;line-height:22px;font-weight:500;padding:8px 12px 10px;cursor:pointer;display:inline-flex;align-items:center;gap:8px;position:relative;border-radius:8px 8px 0 0;transition:color .12s ease,background .12s ease}
.dsh-rc-tab:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}
.dsh-rc-tab[aria-selected="true"]{color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-rc-tab[aria-selected="true"]::after{content:"";position:absolute;left:12px;right:12px;bottom:-1px;height:2px;border-radius:2px;background:var(--dsw-alias-label-primary)}
.dsh-rc-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-rc-tab:disabled{opacity:.55;cursor:default}
.dsh-rc-count{font-size:12px;line-height:18px;min-width:20px;padding:0 7px;text-align:center;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-weight:500;font-variant-numeric:tabular-nums}
.dsh-rc-info{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:15px 16px;margin-bottom:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1)}
.dsh-rc-info-main{display:flex;align-items:flex-start;gap:12px;min-width:0}
.dsh-rc-info-icon{flex:none;width:28px;height:28px;border-radius:8px;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.dsh-rc-info-copy{min-width:0}
.dsh-rc-info-title{font-size:14px;line-height:21px;font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:3px}
.dsh-rc-info-text{font-size:13.5px;line-height:21px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-info-actions{flex:none;display:flex;align-items:center;gap:8px}
.dsh-rc-notice{display:flex;align-items:flex-start;gap:10px;padding:11px 12px 11px 14px;margin-bottom:16px;border:1px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-state-success-primary);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:14px;line-height:22px}
.dsh-rc-notice.is-err{border-left-color:var(--dsw-alias-state-error-primary)}
.dsh-rc-notice-dot{flex:none;width:7px;height:7px;border-radius:50%;margin-top:6.5px;background:var(--dsw-alias-state-success-primary)}
.dsh-rc-notice.is-err .dsh-rc-notice-dot{background:var(--dsw-alias-state-error-primary)}
.dsh-rc-notice-text{flex:1;min-width:0;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary)}
.dsh-rc-notice-close{flex:none;appearance:none;-webkit-appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:18px;line-height:22px;padding:0 2px;cursor:pointer;border-radius:4px}
.dsh-rc-notice-close:hover{color:var(--dsw-alias-label-primary)}
.dsh-rc-list{border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;margin-bottom:16px}
.dsh-rc-item{display:flex;align-items:flex-start;gap:16px;padding:16px 18px;transition:background .12s ease}
.dsh-rc-item+.dsh-rc-item{border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-rc-item:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-rc-item-main{flex:1;min-width:0}
.dsh-rc-item-top{display:flex;align-items:flex-start;gap:12px;min-width:0}
.dsh-rc-item-heading{flex:1;min-width:0}
.dsh-rc-item-title{font-size:15px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary);word-break:break-word}
.dsh-rc-item.is-off .dsh-rc-item-title{color:var(--dsw-alias-label-secondary)}
.dsh-rc-cmd-name{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:14px}
.dsh-rc-item-meta{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:3px;font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-item-body{margin:9px 0 0 46px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.dsh-rc-item-body.is-empty{font-style:italic;color:var(--dsw-alias-label-secondary)}
.dsh-rc-snippet{margin:9px 0 0 46px;padding:9px 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:13px;line-height:20px;white-space:pre-wrap;word-break:break-word;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.dsh-rc-item.is-off .dsh-rc-snippet{color:var(--dsw-alias-label-secondary)}
.dsh-rc-inline-error{margin:9px 0 0 46px;font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary);word-break:break-word}
.dsh-rc-confirm-note{margin:10px 0 0 46px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13.5px;line-height:21px;display:flex;flex-direction:column;gap:3px}
.dsh-rc-confirm-title{font-weight:600}
.dsh-rc-confirm-note-text{color:var(--dsw-alias-label-secondary);font-weight:400}
.dsh-rc-item-actions{flex:none;display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px}
.dsh-rc-status{display:inline-flex;align-items:center;gap:6px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-status::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}
.dsh-rc-status.is-on{color:var(--dsw-alias-label-primary)}
.dsh-rc-status.is-on::before{background:var(--dsw-alias-state-success-primary)}
.dsh-rc-status.is-err{color:var(--dsw-alias-state-error-primary)}
.dsh-rc-status.is-err::before{background:var(--dsw-alias-state-error-primary)}
.dsh-rc-switch{appearance:none;-webkit-appearance:none;flex:none;position:relative;width:34px;height:20px;margin-top:1px;padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);cursor:pointer;transition:background .15s ease,border-color .15s ease}
.dsh-rc-switch:hover:not(:disabled){border-color:var(--dsw-alias-label-secondary)}
.dsh-rc-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsh-rc-switch:disabled{opacity:.5;cursor:default}
.dsh-rc-switch.is-on{background:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dsh-rc-switch-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-primary);transition:transform .15s ease}
.dsh-rc-switch.is-on .dsh-rc-switch-knob{transform:translateX(14px)}
.dsh-rc-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:42px 24px 44px;margin-bottom:16px;border:1px dashed var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1)}
.dsh-rc-empty-art{width:52px;height:52px;margin-bottom:4px;border-radius:14px;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.dsh-rc-empty-title{font-size:16px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-rc-empty-body{margin:0 0 8px;max-width:480px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-editor{margin-bottom:16px;padding:18px 18px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1)}
.dsh-rc-editor-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:12px}
.dsh-rc-editor-title{margin:0;font-size:16px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-rc-editor-hint{font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dsh-rc-form-error{margin-bottom:12px;padding:8px 10px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:8px;color:var(--dsw-alias-state-error-primary);font-size:13.5px;line-height:21px;white-space:pre-wrap;word-break:break-word}
.dsh-rc-discard{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:13px;padding:10px 12px;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13.5px;line-height:21px}
.dsh-rc-discard-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-rc-field{display:flex;flex-direction:column;gap:5px;margin-bottom:12px}
.dsh-rc-label{font-size:13px;line-height:19px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-rc-input,.dsh-rc-textarea{width:100%;margin:0;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:14px;line-height:22px;padding:9px 11px;outline:none;transition:border-color .12s ease}
.dsh-rc-input:focus,.dsh-rc-textarea:focus{border-color:var(--dsw-alias-brand-primary);outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dsh-rc-input::placeholder,.dsh-rc-textarea::placeholder{color:var(--dsw-alias-label-secondary);opacity:.9}
.dsh-rc-input:disabled,.dsh-rc-textarea:disabled{opacity:.55}
.dsh-rc-textarea{resize:vertical;min-height:96px}
.dsh-rc-textarea.is-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:13px;line-height:20px}
.dsh-rc-help{margin:0;font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-name-wrap{display:flex;align-items:stretch}
.dsh-rc-prefix{display:inline-flex;align-items:center;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-right:0;border-radius:9px 0 0 9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:14px}
.dsh-rc-name-wrap .dsh-rc-input{border-radius:0 9px 9px 0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace}
.dsh-rc-editor-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-top:4px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-rc-editor-enable{display:inline-flex;align-items:center;gap:8px;font-size:13.5px;line-height:21px;color:var(--dsw-alias-label-primary);cursor:pointer}
.dsh-rc-editor-actions{display:flex;align-items:center;gap:8px;margin-left:auto}
.dsh-rc-file,.dsh-rc-more{margin-top:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:0 14px}
.dsh-rc-file summary,.dsh-rc-more summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:8px;padding:12px 0;font-size:13.5px;line-height:21px;color:var(--dsw-alias-label-secondary);user-select:none}
.dsh-rc-file summary::-webkit-details-marker,.dsh-rc-more summary::-webkit-details-marker{display:none}
.dsh-rc-file summary::before,.dsh-rc-more summary::before{content:"▸";display:inline-block;font-size:12px;line-height:1;color:var(--dsw-alias-label-secondary);transition:transform .12s ease}
.dsh-rc-file[open] summary::before,.dsh-rc-more[open] summary::before{transform:rotate(90deg)}
.dsh-rc-file summary:hover,.dsh-rc-more summary:hover{color:var(--dsw-alias-label-primary)}
.dsh-rc-file summary:focus-visible,.dsh-rc-more summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;border-radius:4px}
.dsh-rc-file-path{margin-bottom:8px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);word-break:break-all}
.dsh-rc-file-note{margin:0 0 8px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-file-pre{margin:0 0 12px;padding:10px 12px;max-height:340px;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:13px;line-height:20px;white-space:pre-wrap;word-break:break-word}
.dsh-rc-more{padding-bottom:12px}
.dsh-rc-other-list{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-layer-2)}
.dsh-rc-other-row{display:flex;align-items:baseline;gap:12px;padding:7px 10px;min-width:0}
.dsh-rc-other-row+.dsh-rc-other-row{border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-rc-other-name{flex:none;color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:13px;line-height:20px}
.dsh-rc-other-desc{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.dsh-rc-state{display:flex;flex-direction:column;align-items:center;gap:8px;padding:52px 20px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-1);font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary);text-align:center}
.dsh-rc-state.is-error{border-color:var(--dsw-alias-state-error-primary)}
.dsh-rc-state-title{font-size:15px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-rc-state.is-error .dsh-rc-state-title{color:var(--dsw-alias-state-error-primary)}
.dsh-rc-spinner{width:22px;height:22px;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-label-secondary);border-radius:50%;animation:dsh-rc-spin .8s linear infinite}
@keyframes dsh-rc-spin{to{transform:rotate(360deg)}}
.dsh-rc-scopes{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:0}
.dsh-rc-scope{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;gap:7px;max-width:340px;padding:6px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:13.5px;line-height:20px;font-weight:500;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}
.dsh-rc-scope:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.dsh-rc-scope.is-selected{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);font-weight:600}
.dsh-rc-scope:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsh-rc-scope:disabled{opacity:.55;cursor:default}
.dsh-rc-scope.is-missing{border-style:dashed;color:var(--dsw-alias-state-error-primary)}
.dsh-rc-scope-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-rc-scope-meta{display:flex;flex-direction:column;gap:8px;margin:0 0 14px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.dsh-rc-scope-path-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.dsh-rc-scope-meta-label{flex:none;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-scope-path{flex:1;min-width:120px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);word-break:break-all}
.dsh-rc-scope-warning{margin:0}
.dsh-rc-origin{font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-secondary);word-break:break-word}
.dsh-rc-import-note{margin:9px 0 0 46px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);word-break:break-word}
.dsh-rc-imports{padding-bottom:12px}
.dsh-rc-import-tools{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin:0 0 10px}
.dsh-rc-import-summary{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dsh-rc-import-error{margin:0 0 10px}
.dsh-rc-import-list{background:var(--dsw-alias-bg-layer-1)}
.dsh-rc-import-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:9px 10px;min-width:0}
.dsh-rc-import-row+.dsh-rc-import-row{border-top:1px solid var(--dsw-alias-border-l1)}
.dsh-rc-import-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.dsh-rc-import-row-top{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px;min-width:0}
.dsh-rc-import-tool{flex:none;font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-rc-import-path{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:12.5px;line-height:20px;color:var(--dsw-alias-label-secondary);word-break:break-all}
.dsh-rc-import-target{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);word-break:break-word}
.dsh-rc-import-review{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);word-break:break-word}
.dsh-rc-import-state{flex:none;max-width:280px;font-size:12.5px;line-height:19px;padding:2px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);white-space:normal;text-align:center}
.dsh-rc-import-state.is-enabled{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-primary)}
.dsh-rc-import-state.is-review{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.dsh-rc-import-state.is-native{border-style:dashed}
.dsh-rc-import-state.is-removed{color:var(--dsw-alias-label-secondary)}
.dsh-rc-import-issues{margin-top:10px;font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary)}
.dsh-rc-import-issues-title{font-weight:600;margin-bottom:4px}
.dsh-rc-import-issues ul{margin:0;padding-left:18px}
@media (max-width:680px){
  .dsh-rc-page{padding:12px 12px 20px}
  .dsh-rc-head{flex-direction:column;gap:8px}
  .dsh-rc-head-actions{padding-top:0}
  .dsh-rc-info{flex-direction:column}
  .dsh-rc-info-actions{align-self:flex-start}
  .dsh-rc-item{flex-direction:column;gap:10px}
  .dsh-rc-item-body,.dsh-rc-snippet,.dsh-rc-inline-error,.dsh-rc-confirm-note,.dsh-rc-import-note{margin-left:0}
  .dsh-rc-item-actions{justify-content:flex-start}
  .dsh-rc-scope{max-width:100%}
  .dsh-rc-import-row{flex-direction:column;gap:6px}
}
@media (prefers-reduced-motion:reduce){
  .dsh-rc-spinner{animation:none}
  .dsh-rc-btn,.dsh-rc-tab,.dsh-rc-scope,.dsh-rc-switch,.dsh-rc-switch-knob,.dsh-rc-item{transition:none}
}
`;

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register(
          {
            name: 'main',
            key: PANEL_ID,
            label: () => translate(ctx, 'entry.label'),
            inject: () => ({ clientContext: ctx }),
          },
          RulesCommandsPage,
        ));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 6,
            label: () => translate(ctx, 'entry.label'),
          },
          EntryIcon,
        ));
      },
    };
  },
});
