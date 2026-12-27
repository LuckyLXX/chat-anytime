import {
  AI_DEFAULT_BROWSER_VIEWPORT,
  browserOriginKey,
  browserViewportConfigsEqual,
  DEFAULT_BROWSER_VIEWPORT,
  isBrowserViewportPresetId,
  normalizeBrowserViewportConfig,
  type BrowserViewportConfig
} from "../../../shared/browser-viewport";

/**
 * 浏览器预览的视口偏好持久化：
 * - 全局默认视口（无新键时平滑兼容旧 `pidesktop.preview-device` / `pidesktop.preview-fit`）；
 * - 按域名（origin）记住的站点专属视口（例如老式内部 OA 记住为「标准桌面 1280 · 适应窗口」，
 *   而其他响应式站点继续保持「自适应」），采用最近使用顺序封顶 120 条防止存储膨胀。
 */

const DEFAULT_VIEWPORT_KEY = "pidesktop.browser-viewport.default";
const SITE_VIEWPORTS_KEY = "pidesktop.browser-viewport.sites";
const LEGACY_DEVICE_KEY = "pidesktop.preview-device";
const LEGACY_FIT_KEY = "pidesktop.preview-fit";
const MAX_SITE_ENTRIES = 120;

interface StoredSiteEntry {
  config: BrowserViewportConfig;
  updatedAt: number;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function getStorage(storage?: StorageLike): StorageLike | undefined {
  if (storage) return storage;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function parseJson<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function readSiteMap(storage?: StorageLike): Record<string, StoredSiteEntry> {
  const store = getStorage(storage);
  if (!store) return {};
  const parsed = parseJson<Record<string, unknown>>(store.getItem(SITE_VIEWPORTS_KEY));
  if (!parsed || typeof parsed !== "object") return {};
  const clean: Record<string, StoredSiteEntry> = {};
  for (const [origin, entry] of Object.entries(parsed)) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { config?: Partial<BrowserViewportConfig>; updatedAt?: unknown };
    if (!record.config || typeof record.config !== "object") continue;
    clean[origin] = {
      config: normalizeBrowserViewportConfig(record.config),
      updatedAt: Number.isFinite(Number(record.updatedAt)) ? Number(record.updatedAt) : 0
    };
  }
  return clean;
}

function writeSiteMap(map: Record<string, StoredSiteEntry>, storage?: StorageLike): void {
  const store = getStorage(storage);
  if (!store) return;
  const entries = Object.entries(map).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_SITE_ENTRIES);
  try {
    if (entries.length === 0) store.removeItem(SITE_VIEWPORTS_KEY);
    else store.setItem(SITE_VIEWPORTS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // storage 可能不可用或配额满：静默降级为内存态
  }
}

/** 读取浏览器全局默认视口（首次升级时兼容旧设备视口键）。 */
export function storedDefaultBrowserViewport(storage?: StorageLike): BrowserViewportConfig {
  const store = getStorage(storage);
  if (!store) return { ...DEFAULT_BROWSER_VIEWPORT };
  const parsed = parseJson<Partial<BrowserViewportConfig>>(store.getItem(DEFAULT_VIEWPORT_KEY));
  if (parsed && typeof parsed === "object") {
    return normalizeBrowserViewportConfig(parsed);
  }
  const legacyDevice = store.getItem(LEGACY_DEVICE_KEY);
  const legacyFit = store.getItem(LEGACY_FIT_KEY);
  if (isBrowserViewportPresetId(legacyDevice) || legacyFit !== null) {
    return normalizeBrowserViewportConfig({
      ...(isBrowserViewportPresetId(legacyDevice) ? { preset: legacyDevice } : {}),
      ...(legacyFit !== null ? { fit: legacyFit !== "0" } : {})
    });
  }
  return { ...DEFAULT_BROWSER_VIEWPORT };
}

/** 保存浏览器全局默认视口。 */
export function saveDefaultBrowserViewport(config: BrowserViewportConfig, storage?: StorageLike): void {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.setItem(DEFAULT_VIEWPORT_KEY, JSON.stringify(normalizeBrowserViewportConfig(config)));
  } catch {
    // storage 不可用时静默忽略
  }
}

/** 读取指定 URL 所属域名的专属视口偏好（未记住时返回 undefined）。 */
export function storedSiteBrowserViewport(url: string | undefined, storage?: StorageLike): BrowserViewportConfig | undefined {
  const origin = browserOriginKey(url);
  if (!origin) return undefined;
  return readSiteMap(storage)[origin]?.config;
}

/**
 * 为指定 URL 的域名保存视口偏好。
 * 若该偏好与当前全局默认完全一致，则清理该域名条目，避免留下冗余覆盖。
 */
export function saveSiteBrowserViewport(url: string | undefined, config: BrowserViewportConfig, storage?: StorageLike): boolean {
  const origin = browserOriginKey(url);
  if (!origin) return false;
  const normalized = normalizeBrowserViewportConfig(config);
  const defaults = storedDefaultBrowserViewport(storage);
  const map = readSiteMap(storage);
  if (browserViewportConfigsEqual(normalized, defaults)) {
    if (!(origin in map)) return false;
    delete map[origin];
    writeSiteMap(map, storage);
    return false;
  }
  map[origin] = { config: normalized, updatedAt: Date.now() };
  writeSiteMap(map, storage);
  return true;
}

/** 清除指定 URL 所属域名的专属视口偏好。 */
export function clearSiteBrowserViewport(url: string | undefined, storage?: StorageLike): void {
  const origin = browserOriginKey(url);
  if (!origin) return;
  const map = readSiteMap(storage);
  if (!(origin in map)) return;
  delete map[origin];
  writeSiteMap(map, storage);
}

/**
 * 解析某 URL 应采用的视口配置：
 * 1) 优先命中该域名的用户专属记忆；
 * 2) 否则若是 AI 自动化标签页，回落「标准桌面 1280 · 适应窗口」（避免窄栏把 PC 站压进移动断点）；
 * 3) 否则回落用户全局默认视口。
 */
export function resolveBrowserViewportForUrl(
  url: string | undefined,
  storage?: StorageLike,
  options?: { automation?: boolean }
): { config: BrowserViewportConfig; origin?: string; siteMatched: boolean } {
  const origin = browserOriginKey(url);
  const site = origin ? readSiteMap(storage)[origin]?.config : undefined;
  if (site) return { config: site, origin, siteMatched: true };
  if (options?.automation) {
    return { config: { ...AI_DEFAULT_BROWSER_VIEWPORT }, origin, siteMatched: false };
  }
  return { config: storedDefaultBrowserViewport(storage), origin, siteMatched: false };
}
