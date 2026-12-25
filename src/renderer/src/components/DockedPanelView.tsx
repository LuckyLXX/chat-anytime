import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createAncestorTransitionTracker } from "../lib/ancestor-transition-tracker";

interface DockedPanelViewProps {
  appId: string;
  title: string;
  /** 当 DOM 弹层、菜单或拖拽覆盖预览区域时传 true：主进程会临时摘除原生 WebContentsView 但保留页面存活。 */
  suspended?: boolean;
}

/**
 * 右侧预览栏停靠面板（`kind="panel"`, `mode="window"`）的原生 `WebContentsView` 占位容器。
 *
 * 与 BrowserPreview 同口径：
 * - 通过 ResizeObserver + window resize/scroll 把占位框屏幕坐标同步给主进程；
 * - 隐藏或卸载时立即上报 `visible: false`（仅 detach，不销毁视图，切换标签状态无损）。
 */
export function DockedPanelView({ appId, title, suspended = false }: DockedPanelViewProps): ReactNode {
  const hostRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const node = hostRef.current;
    if (!node) return;

    let lastKey = "";
    const syncLayout = (measured?: DOMRect): void => {
      if (suspended) {
        if (lastKey !== "hidden") {
          lastKey = "hidden";
          void window.piDesktop.galleryDockLayout({ id: appId, visible: false });
        }
        return;
      }
      const rect = measured ?? node.getBoundingClientRect();
      const x = Math.round(rect.left);
      const y = Math.round(rect.top);
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      const visible = width > 4 && height > 4;
      const nextKey = visible ? `${x}:${y}:${width}:${height}` : "hidden";
      if (nextKey === lastKey) return;
      lastKey = nextKey;
      void window.piDesktop.galleryDockLayout(
        visible
          ? { id: appId, visible: true, bounds: { x, y, width, height } }
          : { id: appId, visible: false }
      );
    };
    const handleLayoutEvent = (): void => syncLayout();

    const tracker = createAncestorTransitionTracker({
      element: node,
      onMeasure: syncLayout,
      isPaused: () => suspended
    });
    syncLayout();
    if (!suspended) tracker.track();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(handleLayoutEvent) : undefined;
    observer?.observe(node);
    window.addEventListener("resize", handleLayoutEvent);
    window.addEventListener("scroll", handleLayoutEvent, true);

    return () => {
      tracker.dispose();
      observer?.disconnect();
      window.removeEventListener("resize", handleLayoutEvent);
      window.removeEventListener("scroll", handleLayoutEvent, true);
      void window.piDesktop.galleryDockLayout({ id: appId, visible: false });
    };
  }, [appId, suspended]);

  return (
    <div
      ref={hostRef}
      className="docked-panel-view"
      aria-label={`${title} 停靠视图`}
      data-docked-panel-id={appId}
    />
  );
}
