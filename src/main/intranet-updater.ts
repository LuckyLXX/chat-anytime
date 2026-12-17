import { existsSync, mkdirSync, openSync, readSync, readdirSync, rmSync, closeSync } from "node:fs";
import { basename, join } from "node:path";
import {
  compareVersions,
  getMissingRuntimeComponents,
  normalizeIntranetUpdateSettings,
  normalizePkgStoreBaseUrl,
  resolveAutoCheckIntervalMs,
  RUNTIME_COMPONENT_IDS,
  RUNTIME_COMPONENT_LABELS,
  selectLatestAppRelease,
  selectLatestRuntimeComponentReleases,
  selectLatestRuntimeRelease,
  type IntranetUpdateCommand,
  type IntranetUpdateNotice,
  type IntranetUpdateSettings,
  type IntranetUpdateState,
  type PkgStoreItem,
  type RuntimeComponentId,
  type RuntimeEnvironmentStatus,
  type RuntimePackRuntimeBridge
} from "../shared/intranet-update.js";
import {
  checkPkgStoreHealth,
  computeFileSha256,
  downloadPkgStoreFile,
  fetchPkgStoreList,
  type FetchLike
} from "./pkgstore-client.js";
import {
  applyRuntimeBridgeToEnv,
  buildRuntimePackBridge,
  cleanupInactiveRuntimeVersions,
  defaultRuntimeInstallRoot,
  installRuntimePackFromZip,
  probeRuntimeEnvironment,
  removeManagedRuntimePack,
  resolveActiveRuntimePack,
  type AppliedRuntimeEnvRecord,
  type ProbeCommandRunner,
  type ResolvedRuntimePack
} from "./runtime-pack.js";

/**
 * 内网自动更新与运行时扩展包总控器（主进程独占）。
 *
 * 职责：
 *  1. 启动前同步解析已安装的运行时扩展包，将 bin 目录追加到主进程 PATH 末尾，
 *     生成 `RuntimePackRuntimeBridge` 供 utility 进程启动与热更新使用；
 *  2. 对接内网 PkgStore (`GET /healthz` / `GET /api/list` / `GET /api/download/<id>`)，
 *     同时检查主程序安装包（.exe）与运行时扩展包（.zip）的新版本；
 *  3. 流式下载 + Range 断点续传 + SHA256/PE 头校验；
 *  4. 主程序安装：把待启动的 NSIS 安装包交给主进程退出钩子（`will-quit` 在所有子进程释放后
 *     再拉起 `--updated /S --force-run` 静默覆盖安装并自动重启，零句柄冲突）；
 *  5. 运行时扩展包安装/本地导入/卸载：原子落盘 + 热更新主进程与 utility 进程环境。
 */

const STARTUP_CHECK_DELAY_MS = 6_000;

export interface PendingAppInstallerLaunch {
  filePath: string;
  args: string[];
  version: string;
}

export interface IntranetUpdaterDeps {
  appVersion: string;
  userDataDir: string;
  resourcesPath?: string;
  exeDir?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  targetEnv?: NodeJS.ProcessEnv;
  startupCheckDelayMs?: number;
  /** 测试专用：覆盖定时检查间隔（毫秒），省略时由 `config.checkIntervalMinutes` 决定。 */
  periodicCheckIntervalMsOverride?: number;
  getConfig(): IntranetUpdateSettings | undefined;
  saveConfig(next: IntranetUpdateSettings | undefined): void;
  pushState(state: IntranetUpdateState, requestId?: string, notice?: IntranetUpdateNotice): void;
  onRuntimeBridgeChanged(bridge: RuntimePackRuntimeBridge): void;
  scheduleInstallOnQuit(plan: PendingAppInstallerLaunch): void;
  chooseLocalZip?(): Promise<string | undefined>;
  chooseInstallDir?(defaultPath: string): Promise<string | undefined>;
  openPath?(targetPath: string): Promise<void>;
  fetchImpl?: FetchLike;
  probeRunner?: ProbeCommandRunner;
  listZipEntries?: (zipPath: string) => Promise<string[]>;
  extractZip?: (zipPath: string, destDir: string) => Promise<void>;
}

function emptyEnvironmentStatus(installRoot: string): RuntimeEnvironmentStatus {
  return {
    installRoot,
    sourceKind: "none",
    tools: {
      git: { source: "missing" },
      bash: { source: "missing" },
      python: { source: "missing" },
      computerUseDeps: { source: "missing" },
      node: { source: "missing" },
      npm: { source: "missing" }
    }
  };
}

function sanitizeFileSegment(raw: string): string {
  const cleaned = basename(raw).replace(/[<>:"/\\|?*\x00-\x1f]+/gu, "_").trim();
  return cleaned || "package.bin";
}

/** 校验 Windows PE 头（MZ），防止下载到错误页面或损坏文件后被当作安装程序执行。 */
export function hasWindowsPeHeader(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const header = Buffer.alloc(2);
    const bytesRead = readSync(fd, header, 0, 2, 0);
    return bytesRead === 2 && header[0] === 0x4d && header[1] === 0x5a;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export function buildNsisUpgradeArgs(silent: boolean): string[] {
  return silent ? ["--updated", "/S", "--force-run"] : ["--updated"];
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "AbortError" || (error as { code?: string }).code === "ABORT_ERR";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class IntranetUpdaterController {
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly targetEnv: NodeJS.ProcessEnv;
  private resolvedPack: ResolvedRuntimePack;
  private currentBridge: RuntimePackRuntimeBridge = { pathEntries: [], extraEnv: {} };
  private appliedEnvRecord: AppliedRuntimeEnvRecord | undefined;
  private state: IntranetUpdateState;
  private appAbort: AbortController | undefined;
  private runtimeAbort: AbortController | undefined;
  private startupTimer: ReturnType<typeof setTimeout> | undefined;
  private periodicTimer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(private readonly deps: IntranetUpdaterDeps) {
    this.platform = deps.platform ?? process.platform;
    this.arch = deps.arch ?? process.arch;
    this.targetEnv = deps.targetEnv ?? process.env;
    const config = deps.getConfig() ?? {};
    const installRoot = defaultRuntimeInstallRoot({
      userDataDir: deps.userDataDir,
      customDir: config.runtimeInstallDir,
      platform: this.platform,
      env: this.targetEnv
    });
    this.resolvedPack = { sourceKind: "none", installRoot };
    this.state = {
      config,
      checking: false,
      app: {
        currentVersion: deps.appVersion,
        hasUpdate: false,
        status: "idle",
        downloadedBytes: 0,
        totalBytes: 0
      },
      runtime: {
        env: emptyEnvironmentStatus(installRoot),
        hasUpdate: false,
        status: "idle",
        downloadedBytes: 0,
        totalBytes: 0
      }
    };
  }

  /**
   * 同步冷启动激活：在 `utilityProcess.fork` 之前调用，确保主进程与所有子进程
   * 立即继承扩展包 PATH 补丁；同时清理上次留下的旧版本目录。
   */
  activateOnStartup(): RuntimePackRuntimeBridge {
    const config = this.deps.getConfig() ?? {};
    const installRoot = defaultRuntimeInstallRoot({
      userDataDir: this.deps.userDataDir,
      customDir: config.runtimeInstallDir,
      platform: this.platform,
      env: this.targetEnv
    });
    cleanupInactiveRuntimeVersions(installRoot);
    return this.refreshActiveRuntimeSync(false);
  }

  /** 启动后异步执行环境体检、延迟静默检查更新，并按配置挂载后台定时巡检。 */
  scheduleBackgroundTasks(): void {
    void this.probeEnvironment();
    const config = this.deps.getConfig() ?? {};
    if (config.baseUrl && config.autoCheck !== false) {
      const delay = this.deps.startupCheckDelayMs ?? STARTUP_CHECK_DELAY_MS;
      this.startupTimer = setTimeout(() => {
        this.startupTimer = undefined;
        if (!this.disposed) {
          void this.checkForUpdates({ silent: true });
        }
      }, delay);
      this.startupTimer.unref?.();
    }
    this.syncPeriodicTimer();
  }

  /** 根据当前配置热同步后台定时检查定时器（保存/清除配置或启动时调用）。 */
  private syncPeriodicTimer(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = undefined;
    }
    if (this.disposed) return;
    const config = this.deps.getConfig() ?? {};
    const resolved = resolveAutoCheckIntervalMs(config);
    if (!resolved) return;
    const intervalMs = this.deps.periodicCheckIntervalMsOverride ?? resolved;
    if (intervalMs <= 0) return;
    this.periodicTimer = setInterval(() => {
      if (this.disposed || this.state.checking) return;
      const appStatus = this.state.app.status;
      if (appStatus === "downloading" || appStatus === "verifying" || appStatus === "installing") return;
      void this.checkForUpdates({ silent: true });
    }, intervalMs);
    this.periodicTimer.unref?.();
  }

  getBridge(): RuntimePackRuntimeBridge {
    return this.currentBridge;
  }

  getState(): IntranetUpdateState {
    return this.cloneState();
  }

  dispose(): void {
    this.disposed = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = undefined;
    }
    this.appAbort?.abort();
    this.runtimeAbort?.abort();
  }

  /** 主进程命令路由入口；返回 true 表示命令已消费。 */
  handleCommand(command: IntranetUpdateCommand | { type: string }): boolean {
    if (!command.type.startsWith("intranet-update.")) return false;
    const typed = command as IntranetUpdateCommand;
    switch (typed.type) {
      case "intranet-update.config.save":
        void this.saveConfigCommand(typed.config, typed.requestId);
        return true;
      case "intranet-update.config.clear":
        void this.clearConfigCommand(typed.requestId);
        return true;
      case "intranet-update.test":
        void this.testConnection(typed.baseUrl, typed.requestId);
        return true;
      case "intranet-update.check":
        void this.checkForUpdates({ requestId: typed.requestId, silent: typed.silent === true });
        return true;
      case "intranet-update.app.download":
        void this.downloadAppUpdate(typed.requestId);
        return true;
      case "intranet-update.app.cancel":
        this.cancelAppDownload();
        return true;
      case "intranet-update.app.install":
        void this.installAppUpdate(typed.silent !== false);
        return true;
      case "intranet-update.runtime.download":
        void this.downloadAndInstallRuntimePack(typed.requestId, typed.components);
        return true;
      case "intranet-update.runtime.cancel":
        this.cancelRuntimeDownload();
        return true;
      case "intranet-update.runtime.import-local":
        void this.importLocalRuntimePack(typed.filePath, typed.requestId);
        return true;
      case "intranet-update.runtime.probe":
        void this.probeEnvironment(typed.requestId);
        return true;
      case "intranet-update.runtime.remove":
        void this.removeRuntimePack(typed.requestId, typed.component);
        return true;
      case "intranet-update.runtime.open-dir":
        void this.openRuntimeDir();
        return true;
      case "intranet-update.runtime.choose-dir":
        void this.chooseRuntimeDir(typed.requestId);
        return true;
      default:
        return false;
    }
  }

  private cloneState(): IntranetUpdateState {
    const clonedActiveComponents = this.state.runtime.env.activeComponents
      ? Object.fromEntries(
          Object.entries(this.state.runtime.env.activeComponents).map(([k, v]) => [k, v ? { ...v } : v])
        )
      : undefined;
    const clonedComponentLatest = this.state.runtime.componentLatest
      ? Object.fromEntries(
          Object.entries(this.state.runtime.componentLatest).map(([k, v]) => [k, v ? { ...v } : v])
        )
      : undefined;
    return {
      ...this.state,
      config: { ...this.state.config },
      app: { ...this.state.app, ...(this.state.app.latest ? { latest: { ...this.state.app.latest } } : {}) },
      runtime: {
        ...this.state.runtime,
        env: {
          ...this.state.runtime.env,
          ...(this.state.runtime.env.components ? { components: { ...this.state.runtime.env.components } } : {}),
          ...(clonedActiveComponents ? { activeComponents: clonedActiveComponents } : {}),
          tools: {
            git: { ...this.state.runtime.env.tools.git },
            bash: { ...this.state.runtime.env.tools.bash },
            python: { ...this.state.runtime.env.tools.python },
            computerUseDeps: { ...this.state.runtime.env.tools.computerUseDeps },
            node: { ...this.state.runtime.env.tools.node },
            npm: { ...this.state.runtime.env.tools.npm }
          }
        },
        ...(this.state.runtime.latest ? { latest: { ...this.state.runtime.latest } } : {}),
        ...(clonedComponentLatest ? { componentLatest: clonedComponentLatest } : {}),
        ...(this.state.runtime.componentHasUpdate ? { componentHasUpdate: { ...this.state.runtime.componentHasUpdate } } : {})
      }
    };
  }

  private emit(requestId?: string, notice?: IntranetUpdateNotice): void {
    if (this.disposed) return;
    this.deps.pushState(this.cloneState(), requestId, notice);
  }

  private refreshActiveRuntimeSync(notifyUtility: boolean): RuntimePackRuntimeBridge {
    const config = this.deps.getConfig() ?? {};
    this.state.config = { ...config };
    this.resolvedPack = resolveActiveRuntimePack({
      userDataDir: this.deps.userDataDir,
      customDir: config.runtimeInstallDir,
      resourcesPath: this.deps.resourcesPath,
      platform: this.platform,
      arch: this.arch,
      env: this.targetEnv
    });
    this.currentBridge = buildRuntimePackBridge(this.resolvedPack);
    this.appliedEnvRecord = applyRuntimeBridgeToEnv(
      this.targetEnv,
      this.currentBridge,
      this.appliedEnvRecord,
      this.platform
    );
    this.state.runtime.env = {
      ...this.state.runtime.env,
      installRoot: this.resolvedPack.installRoot,
      sourceKind: this.resolvedPack.sourceKind,
      activeVersion: this.resolvedPack.activeVersion,
      activeDir: this.resolvedPack.activeDir,
      installedAt: this.resolvedPack.installedAt
    };
    this.recomputeRuntimeHasUpdate();
    if (notifyUtility) {
      this.deps.onRuntimeBridgeChanged(this.currentBridge);
    }
    return this.currentBridge;
  }

  private recomputeRuntimeHasUpdate(): void {
    const componentLatest = this.state.runtime.componentLatest ?? {};
    const componentHasUpdate: Partial<Record<RuntimeComponentId, boolean>> = {};
    let anyComponentUpgrade = false;
    for (const comp of RUNTIME_COMPONENT_IDS) {
      const remote = componentLatest[comp];
      const activeComp = this.resolvedPack.components?.[comp];
      if (remote && activeComp && compareVersions(remote.version, activeComp.packVersion) > 0) {
        componentHasUpdate[comp] = true;
        anyComponentUpgrade = true;
      } else if (remote) {
        componentHasUpdate[comp] = false;
      }
    }
    this.state.runtime.componentHasUpdate = Object.keys(componentHasUpdate).length > 0 ? componentHasUpdate : undefined;

    const latest = this.state.runtime.latest;
    const hasSplitPackages = Object.keys(componentLatest).length > 0;
    if (anyComponentUpgrade) {
      this.state.runtime.hasUpdate = true;
      return;
    }
    if (latest) {
      const active = this.resolvedPack.activeVersion;
      if (!hasSplitPackages) {
        this.state.runtime.hasUpdate = !active || compareVersions(latest.version, active) > 0;
        return;
      }
      this.state.runtime.hasUpdate = Boolean(active && compareVersions(latest.version, active) > 0);
      return;
    }
    this.state.runtime.hasUpdate = false;
  }

  private async saveConfigCommand(incoming: IntranetUpdateSettings, requestId: string): Promise<void> {
    const rawUrl = incoming.baseUrl?.trim() ?? "";
    if (rawUrl && !normalizePkgStoreBaseUrl(rawUrl)) {
      this.emit(requestId, {
        kind: "error",
        message: "内网更新地址不合法：请填写 http:// 或 https:// 开头的 PkgStore 地址（不要带查询参数）"
      });
      return;
    }
    const prevDir = this.deps.getConfig()?.runtimeInstallDir;
    const merged = normalizeIntranetUpdateSettings({
      ...this.deps.getConfig(),
      ...incoming,
      baseUrl: rawUrl || undefined
    });
    this.deps.saveConfig(merged);
    this.state.config = { ...(merged ?? {}) };
    this.state.checkError = undefined;
    this.syncPeriodicTimer();
    if (merged?.runtimeInstallDir !== prevDir) {
      this.refreshActiveRuntimeSync(true);
      await this.probeEnvironment();
    }
    if (!merged?.baseUrl) {
      this.state.connectionOk = undefined;
      this.state.app.latest = undefined;
      this.state.app.hasUpdate = false;
      this.state.runtime.latest = undefined;
      this.state.runtime.componentLatest = undefined;
      this.state.runtime.componentHasUpdate = undefined;
      this.state.runtime.hasUpdate = false;
      this.emit(requestId, { kind: "ok", message: "更新设置已保存" });
      return;
    }
    this.emit(requestId, { kind: "ok", message: "已保存内网更新源，正在检查更新…" });
    await this.checkForUpdates({ requestId, silent: false });
  }

  private async clearConfigCommand(requestId: string): Promise<void> {
    const current = this.deps.getConfig();
    const preserved = current?.runtimeInstallDir
      ? normalizeIntranetUpdateSettings({ runtimeInstallDir: current.runtimeInstallDir })
      : undefined;
    this.deps.saveConfig(preserved);
    this.state.config = { ...(preserved ?? {}) };
    this.syncPeriodicTimer();
    this.state.connectionOk = undefined;
    this.state.checkError = undefined;
    this.state.app.latest = undefined;
    this.state.app.hasUpdate = false;
    this.state.runtime.latest = undefined;
    this.state.runtime.componentLatest = undefined;
    this.state.runtime.componentHasUpdate = undefined;
    this.state.runtime.hasUpdate = false;
    this.emit(requestId, { kind: "info", message: "已清除内网更新源地址" });
  }

  private async testConnection(baseUrlOverride: string | undefined, requestId: string): Promise<void> {
    const targetUrl = baseUrlOverride?.trim() || this.deps.getConfig()?.baseUrl;
    if (!targetUrl) {
      this.emit(requestId, { kind: "error", message: "请先填写 PkgStore 服务地址" });
      return;
    }
    const res = await checkPkgStoreHealth(targetUrl, { fetchImpl: this.deps.fetchImpl });
    this.state.connectionOk = res.ok;
    this.state.checkError = res.ok ? undefined : res.error;
    this.emit(requestId, res.ok
      ? { kind: "ok", message: `PkgStore 连接正常（${res.latencyMs} ms）` }
      : { kind: "error", message: res.error ?? "连接失败" });
  }

  async checkForUpdates(options: { requestId?: string; silent?: boolean } = {}): Promise<void> {
    const config = this.deps.getConfig() ?? {};
    const baseUrl = config.baseUrl?.trim();
    if (!baseUrl) {
      if (!options.silent) {
        this.emit(options.requestId, { kind: "error", message: "尚未配置内网 PkgStore 服务地址" });
      }
      return;
    }
    if (this.state.checking) return;
    this.state.checking = true;
    this.state.checkError = undefined;
    this.emit(options.requestId);

    try {
      const list = await fetchPkgStoreList(baseUrl, { fetchImpl: this.deps.fetchImpl });
      this.state.connectionOk = true;
      this.state.lastCheckedAt = new Date().toISOString();

      const latestApp = selectLatestAppRelease(list.items, {
        appName: config.appName,
        runtimeAppName: config.runtimeAppName,
        platform: this.platform,
        arch: this.arch
      });
      this.state.app.latest = latestApp;
      this.state.app.hasUpdate = Boolean(latestApp && compareVersions(latestApp.version, this.deps.appVersion) > 0);

      // 若该版本的安装包已经下载并校验落盘过，直接恢复 ready 态，避免重复下载；
      // 若服务端同版本被重新上传覆盖（SHA256 变更）或出了更新版本，则失效旧的 ready 态。
      if (this.state.app.status !== "downloading" && this.state.app.status !== "installing") {
        let restoredReady = false;
        if (latestApp && this.state.app.hasUpdate) {
          const pendingPath = this.pendingAppInstallerPath(latestApp.version, latestApp.name);
          if (existsSync(pendingPath)) {
            const okHash = !latestApp.sha256 || (await computeFileSha256(pendingPath)) === latestApp.sha256.toLowerCase();
            if (okHash) {
              this.state.app.status = "ready";
              this.state.app.readyVersion = latestApp.version;
              this.state.app.readyFilePath = pendingPath;
              this.state.app.downloadedBytes = latestApp.size;
              this.state.app.totalBytes = latestApp.size;
              restoredReady = true;
            }
          }
        }
        if (!restoredReady && this.state.app.status === "ready") {
          this.state.app.status = "idle";
          this.state.app.readyVersion = undefined;
          this.state.app.readyFilePath = undefined;
          this.state.app.downloadedBytes = 0;
          this.state.app.totalBytes = 0;
        }
      }

      const latestRuntime = selectLatestRuntimeRelease(list.items, {
        runtimeAppName: config.runtimeAppName,
        platform: this.platform,
        arch: this.arch
      });
      const componentLatest = selectLatestRuntimeComponentReleases(list.items, {
        runtimeAppName: config.runtimeAppName,
        platform: this.platform,
        arch: this.arch
      });
      this.state.runtime.latest = latestRuntime;
      this.state.runtime.componentLatest = Object.keys(componentLatest).length > 0 ? componentLatest : undefined;
      this.recomputeRuntimeHasUpdate();

      let notice: IntranetUpdateNotice | undefined;
      if (!options.silent) {
        if (this.state.app.hasUpdate && latestApp) {
          notice = { kind: "ok", message: `发现主程序新版本 v${latestApp.version}` };
        } else if (this.state.runtime.hasUpdate) {
          const upgradedComps = RUNTIME_COMPONENT_IDS.filter((c) => this.state.runtime.componentHasUpdate?.[c]);
          if (upgradedComps.length > 0) {
            const labels = upgradedComps.map((c) => RUNTIME_COMPONENT_LABELS[c]).join("、");
            notice = { kind: "info", message: `主程序已是最新；发现运行环境组件更新（${labels}）` };
          } else if (latestRuntime) {
            notice = { kind: "info", message: `主程序已是最新；发现运行时扩展包 v${latestRuntime.version}` };
          }
        } else {
          notice = { kind: "ok", message: "已是最新版本" };
        }
      }
      this.state.checking = false;
      this.emit(options.requestId, notice);
    } catch (error) {
      this.state.checking = false;
      this.state.connectionOk = false;
      this.state.checkError = errorText(error);
      this.emit(
        options.requestId,
        options.silent ? undefined : { kind: "error", message: `检查更新失败：${errorText(error)}` }
      );
    }
  }

  private pendingAppDir(version: string): string {
    const safeVer = version.replace(/[^A-Za-z0-9._-]+/gu, "-") || "latest";
    return join(this.deps.userDataDir, "updates", "pending", safeVer);
  }

  private pendingAppInstallerPath(version: string, fileName: string): string {
    return join(this.pendingAppDir(version), sanitizeFileSegment(fileName));
  }

  private cleanupOldPendingInstallers(keepVersion: string): void {
    const pendingRoot = join(this.deps.userDataDir, "updates", "pending");
    if (!existsSync(pendingRoot)) return;
    const keepDir = keepVersion.replace(/[^A-Za-z0-9._-]+/gu, "-") || "latest";
    try {
      for (const entry of readdirSync(pendingRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== keepDir) {
          rmSync(join(pendingRoot, entry.name), { recursive: true, force: true });
        }
      }
    } catch {
      // ignore
    }
  }

  async downloadAppUpdate(requestId?: string): Promise<void> {
    const config = this.deps.getConfig() ?? {};
    const baseUrl = config.baseUrl?.trim();
    const item = this.state.app.latest;
    if (!baseUrl || !item) {
      this.emit(requestId, { kind: "error", message: "当前没有可下载的主程序更新，请先检查更新" });
      return;
    }
    if (this.state.app.status === "downloading" || this.state.app.status === "verifying") return;

    this.appAbort?.abort();
    const abort = new AbortController();
    this.appAbort = abort;

    const destPath = this.pendingAppInstallerPath(item.version, item.name);
    this.state.app.status = "downloading";
    this.state.app.error = undefined;
    this.state.app.downloadedBytes = 0;
    this.state.app.totalBytes = item.size;
    this.emit(requestId);

    try {
      const result = await downloadPkgStoreFile({
        baseUrl,
        item,
        destPath,
        signal: abort.signal,
        fetchImpl: this.deps.fetchImpl,
        onProgress: ({ downloadedBytes, totalBytes }) => {
          this.state.app.downloadedBytes = downloadedBytes;
          this.state.app.totalBytes = totalBytes;
          this.emit();
        }
      });

      this.state.app.status = "verifying";
      this.emit();

      if (this.platform === "win32" && !hasWindowsPeHeader(result.filePath)) {
        rmSync(result.filePath, { force: true });
        throw new Error("下载的安装包不是有效的 Windows 可执行文件（PE 头校验失败）");
      }

      this.cleanupOldPendingInstallers(item.version);
      this.state.app.status = "ready";
      this.state.app.readyVersion = item.version;
      this.state.app.readyFilePath = result.filePath;
      this.state.app.downloadedBytes = result.size;
      this.state.app.totalBytes = result.size;
      this.emit(requestId, { kind: "ok", message: `v${item.version} 已下载并校验通过，点击「立即重启并更新」即可完成升级` });
    } catch (error) {
      if (isAbortError(error)) {
        this.state.app.status = "idle";
        this.emit(requestId, { kind: "info", message: "已暂停主程序更新下载（下次可断点续传）" });
      } else {
        this.state.app.status = "error";
        this.state.app.error = errorText(error);
        this.emit(requestId, { kind: "error", message: `下载更新失败：${errorText(error)}` });
      }
    } finally {
      if (this.appAbort === abort) this.appAbort = undefined;
    }
  }

  cancelAppDownload(): void {
    this.appAbort?.abort();
  }

  async installAppUpdate(silent = true): Promise<void> {
    const filePath = this.state.app.readyFilePath;
    const version = this.state.app.readyVersion ?? this.state.app.latest?.version ?? "";
    if (!filePath || !existsSync(filePath)) {
      this.state.app.status = "idle";
      this.state.app.readyFilePath = undefined;
      this.emit(undefined, { kind: "error", message: "待安装文件不存在，请重新下载更新" });
      return;
    }

    const expectedSha = this.state.app.latest?.version === version ? this.state.app.latest.sha256.trim().toLowerCase() : "";
    if (expectedSha) {
      const actual = await computeFileSha256(filePath);
      if (actual !== expectedSha) {
        rmSync(filePath, { force: true });
        this.state.app.status = "error";
        this.state.app.readyFilePath = undefined;
        this.state.app.error = "安装前 SHA256 复核失败，文件可能已被修改";
        this.emit(undefined, { kind: "error", message: this.state.app.error });
        return;
      }
    }

    if (this.platform === "win32" && !hasWindowsPeHeader(filePath)) {
      this.state.app.status = "error";
      this.state.app.error = "安装包格式校验失败（非有效 Windows 可执行文件）";
      this.emit(undefined, { kind: "error", message: this.state.app.error });
      return;
    }

    this.state.app.status = "installing";
    this.emit(undefined, { kind: "info", message: `正在退出并安装 v${version}…` });
    this.deps.scheduleInstallOnQuit({
      filePath,
      args: buildNsisUpgradeArgs(silent),
      version
    });
  }

  async downloadAndInstallRuntimePack(requestId?: string, requestedComponents?: RuntimeComponentId[]): Promise<void> {
    const config = this.deps.getConfig() ?? {};
    const baseUrl = config.baseUrl?.trim();
    if (!baseUrl) {
      this.emit(requestId, { kind: "error", message: "尚未配置内网 PkgStore 服务地址，请先配置或使用本地导入" });
      return;
    }
    if (this.state.runtime.status === "downloading" || this.state.runtime.status === "extracting") return;

    const componentLatest = this.state.runtime.componentLatest ?? {};
    const fullLatest = this.state.runtime.latest;
    const validRequested = Array.isArray(requestedComponents)
      ? [...new Set(requestedComponents.filter((c): c is RuntimeComponentId => RUNTIME_COMPONENT_IDS.includes(c)))]
      : undefined;

    type DownloadTask = { label: string; component?: RuntimeComponentId; item: PkgStoreItem };
    const queue: DownloadTask[] = [];

    if (validRequested && validRequested.length > 0) {
      const missingRemote: RuntimeComponentId[] = [];
      for (const comp of validRequested) {
        const item = componentLatest[comp];
        if (item) {
          queue.push({ label: RUNTIME_COMPONENT_LABELS[comp], component: comp, item });
        } else {
          missingRemote.push(comp);
        }
      }
      if (missingRemote.length > 0) {
        if (fullLatest) {
          queue.length = 0;
          queue.push({ label: "完整运行时扩展包", item: fullLatest });
        } else {
          const labels = missingRemote.map((c) => RUNTIME_COMPONENT_LABELS[c]).join("、");
          this.emit(requestId, {
            kind: "error",
            message: `PkgStore 中未找到「${labels}」对应的运行时子包，请先检查更新或使用本地导入`
          });
          return;
        }
      }
    } else {
      // 未指定组件：若 PkgStore 有拆分子包，优先按需仅下载缺失项与待升级项；否则退回整包
      const availableSplitComps = RUNTIME_COMPONENT_IDS.filter((c) => Boolean(componentLatest[c]));
      if (availableSplitComps.length > 0) {
        const missingComps = getMissingRuntimeComponents(this.state.runtime.env);
        const upgradeComps = RUNTIME_COMPONENT_IDS.filter((c) => this.state.runtime.componentHasUpdate?.[c]);
        const needed = [...new Set([...missingComps, ...upgradeComps])].filter((c) => Boolean(componentLatest[c]));
        const targets = needed.length > 0 ? needed : (fullLatest ? [] : availableSplitComps);
        if (targets.length > 0) {
          for (const comp of targets) {
            queue.push({ label: RUNTIME_COMPONENT_LABELS[comp], component: comp, item: componentLatest[comp]! });
          }
        } else if (fullLatest) {
          queue.push({ label: "完整运行时扩展包", item: fullLatest });
        }
      } else if (fullLatest) {
        queue.push({ label: "完整运行时扩展包", item: fullLatest });
      }
    }

    if (queue.length === 0) {
      this.emit(requestId, { kind: "error", message: "PkgStore 中未找到可用的运行时扩展包，请先检查更新或使用本地导入" });
      return;
    }

    this.runtimeAbort?.abort();
    const abort = new AbortController();
    this.runtimeAbort = abort;

    const totalBytesAll = queue.reduce((sum, task) => sum + Math.max(0, task.item.size), 0);
    const activeTaskComponent: RuntimeComponentId | "all" =
      queue.length === 1 && queue[0]!.component ? queue[0]!.component : "all";
    this.state.runtime.activeTaskComponent = activeTaskComponent;
    this.state.runtime.status = "downloading";
    this.state.runtime.error = undefined;
    this.state.runtime.downloadedBytes = 0;
    this.state.runtime.totalBytes = totalBytesAll;
    this.state.runtime.progressText =
      queue.length === 1
        ? `正在下载 ${queue[0]!.label} v${queue[0]!.item.version}…`
        : `正在按需下载 ${queue.length} 项运行环境…`;
    this.emit(requestId);

    let completedBytes = 0;
    const installedLabels: string[] = [];

    try {
      for (let i = 0; i < queue.length; i += 1) {
        const task = queue[i]!;
        const stepTag = queue.length > 1 ? `（${i + 1}/${queue.length}）` : "";
        const cachePath = join(this.deps.userDataDir, "updates", "runtime-cache", sanitizeFileSegment(task.item.name));
        this.state.runtime.status = "downloading";
        this.state.runtime.progressText = `正在下载 ${task.label} v${task.item.version}${stepTag}…`;
        this.emit();

        const downloaded = await downloadPkgStoreFile({
          baseUrl,
          item: task.item,
          destPath: cachePath,
          signal: abort.signal,
          fetchImpl: this.deps.fetchImpl,
          onProgress: ({ downloadedBytes, totalBytes }) => {
            const effectiveItemTotal = totalBytes > 0 ? totalBytes : task.item.size;
            this.state.runtime.downloadedBytes = completedBytes + downloadedBytes;
            this.state.runtime.totalBytes = Math.max(totalBytesAll, completedBytes + effectiveItemTotal);
            this.emit();
          }
        });
        completedBytes += downloaded.size;

        const outcome = await this.installRuntimeZipInternal(
          downloaded.filePath,
          task.item.sha256 || undefined,
          `${task.label}${stepTag}`
        );
        try {
          rmSync(downloaded.filePath, { force: true });
        } catch {
          // ignore cache cleanup error
        }
        const compNames = outcome.installedComponents.map((c) => RUNTIME_COMPONENT_LABELS[c]);
        installedLabels.push(...(compNames.length > 0 ? compNames : [task.label]));
      }

      this.refreshActiveRuntimeSync(true);
      await this.probeEnvironment();
      this.state.runtime.status = "ready";
      this.state.runtime.activeTaskComponent = undefined;
      this.state.runtime.progressText = undefined;
      this.state.runtime.error = undefined;
      const summary = [...new Set(installedLabels)].join("、");
      this.emit(requestId, {
        kind: "ok",
        message: `运行环境已启用：${summary}（已热生效，已打开的旧终端窗口重开即可）`
      });
    } catch (error) {
      this.state.runtime.activeTaskComponent = undefined;
      if (installedLabels.length > 0) {
        this.refreshActiveRuntimeSync(true);
        await this.probeEnvironment();
      }
      if (isAbortError(error)) {
        this.state.runtime.status = "idle";
        this.state.runtime.progressText = undefined;
        this.emit(requestId, { kind: "info", message: "已暂停运行环境下载（下次可断点续传）" });
      } else {
        this.state.runtime.status = "error";
        this.state.runtime.progressText = undefined;
        this.state.runtime.error = errorText(error);
        this.emit(requestId, { kind: "error", message: `安装运行环境失败：${errorText(error)}` });
      }
    } finally {
      if (this.runtimeAbort === abort) this.runtimeAbort = undefined;
    }
  }

  cancelRuntimeDownload(): void {
    this.runtimeAbort?.abort();
  }

  async importLocalRuntimePack(explicitPath: string | undefined, requestId?: string): Promise<void> {
    if (this.state.runtime.status === "downloading" || this.state.runtime.status === "extracting") return;
    let filePath = explicitPath?.trim();
    if (!filePath) {
      if (!this.deps.chooseLocalZip) {
        this.emit(requestId, { kind: "error", message: "当前环境不支持文件选择框" });
        return;
      }
      filePath = await this.deps.chooseLocalZip();
      if (!filePath) return;
    }
    this.state.runtime.error = undefined;
    this.state.runtime.activeTaskComponent = "all";
    try {
      await this.applyRuntimeZip(filePath, undefined, requestId);
    } catch (error) {
      this.state.runtime.status = "error";
      this.state.runtime.activeTaskComponent = undefined;
      this.state.runtime.progressText = undefined;
      this.state.runtime.error = errorText(error);
      this.emit(requestId, { kind: "error", message: `导入运行时扩展包失败：${errorText(error)}` });
    }
  }

  private async installRuntimeZipInternal(
    zipPath: string,
    expectedSha256: string | undefined,
    label?: string
  ) {
    const installRoot = this.resolvedPack.installRoot;
    return installRuntimePackFromZip({
      zipPath,
      installRoot,
      expectedSha256,
      platform: this.platform,
      arch: this.arch,
      listZipEntries: this.deps.listZipEntries,
      extractZip: this.deps.extractZip,
      onPhase: (phase, detail) => {
        this.state.runtime.status = phase;
        this.state.runtime.progressText = label
          ? `${phase === "verifying" ? "正在校验" : "正在解压"} ${label}…`
          : detail;
        this.emit();
      }
    });
  }

  private async applyRuntimeZip(zipPath: string, expectedSha256: string | undefined, requestId?: string): Promise<void> {
    const outcome = await this.installRuntimeZipInternal(zipPath, expectedSha256);

    this.refreshActiveRuntimeSync(true);
    await this.probeEnvironment();
    this.state.runtime.status = "ready";
    this.state.runtime.activeTaskComponent = undefined;
    this.state.runtime.progressText = undefined;
    this.state.runtime.error = undefined;
    const summary = outcome.installedComponents.map((c) => RUNTIME_COMPONENT_LABELS[c]).join("、") || "运行环境";
    this.emit(requestId, {
      kind: "ok",
      message: `运行时扩展包 v${outcome.manifest.packVersion} 已启用（${summary} 已热生效，已打开的旧终端窗口重开即可）`
    });
  }

  async probeEnvironment(requestId?: string): Promise<void> {
    const report = await probeRuntimeEnvironment({
      resolved: this.resolvedPack,
      bridge: this.currentBridge,
      env: this.targetEnv,
      platform: this.platform,
      arch: this.arch,
      exeDir: this.deps.exeDir,
      runCommand: this.deps.probeRunner
    });
    this.state.runtime.env = report;
    this.recomputeRuntimeHasUpdate();
    this.emit(requestId);
  }

  private async removeRuntimePack(requestId?: string, component?: RuntimeComponentId): Promise<void> {
    if (component) {
      const target = this.resolvedPack.components?.[component];
      if (!target || target.sourceKind !== "managed") {
        this.emit(requestId, {
          kind: "info",
          message: `当前未启用用户托管的 ${RUNTIME_COMPONENT_LABELS[component]} 扩展包`
        });
        return;
      }
      removeManagedRuntimePack(this.resolvedPack.installRoot, component);
      this.refreshActiveRuntimeSync(true);
      await this.probeEnvironment();
      this.state.runtime.status = "idle";
      this.emit(requestId, {
        kind: "ok",
        message: `已移除托管的 ${RUNTIME_COMPONENT_LABELS[component]} 扩展包（若个别文件正被占用将在下次重启时自动清理）`
      });
      return;
    }

    const hasManaged = Object.values(this.resolvedPack.components ?? {}).some((c) => c?.sourceKind === "managed")
      || this.resolvedPack.sourceKind === "managed";
    if (!hasManaged) {
      this.emit(requestId, { kind: "info", message: "当前未启用用户导入的托管扩展包" });
      return;
    }
    removeManagedRuntimePack(this.resolvedPack.installRoot);
    this.refreshActiveRuntimeSync(true);
    await this.probeEnvironment();
    this.state.runtime.status = "idle";
    this.emit(requestId, { kind: "ok", message: "已移除全部托管运行时扩展包（若个别文件正被占用将在下次重启时自动清理）" });
  }

  private async openRuntimeDir(): Promise<void> {
    const dir = this.resolvedPack.installRoot;
    try {
      mkdirSync(dir, { recursive: true });
      await this.deps.openPath?.(dir);
    } catch {
      // ignore
    }
  }

  private async chooseRuntimeDir(requestId?: string): Promise<void> {
    if (!this.deps.chooseInstallDir) return;
    const picked = await this.deps.chooseInstallDir(this.resolvedPack.installRoot);
    if (!picked) return;
    const next = normalizeIntranetUpdateSettings({
      ...this.deps.getConfig(),
      runtimeInstallDir: picked
    });
    this.deps.saveConfig(next);
    this.refreshActiveRuntimeSync(true);
    await this.probeEnvironment();
    this.emit(requestId, { kind: "ok", message: `运行时扩展包目录已切换为 ${picked}` });
  }
}
