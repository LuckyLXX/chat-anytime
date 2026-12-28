/// <reference lib="dom" />
import type { BrowserAiCursorEvent, BrowserAiCursorRect } from "../shared/protocol.js";

/**
 * 内置浏览器页面内的 AI 拟真虚拟光标与操作可视化层（preload 侧）。
 *
 * 设计红线：
 * 1. 全程 `pointer-events: none` + `closed` Shadow DOM，绝不拦截页面事件、绝不污染页面 CSS/JS；
 * 2. 宿主带 `data-pi-ai-cursor="1"` 与 `aria-hidden="true"`，自动化快照与正文采集显式跳过；
 * 3. 懒挂载（首次收到非 hide 事件才建 DOM），普通人工浏览标签零开销；
 * 4. 收到 `hide`（截图前 / 人工接管 / 切后台）立即同步隐藏，避免污染多模态截图与人工操作；
 * 5. 空闲自动淡出（2.2s），动画平滑克制。
 */

export const AI_CURSOR_HOST_ATTR = "data-pi-ai-cursor";
const IDLE_HIDE_MS = 2200;
const SCROLL_ARROW: Record<"up" | "down" | "left" | "right", string> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→"
};

export interface CursorOverlayController {
  handle(event: BrowserAiCursorEvent): void;
  dispose(): void;
}

/** 根据目标坐标与视口尺寸计算胶囊贴边防裁切方向。 */
export function computePillFlip(x: number, y: number, viewW: number, viewH: number): { flipLeft: boolean; flipTop: boolean } {
  return {
    flipLeft: viewW > 0 && x > viewW - 176,
    flipTop: viewH > 0 && y > viewH - 52
  };
}

/** 归一化可选元素矩形（过滤零尺寸或越界异常值）。 */
export function normalizeCursorRect(rect: BrowserAiCursorRect | undefined): BrowserAiCursorRect | undefined {
  if (!rect) return undefined;
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isFinite) || width < 2 || height < 2) return undefined;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height)
  };
}

const OVERLAY_CSS = `
  :host {
    all: initial;
  }
  .layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
    font: 600 12px/1.2 "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
  }
  .target-box {
    position: fixed;
    left: 0;
    top: 0;
    box-sizing: border-box;
    border-radius: 7px;
    border: 2px solid rgba(59, 130, 246, 0.92);
    background: rgba(59, 130, 246, 0.09);
    box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.16), 0 6px 20px rgba(37, 99, 235, 0.22);
    opacity: 0;
    transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
                width 200ms cubic-bezier(0.22, 1, 0.36, 1),
                height 200ms cubic-bezier(0.22, 1, 0.36, 1),
                opacity 180ms ease,
                border-color 180ms ease;
    will-change: transform, width, height, opacity;
  }
  .target-box.visible {
    opacity: 1;
  }
  .target-box.typing {
    border-color: rgba(14, 165, 233, 0.95);
    background: rgba(14, 165, 233, 0.08);
    animation: pi-ai-type-pulse 1.1s ease-in-out infinite;
  }
  @keyframes pi-ai-type-pulse {
    0%, 100% { box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.18), 0 6px 20px rgba(14, 165, 233, 0.2); }
    50% { box-shadow: 0 0 0 6px rgba(14, 165, 233, 0.28), 0 6px 24px rgba(14, 165, 233, 0.3); }
  }
  .cursor-wrap {
    position: fixed;
    left: 0;
    top: 0;
    opacity: 0;
    transition: transform 230ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease;
    will-change: transform, opacity;
  }
  .cursor-wrap.visible {
    opacity: 1;
  }
  .cursor-body {
    position: relative;
    transform-origin: 2px 2px;
    transition: transform 110ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .cursor-body.pressing {
    transform: scale(0.84);
  }
  .cursor-svg {
    display: block;
    width: 26px;
    height: 26px;
    filter: drop-shadow(0 3px 8px rgba(15, 23, 42, 0.38));
  }
  .pill {
    position: absolute;
    left: 20px;
    top: 18px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 196px;
    padding: 4px 10px 4px 7px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.26);
    background: linear-gradient(135deg, rgba(37, 99, 235, 0.94), rgba(79, 70, 229, 0.94));
    color: #ffffff;
    box-shadow: 0 6px 18px rgba(30, 58, 138, 0.34);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    letter-spacing: 0.01em;
    transition: left 140ms ease, top 140ms ease, transform 140ms ease;
  }
  .pill.flip-left {
    left: auto;
    right: 6px;
  }
  .pill.flip-top {
    top: -30px;
  }
  .pill-dot {
    flex: 0 0 auto;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #67e8f9;
    box-shadow: 0 0 8px #67e8f9;
  }
  .pill-text {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ripple-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }
  .ripple {
    position: fixed;
    left: 0;
    top: 0;
    width: 18px;
    height: 18px;
    margin-left: -9px;
    margin-top: -9px;
    border-radius: 50%;
    border: 2.5px solid rgba(59, 130, 246, 0.92);
    background: rgba(96, 165, 250, 0.24);
    box-shadow: 0 0 12px rgba(59, 130, 246, 0.45);
    animation: pi-ai-ripple 480ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
    will-change: transform, opacity;
  }
  .ripple.outer {
    border-width: 1.5px;
    border-color: rgba(129, 140, 248, 0.72);
    background: transparent;
    animation-duration: 620ms;
    animation-delay: 50ms;
  }
  @keyframes pi-ai-ripple {
    0% { transform: scale(0.45); opacity: 0.95; }
    100% { transform: scale(2.85); opacity: 0; }
  }
`;

const CURSOR_SVG_NS = "http://www.w3.org/2000/svg";

function buildCursorSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(CURSOR_SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 28 28");
  svg.setAttribute("class", "cursor-svg");

  const defs = doc.createElementNS(CURSOR_SVG_NS, "defs");
  const grad = doc.createElementNS(CURSOR_SVG_NS, "linearGradient");
  grad.setAttribute("id", "piAiCurGrad");
  grad.setAttribute("x1", "0%");
  grad.setAttribute("y1", "0%");
  grad.setAttribute("x2", "100%");
  grad.setAttribute("y2", "100%");
  const s1 = doc.createElementNS(CURSOR_SVG_NS, "stop");
  s1.setAttribute("offset", "0%");
  s1.setAttribute("stop-color", "#38bdf8");
  const s2 = doc.createElementNS(CURSOR_SVG_NS, "stop");
  s2.setAttribute("offset", "55%");
  s2.setAttribute("stop-color", "#2563eb");
  const s3 = doc.createElementNS(CURSOR_SVG_NS, "stop");
  s3.setAttribute("offset", "100%");
  s3.setAttribute("stop-color", "#6366f1");
  grad.append(s1, s2, s3);
  defs.appendChild(grad);

  const pointer = doc.createElementNS(CURSOR_SVG_NS, "path");
  pointer.setAttribute("d", "M4.5 3.2 L22.8 12.1 C23.7 12.5 23.6 13.8 22.6 14.1 L15.2 16.2 L12.3 23.3 C11.9 24.2 10.6 24.1 10.3 23.1 L3.3 4.6 C3.0 3.7 3.7 2.8 4.5 3.2 Z");
  pointer.setAttribute("fill", "url(#piAiCurGrad)");
  pointer.setAttribute("stroke", "#ffffff");
  pointer.setAttribute("stroke-width", "1.9");
  pointer.setAttribute("stroke-linejoin", "round");

  svg.append(defs, pointer);
  return svg;
}

/** 创建挂在顶层文档上的 AI 虚拟光标控制器（懒挂载、零外部依赖）。 */
export function createBrowserAiCursor(doc: Document): CursorOverlayController {
  let host: HTMLDivElement | null = null;
  let targetBox: HTMLDivElement | null = null;
  let cursorWrap: HTMLDivElement | null = null;
  let cursorBody: HTMLDivElement | null = null;
  let pill: HTMLDivElement | null = null;
  let pillText: HTMLSpanElement | null = null;
  let rippleLayer: HTMLDivElement | null = null;
  let lastPos: { x: number; y: number } | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let pressTimer: ReturnType<typeof setTimeout> | undefined;

  function ensureMounted(): boolean {
    if (host && host.isConnected) return true;
    const mountParent = doc.documentElement ?? doc.body;
    if (!mountParent || typeof doc.createElement !== "function") return false;
    const el = doc.createElement("div");
    el.setAttribute(AI_CURSOR_HOST_ATTR, "1");
    el.setAttribute("aria-hidden", "true");
    Object.assign(el.style, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: "2147483647",
      overflow: "hidden"
    });
    const shadow = el.attachShadow({ mode: "closed" });
    const style = doc.createElement("style");
    style.textContent = OVERLAY_CSS;

    const layer = doc.createElement("div");
    layer.className = "layer";

    const box = doc.createElement("div");
    box.className = "target-box";

    const ripples = doc.createElement("div");
    ripples.className = "ripple-layer";

    const wrap = doc.createElement("div");
    wrap.className = "cursor-wrap";

    const body = doc.createElement("div");
    body.className = "cursor-body";
    body.appendChild(buildCursorSvg(doc));

    const badge = doc.createElement("div");
    badge.className = "pill";
    const dot = doc.createElement("span");
    dot.className = "pill-dot";
    const txt = doc.createElement("span");
    txt.className = "pill-text";
    txt.textContent = "AI 操作中";
    badge.append(dot, txt);

    body.appendChild(badge);
    wrap.appendChild(body);
    layer.append(box, ripples, wrap);
    shadow.append(style, layer);
    mountParent.appendChild(el);

    host = el;
    targetBox = box;
    cursorWrap = wrap;
    cursorBody = body;
    pill = badge;
    pillText = txt;
    rippleLayer = ripples;
    return true;
  }

  function clearTimers(): void {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (pressTimer !== undefined) {
      clearTimeout(pressTimer);
      pressTimer = undefined;
    }
  }

  function scheduleIdleHide(): void {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      fadeOut();
    }, IDLE_HIDE_MS);
  }

  function fadeOut(): void {
    if (cursorWrap) cursorWrap.classList.remove("visible");
    if (targetBox) {
      targetBox.classList.remove("visible");
      targetBox.classList.remove("typing");
    }
  }

  function hideImmediate(): void {
    clearTimers();
    fadeOut();
    if (host) host.style.display = "none";
  }

  function restoreDisplay(): void {
    if (host && host.style.display === "none") host.style.display = "";
    if (host && host.style.visibility === "hidden") host.style.visibility = "";
  }

  function clampCoords(rawX: number, rawY: number): { x: number; y: number; viewW: number; viewH: number } {
    const win = doc.defaultView;
    const viewW = Math.max(1, Math.round(win?.innerWidth || 1280));
    const viewH = Math.max(1, Math.round(win?.innerHeight || 800));
    const x = Math.max(4, Math.min(viewW - 4, Math.round(rawX)));
    const y = Math.max(4, Math.min(viewH - 4, Math.round(rawY)));
    return { x, y, viewW, viewH };
  }

  function moveCursorTo(rawX: number, rawY: number, label: string): { x: number; y: number } {
    const { x, y, viewW, viewH } = clampCoords(rawX, rawY);
    if (!cursorWrap || !pill || !pillText) return { x, y };

    // 首次出现时从略偏左上方的入场点滑入，而不是生硬闪现。
    if (!lastPos) {
      const startX = Math.max(12, x - 42);
      const startY = Math.max(12, y - 32);
      cursorWrap.style.transition = "none";
      cursorWrap.style.transform = `translate3d(${startX}px, ${startY}px, 0)`;
      // 强制一次 layout 让后续滑行 transition 生效
      void cursorWrap.offsetWidth;
      cursorWrap.style.transition = "";
    }

    lastPos = { x, y };
    cursorWrap.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    cursorWrap.classList.add("visible");

    pillText.textContent = label.slice(0, 32);
    const { flipLeft, flipTop } = computePillFlip(x, y, viewW, viewH);
    pill.classList.toggle("flip-left", flipLeft);
    pill.classList.toggle("flip-top", flipTop);
    return { x, y };
  }

  function updateTargetBox(rect: BrowserAiCursorRect | undefined, typing = false): void {
    if (!targetBox) return;
    const clean = normalizeCursorRect(rect);
    if (!clean) {
      targetBox.classList.remove("visible");
      targetBox.classList.remove("typing");
      return;
    }
    const pad = 3;
    targetBox.style.transform = `translate3d(${clean.x - pad}px, ${clean.y - pad}px, 0)`;
    targetBox.style.width = `${clean.width + pad * 2}px`;
    targetBox.style.height = `${clean.height + pad * 2}px`;
    targetBox.classList.toggle("typing", typing);
    targetBox.classList.add("visible");
  }

  function spawnClickRipple(x: number, y: number): void {
    if (!rippleLayer) return;
    const inner = doc.createElement("span");
    inner.className = "ripple";
    inner.style.left = `${x}px`;
    inner.style.top = `${y}px`;
    const outer = doc.createElement("span");
    outer.className = "ripple outer";
    outer.style.left = `${x}px`;
    outer.style.top = `${y}px`;
    rippleLayer.append(inner, outer);
    setTimeout(() => {
      inner.remove();
      outer.remove();
    }, 700);
  }

  function triggerPressAnim(): void {
    if (!cursorBody) return;
    cursorBody.classList.add("pressing");
    if (pressTimer !== undefined) clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      pressTimer = undefined;
      cursorBody?.classList.remove("pressing");
    }, 130);
  }

  function handle(event: BrowserAiCursorEvent): void {
    if (!event || typeof event !== "object") return;
    if (event.kind === "hide") {
      if (event.immediate) hideImmediate();
      else {
        clearTimers();
        fadeOut();
      }
      return;
    }
    if (!ensureMounted()) return;
    restoreDisplay();

    switch (event.kind) {
      case "move": {
        moveCursorTo(event.x, event.y, event.label || "AI 瞄准中");
        updateTargetBox(event.rect, false);
        break;
      }
      case "click": {
        const pt = moveCursorTo(event.x, event.y, event.label || "AI 点击");
        updateTargetBox(event.rect, false);
        triggerPressAnim();
        spawnClickRipple(pt.x, pt.y);
        break;
      }
      case "type": {
        moveCursorTo(event.x, event.y, event.label || "AI 输入中");
        updateTargetBox(event.rect, true);
        break;
      }
      case "select": {
        const pt = moveCursorTo(event.x, event.y, event.label || "AI 选择");
        updateTargetBox(event.rect, false);
        triggerPressAnim();
        spawnClickRipple(pt.x, pt.y);
        break;
      }
      case "scroll": {
        const win = doc.defaultView;
        const fallbackX = lastPos?.x ?? Math.round((win?.innerWidth || 1280) * 0.52);
        const fallbackY = lastPos?.y ?? Math.round((win?.innerHeight || 800) * 0.48);
        const x = typeof event.x === "number" && Number.isFinite(event.x) ? event.x : fallbackX;
        const y = typeof event.y === "number" && Number.isFinite(event.y) ? event.y : fallbackY;
        const arrow = SCROLL_ARROW[event.direction] ?? "↓";
        moveCursorTo(x, y, event.label || `AI ${arrow} 滚动`);
        updateTargetBox(event.rect, false);
        break;
      }
      case "press": {
        const win = doc.defaultView;
        const x = lastPos?.x ?? Math.round((win?.innerWidth || 1280) * 0.5);
        const y = lastPos?.y ?? Math.round((win?.innerHeight || 800) * 0.45);
        moveCursorTo(x, y, event.label || `AI 按键 ${event.key}`);
        triggerPressAnim();
        break;
      }
    }
    scheduleIdleHide();
  }

  function dispose(): void {
    clearTimers();
    host?.remove();
    host = null;
    targetBox = null;
    cursorWrap = null;
    cursorBody = null;
    pill = null;
    pillText = null;
    rippleLayer = null;
    lastPos = null;
  }

  return { handle, dispose };
}
