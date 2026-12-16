import { Check, Code2, Copy, Expand, Eye, EyeOff, FileCode2, ExternalLink, LoaderCircle, Pause, Play, Sparkles, X } from "lucide-react";
import { isValidElement, memo, useEffect, useId, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
import type { PluggableList } from "unified";
import { fromHtml } from "hast-util-from-html";
import { sanitize } from "hast-util-sanitize";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { Schema } from "hast-util-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
// 只装常用语言（common 子集 36 种）+ 模型真在用的少量小语种（dockerfile/http/nginx/
// properties/dos/powershell，各 ~4KB），而不是 highlight.js 全量 192 种语法：全量包约
// 1MB，直接拖慢首屏解析。语言标注的解析与补齐在 lib/code-language.ts（含别名、
// `<pre class="language-x">` 变体与无标注时的高置信度识别）。
import hljs from "highlight.js/lib/common";
import { guessCodeLanguage, hasOverlongCodeLine, isPlainTextLabel, languageFromClassName, resolveCodeLanguage, splitCodeHighlightChunks } from "../lib/code-language";
import { artifactSandbox, buildArtifactPreviewSource, buildWidgetPreviewSource, buildWidgetThemeCss, DYNAMIC_PREVIEW_ACTIONS, isDynamicArtifact, isFullArtifactDocument, PREVIEW_SIZE_MESSAGE, previewBaseHrefFromFileUrl, WIDGET_ACTION_MESSAGE, WIDGET_THEME_MESSAGE, type Artifact, type DynamicPreviewAction, type WidgetThemeTokens } from "../lib/content";
import { galleryAbsolutePath } from "../../../shared/gallery";
import { alignSegmentHeadings, distributeHeadings, extractMarkdownHeadings, hasMathSyntax, matchHeadings, normalizeMermaidSource, parseRichContent, parseRichContentLocated, type MarkdownHeading, type RichContentSegment } from "../lib/content-pipeline";
import { PREVIEW_WINDOW_MIN_CHARS, planMarkdownBlocks } from "../lib/markdown-blocks";
import { MarkdownBlocks } from "./MarkdownBlocks";
import { useStreamingChunks } from "../lib/streaming-split";
import { resolveMarkdownAssetUrl } from "../lib/workspace-asset";
import { sanitizeRichHtmlTree } from "../lib/html-sanitize";
import { useOverlayLayer } from "../lib/overlay-layers";
import { ImageLightbox } from "./ImageLightbox";

interface RichContentProps {
  children: string;
  streaming?: boolean;
  onOpenArtifact(artifact: Artifact): void;
  onHtmlAction?: (text: string) => void;
  artifactPrefix: string;
  /** 会话工作区绝对路径：气泡/Markdown 里的相对图片地址经 pidesktop-file:// 映射。 */
  workspace?: string;
  /** 当前 markdown 文件的工作区相对路径：预览面板专用，图片走「文件所在目录」优先解析。 */
  markdownPath?: string;
}

interface ThemeTokens extends WidgetThemeTokens {
  key: string;
}

let cachedWidgetRuntimeUrl: Promise<string | undefined> | undefined;
function getWidgetRuntimeUrl(): Promise<string | undefined> {
  if (cachedWidgetRuntimeUrl) return cachedWidgetRuntimeUrl;
  const loader = typeof window !== "undefined" ? window.piDesktop?.widgetRuntimeUrl : undefined;
  if (typeof loader !== "function") return Promise.resolve(undefined);
  cachedWidgetRuntimeUrl = loader().catch(() => undefined);
  return cachedWidgetRuntimeUrl;
}

/** 校验 <pidesktop-embed src="..."> 只允许工作区相对路径的 html/htm/svg 文件。 */
function sanitizeEmbedRelativePath(src: string): string | undefined {
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || /^[a-z][a-z0-9+.-]*:/iu.test(trimmed)) return undefined;
  const pathOnly = trimmed.split(/[?#]/u)[0] ?? "";
  const normalized = pathOnly.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").includes("..")) return undefined;
  if (!/\.(?:html?|svg)$/iu.test(normalized)) return undefined;
  return normalized;
}

type ThemeAnchorRef = { current: HTMLElement | null };

// Mermaid is ~2.5MB unpacked; load it on first use instead of pulling the whole
// diagram engine into the initial renderer bundle. Cached so concurrent
// first-time renders share one dynamic import.
type MermaidApi = typeof import("mermaid").default;
let mermaidLoader: Promise<MermaidApi> | null = null;
function loadMermaid(): Promise<MermaidApi> {
  return mermaidLoader ??= import("mermaid").then((module) => module.default);
}

function resolveThemeSource(anchor: HTMLElement | null): HTMLElement {
  return anchor?.closest<HTMLElement>("[data-theme-effective]") ?? document.documentElement;
}

function readThemeTokens(anchor?: HTMLElement | null): ThemeTokens {
  // SSR/non-DOM guard: react-dom/server renders RichContent without a window,
  // so getComputedStyle/matchMedia are unavailable. Return neutral defaults;
  // the client re-reads real tokens once it mounts.
  if (typeof window === "undefined" || typeof document === "undefined") {
    const fallback: WidgetThemeTokens = {
      dark: false,
      surface: "#ffffff",
      surfaceRaised: "#f7f7f8",
      surfaceMuted: "#f4f4f5",
      border: "#e4e4e7",
      borderStrong: "#d1d1d6",
      text: "#18181b",
      muted: "#63636e",
      accent: "#2563eb",
      accentSoft: "#eff6ff",
      accentText: "#1d4ed8",
      accentBorder: "#bfdbfe",
      codeSurface: "#16181d",
      codeText: "#e6e8ee",
      success: "#059669",
      successSoft: "#ecfdf5",
      successBorder: "#6ee7b7",
      successText: "#047857",
      warning: "#d97706",
      warningSoft: "#fffbeb",
      warningBorder: "#fcd34d",
      warningText: "#b45309",
      danger: "#dc2626",
      dangerSoft: "#fef2f2",
      dangerBorder: "#fca5a5",
      dangerText: "#b91c1c",
      chart1: "#2563eb",
      chart2: "#059669",
      chart3: "#d97706",
      chart4: "#e11d48",
      chart5: "#0891b2",
      chart6: "#7c3aed"
    };
    return { ...fallback, key: JSON.stringify(fallback) };
  }
  const source = resolveThemeSource(anchor ?? null);
  const computed = getComputedStyle(source);
  const value = (name: string, fallback: string): string => computed.getPropertyValue(name).trim() || fallback;
  const selected = source.dataset.theme;
  const effective = source.dataset.themeEffective;
  const dark = effective ? effective === "dark" : selected === "dark" || (selected !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const tokens: WidgetThemeTokens = {
    dark,
    surface: value("--surface", dark ? "#141418" : "#ffffff"),
    surfaceRaised: value("--surface-raised", dark ? "#1b1c22" : "#f7f7f8"),
    surfaceMuted: value("--surface-muted", dark ? "#101114" : "#f4f4f5"),
    border: value("--border", dark ? "#2c2e38" : "#e4e4e7"),
    borderStrong: value("--border-strong", dark ? "#3a3d4a" : "#d1d1d6"),
    text: value("--text", dark ? "#f4f4f6" : "#18181b"),
    muted: value("--text-muted", dark ? "#a1a1aa" : "#63636e"),
    accent: value("--accent", dark ? "#60a5fa" : "#2563eb"),
    accentSoft: value("--accent-soft", dark ? "#172554" : "#eff6ff"),
    accentText: value("--accent-text", dark ? "#93c5fd" : "#1d4ed8"),
    accentBorder: value("--accent-border", dark ? "#284577" : "#bfdbfe"),
    codeSurface: value("--code-surface", "#16181d"),
    codeText: value("--code-text", "#e6e8ee"),
    success: value("--success", dark ? "#34d399" : "#059669"),
    successSoft: value("--success-soft", dark ? "#0f2e24" : "#ecfdf5"),
    successBorder: value("--success-border", dark ? "#10b981" : "#6ee7b7"),
    successText: value("--success-text", dark ? "#6ee7b7" : "#047857"),
    warning: value("--warning", dark ? "#fbbf24" : "#d97706"),
    warningSoft: value("--warning-soft", dark ? "#36260b" : "#fffbeb"),
    warningBorder: value("--warning-border", dark ? "#d97706" : "#fcd34d"),
    warningText: value("--warning-text", dark ? "#fde68a" : "#b45309"),
    danger: value("--danger", dark ? "#fb7185" : "#dc2626"),
    dangerSoft: value("--danger-soft", dark ? "#3b1522" : "#fef2f2"),
    dangerBorder: value("--danger-border", dark ? "#e11d48" : "#fca5a5"),
    dangerText: value("--danger-text", dark ? "#fda4af" : "#b91c1c"),
    chart1: value("--chart-1", dark ? "#60a5fa" : "#2563eb"),
    chart2: value("--chart-2", dark ? "#34d399" : "#059669"),
    chart3: value("--chart-3", dark ? "#fbbf24" : "#d97706"),
    chart4: value("--chart-4", dark ? "#fb7185" : "#e11d48"),
    chart5: value("--chart-5", dark ? "#22d3ee" : "#0891b2"),
    chart6: value("--chart-6", dark ? "#a78bfa" : "#7c3aed")
  };
  return { ...tokens, key: JSON.stringify(tokens) };
}

// Shared observer for the document-level theme. Most RichContent surfaces
// (chat-area Markdown/Mermaid) resolve against documentElement, so without
// sharing each bubble would install its own MutationObserver over <html>/<head>
// and re-read computed styles on every theme tweak — N bubbles → N observers.
// This singleton collapses all document-scoped subscribers onto one observer.
interface DocumentThemeState {
  observer: MutationObserver;
  media: MediaQueryList;
  update: () => void;
  subscribers: Set<(tokens: ThemeTokens) => void>;
}
let documentThemeState: DocumentThemeState | null = null;
let documentThemeTokens: ThemeTokens | null = null;

function subscribeDocumentTheme(onChange: (tokens: ThemeTokens) => void): () => void {
  if (!documentThemeState) {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const subscribers = new Set<(tokens: ThemeTokens) => void>();
    const update = (): void => {
      const next = readThemeTokens();
      if (documentThemeTokens && next.key === documentThemeTokens.key) return;
      documentThemeTokens = next;
      subscribers.forEach((callback) => callback(next));
    };
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-theme-effective", "data-theme-preset", "data-theme-custom"] });
    observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    media.addEventListener("change", update);
    documentThemeTokens = readThemeTokens();
    documentThemeState = { observer, media, update, subscribers };
  }
  const state = documentThemeState;
  state.subscribers.add(onChange);
  return () => {
    state.subscribers.delete(onChange);
    if (state.subscribers.size === 0) {
      state.observer.disconnect();
      state.media.removeEventListener("change", state.update);
      documentThemeState = null;
      documentThemeTokens = null;
    }
  };
}

function useThemeTokens(anchorRef?: ThemeAnchorRef): ThemeTokens {
  const [tokens, setTokens] = useState<ThemeTokens>(() => (
    !anchorRef?.current && documentThemeTokens ? documentThemeTokens : readThemeTokens(anchorRef?.current)
  ));
  useEffect(() => {
    const source = resolveThemeSource(anchorRef?.current ?? null);
    // Document-scoped (the common chat-area case): reuse the shared singleton
    // so hundreds of bubbles share one observer instead of one each.
    if (source === document.documentElement) {
      if (documentThemeTokens) setTokens((current) => current.key === documentThemeTokens!.key ? current : documentThemeTokens!);
      return subscribeDocumentTheme((next) => setTokens((current) => current.key === next.key ? current : next));
    }
    // Preview-scoped (theme picker card): few of these exist, keep a private
    // observer scoped to the preview root.
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (): void => {
      const next = readThemeTokens(anchorRef?.current);
      setTokens((current) => current.key === next.key ? current : next);
    };
    update();
    const observer = new MutationObserver(update);
    const previewRoot = source.closest<HTMLElement>(".theme-preview");
    observer.observe(previewRoot ?? source, { attributes: true, childList: true, characterData: true, subtree: true });
    media.addEventListener("change", update);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", update);
    };
  }, [anchorRef]);
  return tokens;
}

function CopyButton({ text }: { text: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  }
  return (
    <button className="icon-button code-action" type="button" title={copied ? "已复制" : "复制代码"} aria-label={copied ? "已复制" : "复制代码"} onClick={() => void copy()}>
      {copied ? <Check size={15} /> : <Copy size={15} />}
    </button>
  );
}

function RichImage({ src, alt, title, workspace, markdownPath }: { src?: string; alt?: string; title?: string; workspace?: string; markdownPath?: string }): ReactNode {
  const [expanded, setExpanded] = useState(false);
  // 预览面板传 markdownPath（按 md 所在目录 → 工作区根解析）；聊天气泡不传，
  // 行为不变（resolveMarkdownAssetUrl 会回退到 resolveWorkspaceAssetUrl 的
  // 工作区根语义）。
  const resolvedSrc = resolveMarkdownAssetUrl(src, { markdownPath, workspace });

  if (!resolvedSrc) return null;
  return (
    <>
      <button className="rich-image-button" type="button" aria-label={alt ? `放大图片：${alt}` : "放大图片"} onClick={() => setExpanded(true)}>
        <img src={resolvedSrc} alt={alt ?? ""} title={title} loading="lazy" />
      </button>
      <ImageLightbox image={expanded ? { src: resolvedSrc, alt, title } : undefined} onClose={() => setExpanded(false)} />
    </>
  );
}

function RichVideo({ src, poster, title, children, workspace, markdownPath }: { src?: string; poster?: string; title?: string; children?: ReactNode; workspace?: string; markdownPath?: string }): ReactNode {
  // 与 <img> 同一套解析（md 所在目录 → 工作区根 → pidesktop-file://）：气泡里
  // 写工作区相对路径才是模型与用户都自然的写法。
  const resolvedSrc = resolveMarkdownAssetUrl(src, { markdownPath, workspace });
  const resolvedPoster = resolveMarkdownAssetUrl(poster, { markdownPath, workspace });
  if (!resolvedSrc && !children) return null;
  return (
    <video className="rich-media-video" controls preload="metadata" poster={resolvedPoster} title={title}>
      {resolvedSrc && <source src={resolvedSrc} />}
      {children}
    </video>
  );
}

function RichAudio({ src, title, children, workspace, markdownPath }: { src?: string; title?: string; children?: ReactNode; workspace?: string; markdownPath?: string }): ReactNode {
  const resolvedSrc = resolveMarkdownAssetUrl(src, { markdownPath, workspace });
  if (!resolvedSrc && !children) return null;
  return (
    <audio className="rich-media-audio" controls preload="metadata" title={title}>
      {resolvedSrc && <source src={resolvedSrc} />}
      {children}
    </audio>
  );
}

const MermaidBlock = memo(function MermaidBlock({ code, language }: { code: string; language: string }): ReactNode {
  const id = useId().replaceAll(":", "");
  const blockRef = useRef<HTMLDivElement>(null);
  const tokens = useThemeTokens(blockRef);
  const source = normalizeMermaidSource(code, language);
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  // 放大弹窗要登记为全屏弹层：右侧预览面板的内置浏览器是原生 WebContentsView，
  // 浮在所有 DOM 之上，不登记就会被它盖住（见 lib/overlay-layers.ts）。
  useOverlayLayer(expanded);

  useEffect(() => {
    let active = true;
    setError("");
    setSvg("");
    void loadMermaid()
      .then((mermaid) => {
        if (!active) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: tokens.dark ? "dark" : "neutral",
          themeVariables: {
            background: tokens.surface,
            primaryColor: tokens.accentSoft,
            primaryTextColor: tokens.text,
            primaryBorderColor: tokens.accent,
            lineColor: tokens.muted,
            secondaryColor: tokens.surfaceRaised,
            secondaryTextColor: tokens.text,
            tertiaryColor: tokens.surface,
            tertiaryTextColor: tokens.text,
            clusterBkg: tokens.surfaceRaised,
            clusterBorder: tokens.border
          },
          fontFamily: "Inter, Segoe UI, Microsoft YaHei, sans-serif"
        });
        return mermaid.render(`mermaid-${id}`, source);
      })
      .then((result) => {
        if (active && result) setSvg(result.svg);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
    };
  }, [source, id, tokens.key]);

  useEffect(() => {
    if (!expanded) return;
    function close(event: KeyboardEvent): void {
      if (event.key === "Escape") setExpanded(false);
    }
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [expanded]);

  if (error) {
    return (
      <details className="render-error mermaid-error">
        <summary>Mermaid 渲染失败，查看源码</summary>
        <pre>{code}\n\n{error}</pre>
      </details>
    );
  }
  return (
    <>
      <div className="mermaid-block" data-mermaid-language={language} ref={blockRef}>
         <div className="mermaid-toolbar"><span>{language === "mermaid" ? "Mermaid" : language}</span><div className="mermaid-actions"><CopyButton text={source} /><button className="icon-button" type="button" title="放大图表" aria-label="放大图表" onClick={() => setExpanded(true)}><Expand size={15} /></button></div></div>
         <button type="button" className="mermaid-canvas" aria-label="放大 Mermaid 图表" aria-busy={!svg} onClick={() => setExpanded(true)} dangerouslySetInnerHTML={{ __html: svg }} />
         <details className="mermaid-source"><summary>查看源码</summary><pre><code>{source}</code></pre></details>
      </div>
      {expanded && createPortal(
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setExpanded(false)}>
          <div className="diagram-modal" role="dialog" aria-modal="true" aria-label="放大的 Mermaid 图表" onMouseDown={(event) => event.stopPropagation()}>
            <button className="icon-button modal-close" type="button" title="关闭图表" aria-label="关闭图表" onClick={() => setExpanded(false)}><X size={17} /></button>
            <div className="expanded-diagram" dangerouslySetInnerHTML={{ __html: svg }} />
          </div>
        </div>,
        document.body
      )}
    </>
  );
});

// 高亮的两个性能陷阱（均有实测数据）：
// ① `hljs.highlightAuto` 要遍历 192 种语法，且有约 600ms 的首次冷启动预热成本——
//    150 行**无语言**围栏代码块实测 703ms，同一段标注 ```text 只要 23ms。仓库里
//    无语言围栏是普遍现象（.zcode/plans、.pi-subagents/artifacts、SKILL.md …），
//    所以无语言/未知语言一律按纯文本输出，不再走 highlightAuto。
// ② 超长代码块（如右侧预览 1000~9500 行的源码/CSS 文件）一次性同步高亮会阻塞主线程
//    100~370ms；改为「首块 250 行同步着色（首屏立即可见）+ 其余分块按帧渐进着色 +
//    单块/单行压缩代码防回溯保护」，兼顾完整高亮与 60fps 流畅度。
const CODE_HIGHLIGHT_SYNC_MAX_LINES = 800;
const CODE_HIGHLIGHT_SYNC_MAX_CHARS = 64_000;
const CODE_HIGHLIGHT_PROGRESSIVE_MAX_CHARS = 1024 * 1024;
const CODE_HIGHLIGHT_CHUNK_LINES = 250;
const CODE_HIGHLIGHT_CHUNK_MAX_CHARS = 48_000;
const CODE_HIGHLIGHT_FRAME_BUDGET_MS = 10;
const CODE_HIGHLIGHT_CACHE_LIMIT = 50;
const CODE_HIGHLIGHT_CHUNKED_CACHE_LIMIT = 8;

// ③ 流式期间「还在长大」的代码块不做同步高亮。流式期间 code 每帧都在变，
//    LRU 的 key 含全文 → 每帧必然 miss，于是每个流式帧都要同步重跑一次
//    hljs.highlight：实测 50 行 5.5ms / 200 行 12.9ms / 400 行 24.2ms，20fps 下
//    就是半个核卡在主线程上（真实会话里 assistant 文本 p99 才 3.2K 字符，但
//    ≥2K 字符的回复占了全部字符的 47%，长代码块正是最需要流畅的场景）。
//    修法：超过阈值的块流式期间先按纯文本转义渲染，等它定稿（不再长大）
//    再高亮一次；阈值取得远高于 50 行，短块仍保持实时着色。
const STREAMING_HIGHLIGHT_MAX_LINES = 150;
const STREAMING_HIGHLIGHT_MAX_CHARS = 6000;

/**
 * 高亮结果 LRU 缓存（`language + code` → HTML）。
 * CodeBlock 自身已 memo，但父级内容变化（编辑器保存后刷新、切 tab 再切回）会让
 * 同一个代码块重新高亮；缓存把这些重算变成命中。Map 的插入序即 LRU 序。
 */
const highlightCache = new Map<string, string>();
/** 大文件分块高亮完成后的 LRU 缓存：切走预览标签再切回时 0ms 复用。 */
const chunkedHighlightCache = new Map<string, string[]>();

function escapeCodeHtml(code: string): string {
  return code.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}

/** hast 节点 → 纯文本（`<pre class="language-x"><code>` 只在 pre 上写类名时，取文本重渲染用）。 */
function hastText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const value = (node as { value?: unknown }).value;
  if (typeof value === "string") return value;
  const children = (node as { children?: unknown }).children;
  return Array.isArray(children) ? children.map((child) => hastText(child)).join("") : "";
}

function countCodeLines(code: string): number {
  let count = 1;
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

function highlightCodeSegment(segment: string, resolvedLanguage: string): string {
  if (!resolvedLanguage || !hljs.getLanguage(resolvedLanguage) || segment.length > CODE_HIGHLIGHT_CHUNK_MAX_CHARS || hasOverlongCodeLine(segment)) {
    return escapeCodeHtml(segment);
  }
  return hljs.highlight(segment, { language: resolvedLanguage }).value;
}

function highlightCode(code: string, language: string, streaming = false): string {
  const resolvedLanguage = resolveCodeLanguage(language);
  const lineCount = countCodeLines(code);
  // 无语言 / 语言未知 / 超出同步预算 / 疑似压缩单行：纯文本转义输出（大文件由 CodeBlock 走分块渐进高亮）。
  if (
    !resolvedLanguage
    || !hljs.getLanguage(resolvedLanguage)
    || lineCount > CODE_HIGHLIGHT_SYNC_MAX_LINES
    || code.length > CODE_HIGHLIGHT_SYNC_MAX_CHARS
    || hasOverlongCodeLine(code)
  ) {
    return escapeCodeHtml(code);
  }
  // 流式中的大块：不进 LRU（key 含全文，进了也是纯污染），直接纯文本。
  if (streaming && (lineCount > STREAMING_HIGHLIGHT_MAX_LINES || code.length > STREAMING_HIGHLIGHT_MAX_CHARS)) return escapeCodeHtml(code);
  const key = `${resolvedLanguage}\u0000${code}`;
  const cached = highlightCache.get(key);
  if (cached !== undefined) {
    // 命中：刷新 LRU 位置（删除再插入，保持 Map 尾部为最新）。
    highlightCache.delete(key);
    highlightCache.set(key, cached);
    return cached;
  }
  const value = hljs.highlight(code, { language: resolvedLanguage }).value;
  highlightCache.set(key, value);
  if (highlightCache.size > CODE_HIGHLIGHT_CACHE_LIMIT) {
    const oldest = highlightCache.keys().next();
    if (!oldest.done) highlightCache.delete(oldest.value);
  }
  return value;
}

function putChunkedHighlightCache(key: string, chunks: string[]): void {
  chunkedHighlightCache.delete(key);
  chunkedHighlightCache.set(key, chunks);
  if (chunkedHighlightCache.size > CODE_HIGHLIGHT_CHUNKED_CACHE_LIMIT) {
    const oldest = chunkedHighlightCache.keys().next();
    if (!oldest.done) chunkedHighlightCache.delete(oldest.value);
  }
}

const CodeChunk = memo(function CodeChunk({ html }: { html: string }): ReactNode {
  return <span className="code-chunk" dangerouslySetInnerHTML={{ __html: html }} />;
});

export const CodeBlock = memo(function CodeBlock({ language, code, streaming = false, label }: { language: string; code: string; streaming?: boolean; label?: string }): ReactNode {
  const resolvedLanguage = resolveCodeLanguage(language);
  const lineCount = useMemo(() => countCodeLines(code), [code]);
  const progressive = !streaming
    && Boolean(resolvedLanguage)
    && code.length <= CODE_HIGHLIGHT_PROGRESSIVE_MAX_CHARS
    && (lineCount > CODE_HIGHLIGHT_SYNC_MAX_LINES || code.length > CODE_HIGHLIGHT_SYNC_MAX_CHARS);
  const cacheKey = `${resolvedLanguage}\u0000${code}`;

  // Memoize so streaming code blocks only re-highlight when the code string
  // actually changes, not on every parent re-render.
  const highlighted = useMemo(
    () => (progressive ? "" : highlightCode(code, resolvedLanguage, streaming)),
    [code, resolvedLanguage, streaming, progressive]
  );

  // 大文件分块计划：首块 250 行同步高亮（打开立即可见着色），其余块先转义占位再按帧补齐。
  const initialProgressive = useMemo(() => {
    if (!progressive) return null;
    const cached = chunkedHighlightCache.get(cacheKey);
    if (cached) {
      chunkedHighlightCache.delete(cacheKey);
      chunkedHighlightCache.set(cacheKey, cached);
      return { rawChunks: null as string[] | null, htmlChunks: cached, complete: true };
    }
    const rawChunks = splitCodeHighlightChunks(code, CODE_HIGHLIGHT_CHUNK_LINES);
    const htmlChunks = rawChunks.map((chunk, index) => (
      index === 0 ? highlightCodeSegment(chunk, resolvedLanguage) : escapeCodeHtml(chunk)
    ));
    const complete = rawChunks.length <= 1;
    if (complete) putChunkedHighlightCache(cacheKey, htmlChunks);
    return { rawChunks, htmlChunks, complete };
  }, [progressive, cacheKey, code, resolvedLanguage]);

  const [progressiveState, setProgressiveState] = useState<{ key: string; chunks: string[] } | null>(null);

  useEffect(() => {
    if (!progressive || !initialProgressive || initialProgressive.complete || !initialProgressive.rawChunks) return;
    const rawChunks = initialProgressive.rawChunks;
    const working = initialProgressive.htmlChunks.slice();
    let nextIndex = 1;
    let cancelled = false;
    let frameHandle: number | ReturnType<typeof setTimeout> | null = null;
    const useRaf = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function";

    const scheduleNext = (callback: () => void): void => {
      frameHandle = useRaf ? window.requestAnimationFrame(callback) : setTimeout(callback, 0);
    };

    const step = (): void => {
      if (cancelled) return;
      const started = typeof performance !== "undefined" ? performance.now() : Date.now();
      while (nextIndex < rawChunks.length) {
        working[nextIndex] = highlightCodeSegment(rawChunks[nextIndex]!, resolvedLanguage);
        nextIndex += 1;
        const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
        if (elapsed >= CODE_HIGHLIGHT_FRAME_BUDGET_MS) break;
      }
      const snapshot = working.slice();
      if (nextIndex >= rawChunks.length) {
        putChunkedHighlightCache(cacheKey, snapshot);
        setProgressiveState({ key: cacheKey, chunks: snapshot });
        return;
      }
      setProgressiveState({ key: cacheKey, chunks: snapshot });
      scheduleNext(step);
    };

    scheduleNext(step);
    return () => {
      cancelled = true;
      if (frameHandle !== null) {
        if (useRaf) window.cancelAnimationFrame(frameHandle as number);
        else clearTimeout(frameHandle as ReturnType<typeof setTimeout>);
      }
    };
  }, [progressive, initialProgressive, cacheKey, resolvedLanguage]);

  const renderedChunks = progressive && initialProgressive
    ? (progressiveState?.key === cacheKey ? progressiveState.chunks : initialProgressive.htmlChunks)
    : null;

  // label 与 language 分开：围栏写的是 ```html，高亮走 hljs 的 xml 语法，但工具条
  // 该显示作者写的 html；而 ```env 同理（高亮用 properties）。二者都缺时才是 text。
  return (
    <div className="code-block" data-part="code-block">
      <div className="code-toolbar"><span>{label || language || "text"}</span><div className="code-actions"><CopyButton text={code} /></div></div>
      <pre>
        {renderedChunks ? (
          <code>{renderedChunks.map((chunkHtml, index) => <CodeChunk key={index} html={chunkHtml} />)}</code>
        ) : (
          <code dangerouslySetInnerHTML={{ __html: highlighted }} />
        )}
      </pre>
    </div>
  );
});

function ArtifactCard({ artifact, onOpenArtifact }: { artifact: Artifact; onOpenArtifact(artifact: Artifact): void }): ReactNode {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewPaused, setPreviewPaused] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);
  const previewFrameRef = useRef<HTMLIFrameElement | null>(null);
  const previewObserverRef = useRef<ResizeObserver | undefined>(undefined);
  const dynamic = isDynamicArtifact(artifact);
  const previewSource = useMemo(() => (previewOpen ? buildArtifactPreviewSource(artifact) : undefined), [previewOpen, artifact]);
  const fullPage = isFullArtifactDocument(artifact);

  function postPreviewAction(action: DynamicPreviewAction): void {
    previewFrameRef.current?.contentWindow?.postMessage({ action }, "*");
  }

  useEffect(() => {
    if (!previewOpen) {
      previewObserverRef.current?.disconnect();
      previewObserverRef.current = undefined;
    }
    return () => previewObserverRef.current?.disconnect();
  }, [previewOpen]);

  useEffect(() => {
    if (!dynamic || !previewOpen || typeof IntersectionObserver === "undefined" || !cardRef.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (entry.isIntersecting) {
        postPreviewAction(DYNAMIC_PREVIEW_ACTIONS.resume);
        setPreviewPaused(false);
      } else {
        postPreviewAction(DYNAMIC_PREVIEW_ACTIONS.pause);
        setPreviewPaused(true);
      }
    }, { threshold: 0.01 });
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [dynamic, previewOpen]);

  useEffect(() => {
    if (!previewOpen || typeof window === "undefined") return;
    // 动态/完整页面是 sandbox="allow-scripts"（无 allow-same-origin），宿主读不到
    // contentDocument；监听注入的 previewSizeRuntime 上报的真实内容高度，消除 520px 截断。
    function onSizeMessage(event: MessageEvent): void {
      const iframe = previewFrameRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;
      const data = event.data as { type?: string; height?: unknown } | null;
      if (!data || data.type !== PREVIEW_SIZE_MESSAGE) return;
      const measured = Math.ceil(Number(data.height));
      if (!Number.isFinite(measured) || measured <= 0) return;
      const clamped = Math.min(760, Math.max(220, measured));
      iframe.style.height = `${clamped}px`;
    }
    window.addEventListener("message", onSizeMessage);
    return () => window.removeEventListener("message", onSizeMessage);
  }, [previewOpen]);

  useEffect(() => () => {
    if (dynamic) postPreviewAction(DYNAMIC_PREVIEW_ACTIONS.destroy);
  }, [dynamic]);

  function resizePreviewFrame(iframe: HTMLIFrameElement): void {
    if (fullPage) {
      const viewportHeight = typeof window === "undefined" ? 720 : window.innerHeight || 720;
      iframe.style.height = `${Math.min(720, Math.max(420, Math.round(viewportHeight * 0.62)))}px`;
      return;
    }
    try {
      const frameDocument = iframe.contentDocument;
      const height = Math.max(frameDocument?.body?.scrollHeight ?? 0, frameDocument?.documentElement?.scrollHeight ?? 0, 220);
      iframe.style.height = `${Math.min(height, 720)}px`;
    } catch {
      iframe.style.height = "520px";
    }
  }

  function handlePreviewLoad(event: SyntheticEvent<HTMLIFrameElement>): void {
    const iframe = event.currentTarget;
    previewFrameRef.current = iframe;
    resizePreviewFrame(iframe);
    if (previewPaused) postPreviewAction(DYNAMIC_PREVIEW_ACTIONS.pause);
    previewObserverRef.current?.disconnect();
    if (fullPage || typeof ResizeObserver === "undefined") return;
    try {
      const frameDocument = iframe.contentDocument;
      if (!frameDocument?.body) return;
      const observer = new ResizeObserver(() => resizePreviewFrame(iframe));
      observer.observe(frameDocument.body);
      if (frameDocument.documentElement) observer.observe(frameDocument.documentElement);
      previewObserverRef.current = observer;
    } catch {
      // Sandboxed frames may deny document observation; the load-time height remains valid.
    }
  }

  function togglePreview(): void {
    if (previewOpen) {
      if (dynamic) postPreviewAction(DYNAMIC_PREVIEW_ACTIONS.destroy);
      setPreviewOpen(false);
      setPreviewPaused(false);
      return;
    }
    setPreviewPaused(false);
    setPreviewOpen(true);
  }

  return (
    <article className={`artifact-card${dynamic ? " is-dynamic" : ""}`} ref={cardRef}>
      <header className="artifact-card-header">
        <span><FileCode2 size={15} /><strong>{artifact.title}</strong><small>{artifact.language.toUpperCase()}</small>{dynamic && <small className="artifact-dynamic-badge">动态</small>}</span>
        <div className="artifact-card-actions">
          <button className="secondary-button artifact-open-button" type="button" onClick={togglePreview}>{previewOpen ? <EyeOff size={14} /> : <Eye size={14} />}{previewOpen ? "隐藏预览" : "显示预览"}</button>
          {dynamic && previewOpen && <button className="secondary-button artifact-open-button" type="button" aria-pressed={previewPaused} onClick={() => { postPreviewAction(previewPaused ? DYNAMIC_PREVIEW_ACTIONS.resume : DYNAMIC_PREVIEW_ACTIONS.pause); setPreviewPaused((current) => !current); }}>{previewPaused ? <Play size={14} /> : <Pause size={14} />}{previewPaused ? "继续" : "暂停"}</button>}
          <button className="secondary-button artifact-open-button" type="button" onClick={() => onOpenArtifact(artifact)}><ExternalLink size={14} />打开预览</button>
        </div>
      </header>
      {previewOpen && <div className="artifact-inline-preview"><iframe ref={previewFrameRef} title={`${artifact.title}内嵌预览`} sandbox={artifactSandbox(artifact)} referrerPolicy="no-referrer" srcDoc={previewSource} onLoad={handlePreviewLoad} /></div>}
      <details className="artifact-source">
        <summary><Code2 size={14} />查看源代码</summary>
        <pre><code>{artifact.content}</code></pre>
      </details>
    </article>
  );
}

// SVG 呈现属性按家族分组共享，避免逐标签枚举 drifted out of sync。属性名用
// hast camelCase 形式（fillRule 而非 fill-rule）。
const svgPaintAttributes = ["fill", "stroke", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeOpacity", "fillOpacity", "fillRule", "clipRule", "opacity", "paintOrder", "colorInterpolation", "shapeRendering", "textRendering", "imageRendering", "isolation", "mixBlendMode", "vectorEffect", "markerStart", "markerMid", "markerEnd", "filter", "mask", "clipPath"];
const svgGeometryAttributes = ["x", "y", "dx", "dy", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "points", "d", "transform", "textLength", "lengthAdjust", "pathLength", "rotate", "startOffset", "method", "spacing", "side", "markerWidth", "markerHeight", "markerUnits", "orient", "refX", "refY", "viewBox", "preserveAspectRatio", "patternUnits", "patternContentUnits", "patternTransform", "gradientUnits", "gradientTransform", "spreadMethod", "offset", "clipPathUnits", "filterUnits", "primitiveUnits"];
const svgFontAttributes = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "textAnchor", "dominantBaseline", "alignmentBaseline", "baselineShift", "letterSpacing", "wordSpacing", "textDecoration", "writingMode", "unicodeBidi", "direction"];
const svgFilterAttributes = ["in", "in2", "result", "stdDeviation", "values", "type", "tableValues", "slope", "intercept", "amplitude", "exponent", "k1", "k2", "k3", "k4", "operator", "mode", "scale", "xChannelSelector", "yChannelSelector", "baseFrequency", "numOctaves", "seed", "stitchTiles", "edgeMode", "order", "divisor", "bias", "targetX", "targetY", "preserveAlpha", "azimuth", "elevation", "pointsAtX", "pointsAtY", "pointsAtZ", "specularExponent", "specularConstant", "limitingConeAngle", "surfaceScale", "diffuseConstant", "kernelUnitLength", "floodColor", "floodOpacity", "lightingColor", "colorInterpolationFilters", "href", "xLinkHref"];
const svgAnimateAttributes = ["attributeName", "attributeType", "begin", "dur", "end", "repeatCount", "from", "to", "by", "calcMode", "additive", "accumulate", "restart", "rotate", "path", "keyPoints", "keyTimes", "keySplines"];
const svgPaintAndGeometry = [...svgPaintAttributes, ...svgGeometryAttributes];
const filterPrimitiveTags = ["feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feDiffuseLighting", "feDisplacementMap", "feDistantLight", "feDropShadow", "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR", "feGaussianBlur", "feImage", "feMerge", "feMergeNode", "feMorphology", "feOffset", "fePointLight", "feSpecularLighting", "feSpotLight", "feTile", "feTurbulence"];
const animateTags = ["animate", "animateTransform", "animateMotion", "set"];

/** 气泡/预览里允许的 class 值：只看字符集与长度，不锁具体类名（主题与语法高亮都靠它）。 */
const safeClassName = /^[a-zA-Z0-9_:/.[\]%-]{1,96}$/u;

/** 属性定义数组（hast-util-sanitize 只导出 Schema，元素类型从这里取）。 */
type AttributeDefinitions = NonNullable<Schema["attributes"]>[string];

/** 把 hast-sanitize 默认 schema 里「只放行固定类名」的项换成通用类名规则，其余属性保留。 */
function allowAnyClassName(entries: AttributeDefinitions | null | undefined): AttributeDefinitions {
  const kept = (entries ?? []).filter((entry) => !(Array.isArray(entry) && entry[0] === "className"));
  return [...kept, ["className", safeClassName]];
}

const richSanitizeSchema: Schema = {
  ...defaultSchema,
  // 默认 clobber 防护会把 id 改写成 user-content-*，打断气泡 CSS 的 #id
  // 选择器与 SVG url(#id) 渐变/滤镜/clipPath 引用；id 保留原值（渲染器是
  // 我们自己的 React 代码，不存在依赖 window 命名元素的老脚本可被打乱）。
  clobber: ["ariaDescribedBy", "ariaLabelledBy", "name"],
  // 默认 schema 强制所有 input 变 disabled checkbox（GFM 任务列表语境）；
  // 气泡里的表单控件需要保留原 type。
  required: {},
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    "style",
    "script",
    // 结构/交互标签：默认 schema 全部缺失，标签会被剥掉只留内容——
    // data-send 按钮、Canvas 动画、header/footer 结构样式全靠它们。
    "button",
    "canvas",
    "video",
    "audio",
    "figure",
    "figcaption",
    "header",
    "footer",
    "nav",
    "main",
    "aside",
    "article",
    "address",
    "form",
    "fieldset",
    "label",
    "select",
    "option",
    "optgroup",
    "textarea",
    "progress",
    "meter",
    "dialog",
    "output",
    "mark",
    "time",
    "small",
    "abbr",
    "dfn",
    "wbr",
    // SVG 家族：形状标签原有，这里补齐引用（use）、文本、渐变/滤镜/裁剪/
    // 蒙版容器、动画与图样，复杂 SVG 卡片才不至于被静默剥碎。
    "svg",
    "g",
    "path",
    "circle",
    "ellipse",
    "rect",
    "line",
    "polyline",
    "polygon",
    "defs",
    "linearGradient",
    "radialGradient",
    "stop",
    "filter",
    ...filterPrimitiveTags,
    "mask",
    "clipPath",
    "use",
    "symbol",
    "text",
    "tspan",
    "textPath",
    "marker",
    "pattern",
    "image",
    ...animateTags,
    "title",
    "desc"
  ],
  protocols: {
    ...defaultSchema.protocols,
    src: [...(defaultSchema.protocols?.src ?? []), "data", "file"]
  },
  attributes: {
    ...defaultSchema.attributes,
    // hast-util-sanitize 的默认 schema 给 code / a / h2 / li / ol / ul / section
    // 钉了**各自的固定类名**（code 只放行 /^language-./，h2 只放行 sr-only…），
    // 而 specific 规则优先于 "*" 并且直接短路（不再回落到 "*"）：于是模型写的
    // `class="lang-js"`、气泡里的 `<h2 class="title">` 会被静默剥光。统一换成通用
    // 类名规则，各自其它属性（aria / href / data-footnote-*）保持不动。
    a: allowAnyClassName(defaultSchema.attributes?.a),
    code: allowAnyClassName(defaultSchema.attributes?.code),
    h2: allowAnyClassName(defaultSchema.attributes?.h2),
    li: allowAnyClassName(defaultSchema.attributes?.li),
    ol: allowAnyClassName(defaultSchema.attributes?.ol),
    ul: allowAnyClassName(defaultSchema.attributes?.ul),
    section: allowAnyClassName(defaultSchema.attributes?.section),
    script: ["type", "dataScriptSource"],
    svg: ["viewBox", "width", "height", "xmlns", "role", "ariaLabel", "preserveAspectRatio", "clipPath", "mask", "filter", ...svgPaintAttributes, ...svgGeometryAttributes.filter((name) => name !== "points" && name !== "d"), ...svgFontAttributes],
    g: svgPaintAndGeometry,
    path: [...svgPaintAndGeometry, "d"],
    circle: [...svgPaintAndGeometry, "cx", "cy", "r"],
    ellipse: [...svgPaintAndGeometry, "cx", "cy", "rx", "ry"],
    rect: [...svgPaintAndGeometry, "x", "y", "width", "height", "rx", "ry"],
    line: [...svgPaintAndGeometry, "x1", "y1", "x2", "y2"],
    polyline: svgPaintAndGeometry,
    polygon: svgPaintAndGeometry,
    defs: ["id"],
    linearGradient: ["id", "x1", "y1", "x2", "y2", "gradientUnits", "gradientTransform", "spreadMethod", "href", "xLinkHref"],
    radialGradient: ["id", "cx", "cy", "r", "fx", "fy", "fr", "gradientUnits", "gradientTransform", "spreadMethod", "href", "xLinkHref"],
    stop: ["offset", "stopColor", "stopOpacity"],
    filter: ["id", "x", "y", "width", "height", "filterUnits", "primitiveUnits", "colorInterpolationFilters"],
    mask: ["id", "x", "y", "width", "height", "maskUnits", "maskContentUnits"],
    clipPath: ["id", "clipPathUnits"],
    marker: ["id", ...svgPaintAndGeometry.filter((name) => name !== "width" && name !== "height"), "viewBox", "preserveAspectRatio"],
    pattern: ["id", ...svgGeometryAttributes, "href", "xLinkHref"],
    use: ["id", "href", "xLinkHref", "x", "y", "width", "height", "transform", ...svgPaintAttributes],
    symbol: ["id", "viewBox", "preserveAspectRatio", "x", "y", "width", "height"],
    image: ["id", "href", "xLinkHref", "x", "y", "width", "height", "preserveAspectRatio", "crossOrigin", "decoding"],
    text: [...svgPaintAndGeometry, ...svgFontAttributes, "content"],
    tspan: [...svgPaintAndGeometry, ...svgFontAttributes],
    textPath: [...svgPaintAndGeometry, ...svgFontAttributes, "startOffset", "method", "spacing", "side", "href", "xLinkHref"],
    title: ["id"],
    desc: ["id"],
    video: ["src", "controls", "autoplay", "muted", "loop", "playsInline", "preload", "poster", "width", "height"],
    audio: ["src", "controls", "autoplay", "muted", "loop", "preload"],
    // 默认 schema 的 source 只放 srcSet（GFM 的 <picture> 用法），但 <video> /
    // <audio> 的子 <source> 靠 src 指文件；不放行就只剩一个空 <source/>，
    // 播放器永远没有源。type 让浏览器按 MIME 选源（一个视频多容器时有用）。
    source: ["src", "type", "media", "srcSet"],
    canvas: ["width", "height"],
    input: ["type", "value", "checked", "disabled", "readOnly", "min", "max", "step", "placeholder", "name", "required", "maxLength", "minLength", "pattern", "ariaLabel"],
    button: ["type", "disabled", "name", "value", "form", "formAction"],
    progress: ["max", "value"],
    meter: ["min", "max", "value", "low", "high", "optimum"],
    select: ["multiple", "size", "name", "disabled", "required"],
    option: ["value", "selected", "disabled", "label"],
    optgroup: ["label", "disabled"],
    textarea: ["rows", "cols", "maxLength", "placeholder", "readOnly", "required", "name", "disabled"],
    dialog: ["open"],
    ...Object.fromEntries(filterPrimitiveTags.map((tag) => [tag, [...svgFilterAttributes, ...svgPaintAttributes, ...svgGeometryAttributes]])),
    ...Object.fromEntries(animateTags.map((tag) => [tag, [...svgAnimateAttributes, ...svgPaintAttributes, ...svgGeometryAttributes, "href", "xLinkHref"]])),
    "*": [
      ...(defaultSchema.attributes?.["*"] ?? []),
      ["className", safeClassName],
      ["style", /^[^<>]{0,5000}$/u],
      // hast 把 data-* 属性存为 camelCase 属性名（data-send → dataSend），
      // 白名单必须用 camel key 才放行；toJsxRuntime 传给组件时转回 dashed。
      ["dataSend", /^[^<>]{0,500}$/u],
      ["dataPrompt", /^[^<>]{0,500}$/u],
      ["dataMessage", /^[^<>]{0,500}$/u]
    ]
  }
};

const richUrlTransform: UrlTransform = (url, key) => {
  if ((key === "src" || key === "poster" || key === "xLinkHref") && /^file:\/\//iu.test(url)) return url;
  if (key === "src" && /^data:image\/(?:png|gif|jpe?g|webp);/iu.test(url)) return url;
  return defaultUrlTransform(url);
};

function markdownComponents(artifactIndex: { current: number }, artifactPrefix: string, onOpenArtifact: (artifact: Artifact) => void, dark: boolean, htmlBubble = false, onHtmlAction?: (text: string) => void, workspace?: string, options: { markdownPath?: string; headings?: MarkdownHeading[]; headingByLine?: { current?: Map<number, MarkdownHeading> }; liveTail?: boolean } = {}): Components {
  const { markdownPath, headings, headingByLine } = options;
  // 标题 id 按「段内行号 → 全文大纲条目」的映射注入，不用「按出现顺序计数」：
  // markdownComponents 被 useMemo 缓存，闭包里的计数器会跨渲染持续累加，导致
  // 重渲染后 id 漂移（实测：首次渲染正确、二次渲染后大部分标题 id 变空）。
  // react-markdown 给每个组件传了带 position 的 hast node，行号稳定且唯一。
  // 映射放进 ref（而不是常量）：闭包只看到首次渲染的值，每次渲染刷新 ref.current。
  function headingTag(depth: number): Components["h1"] {
    return ({ children, node, ...rest }) => {
      const Tag = `h${depth}` as "h1";
      // 无大纲（气泡、assistant_html 直渲）时原样透传：h1-h6 本来就是自然标签，
      // 映射后必须把其余属性（class/id/style/data-*）继续交给 DOM，否则气泡里
      // 的 `<h1 class=...>` 会被静默剥掉属性。`node` 是 react-markdown 注入的
      // AST 引用，不能落到 DOM 上。
      if (!headings) return <Tag {...rest}>{children}</Tag>;
      // 按「段内行号 → 全文大纲条目」映射取 id（node.position 是段内行号）。
      const startLine = node?.position?.start?.line;
      const heading = startLine === undefined ? undefined : headingByLine?.current?.get(startLine);
      // 行号对不上（正文内嵌 HTML 自带标题等）时不注 id：宁缺不锚错。
      if (!heading || heading.depth !== depth) return <Tag {...rest}>{children}</Tag>;
      return <Tag {...rest} id={heading.id}>{children}</Tag>;
    };
  }
  function childrenText(value: ReactNode): string {
    if (typeof value === "string" || typeof value === "number") return String(value);
    if (Array.isArray(value)) return value.map((item) => childrenText(item)).join("");
    if (isValidElement(value)) return childrenText((value.props as { children?: ReactNode }).children);
    return "";
  }

  function explicitHtmlAction(props: Record<string, unknown>, children: ReactNode, allowImplicit: boolean): string {
    for (const key of ["data-send", "data-prompt", "data-message"]) {
      const value = props[key];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 500);
    }
    if (allowImplicit) {
      const labelled = [props["aria-label"], props.title].find((value) => typeof value === "string" && value.trim());
      if (typeof labelled === "string") return labelled.trim().slice(0, 500);
      const text = childrenText(children).replace(/\s+/gu, " ").trim();
      if (text) return text.slice(0, 500);
    }
    return "";
  }

  return {
    code(props) {
      const { className, children: codeChildren } = props;
      const rawLanguage = languageFromClassName(className);
      const code = String(codeChildren).replace(/\n$/u, "");
      // 无类名且单行 = 行内代码（`code`），保持原样。
      if (!className && !code.includes("\n")) return <code>{codeChildren}</code>;
      // 语言标注解析：别名（ts/sh/env/ps1…）、`lang-js` / `class="js"` 变体都认；
      // 拿不到已知语言时，按高置信度规则补一个（`$ ` 提示符 → bash、JSON → json …）。
      // 作者明确写了 ```text / ```log 时尊重作者，不猜。
      const language = resolveCodeLanguage(rawLanguage) || (isPlainTextLabel(rawLanguage) ? "" : guessCodeLanguage(code));
      return <CodeBlock language={language} code={code} streaming={options.liveTail === true} label={rawLanguage || language} />;
    },
    pre(props) {
      const { children, node } = props;
      // 块级代码统一在这里渲染成 CodeBlock：
      // ① 不能再套一层 <pre>——`<pre>` 里放 div 属于非法嵌套，气泡里
      //    `.html-bubble pre` 的边框/底色还会把代码卡再框一圈（双重边框/内边距）；
      // ② <pre> 里的 <code> 天然是**块级**代码，哪怕只有一行、哪怕没写类名；
      //    code 覆盖那层只能靠「有类名或多行」猜测，单行围栏会被当行内代码而丢失块样式。
      //    这里已经有 hast 节点（passNode 打开）与全文，判得准。
      const meaningful = (node?.children ?? []).filter((child) => child.type === "element" || (child.type === "text" && String(child.value ?? "").trim() !== ""));
      const codeElement = meaningful.length === 1 && meaningful[0]?.type === "element" && meaningful[0].tagName === "code" ? meaningful[0] : undefined;
      if (codeElement) {
        const source = hastText(codeElement).replace(/\n$/u, "");
        // 语言标注可能写在 <code> 或 <pre> 上（后者是模型手写 HTML 的常见变体）。
        const rawLabel = languageFromClassName(codeElement.properties?.className) || languageFromClassName(node?.properties?.className);
        const language = resolveCodeLanguage(rawLabel) || (isPlainTextLabel(rawLabel) ? "" : guessCodeLanguage(source));
        return <CodeBlock language={language} code={source} streaming={options.liveTail === true} label={rawLabel || language} />;
      }
      return <pre>{children}</pre>;
    },
    a({ href, children: linkChildren }) {
      return <a href={href} target="_blank" rel="noreferrer">{linkChildren}</a>;
    },
    img({ src, alt, title }) {
      return <RichImage src={src} alt={alt} title={title} workspace={workspace} markdownPath={markdownPath} />;
    },
    video({ src, poster, title, children }) {
      return <RichVideo src={src} poster={poster} title={title} workspace={workspace} markdownPath={markdownPath}>{children}</RichVideo>;
    },
    audio({ src, title, children }) {
      return <RichAudio src={src} title={title} workspace={workspace} markdownPath={markdownPath}>{children}</RichAudio>;
    },
    source({ src, type }) {
      // <video><source src="outputs/x.mp4"></video> 这种写法也要能播：子 source
      // 的路径同样做工作区映射（父 RichVideo 只负责自己的 src）。
      const resolvedSrc = resolveMarkdownAssetUrl(src, { markdownPath, workspace });
      return resolvedSrc ? <source src={resolvedSrc} type={type} /> : null;
    },
    input(props) {
      const { node: _node, type, checked, disabled, value, defaultValue, defaultChecked, ...rest } = props as Record<string, unknown>;
      // GFM 任务列表（Markdown 内的 checkbox）保持只读；Div 气泡内的交互控件保留完整交互能力。
      if (!htmlBubble && type === "checkbox") {
        return <input type="checkbox" checked={Boolean(checked)} disabled={Boolean(disabled)} readOnly />;
      }
      return (
        <input
          {...(rest as Record<string, unknown>)}
          type={typeof type === "string" ? type : undefined}
          disabled={Boolean(disabled) || undefined}
          defaultValue={typeof defaultValue === "string" || typeof defaultValue === "number" ? defaultValue : (typeof value === "string" || typeof value === "number" ? value : undefined)}
          defaultChecked={typeof defaultChecked === "boolean" ? defaultChecked : (typeof checked === "boolean" ? checked : undefined)}
        />
      );
    },
    button(props) {
      // passNode 会给每个组件塞一个 `node`（hast 参数），绝不能透到 DOM 上。
      // 只认显式 data-send / data-prompt / data-message：普通按钮留给气泡内脚本交互，
      // 避免点 Tab/计数器按钮时误把按钮文案当消息发出。
      const { children, className, node: _node, ...buttonProps } = props;
      const action = explicitHtmlAction(buttonProps as Record<string, unknown>, children, false);
      const classes = [typeof className === "string" ? className : "", action ? "html-action-button" : ""].filter(Boolean).join(" ");
      return <button {...buttonProps} className={classes || undefined} type="button" onClick={action && onHtmlAction ? () => onHtmlAction(action) : undefined}>{children}</button>;
    },
    h1: headingTag(1),
    h2: headingTag(2),
    h3: headingTag(3),
    h4: headingTag(4),
    h5: headingTag(5),
    h6: headingTag(6),
    // Keep the render contract explicit: complete documents never enter this
    // component; they become sandboxed Artifact previews in parseRichContent.
    html({ children }) {
      return <span data-html-node={dark ? "dark" : "light"}>{children}</span>;
    }
  };
}

function htmlBubbleScopeClass(prefix: string): string {
  let hash = 2166136261;
  for (const character of prefix) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return `html-bubble-scope-${(hash >>> 0).toString(36)}`;
}

interface ScopedBubbleDocument {
  body: HTMLElement;
  documentElement: HTMLElement;
  head: HTMLElement;
  createElement(tagName: string): HTMLElement;
  createElementNS(namespaceURI: string | null, qualifiedName: string): Element;
  createTextNode(value: string): Text;
  querySelector(selector: string): Element | null;
  querySelectorAll(selector: string): NodeListOf<Element>;
  getElementById(id: string): Element | null;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

interface ScopedBubbleWindow {
  document: ScopedBubbleDocument;
  container: HTMLElement;
  devicePixelRatio: number;
  getComputedStyle(element: Element, pseudoElement?: string | null): CSSStyleDeclaration;
  ResizeObserver: typeof ResizeObserver | undefined;
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(id: number): void;
  setTimeout(callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): ReturnType<typeof window.setTimeout>;
  clearTimeout(id: ReturnType<typeof window.setTimeout>): void;
  setInterval(callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): ReturnType<typeof window.setInterval>;
  clearInterval(id: ReturnType<typeof window.setInterval>): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
  dispatchEvent(event: Event): boolean;
}

interface BubbleRuntime {
  destroyed: boolean;
  timers: Set<ReturnType<typeof window.setTimeout>>;
  intervals: Set<ReturnType<typeof window.setInterval>>;
  rafs: Set<number>;
  observers: Set<ResizeObserver>;
  listeners: Array<{ target: EventTarget; type: string; listener: EventListenerOrEventListenerObject; options?: boolean | AddEventListenerOptions }>;
  scopedDocument: ScopedBubbleDocument;
  scopedWindow: ScopedBubbleWindow;
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(id: number): void;
  setTimeout(callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): ReturnType<typeof window.setTimeout>;
  clearTimeout(id: ReturnType<typeof window.setTimeout>): void;
  setInterval(callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): ReturnType<typeof window.setInterval>;
  clearInterval(id: ReturnType<typeof window.setInterval>): void;
}

const BUBBLE_SHADOWED_GLOBALS = [
  "globalThis",
  "self",
  "top",
  "parent",
  "frames",
  "location",
  "history",
  "navigator",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "process",
  "require",
  "open",
  "alert",
  "confirm",
  "prompt"
] as const;

function createBubbleRuntime(scope: HTMLElement): BubbleRuntime {
  const runtimeState = { destroyed: false, timers: new Set<ReturnType<typeof window.setTimeout>>(), intervals: new Set<ReturnType<typeof window.setInterval>>(), rafs: new Set<number>(), observers: new Set<ResizeObserver>(), listeners: [] };
  const runtime = runtimeState as unknown as BubbleRuntime;
  const trackListener = (target: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void => {
    target.addEventListener(type, listener, options);
    runtime.listeners.push({ target, type, listener, options });
  };
  const ScopedResizeObserver = typeof ResizeObserver === "function"
    ? class extends ResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          super((entries, observer) => {
            if (!runtime.destroyed) callback(entries, observer);
          });
          runtime.observers.add(this);
        }
        override disconnect(): void {
          runtime.observers.delete(this);
          super.disconnect();
        }
      }
    : undefined;
  const scopedDocument: ScopedBubbleDocument = {
    body: scope,
    documentElement: scope,
    head: scope,
    createElement: (tagName: string) => document.createElement(tagName),
    createElementNS: (namespaceURI: string | null, qualifiedName: string) => document.createElementNS(namespaceURI, qualifiedName),
    createTextNode: (value: string) => document.createTextNode(value),
    querySelector: (selector: string) => scope.querySelector(selector),
    querySelectorAll: (selector: string) => scope.querySelectorAll(selector),
    getElementById: (id: string) => {
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/[^a-zA-Z0-9_-]/gu, "\\$&");
      return scope.querySelector(`#${escaped}`);
    },
    addEventListener: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => trackListener(scope, type, listener, options),
    removeEventListener: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => scope.removeEventListener(type, listener, options)
  };
  const scopedWindow = {
    document: scopedDocument,
    container: scope,
    devicePixelRatio: typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
    getComputedStyle: (element: Element, pseudoElement?: string | null) => window.getComputedStyle(element, pseudoElement),
    ResizeObserver: ScopedResizeObserver,
    dispatchEvent: (event: Event) => scope.dispatchEvent(event)
  } as ScopedBubbleWindow;
  const requestAnimationFrame = (callback: FrameRequestCallback): number => {
    if (runtime.destroyed) return 0;
    const id = window.requestAnimationFrame((timestamp) => {
      runtime.rafs.delete(id);
      if (!runtime.destroyed) callback(timestamp);
    });
    runtime.rafs.add(id);
    return id;
  };
  const cancelAnimationFrame = (id: number): void => { runtime.rafs.delete(id); window.cancelAnimationFrame(id); };
  const setTimeoutScoped = (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): ReturnType<typeof window.setTimeout> => {
    if (runtime.destroyed) return 0;
    const id = window.setTimeout(() => { runtime.timers.delete(id); if (!runtime.destroyed) callback(...args); }, delay);
    runtime.timers.add(id);
    return id;
  };
  const clearTimeoutScoped = (id: ReturnType<typeof window.setTimeout>): void => { runtime.timers.delete(id); window.clearTimeout(id); };
  const setIntervalScoped = (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): ReturnType<typeof window.setInterval> => {
    if (runtime.destroyed) return 0;
    const id = window.setInterval(() => { if (!runtime.destroyed) callback(...args); }, delay);
    runtime.intervals.add(id);
    return id;
  };
  const clearIntervalScoped = (id: ReturnType<typeof window.setInterval>): void => { runtime.intervals.delete(id); window.clearInterval(id); };
  Object.assign(scopedWindow, { requestAnimationFrame, cancelAnimationFrame, setTimeout: setTimeoutScoped, clearTimeout: clearTimeoutScoped, setInterval: setIntervalScoped, clearInterval: clearIntervalScoped, addEventListener: scopedDocument.addEventListener, removeEventListener: scopedDocument.removeEventListener });
  return Object.assign(runtime, { scopedDocument, scopedWindow, requestAnimationFrame, cancelAnimationFrame, setTimeout: setTimeoutScoped, clearTimeout: clearTimeoutScoped, setInterval: setIntervalScoped, clearInterval: clearIntervalScoped });
}

function destroyBubbleRuntime(runtime: BubbleRuntime | undefined): void {
  if (!runtime || runtime.destroyed) return;
  runtime.destroyed = true;
  runtime.timers.forEach((id) => window.clearTimeout(id));
  runtime.intervals.forEach((id) => window.clearInterval(id));
  runtime.rafs.forEach((id) => window.cancelAnimationFrame(id));
  runtime.observers.forEach((observer) => observer.disconnect());
  runtime.listeners.forEach(({ target, type, listener, options }) => target.removeEventListener(type, listener, options));
  runtime.timers.clear();
  runtime.intervals.clear();
  runtime.rafs.clear();
  runtime.observers.clear();
  runtime.listeners = [];
}

function renderAssistantHtml(content: string, components: Components, scopeSelector: string, allowBubbleScripts: boolean): ReactNode {
  const tree = fromHtml(content, { fragment: true });
  sanitizeRichHtmlTree({ allowStyleTags: true, allowBubbleScripts, scopeSelector })(tree);
  const sanitizedTree = sanitize(tree, richSanitizeSchema);
  return toJsxRuntime(sanitizedTree, {
    Fragment,
    jsx,
    jsxs,
    components,
    ignoreInvalidStyle: true,
    passKeys: true,
    // 把 hast 节点一并交给组件：pre 覆盖要分辨「块级代码 vs 纯文本 <pre>」，
    // 而 children 里只有尚未求值的 <code> 元素，看不到行数/类名。
    passNode: true
  }) as ReactNode;
}

const DynamicHtmlBubble = memo(function DynamicHtmlBubble({ content, closed, streaming, artifactPrefix, onOpenArtifact, onHtmlAction, workspace, markdownPath }: { content: string; closed: boolean; streaming: boolean; artifactPrefix: string; onOpenArtifact(artifact: Artifact): void; onHtmlAction?: (text: string) => void; workspace?: string; markdownPath?: string }): ReactNode {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  const runtimeRef = useRef<BubbleRuntime | undefined>(undefined);
  const sourceKeyRef = useRef("");
  const [scriptError, setScriptError] = useState("");
  const tokens = useThemeTokens(scopeRef);
  const scopeClass = htmlBubbleScopeClass(artifactPrefix);
  const artifactIndex = useRef(0);
  // 传 liveTail: streaming：确保流式未闭合期间气泡内大段代码块走流式高亮限流，
  // 不绕过 STREAMING_HIGHLIGHT_MAX_LINES/CHARS 每 100ms 同步重算 hljs.highlight 并冲刷缓存。
  const components = useMemo(
    () => markdownComponents(artifactIndex, artifactPrefix, onOpenArtifact, tokens.dark, true, onHtmlAction, workspace, { markdownPath, liveTail: streaming }),
    [artifactPrefix, markdownPath, onHtmlAction, onOpenArtifact, streaming, tokens.dark, workspace]
  );
  const scopeSelector = `.${scopeClass}`;
  // 流式未闭合期间照常保留 <style>（消除闭合瞬间无样式→有样式的撕裂跳变），
  // 但不输出脚本节点（allowBubbleScripts = closed），确保半截脚本绝不落入 DOM。
  const renderedContent = useMemo(() => renderAssistantHtml(content, components, scopeSelector, closed), [closed, components, content, scopeSelector]);

  useEffect(() => {
    const scope = scopeRef.current;
    if (!scope || !closed || streaming) return;
    const scripts = Array.from(scope.querySelectorAll<HTMLScriptElement>('script[type="application/x-pidesktop-bubble-script"]'));
    const sourceKey = scripts.map((script) => script.dataset.scriptSource ?? "").join("\n---\n");
    if (!sourceKey || sourceKey === sourceKeyRef.current) return;
    destroyBubbleRuntime(runtimeRef.current);
    sourceKeyRef.current = sourceKey;
    setScriptError("");
    const runtime = createBubbleRuntime(scope);
    runtimeRef.current = runtime;
    const scriptDocument = runtime.scopedDocument;
    const scriptWindow = runtime.scopedWindow;
    const errors: string[] = [];
    for (const script of scripts) {
      const source = script.dataset.scriptSource ?? "";
      try {
        // 用内层块作用域 `{ ... }` 包裹脚本，配合形参遮蔽宿主全局对象：
        // 既阻止未声明直接访问 top/parent/self/localStorage 等，又允许脚本内正常声明
        // `const top = 10` / `function process(x)` 而不触发 SyntaxError。
        const execute = new Function(
          "container",
          "document",
          "window",
          "requestAnimationFrame",
          "cancelAnimationFrame",
          "setTimeout",
          "clearTimeout",
          "setInterval",
          "clearInterval",
          "getComputedStyle",
          "ResizeObserver",
          ...BUBBLE_SHADOWED_GLOBALS,
          `"use strict";\n{\n${source}\n}`
        );
        execute(
          scope,
          scriptDocument,
          scriptWindow,
          runtime.requestAnimationFrame,
          runtime.cancelAnimationFrame,
          runtime.setTimeout,
          runtime.clearTimeout,
          runtime.setInterval,
          runtime.clearInterval,
          scriptWindow.getComputedStyle,
          scriptWindow.ResizeObserver
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(message);
        console.warn("[pidesktop] Div 气泡脚本执行失败", error);
      }
    }
    if (errors.length > 0) setScriptError(errors.join("\n"));
  }, [closed, content, streaming]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || runtime.destroyed) return;
    try {
      runtime.scopedWindow.dispatchEvent(new CustomEvent("themechange", { detail: { dark: tokens.dark } }));
    } catch {
      // 仅通知已监听的动态气泡；忽略环境缺失 CustomEvent 的情况。
    }
  }, [tokens.key, tokens.dark]);

  useEffect(() => () => destroyBubbleRuntime(runtimeRef.current), []);

  return (
    <div ref={scopeRef} className={`html-bubble ${scopeClass}`} data-html-bubble-runtime-key={sourceKeyRef.current || artifactPrefix}>
      {renderedContent}
      {scriptError && (
        <details className="render-error bubble-script-error">
          <summary>气泡交互脚本运行异常（静态内容不受影响）</summary>
          <pre>{scriptError}</pre>
        </details>
      )}
    </div>
  );
});

const MarkdownSurface = memo(function MarkdownSurface({ content, htmlBubble, artifactPrefix, onOpenArtifact, onHtmlAction, workspace, markdownPath, headings, liveTail = false, streaming = false }: { content: string; htmlBubble?: boolean; artifactPrefix: string; onOpenArtifact(artifact: Artifact): void; onHtmlAction?: (text: string) => void; workspace?: string; markdownPath?: string; headings?: MarkdownHeading[]; liveTail?: boolean; streaming?: boolean }): ReactNode {
  const dark = useThemeTokens().dark;
  const artifactIndex = useRef(0);
  // 段内行号 → 全文大纲条目。放在 ref 里并每次渲染刷新：components 被 useMemo 缓存，
  // 闭包不会随 content 变化而重建（重建反而会让 react-markdown 的组件缓存失效）。
  const headingByLine = useRef<Map<number, MarkdownHeading> | undefined>(undefined);
  // MarkdownSurface 已 memo，函数体只在 content/props 变化时执行，直接算即可。
  headingByLine.current = headings ? alignSegmentHeadings(headings, content) : undefined;
  const components = useMemo(
    () => markdownComponents(artifactIndex, artifactPrefix, onOpenArtifact, dark, htmlBubble, onHtmlAction, workspace, { markdownPath, headings, headingByLine, liveTail }),
    [artifactPrefix, dark, headings, htmlBubble, markdownPath, onHtmlAction, onOpenArtifact, workspace, liveTail]
  );
  const scopeClass = htmlBubble ? htmlBubbleScopeClass(artifactPrefix) : "";
  const scopeSelector = scopeClass ? `.${scopeClass}` : "";

  // KaTeX 按需装配：无数学语法时不装 remarkMath/rehypeKatex（318KB 输入实测
  // 省 ~540ms，同时消除中文文档的 `LaTeX-incompatible input` 警告刷屏）。
  // 流式尾部（streaming）强制不装：半个 `$$` 会闪 KaTeX 错误、每帧还要重排公式；
  // 定稿后（richContent 的 streaming 关掉）再一次性上公式——与 dsh 的双语法一致。
  const math = useMemo(() => !streaming && hasMathSyntax(content), [content, streaming]);
  // 插件数组必须 memo 化：每次渲染新建数组会让 react-markdown 内部缓存失效、
  // 整篇重新解析。
  const remarkPlugins = useMemo<PluggableList>(() => (math ? [remarkGfm, remarkMath] : [remarkGfm]), [math]);
  const rehypePlugins = useMemo<PluggableList>(
    () => math
      ? [rehypeRaw, [sanitizeRichHtmlTree, { allowStyleTags: Boolean(htmlBubble), scopeSelector }], [rehypeSanitize, richSanitizeSchema], rehypeKatex]
      : [rehypeRaw, [sanitizeRichHtmlTree, { allowStyleTags: Boolean(htmlBubble), scopeSelector }], [rehypeSanitize, richSanitizeSchema]],
    [htmlBubble, math, scopeSelector]
  );

  return (
    <div className={htmlBubble ? `html-bubble ${scopeClass}` : "markdown-surface"}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={richUrlTransform}>
        {content}
      </ReactMarkdown>
    </div>
  );
});

const WIDGET_MIN_HEIGHT = 80;
const WIDGET_MAX_HEIGHT = 720;

const InlineWidgetCard = memo(function InlineWidgetCard({
  id,
  title,
  content: inlineContent,
  embedSrc,
  closed = true,
  workspace,
  onOpenArtifact,
  onHtmlAction
}: {
  id: string;
  title?: string;
  content?: string;
  embedSrc?: string;
  closed?: boolean;
  workspace?: string;
  onOpenArtifact(artifact: Artifact): void;
  onHtmlAction?: (text: string) => void;
}): ReactNode {
  const cardRef = useRef<HTMLElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const tokens = useThemeTokens(cardRef);
  // 首帧冻结进 srcDoc 的主题快照：后续切主题走 postMessage 热同步，绝不重载 iframe 丢交互状态。
  const initialThemeRef = useRef<WidgetThemeTokens>(tokens);
  const [tailwindUrl, setTailwindUrl] = useState<string | undefined>(undefined);
  const [tailwindResolved, setTailwindResolved] = useState(() => typeof window === "undefined" || typeof window.piDesktop?.widgetRuntimeUrl !== "function");
  const [loadedEmbed, setLoadedEmbed] = useState<{ src: string; content?: string; language: string; baseHref?: string; error?: string } | undefined>(undefined);
  const [frameHeight, setFrameHeight] = useState<number>(200);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (tailwindResolved) return;
    let active = true;
    void getWidgetRuntimeUrl().then((url) => {
      if (!active) return;
      setTailwindUrl(url);
      setTailwindResolved(true);
    });
    return () => { active = false; };
  }, [tailwindResolved]);

  const safeEmbedPath = embedSrc ? sanitizeEmbedRelativePath(embedSrc) : undefined;
  useEffect(() => {
    if (!embedSrc) return;
    if (!safeEmbedPath) {
      setLoadedEmbed({ src: embedSrc, language: "html", error: `无效的微件路径：${embedSrc}（仅允许工作区内的 .html / .svg 相对路径）` });
      return;
    }
    if (!workspace) {
      setLoadedEmbed({ src: embedSrc, language: "html", error: `未打开工作区，无法加载内嵌微件：${safeEmbedPath}` });
      return;
    }
    let active = true;
    void (async () => {
      try {
        const preview = await window.piDesktop.readWorkspaceFile(safeEmbedPath, workspace);
        if (!active) return;
        if (!preview.content || (preview.kind !== "html" && preview.kind !== "svg")) {
          setLoadedEmbed({ src: embedSrc, language: "html", error: `无法预览微件文件：${safeEmbedPath}` });
          return;
        }
        let baseHref: string | undefined;
        try {
          const fileUrl = await window.piDesktop.galleryFileUrl(galleryAbsolutePath(workspace, safeEmbedPath), workspace);
          baseHref = previewBaseHrefFromFileUrl(fileUrl);
        } catch {
          baseHref = undefined;
        }
        if (!active) return;
        setLoadedEmbed({ src: embedSrc, content: preview.content, language: preview.kind, baseHref });
      } catch (reason) {
        if (!active) return;
        const message = reason instanceof Error ? reason.message : String(reason);
        setLoadedEmbed({ src: embedSrc, language: "html", error: `加载微件失败（${safeEmbedPath}）：${message}` });
      }
    })();
    return () => { active = false; };
  }, [embedSrc, safeEmbedPath, workspace]);

  const resolvedContent = embedSrc ? (loadedEmbed?.src === embedSrc ? loadedEmbed.content : undefined) : inlineContent;
  const resolvedLanguage = embedSrc ? (loadedEmbed?.language ?? "html") : (/^\s*<svg\b/iu.test(inlineContent ?? "") ? "svg" : "html");
  const resolvedBaseHref = embedSrc ? loadedEmbed?.baseHref : undefined;
  const embedError = embedSrc && loadedEmbed?.src === embedSrc ? loadedEmbed.error : undefined;
  const displayTitle = title || (safeEmbedPath ? safeEmbedPath.split("/").at(-1) : undefined) || "交互微件";
  const dynamic = Boolean(resolvedContent && isDynamicArtifact({ language: resolvedLanguage, content: resolvedContent }));

  const srcDoc = useMemo(() => {
    if (!closed || !resolvedContent || !tailwindResolved) return undefined;
    return buildWidgetPreviewSource(resolvedContent, {
      theme: initialThemeRef.current,
      tailwindUrl,
      baseHref: resolvedBaseHref,
      language: resolvedLanguage
    });
  }, [closed, resolvedBaseHref, resolvedContent, resolvedLanguage, tailwindResolved, tailwindUrl]);

  // 实时同步宿主主题变更到已挂载的沙箱 iframe（触发微件内 themechange 事件，Canvas/SVG 原地重绘）。
  useEffect(() => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage({ type: WIDGET_THEME_MESSAGE, dark: tokens.dark, css: buildWidgetThemeCss(tokens) }, "*");
    } catch {
      // 忽略尚未就绪的 iframe。
    }
  }, [tokens.key, tokens]);

  // 监听微件上报的自适应高度与受控快捷回复消息（严格校验 event.source 防止串台）。
  useEffect(() => {
    if (typeof window === "undefined") return;
    function onMessage(event: MessageEvent): void {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { type?: string; height?: unknown; text?: unknown } | null;
      if (!data) return;
      if (data.type === PREVIEW_SIZE_MESSAGE) {
        const next = Math.ceil(Number(data.height));
        if (Number.isFinite(next) && next > 0) {
          const clamped = Math.min(WIDGET_MAX_HEIGHT, Math.max(WIDGET_MIN_HEIGHT, next));
          setFrameHeight((current) => Math.abs(current - clamped) < 1 ? current : clamped);
        }
        return;
      }
      if (data.type === WIDGET_ACTION_MESSAGE && typeof data.text === "string" && data.text.trim()) {
        onHtmlAction?.(data.text.trim().slice(0, 500));
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onHtmlAction]);

  // 滚出视口自动暂停 rAF / 动画，卸载时销毁回收。
  useEffect(() => {
    if (!dynamic || !srcDoc || typeof IntersectionObserver === "undefined" || !cardRef.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      const action = entry.isIntersecting ? DYNAMIC_PREVIEW_ACTIONS.resume : DYNAMIC_PREVIEW_ACTIONS.pause;
      frameRef.current?.contentWindow?.postMessage({ action }, "*");
      setPaused(!entry.isIntersecting);
    }, { threshold: 0.01 });
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [dynamic, srcDoc]);

  useEffect(() => () => {
    frameRef.current?.contentWindow?.postMessage({ action: DYNAMIC_PREVIEW_ACTIONS.destroy }, "*");
  }, []);

  function openInPreviewPane(): void {
    if (!resolvedContent) return;
    onOpenArtifact({ id, title: displayTitle, language: resolvedLanguage, content: resolvedContent, dynamic: dynamic || undefined });
  }

  return (
    <article className="inline-widget" data-inline-widget="true" ref={cardRef}>
      <header className="inline-widget-toolbar">
        <span className="inline-widget-title">
          <Sparkles size={13} />
          <span>{displayTitle}</span>
          {safeEmbedPath && <small>{safeEmbedPath}</small>}
        </span>
        {closed && resolvedContent && (
          <div className="inline-widget-actions">
            {dynamic && (
              <button
                className="inline-widget-btn"
                type="button"
                aria-pressed={paused}
                onClick={() => {
                  const next = !paused;
                  frameRef.current?.contentWindow?.postMessage({ action: next ? DYNAMIC_PREVIEW_ACTIONS.pause : DYNAMIC_PREVIEW_ACTIONS.resume }, "*");
                  setPaused(next);
                }}
              >
                {paused ? <Play size={12} /> : <Pause size={12} />}
                {paused ? "继续" : "暂停"}
              </button>
            )}
            <button className="inline-widget-btn" type="button" onClick={openInPreviewPane}>
              <ExternalLink size={12} />
              右侧打开
            </button>
          </div>
        )}
      </header>
      {!closed ? (
        <div className="inline-widget-placeholder">
          <LoaderCircle size={14} className="spinning" />
          <span>正在构建交互微件…</span>
        </div>
      ) : embedError ? (
        <div className="inline-widget-error">{embedError}</div>
      ) : !srcDoc ? (
        <div className="inline-widget-placeholder">
          <LoaderCircle size={14} className="spinning" />
          <span>正在加载微件…</span>
        </div>
      ) : (
        <div className="inline-widget-frame-wrap">
          <iframe
            ref={frameRef}
            className="inline-widget-frame"
            style={{ height: `${frameHeight}px` }}
            title={`${displayTitle}内联微件`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
          />
        </div>
      )}
      {closed && resolvedContent && (
        <details className="inline-widget-source">
          <summary>查看微件源码</summary>
          <pre><code>{resolvedContent}</code></pre>
        </details>
      )}
    </article>
  );
});

function renderSegment(segment: RichContentSegment, index: number, artifactPrefix: string, streaming: boolean, onOpenArtifact: (artifact: Artifact) => void, onHtmlAction?: (text: string) => void, workspace?: string, markdownPath?: string, headings?: MarkdownHeading[], liveTail = false): ReactNode {
  // key 走源码偏移（段缺偏移时回落序号）：内容局部变化时 React 才会 reconcile 而不是
  // 整棵子树重挂载（dsh 的教训：块跨越冻结边界时序号 key 会 remount，DOM 全丢）。
  const segmentKey = segment.start ?? index;
  if (segment.type === "mermaid") return <MermaidBlock key={`mermaid-${segmentKey}`} code={segment.content} language={segment.language} />;
  if (segment.type === "widget") {
    return (
      <InlineWidgetCard
        key={`widget-${segmentKey}`}
        id={`${artifactPrefix}-widget-${segmentKey}`}
        title={segment.title}
        content={segment.content}
        closed={segment.closed !== false}
        workspace={workspace}
        onOpenArtifact={onOpenArtifact}
        onHtmlAction={onHtmlAction}
      />
    );
  }
  if (segment.type === "embed") {
    return (
      <InlineWidgetCard
        key={`embed-${segmentKey}`}
        id={`${artifactPrefix}-embed-${segmentKey}`}
        title={segment.title}
        embedSrc={segment.src}
        closed
        workspace={workspace}
        onOpenArtifact={onOpenArtifact}
        onHtmlAction={onHtmlAction}
      />
    );
  }
  if (segment.type === "artifact") {
    const artifact: Artifact = { ...segment.artifact, id: `${artifactPrefix}-artifact-${segmentKey}` };
    return <ArtifactCard key={`artifact-${segmentKey}`} artifact={artifact} onOpenArtifact={onOpenArtifact} />;
  }
  if (segment.type === "html" && segment.source === "assistant-html") {
    // 统一走 DynamicHtmlBubble（闭合前 closed=false 仅保留 <style> 与 fragment DOM、
    // 剥离 <script> 且不激活脚本），彻底消除流式→定稿的双管线切换撕裂与跳变；
    // 尾部由 useStreamingChunks 的 100ms 节流控频。
    return <DynamicHtmlBubble key={`assistant-html-${segmentKey}`} content={segment.content} closed={segment.closed !== false} streaming={streaming} artifactPrefix={`${artifactPrefix}-${segmentKey}`} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} workspace={workspace} markdownPath={markdownPath} />;
  }
  return <MarkdownSurface key={`${segment.type}-${segmentKey}`} content={segment.content} htmlBubble={segment.type === "html"} artifactPrefix={`${artifactPrefix}-${segmentKey}`} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} workspace={workspace} markdownPath={markdownPath} headings={headings} liveTail={liveTail} streaming={liveTail} />;
}

/**
 * 预览专用渲染入口：先算大纲（纯函数扫源文本），再把大纲交给每个 markdown segment。
 * 各段自己用 `alignSegmentHeadings` 把「段内行号」对到「全文条目」（parseRichContent
 * 可能把正文按围栏/artifact 切成多段），所以每段都能正确注 id，不会因分段而错位。
 */
/**
 * 大文档预览的窗口化落点（2026-11-02）：一个 markdown 段被切成若干块，只有首屏与
 * 滚到附近的块会真正解析/渲染（实测 301KB 文档首屏 52–83ms，整篇 1672ms）。
 */
const WindowedMarkdownSegment = memo(function WindowedMarkdownSegment({ content, headings, artifactPrefix, onOpenArtifact, workspace, markdownPath, onRegisterReveal }: { content: string; headings: MarkdownHeading[]; artifactPrefix: string; onOpenArtifact(artifact: Artifact): void; workspace?: string; markdownPath?: string; onRegisterReveal?(reveal: (heading: MarkdownHeading) => void): void }): ReactNode {
  const blocks = useMemo(() => planMarkdownBlocks(content), [content]);
  const headingsByBlock = useMemo(() => distributeHeadings(headings, blocks), [headings, blocks]);
  return (
    <MarkdownBlocks
      blocks={blocks}
      headingsByBlock={headingsByBlock}
      onRegisterReveal={onRegisterReveal}
      renderBlock={(block, blockHeadings) => (
        <MarkdownSurface
          content={block.text}
          artifactPrefix={`${artifactPrefix}-${block.start}`}
          onOpenArtifact={onOpenArtifact}
          workspace={workspace}
          markdownPath={markdownPath}
          headings={blockHeadings}
        />
      )}
    />
  );
});

export const MarkdownPreviewContent = memo(function MarkdownPreviewContent({ content, headings: providedHeadings, artifactPrefix, onOpenArtifact, workspace, markdownPath, windowed = true, onRegisterReveal }: { content: string; headings?: MarkdownHeading[]; artifactPrefix: string; onOpenArtifact(artifact: Artifact): void; workspace?: string; markdownPath?: string; /** 关掉即退回整篇一次渲染（排查/回滚开关）。 */ windowed?: boolean; onRegisterReveal?(reveal: (heading: MarkdownHeading) => void): void }): ReactNode {
  // 未显式传入时自己算（自包含，单测/其它调用点无需先调纯函数）；
  // 传入时复用（预览块已算过一次，不必重算）。
  const derived = useMemo(() => providedHeadings ?? extractMarkdownHeadings(content), [content, providedHeadings]);
  const headings = providedHeadings ?? derived;
  // located 版本给每个段盖上源码偏移：key 用偏移，内容局部变化不整棵重挂载。
  // 文档模式：预览的是 Markdown 文件，不做聊天气泡的形态识别（见 RichContentParseOptions.document）。
  const segments = useMemo(() => parseRichContentLocated(content, { isStreaming: false, document: true }), [content]);
  // 段序即文档序：按游标给每个 markdown 段切出它负责的大纲条目（同名标题不会锚错）。
  const segmentHeadings = useMemo(() => {
    const bySegment = new Map<number, MarkdownHeading[]>();
    let cursor = 0;
    for (const [index, segment] of segments.entries()) {
      if (segment.type !== "markdown") continue;
      const take = matchHeadings(headings, segment.content, cursor);
      cursor = take.next;
      bySegment.set(segment.start ?? index, take.headings);
    }
    return bySegment;
  }, [segments, headings]);
  return (
    <div className="rich-content">
      {segments.map((segment, index) => {
        const segmentKey = segment.start ?? index;
        if (windowed && segment.type === "markdown" && segment.content.length >= PREVIEW_WINDOW_MIN_CHARS) {
          return (
            <WindowedMarkdownSegment
              key={`blocks-${segmentKey}`}
              content={segment.content}
              headings={segmentHeadings.get(segmentKey) ?? []}
              artifactPrefix={`${artifactPrefix}-${segmentKey}`}
              onOpenArtifact={onOpenArtifact}
              workspace={workspace}
              markdownPath={markdownPath}
              onRegisterReveal={onRegisterReveal}
            />
          );
        }
        return renderSegment(segment, index, artifactPrefix, false, onOpenArtifact, undefined, workspace, markdownPath, headings);
      })}
    </div>
  );
});

/**
 * 一个「文本块」的渲染单元：自己解析自己的 markdown。已冻结的块内容永不变化，
 * memo 命中后整块子树被跳过——长回复增量渲染的落点就在这里。
 */
const ChunkSurface = memo(function ChunkSurface({ text, artifactPrefix, streaming, onOpenArtifact, onHtmlAction, workspace, markdownPath }: { text: string; artifactPrefix: string; streaming: boolean; onOpenArtifact: (artifact: Artifact) => void; onHtmlAction?: (text: string) => void; workspace?: string; markdownPath?: string }): ReactNode {
  const segments = useMemo(() => parseRichContent(text, { isStreaming: streaming }), [text, streaming]);
  return (
    <>
      {segments.map((segment, index) => renderSegment(segment, index, artifactPrefix, streaming, onOpenArtifact, onHtmlAction, workspace, markdownPath, undefined, streaming && index === segments.length - 1))}
    </>
  );
});

export const RichContent = memo(function RichContent({ children, streaming, onOpenArtifact, onHtmlAction, artifactPrefix, workspace, markdownPath }: RichContentProps): ReactNode {
  // 长回复增量渲染（见 lib/streaming-split.ts）：已定稿的文本块内容永不变化，
  // 由 memo 化的 ChunkSurface 接管（渲染一次后 React 直接跳过其子树）；每帧只剩
  // 尾部在重渲染，且尾部自身另有 100ms 合帧。未启用分块时 chunks 为空、tail ===
  // children，渲染结果与改动前逐字一致。
  const { chunks, tail } = useStreamingChunks(children, Boolean(streaming));
  return (
    <div className={`rich-content${streaming ? " is-streaming" : ""}`}>
      {chunks.map((chunk, index) => (
        <ChunkSurface key={`chunk-${index}`} text={chunk} artifactPrefix={`${artifactPrefix}-chunk${index}`} streaming={false} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} workspace={workspace} markdownPath={markdownPath} />
      ))}
      <ChunkSurface key="tail" text={tail} artifactPrefix={artifactPrefix} streaming={Boolean(streaming)} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} workspace={workspace} markdownPath={markdownPath} />
    </div>
  );
});
