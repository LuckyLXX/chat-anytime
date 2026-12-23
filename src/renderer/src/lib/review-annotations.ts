import { MAX_PREVIEW_FEEDBACK_LENGTH, MAX_PREVIEW_SOURCE_LENGTH, truncatePreviewText } from "../../../shared/preview-selection";

export type ReviewAnnotationKind = "diff" | "selection" | "browser-element" | "browser-selection";

export interface ReviewAnnotation {
  id: string;
  kind: ReviewAnnotationKind;
  tabId?: string;
  source: string;
  anchor: string;
  lineStart?: number;
  lineEnd?: number;
  lineSide?: "new" | "old";
  selector?: string;
  elementDescription?: string;
  excerpt?: string;
  note: string;
  createdAt: number;
}

export type ReviewAnnotationInput = Omit<ReviewAnnotation, "id" | "createdAt">;

export interface ParsedDiffLine {
  index: number;
  kind: "meta" | "hunk" | "add" | "remove" | "context";
  raw: string;
  text: string;
  prefix: "+" | "-" | " " | "";
  oldLine: number | null;
  newLine: number | null;
  commentable: boolean;
  anchorLine?: number;
  anchorSide?: "new" | "old";
  hunkIndex: number;
}

export const DIFF_REVIEW_QUICK_TAGS = ["边界条件", "改逻辑", "命名/可读性", "回退此处"] as const;
export const EMPTY_REVIEW_ANNOTATIONS: readonly ReviewAnnotation[] = [];

const MAX_EXCERPT_LINES = 6;
const MAX_DIFF_EXCERPT_LENGTH = 400;
const MAX_PROMPT_EXCERPT_LENGTH = 600;
const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

function baseName(source: string): string {
  const normalized = source.trim().replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  return segments.at(-1) ?? normalized;
}

function inferFenceLanguage(source: string): string {
  const file = baseName(source).toLowerCase();
  const ext = file.includes(".") ? file.split(".").at(-1) ?? "" : "";
  switch (ext) {
    case "ts":
    case "mts":
    case "cts":
      return "ts";
    case "tsx":
      return "tsx";
    case "js":
    case "mjs":
    case "cjs":
      return "js";
    case "jsx":
      return "jsx";
    case "json":
      return "json";
    case "css":
      return "css";
    case "scss":
      return "scss";
    case "html":
    case "htm":
      return "html";
    case "svg":
    case "xml":
      return "xml";
    case "md":
    case "markdown":
      return "markdown";
    case "py":
      return "python";
    case "sh":
    case "bash":
      return "bash";
    case "ps1":
      return "powershell";
    case "yaml":
    case "yml":
      return "yaml";
    case "sql":
      return "sql";
    case "go":
      return "go";
    case "rs":
      return "rust";
    default:
      return "text";
  }
}

/** 解析 unified diff 文本，产出双列真实行号与可批注锚点。 */
export function parseUnifiedDiff(patch: string): ParsedDiffLine[] {
  const rawLines = patch.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const hasHunkHeader = rawLines.some((line) => HUNK_HEADER_RE.test(line));
  const result: ParsedDiffLine[] = [];

  let oldLine = 1;
  let newLine = 1;
  let hunkIndex = hasHunkHeader ? -1 : 0;

  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index]!;
    const hunkMatch = HUNK_HEADER_RE.exec(raw);
    if (hunkMatch) {
      hunkIndex += 1;
      oldLine = Number.parseInt(hunkMatch[1]!, 10);
      newLine = Number.parseInt(hunkMatch[2]!, 10);
      result.push({
        index,
        kind: "hunk",
        raw,
        text: raw,
        prefix: "",
        oldLine: null,
        newLine: null,
        commentable: false,
        hunkIndex
      });
      continue;
    }

    if (
      raw.startsWith("diff --git ")
      || raw.startsWith("index ")
      || raw.startsWith("--- ")
      || raw.startsWith("+++ ")
      || raw.startsWith("new file mode ")
      || raw.startsWith("deleted file mode ")
      || raw.startsWith("similarity index ")
      || raw.startsWith("rename from ")
      || raw.startsWith("rename to ")
      || raw.startsWith("\\ No newline")
    ) {
      result.push({
        index,
        kind: "meta",
        raw,
        text: raw,
        prefix: "",
        oldLine: null,
        newLine: null,
        commentable: false,
        hunkIndex
      });
      continue;
    }

    if (raw.startsWith("+")) {
      const currentNew = newLine;
      newLine += 1;
      result.push({
        index,
        kind: "add",
        raw,
        text: raw.slice(1),
        prefix: "+",
        oldLine: null,
        newLine: currentNew,
        commentable: true,
        anchorLine: currentNew,
        anchorSide: "new",
        hunkIndex: Math.max(0, hunkIndex)
      });
      continue;
    }

    if (raw.startsWith("-")) {
      const currentOld = oldLine;
      oldLine += 1;
      result.push({
        index,
        kind: "remove",
        raw,
        text: raw.slice(1),
        prefix: "-",
        oldLine: currentOld,
        newLine: null,
        commentable: true,
        anchorLine: currentOld,
        anchorSide: "old",
        hunkIndex: Math.max(0, hunkIndex)
      });
      continue;
    }

    // 末尾空行在没有 hunk 头的纯文本场景下通常只是 split 产生的尾巴；若已有 hunk，也视为不可批注占位。
    if (raw === "" && index === rawLines.length - 1) {
      continue;
    }

    const currentOld = oldLine;
    const currentNew = newLine;
    oldLine += 1;
    newLine += 1;
    const text = raw.startsWith(" ") ? raw.slice(1) : raw;
    result.push({
      index,
      kind: "context",
      raw,
      text,
      prefix: " ",
      oldLine: currentOld,
      newLine: currentNew,
      commentable: true,
      anchorLine: currentNew,
      anchorSide: "new",
      hunkIndex: Math.max(0, hunkIndex)
    });
  }

  return result;
}

/** 格式化 Diff 锚点标签，例如 `AuthGuard.tsx:L46` 或 `AuthGuard.tsx:旧L18–L20`。 */
export function formatDiffAnchor(source: string, lineStart: number, lineEnd: number, side: "new" | "old"): string {
  const name = baseName(source) || "变更";
  const start = Math.min(lineStart, lineEnd);
  const end = Math.max(lineStart, lineEnd);
  const prefix = side === "old" ? "旧L" : "L";
  return start === end ? `${name}:${prefix}${start}` : `${name}:${prefix}${start}–L${end}`;
}

/** 格式化文档/代码选区锚点标签。 */
export function formatSelectionAnchor(source: string): string {
  const name = baseName(source) || "预览内容";
  return truncatePreviewText(`${name} · 选区`, 80);
}

/** 格式化内置浏览器元素/划词锚点标签。 */
export function formatBrowserAnchor(url: string, selector?: string): string {
  if (selector && selector.trim()) {
    return truncatePreviewText(selector.trim(), 80);
  }
  try {
    const parsed = new URL(url);
    const label = `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}` || url;
    return truncatePreviewText(`${label} · 划词`, 80);
  } catch {
    return truncatePreviewText(`${url.trim() || "浏览器"} · 划词`, 80);
  }
}

/** 提取指定 hunk、侧别与行号范围内的代码摘录（最多 6 行 / 400 字符）。 */
export function extractDiffRangeExcerpt(
  lines: readonly ParsedDiffLine[],
  hunkIndex: number,
  side: "new" | "old",
  startLine: number,
  endLine: number
): string {
  const lo = Math.min(startLine, endLine);
  const hi = Math.max(startLine, endLine);
  const picked = lines
    .filter((line) => {
      if (!line.commentable || line.hunkIndex !== hunkIndex) return false;
      if (side === "old") {
        return line.kind === "remove" && line.oldLine !== null && line.oldLine >= lo && line.oldLine <= hi;
      }
      return line.kind !== "remove" && line.newLine !== null && line.newLine >= lo && line.newLine <= hi;
    })
    .slice(0, MAX_EXCERPT_LINES)
    .map((line) => line.text.trimEnd());
  return truncatePreviewText(picked.join("\n").trim(), MAX_DIFF_EXCERPT_LENGTH);
}

function formatLocationBadge(annotation: ReviewAnnotation): string {
  if (annotation.kind === "diff" && annotation.lineStart !== undefined) {
    const start = Math.min(annotation.lineStart, annotation.lineEnd ?? annotation.lineStart);
    const end = Math.max(annotation.lineStart, annotation.lineEnd ?? annotation.lineStart);
    const prefix = annotation.lineSide === "old" ? "旧L" : "L";
    return start === end ? `${prefix}${start}` : `${prefix}${start}–L${end}`;
  }
  if (annotation.kind === "browser-element") {
    const target = annotation.selector?.trim() || annotation.elementDescription?.trim() || annotation.anchor;
    return `页面元素 \`${target}\``;
  }
  if (annotation.kind === "browser-selection") {
    return "网页选区";
  }
  return "选区批注";
}

function formatExcerptMarkdown(annotation: ReviewAnnotation): string[] {
  const raw = annotation.excerpt?.trim();
  if (!raw) return [];
  const clipped = truncatePreviewText(raw, MAX_PROMPT_EXCERPT_LENGTH);
  const isMultiline = clipped.includes("\n");
  if (!isMultiline && clipped.length <= 120 && !clipped.includes("`")) {
    return [`   > \`${clipped}\``];
  }
  const lang = annotation.kind === "diff" ? inferFenceLanguage(annotation.source) : "text";
  const fence = clipped.includes("```") ? "````" : "```";
  const indented = clipped.split("\n").map((line) => `   ${line}`);
  return [`   ${fence}${lang}`, ...indented, `   ${fence}`];
}

/** 将一批审阅批注编译为结构化 Markdown 返工指令；空列表返回 undefined。 */
export function compileReviewAnnotationsPrompt(annotations: readonly ReviewAnnotation[]): string | undefined {
  if (annotations.length === 0) return undefined;

  const grouped = new Map<string, ReviewAnnotation[]>();
  for (const annotation of annotations) {
    const key = truncatePreviewText(annotation.source.trim(), MAX_PREVIEW_SOURCE_LENGTH) || "预览内容";
    const bucket = grouped.get(key);
    if (bucket) bucket.push(annotation);
    else grouped.set(key, [annotation]);
  }

  const lines: string[] = [
    `请按以下 ${annotations.length} 条审阅批注逐项修改，完成后简述每处改动：`,
    ""
  ];

  let order = 1;
  for (const [source, items] of grouped.entries()) {
    lines.push(`### ${source}`);
    for (const item of items) {
      const note = truncatePreviewText(item.note.trim(), MAX_PREVIEW_FEEDBACK_LENGTH);
      const location = formatLocationBadge(item);
      lines.push(`${order}. **[${location}]** ${note}`);
      lines.push(...formatExcerptMarkdown(item));
      order += 1;
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}
