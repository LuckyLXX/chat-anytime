# Pi 仓库发布更新日报

- 目标仓库：https://github.com/earendil-works/pi
- 正文按日期分节追加（纯 Markdown，供后续比对）。
- 文件**最后一行的状态行**记录「上次已报告的版本」，格式：`日期 | tag | 发布时间`；无更新时写作 `日期 | tag | 无更新（沿用上次发布时间）`。

---

## 2026-10-06 · v1.0.4（首次运行，建立基线）

**✨ 新功能**

- `--tools` 与 `--exclude-tools` 支持 `*` 通配模式，例如 `--tools read,codemode,'mcp__radius__*'` 只保留某个 MCP 服务器的工具。
- 新增 `--no-mcp`，可在单次运行中关闭内置 MCP 支持。
- `--tools` 默认保留 MCP 工具，除非条目以 `mcp__` 开头。
- codemode：`tools.read()` 读取图片文件时返回 image block，可交给 `image()` 显示。

**🐛 修复**

- MCP OAuth 在采用 OpenID Connect 客户端注册的服务器（如 `mcp.modem.dev`）上因 `invalid_redirect_uri` 登录失败；pi 现以 native client 注册。
- MCP 会话关闭时若服务器仍在连接会提前返回，导致传输层一直挂到服务器应答或超时。
- `--tools` 误删 MCP 工具，使 `pi --tools codemode` 完全没有 MCP 服务器可用。
- system prompt 规则与 skills 提示不再点名被 `prepareLoadout` 隐藏的工具；`ToolLoadout` 新增 `getPromptGuidelines()`。
- Bedrock 在 HTTP/2 连接卡死后报 `The pending stream has been canceled` 的请求不再自动重试。
- codemode 脚本篡改内置对象（如 `Array.prototype.toJSON = ...`）导致 pi 崩溃、工具调用不结算；脚本运行前会冻结内置对象。
- 围栏代码块中的多行字符串与注释从第二行起丢失语法高亮颜色。

**⚠️ 破坏性变更**：无。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.0.4 ｜ 共 1 个新版本（首次运行）

---

## 2026-10-12 · v1.1.0（较上次已报告版本 v1.0.4 的增量）

**✨ 新功能**

- `--tools` 支持 `+name` / `-name` 条目，在默认工具选择上增减而非整体替换，例如 `pi -t +codemode,-write`。
- 程序状态上报（OSC 7501）：支持的终端与 agent 仪表盘可看到 Pi 正在工作、被对话框或登录阻塞、已完成或失败；`PI_PROGRAM_STATUS=1|0` 可覆盖自动检测。
- 新增 Claude Haiku 5.5（`anthropic/claude-haiku-5-5`），自适应思考最高 `xhigh`/`max`，Bedrock 上支持 prompt caching。
- 新增 GPT-6 Luna 作为 Decisions API 分类器模型（走 `OPENAI_API_KEY`）；codemode 的 `models.classify()` 新增 `images`，可交给支持图像的分类器判断。
- llama.cpp 0.6.0+ 服务的决策模型（Julia-1、Laya、Kev、lev、OpenJev）经 `/v1/systemone` 原生作为分类器。
- `agent_settled` 会话/扩展/JSON 事件新增 `aborted`，可区分取消与正常结束；工具渲染上下文与 `tool_execution_end` 扩展事件新增 `durationMs`，渲染上下文新增 `outputPad`。

**🐛 修复**

- MCP OAuth 登录现在每一步都能用 Esc 取消，会话关闭会中止进行中的登录，对授权服务器的请求 15 秒超时；关闭时不再为即将过期的 token 刷新白等 15 秒；`/mcp` 不再等所有服务器连上才打开，启停/重连期间保持可用。
- Bash 与 PowerShell 结果重载会话后丢失 `Took`、实时 `Took` 含挂钟步骤，现统一为记录的执行时间；托管安装不再堆积每个旧版本，`pi update` 只保留新版本及其更新来源版本。
- 独立二进制不再从启动目录加载 `.env`、`.env.local`、`.env.development`；`models.json` 的模型 `headers` 现在能覆盖 Codex 请求的 `originator` 与 `User-Agent`。
- Bedrock 上的 OpenAI 模型不再忽略 thinking level 而固定用 Bedrock 默认 reasoning effort；Anthropic 浏览器登录在 53692 端口被占用/保留时回退到空闲 loopback 端口；`server_busy` / `servers are currently busy` 与 Mistral 的 `finish_reason: "error"` 现在会重试。
- codemode：描述中 `searchTools()`、`describeTool()`、`describeNamespace()` 标注为 async（此前模型把未 await 的 promise 序列化成 `{}`）；多段输出不再粘连，多个文本项以 `==> text N/M <==` 开头，`console` 调用归入单个 `<console_output>` 块。
- Node 24.19+/26.x 下 `node --watch` 时图片被误报「could not be resized」丢弃；Termux 粘贴无效与复制失败缺 Termux:API 提示；`!` 与 RPC `bash` 输出残留颜色码碎片；全屏文本选择在会话切换/转录重建后残留；含 prompt 长度分档计费的模型（Claude Haiku 5.5、Gemini 3.1 Pro、GPT-5.4 等）会话成本低估；被组织 owner 禁用的 Radius 模型仍被列出；Herdr 中 Markdown 链接不可点击。

**⚠️ 破坏性变更**

- 无标注的 breaking change。行为变更一处：llama.cpp 决策模型在 `/v1/systemone` 下仅列为分类器，不再出现在 chat 模型列表中。

**📝 文档与杂项**

- `outputPad` 现在也作用于 `!` 命令输出、工具输出与摘要块；`pi mcp login --timeout` 改为限制整个登录过程（含对授权服务器的请求），不再只限制等待浏览器。
- 上下文上限相关失败减少：计算输出上限时按 3.5 字符/token（原 4）估算输入。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.1.0 ｜ 共 1 个新版本

---
2026-10-12 | v1.1.0 | 2026-10-07T22:26:31Z

## 2026-10-15 · v1.2.0（较上次已报告版本 v1.1.0 的增量）

**✨ 新功能**

- Per-key OpenRouter 模型列表：带 OpenRouter key 时只列出该 key 可用的 chat 模型，含该 key 的 context size、max output 与价格，以及 `models.json` 中配置的 guardrails 与 regional endpoints；列表会保存、离线可用。
- 发布配置 schema：`settings.json`、`models.json`、keybindings、themes 均可用 `$schema` 指向 `https://pi.dev/schemas/*.schema.json`，获得编辑器校验与补全。
- `PI_CLIPBOARD_OSC52=1`：本地剪贴板写入后再用 OSC 52 发送一次，多路复用器跨机接入、远端 IDE daemon 等无法探测远程会话时也能把复制内容送到远端剪贴板。
- codemode：工具声明的属性注释上以 `@` 标签展示输入约束（integer、minimum/maximum、length、pattern、default），脚本无需依赖描述重复；codemode 行显示脚本已用时间与完成后的总耗时。
- `before_agent_start` 现在也作用于 `pi.sendMessage(..., { triggerTurn: true })` 触发的运行。
- 工具定义新增 `reachesTools`（声明一次调用可能触及哪些工具，MCP 扩展据此等待所需服务器）；工具命名空间新增 `aliases`，供 codemode 的 `describeNamespace()` 与 `searchTools()` 的 `namespace` 选项匹配。
- `showHardwareCursor` 设置改为只使用终端光标，不再同时绘制 Pi 的反色光标。

**🐛 修复**

- codemode 忽略不在脚本首行的 `// @options:`，导致请求的 `timeout_ms` 不生效；现在脚本运行前直接报错。
- Mistral 流在请求超时后被中途中断（如长思考期间）；超时现在只作用于等待响应头。
- git worktree 嵌套在主仓库内时，符号链接的 `AGENTS.md` 导致项目上下文文件完全不加载。
- 大量 `text()` 调用的 codemode 脚本结束后阻塞进程数秒到数分钟（输出拼接为二次复杂度）。
- print mode（`-p`）在最终回复被模型输出上限截断时静默退出 0；现在打印部分文本、向 stderr 写警告并以 1 退出。
- `extensions`、`skills`、`prompts`、`themes` 设置的 `!pattern`、`+path`、`-path` 条目不展开 `~`，如 `!~/skills/pdf` 匹配不到任何东西。
- 带 resources 的 MCP 服务器在列完所有 resource 前注册不了工具；Pi 连接时不再列举 resources，`/mcp` 与 `pi mcp list` 改为标记该服务器提供 resources。
- Windows 上前一个锁目录仍在删除时读写 `auth.json` 报 `EPERM`；现在先短暂重试再报错。
- OpenRouter 路由模型（如 `openrouter/auto`）显示 -$1,000,000/1M tokens 的成本；负占位价格归 0。
- Anthropic 请求因 strict tool set 被拒（语法体积、工具数或 union 限制）而失败；现在用非 strict 的优先工具重试一次。
- "The upstream provider returned an error" 未按瞬时 provider 错误重试。
- 聚焦的全屏浮层挡住转录区的鼠标滚轮滚动。
- 终端颜色回复碎片把 hex 值泄漏进 prompt 并打开外部编辑器。
- Herdr 内联图片自 1.1.0 起不渲染。
- 键位名称含 shift 符号（如 `+`、`ctrl++`）在 Kitty 键盘协议或 modifyOtherKeys 下不匹配。
- 自定义编辑器中的 compaction 状态指示器使用默认 muted 颜色，未像工作指示器那样跟随编辑器边框或 thinking-level 颜色。
- MCP OAuth 刷新期间被取消或超时的工具调用，在刷新完成后仍被发送给服务器。
- MCP OAuth 登录接受带 `iss` 参数但无法校验（未发现授权服务器元数据）的授权响应；现在以 issuer mismatch 失败。
- Node 24/26 下 `node --watch` 运行时 codemode 报 bridge broken 错误。
- MCP 服务器返回非对象 structured content（数组、`null` 或原始值，MCP 2026-07-28 允许）时工具调用失败。

**⚠️ 破坏性变更**

- 发布生成的配置 schema 于 `https://pi.dev/schemas/*.schema.json`；theme schema 移到 `https://pi.dev/schemas/theme.schema.json`，且启动时加载的主题现在与后续 reload 走相同 schema 校验。需更新 theme 的 `$schema` 引用、在 `vars` 下定义可复用颜色、移除不支持的元数据。
- `before_agent_start` 现在也对空闲时由 `pi.sendMessage(..., { triggerTurn: true })` 触发的运行触发；`BeforeAgentStartEvent` 变为按 `messageType` 的 union——`"user"` 事件带 `prompt` 与 `images`，`"custom"` 事件带起始 `message` 且无 `prompt`。只应处理用户提示的 handler 必须检查 `event.messageType === "user"`。
- 运行启动期间会话即计为忙（含 `before_agent_start` handler 执行中）：`ctx.isIdle()` 为 false，`pi.sendMessage()` 排队进正在启动的运行而非另起一次并报 "Agent is already processing"，`pi.sendUserMessage()` 必须带 `deliverAs`，此时请求的中止会在运行启动后生效。
- `pi mcp list --json` 对有 resources 的服务器改为报告 `resources: true`，不再输出 `resources` 与 `resourceTemplates` 计数。

**📝 文档与杂项**

- `serializeConversation()`（compaction、分支摘要、bug report）省略 thinking blocks，避免摘要请求比其所摘要的上下文更大而失败。
- codemode 对 MCP 工具的声明改为写明结果类型（`content`、`structuredContent`、`isError`），不再引用未定义的 `CallToolResult<T>`；codemode 描述不再包含共享 MCP 类型。
- 移除未发布的实验性 server/client/plugin 栈（`src/experimental`、`src/cli/experimental`）及其仅源码的 `./client`、`./experimental/plugin` 导出；`@earendil-works/pi-client`、`@earendil-works/pi-protocol`、`@earendil-works/pi-server` 包随之删除、不再发布。
- 移除对 `@earendil-works/chord` 的依赖。
- `pi mcp login --help` 与 CLI 文档此前把 `--timeout` 写成只限制等待浏览器，实际限制整个登录过程，文档已更正。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.2.0 ｜ 共 1 个新版本

---
2026-10-15 | v1.2.0 | 2026-10-12T23:03:53Z

## 2026-10-19 · v1.3.0（较上次已报告版本 v1.2.0 的增量）

**✨ 新功能**

- 新增 `sessionShareDestination` 设置，`/share` 上传目标可选 `auto`、`gist`、`radius`。
- OpenAI GPT-6（API key）在会话中切换 thinking level 不再破坏 prompt cache。
- 切换模型时丢弃此前模型产生的 thinking blocks，而不再作为纯文本发给新模型，避免新模型把旧推理当成自己的回复。
- 恢复的会话保留会话中激活的工具，`--tools +name`/`-name` 叠加在它们之上（除非用 `--tools`、`--no-tools`、`--no-builtin-tools` 显式指定）。

**🐛 修复**

- `kimi-coding` 改用官方 Kimi Code 客户端所用的 OpenAI Chat Completions 协议（`https://api.kimi.com/coding/v1`），会话中途新增工具不再使 prompt cache 失效。
- `--model` 在多 provider 都匹配时按目录顺序选 provider；现在优先有凭据的 provider，否则报出歧义；`--models` / `enabledModels` 为每个 provider 各加一份并警告。
- codemode：中断或超时不再等待 Bun 上不可中断的内置调用返回；同时在两个会话间把存活 worker 限制为两个，且计入已取消但未退出的 worker。
- 工具调用参数含非法 `\u` 转义（如 `\usepackage`）时丢字段；最终参数为畸形 JSON 时不再静默只跑已解析字段，而是校验失败并把原始参数回给模型。
- Anthropic / Bedrock 的错误 tool result 含图片时报 400；图片改在该回合 tool results 之后发送，模型仍能看到。
- OpenCode Zen / Go 迁到 `opencode.ai/inference` 端点修 Gemini 404；OpenCode Go MiniMax M2.7 改用 Anthropic Messages API。
- 自动重试未覆盖 `Unable to forward upstream stream` 与 `The service is temporarily unavailable`（后者还导致 compaction 首次即失败）。
- `openai-codex/gpt-6.1-sol` 上下文窗口 272K → 500K；Claude Haiku 5.5 / Opus 5 补上 `off` thinking level；Xiaomi MiMo 去掉会 400 的 `minimal`，只留 `off` 与 `high`。
- 扩展的 `ctx.ui.custom({ overlay: true })` 调用 `done()` 时关掉最顶层浮层而非自己的浮层。
- Nix：provider 切换 API 时构建失败（模型目录 pin 改为按最新发布目录刷新）、包内 Node 抢占 `PATH` 首位导致 bash 工具不用用户的 `node`、安装检查仍期待 chord 与 esbuild。

**⚠️ 破坏性变更**

- `kimi-coding` provider 协议改为 OpenAI Chat Completions；`models.json` 中对它的 base URL 覆盖现在必须带 `/v1`。

**📝 文档与杂项**

- 内部 Pi 依赖固定到确切发布版本，防止全新安装混入不兼容包。
- `read` 的 line-range 标签在数字字符串或 null 参数下的显示错误（TUI、会话树、HTML 导出）已修。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.3.0 ｜ 共 1 个新版本

---
2026-10-19 | v1.3.0 | 2026-10-15T19:17:33Z

---
2026-10-20 | v1.3.0 | 无更新（沿用上次发布时间 2026-10-15T19:17:33Z）

## 2026-10-22 · v1.4.0（较上次已报告版本 v1.3.0 的增量）

**✨ 新功能**

- codemode `models.classify()` 接受 `images`：TypeSafe 的 Jev 与 Cloudflare 的 Clef，适用于 `typesafe`、`cloudflare-workers-ai`、OpenRouter；Workers AI 新增 Clef Omni 与 Jev 1.14。
- 新增由 `models.json` schema 生成的 Models Configuration 参考文档，覆盖全部 provider、model、model override 与 compatibility 字段。
- compaction 与分支摘要不再用固定输出上限，改用模型输出上限，长推理不再因 "generation hit the token cap" 失败；`compaction.reserveTokens` 只控制何时开始压缩。
- codemode 在 worker 全忙时排队等待（最多 60 秒）而非立即失败；`PI_CODEMODE_MAX_WORKERS` 可提高默认 2 个 worker 的上限。
- 支持 Rex 终端：OSC 8 超链接、truecolor、内联图片。
- `minimax` / `minimax-cn` 新增 `MiniMax-M3.1-Flash`（thinking 从 low 到 max）。
- provider 级 `compat` 也作用于 classifier 模型，新增 System One 字段 `imageInput` 与 `sendImageOptInHeader`；扩展的 classifier 模型同样接受 `compat`。

**🐛 修复**

- `pi update` 在 `managed-install.json` 带 UTF-8 BOM（Windows PowerShell 5.1 重写所致）时报 "Managed install marker is missing or invalid"。
- `mcp.json` 带 BOM 无法解析，导致其中所有 MCP 服务器被跳过、`pi mcp add`/`pi mcp remove` 失败。
- pi 未走常规终端清理就退出时残留 mouse-tracking、focus-reporting、Kitty keyboard 与 alternate-screen 模式，刷屏 shell 提示符。
- 交互模式并发扩展对话框（`select`/`confirm`/`input`/`editor` 与内联 `custom()`）：第二个对话框替换第一个且首个 Promise 永不 settle；关闭可见对话框后重新显示上一个。
- 响应在输出上限被截断后恢复的会话：截断的 tool call 被丢弃但 tool results 保留，导致之后每次请求都被 provider 拒绝。
- `grep` 遵循 `RIPGREP_CONFIG_PATH`，`--fixed-strings` 等选项会静默把正则搜索变成字面搜索；工具改用 `rg --no-config`。
- Windows shell 检测拒绝可运行的 Microsoft Store shell 别名；Windows 不装在 `C:\Windows` 时找不到 `PATH` 外的 PowerShell 与旧版 WSL `bash.exe`（现检查 `%ProgramFiles%\PowerShell\7`、`%SystemRoot%\System32\WindowsPowerShell\v1.0`、`%SystemRoot%`）。
- GitHub Copilot 大请求体（如多图）返回 HTTP 413 `failed to parse request` 时不压缩重试。
- `openai-codex` 提供对 ChatGPT 账户必然失败的 `gpt-5.5` 与 `gpt-5.3-codex-spark`。
- 仅含空白的工具输出（如 bash 的裸 `\r\n`）让 OpenAI Completions、OpenAI Responses、Google 请求 400。
- 自动重试未覆盖更多网关上游失败、Codex CLI 代理转发的 `stream disconnected before completion`、Google Vertex OAuth token 刷新的瞬时失败；也不再因 request id 或字节数里的数字误判重试。
- OpenAI Responses 模型在移除工具后每次 deferred tool load 都丢 prompt cache。
- 未闭合的 `$$` 显示数学块吞掉/破坏其后所有 Markdown 表格。
- Markdown 粗体与斜体在 CJK 标点旁不渲染（HTML 导出显示字面星号）。
- `@` 文件补全对含 `[`、`(` 等正则元字符的查询返回空结果。
- `/compact <instructions>` 在压缩切分的回合起始做摘要时忽略指令；切分回合是上次压缩后唯一新内容时指令被完全忽略。
- 恢复会话与 `/tree` 导航后扩展工具未激活（分支记录工具早于其注册）；现在分支从未增删的扩展工具默认激活，除非注册时 `defaultActive: false`。
- extensions 通过导入 `@earendil-works/pi-ai/models`（如 `clampThinkingLevel`）加载失败，现已通过扩展加载器别名与虚拟模块暴露该子路径。
- Cloudflare Workers AI classifier 定价：Clef Flash 每百万输入 token $0.038、Jev $0.042，不再把 Jev 标为免费。
- Linux 上在 pi 内复制文本后 Ctrl+Z 挂起，再回 shell 粘贴会卡住：负责供剪贴板的后台 `wl-copy`/`xclip`/`xsel` 被连带挂起。
- `models.schema.json` 缺 provider 与 model 字段描述，编辑器无提示。

**⚠️ 破坏性变更**

- `generateSummary()` 与 `generateSummaryWithUsage()` 忽略 `reserveTokens` 参数；摘要请求改用模型输出上限。
- 扩展的 `before_provider_headers` handler 不再看到 OpenRouter、NVIDIA NIM、OpenCode 的归因头（返回 `null` 仍可移除）；Cloudflare 请求改发 pi 的详细 `User-Agent`，OpenCode 请求在开启归因时发 `x-opencode-client`。
- 默认模型调整：GitHub Copilot `gpt-5.4`（已退役）→ `gpt-6.1-sol`；NVIDIA → `nvidia/nemotron-3.5-super-vl-120b-a12b`；Xiaomi 与 Xiaomi Token Plan → `mimo-v2.6-pro`。

**📝 文档与杂项**

- `xai` 的 Grok 4.3 与 4.5 新增 `xhigh` thinking level。
- Sign in with ChatGPT：ChatGPT Business 工作区用量上限错误不再重试，直接提示用户联系工作区管理员提高上限。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.4.0 ｜ 共 1 个新版本

---
2026-10-22 | v1.4.0 | 2026-10-21T22:49:48Z

---
2026-10-24 | v1.4.0 | 无更新（沿用上次发布时间 2026-10-21T22:49:48Z）

---
2026-10-25 | v1.4.0 | 无更新（沿用上次发布时间 2026-10-21T22:49:48Z）

---
2026-10-28 | v1.4.0 | 无更新（沿用上次发布时间 2026-10-21T22:49:48Z）

---
2026-10-29 | v1.4.0 | 无更新（沿用上次发布时间 2026-10-21T22:49:48Z）

---
2026-10-30 | v1.4.0 | 无更新（沿用上次发布时间 2026-10-21T22:49:48Z）

---
2026-10-31 | v1.4.0 | 无更新（沿用上次发布时间 2026-10-21T22:49:48Z）

---
2026-11-01 | v1.4.0 | 无更新（沿用上次发布时间 2026-10-21T22:49:48Z）

---
2026-11-02 | v1.4.0 | 无更新（沿用上次发布时间 2026-10-21T22:49:48Z）

## 2026-11-03 · v1.5.0（较上次已报告版本 v1.4.0 的增量）

**✨ 新功能**

- 扩展包更新后展示 changelog：读取包 `package.json` 的 `pi.changelogPath` 或根目录 `CHANGELOG.md`，下次全新启动时在「Extension Updates」列出比上次所见版本更新的条目，`collapseChangelog` 可压成每包一行。
- 流式渲染提速：大工具调用按增量解析，代码块与工具行复用上次高亮和已渲染 Markdown，不再每次更新重算。
- 自定义自更新命令：`PI_SELF_UPDATE_COMMAND`（如 `mise use -g npm:{packageName}@{version}`）或全局 `selfUpdateCommand`，`pi update` 检测到新版时执行，支持 `{packageName}`、`{version}`、`{installSpec}` 占位符。
- 新增 GPT-6.1 Terra（OpenAI / Azure OpenAI Responses / OpenAI Codex），支持 tool search、会话中切换 thinking level 与 thinking `off`，Codex 上 500K 上下文。
- `pi.exec()` 新增 `maxBuffer`（限制 stdout+stderr 合并输出）与结果字段 `truncated`。
- 设备码登录（如 GitHub Copilot）按 Enter 打开验证页并复制代码；可用 `openBrowserOnConfirm: false`、`copyCodeOnConfirm: false` 单独关闭。
- 扩展渲染上下文与消息/条目渲染选项新增 `keyText()` / `keyHint()`，按用户配置的键位格式化快捷键提示（不再推荐从 `@earendil-works/pi-coding-agent` 导入）。
- `MarkdownTransformContext` 新增持久化会话条目 `messageId` 与 ISO `timestamp`（渲染已保存条目时可用，实时渲染为 undefined）。
- inline `ctx.ui.custom()` 新增 `blocked` 选项，审批类对话框可上报「等待用户输入」；overlay 忽略该选项。
- `Usage.cost.totalFromProvider` 区分 provider 实计费与目录估算；pi-messages provider（如 Radius）消息新增具体 `responseModel`，请求虚拟模型时也有。

**🐛 修复**

- MCP OAuth 默认改用 pi 的 Client ID Metadata Document（服务器支持时），否则动态注册；新设置 `oauth.clientRegistration` 取 `auto`（默认）或 `dcr`，`pi mcp add --oauth-client-registration` 可指定。签名流程同时拒绝非 `http:`/`https:` 的授权端点与 OAuth 元数据 URL（此前恶意服务器可用 `file:` 等协议交给平台 URL 处理器）。
- 扩展的 `Type`、`Static`、`TSchema` 仍可从 `@earendil-works/pi-ai` 导入（映射到 compat 入口 + 内置 TypeBox），内置工具工厂返回 `TypeBoxAgentTool<typeof schema>`。
- Windows 路径改为不区分大小写比较：盘符大小写不一致（`c:\Users\me` vs `C:\Users\me`）曾导致 `~/.agents/skills` 被当作 project/user 技能加载两次并报重名、已保存的项目信任被重问、`--continue` 与 `/resume` 看不到自定义会话目录、`pi remove` 匹配不上本地包。
- 保存的「Do not trust」决定对无需信任资源的项目（如只有 `AGENTS.md` 的目录）不再被自动信任覆盖，`trust.json` 中的决定优先。
- Apple Terminal 发送 `ESC`+Return 的环境下 `Shift+Enter` 改为插入换行（原先变成排队 follow-up），`Alt+Enter`（无 Shift）仍排队。
- HTML 导出：数千条目的会话空白页已修；system prompt/tools 与 `/reload` 后的分段更新现在会显示，`pi --export` 也包含 system prompt 与工具。
- macOS 上中止 bash 命令不再连带执行列表中的下一条（如 `long_step; next_step`），先停进程组再杀。
- `tool_search` 与 codemode `searchTools()`：中文、日文、泰文等非 ASCII 查询此前搜不到（分词只保留 ASCII），现在按任意文字分词、无空格文本会切词、Unicode 等价文本也能匹配；排序修正为名字命中权重高于描述提及，长 server 说明不再压低该服务器工具的分数。
- 图片缩放改为先尝试更小编码，避免 JPEG 明显更小时仍发多 MB PNG 导致大请求失败或超时。
- `pi -e npm:<pkg>` 与 `pi -e git:<repo>@<branch>` 不再停留在首次下载版本，启动与 `/reload` 时会重新拉取；离线或检查失败保留缓存。
- `pi.exec()`：输出超过字符串上限导致 `RangeError: Invalid string length` 崩溃（现默认封顶 min(256 MiB, 运行时字符串上限) 并 `truncated: true`）、忽略 SIGTERM 时永不返回（5 秒后 SIGKILL）、UTF-8 字符跨 stdout/stderr 块损坏、spawn 失败时 stderr 为空。
- `pi mcp login -l` / `pi mcp logout -l` 不再报 `Unknown option --local.`；未知选项按原样回报，服务器名拼错时给出建议。
- WSL 深目录（`\wsl.localhost\...` 超 260 字符）下图片粘贴/复制/打开登录页静默失败，辅助程序改从 `/` 启动；外部编辑器失败也不再静默，会显示 `External editor exited with code 1; prompt unchanged`。
- 会话写入失败不再把未落盘条目留在内存，避免后续条目指向缺失父节点、恢复会话丢历史与工具。
- 模型侧：Kimi K3.1 Pro 不再沿用 K2 请求设置；Zhipu/Z.ai 用量上限错误 `1308` 不再当 429 重试；LiteLLM `ContextWindowExceededError` 识别为上下文超限；Gemini 工具 schema 的 `const` 转单值 `enum`；OpenRouter `~anthropic/claude-*-latest` 别名改走 Anthropic Messages API 以保留 thinking；Bedrock Claude strict tools 超限时用非 strict 优先工具重试；GPT-5.4/5.5 从调用过工具的模型切换后不再报 `Missing namespace for function_call`。
- Markdown：裸 URL 不再吞掉其后的 CJK 标点与文字；深层嵌套引用不再指数级增长导致渲染卡死；超宽显示数学回退为原始 LaTeX；样式词正好在换行宽度结束不再多出前导空格。
- 安全与杂项：`undici` 升级 8.12.3、Gondolin 扩展示例升级 0.14.0；glob 匹配加固防放大模式 DoS；终端标题含控制字符不再能注入转义序列；`fd`/`rg` 自动下载不再在 ARM32 等无预编译产物的架构上取 x86-64 二进制。

**⚠️ 破坏性变更**

- 工具参数校验改用 `@earendil-works/pi-schema`：TypeBox 中超出 JSON Schema 的能力（`Type.Refine()`、`Type.BigInt()`、`Type.Undefined()`、codecs、`Format.Set()` 格式）不再作用于工具参数；纯 JSON Schema 工具（含 MCP 工具）现在也与 TypeBox 工具一样做类型转换（数值字符串、单值包成数组）；模型看到的校验失败信息改为 pi-schema 风格（`- path: missing`、`- limit: expected number, got string`）。

**📝 文档与杂项**

- 行为变更：默认 OpenAI 模型 `gpt-5.5` → `gpt-6.1-sol`（含 ChatGPT 登录后未选模型的情形）；内置模型目录升级到 models.dev v2，实时模型与纯图像模型不再作为 chat 模型提供。
- `pi update` 走 pi.dev 安装器时不再给 `npm ci` 传 `--min-release-age=0`（release lockfile 已锁版本，该参数只让安全扫描器阻断更新）。
- `/model` 与 `/scoped-models` 在名称补充了 ID 未含的词汇时并排显示名称（如重命名的 `models.json` override）。
- 扩展的 `before_provider_headers` 之外：系统提示进一步收紧；`/tree` 分支摘要遵循 thinking level 与上下文编辑（不再包含失败回复、已隐藏或替换的内容）。
- 移除 native OS `sandbox/` 扩展示例及其依赖，改用 Gondolin 示例或容器化指南。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.5.0 ｜ 共 1 个新版本

---
2026-11-03 | v1.5.0 | 2026-11-02T11:05:31Z

---
2026-11-04 | v1.5.0 | 无更新（沿用上次发布时间 2026-11-02T11:05:31Z）

---
2026-11-06 | v1.5.0 | 无更新（沿用上次发布时间 2026-11-02T11:05:31Z）

---
2026-11-08 | v1.5.0 | 无更新（沿用上次发布时间 2026-11-02T11:05:31Z）

---
2026-11-10 | v1.5.0 | 无更新（沿用上次发布时间 2026-11-02T11:05:31Z）


## 2026-11-11 · v1.5.1 → v1.5.2（较上次已报告版本 v1.5.0 的增量）

### v1.5.1（2026-11-09T23:47:44Z）

**✨ 新功能**

- 命令行登录/登出：`pi auth login <provider>` / `pi auth logout <provider>` 无需进入会话即可登录，支持 `--api-key` 与 `--no-browser`（设备码/复制码）；登录 Radius 同时配置其 MCP server。
- 空闲 prompt 缓存保温：`cacheWarming` 默认从 `"streaming"` 改为 `"idle"`，两次 agent 运行之间可保温最多 30 分钟（预计回本时）；连续保温合并为一行 `Cache warmed: $<total>`，回旧行为设 `"streaming"`。
- Anthropic message threads：只发新增消息由服务端续接会话，上下文变化（压缩、工具表变更）时回退全量请求；网关可设 `compat.supportsMessageThreads` 开关。
- Mermaid 渲染增强：支持饼图、作者自定义样式、可点击标签（支持的终端），并在展开的分支/压缩摘要里也渲染。
- GitHub Copilot 接入 Microsoft-Decision-1 分类器，可用 codemode `models.classify()`。
- `pi update --extensions` 逐包报告 npm 版本或 git commit 变化，区分未变/跳过/有警告三种情况。

**⚠️ 破坏性变更**

- 自定义 `GrepOperations.readFile` 不再为 context 行调用（字段保留为可选并弃用，既有集成交付仍可编译）；grep 的上下文行改由 ripgrep 提供，不再自行读取匹配文件。远程系统搜索请覆写 grep 的 `execute()`。
- OpenAI 兼容模型在工具全部禁用时不再发送 `"tools": []`（改为省略该字段），修复 vLLM 0.20+（含其前置 LiteLLM）的 400 `tools must not be an empty array`；若代理在历史含工具调用时必须收到 `tools`，在 `models.json` 为该模型设 `compat.requiresToolsWithToolHistory: true`。

**📝 变更与默认值**

- `anthropic` 默认模型改为 Claude Opus 5.5；多 provider 默认模型升级同价或更低价（`amazon-bedrock` Opus 5.5、`azure` GPT-6.1 Sol、`google`/`google-vertex` Gemini 4 Argon、GLM 5.3、`minimax` MiniMax-M3、Qwen3.8 Max、Kimi K3.1 Pro，moonshot/huggingface/opencode/openrouter 等换 Kimi K2.7 Code）。
- `/login`、`/logout` 列表与 `/login <provider>` 补全把 Radius、OpenRouter 置顶（`✦` 标记，选中行按品牌色高亮）；`/login` 里 OpenAI Codex 恢复显示原名。
- 新增 `qwen-token-plan-individual-cn` provider（`QWEN_TOKEN_PLAN_CN_API_KEY`）、Claude Fable 5.2（$8/$40，1M 上下文）、GLM 5.3 白名单、`compat.promptCacheKeyMode`、`compat.requiresNonNullAssistantContent`、Dart/Nix/Groovy/Gradle 语法高亮、`pi.registerMarkdownTransformer()` 的 `{ messageTypes }` 选项。

**🐛 修复（要点）**

- 工具链：grep 的 `glob` 改为相对 `path` 匹配（此前从启动目录算，`./src/*.ts` 这类前缀不再匹配不到，symlink 亦正确）；grep 设 `context` 时不再整文件读入内存、并修 UTF-16 与孤立 CR；read 工具改为流式读取只保留展示行（大文件不再 OOM，`ReadOperations` 新增可选 `createReadStream`）；find 在 Windows 支持 `src\**\*.ts` 等反斜杠模式且跨 fd 版本一致，`limit: 0` 归一为 1；edit 不再改写未改动行的行尾（混合 CRLF/LF、孤立 CR），diff 只覆盖改动附近且在写入前计算。
- 终端与输入：bash 超时错误补上真实退出码与退出时间；macOS arm64 反复读图后 abort（缩放 worker 未回收，每图约 +15ms）；Ctrl+P 可切到作用域内唯一模型；Ctrl+V 在 Windows/WSL 粘贴剪贴板图片与文本（与 Alt+V 同为默认）；Windows PowerShell 5.1 下 powershell 工具 stderr 重定向不再误报 exit 1；`install.ps1` 在 5.1 下不再因 npm/Node 警告 `NativeCommandError` 中止，非法 `managed-install.json` 改为报告而非中断；Backspace 删粘贴标记不再破坏后续 `[paste #2]` 标记；切换编辑器/打开自定义 UI/恢复排队消息不再把大段粘贴文本换成标记。
- MCP 与 OAuth：token 刷新失败不再破坏进行中的登录或替换 PKCE verifier，回调端口变化时用已存 client 刷新；`pi mcp list` 对 `auth.provider` 服务器（如 Radius）不再误报需登录；`/mcp` 浏览器登录成功后不再卡在「Connecting…」（关停时关闭残留连接）；stdio 子进程断开/退出后不再残留、大消息不再反复拷贝拖慢、SSE 仅 CR 行尾可解析、超大响应与超 8KiB 错误体按上限取消；退出时等待进行中的 token 刷新落盘（修 `invalid_grant`）；symlink 到同一 `auth.json` 的并发刷新共享锁。
- 会话与扩展：`/reload` 与会话切换清理所有扩展 overlay（含隐藏的）；`/tree` 后恢复会话不再沿用旧 thinking level；RPC 模式下扩展 `ctx.shutdown()` 立即生效、退出清理不被 stdin EOF 与信号打断；扩展经 symlink 路径加载能解析依赖；`ctx.ui.custom()` overlay 的 `blocked` 生效；扩展选择框不再超出终端高度（滚动显示至多 10 项）；`pi config` 不再忽略 `keybindings.json`；changelog 不再因预发布版本后缀每次启动重复弹出。
- 模型与协议：OpenRouter 上下文溢出 400（输出上限改留 15% 估输入、满窗最多 32768）；Anthropic 非 strict schema 保留根 `$defs`/`definitions`（MCP 工具参数不再错）；Azure GPT-6 系列上下文窗口修正为 1,050,000 并保留长上下文计价（>272K）；Claude Sonnet 5 不再发不支持的 `temperature`；Bedrock/Anthropic strict 超限后同 `sessionId` 直接发非 strict；`Type.BigInt()`/`Type.Undefined()` 参数可转换；OpenAI Responses 改用文档化的 `session-id` 亲和头；OpenCode Go Claude 5.5 系列改用 per-message effort 与 `thinking.block_binding: drop_block`。
- 渲染与杂项：Markdown 不再把 HTML 注释 `<!-- -->` 显示为正文；截断不再切半 emoji（grep 行、codemode 输出、MCP 摘要）；codemode `NaN`/`Infinity` 不再打印为 `null`；`tool_search`/`searchTools()` 能搜到 `$ref`/`$defs` 后的属性名，schema 中畸形百分号转义不再让所有脚本 `URI malformed`；`ctrl+o` 可展开/折叠工作中的 `!`/`!!` 输出，丢弃早期输出时仍显示截断提示与完整输出链接；`pi update --models` 遇登录过期不再整体失败。

### v1.5.2（2026-11-10T12:25:43Z）

**✨ 新功能**

- 会话原目录被移动或删除时可 fork 到当前目录（相当于 `--fork`，生成新 ID），之后恢复不再追问。

**📝 变更**

- 工作目录不存在时交互模式改为 `Continue` / `Fork` / `Cancel` 三选（原先只能继续），覆盖启动 `--session`/`--resume`、`/resume`、`/import` 与扩展 `ctx.switchSession()`。

**🐛 修复**

- `/import` 工作目录已不存在的会话，不再在会话目录留下副本，继续时也不再留下同 ID 的第二份（`s.jsonl` 与 `s-1.jsonl`）。
- Anthropic OAuth 请求不再上报过时的 Claude Code 版本。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.5.2 ｜ 共 2 个新版本

---
2026-11-11 | v1.5.2 | 2026-11-10T12:25:43Z

---
2026-11-14 | v1.5.2 | 无更新（沿用上次发布时间 2026-11-10T12:25:43Z）

2026-11-15 | v1.5.2 | 无更新（沿用上次发布时间 2026-11-10T12:25:43Z）

2026-11-17 | v1.5.2 | 无更新（沿用上次发布时间 2026-11-10T12:25:43Z）

2026-11-19 | v1.5.2 | 无更新（沿用上次发布时间 2026-11-10T12:25:43Z）

## 2026-11-21 · v1.6.0（较上次已报告版本 v1.5.2 的增量）

### v1.6.0（2026-11-20T11:35:03Z）

**✨ 新功能**

- 新增 GPT-6.2 Astra 与 GPT-6.2 Sol，可用于 `openai`、`azure`、`openai-codex`；三者默认模型一并换成 GPT-6.2 Sol（`gpt-6.2-sol`，同价）。两者都不接受 reasoning effort `none`/`minimal`（即无 `off` thinking）；上下文 Azure 1.05M，Codex 上 Sol 500K、Astra 272K。
- Qwen Token Plan 扩充：新增 `qwen4-max-preview`、`deepseek-v4.1-flash`、`deepseek-v4.1-flash-1017`，并支持按套餐分 key：`QWEN_TOKEN_PLAN_TEAM_API_KEY`、`QWEN_TOKEN_PLAN_TEAM_CN_API_KEY`、`QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY`、`QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY`（共享的 `QWEN_TOKEN_PLAN_API_KEY`/`QWEN_TOKEN_PLAN_CN_API_KEY` 仍可用）。
- OpenAI 丢弃 reasoning items 时在 transcript 里提示，如 `OpenAI dropped 2 reasoning items: prefix_mismatch (details in session)`；与 Anthropic 的 thinking 提示一样受 `showCacheMissNotices` 控制、只在丢弃数比上次多时出现，两者都标出原因。

**⚠️ 破坏性变更**

- 扩展组件：`render()` 现返回 `readonly string[]`，且 `Container` 在子项未变时返回同一个缓存数组。原地修改渲染结果的扩展（含 `Container` 子类里的 `super.render()`、内嵌组件的输出）必须先 copy。

**📝 变更与默认值**

- Qwen Token Plan 改用现网关（国际 `token-plan.maas.qwencloudapi.com`、国内 `token-plan.maas.qianwenaiapi.com`），`qwen-token-plan`/`qwen-token-plan-cn` 显示名变为 "Qwen Token Plan Team"/"Qwen Token Plan Team CN"；provider ID 不变，旧 `aliyuncs.com` 主机仍可用。退役的 `deepseek-v3.2`、`deepseek-v4-flash` 已移除（改用 `deepseek-v4-flash-0731` 或 `deepseek-v4.1-flash`）。
- find 工具的 path 模式改为相对搜索目录（与 grep 的 `glob` 一致）：`src/*.ts` 只命中 `src/a.ts`，跨层须用 `**/src/*.ts`；不含 `/` 的模式仍按文件名匹配任意深度。
- `undici` 升到 8.12.4（修 6 个安全公告）；llama.cpp 扩展默认连 `http://127.0.0.1:9931`（llama-server 现默认端口）而非 8080。
- 只要 baseUrl 在 `api.anthropic.com` 上（不再限于 `anthropic` provider）就默认开启 Anthropic message threads；退出时打印的 resume 命令移到 `To resume this session:` 下一行，方便三击选中。

**🐛 修复（要点）**

- 工具链：`read` 不再把「当前模型不支持图片」的提示写进会话（换到视觉模型后会被当旧文本重放），该提示只在 TUI 显示且折叠时也显示；`find` 修 `./src/*.ts` 无结果、以及 `src/**/*.ts` 越过搜索目录向上匹配（项目在 `~/src/app` 时曾返回全项目 .ts）；bash 输出结尾是 >100KB 单行时不再显示空结果；`pi.exec` 对信号结束的命令返回 128+信号值（SIGTERM 143、SIGKILL 137）而非 0；超大 edit diff 不再 `Maximum call stack size exceeded`，也不再每次 resume 复现。
- 会话与扩展：`/new`、`/resume`、`/fork` 与 RPC `new_session`/`switch_session`/`fork` 替换会话时的问题（扩展加载失败、`enabledModels` 模式无匹配等）此前从不显示，现在交互模式进聊天、print/JSON/RPC 写 stderr 且不重复，SDK 可用新增的 `AgentSessionRuntime.takeUnreportedDiagnostics()` 逐条取；RPC 上述操作不再让扩展 `session_start`/`resources_discover` 跑两遍，客户端能收到 `entry_appended` 等事件，`--mode json` 不再丢 `session_start` 事件；扩展 `pi.events` handler 抛错不再用 `console.error` 糊在 TUI 上；`AgentSession.reload()` 在 `bindExtensions({})` 后重新发 `session_start`（MCP 扩展 reload 后不再停摆）；`tool_search` 载入的 MCP 工具在 resume/`/reload` 时不再被丢弃；`/reload`、`/new` 等装包时 git/npm 输出不再糊 TUI（失败报输出尾部；交互模式下 git/ssh 不能交互提问，需凭据助手或 ssh agent）；`/share` 在 gh 启动失败时不再崩；Esc 打断一批工具调用后未开始的调用补 "Operation aborted" 结果；工具调用或 provider 报错后 `/copy` 能复制上一条回答。
- 渲染与终端：全屏长会话滚动不再占满一个 CPU 核（不再每次滚轮重绘整篇 transcript）；`/login`、`/logout`、`/model`、`/scoped-models`、`/resume`、`/settings`、`pi config` 搜索时高亮跟随输入，Enter 选最佳匹配、方向键不再把高亮弹回第一项；退出与各类 picker 不再丢 stdout 尾部（最多等 1 秒，修 shell 里冒出鼠标/按键上报）；重绘（如窗口 resize）后 Kitty 图片不再消失、Markdown 内联多行图片下方文字不再压图、Kitty/iTerm2 图片不再盖住其上的 overlay；从外部 `kill -TSTP` 挂起会恢复终端并在 `fg` 后重绘；未作用域的语法高亮不再继承终端前景色导致看不清。
- 协议与模型：`Connection closed.` 与只有 socket 码的错误（`read ECONNRESET`、`write EPIPE`、`connect ETIMEDOUT`）现在会触发自动重试；schema 含无 `type` 节点（如 `items: {}`、`Type.Unknown()`）的工具改走非 strict，不再被 OpenAI 400；Mistral 大模型工具调用卡几分钟（未设 `compat.supportsStrictMode` 时不再发 strict 工具）；非 strict 的 Anthropic schema 会告知模型禁止额外参数；GitHub Copilot 走 Responses API 的模型不再把省略的可选参数填成空串或瞎编；OpenAI Codex WebSocket 60 分钟上限中途断开现在换新连接重试；`openai-codex` 不再忽视模型 `maxTokens`、GPT-6.2 上系统提示缓存命中几乎为零、改 thinking level 不再失效 prompt 缓存；GitHub Copilot 的 Gemini/Kimi 模型不再忽略 thinking level、usage 的 reasoning tokens 不再恒为 0；Groq Qwen 不再 `400 Unexpected message role`（非 OpenAI 的兼容 provider 改用 `system` role）；llama.cpp 分类器识别其图片输入（`models.classify()` 发到 `/v1/systemone`）；`enabledModels`/`--models` 告警只在启动显示一次，不再在 `/new`、`/resume`、`/fork` 时糊屏；Windows 托管安装下 `pi update` 不再误报 "Could not verify managed Pi"（PATH 上旧系统 Node 抢先）；`/export` HTML 里自定义工具输出的链接不再显示转义码、可点击。
- 输入与补全：Tab 路径菜单（`look at /tmp/fi`）或斜杠命令参数菜单（`/open /tm`）里按 Enter 现在接受补全，不再直接发送 prompt。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.6.0 ｜ 共 1 个新版本

---
2026-11-21 | v1.6.0 | 2026-11-20T11:35:03Z

2026-11-23 | v1.6.0 | 无更新（沿用上次发布时间 2026-11-20T11:35:03Z）

2026-11-24 | v1.6.0 | 无更新（沿用上次发布时间 2026-11-20T11:35:03Z）

2026-11-25 | v1.6.0 | 无更新（沿用上次发布时间 2026-11-20T11:35:03Z）

## 2026-11-26 · v1.6.1（较上次已报告版本 v1.6.0 的增量）

### v1.6.1（2026-11-25T13:41:35Z）

**✨ 新功能**

- codemode：GitHub Copilot 的 `gpt-6-luna-decisions` 与 Radius 决策模型可在 `models.classify()` 调用（支持文本与图片），结果新增 `responseId`（OpenRouter System One 填其 generation ID，计费成本替换目录估价）。
- transcript 提示拆成独立开关：cache misses、cache warming、compaction costs、reasoning drops 在 `/settings` 的 Notices 下各一项。
- 扩展对话框新增 `blockedKind`：`ctx.ui.select()`、`ctx.ui.confirm()`、`ctx.ui.input()` 可指定 OSC 7501 程序状态类型（如 `permission`），供带程序状态的终端区分权限请求/提问/登录。

**⚠️ 破坏性变更**

- `showCacheMissNotices` 被拆分替换为 `notices.cacheMisses`、`notices.cacheWarming`、`notices.compactionCosts`、`notices.reasoningDrops`（旧值会迁移到四项）；`SettingsManager.getShowCacheMissNotices()` / `setShowCacheMissNotices()` 移除，改用 `getNotices()` / `setNotice()`。

**📝 变更与默认值**

- Mistral 默认模型由 `devstral-medium-latest` 改为 `mistral-medium-latest`（Devstral 已退役、目录不再列出）。
- `after_provider_response` 现在对 HTTP 错误响应（4xx/5xx）与每次重试也触发（此前仅 OpenAI Codex、Mistral、Radius、Bedrock），扩展可读取 429 的状态与 `retry-after`。
- 首次初始化只显示彩色 pi logo 且只询问 analytics；主题默认改为跟随终端的系统主题。
- `models.json` 可为 `google-generative-ai` / `google-vertex` 设 `compat.supportsStrictMode`，ID 带前缀的 Gemini 3+ 也能用 strict 工具。
- bash 工具结构化输出与 details 新增 `full_output_error` / `fullOutputError`，说明截断输出为何没能存到临时文件。
- 模型目录移除已停用的 `gpt-5-chat-latest`（`openai`/`azure`）、Groq 的 `llama-3.1-8b-instant`、`llama-3.3-70b-versatile`、`qwen/qwen3.6-27b` 与未公开的 `mistral-medium-3.5`。

**🐛 修复（要点）**

- 工具链：bash 输出以 >50KB 单行加空行结尾时不再返回 `(no output)`；`/tmp` 满、超配额或不可写导致落盘失败不再崩溃（保留截断输出并说明原因），外部编辑器与 `/share` 也改为报错；Windows 关闭终端窗口/标签不再跳过 `session_shutdown` 或遗留 bash 工具起的命令（按 POSIX 处理 SIGHUP，`!` 命令运行中 Ctrl+D、`/quit` 或 RPC 结束同样收敛）；Windows 优先用 PATH 上 `git.exe` 的 Git Bash（Git 2.47+，`git var GIT_SHELL_PATH`），不再误经 `System32\bash.exe` 走 WSL。
- 会话与扩展：上次压缩后条目极多（约 120k+）的会话加载不再 `Maximum call stack size exceeded`；`/tree` 导航不再每次把分支 prompt 重复塞进 Up 箭头历史；`ctx.ui.pasteToEditor()` / `setEditorText()` 在 `await` 之后调用也会重绘编辑器；`!` 命令输出在 ctrl+o 展开状态下不再于压缩、`/reload`、`/resume`、`/tree` 后折叠回去。
- 渲染与终端：超宽 Mermaid 图回退源码时提示需要多少列；Wayland 复制固定按 `text/plain`（`wl-copy` 误判 `application/x-ruby` 等致 Klipper 丢弃）；Tabby on Windows 右键粘贴不再重复插入两次；未闭合 `$`（如 `+$50`）不再让整段 Markdown 变成纯文本；几 MB 长行里的裸 URL 不再耗尽堆；交互前弹出对话框（项目信任、会话目录缺失、首次初始化）现在上报 `blocked` 状态，多行标题只取首行。
- 协议与模型：更多临时故障自动重试（Cloudflare 525、网关 "provider is temporarily unavailable" 与部分响应、Anthropic 流式 `api_error`、OpenRouter 空响应与无输出停止、`finish_reason: "error"`、请求过快限流）；`request_too_large` 嵌在更长标识符里（如 `plugin_request_too_large`）不再误触发压缩重试；Gemini 4 Hydrogen/Neon 选 `xhigh` thinking 不再报映射错误；Copilot 及 Cloudflare/Vercel 网关上的 Claude Sonnet/Opus 5.5 选 `off` thinking 不再 400（改用最低支持级别）；`openai-codex` 的 GPT-6 不再无视所选 thinking level 从 `medium` 起、WebSocket 连接过期后也不再丢 reasoning；Bedrock 在 `HTTPS_PROXY` + AWS SSO 下不再挂起；MCP 回显字符串 request ID 的服务器不再超时、大 Streamable HTTP 事件不再卡顿数秒；`/login` 对解析失败的 `!command` 存储 key 显示 `stored key did not resolve` 并可在重新输入时重跑；WSL 中运行 Windows 安装的 `pi update` 明确拒绝，不再用 Linux npm 重建；扩展 provider 的 `fetchModels` 在万级模型目录下不再二次方卡顿。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.6.1 ｜ 共 1 个新版本

---
2026-11-26 | v1.6.1 | 2026-11-25T13:41:35Z

2026-11-27 | v1.6.1 | 无更新（沿用上次发布时间 2026-11-25T13:41:35Z）

---
## 2026-11-27 · v1.7.0（较上次已报告版本 v1.6.1 的增量）

### v1.7.0（2026-11-27T17:01:43Z）

**✨ 新功能**

- 终端会话恢复：支持 Program Resume Protocol（`OSC7577_TOKEN`）的终端在重启后可用 `pi --session <id>` 重新打开当前会话，保留原 profile、工具限制与指令；pi 会把令牌从它启动的每个进程环境里删掉。
- 新增 `--agent-dir <dir>`，是 `PI_CODING_AGENT_DIR` 的命令行形式；配置目录不是 `~/.pi/agent` 时，退出提示与 OSC 7577 上报的恢复命令会带上它，避免恢复出默认目录的设置与认证。
- OSC 7577 恢复命令现在按原样重复启动时的限制与资源参数（`--tools`、`--no-extensions`、`-e`、`--skill`、`--system-prompt` 等），终端无法用别的工具/指令（可能更大权限）恢复会话；退出时打印的命令不变。
- codemode `models.generateImages()` 第三个参数支持可选的 `{ aspectRatio, size }`；新增 Radius 图片生成，Radius 的图像与 classifier 模型进入内置目录。
- GitHub Copilot 提示缓存：受支持的 Claude 5.x / GPT-6 改 thinking level 不再丢缓存；Claude 5.x 改工具也保留缓存，并支持 cache warming；GPT-5.3 Codex 与 MAI-Code 现在接收对话中途的 system 消息。

**⚠️ 破坏性变更**

- 移除安装遥测：不再向 `/api/report-install` 上报，移除 `enableInstallTelemetry` 设置与 `SettingsManager.getEnableInstallTelemetry()` / `setEnableInstallTelemetry()`，以及 `PI_TELEMETRY`。

**📝 变更与默认值**

- `cloudflare-workers-ai` / `cloudflare-ai-gateway` 默认模型改为 `@cf/zai-org/glm-5.3`（Cloudflare 弃用 Workers AI Kimi K2.6 与 K2.7 Code）。
- `ant-ling` 默认模型由退役的 `Ring-2.6-1T` 改为 `Ling-3.1-flash`；既有 `models.json` 可继续把 `thinkingFormat: "ant-ling"` 当 `"deepseek"` 的弃用别名。
- Qwen Token Plan Individual 用 `qwen4-max` 替换已退役的 `qwen4-max-preview`。

**🐛 修复**

- Windows 控制台收到 Ctrl+Break（同控制台的子进程也能发）时不再不还原终端就退出，不再把 shell 卡在备用屏、把鼠标上报敲进提示符。
- print / JSON / RPC 模式现在会报告失效的 `models.json`（如 `"contextWindow": "32000"`）：`createAgentSessionServices()` 把错误放进 `diagnostics` 警告，不再是只剩 `Model "..." not found` / `No API key found`。
- `app.message.followUp`（Alt+Enter）不再忽略打开的自动补全菜单把半截文本入队，改为与 Enter 一致：命令名补全后入队，其他补全只插入。
- 运行 `!` 命令时提示的取消快捷键改为配置的 `app.interrupt`。
- `!!` 命令输出不再计入上下文估算，大输出不再提前触发压缩或挤掉近期历史。
- Konsole 中 Kitty 图片消失；追加图片超出屏幕底部时常规模式清屏并清掉滚动历史。
- Bedrock 上 Kimi K3.1 与 GLM 5.3 忽略所选 thinking level；Kimi K3/K3.1 不再把早期 reasoning 回传（此前会让后续轮次失败）。
- Copilot 走 `openai-completions` 的模型轮次之间丢失 reasoning 状态。
- `/llama`「Download model」在查询形如 `owner/repository` 且用方向键移动过选择时会下载输入文本而非高亮结果。
- 键位提示改为跟随重映射：扩展编辑器与会话重命名用 `tui.input.submit`，`/hotkeys` 自动补全取消用 `tui.select.cancel`，设置子菜单、`/config` 选择器、会话选择器与全屏复制设置也不再硬编码按键。
- codemode 图片生成对失败的 OpenRouter 响应不再报成功；图片与 classifier 用量计入 reasoning tokens，图片用量区分输出图片 token，OpenRouter 成本按上报总额或模型图片输出单价估算。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.7.0 ｜ 共 1 个新版本

## 2026-12-04 · v1.8.0（2026-12-03T12:41:14Z 发布）

**✨ 新功能**

- MCP 支持 `2026-07-28` 无状态修订版：对拒绝 `initialize` 的服务器自动改用该协议，`mcp.json` 也可显式写 `"protocol": "2026-07-28"`；仍按 `initialize` 开场的既有服务器不受影响。
- `mcp.json` 发布 JSON schema，加一行 `"$schema": "https://pi.dev/schemas/mcp.schema.json"` 即得编辑器校验与补全。
- llama.cpp 路由器自动加载模型时，`/model` 会列出 Hugging Face 缓存与 `--models-dir` 里的未加载模型，不再只列预设；选中模型在首个请求时加载。
- codemode 图片生成支持仅在 `POST /images` 提供服务的 OpenRouter 图像模型（新 API `openrouter-images`）。
- 扩展新增 `pi.appendUsage()`，可记录会话消息之外的模型用量（如子代理），页脚成本与会话统计会计入。
- codemode `models.classify()` 新增 OpenCode Go/Zen 的 `jev-1.14`、`gemini-decision-1`、`gpt-6-luna-decision`，以及 Baseten 决策模型（bison-1、groundhog-1、elephant-1、mammoth-1、joey-1）。
- 新增 `SessionManager.getCustomSessionDir()`，返回自定义会话目录或 `undefined`。

**⚠️ 破坏性变更**

- Windows 上 Git Bash 等 `bash.exe` 的 `getShellConfig()` 返回 `commandTransport: "env"`：命令写入新导出的 `SHELL_COMMAND_ENV_VAR` 指定环境变量，扩展若仍拼到 `args` 会直接报错（WSL 启动器除外）。
- `SessionManager.open(path)` 不带 `sessionDir` 时，`/new`、`/fork`、`/clone` 改到该会话 cwd 的默认目录，不再落到被打开文件所在目录；`usesDefaultSessionDir()` 语义随之改为「是否给了自定义目录」。
- OpenRouter chat-completions 图片 API 由 `openrouter-images` 改名为 `openrouter-chat-images`；`openrouter-images` 现在专指 `POST /images`，1.7.0 存入模型库的条目加载时自动迁移。

**📝 变更与默认值**

- `opencode` 默认模型由已移除的 `kimi-k2.7-code` 改为 `kimi-k3.1-pro`。
- `cross-spawn` 升到 7.1.2 修 GHSA-ghv9-86vm-4v8m（Windows 经 `cmd.exe` 启动批处理文件的命令注入）；Windows 上 MCP `command` 内嵌参数（如 `"npx -y foo"`）现在整体加引号后失败，参数应放 `args`。
- `minimatch` 升到 11.0.9 修三个 GHSA（长通配符编译慢、模式缓存占内存）；模型选择、包过滤与 Windows `find` 的通配展开超过 10 万个模式改为报错而非挂死。

**🐛 修复**

- Git Bash 下超过约 8 KB、或由换行分隔无空格单词组成的 bash 命令只执行一部分却返回退出码 0。
- 终端未发 SIGHUP 就消失（如 Windows 控制台宿主退出）时 pi 立即退出、不保存被中断的回合；现在执行与 SIGHUP 相同的清理，最多 5 秒后以 129 退出并说明退出原因，非来自终端的 `EPIPE`/`EIO` 改报为崩溃而非静默退出。
- 换工作目录后恢复的会话被误判为使用自定义 `--session-dir`：`/new`、`/fork`、`/clone` 存进旧项目目录、`/resume` 只列该目录、恢复提示多出 `--session-dir`；打开会话也不再顺带建目录。
- 预填输入框（`/model <词>`、`/login <provider>`、会话重命名、`/tree` 标签、扩展输入对话框）光标落在文本之前，`/model son` 再输入 `net` 会搜 `netson`；清空或预填后 undo 跳值、kill/yank 混入旧文本。
- `/tree` 分支摘要漏掉被选中的用户/自定义消息（摘要里看不出废弃分支要做什么）；选中恰好是叶子节点的消息不再无反应，改为移到父节点并把文本放回编辑器。
- xterm `modifyOtherKeys`（xterm、tmux、VS Code、GNOME Terminal、Apple Terminal）下大写字母、`"`、`:` 输不进对话框与搜索框，`/tree` 搜索忽略按键；Shift+Backspace / Shift+Delete 在对话框与 `/tree` 搜索里无反应。
- 同一 tick 内两个 `prompt()` 打到空闲会话，第二个报 `Agent is already processing a prompt`；现在按 `streamingBehavior` 排入首个回合。
- HTML 导出丢失会话成本里的 `$`，内嵌 highlight.js 被 `$$`/`$&` 当替换模式改坏。
- 每个已加载 skill 在每条活跃会话里都常驻整份 `SKILL.md` 占内存。
- 同一进程内第二次 `/login` OpenAI Codex / Anthropic / Radius 报 `State mismatch.` 并卡到超时。
- OpenAI Codex WebSocket 会话在上下文增长、输出限额收窄后每回合重发全量历史。
- 提示层修复：DeepSeek 提示更新发送形式错误（`deepseek-flash` 丢缓存前缀、`deepseek-v4-pro` 未合并前导提示）；Groq 因模型省略可选参数报 HTTP 400 `missing properties`；Gemini 3+ 在返回 URL-safe base64 thought signature 的兼容主机上跟问工具调用报 `400 INVALID_ARGUMENT`；Claude 经 OpenRouter/Bifrost（`openai-completions`）的 thinking signature 被丢弃或跨条目合并。
- 该重试却没重试的：Google `MALFORMED_RESPONSE`、Bedrock `Too many tokens` 限流、网关 `upstream SSE stream failed`；OpenCode Go 请求体超限（`decoded body exceeds 50331648 bytes`）改为触发压缩而非重试。
- codemode `models.classify()` 与 `models.generateImages()` 未传当前 session ID；脚本里声明 `const tools` / `console` 报 `SyntaxError: invalid redefinition of parameter name`。
- GNU screen 下继承的 `COLORTERM` 声称 truecolor 导致 TUI 无颜色，现在默认走 256 色，需 `PI_TRUE_COLOR=1` 或 `terminal.trueColor` 显式开启。
- `@` 文件补全把以 `-` 开头的查询当 `fd` 选项，`@-test` 无结果、`@-u` 反而列出被忽略文件。
- `pi auth print-api-key` / `print-bearer-token` 带 `--model` 不带 `--provider`（密钥来自环境变量或 `models.json` 的 `apiKey`）报 `Model "..." not found`。
- WSL 检测统一回落到 `/proc/version`，从 systemd 用户服务等无 WSL 环境变量的终端启动时也生效（Windows 键位默认值、`/mnt/<drive>` 仓库的分支轮询）。
- `/login llama.cpp` 在目录刷新完成前就报「没有已加载模型」；未设上下文大小的 llama.cpp 模型不再默认 128000，改用路由上报的训练上下文长度。
- 引用列表的引号在圆点后掉色，引用内 HTML/LaTeX 块不跟随引用配色。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.8.0 ｜ 共 1 个新版本

---
2026-11-27 | v1.7.0 | 2026-11-27T17:01:43Z

2026-11-30 | v1.7.0 | 无更新（沿用上次发布时间 2026-11-27T17:01:43Z）

2026-12-01 | v1.7.0 | 无更新（沿用上次发布时间 2026-11-27T17:01:43Z）

2026-12-03 | v1.7.0 | 无更新（沿用上次发布时间 2026-11-27T17:01:43Z）

2026-12-04 | v1.8.0 | 2026-12-03T12:41:14Z
2026-12-05 | v1.8.0 | 无更新（沿用上次发布时间 2026-12-03T12:41:14Z）
2026-12-06 | v1.8.0 | 无更新（沿用上次发布时间 2026-12-03T12:41:14Z）

---
2026-12-08 | v1.8.0 | 无更新（沿用上次发布时间 2026-12-03T12:41:14Z）

## 2026-12-11 · v1.9.0 → v1.9.1（较上次已报告版本 v1.8.0 的增量）

### v1.9.0（2026-12-09T21:11:14Z）

**✨ 新功能**

- Google AI Ultra 套餐登录：`/login google-ai-ultra` 可用 Gemini 4 Hydrogen、Neon、Carbon 与 Gemini 3.5 Flash-Lite，走套餐月度额度。
- codemode 新增 `api()` 查工具：按命名空间签名、按任意写法的工具名（`github`、`mcp__github__get_me`、`github.get_me`）或搜索 `{ query, namespace? }` 取紧凑 TypeScript 声明。
- `/model` 与 `/scoped-models` 显示模型 `label`（如 `preset`、`hf cache`、`draft for <preset>`）并可搜索，按 `rank` 排序；`--list-models` 在 provider 内按 rank 排序，模糊 `--model` 优先取 rank 最低者；扩展 provider 可设置这两个字段。
- `pi.getAllTools()` 报告每个工具的 `outputSchema`。

**📝 变更与默认值**

- `codemode` 描述缩短到约三分之一且各会话一致，并提示模型首次使用前用 `api()` 查 API；脚本可调用的工具（含延迟工具的命名空间与已连接 MCP 服务器的摘要）移到 `codemode` system prompt 段；`codemode.inlineBudget` 默认由 3000 改为 0。
- 工具名大小写或标点不同（`tools.Bash`、`tools.MCP__Docs__search`）现在同样调用该工具并等待其 MCP 服务器，不再报 "Did you mean"。
- `/model` 与 `/llama` 给 llama.cpp 模型打 `preset`、`models-dir`、`hf cache` 标签，排序改为已加载 → 预设与 `--models-dir` → 其他下载 → 预设加载的下载（`same repo as <preset>`）→ 草稿模型（`draft for <preset>`）。

**🐛 修复**

- codemode `searchTools(query, { namespace })` 排序按命名空间自身的描述与指令（其下工具共享），一个词就命中该命名空间全部工具。
- `direct` 暴露的 MCP 工具参数名被 provider 拒绝（如 `$vectorSearch`）时所有请求失败；该工具改由 codemode 访问，`/mcp` 的问题列表会说明。
- 仅通过 `LLAMA_BASE_URL`（与 `LLAMA_API_KEY`）配置的 llama.cpp 模型列表始终为空：启动与 `/login` 后的目录刷新只读已存的 `/login` 凭据。
- 导出的 `ProviderModelConfig` 类型缺 `samplingParamsByThinkingLevel` 与 classifier 模型的 `compat`（`pi.registerProvider()` 早已应用）；扩展与 provider 运行时现共用一份定义。
- 无效的 `keybindings.json`（如尾逗号）被静默忽略；交互模式在启动与 `/reload` 后警告并回退默认键位。
- `pi update` 会为仅过滤全局包的 `autoload: false` 项目包条目另装一份项目副本，并误报该副本有更新。
- stdio MCP 服务器自行退出后，其 wrapper/辅助进程仍存活。
- MCP OAuth 回调服务器遇到非 URL 的请求目标会抛错；现在返回 400。

**⚠️ 破坏性变更**：无标注的 breaking change。行为变更见上：`codemode.inlineBudget` 默认 3000 → 0，codemode 描述与 system prompt 结构变化。

### v1.9.1（2026-12-10T21:52:39Z）

**✨ 新功能**

- 上线 Radius memberships：Radius 从 Inference 开始扩展 Pi（详见 https://earendil.com/posts/radius/）。

**📝 变更与默认值**

- system prompt 新增 `model` 段指明所发模型并跟随模型切换（缺失时 Qwen4 35B A3B 约一半 agent 回合跳过推理）。
- Radius 默认模型改为 `deepseek-v4.1-flash`；`balanced` 虚拟模型已退役。

**🐛 修复**

- 导出的会话头（`/export`、`/share`、`--export`）token 与成本统计与 `/session` 不一致：此前只算助手回复，现计入工具结果、cache warming、压缩与分支摘要。
- 长 transcript 缩放与重绘缓慢：框线字符、拉丁字母、箭头、CJK 等非 ASCII 文本的宽度测量每行都回退 `Intl.Segmenter`。
- `pi update` 在 Bun 全局安装下把改过的 `#!/usr/bin/env bun` 启动器重置回 Node；更新现在保留 Bun shebang。
- stdio 服务器启动器退出后仍有进程占着其输出，导致 pi 退出、`/reload` 或禁用 MCP 服务器时挂起；关闭最多等约 2.5 秒。
- 经 wrapper（`cmd /c x.bat`、`npx`）启动的 MCP 服务器及其子进程，在 pi 未正常关闭就退出（崩溃或关停时重复 SIGTERM）时在 Windows 上残留。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.9.1 ｜ 共 2 个新版本

---
2026-12-11 | v1.9.1 | 2026-12-10T21:52:39Z

---

## 2026-12-15 · v1.10.0（较上次已报告版本 v1.9.1 的增量）

**✨ 新功能**

- GPT-6.3 Astra（`gpt-6.3-astra`）加入 `openai` 与 `openai-codex` provider；它拒绝 reasoning effort `none` 与 `minimal`，因此没有 thinking level `off`。
- llama.cpp 的 `/thinking` 档位取自 chat template 报告的 effort levels（如 Qwen3.8 为 `low`、`medium`、`xhigh`），且选档即使服务器或预设设了 `reasoning = off` 也会开启思考。
- 长 transcript 渲染提速：常规模式复用屏幕上方未变的行，50,000 行的一帧约 8 ms（原 57 ms），Cyrillic 等非 ASCII 文本的换行约快 8 倍，渲染器内存少约 40 MB。

**⚠️ 破坏性变更**

- `codemode` 工具的 `reachesTools` 不再返回任何工具：脚本会等待经 pending 命名空间仍在到来的工具，扩展在 `tool_call` 处理器里晚注册的工具不再知道脚本点名了哪些工具；此类工具改用 `pi.registerPendingNamespace()` 声明命名空间。

**📝 变更与默认值**

- 新增 `pi.registerPendingNamespace(namespace, ready)` 与 `pi.getPendingNamespaces()`：声明工具尚未注册的命名空间（工具名 `<namespace>__<tool>`），`ready` 在工具注册完 resolve、不会来时 reject 说明原因；连接期间 `codemode` 段显示 connecting，codemode 脚本可在工具注册前调用（显示为运行中、最多等一分钟，失败时说明命名空间失败 / 仍在连接 / 无此工具）；`api()` 等 lookup 同样等待，跨命名空间搜索立即返回并列出仍在连接的命名空间。
- codemode 脚本不再在开始前预等它可能触及的 MCP 服务器：带 `codemode` 或 `deferred` 工具的服务器在未注册工具时（首次连接，以及失败后的重连或登录）作为 pending 命名空间，`codemode` 段显示 connecting 而非列在 `mcp_servers`，只有点名它的调用与查询才等待，慢服务器（例如要先启动应用的）只阻塞用到它的脚本。
- 启动时不再播放一次性的 Pi → Radius 介绍。

**🐛 修复**

- system prompt 的 `model` 段在模型切换后仍写着上一个模型：扩展侧 `before_agent_start`（`event.systemPrompt`、`systemPromptOptions`、`ctx.getSystemPrompt()`）与 `ctx.getSystemPromptOptions()` 显示上次 reload 的模型，扩展据此拼出的 `systemPrompt` 会把旧模型带给新模型。
- llama.cpp 思考档位：chat template 报告 reasoning effort levels 的模型（`chat_template_caps.reasoning_effort_levels`，如 Qwen3.8 的 `low`、`medium`、`xhigh`）现在只提供这些档位，并以 `reasoning_effort` 加 `chat_template_kwargs` 里的 `enable_thinking: true` 发送，即使服务器或预设设 `reasoning = off` 选档也能开启思考（此前只有 off 与 medium）；sleeping 模型保留其思考档位，未加载模型保留刷新时发现的档位。
- cache warming 后，provider 返回的模型 ID 与配置不同（如 GitHub Copilot 的 `claude-opus-5.5` 实际返回 `claude-opus-5-5`）时，缓存未命中提示误报为模型切换。
- 同一份 `AGENTS.md` 被加入 system prompt 两次（agent dir 与祖先目录经 symlink，或在 Windows 上大小写不同指向同一目录，如 `PI_CODING_AGENT_DIR=C:\Temp\demo` 对应 `C:\Temp\Demo`）；扩展发现也只加载一次 symlink 扩展文件；Windows 上不同大小写指向同一新文件的编辑共用一个队列。
- Qwen Token Plan 带思考开关的模型（qwen3.8、DeepSeek V4、Kimi K3.1）把 thinking level `off` 变成 `low`；仅有开关的 qwen3.6/qwen3.7 模型以 `thinking_budget` 限制思考。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.10.0 ｜ 共 1 个新版本

---
2026-12-15 | v1.10.0 | 2026-12-11T22:48:19Z
2026-12-17 | v1.10.0 | 无更新（沿用上次发布时间 2026-12-11T22:48:19Z）
2026-12-18 | v1.10.0 | 无更新（沿用上次发布时间 2026-12-11T22:48:19Z）
2026-12-20 | v1.10.0 | 无更新（沿用上次发布时间 2026-12-11T22:48:19Z）
2026-12-21 | v1.10.0 | 无更新（沿用上次发布时间 2026-12-11T22:48:19Z）

---

## 2026-12-23 · v1.11.0（较上次已报告版本 v1.10.0 的增量）

**✨ 新功能**

- `models.json` 支持声明决策与图像模型：条目用 `"type": "classifier"` 或 `"type": "image"` 并自定 `api`，内置模型用 `classifierModelOverrides` / `imageModelOverrides` 调整。
- 新增模型 Claude Opus 5.6（`claude-opus-5-6`）与 Claude Sonnet 5.6（`claude-sonnet-5-6`）接入 `anthropic` provider，effort level 覆盖 `low` 到 `max`；Google AI Ultra 计划的默认模型改为 Gemini Helium（`gemini-helium`）。
- Radius：无会话或已保存模型时默认采用 Radius 为账号推荐的模型；footer 在会话费用旁显示 `(sub)` / `(payg)`，并在 Radius 切到按量计费时立即提示。另新增 Cloudflare 的 Clef 2 决策模型（`@cf/cloudflare/clef-2`，单请求最多 32 张图）。
- `@` 文件补全在编辑器里插入纯路径（不带 `@`）；`read` / `write` 等文件工具按原样使用路径，保留前导 `@` 与 Unicode 空格（如 `@types/global.d.ts`、`会議　メモ.md`）。
- 终端 Markdown 链接到文件路径时可点击打开为 `file://`，无法打开时渲染为纯文本；新增 `markdown.showLinkUrls` 设置（`/settings` 中为 "Show link URLs"）显示链接目标。
- `ToolDefinition.directCallError(name, loadout)`：工具激活时为模型直接调用本轮不可用的工具给出明确错误文本。

**📝 变更与杂项**

- `powershell` 工具在环境未设置时置 `POWERSHELL_TELEMETRY_OPTOUT=1`，跳过 pwsh 启动遥测（约省 25 ms）。
- 扩展与资源路径不再把 Unicode 空格替换为 ASCII 空格，`my　extension.ts` 这类路径可正常加载（内部 helper 移除 `normalizeUnicodeSpaces`）。
- `read` 工具在图片结果里带上文件名（`Read image file shots/a.png [image/png]`），便于区分多张图片的来源。
- `codemode` 激活时，模型直接调用仅脚本可达的工具改为报「请从 codemode 脚本调用」而非 `Tool X not found`；工具描述明确脚本内没有 Node/浏览器 API（`process`、`require`、`fs`、`fetch`、timers）。
- OAuth 登录落地页跟随系统明暗外观（此前只有深色）；Radius 浏览器登录支持粘贴重定向 URL，回调端口被占时回退到空闲端口。
- 新增 `ModelRuntime.dispose()`，会话替换时停掉模型目录刷新与鉴权解析并等待在途凭据写入完成。

**🐛 修复**

- 长 transcript 与长 prompt 性能：流式帧按开销间隔渲染，最多约占半核 CPU；1,000 行 prompt 中 Up 从 365 ms 降到 0.5 ms、输入从 92 ms 降到 0.8 ms；编辑器撤销历史限制为最近 1,000 步；fullscreen 每帧不再重复复制整份 transcript、终端宽度变化不再丢失滚动位置。
- Windows 上 `powershell` / `bash` 工具不再每条命令前查 shell（曾启动 `where.exe` / `git var` 阻塞 100–250 ms），改为缓存并仅在文件消失后重新查找（`pwsh` 命令约 456 ms → 331 ms）。
- 修复思考档位选择器误显示 token 预算（如 `high` ≈16k、`xhigh` ≈32k），改为只描述档位。
- 压缩会话后聊天不再无提示地丢失早期消息：顶部显示提示框说明已压缩到下方摘要、`/tree` 可看完整历史；重新打开的会话直接以摘要开头。
- 修复 Mermaid Markdown 转换器每帧全量词法分析流式消息文本（30 KB 回答流式传输 CPU 降 12–18%）；修复 `edit` 等自渲染工具行每帧重建。
- 修复隐藏编辑器/对话框在主题切换后颜色缓存过期、footer 每帧遍历全部会话条目查找会话名、退出期间 OAuth token 刷新丢失、`git` 包更新检查时 ssh 口令提示覆盖 TUI。
- 修复 `models.json` 覆盖项 `headers` 被扩展模型定义同名头覆盖、llama.cpp API 模型在目录刷新前走通用客户端、决策模型发送到 provider 未实现的 classifier API、Gemini 无版本号模型（`gemini-helium`、`gemini-pro-latest`）缺 thinking level / tool call ID / strict tools、`gemini-flash-latest` 提供被 Google 拒绝的 `minimal` 档位及错误价格。
- 修复 Claude Opus/Sonnet 5.6 在工具 schema 含非 JSON Schema 关键字（如 `nullable`）时整请求被拒与 `schema_enforcement_failed` 未处理；此类工具改走非严格模式并重试。
- 修复 Radius 凭据被发往非签发网关、缓存目录跨网关复用；修复模糊模型搜索 `opus55` 先匹配到 Sonnet 5.5；修复过期自动补全列表接受条目时替换错误文本区间。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.11.0 ｜ 共 1 个新版本

2026-12-23 | v1.11.0 | 2026-12-21T22:24:09Z
2026-12-24 | v1.11.0 | 无更新（沿用上次发布时间 2026-12-21T22:24:09Z）

---

## 2026-12-27 · v1.12.0（较上次已报告版本 v1.11.0 的增量）

**✨ 新功能**

- 无。

**🐛 修复**

- 版本范围解析的中危 ReDoS 修复：`semver` 升级到 7.8.6（GHSA-rfgr-cjwv-66j6）。
- `bash` 工具对已退出 shell 的超时提示计时错误：此前从 `spawn()` 之后的初始化步骤结束起算，初始化缓慢时 `sleep 0.2` 会被报成 `exited with code 3 after 0 seconds`，现改为从 `spawn()` 返回时起算。

**⚠️ 破坏性变更**

- 无。

**📝 文档与杂项**

- 更新 Radius MCP 安装说明文案。
- Google AI Ultra 计划登录过期与登录错误提示改为 "Please sign in again"，不再提示 "Run /login to sign in again"。

**Release**：https://github.com/earendil-works/pi/releases/tag/v1.12.0 ｜ 共 1 个新版本

2026-12-27 | v1.12.0 | 2026-12-25T18:51:28Z
2026-12-28 | v1.12.0 | 无更新（沿用上次发布时间 2026-12-25T18:51:28Z）
2026-12-29 | v1.12.0 | 无更新（沿用上次发布时间 2026-12-25T18:51:28Z）
2026-12-30 | v1.12.0 | 无更新（沿用上次发布时间 2026-12-25T18:51:28Z）
2026-12-31 | v1.12.0 | 无更新（沿用上次发布时间 2026-12-25T18:51:28Z）
2027-01-01 | v1.12.0 | 无更新（沿用上次发布时间 2026-12-25T18:51:28Z）
