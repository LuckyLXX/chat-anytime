import type { Rectangle, WebContents, WebContentsView } from "electron";
import {
  browserViewportConfigsEqual,
  browserViewportPreset,
  computeBrowserViewportPlan,
  DEFAULT_BROWSER_VIEWPORT,
  MOBILE_USER_AGENT,
  normalizeBrowserViewportConfig,
  shouldUseMobileUa,
  type BrowserDeviceEmulationParams,
  type BrowserViewportConfig,
  type BrowserViewportPlan,
  type BrowserViewportState
} from "../shared/browser-viewport.js";

/**
 * 侧边栏浏览器主进程视口与设备仿真控制器（单标签隔离）。
 *
 * 职责边界：
 * - 持有每个标签页唯一的视口配置真值（preset / fit / manualZoom / mobileUa）；
 * - 按 `computeBrowserViewportPlan` 计算原生 `WebContentsView` 放置矩形与
 *   `enableDeviceEmulation` 参数（跨标签零污染，彻底摆脱 `setZoomFactor` 按域共享问题）；
 * - 跨导航（`did-navigate` / `dom-ready`）自动重套仿真（Electron 43 导航会重置仿真）；
 * - 真实水平溢出探测：仅当 `scrollWidth > clientWidth + 2` 才记录溢出宽，
 *   绝不把当前仿真/缩放撑出的 `clientWidth` 当作内容宽度写回，根除正反馈死锁；
 * - 前后台宿主切换与休眠复活时干净暂停/恢复仿真，不污染后台自动化 1280×800 视口；
 * - 向浏览器自动化暴露 `inputScaleFor(tabId)`，保证 CDP 点击与仿真缩放精准对齐。
 */

interface TabViewportRuntime {
  config: BrowserViewportConfig;
  /** 仅记录真实超过当前视口的水平溢出宽度（CSS px）；导航/切模式/刷新一律清空。 */
  measuredOverflowWidth?: number;
  emulationActive: boolean;
  lastEmulationKey?: string;
  appliedMobileUa: boolean;
  defaultUa?: string;
  lastPlan?: BrowserViewportPlan;
  measureTimer?: ReturnType<typeof setTimeout>;
}

/** 序列化仿真参数，用于幂等去重，避免重复调 enableDeviceEmulation 引发页面闪烁。 */
function emulationKey(params: BrowserDeviceEmulationParams): string {
  return [
    params.screenPosition,
    params.screenSize.width,
    params.screenSize.height,
    params.viewSize.width,
    params.viewSize.height,
    params.deviceScaleFactor,
    params.scale.toFixed(4)
  ].join("|");
}

function viewportStatesEqual(a: BrowserViewportState | undefined, b: BrowserViewportState): boolean {
  if (!a) return false;
  return browserViewportConfigsEqual(a.config, b.config)
    && Math.abs(a.scale - b.scale) < 0.002
    && a.viewportWidth === b.viewportWidth
    && a.viewportHeight === b.viewportHeight
    && a.frameWidth === b.frameWidth
    && a.offsetX === b.offsetX
    && a.letterboxed === b.letterboxed
    && a.useMobileUa === b.useMobileUa
    && a.overflowDetected === b.overflowDetected;
}

function toViewportState(config: BrowserViewportConfig, plan: BrowserViewportPlan): BrowserViewportState {
  return {
    config,
    scale: plan.scale,
    viewportWidth: plan.viewportWidth,
    viewportHeight: plan.viewportHeight,
    frameWidth: plan.frameWidth,
    offsetX: plan.offsetX,
    letterboxed: plan.letterboxed,
    useMobileUa: plan.useMobileUa,
    overflowDetected: plan.overflowDetected
  };
}

export class BrowserViewportManager {
  private readonly runtimes = new Map<string, TabViewportRuntime>();

  private ensure(tabId: string): TabViewportRuntime {
    let runtime = this.runtimes.get(tabId);
    if (!runtime) {
      runtime = {
        config: { ...DEFAULT_BROWSER_VIEWPORT },
        emulationActive: false,
        appliedMobileUa: false
      };
      this.runtimes.set(tabId, runtime);
    }
    return runtime;
  }

  configFor(tabId: string): BrowserViewportConfig {
    return this.runtimes.get(tabId)?.config ?? DEFAULT_BROWSER_VIEWPORT;
  }

  /** 更新单标签视口配置；返回本次是否改变了移动 UA 意图与模式。 */
  setConfig(
    tabId: string,
    patch: Partial<BrowserViewportConfig>
  ): { config: BrowserViewportConfig; changed: boolean; uaChanged: boolean; presetOrFitChanged: boolean } {
    const runtime = this.ensure(tabId);
    const prev = runtime.config;
    const next = normalizeBrowserViewportConfig(patch, prev);
    const changed = !browserViewportConfigsEqual(prev, next);
    const uaChanged = shouldUseMobileUa(prev) !== shouldUseMobileUa(next);
    const presetOrFitChanged = prev.preset !== next.preset || prev.fit !== next.fit;
    runtime.config = next;
    // 切换设备或缩放模式时必须清掉旧溢出量测，杜绝历史宽度锁死新模式。
    if (presetOrFitChanged) {
      runtime.measuredOverflowWidth = undefined;
    }
    return { config: next, changed, uaChanged, presetOrFitChanged };
  }

  /**
   * 兼容旧 `{ type: "zoom", factor }` 命令：转换为手动缩放配置（或 factor≈1 时恢复 1:1）。
   */
  setLegacyZoom(tabId: string, factor: number): BrowserViewportConfig {
    const safe = Number.isFinite(factor) ? factor : 1;
    const isOne = Math.abs(safe - 1) < 0.002;
    const { config } = this.setConfig(tabId, isOne ? { fit: true, manualZoom: 1 } : { fit: false, manualZoom: safe });
    return config;
  }

  /** 新建或重建 WebContentsView 时重置绑定在旧 webContents 实例上的运行态，保留用户配置。 */
  onViewCreated(tabId: string, contents: WebContents): void {
    const runtime = this.ensure(tabId);
    runtime.emulationActive = false;
    runtime.lastEmulationKey = undefined;
    runtime.appliedMobileUa = false;
    runtime.measuredOverflowWidth = undefined;
    runtime.defaultUa = typeof contents.getUserAgent === "function" ? contents.getUserAgent() : undefined;
    this.syncUserAgent(runtime, contents);
  }

  /** 页面即将开始新导航 / 发生页内导航 / 刷新时清除旧页面的溢出量测。 */
  resetMeasurement(tabId: string): void {
    const runtime = this.runtimes.get(tabId);
    if (!runtime) return;
    if (runtime.measureTimer !== undefined) {
      clearTimeout(runtime.measureTimer);
      runtime.measureTimer = undefined;
    }
    runtime.measuredOverflowWidth = undefined;
  }

  /** 导航后强制失效仿真去重键（Electron 43 导航可能重置渲染端设备仿真，需要重套）。 */
  invalidateEmulation(tabId: string): void {
    const runtime = this.runtimes.get(tabId);
    if (!runtime) return;
    runtime.lastEmulationKey = undefined;
  }

  /**
   * 标签页托管到后台无感宿主（固定 1280×800）时暂停前台仿真并恢复桌面 UA，
   * 避免窄侧边栏的缩放或手机模式干扰后台 AI 自动化渲染；用户配置仍保留，
   * 下次拉回前台围观时自动恢复。
   */
  suspendForBackground(tabId: string, contents: WebContents | undefined): void {
    const runtime = this.runtimes.get(tabId);
    if (!runtime) return;
    if (runtime.measureTimer !== undefined) {
      clearTimeout(runtime.measureTimer);
      runtime.measureTimer = undefined;
    }
    if (contents && !contents.isDestroyed()) {
      if (runtime.emulationActive) {
        contents.disableDeviceEmulation?.();
      }
      if (runtime.appliedMobileUa && runtime.defaultUa && typeof contents.setUserAgent === "function") {
        contents.setUserAgent(runtime.defaultUa);
        runtime.appliedMobileUa = false;
      }
    }
    runtime.emulationActive = false;
    runtime.lastEmulationKey = undefined;
  }

  /** 无 bounds 阶段（如首次导航前）提前同步单标签 User-Agent。 */
  syncUserAgentFor(tabId: string, contents: WebContents | undefined): boolean {
    if (!contents || contents.isDestroyed()) return false;
    const runtime = this.ensure(tabId);
    return this.syncUserAgent(runtime, contents);
  }

  /**
   * 把当前视口计划应用到前台 `WebContentsView`：
   * 1. 按 plan 计算居中/铺满后的真实 `view.setBounds`；
   * 2. 幂等应用 `enableDeviceEmulation` / `disableDeviceEmulation`；
   * 3. 同步单标签 User-Agent（必要时返回 `uaChanged: true` 供调用方决定是否刷新）；
   * 4. 返回最新的 `BrowserViewportState`（仅当与 `prevState` 变化时标 `stateChanged: true`）。
   */
  applyForeground(
    tabId: string,
    view: WebContentsView,
    containerBounds: Rectangle,
    prevState?: BrowserViewportState
  ): { plan: BrowserViewportPlan; state: BrowserViewportState; stateChanged: boolean; uaAppliedChange: boolean } {
    const runtime = this.ensure(tabId);
    const contents = view.webContents;
    const plan = computeBrowserViewportPlan(
      { width: containerBounds.width, height: containerBounds.height },
      runtime.config,
      runtime.measuredOverflowWidth
    );
    runtime.lastPlan = plan;

    view.setBounds({
      x: containerBounds.x + plan.offsetX,
      y: containerBounds.y,
      width: Math.max(1, plan.frameWidth),
      height: Math.max(1, plan.frameHeight)
    });

    let uaAppliedChange = false;
    if (!contents.isDestroyed()) {
      uaAppliedChange = this.syncUserAgent(runtime, contents);
      // 清除任何可能残留的 host 级 zoom（防止旧版本持久化的 zoom 叠加在设备仿真上）。
      if (typeof contents.getZoomFactor === "function" && Math.abs(contents.getZoomFactor() - 1) > 0.002) {
        contents.setZoomFactor?.(1);
      }
      if (plan.emulate && plan.emulation) {
        const key = emulationKey(plan.emulation);
        if (!runtime.emulationActive || runtime.lastEmulationKey !== key) {
          contents.enableDeviceEmulation?.(plan.emulation);
          runtime.emulationActive = true;
          runtime.lastEmulationKey = key;
        }
      } else if (runtime.emulationActive) {
        contents.disableDeviceEmulation?.();
        runtime.emulationActive = false;
        runtime.lastEmulationKey = undefined;
      }
    }

    const state = toViewportState(runtime.config, plan);
    return {
      plan,
      state,
      stateChanged: !viewportStatesEqual(prevState, state),
      uaAppliedChange
    };
  }

  /**
   * 调度一次防抖的真实水平溢出探测（只在桌面/自适应的「适应窗口」模式下运行）。
   * 探测结果只有确实发生水平溢出时才回调 `onOverflowChanged`，从而重跑 `applyForeground`。
   */
  scheduleOverflowMeasure(
    tabId: string,
    delayMs: number,
    resolveContents: () => WebContents | undefined,
    onOverflowChanged: () => void
  ): void {
    const runtime = this.runtimes.get(tabId);
    if (!runtime) return;
    if (runtime.measureTimer !== undefined) {
      clearTimeout(runtime.measureTimer);
      runtime.measureTimer = undefined;
    }
    const preset = browserViewportPreset(runtime.config.preset);
    if (!runtime.config.fit || preset.mobile) return;

    runtime.measureTimer = setTimeout(() => {
      runtime.measureTimer = undefined;
      void this.measureOverflow(tabId, resolveContents, onOverflowChanged);
    }, delayMs);
  }

  private async measureOverflow(
    tabId: string,
    resolveContents: () => WebContents | undefined,
    onOverflowChanged: () => void
  ): Promise<void> {
    const runtime = this.runtimes.get(tabId);
    const contents = resolveContents();
    if (!runtime || !contents || contents.isDestroyed()) return;
    const preset = browserViewportPreset(runtime.config.preset);
    if (!runtime.config.fit || preset.mobile) return;

    try {
      const result = await contents.executeJavaScript(
        "(() => { const d = document.documentElement; const b = document.body; const cw = Math.max(d ? d.clientWidth : 0, window.innerWidth || 0); const sw = Math.max(d ? d.scrollWidth : 0, b ? b.scrollWidth : 0); return [cw, sw]; })()",
        false
      );
      if (!Array.isArray(result) || result.length < 2) return;
      const clientWidth = Number(result[0]);
      const scrollWidth = Number(result[1]);
      if (!Number.isFinite(clientWidth) || !Number.isFinite(scrollWidth) || clientWidth <= 0 || scrollWidth <= 0) return;
      // 关键防自锁判据：只认「真实大于当前 CSS 视口宽」的水平溢出；
      // 若页面已经完整适配当前视口（scrollWidth <= clientWidth + 2），绝不把 clientWidth
      // 写回 measuredOverflowWidth，避免 zoom/emulation 撑出的视口宽反过来锁死自己。
      if (scrollWidth <= clientWidth + 2) return;
      const nextOverflow = Math.ceil(scrollWidth);
      if (runtime.measuredOverflowWidth !== undefined && Math.abs(runtime.measuredOverflowWidth - nextOverflow) < 2) return;
      runtime.measuredOverflowWidth = nextOverflow;
      onOverflowChanged();
    } catch {
      // 渲染进程销毁或文档未就绪时静默忽略。
    }
  }

  /**
   * 供浏览器自动化（CDP `Input.dispatchMouseEvent`）读取的鼠标坐标换算系数。
   * 后台托管或未启用缩放仿真时恒返回 1；启用仿真缩放时返回仿真 scale。
   */
  inputScaleFor(tabId: string): number {
    const runtime = this.runtimes.get(tabId);
    if (!runtime || !runtime.emulationActive) return 1;
    return runtime.lastPlan?.inputScale ?? 1;
  }

  disposeTab(tabId: string): void {
    const runtime = this.runtimes.get(tabId);
    if (runtime?.measureTimer !== undefined) clearTimeout(runtime.measureTimer);
    this.runtimes.delete(tabId);
  }

  private syncUserAgent(runtime: TabViewportRuntime, contents: WebContents): boolean {
    const wantMobile = shouldUseMobileUa(runtime.config);
    if (wantMobile === runtime.appliedMobileUa) return false;
    if (typeof contents.setUserAgent !== "function") {
      runtime.appliedMobileUa = wantMobile;
      return false;
    }
    if (wantMobile) {
      if (!runtime.defaultUa && typeof contents.getUserAgent === "function") {
        runtime.defaultUa = contents.getUserAgent();
      }
      contents.setUserAgent(MOBILE_USER_AGENT);
      runtime.appliedMobileUa = true;
      return true;
    }
    if (runtime.defaultUa) {
      contents.setUserAgent(runtime.defaultUa);
    }
    runtime.appliedMobileUa = false;
    return true;
  }
}
