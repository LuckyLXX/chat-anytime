import { spawn as spawnChild } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeTheme, Notification, powerMonitor, protocol, safeStorage, session, shell, utilityProcess, type UtilityProcess } from "electron";
import { spawn } from "node-pty";
import appIconPath from "./assets/icon.ico?asset";
import { resolveBundledDrawioDir, resolveBundledGalleryDir, resolveBundledSkillsDir, resolveBundledSubagentsDir, resolveBundledThemesDir, resolveBundledToolsDir } from "./bundled-skills.js";
import { BUNDLED_GALLERY_THUMB_PREFIX, readBundledGalleryThumb } from "./bundled-gallery.js";
import { isDrawioAssetUrl, serveDrawioAsset } from "./drawio-protocol.js";
import { migrateSettings, mergeBrowserSettings, normalizeGalleryMarket, normalizeIntranetStore, normalizeJev, normalizeMemory, normalizeThemeMarket, normalizeVision, withBrowserDownloadPrefs } from "./settings.js";
import { normalizeCodexCliSettings } from "../shared/codex.js";
import { normalizeCompactionSettings } from "../shared/compaction.js";
import { normalizePastedTextFoldSettings } from "../shared/pasted-text.js";
import { normalizeAntigravityCliSettings } from "../shared/antigravity.js";
import { normalizePersonalSettings, normalizePersonalWorkspaceKey, PERSONAL_HOME_DIR_NAME, resolvePersonalDisplayName } from "../shared/personal.js";
import { manualDownloadPrefs } from "./browser-manual-download.js";
import { mergeSavedAppearance, settingsForRenderer } from "./appearance-assets.js";
import { createSettingsPersistence, diffSettings, readSettingsFile, settingsPath as settingsFilePath, type SettingsPersistence } from "./settings-store.js";
import { pruneSessionPaths, setArchivedSessionPaths, togglePinnedSessionPath } from "./session-scope.js";
import { collectPromptAttachments, workspaceRelativeAttachment } from "./attachments.js";
import type { AttachmentImportOutcome, AttachmentImportRequest, BrowserDownloadPrefs, BrowserPreviewCommand, BrowserPreviewState, DesktopBootstrap, DesktopSettings, FileApplicationInfo, GalleryServiceProbe, ImChannelKind, OfficePdfConvertResult, ResourceCatalog, RuntimeCommand, RuntimeMessage, RuntimeSnapshot, SshAutomationRequest, SshAutomationResult, SshBatchCommand, SshBatchSummary, SshCommand, SshCommandResult, SshEventData, SshTriageCommand, SshRevealEvent, TerminalCommand, TerminalEventData, WorkspaceDirectoryListing, WorkspaceEntryResult, WorkspaceFilePreview, WorkspaceFileSearchResult, WorkspaceFileStat, WorkspaceFileWriteResult } from "../shared/protocol.js";
import { PREVIEW_FILE_SCHEME, isPanelWorkHost, parseOfficePdfPreviewUrl, parseWorkspaceFilePreviewUrl } from "../shared/protocol.js";
import { FileApplicationsService } from "./file-applications.js";
import { OfficePdfConverter } from "./office-pdf-converter.js";
import { createMainSnapshotCache } from "./snapshot-baselines.js";
import { isThemeAssetUrl, parseThemeAssetUrl } from "../shared/theme-assets.js";
import type { ThemeImportOutcome } from "../shared/theme-assets.js";
import { serveThemeAsset, setBundledThemesDir, migrateInlineThemeAssets, reconcileThemeAssetDirs, themeAssetsDirFor, resolveThemeAgentDir, importThemeCssFile, importThemeDirectory, promoteThemeScope } from "./theme-assets.js";
import * as themeMarketClient from "./theme-market-client.js";
import { installCatthemeBufferToDisk, packageDirectoryToCattheme, packageLocalThemeToCattheme } from "./theme-package.js";
import { createWorkspaceDirectory, createWorkspaceFile, deleteWorkspaceEntry, listWorkspaceDirectory, previewFileMimeType, previewFileResponse, readWorkspaceFileBytes, readWorkspaceFilePreview, renameWorkspaceEntry, resolveWorkspaceEntry, safeRelativePath, searchWorkspaceFiles, statWorkspaceFile, workspaceDirectoryExists, writeWorkspaceFile } from "./workspace-preview.js";
import { readWorkspaceFileGitDiff } from "./automation-deliverables.js";
import { isProviderEnabled, pruneDisabledModelRefs } from "./model-catalog.js";
import { BrowserPreviewController } from "./browser-preview.js";
import { BrowserAutomationController } from "./browser-automation.js";
import { ComputerOverlayController } from "./computer-overlay.js";
import { DesignSnapshotController } from "./design-snapshot.js";
import { galleryThumbsDirFor, readGalleryThumb, realPathInsideWorkspace, resolveGalleryAgentDir } from "./gallery-store.js";
import { createShellLauncher, GalleryServiceRunner, killProcessTree } from "./gallery-service-runner.js";
import { CodexProcessSupervisor } from "./codex-process.js";
import { AntigravityProcessSupervisor } from "./antigravity-process.js";
import { WebhookGateway } from "./webhook-gateway.js";
import { installSystemProxyFetch } from "./system-proxy-fetch.js";
import { webhookCredentialKey } from "../shared/webhook.js";
import { galleryAbsolutePath, galleryEntryFromAbsolute, normalizeGalleryPanelOptions, type GalleryDataClearResult, type GalleryDataResult, type GalleryServiceRecord, type GalleryServiceStartRequest, type GalleryServiceStartResult } from "../shared/gallery.js";
import { GALLERY_COVER_MIME } from "../shared/gallery-package.js";
import { supportedThinkingLevels } from "../shared/thinking-levels.js";
import { createPanelStateCache } from "./panel-state.js";
import { panelBoundsPathFor } from "./panel-bounds.js";
import { PanelWindowController } from "./panel-window.js";
import { PanelDockController } from "./panel-dock.js";
import { loadWorkspacePins, pruneDeletedAppFromWorkspacePins, saveWorkspacePins, setWorkspaceAppPinned, workspacePinsPathFor, type WorkspacePinsMap } from "./panel-dock-pins.js";
import { PanelProtocolRoute } from "./panel-protocol.js";
import { PanelAiBridge, PanelPushStore } from "./panel-ai-bridge.js";
import { clearPanelData, measurePanelData, type PanelDataDeps } from "./panel-storage.js";
import { installPanelCorsRelaxation } from "./panel-cors.js";
import { createTrayController, type TrayController } from "./tray.js";
import { PendingQuestionMirror } from "./pending-questions.js";
import { PendingPermissionMirror, previewPermissionRequest } from "./pending-permissions.js";
import type { StaticServerEndpoint } from "./browser-static-server.js";
import type { PanelAction } from "../shared/panel.js";
import { clampServiceWait, waitForService } from "./gallery-service.js";
import { TerminalManager, type PtyProcess, type PtySpawnOptions } from "./terminal-pty.js";
import { Client as Ssh2Client } from "ssh2";
import { createSshHostStore, type SshHostCrypto } from "./ssh-host-store.js";
import { IntranetUpdaterController, type PendingAppInstallerLaunch } from "./intranet-updater.js";
import { createSshKnownHostsStore } from "./ssh-known-hosts.js";
import { SshConnectionManager, type SshClientLike } from "./ssh-connections.js";
import { createSshTriageManager, type SshTriageManager } from "./ssh-triage.js";
import { createSshBatchManager, type SshBatchManager } from "./ssh-batch.js";
import { installSingleInstanceGuard } from "./single-instance.js";
import { IM_DEFAULT_COLLECT_DEBOUNCE_MS, ImGateway } from "./im-gateway.js";
import { normalizeImChannel } from "../shared/im.js";
import type { ImChannelConfig } from "../shared/protocol.js";
import { RemoteBridge } from "./remote-bridge.js";
import { RemoteWatchCoordinator } from "./remote-watch-coordinator.js";
import { normalizeRemoteSettings } from "../shared/remote.js";
import { generateE2eeKeyBase64Url } from "../shared/remote-protocol.js";

/**
 * 关闭 Chromium 的「原生窗口遮挡检测」（Windows）：不关它，浏览器自动化截图会在
 * 「主窗口被别的应用完全遮住」这个最常见的场景下必然失败。
 *
 * 因果链（2026-09-24 真机探针 p6，默认模式实测）：主窗口被完全遮挡 →
 * 主渲染端 `document.visibilityState === "hidden"`、**rAF 与 ResizeObserver 回调全停**
 * → 预览面板的视口量测永远不落定 → 浏览器自动化标签页拿不到 bounds（原生视图因此
 * 一直 setVisible(false)）→ browser_screenshot 8 秒「标签页未能变为可见」超时。
 * 而**出帧本身没问题**：同探针里遮挡中 CDP Page.captureScreenshot 仍 65ms 出真帧，
 * 字节数与窗口可见时逐字节一致。同一探针加本开关后：遮挡中 visibilityState 保持
 * "visible"、rAF/RO 照常、标签页自身 rAF 也在跑，截图恢复正常。
 *
 * 代价（用户 2026-09-24 明确接受）：被遮挡 / 在别的虚拟桌面时窗口仍继续渲染，
 * 多花一点 CPU/GPU。
 *
 * 合并而非覆盖：将来别处若也追加 disable-features，这里把已有值接在前面。
 */

/**
 * 单实例守卫（2026-11-07，用户报「双击安装后的 exe 图标会再起一个 ChatAnyTime」）。
 *
 * 必须在这里、`app.whenReady()` 之前安装：
 *  - `requestSingleInstanceLock()` 越早请求越好，第二个进程才能尽早带着锁失败退出；
 *  - `second-instance` 必须在 ready 之前就注册好，否则启动早期到达的「又点了一次图标」
 *    会丢（那一次双击就变成什么都不发生）。
 *
 * 只有安装版启用：锁按 userData 互斥，而 dev 与安装版共用同一数据目录，启用后会挡住
 * 「npm run dev 与安装版并行」的日常流程（用户 2026-11-07 明确选择仅安装版）。
 * 详见 single-instance.ts 顶部的实测事实与理由。
 */
const singleInstance = installSingleInstanceGuard({
  isPackaged: app.isPackaged,
  requestLock: () => app.requestSingleInstanceLock(),
  exit: (code) => app.exit(code),
  isReady: () => app.isReady(),
  onSecondInstance: (listener) => { app.on("second-instance", () => listener()); },
  activate: () => showMainWindow()
});

const disabledFeatures = ["CalculateNativeWinOcclusion"];
const existingDisabledFeatures = app.commandLine.getSwitchValue("disable-features").split(",").filter(Boolean);
app.commandLine.appendSwitch("disable-features", [...new Set([...existingDisabledFeatures, ...disabledFeatures])].join(","));

let mainWindow: BrowserWindow | undefined;
let runtimeProcess: UtilityProcess | undefined;
/**
 * Codex App Server 进程表（每个 utility 实例一份，与 utility 同生命周期）。
 *
 * 为什么在 main：进程树回收、utility 崩溃与用户退出后的孤儿清理只有主进程做得到；
 * utility 只发 `codex.process.*` 命令做语义（JSONL 握手/回合），拿不到也不需要句柄。
 * `startRuntime()` 换实例时旧的先 `shutdown()`（旧句柄在新实例里不可达）。
 */
let codexSupervisor: CodexProcessSupervisor | undefined;
/** Antigravity CLI（`agy acp`）进程表（与 utility 同生命周期，退出/崩溃时回收整棵树）。 */
let antigravitySupervisor: AntigravityProcessSupervisor | undefined;
/**
 * IM 通道网关（2026-11-12 飞书长连接 P1）：连接、白名单、会话绑定、审批卡全在主进程。
 * 懒创建（bootstrap / 设置页测试连接也要用），`startImGateway()` 才真正建连。
 */
let imGateway: ImGateway | undefined;
let webhookGateway: WebhookGateway | undefined;
let remoteBridge: RemoteBridge | undefined;
const remoteWatchCoordinator = new RemoteWatchCoordinator();
let latestSnapshot: RuntimeSnapshot | undefined;
/**
 * active 快照的按会话基线（bootstrap 的数据源）。
 *
 * `state.patch` / `state.resume.patch` 的底座必须是**该会话自己**的上一帧；
 * `latestSnapshot` 只代表当前 active，不能把 A 的差量套到 B 上。基线缺失/补丁
 * 失配时这里只发定向恢复（`state.recover`），不拉全局 `state.sync`。
 */
const snapshotBaselines = createMainSnapshotCache({ nextRequestId: () => randomUUID() });
let latestCatalog: Extract<RuntimeMessage, { type: "catalog" }> | undefined;
let latestResources: ResourceCatalog | undefined;
/** 渲染端重载后恢复待决提问：utility 的 broker 还在等，面板不能丢。 */
const pendingQuestions = new PendingQuestionMirror();
const pendingPermissions = new PendingPermissionMirror();
let settingsCache: DesktopSettings | undefined;
let isFreshInstallRun = false;
let credentialsCache: Record<string, string> = {};
let securityWarning: string | undefined;
let browserPreviewController: BrowserPreviewController | undefined;
let browserAutomationController: BrowserAutomationController | undefined;
let computerOverlayController: ComputerOverlayController | undefined;
// 面板作品（kind="panel"）的窗口管理器：惰性创建（第一个面板作品运行时才建）。
// 页面与端点由 panelProtocolRoute 在固定 origin 上服务（协议处理器全局存在，
// 不随主窗口 dispose），因此它与主窗口的生命周期无关。
let panelWindows: PanelWindowController | undefined;
let panelDocks: PanelDockController | undefined;
let workspacePinsCache: WorkspacePinsMap | undefined;
/**
 * 服务型作品的后台进程管理器（2026-11-12）。惰性创建：只有真的点过「运行」才起服务。
 *
 * 为什么宿主是 **main** 而不是 utility：进程必须比渲染端活得久（关掉页面/主窗口到托盘
 * 都不该停服务），又必须随应用退出被杀掉（用户 2026-11-12 选定不留孤儿）；
 * main 同时满足这两条，也天然掌着推送给渲染端的那条通道。
 */
let galleryServices: GalleryServiceRunner | undefined;
let galleryServicesTimer: ReturnType<typeof setTimeout> | undefined;
let trayController: TrayController | undefined;
let intranetUpdater: IntranetUpdaterController | undefined;
let pendingAppInstaller: PendingAppInstallerLaunch | undefined;
/**
 * 「用户真的要退出」标志：关闭主窗口 = 隐藏到托盘（用户 2026-09-26 决策），
 * 没有这个短路，app.quit() 会先触发 close 事件被 preventDefault 拦下——
 * 结果是托盘菜单点退出也退不掉。
 */
let quitting = false;
let quitCleanupDone = false;
let quitCleanupInProgress = false;
let runtimeShutdownWaiter: (() => void) | undefined;
const RUNTIME_SHUTDOWN_GRACE_MS = 1_200;
let hidToTrayNoticeShown = false;
/** 跨域放宽只在第一个面板窗口创建时装一次（见 ensurePanelCorsRelaxation）。 */
let panelCorsInstalled = false;
/**
 * 面板作品的状态缓存：只喂给面板窗口的 HTTP 端点（不属于渲染端协议）。
 * 为什么放在 main：执行状态只在 utility 内存里，而面板要在「主窗口已关闭/
 * 渲染端不在线」时照样能读——main 是唯一同时连着两边的进程。
 */
const panelState = createPanelStateCache(
  () => ({
    version: app.getVersion(),
    ...(latestSnapshot?.agentName ? { agentName: latestSnapshot.agentName } : {}),
    ...(latestSnapshot?.workspace ? { workspace: latestSnapshot.workspace } : {})
  }),
  () => ({
    permissions: pendingPermissions.list().length,
    questions: pendingQuestions.list().length
  })
);
/** AI → 面板反向推送状态存储（按 appId + channel 隔离，实时经 SSE 广播）。 */
const panelPushStore = new PanelPushStore();
/**
 * 面板作品的零 Key AI 推理、长期记忆与主会话派发桥（按 appId 做能力门禁、并发与频控护栏）。
 * 密钥永不出进程：推理与记忆查询转交 utility 执行，结果由主进程拦截回传。
 */
const panelAiBridge = new PanelAiBridge({
  hasCapability: (appId, capability) => latestResources?.gallery.find((item) => item.id === appId)?.capabilities?.includes(capability) === true,
  resolveDefaults: (appId) => {
    const targetApp = latestResources?.gallery.find((item) => item.id === appId);
    return {
      ...(targetApp?.aiModel ? { model: targetApp.aiModel } : {}),
      ...(targetApp?.aiThinkingLevel ? { thinkingLevel: targetApp.aiThinkingLevel } : {})
    };
  },
  listModels: (appId) => {
    const targetApp = latestResources?.gallery.find((item) => item.id === appId);
    const models = (latestCatalog?.models ?? [])
      .filter((item) => item.configured && item.enabled !== false && item.providerEnabled !== false)
      .map((item) => ({
        ref: `${item.provider}/${item.id}`,
        provider: item.provider,
        id: item.id,
        name: item.name,
        imageInput: item.imageInput,
        reasoning: item.reasoning !== false,
        thinkingLevels: supportedThinkingLevels(item.thinkingLevelMap, item.reasoning)
      }));
    const currentSettings = loadSettings();
    const fallbackModel = latestSnapshot?.model
      ? `${latestSnapshot.model.provider}/${latestSnapshot.model.id}`
      : currentSettings.model
        ? `${currentSettings.model.provider}/${currentSettings.model.id}`
        : models[0]?.ref;
    const defaultModel = targetApp?.aiModel || fallbackModel;
    const defaultThinkingLevel = targetApp?.aiThinkingLevel ?? latestSnapshot?.thinkingLevel ?? currentSettings.thinkingLevel ?? "medium";
    return {
      ok: true,
      ...(defaultModel ? { defaultModel } : {}),
      defaultThinkingLevel,
      models
    };
  },
  sendRequest: ({ requestId, appId, request }) => {
    if (!runtimeProcess) throw new Error("CA 运行时尚未就绪");
    sendToRuntime({ type: "panel.ai.request", requestId, appId, request });
  },
  sendCancel: (requestId) => {
    if (!runtimeProcess) return;
    sendToRuntime({ type: "panel.ai.cancel", requestId });
  },
  sendMemoryRequest: ({ requestId, appId, workspace, request }) => {
    if (!runtimeProcess) throw new Error("CA 运行时尚未就绪");
    sendToRuntime({ type: "panel.memory.request", requestId, appId, workspace, request });
  },
  dispatchSession: (appId, request) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const targetApp = latestResources?.gallery.find((item) => item.id === appId);
    if (request.showMain !== false) showMainWindow();
    mainWindow.webContents.send("runtime:message", {
      type: "panel.session.dispatch",
      appId,
      title: targetApp?.title ?? "面板作品",
      workspace: targetApp?.workspace ?? "",
      request
    } satisfies RuntimeMessage);
    return true;
  }
});
// 设计导出缩略图（design_export 回执附图）：离屏渲染导出 HTML 并截图，无需真实预览标签页。
const designSnapshotController = new DesignSnapshotController();
/**
 * TypeSafe（Jev）密钥在 credentials.json 里的条目名。它不是 Pi 的 provider——Jev
 * 通路自己发 HTTP，而 provider 那条链已收敛到 Pi 的 ModelRuntime。凭据仍走同一
 * safeStorage 通道与同一文件（静私不外流、不越权改 provider），所以只用一个新的
 * 条目名而不是新增一套存储。
 */
const JEV_CREDENTIAL_ID = "typesafe";

const spawnNodePty = (file: string, args: string[], options: PtySpawnOptions): PtyProcess => spawn(file, args, options);
const terminalManager = new TerminalManager({
  spawnPty: spawnNodePty,
  publish: (terminalId, event: TerminalEventData) => {
    remoteBridge?.handleTerminalEvent(terminalId, event);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(`terminal:data:${terminalId}`, event);
  },
  defaultCwd: () => latestSnapshot?.workspace ?? loadSettings().lastWorkspace
});

// —— SSH：主机库（密码 safeStorage 加密，不可用时明文降级并标记）+ 连接管理 ——
const sshCrypto: SshHostCrypto = {
  encrypt: (plain) => {
    if (safeStorage.isEncryptionAvailable()) {
      return { secret: `enc:${safeStorage.encryptString(plain).toString("base64")}`, insecure: false };
    }
    return { secret: `plain:${Buffer.from(plain, "utf8").toString("base64")}`, insecure: true };
  },
  decrypt: (secret) => {
    if (secret.startsWith("enc:")) {
      try {
        return safeStorage.decryptString(Buffer.from(secret.slice(4), "base64"));
      } catch {
        return "";
      }
    }
    if (secret.startsWith("plain:")) {
      try {
        return Buffer.from(secret.slice(6), "base64").toString("utf8");
      } catch {
        return "";
      }
    }
    return "";
  },
  isAvailable: () => safeStorage.isEncryptionAvailable()
};
// ssh2 Client 的最小结构适配（运行时形状一致，接口层只声明用到的方法）。
const createSsh2Client = (): SshClientLike => new Ssh2Client() as unknown as SshClientLike;
/**
 * 主机库与指纹库是**单例**：交互终端（SshConnectionManager）与后台排查
 * （SshTriageManager）必须看同一份凭据与已知指纹——否则后台任务会因为「另一个
 * 实例里没有密码/没有指纹」而莫名其妙地要用户重输。
 */
let sshHostStore: ReturnType<typeof createSshHostStore> | undefined;
let sshKnownHosts: ReturnType<typeof createSshKnownHostsStore> | undefined;
function ensureSshHostStore(): ReturnType<typeof createSshHostStore> {
  // 延迟创建：app.getPath("userData") 在模块顶层即可用，但 host store 的
  // 明文降级警告依赖 safeStorage 就绪状态，统一在首次使用时创建。
  sshHostStore ??= createSshHostStore({ filePath: join(app.getPath("userData"), "pidesktop-ssh-hosts.json"), crypto: sshCrypto });
  return sshHostStore;
}
function ensureSshKnownHosts(): ReturnType<typeof createSshKnownHostsStore> {
  sshKnownHosts ??= createSshKnownHostsStore(join(app.getPath("userData"), "pidesktop-ssh-known-hosts.json"));
  return sshKnownHosts;
}
let sshConnectionManager: SshConnectionManager | undefined;
function ensureSshManager(): SshConnectionManager {
  sshConnectionManager ??= new SshConnectionManager({
    createClient: createSsh2Client,
    hostStore: ensureSshHostStore(),
    knownHosts: ensureSshKnownHosts(),
    // 首连自动信任：实时读内存设置（与 settings.ssh.enabled 同样的 live 语义，
    // 设置页保存后立刻生效，不需要重连/重启）。settingsCache 未就绪时视为关闭。
    autoTrustFingerprint: () => loadSettings().ssh?.autoTrustFingerprint === true,
    // AI 输密码的口子（缺省关）：与上一条同样的 live 语义，磁盘设置现读。
    allowAiPassword: () => loadSettings().ssh?.allowAiPassword === true,
    publish: (terminalId, event: SshEventData) => {
      remoteBridge?.handleSshEvent(terminalId, event);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(`ssh:data:${terminalId}`, event);
        // 连接就绪或断开时通知主机面板刷新在线状态绿点。
        if (event.type === "status" && (event.status === "connected" || event.status === "closed")) {
          mainWindow.webContents.send("ssh:hosts-changed");
        }
      }
    },
    reveal: (event: SshRevealEvent) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("ssh:reveal", event);
    },
    // 主机/分组被 AI 改动后的失效信号（不带数据）：已打开的 SSH 面板据此重新拉 hosts。
    notifyHostsChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("ssh:hosts-changed");
    }
  });
  return sshConnectionManager;
}

// —— SSH 后台排障（triage）：批次调度 + 只读检查 + 主机卡片 ——
let sshTriageManager: SshTriageManager | undefined;
let sshTriageNotifyTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * 排查状态变化的失效信号（节流 250ms）：渲染端可选订阅（preload 未接就靠短轮询，
 * 两种口径都成立——信号只用来让面板「尽快」刷新，不是唯一事实源）。
 */
function pushSshTriageChanged(): void {
  if (sshTriageNotifyTimer) return;
  sshTriageNotifyTimer = setTimeout(() => {
    sshTriageNotifyTimer = undefined;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      mainWindow.webContents.send("ssh:triage-changed");
    } catch {
      // 渲染端正在销毁：下一次轮询/面板重开会再拉一次
    }
  }, 250);
}
function ensureSshTriage(): SshTriageManager {
  sshTriageManager ??= createSshTriageManager({
    dir: join(app.getPath("userData"), "pidesktop-ssh-triage"),
    hostStore: ensureSshHostStore(),
    // 采集通道复用交互终端那套凭据/连接参数/已知指纹（临时非 PTY exec，绝不 reveal）；
    // 同主机多项检查通过 withBackgroundSession 复用单条临时连接，省去重复握手。
    exec: (hostId, command, options) => ensureSshManager().runBackgroundCommand(hostId, command, options),
    withHostSession: (hostId, fn, options) => ensureSshManager().withBackgroundSession(hostId, fn, options),
    onChange: () => pushSshTriageChanged()
  });
  return sshTriageManager;
}

// —— SSH 批量执行（batch）：后台短连接 + 增量进度推送 ——
let sshBatchManager: SshBatchManager | undefined;
/**
 * 进度帧的合并闸门（按批次 id 节流 120ms）。
 *
 * 为什么逐台推而不是整批推：状态栏要在「每台状态变化」时立刻动起来；但一台切换状态会
 * 连带整行数组变化，100 台的主机一旦并发度高就会把一个批次的状态切换挤成几十帧。
 * 120ms 的尾随合并既保住砦0.1 秒级的观感，又把帧数压到固定上限。
 */
const sshBatchProgressTimers = new Map<string, ReturnType<typeof setTimeout>>();
function pushSshBatchProgress(batch: SshBatchSummary): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (sshBatchProgressTimers.has(batch.id)) return;
  sshBatchProgressTimers.set(batch.id, setTimeout(() => {
    sshBatchProgressTimers.delete(batch.id);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      // 只推末一帧：批次的最新摘要由管理器现算（帧里已经是当前状态）。
      const latest = ensureSshBatch().list().find((item) => item.id === batch.id);
      if (latest) mainWindow.webContents.send("ssh:batch-progress", latest);
    } catch {
      // 窗口正在销毁 / 批次已被关闭：下一次 list 会重新对齐
    }
  }, 120));
}
function ensureSshBatch(): SshBatchManager {
  sshBatchManager ??= createSshBatchManager({
    hostStore: ensureSshHostStore(),
    // 与 triage 共用同一条后台短连接通道：凭据/连接参数/指纹库全是一份。
    exec: (hostId, command, options) => ensureSshManager().runBackgroundCommand(hostId, command, options),
    // 未知指纹：只有用户开了「首连自动信任」才放行（实时读，与人工面板同口径）。
    allowUnknownFingerprint: () => loadSettings().ssh?.autoTrustFingerprint === true,
    onProgress: (batch) => pushSshBatchProgress(batch)
  });
  return sshBatchManager;
}

/**
 * AI 侧的批量执行入口（utility 的 ssh_exec_multi / ssh_exec_multi_result 经 RPC 到这里）。
 *
 * 与渲染端走**同一条** `start()` 路径：主机解析、单批上限、危险命令门禁、并发与
 * 超时全部在管理器里，工具层无法绕过（它只能传参）。`waitMs` 让模型不用自己开轮询：
 * 常见命令一两秒就跑完，等到了就直接拿终态。
 */
async function handleSshBatchAutomation(request: Extract<SshAutomationRequest, { op: "batch-exec" | "batch-status" | "batch-cancel" }>): Promise<SshAutomationResult> {
  const manager = ensureSshBatch();
  try {
    if (request.op === "batch-exec") {
      const batch = manager.start({
        ...(request.hostIds !== undefined ? { hostIds: request.hostIds } : {}),
        ...(request.groupIds !== undefined ? { groupIds: request.groupIds } : {}),
        command: request.command,
        ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
        ...(request.concurrency !== undefined ? { concurrency: request.concurrency } : {}),
        ...(request.confirmDangerous === true ? { confirmDangerous: true } : {}),
        source: "ai"
      });
      const waitMs = clampBatchWait(request.waitMs);
      const settled = waitMs > 0 ? (await manager.awaitBatch(batch.id, waitMs)) ?? batch : batch;
      return { ok: true, data: { kind: "batch-exec", batch: settled } };
    }
    if (request.op === "batch-cancel") {
      manager.cancel(request.batchId);
      const detail = manager.detail(request.batchId);
      return { ok: true, data: { kind: "batch-cancel", batch: detail.summary } };
    }
    const waitMs = clampBatchWait(request.waitMs);
    if (waitMs > 0) await manager.awaitBatch(request.batchId, waitMs);
    // detail() 自己会抱「批次不存在」的错（先确认存在再取，免得 awaitBatch 的 undefined 掩盖原因）。
    const detail = manager.detail(request.batchId, request.hostId);
    return { ok: true, data: { kind: "batch-status", detail } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 等批次的时长夹取（0 = 不等；上限十分钟，与工具侧的等待预算对齐）。 */
function clampBatchWait(value: unknown): number {
  const parsed = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
  return Math.min(600_000, Math.max(0, parsed));
}

function settingsPath(): string { return settingsFilePath(app.getPath("userData")); }
function credentialsPath(): string { return join(app.getPath("userData"), "credentials.json"); }
function writeJson(path: string, value: unknown): void {
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2), "utf8");
}
function readJson(path: string): unknown {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined; } catch { return undefined; }
}

// 工作区文件走自定义协议 pidesktop-file:// 由主进程流式读取：PDF 在 iframe 内
// 交给 Chromium 内置查看器，栅格图片供聊天气泡 <img> 引用工作区相对路径
// （渲染端 origin 不是工作区，相对路径没有基准，必须经协议映射）。
// 必须在 app ready 之前注册 scheme 特权。
protocol.registerSchemesAsPrivileged([
  { scheme: PREVIEW_FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true } }
]);

/**
 * 面板作品的协议路由（2026-10-10 根因修复）。
 *
 * 为什么它常驻模块级而不是归 PanelWindowController：`protocol.handle` 的处理器是
 * 全局的（不随任何窗口 dispose），而面板窗口可能全关掉——挂载表空了就回 404，
 * 处理器本身不需要跟着生灭。窗口级动作由 `panelWindows` 转（它可能还没建 = 没人开过
 * 面板、也就没有窗口级动作可做，直接拒）。
 *
 * `show-main` 归主进程回调（与内置浏览器预览端点同一口径）；其余动作（close /
 * toggle / grow / shrink / reset-size / resize）作用于 host 对应的那个作品。
 */
const panelProtocolRoute = new PanelProtocolRoute({
  state: () => panelState.snapshot(),
  subscribeState: (listener) => panelState.subscribe(listener),
  subscribePush: (appId, listener) => panelPushStore.subscribe(appId, listener),
  pushedState: (appId) => panelPushStore.snapshot(appId),
  action: (panelRequest, context) => {
    if (panelRequest.action === "show-main") return handlePanelAction("show-main");
    return panelWindows?.handleAction(context.appId, panelRequest) ?? false;
  },
  aiModels: (context) => panelAiBridge.handleAiModels(context.appId),
  aiComplete: (request, context) => panelAiBridge.handleAiRequest(context.appId, request, context.signal),
  dispatchSession: (request, context) => panelAiBridge.handleSessionDispatch(context.appId, request),
  memoryRequest: (request, context) => panelAiBridge.handleMemoryRequest(context.appId, context.workspace, request, context.signal)
});

/** 渲染端传来的 URL 是不是面板地址（host 形状判定；解析不了就不是）。 */
function isPanelRequest(rawUrl: string): boolean {
  try {
    return isPanelWorkHost(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
}

const fileApplicationsService = new FileApplicationsService();
let officePdfConverterInstance: OfficePdfConverter | undefined;
function getOfficePdfConverter(): OfficePdfConverter {
  if (!officePdfConverterInstance) {
    officePdfConverterInstance = new OfficePdfConverter({ cacheDir: join(app.getPath("userData"), "office-pdf-cache") });
  }
  return officePdfConverterInstance;
}

/**
 * 工作区文件、主题资产、面板作品、Office 转换 PDF 四条通路共用 `pidesktop-file://`，靠 host 区分：
 * `theme` = 主题资产（图片 / 字体，落盘在 agentDir），`preview` = 工作区文件，
 * `office-pdf` = 主进程受控转换缓存 PDF，`w-<作品>` = 面板作品（页面 / 资产 / 状态端点 / 数据量测页）。
 */
function registerPreviewFileProtocol(): void {
  setBundledThemesDir(resolveBundledThemesDir(app.getAppPath(), app.isPackaged));
  protocol.handle(PREVIEW_FILE_SCHEME, async (request) => {
    if (isPanelRequest(request.url)) return panelProtocolRoute.handle(request);
    if (request.method.toUpperCase() === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS" }
      });
    }
    const themeAsset = parseThemeAssetUrl(request.url);
    if (themeAsset) return serveThemeAsset(themeAsset, undefined, undefined, { rangeHeader: request.headers.get("range"), method: request.method });
    // host 是 theme 但解析不通过 = 穿越/绝对路径/非法编码：明确 403，不落回预览分支。
    if (isThemeAssetUrl(request.url)) return new Response("主题资产地址非法", { status: 403 });
    if (isDrawioAssetUrl(request.url)) {
      return serveDrawioAsset(request, resolveBundledDrawioDir(app.getAppPath(), app.isPackaged));
    }
    const officePdfToken = parseOfficePdfPreviewUrl(request.url);
    if (officePdfToken) {
      const pdfPath = getOfficePdfConverter().resolvePdfPath(officePdfToken);
      if (!pdfPath) return new Response("转换后的 PDF 不存在或已过期", { status: 404 });
      try {
        const info = await stat(pdfPath);
        if (!info.isFile()) return new Response("转换后的 PDF 不存在", { status: 404 });
        return previewFileResponse({ filePath: pdfPath, size: info.size, mimeType: "application/pdf", rangeHeader: request.headers.get("range"), method: request.method });
      } catch {
        return new Response("转换后的 PDF 不存在或已过期", { status: 404 });
      }
    }
    const parsed = parseWorkspaceFilePreviewUrl(request.url);
    if (!parsed) return new Response("预览地址无效", { status: 400 });
    try {
      const rootReal = await realpath(resolve(parsed.workspace));
      if (rootReal && !safeRelativePath(rootReal, parsed.relativePath)) {
        return new Response("预览文件必须位于当前工作区内", { status: 403 });
      }
      const candidate = resolve(rootReal, ...parsed.relativePath.split("/"));
      const info = await stat(candidate);
      if (!info.isFile()) return new Response("只能预览普通文件", { status: 404 });
      const mimeType = previewFileMimeType(candidate);
      if (!mimeType) return new Response("该文件类型不支持预览", { status: 415 });
      // 200/206 与字节范围都在 previewFileResponse 里决定：媒体栈靠 Range 分段
      // 拉取（moov 索引、seek），只回整份会让大视频卡到下载完才能播。
      return previewFileResponse({ filePath: candidate, size: info.size, mimeType, rangeHeader: request.headers.get("range"), method: request.method });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return new Response("文件不存在或已被删除", { status: 404 });
      throw error;
    }
  });
}

let credentialsLoaded = false;
function loadCredentials(): Record<string, string> {
  const raw = readJson(credentialsPath());
  if (!raw || typeof raw !== "object" || !safeStorage.isEncryptionAvailable()) return {};
  const result: Record<string, string> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== "string") continue;
    try { result[id] = safeStorage.decryptString(Buffer.from(value, "base64")); } catch { /* ignore corrupt entries */ }
  }
  return result;
}
function ensureCredentialsLoaded(): void {
  if (credentialsLoaded) return;
  credentialsCache = loadCredentials();
  credentialsLoaded = true;
}
function saveCredential(providerId: string, apiKey: string): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  try {
    const raw = readJson(credentialsPath());
    const encrypted: Record<string, string> = raw && typeof raw === "object" ? { ...(raw as Record<string, string>) } : {};
    const encryptedValue = safeStorage.encryptString(apiKey).toString("base64");
    if (safeStorage.decryptString(Buffer.from(encryptedValue, "base64")) !== apiKey) return false;
    encrypted[providerId] = encryptedValue;
    writeJson(credentialsPath(), encrypted);
    credentialsCache[providerId] = apiKey;
    return true;
  } catch { return false; }
}
function deleteCredential(providerId: string): void {
  delete credentialsCache[providerId];
  try {
    const raw = readJson(credentialsPath());
    if (!raw || typeof raw !== "object") return;
    const encrypted = { ...(raw as Record<string, string>) };
    delete encrypted[providerId];
    writeJson(credentialsPath(), encrypted);
  } catch { /* an absent encrypted file is equivalent to a deleted key */ }
}
function loadSettings(): DesktopSettings {
  if (settingsCache) return settingsCache;
  const hadSettingsFile = existsSync(settingsPath());
  if (!hadSettingsFile) isFreshInstallRun = true;
  // 资产（主题/壁纸内联 base64）按优先级从 settings.json / appearance-assets.json
  // 合并回 raw.appearance，内存形状与旧版完全一致（migrateSettings 零改动）。
  const { raw, assetsSource } = readSettingsFile(app.getPath("userData"));
  if (assetsSource === "inline") persistSettings().markInlineAssets();
  // 一次性迁移（2026-09-26）：内联 base64 资产落成 `<agentDir>/pidesktop-themes/<scope>/` 下的真文件。
  // 安全性质是「**先写文件、逐个校验、全成功才从配置里剥离**」——任何一步失败就完全保留原样
  // （数据不丢，下次启动重试），因此不需要备份文件。
  const themeAssetMigration = migrateInlineThemeAssets(raw, themeAssetsDirFor(resolveThemeAgentDir()));
  if (themeAssetMigration.keptInline.length > 0) {
    const sample = themeAssetMigration.keptInline.slice(0, 3).join("、");
    console.warn(`有 ${themeAssetMigration.keptInline.length} 个主题资产未落盘（超限或写入失败），仍以 base64 保存在配置里：${sample}`);
  }
  const migrated = migrateSettings(themeAssetMigration.raw);
  settingsCache = migrated.settings;
  credentialsCache = loadCredentials();
  credentialsLoaded = true;
  if (themeAssetMigration.migrated) {
    // 两个文件一起写：settings.json 去掉内联资产、appearance-assets.json 只剩余主题定义。
    persistSettings().writeNow({ small: true, assets: true });
  }
  if (migrated.legacyApiKey) {
    if (saveCredential("chatanytime-openai-compatible", migrated.legacyApiKey)) {
      persistSettings().writeNow({ small: true, assets: false });
    } else {
      credentialsCache["chatanytime-openai-compatible"] = migrated.legacyApiKey;
      securityWarning = "系统加密存储不可用，旧 API Key 未写入新明文文件，仅在本次运行中使用。";
      console.warn("系统加密存储不可用，保留旧 API Key 配置并仅在内存中使用。");
    }
  } else if (!existsSync(settingsPath())) persistSettings().writeNow({ small: true, assets: false });
  return settingsCache;
}

function rendererSettings(): DesktopSettings {
  const source = loadSettings();
  return settingsForRenderer({
    ...source,
    providers: source.providers.map((provider) => ({ ...provider, keyConfigured: Boolean(credentialsCache[provider.id]) })),
    jevKeyConfigured: Boolean(credentialsCache[JEV_CREDENTIAL_ID])
  });
}

/**
 * settings 写入纪律（2026-09-25 性能 P0）：脏标记 + 300 ms debounce + 原子写 + 存储分层。
 * 调度器本体在 settings-store.ts（可单测）；这里只提供当前内存引用与数据目录。
 */
let settingsPersistence: SettingsPersistence | undefined;
function persistSettings(): SettingsPersistence {
  settingsPersistence ??= createSettingsPersistence({ userDataDir: app.getPath("userData"), getSettings: () => settingsCache });
  return settingsPersistence;
}

function updateSettings(command: RuntimeCommand): void {
  const settings = loadSettings();
  // 脏标记口径：switch 之前的浅快照（顶层键引用级，零成本）；详见 settings-store.ts。
  const previous = { ...settings };
  switch (command.type) {
    // workspace.open / session.new / session.open / agent.select 不再在命令执行前预写
    // lastWorkspace/currentAgentId：只有 utility 真正切换成功后才经 runtime-context 落盘，
    // 失败路径不会出现「UI 显示失败但重启后上下文已经变了」。
    // 置顶集合的重写走路径匹配键（分隔符/大小写归一）——见 session-scope 的
    // togglePinnedSessionPath：字面量比较会让「同一会话的两种写法」重复落盘。
    case "session.pin": settings.pinnedSessionPaths = togglePinnedSessionPath(settings.pinnedSessionPaths, command.path, command.pinned); break;
    // 归档集合与置顶同构（路径匹配键 + 归一化去重）；批量与单条共用一条命令。
    case "session.archive": settings.archivedSessionPaths = setArchivedSessionPaths(settings.archivedSessionPaths, command.paths, command.archived); break;
    // 删除是唯一能精确知道「这条会话没了」的时刻：顺手把归档集合里的死路径清掉，
    // 否则 settings.json 会随着"归档→删除"的循环无界增长。
    // 边界：删除助手/工作区不经过这里，可能在集合里留少量死路径（无功能
    // 影响：refreshSessions 只对真实存在的会话判定归档）。
    case "session.delete": settings.archivedSessionPaths = pruneSessionPaths(settings.archivedSessionPaths, [command.path]); break;
    case "session.deleteMany": settings.archivedSessionPaths = pruneSessionPaths(settings.archivedSessionPaths, command.paths); break;
    case "agent.save": settings.agents = settings.agents.some((item) => item.id === command.agent.id) ? settings.agents.map((item) => item.id === command.agent.id ? command.agent : item) : [...settings.agents, command.agent]; break;
    case "agent.archive":
      settings.agents = settings.agents.map((item) => item.id === command.agentId && item.id !== "default" ? { ...item, archived: command.archived } : item);
      break;
    // 镜像必须与 protocol 的 settings.save Pick 逐字段对齐：漏一个字段就是「保存后重启即丢」
    // （ssh 曾因这个 Pick 里有、这里没镜像而中招，2026-09）。jev 同时把用户填的密钥写进
    // credentials.json 的 safeStorage 通道（配置进 settings.json、密钥不进）。
    case "settings.save": settings.model = command.settings.model; settings.thinkingLevel = command.settings.thinkingLevel; settings.accessMode = command.settings.accessMode; settings.appearance = mergeSavedAppearance(command.settings.appearance, settings.appearance); settings.browser = mergeBrowserSettings(command.settings.browser, settings.browser); settings.jev = normalizeJev(command.settings.jev); settings.computer = command.settings.computer; settings.ssh = command.settings.ssh; settings.defaultWorkspace = command.settings.defaultWorkspace; settings.shortcuts = command.settings.shortcuts; settings.compaction = normalizeCompactionSettings(command.settings.compaction); settings.pastedTextFold = normalizePastedTextFoldSettings(command.settings.pastedTextFold); break;
    // 渲染端手里的主题已没有 assets（见 appearance-assets.ts）：按 id 把主进程存的
    // 那份保留回来，只有携带了 assets 的那条（外观页保存主题）才覆盖。
    case "appearance.save": settings.appearance = mergeSavedAppearance(command.appearance, settings.appearance); break;
    case "provider.save": {
      settings.providers = settings.providers.some((item) => item.id === command.provider.id) ? settings.providers.map((item) => item.id === command.provider.id ? command.provider : item) : [...settings.providers, command.provider];
      // 自定义服务清空全部模型也是合法操作：持久化的默认/助手默认/视觉引用
      // 不能继续指向已移除的模型（与 provider.models.save 同款落位）。
      Object.assign(settings, pruneDisabledModelRefs(settings, command.provider.id, command.provider.models, isProviderEnabled(command.provider.id, settings.providers)));
      if (command.apiKey?.trim() && !saveCredential(command.provider.id, command.apiKey.trim())) {
        mainWindow?.webContents.send("runtime:message", { type: "log", level: "warn", message: "系统加密存储不可用，API Key 未保存。" } satisfies RuntimeMessage);
      }
      break;
    }
    case "provider.models.save":
      settings.providers = settings.providers.some((item) => item.id === command.provider.id) ? settings.providers.map((item) => item.id === command.provider.id ? command.provider : item) : [...settings.providers, command.provider];
      // 与 provider.delete 同款落位：持久化的默认模型/助手默认/视觉模型不能
      // 指向已取消勾选的模型（否则重启后又拉起被移除的模型，与 utility 端现
      // 存副本行为不一致）。取消全部模型以清空某服务是合法操作（2026-09）。
      // Object.assign 保持 loadSettings 缓存对象身份，persistSettings 落盘的是同一引用。
      Object.assign(settings, pruneDisabledModelRefs(settings, command.provider.id, command.provider.models, isProviderEnabled(command.provider.id, settings.providers)));
      break;
    case "auth.set":
      if (command.apiKey.trim() && !saveCredential(command.provider, command.apiKey.trim())) {
        mainWindow?.webContents.send("runtime:message", { type: "log", level: "warn", message: "系统加密存储不可用，API Key 未保存。" } satisfies RuntimeMessage);
      }
      break;
    case "provider.delete":
      settings.providers = settings.providers.filter((item) => item.id !== command.providerId);
      if (settings.model?.provider === command.providerId) settings.model = undefined;
      settings.agents = settings.agents.map((agent) => agent.defaultModel?.provider === command.providerId ? { ...agent, defaultModel: undefined } : agent);
      // 视觉模型引用同一并失效（2026-09-02 审查：与模型清理同口径，否则视觉识别持续失败且无提示）。
      if (settings.vision?.provider === command.providerId) settings.vision = { ...settings.vision, enabled: false };
      deleteCredential(command.providerId);
      break;
    case "vision.save":
      settings.vision = normalizeVision(command.vision) ?? { enabled: false, provider: "", model: "" };
      break;
    // Jev 配置与密钥分开落位：配置进 settings.json（经 normalizeJev 归一，非法值回落
    // 默认而不是丢弃整条），密钥进 credentials.json（与 provider apiKey 同一 safeStorage
    // 通道；加密不可用时只发警告、不写明文）。配置里刻意不带密钥字段。
    case "jev.save": {
      settings.jev = normalizeJev(command.jev);
      if (command.apiKey?.trim() && !saveCredential(JEV_CREDENTIAL_ID, command.apiKey.trim())) {
        mainWindow?.webContents.send("runtime:message", { type: "log", level: "warn", message: "系统加密存储不可用，TypeSafe API Key 未保存。" } satisfies RuntimeMessage);
      }
      break;
    }
    case "jev.clearKey":
      deleteCredential(JEV_CREDENTIAL_ID);
      break;
    // 测试连接：**不落盘任何东西**——它只是一次读操作（发一次真请求看能不能通）。
    // 草稿密钥不写 credentials.json：用户可能只是试一下，尚未确定要保存。
    // 但主进程手里有**已保存**的密钥，utility 侧拿不到（它只在内存镜像里），
    // 所以这里要把保存值补进命令再下发（命令里带 key 时不覆盖）。
    case "jev.test":
      sendToRuntime({ ...command, ...(command.apiKey?.trim() ? {} : { apiKey: credentialsCache[JEV_CREDENTIAL_ID] }) });
      return;
    // Codex CLI 接入：**独立写入口**（刻意不进 settings.save 的 Pick——日常保存其它设置
    // 不能把这份配置抹掉）。归一化与 migrateSettings 共用 shared/codex.ts 的同一份实现；
    // 命令随后原样转发 utility，让它的内存镜像与新回合的读取口径一起更新。
    case "codex.settings.save":
      settings.codex = normalizeCodexCliSettings(command.codex);
      break;
    // Antigravity CLI 接入：**独立写入口**（刻意不进 settings.save 的 Pick），归一化与 migrateSettings 共用。
    case "antigravity.settings.save":
      settings.antigravity = normalizeAntigravityCliSettings(command.antigravity);
      break;
    // Personal Agent 单入口总控模式：**独立写入口**（刻意不进 settings.save 的 Pick），
    // 保存后主进程立即重建 IM 单一 Bot 路由并回推权威快照，随后原样转发 utility 切换主线会话。
    case "personal.save":
      settings.personal = normalizePersonalSettings(command.settings);
      break;
    case "memory.save":
      settings.memory = normalizeMemory(command.memory) ?? { enabled: true };
      break;
    case "hooks.settings":
      settings.hooks = command.hooks;
      break;
  }
  // 主题资产目录对账（保存主题 = `current/` 归到 `<id>/`；删主题 / 清空 CSS = 清目录；
  // 保存主题后取消留下的目录 = 孤儿清理）。渲染端不做任何文件操作，这里以内存里的
  // 权威 appearance 为准；失败只记警告，不阻断设置写入。
  if (previous.appearance !== settings.appearance) {
    try {
      reconcileThemeAssetDirs(themeAssetsDirFor(resolveThemeAgentDir()), previous.appearance, settings.appearance);
    } catch (error) {
      console.warn("主题资产目录对账失败：", error);
    }
  }
  // 全局快捷键只在开关/值变化时重注册（applyPaletteHotkey 内部幂等早退）。
  if (command.type === "settings.save") applyPaletteHotkey();
  persistSettings().schedule(diffSettings(previous, settings));
  // 两份配置都由主进程独占写盘：保存后回推**权威**快照（含归一化结果），否则渲染端
  // 只能保留自己提交的那份，关闭设置弹窗时回滚基线一覆盖就“保存成功、重进就没了”。
  if (command.type === "settings.save" || command.type === "codex.settings.save" || command.type === "antigravity.settings.save" || command.type === "memory.save") {
    mainWindow?.webContents.send("runtime:message", { type: "settings", settings: rendererSettings() } satisfies RuntimeMessage);
  }
  if (command.type === "personal.save") {
    applyAutoStartSetting(settings.personal);
    startImGateway();
    pushRuntimeMessage({ type: "personal.settings", ...(settings.personal ? { personal: settings.personal } : {}) });
    pushRuntimeMessage({ type: "im.status", status: imGatewayStatus() });
    refreshTrayStatus();
  }
}

/**
 * 人工下载的生效配置：settings.browser 的两个字段 + 系统下载目录兜底。
 * 主进程是这两个字段的唯一写入方（浏览器面板 → `download-prefs-set`），因此
 * 设置页保存别的项不会抹掉它（`mergeBrowserSettings` 在两侧镜像都改用合并口径）。
 */
function browserDownloadPrefs(): BrowserDownloadPrefs {
  return manualDownloadPrefs(loadSettings().browser, app.getPath("downloads"));
}

function updateBrowserDownloadPrefs(patch: { dir?: string; ask?: boolean }): BrowserDownloadPrefs {
  const settings = loadSettings();
  const previous = { ...settings };
  settings.browser = withBrowserDownloadPrefs(settings.browser, patch);
  persistSettings().schedule(diffSettings(previous, settings));
  return manualDownloadPrefs(settings.browser, app.getPath("downloads"));
}

/** 系统「选择文件夹」：用户取消返回 undefined（调用方保持原值不变）。 */
async function chooseDownloadDirectory(owner: BrowserWindow): Promise<string | undefined> {
  const options: Electron.OpenDialogOptions = { title: "选择下载保存位置", defaultPath: browserDownloadPrefs().dir, properties: ["openDirectory", "createDirectory"] };
  const result = owner.isDestroyed() ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(owner, options);
  return result.canceled ? undefined : result.filePaths[0];
}

/** 系统「另存为」：可改目录与文件名；用户取消返回 undefined（卡片保持不变）。 */
async function chooseDownloadSavePath(owner: BrowserWindow, defaultPath: string): Promise<string | undefined> {
  const options: Electron.SaveDialogOptions = { title: "另存为", defaultPath };
  const result = owner.isDestroyed() ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(owner, options);
  return result.canceled || !result.filePath ? undefined : result.filePath;
}
function runtimeEntry(): string { return join(__dirname, "pi-runtime.js"); }
function sendToRuntime(command: RuntimeCommand): void { if (!runtimeProcess) throw new Error("CA 运行时当前不可用"); runtimeProcess.postMessage(command); }

/**
 * IM 通道密钥在 credentials.json 里的键：`im.<kind>.<channelId>`
 * （飞书 = `im.feishu.<id>` 的 App Secret，自定义通道 = `im.custom.<id>` 的接入 Token）。
 * 明文只进 safeStorage 通道，settings.json 只留 `appSecretConfigured`。
 */
const IM_CREDENTIAL_PREFIX = "im.";
const REMOTE_CREDENTIAL_PREFIX = "remote.";
const REMOTE_TOKEN_KEY = `${REMOTE_CREDENTIAL_PREFIX}token`;
const REMOTE_E2EE_KEY = `${REMOTE_CREDENTIAL_PREFIX}e2eeKey`;
const REMOTE_DESKTOP_SECRET_KEY = `${REMOTE_CREDENTIAL_PREFIX}desktopSecret`;
const REMOTE_RELAY_ACCESS_KEY = `${REMOTE_CREDENTIAL_PREFIX}relayAccessKey`;

function imCredentialKey(kind: ImChannelKind, channelId: string): string { return `${IM_CREDENTIAL_PREFIX}${kind}.${channelId}`; }
function imSecret(kind: ImChannelKind, channelId: string): string | undefined {
  ensureCredentialsLoaded();
  return credentialsCache[imCredentialKey(kind, channelId)];
}
/**
 * 下发给 utility 的密钥表：**剥掉 IM 通道与移动端远程桥接密钥**。
 * utility 只要模型服务商的 key；通道密钥多一个进程知道就多一份暴露面，且它永远用不到。
 */
function runtimeApiKeys(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(credentialsCache).filter(([key]) => !key.startsWith(IM_CREDENTIAL_PREFIX) && !key.startsWith(REMOTE_CREDENTIAL_PREFIX))
  );
}

function createImGateway(): ImGateway {
  return new ImGateway({
    userDataDir: app.getPath("userData"),
    inboxDir: () => {
      const homeWs = loadSettings().personal?.homeWorkspace?.trim();
      return homeWs ? join(homeWs, "inbox") : join(resolveThemeAgentDir(), PERSONAL_HOME_DIR_NAME, "inbox");
    },
    collectDebounceMs: IM_DEFAULT_COLLECT_DEBOUNCE_MS,
    getSettings: () => loadSettings(),
    getSecret: (channel) => imSecret(channel.kind, channel.id),
    sendCommand: (command) => sendToRuntime(command),
    push: (message) => {
      pushRuntimeMessage(message);
      if (message.type === "im.status") refreshTrayStatus();
    },
    log: (level, message) => {
      console.log(`[im] ${message}`);
      if (level === "warn") pushRuntimeMessage({ type: "log", level: "warn", message: `IM 通道：${message}` });
    }
  });
}
function ensureImGateway(): ImGateway {
  if (!imGateway) imGateway = createImGateway();
  return imGateway;
}
/** 启动（或按最新设置重启）全部通道连接。 */
function startImGateway(): void {
  try {
    if (!imGateway) imGateway = createImGateway();
    imGateway.start();
  } catch (error) {
    console.warn(`IM 通道启动失败：${String(error)}`);
  }
}
/** bootstrap 用：当前通道状态快照（网关未创建时返回空表）。 */
function imGatewayStatus() {
  return imGateway?.status() ?? { enabled: false, channels: [] };
}

/**
 * IM 通道设置由**主进程独占**（照 intranet 的先例）：
 * - 配置落 `settings.im`（normalizeIm 是唯一读入口，migrateSettings 负责读回）；
 * - 明文 secret 落 `credentials.json`（safeStorage），settings.json 只留标记；
 * - 这几条命令不转发 utility（utility 没有这个分支，转发只会静默丢弃），
 *   处理完回推 `im.status` / `im.test-result`。
 */
function handleImCommand(command: RuntimeCommand): boolean {
  switch (command.type) {
    case "im.channel.save": {
      const settings = loadSettings();
      const previous = { ...settings };
      const incoming = normalizeImChannel(command.channel);
      if (!incoming) {
        const error = "通道 id 或类型不合法（id 只能用字母/数字/下划线/短横线）";
        pushRuntimeMessage({ type: "im.save-result", requestId: command.requestId, ok: false, error });
        return true;
      }
      const secret = command.appSecret?.trim();
      let secretConfigured = Boolean(imSecret(incoming.kind, incoming.id));
      let secretError: string | undefined;
      if (secret) {
        if (saveCredential(imCredentialKey(incoming.kind, incoming.id), secret)) {
          secretConfigured = true;
        } else {
          // 配置照样落盘（用户不必重填其它字段），但结果是失败的：密钥没存进去。
          secretConfigured = false;
          secretError = incoming.kind === "feishu"
            ? "系统加密存储不可用，App Secret 未保存（重启后需要重新填写）"
            : "系统加密存储不可用，接入 Token 未保存（重启后需要重新填写）";
        }
      }
      const channel: ImChannelConfig = { ...incoming, ...(secretConfigured ? { appSecretConfigured: true } : {}) };
      const channels = settings.im?.channels ?? [];
      const nextChannels = channels.some((item) => item.id === channel.id)
        ? channels.map((item) => (item.id === channel.id ? channel : item))
        : [...channels, channel];
      settings.im = { enabled: command.enabled ?? settings.im?.enabled === true, channels: nextChannels };
      persistSettings().schedule(diffSettings(previous, settings));
      // 保存即应用：连接参数变了就重建（旧 socket 先关）。
      startImGateway();
      // 配置的权威快照单独一帧：设置弹窗关闭时会把 store 回滚到打开时的草稿基线
      // （`initialSettingsRef`），IM 通道不是在弹窗里草稿保存的，必须让渲染端能追到
      // 主进程刚落盘的这份，否则「保存成功、退出设置重进就没了」（2026-11-13）。
      pushRuntimeMessage({ type: "im.settings", ...(settings.im ? { im: settings.im } : {}) });
      pushRuntimeMessage({ type: "im.status", status: imGatewayStatus() });
      // 回执带**落盘后的权威配置**（含 appSecretConfigured）：面板据此显示「已保存」
      // 并回填密钥状态，不再靠本地计时器假装成功。
      pushRuntimeMessage({
        type: "im.save-result",
        requestId: command.requestId,
        ok: secretError === undefined,
        channel,
        enabled: settings.im.enabled,
        ...(secretError ? { error: secretError } : {})
      });
      return true;
    }
    case "im.channel.delete": {
      const settings = loadSettings();
      const previous = { ...settings };
      const removed = (settings.im?.channels ?? []).find((item) => item.id === command.channelId);
      const channels = (settings.im?.channels ?? []).filter((item) => item.id !== command.channelId);
      if (channels.length === 0) delete settings.im;
      else settings.im = { enabled: settings.im?.enabled === true, channels };
      // 按被删通道的真实 kind 清密钥（两种 kind 的键不同，猜错就会留下一片不属于任何通道的密钥）。
      for (const kind of removed ? [removed.kind] : ["feishu", "custom"] as const) {
        deleteCredential(imCredentialKey(kind, command.channelId));
      }
      persistSettings().schedule(diffSettings(previous, settings));
      startImGateway();
      // 删除没有保存回执：同样推权威快照，否则列表会一直留着已删通道（点删除像没反应）。
      pushRuntimeMessage({ type: "im.settings", ...(settings.im ? { im: settings.im } : {}) });
      pushRuntimeMessage({ type: "im.status", status: imGatewayStatus() });
      return true;
    }
    case "im.channel.test": {
      void ensureImGateway().testChannel({
        requestId: command.requestId,
        channelId: command.channelId,
        ...(command.appId !== undefined ? { appId: command.appId } : {}),
        ...(command.appSecret !== undefined ? { appSecret: command.appSecret } : {}),
        ...(command.domain !== undefined ? { domain: command.domain } : {})
      });
      return true;
    }
    case "im.status": {
      pushRuntimeMessage({ type: "im.status", status: imGatewayStatus() });
      return true;
    }
    default:
      return false;
  }
}

function webhookSecret(ruleId: string): string | undefined {
  ensureCredentialsLoaded();
  return credentialsCache[webhookCredentialKey(ruleId)];
}

function ensureWebhookGateway(): WebhookGateway {
  if (!webhookGateway) {
    webhookGateway = new WebhookGateway({
      userDataDir: app.getPath("userData"),
      getSecret: (ruleId) => webhookSecret(ruleId),
      saveSecret: (ruleId, secret) => saveCredential(webhookCredentialKey(ruleId), secret),
      deleteSecret: (ruleId) => deleteCredential(webhookCredentialKey(ruleId)),
      onEvent: (rule, event) => {
        if (!runtimeProcess) {
          const deliveryIds = event.deliveryIds?.length ? event.deliveryIds : [event.deliveryId];
          webhookGateway?.updateDeliveryOutcome(deliveryIds, "error", "CA 运行时尚未就绪，事件未能触发");
          pushRuntimeMessage({ type: "log", level: "warn", message: `收到 Webhook「${rule.name}」，但 CA 运行时尚未就绪` });
          return;
        }
        runtimeProcess.postMessage({ type: "webhook.event", rule, event } satisfies RuntimeCommand);
      },
      onStatusChange: (status) => pushRuntimeMessage({ type: "webhook.status", status }),
      onConfigChange: (config) => pushRuntimeMessage({ type: "webhook.config", config }),
      onDeliveriesChange: (items) => pushRuntimeMessage({ type: "webhook.deliveries", items }),
      onLog: (level, message) => pushRuntimeMessage({ type: "log", level, message })
    });
  }
  return webhookGateway;
}

function startWebhookGateway(): void {
  void ensureWebhookGateway().start();
}

function webhookGatewayConfig() {
  return ensureWebhookGateway().config();
}

function webhookGatewayStatus() {
  return ensureWebhookGateway().status();
}

function handleWebhookCommand(command: RuntimeCommand): boolean {
  switch (command.type) {
    case "webhook.gateway.save": {
      const gw = ensureWebhookGateway();
      void gw.saveGatewaySettings({ enabled: command.enabled, host: command.host, port: command.port }).then((res) => {
        pushRuntimeMessage({
          type: "webhook.op-result",
          requestId: command.requestId,
          ok: res.ok,
          ...(res.ok ? { message: command.enabled ? "Webhook 网关已保存并启动" : "Webhook 网关已停用" } : {}),
          ...(res.error ? { error: res.error } : {})
        });
      });
      return true;
    }
    case "webhook.rule.save": {
      const gw = ensureWebhookGateway();
      const res = gw.saveRule(command.rule, command.secret);
      pushRuntimeMessage({
        type: "webhook.op-result",
        requestId: command.requestId,
        ok: res.ok,
        ...(res.ok ? { message: `已保存规则「${res.rule?.name ?? command.rule.name}」` } : {}),
        ...(res.error ? { error: res.error } : {})
      });
      return true;
    }
    case "webhook.rule.delete": {
      ensureWebhookGateway().deleteRule(command.ruleId);
      pushRuntimeMessage({
        type: "webhook.op-result",
        requestId: command.requestId,
        ok: true,
        message: "已删除 Webhook 规则"
      });
      return true;
    }
    case "webhook.status": {
      const gw = ensureWebhookGateway();
      pushRuntimeMessage({ type: "webhook.config", config: gw.config() });
      pushRuntimeMessage({ type: "webhook.status", status: gw.status() });
      pushRuntimeMessage({ type: "webhook.deliveries", items: gw.deliveries() });
      return true;
    }
    case "webhook.deliveries": {
      pushRuntimeMessage({ type: "webhook.deliveries", items: ensureWebhookGateway().deliveries(command.limit) });
      return true;
    }
    case "webhook.redeliver": {
      const res = ensureWebhookGateway().redeliver(command.deliveryId);
      pushRuntimeMessage({
        type: "webhook.op-result",
        requestId: command.requestId,
        ok: res.ok,
        ...(res.message ? { message: res.message } : {}),
        ...(res.error ? { error: res.error } : {})
      });
      return true;
    }
    case "webhook.simulate": {
      const res = ensureWebhookGateway().simulate(command.ruleId, command.eventType);
      pushRuntimeMessage({
        type: "webhook.op-result",
        requestId: command.requestId,
        ok: res.ok,
        ...(res.message ? { message: res.message } : {}),
        ...(res.error ? { error: res.error } : {})
      });
      return true;
    }
    default:
      return false;
  }
}

function remoteSecret(key: string): string | undefined {
  ensureCredentialsLoaded();
  return credentialsCache[key];
}

function ensureRemoteSecrets(rotateToken = false): { token?: string; e2eeKey?: string; desktopSecret?: string; relayAccessKey?: string; ok: boolean } {
  let token = rotateToken ? undefined : remoteSecret(REMOTE_TOKEN_KEY);
  let e2eeKey = remoteSecret(REMOTE_E2EE_KEY);
  let desktopSecret = remoteSecret(REMOTE_DESKTOP_SECRET_KEY);
  let ok = true;
  if (!token) {
    token = randomBytes(24).toString("base64url");
    if (!saveCredential(REMOTE_TOKEN_KEY, token)) ok = false;
  }
  if (!e2eeKey) {
    e2eeKey = generateE2eeKeyBase64Url();
    if (!saveCredential(REMOTE_E2EE_KEY, e2eeKey)) ok = false;
  }
  if (!desktopSecret) {
    desktopSecret = randomBytes(24).toString("base64url");
    if (!saveCredential(REMOTE_DESKTOP_SECRET_KEY, desktopSecret)) ok = false;
  }
  const relayAccessKey = remoteSecret(REMOTE_RELAY_ACCESS_KEY);
  return { token, e2eeKey, desktopSecret, relayAccessKey, ok };
}

function createRemoteBridge(): RemoteBridge {
  return new RemoteBridge({
    getSettings: () => loadSettings(),
    getSecrets: () => ({
      token: remoteSecret(REMOTE_TOKEN_KEY),
      e2eeKey: remoteSecret(REMOTE_E2EE_KEY),
      desktopSecret: remoteSecret(REMOTE_DESKTOP_SECRET_KEY),
      relayAccessKey: remoteSecret(REMOTE_RELAY_ACCESS_KEY)
    }),
    getDesktopMeta: () => ({ name: hostname() || "CA", platform: process.platform, version: app.getVersion() }),
    sendToRuntime: (command) => sendToRuntime(command),
    pushToDesktop: (message) => pushRuntimeMessage(message),
    getLatestSnapshot: () => latestSnapshot,
    getLatestCatalog: () => latestCatalog,
    getPendingPermissions: () => pendingPermissions.list(),
    getPendingQuestions: () => pendingQuestions.list(),
    listWorkspaceDirectory: (workspace, relativePath) => listWorkspaceDirectory(workspace, relativePath),
    searchWorkspaceFiles: (workspace, query) => searchWorkspaceFiles(workspace, query),
    readWorkspaceFilePreview: (workspace, relativePath) => readWorkspaceFilePreview(workspace, relativePath),
    handleTerminalCommand: (command) => terminalManager.handle(command),
    handleSshCommand: (command) => ensureSshManager().handleAsync(command) ?? ensureSshManager().handle(command),
    watchCoordinator: remoteWatchCoordinator,
    log: (level, message) => {
      console.log(`[remote] ${message}`);
      if (level === "warn") pushRuntimeMessage({ type: "log", level: "warn", message: `移动端远程：${message}` });
    }
  });
}

function ensureRemoteBridge(): RemoteBridge {
  if (!remoteBridge) remoteBridge = createRemoteBridge();
  return remoteBridge;
}

function startRemoteBridge(): void {
  try {
    ensureRemoteBridge().start();
  } catch (error) {
    console.warn(`移动端远程桥接启动失败：${String(error)}`);
  }
}

function remoteBridgeStatus() {
  return remoteBridge?.status() ?? {
    enabled: false,
    lanListening: false,
    lanUrls: [],
    relayState: "off" as const,
    clients: []
  };
}

function handleRemoteCommand(command: RuntimeCommand): boolean {
  switch (command.type) {
    case "remote.settings.save": {
      const settings = loadSettings();
      const previous = { ...settings };
      const normalized = normalizeRemoteSettings({
        ...command.remote,
        deviceId: command.remote.deviceId || settings.remote?.deviceId || `pc-${randomBytes(6).toString("hex")}`
      });
      if (!normalized) {
        pushRuntimeMessage({ type: "remote.save-result", requestId: command.requestId, ok: false, error: "移动端远程配置参数无效" });
        return true;
      }
      let secretOk = true;
      if (normalized.enabled) {
        secretOk = ensureRemoteSecrets(false).ok;
      }
      if (command.relayAccessKey !== undefined) {
        const trimmedKey = command.relayAccessKey.trim();
        if (trimmedKey) {
          if (!saveCredential(REMOTE_RELAY_ACCESS_KEY, trimmedKey)) secretOk = false;
        } else {
          deleteCredential(REMOTE_RELAY_ACCESS_KEY);
        }
      }
      const nextRemote = {
        ...normalized,
        ...(remoteSecret(REMOTE_TOKEN_KEY) ? { tokenConfigured: true } : {}),
        ...(remoteSecret(REMOTE_RELAY_ACCESS_KEY) ? { relayAccessKeyConfigured: true } : {})
      };
      settings.remote = nextRemote;
      persistSettings().schedule(diffSettings(previous, settings));
      ensureRemoteBridge().restart();
      pushRuntimeMessage({ type: "remote.settings", remote: nextRemote });
      pushRuntimeMessage({ type: "remote.status", status: remoteBridgeStatus() });
      pushRuntimeMessage({
        type: "remote.save-result",
        requestId: command.requestId,
        ok: secretOk,
        remote: nextRemote,
        ...(!secretOk ? { error: "系统加密存储不可用，配对凭据未能持久化" } : {})
      });
      return true;
    }
    case "remote.token.rotate": {
      const settings = loadSettings();
      const previous = { ...settings };
      const ensured = ensureRemoteSecrets(true);
      if (settings.remote) {
        settings.remote = { ...settings.remote, tokenConfigured: Boolean(ensured.token) };
        persistSettings().schedule(diffSettings(previous, settings));
      }
      ensureRemoteBridge().restart();
      if (settings.remote) pushRuntimeMessage({ type: "remote.settings", remote: settings.remote });
      pushRuntimeMessage({ type: "remote.status", status: remoteBridgeStatus() });
      pushRuntimeMessage({
        type: "remote.save-result",
        requestId: command.requestId,
        ok: ensured.ok,
        ...(settings.remote ? { remote: settings.remote } : {}),
        ...(!ensured.ok ? { error: "刷新 Token 失败：系统加密存储不可用" } : {})
      });
      return true;
    }
    case "remote.status":
      pushRuntimeMessage({ type: "remote.status", status: remoteBridgeStatus() });
      return true;
    default:
      return false;
  }
}

/** 主进程 → 渲染端的 runtime 消息（与其它推送同一条通道）。 */
function pushRuntimeMessage(message: RuntimeMessage): void {
  mainWindow?.webContents.send("runtime:message", message);
}

/**
 * 内网 Skill 商店的地址配置由**主进程独占**：
 * - 配置落 `settings.intranetStore`（normalizeIntranetStore 是唯一读入口，migrateSettings 负责读回）；
 * - 这两条命令主进程直接处理、不转发 utility（utility 没有这个分支，转发只会静默丢弃）；
 * - 浏览类命令在转发前注入 `baseUrl`（见 enrichSkillStoreCommand）——utility 没有 Electron API，
 *   读不到 settings。先例：jev.test 由这里补 apiKey。
 */
function ensureIntranetUpdater(): IntranetUpdaterController {
  if (intranetUpdater) return intranetUpdater;
  intranetUpdater = new IntranetUpdaterController({
    appVersion: app.getVersion(),
    userDataDir: app.getPath("userData"),
    resourcesPath: app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources"),
    exeDir: app.isPackaged ? dirname(app.getPath("exe")) : undefined,
    getConfig: () => loadSettings().intranetUpdate,
    saveConfig: (next) => {
      const settings = loadSettings();
      const previous = { ...settings };
      if (next) settings.intranetUpdate = next;
      else delete settings.intranetUpdate;
      persistSettings().schedule(diffSettings(previous, settings));
    },
    pushState: (state, requestId, notice) => {
      pushRuntimeMessage({
        type: "intranet-update.state",
        state,
        ...(requestId ? { requestId } : {}),
        ...(notice ? { notice } : {})
      });
    },
    onRuntimeBridgeChanged: (runtimeEnv) => {
      if (runtimeProcess) {
        sendToRuntime({ type: "runtime-pack.updated", runtimeEnv });
      }
    },
    scheduleInstallOnQuit: (plan) => {
      pendingAppInstaller = plan;
      if (quitting) return;
      quitting = true;
      // 留短窗口让渲染端的自定义安装过渡界面完成绘制，再优雅退出并由 will-quit 拉起一键覆盖安装。
      setTimeout(() => app.quit(), 320);
    },
    chooseLocalZip: async () => {
      const options: Electron.OpenDialogOptions = {
        title: "选择 ChatAnyTime 运行时扩展包（.zip）",
        properties: ["openFile"],
        filters: [{ name: "运行时扩展包", extensions: ["zip"] }]
      };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      return result.canceled ? undefined : result.filePaths[0];
    },
    chooseInstallDir: async (defaultPath) => {
      const options: Electron.OpenDialogOptions = {
        title: "选择运行时扩展包存放目录",
        defaultPath: existsSync(defaultPath) ? defaultPath : undefined,
        properties: ["openDirectory", "createDirectory"]
      };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      return result.canceled ? undefined : result.filePaths[0];
    },
    openPath: async (targetPath) => {
      await shell.openPath(targetPath);
    }
  });
  return intranetUpdater;
}

function handleIntranetStoreCommand(command: RuntimeCommand): boolean {
  if (command.type !== "skill-store.source.save" && command.type !== "skill-store.source.clear") return false;
  const settings = loadSettings();
  const previous = { ...settings };
  if (command.type === "skill-store.source.save") {
    const config = normalizeIntranetStore({ baseUrl: command.baseUrl, ...(command.name ? { name: command.name } : {}) });
    if (!config) {
      pushRuntimeMessage({
        type: "skill-store-result",
        result: { kind: "source", requestId: command.requestId, ok: false, error: "内网商店地址不合法：必须是 http:// 或 https:// 开头的绝对地址（可带路径前缀，不要带查询参数）" }
      });
      return true;
    }
    settings.intranetStore = config;
    pushRuntimeMessage({ type: "skill-store-result", result: { kind: "source", requestId: command.requestId, ok: true, config } });
  } else {
    delete settings.intranetStore;
    pushRuntimeMessage({ type: "skill-store-result", result: { kind: "source", requestId: command.requestId, ok: true } });
  }
  persistSettings().schedule(diffSettings(previous, settings));
  return true;
}

/**
 * 转发前给内网商店命令补 `baseUrl`：utility 只认命令里带的地址，不读 settings。
 * 未配置时注入 undefined，由 utility 回一条中文错误（面板内联展示，不静默失败）。
 */
function enrichSkillStoreCommand(command: RuntimeCommand): RuntimeCommand {
  switch (command.type) {
    case "skill-store.list":
    case "skill-store.top":
    case "skill-store.categories":
    case "skill-store.detail":
    case "skill-store.install":
    case "skill-store.uninstall":
    case "skill-store.check-updates":
    case "skill-store.diff":
      return command.source === "intranet" ? { ...command, baseUrl: loadSettings().intranetStore?.baseUrl } : command;
    case "skill-store.source.test":
      return { ...command, baseUrl: command.baseUrl?.trim() || loadSettings().intranetStore?.baseUrl };
    default:
      return command;
  }
}

/**
 * 自定义作品市场地址配置由主进程独占（与内网 Skill 商店完全同构）：
 * - 落 `settings.galleryMarket`（`normalizeGalleryMarket` 唯一读入口，`migrateSettings` 读回）；
 * - 浏览/详情/预检安装/测连命令转发前由主进程注入 `baseUrl`。
 */
function handleGalleryMarketCommand(command: RuntimeCommand): boolean {
  if (command.type !== "gallery-market.source.save" && command.type !== "gallery-market.source.clear") return false;
  const settings = loadSettings();
  const previous = { ...settings };
  if (command.type === "gallery-market.source.save") {
    const config = normalizeGalleryMarket({ baseUrl: command.baseUrl, ...(command.name ? { name: command.name } : {}) });
    if (!config) {
      pushRuntimeMessage({
        type: "gallery-market-result",
        result: { kind: "source", requestId: command.requestId, ok: false, error: "作品市场地址不合法：必须是 http:// 或 https:// 开头的绝对地址（可带路径前缀或以 .json 结尾，不要带查询参数）" }
      });
      return true;
    }
    settings.galleryMarket = config;
    pushRuntimeMessage({ type: "gallery-market-result", result: { kind: "source", requestId: command.requestId, ok: true, config } });
  } else {
    delete settings.galleryMarket;
    pushRuntimeMessage({ type: "gallery-market-result", result: { kind: "source", requestId: command.requestId, ok: true } });
  }
  persistSettings().schedule(diffSettings(previous, settings));
  return true;
}

/**
 * 自定义主题商店命令由主进程统一处理（主进程独占 `settings.themeMarket`、`settings.appearance` 与 `pidesktop-themes/` 资产目录）：
 * - `source.save/clear` 落 `settings.themeMarket`；
 * - `source.test/list/detail` 直连主题商店 REST API（或静态 `.json` 索引）；
 * - `install` 下载 `.cattheme` → 校验 sha256 与清单 → 原子落盘到 `<themesDir>/<themeId>/` → 写入 `customThemes`；
 * - `publish-local` / `upload-package` 打包本地自定义主题或目录/压缩包并上传至主题商店。
 */
function handleThemeMarketCommand(command: RuntimeCommand): boolean {
  if (!command.type.startsWith("theme-market.")) return false;

  if (command.type === "theme-market.source.save" || command.type === "theme-market.source.clear") {
    const settings = loadSettings();
    const previous = { ...settings };
    if (command.type === "theme-market.source.save") {
      const config = normalizeThemeMarket({ baseUrl: command.baseUrl, ...(command.name ? { name: command.name } : {}) });
      if (!config) {
        pushRuntimeMessage({
          type: "theme-market-result",
          result: { kind: "source", requestId: command.requestId, ok: false, error: "主题商店地址不合法：必须是 http:// 或 https:// 开头的绝对地址（如 http://host:8788/themes，不要带查询参数）" }
        });
        return true;
      }
      settings.themeMarket = config;
      pushRuntimeMessage({ type: "theme-market-result", result: { kind: "source", requestId: command.requestId, ok: true, config } });
    } else {
      delete settings.themeMarket;
      pushRuntimeMessage({ type: "theme-market-result", result: { kind: "source", requestId: command.requestId, ok: true } });
    }
    persistSettings().schedule(diffSettings(previous, settings));
    return true;
  }

  void (async () => {
    const resolveBaseUrl = (override?: string): string => {
      const url = override?.trim() || loadSettings().themeMarket?.baseUrl;
      if (!url) throw new Error("尚未配置主题商店地址，请先填写主题商店地址");
      return url;
    };

    switch (command.type) {
      case "theme-market.source.test": {
        try {
          const baseUrl = resolveBaseUrl(command.baseUrl);
          const info = await themeMarketClient.themeMarketPing(baseUrl);
          const modeLabel = info.mode === "static" ? "静态索引源" : "主题商店服务";
          const countLabel = info.themeCount !== undefined ? `，共 ${info.themeCount} 套主题` : "";
          const message = `连接成功（${info.name ?? modeLabel}${countLabel}，延迟 ${info.latencyMs}ms）`;
          pushRuntimeMessage({ type: "theme-market-result", result: { kind: "source-test", requestId: command.requestId, ok: true, info, message } });
        } catch (error) {
          pushRuntimeMessage({ type: "theme-market-result", result: { kind: "source-test", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
        }
        break;
      }
      case "theme-market.list": {
        try {
          const baseUrl = resolveBaseUrl(command.baseUrl);
          const { total, themes, storeName } = await themeMarketClient.themeMarketList(baseUrl, command.query);
          pushRuntimeMessage({
            type: "theme-market-result",
            result: { kind: "list", requestId: command.requestId, ok: true, query: command.query, total, themes, ...(storeName ? { storeName } : {}) }
          });
        } catch (error) {
          pushRuntimeMessage({ type: "theme-market-result", result: { kind: "list", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
        }
        break;
      }
      case "theme-market.detail": {
        try {
          const baseUrl = resolveBaseUrl(command.baseUrl);
          const detail = await themeMarketClient.themeMarketDetail(baseUrl, command.slug, command.version);
          pushRuntimeMessage({ type: "theme-market-result", result: { kind: "detail", requestId: command.requestId, ok: true, detail } });
        } catch (error) {
          pushRuntimeMessage({ type: "theme-market-result", result: { kind: "detail", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
        }
        break;
      }
      case "theme-market.install": {
        try {
          const baseUrl = resolveBaseUrl(command.baseUrl);
          const downloaded = await themeMarketClient.themeMarketDownloadPackage(baseUrl, command.slug, command.version);
          const settings = loadSettings();
          const previous = structuredClone(settings);
          const existing = settings.appearance.customThemes.find(
            (item) => item.market?.slug?.toLowerCase() === command.slug.toLowerCase()
          );
          const themeId = existing?.id ?? `custom-${randomUUID()}`;
          const themesDir = themeAssetsDirFor(resolveThemeAgentDir());
          const installed = await installCatthemeBufferToDisk({ archiveBytes: downloaded.bytes, themesDir, themeId });
          const marketMeta = {
            slug: installed.manifest.slug,
            version: installed.manifest.version,
            ...(installed.manifest.author ? { author: installed.manifest.author } : {}),
            ...(installed.manifest.description ? { description: installed.manifest.description } : {}),
            ...(installed.manifest.tags.length > 0 ? { tags: installed.manifest.tags } : {}),
            marketBaseUrl: downloaded.storeBaseUrl,
            updatedAt: Date.now()
          };
          const nextEntry = { id: themeId, name: installed.manifest.name, css: installed.css, market: marketMeta };
          const nextCustomThemes = existing
            ? settings.appearance.customThemes.map((item) => (item.id === themeId ? nextEntry : item))
            : [...settings.appearance.customThemes, nextEntry];
          settings.appearance = {
            ...settings.appearance,
            customThemes: nextCustomThemes,
            ...(command.applyImmediately ? { customCss: installed.css, customCssThemeId: themeId } : {})
          };
          persistSettings().schedule(diffSettings(previous, settings));
          pushRuntimeMessage({
            type: "theme-market-result",
            result: {
              kind: "install",
              requestId: command.requestId,
              ok: true,
              outcome: {
                themeId,
                name: installed.manifest.name,
                css: installed.css,
                slug: installed.manifest.slug,
                version: installed.manifest.version,
                assetCount: installed.assetCount,
                bytes: installed.bytes,
                updatedExisting: Boolean(existing),
                applied: Boolean(command.applyImmediately),
                market: marketMeta
              }
            }
          });
        } catch (error) {
          pushRuntimeMessage({
            type: "theme-market-result",
            result: { kind: "install", requestId: command.requestId, ok: false, slug: command.slug, error: error instanceof Error ? error.message : String(error) }
          });
        }
        break;
      }
      case "theme-market.publish-local": {
        try {
          const baseUrl = resolveBaseUrl(command.baseUrl);
          const settings = loadSettings();
          const localTheme = settings.appearance.customThemes.find((item) => item.id === command.themeId);
          if (!localTheme) throw new Error("找不到要发布的本地主题，请先保存后再试");
          const themesDir = themeAssetsDirFor(resolveThemeAgentDir());
          const packaged = await packageLocalThemeToCattheme({
            theme: localTheme,
            themesDir,
            meta: command.meta,
            readme: command.readme
          });
          const uploaded = await themeMarketClient.themeMarketUploadPackage(baseUrl, packaged.buffer, {
            ...(command.changelog ? { changelog: command.changelog } : {}),
            ...(command.token ? { token: command.token } : {}),
            ...(command.overwrite ? { overwrite: true } : {})
          });
          const marketMeta = {
            slug: uploaded.slug,
            version: uploaded.version,
            ...(command.meta.author?.trim() ? { author: command.meta.author.trim() } : {}),
            ...(command.meta.description?.trim() ? { description: command.meta.description.trim() } : {}),
            ...(command.meta.tags && command.meta.tags.length > 0 ? { tags: command.meta.tags } : {}),
            marketBaseUrl: uploaded.storeBaseUrl,
            updatedAt: Date.now()
          };
          const previous = structuredClone(settings);
          settings.appearance = {
            ...settings.appearance,
            customThemes: settings.appearance.customThemes.map((item) =>
              item.id === command.themeId ? { ...item, market: marketMeta } : item
            )
          };
          persistSettings().schedule(diffSettings(previous, settings));
          pushRuntimeMessage({
            type: "theme-market-result",
            result: {
              kind: "publish",
              requestId: command.requestId,
              ok: true,
              slug: uploaded.slug,
              version: uploaded.version,
              storeBaseUrl: uploaded.storeBaseUrl,
              ...(uploaded.replaced ? { replaced: true } : {}),
              assetCount: packaged.assetCount,
              archiveBytes: packaged.buffer.length,
              themeId: command.themeId,
              market: marketMeta
            }
          });
        } catch (error) {
          pushRuntimeMessage({
            type: "theme-market-result",
            result: { kind: "publish", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) }
          });
        }
        break;
      }
      case "theme-market.upload-package": {
        try {
          const baseUrl = resolveBaseUrl(command.baseUrl);
          let archiveBuffer: Buffer;
          let assetCount = 0;
          if (command.sourceKind === "dir") {
            const packaged = await packageDirectoryToCattheme({
              dirPath: command.sourcePath,
              meta: command.meta,
              readme: command.readme
            });
            archiveBuffer = packaged.buffer;
            assetCount = packaged.assetCount;
          } else {
            archiveBuffer = readFileSync(command.sourcePath);
          }
          const uploaded = await themeMarketClient.themeMarketUploadPackage(baseUrl, archiveBuffer, {
            ...(command.changelog ? { changelog: command.changelog } : {}),
            ...(command.token ? { token: command.token } : {}),
            ...(command.overwrite ? { overwrite: true } : {}),
            ...(command.sourceKind === "file" && command.meta ? {
              slug: command.meta.slug,
              version: command.meta.version,
              name: command.meta.name,
              author: command.meta.author,
              description: command.meta.description,
              tags: command.meta.tags
            } : {})
          });
          pushRuntimeMessage({
            type: "theme-market-result",
            result: {
              kind: "publish",
              requestId: command.requestId,
              ok: true,
              slug: uploaded.slug,
              version: uploaded.version,
              storeBaseUrl: uploaded.storeBaseUrl,
              ...(uploaded.replaced ? { replaced: true } : {}),
              assetCount,
              archiveBytes: archiveBuffer.length
            }
          });
        } catch (error) {
          pushRuntimeMessage({
            type: "theme-market-result",
            result: { kind: "publish", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) }
          });
        }
        break;
      }
    }
  })();

  return true;
}

function enrichGalleryMarketCommand(command: RuntimeCommand): RuntimeCommand {
  switch (command.type) {
    case "gallery-market.list":
    case "gallery-market.detail":
    case "gallery-market.prepare-install":
    case "gallery-market.publish":
      return { ...command, baseUrl: command.baseUrl?.trim() || loadSettings().galleryMarket?.baseUrl };
    case "gallery-market.source.test":
      return { ...command, baseUrl: command.baseUrl?.trim() || loadSettings().galleryMarket?.baseUrl };
    default:
      return command;
  }
}

// 保留活跃的桌面通知实例引用，避免在用户延迟点击前被 V8 GC 回收导致 click 事件丢失。
const activeHookNotifications = new Set<Notification>();
const MAX_ACTIVE_HOOK_NOTIFICATIONS = 20;

// 桌面通知是主进程专属能力（utility 进程没有 Electron API），钩子的 notify
// 动作经 hook-notify 推送到达这里；该消息不转发渲染器。聊天软件同款免打扰
// 语义：通知关于用户正在查看的会话（激活或分屏格子中可见，由 utility 端以
// visible 标记）、且窗口处于焦点且未最小化时不再打扰——回复就在眼前；后台
// 会话跑完、窗口失焦/最小化时照常提醒。visible 缺省时回退到激活会话比对。
function showHookNotification(title: string, body: string, sessionId?: string, visible?: boolean): void {
  const beingViewed = visible ?? (sessionId !== undefined && latestSnapshot?.sessionId === sessionId);
  if (
    beingViewed &&
    mainWindow && !mainWindow.isDestroyed() &&
    mainWindow.isFocused() && !mainWindow.isMinimized()
  ) {
    return;
  }
  if (!Notification.isSupported()) {
    console.warn(`钩子通知（系统不支持桌面通知）：${title} ${body}`);
    return;
  }
  const notification = new Notification({ title, body });
  activeHookNotifications.add(notification);
  if (activeHookNotifications.size > MAX_ACTIVE_HOOK_NOTIFICATIONS) {
    const oldest = activeHookNotifications.values().next().value;
    if (oldest) activeHookNotifications.delete(oldest);
  }
  const release = (): void => { activeHookNotifications.delete(notification); };
  notification.on("close", release);
  notification.on("failed", release);
  notification.on("click", () => {
    release();
    showMainWindow();
    const targetSessionId = sessionId?.trim();
    if (targetSessionId && targetSessionId !== "test-session" && runtimeProcess) {
      try {
        sendToRuntime({ type: "session.focus", sessionId: targetSessionId, silent: true });
      } catch {
        // 运行时正在重启时忽略跳转，避免未捕获异常
      }
    }
  });
  notification.show();
}
function startRuntime(): void {
  // 重建运行时：旧的外部 CLI 进程一律回收（它们归属旧 utility 实例，谁也接不回去）。
  codexSupervisor?.shutdown();
  antigravitySupervisor?.shutdown();
  // 打包态禁用 stdio pipe：开发态才把 utility 日志转发到主进程控制台；若打包态仍用
  // `stdio: "pipe"` 却不消费 stdout/stderr，写满 OS 管道缓冲（Windows ~20KB）后会永久阻塞 utility。
  runtimeProcess = utilityProcess.fork(runtimeEntry(), [], {
    serviceName: "CA 运行时",
    stdio: app.isPackaged ? "ignore" : "pipe"
  });
  codexSupervisor = new CodexProcessSupervisor({
    onEvent: (handle, event) => {
      // 只发给当前这条 utility；句柄不匹配的旧帧由 utility 侧按 handle 丢弃。
      runtimeProcess?.postMessage({ type: "codex.process.event", handle, event } satisfies RuntimeCommand);
    }
  });
  antigravitySupervisor = new AntigravityProcessSupervisor({
    onEvent: (handle, event) => {
      runtimeProcess?.postMessage({ type: "antigravity.process.event", handle, event } satisfies RuntimeCommand);
    }
  });
  runtimeProcess.on("message", (message: RuntimeMessage) => {
    // IM 通道先消费：im.session.ready / im.turn / im.delta 是**内部协议**，不转发
    // 渲染端；permission / permission.dismiss 仍继续走下面（桌面与手机双通道，
    // 先到先得，broker 幂等）。
    if (imGateway?.handleRuntimeMessage(message)) return;
    // 入站 Webhook 执行结果回执（内部协议，不直接转发渲染端）：回写投递历史并由网关推送最新 deliveries。
    if (message.type === "webhook.delivery.outcome") {
      webhookGateway?.updateDeliveryOutcome(message.deliveryIds, message.status, message.reason);
      return;
    }
    // Personal 主线会话文件路径回报（内部协议，不转发渲染端）：持久化 mainSessionPath，
    // 保证重启后桌面 Personal 模式与外部单一 Bot 自动命中同一条共享主线。
    if (message.type === "personal.mainSession") {
      const settings = loadSettings();
      const previous = { ...settings };
      const current = settings.personal;
      if (current?.mainSessionPath !== message.sessionPath) {
        settings.personal = { ...(current ?? { enabled: true }), mainSessionPath: message.sessionPath };
        persistSettings().schedule(diffSettings(previous, settings));
        pushRuntimeMessage({ type: "personal.settings", personal: settings.personal });
      }
      return;
    }
    // Personal 总控受控维护项目路由表（内部协议，不直接转发渲染端）：
    // 只写名称/别名/路径/默认助手/备注，若更新已有工作区路由则原样保留用户配置的 accessMode 与 worktreeIsolation。
    if (message.type === "personal.routeUpsert") {
      const settings = loadSettings();
      const previous = { ...settings };
      const current = settings.personal ?? { enabled: true };
      const existingRoutes = current.routes ?? [];
      const incomingKey = normalizePersonalWorkspaceKey(message.route.workspace);
      const matchIndex = existingRoutes.findIndex((item) => normalizePersonalWorkspaceKey(item.workspace) === incomingKey);
      const nextRoutes = matchIndex >= 0
        ? existingRoutes.map((item, index) => index === matchIndex
            ? {
                ...item,
                name: message.route.name,
                aliases: message.route.aliases,
                workspace: message.route.workspace,
                ...(message.route.agentId ? { agentId: message.route.agentId } : { agentId: undefined }),
                ...(message.route.note ? { note: message.route.note } : { note: undefined })
              }
            : item)
        : [...existingRoutes, {
            id: message.route.id,
            name: message.route.name,
            aliases: message.route.aliases,
            workspace: message.route.workspace,
            ...(message.route.agentId ? { agentId: message.route.agentId } : {}),
            ...(message.route.note ? { note: message.route.note } : {})
          }];
      settings.personal = normalizePersonalSettings({ ...current, routes: nextRoutes });
      persistSettings().schedule(diffSettings(previous, settings));
      pushRuntimeMessage({ type: "personal.settings", ...(settings.personal ? { personal: settings.personal } : {}) });
      return;
    }
    // Codex 受监管子进程（内部协议，不转发渲染端）：进程只在 main 拉起/回收，
    // utility 拿到的是受限的 stdio 事件流。
    if (message.type === "codex.process.start") {
      const supervisor = codexSupervisor;
      if (!supervisor) {
        runtimeProcess?.postMessage({
          type: "codex.process.start-result",
          requestId: message.requestId,
          ok: false,
          error: "Codex 进程监管不可用（运行时尚未启动）"
        } satisfies RuntimeCommand);
        return;
      }
      void supervisor.start(message.handle, message.options).then(
        (result) => runtimeProcess?.postMessage({
          type: "codex.process.start-result",
          requestId: message.requestId,
          ok: true,
          ...(result.pid === undefined ? {} : { pid: result.pid })
        } satisfies RuntimeCommand),
        (error: unknown) => runtimeProcess?.postMessage({
          type: "codex.process.start-result",
          requestId: message.requestId,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        } satisfies RuntimeCommand)
      );
      return;
    }
    if (message.type === "codex.process.write") {
      codexSupervisor?.write(message.handle, message.data);
      return;
    }
    if (message.type === "codex.process.stop") {
      codexSupervisor?.stop(message.handle, message.reason);
      return;
    }
    // Antigravity CLI 受监管子进程（内部协议，不转发渲染端）：同 Codex 口径。
    if (message.type === "antigravity.process.start") {
      const supervisor = antigravitySupervisor;
      if (!supervisor) {
        runtimeProcess?.postMessage({
          type: "antigravity.process.start-result",
          requestId: message.requestId,
          ok: false,
          error: "Antigravity 进程监管不可用（运行时尚未启动）"
        } satisfies RuntimeCommand);
        return;
      }
      void supervisor.start(message.handle, message.options).then(
        (result) => runtimeProcess?.postMessage({
          type: "antigravity.process.start-result",
          requestId: message.requestId,
          ok: true,
          ...(result.pid === undefined ? {} : { pid: result.pid })
        } satisfies RuntimeCommand),
        (error: unknown) => runtimeProcess?.postMessage({
          type: "antigravity.process.start-result",
          requestId: message.requestId,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        } satisfies RuntimeCommand)
      );
      return;
    }
    if (message.type === "antigravity.process.write") {
      antigravitySupervisor?.write(message.handle, message.data);
      return;
    }
    if (message.type === "antigravity.process.stop") {
      antigravitySupervisor?.stop(message.handle, message.reason);
      return;
    }
    if (message.type === "runtime-context") {
      // utility 激活成功后的唯一持久化入口：只写上下文，不转发渲染端。
      const source = loadSettings();
      const previous = { ...source };
      const nextWorkspace = typeof message.workspace === "string" && message.workspace.trim() ? message.workspace.trim() : undefined;
      if (nextWorkspace && source.lastWorkspace !== nextWorkspace) source.lastWorkspace = nextWorkspace;
      if (message.agentId && source.agents.some((agent) => agent.id === message.agentId && !agent.archived) && source.currentAgentId !== message.agentId) {
        source.currentAgentId = message.agentId;
      }
      persistSettings().schedule(diffSettings(previous, source));
      return;
    }
    if (message.type === "hook-notify") {
      showHookNotification(message.title, message.body, message.sessionId, message.visible);
      return;
    }
    if (message.type === "open-external") {
      // MCP OAuth 授权页：用系统默认浏览器打开（utility 进程无 Electron API）。
      void import("electron").then(({ shell }) => shell.openExternal(message.url)).catch((error) => {
        console.warn(`打开外部链接失败：${message.url} ${String(error)}`);
      });
      return;
    }
    if (message.type === "open-path") {
      // 在系统文件管理器中打开本地目录（如 Skill 所在目录；仅由 utility 按已知资源 id 触发）。
      void import("electron").then(({ shell }) => shell.openPath(message.path)).then((err) => {
        if (err) console.warn(`打开目录失败：${message.path} ${err}`);
      }).catch((error) => {
        console.warn(`打开目录失败：${message.path} ${String(error)}`);
      });
      return;
    }
    if (message.type === "browser-automation.request") {
      // AI 浏览器操作：后台会话在隐藏宿主内静默独占运行，前台会话驱动可见预览标签页。
      if (browserAutomationController) {
        void browserAutomationController.handle(message.sessionKey, message.request, {
          background: message.background === true,
          ...(message.workspace ? { workspace: message.workspace } : {})
        }).then((result) => {
          runtimeProcess?.postMessage({ type: "browser-automation.result", requestId: message.requestId, result });
        });
      } else {
        runtimeProcess?.postMessage({ type: "browser-automation.result", requestId: message.requestId, result: { ok: false, error: "浏览器自动化控制器当前不可用（窗口未创建）" } });
      }
      return;
    }
    if (message.type === "ssh-automation.request") {
      // AI SSH 操作（连接/执行/交互输入/读取）：连接归 tab 所有，会话销毁不释放。
      // 批量执行（batch-exec / batch-status）走**批量管理器**而不是连接管理器：它只开
      // 临时短连接、不碰用户的终端标签（两者共享同一套凭据/指纹，见 ensureSshBatch）。
      const request = message.request;
      const result = request.op === "batch-exec" || request.op === "batch-status" || request.op === "batch-cancel"
        ? handleSshBatchAutomation(request)
        : ensureSshManager().handleAutomation(message.sessionKey, request);
      void result.then((settled) => {
        runtimeProcess?.postMessage({ type: "ssh-automation.result", requestId: message.requestId, result: settled });
      });
      return;
    }
    if (message.type === "computer-overlay.request") {
      // 电脑控制共驾覆盖层：目标窗口发光边框 + 点击波纹 + 状态胶囊（click-through 且对截图隐形）。
      if (message.kind === "hide") {
        computerOverlayController?.hide();
      } else {
        computerOverlayController?.show({
          text: message.text ?? "",
          ...(message.bounds ? { bounds: message.bounds } : {}),
          ...(message.point ? { point: message.point } : {}),
          ...(message.mode ? { mode: message.mode } : {})
        });
      }
      return;
    }
    if (message.type === "browser-automation.session-disposed") {
      // 会话销毁（驱逐/删除/移除工作区）：释放其绑定的自动化标签页，
      // 防止隐藏的 pi-browser-* 标签各自挂着一个渲染进程无限累积。
      browserAutomationController?.releaseSession(message.sessionKey);
      return;
    }
    if (message.type === "browser-automation.background-finished") {
      // 后台任务执行完毕：未在前台围观的后台浏览器自动关闭销毁，前台围观中的降级为普通标签。
      browserAutomationController?.releaseBackgroundSession(message.sessionKey);
      return;
    }
    if (message.type === "browser-automation.cancel-session") {
      browserAutomationController?.cancelSession(message.sessionKey);
      return;
    }
    if (message.type === "design-snapshot.request") {
      // 设计导出缩略图：离屏渲染 + 截图，handle 永不 reject（内部兜底 ok:false）。
      void designSnapshotController.handle(message.request).then((result) => {
        runtimeProcess?.postMessage({ type: "design-snapshot.result", requestId: message.requestId, result });
      });
      return;
    }
    // active 通道（state / state.patch / state.resume.patch / state.recovery）统一交给
    // 按会话键控的基线缓存：它同时维护「bootstrap 要返回的当前快照」与「该向 utility
    // 要哪一次定向恢复」。增量帧也要合并进来，否则渲染端重载拿到的会是旧全量帧。
    const activeIngest = snapshotBaselines.ingest(message);
    if (activeIngest.latest) latestSnapshot = activeIngest.latest;
    if (activeIngest.recover) runtimeProcess?.postMessage(activeIngest.recover satisfies RuntimeCommand);
    // 待决提问镜像：渲染端 HMR/刷新/崩溃恢复后靠 bootstrap 把面板重新浮出来。
    // 只镜像、不裁决——真正的作答仍由 utility 的 QuestionBroker 处理。
    if (message.type === "question") pendingQuestions.record(message.request);
    if (message.type === "question.dismiss") pendingQuestions.dismiss(message.id);
    if (message.type === "permission") pendingPermissions.record(message.request);
    if (message.type === "permission.dismiss") pendingPermissions.dismiss(message.id);
    // 面板作品的数据源：无条件喂（不依赖渲染端是否在看，也不依赖主窗口是否存在）。
    panelState.ingest(message);
    if (message.type === "catalog") latestCatalog = message;
    if (message.type === "resources") {
      // 作品被删除时顺手收拾它的面板：关窗 + 清数据（删除路径在 utility / 渲染端 / AI
      // 都可能发生，所以判定放在「清单变了」这个唯一汇聚点上，不依赖谁去调了什么）。
      pruneRemovedPanelWorks(latestResources, message.resources);
      latestResources = message.resources;
    }
    if (message.type === "gallery.apps" && latestResources) {
      // utility 变更作品（发布/编辑/删除/补封面）时只发 gallery.apps 不重发整份 resources：
      // 必须同步回写 latestResources.gallery 并触发面板清理，否则删除面板作品后既不关窗也不清数据，
      // 渲染端重载后的 bootstrap 也会回退到旧清单。
      const nextResources: ResourceCatalog = { ...latestResources, gallery: message.apps };
      pruneRemovedPanelWorks(latestResources, nextResources);
      latestResources = nextResources;
    }
    if (message.type === "personal.status" && latestResources) {
      latestResources = { ...latestResources, personalStatus: message.status };
      refreshTrayStatus();
    }
    if (message.type === "custom-models") {
      const source = loadSettings();
      const previous = { ...source };
      source.providers = source.providers.map((provider) => provider.id === message.providerId ? { ...provider, models: message.models } : provider);
      persistSettings().schedule(diffSettings(previous, source));
    }
    remoteBridge?.handleRuntimeMessage(message);
    // 面板 AI 推理、记忆桥接与反向推送只归主进程消费，不转发给渲染端。
    if (message.type === "panel.ai.event") {
      panelAiBridge.handleEvent(message);
      return;
    }
    if (message.type === "panel.memory.result") {
      panelAiBridge.handleMemoryResult(message);
      return;
    }
    if (message.type === "panel.push") {
      try {
        panelPushStore.push(message.appId, {
          channel: message.channel,
          data: message.data,
          ...(message.summary ? { summary: message.summary } : {})
        });
        if (message.open && !panelWindows?.isOpen(message.appId) && !panelDocks?.isOpen(message.appId)) {
          const targetApp = latestResources?.gallery.find((item) => item.id === message.appId && item.kind === "panel");
          if (targetApp) {
            void ensurePanelWindows().open({
              id: targetApp.id,
              title: targetApp.title,
              workspace: targetApp.workspace,
              filePath: galleryAbsolutePath(targetApp.workspace, targetApp.entry),
              panel: normalizeGalleryPanelOptions(targetApp.panel),
              reload: false
            }).catch(() => undefined);
          }
        }
      } catch (error) {
        console.warn(`[gallery] 面板反向推送失败：${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    if (message.type === "runtime.shutdown-ack") {
      runtimeShutdownWaiter?.();
      return;
    }
    // 面板推送只服务面板窗口（渲染端零消费），不转发——省掉流式期间每 500ms 一次
    // 结构化克隆（载荷含最多 40 条会话摘要 + 各 live 会话的 todo）。
    // main 自己的 ingest 在上一行，不受影响。
    if (mainWindow?.isDestroyed()) return;
    if (message.type !== "sessions.live") mainWindow?.webContents.send("runtime:message", message.type === "permission" ? { ...message, request: previewPermissionRequest(message.request) } : message);
  });
  runtimeProcess.on("exit", (code) => {
    runtimeProcess = undefined;
    runtimeShutdownWaiter?.();
    // utility 意外退出：它拥有的外部 CLI 进程树必须一起回收（否则成为孤儿进程）。
    panelAiBridge.failAll("CA 运行时意外停止，AI 推理已中断");
    codexSupervisor?.shutdown();
    codexSupervisor = undefined;
    antigravitySupervisor?.shutdown();
    antigravitySupervisor = undefined;
    pendingQuestions.clear();
    pendingPermissions.clear();
    if (!quitting && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("runtime:message", { type: "error", message: `CA 运行时意外停止（退出代码 ${code}），请重启应用。` } satisfies RuntimeMessage);
    }
  });
  // Forward Pi runtime stdio only in development: in packaged builds the Pi
  // runtime is chatty (per-token/tool logs) and piping it through synchronous
  // console I/O on the main thread slows runtime→renderer message forwarding.
  if (!app.isPackaged) {
    runtimeProcess.stdout?.on("data", (chunk) => console.log(`[pi-runtime] ${String(chunk).trimEnd()}`));
    runtimeProcess.stderr?.on("data", (chunk) => console.error(`[pi-runtime] ${String(chunk).trimEnd()}`));
  }
  const settings = loadSettings();
  // 内置 Skill 目录（安装目录 resources/skills，dev 下是仓库 resources/skills）
  // 由主进程解析后随 initialize 下发：utility 进程没有 Electron API。安装目录的
  // skill 目录就是「内置 skill 的目录」，运行时直接扫（不复制到用户目录）。
  const bundledSkillsDir = resolveBundledSkillsDir(app.getAppPath(), app.isPackaged);
  if (!bundledSkillsDir) console.warn("未找到内置 Skill 目录（resources/skills），本次不注入内置来源");
  // 内置子智能体目录（<安装目录>/subagents，dev 下是仓库 resources/subagents）：
  // 同 skills 口径，直接读取、不复制到用户目录；用户自建的同名定义会盖掉它。
  const bundledSubagentsDir = resolveBundledSubagentsDir(app.getAppPath(), app.isPackaged);
  if (!bundledSubagentsDir) console.warn("未找到内置子智能体目录（resources/subagents），本次不注入内置来源");
  // 内置查找工具目录（<安装目录>/tools，dev 下是仓库 resources/tools）：fd / rg 二进制。
  // 这里只负责解析路径，真正落盘由 utility 进程做——它才有 Pi 的 getAgentDir()，
  // 而 Pi 只认 <agentDir>/bin（内网机器下载不到这两个工具，只能靠随包内置）。
  const bundledToolsDir = resolveBundledToolsDir(app.getAppPath(), app.isPackaged);
  if (!bundledToolsDir) console.warn("未找到内置查找工具目录（resources/tools），find/grep 将回退到系统 PATH 或联网下载");
  // 内置作品目录（<安装目录>/gallery，dev 下是仓库 resources/gallery）：
  // 显式 manifest.json 声明随包内置作品（如产品说明手册），运行时只读合并，不写用户 gallery.json。
  const bundledGalleryDir = resolveBundledGalleryDir(app.getAppPath(), app.isPackaged);
  // 主题资产不过 IPC（2026-09-26）：资产已落成磁盘文件（<agentDir>/pidesktop-themes/），
  // 渲染端按作用域拼 pidesktop-file://theme URL 直接读盘，完全不消费 base64；
  // 只剩「超限/写盘失败」的迁移残留会被投影剥掉。utility 侧压根不读 appearance。
  sendToRuntime({ type: "initialize", settings: settingsForRenderer(settings), apiKeys: runtimeApiKeys(), bundledSkillsDir, bundledSubagentsDir, bundledToolsDir, bundledGalleryDir, runtimeEnv: intranetUpdater?.getBridge() });
}
function createWindow(options: { show?: boolean } = {}): void {
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";
  const savedTheme = loadSettings().appearance.theme;
  const initialDark = savedTheme === "dark" || (savedTheme === "system" && nativeTheme.shouldUseDarkColors);
  const initialBg = initialDark ? "#09090b" : "#f4f4f5";
  const initialSymbol = initialDark ? "#f4f4f6" : "#18181b";
  const nextWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 680,
    show: options.show !== false,
    backgroundColor: initialBg,
    titleBarStyle: isMac ? "hiddenInset" : isWin ? "hidden" : "default",
    ...(isWin ? { titleBarOverlay: { color: initialBg, symbolColor: initialSymbol, height: 46 } } : {}),
    icon: process.platform === "win32" || process.platform === "linux" ? appIconPath : undefined,
    webPreferences: { preload: join(__dirname, "../preload/index.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: !rendererUrl }
  });
  const previewController = new BrowserPreviewController(nextWindow, (state, tabId) => {
    if (!nextWindow.isDestroyed()) nextWindow.webContents.send(`browser-preview:state:${tabId}`, state);
    if (browserAutomationController?.isBackgroundTab(tabId)) {
      browserAutomationController.emitBackgroundSessions();
    }
  }, (event) => {
    if (event.action === "closed") {
      browserAutomationController?.handleTabClosed(event.tabId);
    }
    // AI（或用户）创建/关闭标签页时同步预览面板的标签列表。
    if (!nextWindow.isDestroyed()) nextWindow.webContents.send("browser-preview:tabs", event);
  }, (pick) => {
    // 用户手动点选的页面元素（发送到聊天框流程）。
    if (!nextWindow.isDestroyed()) nextWindow.webContents.send("browser-preview:pick", pick);
  }, (tabId) => {
    // 下载策略：AI 自动化绑定且 navigate 过工作区的标签页静默落盘到工作区；其余
    // （用户自己在预览面板里浏览的标签）走人工策略——按设置直接存默认目录，或
    // 先落盘再弹「保存 / 另存为 / 取消」卡片。
    const automation = browserAutomationController?.downloadPolicy(tabId);
    if (automation && automation !== "cancel") return automation;
    const prefs = browserDownloadPrefs();
    return prefs.ask ? { dir: prefs.dir, ask: true } : { dir: prefs.dir };
  }, (info) => {
    // 下载结果（已保存/已取消）由自动化控制器汇总进下一次操作回执。
    browserAutomationController?.handleDownload(info);
  }, {
    // 人工下载的配置与两个系统对话框（设置写入由主进程单点落盘，不经渲染端 settings）。
    prefs: () => browserDownloadPrefs(),
    setPrefs: (patch) => updateBrowserDownloadPrefs(patch),
    chooseDirectory: () => chooseDownloadDirectory(nextWindow),
    chooseSavePath: (defaultPath) => chooseDownloadSavePath(nextWindow, defaultPath)
  }, (selection) => {
    if (!nextWindow.isDestroyed()) nextWindow.webContents.send("browser-preview:selection", selection);
  }, (tabId, action) => {
    if (action === "resume") browserAutomationController?.resumeTab(tabId);
    else if (action === "takeover") browserAutomationController?.takeOverTab(tabId);
    else if (action === "cancel") browserAutomationController?.cancelTab(tabId);
  });
  mainWindow = nextWindow;
  // 主窗口可见性：隐藏到托盘/最小化时让 renderer 暂停高频动画与 backdrop-filter。
  const sendWindowState = (): void => {
    if (nextWindow.isDestroyed()) return;
    nextWindow.webContents.send("app:window-state", {
      focused: nextWindow.isFocused(),
      visible: nextWindow.isVisible() && !nextWindow.isMinimized()
    });
  };
  nextWindow.on("focus", sendWindowState);
  nextWindow.on("blur", sendWindowState);
  nextWindow.on("show", sendWindowState);
  nextWindow.on("hide", sendWindowState);
  nextWindow.on("minimize", sendWindowState);
  nextWindow.on("restore", sendWindowState);
  nextWindow.webContents.on("did-finish-load", sendWindowState);
  browserPreviewController = previewController;
  browserAutomationController = new BrowserAutomationController(previewController, (tabId, reveal) => {
    // AI 开始操作某个标签页：让预览面板自动展开并激活它（用户可见）。reveal 语义
    // 见 BrowserAutomationController 构造注释：force 无条件激活；when-hidden 仅在
    // 面板未开/标签不在面板时展开（不打扰正在看其他标签的用户）。
    if (!nextWindow.isDestroyed()) nextWindow.webContents.send("browser-preview:tabs", { action: "automation-started", tabId, ...(reveal ? { reveal } : {}) });
  }, undefined, (sessions) => {
    if (!nextWindow.isDestroyed()) nextWindow.webContents.send("browser-preview:tabs", { action: "background-sessions", sessions });
  }, (sessionKey, held) => {
    runtimeProcess?.postMessage({ type: "browser-automation.hold", sessionKey, held });
  });
  // 内置浏览器的静态服务也挂上面板状态端点：AI 写面板作品时会先在这里看效果，
  // 没有数据就只能看到一个空壳（见 browser-automation.setPanelStateEndpoint）。
  browserAutomationController.setPanelStateEndpoint(panelStateEndpoint());
  computerOverlayController ??= new ComputerOverlayController();
  nextWindow.on("close", (event) => {
    // 关闭 = 退到后台（用户 2026-09-26 决策）：正在跑的会话、面板窗口、终端、SSH
    // 全部继续活着；托盘图标（懒建）与面板上的「打开主界面」是回来的路。
    // quitting 短路是必须的：app.quit() 也要经过 close，拦住就永远退不掉。
    if (quitting) return;
    // 「回得去」是隐藏的前提：隐藏后连任务栏按钮都没有了，只能靠托盘或面板回来。
    // 两者都没有时**不拦这次关闭**——退回旧行为（窗口关掉 = 应用退出），
    // 比把用户锁在一个看不见、也退不掉的进程里好（且此时没有已打开的面板窗口，
    // 光是「创建过面板控制器」不算回路）。
    if (!ensureTray().isActive() && !panelWindows?.hasOpenWindows()) {
      notifyTrayUnavailable();
      return;
    }
    // 拦下关闭：窗口只隐藏，utility 进程、Pi 会话、面板窗口都继续活着。
    event.preventDefault();
    nextWindow.hide();
    notifyHiddenToTray();
  });
  nextWindow.on("closed", () => {
    previewController.dispose();
    browserAutomationController?.dispose();
    if (browserPreviewController === previewController) browserPreviewController = undefined;
    if (browserAutomationController) browserAutomationController = undefined;
    if (mainWindow === nextWindow) mainWindow = undefined;
  });
  nextWindow.webContents.setWindowOpenHandler(({ url }) => { void import("electron").then(({ shell }) => shell.openExternal(url)); return { action: "deny" }; });
  // 主渲染端整体重载（dev 热更新的整页刷新 / Ctrl+R）⇒ 摘掉所有原生预览视图。
  // 旧渲染端不会跑任何 cleanup，它当初声明的 visible 会永久留着，而新渲染端又不
  // 认识这些标签（bootstrap 不带标签清单），不在这里兜底就会留下浮在主界面之上、
  // 谁都关不掉的视图（2026-09-28 用户实测：只能重启应用）。
  nextWindow.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) previewController.hideAllViews();
    if (details.isMainFrame && !details.isSameDocument) panelDocks?.hideAll();
  });
  // 渲染进程崩溃同理：重建后的渲染端同样不会为旧标签发 visible:false。
  nextWindow.webContents.on("render-process-gone", () => {
    previewController.hideAllViews();
    panelDocks?.hideAll();
  });
  if (rendererUrl) void nextWindow.loadURL(rendererUrl); else void nextWindow.loadFile(join(__dirname, "../renderer/index.html"));
}

/**
 * 回到主界面：有主窗口就前置，没有就重建。
 *
 * 三条路都走它（托盘图标/菜单、「面板作品」上的「打开主界面」按钮、桌面通知点击），
 * 否则早晚会出现「某个入口回不去」的缺口。
 */
function showMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  createWindow();
}

/**
 * 向渲染端推一条消息；窗口还在加载时等 `did-finish-load` 再发。
 * 启动瞬间（全局快捷键注册失败）与冷启动回唤都以两种时机到达，直接 send 会丢。
 */
function notifyRenderer(message: RuntimeMessage): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  const send = (): void => {
    if (!win.isDestroyed()) win.webContents.send("runtime:message", message);
  };
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send);
  else send();
}

/** 全局快捷键回调：把主窗口拉回来并让渲染端打开命令面板。 */
function requestPalette(): void {
  showMainWindow();
  notifyRenderer({ type: "palette.open" });
}

/**
 * 注册/注销命令面板的全局快捷键（settings.shortcuts.paletteHotkey）。
 * 幂等：值没变时直接返回，因此可以在每次 settings.save 后无条件调用。
 * 注册失败（被其他应用占用）如实告知，而不是静默当作开启。
 */
let paletteHotkeyRegistered: string | undefined;
function applyPaletteHotkey(): void {
  const accelerator = loadSettings().shortcuts?.paletteHotkey ?? "";
  if (paletteHotkeyRegistered === accelerator) return;
  if (paletteHotkeyRegistered) {
    try {
      globalShortcut.unregister(paletteHotkeyRegistered);
    } catch {
      // 已失效（例如桌面会话重启）——接着注册新值即可。
    }
    paletteHotkeyRegistered = undefined;
  }
  if (!accelerator) return;
  let registered = false;
  try {
    registered = globalShortcut.register(accelerator, requestPalette);
  } catch {
    registered = false;
  }
  if (registered) {
    paletteHotkeyRegistered = accelerator;
    return;
  }
  notifyRenderer({
    type: "shortcut.error",
    accelerator,
    message: `全局快捷键 ${accelerator} 注册失败（可能被其他软件占用）；可在 设置 → 通用 → 界面 里关闭。`
  });
}

/**
 * 面板端点的白名单动作处理（面板窗口与内置浏览器预览共用）。
 *
 * close / toggle 是「作用于发出窗口」的动作，只有面板窗口控制器能认领（靠请求
 * Referer 定位窗口）；内置浏览器预览里没有窗口可关/可切，返回 false → 403。
 */
function handlePanelAction(action: PanelAction): boolean {
  if (action === "show-main") {
    showMainWindow();
    return true;
  }
  return false;
}

/** 面板端点：状态来自 main 的内存缓存，动作只有白名单里的那一个。 */
function panelStateEndpoint(): StaticServerEndpoint {
  return {
    state: () => panelState.snapshot(),
    // 内置浏览器预览里没有面板窗口可关/可切/可缩放：只有 show-main 认。
    action: (panelRequest) => (panelRequest.action === "show-main" ? handlePanelAction("show-main") : false)
  };
}

/**
 * 「作品数据」的 main 侧依赖：量测（复用在开的面板页 / 开隐藏窗口）与按 origin 清空。
 *
 * 量测窗口刻意用与面板窗口同级的配置（sandbox + contextIsolation + 无 preload）：
 * 它跑的是平台自带页面，只需 localStorage / storage.estimate，不需要任何额外能力。
 */
function panelDataDeps(): PanelDataDeps {
  return {
    openWebContents: (appId) => panelWindows?.contentsFor(appId) ?? panelDocks?.contentsFor(appId),
    createMeasureWindow: async (url) => {
      const win = new BrowserWindow({
        show: false,
        width: 480,
        height: 320,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
      });
      try {
        await win.loadURL(url);
      } catch (error) {
        if (!win.isDestroyed()) win.destroy();
        console.warn(`[gallery] 数据量测窗口加载失败：${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }
      return {
        contents: win.webContents,
        close: () => {
          if (!win.isDestroyed()) win.destroy();
        }
      };
    },
    clearOrigin: async (origin, storages) => {
      await session.defaultSession.clearStorageData({ origin, storages: [...storages] as Electron.ClearStorageDataOptions["storages"] });
    }
  };
}

/**
 * 清单里消失的面板作品 → 关掉它的窗口并清掉它的数据。
 *
 * 为什么在这里：`resources` 推送是作品集合变化的**唯一汇聚点**（发布/更新/删除都经过它），
 * 比在删除命令里散落各处可靠（渲染端删除、AI 用 gallery_publish 覆盖、未来的批量清理
 * 都同一条路）。数据属于作品：作品不在了，它的存储桶就该释放（否则用户永远找不到
 * 那个占着空间的 origin）。清理失败只 warn，不影响清单本身。
 */
function ensureWorkspacePins(): WorkspacePinsMap {
  if (!workspacePinsCache) {
    workspacePinsCache = loadWorkspacePins(workspacePinsPathFor(resolveGalleryAgentDir()));
  }
  return workspacePinsCache;
}

function pruneRemovedPanelWorks(previous: ResourceCatalog | undefined, next: ResourceCatalog): void {
  if (!previous) return;
  const alive = new Set(next.gallery.map((app) => app.id));
  for (const app of previous.gallery) {
    if (alive.has(app.id) || app.kind !== "panel") continue;
    panelPushStore.clear(app.id);
    panelWindows?.close(app.id);
    panelDocks?.close(app.id);
    if (workspacePinsCache) {
      const pruned = pruneDeletedAppFromWorkspacePins(workspacePinsCache, app.id);
      if (pruned !== workspacePinsCache) {
        workspacePinsCache = pruned;
        saveWorkspacePins(workspacePinsPathFor(resolveGalleryAgentDir()), pruned);
      }
    }
    void clearPanelData(app.id, panelDataDeps()).then((result) => {
      if (!result.ok) console.warn(`[gallery] 清理已删除作品「${app.title}」的数据失败：${result.message}`);
    });
  }
}

/**
 * 装上面板窗口的跨域放宽（幂等，只在第一个面板窗口创建时装）。
 *
 * 为什么懒装：webRequest 一旦有监听，**每个** http(s) 请求都要等一次回调（一次 IPC
 * 往返）。从不使用面板作品的用户不该替别人付这笔网络成本。装在这里也是安全的——
 * 面板窗口刚建、页面还没开始加载，第一轮请求一定在后面。
 */
function ensurePanelCorsRelaxation(): void {
  if (panelCorsInstalled) return;
  panelCorsInstalled = true;
  installPanelCorsRelaxation({
    isPanelWebContents: (webContentsId) =>
      (panelWindows?.isPanelWebContents(webContentsId) ?? false) || (panelDocks?.isPanelWebContents(webContentsId) ?? false)
  });
}

function preparePanelClosedCleanup(appId: string): (() => void) | undefined {
  panelAiBridge.cancelApp(appId);
  const runner = galleryServices;
  const ticket = runner?.prepareOwnerStop(appId);
  return () => {
    try {
      const stopped = runner?.stopByOwner(appId, ticket) ?? 0;
      if (stopped > 0) console.info(`[gallery] 面板「${appId}」关闭，已停止 ${stopped} 个平台托管的本地服务`);
    } catch (error) {
      console.warn(`[gallery] 面板「${appId}」关闭后的服务收尾失败：${error instanceof Error ? error.message : String(error)}`);
    }
    pushGalleryServices();
  };
}

function ensurePanelDocks(): PanelDockController {
  panelDocks ??= new PanelDockController({
    route: panelProtocolRoute,
    getHostWindow: () => mainWindow,
    openExternal: (url) => {
      void shell.openExternal(url).catch(() => undefined);
    },
    prepareClosed: (appId) => preparePanelClosedCleanup(appId)
  });
  ensurePanelCorsRelaxation();
  return panelDocks;
}

function ensurePanelWindows(): PanelWindowController {
  // 惰性创建：页面与端点都由常驻的协议路由提供，这里只是建/管窗口。
  panelWindows ??= new PanelWindowController({
    route: panelProtocolRoute,
    boundsPath: panelBoundsPathFor(resolveGalleryAgentDir()),
    openExternal: (url) => {
      void shell.openExternal(url).catch(() => undefined);
    },
    prepareClosed: (appId) => {
      panelAiBridge.cancelApp(appId);
      const runner = galleryServices;
      const ticket = runner?.prepareOwnerStop(appId);
      return () => {
        try {
          const stopped = runner?.stopByOwner(appId, ticket) ?? 0;
          if (stopped > 0) console.info(`[gallery] 面板「${appId}」关闭，已停止 ${stopped} 个平台托管的本地服务`);
        } catch (error) {
          console.warn(`[gallery] 面板「${appId}」关闭后的服务收尾失败：${error instanceof Error ? error.message : String(error)}`);
        }
        pushGalleryServices();
      };
    }
  });
  // 面板作品常要直接调外部模型 API（那些服务多半没有 CORS）；放宽只作用于面板窗口。
  ensurePanelCorsRelaxation();
  return panelWindows;
}

/** 同步开机静默启动到托盘（默认 OFF；仅打包版写系统登录项，避免开发态污染注册表）。 */
function applyAutoStartSetting(personal?: DesktopSettings["personal"]): void {
  if (!app.isPackaged) return;
  const enabled = personal?.autoStartHidden === true;
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      args: enabled ? ["--hidden"] : []
    });
  } catch (error) {
    console.warn(`同步开机静默启动失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 刷新托盘悬停文案与动态状态菜单（仅在托盘已创建时生效，不破坏懒创建语义）。 */
function refreshTrayStatus(): void {
  if (!trayController?.isActive()) return;
  const settings = loadSettings();
  const personal = settings.personal;
  const personalEnabled = personal?.enabled === true;
  const botName = personalEnabled ? resolvePersonalDisplayName(settings.agents, personal) : "ChatAnyTime";
  const im = imGatewayStatus();
  const activeChannels = im.channels.filter((ch) => ch.personalRole !== "suspended");
  const connectedCount = activeChannels.filter((ch) => ch.state === "connected").length;
  const errorCount = activeChannels.filter((ch) => ch.state === "error").length;
  const imText = !im.enabled || activeChannels.length === 0
    ? "仅桌面端运行"
    : connectedCount > 0
      ? `Bot 在线（${connectedCount} 通道）`
      : errorCount > 0
        ? "Bot 断线重连中"
        : "Bot 连接中";
  const paused = latestResources?.personalStatus?.paused === true;
  const statusParts = [botName, imText, ...(personalEnabled && paused ? ["后台派发已暂停"] : [])];
  trayController.updateStatus({
    tip: statusParts.join(" · "),
    statusLine: statusParts.join(" · "),
    personalEnabled,
    personalPaused: paused
  });
}

/** 托盘（懒建）：关闭主窗口后回得去的唯一常驻入口，也是真正的退出入口。 */
function ensureTray(): TrayController {
  trayController ??= createTrayController({
    iconPath: appIconPath,
    tip: "ChatAnyTime · 仍在后台运行",
    onOpen: () => showMainWindow(),
    onTogglePause: (paused) => sendToRuntime({ type: "personal.pause", paused }),
    onQuit: () => app.quit()
  });
  trayController.ensure();
  refreshTrayStatus();
  return trayController;
}

/**
 * 首次隐藏到托盘时提示一次。
 *
 * 不提示的代价是真实的：「点 X 之后应用还在跑」在这个版本之前是不成立的行为，
 * 用户会以为关不掉或者已经退了（后者更糟：他会以为会话已经停了）。只报一次
 * ——天天用的人不需要反复被打扰。
 */
function notifyHiddenToTray(): void {
  if (hidToTrayNoticeShown) return;
  hidToTrayNoticeShown = true;
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: "ChatAnyTime 已退到后台",
    body: "正在运行的会话与面板不会中断。点任务栏托盘图标（或面板上的「打开主界面」）回到主界面，托盘右键菜单可以退出。"
  });
  notification.on("click", () => showMainWindow());
  notification.show();
}

/**
 * 托盘建不起来时的告知：窗口保持打开（没有别的入口了）。
 *
 * 场景很罕见（图标取不到）但代价不对称——不提示的话用户会以为点 X 没反应。
 */
function notifyTrayUnavailable(): void {
  if (!Notification.isSupported()) return;
  new Notification({ title: "无法退到后台", body: "托盘图标创建失败，没有可以回来的入口，所以这次关闭会直接退出应用（正在运行的会话会中断）。" }).show();
}
function isTerminalCommand(value: unknown): value is TerminalCommand {
  if (!value || typeof value !== "object") return false;
  const command = value as Record<string, unknown>;
  if (typeof command.terminalId !== "string" || !command.terminalId.trim()) return false;
  switch (command.type) {
    case "create":
      return typeof command.cols === "number" && typeof command.rows === "number" && (command.cwd === undefined || typeof command.cwd === "string") && (command.shell === undefined || typeof command.shell === "string") && (command.initialCommand === undefined || typeof command.initialCommand === "string");
    case "input":
      return typeof command.data === "string";
    case "resize":
      return typeof command.cols === "number" && typeof command.rows === "number";
    case "kill":
      return true;
    default:
      return false;
  }
}

function isSshCommand(value: unknown): value is SshCommand {
  if (!value || typeof value !== "object") return false;
  const command = value as Record<string, unknown>;
  switch (command.type) {
    case "connect":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.hostId === "string" && command.hostId.trim() !== "" && typeof command.cols === "number" && typeof command.rows === "number" && (command.trustFingerprint === undefined || typeof command.trustFingerprint === "boolean") && (command.password === undefined || typeof command.password === "string") && (command.rememberPassword === undefined || typeof command.rememberPassword === "boolean");
    case "input":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.data === "string";
    case "resize":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.cols === "number" && typeof command.rows === "number";
    case "kill":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "";
    case "host.save": {
      const host = command.host;
      if (!host || typeof host !== "object") return false;
      const draft = host as Record<string, unknown>;
      return typeof draft.name === "string" && typeof draft.host === "string" && typeof draft.username === "string" && (draft.port === undefined || typeof draft.port === "number") && (draft.groupId === undefined || typeof draft.groupId === "string") && (command.password === undefined || typeof command.password === "string");
    }
    case "host.delete":
      return typeof command.hostId === "string" && command.hostId.trim() !== "";
    case "host.test":
      return typeof command.hostId === "string" && command.hostId.trim() !== "";
    case "host.reset-fingerprint":
      return typeof command.hostId === "string" && command.hostId.trim() !== "";
    case "group.save": {
      const group = command.group;
      return Boolean(group) && typeof group === "object" && typeof (group as Record<string, unknown>).name === "string" && ((group as Record<string, unknown>).id === undefined || typeof (group as Record<string, unknown>).id === "string");
    }
    case "group.delete":
      return typeof command.groupId === "string" && command.groupId.trim() !== "";
    case "sftp.list":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && (command.path === undefined || typeof command.path === "string");
    case "sftp.upload":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.transferId === "string" && command.transferId.trim() !== "" && typeof command.remoteDir === "string" && Array.isArray(command.localPaths) && command.localPaths.length > 0 && command.localPaths.every((item) => typeof item === "string" && item.trim() !== "");
    case "sftp.download":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.transferId === "string" && command.transferId.trim() !== "" && Array.isArray(command.remotePaths) && command.remotePaths.length > 0 && command.remotePaths.every((item) => typeof item === "string" && item.trim() !== "") && typeof command.workspace === "string" && command.workspace.trim() !== "";
    case "sftp.cancel":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.transferId === "string" && command.transferId.trim() !== "";
    case "sftp.mkdir":
    case "sftp.create-file":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.path === "string" && command.path.trim() !== "";
    case "sftp.rename":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.from === "string" && command.from.trim() !== "" && typeof command.to === "string" && command.to.trim() !== "";
    case "sftp.delete":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && Array.isArray(command.paths) && command.paths.length > 0 && command.paths.every((item) => typeof item === "string" && item.trim() !== "");
    case "sftp.read-text":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== "" && typeof command.path === "string" && command.path.trim() !== "";
    case "sftp.write-text":
      return typeof command.terminalId === "string" && command.terminalId.trim() !== ""
        && typeof command.path === "string" && command.path.trim() !== ""
        && typeof command.content === "string"
        && (command.eol === undefined || command.eol === "lf" || command.eol === "crlf")
        && (command.expectedMtimeMs === undefined || (typeof command.expectedMtimeMs === "number" && Number.isFinite(command.expectedMtimeMs)))
        && (command.expectedSize === undefined || (typeof command.expectedSize === "number" && Number.isFinite(command.expectedSize)))
        && (command.force === undefined || typeof command.force === "boolean");
    // —— 后台排障（triage）：只校验形状，检查项参数与主机身份由主进程进一步把关。 ——
    case "triage.start":
      return Array.isArray(command.hostIds) && command.hostIds.length > 0 && command.hostIds.every((id) => typeof id === "string" && id.trim() !== "")
        && Array.isArray(command.checks) && command.checks.length > 0
        && (command.title === undefined || typeof command.title === "string")
        && (command.sourceBatchId === undefined || typeof command.sourceBatchId === "string");
    case "triage.list":
      return true;
    case "triage.detail":
      return typeof command.batchId === "string" && command.batchId.trim() !== "" && (command.hostId === undefined || typeof command.hostId === "string");
    case "triage.stop":
      return typeof command.batchId === "string" && command.batchId.trim() !== "";
    case "triage.card.get":
      return typeof command.hostId === "string" && command.hostId.trim() !== "";
    case "triage.card.save":
      return typeof command.hostId === "string" && command.hostId.trim() !== ""
        && typeof command.endpoint === "string" && command.endpoint.trim() !== ""
        && typeof command.revision === "number" && Number.isFinite(command.revision)
        && Array.isArray(command.directories) && Array.isArray(command.summaries);
    case "triage.card.adopt":
      return typeof command.hostId === "string" && command.hostId.trim() !== ""
        && typeof command.fromEndpoint === "string" && command.fromEndpoint.trim() !== ""
        && typeof command.accept === "boolean";
    // —— 批量执行（ssh.batch.*）：只校验形状，主机解析/上限/危险命令门禁都在管理器里。 ——
    case "ssh.batch.start":
      return (command.hostIds === undefined || (Array.isArray(command.hostIds) && command.hostIds.every((id) => typeof id === "string")))
        && (command.groupIds === undefined || (Array.isArray(command.groupIds) && command.groupIds.every((id) => typeof id === "string")))
        && typeof command.command === "string"
        && (command.timeoutMs === undefined || typeof command.timeoutMs === "number")
        && (command.concurrency === undefined || typeof command.concurrency === "number")
        && (command.title === undefined || typeof command.title === "string")
        && (command.confirmDangerous === undefined || typeof command.confirmDangerous === "boolean");
    case "ssh.batch.list":
      return true;
    case "ssh.batch.detail":
      return typeof command.batchId === "string" && command.batchId.trim() !== "" && (command.hostId === undefined || typeof command.hostId === "string");
    case "ssh.batch.cancel":
    case "ssh.batch.clear":
      return typeof command.batchId === "string" && command.batchId.trim() !== "";
    case "hosts":
      return true;
    default:
      return false;
  }
}

/**
 * 取（必要时创建）后台服务管理器。
 *
 * 变更通知在这里合并成帧：一个话痨 dev server 的 stdout 一秒钟能来几十块，逐块推
 * 等于每秒几十次结构化克隆。250ms 的尾随合并足够「启动 → 就绪 → 崩溃」的观感，
 * 列表本身很小（日志已截到 4KB/条）。
 */
function ensureGalleryServices(): GalleryServiceRunner {
  galleryServices ??= new GalleryServiceRunner({
    launch: createShellLauncher(),
    killTree: (pid) => killProcessTree(pid),
    onChange: () => {
      if (galleryServicesTimer) return;
      galleryServicesTimer = setTimeout(() => {
        galleryServicesTimer = undefined;
        pushGalleryServices();
      }, 250);
    }
  });
  return galleryServices;
}

function pushGalleryServices(): void {
  const services: GalleryServiceRecord[] = galleryServices?.list() ?? [];
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("runtime:message", { type: "gallery.services", services } satisfies RuntimeMessage);
    }
  } catch {
    // 渲染端正在销毁（退出/重载）：下一次 bootstrap 会把清单再给一次。
  }
}

/**
 * 面板「运行」失败后收掉平台为它起的本地服务（2026-11-16 计划 4.3⑤）。
 *
 * 两个约束：
 * 1. **只认 owner**：`stopByOwner` 只停 `ownerPanelId === 这个作品` 的记录；地址已可达
 *    而平台压根没登记的外部服务（`external`）不在停止链路里——「不得停止外部服务」。
 * 2. **窗口还在就不动它**：reload 因入口校验失败而放弃时，旧页面仍在显示、服务仍有
 *    主人，提前停掉只会让眼前这个页面断数据源。
 */
function releasePanelOwnerServices(appId: string): void {
  if (!appId) return;
  // 窗口还在（reload 因入口校验失败而放弃，旧页面仍在）→ 服务仍有主人，不提前停。
  // 注意这条判据只用于「运行失败」这个同步点，不用于关窗收尾：关窗收尾按代际判断
  //（见 panel-window 的 closed 处理器），所以「关窗时还在启动中的服务」不会被跳过——
  // `stopByOwner` 本身就包含 status=starting 的记录。
  if (panelWindows?.isOpen(appId)) return;
  if (panelDocks?.isOpen(appId)) return;
  const runner = galleryServices;
  if (!runner) return;
  try {
    // 只认 owner：外部已可达、平台压根没登记的服务不在停止链路里。
    const stopped = runner.stopByOwner(appId);
    if (stopped > 0) console.info(`[gallery] 面板「${appId}」没能打开，已停止 ${stopped} 个平台托管的本地服务`);
  } catch (error) {
    console.warn(`[gallery] 面板「${appId}」的本地服务收尾失败：${error instanceof Error ? error.message : String(error)}`);
  }
  // 看板必须跟着刷新，否则用户看到的是「服务还在跑」而进程其实已经收了。
  pushGalleryServices();
}

/** 后台服务入参的归一化：字段全部来自渲染端，坏值一律在这里挡掉（IPC 边界）。 */
function normalizeServiceRequest(input: unknown): GalleryServiceStartRequest | undefined {
  if (!input || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const appId = text(record.appId);
  const title = text(record.title);
  const command = text(record.command);
  const cwd = text(record.cwd);
  if (!appId || !command || !cwd) return undefined;
  const request: GalleryServiceStartRequest = { appId, title: title || "作品服务", command, cwd };
  const appDir = text(record.appDir);
  if (appDir) request.appDir = appDir;
  const url = text(record.url);
  if (url) request.url = url;
  const ownerPanelId = text(record.ownerPanelId);
  if (ownerPanelId) request.ownerPanelId = ownerPanelId;
  return request;
}

function registerIpc(): void {
  ipcMain.handle("desktop:bootstrap", (): DesktopBootstrap => {
    // 渲染端重载（Ctrl+R/崩溃恢复）后 React 状态全丢，但主进程的浏览器标签还活着
    // （hideAllViews 只藏视图不关标签）。带上 id 清单让新渲染端恢复面板标签，否则
    // AI 后续操作走已绑定快速路径不再 reveal，用户就看不到 AI 在操作哪个页面。
    const source = loadSettings();
    const settings: DesktopSettings = settingsForRenderer({ ...source, providers: source.providers.map((provider) => ({ ...provider, keyConfigured: Boolean(credentialsCache[provider.id]) })), jevKeyConfigured: Boolean(credentialsCache[JEV_CREDENTIAL_ID]) });
    // 后台服务在主进程里跑，渲染端重载不打断它们 —— 看板必须靠这一帧恢复，否则
    // 「刷新页面 = 服务从看板上消失，而进程还在」。
    return { platform: process.platform, version: app.getVersion(), securityWarning, settings, runtime: latestSnapshot, catalog: latestCatalog ? { models: latestCatalog.models, providers: latestCatalog.providers } : undefined, resources: latestResources, browserTabs: browserPreviewController?.foregroundTabIds() ?? [], questions: pendingQuestions.list(), permissions: pendingPermissions.list(), imStatus: imGatewayStatus(), remoteStatus: remoteBridgeStatus(), webhookConfig: webhookGatewayConfig(), webhookStatus: webhookGatewayStatus(), galleryServices: galleryServices?.list() ?? [], intranetUpdate: ensureIntranetUpdater().getState(), firstRun: isFreshInstallRun || undefined };
  });
  // 主题导入：对话框与全部文件工作都在主进程（渲染端不再用 webkitdirectory + FileReader
  // 读盘、不再把资产变成 base64 过 IPC）。渲染端只拿 CSS 文本与统计。
  ipcMain.handle("appearance:theme-import", async (_event, kind: unknown): Promise<ThemeImportOutcome> => {
    if (kind !== "dir" && kind !== "css") return { ok: false, message: "不支持的主题导入类型" };
    const options: Electron.OpenDialogOptions = kind === "dir"
      ? { title: "选择主题目录", properties: ["openDirectory"] }
      : { title: "选择主题 CSS", properties: ["openFile"], filters: [{ name: "主题 CSS", extensions: ["css"] }] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const picked = result.filePaths[0];
    if (result.canceled || !picked) return { ok: false, canceled: true };
    const themesDir = themeAssetsDirFor(resolveThemeAgentDir());
    return kind === "dir" ? importThemeDirectory(themesDir, picked) : importThemeCssFile(themesDir, picked);
  });
  // 「保存主题」：草稿槽 current/ → <themeId>/（立刻做，否则这中间主题资产 404）。
  ipcMain.handle("appearance:theme-promote", (_event, themeId: unknown): void => {
    if (typeof themeId !== "string") return;
    promoteThemeScope(themeAssetsDirFor(resolveThemeAgentDir()), themeId);
  });
  // 主题商店上传选择框：选取本地 .cattheme / .zip 包或主题目录。
  ipcMain.handle("appearance:theme-choose-upload", async (_event, kind: unknown): Promise<string | undefined> => {
    if (kind !== "file" && kind !== "dir") return undefined;
    const options: Electron.OpenDialogOptions = kind === "dir"
      ? { title: "选择要发布的主题目录", properties: ["openDirectory"] }
      : { title: "选择要上传的主题包 (.cattheme / .zip)", properties: ["openFile"], filters: [{ name: "主题包", extensions: ["cattheme", "zip"] }] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? undefined : result.filePaths[0];
  });
  // Windows 一体化标题栏：跟随渲染端主题深浅与背景底色实时同步系统控制按钮配色。
  ipcMain.handle("desktop:set-titlebar-overlay", (_event, options: unknown): void => {
    if (process.platform !== "win32" || !mainWindow || mainWindow.isDestroyed()) return;
    if (!options || typeof options !== "object") return;
    const raw = options as Record<string, unknown>;
    const color = typeof raw.color === "string" && raw.color.trim() ? raw.color.trim() : undefined;
    const symbolColor = typeof raw.symbolColor === "string" && raw.symbolColor.trim() ? raw.symbolColor.trim() : undefined;
    const height = typeof raw.height === "number" && Number.isFinite(raw.height)
      ? Math.min(64, Math.max(32, Math.round(raw.height)))
      : undefined;
    if (!color || !symbolColor) return;
    try {
      if (typeof mainWindow.setTitleBarOverlay === "function") {
        mainWindow.setTitleBarOverlay({ color, symbolColor, ...(height !== undefined ? { height } : {}) });
      }
    } catch {
      // Ignore overlay errors on unsupported Windows builds / headless test environments.
    }
  });
  ipcMain.handle("desktop:choose-workspace", async (): Promise<string | undefined> => { const result = mainWindow ? await dialog.showOpenDialog(mainWindow, { title: "选择项目工作区", properties: ["openDirectory", "createDirectory"] }) : await dialog.showOpenDialog({ title: "选择项目工作区", properties: ["openDirectory", "createDirectory"] }); return result.canceled ? undefined : result.filePaths[0]; });
  ipcMain.handle("desktop:choose-preview-file", async (): Promise<WorkspaceFilePreview | undefined> => {
    const workspace = latestSnapshot?.workspace ?? loadSettings().lastWorkspace;
    if (!workspace) throw new Error("请先打开工作区，再选择预览文件");
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, { title: "选择预览文件", defaultPath: workspace, properties: ["openFile"], filters: [{ name: "常见代码、Markdown 和资源", extensions: ["md", "markdown", "mdx", "js", "ts", "tsx", "jsx", "json", "css", "html", "htm", "svg", "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "ico", "*" ] }] })
      : await dialog.showOpenDialog({ title: "选择预览文件", defaultPath: workspace, properties: ["openFile"] });
    if (result.canceled || !result.filePaths[0]) return undefined;
    const rootReal = await realpath(resolve(workspace));
    const candidateReal = await realpath(result.filePaths[0]);
    let relativePath: string;
    try {
      relativePath = workspaceRelativeAttachment(rootReal, candidateReal);
    } catch (error) {
      if (error instanceof Error && error.message === "附件必须位于当前工作区内") throw new Error("预览文件必须位于当前工作区内");
      throw error;
    }
    return readWorkspaceFilePreview(rootReal, relativePath);
  });
  // 附件导入（加号对话框 / 拖拽 / 粘贴 / 文件树「添加到聊天」同一条管线）：
  // 附件不挑来源——别的目录、别的工作区的文件都能带进来。工作区外文件会被复制进
  // 目标工作区的 `.pidesktop/attachments/`（哈希命名，重复导入幂等），所以不放开
  // 「AI 可读工作区外文件」那道门。逐条失败不拖垮整批：成功项照常返回，失败原因聚合。
  ipcMain.handle("desktop:choose-attachments", async (_event, workspace?: string): Promise<AttachmentImportOutcome> => {
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, { title: "添加附件", properties: ["openFile", "multiSelections"], filters: [{ name: "图片和项目文件", extensions: ["png", "jpg", "jpeg", "webp", "gif", "*"] }] }) : await dialog.showOpenDialog({ properties: ["openFile", "multiSelections"] });
    if (result.canceled || result.filePaths.length === 0) return { attachments: [], errors: [] };
    return collectPromptAttachments({ paths: result.filePaths, ...(typeof workspace === "string" && workspace.trim() ? { workspace } : {}) });
  });
  ipcMain.handle("desktop:import-attachments", async (_event, request: AttachmentImportRequest | undefined): Promise<AttachmentImportOutcome> => {
    if (!request || typeof request !== "object") return { attachments: [], errors: ["附件导入参数无效"] };
    const paths = Array.isArray(request.paths) ? request.paths.filter((item): item is string => typeof item === "string") : [];
    const workspaceFiles = Array.isArray(request.workspaceFiles)
      ? request.workspaceFiles.filter((item): item is { workspace: string; relativePath: string } => Boolean(item) && typeof item.workspace === "string" && typeof item.relativePath === "string")
      : [];
    return collectPromptAttachments({ paths, workspaceFiles, ...(typeof request.workspace === "string" && request.workspace.trim() ? { workspace: request.workspace } : {}) });
  });
  // 人工 SFTP 上传：**不限制在工作区内**——用户上传的文件通常来自桌面/下载目录，
  // 卡在工作区里没法用（与 AI 侧必须锁工作区的不对称是有意的：AI 是不可信调用方）。
  // 只回路径不读内容，读取交给主进程的传输服务流式处理。
  ipcMain.handle("desktop:choose-ssh-upload-files", async (_event, workspace?: string): Promise<string[]> => {
    const defaultPath = typeof workspace === "string" && workspace.trim() ? workspace : undefined;
    const options: Electron.OpenDialogOptions = { title: "选择要上传到远程主机的文件", properties: ["openFile", "multiSelections"], ...(defaultPath ? { defaultPath } : {}) };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  });
  // 部分剪贴板来源（微信/QQ 截图、浏览器“复制图片”）只写位图格式，渲染进程的
  // paste 事件里拿不到文件；由主进程读系统剪贴板兜底，PNG base64 返回。
  ipcMain.handle("desktop:read-clipboard-image", (): { data: string } | undefined => {
    const image = clipboard.readImage();
    if (image.isEmpty()) return undefined;
    const png = image.toPNG();
    return png.length > 0 ? { data: png.toString("base64") } : undefined;
  });
  ipcMain.handle("desktop:read-workspace-file", async (_event, relativePath: string, workspace?: string): Promise<WorkspaceFilePreview> => {
    const resolvedWorkspace = workspace ?? latestSnapshot?.workspace ?? loadSettings().lastWorkspace;
    if (!resolvedWorkspace) throw new Error("请先打开工作区，再预览文件");
    if (typeof relativePath !== "string") throw new Error("预览文件路径无效");
    return readWorkspaceFilePreview(resolvedWorkspace, relativePath);
  });
  ipcMain.handle("desktop:write-workspace-file", async (_event, relativePath: string, content: string, workspace?: string): Promise<WorkspaceFileWriteResult> => {
    const resolvedWorkspace = workspace ?? latestSnapshot?.workspace ?? loadSettings().lastWorkspace;
    if (!resolvedWorkspace) throw new Error("请先打开工作区，再保存文件");
    if (typeof relativePath !== "string") throw new Error("保存文件路径无效");
    if (typeof content !== "string") throw new Error("文件内容无效");
    const result = await writeWorkspaceFile(resolvedWorkspace, relativePath, content);
    if (runtimeProcess) {
      try {
        sendToRuntime({ type: "workspace.fileEdited", workspace: resolvedWorkspace, relativePath: result.relativePath });
      } catch {
        // 通知运行时是 best-effort：保存本身已落盘成功，绝不因运行时未就绪让保存报错。
      }
    }
    return result;
  });
  ipcMain.handle("desktop:list-workspace-directory", async (_event, workspace: string, relativePath?: string): Promise<WorkspaceDirectoryListing> => {
    if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要浏览的工作区");
    return listWorkspaceDirectory(workspace, relativePath);
  });
  ipcMain.handle("desktop:search-workspace-files", async (_event, workspace: string, query: string): Promise<WorkspaceFileSearchResult> => {
    if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要搜索的工作区");
    if (typeof query !== "string") throw new Error("搜索词无效");
    return searchWorkspaceFiles(workspace, query);
  });
  ipcMain.handle("desktop:create-workspace-file", async (_event, workspace: string, relativePath: string): Promise<WorkspaceEntryResult> => {
    if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要操作的工作区");
    if (typeof relativePath !== "string" || !relativePath.trim()) throw new Error("文件路径无效");
    return createWorkspaceFile(workspace, relativePath);
  });
  ipcMain.handle("desktop:create-workspace-directory", async (_event, workspace: string, relativePath: string): Promise<WorkspaceEntryResult> => {
    if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要操作的工作区");
    if (typeof relativePath !== "string" || !relativePath.trim()) throw new Error("文件夹路径无效");
    return createWorkspaceDirectory(workspace, relativePath);
  });
  ipcMain.handle("desktop:delete-workspace-entry", async (_event, workspace: string, relativePath: string): Promise<WorkspaceEntryResult> => {
    if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要操作的工作区");
    if (typeof relativePath !== "string" || !relativePath.trim()) throw new Error("删除路径无效");
    return deleteWorkspaceEntry(workspace, relativePath);
  });
  ipcMain.handle("desktop:rename-workspace-entry", async (_event, workspace: string, relativePath: string, newName: string): Promise<WorkspaceEntryResult> => {
    if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要操作的工作区");
    if (typeof relativePath !== "string" || !relativePath.trim()) throw new Error("重命名路径无效");
    if (typeof newName !== "string") throw new Error("新名称无效");
    return renameWorkspaceEntry(workspace, relativePath, newName);
  });
  ipcMain.handle("desktop:reveal-in-explorer", async (_event, workspace: string, relativePath?: string): Promise<void> => {
    // 文件选中（showItemInFolder）、目录进入（openPath）——与资源管理器「打开」语义一致。
    const location = await resolveWorkspaceEntry(workspace, relativePath);
    if (location.kind === "file") shell.showItemInFolder(location.absolutePath);
    else await shell.openPath(location.absolutePath);
  });
  ipcMain.handle("desktop:read-workspace-file-bytes", async (_event, workspace: string, relativePath: string): Promise<Uint8Array> => {
    return readWorkspaceFileBytes(workspace, relativePath);
  });
  ipcMain.handle("desktop:read-workspace-file-diff", async (_event, workspace: string, relativePath: string): Promise<{ patch: string } | undefined> => {
    if (typeof workspace !== "string" || !workspace.trim()) return undefined;
    if (typeof relativePath !== "string" || !relativePath.trim()) return undefined;
    const patch = await readWorkspaceFileGitDiff(workspace, relativePath);
    return patch ? { patch } : undefined;
  });
  ipcMain.handle("desktop:open-workspace-file-default", async (_event, workspace: string, relativePath: string): Promise<void> => {
    const location = await resolveWorkspaceEntry(workspace, relativePath);
    if (location.kind !== "file") throw new Error("只能使用外部应用打开普通文件");
    const err = await shell.openPath(location.absolutePath);
    if (err) throw new Error(err);
  });
  ipcMain.handle("desktop:list-file-applications", async (_event, workspace: string, relativePath: string): Promise<FileApplicationInfo[]> => {
    const location = await resolveWorkspaceEntry(workspace, relativePath);
    if (location.kind !== "file") return [];
    return fileApplicationsService.listApplications(location.absolutePath);
  });
  ipcMain.handle("desktop:open-workspace-file-with-app", async (_event, workspace: string, relativePath: string, appId: string): Promise<void> => {
    if (typeof appId !== "string" || !appId.trim()) throw new Error("请指定要使用的应用");
    const location = await resolveWorkspaceEntry(workspace, relativePath);
    if (location.kind !== "file") throw new Error("只能使用外部应用打开普通文件");
    await fileApplicationsService.openWithApplication(location.absolutePath, appId);
  });
  ipcMain.handle("desktop:convert-office-to-pdf", async (_event, workspace: string, relativePath: string): Promise<OfficePdfConvertResult> => {
    const location = await resolveWorkspaceEntry(workspace, relativePath);
    if (location.kind !== "file") {
      return { ok: false, reason: "unsupported", message: "只能转换普通文件" };
    }
    return getOfficePdfConverter().convertToPdf(location.absolutePath);
  });
  // 工作区存在性预检：作品清单跨工作区，工作区被删/改名后「继续开发」必须能
  // 准确报出「已失效」并带上完整路径（而不是笼统的「新建话题失败」）。
  ipcMain.handle("desktop:workspace-directory-exists", async (_event, path: unknown): Promise<boolean> => {
    if (typeof path !== "string") return false;
    return workspaceDirectoryExists(path);
  });
  ipcMain.handle("desktop:stat-workspace-file", async (_event, workspace: string, relativePath: string): Promise<WorkspaceFileStat> => {
    if (typeof workspace !== "string" || !workspace.trim()) throw new Error("请指定要操作的工作区");
    if (typeof relativePath !== "string" || !relativePath.trim()) throw new Error("文件路径无效");
    return statWorkspaceFile(workspace, relativePath);
  });
  ipcMain.handle("browser-preview:command", async (_event, command: BrowserPreviewCommand): Promise<BrowserPreviewState> => {
    if (!browserPreviewController) throw new Error("浏览器预览当前不可用");
    return browserPreviewController.handle(command);
  });
  ipcMain.handle("browser-automation:cancel", (_event, tabId: string): void => {
    if (!browserAutomationController) throw new Error("浏览器自动化当前不可用");
    if (typeof tabId !== "string" || !tabId.trim()) throw new Error("标签页 id 无效");
    browserAutomationController.cancelTab(tabId);
  });
  ipcMain.handle("browser-automation:control", (_event, tabId: string, action: "takeover" | "resume"): void => {
    if (!browserAutomationController) throw new Error("浏览器自动化当前不可用");
    if (typeof tabId !== "string" || !tabId.trim()) throw new Error("标签页 id 无效");
    if (action === "takeover") browserAutomationController.takeOverTab(tabId);
    else if (action === "resume") browserAutomationController.resumeTab(tabId);
    else throw new Error("无效的浏览器控制动作");
  });
  // —— 作品（Gallery）：主进程侧的两个能力 ——
  // ① 运行：把作品入口（本地文件/目录首页）映射成 loopback 静态服务的 http 地址。
  //    为什么绕主进程：BrowserStaticServer 的实例归 BrowserAutomationController，
  //    只有主进程持有它（页面因此拿到真实 http origin，而非 file://）。
  ipcMain.handle("gallery:file-url", async (_event, filePath: string, workspace?: string): Promise<string> => {
    if (!browserAutomationController) throw new Error("本地预览服务当前不可用");
    if (typeof filePath !== "string" || !filePath.trim()) throw new Error("作品入口路径无效");
    return browserAutomationController.fileUrl(filePath, workspace);
  });
  // 内联沙箱微件（Generative UI）离线 Tailwind 运行时：经同一 loopback 静态服务
  // 以 immutable 强缓存暴露，沙箱 iframe 共享浏览器字节码缓存、不内联拷贝进 srcDoc。
  ipcMain.handle("widget:runtime-url", async (): Promise<string | undefined> => {
    if (!browserAutomationController) return undefined;
    const bundled = resolveBundledSkillsDir(app.getAppPath(), app.isPackaged);
    if (!bundled) return undefined;
    const assetPath = join(bundled, "generative-ui", "assets", "tailwindcss-browser.js");
    if (!existsSync(assetPath)) return undefined;
    return browserAutomationController.immutableAssetUrl("tailwind.js", assetPath);
  });
  // ② 缩略图：作品清单全局跨工作区，缩略图存全局 agentDir（在工作区外），
  //    而 pidesktop-file:// 只服务工作区内文件，所以走这条专用只读通道。
  //    直接回 data URL（已缩到 1024 宽，单张 100–300 KB）。
  ipcMain.handle("gallery:thumb", async (_event, fileName: string): Promise<string | undefined> => {
    if (typeof fileName !== "string" || !fileName.trim()) return undefined;
    if (fileName.startsWith(BUNDLED_GALLERY_THUMB_PREFIX)) {
      const bundled = readBundledGalleryThumb(resolveBundledGalleryDir(app.getAppPath(), app.isPackaged), fileName);
      return bundled ? `data:${bundled.mime};base64,${bundled.data.toString("base64")}` : undefined;
    }
    const data = readGalleryThumb(galleryThumbsDirFor(resolveGalleryAgentDir()), fileName);
    if (!data) return undefined;
    const mime = GALLERY_COVER_MIME[extname(fileName).toLowerCase()] ?? "image/png";
    return `data:${mime};base64,${data.toString("base64")}`;
  });
  ipcMain.handle("gallery:open-panel", async (_event, input: { id?: unknown; title?: unknown; workspace?: unknown; filePath?: unknown; panel?: unknown; reload?: unknown; runToken?: unknown } | undefined): Promise<{ ok: boolean; message?: string; stale?: boolean }> => {
    const id = typeof input?.id === "string" ? input.id.trim() : "";
    const workspace = typeof input?.workspace === "string" ? input.workspace.trim() : "";
    const filePath = typeof input?.filePath === "string" ? input.filePath.trim() : "";
    if (!id || !workspace || !filePath) return { ok: false, message: "面板作品信息不完整（缺少 id / 工作区 / 入口）" };
    const controller = ensurePanelWindows();
    // 作品墙的「运行」带 reload：已有窗口也要加载当前入口（继续开发后必须看到最新代码）。
    // 非 true 一律当 false（fail-closed：内部调用/旧客户端沿用「只前置」的语义）。
    const reload = input?.reload === true;
    try {
      const result = await controller.open({
        id,
        title: typeof input?.title === "string" && input.title.trim() ? input.title.trim() : "面板",
        workspace,
        filePath,
        panel: normalizeGalleryPanelOptions(input?.panel),
        reload,
        ...(typeof input?.runToken === "number" ? { runToken: input.runToken } : {})
      });
      // 开不出来（入口不在工作区/不是网页/页面加载失败）时，平台为这个面板起的本地
      // 服务就没有主人了：立刻收掉，不留无人使用的后台进程。
      // 例外：窗口是在加载期间被用户关掉的（closedDuringOpen）——那条路径已经走完关窗
      // 收尾（prepareClosed 的快照会停掉服务），这里再收一遍就是双杀。
      if (!result.ok && !result.closedDuringOpen && !result.stale) releasePanelOwnerServices(id);
      return result;
    } catch (error) {
      // IPC 抛异常过去是「渲染端连原因都拿不到，刚起的服务也没人收」：这里兜住，
      // 回一句可读的原因，并同样把 owner 服务收掉。
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[gallery] 打开面板「${id}」失败：${reason}`);
      releasePanelOwnerServices(id);
      return { ok: false, message: `打开面板窗口失败：${reason}` };
    }
  });
  ipcMain.handle("gallery:dock-panel", async (_event, input: { id?: unknown; title?: unknown; workspace?: unknown; filePath?: unknown; reload?: unknown; runToken?: unknown } | undefined): Promise<{ ok: boolean; message?: string; stale?: boolean }> => {
    const id = typeof input?.id === "string" ? input.id.trim() : "";
    const workspace = typeof input?.workspace === "string" ? input.workspace.trim() : "";
    const filePath = typeof input?.filePath === "string" ? input.filePath.trim() : "";
    if (!id || !workspace || !filePath) return { ok: false, message: "面板作品信息不完整（缺少 id / 工作区 / 入口）" };
    if (typeof input?.runToken === "number" && panelWindows && input.runToken !== panelWindows.runGeneration(id)) {
      return { ok: false, stale: true, message: "面板已经关闭，这次运行不再继续" };
    }
    panelWindows?.noteRunStarted(id);
    // 若该作品正以独立浮窗打开，先无损拆窗（保留挂载与后台服务）再停靠右侧栏。
    panelWindows?.detachForDock(id);
    const controller = ensurePanelDocks();
    try {
      const result = await controller.open({
        id,
        title: typeof input?.title === "string" && input.title.trim() ? input.title.trim() : "面板",
        workspace,
        filePath,
        reload: input?.reload === true
      });
      if (!result.ok) releasePanelOwnerServices(id);
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[gallery] 停靠面板「${id}」失败：${reason}`);
      releasePanelOwnerServices(id);
      return { ok: false, message: `停靠面板失败：${reason}` };
    }
  });
  ipcMain.handle("gallery:dock-layout", (_event, input: { id?: unknown; visible?: unknown; bounds?: unknown } | undefined): void => {
    const id = typeof input?.id === "string" ? input.id.trim() : "";
    if (!id) return;
    const raw = input?.bounds as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | undefined;
    const bounds = raw && typeof raw.x === "number" && typeof raw.y === "number" && typeof raw.width === "number" && typeof raw.height === "number"
      ? { x: raw.x, y: raw.y, width: raw.width, height: raw.height }
      : undefined;
    panelDocks?.setLayout(id, { visible: input?.visible === true, ...(bounds ? { bounds } : {}) });
  });
  ipcMain.handle("gallery:dock-reload", (_event, id: unknown): void => {
    const appId = typeof id === "string" ? id.trim() : "";
    if (!appId) return;
    panelDocks?.reload(appId);
  });
  ipcMain.handle("gallery:dock-close", (_event, id: unknown): boolean => {
    const appId = typeof id === "string" ? id.trim() : "";
    if (!appId) return false;
    return panelDocks?.close(appId) ?? false;
  });
  ipcMain.handle("gallery:undock-panel", async (_event, input: { id?: unknown; title?: unknown; workspace?: unknown; filePath?: unknown; panel?: unknown } | undefined): Promise<{ ok: boolean; message?: string; stale?: boolean }> => {
    const id = typeof input?.id === "string" ? input.id.trim() : "";
    const workspace = typeof input?.workspace === "string" ? input.workspace.trim() : "";
    const filePath = typeof input?.filePath === "string" ? input.filePath.trim() : "";
    if (!id || !workspace || !filePath) return { ok: false, message: "面板作品信息不完整（缺少 id / 工作区 / 入口）" };
    panelDocks?.close(id, { keepMountAndService: true });
    const controller = ensurePanelWindows();
    try {
      const result = await controller.open({
        id,
        title: typeof input?.title === "string" && input.title.trim() ? input.title.trim() : "面板",
        workspace,
        filePath,
        panel: normalizeGalleryPanelOptions(input?.panel),
        reload: false
      });
      if (!result.ok && !result.closedDuringOpen && !result.stale) releasePanelOwnerServices(id);
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      releasePanelOwnerServices(id);
      return { ok: false, message: `弹出独立面板失败：${reason}` };
    }
  });
  ipcMain.handle("gallery:workspace-pins-get", (): WorkspacePinsMap => {
    return { ...ensureWorkspacePins() };
  });
  ipcMain.handle("gallery:workspace-pins-set", (_event, input: { workspace?: unknown; appId?: unknown; pinned?: unknown } | undefined): WorkspacePinsMap => {
    const workspace = typeof input?.workspace === "string" ? input.workspace.trim() : "";
    const appId = typeof input?.appId === "string" ? input.appId.trim() : "";
    if (!workspace || !appId) return { ...ensureWorkspacePins() };
    const next = setWorkspaceAppPinned(ensureWorkspacePins(), workspace, appId, input?.pinned === true);
    workspacePinsCache = next;
    saveWorkspacePins(workspacePinsPathFor(resolveGalleryAgentDir()), next);
    return { ...next };
  });
  // —— 作品数据（面板专属）：用量量测与清空 ——
  // 面板数据落在固定 origin `pidesktop-file://w-<作品>`（Chromium profile 里），
  // 用户看不见也摸不到，所以平台必须给出「看用量」与「清掉」两个入口。
  ipcMain.handle("gallery:data-measure", async (_event, id: unknown): Promise<GalleryDataResult> => {
    const appId = typeof id === "string" ? id.trim() : "";
    if (!appId) return { ok: false, message: "作品 id 无效" };
    return measurePanelData(appId, panelDataDeps());
  });
  ipcMain.handle("gallery:data-clear", async (_event, id: unknown): Promise<GalleryDataClearResult> => {
    const appId = typeof id === "string" ? id.trim() : "";
    if (!appId) return { ok: false, message: "作品 id 无效" };
    const result = await clearPanelData(appId, panelDataDeps());
    // 面板页可能正开着并持有内存里的旧数据：清完必须重载，否则用户看到的是「没清掉」。
    if (result.ok) {
      panelWindows?.reload(appId);
      panelDocks?.reload(appId);
    }
    return result;
  });
  ipcMain.handle("gallery:pick-path", async (_event, input: { workspace?: unknown; mode?: unknown } | undefined): Promise<{ ok: true; relativePath?: string; canceled?: boolean } | { ok: false; message: string }> => {
    const root = typeof input?.workspace === "string" ? input.workspace.trim() : "";
    const mode = input?.mode === "directory" || input?.mode === "image" ? input.mode : "file";
    if (!root) return { ok: false, message: "请先打开工作区" };
    const options: Electron.OpenDialogOptions = mode === "directory"
      ? { title: "选择作品项目目录", defaultPath: root, properties: ["openDirectory"] }
      : mode === "image"
        ? { title: "选择作品封面图片", defaultPath: root, properties: ["openFile"], filters: [{ name: "封面图片", extensions: ["png", "jpg", "jpeg", "webp", "gif", "svg"] }] }
        : { title: "选择作品入口文件", defaultPath: root, properties: ["openFile"], filters: [{ name: "网页与常见资源", extensions: ["html", "htm", "svg", "png", "jpg", "jpeg", "webp", "gif", "*"] }] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const picked = result.filePaths[0];
    if (result.canceled || !picked) return { ok: true, canceled: true };
    const relative = galleryEntryFromAbsolute(root, picked);
    if (relative === undefined) return { ok: false, message: "请选择当前工作区内的路径" };
    const real = await realPathInsideWorkspace(root, picked);
    if (real !== true) return { ok: false, message: "所选路径通过链接指向工作区外，无法使用" };
    return { ok: true, relativePath: relative };
  });
  ipcMain.handle("gallery:choose-export-path", async (_event, suggestedFileName: unknown): Promise<{ ok: true; filePath?: string; canceled?: boolean }> => {
    const rawName = typeof suggestedFileName === "string" && suggestedFileName.trim() ? suggestedFileName.trim() : "work.catapp";
    const fileName = rawName.toLowerCase().endsWith(".catapp") ? rawName : `${rawName}.catapp`;
    const options: Electron.SaveDialogOptions = {
      title: "导出 ChatAnyTime 作品包（.catapp）",
      defaultPath: fileName,
      filters: [{ name: "ChatAnyTime 作品包", extensions: ["catapp"] }]
    };
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { ok: true, canceled: true };
    const finalPath = result.filePath.toLowerCase().endsWith(".catapp") ? result.filePath : `${result.filePath}.catapp`;
    return { ok: true, filePath: finalPath };
  });
  ipcMain.handle("gallery:choose-import-package", async (): Promise<{ ok: true; filePath?: string; canceled?: boolean }> => {
    const options: Electron.OpenDialogOptions = {
      title: "选择要导入的作品包（.catapp）",
      properties: ["openFile"],
      filters: [{ name: "ChatAnyTime 作品包", extensions: ["catapp", "zip"] }]
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const picked = result.filePaths[0];
    if (result.canceled || !picked) return { ok: true, canceled: true };
    return { ok: true, filePath: picked };
  });
  ipcMain.handle("gallery:choose-fork-directory", async (): Promise<{ ok: true; dirPath?: string; canceled?: boolean }> => {
    const options: Electron.OpenDialogOptions = {
      title: "选择派生作品的目标文件夹",
      properties: ["openDirectory", "createDirectory"]
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const picked = result.filePaths[0];
    if (result.canceled || !picked) return { ok: true, canceled: true };
    return { ok: true, dirPath: picked };
  });
  ipcMain.handle("terminal:command", (_event, command: TerminalCommand): void => {
    if (!isTerminalCommand(command)) throw new Error("终端命令无效");
    terminalManager.handle(command);
  });
  // —— 服务型作品的后台进程（2026-11-12）——
  // 「运行」不再开终端标签，而是让主进程把启动命令 spawn 成后台进程；就绪判定在这里
  // 一次性等完（不等渲染端轮询），状态与日志尾部推向作品墙的「运行中的服务」看板。
  ipcMain.handle("gallery:service-start", async (_event, input: unknown): Promise<GalleryServiceStartResult> => {
    const request = normalizeServiceRequest(input);
    if (!request) return { ok: false, message: "后台服务信息不完整（缺少作品 id / 启动命令 / 目录）" };
    // 为某个面板起 owner 服务 = 这个作品又开了一轮运行（「先起服务再开窗」的第一步，
    // 比 open-panel 先到）。必须在这里就推进面板代际：否则上一次关窗那一拍的延迟收尾
    // 会把刚起（或刚被复用接手）的服务当成孤儿收掉——面板打开了，数据源却已经停了。
    const generation = request.ownerPanelId ? panelWindows?.noteRunStarted(request.ownerPanelId) : undefined;
    const result = await ensureGalleryServices().start(request);
    // 等就绪期间用户关掉了面板（关闭也推进代际）：这一轮已经作废，不能再把用户刚关掉的
    // 窗口重新打开——回一个可读的取消，渲染端就不会继续走开窗那一步。平台为这一轮起的
    // 托管记录交给关窗收尾（或下一轮运行）处理，这里不去动，免得误杀新一轮的服务。
    if (generation !== undefined && request.ownerPanelId && panelWindows && !panelWindows.isRunCurrent(request.ownerPanelId, generation)) {
      return { ok: false, message: "面板已经关闭，这次运行不再继续" };
    }
    return result.ok && generation !== undefined ? { ...result, panelRunToken: generation } : result;
  });
  ipcMain.handle("gallery:service-stop", (_event, id: unknown): boolean => {
    const serviceId = typeof id === "string" ? id.trim() : "";
    if (!serviceId) return false;
    return ensureGalleryServices().stop(serviceId);
  });
  ipcMain.handle("gallery:service-restart", async (_event, id: unknown): Promise<GalleryServiceStartResult> => {
    const serviceId = typeof id === "string" ? id.trim() : "";
    if (!serviceId) return { ok: false, message: "服务 id 无效" };
    return ensureGalleryServices().restart(serviceId);
  });
  // 探活：现在只剩「此刻可达吗」（服务型作品运行前的一次探测；面板开窗前的判断）。
  // 等就绪由 gallery:service-start 内部完成——它同时盯着进程退出，无需渲染端轮询。
  ipcMain.handle("gallery:await-service", async (_event, input: { url?: unknown; timeoutMs?: unknown } | undefined): Promise<GalleryServiceProbe> => {
    const url = typeof input?.url === "string" ? input.url : "";
    if (!url.trim()) return { ok: false, reason: "invalid-url" };
    return waitForService({ url, timeoutMs: clampServiceWait(input?.timeoutMs) });
  });
  ipcMain.handle("ssh:command", (_event, command: SshCommand): SshCommandResult | Promise<SshCommandResult> => {
    if (!isSshCommand(command)) throw new Error("SSH 命令无效");
    // 后台排查（triage.*）走独立管理器：它不碰交互终端的连接、标签与流，
    // 因此必须先于 ensureSshManager() 分派（否则会被当成不支持的同步命令）。
    if (command.type.startsWith("triage.")) {
      return ensureSshTriage().handle(command as SshTriageCommand);
    }
    // 批量执行（ssh.batch.*）同样走独立管理器：它只开临时短连接，不碰交互终端的
    // 连接/标签/流，但**会推进度事件**（ssh:batch-progress）。
    if (command.type.startsWith("ssh.batch.")) {
      return ensureSshBatch().handle(command as SshBatchCommand);
    }
    // SFTP 是流式异步操作（上传/下载要跨秒到分钟），走独立异步入口；
    // 其余命令保持原有的同步语义（终端输入/连接等必须即时返回）。
    const manager = ensureSshManager();
    return manager.handleAsync(command) ?? manager.handle(command);
  });
  ipcMain.handle("runtime:send", (_event, command: RuntimeCommand): void => {
    // IM 通道设置（含 App Secret）只由主进程落盘/回推，不进流程队列，也不转发 utility。
    if (handleImCommand(command)) return;
    // 入站 Webhook 网关设置（含规则密钥）只由主进程落盘/回推，不转发 utility。
    if (handleWebhookCommand(command)) return;
    // 移动端远程桥接设置只由主进程落盘/回推，不转发 utility。
    if (handleRemoteCommand(command)) return;
    // 内网商店地址配置只由主进程落盘/回推，不进流程队列，也不转发 utility。
    if (handleIntranetStoreCommand(command)) return;
    // 作品市场地址配置只由主进程落盘/回推，不转发 utility。
    if (handleGalleryMarketCommand(command)) return;
    // 主题商店命令由主进程统一处理（配置、浏览、详情、安装与本地主题发布）。
    if (handleThemeMarketCommand(command)) return;
    // 内网自动更新（PkgStore）与独立运行时扩展包命令只由主进程消费。
    if (ensureIntranetUpdater().handleCommand(command)) return;
    // 删除作品前先关闭其活跃面板窗口并停掉关联后台服务（按 appId 覆盖非面板后台服务），避免 Windows 删除托管目录时遇到文件句柄占用。
    if (command.type === "gallery.remove") {
      panelWindows?.close(command.id);
      panelDocks?.close(command.id);
      releasePanelOwnerServices(command.id);
      if (galleryServices) galleryServices.stopByAppId(command.id);
    }
    // 分屏 watch 订阅由协调器统一计数，避免桌面最大化或切格时把手机观察掐断。
    if (command.type === "session.watch") {
      for (const emitted of remoteWatchCoordinator.setDesktopWatch(command.sessionId, command.watch, command.hidden)) {
        sendToRuntime(emitted);
      }
      return;
    }
    updateSettings(command);
    command = enrichGalleryMarketCommand(command);
    sendToRuntime(enrichSkillStoreCommand(command));
  });
}
app.whenReady().then(() => {
  // 次实例（已有实例持锁）：守卫已经 `app.exit(0)` 终止了进程，这一行是纵深防御——
  // 任何平台上都不允许第二个 runtime / 窗口 / 托盘被建起来（实测 app.quit() 之后
  // whenReady 仍会 resolve，见 single-instance.ts）。
  if (!singleInstance.primary) return;
  // 主进程网络请求同样接入 Chromium 网络栈以跟随系统代理（net.fetch 必须在 app.whenReady 后启用）。
  installSystemProxyFetch();
  Menu.setApplicationMenu(null);
  registerPreviewFileProtocol();
  registerIpc();
  // 在 fork utility 之前先挂载本地已安装的运行时扩展包（PATH 尾部追加），确保整条子进程链路自动继承。
  ensureIntranetUpdater().activateOnStartup();
  const startHidden = process.argv.includes("--hidden");
  startRuntime();
  createWindow({ show: !startHidden });
  if (startHidden) {
    const tray = ensureTray();
    // 托盘创建失败时必须显示窗口，绝不把用户锁在外面。
    if (!tray.isActive()) showMainWindow();
  }
  ensureIntranetUpdater().scheduleBackgroundTasks();
  // 通道在窗口建好之后再起：连接状态推送要有渲染端可收（bootstrap 也有同一份快照兜底）。
  startImGateway();
  startWebhookGateway();
  startRemoteBridge();
  applyPaletteHotkey();
  applyAutoStartSetting(loadSettings().personal);
  // 休眠与唤醒电源状态机：休眠优雅断连、唤醒重置退避立即自愈（斩杀僵尸半开 TCP 连接）。
  powerMonitor.on("suspend", () => {
    imGateway?.onPowerSuspend();
    refreshTrayStatus();
  });
  powerMonitor.on("resume", () => {
    imGateway?.onPowerResume();
    refreshTrayStatus();
  });
  // P3.3 锁屏/解锁信号：通知运行时挂起锁屏期间的桌面 GUI 调用，并在解锁后唤醒待解锁队列。
  powerMonitor.on("lock-screen", () => {
    if (runtimeProcess) sendToRuntime({ type: "system.screenLock", locked: true });
  });
  powerMonitor.on("unlock-screen", () => {
    if (runtimeProcess) sendToRuntime({ type: "system.screenLock", locked: false });
  });
  // 启动期间（ready 之前）到达的「又点了一次图标」：窗口现在已经建好，补一次前置。
  singleInstance.flushPendingActivation();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); else showMainWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("before-quit", (event) => {
  quitting = true;
  if (quitCleanupDone) return;
  if (quitCleanupInProgress) {
    event.preventDefault();
    return;
  }
  settingsPersistence?.flush();
  imGateway?.dispose();
  void webhookGateway?.dispose();
  remoteBridge?.dispose();
  browserAutomationController?.dispose();
  computerOverlayController?.dispose();
  panelAiBridge.dispose();
  panelPushStore.dispose();
  panelProtocolRoute.dispose();
  browserPreviewController?.dispose();
  panelDocks?.dispose();
  panelWindows?.dispose();
  officePdfConverterInstance?.dispose();
  // 后台服务随应用退出全部停掉（用户 2026-11-12 选定：不留孤儿进程；下次启动是干净状态）。
  if (galleryServicesTimer) {
    clearTimeout(galleryServicesTimer);
    galleryServicesTimer = undefined;
  }
  galleryServices?.disposeAll();
  codexSupervisor?.shutdown();
  codexSupervisor = undefined;
  antigravitySupervisor?.shutdown();
  antigravitySupervisor = undefined;
  trayController?.dispose();
  intranetUpdater?.dispose();
  terminalManager.disposeAll();
  sshConnectionManager?.disposeAll();
  // 排查记录先收尾：停掉在途采集并 flush 日志（遗留的 running 状态由下次启动归档为中断）。
  sshTriageManager?.dispose();
  if (sshTriageNotifyTimer) {
    clearTimeout(sshTriageNotifyTimer);
    sshTriageNotifyTimer = undefined;
  }
  // 批量执行：停掉在途命令（批次不落盘，随进程消失）。
  sshBatchManager?.dispose();
  for (const timer of sshBatchProgressTimers.values()) clearTimeout(timer);
  sshBatchProgressTimers.clear();
  if (!runtimeProcess) {
    quitCleanupDone = true;
    return;
  }
  // 给 utility 短窗口完成优雅收尾（卸载 MCP stdio 子进程、关 SQLite WAL、停 Python Worker、落盘索引），
  // 超时后强杀兜底，绝不拖住退出。
  quitCleanupInProgress = true;
  event.preventDefault();
  let settled = false;
  const finishQuit = (): void => {
    if (settled) return;
    settled = true;
    clearTimeout(graceTimer);
    runtimeShutdownWaiter = undefined;
    runtimeProcess?.kill();
    quitCleanupDone = true;
    quitCleanupInProgress = false;
    app.quit();
  };
  runtimeShutdownWaiter = finishQuit;
  const graceTimer = setTimeout(finishQuit, RUNTIME_SHUTDOWN_GRACE_MS);
  graceTimer.unref?.();
  try {
    runtimeProcess.postMessage({ type: "runtime.shutdown" } satisfies RuntimeCommand);
  } catch {
    finishQuit();
  }
});
app.on("will-quit", () => { globalShortcut.unregisterAll(); });
app.on("will-quit", () => {
  // 在所有子进程（utility / PTY / 电脑控制 Worker / 服务型作品）释放完毕后，再拉起 NSIS 静默升级，避免文件句柄冲突。
  if (pendingAppInstaller) {
    const plan = pendingAppInstaller;
    pendingAppInstaller = undefined;
    try {
      const child = spawnChild(plan.filePath, plan.args, { detached: true, stdio: "ignore", windowsHide: true });
      child.unref();
    } catch (error) {
      console.error(`拉起更新安装程序失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
});
