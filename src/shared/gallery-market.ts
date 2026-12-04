/**
 * 作品市场共享协议层（自定义市场地址：内网 / 外网通用，同时兼容静态 index.json 源）。
 *
 * 与内网 Skill 商店（`src/shared/skill-store.ts`）同构：
 * - 市场地址配置落 `settings.galleryMarket`（主进程独占写盘，转发前注入 baseUrl）；
 * - 市场浏览/详情/下载均在 utility 进程运行；
 * - 下载下来的 `.catapp` 直接复用本地导入的预检与原子落盘引擎，一套安全标准管到底。
 */

import type { GalleryCapability, GalleryKind } from "./gallery.js";
import type { GalleryExportOptions, GalleryImportInspectResult } from "./gallery-package.js";

/** 自定义作品市场连接配置（落 settings.json，不存密钥）。 */
export interface GalleryMarketSettings {
  /**
   * 市场基地址：
   * - REST 服务形态：如 `http://works.corp.local:8080` 或 `https://market.example.com/works`
   * - 静态索引形态：以 `.json` 结尾，如 `https://internal.corp/works/index.json`
   */
  baseUrl: string;
  /** 显示名（缺省「作品市场」）。 */
  name?: string;
}

export type GalleryMarketSort = "updated_at" | "downloads" | "name";

export interface GalleryMarketQuery {
  keyword?: string;
  kind?: GalleryKind | "all";
  tag?: string;
  pureFrontend?: boolean;
  sortBy: GalleryMarketSort;
  order: "asc" | "desc";
  page: number;
  pageSize: number;
}

export interface GalleryMarketWork {
  slug: string;
  title: string;
  description?: string;
  kind: GalleryKind;
  version: string;
  author?: string;
  tags: string[];
  /** 封面完整 URL（客户端归一化后供展示；失败时卡片自然降级为类型图标）。 */
  coverUrl?: string;
  capabilities: GalleryCapability[];
  hasCommand: boolean;
  runtimeHints?: string[];
  downloads: number;
  packageBytes?: number;
  sha256?: string;
  /** 静态索引模式下的包下载地址（REST 模式由 /api/v1/works/{slug}/download 拼出）。 */
  downloadUrl?: string;
  updatedAt?: number;
  createdAt?: number;
}

export interface GalleryMarketVersion {
  version: string;
  changelog?: string;
  sha256?: string;
  packageBytes?: number;
  downloadUrl?: string;
  createdAt?: number;
}

export interface GalleryMarketWorkDetail extends GalleryMarketWork {
  readme?: string;
  minAppVersion?: string;
  versions: GalleryMarketVersion[];
}

export interface GalleryMarketPingInfo {
  name?: string;
  version?: string;
  workCount?: number;
  maxPackageBytes?: number;
  supportsUpload?: boolean;
  requiresToken?: boolean;
  mode: "api" | "static";
  latencyMs: number;
}

export type GalleryMarketResult =
  | { kind: "source"; requestId: string; ok: true; config?: GalleryMarketSettings }
  | { kind: "source"; requestId: string; ok: false; error: string }
  | { kind: "source-test"; requestId: string; ok: true; info: GalleryMarketPingInfo; message: string }
  | { kind: "source-test"; requestId: string; ok: false; error: string }
  | { kind: "list"; requestId: string; ok: true; query: GalleryMarketQuery; total: number; works: GalleryMarketWork[]; marketName?: string }
  | { kind: "list"; requestId: string; ok: false; error: string }
  | { kind: "detail"; requestId: string; ok: true; detail: GalleryMarketWorkDetail }
  | { kind: "detail"; requestId: string; ok: false; error: string }
  /** 下载并完成 .catapp 安全预检后返回，交由前端弹出与本地导入完全一致的安全确认弹窗。 */
  | { kind: "prepare-install"; requestId: string; ok: true; slug: string; version: string; marketBaseUrl: string; inspect: GalleryImportInspectResult }
  | { kind: "prepare-install"; requestId: string; ok: false; slug: string; error: string }
  /** 一键打包并上架到已配置的作品市场结果。 */
  | { kind: "publish"; requestId: string; ok: true; slug: string; version: string; marketBaseUrl: string; replaced?: boolean; fileCount: number; archiveBytes: number }
  | { kind: "publish"; requestId: string; ok: false; error: string };

export type GalleryMarketCommand =
  | { type: "gallery-market.source.save"; requestId: string; baseUrl: string; name?: string }
  | { type: "gallery-market.source.clear"; requestId: string }
  | { type: "gallery-market.source.test"; requestId: string; baseUrl?: string }
  | { type: "gallery-market.list"; requestId: string; baseUrl?: string; query: GalleryMarketQuery }
  | { type: "gallery-market.detail"; requestId: string; baseUrl?: string; slug: string; version?: string }
  | { type: "gallery-market.prepare-install"; requestId: string; baseUrl?: string; slug: string; version?: string }
  | {
      type: "gallery-market.publish";
      requestId: string;
      baseUrl?: string;
      options: GalleryExportOptions;
      changelog?: string;
      token?: string;
      overwrite?: boolean;
    };

/** 判断市场地址是否为静态 JSON 索引形态（零后端 MVP）。 */
export function isStaticMarketUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return /\.json$/iu.test(parsed.pathname);
  } catch {
    return false;
  }
}

/** 校验并规范化市场地址（只允许 http/https，不带查询参数与锚点，去尾斜杠）。 */
export function normalizeGalleryMarketBaseUrl(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error("请填写作品市场地址，例如 http://works.corp.local:8080 或 https://example.com/works/index.json");
  if (!/^https?:\/\//iu.test(value)) throw new Error("作品市场地址必须以 http:// 或 https:// 开头");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`作品市场地址不合法：${value}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("作品市场地址只支持 http 或 https");
  }
  if (!parsed.hostname) throw new Error("作品市场地址缺少主机名");
  if (parsed.search || parsed.hash) throw new Error("作品市场地址不要带查询参数或锚点");
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`;
}
