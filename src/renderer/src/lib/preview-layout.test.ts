// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAncestorTransitionTracker } from "./ancestor-transition-tracker";
import { workAreaPreviewClasses } from "./preview-layout";

function makeRect(left: number, top = 74, width = 700, height = 800): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({})
  } as DOMRect;
}

describe("preview work-area layout classes", () => {
  it("keeps the shape class for both open and closed states", () => {
    // 形状必须常驻：收起态若退化成单列，下一次展开就没有可插值的起点
    // （styles.css「预览面板开合」一节的 --preview-open 过渡需要同类轨道）。
    expect(workAreaPreviewClasses({ open: true, tabs: false })).toBe("with-preview-empty");
    expect(workAreaPreviewClasses({ open: false, tabs: false })).toBe("with-preview-empty preview-collapsed");
    expect(workAreaPreviewClasses({ open: true, tabs: true })).toBe("with-preview");
    expect(workAreaPreviewClasses({ open: false, tabs: true })).toBe("with-preview preview-collapsed");
  });

  it("marks the collapsed state only through preview-collapsed (no track-count change)", () => {
    const open = workAreaPreviewClasses({ open: true, tabs: true }).split(" ");
    const closed = workAreaPreviewClasses({ open: false, tabs: true }).split(" ");
    expect(closed.filter((name) => !open.includes(name))).toEqual(["preview-collapsed"]);
    expect(open.filter((name) => !closed.includes(name))).toEqual([]);
  });

  it("never mixes the empty and tab shapes", () => {
    for (const open of [true, false]) {
      const classes = workAreaPreviewClasses({ open, tabs: true }).split(" ");
      expect(classes).toContain("with-preview");
      expect(classes).not.toContain("with-preview-empty");
    }
  });
});

describe("createAncestorTransitionTracker", () => {
  let workArea: HTMLDivElement;
  let panel: HTMLDivElement;
  let viewport: HTMLDivElement;
  let siblingButton: HTMLButtonElement;

  beforeEach(() => {
    vi.useFakeTimers();
    workArea = document.createElement("div");
    panel = document.createElement("div");
    viewport = document.createElement("div");
    siblingButton = document.createElement("button");
    panel.append(siblingButton, viewport);
    workArea.append(panel);
    document.body.append(workArea);
  });

  afterEach(() => {
    workArea.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("tracks fixed-width translateX slide-in through completion even when transition started before mount", () => {
    let currentLeft = 1400;
    vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(() => makeRect(currentLeft));
    const measuredLefts: number[] = [];
    const tracker = createAncestorTransitionTracker({
      element: viewport,
      onMeasure: (rect) => measuredLefts.push(rect.left)
    });

    // 模拟面板展开过渡（--preview-open: 0 → 1，180ms）先于组件挂载启动
    tracker.track();
    currentLeft = 1220;
    vi.advanceTimersByTime(40);
    currentLeft = 940;
    vi.advanceTimersByTime(60);
    currentLeft = 700;
    workArea.dispatchEvent(new Event("transitionend", { bubbles: true }));
    vi.advanceTimersByTime(220);

    expect(measuredLefts.at(-1)).toBe(700);
    expect(measuredLefts).toContain(1220);
    expect(measuredLefts).toContain(940);

    // 稳定后应自动停帧，不再空转
    const countAfterSettle = measuredLefts.length;
    vi.advanceTimersByTime(500);
    expect(measuredLefts.length).toBe(countAfterSettle);
    tracker.dispose();
  });

  it("ignores unrelated non-ancestor transitions (e.g. toolbar button hover)", () => {
    vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(() => makeRect(700));
    const onMeasure = vi.fn();
    const tracker = createAncestorTransitionTracker({ element: viewport, onMeasure });

    siblingButton.dispatchEvent(new Event("transitionrun", { bubbles: true }));
    siblingButton.dispatchEvent(new Event("transitionend", { bubbles: true }));
    vi.advanceTimersByTime(400);

    expect(onMeasure).not.toHaveBeenCalled();
    tracker.dispose();
  });

  it("skips updates while paused (collapsing) and converges to settled rect after rapid re-open", () => {
    let paused = false;
    let currentLeft = 700;
    vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(() => makeRect(currentLeft));
    const measuredLefts: number[] = [];
    const tracker = createAncestorTransitionTracker({
      element: viewport,
      onMeasure: (rect) => measuredLefts.push(rect.left),
      isPaused: () => paused
    });

    // 第 1 次点击折叠：进入退场挂起态，面板向右滑出期间不应回写
    paused = true;
    tracker.stop();
    workArea.dispatchEvent(new Event("transitionrun", { bubbles: true }));
    currentLeft = 1120;
    vi.advanceTimersByTime(80);
    expect(measuredLefts).toEqual([]);

    // 80ms 后快速再次点击展开：取消退场、反方向滑回 700
    paused = false;
    workArea.dispatchEvent(new Event("transitioncancel", { bubbles: true }));
    workArea.dispatchEvent(new Event("transitionrun", { bubbles: true }));
    tracker.track();
    vi.advanceTimersByTime(50);
    currentLeft = 860;
    vi.advanceTimersByTime(60);
    currentLeft = 700;
    workArea.dispatchEvent(new Event("transitionend", { bubbles: true }));
    vi.advanceTimersByTime(240);

    expect(measuredLefts.at(-1)).toBe(700);
    tracker.dispose();
  });

  it("falls back to setTimeout measurement when rAF is throttled/stalled", () => {
    let currentLeft = 1350;
    vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(() => makeRect(currentLeft));
    // 模拟被遮挡/最小化窗口里 rAF 永不回调
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(() => 999);
    const measuredLefts: number[] = [];
    const tracker = createAncestorTransitionTracker({
      element: viewport,
      onMeasure: (rect) => measuredLefts.push(rect.left),
      minWindowMs: 260
    });

    tracker.track();
    currentLeft = 700;
    vi.advanceTimersByTime(270);

    expect(measuredLefts).toEqual([700]);
    tracker.dispose();
  });

  it("stops tracking at maxWindowMs even if transitionend never fires", () => {
    vi.spyOn(viewport, "getBoundingClientRect").mockImplementation(() => makeRect(700));
    const onMeasure = vi.fn();
    const tracker = createAncestorTransitionTracker({
      element: viewport,
      onMeasure,
      minWindowMs: 100,
      maxWindowMs: 300
    });

    workArea.dispatchEvent(new Event("transitionrun", { bubbles: true }));
    vi.advanceTimersByTime(400);
    const countAtCap = onMeasure.mock.calls.length;
    expect(countAtCap).toBeGreaterThan(0);

    vi.advanceTimersByTime(600);
    expect(onMeasure.mock.calls.length).toBe(countAtCap);
    tracker.dispose();
  });
});
