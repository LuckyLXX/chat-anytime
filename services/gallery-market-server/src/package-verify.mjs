/**
 * 服务端 `.catapp` 作品包完整安全校验器（与 ChatAnyTime 客户端同级严格）。
 *
 * 校验防线：
 * 1. 归档总大小上限（默认 50MB，可通过环境变量 MAX_PACKAGE_BYTES 调整）；
 * 2. 拒绝任意符号链接（symlink）、路径穿越（..）、绝对路径、盘符、Windows 保留名；
 * 3. 根级文件白名单：只允许 pidesktop-work.json / README.md / cover.<ext> / files/...；
 * 4. 校验 pidesktop-work.json 结构与必填字段（slug/version/title/kind/entry/panel/service/integrity）；
 * 5. 逐文件解压实时累计真实大小（防 Zip Bomb），校验文件数、单文件体积与 sha256 100% 匹配，禁止夹带未登记文件；
 * 6. 提取封面图与 README 供市场列表和详情页直接展示。
 */

import { createHash } from "node:crypto";
import { extname } from "node:path";
import JSZip from "jszip";

export const MANIFEST_FILE = "pidesktop-work.json";
export const README_FILE = "README.md";
export const FILES_PREFIX = "files/";
export const DEFAULT_MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
export const MAX_SINGLE_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_FILE_COUNT = 500;
export const MAX_COVER_BYTES = 4 * 1024 * 1024;
export const MAX_README_BYTES = 256 * 1024;

const UNIX_SYMLINK_MODE = 0o120000;
const UNIX_TYPE_MASK = 0o170000;

export const COVER_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml"
};

const ALLOWED_KINDS = new Set(["file", "panel", "server"]);
const ALLOWED_CAPS = new Set(["ai.complete", "session.send", "memory.read", "memory.write"]);
const WINDOWS_RESERVED = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
]);

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function trimmed(value) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function isWindowsReserved(segment) {
  const base = segment.split(".", 1)[0] ?? segment;
  return WINDOWS_RESERVED.has(base.toUpperCase());
}

export function normalizeSlug(raw) {
  const value = trimmed(raw)?.toLowerCase();
  if (!value || value.length > 64) return undefined;
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(value)) return undefined;
  if (value.endsWith(".")) return undefined;
  if (isWindowsReserved(value)) return undefined;
  return value;
}

export function normalizeVersion(raw) {
  const value = trimmed(raw);
  if (!value || value.length > 32) return undefined;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value)) return undefined;
  return value;
}

export function validateRelativePath(raw) {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().replaceAll("\\", "/");
  if (!normalized || normalized.length > 360) return undefined;
  if (normalized.includes(":") || normalized.startsWith("/")) return undefined;
  if (/[\u0000-\u001f\u007f]/u.test(normalized)) return undefined;
  if (/["*<>|?]/u.test(normalized)) return undefined;
  if (/[. ]$/u.test(normalized)) return undefined;
  const segments = normalized.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) return undefined;
  if (segments.some(isWindowsReserved)) return undefined;
  return normalized;
}

export function compareSemver(a, b) {
  const parse = (v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/u.exec(String(v ?? "").trim());
    if (!m) return undefined;
    return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return String(a).localeCompare(String(b));
  for (let i = 0; i < 3; i += 1) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

function isSymlinkEntry(entry) {
  const unix = entry?.unixPermissions;
  if (typeof unix !== "number") return false;
  return (unix & UNIX_TYPE_MASK) === UNIX_SYMLINK_MODE;
}

/** 检测启动命令里明显属于发布者本机的个人/盘符路径（屏蔽 http(s)/ws(s) URL 后检测）。 */
function findPersonalLocalPathInCommand(command) {
  const text = trimmed(command);
  if (!text) return undefined;
  const masked = text.replace(/\b(?:https?|wss?):\/\/[^\s"'`;&|<>()]+/giu, (m) => " ".repeat(m.length));
  const patterns = [
    /\bfile:\/\/\/[^\s"'`;&|<>()]+/iu,
    /(["'])((?:[a-zA-Z]:[\\/]|\\\\[a-zA-Z0-9._-]+\\|\/(?:Users|home)\/)[^"']*)\1/u,
    /(?<![a-zA-Z0-9_])([a-zA-Z]:[\\/][^\s"'`;&|<>()]*)/u,
    /(?:^|[\s=;,(&|])(\\\\[a-zA-Z0-9._-]+\\[^\s"'`;&|<>()]+)/u,
    /(?:^|[\s=;,(&|])(\/(?:Users|home)\/[^\s"'`;&|<>()]*)/u
  ];
  for (const re of patterns) {
    const m = re.exec(masked);
    const hit = m?.[2] ?? m?.[1] ?? m?.[0];
    if (hit && hit.trim()) return hit.trim();
  }
  return undefined;
}

function parseManifest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`作品清单（${MANIFEST_FILE}）格式损坏`);
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(`不支持的作品包清单版本：${String(raw.schemaVersion ?? "未知")}`);
  }
  const slug = normalizeSlug(raw.slug);
  if (!slug) throw new Error("作品包缺少合法的 slug 标识");
  const version = normalizeVersion(raw.version);
  if (!version) throw new Error(`版本号不合法（需 x.y.z）：${String(raw.version ?? "")}`);
  const title = trimmed(raw.title);
  if (!title) throw new Error("作品包缺少标题（title）");
  const kind = trimmed(raw.kind);
  if (!kind || !ALLOWED_KINDS.has(kind)) throw new Error(`不支持的作品类型：${String(raw.kind ?? "")}`);

  let entry;
  if (kind === "server") {
    const rawEntry = trimmed(raw.entry) ?? ".";
    if (rawEntry !== ".") throw new Error("服务型作品 entry 必须为 \".\"");
    entry = ".";
  } else {
    entry = validateRelativePath(raw.entry);
    if (!entry) throw new Error(`入口路径非法：${String(raw.entry ?? "")}`);
    if (kind === "panel" && !/\.html?$/iu.test(entry)) {
      throw new Error(`面板作品入口必须是 .html / .htm 文件：${entry}`);
    }
  }

  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map((item) => trimmed(item)).filter(Boolean))].slice(0, 8)
    : [];
  const capabilities = kind === "panel" && Array.isArray(raw.capabilities)
    ? [...new Set(raw.capabilities.map((item) => trimmed(item)).filter((cap) => cap && ALLOWED_CAPS.has(cap)))]
    : [];

  let command;
  let url;
  let runtimeHints = [];
  if ((kind === "server" || kind === "panel") && raw.service && typeof raw.service === "object" && !Array.isArray(raw.service)) {
    command = trimmed(raw.service.command);
    url = trimmed(raw.service.url);
    if (kind === "panel" && Boolean(command) !== Boolean(url)) {
      throw new Error("面板作品本地服务的 command 与 url 必须成对提供");
    }
    const localPathHit = findPersonalLocalPathInCommand(command);
    if (localPathHit) {
      throw new Error(`启动命令包含发布者本机绝对路径（${localPathHit}），他人下载后无法运行；请改用相对路径或 \${APP_DIR} 占位符后重新打包上传`);
    }
    if (Array.isArray(raw.service.runtimeHints)) {
      runtimeHints = [...new Set(raw.service.runtimeHints.map((item) => trimmed(item)).filter(Boolean))].slice(0, 6);
    }
  }

  let cover;
  if (raw.cover !== undefined) {
    const coverPath = validateRelativePath(raw.cover);
    if (!coverPath || coverPath.includes("/")) throw new Error(`封面路径不合法：${String(raw.cover)}`);
    const ext = extname(coverPath).toLowerCase();
    if (!COVER_MIME[ext]) throw new Error(`封面扩展名不支持：${coverPath}`);
    cover = coverPath;
  }

  const integrity = raw.integrity;
  if (!integrity || typeof integrity !== "object" || !Array.isArray(integrity.files) || integrity.files.length === 0) {
    throw new Error("作品包缺少合法的 integrity.files 清单");
  }
  if (integrity.files.length > MAX_FILE_COUNT) {
    throw new Error(`作品包文件数超过上限（${integrity.files.length} > ${MAX_FILE_COUNT}）`);
  }

  const seen = new Set();
  const files = [];
  let totalBytes = 0;
  for (const item of integrity.files) {
    if (!item || typeof item !== "object") throw new Error("integrity.files 包含非法条目");
    const filePath = validateRelativePath(item.path);
    if (!filePath) throw new Error(`包含不安全的文件路径：${String(item.path ?? "")}`);
    const lower = filePath.toLowerCase();
    if (seen.has(lower)) throw new Error(`文件清单包含重复路径：${filePath}`);
    seen.add(lower);
    const size = typeof item.size === "number" && Number.isInteger(item.size) && item.size >= 0 ? item.size : -1;
    if (size < 0 || size > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`文件 ${filePath} 体积非法或超过单文件上限`);
    }
    const sha256 = typeof item.sha256 === "string" && /^[a-f0-9]{64}$/iu.test(item.sha256.trim())
      ? item.sha256.trim().toLowerCase()
      : "";
    if (!sha256) throw new Error(`文件 ${filePath} 缺少合法 sha256`);
    totalBytes += size;
    files.push({ path: filePath, size, sha256 });
  }
  if (kind !== "server" && !seen.has(entry.toLowerCase())) {
    throw new Error(`入口文件 ${entry} 不在 integrity.files 清单中`);
  }

  return {
    slug,
    version,
    title: title.slice(0, 120),
    description: trimmed(raw.description)?.slice(0, 2000),
    author: trimmed(raw.author)?.slice(0, 80),
    tags,
    kind,
    entry,
    cover,
    capabilities,
    hasCommand: Boolean(command),
    runtimeHints,
    minAppVersion: trimmed(raw.minAppVersion)?.slice(0, 32),
    totalBytes,
    files
  };
}

/**
 * 流式解压 ZIP 条目并在超限时立即中止，防止 Zip Bomb 在校验前耗尽服务端内存。
 */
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

/**
 * 校验上传的 `.catapp` Buffer，返回提取出的元数据、封面、README 与包体 sha256。
 */
export async function verifyCatappBuffer(archiveBuffer, maxPackageBytes = DEFAULT_MAX_PACKAGE_BYTES) {
  if (!Buffer.isBuffer(archiveBuffer) || archiveBuffer.length === 0) {
    throw new Error("上传的 .catapp 文件为空");
  }
  if (archiveBuffer.length > maxPackageBytes) {
    throw new Error(`上传的作品包超过服务端体积上限（${(maxPackageBytes / (1024 * 1024)).toFixed(0)} MB）`);
  }

  let zip;
  try {
    zip = await JSZip.loadAsync(archiveBuffer);
  } catch {
    throw new Error("上传的文件不是有效的 .catapp（ZIP）作品包");
  }

  const archiveFiles = new Map();
  for (const [rawName, entry] of Object.entries(zip.files)) {
    if (isSymlinkEntry(entry)) {
      throw new Error(`作品包包含符号链接（${rawName}），已拒绝`);
    }
    const normalized = rawName.replaceAll("\\", "/");
    if (normalized.startsWith("/") || normalized.includes(":") || normalized.split("/").some((seg) => seg === "..")) {
      throw new Error(`作品包包含不安全路径（${rawName}），已拒绝`);
    }
    if (entry.dir) continue;
    if (normalized.startsWith(FILES_PREFIX)) {
      const inner = validateRelativePath(normalized.slice(FILES_PREFIX.length));
      if (!inner) throw new Error(`作品包内文件路径不安全（${rawName}）`);
      const lower = inner.toLowerCase();
      if (archiveFiles.has(lower)) throw new Error(`作品包存在大小写冲突的重复文件：${inner}`);
      archiveFiles.set(lower, entry);
    } else if (
      normalized !== MANIFEST_FILE &&
      normalized !== README_FILE &&
      !/^cover\.(?:png|jpe?g|webp|svg)$/iu.test(normalized)
    ) {
      throw new Error(`作品包包含未允许的根级条目（${rawName}），已拒绝`);
    }
  }

  const manifestEntry = zip.file(MANIFEST_FILE);
  if (!manifestEntry || manifestEntry.dir) {
    throw new Error(`作品包缺少 ${MANIFEST_FILE}`);
  }
  const manifestBuf = await readZipEntryBounded(manifestEntry, 2 * 1024 * 1024, "清单文件过大");
  let rawManifest;
  try {
    rawManifest = JSON.parse(manifestBuf.toString("utf8"));
  } catch {
    throw new Error(`${MANIFEST_FILE} 不是合法 JSON`);
  }
  const manifest = parseManifest(rawManifest);

  if (archiveFiles.size !== manifest.files.length) {
    throw new Error(`文件数与清单不一致（归档 ${archiveFiles.size} 个，清单 ${manifest.files.length} 个）`);
  }

  let unpackedTotal = 0;
  for (const spec of manifest.files) {
    const entry = archiveFiles.get(spec.path.toLowerCase());
    if (!entry) throw new Error(`缺少清单中声明的文件：${spec.path}`);
    const remaining = Math.max(0, maxPackageBytes - unpackedTotal);
    const limit = Math.min(MAX_SINGLE_FILE_BYTES, remaining);
    const overflowMsg = remaining < MAX_SINGLE_FILE_BYTES
      ? "解压后总体积超过上限（疑似压缩炸弹），已拒绝"
      : `文件 ${spec.path} 超过单文件上限`;
    const data = await readZipEntryBounded(entry, limit, overflowMsg);
    unpackedTotal += data.length;
    if (data.length !== spec.size) throw new Error(`文件 ${spec.path} 大小与清单不符`);
    if (sha256Hex(data) !== spec.sha256) throw new Error(`文件 ${spec.path} sha256 校验失败`);
  }

  let cover;
  if (manifest.cover) {
    const coverEntry = zip.file(manifest.cover);
    if (coverEntry && !coverEntry.dir) {
      const ext = extname(manifest.cover).toLowerCase();
      const mime = COVER_MIME[ext];
      if (mime) {
        const data = await readZipEntryBounded(coverEntry, MAX_COVER_BYTES, "封面图超过体积上限").catch(() => undefined);
        if (data && data.length > 0) {
          cover = { ext, mime, data };
        }
      }
    }
  }

  let readme;
  const readmeEntry = zip.file(README_FILE);
  if (readmeEntry && !readmeEntry.dir) {
    const data = await readZipEntryBounded(readmeEntry, MAX_README_BYTES, "README 超过体积上限").catch(() => undefined);
    if (data) {
      const text = data.toString("utf8").trim();
      if (text) readme = text;
    }
  }

  return {
    manifest,
    packageSha256: sha256Hex(archiveBuffer),
    packageBytes: archiveBuffer.length,
    cover,
    readme
  };
}
