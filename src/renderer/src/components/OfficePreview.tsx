import { AlertCircle, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, FolderOpen, Layers, LoaderCircle, Lock, Search, Sparkles, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { OfficeFileFormat, OfficePdfConvertResult, WorkspaceFilePreview } from "../../../shared/protocol";
import { workspaceFilePreviewUrl } from "../../../shared/protocol";
import { cellAddress, cellCoordKey, columnLabel, parseSpreadsheetBuffer, type ParsedWorkbookData } from "../lib/office-sheet";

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

/** PowerPoint (.pptx) 纯前端渲染器（pptx-preview）。 */
function PptxLightViewer({
  fileUrl,
  mode,
  slideIndex,
  onSlideCountChange,
  onSlideIndexChange,
  workspace,
  relativePath,
  onSwitchPdf
}: {
  fileUrl: string;
  mode: "list" | "slide";
  slideIndex: number;
  onSlideCountChange(count: number): void;
  onSlideIndexChange(index: number): void;
  workspace?: string;
  relativePath: string;
  onSwitchPdf(): void;
}): ReactNode {
  const stageRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const previewerRef = useRef<{ renderSingleSlide(index: number): void; destroy(): void; slideCount: number } | null>(null);
  const bufferCacheRef = useRef<{ key: string; buffer: ArrayBuffer } | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => () => {
    bufferCacheRef.current = undefined;
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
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
        if (cancelled || !hostRef.current) return;
        previewerRef.current?.destroy();
        hostRef.current.innerHTML = "";
        const availableWidth = Math.max(420, Math.min(960, (stageRef.current?.clientWidth ?? 720) - 36));
        const height = Math.round(availableWidth * 9 / 16);
        const previewer = init(hostRef.current, { width: availableWidth, height, mode });
        previewerRef.current = previewer;
        await previewer.preview(buffer);
        if (cancelled) {
          previewer.destroy();
          return;
        }
        onSlideCountChange(previewer.slideCount ?? 0);
        onSlideIndexChange(0);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "PowerPoint 解析失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      previewerRef.current?.destroy();
      previewerRef.current = null;
    };
  }, [fileUrl, workspace, relativePath, mode, onSlideCountChange, onSlideIndexChange]);

  useEffect(() => {
    if (mode !== "slide") return;
    const previewer = previewerRef.current;
    if (!previewer || previewer.slideCount <= 0) return;
    const clamped = Math.max(0, Math.min(slideIndex, previewer.slideCount - 1));
    try {
      previewer.renderSingleSlide(clamped);
    } catch {
      // 忽略切页时的偶发 DOM 竞态。
    }
  }, [mode, slideIndex]);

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
    <div className="office-pptx-stage" ref={stageRef}>
      {loading && (
        <div className="office-loading-overlay">
          <LoaderCircle size={20} className="spinning" />
          <span>正在渲染幻灯片…</span>
        </div>
      )}
      <div className="office-pptx-host" ref={hostRef} />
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
  const [pptMode, setPptMode] = useState<"list" | "slide">("list");
  const [slideCount, setSlideCount] = useState(0);
  const [slideIndex, setSlideIndex] = useState(0);
  const [freezeHeader, setFreezeHeader] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");

  // 切换不同文件时重置局部视图状态。
  useEffect(() => {
    setPdfMode(requiresPdfFidelity(format));
    setPdfEngine(undefined);
    setZoom(100);
    setPptMode("list");
    setSlideCount(0);
    setSlideIndex(0);
    setSearchQuery("");
  }, [file.relativePath, format]);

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
              <button
                type="button"
                className={`office-chip-btn${pptMode === "slide" ? " active" : ""}`}
                title={pptMode === "list" ? "切换为单页翻页模式" : "切换为全页滚动列表"}
                onClick={() => setPptMode((current) => (current === "list" ? "slide" : "list"))}
              >
                <Layers size={13} />{pptMode === "list" ? "单页模式" : "列表模式"}
              </button>
              {pptMode === "slide" && slideCount > 0 && (
                <div className="office-zoom-controls">
                  <button type="button" className="office-icon-btn" aria-label="上一页" disabled={slideIndex <= 0} onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}><ChevronLeft size={14} /></button>
                  <span className="office-zoom-label">{slideIndex + 1} / {slideCount}</span>
                  <button type="button" className="office-icon-btn" aria-label="下一页" disabled={slideIndex >= slideCount - 1} onClick={() => setSlideIndex((i) => Math.min(slideCount - 1, i + 1))}><ChevronRight size={14} /></button>
                </div>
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
            mode={pptMode}
            slideIndex={slideIndex}
            onSlideCountChange={setSlideCount}
            onSlideIndexChange={setSlideIndex}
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
