# 规则与命令

`dsh-rules-commands` 是一个独立的 DeepSeek Harness 插件：在左侧全局面板中提供「规则与命令」页面，用来管理 **全局规则（Rules）** 和 **自定义 /命令（Commands）**。

它只依赖 DeepSeek Harness 本体提供的官方能力（`commands`、`webServer`、`slots` 等），**不依赖任何其他第三方插件**，可以单独安装和使用。

> 版本 0.1.0 · 面向 DeepSeek Harness `0.3.0-rc.3`（`engines.dsh: ^0.3.0-rc.3`）的 Desktop / Web GUI · 界面语言：简体中文 / English。

## 界面与入口

- 左侧栏全局面板中的 **「规则与命令」**（英文界面为 `Rules & Commands`）；点击后在中栏打开同名页面，含 **规则** 与 **命令** 两个标签页。
- 页面通过 DSH 官方的 `sidebar.panellist`（全局面板入口）与 `main`（中栏页面）槽位注册，使用宿主主题令牌（`--dsw-alias-*`）跟随明暗主题；不修改其他插件，也不复用其他插件的私有类名或 DOM。
- 页面的标签、按钮、提示与标题跟随 DSH 的界面语言（简体中文 / English）；服务端返回的校验与操作错误目前为中文。
- 标签上的计数是「启用（命令为已注册）数 / 总数」。
- 编辑时列表会让位给表单并自动聚焦第一个字段；有未保存修改时，点取消、按 Esc 或切换标签会先显示行内「放弃更改 / 继续编辑」确认。删除前会在卡片内写明对象与后果。

## 规则（Rules）

- 规则库保存在 `~/.dsh/rules-commands/rules.json`；每条规则有标题、正文和启用状态。
- 启用的规则会写入 `~/.dsh/AGENTS.md` 中一个有明确起止标记的**托管区块**（标记为 `<!-- dsh-rules-commands:begin -->` 与 `<!-- dsh-rules-commands:end -->`）；禁用或删除规则会同步更新该区块。禁用只移出 `AGENTS.md`，内容仍保留在规则库；删除则从规则库与 `AGENTS.md` 一起移除。
- **`AGENTS.md` 中托管区块之外的内容逐字保留**：已有的手写规则不会被重写或移动。文件不存在时首次保存会自动创建；文件存在但还没有托管区块时，区块追加在末尾。
- 如果 `AGENTS.md` 中的托管标记不完整或出现多组，面板会拒绝写入并显示错误，不会猜测或覆盖可疑文件。手工修复标记后即可继续。
- 每次写入 `AGENTS.md` 前，原文件会自动备份到 `~/.dsh/rules-commands/backups/AGENTS.md-<时间戳>-<随机>.bak`，只保留最近 20 份。
- 目前没有一键恢复界面：需要时把 `backups/` 中对应的备份文件手工复制回 `AGENTS.md`。删除一条规则前，当前 `AGENTS.md`（包含该规则）会先进入备份目录，可在那里找回；删除命令不产生备份。
- 写入是原子的（同目录临时文件 + 重命名）；写 `AGENTS.md` 失败时会回滚数据文件。
- 面板底部「查看 AGENTS.md 原文」可以展开只读预览，确认实际写入内容。
- DSH 的 `dsh-agent-instructions` 在每轮对话开始前重新探测用户全局指令文件，检测到变化时把 `replace` 上下文注入下一轮。因此保存规则后，通常**下一轮对话生效**（无需重启宿主）；若当前 agent preset 没有 `dsh-agent-instructions`（例如 Minimal），全局规则不会被加载。

## 命令（Commands）

- 命令库保存在 `~/.dsh/rules-commands/commands.json`。启用一条命令后，它会通过 DSH 官方 `ctx.commands.register()` 注册为**全局斜杠命令**；禁用或删除时注销。禁用会保留命令内容，重新启用即可恢复。
- 在输入框输入 `/名字` 即可触发：展开后的模板会作为一条普通用户消息（带唯一 `id`、`role: 'user'`、`source: { kind: 'user' }`）通过 `agent.followup()` 发给**当前会话**的 AI。
- 命令名规则：全小写、以字母开头，只能包含 `a-z`、`0-9`、`-`、`_`，最长 48 个字符（输入时开头的 `/` 会自动去掉）。
- 模板占位符：
  - `$ARGUMENTS`：命令后面的全部文本（保留内部空格与换行）。
  - `$1`…`$9`：按空白分隔的位置参数，例如 `/compare rust go` 中 `$1` 为 `rust`、`$2` 为 `go`。
  - 模板**不含**占位符：有参数时把参数追加到模板末尾（换行分隔），无参数时只发送模板。
  - 模板**含**占位符但调用时没有提供所需参数：返回用法错误，**不发送**残缺提示词，也不会追加到模板里凑数。
- 「说明」留空时自动取模板第一行（去掉开头的 Markdown 标记与参数占位符，最多 72 个字符）作为 `/` 菜单里的一行简介。卡片上若该说明只是模板开头的重复，就不再单独显示。
- 若命令名已被 DSH 内置命令、其他插件或另一条自定义命令占用：保存/启用会被拒绝并显示冲突原因；注册时才发现失败的情况会回滚数据，不会留下未生效的幽灵条目。
- 页面底部的「其他已注册命令」只读列出 DSH 与其他插件当前提供的全局命令，便于避免重名。

## 数据、权限与安全

| 项目 | 位置 / 说明 |
| --- | --- |
| 规则库 | `~/.dsh/rules-commands/rules.json` |
| 命令库 | `~/.dsh/rules-commands/commands.json` |
| 自动备份 | `~/.dsh/rules-commands/backups/`（最近 20 份） |
| 规则生效文件 | `~/.dsh/AGENTS.md`（只维护托管区块；区块外内容保留） |
| 通信接口 | `/dsh-rules-commands/api/*`，由 DSH `webServer` 注册为 `auth: 'required'` 的同源认证路由 |

- 客户端只通过同源 `fetch` 调用上述接口；POST 另外拒绝跨源 `Origin` / `cross-site` 请求。请求体上限 512 KB，超大、畸形 JSON、错误方法均返回明确的 JSON 错误。
- 插件不需要任何凭据、环境变量密钥或外部网络服务；不会执行系统命令或子进程。
- 规则与命令属于本机用户数据：宿主进程能读取 `AGENTS.md`，模型会在后续对话中看到已启用的规则；命令模板只在被触发时作为用户消息进入当前会话。请不要在规则或命令模板里放密码等敏感信息。
- 最高风险面是 `~/.dsh/AGENTS.md` 的写入；已通过托管区块、写入前备份、标记异常拒绝与写失败回滚控制。仍建议不要同时用其他工具编辑同一份文件。

## 兼容性与限制（首版）

- 只管理**全局规则**（`~/.dsh/AGENTS.md`）与**全局命令**；不管理项目级 `AGENTS.md` / `CLAUDE.md`、`~/.agents/AGENTS.md`、Claude Code 的 `.claude/commands`、其他规则库或技能。
- 规则只是**指令文本**：本插件不是规则执行引擎，不会拦截工具调用或强制审计。规则的强制类能力需要另配规则引擎。
- `~/.dsh/AGENTS.md` 只支持本插件的一组托管标记；不提供拖拽排序、导入导出或从已有 `AGENTS.md` 自动导入普通章节（托管区块外的既有内容会保留并被显示）。
- 模板参数只按空白分词，不支持引号分组；不处理 `$$` 转义；只支持 `$1…$9`，不支持 `$10` 及以上的位置参数。
- 命令改名后会注销旧名字并注册新名字；旧名字不能保留为别名。
- 不提供一键备份恢复界面（恢复规则需手工复制备份文件）；删除命令不产生备份且不可撤销。
- 接口与槽位契约按 DSH `0.3.0-rc.3` 的类型和运行期内省实现；升级 DSH 大版本前请重新验证。

## 安装与卸载

本目录本身就是一个 DSH bundle（`package.json` 的 `dsh.bundle.patch` + `dsh.client`）。

- **当前本地安装**：在 DSH 的插件管理里选择从本地插件目录添加本目录；或在可用的 DSH CLI 环境中执行 `dsh plugin --profile desktop add <本目录的绝对路径>`。
- 发布到 npm 后，也可以直接安装包名：`dsh plugin --profile <profile> add dsh-rules-commands`。
- 安装后按宿主提示启用或重启；入口出现在左侧栏全局面板的「规则与命令」。若浏览器页面未自动加载，完全退出 DSH 后重新打开。
- **卸载**：在插件页禁用或移除 `dsh-rules-commands`，或执行 `dsh plugin --profile desktop remove dsh-rules-commands`。卸载**不会**删除 `~/.dsh/AGENTS.md`、规则/命令数据或备份；需要时请自行清理（连同已写入 `AGENTS.md` 的托管区块）。

## 开发与测试

纯 ESM，无构建步骤、无第三方依赖；Host 仅用 Node 内置模块，Client 只 `require('react')` 并以 `window.__ModuleLoader__.load()` 注册。

```sh
# 需要 Node.js >= 22
node test/core.test.mjs
node test/host.test.mjs
node test/client.test.mjs
```

- `test/core.test.mjs`：规则托管区块、区块外内容保留、备份与修剪、标记异常拒绝、模板展开、校验、损坏文件保护、原子写。
- `test/host.test.mjs`：用模拟 `ctx` 验证命令注册/注销与 `agent.followup()` 投递，以及 HTTP API 全流程、冲突与回滚、跨源/超大/畸形请求保护。
- `test/client.test.mjs`：在 `node:vm` 中用轻量 React 替身验证模块加载、槽位注册、语言切换、加载/空/列表/编辑/错误视图与仅使用公开主题令牌的约束。

> 测试文件不依赖 DSH 运行时；Host 集成测试使用的是对 `ctx.commands`、`ctx.webServer` 的模拟替身。

## 目录结构

```
dsh-rules-commands/
├── package.json          清单、bundle patch 与 client 注册
├── cordis.patch.yml      插入 rules-commands 行
├── index.js              Host 入口：全局命令注册、规则落盘、HTTP API
├── lib/core.js           纯逻辑：规则/命令存储、托管区块、备份、模板展开
├── lib/client.js         客户端：侧栏入口 +「规则与命令」页面
├── locale/zh.json        插件页显示标题/说明（中文）
├── locale/en.json        插件页显示标题/说明（英文）
├── icon.svg              原创图标
├── LICENSE               MIT
└── test/                 三套 node:test 测试
```

## 许可

MIT。本插件独立编写，不依赖也不包含其他第三方插件的代码。
