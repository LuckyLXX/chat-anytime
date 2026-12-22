// html2canvas 只在用户点「分享为图片」时用一次：动态加载并缓存模块，不占首屏包体。
let html2canvasPromise: Promise<typeof import("html2canvas-pro").default> | undefined;

function loadHtml2Canvas(): Promise<typeof import("html2canvas-pro").default> {
  if (!html2canvasPromise) {
    html2canvasPromise = import("html2canvas-pro")
      .then((mod) => mod.default)
      .catch((error) => {
        html2canvasPromise = undefined;
        throw error;
      });
  }
  return html2canvasPromise;
}

const DEFAULT_CAPTURE_SCALE = 2;
/** 单边像素上限（低于 Chromium 16384px Canvas 上限，防止超长图黑屏/空图）。 */
const MAX_CANVAS_EDGE = 14_000;
/** 像素面积上限（约 1500×8000，4000px 以内长回复仍保持 2× 高清，超出平滑降档避免 PNG 编码卡死）。 */
const MAX_CANVAS_PIXELS = 12_000_000;
/** 单张图片加载等待上限（替代 html2canvas 默认的 15s 超时，防止外链慢图/裂图卡死分享）。 */
const IMAGE_WAIT_TIMEOUT_MS = 3_000;
/** 字体就绪等待上限（正常已加载字体是 0ms 微任务，防止异常远程字体拖住截图）。 */
const FONT_WAIT_TIMEOUT_MS = 1_500;

const shareExcludedSelectors = [".action-timeline", ".message-timing", ".inline-error"].join(",");

/**
 * 告诉 html2canvas 跳过 `document.body` 下与截图外壳无关的兄弟子树（主要是整棵
 * `#root` 主应用 DOM 与其它弹层/portal）。`html2canvas` 默认从 `<html>` 深度克隆
 * 整页 DOM、逐节点算计算样式、把整页所有 SVG 内联 300+ CSS 属性，并塞进隐藏
 * iframe 全量重排与等待全页图片——会话越长越慢。
 *
 * 保留 `<html>`/`<head>`（完整样式表与主题属性）、`<body>`、`surface` 本身及后代、
 * 以及可能直接挂在 `<body>` 下的 `<style>`/`<link>` 样式表节点。
 */
export function shouldIgnoreCaptureElement(element: Element, surface: HTMLElement): boolean {
  const body = surface.ownerDocument?.body;
  if (!body || element.parentElement !== body) return false;
  if (element === surface) return false;
  const tag = element.tagName.toUpperCase();
  return tag !== "STYLE" && tag !== "LINK";
}

/**
 * 按目标尺寸计算导出缩放比：常规与中等长度回复保持 2× 高清；超长回复按总像素与
 * 单边上限平滑降档（最低 1×），避免千万级像素 PNG 编码过慢或触发 Canvas 尺寸上限。
 */
export function resolveCaptureScale(width: number, height: number): number {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const byEdge = Math.min(MAX_CANVAS_EDGE / safeWidth, MAX_CANVAS_EDGE / safeHeight);
  const byArea = Math.sqrt(MAX_CANVAS_PIXELS / (safeWidth * safeHeight));
  const capped = Math.min(DEFAULT_CAPTURE_SCALE, byEdge, byArea);
  if (!Number.isFinite(capped)) return 1;
  return Math.max(1, Math.floor(capped * 100) / 100);
}

/**
 * 分享取景判据。回复里只要渲染出了 Div 气泡（`<assistant_html>` 或裸 HTML 片段
 * 都会落到 `.html-bubble`），就只截这一张卡片：卡片外的 Markdown 说明、交付产物
 * 面板、时间线都不进图（用户口径：气泡外的 md 一律不带）。没有气泡时退回整块
 * 回复内容，与旧行为一致。
 *
 * 多气泡（同一回复里出现多个 `<assistant_html>`）取第一个：与「一轮回复一张卡片」
 * 的输出约定一致，多张卡片拼一张图反而不可读。
 */
export function resolveShareTarget(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>(".html-bubble") ?? root;
}

/**
 * 从计算样式拷贝属性到元素上。属性名必须用连字符名（`font-family`），不能写
 * `fontFamily`——`style.setProperty()` 只认连字符名，驼峰名会被静默忽略。旧实现用
 * 驼峰拷贝 fontFamily/fontSize/lineHeight/borderRadius，实际一个都没生效，只有
 * 单字属性（background/color/padding）生效。
 */
function applyComputedStyle(target: HTMLElement, style: CSSStyleDeclaration, properties: string[]): void {
  for (const property of properties) {
    const value = style.getPropertyValue(property);
    if (value) target.style.setProperty(property, value);
  }
}

/** 整块回复分支要复刻的聊天气泡外框（卡片分支不要外框，紧贴卡片）。 */
const BUBBLE_FRAME_PROPERTIES = ["background-color", "background-image", "border", "border-radius", "box-shadow"];

function copyCanvasPixels(source: HTMLElement, clone: HTMLElement): void {
  const sourceCanvases = Array.from(source.querySelectorAll("canvas"));
  const clonedCanvases = Array.from(clone.querySelectorAll("canvas"));
  sourceCanvases.forEach((sourceCanvas, index) => {
    const clonedCanvas = clonedCanvases[index];
    if (!clonedCanvas) return;
    try {
      const context = clonedCanvas.getContext("2d");
      if (context) context.drawImage(sourceCanvas, 0, 0);
    } catch {
      // A tainted or non-2D canvas should not prevent the rest of the bubble
      // from being shared.
    }
  });
}

async function waitForImages(root: HTMLElement, timeoutMs = IMAGE_WAIT_TIMEOUT_MS): Promise<void> {
  await Promise.all(Array.from(root.querySelectorAll("img")).map((image) => {
    if (image.complete) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        image.removeEventListener("load", done);
        image.removeEventListener("error", done);
        resolve();
      };
      const timer = window.setTimeout(done, timeoutMs);
      image.addEventListener("load", done, { once: true });
      image.addEventListener("error", done, { once: true });
    });
  }));
}

async function waitForFonts(timeoutMs = FONT_WAIT_TIMEOUT_MS): Promise<void> {
  if (!document.fonts?.ready) return;
  let timer: number | undefined;
  try {
    await Promise.race([
      document.fonts.ready.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = window.setTimeout(resolve, timeoutMs);
      })
    ]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

function createCaptureSurface(): HTMLElement {
  const surface = document.createElement("div");
  surface.className = "assistant-share-capture";
  surface.style.position = "fixed";
  surface.style.left = "-100000px";
  surface.style.top = "0";
  surface.style.zIndex = "-1";
  surface.style.display = "inline-block";
  surface.style.overflow = "visible";
  surface.style.maxWidth = "none";
  surface.style.margin = "0";
  return surface;
}

/**
 * 复刻气泡外框并返回横向占位（padding + border 宽度和）。返回的宽度用于给外壳加宽，
 * 因为克隆体自己只负责内容宽度、padding 收在 border-box 里。
 */
function copyBubbleFrame(source: HTMLElement, surface: HTMLElement): number {
  const bubble = source.closest<HTMLElement>(".message-assistant .message-bubble");
  const frameStyle = getComputedStyle(bubble ?? source);
  applyComputedStyle(surface, frameStyle, BUBBLE_FRAME_PROPERTIES);
  applyComputedStyle(surface, frameStyle, ["padding"]);
  const horizontalFrame = Number.parseFloat(frameStyle.paddingLeft) + Number.parseFloat(frameStyle.paddingRight) + Number.parseFloat(frameStyle.borderLeftWidth) + Number.parseFloat(frameStyle.borderRightWidth);
  return Number.isFinite(horizontalFrame) ? horizontalFrame : 0;
}

/**
 * 克隆体必须活在**与屏幕一致的类名上下文**里，否则后代选择器失配，截图会与屏幕不同：
 * - `.rich-content ...` 提供标题字号（h3 = 15px）、段落边距（.65em）、表格字号（12px）
 *   与标题行高——缺了它表格会按 14px 基准撑高、卡片比屏幕上高一截；
 * - `.message-body` 提供正文基准字号 14px 与**无单位**行高 1.65——行高必须来自样式表
 *   而不是拷贝计算值：算出来的 23.1px 会被 12px 的表格文字继承，而屏幕上它是按
 *   1.65 × 12px = 19.8px 重新计算的（真机探针：表格行 40px vs 37px）。
 *
 * 类名放在外壳内部的一层 div 上（而不是外壳本身），这样它不会把聊天气泡的背景/内距
 * 规则一并带出来——`.message-assistant .message-body` 这个复合选择器在外壳里不匹配。
 */
function createStyleContext(bubbleOnly: boolean): HTMLElement {
  const context = document.createElement("div");
  context.className = bubbleOnly ? "message-body rich-content" : "message-body";
  return context;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("截图结果为空"));
    }, "image/png");
  });
}

export async function copyPngToClipboard(blob: Blob): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    throw new Error("当前环境不支持图片剪贴板");
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

/**
 * 把回复分享成图片（写入剪贴板）。取景由 resolveShareTarget 决定：有 Div 气泡就
 * 只截气泡本体，否则截整块回复内容。卡片分支下不叠加聊天气泡的 padding/边框/底色，
 * 导出图是「卡片本身」而不是「气泡里的一张卡片」。
 */
export async function shareElementAsImage(root: HTMLElement): Promise<void> {
  if (!root.isConnected) throw new Error("找不到可分享的气泡内容");

  const bubble = resolveShareTarget(root);
  const bubbleOnly = bubble !== root;
  const source = bubbleOnly ? bubble : root;

  const sourceRect = source.getBoundingClientRect();
  const contentWidth = Math.max(1, Math.ceil(sourceRect.width));

  const clone = source.cloneNode(true) as HTMLElement;
  if (!bubbleOnly) clone.querySelectorAll(shareExcludedSelectors).forEach((element) => element.remove());
  copyCanvasPixels(source, clone);
  clone.style.width = `${contentWidth}px`;
  clone.style.maxWidth = `${contentWidth}px`;
  clone.style.minWidth = `${contentWidth}px`;
  clone.style.margin = "0";
  clone.style.boxSizing = "border-box";
  // 整块回复分支由外壳承担气泡内距；卡片分支保留卡片自身 padding——它的 3px 6px 是
  // 屏幕观感的一部分，去掉会让内容贴到卡片边缘。
  if (!bubbleOnly) clone.style.padding = "0";

  const surface = createCaptureSurface();
  if (bubbleOnly) {
    surface.style.width = `${contentWidth}px`;
  } else {
    const horizontalFrame = copyBubbleFrame(source, surface);
    surface.style.width = `${Math.max(1, Math.ceil(contentWidth + horizontalFrame))}px`;
  }

  const context = createStyleContext(bubbleOnly);
  context.appendChild(clone);
  surface.appendChild(context);
  document.body.appendChild(surface);

  try {
    // 并发等待图片、字体与 html2canvas 模块加载，避免首次点击串行叠加等待。
    const [, , html2canvas] = await Promise.all([
      waitForImages(clone),
      waitForFonts(),
      loadHtml2Canvas()
    ]);
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    const captureRect = surface.getBoundingClientRect();
    const captureWidth = Math.max(1, Math.ceil(captureRect.width));
    const captureHeight = Math.max(1, Math.ceil(captureRect.height));
    const canvas = await html2canvas(surface, {
      useCORS: true,
      backgroundColor: null,
      scale: resolveCaptureScale(captureWidth, captureHeight),
      logging: false,
      imageTimeout: IMAGE_WAIT_TIMEOUT_MS,
      ignoreElements: (element) => shouldIgnoreCaptureElement(element, surface),
      x: 0,
      y: 0,
      width: captureWidth,
      height: captureHeight,
      scrollX: 0,
      scrollY: 0,
      windowWidth: captureWidth,
      windowHeight: captureHeight,
      foreignObjectRendering: false
    });
    await copyPngToClipboard(await canvasToBlob(canvas));
  } finally {
    surface.remove();
  }
}
