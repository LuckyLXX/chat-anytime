# 自动化任务：会话绑定 + 一次性延时调度（参考 deepseek-harness 的 Schedule）

## 一、背景与目标

PiDesktop 现有「自动化任务」只有一种形态：**cron 周期调度 + 到点新建一个后台会话跑提示词**。因此用户无法表达「5 分钟后检查刚才那个后台任务有没有跑完」——cron 不适合一次性延时，而且新会话拿不到原对话里「后台任务是什么」的上下文。

参考项目 `D:\开源仓库\deepseek-harness` 的 `packages/schedule` 与 `packages/client/ui-schedule` 后，核心可借鉴点有三条：

1. **任务绑定原会话**：`ScheduleRecord` 持久化 `sessionId`，到期时把提醒作为一条普通 follow-up 消息投递回原会话，而不是新建会话；模型因此天然拥有原对话上下文。
2. **多种触发规则**：支持 `after`（相对延时）、`at`（绝对时间）、`every`、`daily`、`weekly`、`cron`；一次性任务投递后记录变为 inactive，不重复触发。
3. **投递回执 ≠ 模型执行完成**：`lastDelivery`/delivery history 只表示消息已进入会话收件箱；UI 任务页、会话侧栏标记、创建卡片都只是展示与入口，不把「已投递」说成「已成功执行」。

本次目标（保持现有 cron/后台会话能力不退化）：

- 新增 **一次性延时/绝对时间** 调度（重点：`after_seconds`，例如 300 秒）。
- 新增 **会话绑定**：AI 在对话里创建的定时任务默认投递回当前会话；设置页创建时也可选择关联会话；到期后作为普通用户消息进入该会话并触发 Agent 回合。
- 设置页/运行记录/侧栏/对话内创建卡片展示关联会话与一次性状态；支持从任务行直接打开关联会话。
- 更新 `automation_create/list` 工具、skill、测试与文档。

## 二、参考项目的关键事实（设计依据）

- `packages/schedule/schedule/src/types.ts`：`AfterScheduleRecord` 保存 `afterSeconds` 与规范化后的 `scheduledAt`（UTC 瞬时）；任务有 `status: 'active' | 'inactive'` 与 `lastDelivery`；一次性任务投递后 inactive，仍可在任务页查看。
- `packages/schedule/schedule/src/domain.ts`：`renderReminderFraming()` 生成 `[SCHEDULE REMINDER]` 文本，内容包含 `schedule_id_json`、`occurrence_at`、`reminder_prompt_json`；到期提醒作为普通消息进入原会话。
- `packages/client/ui-schedule/src/client/session-link.ts`、`session-schedule-state.ts`：任务目录带 `sessionId`；会话行可显示定时任务时钟标记；任务详情有「关联会话」入口，按标题展示、可激活/恢复原会话。
- `packages/client/ui-schedule/src/client/task-timing.ts`、`TaskManagerPage.tsx`、`TaskDetail.tsx`：任务支持「仅一次」「每 N 分钟/小时」「每天/每周/自定义 cron」；一次性任务用独立的日期/时间编辑行；任务页展示下次运行、状态、关联会话。
- `packages/client/ui-schedule/src/client/schedule-create-card.ts`：`schedule_create` 成功后，transcript 中渲染一张任务卡片（标题、频率、打开按钮），卡片从持久化的工具结果 JSON 反推任务。
- `packages/schedule/README.zh.md`：到期提醒是普通 follow-up 消息，不是邮件/推送；投递不等待模型完成，也不中止当前回合。

本项目不需要照搬其完整存储/回执体系，但应保留上述三条语义。

## 三、现状差距（已核对代码）

- `src/shared/protocol.ts`：`AutomationSchedule` 只有 `{ cron; timezone? }`。
- `src/main/automation-scheduler.ts`：每 60 秒 tick，只按 `cronMatches` 命中；没有一次性到期判断。
- `src/main/pi-runtime.ts` 的 `runAutomationTask()`：无条件 `SessionManager.create()` 新建后台会话并 `session.prompt()`；没有 `sessionId` 目标。
- `src/main/automation-tools.ts`：`automation_create` 必填 `cron`，只有 create/list/delete/toggle/run，没有 update。
- `src/renderer/src/AutomationSettings.tsx`：只编辑 cron；任务行不展示关联会话，也没有一次性选项。
- `src/renderer/src/AutomationRuns.tsx` / `App.tsx`：运行状态只有 ok/error/aborted/skipped；没有「已投递」语义。
- `resources/skills/automation/SKILL.md`：只教 cron，且「修改后再 create 同 id 覆盖」实际不可行（create 永远生成新 id）。

## 四、数据模型与协议改动

### 1. `src/shared/protocol.ts`

把 `AutomationSchedule` 改为可判别联合（必须带 `kind`；旧数据由 normalize 补 `kind:"cron"`）：

```ts
export type AutomationSchedule =
  | { kind: "cron"; cron: string; timezone?: string }
  | { kind: "after"; afterSeconds: number; scheduledAt: number }
  | { kind: "at"; scheduledAt: number };
```

`AutomationTask` 新增：

```ts
/** 绑定的目标会话：到点把提示词作为普通用户消息投递进该会话；缺省=后台新会话。 */
sessionId?: string;
/** 创建时快照的会话文件路径（冷启动投递定位用；可能缺失/失效）。 */
sessionPath?: string;
/** 创建时快照的会话标题（列表展示；不随会话改名自动更新）。 */
sessionTitle?: string;
/** 一次性任务投递成功的时间；存在即表示已完成（enabled 同时置 false）。 */
completedAt?: number;
```

运行状态扩展：

- `AutomationRunInfo.status`：`"ok" | "error" | "aborted" | "delivered"`。
- `AutomationRunRecord.status`：增加 `"delivered"`。
- `AutomationRunRecord` 增加可选 `deliveryMode?: "background" | "session"`。
- `RuntimeCommand` 增加 `{ type: "automation.session.open"; taskId: string }`。
- `RuntimeMessage["automation-run"]` 的 status 增加 `"delivered"`。

### 2. 新文件 `src/shared/automation.ts`

放纯展示/消息解析函数（main 与 renderer 共用，避免三处重复文案）：

- `isOneShotSchedule(schedule)`。
- `formatAutomationSchedule(schedule, now?)`：
  - cron：`cron · 时区/本地`；
  - after/at：`仅一次 · MM-DD HH:mm（N 分钟后 / 已到期）`。
- `formatAutomationDelay(seconds)`：`5 分钟` / `2 小时 30 分`。
- `parseScheduledReminderText(text)`：识别 `[定时任务提醒]` 开头的投递消息，返回 `{ title?, body }`，供聊天 UI 只显示任务名徽标+提示词正文。

新增 `src/shared/automation.test.ts` 覆盖 cron/after/at 展示、日期边界、提醒消息解析。

### 3. `src/main/automation-store.ts`

`normalizeAutomation` 改为：

- 兼容旧数据：`schedule.kind` 缺失且 `cron` 合法 → `{ kind:"cron", cron, timezone? }`。
- `after`：`afterSeconds` 为正安全整数；`scheduledAt` 有限数字；缺失时用 `createdAt + afterSeconds*1000` 补齐。
- `at`：`scheduledAt` 必须有限且 > 0；非法整条丢弃（与非法 cron 同口径）。
- `completedAt` 有限数字；一次性任务有 `completedAt` 时强制 `enabled:false`，防止重启后再次触发。
- `lastRun.status` 白名单增加 `"delivered"`。
- `sessionId/sessionPath/sessionTitle` 只接受非空 trim 字符串；`sessionPath` 必须是绝对路径才保留。
- 新增 `recordAutomationRun(filePath, id, run, options?: { completeOneShot?: boolean; completedAt?: number })`：在写 `lastRun` 的同时，若 `completeOneShot` 且任务为一次性，则 `enabled:false`、写入 `completedAt`。现有调用不传 options 时行为不变。

### 4. `src/main/automation-scheduler.ts`

- 保持 60 秒 tick 与 cron 语义不变。
- `tick(now)` 分支：
  - `schedule.kind === "cron"`：走现有 `cronMatches` + 每分钟防重。
  - `schedule.kind === "after" | "at"`：`scheduledAt <= now` 且未完成 → 入队；用 `firedOneShots`（键 `${id}:${scheduledAt}`）防止执行期间跨 tick 重复入队；不同 `scheduledAt`（用户改期）会重新触发。
- `start()` 立即执行一次 `tick()`：让启动时已到期的一次性任务马上补投（参考项目「启动时补最近一次」语义）。
- `reportMissed()` 只处理 cron；一次性任务不产生「错过」跳过记录（它们会补投）。
- `refresh()` 不清 `firedOneShots`；已触发过的一次性任务即使仍 enabled 也不会在本进程重复投递。

### 5. `src/main/automation-tools.ts`

`automation_create` 参数改为「三个选择器恰好一个」：

- `cron?: string`
- `after_seconds?: number`（正数；描述里给出「5 分钟 = 300」）
- `at?: string`（带时区偏移的 ISO 8601，或可被 `Date.parse` 解析的本地时间；必须未来）
- `target?: "session" | "background"`，缺省 `"session"`。
- 其余 name/prompt/model/accessMode/workspace 等保留。

`AutomationToolContext` 扩展：

```ts
getSession: () => { id: string; path?: string; title?: string; workspace?: string };
updateTask?: (id: string, patch: AutomationTaskPatch) => { task: AutomationTask; tasks: AutomationTask[] } | undefined;
```

`addTask` 在 `target === "session"` 时写入当前会话的 `sessionId/sessionPath/sessionTitle/workspace`；`background` 不写。

新增 `automation_update` 工具（对齐参考项目的 update，修补现有 skill 的「同 id 覆盖」谎言）：

- 参数：`id` 必填；`name?`、`prompt?`、`cron?`、`after_seconds?`、`at?`、`enabled?`、`model?`、`target?`。
- 选择器最多一个；不传表示保持原调度；`after_seconds` 从保存时刻重新计时；`target:"background"` 清空会话绑定，`target:"session"` 绑定当前会话。
- 输出与创建一致的摘要。

`automation_list` 摘要改为 `formatAutomationSchedule()` + 绑定会话 + 完成/暂停状态。

`automation_run` 对会话绑定任务走「投递」路径，不再新建后台会话。

### 6. `src/main/pi-runtime.ts`

这是核心执行改动：

1. **工具上下文**
   - `automationToolContextFor(agentId, sessionInfo)` 增加 `getSession`/`updateTask`。
   - 创建工具时传入 `activeSessionManager.getSessionId()`、`getSessionFile()`、当前会话标题、`recordWorkspace`（用 getter 延迟读取，避免会话尚未落盘时取不到）。

2. **任务执行分流**
   - `runAutomationTask(task, trigger)` 改为：
     - `task.sessionId` 存在 → `runSessionBoundAutomationTask()`；
     - 否则 → 现有 `runBackgroundAutomationTask()`（重命名，行为不变）。
   - `runBackgroundAutomationTask` 完成后调用 `recordAutomationRun(..., { completeOneShot: trigger === "cron", completedAt })`，一次性 cron 任务完成后停用；手动试跑不自动停用。

3. **会话投递 `deliverAutomationToSession()`**
   - 优先命中 `liveSessions.get(task.sessionId)`；未命中时：
     - 用 `task.sessionPath`（校验在 `<agentDir>/chatanytime-sessions/<agentId>/` 内且首行 id 匹配）或 `findSessionFileById(await agentSessionDirectories(task.agentId), task.sessionId)` 找文件；
     - `SessionManager.open(target)` 读 cwd，校验 `recordRoot` 与文件目录一致；
     - `createSession(manager, { skipActivate:true, agentOverride:runAgent, workspaceOverride:recordWorkspace, noGenerationGuard:true })` 在后台恢复，不抢焦点。
   - 若会话 busy/streaming：`record.session.prompt(text, { streamingBehavior:"followUp" })`，作为队列消息，不打断当前回合。
   - 若空闲：按 `session.prompt` 命令同样的纪律设置 `busy/status/runStatus/beginTurn/emitState/emitPaneStateFor`，`void record.session.prompt(text)` 启动回合并挂统一失败处理。
   - 返回 `{ queued: boolean }`；投递成功只代表消息进入会话，不等待模型完成。

4. **投递文本 `buildAutomationReminderText()`**
   - 新文件 `src/main/automation-delivery.ts`（纯函数，便于测试）：
     ```
     [定时任务提醒] 任务名
     任务 ID：...
     计划时间：...
     说明：这是你在本会话中创建的定时任务触发消息，请直接结合上文继续处理。

     <prompt>
     ```
   - 不把任务名/prompt 写成命令式系统指令；保持「来自用户的消息」语义。

5. **运行记录**
   - 会话投递成功写 `AutomationRunRecord{ status:"delivered", deliveryMode:"session", sessionId, preview:"已投递到会话/已加入消息队列", durationMs }`，并 `recordAutomationRun(..., { completeOneShot: trigger === "cron" })`。
   - 失败写 `error`，一次性任务保持 enabled（本进程靠 `firedOneShots` 不重试，重启后再补投），不静默丢失。
   - `post({ type:"automation-run", status:"delivered" | "error", ... })`。

6. **会话定位辅助**
   - 新增 `agentSessionDirectories(agentId)`（把现有 `sessionDirectories()` 泛化为按 agentId 扫描 `<agentDir>/chatanytime-sessions/<agentId>` 下的工作区目录，排除 `delegations`）。
   - `createSession` 增加 `workspaceOverride?: string`：`recordWorkspace = options.workspaceOverride ?? workspace`；默认会话目录也按 `recordAgent.id + recordWorkspace` 计算。`sessionTodosPath` 增加可选 agentId，创建会话时传 `recordAgent.id`，避免跨角色冷恢复读写错 agent 的 todo 目录。

7. **`automation.session.open` 命令**
   - 查找任务 → 若 `task.agentId` 不是当前角色，先走 `agent.select`（复用完整切换管线）；
   - 用 `sessionPath` 或 `findSessionFileById(await agentSessionDirectories(task.agentId), task.sessionId)` 定位；
   - 复用 `handleCommand({ type:"session.open", path })` 激活/恢复会话；
   - 找不到时给明确错误（会话已删除/未落盘）。

### 7. 渲染端

#### `AutomationSettings.tsx`

- 表单新增「触发方式」：
  - `周期任务（cron）`：现有预设/cron/时区 UI。
  - `仅一次 · 延时`：数字 + 单位（分钟/小时），默认 5 分钟；提交时换算 `afterSeconds` 和 `scheduledAt = Date.now()+...`。
  - `仅一次 · 指定时间`：`datetime-local` 输入；提交时 `scheduledAt = new Date(value).getTime()`，必须未来。
- 表单新增「关联会话」：
  - 选项：`后台新会话（独立执行）` + 当前角色会话列表（标题 + 修改日期，取 `store.snapshot.sessions`；当前会话排最前）。
  - 编辑任务时保留已有 `sessionId/sessionPath/sessionTitle`；新建手动任务默认后台（保持旧行为），用户可主动选择会话。
- 列表行：
  - `formatAutomationSchedule()` 展示 cron/仅一次/完成状态；
  - 一次性已完成显示「已完成」徽标，启停开关禁用；
  - 有关联会话时展示会话 chip（`MessageSquare` + 标题），点击发 `automation.session.open` 并关闭设置页；
  - 搜索同时匹配 cron 与一次性时间文本。
- 过滤器增加「已完成」，计数从 `completedAt` 计算；「已暂停」只统计未完成且未启用的任务。
- `lastRun.status === "delivered"` 显示「已投递」；编辑已完成的一次性任务保存时自动清 `completedAt` 并重新启用。

#### `AutomationRuns.tsx`

- 状态筛选增加「已投递」；状态图标用 `Send`/`CheckCheck`（中性色，不用红色/成功色）。
- 行内用时显示「已投递」；详情标题/摘要支持 delivered；保留「查看会话」按钮（sessionId 即原会话）。

#### `App.tsx`

- toast 增加 delivered 文案：`「任务名」已投递到关联会话。`，仍可「查看结果」。
- 侧栏会话行：若有启用中的会话绑定任务，显示 `Clock` 小标记（`session-automation-indicator`），不影响现有运行状态点。
- 监听 `store.automationOpenSignal`，打开设置页「自动化任务」tab（供聊天卡片「打开」使用）。

#### `ConversationPane.tsx`

- 用户消息渲染识别 `[定时任务提醒]`：
  - 显示 `Clock` + 「定时任务 · 任务名」徽标；
  - 正文只显示提示词部分（解析函数来自 `shared/automation.ts`），完整原文仍用于复制/编辑。
- `ToolCallDetails` 对 `automation_create` 成功结果渲染一张紧凑任务卡（参考 `schedule-create-card`）：
  - 从调用参数解析标题/触发方式；从输出 `/#([A-Za-z0-9-]+)/` 解析 taskId；
  - 从 `store.automation` 查当前任务，显示 `formatAutomationSchedule()` 与「打开」按钮；
  - 任务已被删除则显示「已删除」；点击设置 `automationOpenSignal` 打开设置页任务列表。
  - 不新增 `data-control`，避免牵动主题钩子五处镜像。

#### `store.ts` / `styles.css` / `demo-api.ts`

- `store.ts` 增加 `automationOpenSignal?: number`。
- `styles.css` 增加：`.automation-session-link`、`.automation-row-state.done`、`.automation-row-lastrun.delivered`、`.automation-runs-status.delivered`、`.session-automation-indicator`、`.message-schedule-badge`、`.automation-call-card`。
- `demo-api.ts` 的演示任务补 `kind:"cron"`；可加一条会话绑定的一次性演示任务，方便演示页看到 badge/chip。

### 8. skill 与文档

- `resources/skills/automation/SKILL.md`：
  - 字段表加入 `after_seconds`、`at`、`target`；
  - 新增「一次性任务与会话绑定」章节，明确：
    - AI 在会话里创建的任务默认 `target:"session"`，到期作为消息回到当前对话，可直接引用「刚才的后台任务」；
    - 示例：用户说「5 分钟后检查刚才启动的后台任务」→ `automation_create { name:"检查后台任务进度", after_seconds:300, prompt:"检查刚才启动的后台任务是否完成：查看进程/日志/产物；完成就汇报结果，未完成说明进度与预计时间。", target:"session" }`；
    - 每日/每周报告也可绑定会话；独立后台任务用 `target:"background"`；
    - 一次性任务投递成功后自动完成，不重复触发；要再检查需新建任务或编辑改期。
  - 管理任务：新增 `automation_update`；不再写「同 id create 覆盖」。
- 新增 `docs/plans/2026-10-21-自动化任务-会话绑定与一次性调度.md`（本计划的完整实施记录）。
- `docs/迭代记录/2026-10.md` 顶部新增 `## 2026-10-21` 小节，记录需求来源、落地文件、测试数、边界。
- 不修改 `AGENTS.md` 的主题钩子契约（本次不新增 `data-control`）。

## 五、验证方式

### 自动化测试

1. `src/shared/automation.test.ts`（新增）：
   - cron/after/at 展示；`formatAutomationDelay`；提醒消息解析（标题/正文/非提醒消息返回 undefined）。
2. `src/main/automation-store.test.ts`：
   - 旧 `{cron}` 数据 normalize 后补 `kind:"cron"`；
   - after 任务 round-trip、`scheduledAt` 缺失时由 `createdAt + afterSeconds` 补齐；
   - 非法 at/after 被丢弃；
   - 会话字段 round-trip；
   - `recordAutomationRun(..., { completeOneShot:true })` 置 `enabled:false` + `completedAt`；
   - `lastRun.status:"delivered"` 保留。
3. `src/main/automation-scheduler.test.ts`：
   - after/at 未到期不触发；
   - 到期触发一次；跨 tick 不重复；不同 `scheduledAt` 改期后重新触发；
   - `completedAt`/`enabled:false` 不触发；
   - `reportMissed` 不把一次性任务报成「今日已错过」；
   - `start()` 立即补投已到期一次性任务（用假 timer 或直接 `tick` 覆盖）。
4. `src/main/automation-tools.test.ts`：
   - `cron`/`after_seconds`/`at` 恰好一个的校验；
   - 默认 `target:"session"` 时写入 `getSession()` 的 id/path/title/workspace；
   - `target:"background"` 不写会话字段；
   - `automation_update` 改名/改期/改绑定/清绑定；
   - list 摘要包含「仅一次」「会话」。
5. `src/renderer/src/lib/automation-call-preview.test.ts`（新增）：
   - 从 `automation_create` 参数解析标题/触发方式；
   - 从工具输出解析 taskId；非法/失败输出返回 undefined。
6. `src/renderer/src/AutomationSettings.test.tsx`：
   - 一次性任务行显示「仅一次」与「已完成」；
   - 会话 chip 存在且发送 `automation.session.open`；
   - 表单切换触发方式后提交出正确的 schedule（可用组件测试或抽纯函数测试）。

### 构建与全量回归

- `npm test` 全绿。
- `npm run build`（tsc node + web + electron-vite）全绿。

### 手动冒烟场景

1. 在同一会话问「5 分钟后检查刚才启动的后台任务」→ Agent 调 `automation_create`（after_seconds=300, target=session）→ 设置页出现「仅一次 · 5 分钟后」+ 当前会话 chip；会话中出现任务卡片。
2. 等到 5 分钟（或把 `scheduledAt` 改到 1 分钟内）→ 原会话出现 `[定时任务提醒] …` 用户消息，Agent 基于原上下文执行检查并回复；运行记录出现「已投递」。
3. 会话正在执行时到期 → 提醒进入 followUp 队列，当前回合结束后再处理，不打断当前回合。
4. 重启应用后到期的 one-shot → 启动后补投一次，然后任务显示「已完成」、不再触发。
5. 删除关联会话后到期 → 运行记录显示明确错误，任务保留可编辑/删除，不崩溃。
6. 旧 cron 后台任务：仍按原逻辑新建后台会话执行，现有运行记录/回看不受影响。
7. 设置页手动创建 after/at 任务、选择「后台新会话」与「关联会话」两种目标，均能正确保存并在列表展示。

## 六、风险、假设与边界

- **冷恢复依赖会话文件**：新建后从未落盘的空会话没有 JSONL，重启后无法定位；任务会报「关联会话不存在或尚未落盘」，不会静默改投后台。创建时尽量快照 `sessionPath`，并在首次助手消息落盘后可再次保存。
- **跨工作区/跨角色恢复**：新增 `workspaceOverride` 与 `agentSessionDirectories(agentId)`，避免使用当前焦点工作区错误恢复；不切换用户当前角色/工作区（`skipActivate`）。`automation.session.open` 才按用户点击显式切换角色。
- **一次性精度**：scheduler 仍是 60 秒 tick，5 分钟延时最大误差约 1 分钟；不引入秒级定时器。
- **投递语义**：`delivered` 只表示消息进入会话/队列，不表示模型执行成功；运行记录页文案明确区分，不把投递当成功结果。
- **权限**：会话绑定任务在用户原会话中执行，沿用该会话的权限模式；若无人值守时遇到权限确认，回合会等待用户处理（与现有交互式会话一致）；独立后台任务仍使用任务 `accessMode`（默认 full）。
- **兼容性**：旧任务无 `kind` 按 cron 处理；旧 `{cron,timezone}` 文件无损读取；`enabled` 暂停语义不变；不删除旧运行记录。
- **UI 主题契约**：本次不新增 `data-pane`/`data-control`，只加样式类，避免五处主题镜像同步成本。
- **不做的部分**：不实现参考项目的完整 delivery history 分页、任务详情右侧栏、每周/每天独立规则种类（cron 已可表达）、投递重试队列；这些留作后续。
