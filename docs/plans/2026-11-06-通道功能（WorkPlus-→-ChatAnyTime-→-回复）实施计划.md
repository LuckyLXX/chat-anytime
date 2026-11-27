# 通道功能（WorkPlus → ChatAnyTime → 回复）实施计划

## 1. 背景与目标

内网 IM 是 WorkPlus：外部脚本已能读本地 SQLite 增量消息、并通过 CDP 自动回复（目前是文本匹配）。本次要做的是把「回复的生成」换成 ChatAnyTime：**消息进入 ChatAnyTime，在指定助手角色下开会话，模型生成回复，回复文本交回外部脚本去发送**。

用户明确要求（2026-11-19 会话）：
1. 新增「通道」功能，走它收外部消息；
2. **通道会话单独一个会话页面**，不和普通工作区会话混在一起；
3. 设置页里能对通道做配置。

明确不做（本次范围外）：飞书/企微适配器、附件与图片收发、流式回传 IM、群成员/多机器人协同、通道会话进侧栏主列表。

## 2. 已确认的现状事实（探索结论，带出处）

- 会话磁盘布局只有一个生成器：`agentWorkspaceSessionDir()`（`src/main/session-scope.ts:128`）→ `<agentDir>/chatanytime-sessions/<agentId>/<workspaceHash>/`。
- 会话枚举只下钻一层：`listSessionScopes`（`src/main/session-catalog.ts:91`）把 `<agentId>` 的直接子目录当「工作区会话目录」，并用 `NON_WORKSPACE_DIR_NAMES`（`session-catalog.ts:55`）排除 `todos/plans/checkpoints/delegations/design-mode/computer-mode/team-mode`；`listSessionSummaries`（`session-summary-cache.ts:283`）只处理传入目录的直接 `*.jsonl`，不递归。
- `SessionSummary.workspace` 来自会话文件首行 `cwd`，与「文件放在哪」无关；`agentId` 来自所在 scope。→ 换根不会改 workspace 归属。
- 会话归属解析：`resolveSessionOwner`（`session-catalog.ts:268`）三级（摘要 → live → `pathIsWithin(scope.dirs)`）；`session.open` 的归属校验第三条件是 `pathIsWithin(<agentDir>/chatanytime-sessions/<agentId>, target)`（`pi-runtime.ts:5554-5557`），所以**只要文件仍在 `chatanytime-sessions/<agentId>/` 之下就能冷开**。`agentIdFromSessionPath`（`pi-runtime.ts:4046`）取第一段。
- sidecar（todos/plans/design-mode/computer-mode/team-mode/checkpoints/tool-audit/子代理）路径键是 `agentId + sessionId`，与会话文件位置解耦；`deleteSessionByPath` 的 `deleteRoot` 固定 `chatanytime-sessions/<ownerAgentId>`（`pi-runtime.ts:5359-5394`）。
- 自动化的后台会话是现成模板：`runBackgroundAutomationTask`（`pi-runtime.ts:1388`）→ `SessionManager.create(cwd, dir)` + `createSession({ skipActivate, agentOverride, workspaceOverride, modelOverride, accessModeOverride, unattended, noGenerationGuard, sessionOrigin })`。`createSession` 会 `mkdirSync` 会话目录（Pi `SessionManager` 构造函数 648-650），并在首建时 `appendCustomEntry("pidesktop.session.origin", origin)`（`pi-runtime.ts:4228`）。
- 回复文本已有现成函数 `lastAssistantText(record)`（`pi-runtime.ts:1313`）；整次回复结束的唯一正确时机是 Pi 的 `agent_settled`（`pi-runtime.ts:3480` 已有 case）。
- 来源标记：`SessionOrigin` 现在的 `kind` 是**单值字面量 `"automation"`**（`shared/protocol.ts:1595`），`normalizeSessionOrigin`（`shared/session-origin.ts:29`）用 `!== "automation"` 硬拒 → 不改这里，通道标记会被静默丢弃。
- 列表过滤/搜索/最近会话各有独立入口：`lib/session-view.ts:18`、`session.search` 的 `showAutomation`（`protocol.ts:2405`）、`pickRecentSession` 的 `includeAutomation`（`session-catalog.ts:310`）。
- UI：整页 = 「`App.tsx` 一个布尔 state + `useExitPresence` + `work-area` 加 `xxx-open` class + `work-area` 内 `z-index:37` 覆盖层」；`.panel-dock`(41)/`.panel-dock-fab`(40) 更高，新整页必须补 `display:none`（`styles.css:1578-1579` / `3542-3543` 是范例）。设置 tab 注册点是 `App.tsx:265` 的 `SettingsTab` 联合、`:456` 的 nav + 内容三元链（`AppearanceSettings` 是兜底，必须插在它之前）、`:2609` 的命令面板 tab 表。
- 主题契约：新增 `data-pane`/`data-control` 名字必须同步 5 处镜像（`AGENTS.md`、`docs/theme-guide.md`、`skills/pidesktop-theme-creator/SKILL.md`、`references/variables.md`、`scripts/check_theme.py`）并改计数断言（`src/main/skill-store-wiring.test.ts:158-160`）；`SettingsTab` 的完整字符串被 `src/main/skill-store-wiring.test.ts:120` 钉死（改类型必红，属预期）。
- 主进程已经有 loopback HTTP 服务的先例与纪律：`src/main/browser-static-server.ts`（`listen(0, "127.0.0.1")` + token 路径）与 `src/shared/panel.ts`（动作白名单 + 体积上限 + 「可猜的写入口不值得存在」）。
- main→utility 与 utility→main 的 request/response 已有两套成熟范例：`RuntimeCommand` 的 `browser-automation.result`（`protocol.ts:2556`）与 `RuntimeMessage` 的 `design-snapshot.request`（`protocol.ts:2662`），都靠 `requestId` 关联。

## 3. 关键决策（含理由）

**D1 通道会话落盘位置：`<agentDir>/chatanytime-sessions/<agentId>/channels/<channelId>/`**
- 满足「不跟工作会话目录在一起」的语义：它不在任何 `<workspaceHash>/` 里，磁盘上与工作区会话分开；UI 上另开页面。
- 代价最小：`session.open` 的 `pathIsWithin(ownerRoot)` 天然放行；`deleteSessionByPath` 的 sidecar 根天然正确；`agentIdFromSessionPath`、两个索引的 agent 分区天然正确。
- 已排除替代方案 `<agentDir>/pidesktop-channels/...`：会让 `resolveSessionOwner`/`ownerAgentIdForSessionPath` 直接抛「会话不属于任何已配置的助手」，`session.open` 冷开被拒，首屏水合丢行，sidecar 根与清扫全部失效（探索报告第 7 节有逐条依据）。

**D2 入口传输：main 进程里的 loopback HTTP 服务（`127.0.0.1`，默认随机端口）+ 全局 Bearer token**
- 外部脚本 `POST /channels/{id}/messages` 一次调用拿回复（长等），超时降级 202 + `GET /replies/{requestId}` 轮询。
- 理由：服务端不需要 shell/模型配置，`curl` 可自测；token 与端口可持久化；比文件信箱更容易做「测试连接」按钮与错误可见。
- token 与真实端口存 `<agentDir>/pidesktop-channels.json`（main 独占读写，原子 tmp+rename），**不进 settings、不进渲染端全量 settings 推送**；UI 通过 `channel.status` 命令单独取（提供「复制 / 重置 token」）。

**D3 回复提取只用 `agent_settled` + `lastAssistantText(record)`**
- 绝不用 `agent_end`（重试/压缩恢复/排队 follow-up 会再来一轮，会发半句或重复发）。
- 结局判定复用 `resolveRunOutcomeStatus`：aborted/失败 → 返回 `status:"error"`，外部脚本据此回退到现有文本匹配规则（旧能力不丢）。

**D4 会话粒度：一个外部对话（conversationId）= 一个通道会话，首次新建、之后复用**
- 映射 `(channelId, conversationId) → { sessionId, path }` 持久化在 `<agentDir>/pidesktop-channels.json`；会话被删则下次消息自动重建。
- 同一对话的消息**串行**（Pi 忙碌时用 `streamingBehavior:"followUp"` 排队，与 `runSessionBoundAutomationTask` 同纪律）。

**D5 通道会话默认不带工具**（`createSession` 新增 `noTools` 选项）：
- 内网对方发来的文本属不可信输入，「一句话指挥 AI 跑 shell」的风险必须从能力上掐掉；需要工具时在设置里显式打开（M1 只做开关，不做逐工具白名单）。

**D6 打开通道会话不得篡改全局工作区**
- `session.open` 现状会对任意会话执行 `workspace = recordWorkspace; touchRecentWorkspace(workspace)`（`pi-runtime.ts:5568-5569`），打开通道会话会把用户当前工作区切走。改为：`origin.kind === "channel"` 时**照常激活但跳过 workspace/recents/lastWorkspace 的改写**。

## 4. 实施步骤

### M1 · 后端打通（先全绿再动 UI）

**S1 类型与共享纯逻辑**
- `src/shared/protocol.ts`
  - `SessionOrigin` 改为可辨识联合：`{ kind:"automation"; taskId; taskName?; runId? } | { kind:"channel"; channelId; channelName; conversationId; peerName? }`。
  - 新增 `ChannelConfig`：`{ id; name; enabled; agentId; model?: {provider,id}; accessMode: AccessMode; workspace?: string; allowPeers: string[]; noTools: boolean; timeoutMs: number; maxReplyChars: number }`。
  - `Settings` 新增顶层字段 `channels: ChannelConfig[]`（须同步 `settings-store.test.ts` 的「every top-level settings key」断言）。
  - `RuntimeCommand` 新增：`channel.message`（main→utility 投递，带 `requestId`）、`channel.status`（UI 查询服务状态与 token）、`channel.rotateToken`、`channel.resetConversation`、`channel.test`（本地自环测试，不经过 HTTP）。
  - `RuntimeMessage` 新增：`channel-reply`（utility→main→renderer，`{ requestId, channelId, conversationId, status:"replied"|"error"|"pending", text?, sessionId?, durationMs?, error? }`）、`channel-server`（`{ running, port?, error? }`）。
- `src/shared/session-origin.ts`：`normalizeSessionOrigin` 分支化（automation 保持原判定；channel 需 `channelId` + `conversationId` 非空），新增 `isChannelSessionSummary`，`isAutomationSessionSummary` 保持不变。
- **新增** `src/shared/channel.ts`：纯逻辑 —— `channelConversationKey()`、`allowPeer()`（白名单匹配，空数组=拒绝全部）、`normalizeInboundText()`（去空白/长度上限）、`composeUserMessage()`（`[WorkPlus 张三] 正文` 形态，仅作消息前缀，不进系统提示词）、`replyTextForExternal()`（去 markdown 围栏/标题/加粗星号、压空行、按 `maxReplyChars` 截断）、`isDuplicate()`（LRU 去重键）、`nextTimeoutAt()`。
- **新增** `src/shared/channel.test.ts`：覆盖上述纯函数（白名单空/通配/大小写、清洗与截断、去重、前缀格式）。

**S2 main 侧通道服务与配置**
- **新增** `src/main/channel-store.ts`：`<agentDir>/pidesktop-channels.json` 的读写（原子 tmp+rename），内容 `{ token, port, conversations: { "<channelId>|<conversationId>": { sessionId, path, updatedAt } }, dedupe: string[] }`；`rotateToken()`、`bindConversation()`、`forgetConversation()`、`pruneMissing()`。单测 `channel-store.test.ts`（原子写、坏文件回空视图不覆盖、并发写队列）。
- **新增** `src/main/channel-server.ts`：`createChannelServer({ getConfig, dispatch, store, limits })` → `start()/stop()/status()`。
  - 路由：`POST /channels/:id/messages`、`GET /channels/:id/replies/:requestId`、`GET /health`。
  - 严格纪律：只 `listen(0,"127.0.0.1")`；`Authorization: Bearer <token>` 常数时间比较；body ≤ 64 KB；JSON only；未知路径 404；通道 disabled/不存在 404；白名单拒绝 403；同一 `dedupeKey` 重复 200 + 原 replyId。
  - 挂起表 + `timeoutMs` 超时 → 202（保留 pending 供轮询 10 分钟）。
  - 单测 `channel-server.test.ts`：真起 loopback 服务 + 假 dispatcher，覆盖 401/404/403/413/200/202/dedupe/stop 释放端口。
- `src/main/index.ts`：启动时读 settings 起服务；`settings.save` 变更时按需重启（端口/开关/通道列表变化）；`channel.message` 先经 `updateSettings`（无），再把命令转发给 utility；`channel-reply` 按 `requestId` 兑现挂起 HTTP；`channel.status` / `channel.rotateToken` 在 main 直接应答（无需 utility）。服务状态随 `snapshot` 或 `channel-server` 推送回渲染端。

**S3 utility 侧通道运行时**
- `src/main/pi-runtime.ts`：
  - `case "channel.message"`：校验配置 → 解析角色（`resolveAutomationAgent` 同款：找不到就报错）→ 查/建会话：
    - 目录：`join(getAgentDir(), "chatanytime-sessions", agentId, "channels", channelId)`
    - cwd：`channel.workspace` 或 `<agentDir>/pidesktop-channels/workspace/<channelId>`（幂等 mkdir，避免 `readOnlyReasonFor` 把会话置只读）
    - `SessionManager.create(cwd, dir)` + `createSession({ skipActivate:true, agentOverride, workspaceOverride, modelOverride, accessModeOverride, unattended:true, noGenerationGuard:true, noTools, sessionOrigin:{kind:"channel", channelId, channelName, conversationId, peerName} })`
    - 首建后 `manager.appendSessionInfo("通道 · <channelName> · <peerName>")`（照 `自动化 · ` 的做法，失败只 warn）
  - 同对话串行：record 上挂 `channelQueue`/`channelInFlight`；忙碌时 `prompt(text, { streamingBehavior:"followUp" })`，空闲时走 `session.prompt` 并复刻 `runSessionBoundAutomationTask` 的 `beginTurn/completeTurn/emitState` 纪律。
  - 回复捕获：在现有 `agent_settled` 分支里，若该 record 有 `channelInFlight` → 取 `lastAssistantText(record)` → `post({type:"channel-reply", ...})`（用 `resolveRunOutcomeStatus` 判 aborted/failed → `status:"error"`）→ 清标记。
  - `channel.test`：对配置的通道做一次「不落盘会话」的自环（`--no-session` 等价的临时会话或直接创建后删除），只验证模型与角色可用，返回耗时。
  - `channel.resetConversation`：`forgetConversation` + 若是 live 会话则 `disposeRecord`。
- `createSession` 新增 `noTools?: boolean`：会话建成后 `session.setActiveToolsByName([])`（复用现有工具集 reconcile 路径），并保证后续 MCP/skill 变化不会把它们加回来（同一 `toolNamesFor` 纪律）。
- `session.open`：`origin.kind === "channel"` 时跳过 `workspace = recordWorkspace; touchRecentWorkspace(workspace)`（D6）。

**S4 通道会话进枚举但不进侧栏**
- `src/main/session-catalog.ts`：`NON_WORKSPACE_DIR_NAMES` 增加 `"channels"`；`SessionScope` 增加 `channelDirs`（`<agentId>/channels/*`）；`summarizeAllSessions` 把它们并入 `scanDirs`（`listSessionSummaries` 不递归，必须显式传入），`agentId` 仍来自 scope。
- `src/main/pi-runtime.ts`：`agentSessionDirectories` 补 `channels/*`（保证自动化绑定/回看仍能找到文件）；`pickRecentSession` 排除 channel（与 automation 同款 `includeChannel:false`）；`session.search` 增加 `showChannel` 并按 origin 过滤。
- `src/renderer/src/lib/session-view.ts`：`SessionViewOptions` 加 `showChannel?: boolean`（默认 false）+ `visibleInView`/`archivedSessionCount` 对称判定；`App.tsx` 传 `showChannel:false`（本期不加侧栏开关，入口就是通道中心）。
- 单测：`session-catalog.test.ts` 加「channels 目录被扫、不被当工作区」；`session-view.test.ts` 加 `showChannel` 用例。

**M1 验收**：`npm test` 全绿；`npm run build` 通过；按文档手测 `curl` 全链路（外部脚本可用假 dispatcher 前的真实模型跑一次）。

### M2 · 界面（通道中心 + 设置页）

**S5 通道中心整页**（新增 `src/renderer/src/ChannelCenter.tsx`）
- 骨架抄 `MemoryCenter.tsx`（header + 内容 + 关闭钮），行为抄 `AutomationCenter.tsx` 的列表/详情。
- 左栏：通道列表（名称、启停状态、端口、启用开关 `role="switch"`）；每通道下按对端分组的会话（来自 `currentSessions` 里 `origin.kind==="channel"` 的项，用 `isChannelSessionSummary` 判定）。
- 右栏：对端详情（对端名、最近回复、消息数、最后活跃时间）+ 动作：打开会话（`session.open` → 关闭中心）、重置记忆（`channel.resetConversation`）、删除会话（`session.delete`）、发一条本地测试（`channel.test`）。
- 底部：最近 20 条收发记录（内存态，来自 `channel-reply` 推送；重启清空，M3 再落盘）。
- 钩子：`data-pane="channel-center"`、`data-control="channel-center-back|refresh|open-session|reset|delete|test|toggle|copy-endpoint"`。
- `App.tsx` 9 处接线（import、state、`openChannelCenter/closeChannelCenter` + 向 6 个既有 open 里加互斥清场、`useExitPresence(...,160)`、`work-area` class、渲染分支、展开侧栏入口 `channel-center-open-nav`、折叠窄条入口、命令面板 `view.channel`）。
- `styles.css`：`.channel-center` 块（`z-index:37`、`inset:0`、进场/退场 animation 复用 `automation-center-in/-out`、`prefers-reduced-motion` 与 `html[data-ui-motion="off"]` 双保险），**并补 `.work-area.channel-center-open .conversation-pane .panel-dock, .panel-dock-fab { display:none }`**（否则 z-index 40/41 的浮层会压在新页面上）。

**S6 设置页「通道」tab**（新增 `src/renderer/src/ChannelSettings.tsx`）
- 骨架用 `HooksSettings.tsx` 的 `.resource-page`；`data-pane="channel-settings"`。
- 每个通道一张卡：名称、绑定角色（`settings.agents` 下拉）、模型（可空 = 角色默认，复用 `ModelSelect`）、访问模式、工作目录（可空 = 内置通道工作区）、白名单（逗号/换行输入，展示为 chip）、不带工具开关、超时、回复字数上限、启用开关。
- 顶部：服务状态行（运行中/端口/错误）、`复制接入地址`、`重置 token`、`新建通道`。
- 命令：`settings.save`（通道配置走这里）/ `channel.status` / `channel.rotateToken` / `channel.test`；保存失败走 `await + catch` 的错误行（`MemoryCenter.tsx:110-121` 模式，`send` 本身永不 reject）。
- `App.tsx` 4 处：`SettingsTab` 加 `"channel"`、nav 按钮、内容分支（插在 `appearance` 之前）、命令面板 `settingsTabs` 表；同步 `src/main/skill-store-wiring.test.ts:120` 的断言字符串。
- 注意：`.settings-tabs` 无滚动、按钮 `min-height:38px`，第 11 个 tab 在 ~600px 高窗口可能被裁 —— 顺带给 `.settings-tabs` 加 `overflow-y:auto`（一行 CSS，属本次必需的可达性修复）。

**S7 主题契约与测试**
- 5 处镜像同步新增的 pane（`channel-center`、`channel-settings`）与全部 control 名；`check_theme.py` 的 `KNOWN_PANES`/`KNOWN_CONTROLS` 登记；`SKILL.md` 计数与 `skill-store-wiring.test.ts:158-160` 同步更新。
- 新增测试：`ChannelCenter.test.tsx`（假 send + 点击 + pane 钩子）、`ChannelSettings.test.tsx`（tab 钩子 + 命令 payload）、`src/main/channel-center-wiring.test.ts`（App.tsx 9 处接线 + 5 处镜像 + store/runtime 接线，照 `memory-v4-wiring.test.ts` 结构）、`src/renderer/src/lib/session-view.test.ts` 补 `showChannel`。
- `store.ts`：`DesktopState` 加 `channelActivity`/`channelServer`、`handleRuntimeMessage` 加 `case "channel-reply"`（认领 requestId、截断保留 20 条）、初始 state 与 bootstrap 水合两处都补默认值；`demo-api.ts` 加 `case "channel.*"` 并**如实抛中文原因**（不伪造成功）。

## 5. 验证方式

1. `npm test`（全量，含新增 6 个测试文件与 3 处既有断言更新）。
2. `npm run build`（`tsc --noEmit` 双工程 + electron-vite build）。
3. 端到端探针（写进交付说明，不依赖 WorkPlus）：
   - 起应用 → 设置里新建通道 → 复制地址与 token；
   - `curl -H "Authorization: Bearer $T" -d '{"conversationId":"c1","peerName":"张三","text":"你好"}' http://127.0.0.1:<port>/channels/<id>/messages` → 返回 `status:"replied"` 与文本；
   - 通道中心能看到该会话与收发记录；点开能继续聊；侧栏工作区列表不出现该会话；
   - 重复同一 `dedupeKey` → 不重复生成；停用通道 → 404；改 token → 401。

## 6. 风险与假设

- **预期会红的既有断言**（改完必须同步，不是回归）：`src/main/skill-store-wiring.test.ts:120`（SettingsTab 字符串）、`:158-160`（pane/control 计数）、`automation-panel-wiring.test.ts` 的 5 镜像检查（新增名字后仍应通过，但镜像文件必须同步改）。
- **静默失效点**（最危险）：`normalizeSessionOrigin` 若不分支，通道 origin 会被丢弃 → 会话既不在通道中心、也不被侧栏隐藏，且**无任何报错**。
- **`session.open` 工作区劫持**：不改就会被打开通道会话时切走全局工作区并写 recents（D6 必须落实，并加一条源码断言测试）。
- **扫描深度**：`listSessionSummaries` 不递归，`channels/<channelId>/` 必须显式加入 `scanDirs`，否则通道会话在重启后从列表消失（只在 live 期间可见）。
- **`pruneVanishedSessions`**：未落盘（首条助手消息前）的通道会话只靠 `liveSessions` 回填；若实现漏了 backfill，新建但未回复的对话会在 500ms 刷新后消失。
- **附件/长文本**：WorkPlus 侧可能发来图片或超长文本；M1 只处理纯文本并截断（`normalizeInboundText`），附件记 `[图片]` 占位，不做下载。
- **合规**：模型是内网本地模型（用户已确认），通道默认无工具、无网络工具，只有模型推理；token 本地文件权限依赖 OS（Windows 无法真正设 0600，属已知限制，文档写明）。
- **假设**：WorkPlus 侧脚本是唯一调用方且与 ChatAnyTime 同机（用户已确认）；`conversationId` 由脚本生成且稳定（建议用会话类型+会话 id）；回复文本由脚本负责 sanitize 后经 CDP 发送，应用只做轻度纯文本化。
