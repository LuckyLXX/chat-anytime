import hljs from "highlight.js/lib/common";
import {
  AlertTriangle,
  Check,
  Copy,
  FileCode2,
  LoaderCircle,
  Maximize2,
  Minimize2,
  PanelRight,
  PictureInPicture2,
  RefreshCw,
  Replace,
  Save,
  Search,
  WrapText,
  X
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from "react";
import { createPortal } from "react-dom";
import { guessCodeLanguage, hasOverlongCodeLine, resolveCodeLanguage } from "../lib/code-language";
import { useOverlayLayer } from "../lib/overlay-layers";

/** 超过该字符数或存在超长单行时自动降级纯文本渲染，避免大文件编辑卡顿主线程。 */
const HIGHLIGHT_MAX_CHARS = 120_000;
const HIGHLIGHT_MAX_LINE_CHARS = 4_000;

export interface SshFileEditorModalProps {
  terminalId: string;
  hostName?: string;
  remotePath: string;
  /** 切到「贴靠右侧」模式时挂载的容器（SSH 控制台根 DOM，不遮挡左侧 AI 对话）。 */
  dockContainer?: HTMLElement | null;
  onSaved?(): void;
  onClose(): void;
}

interface LoadedMeta {
  size: number;
  mtimeMs: number;
  permissions?: string;
}

interface ConflictInfo {
  remoteSize: number;
  remoteMtimeMs: number;
}

const LANGUAGE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "text", label: "纯文本" },
  { value: "nginx", label: "Nginx" },
  { value: "yaml", label: "YAML" },
  { value: "json", label: "JSON" },
  { value: "bash", label: "Shell" },
  { value: "properties", label: ".env / Properties" },
  { value: "ini", label: "INI / TOML / Unit" },
  { value: "dockerfile", label: "Dockerfile" },
  { value: "python", label: "Python" },
  { value: "javascript", label: "JavaScript" },
  { value: "typescript", label: "TypeScript" },
  { value: "xml", label: "HTML / XML" },
  { value: "css", label: "CSS" },
  { value: "sql", label: "SQL" },
  { value: "markdown", label: "Markdown" },
  { value: "go", label: "Go" },
  { value: "rust", label: "Rust" },
  { value: "java", label: "Java" },
  { value: "c", label: "C" },
  { value: "cpp", label: "C++" },
  { value: "php", label: "PHP" },
  { value: "ruby", label: "Ruby" },
  { value: "powershell", label: "PowerShell" },
  { value: "dos", label: "Batch" },
  { value: "http", label: "HTTP" },
  { value: "diff", label: "Diff" }
];

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  nginx: "nginx",
  yml: "yaml",
  yaml: "yaml",
  json: "json",
  jsonc: "json",
  json5: "json",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ksh: "bash",
  env: "properties",
  properties: "properties",
  ini: "ini",
  cfg: "ini",
  toml: "ini",
  service: "ini",
  socket: "ini",
  timer: "ini",
  mount: "ini",
  target: "ini",
  py: "python",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  xml: "xml",
  html: "xml",
  htm: "xml",
  svg: "xml",
  vue: "xml",
  css: "css",
  scss: "css",
  less: "css",
  sql: "sql",
  md: "markdown",
  markdown: "markdown",
  go: "go",
  rs: "rust",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  php: "php",
  rb: "ruby",
  ps1: "powershell",
  bat: "dos",
  cmd: "dos",
  http: "http",
  diff: "diff",
  patch: "diff"
};

/** 按远端文件名与内容推断语法高亮语言（仅使用已注册语言，不误猜）。 */
export function inferEditorLanguage(remotePath: string, content?: string): string {
  const name = (remotePath.split("/").pop() ?? "").toLowerCase();
  if (!name) return "text";
  if (name === "dockerfile" || name.startsWith("dockerfile.") || name === "containerfile") return "dockerfile";
  if (name === "nginx.conf") return "nginx";
  if (name === ".env" || name.startsWith(".env.")) return "properties";
  if (name === "hosts" || name === "resolv.conf" || name === "fstab") return "ini";
  if (name === ".bashrc" || name === ".zshrc" || name === ".profile" || name === ".bash_profile") return "bash";

  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1);
    if (ext === "conf") {
      if (content && /^\s*(?:server|upstream|location|http|events)\s*\{|\bproxy_pass\b/mu.test(content)) {
        return "nginx";
      }
      return "ini";
    }
    const mapped = EXTENSION_LANGUAGE_MAP[ext];
    if (mapped && resolveCodeLanguage(mapped)) return mapped;
  }

  if (content) {
    const guessed = guessCodeLanguage(content);
    if (guessed && resolveCodeLanguage(guessed)) return guessed;
  }
  return "text";
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;");
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[index]}`;
}

function formatClockTime(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function countOccurrences(haystack: string, needle: string, matchCase: boolean): number {
  if (!needle) return 0;
  const source = matchCase ? haystack : haystack.toLowerCase();
  const query = matchCase ? needle : needle.toLowerCase();
  let count = 0;
  let index = 0;
  while (true) {
    const found = source.indexOf(query, index);
    if (found < 0) break;
    count += 1;
    index = found + query.length;
  }
  return count;
}

export function SshFileEditorModal({
  terminalId,
  hostName,
  remotePath,
  dockContainer,
  onSaved,
  onClose
}: SshFileEditorModalProps): ReactNode {
  const [viewMode, setViewMode] = useState<"modal" | "dock">("modal");
  const [maximized, setMaximized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [eol, setEol] = useState<"lf" | "crlf">("lf");
  const [savedEol, setSavedEol] = useState<"lf" | "crlf">("lf");
  const [meta, setMeta] = useState<LoadedMeta>({ size: 0, mtimeMs: 0 });
  const [language, setLanguage] = useState("text");
  const [wrap, setWrap] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [savedAt, setSavedAt] = useState<string | undefined>(undefined);
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1, selected: 0 });

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [matchCase, setMatchCase] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const loadSeqRef = useRef(0);

  // 居中大浮窗覆盖主视口时必须登记 overlay layer，避免内置浏览器原生 WebContentsView 浮在上方。
  useOverlayLayer(viewMode === "modal");

  const fileName = useMemo(() => remotePath.split("/").pop() || remotePath, [remotePath]);
  const dirty = !loading && !loadError && (draft !== savedContent || eol !== savedEol);
  const draftBytes = useMemo(() => new TextEncoder().encode(eol === "crlf" ? draft.replace(/\n/gu, "\r\n") : draft).byteLength, [draft, eol]);
  const lineCount = useMemo(() => {
    let count = 1;
    for (let i = 0; i < draft.length; i += 1) {
      if (draft.charCodeAt(i) === 10) count += 1;
    }
    return count;
  }, [draft]);

  const gutterText = useMemo(() => {
    const lines = new Array<string>(lineCount);
    for (let i = 0; i < lineCount; i += 1) lines[i] = String(i + 1);
    return lines.join("\n");
  }, [lineCount]);

  const highlightedHtml = useMemo(() => {
    if (!draft) return "\n";
    const resolved = language !== "text" ? resolveCodeLanguage(language) : "";
    if (!resolved || draft.length > HIGHLIGHT_MAX_CHARS || hasOverlongCodeLine(draft, HIGHLIGHT_MAX_LINE_CHARS)) {
      return `${escapeHtml(draft)}\n`;
    }
    try {
      return `${hljs.highlight(draft, { language: resolved }).value}\n`;
    } catch {
      return `${escapeHtml(draft)}\n`;
    }
  }, [draft, language]);

  const matchCount = useMemo(() => countOccurrences(draft, findQuery, matchCase), [draft, findQuery, matchCase]);

  const loadFile = useCallback(async (): Promise<void> => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(undefined);
    setSaveError(undefined);
    setConflict(null);
    try {
      const result = await window.piDesktop.ssh({ type: "sftp.read-text", terminalId, path: remotePath });
      if (seq !== loadSeqRef.current) return;
      if (result.kind !== "sftp-text") {
        setLoadError("读取远端文件返回了意外结果");
        return;
      }
      setDraft(result.content);
      setSavedContent(result.content);
      setEol(result.eol);
      setSavedEol(result.eol);
      setMeta({
        size: result.size,
        mtimeMs: result.mtimeMs,
        ...(result.permissions ? { permissions: result.permissions } : {})
      });
      setLanguage(inferEditorLanguage(result.path, result.content));
      setSavedAt(undefined);
      setCursor({ line: 1, col: 1, selected: 0 });
    } catch (error) {
      if (seq !== loadSeqRef.current) return;
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [terminalId, remotePath]);

  useEffect(() => {
    void loadFile();
  }, [loadFile]);

  useEffect(() => {
    if (!loading && !loadError) {
      textareaRef.current?.focus();
    }
  }, [loading, loadError, viewMode]);

  const syncScroll = useCallback((): void => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = textarea.scrollTop;
      highlightRef.current.scrollLeft = textarea.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = textarea.scrollTop;
    }
  }, []);

  const syncCursor = useCallback((): void => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const before = textarea.value.slice(0, start);
    let line = 1;
    let lastNewline = -1;
    for (let i = 0; i < before.length; i += 1) {
      if (before.charCodeAt(i) === 10) {
        line += 1;
        lastNewline = i;
      }
    }
    setCursor({ line, col: start - lastNewline, selected: Math.max(0, end - start) });
  }, []);

  const save = useCallback(async (force = false): Promise<boolean> => {
    if (saving || loading || loadError) return false;
    setSaving(true);
    setSaveError(undefined);
    try {
      const result = await window.piDesktop.ssh({
        type: "sftp.write-text",
        terminalId,
        path: remotePath,
        content: draft,
        eol,
        expectedMtimeMs: meta.mtimeMs,
        expectedSize: meta.size,
        ...(force ? { force: true } : {})
      });
      if (result.kind === "sftp-text-conflict") {
        setConflict({ remoteSize: result.remoteSize, remoteMtimeMs: result.remoteMtimeMs });
        return false;
      }
      if (result.kind !== "sftp-text-saved") {
        setSaveError("保存远端文件返回了意外结果");
        return false;
      }
      setSavedContent(draft);
      setSavedEol(eol);
      setMeta({
        size: result.size,
        mtimeMs: result.mtimeMs,
        ...(result.permissions ? { permissions: result.permissions } : {})
      });
      setConflict(null);
      setSavedAt(formatClockTime(new Date()));
      onSaved?.();
      return true;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setSaving(false);
    }
  }, [saving, loading, loadError, terminalId, remotePath, draft, eol, meta.mtimeMs, meta.size, onSaved]);

  const requestClose = useCallback((): void => {
    if (saving) return;
    if (dirty) {
      setConfirmClose(true);
      return;
    }
    onClose();
  }, [saving, dirty, onClose]);

  const findNext = useCallback((direction: 1 | -1 = 1): void => {
    const textarea = textareaRef.current;
    if (!textarea || !findQuery) return;
    const source = matchCase ? draft : draft.toLowerCase();
    const query = matchCase ? findQuery : findQuery.toLowerCase();
    let idx = -1;
    if (direction === 1) {
      idx = source.indexOf(query, textarea.selectionEnd);
      if (idx < 0) idx = source.indexOf(query, 0);
    } else {
      const searchFrom = Math.max(0, textarea.selectionStart - 1);
      idx = source.lastIndexOf(query, searchFrom);
      if (idx < 0) idx = source.lastIndexOf(query);
    }
    if (idx >= 0) {
      textarea.focus();
      textarea.setSelectionRange(idx, idx + findQuery.length);
      syncCursor();
    }
  }, [draft, findQuery, matchCase, syncCursor]);

  const replaceCurrent = useCallback((): void => {
    const textarea = textareaRef.current;
    if (!textarea || !findQuery) return;
    const selected = draft.slice(textarea.selectionStart, textarea.selectionEnd);
    const matched = matchCase ? selected === findQuery : selected.toLowerCase() === findQuery.toLowerCase();
    if (!matched) {
      findNext(1);
      return;
    }
    const start = textarea.selectionStart;
    const next = draft.slice(0, start) + replaceQuery + draft.slice(textarea.selectionEnd);
    setDraft(next);
    window.setTimeout(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(start + replaceQuery.length, start + replaceQuery.length);
      syncCursor();
      findNext(1);
    }, 0);
  }, [draft, findQuery, replaceQuery, matchCase, findNext, syncCursor]);

  const replaceAll = useCallback((): void => {
    if (!findQuery) return;
    const source = matchCase ? draft : draft.toLowerCase();
    const query = matchCase ? findQuery : findQuery.toLowerCase();
    let result = "";
    let cursorPos = 0;
    let changed = false;
    while (true) {
      const found = source.indexOf(query, cursorPos);
      if (found < 0) {
        result += draft.slice(cursorPos);
        break;
      }
      result += draft.slice(cursorPos, found) + replaceQuery;
      cursorPos = found + findQuery.length;
      changed = true;
    }
    if (changed) setDraft(result);
  }, [draft, findQuery, replaceQuery, matchCase]);

  const onEditorKeyDown = useCallback((event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    const textarea = event.currentTarget;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void save(false);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      setFindOpen(true);
      window.setTimeout(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      }, 0);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "h") {
      event.preventDefault();
      setFindOpen(true);
      window.setTimeout(() => {
        replaceInputRef.current?.focus();
        replaceInputRef.current?.select();
      }, 0);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (confirmClose) {
        setConfirmClose(false);
      } else if (findOpen) {
        setFindOpen(false);
        textarea.focus();
      } else {
        requestClose();
      }
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const value = textarea.value;
      if (start === end && !event.shiftKey) {
        const next = `${value.slice(0, start)}  ${value.slice(end)}`;
        setDraft(next);
        window.setTimeout(() => {
          textarea.setSelectionRange(start + 2, start + 2);
          syncCursor();
        }, 0);
        return;
      }
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const block = value.slice(lineStart, end);
      const lines = block.split("\n");
      let nextBlock: string;
      let startDelta = 0;
      let endDelta = 0;
      if (!event.shiftKey) {
        nextBlock = lines.map((line) => `  ${line}`).join("\n");
        startDelta = 2;
        endDelta = lines.length * 2;
      } else {
        let totalRemoved = 0;
        nextBlock = lines.map((line, index) => {
          let removed = 0;
          if (line.startsWith("  ")) removed = 2;
          else if (line.startsWith("\t") || line.startsWith(" ")) removed = 1;
          if (index === 0) startDelta = -removed;
          totalRemoved += removed;
          return line.slice(removed);
        }).join("\n");
        endDelta = -totalRemoved;
      }
      const next = value.slice(0, lineStart) + nextBlock + value.slice(end);
      setDraft(next);
      window.setTimeout(() => {
        const nextStart = Math.max(lineStart, start + startDelta);
        const nextEnd = Math.max(nextStart, end + endDelta);
        textarea.setSelectionRange(nextStart, nextEnd);
        syncCursor();
      }, 0);
      return;
    }
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const value = textarea.value;
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const currentLine = value.slice(lineStart, start);
      const indentMatch = /^([ \t]+)/u.exec(currentLine);
      if (indentMatch?.[1]) {
        event.preventDefault();
        const insert = `\n${indentMatch[1]}`;
        const next = value.slice(0, start) + insert + value.slice(end);
        setDraft(next);
        window.setTimeout(() => {
          const pos = start + insert.length;
          textarea.setSelectionRange(pos, pos);
          syncCursor();
        }, 0);
      }
    }
  }, [save, confirmClose, findOpen, requestClose, syncCursor]);

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        if (confirmClose) {
          event.preventDefault();
          setConfirmClose(false);
        } else if (loading || loadError) {
          event.preventDefault();
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [confirmClose, loading, loadError, onClose]);

  const copyRemotePath = useCallback((): void => {
    void navigator.clipboard?.writeText(remotePath).then(() => {
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1600);
    }).catch(() => {});
  }, [remotePath]);

  const canDock = Boolean(dockContainer);
  const effectiveMode = viewMode === "dock" && canDock ? "dock" : "modal";

  const editorDialog = (
    <div
      className={`ssh-editor-window ${effectiveMode === "dock" ? "is-docked" : "is-modal"}${effectiveMode === "modal" && maximized ? " is-maximized" : ""}`}
      role="dialog"
      aria-modal={effectiveMode === "modal"}
      aria-label={`编辑远端文件 ${fileName}`}
      onClick={(event) => event.stopPropagation()}
    >
      <header className="ssh-editor-head">
        <div className="ssh-editor-title-wrap">
          <div className="ssh-editor-title-line">
            <FileCode2 size={15} className="ssh-editor-file-icon" aria-hidden="true" />
            <strong className="ssh-editor-filename" title={fileName}>{fileName}</strong>
            {dirty && <span className="ssh-editor-dirty">未保存</span>}
          </div>
          <div className="ssh-editor-path-line">
            {hostName && <span className="ssh-editor-host-pill">{hostName}</span>}
            <button type="button" className="ssh-editor-path-btn" title="点击复制远端完整路径" onClick={copyRemotePath}>
              <span>{remotePath}</span>
              {copiedPath ? <Check size={11} /> : <Copy size={11} />}
            </button>
          </div>
        </div>
        <div className="ssh-editor-tools">
          <button
            type="button"
            className={`ssh-editor-toolbtn${findOpen ? " active" : ""}`}
            title="查找与替换 (Ctrl+F)"
            aria-label="查找与替换"
            disabled={loading || Boolean(loadError)}
            onClick={() => {
              setFindOpen((open) => {
                const next = !open;
                if (next) window.setTimeout(() => findInputRef.current?.focus(), 0);
                return next;
              });
            }}
          >
            <Search size={13} />
          </button>
          <button
            type="button"
            className={`ssh-editor-toolbtn${wrap ? " active" : ""}`}
            title={wrap ? "关闭自动换行" : "开启自动换行"}
            aria-label="自动换行"
            aria-pressed={wrap}
            disabled={loading || Boolean(loadError)}
            onClick={() => setWrap((value) => !value)}
          >
            <WrapText size={13} />
          </button>
          <button
            type="button"
            className="ssh-editor-toolbtn"
            title="从远端重新加载"
            aria-label="重新加载"
            disabled={loading || saving}
            onClick={() => void loadFile()}
          >
            <RefreshCw size={13} className={loading ? "spinning" : undefined} />
          </button>
          {canDock && (
            <button
              type="button"
              className="ssh-editor-toolbtn"
              title={effectiveMode === "modal" ? "贴靠到右侧 SSH 控制台（不遮挡左侧 AI 对话）" : "弹出为居中宽屏浮窗"}
              aria-label={effectiveMode === "modal" ? "贴靠到右侧" : "弹出大窗"}
              onClick={() => setViewMode((current) => (current === "modal" ? "dock" : "modal"))}
            >
              {effectiveMode === "modal" ? <PanelRight size={13} /> : <PictureInPicture2 size={13} />}
            </button>
          )}
          {effectiveMode === "modal" && (
            <button
              type="button"
              className="ssh-editor-toolbtn"
              title={maximized ? "还原窗口大小" : "最大化编辑窗口"}
              aria-label={maximized ? "还原" : "最大化"}
              onClick={() => setMaximized((value) => !value)}
            >
              {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          )}
          <button
            type="button"
            className="primary-button ssh-editor-save-btn"
            title="保存到远端 (Ctrl+S)"
            disabled={loading || Boolean(loadError) || saving || (!dirty && !conflict)}
            onClick={() => void save(false)}
          >
            {saving ? <LoaderCircle size={13} className="spinning" /> : <Save size={13} />}
            <span>{saving ? "保存中…" : "保存"}</span>
          </button>
          <button
            type="button"
            className="ssh-editor-toolbtn"
            title="关闭 (Esc)"
            aria-label="关闭编辑器"
            disabled={saving}
            onClick={requestClose}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {conflict && (
        <div className="ssh-editor-banner warn" role="alert">
          <div className="ssh-editor-banner-text">
            <AlertTriangle size={14} />
            <span>远端文件在打开后已被外部修改（当前大小 {formatByteSize(conflict.remoteSize)}）。继续保存将覆盖远端改动。</span>
          </div>
          <div className="ssh-editor-banner-actions">
            <button type="button" className="secondary-button" disabled={saving} onClick={() => void loadFile()}>放弃并重载远端</button>
            <button type="button" className="danger-button" disabled={saving} onClick={() => void save(true)}>仍覆盖保存</button>
          </div>
        </div>
      )}

      {saveError && (
        <div className="ssh-editor-banner danger" role="alert">
          <div className="ssh-editor-banner-text">
            <AlertTriangle size={14} />
            <span>{saveError}</span>
          </div>
          <button type="button" className="ssh-editor-toolbtn" aria-label="关闭错误提示" onClick={() => setSaveError(undefined)}>
            <X size={12} />
          </button>
        </div>
      )}

      {findOpen && !loading && !loadError && (
        <div className="ssh-editor-find">
          <input
            ref={findInputRef}
            className="ssh-editor-find-input"
            aria-label="查找文本"
            placeholder="查找内容…"
            value={findQuery}
            onChange={(event) => setFindQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                findNext(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape") {
                event.preventDefault();
                setFindOpen(false);
                textareaRef.current?.focus();
              }
            }}
          />
          <button
            type="button"
            className={`ssh-editor-toolbtn ssh-editor-case-btn${matchCase ? " active" : ""}`}
            title="区分大小写"
            aria-label="区分大小写"
            aria-pressed={matchCase}
            onClick={() => setMatchCase((value) => !value)}
          >
            Aa
          </button>
          <span className="ssh-editor-find-count">{findQuery ? `${matchCount} 匹配` : ""}</span>
          <input
            ref={replaceInputRef}
            className="ssh-editor-find-input"
            aria-label="替换为"
            placeholder="替换为…"
            value={replaceQuery}
            onChange={(event) => setReplaceQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setFindOpen(false);
                textareaRef.current?.focus();
              }
            }}
          />
          <button type="button" className="secondary-button ssh-editor-find-btn" disabled={!findQuery || matchCount === 0} onClick={() => findNext(1)}>下一个</button>
          <button type="button" className="secondary-button ssh-editor-find-btn" disabled={!findQuery || matchCount === 0} onClick={replaceCurrent}>替换</button>
          <button type="button" className="secondary-button ssh-editor-find-btn" disabled={!findQuery || matchCount === 0} onClick={replaceAll}>
            <Replace size={12} />全部
          </button>
          <button type="button" className="ssh-editor-toolbtn" aria-label="关闭查找栏" onClick={() => { setFindOpen(false); textareaRef.current?.focus(); }}>
            <X size={12} />
          </button>
        </div>
      )}

      <div className="ssh-editor-body">
        {loading ? (
          <div className="ssh-editor-state">
            <LoaderCircle size={20} className="spinning" />
            <span>正在读取远端文件 {remotePath}…</span>
          </div>
        ) : loadError ? (
          <div className="ssh-editor-state error" role="alert">
            <AlertTriangle size={22} />
            <strong>无法在编辑器中打开该文件</strong>
            <p>{loadError}</p>
            <div className="ssh-editor-state-actions">
              <button type="button" className="secondary-button" onClick={() => void loadFile()}>重试</button>
              <button type="button" className="primary-button" onClick={onClose}>关闭</button>
            </div>
          </div>
        ) : (
          <>
            <div className="ssh-editor-gutter" ref={gutterRef} aria-hidden="true">{gutterText}</div>
            <div className={`ssh-editor-stage${wrap ? " wrap" : ""}`}>
              <pre
                className="ssh-editor-highlight code-block"
                ref={highlightRef}
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: highlightedHtml }}
              />
              <textarea
                ref={textareaRef}
                className="ssh-editor-textarea"
                aria-label={`编辑 ${fileName}`}
                value={draft}
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                onChange={(event) => {
                  setDraft(event.target.value);
                  syncCursor();
                }}
                onScroll={syncScroll}
                onClick={syncCursor}
                onKeyUp={syncCursor}
                onKeyDown={onEditorKeyDown}
              />
            </div>
          </>
        )}
      </div>

      <footer className="ssh-editor-status">
        <select
          className="ssh-editor-lang-select"
          aria-label="语法高亮语言"
          value={language}
          disabled={loading || Boolean(loadError)}
          onChange={(event) => setLanguage(event.target.value)}
        >
          {LANGUAGE_OPTIONS.map((item) => (
            <option key={item.value} value={item.value}>{item.label}</option>
          ))}
        </select>
        <span>Ln {cursor.line}, Col {cursor.col}{cursor.selected > 0 ? ` (${cursor.selected} 选中)` : ""}</span>
        <button
          type="button"
          className="ssh-editor-eol-btn"
          title="默认保留远端原样行尾（Linux 推荐 LF），点击可切换 LF / CRLF"
          disabled={loading || Boolean(loadError)}
          onClick={() => setEol((current) => (current === "lf" ? "crlf" : "lf"))}
        >
          {eol.toUpperCase()}
        </button>
        <span>UTF-8</span>
        {meta.permissions && <span>{meta.permissions}</span>}
        <span>{formatByteSize(draftBytes)}</span>
        <span className="ssh-editor-status-right">
          {savedAt && !dirty && <span className="ssh-editor-saved-pill"><Check size={11} /> 已保存 · {savedAt}</span>}
        </span>
      </footer>

      {confirmClose && (
        <div className="ssh-editor-confirm-mask" onClick={() => setConfirmClose(false)}>
          <div className="permission-dialog ssh-editor-confirm-box" role="alertdialog" aria-modal="true" aria-label="未保存更改确认" onClick={(event) => event.stopPropagation()}>
            <header>
              <div className="risk-icon"><AlertTriangle size={20} /></div>
              <div>
                <h2>文件有未保存的更改</h2>
                <p>「{fileName}」有尚未写回服务器的修改，关闭前是否保存？</p>
              </div>
            </header>
            <footer>
              <button type="button" className="secondary-button" disabled={saving} onClick={() => setConfirmClose(false)}>继续编辑</button>
              <button type="button" className="danger-button" disabled={saving} onClick={onClose}>放弃更改</button>
              <button
                type="button"
                className="primary-button"
                disabled={saving}
                onClick={() => {
                  void save(false).then((ok) => {
                    if (ok) onClose();
                    else setConfirmClose(false);
                  });
                }}
              >
                {saving ? "保存中…" : "保存并关闭"}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );

  if (effectiveMode === "dock" && dockContainer) {
    return createPortal(
      <div className="ssh-editor-dock-host">{editorDialog}</div>,
      dockContainer
    );
  }

  return createPortal(
    <div className="modal-backdrop ssh-editor-backdrop" onClick={requestClose}>
      {editorDialog}
    </div>,
    document.body
  );
}
