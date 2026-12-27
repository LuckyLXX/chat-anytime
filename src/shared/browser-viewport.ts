/**
 * 侧边栏浏览器视口与设备仿真共享模型（主进程与渲染端共用，零 Electron/DOM 依赖）。
 *
 * 与 HTML 工件预览（`renderer/src/lib/preview-device.ts`）解耦：
 * 真实互联网网页有 UA 分流、`<meta name="viewport">`、内层滚动容器、SPA 路由、
 * 以及跨标签同域 `setZoomFactor` 串台等问题；浏览器侧统一由主进程通过
 * `webContents.enableDeviceEmulation` 与 `setUserAgent` 落地，并由本模块提供
 * 纯函数布局/仿真计划计算。
 */

export type BrowserViewportPresetId = "responsive" | "desktop-compact" | "desktop" | "tablet" | "phone";

export interface BrowserViewportPreset {
  id: BrowserViewportPresetId;
  label: string;
  /** 目标 CSS 宽度；responsive 为 0（跟随侧边栏宽度）。 */
  width: number;
  /** 是否使用移动视口仿真（screenPosition="mobile"，启用 viewport meta 与移动端自动适配）。 */
  mobile: boolean;
  /** 该预设默认的移动 User-Agent 状态（phone 默认开启，tablet 默认关闭但可手动勾选）。 */
  defaultMobileUa: boolean;
  /** 菜单右侧展示的简短说明。 */
  hint: string;
}

export const BROWSER_VIEWPORT_PRESETS: readonly BrowserViewportPreset[] = [
  { id: "responsive", label: "自适应", width: 0, mobile: false, defaultMobileUa: false, hint: "跟随面板" },
  { id: "desktop-compact", label: "标准桌面", width: 1280, mobile: false, defaultMobileUa: false, hint: "1280px" },
  { id: "desktop", label: "宽屏桌面", width: 1440, mobile: false, defaultMobileUa: false, hint: "1440px" },
  { id: "tablet", label: "平板", width: 768, mobile: true, defaultMobileUa: false, hint: "768px" },
  { id: "phone", label: "手机", width: 390, mobile: true, defaultMobileUa: true, hint: "390px" }
];

export const BROWSER_ZOOM_STEPS: readonly number[] = [0.5, 0.65, 0.75, 0.85, 1, 1.15, 1.25, 1.5];

export const MIN_FIT_SCALE = 0.25;
export const MIN_MANUAL_ZOOM = 0.35;
export const MAX_MANUAL_ZOOM = 2;
/** 自动适应超宽溢出时的上限宽度，避免页面内异常超宽元素把视图缩成不可见细条。 */
export const MAX_AUTO_FIT_WIDTH = 3840;

/** 手机仿真默认使用的现代移动浏览器 UA（触发 UA 分流站点下发移动版页面）。 */
export const MOBILE_USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";

export interface BrowserViewportConfig {
  preset: BrowserViewportPresetId;
  /** true = 适应窗口（超宽自动等比缩小）；false = 按 manualZoom 显示。 */
  fit: boolean;
  /** fit=false 时的手动缩放系数（0.35 ~ 2.0，默认 1）。 */
  manualZoom: number;
  /** phone/tablet 下是否启用移动端 UA；缺省时沿用预设的 defaultMobileUa。 */
  mobileUa?: boolean;
}

export const DEFAULT_BROWSER_VIEWPORT: BrowserViewportConfig = {
  preset: "responsive",
  fit: true,
  manualZoom: 1
};

/** AI 自动化标签页默认视口：标准 1280 宽桌面 + 适应窗口，避免被窄侧边栏压进移动断点。 */
export const AI_DEFAULT_BROWSER_VIEWPORT: BrowserViewportConfig = {
  preset: "desktop-compact",
  fit: true,
  manualZoom: 1
};

/** 桌面缩放适应窗口时的逻辑高度上限（4:3 比例封顶且不超过 1200px，避免把 100vh 拉爆成 1800px+ 竖长条）。 */
export const MAX_SCALED_DESKTOP_HEIGHT = 1200;
export const MIN_SCALED_DESKTOP_HEIGHT = 800;
export const MAX_SCALED_DESKTOP_ASPECT = 0.75;

/** 判断标签页 ID 是否属于 AI 自动化创建的标签页（`pi-browser-*`）。 */
export function isAutomationTabId(tabId: string | undefined): boolean {
  return typeof tabId === "string" && tabId.startsWith("pi-browser-");
}

export interface BrowserDeviceEmulationParams {
  screenPosition: "desktop" | "mobile";
  screenSize: { width: number; height: number };
  viewPosition: { x: number; y: number };
  deviceScaleFactor: number;
  viewSize: { width: number; height: number };
  scale: number;
}

export interface BrowserViewportPlan {
  /** 原生 WebContentsView 相对容器左缘的偏移（居中设备框时 > 0）。 */
  offsetX: number;
  /** 原生 WebContentsView 实际可视宽度（<= 容器宽）。 */
  frameWidth: number;
  /** 原生 WebContentsView 实际可视高度（= 容器高）。 */
  frameHeight: number;
  /** 页面看到的 CSS 视口宽度。 */
  viewportWidth: number;
  /** 页面看到的 CSS 视口高度。 */
  viewportHeight: number;
  /** 视觉渲染缩放比（1 = 100%）。 */
  scale: number;
  /** 是否需要调用 enableDeviceEmulation（false 时应 disableDeviceEmulation）。 */
  emulate: boolean;
  /** 仅 emulate=true 时存在。 */
  emulation?: BrowserDeviceEmulationParams;
  /** 是否切换移动端 User-Agent。 */
  useMobileUa: boolean;
  /** 供 CDP Input.dispatchMouseEvent 换算的坐标系数（CSS * inputScale）。 */
  inputScale: number;
  /** 容器宽于设备框时展示居中边框与底色。 */
  letterboxed: boolean;
  /** 是否因页面真实水平溢出而触发了额外的缩小适应。 */
  overflowDetected: boolean;
}

/** 推送给渲染端的当前标签页视口生效状态（主进程单一真值源）。 */
export interface BrowserViewportState {
  config: BrowserViewportConfig;
  scale: number;
  viewportWidth: number;
  viewportHeight: number;
  frameWidth: number;
  /** 原生 WebContentsView 实际可视高度（桌面缩小态收敛 100vh 畸变时可能小于容器高）。 */
  frameHeight: number;
  offsetX: number;
  letterboxed: boolean;
  useMobileUa: boolean;
  overflowDetected: boolean;
}

export function isBrowserViewportPresetId(value: unknown): value is BrowserViewportPresetId {
  return value === "responsive"
    || value === "desktop-compact"
    || value === "desktop"
    || value === "tablet"
    || value === "phone";
}

export function browserViewportPreset(id: BrowserViewportPresetId): BrowserViewportPreset {
  return BROWSER_VIEWPORT_PRESETS.find((preset) => preset.id === id) ?? BROWSER_VIEWPORT_PRESETS[0]!;
}

export function clampManualZoom(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 1;
  return Math.round(Math.min(MAX_MANUAL_ZOOM, Math.max(MIN_MANUAL_ZOOM, num)) * 100) / 100;
}

export function normalizeBrowserViewportConfig(
  raw?: Partial<BrowserViewportConfig> | null,
  base: BrowserViewportConfig = DEFAULT_BROWSER_VIEWPORT
): BrowserViewportConfig {
  const preset = isBrowserViewportPresetId(raw?.preset) ? raw.preset : base.preset;
  const fit = typeof raw?.fit === "boolean" ? raw.fit : base.fit;
  const manualZoom = raw?.manualZoom !== undefined ? clampManualZoom(raw.manualZoom) : clampManualZoom(base.manualZoom);
  const presetMeta = browserViewportPreset(preset);
  let mobileUa: boolean | undefined;
  if (presetMeta.mobile) {
    if (typeof raw?.mobileUa === "boolean") mobileUa = raw.mobileUa;
    else if (raw?.preset !== undefined && raw.preset !== base.preset) mobileUa = presetMeta.defaultMobileUa;
    else if (typeof base.mobileUa === "boolean") mobileUa = base.mobileUa;
    else mobileUa = presetMeta.defaultMobileUa;
  }
  return {
    preset,
    fit,
    manualZoom,
    ...(mobileUa !== undefined ? { mobileUa } : {})
  };
}

export function shouldUseMobileUa(config: BrowserViewportConfig): boolean {
  const preset = browserViewportPreset(config.preset);
  if (!preset.mobile) return false;
  return config.mobileUa ?? preset.defaultMobileUa;
}

export function browserViewportConfigsEqual(a: BrowserViewportConfig, b: BrowserViewportConfig): boolean {
  return a.preset === b.preset
    && a.fit === b.fit
    && Math.abs(a.manualZoom - b.manualZoom) < 0.002
    && shouldUseMobileUa(a) === shouldUseMobileUa(b);
}

/** 按预设缩放阶梯递增或递减一档（返回规范化后的手动缩放值）。 */
export function stepBrowserZoom(currentScale: number, direction: "in" | "out"): number {
  const current = Number.isFinite(currentScale) && currentScale > 0 ? currentScale : 1;
  if (direction === "in") {
    for (const step of BROWSER_ZOOM_STEPS) {
      if (step > current + 0.015) return step;
    }
    return MAX_MANUAL_ZOOM;
  }
  for (let index = BROWSER_ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    const step = BROWSER_ZOOM_STEPS[index]!;
    if (step < current - 0.015) return step;
  }
  return MIN_MANUAL_ZOOM;
}

/**
 * 提取用于按站点记忆视口偏好的域名键（协议 + host[:port]）。
 * 非 HTTP(S) 页面（about:blank、file:、data: 等）返回 undefined，不参与域名记忆。
 */
export function browserOriginKey(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.host) return undefined;
    return `${parsed.protocol}//${parsed.host.toLowerCase()}`;
  } catch {
    return undefined;
  }
}

/**
 * 计算原生 WebContentsView 的放置尺寸与设备仿真计划。
 *
 * 经 Electron 43.2.0 真机探针验证的核心约束：
 * 1. `viewSize.width * scale <= frameWidth`：若超出则右侧内容会被裁切且无法横向滚动；
 * 2. 跨标签用 `enableDeviceEmulation` 而非 `setZoomFactor`，彻底避免同 Session 同域串台；
 * 3. `mobile` 预设走 `screenPosition: "mobile"`，既原生支持 `<meta name="viewport">`，
 *    也能让无 viewport meta 的老式固定宽页面由 Chromium 自动完整缩放；
 * 4. `inputScale` 恒等于仿真 `scale`（未仿真为 1），供 CDP `Input.dispatchMouseEvent` 对齐坐标。
 */
export function computeBrowserViewportPlan(
  container: { width: number; height: number },
  rawConfig: Partial<BrowserViewportConfig> | BrowserViewportConfig,
  measuredOverflowWidth?: number
): BrowserViewportPlan {
  const width = Math.max(0, Math.round(container.width));
  const height = Math.max(0, Math.round(container.height));
  const config = normalizeBrowserViewportConfig(rawConfig);
  const preset = browserViewportPreset(config.preset);
  const useMobileUa = shouldUseMobileUa(config);

  if (width <= 0 || height <= 0) {
    return {
      offsetX: 0,
      frameWidth: width,
      frameHeight: height,
      viewportWidth: width,
      viewportHeight: height,
      scale: 1,
      emulate: false,
      useMobileUa,
      inputScale: 1,
      letterboxed: false,
      overflowDetected: false
    };
  }

  const overflow = measuredOverflowWidth && Number.isFinite(measuredOverflowWidth) && measuredOverflowWidth > 0
    ? Math.min(MAX_AUTO_FIT_WIDTH, Math.ceil(measuredOverflowWidth))
    : 0;

  if (config.fit) {
    if (preset.mobile) {
      if (width < preset.width) {
        const scale = Math.max(MIN_FIT_SCALE, Math.min(1, width / preset.width));
        const viewportWidth = Math.max(preset.width, Math.round(width / scale));
        const viewportHeight = Math.max(1, Math.round(height / scale));
        return {
          offsetX: 0,
          frameWidth: width,
          frameHeight: height,
          viewportWidth,
          viewportHeight,
          scale,
          emulate: true,
          emulation: {
            screenPosition: "mobile",
            screenSize: { width: viewportWidth, height: viewportHeight },
            viewPosition: { x: 0, y: 0 },
            deviceScaleFactor: 2,
            viewSize: { width: viewportWidth, height: viewportHeight },
            scale
          },
          useMobileUa,
          inputScale: scale,
          letterboxed: false,
          overflowDetected: false
        };
      }
      const frameWidth = preset.width;
      const offsetX = Math.max(0, Math.round((width - frameWidth) / 2));
      return {
        offsetX,
        frameWidth,
        frameHeight: height,
        viewportWidth: frameWidth,
        viewportHeight: height,
        scale: 1,
        emulate: true,
        emulation: {
          screenPosition: "mobile",
          screenSize: { width: frameWidth, height },
          viewPosition: { x: 0, y: 0 },
          deviceScaleFactor: 2,
          viewSize: { width: frameWidth, height },
          scale: 1
        },
        useMobileUa,
        inputScale: 1,
        letterboxed: offsetX > 0,
        overflowDetected: false
      };
    }

    const baseWidth = preset.id === "responsive" ? width : preset.width;
    const overflowDetected = overflow > baseWidth + 2;
    const targetWidth = overflowDetected ? overflow : baseWidth;
    if (width < targetWidth) {
      const scale = Math.max(MIN_FIT_SCALE, Math.min(1, width / targetWidth));
      const viewportWidth = Math.max(1, Math.round(width / scale));
      const rawViewportHeight = Math.max(1, Math.round(height / scale));
      // 约束缩放后的桌面逻辑高度，避免 500px 窄栏把 1280px 桌面拉成 1280×1800+ 细长竖屏破坏 100vh 布局。
      const maxDesktopHeight = Math.min(
        MAX_SCALED_DESKTOP_HEIGHT,
        Math.max(MIN_SCALED_DESKTOP_HEIGHT, Math.round(viewportWidth * MAX_SCALED_DESKTOP_ASPECT))
      );
      const viewportHeight = Math.min(rawViewportHeight, maxDesktopHeight);
      const frameHeight = viewportHeight < rawViewportHeight
        ? Math.min(height, Math.max(1, Math.round(viewportHeight * scale)))
        : height;
      return {
        offsetX: 0,
        frameWidth: width,
        frameHeight,
        viewportWidth,
        viewportHeight,
        scale,
        emulate: true,
        emulation: {
          screenPosition: "desktop",
          screenSize: { width: viewportWidth, height: viewportHeight },
          viewPosition: { x: 0, y: 0 },
          deviceScaleFactor: 0,
          viewSize: { width: viewportWidth, height: viewportHeight },
          scale
        },
        useMobileUa: false,
        inputScale: scale,
        letterboxed: frameHeight < height,
        overflowDetected
      };
    }

    if (preset.id === "responsive") {
      return {
        offsetX: 0,
        frameWidth: width,
        frameHeight: height,
        viewportWidth: width,
        viewportHeight: height,
        scale: 1,
        emulate: false,
        useMobileUa: false,
        inputScale: 1,
        letterboxed: false,
        overflowDetected: false
      };
    }

    const frameWidth = preset.width;
    const offsetX = Math.max(0, Math.round((width - frameWidth) / 2));
    return {
      offsetX,
      frameWidth,
      frameHeight: height,
      viewportWidth: frameWidth,
      viewportHeight: height,
      scale: 1,
      emulate: false,
      useMobileUa: false,
      inputScale: 1,
      letterboxed: offsetX > 0,
      overflowDetected: false
    };
  }

  // 手动缩放 / 原始比例模式（fit === false）
  const rawZoom = clampManualZoom(config.manualZoom);
  const nearOne = Math.abs(rawZoom - 1) < 0.002;
  const scale = nearOne ? 1 : rawZoom;
  const screenPosition: "desktop" | "mobile" = preset.mobile ? "mobile" : "desktop";
  const deviceScaleFactor = preset.mobile ? 2 : 0;

  if (preset.width > 0 && Math.round(preset.width * scale) <= width) {
    const frameWidth = Math.max(1, Math.round(preset.width * scale));
    const offsetX = Math.max(0, Math.round((width - frameWidth) / 2));
    const viewportWidth = preset.width;
    const viewportHeight = Math.max(1, Math.round(height / scale));
    const emulate = preset.mobile || !nearOne;
    return {
      offsetX,
      frameWidth,
      frameHeight: height,
      viewportWidth,
      viewportHeight,
      scale,
      emulate,
      ...(emulate ? {
        emulation: {
          screenPosition,
          screenSize: { width: viewportWidth, height: viewportHeight },
          viewPosition: { x: 0, y: 0 },
          deviceScaleFactor,
          viewSize: { width: viewportWidth, height: viewportHeight },
          scale
        }
      } : {}),
      useMobileUa,
      inputScale: emulate ? scale : 1,
      letterboxed: offsetX > 0,
      overflowDetected: false
    };
  }

  // 容器窄于缩放后的预设宽度（或自适应模式）：按 container / scale 计算 CSS 视口，
  // 保证 viewSize.width * scale === frameWidth，用户可清晰查看且保留原生横向滚动。
  const viewportWidth = Math.max(1, Math.round(width / scale));
  const viewportHeight = Math.max(1, Math.round(height / scale));
  const emulate = preset.mobile || !nearOne;
  return {
    offsetX: 0,
    frameWidth: width,
    frameHeight: height,
    viewportWidth,
    viewportHeight,
    scale,
    emulate,
    ...(emulate ? {
      emulation: {
        screenPosition,
        screenSize: { width: viewportWidth, height: viewportHeight },
        viewPosition: { x: 0, y: 0 },
        deviceScaleFactor,
        viewSize: { width: viewportWidth, height: viewportHeight },
        scale
      }
    } : {}),
    useMobileUa,
    inputScale: emulate ? scale : 1,
    letterboxed: false,
    overflowDetected: false
  };
}
