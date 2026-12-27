import type { BrowserHandoffState } from "../shared/protocol.js";

/**
 * 独立 1280×800 浏览器弹窗（2B 方案）的纯函数壳层模块（零 Electron 依赖，可直接单测）。
 *
 * 独立窗口由主进程 `BrowserWindow` 承载顶栏控制/接管横幅，真实网页的 `WebContentsView`
 * 零刷新迁入为子视图放在顶栏下方，从而在扫码/验证码/复杂操作时提供原生 1:1 1280×800 视口，
 * 且绝不遮盖工作区主窗口或个人总控界面。
 */

export const POPOUT_DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const;
export const POPOUT_MIN_SIZE = { width: 640, height: 480 } as const;
export const POPOUT_TOOLBAR_HEIGHT = 44;
export const POPOUT_BANNER_HEIGHT = 42;

export interface PopoutChromeState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  automating?: string;
  handoff?: BrowserHandoffState;
  returnTo: "main" | "background";
}

export type PopoutChromeAction =
  | { kind: "resume" }
  | { kind: "takeover" }
  | { kind: "cancel" }
  | { kind: "dock" }
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "reload" }
  | { kind: "stop" }
  | { kind: "open-external" }
  | { kind: "navigate"; url: string };

/** 计算独立弹窗顶部壳层高度（仅工具栏 44px；有人工接管/AI 运行横幅时 86px）。 */
export function popoutHeaderHeight(state: Pick<PopoutChromeState, "handoff" | "automating">): number {
  return POPOUT_TOOLBAR_HEIGHT + (state.handoff || state.automating ? POPOUT_BANNER_HEIGHT : 0);
}

/** 计算独立弹窗内容区尺寸：优先给网页完整 1280×800，遇到较小屏幕时按工作区安全收敛。 */
export function computePopoutWindowSize(
  workArea: { width: number; height: number } | undefined,
  headerHeight: number
): { width: number; height: number } {
  const targetWidth = POPOUT_DEFAULT_VIEWPORT.width;
  const targetHeight = POPOUT_DEFAULT_VIEWPORT.height + headerHeight;
  if (!workArea || !Number.isFinite(workArea.width) || !Number.isFinite(workArea.height)) {
    return { width: targetWidth, height: targetHeight };
  }
  const maxWidth = Math.max(POPOUT_MIN_SIZE.width, Math.floor(workArea.width - 48));
  const maxHeight = Math.max(POPOUT_MIN_SIZE.height, Math.floor(workArea.height - 64));
  return {
    width: Math.min(targetWidth, maxWidth),
    height: Math.min(targetHeight, maxHeight)
  };
}

export const POPOUT_ACTION_ORIGIN = "https://popout.pidesktop.local";

/**
 * 解析独立弹窗顶栏通过 `will-navigate` 派发给主进程的动作（`https://popout.pidesktop.local/<action>?url=...&n=...`）。
 * 经 Electron 43.2.0 真机探针验证：`data:text/html` 上 `location.hash` 不触发 `did-navigate-in-page`，
 * 而 `will-navigate` + `event.preventDefault()` 100% 同步可靠、零网络请求、不污染窗口标题。
 * 只认白名单动作，不执行任何未登记指令。
 */
export function parsePopoutActionUrl(rawUrl: string): PopoutChromeAction | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.origin !== POPOUT_ACTION_ORIGIN) return undefined;
  const action = parsed.pathname.replace(/^\/+/u, "").trim();
  switch (action) {
    case "resume":
    case "takeover":
    case "cancel":
    case "dock":
    case "back":
    case "forward":
    case "reload":
    case "stop":
    case "open-external":
      return { kind: action };
    case "navigate": {
      const target = (parsed.searchParams.get("url") ?? "").trim();
      return target ? { kind: "navigate", url: target } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * 生成独立弹窗顶部壳层 HTML（沙箱零 preload + 严格 CSP，所有动态文本均走 textContent / value 赋值）。
 * 网页内容由主进程通过 `WebContentsView` 贴在 `y = headerHeight` 之下，不与壳层 DOM 混用。
 */
export function buildPopoutChromeHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>PiDesktop 浏览器</title>
<style>
  :root {
    --bg: #ffffff;
    --bg-muted: #f4f4f5;
    --border: #e4e4e7;
    --text: #18181b;
    --muted: #63636e;
    --accent: #2563eb;
    --accent-soft: #eff6ff;
    --accent-border: #bfdbfe;
    --accent-text: #1d4ed8;
    --warn-bg: #fffbeb;
    --warn-border: #fcd34d;
    --warn-text: #b45309;
    --hover: #ebebee;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #18181b;
      --bg-muted: #27272a;
      --border: #3f3f46;
      --text: #f4f4f5;
      --muted: #a1a1aa;
      --accent: #3b82f6;
      --accent-soft: #172554;
      --accent-border: #1d4ed8;
      --accent-text: #93c5fd;
      --warn-bg: #451a03;
      --warn-border: #b45309;
      --warn-text: #fcd34d;
      --hover: #27272a;
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
    background: var(--bg-muted); color: var(--text);
    font: 13px/1.3 "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
    user-select: none;
  }
  .banner {
    display: none; align-items: center; gap: 10px;
    height: ${POPOUT_BANNER_HEIGHT}px; padding: 0 12px;
    border-bottom: 1px solid var(--accent-border);
    background: var(--accent-soft); color: var(--accent-text);
    font-size: 12.5px;
  }
  .banner.show { display: flex; }
  .banner.automating {
    border-bottom-color: var(--warn-border);
    background: var(--warn-bg); color: var(--warn-text);
  }
  .banner-text {
    flex: 1 1 auto; min-width: 0; font-weight: 600;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .banner-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
  .toolbar {
    display: flex; align-items: center; gap: 6px;
    height: ${POPOUT_TOOLBAR_HEIGHT}px; padding: 0 10px;
    background: var(--bg); border-bottom: 1px solid var(--border);
  }
  button {
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    height: 28px; padding: 0 9px; border: 1px solid transparent; border-radius: 6px;
    background: transparent; color: var(--text); font: inherit; font-size: 12px;
    cursor: pointer; white-space: nowrap;
  }
  button:hover:not(:disabled) { background: var(--hover); }
  button:disabled { opacity: 0.38; cursor: default; }
  button.icon { width: 28px; padding: 0; font-size: 14px; color: var(--muted); }
  button.primary {
    background: var(--accent); border-color: var(--accent); color: #ffffff; font-weight: 600;
  }
  button.primary:hover:not(:disabled) { background: var(--accent); filter: brightness(1.07); }
  button.outline {
    background: var(--bg); border-color: var(--border); color: var(--text);
  }
  .addr-form { flex: 1 1 auto; min-width: 0; display: flex; }
  .addr-input {
    width: 100%; height: 28px; padding: 0 10px; border: 1px solid var(--border); border-radius: 6px;
    background: var(--bg-muted); color: var(--text); outline: none;
    font: 12px/1.2 Consolas, "Cascadia Code", monospace;
  }
  .addr-input:focus { border-color: var(--accent); background: var(--bg); }
</style>
</head>
<body>
  <div id="banner" class="banner" role="status">
    <span id="bannerText" class="banner-text"></span>
    <div class="banner-actions">
      <button id="btnResume" type="button" class="primary">已完成，交回 AI</button>
      <button id="btnTakeover" type="button" class="outline">接管</button>
      <button id="btnCancel" type="button" class="outline">取消</button>
    </div>
  </div>
  <div class="toolbar">
    <button id="btnBack" type="button" class="icon" title="后退" aria-label="后退">←</button>
    <button id="btnForward" type="button" class="icon" title="前进" aria-label="前进">→</button>
    <button id="btnReload" type="button" class="icon" title="刷新" aria-label="刷新">↻</button>
    <form id="addrForm" class="addr-form">
      <input id="addrInput" class="addr-input" type="text" spellcheck="false" aria-label="网址" placeholder="输入网址并按 Enter 跳转" />
    </form>
    <button id="btnDock" type="button" class="outline" title="收回独立窗口（保留页面与登录态）">收回侧边栏</button>
    <button id="btnExternal" type="button" class="icon" title="在系统浏览器中打开" aria-label="在系统浏览器中打开">↗</button>
  </div>
  <script>
    let seq = 0;
    let isLoading = false;
    function fire(action, payload) {
      seq += 1;
      const query = payload !== undefined ? '?url=' + encodeURIComponent(payload) + '&n=' + seq : '?n=' + seq;
      location.href = '${POPOUT_ACTION_ORIGIN}/' + action + query;
    }
    const $ = (id) => document.getElementById(id);
    $('btnBack').addEventListener('click', () => fire('back'));
    $('btnForward').addEventListener('click', () => fire('forward'));
    $('btnReload').addEventListener('click', () => fire(isLoading ? 'stop' : 'reload'));
    $('btnDock').addEventListener('click', () => fire('dock'));
    $('btnExternal').addEventListener('click', () => fire('open-external'));
    $('btnResume').addEventListener('click', () => fire('resume'));
    $('btnTakeover').addEventListener('click', () => fire('takeover'));
    $('btnCancel').addEventListener('click', () => fire('cancel'));
    $('addrForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const value = $('addrInput').value.trim();
      if (value) fire('navigate', value);
    });
    window.__updatePopout = function(state) {
      if (!state) return;
      isLoading = Boolean(state.loading);
      $('btnBack').disabled = !state.canGoBack;
      $('btnForward').disabled = !state.canGoForward;
      $('btnReload').textContent = isLoading ? '✕' : '↻';
      $('btnReload').title = isLoading ? '停止加载' : '刷新';
      const input = $('addrInput');
      if (document.activeElement !== input && typeof state.url === 'string') {
        input.value = state.url;
      }
      $('btnDock').textContent = state.returnTo === 'background' ? '放回后台' : '收回侧边栏';
      const banner = $('banner');
      const text = $('bannerText');
      const btnResume = $('btnResume');
      const btnTakeover = $('btnTakeover');
      if (state.handoff) {
        banner.className = 'banner show';
        text.textContent = state.handoff.mode === 'delegated'
          ? ('AI 请求你操作：' + (state.handoff.reason || '请完成页面操作'))
          : '你已接管浏览器，AI 已暂停等待';
        text.title = text.textContent;
        btnResume.textContent = state.handoff.mode === 'delegated' ? '已完成，交回 AI' : '交回 AI';
        btnResume.style.display = '';
        btnTakeover.style.display = 'none';
      } else if (state.automating) {
        banner.className = 'banner show automating';
        text.textContent = 'AI 正在操作浏览器：' + state.automating;
        text.title = text.textContent;
        btnResume.style.display = 'none';
        btnTakeover.style.display = '';
      } else {
        banner.className = 'banner';
      }
    };
  </script>
</body>
</html>`;
}
