import { AlertCircle, AppWindow, ArrowLeft, ArrowRight, Crosshair, Download, ExternalLink, Globe2, Hand, Info, LoaderCircle, RefreshCw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  browserOriginKey,
  browserViewportConfigsEqual,
  computeBrowserViewportPlan,
  isAutomationTabId,
  normalizeBrowserViewportConfig,
  type BrowserViewportConfig
} from "../../../shared/browser-viewport";
import type { BrowserElementPick, BrowserTextSelection, BrowserPreviewBounds, BrowserPreviewCommand, BrowserPreviewState } from "../../../shared/protocol";
import { saveBrowserAddress, storedBrowserAddress } from "../lib/browser-address";
import { createAncestorTransitionTracker, type AncestorTransitionTracker } from "../lib/ancestor-transition-tracker";
import {
  clearSiteBrowserViewport,
  resolveBrowserViewportForUrl,
  saveDefaultBrowserViewport,
  saveSiteBrowserViewport,
  storedDefaultBrowserViewport
} from "../lib/browser-viewport-prefs";
import { BrowserBookmarksMenu } from "./BrowserBookmarksMenu";
import { BrowserDownloadMenu } from "./BrowserDownloadMenu";
import { BrowserViewportMenu } from "./BrowserViewportMenu";

/** 下载卡片上的大小文案（与 SSH 文件面板同口径：整数 + 单位）。 */
function formatDownloadSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (let index = 0; index < units.length; index += 1) {
    if (value < 1024 || index === units.length - 1) {
      unit = units[index]!;
      break;
    }
    value /= 1024;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

const emptyState: BrowserPreviewState = {
  attached: false,
  url: "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false
};

/** 本会话内每个标签页最近一次生效的视口配置（切标签回来不丢无域名/本地页的临时设置）。 */
const tabViewportMemory = new Map<string, BrowserViewportConfig>();

interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function BrowserPreview({ suspended = false, tabId = "default", focusAddress, onPickSend, onTextSelection, onStateChange, onSendToBackground, onForceClose }: { suspended?: boolean; tabId?: string; /** 一次性聚焦地址栏的令牌（「打开浏览器」命令/快捷键新建标签时传入）；同一令牌只消费一次。 */ focusAddress?: number; onPickSend?: (pick: BrowserElementPick, note: string) => void; onTextSelection?: (selection: BrowserTextSelection) => Promise<void>; onStateChange?: (state: BrowserPreviewState) => void; onSendToBackground?: (tabId: string) => void; onForceClose?: (tabId: string) => void }): ReactNode {
  const viewportRef = useRef<HTMLDivElement>(null);
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const trackerRef = useRef<AncestorTransitionTracker | undefined>(undefined);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const handledFocusTokenRef = useRef<number | undefined>(undefined);
  const addressFocusedRef = useRef(false);
  const automationTab = isAutomationTabId(tabId);
  const initialAddress = storedBrowserAddress(tabId);
  const initialResolved = resolveBrowserViewportForUrl(initialAddress, undefined, { automation: automationTab });
  const initialViewport = initialResolved.siteMatched
    ? initialResolved.config
    : (tabViewportMemory.get(tabId) ?? initialResolved.config);
  const lastOriginRef = useRef<string | undefined>(initialResolved.origin);
  const syncedFromMainRef = useRef<BrowserViewportConfig | undefined>(undefined);
  const [address, setAddress] = useState(() => initialAddress);
  const [state, setState] = useState<BrowserPreviewState>(emptyState);
  const [localError, setLocalError] = useState<string>();
  const [pickMode, setPickMode] = useState(false);
  // 浏览器视口与设备仿真配置（主进程单一真值源，按域名记忆 + 全局默认回落）。
  const [defaultViewport, setDefaultViewport] = useState<BrowserViewportConfig>(() => storedDefaultBrowserViewport());
  const [viewportConfig, setViewportConfig] = useState<BrowserViewportConfig>(() => initialViewport);
  const [siteMatched, setSiteMatched] = useState<boolean>(() => initialResolved.siteMatched);
  const [viewportRect, setViewportRect] = useState<ViewportRect>();
  const [viewportReady, setViewportReady] = useState(false);
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);
  const [bookmarksMenuOpen, setBookmarksMenuOpen] = useState(false);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  /** 已被本地计时隐藏的提示时刻（主进程不会为「隐藏」再发一帧）。 */
  const [hiddenNoticeAt, setHiddenNoticeAt] = useState<number>();
  /** 决策卡片倒计时的重渲触发器（只有卡片存在时才跑）。 */
  const [, setTick] = useState(0);

  async function send(command: BrowserPreviewCommand): Promise<BrowserPreviewState | undefined> {
    const payload: BrowserPreviewCommand = { ...command, tabId };
    try {
      const next = await window.piDesktop.browserPreview(payload);
      setState(next);
      setLocalError(undefined);
      return next;
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "浏览器操作失败");
      return undefined;
    }
  }

  async function navigate(event: FormEvent): Promise<void> {
    event.preventDefault();
    await navigateTo(address);
  }

  // 导航的唯一实现：地址栏表单提交与书签点击共用（成功后同步地址栏与该标签页
  // 的记忆地址）。若目标域名命中站点视口记忆，先下发 viewport 再 navigate，
  // 首次请求即携带正确的 Mobile/Desktop UA，无需加载后再二次刷新。
  async function navigateTo(url: string): Promise<void> {
    const resolved = resolveBrowserViewportForUrl(url, undefined, { automation: automationTab });
    if (resolved.origin && resolved.siteMatched) {
      lastOriginRef.current = resolved.origin;
      tabViewportMemory.set(tabId, resolved.config);
      setViewportConfig(resolved.config);
      setSiteMatched(true);
      await send({ type: "viewport", config: resolved.config, reloadOnUaChange: false });
    }
    const next = await send({ type: "navigate", url });
    if (!next?.url) return;
    setAddress(next.url);
    saveBrowserAddress(tabId, next.url);
  }

  async function cancelAutomation(): Promise<void> {
    try {
      await window.piDesktop.browserAutomationCancel(tabId);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "取消浏览器操作失败");
    }
  }

  async function takeOverAutomation(): Promise<void> {
    try {
      await window.piDesktop.browserAutomationControl(tabId, "takeover");
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "接管浏览器操作失败");
    }
  }

  async function resumeAutomation(): Promise<void> {
    try {
      await window.piDesktop.browserAutomationControl(tabId, "resume");
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "交回浏览器控制权失败");
    }
  }

  function togglePickMode(): void {
    const next = !pickMode;
    setPickMode(next);
    void send({ type: "pick-mode", enabled: next });
  }

  function updateViewport(patch: Partial<BrowserViewportConfig>): void {
    const next = normalizeBrowserViewportConfig(patch, viewportConfig);
    tabViewportMemory.set(tabId, next);
    setViewportConfig(next);
    const activeUrl = state.url || undefined;
    if (browserOriginKey(activeUrl)) {
      setSiteMatched(saveSiteBrowserViewport(activeUrl, next));
    }
  }

  function resetSiteViewport(): void {
    const activeUrl = state.url || undefined;
    clearSiteBrowserViewport(activeUrl);
    const defaults = storedDefaultBrowserViewport();
    tabViewportMemory.set(tabId, defaults);
    setDefaultViewport(defaults);
    setViewportConfig(defaults);
    setSiteMatched(false);
  }

  function saveViewportAsDefault(): void {
    saveDefaultBrowserViewport(viewportConfig);
    tabViewportMemory.set(tabId, viewportConfig);
    setDefaultViewport(viewportConfig);
    // 已成为全局默认后，当前域名不再需要冗余的站点覆盖条目。
    if (state.url) clearSiteBrowserViewport(state.url);
    setSiteMatched(false);
  }

  /** 人工下载决策（保存 / 另存为… / 取消）——落盘与搬移全在主进程。 */
  async function decideDownload(id: string, action: "save" | "save-as" | "cancel"): Promise<void> {
    await send({ type: "download-decision", id, action });
  }

  function setDownloadPrefs(patch: { ask?: boolean; chooseDir?: boolean }): void {
    void send({ type: "download-prefs-set", ...patch });
  }

  function toggleDownloadMenu(open: boolean): void {
    setDownloadMenuOpen(open);
    // 打开时读回真值：配置由主进程持有（设置页保存不会覆盖它）。
    if (open) void send({ type: "download-prefs" });
  }

  // 一次性聚焦地址栏（面板「打开浏览器」：按完快捷键就能直接输网址）。
  // 同一令牌只消费一次，所以切走标签再回来不会反复抢焦点；延一拍是因为预览面板
  // 正在展开，隐藏态下 focus() 会在面板可见前被浏览器丢掉。
  // 消费标记必须在定时器里写：StrictMode 会把 effect 跑两遍，提前写标记会让
  // 第一遍的 cleanup 清掉定时器、第二遍直接早退，结果永远聚焦不上（dev 实测）。
  useEffect(() => {
    if (!focusAddress || handledFocusTokenRef.current === focusAddress) return;
    const timer = window.setTimeout(() => {
      handledFocusTokenRef.current = focusAddress;
      addressInputRef.current?.focus();
      addressInputRef.current?.select();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [focusAddress, tabId]);

  useEffect(() => window.piDesktop.onBrowserPreviewState(tabId, (next) => {
    setState(next);
    if (next.url && !addressFocusedRef.current) setAddress(next.url);
    // 主进程在 AI 接管普通标签时会自动升级为 1280 桌面画布：同步回本地状态，避免菜单显示错位。
    if (next.viewport?.config && next.automating) {
      const pushed = next.viewport.config;
      setViewportConfig((prev) => {
        if (browserViewportConfigsEqual(prev, pushed)) return prev;
        syncedFromMainRef.current = pushed;
        tabViewportMemory.set(tabId, pushed);
        return pushed;
      });
    }
    onStateChange?.(next);
  }), [tabId]);

  // 手动元素选择结果（页面 preload 的就地输入卡确认后 → main 转发，note 已随行）：
  // 直接交给上层写入聊天输入框——渲染端不再有自己的确认卡片。
  useEffect(() => window.piDesktop.onBrowserElementPicked((next) => {
    if (next.tabId !== tabId) return;
    setPickMode(false);
    onPickSend?.(next, next.note ?? "");
  }), [tabId, onPickSend]);

  useEffect(() => window.piDesktop.onBrowserTextSelected((selection) => {
    if (selection.tabId !== tabId) return;
    void (async () => {
      let error: string | undefined;
      try {
        if (!onTextSelection) throw new Error("当前没有可用的聊天会话");
        await onTextSelection(selection);
      } catch (reason) {
        error = reason instanceof Error && reason.message.trim() ? reason.message : "发送失败，请重试";
      }
      await window.piDesktop.browserPreview({ type: "selection-reply", tabId, requestId: selection.requestId, ok: !error, ...(error ? { error } : {}) });
    })().catch(() => { /* 标签页可能已关闭，页面侧会按超时提示。 */ });
  }), [tabId, onTextSelection]);

  // Browser→browser tab switches reuse this component instance (only tabId
  // changes): reset the stale address/state of the previous tab until the
  // controller pushes the new tab's snapshot.
  useEffect(() => {
    const saved = storedBrowserAddress(tabId);
    const resolved = resolveBrowserViewportForUrl(saved, undefined, { automation: isAutomationTabId(tabId) });
    const restored = resolved.siteMatched ? resolved.config : (tabViewportMemory.get(tabId) ?? resolved.config);
    lastOriginRef.current = resolved.origin;
    syncedFromMainRef.current = undefined;
    setState(emptyState);
    setLocalError(undefined);
    setAddress(saved);
    setPickMode(false);
    setDefaultViewport(storedDefaultBrowserViewport());
    setViewportConfig(restored);
    setSiteMatched(resolved.siteMatched);
  }, [tabId]);

  // 域名变化时自动应用目标站点的记忆视口：
  // - 新域名有专属记忆 → 立即切换到该站点记忆；
  // - 从一个真实域名跳到另一个无记忆的域名 → 恢复全局默认，避免前一站的桌面/手机配置泄漏；
  // - 从新标签页（无域名）首次进入无记忆域名 → 保留用户刚在工具栏选好的配置。
  useEffect(() => {
    const nextOrigin = browserOriginKey(state.url);
    if (!nextOrigin || nextOrigin === lastOriginRef.current) return;
    const prevOrigin = lastOriginRef.current;
    lastOriginRef.current = nextOrigin;
    const resolved = resolveBrowserViewportForUrl(state.url, undefined, { automation: automationTab });
    if (resolved.siteMatched) {
      tabViewportMemory.set(tabId, resolved.config);
      setViewportConfig((prev) => (browserViewportConfigsEqual(prev, resolved.config) ? prev : resolved.config));
      setSiteMatched(true);
      return;
    }
    if (prevOrigin) {
      tabViewportMemory.set(tabId, resolved.config);
      setViewportConfig((prev) => (browserViewportConfigsEqual(prev, resolved.config) ? prev : resolved.config));
      setSiteMatched(false);
    } else if (!browserViewportConfigsEqual(viewportConfig, resolved.config)) {
      // 用户在空页先选好形态再导航到首个站点：顺手为该站点记住。
      tabViewportMemory.set(tabId, viewportConfig);
      setSiteMatched(saveSiteBrowserViewport(state.url, viewportConfig));
    } else {
      setSiteMatched(false);
    }
  }, [state.url, tabId, viewportConfig, automationTab]);

  // 作品「运行」的一次性导航：主进程通过 tab-meta 下达 initialUrl，本组件负责
  // 消费一次。这里**主动读回**（而不是从 state 推送上读）以免与上面的 tabId 重置
  // effect 竞争（同一 commit 内第二 effect 看到的还是上一帧的 state）。
  // sessionStorage 标记保证切标签/折叠面板/重渲染都不会重复导航，也不会把用户
  // 后来的手动导航冲掉。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snapshot = await send({ type: "tab-meta" });
      const target = snapshot?.initialUrl;
      if (!target || cancelled) return;
      const key = `pidesktop.gallery-started-${tabId}`;
      try {
        if (window.sessionStorage.getItem(key) === target) return;
        window.sessionStorage.setItem(key, target);
      } catch {
        // 演示环境等 storage 不可用：宁可重复一次也不卡死
      }
      const next = await send({ type: "navigate", url: target });
      if (next?.url) {
        setAddress(next.url);
        saveBrowserAddress(tabId, next.url);
      }
    })();
    return () => { cancelled = true; };
    // send 是每次渲染重建的局部函数：依赖它会让 effect 每渲染都跑；只依赖 tabId，
    // 消费标记已保证幂等（重新发布时新挂载的面板会重新读回新值）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  useEffect(() => {
    void send({ type: "visible", visible: !suspended && viewportReady });
    // 面板挂起（切到其他标签/面板收起）时退出选择模式，避免用户回来时误点；
    // pick-mode off 同时会让页面内已打开的就地输入卡关闭。
    if (suspended) {
      setPickMode(false);
      void window.piDesktop.browserPreview({ type: "pick-mode", enabled: false, tabId });
    }
  }, [suspended, tabId, viewportReady]);

  // 决策卡片的倒计时：只在有卡片时跑（每秒重渲一次，无卡片时零成本）。
  useEffect(() => {
    if (!state.pendingDownloads?.length) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [state.pendingDownloads?.[0]?.id]);

  // 一次性提示（已保存到…/另存为失败…）4 秒后本地隐藏。
  useEffect(() => {
    const notice = state.downloadNotice;
    if (!notice) return;
    const timer = window.setTimeout(() => setHiddenNoticeAt(notice.at), 4000);
    return () => window.clearTimeout(timer);
  }, [state.downloadNotice?.at]);

  useLayoutEffect(() => () => {
    // Deactivation (tab switch, panel collapse) must NOT destroy the loaded
    // page: hide the native view instead, so switching back restores it
    // instantly. Real tab removal is closed explicitly by the preview owner.
    void window.piDesktop.browserPreview({ type: "visible", visible: false, tabId });
    void window.piDesktop.browserPreview({ type: "pick-mode", enabled: false, tabId });
  }, [tabId]);

  // 量测视口矩形（含窗口内位置）：设备框布局与 bounds 上报都从它推导。
  //
  // ⚠️ 首帧量测必须**同步**做，不能只挂在 requestAnimationFrame 上：主窗口被别的应用
  // 完全遮挡或最小化时页面是 hidden，**rAF 与 ResizeObserver 回调都不会再触发**
  //（2026-09-24 真机探针 p6 实测：hidden 时 rAF 3 秒不落、RO 只回 stall），而布局仍可
  // 强制计算（同探针：隐藏页 getBoundingClientRect 照常返回真实尺寸）。首帧若走 rAF，
  // 面板打开后永远不会回送 bounds，AI 的 browser_screenshot 会一直卡在「标签页未能变为
  // 可见」8 秒超时；后续尺寸变化（拖分隔条 / 切设备框）仍走 rAF 节流路径。
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame = 0;
    let retryTimer = 0;
    let retries = 0;
    let cancelled = false;
    setViewportReady(false);
    const commit = (bounds: DOMRect): boolean => {
      if (bounds.width <= 0 || bounds.height <= 0) {
        setViewportReady(false);
        void send({ type: "visible", visible: false });
        return false;
      }
      setViewportReady(true);
      setViewportRect((prev) => prev && prev.left === bounds.left && prev.top === bounds.top && prev.width === bounds.width && prev.height === bounds.height ? prev : { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height });
      return true;
    };
    // 尺寸还没落定时（面板入场首帧）用 setTimeout 补几次：定时器在隐藏页里仍会跑（会被
    // 节流到 ~1s，但不会像 rAF 那样完全停摆），所以这也是遮挡/最小化下的兜底。
    const measureNow = (): void => {
      if (cancelled) return;
      if (commit(viewport.getBoundingClientRect())) return;
      if (retries >= 5) return;
      retries += 1;
      retryTimer = window.setTimeout(measureNow, 120);
    };
    const measure = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!cancelled && !suspendedRef.current) commit(viewport.getBoundingClientRect());
      });
    };
    const tracker = createAncestorTransitionTracker({
      element: viewport,
      onMeasure: (rect) => { if (!cancelled) commit(rect); },
      isPaused: () => cancelled || suspendedRef.current
    });
    trackerRef.current = tracker;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    window.addEventListener("resize", measure);
    measureNow();
    return () => {
      cancelled = true;
      trackerRef.current = undefined;
      tracker.dispose();
      cancelAnimationFrame(frame);
      window.clearTimeout(retryTimer);
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [tabId]);

  // 挂载或从挂起恢复可见时（含右侧预览面板折叠/展开动画中途反复点击、拖拽结束、
  // 弹层关闭）：同步重测一次并追完仍在进行的祖先 CSS 过渡，确保 bounds 在
  // visible:true 前落地，且不会停在 translateX/Y 过渡中途。
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (suspended) {
      trackerRef.current?.stop();
      return;
    }
    const bounds = viewport.getBoundingClientRect();
    if (bounds.width > 0 && bounds.height > 0) {
      setViewportReady(true);
      setViewportRect((prev) => prev && prev.left === bounds.left && prev.top === bounds.top && prev.width === bounds.width && prev.height === bounds.height ? prev : { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height });
    }
    trackerRef.current?.track();
  }, [suspended, tabId]);

  // 原生 WebContentsView 位于所有 DOM 之上。下拉菜单打开时不再把页面完全隐藏，
  // 而是从页面顶部让出一段菜单空间，页面仍保持可渲染，browser_screenshot 不会因
  // 工具栏菜单打开而等待到超时。
  const menuOcclusionTop = Math.max(
    deviceMenuOpen ? 350 : 0,
    bookmarksMenuOpen ? 360 : 0,
    downloadMenuOpen ? 280 : 0
  );
  const availableRect = useMemo(() => {
    if (!viewportRect) return undefined;
    return {
      x: viewportRect.left,
      y: viewportRect.top + menuOcclusionTop,
      width: viewportRect.width,
      height: Math.max(1, viewportRect.height - menuOcclusionTop)
    };
  }, [viewportRect, menuOcclusionTop]);

  // 视口配置变化 → 下发给主进程（单一真值源，由主进程落地 enableDeviceEmulation + UA）。
  useLayoutEffect(() => {
    if (syncedFromMainRef.current && browserViewportConfigsEqual(syncedFromMainRef.current, viewportConfig)) {
      syncedFromMainRef.current = undefined;
      return;
    }
    void send({ type: "viewport", config: viewportConfig });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewportConfig, tabId]);

  // 容器可用矩形变化 → 原样上报主进程，由主进程按当前视口计划计算居中/缩放后的最终 view bounds。
  useLayoutEffect(() => {
    if (!availableRect) return;
    const bounds: BrowserPreviewBounds = availableRect;
    void send({ type: "bounds", bounds });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableRect, tabId]);

  // 优先展示主进程回推的真实视口态，首帧尚未回推时用纯函数做零闪烁本地投影。
  const fallbackPlan = useMemo(
    () => (availableRect ? computeBrowserViewportPlan({ width: availableRect.width, height: availableRect.height }, viewportConfig) : undefined),
    [availableRect, viewportConfig]
  );
  const activeViewport = state.viewport && browserViewportConfigsEqual(state.viewport.config, viewportConfig)
    ? state.viewport
    : fallbackPlan
      ? {
          config: viewportConfig,
          scale: fallbackPlan.scale,
          viewportWidth: fallbackPlan.viewportWidth,
          viewportHeight: fallbackPlan.viewportHeight,
          frameWidth: fallbackPlan.frameWidth,
          frameHeight: fallbackPlan.frameHeight,
          offsetX: fallbackPlan.offsetX,
          letterboxed: fallbackPlan.letterboxed,
          useMobileUa: fallbackPlan.useMobileUa,
          overflowDetected: fallbackPlan.overflowDetected
        }
      : undefined;

  const error = localError ?? state.error;
  const pendingDownloads = state.pendingDownloads ?? [];
  const pending = pendingDownloads[0];
  const notice = state.downloadNotice && state.downloadNotice.at !== hiddenNoticeAt ? state.downloadNotice : undefined;
  const secondsLeft = pending ? Math.max(0, Math.ceil((pending.deadlineAt - Date.now()) / 1000)) : 0;
  const showDeviceFrame = Boolean(!state.poppedOut && activeViewport?.letterboxed && availableRect);
  const showVerticalCanvasFoot = Boolean(
    !state.poppedOut
    && state.attached
    && !error
    && activeViewport
    && availableRect
    && activeViewport.frameHeight < availableRect.height - 28
  );
  const currentOrigin = browserOriginKey(state.url);
  return (
    <div className="browser-preview">
      {/* 横幅统一收进一个容器：grid 的行定义只需认容器，多条横幅（AI 操作中 /
          选择元素 / 下载提示 / 下载决策）同时存在也不会把工具栏挤到隐式行上。 */}
      {(state.automating !== undefined || state.handoff !== undefined || state.backgroundOwned || pickMode || notice !== undefined || pending !== undefined) && (
        <div className="browser-preview-banners">
      {state.backgroundOwned && (
        <div className="browser-background-banner" role="status">
          <Globe2 size={13} />
          <span>后台助手浏览器（实时围观 / 可手动扫码或操作，放回后台不中断任务）</span>
          <div className="browser-background-actions">
            {onSendToBackground && (
              <button type="button" className="browser-background-return" onClick={() => onSendToBackground(tabId)}>
                放回后台
              </button>
            )}
            {onForceClose && (
              <button
                type="button"
                className="browser-background-close"
                title="立即关闭并销毁此后台浏览器（将取消其正在进行的浏览器操作）"
                onClick={() => onForceClose(tabId)}
              >
                <X size={12} />
                <span>关闭浏览器</span>
              </button>
            )}
          </div>
        </div>
      )}
      {state.handoff && (
        <div className="browser-handoff-banner" role="status" aria-live="assertive">
          <Hand size={14} />
          {state.handoff.mode === "delegated" ? (
            <span title={state.handoff.reason}>AI 请求你操作：{state.handoff.reason}</span>
          ) : (
            <span>你已接管浏览器，AI 已暂停等待</span>
          )}
          <div className="browser-handoff-actions">
            <button type="button" className="browser-handoff-resume" onClick={() => void resumeAutomation()}>
              {state.handoff.mode === "delegated" ? "已完成，交回 AI" : "交回 AI"}
            </button>
            <button type="button" className="browser-handoff-cancel" title="取消当前浏览器任务" aria-label="取消当前浏览器任务" onClick={() => void cancelAutomation()}>
              <X size={13} />取消
            </button>
          </div>
        </div>
      )}
      {state.automating && !state.handoff && (
        <div className="browser-automating-banner" role="status" aria-live="polite">
          <LoaderCircle className="spinning" size={14} />
          <span>AI 正在操作浏览器：{state.automating}</span>
          <button type="button" className="browser-automating-takeover" title="暂停 AI 并接管当前页面，完成后可交回 AI 继续" onClick={() => void takeOverAutomation()}><Hand size={12} />接管</button>
          <button type="button" className="browser-automating-cancel" title="取消本次浏览器操作" aria-label="取消本次浏览器操作" onClick={() => void cancelAutomation()}><X size={13} />取消</button>
        </div>
      )}
      {pickMode && (
        <div className="browser-pick-hint" role="status">
          <Crosshair size={13} />
          <span>点击页面中的元素以选取，或再次点击工具栏按钮取消</span>
        </div>
      )}
      {notice && (
        <div className={`browser-download-notice${notice.tone === "error" ? " error" : ""}`} role="status" aria-live="polite">
          {notice.tone === "error" ? <AlertCircle size={13} /> : <Info size={13} />}
          <span title={notice.text}>{notice.text}</span>
        </div>
      )}
      {pending && (
        <div className="browser-download-prompt" role="dialog" aria-label="保存下载文件">
          <div className="browser-download-head">
            <Download size={14} />
            <span className="browser-download-copy">
              <strong title={pending.filename}>{pending.filename}</strong>
              <small title={pending.filePath}>
                {[
                  pending.source ? `来自 ${pending.source}` : "",
                  pending.totalBytes ? formatDownloadSize(pending.totalBytes) : "",
                  pending.downloaded ? "已下载完成" : "下载中",
                  `保存到 ${pending.directory}`
                ].filter(Boolean).join(" · ")}
              </small>
            </span>
            {pendingDownloads.length > 1 && <em className="browser-download-count">另有 {pendingDownloads.length - 1} 个待处理</em>}
          </div>
          <div className="browser-download-actions">
            <button type="button" className="primary" onClick={() => void decideDownload(pending.id, "save")}>保存</button>
            <button type="button" onClick={() => void decideDownload(pending.id, "save-as")}>另存为…</button>
            <button type="button" onClick={() => void decideDownload(pending.id, "cancel")}>取消</button>
            <em className="browser-download-timer">{secondsLeft} 秒后自动保存</em>
          </div>
        </div>
      )}
        </div>
      )}
      <form className="browser-preview-toolbar" data-preview-zone="browser-bar" onSubmit={(event) => void navigate(event)}>
        <button type="button" title="后退" aria-label="后退" disabled={!state.canGoBack} onClick={() => void send({ type: "back" })}><ArrowLeft size={15} /></button>
        <button type="button" title="前进" aria-label="前进" disabled={!state.canGoForward} onClick={() => void send({ type: "forward" })}><ArrowRight size={15} /></button>
        <button type="button" title={state.loading ? "停止加载" : "刷新"} aria-label={state.loading ? "停止加载" : "刷新"} disabled={!state.attached} onClick={() => void send({ type: state.loading ? "stop" : "reload" })}>{state.loading ? <X size={15} /> : <RefreshCw size={15} />}</button>
        <BrowserViewportMenu
          config={viewportConfig}
          defaultConfig={defaultViewport}
          scale={activeViewport?.scale ?? 1}
          siteOrigin={currentOrigin}
          siteMatched={siteMatched}
          onChange={updateViewport}
          onResetSite={resetSiteViewport}
          onSetAsDefault={saveViewportAsDefault}
          onMenuOpenChange={setDeviceMenuOpen}
        />
        <label className="browser-address"><Globe2 size={14} /><input ref={addressInputRef} value={address} aria-label="浏览器地址" placeholder="输入网址，或用 browser_navigate 让 AI 打开页面" spellCheck={false} onFocus={() => { addressFocusedRef.current = true; }} onBlur={() => { addressFocusedRef.current = false; }} onChange={(event) => setAddress(event.target.value)} /></label>
        <BrowserBookmarksMenu currentUrl={state.url} currentTitle={state.title} onNavigate={(url) => void navigateTo(url)} onMenuOpenChange={setBookmarksMenuOpen} />
        <BrowserDownloadMenu prefs={state.downloadPrefs} onSetPrefs={setDownloadPrefs} onMenuOpenChange={toggleDownloadMenu} />
        <button type="button" className={pickMode ? "active" : ""} data-control="browser-pick" title={pickMode ? "取消元素选择" : "选择页面元素（可发送到聊天框）"} aria-label={pickMode ? "取消元素选择" : "选择页面元素"} aria-pressed={pickMode} disabled={!state.attached || state.poppedOut} onClick={togglePickMode}><Crosshair size={15} /></button>
        <button type="button" className={state.poppedOut ? "active" : ""} title={state.poppedOut ? "将独立窗口收回侧边栏" : "弹出独立 1280×800 浏览器窗口（零刷新）"} aria-label={state.poppedOut ? "将独立窗口收回侧边栏" : "弹出独立浏览器窗口"} aria-pressed={Boolean(state.poppedOut)} disabled={!state.attached} onClick={() => void send({ type: "popout", open: !state.poppedOut })}><AppWindow size={15} /></button>
        <button type="button" title="在系统浏览器中打开" aria-label="在系统浏览器中打开" disabled={!state.url} onClick={() => void send({ type: "open-external" })}><ExternalLink size={15} /></button>
      </form>
        {state.attached && error && (
          <div className="browser-preview-error" role="alert">
            <AlertCircle size={14} />
            <span>{error}</span>
            <button type="button" onClick={() => void send({ type: "reload" })}>重试</button>
          </div>
        )}
      <div className={`browser-preview-viewport${showDeviceFrame ? " letterboxed" : ""}`} ref={viewportRef}>
        {state.poppedOut && (
          <div className="browser-popout-placeholder" role="status">
            <AppWindow size={28} />
            <strong>当前页面已在独立 1280×800 窗口打开</strong>
            <p>扫码或操作完成后可随时收回，页面与登录态零刷新保留</p>
            <div className="browser-popout-placeholder-actions">
              <button type="button" className="primary" onClick={() => void send({ type: "popout", open: false })}>收回侧边栏</button>
              <button type="button" onClick={() => void send({ type: "popout", open: true })}>切到独立窗口</button>
            </div>
          </div>
        )}
        {!state.poppedOut && suspended && state.attached && !error && <div className="browser-preview-empty"><LoaderCircle className="spinning" size={24} /><strong>浏览器预览已临时暂停</strong></div>}
        {!state.poppedOut && !state.attached && <div className={`browser-preview-empty${error ? " error" : ""}`}>{state.loading ? <LoaderCircle className="spinning" size={24} /> : <Globe2 size={28} />}<strong>{error ?? "新标签页"}</strong></div>}
        {showDeviceFrame && activeViewport && availableRect && <div className="browser-device-frame" style={{ left: activeViewport.offsetX, top: menuOcclusionTop, width: activeViewport.frameWidth, height: activeViewport.frameHeight }} aria-hidden="true" />}
        {showVerticalCanvasFoot && activeViewport && (
          <div className="browser-viewport-foot" style={{ top: menuOcclusionTop + activeViewport.frameHeight + 8 }}>
            <span>桌面画布 {activeViewport.viewportWidth}×{activeViewport.viewportHeight}（{Math.round(activeViewport.scale * 100)}%）</span>
            <button type="button" onClick={() => void send({ type: "popout", open: true })}>弹出 1:1 窗口</button>
          </div>
        )}
      </div>
    </div>
  );
}
