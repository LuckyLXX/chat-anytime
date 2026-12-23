import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import {
  DIFF_REVIEW_QUICK_TAGS,
  extractDiffRangeExcerpt,
  formatDiffAnchor,
  parseUnifiedDiff,
  type ParsedDiffLine,
  type ReviewAnnotation,
  type ReviewAnnotationInput
} from "../lib/review-annotations";

function lineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "diff-meta";
  if (line.startsWith("@@")) return "diff-hunk";
  if (line.startsWith("+")) return "diff-add";
  if (line.startsWith("-")) return "diff-remove";
  return "diff-context";
}

function rowClass(kind: ParsedDiffLine["kind"]): string {
  if (kind === "meta") return "diff-meta";
  if (kind === "hunk") return "diff-hunk";
  if (kind === "add") return "diff-add";
  if (kind === "remove") return "diff-remove";
  return "diff-context";
}

export interface DiffViewProps {
  patch: string;
  source?: string;
  annotations?: readonly ReviewAnnotation[];
  locateRequest?: { annotationId: string; token: number };
  onAddAnnotation?(input: ReviewAnnotationInput): void;
  onUpdateAnnotation?(id: string, note: string): void;
  onDeleteAnnotation?(id: string): void;
}

interface ActiveRange {
  hunkIndex: number;
  side: "new" | "old";
  startLine: number;
  endLine: number;
}

export function DiffView({
  patch,
  source = "变更",
  annotations,
  locateRequest,
  onAddAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation
}: DiffViewProps): ReactNode {
  const reviewEnabled = Boolean(onAddAnnotation);
  const parsedLines = useMemo(() => (reviewEnabled ? parseUnifiedDiff(patch) : []), [patch, reviewEnabled]);
  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of parsedLines) {
      if (line.kind === "add") added += 1;
      else if (line.kind === "remove") removed += 1;
    }
    return { added, removed };
  }, [parsedLines]);

  const [activeRange, setActiveRange] = useState<ActiveRange | null>(null);
  const [draftNote, setDraftNote] = useState("");
  const [selectedTag, setSelectedTag] = useState<string>("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [pulsingRowIndex, setPulsingRowIndex] = useState<number | null>(null);
  const editorInputRef = useRef<HTMLTextAreaElement | null>(null);
  const rowRefs = useRef(new Map<number, HTMLDivElement>());
  const pulseTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (activeRange) {
      editorInputRef.current?.focus();
    }
  }, [activeRange]);

  useEffect(() => () => {
    if (pulseTimerRef.current !== undefined) window.clearTimeout(pulseTimerRef.current);
  }, []);

  // 按定位请求滚动并脉冲高亮目标行。
  useEffect(() => {
    if (!reviewEnabled || !locateRequest || !annotations?.length) return;
    const target = annotations.find((item) => item.id === locateRequest.annotationId);
    if (!target || target.kind !== "diff") return;
    const targetLine = target.lineEnd ?? target.lineStart;
    if (targetLine === undefined) return;
    const side = target.lineSide ?? "new";
    const matched = parsedLines.find((line) => {
      if (!line.commentable) return false;
      return side === "old"
        ? line.kind === "remove" && line.oldLine === targetLine
        : line.kind !== "remove" && line.newLine === targetLine;
    });
    if (!matched) return;
    const node = rowRefs.current.get(matched.index);
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    setPulsingRowIndex(matched.index);
    if (pulseTimerRef.current !== undefined) window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setPulsingRowIndex(null), 1600);
  }, [annotations, locateRequest, parsedLines, reviewEnabled]);

  if (!reviewEnabled) {
    return (
      <pre className="diff-view">
        {patch.split("\n").map((line, index) => (
          <span className={lineClass(line)} key={`${index}-${line.slice(0, 20)}`}>{line || " "}{"\n"}</span>
        ))}
      </pre>
    );
  }

  const diffAnnotations = annotations ?? [];
  const lo = activeRange ? Math.min(activeRange.startLine, activeRange.endLine) : null;
  const hi = activeRange ? Math.max(activeRange.startLine, activeRange.endLine) : null;

  const annotationsForLine = (line: ParsedDiffLine): ReviewAnnotation[] => {
    if (!line.commentable || line.anchorLine === undefined || !line.anchorSide) return [];
    return diffAnnotations.filter((item) => {
      if (item.kind !== "diff") return false;
      const itemSide = item.lineSide ?? "new";
      const itemEnd = item.lineEnd ?? item.lineStart;
      return itemSide === line.anchorSide && itemEnd === line.anchorLine;
    });
  };

  const isLineAnnotated = (line: ParsedDiffLine): boolean => {
    if (!line.commentable || line.anchorLine === undefined || !line.anchorSide) return false;
    return diffAnnotations.some((item) => {
      if (item.kind !== "diff" || item.lineStart === undefined) return false;
      const itemSide = item.lineSide ?? "new";
      if (itemSide !== line.anchorSide) return false;
      const start = Math.min(item.lineStart, item.lineEnd ?? item.lineStart);
      const end = Math.max(item.lineStart, item.lineEnd ?? item.lineStart);
      return line.anchorLine! >= start && line.anchorLine! <= end;
    });
  };

  const isLineInActiveRange = (line: ParsedDiffLine): boolean => {
    if (!activeRange || lo === null || hi === null || !line.commentable) return false;
    if (line.hunkIndex !== activeRange.hunkIndex || line.anchorSide !== activeRange.side) return false;
    return line.anchorLine !== undefined && line.anchorLine >= lo && line.anchorLine <= hi;
  };

  const handleOpenEditor = (event: ReactMouseEvent<HTMLButtonElement>, line: ParsedDiffLine): void => {
    if (!line.commentable || line.anchorLine === undefined || !line.anchorSide) return;
    if (
      event.shiftKey
      && activeRange
      && activeRange.hunkIndex === line.hunkIndex
      && activeRange.side === line.anchorSide
    ) {
      setActiveRange({
        hunkIndex: line.hunkIndex,
        side: line.anchorSide,
        startLine: activeRange.startLine,
        endLine: line.anchorLine
      });
      return;
    }
    setActiveRange({
      hunkIndex: line.hunkIndex,
      side: line.anchorSide,
      startLine: line.anchorLine,
      endLine: line.anchorLine
    });
    setDraftNote("");
    setSelectedTag("");
  };

  const closeEditor = (): void => {
    setActiveRange(null);
    setDraftNote("");
    setSelectedTag("");
  };

  const submitDraft = (): void => {
    if (!activeRange || !onAddAnnotation) return;
    const raw = draftNote.trim();
    const note = raw
      ? (selectedTag ? `【${selectedTag}】${raw}` : raw)
      : (selectedTag ? `【${selectedTag}】请复核此处改动` : "");
    if (!note) {
      editorInputRef.current?.focus();
      return;
    }
    const startLine = Math.min(activeRange.startLine, activeRange.endLine);
    const endLine = Math.max(activeRange.startLine, activeRange.endLine);
    const excerpt = extractDiffRangeExcerpt(parsedLines, activeRange.hunkIndex, activeRange.side, startLine, endLine);
    onAddAnnotation({
      kind: "diff",
      source,
      anchor: formatDiffAnchor(source, startLine, endLine, activeRange.side),
      lineStart: startLine,
      lineEnd: endLine,
      lineSide: activeRange.side,
      ...(excerpt ? { excerpt } : {}),
      note
    });
    closeEditor();
  };

  const fileLabel = source.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) ?? source;

  return (
    <div className="diff-review-view">
      <div className="diff-review-header">
        <div className="diff-review-header-main">
          <span className="diff-review-file" title={source}>{fileLabel}</span>
          <span className="diff-review-stat-add">+{stats.added}</span>
          <span className="diff-review-stat-del">-{stats.removed}</span>
          <span className="diff-review-tip">悬停点 + 批注，Shift+点击选范围</span>
        </div>
        {activeRange && lo !== null && hi !== null && hi > lo && (
          <div className="diff-review-range-pill">
            <span>{`已选 ${activeRange.side === "old" ? "旧" : ""}L${lo}–L${hi}`}</span>
            <button type="button" onClick={closeEditor}>取消</button>
          </div>
        )}
      </div>
      <div className="diff-review-body">
        {parsedLines.map((line) => {
          if (line.kind === "meta" || line.kind === "hunk") {
            return (
              <div className={`diff-review-meta-row ${rowClass(line.kind)}`} key={`${line.index}-${line.kind}`}>
                {line.raw || " "}
              </div>
            );
          }

          const lineAnnos = annotationsForLine(line);
          const inRange = isLineInActiveRange(line);
          const annotated = isLineAnnotated(line);
          const editorHere = Boolean(
            activeRange
            && hi !== null
            && line.hunkIndex === activeRange.hunkIndex
            && line.anchorSide === activeRange.side
            && line.anchorLine === hi
          );

          return (
            <Fragment key={`${line.index}-${line.kind}-${line.oldLine ?? "n"}-${line.newLine ?? "o"}`}>
              <div
                ref={(node) => {
                  if (node) rowRefs.current.set(line.index, node);
                  else rowRefs.current.delete(line.index);
                }}
                className={`diff-review-row ${rowClass(line.kind)}${inRange ? " is-range-selected" : ""}${annotated ? " is-annotated" : ""}${pulsingRowIndex === line.index ? " review-locate-pulse" : ""}`}
                data-diff-line={line.anchorLine}
                data-diff-side={line.anchorSide}
              >
                <span className="diff-review-ln">{line.oldLine ?? ""}</span>
                <span className="diff-review-ln">{line.newLine ?? ""}</span>
                <span className="diff-review-gutter-action">
                  <button
                    type="button"
                    className="diff-review-add-btn"
                    aria-label="在此行添加批注"
                    title="添加行级批注（Shift+点击选择多行范围）"
                    onClick={(event) => handleOpenEditor(event, line)}
                  >
                    <Plus size={11} />
                  </button>
                </span>
                <span className="diff-review-code">
                  <span className="diff-review-prefix">{line.prefix}</span>
                  {line.text || " "}
                </span>
              </div>

              {lineAnnos.map((anno) => {
                const indexInList = diffAnnotations.indexOf(anno) + 1;
                const isEditing = editingId === anno.id;
                return (
                  <div className="diff-review-inline-card" key={anno.id}>
                    <div className="diff-review-inline-card-head">
                      <span className="diff-review-inline-badge">{`#${indexInList}`}</span>
                      <span className="diff-review-inline-anchor">{anno.anchor}</span>
                      <div className="diff-review-inline-actions">
                        {onUpdateAnnotation && !isEditing && (
                          <button
                            type="button"
                            aria-label="编辑批注"
                            onClick={() => {
                              setEditingId(anno.id);
                              setEditingDraft(anno.note);
                            }}
                          >
                            <Pencil size={11} />
                          </button>
                        )}
                        {onDeleteAnnotation && (
                          <button
                            type="button"
                            aria-label="删除批注"
                            onClick={() => onDeleteAnnotation(anno.id)}
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                    {isEditing ? (
                      <div className="diff-review-inline-edit">
                        <textarea
                          rows={2}
                          value={editingDraft}
                          onChange={(event) => setEditingDraft(event.target.value)}
                        />
                        <div className="diff-review-inline-edit-actions">
                          <button type="button" onClick={() => setEditingId(null)}>取消</button>
                          <button
                            type="button"
                            className="primary"
                            onClick={() => {
                              const next = editingDraft.trim();
                              if (next) onUpdateAnnotation?.(anno.id, next);
                              setEditingId(null);
                            }}
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="diff-review-inline-note">{anno.note}</div>
                    )}
                  </div>
                );
              })}

              {editorHere && activeRange && lo !== null && hi !== null && (
                <div className="diff-review-editor">
                  <div className="diff-review-editor-head">
                    <span className="diff-review-editor-anchor">
                      {formatDiffAnchor(source, lo, hi, activeRange.side)}
                    </span>
                    <div className="diff-review-quick-tags">
                      {DIFF_REVIEW_QUICK_TAGS.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className={`diff-review-tag${selectedTag === tag ? " active" : ""}`}
                          onClick={() => setSelectedTag((current) => (current === tag ? "" : tag))}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                  </div>
                  <textarea
                    ref={editorInputRef}
                    rows={2}
                    placeholder="输入修改意见，Ctrl+Enter 加入批注篮"
                    value={draftNote}
                    onChange={(event) => setDraftNote(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                        event.preventDefault();
                        submitDraft();
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        closeEditor();
                      }
                    }}
                  />
                  <div className="diff-review-editor-actions">
                    <button type="button" onClick={closeEditor}>取消</button>
                    <button type="button" className="primary" onClick={submitDraft}>加入批注篮</button>
                  </div>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
