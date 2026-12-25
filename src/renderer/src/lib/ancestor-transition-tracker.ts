/**
 * 追踪原生 `WebContentsView` 占位容器在祖先 CSS 过渡/动画期间的屏幕坐标变化。
 *
 * 根因：右侧预览面板开合（`.work-area` 的 `--preview-open: 0 ↔ 1` 180ms 过渡）
 * 通过 `transform: translateX/Y(calc((1 - var(--preview-open)) * 100%))` 平移面板，
 * 面板自身宽高全程不变；左侧栏（`.desktop-shell` 的 `grid-template-columns`）
 * 亦有 180ms 过渡。`ResizeObserver` 只监听宽高变化、不监听平移位移，导致面板刚展开
 * 或快速重复折叠/展开时，`getBoundingClientRect()` 采到过渡中途的 `left`/`top`
 * 后再不更新，原生 `WebContentsView` 永久停在偏右位置（只露出一半或一条缝）。
 *
 * 策略：
 * 1. 在 `document` 上监听冒泡的 `transitionrun/start/end/cancel` 与
 *    `animationstart/end/cancel`，仅当 `event.target.contains(element)`（祖先布局
 *    容器自身，跳过子按钮 hover 等无关过渡）时响应；
 * 2. 挂载、从 `suspended` 恢复可见、或祖先过渡启动时跑一段有界 rAF 追帧，
 *    持续上报 `getBoundingClientRect()` 直到过渡结束且连续两帧坐标稳定；
 * 3. 同时挂一个 `setTimeout` 兜底，保证窗口被遮挡/最小化（rAF 节流）时过渡
 *    结束后仍能落回最终坐标。
 */

export interface AncestorTransitionTrackerOptions {
  /** 要追踪屏幕矩形的占位容器（原生 WebContentsView 的宿主元素）。 */
  element: HTMLElement;
  /** 每次采样到布局矩形时回调；由调用方做坐标去重并同步给主进程。 */
  onMeasure: (rect: DOMRect) => void;
  /** 返回 true 时暂停追帧与回写（例如原生视图当前处于 suspended 隐藏态）。 */
  isPaused?: () => boolean;
  /** 主动追帧的最短覆盖时长（毫秒），应略大于 180ms 面板开合过渡，防过渡先于挂载启动。 */
  minWindowMs?: number;
  /** 单次追帧硬上限（毫秒），防止异常场景缺失 transitionend 时无限空转。 */
  maxWindowMs?: number;
}

export interface AncestorTransitionTracker {
  /** 启动或延长一次过渡追帧（挂载、从 suspended 恢复可见时调用）。 */
  track: (windowMs?: number) => void;
  /** 停止当前追帧（保留监听，恢复可见时继续有效）。 */
  stop: () => void;
  /** 彻底清理 rAF、定时器与事件监听。 */
  dispose: () => void;
}

const DEFAULT_MIN_WINDOW_MS = 260;
const DEFAULT_MAX_WINDOW_MS = 1000;
const STABLE_FRAMES_REQUIRED = 2;

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function rectSignature(rect: DOMRect): string {
  return `${Math.round(rect.left * 2)}:${Math.round(rect.top * 2)}:${Math.round(rect.width * 2)}:${Math.round(rect.height * 2)}`;
}

export function createAncestorTransitionTracker(options: AncestorTransitionTrackerOptions): AncestorTransitionTracker {
  const {
    element,
    onMeasure,
    isPaused,
    minWindowMs = DEFAULT_MIN_WINDOW_MS,
    maxWindowMs = DEFAULT_MAX_WINDOW_MS
  } = options;
  const doc = element.ownerDocument;
  let disposed = false;
  let rafId = 0;
  let fallbackTimer = 0;
  let minUntil = 0;
  let maxUntil = 0;
  let activeTransitions = 0;
  let activeAnimations = 0;
  let stableFrames = 0;
  let lastKey = "";

  const isAncestorEvent = (event: Event): boolean => {
    const target = event.target as Node | null;
    return Boolean(target && typeof target.contains === "function" && target.contains(element));
  };

  const clearFallbackTimer = (): void => {
    if (!fallbackTimer) return;
    window.clearTimeout(fallbackTimer);
    fallbackTimer = 0;
  };

  const scheduleFallback = (delayMs: number): void => {
    clearFallbackTimer();
    fallbackTimer = window.setTimeout(() => {
      fallbackTimer = 0;
      if (disposed || isPaused?.()) return;
      const rect = element.getBoundingClientRect();
      lastKey = rectSignature(rect);
      onMeasure(rect);
    }, Math.max(0, Math.ceil(delayMs)));
  };

  const step = (): void => {
    rafId = 0;
    if (disposed || isPaused?.()) return;
    const rect = element.getBoundingClientRect();
    onMeasure(rect);
    const key = rectSignature(rect);
    if (key !== lastKey) {
      lastKey = key;
      stableFrames = 0;
    } else {
      stableFrames += 1;
    }
    const now = nowMs();
    if (now >= maxUntil) {
      activeTransitions = 0;
      activeAnimations = 0;
      return;
    }
    if (now < minUntil || activeTransitions > 0 || activeAnimations > 0 || stableFrames < STABLE_FRAMES_REQUIRED) {
      rafId = requestAnimationFrame(step);
    }
  };

  const ensureLoop = (): void => {
    if (rafId || disposed || isPaused?.()) return;
    rafId = requestAnimationFrame(step);
  };

  const track = (windowMs = minWindowMs): void => {
    if (disposed || isPaused?.()) return;
    const now = nowMs();
    const safeWindow = Math.max(0, windowMs);
    minUntil = Math.max(minUntil, now + safeWindow);
    maxUntil = Math.max(maxUntil, now + Math.max(maxWindowMs, safeWindow));
    stableFrames = 0;
    scheduleFallback(minUntil - now);
    ensureLoop();
  };

  const stop = (): void => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    clearFallbackTimer();
    minUntil = 0;
    maxUntil = 0;
    stableFrames = 0;
    lastKey = "";
  };

  const finishAncestorMotion = (): void => {
    if (disposed || isPaused?.()) return;
    const rect = element.getBoundingClientRect();
    lastKey = rectSignature(rect);
    stableFrames = 0;
    onMeasure(rect);
    const now = nowMs();
    maxUntil = Math.max(maxUntil, now + maxWindowMs);
    ensureLoop();
  };

  const onTransitionRun = (event: Event): void => {
    if (!isAncestorEvent(event)) return;
    activeTransitions += 1;
    if (!isPaused?.()) track(minWindowMs);
  };

  const onTransitionStart = (event: Event): void => {
    if (!isAncestorEvent(event)) return;
    if (!isPaused?.()) track(minWindowMs);
  };

  const onTransitionFinish = (event: Event): void => {
    if (!isAncestorEvent(event)) return;
    activeTransitions = Math.max(0, activeTransitions - 1);
    finishAncestorMotion();
  };

  const onAnimationStart = (event: Event): void => {
    if (!isAncestorEvent(event)) return;
    activeAnimations += 1;
    if (!isPaused?.()) track(minWindowMs);
  };

  const onAnimationFinish = (event: Event): void => {
    if (!isAncestorEvent(event)) return;
    activeAnimations = Math.max(0, activeAnimations - 1);
    finishAncestorMotion();
  };

  doc.addEventListener("transitionrun", onTransitionRun);
  doc.addEventListener("transitionstart", onTransitionStart);
  doc.addEventListener("transitionend", onTransitionFinish);
  doc.addEventListener("transitioncancel", onTransitionFinish);
  doc.addEventListener("animationstart", onAnimationStart);
  doc.addEventListener("animationend", onAnimationFinish);
  doc.addEventListener("animationcancel", onAnimationFinish);

  return {
    track,
    stop,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stop();
      doc.removeEventListener("transitionrun", onTransitionRun);
      doc.removeEventListener("transitionstart", onTransitionStart);
      doc.removeEventListener("transitionend", onTransitionFinish);
      doc.removeEventListener("transitioncancel", onTransitionFinish);
      doc.removeEventListener("animationstart", onAnimationStart);
      doc.removeEventListener("animationend", onAnimationFinish);
      doc.removeEventListener("animationcancel", onAnimationFinish);
    }
  };
}
