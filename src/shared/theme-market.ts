/**
 * 主题商店共享协议层（与作品市场共用同一服务端，以 `/themes` 与 `/api/v1/themes/*` 区分，也兼容静态 `.json` 索引源）。
 *
 * 设计原则：
 * - 商店地址配置落 `settings.themeMarket`（主进程独占写盘）；若未单独配置且已配置作品市场动态服务，
 *   UI 可一键推导并接入同服务的 `<galleryMarket>/themes`；
 * - 列表/详情/预览/下载安装/本地发布均由主进程执行（主进程直接管理 `<agentDir>/pidesktop-themes/`）；
 * - 实时预览把 CSS 中的安全相对 `url(...)` 改写为服务端资产直出 HTTP URL，无需先落盘即可整窗预览。
 */

import { CSS_URL_PATTERN, isExternalThemeReference, themeAssetRelativePath } from "./theme-assets.js";

/** 自定义主题商店连接配置（落 settings.json，不存密钥）。 */
export interface ThemeMarketSettings {
  /**
   * 主题商店基地址：
   * - REST 服务形态：如 `http://works.corp.local:8788/themes` 或 `http://works.corp.local:8788`
   * - 静态索引形态：以 `.json` 结尾，如 `https://internal.corp/themes/index.json`
   */
  baseUrl: string;
  /** 显示名称（缺省「主题商店」）。 */
  name?: string;
}

/** 主题商店关联元数据（随 `CustomThemeDefinition.market` 持久化，用于判断已安装/可更新与续发新版）。 */
export interface CustomThemeMarketMeta {
  slug: string;
  version: string;
  author?: string;
  description?: string;
  tags?: string[];
  marketBaseUrl?: string;
  updatedAt?: number;
}

export type ThemeMarketSort = "updated_at" | "downloads" | "name";
export type ThemeMarketModeFilter = "all" | "dual" | "light" | "dark";

export interface ThemeMarketQuery {
  keyword?: string;
  mode?: ThemeMarketModeFilter;
  hasWallpaper?: boolean;
  tag?: string;
  sortBy: ThemeMarketSort;
  order: "asc" | "desc";
  page: number;
  pageSize: number;
}

/** 单一明暗模式下的色板快照（服务端解析并下发，卡片立即可绘制气泡与底色预览）。 */
export interface ThemeMarketModePalette {
  surface: string;
  sidebar: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  userBubble: string;
  userBubbleBorder: string;
  textOnUserBubble: string;
  aiBubble: string;
  aiBubbleBorder: string;
  wallpaperAsset?: string;
}

export interface ThemeMarketPalettePair {
  light: ThemeMarketModePalette;
  dark: ThemeMarketModePalette;
}

export interface ThemeMarketTheme {
  slug: string;
  name: string;
  description?: string;
  version: string;
  author?: string;
  tags: string[];
  modes: Array<"light" | "dark">;
  hasWallpaper: boolean;
  hasVideo?: boolean;
  lightWallpaperUrl?: string;
  darkWallpaperUrl?: string;
  palette?: ThemeMarketPalettePair;
  assetCount: number;
  downloads: number;
  packageBytes?: number;
  sha256?: string;
  /** 静态索引模式下的包下载地址（REST 模式由 /api/v1/themes/{slug}/download 拼出）。 */
  downloadUrl?: string;
  updatedAt?: number;
  createdAt?: number;
}

export interface ThemeMarketVersion {
  version: string;
  changelog?: string;
  sha256?: string;
  packageBytes?: number;
  downloadUrl?: string;
  createdAt?: number;
}

export interface ThemeMarketThemeDetail extends ThemeMarketTheme {
  css: string;
  /** 资产直出根地址（客户端已归一为绝对 http(s) URL，供实时预览改写相对 url()）。 */
  assetBaseUrl?: string;
  assets?: string[];
  readme?: string;
  minAppVersion?: string;
  versions: ThemeMarketVersion[];
}

export interface ThemeMarketPingInfo {
  name?: string;
  version?: string;
  themeCount?: number;
  workCount?: number;
  maxPackageBytes?: number;
  supportsUpload?: boolean;
  requiresToken?: boolean;
  mode: "api" | "static";
  latencyMs: number;
}

export interface ThemeMarketInstallOutcome {
  themeId: string;
  name: string;
  css: string;
  slug: string;
  version: string;
  assetCount: number;
  bytes: number;
  updatedExisting: boolean;
  /** 主进程是否已把它写为当前生效主题（命令带 applyImmediately）。 */
  applied: boolean;
  market: CustomThemeMarketMeta;
}

export interface ThemeMarketPublishMeta {
  slug: string;
  version: string;
  name: string;
  description?: string;
  author?: string;
  tags?: string[];
}

export type ThemeMarketResult =
  | { kind: "source"; requestId: string; ok: true; config?: ThemeMarketSettings }
  | { kind: "source"; requestId: string; ok: false; error: string }
  | { kind: "source-test"; requestId: string; ok: true; info: ThemeMarketPingInfo; message: string }
  | { kind: "source-test"; requestId: string; ok: false; error: string }
  | { kind: "list"; requestId: string; ok: true; query: ThemeMarketQuery; total: number; themes: ThemeMarketTheme[]; storeName?: string }
  | { kind: "list"; requestId: string; ok: false; error: string }
  | { kind: "detail"; requestId: string; ok: true; detail: ThemeMarketThemeDetail }
  | { kind: "detail"; requestId: string; ok: false; error: string }
  | { kind: "install"; requestId: string; ok: true; outcome: ThemeMarketInstallOutcome }
  | { kind: "install"; requestId: string; ok: false; slug: string; error: string }
  | { kind: "publish"; requestId: string; ok: true; slug: string; version: string; storeBaseUrl: string; replaced?: boolean; assetCount: number; archiveBytes: number; themeId?: string; market?: CustomThemeMarketMeta }
  | { kind: "publish"; requestId: string; ok: false; error: string };

export type ThemeMarketCommand =
  | { type: "theme-market.source.save"; requestId: string; baseUrl: string; name?: string }
  | { type: "theme-market.source.clear"; requestId: string }
  | { type: "theme-market.source.test"; requestId: string; baseUrl?: string }
  | { type: "theme-market.list"; requestId: string; baseUrl?: string; query: ThemeMarketQuery }
  | { type: "theme-market.detail"; requestId: string; baseUrl?: string; slug: string; version?: string }
  | {
      type: "theme-market.install";
      requestId: string;
      baseUrl?: string;
      slug: string;
      version?: string;
      /** 是否同时将安装后的主题设为当前激活主题（默认 false，仅落盘到「我的主题」）。 */
      applyImmediately?: boolean;
    }
  | {
      type: "theme-market.publish-local";
      requestId: string;
      baseUrl?: string;
      themeId: string;
      meta: ThemeMarketPublishMeta;
      readme?: string;
      changelog?: string;
      token?: string;
      overwrite?: boolean;
    }
  | {
      type: "theme-market.upload-package";
      requestId: string;
      baseUrl?: string;
      /** 本地 `.cattheme` / `.zip` 文件路径或主题目录路径。 */
      sourcePath: string;
      sourceKind: "file" | "dir";
      meta?: Partial<ThemeMarketPublishMeta>;
      readme?: string;
      changelog?: string;
      token?: string;
      overwrite?: boolean;
    };

const WINDOWS_RESERVED = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
]);

export function normalizeThemeSlug(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 64) return undefined;
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(value)) return undefined;
  if (value.endsWith(".")) return undefined;
  const base = value.split(".", 1)[0] ?? value;
  if (WINDOWS_RESERVED.has(base.toUpperCase())) return undefined;
  return value;
}

export function normalizeThemeVersion(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (!value || value.length > 32) return undefined;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value)) return undefined;
  return value;
}

/** 从主题名或 id 推导合法的 slug 建议值。 */
export function suggestThemeSlug(name: string, fallbackId?: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[._-]+|[._-]+$/gu, "")
    .slice(0, 48);
  const direct = normalizeThemeSlug(ascii);
  if (direct) return direct;
  const fromId = normalizeThemeSlug(
    (fallbackId ?? "")
      .toLowerCase()
      .replace(/^custom-/u, "theme-")
      .replace(/[^a-z0-9._-]+/gu, "-")
      .slice(0, 32)
  );
  if (fromId) return fromId;
  return `theme-${Date.now().toString(36).slice(-6)}`;
}

/** 判断主题商店地址是否为静态 JSON 索引形态。 */
export function isStaticThemeMarketUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return /\.json$/iu.test(parsed.pathname);
  } catch {
    return false;
  }
}

/** 校验并规范化主题商店地址（只允许 http/https，不带查询参数与锚点，去尾斜杠）。 */
export function normalizeThemeMarketBaseUrl(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error("请填写主题商店地址，例如 http://works.corp.local:8788/themes");
  if (!/^https?:\/\//iu.test(value)) throw new Error("主题商店地址必须以 http:// 或 https:// 开头");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`主题商店地址不合法：${value}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("主题商店地址只支持 http 或 https");
  }
  if (!parsed.hostname) throw new Error("主题商店地址缺少主机名");
  if (parsed.search || parsed.hash) throw new Error("主题商店地址不要带查询参数或锚点");
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`;
}

/**
 * 从作品市场地址推导同服务的主题商店地址（静态 .json 返回 undefined）。
 * - `http://host:8788` -> `http://host:8788/themes`
 * - `http://host:8788/works` -> `http://host:8788/themes`
 * - `http://host:8788/market` -> `http://host:8788/market/themes`
 */
export function deriveThemeMarketUrlFromGallery(galleryBaseUrl?: string): string | undefined {
  if (!galleryBaseUrl) return undefined;
  let normalized: string;
  try {
    normalized = normalizeThemeMarketBaseUrl(galleryBaseUrl);
  } catch {
    return undefined;
  }
  if (isStaticThemeMarketUrl(normalized)) return undefined;
  if (/\/themes$/iu.test(normalized)) return normalized;
  return `${normalized}/themes`;
}

/**
 * 将在线主题 CSS 中的安全相对 `url(...)` 改写为服务端 HTTP 资产地址，
 * 供未安装前的整窗实时预览直接加载壁纸、字体与装饰图（外链/data/var 原样保留）。
 */
export function rewriteThemeCssAssetUrlsToHttp(css: string, assetBaseUrl?: string, cacheBust?: string): string {
  const base = assetBaseUrl?.trim().replace(/\/+$/u, "");
  if (!base || !css) return css;
  const suffix = cacheBust ? `?v=${encodeURIComponent(cacheBust)}` : "";
  return css.replace(CSS_URL_PATTERN, (match, _quote: string, rawReference: string) => {
    if (isExternalThemeReference(rawReference)) return match;
    const relativePath = themeAssetRelativePath(rawReference);
    if (!relativePath) return match;
    const encodedPath = relativePath.split("/").map((seg) => encodeURIComponent(seg)).join("/");
    return `url("${base}/${encodedPath}${suffix}")`;
  });
}
