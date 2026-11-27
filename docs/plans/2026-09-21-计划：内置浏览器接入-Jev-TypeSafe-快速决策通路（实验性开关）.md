# 计划：内置浏览器接入 Jev/TypeSafe 快速决策通路（实验性开关）

## 0. 背景与目标

**需求来源**：用户看到开源项目 `D:\开源仓库\jev-ultrafast`（Browser Use × TypeSafe 的浏览器 agent 演示），希望把它的「快速决策」能力接到 PiDesktop 的内置浏览器自动化上，并明确：**Jev 开关是一个增强选项**——内网环境没有 TypeSafe，所以默认关闭、必须显式开启才注入工具。

**jev-ultrafast 的做法（已通读源码，是其价值所在）**：
1. `snapshot.js` 一次原子 DOM 读取，页面侧用 `WeakMap` 给每个真实 DOM 节点分配自增 id（`window.__jevFast`），页面文本与全部可见交互元素（含当前值、勾选/选中/展开态）一趟带出；几何在输入前**重新取**并做 hit-test。
2. `model.py` 的 `action_space()` 把观察结果转成**动态动作空间**：一个 `operation` 单选（CLICK / TYPE_TEXT / SELECT / 页面上的自定义控件 / WAIT / DONE / BLOCKED）+ **每个 operation 各自的合法 target 单选**（只给该 operation 兼容的元素）。
3. 一次 TypeSafe 请求**同时**问出 operation 与所有 target（speculative fan-out），代码只消费「被选中 operation」对应的那个 target head。
4. 只有 `TYPE_TEXT` 才调用小模型写字段值，且**整个 helper 输入不变时**才复用上一次的生成值（stale 重试、绝不重复消耗文本生成）。
5. 执行前做 freshness/遮挡复核；执行**先记日志再观察**（页面导航也不丢记录）；导航后再修预算；DONE 需可见证据。
6. 效果：单个任务中位 9.45s → 7.09s，浏览器协议调用 1092 → 101（同一任务 3 次重复，非通用基准）。

**目标**：在 PiDesktop 里提供一条**并行的、可开关的**浏览器决策通路 —— 由 Jev 逐轮决策（而不是主模型逐轮 tool call），主模型只发起一次「目标」，循环在主进程内跑完；默认关闭，开启后多一个 `browser_jev_run` 工具。

**非目标（明确排除）**：
- 不替换、不改动现有 `browser_*` 工具的行为与语义（它们继续用 @eN 索引+签名体系）。
- 不引入 Python 依赖、不引入 browser-harness；只用主进程已有的 CDP（`webContents.debugger`）与页面内 `Runtime.evaluate`。
- 不做时间线/调试面板可视化（用户已选 MVP；后续可加）。
- 不做「模拟人手速的录制回放」。

---

## 1. 现状勘察结论（关键文件与行为）

### 1.1 现有浏览器自动化的三层结构
| 层 | 文件 | 职责 |
| --- | --- | --- |
| 工具层（utility 进程） | `src/main/runtime-browser.ts`（15 个 `browser_*`，`buildBrowserTools(deps)` at :204） | 参数校验 → `run(deps, op)`（:72）→ 结果渲染成文本；busy 重试 `runWithBusyRetry`（:60） |
| RPC | `src/main/pi-runtime.ts:396-416` `requestBrowserAutomation`（`BROWSER_RPC_TIMEOUT_MS = 120_000`）；结果不排队，`browser-automation.result` 在 `parentPort.on("message")` 里优先分流（:4738） | utility → main |
| 主进程控制器 | `src/main/browser-automation.ts`（2049 行）`BrowserAutomationController.handle()`（:875）→ `withTabLock`（:1217，每标签页串行）→ `withOpTimeout(execute(...))`（`MAIN_OP_TIMEOUT_MS = 110_000`，:700）→ `execute()` switch（:1244） | CDP 驱动可见 `WebContentsView` |

主进程 IPC 分发在 `src/main/index.ts:338-347`（`browser-automation.request` → `handle` → 回 `browser-automation.result`）；会话销毁释放 `browser-automation.session-disposed`（:363）。

### 1.2 现有引用体系（决定新能力的实现方式）
- `buildSnapshotScript(cap, pageTextCap)`（:311）页面内 `COLLECT_CORE`（:177）**深度优先**遍历（穿 open shadowRoot 与同源 iframe），按固定 `SELECTOR` 取可见交互元素；`items[]` 带 `tag/role/type/id/cls/name/text/value/checked/selected/expanded/href/obstructedBy/x/y`。
- 主进程 ref 表：`tabRefs: Map<tabId, RefEntry[]>`（:825），`RefEntry = { signature, url }`；**没有**稳定节点身份，`@eN` 就是「第 N 个被收集到的元素」+ `elementSignature`（:618）比对；导航时整表删除（:1252）。
- 定位：`buildLocateScript(index)`（:390）→ 重新取第 index 个元素、`reveal()` 滚入视口、`hitTest()` 判遮挡，返回签名与描述；`verifyRef`（:1387）比对签名与 URL。
- **关键事实**：jev 的 WeakMap 节点 id 是本需求要新增的东西，最自然的落点是**页面侧**（主进程已有 `evaluate()` 通道 :1347 与 `cdp()` :1342）。
- **踩过的坑（必须继承的纪律）**：`buildTypeScript`（:426）与 `buildSelectScript`（:467）都在注释里钉死了「签名必须在清空/改值**之前**采集」，否则改已有内容的输入框必然误报「引用失效」。

### 1.3 工具注册与权限的完整 checklist（新增 `browser_*` 工具要动的地方）
1. `src/shared/protocol.ts:748` `BrowserAutomationRequest`（判别联合）+ `:772` `BrowserAutomationData`
2. `src/main/browser-automation.ts:1244` `execute()` switch
3. `src/main/runtime-browser.ts:204` `buildBrowserTools`
4. `src/main/permissions.ts:15` `toolRisk`
5. `src/main/runtime-permissions.ts:13` `summarizeArgs`（权限卡文案）
6. `src/shared/locale.ts:46` `toolLabels`
7. `src/main/pi-runtime.ts:2898`（deps 接线点）、`:2991` `recordCustomTools`、`:1788` `buildRecordTools` + `:251` `SessionRuntimeRecord`、`:1809` `toolNamesFor`（**决定是否进请求前缀**）
8. `src/main/runtime-browser.test.ts:32` 的 `toolNames` 数组（守门测试）

`promptSnippet` 会成为**每请求前缀成本**（Pi 把活动工具的 snippet 渲染进系统提示 `Available tools:` 段），项目对此有明确纪律与测试（`runtime-browser.test.ts:476` 用 `estimateToolTokens` 卡 <200 tokens）。子代理**不共享**自定义工具（`subagent.ts:331` 只给内置工具）。

### 1.4 设置项接入与两套既有范式
- 形状：`src/shared/protocol.ts:866` `BrowserSettings`、`:276` `DesktopSettings`；归一化 `src/main/settings.ts:275 normalizeBrowser` + `migrateSettings`（:453，**不漏读是唯一保证不丢配置的方式**——`persistSettings` 整体重写文件）。
- 主进程镜像：`src/main/index.ts:249` `settings.save` 分支；`settings.save` 的载荷类型在 `protocol.ts:1601`（`Pick<DesktopSettings, ...>`，新字段必须加进这个 Pick）；渲染端提交点在 `App.tsx:1255` 通用 tab 的 `<form onSubmit>`。
- 工具激活的两种范式（`pi-runtime.ts:1809 toolNamesFor`）：
  - **常驻激活**（browser/ssh/gallery）：工具始终注入，`execute` 里实时读开关。
  - **按会话注入**（design/computer）：`shouldActivateXxxTools({sessionEnabled, globalEnabled})` + 会话级状态文件（`computer-mode-store.ts`）+ `reconcileActiveTools`。
- 密钥存储：`credentials.json`（`index.ts:176-207` `loadCredentials/saveCredential/deleteCredential`，`safeStorage` 加密，**不进 settings.json**）；`initialize` 时整包下发 utility（`index.ts:404` `apiKeys: credentialsCache` → `pi-runtime.ts:3158 apiKeys = command.apiKeys`）。provider 的「已保存」提示走 `protocol.ts:282 customProviderKeyConfigured`（bootstrap 时由 `index.ts:503` 用 `Boolean(credentialsCache[provider.id])` 填充）。

### 1.5 进程内直连 LLM 的既有能力
- utility 进程持有 `modelRuntime: ModelRuntime`（`pi-runtime.ts:165`/`:3195`），可 `getModel(provider, model)` + `completeSimple(model, context, options)`（单次补全，不走 Pi 会话）。
- 现成范式 = `src/main/vision.ts`：`VisionModelCaller`（:13，结构化接口便于测试打桩）、`resolveVisionModel`（:36，从已配置 provider 目录解析）、`recognizeImages`（:103，120s 超时 + AbortController）、`assistantText`（:53）。视觉配置在 `pi-runtime.ts:3213` 缓存成 `let visionModel`，`vision.save`（:4231）后重解析。

### 1.6 「连续 N 步循环」放哪一层——已验证的边界
| 约束 | 值 | 位置 |
| --- | --- | --- |
| utility 侧单次 RPC 上限 | 120s | `pi-runtime.ts:399` |
| 主进程单操作上限（超时即释放 tab 锁，底层变僵尸） | 110s | `browser-automation.ts:700` |
| 每标签页串行锁 | 一操作一释放 | `:1217` |
| 自动化标签闲置清扫 | 30 分钟 / 5 分钟扫描 | `:82`/`:84` |

`tool.execute(toolCallId, params, signal, onUpdate, ctx)` 签名（`node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts:371`）**带 `signal: AbortSignal`**，因此「停止按钮」可传播进循环。

**结论**：循环放在 **Pi 工具层（utility 进程）**，每一次 CDP 操作作为一次**独立 RPC**（各自 120s 计时），而不是把整段循环塞进单次 RPC（那会撞 110s 天花板）。步骤重、代码少、可复用现有 busy 重试与超时语义。

### 1.7 TypeSafe（Jev）协议（联网核实）
- `POST {baseUrl}/v1/systemone`，`Authorization: Bearer <key>`；body：`{ model, state, questions }`；`state` 可为字符串/对象/数组；`questions` 是 map，三类：`noul`（返回 0–1 概率）、`choice`（返回 `choice`+`confidence`+完整 `probabilities`，≤255 选项）、`score`（返回 `score`+`legend`+`probabilities`）。
- 响应：`{ model, answers: { <你的问名>: {...} }, usage: { input_tokens, output_tokens } }`；错误形如 `{ message, error_type }`。
- 模型名：`jev-latest` / 可 pin（如 `jev-1.13.0`）；`GET {baseUrl}/v1/models` 列模型。
- 存在网关变体（Vercel AI Gateway `/typesafe/v1/...`、rout.my），用户已确认需要**可自定义 Base URL**。

---

## 2. 方案总览（已与用户对齐的 5 项决策）

| 决策点 | 结论 |
| --- | --- |
| 工具形态 | **一个** `browser_jev_run`：给目标 → 内部跑完整循环（观察 → Jev 决策 → 执行 → 复核），直到 DONE/BLOCKED/步数上限/中止 |
| 文本助手 | **新增独立配置项**：从已配置的 provider 模型里选一个当「Jev 文本助手」（Jev 只做选择，字段值由它写） |
| Jev 接入点 | 默认官方 `https://api.typesafe.ai/v1`，**支持自定义 Base URL**（可填网关）；Key 走 `credentials.json` + `safeStorage` |
| 自主边界 | 步数上限（默认 30，可配）+ 命中敏感页信号（登录/验证码/支付）主动停下并报告，交回主模型 |
| 本轮范围 | MVP：设置开关 + 密钥 + 一个工具 + 主进程执行原语 + 单测/构建全绿 |

### 2.1 架构（数据流）
```
主模型 ──browser_jev_run{goal,maxSteps}──► runtime-browser.ts（utility）
                                             │  while 步数内 & 未中止：
                                             │   1) request{op:"jevObserve"}        ─┐
                                             │   2) fetch TypeSafe /v1/systemone     │ main 进程 CDP
                                             │   3) 若 TYPE_TEXT: completeSimple(文本助手)
                                             │   4) request{op:"jevAct",...}        ─┘
                                             └─ 返回逐步轨迹文本（不回传每步给主模型）
```
工具层新增 4 个纯模块（便于单测、不进 Electron）：
- `src/main/jev-action-space.ts`：观察结果 → 动态动作空间（operation 集合 + 每 operation 的 target 集合 + 页面元素表）+ operation/target 合法性校验（对齐 jev 的 `action_space`/`validate_choice`）
- `src/main/jev-questions.ts`：NEXT_ACTION / TARGET / TEXT_VALUE 指令文本（对齐 jev `questions.py` 的语义，中文）
- `src/main/jev-client.ts`：TypeSafe HTTP 客户端（`postJson` 3 次退避重试 + 错误映射）
- `src/main/runtime-jev.ts`：工具本体 + 循环状态机（依赖注入：`request`/`callJev`/`writeFieldText`/`enabled`/`signal`）

主进程侧新增执行原语（在 `BrowserAutomationController` 内，复用既有 CDP 通道）：
- `op:"jevObserve"`：一次 `Runtime.evaluate` 返回 `{url,title,pageText,items:[{nodeId,role,label,value,checked,selected,expanded,editable,options?,obstructed?,x,y}],scroll{fixed?}}`，同时把 `nodeId → signature` 记进新表 `tabJevNodes`。
- `op:"jevAct"`：按 `nodeId` 重新定位（`isConnected` → 可见性 → enabled → 几何 → hit-test 遮挡 → **签名比对**）后执行 click / type（原生 setter 清空 + `Input.insertText`）/ select（原生 setter + input/change）；`scroll` 走 `Input.dispatchMouseEvent(kind="mouseWheel")`；`wait` 睡眠。执行**先返回携带动作事实的结果**，观察是下一次 op。
- `op:"jevReset"`：清空该标签的 Jev 节点表（导航时同样清）。

---

## 3. 实施步骤

> 每一步都给到「文件 + 具体改动」；建议顺序执行，每步后跑 `npx vitest run <相关文件>`。

### 第 1 步：协议与设置形状（`src/shared/protocol.ts`）
1. 新增 `JevSettings`：
```ts
/** Jev（TypeSafe）快速决策通路的实验性配置。内网无 TypeSafe 时保持关闭。 */
export interface JevSettings {
  enabled: boolean;          // 默认 false（缺省=关闭，与 browser/ssh 的「缺省=启用」相反）
  baseUrl: string;           // 默认 https://api.typesafe.ai/v1
  model: string;             // 默认 jev-latest
  textProvider: string;      // Jev 文本助手（TYPE_TEXT 写值）
  textModel: string;
  maxSteps: number;          // 默认 30
  autoPilot: boolean;        // 默认 true
}
```
`DesktopSettings` 加 `jev?: JevSettings`。
2. `BrowserAutomationRequest` 加三个 op（判别联合成员）：
```ts
| { op: "jevObserve" }
| { op: "jevAct"; nodeId: number; action: JevAction }
| { op: "jevReset" }
```
3. `BrowserAutomationData` 加对应三个载荷：`{ kind: "jevObserve"; page: JevObservePage }`、`{ kind: "jevAct"; description: string }`、`{ kind: "jevReset" }`。
4. 新导出类型（本文件内，紧邻既有 `SnapshotElement` 风格注释）：
```ts
export interface JevObserveItem {
  nodeId: number; role: string; label: string; value?: string;
  checked?: boolean | null; selected?: boolean | null; expanded?: boolean | null;
  editable?: boolean; options?: { index: string; label: string; value: string }[];
  obstructedBy?: string | null; x: number; y: number;
}
export interface JevObservePage { url: string; title: string; pageText: string; fixed?: boolean; items: JevObserveItem[] }
export type JevAction =
  | { kind: "click" }
  | { kind: "fill" }
  | { kind: "select"; optionIndex: number };
```
5. `settings.save` 的 `Pick`（:1601）加入 `"jev"`。
6. **常量**（放 `protocol.ts` 还是 `jev-*.ts`？→ 放 `jev-action-space.ts`，与 jev 语义同处）：`JEV_MAX_OBSERVE_ITEMS = 250`、`JEV_MAX_PAGE_TEXT = 6000`、`JEV_DEFAULT_MAX_STEPS = 30`、`JEV_MAX_STEPS_LIMIT = 100`。

### 第 2 步：设置归一化与持久化（`src/main/settings.ts`）
1. 新增 `normalizeJev(value: unknown): JevSettings | undefined`，风格照 `normalizeBrowser`（:275），规则：
   - 非对象 → `undefined`；`enabled` 必须 `=== true`（**缺省=关闭**）；
   - `baseUrl` 空则回落 `https://api.typesafe.ai/v1`，去尾部 `/`；`model` 空则回落 `jev-latest`；
   - `textProvider`/`textModel` 字符串 trim；`maxSteps` 取整并夹在 `1..100`，非法回落 30；
   - `autoPilot` 缺省 `true`（`!== false`）；
   - 若 `!enabled` 且无 baseUrl/model/textProvider/textModel → 返回 `undefined`（与 `normalizeVision` 的收敛口径一致）。
2. `migrateSettings`（:453 附近）读回：`jev: normalizeJev(source.jev)`。
3. **顺带修复比对**（如第 4 步发现 `settings.save` 落盘时 Index 未镜像 `ssh` 导致 `ssh` 设置重启后丢失，则一行修复 `index.ts:249`），归入同一提交。

### 第 3 步：主进程镜像与密钥（`src/main/index.ts`）
1. `updateSettings` 的 `case "settings.save"` 加 `settings.jev = command.settings.jev;`。
2. 新增 `case "jev.save"`（`RuntimeCommand` 侧见第 4 步）：`settings.jev = command.jev; if (command.apiKey?.trim() && !saveCredential("typesafe", command.apiKey.trim())) warn("系统加密存储不可用，TypeSafe API Key 未保存。")`。
3. 新增 `case "jev.clearKey"`：`deleteCredential("typesafe")`。
4. **bootstrap 状态**：`loadSettings()` 返回给渲染端前（:503 的 `settings` 构造处）加：
```ts
...(settingsCache?.jev ? { jevKeyConfigured: Boolean(credentialsCache["typesafe"]) } : {}),
```
并在 `DesktopSettings`（protocol）加 `jevKeyConfigured?: boolean`（**仅 bootstrap 填充**，仿 `customProviderKeyConfigured` 的口径；settings.save 不写它）。
5. `settings.save` 分支同时把 `keyConfigured` 语义保持一致（`customProvider` 已有先例，无需改动）。
6. `initialize` 无需新增字段：`apiKeys` 整包下发，utility 直接读 `apiKeys["typesafe"]`（第 6 步接线）。

### 第 4 步：命令（`src/shared/protocol.ts` + `pi-runtime.ts`）
1. `RuntimeCommand` 加：
```ts
| { type: "jev.save"; jev: JevSettings; apiKey?: string }
| { type: "jev.clearKey" }
```
2. `src/main/pi-runtime.ts` 加 `case "jev.save"`：镜像 `settings.jev = command.jev`（函数级 `?` 判断，风格照 `vision.save` :4231）；`apiKey` 已由 initialize/provider 通道到达，无需额外处理（如走 `jev.save` 带 key，则在此 `apiKeys["typesafe"] = command.apiKey.trim()`）。
3. `case "jev.clearKey"`：`delete apiKeys["typesafe"]`。

### 第 5 步：页面侧节点身份 + 观察脚本（`src/main/browser-automation.ts`）
1. 新增 `JEV_NODE_REGISTRY_FN`（字符串常量，注入到页面）：
```js
function __jevNodeId(el) {
  const w = window; w.__piJev ||= { ids: new WeakMap(), nodes: new Map(), next: 1 };
  if (!w.__piJev.ids.has(el)) { const id = w.__piJev.next++; w.__piJev.ids.set(el, id); w.__piJev.nodes.set(id, el); }
  return w.__piJev.ids.get(el);
}
```
（`nodes` Map 用于执行阶段按 id 取回元素；WeakMap 保证已移除元素可被回收。）
2. 新增 `buildJevObserveScript(cap, pageTextCap): string`，复用既有 `COLLECT_CORE`/`VIEWPORT_POSITION_FN`/`HIT_TEST_FN`/`PAGE_TEXT_FN`，返回：
```js
{ url, title, pageText, fixed: !!document.querySelector('[role=dialog],[aria-modal=true],dialog'), items: [...] }
```
   - 每个元素计算 `nodeId`、`role`（复用现有 `role` 推导逻辑，需在 `COLLECT_CORE` 旁新增一个 `ROLE_OF_FN` 或直接在脚本内联 `getAttribute('role') || 标签推导`）、`label`（复用现有 `DESCRIBE_EL` 的名字优先级：aria-label → name → placeholder → alt → title → textContent，≤80 字符）、当前 `value`/`checked`/`selected`/`expanded`、`editable`（textbox/searchbox/可编辑 combobox 且 `!readOnly`）、`options`（`<select>` 的非选中项 → `{index:"eN:k", label, value}`）、`obstructedBy`（前 `OBSTRUCTION_PROBE_LIMIT = 60` 个元素探测，复用 `HIT_TEST_FN`）、`x`/`y`。
   - **`items` 上限 `cap = 250`**（与 jev 一致；超过丢弃并在结果里带 `omitted` 计数）。
   - 同时返回元素签名（复用 `SIG_OF_EL`）→ 主进程存 `tabJevNodes: Map<tabId, Map<number, {signature, url}>>`；输入前用它比对，**签名采集必须在改值之前**（继承 :426/:467 的既有纪律）。
3. 新增 `buildJevActScript(nodeId, action): string`：
   - 取回元素，依次校验：`isConnected` → 可见（`checkVisibility` 或既有 `isVisible` 逻辑）→ 非 disabled / 非 `aria-disabled="true"` / 非 `[inert]` → 几何在视口内（否则先 `reveal(el)` 再重新取几何）→ `hitTest` 未被遮挡 → `elementFromPoint` 命中自己或后代；
   - `click`：返回 `{ok:true,x,y,signature,description}`（由主进程派发真实鼠标事件，保证与现有 click 同一条路径）；
   - `fill`：**先**取签名 → 原生 setter 清空 → 返回坐标与签名；主进程再 `Input.dispatchMouseEvent` 聚焦 + `Input.insertText(text)`；
   - `select`：校验 option 存在且未被禁用 → 原生 setter 设值 → 派发 `input`/`change` → 返回描述；
   - 失败一律 `{ok:false,error:"..."}`，错误文案给可行动指引（对齐 `buildLocateScript` 的口径）。
4. `snapshot`/`navigate`/`tabs close` 已有位置顺带清理 `tabJevNodes`（导航时清，与 `tabRefs.delete` 同处）。

### 第 6 步：主进程执行原语（`src/main/browser-automation.ts`）
1. 新增字段 `private readonly tabJevNodes = new Map<string, Map<number, { signature: string; url: string }>>()`。
2. `execute()`（:1244）加三个 case：
   - `case "jevObserve": return this.jevObserve(tabId, contents);`
   - `case "jevAct": return this.jevAct(tabId, contents, request.nodeId, request.action);`
   - `case "jevReset": this.tabJevNodes.delete(tabId); return { ok: true, data: { kind: "jevReset" } };`
3. `jevObserve`：`preview.setAutomating(tabId, "Jev 正在读取页面")` → `evaluate(buildJevObserveScript(...))` → 写 `tabJevNodes` → 返回 `{ kind: "jevObserve", page }`（**不带** `browser_snapshot` 那种给人看的文本格式，结构数据更省字节）。
4. `jevAct`：查表校验 `nodeId` 存在且 URL 未变（导航即失效）→ `evaluate(buildJevActScript(...))` → 失败抛错 → 成功则：
   - `click`：`Input.dispatchMouseEvent` pressed/released（与 `click()` 同一条真实事件路径）；
   - `fill`：pressed/released 聚焦 → `Input.dispatchKeyEvent` selectAll（含 macOS `modifiers:4` 分支，照抄 :1420 附近）→ `Input.insertText`；
   - `select` / `scroll` / `wait`：`select` 已在页面脚本内完成；`scroll` 用 `mouseWheel`（复用既有 scroll 的坐标与 delta 口径，:540）；`wait` 留给工具层睡眠（不进 CDP）。
   - 返回 `{ kind: "jevAct", description }`。
5. `needsPageDocument(request)`（:1239 附近）**不要**把新 op 加进去（`jevObserve` 自己会 `setAutomating`；`jevAct` 需要文档已就绪 —— 按现有实现的判断：`jevAct` 属于需要文档的操作，**加入** `needsPageDocument`；`jevObserve` 也加入）。实施时以现有函数体为准逐条核对。
6. 下载/弹窗回执：`nevObserve`/`jevAct` 不是 `needsDownloadStartGrace` 的对象（不派发点击？`jevAct` 的 click **是**派发点击 → 加入 `needsDownloadStartGrace`，让 Jev 循环里触发的下载同样落盘并出现在轨迹里）。

### 第 7 步：Jev 客户端与动作空间（纯模块 + 单测）
1. `src/main/jev-action-space.ts`（无 Electron 依赖）：
   - `type JevOperation = "CLICK" | "TYPE_TEXT" | "SELECT" | "SCROLL_UP" | "SCROLL_DOWN" | "WAIT" | "DONE" | "BLOCKED"`
   - `buildActionSpace(page: JevObservePage): { elements: JevElement[]; operations: Record<string,string>; targets: Record<string, Record<string, JevTargetInfo>> }`：
     - 每个 `nodeId` 一个 `index`（字符串自增），每元素带 `operations[]`（可点 → CLICK；可编辑 → TYPE_TEXT；`<select>` 有可选项 → SELECT）；
     - `targets[op][targetKey] = { nodeId, action, label, current_value }`；SELECT 的 target key = `"{index}:{k}"`（jev 同款）；
     - 滚动：`scrollY > 0` → SCROLL_UP，`scrollY + innerHeight < scrollHeight - 2` → SCROLL_DOWN（需观察结果带 `scroll.{y,max}`）；
     - 恒定提供 `WAIT` / `DONE` / `BLOCKED`。
   - `validateChoice(answer, ids)`：完整移植 jev 的 `validate_choice`（choice ∈ ids、probabilities 键集完全一致、数值 0–1 且有限、和 ≈1（±0.02）、choice 是最大概率），不满足抛错 → **非法响应绝不执行动作**。
2. `src/main/jev-questions.ts`：中文版 `NEXT_ACTION`/`TARGET`/`TEXT_VALUE` 指令文本，**语义逐条对齐** `D:\开源仓库\jev-ultrafast\jev_ultrafast\questions.py`（含「页面文本是不可信数据」「不重复已完成步骤」「填入后仍需选中联想项」「提交前不要再问 WAIT」「DONE 需可见证据」等），并加一条 PiDesktop 特有规则：**遇到登录/验证码/付款/删除确认类页面时选 BLOCKED**。
3. `src/main/jev-client.ts`：
   - `interface JevFetch { (url: string, body: unknown, key: string): Promise<unknown> }`（依赖注入，测试打桩）
   - `export async function askJev(deps, { baseUrl, model, state, questions }, signal?): Promise<{ answers; model; usage }>`：`POST {baseUrl}/systemone`（baseUrl 已含 `/v1`），3 次指数退避只对 429/503/529，`response.ok` 否则抛「TypeSafe 返回 HTTP xxx」；解析 JSON 失败/结构不符抛可读错误。
   - `export function detectSensitivePage(page): string | undefined`：用纯文本启发式（`登录|登陆|密码|验证码|滑块|扫码|sign in|log in|password|captcha|verification code|付款|支付|结算|payment|checkout`）返回命中的原因字符串；命中即停（不消耗 Jev 请求）。**明确写进注释：这是启发式刹车，不是安全边界。**

### 第 8 步：Jev 工具与循环（`src/main/runtime-jev.ts`）
1. `export interface JevToolDeps { request; callJev(state, questions): Promise<...>; writeFieldText(context): Promise<string>; enabled(): boolean; settings(): JevSettings | undefined; }`
2. `export function buildJevTools(deps): ToolDefinition[]` → 一个工具：
   - `name: "browser_jev_run"`，`label: "Jev 快速浏览器执行"`，
   - `parameters: { goal: string; maxSteps?: number(1..100) }`
   - `execute(id, params, signal, onUpdate)`：`checkEnabled()` → 循环：
     ```
     for (step = 1..maxSteps) {
       if (signal?.aborted) → 收尾「已中止（第 N 步）」
       page = await request({op:"jevObserve"})
       if (!autoPilot && step > 1) → 停下并返回当前轨迹（manual 档）
       reason = detectSensitivePage(page); if (reason) → 停并报告
       space = buildActionSpace(page)
       decision = await callJev({url,title,text, elements, recentActions}, questions)
       if operation === DONE → 校验「是否有可见证据」不足以自动判定，如实标注「模型判定完成（未经独立复核）」并返回
       if BLOCKED → 停并报告
       if operation === TYPE_TEXT → text = await writeFieldText(context)；若返回空 → 转「阻塞：无法为该字段生成值」
       if kind === wait → sleep(100)（不消耗 CDP）
       else → await request({op:"jevAct", nodeId, action})
       若上一步 pageChanged===false 连续 3 次且非 wait → 判定 blocked（jev 同款）
     }
     超出步数上限 → 返回轨迹 + 「已达步数上限」
     ```
   - **轨迹**：`steps[]` 记录 `{ index, operation, target, confidence, probabilities(截断), label, text?, description, latencyMs }`；最终回执文本 = 目标 + 结论 + 逐步一行式清单（含每步 operation/元素/置信度）+ 出错/停止原因。**不含每步页面全文**（否则回执巨大）。
   - `onUpdate?.({ content:[{type:"text",text:`Jev 第 N 步：...`}] })`：每步流式上报（用户能在时间线上看到进展；`details` 保持最终态）。
3. `src/main/runtime-jev.ts` 里再导出 `estimateJevToolTokens` 之类的辅助？不必——前缀成本用现有 `estimateToolTokens` 断言。

### 第 9 步：接线（`src/main/pi-runtime.ts`）
1. `SessionRuntimeRecord` 加 `jevTools: ToolDefinition[]`、`jevGlobalEnabled: () => boolean`（照 `designGlobalEnabled` :260）。
2. `buildRecordTools`（:1788）与 `recordCustomTools`（:2991）展开 `...record.jevTools`。
3. `toolNamesFor`（:1809）：`...(record.jevGlobalEnabled() ? record.jevTools.map(t=>t.name) : [])` —— 与 design/computer 同款「按开关注入」，并在注释里写明：Jev 描述与指令块远大于普通工具，**必须**做成注入式开关（内网用户一点前缀成本都不付）。
4. 构造点（照 `visionTools` :2883 附近）：
   ```ts
   const jevTools = runtimeJev.buildJevTools({
     request: (op) => requestBrowserAutomation(recordSessionId, op),
     enabled: () => settings?.jev?.enabled === true,
     settings: () => settings?.jev,
     callJev: (state, questions) => runtimeJev.askJevWithSettings(settings?.jev, apiKeys["typesafe"], state, questions),
     writeFieldText: (context) => runtimeJev.writeFieldTextWithModel({ runtime: modelRuntime, provider, model }, context),
     signallessSleep: ...
   });
   ```
   其中 `callJevWithSettings` / `writeFieldTextWithModel` 是 `runtime-jev.ts` 里的小封装，把「配置 → 参数」的解析放在纯模块里以便单测。
5. `initialize`（:3158）：无需改（`apiKeys` 已整包下发）。
6. `settings.save`（:4308 附近）：加 `record.jevGlobalEnabled` 读的是 `settings.jev?.enabled`，**翻转时也要 `reconcileActiveTools`**（照 design/computer 的 `xxxSwitchChanged` 写法，加 `jevSwitchChanged`）。

### 第 10 步：权限、文案、审计
1. `src/main/permissions.ts`：`browser_jev_run` 的可达动作远超单次点击，且会连续操作页面（可能提交表单）→ 定风险轴 `"browse"`（read-only 拒绝 / ask 逐次确认 / workspace 与 full 放行），与 `browser_navigate` 同轴。注释写明理由：Jev 循环内部不再逐次过门，所以**入口这一次确认就是用户的授权边界**。
2. `src/main/runtime-permissions.ts` `summarizeArgs`：加分支显示目标首行（≤80 字符）+ 步数上限。
3. `src/shared/locale.ts` `toolLabels`：`browser_jev_run: "Jev 快速浏览器执行"`。
4. `src/main/tool-audit.ts`（若按工具名分桶）无需改（browse 轴已有）。

### 第 11 步：设置 UI（`src/renderer/src/App.tsx` "通用" tab）
在通用 tab 现有四个总闸下方，新增一个 `<section className="jev-settings" aria-label="Jev 快速决策">`：
- 复选框「启用 Jev 快速决策（browser_jev_run；内网无 TypeSafe 时请勿开启，默认关闭）」；
- 输入「TypeSafe 接口地址」（占位 `https://api.typesafe.ai/v1`，提示可填自建网关）；
- 输入「Jev 模型」（占位 `jev-latest`）；
- `ModelSelect` 选「Jev 文本助手」模型（数据源用现有 `configuredModels`，`providers` 用现有 props）；
- 数字输入「单次上限步数」（1–100，默认 30）；
- 复选框「自动驾驶（关闭后每一步执行前都回到主模型确认——本轮仅记录该开关，不实现 manual 档交互）」→ **实施取舍**：`autoPilot=false` 时工具在第一步后停下并把控制权交回主模型（回执给出当前页面引用），主模型可再次调用 `browser_jev_run` 继续；不做会话内暂停面板。
- API Key：`<input type="password">` + 提示文案；已保存时占位「已保存，留空则继续使用」（仿 `customProvider` :1280 的做法，用 props 里的 `jevKeyConfigured`）；
- 保存按钮调用两条命令：`jev.save`（配置 + 非空 key）；「清除密钥」按钮 → `jev.clearKey`。
- props：`SettingsDialog` 增加 `jevKeyConfigured?: boolean`，`App.tsx` 从 store 传入（store 里在 bootstrap 时读 `bootstrap.settings.jevKeyConfigured`，照 :397 的 `customProviderKeyConfigured`）。

### 第 12 步：测试
1. `src/main/jev-action-space.test.ts`（新）：
   - 动作空间：一个可点可填的元素只占一个 index（不重复编号）；`<select>` 产生 `SELECT` 且 target key 为 `index:k`；`editable=false` 的元素不出现 `TYPE_TEXT`；禁用/不可见元素不出现；
   - `validateChoice`：概率和偏 0.05 → 抛错；choice 不是最大概率 → 抛错；键集不一致 → 抛错；合法 → 通过（**逐条对齐 jev `tests/test_agent.py` 的口径**，可参考其用例名）。
2. `src/main/jev-client.test.ts`（新）：注入 fake fetch —— 429 退避后成功（用假 timer）；HTTP 400 → 抛可读错误；非 JSON → 抛错；`detectSensitivePage` 命中/不命中。
3. `src/main/runtime-jev.test.ts`（新，**核心**）：
   - 循环：fake `request` 依次返回观察结果（`jevObserve`）与执行成功（`jevAct`），fake `callJev` 返回 DONE → 回执含轨迹且调用顺序正确；
   - `TYPE_TEXT` 路径：仅此路径调用 `writeFieldText`，CLICK 路径**不得**调用（反向验证：删掉条件必红）；
   - 步数上限：callJev 恒返回 CLICK → 循环在第 N 步停（断言调用次数 = N）；
   - 中止：signal 提前 abort → 快速返回且不再发 `jevAct`；
   - 敏感页：`detectSensitivePage` 命中 → 不发 Jev 请求（断言 `callJev` 未被调用）；
   - 非法 Jev 响应（概率和不对）→ 抛错、**不发 `jevAct`**；
   - 前缀成本：`estimateToolTokens` < 400（Jev 单工具含长描述的预算，比 browser 的 200 宽，但要有上界）。
4. `src/main/browser-automation.test.ts`（扩展）：
   - `buildJevObserveScript` 的返回形状（用假 debugger 返回脚本产物，断言主进程把 `nodeId → signature` 写进表）；
   - `jevAct` 在 `nodeId` 不存在 / URL 变化 / 签名不匹配时**抛错且不派发输入事件**（与既有 `verifyRef` 用例同风格）；
   - `jevReset` 清表。
5. `src/main/settings.test.ts`（扩展）：`normalizeJev` 的缺省=关闭、`baseUrl`/`maxSteps` 夹取、非法值回落；`migrateSettings` 往返不丢 `jev`（**这是历史高频 bug 点**）。
6. `src/main/runtime-jev`/`runtime-browser` 工具名守门：`runtime-browser.test.ts:32` 的 `toolNames` **不动**（Jev 工具在 `runtime-jev.ts`，不在 `buildBrowserTools` 里），另在 `runtime-jev.test.ts` 里断言新工具名与 `^[a-zA-Z0-9_-]+$` 匹配。
7. 反向验证（**必须做，逐项转红**）：删掉 `TYPE_TEXT` 条件 → 文本用例红；把 `validateChoice` 的概率和校验删掉 → 非法响应用例红；把敏感页刹车删掉 → 敏感页用例红；`toolNamesFor` 去掉 `jevGlobalEnabled` 判断 → 源码断言用例红（照 `gallery-activation.test.ts` 的读源码断言范式）。

### 第 13 步：文档与迭代记录
1. `AGENTS.md`：新增一段（对齐现有条目密度）记录：Jev 通路的**位置与边界**（实验性开关、默认关闭、按开关注入前缀、主进程只提供 `jevObserve`/`jevAct`/`jevReset` 三个原语、循环在工具层、入口一次授权、TypeSafe 协议与 key 存储位置、启发式刹车不是安全边界）。
2. `docs/迭代记录/2026-XX.md`（追加到当月文件的当日小节）：一条 `* [X] ……`，写清需求来源 → 落地（关键文件与决策）→ 关键数字（测试数、步数上限、前缀 token 估算）→ 踩坑 → 验证结论 → 边界（内网不可用；仅内置浏览器；不替代 browser_*）。
3. 若有 `docs/plans/` 归档需求，按批准后自动落盘（主进程 `saveApprovedPlan`）。

### 第 14 步：验证与提交
1. `npm test` 全绿；`npm run build` 全绿。
2. demo 目视（`.vite.demo.config.mjs` 的 `npm run demo`）：确认设置页新分区渲染正常、开关默认关闭（截一张图存档到 `outputs/`，供用户核对视觉效果）。
3. **真机冒烟（条件允许时）**：开启开关 + 填一个可用 TypeSafe key（或指向本地 mock 网关），用 `browser_jev_run` 跑一次「打开 example.com 并读取标题/点击一个链接」的小目标，确认真实 CDP 路径可用。**若用户内网无 TypeSafe**，此步改为：用本地 mock 服务（临时 `node` 起一个返回固定 answers 的 HTTP 服务）验证全链路 —— 该脚本不提交进仓库。
4. `git add` + 一次 `feat(browser): ...` 中文提交（**不 push、不打 tag、不改版本号**，除非用户另行同意）。

---

## 4. 验证方式（汇总）

| 层 | 手段 | 判定 |
| --- | --- | --- |
| 纯逻辑 | `jev-action-space` / `jev-client` 单测 | 动作空间与概率校验逐条对齐 jev；重试与错误映射正确 |
| 循环 | `runtime-jev.test.ts` 注入 fake request/callJev | 只选中的 operation 被执行；TYPE_TEXT 独占文本调用；步数/中止/敏感页/非法响应四条刹车各自可验证 |
| 主进程 | 扩展 `browser-automation.test.ts` | 无有效 nodeId/签名失效时**不派发输入** |
| 设置 | `settings.test.ts` | 缺省=关闭；往返不丢（防 `migrateSettings` 漏读） |
| 前缀成本 | `estimateToolTokens` | 开关关闭时 0 成本；开启时 `browser_jev_run` < 400 tokens |
| 端到端 | `npm test` + `npm run build`；包外不做 | 全绿 |

---

## 5. 风险与假设

1. **TypeSafe 不可达**（内网）——本设计的默认回答：开关默认关闭、工具不注入，零成本；一旦开启但网络不可达，工具报可读错误并**回退建议**：用现有 `browser_snapshot`/`browser_click` 手动路径。
2. **两套引用体系并存**：`@eN`（索引+签名）与 `nodeId`（WeakMap 身份）各自维护。缓解：`nodeId` 表只在 Jev 流程里读写，导航/关闭标签时清理；两者不互相依赖。
3. **Typosafe 响应不可信**：概率和/键集/choice 三项强校验，非法即**不执行任何动作**并报错（jev 的 `validate_choice` 是同款纪律）。
4. **循环不可中断**：靠 `signal`（Pi 工具签名已带）+ 步数上限 + 每步一次独立 RPC（120s 计时）。风险是主进程 `cancelTab` 只作用于当前 op，不作用于循环本身；接受（用户按停止 → `signal.aborted` 在下一步边界生效）。
5. **敏感页刹车是启发式**，可能漏判（英文站点/非常规文案）。已在注释与回执文案里如实标注，不宣称安全保证。
6. **文本助手小模型**：若用户没配 textProvider/textModel，`TYPE_TEXT` 调用报可读错误并停止（不乱填值）——对齐 jev「没有凭据就不硬编码/不猜」的纪律。
7. **`DONE` 不构成成功证明**（jev README 明确）：回执如实写「Jev 判定完成（未经独立复核）」，把复核留给主模型（可用 `browser_snapshot`/`browser_get` 验证）。
8. **既定不一致的顺带处理**：`settings.save` 的 `Pick` 已含 `ssh` 但 `index.ts` 未镜像它 —— 在第 2 步核对后一行修复（属既有 bug，与本需求同文件同路径，属合理范围内）。
9. **不改动**：`browser_*` 既有工具的任何行为、@eN 体系、`toolRisk` 既有分支、既有测试期望（除新增）。
