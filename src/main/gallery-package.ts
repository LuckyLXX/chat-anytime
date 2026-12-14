/**
 * `.catapp` 作品包执行层（utility 进程运行，纯文件与 ZIP 编排，可独立单测）。
 *
 * 覆盖四条核心链路：
 * 1. `previewGalleryExport`     —— 推断打包根、扫描文件、套用过滤与敏感文件排除、检查体积上限；
 * 2. `exportGalleryPackage`     —— 打包 `.catapp`（标准 ZIP，含 pidesktop-work.json + cover + README + files/），原子落盘；
 * 3. `inspectGalleryPackage`    —— 只读安全预检（防 Zip Slip / Zip Bomb / symlink / 夹带未登记文件 + 全量 sha256 校验）；
 * 4. `commitGalleryPackageImport` —— 二次全量校验 + 权限/命令门禁 + 临时目录原子落盘（覆盖升级保留 appId 并备份旧目录）；
 * 5. `forkGalleryAppToDir`      —— 将托管/内置作品派生复制到用户指定目录，转为可自由二次开发的 `local` 作品。
 */

import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import JSZip from "jszip";
import {
  createGalleryAppId,
  isManagedGalleryApp,
  normalizeGalleryCapabilities,
  type GalleryApp,
  type GalleryCapability
} from "../shared/gallery.js";
import {
  detectHardcodedLocalPaths,
  sanitizeGalleryCommandForPackage,
  suggestRepairedImportCommand,
  type GalleryCommandSanitizeResult
} from "../shared/gallery-command.js";
import {
  classifyPackageSecurity,
  findPackageConflict,
  GALLERY_COVER_MIME,
  GALLERY_MANIFEST_FILE,
  GALLERY_PACKAGE_FILES_PREFIX,
  GALLERY_PACKAGE_MAX_COVER_BYTES,
  GALLERY_PACKAGE_MAX_FILE_BYTES,
  GALLERY_PACKAGE_MAX_FILE_COUNT,
  GALLERY_PACKAGE_MAX_README_BYTES,
  GALLERY_PACKAGE_MAX_TOTAL_BYTES,
  GALLERY_PACKAGE_README_FILE,
  inferPackageRootSpec,
  isSensitivePackageFile,
  matchesGitignore,
  normalizeGalleryWorkSetup,
  normalizeWorkSlug,
  normalizeWorkVersion,
  PACKAGE_IGNORED_DIRS,
  PACKAGE_IGNORED_FILES,
  parseSimpleGitignore,
  parseWorkManifest,
  suggestWorkSlug,
  validatePackageRelativePath,
  type GalleryExportOptions,
  type GalleryExportPreview,
  type GalleryExportResult,
  type GalleryExportRootMode,
  type GalleryForkResult,
  type GalleryImportCommitOptions,
  type GalleryImportCommitResult,
  type GalleryImportInspectResult,
  type GalleryScriptPathWarning,
  type GallerySetupStatus,
  type GalleryWorkManifest,
  type GalleryWorkManifestFile,
  type GalleryWorkSetup
} from "../shared/gallery-package.js";
import { BUNDLED_GALLERY_THUMB_PREFIX, readBundledGalleryThumb } from "./bundled-gallery.js";
import { detectPackageSetup, type GallerySetupRunOutcome } from "./gallery-setup-runner.js";
import { galleryManagedAppDirFor, readGalleryThumb, writeGalleryThumb } from "./gallery-store.js";

/** 安装期依赖安装失败错误（携带输出日志尾部，供导入弹窗直接展示失败详情）。 */
export class GalleryPackageSetupError extends Error {
  constructor(
    message: string,
    public readonly logTail?: string,
    public readonly cancelled?: boolean,
    public readonly timedOut?: boolean
  ) {
    super(message);
    this.name = "GalleryPackageSetupError";
  }
}

/** `.catapp` 压缩归档本身的读取上限（防极端畸形大文件撑爆内存）。 */
const MAX_ARCHIVE_READ_BYTES = 64 * 1024 * 1024;
/** ZIP Unix 外部属性里 symlink 位掩码（S_IFLNK = 0o120000）。 */
const UNIX_SYMLINK_MODE = 0o120000;
const UNIX_TYPE_MASK = 0o170000;

interface ScannedFile {
  relativePath: string;
  absolutePath: string;
  size: number;
}

interface ExportScanOutcome {
  rootMode: GalleryExportRootMode;
  canSwitchToWorkspace: boolean;
  packageRoot: string;
  rawPackageRoot: string;
  entryInPackage: string;
  files: ScannedFile[];
  totalBytes: number;
  skippedDirs: string[];
  skippedSensitiveFiles: string[];
  runtimeHints: string[];
  readmePath?: string;
  limitError?: string;
}

const SCRIPT_SCAN_MAX_BYTES = 256 * 1024;
const SCRIPT_SCAN_MAX_WARNINGS = 20;
const DEDICATED_SCRIPT_EXTS = new Set([".bat", ".cmd", ".ps1", ".sh", ".bash", ".zsh"]);
const CODE_SCRIPT_EXTS = new Set([".bat", ".cmd", ".ps1", ".sh", ".bash", ".zsh", ".py", ".js", ".mjs", ".cjs", ".ts"]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function buildLiteralPathMatcher(rootPath: string): RegExp | undefined {
  const clean = rootPath.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  // 忽略太短的根路径（如 "/" 或 "C:"），避免误报
  if (!clean || clean.length < 4) return undefined;
  const parts = clean.split("/").filter(Boolean);
  if (parts.length < 2) return undefined;
  const prefix = clean.startsWith("/") ? "/" : "";
  const source = `${escapeRegExp(prefix)}${parts.map(escapeRegExp).join("[\\\\/]+")}`;
  const isWin = /^[a-zA-Z]:/u.test(clean);
  return new RegExp(`${source}(?=$|[\\\\/\\s"'\`;,&|<>()])`, isWin ? "iu" : "u");
}

/** 计算作品运行时启动命令所在的目录（panel 切整个工作区打包时为入口所在子目录，其余为 packageRoot）。 */
function resolveServiceCwdForExport(app: GalleryApp, scan: Pick<ExportScanOutcome, "packageRoot" | "entryInPackage">): string {
  if (app.kind === "panel" && scan.entryInPackage.includes("/")) {
    return dirname(resolve(scan.packageRoot, ...scan.entryInPackage.split("/")));
  }
  return scan.packageRoot;
}

/** 扫描即将打包的脚本与 package.json 中是否硬编码了发布者本机绝对路径，给出行级预警。 */
function scanPackagedScriptsForLocalPaths(
  files: readonly ScannedFile[],
  roots: { packageRoot: string; rawPackageRoot: string; workspaceRoot: string }
): GalleryScriptPathWarning[] {
  let userHome = "";
  try {
    userHome = homedir();
  } catch {
    userHome = "";
  }

  const rootMatchers: RegExp[] = [];
  const seenRoots = new Set<string>();
  for (const candidate of [roots.packageRoot, roots.rawPackageRoot, roots.workspaceRoot, userHome]) {
    const key = candidate.trim().replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
    if (!key || seenRoots.has(key)) continue;
    seenRoots.add(key);
    const matcher = buildLiteralPathMatcher(candidate);
    if (matcher) rootMatchers.push(matcher);
  }

  const warnings: GalleryScriptPathWarning[] = [];
  const seen = new Set<string>();
  const pushWarning = (file: string, line: number, path: string): void => {
    const key = `${file}:${line}:${path.toLowerCase()}`;
    if (seen.has(key) || warnings.length >= SCRIPT_SCAN_MAX_WARNINGS) return;
    seen.add(key);
    warnings.push({ file, line, path });
  };

  for (const file of files) {
    if (warnings.length >= SCRIPT_SCAN_MAX_WARNINGS) break;
    if (file.size <= 0 || file.size > SCRIPT_SCAN_MAX_BYTES) continue;
    const lowerRel = file.relativePath.toLowerCase();
    const baseName = lowerRel.split("/").pop() ?? "";
    const ext = extname(baseName);
    if (/\.(?:test|spec)\.[^.]+$/u.test(baseName)) continue;

    const isPackageJson = baseName === "package.json";
    const isDedicatedScript = DEDICATED_SCRIPT_EXTS.has(ext);
    const isCodeScript = CODE_SCRIPT_EXTS.has(ext);
    if (!isPackageJson && !isCodeScript) continue;

    let content: string;
    try {
      content = readFileSync(file.absolutePath, "utf8");
    } catch {
      continue;
    }

    if (isPackageJson) {
      try {
        const parsed = JSON.parse(content) as { scripts?: Record<string, unknown> };
        if (parsed.scripts && typeof parsed.scripts === "object") {
          const lines = content.split(/\r?\n/u);
          for (const [scriptName, scriptCmd] of Object.entries(parsed.scripts)) {
            if (typeof scriptCmd !== "string") continue;
            const issues = detectHardcodedLocalPaths(scriptCmd, { ignoredDirs: PACKAGE_IGNORED_DIRS });
            if (issues.length === 0) continue;
            const lineIdx = lines.findIndex((ln) => ln.includes(`"${scriptName}"`));
            for (const issue of issues) {
              pushWarning(file.relativePath, lineIdx >= 0 ? lineIdx + 1 : 1, issue.path);
            }
          }
        }
      } catch {
        // 非标准 JSON 跳过
      }
      continue;
    }

    const lines = content.split(/\r?\n/u);
    for (let i = 0; i < lines.length && warnings.length < SCRIPT_SCAN_MAX_WARNINGS; i += 1) {
      const lineText = lines[i] ?? "";
      const trimmedLine = lineText.trim();
      if (!trimmedLine) continue;
      // 跳过纯注释行
      if (isDedicatedScript && (/^(?:#|::|rem\b)/iu.test(trimmedLine))) continue;
      if (!isDedicatedScript && /^(?:\/\/|\/\*|\*|#)/u.test(trimmedLine)) continue;

      let matchedLiteral = false;
      for (const matcher of rootMatchers) {
        const hit = matcher.exec(lineText);
        if (hit?.[0]) {
          pushWarning(file.relativePath, i + 1, hit[0]);
          matchedLiteral = true;
          break;
        }
      }
      if (!matchedLiteral && isDedicatedScript) {
        const issues = detectHardcodedLocalPaths(lineText, { ignoredDirs: PACKAGE_IGNORED_DIRS });
        for (const issue of issues) {
          pushWarning(file.relativePath, i + 1, issue.path);
        }
      }
    }
  }

  return warnings;
}

function sanitizeCommandForExport(app: GalleryApp, scan: ExportScanOutcome): GalleryCommandSanitizeResult | undefined {
  if (app.kind !== "server" && app.kind !== "panel") return undefined;
  const raw = app.command?.trim();
  if (!raw) return undefined;
  return sanitizeGalleryCommandForPackage(raw, {
    packageRoot: scan.packageRoot,
    rawPackageRoot: scan.rawPackageRoot,
    workspaceRoot: app.workspace,
    serviceCwd: resolveServiceCwdForExport(app, scan),
    ignoredDirs: PACKAGE_IGNORED_DIRS
  });
}

function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  if (!rel) return true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function resolveCoverAsset(
  app: GalleryApp,
  thumbsDir: string,
  bundledDir?: string
): { ext: string; mime: string; data: Buffer } | undefined {
  if (!app.thumb) return undefined;
  if (app.thumb.startsWith(BUNDLED_GALLERY_THUMB_PREFIX)) {
    const bundled = readBundledGalleryThumb(bundledDir, app.thumb);
    if (!bundled) return undefined;
    const ext = extname(app.thumb).toLowerCase() || ".png";
    if (!GALLERY_COVER_MIME[ext]) return undefined;
    return { ext, mime: bundled.mime, data: bundled.data };
  }
  const data = readGalleryThumb(thumbsDir, app.thumb);
  if (!data) return undefined;
  const rawExt = extname(app.thumb).toLowerCase();
  const ext = GALLERY_COVER_MIME[rawExt] ? rawExt : ".png";
  return { ext, mime: GALLERY_COVER_MIME[ext] ?? "image/png", data };
}

function detectRuntimeHints(packageRoot: string, command?: string): string[] {
  const hints: string[] = [];
  const push = (hint: string): void => {
    if (!hints.includes(hint)) hints.push(hint);
  };
  if (existsSync(join(packageRoot, "package.json"))) push("node");
  if (existsSync(join(packageRoot, "requirements.txt")) || existsSync(join(packageRoot, "pyproject.toml"))) push("python3");
  const cmd = command?.trim().toLowerCase() ?? "";
  if (/\b(?:node|npm|npx|pnpm|yarn|bun)\b/u.test(cmd)) push("node");
  if (/\b(?:python|python3|uv|pip|uvicorn|flask)\b/u.test(cmd)) push("python3");
  return hints.slice(0, 6);
}

function scanPackageSource(app: GalleryApp, requestedMode?: GalleryExportRootMode): ExportScanOutcome {
  if (!existsSync(app.workspace)) {
    throw new Error(`找不到作品目录，无法打包：${app.workspace}`);
  }
  const spec = inferPackageRootSpec(app, requestedMode);
  const packageRoot = spec.relativeRoot === "." ? resolve(app.workspace) : resolve(app.workspace, spec.relativeRoot);
  if (!existsSync(packageRoot) || !statSync(packageRoot).isDirectory()) {
    throw new Error(`找不到打包根目录：${packageRoot}`);
  }
  const realRoot = realpathSync(packageRoot);

  // 解析打包根 .gitignore（若有）
  let gitignorePatterns: string[] = [];
  const gitignorePath = join(realRoot, ".gitignore");
  try {
    if (existsSync(gitignorePath) && statSync(gitignorePath).isFile()) {
      gitignorePatterns = parseSimpleGitignore(readFileSync(gitignorePath, "utf8"));
    }
  } catch {
    // 读取 .gitignore 失败不阻断扫描
  }

  const files: ScannedFile[] = [];
  const skippedDirs = new Set<string>();
  const skippedSensitiveFiles: string[] = [];
  let totalBytes = 0;
  let limitError: string | undefined;
  let readmePath: string | undefined;

  const walk = (dir: string, relPrefix: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of entries) {
      const name = dirent.name;
      const lowerName = name.toLowerCase();
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const fullPath = join(dir, name);

      // 拒绝符号链接（防止把目录外文件悄悄打进分享包）
      if (dirent.isSymbolicLink()) {
        continue;
      }

      if (dirent.isDirectory()) {
        if (PACKAGE_IGNORED_DIRS.has(lowerName)) {
          skippedDirs.add(rel);
          continue;
        }
        if (matchesGitignore(rel, gitignorePatterns)) {
          skippedDirs.add(rel);
          continue;
        }
        walk(fullPath, rel);
        continue;
      }

      if (!dirent.isFile()) continue;
      if (PACKAGE_IGNORED_FILES.has(lowerName)) continue;
      if (isSensitivePackageFile(rel)) {
        skippedSensitiveFiles.push(rel);
        continue;
      }
      // 不把已有 .catapp 包再套娃打包
      if (lowerName.endsWith(".catapp")) continue;
      if (matchesGitignore(rel, gitignorePatterns)) continue;

      const safeRel = validatePackageRelativePath(rel);
      if (!safeRel) continue;

      let realFile: string;
      let size: number;
      try {
        realFile = realpathSync(fullPath);
        if (!isInsideRoot(realRoot, realFile)) continue;
        size = statSync(realFile).size;
      } catch {
        continue;
      }

      if (!readmePath && safeRel.toLowerCase() === "readme.md" && size <= GALLERY_PACKAGE_MAX_README_BYTES) {
        readmePath = realFile;
      }

      if (!limitError && size > GALLERY_PACKAGE_MAX_FILE_BYTES) {
        limitError = `文件「${safeRel}」体积为 ${formatMb(size)}，超过单文件 ${formatMb(GALLERY_PACKAGE_MAX_FILE_BYTES)} 上限`;
      }
      totalBytes += size;
      files.push({ relativePath: safeRel, absolutePath: realFile, size });
    }
  };

  walk(realRoot, "");

  if (files.length === 0) {
    limitError = "打包目录下没有可打包的有效文件";
  } else if (!limitError && files.length > GALLERY_PACKAGE_MAX_FILE_COUNT) {
    limitError = `文件数量（${files.length} 个）超过 ${GALLERY_PACKAGE_MAX_FILE_COUNT} 个上限，请精简目录或调整打包范围`;
  } else if (!limitError && totalBytes > GALLERY_PACKAGE_MAX_TOTAL_BYTES) {
    limitError = `作品总大小（${formatMb(totalBytes)}）超过 ${formatMb(GALLERY_PACKAGE_MAX_TOTAL_BYTES)} 上限`;
  }

  if (!limitError && app.kind !== "server") {
    const entryLower = spec.entryInPackage.toLowerCase();
    if (!files.some((item) => item.relativePath.toLowerCase() === entryLower)) {
      limitError = `入口文件「${spec.entryInPackage}」不存在或被忽略规则排除`;
    }
  }

  return {
    rootMode: spec.rootMode,
    canSwitchToWorkspace: spec.canSwitchToWorkspace,
    packageRoot: realRoot,
    rawPackageRoot: packageRoot,
    entryInPackage: spec.entryInPackage,
    files,
    totalBytes,
    skippedDirs: [...skippedDirs].slice(0, 30),
    skippedSensitiveFiles: skippedSensitiveFiles.slice(0, 30),
    runtimeHints: detectRuntimeHints(realRoot, app.command),
    ...(readmePath ? { readmePath } : {}),
    ...(limitError ? { limitError } : {})
  };
}

/** 预览导出清单（给分享弹窗展示文件数、体积、排除项与默认元信息）。 */
export function previewGalleryExport(input: {
  app: GalleryApp;
  thumbsDir: string;
  bundledDir?: string;
  rootMode?: GalleryExportRootMode;
}): GalleryExportPreview {
  const { app, thumbsDir, bundledDir, rootMode } = input;
  const scan = scanPackageSource(app, rootMode);
  const cover = resolveCoverAsset(app, thumbsDir, bundledDir);
  const commandCheck = sanitizeCommandForExport(app, scan);
  const scriptPathWarnings = scanPackagedScriptsForLocalPaths(scan.files, {
    packageRoot: scan.packageRoot,
    rawPackageRoot: scan.rawPackageRoot,
    workspaceRoot: app.workspace
  });
  const runtimeHints = detectRuntimeHints(scan.packageRoot, commandCheck?.suggestedCommand ?? app.command);
  const detectedSetup = (app.kind === "server" || app.kind === "panel")
    ? (app.package?.setup ?? detectPackageSetup(scan.packageRoot))
    : undefined;
  return {
    appId: app.id,
    defaultSlug: app.package?.slug ?? suggestWorkSlug(app.title, app.id),
    defaultVersion: app.package?.version ?? "1.0.0",
    title: app.title,
    kind: app.kind,
    rootMode: scan.rootMode,
    canSwitchToWorkspace: scan.canSwitchToWorkspace,
    packageRoot: scan.packageRoot,
    entryInPackage: scan.entryInPackage,
    fileCount: scan.files.length,
    totalBytes: scan.totalBytes,
    skippedDirs: scan.skippedDirs,
    skippedSensitiveFiles: scan.skippedSensitiveFiles,
    runtimeHints,
    ...(detectedSetup ? { detectedSetup } : {}),
    hasCover: Boolean(cover),
    hasReadme: Boolean(scan.readmePath),
    hasCommand: Boolean(app.command?.trim()),
    capabilities: app.capabilities ? [...app.capabilities] : [],
    ...(commandCheck ? { commandCheck } : {}),
    ...(scriptPathWarnings.length > 0 ? { scriptPathWarnings } : {}),
    ...(scan.limitError ? { limitError: scan.limitError } : {})
  };
}

/** 打包并原子写出 `.catapp` 作品包。 */
export async function exportGalleryPackage(input: {
  app: GalleryApp;
  options: GalleryExportOptions;
  outputPath: string;
  thumbsDir: string;
  bundledDir?: string;
  minAppVersion?: string;
}): Promise<GalleryExportResult> {
  const { app, options, outputPath, thumbsDir, bundledDir, minAppVersion } = input;
  const slug = normalizeWorkSlug(options.slug);
  if (!slug) throw new Error("作品标识（slug）不合法：仅允许小写字母、数字、连字符、下划线和点，且以字母或数字开头");
  const version = normalizeWorkVersion(options.version);
  if (!version) throw new Error("版本号不合法：请使用 x.y.z 格式（如 1.0.0）");
  const title = options.title.trim();
  if (!title) throw new Error("作品标题不能为空");

  const scan = scanPackageSource(app, options.rootMode);
  if (scan.limitError) throw new Error(scan.limitError);

  const zip = new JSZip();
  const manifestFiles: GalleryWorkManifestFile[] = [];
  let totalBytes = 0;

  for (const file of scan.files) {
    const buf = readFileSync(file.absolutePath);
    if (buf.length > GALLERY_PACKAGE_MAX_FILE_BYTES) {
      throw new Error(`文件「${file.relativePath}」超过单文件大小上限`);
    }
    totalBytes += buf.length;
    if (totalBytes > GALLERY_PACKAGE_MAX_TOTAL_BYTES) {
      throw new Error("作品包总大小超过上限");
    }
    manifestFiles.push({
      path: file.relativePath,
      size: buf.length,
      sha256: sha256Hex(buf)
    });
    zip.file(`${GALLERY_PACKAGE_FILES_PREFIX}${file.relativePath}`, buf, { binary: true });
  }

  let coverName: string | undefined;
  const cover = resolveCoverAsset(app, thumbsDir, bundledDir);
  if (cover && cover.data.length <= GALLERY_PACKAGE_MAX_COVER_BYTES) {
    coverName = `cover${cover.ext}`;
    zip.file(coverName, cover.data, { binary: true });
  }

  if (scan.readmePath) {
    try {
      const readmeBuf = readFileSync(scan.readmePath);
      if (readmeBuf.length <= GALLERY_PACKAGE_MAX_README_BYTES) {
        zip.file(GALLERY_PACKAGE_README_FILE, readmeBuf, { binary: true });
      }
    } catch {
      // README 附带失败不阻断打包
    }
  }

  const tags = (options.tags ?? app.tags ?? []).map((item) => item.trim()).filter(Boolean).slice(0, 8);
  const description = options.description?.trim() || app.description?.trim() || undefined;
  const author = options.author?.trim() || undefined;

  // 便携化启动命令：显式传 options.command 时采用编辑值；否则自动去除/替换指向打包目录的本机路径。
  let exportedCommand: string | undefined;
  if (app.kind === "server" || app.kind === "panel") {
    if (options.command !== undefined) {
      exportedCommand = options.command.trim() || undefined;
    } else if (app.command?.trim()) {
      exportedCommand = sanitizeCommandForExport(app, scan)?.suggestedCommand || app.command.trim();
    }
    if (exportedCommand && options.allowLocalPaths !== true) {
      const issues = detectHardcodedLocalPaths(exportedCommand, {
        packageRoot: scan.packageRoot,
        workspaceRoot: app.workspace,
        ignoredDirs: PACKAGE_IGNORED_DIRS
      });
      if (issues.length > 0) {
        const previewPaths = issues.slice(0, 3).map((item) => item.path).join("、");
        throw new Error(
          `启动命令仍包含本机绝对路径或被排除目录（${previewPaths}），他人下载后将无法运行；请改用相对路径或 \${APP_DIR} 占位符后再打包`
        );
      }
    }
  }

  let exportedSetup: GalleryWorkSetup | undefined;
  if (app.kind === "server" || app.kind === "panel") {
    if (options.setup === null) {
      exportedSetup = undefined;
    } else if (options.setup !== undefined) {
      exportedSetup = normalizeGalleryWorkSetup(options.setup);
    } else if (app.package?.setup) {
      exportedSetup = normalizeGalleryWorkSetup(app.package.setup);
    }
    if (exportedSetup && options.allowLocalPaths !== true) {
      const setupIssues = detectHardcodedLocalPaths(exportedSetup.command, {
        packageRoot: scan.packageRoot,
        workspaceRoot: app.workspace,
        ignoredDirs: PACKAGE_IGNORED_DIRS
      });
      if (setupIssues.length > 0) {
        const previewPaths = setupIssues.slice(0, 3).map((item) => item.path).join("、");
        throw new Error(
          `依赖安装命令仍包含本机绝对路径或被排除目录（${previewPaths}），他人下载后将无法安装；请改用相对路径或 \${APP_DIR} 占位符后再打包`
        );
      }
    }
  }

  const runtimeHints = (options.runtimeHints ?? detectRuntimeHints(scan.packageRoot, exportedCommand)).map((item) => item.trim()).filter(Boolean).slice(0, 8);

  const manifest: GalleryWorkManifest = {
    schemaVersion: 1,
    slug,
    version,
    title: title.slice(0, 120),
    ...(description ? { description: description.slice(0, 2000) } : {}),
    ...(author ? { author: author.slice(0, 80) } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    kind: app.kind,
    entry: scan.entryInPackage,
    ...(coverName ? { cover: coverName } : {}),
    ...(app.kind === "panel" && app.panel ? { panel: app.panel } : {}),
    ...(app.kind === "panel" && app.capabilities && app.capabilities.length > 0 ? { capabilities: app.capabilities } : {}),
    ...((app.kind === "server" || app.kind === "panel") && (exportedCommand || app.url || app.runMode || runtimeHints.length > 0 || exportedSetup)
      ? {
          service: {
            ...(exportedCommand ? { command: exportedCommand } : {}),
            ...(app.url ? { url: app.url } : {}),
            ...(app.kind === "server" && app.runMode ? { runMode: app.runMode } : {}),
            ...(runtimeHints.length > 0 ? { runtimeHints } : {}),
            ...(exportedSetup ? { setup: exportedSetup } : {})
          }
        }
      : {}),
    ...(minAppVersion ? { minAppVersion } : {}),
    integrity: {
      totalBytes,
      files: manifestFiles
    }
  };

  // 导出前用同一解析器自验一次，确保写出去的包 100% 合法。
  parseWorkManifest(manifest);
  zip.file(GALLERY_MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);

  const archiveBuffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 }
  });

  mkdirSync(dirname(outputPath), { recursive: true });
  const tmpPath = `${outputPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, archiveBuffer);
    renameSync(tmpPath, outputPath);
  } catch (error) {
    try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw error;
  }

  return {
    ok: true,
    outputPath,
    slug,
    version,
    fileCount: manifestFiles.length,
    totalBytes,
    archiveBytes: archiveBuffer.length,
    sha256: sha256Hex(archiveBuffer)
  };
}

interface VerifiedPackageArchive {
  packageSha256: string;
  archiveBytes: number;
  manifest: GalleryWorkManifest;
  files: Map<string, Buffer>;
  cover?: { ext: string; mime: string; data: Buffer };
  readme?: string;
}

function isZipEntrySymlink(entry: JSZip.JSZipObject): boolean {
  const unix = (entry as unknown as { unixPermissions?: number | null }).unixPermissions;
  if (typeof unix !== "number") return false;
  return (unix & UNIX_TYPE_MASK) === UNIX_SYMLINK_MODE;
}

/** 读取并全量安全校验一个 `.catapp` 包（磁盘零改动）。 */
async function readAndVerifyArchive(packagePath: string): Promise<VerifiedPackageArchive> {
  if (!existsSync(packagePath)) throw new Error(`找不到作品包文件：${packagePath}`);
  const st = lstatSync(packagePath);
  if (!st.isFile()) throw new Error("所选路径不是有效文件");
  if (st.size <= 0) throw new Error("作品包文件为空");
  if (st.size > MAX_ARCHIVE_READ_BYTES) {
    throw new Error(`作品包归档体积过大（${formatMb(st.size)}），超过 ${formatMb(MAX_ARCHIVE_READ_BYTES)} 上限`);
  }

  const rawArchive = readFileSync(packagePath);
  const packageSha256 = sha256Hex(rawArchive);

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(rawArchive);
  } catch {
    throw new Error("无法解析作品包：文件不是有效的 .catapp（ZIP）归档或已损坏");
  }

  // 1. 拒绝归档中任意符号链接、路径穿越或非白名单条目，并收集所有 files/ 下的真实文件条目
  const archiveFileEntries = new Map<string, JSZip.JSZipObject>();
  for (const [rawName, entry] of Object.entries(zip.files)) {
    if (isZipEntrySymlink(entry)) {
      throw new Error(`作品包包含不安全的符号链接（${rawName}），已拒绝导入`);
    }
    const normalizedName = rawName.replaceAll("\\", "/");
    if (normalizedName.startsWith("/") || normalizedName.includes(":") || normalizedName.split("/").some((seg) => seg === "..")) {
      throw new Error(`作品包内包含不安全路径（${rawName}），已拒绝导入`);
    }
    if (entry.dir) continue;
    if (normalizedName.startsWith(GALLERY_PACKAGE_FILES_PREFIX)) {
      const inner = normalizedName.slice(GALLERY_PACKAGE_FILES_PREFIX.length);
      const safeInner = validatePackageRelativePath(inner);
      if (!safeInner) {
        throw new Error(`作品包内包含不安全路径（${rawName}），已拒绝导入`);
      }
      const key = safeInner.toLowerCase();
      if (archiveFileEntries.has(key)) {
        throw new Error(`作品包内包含大小写冲突的重复路径：${safeInner}`);
      }
      archiveFileEntries.set(key, entry);
    } else if (
      normalizedName !== GALLERY_MANIFEST_FILE &&
      normalizedName !== GALLERY_PACKAGE_README_FILE &&
      !/^cover\.(?:png|jpe?g|webp|svg)$/iu.test(normalizedName)
    ) {
      throw new Error(`作品包内包含不安全路径或未允许的根级条目（${rawName}），已拒绝导入`);
    }
  }

  // 2. 读取并校验 pidesktop-work.json
  const manifestEntry = zip.file(GALLERY_MANIFEST_FILE);
  if (!manifestEntry || manifestEntry.dir) {
    throw new Error(`作品包缺少必需的清单文件（${GALLERY_MANIFEST_FILE}）`);
  }
  const manifestBuf = await manifestEntry.async("nodebuffer");
  if (manifestBuf.length > 2 * 1024 * 1024) {
    throw new Error("作品包清单文件过大");
  }
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(manifestBuf.toString("utf8")) as unknown;
  } catch {
    throw new Error(`作品包清单（${GALLERY_MANIFEST_FILE}）不是合法的 JSON`);
  }
  const manifest = parseWorkManifest(rawManifest);

  // 3. 禁止夹带未在 integrity.files 登记的多余文件
  if (archiveFileEntries.size !== manifest.integrity.files.length) {
    throw new Error(`作品包文件数量与清单不一致（归档 ${archiveFileEntries.size} 个，清单 ${manifest.integrity.files.length} 个），文件可能被篡改`);
  }

  // 4. 逐文件解压并实时累计体积（防 Zip Bomb）+ 核对 size 与 sha256
  const files = new Map<string, Buffer>();
  let actualTotalBytes = 0;
  for (const spec of manifest.integrity.files) {
    const entry = archiveFileEntries.get(spec.path.toLowerCase());
    if (!entry) {
      throw new Error(`作品包缺少清单中声明的文件：${spec.path}`);
    }
    const buf = await entry.async("nodebuffer");
    if (buf.length > GALLERY_PACKAGE_MAX_FILE_BYTES) {
      throw new Error(`文件「${spec.path}」解压后超过单文件大小上限，已中止`);
    }
    actualTotalBytes += buf.length;
    if (actualTotalBytes > GALLERY_PACKAGE_MAX_TOTAL_BYTES) {
      throw new Error("作品包解压后总大小超过上限（疑似压缩炸弹），已中止");
    }
    if (buf.length !== spec.size) {
      throw new Error(`文件「${spec.path}」体积校验失败（期望 ${spec.size} B，实际 ${buf.length} B）`);
    }
    const digest = sha256Hex(buf);
    if (digest !== spec.sha256) {
      throw new Error(`文件「${spec.path}」完整性校验（sha256）失败，作品包可能已损坏或被篡改`);
    }
    files.set(spec.path, buf);
  }

  // 5. 可选封面
  let cover: { ext: string; mime: string; data: Buffer } | undefined;
  if (manifest.cover) {
    const coverEntry = zip.file(manifest.cover);
    if (coverEntry && !coverEntry.dir) {
      const coverBuf = await coverEntry.async("nodebuffer");
      if (coverBuf.length <= GALLERY_PACKAGE_MAX_COVER_BYTES) {
        const ext = extname(manifest.cover).toLowerCase();
        const mime = GALLERY_COVER_MIME[ext];
        if (mime) cover = { ext, mime, data: coverBuf };
      }
    }
  }

  // 6. 可选 README.md
  let readme: string | undefined;
  const readmeEntry = zip.file(GALLERY_PACKAGE_README_FILE);
  if (readmeEntry && !readmeEntry.dir) {
    const readmeBuf = await readmeEntry.async("nodebuffer");
    if (readmeBuf.length <= GALLERY_PACKAGE_MAX_README_BYTES) {
      const text = readmeBuf.toString("utf8").trim();
      if (text) readme = text;
    }
  }

  return {
    packageSha256,
    archiveBytes: rawArchive.length,
    manifest,
    files,
    ...(cover ? { cover } : {}),
    ...(readme ? { readme } : {})
  };
}

/** 只读预检 `.catapp`（磁盘零改动），返回安全确认弹窗所需的全部预览信息。 */
export async function inspectGalleryPackage(input: {
  packagePath: string;
  existingApps: readonly GalleryApp[];
  marketBaseUrl?: string;
}): Promise<GalleryImportInspectResult> {
  const verified = await readAndVerifyArchive(input.packagePath);
  const securityLevel = classifyPackageSecurity(verified.manifest);
  const conflict = findPackageConflict(input.existingApps, verified.manifest.slug, input.marketBaseUrl);
  const rawCommand = verified.manifest.service?.command?.trim();
  const commandIssues = rawCommand ? detectHardcodedLocalPaths(rawCommand, { ignoredDirs: PACKAGE_IGNORED_DIRS }) : [];
  const repairedCommand = commandIssues.length > 0
    ? suggestRepairedImportCommand(rawCommand, verified.manifest.integrity.files.map((item) => item.path))
    : undefined;
  const rawSetupCommand = verified.manifest.service?.setup?.command?.trim();
  const setupIssues = rawSetupCommand ? detectHardcodedLocalPaths(rawSetupCommand, { ignoredDirs: PACKAGE_IGNORED_DIRS }) : [];
  return {
    packagePath: input.packagePath,
    packageSha256: verified.packageSha256,
    archiveBytes: verified.archiveBytes,
    manifest: verified.manifest,
    fileCount: verified.files.size,
    totalBytes: verified.manifest.integrity.totalBytes,
    ...(verified.cover ? { coverDataUrl: `data:${verified.cover.mime};base64,${verified.cover.data.toString("base64")}` } : {}),
    ...(verified.readme ? { readme: verified.readme } : {}),
    securityLevel,
    ...(conflict ? { conflict } : {}),
    ...(commandIssues.length > 0 ? { commandIssues } : {}),
    ...(repairedCommand ? { repairedCommand } : {}),
    ...(setupIssues.length > 0 ? { setupIssues } : {})
  };
}

/** 原子导入 `.catapp` 到 `<agentDir>/pidesktop-gallery/apps/<appId>/` 并生成新的 GalleryApp 条目。 */
export async function commitGalleryPackageImport(input: {
  options: GalleryImportCommitOptions;
  existingApps: readonly GalleryApp[];
  appsDir: string;
  thumbsDir: string;
  now?: number;
  runSetup?: (args: { appDir: string; setup: GalleryWorkSetup }) => Promise<GallerySetupRunOutcome>;
}): Promise<GalleryImportCommitResult> {
  const { options, existingApps, appsDir, thumbsDir, runSetup } = input;
  const now = input.now ?? Date.now();

  // 始终从文件重新完整校验，不信任前端状态。
  const verified = await readAndVerifyArchive(options.packagePath);
  const { manifest } = verified;

  // 高危命令门禁：含 command 必须经用户显式确认。
  if (manifest.service?.command?.trim() && options.trustCommand !== true) {
    throw new Error("该作品包含本地启动命令，必须在导入确认弹窗中显式信任该命令后才能安装");
  }

  const declaredSetup = manifest.service?.setup;
  const effectiveSetup: GalleryWorkSetup | undefined = declaredSetup
    ? {
        ...declaredSetup,
        command: options.setupCommandOverride?.trim() || declaredSetup.command
      }
    : undefined;

  // 依赖安装门禁：含 setup 且未选择跳过时，必须显式信任依赖安装命令。
  if (effectiveSetup && options.skipSetup !== true && options.trustSetup !== true) {
    throw new Error("该作品包含安装期依赖安装命令，必须在导入确认弹窗中显式信任该命令（或选择跳过依赖安装）后才能导入");
  }

  // 面板能力最小权限裁剪：只允许授予 manifest 已声明的能力子集。
  let grantedCapabilities: GalleryCapability[] | undefined;
  if (manifest.kind === "panel" && manifest.capabilities && manifest.capabilities.length > 0) {
    if (options.approvedCapabilities !== undefined) {
      const normalizedApproved = normalizeGalleryCapabilities(options.approvedCapabilities) ?? [];
      const declared = new Set(manifest.capabilities);
      const filtered = normalizedApproved.filter((cap) => declared.has(cap));
      grantedCapabilities = filtered.length > 0 ? filtered : undefined;
    } else {
      grantedCapabilities = [...manifest.capabilities];
    }
  }

  // 判定是「覆盖升级（复用原 appId，保留面板数据）」还是「新安装/新副本」。
  const conflictMode = options.conflictMode ?? "upgrade";
  let existingTarget: GalleryApp | undefined;
  if (conflictMode === "upgrade") {
    const candidate = options.targetAppId
      ? existingApps.find((app) => app.id === options.targetAppId && isManagedGalleryApp(app))
      : existingApps.find((app) => isManagedGalleryApp(app) && app.package?.slug.toLowerCase() === manifest.slug.toLowerCase());
    if (candidate) {
      if (candidate.kind !== manifest.kind) {
        throw new Error(`已有同名作品「${candidate.title}」的类型为 ${candidate.kind}，与新包类型 ${manifest.kind} 不同，无法直接覆盖升级；请选择「作为新副本导入」`);
      }
      existingTarget = candidate;
    }
  }

  const appId = existingTarget?.id ?? createGalleryAppId();
  const targetDir = galleryManagedAppDirFor(appsDir, appId);
  if (!targetDir) throw new Error(`生成的托管目录标识非法：${appId}`);

  mkdirSync(appsDir, { recursive: true });
  const tempDir = join(appsDir, `${appId}.tmp-${process.pid}-${now}`);
  let backupDir: string | undefined;
  let movedToTarget = false;
  let setupStatus: GallerySetupStatus | undefined;
  let setupLog: string | undefined;

  try {
    mkdirSync(tempDir, { recursive: true });
    const realTempRoot = realpathSync(tempDir);
    for (const [relPath, data] of verified.files.entries()) {
      const dest = resolve(realTempRoot, ...relPath.split("/"));
      if (!isInsideRoot(realTempRoot, dest)) {
        throw new Error(`落盘路径越界：${relPath}`);
      }
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data);
    }

    // 覆盖旧安装前先备份旧目录，确保 rename 或后续依赖安装失败时可完整回滚。
    if (existsSync(targetDir)) {
      backupDir = join(appsDir, `${appId}.bak-${now}`);
      renameSync(targetDir, backupDir);
    }
    renameSync(tempDir, targetDir);
    movedToTarget = true;

    // 在最终托管目录执行依赖安装（Python .venv 路径绑定在最终目录，避免 rename 后路径失效）。
    if (effectiveSetup) {
      if (options.skipSetup === true) {
        setupStatus = "skipped";
      } else if (runSetup) {
        const setupOutcome = await runSetup({ appDir: targetDir, setup: effectiveSetup });
        setupLog = setupOutcome.logTail;
        if (!setupOutcome.ok) {
          throw new GalleryPackageSetupError(
            setupOutcome.error || "依赖安装失败",
            setupOutcome.logTail,
            setupOutcome.cancelled,
            setupOutcome.timedOut
          );
        }
        setupStatus = "ok";
      }
    }
  } catch (error) {
    try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    if (movedToTarget) {
      try { rmSync(targetDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    if (backupDir && existsSync(backupDir) && !existsSync(targetDir)) {
      try { renameSync(backupDir, targetDir); } catch { /* ignore */ }
    }
    throw error;
  }

  // 写入随包封面（有封面则写盘；无封面则不覆盖或降级为类型图标）
  let thumbName = existingTarget?.thumb;
  let coverSource = existingTarget?.coverSource;
  if (verified.cover) {
    thumbName = `gallery-${appId}-${now}${verified.cover.ext}`;
    writeGalleryThumb(thumbsDir, thumbName, verified.cover.data);
    coverSource = "custom";
  }

  const source: "imported" | "market" = options.source === "market" ? "market" : "imported";
  const resolvedCommand = manifest.service?.command
    ? (options.commandOverride?.trim() || manifest.service.command)
    : undefined;
  const app: GalleryApp = {
    id: appId,
    title: manifest.title,
    ...(manifest.description ? { description: manifest.description } : {}),
    kind: manifest.kind,
    workspace: targetDir,
    entry: manifest.entry,
    ...(resolvedCommand ? { command: resolvedCommand } : {}),
    ...(manifest.service?.url ? { url: manifest.service.url } : {}),
    ...(manifest.kind === "server" && manifest.service?.runMode === "background" ? { runMode: "background" } : {}),
    ...(manifest.kind === "panel" && manifest.panel ? { panel: manifest.panel } : {}),
    ...(manifest.kind === "panel" && grantedCapabilities ? { capabilities: grantedCapabilities } : {}),
    ...(manifest.kind === "panel" && existingTarget?.aiModel ? { aiModel: existingTarget.aiModel } : {}),
    ...(manifest.kind === "panel" && existingTarget?.aiThinkingLevel ? { aiThinkingLevel: existingTarget.aiThinkingLevel } : {}),
    ...(thumbName ? { thumb: thumbName } : {}),
    ...(thumbName && coverSource ? { coverSource } : {}),
    ...(manifest.tags && manifest.tags.length > 0 ? { tags: manifest.tags } : {}),
    createdAt: existingTarget?.createdAt ?? now,
    updatedAt: now,
    ...(existingTarget?.lastRunAt !== undefined ? { lastRunAt: existingTarget.lastRunAt } : {}),
    ...(existingTarget?.order !== undefined ? { order: existingTarget.order } : {}),
    source,
    package: {
      slug: manifest.slug,
      version: manifest.version,
      ...(manifest.author ? { author: manifest.author } : {}),
      ...(source === "market" && options.marketBaseUrl ? { marketBaseUrl: options.marketBaseUrl.replace(/\/+$/u, "") } : {}),
      sha256: verified.packageSha256,
      installedAt: now,
      ...(effectiveSetup ? { setup: effectiveSetup } : {}),
      ...(setupStatus ? { setupStatus } : {})
    }
  };

  return {
    app,
    upgraded: Boolean(existingTarget),
    ...(backupDir ? { backupDir } : {}),
    ...(setupStatus ? { setupStatus } : {}),
    ...(setupLog ? { setupLog } : {})
  };
}

/**
 * 将托管作品（或内置随包作品）派生复制到用户选定的工作目录，生成一条独立的 `local` 作品，
 * 方便用户用 AI 继续二次开发并重新打包分享，同时不影响已安装的原版与市场更新。
 */
export function forkGalleryAppToDir(input: {
  sourceApp: GalleryApp;
  targetParentDir: string;
  thumbsDir: string;
  bundledDir?: string;
  now?: number;
}): GalleryForkResult {
  const { sourceApp, targetParentDir, thumbsDir, bundledDir } = input;
  const now = input.now ?? Date.now();
  if (!existsSync(sourceApp.workspace)) {
    throw new Error(`源作品目录不存在：${sourceApp.workspace}`);
  }
  if (!existsSync(targetParentDir) || !statSync(targetParentDir).isDirectory()) {
    throw new Error(`目标目录不存在：${targetParentDir}`);
  }

  const baseSlug = sourceApp.package?.slug ?? suggestWorkSlug(sourceApp.title, sourceApp.id);
  let targetDir = join(targetParentDir, baseSlug);
  let suffix = 1;
  while (existsSync(targetDir)) {
    suffix += 1;
    targetDir = join(targetParentDir, `${baseSlug}-${suffix}`);
    if (suffix > 99) throw new Error(`目标目录下已有过多同名文件夹（${baseSlug}），请换一个目录`);
  }

  const realSource = realpathSync(sourceApp.workspace);
  const realParent = realpathSync(targetParentDir);
  if (isInsideRoot(realSource, realParent)) {
    throw new Error("不能派生到源作品目录自身内部，请选择其他文件夹");
  }

  cpSync(realSource, targetDir, { recursive: true, dereference: false });

  const newId = createGalleryAppId();
  let thumbName: string | undefined;
  let coverSource = sourceApp.coverSource;
  const cover = resolveCoverAsset(sourceApp, thumbsDir, bundledDir);
  if (cover) {
    thumbName = `gallery-${newId}-${now}${cover.ext}`;
    writeGalleryThumb(thumbsDir, thumbName, cover.data);
    coverSource = "custom";
  }

  const forked: GalleryApp = {
    id: newId,
    title: `${sourceApp.title}（副本）`,
    ...(sourceApp.description ? { description: sourceApp.description } : {}),
    kind: sourceApp.kind,
    workspace: targetDir,
    entry: sourceApp.entry,
    ...(sourceApp.command ? { command: sourceApp.command } : {}),
    ...(sourceApp.url ? { url: sourceApp.url } : {}),
    ...(sourceApp.runMode ? { runMode: sourceApp.runMode } : {}),
    ...(sourceApp.panel ? { panel: sourceApp.panel } : {}),
    ...(sourceApp.capabilities ? { capabilities: [...sourceApp.capabilities] } : {}),
    ...(thumbName ? { thumb: thumbName } : {}),
    ...(thumbName && coverSource ? { coverSource } : {}),
    ...(sourceApp.tags ? { tags: [...sourceApp.tags] } : {}),
    createdAt: now,
    updatedAt: now
  };

  return { app: forked, targetDir };
}
