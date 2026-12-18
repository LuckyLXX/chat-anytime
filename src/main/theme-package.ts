/**
 * `.cattheme` 主题包本地打包、安全校验与落盘安装引擎（主进程运行）。
 *
 * 与 `services/gallery-market-server/src/theme-verify.mjs` 保持 100% 同构：
 * - `packageLocalThemeToCattheme`：把「我的主题」中的自定义主题（CSS + `<themesDir>/<id>/` 下引用的资产）打包为标准 `.cattheme`；
 * - `packageDirectoryToCattheme`：把本地主题目录（含 `theme.css` + 资产 + 可选 `README.md`）打包为标准 `.cattheme`；
 * - `installCatthemeBufferToDisk`：强校验下载的 `.cattheme`（拒绝符号链接/路径穿越/Zip Bomb/非法扩展名/sha256 不一致），
 *   原子写入 `<themesDir>/<themeId>/` 并返回可直接落入 `customThemes` 的 CSS 与元数据。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, type Dirent } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import JSZip from "jszip";
import type { CustomThemeDefinition } from "../shared/protocol.js";
import { themeAssetReferences, themeAssetRelativePath } from "../shared/theme-assets.js";
import {
  normalizeThemeSlug,
  normalizeThemeVersion,
  suggestThemeSlug,
  type ThemeMarketPublishMeta
} from "../shared/theme-market.js";
import {
  THEME_ASSET_EXTENSIONS,
  THEME_ASSET_MAX_CSS_BYTES,
  THEME_ASSET_MAX_SCOPE_BYTES,
  clearThemeScope,
  themeAssetMaxBytes,
  themeScopeDir
} from "./theme-assets.js";

export const THEME_MANIFEST_FILE = "pidesktop-theme.json";
export const THEME_README_FILE = "README.md";
export const THEME_FILES_PREFIX = "files/";
export const THEME_MAX_FILE_COUNT = 200;

const UNIX_SYMLINK_MODE = 0o120000;
const UNIX_TYPE_MASK = 0o170000;

export interface ThemePackageManifest {
  schemaVersion: 1;
  slug: string;
  version: string;
  name: string;
  description?: string;
  author?: string;
  tags: string[];
  modes: Array<"light" | "dark">;
  cssEntry: string;
  minAppVersion?: string;
  integrity: {
    algorithm: "sha256";
    files: Array<{ path: string; size: number; sha256: string }>;
  };
}

function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function trimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function isSymlinkEntry(entry: JSZip.JSZipObject): boolean {
  const unix = entry.unixPermissions;
  if (typeof unix !== "number") return false;
  return (unix & UNIX_TYPE_MASK) === UNIX_SYMLINK_MODE;
}

function detectCssModes(css: string): Array<"light" | "dark"> {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  let hasLight = false;
  let hasDark = false;
  for (const match of cleaned.matchAll(/([^{}]+)\{/gu)) {
    const sel = (match[1] ?? "").trim();
    if (!sel || sel.startsWith("@")) continue;
    if (/(?:data-theme-effective|data-theme)[^,\]]*=\s*["']?light\b|\.theme-light/iu.test(sel)) hasLight = true;
    if (/(?:data-theme-effective|data-theme)[^,\]]*=\s*["']?dark\b|\.theme-dark/iu.test(sel)) hasDark = true;
  }
  if (hasLight && !hasDark) return ["light"];
  if (hasDark && !hasLight) return ["dark"];
  return ["light", "dark"];
}

function themeNameFromCss(css: string, fallback: string): string {
  const match = /(?:Theme Name|\u4e3b\u9898)\s*[:\uff1a]\s*([^\r\n*]+)/iu.exec(css);
  return match?.[1]?.trim() || fallback;
}

function normalizeTags(raw?: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((item) => trimmed(item)).filter((item): item is string => Boolean(item)))].slice(0, 8);
}

async function buildCatthemeBuffer(params: {
  css: string;
  assets: Map<string, Buffer>;
  meta: ThemeMarketPublishMeta;
  readme?: string;
}): Promise<{ buffer: Buffer; manifest: ThemePackageManifest; assetCount: number; totalBytes: number }> {
  const slug = normalizeThemeSlug(params.meta.slug);
  if (!slug) throw new Error(`主题标识不合法：${params.meta.slug}`);
  const version = normalizeThemeVersion(params.meta.version);
  if (!version) throw new Error(`版本号不合法（需 x.y.z）：${params.meta.version}`);
  const name = trimmed(params.meta.name)?.slice(0, 80);
  if (!name) throw new Error("请填写主题名称");

  const cssBuf = Buffer.from(params.css, "utf8");
  if (cssBuf.length === 0 || !params.css.trim()) throw new Error("主题 CSS 内容为空");
  if (cssBuf.length > THEME_ASSET_MAX_CSS_BYTES) {
    throw new Error(`主题 CSS 超过 ${Math.round(THEME_ASSET_MAX_CSS_BYTES / 1024)} KB 上限`);
  }

  let totalBytes = cssBuf.length;
  const integrityFiles: Array<{ path: string; size: number; sha256: string }> = [
    { path: "theme.css", size: cssBuf.length, sha256: sha256Hex(cssBuf) }
  ];

  const sortedAssets = [...params.assets.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (sortedAssets.length + 1 > THEME_MAX_FILE_COUNT) {
    throw new Error(`主题资产数超过上限（${THEME_MAX_FILE_COUNT}）`);
  }
  for (const [relPath, buf] of sortedAssets) {
    const safeRel = themeAssetRelativePath(relPath);
    if (!safeRel) throw new Error(`资产路径不安全：${relPath}`);
    const ext = extname(safeRel).toLowerCase();
    if (!THEME_ASSET_EXTENSIONS.has(ext)) throw new Error(`不支持的资产类型：${safeRel}`);
    const cap = themeAssetMaxBytes(safeRel);
    if (buf.length > cap) {
      throw new Error(`资产 ${safeRel} 超过单文件 ${Math.round(cap / 1024 / 1024)} MB 上限`);
    }
    totalBytes += buf.length;
    if (totalBytes > THEME_ASSET_MAX_SCOPE_BYTES) {
      throw new Error(`主题总体积超过 ${Math.round(THEME_ASSET_MAX_SCOPE_BYTES / 1024 / 1024)} MB 上限`);
    }
    integrityFiles.push({ path: safeRel, size: buf.length, sha256: sha256Hex(buf) });
  }

  const description = trimmed(params.meta.description)?.slice(0, 500);
  const author = trimmed(params.meta.author)?.slice(0, 80);
  const tags = normalizeTags(params.meta.tags);
  const manifest: ThemePackageManifest = {
    schemaVersion: 1,
    slug,
    version,
    name,
    ...(description ? { description } : {}),
    ...(author ? { author } : {}),
    tags,
    modes: detectCssModes(params.css),
    cssEntry: "theme.css",
    integrity: {
      algorithm: "sha256",
      files: integrityFiles
    }
  };

  const zip = new JSZip();
  zip.file(THEME_MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);
  const cleanReadme = trimmed(params.readme);
  if (cleanReadme) zip.file(THEME_README_FILE, cleanReadme);
  zip.file(`${THEME_FILES_PREFIX}theme.css`, cssBuf);
  for (const [relPath, buf] of sortedAssets) {
    zip.file(`${THEME_FILES_PREFIX}${relPath}`, buf);
  }

  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 }
  });
  return { buffer, manifest, assetCount: sortedAssets.length, totalBytes };
}

/**
 * 将已保存在本地「我的主题」中的自定义主题打包为 `.cattheme`（读取 `<themesDir>/<theme.id>/` 中的资产）。
 */
export async function packageLocalThemeToCattheme(params: {
  theme: CustomThemeDefinition;
  themesDir: string;
  meta: ThemeMarketPublishMeta;
  readme?: string;
}): Promise<{ buffer: Buffer; manifest: ThemePackageManifest; assetCount: number; totalBytes: number }> {
  const { theme, themesDir, meta, readme } = params;
  const scopeDir = themeScopeDir(themesDir, theme.id);
  const assets = new Map<string, Buffer>();
  if (scopeDir && existsSync(scopeDir)) {
    for (const ref of themeAssetReferences(theme.css)) {
      const candidate = join(scopeDir, ...ref.split("/"));
      if (!existsSync(candidate)) continue;
      const info = statSync(candidate);
      if (!info.isFile()) continue;
      if (!THEME_ASSET_EXTENSIONS.has(extname(ref).toLowerCase())) continue;
      assets.set(ref, readFileSync(candidate));
    }
  }
  return await buildCatthemeBuffer({ css: theme.css, assets, meta, readme });
}

function listFilesRecursive(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || found.length >= 5000) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= 5000) return;
      if (entry.isDirectory()) walk(join(dir, entry.name), depth + 1);
      else if (entry.isFile()) found.push(relative(root, join(dir, entry.name)).replaceAll("\\", "/"));
    }
  };
  walk(root, 0);
  return found;
}

/**
 * 将本地主题目录（含 `theme.css` + 引用的资产 + 可选 `README.md`）打包为 `.cattheme`。
 */
export async function packageDirectoryToCattheme(params: {
  dirPath: string;
  meta?: Partial<ThemeMarketPublishMeta>;
  readme?: string;
}): Promise<{ buffer: Buffer; manifest: ThemePackageManifest; assetCount: number; totalBytes: number }> {
  const root = resolve(params.dirPath);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error("选择的路径不是有效的主题目录");
  }
  const files = listFilesRecursive(root);
  const cssFiles = files.filter((file) => file.toLowerCase().endsWith(".css"));
  const rootName = basename(root);
  const byBase = (target: string) => cssFiles.find((file) => basename(file).toLowerCase() === target);
  const cssRel = byBase("theme.css") ?? byBase(`${rootName.toLowerCase()}.css`) ?? cssFiles[0];
  if (!cssRel) throw new Error("主题目录中没有找到 CSS 文件");

  const cssPath = join(root, ...cssRel.split("/"));
  const cssInfo = statSync(cssPath);
  if (cssInfo.size > THEME_ASSET_MAX_CSS_BYTES) {
    throw new Error(`主题 CSS 超过 ${Math.round(THEME_ASSET_MAX_CSS_BYTES / 1024)} KB 上限`);
  }
  const css = readFileSync(cssPath, "utf8");
  const cssDir = cssRel.includes("/") ? cssRel.slice(0, cssRel.lastIndexOf("/")) : "";
  const byLower = new Map(files.map((file) => [file.toLowerCase(), file]));

  const assets = new Map<string, Buffer>();
  for (const ref of themeAssetReferences(css)) {
    if (!THEME_ASSET_EXTENSIONS.has(extname(ref).toLowerCase())) continue;
    const candidates = [cssDir ? `${cssDir}/${ref}` : ref, ref];
    let hit: string | undefined;
    for (const c of candidates) {
      hit = byLower.get(c.toLowerCase());
      if (hit) break;
    }
    if (!hit) {
      const base = ref.split("/").at(-1)!;
      const matches = [...byLower.values()].filter((f) => f.toLowerCase().endsWith(`/${ref}`) || basename(f).toLowerCase() === base);
      if (matches.length === 1) hit = matches[0];
    }
    if (!hit) continue;
    const full = join(root, ...hit.split("/"));
    if (statSync(full).isFile()) {
      assets.set(ref, readFileSync(full));
    }
  }

  let readme = trimmed(params.readme);
  if (!readme) {
    const readmeRel = byLower.get("readme.md");
    if (readmeRel) {
      const buf = readFileSync(join(root, ...readmeRel.split("/")));
      if (buf.length <= 256 * 1024) readme = buf.toString("utf8").trim() || undefined;
    }
  }

  const resolvedName = trimmed(params.meta?.name) ?? themeNameFromCss(css, rootName);
  const resolvedSlug = normalizeThemeSlug(params.meta?.slug) ?? suggestThemeSlug(rootName || resolvedName);
  const resolvedVersion = normalizeThemeVersion(params.meta?.version) ?? "1.0.0";

  return await buildCatthemeBuffer({
    css,
    assets,
    meta: {
      slug: resolvedSlug,
      version: resolvedVersion,
      name: resolvedName,
      ...(params.meta?.description ? { description: params.meta.description } : {}),
      ...(params.meta?.author ? { author: params.meta.author } : {}),
      ...(params.meta?.tags ? { tags: params.meta.tags } : {})
    },
    readme
  });
}

async function readZipEntryBounded(entry: JSZip.JSZipObject, maxBytes: number, overflowMessage: string): Promise<Buffer> {
  return await new Promise((resolvePromise, reject) => {
    const stream = entry.nodeStream("nodebuffer");
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try { (stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.(); } catch { /* ignore */ }
      reject(err);
    };
    stream.on("data", (chunk: Buffer | Uint8Array) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        fail(new Error(overflowMessage));
        return;
      }
      chunks.push(buf);
    });
    stream.on("error", (err: unknown) => fail(err instanceof Error ? err : new Error(String(err))));
    stream.on("end", () => {
      if (settled) return;
      settled = true;
      resolvePromise(Buffer.concat(chunks, total));
    });
  });
}

/**
 * 强校验下载的 `.cattheme` 包体并返回已验签的清单、CSS 与资产映射。
 */
export async function verifyCatthemeBuffer(archiveBytes: Buffer): Promise<{
  manifest: ThemePackageManifest;
  css: string;
  assets: Map<string, Buffer>;
  readme?: string;
  totalAssetBytes: number;
}> {
  if (!Buffer.isBuffer(archiveBytes) || archiveBytes.length === 0) {
    throw new Error("主题包为空");
  }
  if (archiveBytes.length > THEME_ASSET_MAX_SCOPE_BYTES + 2 * 1024 * 1024) {
    throw new Error("主题包体积超出上限");
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(archiveBytes);
  } catch {
    throw new Error("下载的主题包不是有效的 .cattheme（ZIP）归档");
  }

  const archiveFiles = new Map<string, JSZip.JSZipObject>();
  for (const [rawName, entry] of Object.entries(zip.files)) {
    if (isSymlinkEntry(entry)) throw new Error(`主题包包含符号链接（${rawName}），已拒绝`);
    const normalized = rawName.replaceAll("\\", "/");
    if (normalized.startsWith("/") || normalized.includes(":") || normalized.split("/").some((seg) => seg === "..")) {
      throw new Error(`主题包包含不安全路径（${rawName}），已拒绝`);
    }
    if (entry.dir) continue;
    if (normalized.startsWith(THEME_FILES_PREFIX)) {
      const rel = themeAssetRelativePath(normalized.slice(THEME_FILES_PREFIX.length));
      if (!rel) throw new Error(`主题包内文件路径不安全（${rawName}）`);
      if (archiveFiles.has(rel)) throw new Error(`主题包存在重复文件：${rel}`);
      archiveFiles.set(rel, entry);
    } else if (normalized !== THEME_MANIFEST_FILE && normalized !== THEME_README_FILE) {
      throw new Error(`主题包包含未允许的根级条目（${rawName}），已拒绝`);
    }
  }

  const manifestEntry = zip.file(THEME_MANIFEST_FILE);
  if (!manifestEntry || manifestEntry.dir) throw new Error(`主题包缺少 ${THEME_MANIFEST_FILE}`);
  const manifestBuf = await readZipEntryBounded(manifestEntry, 2 * 1024 * 1024, "主题清单文件过大");
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(manifestBuf.toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new Error(`${THEME_MANIFEST_FILE} 不是合法 JSON`);
  }
  if (!raw || typeof raw !== "object" || raw.schemaVersion !== 1) {
    throw new Error("不支持的主题包清单版本");
  }
  const slug = normalizeThemeSlug(raw.slug);
  const version = normalizeThemeVersion(raw.version);
  const name = trimmed(raw.name) ?? trimmed(raw.title);
  const cssEntry = themeAssetRelativePath(typeof raw.cssEntry === "string" ? raw.cssEntry : "theme.css");
  if (!slug || !version || !name || !cssEntry || !cssEntry.endsWith(".css")) {
    throw new Error("主题清单缺少必要字段（slug/version/name/cssEntry）");
  }
  const integrity = raw.integrity as { files?: unknown } | undefined;
  if (!integrity || !Array.isArray(integrity.files) || integrity.files.length === 0) {
    throw new Error("主题清单缺少 integrity.files");
  }
  if (integrity.files.length > THEME_MAX_FILE_COUNT) {
    throw new Error(`主题包文件数超过上限（${THEME_MAX_FILE_COUNT}）`);
  }

  const specs: Array<{ path: string; size: number; sha256: string }> = [];
  const seen = new Set<string>();
  for (const item of integrity.files) {
    if (!item || typeof item !== "object") throw new Error("integrity.files 条目损坏");
    const rec = item as Record<string, unknown>;
    const rel = themeAssetRelativePath(typeof rec.path === "string" ? rec.path : "");
    if (!rel || seen.has(rel)) throw new Error(`主题清单路径非法或重复：${String(rec.path ?? "")}`);
    seen.add(rel);
    const isCss = rel === cssEntry;
    if (!isCss && !THEME_ASSET_EXTENSIONS.has(extname(rel).toLowerCase())) {
      throw new Error(`主题包包含不支持的资产类型：${rel}`);
    }
    const cap = isCss ? THEME_ASSET_MAX_CSS_BYTES : themeAssetMaxBytes(rel);
    const size = typeof rec.size === "number" && Number.isInteger(rec.size) && rec.size >= 0 ? rec.size : -1;
    if (size < 0 || size > cap) throw new Error(`文件 ${rel} 体积超限`);
    const sha256 = typeof rec.sha256 === "string" && /^[a-f0-9]{64}$/iu.test(rec.sha256.trim())
      ? rec.sha256.trim().toLowerCase()
      : "";
    if (!sha256) throw new Error(`文件 ${rel} 缺少合法 sha256`);
    specs.push({ path: rel, size, sha256 });
  }
  if (!seen.has(cssEntry)) throw new Error(`入口文件 ${cssEntry} 不在清单中`);
  if (archiveFiles.size !== specs.length) {
    throw new Error(`主题包文件数与清单不一致（归档 ${archiveFiles.size}，清单 ${specs.length}）`);
  }

  let css = "";
  const assets = new Map<string, Buffer>();
  let totalUnpacked = 0;
  let totalAssetBytes = 0;
  for (const spec of specs) {
    const entry = archiveFiles.get(spec.path);
    if (!entry) throw new Error(`缺少清单中声明的文件：${spec.path}`);
    const isCss = spec.path === cssEntry;
    const cap = isCss ? THEME_ASSET_MAX_CSS_BYTES : themeAssetMaxBytes(spec.path);
    const remaining = Math.max(0, THEME_ASSET_MAX_SCOPE_BYTES - totalUnpacked);
    const data = await readZipEntryBounded(entry, Math.min(cap, remaining), `主题文件 ${spec.path} 超过体积上限`);
    totalUnpacked += data.length;
    if (data.length !== spec.size) throw new Error(`文件 ${spec.path} 大小与清单不符`);
    if (sha256Hex(data) !== spec.sha256) throw new Error(`文件 ${spec.path} sha256 校验失败`);
    if (isCss) {
      css = data.toString("utf8");
      if (!css.trim()) throw new Error("主题 CSS 内容为空");
    } else {
      assets.set(spec.path, data);
      totalAssetBytes += data.length;
    }
  }

  let readme: string | undefined;
  const readmeEntry = zip.file(THEME_README_FILE);
  if (readmeEntry && !readmeEntry.dir) {
    const buf = await readZipEntryBounded(readmeEntry, 256 * 1024, "README 过大").catch(() => undefined);
    readme = buf?.toString("utf8").trim() || undefined;
  }

  const rawModes = Array.isArray(raw.modes)
    ? [...new Set(raw.modes.filter((m): m is "light" | "dark" => m === "light" || m === "dark"))]
    : [];
  const manifest: ThemePackageManifest = {
    schemaVersion: 1,
    slug,
    version,
    name: name.slice(0, 80),
    ...(trimmed(raw.description) ? { description: trimmed(raw.description)!.slice(0, 500) } : {}),
    ...(trimmed(raw.author) ? { author: trimmed(raw.author)!.slice(0, 80) } : {}),
    tags: normalizeTags(Array.isArray(raw.tags) ? (raw.tags as string[]) : []),
    modes: rawModes.length > 0 ? rawModes : detectCssModes(css),
    cssEntry,
    ...(trimmed(raw.minAppVersion) ? { minAppVersion: trimmed(raw.minAppVersion)!.slice(0, 32) } : {}),
    integrity: { algorithm: "sha256", files: specs }
  };

  return { manifest, css, assets, readme, totalAssetBytes };
}

/**
 * 校验并原子安装 `.cattheme` 到 `<themesDir>/<themeId>/`（校验全通过才动磁盘；写失败时清干净）。
 */
export async function installCatthemeBufferToDisk(params: {
  archiveBytes: Buffer;
  themesDir: string;
  themeId: string;
}): Promise<{ manifest: ThemePackageManifest; css: string; assetCount: number; bytes: number }> {
  const verified = await verifyCatthemeBuffer(params.archiveBytes);
  const targetDir = themeScopeDir(params.themesDir, params.themeId);
  if (!targetDir) throw new Error(`主题作用域 id 非法：${params.themeId}`);

  clearThemeScope(params.themesDir, params.themeId);
  try {
    for (const [relPath, buf] of verified.assets.entries()) {
      const target = join(targetDir, ...relPath.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, buf);
      const info = statSync(target);
      if (!info.isFile() || info.size !== buf.length) {
        throw new Error(`主题资产 ${relPath} 落盘校验失败`);
      }
    }
  } catch (error) {
    try { rmSync(targetDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }

  return {
    manifest: verified.manifest,
    css: verified.css,
    assetCount: verified.assets.size,
    bytes: verified.totalAssetBytes
  };
}
