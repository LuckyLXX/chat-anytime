import { AlertCircle, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, FolderOpen, LayoutGrid, LoaderCircle, Lock, Maximize2, PanelLeft, Presentation, Rows3, Search, Sparkles, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type WheelEvent } from "react";
import type { OfficeFileFormat, OfficePdfConvertResult, WorkspaceFilePreview } from "../../../shared/protocol";
import { workspaceFilePreviewUrl } from "../../../shared/protocol";
import {
  clampSlideIndex,
  cloneSlideElementForThumb,
  computeBoxFitScale,
  computePptxGridColumns,
  computePptxSlideMetrics,
  computeThumbRailPlacement,
  PPTX_MAX_ZOOM,
  PPTX_MIN_ZOOM,
  stepPptxZoom,
  type PptxViewMode,
  type PptxZoomMode
} from "../lib/office-pptx";
import { cellAddress, cellCoordKey, columnLabel, parseSpreadsheetBuffer, type ParsedWorkbookData } from "../lib/office-sheet";
import type { PptxPreviewerInstance } from "../types/pptx-preview";

const ENGINE_LABELS: Record<"libreoffice" | "ms-office" | "wps", string> = {
  libreoffice: "LibreOffice",
  "ms-office": "Microsoft Office",
  wps: "WPS Office"
};

const ZOOM_STEPS = [75, 90, 100, 125, 150];

function isSpreadsheetFormat(format: OfficeFileFormat): format is "xlsx" | "xls" | "csv" | "tsv" {
  return format === "xlsx" || format === "xls" || format === "csv" || format === "tsv";
}

function supportsPdfFidelity(format: OfficeFileFormat): boolean {
  return format === "docx" || format === "doc" || format === "pptx" || format === "ppt";
}

function requiresPdfFidelity(format: OfficeFileFormat): boolean {
  return format === "doc" || format === "ppt";
}

async function loadOfficeFileBuffer(fileUrl: string, workspace: string | undefined, relativePath: string): Promise<ArrayBuffer> {
  try {
    const response = await fetch(fileUrl);
    if (response.ok) return await response.arrayBuffer();
  } catch {
    // 自定义协议在某些 origin/网络策略下 fetch 受限时，无缝回退到主进程 IPC 二进制读取。
  }
  if (workspace && window.piDesktop.readWorkspaceFileBytes) {
    const bytes = await window.piDesktop.readWorkspaceFileBytes(workspace, relativePath);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }
  throw new Error("无法读取文档字节内容");
}

function OfficeFallback({ title, message, workspace, relativePath, altActionLabel, onAltAction }: { title: string; message: string; workspace?: string; relativePath: string; altActionLabel?: string; onAltAction?(): void }): ReactNode {
  const openDefault = (): void => {
    if (!workspace) return;
    if (window.piDesktop.openWorkspaceFileDefault) {
      void window.piDesktop.openWorkspaceFileDefault(workspace, relativePath).catch(() => {
        void window.piDesktop.revealInExplorer(workspace, relativePath).catch(() => undefined);
      });
    } else {
      void window.piDesktop.revealInExplorer(workspace, relativePath).catch(() => undefined);
    }
  };
  const reveal = (): void => {
    if (!workspace) return;
    void window.piDesktop.revealInExplorer(workspace, relativePath).catch(() => undefined);
  };
  return (
    <div className="preview-empty office-fallback">
      <AlertCircle size={26} />
      <strong>{title}</strong>
      <span>{message}</span>
      <div className="office-fallback-actions">
        {onAltAction && altActionLabel && (
          <button type="button" className="office-btn secondary" onClick={onAltAction}>
            {altActionLabel}
          </button>
        )}
        {workspace && (
          <button type="button" className="office-btn primary" onClick={openDefault}>
            <ExternalLink size={14} />用系统默认应用打开
          </button>
        )}
        {workspace && (
          <button type="button" className="office-btn secondary" onClick={reveal}>
            <FolderOpen size={14} />在资源管理器中显示
          </button>
        )}
      </div>
    </div>
  );
}

/** Word (.docx) 纯前端渲染器（docx-preview）。 */
function DocxLightViewer({ fileUrl, zoom, workspace, relativePath, onSwitchPdf }: { fileUrl: string; zoom: number; workspace?: string; relativePath: string; onSwitchPdf(): void }): ReactNode {
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    void (async () => {
      try {
        const buffer = await loadOfficeFileBuffer(fileUrl, workspace, relativePath);
        if (cancelled) return;
        const docx = await import("docx-preview");
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = "";
        await docx.renderAsync(buffer, containerRef.current, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          useBase64URL: true
        });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Word 文档解析失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fileUrl, workspace, relativePath]);

  if (error) {
    return (
      <OfficeFallback
        title="Word 轻预览解析失败"
        message={`${error}。可尝试切换「高保真 PDF 视图」或用系统应用打开。`}
        workspace={workspace}
        relativePath={relativePath}
        altActionLabel="切换高保真 PDF"
        onAltAction={onSwitchPdf}
      />
    );
  }

  return (
    <div className="office-docx-stage">
      {loading && (
        <div className="office-loading-overlay">
          <LoaderCircle size={20} className="spinning" />
          <span>正在渲染 Word 文档…</span>
        </div>
      )}
      <div className="office-docx-zoom" style={{ zoom: `${zoom}%` }}>
        <div ref={containerRef} className="office-docx-container" />
      </div>
    </div>
  );
}

interface LoadedPptxDeck {
  previewer: PptxPreviewerInstance;
  naturalWidth: number;
  naturalHeight: number;
  slideCount: number;
  ensureSlide(index: number): HTMLElement | undefined;
  parkSlide(element: HTMLElement): void;
}

/** 单个幻灯片缩放容器：负责按需渲染并复用同一份原生尺寸 DOM，避免缩放与切模式重复解码。 */
function PptxSlideCanvas({
  deck,
  index,
  mode,
  width,
  height,
  scale,
  lazyRoot,
  lazyMargin = "320px"
}: {
  deck: LoadedPptxDeck;
  index: number;
  mode: "live" | "clone";
  width: number;
  height: number;
  scale: number;
  lazyRoot?: HTMLElement | null;
  lazyMargin?: string;
}): ReactNode {
  const frameRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const [activated, setActivated] = useState(lazyRoot === undefined);

  useEffect(() => {
    if (lazyRoot === undefined || activated) return;
    const node = frameRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setActivated(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setActivated(true);
          observer.disconnect();
        }
      },
      { root: lazyRoot, rootMargin: lazyMargin }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [activated, lazyMargin, lazyRoot]);

  useEffect(() => {
    if (!activated) return;
    const slot = slotRef.current;
    if (!slot) return;
    const slideEl = deck.ensureSlide(index);
    if (!slideEl) return;

    if (mode === "live") {
      slot.replaceChildren(slideEl);
      return () => {
        if (slideEl.parentElement === slot) {
          deck.parkSlide(slideEl);
        }
      };
    }

    const applyClone = (): void => {
      slot.replaceChildren(cloneSlideElementForThumb(slideEl));
    };
    applyClone();
    // pptx-preview 的图表通过 setTimeout(0) 挂载 SVG，稍后补刷一次让缩略图也能呈现图表。
    const refreshTimer = window.setTimeout(applyClone, 45);
    return () => {
      window.clearTimeout(refreshTimer);
      slot.replaceChildren();
    };
  }, [activated, deck, index, mode]);

  return (
    <div ref={frameRef} className="office-pptx-slide-frame" style={{ width, height }}>
      <div
        ref={slotRef}
        className="office-pptx-slide-scale"
        style={{
          width: deck.naturalWidth,
          height: deck.naturalHeight,
          transform: `scale(${scale})`
        }}
      />
    </div>
  );
}

/** PowerPoint (.pptx) 纯前端阅读器：支持单页 + 可折叠缩略图栏、满幅连续滚动、网格总览、自适应缩放与键盘翻页。 */
function PptxLightViewer({
  fileUrl,
  viewMode,
  zoomMode,
  customZoom,
  showThumbRail,
  slideIndex,
  scrollRequestToken,
  onSlideCountChange,
  onSlideIndexChange,
  onViewModeChange,
  onZoomStep,
  onZoomReset,
  onEffectivePercentChange,
  workspace,
  relativePath,
  onSwitchPdf
}: {
  fileUrl: string;
  viewMode: PptxViewMode;
  zoomMode: PptxZoomMode;
  customZoom: number;
  showThumbRail: boolean;
  slideIndex: number;
  scrollRequestToken: number;
  onSlideCountChange(count: number): void;
  onSlideIndexChange(index: number): void;
  onViewModeChange(mode: PptxViewMode): void;
  onZoomStep(delta: -1 | 1): void;
  onZoomReset(): void;
  onEffectivePercentChange(percent: number): void;
  workspace?: string;
  relativePath: string;
  onSwitchPdf(): void;
}): ReactNode {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const thumbRailRef = useRef<HTMLDivElement>(null);
  const stagingRef = useRef<HTMLDivElement>(null);
  const listItemRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const thumbItemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const wheelLockUntilRef = useRef(0);
  const programmaticScrollUntilRef = useRef(0);
  const bufferCacheRef = useRef<{ key: string; buffer: ArrayBuffer } | undefined>(undefined);
  const [deck, setDeck] = useState<LoadedPptxDeck>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [rootWidth, setRootWidth] = useState(960);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 920, height: 560 });

  useEffect(() => () => {
    bufferCacheRef.current = undefined;
  }, []);

  // 解析 PPTX 一次并保留可复用的原生尺寸幻灯片缓存。
  useEffect(() => {
    let cancelled = false;
    let activePreviewer: PptxPreviewerInstance | undefined;
    setLoading(true);
    setError(undefined);
    setDeck(undefined);
    onSlideCountChange(0);
    const cacheKey = `${fileUrl}\0${workspace ?? ""}\0${relativePath}`;

    void (async () => {
      try {
        let buffer = bufferCacheRef.current?.key === cacheKey ? bufferCacheRef.current.buffer : undefined;
        if (!buffer) {
          buffer = await loadOfficeFileBuffer(fileUrl, workspace, relativePath);
          if (cancelled) return;
          bufferCacheRef.current = { key: cacheKey, buffer };
        }
        const { init } = await import("pptx-preview");
        if (cancelled || !stagingRef.current) return;
        stagingRef.current.innerHTML = "";
        const previewer = init(stagingRef.current, { width: 960, mode: "list" });
        activePreviewer = previewer;
        await previewer.load(buffer);
        if (cancelled) {
          previewer.destroy();
          return;
        }
        const naturalWidth = Math.max(1, Math.round(previewer.pptx?.width || 960));
        const naturalHeight = Math.max(1, Math.round(previewer.pptx?.height || 540));
        const slideCount = previewer.slideCount ?? previewer.pptx?.slides?.length ?? 0;
        if (previewer.htmlRender) {
          previewer.htmlRender.scale = 1;
          previewer.htmlRender.renderPort = { width: naturalWidth, height: naturalHeight, left: 0, top: 0 };
        }
        const slideCache = new Map<number, HTMLElement>();
        const loaded: LoadedPptxDeck = {
          previewer,
          naturalWidth,
          naturalHeight,
          slideCount,
          ensureSlide(idx: number) {
            if (idx < 0 || idx >= slideCount) return undefined;
            const cached = slideCache.get(idx);
            if (cached) return cached;
            const renderer = previewer.htmlRender;
            const wrapper = previewer.wrapper ?? renderer?.wrapper;
            if (!renderer || !wrapper) return undefined;
            renderer.renderSlide(idx);
            const slideEl = wrapper.querySelector<HTMLElement>(`.pptx-preview-slide-wrapper-${idx}`)
              ?? (wrapper.lastElementChild as HTMLElement | null);
            if (!slideEl) return undefined;
            slideEl.style.margin = "0";
            slideEl.style.position = "relative";
            slideEl.style.top = "0";
            slideEl.style.left = "0";
            slideCache.set(idx, slideEl);
            return slideEl;
          },
          parkSlide(element: HTMLElement) {
            const wrapper = previewer.wrapper ?? previewer.htmlRender?.wrapper;
            if (wrapper && element.parentElement !== wrapper) {
              wrapper.appendChild(element);
            }
          }
        };
        setDeck(loaded);
        onSlideCountChange(slideCount);
        onSlideIndexChange(0);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "PowerPoint 解析失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      activePreviewer?.destroy();
      if (stagingRef.current) stagingRef.current.innerHTML = "";
    };
  }, [fileUrl, workspace, relativePath, onSlideCountChange, onSlideIndexChange]);

  // 监听主容器与画布尺寸，拖拽分栏或切换全屏时实时重算缩放，不重解析文件。
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const syncRoot = (): void => {
      const nextWidth = Math.round(root.clientWidth);
      if (nextWidth > 0) setRootWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    syncRoot();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncRoot);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const syncStage = (): void => {
      const width = Math.round(stage.clientWidth);
      const height = Math.round(stage.clientHeight);
      if (width > 0 && height > 0) {
        setStageSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
      }
    };
    syncStage();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncStage);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [viewMode, showThumbRail, deck]);

  const slideCount = deck?.slideCount ?? 0;
  const activeIndex = clampSlideIndex(slideIndex, slideCount);
  const railPlacement = computeThumbRailPlacement(rootWidth);
  const railVisible = viewMode === "slide" && showThumbRail && slideCount > 1;

  const slideMetrics = useMemo(() => {
    if (!deck || viewMode === "grid") return undefined;
    return computePptxSlideMetrics({
      naturalWidth: deck.naturalWidth,
      naturalHeight: deck.naturalHeight,
      viewportWidth: stageSize.width,
      viewportHeight: stageSize.height,
      viewMode,
      zoomMode,
      customZoom,
      paddingX: viewMode === "slide" ? 16 : 20,
      paddingY: viewMode === "slide" ? 16 : 20
    });
  }, [deck, viewMode, stageSize.width, stageSize.height, zoomMode, customZoom]);

  useEffect(() => {
    if (slideMetrics) onEffectivePercentChange(slideMetrics.percent);
  }, [slideMetrics, onEffectivePercentChange]);

  const gridLayout = useMemo(() => {
    if (!deck || viewMode !== "grid") return undefined;
    const columns = computePptxGridColumns(stageSize.width);
    const gap = 12;
    const padding = 24;
    const cardWidth = Math.max(120, Math.floor((stageSize.width - padding - gap * (columns - 1)) / columns) - 2);
    const box = computeBoxFitScale(deck.naturalWidth, deck.naturalHeight, cardWidth);
    return { columns, box };
  }, [deck, viewMode, stageSize.width]);

  const thumbBox = useMemo(() => {
    if (!deck) return { scale: 0.14, width: 124, height: 70 };
    if (railPlacement === "left") {
      return computeBoxFitScale(deck.naturalWidth, deck.naturalHeight, 124);
    }
    const targetHeight = 64;
    const targetWidth = Math.max(64, Math.min(140, Math.round((deck.naturalWidth / deck.naturalHeight) * targetHeight)));
    return computeBoxFitScale(deck.naturalWidth, deck.naturalHeight, targetWidth);
  }, [deck, railPlacement]);

  // 单页模式下切换页码时，自动滚动当前缩略图到可视区域。
  useEffect(() => {
    if (!railVisible) return;
    const target = thumbItemRefs.current.get(activeIndex);
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeIndex, railVisible]);

  // 连续滚动模式下点击顶部翻页或从其他模式切入时，滚动到对应幻灯片。
  useEffect(() => {
    if (viewMode !== "list" || slideCount <= 0) return;
    const target = listItemRefs.current.get(activeIndex);
    if (!target) return;
    programmaticScrollUntilRef.current = Date.now() + 450;
    target.scrollIntoView({ block: "start", behavior: scrollRequestToken > 0 ? "smooth" : "auto" });
  }, [viewMode, scrollRequestToken, slideCount]);

  // 连续滚动模式下同步当前可见页码到顶部工具栏。
  const handleListScroll = useCallback(() => {
    if (viewMode !== "list" || Date.now() < programmaticScrollUntilRef.current) return;
    const stage = stageRef.current;
    if (!stage || slideCount <= 0) return;
    const viewportMid = stage.scrollTop + stage.clientHeight * 0.42;
    let bestIndex = activeIndex;
    let bestDistance = Number.POSITIVE_INFINITY;
    listItemRefs.current.forEach((node, idx) => {
      const center = node.offsetTop + node.offsetHeight / 2;
      const dist = Math.abs(center - viewportMid);
      if (dist < bestDistance) {
        bestDistance = dist;
        bestIndex = idx;
      }
    });
    if (bestIndex !== activeIndex) onSlideIndexChange(bestIndex);
  }, [viewMode, slideCount, activeIndex, onSlideIndexChange]);

  const goSlide = useCallback((nextIndex: number) => {
    if (slideCount <= 0) return;
    const clamped = clampSlideIndex(nextIndex, slideCount);
    onSlideIndexChange(clamped);
    if (viewMode === "list") {
      const target = listItemRefs.current.get(clamped);
      if (target) {
        programmaticScrollUntilRef.current = Date.now() + 450;
        target.scrollIntoView({ block: "start", behavior: "smooth" });
      }
    }
  }, [slideCount, onSlideIndexChange, viewMode]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (slideCount <= 0) return;
    if (event.ctrlKey || event.metaKey) {
      if (event.key === "=" || event.key === "+") {
        event.preventDefault();
        onZoomStep(1);
      } else if (event.key === "-") {
        event.preventDefault();
        onZoomStep(-1);
      } else if (event.key === "0") {
        event.preventDefault();
        onZoomReset();
      }
      return;
    }
    if (viewMode === "grid") return;
    if (event.key === "ArrowRight" || event.key === "PageDown" || (viewMode === "slide" && (event.key === "ArrowDown" || event.key === " "))) {
      event.preventDefault();
      goSlide(activeIndex + 1);
    } else if (event.key === "ArrowLeft" || event.key === "PageUp" || (viewMode === "slide" && event.key === "ArrowUp")) {
      event.preventDefault();
      goSlide(activeIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      goSlide(0);
    } else if (event.key === "End") {
      event.preventDefault();
      goSlide(slideCount - 1);
    }
  }, [slideCount, viewMode, activeIndex, goSlide, onZoomStep, onZoomReset]);

  const handleStageWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) {
      if (viewMode !== "grid") {
        event.preventDefault();
        onZoomStep(event.deltaY < 0 ? 1 : -1);
      }
      return;
    }
    if (viewMode !== "slide" || slideCount <= 1) return;
    const stage = stageRef.current;
    if (!stage) return;
    const hasScrollOverflow = stage.scrollHeight > stage.clientHeight + 2 || stage.scrollWidth > stage.clientWidth + 2;
    if (hasScrollOverflow || Math.abs(event.deltaY) < 18) return;
    const now = Date.now();
    if (now < wheelLockUntilRef.current) return;
    wheelLockUntilRef.current = now + 220;
    goSlide(activeIndex + (event.deltaY > 0 ? 1 : -1));
  }, [viewMode, slideCount, activeIndex, goSlide, onZoomStep]);

  const slideIndices = useMemo(() => Array.from({ length: slideCount }, (_, idx) => idx), [slideCount]);

  if (error) {
    return (
      <OfficeFallback
        title="PowerPoint 轻预览解析失败"
        message={`${error}。可尝试切换「高保真 PDF 视图」或用 WPS / PowerPoint 打开。`}
        workspace={workspace}
        relativePath={relativePath}
        altActionLabel="切换高保真 PDF"
        onAltAction={onSwitchPdf}
      />
    );
  }

  return (
    <div
      ref={rootRef}
      className={`office-pptx-root mode-${viewMode}${railVisible ? ` rail-${railPlacement}` : ""}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div className="office-pptx-staging" aria-hidden="true" ref={stagingRef} />

      {loading && (
        <div className="office-loading-overlay">
          <LoaderCircle size={20} className="spinning" />
          <span>正在解析幻灯片…</span>
        </div>
      )}

      {!loading && deck && slideCount === 0 && (
        <div className="preview-empty">
          <Presentation size={26} />
          <strong>演示文稿为空</strong>
          <span>未检测到可渲染的幻灯片页面</span>
        </div>
      )}

      {deck && slideCount > 0 && viewMode === "slide" && slideMetrics && (
        <>
          {railVisible && (
            <div ref={thumbRailRef} className={`office-pptx-thumb-rail placement-${railPlacement}`} aria-label="幻灯片缩略图导航">
              {slideIndices.map((idx) => (
                <button
                  key={idx}
                  ref={(node) => {
                    if (node) thumbItemRefs.current.set(idx, node);
                    else thumbItemRefs.current.delete(idx);
                  }}
                  type="button"
                  className={`office-pptx-thumb-item${idx === activeIndex ? " active" : ""}`}
                  aria-current={idx === activeIndex ? "page" : undefined}
                  title={`第 ${idx + 1} 页`}
                  onClick={() => {
                    onSlideIndexChange(idx);
                    rootRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <span className="office-pptx-thumb-num">{idx + 1}</span>
                  <div className="office-pptx-thumb-card">
                    <PptxSlideCanvas
                      deck={deck}
                      index={idx}
                      mode="clone"
                      width={thumbBox.width}
                      height={thumbBox.height}
                      scale={thumbBox.scale}
                      lazyRoot={thumbRailRef.current}
                      lazyMargin="240px"
                    />
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="office-pptx-stage-wrap">
            <div
              ref={stageRef}
              className="office-pptx-stage mode-slide"
              onWheel={handleStageWheel}
              onClick={() => rootRef.current?.focus({ preventScroll: true })}
            >
              <div className="office-pptx-slide-center">
                <div className="office-pptx-slide-card">
                  <PptxSlideCanvas
                    deck={deck}
                    index={activeIndex}
                    mode="live"
                    width={slideMetrics.width}
                    height={slideMetrics.height}
                    scale={slideMetrics.scale}
                  />
                </div>
              </div>
            </div>

            {slideCount > 1 && (
              <>
                <button
                  type="button"
                  className="office-pptx-edge-nav prev"
                  aria-label="上一页"
                  title="上一页 (←)"
                  disabled={activeIndex <= 0}
                  onClick={() => goSlide(activeIndex - 1)}
                >
                  <ChevronLeft size={18} />
                </button>
                <button
                  type="button"
                  className="office-pptx-edge-nav next"
                  aria-label="下一页"
                  title="下一页 (→)"
                  disabled={activeIndex >= slideCount - 1}
                  onClick={() => goSlide(activeIndex + 1)}
                >
                  <ChevronRight size={18} />
                </button>
              </>
            )}
          </div>
        </>
      )}

      {deck && slideCount > 0 && viewMode === "list" && slideMetrics && (
        <div
          ref={stageRef}
          className="office-pptx-stage mode-list"
          onScroll={handleListScroll}
          onWheel={handleStageWheel}
          onClick={() => rootRef.current?.focus({ preventScroll: true })}
        >
          <div className="office-pptx-list">
            {slideIndices.map((idx) => (
              <div
                key={idx}
                ref={(node) => {
                  if (node) listItemRefs.current.set(idx, node);
                  else listItemRefs.current.delete(idx);
                }}
                className={`office-pptx-list-item${idx === activeIndex ? " active" : ""}`}
                onDoubleClick={() => {
                  onSlideIndexChange(idx);
                  onViewModeChange("slide");
                }}
              >
                <div className="office-pptx-slide-card">
                  <PptxSlideCanvas
                    deck={deck}
                    index={idx}
                    mode="live"
                    width={slideMetrics.width}
                    height={slideMetrics.height}
                    scale={slideMetrics.scale}
                    lazyRoot={stageRef.current}
                    lazyMargin="500px 0px"
                  />
                  <span className="office-pptx-page-badge">{idx + 1} / {slideCount}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {deck && slideCount > 0 && viewMode === "grid" && gridLayout && (
        <div ref={stageRef} className="office-pptx-stage mode-grid">
          <div
            className="office-pptx-grid"
            style={{ gridTemplateColumns: `repeat(${gridLayout.columns}, minmax(0, 1fr))` }}
          >
            {slideIndices.map((idx) => (
              <button
                key={idx}
                type="button"
                className={`office-pptx-grid-item${idx === activeIndex ? " active" : ""}`}
                title={`点击进入第 ${idx + 1} 页`}
                onClick={() => {
                  onSlideIndexChange(idx);
                  onViewModeChange("slide");
                }}
              >
                <div className="office-pptx-grid-canvas">
                  <PptxSlideCanvas
                    deck={deck}
                    index={idx}
                    mode="live"
                    width={gridLayout.box.width}
                    height={gridLayout.box.height}
                    scale={gridLayout.box.scale}
                    lazyRoot={stageRef.current}
                    lazyMargin="360px 0px"
                  />
                </div>
                <span className="office-pptx-grid-label">第 {idx + 1} 页</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const SHEET_ESTIMATED_ROW_HEIGHT = 28;
const SHEET_VIRTUAL_THRESHOLD = 80;
const SHEET_VIRTUAL_OVERSCAN = 16;

/** Excel / CSV / TSV 纯前端表格渲染器（多 Sheet、只读公式栏、冻结首行、行虚拟化、防抖搜索、合并单元格）。 */
function SpreadsheetViewer({
  fileUrl,
  format,
  workspace,
  relativePath,
  freezeHeader,
  searchQuery
}: {
  fileUrl: string;
  format: Extract<OfficeFileFormat, "xlsx" | "xls" | "csv" | "tsv">;
  workspace?: string;
  relativePath: string;
  freezeHeader: boolean;
  searchQuery: string;
}): ReactNode {
  const [workbook, setWorkbook] = useState<ParsedWorkbookData>();
  const [activeSheet, setActiveSheet] = useState(0);
  const [selected, setSelected] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | undefined>(undefined);
  const [scrollState, setScrollState] = useState<{ top: number; height: number }>({ top: 0, height: 600 });
  const deferredSearch = useDeferredValue(searchQuery);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    setWorkbook(undefined);
    setActiveSheet(0);
    setSelected({ row: 0, col: 0 });
    void (async () => {
      try {
        const buffer = await loadOfficeFileBuffer(fileUrl, workspace, relativePath);
        if (cancelled) return;
        const parsed = await parseSpreadsheetBuffer(buffer, format);
        if (!cancelled) setWorkbook(parsed);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "表格解析失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fileUrl, workspace, relativePath, format]);

  const sheet = workbook?.sheets[activeSheet] ?? workbook?.sheets[0];
  const needle = deferredSearch.trim().toLowerCase();
  const visibleRowIndices = useMemo(() => {
    if (!sheet) return [];
    if (!needle) return sheet.rows.map((_, idx) => idx);
    const matched: number[] = [];
    for (let r = 0; r < sheet.rows.length; r += 1) {
      if (freezeHeader && r === 0) {
        matched.push(r);
        continue;
      }
      const row = sheet.rows[r]!;
      if (row.some((cell) => cell.text.toLowerCase().includes(needle) || (cell.formula?.toLowerCase().includes(needle) ?? false))) {
        matched.push(r);
      }
    }
    return matched;
  }, [sheet, needle, freezeHeader]);

  // 预计算每行受纵向合并单元格覆盖时的最顶起始行，确保虚拟窗口不会截断跨行合并起点。
  const mergeTopByRow = useMemo(() => {
    if (!sheet || sheet.merges.size === 0) return undefined;
    const tops = new Int32Array(sheet.rows.length);
    for (let r = 0; r < tops.length; r += 1) tops[r] = r;
    for (const [key, span] of sheet.merges) {
      if (span.rowSpan <= 1) continue;
      const startRow = Number.parseInt(key.slice(0, key.indexOf(":")), 10);
      if (!Number.isFinite(startRow)) continue;
      const endRow = Math.min(sheet.rows.length - 1, startRow + span.rowSpan - 1);
      for (let r = startRow + 1; r <= endRow; r += 1) {
        if (startRow < tops[r]!) tops[r] = startRow;
      }
    }
    return tops;
  }, [sheet]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const updateSize = (): void => {
      const nextHeight = node.clientHeight || 600;
      setScrollState((current) => (current.height === nextHeight ? current : { ...current, height: nextHeight }));
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [sheet]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrollState((current) => (current.top === 0 ? current : { ...current, top: 0 }));
  }, [activeSheet, needle]);

  useEffect(() => () => {
    if (scrollRafRef.current !== undefined) window.cancelAnimationFrame(scrollRafRef.current);
  }, []);

  const handleScroll = useCallback((): void => {
    if (scrollRafRef.current !== undefined) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = undefined;
      const node = scrollRef.current;
      if (!node) return;
      const top = node.scrollTop;
      const height = node.clientHeight || 600;
      setScrollState((current) => (current.top === top && current.height === height ? current : { top, height }));
    });
  }, []);

  // 事件委托：单 handler 替代最多 20 万个单元格的独立 onClick 闭包。
  const handleBodyClick = useCallback((event: MouseEvent<HTMLTableSectionElement>): void => {
    const cell = (event.target as HTMLElement | null)?.closest<HTMLTableCellElement>("td[data-row][data-col]");
    if (!cell) return;
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    if (!Number.isFinite(row) || !Number.isFinite(col)) return;
    setSelected((current) => (current.row === row && current.col === col ? current : { row, col }));
  }, []);

  const selectedCell = sheet?.rows[selected.row]?.[selected.col];
  const formulaBarValue = selectedCell?.formula ?? selectedCell?.text ?? "";

  const copySelected = useCallback((): void => {
    if (!formulaBarValue) return;
    void navigator.clipboard?.writeText(formulaBarValue).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  }, [formulaBarValue]);

  const virtualPlan = useMemo(() => {
    const hasPinnedFirstRow = freezeHeader && visibleRowIndices[0] === 0;
    const bodyStart = hasPinnedFirstRow ? 1 : 0;
    const bodyCount = visibleRowIndices.length - bodyStart;
    if (bodyCount <= SHEET_VIRTUAL_THRESHOLD) {
      return {
        pinnedFirstRow: hasPinnedFirstRow ? 0 : undefined,
        rows: visibleRowIndices.slice(bodyStart),
        topSpacerHeight: 0,
        bottomSpacerHeight: 0
      };
    }
    const visibleCount = Math.ceil(scrollState.height / SHEET_ESTIMATED_ROW_HEIGHT);
    const rawStart = Math.max(0, Math.floor(scrollState.top / SHEET_ESTIMATED_ROW_HEIGHT) - SHEET_VIRTUAL_OVERSCAN);
    const rawEnd = Math.min(bodyCount, rawStart + visibleCount + SHEET_VIRTUAL_OVERSCAN * 2);
    let start = rawStart;
    if (mergeTopByRow && !needle) {
      for (let i = rawStart; i < rawEnd; i += 1) {
        const rowIdx = visibleRowIndices[bodyStart + i]!;
        const topRow = mergeTopByRow[rowIdx] ?? rowIdx;
        if (topRow < visibleRowIndices[bodyStart + start]!) {
          start = Math.max(0, topRow - bodyStart);
        }
      }
    }
    return {
      pinnedFirstRow: hasPinnedFirstRow ? 0 : undefined,
      rows: visibleRowIndices.slice(bodyStart + start, bodyStart + rawEnd),
      topSpacerHeight: start * SHEET_ESTIMATED_ROW_HEIGHT,
      bottomSpacerHeight: Math.max(0, (bodyCount - rawEnd) * SHEET_ESTIMATED_ROW_HEIGHT)
    };
  }, [freezeHeader, visibleRowIndices, scrollState.top, scrollState.height, mergeTopByRow, needle]);

  if (loading) {
    return (
      <div className="preview-empty-state">
        <LoaderCircle size={20} className="spinning" />
        <span>正在解析电子表格…</span>
      </div>
    );
  }
  if (error || !sheet) {
    return (
      <OfficeFallback
        title="表格无法解析"
        message={error ?? "工作簿中未检测到有效工作表。"}
        workspace={workspace}
        relativePath={relativePath}
      />
    );
  }

  return (
    <div className="office-sheet-root">
      <div className="office-formula-bar">
        <span className="office-cell-ref" title="当前选中单元格">{cellAddress(selected.row, selected.col)}</span>
        <span className="office-formula-fx" aria-hidden="true">fx</span>
        <span className="office-formula-value" title={formulaBarValue}>{formulaBarValue || "（空）"}</span>
        {formulaBarValue && (
          <button type="button" className="office-icon-btn" title="复制单元格内容" aria-label="复制单元格内容" onClick={copySelected}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
        )}
      </div>
      {sheet.truncated && (
        <div className="office-banner">
          <AlertCircle size={13} />
          <span>工作表规模较大（{sheet.totalRows > sheet.rows.length ? `超过 ${sheet.rows.length.toLocaleString("zh-CN")} 行` : `共 ${sheet.totalRows.toLocaleString("zh-CN")} 行`} × {sheet.totalCols} 列），当前预览前 {sheet.rows.length.toLocaleString("zh-CN")} 行 × {sheet.colWidths.length} 列；完整内容请用系统表格软件打开。</span>
        </div>
      )}
      <div className="office-sheet-scroll" ref={scrollRef} onScroll={handleScroll}>
        {sheet.rows.length === 0 ? (
          <div className="preview-empty-state"><span>当前工作表为空</span></div>
        ) : (
          <table className="office-sheet-table">
            <colgroup>
              <col style={{ width: 46 }} />
              {sheet.colWidths.map((width, colIdx) => <col key={colIdx} style={{ width }} />)}
            </colgroup>
            <thead>
              <tr>
                <th className="office-sheet-corner" aria-label="行号" />
                {sheet.colWidths.map((_, colIdx) => (
                  <th key={colIdx} className={selected.col === colIdx ? "active" : undefined}>{columnLabel(colIdx)}</th>
                ))}
              </tr>
            </thead>
            <tbody onClick={handleBodyClick}>
              {virtualPlan.pinnedFirstRow !== undefined && (() => {
                const rowIdx = virtualPlan.pinnedFirstRow;
                const row = sheet.rows[rowIdx]!;
                return (
                  <tr key={rowIdx} className="office-sheet-frozen-row">
                    <th className={`office-sheet-rownum${selected.row === rowIdx ? " active" : ""}`}>{rowIdx + 1}</th>
                    {row.map((cell, colIdx) => {
                      const key = cellCoordKey(rowIdx, colIdx);
                      if (sheet.hiddenCells.has(key)) return null;
                      const span = sheet.merges.get(key);
                      const isSelected = selected.row === rowIdx && selected.col === colIdx;
                      return (
                        <td
                          key={colIdx}
                          data-row={rowIdx}
                          data-col={colIdx}
                          rowSpan={span?.rowSpan}
                          colSpan={span?.colSpan}
                          className={`${cell.numeric ? "num" : ""}${isSelected ? " selected" : ""}`}
                          title={cell.formula ? `${cell.text} (${cell.formula})` : cell.text}
                        >
                          {cell.text}
                        </td>
                      );
                    })}
                  </tr>
                );
              })()}
              {virtualPlan.topSpacerHeight > 0 && (
                <tr aria-hidden="true" className="office-sheet-spacer">
                  <td colSpan={sheet.colWidths.length + 1} style={{ height: virtualPlan.topSpacerHeight, padding: 0, border: 0 }} />
                </tr>
              )}
              {virtualPlan.rows.map((rowIdx) => {
                const row = sheet.rows[rowIdx]!;
                return (
                  <tr key={rowIdx}>
                    <th className={`office-sheet-rownum${selected.row === rowIdx ? " active" : ""}`}>{rowIdx + 1}</th>
                    {row.map((cell, colIdx) => {
                      const key = cellCoordKey(rowIdx, colIdx);
                      if (sheet.hiddenCells.has(key)) return null;
                      const span = sheet.merges.get(key);
                      const isSelected = selected.row === rowIdx && selected.col === colIdx;
                      return (
                        <td
                          key={colIdx}
                          data-row={rowIdx}
                          data-col={colIdx}
                          rowSpan={span?.rowSpan}
                          colSpan={span?.colSpan}
                          className={`${cell.numeric ? "num" : ""}${isSelected ? " selected" : ""}`}
                          title={cell.formula ? `${cell.text} (${cell.formula})` : cell.text}
                        >
                          {cell.text}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {virtualPlan.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" className="office-sheet-spacer">
                  <td colSpan={sheet.colWidths.length + 1} style={{ height: virtualPlan.bottomSpacerHeight, padding: 0, border: 0 }} />
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
      {workbook && workbook.sheets.length > 0 && (
        <div className="office-sheet-tabs" role="tablist" aria-label="工作表">
          {workbook.sheets.map((item, idx) => (
            <button
              key={`${item.name}-${idx}`}
              type="button"
              role="tab"
              aria-selected={idx === activeSheet}
              className={`office-sheet-tab${idx === activeSheet ? " active" : ""}`}
              onClick={() => { setActiveSheet(idx); setSelected({ row: 0, col: 0 }); }}
            >
              {item.name}
            </button>
          ))}
          <span className="office-sheet-meta">
            {needle ? `匹配 ${visibleRowIndices.length} / ${sheet.rows.length} 行` : `${sheet.totalRows.toLocaleString("zh-CN")} 行 × ${sheet.totalCols} 列`}
          </span>
        </div>
      )}
    </div>
  );
}

/** 本机 Office/WPS/LibreOffice 高保真 PDF 预览器（复用 Chromium 内置 PDF 查看器）。 */
function HighFidelityPdfViewer({
  workspace,
  relativePath,
  name,
  canFallbackLight,
  onFallbackLight,
  onEngineResolved
}: {
  workspace: string;
  relativePath: string;
  name: string;
  canFallbackLight: boolean;
  onFallbackLight?(): void;
  onEngineResolved?(engine?: "libreoffice" | "ms-office" | "wps"): void;
}): ReactNode {
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<OfficePdfConvertResult>();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setResult(undefined);
    onEngineResolved?.(undefined);
    const convert = window.piDesktop.convertOfficeToPdf;
    if (!convert) {
      setResult({ ok: false, reason: "no-engine", message: "当前环境不支持本机高保真 PDF 转换" });
      setLoading(false);
      return;
    }
    void convert(workspace, relativePath)
      .then((res) => {
        if (cancelled) return;
        setResult(res);
        if (res.ok) onEngineResolved?.(res.engine);
      })
      .catch((error) => {
        if (cancelled) return;
        setResult({ ok: false, reason: "failed", message: error instanceof Error ? error.message : "转换失败" });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, relativePath, onEngineResolved]);

  if (loading) {
    return (
      <div className="preview-empty-state">
        <LoaderCircle size={20} className="spinning" />
        <span>正在调用本机办公引擎生成高保真 PDF…</span>
      </div>
    );
  }
  if (!result?.ok) {
    return (
      <OfficeFallback
        title={result?.reason === "no-engine" ? "本机未检测到 PDF 转换引擎" : "高保真 PDF 生成失败"}
        message={result?.message ?? "无法完成转换"}
        workspace={workspace}
        relativePath={relativePath}
        altActionLabel={canFallbackLight ? "返回轻预览" : undefined}
        onAltAction={canFallbackLight ? onFallbackLight : undefined}
      />
    );
  }
  return <div className="preview-pdf office-pdf-container"><iframe src={result.url} title={name} /></div>;
}

export function OfficePreview({ file, workspace }: { file: WorkspaceFilePreview; workspace?: string }): ReactNode {
  const format: OfficeFileFormat = file.officeFormat ?? "docx";
  const root = file.workspace ?? workspace;
  const forcePdf = requiresPdfFidelity(format);
  const canUsePdf = supportsPdfFidelity(format);
  const [pdfMode, setPdfMode] = useState(forcePdf);
  const [pdfEngine, setPdfEngine] = useState<"libreoffice" | "ms-office" | "wps" | undefined>();
  const [zoom, setZoom] = useState(100);
  const [pptMode, setPptMode] = useState<PptxViewMode>("slide");
  const [pptZoomMode, setPptZoomMode] = useState<PptxZoomMode>("fit");
  const [pptCustomZoom, setPptCustomZoom] = useState(100);
  const [pptEffectivePercent, setPptEffectivePercent] = useState(100);
  const [showThumbRail, setShowThumbRail] = useState(true);
  const [slideCount, setSlideCount] = useState(0);
  const [slideIndex, setSlideIndex] = useState(0);
  const [scrollRequestToken, setScrollRequestToken] = useState(0);
  const [freezeHeader, setFreezeHeader] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");

  // 切换不同文件时重置局部视图状态。
  useEffect(() => {
    setPdfMode(requiresPdfFidelity(format));
    setPdfEngine(undefined);
    setZoom(100);
    setPptMode("slide");
    setPptZoomMode("fit");
    setPptCustomZoom(100);
    setPptEffectivePercent(100);
    setShowThumbRail(true);
    setSlideCount(0);
    setSlideIndex(0);
    setScrollRequestToken(0);
    setSearchQuery("");
  }, [file.relativePath, format]);

  const stepPptZoom = useCallback((delta: -1 | 1): void => {
    const next = stepPptxZoom(pptEffectivePercent, delta);
    setPptCustomZoom(next);
    setPptZoomMode("custom");
  }, [pptEffectivePercent]);

  const resetPptZoom = useCallback((): void => {
    setPptZoomMode("fit");
  }, []);

  const togglePptFitMode = useCallback((): void => {
    setPptZoomMode((current) => (current === "fit" ? "fit-width" : "fit"));
  }, []);

  const stepPptSlide = useCallback((delta: -1 | 1): void => {
    setSlideIndex((current) => clampSlideIndex(current + delta, slideCount));
    if (pptMode === "list") {
      setScrollRequestToken((token) => token + 1);
    }
  }, [slideCount, pptMode]);

  if (!root) {
    return <div className="preview-empty preview-error"><FileText size={28} /><strong>Office 预览需要有效工作区路径</strong><span>{file.name}</span></div>;
  }

  const fileUrl = workspaceFilePreviewUrl(root, file.relativePath);

  const openDefault = (): void => {
    if (window.piDesktop.openWorkspaceFileDefault) {
      void window.piDesktop.openWorkspaceFileDefault(root, file.relativePath).catch(() => {
        void window.piDesktop.revealInExplorer(root, file.relativePath).catch(() => undefined);
      });
    } else {
      void window.piDesktop.revealInExplorer(root, file.relativePath).catch(() => undefined);
    }
  };
  const reveal = (): void => {
    void window.piDesktop.revealInExplorer(root, file.relativePath).catch(() => undefined);
  };

  const stepZoom = (delta: number): void => {
    const idx = ZOOM_STEPS.indexOf(zoom);
    const nextIdx = Math.max(0, Math.min(ZOOM_STEPS.length - 1, (idx < 0 ? 2 : idx) + delta));
    setZoom(ZOOM_STEPS[nextIdx]!);
  };

  return (
    <div className="office-preview-shell">
      <div className="office-toolbar">
        <div className="office-toolbar-group">
          <span className={`office-format-pill format-${format}`}>{format.toUpperCase()}</span>
          {pdfMode && pdfEngine && (
            <span className="office-engine-pill" title={`由本机 ${ENGINE_LABELS[pdfEngine]} 渲染为高保真 PDF`}>
              <Sparkles size={11} />{ENGINE_LABELS[pdfEngine]}
            </span>
          )}
          {!pdfMode && format === "docx" && (
            <div className="office-zoom-controls">
              <button type="button" className="office-icon-btn" title="缩小" aria-label="缩小" disabled={zoom <= ZOOM_STEPS[0]!} onClick={() => stepZoom(-1)}><ZoomOut size={14} /></button>
              <span className="office-zoom-label">{zoom}%</span>
              <button type="button" className="office-icon-btn" title="放大" aria-label="放大" disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]!} onClick={() => stepZoom(1)}><ZoomIn size={14} /></button>
            </div>
          )}
          {!pdfMode && format === "pptx" && (
            <>
              <div className="office-segmented" role="group" aria-label="幻灯片视图模式">
                <button
                  type="button"
                  className={`office-segmented-btn${pptMode === "slide" ? " active" : ""}`}
                  title="单页演示视图"
                  onClick={() => setPptMode("slide")}
                >
                  <Presentation size={12} />单页
                </button>
                <button
                  type="button"
                  className={`office-segmented-btn${pptMode === "list" ? " active" : ""}`}
                  title="满幅连续滚动视图"
                  onClick={() => setPptMode("list")}
                >
                  <Rows3 size={12} />连续
                </button>
                <button
                  type="button"
                  className={`office-segmented-btn${pptMode === "grid" ? " active" : ""}`}
                  title="多页网格总览"
                  onClick={() => setPptMode("grid")}
                >
                  <LayoutGrid size={12} />网格
                </button>
              </div>
              {pptMode === "slide" && slideCount > 1 && (
                <button
                  type="button"
                  className={`office-icon-btn${showThumbRail ? " active" : ""}`}
                  title={showThumbRail ? "隐藏缩略图栏" : "显示缩略图栏"}
                  aria-label={showThumbRail ? "隐藏缩略图栏" : "显示缩略图栏"}
                  aria-pressed={showThumbRail}
                  onClick={() => setShowThumbRail((current) => !current)}
                >
                  <PanelLeft size={14} />
                </button>
              )}
              {slideCount > 0 && pptMode !== "grid" && (
                <div className="office-zoom-controls">
                  <button type="button" className="office-icon-btn" aria-label="上一页" title="上一页" disabled={slideIndex <= 0} onClick={() => stepPptSlide(-1)}><ChevronLeft size={14} /></button>
                  <span className="office-zoom-label">{slideIndex + 1} / {slideCount}</span>
                  <button type="button" className="office-icon-btn" aria-label="下一页" title="下一页" disabled={slideIndex >= slideCount - 1} onClick={() => stepPptSlide(1)}><ChevronRight size={14} /></button>
                </div>
              )}
              {slideCount > 0 && pptMode === "grid" && (
                <span className="office-engine-pill">共 {slideCount} 页</span>
              )}
            </>
          )}
          {isSpreadsheetFormat(format) && (
            <>
              <label className="office-search-box">
                <Search size={12} aria-hidden="true" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder="筛选当前表…"
                  aria-label="筛选当前工作表"
                />
              </label>
              <button
                type="button"
                className={`office-chip-btn${freezeHeader ? " active" : ""}`}
                title="冻结首行便于对照表头"
                onClick={() => setFreezeHeader((current) => !current)}
              >
                <Lock size={12} />冻结首行
              </button>
            </>
          )}
        </div>
        <div className="office-toolbar-group">
          {!pdfMode && format === "pptx" && slideCount > 0 && pptMode !== "grid" && (
            <>
              <div className="office-zoom-controls">
                <button
                  type="button"
                  className="office-icon-btn"
                  title="缩小 (Ctrl+-)"
                  aria-label="缩小"
                  disabled={pptZoomMode === "custom" && pptCustomZoom <= PPTX_MIN_ZOOM}
                  onClick={() => stepPptZoom(-1)}
                >
                  <ZoomOut size={14} />
                </button>
                <button
                  type="button"
                  className="office-zoom-reset-btn"
                  title="点击重置为适应窗口 (Ctrl+0)"
                  onClick={resetPptZoom}
                >
                  {pptEffectivePercent}%
                </button>
                <button
                  type="button"
                  className="office-icon-btn"
                  title="放大 (Ctrl+=)"
                  aria-label="放大"
                  disabled={pptZoomMode === "custom" && pptCustomZoom >= PPTX_MAX_ZOOM}
                  onClick={() => stepPptZoom(1)}
                >
                  <ZoomIn size={14} />
                </button>
              </div>
              <button
                type="button"
                className={`office-chip-btn${pptZoomMode !== "custom" ? " active" : ""}`}
                title={pptZoomMode === "fit" ? "当前适应窗口，点击切换为适应宽度" : "切换为适应窗口"}
                onClick={togglePptFitMode}
              >
                <Maximize2 size={11} />{pptZoomMode === "fit-width" ? "适宽" : "适应"}
              </button>
            </>
          )}
          {canUsePdf && !forcePdf && (
            <button
              type="button"
              className={`office-chip-btn${pdfMode ? " active" : ""}`}
              title={pdfMode ? "切换回快速轻预览" : "调用本机 Office / WPS / LibreOffice 生成原厂排版 PDF"}
              onClick={() => setPdfMode((current) => !current)}
            >
              <Sparkles size={12} />{pdfMode ? "返回轻预览" : "高保真 PDF"}
            </button>
          )}
          <button type="button" className="office-icon-btn" title="用系统默认应用打开" aria-label="用系统默认应用打开" onClick={openDefault}>
            <ExternalLink size={14} />
          </button>
          <button type="button" className="office-icon-btn" title="在资源管理器中显示" aria-label="在资源管理器中显示" onClick={reveal}>
            <FolderOpen size={14} />
          </button>
        </div>
      </div>

      <div className="office-preview-body">
        {pdfMode ? (
          <HighFidelityPdfViewer
            workspace={root}
            relativePath={file.relativePath}
            name={file.name}
            canFallbackLight={!forcePdf}
            onFallbackLight={() => setPdfMode(false)}
            onEngineResolved={setPdfEngine}
          />
        ) : format === "docx" ? (
          <DocxLightViewer
            fileUrl={fileUrl}
            zoom={zoom}
            workspace={root}
            relativePath={file.relativePath}
            onSwitchPdf={() => setPdfMode(true)}
          />
        ) : format === "pptx" ? (
          <PptxLightViewer
            fileUrl={fileUrl}
            viewMode={pptMode}
            zoomMode={pptZoomMode}
            customZoom={pptCustomZoom}
            showThumbRail={showThumbRail}
            slideIndex={slideIndex}
            scrollRequestToken={scrollRequestToken}
            onSlideCountChange={setSlideCount}
            onSlideIndexChange={setSlideIndex}
            onViewModeChange={setPptMode}
            onZoomStep={stepPptZoom}
            onZoomReset={resetPptZoom}
            onEffectivePercentChange={setPptEffectivePercent}
            workspace={root}
            relativePath={file.relativePath}
            onSwitchPdf={() => setPdfMode(true)}
          />
        ) : isSpreadsheetFormat(format) ? (
          <SpreadsheetViewer
            fileUrl={fileUrl}
            format={format}
            workspace={root}
            relativePath={file.relativePath}
            freezeHeader={freezeHeader}
            searchQuery={searchQuery}
          />
        ) : (
          <OfficeFallback
            title="暂不支持内置预览此格式"
            message="请使用系统默认应用打开查看。"
            workspace={root}
            relativePath={file.relativePath}
          />
        )}
      </div>
    </div>
  );
}
