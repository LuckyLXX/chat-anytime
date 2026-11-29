# Pi 运行时升级适配分析：1.5.2 → 1.7.0

> 分析日期：2026-11-28 ｜ 仓库版本 `chat-anytime@1.19.0` ｜ 性质：**只读分析**（未升级依赖、未改代码、未动 lock、未提交 git）
> 所有「已核实」结论都附了可复现的命令或文件锚点；「待验证」项集中在第 7 节。

---

## 0. 结论摘要

| 项目 | 结论 |
| --- | --- |
| 版本真相 | 本仓 `@earendil-works/*` 锁定 **1.5.2**，**不是 1.6.1**。目标 **1.7.0**（npm `latest`） |
| 实际跨度 | **3 个版本**：1.6.0 → 1.6.1 → 1.7.0（不是 1 个） |
| 类型层 | 用 1.7.0 真实 `.d.ts` 对 `src/main` / `src/preload` / `src/shared`（含全部测试文件）全量 `tsc`=**0 错误** |
| 阻断级变更 | **0 条** |
| 需改代码 | **0 条** |
| 需观察/验证 | **9 条**（全部是行为漂移，不是签名破坏） |
| 运行时冒烟 | 7 个 pi 包在 Node 22.17 全部加载成功；`SessionManager` / `SettingsManager` / `DefaultResourceLoader` / `createMcpExtension` / `createCodemodeExtension` / `createBashToolDefinition` 均可构造 |
| 运行时引擎 | Electron 43.2.0 内置 **Node 24.18.0** / Chromium 150 ⇒ `engines: node>=22.19.0` 满足；且 1.5.2 已是同一约束（**非新增风险**） |
| 能否分批 | 不能有意义的拆分：7 个 pi 包由上游精确版本互钉，必须整组走 |
| 建议 | 一次整体移动 + 一轮定向验证即可，无需代码改动 |

**三句话**：这次升级在类型层面是「零成本」的；真正的风险全在**9 条行为漂移里的4 条主线**（`find` 路径语义、中止路径的结果形态、`after_provider_response` 覆盖面扩大、bash 工具 schema 又长了一个字段 ⇒ 首轮前缀缓存一次性失效）；新特性里只有 codemode 生图值得评估，会话恢复与 `--agent-dir` 都是终端/CLI 侧能力，与我们的 GUI 自研实现**不重叠也不冲突**。

---

## 1. 版本现状盘点

### 1.1 依赖与锁定版本

数据来源：`package.json`（第 18–20 行 deps、第 59–64 行 overrides）与 `package-lock.json`（lockfileVersion 3，逐条 `node -e` 遍历）。

| 包名 | 当前锁定版本 | 目标版本 | 跨度 | 在 package.json 中的位置 |
| --- | --- | --- | --- | --- |
| `@earendil-works/pi-coding-agent` | 1.5.2 | 1.7.0 | +2 次发布 | `dependencies` + `overrides` |
| `@earendil-works/pi-ai` | 1.5.2 | 1.7.0 | +2 | `dependencies` + `overrides` |
| `@earendil-works/pi-agent-core` | 1.5.2 | 1.7.0 | +2 | `dependencies` + `overrides` |
| `@earendil-works/pi-tui` | 1.5.2 | 1.7.0 | +2 | `overrides`（不在 deps） |
| `@earendil-works/pi-codemode` | 1.5.2 | 1.7.0 | +2 | 传递（由 pi-coding-agent 精确钉版） |
| `@earendil-works/pi-mcp` | 1.5.2 | 1.7.0 | +2 | 传递 |
| `@earendil-works/pi-schema` | 1.5.2 | 1.7.0 | +2 | 传递 |
| `@earendil-works/pi-telemetry` | 1.5.2 | 1.7.0 | +2 | 传递（我们不 import，但会随树升级） |

**安装方式：全部是 registry 安装，没有本地 tarball、没有 `file:` 链接。** lock 的 `resolved` 指向 `https://mirrors.tencent.com/npm/...`（本地镜像），官方 registry 有同样的包（已核实 `npm view --registry https://registry.npmjs.org` 与腾讯镜像 `dist-tags` 都是 `latest: 1.7.0`）。

> 注意：lock 里 `pi-coding-agent` 的 7 个二级依赖（`photon-node`、`chalk`、`diff`、`ignore`、`jiti`、`proper-lockfile`、`semver` 等）走的是 `registry.npmjs.org`，属于两面混用，升级时 `npm install` 会重写这部分 —— 与本次升级的版本判断无关，但会让 lock diff 看起来比实际更大。

### 1.2 与「已知事实」的两处修正

| 已知说法 | 核实结果 |
| --- | --- |
| 「上游版本 v1.6.1 → v1.7.0」 | **上游增量成立**（日报最后一行 `2026-11-27 \| v1.7.0 \| 2026-11-27T17:01:43Z`），但**本仓不是 1.6.1**，是 1.5.2。本次实际要吞下 1.6.0、1.6.1、1.7.0 三个版本的变更 |
| 「v1.7.0 发布于 2026-11-27 17:01 UTC」 | 已核实：日报状态行 + 上游包内 `CHANGELOG.md` 的 `## [1.7.0] - 2026-11-27` |
| 1.7.0 新特性（OSC 7577 会话恢复、`--agent-dir`、codemode 生图） | 全部核实，详见第 4 节 |

### 1.3 changelog 的取证来源（比日报更完整的原文）

| 来源 | 路径 / URL | 用途 |
| --- | --- | --- |
| 本仓更新日报 | `reports/pi-release-daily.md`（482 行，末行即最新状态） | 版本时间线、中文摘要 |
| **上游包内 CHANGELOG（权威原文）** | `npm pack @earendil-works/pi-coding-agent@1.7.0` → 包内 `CHANGELOG.md`（6801 行） | 1.6.0 / 1.6.1 / 1.7.0 三段完整条目（含 PR/issue 号），本文行为结论以它为准 |
| 包内 `.d.ts` | 同包 `dist/**/*.d.ts`（264 个） | 签名级 diff |

> 日报与上游 CHANGELOG 在 1.6.0/1.6.1/1.7.0 三段内容一致，无常识性偏差（逐条比对无误）。

---

## 2. 调用面盘点

统计口径：`src/**/*.{ts,tsx}` 全仓扫描 `import ... from "@earendil-works/..."`。

| 指标 | 数值 |
| --- | --- |
| import 语句总数 | **131** |
| 涉及文件 | **91**（生产 47 / 测试 44） |
| 生产 import 语句 | **68** |
| 唯一符号数 | **52**（pi-coding-agent 27 / pi-ai 18 / pi-agent-core 3 / 子路径 4） |
| 深层 import（`@earendil-works/pi-*/dist/...`） | **0**（全部走包入口或公开子路径，这点很关键——见 3.2） |

生产的 52 个符号按能力域归档如下（`文件:行` 为 import 位置，括号内为使用的 API）：

### 2.1 会话与消息流

| 位置 | 使用的 API |
| --- | --- |
| `src/main/pi-runtime.ts:8` | `createAgentSession`、`SessionManager`、`AgentSession`、`AgentSessionEvent`、`DefaultResourceLoader`、`getAgentDir`、`SettingsManager`、`ModelRuntime` |
| `src/main/pi-runtime.ts:6` / `session-display.ts:1,2` / `session-history.ts:1` | `AgentMessage`、`SessionEntry`、`sessionEntryToContextMessages` |
| `src/main/session-manager-cache.ts:1` / `session-summary-cache.ts:4` | `SessionManager`（会话缓存、摘要缓存） |
| `src/main/subagent.ts:5` / `team-runtime.ts:18` | `createAgentSession` + `AgentSessionEventListener` + `DefaultResourceLoader`（子代理 / 团队成员会话） |
| `src/main/antigravity-team-child.ts:16` / `codex-team-child.ts:22` | `SessionManager`、`AgentSessionEvent`（外部运行时子会话） |
| 调用点 | `createAgentSession`：`pi-runtime.ts:6344`、`subagent.ts:502`、`team-runtime.ts:2013`；`SessionManager.create/open/continueRecent`：`pi-runtime.ts:2031/2397/2965/3684/3693/5822/7333/7434/…`、`runtime-antigravity.ts:549`、`runtime-codex.ts` |

### 2.2 工具调用管线与权限审批

| 位置 | 使用的 API |
| --- | --- |
| `runtime-permissions.ts:7,110` | `ExtensionAPI` + `pi.on("tool_call")` 权限门 |
| `runtime-hooks.ts:11,868` | `InlineExtension` / `ExtensionAPI` + `pi.on("tool_call")` 钩子规则 |
| `runtime-shell-normalize.ts:23,129` | `InlineExtension` + `tool_call` 入参规整 |
| `runtime-todo-tools.ts` / `runtime-memory-tools.ts` / `runtime-question-tool.ts` / `runtime-plan-tools.ts` / `runtime-browser.ts` / `runtime-ssh.ts` / `runtime-computer.ts` / `runtime-vision.ts` / `runtime-gallery.ts` / `runtime-team.ts` / `runtime-personal.ts` / `runtime-jev.ts` / `automation-tools.ts` | `defineTool` + `ToolDefinition`（约 60+ 个自定义工具） |
| `runtime-shell-kill.ts:1` | `createBashToolDefinition` / `createPowerShellToolDefinition`（同名覆盖内建 shell 工具，支持按调用杀进程树） |
| `runtime-checkpoint.ts:3` / `runtime-div-mode.ts:19` / `runtime-ui-theme.ts:18` / `tool-audit.ts:9` | `InlineExtension`（内联扩展：检查点、Div 模式、主题、审计） |
| 激活面 | `setActiveToolsByName`：`pi-runtime.ts:3298/4656/6650`、`subagent.ts:518` |

### 2.3 MCP 扩展

| 位置 | 使用的 API |
| --- | --- |
| `mcp-bridge.ts:25,72` | `createMcpExtension({ loadConfig, openUrl, startupWaitMs })` |
| `mcp-bridge.ts:26` | `ExtensionUIContext`（`bindExtensions({uiContext})`）、`InlineExtension`、`ExtensionAPI` |
| `mcp-bridge.ts:160/177/185/215/228` | `pi.registerMcpServer` / `pi.unregisterMcpServer`（含 `exposure:"hidden"` 的角色级禁用） |
| `mcp-bridge.ts:100+`（`observeToolSetApi`） | 只读 Proxy 观察 `pi.registerTool()` / `pi.setActiveTools()` 触发宿主重算 |
| `pi-runtime.ts`（`pi.on("mcp_servers_change")`） | 服务器注册集合变化 |
| 说明 | 我们**刻意旁路** Pi 的 `loadConfig`（恒返回空），服务器全部经 `registerMcpServer` 注册；同时使用 Pi 内置 MCP 扩展的连接/工具管理 |

### 2.4 codemode

| 位置 | 使用的 API |
| --- | --- |
| `pi-runtime.ts:6036` | `createCodemodeExtension()`（无参调用，工具集由 Pi 侧决定） |
| `pi-runtime.ts` 内 | 通过 codemode 暴露 52 个工具，`searchTools`/`describeTool`/`describeNamespace`/`models.classify` 均由上游提供 |

### 2.5 系统提示词 / 内联扩展

| 位置 | 使用的 API |
| --- | --- |
| `pi-runtime.ts`（`pi.on("context")` / `before_agent_start` / `message_end` 等） | 上下文注入（计划模式叙事、技能块、AGENTS.md） |
| `runtime-plan-tools.ts:18,86` | `InlineExtension` + `pi.on("context")` + `pi.on("after_provider_response")` |
| `runtime-settings.ts:14` | `SettingsManager`（`withCacheWarmingOff` Proxy 覆写 `getCacheWarmingMode`） |
| `todo-verify.ts:5` | `getShellConfig` |

### 2.6 模型与 profile

| 位置 | 使用的 API |
| --- | --- |
| `pi-runtime.ts:7` / `budgeted-stream.ts:17,18` | `Api`、`Model`、`Context`、`ModelsSimpleStreamOptions`、`lazyStream`、`AssistantMessageEventStream`、`createAssistantMessageEventStream` |
| `pi-runtime.ts`（`ModelRuntime`） | 模型目录、模型解析、`getModel` |
| `runtime-vision.ts:16,17` / `vision.ts:1` / `subagent.ts:4` / `team-runtime.ts:29` | `ModelRuntime` + `Api`/`Model`/`AssistantMessage` |
| `runtime-context-usage.ts:2` / `context-breakdown.ts:1,2` / `context-inspection.ts:1,2` | `Usage`、`AssistantMessage`、`estimateTokens` |
| `image-downsample.ts:14,15` / `request-image-budget.ts:25` / `queue-images.ts:15` | `resizeImage`、`ImageContent`、`detectSupportedImageMimeTypeFromFile`（`pi-runtime.ts:7248`） |
| `settings.ts`（`BUILTIN_TOOLS`） | 内置工具开关清单：`read`/`bash`/`powershell`/`edit`/`write`/`grep`/`find`/`ls` |

### 2.7 终端会话恢复相关

| 位置 | 使用的 API |
| --- | --- |
| **无** | 我们没有任何终端/TUI/CLI 会话恢复代码：`src/` 对 `pi-tui` 的 import = **0**，不调 `session.reload()`，不读 `OSC 7577`。会话恢复走的是 `SessionManager`（`create/open/continueRecent`）+ 自研 `pidesktop-session-index.json` + `session-scope.ts` 的归档/置顶/批量管理 |

---

## 3. 变更比对（1.5.2 → 1.7.0）

### 3.1 比对方法（可复现）

1. `npm pack` 7 个包到仓库外临时目录 `/d/_pi170probe`，解包得到 1.7.0 的 `dist/**/*.d.ts`。
2. 在 `/d/_pi170probe/proj` 独立 `npm install @earendil-works/pi-coding-agent@1.7.0 pi-agent-core@1.7.0 pi-ai@1.7.0`（**不污染本仓 node_modules / lock**）。
3. 在仓库内写临时 tsconfig（`.pidesktop/tsconfig.pi170.json`，**gitignored**），用 `paths` 把 6 个 `@earendil-works/*` 映射到 1.7.0 的 d.ts，然后对本仓源码跑真实 `tsc`。
4. **对照组验证不是假绿**：先故意把 `paths` 少写一级目录 → `tsc` 静默回落到 1.5.2 且仍 exit 0；修正后，用只在 1.7.0 存在的 `AgentSessionRuntime.takeUnreportedDiagnostics()` 做正控制 → 只有解析到 1.7.0 才编译通过。**确认 1.7.0 类型真的生效后**，才承认 `src/` 全量 `tsc` exit 0 有效。

```
# 结果（1.7.0 类型生效）
npx tsc -p .pidesktop/tsconfig.pi170.json   → EXIT=0, 0 行输出
npx tsc --noEmit -p tsconfig.node.json      → EXIT=0   （1.5.2 基线，对照）
npx tsc --noEmit -p tsconfig.web.json       → EXIT=0   （渲染端基线，不依赖 pi）
```

### 3.2 类型层：零破坏，且是**真实**零破坏

- **我们 import 的 52 个符号全部存在且签名兼容**（无参数增删、无必填成员新增、无枚举收窄）。
- 公开子路径无变化：`@earendil-works/pi-ai/compat`、`/api/openai-completions`、`/utils/transcript` 仍在；1.7.0 只**新增**了 `./session-resources`。
- `McpExtensionOptions`（`dist/extensions/mcp/index.d.ts`）在 1.5.2 与 1.7.0 **逐字节相同**（`diff` 无输出）——我们整套 MCP 桥接（`loadConfig`/`openUrl`/`startupWaitMs`）的落点没动。
- 我们监听的 **17 个扩展事件全部保留**，且 `on(event:"…")` 重载列表在两版之间**既无新增也无删除**：
  `tool_call`、`session_start`、`tool_execution_start/end`、`tool_result`、`input`、`before_agent_start`、`turn_start/end`、`session_before_compact`、`message_end`、`mcp_servers_change`、`context`、`agent_start/end/settled`、`after_provider_response`。
- `CURRENT_SESSION_VERSION` 仍是 **3** ⇒ **会话 JSONL 格式未变**，老会话可直接读（这是最容易被忽略的一条硬结论）。

**上游确实删了东西，但都落在我们没碰的面上**（逐条核实为 0 引用、0 深层 import）：

| 被删除/迁移的导出 | 位置 | 我们是否使用 |
| --- | --- | --- |
| `resolveModelScope`、`restoreModelFromSession` | `core/model-resolver.d.ts` | 否（0 引用） |
| `createMcpResultSchema`、`toModelContent` | `extensions/mcp/tools` → 迁到 `pi-mcp` 的 `result-schema` / `model-content` | 否 |
| `SettingsManager.getShowCacheMissNotices` / `setShowCacheMissNotices` | `core/settings-manager.d.ts` | 否（我们只调 `getShellPath` / `getShellCommandPrefix`，外加 Proxy 覆写 `getCacheWarmingMode`） |
| `SettingsManager.getEnableInstallTelemetry` / `setEnableInstallTelemetry` | 同上 | 否 |
| 整个模块 `core/telemetry.d.ts`、`utils/deprecation.d.ts` | dist | 否 |

### 3.3 破坏性变更清单（changelog 标注的 + 类型层的）

| # | 变更点 | 受影响位置 | 建议改法 | 严重度 |
| --- | --- | --- | --- | --- |
| 1 | **1.6.0** 扩展组件的 `render()` 改返回 `readonly string[]`，`Container` 返回缓存数组（原地修改会出错） | 仅影响继承 Pi TUI 组件的扩展。本仓 `pi-tui` import = **0**，不写 TUI 组件 | 无 | **观察**（等价于无影响） |
| 2 | **1.6.1** `showCacheMissNotices` 拆成 `notices.cacheMisses` / `cacheWarming` / `compactionCosts` / `reasoningDrops`，`get/setShowCacheMissNotices` 移除 | `runtime-settings.ts:14-22`（SettingsManager 代理）只覆写 `getCacheWarmingMode`，未触碰 notices 族 | 无 | **观察**（等价于无影响） |
| 3 | **1.7.0** 移除安装遥测：`enableInstallTelemetry` 设置、对应 getter/setter、`PI_TELEMETRY` | 全仓 0 处使用（`src/main/antigravity-process.ts:61` 的 `--disable-telemetry` 是 antigravity CLI 自己的参数，无关） | 无 | **观察**（等价于无影响） |
| 4 | **1.6.0** `find` 工具 path pattern 改为**相对搜索目录**（`src/*.ts` 不再匹配 `pkg/src/a.ts`，跨层要 `**/src/*.ts`） | 内建 `find` 默认开启（`settings.ts` 的 `BUILTIN_TOOLS` 含 `find`），模型可见行为变化 | 代码不改；写进发版说明；冒烟时确认模型仍能命中多层目录文件 | **观察（中）** |
| 5 | **1.6.0** Esc 打断一批工具调用时，**未开始的调用补 "Operation aborted" 结果**；1.7.0 `agent-loop` 注释明确「中止信号在 hooks 之前检查」 | 中止语义：`pi-runtime.ts:5129-5149`（execution 状态按 `current.status==='aborted'` 映射）、`pi-runtime.ts:2109`（`isAbortErrorMessage` 结局判定）；权限门 `runtime-permissions.ts:110` / 钩子 `runtime-hooks.ts:868` 将被中止的调用**不再触发** | 代码预期不改；**必须实测**：中止后任务面板/执行卡片不得多出「失败」红条，`agent_settled.aborted` 判定不变 | **观察（高优先）** |
| 6 | **1.6.1** `after_provider_response` 对 4xx/5xx 与**每次重试**也触发（原仅 Codex/Mistral/Radius/Bedrock），1.7.0 进一步覆盖更多传输层 | `runtime-plan-tools.ts:86-92`：该 handler 本就是「失败响应后重挂短提醒」的语义，1.5.2 下对 OpenAI/Anthropic/Google **从未触发过** | 代码不改（升级后行为反而符合设计意图）；实测确认不重复注入、不放大上下文 | **观察（中）** |
| 7 | **1.6.1** bash 工具 schema 新增 `full_output_error`；details 新增 `fullOutputError`（1.6.0 还有 `read` 的 `imageUnsupportedByModel`） | `runtime-shell-kill.ts:1` 用 Pi 工厂生成同名 shell 工具（schema 自动跟随）；`pi-runtime.ts` 的 `tool_result` 渲染不消费 `fullOutputPath` | 代码不改；**已知副作用**：模型可见工具 schema 变化 ⇒ 升级后第一次请求的前缀缓存一次性失效（单次成本，非故障） | **观察** |
| 8 | **1.6.0** `read` 工具不再把「当前模型不支持图片」写进会话，改为 details 字段 + 仅 TUI 提示 | 文本模型会话里 read 图片的 toolResult 文本会变短；我们自己的 `recognize_images` 门控不受影响 | 代码不改；若渲染端有依赖该文案的断言需同步（本次未发现） | **观察** |
| 9 | 模型目录/默认模型连续变更（1.6.0 `gpt-6.2-sol` 成 openai/azure/codex 默认；1.6.1 Mistral 默认；1.7.0 cloudflare/ant-ling/qwen4-max；被删模型 `deepseek-v3.2`、`deepseek-v4-flash`、`gpt-5-chat-latest`、Groq 三款……） | 我们模型名全部来自 Pi 目录、无硬编码；已存配置指向被删模型走 `pickFallbackModel` 回退（`pi-runtime.ts:8688/8725`）；`pi-runtime.ts:6366` 是「Pi 兜底模型后只做纯元数据纠偏」那段 | 代码不改；发版说明写「被删模型会回退」 | **观察** |

**阻断：0 条。需改：0 条。**

### 3.4 顺带拿到的修复（升级收益，不是风险）

| 收益 | 出自 | 对我们的意义 |
| --- | --- | --- |
| MCP 一堆真修复：回显字符串 request ID 的服务器不再超时、超大 Streamable HTTP 事件不再卡秒级、stdio 子进程断开/退出不再残留、退出时等 token 刷新落盘、SSE 仅 CR 行尾可解析、并发刷新共享锁 | 1.5.1/1.6.1 | 我们是 MCP 重用户（桥接 Pi 内置 MCP + 动态 `register/unregister`），这几条正好打在我们的痛点上 |
| `tool_search` 载入的 MCP 工具在 resume/`/reload` 后不再被丢弃 | 1.6.0 | 我们大量用 `exposure` + 动态激活，属于同一路径 |
| 上次压缩后条目极多（约 120k+）的会话加载不再 `Maximum call stack size exceeded` | 1.6.1 | 我们支持长会话与分屏，直接受益 |
| 超大 edit diff 不再 `Maximum call stack size exceeded`，且不在每次 resume 复现 | 1.6.0 | 文件类工具在我们场景里高频 |
| Windows 优先用 PATH 上 `git.exe` 的 Git Bash（Git 2.47+），不再误经 `System32\bash.exe` 走 WSL | 1.6.1 | 我们的 shell 工具 `runtime-shell-kill.ts` + `getShellConfig` 直接受益 |
| 自动重试覆盖面扩大（`Connection closed.`、`ECONNRESET`/`EPIPE`/`ETIMEDOUT`、Cloudflare 525、网关 partial-response、OpenRouter 空响应等） | 1.6.0/1.6.1 | 长跑自动化任务的成功率提升 |
| `undici` 8.12.3 → 8.12.4（6 个安全公告） | 1.6.0 | 传递依赖自动跟随 |
| 模型侧：Copilot/Codex 的 prompt cache 在切 thinking level / 改工具时不再失效 | 1.6.0/1.7.0 | 用户换档位时少花钱 |

### 3.5 与我们完全无关（整段跳过，不验证）

我们是 Electron GUI（自研渲染 + node-pty + xterm.js），不用 Pi 的 CLI/TUI，因此以下变更全部无感：
OSC 7501/7577 程序状态与恢复、Ctrl+Break/`kill -TSTP`/终端模式还原、Kitty/iTerm2 图片、Mermaid 渲染、`/login` `/model` `/resume` `/tree` `/config` 等交互命令、`pi update`/托管安装、`/share`/`/export`、`!`/`!!` 命令、键位提示、Tabby/Wayland/Konsole 终端差异、`--export` HTML、`print/JSON/RPC` 模式输出格式。

---

## 4. 1.7 值得接入的新能力（判断，不展开设计）

| 新能力 | 与我们现有实现的关系 | 判断 |
| --- | --- | --- |
| **OSC 7577 终端会话恢复**（`pi --session <id>`，恢复带 profile / 工具限制 / `--tools` / `-e` / `--skill`） | **不重叠**：这是「终端重启后把 pi 进程拉回来」的协议；我们的会话恢复是 GUI 语义 —— `SessionManager.create/open/continueRecent` + `pidesktop-session-index.json` + `session-scope.ts`（归档/置顶/批量删）+ 自研 `toolNamesFor` 工具归位 | **不接入**。也**不冲突**：我们从不走 CLI 启动路径 |
| **`--agent-dir <dir>`** | CLI 形式 = `PI_CODING_AGENT_DIR`。我们本来就读这个环境变量做路径解析（`gallery-store.ts:33`、`theme-assets.ts:85`），主路径用 `getAgentDir()` | **不接入**（CLI-only，对我们零收益）。唯一值得记的：它印证了「多 profile 目录」是被上游认可的场景，若将来要做「按项目隔离 agentDir」可少踩坑 |
| **codemode `models.generateImages()` 第三参 `{aspectRatio, size}` + Radius 生图** | 我们的图像生成走**技能 + 中转站**（`xjbh-image` / `rolldek-image`），不依赖上游图像 API；Jev 的 `models.classify` 我们用（上游 1.6.1/1.7.0 增强，白拿） | **暂不接入**。理由：需要 Radius/OpenRouter 图像凭据；我们的技能方案已覆盖且可换中转站。列为「观察」，等有人真的需要「模型内直接出图」再评估 |
| **`models.json` 非法值诊断**（1.7.0：`createAgentSessionServices()` 把错误放进 `diagnostics`，SDK 宿主可 `takeUnreportedDiagnostics()` 逐条取） | 我们用的是 `createAgentSession`（`sdk.d.ts` 的返回**没有** `diagnostics` 字段），所以现在拿不到；若要吃这口饭得改用 `createAgentSessionServices` / `createAgentSessionRuntime` | **可选接入（不属本次升级）**。收益：用户手改 `models.json` 写错 `"contextWindow": "32000"` 时能给出真实原因，而不是只剩 `Model "..." not found`。成本：动会话创建主链路（`pi-runtime.ts:6344`），风险与本次升级无关，单独立项 |
| Profile / 工具限制在恢复时保留 | 我们自己的 `toolNamesFor` + `setActiveToolsByName` 已经做了（且比上游更细：角色 overlay、整族开关、无人值守） | **不接入**，也**无冲突** |

---

## 5. 升级执行步骤

起点假设：`git status` 干净（只有 gitignored 产物），`main` 与 `origin/main` 同步。**开工前重跑一次 `git status --short` 确认无别的会话的未提交 `src/**` 改动。**

### 步骤 1：依赖整组移动（一个 commit）

1. `package.json`：
   - `dependencies` 三条 → `1.7.0`（第 18–20 行）
   - `overrides` 四条 → `1.7.0`（第 59–64 行，**`pi-tui` 不能落下**——上游用精确版本钉它，留 1.5.2 会被强制降级并被 `verify-package` 拦下）
2. `npm install`（本地腾讯镜像已确认有 1.7.0）重生 `package-lock.json`。
3. 核对 lock（照抄即可）：

```bash
node -e "
const l=require('./package-lock.json');
const pat=/^node_modules\/@earendil-works\/([^/]+)$/;
for(const [k,v] of Object.entries(l.packages)){const m=pat.exec(k);if(m)console.log(m[1],v.version);}
"
# 期望：7 个包、全部 1.7.0、每包单版本；无嵌套的 1.5.2 残留
```

4. `node .github/scripts/verify-package.cjs --preinstall`（它从 lock 反推期望版本并与 package.json 交叉核对，任一不一致即失败）。
5. 提交：`chore(deps): Pi 运行时 1.5.2 → 1.7.0`（只含 `package.json` + `package-lock.json`）。

### 步骤 2：类型与构建闸（预期零改动）

```bash
npx tsc --noEmit -p tsconfig.node.json    # 单独跑，直接看退出码，别用 | tail 吞掉
npx tsc --noEmit -p tsconfig.web.json
npm run build
```

依据 3.2，预期**零错误**。若出现错误，那就是本报告漏掉的真差异 —— 按 1.7.0 的 d.ts 逐个修，并把差异回填进本文第 3 节。

### 步骤 3：定向回归（本报告第 6 节）

### 步骤 4：文档同步（可选，一个 commit）

- `AGENTS.md` 第 97 行的「同版本整体移动」条目若引用了具体版本号则同步为 1.7.0（该条目当前不硬编码版本，可能无需改）。
- 发版说明补四条用户可见变化：`find` 路径语义、被删模型回退、默认模型变更（`gpt-6.2-sol` 等）、升级后首轮前缀缓存一次性失效。

### 5.1 lock 策略

- **不做 `npm update`**、不做范围化版本升级：只把 `@earendil-works/*` 三处 + 四条 overrides 改成 `1.7.0` 再 `npm install`，让 npm 只重算这一族与 `undici`。
- 生成后**逐条核对**：7 个 pi 包全 1.7.0、`typebox` 仍精确 `1.3.27`（不变）、`undici` 8.12.3 → 8.12.4（唯一预期变化）、没有新增/删除的顶层依赖。
- 若 lock 出现大面积 churn（例如二级依赖全被改到最新），**不要接受**：回退 lock 后改用 `npm install --package-lock-only` 或只对 pi 族 `npm install @earendil-works/pi-coding-agent@1.7.0 --save-exact` 重建。

### 5.2 能否分批？

**不能有意义的拆。** 7 个 pi 包由上游**精确版本互相钉死**（`pi-coding-agent@1.7.0` 的 deps 里就是 `pi-ai@1.7.0` 等），混版会被 npm 装成嵌套双份并被 `verify-package` 判红；我们的 `overrides` 也会把它强行拉平。所以只有「整组到 1.7.0」一个可用状态。唯一可拆的是**交付节奏**：先升依赖 + 跑闸（步骤 1–3），把 codemode 生图 / 诊断接入之类的「吃新能力」事项留到后续独立批次。

---

## 6. 验证清单

> `tsc` 两套配置当前均 exit 0（本次已核实）。升级后 `npm test` 必须**全绿**，且用例总数不下降。

### 6.0 基线实测（2026-11-28，**这条很重要，别拿现在的红灯当升级问题**）

```text
Test Files  5 failed | 400 passed (405)
     Tests  6 failed | 4544 passed (4550)
Duration    54.47s
```

- 规模：**405** 个测试文件 / **4550** 个用例（组成：`src` 下 346 个 `.test.ts` + 56 个 `.test.tsx` = 402；`works/git-manager/graph.test.mjs` 1 个；`.pidesktop/tmp*` 下的历史遗留探针测试 2 个）。
- **6 个失败全部是「源码回归网」测试**（用 `readFileSync` 读源文件文本做断言）：`browser-preview-visibility-wiring`、`browser-tabs-bootstrap-wiring`、`jev-activation`（2 例）、`subagent-browser-wiring`、`tab-hibernation-wiring`。
- **根因不是 pi，是工作区脏**：另一个会话正在改 `browser-preview.ts`（+180 行）、`browser-static-server.ts`（+46 行）等，把 `if (command.visible) this.reviveTabIfHibernated(...)` 改成了多行块，而对应断言还找单行字符串。已实测确认（`git status` 显示 20+ 个 `src/main/**` 未提交改动；`browser-preview.ts:401` 现状为多行 `if`，`tab-hibernation-wiring.test.ts:48` 仍断言单行）。
- **对本次升级的含义**：升级验证必须在**干净树**上做基线（先让并行会话提交，或另开 worktree），否则你会把别人的半成品当成 pi 1.7.0 的回归。本次分析**没有**修改这些文件，也没有为了「让测试变绿」去动别人的活。

### 6.1 启动与会话流

| 验证项 | 做法 | 期望 |
| --- | --- | --- |
| 应用能启动、能建会话 | dev 启动（**由用户执行**，升级会话不要自己去重启宿主） | 首帧正常、模型/thinking 档位正确 |
| 老会话可读 | 打开升级前创建的会话（含大会话，>1000 条） | 消息/工具卡片完整，无 `Maximum call stack` |
| 会话文件格式 | 确认 `CURRENT_SESSION_VERSION` 仍为 3，新会话 jsonl 头部 `version` 未变 | 新旧混用无迁移 |
| 关闭重开 | 关 app 再开，继续同一会话 | 无「会话丢失」、无重复文件（`s.jsonl` / `s-1.jsonl`） |

### 6.2 工具调用管线与权限

| 验证项 | 做法 | 期望 |
| --- | --- | --- |
| 自定义工具全量注册 | 冒烟跑一轮多工具回合（read/write/edit/grep/find/bash + 自定义工具） | 60+ 个工具无「未知工具」错误 |
| 权限门 | 触发需要审批的工具（写文件 / bash） | 审批弹窗出现、拒绝后模型收到结果而非崩溃 |
| 中止语义（**本报告重点**） | 发起一批并行工具调用后立刻点「停止」 | ① 未开始的调用显示**中性「已中止」**而非红色失败；② `agent_settled` 判为 `aborted`；③ 任务面板无残留 running；④ 权限门未被中止调用触发（预期行为） |
| shell 工具覆盖 | `runtime-shell-kill` 的 bash/powershell 同名工具 | 「按命令停止」可用，schema 与 Pi 内建一致（新增的 `full_output_error` 不影响调用） |
| 计划模式提醒重挂 | 让 provider 返回 4xx/5xx（用错误 key 或断网）后重试 | `runtime-plan-tools.ts:86` 逻辑生效且**只注入一次**、不重复放大上下文（1.5.2 下对 OpenAI/Anthropic 从不触发，属新行为） |

### 6.3 MCP 连接

| 验证项 | 做法 | 期望 |
| --- | --- | --- |
| 静态服务器连接 | 启动带 2–3 台 MCP 服务器（stdio + HTTP）的会话 | 工具进注册表、`mcp_servers_change` 触发、无「configErrors is not iterable」 |
| 动态增删 | 会话内添加/停用/删除服务器（`reapply`/`remove`/`resync`） | 连接建立/关闭正确，stdio 子进程无残留 |
| 角色级禁用 | 角色 overlay 关掉某服务器 | 工具 `exposure:"hidden"`、不进模型前缀 |
| 会话销毁 | 关会话/ park / 退出应用 | 无残留子进程、无 `EBUSY` |
| OAuth 服务器（若有凭据） | 走一次登录 | 回调正常、token 刷新不破坏登录（1.5.x 修复） |

### 6.4 codemode

| 验证项 | 做法 | 期望 |
| --- | --- | --- |
| 基本执行 | 让模型跑一段 codemode（读文件 + 调工具） | 输出分块正常（`==> text N/M <==`、`<console_output>`） |
| 并发 | 触发 3 个并行脚本 | 第 3 个排队等待（≤60s）而非立即失败 |
| `models.classify`（Jev） | 设置里开 Jev 快速决策并触发一次 | 结果带 `responseId`（新增字段，不影响既有消费） |

### 6.5 打包产物冒烟

| 验证项 | 做法 | 期望 |
| --- | --- | --- |
| 构建 | `npm run build` | 退出码 0 |
| 包内容一致 | `node .github/scripts/verify-package.cjs --preinstall` | 通过（lock 反推的 pi 版本 = 1.7.0） |
| 安装包冒烟（发版步骤，**需用户同意后**） | CI 出包 → 静默安装 → 启动 | 首屏正常、能建会话、MCP 能连、内置 skill 齐备 |
| 体积 | 对比上一版 `dist` 安装包体积 | 变化应在噪声内（本次无新增大依赖，仅 `undici` 补丁版） |

---

## 7. 风险与未确认项

### 7.1 已核实（有证据，别再回头怀疑）

1. 本仓锁定 **1.5.2**，目标 1.7.0，npm `latest` = 1.7.0，腾讯镜像已有 1.7.0。
2. 1.7.0 发布 2026-11-27T17:01:43Z（日报状态行 + 包内 CHANGELOG `## [1.7.0] - 2026-11-27`）。
3. **用 1.7.0 真实 d.ts 对全仓 `tsc` = 0 错误**，且做过「paths 未生效」与「1.7 独有符号」双向对照，不是假绿。
4. 我们用的 52 个符号、17 个扩展事件、`McpExtensionOptions`、`createAgentSession` 选项、`CURRENT_SESSION_VERSION=3`（会话格式不变）**全部兼容**。
5. 被上游删除的 5 处导出/模块我们**零引用、零深层 import**。
6. 1.6.0/1.6.1/1.7.0 的 3 条 changelog breaking 全部落在我们不使用的面上（pi-tui 组件、Pi settings notices、安装遥测）。
7. 7 个 pi 包在 **Node 22.17** 下全部加载成功，`SessionManager`/`SettingsManager`/`DefaultResourceLoader`/`createMcpExtension`/`createCodemodeExtension`/`createBashToolDefinition` 均能构造（实测脚本见附录）。
8. **Electron 43.2.0 内置 Node 24.18.0 / Chromium 150**（实测 `process.versions`）⇒ `engines: >=22.19.0` 满足；且 1.5.2 的 engines 完全相同，**不是新增约束**。
9. `pi-schema` / `pi-codemode` 的 `.d.ts` 在两版之间**完全没变**。
10. 我们没有任何「终端会话恢复」相关代码，1.7.0 的 OSC 7577 / `--agent-dir` 与现有实现**不重叠也不冲突**。

### 7.2 待验证（真升级时才会暴露）

| # | 待验证项 | 为什么会不确定 | 怎么验 |
| --- | --- | --- | --- |
| V1 | 中止路径的真实结果形态（多一条 "Operation aborted" toolResult、hooks 不再触发） | 只有 d.ts 注释与 changelog 描述，没有实测；我们的 `isAbortErrorMessage` / execution 状态机是按 1.5.2 的形态写的 | 6.2 的中止用例 + `hooks-agent-end-settle.test.ts`、`runtime-abort-question-wiring.test.ts` |
| V2 | `after_provider_response` 扩大覆盖面后是否导致提醒重复注入 | 1.5.2 下我们对 OpenAI/Anthropic 从未收到过错误事件，属于**全新执行路径** | 6.2 的计划模式用例（构造 4xx） |
| V3 | `find` 相对路径语义改变后模型命中率是否下降 | 行为变更，非类型变更；我们默认开 `find` | 冒烟：让模型在多级目录找文件；观察是否需要给系统提示词补一句「跨层用 `**/`」 |
| V4 | bash/read 工具 details 字段新增后，前端渲染与测试断言是否漏掉 | 我们不消费 `fullOutputPath`，但可能有测试断言 details 形状 | `npm test` 全绿 + 人工看一次 bash 截断输出卡片 |
| V5 | 升级后首轮前缀缓存失效的实际金额 | 工具 schema 变化必然失效一次，但金额取决于用户模型 | 发版说明里说清；不需要代码改 |
| V6 | 大型真实会话（1000+ 条）在新版下的加载耗时 | 上游修了 120k 条目栈溢出，可能顺带影响加载路径 | 冒烟打开最老/最大的那个会话 |
| V7 | 已存配置指向被删模型时的回退提示 | 我们有自己的「模型纠偏」逻辑，两套回退可能叠加 | 冒烟：把某 agent 的模型改成 `deepseek-v3.2` 后开新会话 |

### 7.3 明确排除的伪风险（免得下次会话当成问题）

- `tsc` 单文件报 `TS6142 --jsx is not set`、`NodeListOf` 不可迭代等：那是命令行没带项目配置造成的，**与本次升级无关**；请用 `package.json` 的 `tsc --noEmit -p tsconfig.*.json` 或 `npm run build` 复核（本次已复核，均 exit 0）。
- `undici` 的 `EBADENGINE` 警告（要求 Node ≥22.19.0 而系统 Node 是 22.17.0）：1.5.2 的 undici 8.12.3 **已经是同一要求**，且实际运行环境是 Electron 的 Node 24.18.0 ⇒ **不是新增风险，也不是本次升级引入的**。
- `pi-telemetry` 包仍然存在 ≠ 安装遥测还在：1.7.0 移除的是 `/api/report-install` 上报与对应设置/环境变量，包本身留给其它遥测用途。我们从不引用它。

---

## 附录：本次分析的可复现证据

| 产物 | 位置 | 说明 |
| --- | --- | --- |
| import 面清单（131 条，含文件:行:符号） | `.pidesktop/pi-imports.json` | 由 `.pidesktop/pi_surface.py` 生成，gitignored |
| 1.7.0 类型检查配置 | `.pidesktop/tsconfig.pi170.json` | paths 映射到仓库外临时安装；**不要提交** |
| 1.7.0 类型检查结果 | `EXIT=0`，0 行输出 | 对照组：`.pidesktop/tsconfig.ctrl.json` + `.pidesktop/probe/ctrl.ts`（用 1.7 独有符号验证解析生效） |
| 1.7.0 包与解包 | `/d/_pi170probe/x/*`（仓库外 8MB+） | 6 个 `.tgz` + 解包目录 |
| 1.7.0 独立安装 | `/d/_pi170probe/proj` | 123 个包，含 pi-tui/pi-codemode/pi-mcp/pi-schema/pi-telemetry |
| 运行时冒烟脚本 | `/d/_pi170probe/proj/smoke.mjs` | 7 包加载 + 6 个工厂构造 |
| Electron 运行时探测 | `/d/_pi170probe/enode/main.cjs` | 输出 `ELECTRON_43.2.0_NODE_24.18.0_CHROME_150.0.7871.129` |
| 上游 changelog 原文 | `/d/_pi170probe/x/earendil-works-pi-coding-agent-1.7.0/package/CHANGELOG.md` | 6801 行，权威 |

> 清理：`.pidesktop/` 下的临时文件均为 gitignored；`/d/_pi170probe` 是仓库外目录，可随时整个删除。本次**没有**改动 `package.json` / `package-lock.json` / `src/**`，也没有提交任何 commit。
