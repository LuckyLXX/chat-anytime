import { ExternalLink, Square, X } from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ComputerPreviewFrame } from "../../../shared/protocol.js";

interface PreviewGeometry {
  left: number;
  top: number;
  width: number;
}

interface ComputerPreviewCardProps {
  frame: ComputerPreviewFrame;
  stackIndex: number;
  busy: boolean;
  onDismiss(sessionId: string, hwnd: number): void;
  onFocus(hwnd: number): void;
  onAbort(sessionId: string): void;
}

const MIN_WIDTH = 240;
const MAX_WIDTH = 640;
const DEFAULT_WIDTH = 340;
const EDGE_MARGIN = 14;

function initialGeometry(frame: ComputerPreviewFrame, stackIndex: number): PreviewGeometry {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const aspect = frame.width > 0 && frame.height > 0 ? frame.height / frame.width : 0.65;
  const width = Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, vw - EDGE_MARGIN * 2));
  const height = Math.round(width * aspect);
  const offset = stackIndex * 26;
  const left = Math.max(EDGE_MARGIN, vw - width - EDGE_MARGIN - offset);
  const top = Math.max(54, vh - height - 86 - offset);
  return { left, top, width };
}

function ComputerPreviewCard({ frame, stackIndex, busy, onDismiss, onFocus, onAbort }: ComputerPreviewCardProps): ReactNode {
  const [geom, setGeom] = useState<PreviewGeometry>(() => initialGeometry(frame, stackIndex));
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    mode: "move" | "resize";
    startX: number;
    startY: number;
    orig: PreviewGeometry;
  } | null>(null);

  const aspect = frame.width > 0 && frame.height > 0 ? Math.min(1.5, Math.max(0.35, frame.height / frame.width)) : 0.65;
  const height = Math.round(geom.width * aspect);

  function startMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if ((event.target as HTMLElement).closest("button,[data-pip-resize]")) return;
    dragRef.current = { mode: "move", startX: event.clientX, startY: event.clientY, orig: geom };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>): void {
    event.stopPropagation();
    dragRef.current = { mode: "resize", startX: event.clientX, startY: event.clientY, orig: geom };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const state = dragRef.current;
    if (!state) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;

    if (state.mode === "move") {
      const nextH = Math.round(state.orig.width * aspect);
      const left = Math.max(EDGE_MARGIN, Math.min(vw - state.orig.width - EDGE_MARGIN, state.orig.left + dx));
      const top = Math.max(40, Math.min(vh - nextH - EDGE_MARGIN, state.orig.top + dy));
      setGeom({ left, top, width: state.orig.width });
    } else {
      const maxAllowedW = Math.min(MAX_WIDTH, vw - state.orig.left - EDGE_MARGIN);
      const width = Math.max(MIN_WIDTH, Math.min(maxAllowedW, Math.round(state.orig.width + dx)));
      setGeom({ left: state.orig.left, top: state.orig.top, width });
    }
  }

  function endDrag(): void {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
  }

  const isSystem = frame.mode === "system";
  const pointerLeft = frame.point ? `${Math.max(0, Math.min(999, frame.point[0])) / 10}%` : undefined;
  const pointerTop = frame.point ? `${Math.max(0, Math.min(999, frame.point[1])) / 10}%` : undefined;

  return (
    <div
      className={`computer-pip-card${dragging ? " dragging" : ""}${isSystem ? " mode-system" : " mode-background"}`}
      data-control="computer-preview-float"
      style={{ left: `${geom.left}px`, top: `${geom.top}px`, width: `${geom.width}px`, height: `${height}px` }}
      onPointerDown={startMove}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <img
        className="computer-pip-image"
        src={frame.imageDataUrl}
        alt={frame.title}
        draggable={false}
      />

      {pointerLeft && pointerTop && (
        <>
          <span
            className="computer-pip-cursor"
            style={{ left: pointerLeft, top: pointerTop }}
            aria-hidden="true"
          />
          <span
            key={`${frame.updatedAt}-${pointerLeft}-${pointerTop}`}
            className="computer-pip-ripple"
            style={{ left: pointerLeft, top: pointerTop }}
            aria-hidden="true"
          />
        </>
      )}

      <div className="computer-pip-chrome">
        <span className="computer-pip-live-dot" aria-hidden="true" />
        <span className="computer-pip-title" title={`${frame.appName} · ${frame.title}`}>
          {frame.title || frame.appName}
        </span>
        <div className="computer-pip-actions">
          <button
            type="button"
            className="computer-pip-btn"
            data-control="computer-preview-focus"
            title="将此桌面窗口切到前台"
            onClick={() => onFocus(frame.hwnd)}
          >
            <ExternalLink size={12} />
          </button>
          {busy && (
            <button
              type="button"
              className="computer-pip-btn danger"
              title="停止当前 AI 操作"
              onClick={() => onAbort(frame.sessionId)}
            >
              <Square size={11} />
            </button>
          )}
          <button
            type="button"
            className="computer-pip-btn"
            data-control="computer-preview-close"
            title="本会话隐藏此窗口画中画（不影响后台操作）"
            onClick={() => onDismiss(frame.sessionId, frame.hwnd)}
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <div className="computer-pip-status">
        <span>{isSystem ? "L1 前台操控" : "L4 后台预览"}</span>
        {frame.actionLabel && <span className="computer-pip-action-label">{frame.actionLabel}</span>}
      </div>

      <div
        className="computer-pip-resize"
        data-pip-resize="true"
        title="拖拽缩放画中画"
        onPointerDown={startResize}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
    </div>
  );
}

export interface ComputerPreviewFloatProps {
  frames: readonly ComputerPreviewFrame[];
  busy: boolean;
  onDismiss(sessionId: string, hwnd: number): void;
  onFocus(hwnd: number): void;
  onAbort(sessionId: string): void;
}

/**
 * 渲染当前会话正在后台操控的桌面窗口实时画中画浮窗（零 Token、可拖拽缩放）。
 */
export function ComputerPreviewFloat({ frames, busy, onDismiss, onFocus, onAbort }: ComputerPreviewFloatProps): ReactNode {
  if (frames.length === 0) return null;
  return (
    <div className="computer-pip-layer" aria-label="后台桌面窗口实时预览">
      {frames.map((frame, index) => (
        <ComputerPreviewCard
          key={`${frame.sessionId}:${frame.hwnd}`}
          frame={frame}
          stackIndex={index}
          busy={busy}
          onDismiss={onDismiss}
          onFocus={onFocus}
          onAbort={onAbort}
        />
      ))}
    </div>
  );
}
