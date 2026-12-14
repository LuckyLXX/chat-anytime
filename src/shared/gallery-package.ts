/**
 * `.catapp` 作品包共享契约与纯逻辑（离线分享打包 + 导入安全预检 + 市场分发共用同一套格式）。
 *
 * 包结构（标准 ZIP，扩展名 `.catapp`）：
 *   pidesktop-work.json  —— 作品清单（唯一元数据真源，schemaVersion: 1）
 *   cover.<ext>          —— 可选封面图（png/jpg/jpeg/webp/svg）
 *   README.md            —— 可选说明文档（导入预览 & 市场详情展示）
 *   files/...            —— 作品本体文件（解压后落入 `<agentDir>/pidesktop-gallery/apps/<appId>/`）
 */

import {
  GALLERY_SETUP_DEFAULT_TIMEOUT_SEC,
  GALLERY_SETUP_MAX_TIMEOUT_SEC,
  GALLERY_SETUP_MIN_TIMEOUT_SEC,
  galleryPanelServicePairError,
  isManagedGalleryApp,
  normalizeGalleryCapabilities,
  normalizeGalleryEntry,
  normalizeGalleryPanelOptions,
  normalizeGalleryWorkSetup,
  type GalleryApp,
  type GalleryCapability,
  type GalleryKind,
  type GalleryPanelOptions,
  type GalleryRunMode,
  type GallerySetupRuntime,
  type GallerySetupStatus,
  type GalleryWorkSetup
} from "./gallery.js";
export {
  GALLERY_SETUP_DEFAULT_TIMEOUT_SEC,
  GALLERY_SETUP_MAX_TIMEOUT_SEC,
  GALLERY_SETUP_MIN_TIMEOUT_SEC,
  normalizeGalleryWorkSetup,
  type GallerySetupRuntime,
  type GallerySetupStatus,
  type GalleryWorkSetup
};
import { isPanelEntryFile } from "./panel.js";
import type { GalleryCommandPathIssue, GalleryCommandSanitizeResult } from "./gallery-command.js";

export const GALLERY_PACKAGE_EXT = ".catapp";
export const GALLERY_MANIFEST_FILE = "pidesktop-work.json";
export const GALLERY_PACKAGE_README_FILE = "README.md";
export const GALLERY_PACKAGE_FILES_PREFIX = "files/";
export const GALLERY_MANIFEST_SCHEMA_VERSION = 1 as const;

/** 硬上限（超限报错中止，绝不产半成品或写入半套磁盘）。 */
export const GALLERY_PACKAGE_MAX_FILE_BYTES = 16 * 1024 * 1024;
export const GALLERY_PACKAGE_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const GALLERY_PACKAGE_MAX_FILE_COUNT = 500;
export const GALLERY_PACKAGE_MAX_COVER_BYTES = 4 * 1024 * 1024;
export const GALLERY_PACKAGE_MAX_README_BYTES = 256 * 1024;

const MAX_RELATIVE_PATH_LENGTH = 360;
const MAX_SLUG_LENGTH = 64;
const WINDOWS_RESERVED_NAMES = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
]);

export const GALLERY_COVER_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml"
};

/** 强制排除的目录段（不打进 .catapp，防止依赖目录爆炸或携带仓库历史）。 */
export const PACKAGE_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".pidesktop",
  ".next",
  ".nuxt",
  "target",
  ".mypy_cache",
  ".pytest_cache",
  ".turbo"
]);

/** 强制排除的系统垃圾文件名。 */
export const PACKAGE_IGNORED_FILES = new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini"
]);

export interface GalleryWorkManifestFile {
  path: string;
  size: number;
  sha256: string;
}

export interface GalleryWorkManifestService {
  command?: string;
  url?: string;
  runMode?: GalleryRunMode;
  runtimeHints?: string[];
  /** 安装期自动执行的依赖安装配置（如 npm install / pip install）。 */
  setup?: GalleryWorkSetup;
}

export interface GalleryWorkManifest {
  schemaVersion: 1;
  slug: string;
  version: string;
  title: string;
  description?: string;
  author?: string;
  tags?: string[];
  kind: GalleryKind;
  /** 相对于 files/ 的入口（file/panel 是具体文件，server 为 "."）。 */
  entry: string;
  /** 相对于包根的封面路径（如 cover.png）。 */
  cover?: string;
  panel?: GalleryPanelOptions;
  capabilities?: GalleryCapability[];
  service?: GalleryWorkManifestService;
  minAppVersion?: string;
  integrity: {
    totalBytes: number;
    files: GalleryWorkManifestFile[];
  };
}

/** 打包范围选择：auto=入口所在子目录（file/panel 在子目录时）；workspace=整个工作区。 */
export type GalleryExportRootMode = "entry-dir" | "workspace";

export interface GalleryScriptPathWarning {
  file: string;
  line: number;
  path: string;
}

export interface GalleryExportOptions {
  appId: string;
  slug: string;
  version: string;
  title: string;
  description?: string;
  author?: string;
  tags?: string[];
  runtimeHints?: string[];
  rootMode?: GalleryExportRootMode;
  /** 可选：覆盖打包进清单的便携启动命令（缺省时自动剥离/转换本机路径）。 */
  command?: string;
  /** 可选：安装期自动执行的依赖安装配置（传 null 明确关闭）。 */
  setup?: GalleryWorkSetup | null;
  /** 若命令仍含无法自动转换的外部绝对路径，默认阻止导出；显式为 true 才放行。 */
  allowLocalPaths?: boolean;
}

export interface GalleryExportPreview {
  appId: string;
  defaultSlug: string;
  defaultVersion: string;
  title: string;
  kind: GalleryKind;
  rootMode: GalleryExportRootMode;
  canSwitchToWorkspace: boolean;
  packageRoot: string;
  entryInPackage: string;
  fileCount: number;
  totalBytes: number;
  skippedDirs: string[];
  skippedSensitiveFiles: string[];
  runtimeHints: string[];
  /** 自动探测到的推荐依赖安装配置（如存在含 dependencies 的 package.json 或 requirements.txt）。 */
  detectedSetup?: GalleryWorkSetup;
  hasCover: boolean;
  hasReadme: boolean;
  hasCommand: boolean;
  capabilities: GalleryCapability[];
  /** 启动命令的本机路径体检与自动便携化结果（仅含 command 的作品存在）。 */
  commandCheck?: GalleryCommandSanitizeResult;
  /** 打包脚本/配置文件中检出的硬编码本机路径告警。 */
  scriptPathWarnings?: GalleryScriptPathWarning[];
  /** 若超出硬上限，给出阻止导出的原因。 */
  limitError?: string;
}

export interface GalleryExportResult {
  ok: true;
  outputPath: string;
  slug: string;
  version: string;
  fileCount: number;
  totalBytes: number;
  archiveBytes: number;
  sha256: string;
}

export interface GalleryImportConflict {
  existingAppId: string;
  existingTitle: string;
  existingVersion?: string;
  existingSource: "imported" | "market";
  existingKind: GalleryKind;
}

export type GalleryImportSecurityLevel = "safe" | "capabilities" | "command";

export interface GalleryImportInspectResult {
  packagePath: string;
  packageSha256: string;
  archiveBytes: number;
  manifest: GalleryWorkManifest;
  fileCount: number;
  totalBytes: number;
  coverDataUrl?: string;
  readme?: string;
  securityLevel: GalleryImportSecurityLevel;
  conflict?: GalleryImportConflict;
  /** 导入旧包时，检测到的启动命令本机绝对路径问题。 */
  commandIssues?: GalleryCommandPathIssue[];
  /** 针对旧包中硬编码本机路径的自动修复建议（按包内文件清单反推）。 */
  repairedCommand?: GalleryCommandSanitizeResult;
  /** 依赖安装命令中检测到的本机绝对路径问题。 */
  setupIssues?: GalleryCommandPathIssue[];
}

export type GalleryImportConflictMode = "upgrade" | "copy";

export interface GalleryImportCommitOptions {
  packagePath: string;
  /** 仅 panel：用户最终确认授予的能力（可从 manifest.capabilities 中删减，不可超出声明）。 */
  approvedCapabilities?: GalleryCapability[];
  /** 含启动命令的作品必须显式为 true 才允许导入。 */
  trustCommand?: boolean;
  /** 含启动命令的作品：用户在导入弹窗里修复/自定义的启动命令（仅对本机安装副本生效）。 */
  commandOverride?: string;
  /** 含安装期依赖命令的作品必须显式为 true 才允许自动执行依赖安装。 */
  trustSetup?: boolean;
  /** 可选：覆盖安装期依赖命令（如附加国内镜像源参数）。 */
  setupCommandOverride?: string;
  /** 可选：跳过自动安装依赖，仅解压落盘（后续可在卡片上重试安装）。 */
  skipSetup?: boolean;
  /** 同 slug 冲突时的落盘策略（默认 upgrade，保留原 appId 与面板本地存储）。 */
  conflictMode?: GalleryImportConflictMode;
  /** 覆盖升级的目标 appId（由 inspect 给出）。 */
  targetAppId?: string;
  /** 来源（本地导入或作品市场安装）。 */
  source?: "imported" | "market";
  /** 市场基地址（仅 source="market" 时传入）。 */
  marketBaseUrl?: string;
}

export interface GalleryImportCommitResult {
  app: GalleryApp;
  upgraded: boolean;
  backupDir?: string;
  setupStatus?: GallerySetupStatus;
  setupLog?: string;
  setupError?: string;
}

export type GalleryPackageProgressStage = "extracting" | "creating-venv" | "installing" | "done" | "failed";

export interface GalleryPackageProgress {
  requestId: string;
  appId?: string;
  stage: GalleryPackageProgressStage;
  message: string;
  logTail?: string;
  elapsedMs?: number;
}

export interface GallerySetupRunResult {
  app: GalleryApp;
  setupStatus: GallerySetupStatus;
  logTail?: string;
  elapsedMs?: number;
}

export interface GalleryForkResult {
  app: GalleryApp;
  targetDir: string;
}

function trimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function isWindowsReserved(segment: string): boolean {
  const baseName = segment.split(".", 1)[0] ?? segment;
  return WINDOWS_RESERVED_NAMES.has(baseName.toUpperCase());
}

/**
 * 校验包内相对路径（files/ 下的相对路径）：拒绝绝对路径、`:`、`..`、控制字符、
 * Windows 非法字符/保留名、结尾点或空格、超长。合法返回正斜杠归一化路径。
 */
export function validatePackageRelativePath(value: string): string | undefined {
  const normalized = value.trim().replaceAll("\\", "/");
  if (!normalized || normalized.length > MAX_RELATIVE_PATH_LENGTH) return undefined;
  if (normalized.includes(":") || normalized.startsWith("/")) return undefined;
  if (/[\u0000-\u001f\u007f]/u.test(normalized)) return undefined;
  if (/["*<>|?]/u.test(normalized)) return undefined;
  if (/[. ]$/u.test(normalized)) return undefined;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return undefined;
  if (segments.some(isWindowsReserved)) return undefined;
  return normalized;
}

/** 校验作品包根级单文件（如 cover.png / README.md）。 */
export function validatePackageRootFile(value: string): string | undefined {
  const normalized = validatePackageRelativePath(value);
  if (!normalized || normalized.includes("/")) return undefined;
  return normalized;
}

/** 校验 slug（小写字母数字、连字符、下划线、点；禁用保留名）。 */
export function normalizeWorkSlug(raw: unknown): string | undefined {
  const value = trimmed(raw)?.toLowerCase();
  if (!value || value.length > MAX_SLUG_LENGTH) return undefined;
  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(value)) return undefined;
  if (value.endsWith(".")) return undefined;
  if (isWindowsReserved(value)) return undefined;
  return value;
}

/** 从作品标题和 id 推导一个合法、可读的默认 slug。 */
export function suggestWorkSlug(title: string, appId: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
  if (ascii && normalizeWorkSlug(ascii)) return ascii;
  const fallback = `work-${appId.toLowerCase().replace(/[^a-z0-9]/gu, "").slice(0, 12) || "app"}`;
  return normalizeWorkSlug(fallback) ?? "work-app";
}

/** 校验 semver（允许 x.y.z 与可选预发布后缀，如 1.0.0-beta.1）。 */
export function normalizeWorkVersion(raw: unknown): string | undefined {
  const value = trimmed(raw);
  if (!value || value.length > 32) return undefined;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value)) return undefined;
  return value;
}

/**
 * 比较两个 semver 版本：返回 >0 表示 a > b，0 表示相等，<0 表示 a < b。
 * 非标准版本按字典序降级比较。
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string): { nums: [number, number, number]; pre?: string } | undefined => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/u.exec(v.trim());
    if (!match) return undefined;
    return {
      nums: [Number(match[1]), Number(match[2]), Number(match[3])],
      ...(match[4] ? { pre: match[4] } : {})
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa.nums[i]! !== pb.nums[i]!) return pa.nums[i]! - pb.nums[i]!;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1; // 正式版 > 预发布版
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

/** 判断相对路径是否属于敏感密钥/环境文件（默认自动跳过并向用户预警）。 */
export function isSensitivePackageFile(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  const fileName = (normalized.split("/").pop() ?? "").toLowerCase();
  if (!fileName) return false;
  if (fileName === ".env") return true;
  if (fileName.startsWith(".env.")) {
    // 放行模板文件
    return !(fileName === ".env.example" || fileName === ".env.sample" || fileName === ".env.template");
  }
  if (/\.(pem|key|p12|pfx|jks|keystore)$/iu.test(fileName)) return true;
  if (/^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/iu.test(fileName) && !fileName.endsWith(".pub")) return true;
  if (fileName === "credentials.json" || fileName === "mcp-auth.json") return true;
  return false;
}

/** 解析极简 .gitignore 规则（忽略空行、注释、否定规则），用于导出过滤。 */
export function parseSimpleGitignore(content: string): string[] {
  const patterns: string[] = [];
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    patterns.push(line.replace(/^\//u, "").replace(/\/+$/u, ""));
  }
  return patterns;
}

function globSegmentMatch(pattern: string, text: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replaceAll("*", "[^/]*").replaceAll("?", "[^/]");
  return new RegExp(`^${escaped}$`, "iu").test(text);
}

/** 判断相对路径是否命中简易 .gitignore 规则。 */
export function matchesGitignore(relativePath: string, patterns: readonly string[]): boolean {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/u, "");
  if (!normalized || patterns.length === 0) return false;
  const segments = normalized.split("/");
  for (const pattern of patterns) {
    if (!pattern) continue;
    if (pattern.includes("/")) {
      const escaped = pattern.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replaceAll("**/", "(?:.*/)?").replaceAll("*", "[^/]*").replaceAll("?", "[^/]");
      if (new RegExp(`^${escaped}(?:/.*)?$`, "iu").test(normalized)) return true;
    } else if (segments.some((segment) => globSegmentMatch(pattern, segment))) {
      return true;
    }
  }
  return false;
}

/**
 * 推断默认打包根与包内入口：
 * - file/panel 若入口位于子目录（如 `examples/pet/index.html`），默认以子目录为打包根，
 *   避免把整个大工作区打包进去；包内入口归一为 `index.html`。
 * - server 或根级入口默认以整个 workspace 为打包根。
 */
export function inferPackageRootSpec(
  app: Pick<GalleryApp, "kind" | "entry">,
  requestedMode?: GalleryExportRootMode
): {
  rootMode: GalleryExportRootMode;
  canSwitchToWorkspace: boolean;
  relativeRoot: string;
  entryInPackage: string;
} {
  const entry = normalizeGalleryEntry(app.entry);
  // server 若登记在工作区子目录（如 entry="works/my-srv"），其项目根就是该子目录，
  // 打包根直接收窄到该子目录且包内入口归一为 "."，保证下载解压后根目录与本地 cwd/APP_DIR 1:1 对应。
  if (app.kind === "server") {
    if (entry !== ".") {
      return {
        rootMode: "entry-dir",
        canSwitchToWorkspace: false,
        relativeRoot: entry,
        entryInPackage: "."
      };
    }
    return {
      rootMode: "workspace",
      canSwitchToWorkspace: false,
      relativeRoot: ".",
      entryInPackage: "."
    };
  }
  const slash = entry.lastIndexOf("/");
  const inSubdir = slash > 0;
  if (!inSubdir) {
    return {
      rootMode: "workspace",
      canSwitchToWorkspace: false,
      relativeRoot: ".",
      entryInPackage: entry
    };
  }
  const mode: GalleryExportRootMode = requestedMode === "workspace" ? "workspace" : "entry-dir";
  if (mode === "workspace") {
    return {
      rootMode: "workspace",
      canSwitchToWorkspace: true,
      relativeRoot: ".",
      entryInPackage: entry
    };
  }
  return {
    rootMode: "entry-dir",
    canSwitchToWorkspace: true,
    relativeRoot: entry.slice(0, slash),
    entryInPackage: entry.slice(slash + 1)
  };
}

/** 严格校验并归一化 `pidesktop-work.json`，任一必填或安全字段非法直接抛可读中文错误。 */
export function parseWorkManifest(raw: unknown): GalleryWorkManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`作品清单（${GALLERY_MANIFEST_FILE}）格式损坏`);
  }
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== GALLERY_MANIFEST_SCHEMA_VERSION) {
    throw new Error(`不支持的作品包清单版本：${String(record.schemaVersion ?? "未知")}（当前支持 v${GALLERY_MANIFEST_SCHEMA_VERSION}）`);
  }
  const slug = normalizeWorkSlug(record.slug);
  if (!slug) throw new Error("作品包缺少合法的 slug 标识");
  const version = normalizeWorkVersion(record.version);
  if (!version) throw new Error(`作品包版本号不合法（需为 x.y.z 格式）：${String(record.version ?? "")}`);
  const title = trimmed(record.title);
  if (!title) throw new Error("作品包缺少标题（title）");
  const kind = trimmed(record.kind) as GalleryKind | undefined;
  if (kind !== "file" && kind !== "panel" && kind !== "server") {
    throw new Error(`不支持的作品类型：${String(record.kind ?? "未知")}`);
  }

  let entry: string;
  if (kind === "server") {
    const rawEntry = trimmed(record.entry) ?? ".";
    if (rawEntry !== ".") throw new Error("服务型作品的 entry 必须为 \".\"");
    entry = ".";
  } else {
    const rawEntry = trimmed(record.entry);
    const validEntry = rawEntry ? validatePackageRelativePath(rawEntry) : undefined;
    if (!validEntry) throw new Error(`作品入口路径不安全或缺失：${String(record.entry ?? "")}`);
    if (kind === "panel" && !isPanelEntryFile(validEntry)) {
      throw new Error(`面板作品的入口必须是网页文件（.html / .htm）：${validEntry}`);
    }
    entry = validEntry;
  }

  const manifest: GalleryWorkManifest = {
    schemaVersion: 1,
    slug,
    version,
    title: title.slice(0, 120),
    kind,
    entry,
    integrity: { totalBytes: 0, files: [] }
  };

  const description = trimmed(record.description);
  if (description) manifest.description = description.slice(0, 2000);
  const author = trimmed(record.author);
  if (author) manifest.author = author.slice(0, 80);
  if (Array.isArray(record.tags)) {
    const tags = record.tags.map((item) => trimmed(item)).filter((item): item is string => Boolean(item)).slice(0, 8);
    if (tags.length > 0) manifest.tags = tags;
  }
  const minAppVersion = trimmed(record.minAppVersion);
  if (minAppVersion) manifest.minAppVersion = minAppVersion.slice(0, 32);

  if (record.cover !== undefined) {
    const cover = typeof record.cover === "string" ? validatePackageRootFile(record.cover) : undefined;
    if (!cover) throw new Error(`作品包封面路径不合法：${String(record.cover)}`);
    const dot = cover.lastIndexOf(".");
    const ext = dot >= 0 ? cover.slice(dot).toLowerCase() : "";
    if (!GALLERY_COVER_MIME[ext]) throw new Error(`作品包封面格式不支持：${cover}`);
    manifest.cover = cover;
  }

  if (kind === "panel") {
    const panel = normalizeGalleryPanelOptions(record.panel);
    if (panel) manifest.panel = panel;
    const capabilities = normalizeGalleryCapabilities(record.capabilities);
    if (capabilities) manifest.capabilities = capabilities;
  }

  if ((kind === "server" || kind === "panel") && record.service && typeof record.service === "object" && !Array.isArray(record.service)) {
    const svc = record.service as Record<string, unknown>;
    const command = trimmed(svc.command);
    const url = trimmed(svc.url);
    const runMode = kind === "server" && svc.runMode === "background" ? "background" : kind === "server" && svc.runMode === "page" ? "page" : undefined;
    const runtimeHints = Array.isArray(svc.runtimeHints)
      ? svc.runtimeHints.map((item) => trimmed(item)).filter((item): item is string => Boolean(item)).slice(0, 8)
      : undefined;
    const setup = normalizeGalleryWorkSetup(svc.setup);
    if (kind === "panel") {
      const pairError = galleryPanelServicePairError(command, url);
      if (pairError) throw new Error(`面板作品服务配置非法：${pairError}`);
    }
    if (command || url || runMode || (runtimeHints && runtimeHints.length > 0) || setup) {
      manifest.service = {
        ...(command ? { command } : {}),
        ...(url ? { url } : {}),
        ...(runMode ? { runMode } : {}),
        ...(runtimeHints && runtimeHints.length > 0 ? { runtimeHints } : {}),
        ...(setup ? { setup } : {})
      };
    }
  }

  // integrity 校验：唯一文件清单真相源
  const rawIntegrity = record.integrity as Record<string, unknown> | undefined;
  if (!rawIntegrity || typeof rawIntegrity !== "object" || !Array.isArray(rawIntegrity.files) || rawIntegrity.files.length === 0) {
    throw new Error("作品包缺少合法的文件完整性清单（integrity.files）");
  }
  if (rawIntegrity.files.length > GALLERY_PACKAGE_MAX_FILE_COUNT) {
    throw new Error(`作品包文件数超过上限（${rawIntegrity.files.length} > ${GALLERY_PACKAGE_MAX_FILE_COUNT}）`);
  }
  const seen = new Set<string>();
  const files: GalleryWorkManifestFile[] = [];
  let totalBytes = 0;
  for (const item of rawIntegrity.files) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("integrity.files 包含非法条目");
    }
    const f = item as Record<string, unknown>;
    const path = typeof f.path === "string" ? validatePackageRelativePath(f.path) : undefined;
    if (!path) throw new Error(`作品包包含不安全的文件路径：${String(f.path ?? "")}`);
    const lowerKey = path.toLowerCase();
    if (seen.has(lowerKey)) throw new Error(`作品包包含重复文件路径：${path}`);
    seen.add(lowerKey);
    const size = typeof f.size === "number" && Number.isInteger(f.size) && f.size >= 0 ? f.size : -1;
    if (size < 0) throw new Error(`文件 ${path} 的体积字段非法`);
    if (size > GALLERY_PACKAGE_MAX_FILE_BYTES) {
      throw new Error(`文件 ${path} 超过单文件 ${Math.round(GALLERY_PACKAGE_MAX_FILE_BYTES / (1024 * 1024))}MB 上限`);
    }
    const sha256 = typeof f.sha256 === "string" && /^[a-f0-9]{64}$/iu.test(f.sha256.trim()) ? f.sha256.trim().toLowerCase() : "";
    if (!sha256) throw new Error(`文件 ${path} 缺少合法 sha256 摘要`);
    totalBytes += size;
    if (totalBytes > GALLERY_PACKAGE_MAX_TOTAL_BYTES) {
      throw new Error(`作品包总大小超过 ${Math.round(GALLERY_PACKAGE_MAX_TOTAL_BYTES / (1024 * 1024))}MB 上限`);
    }
    files.push({ path, size, sha256 });
  }
  if (kind !== "server" && !seen.has(entry.toLowerCase())) {
    throw new Error(`作品入口文件「${entry}」不在文件清单中`);
  }
  manifest.integrity = { totalBytes, files };
  return manifest;
}

/** 判定作品包的安全风险等级。 */
export function classifyPackageSecurity(manifest: Pick<GalleryWorkManifest, "kind" | "capabilities" | "service">): GalleryImportSecurityLevel {
  if (manifest.service?.command?.trim() || manifest.service?.setup?.command?.trim()) return "command";
  if (manifest.kind === "panel" && manifest.capabilities && manifest.capabilities.length > 0) return "capabilities";
  return "safe";
}

/** 在本地托管作品里查找同 slug 的已安装条目（市场安装优先匹配同 marketBaseUrl）。 */
export function findPackageConflict(
  apps: readonly GalleryApp[],
  slug: string,
  marketBaseUrl?: string
): GalleryImportConflict | undefined {
  const normalizedSlug = slug.trim().toLowerCase();
  const normalizedMarket = marketBaseUrl?.trim().replace(/\/+$/u, "").toLowerCase();
  const managed = apps.filter((app) => isManagedGalleryApp(app) && app.package?.slug.toLowerCase() === normalizedSlug);
  if (managed.length === 0) return undefined;
  const preferred = normalizedMarket
    ? managed.find((app) => app.source === "market" && app.package?.marketBaseUrl?.replace(/\/+$/u, "").toLowerCase() === normalizedMarket) ?? managed[0]!
    : managed[0]!;
  return {
    existingAppId: preferred.id,
    existingTitle: preferred.title,
    ...(preferred.package?.version ? { existingVersion: preferred.package.version } : {}),
    existingSource: preferred.source === "market" ? "market" : "imported",
    existingKind: preferred.kind
  };
}
