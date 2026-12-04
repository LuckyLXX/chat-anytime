/**
 * 自定义作品市场客户端（纯逻辑 + 注入式 fetch，utility 进程运行，支持内网/外网 REST API 与静态 JSON 索引双模式）。
 *
 * REST API 协议（与内网 LanSkills 同风格）：
 *   GET /api/v1/works/ping
 *   GET /api/v1/works?keyword&kind&tag&pureFrontend&sortBy&order&page&pageSize
 *   GET /api/v1/works/{slug}?version=
 *   GET /api/v1/works/{slug}/download?version=   （原始 .catapp 字节流 + 可选 X-Content-SHA256）
 *
 * 静态索引模式（当配置地址以 `.json` 结尾时自动启用，零后端即可运行）：
 *   GET <baseUrl>   → { name?, version?, works: [...] } 或 [...]
 *   作品下载 URL 支持相对 index.json 解析（如 "./packages/pomodoro-1.0.0.catapp"）。
 */

import { createHash } from "node:crypto";
import { normalizeGalleryCapabilities, type GalleryKind } from "../shared/gallery.js";
import {
  isStaticMarketUrl,
  normalizeGalleryMarketBaseUrl,
  type GalleryMarketPingInfo,
  type GalleryMarketQuery,
  type GalleryMarketVersion,
  type GalleryMarketWork,
  type GalleryMarketWorkDetail
} from "../shared/gallery-market.js";
import { normalizeWorkSlug } from "../shared/gallery-package.js";

const REQUEST_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

export interface MarketFetchResponse {
  status: number;
  headers?: { get(name: string): string | null };
  json: () => Promise<unknown>;
  text: () => Promise<string>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

export interface MarketFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: Uint8Array;
}

export type MarketFetch = (url: string, signal: AbortSignal, init?: MarketFetchInit) => Promise<MarketFetchResponse>;

export const defaultMarketFetch: MarketFetch = async (url, signal, init) => {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers: init?.headers ?? { Accept: "application/json, */*" },
    ...(init?.body ? { body: init.body as unknown as BodyInit } : {}),
    signal
  });
  return {
    status: response.status,
    headers: response.headers,
    json: () => response.json() as Promise<unknown>,
    text: () => response.text(),
    arrayBuffer: () => response.arrayBuffer()
  };
};

class MarketHttpError extends Error {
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
    const base = isStaticMarketUrl(baseUrl) ? baseUrl : `${baseUrl.replace(/\/+$/u, "")}/`;
    const resolved = new URL(raw, base);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return undefined;
    return resolved.toString();
  } catch {
    return undefined;
  }
}

export function buildMarketApiUrl(base: string, path: string, query?: Record<string, string | number | boolean | undefined>): string {
  const trimmedBase = base.replace(/\/+$/u, "");
  const trimmedPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${trimmedBase}${trimmedPath}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === "") continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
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
    if (isTimeoutError(error)) throw new Error("作品市场请求超时，请检查地址或网络连接");
    throw new Error(`无法连接到作品市场：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
  if (response.status < 200 || response.status >= 300) {
    const detail = extractErrorMessage(await response.text().catch(() => ""));
    throw new MarketHttpError(response.status, detail ? `作品市场返回错误（HTTP ${response.status}）：${detail}` : `作品市场返回 HTTP ${response.status}`);
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error("作品市场返回的内容不是合法 JSON，请确认市场地址是否正确");
  }
  if (isPlainRecord(parsed) && parsed.ok === false) {
    const errObj = isPlainRecord(parsed.error) ? parsed.error : undefined;
    const msg = asString(errObj?.message) ?? asString(parsed.message) ?? "未知错误";
    throw new Error(`作品市场返回错误：${msg}`);
  }
  return parsed;
}

function normalizeMarketWork(raw: unknown, baseUrl: string): GalleryMarketWork | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const slug = normalizeWorkSlug(raw.slug);
  const title = asString(raw.title) ?? asString(raw.name);
  const version = asString(raw.version) ?? asString(raw.latestVersion);
  const rawKind = asString(raw.kind) ?? "file";
  const kind: GalleryKind = rawKind === "panel" || rawKind === "server" ? rawKind : "file";
  if (!slug || !title || !version) return undefined;
  const capabilities = normalizeGalleryCapabilities(raw.capabilities) ?? [];
  const hasCommand = raw.hasCommand === true || Boolean(asString((isPlainRecord(raw.service) ? raw.service.command : undefined)) ?? asString(raw.command));
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((item) => asString(item)).filter((item): item is string => Boolean(item)).slice(0, 8)
    : [];
  const runtimeHints = Array.isArray(raw.runtimeHints)
    ? raw.runtimeHints.map((item) => asString(item)).filter((item): item is string => Boolean(item)).slice(0, 6)
    : undefined;
  const coverUrl = resolveHttpUrl(baseUrl, asString(raw.coverUrl) ?? asString(raw.cover));
  const downloadUrl = resolveHttpUrl(baseUrl, asString(raw.downloadUrl) ?? asString(raw.packageUrl) ?? asString(raw.url));
  const sha256Raw = asString(raw.sha256);
  const sha256 = sha256Raw && /^[a-f0-9]{64}$/iu.test(sha256Raw) ? sha256Raw.toLowerCase() : undefined;
  const description = asString(raw.description);
  const author = asString(raw.author) ?? asString(raw.publisherName);
  const packageBytes = asNumber(raw.packageBytes) ?? asNumber(raw.size);
  const updatedAt = asTimestamp(raw.updatedAt ?? raw.updated_at);
  const createdAt = asTimestamp(raw.createdAt ?? raw.created_at);

  return {
    slug,
    title,
    ...(description ? { description } : {}),
    kind,
    version,
    ...(author ? { author } : {}),
    tags,
    ...(coverUrl ? { coverUrl } : {}),
    capabilities,
    hasCommand,
    ...(runtimeHints && runtimeHints.length > 0 ? { runtimeHints } : {}),
    downloads: Math.max(0, Math.round(asNumber(raw.downloads) ?? 0)),
    ...(packageBytes !== undefined && packageBytes >= 0 ? { packageBytes } : {}),
    ...(sha256 ? { sha256 } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(createdAt !== undefined ? { createdAt } : {})
  };
}

function normalizeMarketVersions(raw: unknown, baseUrl: string): GalleryMarketVersion[] {
  if (!Array.isArray(raw)) return [];
  const out: GalleryMarketVersion[] = [];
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

interface StaticMarketIndex {
  name?: string;
  version?: string;
  works: GalleryMarketWorkDetail[];
}

async function fetchStaticIndex(baseUrl: string, fetcher: MarketFetch): Promise<StaticMarketIndex> {
  const parsed = await fetchJson(baseUrl, fetcher);
  const rawList = Array.isArray(parsed)
    ? parsed
    : isPlainRecord(parsed) && Array.isArray(parsed.works)
      ? parsed.works
      : isPlainRecord(parsed) && Array.isArray(parsed.items)
        ? parsed.items
        : undefined;
  if (!rawList) {
    throw new Error("静态市场索引格式不合法：需要包含 works 或 items 数组");
  }
  const works: GalleryMarketWorkDetail[] = [];
  for (const item of rawList) {
    const base = normalizeMarketWork(item, baseUrl);
    if (!base) continue;
    const record = item as Record<string, unknown>;
    const readme = asString(record.readme);
    const minAppVersion = asString(record.minAppVersion);
    const versions = normalizeMarketVersions(record.versions, baseUrl);
    works.push({
      ...base,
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
  return { ...(name ? { name } : {}), ...(version ? { version } : {}), works };
}

function filterAndSortStaticWorks(works: readonly GalleryMarketWorkDetail[], query: GalleryMarketQuery): { total: number; items: GalleryMarketWork[] } {
  const kw = query.keyword?.trim().toLowerCase() ?? "";
  const tag = query.tag?.trim().toLowerCase() ?? "";
  let filtered = works.filter((work) => {
    if (query.kind && query.kind !== "all" && work.kind !== query.kind) return false;
    if (query.pureFrontend && (work.kind === "server" || work.hasCommand)) return false;
    if (tag && !work.tags.some((item) => item.toLowerCase() === tag)) return false;
    if (kw) {
      const hay = [work.title, work.slug, work.description ?? "", work.author ?? "", ...work.tags].join(" ").toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  const dir = query.order === "asc" ? 1 : -1;
  filtered = [...filtered].sort((a, b) => {
    if (query.sortBy === "name") return a.title.localeCompare(b.title) * dir;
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

/** 测试作品市场连通性（自动识别 REST 服务与静态 JSON 索引）。 */
export async function marketPing(rawBaseUrl: string, fetcher: MarketFetch = defaultMarketFetch): Promise<GalleryMarketPingInfo> {
  const baseUrl = normalizeGalleryMarketBaseUrl(rawBaseUrl);
  const startedAt = Date.now();
  if (isStaticMarketUrl(baseUrl)) {
    const index = await fetchStaticIndex(baseUrl, fetcher);
    return {
      mode: "static",
      ...(index.name ? { name: index.name } : {}),
      ...(index.version ? { version: index.version } : {}),
      workCount: index.works.length,
      supportsUpload: false,
      latencyMs: Math.max(1, Date.now() - startedAt)
    };
  }
  const parsed = await fetchJson(buildMarketApiUrl(baseUrl, "/api/v1/works/ping"), fetcher);
  const data = isPlainRecord(parsed) && isPlainRecord(parsed.data) ? parsed.data : isPlainRecord(parsed) ? parsed : {};
  return {
    mode: "api",
    ...(asString(data.name) ? { name: asString(data.name) } : {}),
    ...(asString(data.version) ? { version: asString(data.version) } : {}),
    ...(asNumber(data.workCount) !== undefined ? { workCount: Math.max(0, Math.round(asNumber(data.workCount)!)) } : {}),
    ...(asNumber(data.maxPackageBytes) !== undefined ? { maxPackageBytes: Math.max(0, Math.round(asNumber(data.maxPackageBytes)!)) } : {}),
    ...(typeof data.supportsUpload === "boolean" ? { supportsUpload: data.supportsUpload } : {}),
    ...(typeof data.requiresToken === "boolean" ? { requiresToken: data.requiresToken } : {}),
    latencyMs: Math.max(1, Date.now() - startedAt)
  };
}

/** 浏览/搜索作品市场列表。 */
export async function marketList(
  rawBaseUrl: string,
  query: GalleryMarketQuery,
  fetcher: MarketFetch = defaultMarketFetch
): Promise<{ total: number; works: GalleryMarketWork[]; marketName?: string }> {
  const baseUrl = normalizeGalleryMarketBaseUrl(rawBaseUrl);
  if (isStaticMarketUrl(baseUrl)) {
    const index = await fetchStaticIndex(baseUrl, fetcher);
    const { total, items } = filterAndSortStaticWorks(index.works, query);
    return { total, works: items, ...(index.name ? { marketName: index.name } : {}) };
  }
  const url = buildMarketApiUrl(baseUrl, "/api/v1/works", {
    keyword: query.keyword?.trim() || undefined,
    kind: query.kind && query.kind !== "all" ? query.kind : undefined,
    tag: query.tag?.trim() || undefined,
    pureFrontend: query.pureFrontend ? "true" : undefined,
    sortBy: query.sortBy,
    order: query.order,
    page: Math.max(1, Math.floor(query.page)),
    pageSize: Math.max(1, Math.min(100, Math.floor(query.pageSize)))
  });
  const parsed = await fetchJson(url, fetcher);
  const data = isPlainRecord(parsed) && isPlainRecord(parsed.data) ? parsed.data : isPlainRecord(parsed) ? parsed : {};
  const rawItems = Array.isArray(data.items) ? data.items : Array.isArray(data.works) ? data.works : [];
  const works = rawItems.map((item) => normalizeMarketWork(item, baseUrl)).filter((item): item is GalleryMarketWork => Boolean(item));
  const total = Math.max(works.length, Math.round(asNumber(data.total) ?? works.length));
  const marketName = asString(data.name) ?? asString(data.marketName);
  return { total, works, ...(marketName ? { marketName } : {}) };
}

/** 查询单个作品详情。 */
export async function marketDetail(
  rawBaseUrl: string,
  slug: string,
  version?: string,
  fetcher: MarketFetch = defaultMarketFetch
): Promise<GalleryMarketWorkDetail> {
  const baseUrl = normalizeGalleryMarketBaseUrl(rawBaseUrl);
  const safeSlug = normalizeWorkSlug(slug);
  if (!safeSlug) throw new Error(`作品标识不合法：${slug}`);
  if (isStaticMarketUrl(baseUrl)) {
    const index = await fetchStaticIndex(baseUrl, fetcher);
    const hit = index.works.find((item) => item.slug === safeSlug);
    if (!hit) throw new Error(`市场中找不到作品「${safeSlug}」`);
    return hit;
  }
  const url = buildMarketApiUrl(baseUrl, `/api/v1/works/${encodeURIComponent(safeSlug)}`, {
    version: version?.trim() || undefined
  });
  const parsed = await fetchJson(url, fetcher);
  const data = isPlainRecord(parsed) && isPlainRecord(parsed.data) ? parsed.data : isPlainRecord(parsed) ? parsed : {};
  const workRaw = isPlainRecord(data.work) ? data.work : data;
  const base = normalizeMarketWork(workRaw, baseUrl);
  if (!base) throw new Error(`无法解析作品「${safeSlug}」的详情数据`);
  const versions = normalizeMarketVersions(data.versions ?? workRaw.versions, baseUrl);
  const readme = asString(data.readme) ?? asString(workRaw.readme);
  const minAppVersion = asString(workRaw.minAppVersion);
  return {
    ...base,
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

/**
 * 下载作品的 `.catapp` 原始字节（若服务端带 X-Content-SHA256 或静态索引声明了 sha256，强校验一致）。
 */
export async function marketDownloadPackage(
  rawBaseUrl: string,
  slug: string,
  version?: string,
  fetcher: MarketFetch = defaultMarketFetch
): Promise<{ bytes: Buffer; version: string; sha256: string; marketBaseUrl: string }> {
  const baseUrl = normalizeGalleryMarketBaseUrl(rawBaseUrl);
  const safeSlug = normalizeWorkSlug(slug);
  if (!safeSlug) throw new Error(`作品标识不合法：${slug}`);

  let downloadUrl: string;
  let expectedSha256: string | undefined;
  let resolvedVersion = version?.trim() ?? "";

  if (isStaticMarketUrl(baseUrl)) {
    const detail = await marketDetail(baseUrl, safeSlug, version, fetcher);
    const verEntry = resolvedVersion
      ? detail.versions.find((item) => item.version === resolvedVersion)
      : detail.versions[0];
    resolvedVersion = verEntry?.version ?? detail.version;
    const targetUrl = verEntry?.downloadUrl ?? detail.downloadUrl;
    if (!targetUrl) throw new Error(`静态索引中的作品「${safeSlug}」缺少下载地址（downloadUrl）`);
    downloadUrl = targetUrl;
    expectedSha256 = verEntry?.sha256 ?? detail.sha256;
  } else {
    downloadUrl = buildMarketApiUrl(baseUrl, `/api/v1/works/${encodeURIComponent(safeSlug)}/download`, {
      version: resolvedVersion || undefined
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  let response: MarketFetchResponse;
  try {
    response = await fetcher(downloadUrl, controller.signal);
  } catch (error) {
    if (isTimeoutError(error)) throw new Error("下载作品包超时，请重试");
    throw new Error(`下载作品包失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }

  if (response.status < 200 || response.status >= 300) {
    const detail = extractErrorMessage(await response.text().catch(() => ""));
    throw new MarketHttpError(response.status, detail ? `下载作品包失败（HTTP ${response.status}）：${detail}` : `下载作品包失败（HTTP ${response.status}）`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const bytes = Buffer.from(arrayBuffer);
  if (bytes.length === 0) throw new Error("下载的作品包为空文件");
  if (bytes.length > MAX_DOWNLOAD_BYTES) {
    throw new Error(`下载的作品包超过 ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))}MB 上限`);
  }

  const actualSha256 = createHash("sha256").update(bytes).digest("hex");
  const headerSha256 = response.headers?.get("x-content-sha256")?.trim().toLowerCase();
  const expected = expectedSha256 ?? (headerSha256 && /^[a-f0-9]{64}$/iu.test(headerSha256) ? headerSha256 : undefined);
  if (expected && actualSha256 !== expected) {
    throw new Error("下载的作品包完整性校验（sha256）失败，请重试");
  }

  return {
    bytes,
    version: resolvedVersion || "latest",
    sha256: actualSha256,
    marketBaseUrl: baseUrl
  };
}

/**
 * 将本地打包生成的 `.catapp` 原始字节上传到动态作品市场（`POST /api/v1/works`）。
 * 静态 `.json` 索引源只读，调用时给出清晰中文指引。
 */
export async function marketUploadPackage(
  rawBaseUrl: string,
  archiveBytes: Buffer,
  options: { changelog?: string; token?: string; overwrite?: boolean } = {},
  fetcher: MarketFetch = defaultMarketFetch
): Promise<{ slug: string; version: string; replaced: boolean; marketBaseUrl: string }> {
  const baseUrl = normalizeGalleryMarketBaseUrl(rawBaseUrl);
  if (isStaticMarketUrl(baseUrl)) {
    throw new Error("当前配置的是只读静态索引源（.json），不支持直接上传；请先导出 .catapp 文件，或改接动态作品市场服务地址");
  }
  if (!Buffer.isBuffer(archiveBytes) || archiveBytes.length === 0) {
    throw new Error("待上传的 .catapp 包为空");
  }
  const url = buildMarketApiUrl(baseUrl, "/api/v1/works", {
    changelog: options.changelog?.trim() || undefined,
    overwrite: options.overwrite ? "true" : undefined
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
    if (isTimeoutError(error)) throw new Error("上传作品包超时，请检查网络连接或重试");
    throw new Error(`上传作品包失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }

  if (response.status < 200 || response.status >= 300) {
    const detail = extractErrorMessage(await response.text().catch(() => ""));
    throw new MarketHttpError(
      response.status,
      detail ? `上架失败（HTTP ${response.status}）：${detail}` : `上架失败（HTTP ${response.status}）`
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error("作品市场上传响应不是合法 JSON");
  }
  if (isPlainRecord(parsed) && parsed.ok === false) {
    const errObj = isPlainRecord(parsed.error) ? parsed.error : undefined;
    throw new Error(`上架失败：${asString(errObj?.message) ?? asString(parsed.message) ?? "未知错误"}`);
  }
  const data = isPlainRecord(parsed) && isPlainRecord(parsed.data) ? parsed.data : isPlainRecord(parsed) ? parsed : {};
  const slug = asString(data.slug);
  const version = asString(data.version);
  if (!slug || !version) throw new Error("作品市场上传响应缺少 slug 或 version");
  return {
    slug,
    version,
    replaced: data.replaced === true,
    marketBaseUrl: baseUrl
  };
}
