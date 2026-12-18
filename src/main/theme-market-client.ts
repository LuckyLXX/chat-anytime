/**
 * 自定义主题商店 HTTP 客户端（与作品市场客户端同构，共用同一后端服务的 `/themes` / `/api/v1/themes/*` 路由，
 * 同时兼容静态 `.json` 索引源）。
 *
 * REST API 协议：
 *   GET  /api/v1/themes/ping
 *   GET  /api/v1/themes?keyword&mode&hasWallpaper&tag&sortBy&order&page&pageSize
 *   GET  /api/v1/themes/{slug}?version=
 *   GET  /api/v1/themes/{slug}/assets/{path}
 *   GET  /api/v1/themes/{slug}/download?version=   （原始 .cattheme + 可选 X-Content-SHA256）
 *   POST /api/v1/themes                            （上传 .cattheme / 原始主题 .zip）
 */

import { createHash } from "node:crypto";
import {
  isStaticThemeMarketUrl,
  normalizeThemeMarketBaseUrl,
  normalizeThemeSlug,
  type ThemeMarketModePalette,
  type ThemeMarketPalettePair,
  type ThemeMarketPingInfo,
  type ThemeMarketQuery,
  type ThemeMarketTheme,
  type ThemeMarketThemeDetail,
  type ThemeMarketVersion
} from "../shared/theme-market.js";
import {
  buildMarketApiUrl,
  defaultMarketFetch,
  type MarketFetch,
  type MarketFetchResponse
} from "./gallery-market-client.js";

const REQUEST_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_DOWNLOAD_BYTES = 70 * 1024 * 1024;

class ThemeMarketHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asTimestamp(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function resolveHttpUrl(baseUrl: string, candidate?: string): string | undefined {
  const raw = asString(candidate);
  if (!raw) return undefined;
  try {
    const base = isStaticThemeMarketUrl(baseUrl) ? baseUrl : `${baseUrl.replace(/\/+$/u, "")}/`;
    const resolved = new URL(raw, base);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return undefined;
    return resolved.toString();
  } catch {
    return undefined;
  }
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function extractErrorMessage(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const errObj = isPlainRecord(parsed.error) ? parsed.error : undefined;
    const msg = asString(errObj?.message) ?? asString(parsed.message) ?? asString(parsed.error);
    if (msg) return msg;
  } catch {
    // non-json error body
  }
  return trimmed.slice(0, 180);
}

async function fetchJson(url: string, fetcher: MarketFetch, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: MarketFetchResponse;
  try {
    response = await fetcher(url, controller.signal);
  } catch (error) {
    if (isTimeoutError(error)) throw new Error("主题商店请求超时，请检查地址或网络连接");
    throw new Error(`无法连接到主题商店：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
  if (response.status < 200 || response.status >= 300) {
    const detail = extractErrorMessage(await response.text().catch(() => ""));
    throw new ThemeMarketHttpError(
      response.status,
      detail ? `主题商店返回错误（HTTP ${response.status}）：${detail}` : `主题商店返回 HTTP ${response.status}`
    );
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error("主题商店返回的内容不是合法 JSON，请确认商店地址是否正确");
  }
  if (isPlainRecord(parsed) && parsed.ok === false) {
    const errObj = isPlainRecord(parsed.error) ? parsed.error : undefined;
    const msg = asString(errObj?.message) ?? asString(parsed.message) ?? "未知错误";
    throw new Error(`主题商店返回错误：${msg}`);
  }
  return parsed;
}

function normalizeModePalette(raw: unknown): ThemeMarketModePalette | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const surface = asString(raw.surface);
  const accent = asString(raw.accent);
  if (!surface || !accent) return undefined;
  return {
    surface,
    sidebar: asString(raw.sidebar) ?? surface,
    border: asString(raw.border) ?? "#333333",
    text: asString(raw.text) ?? "#f4f4f6",
    textMuted: asString(raw.textMuted) ?? "#8e8e9a",
    accent,
    accentSoft: asString(raw.accentSoft) ?? surface,
    userBubble: asString(raw.userBubble) ?? surface,
    userBubbleBorder: asString(raw.userBubbleBorder) ?? asString(raw.border) ?? "transparent",
    textOnUserBubble: asString(raw.textOnUserBubble) ?? asString(raw.text) ?? "#ffffff",
    aiBubble: asString(raw.aiBubble) ?? surface,
    aiBubbleBorder: asString(raw.aiBubbleBorder) ?? asString(raw.border) ?? "transparent",
    ...(asString(raw.wallpaperAsset) ? { wallpaperAsset: asString(raw.wallpaperAsset) } : {})
  };
}

function normalizePalettePair(raw: unknown): ThemeMarketPalettePair | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const light = normalizeModePalette(raw.light);
  const dark = normalizeModePalette(raw.dark);
  if (!light || !dark) return undefined;
  return { light, dark };
}

function normalizeMarketTheme(raw: unknown, baseUrl: string): ThemeMarketTheme | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const slug = normalizeThemeSlug(raw.slug);
  const name = asString(raw.name) ?? asString(raw.title);
  const version = asString(raw.version) ?? asString(raw.latestVersion);
  if (!slug || !name || !version) return undefined;

  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((item) => asString(item)).filter((item): item is string => Boolean(item)).slice(0, 8)
    : [];
  const rawModes = Array.isArray(raw.modes)
    ? [...new Set(raw.modes.filter((m): m is "light" | "dark" => m === "light" || m === "dark"))]
    : [];
  const modes: Array<"light" | "dark"> = rawModes.length > 0 ? rawModes : ["light", "dark"];

  const lightWallpaperUrl = resolveHttpUrl(baseUrl, asString(raw.lightWallpaperUrl));
  const darkWallpaperUrl = resolveHttpUrl(baseUrl, asString(raw.darkWallpaperUrl));
  const downloadUrl = resolveHttpUrl(baseUrl, asString(raw.downloadUrl) ?? asString(raw.packageUrl));
  const palette = normalizePalettePair(raw.palette);
  const sha256Raw = asString(raw.sha256);
  const sha256 = sha256Raw && /^[a-f0-9]{64}$/iu.test(sha256Raw) ? sha256Raw.toLowerCase() : undefined;
  const description = asString(raw.description);
  const author = asString(raw.author) ?? asString(raw.publisherName);
  const packageBytes = asNumber(raw.packageBytes) ?? asNumber(raw.size);
  const updatedAt = asTimestamp(raw.updatedAt ?? raw.updated_at);
  const createdAt = asTimestamp(raw.createdAt ?? raw.created_at);

  return {
    slug,
    name,
    ...(description ? { description } : {}),
    version,
    ...(author ? { author } : {}),
    tags,
    modes,
    hasWallpaper: raw.hasWallpaper === true || Boolean(lightWallpaperUrl || darkWallpaperUrl),
    ...(raw.hasVideo === true ? { hasVideo: true } : {}),
    ...(lightWallpaperUrl ? { lightWallpaperUrl } : {}),
    ...(darkWallpaperUrl ? { darkWallpaperUrl } : {}),
    ...(palette ? { palette } : {}),
    assetCount: Math.max(0, Math.round(asNumber(raw.assetCount) ?? 0)),
    downloads: Math.max(0, Math.round(asNumber(raw.downloads) ?? 0)),
    ...(packageBytes !== undefined && packageBytes >= 0 ? { packageBytes } : {}),
    ...(sha256 ? { sha256 } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(createdAt !== undefined ? { createdAt } : {})
  };
}

function normalizeMarketVersions(raw: unknown, baseUrl: string): ThemeMarketVersion[] {
  if (!Array.isArray(raw)) return [];
  const out: ThemeMarketVersion[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const version = asString(item.version);
    if (!version) continue;
    const changelog = asString(item.changelog);
    const sha256Raw = asString(item.sha256);
    const sha256 = sha256Raw && /^[a-f0-9]{64}$/iu.test(sha256Raw) ? sha256Raw.toLowerCase() : undefined;
    const packageBytes = asNumber(item.packageBytes) ?? asNumber(item.size);
    const downloadUrl = resolveHttpUrl(baseUrl, asString(item.downloadUrl) ?? asString(item.packageUrl));
    const createdAt = asTimestamp(item.createdAt ?? item.created_at);
    out.push({
      version,
      ...(changelog ? { changelog } : {}),
      ...(sha256 ? { sha256 } : {}),
      ...(packageBytes !== undefined && packageBytes >= 0 ? { packageBytes } : {}),
      ...(downloadUrl ? { downloadUrl } : {}),
      ...(createdAt !== undefined ? { createdAt } : {})
    });
  }
  return out;
}

interface StaticThemeIndex {
  name?: string;
  version?: string;
  themes: ThemeMarketThemeDetail[];
}

async function fetchStaticThemeIndex(baseUrl: string, fetcher: MarketFetch): Promise<StaticThemeIndex> {
  const parsed = await fetchJson(baseUrl, fetcher);
  const rawList = Array.isArray(parsed)
    ? parsed
    : isPlainRecord(parsed) && Array.isArray(parsed.themes)
      ? parsed.themes
      : isPlainRecord(parsed) && Array.isArray(parsed.items)
        ? parsed.items
        : undefined;
  if (!rawList) {
    throw new Error("静态主题商店索引格式不合法：需要包含 themes 或 items 数组");
  }
  const themes: ThemeMarketThemeDetail[] = [];
  for (const item of rawList) {
    const base = normalizeMarketTheme(item, baseUrl);
    if (!base) continue;
    const rec = item as Record<string, unknown>;
    const css = typeof rec.css === "string" ? rec.css : "";
    const assetBaseUrl = resolveHttpUrl(baseUrl, asString(rec.assetBaseUrl));
    const readme = asString(rec.readme);
    const minAppVersion = asString(rec.minAppVersion);
    const versions = normalizeMarketVersions(rec.versions, baseUrl);
    themes.push({
      ...base,
      css,
      ...(assetBaseUrl ? { assetBaseUrl } : {}),
      ...(readme ? { readme } : {}),
      ...(minAppVersion ? { minAppVersion } : {}),
      versions: versions.length > 0 ? versions : [{
        version: base.version,
        ...(base.sha256 ? { sha256: base.sha256 } : {}),
        ...(base.packageBytes !== undefined ? { packageBytes: base.packageBytes } : {}),
        ...(base.downloadUrl ? { downloadUrl: base.downloadUrl } : {}),
        ...(base.updatedAt !== undefined ? { createdAt: base.updatedAt } : {})
      }]
    });
  }
  const name = isPlainRecord(parsed) ? asString(parsed.name) : undefined;
  const version = isPlainRecord(parsed) ? asString(parsed.version) : undefined;
  return { ...(name ? { name } : {}), ...(version ? { version } : {}), themes };
}

function filterAndSortStaticThemes(themes: readonly ThemeMarketThemeDetail[], query: ThemeMarketQuery): { total: number; items: ThemeMarketTheme[] } {
  const kw = query.keyword?.trim().toLowerCase() ?? "";
  const tag = query.tag?.trim().toLowerCase() ?? "";
  let filtered = themes.filter((theme) => {
    if (query.mode === "dual" && !(theme.modes.includes("light") && theme.modes.includes("dark"))) return false;
    if (query.mode === "light" && !theme.modes.includes("light")) return false;
    if (query.mode === "dark" && !theme.modes.includes("dark")) return false;
    if (query.hasWallpaper && !theme.hasWallpaper) return false;
    if (tag && !theme.tags.some((item) => item.toLowerCase() === tag)) return false;
    if (kw) {
      const hay = [theme.name, theme.slug, theme.description ?? "", theme.author ?? "", ...theme.tags].join(" ").toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  const dir = query.order === "asc" ? 1 : -1;
  filtered = [...filtered].sort((a, b) => {
    if (query.sortBy === "name") return a.name.localeCompare(b.name) * dir;
    if (query.sortBy === "downloads") return (a.downloads - b.downloads) * dir;
    return ((a.updatedAt ?? 0) - (b.updatedAt ?? 0)) * dir;
  });

  const page = Math.max(1, Math.floor(query.page));
  const pageSize = Math.max(1, Math.min(100, Math.floor(query.pageSize)));
  const start = (page - 1) * pageSize;
  return {
    total: filtered.length,
    items: filtered.slice(start, start + pageSize)
  };
}

/** 测试主题商店连通性（自动识别 REST 服务与静态 `.json` 索引）。 */
export async function themeMarketPing(rawBaseUrl: string, fetcher: MarketFetch = defaultMarketFetch): Promise<ThemeMarketPingInfo> {
  const baseUrl = normalizeThemeMarketBaseUrl(rawBaseUrl);
  const startedAt = Date.now();
  if (isStaticThemeMarketUrl(baseUrl)) {
    const index = await fetchStaticThemeIndex(baseUrl, fetcher);
    return {
      mode: "static",
      ...(index.name ? { name: index.name } : {}),
      ...(index.version ? { version: index.version } : {}),
      themeCount: index.themes.length,
      supportsUpload: false,
      latencyMs: Math.max(1, Date.now() - startedAt)
    };
  }
  const parsed = await fetchJson(buildMarketApiUrl(baseUrl, "/api/v1/themes/ping"), fetcher);
  const data = isPlainRecord(parsed) && isPlainRecord(parsed.data) ? parsed.data : isPlainRecord(parsed) ? parsed : {};
  return {
    mode: "api",
    ...(asString(data.name) ? { name: asString(data.name) } : {}),
    ...(asString(data.version) ? { version: asString(data.version) } : {}),
    ...(asNumber(data.themeCount) !== undefined ? { themeCount: Math.max(0, Math.round(asNumber(data.themeCount)!)) } : {}),
    ...(asNumber(data.workCount) !== undefined ? { workCount: Math.max(0, Math.round(asNumber(data.workCount)!)) } : {}),
    ...(asNumber(data.maxPackageBytes) !== undefined ? { maxPackageBytes: Math.max(0, Math.round(asNumber(data.maxPackageBytes)!)) } : {}),
    ...(typeof data.supportsUpload === "boolean" ? { supportsUpload: data.supportsUpload } : {}),
    ...(typeof data.requiresToken === "boolean" ? { requiresToken: data.requiresToken } : {}),
    latencyMs: Math.max(1, Date.now() - startedAt)
  };
}

/** 浏览/搜索主题商店列表。 */
export async function themeMarketList(
  rawBaseUrl: string,
  query: ThemeMarketQuery,
  fetcher: MarketFetch = defaultMarketFetch
): Promise<{ total: number; themes: ThemeMarketTheme[]; storeName?: string }> {
  const baseUrl = normalizeThemeMarketBaseUrl(rawBaseUrl);
  if (isStaticThemeMarketUrl(baseUrl)) {
    const index = await fetchStaticThemeIndex(baseUrl, fetcher);
    const { total, items } = filterAndSortStaticThemes(index.themes, query);
    return { total, themes: items, ...(index.name ? { storeName: index.name } : {}) };
  }
  const url = buildMarketApiUrl(baseUrl, "/api/v1/themes", {
    keyword: query.keyword?.trim() || undefined,
    mode: query.mode && query.mode !== "all" ? query.mode : undefined,
    hasWallpaper: query.hasWallpaper ? "true" : undefined,
    tag: query.tag?.trim() || undefined,
    sortBy: query.sortBy,
    order: query.order,
    page: Math.max(1, Math.floor(query.page)),
    pageSize: Math.max(1, Math.min(100, Math.floor(query.pageSize)))
  });
  const parsed = await fetchJson(url, fetcher);
  const data = isPlainRecord(parsed) && isPlainRecord(parsed.data) ? parsed.data : isPlainRecord(parsed) ? parsed : {};
  const rawItems = Array.isArray(data.items) ? data.items : Array.isArray(data.themes) ? data.themes : [];
  const themes = rawItems.map((item) => normalizeMarketTheme(item, baseUrl)).filter((item): item is ThemeMarketTheme => Boolean(item));
  const total = Math.max(themes.length, Math.round(asNumber(data.total) ?? themes.length));
  const storeName = asString(data.name) ?? asString(data.storeName);
  return { total, themes, ...(storeName ? { storeName } : {}) };
}

/** 查询单个主题详情（含完整 CSS 与资产直出根地址，用于实时预览与详情弹窗）。 */
export async function themeMarketDetail(
  rawBaseUrl: string,
  slug: string,
  version?: string,
  fetcher: MarketFetch = defaultMarketFetch
): Promise<ThemeMarketThemeDetail> {
  const baseUrl = normalizeThemeMarketBaseUrl(rawBaseUrl);
  const safeSlug = normalizeThemeSlug(slug);
  if (!safeSlug) throw new Error(`主题标识不合法：${slug}`);
  if (isStaticThemeMarketUrl(baseUrl)) {
    const index = await fetchStaticThemeIndex(baseUrl, fetcher);
    const hit = index.themes.find((item) => item.slug === safeSlug);
    if (!hit) throw new Error(`主题商店中找不到主题「${safeSlug}」`);
    return hit;
  }
  const url = buildMarketApiUrl(baseUrl, `/api/v1/themes/${encodeURIComponent(safeSlug)}`, {
    version: version?.trim() || undefined
  });
  const parsed = await fetchJson(url, fetcher);
  const data = isPlainRecord(parsed) && isPlainRecord(parsed.data) ? parsed.data : isPlainRecord(parsed) ? parsed : {};
  const themeRaw = isPlainRecord(data.theme) ? data.theme : data;
  const base = normalizeMarketTheme(themeRaw, baseUrl);
  if (!base) throw new Error(`无法解析主题「${safeSlug}」的详情数据`);
  const css = typeof data.css === "string" ? data.css : typeof themeRaw.css === "string" ? themeRaw.css : "";
  const assetBaseUrl = resolveHttpUrl(
    baseUrl,
    asString(data.assetBaseUrl) ?? `./api/v1/themes/${encodeURIComponent(safeSlug)}/assets`
  );
  const assets = Array.isArray(data.assets)
    ? data.assets.map((item) => asString(item)).filter((item): item is string => Boolean(item))
    : undefined;
  const versions = normalizeMarketVersions(data.versions ?? themeRaw.versions, baseUrl);
  const readme = asString(data.readme) ?? asString(themeRaw.readme);
  const minAppVersion = asString(themeRaw.minAppVersion);
  return {
    ...base,
    css,
    ...(assetBaseUrl ? { assetBaseUrl } : {}),
    ...(assets ? { assets } : {}),
    ...(readme ? { readme } : {}),
    ...(minAppVersion ? { minAppVersion } : {}),
    versions: versions.length > 0 ? versions : [{
      version: base.version,
      ...(base.sha256 ? { sha256: base.sha256 } : {}),
      ...(base.packageBytes !== undefined ? { packageBytes: base.packageBytes } : {}),
      ...(base.downloadUrl ? { downloadUrl: base.downloadUrl } : {})
    }]
  };
}

/** 下载主题的 `.cattheme` 原始字节并强校验 sha256。 */
export async function themeMarketDownloadPackage(
  rawBaseUrl: string,
  slug: string,
  version?: string,
  fetcher: MarketFetch = defaultMarketFetch
): Promise<{ bytes: Buffer; version: string; sha256: string; storeBaseUrl: string }> {
  const baseUrl = normalizeThemeMarketBaseUrl(rawBaseUrl);
  const safeSlug = normalizeThemeSlug(slug);
  if (!safeSlug) throw new Error(`主题标识不合法：${slug}`);

  let downloadUrl: string;
  let expectedSha256: string | undefined;
  let resolvedVersion = version?.trim() ?? "";

  if (isStaticThemeMarketUrl(baseUrl)) {
    const detail = await themeMarketDetail(baseUrl, safeSlug, version, fetcher);
    const verEntry = resolvedVersion
      ? detail.versions.find((item) => item.version === resolvedVersion)
      : detail.versions[0];
    resolvedVersion = verEntry?.version ?? detail.version;
    const targetUrl = verEntry?.downloadUrl ?? detail.downloadUrl;
    if (!targetUrl) throw new Error(`静态索引中的主题「${safeSlug}」缺少下载地址（downloadUrl）`);
    downloadUrl = targetUrl;
    expectedSha256 = verEntry?.sha256 ?? detail.sha256;
  } else {
    downloadUrl = buildMarketApiUrl(baseUrl, `/api/v1/themes/${encodeURIComponent(safeSlug)}/download`, {
      version: resolvedVersion || undefined
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  let response: MarketFetchResponse;
  try {
    response = await fetcher(downloadUrl, controller.signal);
  } catch (error) {
    if (isTimeoutError(error)) throw new Error("下载主题包超时，请重试");
    throw new Error(`下载主题包失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }

  if (response.status < 200 || response.status >= 300) {
    const detail = extractErrorMessage(await response.text().catch(() => ""));
    throw new ThemeMarketHttpError(
      response.status,
      detail ? `下载主题包失败（HTTP ${response.status}）：${detail}` : `下载主题包失败（HTTP ${response.status}）`
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  const bytes = Buffer.from(arrayBuffer);
  if (bytes.length === 0) throw new Error("下载的主题包为空文件");
  if (bytes.length > MAX_DOWNLOAD_BYTES) {
    throw new Error(`下载的主题包超过 ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))}MB 上限`);
  }

  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  const headerSha256 = response.headers?.get("x-content-sha256")?.trim().toLowerCase();
  const expected = expectedSha256 ?? (headerSha256 && /^[a-f0-9]{64}$/iu.test(headerSha256) ? headerSha256 : undefined);
  if (expected && actualSha256 !== expected) {
    throw new Error("下载的主题包完整性校验（sha256）失败，请重试");
  }

  return {
    bytes,
    version: resolvedVersion || "latest",
    sha256: actualSha256,
    storeBaseUrl: baseUrl
  };
}

/** 将 `.cattheme` 或主题 `.zip` 字节上传到主题商店（`POST /api/v1/themes`）。 */
export async function themeMarketUploadPackage(
  rawBaseUrl: string,
  archiveBytes: Buffer,
  options: {
    changelog?: string;
    token?: string;
    overwrite?: boolean;
    slug?: string;
    version?: string;
    name?: string;
    author?: string;
    description?: string;
    tags?: string[];
  } = {},
  fetcher: MarketFetch = defaultMarketFetch
): Promise<{ slug: string; version: string; replaced: boolean; storeBaseUrl: string }> {
  const baseUrl = normalizeThemeMarketBaseUrl(rawBaseUrl);
  if (isStaticThemeMarketUrl(baseUrl)) {
    throw new Error("当前配置的是只读静态索引源（.json），不支持直接上传；请改接动态主题商店服务地址");
  }
  if (!Buffer.isBuffer(archiveBytes) || archiveBytes.length === 0) {
    throw new Error("待上传的主题包为空");
  }
  const url = buildMarketApiUrl(baseUrl, "/api/v1/themes", {
    changelog: options.changelog?.trim() || undefined,
    overwrite: options.overwrite ? "true" : undefined,
    slug: options.slug?.trim() || undefined,
    version: options.version?.trim() || undefined,
    name: options.name?.trim() || undefined,
    author: options.author?.trim() || undefined,
    description: options.description?.trim() || undefined,
    tags: options.tags?.length ? options.tags.join(",") : undefined
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    Accept: "application/json"
  };
  const token = options.token?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  let response: MarketFetchResponse;
  try {
    response = await fetcher(url, controller.signal, { method: "POST", headers, body: archiveBytes });
  } catch (error) {
    if (isTimeoutError(error)) throw new Error("上传主题包超时，请检查网络连接或重试");
    throw new Error(`上传主题包失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }

  if (response.status < 200 || response.status >= 300) {
    const detail = extractErrorMessage(await response.text().catch(() => ""));
    throw new ThemeMarketHttpError(
      response.status,
      detail ? `发布主题失败（HTTP ${response.status}）：${detail}` : `发布主题失败（HTTP ${response.status}）`
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error("主题商店上传响应不是合法 JSON");
  }
  if (isPlainRecord(parsed) && parsed.ok === false) {
    const errObj = isPlainRecord(parsed.error) ? parsed.error : undefined;
    throw new Error(`发布主题失败：${asString(errObj?.message) ?? asString(parsed.message) ?? "未知错误"}`);
  }
  const data = isPlainRecord(parsed) && isPlainRecord(parsed.data) ? parsed.data : isPlainRecord(parsed) ? parsed : {};
  const slug = asString(data.slug);
  const version = asString(data.version);
  if (!slug || !version) throw new Error("主题商店上传响应缺少 slug 或 version");
  return {
    slug,
    version,
    replaced: data.replaced === true,
    storeBaseUrl: baseUrl
  };
}
