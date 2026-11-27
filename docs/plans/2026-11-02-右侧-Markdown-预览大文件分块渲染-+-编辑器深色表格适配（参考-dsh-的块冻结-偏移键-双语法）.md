# 右侧 Markdown 预览大文件分块渲染 + 编辑器深色表格适配（参考 dsh 的块冻结/偏移键/双语法）

## 0. 一句话

把 dsh 的「块级冻结 + 源码偏移键 + 流式/定稿双语法」移植到 PiDesktop 的 `content-pipeline.ts` / `RichContent.tsx`：右侧预览的大 Markdown 不再整篇一次性解析，而是**切块 + 视口窗口化挂载**（首屏只解析约 12k 字符），并补上编辑模式（Vditor）表格等硬编码浅色的深色适配。

> 现状核对：`git log` 最新为 `34772e8 feat(ssh): 连接保活…`（我上一轮读取时还是 `2576099`），说明有并行会话在改本仓库；开工前先 `git status` / `git log -3` 复核，避免覆盖。

---

## 1. 背景与实测

### 1.1 用户问题
1. 右侧边栏打开 Markdown 文件卡顿，大文件在低配机上尤其明显；
2. 编辑模式下**表格背景色没有适配深色模式**（Vditor 自带表格色是写死的浅色）。

### 1.2 本机实测（Electron 渲染端，SSR 口径只算解析 + React 树，不含真实布局）

| 文档 | 一次性渲染 |
| --- | --- |
| 120KB | 0.52 s |
| 300KB（≈180k 字符） | 0.96–1.67 s |
| 600KB | 3.0 s |
| 1MB | 4.4–6.0 s |

工作区真实文件：`docs/迭代记录/2026-09.md` **328KB**、`AGENTS.md` **236KB**、`docs/迭代记录.md` **162KB**——即用户日常打开的正是最贵的档位；低配机按 2–3 倍估。

### 1.3 关键探针结论（决定方案形态）
- `parseRichContent` **不会**给出可用的细粒度分段：带围栏的 301KB 文档实测只产出 **1 个 markdown segment**（匿名围栏被当作 markdown 段并 `mergeMarkdownSegments` 合并回去）。所以必须新增**段内块规划器**。
- 301KB 文档切成 124 块（p50 2.5KB）后：**首 2 块 52ms / 首 3 块 83ms**；全部块逐个渲染合计 **1,584ms**，与整篇一次性 1,672ms 基本相等——**分块本身不增加总成本**，只是把成本挪到滚动时按需支付。
- 规划器单遍扫描：302k 字符 **9.7ms**、1MB **18.4ms**；（反例：每遇到切点就 `lines.slice(0,i)` 的朴素写法 1MB 实测 **4.6s**，是 O(n²)，必须在注释里钉死）。
- 现有 `.preview-markdown .markdown-surface > *` 的 `content-visibility: auto` 只省布局/绘制，**不省解析与 React 树构建**（这正是当前卡顿的来源）。

### 1.4 从 dsh 移植什么 / 不移植什么

| dsh 的做法 | 本方案 |
| --- | --- |
| 块级冻结（只重解析尾部）+ 冻结块缓存为 React 元素 | **移植**：本项目的预览是"一次性到位"而非追加流，等价形态是"块一旦挂载永不重解析" |
| 键 = 源码绝对偏移（块跨冻结边界时 reconcile 而非重挂载） | **移植**：`RichContentSegment` 增 `start/end/startLine`，块 key = `block.start` |
| 流式臂（GFM，不装 math）/ 定稿臂（GFM + TeX） | **移植**：`MarkdownSurface` 在流式尾部跳过 remarkMath/rehype-katex，定稿再一次性上公式 |
| 代码块 `useViewportHighlighting`（进视口才 shiki 高亮） | **不移植**：PiDesktop 用 hljs + 150 行/6KB 阈值 + LRU，块窗口化已经让"不在视口的代码块"根本不渲染，收益重叠 |
| 文件按行分页读取（`maxLines` 5000/页）+ 累积前缀 | **不移植**：dsh 分页是因为文件在 Host/Remote 边界后；PiDesktop 是本地读、上限 1MB，改 IPC 的收益远小于窗口化。本方案不动 `workspace.readWorkspaceFile` 协议 |

---

## 2. 目标 / 非目标

**目标**
1. ≥40k 字符的 Markdown 预览：首屏只解析 ~12k 字符，打开成本降到 50–100ms 级（快机实测 52–83ms）。
2. 滚动到哪里解析到哪里，块挂载后常驻、永不重解析；滚动条不因挂载而跳动（估算高度 + 挂载时补偿）。
3. 大纲跳转、Ctrl+F 页内查找、Ctrl+A 全选复制三条既有能力不被窗口化破坏。
4. 编辑模式深色表格（含表头/斑马纹/边框/分隔线/kbd/引用左边线）跟随主题变量。
5. 编辑大文件时压掉我们自己的每键开销（`getValue()` 全量序列化 + 快照回写）。

**非目标（明确不做）**
- 不改 IPC / 文件读取 / `WorkspaceFilePreview`（不做 dsh 式分页读取）。
- 不改 Vditor 内部（它的整篇首次渲染无法从外部优化；大文件编辑仍会有一次初始化成本，见风险 R6）。
- 不改聊天流式分块（已由 `streaming-split.ts` 覆盖，且带实测结论，不要重写）。
- 不做"只渲染视口内 + 销毁远处"的完整虚拟化（会丢滚动位置与本地状态）；只做"未挂载 → 挂载 → 常驻"。

---

## 3. 设计

### 3.1 新模块 `src/renderer/src/lib/markdown-blocks.ts`（纯函数，无 DOM）

```ts
/** 低于此长度的预览走原路径（整篇一次渲染），避免小文档多一层包装。 */
export const PREVIEW_WINDOW_MIN_CHARS = 40_000;
/** 块的最小/最大字符数（标题切点按 min，空行切点按 max）。 */
export const BLOCK_MIN_CHARS = 2_000;
export const BLOCK_MAX_CHARS = 6_000;
/** 首屏同步挂载预算：累计字符数与块数双上限。 */
export const INITIAL_MOUNT_CHARS = 12_000;
export const INITIAL_MOUNT_MAX_BLOCKS = 4;
/** 视口上下各扩展多少（IntersectionObserver rootMargin）：约 1.2 屏。 */
export const BLOCK_OBSERVER_MARGIN = "120% 0px";

export interface MarkdownBlock {
  /** 段内绝对起始偏移（含），`text === source.slice(start, end)`。 */
  start: number;
  /** 段内绝对结束偏移（独占）。 */
  end: number;
  /** 全文档 1-based 起始行号（= 段起始行 + 段内行偏移），供大纲对齐/跳转使用。 */
  startLine: number;
  text: string;
  /** 单个结构（超长围栏/整段无空行）导致超过 maxChars：保留整块，不做二次切分。 */
  oversize: boolean;
}

export function planMarkdownBlocks(text: string, options?: { minChars?: number; maxChars?: number; baseLine?: number }): MarkdownBlock[];
export function estimateMarkdownBlockHeight(text: string): number;
```

**切分规则（按优先级，单遍扫描）**
1. 围栏内（``` / ~~~，闭合需同字符且长度 ≥ 开围栏长度）**永不产生切点**；未闭合围栏一直吃到文末。
2. 围栏外，行首匹配 `^ {0,3}#{1,6}\s`（ATX 标题）：若 `offset - blockStart >= minChars` → 切（ATX 标题总能打断段落/列表/引用，是天然的顶层块边界）。
3. 围栏外，**上一行是空行**且 `offset - blockStart >= maxChars`：先过 `isSafeBlockBoundary` 否决表（移植自 `streaming-split.ts` 的 `isSafeFreezeBoundary`）：
   - 下一行是引用式定义 `^ {0,3}\[[^\]]*\]:` → 不切（定义向后生效，前缀里的引用链接会退化成字面文本）；
   - 上一个非空行与下一行同为列表项（`- / * / + / 1. / 1)`）→ 不切（松列表会被拆成两个列表，间距不同）；
   - 同上同为引用块（`>`）→ 不切；
   - 同上同为缩进行（4 空格 / tab）→ 不切（缩进代码块允许内含空行）。
4. 末尾剩余部分作为最后一块；若某块仍 > `maxChars`（例如整块是一个 200KB 围栏）→ 标 `oversize`，不硬切。

**不变量（测试钉死）**
- `blocks.map(b => b.text).join("") === text`；
- `blocks[0].start === 0`、`blocks[i].end === blocks[i+1].start`、`blocks.at(-1).end === text.length`；
- 每个块的结束位置**不在围栏内部**；
- `startLine` 从 `baseLine` 起算且单调。

**估算高度**（仅用于从未挂载的占位块）：
```ts
const lines = text.split("\n").length;
const wrapped = Math.ceil(text.length / 42);      // 中文约 42 字/行
const visual = Math.max(lines, wrapped);
return Math.min(8_000, Math.max(120, visual * 25 + 32));
```

> 注释里写清两个实测陷阱：① 切点候选不能用 `lines.slice(0, i)` 反复扫（1MB 4.6s → 单遍 18ms）；② 块包装**不能**加 `contain` / `overflow` / `padding` / `border`（见 3.6 外边距折叠）。

### 3.2 源码偏移与键值（`lib/content-pipeline.ts`）

给 `RichContentSegment` 增加三个字段（全部由 `parseRichContent` 末尾统一盖章，不侵入各 splitter）：

```ts
export interface RichContentSegmentBase {
  /** 归一化源文本里的起始偏移（0-based）。 */
  start: number;
  /** 结束偏移（独占）。 */
  end: number;
  /** 起始行号（1-based）。 */
  startLine: number;
}
```

实现：`parseRichContent` 返回前调用 `stampSegmentOffsets(segments)` —— 按 `content.length` 累加 `start`，按 `content` 里的 `\n` 累加 `startLine`；`mergeMarkdownSegments` / `mergeTrailingEpilogue` 之后盖章即可（`mergeTrailingEpilogue` 会改写最后一段内容，偏移只作 key 用，注释注明"best-effort"）。

**键值改造**（`RichContent.tsx`）：
- `renderSegment` 的 key：`segment.start`（缺省回落 `type-index`）；
- `artifactPrefix`：`` `${artifactPrefix}-${segment.start}` ``（保证块内 `ArtifactCard` / `htmlBubble` 作用域类不撞名）。

**标题对齐**（`alignSegmentHeadings`）：新增可选第三参 `startLine`（默认 1）。用 `[startLine, startLine + 本段行数)` 过滤全局大纲后再按 depth+text 顺序匹配，把"段内行号 → 全局条目"映射出来。否则多个块各自从 0 开始匹配，遇到同名标题会锚错（现在的实现只对"整段"成立）。

### 3.3 窗口化渲染 `src/renderer/src/components/MarkdownBlocks.tsx`（新组件）

```tsx
interface MarkdownBlocksProps {
  text: string;
  headings?: MarkdownHeading[];
  /** 本段文本在整篇里的起始行（1-based，来自 segment.startLine） */
  startLine: number;
  identity: string;              // 文件路径/计划 id：内容来源变了就整体重置
  artifactPrefix: string;
  onOpenArtifact(artifact: Artifact): void;
  workspace?: string;
  markdownPath?: string;
  /** 大纲跳转：父级拿到 reveal(line) 后按行号强制挂载目标块 */
  onRegisterReveal?(reveal: (line: number) => void): void;
}
```

- **规划**：`useMemo(() => planMarkdownBlocks(text, { baseLine: startLine }), [text, startLine])`。
- **挂载状态**：`mounted: Set<number>`（元素为 `block.start`），初值 = 前若干块直到累计字符 ≥ `INITIAL_MOUNT_CHARS` 或块数到 `INITIAL_MOUNT_MAX_BLOCKS`。
- **观察器**：**复用** `lib/timeline-window.ts` 的 `createTimelineObserver({ root: scrollport, margin: BLOCK_OBSERVER_MARGIN, onChange })`；`onChange(key, visible)` 只处理 `visible === true`（挂载后永不移除）。root 取 `.preview-scroll`（用 `element.closest(".preview-scroll")`，组件不需要额外 prop）。
- **注册重放（必须）**：块容器的 ref 回调在 `useLayoutEffect` 之前执行，观察器尚未创建时注册会静默丢失；保留 `elementsRef: Map<number, HTMLElement>`，在 effect 里创建观察器后**立刻重放全部注册**（AGENTS.md 已记录同一坑：聊天窗口化曾因此整段历史变空白）。
- **占位块**：`<div className="markdown-block is-placeholder" data-md-block-placeholder={block.start} style={{ height: estimateMarkdownBlockHeight(block.text) }} aria-hidden />`。
- **挂载补偿**：挂载前把占位高度记到 `estimatesRef`；`useLayoutEffect` 里比较真实 `offsetHeight`，若该块顶部在视口上方（`el.offsetTop < scrollport.scrollTop`）则 `scrollport.scrollTop += real - estimated`（不补偿会顶飞当前阅读位置）。
- **展开全部**：`expanded` 状态 + `window` keydown 监听 Ctrl/Cmd+F 与 Ctrl/Cmd+A → 挂载全部块（**不 preventDefault**，让浏览器自己的查找/全选照常工作）。文档里写明代价：等于回到今天的整篇渲染，但它由用户主动触发。
- **reveal(line)**：二分 `blocks` 找到 `startLine <= line < 下一块.startLine` 的块 → 加入 `mounted` → 两次 `requestAnimationFrame` 后对该块内 `[id]` 标题 `scrollIntoView({ block: "start" })`（第一次用于等真实高度落位，第二次修正估算偏差）。

**渲染**：挂载块 → `<div className="markdown-block" data-md-block={block.start}><MarkdownSurface content={block.text} headings={headings} startLine={block.startLine} ... /></div>`；未挂载 → 占位。`MarkdownSurface` 新增 `startLine?: number`，内部 `alignSegmentHeadings(headings, content, startLine)`。

### 3.4 预览接线（`RichContent.MarkdownPreviewContent`）

```tsx
segments.map((segment) => segment.type === "markdown" && segment.content.length >= PREVIEW_WINDOW_MIN_CHARS
  ? <MarkdownBlocks key={`b-${segment.start}`} text={segment.content} startLine={segment.startLine} ... />
  : renderSegment(segment, ...))
```
- 小于阈值的文档 / 非 markdown 段（mermaid、artifact、html）**完全走原路径**（零风险）。
- `MarkdownPreviewBlock`（`ArtifactPreview.tsx`）持有 `revealRef`：`onRegisterReveal={(fn) => { revealRef.current = fn; }}`，并把 `onJump` 传给 `MarkdownOutline`。

### 3.5 大纲跳转（`MarkdownOutline.tsx`）

新增可选 `onJump?: (heading: MarkdownHeading) => boolean`：点击时先调它；返回 `true` 表示已由块组件接管（跳过原有 `scrollIntoView`），`false`/缺省走原逻辑。这样小文档行为不变，大文档也不会出现"点标题没反应"。

### 3.6 双语法（流式不装 math）

`MarkdownSurface` 新增 `streaming?: boolean`（默认 false）：为 true 时**强制 `math = false`**（只用 `remarkGfm`），即 dsh 的"流式臂"。`renderSegment` 把 `liveTail` 传进去。定稿（`streaming=false`）时再按 `hasMathSyntax` 装 `remarkMath + rehypeKatex`。

**行为变化（需在记录里写明）**：回复流式期间 `$E=mc^2$` 先显示原文，回合结束后渲染公式。收益：不闪 KaTeX 错误、每帧少一条重插件链。

### 3.7 编辑器深色表格（`styles.css`，接在 Vditor 变量块之后）

```css
/* Vditor 正文表格/分隔线/kbd 写死浅色（#fafbfc / #fff / #dfe2e5 / #c6cbd1），
   深色模式下表格会是一块浅色板 + 浅字。统一走项目 token，与 .rich-content 的表格对齐。 */
.markdown-editor-host .vditor-reset table tr { background-color: transparent; border-top: 1px solid var(--border); }
.markdown-editor-host .vditor-reset table tbody tr:nth-child(2n) { background-color: color-mix(in srgb, var(--surface-raised) 55%, transparent); }
.markdown-editor-host .vditor-reset table th { background-color: var(--surface-raised); }
.markdown-editor-host .vditor-reset table td,
.markdown-editor-host .vditor-reset table th { border: 1px solid var(--border); }
.markdown-editor-host .vditor-reset hr { background-color: var(--border); }
.markdown-editor-host .vditor-reset kbd { color: var(--text); background-color: var(--surface-raised); border-color: var(--border); box-shadow: inset 0 -1px 0 var(--border); }
.markdown-editor-host .vditor-reset blockquote { border-left-color: var(--border-strong); color: var(--text-muted); }
```

理由：暗色 token `--surface #172033 / --surface-raised #1e293b / --border #334155`，与预览表格（`.rich-content th { background: var(--surface-raised) }`、单元格 `1px solid var(--border)`）一致，编辑器与预览不再两种观感。

### 3.8 编辑器大文件开销（`MarkdownEditor.tsx` + 新 `lib/markdown-editor-policy.ts`）

```ts
export const EDITOR_LARGE_DOC_CHARS = 120_000;
/** MutationObserver 兜底同步的节流：大文档 getValue() 是整篇 DOM→Markdown 序列化。 */
export function editorObserverThrottleMs(contentLength: number): number;
/** 乐观快照回写 App 的延迟：0 = 立即（保持现状）。 */
export function editorContentSnapshotDelayMs(contentLength: number): number;
```
- 小文档：120ms / 0ms（行为不变）；
- ≥120k 字符：500ms / 400ms；
- 快照防抖必须在 `persist()`、卸载、`remoteReload` 三处 flush，避免切 tab 丢最后一次输入。

---

## 4. 文件清单

| 文件 | 改动 |
| --- | --- |
| `src/renderer/src/lib/markdown-blocks.ts` | **新建**：规划器 + 高度估算 + 常量（第 3.1 节） |
| `src/renderer/src/lib/markdown-blocks.test.ts` | **新建**：约 14 例（见 5.1） |
| `src/renderer/src/lib/content-pipeline.ts` | `RichContentSegment` 增 `start/end/startLine`；`stampSegmentOffsets`；`alignSegmentHeadings` 增 `startLine` |
| `src/renderer/src/lib/content-pipeline.test.ts` | 偏移/行号/对齐新例（含同名标题跨块） |
| `src/renderer/src/components/MarkdownBlocks.tsx` | **新建**：窗口化渲染（第 3.3 节） |
| `src/renderer/src/components/MarkdownBlocks.test.tsx` | **新建**：SSR 契约（首屏只含前 N 块、其余是占位；小文档不走窗口化） |
| `src/renderer/src/components/RichContent.tsx` | 段 key 改偏移；大段路由到 `MarkdownBlocks`；`MarkdownSurface` 增 `startLine` / `streaming` |
| `src/renderer/src/components/MarkdownOutline.tsx` | `onJump` |
| `src/renderer/src/components/ArtifactPreview.tsx` | reveal ref + outline `onJump` 接线 |
| `src/renderer/src/components/MarkdownEditor.tsx` | 节流/快照策略接线；`setSaveError` 只在有值时清 |
| `src/renderer/src/lib/markdown-editor-policy.ts` | **新建**：两个纯函数（第 3.8 节） |
| `src/renderer/src/styles.css` | 块/占位样式 + 第 3.7 节 Vditor 深色块 |
| `src/main/markdown-window-wiring.test.ts` | **新建**：渲染端接线源码断言（仓库既有先例 `app-subscription.test.ts`） |
| `src/main/markdown-editor-dark.test.ts` | **新建**：styles.css 切片断言（先例 `team-board-type-scale.test.ts`） |
| `AGENTS.md` | 追加一条：预览分块窗口化的不变量（观察器重放、key=偏移、块包装不得 containment） |
| `docs/迭代记录/2026-11.md` | 追加当日条目（按仓库模板：来源→落地→数字→踩坑→验证→边界） |

---

## 5. 测试与验收

### 5.1 `markdown-blocks.test.ts`（纯函数）
1. 301KB 生成文档：`join === text`、偏移首尾相接、块数 > 50；
2. 围栏安全：120 行代码围栏内即使有 `## 标题` 也不切；`~~~` 与 4 反引号混排；未闭合围栏吃到文末；
3. 标题切点：`##` 行首切，`#` 在围栏内不切，缩进 `  ##` 不当作顶层标题；
4. 否决：切点下一行是 `[id]: url` → 不切；
5. 否决：`- a` / 空行 / `- b` → 不切；
6. 否决：`> a` / 空行 / `> b` → 不切；
7. 否决：4 空格缩进行相邻 → 不切；
8. 单个 100KB 围栏 → 1 块且 `oversize === true`；
9. `baseLine` 传 100 → 首块 `startLine === 100`；
10. CRLF 文本（先经 `normalizeRichContent`）不产生错位；
11. 空文本 → 0 块；纯空白 → 1 块；
12. `estimateMarkdownBlockHeight` 单调、夹在 [120, 8000]；
13. 同一输入两次调用结果完全相等（确定性，键稳定）；
14. 200KB 文本规划耗时 < 50ms（性能护栏，避免退回 O(n²)）。

### 5.2 组件/接线
- `MarkdownBlocks.test.tsx`（`renderToStaticMarkup`）：30k 字符 → 全部渲染（无占位）；200k 字符 → 只含前 N 块文本，其余 `data-md-block-placeholder` 计数 = 总块数 - N；首块标题带 `id`。
- `markdown-window-wiring.test.ts`：`MarkdownPreviewContent` 里存在 `PREVIEW_WINDOW_MIN_CHARS` 分支与 `MarkdownBlocks`；`ArtifactPreview` 传 `onRegisterReveal`/`onJump`；`MarkdownSurface` 有 `streaming` 参数且 `liveTail` 传入；`MarkdownEditor` 调用两个策略函数。（先做反向验证：删掉任一处接线，断言必须转红。）
- `markdown-editor-dark.test.ts`：从 `.markdown-editor-host .vditor-reset table` 切片，断言 7 条规则齐全，且块内不出现 `#fafbfc|#fff|#dfe2e5|#c6cbd1`（大小写不敏感）。
- `RichContent.streaming.test.tsx` 增一例：流式中 `$E=mc^2$` 不含 `katex`，定稿后含。

### 5.3 性能验证（探针，不入库，放 `.pidesktop/`）
- 复跑 3.1 的分块探针：301KB → 首屏（首 2/3 块）≈ 50–85ms vs 整篇 1,672ms；1MB 规划 < 25ms。
- 记录「整篇 vs 全部块逐个渲染」比值 ≈ 1，证明分块不放大总成本。

### 5.4 真机验收（用户可复核）
- 侧栏打开 `docs/迭代记录/2026-09.md`（328KB）：打开即出首屏、无可见冻结；快速拖滚动条到底、再回顶，位置不跳；
- 点大纲最后一个标题：能滚到且高亮；
- Ctrl+F 搜文档尾部关键字：能命中（会先展开全部分块，有一次性成本）；
- 切换「编辑」：深色下表格表头/斑马纹/边框、`---` 分隔线、`kbd` 全部跟随主题；
- 编辑 300KB 文档时连续输入：不再每 120ms 触发一次整篇序列化 + App 重渲染。

### 5.5 收尾
`npm test`（当前 281 个测试文件，预计新增 ~25 例）+ `npm run build` 双 tsconfig 全绿；每处关键断言做**反向验证**（删接线 / 去围栏跟踪 / 去 CSS 块 / 恢复整篇渲染，逐项转红）。

---

## 6. 风险与边界

| # | 风险 | 处理 |
| --- | --- | --- |
| R1 | 块边界切断上下文：引用式链接/脚注定义跨块 → 前缀里的引用变字面文本 | 否决"下一行是定义"的切点；残余情形与 dsh 同名偏差一致，写进注释与文档；预览文档极少用引用式链接 |
| R2 | 未滚过的区域滚动条刻度是估算值 | 估算公式按字符/行数取大；挂载时补偿 scrollTop；与聊天窗口化同一取舍，写进文档 |
| R3 | Ctrl+F / Ctrl+A 触发全量挂载（一次整篇成本） | 用户主动触发；不 preventDefault，浏览器查找/全选仍正常工作 |
| R4 | 块包装若加 `contain`/`overflow` 会阻断外边距折叠 → 块间间距翻倍 | 块包装零样式；CSS 注释钉死；SSR 测试不覆盖布局，真机验收看间距 |
| R5 | IntersectionObserver 在 happy-dom 不回调 | 组件测试只断言 SSR 首屏结构；观察器逻辑复用已测的 `createTimelineObserver`；真机验收兜底 |
| R6 | Vditor 首次整篇解析成本不受控 | 本方案只压"我们自己的"每键开销；大文件编辑仍有一次性初始化（与今天相同），如需门槛另立方案 |
| R7 | 内容被 AI 改写时块规划重算 | key = 偏移 + 块内容 memo，未变块不重挂载；`identity` 变化才整体重置 |

---

## 7. 实施顺序（可分批验收）

1. **P1 纯函数**：`markdown-blocks.ts` + 单测 + `content-pipeline` 偏移/`startLine` + 单测（`npm test` 绿）。
2. **P2 组件**：`MarkdownBlocks.tsx` + SSR 契约测试；`RichContent` 路由 + 键值；`npm test` + `npm run build`。
3. **P3 接线**：大纲 `onJump` / reveal、Ctrl+F / Ctrl+A、挂载补偿；接线断言。
4. **P4 双语法**：`MarkdownSurface.streaming` + 测试。
5. **P5 编辑器**：CSS 深色块 + 策略函数 + `MarkdownEditor` 接线 + CSS 契约测试。
6. **P6 收口**：探针复测、反向验证、AGENTS.md 与迭代记录、真机验收清单交接。

每批独立可回滚：窗口化的唯一开关是 `PREVIEW_WINDOW_MIN_CHARS`（置一个极大值即退回今天的整篇渲染），编辑器策略常量同理。
