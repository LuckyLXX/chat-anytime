/**
 * 内网自动更新（PkgStore）与独立运行时扩展包（runtime-pack.zip）共享类型与纯逻辑。
 *
 * 进程边界：本模块纯 TypeScript，不依赖 Node/Electron API，主进程 / utility / 渲染端共用。
 *
 * 对接的服务契约（PkgStore `app.py`）：
 *  - GET /healthz                → 200 "ok"
 *  - GET /api/list               → { ok, items[], count, total_size, categories[] }
 *      item = { id, name, size, sha256, category, app, version, note, uploader, uploaded_at }
 *  - GET /api/download/<id>      → 200 / 206（支持 Range 断点续传）
 */

export const DEFAULT_APP_PKG_NAME = "ChatAnyTime";
export const DEFAULT_RUNTIME_PKG_NAME = "ChatAnyTime-Runtime";
export const RUNTIME_MANIFEST_SCHEMA_VERSION = 1;
export const DEFAULT_AUTO_CHECK_INTERVAL_MINUTES = 240;
export const MIN_AUTO_CHECK_INTERVAL_MINUTES = 15;
export const MAX_AUTO_CHECK_INTERVAL_MINUTES = 1440;

export const AUTO_CHECK_INTERVAL_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 0, label: "仅启动时检查" },
  { value: 30, label: "每 30 分钟" },
  { value: 60, label: "每 1 小时" },
  { value: 240, label: "每 4 小时（推荐）" },
  { value: 720, label: "每 12 小时" },
  { value: 1440, label: "每 24 小时" }
];

/** 可独立拆分、按需下载安装的运行环境组件标识。 */
export type RuntimeComponentId = "git" | "python" | "node";

export const RUNTIME_COMPONENT_IDS: readonly RuntimeComponentId[] = ["git", "python", "node"] as const;

export const RUNTIME_COMPONENT_LABELS: Record<RuntimeComponentId, string> = {
  git: "Git + Bash",
  python: "Python 3 + 电脑控制依赖",
  node: "Node.js + npm"
};

const COMPONENT_APP_SUFFIX: Record<RuntimeComponentId, string> = {
  git: "Git",
  python: "Python",
  node: "Node"
};

/** 计算某运行环境组件在 PkgStore 中的默认 `app` 名称（例如 `ChatAnyTime-Runtime-Python`）。 */
export function defaultRuntimeComponentAppName(component: RuntimeComponentId, runtimeAppName?: string): string {
  const base = runtimeAppName?.trim() || DEFAULT_RUNTIME_PKG_NAME;
  return `${base}-${COMPONENT_APP_SUFFIX[component]}`;
}

/** 跨进程平台标识（不依赖 @types/node，保证 renderer tsc:web 零 Node 类型耦合）。 */
export type RuntimePlatform = "win32" | "darwin" | "linux" | (string & {});

/** 持久化在 `settings.intranetUpdate` 的内网更新与运行环境配置。 */
export interface IntranetUpdateSettings {
  /** PkgStore 服务地址，例如 `http://10.0.0.10:9000`（去尾部斜杠，拒绝 query/hash）。 */
  baseUrl?: string;
  /** 启动后及后台是否静默自动检查更新（缺省 true，仅在配置了 baseUrl 时生效）。 */
  autoCheck?: boolean;
  /** 后台定时检查间隔（分钟；缺省 240 = 每 4 小时；0 = 仅启动时检查；合法范围 15–1440）。 */
  checkIntervalMinutes?: number;
  /** PkgStore 里主程序对应的 `app` 名称（大小写不敏感，缺省 "ChatAnyTime"）。 */
  appName?: string;
  /** PkgStore 里运行时扩展包对应的 `app` 名称（大小写不敏感，缺省 "ChatAnyTime-Runtime"）。 */
  runtimeAppName?: string;
  /** 运行时扩展包自定义存放根目录（缺省落 `%LOCALAPPDATA%/ChatAnyTime/runtime`）。 */
  runtimeInstallDir?: string;
}

/** PkgStore `GET /api/list` 返回的单条安装包记录。 */
export interface PkgStoreItem {
  id: string;
  name: string;
  size: number;
  sha256: string;
  category: string;
  app: string;
  version: string;
  note: string;
  uploader?: string;
  uploaded_at?: string;
}

export interface PkgStoreListResponse {
  ok: boolean;
  items: PkgStoreItem[];
  count: number;
  total_size: number;
  categories: string[];
  error?: string;
}

/** 运行时扩展包根目录的 `manifest.json` 契约。 */
export interface RuntimePackComponentSpec {
  version: string;
  /** 相对于扩展包根目录、需追加到 PATH 尾部的目录列表。 */
  pathEntries: string[];
  /** 主可执行文件相对路径（如 `python/python.exe`、`node/node.exe`）。 */
  executable?: string;
  /** MinGit 的 bash.exe 相对路径（如 `git/usr/bin/bash.exe`）。 */
  bash?: string;
  /** 仅 Python：是否已预装电脑控制所需依赖（pywin32 / pillow / uiautomation）。 */
  computerUseReady?: boolean;
}

export interface RuntimePackManifest {
  schemaVersion: 1;
  packVersion: string;
  platform: RuntimePlatform;
  arch: string;
  builtAt?: string;
  components: {
    git?: RuntimePackComponentSpec;
    python?: RuntimePackComponentSpec;
    node?: RuntimePackComponentSpec;
  };
}

/** 单项工具/运行时的实时探测结果。 */
export type RuntimeToolSource = "system" | "runtime-pack" | "missing";

export interface RuntimeToolProbe {
  source: RuntimeToolSource;
  path?: string;
  version?: string;
  detail?: string;
}

export type RuntimePackSourceKind = "none" | "managed" | "bundled" | "env-override";

/** 单个运行环境组件的激活元信息（支持各组件独立版本与来源）。 */
export interface RuntimeComponentActiveInfo {
  /** 组件自身版本（如 `2.49.0`、`3.12.10`、`22.21.0`）。 */
  version: string;
  /** 来源扩展包版本号（如 `1.0.2`）。 */
  packVersion: string;
  sourceKind: Exclude<RuntimePackSourceKind, "none">;
  dir: string;
  installedAt?: string;
}

/** 当前机器运行环境体检快照 + 激活中的扩展包元数据。 */
export interface RuntimeEnvironmentStatus {
  probedAt?: string;
  installRoot: string;
  sourceKind: RuntimePackSourceKind;
  activeVersion?: string;
  activeDir?: string;
  installedAt?: string;
  /** 主程序同目录下发现的可一键导入的本地运行时包路径（未装扩展包时提示）。 */
  colocatedZipPath?: string;
  components?: {
    git?: string;
    python?: string;
    node?: string;
  };
  /** 按组件维度的精细激活状态（支持仅安装/独立升级/独立移除某一项）。 */
  activeComponents?: Partial<Record<RuntimeComponentId, RuntimeComponentActiveInfo>>;
  tools: {
    git: RuntimeToolProbe;
    bash: RuntimeToolProbe;
    python: RuntimeToolProbe;
    computerUseDeps: RuntimeToolProbe;
    node: RuntimeToolProbe;
    npm: RuntimeToolProbe;
  };
}

/** 主进程 → utility 进程下发的运行时环境补丁（initialize + 热更新共用）。 */
export interface RuntimePackRuntimeBridge {
  activeVersion?: string;
  pathEntries: string[];
  extraEnv: Record<string, string>;
  /** 仅当系统未装 Git Bash 且用户未手配 shellPath 时作为 bash 兜底路径。 */
  fallbackBashPath?: string;
  /** 扩展包里的 python.exe 路径，供电脑控制 Worker 在系统缺 Python/依赖时兜底。 */
  bundledPythonPath?: string;
}

export type AppUpdateStatus = "idle" | "downloading" | "verifying" | "ready" | "installing" | "error";
export type RuntimePackTransferStatus = "idle" | "downloading" | "verifying" | "extracting" | "ready" | "error";

/** 主进程维护、推送给渲染端的「内网更新与运行环境」统一状态快照。 */
export interface IntranetUpdateState {
  config: IntranetUpdateSettings;
  checking: boolean;
  lastCheckedAt?: string;
  connectionOk?: boolean;
  checkError?: string;
  app: {
    currentVersion: string;
    latest?: PkgStoreItem;
    hasUpdate: boolean;
    status: AppUpdateStatus;
    downloadedBytes: number;
    totalBytes: number;
    readyVersion?: string;
    readyFilePath?: string;
    error?: string;
  };
  runtime: {
    env: RuntimeEnvironmentStatus;
    /** 兼容传统三合一整包（若有）。 */
    latest?: PkgStoreItem;
    hasUpdate: boolean;
    /** 按组件拆分后的独立子包远端最新版本（优先使用，按需只下缺项）。 */
    componentLatest?: Partial<Record<RuntimeComponentId, PkgStoreItem>>;
    /** 已通过扩展包安装的各组件是否有远端新版本可单独升级。 */
    componentHasUpdate?: Partial<Record<RuntimeComponentId, boolean>>;
    /** 当前正在下载/解压的目标组件（单组件或批量）。 */
    activeTaskComponent?: RuntimeComponentId | "all";
    status: RuntimePackTransferStatus;
    downloadedBytes: number;
    totalBytes: number;
    progressText?: string;
    error?: string;
  };
}

/** 渲染端 → 主进程命令集合（全部由主进程独占处理，不进入 utility 串行会话队列）。 */
export type IntranetUpdateCommand =
  | { type: "intranet-update.config.save"; requestId: string; config: IntranetUpdateSettings }
  | { type: "intranet-update.config.clear"; requestId: string }
  | { type: "intranet-update.test"; requestId: string; baseUrl?: string }
  | { type: "intranet-update.check"; requestId?: string; silent?: boolean }
  | { type: "intranet-update.app.download"; requestId?: string }
  | { type: "intranet-update.app.cancel" }
  | { type: "intranet-update.app.install"; silent?: boolean }
  | { type: "intranet-update.runtime.download"; requestId?: string; components?: RuntimeComponentId[] }
  | { type: "intranet-update.runtime.cancel" }
  | { type: "intranet-update.runtime.import-local"; requestId?: string; filePath?: string }
  | { type: "intranet-update.runtime.probe"; requestId?: string }
  | { type: "intranet-update.runtime.remove"; requestId?: string; component?: RuntimeComponentId }
  | { type: "intranet-update.runtime.open-dir" }
  | { type: "intranet-update.runtime.choose-dir"; requestId?: string };

export interface IntranetUpdateNotice {
  kind: "ok" | "error" | "info";
  message: string;
}

/** 规范化 PkgStore 基础地址：仅允许 http/https，去尾斜杠，拒绝查询参数与锚点。 */
export function normalizePkgStoreBaseUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().replace(/\/+$/u, "");
  if (!trimmed || !/^https?:\/\//iu.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
    if (parsed.search || parsed.hash) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

/** 规范化后台定时检查间隔（分钟）：0 表示仅启动时，正数钳在 15–1440；非法或未传返回 undefined。 */
export function normalizeCheckIntervalMinutes(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const rounded = Math.round(raw);
  if (rounded <= 0) return 0;
  return Math.min(MAX_AUTO_CHECK_INTERVAL_MINUTES, Math.max(MIN_AUTO_CHECK_INTERVAL_MINUTES, rounded));
}

/** 计算有效的后台定时检查周期（毫秒）；未配置源、关闭自动检查或设为仅启动时返回 undefined。 */
export function resolveAutoCheckIntervalMs(config?: IntranetUpdateSettings): number | undefined {
  if (!config?.baseUrl?.trim() || config.autoCheck === false) return undefined;
  const minutes = normalizeCheckIntervalMinutes(config.checkIntervalMinutes) ?? DEFAULT_AUTO_CHECK_INTERVAL_MINUTES;
  if (minutes <= 0) return undefined;
  return minutes * 60 * 1000;
}

/** 规范化 `settings.intranetUpdate`（`migrateSettings` 与保存命令共用唯一口径）。 */
export function normalizeIntranetUpdateSettings(value: unknown): IntranetUpdateSettings | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const baseUrl = normalizePkgStoreBaseUrl(raw.baseUrl);
  const autoCheck = typeof raw.autoCheck === "boolean" ? raw.autoCheck : undefined;
  const checkIntervalMinutes = normalizeCheckIntervalMinutes(raw.checkIntervalMinutes);
  const appName = typeof raw.appName === "string" && raw.appName.trim() ? raw.appName.trim().slice(0, 80) : undefined;
  const runtimeAppName = typeof raw.runtimeAppName === "string" && raw.runtimeAppName.trim() ? raw.runtimeAppName.trim().slice(0, 80) : undefined;
  const runtimeInstallDir = typeof raw.runtimeInstallDir === "string" && raw.runtimeInstallDir.trim() ? raw.runtimeInstallDir.trim().slice(0, 260) : undefined;

  const result: IntranetUpdateSettings = {
    ...(baseUrl ? { baseUrl } : {}),
    ...(autoCheck !== undefined ? { autoCheck } : {}),
    ...(checkIntervalMinutes !== undefined && checkIntervalMinutes !== DEFAULT_AUTO_CHECK_INTERVAL_MINUTES ? { checkIntervalMinutes } : {}),
    ...(appName && appName !== DEFAULT_APP_PKG_NAME ? { appName } : {}),
    ...(runtimeAppName && runtimeAppName !== DEFAULT_RUNTIME_PKG_NAME ? { runtimeAppName } : {}),
    ...(runtimeInstallDir ? { runtimeInstallDir } : {})
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

interface ParsedSemver {
  parts: number[];
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | undefined {
  const cleaned = raw.trim().replace(/^[vV]/u, "");
  if (!cleaned) return undefined;
  const [mainPart, prePart] = cleaned.split("-", 2);
  const core = (mainPart ?? "").split("+")[0] ?? "";
  if (!/^\d+(?:\.\d+)*$/u.test(core)) return undefined;
  const parts = core.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n))) return undefined;
  const prerelease = prePart ? (prePart.split("+")[0] ?? "").split(".").filter(Boolean) : [];
  return { parts, prerelease };
}

/**
 * 比较两个版本号（支持 `v3.4.0`、`3.4.0-beta.1`、`1.0` 等）。
 * 返回 >0 表示 left > right，<0 表示 left < right，0 表示相等。
 */
export function compareVersions(left: string, right: string): number {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a && !b) return left.localeCompare(right);
  if (!a) return -1;
  if (!b) return 1;
  const len = Math.max(a.parts.length, b.parts.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (a.parts[i] ?? 0) - (b.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // 正式版 > 预发布版
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const preLen = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < preLen; i += 1) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/u.test(x) ? Number.parseInt(x, 10) : undefined;
    const yNum = /^\d+$/u.test(y) ? Number.parseInt(y, 10) : undefined;
    if (xNum !== undefined && yNum !== undefined) {
      if (xNum !== yNum) return xNum - yNum;
    } else if (xNum !== undefined) {
      return -1;
    } else if (yNum !== undefined) {
      return 1;
    } else {
      const cmp = x.localeCompare(y);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

function comparePkgItemsNewestFirst(a: PkgStoreItem, b: PkgStoreItem): number {
  const verDiff = compareVersions(effectiveItemVersion(b), effectiveItemVersion(a));
  if (verDiff !== 0) return verDiff;
  const aTime = a.uploaded_at ?? "";
  const bTime = b.uploaded_at ?? "";
  if (bTime > aTime) return 1;
  if (bTime < aTime) return -1;
  return 0;
}

/** 与 PkgStore `derive_app_version` 同口径：当条目的 version 被留空时从文件名提取点分版本号。 */
function effectiveItemVersion(item: Pick<PkgStoreItem, "name" | "version">): string {
  const explicit = item.version.trim();
  if (explicit) return explicit;
  const stem = item.name.replace(/\.[^.]+$/u, "");
  const match = /\d+(?:\.\d+)+/u.exec(stem);
  return match ? match[0] : "";
}

function matchesPlatformArch(fileName: string, platform: RuntimePlatform, arch: string): boolean {
  const lower = fileName.toLowerCase();
  // 如果文件名未标明任何架构/平台信息，视作通用匹配（如 `ChatAnyTime Setup 3.4.0.exe`）。
  const hasExplicitPlatform = /\b(win|win32|mac|darwin|osx|linux)\b/u.test(lower) || /-(win|mac|darwin|linux)-/u.test(lower);
  const hasExplicitArch = /\b(x64|amd64|arm64|ia32|x86)\b/u.test(lower);
  if (hasExplicitPlatform) {
    if (platform === "win32" && !/(?:win|win32)/u.test(lower)) return false;
    if (platform === "darwin" && !/(?:mac|darwin|osx)/u.test(lower)) return false;
    if (platform === "linux" && !/linux/u.test(lower)) return false;
  }
  if (hasExplicitArch) {
    if (arch === "x64" && !/(?:x64|amd64)/u.test(lower)) return false;
    if (arch === "arm64" && !/arm64/u.test(lower)) return false;
  }
  return true;
}

/**
 * 从 PkgStore 的全量条目中选出最新一版「主程序安装包」。
 * - Windows 要求 `.exe` 结尾；
 * - 优先精确匹配 `app`（忽略大小写）；若采用默认名 `ChatAnyTime`，也兼容文件名以 `ChatAnyTime` 开头的安装包（但排除 runtime 扩展包）。
 */
export function selectLatestAppRelease(
  items: readonly PkgStoreItem[],
  options: { appName?: string; runtimeAppName?: string; platform?: RuntimePlatform; arch?: string } = {}
): PkgStoreItem | undefined {
  const targetApp = (options.appName?.trim() || DEFAULT_APP_PKG_NAME).toLowerCase();
  const runtimeApp = (options.runtimeAppName?.trim() || DEFAULT_RUNTIME_PKG_NAME).toLowerCase();
  const platform = options.platform ?? "win32";
  const arch = options.arch ?? "x64";

  const isInstallerExt = (name: string): boolean => {
    const lower = name.toLowerCase();
    if (platform === "win32") return lower.endsWith(".exe");
    if (platform === "darwin") return lower.endsWith(".dmg") || lower.endsWith(".pkg") || lower.endsWith(".zip");
    return lower.endsWith(".appimage") || lower.endsWith(".deb") || lower.endsWith(".rpm");
  };

  const candidates = items.filter((item) => {
    if (!item.id || !item.name || !effectiveItemVersion(item)) return false;
    if (!isInstallerExt(item.name)) return false;
    if (!matchesPlatformArch(item.name, platform, arch)) return false;
    const itemApp = item.app.trim().toLowerCase();
    if (itemApp === runtimeApp) return false;
    if (itemApp === targetApp) return true;
    // 默认 app 名允许兼容 PkgStore 从文件名自动推断的 "ChatAnyTime Setup" 等前缀
    if (targetApp === DEFAULT_APP_PKG_NAME.toLowerCase()) {
      return (itemApp.startsWith("chatanytime") && !itemApp.includes("runtime"))
        || (item.name.toLowerCase().startsWith("chatanytime") && !item.name.toLowerCase().includes("runtime"));
    }
    return false;
  });

  if (candidates.length === 0) return undefined;
  const best = [...candidates].sort(comparePkgItemsNewestFirst)[0]!;
  return best.version.trim() ? best : { ...best, version: effectiveItemVersion(best) };
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * 识别某 PkgStore 条目是否属于某个单组件运行时子包（git / python / node）。
 * 整包返回 `undefined`，避免与单组件子包互相误匹配。
 */
export function detectRuntimeComponentTag(
  item: Pick<PkgStoreItem, "app" | "name">,
  runtimeAppName?: string
): RuntimeComponentId | undefined {
  const baseLower = (runtimeAppName?.trim() || DEFAULT_RUNTIME_PKG_NAME).toLowerCase();
  const itemApp = item.app.trim().toLowerCase();
  const itemName = item.name.trim().toLowerCase();
  const baseEsc = escapeRegexLiteral(baseLower);

  const appRe = new RegExp(`^${baseEsc}[-_ ]+(git|python|node)$`, "u");
  const appMatch = appRe.exec(itemApp);
  if (appMatch) return appMatch[1] as RuntimeComponentId;

  const nameRe = new RegExp(`^${baseEsc}[-_ ]+(git|python|node)(?:[-_.]|$)`, "u");
  const nameMatch = nameRe.exec(itemName);
  if (nameMatch) return nameMatch[1] as RuntimeComponentId;

  if (baseLower === DEFAULT_RUNTIME_PKG_NAME.toLowerCase()) {
    const defAppMatch = /^chatanytime[-_ ]?runtime[-_ ]+(git|python|node)$/u.exec(itemApp);
    if (defAppMatch) return defAppMatch[1] as RuntimeComponentId;
    const defNameMatch = /^chatanytime[-_ ]?runtime[-_ ]+(git|python|node)(?:[-_.]|$)/u.exec(itemName);
    if (defNameMatch) return defNameMatch[1] as RuntimeComponentId;
  }

  return undefined;
}

/**
 * 从 PkgStore 的全量条目中选出最新一版「三合一运行时整包（.zip）」（自动排除单组件子包）。
 */
export function selectLatestRuntimeRelease(
  items: readonly PkgStoreItem[],
  options: { runtimeAppName?: string; platform?: RuntimePlatform; arch?: string } = {}
): PkgStoreItem | undefined {
  const targetApp = (options.runtimeAppName?.trim() || DEFAULT_RUNTIME_PKG_NAME).toLowerCase();
  const platform = options.platform ?? "win32";
  const arch = options.arch ?? "x64";

  const candidates = items.filter((item) => {
    if (!item.id || !item.name || !effectiveItemVersion(item)) return false;
    if (!item.name.toLowerCase().endsWith(".zip")) return false;
    if (!matchesPlatformArch(item.name, platform, arch)) return false;
    if (detectRuntimeComponentTag(item, options.runtimeAppName)) return false;
    const itemApp = item.app.trim().toLowerCase();
    if (itemApp === targetApp) return true;
    if (targetApp === DEFAULT_RUNTIME_PKG_NAME.toLowerCase()) {
      return /^chatanytime[-_ ]?runtime$/u.test(itemApp) || /^chatanytime[-_ ]?runtime-(?:win|mac|darwin|linux)/u.test(item.name.toLowerCase());
    }
    return false;
  });

  if (candidates.length === 0) return undefined;
  const best = [...candidates].sort(comparePkgItemsNewestFirst)[0]!;
  return best.version.trim() ? best : { ...best, version: effectiveItemVersion(best) };
}

/**
 * 从 PkgStore 的全量条目中按组件分别选出最新一版独立运行时子包（git / python / node）。
 */
export function selectLatestRuntimeComponentReleases(
  items: readonly PkgStoreItem[],
  options: { runtimeAppName?: string; platform?: RuntimePlatform; arch?: string } = {}
): Partial<Record<RuntimeComponentId, PkgStoreItem>> {
  const platform = options.platform ?? "win32";
  const arch = options.arch ?? "x64";
  const buckets: Record<RuntimeComponentId, PkgStoreItem[]> = { git: [], python: [], node: [] };

  for (const item of items) {
    if (!item.id || !item.name || !effectiveItemVersion(item)) continue;
    if (!item.name.toLowerCase().endsWith(".zip")) continue;
    if (!matchesPlatformArch(item.name, platform, arch)) continue;
    const comp = detectRuntimeComponentTag(item, options.runtimeAppName);
    if (!comp) continue;
    buckets[comp].push(item);
  }

  const result: Partial<Record<RuntimeComponentId, PkgStoreItem>> = {};
  for (const comp of RUNTIME_COMPONENT_IDS) {
    const list = buckets[comp];
    if (list.length === 0) continue;
    const best = [...list].sort(comparePkgItemsNewestFirst)[0]!;
    result[comp] = best.version.trim() ? best : { ...best, version: effectiveItemVersion(best) };
  }
  return result;
}

/** 根据实时体检结果计算本机缺失的运行环境组件列表（主进程与 UI 共用唯一口径）。 */
export function getMissingRuntimeComponents(env: Pick<RuntimeEnvironmentStatus, "tools"> | undefined): RuntimeComponentId[] {
  if (!env) return [...RUNTIME_COMPONENT_IDS];
  const missing: RuntimeComponentId[] = [];
  if (env.tools.git.source === "missing" || env.tools.bash.source === "missing") missing.push("git");
  if (env.tools.python.source === "missing" || env.tools.computerUseDeps.source === "missing") missing.push("python");
  if (env.tools.node.source === "missing" || env.tools.npm.source === "missing") missing.push("node");
  return missing;
}

/** 校验解压后的 `manifest.json` 结构与平台匹配度（不触碰文件系统）。 */
export function parseRuntimePackManifest(
  raw: unknown,
  expected?: { platform?: RuntimePlatform; arch?: string }
): { ok: true; manifest: RuntimePackManifest } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "扩展包缺少合法的 manifest.json" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== RUNTIME_MANIFEST_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的扩展包清单版本：${String(obj.schemaVersion ?? "未知")}（当前支持 v${RUNTIME_MANIFEST_SCHEMA_VERSION}）` };
  }
  const packVersion = typeof obj.packVersion === "string" ? obj.packVersion.trim() : "";
  if (!packVersion) return { ok: false, error: "扩展包 manifest.json 缺少 packVersion" };
  const platform = typeof obj.platform === "string" ? obj.platform.trim() : "";
  const arch = typeof obj.arch === "string" ? obj.arch.trim() : "";
  if (!platform || !arch) return { ok: false, error: "扩展包 manifest.json 缺少 platform 或 arch" };
  if (expected?.platform && platform !== expected.platform) {
    return { ok: false, error: `扩展包平台不匹配：包为 ${platform}，当前系统为 ${expected.platform}` };
  }
  if (expected?.arch && arch !== expected.arch) {
    return { ok: false, error: `扩展包架构不匹配：包为 ${arch}，当前系统为 ${expected.arch}` };
  }
  if (!obj.components || typeof obj.components !== "object" || Array.isArray(obj.components)) {
    return { ok: false, error: "扩展包 manifest.json 缺少 components 定义" };
  }
  const compObj = obj.components as Record<string, unknown>;
  const components: RuntimePackManifest["components"] = {};
  for (const key of ["git", "python", "node"] as const) {
    const entry = compObj[key];
    if (entry === undefined) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, error: `扩展包 manifest.json 的 components.${key} 格式无效` };
    }
    const spec = entry as Record<string, unknown>;
    const version = typeof spec.version === "string" ? spec.version.trim() : "";
    const pathEntries = Array.isArray(spec.pathEntries)
      ? spec.pathEntries.filter((p): p is string => typeof p === "string" && p.trim().length > 0).map((p) => p.trim())
      : [];
    if (!version || pathEntries.length === 0) {
      return { ok: false, error: `扩展包 manifest.json 的 components.${key} 缺少 version 或 pathEntries` };
    }
    components[key] = {
      version,
      pathEntries,
      ...(typeof spec.executable === "string" && spec.executable.trim() ? { executable: spec.executable.trim() } : {}),
      ...(typeof spec.bash === "string" && spec.bash.trim() ? { bash: spec.bash.trim() } : {}),
      ...(typeof spec.computerUseReady === "boolean" ? { computerUseReady: spec.computerUseReady } : {})
    };
  }
  if (!components.git && !components.python && !components.node) {
    return { ok: false, error: "扩展包 manifest.json 未声明任何有效组件（git / python / node）" };
  }
  return {
    ok: true,
    manifest: {
      schemaVersion: 1,
      packVersion,
      platform: platform as RuntimePlatform,
      arch,
      ...(typeof obj.builtAt === "string" && obj.builtAt.trim() ? { builtAt: obj.builtAt.trim() } : {}),
      components
    }
  };
}

/** 格式化字节数为人类可读字符串（UI 进度条与卡片复用）。 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}
