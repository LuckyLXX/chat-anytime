import { memo, useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { clampRatio, containsLeaf, type SplitNode } from "./lib/split-layout";

/** 分隔条最小可拖半宽（px）：两侧格子都不小于此宽度。 */
const MIN_PANE_PX = 280;
const RATIO_KEYBOARD_STEP = 0.02;

interface SplitLayoutProps {
  node: SplitNode;
  renderLeaf(sessionId: string): ReactNode;
  /** split 节点路径（0/1 序列，从根到该节点）上的比例变更（仅在松手/双击/按键时提交）。 */
  onRatioChange(path: readonly number[], ratio: number): void;
  /** 专注放大的目标 sessionId；采用 CSS 隐藏而非卸载，保住滚动位置与草稿。 */
  maximizedPaneId?: string;
}

/**
 * 递归渲染分屏布局树：split 节点是 flex 容器（row=左右，column=上下），
 * 两个子树按 ratio 分配空间，中间一根可拖分隔条。
 *
 * 性能设计：
 * - 拖拽期间通过 requestAnimationFrame 直接改写两侧 DOM `flexGrow`，0 React 重渲染；
 * - 仅在松手 / 双击均分 / 方向键微调时提交 `onRatioChange` 同步进 React 状态；
 * - 专注放大时仅隐藏非目标分支（保持 Fiber 树恒定），切换 Tab 与恢复并排零卸载重挂载。
 */
export function SplitLayout({ node, renderLeaf, onRatioChange, maximizedPaneId }: SplitLayoutProps): ReactNode {
  return (
    <SplitBranch
      node={node}
      path={[]}
      renderLeaf={renderLeaf}
      onRatioChange={onRatioChange}
      maximizedPaneId={maximizedPaneId}
    />
  );
}

const SplitBranch = memo(function SplitBranch({
  node,
  path,
  renderLeaf,
  onRatioChange,
  maximizedPaneId
}: SplitLayoutProps & { path: readonly number[] }): ReactNode {
  const nodeRef = useRef<HTMLDivElement>(null);
  const firstChildRef = useRef<HTMLDivElement>(null);
  const secondChildRef = useRef<HTMLDivElement>(null);
  const pathRef = useRef(path);
  pathRef.current = path;

  const handlePreviewRatio = useCallback((ratio: number): void => {
    if (firstChildRef.current) firstChildRef.current.style.flexGrow = String(ratio);
    if (secondChildRef.current) secondChildRef.current.style.flexGrow = String(1 - ratio);
  }, []);

  const handleDragStateChange = useCallback((dragging: boolean): void => {
    const el = nodeRef.current;
    if (!el) return;
    if (dragging) el.setAttribute("data-split-dragging", "true");
    else el.removeAttribute("data-split-dragging");
  }, []);

  const handleCommitRatio = useCallback((ratio: number): void => {
    onRatioChange(pathRef.current, ratio);
  }, [onRatioChange]);

  if (node.kind === "leaf") return <>{renderLeaf(node.sessionId)}</>;

  const hasMax = Boolean(maximizedPaneId);
  const leftHas = hasMax ? containsLeaf(node.children[0], maximizedPaneId!) : false;
  const rightHas = hasMax ? containsLeaf(node.children[1], maximizedPaneId!) : false;
  const maxInsideThisSplit = leftHas || rightHas;
  const hideLeft = maxInsideThisSplit && !leftHas;
  const hideRight = maxInsideThisSplit && !rightHas;
  const firstGrow = hideRight ? 1 : node.ratio;
  const secondGrow = hideLeft ? 1 : 1 - node.ratio;

  return (
    <div ref={nodeRef} className={`split-node ${node.direction}`}>
      <div
        ref={firstChildRef}
        className={`split-child${hideLeft ? " split-child-hidden" : ""}`}
        style={{ flexGrow: firstGrow }}
      >
        <SplitBranch
          node={node.children[0]}
          path={[...path, 0]}
          renderLeaf={renderLeaf}
          onRatioChange={onRatioChange}
          maximizedPaneId={leftHas ? maximizedPaneId : undefined}
        />
      </div>
      <SplitDivider
        direction={node.direction}
        ratio={node.ratio}
        hidden={maxInsideThisSplit}
        onPreviewRatio={handlePreviewRatio}
        onCommitRatio={handleCommitRatio}
        onDragStateChange={handleDragStateChange}
      />
      <div
        ref={secondChildRef}
        className={`split-child${hideRight ? " split-child-hidden" : ""}`}
        style={{ flexGrow: secondGrow }}
      >
        <SplitBranch
          node={node.children[1]}
          path={[...path, 1]}
          renderLeaf={renderLeaf}
          onRatioChange={onRatioChange}
          maximizedPaneId={rightHas ? maximizedPaneId : undefined}
        />
      </div>
    </div>
  );
}, (prev, next) => (
  prev.node === next.node
  && prev.renderLeaf === next.renderLeaf
  && prev.onRatioChange === next.onRatioChange
  && prev.maximizedPaneId === next.maximizedPaneId
));

function SplitDivider({
  direction,
  ratio,
  hidden,
  onPreviewRatio,
  onCommitRatio,
  onDragStateChange
}: {
  direction: "row" | "column";
  ratio: number;
  hidden: boolean;
  onPreviewRatio(ratio: number): void;
  onCommitRatio(ratio: number): void;
  onDragStateChange(dragging: boolean): void;
}): ReactNode {
  const dividerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const pendingRatioRef = useRef<number | undefined>(undefined);
  const lastRatioRef = useRef(ratio);
  const rafRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    lastRatioRef.current = ratio;
  }, [ratio]);

  useEffect(() => () => {
    if (rafRef.current !== undefined) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = undefined;
    }
  }, []);

  function ratioFromPointer(clientX: number, clientY: number): number | undefined {
    const container = dividerRef.current?.parentElement;
    if (!container) return undefined;
    const bounds = container.getBoundingClientRect();
    const total = direction === "row" ? bounds.width : bounds.height;
    if (total <= 0) return undefined;
    // 像素最小格宽转比例夹取，避免拖出不可用的窄格。
    const minRatio = Math.min(0.5, MIN_PANE_PX / total);
    const raw = direction === "row" ? (clientX - bounds.left) / total : (clientY - bounds.top) / total;
    return Math.min(1 - minRatio, Math.max(minRatio, clampRatio(raw)));
  }

  function schedulePreview(nextRatio: number): void {
    pendingRatioRef.current = nextRatio;
    lastRatioRef.current = nextRatio;
    if (rafRef.current !== undefined) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = undefined;
      if (pendingRatioRef.current !== undefined) {
        onPreviewRatio(pendingRatioRef.current);
      }
    });
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || hidden) return;
    event.preventDefault();
    draggingRef.current = true;
    onDragStateChange(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    const nextRatio = ratioFromPointer(event.clientX, event.clientY);
    if (nextRatio !== undefined) schedulePreview(nextRatio);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!draggingRef.current) return;
    const nextRatio = ratioFromPointer(event.clientX, event.clientY);
    if (nextRatio !== undefined) schedulePreview(nextRatio);
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    onDragStateChange(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (rafRef.current !== undefined) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = undefined;
    }
    const finalRatio = pendingRatioRef.current ?? lastRatioRef.current;
    pendingRatioRef.current = undefined;
    onPreviewRatio(finalRatio);
    onCommitRatio(finalRatio);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (hidden) return;
    const forward = direction === "row" ? "ArrowRight" : "ArrowDown";
    const backward = direction === "row" ? "ArrowLeft" : "ArrowUp";
    if (event.key !== forward && event.key !== backward) return;
    event.preventDefault();
    const nextRatio = clampRatio(ratio + (event.key === forward ? RATIO_KEYBOARD_STEP : -RATIO_KEYBOARD_STEP));
    lastRatioRef.current = nextRatio;
    onCommitRatio(nextRatio);
  }

  return (
    <div
      ref={dividerRef}
      className={`split-divider ${direction}${hidden ? " split-divider-hidden" : ""}`}
      data-part="split-divider"
      role="separator"
      aria-hidden={hidden || undefined}
      aria-orientation={direction === "row" ? "vertical" : "horizontal"}
      aria-label={direction === "row" ? "调整左右分屏宽度" : "调整上下分屏高度"}
      aria-valuemin={15}
      aria-valuemax={85}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuetext={`${Math.round(ratio * 100)}% / ${Math.round((1 - ratio) * 100)}%`}
      title="拖动调整分屏，双击恢复均分"
      tabIndex={hidden ? -1 : 0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onLostPointerCapture={handlePointerEnd}
      onKeyDown={handleKeyDown}
      onDoubleClick={() => {
        if (hidden) return;
        lastRatioRef.current = 0.5;
        onCommitRatio(0.5);
      }}
    />
  );
}
