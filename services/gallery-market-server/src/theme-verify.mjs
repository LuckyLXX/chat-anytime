/**
 * 服务端 `.cattheme` 主题包安全校验与预览元数据提取器（与桌面端同级严格）。
 *
 * 支持两种上传形态：
 * 1. 标准 `.cattheme` 包（含 `pidesktop-theme.json` + `files/theme.css` + `files/<assets>` + 可选 `README.md`）：
 *    逐文件校验体积、扩展名白名单与 sha256，拒绝未登记文件、符号链接、路径穿越与 Zip Bomb；
 * 2. 原始主题目录 `.zip`（网页端拖入未预打包的主题目录压缩包，无 `pidesktop-theme.json`）：
 *    按桌面端同款规则定位 CSS 与安全相对资产、校验体积与白名单后，自动封装为标准 `.cattheme` 落盘，
 *    确保客户端下载到的永远是带完整 sha256 清单的标准包。
 */

import { extname } from "node:path";
import JSZip from "jszip";
import {
  DEFAULT_MAX_PACKAGE_BYTES,
  MAX_README_BYTES,
  normalizeSlug,
  normalizeVersion,
  sha256Hex,
  validateRelativePath
} from "./package-verify.mjs";

export const THEME_MANIFEST_FILE = "pidesktop-theme.json";
export const THEME_README_FILE = "README.md";
export const THEME_FILES_PREFIX = "files/";
export const THEME_MAX_CSS_BYTES = 512 * 1024;
export const THEME_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const THEME_MAX_VIDEO_BYTES = 32 * 1024 * 1024;
export const THEME_MAX_SCOPE_BYTES = 64 * 1024 * 1024;
export const THEME_MAX_FILE_COUNT = 200;

const UNIX_SYMLINK_MODE = 0o120000;
const UNIX_TYPE_MASK = 0o170000;

export const THEME_VIDEO_EXTENSIONS = new Set([".webm", ".mp4", ".m4v", ".ogv"]);

export const THEME_ASSET_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".ogv": "video/ogg"
};

const CSS_URL_PATTERN = /url\(\s*(['"]?)([^'")]+)\1\s*\)/giu;
const EXTERNAL_REF_PATTERN = /^(?:data:|https?:|file:|blob:|pidesktop-file:|var\(|#)/iu;

/**
 * 色板取值白名单：只接受 CSS 颜色字面量（#hex / 颜色函数 / 颜色关键字）。
 * 主题 CSS 来自上传者，未经白名单的变量值会把任意字符串（含 HTML 片段）原样带进服务端下发的
 * `palette`，进而被 Web 门户或客户端拼进属性/样式（存储型 XSS 面），因此一律在此收口。
 */
const PALETTE_COLOR_PATTERN = /^(?:#[0-9a-f]{3,8}|[a-z]{3,24}|(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color|color-mix|light-dark)\([\s0-9a-z#%.,/()+-]{0,120}\))$/iu;

function sanitizePaletteColor(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > 140) return undefined;
  return PALETTE_COLOR_PATTERN.test(text) ? text : undefined;
}

const DEFAULT_LIGHT_VARS = {
  "--surface": "#ffffff",
  "--surface-muted": "#f4f4f5",
  "--surface-raised": "#f7f7f8",
  "--surface-conversation": "var(--surface)",
  "--surface-sidebar": "var(--surface-muted)",
  "--border": "#e4e4e7",
  "--text": "#18181b",
  "--text-muted": "#63636e",
  "--accent": "#2563eb",
  "--accent-soft": "#eff6ff",
  "--user-bubble": "#f1f3f5",
  "--user-bubble-border": "#e2e6ea",
  "--text-on-user-bubble": "#18181b",
  "--ai-bubble": "var(--surface)",
  "--border-assistant": "var(--border)",
  "--chat-bg-image": "none"
};

const DEFAULT_DARK_VARS = {
  "--surface": "#111114",
  "--surface-muted": "#09090b",
  "--surface-raised": "#19191e",
  "--surface-conversation": "var(--surface)",
  "--surface-sidebar": "var(--surface-muted)",
  "--border": "#23232a",
  "--text": "#f4f4f6",
  "--text-muted": "#8e8e9a",
  "--accent": "#3b82f6",
  "--accent-soft": "#17253d",
  "--user-bubble": "#1e1f26",
  "--user-bubble-border": "#2e303a",
  "--text-on-user-bubble": "#ffffff",
  "--ai-bubble": "var(--surface)",
  "--border-assistant": "var(--border)",
  "--chat-bg-image": "none"
};

const LEGACY_VAR_ALIASES = [
  [/--bg-primary(?![-\w])/gu, "--surface"],
  [/--bg-secondary(?![-\w])/gu, "--surface-muted"],
  [/--bg-tertiary(?![-\w])/gu, "--surface-raised"],
  [/--bg-card(?![-\w])/gu, "--surface-raised"],
  [/--text-primary(?![-\w])/gu, "--text"],
  [/--text-secondary(?![-\w])/gu, "--text-muted"],
  [/--border-color(?![-\w])/gu, "--border"],
  [/--accent-primary(?![-\w])/gu, "--accent"]
];

function trimmed(value) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function isSymlinkEntry(entry) {
  const unix = entry?.unixPermissions;
  if (typeof unix !== "number") return false;
  return (unix & UNIX_TYPE_MASK) === UNIX_SYMLINK_MODE;
}

function themeAssetCap(path) {
  return THEME_VIDEO_EXTENSIONS.has(extname(path).toLowerCase()) ? THEME_MAX_VIDEO_BYTES : THEME_MAX_FILE_BYTES;
}

export function normalizeThemeAssetPath(raw) {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().replaceAll("\\", "/").replace(/^\.\/+?/u, "").toLowerCase();
  return validateRelativePath(cleaned);
}

export function themeAssetReferencesFromCss(css) {
  const found = new Set();
  css.replace(CSS_URL_PATTERN, (match, _quote, rawRef) => {
    if (!rawRef || EXTERNAL_REF_PATTERN.test(rawRef.trim())) return match;
    const rel = normalizeThemeAssetPath(rawRef);
    if (rel) found.add(rel);
    return match;
  });
  return [...found];
}

function themeNameFromCss(css, fallback) {
  const match = /(?:Theme Name|\u4e3b\u9898)\s*[:\uff1a]\s*([^\r\n*]+)/iu.exec(css);
  return match?.[1]?.trim() || fallback;
}

function describeThemeCss(css) {
  const commentBlocks = [...css.matchAll(/\/\*([\s\S]*?)\*\//gu)].map((match) => match[1] ?? "");
  for (const block of commentBlocks) {
    const lines = block
      .split(/\r?\n/u)
      .map((line) => line.replace(/^\s*\*?\s*/u, "").trim())
      .filter((line) => line && !/^(?:Theme Name|\u4e3b\u9898|theme type)\s*[:\uff1a]/iu.test(line));
    if (lines[0]) {
      return lines[0].length > 120 ? `${lines[0].slice(0, 119)}…` : lines[0];
    }
  }
  return undefined;
}

function suggestSlugFromName(rawName) {
  const ascii = String(rawName ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^[._-]+|[._-]+$/gu, "")
    .slice(0, 48);
  const direct = normalizeSlug(ascii);
  if (direct) return direct;
  const hash = sha256Hex(Buffer.from(String(rawName || "theme"), "utf8")).slice(0, 8);
  return `theme-${hash}`;
}

function normalizeAliases(css) {
  return LEGACY_VAR_ALIASES.reduce((acc, [re, rep]) => acc.replace(re, rep), css);
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//gu, "");
}

function parseDeclarations(block) {
  const vars = {};
  for (const match of block.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+)/gu)) {
    const name = match[1]?.trim();
    const rawValue = match[2]?.replace(/\s*!important\s*$/iu, "").trim();
    if (name && rawValue) vars[name] = rawValue;
  }
  return vars;
}

function classifyRootSelector(selector) {
  const normalized = selector.trim();
  if (!normalized || normalized.startsWith("@")) return "ignore";
  if (!/(?::root|\bhtml\b|\.theme-(?:light|dark))/iu.test(normalized)) return "ignore";
  const parts = normalized.split(",").map((part) => part.trim()).filter(Boolean);
  let sawGeneric = false;
  let sawLight = false;
  let sawDark = false;
  for (const part of parts) {
    if (/\s+(?![+>~])/u.test(part.replace(/\[[^\]]*\]/gu, ""))) continue;
    if (/\[data-ui-/iu.test(part)) continue;
    const isDark = /(?:data-theme-effective|data-theme)[^,\]]*=\s*["']?dark\b|\.theme-dark|html:not\(\.theme-light\)/iu.test(part);
    const isLight = /(?:data-theme-effective|data-theme)[^,\]]*=\s*["']?light\b|\.theme-light/iu.test(part);
    if (isDark && !isLight) sawDark = true;
    else if (isLight && !isDark) sawLight = true;
    else if (/(?::root|\bhtml\b)/iu.test(part)) sawGeneric = true;
  }
  if (sawDark && !sawLight) return "dark";
  if (sawLight && !sawDark) return "light";
  if (sawGeneric) return "generic";
  return "ignore";
}

function resolveVar(name, vars, depth = 0) {
  if (depth > 6) return undefined;
  const raw = vars[name];
  if (!raw) return undefined;
  if (!raw.includes("var(")) return raw.trim();
  return raw.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/gu, (_full, ref, fallback) => {
    const resolved = resolveVar(ref, vars, depth + 1);
    if (resolved) return resolved;
    return fallback ? fallback.trim() : "";
  }).trim();
}

function extractWallpaperRelativePath(rawBgImage) {
  if (!rawBgImage || rawBgImage === "none") return undefined;
  const match = /url\(\s*(['"]?)([^'")]+)\1\s*\)/iu.exec(rawBgImage);
  if (!match?.[2]) return undefined;
  const ref = match[2].trim();
  if (EXTERNAL_REF_PATTERN.test(ref)) return undefined;
  return normalizeThemeAssetPath(ref);
}

/** 从 CSS 解析深浅模式支持、壁纸路径、视频标记与卡片预览色板。 */
export function extractThemeMetadata(css, availableAssets = new Set()) {
  const genericVars = {};
  const lightVars = {};
  const darkVars = {};
  let sawLightBlock = false;
  let sawDarkBlock = false;

  if (css.trim()) {
    const cleaned = stripCssComments(normalizeAliases(css));
    for (const match of cleaned.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      const selector = match[1] ?? "";
      const declarations = match[2] ?? "";
      const bucket = classifyRootSelector(selector);
      if (bucket === "ignore") continue;
      const parsed = parseDeclarations(declarations);
      if (bucket === "generic") Object.assign(genericVars, parsed);
      else if (bucket === "light") { sawLightBlock = true; Object.assign(lightVars, parsed); }
      else if (bucket === "dark") { sawDarkBlock = true; Object.assign(darkVars, parsed); }
    }
  }

  const buildModePalette = (mode) => {
    const base = mode === "dark" ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS;
    const merged = { ...base, ...genericVars, ...(mode === "dark" ? darkVars : lightVars) };
    const pick = (...tokens) => {
      for (const token of tokens) {
        const value = resolveVar(token, merged);
        if (!value || value === "none" || value === "transparent") continue;
        const safe = sanitizePaletteColor(value);
        if (safe) return safe;
      }
      return base[tokens[tokens.length - 1]] ?? "#888888";
    };
    const rawBg = resolveVar("--chat-bg-image", merged);
    const wpRel = extractWallpaperRelativePath(rawBg);
    const wallpaperAsset = wpRel && (availableAssets.size === 0 || availableAssets.has(wpRel)) ? wpRel : undefined;
    return {
      surface: pick("--surface-conversation", "--surface"),
      sidebar: pick("--surface-sidebar", "--surface-muted", "--surface"),
      border: pick("--border"),
      text: pick("--text"),
      textMuted: pick("--text-muted"),
      accent: pick("--accent"),
      accentSoft: pick("--accent-soft"),
      userBubble: pick("--user-bubble", "--surface-raised"),
      userBubbleBorder: pick("--user-bubble-border", "--border"),
      textOnUserBubble: pick("--text-on-user-bubble", "--text"),
      aiBubble: pick("--ai-bubble", "--surface"),
      aiBubbleBorder: pick("--border-assistant", "--border"),
      ...(wallpaperAsset ? { wallpaperAsset } : {})
    };
  };

  const lightPalette = buildModePalette("light");
  const darkPalette = buildModePalette("dark");
  const hasWallpaper = Boolean(
    lightPalette.wallpaperAsset ||
    darkPalette.wallpaperAsset ||
    /--chat-bg-image\s*:\s*(?!none\b)[^;]+/iu.test(stripCssComments(css))
  );
  const hasVideo = [...availableAssets].some((rel) => THEME_VIDEO_EXTENSIONS.has(extname(rel).toLowerCase()))
    || /--pi-video-[a-z0-9_-]+\s*:/iu.test(stripCssComments(css));

  let modes = ["light", "dark"];
  if (sawLightBlock && !sawDarkBlock) modes = ["light"];
  else if (sawDarkBlock && !sawLightBlock) modes = ["dark"];

  return {
    modes,
    hasWallpaper,
    hasVideo,
    lightWallpaper: lightPalette.wallpaperAsset,
    darkWallpaper: darkPalette.wallpaperAsset,
    palette: { light: lightPalette, dark: darkPalette }
  };
}

async function readZipEntryBounded(entry, maxBytes, overflowMessage) {
  return await new Promise((resolve, reject) => {
    const stream = entry.nodeStream("nodebuffer");
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { stream.destroy(); } catch { /* ignore */ }
      reject(err);
    };
    stream.on("data", (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        fail(new Error(overflowMessage));
        return;
      }
      chunks.push(buf);
    });
    stream.on("error", (err) => fail(err instanceof Error ? err : new Error(String(err))));
    stream.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
  });
}

function parseThemeManifest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`主题清单（${THEME_MANIFEST_FILE}）格式损坏`);
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(`不支持的主题包清单版本：${String(raw.schemaVersion ?? "未知")}`);
  }
  const slug = normalizeSlug(raw.slug);
  if (!slug) throw new Error("主题包缺少合法的 slug 标识（仅支持小写字母、数字、点、下划线、连字符）");
  const version = normalizeVersion(raw.version);
  if (!version) throw new Error(`版本号不合法（需 x.y.z）：${String(raw.version ?? "")}`);
  const name = trimmed(raw.name) ?? trimmed(raw.title);
  if (!name) throw new Error("主题包缺少主题名称（name）");

  const cssEntry = normalizeThemeAssetPath(raw.cssEntry ?? "theme.css");
  if (!cssEntry || !cssEntry.endsWith(".css")) {
    throw new Error(`主题 CSS 入口路径非法：${String(raw.cssEntry ?? "")}`);
  }

  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((item) => trimmed(item)).filter(Boolean))].slice(0, 8)
    : [];

  const rawModes = Array.isArray(raw.modes)
    ? [...new Set(raw.modes.filter((m) => m === "light" || m === "dark"))]
    : [];

  const integrity = raw.integrity;
  if (!integrity || typeof integrity !== "object" || !Array.isArray(integrity.files) || integrity.files.length === 0) {
    throw new Error("主题包缺少合法的 integrity.files 清单");
  }
  if (integrity.files.length > THEME_MAX_FILE_COUNT) {
    throw new Error(`主题包文件数超过上限（${integrity.files.length} > ${THEME_MAX_FILE_COUNT}）`);
  }

  const seen = new Set();
  const files = [];
  let totalBytes = 0;
  for (const item of integrity.files) {
    if (!item || typeof item !== "object") throw new Error("integrity.files 包含非法条目");
    const filePath = normalizeThemeAssetPath(item.path);
    if (!filePath) throw new Error(`包含不安全的文件路径：${String(item.path ?? "")}`);
    if (seen.has(filePath)) throw new Error(`文件清单包含重复路径：${filePath}`);
    seen.add(filePath);

    const ext = extname(filePath).toLowerCase();
    const isCss = filePath === cssEntry;
    if (!isCss && !THEME_ASSET_MIME[ext]) {
      throw new Error(`主题包包含不支持的资产类型：${filePath}`);
    }
    const maxAllowed = isCss ? THEME_MAX_CSS_BYTES : themeAssetCap(filePath);
    const size = typeof item.size === "number" && Number.isInteger(item.size) && item.size >= 0 ? item.size : -1;
    if (size < 0 || size > maxAllowed) {
      throw new Error(`文件 ${filePath} 体积非法或超过单文件上限`);
    }
    const sha256 = typeof item.sha256 === "string" && /^[a-f0-9]{64}$/iu.test(item.sha256.trim())
      ? item.sha256.trim().toLowerCase()
      : "";
    if (!sha256) throw new Error(`文件 ${filePath} 缺少合法 sha256`);
    totalBytes += size;
    files.push({ path: filePath, size, sha256 });
  }
  if (!seen.has(cssEntry)) {
    throw new Error(`主题入口文件 ${cssEntry} 不在 integrity.files 清单中`);
  }
  if (totalBytes > THEME_MAX_SCOPE_BYTES) {
    throw new Error(`主题包解压总体积超过 ${Math.round(THEME_MAX_SCOPE_BYTES / (1024 * 1024))} MB 上限`);
  }

  return {
    slug,
    version,
    name: name.slice(0, 80),
    description: trimmed(raw.description)?.slice(0, 500),
    author: trimmed(raw.author)?.slice(0, 80),
    tags,
    modes: rawModes.length > 0 ? rawModes : undefined,
    cssEntry,
    minAppVersion: trimmed(raw.minAppVersion)?.slice(0, 32),
    totalBytes,
    files
  };
}

/**
 * 校验标准 `.cattheme` 或自动封装原始主题 `.zip`，返回规范化包体与元数据。
 */
export async function verifyThemePackageBuffer(
  archiveBuffer,
  options = {}
) {
  const maxPackageBytes = Math.max(1024 * 1024, Number(options.maxPackageBytes) || Math.max(DEFAULT_MAX_PACKAGE_BYTES, THEME_MAX_SCOPE_BYTES));
  const overrides = options.overrides ?? {};

  if (!Buffer.isBuffer(archiveBuffer) || archiveBuffer.length === 0) {
    throw new Error("上传的主题包文件为空");
  }
  if (archiveBuffer.length > maxPackageBytes) {
    throw new Error(`上传的主题包超过服务端体积上限（${(maxPackageBytes / (1024 * 1024)).toFixed(0)} MB）`);
  }

  let zip;
  try {
    zip = await JSZip.loadAsync(archiveBuffer);
  } catch {
    throw new Error("上传的文件不是有效的 .cattheme / .zip 主题压缩包");
  }

  const manifestEntry = zip.file(THEME_MANIFEST_FILE);
  if (manifestEntry && !manifestEntry.dir) {
    return await verifyCanonicalCattheme(zip, archiveBuffer, manifestEntry, maxPackageBytes);
  }
  return await packageRawThemeZip(zip, overrides, maxPackageBytes);
}

async function verifyCanonicalCattheme(zip, archiveBuffer, manifestEntry, maxPackageBytes) {
  const archiveFiles = new Map();
  for (const [rawName, entry] of Object.entries(zip.files)) {
    if (isSymlinkEntry(entry)) {
      throw new Error(`主题包包含符号链接（${rawName}），已拒绝`);
    }
    const normalized = rawName.replaceAll("\\", "/");
    if (normalized.startsWith("/") || normalized.includes(":") || normalized.split("/").some((seg) => seg === "..")) {
      throw new Error(`主题包包含不安全路径（${rawName}），已拒绝`);
    }
    if (entry.dir) continue;
    if (normalized.startsWith(THEME_FILES_PREFIX)) {
      const inner = normalizeThemeAssetPath(normalized.slice(THEME_FILES_PREFIX.length));
      if (!inner) throw new Error(`主题包内文件路径不安全（${rawName}）`);
      if (archiveFiles.has(inner)) throw new Error(`主题包存在大小写冲突的重复文件：${inner}`);
      archiveFiles.set(inner, entry);
    } else if (normalized !== THEME_MANIFEST_FILE && normalized !== THEME_README_FILE) {
      throw new Error(`主题包包含未允许的根级条目（${rawName}），已拒绝`);
    }
  }

  const manifestBuf = await readZipEntryBounded(manifestEntry, 2 * 1024 * 1024, "主题清单文件过大");
  let rawManifest;
  try {
    rawManifest = JSON.parse(manifestBuf.toString("utf8"));
  } catch {
    throw new Error(`${THEME_MANIFEST_FILE} 不是合法 JSON`);
  }
  const manifest = parseThemeManifest(rawManifest);

  if (archiveFiles.size !== manifest.files.length) {
    throw new Error(`主题包文件数与清单不一致（归档 ${archiveFiles.size} 个，清单 ${manifest.files.length} 个）`);
  }

  let unpackedTotal = 0;
  let css = "";
  const assets = new Map();
  for (const spec of manifest.files) {
    const entry = archiveFiles.get(spec.path);
    if (!entry) throw new Error(`缺少清单中声明的文件：${spec.path}`);
    const isCss = spec.path === manifest.cssEntry;
    const cap = isCss ? THEME_MAX_CSS_BYTES : themeAssetCap(spec.path);
    const remaining = Math.max(0, Math.min(maxPackageBytes, THEME_MAX_SCOPE_BYTES) - unpackedTotal);
    const limit = Math.min(cap, remaining);
    const overflowMsg = remaining < cap
      ? "解压后总体积超过上限（疑似压缩炸弹），已拒绝"
      : `文件 ${spec.path} 超过单文件上限`;
    const data = await readZipEntryBounded(entry, limit, overflowMsg);
    unpackedTotal += data.length;
    if (data.length !== spec.size) throw new Error(`文件 ${spec.path} 大小与清单不符`);
    if (sha256Hex(data) !== spec.sha256) throw new Error(`文件 ${spec.path} sha256 校验失败`);
    if (isCss) {
      css = data.toString("utf8");
      if (!css.trim()) throw new Error("主题 CSS 内容为空");
    } else {
      assets.set(spec.path, data);
    }
  }

  let readme;
  const readmeEntry = zip.file(THEME_README_FILE);
  if (readmeEntry && !readmeEntry.dir) {
    const data = await readZipEntryBounded(readmeEntry, MAX_README_BYTES, "README 超过体积上限").catch(() => undefined);
    const text = data?.toString("utf8").trim();
    if (text) readme = text;
  }

  const meta = extractThemeMetadata(css, new Set(assets.keys()));
  return {
    manifest: {
      ...manifest,
      description: manifest.description ?? describeThemeCss(css),
      modes: manifest.modes ?? meta.modes,
      hasWallpaper: meta.hasWallpaper,
      hasVideo: meta.hasVideo,
      lightWallpaper: meta.lightWallpaper,
      darkWallpaper: meta.darkWallpaper,
      palette: meta.palette,
      assetCount: assets.size
    },
    css,
    assets,
    readme,
    canonicalBuffer: archiveBuffer,
    packageSha256: sha256Hex(archiveBuffer),
    packageBytes: archiveBuffer.length
  };
}

/**
 * 兼容原始主题目录 `.zip`（网页端拖入未预打包的主题文件夹压缩包）：
 * 剥离单层包裹目录、提取 CSS + 引用的安全资产 + README，重新打包为标准 `.cattheme`。
 */
async function packageRawThemeZip(zip, overrides, maxPackageBytes) {
  const rawEntries = [];
  for (const [rawName, entry] of Object.entries(zip.files)) {
    if (isSymlinkEntry(entry)) throw new Error(`压缩包包含符号链接（${rawName}），已拒绝`);
    const normalized = rawName.replaceAll("\\", "/").replace(/^\.\/+/u, "");
    if (!normalized || normalized.startsWith("/") || normalized.includes(":") || normalized.split("/").some((seg) => seg === "..")) {
      throw new Error(`压缩包包含不安全路径（${rawName}），已拒绝`);
    }
    if (entry.dir) continue;
    // 跳过 macOS 元数据垃圾
    if (normalized.startsWith("__MACOSX/") || normalized.endsWith("/.DS_Store") || normalized === ".DS_Store") continue;
    rawEntries.push({ path: normalized, entry });
  }
  if (rawEntries.length === 0) throw new Error("压缩包内没有可用文件");

  // 若所有文件共有一个顶层目录，自动剥离该前缀（例如 forest-holiday/theme.css -> theme.css）
  const firstSegments = new Set(rawEntries.map((item) => (item.path.includes("/") ? item.path.split("/", 1)[0] : "")));
  let rootFolderName = "";
  let entries = rawEntries;
  if (firstSegments.size === 1) {
    const onlyPrefix = [...firstSegments][0];
    if (onlyPrefix) {
      rootFolderName = onlyPrefix;
      entries = rawEntries.map((item) => ({ path: item.path.slice(onlyPrefix.length + 1), entry: item.entry }));
    }
  }

  const byLower = new Map();
  const cssCandidates = [];
  let readmeEntry;
  for (const item of entries) {
    const rel = normalizeThemeAssetPath(item.path);
    if (!rel) continue;
    byLower.set(rel, item.entry);
    if (rel.endsWith(".css")) cssCandidates.push(rel);
    if (rel === "readme.md") readmeEntry = item.entry;
  }

  const pickCss = () => {
    const exact = cssCandidates.find((p) => p === "theme.css" || p.endsWith("/theme.css"));
    if (exact) return exact;
    if (rootFolderName) {
      const named = cssCandidates.find((p) => p === `${rootFolderName.toLowerCase()}.css`);
      if (named) return named;
    }
    return cssCandidates[0];
  };
  const cssRel = pickCss();
  if (!cssRel) throw new Error("主题压缩包中未找到 theme.css（或任意 .css 文件）");

  const cssBuf = await readZipEntryBounded(byLower.get(cssRel), THEME_MAX_CSS_BYTES, "主题 CSS 超过 512 KB 上限");
  const css = cssBuf.toString("utf8");
  if (!css.trim()) throw new Error("主题 CSS 内容为空");

  const cssDir = cssRel.includes("/") ? cssRel.slice(0, cssRel.lastIndexOf("/")) : "";
  const assets = new Map();
  let totalUnpacked = cssBuf.length;
  for (const ref of themeAssetReferencesFromCss(css)) {
    const ext = extname(ref).toLowerCase();
    if (!THEME_ASSET_MIME[ext]) continue;
    const candidates = [cssDir ? `${cssDir}/${ref}` : ref, ref];
    let hitEntry;
    for (const c of candidates) {
      if (byLower.has(c)) { hitEntry = byLower.get(c); break; }
    }
    if (!hitEntry) {
      const base = ref.split("/").at(-1);
      const matches = [...byLower.entries()].filter(([k]) => k.endsWith(`/${ref}`) || k.split("/").at(-1) === base);
      if (matches.length === 1) hitEntry = matches[0][1];
    }
    if (!hitEntry) continue;
    const cap = themeAssetCap(ref);
    const remaining = Math.max(0, Math.min(maxPackageBytes, THEME_MAX_SCOPE_BYTES) - totalUnpacked);
    const data = await readZipEntryBounded(hitEntry, Math.min(cap, remaining), `主题资产 ${ref} 超过体积上限`);
    totalUnpacked += data.length;
    assets.set(ref, data);
  }

  if (assets.size + 1 > THEME_MAX_FILE_COUNT) {
    throw new Error(`主题文件数超过上限（${THEME_MAX_FILE_COUNT}）`);
  }

  let readme;
  if (readmeEntry) {
    const buf = await readZipEntryBounded(readmeEntry, MAX_README_BYTES, "README 超过体积上限").catch(() => undefined);
    const text = buf?.toString("utf8").trim();
    if (text) readme = text;
  }

  const fallbackName = rootFolderName || trimmed(overrides.filename)?.replace(/\.(?:cattheme|zip)$/iu, "") || "未命名主题";
  const name = (trimmed(overrides.name) || themeNameFromCss(css, fallbackName)).slice(0, 80);
  const slug = normalizeSlug(overrides.slug) || suggestSlugFromName(rootFolderName || name);
  const version = normalizeVersion(overrides.version) || "1.0.0";
  const author = trimmed(overrides.author)?.slice(0, 80);
  const description = (trimmed(overrides.description) || describeThemeCss(css))?.slice(0, 500);
  const tags = Array.isArray(overrides.tags)
    ? [...new Set(overrides.tags.map((t) => trimmed(t)).filter(Boolean))].slice(0, 8)
    : typeof overrides.tags === "string"
      ? [...new Set(overrides.tags.split(/[,，]/u).map((t) => t.trim()).filter(Boolean))].slice(0, 8)
      : [];

  const meta = extractThemeMetadata(css, new Set(assets.keys()));
  const integrityFiles = [
    { path: "theme.css", size: cssBuf.length, sha256: sha256Hex(cssBuf) },
    ...[...assets.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, buf]) => ({ path, size: buf.length, sha256: sha256Hex(buf) }))
  ];

  const manifestObj = {
    schemaVersion: 1,
    slug,
    version,
    name,
    ...(description ? { description } : {}),
    ...(author ? { author } : {}),
    tags,
    modes: meta.modes,
    cssEntry: "theme.css",
    integrity: {
      algorithm: "sha256",
      files: integrityFiles
    }
  };

  const outZip = new JSZip();
  outZip.file(THEME_MANIFEST_FILE, `${JSON.stringify(manifestObj, null, 2)}\n`);
  if (readme) outZip.file(THEME_README_FILE, readme);
  outZip.file(`${THEME_FILES_PREFIX}theme.css`, cssBuf);
  for (const [rel, buf] of assets.entries()) {
    outZip.file(`${THEME_FILES_PREFIX}${rel}`, buf);
  }
  const canonicalBuffer = await outZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  if (canonicalBuffer.length > maxPackageBytes) {
    throw new Error(`重新打包后的主题体积超过上限（${(maxPackageBytes / (1024 * 1024)).toFixed(0)} MB）`);
  }

  return {
    manifest: {
      slug,
      version,
      name,
      description,
      author,
      tags,
      modes: meta.modes,
      cssEntry: "theme.css",
      hasWallpaper: meta.hasWallpaper,
      hasVideo: meta.hasVideo,
      lightWallpaper: meta.lightWallpaper,
      darkWallpaper: meta.darkWallpaper,
      palette: meta.palette,
      assetCount: assets.size,
      totalBytes: totalUnpacked,
      files: integrityFiles
    },
    css,
    assets,
    readme,
    canonicalBuffer,
    packageSha256: sha256Hex(canonicalBuffer),
    packageBytes: canonicalBuffer.length
  };
}
