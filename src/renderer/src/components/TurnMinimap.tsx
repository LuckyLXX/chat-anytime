import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, GitBranch, User } from "lucide-react";
import type { TurnSummary } from "../lib/turn-summary";
import { formatFullDateTime, formatRelativeDateTime } from "../lib/message-time";

interface TurnMinimapProps {
  turns: TurnSummary[];
  /** 当前粘底/可视轮次的 key，用于高亮。 */
  activeKey?: string;
  /** 点击某个缩略横杠时回调，父级负责滚动到对应轮。 */
  onNavigate(key: string): void;
  /** 轮次悬浮卡片里的快捷分叉回调。 */
  onForkTurn?(turn: TurnSummary, delivery: "split" | "switch"): void;
  /** 当前是否允许「分屏分叉」（总控模式或分屏满格时隐藏/禁用）。 */
  canSplitFork?: boolean;
  /** 生成中禁止分叉。 */
  busy?: boolean;
}

/** hover 浮出的内容卡片：固定在缩略列容器上垂直居中，内容取当前 hover 的一轮。 */
function TurnPopCard({
  turn,
  onForkTurn,
  canSplitFork,
  busy,
  onMouseEnter,
  onMouseLeave
}: {
  turn: TurnSummary;
  onForkTurn?(turn: TurnSummary, delivery: "split" | "switch"): void;
  canSplitFork?: boolean;
  busy?: boolean;
  onMouseEnter(): void;
  onMouseLeave(): void;
}): ReactNode {
  const timeLabel = formatRelativeDateTime(turn.timestamp);
  const timeFull = formatFullDateTime(turn.timestamp);
  return (
    <div
      className="turn-thumb-pop"
      data-turn-pop
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="turn-thumb-pop-head">
        <User size={12} />
        <span className="turn-thumb-pop-label">用户</span>
        {timeLabel && (
          <time className="turn-thumb-pop-time" title={timeFull}>
            {timeLabel}
          </time>
        )}
      </div>
      <p className="turn-thumb-pop-text">{turn.userText || "（仅图片/无文本）"}</p>
      {turn.aiText && (
        <>
          <div className="turn-thumb-pop-head ai">
            <Bot size={12} />
            <span className="turn-thumb-pop-label">回复</span>
          </div>
          <p className="turn-thumb-pop-text">{turn.aiText}</p>
        </>
      )}
      {onForkTurn && !busy && (
        <div className="turn-thumb-pop-foot">
          <span className="turn-thumb-pop-turn">第 {turn.index + 1} 轮</span>
          <div className="turn-thumb-pop-actions">
            {canSplitFork && (
              <button
                type="button"
                className="turn-thumb-pop-fork-btn primary"
                data-action="minimap-fork-split"
                onClick={(event) => { event.stopPropagation(); onForkTurn(turn, "split"); }}
              >
                <GitBranch size={11} />
                分屏分叉
              </button>
            )}
            <button
              type="button"
              className="turn-thumb-pop-fork-btn"
              data-action="minimap-fork-switch"
              onClick={(event) => { event.stopPropagation(); onForkTurn(turn, "switch"); }}
            >
              <GitBranch size={11} />
              切新分支
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 会话时间线左缘的「轮次缩略导航」（minimap 风格）。每个缩略块对应一轮，
 * 显示为一根小横杠；鼠标移到某条横杠上会放大一点，并展开一张浮出卡片，
 * 展示该轮的用户输入与 AI 输出摘要，并支持从此轮快捷分叉。点击横杠滚动到该轮首条消息。
 * 纯展示 + 回调，不持有滚动逻辑。
 *
 * hover 卡片固定在缩略列容器上垂直居中（不随 hover 的横杠上下跳动），
 * 向右浮出避免遮挡时间线。仅当至少 2 轮时才渲染（单轮无导航价值，由父级判断）。
 */
export const TurnMinimap = memo(function TurnMinimap({
  turns,
  activeKey,
  onNavigate,
  onForkTurn,
  canSplitFork = false,
  busy = false
}: TurnMinimapProps): ReactNode {
  const [hoveredKey, setHoveredKey] = useState<string | undefined>();
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hovered = hoveredKey === undefined ? undefined : turns.find((turn) => turn.key === hoveredKey);

  const clearCloseTimer = useCallback((): void => {
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
  }, []);

  const scheduleClose = useCallback((): void => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = undefined;
      setHoveredKey(undefined);
    }, 140);
  }, [clearCloseTimer]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  const handleFork = useCallback((turn: TurnSummary, delivery: "split" | "switch"): void => {
    clearCloseTimer();
    setHoveredKey(undefined);
    onForkTurn?.(turn, delivery);
  }, [clearCloseTimer, onForkTurn]);

  return (
    <div className="turn-minimap" data-pane="turn-minimap" aria-label="对话轮次缩略导航" role="navigation">
      {turns.map((turn) => {
        const active = turn.key === activeKey;
        const hover = turn.key === hoveredKey;
        const cls = `turn-thumb${active ? " active" : ""}${hover ? " hover" : ""}`;
        return (
          <div
            className={cls}
            key={turn.key}
            data-turn-index={turn.index}
            data-turn-active={active || undefined}
            onMouseEnter={() => { clearCloseTimer(); setHoveredKey(turn.key); }}
            onMouseLeave={scheduleClose}
            onFocus={() => { clearCloseTimer(); setHoveredKey(turn.key); }}
            onBlur={scheduleClose}
            onClick={() => onNavigate(turn.key)}
            tabIndex={0}
            role="button"
            aria-label={`第 ${turn.index + 1} 轮：${turn.userText || "（图片/无文本）"}`}
            title={`第 ${turn.index + 1} 轮：${turn.userText || "（图片/无文本）"}`}
          >
            <span className="turn-thumb-bar" />
          </div>
        );
      })}
      {hovered && (
        <TurnPopCard
          turn={hovered}
          onForkTurn={onForkTurn ? handleFork : undefined}
          canSplitFork={canSplitFork}
          busy={busy}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
        />
      )}
    </div>
  );
});
