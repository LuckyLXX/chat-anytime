import {
  AlertCircle,
  Download,
  LoaderCircle,
  Maximize2,
  Moon,
  Paintbrush,
  RefreshCw,
  Sparkles,
  Sun
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { drawioAssetUrl } from "../../../shared/protocol";
import type { EditorSaveStatus } from "./MarkdownEditor";

export const EMPTY_DRAWIO_XML = `<mxfile host="PiDesktop" modified="" agent="PiDesktop" version="24.0.0" type="device"><diagram id="page-1" name="Page-1"><mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>`;

export const DRAWIO_UI_THEMES = ["simple", "kennedy", "sketch", "min"] as const;
export type DrawioUiTheme = (typeof DRAWIO_UI_THEMES)[number];

const DRAWIO_UI_THEME_LABELS: Record<DrawioUiTheme, string> = {
  simple: "简洁",
  kennedy: "经典",
  sketch: "手绘",
  min: "极简"
};

const DRAWIO_DARK_STORAGE_KEY = "pidesktop.drawio-theme";
const DRAWIO_UI_STORAGE_KEY = "pidesktop.drawio-ui";

export interface DrawioInboundEvent {
  event: string;
  xml?: string;
  data?: string;
  format?: string;
  message?: string;
}

export interface DrawioSelectedCell {
  id: string;
  label: string;
  isEdge: boolean;
  source?: string;
  target?: string;
  parent?: string;
}

export interface DrawioSelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DrawioSelectionState {
  cells: DrawioSelectedCell[];
  rect: DrawioSelectionRect | null;
  formatOpen: boolean;
  freehand: boolean;
  popupOpen: boolean;
  pageId: string | null;
  pageName: string | null;
}

export type DrawioBridgeEvent =
  | { event: "pi:bridge-ready"; dark: boolean; formatOpen: boolean }
  | { event: "pi:dark-changed"; dark: boolean }
  | { event: "pi:replaced"; ok: boolean; nonce?: number; xml?: string }
  | ({ event: "pi:selection" } & DrawioSelectionState);

export interface DrawioPreviewProps {
  tabId: string;
  relativePath: string;
  name: string;
  initialContent: string;
  workspace?: string;
  externalConflict?: boolean;
  remoteReload?: { content: string; nonce: number };
  onDirtyChange?(dirty: boolean): void;
  onContentChange?(tabId: string, content: string): void;
  onSaved?(tabId: string, content: string): void;
  onStatusChange?(tabId: string, status: EditorSaveStatus): void;
  onSaveError?(message: string): void;
  onResolveConflict?(choice: "keep-local" | "load-remote"): void;
  /** 选中节点后点击「问 AI」，把精准 cell ID 引用写入聊天输入框。 */
  onAskAi?(prompt: string): void;
}

function readStoredDrawioDark(): boolean {
  try {
    return window.localStorage.getItem(DRAWIO_DARK_STORAGE_KEY) === "dark";
  } catch {
    return false;
  }
}

function storeDrawioDark(dark: boolean): void {
  try {
    window.localStorage.setItem(DRAWIO_DARK_STORAGE_KEY, dark ? "dark" : "light");
  } catch {
    /* ignore */
  }
}

function readStoredDrawioUi(): DrawioUiTheme {
  try {
    const raw = window.localStorage.getItem(DRAWIO_UI_STORAGE_KEY);
    if (raw && (DRAWIO_UI_THEMES as readonly string[]).includes(raw)) {
      return raw as DrawioUiTheme;
    }
  } catch {
    /* ignore */
  }
  return "simple";
}

function storeDrawioUi(ui: DrawioUiTheme): void {
  try {
    window.localStorage.setItem(DRAWIO_UI_STORAGE_KEY, ui);
  } catch {
    /* ignore */
  }
}

export interface DrawioHostDarkTokens {
  surface?: string;
  surfaceRaised?: string;
  border?: string;
  accent?: string;
  text?: string;
}

function readHostDarkTokens(): DrawioHostDarkTokens {
  if (typeof document === "undefined" || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return {};
  }
  // 仅当宿主当前处于暗色模式时才继承宿主色值，避免把亮色宿主变量错误注入到 draw.io 暗色壳层。
  if (document.documentElement.getAttribute("data-theme-effective") !== "dark") {
    return {};
  }
  const style = window.getComputedStyle(document.documentElement);
  const pick = (name: string): string | undefined => {
    const value = style.getPropertyValue(name).trim();
    return value && !/[{};<>]/u.test(value) ? value : undefined;
  };
  return {
    surface: pick("--surface"),
    surfaceRaised: pick("--surface-raised"),
    border: pick("--border"),
    accent: pick("--accent"),
    text: pick("--text")
  };
}

/**
 * 注入 draw.io iframe 内的质感修饰样式（对标 next-ai-draw-io）：
 * - 亮色白纸：柔和桌面灰底 `#f4f5f7` + 白纸卡片立体阴影 + 干净工具栏底边；
 * - 暗色画布：优先继承 CA 当前暗色主题变量，消除 `#1B1D1E` 套娃割裂；
 * - 隐藏无关 GitHub 链接与空顶栏，禁用整页溢出滚动防止页面偏移。
 */
export function buildDrawioThemeCss(hostDarkTokens: DrawioHostDarkTokens = {}): string {
  const darkPanel = hostDarkTokens.surfaceRaised || "#181b20";
  const darkWorkspace = hostDarkTokens.surface || "#12151a";
  const darkBorder = hostDarkTokens.border || "#2b303a";
  const darkText = hostDarkTokens.text || "#d4d8e1";
  const darkAccent = hostDarkTokens.accent || "#3b82f6";

  return [
    "html, body { overflow: clip !important; }",
    ".geEditor { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }",
    ".geSketch > .geToolbarContainer:has(> .geStatus:empty):has(> .geButtonContainer:empty) { display: none !important; }",
    ".geSidebarContainer[style*='width: 0px'] { border: none !important; }",
    "a[href*='github.com/jgraph/drawio'] { display: none !important; }",
    "body:not(.geDarkMode) { --workspace-color: #f4f5f7; --focus-color: #14181d; }",
    "body:not(.geDarkMode) .geDiagramContainer { background-color: #f4f5f7; }",
    "body:not(.geDarkMode) .geBackgroundPage { box-shadow: 0 1px 2px rgba(20, 24, 29, 0.08), 0 12px 32px -12px rgba(20, 24, 29, 0.18) !important; }",
    "body:not(.geDarkMode) .geSimpleMainMenu { border-bottom: 1px solid #e4e7eb !important; box-shadow: none !important; }",
    `body.geDarkMode { --ge-dark-panel-color: ${darkPanel}; --dark-toolbar-color: ${darkPanel}; --dark-header-color: ${darkPanel}; --dark-color: ${darkWorkspace}; --dark-border-color: ${darkBorder}; --dark-text-color: ${darkText}; --dark-focus-color: ${darkAccent}; }`,
    `body.geDarkMode .geDiagramContainer { background-color: ${darkWorkspace}; }`,
    "body.geDarkMode .geBackgroundPage { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35), 0 12px 32px -12px rgba(0, 0, 0, 0.55) !important; }",
    `body.geDarkMode .geSimpleMainMenu { border-bottom: 1px solid ${darkBorder} !important; box-shadow: none !important; }`
  ].join("\n");
}

/** 构造离线 draw.io 嵌入页 URL（经主进程 pidesktop-file://drawio/ 提供，零外网依赖）。 */
export function buildDrawioEmbedUrl(dark: boolean, uiTheme: DrawioUiTheme = "simple"): string {
  const base = drawioAssetUrl("index.html");
  const params = new URLSearchParams({
    embed: "1",
    ui: uiTheme,
    proto: "json",
    spin: "0",
    offline: "1",
    noExitBtn: "1",
    noSaveBtn: "1",
    saveAndExit: "0",
    configure: "1",
    lang: "zh",
    dark: dark ? "1" : "0",
    libraries: "1"
  });
  return `${base}?${params.toString()}`;
}

/** 下发给 draw.io 的初始化配置：明文 XML、保留白纸与网格、不抢聊天框焦点、注入原生质感 CSS。 */
export function buildDrawioConfigurePayload(customCss?: string): Record<string, unknown> {
  return {
    action: "configure",
    config: {
      compressXml: false,
      defaultPageVisible: true,
      defaultGridEnabled: true,
      noAutoFocus: true,
      preserveViewState: true,
      defaultLibraries: "general;flowchart;uml;er;bpmn;arrows2",
      defaultFonts: ["PingFang SC", "Microsoft YaHei", "Segoe UI", "Helvetica", "Arial"],
      customCss: customCss ?? buildDrawioThemeCss()
    }
  };
}

function parseRawObject(raw: unknown): Record<string, unknown> | undefined {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.startsWith("{")) return undefined;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  return parsed as Record<string, unknown>;
}

/** 安全解析来自 draw.io iframe 的标准协议 JSON 消息（忽略无关消息与非对象负载）。 */
export function parseDrawioMessage(raw: unknown): DrawioInboundEvent | undefined {
  const record = parseRawObject(raw);
  if (!record || typeof record.event !== "string" || !record.event) return undefined;
  return {
    event: record.event,
    xml: typeof record.xml === "string" ? record.xml : undefined,
    data: typeof record.data === "string" ? record.data : undefined,
    format: typeof record.format === "string" ? record.format : undefined,
    message: typeof record.message === "string" ? record.message : undefined
  };
}

/** 解析来自 PostConfig 离线桥接脚本的扩展 `pi:*` 事件。 */
export function parseDrawioBridgeEvent(raw: unknown): DrawioBridgeEvent | undefined {
  const record = parseRawObject(raw);
  if (!record || typeof record.event !== "string" || !record.event.startsWith("pi:")) return undefined;
  if (record.event === "pi:bridge-ready") {
    return {
      event: "pi:bridge-ready",
      dark: Boolean(record.dark),
      formatOpen: Boolean(record.formatOpen)
    };
  }
  if (record.event === "pi:dark-changed") {
    return {
      event: "pi:dark-changed",
      dark: Boolean(record.dark)
    };
  }
  if (record.event === "pi:replaced") {
    return {
      event: "pi:replaced",
      ok: Boolean(record.ok),
      nonce: typeof record.nonce === "number" ? record.nonce : undefined,
      xml: typeof record.xml === "string" ? record.xml : undefined
    };
  }
  if (record.event === "pi:selection") {
    const rawCells = Array.isArray(record.cells) ? record.cells : [];
    const cells: DrawioSelectedCell[] = [];
    for (const entry of rawCells) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.id !== "string" || !item.id) continue;
      cells.push({
        id: item.id,
        label: typeof item.label === "string" ? item.label : "",
        isEdge: Boolean(item.isEdge),
        source: typeof item.source === "string" ? item.source : undefined,
        target: typeof item.target === "string" ? item.target : undefined,
        parent: typeof item.parent === "string" ? item.parent : undefined
      });
    }
    const rawRect = record.rect && typeof record.rect === "object" ? (record.rect as Record<string, unknown>) : null;
    const rect: DrawioSelectionRect | null = rawRect
      && typeof rawRect.x === "number"
      && typeof rawRect.y === "number"
      && typeof rawRect.width === "number"
      && typeof rawRect.height === "number"
      ? { x: rawRect.x, y: rawRect.y, width: rawRect.width, height: rawRect.height }
      : null;
    return {
      event: "pi:selection",
      cells,
      rect,
      formatOpen: Boolean(record.formatOpen),
      freehand: Boolean(record.freehand),
      popupOpen: Boolean(record.popupOpen),
      pageId: typeof record.pageId === "string" ? record.pageId : null,
      pageName: typeof record.pageName === "string" ? record.pageName : null
    };
  }
  return undefined;
}

/** 根据原文件名生成导出文件名（如 arch.drawio → arch.drawio.png / arch.drawio.svg）。 */
export function drawioExportFileName(fileName: string, format: "png" | "svg"): string {
  const base = fileName.replace(/\.(?:drawio\.xml|drawio|xml)$/iu, "") || "diagram";
  return `${base}.drawio.${format}`;
}

function triggerDataUrlDownload(dataUrl: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** 抽取 <root> 区间用于比对实质内容：忽略 draw.io 载入后自动改写的 modified/etag/dx/dy 元数据。 */
export function normalizeDrawioXmlForCompare(xml: string): string {
  const roots = xml.match(/<root\b[^>]*>[\s\S]*?<\/root>/gu);
  if (roots && roots.length > 0) {
    return roots.map((r) => r.replace(/\s+/gu, " ").trim()).join("\n");
  }
  return xml.replace(/\s+/gu, " ").trim();
}

function canonicalizeCellTag(raw: string): string {
  return raw.replace(/\s+/gu, " ").replace(/\s*\/>/gu, "/>").trim();
}

function extractCellsById(xml: string): Map<string, string> {
  const map = new Map<string, string>();
  const cellRe = /<(?:object|UserObject)\b[^>]*?\bid=(?:"([^"]+)"|'([^']+)')[^>]*>[\s\S]*?<\/(?:object|UserObject)>|<mxCell\b[^>]*?\bid=(?:"([^"]+)"|'([^']+)')[^>]*(?:\/>|>[\s\S]*?<\/mxCell>)/gu;
  let match: RegExpExecArray | null;
  while ((match = cellRe.exec(xml)) !== null) {
    const id = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (!id || id === "0" || id === "1") continue;
    map.set(id, canonicalizeCellTag(match[0]));
  }
  return map;
}

/** 计算两次 XML 更新之间新增或修改的 cell ID 列表，供 AI 改图后做 3 秒橙金高亮。 */
export function diffDrawioCellIds(prevXml: string, nextXml: string): string[] {
  const prevCells = extractCellsById(prevXml);
  const nextCells = extractCellsById(nextXml);
  const changed: string[] = [];
  for (const [id, content] of nextCells.entries()) {
    if (prevCells.get(id) !== content) {
      changed.push(id);
    }
  }
  return changed;
}

/** 将画布中选中的节点/连线格式化为精准提示词，回填到聊天输入框。 */
export function formatDrawioSelectionPrompt(input: {
  relativePath: string;
  pageName?: string | null;
  cells: readonly DrawioSelectedCell[];
}): string {
  const pageSuffix = input.pageName ? `（当前页：${input.pageName}）` : "";
  const lines = [`针对流程图 \`${input.relativePath}\`${pageSuffix} 中选中的元素：`];
  for (const cell of input.cells.slice(0, 12)) {
    const kind = cell.isEdge ? "连线" : "节点";
    const labelPart = cell.label ? `「${cell.label.slice(0, 60)}」` : "";
    const relationPart = cell.isEdge && (cell.source || cell.target)
      ? `（${cell.source ?? "?"} → ${cell.target ?? "?"}）`
      : cell.parent
        ? `（容器 ${cell.parent}）`
        : "";
    lines.push(`- \`${cell.id}\` ${kind}${labelPart}${relationPart}`);
  }
  if (input.cells.length > 12) {
    lines.push(`- …以及另外 ${input.cells.length - 12} 个选中元素`);
  }
  lines.push("请帮我：");
  return lines.join("\n");
}

const SELECTION_BAR_HEIGHT = 32;
const SELECTION_GAP = 10;
const ROTATION_HANDLE_CLEARANCE = 34;

/** 计算选中节点旁悬浮操作条的位置（避开右上角旋转手柄并钳在可视画布内）。 */
export function computeSelectionAskPosition(
  rect: DrawioSelectionRect,
  stage: { width: number; height: number },
  barWidth: number
): { left: number; top: number } | undefined {
  if (stage.width <= 0 || stage.height <= 0) return undefined;
  if (rect.x + rect.width < 0 || rect.y + rect.height < 0 || rect.x > stage.width || rect.y > stage.height) {
    return undefined;
  }
  const pastHandle = rect.x + rect.width + ROTATION_HANDLE_CLEARANCE;
  const inCanvas = Math.min(Math.max(8, pastHandle), Math.max(8, stage.width - barWidth - 8));
  const above = rect.y - SELECTION_BAR_HEIGHT - SELECTION_GAP;
  const below = rect.y + rect.height + SELECTION_GAP;
  const lowest = Math.max(8, stage.height - SELECTION_BAR_HEIGHT - 56);
  const goesAbove = above > 56 && (inCanvas === pastHandle || below > lowest);
  const top = goesAbove ? above : Math.min(Math.max(8, below), lowest);
  const left = goesAbove && inCanvas !== pastHandle
    ? Math.max(8, Math.min(inCanvas, rect.x + rect.width - barWidth))
    : inCanvas;
  return { left: Math.round(left), top: Math.round(top) };
}

const AUTOSAVE_DEBOUNCE_MS = 600;
const EMPTY_SELECTION: DrawioSelectionState = {
  cells: [],
  rect: null,
  formatOpen: false,
  freehand: false,
  popupOpen: false,
  pageId: null,
  pageName: null
};

export function DrawioPreview({
  tabId,
  relativePath,
  name,
  initialContent,
  workspace,
  externalConflict,
  remoteReload,
  onDirtyChange,
  onContentChange,
  onSaved,
  onStatusChange,
  onSaveError,
  onResolveConflict,
  onAskAi
}: DrawioPreviewProps): ReactNode {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const readyRef = useRef(false);
  const bridgeReadyRef = useRef(false);
  const latestXmlRef = useRef(initialContent);
  const lastLoadedXmlRef = useRef(initialContent);
  const lastSavedXmlRef = useRef(initialContent);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const fitTimerRef = useRef<number | undefined>(undefined);
  const pendingExportFormatRef = useRef<"png" | "svg" | undefined>(undefined);
  const lastReloadNonceRef = useRef<number>(remoteReload?.nonce ?? 0);
  const replaceNonceRef = useRef(0);
  const pendingReplaceRef = useRef<{ nonce: number; xml: string; changedIds: string[] } | undefined>(undefined);
  const stageWidthRef = useRef(0);

  const tabIdRef = useRef(tabId);
  const relativePathRef = useRef(relativePath);
  const workspaceRef = useRef(workspace);
  const nameRef = useRef(name);
  tabIdRef.current = tabId;
  relativePathRef.current = relativePath;
  workspaceRef.current = workspace;
  nameRef.current = name;

  const callbacksRef = useRef({ onDirtyChange, onContentChange, onSaved, onStatusChange, onSaveError, onAskAi });
  callbacksRef.current = { onDirtyChange, onContentChange, onSaved, onStatusChange, onSaveError, onAskAi };

  // 默认亮色白纸（对标原生 draw.io 与 next-ai-draw-io），支持用户一键切换并持久化偏好。
  const [dark, setDark] = useState<boolean>(readStoredDrawioDark);
  const [uiTheme, setUiTheme] = useState<DrawioUiTheme>(readStoredDrawioUi);
  const initialIframeDarkRef = useRef<boolean>(dark);
  const darkRef = useRef<boolean>(dark);
  darkRef.current = dark;

  const [assetStatus, setAssetStatus] = useState<"checking" | "ready" | "missing">("checking");
  const [frameReady, setFrameReady] = useState(false);
  const [saveErrorText, setSaveErrorText] = useState<string | undefined>();
  const [exporting, setExporting] = useState<"png" | "svg" | undefined>();
  const [frameNonce, setFrameNonce] = useState(0);
  const [reloadingDisk, setReloadingDisk] = useState(false);
  const [selection, setSelection] = useState<DrawioSelectionState>(EMPTY_SELECTION);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [lastChangedIds, setLastChangedIds] = useState<string[]>([]);

  // 启动前先探测离线 draw.io 静态资产是否已就绪，缺失时给出明确提示而不是空白/报错 iframe。
  const probeAssets = useCallback(async (): Promise<void> => {
    setAssetStatus("checking");
    try {
      const res = await fetch(drawioAssetUrl("index.html"), { method: "HEAD" });
      setAssetStatus(res.ok ? "ready" : "missing");
    } catch {
      setAssetStatus("ready");
    }
  }, []);

  useEffect(() => {
    void probeAssets();
  }, [probeAssets]);

  const postToEditor = useCallback((payload: Record<string, unknown>): boolean => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return false;
    win.postMessage(JSON.stringify(payload), "*");
    return true;
  }, []);

  const syncInjectedCss = useCallback((): void => {
    if (!bridgeReadyRef.current) return;
    postToEditor({ action: "pi:setCss", css: buildDrawioThemeCss(readHostDarkTokens()) });
  }, [postToEditor]);

  // 宿主主题变化时，仅同步注入到 draw.io 暗色壳层的主题变量，不篡改用户当前的白纸/暗底选择。
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      syncInjectedCss();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme-effective", "data-theme-preset", "data-theme-custom"]
    });
    return () => observer.disconnect();
  }, [syncInjectedCss]);

  // 点击 CA 主界面的其它区域时关闭 draw.io 内部菜单，避免弹层残留。
  useEffect(() => {
    const handlePointerDown = (): void => {
      if (bridgeReadyRef.current) postToEditor({ action: "pi:closeMenus" });
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [postToEditor]);

  // 监听右侧画布容器尺寸变化：刚打开/适配时重新 fit，平时拖动分栏保持画布视觉居中。
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const updateSize = (width: number, height: number): void => {
      const prevWidth = stageWidthRef.current;
      stageWidthRef.current = width;
      setStageSize((cur) => (cur.width === width && cur.height === height ? cur : { width, height }));
      if (!bridgeReadyRef.current || width <= 0) return;
      if (prevWidth > 0 && Math.abs(prevWidth - width) >= 2) {
        postToEditor({ action: "pi:resize", oldWidth: prevWidth, newWidth: width, windowMs: 1500 });
      }
    };
    const rect = stage.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      updateSize(Math.round(rect.width), Math.round(rect.height));
    }
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      updateSize(Math.round(entry.contentRect.width), Math.round(entry.contentRect.height));
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [postToEditor]);

  const persistXml = useCallback(async (xml: string): Promise<void> => {
    callbacksRef.current.onStatusChange?.(tabIdRef.current, "saving");
    setSaveErrorText(undefined);
    try {
      await window.piDesktop.writeWorkspaceFile(relativePathRef.current, xml, workspaceRef.current);
      lastSavedXmlRef.current = xml;
      callbacksRef.current.onDirtyChange?.(false);
      callbacksRef.current.onSaved?.(tabIdRef.current, xml);
      callbacksRef.current.onStatusChange?.(tabIdRef.current, "saved");
    } catch (error) {
      const message = error instanceof Error ? error.message : "保存 draw.io 图表失败";
      setSaveErrorText(message);
      callbacksRef.current.onStatusChange?.(tabIdRef.current, "error");
      callbacksRef.current.onSaveError?.(message);
    }
  }, []);

  const scheduleSave = useCallback((xml: string): void => {
    if (saveTimerRef.current !== undefined) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = undefined;
      void persistXml(xml);
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [persistXml]);

  useEffect(() => () => {
    if (saveTimerRef.current !== undefined) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = undefined;
    }
    if (fitTimerRef.current !== undefined) {
      window.clearTimeout(fitTimerRef.current);
      fitTimerRef.current = undefined;
    }
  }, []);

  // 监听来自 draw.io iframe 的协议事件与离线桥接事件。
  useEffect(() => {
    function handleMessage(event: MessageEvent): void {
      if (iframeRef.current?.contentWindow && event.source !== iframeRef.current.contentWindow) return;

      const bridgeMsg = parseDrawioBridgeEvent(event.data);
      if (bridgeMsg) {
        if (bridgeMsg.event === "pi:bridge-ready") {
          bridgeReadyRef.current = true;
          postToEditor({ action: "pi:setFileTitle", title: nameRef.current });
          postToEditor({ action: "pi:setCss", css: buildDrawioThemeCss(readHostDarkTokens()) });
          postToEditor({ action: "pi:setDarkMode", dark: darkRef.current });
          if (readyRef.current) {
            if (fitTimerRef.current !== undefined) window.clearTimeout(fitTimerRef.current);
            fitTimerRef.current = window.setTimeout(() => {
              fitTimerRef.current = undefined;
              postToEditor({ action: "pi:fit", mode: "opened" });
            }, 60);
          }
          return;
        }
        if (bridgeMsg.event === "pi:dark-changed") {
          setDark((prev) => {
            if (prev === bridgeMsg.dark) return prev;
            storeDrawioDark(bridgeMsg.dark);
            return bridgeMsg.dark;
          });
          return;
        }
        if (bridgeMsg.event === "pi:selection") {
          setSelection({
            cells: bridgeMsg.cells,
            rect: bridgeMsg.rect,
            formatOpen: bridgeMsg.formatOpen,
            freehand: bridgeMsg.freehand,
            popupOpen: bridgeMsg.popupOpen,
            pageId: bridgeMsg.pageId,
            pageName: bridgeMsg.pageName
          });
          return;
        }
        if (bridgeMsg.event === "pi:replaced") {
          const pending = pendingReplaceRef.current;
          if (pending && (bridgeMsg.nonce === undefined || pending.nonce === bridgeMsg.nonce)) {
            pendingReplaceRef.current = undefined;
            if (bridgeMsg.ok) {
              if (bridgeMsg.xml) {
                lastLoadedXmlRef.current = bridgeMsg.xml;
              }
            } else {
              // 多页结构变化或含 load-only 属性，回退全量 load 后再触发高亮与居中。
              postToEditor({ action: "load", xml: pending.xml, autosave: 1 });
              if (pending.changedIds.length > 0) {
                window.setTimeout(() => {
                  postToEditor({ action: "pi:highlight", ids: pending.changedIds });
                }, 80);
              }
              window.setTimeout(() => {
                postToEditor({ action: "pi:fit", mode: "opened" });
              }, 80);
            }
          }
          return;
        }
      }

      const msg = parseDrawioMessage(event.data);
      if (!msg) return;

      if (msg.event === "configure") {
        postToEditor(buildDrawioConfigurePayload(buildDrawioThemeCss(readHostDarkTokens())));
        return;
      }

      if (msg.event === "init") {
        readyRef.current = true;
        setFrameReady(true);
        const xmlToLoad = latestXmlRef.current.trim() ? latestXmlRef.current : EMPTY_DRAWIO_XML;
        lastLoadedXmlRef.current = xmlToLoad;
        postToEditor({ action: "load", xml: xmlToLoad, autosave: 1 });
        if (bridgeReadyRef.current) {
          if (fitTimerRef.current !== undefined) window.clearTimeout(fitTimerRef.current);
          fitTimerRef.current = window.setTimeout(() => {
            fitTimerRef.current = undefined;
            postToEditor({ action: "pi:fit", mode: "opened" });
          }, 80);
        }
        return;
      }

      if (msg.event === "autosave" || msg.event === "save") {
        const xml = msg.xml;
        if (!xml) return;
        const norm = normalizeDrawioXmlForCompare(xml);
        if (
          xml === lastLoadedXmlRef.current ||
          xml === lastSavedXmlRef.current ||
          (msg.event === "autosave" && (norm === normalizeDrawioXmlForCompare(lastLoadedXmlRef.current) || norm === normalizeDrawioXmlForCompare(lastSavedXmlRef.current)))
        ) {
          return;
        }
        latestXmlRef.current = xml;
        callbacksRef.current.onContentChange?.(tabIdRef.current, xml);
        callbacksRef.current.onDirtyChange?.(true);
        callbacksRef.current.onStatusChange?.(tabIdRef.current, "dirty");
        if (msg.event === "save") {
          if (saveTimerRef.current !== undefined) {
            window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = undefined;
          }
          void persistXml(xml);
        } else {
          scheduleSave(xml);
        }
        return;
      }

      if (msg.event === "export") {
        const format = pendingExportFormatRef.current ?? (msg.format === "xmlsvg" || msg.format === "svg" ? "svg" : "png");
        pendingExportFormatRef.current = undefined;
        setExporting(undefined);
        if (msg.data) {
          triggerDataUrlDownload(msg.data, drawioExportFileName(nameRef.current, format));
        }
      }
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [persistXml, postToEditor, scheduleSave]);

  // AI 通过 write/edit 改动磁盘文件：优先走桥接原地 ReplaceDiagram（保留 Ctrl+Z + 3 秒变更高亮）。
  useEffect(() => {
    if (!remoteReload || remoteReload.nonce === lastReloadNonceRef.current) return;
    lastReloadNonceRef.current = remoteReload.nonce;
    if (saveTimerRef.current !== undefined) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = undefined;
    }
    const nextXml = remoteReload.content.trim() ? remoteReload.content : EMPTY_DRAWIO_XML;
    const changedIds = diffDrawioCellIds(latestXmlRef.current, nextXml);
    latestXmlRef.current = nextXml;
    lastLoadedXmlRef.current = nextXml;
    lastSavedXmlRef.current = nextXml;
    setSaveErrorText(undefined);
    setLastChangedIds(changedIds);
    if (!readyRef.current) return;
    if (bridgeReadyRef.current) {
      const nonce = ++replaceNonceRef.current;
      pendingReplaceRef.current = { nonce, xml: nextXml, changedIds };
      postToEditor({ action: "pi:replaceDiagram", xml: nextXml, changedIds, nonce });
    } else {
      postToEditor({ action: "load", xml: nextXml, autosave: 1 });
    }
  }, [remoteReload, postToEditor]);

  // 仅在 UI 风格变化或手动重建时重置 iframe 状态；切亮/暗不再销毁重建 iframe。
  useEffect(() => {
    readyRef.current = false;
    bridgeReadyRef.current = false;
    setFrameReady(false);
    setSelection(EMPTY_SELECTION);
  }, [uiTheme, frameNonce]);

  const handleToggleDark = useCallback((): void => {
    setDark((prev) => {
      const next = !prev;
      storeDrawioDark(next);
      if (bridgeReadyRef.current) {
        postToEditor({ action: "pi:setCss", css: buildDrawioThemeCss(readHostDarkTokens()) });
        postToEditor({ action: "pi:setDarkMode", dark: next });
      } else if (readyRef.current) {
        // 未注入桥接脚本时的兜底：draw.io v32 原生支持在 load 消息中带 dark 切换。
        const xml = latestXmlRef.current.trim() ? latestXmlRef.current : EMPTY_DRAWIO_XML;
        postToEditor({ action: "load", xml, dark: next, autosave: 1 });
      }
      return next;
    });
  }, [postToEditor]);

  const handleChangeUiTheme = useCallback((nextUi: DrawioUiTheme): void => {
    if (nextUi === uiTheme) return;
    initialIframeDarkRef.current = darkRef.current;
    storeDrawioUi(nextUi);
    setUiTheme(nextUi);
  }, [uiTheme]);

  const handleFitCanvas = useCallback((): void => {
    if (!readyRef.current) return;
    if (bridgeReadyRef.current) {
      postToEditor({ action: "pi:fit", mode: "always", border: 48, maxScale: 1.15 });
    } else {
      postToEditor({ action: "fit", border: 32, maxScale: 1.15 });
    }
  }, [postToEditor]);

  const handleReplayChanges = useCallback((): void => {
    if (!bridgeReadyRef.current || lastChangedIds.length === 0) return;
    postToEditor({ action: "pi:highlight", ids: lastChangedIds });
  }, [lastChangedIds, postToEditor]);

  const handleAskAboutSelection = useCallback((): void => {
    if (selection.cells.length === 0) return;
    const prompt = formatDrawioSelectionPrompt({
      relativePath: relativePathRef.current,
      pageName: selection.pageName,
      cells: selection.cells
    });
    callbacksRef.current.onAskAi?.(prompt);
  }, [selection.cells, selection.pageName]);

  const handleOpenStylePanel = useCallback((): void => {
    if (!bridgeReadyRef.current) return;
    postToEditor({ action: "pi:openFormatPanel" });
  }, [postToEditor]);

  const requestExport = useCallback((format: "png" | "svg"): void => {
    if (!readyRef.current) return;
    pendingExportFormatRef.current = format;
    setExporting(format);
    postToEditor({
      action: "export",
      format: format === "png" ? "xmlpng" : "xmlsvg",
      spin: format === "png" ? "正在导出 PNG…" : "正在导出 SVG…"
    });
  }, [postToEditor]);

  const handleReloadCanvas = useCallback(async (): Promise<void> => {
    setReloadingDisk(true);
    try {
      let nextXml = latestXmlRef.current;
      if (window.piDesktop?.readWorkspaceFile) {
        const fresh = await window.piDesktop.readWorkspaceFile(relativePathRef.current, workspaceRef.current);
        if (fresh.content !== undefined) {
          nextXml = fresh.content;
          if (saveTimerRef.current !== undefined) {
            window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = undefined;
          }
          latestXmlRef.current = nextXml;
          lastSavedXmlRef.current = nextXml;
          callbacksRef.current.onDirtyChange?.(false);
          callbacksRef.current.onSaved?.(tabIdRef.current, nextXml);
        }
      }
      const xmlToLoad = nextXml.trim() ? nextXml : EMPTY_DRAWIO_XML;
      lastLoadedXmlRef.current = xmlToLoad;
      setSaveErrorText(undefined);
      if (readyRef.current) {
        postToEditor({ action: "load", xml: xmlToLoad, autosave: 1 });
      } else {
        initialIframeDarkRef.current = darkRef.current;
        setFrameNonce((n) => n + 1);
      }
    } catch {
      if (readyRef.current) {
        const xml = latestXmlRef.current.trim() ? latestXmlRef.current : EMPTY_DRAWIO_XML;
        lastLoadedXmlRef.current = xml;
        postToEditor({ action: "load", xml, autosave: 1 });
      } else {
        initialIframeDarkRef.current = darkRef.current;
        setFrameNonce((n) => n + 1);
      }
    } finally {
      setReloadingDisk(false);
    }
  }, [postToEditor]);

  if (assetStatus === "missing") {
    return (
      <div className="preview-empty preview-error drawio-missing-state">
        <AlertCircle size={26} />
        <strong>尚未准备本地 draw.io 离线引擎</strong>
        <span>请先在项目根目录执行 <code>npm run prepare:drawio</code> 下载并裁剪离线前端资源，再点重试。</span>
        <button type="button" className="markdown-editor-conflict-btn primary" onClick={() => void probeAssets()}>重新检测</button>
      </div>
    );
  }

  const embedUrl = buildDrawioEmbedUrl(initialIframeDarkRef.current, uiTheme);

  const showAskBtn = Boolean(onAskAi);
  const showStyleBtn = !selection.formatOpen;
  const selectionBarWidth = (showAskBtn ? 76 : 0) + (showStyleBtn ? 34 : 0) + (showAskBtn && showStyleBtn ? 9 : 4);
  const floatingPos = frameReady && selection.cells.length > 0 && selection.rect && !selection.popupOpen && !selection.freehand && (showAskBtn || showStyleBtn)
    ? computeSelectionAskPosition(selection.rect, stageSize, selectionBarWidth)
    : undefined;

  return (
    <div className="drawio-preview-shell">
      <div className="drawio-toolbar">
        <div className="drawio-toolbar-group">
          <button
            type="button"
            className="drawio-toolbar-btn"
            aria-label={dark ? "切换到亮色白纸画布" : "切换到暗色画布"}
            title={dark ? "当前暗色画布，点击切换亮色白纸" : "当前亮色白纸，点击切换暗色画布"}
            onClick={handleToggleDark}
          >
            {dark ? <Sun size={12} /> : <Moon size={12} />}
            <span>{dark ? "亮色白纸" : "暗色画布"}</span>
          </button>
          <select
            className="drawio-ui-select"
            aria-label="draw.io 界面风格"
            title="切换 draw.io 界面风格"
            value={uiTheme}
            onChange={(event) => handleChangeUiTheme(event.target.value as DrawioUiTheme)}
          >
            {DRAWIO_UI_THEMES.map((theme) => (
              <option key={theme} value={theme}>
                风格：{DRAWIO_UI_THEME_LABELS[theme]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="drawio-toolbar-btn"
            disabled={!frameReady}
            title="缩放并居中以完整查看当前图表"
            aria-label="适应画布"
            onClick={handleFitCanvas}
          >
            <Maximize2 size={12} />
            <span>适应画布</span>
          </button>
          {lastChangedIds.length > 0 && (
            <button
              type="button"
              className="drawio-toolbar-btn drawio-changes-btn"
              title="重新高亮 AI 最近一次修改的节点"
              onClick={handleReplayChanges}
            >
              <Sparkles size={12} />
              <span>查看变更 ({lastChangedIds.length})</span>
            </button>
          )}
        </div>

        <div className="drawio-toolbar-group">
          {showAskBtn && selection.cells.length > 0 && (
            <button
              type="button"
              className="drawio-toolbar-btn drawio-ask-btn"
              title="将当前选中的节点带入对话框，让 AI 精准修改"
              onClick={handleAskAboutSelection}
            >
              <Sparkles size={12} />
              <span>问 AI 修改 ({selection.cells.length})</span>
            </button>
          )}
          <button
            type="button"
            className="drawio-toolbar-btn"
            disabled={!frameReady || exporting !== undefined}
            title="导出高清 PNG（内嵌可编辑 draw.io 数据）"
            onClick={() => requestExport("png")}
          >
            {exporting === "png" ? <LoaderCircle size={12} className="spinning" /> : <Download size={12} />}
            <span>PNG</span>
          </button>
          <button
            type="button"
            className="drawio-toolbar-btn"
            disabled={!frameReady || exporting !== undefined}
            title="导出矢量 SVG（内嵌可编辑 draw.io 数据）"
            onClick={() => requestExport("svg")}
          >
            {exporting === "svg" ? <LoaderCircle size={12} className="spinning" /> : <Download size={12} />}
            <span>SVG</span>
          </button>
          <button
            type="button"
            className="drawio-toolbar-btn"
            disabled={reloadingDisk}
            title="从磁盘重新加载最新画布"
            aria-label="重新同步画布"
            onClick={() => void handleReloadCanvas()}
          >
            <RefreshCw size={12} className={reloadingDisk ? "spinning" : undefined} />
          </button>
        </div>
      </div>

      {externalConflict && (
        <div className="markdown-editor-conflict" role="alert">
          <span>AI 刚刚更新了此 draw.io 文件，但画布中有尚未落盘的本地修改。</span>
          <button type="button" className="markdown-editor-conflict-btn primary" onClick={() => onResolveConflict?.("load-remote")}>加载 AI 版本</button>
          <button type="button" className="markdown-editor-conflict-btn" onClick={() => onResolveConflict?.("keep-local")}>保留我的版本</button>
        </div>
      )}

      {saveErrorText && (
        <div className="markdown-editor-conflict markdown-editor-save-error" role="alert">
          <span>自动保存失败：{saveErrorText}</span>
          <button type="button" className="markdown-editor-conflict-btn primary" onClick={() => void persistXml(latestXmlRef.current)}>重试保存</button>
        </div>
      )}

      <div ref={stageRef} className="drawio-stage">
        {(!frameReady || assetStatus === "checking") && (
          <div className="drawio-loading-overlay">
            <LoaderCircle size={18} className="spinning" />
            <span>正在载入离线 draw.io 画布…</span>
          </div>
        )}
        {assetStatus === "ready" && (
          <iframe
            key={`${uiTheme}-${frameNonce}`}
            ref={iframeRef}
            className="drawio-frame"
            style={{ colorScheme: dark ? "dark" : "light" }}
            src={embedUrl}
            title={`${name} - draw.io`}
            referrerPolicy="no-referrer"
          />
        )}
        {floatingPos && (
          <div
            className="drawio-selection-ask"
            style={{ left: floatingPos.left, top: floatingPos.top }}
            role="toolbar"
            aria-label="选中元素快捷操作"
          >
            {showAskBtn && (
              <button
                type="button"
                className="drawio-selection-ask-btn primary"
                title="让 AI 修改当前选中的节点"
                onClick={handleAskAboutSelection}
              >
                <Sparkles size={13} />
                <span>问 AI</span>
              </button>
            )}
            {showAskBtn && showStyleBtn && <span className="drawio-selection-ask-sep" aria-hidden="true" />}
            {showStyleBtn && (
              <button
                type="button"
                className="drawio-selection-ask-btn"
                title="打开样式面板调整颜色与边框"
                aria-label="编辑样式"
                onClick={handleOpenStylePanel}
              >
                <Paintbrush size={13} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
