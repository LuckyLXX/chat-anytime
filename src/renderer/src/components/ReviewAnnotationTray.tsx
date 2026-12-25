import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Pencil, Send, Trash2, Undo2, X } from "lucide-react";
import { compileReviewAnnotationsPrompt, type ReviewAnnotation, type ReviewAnnotationKind } from "../lib/review-annotations";

function kindLabel(kind: ReviewAnnotationKind): string {
  switch (kind) {
    case "diff":
      return "DIFF";
    case "browser-element":
    case "browser-selection":
      return "浏览器";
    default:
      return "选区";
  }
}

export interface ReviewAnnotationTrayProps {
  annotations: readonly ReviewAnnotation[];
  undoMessage?: string;
  onLocate?(annotation: ReviewAnnotation): void;
  onUpdate?(id: string, note: string): void;
  onDelete?(id: string): void;
  onClear?(): void;
  onUndo?(): void;
  onDismissUndo?(): void;
  onSendAll?(): Promise<void>;
  onInsertAll?(): void;
}

export function ReviewAnnotationTray({
  annotations,
  undoMessage,
  onLocate,
  onUpdate,
  onDelete,
  onClear,
  onUndo,
  onDismissUndo,
  onSendAll,
  onInsertAll
}: ReviewAnnotationTrayProps): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"list" | "prompt">("list");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string>();

  const breakdown = useMemo(() => {
    let diff = 0;
    let selection = 0;
    let browser = 0;
    for (const item of annotations) {
      if (item.kind === "diff") diff += 1;
      else if (item.kind === "browser-element" || item.kind === "browser-selection") browser += 1;
      else selection += 1;
    }
    const parts: string[] = [];
    if (diff > 0) parts.push(`Diff ${diff}`);
    if (selection > 0) parts.push(`选区 ${selection}`);
    if (browser > 0) parts.push(`浏览器 ${browser}`);
    return parts.join(" · ");
  }, [annotations]);

  const compiledPrompt = useMemo(() => compileReviewAnnotationsPrompt(annotations) ?? "", [annotations]);

  if (annotations.length === 0) {
    if (!undoMessage) return null;
    return (
      <div className="review-tray-undo" data-preview-zone="review-tray" role="status">
        <span className="review-tray-undo-text">{undoMessage}</span>
        <div className="review-tray-undo-actions">
          {onUndo && (
            <button type="button" className="review-tray-undo-btn" onClick={onUndo}>
              <Undo2 size={12} />
              <span>撤销恢复</span>
            </button>
          )}
          {onDismissUndo && (
            <button type="button" className="review-tray-icon-btn" aria-label="关闭提示" onClick={onDismissUndo}>
              <X size={12} />
            </button>
          )}
        </div>
      </div>
    );
  }

  const handleSendAll = (): void => {
    if (!onSendAll || sending) return;
    setSending(true);
    setSendError(undefined);
    void onSendAll()
      .then(() => {
        setExpanded(false);
        setSendError(undefined);
      })
      .catch((reason: unknown) => {
        setSendError(reason instanceof Error && reason.message.trim() ? reason.message : "发送失败，请重试");
      })
      .finally(() => setSending(false));
  };

  return (
    <div className="review-tray" data-preview-zone="review-tray">
      {undoMessage && (
        <div className="review-tray-undo" role="status">
          <span className="review-tray-undo-text">{undoMessage}</span>
          <div className="review-tray-undo-actions">
            {onUndo && (
              <button type="button" className="review-tray-undo-btn" onClick={onUndo}>
                <Undo2 size={12} />
                <span>撤销恢复</span>
              </button>
            )}
            {onDismissUndo && (
              <button type="button" className="review-tray-icon-btn" aria-label="关闭提示" onClick={onDismissUndo}>
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      )}

      {expanded && (
        <div className="review-tray-drawer">
          <div className="review-tray-drawer-head">
            <div className="review-tray-tabs" role="tablist" aria-label="批注篮视图">
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === "list"}
                className={drawerTab === "list" ? "active" : ""}
                onClick={() => setDrawerTab("list")}
              >
                批注清单
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === "prompt"}
                className={drawerTab === "prompt" ? "active" : ""}
                onClick={() => setDrawerTab("prompt")}
              >
                预览 Prompt
              </button>
            </div>
            <span className="review-tray-drawer-hint">点击锚点可切标签定位</span>
          </div>

          {drawerTab === "list" ? (
            <div className="review-tray-list">
              {annotations.map((item, idx) => {
                const isEditing = editingId === item.id;
                return (
                  <div className="review-tray-card" key={item.id}>
                    <div className="review-tray-card-head">
                      <button
                        type="button"
                        className="review-tray-locate-btn"
                        title={`定位到 ${item.anchor}`}
                        onClick={() => onLocate?.(item)}
                      >
                        <span className="review-tray-index">{`#${idx + 1}`}</span>
                        <span className={`review-tray-kind is-${item.kind}`}>{kindLabel(item.kind)}</span>
                        <span className="review-tray-anchor">{item.anchor}</span>
                      </button>
                      <div className="review-tray-card-actions">
                        {onUpdate && !isEditing && (
                          <button
                            type="button"
                            className="review-tray-icon-btn"
                            aria-label="编辑批注"
                            onClick={() => {
                              setEditingId(item.id);
                              setEditingDraft(item.note);
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                        {onDelete && (
                          <button
                            type="button"
                            className="review-tray-icon-btn danger"
                            aria-label="删除批注"
                            onClick={() => onDelete(item.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                    {item.excerpt && <div className="review-tray-excerpt">{item.excerpt}</div>}
                    {isEditing ? (
                      <div className="review-tray-edit-box">
                        <textarea
                          rows={2}
                          value={editingDraft}
                          onChange={(event) => setEditingDraft(event.target.value)}
                        />
                        <div className="review-tray-edit-actions">
                          <button type="button" onClick={() => setEditingId(null)}>取消</button>
                          <button
                            type="button"
                            className="primary"
                            onClick={() => {
                              const next = editingDraft.trim();
                              if (next) onUpdate?.(item.id, next);
                              setEditingId(null);
                            }}
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="review-tray-note">{item.note}</div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="review-tray-prompt-wrap">
              <pre className="review-tray-prompt-pre">{compiledPrompt}</pre>
            </div>
          )}
        </div>
      )}

      {sendError && (
        <div className="review-tray-error" role="alert">
          <span>{sendError}</span>
          <button type="button" className="review-tray-icon-btn" aria-label="关闭错误提示" onClick={() => setSendError(undefined)}>
            <X size={12} />
          </button>
        </div>
      )}

      <div className="review-tray-bar">
        <div className="review-tray-bar-left">
          <button
            type="button"
            className="review-tray-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>批注篮</span>
            <span className="review-tray-count">{annotations.length}</span>
          </button>
          {breakdown && <span className="review-tray-breakdown">{breakdown}</span>}
        </div>
        <div className="review-tray-bar-right">
          <button
            type="button"
            className="review-tray-link-btn"
            onClick={() => {
              setExpanded(true);
              setDrawerTab("prompt");
            }}
          >
            Prompt
          </button>
          {onClear && (
            <button type="button" className="review-tray-link-btn danger" onClick={onClear}>
              清空
            </button>
          )}
          <div className="review-tray-split-cta">
            <button
              type="button"
              className="review-tray-send-btn"
              disabled={sending || !onSendAll}
              onClick={handleSendAll}
            >
              <Send size={12} />
              <span>{sending ? "发送中…" : `直接发送 (${annotations.length})`}</span>
            </button>
            {onInsertAll && (
              <button
                type="button"
                className="review-tray-insert-btn"
                title="填入左侧输入框（可补充总说明后再发）"
                onClick={onInsertAll}
              >
                填入
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
