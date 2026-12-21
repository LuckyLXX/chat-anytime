export interface Artifact {
  id: string;
  title: string;
  language: string;
  content: string;
  dynamic?: boolean;
  /** 工作区微件/文件目录 base URL：从内联微件「右侧打开」时继承，确保相对资源不 404。 */
  baseHref?: string;
  /** 标记来自交互微件（widget / pidesktop-embed）：右侧预览按独立微件口径注入 CSP、主题与离线 Tailwind。 */
  widget?: boolean;
}

export const DYNAMIC_PREVIEW_ACTIONS = {
  pause: "pidesktop-preview-pause",
  resume: "pidesktop-preview-resume",
  destroy: "pidesktop-preview-destroy"
} as const;

export type DynamicPreviewAction = typeof DYNAMIC_PREVIEW_ACTIONS[keyof typeof DYNAMIC_PREVIEW_ACTIONS];

/** 沙箱内预览页 → 父页面（预览面板）的内容尺寸上报消息 type。 */
export const PREVIEW_SIZE_MESSAGE = "pidesktop-preview-size";
/** 宿主 → 内联沙箱微件：实时同步主题变量与明暗模式。 */
export const WIDGET_THEME_MESSAGE = "pidesktop-widget-theme";
/** 内联沙箱微件 → 宿主：受控快捷回复消息（如 data-send 按钮）。 */
export const WIDGET_ACTION_MESSAGE = "pidesktop-widget-action";

/** 注入到内联沙箱微件的语义与图表主题色板。 */
export interface WidgetThemeTokens {
  dark: boolean;
  surface: string;
  surfaceRaised: string;
  surfaceMuted: string;
  border: string;
  borderStrong: string;
  text: string;
  muted: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  accentBorder: string;
  codeSurface: string;
  codeText: string;
  success: string;
  successSoft: string;
  successBorder: string;
  successText: string;
  warning: string;
  warningSoft: string;
  warningBorder: string;
  warningText: string;
  danger: string;
  dangerSoft: string;
  dangerBorder: string;
  dangerText: string;
  chart1: string;
  chart2: string;
  chart3: string;
  chart4: string;
  chart5: string;
  chart6: string;
}

const artifactPattern = /```(html|svg)\s*\n([\s\S]*?)```/giu;
const dynamicArtifactSignalPattern = /<script\b|<canvas\b|<video\b|<audio\b|\b(?:requestAnimationFrame|cancelAnimationFrame|setInterval|setTimeout)\s*\(|\b(?:THREE|WebGLRenderer|OrbitControls)\b|\banime(?:\.min)?\.js\b|\banime\s*\(|\bElement\.prototype\.animate\b|\.(?:animate|play)\s*\(|@keyframes\b|\banimation(?:-name)?\s*:|\btransition\s*:/iu;

const dynamicPreviewRuntime = `
(() => {
  const ACTIONS = {
    pause: '${DYNAMIC_PREVIEW_ACTIONS.pause}',
    resume: '${DYNAMIC_PREVIEW_ACTIONS.resume}',
    destroy: '${DYNAMIC_PREVIEW_ACTIONS.destroy}'
  };
  const nativeRequestAnimationFrame = window.requestAnimationFrame
    ? window.requestAnimationFrame.bind(window)
    : (callback) => window.setTimeout(() => callback(performance.now()), 16);
  const nativeCancelAnimationFrame = window.cancelAnimationFrame
    ? window.cancelAnimationFrame.bind(window)
    : window.clearTimeout.bind(window);
  const nativeAnimate = typeof Element !== 'undefined' && Element.prototype.animate
    ? Element.prototype.animate
    : null;
  const rafEntries = new Map();
  const pendingRafCallbacks = new Map();
  const animations = new Set();
  const pausedAnimations = new Set();
  let nextRafId = 1;
  let paused = false;
  let destroyed = false;

  function showError(error) {
    try {
      let box = document.getElementById('pidesktop-preview-runtime-error');
      if (!box) {
        box = document.createElement('div');
        box.id = 'pidesktop-preview-runtime-error';
        box.style.cssText = 'position:fixed;left:10px;right:10px;bottom:10px;z-index:2147483647;padding:9px 11px;border-radius:8px;background:rgba(127,29,29,.94);color:#fff;font:12px/1.45 system-ui,sans-serif;white-space:pre-wrap;box-shadow:0 8px 24px rgba(0,0,0,.22)';
        (document.body || document.documentElement).appendChild(box);
      }
      box.textContent = '预览脚本错误：' + String(error && error.message ? error.message : error);
    } catch {}
  }

  function trackAnimation(animation) {
    if (!animation || animations.has(animation)) return animation;
    animations.add(animation);
    try {
      animation.addEventListener?.('finish', () => {
        animations.delete(animation);
        pausedAnimations.delete(animation);
      }, { once: true });
      animation.addEventListener?.('cancel', () => {
        animations.delete(animation);
        pausedAnimations.delete(animation);
      }, { once: true });
    } catch {}
    if (paused) {
      try {
        animation.pause?.();
        pausedAnimations.add(animation);
      } catch {}
    }
    return animation;
  }

  if (nativeAnimate) {
    try {
      Element.prototype.animate = function(...args) {
        return trackAnimation(nativeAnimate.apply(this, args));
      };
    } catch {}
  }

  function collectAnimations() {
    try {
      document.getAnimations?.({ subtree: true }).forEach(trackAnimation);
    } catch {}
  }

  function scheduleRaf(id, callback) {
    const nativeId = nativeRequestAnimationFrame((timestamp) => {
      const entry = rafEntries.get(id);
      if (!entry || destroyed) return;
      if (paused) {
        entry.nativeId = null;
        pendingRafCallbacks.set(id, callback);
        return;
      }
      rafEntries.delete(id);
      try {
        callback(timestamp);
      } catch (error) {
        showError(error);
      }
    });
    rafEntries.set(id, { nativeId, callback });
  }

  window.requestAnimationFrame = (callback) => {
    const id = nextRafId++;
    if (destroyed) return id;
    if (paused) {
      rafEntries.set(id, { nativeId: null, callback });
      pendingRafCallbacks.set(id, callback);
    } else {
      scheduleRaf(id, callback);
    }
    return id;
  };

  window.cancelAnimationFrame = (id) => {
    const entry = rafEntries.get(id);
    if (entry && entry.nativeId !== null) nativeCancelAnimationFrame(entry.nativeId);
    rafEntries.delete(id);
    pendingRafCallbacks.delete(id);
  };

  function installPauseStyle() {
    if (document.getElementById('pidesktop-preview-pause-style')) return;
    const style = document.createElement('style');
    style.id = 'pidesktop-preview-pause-style';
    style.textContent = 'html.pidesktop-preview-paused *, html.pidesktop-preview-paused *::before, html.pidesktop-preview-paused *::after { animation-play-state: paused !important; }';
    (document.head || document.documentElement).appendChild(style);
  }

  function pause() {
    if (destroyed || paused) return;
    paused = true;
    installPauseStyle();
    document.documentElement?.classList.add('pidesktop-preview-paused');
    collectAnimations();
    animations.forEach((animation) => {
      try {
        if (animation.playState === 'running' || animation.playState === 'pending') {
          animation.pause();
          pausedAnimations.add(animation);
        }
      } catch {}
    });
  }

  function resume() {
    if (destroyed || !paused) return;
    paused = false;
    document.documentElement?.classList.remove('pidesktop-preview-paused');
    pausedAnimations.forEach((animation) => {
      try { animation.play?.(); } catch {}
    });
    pausedAnimations.clear();
    const pending = Array.from(pendingRafCallbacks.entries());
    pendingRafCallbacks.clear();
    pending.forEach(([id, callback]) => {
      if (rafEntries.has(id)) scheduleRaf(id, callback);
    });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    rafEntries.forEach((entry) => {
      if (entry && entry.nativeId !== null) nativeCancelAnimationFrame(entry.nativeId);
    });
    rafEntries.clear();
    pendingRafCallbacks.clear();
    collectAnimations();
    animations.forEach((animation) => {
      try { animation.cancel?.(); } catch {}
    });
    animations.clear();
    pausedAnimations.clear();
    if (nativeAnimate) {
      try { Element.prototype.animate = nativeAnimate; } catch {}
    }
    document.querySelectorAll('video, audio').forEach((media) => {
      try { media.pause(); media.removeAttribute('src'); media.load?.(); } catch {}
    });
  }

  window.addEventListener('message', (event) => {
    const action = event?.data?.action;
    if (action === ACTIONS.pause) pause();
    if (action === ACTIONS.resume) resume();
    if (action === ACTIONS.destroy) destroy();
  });
  window.addEventListener('pagehide', destroy);
  window.addEventListener('error', (event) => showError(event.error || event.message));
  window.addEventListener('unhandledrejection', (event) => showError(event.reason));
})();`;

export function isDynamicArtifact(artifact: Pick<Artifact, "language" | "content"> & { dynamic?: boolean }): boolean {
  if (artifact.dynamic === true) return true;
  const language = artifact.language.toLowerCase();
  if (language !== "html" && language !== "svg") return false;
  return dynamicArtifactSignalPattern.test(artifact.content);
}

export function withDynamicArtifactFlag<T extends { language: string; content: string }>(artifact: T): T & { dynamic?: boolean } {
  return isDynamicArtifact(artifact) ? { ...artifact, dynamic: true } : artifact;
}

/** 把一段标签放在 head 里**最靠前**的位置（没有 head 时补一个）。 */
function injectHeadTag(source: string, tag: string): string {
  if (/<head\b[^>]*>/iu.test(source)) {
    return source.replace(/<head\b[^>]*>/iu, (match) => `${match}\n${tag}`);
  }
  if (/<html\b[^>]*>/iu.test(source)) {
    return source.replace(/<html\b[^>]*>/iu, (match) => `${match}\n<head>${tag}</head>`);
  }
  if (/<body\b[^>]*>/iu.test(source)) {
    return `<!doctype html><html><head>${tag}</head>${source}</html>`;
  }
  return `${tag}\n${source}`;
}

function injectHeadRuntime(source: string, runtime: string): string {
  return injectHeadTag(source, `<script>${runtime}</script>`);
}

function injectDynamicPreviewRuntime(source: string): string {
  return injectHeadRuntime(source, dynamicPreviewRuntime);
}

/** 带协议前缀或协议相对的绝对 URL（`http://…`、`pidesktop-file://…`、`data:`、`//cdn…`）。 */
const ABSOLUTE_URL_PATTERN = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;
const BASE_TAG_PATTERN = /<base\b[^>]*>/iu;
const BASE_HREF_PATTERN = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/iu;
/** 静态服务地址里的「站点根」＝挂载根（`…/w/<token>/<挂载号>/`），比它更靠前的路径会被 token 校验拒掉。 */
const PREVIEW_MOUNT_ROOT_PATTERN = /^(https?:\/\/[^/]+\/w\/[0-9a-z]+\/\d+\/)/iu;

function escapeAttribute(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/"/gu, "&quot;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

/** 页面自带的相对 base 解成绝对：站点根引用落到挂载根，其余按目录地址正常解。 */
function resolveBaseAgainst(current: string, href: string): string {
  if (current.startsWith("/")) {
    const root = PREVIEW_MOUNT_ROOT_PATTERN.exec(href)?.[1] ?? href;
    try {
      return new URL(current.replace(/^\/+/u, ""), root).toString();
    } catch {
      return root;
    }
  }
  try {
    return new URL(current, href).toString();
  } catch {
    return href;
  }
}

/**
 * 给预览文档注入 `<base href>`（工作区文件预览的相对资源就靠它解析）。
 *
 * 三条规则：页面自带**绝对** base（CDN / `data:` / 协议相对）→ 尊重它，原样返回；自带
 * **相对** base（含自己的其他属性如 `target`）→ 只改写它的 href，其余属性保留；没有 base
 * → 插在 head 最前。字符串 replacement 一律传函数：`$&`/`$'` 在属性值里会被当成替换串。
 */
export function injectBaseHref(source: string, href: string): string {
  const existing = BASE_TAG_PATTERN.exec(source);
  if (existing) {
    const tag = existing[0];
    const hrefMatch = BASE_HREF_PATTERN.exec(tag);
    const current = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "").trim();
    if (current && ABSOLUTE_URL_PATTERN.test(current)) return source;
    const resolved = current ? resolveBaseAgainst(current, href) : href;
    const next = hrefMatch
      ? tag.replace(BASE_HREF_PATTERN, () => `href="${escapeAttribute(resolved)}"`)
      : tag.replace(/^<base\b/iu, (opening) => `${opening} href="${escapeAttribute(resolved)}"`);
    return source.replace(tag, () => next);
  }
  return injectHeadTag(source, `<base href="${escapeAttribute(href)}">`);
}

/**
 * 静态服务里的文件地址 → 它所在目录的 base URL（`…/w/<token>/1/dir/page.html` → `…/w/<token>/1/dir/`）。
 *
 * 预览面板用沙箱 iframe 的 `srcDoc` 承载页面源码，没有目录上下文——base 只能是主窗口
 * 自己的 `file:///…/renderer/index.html`，于是页面里 `风格提示词/a.jpg` 这类相对图片/CSS/JS
 * 全部解析到应用安装目录（404，页面自己会弹「图片读不到」）。换成这份目录地址后，相对资源
 * 就按真站点解析，而 iframe 的沙箱口径（不给 allow-same-origin）保持不变。
 */
export function previewBaseHrefFromFileUrl(fileUrl: string): string | undefined {
  const trimmed = fileUrl.trim();
  const index = trimmed.lastIndexOf("/");
  if (index <= 0) return undefined;
  return trimmed.slice(0, index + 1);
}

// 内容尺寸上报：预览面板的「适应窗口」要按真实内容宽缩放（设计导出的多画板
// 并排页远宽于任何预设），沙箱 iframe 的 scrollWidth 只有页面自己量得到。
// allow-scripts 的完整 HTML 文档里它生效；纯片段沙箱（无脚本）自动失效，
// 由父页面走 contentDocument 兜底量测。
const previewSizeRuntime = `
(() => {
  var lastW = 0; var lastH = 0;
  function measure() {
    var doc = document.documentElement;
    var body = document.body;
    var w = Math.max(doc ? doc.scrollWidth : 0, body ? body.scrollWidth : 0);
    var h = Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0);
    if (!w || (Math.abs(w - lastW) < 1 && Math.abs(h - lastH) < 1)) return;
    lastW = w; lastH = h;
    try { window.parent.postMessage({ type: '${PREVIEW_SIZE_MESSAGE}', width: w, height: h }, '*'); } catch (e) { /* parent 不可达时静默 */ }
  }
  function schedule() { measure(); setTimeout(measure, 300); setTimeout(measure, 1200); }
  window.addEventListener('load', schedule);
  window.addEventListener('resize', measure);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
  else schedule();
  if (typeof ResizeObserver === 'function' && document.documentElement) {
    try { new ResizeObserver(measure).observe(document.documentElement); } catch (e) { /* 观察失败靠定时兜底 */ }
  }
})();`;

export function extractArtifacts(text: string, messageId: string): Artifact[] {
  return [...text.matchAll(artifactPattern)].map((match, index) => {
    const language = match[1]?.toLowerCase() ?? "html";
    const metadata = withDynamicArtifactFlag({
      id: `${messageId}-artifact-${index}`,
      title: language === "svg" ? "SVG 预览" : "HTML 预览",
      language,
      content: match[2] ?? ""
    });
    return metadata;
  });
}

export function isFullArtifactDocument(artifact: Pick<Artifact, "language" | "content">): boolean {
  if (artifact.language === "svg") return false;
  const content = artifact.content.trim();
  return /^<!doctype\s/i.test(content) || /^<html\b/i.test(content) || /^<body\b/i.test(content);
}

export interface ArtifactPreviewOptions {
  baseHref?: string;
  theme?: WidgetThemeTokens;
  /** 本地 loopback 离线 Tailwind 运行时 URL（由主进程强缓存托管）。 */
  tailwindUrl?: string;
}

/**
 * 探测独立 HTML 文档是否使用了 Tailwind 工具类或宿主语义微件变量：
 * 命中时在右侧独立预览里按需注入离线 Tailwind 运行时，避免对普通无样式旧网页引入不必要的 Preflight。
 */
const STANDALONE_TAILWIND_SIGNAL_PATTERN = /\bclass\s*=\s*["'][^"']*(?:\b(?:bg|text|border|ring|accent|fill|stroke)-\[var\(--|\b(?:sm|md|lg|xl|dark|hover|focus):|\b(?:space-[xy]-\d|grid-cols-\d|tabular-nums|rounded-(?:lg|xl|2xl|full)|backdrop-blur|antialiased)\b)/iu;

/** 判断源码是否显式引用了宿主语义变量（便于独立页未设背景时自动匹配明暗主题底色）。 */
const HOST_THEME_VAR_PATTERN = /var\(\s*--(?:surface|background|card|foreground|text|border|accent|primary|chart-[1-6])\b/iu;

function extractAllowedLocalOrigin(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
      return parsed.origin;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * 为沙箱微件生成严格 CSP：封锁所有外网 CDN 与任意外链请求（防内网卡死超时与数据外带），
 * 仅放行内联脚本/样式、`data:`/`blob:` 本地媒体与主进程 loopback 静态资源（离线 Tailwind 与工作区相对资源）。
 */
export function buildWidgetCsp(options: { tailwindUrl?: string; baseHref?: string } = {}): string {
  const origins = new Set<string>();
  const twOrigin = extractAllowedLocalOrigin(options.tailwindUrl);
  const baseOrigin = extractAllowedLocalOrigin(options.baseHref);
  if (twOrigin) origins.add(twOrigin);
  if (baseOrigin) origins.add(baseOrigin);
  const local = origins.size > 0 ? ` ${[...origins].join(" ")}` : "";
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${local}`,
    `style-src 'unsafe-inline'${local}`,
    `img-src data: blob:${local}`,
    `font-src data:${local}`,
    `media-src data: blob:${local}`,
    `connect-src ${origins.size > 0 ? [...origins].join(" ") : "'none'"}`
  ].join("; ");
}

export function buildArtifactPreviewSource(artifact: Pick<Artifact, "language" | "content" | "baseHref" | "widget">, options: ArtifactPreviewOptions = {}): string {
  const effectiveBaseHref = options.baseHref ?? artifact.baseHref;
  const { theme, tailwindUrl } = options;
  const isSvg = artifact.language.toLowerCase() === "svg";
  const isWidget = artifact.widget === true;
  const isFullDoc = isFullArtifactDocument(artifact);
  let source: string;
  if (isSvg) {
    const svgBg = theme ? "var(--surface)" : "#fff";
    source = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;display:grid;place-items:center;min-height:100vh;font-family:sans-serif;background:${svgBg}">${artifact.content}</body></html>`;
  } else if (isFullDoc) {
    source = artifact.content;
  } else if (isWidget) {
    source = `<!doctype html><html><head><meta charset="utf-8"></head><body><div class="pidesktop-widget-root" style="padding:16px">${artifact.content}</div></body></html>`;
  } else {
    source = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:20px;font-family:Inter,Segoe UI,Microsoft YaHei,sans-serif">${artifact.content}</body></html>`;
  }

  let hasTailwindTag = false;
  if (tailwindUrl && !isSvg) {
    source = source.replace(EXTERNAL_TAILWIND_SCRIPT_PATTERN, () => {
      hasTailwindTag = true;
      return `<script src="${escapeAttribute(tailwindUrl)}"></script>`;
    });
  }

  const wantsTailwind = Boolean(tailwindUrl) && !isSvg && (
    isWidget || hasTailwindTag || STANDALONE_TAILWIND_SIGNAL_PATTERN.test(source)
  );
  const hasThemeBridge = Boolean(theme) || isWidget;
  const headInjections: string[] = [];

  if (isWidget) {
    headInjections.push(`<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(buildWidgetCsp({ tailwindUrl, baseHref: effectiveBaseHref }))}">`);
  }
  if (theme) {
    headInjections.push(`<style id="pidesktop-widget-theme">${buildWidgetThemeCss(theme)}</style>`);
  }
  if (isWidget) {
    headInjections.push(`<style id="pidesktop-widget-base">${WIDGET_STANDALONE_BASE_CSS}</style>`);
  } else if (theme && !isSvg && HOST_THEME_VAR_PATTERN.test(source)) {
    headInjections.push(`<style id="pidesktop-widget-base">html { background: var(--surface); color: var(--text); } html.pidesktop-tw-pending body { visibility: hidden; }</style>`);
  } else if (wantsTailwind) {
    headInjections.push(`<style id="pidesktop-widget-base">html.pidesktop-tw-pending body { visibility: hidden; }</style>`);
  }
  if (wantsTailwind && !hasTailwindTag) {
    headInjections.push(`<script src="${escapeAttribute(tailwindUrl!)}"></script>`);
  }
  if (hasThemeBridge && !isSvg) {
    headInjections.push(`<script>${buildWidgetBridgeRuntime(Boolean(theme?.dark), wantsTailwind)}</script>`);
  }
  if (headInjections.length > 0) {
    source = injectHeadTag(source, headInjections.join("\n"));
  }
  if (!isSvg) source = injectHeadRuntime(source, previewSizeRuntime);
  if (isDynamicArtifact(artifact) || isWidget || wantsTailwind) source = injectDynamicPreviewRuntime(source);
  // base 最后注入 → 落在 head 的最前面，先于任何一个相对引用生效。
  return effectiveBaseHref ? injectBaseHref(source, effectiveBaseHref) : source;
}

export function artifactSandbox(artifact: Pick<Artifact, "language" | "content" | "widget">): string {
  return artifact.widget || isDynamicArtifact(artifact) || isFullArtifactDocument(artifact) ? "allow-scripts" : "allow-same-origin";
}

/** 构造注入沙箱微件的语义 CSS 变量声明（兼顾 PiDesktop 原生变量名与通用别名）。 */
export function buildWidgetThemeCss(tokens: WidgetThemeTokens): string {
  const safe = (value: string, fallback: string): string => (/^[#a-zA-Z0-9(),.%\s/-]{1,80}$/u.test(value.trim()) ? value.trim() : fallback);
  const scheme = tokens.dark ? "dark" : "light";
  return `:root {
  color-scheme: ${scheme};
  --surface: ${safe(tokens.surface, tokens.dark ? "#141418" : "#ffffff")};
  --surface-raised: ${safe(tokens.surfaceRaised, tokens.dark ? "#1b1c22" : "#f7f7f8")};
  --surface-muted: ${safe(tokens.surfaceMuted, tokens.dark ? "#101114" : "#f4f4f5")};
  --border: ${safe(tokens.border, tokens.dark ? "#2c2e38" : "#e4e4e7")};
  --border-strong: ${safe(tokens.borderStrong, tokens.dark ? "#3a3d4a" : "#d1d1d6")};
  --text: ${safe(tokens.text, tokens.dark ? "#f4f4f6" : "#18181b")};
  --text-muted: ${safe(tokens.muted, tokens.dark ? "#a1a1aa" : "#63636e")};
  --accent: ${safe(tokens.accent, tokens.dark ? "#60a5fa" : "#2563eb")};
  --accent-soft: ${safe(tokens.accentSoft, tokens.dark ? "#172554" : "#eff6ff")};
  --accent-text: ${safe(tokens.accentText, tokens.dark ? "#93c5fd" : "#1d4ed8")};
  --accent-border: ${safe(tokens.accentBorder, tokens.dark ? "#284577" : "#bfdbfe")};
  --code-surface: ${safe(tokens.codeSurface, "#16181d")};
  --code-text: ${safe(tokens.codeText, "#e6e8ee")};
  --success: ${safe(tokens.success, tokens.dark ? "#34d399" : "#059669")};
  --success-soft: ${safe(tokens.successSoft, tokens.dark ? "#0f2e24" : "#ecfdf5")};
  --success-border: ${safe(tokens.successBorder, tokens.dark ? "#10b981" : "#6ee7b7")};
  --success-text: ${safe(tokens.successText, tokens.dark ? "#6ee7b7" : "#047857")};
  --warning: ${safe(tokens.warning, tokens.dark ? "#fbbf24" : "#d97706")};
  --warning-soft: ${safe(tokens.warningSoft, tokens.dark ? "#36260b" : "#fffbeb")};
  --warning-border: ${safe(tokens.warningBorder, tokens.dark ? "#d97706" : "#fcd34d")};
  --warning-text: ${safe(tokens.warningText, tokens.dark ? "#fde68a" : "#b45309")};
  --danger: ${safe(tokens.danger, tokens.dark ? "#fb7185" : "#dc2626")};
  --danger-soft: ${safe(tokens.dangerSoft, tokens.dark ? "#3b1522" : "#fef2f2")};
  --danger-border: ${safe(tokens.dangerBorder, tokens.dark ? "#e11d48" : "#fca5a5")};
  --danger-text: ${safe(tokens.dangerText, tokens.dark ? "#fda4af" : "#b91c1c")};
  --chart-1: ${safe(tokens.chart1, tokens.dark ? "#60a5fa" : "#2563eb")};
  --chart-2: ${safe(tokens.chart2, tokens.dark ? "#34d399" : "#059669")};
  --chart-3: ${safe(tokens.chart3, tokens.dark ? "#fbbf24" : "#d97706")};
  --chart-4: ${safe(tokens.chart4, tokens.dark ? "#fb7185" : "#e11d48")};
  --chart-5: ${safe(tokens.chart5, tokens.dark ? "#22d3ee" : "#0891b2")};
  --chart-6: ${safe(tokens.chart6, tokens.dark ? "#a78bfa" : "#7c3aed")};
  --background: var(--surface);
  --content: var(--surface);
  --card: var(--surface-raised);
  --sidebar: var(--surface-muted);
  --card-border: var(--border);
  --foreground: var(--text);
  --muted-foreground: var(--text-muted);
  --placeholder: var(--text-muted);
  --code-foreground: var(--code-text);
  --primary: var(--accent);
  --primary-foreground: #ffffff;
  --secondary: var(--surface-raised);
  --secondary-foreground: var(--text);
  --link: var(--accent-text);
  --error: var(--danger);
  --font-sans: "Inter Variable", "Inter", "Segoe UI Variable Text", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif;
  --font-mono: "JetBrains Mono", "Cascadia Code", "Fira Code", Consolas, ui-monospace, monospace;
}`;
}

/** 离线基础样式：即使没有加载 Tailwind 也能呈现整洁的 Flush 内联微件，且不覆盖用户显式类。 */
const WIDGET_SHARED_UTILITY_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html.pidesktop-tw-pending body { visibility: hidden; }
img, svg, canvas, video { max-width: 100%; }
.w-stack { display: flex; flex-direction: column; gap: 12px; }
.w-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.w-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.w-card { padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-raised); }
.w-kpi { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-raised); }
.w-kpi-label { font-size: 12px; color: var(--text-muted); }
.w-kpi-value { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--text); line-height: 1.2; }
.w-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--accent-soft); color: var(--accent-text); border: 1px solid var(--accent-border); }
.w-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 12px; border: 1px solid var(--border-strong); border-radius: 6px; background: var(--surface); color: var(--text); font-size: 12px; font-weight: 500; cursor: pointer; }
.w-btn:hover { border-color: var(--accent); color: var(--accent-text); }
.w-divider { height: 1px; background: var(--border); border: 0; margin: 4px 0; }
.w-muted { color: var(--text-muted); }
.w-mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
`;

const WIDGET_BASE_CSS = `
html { margin: 0; padding: 0; background: transparent; }
body { display: flow-root; margin: 0; padding: 0; background: transparent; color: var(--text); font-family: var(--font-sans); font-size: 14px; line-height: 1.55; -webkit-font-smoothing: antialiased; }
${WIDGET_SHARED_UTILITY_CSS}`;

/** 右侧独立预览（Standalone）微件基座：html 用宿主主题实底，避免内联微件的 bg-transparent 在暗色模式露出白底。 */
const WIDGET_STANDALONE_BASE_CSS = `
html { margin: 0; padding: 0; min-height: 100%; background: var(--surface); }
body { margin: 0; padding: 0; min-height: 100%; background: var(--surface); color: var(--text); font-family: var(--font-sans); font-size: 14px; line-height: 1.55; -webkit-font-smoothing: antialiased; }
${WIDGET_SHARED_UTILITY_CSS}`;

/** 已知外网 Tailwind CDN 脚本标签：存在本地离线运行时将其无感替换为本地 loopback 缓存地址。 */
const EXTERNAL_TAILWIND_SCRIPT_PATTERN = /<script\b[^>]*\bsrc\s*=\s*(?:"[^"]*(?:tailwindcss|@tailwindcss\/browser)[^"]*"|'[^']*(?:tailwindcss|@tailwindcss\/browser)[^']*')[^>]*>\s*<\/script>/giu;

function buildWidgetBridgeRuntime(initialDark: boolean, waitForTailwind: boolean): string {
  return `
(() => {
  const THEME_MSG = '${WIDGET_THEME_MESSAGE}';
  const ACTION_MSG = '${WIDGET_ACTION_MESSAGE}';
  function applyThemeClass(dark) {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.themeEffective = dark ? 'dark' : 'light';
    root.classList.toggle('dark', Boolean(dark));
    root.classList.toggle('light', !dark);
  }
  applyThemeClass(${initialDark ? "true" : "false"});

  window.piWidgetAction = (text) => {
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean) return;
    try { window.parent.postMessage({ type: ACTION_MSG, text: clean }, '*'); } catch {}
  };

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-send],[data-prompt],[data-message]') : null;
    if (!target) return;
    const text = target.getAttribute('data-send') || target.getAttribute('data-prompt') || target.getAttribute('data-message');
    if (text && text.trim()) window.piWidgetAction(text);
  });

  window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (!data || data.type !== THEME_MSG) return;
    if (typeof data.css === 'string') {
      let tag = document.getElementById('pidesktop-widget-theme');
      if (!tag) {
        tag = document.createElement('style');
        tag.id = 'pidesktop-widget-theme';
        (document.head || document.documentElement).prepend(tag);
      }
      tag.textContent = data.css;
    }
    const dark = Boolean(data.dark);
    applyThemeClass(dark);
    try { window.dispatchEvent(new CustomEvent('themechange', { detail: { dark } })); } catch {}
  });

  ${waitForTailwind ? `
  const root = document.documentElement;
  if (root) {
    root.classList.add('pidesktop-tw-pending');
    let revealed = false;
    function reveal() {
      if (revealed) return;
      revealed = true;
      root.classList.remove('pidesktop-tw-pending');
      window.dispatchEvent(new Event('pidesktop-widget-measure'));
    }
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (node && node.nodeName === 'STYLE' && node.id !== 'pidesktop-widget-theme' && node.id !== 'pidesktop-widget-base') {
                observer.disconnect();
                requestAnimationFrame(reveal);
                return;
              }
            }
          }
        })
      : null;
    if (observer && document.head) observer.observe(document.head, { childList: true });
    window.addEventListener('load', () => setTimeout(reveal, 24), { once: true });
    setTimeout(() => { observer && observer.disconnect(); reveal(); }, 180);
  }
  ` : ""}
})();`;
}

/**
 * 内联沙箱微件专用尺寸上报：只量 `document.body` 的真实内容高度（配合 body 的
 * `display: flow-root`，包含子元素边距且与 iframe 视口高度完全解耦），绝不用
 * `documentElement.scrollHeight`——后者永远 >= 视口高度，既会让内容变矮时缩不回去，
 * 也会和宿主高度写入形成正反馈棘轮一路推到上限。
 */
const widgetSizeRuntime = `
(() => {
  var lastW = 0; var lastH = 0;
  function measure() {
    var root = document.documentElement;
    if (root && root.classList.contains('pidesktop-tw-pending')) return;
    var body = document.body;
    if (!body) return;
    var rect = body.getBoundingClientRect();
    var w = Math.ceil(Math.max(rect.width || 0, body.scrollWidth || 0));
    var h = Math.ceil(rect.height || 0);
    if (!h) return;
    if (Math.abs(w - lastW) < 1 && Math.abs(h - lastH) < 1) return;
    lastW = w; lastH = h;
    try { window.parent.postMessage({ type: '${PREVIEW_SIZE_MESSAGE}', width: w, height: h }, '*'); } catch (e) {}
  }
  function schedule() { measure(); setTimeout(measure, 120); setTimeout(measure, 500); }
  window.addEventListener('load', schedule);
  window.addEventListener('pidesktop-widget-measure', schedule);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
  else schedule();
  if (typeof ResizeObserver === 'function') {
    var startObserve = () => {
      if (!document.body) return;
      try { new ResizeObserver(measure).observe(document.body); } catch (e) {}
    };
    if (document.body) startObserve();
    else document.addEventListener('DOMContentLoaded', startObserve, { once: true });
  }
})();`;

export interface WidgetPreviewOptions {
  theme?: WidgetThemeTokens;
  /** 本地 loopback 离线 Tailwind 运行时 URL（由主进程强缓存托管）。 */
  tailwindUrl?: string;
  /** 工作区微件目录 base URL，保证微件内相对图片/资源正常加载。 */
  baseHref?: string;
  language?: string;
  /** 是否注入严格 CSP（默认开启，封锁未授权外网 CDN 与出站请求）。 */
  csp?: boolean;
}

/**
 * 为内联沙箱微件构建完整 HTML 文档：
 * - 注入严格 CSP（默认封锁外网 CDN，仅放行本地离线 Tailwind 与工作区相对资源）；
 * - 注入宿主语义/图表 CSS 变量 + 离线基础样式；
 * - 按需挂接本地强缓存 Tailwind 运行时（并自动替换外网 Tailwind CDN 链接）；
 * - 注入 FOUC 守卫、themechange 实时同步桥、尺寸上报与动态暂停/销毁运行时。
 */
export function buildWidgetPreviewSource(content: string, options: WidgetPreviewOptions = {}): string {
  const { theme, tailwindUrl, baseHref, language = "html", csp = true } = options;
  const trimmed = content.trim();
  const isSvg = language.toLowerCase() === "svg" || /^<svg\b/iu.test(trimmed);
  let source: string;
  if (isSvg) {
    source = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:8px 0;background:transparent;display:grid;place-items:center">${trimmed}</body></html>`;
  } else if (isFullArtifactDocument({ language: "html", content: trimmed })) {
    source = trimmed;
  } else {
    source = `<!doctype html><html><head><meta charset="utf-8"></head><body><div class="pidesktop-widget-root" style="padding:4px 0">${trimmed}</div></body></html>`;
  }

  // 外网 Tailwind CDN 链接在有本地运行时自动替换为离线强缓存地址，断网/内网同样秒开。
  let hasTailwindTag = false;
  if (tailwindUrl) {
    source = source.replace(EXTERNAL_TAILWIND_SCRIPT_PATTERN, () => {
      hasTailwindTag = true;
      return `<script src="${escapeAttribute(tailwindUrl)}"></script>`;
    });
  }

  const headInjections: string[] = [];
  if (csp) {
    headInjections.push(`<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(buildWidgetCsp({ tailwindUrl, baseHref }))}">`);
  }
  if (theme) {
    headInjections.push(`<style id="pidesktop-widget-theme">${buildWidgetThemeCss(theme)}</style>`);
  }
  headInjections.push(`<style id="pidesktop-widget-base">${WIDGET_BASE_CSS}</style>`);
  const useTailwind = Boolean(tailwindUrl) && !isSvg;
  if (useTailwind && !hasTailwindTag) {
    headInjections.push(`<script src="${escapeAttribute(tailwindUrl!)}"></script>`);
  }
  headInjections.push(`<script>${buildWidgetBridgeRuntime(Boolean(theme?.dark), useTailwind)}</script>`);
  headInjections.push(`<script>${widgetSizeRuntime}</script>`);
  headInjections.push(`<script>${dynamicPreviewRuntime}</script>`);

  source = injectHeadTag(source, headInjections.join("\n"));
  return baseHref ? injectBaseHref(source, baseHref) : source;
}

export function formatDuration(startedAt: number, completedAt?: number): string {
  const duration = (completedAt ?? Date.now()) - startedAt;
  if (duration < 1000) return `${duration}ms`;
  const seconds = duration / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${(seconds / 60).toFixed(1)}m`;
}

export function compactPath(path?: string): string {
  if (!path) return "尚未打开项目";
  const parts = path.replaceAll("\\", "/").split("/").filter(Boolean);
  return parts.length > 2 ? `.../${parts.slice(-2).join("/")}` : path;
}

// @ 文件引用与 Skill 不同，没有结构化字段——只在文本里以 @相对路径 存在。
// 渲染时把符合“路径形态”的 @token 摘出来单独渲染成 chip 行，正文保持干净；
// 复制/编辑仍用原始全文，重新发送后同样回环成 chip。
// token 限行首/空白后的 @ 开头，字符限字母数字点横杠斜杠，且必须含 . 或 /
// （拦截 @Component 这类纯单词注解与邮箱中缀 @）。
const mentionTokenPattern = /(?:^|\s)@([\p{L}\p{N}._\-/\\]+)/gu;

export function extractMentionTokens(text: string): { mentions: string[]; body: string } {
  const mentions: string[] = [];
  let body = text.replace(mentionTokenPattern, (match, token: string) => {
    if (token.includes(".") || token.includes("/") || token.includes("\\")) {
      mentions.push(token);
      return " ";
    }
    return match;
  });
  if (mentions.length > 0) body = body.replace(/[ \t]+/gu, " ").replace(/^[ \t]+|[ \t]+$/gmu, "");
  return { mentions, body };
}
