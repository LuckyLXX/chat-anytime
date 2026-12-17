export type PptxViewMode = "slide" | "list" | "grid";
export type PptxZoomMode = "fit" | "fit-width" | "custom";
export type PptxThumbRailPlacement = "left" | "bottom";

export const PPTX_ZOOM_STEPS = [50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250] as const;
export const PPTX_MIN_ZOOM = 50;
export const PPTX_MAX_ZOOM = 250;

export interface PptxScaleInput {
  naturalWidth: number;
  naturalHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  viewMode: Exclude<PptxViewMode, "grid">;
  zoomMode: PptxZoomMode;
  customZoom: number;
  paddingX?: number;
  paddingY?: number;
}

export interface PptxSlideMetrics {
  scale: number;
  width: number;
  height: number;
  percent: number;
}

/** 计算演示单页或连续滚动模式下幻灯片的最佳缩放比与渲染尺寸。 */
export function computePptxSlideMetrics(input: PptxScaleInput): PptxSlideMetrics {
  const naturalW = Math.max(1, input.naturalWidth);
  const naturalH = Math.max(1, input.naturalHeight);
  const padX = input.paddingX ?? 20;
  const padY = input.paddingY ?? 20;
  const availW = Math.max(120, input.viewportWidth - padX);
  const availH = Math.max(90, input.viewportHeight - padY);

  const fitWidthScale = availW / naturalW;
  const fitContainScale = Math.min(availW / naturalW, availH / naturalH);

  let rawScale: number;
  if (input.zoomMode === "custom") {
    rawScale = clampZoomPercent(input.customZoom) / 100;
  } else if (input.zoomMode === "fit-width") {
    rawScale = fitWidthScale;
  } else if (input.viewMode === "list") {
    // 连续滚动的「适应页面」优先铺满宽度，但在超宽矮屏下也不超过单屏高度，兼顾高利用率与整页可读。
    rawScale = Math.min(fitWidthScale, Math.max(fitContainScale, 0.25));
  } else {
    rawScale = fitContainScale;
  }

  const scale = Math.max(0.15, Math.min(4, rawScale));
  return {
    scale,
    width: Math.max(1, Math.round(naturalW * scale)),
    height: Math.max(1, Math.round(naturalH * scale)),
    percent: Math.max(1, Math.round(scale * 100))
  };
}

export function clampZoomPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 100;
  return Math.max(PPTX_MIN_ZOOM, Math.min(PPTX_MAX_ZOOM, Math.round(percent)));
}

/** 基于当前实际显示百分比做单调步进，避免从「适应窗口」点放大时反而跳小。 */
export function stepPptxZoom(currentPercent: number, delta: -1 | 1): number {
  const current = Math.max(1, Math.round(currentPercent));
  if (delta > 0) {
    for (const step of PPTX_ZOOM_STEPS) {
      if (step > current + 1) return step;
    }
    return PPTX_MAX_ZOOM;
  }
  for (let i = PPTX_ZOOM_STEPS.length - 1; i >= 0; i--) {
    const step = PPTX_ZOOM_STEPS[i]!;
    if (step < current - 1) return step;
  }
  return PPTX_MIN_ZOOM;
}

/** 按容器可用宽度决定缩略图导览栏停靠位置：宽面板放左侧，窄面板切底部胶片条避免挤压主画布。 */
export function computeThumbRailPlacement(containerWidth: number): PptxThumbRailPlacement {
  return containerWidth >= 680 ? "left" : "bottom";
}

/** 计算网格总览列数，保证每张卡片既有足够清晰度又最大化利用面板面积。 */
export function computePptxGridColumns(viewportWidth: number): number {
  if (viewportWidth >= 1440) return 5;
  if (viewportWidth >= 1040) return 4;
  if (viewportWidth >= 680) return 3;
  if (viewportWidth >= 360) return 2;
  return 1;
}

/** 计算单个固定尺寸框内的 contain/fill 缩放比例（用于缩略图栏与网格总览卡片）。 */
export function computeBoxFitScale(naturalWidth: number, naturalHeight: number, targetWidth: number): { scale: number; width: number; height: number } {
  const nw = Math.max(1, naturalWidth);
  const nh = Math.max(1, naturalHeight);
  const tw = Math.max(40, Math.floor(targetWidth));
  const scale = tw / nw;
  return {
    scale,
    width: tw,
    height: Math.max(24, Math.round(nh * scale))
  };
}

/** 规范化目标页码。 */
export function clampSlideIndex(index: number, slideCount: number): number {
  if (slideCount <= 0) return 0;
  return Math.max(0, Math.min(slideCount - 1, Math.trunc(index)));
}

/** 复制已渲染幻灯片 DOM 供缩略图使用，清理媒体自动播放与重复 id。 */
export function cloneSlideElementForThumb(source: HTMLElement): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement;
  clone.style.margin = "0";
  clone.style.pointerEvents = "none";
  clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  clone.querySelectorAll("video, audio").forEach((node) => {
    node.removeAttribute("autoplay");
    node.removeAttribute("controls");
    if ("muted" in node) (node as HTMLMediaElement).muted = true;
  });
  return clone;
}
