import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, FileText, Maximize2, Trash2, X } from "lucide-react";
import { PASTED_TEXT_INLINE_MODEL_LIMIT, countTextLines, derivePastedTextTitle } from "../../../shared/pasted-text";
import { ExitWrap, useExitPresenceValue } from "./Presence";
import { useOverlayLayer } from "../lib/overlay-layers";

export type TextAttachmentModalTarget =
  | { mode: "edit"; id: string; name: string; content: string }
  | { mode: "view"; id: string; name: string; content: string };

interface TextAttachmentModalProps {
  target: TextAttachmentModalTarget | undefined;
  onClose(): void;
  onSave?(id: string, next: { name: string; content: string }): void;
  onInlineToEditor?(id: string, content: string): void;
  onDelete?(id: string): void;
}

/**
 * 粘贴长文本附件的展开查看 / 编辑弹窗（输入框行内胶囊与历史气泡共用）。
 *
 * 同样 portal 到 document.body 并向 `useOverlayLayer` 登记，避免被气泡
 * `content-visibility: auto` 裁切或被右侧原生 `WebContentsView` 内置浏览器遮挡。
 */
export function TextAttachmentModal({
  target,
  onClose,
  onSave,
  onInlineToEditor,
  onDelete
}: TextAttachmentModalProps): ReactNode {
  const presence = useExitPresenceValue(target, 160);
  const open = target !== undefined;
  useOverlayLayer(presence.rendered);

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!target) return;
    setTitle(target.name);
    setContent(target.content);
    setCopied(false);
    if (target.mode === "edit") {
      const frame = window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    return undefined;
  }, [target]);

  useEffect(() => {
    if (!open || !target) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (target?.mode === "edit" && (event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        onSave?.(target.id, {
          name: title.trim() || derivePastedTextTitle(content, 1),
          content
        });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, target, title, content, onClose, onSave]);

  const current = presence.value;
  if (!presence.rendered || !current || typeof document === "undefined") return null;

  const isEdit = current.mode === "edit";
  const displayTitle = isEdit ? title : current.name;
  const displayContent = isEdit ? content : current.content;
  const chars = displayContent.length;
  const lines = countTextLines(displayContent);

  async function copyContent(): Promise<void> {
    try {
      await navigator.clipboard.writeText(displayContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用时静默 */
    }
  }

  return createPortal(
    <ExitWrap exiting={presence.exiting}>
      <div className="modal-backdrop text-attachment-modal-backdrop" role="presentation" onMouseDown={onClose}>
        <div
          className="text-attachment-modal"
          role="dialog"
          aria-modal="true"
          aria-label={isEdit ? `编辑粘贴文本：${displayTitle || "粘贴文本"}` : `查看粘贴文本：${displayTitle || "粘贴文本"}`}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <header className="text-attachment-modal-head">
            <span className="text-attachment-modal-icon" aria-hidden="true"><FileText size={15} /></span>
            {isEdit ? (
              <input
                type="text"
                className="text-attachment-modal-title-input"
                aria-label="文本附件标题"
                value={title}
                placeholder="输入标题"
                onChange={(event) => setTitle(event.target.value)}
              />
            ) : (
              <strong className="text-attachment-modal-title">{displayTitle || "粘贴文本"}</strong>
            )}
            <span className="text-attachment-modal-stats">{`${chars} 字 · ${lines} 行`}</span>
            <button
              type="button"
              className="icon-button modal-close"
              title="关闭 (Esc)"
              aria-label="关闭文本附件弹窗"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </header>

          <div className="text-attachment-modal-subbar">
            <span>
              {isEdit
                ? (chars > PASTED_TEXT_INLINE_MODEL_LIMIT
                  ? `超过 ${PASTED_TEXT_INLINE_MODEL_LIMIT.toLocaleString()} 字：发送时自动落盘为 .pidesktop/attachments/*.txt，模型按需读取`
                  : "正文保序引用，发送时直出内容给模型，首轮即读")
                : "已发送消息中的粘贴文本全文（只读）"}
            </span>
            {isEdit && <span className="text-attachment-modal-shortcut">Ctrl+Enter 保存 · Esc 关闭</span>}
          </div>

          <div className="text-attachment-modal-body">
            {isEdit ? (
              <textarea
                ref={textareaRef}
                className="text-attachment-modal-editor"
                aria-label="粘贴文本内容"
                value={content}
                onChange={(event) => setContent(event.target.value)}
              />
            ) : (
              <pre className="text-attachment-modal-viewer">{displayContent}</pre>
            )}
          </div>

          <footer className="text-attachment-modal-footer">
            {isEdit ? (
              <>
                <div className="text-attachment-modal-footer-left">
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    onClick={() => onInlineToEditor?.(current.id, content)}
                  >
                    <Maximize2 size={13} />
                    <span>就地展开为正文</span>
                  </button>
                  <button
                    type="button"
                    className="secondary-button compact-button text-attachment-danger-btn"
                    onClick={() => onDelete?.(current.id)}
                  >
                    <Trash2 size={13} />
                    <span>删除附件</span>
                  </button>
                </div>
                <div className="text-attachment-modal-footer-right">
                  <button type="button" className="secondary-button compact-button" onClick={onClose}>取消</button>
                  <button
                    type="button"
                    className="primary-button compact-button"
                    onClick={() => onSave?.(current.id, {
                      name: title.trim() || derivePastedTextTitle(content, 1),
                      content
                    })}
                  >
                    保存修改
                  </button>
                </div>
              </>
            ) : (
              <div className="text-attachment-modal-footer-right">
                <button type="button" className="secondary-button compact-button" onClick={() => void copyContent()}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? "已复制" : "复制全文"}</span>
                </button>
                <button type="button" className="primary-button compact-button" onClick={onClose}>关闭</button>
              </div>
            )}
          </footer>
        </div>
      </div>
    </ExitWrap>,
    document.body
  );
}
