import { AlertCircle, Download, LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { drawioAssetUrl } from "../../../shared/protocol";
import type { EditorSaveStatus } from "./MarkdownEditor";

export const EMPTY_DRAWIO_XML = `<mxfile host="PiDesktop" modified="" agent="PiDesktop" version="24.0.0" type="device"><diagram id="page-1" name="Page-1"><mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>`;

export interface DrawioInboundEvent {
  event: string;
  xml?: string;
  data?: string;
  format?: string;
  message?: string;
}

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
}

/** 构造离线 draw.io 嵌入页 URL（经主进程 pidesktop-file://drawio/ 提供，零外网依赖）。 */
export function buildDrawioEmbedUrl(dark: boolean): string {
  const base = drawioAssetUrl("index.html");
  const params = new URLSearchParams({
    embed: "1",
    ui: "min",
    proto: "json",
    spin: "1",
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

/** 下发给 draw.io 的初始化配置：关闭 XML 压缩以便 AI 始终可直接读写明文 mxCell。 */
export function buildDrawioConfigurePayload(): Record<string, unknown> {
  return {
    action: "configure",
    config: {
      compressXml: false,
      defaultLibraries: "general;flowchart;uml;er;bpmn;arrows2",
      defaultFonts: ["Microsoft YaHei", "PingFang SC", "Helvetica", "Arial"]
    }
  };
}

/** 安全解析来自 draw.io iframe 的 JSON 消息（忽略无关消息与非对象负载）。 */
export function parseDrawioMessage(raw: unknown): DrawioInboundEvent | undefined {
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
  const record = parsed as Record<string, unknown>;
  if (typeof record.event !== "string" || !record.event) return undefined;
  return {
    event: record.event,
    xml: typeof record.xml === "string" ? record.xml : undefined,
    data: typeof record.data === "string" ? record.data : undefined,
    format: typeof record.format === "string" ? record.format : undefined,
    message: typeof record.message === "string" ? record.message : undefined
  };
}

/** 根据原文件名生成导出文件名（如 arch.drawio → arch.drawio.png / arch.drawio.svg）。 */
export function drawioExportFileName(fileName: string, format: "png" | "svg"): string {
  const base = fileName.replace(/\.(?:drawio\.xml|drawio|xml)$/iu, "") || "diagram";
  return `${base}.drawio.${format}`;
}

function readEffectiveDark(): boolean {
  return typeof document !== "undefined" && document.documentElement.getAttribute("data-theme-effective") === "dark";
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

const AUTOSAVE_DEBOUNCE_MS = 600;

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
  onResolveConflict
}: DrawioPreviewProps): ReactNode {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const readyRef = useRef(false);
  const latestXmlRef = useRef(initialContent);
  const lastLoadedXmlRef = useRef(initialContent);
  const lastSavedXmlRef = useRef(initialContent);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const pendingExportFormatRef = useRef<"png" | "svg" | undefined>(undefined);
  const lastReloadNonceRef = useRef<number>(remoteReload?.nonce ?? 0);

  const tabIdRef = useRef(tabId);
  const relativePathRef = useRef(relativePath);
  const workspaceRef = useRef(workspace);
  const nameRef = useRef(name);
  tabIdRef.current = tabId;
  relativePathRef.current = relativePath;
  workspaceRef.current = workspace;
  nameRef.current = name;

  const callbacksRef = useRef({ onDirtyChange, onContentChange, onSaved, onStatusChange, onSaveError });
  callbacksRef.current = { onDirtyChange, onContentChange, onSaved, onStatusChange, onSaveError };

  const [dark, setDark] = useState<boolean>(readEffectiveDark);
  const [assetStatus, setAssetStatus] = useState<"checking" | "ready" | "missing">("checking");
  const [frameReady, setFrameReady] = useState(false);
  const [saveErrorText, setSaveErrorText] = useState<string | undefined>();
  const [exporting, setExporting] = useState<"png" | "svg" | undefined>();
  const [frameNonce, setFrameNonce] = useState(0);

  // 跟随 PiDesktop 亮/暗主题切换：切换时保留最新画布 XML 并以新主题参数重建 iframe。
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      const next = readEffectiveDark();
      setDark((prev) => (prev === next ? prev : next));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-effective"] });
    return () => observer.disconnect();
  }, []);

  // 启动前先探测离线 draw.io 静态资产是否已就绪，缺失时给出明确提示而不是空白/报错 iframe。
  const probeAssets = useCallback(async (): Promise<void> => {
    setAssetStatus("checking");
    try {
      const res = await fetch(drawioAssetUrl("index.html"), { method: "HEAD" });
      setAssetStatus(res.ok ? "ready" : "missing");
    } catch {
      // 测试环境或自定义 fetcher 不支持 pidesktop-file 时，直接放行给 iframe 处理。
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
  }, []);

  // 监听来自 draw.io iframe 的协议事件（configure / init / autosave / save / export）。
  useEffect(() => {
    function handleMessage(event: MessageEvent): void {
      if (iframeRef.current?.contentWindow && event.source !== iframeRef.current.contentWindow) return;
      const msg = parseDrawioMessage(event.data);
      if (!msg) return;

      if (msg.event === "configure") {
        postToEditor(buildDrawioConfigurePayload());
        return;
      }

      if (msg.event === "init") {
        readyRef.current = true;
        setFrameReady(true);
        const xmlToLoad = latestXmlRef.current.trim() ? latestXmlRef.current : EMPTY_DRAWIO_XML;
        lastLoadedXmlRef.current = xmlToLoad;
        postToEditor({ action: "load", xml: xmlToLoad, autosave: 1 });
        return;
      }

      if (msg.event === "autosave" || msg.event === "save") {
        const xml = msg.xml;
        if (!xml) return;
        // 忽略刚 load 进去的回显（含仅改写 modified/etag/dx/dy 等外层元数据的空回显），
        // 避免刚打开或 AI 热刷后被误标为 dirty 而阻断下一次自动同步。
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

  // AI 通过 write/edit 改动磁盘文件 → 原地 postMessage 热更新画布，不重载 iframe。
  useEffect(() => {
    if (!remoteReload || remoteReload.nonce === lastReloadNonceRef.current) return;
    lastReloadNonceRef.current = remoteReload.nonce;
    if (saveTimerRef.current !== undefined) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = undefined;
    }
    const nextXml = remoteReload.content.trim() ? remoteReload.content : EMPTY_DRAWIO_XML;
    latestXmlRef.current = nextXml;
    lastLoadedXmlRef.current = nextXml;
    lastSavedXmlRef.current = nextXml;
    setSaveErrorText(undefined);
    if (readyRef.current) {
      postToEditor({ action: "load", xml: nextXml, autosave: 1 });
    }
  }, [remoteReload, postToEditor]);

  // 主题变化或用户主动重载时重置 ready 状态，等待新 iframe 的 init 握手后自动载入最新 XML。
  useEffect(() => {
    readyRef.current = false;
    setFrameReady(false);
  }, [dark, frameNonce]);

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

  const [reloadingDisk, setReloadingDisk] = useState(false);

  const handleReloadCanvas = useCallback(async (): Promise<void> => {
    setReloadingDisk(true);
    try {
      // 优先重读磁盘最新文件（兼容外部工具或 shell 脚本直接改盘），再热推入画布。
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
        setFrameNonce((n) => n + 1);
      }
    } catch {
      if (readyRef.current) {
        const xml = latestXmlRef.current.trim() ? latestXmlRef.current : EMPTY_DRAWIO_XML;
        lastLoadedXmlRef.current = xml;
        postToEditor({ action: "load", xml, autosave: 1 });
      } else {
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

  const embedUrl = buildDrawioEmbedUrl(dark);

  return (
    <div className="drawio-preview-shell">
      <div className="drawio-toolbar">
        <div className="drawio-toolbar-group">
          <span className="drawio-format-pill">DRAW.IO</span>
          <span className="drawio-offline-pill">离线编辑</span>
        </div>
        <div className="drawio-toolbar-group">
          <button
            type="button"
            className="drawio-toolbar-btn"
            disabled={!frameReady || exporting !== undefined}
            title="导出高清 PNG（内嵌可编辑 draw.io 数据）"
            onClick={() => requestExport("png")}
          >
            {exporting === "png" ? <LoaderCircle size={12} className="spinning" /> : <Download size={12} />}
            <span>导出 PNG</span>
          </button>
          <button
            type="button"
            className="drawio-toolbar-btn"
            disabled={!frameReady || exporting !== undefined}
            title="导出矢量 SVG（内嵌可编辑 draw.io 数据）"
            onClick={() => requestExport("svg")}
          >
            {exporting === "svg" ? <LoaderCircle size={12} className="spinning" /> : <Download size={12} />}
            <span>导出 SVG</span>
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

      <div className="drawio-stage">
        {(!frameReady || assetStatus === "checking") && (
          <div className="drawio-loading-overlay">
            <LoaderCircle size={18} className="spinning" />
            <span>正在载入离线 draw.io 画布…</span>
          </div>
        )}
        {assetStatus === "ready" && (
          <iframe
            key={`${dark ? "dark" : "light"}-${frameNonce}`}
            ref={iframeRef}
            className="drawio-frame"
            src={embedUrl}
            title={`${name} - draw.io`}
            referrerPolicy="no-referrer"
          />
        )}
      </div>
    </div>
  );
}
