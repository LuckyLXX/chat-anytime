# 计划：性能优化 P0 四项（settings 写入治理 · 会话摘要缓存 · session.open 去重 · App 订阅收窄）

> 状态：待实施（用户已确认范围：P0 四项全做；第 1 项已确认走「存储分层」方案 A）
> 自包含：本文件可由一个全新会话仅凭它完成实施，不依赖任何会话内讨论。

---

## 0. 执行环境前置条件（先读这一节）

**必须在安装版（打包版）里执行本计划。**

原因（这是用户 2026-09-25 明确提出的要求）：宿主若是 `npm run dev`，编辑 `src/**` 会触发 electron-vite 热重载/重建：

- **utility 进程重建 = 正在执行本计划的会话被直接杀掉**（会话跑在 utility 进程里）；
- `npm run build` 会重写 dev 正在服务的 `out/`。

因此：

1. 实施前由**用户**停掉 `npm run dev` 并切到安装版启动。**Agent 绝不得自行结束或重启宿主应用及其开发进程**（项目纪律）。
2. 验证只用 `npm test`（vitest，不写 `out/`）与 `npm run build`（写 `out/`，dev 停止后无副作用）。以测试与构建为准，重启应用生效是用户的步骤。
3. 本计划按「**一项一提交**」推进，每项做完立即 `git add` + `commit`。万一中途被打断，重进后看 `git log` 与 `docs/迭代记录.md` 待办即可判断进度（这也是每项一提交的第二个理由）。
4. 本计划会变更 settings 的**落盘格式**，涉及与旧版本共存的风险，见第 5 节。

---

## 1. 背景与实测基线

**需求来源**：用户 2026-09-25 提出「对项目整体性能进行一次优化，包括内存占用、切换流畅度、运行时卡顿」。分析已完成（见第 2 节），结论是瓶颈集中在三处「无脑全量」实现，不在 React、也不在 Pi 运行时本身。用户选定 P0 四项全做，并确认第 1 项采用「存储分层」方案。

用户体感最差的三个场景（由其勾选）：**切换会话 / 切换助手**、**长会话里 AI 文字流式输出**、**工具在跑 / 终端输出刷屏**。

### 1.1 本机实测基线（2026-09-25，探针读数，不是估算）

| 项 | 数值 |
| --- | --- |
| `%APPDATA%/chat-anytime/settings.json` | **25,479,845 B** |
| └ `appearance` | 25,247,990 B（占 99.1%） |
| └── `customThemes` | 19,620,126 B（4 套主题内联 base64 素材） |
| └── `customCssAssets` | 5,622,238 B（2 张壁纸 base64） |
| └ `providers` | 132,314 B |
| 读 + `JSON.parse` / `JSON.stringify(,null,2)` / `writeFileSync` 25 MB | 147 ms / **125 ms** / 45 ms |
| 剥掉两个资产字段后的 settings 体积 | **236,856 B** |
| 当前助手会话目录（黑鱼河·开发） | 179 文件 / 263.9 MB；其中 146 文件（205 MB）集中在**一个**工作区子目录 |
| 全量会话扫描（读 + 逐行 parse + 抽文本，等价复刻 `buildSessionInfo`） | **2056 ms**（单助手）/ **5159 ms**（全 439 文件 649 MB） |
| 最大单会话 jsonl | 44 MB（其中 43 MB 是 toolResult 内联 base64 图片） |
| 测试基线 | 155 文件 / **1905 用例全绿**（18.7 s） |

---

## 2. 现状勘察（根因，已核到行）

### 2.1 每条命令同步重写 25 MB settings.json

- `src/main/index.ts:705`：`ipcMain.handle("runtime:send", …)` → `updateSettings(command)` + `sendToRuntime(command)`。**这是所有渲染端命令的唯一入口**（preload `src/preload/index.ts:28` 的 `send` → `runtime:send`）。
- `src/main/index.ts:344`：`updateSettings` 的 switch 结束后**无条件** `persistSettings()`（唯一提前 `return` 的是 `jev.test`）。
- `src/main/index.ts:254`：`persistSettings(){ if (settingsCache) writeJson(settingsPath(), settingsCache) }`。
- `src/main/index.ts:128-131`：`writeJson` = `writeFileSync(path, JSON.stringify(value, null, 2), "utf8")` —— **同步、非原子、无脏标记、无 debounce、无差分**。
- 后果：**每次用户命令阻塞主进程约 170 ms**（125 ms stringify + 45 ms 写；缓存命中路径）。`session.open` 只改 `agentWorkspaces` 几十字节，却要重写 25 MB —— 这是「切换会话/助手卡」的第一号成因。
- 附带数据风险：原地截断写；`readJson`（`:133`）的 `catch` 返回 `undefined` → `migrateSettings` 回落默认值 → **一次半写崩溃就可能静默清空 24 MB 主题与壁纸**。

### 2.2 每轮对话重扫 264 MB 会话目录

- 触发点：`src/main/pi-runtime.ts:2135-2142`（**每条 assistant 消息完成**）+ `:2252-2257`（每个生命周期事件）→ `scheduleSessionsRefresh()`（`:1318-1325`，500 ms 防抖，**无 in-flight 去重**）。
- `src/main/pi-runtime.ts:2610` `refreshSessions()` → `sessionDirectories()`（`:1594`，返回 agent 根 + 各工作区子目录，含 `checkpoints/`）→ 对每个目录 `SessionManager.listAll(dir)`。
- Pi 侧 `node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js:492-560` `buildSessionInfo`：对**每个文件**整读 + 逐行 `JSON.parse` + 把全部消息文本拼成 `allMessagesText`（**本项目从不消费该字段**，agent-1787125730575 一次要拼 3790 万字符）。**无 mtime/size 缓存**。
- 后果：稳态下每轮对话付 ~2 s 的同步 `JSON.parse`，**就发生在流式输出与工具 RPC 所在的事件循环上**。

### 2.3 `session.open` 重复全量读文件

- `src/main/pi-runtime.ts:3513`：`const discovered = SessionManager.open(target)` —— 只为拿 sessionId 与 cwd 做探测，而 `SessionManager.open` 的构造函数**整文件加载全部 entries**（`session-manager.js:668` `loadEntriesFromFile(this.sessionFile)`）。
- `src/main/pi-runtime.ts:3546 / 3556`：再 `SessionManager.open(target, recordRoot, workspace)` 一次正式构造。
- 后果：**切到已在内存里的会话也白付一次全文件读**（`:3525` 之后的 `liveSessions.get(discovered.getSessionId())` 命中后只是 `activate(live)`，探测那份解析结果被丢弃）；冷切换（44 MB 会话）付**两次**，≈1 s 事件循环阻塞。
- 历史：`docs/迭代记录/2026-08.md` 早期条目「切换会话时速度特别慢，存在比较严重的性能问题」已标记完成，但当前代码的探测式重复 open 仍在，且文件量级已涨到 264 MB/助手。

### 2.4 工具输出期间整棵 App 重渲染

- `src/renderer/src/App.tsx:338`：`const executions = useDesktopStore((state) => state.snapshot.executions)`。
- 工具 output 逐帧增长 → `src/renderer/src/store.ts:118-133` `mergeExecutionsPreservingIdentity` 判为变化 → 返回**新数组** → App 重渲染。
- 而 `src/renderer/src/App.tsx:1481` 的 `sidebarInner` 是**未 memo 的裸 JSX**、`src/renderer/src/components/ArtifactPreview.tsx:181` 的 `ArtifactPreview` **也未 memo** → 侧栏每个工作区分组/会话行、顶栏、预览壳在工具运行期间 **20 fps 全量重建**。
- `src/renderer/src/App.tsx:313-327` 的注释表明「细粒度订阅 + 靠 store 身份保留让流式帧不触发选择器」是**明确的设计意图**；只有「正在变化的 execution」这一条漏了，属疏忽而非设计。
- 佐证：文字流式期间 `executions` 引用不变 → 早退命中 → App 不重渲染。所以这一项只在工具运行/输出刷屏时发作，与用户体感吻合。

### 2.5 其它已确认健康、本轮不动的部分（避免重复投资）

PTY/SSH 各限 5 个；checkpoint 单文件 1000 行压缩 + 全局 50 MB + 30 天清扫；截图 20 张；作品墙/运行记录各 200 条；usage-stats 有 mtime+size 缓存；MCP 随配置 reconcile；`disposeRecord`（`pi-runtime.ts:1328-1360`）引用清理完整、无定时器泄漏；KaTeX 按需 + Mermaid 懒加载。`store.ts` 的 `mergeMessagesPreservingIdentity`、`chat-layout.ts` 的分组器、`message-normalize.ts:91` 的 WeakMap 缓存是「历史气泡不被流式牵连」的四道护栏，**任何改动都必须让它们继续拿到稳定的消息引用**。

---

## 3. 第 1 项 `perf(settings)`：settings 写入治理 + 存储分层

### 3.1 落盘格式

| 文件 | 内容 |
| --- | --- |
| `settings.json`（沿用） | 全部字段，但 `appearance.customThemes` 与 `appearance.customCssAssets` **不再写入**。实测剥掉后仅 **236,856 B** |
| `appearance-assets.json`（**新增**，同目录） | `{ customThemes, customCssAssets }` |

**内存中的 `settingsCache` 形状完全不变** —— 资产在读取时被合并回 `raw.appearance`，所以 `migrateSettings`、bootstrap、协议 `DesktopSettings`、渲染端**零改动**。

### 3.2 新增 `src/main/settings-store.ts`（纯函数 + 显式路径入参，便于测试）

符合仓库既有约定「能力簇抽成对显式输入的纯构造器」（`runtime-*.ts` 系列）：

- `settingsPath(userDataDir)` / `appearanceAssetsPath(userDataDir)`
- `readSettingsFile(userDataDir)` → `{ raw, assetsSource }`，`assetsSource: "file" | "inline" | "none"`
- `writeSettingsFile(userDataDir, settings, opts)` → 按需分别写两个文件，均走原子写
- `diffSettings(prev, next)` → `{ small: boolean, assets: boolean }`
- `sameJsonValue(a, b)`：递归精确深比较（对象键集合顺序无关；字符串用 `===`，是值语义的 memcmp）
- `writeJsonAtomic(path, value)`：同目录 `tmp` + `renameSync` 覆盖；失败回退直接写并在返回值里标记

### 3.3 变更判定口径（这一项的核心，必须精确）

进入 switch **之前**做浅快照：`const prev = { ...settings }`（18 个顶层键，引用级别，零成本）。

- `small` = **除 `appearance.customThemes`/`appearance.customCssAssets` 外的所有顶层键**逐个 `Object.is(prev[k], settings[k])`。字符串是值比较，天然正确；对象/数组引用不同时**多报**（无害，最多多写 0.2 MB）。
- `assets` = 这两个字段的**精确**深比较 `sameJsonValue`。**必须精确**：多报就白写 25 MB（正是要消灭的成本），少报就丢用户数据。

实测深比较成本：`customThemes`（19.6 MB）跨克隆比较 **2 ms**；`customCssAssets`（5.6 MB）**18 ms**。且只在 `prev.appearance !== settings.appearance`（即 `settings.save`/`appearance.save` 命令）时才需要做 —— 其它命令 `appearance` 引用未变，早退为 0 ms。

### 3.4 改 `src/main/index.ts`

1. `loadSettings()`（`:237-252`）改走 `readSettingsFile`；保留 `legacyApiKey` 分支与「文件不存在则写默认值」；记下 `assetsSource`。
2. `updateSettings(command)`（`:255-345`）：进入 switch 前浅快照 `prev`；switch 结束后按 `diffSettings(prev, settings)` 决定写什么。
3. **debounce ~300 ms** 合并连续命令的写入 + 导出 `flushPersist()`；把 `flushPersist()` 挂到已有的 `before-quit` 回调（`:709`；`window-all-closed → app.quit → before-quit` 覆盖正常退出路径）。
4. `assetsSource === "inline"` 时强制写一次 `settings.json` 把内联资产摘掉，写完清标记（一次性迁移）。
5. `:434` 的 `custom-models` 推送分支（`source.providers = …; persistSettings()`）同样改走新的按需写入。
6. 非写入类命令（prompt / abort / permission.resolve / question.resolve / thinking.select / model.select / gallery.* / design.* / browser.* / terminal.* / ssh.* …）→ **一次都不写**。

### 3.5 预期收益

| 命令类型 | 现状 | 改后 |
| --- | --- | --- |
| `session.open` / `agent.select` / `session.pin` / `workspace.open`（只改几十字节） | 170 ms + 25 MB 同步写 | **~2 ms + 0.2 MB** |
| prompt / abort / permission / thinking / model（不改 settings） | 170 ms + 25 MB 同步写 | **0** |
| 真正改主题/壁纸（`appearance.save` 且资产确实变了） | 170 ms + 25 MB | 170 ms + 25 MB（用户主动保存，可接受） |

顺带修掉「非原子写 + `readJson` 吞异常 → 半写即丢 24 MB 主题」的数据风险。

---

## 4. 第 2 项 `perf(session)`：会话摘要缓存 + 单飞

### 4.1 新增 `src/main/session-summary-cache.ts`

- 类型 `SessionSummary = { path, id, cwd, name?, created, modified, messageCount, firstMessage }` —— Pi 的字段**去掉无人消费的 `allMessagesText`**。
- `summarizeEntries(entries, header, stats)`：从 entries 算 messageCount / firstMessage / modified。
- `listSessionSummaries(dirs, deps?)`，`deps` 注入 fs 与 `openSession` 以便测试：
  1. 每个目录 `readdir`，对 `*.jsonl` 逐个 `stat`（179 个文件几毫秒）。
  2. **缓存命中**（键 = 小写化绝对路径；值 = `{ mtimeMs, size, summary | null }`）→ 直接复用，**不读文件**。
  3. 未命中 → 先 `readSessionHeaderLine(path)` **只读首行**（有界读 256 KB，找不到换行则放弃）。首行 `type !== "session"` → 缓存 `null` 并跳过。
     - 这步**必需**：agent 根目录有 `tool-audit.jsonl`（13.4 MB），`checkpoints/` 有 21 个文件（36 MB），必须廉价拒绝；且 `SessionManager._setSessionFile` 对「非空但不是 Pi 会话」的文件会**直接抛错**（`session-manager.js:674`），不能靠它兜底。
  4. 首行通过 → `SessionManager.open(path, dirname(path)).getEntries()`（该文件本来就变了，读一次不可避免；**复用 Pi 自己的行解析器**，不重写解析逻辑），配 `getSessionId()` / `getCwd()` / `getSessionName()` + `summarizeEntries()` 出字段。
     - `getEntries()` 是**公开 API**（`session-manager.js:1103`，返回去掉 header 的全部 entries 的浅拷贝）。
     - `modified` = message 活动时间最大值 → 回退 header 时间戳 → 回退 `stat.mtime`；`created` = header 时间戳；`messageCount` = `type==="message"` 条数；`firstMessage` = 第一条 role 为 user 且文本非空的 message（兼容 content 为字符串或 parts 数组）。
  5. 本轮没见到的路径从缓存里 **prune**。
- `liveSummaries` 入参：调用方传入「已在内存」的会话摘要（从 live record 的 `sessionManager.getEntries()` 直接算，**零 I/O**）。这样每轮对话唯一变化的那个文件（当前会话）连读都不需要。

### 4.2 改 `src/main/pi-runtime.ts`

- `refreshSessions`（`:2610`）用 `listSessionSummaries` 替换 `SessionManager.listAll`；先从 `liveSessions` 构造 `liveSummaries` 传进去。
- 加 **single-flight + 合并**：`refreshInFlight` + `refreshQueued`；进行中的刷新结束后，若期间又来过请求则再跑一轮。`scheduleSessionsRefresh` 的 500 ms 防抖保留。
- 用到的字段（`path/id/cwd/name/firstMessage/modified/messageCount`）与 `sortSessionSummaries` 的输入契约保持不变。
- **不动** `sessionDirectories()`（它同时被 `:4027` 的 `findSessionFileById` 使用，语义敏感；`checkpoints/` 由首行闸门廉价过滤即可）。

### 4.3 预期收益

每轮对话 2056 ms → **≈ readdir + stat（10 ms 量级）**。重启后首次全量扫描仍会解析一次（一次性 ~2 s，可接受，不在本轮优化）。

---

## 5. 第 3 项 `perf(session)`：`session.open` 去掉重复全量读

### 5.1 新增 `src/main/session-open-plan.ts`（纯决策，可单测）

- `readSessionHeaderLine(path)` → `{ id, cwd, createdAt } | undefined`（有界读首行）。
- `planSessionOpen({ target, root, exists, liveFileMatches, header })` → `"live" | "cold" | "fallback"`：
  - `liveFileMatches` 为真（`liveSessions` 中已有记录的 `getSessionFile()` 等于 target）→ `"live"`：直接 `activate`，**零读盘**（今天这条路也要先全量 open 一次）。
  - 否则首行能读出 `id` + `cwd` → `"cold"`：用它算 `recordRoot` 并做目录校验，然后**只 open 一次** `SessionManager.open(target, recordRoot, workspace)`（传 `cwdOverride` 可跳过 Pi 内部那次 header 复读）。
  - 首行读不出 / 首行非 session → `"fallback"`：走今天的 `SessionManager.open(target)` 探测路径，**完整保留**两条既有防御：
    - 「文件不存在时 Pi 会另生成 sessionId、cwd 回退 `process.cwd()`（= 安装目录）并把安装目录写进助手最后工作区」（`pi-runtime.ts:3496-3502` 的 2026-09-16 根因）；
    - 「会话路径与工作区不匹配」（`:3520-3522`）。

### 5.2 改 `src/main/pi-runtime.ts` 的 `session.open` 分支

按 `planSessionOpen` 分派；`"live"` 分支同样执行 `rememberWorkspace(record.workspace)`（顺序保持在靠前的校验之后，不脏写助手最后工作区），并 `emitState()`。

### 5.3 预期收益

切到内存中的会话：**1 次全文件读 → 0**；冷切换（44 MB）：**2 次 → 1 次**（≈1 s → ≈0.5 s）。

---

## 6. 第 4 项 `perf(renderer)`：收窄 App 的 executions 订阅

### 6.1 新增 `src/renderer/src/lib/execution-select.ts`

两个纯函数，**返回原始值**（字符串/undefined），以便 zustand 用 `Object.is` 比较、且能命中早退：

- `lastReviewExecutionId(executions): string | undefined` —— 工具栏「查看最新变更」的可用态。
- `lastCompletedChangedExecutionId(executions): string | undefined` —— 「AI 改了正在编辑的文件」同步 effect 的触发键。

单次循环、**无分配**（不得返回新对象/数组，否则每帧都会触发渲染，等于没改）。`E` 为数百量级，每帧成本可忽略。

### 6.2 改 `src/renderer/src/App.tsx`

- 删掉 `:338` 的 `executions` 订阅，改为上述两个原始值选择器。
- `latestReviewExecution`（`:1329`）、`handleEditorResolveConflict`（`:1427`）、文件同步 effect（`:1443-1453`）改为在回调/effect 体内用 `useDesktopStore.getState().snapshot.executions` 现取；effect 依赖数组换成 `lastCompletedChangedExecutionId`。
- 因为 App 不再逐帧重渲染，`sidebarInner` 内联与 `ArtifactPreview` 未 memo **本次不动**（不顺手重构）。

### 6.3 预期收益

工具输出期间 App 的 20 fps 整树重渲染 → **0**（只有派生原始值真的变化才渲染）。

---

## 7. 数据落盘格式变更：迁移规则、共存风险与恢复

### 7.1 读取优先级（防数据被旧版本静默抹掉，**必须按此实现**）

1. 读 `settings.json` 得 base。
2. `appearance-assets.json` 存在且可解析 → 记 A（并取其 mtime）。
3. base 里 `appearance.customThemes` / `appearance.customCssAssets` 键存在 → 记 I（内联，旧格式或旧版本刚写过）。
4. 决策：
   - A 存在 且（I 不存在 或 `mtime(A) >= mtime(settings.json)`）→ **用 A**；
   - 否则 I 存在 → **用 I**（尊重最新写入者：旧版本刚改过主题时吸收它的结果）；
   - 都没有 → 空（正常默认）。
5. **读取路径绝不删除 `appearance-assets.json`。**

由此保证**任何一侧都不会静默丢数据**：新版本写分层 → 旧版本之后重建内联 → 新版本再读时按 mtime 吸收回来；反之亦然。

### 7.2 写入

资产变化时两个文件一起写：`settings.json` 只写小字段，资产文件写全量，并保持二者一致（同一操作内完成）。

### 7.3 已知共存表现（与既有待办 T7 相关）

`docs/迭代记录.md` 待办 **T7** 已记录：dev 与打包版共用 `%APPDATA%\chat-anytime`。本次格式变更叠加其上的表现：

- 迁移后，**旧代码（安装版 1.3.2）看不到自定义主题与壁纸**（它只认 `settings.json` 里的内联字段），观感是「主题没了 / 变回默认」。
- **数据没丢**，就在 `appearance-assets.json` 里。
- 建议**迁移窗口内只运行一个版本**；旧版本若继续使用并改了主题，按 7.1 的 mtime 规则会被新版本吸收。

### 7.4 手动恢复步骤（写进迭代记录，供用户/后续会话使用）

若需回到旧格式（或回滚代码）：把 `appearance-assets.json` 的 `customThemes` 与 `customCssAssets` 两个字段合并回 `settings.json` 的 `appearance` 即可。**因此该文件绝不能删。**

---

## 8. 验证方式

### 8.1 硬门槛（每项完成即验，最后整体再验）

- `npm test`：基线 155 文件 / 1905 用例全绿；改动后**用例数只增不减、全绿**。
- `npm run build`：双 tsconfig + electron-vite build 全绿。

### 8.2 新增测试

- `src/main/settings-store.test.ts`
  - 脏标记：无变更 → 不写；**内容相同但引用不同**的 appearance → 不写。
  - 分层落盘：资产只出现在 `appearance-assets.json`；`settings.json` 不含这两个字段。
  - 迁移往返：旧格式（内联资产）→ 读 → 写 → 再读，**内容完全不变**。
  - 7.1 的四种优先级组合各一例（A 新于 settings / A 旧于 settings 且 I 存在 / 只有 A / 只有 I）。
  - `writeJsonAtomic` 不留半写文件、`sameJsonValue` 精确性（键序无关、能识别真实差异、不误报）。
  - **契约测试**：遍历 `defaultSettings()` 的每个顶层键，逐个改值都必须被判为变更（防「新字段静默不落盘」，与既有 `settings-save-contract.test.ts` 同款风格）。
  - debounce 合并 + `flushPersist()` 立即落盘。
- `src/main/session-summary-cache.test.ts`
  - **与 Pi 的 `SessionManager.listAll` 在同一夹具目录上对拍**（字段逐个相等：path/id/cwd/name/created/modified/messageCount/firstMessage）。夹具覆盖：无 `session_info`、有 rename 与清空、content 为字符串 / parts 数组、缺 timestamp、非 session 文件（模拟 tool-audit / checkpoint）。
  - 缓存命中不重读（注入计数 fs）；非 session 文件负缓存；文件删除后 prune；`liveSummaries` 优先于读盘。
- `src/main/session-open-plan.test.ts`：三条决策分支 + 首行读取的四种情况（正常 / 首行非 session / 空文件 / 无换行）。
- `src/renderer/src/lib/execution-select.test.ts`：只有 `output` 变化时两个选择器返回**同一原始值**；新增带 patch 的 execution 时 `lastReviewExecutionId` 才变。
- `src/main/app-subscription.test.ts`（源码断言，先例：`settings-save-contract.test.ts`、`agent-settings-style.test.ts`）：App.tsx 不得再订阅 `state.snapshot.executions`，且必须使用新选择器。

### 8.3 反向验证（逐项转红，项目纪律）

| 项 | 临时还原 | 应转红的用例 |
| --- | --- | --- |
| 1 | `persistSettings()` 的无条件调用 | 脏标记用例 |
| 1 | 单个顶层键的比较 | 契约用例 |
| 2 | 去掉 mtime/size 缓存 | 「命中不重读」用例 |
| 2 | `firstMessage` / `modified` 改回随手写法 | 对拍用例 |
| 3 | `"live"` 分支改回先 open | 决策分支用例 |
| 4 | 还原 App.tsx 的 subscriptions | 源码断言 |

### 8.4 真实数据离线探针（只读，不动运行中的实例）

- 用真实 `settings.json` 实测分层前后单次持久化的**毫秒数与字节数**。
- 用真实 264 MB 会话目录实测 `listSessionSummaries` 冷/热两轮，对比 **2056 ms** 基线。
- 对真实 44 MB 会话实测「只读首行」vs「全量 `SessionManager.open`」。

### 8.5 边界（明确不做）

Agent 无法重启运行中的应用：验证以测试、构建与离线探针为准；**真机体感确认（切换会话 / 长会话流式 / 工具刷屏）需用户重启后复核**。本轮不 push、不打 tag、不动 `package.json` 版本号。

---

## 9. 风险与假设

- **分层迁移**：新文件落在同一 userData 目录；读取端兼容旧内联格式；按 7.1 的优先级与 7.4 的恢复路径兜底。若迁移往返测试失败 → 回退到方案 B（单文件 + 脏标记 + debounce + 原子写），**届时如实上报并重新与用户对齐**（B 无法解决「切换会话仍写 25 MB」）。
- **debounce 丢最后一次写**：`before-quit` flush 覆盖正常退出；异常崩溃可能丢最后 ~300 ms 内的改动（与主流应用同量级）。此取舍写进代码注释与迭代记录。
- **缓存失效口径**：`mtimeMs + size`。Pi 追加写会同时改二者；`pin`/`rename` 走 `appendSessionInfo`（文件变了）→ 正确重解析；删除 → prune。**假设**：不存在「mtime 与 size 都没变但内容变了」的写入方式（同尺寸原地改写）—— 在 Pi 的 append-only 模型下成立；若将来出现，表现为列表标题滞后，不是数据损坏。
- **`SessionManager.open` 解析非 Pi 会话文件会抛错**（`session-manager.js:674`）：由首行闸门挡住，且有专门测试。
- **第 4 项选择器每帧 O(E) 扫描**：必须无分配，否则等于没改（写进测试断言）。
- **未改动但相邻的开销（本轮明确不做，已记录）**：`settings.save`/`appearance.save` 仍通过 IPC 传约 24 MB 载荷（P1）；流式全量快照每 50 ms 一次（P1）；流式 markdown/代码高亮每秒 20 次全量重解析（P1）；消息列表未虚拟化（P2）；utility 常驻会话不驱逐（P2）；浏览器预览 tab 无上限（P2）。

---

## 10. 收尾

1. **提交**：四项各一个提交，`perf(settings)` / `perf(session)` / `perf(session)` / `perf(renderer)`，中文描述，仿仓库现有风格（`git log --oneline` 可查）。
   **只 `git add` 本计划改动的文件** —— 工作区有并行的未跟踪文件（`ChatAnyTime Setup 1.3.2.exe`、`docs/plans/2026-09-21-*`、`docs/架构图/`、`outputs/`、`.pidesktop-subagents.json`），一律不碰。
2. **文档**：`docs/迭代记录/2026-09.md` 按现有格式追加 4 条（需求来源 → 落地关键文件与决策 → 关键数字 → 踩坑 → 验证结论 → 边界，每条 ≤1200 字符）；`docs/迭代记录.md` 的「最新进展」加一行；如涉及待办则同步（T7 与本次共存风险相关，应补一句）。
3. **`AGENTS.md`** 补两条稳定契约：① settings 存储分层与写入纪律（脏标记 + debounce + 原子写 + 两文件优先级）；② 会话摘要缓存的失效口径与「live 会话零 I/O」纪律。
4. **长期记忆**：用 `memory_write` 沉淀「PiDesktop 性能热点与 P0 结论」与「settings 分层约定」，避免下次会话从零分析。
