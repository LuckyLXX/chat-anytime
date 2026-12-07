import { withDynamicArtifactFlag, type Artifact } from "./content";

/**
 * 段在归一化源文本里的位置。由 parseRichContent 在返回前统一盖章（`stampSegmentOffsets`），
 * 手工构造的段可以省略；消费方要用时一律 `segment.start ?? 回落值`。
 *
 * 用途（2026-11-02）：① React key 走 `start`，块/段在内容局部变化时 reconcile 而不重挂载
 * （dsh 的教训：块跨越冻结边界时若 key 是序号，整棵子树会 remount）；② 预览按
 * `startLine` 做块内标题对齐与大纲跳转。artifact 段没有 `content`，用它的源码长度近似
 * 推进——偏差只影响后续段的 key，不影响渲染。
 */
export interface SegmentSourceRange {
  start?: number;
  end?: number;
  /** 1-based 起始行号（归一化文本口径，与 extractMarkdownHeadings 一致）。 */
  startLine?: number;
}

export type RichContentSegment =
  | ({ type: "markdown"; content: string } & SegmentSourceRange)
  | ({ type: "html"; content: string; source: "assistant-html" | "fragment"; closed?: boolean } & SegmentSourceRange)
  | ({ type: "mermaid"; content: string; language: string } & SegmentSourceRange)
  | ({ type: "artifact"; artifact: Omit<Artifact, "id"> } & SegmentSourceRange)
  | ({ type: "widget"; content: string; title?: string; closed?: boolean } & SegmentSourceRange)
  | ({ type: "embed"; src: string; title?: string } & SegmentSourceRange);

export interface RichContentParseOptions {
  isStreaming?: boolean;
  /**
   * 文档模式（2026-11-02，右侧预览专用）：不做「助手输出」的形态识别——
   * 不切 `<assistant_html>`、不把片段提升成 HTML/artifact、不把 diff/终端转录包进代码块。
   *
   * 起因（实测）：`docs/迭代记录/2026-09.md` 正文里只是**提到** `<assistant_html>`
   * 这个词，`splitAssistantHtml` 就把后面 142KB 当成一个 HTML 片段（type: "html"），
   * 于是三分之二的文档不再按 Markdown 渲染、也无法参与大文档分块（窗口化只认 markdown
   * 段）。文档是 Markdown 文件，不是聊天气泡，形态识别必须关掉；内嵌 HTML 仍由
   * markdown 管线的 rehypeRaw 正常渲染。
   */
  document?: boolean;
}

const htmlBlockPattern = /^\s*<(?:style|div|section|article|aside|header|footer|nav|main|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|dl|blockquote|figure|figcaption|details|summary|form|fieldset|label|button|img|video|audio|canvas|svg|p)\b/i;
const mermaidLanguages = new Set(["mermaid", "flowchart", "graph"]);
const epiloguePattern = /(总结|综上|以上就是|希望|祝你|如有|欢迎|随时|供你参考|希望对你|希望能|如果有|需要的话|如果还|麻烦|谢谢|感谢|辛苦|愉快|顺利|提问|哈|哦|呢|吧|哟)\s*[!?。！？~…]?\s*$/u;

function isFullHtmlDocument(text: string): boolean {
  return /^<!doctype\s/i.test(text) || /^<html\b/i.test(text) || /^<body\b/i.test(text);
}

function createHtmlArtifact(content: string, title = "HTML 预览"): Omit<Artifact, "id"> {
  return withDynamicArtifactFlag({ title, language: "html", content });
}

function looksLikeShellTranscript(text: string): boolean {
  const raw = text.trim();
  if (!raw) return false;
  const lineCount = raw.split(/\r?\n/u).filter(Boolean).length;
  if (lineCount < 4) return false;
  return /^\[(?:shell|cwd|stdout|stderr|退出码)\]/i.test(raw)
    || /^diff --git\s/i.test(raw)
    || /^index [0-9a-f]+\.{2}[0-9a-f]+/i.test(raw)
    || /^@@\s.+\s@@/.test(raw);
}

function looksLikeUnifiedDiff(text: string): boolean {
  const raw = text.trim();
  if (!raw) return false;
  return /^diff --git\s.+/i.test(raw)
    || (/^---\s(?:a\/|\/dev\/null)/.test(raw) && /^\+\+\+\s(?:b\/|\/dev\/null)/m.test(raw))
    || /^@@\s.+\s@@/.test(raw);
}

// ── 数学语法探测（KaTeX 按需启用） ────────────────────────────────────────
//
// 完整管线里 rehypeKatex 占据近一半的解析耗时（318KB 输入实测 +540ms），而中文
// 文档里的 `$ARGUMENTS`、`${sessionId}`、`价格 $100 到 $200 元` 会被当 LaTeX 解析，
// 除了变慢还会持续刷 `LaTeX-incompatible input` 警告。这里用启发式判断「这份文本
// 里是否真有 LaTeX」，无数学时不装配 remarkMath/rehypeKatex。
//
// 两道闸：① 候选段内不含反引号与空行（排除代码片段误配）；② 候选段内必须命中
// LaTeX 特征（反斜杠命令 / 上下标 / 等式）。任意一对 `$...$`、`$$...$$` 通过即真。
const latexCommandPattern = /\\[a-zA-Z]{2,}/u;
const latexScriptPattern = /[A-Za-z0-9)\]}*]\s*[\^_]\s*[A-Za-z0-9({\\]/u;
const latexEquationPattern = /[A-Za-z0-9)\]}*]\s*=\s*[A-Za-z0-9({\[]/u;
/** 候选段长度上限：越过它的「配对」几乎一定是两处无关的 `$` 之间夹了整段正文。 */
const MATH_CANDIDATE_LIMIT = 400;
/** 扫描的 `$` 数量上限（极端文本的保护；正常文档远低于此）。 */
const MATH_DOLLAR_SCAN_LIMIT = 500;

/** 把围栏代码块与行内代码清空，避免代码里的 `$x$` 被当成数学。 */
function stripCodeForMathScan(text: string): string {
  const out: string[] = [];
  let fence: { marker: string } | undefined;
  for (const line of text.split("\n")) {
    if (!fence) {
      const opening = isFenceLine(line);
      if (opening) {
        fence = { marker: opening.marker };
        out.push("");
        continue;
      }
      out.push(line.replace(/`[^`]*`/gu, " "));
      continue;
    }
    if (isClosingFence(line, fence.marker)) fence = undefined;
    out.push("");
  }
  return out.join("\n");
}

function isMathCandidate(body: string): boolean {
  const value = body.trim();
  if (!value || value.length > MATH_CANDIDATE_LIMIT) return false;
  if (value.includes("`")) return false;
  if (/\n[ \t]*\n/u.test(value)) return false;
  return latexCommandPattern.test(value) || latexScriptPattern.test(value) || latexEquationPattern.test(value);
}

/** 收集所有 `$$` 定界段的区间（先处理块级公式，再从扫描里挖掉）。 */
function displayMathSpans(source: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const match of source.matchAll(/\$\$([\s\S]*?)\$\$/gu)) {
    if (isMathCandidate(match[1] ?? "")) return [[-1, -1]];
    const start = match.index ?? 0;
    spans.push([start, start + match[0].length]);
  }
  return spans;
}

/**
 * 粗略判断 markdown 文本里是否含 LaTeX 数学语法（决定是否装配 KaTeX 插件）。
 * 纯函数、不依赖 DOM，误判代价是「无数学文档变慢」或「数学显示为原文」。
 */
export function hasMathSyntax(text: string): boolean {
  const source = stripCodeForMathScan(String(text ?? "").replace(/\r\n?/gu, "\n"));
  if (!source.includes("$")) return false;

  const display = displayMathSpans(source);
  if (display.length === 1 && display[0]![0] === -1) return true;
  // 挖掉已识别的 `$$...$$` 区间（保长度，避免后续下标错位）
  let scannable = source;
  for (const [start, end] of display) scannable = `${scannable.slice(0, start)}${" ".repeat(end - start)}${scannable.slice(end)}`;

  // 逐个 `$` 当作候选起点，取它之后**最近的** `$` 作终点。
  // 不做非重叠贪心配对：`$ARGUMENTS 与 $\frac{1}{2}$` 里第一个 `$` 会把真公式
  // 一起吞掉，导致漏判；从每一个 `$` 都试一次就能在后者处命中。
  const positions: number[] = [];
  for (let i = 0; i < scannable.length; i += 1) {
    if (scannable[i] !== "$") continue;
    positions.push(i);
    if (positions.length >= MATH_DOLLAR_SCAN_LIMIT) break;
  }
  for (let i = 0; i + 1 < positions.length; i += 1) {
    // 只把「最近的」下一个 `$` 当作终点：配对跨过另一个 `$` 时那不是公式定界
    //（`价格 $100 到 $200 元` 的两处 `$` 刚好配对但内容无数学特征，同样被否决）。
    if (isMathCandidate(scannable.slice(positions[i]! + 1, positions[i + 1]!))) return true;
  }
  return false;
}

// ── 文档大纲（标题提取 + GitHub 风格 slug） ────────────────────────────────

/** 文档大纲条目；`line` 是它在源文本里的行号（1 起），用于精确锚定渲染出的标题。 */
export interface MarkdownHeading {
  depth: number;
  text: string;
  index: number;
  id: string;
  /** 源文本行号（1 起）：react-markdown 的 `node.position.start.line` 用它对齐标题。 */
  line: number;
}

/**
 * GitHub 风格 slugger：小写、去标点、空格转 `-`、重名加数字后缀。
 * 与 dock-markdown 的 makeSlugger 同构（保留 CJK 字符，HTML5 id 允许）。
 */
export function createHeadingSlugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text: string): string => {
    const base = text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/gu, "-");
    const slug = base || "section";
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    return count === 0 ? slug : `${slug}-${count}`;
  };
}

/** 标题显示文本：去掉行内 markdown 标记（链接/图片/强调/行内代码/HTML 标签）。 */
function headingTextFromMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/[*_~]{1,3}/gu, "")
    .replace(/<[^>]+>/gu, "")
    .trim();
}

/** 内部共用：扫描 markdown 文本里的标题行（`line` 为 1 起行号）。 */
function scanHeadings(text: string, slugger: (text: string) => string): MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  let fence: { marker: string } | undefined;
  let line = 0;
  for (const raw of String(text ?? "").replace(/\r\n?/gu, "\n").split("\n")) {
    line += 1;
    if (!fence) {
      const opening = isFenceLine(raw);
      if (opening) {
        fence = { marker: opening.marker };
        continue;
      }
      const match = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(raw);
      if (!match) continue;
      const headingText = headingTextFromMarkdown(match[2] ?? "");
      if (!headingText) continue;
      headings.push({ depth: match[1]!.length, text: headingText, index: headings.length, id: slugger(headingText), line });
      continue;
    }
    if (isClosingFence(raw, fence.marker)) fence = undefined;
  }
  return headings;
}

/**
 * 从 markdown 源文本按行扫描标题（跳过围栏代码块内的 `#`），得到大纲列表。
 * 纯函数、不查 DOM。
 */
export function extractMarkdownHeadings(text: string): MarkdownHeading[] {
  return scanHeadings(text, createHeadingSlugger());
}

/**
 * 把「某个 markdown segment 的局部标题」对齐到「全文大纲条目」，返回「段内行号 → 全局条目」映射。
 *
 * 为什么需要对齐：`parseRichContent` 会把正文按围栏/HTML 片段切成多段，每段各自交给
 * 一个 `MarkdownSurface` 渲染，react-markdown 报的 `node.position.start.line` 是**段内**
 * 行号；而大纲是全文级别的。两边的标题（层级 + 文本）用同一套规范化扫描得到，按顺序
 * 匹配即可精确对齐，无需往 segment 里塞行号偏移。
 *
 * 对齐不上的标题（例如只在段内出现、与全文扫描不一致的异常情况）不入映射，调用方
 * 就不给它注 id——宁缺不锚错。
 *
 * **同名标题的消歧走「按顺序切片」**（2026-11-02 大文档分块）：块是段内再切的，
 * 每块都从第 1 行报行号，用全量大纲从头匹配会让后面块里的「踩坑」「验证」全锚到
 * 第一章。调用方先用 {@link matchHeadings} 按顺序切出「本段/本块该用的那几条」，
 * 再把这个切片交给本函数，切片内自然没有歧义。
 */
export function alignSegmentHeadings(globalHeadings: MarkdownHeading[], segmentContent: string): Map<number, MarkdownHeading> {
  const aligned = new Map<number, MarkdownHeading>();
  if (globalHeadings.length === 0) return aligned;
  // 用一次性 slugger 取层级/文本/行号（id 不取，用全文那份）。
  const local = scanHeadings(segmentContent, createHeadingSlugger());
  const candidates = globalHeadings;
  let cursor = 0;
  for (const heading of local) {
    while (cursor < candidates.length) {
      const candidate = candidates[cursor]!;
      cursor += 1;
      if (candidate.depth === heading.depth && candidate.text === heading.text) {
        aligned.set(heading.line, candidate);
        break;
      }
    }
  }
  return aligned;
}

/**
 * 按顺序把一段文本的标题匹配到大纲的 [cursor, …) 区间，返回这段该用的切片与下一个游标。
 *
 * 为什么需要它：`parseRichContent` 的段、以及大文档预览的块，行号都从 1 重新开始；
 * 只按「层级 + 文本」从头匹配时，文档里重复出现的小节名（「踩坑」「验证」「背景」）
 * 会全部锚到第一处。段与块都按文档顺序渲染/规划，用游标顺序消费即可精确对齐。
 * 匹配不上的局部队列条目只跳过自己、不消耗全局游标（宁缺不锚错）。
 */
export function matchHeadings(globalHeadings: MarkdownHeading[], content: string, cursor = 0): { headings: MarkdownHeading[]; next: number } {
  const matched: MarkdownHeading[] = [];
  if (globalHeadings.length === 0) return { headings: matched, next: cursor };
  const local = scanHeadings(content, createHeadingSlugger());
  let position = Math.max(0, Math.min(cursor, globalHeadings.length));
  for (const heading of local) {
    for (let index = position; index < globalHeadings.length; index += 1) {
      const candidate = globalHeadings[index]!;
      if (candidate.depth === heading.depth && candidate.text === heading.text) {
        matched.push(candidate);
        position = index + 1;
        break;
      }
    }
  }
  return { headings: matched, next: position };
}

/**
 * 把一组块按文档顺序分派到大纲条目：每块拿到「它自己那几条」标题切片。
 * 块是段内再切的，块内行号从 1 重新开始；只有先切片、再让 `alignSegmentHeadings`
 * 在切片内匹配，同名标题（「踩坑」「验证」）才不会全锚到文档第一处。
 */
export function distributeHeadings(headings: MarkdownHeading[], blocks: readonly { text: string; start: number }[]): Map<number, MarkdownHeading[]> {
  const byBlock = new Map<number, MarkdownHeading[]>();
  let cursor = 0;
  for (const block of blocks) {
    const take = matchHeadings(headings, block.text, cursor);
    cursor = take.next;
    byBlock.set(block.start, take.headings);
  }
  return byBlock;
}

/** 文本行数（与 `split("\n")` 同口径）：`"a"` 1 行、`"a\n"` 2 行、`""` 1 行。 */
function lineCount(text: string): number {
  let count = 1;
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) === 10) count += 1;
  return count;
}

/**
 * 给段盖源码位置（偏移 + 起始行）。纯函数，只由 {@link parseRichContentLocated} 调用。
 *
 * **口径是 best-effort**：按段内容长度累加。markdown 段是原文逐字切片，偏移准确；
 * mermaid 段会被 normalizeMermaidSource 改写首行、artifact 段丢了围栏记号，它们之后
 * 的段会整体偏移若干字符——只影响 React key 的数值（同一内容仍然稳定），不影响渲染；
 * 标题对齐**不要**依赖它（见 matchHeadings：按顺序切片，与行号无关）。
 */
export function stampSegmentOffsets(segments: RichContentSegment[]): RichContentSegment[] {
  let offset = 0;
  let line = 1;
  return segments.map((segment) => {
    const content = segment.type === "artifact"
      ? segment.artifact.content
      : segment.type === "embed"
        ? segment.src
        : segment.content;
    const stamped = { ...segment, start: offset, end: offset + content.length, startLine: line };
    offset += content.length;
    line += lineCount(content) - 1;
    return stamped;
  });
}

export function normalizeMermaidSource(code: string, language = "mermaid"): string {
  const normalized = String(code || "").replace(/[—–－]/gu, "--").trim();
  if (!normalized) return "";
  const normalizedLanguage = language.trim().toLowerCase();
  if ((normalizedLanguage === "flowchart" || normalizedLanguage === "graph") && !new RegExp(`^${normalizedLanguage}\\b`, "iu").test(normalized)) {
    return `${normalizedLanguage} ${normalized}`;
  }
  return normalized;
}

function isFenceLine(line: string): { marker: string; info: string } | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
  return match ? { marker: match[1]!, info: match[2]!.trim() } : undefined;
}

function isClosingFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  const first = marker[0] ?? "";
  return trimmed.length >= marker.length
    && trimmed.startsWith(first)
    && [...trimmed].every((character) => character === first);
}

function findMatchingFenceEnd(raw: string, startIndex: number, marker: string): number {
  const openingLineEnd = raw.indexOf("\n", startIndex);
  if (openingLineEnd < 0) return -1;
  let lineStart = openingLineEnd + 1;
  while (lineStart < raw.length) {
    const lineEnd = raw.indexOf("\n", lineStart);
    const line = raw.slice(lineStart, lineEnd < 0 ? raw.length : lineEnd);
    if (isClosingFence(line, marker)) return lineEnd < 0 ? raw.length : lineEnd + 1;
    if (lineEnd < 0) break;
    lineStart = lineEnd + 1;
  }
  return -1;
}

function findInlineBlockEnd(raw: string, startIndex: number): number {
  const head = raw.slice(startIndex, startIndex + 32);
  if (/^<pidesktop-embed\b/iu.test(head)) {
    const closeTag = /^<pidesktop-embed\b[^>]*?(?:\/>|>[\s\S]*?<\/pidesktop-embed>)/iu.exec(raw.slice(startIndex));
    return closeTag ? startIndex + closeTag[0].length : -1;
  }
  if (!/^<assistant_html>/iu.test(head)) return -2;
  const closingTag = /<\/assistant_html>/giu;
  closingTag.lastIndex = startIndex + "<assistant_html>".length;
  const match = closingTag.exec(raw);
  return match ? match.index + match[0].length : -1;
}

/**
 * 围栏区间（含开闭行）。行首识别口径与 `splitFencedContent` 完全一致（最多 3 空格缩进、
 * ```` ``` ````/`~~~` 都认）；未闭合的围栏吃到文本末尾（流式中间态下其余行都算围栏内容）。
 */
function computeFenceSpans(raw: string): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  let index = 0;
  while (index < raw.length) {
    const lineEnd = raw.indexOf("\n", index);
    const next = lineEnd < 0 ? raw.length : lineEnd + 1;
    const atLineStart = index === 0 || raw[index - 1] === "\n";
    if (atLineStart) {
      const line = raw.slice(index, lineEnd < 0 ? raw.length : lineEnd);
      const opening = isFenceLine(line);
      if (opening) {
        const fenceEnd = findMatchingFenceEnd(raw, index, opening.marker);
        const end = fenceEnd < 0 ? raw.length : fenceEnd;
        spans.push([index, end]);
        index = end;
        continue;
      }
    }
    index = next;
  }
  return spans;
}

function offsetInsideSpans(spans: ReadonlyArray<readonly [number, number]>, offset: number): boolean {
  return spans.some(([start, end]) => offset >= start && offset < end);
}

/**
 * 计算 `<assistant_html>` 气泡区间（含开闭标签；闭合缺失时延伸到文本末尾），
 * 给围栏切分提供「气泡内不开围栏」的判据。
 *
 * 2026-11-04 真实会话事故（用户报「输出格式不对 / 为啥在 md 里写 html」）：
 * 模型完全按规范输出了 `<assistant_html>…</div></assistant_html>`，但气泡 HTML 里
 * 引用代码示例时写了 ```` ``` ```` 围栏；`splitFencedContent` 的行级围栏扫描不认识
 * 「围栏在气泡内」，把气泡拦腰斩断——前半渲染成半张卡片，后半（含 `</code></pre>`、
 * `<p style>` 等原始标签）整段按 Markdown 泄漏。模型重试三次都栽在同一处后弃用气泡
 * 改纯 Markdown。两条口径与既有行为对齐：
 * - 围栏优先：围栏内部的 `<assistant_html>` 保持字面、不开区间（flushFence 本来就不
 *   递归识别气泡；文档/回复里「提到」这个标签不能被误当气泡起点）；
 * - 行首才开区间：行中间提及（如行内代码 `` `<assistant_html>` ``）不开区间，交给
 *   逐块 `splitAssistantHtml` 按既有口径处理（吞到下一个围栏），后续围栏照常切分。
 */
function computeAssistantHtmlSpans(raw: string): Array<readonly [number, number]> {
  const fenceSpans = computeFenceSpans(raw);
  const lower = raw.toLowerCase();
  const openTag = "<assistant_html>";
  const closeTag = "</assistant_html>";
  const spans: Array<readonly [number, number]> = [];
  let cursor = 0;
  for (;;) {
    const start = lower.indexOf(openTag, cursor);
    if (start < 0) break;
    const lineStart = start === 0 ? 0 : raw.lastIndexOf("\n", start - 1) + 1;
    const atLineStart = /^[ \t]*$/u.test(raw.slice(lineStart, start));
    if (!atLineStart || offsetInsideSpans(fenceSpans, start)) {
      cursor = start + openTag.length;
      continue;
    }
    const closeIndex = lower.indexOf(closeTag, start + openTag.length);
    const end = closeIndex < 0 ? raw.length : closeIndex + closeTag.length;
    spans.push([start, end]);
    cursor = end;
  }
  return spans;
}

/**
 * Return the end of the last complete structural block in a streamed reply.
 * Plain text is intentionally left in the tail so the caller can keep it
 * cheap to update while completed fences and HTML bubbles keep their DOM.
 */
export function findStableCutoff(text: string, previousCutoff = 0): number {
  const raw = String(text || "");
  const safePreviousCutoff = Math.min(Math.max(0, previousCutoff), raw.length);
  let index = safePreviousCutoff;
  let stableCutoff = safePreviousCutoff;

  while (index < raw.length) {
    const atLineStart = index === 0 || raw[index - 1] === "\n";
    if (atLineStart) {
      const lineEnd = raw.indexOf("\n", index);
      const line = raw.slice(index, lineEnd < 0 ? raw.length : lineEnd);
      const opening = isFenceLine(line);
      if (opening) {
        const fenceEnd = findMatchingFenceEnd(raw, index, opening.marker);
        if (fenceEnd < 0) return stableCutoff;
        stableCutoff = fenceEnd;
        index = fenceEnd;
        continue;
      }
    }

    if (raw[index] === "<") {
      const blockEnd = findInlineBlockEnd(raw, index);
      if (blockEnd === -1) return stableCutoff;
      if (blockEnd >= 0) {
        stableCutoff = blockEnd;
        index = blockEnd;
        continue;
      }
    }

    const nextLine = raw.indexOf("\n", index);
    index = nextLine < 0 ? raw.length : nextLine + 1;
  }

  return stableCutoff;
}

/**
 * 返回「安全切分上界」：该位置之后不存在未闭合的围栏/HTML 块，可以用作
 * 流式增量的冻结边界上界。
 *
 * 与 `findStableCutoff` 的关键差别：纯段落文本（没有任何围栏）这里返回全文
 * 长度，而 `findStableCutoff` 返回 0 —— 0 是「没找到完整构造」的哨兵值，
 * 直接当上界用会把纯段落文本的冻结全部挡掉（`parseRichContent` 里那两个
 * 分支的使用方式就是这个语义）。
 */
export function safeSplitLimit(text: string): number {
  const raw = String(text || "");
  let index = 0;
  let safe = 0;
  while (index < raw.length) {
    const atLineStart = index === 0 || raw[index - 1] === "\n";
    if (atLineStart) {
      const lineEnd = raw.indexOf("\n", index);
      const line = raw.slice(index, lineEnd < 0 ? raw.length : lineEnd);
      const opening = isFenceLine(line);
      if (opening) {
        const fenceEnd = findMatchingFenceEnd(raw, index, opening.marker);
        if (fenceEnd < 0) return safe;
        safe = fenceEnd;
        index = fenceEnd;
        continue;
      }
    }
    if (raw[index] === "<") {
      const blockEnd = findInlineBlockEnd(raw, index);
      if (blockEnd === -1) return safe;
      if (blockEnd >= 0) {
        safe = blockEnd;
        index = blockEnd;
        continue;
      }
    }
    const nextLine = raw.indexOf("\n", index);
    const lineEnd = nextLine < 0 ? raw.length : nextLine + 1;
    safe = lineEnd;
    index = lineEnd;
  }
  return safe;
}

function normalizeTildeSpacing(line: string): string {
  return line.replace(/(^|[^\w/\\=~])~(?![\s~])/gu, "$1~ ");
}

function escapeHtmlText(text: string): string {
  return text.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}

function mergeTrailingEpilogue(segments: RichContentSegment[], isStreaming = false): RichContentSegment[] {
  if (isStreaming) return segments;
  if (segments.length < 2) return segments;
  const lastIndex = segments.length - 1;
  const previous = segments[lastIndex - 1];
  const last = segments[lastIndex];
  if (previous?.type !== "html" || previous.source !== "assistant-html" || last?.type !== "markdown") return segments;

  const trimmed = last.content.trim();
  if (!trimmed || last.content.length > 160 || /^#{1,6}\s|^\|.*\||^>\s|^```|^<|^\*{1,2}\[|^-\s|^\d+\.\s/mu.test(trimmed) || !epiloguePattern.test(trimmed)) return segments;
  const epilogue = `<div class="ai-epilogue">${escapeHtmlText(trimmed).replace(/\n/gu, "<br />")}</div>`;
  return [
    ...segments.slice(0, lastIndex - 1),
    { ...previous, content: `${previous.content.trimEnd()}\n${epilogue}` }
  ];
}

/** 合并用的换行常量（避免在模板/转义里出错）。 */
const NEWLINE = "\n";

function mergeMarkdownSegments(segments: RichContentSegment[]): RichContentSegment[] {
  const merged: RichContentSegment[] = [];
  // 用「片段数组 + 最后 join」而不是往同一个字符串里持续累加：后者在围栏密集的大文档里
  // 是 O(n²) 的字符串复制（实测 1MB / 1000+ 围栏：5.5s，光合并就吃掉整篇解析时间）。
  let parts: string[] | null = null;
  let endsWithNewline = false;
  const flush = (): void => {
    if (parts === null) return;
    const index = merged.length - 1;
    const last = merged[index];
    if (last?.type === "markdown") merged[index] = { ...last, content: parts.join("") };
    parts = null;
  };
  for (const segment of segments) {
    if (segment.type === "markdown") {
      if (!segment.content.trim()) {
        // 空白段只跟在 markdown 段后面时保留（与原实现一致），否则丢弃。
        if (parts !== null) {
          parts.push(segment.content);
          if (segment.content) endsWithNewline = segment.content.endsWith(NEWLINE);
        }
        continue;
      }
      if (parts !== null) {
        // Adjacent reconstructed fences (e.g. an outer ```TEXT fence that gets
        // closed by an inner ``` fence) must keep their delimiter lines on
        // separate lines; concatenating them raw would fuse the trailing
        // closing fence with the next opening fence into one line like
        // ``````js, which breaks Markdown parsing downstream.
        parts.push(endsWithNewline || segment.content.startsWith(NEWLINE) ? "" : NEWLINE, segment.content);
        endsWithNewline = segment.content.endsWith(NEWLINE);
        continue;
      }
      merged.push({ ...segment });
      parts = [segment.content];
      endsWithNewline = segment.content.endsWith(NEWLINE);
      continue;
    }
    flush();
    merged.push(segment);
  }
  flush();
  return merged;
}

function parseTextPart(text: string, options: RichContentParseOptions = {}): RichContentSegment[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/gu, "\n");
  const trimmed = normalized.trim();
  if (!trimmed) return [{ type: "markdown", content: normalized }];

  if (isFullHtmlDocument(trimmed)) {
    if (options.isStreaming) {
      return [{ type: "markdown", content: `\`\`\`html\n${trimmed}\n\`\`\`` }];
    }
    return [{ type: "artifact", artifact: createHtmlArtifact(trimmed) }];
  }

  // Shell transcripts and unified diffs are common assistant/tool output. Keep
  // them in a code surface so indentation, prefixes and +/- markers survive
  // Markdown parsing just as they do in ChatAnyTime.
  if (looksLikeUnifiedDiff(trimmed)) {
    return [{ type: "markdown", content: `\`\`\`diff\n${trimmed}\n\`\`\`` }];
  }
  if (looksLikeShellTranscript(trimmed)) {
    return [{ type: "markdown", content: `\`\`\`text\n${trimmed}\n\`\`\`` }];
  }

  if (htmlBlockPattern.test(trimmed)) {
    const artifact = createHtmlArtifact(trimmed);
    if (artifact.dynamic) return [{ type: "artifact", artifact }];
    return [{ type: "html", content: trimmed, source: "fragment" }];
  }

  const embeddedHtml = /\n\s*<(?:style|div|section|article|table|thead|tbody|tr|td|ul|ol|blockquote|details|img|svg)\b/i.exec(normalized);
  if (embeddedHtml && embeddedHtml.index !== undefined) {
    const before = normalized.slice(0, embeddedHtml.index);
    const after = normalized.slice(embeddedHtml.index).trim();
    // Markdown 正文混写单个 <details>/<table> 等原生 HTML 块后若紧跟常规 Markdown
    // 标题/列表/引用，不应把剩余整段文本全部吞进 html 片段——留在 Markdown 管线由
    // rehypeRaw 原地渲染即可（否则后续 Markdown 语法会失真）。
    const hasTrailingMarkdown = /\n[ \t]*\n[ \t]*(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s)/u.test(after);
    if (!hasTrailingMarkdown) {
      const artifact = createHtmlArtifact(after);
      return [
        ...(before.trim() ? [{ type: "markdown", content: before } satisfies RichContentSegment] : []),
        artifact.dynamic
          ? { type: "artifact", artifact }
          : { type: "html", content: after, source: "fragment" }
      ];
    }
  }

  return [{ type: "markdown", content: normalized }];
}

const htmlCodeElementPattern = /<(pre|code)\b[^>]*>[\s\S]*?<\/\1>/giu;
const widgetFenceInsideHtmlPattern = /^[ \t]*(`{3,}|~{3,})widget(?:\s+[^\r\n]*)?$/iu;
const embedTagPattern = /<pidesktop-embed\b([^>]*?)(?:\/>|>([\s\S]*?)<\/pidesktop-embed>)/giu;
const visibleVoidOrMediaHtmlPattern = /<(?:img|svg|canvas|video|audio|table|hr|input|select|textarea|button|progress|meter)\b/iu;

function computeCodeElementSpans(html: string): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  for (const match of html.matchAll(htmlCodeElementPattern)) {
    const start = match.index ?? 0;
    spans.push([start, start + match[0].length]);
  }
  return spans;
}

function hasVisibleHtmlContent(fragment: string): boolean {
  const stripped = fragment
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/giu, "");
  if (visibleVoidOrMediaHtmlPattern.test(stripped)) return true;
  return stripped.replace(/<[^>]+>/gu, "").trim().length > 0;
}

function extractStyleBlocks(html: string): string {
  const styles = html.match(/<style\b[^>]*>[\s\S]*?<\/style>/giu);
  return styles ? styles.join("\n") : "";
}

type NestedBubblePart =
  | { kind: "html"; content: string }
  | { kind: "widget"; content: string; title?: string; closed: boolean }
  | { kind: "embed"; src: string; title?: string };

/**
 * 兜底拆出误嵌在 `<assistant_html>` 气泡内的 ```` ```widget ```` 围栏与 `<pidesktop-embed>` 标签。
 *
 * 2026-12-04 真实事故：角色开启 `divMode: "always"` 时，模型在气泡约束与微件 Skill 的夹击下
 * 把 `<pidesktop-embed>` 或 ```` ```widget ```` 写进了 `<assistant_html><div>...</div></assistant_html>`
 * 内部。气泡渲染管线不是独立沙箱：前者会被 `richSanitizeSchema` 静默剥除，后者会被当成气泡内
 * 原文 + HTML，脚本与 `hidden`/`data-*` 属性又被气泡消毒器拦截导致图表空白。
 * 这里仅提取真正的微件块（跳过 `<pre>`/`<code>` 内的代码示例，也不影响普通 ```` ```ts ```` 围栏），
 * 提升为独立的 `widget`/`embed` 段进入 `InlineWidgetCard` 隔离 iframe 沙箱。
 */
function parseAssistantHtmlPart(content: string, closed: boolean): RichContentSegment[] {
  const normalized = content.replace(/\r\n?/gu, "\n").trim();
  if (!normalized) return [];
  if (isFullHtmlDocument(normalized)) {
    return [{ type: "artifact", artifact: createHtmlArtifact(normalized) }];
  }

  const hasEmbed = /<pidesktop-embed\b/iu.test(normalized);
  const hasWidgetFence = /^[ \t]*(?:`{3,}|~{3,})widget(?:\s|$)/imu.test(normalized);
  if (!hasEmbed && !hasWidgetFence) {
    return [{ type: "html", content: normalized, source: "assistant-html", ...(closed ? {} : { closed: false }) }];
  }

  // 第一步：拆出气泡内的 ```widget 围栏（允许 HTML 缩进；跳过 <pre>/<code> 示例）。
  const afterWidgets: NestedBubblePart[] = [];
  const codeSpans = computeCodeElementSpans(normalized);
  const lines = normalized.split("\n");
  let htmlLines: string[] = [];
  let widgetFence: { marker: string; info: string; lines: string[] } | undefined;
  let lineOffset = 0;

  const flushHtmlLines = (): void => {
    if (!htmlLines.length) return;
    afterWidgets.push({ kind: "html", content: htmlLines.join("\n") });
    htmlLines = [];
  };

  for (const line of lines) {
    const lineStart = lineOffset;
    lineOffset += line.length + 1;
    if (!widgetFence) {
      const opening = offsetInsideSpans(codeSpans, lineStart) ? null : widgetFenceInsideHtmlPattern.exec(line);
      if (opening) {
        flushHtmlLines();
        const marker = opening[1]!;
        const info = line.trim().slice(marker.length).trim();
        widgetFence = { marker, info, lines: [] };
      } else {
        htmlLines.push(line);
      }
      continue;
    }
    if (isClosingFence(line, widgetFence.marker)) {
      const title = parseWidgetFenceTitle(widgetFence.info);
      afterWidgets.push({ kind: "widget", content: widgetFence.lines.join("\n"), ...(title ? { title } : {}), closed: true });
      widgetFence = undefined;
    } else {
      widgetFence.lines.push(line);
    }
  }
  if (widgetFence) {
    const title = parseWidgetFenceTitle(widgetFence.info);
    afterWidgets.push({ kind: "widget", content: widgetFence.lines.join("\n"), ...(title ? { title } : {}), closed: false });
  }
  flushHtmlLines();

  // 第二步：从剩余 html 段中拆出 <pidesktop-embed>（同样跳过 <pre>/<code> 示例）。
  const parts: NestedBubblePart[] = [];
  let extractedAny = false;
  for (const part of afterWidgets) {
    if (part.kind !== "html") {
      extractedAny = true;
      parts.push(part);
      continue;
    }
    if (!/<pidesktop-embed\b/iu.test(part.content)) {
      parts.push(part);
      continue;
    }
    const localCodeSpans = computeCodeElementSpans(part.content);
    let cursor = 0;
    for (const match of part.content.matchAll(embedTagPattern)) {
      const start = match.index ?? 0;
      if (offsetInsideSpans(localCodeSpans, start)) continue;
      const attrs = match[1] ?? "";
      const src = parseHtmlAttribute(attrs, "src");
      if (!src) continue;
      const title = parseHtmlAttribute(attrs, "title");
      if (start > cursor) parts.push({ kind: "html", content: part.content.slice(cursor, start) });
      parts.push({ kind: "embed", src, ...(title ? { title } : {}) });
      extractedAny = true;
      cursor = start + match[0].length;
    }
    if (cursor === 0) {
      parts.push(part);
    } else if (cursor < part.content.length) {
      parts.push({ kind: "html", content: part.content.slice(cursor) });
    }
  }

  if (!extractedAny) {
    return [{ type: "html", content: normalized, source: "assistant-html", ...(closed ? {} : { closed: false }) }];
  }

  // 外层气泡若定义了 <style>，传播到拆出后的每个可见 html 片段（各气泡独立 scope，不串台）。
  const sharedStyles = parts
    .filter((part): part is { kind: "html"; content: string } => part.kind === "html")
    .map((part) => extractStyleBlocks(part.content))
    .filter(Boolean)
    .join("\n");

  const segments: RichContentSegment[] = [];
  for (const part of parts) {
    if (part.kind === "widget") {
      segments.push({ type: "widget", content: part.content, ...(part.title ? { title: part.title } : {}), ...(part.closed ? {} : { closed: false }) });
      continue;
    }
    if (part.kind === "embed") {
      segments.push({ type: "embed", src: part.src, ...(part.title ? { title: part.title } : {}) });
      continue;
    }
    const trimmed = part.content.trim();
    if (!trimmed || !hasVisibleHtmlContent(trimmed)) continue;
    const htmlContent = sharedStyles && !/<style\b/iu.test(trimmed) ? `${sharedStyles}\n${trimmed}` : trimmed;
    segments.push({ type: "html", content: htmlContent, source: "assistant-html", ...(closed ? {} : { closed: false }) });
  }
  return segments;
}

function parseHtmlAttribute(rawAttrs: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "iu").exec(rawAttrs);
  const value = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
  return value || undefined;
}

function parseWidgetFenceTitle(info: string): string | undefined {
  const rest = info.replace(/^widget\b/iu, "").trim();
  if (!rest) return undefined;
  return parseHtmlAttribute(rest, "title") ?? (rest.replace(/^["']|["']$/gu, "").trim() || undefined);
}

/** 拆出 <pidesktop-embed src="..." title="..." /> 内嵌微件标签（仅聊天模式）。 */
function splitEmbedTags(text: string, options: RichContentParseOptions): RichContentSegment[] {
  const segments: RichContentSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(embedTagPattern)) {
    const start = match.index ?? 0;
    if (start > cursor) segments.push(...parseTextPart(text.slice(cursor, start), options));
    const attrs = match[1] ?? "";
    const src = parseHtmlAttribute(attrs, "src");
    const title = parseHtmlAttribute(attrs, "title");
    if (src) {
      segments.push({ type: "embed", src, ...(title ? { title } : {}) });
    }
    cursor = start + match[0].length;
  }
  if (cursor === 0) return parseTextPart(text, options);
  if (cursor < text.length) segments.push(...parseTextPart(text.slice(cursor), options));
  return segments;
}

function splitAssistantHtml(text: string, options: RichContentParseOptions): RichContentSegment[] {
  const segments: RichContentSegment[] = [];
  const pattern = /<assistant_html>([\s\S]*?)(<\/assistant_html>|$)/giu;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) segments.push(...splitEmbedTags(text.slice(cursor, start), options));
    const content = match[1]?.trim();
    const isClosed = Boolean(match[2]);
    if (content) {
      // Assistant bubbles are rendered as soon as useful markup arrives. Scripts
      // remain inert until the matching closing tag is present and the turn ends.
      segments.push(...parseAssistantHtmlPart(content, isClosed));
    }
    cursor = start + match[0].length;
  }
  if (cursor < text.length) segments.push(...splitEmbedTags(text.slice(cursor), options));
  return segments.length ? mergeTrailingEpilogue(segments, options.isStreaming) : splitEmbedTags(text, options);
}

function splitFencedContent(text: string, options: RichContentParseOptions = {}): RichContentSegment[] {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  // 气泡区间优先于围栏切分（2026-11-04 事故，见 computeAssistantHtmlSpans 注释）：
  // 行首落在气泡区间内的围栏行只是气泡内容的一部分。文档模式不渲染气泡（下方
  // flushMarkdown 的 document 分支），区间判定没有意义，还会把「正文里提到
  // `<assistant_html>`」之后的围栏错误吞掉（2026-09-11 docs/迭代记录 口径）。
  const bubbleSpans = options.document ? [] : computeAssistantHtmlSpans(lines.join("\n"));
  const insideBubbleSpan = (offset: number): boolean => offsetInsideSpans(bubbleSpans, offset);
  const segments: RichContentSegment[] = [];
  let markdownLines: string[] = [];
  let fence: { marker: string; info: string; lines: string[] } | undefined;

  function flushMarkdown(): void {
    if (!markdownLines.length) return;
    const text = markdownLines.join("\n");
    // 文档模式：整段原文交给 markdown 渲染（不识别 <assistant_html> 等助手输出形态）。
    segments.push(...(options.document ? [{ type: "markdown", content: text } satisfies RichContentSegment] : splitAssistantHtml(text, options)));
    markdownLines = [];
  }

  function flushFence(closed: boolean): void {
    if (!fence) return;
    const language = fence.info.split(/\s+/u)[0]?.toLowerCase() ?? "";
    const code = fence.lines.join("\n");
    if (!options.document && language === "widget") {
      const title = parseWidgetFenceTitle(fence.info);
      segments.push({ type: "widget", content: code, ...(title ? { title } : {}), ...(closed ? {} : { closed: false }) });
    } else if (closed && mermaidLanguages.has(language)) {
      segments.push({ type: "mermaid", content: normalizeMermaidSource(code, language), language });
    } else if (closed && (language === "html" || language === "svg") && !options.isStreaming) {
      segments.push({
        type: "artifact",
        artifact: withDynamicArtifactFlag({ title: language === "svg" ? "SVG 预览" : "HTML 预览", language, content: code })
      });
    } else {
      const opening = `${fence.marker}${fence.info}`;
      const closing = fence.marker[0]?.repeat(fence.marker.length) ?? "```";
      segments.push({ type: "markdown", content: `${opening}\n${code}\n${closing}` });
    }
    fence = undefined;
  }

  let lineOffset = 0;
  for (const line of lines) {
    const lineStart = lineOffset;
    lineOffset += line.length + 1;
    if (!fence) {
      const opening = insideBubbleSpan(lineStart) ? undefined : isFenceLine(line);
      if (opening) {
        flushMarkdown();
        fence = { marker: opening.marker, info: opening.info, lines: [] };
      } else {
        markdownLines.push(line);
      }
      continue;
    }
    if (fence.marker[0] === "`" && isClosingFence(line, fence.marker)) {
      flushFence(true);
    } else if (fence.marker[0] === "~" && isClosingFence(line, fence.marker)) {
      flushFence(true);
    } else {
      fence.lines.push(line);
    }
  }
  if (fence) flushFence(false);
  flushMarkdown();
  return mergeMarkdownSegments(segments);
}

/**
 * Normalizes the common malformed fence shapes produced during streaming while
 * keeping unfinished HTML/Markdown visible as text instead of executing it.
 */
export function normalizeRichContent(text: string): string {
  const normalized = text.replace(/\r\n?/gu, "\n");
  const lines = normalized.split("\n");
  let activeFence: { marker: string } | undefined;
  let insideAssistantHtml = false;
  return lines.map((line) => {
    if (insideAssistantHtml) {
      if (/<\/assistant_html>/iu.test(line)) insideAssistantHtml = false;
      return line;
    }
    const fence = isFenceLine(line);
    if (!activeFence) {
      if (!fence) {
        if (/^[ \t]*<assistant_html>/iu.test(line)) {
          if (!/<\/assistant_html>/iu.test(line)) insideAssistantHtml = true;
          return line;
        }
        const normalizedLine = line.replace(/^(\s*)(<\/?(?:div|section|article|table|ul|ol|blockquote|details|img)\b)/iu, "$2");
        return normalizeTildeSpacing(normalizedLine);
      }
      activeFence = { marker: fence.marker };
      return line.trimStart();
    }

    if (isClosingFence(line, activeFence.marker)) {
      activeFence = undefined;
      return line.trimStart();
    }

    return line;
  }).join("\n");
}

export function parseRichContent(text: string, options: RichContentParseOptions = {}): RichContentSegment[] {
  const normalized = normalizeRichContent(text);
  if (!options.isStreaming) return splitFencedContent(normalized, options);

  const stableCutoff = findStableCutoff(normalized);
  if (stableCutoff <= 0 || stableCutoff >= normalized.length) return splitFencedContent(normalized, options);

  const stable = splitFencedContent(normalized.slice(0, stableCutoff), { ...options, isStreaming: false });
  const tail = splitFencedContent(normalized.slice(stableCutoff), options);
  return mergeTrailingEpilogue(mergeMarkdownSegments([...stable, ...tail]), false);
}

/**
 * 与 `parseRichContent` 相同，但给每个段盖上 `start/end/startLine`（供大文档分块预览
 * 的稳定 key 与块内标题对齐使用）。分开一个入口而不是直接改 `parseRichContent`：
 * 聊天/单测都按「纯段」比较结构，多出来的位置字段会让既有断言全部变红。
 */
export function parseRichContentLocated(text: string, options: RichContentParseOptions = {}): RichContentSegment[] {
  return stampSegmentOffsets(parseRichContent(text, options));
}
