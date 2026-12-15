import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  parseRuntimePackManifest,
  type RuntimeEnvironmentStatus,
  type RuntimePackManifest,
  type RuntimePackRuntimeBridge,
  type RuntimePackSourceKind,
  type RuntimeToolProbe
} from "../shared/intranet-update.js";
import { computeFileSha256 } from "./pkgstore-client.js";

const execFileAsync = promisify(execFile);

const CURRENT_POINTER_FILE = "current.json";
const VERSIONS_DIR_NAME = "versions";
const MANIFEST_FILE = "manifest.json";
const PROBE_TIMEOUT_MS = 3_500;
const TAR_EXTRACT_TIMEOUT_MS = 180_000;

export interface ActiveRuntimePointer {
  schemaVersion: 1;
  active: string;
  packVersion: string;
  installedAt: string;
}

export interface ResolvedRuntimePack {
  sourceKind: RuntimePackSourceKind;
  installRoot: string;
  activeDir?: string;
  activeVersion?: string;
  installedAt?: string;
  manifest?: RuntimePackManifest;
}

export interface AppliedRuntimeEnvRecord {
  injectedPaths: string[];
  injectedEnvKeys: string[];
}

export interface CommandRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type ProbeCommandRunner = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<CommandRunResult>;

/** 计算运行时扩展包的默认托管根目录（Windows 用 %LOCALAPPDATA% 避开漫游同步）。 */
export function defaultRuntimeInstallRoot(options: {
  userDataDir: string;
  customDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}): string {
  const custom = options.customDir?.trim();
  if (custom) return resolve(custom);
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform === "win32" && env.LOCALAPPDATA?.trim()) {
    return join(resolve(env.LOCALAPPDATA.trim()), "ChatAnyTime", "runtime");
  }
  return join(resolve(options.userDataDir), "runtime");
}

function isStrictlyInside(parentDir: string, candidatePath: string): boolean {
  const root = resolve(parentDir);
  const target = resolve(candidatePath);
  const rel = relative(root, target);
  if (!rel) return true;
  return !rel.startsWith("..") && !isAbsolute(rel);
}

function readManifestFromDir(
  dir: string,
  expected?: { platform?: NodeJS.Platform; arch?: string }
): RuntimePackManifest | undefined {
  const manifestPath = join(dir, MANIFEST_FILE);
  if (!existsSync(manifestPath)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    const parsed = parseRuntimePackManifest(raw, expected);
    return parsed.ok ? parsed.manifest : undefined;
  } catch {
    return undefined;
  }
}

function readCurrentPointer(installRoot: string): ActiveRuntimePointer | undefined {
  const pointerPath = join(installRoot, CURRENT_POINTER_FILE);
  if (!existsSync(pointerPath)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(pointerPath, "utf8")) as Partial<ActiveRuntimePointer>;
    if (raw.schemaVersion !== 1 || typeof raw.active !== "string" || !raw.active.trim()) return undefined;
    if (raw.active.includes("/") || raw.active.includes("\\") || raw.active.includes("..")) return undefined;
    return {
      schemaVersion: 1,
      active: raw.active.trim(),
      packVersion: typeof raw.packVersion === "string" ? raw.packVersion.trim() : raw.active.trim(),
      installedAt: typeof raw.installedAt === "string" ? raw.installedAt : ""
    };
  } catch {
    return undefined;
  }
}

/**
 * 解析当前生效的运行时扩展包目录。
 * 优先级：环境变量 `CHATANYTIME_RUNTIME_DIR` > 随包内置 `<resourcesPath>/runtime` > 用户托管目录 `current.json`。
 */
export function resolveActiveRuntimePack(options: {
  userDataDir: string;
  customDir?: string;
  resourcesPath?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
}): ResolvedRuntimePack {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const installRoot = defaultRuntimeInstallRoot({
    userDataDir: options.userDataDir,
    customDir: options.customDir,
    platform,
    env
  });

  // 1. 环境变量覆盖（适合 IT 集中预置）
  const envDir = env.CHATANYTIME_RUNTIME_DIR?.trim();
  if (envDir && existsSync(envDir)) {
    const resolvedDir = resolve(envDir);
    const manifest = readManifestFromDir(resolvedDir, { platform, arch });
    if (manifest) {
      return {
        sourceKind: "env-override",
        installRoot,
        activeDir: resolvedDir,
        activeVersion: manifest.packVersion,
        manifest
      };
    }
  }

  // 2. 安装目录内置 resources/runtime（兼容形态 A 一体包）
  if (options.resourcesPath) {
    const bundledDir = join(resolve(options.resourcesPath), "runtime");
    if (existsSync(bundledDir)) {
      const manifest = readManifestFromDir(bundledDir, { platform, arch });
      if (manifest) {
        return {
          sourceKind: "bundled",
          installRoot,
          activeDir: bundledDir,
          activeVersion: manifest.packVersion,
          manifest
        };
      }
    }
  }

  // 3. 独立扩展包托管目录（形态 B）
  const pointer = readCurrentPointer(installRoot);
  if (pointer) {
    const versionDir = join(installRoot, VERSIONS_DIR_NAME, pointer.active);
    if (existsSync(versionDir)) {
      const manifest = readManifestFromDir(versionDir, { platform, arch });
      if (manifest) {
        return {
          sourceKind: "managed",
          installRoot,
          activeDir: versionDir,
          activeVersion: manifest.packVersion,
          installedAt: pointer.installedAt || undefined,
          manifest
        };
      }
    }
  }

  return { sourceKind: "none", installRoot };
}

/** 将激活中的扩展包编译为可下发给主进程 / utility 进程的环境变量补丁与定向兜底路径。 */
export function buildRuntimePackBridge(resolved: ResolvedRuntimePack): RuntimePackRuntimeBridge {
  if (!resolved.activeDir || !resolved.manifest) {
    return { pathEntries: [], extraEnv: {} };
  }
  const root = resolved.activeDir;
  const { components } = resolved.manifest;
  const pathEntries: string[] = [];
  const seen = new Set<string>();

  const pushPath = (relPath: string): void => {
    const full = resolve(root, relPath);
    if (!isStrictlyInside(root, full) || !existsSync(full)) return;
    const key = process.platform === "win32" ? full.toLowerCase() : full;
    if (seen.has(key)) return;
    seen.add(key);
    pathEntries.push(full);
  };

  for (const spec of [components.git, components.python, components.node]) {
    if (!spec) continue;
    for (const relPath of spec.pathEntries) pushPath(relPath);
  }

  let fallbackBashPath: string | undefined;
  if (components.git?.bash) {
    const candidate = resolve(root, components.git.bash);
    if (isStrictlyInside(root, candidate) && existsSync(candidate)) {
      fallbackBashPath = candidate;
    }
  }

  let bundledPythonPath: string | undefined;
  if (components.python?.executable) {
    const candidate = resolve(root, components.python.executable);
    if (isStrictlyInside(root, candidate) && existsSync(candidate)) {
      bundledPythonPath = candidate;
    }
  }

  const extraEnv: Record<string, string> = {};
  const caBundle = resolve(root, "git", "mingw64", "etc", "ssl", "certs", "ca-bundle.crt");
  if (isStrictlyInside(root, caBundle) && existsSync(caBundle)) {
    extraEnv.GIT_SSL_CAINFO = caBundle;
  }

  return {
    activeVersion: resolved.activeVersion,
    pathEntries,
    extraEnv,
    ...(fallbackBashPath ? { fallbackBashPath } : {}),
    ...(bundledPythonPath ? { bundledPythonPath } : {})
  };
}

function findPathEnvKey(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform !== "win32") return "PATH";
  return Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
}

function normalizePathCompareKey(entry: string, platform: NodeJS.Platform): string {
  const cleaned = entry.trim().replace(/^"+|"+$/gu, "").replace(/[\\/]+$/u, "");
  return platform === "win32" ? cleaned.toLowerCase() : cleaned;
}

/**
 * 将运行时扩展包补丁合入目标 `env`（原地更新）：
 * - 先剥离上一次由我们注入的旧版本目录（支持热切换/卸载）；
 * - 再把新目录**追加到 PATH 末尾**（用户本机已装的 Git/Python/Node 永远优先）；
 * - `extraEnv` 仅在用户未显式配置该键（或该键由我们上次注入）时写入。
 */
export function applyRuntimeBridgeToEnv(
  targetEnv: NodeJS.ProcessEnv,
  bridge: RuntimePackRuntimeBridge,
  previous?: AppliedRuntimeEnvRecord,
  platform: NodeJS.Platform = process.platform
): AppliedRuntimeEnvRecord {
  const pathKey = findPathEnvKey(targetEnv, platform);
  const prevPathKeys = new Set((previous?.injectedPaths ?? []).map((item) => normalizePathCompareKey(item, platform)));
  const currentEntries = (targetEnv[pathKey] ?? "")
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && !prevPathKeys.has(normalizePathCompareKey(entry, platform)));

  const existingKeys = new Set(currentEntries.map((entry) => normalizePathCompareKey(entry, platform)));
  const injectedPaths: string[] = [];

  for (const entry of bridge.pathEntries) {
    const key = normalizePathCompareKey(entry, platform);
    if (!key || existingKeys.has(key)) continue;
    existingKeys.add(key);
    currentEntries.push(entry);
    injectedPaths.push(entry);
  }

  targetEnv[pathKey] = currentEntries.join(delimiter);

  const prevEnvKeys = new Set(previous?.injectedEnvKeys ?? []);
  for (const key of prevEnvKeys) {
    if (!(key in bridge.extraEnv)) {
      delete targetEnv[key];
    }
  }
  const injectedEnvKeys: string[] = [];
  for (const [key, value] of Object.entries(bridge.extraEnv)) {
    if (targetEnv[key] === undefined || targetEnv[key] === "" || prevEnvKeys.has(key)) {
      targetEnv[key] = value;
      injectedEnvKeys.push(key);
    }
  }

  return { injectedPaths, injectedEnvKeys };
}

let activeFallbackBashPath: string | undefined;

/** 设置（或清空）utility 进程内用于 bash 工具兜底的扩展包 bash.exe 路径。 */
export function setRuntimeFallbackBashPath(bashPath: string | undefined): void {
  const trimmed = bashPath?.trim();
  activeFallbackBashPath = trimmed && existsSync(trimmed) ? trimmed : undefined;
}

/**
 * 解析 bash 工具的有效 `shellPath`：
 *  1. 用户显式配置了 `shellPath` → 始终尊重用户配置；
 *  2. 本机已安装系统级 Git Bash（Program Files / Program Files (x86)）→ 返回 undefined 让 Pi SDK 按默认方式走系统 Git Bash；
 *  3. 本机未装系统 Git Bash，且已启用运行时扩展包 → 返回扩展包 `bash.exe`（避免 Pi SDK 命中残缺的 System32 WSL stub 或抛 No bash shell found）。
 */
export function resolveEffectiveShellPath(
  explicitShellPath: string | undefined,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; fallbackBashPath?: string } = {}
): string | undefined {
  if (explicitShellPath?.trim()) return explicitShellPath;
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return undefined;
  const fallback = options.fallbackBashPath ?? activeFallbackBashPath;
  if (!fallback || !existsSync(fallback)) return undefined;
  const env = options.env ?? process.env;
  const systemGitBashCandidates = [
    env.ProgramFiles ? join(env.ProgramFiles, "Git", "bin", "bash.exe") : undefined,
    env["ProgramFiles(x86)"] ? join(env["ProgramFiles(x86)"], "Git", "bin", "bash.exe") : undefined
  ].filter((p): p is string => Boolean(p));
  for (const candidate of systemGitBashCandidates) {
    if (existsSync(candidate)) return undefined;
  }
  // 再检查 PATH 中是否有非扩展包、非 System32/WindowsApps WSL stub 的 git/bash
  const pathKey = findPathEnvKey(env, platform);
  const dirs = (env[pathKey] ?? "").split(delimiter).map((d) => d.trim().replace(/^"+|"+$/gu, "")).filter(Boolean);
  const fallbackNorm = normalizePathCompareKey(resolve(fallback), platform);
  for (const dir of dirs) {
    const lowerDir = dir.toLowerCase();
    if (lowerDir.includes("\\system32") || lowerDir.includes("\\sysnative") || lowerDir.includes("\\windowsapps")) continue;
    const candidateBash = join(dir, "bash.exe");
    if (existsSync(candidateBash)) {
      if (normalizePathCompareKey(resolve(candidateBash), platform) === fallbackNorm) continue;
      return undefined;
    }
    const candidateGit = join(dir, "git.exe");
    if (existsSync(candidateGit)) {
      const siblingBash = resolve(dir, "..", "bin", "bash.exe");
      if (existsSync(siblingBash) && normalizePathCompareKey(siblingBash, platform) !== fallbackNorm) {
        return undefined;
      }
    }
  }
  return fallback;
}

/** 校验 ZIP 条目清单：拦截任何绝对路径、Windows 盘符、NUL 字符或 `..` 路径穿越。 */
export function validateZipEntriesSafe(entries: readonly string[]): { ok: true } | { ok: false; error: string } {
  for (const raw of entries) {
    const entry = raw.trim();
    if (!entry) continue;
    if (entry.includes("\0")) {
      return { ok: false, error: `压缩包内含非法 NUL 字符路径：${entry}` };
    }
    if (entry.startsWith("/") || entry.startsWith("\\") || /^[A-Za-z]:/u.test(entry)) {
      return { ok: false, error: `压缩包内含绝对路径条目，拒绝解压：${entry}` };
    }
    const segments = entry.split(/[\\/]+/u).filter(Boolean);
    if (segments.some((seg) => seg === "..")) {
      return { ok: false, error: `压缩包内含目录穿越条目（..），拒绝解压：${entry}` };
    }
  }
  return { ok: true };
}

function resolveTarExecutable(platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const builtInTar = join(sysRoot, "System32", "tar.exe");
    if (existsSync(builtInTar)) return builtInTar;
  }
  return "tar";
}

/**
 * 将 `tar -tf`（纯路径）与 `tar -tvf`（含首字符文件类型位，与语言/区域无关）配对解析，
 * 精确识别压缩包内的符号链接条目，规避中文 Windows 下 `tar -tvf` 本地化日期导致列切分错乱。
 */
export function parseTarSymlinkEntries(
  plainOutput: string,
  verboseOutput: string
): { entries: string[]; symlinks: string[] } {
  const entries = plainOutput
    .split(/\r?\n/u)
    .map((line) => line.replace(/\r$/u, ""))
    .filter((line) => line.length > 0);
  const verboseLines = verboseOutput
    .split(/\r?\n/u)
    .map((line) => line.replace(/\r$/u, ""))
    .filter((line) => line.length > 0);

  const symlinks: string[] = [];
  const seen = new Set<string>();
  const pushSymlink = (entry: string): void => {
    if (!entry || seen.has(entry)) return;
    seen.add(entry);
    symlinks.push(entry);
  };

  if (verboseLines.length === entries.length) {
    for (let i = 0; i < entries.length; i += 1) {
      if (verboseLines[i]!.startsWith("l")) {
        pushSymlink(entries[i]!);
      }
    }
    return { entries, symlinks };
  }

  // 防御性回退：若行数偶发不一致，按 " <entry> -> " 匹配最长候选路径
  const sortedEntries = [...entries].sort((a, b) => b.length - a.length);
  for (const line of verboseLines) {
    if (!line.startsWith("l")) continue;
    const arrowIdx = line.indexOf(" -> ");
    const head = arrowIdx >= 0 ? line.slice(0, arrowIdx) : line;
    const matched = sortedEntries.find((entry) => head.endsWith(` ${entry}`));
    if (matched) pushSymlink(matched);
  }
  return { entries, symlinks };
}

/**
 * 将待跳过的压缩包条目路径转为 libarchive/bsdtar `-X` 根锚定排除规则（`^...$`），
 * 转义 glob 通配符，防止误伤其他目录下的同名文件。
 */
export function buildBsdtarExcludePatterns(entries: readonly string[]): string[] {
  const patterns: string[] = [];
  const seen = new Set<string>();
  const add = (rawPath: string): void => {
    const normalized = rawPath.replace(/\\/gu, "/").replace(/\/+$/u, "");
    if (!normalized) return;
    const escaped = normalized.replace(/([*?[])/gu, "[$1]");
    const anchored = `^${escaped}$`;
    if (!seen.has(anchored)) {
      seen.add(anchored);
      patterns.push(anchored);
    }
  };
  for (const entry of entries) {
    const normalized = entry.replace(/\\/gu, "/").replace(/\/+$/u, "");
    if (!normalized) continue;
    add(normalized);
    if (normalized.startsWith("./")) {
      add(normalized.slice(2));
    }
  }
  return patterns;
}

async function defaultInspectZip(
  zipPath: string,
  platform: NodeJS.Platform
): Promise<{ entries: string[]; symlinks: string[] }> {
  const tarExe = resolveTarExecutable(platform);
  const execOpts = {
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true
  };
  if (platform === "win32") {
    const [plainRes, verboseRes] = await Promise.all([
      execFileAsync(tarExe, ["-tf", zipPath], execOpts),
      execFileAsync(tarExe, ["-tvf", zipPath], execOpts)
    ]);
    return parseTarSymlinkEntries(plainRes.stdout, verboseRes.stdout);
  }
  const { stdout } = await execFileAsync(tarExe, ["-tf", zipPath], execOpts);
  const entries = stdout
    .split(/\r?\n/u)
    .map((line) => line.replace(/\r$/u, ""))
    .filter((line) => line.length > 0);
  return { entries, symlinks: [] };
}

async function defaultExtractZip(
  zipPath: string,
  destDir: string,
  platform: NodeJS.Platform,
  excludeEntries: readonly string[] = []
): Promise<void> {
  const tarExe = resolveTarExecutable(platform);
  const args = ["-xf", zipPath, "-C", destDir];
  let excludeFile: string | undefined;
  if (platform === "win32" && excludeEntries.length > 0) {
    const patterns = buildBsdtarExcludePatterns(excludeEntries);
    if (patterns.length > 0) {
      excludeFile = `${destDir}.exclude.txt`;
      writeFileSync(excludeFile, `${patterns.join("\n")}\n`, "utf8");
      args.push("-X", excludeFile);
    }
  }
  try {
    await execFileAsync(tarExe, args, {
      timeout: TAR_EXTRACT_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true
    });
  } finally {
    if (excludeFile) {
      try {
        rmSync(excludeFile, { force: true });
      } catch {
        // ignore
      }
    }
  }
}

function locateExtractedRoot(stagingDir: string): string | undefined {
  if (existsSync(join(stagingDir, MANIFEST_FILE))) return stagingDir;
  const entries = readdirSync(stagingDir, { withFileTypes: true }).filter((e) => !e.name.startsWith("__MACOSX"));
  if (entries.length === 1 && entries[0]!.isDirectory()) {
    const nested = join(stagingDir, entries[0]!.name);
    if (existsSync(join(nested, MANIFEST_FILE))) return nested;
  }
  return undefined;
}

function sanitizeVersionDirName(version: string): string {
  const cleaned = version.trim().replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 64);
  return cleaned || "pack";
}

export interface InstallRuntimePackResult {
  activeDir: string;
  manifest: RuntimePackManifest;
  installedAt: string;
}

/**
 * 从本地 `.zip` 安全安装运行时扩展包：
 * 1. 可选 SHA256 强校验；
 * 2. `tar -tf` 预检防 Zip Slip；
 * 3. 流式解压到 `staging-*` 临时目录；
 * 4. 校验 `manifest.json` 平台/架构以及所有声明目录/可执行文件存在且未逃逸；
 * 5. 原子移入 `versions/<version>` 并更新 `current.json`（不覆盖正在运行的旧版，规避 Windows EBUSY）。
 */
export async function installRuntimePackFromZip(options: {
  zipPath: string;
  installRoot: string;
  expectedSha256?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  onPhase?: (phase: "verifying" | "extracting", detail: string) => void;
  listZipEntries?: (zipPath: string) => Promise<string[]>;
  extractZip?: (zipPath: string, destDir: string) => Promise<void>;
}): Promise<InstallRuntimePackResult> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const zipPath = resolve(options.zipPath);

  if (!existsSync(zipPath)) {
    throw new Error(`找不到扩展包文件：${zipPath}`);
  }
  if (statSync(zipPath).size === 0) {
    throw new Error("扩展包文件为空");
  }

  options.onPhase?.("verifying", "正在校验扩展包完整性与安全性…");
  if (options.expectedSha256?.trim()) {
    const actual = await computeFileSha256(zipPath);
    const expected = options.expectedSha256.trim().toLowerCase();
    if (actual !== expected) {
      throw new Error(`扩展包 SHA256 校验失败（期望 ${expected.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`);
    }
  }

  let entries: string[];
  let symlinkEntries: string[] = [];
  try {
    if (options.listZipEntries) {
      entries = await options.listZipEntries(zipPath);
    } else {
      const inspected = await defaultInspectZip(zipPath, platform);
      entries = inspected.entries;
      symlinkEntries = inspected.symlinks;
    }
  } catch (error) {
    throw new Error(`无法读取扩展包目录（请确认是有效的 .zip 压缩包）：${error instanceof Error ? error.message : String(error)}`);
  }
  if (entries.length === 0) {
    throw new Error("扩展包内容为空");
  }
  const safeCheck = validateZipEntriesSafe(entries);
  if (!safeCheck.ok) {
    throw new Error(safeCheck.error);
  }

  const installRoot = resolve(options.installRoot);
  const versionsDir = join(installRoot, VERSIONS_DIR_NAME);
  mkdirSync(versionsDir, { recursive: true });

  const stagingDir = join(installRoot, `staging-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(stagingDir, { recursive: true });

  try {
    options.onPhase?.("extracting", "正在解压运行环境（Git / Python / Node）…");
    // Windows 非管理员无创建 NTFS 符号链接权限（SeCreateSymbolicLinkPrivilege），
    // 自动跳过包内虚拟/符号链接条目（如 Git 历史包残留的 git/etc/mtab、git/dev/fd 等）。
    const extractFn = options.extractZip ?? ((src, dst) => defaultExtractZip(src, dst, platform, symlinkEntries));
    await extractFn(zipPath, stagingDir);

    const extractedRoot = locateExtractedRoot(stagingDir);
    if (!extractedRoot) {
      throw new Error("扩展包根目录缺少 manifest.json，不是合法的 ChatAnyTime 运行时扩展包");
    }

    let rawManifest: unknown;
    try {
      rawManifest = JSON.parse(readFileSync(join(extractedRoot, MANIFEST_FILE), "utf8"));
    } catch {
      throw new Error("扩展包 manifest.json 无法解析为 JSON");
    }

    const parsed = parseRuntimePackManifest(rawManifest, { platform, arch });
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    const { manifest } = parsed;

    // 验证 manifest 中声明的路径都在解压根目录内且真实存在
    for (const [compName, spec] of Object.entries(manifest.components)) {
      if (!spec) continue;
      for (const rel of spec.pathEntries) {
        const full = resolve(extractedRoot, rel);
        if (!isStrictlyInside(extractedRoot, full) || !existsSync(full)) {
          throw new Error(`扩展包缺少 ${compName} 目录：${rel}`);
        }
      }
      if (spec.executable) {
        const full = resolve(extractedRoot, spec.executable);
        if (!isStrictlyInside(extractedRoot, full) || !existsSync(full)) {
          throw new Error(`扩展包缺少 ${compName} 可执行文件：${spec.executable}`);
        }
      }
      if (spec.bash) {
        const full = resolve(extractedRoot, spec.bash);
        if (!isStrictlyInside(extractedRoot, full) || !existsSync(full)) {
          throw new Error(`扩展包缺少 bash 可执行文件：${spec.bash}`);
        }
      }
    }

    const baseName = sanitizeVersionDirName(manifest.packVersion);
    let targetName = baseName;
    let targetDir = join(versionsDir, targetName);
    if (existsSync(targetDir)) {
      targetName = `${baseName}-${Date.now()}`;
      targetDir = join(versionsDir, targetName);
    }

    renameSync(extractedRoot, targetDir);
    if (extractedRoot !== stagingDir) {
      rmSync(stagingDir, { recursive: true, force: true });
    }

    const installedAt = new Date().toISOString();
    const pointer: ActiveRuntimePointer = {
      schemaVersion: 1,
      active: targetName,
      packVersion: manifest.packVersion,
      installedAt
    };
    const pointerPath = join(installRoot, CURRENT_POINTER_FILE);
    const tmpPointer = `${pointerPath}.tmp-${process.pid}`;
    writeFileSync(tmpPointer, `${JSON.stringify(pointer, null, 2)}\n`, "utf8");
    rmSync(pointerPath, { force: true });
    renameSync(tmpPointer, pointerPath);

    return { activeDir: targetDir, manifest, installedAt };
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * 冷启动垃圾回收：清理不再激活的旧版本目录与中途失败残留的 `staging-*` 目录。
 * 失败静默跳过（若个别文件被杀软或残留进程占用，下次冷启动再清）。
 */
export function cleanupInactiveRuntimeVersions(installRoot: string): void {
  if (!existsSync(installRoot)) return;
  const pointer = readCurrentPointer(installRoot);
  try {
    for (const entry of readdirSync(installRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith("staging-")) {
        try {
          rmSync(join(installRoot, entry.name), { recursive: true, force: true });
        } catch {
          // ignore locked staging dir
        }
      }
    }
    const versionsDir = join(installRoot, VERSIONS_DIR_NAME);
    if (!existsSync(versionsDir)) return;
    for (const entry of readdirSync(versionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (pointer && entry.name === pointer.active) continue;
      try {
        rmSync(join(versionsDir, entry.name), { recursive: true, force: true });
      } catch {
        // ignore locked old version
      }
    }
  } catch {
    // ignore top-level scan errors
  }
}

/** 停用并清理用户托管的运行时扩展包（不影响系统本机已安装环境）。 */
export function removeManagedRuntimePack(installRoot: string): void {
  const pointerPath = join(installRoot, CURRENT_POINTER_FILE);
  try {
    rmSync(pointerPath, { force: true });
  } catch {
    // ignore
  }
  cleanupInactiveRuntimeVersions(installRoot);
}

/**
 * 在主程序目录旁扫描随安装程序一同分发的运行时扩展包（如 `chatanytime-runtime-win-x64-*.zip`）。
 * 仅在未安装运行时扩展包时用于引导用户一键导入。
 */
export function findColocatedRuntimePackZip(
  searchDir: string | undefined,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | undefined {
  if (!searchDir || !existsSync(searchDir)) return undefined;
  try {
    const candidates = readdirSync(searchDir)
      .filter((name) => {
        const lower = name.toLowerCase();
        if (!lower.endsWith(".zip") || !lower.includes("runtime")) return false;
        if (platform === "win32" && /(?:mac|darwin|linux)/u.test(lower)) return false;
        if (arch === "x64" && /arm64/u.test(lower)) return false;
        return lower.startsWith("chatanytime-runtime") || lower.startsWith("runtime-pack");
      })
      .sort()
      .reverse();
    return candidates[0] ? join(searchDir, candidates[0]) : undefined;
  } catch {
    return undefined;
  }
}

async function defaultProbeCommandRunner(file: string, args: string[], env: NodeJS.ProcessEnv): Promise<CommandRunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      env,
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 256 * 1024
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    const err = error as { stdout?: unknown; stderr?: unknown; message?: string };
    return {
      ok: false,
      stdout: typeof err.stdout === "string" ? err.stdout.trim() : "",
      stderr: typeof err.stderr === "string" ? err.stderr.trim() : (err.message ?? "")
    };
  }
}

function findExecutableOnPath(
  names: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string | undefined {
  const pathKey = findPathEnvKey(env, platform);
  const dirs = (env[pathKey] ?? "").split(delimiter).map((d) => d.trim().replace(/^"+|"+$/gu, "")).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const full = join(dir, name);
      if (existsSync(full)) return full;
    }
  }
  return undefined;
}

function classifyPathSource(foundPath: string | undefined, activeDir: string | undefined, platform: NodeJS.Platform): "system" | "runtime-pack" | "missing" {
  if (!foundPath) return "missing";
  if (activeDir) {
    const normFound = normalizePathCompareKey(resolve(foundPath), platform);
    const normRoot = normalizePathCompareKey(resolve(activeDir), platform);
    if (normFound === normRoot || normFound.startsWith(`${normRoot}${platform === "win32" ? "\\" : "/"}`)) {
      return "runtime-pack";
    }
  }
  return "system";
}

function firstLine(text: string): string | undefined {
  const line = text.split(/\r?\n/u).map((l) => l.trim()).find(Boolean);
  return line ? line.slice(0, 120) : undefined;
}

function findSystemBash(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  if (platform === "win32") {
    const candidates = [
      env.ProgramFiles ? join(env.ProgramFiles, "Git", "bin", "bash.exe") : undefined,
      env["ProgramFiles(x86)"] ? join(env["ProgramFiles(x86)"], "Git", "bin", "bash.exe") : undefined
    ].filter((p): p is string => Boolean(p));
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    // 支持装在自定义目录的 Git for Windows（PATH 往往只有 <Git>\cmd，同级 ..\bin\bash.exe 存在）
    const gitOnPath = findExecutableOnPath(["git.exe"], env, platform);
    if (gitOnPath) {
      const siblingBash = resolve(dirname(gitOnPath), "..", "bin", "bash.exe");
      if (existsSync(siblingBash)) return siblingBash;
    }
    const pathKey = findPathEnvKey(env, platform);
    const dirs = (env[pathKey] ?? "").split(delimiter).map((d) => d.trim().replace(/^"+|"+$/gu, "")).filter(Boolean);
    for (const dir of dirs) {
      const lowerDir = dir.toLowerCase();
      if (lowerDir.includes("\\system32") || lowerDir.includes("\\sysnative") || lowerDir.includes("\\windowsapps")) continue;
      const full = join(dir, "bash.exe");
      if (existsSync(full)) return full;
    }
    return undefined;
  }
  if (existsSync("/bin/bash")) return "/bin/bash";
  return findExecutableOnPath(["bash"], env, platform);
}

/**
 * 对当前机器的 `git / bash / python / computer-use 依赖 / node / npm` 做一次性并发体检，
 * 清晰区分「系统已安装」「扩展包提供」「未安装」。
 */
export async function probeRuntimeEnvironment(options: {
  resolved: ResolvedRuntimePack;
  bridge: RuntimePackRuntimeBridge;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  exeDir?: string;
  arch?: string;
  runCommand?: ProbeCommandRunner;
}): Promise<RuntimeEnvironmentStatus> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const run = options.runCommand ?? defaultProbeCommandRunner;
  const activeDir = options.resolved.activeDir;

  const probeSimpleTool = async (
    names: readonly string[],
    versionArgs: string[],
    fallbackPath?: string
  ): Promise<RuntimeToolProbe> => {
    const located = findExecutableOnPath(names, env, platform) ?? (fallbackPath && existsSync(fallbackPath) ? fallbackPath : undefined);
    if (!located) return { source: "missing" };
    const source = classifyPathSource(located, activeDir, platform);
    const res = await run(located, versionArgs, env);
    const output = firstLine(res.stdout || res.stderr);
    return {
      source,
      path: located,
      ...(output ? { version: output } : {}),
      ...(!res.ok ? { detail: output || "执行失败" } : {})
    };
  };

  const probeBash = async (): Promise<RuntimeToolProbe> => {
    // 先查系统 Git Bash / PATH bash，但注意排除 runtime-pack 自身路径后再回退到 fallbackBashPath
    const pathBash = findSystemBash(env, platform);
    const located = pathBash ?? (options.bridge.fallbackBashPath && existsSync(options.bridge.fallbackBashPath) ? options.bridge.fallbackBashPath : undefined);
    if (!located) return { source: "missing", detail: "未找到 Git Bash，AI 的 bash 工具将不可用" };
    const source = classifyPathSource(located, activeDir, platform);
    const res = await run(located, ["--version"], env);
    return {
      source,
      path: located,
      ...(firstLine(res.stdout) ? { version: firstLine(res.stdout) } : {})
    };
  };

  const probePythonAndComputerDeps = async (): Promise<{ python: RuntimeToolProbe; computerUseDeps: RuntimeToolProbe }> => {
    const pyNames = platform === "win32" ? ["python.exe", "python3.exe"] : ["python3", "python"];
    const pathPython = findExecutableOnPath(pyNames, env, platform);
    const bundledPython = options.bridge.bundledPythonPath && existsSync(options.bridge.bundledPythonPath) ? options.bridge.bundledPythonPath : undefined;

    const primaryPython = pathPython ?? bundledPython;
    let pythonProbe: RuntimeToolProbe = { source: "missing" };
    if (primaryPython) {
      const res = await run(primaryPython, ["--version"], env);
      pythonProbe = {
        source: classifyPathSource(primaryPython, activeDir, platform),
        path: primaryPython,
        ...(firstLine(res.stdout || res.stderr) ? { version: firstLine(res.stdout || res.stderr) } : {})
      };
    }

    const cuCheckScript = [
      "import json",
      "mods = {}",
      "for m in ('win32gui', 'PIL', 'uiautomation'):",
      "    try:",
      "        __import__(m); mods[m] = True",
      "    except Exception:",
      "        mods[m] = False",
      "print(json.dumps(mods))"
    ].join("\n");

    const candidates: string[] = [];
    if (pathPython) candidates.push(pathPython);
    if (bundledPython && normalizePathCompareKey(bundledPython, platform) !== normalizePathCompareKey(pathPython ?? "", platform)) {
      candidates.push(bundledPython);
    }

    let computerUseDeps: RuntimeToolProbe = { source: "missing", detail: "缺少 Python 环境" };
    for (const candidate of candidates) {
      const res = await run(candidate, ["-X", "utf8", "-c", cuCheckScript], env);
      if (!res.ok) continue;
      try {
        const parsed = JSON.parse(res.stdout) as Record<string, boolean>;
        const hasCore = parsed.win32gui === true && parsed.PIL === true;
        const hasUia = parsed.uiautomation === true;
        if (hasCore) {
          computerUseDeps = {
            source: classifyPathSource(candidate, activeDir, platform),
            path: candidate,
            version: hasUia ? "pywin32 + Pillow + UIA" : "pywin32 + Pillow",
            detail: hasUia ? "桌面控制与 UIA 控件定位已就绪" : "基础桌面控制已就绪（未装 uiautomation）"
          };
          break;
        }
        computerUseDeps = {
          source: "missing",
          path: candidate,
          detail: `缺少依赖：${["win32gui", "PIL", "uiautomation"].filter((k) => !parsed[k]).join(" / ")}`
        };
      } catch {
        // try next candidate
      }
    }

    return { python: pythonProbe, computerUseDeps };
  };

  const gitNames = platform === "win32" ? ["git.exe"] : ["git"];
  const nodeNames = platform === "win32" ? ["node.exe"] : ["node"];
  const npmNames = platform === "win32" ? ["npm.cmd", "npm.exe"] : ["npm"];

  const [git, bash, pyBundle, node, npm] = await Promise.all([
    probeSimpleTool(gitNames, ["--version"]),
    probeBash(),
    probePythonAndComputerDeps(),
    probeSimpleTool(nodeNames, ["-v"]),
    probeSimpleTool(npmNames, ["-v"])
  ]);

  const manifestComps = options.resolved.manifest?.components;
  const colocatedZipPath = options.resolved.sourceKind === "none"
    ? findColocatedRuntimePackZip(options.exeDir, platform, arch)
    : undefined;

  return {
    probedAt: new Date().toISOString(),
    installRoot: options.resolved.installRoot,
    sourceKind: options.resolved.sourceKind,
    ...(options.resolved.activeVersion ? { activeVersion: options.resolved.activeVersion } : {}),
    ...(options.resolved.activeDir ? { activeDir: options.resolved.activeDir } : {}),
    ...(options.resolved.installedAt ? { installedAt: options.resolved.installedAt } : {}),
    ...(colocatedZipPath ? { colocatedZipPath } : {}),
    ...(manifestComps
      ? {
          components: {
            ...(manifestComps.git ? { git: manifestComps.git.version } : {}),
            ...(manifestComps.python ? { python: manifestComps.python.version } : {}),
            ...(manifestComps.node ? { node: manifestComps.node.version } : {})
          }
        }
      : {}),
    tools: {
      git,
      bash,
      python: pyBundle.python,
      computerUseDeps: pyBundle.computerUseDeps,
      node,
      npm
    }
  };
}
