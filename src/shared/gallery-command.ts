/**
 * 作品启动命令的便携化处理（shared 纯逻辑，渲染端 / 主进程 / utility 共用，不依赖 Node 模块）。
 *
 * 解决的问题：
 * 创作者本地开发并发布到作品市场时，`service.command` 常带有发布者本机绝对路径
 * （如 `cd /d "D:\works\my-app" && node "D:\works\my-app\server.mjs"`、本机 `.venv/Scripts/python.exe`、
 * 或 `C:\Program Files\nodejs\node.exe`），他人下载到托管目录后直接运行会因路径不匹配而失败。
 *
 * 约定两个跨平台运行时占位符（由 `GalleryServiceRunner` 在 spawn 前展开，同时注入同名环境变量）：
 * - `${APP_DIR}`：作品根目录（托管安装目录或工作区根；默认等同 `cwd`），对应环境变量 `PIDESKTOP_APP_DIR`
 * - `${CWD}`：命令执行目录（`server` 为项目目录，`panel` 为入口所在目录），对应环境变量 `PIDESKTOP_SERVICE_CWD`
 */

export const GALLERY_APP_DIR_PLACEHOLDER = "${APP_DIR}";
export const GALLERY_CWD_PLACEHOLDER = "${CWD}";

export type GalleryCommandIssueReason =
  | "external-absolute-path"
  | "outside-entry-dir-in-workspace"
  | "ignored-dir";

export interface GalleryCommandPathIssue {
  /** 命中的路径片段（用于高亮提示）。 */
  path: string;
  reason: GalleryCommandIssueReason;
  message: string;
}

export interface GalleryCommandSanitizeResult {
  /** 原始本地启动命令。 */
  originalCommand: string;
  /** 自动便携化后的建议命令。 */
  suggestedCommand: string;
  /** 是否发生了自动改写。 */
  rewritten: boolean;
  /** 面向用户的可读改写清单（便于在分享弹窗展示）。 */
  changes: string[];
  /** 改写后仍残留的本机路径或被排除目录问题。 */
  issues: GalleryCommandPathIssue[];
}

export interface GalleryCommandSanitizeContext {
  /** 本次打包的根目录（可能来自 realpathSync）。 */
  packageRoot: string;
  /** 打包根目录的未解析原路径（如含符号链接或大小写差异时做备用匹配）。 */
  rawPackageRoot?: string;
  /** 作品所属工作区根（用于判断「在工作区内但不在 entry-dir 内」的路径，提示切换打包范围）。 */
  workspaceRoot?: string;
  /** 运行时命令实际执行的目录（server 与 entry-dir panel 为 packageRoot；workspace-mode panel 为入口所在目录）。 */
  serviceCwd?: string;
  /** 被 `.catapp` 排除的目录名集合（默认使用内置列表）。 */
  ignoredDirs?: ReadonlySet<string>;
}

const DEFAULT_IGNORED_DIRS = new Set([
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

/** 可安全折叠为裸命令名的常见运行时可执行文件。 */
const PORTABLE_RUNTIME_BINS: Readonly<Record<string, string>> = {
  "node": "node",
  "node.exe": "node",
  "npm": "npm",
  "npm.cmd": "npm",
  "npm.exe": "npm",
  "npx": "npx",
  "npx.cmd": "npx",
  "npx.exe": "npx",
  "pnpm": "pnpm",
  "pnpm.cmd": "pnpm",
  "pnpm.exe": "pnpm",
  "yarn": "yarn",
  "yarn.cmd": "yarn",
  "bun": "bun",
  "bun.exe": "bun",
  "deno": "deno",
  "deno.exe": "deno",
  "python": "python",
  "python.exe": "python",
  "python3": "python3",
  "python3.exe": "python3",
  "uv": "uv",
  "uv.exe": "uv",
  "pip": "pip",
  "pip.exe": "pip",
  "pip3": "pip3",
  "pip3.exe": "pip3",
  "uvicorn": "uvicorn",
  "uvicorn.exe": "uvicorn",
  "flask": "flask",
  "flask.exe": "flask",
  "go": "go",
  "go.exe": "go",
  "ruby": "ruby",
  "ruby.exe": "ruby",
  "php": "php",
  "php.exe": "php",
  "java": "java",
  "java.exe": "java"
};

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isWindowsDrivePath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/u.test(value);
}

function normalizeSlashes(value: string): string {
  return value.replaceAll("\\", "/").replace(/\/+$/u, "");
}

function stripTrailingSeparators(value: string): string {
  if (/^[a-zA-Z]:[\\/]+$/u.test(value)) return value.slice(0, 3);
  if (/^\/+$/u.test(value)) return "/";
  return value.replace(/[\\/]+$/u, "");
}

function normalizeForCompare(value: string): string {
  const slashed = normalizeSlashes(value.trim());
  return isWindowsDrivePath(slashed) ? slashed.toLowerCase() : slashed;
}

function pathsEqual(a: string, b: string): boolean {
  const na = normalizeForCompare(a);
  const nb = normalizeForCompare(b);
  return Boolean(na) && na === nb;
}

/** 若 `candidate` 位于 `root` 内（或等于 `root`），返回正斜杠相对路径（等于时返回 "."）；否则返回 undefined。 */
function relativeIfInside(root: string, candidate: string): string | undefined {
  const normRoot = normalizeSlashes(root.trim());
  const normCand = normalizeSlashes(candidate.trim());
  if (!normRoot || !normCand) return undefined;
  const cmpRoot = isWindowsDrivePath(normRoot) ? normRoot.toLowerCase() : normRoot;
  const cmpCand = isWindowsDrivePath(normCand) ? normCand.toLowerCase() : normCand;
  if (cmpCand === cmpRoot) return ".";
  if (cmpCand.startsWith(`${cmpRoot}/`)) {
    return normCand.slice(normRoot.length + 1).replace(/^\/+/u, "");
  }
  return undefined;
}

/** 把给定根路径转成可匹配 `/` 或 `\`（Windows 下忽略大小写）的正则源码。 */
function rootPrefixRegexSource(root: string): string {
  const clean = normalizeSlashes(root.trim());
  if (!clean) return "";
  return clean.split("/").map(escapeRegExp).join("[\\\\/]+");
}

function uniqueRoots(roots: readonly (string | undefined)[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of roots) {
    const clean = raw ? normalizeSlashes(raw.trim()) : "";
    if (!clean) continue;
    const key = normalizeForCompare(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  // 长的路径优先匹配，避免父目录抢先吞掉子目录。
  out.sort((a, b) => b.length - a.length);
  return out;
}

/** 识别可执行路径对应的便携命令名（如 `.../python3.11.exe` -> `python3`，`.../node.exe` -> `node`）。 */
function inferPortableBinaryName(fullPath: string): string | undefined {
  const norm = normalizeSlashes(fullPath.trim());
  const base = (norm.split("/").pop() ?? "").toLowerCase();
  if (!base) return undefined;
  if (PORTABLE_RUNTIME_BINS[base]) return PORTABLE_RUNTIME_BINS[base];
  if (/^python3(?:\.\d+)+(?:\.exe)?$/u.test(base)) return "python3";
  if (/^python2(?:\.\d+)+(?:\.exe)?$/u.test(base)) return "python";
  return undefined;
}

/** 判断绝对路径是否指向常见虚拟环境（`.venv` / `venv`）内的解释器。 */
function isVenvPath(fullPath: string): boolean {
  const segments = normalizeSlashes(fullPath).toLowerCase().split("/");
  return segments.some((seg) => seg === ".venv" || seg === "venv");
}

/** 判断绝对路径是否位于常见本机运行时安装目录（非项目内部自定义脚本）。 */
function looksLikeRuntimeInstallPath(fullPath: string): boolean {
  const norm = normalizeSlashes(fullPath).toLowerCase();
  if (isVenvPath(norm)) return true;
  if (/(?:^|\/)(?:program files(?: \(x86\))?|appdata\/local\/programs|anaconda\d*|miniconda\d*|conda|pyenv|nvm|fnm|volta|asdf|mise|homebrew|scoop|chocolatey|cargo|python\d+)(?:\/|$)/u.test(norm)) {
    return true;
  }
  if (/^\/(?:usr\/(?:local\/)?bin|opt\/homebrew\/bin|opt\/local\/bin)\//u.test(norm)) {
    return true;
  }
  return false;
}

/**
 * 剥离或改写命令最前面的 `D: &&` / `cd [/d] <dir> &&` / `Set-Location <dir>;` / `pushd <dir> &&`。
 * - 若目标目录等于 `serviceCwd`：平台 spawn 时已在该目录执行，整段前导 `cd` 直接移除；
 * - 若目标目录位于 `packageRoot` 子目录内：改为跨平台的 `cd "${APP_DIR}/<rel>" <op>`。
 */
function rewriteLeadingCd(
  command: string,
  packageRoots: readonly string[],
  serviceCwds: readonly string[],
  changes: string[]
): string {
  let current = command.trim();
  if (!current) return current;

  // 1. 剥离 Windows 切盘符前缀（如 `D: && cd ...` 或 `d: & cd ...`），仅当后接 cd/pushd/Set-Location
  const drivePrefix = /^([a-zA-Z]):\s*(?:&&|&|;)\s*(?=(?:cd|chdir|pushd|set-location|sl)\b)/iu.exec(current);
  let strippedDrivePrefix: string | undefined;
  let candidate = current;
  if (drivePrefix) {
    strippedDrivePrefix = drivePrefix[0];
    candidate = current.slice(drivePrefix[0].length).trimStart();
  }

  // 2. 匹配前导 cd / chdir / pushd / Set-Location / sl
  //    支持带引号（"..." / '...'）或不带引号的路径，后接 && / & / ;
  const cdRegex = /^(?:(?:cd|chdir)(?:\s+\/d)?|pushd|(?:set-location|sl)(?:\s+-path)?)\s+(?:"([^"]+)"|'([^']+)'|([^&;|\r\n]+?))\s*(&&|&|;)\s*(.+)$/iu;
  const match = cdRegex.exec(candidate);
  if (!match) return current;

  const targetPath = (match[1] ?? match[2] ?? match[3] ?? "").trim();
  const operator = match[4]!;
  const rest = match[5]!.trim();
  if (!targetPath || !rest) return current;

  // 若目标路径恰好是运行时 cwd：整段 cd 多余，直接去掉
  if (serviceCwds.some((cwd) => pathsEqual(cwd, targetPath))) {
    changes.push("已移除多余的本机目录切换（cd），平台运行时会自动在作品目录执行");
    return rest;
  }

  // 若目标路径是打包根目录的子目录：改写为跨平台 cd "${APP_DIR}/<rel>"
  for (const root of packageRoots) {
    const rel = relativeIfInside(root, targetPath);
    if (rel === undefined) continue;
    if (rel === ".") {
      // 如果 serviceCwd 与 packageRoot 不同（例如 workspace-mode panel），保留切换到 ${APP_DIR}
      changes.push(`已将目录切换路径转为便携占位符 ${GALLERY_APP_DIR_PLACEHOLDER}`);
      return `cd "${GALLERY_APP_DIR_PLACEHOLDER}" ${operator} ${rest}`;
    }
    const cleanRel = rel.replaceAll("\\", "/");
    changes.push(`已将目录切换「${cleanRel}」转为便携占位符 ${GALLERY_APP_DIR_PLACEHOLDER}/${cleanRel}`);
    return `cd "${GALLERY_APP_DIR_PLACEHOLDER}/${cleanRel}" ${operator} ${rest}`;
  }

  // 未命中打包目录时原样保留（若之前试探性剥了盘符前缀，不要丢弃原命令）
  if (strippedDrivePrefix) return current;
  return current;
}

/**
 * 替换命令里所有命中 `packageRoots` 的绝对路径：
 * - 若命中被排除目录（`.venv`/`venv` 下的 python、或 `node_modules/.bin/<tool>`），按便携方式折叠并记录说明；
 * - 若是普通包内文件/目录，替换为 `${APP_DIR}` 或 `${APP_DIR}/<rel>`（原未加引号时自动补双引号，防止目标机器用户名含空格）。
 */
function rewritePackageRootPaths(
  command: string,
  packageRoots: readonly string[],
  ignoredDirs: ReadonlySet<string>,
  changes: string[]
): string {
  if (packageRoots.length === 0) return command;
  let result = command;
  let replacedAnyRootPath = false;
  let rewroteVenv = false;
  let rewroteNodeBin = false;

  const rewriteOne = (rawFullPath: string, quote: '"' | "'" | ""): string => {
    let rel: string | undefined;
    for (const root of packageRoots) {
      rel = relativeIfInside(root, rawFullPath);
      if (rel !== undefined) break;
    }
    if (rel === undefined) {
      return quote ? `${quote}${rawFullPath}${quote}` : rawFullPath;
    }

    const cleanRel = rel === "." ? "" : rel.replaceAll("\\", "/");
    const firstSeg = cleanRel ? (cleanRel.split("/")[0] ?? "").toLowerCase() : "";

    // 1. 包内 .venv / venv 下的 python 解释器（打包时 .venv 会被排除）
    if ((firstSeg === ".venv" || firstSeg === "venv") && ignoredDirs.has(firstSeg)) {
      const portableBin = inferPortableBinaryName(rawFullPath);
      if (portableBin) {
        rewroteVenv = true;
        return portableBin;
      }
    }

    // 2. 包内 node_modules/.bin/<tool>（打包时 node_modules 会被排除）
    if (firstSeg === "node_modules" && ignoredDirs.has("node_modules")) {
      const binMatch = /^node_modules\/\.bin\/([^/]+?)(?:\.(?:cmd|exe|ps1|bat))?$/iu.exec(cleanRel);
      if (binMatch?.[1]) {
        rewroteNodeBin = true;
        return `npx ${binMatch[1]}`;
      }
    }

    replacedAnyRootPath = true;
    const token = cleanRel
      ? `${GALLERY_APP_DIR_PLACEHOLDER}/${cleanRel}`
      : GALLERY_APP_DIR_PLACEHOLDER;
    // 原先就有引号则沿用；原先未加引号则补双引号，确保接收方路径含空格（如 C:\Users\John Doe\...）仍能正常执行
    return quote ? `${quote}${token}${quote}` : `"${token}"`;
  };

  for (const root of packageRoots) {
    const prefixSrc = rootPrefixRegexSource(root);
    if (!prefixSrc) continue;
    const flags = isWindowsDrivePath(root) ? "giu" : "gu";

    // 先处理双引号 / 单引号包裹的完整路径（可含空格，如 "D:\My Works\app\my script.py"）
    const doubleQuoted = new RegExp(`"(${prefixSrc}(?:[\\\\/][^"]*)?)"`, flags);
    result = result.replace(doubleQuoted, (_m, p1: string) => rewriteOne(p1, '"'));

    const singleQuoted = new RegExp(`'(${prefixSrc}(?:[\\\\/][^']*)?)'`, flags);
    result = result.replace(singleQuoted, (_m, p1: string) => rewriteOne(p1, "'"));

    // 再处理未加引号的路径（包括 `--config=D:\work\app\cfg.json` 或裸参数 `D:\work\app\server.mjs`）
    // 边界：前一个字符不能是字母/数字/下划线/引号；根路径后必须是结尾、分隔符或命令边界符
    const unquoted = new RegExp(
      `(^|[\\s=;,(&|])(${prefixSrc}(?:[\\\\/][^\\s"'\`;&|<>()]*)?)(?=$|[\\s"'\`;&|<>(),])`,
      flags
    );
    result = result.replace(unquoted, (_m, lead: string, p1: string) => `${lead}${rewriteOne(p1, "")}`);
  }

  if (replacedAnyRootPath) {
    changes.push(`已将命令中的本机作品目录路径替换为便携占位符 ${GALLERY_APP_DIR_PLACEHOLDER}`);
  }
  if (rewroteVenv) {
    changes.push("已将本机虚拟环境（.venv/venv）解释器路径转为便携命令（虚拟环境目录不随包分发，请在说明中注明依赖安装方式）");
  }
  if (rewroteNodeBin) {
    changes.push("已将 node_modules/.bin 路径转为 npx 调用（node_modules 不随包分发）");
  }
  return result;
}

/**
 * 折叠指向本机运行时安装目录（或外部虚拟环境）的绝对可执行路径（如 `C:\Program Files\nodejs\node.exe` → `node`）。
 */
function rewriteExternalRuntimePaths(command: string, changes: string[]): string {
  const rewroteBins = new Set<string>();

  const tryRewrite = (rawPath: string, fullMatch: string): string => {
    if (!looksLikeRuntimeInstallPath(rawPath)) return fullMatch;
    const bin = inferPortableBinaryName(rawPath);
    if (!bin) return fullMatch;
    rewroteBins.add(bin);
    return bin;
  };

  let result = command;

  // 带引号的绝对路径（Windows 盘符或 POSIX /...）
  result = result.replace(/"((?:[a-zA-Z]:[\\/]|\/)[^"]+)"/gu, (m, p1: string) => tryRewrite(p1, m));
  result = result.replace(/'((?:[a-zA-Z]:[\\/]|\/)[^']+)'/gu, (m, p1: string) => tryRewrite(p1, m));

  // 未加引号的绝对路径（出现在命令开头或分隔符之后）
  result = result.replace(
    /(^|[\s;&|])((?:[a-zA-Z]:[\\/]|\/)[^\s"'`;&|<>()]+)/gu,
    (m, lead: string, p1: string) => {
      const next = tryRewrite(p1, p1);
      return next === p1 ? m : `${lead}${next}`;
    }
  );

  if (rewroteBins.size > 0) {
    changes.push(`已将本机运行时绝对路径简化为通用命令：${[...rewroteBins].join("、")}`);
  }
  return result;
}

/** 屏蔽网络 URL（http/https/ws/wss），避免 URL 路径段（如 `/home/index`）误判为本机 POSIX 路径。 */
function maskNetworkUrls(command: string): string {
  return command.replace(/\b(?:https?|wss?):\/\/[^\s"'`;&|<>()]+/giu, (m) => " ".repeat(m.length));
}

/**
 * 检测命令中残留的本机绝对路径或指向被排除目录的引用。
 * 纯函数，客户端打包预检、导入预检、分享弹窗实时校验共用同一口径。
 */
export function detectHardcodedLocalPaths(
  command: string | undefined,
  options: {
    packageRoot?: string;
    workspaceRoot?: string;
    ignoredDirs?: ReadonlySet<string>;
  } = {}
): GalleryCommandPathIssue[] {
  const text = command?.trim() ?? "";
  if (!text) return [];
  const ignoredDirs = options.ignoredDirs ?? DEFAULT_IGNORED_DIRS;
  const issues: GalleryCommandPathIssue[] = [];
  const seen = new Set<string>();

  const pushIssue = (path: string, reason: GalleryCommandIssueReason, message: string): void => {
    const clean = path.trim();
    if (!clean) return;
    const key = `${reason}:${normalizeForCompare(clean)}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ path: clean, reason, message });
  };

  // 1. 检查便携占位符内是否仍引用了不会被打包的目录（如 ${APP_DIR}/node_modules/... 或 ${APP_DIR}/.venv/...）
  const placeholderPathRe = /\$\{(?:APP_DIR|CWD)\}[\\/]([^\s"'`;&|<>()]+)/gu;
  for (const match of text.matchAll(placeholderPathRe)) {
    const rel = match[1]?.replaceAll("\\", "/") ?? "";
    const firstSeg = (rel.split("/")[0] ?? "").toLowerCase();
    if (firstSeg && ignoredDirs.has(firstSeg)) {
      pushIssue(
        match[0],
        "ignored-dir",
        `命令引用了会被自动排除的目录「${firstSeg}」（${match[0]}），他人下载后该目录不存在`
      );
    }
  }

  // 2. 扫描残留绝对路径（先遮盖 http(s)/ws(s) URL，避免误报）
  const masked = maskNetworkUrls(text);
  const foundPaths: string[] = [];

  // 2a. file:/// 本地协议路径
  for (const match of masked.matchAll(/\bfile:\/\/\/[^\s"'`;&|<>()]+/giu)) {
    foundPaths.push(match[0]);
  }

  // 2b. 双引号 / 单引号包裹的绝对路径（支持含空格，如 "C:\Program Files\..." 或 "/Users/alice/my dir"）
  const quotedAbsRe = /(["'])((?:[a-zA-Z]:[\\/]|\\\\[a-zA-Z0-9._-]+\\|\/(?:Users|home|Volumes|Applications|Library|private|mnt|media|root|opt|srv|tmp|usr\/(?:local|bin)|var\/(?:tmp|folders|lib|run))\/)[^"']*)\1/gu;
  for (const match of masked.matchAll(quotedAbsRe)) {
    if (match[2]) foundPaths.push(match[2]);
  }

  // 移除已匹配的引号内容，避免对同一路径重复匹配未加引号版本
  const withoutQuotedAbs = masked.replace(quotedAbsRe, (m) => " ".repeat(m.length));

  // 2c. 未加引号的 Windows 盘符路径（如 D:\works\foo 或 C:/Users/alice/app.py）
  for (const match of withoutQuotedAbs.matchAll(/(?<![a-zA-Z0-9_])([a-zA-Z]:[\\/][^\s"'`;&|<>()]*)/gu)) {
    if (match[1]) foundPaths.push(match[1]);
  }

  // 2d. 未加引号的 Windows UNC 路径（\\server\share\...）
  for (const match of withoutQuotedAbs.matchAll(/(^|[\s=;,(&|])(\\\\[a-zA-Z0-9._-]+\\[^\s"'`;&|<>()]+)/gu)) {
    if (match[2]) foundPaths.push(match[2]);
  }

  // 2e. 未加引号的 POSIX 常见本机目录路径
  for (const match of withoutQuotedAbs.matchAll(
    /(^|[\s=;,(&|])(\/(?:Users|home|Volumes|Applications|Library|private|mnt|media|root|opt|srv|tmp|usr\/(?:local|bin)|var\/(?:tmp|folders|lib|run))\/[^\s"'`;&|<>()]*)/gu
  )) {
    if (match[2]) foundPaths.push(match[2]);
  }

  for (const rawPath of foundPaths) {
    const inWorkspace = options.workspaceRoot && relativeIfInside(options.workspaceRoot, rawPath) !== undefined;
    const inPackageRoot = options.packageRoot && relativeIfInside(options.packageRoot, rawPath) !== undefined;
    if (inWorkspace && !inPackageRoot) {
      pushIssue(
        rawPath,
        "outside-entry-dir-in-workspace",
        `命令引用了打包子目录外、但位于工作区内的路径（${rawPath}）；请将「打包范围」切换为「整个工作区目录」`
      );
    } else {
      pushIssue(
        rawPath,
        "external-absolute-path",
        `命令包含本机绝对路径（${rawPath}），他人下载后可能因路径不存在而无法运行`
      );
    }
  }

  return issues;
}

/**
 * 打包/发布到市场前的启动命令自动便携化：
 * 1. 移除指向运行时 cwd 的多余前导 `cd`（以及 Windows 切盘符 `D: &&`）；
 * 2. 将指向打包目录内的路径自动转为 `${APP_DIR}` / `${APP_DIR}/...`；
 * 3. 将本机 `.venv/Scripts/python.exe`、`node_modules/.bin/...`、常见运行时绝对安装路径简化为便携命令；
 * 4. 检验改写后是否仍有无法自动转换的外部本机绝对路径或被排除目录引用。
 */
export function sanitizeGalleryCommandForPackage(
  rawCommand: string,
  context: GalleryCommandSanitizeContext
): GalleryCommandSanitizeResult {
  const originalCommand = rawCommand.trim();
  if (!originalCommand) {
    return { originalCommand: "", suggestedCommand: "", rewritten: false, changes: [], issues: [] };
  }

  const ignoredDirs = context.ignoredDirs ?? DEFAULT_IGNORED_DIRS;
  const packageRoots = uniqueRoots([context.packageRoot, context.rawPackageRoot]);
  const serviceCwds = uniqueRoots([context.serviceCwd ?? context.packageRoot, context.rawPackageRoot && !context.serviceCwd ? context.rawPackageRoot : undefined]);
  const changes: string[] = [];

  let next = originalCommand;
  next = rewriteLeadingCd(next, packageRoots, serviceCwds, changes);
  next = rewritePackageRootPaths(next, packageRoots, ignoredDirs, changes);
  next = rewriteExternalRuntimePaths(next, changes);
  next = next.trim();

  const issues = detectHardcodedLocalPaths(next, {
    packageRoot: context.packageRoot,
    ...(context.workspaceRoot ? { workspaceRoot: context.workspaceRoot } : {}),
    ignoredDirs
  });

  return {
    originalCommand,
    suggestedCommand: next,
    rewritten: next !== originalCommand,
    changes,
    issues
  };
}

/**
 * 导入旧作品包（市场上已存在的、未做便携化的 `.catapp`）时的启发式自动修复：
 * 通过把命令里的绝对路径后缀与 `manifest.integrity.files` 对齐，反推发布者当初的打包根目录，
 * 再复用 `sanitizeGalleryCommandForPackage` 转换为便携命令。
 */
export function suggestRepairedImportCommand(
  rawCommand: string | undefined,
  manifestFilePaths: readonly string[]
): GalleryCommandSanitizeResult | undefined {
  const original = rawCommand?.trim() ?? "";
  if (!original) return undefined;
  const initialIssues = detectHardcodedLocalPaths(original);
  if (initialIssues.length === 0) return undefined;

  const normalizedFiles = manifestFilePaths
    .map((item) => normalizeSlashes(item))
    .filter(Boolean)
    // 长路径优先匹配（如 `server/index.mjs` 优先于 `index.mjs`）
    .sort((a, b) => b.length - a.length);

  const inferredRoots: string[] = [];
  for (const issue of initialIssues) {
    const normIssue = normalizeSlashes(issue.path);
    const cmpIssue = normalizeForCompare(normIssue);
    for (const fileRel of normalizedFiles) {
      const cmpFile = isWindowsDrivePath(normIssue) ? fileRel.toLowerCase() : fileRel;
      const suffix = `/${cmpFile}`;
      if (cmpIssue.endsWith(suffix) && normIssue.length > fileRel.length + 1) {
        const candidateRoot = normIssue.slice(0, normIssue.length - fileRel.length - 1);
        if (candidateRoot && !inferredRoots.some((existing) => pathsEqual(existing, candidateRoot))) {
          inferredRoots.push(candidateRoot);
        }
        break;
      }
    }
  }

  // 若没能直接从文件名反推出根，但存在前导 `cd "<absDir>" && ...`，且原命令确实只有一个外部根路径，
  // 也可将前导 cd 的目录作为候选根（只针对明显是项目目录的 cd）。
  if (inferredRoots.length === 0) {
    const leadCd = /^(?:[a-zA-Z]:\s*(?:&&|&|;)\s*)?(?:(?:cd|chdir)(?:\s+\/d)?|pushd|(?:set-location|sl)(?:\s+-path)?)\s+(?:"([^"]+)"|'([^']+)'|([^&;|\r\n]+?))\s*(?:&&|&|;)\s*.+$/iu.exec(original);
    const cdTarget = (leadCd?.[1] ?? leadCd?.[2] ?? leadCd?.[3] ?? "").trim();
    if (cdTarget && (isWindowsDrivePath(cdTarget) || /^\/(?:Users|home|Volumes|opt|srv|mnt)\//u.test(cdTarget))) {
      inferredRoots.push(cdTarget);
    }
  }

  const primaryRoot = inferredRoots[0] ?? "";
  const sanitized = sanitizeGalleryCommandForPackage(original, {
    packageRoot: primaryRoot,
    serviceCwd: primaryRoot
  });
  if (!sanitized.rewritten) return undefined;
  return sanitized;
}

/**
 * 运行时展开命令里的 `${APP_DIR}` 与 `${CWD}` 占位符（在交给 shell 之前执行，全平台一致）。
 *
 * 关键细节：
 * - Windows 下自动把紧跟占位符后的相对路径分隔符 `/` 规范为 `\`，确保 `cmd.exe` / PowerShell / `.bat` 均正常；
 * - 若未加引号的占位符展开后路径含空格（如 `C:\Users\John Doe\...`），自动补双引号避免参数被空格拆断；
 * - 不触碰任何 URL（`http://...`）或无关参数。
 */
export function expandGalleryServiceCommand(
  command: string,
  context: {
    cwd: string;
    appDir?: string;
    platform?: string;
  }
): string {
  if (!command || (!command.includes(GALLERY_APP_DIR_PLACEHOLDER) && !command.includes(GALLERY_CWD_PLACEHOLDER))) {
    return command;
  }
  const isWin = context.platform === "win32" || (!context.platform && isWindowsDrivePath(context.cwd));
  const cwd = stripTrailingSeparators(context.cwd.trim());
  const appDir = stripTrailingSeparators((context.appDir?.trim() || context.cwd).trim());

  const resolveBase = (name: string): string => (name === "APP_DIR" ? appDir : cwd);
  const joinSuffix = (base: string, rawSuffix: string): string => {
    if (!rawSuffix) return base;
    if (!isWin) return `${base}${rawSuffix.replaceAll("\\", "/")}`;
    return `${base}${rawSuffix.replaceAll("/", "\\")}`;
  };

  const replaceQuoted = (quote: '"' | "'", inner: string): string => {
    // 整段引号就是单个路径（或 key=路径），允许相对子路径含空格（如 "${APP_DIR}/my scripts/start.bat"）
    const wholePath = /^((?:[a-zA-Z0-9_.-]+=)?)\$\{(APP_DIR|CWD)\}((?:[\\/][^"'`;&|<>()]*)?)$/u.exec(inner);
    if (wholePath && !inner.includes("://")) {
      const prefix = wholePath[1] ?? "";
      const name = wholePath[2]!;
      const suffix = wholePath[3] ?? "";
      return `${quote}${prefix}${joinSuffix(resolveBase(name), suffix)}${quote}`;
    }
    // 复杂内联脚本里的占位符：只对紧跟占位符的单个非空白路径段做分隔符规范，不碰其它文本/URL
    const replaced = inner.replace(
      /\$\{(APP_DIR|CWD)\}((?:[\\/][^\s"'`;&|<>()]*)?)/gu,
      (_m, name: string, suffix: string) => joinSuffix(resolveBase(name), suffix)
    );
    return `${quote}${replaced}${quote}`;
  };

  // 先展开双引号与单引号内部的占位符
  let expanded = command.replace(/"([^"]*?\$\{(?:APP_DIR|CWD)\}[^"]*)"/gu, (_full, inner: string) => replaceQuoted('"', inner));
  expanded = expanded.replace(/'([^']*?\$\{(?:APP_DIR|CWD)\}[^']*)'/gu, (_full, inner: string) => replaceQuoted("'", inner));

  // 再展开未加引号的占位符；若展开结果含空格，自动补双引号防止被 shell 拆成多个参数
  expanded = expanded.replace(
    /\$\{(APP_DIR|CWD)\}((?:[\\/][^\s"'`;&|<>()]*)?)/gu,
    (_m, name: string, suffix: string) => {
      const resolved = joinSuffix(resolveBase(name), suffix);
      return /\s/u.test(resolved) ? `"${resolved}"` : resolved;
    }
  );

  return expanded;
}

export interface GalleryPortabilityFixContext {
  app: {
    id: string;
    title: string;
    kind: "file" | "server" | "panel";
    workspace: string;
    entry: string;
    command?: string;
    url?: string;
  };
  packageRoot?: string;
  exportCommand?: string;
  commandIssues?: readonly GalleryCommandPathIssue[];
  scriptWarnings?: readonly { file: string; line: number; path: string }[];
  rejectionError?: string;
}

/**
 * 组装「让 AI 自动修复作品便携路径」的结构化提示词。
 * 当打包预检发现脚本/命令硬编码本机路径，或作品市场服务端拒绝上架时，
 * 用户一键即可把完整上下文与精确文件行号交给 AI 直接修改并重新发布，无需手动复制报错。
 */
export function composeGalleryPortabilityFixMessage(ctx: GalleryPortabilityFixContext): string {
  const { app } = ctx;
  const entryLabel = app.entry === "." ? "（工作区根目录）" : app.entry;
  const lines: string[] = [
    `请帮我修复作品「${app.title}」的本机路径硬编码问题，使其可以打包上架到作品市场，让他人下载后开箱即用。`,
    "",
    "【作品信息】",
    `- 作品 ID：${app.id}`,
    `- 类型：${app.kind}`,
    `- 入口：${entryLabel}`,
    `- 工作区：${app.workspace}`
  ];
  if (ctx.packageRoot) lines.push(`- 打包根目录：${ctx.packageRoot}`);
  if (app.command) lines.push(`- 当前登记的启动命令：${app.command}`);
  if (ctx.exportCommand && ctx.exportCommand.trim() !== (app.command ?? "").trim()) {
    lines.push(`- 本次待打包命令：${ctx.exportCommand.trim()}`);
  }
  if (app.url) lines.push(`- 服务/探活地址：${app.url}`);

  lines.push("", "【检测到的问题】");
  if (ctx.rejectionError?.trim()) {
    lines.push(`- 导出 / 市场上架拒绝提示：${ctx.rejectionError.trim()}`);
  }
  if (ctx.commandIssues && ctx.commandIssues.length > 0) {
    lines.push("- 启动命令中的路径问题：");
    for (const issue of ctx.commandIssues) {
      lines.push(`  - ${issue.message}`);
    }
  }
  if (ctx.scriptWarnings && ctx.scriptWarnings.length > 0) {
    lines.push("- 打包脚本/代码中硬编码的本机路径：");
    for (const warn of ctx.scriptWarnings) {
      lines.push(`  - ${warn.file} 第 ${warn.line} 行：${warn.path}`);
    }
  }

  lines.push(
    "",
    "【修复要求】",
    `1. 启动命令不要包含任何本机绝对路径（或 .venv / node_modules 等会被排除的目录），改用相对路径或跨平台占位符 \`${GALLERY_APP_DIR_PLACEHOLDER}\` / \`${GALLERY_CWD_PLACEHOLDER}\`（平台运行时会自动在作品目录执行并展开占位符）。`,
    "2. 修改上述脚本或代码中硬编码的本机目录路径，改用相对路径、脚本自身目录（如 Node 的 `import.meta.dirname`、Python 的 `Path(__file__).resolve().parent`、PowerShell 的 `$PSScriptRoot`、批处理的 `%~dp0`）或读取平台运行时注入的环境变量 `PIDESKTOP_APP_DIR` / `PIDESKTOP_SERVICE_CWD`。",
    "3. 若依赖第三方包，请在 `package.json` / `requirements.txt` 或 `README.md` 写明安装方式，勿写死本机虚拟环境或绝对解释器路径。",
    "4. 改完后在本机验证服务可正常启动且探活通过。",
    `5. 验证通过后，使用同一作品 ID（\`appId: "${app.id}"\`）重新调用 \`gallery_publish\` 更新作品登记，确认回执为「更新」后再告诉我，方便我直接重新发布到作品市场。`
  );
  return lines.join("\n");
}

