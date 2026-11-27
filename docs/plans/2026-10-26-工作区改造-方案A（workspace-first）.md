# 工作区改造：workspace-first（方案 A）

> 状态：已实施（2026-10-26；实现与验证见 `docs/迭代记录/2026-10.md`）
> 日期：2026-10-26（评审修订同日，修订清单见 §9）
> 范围：工作区模型、跨助手会话列表、工作区级资源加载、计划移交、后台定时任务、侧栏与顶栏交互
> 关键决策：采用 workspace-first；工作区是会话/项目配置/自动化任务的容器，助手是会话的配置层

## 1. 背景与目标

当前实现是“助手优先 + 工作区投影”的混合模型：

- 侧栏按助手分，`settings.agentWorkspaces` 记每个助手最后使用的工作区；
- 一个助手可以挂多个工作区分组，同一个工作区又可以被多个助手使用；
- `settings.defaultWorkspace` 是全局兜底，但 UI 上默认工作区只是一个普通分组；
- 全局 `workspace` 运行时变量又会被分屏、后台任务、计划移交等跨会话操作当作隐式输入。

这导致的实际冲突（已在前一轮分析中逐项确认）：

1. 「移除工作区」的确认数量来自当前视图过滤后的 `group.sessions`，实际却删除该目录下当前助手的全部会话（含归档、搜索不可见、运行中的 live 会话），可能误删。
2. 「移除工作区」把“从列表移除”和“永久删除会话”绑成一个动作，归档安全垫被绕过。
3. 默认工作区没有特殊标识，移除后立即在原目录补空白会话，分组复活；新助手又永远落默认，无法真正清理。
4. 后台定时任务的 `workspace` 只是展示元数据，执行时使用触发时的全局工作区；跨助手任务会跑进当前激活助手的项目。
5. 计划批准 `handoffPlanToNewSession` 要求 `source.workspace === 全局 workspace`，分屏/切工作区后批准直接失败。
6. 项目级 Skill / 子智能体 / 钩子/命令仍从全局 `workspace` 加载，跨工作区会话会拿到错误项目资源；MCP 只有「会话注册 + 配置监听」这一条读路径按 record（`mcpConfigPaths(recordWorkspace)` 与 `watchMcpConfigFiles(record)`），面板摘要 `rebuildMcpSummariesFromConfig()` 与全部 server 管理命令（save / toggle / delete / auth）仍按全局 `workspace`——整体仍是两套作用域。
7. `settings.workspace` 旧字段没有真正退役；`agentWorkspaces` 与 `defaultWorkspace` 的边界组合造成重启回潮、默认变更不彻底、归档当前助手时把旧工作区带进默认助手。
8. main/utility 双写 settings：main 在命令执行前先写 `agentWorkspaces/currentAgentId`，utility 失败时无法回滚。
9. 路径即身份但缺少缺失目录检查；移动/重命名项目后旧会话组仍显示，工具 cwd 已不存在。

用户已确认采用方案 A，并选定：

1. **多工作区列表模式**：侧栏顶层列出所有工作区，展开后看各自会话。
2. **跨助手显示**：同一工作区下所有助手的会话都显示，用助手徽标区分。
3. **全部保留并归并**：现有所有助手会话按工作区归入列表，不丢历史；`agentWorkspaces` 降级为历史提示，不再参与工作区归属。

目标模型：

- **工作区**：目录路径 + 会话集合；跨助手共享；顶栏可切换；侧栏可看到空工作区（来自最近列表）。
- **会话**：属于一个工作区，记录创建它的助手。
- **助手**：会话的配置（提示词/模型/技能/工具/记忆）；可以服务多个工作区，不是工作区所有者。
- **用户设置**：全局默认值 + 最近工作区；项目级配置继续留在 workspace 下的现有 `.pidesktop-*` 文件。

## 2. 最终架构决策

### 2.1 状态职责唯一化

| 状态 | 新职责 |
|---|---|
| `record.workspace` / `SessionSummary.workspace` | 会话归属的唯一事实来源 |
| `SessionSummary.agentId`（新增，必填） | 会话由哪个助手创建；**唯一新增字段**，徽标名与「已归档助手」由渲染端用 `settings.agents` 解析 |
| `RuntimeSnapshot.agentId` / `agentName` | **当前激活会话**的助手（不是设置页的默认助手） |
| `settings.currentAgentId` | 没有激活会话时的默认助手；由 `runtime-context` 在激活成功后持久化 |
| `settings.lastWorkspace`（新增） | 全局最后工作区；由 `runtime-context` 在激活成功后持久化 |
| `settings.defaultWorkspace` | 首次启动/最近工作区失效时的兜底 |
| `recentWorkspaces` | 全局已知工作区清单（含空工作区），上限从 15 提到 30；侧栏和顶栏共用 |
| `agentWorkspaces` / `workspace`（旧） | 仅迁移期读取，不再写入、不再出现在 UI |

`currentAgent` 运行时变量定义为“当前激活会话的助手；没有激活会话时取默认助手”。`activate()` 每次从 `record.agent` 同步它；`snapshot.agentId/agentName` 永远来自激活 record，而不是 `settings.currentAgentId`。任何 UI 读取“当前助手”的地方（MemoryPanel、QuestionPanel、AutomationSettings owner、AutomationRuns 跨角色判断、AgentSettings 使用中徽标）统一改用 `snapshot.agentId`。

**为什么只加 `agentId` 一个字段（评审结论）**：`SessionSummary` 是每轮 `refreshSessions` 都要重建并经 IPC 传输的结构，`agentName/agentArchived` 只是 `agentId` 对 `settings.agents` 的投影——渲染端本来就持有全量 agents，本地解析零成本。做成必填字段会打断约 40 处 fixture 与构造点（`session-scope.test.ts` 18 处、`session-groups.test.ts` 15 处，加 `panel-state` / `session-search` / `session-view` / `demo-api` 的工厂，以及 `ensureSessionInList` / `performSessionsRefresh` / `backfillUnpersistedSessions` 三个生产构造点）；`tsconfig.node.json` / `tsconfig.web.json` 都 include 测试文件，少一个字段 `npm run build` 就红。`workspaceMissing` 保持可选，且**不承担空工作区的目录探测**（见 §2.6）。

### 2.2 单一持久化入口：`runtime-context`

新增一条 utility → main 的运行时消息：

```ts
| { type: "runtime-context"; workspace?: string; agentId?: string; agentName?: string; sessionId?: string }
```

- utility 在 `activate()`、`workspace.open` 成功打开/新建、`session.new`/`session.open` 激活成功、`agent.select` 成功（包括 `openSession:false`）后发送。
- main 收到后更新 `settings.lastWorkspace` / `settings.currentAgentId`（只持久化非归档助手），用现有 `persistSettings().schedule(diffSettings(...))` 落盘，并且不转发给渲染端。
- 删除 main `updateSettings` 里 `workspace.open` / `session.new` / `session.open` / `agent.select` 对这些字段的预先写入。这样“只有 utility 真的切换成功，main 才持久化”。
- `panelState` 的 `app.agentName/workspace` 改用 `latestSnapshot?.agentName/workspace`，不再读 settings 的旧字段。
- 如果 utility 崩溃，main 保留上一次已成功上下文；下次启动恢复该上下文，不会出现“UI 显示失败但重启后角色/工作区变了”。
- **渲染端必须同步删除乐观写**：`App.tsx` 点助手行时先本地 `setState({ settings: { ...settings, currentAgentId } })`、`archiveAgent` 本地回写 `settings.currentAgentId`。这两处会让「utility 失败」时 UI 已经显示切走，直接抵消上一条保证。改为只发命令、等 `snapshot.agentId` 回推。
- **main 侧仍有一批旧字段消费点会静默失效**：终端 `defaultCwd`、`desktop:choose-preview-file` 的 `defaultPath`、`desktop:read/edit-workspace-file` 未传 workspace 时的兜底，现在都读 `loadSettings().workspace`。旧字段停写后它们会停在陈旧路径或直接报「请先打开工作区」。统一改读 `latestSnapshot?.workspace ?? settings.lastWorkspace`。
- `persistSettings().schedule(diffSettings(...))` 的 `previous` 必须是更新前的浅快照（`settings-store.ts` 现有约定）；只有实际变化的字段才落盘，因此同工作区内的反复 `activate()` 是零磁盘写。

### 2.3 全局会话目录：`session-catalog.ts`

新增 `src/main/session-catalog.ts`，把跨助手扫描从 `pi-runtime` 中拆出：

- `listSessionScopes(agentDir, agents)`：扫描 `chatanytime-sessions/` 下所有 `<agentId>` 目录（含 settings 中已归档助手、以及磁盘上遗留的孤儿目录），排除每个助手下的 `delegations`；返回 `{ agentId, agentName, agentArchived, dirs }`。
- `summarizeAllSessions(scopes, cache, liveSummaries)`：按 scope 调用 `listSessionSummaries`，给每条摘要写 `agentId`（`agentName/agentArchived` 不进摘要，由渲染端用 `settings.agents` 解析）；用缓存检查每个唯一 workspace 目录是否存在，写 `workspaceMissing`。
- `resolveSessionOwner(path, scopes)`：用于 rename/delete/archive/pin 的路径归属校验；优先会话摘要，其次 live record，最后按 agent root 前缀匹配。
- `pickRecentSession(sessions, workspace, { includeArchived:false, excludeArchivedAgents:true })`：workspace.open / 启动 / agent.select 共用。

**性能方案：**

- 复用现有 `session-summary-cache` 的持久化索引，且索引本来就是全局 path key，可直接覆盖所有助手。
- 启动时先 `loadSessionIndex` 水合 `currentSessions`（只读内存 Map，不扫盘），让侧栏立即出现；随后后台 `refreshSessions()` 做一次全量 mtime/size 校验。
- `refreshSessions(agentIds?: string[])` 支持按 agent 脏刷新：新建会话、回合结束、重命名、删除、归档、pin 只刷新对应 agent；只有 `agent.save`/资源重载/启动做全量。
- `currentSessionsAgentId` 删除，新增 `sessionsLoaded`；`ensureSessionInList` 无条件合并并带 agent 字段；`backfillUnpersistedSessions` 去掉 `listAgentId` 过滤。
- 在 `refreshSessions` 记录冷/热耗时；若冷启动全量超过 1.5s，自动采用“索引先上屏 + 后台全量校验”，不阻塞首屏。

**全助手口径的预算（评审补充）**：索引只省「读文件」，**不省 `readdir + stat`**——AGENTS.md 记录过全助手 439 个文件一次全量扫描 5159 ms，读文件占大头但不是全部。两处容量上限原先是按「单助手」调的，改成全助手后语义变了：

- `SESSION_INDEX_MAX_ENTRIES = 2000`：从「单助手预算」变成「全助手共享预算」，顶满后按 `seenAt` 丢最旧条目，冷启动对这批会话重新整文件解析（正是该缓存要消除的成本）。改为**按 agent 目录前缀分区计数**（每助手保底 N 条、全局仍有总上限），或把上限提到「每助手 2000」并让淘汰优先丢弃已消失目录的条目。
- `pruneSessionTextIndex(…, MAX_INDEX_CHARS = 32MB)`：全局口径且不按目录 scoped。全助手后多个工作区抢同一份预算，会清掉「最近没搜到」的其他工作区文本。改为**按目录集 scoped prune**（与 `listSessionSummaries` 的 `scannedScopes` 同构），或按 agent 分区配额。
- 启动的水合只做「加载索引 → 立即上屏」，**不要**在首屏前遍历所有 agent 目录做全量 stat；后台校验按「最近使用的 N 个 agent」优先，其余延后到空闲。

### 2.4 按会话工作区加载资源：`workspace-resources.ts`

新增 `src/main/workspace-resources.ts`：

- `WorkspaceResources { skills, skillSummaries, subagents, hooks, commands }`。
- 按 `resolve(workspace).toLowerCase()` 缓存，TTL 5s；显式 `invalidate(workspace?)` / `clear()`。
- `load(workspace)` 读取该 workspace 的 `.pidesktop-skills`、`.pidesktop-commands`、`.pidesktop-hooks.json`、`.pidesktop-subagents.json`，叠加全局/内置来源，规则与现有 `skillPathsFor`/`readSubagents` 完全一致。
- 所有资源变更命令（`resources.reload`、skill 开关、subagent save/delete、hooks save、command save/delete）清对应 workspace 缓存；外部手改文件最迟 5s 后生效。

接入点：

- `createSession`：`const resources = workspaceResources.load(recordWorkspace)`；`systemPromptOverride` 用 `resources.skillSummaries` 与 `resources.subagents`，不再用全局 `nativeSkills`/`subagentCatalog`。
- `buildSubagentTools`：`getSubagentCatalog: () => workspaceResources.load(record.workspace).subagents`，保留“已开会话能看到新子智能体”的语义。
- `hooksDepsFor`：`rules: () => workspaceResources.load(refs.workspace()).hooks`；project hook trust 仍按 record workspace 计算。
- `runtimeSkillPrompt` / `runtimeCommandPrompt` / `runtimeInvocationPrompt`：按 `record.workspace` 取 skills/commands，不再用全局 `discoveredSkills`/`discoveredCommands`。
- `activate`（workspace 变化时）：刷新当前 UI 目录（`syncSkills`、`syncCommands`、`refreshSubagents`、hooks summaries）；已有会话的系统提示保持不变（每会话冻结），新会话使用自己的 record 资源。
- **必须同时删掉 `createSession` 入口的两处全局刷新**：`refreshHooksConfig()` / `refreshSubagents()` 现在在建会话开头就按全局 `workspace` 读配置——只改 `hooksDepsFor` 的 `rules` getter 不够，后台/跨工作区会话的规则集与 `subagentCatalog` 仍会来自当前激活工作区。
- **漏列的接入点**：`TeamRuntime({ getSubagentCatalog: () => subagentCatalog })`（团队成员按名解析子智能体）也吃这份全局目录；`hookSummaries()` 用全局 `workspace` 决定 `evaluateHookTrust` 的作用域，非激活工作区的钩子信任态会显示错误。
- `pidesktop-skill-state.json` 不需要 workspace 化：它的 id 是 `skill:<sha256(filePath)>`，键天然按路径（= 工作区）区分，跨工作区不会串味；但要接受「已删工作区的死条目无 prune」这一既有行为，不要顺手改。
- **缓存键的边界**：`workspace-resources` 只缓存「共享目录 + 内置 + 全局 + 项目」的合并结果，键为 workspace；agent 维（`agent.skillOverrides`、子智能体 model 覆盖表、hook trust）**不进缓存**，在取用处按 record.agent 叠加——否则同一工作区的两个助手会互相污染开关状态。
- **同类改造：附件与文件引用的解析根（评审新增，属纯 bug）**：`preparePromptPayload` 现在用全局 `workspace` 做 `realpath(resolve(workspace, rel))` 与越界校验。跨工作区会话发附件时要么越界报错，要么把**另一个项目的同名文件**静默塞进提示词。改为按 `resolveTargetRecord(command.sessionId)` 的 workspace 解析，覆盖 `session.prompt` 与排队发送两个入口。

### 2.5 只读保护：缺失工作区

新增 `SessionRuntimeRecord.readOnlyReason?: string`。**判定时机（评审修正）**：原方案一处写「在 `createSession` 时确定」，另一处写「`session.open` 对缺失目录的历史会话允许打开但只读」，两者不兼容——目录被删/移动后，已开着的会话永远不会变只读；目录恢复后也不会解除。改为：

- `createSession` 只写**初值**；
- `activate()` 与每次 `assertSessionWritable()` 重新 `stat` 一次，结果按归一化 `recordWorkspace` 缓存 10s。目录被切断后最长 10s 转只读，恢复后同样自动解除；
- 判定口径：目录不存在 → `"工作区目录不存在，只能查看历史；请重新打开或新建工作区"`；存在但不是目录 → `"工作区路径不是目录，只能查看历史"`。

传播：`RuntimeSnapshot.readOnlyReason`、`SessionPaneSnapshot.readOnlyReason`（分屏背景格同样要显示）；`ConversationPane` 的 `canSubmit` 在存在 `readOnlyReason` 时禁用发送并展示内联提示。

**只读必须同时盖住后端与 UI 的所有入口**：`session.prompt`、`session.regenerate`、`session.compact`、`session.skill`、队列发送等在 `handleCommand` 入口调用 `assertSessionWritable(record)`；UI 侧 `submit()` 自身也要拦（Enter 走 `requestSubmit()`，会绕过 disabled 的发送按钮），textarea 加只读态，`emptyPaneData` 补 `readOnlyReason` 默认值。

`workspace.open` / `session.new` 之前用 `statSync` 校验目录存在且是目录；`session.open` 对缺失目录的历史会话允许打开但只读。`SessionSummary.workspaceMissing` 由 `session-catalog` 的缓存探测写入，侧栏工作区标题显示「目录不存在」，该组的“新建话题”按钮禁用。

**归档助手**：其会话仍显示并可打开/继续（record.agent 的完整 profile 仍在），但 `agent.select` 不把归档助手作为默认助手，新建话题/自动化不会路由到归档助手；侧栏显示「已归档助手」徽标。若要冻结，后续再加 restore/read-only。

### 2.6 工作区列表与删除语义

- `groupSessionsByWorkspace` 改为**展示全部 `recentWorkspaces` 里的空工作区**（不再只显示 active），因为 recents 现在是全局工作区清单，不再有“新助手看到别人历史”的问题。`activeWorkspace` 参数保留：激活工作区可能尚未进入 recents（启动/默认目录场景），仍需兜底加入。
- `MAX_RECENT_WORKSPACES` 15 → 30（`recent-workspaces.test.ts` 的长度断言同步改）。
- **空工作区的目录探测必须有数据通路（评审补漏）**：`SessionSummary.workspaceMissing` 只对「有会话的工作区」有效，空 recents 组没有任何 `SessionSummary` 可携带，而 `RecentWorkspace` 只有 `{path, openedAt}`、`SessionWorkspaceGroup` 也没有该字段——照原方案写，「空组显示『目录不存在』、新建按钮禁用」无法实现。改为：`RecentWorkspace` 增可选 `missing?: boolean`，由 utility 在 `touchRecentWorkspace` / 启动加载时统一 stat 后随 `recentWorkspaces` 下发（渲染端不做 fs 探测，保持分层）；`SessionWorkspaceGroup` 透传该字段，组头与「新建话题」按钮据此渲染。
- 侧栏工作区右键菜单：
  - 「从列表移除」→ 新命令 `workspace.forget { path }`，只从 `recentWorkspaces` 移除，不碰会话。**对非空工作区同样可用**（会话仍在磁盘，仍可通过搜索/归档视图/顶栏切换找到）——否则「这个项目不想在侧栏看到、但历史要留」的用户没有非破坏性出口，只剩「删除全部会话」这一个破坏性动作。
  - 当前工作区为空时允许 forget：移除后回落到最近一个存在的工作区，其次 `defaultWorkspace`；不要因为「非当前」的限制把当前空目录卡死在列表里。
  - 非空工作区**额外**提供「删除此工作区全部会话…」→ 使用**全量 `sessionSummaries`**（不是搜索/归档过滤后的 `visibleSessions`）计算路径，复用 `session.deleteMany`，确认框显示全部会话数和其中运行中数量。不会再出现“显示 1 条实际删 N 条”。
  - 不再有「移除工作区」和旧 `workspace.remove` 命令。
- 删除可靠性：`deleteSessionByPath` 返回 `{ wasActive, deleted, error? }`；`session.deleteMany` 汇总失败数和成功数，失败不伪装成功，恢复列表后提示“已删除 X，失败 Y”。**前置改造**：现有删除体对 7 类 sidecar（`todos` / `plans` / `design-mode` / `computer-mode` / `team-mode` / `delegations/teams` / `checkpoints`）全部 `catch { /* 文件可能已不存在 */ }` 静默吞错，要先改成「stat 后删 + 记录真实失败」，否则汇总出的失败数永远是 0。

### 2.7 资源写操作的作用域（评审新增）

原方案只定义了资源的**读**按会话 workspace，**写**没有定义。以下命令全部用全局 `workspace` 决定“项目作用域目标”，跨工作区分屏时用户在非激活格的面板里改配置，会写进**激活格**的工作区：

- `command.save` / `command.delete`
- `subagent.save` / `subagent.delete`
- `hooks.save` / `hooks.toggle` / `hooks.delete` / `hooks.run`（测试执行的 cwd 与 `HOOK_WORKSPACE` 也取全局）
- `mcp.server.save` / `toggle` / `delete` / `auth`
- `memory.create`（`bindWorkspace` 取全局）
- `gallery.publish`（缺省发布根回落全局 workspace）

统一口径：**这些命令携带 `sessionId`（或显式 `workspace`），utility 用 `resolveTargetRecord(sessionId)` 的 workspace 作为目标；两者都缺省时才回落到全局镜像**（保持旧调用兼容）。渲染端从聚焦格的 `SessionPaneSnapshot` / `snapshot` 取 id 一并发送。

明确**不**需要 workspace 化的存储（避免实施时误改）：记忆库（`pidesktop-memory/<agentId>/`，助手级，跨工作区共用一份是有意设计；面板里带 `workspaceScoped` 的主题按 record workspace 过滤即可）、checkpoint 与 tool-audit（`chatanytime-sessions/<agentId>/…`，agent 级）、gallery 作品池（全局共用一份）、自动化运行历史（全局 append-only，但建议补一条 `workspace` 快照，便于跨工作区回看）。

## 3. 命令语义

| 命令 | 新语义 |
|---|---|
| `workspace.open` | 校验目录；设置当前工作区/lastWorkspace/recents；打开该工作区最近的未归档会话（可跨助手）；没有则用当前助手新建会话 |
| `session.new` | 目标工作区 = 传入值或当前工作区；目标助手 = `agentId` 或当前助手；创建会话；不再写 `agentWorkspaces`；归档助手不能作为显式目标 |
| `session.open` | 从 `agentId` 或会话摘要解析归属助手；允许跨助手；路径必须在该助手根目录下；`activate:false` 不动全局镜像 |
| `agent.select` | 不切换工作区；设置默认助手；`openSession !== false` 时打开该助手在当前工作区的最近会话，没有则新建；`openSession:false` 只改默认助手（automation.run.open 使用） |
| `agent.archive` | 若归档的是当前/激活助手，默认助手在当前工作区打开最近会话或新建；被归档助手的旧会话仍显示且可继续 |
| `workspace.forget` | 仅从最近工作区移除，不碰会话；空/非空工作区均可（当前工作区被 forget 时回落到最近一个存在的工作区，其次默认工作区） |
| `workspace.remove` | 删除命令与 UI |
| `settings.save` | 改 `defaultWorkspace` 只更新兜底值，不切换当前工作区 |
| `session.rename/delete/deleteMany/archive/pin` | 路径校验改为任意助手根目录；sidecar 使用会话归属助手目录 |
| `command.*` / `subagent.*` / `hooks.*` / `mcp.server.*` / `memory.create` / `gallery.publish` | 目标 workspace 取请求携带的 `sessionId` 对应 record，缺省回落到全局镜像（见 §2.7） |

## 4. 实施步骤

### Phase 1：契约、设置、runtime-context

涉及文件：

- `src/shared/protocol.ts`：`SessionSummary` 增 `agentId`（必填）与 `workspaceMissing`（可选）；`SessionSearchHit` 增 `agentId`；`SessionPaneSnapshot` 增 `agentId/agentName/readOnlyReason`；`RuntimeSnapshot` 增 `readOnlyReason`；`RecentWorkspace` 增 `missing?`；`DesktopSettings` 增 `lastWorkspace`，旧 `workspace/agentWorkspaces` 标 deprecated；`RuntimeCommand` 增 `session.new/open` 的 `agentId?`、`agent.select` 的 `openSession?`、`workspace.forget`，以及 §2.7 资源写命令的 `sessionId?`；删 `workspace.remove`；`RuntimeMessage` 增 `runtime-context`。
- `src/main/settings.ts`：`normalizeLastWorkspace`、`resolveStartupWorkspace`；migrate 回退链 `lastWorkspace → agentWorkspaces[currentAgentId] → workspace → defaultWorkspace`，逐项校验**目录是否存在**（不是单纯优先级：`lastWorkspace` 失效时不能跳过仍有效的 `agentWorkspaces[currentAgentId]`）；旧字段保留 normalizer 但停写。
- `src/main/index.ts`：`updateSettings` 删除这些字段预写；新增 `runtime-context` 处理与持久化；`panelState` scope 改用 `latestSnapshot`；删 `workspace.remove`；**终端 `defaultCwd`、`choose-preview-file` 的 `defaultPath`、`read/write-workspace-file` 的 workspace 兜底改读 `latestSnapshot?.workspace ?? settings.lastWorkspace`**（旧字段停写后这几个点会静默失效）。
- `src/main/settings-store.test.ts`：顶层键契约「flags every top-level settings key」补 `lastWorkspace` mutation（新增顶层字段必红）。
- `src/main/settings.test.ts`：迁移、存在性回退链、失效路径、旧字段不覆盖新字段。

### Phase 2：全局会话目录与跨助手运行时

- 新增 `src/main/session-catalog.ts` + `session-catalog.test.ts`（scope 扫描、owner 解析、pickRecent、workspaceMissing、孤儿目录）。
- `src/main/session-scope.ts`：`LiveSessionSeed`/`backfill` 加 agent 字段，移除 listAgentId 过滤；`sessionListReadyFor` 由 `sessionsLoaded` 取代。
- `src/main/pi-runtime.ts`：
  - 启动索引水合 + `refreshSessions(agentIds?)` + 脏 agent 刷新。
  - 初始化、`workspace.open`、`session.new`、`session.open`、`agent.select`、`agent.archive` 按新语义；`sessionDirFor(agentId, workspace)`；`resolveSessionOwner`；删除 `currentSessionsAgentId`、`rememberWorkspace`、`workspace.remove`。
  - `session.rename/delete/deleteMany/archive/pin` 跨助手校验与 sidecar 归属；删除失败汇总。
  - `session.search` 全助手；`SessionSearchHit` 带 `agentId`（命中列表的助手名由渲染端解析）。
- `src/main/session-search.ts` + test。
- `src/main/workspace-first-wiring.test.ts`：源码断言 `agent.select` 不读 `agentWorkspaces`、`session.open` 传 `agentOverride`/`agentId`、无 `workspace.remove`、startup 使用 `lastWorkspace`。

**已知会被打断的既有测试（实施时同步改，不要丢给 `npm test` 去发现）**：

- `session-archive-wiring.test.ts`：`many = runtimeSource.slice(indexOf('case "session.deleteMany": {'), indexOf('case "workspace.remove": {'))`——删掉 `workspace.remove` 后第二个 `indexOf` 返回 `-1`，`slice(start, -1)` 吞到文件尾，紧跟的 `expect(many).not.toContain("refreshSessions()")` 必红。先改切片右边界（改用下一个 `case "` 或 `state.sync`）。
- `session-scope.test.ts`：直接 import 并测试 `sessionListReadyFor`（方案要删该函数），以及「skips live records of another agent」的断言与新语义相反。
- `recent-workspaces.test.ts`：15 条上限断言 → 30。
- `settings.test.ts`：`resolveInitialWorkspace` 的 `agentWorkspaces → legacy → default` 顺序断言。
- `session-index-wiring.test.ts`：4 条源码字符串断言全部指向 `pi-runtime.ts`，扫描/缓存搬进 `session-catalog.ts` 后至少 `cache: sessionSummaryCacheFor()` 那条会红。

### Phase 3：资源隔离、计划移交、定时任务

- 新增 `src/main/workspace-resources.ts` + test：按 workspace 加载 skills/commands/subagents/hooks；TTL/失效；项目优先于全局、全局优先于内置。缓存只存「共享 + 内置 + 全局 + 项目」的合并结果，agent 维（skillOverrides / 子智能体 model 覆盖 / hook trust）在取用处叠加。
- `pi-runtime` 接入 record 资源（系统提示、subagent tools、hooks deps、skill/command prompt），`activate` 刷新 UI 目录；**删除 `createSession` 入口的全局 `refreshHooksConfig()` / `refreshSubagents()`**。
- 补漏接入点：`TeamRuntime` 的 `getSubagentCatalog`、`hookSummaries()`（信任态摘要按 record workspace 计算）。
- **资源写侧按 §2.7 改造**：command / subagent / hooks / mcp.server / memory.create / gallery.publish 接受 `sessionId` 并按目标 record 的 workspace 落位；`hooks.run` 的 cwd 与 `HOOK_WORKSPACE` 同步。
- **附件/文件引用根按 §2.4 改造**：`preparePromptPayload` 用目标 record 的 workspace 解析与越界校验。
- `handoffPlanToNewSession`：删 `source.workspace === workspace` 守卫，改用 `source.agent` + `source.workspace` + `workspaceOverride`/`agentOverride`。
- 自动化：
  - `AutomationTask` 增 `workspaceIssue?: string`；UI 显示「需重新选择工作区」。
  - `normalizeAutomation` / 启动迁移：task.workspace 绝对路径且存在 → 保留；basename 唯一匹配 recentWorkspaces → 补全；session-bound 任务沿用会话 workspace；无法解析 → `enabled=false` + `workspaceIssue`，不静默跑当前工作区。
  - `AutomationForm` 的「空间」存完整 `activeWorkspace`，删除「其它空间（仅存为元数据）」/不再从 `settings.workspace` 取名；`workspaceName` 改为 `workspacePath`。
  - `runBackgroundAutomationTask` 使用 task workspace + `workspaceOverride`，不再用全局 `workspace`；`automationToolContextFor` 对 background 也绑定 session workspace；工具描述同步。
  - `automation.run.open` 直接 `session.open {path, agentId}`（或 `agent.select {openSession:false}` + `session.open`），不额外建会话。
- 测试：`automation-tools.test.ts` / `automation-store.test.ts` / `plan-mode` 相关；新增 `workspace-resources.test.ts`。

### Phase 4：工作区优先 UI

- `src/renderer/src/lib/session-groups.ts` + test：展示全部 recents 空工作区；haystack 加助手名（由调用方用 `settings.agents` 解析后传入，不依赖摘要字段）；`workspaceDisplayLabel(path, allPaths)` 处理同名 basename。现有 4 条「只显示 active 空工作区」的断言要改写成新语义（不是只改实现）。
- `src/renderer/src/store.ts` + test：`mergeSessionsPreservingIdentity` 加 `agentId` 与 `workspaceMissing`；`mergeRecentWorkspacesPreservingIdentity` 加 `missing`；`state` 与 `session.state` 的「无变化早退」条件补 `agentId` / `agentName` / `readOnlyReason`（否则只有助手名或只读态变化时整帧被丢弃）；`emptySnapshot` / `emptySettings` 补默认值。现有 `store.test.ts` 没有身份保留用例，需新增。
- `src/renderer/src/App.tsx`：
  - 「话题」tab 改名「工作区」，计数用工作区数；**计数与顶栏菜单的数据源不能用 `sessionGroups`**（它已被 sidebarQuery / 归档视图过滤），单独用「全量 `sessionSummaries` 的 workspace ∪ recents」求并集。分组标题显示工作区名 + 完整路径 tooltip + 当前高亮 `data-row-active`。
  - 会话行加助手徽标/姓名；`openSession` 增加 `agentId` 参数并发送。**所有独立的 `session.open` 发送点都要补 `agentId`**：搜索命中 `openSearchHit`、`focusPane`（聚焦已开格子）、`addSplitPane`（右键分屏）、启动恢复分屏的两处（焦点格 + `activate:false` 背景格）。只改 `openSession` 不足以跨助手打开。
  - 新话题使用 `snapshot.agentId ?? settings.currentAgentId`；分组新话题沿用。
  - 删除「移除工作区」弹窗/状态（连同 `useExitPresenceValue` / `useOverlayLayer` 里的引用）；改为「从列表移除」（空/非空组均可用）/「删除此工作区全部会话…」（全量统计 + `session.deleteMany`）；确认框需要新增「运行中会话数」字段，不能复用旧的 `count`。
  - 顶栏「工作区」按钮改为工作区切换菜单：当前 + 全部 recents + 有会话的工作区，点击 `workspace.open`；底部「打开文件夹…」。
  - 删除 `agentIdRef` 切换助手清空分屏 effect 与 `draftsRef.clear()`；跨助手分屏保留。
  - 删除点助手行与 `archiveAgent` 的 `settings.currentAgentId` 本地乐观写（改读 `snapshot.agentId`）；重新评估「`activeAgentId` 变化即清空 `sessionSearch`」这条 effect——跨助手会话成为激活会话后会误清搜索结果。
  - `AutomationSettings` 传 `workspacePath`/`activeAgentId`；`agentDefaultModel` 改用 `activeAgentId`；会话下拉按 `ownerAgentId` 过滤或打徽标（跨助手列表上线后会出现「A 的任务绑定 B 的会话」）；渲染 `task.workspaceIssue`；`AutomationRuns` crossRole 用 `activeAgentId`。
  - `ConversationPane`：只读提示插在 composer 的 error zone 旁；若新增 `data-composer-zone="readonly"`，同步主题契约五处镜像（`AGENTS.md`、`docs/theme-guide.md`、`SKILL.md`、`variables.md`、`check_theme.py`）。`data-row-active` 是既有钩子，无需改契约。
  - `CommandPalette` 补「切换到最近工作区」与「切换助手」action（现在只有「打开工作区…」的文件夹选择）。
- `MemoryPanel`、`QuestionPanel`、`AgentSettings` 使用 `snapshot.agentId`。
- `SessionSearchResults` 显示命中会话的助手名。
- `styles.css`：`.session-agent-badge`、`.session-workspace-heading[data-row-active]`、只读提示样式。
- `demo-api.ts` + test：demo sessions 补 `agentId`；`agent.select` 不切工作区（支持 `openSession:false`）；`workspace.open` 设 lastWorkspace 并打开最近跨助手会话；删除 `workspace.remove` 与 `agentWorkspaces` 的运行时读写；补 `workspace.forget` / `session.deleteMany` / `session.search` 分支（否则新侧栏在 demo 下点了静默无操作）；`recordDemoWorkspace` 上限 15→30 并加一个空工作区；删除 `settings.save` 里「改 defaultWorkspace 即切当前工作区」的分支（与新语义相反）；加入同工作区双助手会话。

### Phase 5：迁移、文档、全量验证

- 迁移：
  - 会话文件不动；旧 `settings.workspace`/`agentWorkspaces` 一次性播种 `lastWorkspace`，之后停写。回退链按「存在性」逐项校验（见 Phase 1），`lastWorkspace` 失效不会跳过仍有效的 `agentWorkspaces[currentAgentId]`。
  - 旧 `workspace.remove` 不再存在；旧自动化任务按 Phase 3 规则迁移/禁用重选。
  - 旧 split layout/drafts 按 session id 继续有效；跨助手会话不会被清理。
- 文档：本文件落档；`AGENTS.md` 更新；`docs/迭代记录.md` 完成后记录。
- 全量 `npm test`、`npm run build`。

## 5. 风险与对策

| 风险 | 对策 |
|---|---|
| 跨助手扫描变慢 | `session-catalog` + 现有持久化索引先水合首屏；后台全量校验；日常按 agent 脏刷新；记录冷/热耗时，超 1.5s 自动退回索引首屏。 |
| 索引/文本索引的全助手预算 | `SESSION_INDEX_MAX_ENTRIES` 与 `MAX_INDEX_CHARS` 从「单助手预算」变「全助手共享」，需按 agent 目录分区计数或 scoped prune；否则冷启动/首搜重新整文件解析（见 §2.3）。 |
| main/utility 双写分叉 | `runtime-context` 成功后持久化；删除 main 预写；main 不再自行改 `lastWorkspace/currentAgentId`。 |
| `currentAgent` 与 `settings.currentAgentId` 错位 | 激活 record 是唯一权威；`activate` 同步 `currentAgent`；snapshot 用它；所有 UI 当前助手改读 snapshot；`agent.save/archive` 以 active record agent 判断。 |
| 归档助手会话 | 保留可见、可打开、可继续；徽标提示；新建话题/自动化不会路由到归档助手；后续如需冻结再加 restore。 |
| 旧定时任务 workspace 无法解析 | 迁移 resolver：绝对路径存在则保留；basename 唯一匹配 recents 则补全；否则 `enabled=false` + `workspaceIssue`，UI 强制重新选择工作区/重新创建，绝不回落当前工作区。 |
| 删除 `workspace.remove` 后缺少清理入口 | 空/非空工作区均可 `workspace.forget`（仅最近列表、会话保留）；有会话需要彻底清理时走「删除此工作区全部会话…」，用全量 sessionSummaries 计算、复用 `session.deleteMany`、失败数显式报告。 |
| 资源缓存不失效 | `workspace-resources` 显式 invalidate + 5s TTL；所有资源保存/重载命令接入；测试验证跨工作区隔离。 |
| 缺失/移动工作区 | `statSync` 校验；有会话的组用 `SessionSummary.workspaceMissing`、空组用 `RecentWorkspace.missing`，两路都有徽标；`session.new`/`workspace.open` 拒绝；历史会话只读（activate + 写入口重查，10s 缓存）；启动回退链按存在性逐项校验。 |
| SessionSummary 结构变更 | 只新增 `agentId`（必填）与 `workspaceMissing`（可选）；`agentName/agentArchived` 由渲染端从 `settings.agents` 解析，避免 ~40 处 fixture 与 3 个生产构造点连锁改动；`npm run build` 作为 schema 编译门禁。 |
| 跨助手分屏状态错乱 | `SessionPaneSnapshot` 带 agent；`activate` 从 record 同步；删除切助手清空分屏；split restore 用全量会话 + agentId；测试覆盖。 |
| 删除失败被吞 | `deleteSessionByPath` 返回 deleted/error；批量删除汇总成功/失败；失败不伪装成功并保留列表。 |
| 计划批准受焦点影响 | 使用 `source.agent/source.workspace` + `workspaceOverride`，删除全局守卫。 |
| 自动化任务与当前工作区错位 | 任务显式 workspace；后台会话 `workspaceOverride`；旧任务不可解析时禁用重选；测试覆盖重启/跨助手。 |
| 面板作品状态显示旧助手 | `panelState` scope 改 `latestSnapshot`，由 runtime-context/state 驱动。 |
| 资源写错工作区 | §2.7：资源写命令携带 `sessionId`，utility 用 `resolveTargetRecord` 的 workspace 落位；没有上下文时才回落全局镜像。 |
| 附件根错位（静默） | `preparePromptPayload` 改用目标 record 的 workspace 做解析与越界校验，覆盖 `session.prompt` 与排队发送。 |
| main 进程旧字段消费点失效 | 终端 `defaultCwd` / 预览文件 `defaultPath` / `read-workspace-file` 兜底改读 `latestSnapshot?.workspace ?? settings.lastWorkspace`。 |

## 6. 验证

- `npm test` 全绿，`npm run build` 全绿。
- 手动冒烟：
  1. 打开工作区 A，默认助手建话题；切助手 B → 仍在 A 新建/恢复 B 的会话，不跳走。
  2. 重启恢复 lastWorkspace + 最近会话；改 defaultWorkspace 不强制切当前。
  3. 同一工作区 A/B 助手会话徽标、顶栏切换、跨助手分屏。
  4. 计划会话在 A 分屏，焦点切 B 后批准仍成功。
  5. 任务创建于 A，切 B/重启后触发仍在 A；旧任务无 workspace 时明确禁用提示。
  6. 归档当前助手 → 默认助手在当前工作区打开/新建；归档助手历史仍可打开。
  7. 搜索/归档视图中的工作区删除数量与实际一致；失败有提示。
  8. 两个工作区的项目 skills/subagents/hooks 各自加载正确；切断 workspace 目录时组显示「目录不存在」。
  9. 在 A 的会话里点附件：只接受 A 内的文件；把附件换成 B 里同名文件应被拒绝（不能静默塞进提示词）。
  10. 分屏中在背景格（A）的钩子/命令面板里保存，写入 A 的 `.pidesktop-*` 而不是焦点格（B）的。
  11. 只读会话：鼠标点发送被禁，**键盘 Enter 也被拦**；目录恢复后 10s 内恢复可发送。
  12. 空工作区目录被删 / 移动后，空组也显示「目录不存在」且「新建话题」禁用；对该组执行「从列表移除」后它不再出现。
  13. 对一个有会话的工作区执行「从列表移除」：侧栏消失，但通过搜索/顶栏仍能打开它的会话。

## 7. 明确不做

- 不实现 git worktree / 沙箱隔离（后续并行 agent 用）。
- 不实现工作区自动重定位（移动目录后的历史只读；后续可加 relocate）。
- 不引入独立 Workspace 数据库/别名系统；路径即身份，`recentWorkspaces` 作为空工作区清单。
- 不保留旧「移除工作区（连同会话一起删）」入口；`workspace.forget` 是新的非破坏性移除，两者不要混为一谈。不做损坏数据的兼容性妥协。
- 不实现归档助手的恢复 UI（会话仍可打开/继续；恢复入口后续再加）。

## 8. 验收标准

- 代码中不再有 `workspace.remove` 命令/UI；`agent.select`、`session.open`、`workspace.open` 不再读写 `agentWorkspaces`。
- 同一工作区跨助手会话可见、可打开、可分屏；顶栏助手/工作区与激活会话一致。
- 定时任务、计划移交、项目资源均按“会话/任务自己的工作区”执行；附件解析与资源写操作同样按目标会话的工作区。
- 删除数量与真实删除范围一致；默认工作区/空工作区/有会话工作区都可非破坏清理（`workspace.forget` 不碰会话）。
- `npm test` 与 `npm run build` 全绿。

## 9. 评审修订记录

2026-10-26 评审后对本方案做的修订（对应审查意见编号）：

**修正事实断言**

1. §1 第 6 条：MCP 不是「已按 record 加载」，而是只有会话注册与配置监听按 record，面板摘要与管理命令仍全局（§2.7 已纳入改造）。

**补阻断级缺口**

2. §2.5：`readOnlyReason` 判定时机改为「createSession 写初值 + activate/写入入口重查 + 10s 缓存」，解决「创建时冻结」与「打开时只读」的自相矛盾；补 UI 侧 Enter/`requestSubmit()` 绕过 disabled 的问题。
3. §2.4：新增附件/文件引用解析根改造（`preparePromptPayload` 用目标 record 的 workspace）。
4. §2.7（新增）：资源**写**操作的作用域口径，列出 6 类受影响命令与统一 `sessionId` 方案；明确哪些存储不需要 workspace 化。
5. §2.6：空工作区的目录探测改由 `RecentWorkspace.missing` 承载（原方案只有空组无法实现徽标/禁用）。
6. §2.4：补漏接入点 `TeamRuntime.getSubagentCatalog`、`hookSummaries()`，并删 `createSession` 入口的全局 `refreshHooksConfig()` / `refreshSubagents()`。

**成本与正确性修正**

7. §2.1 / Phase 1：`SessionSummary` 只加 `agentId`（必填）+ `workspaceMissing`（可选），`agentName/agentArchived` 改为渲染端解析，砍掉 ~40 处 fixture 连环改动。
8. §2.3：补 `SESSION_INDEX_MAX_ENTRIES` / `MAX_INDEX_CHARS` 的全助手预算问题，以及「索引不省 stat」的启动策略。
9. Phase 1 / Phase 5：启动回退链改为「按存在性逐项校验」，修正 `lastWorkspace` 失效时会丢掉仍有效 `agentWorkspaces[currentAgentId]` 的问题。
10. §2.2 / Phase 1：补 main 进程 4 处 `settings.workspace` 消费点的改造（终端 cwd、预览文件、read/write-workspace-file）。
11. §2.2 / Phase 4：渲染端删除 `currentAgentId` 乐观写（点助手行、`archiveAgent`）。

**体验与实施性**

12. §2.6：`workspace.forget` 扩展到非空工作区（保留会话的非破坏性出口）；当前空工作区可 forget 并回退。
13. §2.6：删除可靠性前置改造——先改掉 7 类 sidecar 的静默 `catch`，否则失败数永远为 0。
14. Phase 2：新增「已知会被打断的既有测试」清单（`session-archive-wiring` 的切片哨兵、`sessionListReadyFor`、15→30、旧回退顺序、索引 wiring）。
15. Phase 4：补 store 早退条件、5 处独立 `session.open` 的 `agentId`、tab 计数数据源、`AutomationSettings` 三项、`CommandPalette` action、demo-api 缺失分支、主题契约五处镜像。
16. §6：新增 5 条冒烟（附件根、资源写作用域、只读 Enter、空组目录探测、非空 forget）。
