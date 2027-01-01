import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, rmdirSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { readFile, readdir, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative as relativePath, resolve, sep } from "node:path";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, UserMessage, ImageContent, Model, Context, ModelsSimpleStreamOptions, Tool, ToolCall, ToolResultMessage, ThinkingContent, TextContent, JsonObject } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createCodemodeExtension,
  DefaultResourceLoader,
  getAgentDir,
  detectSupportedImageMimeTypeFromFile,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { BackgroundProcessRegistry, bashCommandsFromMessages, isBackgroundCommand } from "./background-processes.js";
import { syncBundledTools, TOOL_DEPLOY_MANIFEST } from "./bundled-tools.js";
import { applyRuntimeBridgeToEnv, setRuntimeFallbackBashPath, type AppliedRuntimeEnvRecord } from "./runtime-pack.js";
import { commandSessionId } from "./command-error.js";
import { dispatchWithQueueReceipt } from "./queue-receipt.js";
import { SessionNewClaims, sessionNewResolution } from "./session-new-claims.js";
import { resolveHookSessionTitle } from "./hooks-session-title.js";
import { alignQueueState, imageAttachmentsFrom, promoteQueueMessage, queuedMessageText, queueSnapshotMessages, removeQueueMessage, replayQueueArgs, type PromoteOutcome } from "./queue-images.js";
import { userMessageText } from "./message-normalize.js";
import { createSessionDisplay } from "./session-display.js";
import { runActive } from "./run-state.js";
import { McpStatusRefreshThrottle, shouldInjectMcpStatusPrompt } from "./mcp-status-refresh.js";
import { diffChatMessages, diffToolExecutions } from "../shared/snapshot-patch.js";
import { createActiveEmitter, executionSnapshots, makeEmitted, paneFieldsPatch, type ActiveEmitter, type EmittedSnapshot } from "./snapshot-emit.js";
import { applyModelOverrides as applyStoredModelOverrides, buildCatalogModels, imageInputOverride, isModelEnabled, isProviderEnabled, pickFallbackModel, pickNewSessionModel, pruneDisabledModelRefs, resolveRestoredSessionModel } from "./model-catalog.js";
import type {
  AccessMode,
  AgentProfile,
  AutomationReplyTarget,
  BrowserAutomationRequest,
  BrowserAutomationResult,
  SshAutomationRequest,
  SshAutomationResult,
  ContextUsage,
  ContextUsageBreakdown,
  DesktopSettings,
  DesignSnapshotRequest,
  ExecutionPrincipal,
  DesignSnapshotResult,
  DivBubbleMode,
  HookRule,
  HookSummary,
  McpServerSummary,
  McpToolSummary,
  MemoryEntry,
  MemoryLibrary,
  MemoryOverview,
  MemoryOverviewLibrary,
  ModelOption,
  PermissionDecision,
  PersonalDispatchIntelWorkspace,
  PersonalRuntimeStatus,
  PromptAttachment,
  ProviderModelSettings,
  ProviderOption,
  ProviderSettings,
  RecentWorkspace,
  RuntimeCommand,
  CommandSummary,
  RuntimeMessage,
  RuntimeSnapshot,
  SessionPaneSnapshot,
  SessionRunStatus,
  SessionSummary,
  SessionOrigin,
  PanelSessionLive,
  SkillSummary,
  SpeedStats,
  ThinkingLevel,
  ThinkingLevelMap,
  Todo,
  ToolExecution,
  TurnTiming,
  AutomationConfig,
  AutomationDispatchInput,
  AutomationGitTarget,
  AutomationActiveRun,
  AutomationQueueState,
  AutomationTask,
  AutomationRunRecord,
  UiThemeContext,
  WebhookNormalizedEvent,
  WebhookRule
} from "../shared/protocol.js";
import { buildResumeCheckpointSummary, DEFAULT_AUTOMATION_CONFIG, detectAutomationNoChange, inferAutomationCompletionPolicy, plainTextAutomationPreview } from "../shared/automation.js";
import { isDelegationProgress } from "../shared/protocol.js";
import { parseImSessionKey } from "../shared/im.js";
import { THINKING_LEVELS, clampThinkingLevel, supportedThinkingLevels } from "../shared/thinking-levels.js";
import { toolLabel } from "../shared/locale.js";
import { PANEL_TODO_LIMIT, isPanelEntryFile, summarizeTodos } from "../shared/panel.js";
import { mirrorPromptAttachmentsToWorkspace, preparePromptAttachments, workspaceRelativeAttachment } from "./attachments.js";
import { extractFileAttachmentsBlock, stripTrailingImageAttachmentsBlock } from "../shared/user-message-display.js";
import { downloadDirFor } from "./browser-downloads.js";
import { saveBrowserScreenshot } from "./browser-screenshot.js";
import { autoCompactionFailureNotice, runManualCompaction } from "./compaction-lifecycle.js";
import { normalizeCompactionSettings } from "../shared/compaction.js";
import { normalizePastedTextFoldSettings } from "../shared/pasted-text.js";
import { isAbortErrorMessage, resolveRunOutcomeStatus, type OutcomeMessageLike, type TerminalRunStatus } from "./run-outcome.js";
import { readGitBranch, watchGitBranch, type GitBranchWatchHandle } from "./git-branch.js";
import { builtinProviderOverlay, buildFetchedProviderModels, resolveBuiltinOverlayAction, resolveCustomProviderRegistration } from "./custom-provider.js";
import { buildDivModePrompt, buildDivModeReminder, buildUiThemeContextBlock } from "./div-prompt.js";
import { readConfiguredMcpServers, removeMcpServerConfig, setMcpServerDisabled, upsertMcpServerConfig } from "./mcp-config.js";
import { createPiMcpExtensionLayer, createPidesktopMcpBridge, buildMcpUiContext, type McpBridgeControl } from "./mcp-bridge.js";
import { PermissionBroker, type PermissionSettlement } from "./permission-broker.js";
import { loadRecentWorkspaces, recordRecentWorkspace, removeRecentWorkspace, writeRecentWorkspaces } from "./recent-workspaces.js";
import {
  findGroupByHomeWorkspace,
  findGroupByQuery,
  findGroupForWorkspace,
  groupBoundaryWorkspaces,
  normalizeWorkspaceGroupPathKey
} from "../shared/workspace-groups.js";
import {
  annotateWorkspaceGroups,
  assignWorkspaceToGroup,
  buildGroupContextPromptBlock,
  deleteWorkspaceGroup,
  ensureWorkspaceGroupHomeDir,
  loadWorkspaceGroups,
  saveWorkspaceGroup,
  workspaceGroupCommandsDir,
  workspaceGroupHomeDir,
  workspaceGroupHooksPath,
  workspaceGroupMcpPath,
  workspaceGroupMemoryDbPath,
  workspaceGroupsFilePath,
  workspaceGroupSkillsDir,
  workspaceGroupSubagentsPath,
  writeWorkspaceGroups
} from "./workspace-groups.js";
import { applyRecentCompletions, loadRecentCompletions, recentCompletionsPath, recordRecentCompletion, saveRecentCompletions, type RecentCompletion } from "./recent-completions.js";
import { loadBundledGalleryApps, mergeBundledGalleryApps } from "./bundled-gallery.js";
import {
  assertGalleryPathInside,
  galleryAppsDirFor,
  galleryMarketCacheDirFor,
  galleryPathFor,
  galleryThumbsDirFor,
  loadGalleryRepairingIds,
  persistGallery,
  pruneGalleryManagedApps,
  pruneGalleryThumbs,
  realPathInsideWorkspace,
  removeGalleryManagedApp,
  removeGalleryThumb
} from "./gallery-store.js";
import {
  commitGalleryPackageImport,
  exportGalleryPackage,
  forkGalleryAppToDir,
  GalleryPackageSetupError,
  inspectGalleryPackage,
  previewGalleryExport
} from "./gallery-package.js";
import { GallerySetupRunner } from "./gallery-setup-runner.js";
import * as galleryMarketClient from "./gallery-market-client.js";
import { isManagedGalleryApp } from "../shared/gallery.js";
import {
  galleryAbsolutePath,
  galleryCoverNote,
  galleryPanelServicePairError,
  galleryPlaceholderCoverHtml,
  galleryRunTarget,
  galleryServiceNote,
  gallerySnapshotTarget,
  GALLERY_COVER_EXTENSIONS,
  GALLERY_COVER_HEIGHT,
  GALLERY_COVER_WIDTH,
  normalizeGalleryApp,
  removeGalleryApp,
  resolveGalleryPublish,
  sortGalleryApps,
  upsertGalleryApp,
  type GalleryApp,
  type GalleryCoverSource,
  type GalleryDraft
} from "../shared/gallery.js";
import { parseServiceAddress, probeService } from "./gallery-service.js";
import * as runtimeGallery from "./runtime-gallery.js";
import * as runtimeJev from "./runtime-jev.js";
import { assistantText, createSubagentTools, buildSubagentPromptBlock, type SubagentContext } from "./subagent.js";
import { TeamRuntime } from "./team-runtime.js";
import { createTeamTools } from "./runtime-team.js";
import { CodexProcessBridge } from "./codex-process-client.js";
import { CodexTeamBackend, normalizeCodexCliConfig, probeCodexConnection, runCodexDelegation, type CodexCliConfig } from "./runtime-codex.js";
import { AntigravityProcessBridge } from "./antigravity-process-client.js";
import { AntigravityTeamBackend, normalizeAntigravityCliConfig, probeAntigravityConnection, runAntigravityDelegation, type AntigravityCliConfig } from "./runtime-antigravity.js";
import { readTeamMode, writeTeamMode } from "./team-mode-store.js";
import type { TeamService } from "./team-contract.js";
import { withCacheWarmingOff } from "./runtime-settings.js";
import { readSubagents, saveSubagent, deleteSubagent, saveSubagentBackendOverride, saveSubagentModelOverride, saveSubagentThinkingOverride } from "./subagents-store.js";
import type { PanelAiRequest, PanelMemoryRequest, SubagentDefinition, SubagentScope, DelegationProgress, SlashInvocation, WorkspaceGroup } from "../shared/protocol.js";
import type { SkillStoreResult } from "../shared/skill-store.js";
import { SKILL_STORE_BASE_URL } from "../shared/skill-store.js";
import { buildSkillsSystemPromptBlock, setSkillEnabled, type DiscoveredSkill } from "./skill-catalog.js";
import { inspectSkill } from "./skill-inspect.js";
import { deleteLocalSkill, forkSkillToGlobal, inspectSkillFile } from "./skill-inspect.js";
import { aggregateSkillUsage, appendSkillUsageEvent, backfillSkillUsageFromSessions, clearSkillUsageEvents, isMetaSkillCreatorSlug, readSkillUsageEvents, readSkillUsageMeta, resolveSkillFromFilePath, skillUsagePaths, type SkillUsageEvent } from "./skill-usage.js";
import * as skillStoreClient from "./skill-store-client.js";
import * as intranetSkillStoreClient from "./skill-store-intranet-client.js";
import { detectLocalSkillModifications, installSkillFromStore, listInstallRecords, removeInstallRecord, storeScopeRoot, uninstall as uninstallStoreSkill } from "./skill-store-install.js";
import * as commandCatalog from "./command-catalog.js";
import { COMMAND_NAME_PATTERN, type DiscoveredCommand } from "./command-catalog.js";
import { createTodoStore, migrateLegacyTodoFile, type TodoStore } from "./todo-store.js";
import { automationPathFor, deleteAutomation, normalizeAutomation, readAllAutomations, readAutomationConfig, recordAutomationRun, resolveAutomationAgent, toggleAutomation, upsertAutomation, writeAutomationConfig } from "./automation-store.js";
import { appendAutomationRun, isInterruptedDispatchAlreadyRecorded, readAutomationRuns, updateAutomationRun, updateAutomationRunsBatch } from "./automation-runs.js";
import { diffWorkspaceDeliverables, mergeRunDeliverables, snapshotWorkspaceGitState } from "./automation-deliverables.js";
import { createAutomationScheduler, type AutomationScheduler, type AutomationTrigger } from "./automation-scheduler.js";
import { buildAutomationTools, enforcePersonalBackgroundGuard, type AutomationCreateInput, type AutomationSessionInfo, type AutomationToolContext, type AutomationUpdateInput } from "./automation-tools.js";
import { parsePersonalDirectMention, resolveDirectMentionWorkspace } from "../shared/personal-mention.js";
import { calendarTodosPathFor, createCalendarTodoStore, type CalendarTodoStore } from "./calendar-todo-store.js";
import { buildCalendarTodoTools } from "./calendar-todo-tools.js";
import { buildAutomationReminderText } from "./automation-delivery.js";
import { resolveVisionModel } from "./vision.js";
import { buildResourceCatalog } from "./resource-catalog.js";
import { agentWorkspaceSessionDir, backfillUnpersistedSessions, isSessionArchived, isSessionPinned, isUnstartedSession, mergeSessionSummary, overlayLiveRunStatus, pruneVanishedSessions, sameSessionDir, sessionFileMatchesId, sessionPathKey, setArchivedSessionPaths, sortSessionSummaries, togglePinnedSessionPath, type LiveSessionSeed } from "./session-scope.js";
import { listSessionScopes, pickRecentSession, resolveSessionOwner, summarizeAllSessions, type SessionScope, type WorkspaceExistsEntry } from "./session-catalog.js";
import { displaySessionTitle } from "./session-title-display.js";
import { createWorkspaceResources } from "./workspace-resources.js";
import { loadSessionIndex, readSessionHeaderLine, saveSessionIndex, seedSessionSummary, summarizeLiveSession, type CachedSessionSummary, type SessionEntrySource, type SessionHeaderLine } from "./session-summary-cache.js";
import { buildForkedSessionFile, resolveForkLeafEntryId, writeForkedSessionFile } from "./session-fork.js";
import { AUTOMATION_SESSION_ORIGIN_CUSTOM_TYPE, isAutomationSessionSummary, isPersonalSessionSummary } from "../shared/session-origin.js";
import { IM_DEFAULT_APPROVAL_TIMEOUT_MS } from "../shared/im.js";
import {
  clampAccessModeToCeiling,
  effectivePersonalCallbackPolicy,
  effectivePersonalDigestIntervalSeconds,
  effectivePersonalProactiveMode,
  effectivePersonalWorkerAccessMode,
  extractSyntheticQuestionTaskId,
  filterPersonalDispatchAgents,
  findPersonalRouteByWorkspace,
  isPersonalHomePath,
  isPersonalRunNeedingRecovery,
  isPersonalRunSupersededByTarget,
  normalizePersonalSettings,
  normalizePersonalWorkspaceKey,
  PERSONAL_BUILTIN_AGENT_ID,
  PERSONAL_HOME_DIR_NAME,
  pickWorkbenchRestoreWorkspace,
  resolvePersonalReworkAccessMode,
  resolvePersonalTargetRun,
  type PersonalTaskSupersedeTarget
} from "../shared/personal.js";
import * as runtimePersonal from "./runtime-personal.js";
import {
  createPersonalReliabilityStore,
  isTransientAutomationError,
  transientTaskBackoffMs,
  type PersistedDispatchBatch,
  type PersonalReliabilityStore
} from "./personal-reliability.js";
import {
  computeDispatchIntelSnapshot,
  createPersonalDispatchIntelStore,
  type PersonalDispatchIntelStore,
  type WorkspaceDispatchIntel
} from "./personal-dispatch-intel.js";
import { cleanupPersonalWorktree, preparePersonalWorktree } from "./personal-worktree.js";
import {
  computeWebhookFunnelFingerprint,
  evaluateWebhookFunnel,
  formatWebhookPromptForDirectTask,
  formatWebhookPromptForPersonal,
  matchPersonalRouteForWebhook,
  summarizeWebhookEvent
} from "../shared/webhook.js";
import { planSessionOpen } from "./session-open-plan.js";
import { SessionManagerCache } from "./session-manager-cache.js";
import { SessionOpenCoordinator, sessionOpenPathKey, type SessionOpenIntentTicket } from "./session-open-coordinator.js";
import { isDesktopConfiguredProvider } from "./model-catalog.js";
import { BUILTIN_TOOLS, createDefaultAgent, defaultTools, ensureDefaultWorkspaceDir, isPositiveInt, mergeBrowserSettings, mergeProviderModels, normalizeMemory, resolveDefaultWorkspace, resolveStartupWorkspace } from "./settings.js";
import { buildMultiInvocationPrompt, composeInvocationBody, parseInvocationPrompt, sameInvocations, type InvocationSegment } from "./invocation-prompt.js";
import {
  PI_DESKTOP_ARTIFACTS_ENTRY_TYPE,
  PI_DESKTOP_CONTROL_ENTRY_TYPE,
  mergePersistedArtifacts,
  restorePersistedArtifacts,
  restoreToolExecutions,
  transcriptBundleFromEntries,
  transcriptMessagesFromEntries,
  type PersistedSessionEntry,
  type PersistedSessionMessage
} from "./session-history.js";
import { WorkspaceArtifactTracker } from "./workspace-artifact-tracker.js";
import { changedWorkspaceFile, changedWorkspaceFileInBoundary, changedWorkspaceFiles, changedWorkspaceFilesInBoundary, collectProducedArtifacts, filterExistingWorkspacePaths, isArtifactProducingTool, isNonArtifactShellCommand, pruneExecutionMissingFiles } from "./workspace-preview.js";
import { createToolAudit } from "./tool-audit.js";
import { createShellNormalizeExtension } from "./runtime-shell-normalize.js";
import {
  clearFileFreshnessTracking,
  createFileFreshnessExtension,
  createFileFreshnessState,
  recordUserFileEdit,
  sameWorkspacePath,
  type FileFreshnessState
} from "./runtime-file-freshness.js";
import { collectUsageStats, createUsageStatsCache } from "./usage-stats.js";
import * as runtimeTodoTools from "./runtime-todo-tools.js";
import { runVerifyCommand } from "./todo-verify.js";
import { searchSessionText } from "./session-search.js";
import {
  MAX_INDEX_CHARS,
  loadSessionTextIndex,
  pruneSessionTextIndex,
  saveSessionTextIndex,
  saveSessionTextIndexAsync,
  updateSessionTextEntry,
  type SessionTextIndex
} from "./session-text-index.js";
import * as runtimeMemoryTools from "./runtime-memory-tools.js";
import * as runtimeSessionHistoryTools from "./runtime-session-history-tools.js";
import {
  assessLibraryForL2,
  memoryBackupRootDir,
  memoryOrganizeHistoryPath,
  organizeMemoryLibrary,
  readMemoryOrganizeState,
  toMemoryOrganizeStatus,
  undoMemoryOrganizeBatch,
  writeMemoryOrganizeState,
  type MemoryOrganizeLibraryTarget,
  type MemoryOrganizeLlmCaller,
  type PersistedMemoryOrganizeBatch
} from "./memory-auto-organizer.js";
import {
  MEMORY_KINDS,
  MEMORY_SNAPSHOT_AGENT_CHARS,
  MEMORY_SNAPSHOT_BUDGET_CHARS,
  MEMORY_SNAPSHOT_GROUPED_PROJECT_CHARS,
  MEMORY_SNAPSHOT_GROUP_CHARS,
  MEMORY_SNAPSHOT_GROUP_HOME_CHARS,
  MEMORY_SNAPSHOT_PROJECT_CHARS,
  type MemoryKind
} from "../shared/memory.js";
import {
  agentMemoryDbPathFor,
  createMemoryStore,
  listStoredMemoryAgentIds,
  peekGroupMemoryTitles,
  searchAcrossMemoryStores,
  workspaceMemoryDbPathFor,
  type MemoryStore
} from "./memory-store.js";
import { analyzeMemoryHealth } from "../shared/memory-health.js";
import * as runtimeQuestionTool from "./runtime-question-tool.js";
import * as runtimeSkills from "./runtime-skills.js";
import * as runtimeVision from "./runtime-vision.js";
import * as runtimeBrowser from "./runtime-browser.js";
import * as runtimeSsh from "./runtime-ssh.js";
import * as runtimeComputer from "./runtime-computer.js";
import { callDesktopHelper, disposeComputerWorkers } from "./computer-worker.js";
import { ComputerPreviewCastManager, type PreviewCaptureResult } from "./computer-preview-cast.js";
import * as runtimePermissions from "./runtime-permissions.js";
import * as runtimeMcp from "./runtime-mcp.js";
import * as runtimeContextUsage from "./runtime-context-usage.js";
import { createImageDownsampler } from "./image-downsample.js";
import { budgetedStreamSimple, createImageBudgetGate } from "./budgeted-stream.js";
import * as speedStats from "./speed-stats.js";
import * as contextBreakdown from "./context-breakdown.js";
import * as contextInspection from "./context-inspection.js";
import * as runtimeHooks from "./runtime-hooks.js";
import * as runtimePlanTools from "./runtime-plan-tools.js";
import { createUiThemeExtension, normalizeUiThemeContext } from "./runtime-ui-theme.js";
import { createDivModeExtension } from "./runtime-div-mode.js";
import * as runtimeShellKill from "./runtime-shell-kill.js";
import { planHeading, readPlanMode, saveApprovedPlan, writePlanMode } from "./plan-store.js";
import { readComputerMode, writeComputerMode } from "./computer-mode-store.js";
import { ComputerAppGrantStore } from "./computer-app-grants.js";
import { computerAppPermissionScope, isPermissionDenied, permissionScope } from "./permissions.js";
import { personalPermissionRulesPath, PersonalPermissionRulesStore } from "./personal-permission-rules.js";
import {
  buildMorningBriefingDigest,
  DEFAULT_TODO_REMINDER_LEAD_MINUTES,
  findDueSoonCalendarTodos,
  isMorningBriefingWindowOpen,
  isWithinQuietHours,
  PersonalProactiveGate,
  personalProactiveStatePath
} from "./personal-proactive.js";
import { PersonalLockQueueStore, personalLockQueuePath } from "./personal-lock-queue.js";
import {
  flushPreCompactionMemories,
  personalAutonomyStatePath,
  personalDreamUndoPath,
  readDreamUndoSummary,
  readPersonalAutonomyState,
  runIdleMemoryDream,
  undoLastMemoryDream,
  writePersonalAutonomyState
} from "./personal-autonomy.js";
import { checkpointPathFor, readCheckpoints, sweepCheckpoints } from "./checkpoint-store.js";
import { createCheckpointExtension, rollbackPlan } from "./runtime-checkpoint.js";
import { hookActionPreview, readConfiguredHooks, removeHookConfig, setHookDisabled, upsertHookConfig, validateHookRule, type ConfiguredHook } from "./hooks-config.js";
import { applyHookSaveTrust, evaluateHookTrust, pruneTrust, readHookTrust, revokeRule, trustRule, workspaceTrustKey, writeHookTrust, type HookTrustData } from "./hooks-trust.js";
import { installSystemProxyFetch } from "./system-proxy-fetch.js";

const parentPort = process.parentPort;
if (!parentPort) throw new Error("CA 运行时必须作为 Electron 工具进程启动");

// 让运行时进程的所有 HTTP(S) fetch 自动跟随操作系统系统代理（如 Clash 普通代理模式，开关/改端口实时生效）。
installSystemProxyFetch();

let modelRuntime: ModelRuntime | undefined;
let workspace: string | undefined;
/** 当前工作区的 git 分支；非 git 项目为 undefined，随工作区切换异步刷新。 */
let gitBranch: string | undefined;
/** 当前挂着的分支监听；target 变化时重挂，避免为每个工作区留一个常驻 watcher。 */
let gitBranchWatch: { target: string; handle: GitBranchWatchHandle } | undefined;
/** 异步挂载期间目标又切走时自增，过期句柄直接关闭丢弃。 */
let gitBranchWatchToken = 0;
/** 正在挂载的目标（非 git 目录不缓存空句柄，下一轮轮询会重试，git init 后自动生效）。 */
let gitBranchWatchPending: { target: string; token: number } | undefined;
/** fs.watch 漏事件时的兜底轮询间隔（只 stat/read .git/HEAD，代价可忽略）。 */
const GIT_BRANCH_POLL_MS = 3000;
let gitBranchPollTimer: ReturnType<typeof setInterval> | undefined;
/** 读取代次：监听/轮询可能并发触发读盘，只允许最新一次结果落值。 */
let gitBranchReadSeq = 0;
let thinkingLevel: ThinkingLevel = "medium";
let accessMode: AccessMode = "ask";
let status = "请选择一个项目开始使用";
let currentSessions: SessionSummary[] = [];
/** 启动索引水合/首轮扫描完成；取代旧的 sessionListReadyFor（跨助手列表不再按助手作用域就绪）。 */
let sessionsLoaded = false;
let recentWorkspaces: RecentWorkspace[] = [];
/** 工作区分组（单归属）：初始化读盘并附带 `homeWorkspace`，变更即原子落盘并经快照广播。 */
let workspaceGroups: WorkspaceGroup[] = [];
const workspaceExistsCache = new Map<string, WorkspaceExistsEntry>();

function resolveWorkspaceGroupContext(targetWorkspace: string | undefined) {
  return findGroupForWorkspace(workspaceGroups, targetWorkspace);
}

/** 某工作区（成员仓或分组级会话）的扩展工作区边界；未归属任何分组时返回 undefined（零行为变化）。 */
function workspaceAllowedBoundary(targetWorkspace: string | undefined): string[] | undefined {
  const match = resolveWorkspaceGroupContext(targetWorkspace);
  if (!match) return undefined;
  return groupBoundaryWorkspaces(workspaceGroups, targetWorkspace);
}

const workspaceResources = createWorkspaceResources({
  agentDir: () => getAgentDir(),
  bundledSkillsDir: () => bundledSkillsDir,
  bundledSubagentsDir: () => bundledSubagentsDir,
  resolveGroup: (targetWorkspace) => {
    const match = resolveWorkspaceGroupContext(targetWorkspace);
    return match ? { id: match.group.id, name: match.group.name, isGroupHome: match.isGroupHome } : undefined;
  }
});
/** 作品清单（全局跨工作区：一份池子，换工作区也在）；初始化时读盘，变更即写盘 + 推送。 */
let galleryApps: GalleryApp[] = [];
/** 随安装包分发的内置作品（只读内存列表，绝不落盘到用户 gallery.json）。 */
let bundledGalleryApps: GalleryApp[] = [];
let selectedModel: { provider: string; id: string } | undefined;
let settings: DesktopSettings | undefined;
/**
 * 渲染端上报的界面主题快照（明暗/壁纸/色板）。utility 侧不知道 OS 深浅也读不到
 * 计算样式，所以这里只是渲染端事实的内存镜像；经 ui.themeContext 命令更新，只用于
 * 给 Div 气泡提示词补一行主题信息（见 runtime-ui-theme.ts），不落盘、不进设置。
 */
let uiThemeContext: UiThemeContext | undefined;
/** 随安装包分发的内置 Skill 目录（安装目录 resources/skills），由主进程经 initialize 下发。 */
let bundledSkillsDir: string | undefined;
/** 随安装包分发的内置子智能体目录（安装目录 resources/subagents），同由主进程下发；
 * 缺省时该档不参与合并（用户目录里的定义照常生效）。 */
let bundledSubagentsDir: string | undefined;
/** 随安装包分发的内置查找工具目录（安装目录 tools，内含 fd / rg 二进制）：Pi 的 find / grep
 * 只认 `<agentDir>/bin` 与系统 PATH，所以启动时同步过去；内网机器下载不到这两个工具。 */
let bundledToolsDir: string | undefined;
let appliedRuntimeEnvRecord: AppliedRuntimeEnvRecord | undefined;

/** 把主进程下发的运行时扩展包补丁热合入 utility 进程环境（PATH 尾部追加 + bash/Python 兜底）。 */
function applyUtilityRuntimeEnv(runtimeEnv: import("../shared/protocol.js").RuntimePackRuntimeBridge | undefined): void {
  const bridge = runtimeEnv ?? { pathEntries: [], extraEnv: {} };
  appliedRuntimeEnvRecord = applyRuntimeBridgeToEnv(process.env, bridge, appliedRuntimeEnvRecord);
  setRuntimeFallbackBashPath(bridge.fallbackBashPath);
  // 原生桌面控制（desktop-helper.exe）零 Python 依赖，不再绑定便携 Python 路径。
}
/** 随安装包分发的内置作品目录（安装目录 gallery，dev 下为仓库 resources/gallery）。 */
let bundledGalleryDir: string | undefined;
/** 全角色自动化定时任务与派发任务；随变更重读。 */
let automationTasks: AutomationTask[] = [];
/** 全角色自动化运行历史；runs.jsonl 事件流。 */
let automationRuns: AutomationRunRecord[] = [];
/** 自动化工作台全局运行策略（并发上限、默认超时）。 */
let automationConfig: AutomationConfig = { ...DEFAULT_AUTOMATION_CONFIG };
/** 全局日历与个人待办存储（懒加载自 `<agentDir>/pidesktop-calendar-todos.json`）。 */
let calendarTodoStore: CalendarTodoStore | undefined;
function getCalendarTodoStore(): CalendarTodoStore {
  if (!calendarTodoStore) calendarTodoStore = createCalendarTodoStore(calendarTodosPathFor(getAgentDir()));
  return calendarTodoStore;
}
function emitCalendarTodos(): void {
  post({ type: "calendar-todos", todos: getCalendarTodoStore().list() });
}
/** 当前正在执行的后台自动化任务 → 会话 id（停止按钮按 taskId 定位本次运行）。 */
const automationRunSessions = new Map<string, string>();
/** 当前活跃运行的尝试次数元信息（供工作台展示重试状态）。 */
const automationRunAttempts = new Map<string, { attempt: number; maxAttempts: number }>();
/** 看板「打回续跑」的上下文（键为临时 reworkTaskId；执行完毕或取消排队后清理）。 */
interface AutomationReworkContext {
  sourceRunId: string;
  originalTaskId: string;
  sessionId?: string;
  feedback: string;
  round: number;
  isRetry?: boolean;
  worktreePath?: string;
  worktreeBranch?: string;
  /** 超时/中断后的自动断点摘要（已完成项、待完成项、已触碰文件）。 */
  resumeContext?: string;
}
const automationReworkContexts = new Map<string, AutomationReworkContext>();
/** 新派单自动接替旧失败记录时的上下文（键为新 task.id，用于透传续跑轮次及取消排队回滚）。 */
const automationSupersededContexts = new Map<string, { sourceRunIds: string[]; round: number }>();
/** 后台派发任务的最新结构化回报（键为 task.id，任务结算时消费并清理）。 */
const automationWorkerReports = new Map<string, runtimePersonal.PersonalWorkerReportPayload>();
/** 后台派发任务已创建的 Git Worktree 快照（键为 task.id）。 */
const automationActiveWorktrees = new Map<string, { path: string; branch?: string }>();
/** Personal 运行态持久化可靠性存储（暂停态 / 活跃中断登记 / rework 持久化 / 回报 Outbox / 观察建议 / 批次汇聚）。 */
let personalReliability: PersonalReliabilityStore | undefined;
/** Personal 派单智能持久聚合存储（`<agentDir>/pidesktop-personal/dispatch-stats.json`）。 */
let personalDispatchIntel: PersonalDispatchIntelStore | undefined;
let dispatchIntelSnapshotCache:
  | {
      runs: AutomationRunRecord[];
      sessions: SessionSummary[];
      agents: AgentProfile[];
      allowKey: string;
      revision: number;
      nowBucket: number;
      map: Map<string, WorkspaceDispatchIntel>;
    }
  | undefined;
let callbackOutboxTimer: ReturnType<typeof setInterval> | undefined;
let urgentCallbackDebounceTimer: ReturnType<typeof setTimeout> | undefined;
let callbackOutboxPumping = false;
/** 紧急直通事件（待拍板 / 退单）的短防抖窗口（ms）：合并同一瞬间并发冒出的多个紧急问题。 */
const PERSONAL_URGENT_DEBOUNCE_MS = 2_500;
/** 自动化调度器（支持有限并发 + 工作区读写锁 + 优先槽位 + 显式派发）。 */
let automationScheduler: AutomationScheduler | undefined;
let apiKeys: Record<string, string> = {};
/** TypeSafe（Jev）密钥在 apiKeys 里的条目名（与 main 侧 credentials.json 的键一致）。 */
const JEV_CREDENTIAL_ID = "typesafe";
let visionModel: Model<Api> | undefined;
let currentAgent: AgentProfile | undefined;
// Transient whole-runtime transition (agent switch / profile apply): overlays
// busy + status on the snapshot until the operation settles.
let transitionStatus: string | undefined;

/** Set a status message on the active record, or the no-session fallback. */
function applyStatusToActive(message: string): void {
  if (activeRuntime) activeRuntime.status = message;
  else status = message;
}

/**
 * Per-session runtime state. Multiple sessions stay live concurrently: the
 * user can start a turn in one session, switch to (or create) another, and the
 * parked session keeps streaming into its own history. `activeRuntime` selects
 * which record feeds the renderer snapshot; all others run in the background
 * and only surface lifecycle changes (sidebar status dot).
 */
interface SessionRuntimeRecord {
  /**
   * MCP 桥接控制柄（本会话自己的，非全局）：Pi 的 `dispose()` **不触发
   * session_shutdown**（只有 `reload()` 会），所以 MCP 扩展不会自己关连接；
   * 销毁会话前必须经这里 unregisterAll，否则 stdio 子进程泄漏。
   */
  mcpBridgeControl?: McpBridgeControl;
  /** 手动改 mcp.json 的热重载监听（dispose 时关闭；重复绑定会先关旧的）。 */
  mcpConfigWatcher?: () => void;
  /** 启动后的分段 MCP 状态刷新定时器（会话销毁时立即取消）。 */
  mcpStatusTimers?: Array<ReturnType<typeof setTimeout>>;
  session: AgentSession;
  unsubscribe: () => void;
  workspace: string;
  /** 会话来源（自动化后台运行 / IM 通道）；缺省 = 用户主动创建。 */
  origin?: SessionOrigin;
  /**
   * IM 通道会话标记（存在即「本条会话的回合要同步到飞书」）。
   * approvalTimeoutMs 用于权限确认自动拒绝（缺省 10 分钟）；其余字段是回合内的
   * 瞬态记账（turnOpen/ended 防 agent_end 与 agent_settled 重复收尾，deltaTimer
   * 做 700ms 合并）。
   */
  im?: {
    approvalTimeoutMs?: number;
    sessionKey?: string;
    /** 当前正在执行的回合是否由外部 IM 发起（仅该回合在共享主线上强制关 Div，桌面回合仍尊重个人设置）。 */
    imTurnActive?: boolean;
    turnOpen?: boolean;
    ended?: boolean;
    deltaText?: string;
    deltaTimer?: ReturnType<typeof setTimeout>;
  };
  /** Personal Agent 单入口总控主线会话标记：仅激活轻路由/派发/记忆工具集。 */
  personalMode?: boolean;
  /** 忙时以 followUp 排队的定时提醒标题（待回合 settle 后兜底补推至 IM）。 */
  pendingImProactiveTitles?: string[];
  /** Personal 总控在当前回合连发多个 task_dispatch 时共享的隐式批次 id（回合结束清零）。 */
  personalDispatchTurnBatchId?: string;
  /** Personal 总控本轮是否已实际派发至少一个向本会话回调的立即执行后台任务（下一回合 beginTurn 清零）。 */
  personalDispatchedInTurn?: boolean;
  /** 本会话桌面通知钩子的抑制原因（如向总控汇报的后台任务或 Webhook 静默分诊会话，防重复弹通知）。 */
  hookNotifySuppressedReason?: string;
  /** 任务级访问权限覆盖（可变绑定：后台会话被续跑或复用时同步至最新任务权限，避免锁死在首次创建时的旧模式）。 */
  accessModeOverride?: AccessMode;
  /** Personal 后台派发任务的权限转发元信息（带 replyTo 的后台工作区会话持有）。 */
  dispatchPermission?: ExecutionPrincipal["dispatch"];
  /** Personal 后台派发任务的结构化回报回调（可变绑定，原会话续跑/重试时无缝切换至新一轮）。 */
  onWorkerReport?: (payload: runtimePersonal.PersonalWorkerReportPayload) => void | Promise<void>;
  /** 工作区目录缺失时的只读原因（activate 与写入入口每 10s 重查）。 */
  readOnlyReason?: string;
  /** Agent profile captured at creation — background sessions never re-read globals. */
  agent: AgentProfile;
  busy: boolean;
  status: string;
  turnTiming?: TurnTiming;
  executions: Map<string, ToolExecution>;
  /** 回合级工作区文件系统产物追踪器（空闲态关闭，避免锁目录）。 */
  artifactTracker: WorkspaceArtifactTracker;
  /** 后台自动化会话当前是否运行在独占 Worktree 内（共享工作区禁用被动全仓 fs.watch，防并发会话串单）。 */
  isolatedWorktree?: boolean;
  /** 正在进行中的产物探测 Promise，供回合收口与自动化结算等待。 */
  pendingArtifactProbes: Set<Promise<void>>;
  displayHistory: ReturnType<typeof createSessionDisplay>;
  todoStore: TodoStore;
  /** Per-session tool-call pacer backing the todo_write anti-batching reminder. */
  todoPace: runtimeTodoTools.TodoPaceTracker;
  /** 计划模式状态（会话级，磁盘恢复；narrate 驱动一次性 context 注入）。 */
  planState: runtimePlanTools.PlanModeState;
  /** 文件新鲜度状态（会话级）：追踪本会话读/写版本与侧边栏用户手动编辑，防旧上下文覆盖。 */
  fileFreshness: FileFreshnessState;
  /** 本回合已计数的 Skill slug（防手动调用后紧跟 read SKILL.md 双重计数）。 */
  turnSkillSlugs: Set<string>;
  /** 本回合内模型 read 到的待落盘 auto Skill（若随后 edit/write 同一 SKILL.md 则取消计数）。 */
  turnPendingAutoSkills: Map<string, SkillUsageEvent>;
  /** 本回合显式调用了 skill-creator 元技能时跳过对其他 SKILL.md 的自动触发计数。 */
  turnSkipAutoSkillDetection: boolean;
  /**
   * 电脑控制模式（会话级，磁盘恢复）：决定 computer_* 工具是否进活动工具集。
   * 冻结在会话维度，前缀缓存整段有效；新会话默认不开。
   */
  computerMode: { enabled: boolean };
  /**
   * 团队模式（会话级，磁盘恢复）：决定 team_* 九个工具是否进活动工具集。
   * 与 computerMode 同款纪律——默认关、只在 session.new 显式继承、关掉只撤工具
   * 不停止已创建的成员。
   */
  teamMode: { enabled: boolean };
  /** team_* 工具定义（注册常驻，按 teamMode 决定激活；前缀成本只在开启时产生）。 */
  teamTools: ToolDefinition[];
  /** 团队运行时（每个 Lead 会话一个；成员子会话、roster、任务板都在这里）。 */
  teamRuntime?: TeamRuntime;
  /** 按助手划分的长期记忆库（跨会话）；工具闭包读它，提示词快照在创建时冻结。 */
  memoryStore: MemoryStore;
  /** 本会话工作区的单仓项目记忆库：`<workspace>/.pidesktop/memory.db`（分组级会话缺省）。 */
  workspaceMemoryStore?: MemoryStore;
  /** 本会话所属工作区分组的共享记忆库：`<agentDir>/pidesktop-groups/<groupId>/memory.db`。 */
  groupMemoryStore?: MemoryStore;
  /** 会话创建时命中的分组元信息（用于提示词/上下文中心与记忆展示）。 */
  groupId?: string;
  groupName?: string;
  isGroupHome?: boolean;
  customTools: ToolDefinition[];
  subagentTools: ToolDefinition[];
  todoTools: ToolDefinition[];
  memoryTools: ToolDefinition[];
  historyTools: ToolDefinition[];
  questionTools: ToolDefinition[];
  planTools: ToolDefinition[];
  /** 无人值守（后台自动化）会话：不暴露 ask_question，避免提问挂起。 */
  unattended: boolean;
  /** Captured at bindExtensions(); drives MCP hot-reload for this session only. */
  extensionApi: ExtensionAPI | undefined;
  permissionDeps: runtimePermissions.PermissionGateDeps;
  visionTools: ToolDefinition[];
  browserTools: ToolDefinition[];
  sshTools: ToolDefinition[];
  computerTools: ToolDefinition[];
  /** M3-2 可选代码编排工具（默认关闭，仅 settings.computer.codeMode === true 且电脑控制开启时激活）。 */
  computerCodeTools: ToolDefinition[];
  computerCodeRunner?: runtimeComputer.ComputerCodeRunner;
  automationTools: ToolDefinition[];
  personalTools: ToolDefinition[];
  /** P3.4 可选前台只读速览工具（默认不激活 = 零前缀开销；仅 autonomy.foregroundQuickReadEnabled 时激活）。 */
  personalQuickReadTools: ToolDefinition[];
  /** Personal 后台派发会话专属的轻量结构化回报工具（仅派单会话非空，普通会话零成本）。 */
  workerReportTools: ToolDefinition[];
  /** 作品发布工具（gallery_publish）；单个轻量定义，无条件激活。 */
  galleryTools: ToolDefinition[];
  /** 日历与个人待办工具（calendar_todo）；按角色配置开关。 */
  calendarTools: ToolDefinition[];
  /** Jev 快速决策通路（browser_jev_run，实验性、缺省关闭）。 */
  jevTools: ToolDefinition[];
  /** Jev 总闸的实时读取（settings.jev?.enabled === true，缺省关闭）；活动集重算时用。 */
  jevGlobalEnabled: () => boolean;
  /** 电脑控制总闸的实时读取（settings.computer?.enabled !== false）；活动集重算时用。 */
  computerGlobalEnabled: () => boolean;
  /** M3-2 电脑控制代码编排开关实时读取（settings.computer?.codeMode === true）。 */
  computerCodeModeEnabled: () => boolean;
  /** 可单独终止的 bash/powershell 工具（同名覆盖内建定义）；任务面板按命令停止的执行端。 */
  shellKill: runtimeShellKill.KillableShellTools;
  /**
   * 排队消息的图片镜像：与 Pi 会话 steering/followUp 文本数组 index 严格对齐
   * （无图项 = 空数组）。Pi 队列本体完整保存带图消息，但对外只有纯文本数组；
   * 这块镜像支撑快照展示（imageCount）与整队重建（sendNow/remove）时的图片
   * 重放。Pi 队列只从头部消费，读侧按 queue-images 的 alignQueueState 截断对齐。
   */
  steeringImages: ImageContent[][];
  followUpImages: ImageContent[][];
  runStatus: SessionRunStatus | undefined;
  /** True from session.abort() until the run settles — resolves the dot to red. */
  abortRequested: boolean;
  /**
   * Session-wide cumulative cache-token counters (durable projection, aligned
   * with deepseek-harness): accumulated at each assistant message_end and
   * re-scanned at agent_end as an idempotent backstop (regenerate truncates
   * the transcript). Compaction deliberately does not clear it.
   */
  cacheUsage: runtimeContextUsage.CacheUsageTotals;
  /**
   * dsh 风格性能统计（输入框下方状态行）：时间/轮步字段事件驱动累计，
   * token 计数快照时从 cacheUsage 合入（单一账本）。恢复会话只回填计数。
   */
  speedStats: SpeedStats;
  /** 当前模型调用周期的打点（turn_start 开、message_end 收；turn_end 兜底清）。 */
  speedStep?: speedStats.SpeedStep;
  /** 流式实时读数（token 估算随 message_update 节流刷新；收步/回合结束清）。 */
  speedLive?: { startedAt: number; firstTokenAt?: number; tokens: number };
  /** 上下文三段明细（稳定边界重算，见 refreshContextBreakdown；快照只读）。 */
  contextBreakdown?: ContextUsageBreakdown;
  /**
   * getContextUsage() 的稳定边界缓存：SDK 每次调用都会重建整条 session
   * projection（3,037 条 entry 实测 2ms），若在每个 50ms 快照里调用，长会话
   * 光这一项就吃掉 4% 以上的一个核。只在消息落定/压缩/切模型时重算。
   */
  contextUsageCache?: ContextUsage;
  /** 工具段估算缓存：声明内容（名字+描述+schema 指纹）变化才重算，见 cachedToolTokens。 */
  toolTokensCache?: contextBreakdown.ToolTokensCache;
  activatedAt: number;
  /** 分屏格子（watched）流式推送的节流定时器；激活会话不走此通道。 */
  paneFlushTimer?: ReturnType<typeof setTimeout>;
  /** 该会话分屏通道的推送序号（补丁去重/丢帧检测）。 */
  paneRevision?: number;
}

const liveSessions = new Map<string, SessionRuntimeRecord>();
/**
 * IM 通道的提示词队列（按 sessionId）：回合进行中到达的消息先排队（上限 3 条），
 * 在 agent_settled 后排空。放运行时而不是网关：只有这里知道回合真的结束了
 * （网关侧的 busy 是异步镜像，连发两条会撞上 `session.prompt` 的忙拒绝）。
 */
const imPromptQueues = new Map<string, Array<{ text: string; attachments?: PromptAttachment[] }>>();
// 最近销毁会话的 manager 缓存：冷打开时按 mtime/size 校验复用，省掉同步 JSONL 解析。
const recentSessionManagers = new SessionManagerCache();
/**
 * 前台会话打开的请求合并（2026-11-18 P0 冷开优化）：只存序号、批次与取代标记，
 * 不保存消息正文、不进 desktop protocol（见 session-open-coordinator.ts）。
 */
const sessionOpenCoordinator = new SessionOpenCoordinator();
/**
 * 命令对象 → 打开票根。用 WeakMap 而不是协议字段：
 * - 内部递归的 `handleCommand({type:"session.open"})`（启动恢复、切助手、工作区
 *   回落）天然没有票根 → 永远按原顺序完整执行；
 * - 不新增 requestId、不改 desktop protocol。
 */
const sessionOpenTickets = new WeakMap<RuntimeCommand, SessionOpenIntentTicket>();
/**
 * 已经发出 `session.opening`、还没被目标状态帧收尾的路径（2026-11-18 审查 P2）。
 *
 * 为什么需要：一次冷开在阶段边界被更晚的打开取代时，渲染端那一行的 spinner
 * 只能等 15s 兜底；而接管它的新目标若命中 live 快路径就根本不发 opening。这里
 * 记住「还有一条提示悬着」，让下一个前台目标（含 live 快路径）把它接过去，
 * 由匹配目标的状态帧收尾——不新增协议消息。
 */
let pendingOpeningHintPath: string | undefined;

/**
 * 消息入口：登记一次前台打开意图（2026-11-18 P0）。
 *
 * 这里只做**零 I/O** 的身份解析（live 记录 → 侧栏摘要 → 身份不明）：消息入口每
 * 多一次同步读，切会话就多卡一次。解析不出身份时协调器按「可能受分屏保护」
 * 保守处理——宁可多解析一次，也不把用户还要看的格子跳过。
 */
function registerSessionOpenIntent(command: Extract<RuntimeCommand, { type: "session.open" }>): SessionOpenIntentTicket {
  const pathKey = sessionOpenPathKey(resolve(command.path));
  // activate:false（分屏背景格 / 指定不激活）不参与前台淘汰，并充当批次屏障。
  const supersedable = command.activate !== false;
  const sessionId = supersedable ? sessionIdForOpenPath(pathKey) : undefined;
  const ticket = sessionOpenCoordinator.register({
    pathKey,
    ...(sessionId ? { sessionId } : {}),
    supersedable
  });
  sessionOpenTickets.set(command, ticket);
  return ticket;
}

function sessionIdForOpenPath(pathKey: string): string | undefined {
  for (const record of liveSessions.values()) {
    const file = record.session.sessionManager.getSessionFile();
    if (file && sessionOpenPathKey(file) === pathKey) return record.session.sessionId;
  }
  return currentSessions.find((item) => sessionOpenPathKey(item.path) === pathKey)?.id;
}
/**
 * 侧栏「已完成」分区的持久化记录（见 recent-completions.ts）：内存镜像 + 立即落盘。
 * 与 runStatus 互不依赖——记录发生在每个回合的终态出口（setTerminalRunStatus），
 * 包括用户正看着的会话（它不留圆点，但确实结束了一轮，切走后要在顶部找回来）。
 *
 * 不做防抖：一个回合只结算一次（频率以秒计），而 utility 进程退出是直接 kill
 * （`before-quit` → `runtimeProcess.kill()`），防抖窗口内退出就会丢最后一条。
 */
let recentCompletions: RecentCompletion[] = [];
let activeRuntime: SessionRuntimeRecord | undefined;
/** `/mcp` 注入的每会话节流（7 处调用点会互相叠加，见 mcp-status-refresh.ts）。 */
const mcpStatusRefreshThrottle = new McpStatusRefreshThrottle();
// 分屏中正被渲染端展示的会话（session.watch 注册）：parked 也能收到
// session.state 推送、豁免空闲驱逐、不设侧栏终端圆点。激活会话隐含在内
//（它走 state 通道，schedulePaneEmit 对激活记录是 no-op）。
const renderedSessions = new Set<string>();
// 渲染端想 watch 但会话尚未 live（启动恢复逐格打开的间隙）：先挂起，
// createSession 建立记录后自动补注册并推送水合帧。
const pendingWatchSessions = new Set<string>();
// hidden 模式的 watched 格子（最大化时被隐藏）：保留 renderedSessions 成员资格
// （驱逐豁免、无终端圆点），但 schedulePaneEmit 停止推送——避免全量快照流进
// 没有渲染的格子。切回可见时由 watch handler 补推一帧水合。
const hiddenPaneSessions = new Set<string>();
// Idle parked sessions are evicted by count and by retained history size:
// 6 typical (小) sessions stay warm for instant switching, while large
// image/tool-heavy sessions are capped so the utility process cannot retain
// hundreds of MB of base64 screenshots. Running sessions are never evicted.
const MAX_PARKED_SESSIONS = 6;
/**
 * IM 通道（2026-11-12，飞书长连接 P1）：流式增量合并间隔与每会话排队上限。
 * 卡片更新在网关侧另有 ≥1.5s / 20 次的节流，这里只决定 IPC 频率（700ms 一帧
 * 足够让人看到「在动」，又不会把主进程/卡片 API 打满）。
 */
const IM_DELTA_INTERVAL_MS = 700;
const IM_MAX_QUEUED_PROMPTS = 3;
/** Parked 会话文件大小总和上限（磁盘字节 ≈ 运行时消息体积的保守下界）。 */
const MAX_PARKED_HISTORY_BYTES = 96 * 1024 * 1024;

// Mirrors of the active record's todo state: the read-only task panel follows
// the session being viewed (no prompt injection — todo_write args are the only
// model-visible channel).
let todoStore: TodoStore | undefined;
let todos: Todo[] = [];
// 长期记忆镜像（面板治理视图，全量、不经工作区过滤）：跟随激活助手，
// 与 todo 镜像同模式；模型侧走会话创建时的索引快照注入（见 createSession）。
let memoryStore: MemoryStore | undefined;
let memoryTopics: MemoryEntry[] = [];
let resourceOperationBusy = false;
let sessionGeneration = 0;
/** 带 requestId 的新话题可由后续操作取消，取消通知绕过串行命令队列。 */
const sessionNewClaims = new SessionNewClaims();
const customProviderId = "chatanytime-openai-compatible";
let nativeSkills: SkillSummary[] = [];
let allKnownSkills: SkillSummary[] = [];
let discoveredSkills: DiscoveredSkill[] = [];
let nativeCommands: CommandSummary[] = [];
let discoveredCommands: DiscoveredCommand[] = [];
let mcpServers: McpServerSummary[] = [];
// 用量统计的按文件扫描缓存（utility 生命周期内存态；键 mtimeMs+size，
// 会话内容不变时零重扫，助手筛选切换只重聚合）。
const usageStatsCache = createUsageStatsCache();
// 会话摘要缓存 + 磁盘索引（见 session-summary-cache.ts）：内存缓存处理同一进程内的
// 重复扫描（热 13 ms），磁盘索引把「重启后第一轮全量重解析」也消掉（冷启动只剩
// readdir+stat）。索引是纯派生缓存，任何异常都退化为全量扫描，绝不影响列表。
let sessionSummaryCache: Map<string, CachedSessionSummary> | undefined;
const SESSION_INDEX_SAVE_INTERVAL_MS = 5000;
let sessionIndexSaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastSessionIndexSaveAt = 0;

function sessionIndexPath(): string {
  return join(getAgentDir(), "pidesktop-session-index.json");
}

function sessionSummaryCacheFor(): Map<string, CachedSessionSummary> {
  if (!sessionSummaryCache) sessionSummaryCache = loadSessionIndex(sessionIndexPath());
  return sessionSummaryCache;
}

/** 索引落盘：前缘节流（≥5 s 立即写，否则合并到窗口末），多轮刷新只写一次。 */
function scheduleSessionIndexSave(): void {
  if (sessionIndexSaveTimer) return;
  const elapsed = Date.now() - lastSessionIndexSaveAt;
  if (elapsed >= SESSION_INDEX_SAVE_INTERVAL_MS) {
    flushSessionIndex();
    return;
  }
  sessionIndexSaveTimer = setTimeout(() => {
    sessionIndexSaveTimer = undefined;
    flushSessionIndex();
  }, SESSION_INDEX_SAVE_INTERVAL_MS - elapsed);
}

function flushSessionIndex(): void {
  if (sessionIndexSaveTimer) {
    clearTimeout(sessionIndexSaveTimer);
    sessionIndexSaveTimer = undefined;
  }
  if (!sessionSummaryCache) return;
  lastSessionIndexSaveAt = Date.now();
  try {
    saveSessionIndex(sessionIndexPath(), sessionSummaryCache);
  } catch (error) {
    // 写索引失败不影响任何功能：下次启动退化为全量扫描。
    post({ type: "log", level: "warn", message: `会话索引写入失败：${errorText(error)}` });
  }
}
// Detached background processes left by bash executions (dev servers etc.),
// surfaced in the task panel. App-wide: processes outlive session switches.
const backgroundProcesses = new BackgroundProcessRegistry(() => emitState());
let lastBackgroundDiscoveryAt = 0;

// Streaming coalescer: high-frequency partial frames (message_update token
// batches, tool partial output) are throttled to 50ms (20fps) to avoid IPC
// storms. State transitions that change busy/status/executions flush
// immediately so the UI never lags on real lifecycle changes.
const STREAM_FLUSH_INTERVAL_MS = 50;
// 分屏格子（watched 非激活会话）的流式合帧间隔：后台格不是用户注视的主画面，
// 10fps 足够；全量快照过 IPC 的成本随历史长度增长，放宽一倍换一半流量。
// 生命周期转换仍立即 flush（与激活会话同节奏）。
const PANE_STREAM_FLUSH_INTERVAL_MS = 100;
let pendingFlushTimer: ReturnType<typeof setTimeout> | undefined;
let hasPendingFlush = false;

/**
 * 上一次已推送的分屏格子基线（逐会话，见 `snapshot-emit.ts`）：只保存数组引用/不可变
 * 浅拷贝，内存与 snapshot 同量级——用于把下一帧差分成 tail 补丁，而不是每帧重传整段历史。
 */
const lastPaneEmit = new Map<string, EmittedSnapshot<SessionPaneSnapshot>>();
/**
 * 激活会话的按会话基线（A→B→A 的 `state.resume.patch` 底座）：实现在 `snapshot-emit.ts`
 * （纯逻辑、可单测），这里只负责把决策出来的帧 post 出去。
 *
 * `revision` 是**跨会话共享**的全局发帧序号，仍然只有这一个递增源。
 */
const activeEmit: ActiveEmitter = createActiveEmitter();

/** 活跃会话：首帧/无基线发全量 state，同一会话继续流式发补丁，切回旧会话发定向增量。 */
function emitActiveSnapshot(): void {
  const frame = activeEmit.plan(snapshot());
  if (frame) post(frame);
}

function flushState(): void {
  pendingFlushTimer = undefined;
  hasPendingFlush = false;
  emitActiveSnapshot();
}

/**
 * Emit the runtime snapshot. Pass `true` for state-changing events that must
 * reach the renderer immediately (busy/status/tool lifecycle); pass `false`
 * for pure streaming accumulation that can safely batch to 20fps.
 */
function scheduleEmit(immediate: boolean): void {
  // 面板作品的数据源跟着同一批生命周期走：scheduleEmit 的调用点是这套运行时里
  // 「忙/闲、工具、状态变了」的唯一收敛处，在入口处顺手刷新一份轻量投影，
  // 比在每个调用点单独补一行可靠（漏一处就是面板永远不更新）。
  scheduleLiveEmit(immediate);
  if (immediate) {
    if (pendingFlushTimer) {
      clearTimeout(pendingFlushTimer);
      pendingFlushTimer = undefined;
    }
    hasPendingFlush = false;
    emitActiveSnapshot();
    return;
  }
  if (pendingFlushTimer) {
    hasPendingFlush = true;
    return;
  }
  hasPendingFlush = true;
  pendingFlushTimer = setTimeout(flushState, STREAM_FLUSH_INTERVAL_MS);
}

// —— 面板作品（kind="panel"）的状态投影 ——
//
// 与 `state` / `session.state` 的关键区别是**覆盖范围**：那两个只服务「激活会话」
// 与「watched 分屏格子」，parked 且无人 watch 的会话连 busy 都不推（见
// schedulePaneEmit 的提前返回）。而面板要看的恰恰是「后台还有谁在跑」，所以它
// 独立遍历 liveSessions，自己拼一份小载荷（不含消息正文与工具输出）。
// main 收到后缓存在内存里，面板窗口通过静态服务的虚拟端点轮询取走。

/** 面板投影的合帧间隔：它只驱动 main 的内存缓存，500ms 远快于人的感知。 */
const LIVE_FLUSH_INTERVAL_MS = 500;
let liveFlushTimer: ReturnType<typeof setTimeout> | undefined;

/** 所有 live 会话的执行状态投影（纯读；顺序：忙的在前，其余按开始时间倒序）。 */
function buildLiveSessions(): PanelSessionLive[] {
  const now = Date.now();
  const list: PanelSessionLive[] = [];
  for (const record of liveSessions.values()) {
    const sessionId = record.session.sessionId;
    const summary = currentSessions.find((item) => item.id === sessionId);
    const todos = record.todoStore.list().slice(0, PANEL_TODO_LIMIT);
    const executions = [...record.executions.values()];
    const live: PanelSessionLive = {
      sessionId,
      // 标题优先跟侧边栏一致（currentSessions 是同一份命名源），拿不到再退回
      // 会话文件里的名字，最后才是短 id——面板不应出现空标题。
      title: summary?.title || record.session.sessionManager.getSessionName() || `会话 ${sessionId.slice(0, 8)}`,
      workspace: record.workspace,
      busy: runActive(record),
      status: record.status,
      currentTools: executions
        .filter((execution) => execution.status === "running")
        .map((execution) => ({ id: execution.id, name: execution.name, startedAt: execution.startedAt })),
      todos,
      todoSummary: summarizeTodos(todos),
      updatedAt: now
    };
    if (record.runStatus) live.runStatus = record.runStatus;
    if (record.turnTiming?.startedAt) live.startedAt = record.turnTiming.startedAt;
    const last = executions
      .filter((execution) => execution.status !== "running")
      .sort((left, right) => (right.completedAt ?? 0) - (left.completedAt ?? 0))[0];
    if (last) {
      live.lastTool = { name: last.name, status: last.status };
      if (last.completedAt !== undefined) live.lastTool.completedAt = last.completedAt;
    }
    list.push(live);
  }
  return list.sort(
    (left, right) =>
      Number(right.busy) - Number(left.busy) ||
      (right.startedAt ?? right.updatedAt) - (left.startedAt ?? left.updatedAt) ||
      left.sessionId.localeCompare(right.sessionId)
  );
}

function flushLive(): void {
  liveFlushTimer = undefined;
  post({ type: "sessions.live", sessions: buildLiveSessions() });
}

/**
 * 推送 live 会话投影。`true` = 立即（会话出现/消失、todo 变更、生命周期转换），
 * `false` = 500ms 合帧（流式累积）；已有定时器时立即请求会先取消它再发。
 */
function scheduleLiveEmit(immediate: boolean): void {
  if (liveFlushTimer) {
    if (!immediate) return;
    clearTimeout(liveFlushTimer);
    liveFlushTimer = undefined;
  }
  if (immediate) {
    flushLive();
    return;
  }
  liveFlushTimer = setTimeout(flushLive, LIVE_FLUSH_INTERVAL_MS);
  // 面板投影是附加信息，绝不能因为一个待发定时器拖住 utility 的事件循环退出。
  if (typeof liveFlushTimer.unref === "function") liveFlushTimer.unref();
}

function post(message: RuntimeMessage): void {
  parentPort.postMessage(message);
}

/**
 * Codex 受监管子进程的 utility 侧句柄表。
 *
 * 进程由 main 拉起（见 index.ts 的 CodexProcessSupervisor）：这里只把 RPC 包装成
 * 「可写/可停/可收事件」的句柄，供 Codex App Server 客户端使用。`codex.process.*`
 * 消息在消息入口就消费掉（不进串行命令队列、也不转发渲染端）。
 */
const codexBridge = new CodexProcessBridge({ post });

/**
 * 读 settings 里的 Codex 配置（`settings.codex`，由 `codex.settings.save` 维护）。
 * 归一化与 main 的 migrateSettings 共用 shared/codex.ts 的同一份实现：这里再走一遍
 * `normalizeCodexCliConfig` 只是兜住「内存镜像被别处写坏」的自愈路径（幂等）。
 */
function readCodexCliConfig(): CodexCliConfig | undefined {
  return normalizeCodexCliConfig(settings?.codex);
}

/** Antigravity CLI（`agy acp`）受监管子进程的 utility 侧句柄表。 */
const antigravityBridge = new AntigravityProcessBridge({ post });

/** 读 settings 里的 Antigravity CLI 配置（`settings.antigravity`，由 `antigravity.settings.save` 维护）。 */
function readAntigravityCliConfig(): AntigravityCliConfig | undefined {
  return normalizeAntigravityCliConfig(settings?.antigravity);
}

/** Antigravity 本轮写入确认的逐轮序号（确保一张卡只覆盖一轮，不复用 allow-session）。 */
let antigravityApprovalSeq = 0;

// Browser automation RPC: the utility process asks the main process to drive
// the visible preview tabs (CDP lives there); results come back as
// browser-automation.result commands handled outside the serial command
// queue so tool executions are never blocked behind unrelated commands.
let browserRequestSequence = 0;
const BROWSER_RPC_TIMEOUT_MS = 120_000;
const BROWSER_HANDOFF_DEFAULT_TIMEOUT_MS = 300_000;
const BROWSER_HANDOFF_MAX_TIMEOUT_MS = 600_000;
const heldBrowserSessions = new Set<string>();
interface PendingBrowserRequest {
  sessionKey: string;
  timeoutMs: number;
  held: boolean;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (result: BrowserAutomationResult) => void;
  reject: (error: Error) => void;
  cleanupAbort?: () => void;
}
const pendingBrowserRequests = new Map<string, PendingBrowserRequest>();

function workspaceForBrowserSession(sessionKey: string): string | undefined {
  if (!sessionKey) return workspace || undefined;
  const baseKey = sessionKey.split(":")[0] ?? sessionKey;
  for (const record of liveSessions.values()) {
    if (record.session.sessionId === sessionKey || record.session.sessionId === baseKey) {
      return record.workspace || undefined;
    }
  }
  return workspace || undefined;
}

function armBrowserRequestTimer(requestId: string, entry: PendingBrowserRequest): void {
  if (entry.timer !== undefined) clearTimeout(entry.timer);
  entry.timer = undefined;
  if (entry.held) return;
  entry.timer = setTimeout(() => {
    const active = pendingBrowserRequests.get(requestId);
    if (!active) return;
    pendingBrowserRequests.delete(requestId);
    active.cleanupAbort?.();
    active.reject(new Error(`浏览器操作超时（${Math.round(active.timeoutMs / 1000)} 秒无响应），请重试`));
  }, entry.timeoutMs);
}

function setBrowserSessionHold(sessionKey: string, held: boolean): void {
  if (held) heldBrowserSessions.add(sessionKey);
  else heldBrowserSessions.delete(sessionKey);
  for (const [requestId, entry] of pendingBrowserRequests) {
    if (entry.sessionKey !== sessionKey) continue;
    entry.held = held;
    armBrowserRequestTimer(requestId, entry);
  }
}

function cancelPendingBrowserRequests(sessionKey: string, reason = "浏览器操作已中止"): void {
  heldBrowserSessions.delete(sessionKey);
  for (const [requestId, entry] of [...pendingBrowserRequests]) {
    if (entry.sessionKey !== sessionKey) continue;
    pendingBrowserRequests.delete(requestId);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.cleanupAbort?.();
    entry.reject(new Error(reason));
  }
}

function requestBrowserAutomation(sessionKey: string, request: BrowserAutomationRequest, background = false, explicitWorkspace?: string, signal?: AbortSignal): Promise<BrowserAutomationResult> {
  if (signal?.aborted) return Promise.reject(new Error("浏览器操作已中止"));
  const timeoutMs = request.op === "handoff"
    ? Math.max(BROWSER_RPC_TIMEOUT_MS, Math.min(BROWSER_HANDOFF_MAX_TIMEOUT_MS, Math.max(5_000, Math.round(request.timeoutMs ?? BROWSER_HANDOFF_DEFAULT_TIMEOUT_MS))) + 30_000)
    : BROWSER_RPC_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const requestId = `browser-rpc-${++browserRequestSequence}`;
    const entry: PendingBrowserRequest = {
      sessionKey,
      timeoutMs,
      held: heldBrowserSessions.has(sessionKey),
      resolve,
      reject
    };
    if (signal) {
      const onAbort = (): void => {
        const active = pendingBrowserRequests.get(requestId);
        if (!active) return;
        pendingBrowserRequests.delete(requestId);
        if (active.timer !== undefined) clearTimeout(active.timer);
        signal.removeEventListener("abort", onAbort);
        post({ type: "browser-automation.cancel-session", sessionKey });
        active.reject(new Error("浏览器操作已中止"));
      };
      entry.cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
    }
    pendingBrowserRequests.set(requestId, entry);
    armBrowserRequestTimer(requestId, entry);
    const resolvedWorkspace = explicitWorkspace || workspaceForBrowserSession(sessionKey);
    post({
      type: "browser-automation.request",
      requestId,
      sessionKey,
      request,
      ...(background ? { background: true } : {}),
      ...(resolvedWorkspace ? { workspace: resolvedWorkspace } : {})
    });
  });
}

function resolveBrowserAutomation(requestId: string, result: BrowserAutomationResult): void {
  const pending = pendingBrowserRequests.get(requestId);
  if (!pending) return;
  pendingBrowserRequests.delete(requestId);
  if (pending.timer !== undefined) clearTimeout(pending.timer);
  pending.cleanupAbort?.();
  pending.resolve(result);
}

// SSH RPC（ssh-automation.request / .result）：与 browser RPC 同旁路语义——
// 工具 execute 内 await，绝不能排在串行命令队列后面。ssh_exec 的等待由
// 工具内 timeoutSeconds 控制（短于这里的外层 120s 兜底）。
let sshRequestSequence = 0;
const SSH_RPC_TIMEOUT_MS = 120_000;
const pendingSshRequests = new Map<string, { resolve: (result: SshAutomationResult) => void; timer: ReturnType<typeof setTimeout> }>();

function requestSshAutomation(sessionKey: string, request: SshAutomationRequest, timeoutMs?: number): Promise<SshAutomationResult> {
  return new Promise((resolve, reject) => {
    const requestId = `ssh-rpc-${++sshRequestSequence}`;
    // 外层兜底超时必须**严于**主进程的传输超时：否则 500MB 传输会先被外层掐断，
    // 而主进程仍在跑——工具报了错、文件却还在写，是最糟的组合。
    const outerTimeoutMs = timeoutMs === undefined ? SSH_RPC_TIMEOUT_MS : timeoutMs + 30_000;
    const timer = setTimeout(() => {
      pendingSshRequests.delete(requestId);
      reject(new Error(`SSH 操作超时（${Math.round(outerTimeoutMs / 1000)} 秒无响应），请重试`));
    }, outerTimeoutMs);
    pendingSshRequests.set(requestId, { resolve, timer });
    post({ type: "ssh-automation.request", requestId, sessionKey, request });
  });
}

function resolveSshAutomation(requestId: string, result: SshAutomationResult): void {
  const pending = pendingSshRequests.get(requestId);
  if (!pending) return;
  pendingSshRequests.delete(requestId);
  clearTimeout(pending.timer);
  pending.resolve(result);
}

// Design export thumbnail RPC (design-snapshot.request / .result): same
// bypass-the-command-queue semantics — the design_export tool execution awaits
// this directly and must not stall behind unrelated serialized commands.
let designSnapshotSequence = 0;
const DESIGN_SNAPSHOT_RPC_TIMEOUT_MS = 60_000;
const pendingDesignSnapshotRequests = new Map<string, { resolve: (result: DesignSnapshotResult) => void; timer: ReturnType<typeof setTimeout> }>();

function requestDesignSnapshot(request: DesignSnapshotRequest): Promise<DesignSnapshotResult> {
  return new Promise((resolve, reject) => {
    const requestId = `design-snapshot-rpc-${++designSnapshotSequence}`;
    const timer = setTimeout(() => {
      pendingDesignSnapshotRequests.delete(requestId);
      reject(new Error("缩略图生成超时（60 秒无响应）"));
    }, DESIGN_SNAPSHOT_RPC_TIMEOUT_MS);
    pendingDesignSnapshotRequests.set(requestId, { resolve, timer });
    post({ type: "design-snapshot.request", requestId, request });
  });
}

function resolveDesignSnapshot(requestId: string, result: DesignSnapshotResult): void {
  const pending = pendingDesignSnapshotRequests.get(requestId);
  if (!pending) return;
  pendingDesignSnapshotRequests.delete(requestId);
  clearTimeout(pending.timer);
  pending.resolve(result);
}

/**
 * 工作流节点待决权限 requestId → runId。broker 不暴露待决列表，所以在发帧回调里
 * 成对登记/摘除：运行摘要的 pendingPermissionIds 与「一键定位」都靠它，且永远不会
 * 出现已处理却仍挂着的幽灵 id（resolve / 超时 / 精确取消都走 dismiss）。
 */
/** 成员的可选权限上限（缺省 = 不设上限，沿用原会话访问策略）。 */
function memberAccessModeCap(record: SessionRuntimeRecord, memberId: string): AccessMode | undefined {
  return record.teamRuntime?.memberAccessModeCap(memberId);
}

/**
 * 团队成员等审批的兜底超时（10 分钟，与 IM 审批同口径）：无人值守时成员不能把整个
 * 回合永久挂在权限卡上；超时按 deny 收场，并把卡点回报给 Lead。
 */
const TEAM_PERMISSION_TIMEOUT_MS = 10 * 60 * 1000;
/** Codex 本轮写入确认的逐轮序号（让每张卡只覆盖一轮，见 requestRoundApproval）。 */
let codexApprovalSeq = 0;
const permissionBroker = new PermissionBroker(
  (request) => {
    post({ type: "permission", request });
  },
  // resolve / 超时 / 精确取消都经这里收场：登记与摘除严格成对，摘要里不会留幽灵 id。
  (id) => {
    post({ type: "permission.dismiss", id });
  }
);
const questionBroker = new runtimeQuestionTool.QuestionBroker(
  (request) => post({ type: "question", request }),
  (id) => post({ type: "question.dismiss", id })
);
// MCP → Pi 内置扩展迁移（2026-10-15）：连接/OAuth/工具注册全部在 Pi 的
// createMcpExtension 里，本进程只持有：登录中的服务器集合（authState=pending）、
// 供状态板解析的 notify 回调、以及**按会话**的桥接控制柄（存在 record 上——
// 全局单例会在销毁别的会话时误操作活跃会话的注册）。
// 打开浏览器经 main 进程 shell.openExternal（open-external 上行消息）。
let mcpAuthPending = new Set<string>();
/** /mcp 状态板的最近一次解析结果（refreshMcpCatalog 维护，目录合成用）。 */
let mcpParsedState = new Map<string, runtimeMcp.ParsedMcpServerState>();
/** 解析状态文本的回调也供日志面呈现（登录结果/启动问题汇报都在 notify 里）。
 * **状态板解析必须在这里做**：/mcp 命令的 notify 出的是会话绑定的 uiContext
 * （mcpUiContext → 本函数），在调用处另造一个 ctx 是收不到消息的。 */
function handleMcpNotify(message: string, type: "info" | "warning" | "error"): void {
  post({ type: "log", level: type === "error" ? "warn" : "info", message: `MCP：${message}` });
  // 登录结果驱动 authPending 集合（面板 authState 的 pending↔落定转换）。
  const signedIn = /Signed in to MCP server "(.+)"/u.exec(message);
  if (signedIn?.[1]) mcpAuthPending.delete(signedIn[1]);
  const failed = /Sign-in to MCP server "(.+)" failed/u.exec(message);
  if (failed?.[1]) mcpAuthPending.delete(failed[1]);
  if (/Sign-in cancelled/u.test(message)) mcpAuthPending.clear();
  // 状态板文本（多行、每行一台服务器）→ 解析连接态并重推目录。
  const parsed = runtimeMcp.parseMcpStatusText(message);
  if (parsed.size > 0) {
    for (const [name, state] of parsed) {
      const previous = mcpParsedState.get(name);
      if (!previous || previous.state !== state.state || previous.toolCount !== state.toolCount || previous.error !== state.error) {
        mcpParsedState.set(name, state);
      }
    }
  }
  // 登录完成/失败、状态板、启动问题汇报都重推一次目录（幂等，面板拿最新态）。
  rebuildMcpSummariesFromConfig();
  emitResourceCatalog();
}
const mcpUiContext = buildMcpUiContext({ onNotify: handleMcpNotify });

function skillPaths(targetWorkspace: string | undefined = workspace): ReturnType<typeof runtimeSkills.skillPathsFor> {
  const match = resolveWorkspaceGroupContext(targetWorkspace);
  return runtimeSkills.skillPathsFor(
    targetWorkspace,
    getAgentDir(),
    bundledSkillsDir,
    match
      ? {
          id: match.group.id,
          name: match.group.name,
          dir: workspaceGroupSkillsDir(getAgentDir(), match.group.id),
          isGroupHome: match.isGroupHome
        }
      : undefined
  );
}

/** 自定义命令三作用域目录：项目 <workspace>/.pidesktop-commands、分组 <agentDir>/pidesktop-groups/<id>/.pidesktop-commands、全局 <agentDir>/pidesktop-commands。 */
function commandPaths(targetWorkspace: string | undefined = workspace): { globalDir: string; groupDir?: string; projectDir?: string } {
  const match = resolveWorkspaceGroupContext(targetWorkspace);
  return {
    globalDir: join(getAgentDir(), "pidesktop-commands"),
    ...(match ? { groupDir: workspaceGroupCommandsDir(getAgentDir(), match.group.id) } : {}),
    ...(targetWorkspace && !match?.isGroupHome ? { projectDir: resolve(targetWorkspace, ".pidesktop-commands") } : {})
  };
}

/** Scan custom command dirs and refresh the published CommandSummary catalog（按目标工作区）。 */
function syncCommands(targetWorkspace: string | undefined = workspace): void {
  const resources = workspaceResources.load(targetWorkspace);
  discoveredCommands = resources.discoveredCommands;
  nativeCommands = resources.commands;
}

/** 已知工作区列表（助手绑定目录、分组工作区、最近工作区、总控路由、自动化任务），用于汇总跨项目 Skill。 */
function knownSkillWorkspaces(): (string | undefined)[] {
  return [
    ...Object.values(settings?.agentWorkspaces ?? {}),
    ...workspaceGroups.flatMap((group) => group.workspaces),
    ...(settings?.personal?.routes ?? []).map((route) => route.workspace),
    ...recentWorkspaces.map((item) => item.path),
    ...automationTasks.map((task) => task.workspace)
  ];
}

/** 按 id 在当前工作区与跨已知工作区 Skill 中定位目标（供查看/打开目录/复制/删除）。 */
function findKnownSkillById(id: string): SkillSummary | undefined {
  return nativeSkills.find((item) => item.id === id) ?? allKnownSkills.find((item) => item.id === id);
}

/** Scan skill dirs and refresh the published SkillSummary catalog（按目标工作区）。 */
function syncSkills(targetWorkspace: string | undefined = workspace): void {
  const resources = workspaceResources.load(targetWorkspace);
  discoveredSkills = resources.discoveredSkills;
  nativeSkills = resources.skills;
  const extraGroups = workspaceGroups.map((group) => ({
    id: group.id,
    name: group.name,
    skillsDir: workspaceGroupSkillsDir(getAgentDir(), group.id),
    load: () => runtimeSkills.scanSkills(
      runtimeSkills.skillPathsFor(undefined, getAgentDir(), bundledSkillsDir, {
        id: group.id,
        name: group.name,
        dir: workspaceGroupSkillsDir(getAgentDir(), group.id),
        isGroupHome: true
      })
    ).summaries
  }));
  allKnownSkills = runtimeSkills.collectAllKnownSkills(
    nativeSkills,
    targetWorkspace,
    knownSkillWorkspaces(),
    (ws) => workspaceResources.load(ws).skills,
    undefined,
    extraGroups
  );
}

/**
 * 团队工具的惰性服务代理：工具定义在 createAgentSession 之前就要进 customTools，
 * 而 TeamRuntime 需要 Lead 的 AgentSession 才能构造。运行时在记录装配后回填，
 * 真正 execute 时必然已就绪；未就绪直接报错，不静默降级。
 */
function buildTeamTools(teamRef: { runtime?: TeamRuntime }): ToolDefinition[] {
  const get = (): TeamRuntime => {
    if (!teamRef.runtime) throw new Error("团队运行时尚未就绪");
    return teamRef.runtime;
  };
  const service: TeamService = {
    spawn: (membership, params, signal) => get().spawn(membership, params, signal),
    send: (membership, target, text, signal, taskId) => get().send(membership, target, text, signal, taskId),
    list: (membership) => get().list(membership),
    readReport: (membership, memberName) => get().readReport(membership, memberName),
    wait: (membership, timeoutMs, signal, options) => get().wait(membership, timeoutMs, signal, options),
    interrupt: (membership, target) => get().interrupt(membership, target),
    createTask: (membership, input) => get().createTask(membership, input),
    listTasks: (membership, filter) => get().listTasks(membership, filter),
    getTask: (membership, taskId) => get().getTask(membership, taskId),
    updateTask: (membership, mutation) => get().updateTask(membership, mutation),
    backends: () => get().backends(),
    snapshot: () => get().snapshot(),
    hasRunningMembers: () => get().hasRunningMembers(),
    stopAll: () => get().stopAll(),
    wakeForUserInput: () => get().wakeForUserInput(),
    dispose: () => get().dispose()
  };
  return createTeamTools(service, { role: "lead", name: "lead" });
}

/**
 * Build the subagent delegation customTools for one session. All context comes
 * from the record (workspace/agent/model captured at creation), so parked
 * background sessions keep delegating against their own configuration. The
 * child flag disables nesting (delegations cannot spawn further delegations).
 * 工具始终注册（注册≠激活的纪律，也让会话内前缀字节稳定），定义清单在 execute
 * 时经 getSubagentCatalog 实读：定义为空时调用只会拿到一条明确的报错。
 */
function buildSubagentTools(
  record: Pick<SessionRuntimeRecord, "workspace" | "agent" | "permissionDeps" | "unattended">,
  sessionId: string | undefined,
  model: { provider: string; id: string } | undefined,
  isDelegationChild: boolean,
  getSession?: () => AgentSession | undefined
): ToolDefinition[] {
  if (!modelRuntime) return [];
  const ctx: SubagentContext = {
    modelRuntime,
    workspace: record.workspace,
    agentDir: getAgentDir(),
    agent: record.agent,
    // 实时 getter：会话中途切模型 / 切思考等级 / 切访问模式，或 parked 后台会话触发委派时，
    // 都读该会话自身的最新状态，不再沿用创建会话时按值冻结的旧快照。
    get thinkingLevel() {
      return getSession?.()?.thinkingLevel ?? thinkingLevel;
    },
    get accessMode() {
      return record.permissionDeps ? record.permissionDeps.accessMode() : accessMode;
    },
    get model() {
      const live = getSession?.()?.model;
      return live ? { provider: live.provider, id: live.id } : (model ?? { provider: "", id: "" });
    },
    // 读器而非快照：refreshSubagents() 会换掉模块级数组引用，旧会话必须总能看到
    // 最新定义（否则设置页新增子智能体后，已打开的会话引用不到）。
    getSubagentCatalog: () => workspaceResources.load(record.workspace).subagents,
    // 运行时与设置页模型下拉同口径：被取消勾选的模型不再用于委派。
    isModelEnabled: (providerId, modelId) => isModelEnabled(providerId, modelId, settings?.providers),
    // 子代理与主会话同口径：目录模型交给子代理前套上 token-limit 覆盖。
    transformModel: (candidate) => applyModelOverrides(candidate),
    getCompactionSettings: () => settings?.compaction,
    parentSessionId: sessionId,
    requestPermission: (toolName, args, toolCallId) => runtimePermissions.requestPermission(record.permissionDeps, toolName, args, toolCallId, "subagent"),
    // 子代理写操作快照进父会话的 checkpoints/<parentSessionId>.jsonl（按 delegate_agent 调用 id 归档），
    // 让父回复产物面板的单文件一键回滚同样保护子代理改动。
    checkpoint: {
      workspace: () => record.workspace,
      sessionId: () => getSession?.()?.sessionId ?? sessionId ?? "",
      agentSessionRoot: () => join(getAgentDir(), "chatanytime-sessions", record.agent.id),
      enabled: () => settings?.checkpoint?.enabled !== false,
      warn: (message) => void post({ type: "log", level: "warn", message })
    },
    // 浏览器能力构建器（定义 browserTools=true 时子代理才能用 browser_*）：与主会话
    // 同一控制器与串行锁；sessionKey 用父会话 id——权限弹卡、浏览器横幅与下载部
    // 归属到用户正在看的会话；总闸/工作区/截图目录与父会话完全同源。
    buildBrowserTools: () => runtimeBrowser.buildBrowserTools({
      request: (op, signal) => requestBrowserAutomation(sessionId ?? "", op, Boolean(record.unattended), undefined, signal),
      enabled: () => settings?.browser?.enabled !== false,
      workspace: () => record.workspace || undefined,
      resolveUploadFiles: (files) => Promise.resolve(resolveWorkspaceUploadFiles(record.workspace, files)),
      saveScreenshot: (data, mimeType) => saveBrowserScreenshot(record.workspace, data, mimeType)
    }),
    // 单次子智能体委派走 Codex CLI：复用受监管进程桥、逐轮访问模式、沙箱隔离校验与共享权限卡。
    runCodexDelegation: (input) => runCodexDelegation({
      goal: input.goal,
      role: input.role,
      subagentDef: input.subagentDef,
      workspace: record.workspace,
      agentDir: getAgentDir(),
      agentId: record.agent.id,
      ...(input.modelOverride ? { modelOverride: input.modelOverride } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onUpdate ? { onUpdate: input.onUpdate } : {}),
      readConfig: readCodexCliConfig,
      readAccessMode: () => (record.permissionDeps ? record.permissionDeps.accessMode() : accessMode),
      startProcess: (options) => codexBridge.start(options),
      requestRoundApproval: async (summary) => {
        codexApprovalSeq += 1;
        const decision = await permissionBroker.request({
          accessMode: "ask",
          toolName: `codex_delegation_${codexApprovalSeq}`,
          summary,
          args: { subagent: input.subagentDef.name, workspace: record.workspace },
          risk: "write",
          principal: {
            kind: "subagent",
            sessionId: sessionId ?? "",
            ...(sessionId ? { parentSessionId: sessionId } : {}),
            agentId: record.agent.id
          },
          timeoutMs: TEAM_PERMISSION_TIMEOUT_MS
        });
        return !isPermissionDenied(decision);
      }
    }),
    // 单次子智能体委派走 Antigravity CLI：复用受监管进程桥、逐轮访问模式与共享权限卡。
    runAntigravityDelegation: (input) => runAntigravityDelegation({
      goal: input.goal,
      role: input.role,
      subagentDef: input.subagentDef,
      workspace: record.workspace,
      agentDir: getAgentDir(),
      agentId: record.agent.id,
      ...(input.modelOverride ? { modelOverride: input.modelOverride } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onUpdate ? { onUpdate: input.onUpdate } : {}),
      readConfig: readAntigravityCliConfig,
      readAccessMode: () => (record.permissionDeps ? record.permissionDeps.accessMode() : accessMode),
      startProcess: (options) => antigravityBridge.start(options),
      requestRoundApproval: async (summary) => {
        antigravityApprovalSeq += 1;
        const decision = await permissionBroker.request({
          accessMode: "ask",
          toolName: `antigravity_delegation_${antigravityApprovalSeq}`,
          summary,
          args: { subagent: input.subagentDef.name, workspace: record.workspace },
          risk: "write",
          principal: {
            kind: "subagent",
            sessionId: sessionId ?? "",
            ...(sessionId ? { parentSessionId: sessionId } : {}),
            agentId: record.agent.id
          },
          timeoutMs: TEAM_PERMISSION_TIMEOUT_MS
        });
        return !isPermissionDenied(decision);
      }
    }),
    isDelegationChild
  };
  return createSubagentTools(ctx);
}

/** 多作用域 MCP 配置文件路径；targetWorkspace 缺省为当前工作区（会话内路径用 record.workspace）。 */
function mcpConfigPaths(targetWorkspace: string | undefined = workspace): { project?: string; group?: string; global: string } {
  const match = resolveWorkspaceGroupContext(targetWorkspace);
  const groupPath = match ? workspaceGroupMcpPath(getAgentDir(), match.group.id) : undefined;
  const base = runtimeMcp.mcpConfigPathsFor(targetWorkspace, getAgentDir(), groupPath);
  return match?.isGroupHome ? { ...(base.group ? { group: base.group } : {}), global: base.global } : base;
}

/** 钩子配置三作用域：项目 <workspace>/.pidesktop-hooks.json、分组 <agentDir>/pidesktop-groups/<id>/.pidesktop-hooks.json、全局 <agentDir>/pidesktop-hooks.json。 */
function hooksConfigPaths(targetWorkspace: string | undefined = workspace): { project?: string; group?: string; global: string } {
  const match = resolveWorkspaceGroupContext(targetWorkspace);
  return {
    ...(targetWorkspace && !match?.isGroupHome ? { project: join(targetWorkspace, ".pidesktop-hooks.json") } : {}),
    ...(match ? { group: workspaceGroupHooksPath(getAgentDir(), match.group.id) } : {}),
    global: join(getAgentDir(), "pidesktop-hooks.json")
  };
}

function hooksTrustPath(): string {
  return join(getAgentDir(), "pidesktop-hook-trust.json");
}

/**
 * 双作用域合并后的钩子规则缓存。事件 handler 触发时读取（runtime-hooks 的
 * rules getter），因此这里的刷新即“热更新”——规则增删改不需要重建会话。
 */
let hooksRules: ConfiguredHook[] = [];
let hookTrustData: HookTrustData = { version: 1, workspaces: {}, writable: true };

function refreshHooksConfig(targetWorkspace: string | undefined = workspace): void {
  hooksRules = workspaceResources.load(targetWorkspace).hooks;
  hookTrustData = readHookTrust(hooksTrustPath());
}

/**
 * 钩子上下文里的会话标题（{sessionTitle} 占位符）：侧边栏标题 → 会话文件里的名字
 * （session_info 的 name）→ 短 id（解析规则与来龙去脉见 hooks-session-title.ts）。
 * 会话文件里的名字这一档不可省：跨角色 / 后台自动化会话不在当前 Agent 的会话
 * 目录里，侧边栏查不到，只查侧边栏就会把通知正文写成裸 UUID。
 */
function hookSessionTitle(sessionId: string, sessionName: () => string | undefined): string {
  return resolveHookSessionTitle({
    sessionId,
    sidebarTitle: currentSessions.find((item) => item.id === sessionId)?.title,
    sessionName: sessionName()
  });
}

/**
 * 钩子扩展的依赖装配。会话创建（第三个内联扩展）与 session_end（销毁前）共用，
 * 区别只在上下文取值：前者跟会话生成器的闭包，后者跟将被销毁的记录。
 */
function hooksDepsFor(refs: {
  workspace: () => string;
  agentName: () => string;
  sessionId: () => string;
  sessionTitle: () => string;
  suppressNotify?: (context: runtimeHooks.HookContext) => string | undefined;
}): runtimeHooks.HooksExtensionDeps {
  return {
    rules: () => workspaceResources.load(refs.workspace()).hooks,
    enabled: () => settings?.hooks?.enabled !== false,
    workspace: refs.workspace,
    agentName: refs.agentName,
    sessionId: refs.sessionId,
    sessionTitle: refs.sessionTitle,
    // 通知免打扰：该会话当前是否正被渲染（激活或分屏格子）——可见时主进程在窗口
    // 聚焦的情况下抑制系统通知。
    isSessionRendered: (sessionId) => Boolean(sessionId && (sessionId === activeRuntime?.session.sessionId || renderedSessions.has(sessionId))),
    ...(refs.suppressNotify ? { suppressNotify: refs.suppressNotify } : {}),
    trust: (entry) => evaluateHookTrust({ scope: entry.scope, workspace: refs.workspace(), rule: entry.rule, data: hookTrustData }) === "trusted",
    post
  };
}

function hookSummaries(targetWorkspace: string | undefined = workspace): HookSummary[] {
  return workspaceResources.load(targetWorkspace).hooks.map(({ name, rule, scope }) => ({
    name,
    event: rule.event,
    ...(rule.matcher ? { matcher: rule.matcher } : {}),
    actionKind: rule.action.kind,
    action: rule.action,
    actionPreview: hookActionPreview(rule.action),
    blocking: rule.action.kind === "block" || (rule.action.kind === "command" && rule.action.blocking === true),
    scope,
    ...(scope === "project" ? { trust: evaluateHookTrust({ scope, workspace: targetWorkspace, rule, data: hookTrustData }) === "trusted" ? "trusted" as const : "pending" as const } : {}),
    enabled: rule.disabled !== true
  }));
}

/** 双作用域合并后的自定义子智能体定义缓存（delegate_agent 引用 + 渲染端列表）。
 * 三档：内置（随安装包分发，只读）→ 用户全局 → 项目，同名后者覆盖前者。 */
let subagentCatalog: SubagentDefinition[] = [];

function refreshSubagents(targetWorkspace: string | undefined = workspace): void {
  subagentCatalog = workspaceResources.load(targetWorkspace).subagents;
}

/** 读多作用域配置并合成资源目录里的 MCP 摘要（无网络：连接态由 refreshMcpCatalog 异步补齐）。 */
function rebuildMcpSummariesFromConfig(): void {
  const { project, group, global } = mcpConfigPaths();
  const configured = readConfiguredMcpServers(project, global, group);
  mcpServers = runtimeMcp.buildMcpSummaries({
    configured,
    parsed: mcpParsedState,
    authPending: mcpAuthPending,
    // 「已授权」以 Pi 凭据文件里的 tokens 为准（只读、容错）：仅凭连接成功不算授权，
    // 否则非 OAuth 服务器（只带 X-API-Key 这类头）也会被显示成「清除凭据」。
    authorized: runtimeMcp.authorizedMcpServers(runtimeMcp.readMcpAuthFile(getAgentDir()), configured),
    // 工具清单来自会话注册表（Pi 的 MCP 扩展注册后才有；没连接时为空）。
    // 取活动会话，没活动会话时退到任一 live 会话——同一配置的前缀名相同，
    // parked 会话的注册表同样是可用的快照。
    tools: mcpToolsFromRegistry(activeRuntime ?? [...liveSessions.values()][0])
  });
}

/** 把某个会话工具注册表里的 MCP 工具按服务器分组（无会话时返回空表）。 */
function mcpToolsFromRegistry(record: SessionRuntimeRecord | undefined): Map<string, McpToolSummary[]> {
  if (!record) return new Map();
  try {
    return runtimeMcp.groupMcpToolsByServer(record.session.getAllTools(), new Set(record.session.getActiveToolNames()));
  } catch (error) {
    // 注册表读取失败不能拖垮目录刷新（面板退化成「没有工具清单」）。
    post({ type: "log", level: "warn", message: `读取 MCP 工具清单失败：${errorText(error)}` });
    return new Map();
  }
}

/**
 * 监听双作用域 MCP 配置目录：手动编辑 `.mcp.json` / `mcp.json` 以前必须重建会话
 * 才生效（没有任何命令触发重读）。这里按文件名过滤 + 400ms 防抖，变更后走桥接的
 * `resync()` 增量对齐（新增注册 / 删除注销 / 同名但翻译后配置变了才重连，避免无关
 * 写入把连接全掐一遍），再把活动集与前缀成本重算一遍。
 * 监听失败（权限/平台差异）不阻断会话，退回「改完重启」的旧行为。
 */
function watchMcpConfigFiles(record: SessionRuntimeRecord): void {
  record.mcpConfigWatcher?.();
  // 用会话自己的工作区（workspaceOverride 的后台会话/切换工作区后的 parked 会话
  // 不能去读别的会话的项目配置）。
  const { project, group, global } = mcpConfigPaths(record.workspace);
  const targets = new Map<string, Set<string>>();
  for (const file of [project, group, global]) {
    if (!file) continue;
    const dir = dirname(file);
    if (!existsSync(dir)) continue;
    const names = targets.get(dir) ?? new Set<string>();
    names.add(basename(file));
    targets.set(dir, names);
  }
  const cleanups: (() => void)[] = [];
  let timer: NodeJS.Timeout | undefined;
  const fire = (): void => {
    timer = undefined;
    try {
      if (!record.mcpBridgeControl?.resync()) return;
      applyToolSetChange(record);
      void refreshMcpCatalog();
    } catch (error) {
      post({ type: "log", level: "warn", message: `MCP 配置热重载失败：${errorText(error)}` });
    }
  };
  for (const [dir, names] of targets) {
    try {
      const watcher = watch(dir, (_event, filename) => {
        // filename 可能为 null（平台差异）：按命中处理，宁多重载一次也不漏。
        if (filename && !names.has(String(filename))) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(fire, 400);
      });
      watcher.on("error", (error) => {
        // 被监听目录被删除/重建后 watcher 会哑掉（直到会话重建）：至少留痕，
        // 不让「改配置不生效」变成无从排查的静默失效。
        post({ type: "log", level: "warn", message: `MCP 配置监听异常（${dir}）：${errorText(error)}` });
      });
      cleanups.push(() => watcher.close());
    } catch {
      // 监听失败不影响会话（退回「改配置需重启」的旧行为）。
    }
  }
  record.mcpConfigWatcher = () => {
    if (timer) clearTimeout(timer);
    for (const close of cleanups) {
      try {
        close();
      } catch {
        // 关闭失败不阻断销毁
      }
    }
  };
}

/**
 * 向活跃会话发一条 `/mcp`：命令的状态板文本经会话绑定的 uiContext →
 * handleMcpNotify 解析并重推目录（这里不自己捕获 notify——调用处另造 ctx 收不到
 * 消息，2026-10-15 踩过）。
 *
 * **只有装了 MCP 扩展（有 `/mcp` 命令）的会话才会被注入**：对没有该命令的会话，
 * `prompt("/mcp")` 是一条普通用户消息（写 JSONL + 跑模型回合）。准入与节流见
 * mcp-status-refresh.ts；不满足时退回「按配置重建摘要 + 重推目录」，面板语义一致。
 */
async function refreshMcpCatalog(): Promise<void> {
  const record = activeRuntime;
  // 只有「会话真的把 /mcp 当扩展命令」时才注入：否则这是一条真实用户消息
  // （写 JSONL + 跑模型回合），IM 绑定的会话还会把这一轮镜像到手机——现场表现
  // 就是「一条命令不停从飞书重复进来」。准入与节流见 mcp-status-refresh.ts。
  const allowed = record
    ? shouldInjectMcpStatusPrompt({
        commandsAvailable: Boolean(record.mcpBridgeControl),
        imBound: Boolean(record.im),
        busy: runActive(record)
      }) && mcpStatusRefreshThrottle.take(record.session.sessionId)
    : false;
  if (!record || !allowed) {
    rebuildMcpSummariesFromConfig();
    emitResourceCatalog();
    return;
  }
  try {
    await record.session.prompt("/mcp", { preflightResult: () => {} });
  } catch (error) {
    // 会话正忙/已处置时静默降级：面板保留上一次的保守态（配置投影）。
    post({ type: "log", level: "warn", message: `MCP 状态刷新失败：${errorText(error)}` });
    rebuildMcpSummariesFromConfig();
    emitResourceCatalog();
  }
}

function buildPersonalRuntimeStatus(): PersonalRuntimeStatus | undefined {
  if (!personalReliability) return undefined;
  const base = personalReliability.getStatus();
  const snap = automationScheduler?.snapshot();
  const activeTaskIds = new Set((snap?.active ?? []).map((entry) => entry.task.id));
  const queuedTaskIds = new Set((snap?.queued ?? []).map((entry) => entry.task.id));
  const activeBatches = personalReliability.buildBatchSummaries({ activeTaskIds, queuedTaskIds });
  return {
    ...base,
    ...(activeBatches.length > 0 ? { activeBatches } : {})
  };
}

function emitResourceCatalog(): void {
  const personalStatus = buildPersonalRuntimeStatus();
  post({
    type: "resources",
    resources: buildResourceCatalog({ skills: nativeSkills, allSkills: allKnownSkills, commands: nativeCommands, mcpServers, todos, calendarTodos: getCalendarTodoStore().list(), memory: memoryTopics, subagents: subagentCatalog, hooks: hookSummaries(activeRuntime?.workspace ?? workspace), hooksEnabled: settings?.hooks?.enabled !== false, automation: automationTasks, automationRuns, automationConfig, automationQueue: buildAutomationQueueState(), ...(personalStatus ? { personalStatus } : {}), gallery: visibleGalleryApps() })
  });
}

function emitPersonalStatus(): void {
  const statusPayload = buildPersonalRuntimeStatus();
  if (!statusPayload) return;
  post({ type: "personal.status", status: statusPayload });
}

function emitTodos(): void {
  post({ type: "todos", todos });
  // todo 变化也是一个执行维度的变化：面板投影跟着立刻刷新（per-session todoStore
  // 的 onChanged 都指到 refreshTodos，所以这里一处就够）。
  scheduleLiveEmit(true);
}

/** Reload todos from the store and broadcast to the renderer. */
function refreshTodos(): void {
  if (todoStore) todos = todoStore.list();
  emitTodos();
  emitResourceCatalog();
  if (automationRunSessions.size > 0) scheduleAutomationQueueEmit();
}

function emitMemory(): void {
  post({ type: "memory", memory: memoryTopics });
}

/** Reload memory entries from the active stores and broadcast to the renderer. */
function refreshMemory(): void {
  if (activeRuntime) {
    memoryTopics = recordMemoryEntries(activeRuntime);
  } else if (memoryStore) {
    memoryTopics = memoryStore.list();
  }
  emitMemory();
  emitResourceCatalog();
}

/** 激活会话的多库条目：项目库 → 分组库 → 助手库。 */
function recordMemoryEntries(record: SessionRuntimeRecord): MemoryEntry[] {
  const projectEntries = record.workspaceMemoryStore?.list() ?? [];
  const groupEntries = record.groupMemoryStore?.list() ?? [];
  const agentEntries = record.memoryStore.list();
  return [...projectEntries, ...groupEntries, ...agentEntries];
}

/**
 * 激活会话的「模型实际看到的索引」文本：
 * - 未分组单仓：项目 1,400 + 助手 600；
 * - 归属分组单仓：项目 1,000 + 分组 800 + 助手 600；
 * - 分组级会话：分组 1,400 + 助手 600。
 */
function activeMemoryIndexMarkdown(): string {
  if (!activeRuntime) return memoryStore ? memoryStore.snapshotMarkdown(MEMORY_SNAPSHOT_BUDGET_CHARS) : "";
  const hasGroup = Boolean(activeRuntime.groupMemoryStore);
  const projectBudget = hasGroup ? MEMORY_SNAPSHOT_GROUPED_PROJECT_CHARS : MEMORY_SNAPSHOT_PROJECT_CHARS;
  const groupBudget = activeRuntime.isGroupHome ? MEMORY_SNAPSHOT_GROUP_HOME_CHARS : MEMORY_SNAPSHOT_GROUP_CHARS;
  const project = activeRuntime.workspaceMemoryStore?.snapshotMarkdown(projectBudget) ?? "";
  const group = activeRuntime.groupMemoryStore?.snapshotMarkdown(groupBudget) ?? "";
  const agent = activeRuntime.memoryStore.snapshotMarkdown(MEMORY_SNAPSHOT_AGENT_CHARS);
  return [project, group, agent].filter((part) => part.trim()).join("\n\n");
}

/** 助手库、工作区项目库与分组库进程级缓存：同进程复用同步 SQLite 连接，项目库按有界 LRU 淘汰防句柄泄露。 */
const agentMemoryStores = new Map<string, MemoryStore>();
const workspaceMemoryStores = new Map<string, MemoryStore>();
const groupMemoryStores = new Map<string, MemoryStore>();
const MAX_WORKSPACE_MEMORY_STORES = 8;
const PROJECT_ROW_PREFIX = "project:";
const GROUP_ROW_PREFIX = "group:";
let legacyPersonalHomeMemoryChecked = false;

/**
 * 一次性平滑迁移早期误落入 `personal-home/.pidesktop/memory.db` 的个人总控记忆条目。
 * 若旧库文件不存在则零磁盘副作用（绝不新建空库）；迁移完成后写标记文件防重复扫描。
 */
function maybeMigrateLegacyPersonalHomeMemory(personalAgentId: string): void {
  if (legacyPersonalHomeMemoryChecked) return;
  legacyPersonalHomeMemoryChecked = true;
  const markerPath = join(getAgentDir(), "pidesktop-personal", "legacy-home-memory-migrated.json");
  if (existsSync(markerPath)) return;
  const legacyHome = personalHomeDirPath();
  const legacyDbPath = workspaceMemoryDbPathFor(legacyHome);
  if (!existsSync(legacyDbPath)) return;
  let legacyStore: MemoryStore | undefined;
  try {
    legacyStore = createMemoryStore({ dbPath: legacyDbPath, library: "project", workspace: legacyHome });
    const targetStore = agentMemoryStoreFor(personalAgentId);
    const result = runtimeMemoryTools.migrateLegacyPersonalHomeMemories(legacyStore, targetStore);
    if (result.migrated > 0) {
      post({ type: "log", level: "info", message: `已将 ${result.migrated} 条旧个人主目录记忆平滑迁移至个人记忆库` });
    }
    try {
      mkdirSync(dirname(markerPath), { recursive: true });
      writeFileSync(markerPath, JSON.stringify({ migratedAt: Date.now(), personalAgentId, ...result }, null, 2), "utf8");
    } catch {
      /* 标记写失败不影响记忆本身（迁移函数天然幂等） */
    }
  } catch (error) {
    post({ type: "log", level: "warn", message: `旧个人主目录记忆迁移失败（已跳过）：${errorText(error)}` });
  } finally {
    try { legacyStore?.close(); } catch { /* ignore */ }
  }
}

/** 仅向 Personal 派发的后台专职助手透传总控个人库中的常驻核心偏好（冻结一次，≤400 字；无置顶返回 undefined）。 */
function personalUserPrefsForWorker(workerAgentId: string): string | undefined {
  if (settings?.memory?.enabled === false) return undefined;
  const personalAgent = runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], settings?.personal);
  if (personalAgent.id.toLowerCase() === workerAgentId.trim().toLowerCase()) return undefined;
  return runtimeMemoryTools.buildPersonalUserPrefsSnapshot(agentMemoryStoreFor(personalAgent.id));
}

function evictOverflowWorkspaceMemoryStores(): void {
  if (workspaceMemoryStores.size <= MAX_WORKSPACE_MEMORY_STORES) return;
  const pinnedKeys = new Set<string>();
  const activeWs = activeRuntime?.workspace ?? workspace;
  if (activeWs) pinnedKeys.add(resolve(activeWs).toLowerCase());
  for (const record of liveSessions.values()) {
    if (record.workspace) pinnedKeys.add(resolve(record.workspace).toLowerCase());
  }
  for (const [key, store] of [...workspaceMemoryStores.entries()]) {
    if (workspaceMemoryStores.size <= MAX_WORKSPACE_MEMORY_STORES) break;
    if (pinnedKeys.has(key)) continue;
    workspaceMemoryStores.delete(key);
    try {
      store.close();
    } catch {
      // best-effort
    }
  }
}

function currentAgentId(): string | undefined {
  return activeRuntime?.agent.id;
}

function agentMemoryStoreFor(agentId: string): MemoryStore {
  const key = agentId.trim();
  const cached = agentMemoryStores.get(key);
  if (cached) return cached;
  const store = createMemoryStore({
    dbPath: agentMemoryDbPathFor(getAgentDir()),
    library: "agent",
    agentId: key,
    onChanged: () => {
      if (key === currentAgentId()) refreshMemory();
    }
  });
  agentMemoryStores.set(key, store);
  return store;
}

function workspaceMemoryStoreFor(workspacePath: string | undefined): MemoryStore | undefined {
  const target = workspacePath?.trim();
  if (!target) return undefined;
  const resolved = resolve(target);
  const key = resolved.toLowerCase();
  const cached = workspaceMemoryStores.get(key);
  if (cached) {
    // 刷新 LRU 位置
    workspaceMemoryStores.delete(key);
    workspaceMemoryStores.set(key, cached);
    return cached;
  }
  const store = createMemoryStore({
    dbPath: workspaceMemoryDbPathFor(resolved),
    library: "project",
    workspace: resolved,
    onChanged: () => {
      const activeWs = activeRuntime?.workspace ?? workspace;
      if (activeWs && resolve(activeWs).toLowerCase() === key) refreshMemory();
    }
  });
  workspaceMemoryStores.set(key, store);
  evictOverflowWorkspaceMemoryStores();
  return store;
}

function groupMemoryStoreFor(groupId: string | undefined, groupName?: string): MemoryStore | undefined {
  const cleanId = groupId?.trim();
  if (!cleanId) return undefined;
  const resolvedName = groupName?.trim() || workspaceGroups.find((item) => item.id === cleanId)?.name;
  const cached = groupMemoryStores.get(cleanId);
  if (cached && (!resolvedName || cached.groupName === resolvedName)) return cached;
  if (cached) {
    try { cached.close(); } catch { /* ignore */ }
    groupMemoryStores.delete(cleanId);
  }
  const store = createMemoryStore({
    dbPath: workspaceGroupMemoryDbPath(getAgentDir(), cleanId),
    library: "group",
    groupId: cleanId,
    ...(resolvedName ? { groupName: resolvedName } : {}),
    onChanged: () => {
      if (activeRuntime?.groupId === cleanId) refreshMemory();
    }
  });
  groupMemoryStores.set(cleanId, store);
  return store;
}

function resolveMemoryCommandStore(command: { library?: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string }): MemoryStore {
  if (command.library === "group") {
    const explicitGroupId = command.groupId?.trim()
      || (command.agentId?.startsWith(GROUP_ROW_PREFIX) ? command.agentId.slice(GROUP_ROW_PREFIX.length) : undefined)
      || resolveWorkspaceGroupContext(command.workspace ?? activeRuntime?.workspace ?? workspace)?.group.id;
    const store = groupMemoryStoreFor(explicitGroupId);
    if (!store) throw new Error("当前没有可用的分组记忆库");
    return store;
  }
  if (command.library === "project") {
    const explicitWs = command.workspace?.trim()
      || (command.agentId?.startsWith(PROJECT_ROW_PREFIX) ? command.agentId.slice(PROJECT_ROW_PREFIX.length) : undefined);
    const store = workspaceMemoryStoreFor(explicitWs ?? activeRuntime?.workspace ?? workspace);
    if (!store) throw new Error("当前没有可用的工作区项目记忆库");
    return store;
  }
  const targetAgent = command.agentId && !command.agentId.startsWith(PROJECT_ROW_PREFIX) && !command.agentId.startsWith(GROUP_ROW_PREFIX)
    ? command.agentId.trim()
    : currentAgentId();
  if (!targetAgent) throw new Error("当前没有可用的助手记忆库，请先打开一个会话");
  return agentMemoryStoreFor(targetAgent);
}

function locateMemoryStoreById(
  id: string,
  hint: { library?: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string }
): MemoryStore {
  if (hint.library) return resolveMemoryCommandStore(hint);
  const ws = hint.workspace ?? activeRuntime?.workspace ?? workspace;
  const project = workspaceMemoryStoreFor(ws);
  if (project?.get(id)) return project;
  const groupId = hint.groupId?.trim() || resolveWorkspaceGroupContext(ws)?.group.id;
  const group = groupMemoryStoreFor(groupId);
  if (group?.get(id)) return group;
  const agentId = hint.agentId && !hint.agentId.startsWith(PROJECT_ROW_PREFIX) && !hint.agentId.startsWith(GROUP_ROW_PREFIX)
    ? hint.agentId
    : currentAgentId();
  if (agentId) {
    const agent = agentMemoryStoreFor(agentId);
    if (agent.get(id)) return agent;
  }
  return resolveMemoryCommandStore(hint);
}

function anchorCheckerFor(workspacePath: string | undefined): ((anchor: string) => boolean) | undefined {
  if (!workspacePath) return undefined;
  const root = resolve(workspacePath);
  return (anchor: string) => existsSync(join(root, anchor));
}

/**
 * 记忆总览（v5）：返回所有有数据的项目库与助手库（完整原子条目 + 同源冻结索引 + 健康检查）。
 */
function buildMemoryOverview(): MemoryOverview {
  const dbPath = agentMemoryDbPathFor(getAgentDir());
  const agentIds = new Set<string>(listStoredMemoryAgentIds(dbPath));
  const current = currentAgentId();
  if (current) agentIds.add(current);
  const nameOf = new Map((settings?.agents ?? []).map((agent) => [agent.id, agent.name]));

  const agentRows: MemoryOverviewLibrary[] = [];
  for (const agentId of agentIds) {
    const store = agentMemoryStoreFor(agentId);
    const entries = store.list();
    if (entries.length === 0 && agentId !== current) continue;
    const index = store.snapshotDetailed(MEMORY_SNAPSHOT_AGENT_CHARS);
    agentRows.push({
      id: agentId,
      name: nameOf.get(agentId) ?? agentId,
      library: "agent",
      agentId,
      entries,
      index,
      health: analyzeMemoryHealth(entries, { indexChars: index.characters, indexBudget: MEMORY_SNAPSHOT_AGENT_CHARS })
    });
  }
  agentRows.sort((left, right) => {
    if (left.agentId === current) return -1;
    if (right.agentId === current) return 1;
    return right.entries.length - left.entries.length || left.name.localeCompare(right.name, "zh");
  });

  const groupRows: MemoryOverviewLibrary[] = [];
  const activeGroupId = resolveWorkspaceGroupContext(activeRuntime?.workspace ?? workspace)?.group.id;
  const groupHomeKeys = new Set<string>();
  for (const group of workspaceGroups) {
    if (group.homeWorkspace) groupHomeKeys.add(normalizeWorkspaceGroupPathKey(group.homeWorkspace));
    const isActiveGroup = group.id === activeGroupId;
    const dbFile = workspaceGroupMemoryDbPath(getAgentDir(), group.id);
    if (!isActiveGroup && !existsSync(dbFile) && !groupMemoryStores.has(group.id)) {
      // 已建分组即使暂为空库也在总览里展示，方便用户直接在记忆中心新建组级共享记忆。
    }
    const store = groupMemoryStoreFor(group.id, group.name);
    if (!store) continue;
    const entries = store.list();
    const indexBudget = MEMORY_SNAPSHOT_GROUP_HOME_CHARS;
    const index = store.snapshotDetailed(indexBudget);
    groupRows.push({
      id: `${GROUP_ROW_PREFIX}${group.id}`,
      name: `分组库 · ${group.name}`,
      library: "group",
      groupId: group.id,
      groupName: group.name,
      entries,
      index,
      health: analyzeMemoryHealth(entries, { indexChars: index.characters, indexBudget })
    });
  }
  groupRows.sort((left, right) => {
    if (left.groupId === activeGroupId) return -1;
    if (right.groupId === activeGroupId) return 1;
    return right.entries.length - left.entries.length || left.name.localeCompare(right.name, "zh");
  });

  const projectRows: MemoryOverviewLibrary[] = [];
  const seenWorkspaces = new Map<string, string>();
  const addWorkspace = (ws: string | undefined): void => {
    const trimmed = ws?.trim();
    if (!trimmed) return;
    const resolved = resolve(trimmed);
    const normKey = normalizeWorkspaceGroupPathKey(resolved);
    // 分组级会话专用主目录不作为单仓项目库列出（它直接读写对应分组库）。
    if (groupHomeKeys.has(normKey)) return;
    const key = resolved.toLowerCase();
    if (!seenWorkspaces.has(key)) seenWorkspaces.set(key, resolved);
  };
  addWorkspace(activeRuntime?.workspace ?? workspace);
  for (const group of workspaceGroups) {
    for (const member of group.workspaces) addWorkspace(member);
  }
  for (const item of recentWorkspaces) addWorkspace(item.path);
  for (const session of currentSessions) addWorkspace(session.workspace);

  const activeWsRaw = activeRuntime?.workspace ?? workspace;
  const activeWsKey = activeWsRaw ? resolve(activeWsRaw).toLowerCase() : "";
  for (const [key, workspacePath] of seenWorkspaces) {
    const isActiveWs = key === activeWsKey;
    if (!isActiveWs && !existsSync(workspaceMemoryDbPathFor(workspacePath))) continue;
    // 历史项目库若尚未常驻缓存：只读总览时临时打开并在 finally 中立即关闭，避免永久滞留 SQLite/WAL 句柄。
    const cachedStore = isActiveWs ? workspaceMemoryStoreFor(workspacePath) : workspaceMemoryStores.get(key);
    const tempStore = cachedStore
      ? undefined
      : createMemoryStore({
          dbPath: workspaceMemoryDbPathFor(workspacePath),
          library: "project",
          workspace: workspacePath
        });
    const store = cachedStore ?? tempStore;
    if (!store) continue;
    try {
      const entries = store.list();
      if (entries.length === 0 && !isActiveWs) continue;
      const index = store.snapshotDetailed(MEMORY_SNAPSHOT_PROJECT_CHARS);
      const label = basename(workspacePath) || workspacePath;
      projectRows.push({
        id: `${PROJECT_ROW_PREFIX}${workspacePath}`,
        name: `项目库 · ${label}`,
        library: "project",
        workspace: workspacePath,
        entries,
        index,
        health: analyzeMemoryHealth(entries, {
          indexChars: index.characters,
          indexBudget: MEMORY_SNAPSHOT_PROJECT_CHARS,
          anchorExists: anchorCheckerFor(workspacePath)
        })
      });
    } finally {
      tempStore?.close();
    }
  }
  projectRows.sort((left, right) => {
    const leftActive = left.workspace && resolve(left.workspace).toLowerCase() === activeWsKey;
    const rightActive = right.workspace && resolve(right.workspace).toLowerCase() === activeWsKey;
    if (leftActive && !rightActive) return -1;
    if (!leftActive && rightActive) return 1;
    return right.entries.length - left.entries.length || left.name.localeCompare(right.name, "zh");
  });

  return { libraries: [...groupRows, ...projectRows, ...agentRows], at: Date.now() };
}

/** 某 Agent 的自动化任务文件路径。 */
function automationStorePath(agentId: string): string {
  return automationPathFor(getAgentDir(), agentId);
}

/** 广播自动化任务列表（全角色聚合）。 */
function emitAutomation(): void {
  post({ type: "automation", tasks: automationTasks });
}

/** 广播自动化运行历史（全角色聚合，全量替换语义），并顺手触发派单智能终态增量摄入。 */
function emitAutomationRuns(): void {
  personalDispatchIntel?.ingestFinal(automationRuns, Date.now());
  post({ type: "automation-runs", runs: automationRuns });
}

/** 广播自动化全局运行策略。 */
function emitAutomationConfig(): void {
  post({ type: "automation-config", config: automationConfig });
}

/**
 * 解析自动化/定时任务归属的角色档案：
 * 1) 优先查用户配置的角色列表（未归档）；
 * 2) 当 allowPersonalSession === true 且个人总控启用时，允许匹配内置虚拟角色 personal-concierge
 *    （仅限 `target: "session"` 会话内投递与唤醒，后台派发/后台定时任务严禁指派总控自身）。
 */
function resolveAutomationAgentProfile(
  agentId: string,
  options?: { allowPersonalSession?: boolean }
): AgentProfile | undefined {
  const resolved = resolveAutomationAgent(settings?.agents ?? [], agentId);
  if (resolved) return resolved;
  if (options?.allowPersonalSession === true && agentId === PERSONAL_BUILTIN_AGENT_ID && settings?.personal?.enabled) {
    return runtimePersonal.resolvePersonalAgent(settings.agents ?? [], settings.personal);
  }
  return undefined;
}

/** 队列/运行记录角色显示名解析（兼容 personal-concierge）。 */
function resolveAutomationAgentDisplayName(agentId: string): string {
  const profile = resolveAutomationAgentProfile(agentId, { allowPersonalSession: true });
  if (profile) return profile.name;
  return settings?.agents.find((item) => item.id === agentId)?.name ?? agentId;
}

/** 构建调度器实时队列快照（补充角色显示名、当前会话 id、尝试次数）。 */
function buildAutomationQueueState(): AutomationQueueState {
  const snap = automationScheduler?.snapshot();
  if (!snap) return { active: [], queued: [], ...(personalReliability?.getState().paused ? { paused: true } : {}) };
  const agentName = (agentId: string): string => resolveAutomationAgentDisplayName(agentId);
  return {
    active: snap.active.map((entry) => {
      const attemptInfo = automationRunAttempts.get(entry.task.id);
      const rework = automationReworkContexts.get(entry.task.id);
      const superseded = automationSupersededContexts.get(entry.task.id);
      const effectiveRound = rework?.round ?? superseded?.round;
      const report = automationWorkerReports.get(entry.task.id);
      const wt = automationActiveWorktrees.get(entry.task.id);
      const sessionId = automationRunSessions.get(entry.task.id) ?? rework?.sessionId ?? entry.task.sessionId;
      const live = sessionId ? liveSessions.get(sessionId) : undefined;
      let todoProgress: AutomationActiveRun["todoProgress"];
      let activeTool: AutomationActiveRun["activeTool"];
      if (live) {
        const liveTodos = live.todoStore.list();
        if (liveTodos.length > 0) {
          const done = liveTodos.filter((item) => item.status === "completed").length;
          const inProg = liveTodos.find((item) => item.status === "in_progress")?.content.trim();
          todoProgress = {
            done,
            total: liveTodos.length,
            ...(inProg ? { current: inProg.slice(0, 60) } : {})
          };
        }
        let latestRunning: ToolExecution | undefined;
        for (const exec of live.executions.values()) {
          if (exec.status !== "running") continue;
          if (!latestRunning || exec.startedAt >= latestRunning.startedAt) latestRunning = exec;
        }
        if (latestRunning) {
          activeTool = {
            name: latestRunning.name,
            label: toolLabel(latestRunning.name).slice(0, 60),
            startedAt: latestRunning.startedAt
          };
        }
      }
      return {
        taskId: entry.task.id,
        taskName: entry.task.name,
        agentId: entry.task.agentId,
        agentName: agentName(entry.task.agentId),
        ...(sessionId ? { sessionId } : {}),
        ...(entry.task.workspace ? { workspace: entry.task.workspace } : {}),
        trigger: entry.trigger,
        startedAt: entry.startedAt,
        attempt: attemptInfo?.attempt ?? 1,
        maxAttempts: attemptInfo?.maxAttempts ?? 1,
        ...(effectiveRound && effectiveRound > 1 ? { round: effectiveRound } : {}),
        ...(rework?.feedback ? { feedback: rework.feedback } : {}),
        ...(entry.task.teamMode ? { teamMode: true } : {}),
        ...(entry.task.skillName ? { skillName: entry.task.skillName } : {}),
        ...(report?.humanQuestion ? { humanQuestion: report.humanQuestion } : {}),
        ...(report?.questionOptions?.length ? { questionOptions: report.questionOptions } : {}),
        ...(wt?.branch ? { worktreeBranch: wt.branch } : {}),
        ...(entry.readOnly ? { readOnly: true } : {}),
        ...(todoProgress ? { todoProgress } : {}),
        ...(activeTool ? { activeTool } : {})
      };
    }),
    queued: snap.queued.map((entry) => {
      const rework = automationReworkContexts.get(entry.task.id);
      const superseded = automationSupersededContexts.get(entry.task.id);
      const effectiveRound = rework?.round ?? superseded?.round;
      const sessionId = rework?.sessionId ?? entry.task.sessionId;
      return {
        taskId: entry.task.id,
        taskName: entry.task.name,
        agentId: entry.task.agentId,
        agentName: agentName(entry.task.agentId),
        ...(sessionId ? { sessionId } : {}),
        ...(entry.task.workspace ? { workspace: entry.task.workspace } : {}),
        trigger: entry.trigger,
        enqueuedAt: entry.enqueuedAt,
        waitingFor: entry.waitingFor,
        ...(effectiveRound && effectiveRound > 1 ? { round: effectiveRound } : {}),
        ...(rework?.feedback ? { feedback: rework.feedback } : {}),
        ...(entry.priority === "high" ? { priority: "high" as const } : {})
      };
    }),
    ...(snap.paused ? { paused: true } : {})
  };
}

/** 广播调度器实时队列状态。 */
let automationQueueEmitTimer: ReturnType<typeof setTimeout> | undefined;
const AUTOMATION_QUEUE_EMIT_THROTTLE_MS = 1_500;

function scheduleAutomationQueueEmit(): void {
  if (automationQueueEmitTimer) return;
  automationQueueEmitTimer = setTimeout(() => {
    automationQueueEmitTimer = undefined;
    emitAutomationQueue();
  }, AUTOMATION_QUEUE_EMIT_THROTTLE_MS);
  automationQueueEmitTimer.unref?.();
}

function emitAutomationQueue(): void {
  post({ type: "automation-queue", queue: buildAutomationQueueState() });
  if (personalReliability && personalReliability.listBatches().length > 0) {
    emitPersonalStatus();
  }
}

/**
 * 旧定时任务的工作区迁移（启动/每次刷新做一次，幂等）：
 * 绝对路径且目录存在 → 保留；basename 在最近工作区里唯一匹配 → 补全；
 * 会话绑定任务 → 沿用会话 workspace；否则 enabled=false + workspaceIssue，
 * 绝不静默回落到“当前工作区”。解析结果写回任务文件，避免每轮重复计算。
 */
function migrateAutomationWorkspaces(): void {
  const recent = recentWorkspaces;
  let changedAny = false;
  const byAgent = new Map<string, AutomationTask[]>();
  for (const task of automationTasks) {
    let next = task;
    if (task.sessionId) {
      const sessionWorkspace = currentSessions.find((item) => item.id === task.sessionId)?.workspace;
      if (sessionWorkspace && task.workspace !== sessionWorkspace) {
        next = { ...task, workspace: sessionWorkspace, workspaceIssue: undefined };
      }
    } else if (task.workspace) {
      const absolute = resolve(task.workspace);
      let hasDir = false;
      try { hasDir = statSync(absolute).isDirectory(); } catch { hasDir = false; }
      if (hasDir) {
        if (task.workspaceIssue) next = { ...task, workspace: absolute, workspaceIssue: undefined };
      } else {
        const base = basename(task.workspace).toLowerCase();
        const matches = recent.filter((item) => basename(item.path).toLowerCase() === base);
        if (matches.length === 1) {
          next = { ...task, workspace: matches[0]!.path, workspaceIssue: undefined };
        } else if (!task.workspaceIssue) {
          next = { ...task, enabled: false, workspaceIssue: `任务工作区不存在：${task.workspace}，请重新选择工作区` };
        }
      }
    } else if (!task.sessionId && !task.workspaceIssue) {
      // 旧数据没有 workspace（v1 只有展示元数据）：不猜当前工作区，要求用户重选。
      next = { ...task, enabled: false, workspaceIssue: "任务未绑定工作区，请重新选择工作区" };
    }
    if (next !== task) changedAny = true;
    const list = byAgent.get(next.agentId) ?? [];
    list.push(next);
    byAgent.set(next.agentId, list);
  }
  if (!changedAny) return;
  for (const [agentId, tasks] of byAgent) {
    try {
      for (const task of tasks) upsertAutomation(automationStorePath(agentId), task);
    } catch (error) {
      void post({ type: "log", level: "warn", message: `迁移定时任务工作区失败（${agentId}）：${errorText(error)}` });
    }
  }
}

/** 重读全部角色的自动化任务、策略与运行历史并广播；任何角色变化都影响聚合列表。 */
function refreshAutomation(): void {
  automationConfig = readAutomationConfig(getAgentDir());
  automationTasks = readAllAutomations(getAgentDir());
  migrateAutomationWorkspaces();
  automationRuns = readAutomationRuns(getAgentDir());
  emitAutomationConfig();
  emitAutomation();
  emitAutomationRuns();
  emitAutomationQueue();
  emitResourceCatalog();
}

/** 自动化 store 变化后收口：刷新全角色列表并让调度器重排。 */
function afterAutomationChange(_agentId: string): void {
  refreshAutomation();
  automationScheduler?.refresh();
}

/** 最近一条非空助手文本（运行摘要预览采样）。 */
function lastAssistantText(record: SessionRuntimeRecord): string {
  const messages = record.session.state.messages;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = assistantText(messages[index]);
    if (text) return text;
  }
  return "";
}

function truncatePreview(text: string, max = 240): string {
  return plainTextAutomationPreview(text, max);
}

/**
 * 任务运行/投递完成后把摘要写回 store（若任务仍存在）并让列表/调度器刷新。
 * completeOneShot：一次性任务成功后置为已完成（enabled=false + completedAt）。
 */
function afterAutomationRun(
  taskId: string,
  agentId: string,
  run: AutomationTask["lastRun"],
  options?: { completeOneShot?: boolean; completedAt?: number }
): void {
  if (run) recordAutomationRun(automationStorePath(agentId), taskId, run, options);
  refreshAutomation();
  // 运行完成不修改 cron 表达式：保留当前分钟的防重记录，防止快速完成的任务在同分钟内重复触发。
  automationScheduler?.refresh({ preserveMinuteGuard: true });
}

/**
 * 落一条 skipped 运行记录（「本轮本该运行但没运行」）。
 *
 * 三条纪律（与计划的设计决策一一对应）：
 *  ① **不写 task.lastRun**：lastRun 语义是「上一次实际运行」，被跳过覆盖会让
 *     「上次成功时间」丢失，而调度与用户判断都依赖它；
 *  ② **不发 automation-run 推送**：跳过不该弹 toast 打扰用户（只有运行记录里可查）；
 *  ③ **前置去重**：同一任务同一时间点的「错过」只记一次，且同任务 1 小时内最多
 *     一条 skipped——否则高频跳过会把 MAX_RUNS=200 的环形空间挤满，冲掉有价值的
 *     历史。
 */
const SKIPPED_DEDUPE_WINDOW_MS = 60 * 60_000;

function recordSkippedRun(task: AutomationTask, reason: string, at: number): void {
  // 已有该时间点之后的记录 → 说明已正常运行过（或刚记过），不重复记。
  const existing = automationRuns.some((run) => run.taskId === task.id && run.startedAt >= at);
  if (existing) return;
  // 同任务 1 小时内已有 skipped 记录：合并掉（高频任务不刷屏）。
  const recentSkip = automationRuns.some((run) => run.taskId === task.id && run.status === "skipped" && at - run.startedAt < SKIPPED_DEDUPE_WINDOW_MS);
  if (recentSkip) return;
  const agentName = resolveAutomationAgentDisplayName(task.agentId);
  automationRuns = appendAutomationRun(getAgentDir(), {
    id: randomUUID(),
    taskId: task.id,
    taskName: task.name,
    agentId: task.agentId,
    agentName,
    startedAt: at,
    durationMs: 0,
    status: "skipped",
    trigger: "cron",
    skipReason: reason
  });
  emitAutomationRuns();
}

/** 本地自然日键（YYYY-MM-DD），供 sessionPolicy="daily" 按日复用会话。 */
function localDateStamp(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 解析任务绑定的自定义子智能体定义（工作区优先，其次全局）。 */
function resolveTaskSubagent(task: AutomationTask, runWorkspace: string): SubagentDefinition | undefined {
  const target = task.subagentName?.trim();
  if (!target) return undefined;
  const workspaceSubs = workspaceResources.load(runWorkspace).subagents;
  const pool = workspaceSubs.length > 0 ? workspaceSubs : subagentCatalog;
  return pool.find((item) => item.name === target || item.id === target);
}

/** Skill 历史回填单飞锁（避免并发请求重复扫会话目录）。 */
let skillUsageBackfillInFlight: Promise<{ scannedFiles: number; imported: number }> | undefined;

function recordExplicitSkillInvocation(
  record: SessionRuntimeRecord | undefined,
  skill: Pick<DiscoveredSkill, "slug" | "name" | "scope">,
  trigger: "manual" | "automation"
): void {
  const slugKey = skill.slug.toLowerCase();
  if (record) {
    if (isMetaSkillCreatorSlug(skill.slug)) record.turnSkipAutoSkillDetection = true;
    if (record.turnSkillSlugs.has(slugKey)) return;
    record.turnSkillSlugs.add(slugKey);
    record.turnPendingAutoSkills.delete(slugKey);
  }
  const ts = Date.now();
  const { eventsPath } = skillUsagePaths(getAgentDir());
  appendSkillUsageEvent(eventsPath, {
    ts,
    date: localDateStamp(ts),
    slug: skill.slug,
    name: skill.name,
    scope: skill.scope,
    trigger,
    agentId: record?.agent.id ?? activeAgent().id,
    ...(record ? { sessionId: record.session.sessionId } : {})
  });
}

function flushTurnSkillUsage(record: SessionRuntimeRecord): void {
  if (!record.turnSkipAutoSkillDetection && record.turnPendingAutoSkills.size > 0) {
    const { eventsPath } = skillUsagePaths(getAgentDir());
    for (const [slugKey, event] of record.turnPendingAutoSkills) {
      if (record.turnSkillSlugs.has(slugKey)) continue;
      record.turnSkillSlugs.add(slugKey);
      appendSkillUsageEvent(eventsPath, event);
    }
  }
  record.turnSkillSlugs.clear();
  record.turnPendingAutoSkills.clear();
  record.turnSkipAutoSkillDetection = false;
}

async function collectAndPublishSkillUsage(options: { days?: number; agentId?: string; forceBackfill?: boolean }): Promise<void> {
  const agentDir = getAgentDir();
  const { eventsPath, metaPath } = skillUsagePaths(agentDir);
  const loaded = workspaceResources.load(workspace);
  const currentSkills = allKnownSkills.length > 0 ? allKnownSkills : loaded.skills;
  let meta = readSkillUsageMeta(metaPath);
  let backfillResult: { scannedFiles: number; imported: number } | undefined;

  if (options.forceBackfill || meta.backfilledAt === undefined) {
    if (!skillUsageBackfillInFlight) {
      const sessionsRoot = join(agentDir, "chatanytime-sessions");
      skillUsageBackfillInFlight = backfillSkillUsageFromSessions(sessionsRoot, eventsPath, metaPath, loaded.discoveredSkills)
        .finally(() => { skillUsageBackfillInFlight = undefined; });
    }
    backfillResult = await skillUsageBackfillInFlight;
    meta = readSkillUsageMeta(metaPath);
  }

  const events = readSkillUsageEvents(eventsPath);
  const days = typeof options.days === "number" && Number.isFinite(options.days) && options.days >= 0 ? Math.floor(options.days) : 30;
  const stats = aggregateSkillUsage(events, currentSkills, {
    days,
    ...(options.agentId ? { agentId: options.agentId } : {}),
    backfilled: meta.backfilledAt !== undefined,
    ...(backfillResult ? { backfillImported: backfillResult.imported, backfillScannedFiles: backfillResult.scannedFiles } : {})
  });
  post({ type: "skill-usage-result", stats });
}

/** 构造本次自动化运行的最终提示词：先套用子智能体规范，再按绑定技能展开。 */
function buildAutomationEffectivePrompt(task: AutomationTask, record: SessionRuntimeRecord, subagent?: SubagentDefinition): string {
  let prompt = task.prompt;
  if (subagent?.systemPrompt?.trim()) {
    prompt = `[绑定子智能体规范：${subagent.name}]\n${subagent.systemPrompt.trim()}\n\n---\n${prompt}`;
  }
  if (task.skillName?.trim()) {
    try {
      prompt = runtimeSkillPrompt(task.skillName.trim(), prompt, record, "automation");
    } catch (error) {
      void post({ type: "log", level: "warn", message: `自动化任务「${task.name}」绑定的技能「${task.skillName}」展开失败，已按原提示词执行：${errorText(error)}` });
    }
  }
  if (task.silentWhenNoChange === true) {
    prompt = `${prompt}\n\n[值守静默约定] 若核对后确认无新变更或无需处理，请在最终回复首行标注 [NO_CHANGE] 或调用 worker_report(state="dropped")，系统将静默归档不打扰用户。`;
  }
  if (task.replyTo) {
    prompt = `${prompt}\n\n${runtimePersonal.PERSONAL_DISPATCH_WORKER_HINT}`;
  }
  return prompt;
}

/**
 * 查找或恢复「按日复用（sessionPolicy="daily"）」的当日任务专属会话。
 * 只复用同一 taskId、同一角色、同一工作区、同一本地自然日且当前空闲的后台会话。
 */
async function reuseDailyAutomationSession(
  task: AutomationTask,
  runAgent: AgentProfile,
  runWorkspace: string,
  sessionDir: string,
  modelRef: { provider: string; id: string } | undefined
): Promise<SessionRuntimeRecord | undefined> {
  const today = localDateStamp(Date.now());
  const candidate = automationRuns.find((run) =>
    run.taskId === task.id
    && run.agentId === runAgent.id
    && run.deliveryMode !== "session"
    && run.status !== "skipped"
    && Boolean(run.sessionId)
    && localDateStamp(run.startedAt) === today
  );
  if (!candidate?.sessionId) return undefined;
  const live = liveSessions.get(candidate.sessionId);
  if (live) {
    if (resolve(live.workspace).toLowerCase() !== resolve(runWorkspace).toLowerCase()) return undefined;
    if (runActive(live)) return undefined;
    live.accessModeOverride = task.accessMode;
    return live;
  }
  const file = await findSessionFileById([sessionDir], candidate.sessionId);
  if (!file) return undefined;
  const header = readSessionHeaderLine(file);
  if (!header?.cwd || resolve(header.cwd).toLowerCase() !== resolve(runWorkspace).toLowerCase()) return undefined;
  const acquisition = acquireSessionManagerForReopen(file, sessionDir, runWorkspace, runAgent.id, header);
  await createSession(acquisition.manager, {
    skipActivate: true,
    agentOverride: runAgent,
    workspaceOverride: runWorkspace,
    modelOverride: modelRef,
    accessModeOverride: task.accessMode,
    unattended: true,
    noGenerationGuard: true,
    sessionOrigin: { kind: "automation", taskId: task.id, taskName: task.name },
    inheritTeamMode: task.teamMode === true
  });
  return liveSessions.get(candidate.sessionId);
}

/** 按指定 sessionId 恢复原后台会话（供看板「打回续跑」在同一上下文中继续修改）。 */
async function reopenAutomationSessionById(
  targetSessionId: string,
  task: AutomationTask,
  runAgent: AgentProfile,
  runWorkspace: string,
  sessionDir: string,
  modelRef: { provider: string; id: string } | undefined,
  dispatchPermission?: ExecutionPrincipal["dispatch"],
  permissionTimeoutMs?: number,
  onWorkerReport?: SessionRuntimeRecord["onWorkerReport"]
): Promise<SessionRuntimeRecord | undefined> {
  const live = liveSessions.get(targetSessionId);
  if (live) {
    if (resolve(live.workspace).toLowerCase() !== resolve(runWorkspace).toLowerCase()) return undefined;
    if (runActive(live)) return undefined;
    live.accessModeOverride = task.accessMode;
    live.dispatchPermission = dispatchPermission;
    if (onWorkerReport) live.onWorkerReport = onWorkerReport;
    return live;
  }
  const file = await findSessionFileById([sessionDir], targetSessionId);
  if (!file) return undefined;
  const header = readSessionHeaderLine(file);
  if (!header?.cwd || resolve(header.cwd).toLowerCase() !== resolve(runWorkspace).toLowerCase()) return undefined;
  const acquisition = acquireSessionManagerForReopen(file, sessionDir, runWorkspace, runAgent.id, header);
  await createSession(acquisition.manager, {
    skipActivate: true,
    agentOverride: runAgent,
    workspaceOverride: runWorkspace,
    modelOverride: modelRef,
    accessModeOverride: task.accessMode,
    unattended: true,
    noGenerationGuard: true,
    sessionOrigin: { kind: "automation", taskId: task.id, taskName: task.name },
    inheritTeamMode: task.teamMode === true,
    ...(dispatchPermission ? { dispatchPermission } : {}),
    ...(permissionTimeoutMs !== undefined ? { permissionTimeoutMs } : {}),
    ...(onWorkerReport ? { onWorkerReport } : {})
  });
  return liveSessions.get(targetSessionId);
}

/** 判断候选 live 会话是否属于「用户可见的个人总控主线」（排除隐藏的 Webhook 静默分诊会话，防止回报/审批串台）。 */
function isPersonalMainCandidate(candidate: SessionRuntimeRecord | undefined): candidate is SessionRuntimeRecord {
  return Boolean(candidate?.personalMode && !webhookTriageSessionIds.has(candidate.session.sessionId));
}

/** 将占位 `"personal-main"` 解析为当前存活个人主线会话的真实 sessionId，确保权限确认弹窗能准确浮出到总控视图。 */
function resolveLivePersonalReplyTarget(fallback?: AutomationReplyTarget): AutomationReplyTarget {
  const livePersonal = (isPersonalMainCandidate(activeRuntime) ? activeRuntime : undefined)
    ?? [...liveSessions.values()].find((candidate) => isPersonalMainCandidate(candidate));
  if (!livePersonal) {
    return fallback ?? { sessionId: "personal-main", source: "personal" };
  }
  const sessionFile = livePersonal.session.sessionManager.getSessionFile();
  return {
    sessionId: livePersonal.session.sessionId,
    ...(sessionFile ? { sessionPath: sessionFile } : (fallback?.sessionPath ? { sessionPath: fallback.sessionPath } : {})),
    agentId: livePersonal.agent.id,
    ...(livePersonal.im?.sessionKey ? { imSessionKey: livePersonal.im.sessionKey } : (fallback?.imSessionKey ? { imSessionKey: fallback.imSessionKey } : {})),
    source: "personal",
    ...(fallback?.batchId ? { batchId: fallback.batchId } : {})
  };
}

/** 调度/手动/派发运行入口：有 sessionId 走会话投递，否则走后台会话执行。 */
async function runAutomationTask(task: AutomationTask, trigger: AutomationTrigger): Promise<void> {
  if (task.sessionId) {
    await runSessionBoundAutomationTask(task, trigger);
    return;
  }
  await runBackgroundAutomationTask(task, trigger);
}

/** 后台会话执行任务提示词（支持 Skill/Subagent/Team、超时、重试与按日滚动会话）。 */
async function runBackgroundAutomationTask(task: AutomationTask, trigger: AutomationTrigger): Promise<void> {
  if (!modelRuntime) throw new Error("模型运行时不可用，无法运行定时任务");
  if (task.workspaceIssue) throw new Error(`定时任务「${task.name}」${task.workspaceIssue}`);
  const initialWorkspace = task.workspace && isAbsolute(task.workspace) ? resolve(task.workspace) : undefined;
  if (!initialWorkspace) throw new Error(`定时任务「${task.name}」未绑定有效工作区，请重新选择工作区`);
  try {
    if (!statSync(initialWorkspace).isDirectory()) throw new Error("不是目录");
  } catch {
    throw new Error(`定时任务「${task.name}」的工作区不存在：${initialWorkspace}`);
  }
  let runAgent: AgentProfile;
  if (task.agentId) {
    const resolved = resolveAutomationAgent(settings?.agents ?? [], task.agentId);
    if (!resolved) throw new Error(`定时任务「${task.name}」归属的角色不存在或已归档（${task.agentId}），已跳过`);
    runAgent = resolved;
  } else {
    runAgent = currentAgent ?? activeAgent();
  }

  // 主动模式门禁（针对绑定到个人总控的周期定时任务）：off 静默跳过，observe 转为拟派单建议卡待一键确认。
  if (trigger === "cron" && task.reportToPersonal && settings?.personal?.enabled) {
    const proactiveMode = effectivePersonalProactiveMode(settings.personal);
    if (proactiveMode === "off") {
      recordSkippedRun(task, "个人总控主动模式已关闭（off）", Date.now());
      return;
    }
    if (proactiveMode === "observe") {
      const proposal = personalReliability?.addObserveProposal({
        name: task.name,
        prompt: task.prompt,
        workspace: initialWorkspace,
        agentId: runAgent.id,
        agentName: runAgent.name,
        accessMode: task.accessMode,
        reason: "定时巡检触发（观察模式待确认）",
        source: "cron",
        sourceTaskId: task.id
      });
      if (proposal) post({ type: "im.proposal", proposal });
      emitPersonalStatus();
      recordSkippedRun(task, "观察模式（observe）：已登记为拟派单建议卡待批准", Date.now());
      return;
    }
  }

  const rework = automationReworkContexts.get(task.id);
  const effectiveRound = rework?.round ?? automationSupersededContexts.get(task.id)?.round;
  const recordTaskId = rework?.originalTaskId ?? task.id;
  let runWorkspace = initialWorkspace;
  let activeWorktree: { path: string; branch?: string; detached?: boolean } | undefined;
  if (rework?.worktreePath || task.gitTarget?.targetSha || (task.worktreeIsolation && task.accessMode !== "read-only")) {
    const prepared = await preparePersonalWorktree({
      agentDir: getAgentDir(),
      workspace: initialWorkspace,
      taskId: recordTaskId,
      ...(rework?.worktreePath ? { existingWorktreePath: rework.worktreePath } : {}),
      ...(rework?.worktreeBranch ? { existingWorktreeBranch: rework.worktreeBranch } : {}),
      ...(task.gitTarget ? { gitTarget: task.gitTarget } : {})
    });
    runWorkspace = prepared.workspace;
    if (prepared.worktreePath) {
      activeWorktree = {
        path: prepared.worktreePath,
        ...(prepared.worktreeBranch ? { branch: prepared.worktreeBranch } : {}),
        ...(prepared.detached ? { detached: true } : {})
      };
      automationActiveWorktrees.set(task.id, activeWorktree);
    } else if (prepared.fallbackReason) {
      void post({ type: "log", level: "warn", message: `任务「${task.name}」Worktree 隔离降级：${prepared.fallbackReason}` });
    }
  }

  const boundSubagent = resolveTaskSubagent(task, runWorkspace);
  const subagentModel = boundSubagent?.model
    && modelRuntime.getModel(boundSubagent.model.provider, boundSubagent.model.id)
    && isModelEnabled(boundSubagent.model.provider, boundSubagent.model.id, settings?.providers)
    ? boundSubagent.model
    : undefined;
  const modelRef = task.model && modelRuntime.getModel(task.model.provider, task.model.id) && isModelEnabled(task.model.provider, task.model.id, settings?.providers)
    ? task.model
    : (subagentModel ?? runAgent.defaultModel ?? settings?.model);
  const sessionDir = agentWorkspaceSessionDir(getAgentDir(), runAgent.id, runWorkspace);
  const rawReplyTo: AutomationReplyTarget | undefined = task.replyTo
    ?? (task.reportToPersonal && settings?.personal?.enabled
      ? { sessionId: "personal-main", source: "personal" }
      : undefined);
  const effectiveReplyTo: AutomationReplyTarget | undefined = rawReplyTo?.source === "personal" && rawReplyTo.sessionId === "personal-main"
    ? resolveLivePersonalReplyTarget(rawReplyTo)
    : rawReplyTo;
  const maxAttempts = 1 + Math.min(3, Math.max(0, task.maxRetries ?? 0));
  const transientBudget = 2;
  const timeoutMinutes = task.timeoutMinutes !== undefined ? task.timeoutMinutes : automationConfig.defaultTimeoutMinutes;
  const timeoutMs = timeoutMinutes > 0 ? timeoutMinutes * 60_000 : 0;
  const startedAt = Date.now();
  // 预分配本次运行的正式 runId：运行中 onWorkerReport 紧急推送待拍板问题与结算落盘共用同一个 id，
  // 避免回调里的合成 question-* runId 在结算后找不到对应运行记录。
  const runId = randomUUID();
  const isolatedWorktree = Boolean(activeWorktree);
  const shouldCompleteOneShot = !rework && task.schedule.kind !== "cron" && (task.kind === "dispatch" || trigger === "cron");
  const beforeGit = await snapshotWorkspaceGitState(runWorkspace);

  const dispatchPermission: ExecutionPrincipal["dispatch"] | undefined = effectiveReplyTo
    ? {
        taskId: recordTaskId,
        taskName: task.name,
        agentName: runAgent.name,
        workspace: runWorkspace,
        replySessionId: effectiveReplyTo.sessionId,
        ...(effectiveReplyTo.imSessionKey ? { imSessionKey: effectiveReplyTo.imSessionKey } : {})
      }
    : undefined;
  const dispatchPermissionTimeoutMs = dispatchPermission ? IM_DEFAULT_APPROVAL_TIMEOUT_MS : undefined;
  const deliveredQuestionsInRun = new Set<string>();

  const onWorkerReport: SessionRuntimeRecord["onWorkerReport"] | undefined = effectiveReplyTo
    ? (payload) => {
        automationWorkerReports.set(task.id, payload);
        emitAutomationQueue();
        const question = payload.humanQuestion?.trim();
        if (question && !deliveredQuestionsInRun.has(question)) {
          deliveredQuestionsInRun.add(question);
          if (payload.questionOptions && payload.questionOptions.length > 0 && settings?.personal?.enabled) {
            post({
              type: "im.question",
              ...(effectiveReplyTo.imSessionKey ? { sessionKey: effectiveReplyTo.imSessionKey } : {}),
              sessionId: effectiveReplyTo.sessionId,
              taskId: recordTaskId,
              runId,
              taskName: task.name,
              agentName: runAgent.name,
              workspace: runWorkspace,
              question,
              options: payload.questionOptions
            });
          }
          enqueuePersonalCallback(effectiveReplyTo, {
            runId,
            taskId: recordTaskId,
            taskName: task.name,
            agentName: runAgent.name,
            workspace: runWorkspace,
            status: "ok",
            durationMs: Date.now() - startedAt,
            ...(effectiveRound && effectiveRound > 1 ? { round: effectiveRound } : {}),
            workerOutcome: payload.state,
            humanQuestion: payload.humanQuestion,
            ...(payload.questionOptions ? { questionOptions: payload.questionOptions } : {}),
            ...(activeWorktree?.branch ? { worktreeBranch: activeWorktree.branch } : {}),
            preview: payload.summary
          }, { debounceMs: PERSONAL_URGENT_DEBOUNCE_MS });
        }
      }
    : undefined;

  if (task.accessMode !== "full" && !dispatchPermission) {
    post({ type: "log", level: "warn", message: `自动化任务「${task.name}」使用受限权限 ${task.accessMode}，无人值守下遇权限确认会挂起，建议改为完全访问。` });
  }
  if (effectiveReplyTo) {
    personalReliability?.markActiveDispatch({
      taskId: recordTaskId,
      taskName: task.name,
      agentId: runAgent.id,
      agentName: runAgent.name,
      workspace: runWorkspace,
      ...(rework?.sessionId ? { sessionId: rework.sessionId } : {}),
      startedAt,
      ...(effectiveRound && effectiveRound > 1 ? { round: effectiveRound } : {}),
      ...(activeWorktree?.path ? { worktreePath: activeWorktree.path } : {}),
      ...(activeWorktree?.branch ? { worktreeBranch: activeWorktree.branch } : {})
    });
  }
  post({ type: "automation-run", id: recordTaskId, status: "running", taskName: task.name });

  let finalOutcome: "ok" | "error" | "aborted" = "error";
  let finalSessionId = "";
  const attemptSessionIds = new Set<string>();
  let finalPreview: string | undefined;
  let finalError: string | undefined;
  let finalAttempt = 1;
  let finalTimedOut = false;
  let transientRetriesUsed = 0;
  let reusedTransientRecord: SessionRuntimeRecord | undefined;

  for (let attempt = 1; ; attempt += 1) {
    finalAttempt = attempt;
    automationRunAttempts.set(task.id, { attempt, maxAttempts: Math.max(maxAttempts, attempt) });
    let record: SessionRuntimeRecord | undefined = reusedTransientRecord;
    reusedTransientRecord = undefined;
    let sessionId = record?.session.sessionId ?? "";
    let timedOut = false;
    let outcome: "ok" | "error" | "aborted" = "ok";
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let wrapUpHandle: ReturnType<typeof setTimeout> | undefined;
    const isTransientContinuation = Boolean(record);

    try {
      const suppressHookNotify = effectiveReplyTo ? "后台任务将由总控汇总汇报，已抑制重复通知" : undefined;
      if (!record && rework?.sessionId && attempt === 1) {
        try {
          record = await reopenAutomationSessionById(rework.sessionId, { ...task, id: recordTaskId }, runAgent, runWorkspace, sessionDir, modelRef, dispatchPermission, dispatchPermissionTimeoutMs, onWorkerReport);
        } catch (error) {
          void post({ type: "log", level: "warn", message: `打回续跑恢复原会话失败，将新建会话继续执行：${errorText(error)}` });
        }
      } else if (!record && task.sessionPolicy === "daily" && attempt === 1) {
        try {
          record = await reuseDailyAutomationSession(task, runAgent, runWorkspace, sessionDir, modelRef);
          if (record) {
            record.dispatchPermission = dispatchPermission;
            record.onWorkerReport = onWorkerReport;
          }
        } catch (error) {
          void post({ type: "log", level: "warn", message: `复用当日自动化会话失败，将新建会话：${errorText(error)}` });
        }
      }
      if (!record) {
        const manager = SessionManager.create(runWorkspace, sessionDir);
        sessionId = manager.getSessionId();
        await createSession(manager, {
          skipActivate: true,
          agentOverride: runAgent,
          workspaceOverride: runWorkspace,
          modelOverride: modelRef,
          accessModeOverride: task.accessMode,
          unattended: true,
          noGenerationGuard: true,
          sessionOrigin: { kind: "automation", taskId: recordTaskId, taskName: task.name },
          inheritTeamMode: task.teamMode === true,
          ...(dispatchPermission ? { dispatchPermission } : {}),
          ...(dispatchPermissionTimeoutMs !== undefined ? { permissionTimeoutMs: dispatchPermissionTimeoutMs } : {}),
          ...(onWorkerReport ? { onWorkerReport } : {}),
          ...(suppressHookNotify ? { suppressHookNotify } : {})
        });
        record = liveSessions.get(sessionId);
        if (!record) throw new Error("自动化会话创建失败");
        const title = task.sessionPolicy === "daily"
          ? `自动化 · ${task.name} · ${localDateStamp(startedAt)}`
          : `自动化 · ${task.name}`;
        try {
          manager.appendSessionInfo(title);
        } catch (error) {
          void post({ type: "log", level: "warn", message: `为自动化会话命名「${task.name}」失败：${errorText(error)}` });
        }
      } else {
        sessionId = record.session.sessionId;
        if (onWorkerReport) record.onWorkerReport = onWorkerReport;
        if (task.teamMode === true && !record.teamMode.enabled) setTeamMode(record, true);
      }
      record.hookNotifySuppressedReason = suppressHookNotify;

      record.isolatedWorktree = isolatedWorktree;
      finalSessionId = sessionId;
      attemptSessionIds.add(sessionId);
      if (effectiveReplyTo) personalReliability?.updateActiveDispatchSession(recordTaskId, sessionId);
      if (!record.session.model) throw new Error("无法为任务解析模型，请检查该任务的模型配置");
      automationRunSessions.set(task.id, sessionId);
      ensureSessionInList(record);
      record.busy = true;
      record.status = rework
        ? `${rework.isRetry ? "恢复重试" : "打回修改"}第 ${rework.round} 轮：${task.name}`
        : attempt > 1 ? `自动化任务：${task.name}（重试 ${attempt}）` : `自动化任务：${task.name}`;
      record.runStatus = "running";
      record.abortRequested = false;
      patchSessionRunStatus(record);
      beginTurn(record);
      emitState();
      emitPaneStateFor(record);
      emitAutomationQueue();

      if (timeoutMs > 0) {
        if (timeoutMs >= 5 * 60_000) {
          wrapUpHandle = setTimeout(() => {
            if (timedOut || record?.abortRequested || !record || !runActive(record)) return;
            void record.session.prompt(
              "[系统提醒：距离本任务超时上限仅剩约 2 分钟] 请立即停止新开分支、深度审查或长轮询；优先保存/提交当前已完成成果，并用 worker_report（state=\"partial\" 或 \"ready\"）汇报已完成部分与剩余项，便于无缝续跑。",
              { streamingBehavior: "steer" }
            ).catch(() => {});
          }, timeoutMs - 2 * 60_000);
          wrapUpHandle.unref?.();
        }
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          void post({ type: "log", level: "warn", message: `自动化任务「${task.name}」已超过 ${timeoutMinutes} 分钟超时上限，正在自动中止。` });
          record?.teamRuntime?.stopAll();
          void handleCommand({ type: "session.abort", sessionId }).catch(() => {});
        }, timeoutMs);
        timeoutHandle.unref?.();
      }

      const resumeBlock = rework?.resumeContext ? `\n\n[上一轮断点快照]\n${rework.resumeContext}` : "";
      const effectivePrompt = isTransientContinuation
        ? "[瞬时异常恢复继续]\n上一轮因网络或模型服务瞬时波动中断。请先核对当前目录与 git 状态确认已完成部分，避免重复外部副作用，然后继续完成剩余工作并验证。"
        : rework?.isRetry
          ? `[任务恢复重试 · 第 ${rework.round} 轮]\n上次任务因中断或失败未完成。请先检查当前目录、git status/diff 与已有进度，避免重复已完成操作，继续落实原始目标并验证。\n${rework.feedback ? `补充说明：${rework.feedback}\n` : ""}${resumeBlock}\n${effectiveReplyTo ? runtimePersonal.PERSONAL_DISPATCH_WORKER_HINT : ""}`.trim()
          : rework
            ? `[工作台验收打回 · 第 ${rework.round} 轮修改意见]\n${rework.feedback}${resumeBlock}\n\n请基于当前会话已完成的上下文直接落实修改并验证，最后用简短要点总结本次改动。${effectiveReplyTo ? `\n\n${runtimePersonal.PERSONAL_DISPATCH_WORKER_HINT}` : ""}`
            : buildAutomationEffectivePrompt(task, record, boundSubagent);
      await record.session.prompt(effectivePrompt);

      const messages = record.session.state.messages;
      const runOutcome = resolveRunOutcomeStatus(false, messages);
      const preview = truncatePreview(lastAssistantText(record));
      const runError = timedOut
        ? `执行超时（超过 ${timeoutMinutes} 分钟已自动中止）`
        : runOutcome === "completed"
          ? undefined
          : [...messages].reverse().find((message) => message.role === "assistant")?.errorMessage;
      outcome = timedOut ? "error" : runOutcome === "completed" ? "ok" : runOutcome === "aborted" ? "aborted" : "error";
      finalOutcome = outcome;
      finalPreview = preview || undefined;
      finalError = runError;
      finalTimedOut = timedOut;
    } catch (error) {
      const message = timedOut
        ? `执行超时（超过 ${timeoutMinutes} 分钟已自动中止）`
        : (error instanceof Error ? error.message : String(error));
      outcome = timedOut ? "error" : isAbortErrorMessage(message) ? "aborted" : "error";
      finalOutcome = outcome;
      finalPreview = undefined;
      finalError = message;
      finalTimedOut = timedOut;
    } finally {
      if (wrapUpHandle) clearTimeout(wrapUpHandle);
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (automationRunSessions.get(task.id) === sessionId) automationRunSessions.delete(task.id);
      if (record) {
        if (outcome !== "ok") record.teamRuntime?.stopAll();
        record.busy = false;
        setTerminalRunStatus(record, outcome === "ok" ? "completed" : outcome === "aborted" ? "aborted" : "failed");
        emitState();
        emitPaneStateFor(record);
      }
      scheduleSessionsRefresh();
    }

    const canExplicitRetry = outcome === "error" && !timedOut && !record?.abortRequested && attempt < maxAttempts;
    const canTransientRetry = outcome === "error" && !timedOut && !record?.abortRequested && !canExplicitRetry && transientRetriesUsed < transientBudget && isTransientAutomationError(finalError);
    if (!canExplicitRetry && !canTransientRetry) break;
    if (canTransientRetry) {
      transientRetriesUsed += 1;
      if (record && liveSessions.has(record.session.sessionId)) reusedTransientRecord = record;
    }
    const backoffMs = canTransientRetry ? transientTaskBackoffMs(transientRetriesUsed) : 5_000;
    void post({ type: "log", level: "info", message: `自动化任务「${task.name}」第 ${attempt} 次运行失败，${Math.round(backoffMs / 1000)} 秒后${reusedTransientRecord ? "在原会话" : ""}自动重试：${finalError ?? "未知错误"}` });
    await new Promise((resolveDelay) => setTimeout(resolveDelay, backoffMs));
  }

  const finishedBrowserSessionIds = new Set(attemptSessionIds);
  if (finalSessionId) finishedBrowserSessionIds.add(finalSessionId);
  for (const finishedSessionId of finishedBrowserSessionIds) {
    post({ type: "browser-automation.background-finished", sessionKey: finishedSessionId });
  }

  const workerReport = automationWorkerReports.get(task.id);
  automationWorkerReports.delete(task.id);
  automationActiveWorktrees.delete(task.id);
  personalReliability?.clearActiveDispatch(recordTaskId);
  automationRunAttempts.delete(task.id);
  automationReworkContexts.delete(task.id);
  automationSupersededContexts.delete(task.id);
  personalReliability?.deleteReworkContext(task.id);
  const liveRunRecord = finalSessionId ? liveSessions.get(finalSessionId) : undefined;
  const runRecords = [...attemptSessionIds]
    .map((id) => liveSessions.get(id))
    .filter((entry): entry is SessionRuntimeRecord => Boolean(entry));
  if (liveRunRecord && !runRecords.includes(liveRunRecord)) runRecords.push(liveRunRecord);
  for (const runRecord of runRecords) {
    if (runRecord.pendingArtifactProbes.size > 0) {
      await Promise.allSettled([...runRecord.pendingArtifactProbes]);
    }
  }
  const executionPaths: string[] = [];
  for (const runRecord of runRecords) {
    for (const execution of runRecord.executions.values()) {
      if (execution.status !== "completed") continue;
      if (execution.startedAt + 1_000 < startedAt) continue;
      if (execution.changedFile?.relativePath) executionPaths.push(execution.changedFile.relativePath);
      if (execution.changedFiles) {
        for (const item of execution.changedFiles) executionPaths.push(item.relativePath);
      }
      if (isArtifactProducingTool(execution.name)) {
        const produced = await collectProducedArtifacts(runWorkspace, execution.name, execution.args, execution.output, execution.startedAt);
        for (const item of produced) executionPaths.push(item.relativePath);
      }
    }
  }
  // 独占 Worktree 允许整仓 Git 快照差分；共享工作区严格按本轮会话工具触碰/显式声明的路径做 Git 信息补全，
  // 防止同一工作区里其他并发会话或人工 git commit 的文件张冠李戴到当前定时/巡检任务。
  const gitDeliverables = await diffWorkspaceDeliverables(
    runWorkspace,
    beforeGit,
    isolatedWorktree
      ? undefined
      : { allowedPaths: [...executionPaths, ...(workerReport?.deliverables ?? [])] }
  );
  const { files: changedFiles, urls: declaredDeliverableUrls } = await mergeRunDeliverables({
    workspace: runWorkspace,
    gitDeliverables,
    executionPaths,
    declaredDeliverables: workerReport?.deliverables
  });
  if (activeWorktree?.detached && task.gitTarget?.cleanupOnFinish !== false) {
    void cleanupPersonalWorktree(initialWorkspace, activeWorktree.path);
  }
  const recordedSessionId = finalSessionId || randomUUID();
  const effectivePolicy = inferAutomationCompletionPolicy({
    explicit: task.completionPolicy,
    trigger,
    taskName: task.name,
    changedFileCount: changedFiles.length,
    taskKind: task.kind
  });
  // 结算降噪与真实状态门禁：
  // 0) 后台助手声明 blocked / partial / handback 或提出待拍板 humanQuestion → 绝不自动通过，必须进入「需我处理」；
  // 1) 后台助手声明 dropped（核对无需改动）或 silent 自维护成功 → 静默自动归档；
  // 2) 由 Personal 总控派发且无文件改动的只读/核对任务（无未决问题/阻塞）→ 结算即向主线回报，无需在工作台二次点验收；
  // 3) briefing 新一期简报成功落盘后，同规则此前未读的旧简报自动归档，不堆积多天红点。
  const workerNeedsAttention = Boolean(
    workerReport?.humanQuestion?.trim()
    || workerReport?.state === "blocked"
    || workerReport?.state === "partial"
    || workerReport?.state === "handback"
  );
  const rawFinalText = liveRunRecord ? lastAssistantText(liveRunRecord) : "";
  const silentNoChange = task.silentWhenNoChange === true && detectAutomationNoChange({
    status: finalOutcome,
    changedFileCount: changedFiles.length,
    workerOutcome: workerReport?.state,
    hasHumanQuestion: Boolean(workerReport?.humanQuestion?.trim()),
    preview: workerReport?.summary ?? finalPreview,
    rawText: rawFinalText
  });
  const autoApproved = finalOutcome === "ok" && !workerNeedsAttention && (
    workerReport?.state === "dropped"
    || silentNoChange
    || effectivePolicy === "silent"
    || (Boolean(effectiveReplyTo) && changedFiles.length === 0 && effectivePolicy !== "briefing")
  );
  if (finalOutcome === "ok" && effectivePolicy === "briefing") {
    const staleBriefingIds = automationRuns
      .filter((prev) => prev.taskId === recordTaskId && prev.status === "ok" && (!prev.reviewState || prev.reviewState === "pending"))
      .map((prev) => prev.id);
    if (staleBriefingIds.length > 0) {
      automationRuns = updateAutomationRunsBatch(getAgentDir(), staleBriefingIds, {
        reviewState: "approved",
        reviewedAt: Date.now()
      });
    }
  }
  const mergedPreview = workerReport?.summary ? truncatePreview(workerReport.summary) : finalPreview;
  automationRuns = appendAutomationRun(getAgentDir(), {
    id: runId,
    taskId: recordTaskId,
    taskName: task.name,
    agentId: runAgent.id,
    agentName: runAgent.name,
    sessionId: recordedSessionId,
    startedAt,
    durationMs: Date.now() - startedAt,
    status: finalOutcome,
    deliveryMode: "background",
    trigger,
    workspace: runWorkspace,
    reviewState: autoApproved ? "approved" : "pending",
    completionPolicy: effectivePolicy,
    ...(effectiveReplyTo ? { reportedToPersonal: true } : {}),
    ...(effectiveRound && effectiveRound > 1 ? { round: effectiveRound } : {}),
    ...(rework?.feedback ? { feedback: rework.feedback } : {}),
    ...(changedFiles.length > 0 ? { changedFiles } : {}),
    ...(declaredDeliverableUrls.length > 0 ? { deliverables: declaredDeliverableUrls } : {}),
    ...(workerReport?.state ? { workerOutcome: workerReport.state } : {}),
    ...(workerReport?.humanQuestion ? { humanQuestion: workerReport.humanQuestion } : {}),
    ...(workerReport?.questionOptions?.length ? { questionOptions: workerReport.questionOptions } : {}),
    ...(workerReport?.handbackReason ? { handbackReason: workerReport.handbackReason } : {}),
    ...(activeWorktree?.path ? { worktreePath: activeWorktree.path } : {}),
    ...(activeWorktree?.branch ? { worktreeBranch: activeWorktree.branch } : {}),
    ...(modelRef ? { modelId: modelRef.id } : {}),
    ...(task.skillName ? { skillName: task.skillName } : {}),
    ...(task.teamMode ? { teamMode: true } : {}),
    ...(finalAttempt > 1 ? { attempt: finalAttempt } : {}),
    ...(finalTimedOut ? { timedOut: true } : {}),
    ...(silentNoChange ? { silentNoChange: true } : {}),
    ...(mergedPreview ? { preview: mergedPreview } : {}),
    ...(finalError ? { error: finalError } : {})
  });
  emitAutomationRuns();
  if (automationTasks.some((candidate) => candidate.id === recordTaskId)) {
    afterAutomationRun(
      recordTaskId,
      runAgent.id,
      { sessionId: recordedSessionId, startedAt, status: finalOutcome, ...(mergedPreview ? { preview: mergedPreview } : {}), ...(finalError ? { error: finalError } : {}) },
      { completeOneShot: shouldCompleteOneShot, completedAt: Date.now() }
    );
  }
  post({ type: "automation-run", id: recordTaskId, status: finalOutcome, taskName: task.name, runId, ...(finalError ? { message: finalError } : {}) });
  emitAutomationQueue();
  if (effectiveReplyTo && !silentNoChange) {
    const callbackPayload: runtimePersonal.PersonalTaskCallbackInput = {
      runId,
      taskId: recordTaskId,
      taskName: task.name,
      agentName: runAgent.name,
      workspace: runWorkspace,
      status: finalOutcome,
      durationMs: Date.now() - startedAt,
      ...(effectiveRound && effectiveRound > 1 ? { round: effectiveRound } : {}),
      ...(changedFiles.length > 0 ? { changedFiles: changedFiles.map((file) => file.path) } : {}),
      ...(workerReport?.state ? { workerOutcome: workerReport.state } : {}),
      ...(workerReport?.humanQuestion ? { humanQuestion: workerReport.humanQuestion } : {}),
      ...(workerReport?.questionOptions?.length ? { questionOptions: workerReport.questionOptions } : {}),
      ...(workerReport?.handbackReason ? { handbackReason: workerReport.handbackReason } : {}),
      ...(activeWorktree?.branch ? { worktreeBranch: activeWorktree.branch } : {}),
      ...(mergedPreview ? { preview: mergedPreview } : {}),
      ...(rawFinalText.trim() ? { fullText: rawFinalText.trim() } : {}),
      ...(finalError ? { error: finalError } : {})
    };
    const settledQuestion = workerReport?.humanQuestion?.trim();
    const alreadyDeliveredUrgent = Boolean(
      settledQuestion
      && deliveredQuestionsInRun.has(settledQuestion)
      && finalOutcome === "ok"
      && workerReport?.state !== "handback"
    );
    handlePersonalTaskSettled(effectiveReplyTo, recordTaskId, finalOutcome, callbackPayload, { alreadyDeliveredUrgent });
  }
}

/** 解析自动化任务归属角色（归档/未知返回 undefined；会话绑定任务放行 personal-concierge）。 */
function resolveAutomationTaskAgent(task: AutomationTask): AgentProfile {
  if (task.agentId) {
    const resolved = resolveAutomationAgentProfile(task.agentId, { allowPersonalSession: Boolean(task.sessionId) });
    if (!resolved) throw new Error(`定时任务「${task.name}」归属的角色不存在或已归档（${task.agentId}），已跳过`);
    return resolved;
  }
  return currentAgent ?? activeAgent();
}

/**
 * 定位任务绑定会话的文件：优先创建时快照的 sessionPath（必须位于该 Agent 的
 * 会话根内且首行 id 匹配），否则按 agentId 扫描全部工作区会话目录按 id 查找。
 */
async function findAutomationSessionFile(task: AutomationTask): Promise<string | undefined> {
  if (!task.sessionId) return undefined;
  const root = join(getAgentDir(), "chatanytime-sessions", task.agentId);
  if (task.sessionPath && pathIsWithin(root, task.sessionPath) && readSessionHeaderId(task.sessionPath) === task.sessionId) {
    return task.sessionPath;
  }
  return findSessionFileById(await agentSessionDirectories(task.agentId), task.sessionId);
}

/**
 * 取得会话绑定任务的运行记录：live 命中直接复用；否则从磁盘冷恢复。
 * 冷恢复走 skipActivate（不抢用户焦点）+ workspaceOverride（按目标会话自己的工作区），
 * 并校验会话目录归属，避免把别的 Agent/工作区的文件当成本会话打开。
 */
async function openAutomationSessionRecord(task: AutomationTask, runAgent: AgentProfile): Promise<SessionRuntimeRecord> {
  const sessionId = task.sessionId!;
  const existing = liveSessions.get(sessionId);
  if (existing) return existing;
  const target = await findAutomationSessionFile(task);
  if (!target) {
    throw new Error(`关联会话不存在或尚未落盘（${sessionId}）；任务仍保留，可在设置中改绑或删除`);
  }
  if (readSessionHeaderId(target) !== sessionId) throw new Error("关联会话文件校验失败（首行 id 不匹配）");
  // 只读头部拿 cwd（有界读，不再为此整文件 open 一次）；正式恢复走统一的
  // 缓存入口，缓存命中时整文件解析次数为 0，未命中至多 1 次。
  const header = readSessionHeaderLine(target);
  if (!header?.cwd) throw new Error("关联会话缺少工作区信息，无法恢复");
  const recordWorkspace = resolve(header.cwd);
  const recordRoot = agentWorkspaceSessionDir(getAgentDir(), runAgent.id, recordWorkspace);
  if (!recordRoot || !sameSessionDir(recordRoot, dirname(target))) {
    throw new Error("关联会话路径与工作区不匹配，拒绝恢复");
  }
  const isPersonal = runAgent.id === PERSONAL_BUILTIN_AGENT_ID;
  const acquisition = acquireSessionManagerForReopen(target, recordRoot, recordWorkspace, runAgent.id, header);
  await createSession(acquisition.manager, {
    skipActivate: true,
    agentOverride: runAgent,
    workspaceOverride: recordWorkspace,
    noGenerationGuard: true,
    ...(isPersonal ? { personalMode: true, sessionOrigin: { kind: "personal" as const } } : {})
  });
  const record = liveSessions.get(sessionId);
  if (!record) throw new Error("关联会话恢复失败");
  return record;
}

/**
 * 会话绑定任务执行：把提醒作为一条普通用户消息投递回原会话。
 *
 * busy/streaming 时用 followUp 排队（不打断当前回合）；空闲时按 session.prompt
 * 命令同款纪律启动回合。投递成功即记 delivered——它只代表消息进入会话/队列，
 * 不代表模型执行完成（参考项目 Schedule 的 delivery receipt 口径）。
 */
async function runSessionBoundAutomationTask(task: AutomationTask, trigger: AutomationTrigger): Promise<void> {
  const sessionId = task.sessionId!;
  const startedAt = Date.now();
  post({ type: "automation-run", id: task.id, status: "running", taskName: task.name });
  let runAgent: AgentProfile | undefined;
  try {
    runAgent = resolveAutomationTaskAgent(task);
    const record = await openAutomationSessionRecord(task, runAgent);
    assertSessionWritable(record);
    if (!record.session.model) throw new Error("关联会话没有可用模型，无法投递提醒");
    const text = buildAutomationReminderText(task, startedAt);
    const shouldProactiveImFallback = Boolean(record.personalMode && !record.im && settings?.personal?.enabled);
    const queued = runActive(record);
    if (queued) {
      await record.session.prompt(text, { streamingBehavior: "followUp" });
      if (shouldProactiveImFallback) {
        record.pendingImProactiveTitles ??= [];
        record.pendingImProactiveTitles.push(`定时提醒 · ${task.name}`);
      }
    } else {
      record.busy = true;
      record.status = `定时任务：${task.name}`;
      record.abortRequested = false;
      record.runStatus = "running";
      patchSessionRunStatus(record);
      beginTurn(record);
      if (record === activeRuntime) emitState();
      emitPaneStateFor(record);
      void record.session.prompt(text).then(() => {
        if (!shouldProactiveImFallback || record.im || !liveSessions.has(record.session.sessionId)) return;
        const reply = lastAssistantText(record).trim();
        if (!reply) return;
        post({
          type: "im.proactive",
          sessionId: record.session.sessionId,
          title: `定时提醒 · ${task.name}`,
          text: reply,
          tone: "answer"
        });
      }).catch((error) => {
        if (!liveSessions.has(record.session.sessionId)) return;
        flushTurnSkillUsage(record);
        completeTurn(record);
        record.busy = false;
        record.status = "请求失败";
        setTerminalRunStatus(record, "failed");
        post({ type: "error", message: errorText(error) });
        const im = record.im;
        if (im && !im.ended) {
          im.ended = true;
          im.turnOpen = false;
          post({ type: "im.turn", sessionId: record.session.sessionId, phase: "end", status: "error", error: errorText(error) });
        }
        emitState();
        emitPaneStateFor(record);
        scheduleSessionsRefresh();
      });
    }
    const runId = randomUUID();
    const preview = queued
      ? "已加入关联会话的消息队列，等待当前回合结束后处理。"
      : "已投递到关联会话，Agent 已开始处理。";
    automationRuns = appendAutomationRun(getAgentDir(), {
      id: runId,
      taskId: task.id,
      taskName: task.name,
      agentId: runAgent.id,
      agentName: runAgent.name,
      sessionId,
      startedAt,
      durationMs: Date.now() - startedAt,
      status: "delivered",
      deliveryMode: "session",
      trigger,
      preview
    });
    emitAutomationRuns();
    afterAutomationRun(
      task.id,
      runAgent.id,
      { sessionId, startedAt, status: "delivered", preview },
      { completeOneShot: trigger === "cron", completedAt: Date.now() }
    );
    post({ type: "automation-run", id: task.id, status: "delivered", taskName: task.name, runId, message: preview });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const runId = randomUUID();
    automationRuns = appendAutomationRun(getAgentDir(), {
      id: runId,
      taskId: task.id,
      taskName: task.name,
      agentId: runAgent?.id ?? task.agentId,
      agentName: runAgent?.name ?? task.agentId,
      sessionId,
      startedAt,
      durationMs: Date.now() - startedAt,
      status: "error",
      deliveryMode: "session",
      trigger,
      error: message
    });
    emitAutomationRuns();
    afterAutomationRun(task.id, runAgent?.id ?? task.agentId, { sessionId, startedAt, status: "error", error: message });
    post({ type: "automation-run", id: task.id, status: "error", taskName: task.name, runId, message });
  }
}

/**
 * 批准并移交：在规划会话所属 Agent + 工作区下新建前台会话，以所选模型按计划
 * 文档开始实施（runAutomationTask 同款纪律）。与自动化后台会话的对照：那是
 * skipActivate + unattended + noGenerationGuard；这里是默认激活 + 有人值守
 * （权限门、ask_question、代际竞争保护照常）。
 */
async function handoffPlanToNewSession(input: {
  source: SessionRuntimeRecord;
  plan: string;
  planPath?: string;
  title: string;
  model: { provider: string; id: string };
}): Promise<{ sessionId: string }> {
  const { source, model } = input;
  if (!modelRuntime) throw new Error("模型运行时不可用，无法移交");
  // 不再用全局 workspace/currentAgent 做守卫：计划批准必须按**规划会话自己**的
  // Agent + 工作区移交（分屏聚焦别的格/别的助手时也能成功）。
  const targetWorkspace = resolve(source.workspace);
  const targetAgent = source.agent;
  // 模型校验（自动化同款口径）：所选模型必须存在且已勾选，绝不静默回落默认模型。
  if (!modelRuntime.getModel(model.provider, model.id) || !isModelEnabled(model.provider, model.id, settings?.providers)) {
    throw new Error(`所选模型不可用（已删除或未勾选）：${model.provider}/${model.id}`);
  }
  const sessionDir = agentWorkspaceSessionDir(getAgentDir(), targetAgent.id, targetWorkspace);
  const manager = SessionManager.create(targetWorkspace, sessionDir);
  const sessionId = manager.getSessionId();
  // 默认激活：焦点切到实施会话（用户直接看到实施进展）；有人值守不传
  // unattended/noGenerationGuard——权限门与提问工具照常，与其他前台会话一致。
  await createSession(manager, {
    modelOverride: model,
    agentOverride: targetAgent,
    workspaceOverride: targetWorkspace
  });
  const record = liveSessions.get(sessionId);
  if (!record) throw new Error("实施会话创建失败");
  // 以计划标题命名新会话；对未持久化会话（首条助手消息前 JSONL 未落盘）的
  // appendSessionInfo 行为可能受限，命名失败只记日志不阻塞（锦上添花）。
  try {
    manager.appendSessionInfo(input.title);
  } catch (error) {
    void post({ type: "log", level: "warn", message: `为实施会话命名「${input.title}」失败：${errorText(error)}` });
  }
  // 复用完整命令语义：模型就绪/busy 守卫、todo 回合清空（新会话空表无副作用）、
  // busy/runStatus/beginTurn/emitState 与错误兜底全部照常。
  await handleCommand({
    type: "session.prompt",
    text: runtimePlanTools.buildPlanHandoffPrompt({ plan: input.plan, planPath: input.planPath, title: input.title }),
    sessionId
  });
  return { sessionId };
}

/** 创建并立即或延时派发一条工作台一次性后台任务（工作台快速派发与 AI `task_dispatch` 共用）。 */
/**
 * 自动收口被新一轮派单或续跑接替的待恢复失败记录：
 * 避免总控二次下发同名任务时，旧失败仍滞留在「需我处理」并与执行队列同时告警。
 */
function supersedePendingFailureRuns(
  target: PersonalTaskSupersedeTarget,
  now: number,
  feedback: string,
  excludeRunId?: string
): { sourceRunIds: string[]; maxRound: number } {
  const matched = automationRuns.filter((candidate) => (
    candidate.id !== excludeRunId
    && isPersonalRunNeedingRecovery(candidate)
    && isPersonalRunSupersededByTarget(candidate, target)
  ));
  if (matched.length === 0) return { sourceRunIds: [], maxRound: 0 };
  const sourceRunIds = matched.map((item) => item.id);
  const maxRound = matched.reduce((max, item) => Math.max(max, item.round ?? 1), 1);
  automationRuns = updateAutomationRunsBatch(getAgentDir(), sourceRunIds, {
    reviewState: "reworked",
    reviewedAt: now,
    feedback
  });
  emitAutomationRuns();
  return { sourceRunIds, maxRound };
}

/** 取消尚未启动的接替派单时，把此前自动收口的旧失败记录安全还原回 pending。 */
function restoreSupersededFailureRuns(taskId: string): void {
  const superseded = automationSupersededContexts.get(taskId);
  if (!superseded) return;
  automationSupersededContexts.delete(taskId);
  const restorableIds = superseded.sourceRunIds.filter((id) => automationRuns.find((run) => run.id === id)?.reviewState === "reworked");
  if (restorableIds.length === 0) return;
  automationRuns = updateAutomationRunsBatch(getAgentDir(), restorableIds, { reviewState: "pending" });
  emitAutomationRuns();
}

function dispatchAutomationTask(input: AutomationDispatchInput, fallbackAgentId?: string): { task: AutomationTask; queue: AutomationQueueState; proposed?: { id: string; mode: "observe" | "off" } } {
  const name = input.name.trim();
  const basePrompt = input.prompt.trim();
  const routingNote = input.routingNote?.trim();
  let prompt = routingNote ? `[路由备注（仅背景与约束）] ${routingNote}\n\n${basePrompt}` : basePrompt;
  const targetWorkspace = input.workspace?.trim() ? resolve(input.workspace.trim()) : "";
  if (!name) throw new Error("任务名称不能为空");
  if (!basePrompt) throw new Error("任务提示词不能为空");
  if (!targetWorkspace) throw new Error("派发后台任务需要有效的工作区路径");
  try {
    if (!statSync(targetWorkspace).isDirectory()) throw new Error("不是目录");
  } catch {
    throw new Error(`目标工作区不存在：${targetWorkspace}`);
  }
  // 跨工作区派单时，自动镜像源工作区 `.pidesktop/attachments/` 中被引用的附件到目标工作区，避免子助手 read ENOENT。
  const mirrored = mirrorPromptAttachmentsToWorkspace(prompt, input.sourceWorkspace, targetWorkspace, input.attachments);
  prompt = mirrored.prompt;
  if (mirrored.copied.length > 0) {
    void post({ type: "log", level: "info", message: `派单「${name}」已自动同步 ${mirrored.copied.length} 个附件至目标工作区：${mirrored.copied.join(", ")}` });
  }
  const requestedAgentId = input.agentId?.trim() || fallbackAgentId || currentAgent?.id || "default";
  const resolvedAgent = resolveAutomationAgent(settings?.agents ?? [], requestedAgentId);
  if (!resolvedAgent) throw new Error(`目标角色不存在或已归档：${requestedAgentId}`);
  const now = Date.now();
  const delaySeconds = typeof input.delaySeconds === "number" && Number.isFinite(input.delaySeconds) && input.delaySeconds > 0
    ? Math.round(input.delaySeconds)
    : 0;
  const schedule = delaySeconds > 0
    ? { kind: "after" as const, afterSeconds: delaySeconds, scheduledAt: now + delaySeconds * 1_000 }
    : { kind: "at" as const, scheduledAt: now };

  // 主动派单门禁（proactive: true）：off 忽略，observe 记录为拟派单建议卡供一键批准。
  if (input.proactive && settings?.personal?.enabled) {
    const proactiveMode = effectivePersonalProactiveMode(settings.personal);
    if (proactiveMode === "off" || proactiveMode === "observe") {
      const stubTask: AutomationTask = {
        id: `proposal-${randomUUID().slice(0, 8)}`,
        name,
        kind: "dispatch",
        schedule,
        prompt,
        agentId: resolvedAgent.id,
        workspace: targetWorkspace,
        accessMode: input.accessMode ?? effectivePersonalWorkerAccessMode(settings.personal),
        enabled: false,
        createdAt: now
      };
      if (proactiveMode === "observe" && personalReliability) {
        const proposal = personalReliability.addObserveProposal({
          name,
          prompt,
          workspace: targetWorkspace,
          agentId: resolvedAgent.id,
          agentName: resolvedAgent.name,
          accessMode: stubTask.accessMode,
          ...(routingNote ? { reason: routingNote } : {}),
          ...(input.gitTarget ? { gitTarget: input.gitTarget } : {}),
          source: "proactive"
        });
        post({ type: "im.proposal", proposal });
        emitPersonalStatus();
        return { task: stubTask, queue: buildAutomationQueueState(), proposed: { id: proposal.id, mode: "observe" } };
      }
      return { task: stubTask, queue: buildAutomationQueueState(), proposed: { id: stubTask.id, mode: "off" } };
    }
  }

  const raw = {
    name,
    kind: "dispatch" as const,
    schedule,
    prompt,
    agentId: resolvedAgent.id,
    workspace: targetWorkspace,
    ...(input.model ? { model: input.model } : {}),
    accessMode: input.accessMode ?? "full",
    ...(input.skillName ? { skillName: input.skillName } : {}),
    ...(input.subagentName ? { subagentName: input.subagentName } : {}),
    ...(input.teamMode === true ? { teamMode: true } : {}),
    ...(input.timeoutMinutes !== undefined ? { timeoutMinutes: input.timeoutMinutes } : {}),
    ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...(input.worktreeIsolation === true ? { worktreeIsolation: true } : {}),
    ...(input.gitTarget ? { gitTarget: input.gitTarget } : {}),
    enabled: true,
    createdAt: now
  };
  const task = normalizeAutomation(raw);
  if (!task) throw new Error("派发任务字段校验失败");
  upsertAutomation(automationStorePath(resolvedAgent.id), task);
  afterAutomationChange(resolvedAgent.id);
  if (task.replyTo?.batchId) {
    personalReliability?.registerBatchTask(task.replyTo.batchId, task.id, task.replyTo, now);
    emitPersonalStatus();
  }
  const superseded = supersedePendingFailureRuns(
    { taskId: task.id, taskName: task.name, agentId: task.agentId, workspace: task.workspace },
    now,
    `已由新派单「${task.name}」接替重跑`
  );
  if (superseded.sourceRunIds.length > 0) {
    automationSupersededContexts.set(task.id, {
      sourceRunIds: superseded.sourceRunIds,
      round: superseded.maxRound + 1
    });
  }
  if (delaySeconds === 0) {
    let dispatchedImmediately = false;
    if (automationScheduler) {
      const enqueued = automationScheduler.enqueue(task, "dispatch");
      if (!enqueued.accepted) restoreSupersededFailureRuns(task.id);
      else dispatchedImmediately = true;
    } else {
      dispatchedImmediately = true;
      void runAutomationTask(task, "dispatch").catch((error: unknown) => {
        post({ type: "automation-run", id: task.id, status: "error", taskName: task.name, message: errorText(error) });
      });
    }
    if (dispatchedImmediately && task.replyTo?.sessionId) {
      const replyOwner = liveSessions.get(task.replyTo.sessionId);
      if (replyOwner?.personalMode) replyOwner.personalDispatchedInTurn = true;
    }
  }
  return { task, queue: buildAutomationQueueState() };
}

/** 看板验收打回续跑 / 一键重试恢复：把原记录标为 reworked，并以高优先级插队（享 +1 交互槽位）在原后台会话续跑。 */
function rejectAndReworkAutomationRun(
  runId: string,
  feedback: string,
  replyToOverride?: AutomationReplyTarget,
  options: { isRetry?: boolean } = {}
): { runId: string; taskId: string; taskName: string; round: number } {
  const trimmed = feedback.trim();
  if (!trimmed) throw new Error("请填写打回修改意见");
  const run = automationRuns.find((candidate) => candidate.id === runId);
  if (!run) throw new Error("运行记录不存在（可能已被裁剪）");
  if (run.status === "skipped") throw new Error("已跳过的记录无法打回续跑");
  const linkedTask = automationTasks.find((candidate) => candidate.id === run.taskId);
  const targetWorkspace = run.workspace || linkedTask?.workspace;
  if (!targetWorkspace || !isAbsolute(targetWorkspace)) throw new Error("该运行缺少有效工作区，无法打回续跑");
  try {
    if (!statSync(targetWorkspace).isDirectory()) throw new Error("不是目录");
  } catch {
    throw new Error(`工作区目录不存在：${targetWorkspace}`);
  }
  const resolvedAgent = resolveAutomationAgent(settings?.agents ?? [], run.agentId);
  if (!resolvedAgent) throw new Error(`执行助手不存在或已归档：${run.agentId}`);

  const nextRound = (run.round ?? 1) + 1;
  const reworkTaskId = `rework:${run.id}:${nextRound}`;
  const now = Date.now();
  const rawEffectiveReplyTo = replyToOverride ?? linkedTask?.replyTo ?? (run.reportedToPersonal && settings?.personal?.enabled ? resolveLivePersonalReplyTarget() : undefined);
  const effectiveReplyTo = rawEffectiveReplyTo?.source === "personal" && rawEffectiveReplyTo.sessionId === "personal-main"
    ? resolveLivePersonalReplyTarget(rawEffectiveReplyTo)
    : rawEffectiveReplyTo;
  const resolvedWorkspace = resolve(targetWorkspace);
  const reworkAccessMode: AccessMode = effectiveReplyTo?.source === "personal"
    ? resolvePersonalReworkAccessMode(settings?.personal, resolvedWorkspace)
    : (linkedTask?.accessMode ?? "full");
  const reworkTask: AutomationTask = {
    id: reworkTaskId,
    name: run.taskName,
    kind: "dispatch",
    schedule: { kind: "at", scheduledAt: now },
    prompt: options.isRetry && linkedTask?.prompt ? linkedTask.prompt : trimmed,
    agentId: resolvedAgent.id,
    workspace: resolvedWorkspace,
    ...(linkedTask?.model ? { model: linkedTask.model } : {}),
    accessMode: reworkAccessMode,
    ...(run.teamMode || linkedTask?.teamMode ? { teamMode: true } : {}),
    ...(linkedTask?.timeoutMinutes !== undefined ? { timeoutMinutes: linkedTask.timeoutMinutes } : {}),
    ...(effectiveReplyTo ? { replyTo: effectiveReplyTo } : {}),
    ...(run.worktreePath || linkedTask?.worktreeIsolation ? { worktreeIsolation: true } : {}),
    enabled: true,
    createdAt: now
  };

  automationRuns = updateAutomationRun(getAgentDir(), run.id, {
    reviewState: "reworked",
    reviewedAt: now,
    feedback: trimmed
  });
  emitAutomationRuns();
  const extraSuperseded = supersedePendingFailureRuns(
    { taskId: run.taskId, sessionId: run.sessionId, taskName: run.taskName, agentId: run.agentId, workspace: resolvedWorkspace },
    now,
    trimmed,
    run.id
  );
  if (extraSuperseded.sourceRunIds.length > 0) {
    automationSupersededContexts.set(reworkTaskId, {
      sourceRunIds: extraSuperseded.sourceRunIds,
      round: nextRound
    });
  }

  let resumeContext: string | undefined;
  try {
    const priorTodos = run.sessionId ? createTodoStore(sessionTodosPath(run.sessionId, run.agentId), () => {}).list() : [];
    const built = buildResumeCheckpointSummary(priorTodos, run.changedFiles);
    if (built) resumeContext = built;
  } catch {
    // 读取历史 todo 失败不影响续跑
  }
  const ctxEntry: AutomationReworkContext = {
    sourceRunId: run.id,
    originalTaskId: run.taskId,
    sessionId: run.sessionId,
    feedback: trimmed,
    round: nextRound,
    ...(options.isRetry ? { isRetry: true } : {}),
    ...(run.worktreePath ? { worktreePath: run.worktreePath } : {}),
    ...(run.worktreeBranch ? { worktreeBranch: run.worktreeBranch } : {}),
    ...(resumeContext ? { resumeContext } : {})
  };
  automationReworkContexts.set(reworkTaskId, ctxEntry);
  personalReliability?.saveReworkContext({
    reworkTaskId,
    sourceRunId: run.id,
    originalTaskId: run.taskId,
    ...(run.sessionId ? { sessionId: run.sessionId } : {}),
    feedback: trimmed,
    round: nextRound,
    createdAt: now
  });

  if (automationScheduler) {
    const queued = automationScheduler.enqueue(reworkTask, "manual", { priority: "high" });
    if (!queued.accepted) {
      automationReworkContexts.delete(reworkTaskId);
      restoreSupersededFailureRuns(reworkTaskId);
      personalReliability?.deleteReworkContext(reworkTaskId);
      automationRuns = updateAutomationRun(getAgentDir(), run.id, { reviewState: "pending" });
      emitAutomationRuns();
      throw new Error(queued.reason ?? "任务已在排队中");
    }
  } else {
    void runAutomationTask(reworkTask, "manual").catch((error: unknown) => {
      post({ type: "automation-run", id: run.taskId, status: "error", taskName: run.taskName, message: errorText(error) });
    });
  }
  return { runId: run.id, taskId: run.taskId, taskName: run.taskName, round: nextRound };
}

/** 一键重试失败/重启中断/受阻的后台任务（带 recovery note 恢复原会话并按高优先级插队）。 */
function retryAutomationRun(runId: string): { runId: string; taskId: string; taskName: string; round: number } {
  const run = automationRuns.find((candidate) => candidate.id === runId);
  if (!run) throw new Error("运行记录不存在（可能已被裁剪）");
  const recoveryHint = run.interrupted
    ? "应用重启导致上一轮中断，请先检查目录与 git 现状，继续完成剩余工作"
    : run.error
      ? `上一轮执行失败（${run.error.slice(0, 120)}），请核对现状并重试完成`
      : "请核对当前工作区进展并重试完成任务";
  return rejectAndReworkAutomationRun(runId, recoveryHint, undefined, { isRetry: true });
}

/** 绑定到某 Agent 的自动化工具上下文（会话内 automation_* / task_* 工具用）。 */
function automationToolContextFor(
  agentId: string,
  session: AutomationSessionInfo,
  sessionOptions?: { personalMode?: boolean; unattended?: boolean; hasWorkerReport?: boolean; imSessionKey?: () => string | undefined }
): AutomationToolContext {
  const sessionBinding = (): Partial<AutomationTask> => ({
    ...(session.id ? { sessionId: session.id } : {}),
    ...(session.path ? { sessionPath: session.path } : {}),
    ...(session.title ? { sessionTitle: session.title } : {}),
    ...(session.workspace ? { workspace: session.workspace } : {})
  });
  return {
    getSession: () => ({ id: session.id, path: session.path, title: session.title, workspace: session.workspace }),
    addTask: (input: AutomationCreateInput) => {
      const targetAgentId = input.agentId?.trim() || agentId;
      const targetAgent = resolveAutomationAgentProfile(targetAgentId, { allowPersonalSession: input.target === "session" });
      if (!targetAgent) throw new Error(`目标角色不存在或已归档：${targetAgentId}`);
      const raw = {
        name: input.name,
        kind: "schedule" as const,
        schedule: input.schedule,
        prompt: input.prompt,
        agentId: targetAgent.id,
        ...(input.target === "session" ? sessionBinding() : {}),
        ...(input.target !== "session" ? { workspace: input.workspace ?? session.workspace } : {}),
        ...(input.model ? { model: input.model } : {}),
        accessMode: input.accessMode ?? "full",
        ...(input.skillName ? { skillName: input.skillName } : {}),
        ...(input.subagentName ? { subagentName: input.subagentName } : {}),
        ...(input.teamMode === true ? { teamMode: true } : {}),
        ...(input.timeoutMinutes !== undefined ? { timeoutMinutes: input.timeoutMinutes } : {}),
        ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
        ...(input.sessionPolicy ? { sessionPolicy: input.sessionPolicy } : {}),
        ...(input.misfirePolicy ? { misfirePolicy: input.misfirePolicy } : {}),
        ...(input.silentWhenNoChange === true ? { silentWhenNoChange: true } : {}),
        enabled: true,
        createdAt: Date.now()
      };
      const task = normalizeAutomation(raw);
      if (!task) throw new Error("任务字段校验失败");
      const tasks = upsertAutomation(automationStorePath(targetAgent.id), task);
      afterAutomationChange(targetAgent.id);
      return { task, tasks };
    },
    updateTask: (id: string, patch: AutomationUpdateInput) => {
      const all = readAllAutomations(getAgentDir());
      const existing = all.find((candidate) => candidate.id === id);
      if (!existing) return undefined;
      const raw = {
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
        ...(patch.schedule !== undefined ? { schedule: patch.schedule, completedAt: undefined, enabled: true } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.accessMode !== undefined ? { accessMode: patch.accessMode } : {}),
        ...(patch.skillName !== undefined ? { skillName: patch.skillName || undefined } : {}),
        ...(patch.subagentName !== undefined ? { subagentName: patch.subagentName || undefined } : {}),
        ...(patch.teamMode !== undefined ? { teamMode: patch.teamMode || undefined } : {}),
        ...(patch.timeoutMinutes !== undefined ? { timeoutMinutes: patch.timeoutMinutes } : {}),
        ...(patch.maxRetries !== undefined ? { maxRetries: patch.maxRetries || undefined } : {}),
        ...(patch.sessionPolicy !== undefined ? { sessionPolicy: patch.sessionPolicy } : {}),
        ...(patch.misfirePolicy !== undefined ? { misfirePolicy: patch.misfirePolicy } : {}),
        ...(patch.silentWhenNoChange !== undefined ? { silentWhenNoChange: patch.silentWhenNoChange || undefined } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.enabled === true ? { completedAt: undefined } : {}),
        ...(patch.target === "session" ? sessionBinding() : patch.target === "background" ? { sessionId: undefined, sessionPath: undefined, sessionTitle: undefined } : {})
      };
      const task = normalizeAutomation(raw);
      if (!task) throw new Error("任务字段校验失败");
      const tasks = upsertAutomation(automationStorePath(existing.agentId), task);
      afterAutomationChange(existing.agentId);
      return { task, tasks };
    },
    listTasks: () => readAllAutomations(getAgentDir()),
    removeTask: (id) => {
      const all = readAllAutomations(getAgentDir());
      const task = all.find((candidate) => candidate.id === id);
      if (!task) return all;
      automationScheduler?.cancelQueued(id);
      deleteAutomation(automationStorePath(task.agentId), id);
      afterAutomationChange(task.agentId);
      return readAllAutomations(getAgentDir());
    },
    setTaskEnabled: (id, enabled) => {
      const all = readAllAutomations(getAgentDir());
      const task = all.find((candidate) => candidate.id === id);
      if (!task) return all;
      if (!enabled) automationScheduler?.cancelQueued(id);
      toggleAutomation(automationStorePath(task.agentId), id, enabled);
      afterAutomationChange(task.agentId);
      return readAllAutomations(getAgentDir());
    },
    runTaskNow: async (id) => {
      const task = readAllAutomations(getAgentDir()).find((candidate) => candidate.id === id);
      if (!task) return { ok: false, message: `未找到任务 ${id}` };
      try {
        if (automationScheduler) {
          const res = automationScheduler.enqueue(task, "manual");
          if (!res.accepted) return { ok: false, message: res.reason ?? "任务已在队列中" };
          return {
            ok: true,
            message: task.sessionId
              ? `已将任务 ${id} 加入执行队列，即将投递到关联会话。`
              : `已将任务 ${id} 加入工作台执行队列（可用 task_status 查看进展）。`
          };
        }
        await runAutomationTask(task, "manual");
        return {
          ok: true,
          message: task.sessionId
            ? `已把任务 ${id} 的提醒投递到关联会话（结果见该会话）。`
            : `已触发任务 ${id} 运行（结果见工作台运行记录）。`
        };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    dispatchTask: (input) => dispatchAutomationTask(input, agentId),
    getQueueState: () => buildAutomationQueueState(),
    listRuns: (taskId, limit = 10) => (taskId ? automationRuns.filter((run) => run.taskId === taskId) : automationRuns).slice(0, limit),
    modelAvailable: (provider, id) => Boolean(modelRuntime && modelRuntime.getModel(provider, id) && isModelEnabled(provider, id, settings?.providers)),
    ...(sessionOptions?.unattended
      ? {
          allowSessionTarget: false,
          disallowSessionTargetReason: sessionOptions.hasWorkerReport
            ? "后台派发执行会话不支持创建「会话内投递（target=\"session\"）」任务：当前工单回合结束后会立刻结算归档并释放工作区锁。若需等待长任务稍后复查，请通过 worker_report(state=\"partial\", summary=\"...\") 说明当前进度与建议复查时间交由总控调度，或改传 target=\"background\" 创建独立定时任务。"
            : "后台执行会话不支持创建「会话内投递（target=\"session\"）」任务：当前工单回合结束后会立刻结算并释放锁。如需独立周期/延时任务，请显式传 target=\"background\"。"
        }
      : {}),
    ...(sessionOptions?.personalMode
      ? {
          defaultDispatchAccessMode: () => effectivePersonalWorkerAccessMode(settings?.personal),
          dispatchReplyTo: () => {
            if (webhookTriageSessionIds.has(session.id)) {
              const mainReply = resolveLivePersonalReplyTarget({ sessionId: "personal-main", source: "personal" });
              return {
                ...mainReply,
                batchId: `wh-batch-${randomUUID().slice(0, 8)}`
              };
            }
            const ownerRecord = liveSessions.get(session.id);
            let batchId: string | undefined;
            if (ownerRecord?.personalMode) {
              if (!ownerRecord.personalDispatchTurnBatchId) {
                ownerRecord.personalDispatchTurnBatchId = `batch-${randomUUID().slice(0, 8)}`;
              }
              batchId = ownerRecord.personalDispatchTurnBatchId;
            }
            return {
              sessionId: session.id,
              ...(session.path ? { sessionPath: session.path } : {}),
              agentId,
              ...(sessionOptions.imSessionKey?.() ? { imSessionKey: sessionOptions.imSessionKey() } : {}),
              source: "personal" as const,
              ...(batchId ? { batchId } : {})
            };
          },
          personalDispatchGuard: () => ({
            homeDir: personalHomeDir(),
            personalAgentId: agentId,
            ...(settings?.personal?.allowedAgentIds?.length ? { allowedAgentIds: settings.personal.allowedAgentIds } : {}),
            routeAccessModeFor: (targetWorkspace) =>
              findPersonalRouteByWorkspace(settings?.personal?.routes, targetWorkspace)?.accessMode
              ?? resolveWorkspaceGroupContext(targetWorkspace)?.group.accessMode,
            routeWorktreeFor: (targetWorkspace) => {
              const route = findPersonalRouteByWorkspace(settings?.personal?.routes, targetWorkspace);
              if (route?.worktreeIsolation !== undefined) return route.worktreeIsolation;
              return resolveWorkspaceGroupContext(targetWorkspace)?.group.worktreeIsolation;
            }
          })
        }
      : {})
  };
}

// —— Personal Agent 模式（单入口个人总控 + 后台工作区任务闭环）——

/** 切入 Personal 模式前的工作台上下文快照：切回工作台时无缝恢复原会话与工作区。 */
let lastWorkbenchContext: { workspace?: string; sessionId?: string; agentId?: string } | undefined;

/** 个人总控中性主目录路径（纯路径计算，不触发 mkdir）。 */
function personalHomeDirPath(): string {
  return join(getAgentDir(), PERSONAL_HOME_DIR_NAME);
}

/** 判断候选路径是否指向个人总控中性主目录（`<agentDir>/personal-home`）。 */
function isPersonalHomeWorkspace(candidate: string | undefined): boolean {
  return isPersonalHomePath(candidate, personalHomeDirPath());
}

/** 个人总控中性主目录（`<agentDir>/personal-home`，避免污染业务代码仓库）。 */
function personalHomeDir(): string {
  const dir = personalHomeDirPath();
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 解析退出 Personal 模式时应恢复的工程工作台目录（严格排除 `personal-home`）。 */
function resolveWorkbenchRestoreWorkspace(): string | undefined {
  const defaultWorkspacePath = resolveDefaultWorkspace(getAgentDir(), settings?.defaultWorkspace);
  const startupFallback = resolveStartupWorkspace({
    ...(settings?.lastWorkspace ? { lastWorkspace: settings.lastWorkspace } : {}),
    ...(settings?.agentWorkspaces ? { agentWorkspaces: settings.agentWorkspaces } : {}),
    agentId: activeAgent().id,
    ...(settings?.workspace ? { legacyWorkspace: resolve(settings.workspace) } : {}),
    defaultWorkspace: defaultWorkspacePath,
    excludeWorkspaces: [personalHomeDirPath()]
  });
  const picked = pickWorkbenchRestoreWorkspace({
    personalHomeDir: personalHomeDirPath(),
    lastWorkbenchWorkspace: lastWorkbenchContext?.workspace,
    currentWorkspace: workspace,
    recentWorkspaces,
    fallbackWorkspace: startupFallback,
    isExcluded: (path) => Boolean(findGroupByHomeWorkspace(workspaceGroups, path)),
    isDirectory: (path) => {
      try {
        return statSync(resolve(path)).isDirectory();
      } catch {
        return false;
      }
    }
  });
  if (!picked) return agentDefaultWorkspace();
  const resolved = resolve(picked);
  return resolved.toLowerCase() === defaultWorkspacePath.toLowerCase()
    ? agentDefaultWorkspace()
    : resolved;
}

/** 获取带引用级记忆化的派单智能工作区快照，避免高频 roster_list 重复聚合。 */
function getPersonalDispatchIntelSnapshot(now = Date.now()): Map<string, WorkspaceDispatchIntel> {
  const agents = settings?.agents ?? [];
  const allowList = settings?.personal?.allowedAgentIds;
  const allowKey = allowList && allowList.length > 0 ? allowList.join(",") : "";
  const revision = personalDispatchIntel?.revision() ?? 0;
  const nowBucket = Math.floor(now / 60_000);
  if (
    dispatchIntelSnapshotCache
    && dispatchIntelSnapshotCache.runs === automationRuns
    && dispatchIntelSnapshotCache.sessions === currentSessions
    && dispatchIntelSnapshotCache.agents === agents
    && dispatchIntelSnapshotCache.allowKey === allowKey
    && dispatchIntelSnapshotCache.revision === revision
    && dispatchIntelSnapshotCache.nowBucket === nowBucket
  ) {
    return dispatchIntelSnapshotCache.map;
  }
  const input = {
    runs: automationRuns,
    sessions: currentSessions,
    agents,
    ...(allowList ? { allowList } : {}),
    now
  };
  const map = personalDispatchIntel
    ? personalDispatchIntel.snapshot(input)
    : computeDispatchIntelSnapshot(input);
  dispatchIntelSnapshotCache = {
    runs: automationRuns,
    sessions: currentSessions,
    agents,
    allowKey,
    revision,
    nowBucket,
    map
  };
  return map;
}

/** 构造设置页「已学习的派单偏好」只读快照（只展示有学习记录或工作台先验的工作区）。 */
function buildPersonalIntelWorkspaces(now = Date.now()): PersonalDispatchIntelWorkspace[] {
  const homeKey = normalizePersonalWorkspaceKey(personalHomeDir());
  const intelSnap = getPersonalDispatchIntelSnapshot(now);
  const pathByKey = new Map<string, string>();
  const registerPath = (rawPath?: string): void => {
    if (!rawPath?.trim()) return;
    const resolved = resolve(rawPath.trim());
    const key = normalizePersonalWorkspaceKey(resolved);
    if (key === homeKey || pathByKey.has(key)) return;
    pathByKey.set(key, resolved);
  };
  for (const route of settings?.personal?.routes ?? []) registerPath(route.workspace);
  for (const item of recentWorkspaces) registerPath(item.path);
  registerPath(resolveDefaultWorkspace(getAgentDir(), settings?.defaultWorkspace));
  if (lastWorkbenchContext?.workspace) registerPath(lastWorkbenchContext.workspace);
  for (const intel of intelSnap.values()) {
    if (intel.workspace) registerPath(intel.workspace);
  }

  const list: PersonalDispatchIntelWorkspace[] = [];
  for (const [key, intel] of intelSnap.entries()) {
    if (key === homeKey) continue;
    if (intel.topAgents.length === 0 && intel.hotDirs.length === 0 && intel.recentTasks.length === 0 && intel.notes.length === 0) {
      continue;
    }
    const workspacePath = pathByKey.get(key) ?? (intel.workspace ? resolve(intel.workspace) : key);
    let exists = false;
    try { exists = statSync(workspacePath).isDirectory(); } catch { exists = false; }
    const summary = exists ? runtimePersonal.inspectWorkspaceSummary(workspacePath) : undefined;
    list.push({
      workspace: workspacePath,
      name: basename(workspacePath) || workspacePath,
      exists,
      ...(summary ? { summary } : {}),
      topAgents: intel.topAgents,
      ...(intel.hotDirs.length > 0 ? { hotDirs: intel.hotDirs } : {}),
      ...(intel.recentTasks.length > 0 ? { recentTasks: intel.recentTasks } : {}),
      ...(intel.notes.length > 0 ? { notes: intel.notes } : {}),
      activity: intel.activity
    });
  }
  list.sort((a, b) => b.activity - a.activity || a.name.localeCompare(b.name));
  return list;
}

/** Personal Agent 专属编排工具上下文（实时读名录、读报告、原会话续跑、取消任务）。 */
function personalToolContextFor(
  agentId: string,
  session: AutomationSessionInfo,
  imSessionKey: () => string | undefined
): runtimePersonal.PersonalToolContext {
  const homeDir = personalHomeDir();
  const homeKey = normalizePersonalWorkspaceKey(homeDir);
  const buildReplyTo = (): AutomationReplyTarget => ({
    sessionId: session.id,
    ...(session.path ? { sessionPath: session.path } : {}),
    agentId,
    ...(imSessionKey() ? { imSessionKey: imSessionKey() } : {}),
    source: "personal"
  });
  return {
    homeWorkspace: () => settings?.personal?.homeWorkspace,
    listGroups: () => {
      const intelSnap = getPersonalDispatchIntelSnapshot();
      return workspaceGroups.map((group) => {
        const members: runtimePersonal.PersonalRosterWorkspace[] = group.workspaces.map((rawPath) => {
          const resolved = resolve(rawPath);
          const key = normalizePersonalWorkspaceKey(resolved);
          let exists = false;
          try { exists = statSync(resolved).isDirectory(); } catch { exists = false; }
          const summary = exists ? runtimePersonal.inspectWorkspaceSummary(resolved) : undefined;
          const compactSummary = exists ? runtimePersonal.inspectWorkspaceCompactSummary(resolved) : undefined;
          const intel = intelSnap.get(key);
          return {
            name: basename(resolved) || resolved,
            path: resolved,
            exists,
            ...(summary ? { summary } : {}),
            ...(compactSummary ? { compactSummary } : {}),
            ...(intel && intel.topAgents.length > 0 ? { topAgents: intel.topAgents } : {}),
            ...(intel && intel.hotDirs.length > 0 ? { hotDirs: intel.hotDirs } : {}),
            ...(intel && intel.recentTasks.length > 0 ? { recentTasks: intel.recentTasks } : {}),
            ...(intel && intel.notes.length > 0 ? { notes: intel.notes } : {}),
            ...(intel && intel.activity > 0 ? { activity: intel.activity } : {})
          };
        });
        const memoryTitles = peekGroupMemoryTitles(workspaceGroupMemoryDbPath(getAgentDir(), group.id), 3);
        return {
          id: group.id,
          name: group.name,
          aliases: group.aliases,
          ...(group.note ? { note: group.note } : {}),
          homeWorkspace: group.homeWorkspace ?? resolve(workspaceGroupHomeDir(getAgentDir(), group.id)),
          ...(group.defaultAgentId ? { defaultAgentId: group.defaultAgentId } : {}),
          ...(group.accessMode ? { accessMode: group.accessMode } : {}),
          ...(group.worktreeIsolation ? { worktreeIsolation: true } : {}),
          ...(memoryTitles.length > 0 ? { memoryTitles } : {}),
          members
        };
      });
    },
    listRoutes: () => settings?.personal?.routes ?? [],
    allowedAgentIds: () => settings?.personal?.allowedAgentIds,
    listAgents: () => {
      const agents = filterPersonalDispatchAgents(settings?.agents ?? [], settings?.personal);
      const skillsByWorkspace = new Map<string, readonly SkillSummary[]>();
      return agents.map((candidate) => {
        const recentRunForAgent = automationRuns.find(
          (run) => run.agentId === candidate.id && run.status !== "skipped" && run.workspace && normalizePersonalWorkspaceKey(run.workspace) !== homeKey
        );
        const recentSessionForAgent = currentSessions.find(
          (item) => item.agentId === candidate.id && normalizePersonalWorkspaceKey(item.workspace) !== homeKey
        );
        const boundWorkspace = settings?.agentWorkspaces?.[candidate.id]
          ?? recentRunForAgent?.workspace
          ?? recentSessionForAgent?.workspace;
        const capabilities = runtimePersonal.summarizeAgentCapabilities(candidate);
        const candidateSkillSummaries = runtimeSkills.resolveSkillsForWorkspace(
          boundWorkspace,
          homeDir,
          (ws) => workspaceResources.load(ws).skillSummaries,
          skillsByWorkspace
        );
        const skills = candidateSkillSummaries.length > 0
          ? runtimeSkills.activeSkillsFor(candidateSkillSummaries, candidate).map((skill) => skill.name)
          : [];
        const recentTasks: string[] = [];
        for (const run of automationRuns) {
          if (run.agentId !== candidate.id || run.status === "skipped") continue;
          const label = run.taskName.trim();
          if (label && !recentTasks.includes(label)) {
            recentTasks.push(label);
            if (recentTasks.length >= 3) break;
          }
        }
        return {
          id: candidate.id,
          name: candidate.name,
          description: candidate.description,
          ...(candidate.defaultModel ? { defaultModel: `${candidate.defaultModel.provider}/${candidate.defaultModel.id}` } : {}),
          ...(boundWorkspace ? { boundWorkspace } : {}),
          ...(capabilities.length > 0 ? { capabilities } : {}),
          ...(skills.length > 0 ? { skills } : {}),
          ...(recentTasks.length > 0 ? { recentTasks } : {})
        };
      });
    },
    listWorkspaces: () => {
      const seen = new Set<string>();
      const results: runtimePersonal.PersonalRosterWorkspace[] = [];
      const intelSnap = getPersonalDispatchIntelSnapshot();
      const addCandidate = (rawPath?: string): void => {
        if (!rawPath?.trim()) return;
        const resolved = resolve(rawPath.trim());
        const key = normalizePersonalWorkspaceKey(resolved);
        if (key === homeKey || seen.has(key)) return;
        seen.add(key);
        let exists = false;
        try { exists = statSync(resolved).isDirectory(); } catch { exists = false; }
        const summary = exists ? runtimePersonal.inspectWorkspaceSummary(resolved) : undefined;
        const compactSummary = exists ? runtimePersonal.inspectWorkspaceCompactSummary(resolved) : undefined;
        const intel = intelSnap.get(key);
        results.push({
          name: basename(resolved) || resolved,
          path: resolved,
          exists,
          ...(summary ? { summary } : {}),
          ...(compactSummary ? { compactSummary } : {}),
          ...(intel && intel.topAgents.length > 0 ? { topAgents: intel.topAgents } : {}),
          ...(intel && intel.hotDirs.length > 0 ? { hotDirs: intel.hotDirs } : {}),
          ...(intel && intel.recentTasks.length > 0 ? { recentTasks: intel.recentTasks } : {}),
          ...(intel && intel.notes.length > 0 ? { notes: intel.notes } : {}),
          ...(intel && intel.activity > 0 ? { activity: intel.activity } : {})
        });
      };
      for (const group of workspaceGroups) {
        for (const member of group.workspaces) addCandidate(member);
      }
      for (const route of settings?.personal?.routes ?? []) addCandidate(route.workspace);
      for (const item of recentWorkspaces) addCandidate(item.path);
      addCandidate(resolveDefaultWorkspace(getAgentDir(), settings?.defaultWorkspace));
      if (lastWorkbenchContext?.workspace) addCandidate(lastWorkbenchContext.workspace);
      for (const intel of intelSnap.values()) {
        if (intel.workspace) addCandidate(intel.workspace);
      }
      return results;
    },
    listSshHosts: async () => {
      if (settings?.ssh?.enabled === false) return [];
      try {
        const res = await requestSshAutomation(session.id, { op: "hosts" }, 2_500);
        if (!res.ok || res.data.kind !== "hosts") return [];
        const groupNameById = new Map(res.data.groups.map((g) => [g.id, g.name]));
        const connectedIds = new Set(res.data.connections.map((c) => c.hostId));
        return res.data.hosts.map((h) => ({
          id: h.id,
          name: h.name,
          host: h.host,
          port: h.port,
          username: h.username,
          ...(h.groupId && groupNameById.get(h.groupId) ? { groupName: groupNameById.get(h.groupId) } : {}),
          ...(connectedIds.has(h.id) ? { connected: true } : {})
        }));
      } catch {
        return [];
      }
    },
    workerAccessMode: () => effectivePersonalWorkerAccessMode(settings?.personal),
    findRun: ({ runId, taskId }) => resolvePersonalTargetRun(automationRuns, {
      runId,
      taskId,
      fallbackLatest: true,
      excludeSkipped: false
    }),
    readRunFullReport: (run) => {
      const live = run.sessionId ? liveSessions.get(run.sessionId) : undefined;
      if (live) {
        const text = lastAssistantText(live);
        if (text) return text;
      }
      return run.preview;
    },
    followupTask: async (input) => {
      const mode: runtimePersonal.PersonalFollowupMode = input.mode === "steer" ? "steer" : "followUp";
      const effectiveTaskId = input.taskId?.trim() || extractSyntheticQuestionTaskId(input.runId);
      const snap = automationScheduler?.snapshot();

      // 1) 运行中：直接向活跃后台会话注入 steer / followUp（同一回合内无缝生效并统一回报）。
      const matchActive = snap?.active.find((entry) => {
        if (effectiveTaskId && entry.task.id === effectiveTaskId) return true;
        const rw = automationReworkContexts.get(entry.task.id);
        if (rw && effectiveTaskId && rw.originalTaskId === effectiveTaskId) return true;
        if (rw && input.runId && rw.sourceRunId === input.runId) return true;
        return false;
      });
      const activeTaskId = matchActive?.task.id ?? (effectiveTaskId && automationRunSessions.has(effectiveTaskId) ? effectiveTaskId : undefined);
      if (activeTaskId) {
        const runningSessionId = automationRunSessions.get(activeTaskId);
        const live = runningSessionId ? liveSessions.get(runningSessionId) : undefined;
        if (live && runActive(live)) {
          const currentReport = automationWorkerReports.get(activeTaskId);
          if (currentReport?.humanQuestion) {
            automationWorkerReports.set(activeTaskId, { ...currentReport, humanQuestion: undefined, questionOptions: undefined });
            emitAutomationQueue();
          }
          // 同步刷新会话权限至当前路由/全局上限，避免总控口头拍板后仍困在首次只读降权模式。
          live.accessModeOverride = resolvePersonalReworkAccessMode(settings?.personal, live.workspace);
          const injectedText = `[个人总控${mode === "steer" ? "实时纠偏" : "追加指令"}]\n${input.feedback}`;
          await live.session.prompt(injectedText, { streamingBehavior: mode });
          emitState();
          emitPaneStateFor(live);
          const taskName = matchActive?.task.name
            ?? automationTasks.find((candidate) => candidate.id === activeTaskId)?.name
            ?? activeTaskId;
          return { delivery: mode, taskId: activeTaskId, taskName, sessionId: live.session.sessionId };
        }
      }

      // 2) 排队中（尚未启动）：把追加说明并入待执行任务 prompt，启动后一次性落实。
      const matchQueued = snap?.queued.find((entry) => {
        if (effectiveTaskId && entry.task.id === effectiveTaskId) return true;
        const rw = automationReworkContexts.get(entry.task.id);
        if (rw && effectiveTaskId && rw.originalTaskId === effectiveTaskId) return true;
        if (rw && input.runId && rw.sourceRunId === input.runId) return true;
        return false;
      });
      if (matchQueued && automationScheduler) {
        const updated = automationScheduler.appendQueuedPrompt(matchQueued.task.id, input.feedback);
        const rw = automationReworkContexts.get(matchQueued.task.id);
        if (rw) rw.feedback = `${rw.feedback}\n\n[总控补充要求]\n${input.feedback}`;
        if (updated) {
          return { delivery: "queued", taskId: updated.id, taskName: updated.name };
        }
      }

      // 3) 已结束（或刚结束的竞态兜底）：优先按 runId 定位，未命中时自动回退到 taskId（兼容旧合成 question-* runId）。
      const targetRun = resolvePersonalTargetRun(automationRuns, {
        runId: input.runId,
        taskId: effectiveTaskId
      });
      if (!targetRun) {
        throw new Error(`未找到可追加或续跑的后台任务（${effectiveTaskId ?? input.runId ?? ""}）`);
      }
      const started = rejectAndReworkAutomationRun(targetRun.id, input.feedback, buildReplyTo());
      return { delivery: "rework", ...started };
    },
    cancelTask: (taskId) => {
      const cancelledQueued = automationScheduler?.cancelQueued(taskId) ?? false;
      const runningSessionId = automationRunSessions.get(taskId);
      if (runningSessionId) {
        void handleCommand({ type: "session.abort", sessionId: runningSessionId }).catch(() => {});
        return { stopped: true, message: `已请求停止后台任务 #${taskId}。` };
      }
      if (cancelledQueued) {
        automationReworkContexts.delete(taskId);
        restoreSupersededFailureRuns(taskId);
        personalReliability?.deleteReworkContext(taskId);
        markCancelledBatchTask(taskId);
        return { stopped: true, message: `已将排队中的后台任务 #${taskId} 移出队列。` };
      }
      return { stopped: false, message: `后台任务 #${taskId} 当前未在运行或排队中。` };
    },
    upsertRoute: (input) => {
      const resolvedWs = resolve(input.workspace.trim());
      const wsKey = normalizePersonalWorkspaceKey(resolvedWs);
      if (wsKey === homeKey || wsKey.startsWith(`${homeKey}/`)) {
        throw new Error("不能将 personal-home 目录登记为业务项目路由");
      }
      try {
        if (!statSync(resolvedWs).isDirectory()) throw new Error("不是目录");
      } catch {
        throw new Error(`工作区目录不存在：${resolvedWs}`);
      }
      let targetAgentId = input.agentId?.trim();
      if (targetAgentId) {
        if (targetAgentId === PERSONAL_BUILTIN_AGENT_ID) {
          throw new Error("默认派发助手不能指定为个人总控自身");
        }
        const allowed = filterPersonalDispatchAgents(settings?.agents ?? [], settings?.personal);
        if (!allowed.some((candidate) => candidate.id === targetAgentId)) {
          throw new Error(`助手「${targetAgentId}」不存在或不在可调度白名单内`);
        }
      } else {
        targetAgentId = undefined;
      }
      const existingRoutes = settings?.personal?.routes ?? [];
      const existing = existingRoutes.find((item) => normalizePersonalWorkspaceKey(item.workspace) === wsKey);
      const mergedAliases = input.aliases ?? existing?.aliases ?? [];
      const route = {
        id: existing?.id ?? `route-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: input.name.trim(),
        aliases: mergedAliases,
        workspace: resolvedWs,
        ...(targetAgentId ? { agentId: targetAgentId } : {}),
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        // 严守宿主权限上限边界：工具永远不能改动或放宽既有路由的 accessMode / worktreeIsolation。
        ...(existing?.accessMode ? { accessMode: existing.accessMode } : {}),
        ...(existing?.worktreeIsolation ? { worktreeIsolation: true } : {})
      };
      if (settings) {
        const currentPersonal = settings.personal ?? { enabled: true };
        const nextRoutes = existing
          ? existingRoutes.map((item) => (item.id === existing.id ? route : item))
          : [...existingRoutes, route];
        settings.personal = normalizePersonalSettings({ ...currentPersonal, routes: nextRoutes });
      }
      post({ type: "personal.routeUpsert", route });
      return { action: existing ? "updated" : "created", route };
    }
  };
}

/**
 * 获取或创建 Personal Agent 唯一共享主线会话：
 * 桌面 Personal 模式与外部单一 IM Bot 共用此记录（手机发消息、桌面无缝续聊）。
 */
async function ensurePersonalMainSession(options: {
  activate: boolean;
  fresh?: boolean;
  attachIm?: { approvalTimeoutMs?: number; sessionKey?: string };
  accessMode?: AccessMode;
}): Promise<SessionRuntimeRecord> {
  if (!modelRuntime) throw new Error("模型运行时尚未初始化");
  const personalAgent = runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], settings?.personal);
  const home = personalHomeDir();
  const sessionDir = agentWorkspaceSessionDir(getAgentDir(), personalAgent.id, home);
  const savedPath = !options.fresh && settings?.personal?.mainSessionPath ? resolve(settings.personal.mainSessionPath) : undefined;

  if (!options.fresh) {
    // 1) 命中 live 主线会话：直接复用并叠加 IM 标记（桌面与外部 Bot 真共享同一实例；排除隐藏的 Webhook 静默分诊会话）。
    const live = [...liveSessions.values()].find((candidate) => {
      if (!isPersonalMainCandidate(candidate) || candidate.agent.id !== personalAgent.id) return false;
      if (!savedPath) return true;
      const file = candidate.session.sessionManager.getSessionFile();
      return !file || resolve(file).toLowerCase() === savedPath.toLowerCase();
    });
    if (live) {
      if (options.attachIm) live.im = { ...live.im, ...options.attachIm };
      if (options.activate && activeRuntime !== live) {
        activate(live);
        emitState();
      }
      const livePath = live.session.sessionManager.getSessionFile();
      if (livePath) post({ type: "personal.mainSession", sessionPath: livePath, sessionId: live.session.sessionId });
      return live;
    }
    // 2) 磁盘存在历史主线：按角色与目录归属冷恢复。
    if (savedPath && await pathExists(savedPath)) {
      const header = readSessionHeaderLine(savedPath);
      const agentRoot = join(getAgentDir(), "chatanytime-sessions", personalAgent.id);
      if (header?.id && (sameSessionDir(sessionDir, dirname(savedPath)) || pathIsWithin(agentRoot, savedPath))) {
        const manager = acquireSessionManagerForReopen(savedPath, sessionDir, home, personalAgent.id, header).manager;
        await createSession(manager, {
          skipActivate: !options.activate,
          agentOverride: personalAgent,
          workspaceOverride: home,
          personalMode: true,
          unattended: false,
          noGenerationGuard: !options.activate,
          sessionOrigin: { kind: "personal" },
          ...(options.accessMode ? { accessModeOverride: options.accessMode } : {}),
          ...(options.attachIm ? { im: options.attachIm } : {})
        });
        const reopened = liveSessions.get(manager.getSessionId());
        if (reopened) {
          post({ type: "personal.mainSession", sessionPath: savedPath, sessionId: reopened.session.sessionId });
          return reopened;
        }
      }
    }
  }

  // 3) 创建全新 Personal 主线会话（不强行写死固定标题，新建为「新会话」，首条消息后自动以正文摘要命名，方便多条 Personal 会话区分）。
  const manager = SessionManager.create(home, sessionDir);
  const newSessionId = manager.getSessionId();
  await createSession(manager, {
    skipActivate: !options.activate,
    agentOverride: personalAgent,
    workspaceOverride: home,
    personalMode: true,
    unattended: false,
    noGenerationGuard: !options.activate,
    sessionOrigin: { kind: "personal", role: "main" },
    ...(options.accessMode ? { accessModeOverride: options.accessMode } : {}),
    ...(options.attachIm ? { im: options.attachIm } : {})
  });
  const created = liveSessions.get(newSessionId);
  if (!created) throw new Error("Personal Agent 主线会话创建失败");
  const sessionPath = manager.getSessionFile();
  syncPersonalMainSessionPointer(sessionPath, newSessionId);
  return created;
}

/**
 * 创建一条独立的 Personal 临时支线会话（绝不改写 `settings.personal.mainSessionPath`，不拽偏手机主线）。
 * 当传入有效 `directAgentId` 且该专职助手存在可用工作区时，直接以该专职助手开启专属深聊支线。
 */
async function createPersonalSideSession(options: {
  activate: boolean;
  directAgentId?: string;
}): Promise<SessionRuntimeRecord> {
  if (!modelRuntime) throw new Error("模型运行时尚未初始化");
  const requestedDirectId = options.directAgentId?.trim();
  const specialistAgent = requestedDirectId
    ? (settings?.agents ?? []).find((agent) => agent.id === requestedDirectId && !agent.archived)
    : undefined;
  if (specialistAgent) {
    const matchedRoute = (settings?.personal?.routes ?? []).find((route) => route.agentId === specialistAgent.id && route.workspace.trim());
    const directWorkspace = (settings?.agentWorkspaces?.[specialistAgent.id]?.trim() || matchedRoute?.workspace?.trim() || "").trim();
    if (directWorkspace && existsSync(directWorkspace)) {
      const resolvedWs = resolve(directWorkspace);
      const sessionDir = agentWorkspaceSessionDir(getAgentDir(), specialistAgent.id, resolvedWs);
      const manager = SessionManager.create(resolvedWs, sessionDir);
      const newSessionId = manager.getSessionId();
      await createSession(manager, {
        skipActivate: !options.activate,
        agentOverride: specialistAgent,
        workspaceOverride: resolvedWs,
        personalMode: false,
        unattended: false,
        noGenerationGuard: !options.activate,
        sessionOrigin: { kind: "personal", role: "side", directAgentId: specialistAgent.id }
      });
      const created = liveSessions.get(newSessionId);
      if (!created) throw new Error(`专职助手「${specialistAgent.name}」专属支线创建失败`);
      return created;
    }
  }
  const personalAgent = runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], settings?.personal);
  const home = personalHomeDir();
  const sessionDir = agentWorkspaceSessionDir(getAgentDir(), personalAgent.id, home);
  const manager = SessionManager.create(home, sessionDir);
  const newSessionId = manager.getSessionId();
  await createSession(manager, {
    skipActivate: !options.activate,
    agentOverride: personalAgent,
    workspaceOverride: home,
    personalMode: true,
    unattended: false,
    noGenerationGuard: !options.activate,
    sessionOrigin: {
      kind: "personal",
      role: "side",
      ...(specialistAgent ? { directAgentId: specialistAgent.id } : {})
    }
  });
  const created = liveSessions.get(newSessionId);
  if (!created) throw new Error("Personal 临时支线会话创建失败");
  return created;
}

/** 判断某批次是否仍在由总控主线本轮连续派发中（避免前 1 个极速任务尚未等其余任务入队就被当成单任务提前收口）。 */
function isBatchStillDispatching(batchId: string): boolean {
  for (const record of liveSessions.values()) {
    if (record.personalMode && record.personalDispatchTurnBatchId === batchId && runActive(record)) {
      return true;
    }
  }
  return false;
}

/** 收集某批次仍在队列中运行或排队的任务简报，用于阶段进度汇总。 */
function collectBatchPendingTasks(batch: PersistedDispatchBatch): {
  runningTasks: Array<{ taskId: string; taskName: string; agentName: string; elapsedSec: number }>;
  queuedTasks: Array<{ taskId: string; taskName: string; agentName: string }>;
} {
  const taskSet = new Set(batch.taskIds);
  const settledSet = new Set(batch.settledTaskIds);
  const queueState = buildAutomationQueueState();
  const now = Date.now();
  const runningTasks = queueState.active
    .filter((item) => taskSet.has(item.taskId) && !settledSet.has(item.taskId))
    .map((item) => ({
      taskId: item.taskId,
      taskName: item.taskName,
      agentName: item.agentName,
      elapsedSec: Math.max(0, Math.round((now - item.startedAt) / 1000))
    }));
  const queuedTasks = queueState.queued
    .filter((item) => taskSet.has(item.taskId) && !settledSet.has(item.taskId))
    .map((item) => ({
      taskId: item.taskId,
      taskName: item.taskName,
      agentName: item.agentName
    }));
  return { runningTasks, queuedTasks };
}

/** 将批次当前待汇报载荷打包入 Outbox（全部结算走 final，中途定时或手动走 progress）。 */
function flushPersonalBatch(
  batchId: string,
  options: { forceProgress?: boolean; now?: number } = {}
): boolean {
  if (!personalReliability) return false;
  const current = personalReliability.getBatch(batchId);
  if (!current) return false;
  const now = options.now ?? Date.now();
  const { runningTasks, queuedTasks } = collectBatchPendingTasks(current);
  const isSettled = current.settledTaskIds.length >= current.taskIds.length && runningTasks.length === 0 && queuedTasks.length === 0;
  if (!isSettled && !options.forceProgress) return false;

  const taken = personalReliability.takeBatchPending(batchId, { now, removeIfSettled: isSettled });
  if (!taken) return false;
  emitPersonalStatus();
  if (taken.payloads.length === 0) return false;

  // 单任务批次且已完结：沿用原有单条 `[后台任务回报]` 格式，体验零变化。
  if (isSettled && taken.batch.taskIds.length <= 1 && taken.payloads.length === 1) {
    enqueuePersonalCallback(taken.batch.replyTo, taken.payloads[0]!);
    return true;
  }

  const batchPayload: runtimePersonal.PersonalBatchCallbackInput = {
    kind: isSettled ? "final" : "progress",
    batchId: taken.batch.batchId,
    total: taken.batch.taskIds.length,
    completed: taken.batch.settledTaskIds.length,
    succeeded: taken.batch.succeeded,
    failed: taken.batch.failed,
    aborted: taken.batch.aborted,
    items: taken.payloads,
    ...(!isSettled && runningTasks.length > 0 ? { runningTasks } : {}),
    ...(!isSettled && queuedTasks.length > 0 ? { queuedTasks } : {})
  };
  enqueuePersonalBatchCallback(taken.batch.replyTo, batchPayload);
  return true;
}

/** 检查批次是否已全部终结或到达定时阶段播报窗口，按策略决定立即 flush 或继续缓冲。 */
function evaluatePersonalBatchFlush(batchId: string, now = Date.now()): void {
  if (!personalReliability) return;
  const batch = personalReliability.getBatch(batchId);
  if (!batch) return;
  if (isBatchStillDispatching(batchId)) {
    emitPersonalStatus();
    return;
  }
  const { runningTasks, queuedTasks } = collectBatchPendingTasks(batch);
  const allSettled = batch.settledTaskIds.length >= batch.taskIds.length && runningTasks.length === 0 && queuedTasks.length === 0;
  if (allSettled) {
    flushPersonalBatch(batchId, { now });
    return;
  }
  const policy = effectivePersonalCallbackPolicy(settings?.personal);
  if (policy === "immediate") {
    if (batch.pendingPayloads.length > 0) flushPersonalBatch(batchId, { forceProgress: true, now });
    return;
  }
  if (policy === "digest" && batch.pendingPayloads.length > 0) {
    const intervalMs = effectivePersonalDigestIntervalSeconds(settings?.personal) * 1_000;
    const anchor = batch.lastReportedAt ?? batch.firstPendingAt ?? now;
    if (now - anchor >= intervalMs) {
      flushPersonalBatch(batchId, { forceProgress: true, now });
      return;
    }
  }
  emitPersonalStatus();
}

/** 定时巡检所有批次：到期则触发阶段进度播报，已无活跃任务的滞留批次自动收口。 */
function checkPersonalBatchDigests(now = Date.now()): void {
  if (!personalReliability) return;
  const batches = personalReliability.listBatches();
  for (const batch of batches) {
    evaluatePersonalBatchFlush(batch.batchId, now);
  }
}

/** 排队中的批次任务被用户手动取消时推进批次计数，防止 Barrier 永远卡在 N-1/N。 */
function markCancelledBatchTask(taskId: string): void {
  if (!personalReliability) return;
  const batch = personalReliability.findBatchByTaskId(taskId);
  if (!batch) return;
  personalReliability.recordBatchTaskOutcome(batch.batchId, taskId, { status: "aborted" });
  evaluatePersonalBatchFlush(batch.batchId);
}

/** 后台任务结算后的统一回报分流入口（批次汇聚 / 紧急直通 / 静默归档）。 */
function handlePersonalTaskSettled(
  replyTo: AutomationReplyTarget,
  taskId: string,
  finalOutcome: "ok" | "error" | "aborted",
  payload: runtimePersonal.PersonalTaskCallbackInput,
  options: { alreadyDeliveredUrgent?: boolean } = {}
): void {
  const skip = runtimePersonal.shouldSkipPersonalCallback(payload);
  const urgent = !skip && runtimePersonal.isUrgentPersonalCallback(payload);
  const batchId = replyTo.batchId ?? personalReliability?.findBatchByTaskId(taskId)?.batchId;

  // 同一运行内已由 onWorkerReport 实时推送过完全相同的待拍板问题：
  // 仍推进批次结算计数避免整批卡住，但不再重复投递二次催促回调。
  if (options.alreadyDeliveredUrgent) {
    if (batchId && personalReliability) {
      personalReliability.recordBatchTaskOutcome(batchId, taskId, { status: finalOutcome });
      evaluatePersonalBatchFlush(batchId);
    }
    return;
  }

  if (!batchId || !personalReliability) {
    if (!skip) {
      enqueuePersonalCallback(replyTo, payload, urgent ? { debounceMs: PERSONAL_URGENT_DEBOUNCE_MS } : undefined);
    }
    return;
  }

  // 紧急事件（待拍板 / 退单重路由）：不等待整批，走短防抖直通，同时记入批次已结算防二次汇报。
  if (urgent) {
    personalReliability.recordBatchTaskOutcome(batchId, taskId, { status: finalOutcome });
    enqueuePersonalCallback(replyTo, payload, { debounceMs: PERSONAL_URGENT_DEBOUNCE_MS });
    evaluatePersonalBatchFlush(batchId);
    return;
  }

  // 静默归档（aborted / dropped）：仍推进批次结算计数，确保最后一项中止后整批能正常收口。
  if (skip) {
    personalReliability.recordBatchTaskOutcome(batchId, taskId, { status: finalOutcome });
    evaluatePersonalBatchFlush(batchId);
    return;
  }

  const policy = effectivePersonalCallbackPolicy(settings?.personal);
  if (policy === "immediate") {
    personalReliability.recordBatchTaskOutcome(batchId, taskId, { status: finalOutcome });
    enqueuePersonalCallback(replyTo, payload);
    evaluatePersonalBatchFlush(batchId);
    return;
  }

  // digest / batch-only：写入批次持久化缓冲，满足整批完成或定时阶段窗口后再合并汇报。
  personalReliability.recordBatchTaskOutcome(batchId, taskId, { status: finalOutcome, payload });
  evaluatePersonalBatchFlush(batchId);
}

/** 调度短防抖排空：将同一瞬间并发到达的多个紧急/散单回报合并为一次投递。 */
function scheduleUrgentCallbackPump(delayMs: number): void {
  if (urgentCallbackDebounceTimer) return;
  urgentCallbackDebounceTimer = setTimeout(() => {
    urgentCallbackDebounceTimer = undefined;
    void pumpPersonalCallbackOutbox();
  }, Math.max(50, delayMs));
  urgentCallbackDebounceTimer.unref?.();
}

/** 先落盘进持久化 Outbox 再投递回报，保证网络/主线异常可退避重试不丢消息。 */
function enqueuePersonalCallback(
  replyTo: AutomationReplyTarget,
  payload: runtimePersonal.PersonalTaskCallbackInput,
  options: { debounceMs?: number } = {}
): void {
  if (!personalReliability) {
    void deliverPersonalTaskCallback(replyTo, payload).catch((error) => {
      void post({ type: "log", level: "warn", message: `Personal 后台任务回执投递失败：${errorText(error)}` });
    });
    return;
  }
  const now = Date.now();
  const debounceMs = options.debounceMs ?? 0;
  personalReliability.enqueueCallback(replyTo, payload, debounceMs > 0 ? now + debounceMs : now);
  emitPersonalStatus();
  if (debounceMs > 0) {
    scheduleUrgentCallbackPump(debounceMs);
  } else {
    void pumpPersonalCallbackOutbox();
  }
}

/** 将已汇聚的批量/阶段进度回执写入持久化 Outbox 并立即投递。 */
function enqueuePersonalBatchCallback(
  replyTo: AutomationReplyTarget,
  batch: runtimePersonal.PersonalBatchCallbackInput
): void {
  if (!personalReliability) {
    const representative = batch.items[0];
    if (!representative) return;
    void deliverPersonalTaskCallback(replyTo, representative, batch).catch((error) => {
      void post({ type: "log", level: "warn", message: `Personal 批量回报投递失败：${errorText(error)}` });
    });
    return;
  }
  personalReliability.enqueueBatchCallback(replyTo, batch);
  emitPersonalStatus();
  void pumpPersonalCallbackOutbox();
}

/** 将同一主线会话下多条同时到期的 Outbox 回报合并成 1 条批量回执，彻底避免忙完后连环追发 N 轮。 */
function coalesceOutboxItemsToBatch(
  items: readonly import("./personal-reliability.js").PersonalCallbackOutboxItem[]
): runtimePersonal.PersonalBatchCallbackInput {
  const mergedItems: runtimePersonal.PersonalTaskCallbackInput[] = [];
  const seenRunIds = new Set<string>();
  let anyProgress = false;
  const runningMap = new Map<string, { taskId: string; taskName: string; agentName: string; elapsedSec: number }>();
  const queuedMap = new Map<string, { taskId: string; taskName: string; agentName: string }>();

  for (const entry of items) {
    const subItems = entry.batch ? entry.batch.items : [entry.payload];
    if (entry.batch?.kind === "progress") {
      anyProgress = true;
      for (const r of entry.batch.runningTasks ?? []) runningMap.set(r.taskId, r);
      for (const q of entry.batch.queuedTasks ?? []) queuedMap.set(q.taskId, q);
    }
    for (const sub of subItems) {
      if (seenRunIds.has(sub.runId)) continue;
      seenRunIds.add(sub.runId);
      mergedItems.push(sub);
    }
  }

  let succeeded = 0;
  let failed = 0;
  let aborted = 0;
  for (const item of mergedItems) {
    if (item.status === "ok") succeeded += 1;
    else if (item.status === "aborted") aborted += 1;
    else failed += 1;
  }
  const hasRunning = runningMap.size > 0 || queuedMap.size > 0;
  const kind: "final" | "progress" = anyProgress && hasRunning ? "progress" : "final";
  return {
    kind,
    total: mergedItems.length + runningMap.size + queuedMap.size,
    completed: mergedItems.length,
    succeeded,
    failed,
    aborted,
    items: mergedItems,
    ...(runningMap.size > 0 ? { runningTasks: [...runningMap.values()] } : {}),
    ...(queuedMap.size > 0 ? { queuedTasks: [...queuedMap.values()] } : {})
  };
}

/** 串行排空到期的持久化回报 Outbox（主线正忙时暂存等待 agent_settled 后合并一次投递；失败指数退避）。 */
async function pumpPersonalCallbackOutbox(): Promise<void> {
  if (!personalReliability || callbackOutboxPumping) return;
  const due = personalReliability.dueCallbacks(Date.now());
  if (due.length === 0) return;
  callbackOutboxPumping = true;
  try {
    const groups = new Map<string, typeof due>();
    for (const item of due) {
      const key = item.replyTo.sessionId;
      const list = groups.get(key);
      if (list) list.push(item);
      else groups.set(key, [item]);
    }
    for (const [sessionId, group] of groups) {
      // 主线正在输出回复时不直接排队多条 followUp，等本轮 agent_settled 后合并为 1 条注入。
      const liveTarget = liveSessions.get(sessionId);
      if (liveTarget && runActive(liveTarget)) continue;

      const ids = group.map((entry) => entry.id);
      const first = group[0]!;
      try {
        if (group.length === 1) {
          await deliverPersonalTaskCallback(first.replyTo, first.payload, first.batch);
        } else {
          const merged = coalesceOutboxItemsToBatch(group);
          await deliverPersonalTaskCallback(first.replyTo, merged.items[0] ?? first.payload, merged);
        }
        personalReliability.markCallbacksDelivered(ids);
      } catch (error) {
        const msg = errorText(error);
        for (const id of ids) {
          personalReliability.markCallbackFailed(id, msg);
        }
        void post({ type: "log", level: "warn", message: `Personal 后台任务回执投递失败（已入重试队列）：${msg}` });
      }
    }
  } finally {
    callbackOutboxPumping = false;
    emitPersonalStatus();
  }
}

/** 往 Personal 主线追加 `@助手` 直呼气泡并向模型注入 2 行隐藏事实摘要（零额外 LLM 回合，下轮大管家仍可无缝衔接）。 */
async function appendPersonalDirectMentionEntry(
  record: SessionRuntimeRecord,
  entry:
    | { kind: "direct-mention-user"; text: string; timestamp?: number }
    | { kind: "direct-mention-reply"; text: string; timestamp?: number; directAgent: import("../shared/protocol.js").ChatMessageDirectAgent },
  contextNote?: string
): Promise<void> {
  record.session.sessionManager.appendCustomEntry(PI_DESKTOP_CONTROL_ENTRY_TYPE, entry);
  if (contextNote && contextNote.trim()) {
    try {
      await record.session.sendCustomMessage(
        {
          customType: "pidesktop-direct-mention-context",
          content: contextNote.trim(),
          display: false,
          details: entry.kind === "direct-mention-reply" ? { directAgentId: entry.directAgent.id } : undefined
        },
        { triggerTurn: false }
      );
    } catch {
      /* 上下文补充失败不阻断直呼主流程 */
    }
  }
  if (record === activeRuntime) emitState();
  emitPaneStateFor(record);
}

/**
 * 确定性 `@助手` / `@项目` / `@规则:` 拦截器（桌面 `session.prompt` 与飞书 `im.prompt` 共用）：
 * - 命中合法专职助手且目标工作区唯一明确时，跳过大管家路由猜测，经 `enforcePersonalBackgroundGuard` 直接隔离派发；
 * - 命中 `@规则:<定时名>` 时立即触发对应定时规则并回报主线；
 * - 工作区多候选歧义或未命中合法前缀时返回 false，原样交回大管家自然对话处理（绝不盲猜乱改）。
 */
async function tryHandlePersonalDirectMention(
  record: SessionRuntimeRecord,
  rawText: string,
  source: "desktop" | "im",
  attachments?: PromptAttachment[],
  selectedWorkspace?: string
): Promise<boolean> {
  if (!record.personalMode || !settings?.personal?.enabled) return false;
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("@")) return false;
  const allAgents = settings.agents ?? [];
  const allRules = readAllAutomations(getAgentDir()).filter((task) => task.kind !== "dispatch");
  const parsed = parsePersonalDirectMention(trimmed, {
    agents: allAgents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      description: agent.description,
      avatar: agent.avatar,
      archived: agent.archived,
      boundWorkspace: settings?.agentWorkspaces?.[agent.id]
    })),
    routes: (settings.personal.routes ?? []).map((route) => ({
      id: route.id,
      name: route.name,
      aliases: route.aliases,
      workspace: route.workspace,
      agentId: route.agentId
    })),
    rules: allRules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      agentId: rule.agentId,
      workspace: rule.workspace,
      enabled: rule.enabled
    })),
    allowedAgentIds: settings.personal.allowedAgentIds,
    personalAgentId: record.agent.id
  });
  if (!parsed) return false;

  const baseTs = Date.now();
  if (parsed.kind === "rule") {
    const ruleTask = allRules.find((task) => task.id === parsed.rule.id);
    if (!ruleTask) return false;
    const ruleAgent = allAgents.find((a) => a.id === ruleTask.agentId);
    const displayAgent = {
      id: ruleAgent?.id ?? ruleTask.agentId,
      name: ruleAgent?.name ?? ruleTask.agentId,
      ...(ruleAgent?.avatar ? { avatar: ruleAgent.avatar } : {}),
      taskId: ruleTask.id,
      ...(ruleTask.workspace ? { workspace: ruleTask.workspace } : {})
    };
    let replyText = `已立即触发定时规则「${ruleTask.name}」（由 **${displayAgent.name}** 执行），完成后将回报结果。`;
    if (automationScheduler) {
      const queued = automationScheduler.enqueue(ruleTask, "manual");
      if (!queued.accepted) {
        replyText = queued.reason ?? `定时规则「${ruleTask.name}」已在队列中，无需重复触发。`;
      }
    } else {
      void runAutomationTask(ruleTask, "manual").catch((error: unknown) => {
        post({ type: "automation-run", id: ruleTask.id, status: "error", taskName: ruleTask.name, message: errorText(error) });
      });
    }
    await appendPersonalDirectMentionEntry(record, { kind: "direct-mention-user", text: trimmed, timestamp: baseTs });
    await appendPersonalDirectMentionEntry(
      record,
      { kind: "direct-mention-reply", text: replyText, timestamp: baseTs + 1, directAgent: displayAgent },
      `[直呼记录] 用户通过 ${parsed.rawMention} 触发了定时规则「${ruleTask.name}」（${replyText}）。`
    );
    if (source === "im") {
      post({ type: "im.turn", sessionId: record.session.sessionId, phase: "start" });
      post({ type: "im.turn", sessionId: record.session.sessionId, phase: "end", status: "ok", text: `[${displayAgent.name}] ${replyText}` });
    }
    scheduleSessionsRefresh();
    return true;
  }

  const intelSnap = getPersonalDispatchIntelSnapshot();
  const intelWorkspaces = [...intelSnap.entries()].map(([wsPath, info]) => ({
    workspace: wsPath,
    topAgents: info.topAgents
  }));
  const knownWorkspaces: Array<{ name: string; aliases?: readonly string[]; workspace: string }> = [];
  const registerKnownWs = (ws: string | undefined, name?: string, aliases?: readonly string[]): void => {
    const clean = ws?.trim();
    if (!clean) return;
    const label = name?.trim() || basename(clean) || clean;
    knownWorkspaces.push({ name: label, ...(aliases?.length ? { aliases } : {}), workspace: clean });
  };
  for (const group of workspaceGroups) {
    const groupTarget = group.homeWorkspace?.trim() || (group.workspaces.length === 1 ? group.workspaces[0] : undefined);
    if (groupTarget) registerKnownWs(groupTarget, group.name, group.aliases);
    for (const member of group.workspaces) registerKnownWs(member);
  }
  for (const recent of recentWorkspaces) {
    if (!recent.missing) registerKnownWs(recent.path);
  }
  for (const [wsPath] of intelSnap.entries()) {
    registerKnownWs(wsPath);
  }
  for (const wsPath of Object.values(settings.agentWorkspaces ?? {})) {
    registerKnownWs(wsPath);
  }
  const isDirectory = (candidate: string): boolean => {
    try {
      return statSync(resolve(candidate)).isDirectory();
    } catch {
      return false;
    }
  };

  const targetAgents = [parsed.agent, ...(parsed.extraAgents ?? [])];
  const resolvedTargets: Array<{ agent: typeof parsed.agent; workspace: string }> = [];
  for (const targetAgent of targetAgents) {
    const targetWorkspace = resolveDirectMentionWorkspace({
      agentId: targetAgent.id,
      explicitRoute: parsed.route,
      selectedWorkspace,
      homeWorkspace: settings.personal.homeWorkspace,
      prompt: parsed.prompt,
      knownWorkspaces,
      agentWorkspaces: settings.agentWorkspaces,
      routes: settings.personal.routes,
      intelWorkspaces,
      personalHomeDir: personalHomeDir(),
      isDirectory
    });
    // 任一目标工作区不明确时绝不盲猜，交回大管家极速追问 1 句确认。
    if (!targetWorkspace) return false;
    resolvedTargets.push({ agent: targetAgent, workspace: targetWorkspace });
  }

  const guard = {
    homeDir: personalHomeDir(),
    personalAgentId: record.agent.id,
    ...(settings.personal.allowedAgentIds?.length ? { allowedAgentIds: settings.personal.allowedAgentIds } : {}),
    routeAccessModeFor: (ws: string) =>
      findPersonalRouteByWorkspace(settings?.personal?.routes, ws)?.accessMode
      ?? resolveWorkspaceGroupContext(ws)?.group.accessMode,
    routeWorktreeFor: (ws: string) => {
      const route = findPersonalRouteByWorkspace(settings?.personal?.routes, ws);
      if (route?.worktreeIsolation !== undefined) return route.worktreeIsolation;
      return resolveWorkspaceGroupContext(ws)?.group.worktreeIsolation;
    }
  };

  const compactTaskTitle = parsed.prompt.replace(/\s+/gu, " ").trim().slice(0, 36);
  const sessionPath = record.session.sessionManager.getSessionFile();
  const attachmentPaths = (attachments ?? [])
    .filter((item): item is Extract<PromptAttachment, { kind: "file" }> => item.kind === "file" && Boolean(item.relativePath?.trim()))
    .map((item) => item.relativePath.trim());

  await appendPersonalDirectMentionEntry(record, { kind: "direct-mention-user", text: trimmed, timestamp: baseTs });
  const imAckLines: string[] = [];
  for (let idx = 0; idx < resolvedTargets.length; idx += 1) {
    const { agent: targetAgent, workspace: targetWorkspace } = resolvedTargets[idx]!;
    const wsLabel = (parsed.route && normalizePersonalWorkspaceKey(parsed.route.workspace) === normalizePersonalWorkspaceKey(targetWorkspace) ? parsed.route.name : undefined)
      || findPersonalRouteByWorkspace(settings.personal.routes, targetWorkspace)?.name
      || basename(targetWorkspace)
      || targetWorkspace;
    let guardResult: { ceilingMode: AccessMode; worktreeIsolation?: boolean };
    try {
      guardResult = enforcePersonalBackgroundGuard(
        { workspace: targetWorkspace, agentId: targetAgent.id },
        guard,
        effectivePersonalWorkerAccessMode(settings.personal)
      );
    } catch (error) {
      const errMsg = errorText(error);
      await appendPersonalDirectMentionEntry(
        record,
        {
          kind: "direct-mention-reply",
          text: `无法直连 **${targetAgent.name}**：${errMsg}`,
          timestamp: baseTs + 1 + idx,
          directAgent: { id: targetAgent.id, name: targetAgent.name, ...(targetAgent.avatar ? { avatar: targetAgent.avatar } : {}) }
        }
      );
      imAckLines.push(`[${targetAgent.name}] 无法直连：${errMsg}`);
      continue;
    }

    const taskName = `${targetAgent.name} · ${compactTaskTitle || wsLabel}`;
    const dispatched = dispatchAutomationTask(
      {
        name: taskName,
        prompt: parsed.prompt,
        agentId: targetAgent.id,
        workspace: targetWorkspace,
        accessMode: guardResult.ceilingMode,
        ...(guardResult.worktreeIsolation ? { worktreeIsolation: true } : {}),
        sourceWorkspace: record.workspace,
        ...(attachmentPaths.length > 0 ? { attachments: attachmentPaths } : {}),
        replyTo: {
          sessionId: record.session.sessionId,
          ...(sessionPath ? { sessionPath } : {}),
          agentId: record.agent.id,
          ...(record.im?.sessionKey ? { imSessionKey: record.im.sessionKey } : {}),
          source: "personal",
          directAgent: { id: targetAgent.id, name: targetAgent.name }
        }
      },
      targetAgent.id
    );

    const directAgentMeta = {
      id: targetAgent.id,
      name: targetAgent.name,
      ...(targetAgent.avatar ? { avatar: targetAgent.avatar } : {}),
      taskId: dispatched.task.id,
      workspace: targetWorkspace,
      stage: "dispatch" as const,
      statusLabel: "处理中"
    };
    const ackText = `正在 **${wsLabel}** 隔离处理中，完成后结果会直接显示在这里…`;
    await appendPersonalDirectMentionEntry(
      record,
      { kind: "direct-mention-reply", text: ackText, timestamp: baseTs + 1 + idx, directAgent: directAgentMeta },
      `[直呼派发] 用户通过 ${parsed.rawMention} 直接指派「${targetAgent.name}」在「${wsLabel}」(${targetWorkspace}) 执行：${parsed.prompt.slice(0, 180)}`
    );
    imAckLines.push(`[${targetAgent.name}] 已在「${wsLabel}」开始处理，完成后自动回报。`);
  }
  if (source === "im") {
    post({ type: "im.turn", sessionId: record.session.sessionId, phase: "start" });
    post({ type: "im.turn", sessionId: record.session.sessionId, phase: "end", status: "ok", text: imAckLines.join("\n") });
  }
  scheduleSessionsRefresh();
  return true;
}

/**
 * 后台派发任务结算后的闭环回流：
 * - 优先把结构化 `[后台任务回报]` / `[后台任务批量回报]` / `[后台任务进度汇总]` 注入 Personal 主线会话，
 *   由总控综合后汇报（若主线已绑定 IM，`imTurnEnd` 自动同步到唯一对外 Bot，避免重复刷屏）；
 * - 若主线尚未绑定 IM（桌面端发起但开启了单一 Bot）或主线无可用模型，兜底发一条极简 `im.proactive` 推送。
 */
const IM_PROACTIVE_ATTACHMENT_EXTS = new Set([".md", ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".xlsx", ".csv", ".txt", ".docx", ".pptx", ".json"]);
const IM_PROACTIVE_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
const IM_PROACTIVE_ATTACHMENT_MAX_COUNT = 3;

/** 从后台任务交付物/改动文件挑选最多 3 个可读产物（≤20MB），供飞书直接以附件/图片回传。 */
function collectProactiveAttachmentsForIm(
  payload: runtimePersonal.PersonalTaskCallbackInput
): Array<{ path: string; name?: string }> | undefined {
  const ws = payload.workspace?.trim();
  if (!ws) return undefined;
  const resolvedWs = resolve(ws);
  const run = automationRuns.find((item) => item.id === payload.runId);
  const rawPaths: string[] = [];
  for (const item of run?.deliverables ?? []) {
    const clean = item.trim();
    if (clean && !/^https?:\/\//iu.test(clean)) rawPaths.push(clean);
  }
  for (const rel of payload.changedFiles ?? []) {
    if (rel.trim()) rawPaths.push(rel.trim());
  }
  const seen = new Set<string>();
  const picked: Array<{ path: string; name?: string }> = [];
  for (const candidate of rawPaths) {
    if (picked.length >= IM_PROACTIVE_ATTACHMENT_MAX_COUNT) break;
    const abs = isAbsolute(candidate) ? resolve(candidate) : resolve(resolvedWs, candidate);
    if (!pathIsWithin(resolvedWs, abs)) continue;
    const key = abs.toLowerCase();
    if (seen.has(key)) continue;
    const ext = extname(abs).toLowerCase();
    if (!IM_PROACTIVE_ATTACHMENT_EXTS.has(ext)) continue;
    try {
      const st = statSync(abs);
      if (!st.isFile() || st.size <= 0 || st.size > IM_PROACTIVE_ATTACHMENT_MAX_BYTES) continue;
    } catch {
      continue;
    }
    seen.add(key);
    picked.push({ path: abs, name: basename(abs) });
  }
  return picked.length > 0 ? picked : undefined;
}

async function deliverPersonalTaskCallback(
  replyTo: AutomationReplyTarget,
  payload: runtimePersonal.PersonalTaskCallbackInput,
  batch?: runtimePersonal.PersonalBatchCallbackInput
): Promise<void> {
  const notice = batch
    ? runtimePersonal.formatPersonalBatchProactiveNotice(batch)
    : runtimePersonal.formatPersonalProactiveNotice(payload);
  const imAttachments = !batch ? collectProactiveAttachmentsForIm(payload) : undefined;
  let target = liveSessions.get(replyTo.sessionId);
  if (!target && settings?.personal?.enabled) {
    try {
      target = await ensurePersonalMainSession({ activate: false });
    } catch {
      target = undefined;
    }
  }
  if (!target || !target.session.model) {
    post({
      type: "im.proactive",
      ...(replyTo.imSessionKey ? { sessionKey: replyTo.imSessionKey } : {}),
      sessionId: replyTo.sessionId,
      ...notice,
      ...(imAttachments ? { attachments: imAttachments } : {})
    });
    return;
  }

  // `@助手` 确定性直呼完成的回报：直接以该专职 Bot 署名气泡呈现于主线，并向大管家注入 2 行隐藏事实摘要保持多轮连续性。
  if (!batch && replyTo.directAgent) {
    const directProfile = (settings?.agents ?? []).find((item) => item.id === replyTo.directAgent!.id);
    const wsName = basename(payload.workspace) || payload.workspace;
    const statusText = payload.humanQuestion?.trim()
      ? "待拍板"
      : payload.workerOutcome === "handback"
        ? "退单重路由"
        : payload.workerOutcome === "partial"
          ? "阶段进展"
          : payload.status === "ok"
            ? "已完成"
            : payload.status === "aborted"
              ? "已中止"
              : "执行异常";
    const bodyLines: string[] = [];
    if (payload.humanQuestion?.trim()) {
      bodyLines.push(`**需要你拍板**：${payload.humanQuestion.trim()}`);
      if (payload.questionOptions && payload.questionOptions.length > 0) {
        bodyLines.push(`可选方案：${payload.questionOptions.join(" / ")}`);
      }
    } else if (payload.error) {
      bodyLines.push(`在 **${wsName}** 执行失败：${payload.error}`);
    } else if (payload.fullText?.trim()) {
      bodyLines.push(payload.fullText.trim());
    } else if (payload.preview?.trim()) {
      bodyLines.push(payload.preview.trim());
    } else {
      bodyLines.push(`已在 **${wsName}** ${statusText}。`);
    }
    const replyBody = bodyLines.join("\n");
    const summaryNote = [
      `[专职助手直呼回报] ${replyTo.directAgent.name} 在「${wsName}」处理「${payload.taskName}」结果：${statusText}`,
      `摘要：${(payload.humanQuestion || payload.error || payload.preview || payload.fullText || "无正文").replace(/\s+/gu, " ").slice(0, 220)}`
    ].join("\n");
    await appendPersonalDirectMentionEntry(
      target,
      {
        kind: "direct-mention-reply",
        text: replyBody,
        timestamp: Date.now(),
        directAgent: {
          id: replyTo.directAgent.id,
          name: replyTo.directAgent.name,
          ...(directProfile?.avatar ? { avatar: directProfile.avatar } : {}),
          taskId: payload.taskId,
          runId: payload.runId,
          workspace: payload.workspace,
          stage: "result",
          statusLabel: statusText,
          ...(payload.changedFiles && payload.changedFiles.length > 0 ? { changedFileCount: payload.changedFiles.length } : {}),
          ...(payload.worktreeBranch ? { worktreeBranch: payload.worktreeBranch } : {})
        }
      },
      summaryNote
    );
    if (settings?.personal?.enabled) {
      post({
        type: "im.proactive",
        ...(replyTo.imSessionKey ? { sessionKey: replyTo.imSessionKey } : {}),
        sessionId: target.session.sessionId,
        title: `${replyTo.directAgent.name} · ${payload.taskName}`,
        text: `[${replyTo.directAgent.name}] ${notice.text}`,
        tone: notice.tone,
        ...(imAttachments ? { attachments: imAttachments } : {})
      });
    }
    return;
  }

  const callbackPrompt = batch
    ? runtimePersonal.formatPersonalBatchCallbackPrompt(batch)
    : runtimePersonal.formatPersonalTaskCallbackPrompt(payload);
  // 桌面发起但尚未经过 IM 绑定时，额外推一条轻卡片到已配置的外部主 Bot（主线已绑 IM 时由 imTurnEnd 单次送达）。
  if (!target.im && settings?.personal?.enabled) {
    post({
      type: "im.proactive",
      ...(replyTo.imSessionKey ? { sessionKey: replyTo.imSessionKey } : {}),
      sessionId: target.session.sessionId,
      ...notice,
      ...(imAttachments ? { attachments: imAttachments } : {})
    });
  }

  if (runActive(target)) {
    await target.session.prompt(callbackPrompt, { streamingBehavior: "followUp" });
    return;
  }

  if (target.im) {
    startImTurn(target, callbackPrompt);
    return;
  }

  target.busy = true;
  target.status = batch
    ? (batch.kind === "progress" ? `汇总后台进度（${batch.completed}/${batch.total}）` : `汇总批量任务（${batch.items.length} 项）`)
    : `汇总后台任务：${payload.taskName}`;
  target.abortRequested = false;
  target.runStatus = "running";
  patchSessionRunStatus(target);
  beginTurn(target);
  if (target === activeRuntime) emitState();
  emitPaneStateFor(target);
  void target.session.prompt(callbackPrompt).catch((error) => {
    if (!liveSessions.has(target!.session.sessionId)) return;
    completeTurn(target!);
    target!.busy = false;
    target!.status = "汇总失败";
    setTerminalRunStatus(target!, "failed");
    post({ type: "log", level: "warn", message: `Personal 主线汇总任务失败：${errorText(error)}` });
    emitState();
    emitPaneStateFor(target!);
  });
}

const webhookTriageSessionIds = new Set<string>();
let webhookTriageSessionId: string | undefined;
let webhookTriageTurnCount = 0;
const WEBHOOK_TRIAGE_MAX_TURNS = 10;
const WEBHOOK_PENDING_QUEUE_LIMIT = 50;
const WEBHOOK_TRANSIENT_MAX_RETRIES = 3;
const WEBHOOK_RETRY_DELAY_MS = 1_500;

interface PendingWebhookDispatch {
  rule: WebhookRule;
  event: WebhookNormalizedEvent;
  deliveryIds: string[];
  prompt: string;
  silentTriage: boolean;
  summary: string;
  retries: number;
  queuedNotified?: boolean;
}

const pendingWebhookDispatches: PendingWebhookDispatch[] = [];
let webhookDispatchPumping = false;
let webhookRetryTimer: ReturnType<typeof setTimeout> | undefined;

function reportWebhookOutcome(deliveryIds: readonly string[], status: "accepted" | "filtered" | "error", reason?: string): void {
  if (deliveryIds.length === 0) return;
  post({
    type: "webhook.delivery.outcome",
    deliveryIds: [...deliveryIds],
    status,
    ...(reason ? { reason } : {})
  });
}

function isPersonalSessionBusyForWebhook(record: SessionRuntimeRecord): boolean {
  return runActive(record) || record.session.isCompacting;
}

function isTransientWebhookPromptError(error: unknown): boolean {
  const msg = errorText(error);
  return /already processing|compaction is in progress/iu.test(msg);
}

function scheduleWebhookDispatchRetry(): void {
  if (webhookRetryTimer || runtimeShuttingDown) return;
  webhookRetryTimer = setTimeout(() => {
    webhookRetryTimer = undefined;
    if (pendingWebhookDispatches.length > 0) {
      void pumpPendingWebhookDispatches();
    }
  }, WEBHOOK_RETRY_DELAY_MS);
  webhookRetryTimer.unref?.();
}

async function ensurePersonalWebhookTriageSession(): Promise<SessionRuntimeRecord> {
  if (!modelRuntime) throw new Error("模型运行时尚未初始化");
  const personalAgent = runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], settings?.personal);
  if (webhookTriageSessionId) {
    const existing = liveSessions.get(webhookTriageSessionId);
    if (existing && existing.agent.id === personalAgent.id) {
      // 静默分诊会话定期按回合数轮换（空闲时新建），防止上下文无限膨胀反复触发自动压缩
      if (webhookTriageTurnCount >= WEBHOOK_TRIAGE_MAX_TURNS && !isPersonalSessionBusyForWebhook(existing)) {
        disposeRecord(existing, { cacheForReopen: false });
        webhookTriageSessionId = undefined;
        webhookTriageTurnCount = 0;
      } else {
        return existing;
      }
    } else {
      webhookTriageSessionId = undefined;
      webhookTriageTurnCount = 0;
    }
  }
  const home = personalHomeDir();
  const sessionDir = agentWorkspaceSessionDir(getAgentDir(), personalAgent.id, home);
  const manager = SessionManager.create(home, sessionDir);
  const newSessionId = manager.getSessionId();
  webhookTriageSessionIds.add(newSessionId);
  await createSession(manager, {
    skipActivate: true,
    agentOverride: personalAgent,
    workspaceOverride: home,
    personalMode: true,
    unattended: true,
    noGenerationGuard: true,
    suppressHookNotify: "Webhook 静默分诊会话，已抑制桌面通知",
    sessionOrigin: { kind: "automation", taskId: "webhook-triage", taskName: "Webhook 静默分诊" }
  });
  const created = liveSessions.get(newSessionId);
  if (!created) {
    webhookTriageSessionIds.delete(newSessionId);
    throw new Error("Webhook 静默分诊会话创建失败");
  }
  webhookTriageSessionId = newSessionId;
  webhookTriageTurnCount = 0;
  return created;
}

/**
 * 串行排空待投递的 Webhook 总控请求（personal-main 与 personal-silent 两条通道互不阻塞）：
 * - 当目标会话正在运行或压缩上下文时保留在队列头部，待 `agent_settled` / `compaction_end` 后自动拉起；
 * - 彻底避免并发 `createSession` 互杀、`target.busy` 预检竞态、`compaction` 丢事件与前轮报错搁浅。
 */
async function pumpPendingWebhookDispatches(): Promise<void> {
  if (webhookDispatchPumping || runtimeShuttingDown || pendingWebhookDispatches.length === 0) return;
  webhookDispatchPumping = true;
  try {
    for (const silentTriage of [false, true]) {
      while (!runtimeShuttingDown) {
        const idx = pendingWebhookDispatches.findIndex((entry) => entry.silentTriage === silentTriage);
        if (idx < 0) break;
        const item = pendingWebhookDispatches[idx]!;
        let target: SessionRuntimeRecord;
        try {
          target = silentTriage
            ? await ensurePersonalWebhookTriageSession()
            : await ensurePersonalMainSession({ activate: false });
        } catch (error) {
          pendingWebhookDispatches.splice(idx, 1);
          const msg = `唤起总控会话失败：${errorText(error)}`;
          reportWebhookOutcome(item.deliveryIds, "error", msg);
          post({ type: "log", level: "warn", message: `Webhook「${item.rule.name}」${msg}` });
          continue;
        }
        if (!target.session.model) {
          pendingWebhookDispatches.splice(idx, 1);
          const msg = "个人总控尚未配置可用模型";
          reportWebhookOutcome(item.deliveryIds, "error", msg);
          post({ type: "log", level: "warn", message: `Webhook「${item.rule.name}」无法分析：${msg}` });
          continue;
        }
        if (isPersonalSessionBusyForWebhook(target)) {
          if (!item.queuedNotified) {
            item.queuedNotified = true;
            reportWebhookOutcome(
              item.deliveryIds,
              "accepted",
              target.session.isCompacting
                ? "总控正在压缩上下文，已排队等待压缩结束后自动触发"
                : "总控当前忙碌，已排队等待本轮结束后自动触发"
            );
          }
          break;
        }

        // 目标空闲：立即移出队列并同步置 busy，保证同一通道后续条目严格排队
        pendingWebhookDispatches.splice(idx, 1);
        if (silentTriage) webhookTriageTurnCount += 1;
        post({ type: "log", level: "info", message: `Webhook「${item.rule.name}」已送达总控${silentTriage ? "（静默分诊）" : ""}：${item.summary}` });
        reportWebhookOutcome(item.deliveryIds, "accepted", silentTriage ? "已送达总控静默分诊" : "已送达总控主线分析");

        const handlePromptError = (error: unknown, managedByIm: boolean): boolean => {
          if (isTransientWebhookPromptError(error) && item.retries < WEBHOOK_TRANSIENT_MAX_RETRIES) {
            if (liveSessions.has(target.session.sessionId) && !target.session.isStreaming) {
              completeTurn(target);
              target.busy = false;
              target.status = "就绪";
              emitState();
              emitPaneStateFor(target);
            }
            pendingWebhookDispatches.unshift({ ...item, retries: item.retries + 1, queuedNotified: true });
            reportWebhookOutcome(item.deliveryIds, "accepted", "总控状态切换中，已自动重新排队等待触发");
            scheduleWebhookDispatchRetry();
            return true;
          }
          const msg = `总控处理失败：${errorText(error)}`;
          if (!managedByIm && liveSessions.has(target.session.sessionId)) {
            completeTurn(target);
            target.busy = false;
            target.status = "Webhook 分析失败";
            setTerminalRunStatus(target, "failed");
            emitState();
            emitPaneStateFor(target);
          }
          reportWebhookOutcome(item.deliveryIds, "error", msg);
          post({ type: "log", level: "warn", message: `总控处理 Webhook「${item.rule.name}」失败：${errorText(error)}` });
          if (pendingWebhookDispatches.length > 0) {
            queueMicrotask(() => void pumpPendingWebhookDispatches());
          }
          return false;
        };

        if (!silentTriage && target.im) {
          startImTurn(target, item.prompt, {
            onError: (error) => handlePromptError(error, true)
          });
          break;
        }

        target.busy = true;
        target.status = `分析 Webhook：${item.rule.name}`;
        target.abortRequested = false;
        target.runStatus = "running";
        patchSessionRunStatus(target);
        beginTurn(target);
        if (target === activeRuntime) emitState();
        emitPaneStateFor(target);
        void target.session.prompt(item.prompt).catch((error) => handlePromptError(error, false));
        break;
      }
    }
  } finally {
    webhookDispatchPumping = false;
  }
}

async function handleIncomingWebhookEvent(rule: WebhookRule, event: WebhookNormalizedEvent): Promise<void> {
  const deliveryIds = event.deliveryIds?.length ? event.deliveryIds : [event.deliveryId];
  const summary = summarizeWebhookEvent(event);
  // P3.1 零 Token 防骚扰漏斗：冷却去重 + Quiet Hours 降噪（P0 紧急告警仍直通）
  const nowMs = Date.now();
  const proactiveGate = ensurePersonalProactiveGate();
  const funnelCandidateFp = computeWebhookFunnelFingerprint(rule, event);
  const funnelDecision = evaluateWebhookFunnel({
    rule,
    event,
    lastEmittedAt: proactiveGate.lastEmittedAt(funnelCandidateFp),
    inQuietHours: isWithinQuietHours(nowMs, settings?.personal?.proactiveRhythm),
    nowMs
  });
  if (funnelDecision.action === "suppress") {
    reportWebhookOutcome(deliveryIds, "filtered", funnelDecision.reason);
    post({ type: "log", level: "info", message: `Webhook「${rule.name}」${funnelDecision.reason}：${summary}` });
    return;
  }
  if ((rule.cooldownSeconds ?? 0) > 0) {
    proactiveGate.markEmitted(funnelDecision.fingerprint, nowMs);
  }
  const matchedRoute = matchPersonalRouteForWebhook(rule, event, settings?.personal?.routes);
  const resolvedWorkspace = rule.workspace?.trim()
    || matchedRoute?.workspace
    || (rule.provider === "generic" ? settings?.personal?.homeWorkspace?.trim() : undefined);
  const resolvedAgentId = rule.agentId?.trim() || matchedRoute?.agentId;
  const resolvedAgent = resolvedAgentId ? settings?.agents.find((agent) => agent.id === resolvedAgentId && !agent.archived) : undefined;
  const globalCeiling = effectivePersonalWorkerAccessMode(settings?.personal);
  const routeCeiling = matchedRoute?.accessMode ? clampAccessModeToCeiling(matchedRoute.accessMode, globalCeiling) : globalCeiling;
  const effectiveAccessMode = clampAccessModeToCeiling(rule.accessMode, routeCeiling);
  const zeroSha = /^0{40,}$/u;
  const gitTarget: AutomationGitTarget | undefined = rule.autoFetchWorktree && event.afterSha && !zeroSha.test(event.afterSha)
    ? {
        ...(event.ref ? { ref: event.ref } : {}),
        targetSha: event.afterSha,
        ...(event.beforeSha && !zeroSha.test(event.beforeSha) ? { baseSha: event.beforeSha } : {}),
        cleanupOnFinish: true
      }
    : undefined;

  const personalEnabled = settings?.personal?.enabled === true;
  const proactiveMode = effectivePersonalProactiveMode(settings?.personal);

  // 模式 1：直连后台助手（跳过首轮总控 LLM 分诊，跑完仍按总控通道汇报）
  if (rule.deliveryMode === "direct") {
    if (!resolvedWorkspace) {
      const msg = "直连模式未配置工作区，且未能按仓库名匹配到总控项目路由，请在规则中指定工作区或绑定路由";
      reportWebhookOutcome(deliveryIds, "error", msg);
      post({ type: "log", level: "warn", message: `Webhook「${rule.name}」${msg}：${summary}` });
      return;
    }
    if (personalEnabled && proactiveMode === "off") {
      reportWebhookOutcome(deliveryIds, "filtered", "个人总控主动模式为 off，已跳过");
      post({ type: "log", level: "info", message: `Webhook「${rule.name}」已接收，但个人总控主动模式为 off，已跳过：${summary}` });
      return;
    }
    const directPrompt = formatWebhookPromptForDirectTask({ rule, event });
    const targetAgent = resolvedAgent ?? currentAgent ?? activeAgent();
    const taskName = `Review · ${event.repoName || rule.name}${event.prNumber !== undefined ? ` !${event.prNumber}` : event.branch ? `@${event.branch}` : ""}`;
    if (personalEnabled && proactiveMode === "observe" && personalReliability) {
      const proposal = personalReliability.addObserveProposal({
        name: taskName,
        prompt: directPrompt,
        workspace: resolvedWorkspace,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        accessMode: effectiveAccessMode,
        reason: `Webhook（${rule.name}）：${summary}`,
        source: "webhook",
        ...(gitTarget ? { gitTarget } : {})
      });
      post({ type: "im.proposal", proposal });
      emitPersonalStatus();
      reportWebhookOutcome(deliveryIds, "accepted", "观察模式：已生成拟派单建议卡待批准");
      post({ type: "log", level: "info", message: `Webhook「${rule.name}」已生成拟派单建议卡（观察模式）：${summary}` });
      return;
    }
    const replyTo = personalEnabled && funnelDecision.action !== "downgrade-silent"
      ? resolveLivePersonalReplyTarget({ sessionId: "personal-main", source: "personal" })
      : undefined;
    try {
      dispatchAutomationTask({
        name: taskName,
        prompt: directPrompt,
        workspace: resolvedWorkspace,
        agentId: targetAgent.id,
        accessMode: effectiveAccessMode,
        ...(matchedRoute?.worktreeIsolation ? { worktreeIsolation: true } : {}),
        ...(gitTarget ? { gitTarget } : {}),
        ...(replyTo ? { replyTo } : {})
      }, targetAgent.id);
    } catch (error) {
      const msg = `直连派单失败：${errorText(error)}`;
      reportWebhookOutcome(deliveryIds, "error", msg);
      post({ type: "log", level: "warn", message: `Webhook「${rule.name}」${msg}` });
      return;
    }
    const pausedNote = automationScheduler?.paused() ? "（后台调度当前已暂停，已排队等待恢复）" : "";
    reportWebhookOutcome(deliveryIds, "accepted", `已直连派发给「${targetAgent.name}」${pausedNote}`);
    post({ type: "log", level: "info", message: `Webhook「${rule.name}」已直连派发给「${targetAgent.name}」${pausedNote}：${summary}` });
    return;
  }

  // 模式 2/3：交由个人总控分析与动态派单（personal-main / personal-silent）
  if (!personalEnabled) {
    const msg = "个人总控模式尚未开启（请在设置中开启个人总控，或将规则改为直连后台助手并指定工作区）";
    reportWebhookOutcome(deliveryIds, "error", msg);
    post({
      type: "log",
      level: "warn",
      message: `收到 Webhook「${rule.name}」（${summary}），但${msg}`
    });
    return;
  }
  if (proactiveMode === "off") {
    reportWebhookOutcome(deliveryIds, "filtered", "个人总控主动模式为 off，已忽略");
    post({ type: "log", level: "info", message: `Webhook「${rule.name}」已接收，但个人总控主动模式为 off，已忽略：${summary}` });
    return;
  }

  const silentTriage = rule.deliveryMode === "personal-silent" || funnelDecision.action === "downgrade-silent";
  let prompt = formatWebhookPromptForPersonal({
    rule,
    event,
    matchedRoute,
    resolvedWorkspace,
    resolvedAgentId: resolvedAgent?.id ?? resolvedAgentId,
    resolvedAgentName: resolvedAgent?.name,
    effectiveAccessMode,
    silentTriage
  });
  if (proactiveMode === "observe") {
    prompt += "\n\n【观察模式要求】当前总控处于观察模式（observe），调用 `task_dispatch` 时请务必传 `proactive: true`，由系统生成拟派单建议卡等待用户一键确认。";
  }

  if (pendingWebhookDispatches.length >= WEBHOOK_PENDING_QUEUE_LIMIT) {
    const msg = `待处理 Webhook 队列已达上限（${WEBHOOK_PENDING_QUEUE_LIMIT} 条），已拒绝本次入队`;
    reportWebhookOutcome(deliveryIds, "error", msg);
    post({ type: "log", level: "warn", message: `Webhook「${rule.name}」${msg}` });
    return;
  }
  pendingWebhookDispatches.push({
    rule,
    event,
    deliveryIds,
    prompt,
    silentTriage,
    summary,
    retries: 0
  });
  await pumpPendingWebhookDispatches();
}

/**
 * Session-scoped todo file: `<agentDir>/chatanytime-sessions/<agentId>/todos/<sessionId>.json`.
 * agentId 缺省跟随当前 Agent；跨角色冷恢复会话必须显式传 record.agent.id，
 * 否则会把一个角色的 todo 写进另一个角色的目录。
 */
function sessionTodosPath(sessionId: string, agentId?: string): string {
  const root = agentId ? join(getAgentDir(), "chatanytime-sessions", agentId) : agentSessionRoot();
  if (!root) throw new Error("当前没有可用的 Agent，无法定位任务存储");
  return join(root, "todos", `${sessionId}.json`);
}

/** 会话正文索引：`<agentDir>/pidesktop-session-text-index.json`（派生数据，可随时删）。 */
function sessionTextIndexPath(): string {
  return join(getAgentDir(), "pidesktop-session-text-index.json");
}

let sessionTextIndex: SessionTextIndex | undefined;
let sessionTextIndexSaveTimer: ReturnType<typeof setTimeout> | undefined;
/** 最近一次 session.search 的 requestId：扫描途中被新查询取代时提前退出。 */
let latestSessionSearchRequest: string | undefined;

/** 索引落盘 5s 节流（异步写盘避免阻塞事件循环）：搜索是用户动作，几 MB 的全量重写不必每次都做。 */
function scheduleSessionTextIndexSave(): void {
  if (sessionTextIndexSaveTimer) return;
  sessionTextIndexSaveTimer = setTimeout(() => {
    sessionTextIndexSaveTimer = undefined;
    if (!sessionTextIndex) return;
    void saveSessionTextIndexAsync(sessionTextIndexPath(), sessionTextIndex).catch((error) => {
      void post({ type: "log", level: "warn", message: `保存会话检索索引失败：${errorText(error)}` });
    });
  }, 5_000);
  sessionTextIndexSaveTimer.unref?.();
}

/** 让出事件循环：逐文件扫描期间保持 utility 的推送与命令处理可响应。 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** 增量同步指定会话集合的纯文本检索索引（UI 侧栏搜索与 AI history_* 工具共用同一份内存缓存）。 */
async function ensureSessionTextIndexSynced(
  sessions: readonly SessionSummary[],
  isCancelled?: () => boolean
): Promise<SessionTextIndex> {
  if (!sessionTextIndex) sessionTextIndex = loadSessionTextIndex(sessionTextIndexPath());
  let changed = false;
  for (const session of sessions) {
    if (isCancelled?.()) return sessionTextIndex;
    if (updateSessionTextEntry(sessionTextIndex, session.path)) changed = true;
    await yieldToEventLoop();
  }
  if (isCancelled?.()) return sessionTextIndex;
  if (changed) {
    pruneSessionTextIndex(sessionTextIndex, MAX_INDEX_CHARS);
    scheduleSessionTextIndexSave();
  }
  return sessionTextIndex;
}

function sessionPlansPath(agentId: string, sessionId: string): string {
  return join(getAgentDir(), "chatanytime-sessions", agentId, "plans", `${sessionId}.json`);
}

/** 会话级电脑控制模式状态：`<agentDir>/chatanytime-sessions/<agentId>/computer-mode/<sessionId>.json`。 */
function sessionComputerModePath(agentId: string, sessionId: string): string {
  return join(getAgentDir(), "chatanytime-sessions", agentId, "computer-mode", `${sessionId}.json`);
}

/** 会话级团队模式状态：`<agentDir>/chatanytime-sessions/<agentId>/team-mode/<sessionId>.json`。 */
function sessionTeamModePath(agentId: string, sessionId: string): string {
  return join(getAgentDir(), "chatanytime-sessions", agentId, "team-mode", `${sessionId}.json`);
}

/**
 * 切换会话的电脑控制模式：更新 record 状态 → 原子写盘（会话级，重开后恢复）→
 * 重算活动工具集（computer_* 注入/移除）→ 广播快照（渲染端据此置亮顶栏按钮）。
 *
 * 与 setDesignMode 同款纪律：状态未变时幂等早退（同一开关重复到达不白做一次
 * 前缀重算）；写盘 best-effort，失败不影响内存状态。
 */
function setComputerMode(record: SessionRuntimeRecord, enabled: boolean): void {
  if (record.computerMode.enabled === enabled) return;
  record.computerMode = { enabled };
  try {
    writeComputerMode(sessionComputerModePath(record.agent.id, record.session.sessionId), enabled);
  } catch (error) {
    void post({ type: "log", level: "warn", message: `保存电脑控制模式状态失败：${errorText(error)}` });
  }
  reconcileActiveTools(record);
  if (record === activeRuntime) emitState();
  else emitPaneStateFor(record);
}

/**
 * 切换会话的团队模式：更新 record 状态 → 原子写盘（会话级，重开后恢复）→
 * 重算活动工具集（team_* 注入/移除）→ 广播快照（渲染端据此置亮顶栏按钮）。
 * 关掉只撤工具，不停止已创建的成员——成员状态条仍显示并提供「全部停止」。
 */
function setTeamMode(record: SessionRuntimeRecord, enabled: boolean): void {
  if (record.teamMode.enabled === enabled) return;
  record.teamMode = { enabled };
  try {
    writeTeamMode(sessionTeamModePath(record.agent.id, record.session.sessionId), enabled);
  } catch (error) {
    void post({ type: "log", level: "warn", message: `保存团队模式状态失败：${errorText(error)}` });
  }
  reconcileActiveTools(record);
  if (record === activeRuntime) emitState();
  else emitPaneStateFor(record);
}

/**
 * 切换会话的计划模式：更新 record 状态（进入时挂上完整叙事待注入）、原子写盘
 * （会话级，重开后恢复）并广播快照。写入失败不影响内存状态（best-effort）。
 * 路径按 record.agent 计算——后台 parked 会话切换时全局 currentAgent 可能已
 * 指向别的助手，不能用全局算存储目录。
 */
function setPlanMode(record: SessionRuntimeRecord, enabled: boolean): void {
  record.planState = { enabled, narrate: enabled ? "full" : undefined };
  try {
    writePlanMode(sessionPlansPath(record.agent.id, record.session.sessionId), enabled);
  } catch (error) {
    void post({ type: "log", level: "warn", message: `保存计划模式状态失败：${errorText(error)}` });
  }
  if (record === activeRuntime) emitState();
  else emitPaneStateFor(record);
}

/**
 * Build the Todo customTools for a session-scoped store + pace tracker.
 *
 * 验收依赖在会话创建时冻结：run 固定走本会话的工作区与用户配置的 shell
 * （shellPath / commandPrefix，与内建 bash 同源），shellEnabled 读角色工具
 * 开关（关闭 bash/powershell 的会话不能从 todo 侧偷偷起 shell），
 * requestPermission 走与 bash 完全相同的权限轴（ask 模式会弹「执行命令」卡，
 * workspace/full 自动放行，read-only 直接拒绝），checkBlock 再跑一道用户的
 * tool_call deny 钩子——三条其它 shell 通路（bash/powershell/钩子命令）都过
 * 的检查，验收命令不能少。
 */
function buildTodoTools(
  store: TodoStore,
  pace: runtimeTodoTools.TodoPaceTracker,
  session: Pick<SessionRuntimeRecord, "workspace" | "agent" | "permissionDeps"> & {
    shellPath?: string;
    commandPrefix?: string;
    checkBlock?: (command: string) => { blocked: boolean; reason?: string };
  }
): ToolDefinition[] {
  return runtimeTodoTools.buildTodoTools({
    store,
    pace,
    verify: {
      run: (command, signal) => runVerifyCommand(command, {
        cwd: session.workspace,
        signal,
        ...(session.shellPath ? { shellPath: session.shellPath } : {}),
        ...(session.commandPrefix ? { commandPrefix: session.commandPrefix } : {})
      }),
      shellEnabled: () => session.agent.tools?.bash !== false || session.agent.tools?.powershell === true,
      requestPermission: async (command, toolCallId) => {
        const decision = await runtimePermissions.requestPermission(session.permissionDeps, "bash", { command }, toolCallId);
        return !isPermissionDenied(decision);
      },
      ...(session.checkBlock ? { checkBlock: session.checkBlock } : {})
    }
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 快照的上下文占用：Pi 官方估算 + record 上的会话累计缓存命中率 + 三段明细。 */
function snapshotContextUsage(record: SessionRuntimeRecord | undefined): ContextUsage | undefined {
  if (!record) return undefined;
  const base = record.contextUsageCache;
  if (!base) return undefined;
  return { ...base, cacheHitRate: runtimeContextUsage.cacheHitRateFrom(record.cacheUsage), ...(record.contextBreakdown ? { breakdown: record.contextBreakdown } : {}) };
}

/** 快照的性能统计：时间/轮步来自事件累计，token 计数合入 cacheUsage（单一账本）；流式期间附带实时读数。 */
function snapshotSpeedStats(record: SessionRuntimeRecord | undefined): SpeedStats | undefined {
  if (!record) return undefined;
  return {
    ...record.speedStats,
    promptTokens: record.cacheUsage.promptTokens,
    outputTokens: record.cacheUsage.outputTokens,
    ...(record.speedLive ? { live: record.speedLive } : {})
  };
}

/**
 * 重算上下文三段明细。消息段是 O(transcript) 的估算，只在稳定边界调用
 * （消息完成、压缩、切模型、活动工具集变化），流式期间沿用上一帧——dsh
 * 的环在采样间隙同样不动。工具段按**实际声明**的完整内容指纹缓存，避免每次
 * stringify 全部 schema。
 */
function refreshContextBreakdown(record: SessionRuntimeRecord): void {
  const session = record.session;
  // 工具段以 Pi 真正下发给模型的声明（session.state.tools）为唯一数据源：
  // 它已应用 prepareLoadout 的描述投影（codemode 会给可调用工具追加脚本调用
  // 说明），而注册表定义（getAllTools）是投影前的原始定义——同名工具的 schema/
  // 描述更新、exposure 或描述投影变化时两者并不同源，按注册表过滤会读到旧成本。
  // 声明数组本身就是模型看到的清单：不需要再按名字去重或按活动集过滤。
  const declared: contextBreakdown.ToolSchemaDescriptor[] = session.state.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters
  }));
  record.toolTokensCache = contextBreakdown.cachedToolTokens(record.toolTokensCache, declared);
  record.contextBreakdown = contextBreakdown.estimateContextBreakdown({
    systemPrompt: session.systemPrompt,
    toolTokens: record.toolTokensCache.tokens,
    messages: session.state.messages
  });
  // 同一稳定边界顺带刷新 contextUsage（见字段注释：SDK 内部要重建 projection）。
  // SDK 返回 {tokens,contextWindow,percent}；cacheHitRate 由快照按累计账本合并。
  try {
    const usage = session.getContextUsage();
    record.contextUsageCache = usage ? { ...usage, cacheHitRate: null } : undefined;
  } catch {
    // 估算失败不影响消息落定/渲染；保留上一帧读数，下一次稳定边界再试。
  }
}

/**
 * Pi 内置 MCP 扩展自己维护的共享 resource 工具（服务器有 resources 且 exposure
 * 为 direct 时由它注册并激活）。名字不带 `mcp__` 前缀，因此不在 app 的
 * toolNamesFor 的 MCP 分支管辖范围内：所有归位路径（toolNamesFor）必须原样保留，
 * 否则会把 Pi 的合法活动项误删。
 */
const PI_MCP_RESOURCE_TOOL_NAMES = new Set(["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]);

/**
 * MCP 工具落地/定义变化后的统一收口（由 Pi MCP 扩展的 registerTool/setActiveTools
 * 通知驱动，零模型调用）：
 * 1. 需要时按现有活动集策略归位（toolNamesFor 以「当前活动集」为源，只保留仍为
 *    direct/model-only 的 MCP 工具）——不从注册表全量复活已删除/hidden/codemode
 *    工具，也不误删 Pi 维护的合法活动项（共享 MCP resource 工具）；
 * 2. 重算上下文明细；
 * 3. 声明真的变化时向当前/分屏会话推必要帧。
 */
function applyToolSetChange(record: SessionRuntimeRecord): void {
  const before = record.toolTokensCache?.fingerprint;
  const current = record.session.getActiveToolNames();
  // 共享 resource 工具的保留已折进 toolNamesFor（所有归位路径共用同一不变量）。
  const desired = toolNamesFor(record, !hasImageInput(record.session.model));
  const desiredSet = new Set(desired);
  const currentSet = new Set(current);
  const needsReconcile = desiredSet.size !== currentSet.size || [...desiredSet].some((name) => !currentSet.has(name));
  if (needsReconcile) record.session.setActiveToolsByName(desired);
  refreshContextBreakdown(record);
  if (record.toolTokensCache?.fingerprint === before) return;
  emitPaneStateFor(record);
  if (record === activeRuntime) emitState();
}

function runtimeSkillPrompt(name: string, instructions?: string, record: SessionRuntimeRecord | undefined = activeRuntime, trigger: "manual" | "automation" = "manual"): string {
  const skills = workspaceResources.load(record?.workspace ?? workspace).discoveredSkills;
  const prompt = runtimeSkills.buildRuntimeSkillPrompt(skills, name, instructions, record?.session.getActiveToolNames().includes("read") ?? false);
  const matched = skills.find((item) => item.name === name || item.slug === name);
  if (matched) recordExplicitSkillInvocation(record, matched, trigger);
  return prompt;
}

/** 自定义命令发送时展开（重读模板文件，热更新无需重载资源）。 */
function runtimeCommandPrompt(name: string, args?: string, record: SessionRuntimeRecord | undefined = activeRuntime): string {
  const commands = workspaceResources.load(record?.workspace ?? workspace).discoveredCommands;
  return commandCatalog.buildRuntimeCommandPrompt(commands, name, args);
}

/**
 * 斜杠调用 prompt：invocations 决定展开什么，text 是共享的用户要求/命令参数。
 * 单调用沿用既有 skill/command 展开与 marker（字节与历史版本一致）；≥两个调用
 * 各自取一段正文（不含共享文本）合并，共享文本只在末尾出现一次。
 */
function runtimeInvocationPrompt(invocations: readonly SlashInvocation[], text: string | undefined, record: SessionRuntimeRecord | undefined = activeRuntime): string {
  const shared = text?.trim() ?? "";
  const single = invocations.length === 1 ? invocations[0] : undefined;
  if (single) {
    return single.kind === "skill" ? runtimeSkillPrompt(single.name, shared, record, "manual") : runtimeCommandPrompt(single.name, shared, record);
  }
  const hasReadTool = record?.session.getActiveToolNames().includes("read") ?? false;
  const resources = workspaceResources.load(record?.workspace ?? workspace);
  const segments: InvocationSegment[] = invocations.map((item) => {
    if (item.kind === "skill") {
      const resolved = runtimeSkills.buildRuntimeSkillBody(resources.discoveredSkills, item.name, undefined, hasReadTool);
      const matched = resources.discoveredSkills.find((entry) => entry.name === item.name || entry.slug === item.name);
      if (matched) recordExplicitSkillInvocation(record, matched, "manual");
      return { kind: item.kind, name: resolved.name, body: resolved.body };
    }
    return { kind: item.kind, name: item.name, body: commandCatalog.expandRuntimeCommand(resources.discoveredCommands, item.name, undefined) };
  });
  return buildMultiInvocationPrompt(invocations, shared, composeInvocationBody(segments, shared));
}

/**
 * 分屏目标解析：带 sessionId 的命令定位到对应 live record（parked 亦可），
 * 缺省为激活会话。目标不在运行中（被回收/删除）时抛错——渲染端格子随会话
 * 列表修剪，正常流程不会命中。
 */
function resolveTargetRecord(sessionId: string | undefined): SessionRuntimeRecord {
  if (!sessionId) {
    if (!activeRuntime) throw new Error("请先打开工作区，再发送消息");
    return activeRuntime;
  }
  const record = liveSessions.get(sessionId);
  if (!record) throw new Error("该会话不在运行中（可能已被回收），请重新打开");
  return record;
}

/**
 * 传输层 tool 输出字符上限：渲染端只做截断展示（20K/60K 两档），超长输出
 * 不必整份过 IPC——record.executions 保留原文（主进程还要从输出解析产物路径），
 * 仅在构建快照时截断。
 */
const MAX_TRANSFERRED_OUTPUT_CHARS = 60_000;

function truncateTransferredOutput(output: string | undefined): string | undefined {
  if (output === undefined || output.length <= MAX_TRANSFERRED_OUTPUT_CHARS) return output;
  return `${output.slice(0, MAX_TRANSFERRED_OUTPUT_CHARS)}\n…（输出过长，已截断显示）`;
}

/** 会话级字段构建（snapshot 与分屏 session.state 共用）：全部来自该 record。 */
function paneSnapshotFrom(record: SessionRuntimeRecord): SessionPaneSnapshot {
  // 每次构建快照顺手复查工作区可用性（readOnlyReasonFor 内部 10s 缓存）：
  // 目录恢复后无需用户在别处触发动作，下一帧快照即可解除只读。
  refreshReadOnlyReason(record);
  const session = record.session;
  const messages = record.displayHistory.timeline(session.state.streamingMessage);
  return {
    sessionId: session.sessionId,
    sessionFile: session.sessionManager.getSessionFile(),
    workspace: record.workspace,
    agentId: record.agent.id,
    agentName: record.agent.name,
    ...(record.readOnlyReason ? { readOnlyReason: record.readOnlyReason } : {}),
    model: session.model ? { provider: session.model.provider, id: session.model.id } : undefined,
    thinkingLevel: session.thinkingLevel,
    busy: runActive(record),
    status: record.status,
    turnTiming: record.turnTiming,
    // 待发送队列实时读取 Pi 会话的 steering/followUp 状态（图片镜像随之按
    // 队列当前长度对齐截断，多出的头部 = 已注入回合的项）；queue_update 事件
    // 走 default 分支立即 flush，渲染端随 emit 同步。
    queuedMessages: queueSnapshotMessages(alignQueueState(
      session.getSteeringMessages(),
      session.getFollowUpMessages(),
      record
    )),
    contextUsage: snapshotContextUsage(record),
    speedStats: snapshotSpeedStats(record),
    planMode: record.planState.enabled,
    computerMode: record.computerMode.enabled,
    teamMode: record.teamMode.enabled,
    ...(record.teamRuntime ? { team: record.teamRuntime.snapshot() } : {}),
    messages,
    executions: [...record.executions.values()].map((execution) => {
      const output = truncateTransferredOutput(execution.output);
      return output === execution.output ? execution : { ...execution, output };
    })
  };
}

function snapshot(): RuntimeSnapshot {
  const record = activeRuntime;
  const pane = record ? paneSnapshotFrom(record) : undefined;
  return {
    workspace: record?.workspace ?? workspace,
    gitBranch,
    ...(pane?.readOnlyReason ? { readOnlyReason: pane.readOnlyReason } : {}),
    agentId: pane?.agentId ?? currentAgent?.id ?? "default",
    agentName: pane?.agentName ?? currentAgent?.name ?? "默认助手",
    sessionId: pane?.sessionId,
    sessionFile: pane?.sessionFile,
    model: pane?.model ?? selectedModel,
    thinkingLevel: pane?.thinkingLevel ?? thinkingLevel,
    busy: (record ? runActive(record) : false) || transitionStatus !== undefined,
    status: transitionStatus ?? record?.status ?? status,
    turnTiming: pane?.turnTiming,
    queuedMessages: pane?.queuedMessages ?? [],
    contextUsage: pane?.contextUsage,
    speedStats: pane?.speedStats,
    // 计划模式/电脑控制模式都是会话级协作状态（与访问模式独立）：快照只反映激活会话。
    planMode: pane?.planMode ?? false,
    computerMode: pane?.computerMode ?? false,
    teamMode: pane?.teamMode ?? false,
    team: pane?.team,
    messages: pane?.messages ?? [],
    executions: pane?.executions ?? [],
    backgroundProcesses: backgroundProcesses.list(),
    sessions: currentSessions,
    recentWorkspaces,
    workspaceGroups
  };
}

function emitPaneSnapshot(record: SessionRuntimeRecord, forceFull = false): void {
  const next = paneSnapshotFrom(record);
  const key = next.sessionId ?? record.session.sessionId;
  const previous = lastPaneEmit.get(key);
  if (forceFull || !previous || previous.sessionId !== next.sessionId) {
    const executions = executionSnapshots(next.executions, previous?.executions);
    next.revision = (record.paneRevision ?? 0) + 1;
    record.paneRevision = next.revision;
    lastPaneEmit.set(key, makeEmitted(next, executions));
    post({ type: "session.state", snapshot: next });
    return;
  }
  const fields = paneFieldsPatch(previous.snapshot, next);
  const messages = diffChatMessages(previous.messages, next.messages);
  const { patch: executions, snapshots } = diffToolExecutions(previous.executions, next.executions);
  if (!messages && !executions && Object.keys(fields).every((key) => key === "sessionId")) return;
  next.revision = (record.paneRevision ?? 0) + 1;
  record.paneRevision = next.revision;
  fields.revision = next.revision;
  lastPaneEmit.set(key, makeEmitted(next, snapshots));
  post({ type: "session.state.patch", snapshot: fields, messages, executions });
}

/**
 * 推送一个分屏格子（watched 非激活会话）的会话级快照。immediate 生命周期转换
 * 立即 flush，流式 token 批量按 100ms（10fps）合帧（宽于激活会话的 50ms）；
 * 定时器挂在 record 上，各格子互不影响。激活或未 watch 的记录是 no-op
 * （激活会话走 state 通道）。
 */
function schedulePaneEmit(record: SessionRuntimeRecord, immediate: boolean): void {
  if (record === activeRuntime || !renderedSessions.has(record.session.sessionId) || hiddenPaneSessions.has(record.session.sessionId)) return;
  if (immediate) {
    if (record.paneFlushTimer) {
      clearTimeout(record.paneFlushTimer);
      record.paneFlushTimer = undefined;
    }
    emitPaneSnapshot(record);
    return;
  }
  if (record.paneFlushTimer) return;
  record.paneFlushTimer = setTimeout(() => {
    record.paneFlushTimer = undefined;
    emitPaneSnapshot(record);
  }, PANE_STREAM_FLUSH_INTERVAL_MS);
}

/**
 * 命令直接改动某 record 后：parked 且 watched 时把该格快照推给渲染端。
 * 激活会话由调用点已有的 emitState() 覆盖（此处 no-op），未 watch 的
 * parked 会话无处渲染（同样 no-op）。
 */
function emitPaneStateFor(record: SessionRuntimeRecord): void {
  schedulePaneEmit(record, true);
}

/** Overlay a session's run status onto the sidebar list. */
function patchSessionRunStatus(record: SessionRuntimeRecord): void {
  currentSessions = currentSessions.map((item) => item.id === record.session.sessionId ? { ...item, runStatus: record.runStatus } : item);
}

/**
 * 新会话（新建话题、删除当前会话后自动补的空白会话）创建后立即合并进侧边栏
 * 列表，无需等全量 refreshSessions 的磁盘扫描：左侧第一时间出现该话题，发送
 * 消息时 runStatus "running" 也能经 patchSessionRunStatus 即时打上「执行中」
 * 圆点。列表现在是跨助手全量，任何 record 都无条件合并；已在列表中的会话
 * 保持不动，精确信息仍由 refreshSessions 校正。
 */
function ensureSessionInList(record: SessionRuntimeRecord): void {
  const manager = record.session.sessionManager;
  // A freshly created session always carries a file; guard the optional for safety.
  const path = manager.getSessionFile();
  if (!path) return;
  const title = manager.getSessionName() ?? "新会话";
  const incoming: SessionSummary = {
    id: manager.getSessionId(),
    path,
    workspace: record.workspace,
    agentId: record.agent.id,
    title,
    modifiedAt: Date.now(),
    messageCount: 0,
    ...(record.origin ? { origin: record.origin } : {})
  };
  const alreadyListed = currentSessions.some((item) => resolve(item.path).toLowerCase() === resolve(incoming.path).toLowerCase());
  if (!alreadyListed) currentSessions = mergeSessionSummary(currentSessions, incoming);
}

/**
 * Resolve a session's dot to a terminal outcome. Terminal dots (green/red) are
 * unread notifications about a turn the user hasn't seen: they only stay on
 * parked sessions, and clear as soon as the session is activated. The active
 * session's outcome is already visible in the conversation, so it gets none.
 */
function setTerminalRunStatus(record: SessionRuntimeRecord, outcome: TerminalRunStatus): void {
  // 「已完成」记录与圆点解耦：可见会话不留圆点（结果就在眼前），但它确实结束了一轮，
  // 切走后用户还要靠侧栏顶部的分区把它找回来（2026-11-13）。
  rememberSessionCompletion(record, outcome);
  // 分屏中被 watch 的会话与激活会话同待遇：结果直接可见，不设终端圆点。
  const visible = record === activeRuntime || renderedSessions.has(record.session.sessionId);
  record.runStatus = visible ? undefined : outcome;
  patchSessionRunStatus(record);
}

let sessionsRefreshTimer: ReturnType<typeof setTimeout> | undefined;

/** Debounced session-list refresh so finished turns update title/order promptly. */
function scheduleSessionsRefresh(): void {
  if (sessionsRefreshTimer) return;
  sessionsRefreshTimer = setTimeout(() => {
    sessionsRefreshTimer = undefined;
    void refreshSessions().then(() => emitState()).catch((error) => {
      post({ type: "log", level: "warn", message: `刷新会话列表失败：${errorText(error)}` });
    });
  }, 500);
}

function rememberSessionManagerForReopen(record: SessionRuntimeRecord): void {
  const manager = record.session.sessionManager;
  const file = manager.getSessionFile();
  if (!file) return;
  try {
    const info = statSync(file);
    recentSessionManagers.remember({
      path: file,
      agentId: record.agent.id,
      workspace: record.workspace,
      mtimeMs: info.mtimeMs,
      size: info.size,
      manager,
      // 用户使用顺序 = 该记录最后一次被激活的时间：批量驱逐时循环顺序是
      // 「激活时间降序」，拿入缓存顺序当 LRU 键会把最旧会话误判成最新。
      origin: "release",
      usedAt: record.activatedAt
    });
  } catch {
    // 文件已删除/不可读：不缓存，后续按正常 open 路径报错或重建。
  }
}

/**
 * 摘要冷扫描产生的 manager 准入（2026-11-18 P0 冷开优化）。
 *
 * 列表刷新为了算摘要本来就把正文整读了一遍；那份 manager 直接进缓存，下一次
 * 打开同一会话就零解析。但扫描是**机会性**的：只有能证明「无主 + 签名稳定」
 * 才准入，而且只花 release 条目之外的剩余额度（见 session-manager-cache.ts）。
 */
function rememberScannedSessionManager(input: {
  path: string;
  agentId: string;
  header: SessionHeaderLine;
  mtimeMs: number;
  size: number;
  /** 摘要扫描注入的是结构化最小接口（便于测试注入假 manager）；真实调用方给的是 SessionManager。 */
  manager: SessionEntrySource;
}): void {
  // 1) 现场复验签名：解析期间文件可能被追加（正在跑的会话），旧签名对应的是旧内容。
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(input.path);
  } catch {
    return;
  }
  if (info.mtimeMs !== input.mtimeMs || info.size !== input.size) return;
  // 2) 身份必须自洽：头部与 manager 不是同一会话时绝不入缓存。
  if (!input.header.id || input.header.id !== input.manager.getSessionId()) return;
  // 3) 已有 live 记录：那份 manager 才是权威，别在同一路径上再压一份历史。
  const key = resolve(input.path).toLowerCase();
  for (const record of liveSessions.values()) {
    const file = record.session.sessionManager.getSessionFile();
    if (file && resolve(file).toLowerCase() === key) return;
  }
  // 4) 归属不明（缺 cwd 的老会话/损坏文件）不入缓存：take 的身份校验也无从匹配。
  const headerCwd = input.header.cwd.trim();
  if (!headerCwd) return;
  recentSessionManagers.remember({
    path: input.path,
    agentId: input.agentId,
    workspace: resolve(headerCwd),
    mtimeMs: info.mtimeMs,
    size: info.size,
    // 真实调用链上这里一定是 SessionManager（摘要扫描的 openSession 就是它的 open）。
    manager: input.manager as SessionManager,
    origin: "scan"
  });
}

/**
 * 冷开解析出的 manager 顺手喂给摘要缓存：紧随其后的列表刷新（首次启动时
 * createSession 内部就会触发一次）因此不必再整读同一个文件。摘要缓存是纯增益，
 * 任何失败都忽略。
 */
function rememberSessionSummaryFromManager(
  target: string,
  manager: SessionManager,
  info: { mtimeMs: number; size: number; mtime: Date },
  provided?: SessionHeaderLine
): void {
  try {
    const header = provided ?? readSessionHeaderLine(target);
    if (!header) return;
    seedSessionSummary(sessionSummaryCacheFor(), {
      path: target,
      header,
      mtimeMs: info.mtimeMs,
      size: info.size,
      mtime: info.mtime,
      manager
    });
  } catch {
    // 摘要缓存不影响打开的成败。
  }
}

/** manager 获取阶段的结果：manager + 取用当时的文件签名（供中断时回缓存）。 */
interface SessionManagerAcquisition {
  manager: SessionManager;
  /** 文件签名；不可 stat 时缺失（此时不作为回缓存依据）。 */
  signature?: { mtimeMs: number; size: number };
  /** 来自有界缓存：本次没有发生整文件解析。 */
  reused: boolean;
}

/**
 * 冷打开优先复用刚销毁会话的 manager（文件 mtime/size 必须一致）。
 *
 * 单独立成一个阶段（`session.open` 的第二段）：它内部是**同步整文件解析**，
 * 调用方拿到结果后要能先让出一次事件循环、检查用户是否已经切走，再决定要不要
 * 进入后面的装配。
 *
 * 拿到 manager 后立即把「这次解析」的成果种进摘要缓存：同一份 entries 可以同时
 * 服务列表刷新，否则一次切换会在紧随的 refreshSessions 里再整读一遍。
 */
function acquireSessionManagerForReopen(
  target: string,
  recordRoot: string | undefined,
  recordWorkspace: string,
  agentId = currentAgent?.id ?? "default",
  header?: SessionHeaderLine
): SessionManagerAcquisition {
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(target);
  } catch {
    // 文件不存在/不可读：顺手丢掉陈旧缓存，走原 open 路径让上层给出准确错误。
    recentSessionManagers.forget(target);
    return { manager: SessionManager.open(target, recordRoot, recordWorkspace), reused: false };
  }
  const signature = { mtimeMs: info.mtimeMs, size: info.size };
  const stat = { mtimeMs: info.mtimeMs, size: info.size, mtime: info.mtime };
  const cached = recentSessionManagers.take(target, agentId, recordWorkspace, info);
  if (cached) {
    rememberSessionSummaryFromManager(target, cached, stat, header);
    return { manager: cached, signature, reused: true };
  }
  const manager = SessionManager.open(target, recordRoot, recordWorkspace);
  rememberSessionSummaryFromManager(target, manager, stat, header);
  return { manager, signature, reused: false };
}

/**
 * 打开在阶段边界被取代：还没交给 SDK 的 manager 尽量回到有界缓存。
 *
 * 只有能证明「没人持有 + 文件签名与取用当时一致」才回缓存；否则只是丢引用
 * （下次重解析，绝不复用可能已经过期的历史）。
 */
function releaseUnusedSessionManager(
  acquisition: SessionManagerAcquisition,
  target: string,
  recordWorkspace: string,
  agentId: string
): void {
  const { manager, signature } = acquisition;
  if (!signature) return;
  // 同 id 已有 live 记录：那份 manager 才是权威，别把这份塞回缓存。
  if (liveSessions.has(manager.getSessionId())) return;
  const file = manager.getSessionFile();
  if (file && resolve(file).toLowerCase() !== resolve(target).toLowerCase()) return;
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(target);
  } catch {
    return;
  }
  if (info.mtimeMs !== signature.mtimeMs || info.size !== signature.size) return;
  recentSessionManagers.remember({
    path: target,
    agentId,
    workspace: recordWorkspace,
    mtimeMs: info.mtimeMs,
    size: info.size,
    manager,
    // 这是用户刚刚想打开的会话，按「用户使用」优先级留一格。
    origin: "release",
    usedAt: Date.now()
  });
}

function disposeRecord(record: SessionRuntimeRecord, options: { keepBrowserTab?: boolean; cacheForReopen?: boolean; shuttingDown?: boolean } = {}): void {
  // 趁 manager 还完整时留一份可复用句柄；session.dispose() 不应再被当成可复用来源。
  // 同 id 替换（createSession 内部 dispose existing）不缓存：新会话马上会用新 manager，
  // 缓存旧 manager 只会白占一份大会话内存。
  if (options.cacheForReopen !== false && !options.shuttingDown) rememberSessionManagerForReopen(record);
  computerPreviewCast.closeSession(record.session.sessionId);
  record.computerCodeRunner?.reset();
  // MCP 连接先显式收回：Pi 的 dispose() 不发 session_shutdown，MCP 扩展不会自己
  // 关连接（stdio 子进程会活着占住句柄）——这是迁移后必须自己补的一步。
  try {
    record.mcpBridgeControl?.unregisterAll();
  } catch {
    // 注销失败不阻断销毁（跟随 dispose 的 best-effort 语义）
  }
  // MCP 配置监听：不关会一直持有目录句柄（Windows 下影响删除/重命名）。
  try {
    record.mcpConfigWatcher?.();
  } catch {
    // 同上：best-effort
  }
  if (record.mcpStatusTimers) {
    for (const timer of record.mcpStatusTimers) clearTimeout(timer);
    record.mcpStatusTimers = undefined;
  }
  // session_end 钩子（app 自造事件）：必须在 dispose 之前发——命令是独立进程，
  // 不等它结束（fire-and-forget）；park 与应用退出收尾不走到这里。总闸与信任门由 rulesFor 过滤。
  if (!options.shuttingDown) {
    runtimeHooks.fireSessionEndHooks(hooksDepsFor({
      workspace: () => record.workspace,
      agentName: () => record.agent.name,
      sessionId: () => record.session.sessionId,
      sessionTitle: () => hookSessionTitle(record.session.sessionId, () => record.session.sessionManager.getSessionName())
    }), "dispose");
  }

  // 团队先停：成员子会话不随 Lead 的 dispose 自动结束（Pi 没有父子生命周期绑定），
  // 必须在轮到 Lead 之前 abort + disconnect，否则后台成员会继续跑并继续付费。
  runtimeHooks.disposeHookProcesses(record.session.sessionId);
  record.artifactTracker.stop();
  record.teamRuntime?.dispose();
  record.unsubscribe();
  try {
    record.session.dispose();
  } catch {
    // dispose is best-effort; the record is dropped regardless
  }
  if (webhookTriageSessionId === record.session.sessionId) {
    webhookTriageSessionId = undefined;
    webhookTriageTurnCount = 0;
  }
  permissionBroker.reset(record.session.sessionId);
  questionBroker.reset(record.session.sessionId);
  liveSessions.delete(record.session.sessionId);
  renderedSessions.delete(record.session.sessionId);
  pendingWatchSessions.delete(record.session.sessionId);
  hiddenPaneSessions.delete(record.session.sessionId);
  lastPaneEmit.delete(record.session.sessionId);
  // 丢弃该会话的 active 基线（active 与 parked 一视同仁）：基线会持着整段消息数组
  // （含 base64 图片），被 LRU 驱逐/删除的后台会话也不能被它钉住；而且切回一个已销毁/
  // 重建的会话时绝不能拿旧基线凑合（必须走全量）。
  activeEmit.drop(record.session.sessionId);
  // 会话从运行时消失必须立即反映到面板（否则面板会挂着一条永远「在跑」的幽灵）。
  if (!options.shuttingDown) scheduleLiveEmit(true);
  if (record.paneFlushTimer) {
    clearTimeout(record.paneFlushTimer);
    record.paneFlushTimer = undefined;
  }
  record.extensionApi = undefined;
  if (activeRuntime === record) {
    activeRuntime = undefined;
    // 旧实现的 streaming 合帧定时器可能还挂着：不清掉会在记录销毁后推一帧
    // 空 state，把 renderer 的「正在载入」状态打回空白。
    if (pendingFlushTimer) {
      clearTimeout(pendingFlushTimer);
      pendingFlushTimer = undefined;
      hasPendingFlush = false;
    }
    todoStore = undefined;
    todos = [];
    memoryStore = undefined;
    memoryTopics = [];
    if (!options.shuttingDown) refreshGitBranch();
  }
  // 会话真正消亡时释放其绑定的浏览器自动化标签页（main 侧只关 pi-browser-*
  // 自动化建的标签，用户自有标签不动）；同 id 重建豁免——新记录继承绑定，
  // 关掉会把页面状态丢掉。驻留（parked）会话不经此路径，标签按设计保留。
  if (!options.keepBrowserTab && !options.shuttingDown) {
    post({ type: "browser-automation.session-disposed", sessionKey: record.session.sessionId });
  }
}

/** Keep the parked-session set bounded; running and split-rendered sessions are never evicted. */
function parkedHistoryBytes(record: SessionRuntimeRecord): number {
  try {
    const file = record.session.sessionManager.getSessionFile();
    return file ? statSync(file).size : 0;
  } catch {
    return 0;
  }
}

function evictParkedSessions(): void {
  const parked = [...liveSessions.values()]
    .filter((record) => record !== activeRuntime && !runActive(record) && !renderedSessions.has(record.session.sessionId)
      // 用户停了 Lead 但成员仍在后台跑：这类记录不能被 idle LRU 杀掉（用户决策：
      // 成员留在后台，由成员状态条的「全部停止」收尾）。
      && !record.teamRuntime?.hasRunningMembers())
    .sort((left, right) => right.activatedAt - left.activatedAt);
  let kept = 0;
  let retainedBytes = 0;
  for (const record of parked) {
    const bytes = parkedHistoryBytes(record);
    if (kept >= MAX_PARKED_SESSIONS || retainedBytes + bytes > MAX_PARKED_HISTORY_BYTES) {
      disposeRecord(record);
      continue;
    }
    kept += 1;
    retainedBytes += bytes;
  }
  pruneVanishedSessionRows();
}

/**
 * 清掉侧边栏里已经没有归宿的「合成空话题」行（只改内存列表，不重扫磁盘）。
 *
 * 未落盘的空话题行完全由 live 记录合成，不写任何持久状态；记录被闲置驱逐后它就
 * 成了死行（文件从未存在，点击必然失败），而下一次全量刷新不一定来——刷新由回合
 * 结束防抖、pin/rename/delete 等驱动，连开一串空话题时一次都不会触发，那几条死行
 * 就会一直留在侧栏（2026-09-16 用户报告的「点了报错」）。列表重建本身会自然丢掉
 * 它们（磁盘 listAll 里没有），但驱逐发生的那一刻必须主动清一次。
 */
function pruneVanishedSessionRows(): void {
  currentSessions = pruneVanishedSessions(
    currentSessions,
    [...liveSessions.values()].map((record) => record.session.sessionManager.getSessionFile()),
    (path) => existsSync(path)
  );
}

/**
 * Make an existing live record the one shown in the renderer. Global mirrors
 * (workspace/model/todos) follow the record; parked sessions keep running
 * untouched. Bumping sessionGeneration invalidates any createSession pipeline
 * still in flight so it cannot steal the active slot on completion.
 */
function activate(record: SessionRuntimeRecord): void {
  const previous = activeRuntime;
  sessionGeneration++;
  activeRuntime = record;
  // 激活 record 是“当前助手”的唯一权威：跨助手打开会话后顶栏/面板必须立刻跟随。
  currentAgent = record.agent;
  const personalSessionView = Boolean(record.personalMode || settings?.personal?.enabled);
  // 归档助手、内置 Personal 总控及 Personal 模式下查看后台会话时，不覆盖工作台的默认助手与工作区记忆。
  if (settings && !record.agent.archived && record.agent.id !== PERSONAL_BUILTIN_AGENT_ID && !personalSessionView) {
    settings.currentAgentId = record.agent.id;
  }
  record.activatedAt = Date.now();
  // Entering the session marks its terminal outcome as seen — drop the
  // green/red dot. A running session keeps its yellow dot (live state).
  if (record.runStatus !== undefined && record.runStatus !== "running") {
    record.runStatus = undefined;
    patchSessionRunStatus(record);
  }
  const workspaceChanged = workspace !== record.workspace;
  workspace = record.workspace;
  if (workspaceChanged) {
    if (!personalSessionView) touchRecentWorkspace(record.workspace);
    // 工作区切换：当前 UI 目录/项目资源按新工作区重读（已有会话的系统提示各自冻结）。
    workspaceResources.invalidate(record.workspace);
    refreshHooksConfig();
    refreshSubagents();
  }
  refreshReadOnlyReason(record);
  thinkingLevel = record.session.thinkingLevel;
  selectedModel = record.session.model ? { provider: record.session.model.provider, id: record.session.model.id } : undefined;
  todoStore = record.todoStore;
  todos = record.todoStore.list();
  emitTodos();
  memoryStore = record.memoryStore;
  memoryTopics = recordMemoryEntries(record);
  emitMemory();
  syncSkills();
  syncCommands();
  emitResourceCatalog();
  evictParkedSessions();
  // 切回 parked 会话：它的 MCP 连接自创建时就在后台维持（Pi 扩展按会话持有），
  // 这里只需刷新目录状态板，让面板反映它当下的连接态。
  void refreshMcpCatalog();
  refreshGitBranch();
  // 焦点从格子 A 切到 B：A 变回 parked，此后的更新只走 session.state 通道。
  // 立即推一帧，否则渲染端在 A 的下一个事件到来之前拿不到 paneStates[A]。
  if (previous && previous !== record && renderedSessions.has(previous.session.sessionId)) {
    emitPaneSnapshot(previous, true);
  }
  if (!personalSessionView) postRuntimeContext();
}

function recentWorkspacesPath(): string {
  return join(getAgentDir(), "pidesktop-recent-workspaces.json");
}

// —— 侧栏「已完成」分区：最近回合结束的会话记录（见 recent-completions.ts）——

function recentCompletionsFilePath(): string {
  return recentCompletionsPath(getAgentDir());
}

/**
 * 记一次回合结束并把它贴到侧栏列表上。
 *
 * 终态出口只有一个（setTerminalRunStatus：正常结束/中止/失败、prompt 直接抛、
 * IM / 自动化回合的兜底都汇到那里），记录点就放在那一处；不放在 activate 的
 * 「清圆点」路径上——那会让用户点开就再也找不回来。
 *
 * 会话文件可能还没落盘（首个 assistant 消息前的空会话不会有终态，防御性跳过）。
 */
function rememberSessionCompletion(record: SessionRuntimeRecord, outcome: TerminalRunStatus): void {
  const path = record.session.sessionManager.getSessionFile();
  if (!path) return;
  recentCompletions = recordRecentCompletion(recentCompletions, { path, outcome });
  // 列表里没有这条也无所谓（apply 只贴列表里存在的会话）；下一次 emitState 会带上字段。
  currentSessions = applyRecentCompletions(currentSessions, recentCompletions);
  try {
    saveRecentCompletions(recentCompletionsFilePath(), recentCompletions);
  } catch (error) {
    // 写失败不影响会话本身：丢的只是顶部「已完成」那几条快捷入口。
    void post({ type: "log", level: "warn", message: `「已完成」记录写入失败：${errorText(error)}` });
  }
}

// —— 作品（Gallery）：清单在全局 agentDir，跨工作区共用一份池子 ——

let computerAppGrantStore: ComputerAppGrantStore | undefined;

function ensureComputerAppGrantStore(): ComputerAppGrantStore {
  if (!computerAppGrantStore) {
    computerAppGrantStore = new ComputerAppGrantStore(join(getAgentDir(), "computer-app-grants.json"));
  }
  return computerAppGrantStore;
}

let personalPermissionRulesStore: PersonalPermissionRulesStore | undefined;

function ensurePersonalPermissionRulesStore(): PersonalPermissionRulesStore {
  if (!personalPermissionRulesStore) {
    personalPermissionRulesStore = new PersonalPermissionRulesStore(
      personalPermissionRulesPath(getAgentDir()),
      () => Date.now(),
      (message) => void post({ type: "log", level: "warn", message })
    );
  }
  return personalPermissionRulesStore;
}

function emitPersonalPermissionRules(): void {
  post({ type: "personal.rules", rules: ensurePersonalPermissionRulesStore().list() });
}

let personalProactiveGate: PersonalProactiveGate | undefined;
let personalProactiveTimer: ReturnType<typeof setInterval> | undefined;
let screenLocked = false;
let personalLockQueue: PersonalLockQueueStore | undefined;
const PERSONAL_PROACTIVE_TICK_MS = 60_000;
const PERSONAL_PROACTIVE_DAY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function ensurePersonalLockQueue(): PersonalLockQueueStore {
  if (!personalLockQueue) {
    personalLockQueue = new PersonalLockQueueStore(personalLockQueuePath(getAgentDir()));
  }
  return personalLockQueue;
}

function ensurePersonalProactiveGate(): PersonalProactiveGate {
  if (!personalProactiveGate) {
    personalProactiveGate = new PersonalProactiveGate(personalProactiveStatePath(getAgentDir()));
  }
  return personalProactiveGate;
}

function personalQuickReadAllowedRoots(): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string | undefined): void => {
    const clean = dir?.trim();
    if (!clean) return;
    const key = normalizePersonalWorkspaceKey(clean);
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(clean);
  };
  add(settings?.personal?.homeWorkspace);
  add(personalHomeDir());
  return roots;
}

function emitPersonalAutonomyStatus(lastActionNotice?: { at: number; ok: boolean; text: string }): void {
  const agentDir = getAgentDir();
  const persisted = readPersonalAutonomyState(personalAutonomyStatePath(agentDir));
  const undo = readDreamUndoSummary(personalDreamUndoPath(agentDir));
  post({
    type: "personal.autonomy",
    status: {
      quickReadActive: settings?.personal?.autonomy?.foregroundQuickReadEnabled === true,
      quickReadRoots: personalQuickReadAllowedRoots(),
      ...(persisted.lastFlush ? { lastFlush: persisted.lastFlush } : {}),
      ...(persisted.lastDream ? { lastDream: persisted.lastDream } : {}),
      canUndoDream: undo.canUndo,
      undoableCount: undo.count,
      ...(lastActionNotice ? { lastActionNotice } : {})
    }
  });
}

function stopPersonalProactiveTicker(): void {
  if (personalProactiveTimer) {
    clearInterval(personalProactiveTimer);
    personalProactiveTimer = undefined;
  }
}

/** 纯代码低打扰主动节律扫描（默认全 OFF；零 LLM Token；受 Quiet Hours 与持久化指纹去重门控）。 */
function runPersonalProactiveTick(nowMs = Date.now()): void {
  const personal = settings?.personal;
  if (!personal?.enabled) return;
  const rhythm = personal.proactiveRhythm;
  const dreamEnabled = personal.autonomy?.idleMemoryDreamEnabled === true;
  if (!rhythm?.morningBriefingEnabled && !rhythm?.todoReminderEnabled && !dreamEnabled) return;
  const gate = ensurePersonalProactiveGate();
  const todos = getCalendarTodoStore().list();

  // 1) 个人日历待办到期提前提醒
  if (rhythm?.todoReminderEnabled) {
    const dueSoon = findDueSoonCalendarTodos(todos, nowMs, rhythm.todoReminderLeadMinutes ?? DEFAULT_TODO_REMINDER_LEAD_MINUTES);
    for (const hit of dueSoon) {
      if (!gate.shouldEmit({ fingerprint: hit.fingerprint, cooldownMs: PERSONAL_PROACTIVE_DAY_COOLDOWN_MS, rhythm, nowMs })) {
        continue;
      }
      gate.markEmitted(hit.fingerprint, nowMs);
      const when = hit.minutesLeft <= 1 ? "即将到期" : `还有约 ${hit.minutesLeft} 分钟到期`;
      const body = [
        `⏰ **${hit.todo.title}**（${hit.todo.dueDate} ${hit.todo.dueTime} · ${when}）`,
        ...(hit.todo.note?.trim() ? [hit.todo.note.trim().slice(0, 140)] : [])
      ].join("\n");
      post({ type: "log", level: "info", message: `待办提醒：${hit.todo.title}（${when}）` });
      post({
        type: "im.proactive",
        title: `待办提醒 · ${hit.todo.title}`,
        text: body,
        tone: "neutral"
      });
    }
  }

  // 2) 每日早间 1 条纯代码简报（无变化彻底静默）
  if (rhythm?.morningBriefingEnabled && isMorningBriefingWindowOpen(nowMs, rhythm)) {
    const digest = buildMorningBriefingDigest({
      nowMs,
      todos,
      runs: automationRuns,
      pendingProposalCount: personalReliability?.getState().observeProposals.length ?? 0
    });
    if (digest && gate.shouldEmit({ fingerprint: digest.fingerprint, cooldownMs: PERSONAL_PROACTIVE_DAY_COOLDOWN_MS, rhythm, nowMs })) {
      gate.markEmitted(digest.fingerprint, nowMs);
      post({
        type: "im.proactive",
        title: digest.title,
        text: digest.text,
        tone: "answer"
      });
    }
  }

  // 3) P3.4 空闲期记忆去重整理（默认 OFF；每日最多 1 次，且仅在所有会话空闲时运行）
  if (dreamEnabled) {
    const anyBusy = [...liveSessions.values()].some((rec) => runActive(rec));
    if (!anyBusy) {
      const todayKey = new Date(nowMs).toISOString().slice(0, 10);
      const dreamFp = `idle-dream:${todayKey}`;
      if (gate.shouldEmit({ fingerprint: dreamFp, cooldownMs: PERSONAL_PROACTIVE_DAY_COOLDOWN_MS, rhythm, nowMs })) {
        const personalAgent = runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], personal);
        const store = agentMemoryStoreFor(personalAgent.id);
        const res = runIdleMemoryDream(store, personalDreamUndoPath(getAgentDir()), () => nowMs);
        gate.markEmitted(dreamFp, nowMs);
        writePersonalAutonomyState(personalAutonomyStatePath(getAgentDir()), {
          lastDream: { at: nowMs, scanned: res.scanned, archivedCount: res.archivedCount, source: "idle" }
        });
        emitPersonalAutonomyStatus();
        if (res.archivedCount > 0) {
          post({ type: "log", level: "info", message: `空闲记忆整理：共扫描 ${res.scanned} 条，可逆软归档 ${res.archivedCount} 条重复记忆` });
        }
      }
    }
  }
}

/** 仅当 Personal 已开启且至少启用一项主动节律或空闲整理时启动 60s 轻量轮询（默认 OFF = 零定时器）。 */
function reconcilePersonalProactiveTicker(): void {
  const personal = settings?.personal;
  const rhythm = personal?.proactiveRhythm;
  const dreamEnabled = personal?.autonomy?.idleMemoryDreamEnabled === true;
  const active = Boolean(personal?.enabled && (rhythm?.morningBriefingEnabled || rhythm?.todoReminderEnabled || dreamEnabled));
  if (!active) {
    stopPersonalProactiveTicker();
    return;
  }
  if (!personalProactiveTimer) {
    personalProactiveTimer = setInterval(() => runPersonalProactiveTick(), PERSONAL_PROACTIVE_TICK_MS);
    (personalProactiveTimer as unknown as { unref?: () => void }).unref?.();
    runPersonalProactiveTick();
  }
}

// ── 内置无感自动记忆整理（L1 零 Token 确定性维护 + L2 按需 AI 语义精整，全库覆盖）──
const MEMORY_ORGANIZE_INITIAL_DELAY_MS = 2 * 60_000;
const MEMORY_ORGANIZE_TICK_MS = 30 * 60_000;
const MEMORY_ORGANIZE_IDLE_MAX_L2_LIBS = 2;
let memoryOrganizeStartupTimer: ReturnType<typeof setTimeout> | undefined;
let memoryOrganizeIntervalTimer: ReturnType<typeof setInterval> | undefined;
let memoryOrganizeRunning = false;
let memoryOrganizeRunningLibraryName: string | undefined;
let memoryOrganizeLastNotice: { at: number; ok: boolean; text: string } | undefined;

function stopMemoryAutoOrganizeTicker(): void {
  if (memoryOrganizeStartupTimer) {
    clearTimeout(memoryOrganizeStartupTimer);
    memoryOrganizeStartupTimer = undefined;
  }
  if (memoryOrganizeIntervalTimer) {
    clearInterval(memoryOrganizeIntervalTimer);
    memoryOrganizeIntervalTimer = undefined;
  }
}

function isMemoryAutoOrganizeEnabled(): boolean {
  return settings?.memory?.enabled !== false && settings?.memory?.autoOrganize?.enabled !== false;
}

function emitMemoryOrganizeStatus(lastNotice?: { at: number; ok: boolean; text: string }): void {
  if (lastNotice) memoryOrganizeLastNotice = lastNotice;
  const state = readMemoryOrganizeState(memoryOrganizeHistoryPath(getAgentDir()));
  post({
    type: "memory.organize-status",
    status: toMemoryOrganizeStatus(state, {
      running: memoryOrganizeRunning,
      runningLibraryName: memoryOrganizeRunningLibraryName,
      lastNotice: memoryOrganizeLastNotice
    })
  });
}

function resolveMemoryOrganizeModel(): Model<Api> | undefined {
  if (!modelRuntime) return undefined;
  const configured = settings?.memory?.autoOrganize?.model;
  const candidates = [configured, selectedModel, settings?.model];
  for (const ref of candidates) {
    if (!ref?.provider || !ref?.id) continue;
    if (!isModelEnabled(ref.provider, ref.id, settings?.providers)) continue;
    const resolved = modelRuntime.getModel(ref.provider, ref.id);
    if (resolved) return applyModelOverrides(resolved);
  }
  const fallback = pickFallbackModel(modelRuntime.getModels(), settings?.providers, providerConfigured);
  return fallback ? applyModelOverrides(fallback) : undefined;
}

function createMemoryOrganizeLlmCaller(): MemoryOrganizeLlmCaller | undefined {
  const targetModel = resolveMemoryOrganizeModel();
  if (!targetModel || !modelRuntime) return undefined;
  const runtime = modelRuntime;
  const modelLabel = `${targetModel.provider}/${targetModel.id}`;
  return async ({ systemPrompt, userPayload, timeoutMs }) => {
    const controller = new AbortController();
    let rejectTimeout: ((error: Error) => void) | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => { rejectTimeout = reject; });
    const timer = setTimeout(() => {
      controller.abort();
      rejectTimeout?.(new Error("内置记忆整理模型请求超时"));
    }, timeoutMs);
    timer.unref?.();
    try {
      const response = await Promise.race([
        runtime.completeSimple(targetModel, {
          systemPrompt,
          messages: [{ role: "user", content: userPayload, timestamp: Date.now() }]
        }, { signal: controller.signal }),
        timeoutPromise
      ]);
      return { rawText: assistantText(response), modelLabel };
    } finally {
      clearTimeout(timer);
    }
  };
}

interface ManagedOrganizeTarget extends MemoryOrganizeLibraryTarget {
  close?: () => void;
}

function collectMemoryOrganizeTargets(filter?: {
  library?: MemoryLibrary;
  agentId?: string;
  workspace?: string;
  groupId?: string;
}): ManagedOrganizeTarget[] {
  const targets: ManagedOrganizeTarget[] = [];
  const nameOf = new Map((settings?.agents ?? []).map((agent) => [agent.id, agent.name]));

  // 1) 助手库
  if (!filter?.library || filter.library === "agent") {
    const dbPath = agentMemoryDbPathFor(getAgentDir());
    const agentIds = new Set<string>(listStoredMemoryAgentIds(dbPath));
    const current = currentAgentId();
    if (current) agentIds.add(current);
    if (filter?.agentId) {
      agentIds.clear();
      agentIds.add(filter.agentId);
    }
    for (const agentId of agentIds) {
      if (!agentId) continue;
      const store = agentMemoryStoreFor(agentId);
      if (store.countActive() === 0 && !filter?.library) continue;
      targets.push({
        id: agentId,
        name: nameOf.get(agentId) ?? agentId,
        library: "agent",
        agentId,
        store,
        indexBudget: MEMORY_SNAPSHOT_AGENT_CHARS
      });
    }
  }

  // 2) 分组库
  if (!filter?.library || filter.library === "group") {
    for (const group of workspaceGroups) {
      if (filter?.groupId && group.id !== filter.groupId) continue;
      const dbFile = workspaceGroupMemoryDbPath(getAgentDir(), group.id);
      if (!existsSync(dbFile) && !groupMemoryStores.has(group.id) && !filter?.groupId) continue;
      const store = groupMemoryStoreFor(group.id, group.name);
      if (!store) continue;
      if (store.countActive() === 0 && !filter?.library) continue;
      targets.push({
        id: `${GROUP_ROW_PREFIX}${group.id}`,
        name: `分组库 · ${group.name}`,
        library: "group",
        groupId: group.id,
        store,
        indexBudget: MEMORY_SNAPSHOT_GROUP_HOME_CHARS
      });
    }
  }

  // 3) 项目库
  if (!filter?.library || filter.library === "project") {
    const groupHomeKeys = new Set<string>();
    for (const group of workspaceGroups) {
      if (group.homeWorkspace) groupHomeKeys.add(normalizeWorkspaceGroupPathKey(group.homeWorkspace));
    }
    const seenWorkspaces = new Map<string, string>();
    const addWs = (raw: string | undefined): void => {
      const trimmed = raw?.trim();
      if (!trimmed) return;
      const resolved = resolve(trimmed);
      if (groupHomeKeys.has(normalizeWorkspaceGroupPathKey(resolved))) return;
      const key = resolved.toLowerCase();
      if (!seenWorkspaces.has(key)) seenWorkspaces.set(key, resolved);
    };
    if (filter?.workspace?.trim()) {
      addWs(filter.workspace);
    } else {
      addWs(activeRuntime?.workspace ?? workspace);
      for (const group of workspaceGroups) {
        for (const member of group.workspaces) addWs(member);
      }
      for (const item of recentWorkspaces) addWs(item.path);
      for (const session of currentSessions) addWs(session.workspace);
    }

    const activeWsRaw = activeRuntime?.workspace ?? workspace;
    const activeWsKey = activeWsRaw ? resolve(activeWsRaw).toLowerCase() : "";
    for (const [key, workspacePath] of seenWorkspaces) {
      const isActiveWs = key === activeWsKey;
      const dbPath = workspaceMemoryDbPathFor(workspacePath);
      if (!existsSync(dbPath) && !workspaceMemoryStores.has(key)) continue;
      const cached = isActiveWs ? workspaceMemoryStoreFor(workspacePath) : workspaceMemoryStores.get(key);
      const tempStore = cached
        ? undefined
        : createMemoryStore({ dbPath, library: "project", workspace: workspacePath });
      const store = cached ?? tempStore;
      if (!store) continue;
      if (store.countActive() === 0 && !filter?.library) {
        tempStore?.close();
        continue;
      }
      const label = basename(workspacePath) || workspacePath;
      targets.push({
        id: `${PROJECT_ROW_PREFIX}${workspacePath}`,
        name: `项目库 · ${label}`,
        library: "project",
        workspace: workspacePath,
        store,
        indexBudget: MEMORY_SNAPSHOT_PROJECT_CHARS,
        anchorExists: anchorCheckerFor(workspacePath),
        ...(tempStore ? { close: () => tempStore.close() } : {})
      });
    }
  }

  return targets;
}

function resolveBatchStoreHandle(batch: PersistedMemoryOrganizeBatch): { store?: MemoryStore; close?: () => void } {
  if (batch.library === "agent" && batch.agentId) {
    return { store: agentMemoryStoreFor(batch.agentId) };
  }
  if (batch.library === "group" && batch.groupId) {
    return { store: groupMemoryStoreFor(batch.groupId) };
  }
  if (batch.library === "project" && batch.workspace) {
    const key = resolve(batch.workspace).toLowerCase();
    const cached = workspaceMemoryStores.get(key);
    if (cached) return { store: cached };
    const dbPath = workspaceMemoryDbPathFor(batch.workspace);
    if (!existsSync(dbPath)) return {};
    const temp = createMemoryStore({ dbPath, library: "project", workspace: batch.workspace });
    return { store: temp, close: () => temp.close() };
  }
  return {};
}

async function runMemoryAutoOrganizePass(options: {
  source: "idle" | "manual";
  filter?: { library?: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string };
  forceLlm?: boolean;
}): Promise<void> {
  if (memoryOrganizeRunning) {
    if (options.source === "manual") {
      emitMemoryOrganizeStatus({ at: Date.now(), ok: false, text: "记忆整理正在后台运行中，请稍候" });
    }
    return;
  }
  if (options.source === "idle") {
    if (!isMemoryAutoOrganizeEnabled()) return;
    const anyBusy = [...liveSessions.values()].some((rec) => runActive(rec));
    if (anyBusy) return;
  }
  if (settings?.memory?.enabled === false) {
    if (options.source === "manual") {
      emitMemoryOrganizeStatus({ at: Date.now(), ok: false, text: "长期记忆功能已停用，无法执行整理" });
    }
    return;
  }

  memoryOrganizeRunning = true;
  memoryOrganizeRunningLibraryName = undefined;
  if (options.source === "manual") emitMemoryOrganizeStatus();

  const targets = collectMemoryOrganizeTargets(options.filter);
  const nowMs = Date.now();
  const historyFile = memoryOrganizeHistoryPath(getAgentDir());
  const backupRoot = memoryBackupRootDir(getAgentDir());
  const state = readMemoryOrganizeState(historyFile);
  const llmEnabled = settings?.memory?.autoOrganize?.llmEnabled !== false;
  const cooldownHours = settings?.memory?.autoOrganize?.cooldownHours;
  const llmCaller = llmEnabled ? createMemoryOrganizeLlmCaller() : undefined;

  let totalScanned = 0;
  let totalArchived = 0;
  let totalSuperseded = 0;
  let totalUpdated = 0;
  let totalUnpinned = 0;
  let touchedLibs = 0;
  let lastL2Error: string | undefined;

  try {
    // 空闲模式按脏紧迫度排序，单轮最多对最脏的 2 个库运行 L2（其余库仍执行 0 Token 的 L1 去重）。
    const ranked = targets.map((target) => ({
      target,
      assessment: assessLibraryForL2(target, state.cursors[target.id], {
        nowMs,
        cooldownHours,
        forceLlm: options.forceLlm
      })
    }));
    ranked.sort((a, b) => b.assessment.urgency - a.assessment.urgency);
    let l2Budget = options.source === "manual" ? Number.POSITIVE_INFINITY : MEMORY_ORGANIZE_IDLE_MAX_L2_LIBS;

    for (const item of ranked) {
      if (options.source === "idle" && [...liveSessions.values()].some((rec) => runActive(rec))) {
        break;
      }
      const allowL2 = Boolean(llmEnabled && llmCaller && item.assessment.shouldRunL2 && l2Budget > 0);
      memoryOrganizeRunningLibraryName = item.target.name;
      if (options.source === "manual") emitMemoryOrganizeStatus();
      const { result, nextCursor } = await organizeMemoryLibrary({
        target: item.target,
        source: options.source,
        llmEnabled: allowL2,
        llmCaller: allowL2 ? llmCaller : undefined,
        forceLlm: options.forceLlm,
        cooldownHours,
        backupRootDir: backupRoot,
        cursor: state.cursors[item.target.id],
        now: () => Date.now()
      });
      state.cursors[item.target.id] = nextCursor;
      totalScanned += result.scanned;
      if (result.l2Attempted) l2Budget -= 1;
      if (result.l2Error) lastL2Error = result.l2Error;
      if (result.batch) {
        state.batches.unshift(result.batch);
        touchedLibs += 1;
        totalArchived += result.batch.archivedCount;
        totalSuperseded += result.batch.supersededCount;
        totalUpdated += result.batch.updatedCount;
        totalUnpinned += result.batch.unpinnedCount;
      }
    }

    state.lastRunAt = Date.now();
    writeMemoryOrganizeState(historyFile, state);

    const totalChanges = totalArchived + totalSuperseded + totalUpdated + totalUnpinned;
    if (totalChanges > 0) {
      const parts: string[] = [];
      if (totalArchived > 0) parts.push(`归档 ${totalArchived} 条`);
      if (totalSuperseded > 0) parts.push(`合并取代 ${totalSuperseded} 组`);
      if (totalUpdated > 0) parts.push(`精炼 ${totalUpdated} 条`);
      if (totalUnpinned > 0) parts.push(`取消低频置顶 ${totalUnpinned} 条`);
      const text = `${options.source === "idle" ? "空闲自动整理" : "记忆整理"}完成（${touchedLibs} 个库）：${parts.join("、")}（已自动备份，可随时撤销）`;
      memoryOrganizeLastNotice = { at: Date.now(), ok: true, text };
      post({ type: "log", level: "info", message: text });
      refreshMemory();
      post({ type: "memory.overview", overview: buildMemoryOverview() });
    } else if (options.source === "manual") {
      const text = lastL2Error
        ? `已扫描 ${totalScanned} 条活跃记忆（L2 语义整理暂未完成：${lastL2Error}）`
        : targets.length === 0
          ? "暂无可整理的活跃记忆条目"
          : `已扫描 ${totalScanned} 条活跃记忆，库内均是高价值原子事实，无需清理`;
      memoryOrganizeLastNotice = { at: Date.now(), ok: !lastL2Error, text };
    }
  } catch (error) {
    const message = errorText(error);
    if (options.source === "manual") {
      memoryOrganizeLastNotice = { at: Date.now(), ok: false, text: `记忆整理失败：${message}` };
    }
    post({ type: "log", level: "warn", message: `内置记忆整理异常：${message}` });
  } finally {
    for (const target of targets) {
      try { target.close?.(); } catch { /* ignore */ }
    }
    memoryOrganizeRunning = false;
    memoryOrganizeRunningLibraryName = undefined;
    emitMemoryOrganizeStatus();
  }
}

function reconcileMemoryAutoOrganizeTicker(): void {
  if (!isMemoryAutoOrganizeEnabled()) {
    stopMemoryAutoOrganizeTicker();
    return;
  }
  if (!memoryOrganizeStartupTimer && !memoryOrganizeIntervalTimer) {
    memoryOrganizeStartupTimer = setTimeout(() => {
      memoryOrganizeStartupTimer = undefined;
      void runMemoryAutoOrganizePass({ source: "idle" });
    }, MEMORY_ORGANIZE_INITIAL_DELAY_MS);
    memoryOrganizeStartupTimer.unref?.();
    memoryOrganizeIntervalTimer = setInterval(() => {
      void runMemoryAutoOrganizePass({ source: "idle" });
    }, MEMORY_ORGANIZE_TICK_MS);
    memoryOrganizeIntervalTimer.unref?.();
  }
}

function emitComputerAppGrants(): void {
  post({ type: "computer.appGrants", grants: ensureComputerAppGrantStore().list() });
}

const computerPreviewCast = new ComputerPreviewCastManager({
  enabled: () => settings?.computer?.enabled !== false && settings?.computer?.livePreview !== false,
  emit: (message) => post(message),
  captureFrame: async (hwnd) => {
    if (process.platform !== "win32") return undefined;
    const exe = runtimeComputer.locateDesktopHelperExe();
    if (!exe) return undefined;
    const outcome = await callDesktopHelper(exe, "capture_preview", { window: hwnd, maxWidth: 540, quality: 68 }, { timeoutMs: 3_000 });
    return outcome.ok ? (outcome.data as PreviewCaptureResult | undefined) : undefined;
  },
  focusWindow: async (hwnd) => {
    if (process.platform !== "win32") return;
    const exe = runtimeComputer.locateDesktopHelperExe();
    if (!exe) return;
    await callDesktopHelper(exe, "window", { action: "activate", window: hwnd }, { timeoutMs: 4_000 });
  }
});

function galleryFilePath(): string {
  return galleryPathFor(getAgentDir());
}

function galleryThumbsPath(): string {
  return galleryThumbsDirFor(getAgentDir());
}

function galleryAppsPath(): string {
  return galleryAppsDirFor(getAgentDir());
}

function galleryMarketCachePath(): string {
  return galleryMarketCacheDirFor(getAgentDir());
}

function pruneStaleMarketCache(maxAgeMs = 2 * 60 * 60 * 1000): void {
  const dir = galleryMarketCachePath();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const cutoff = Date.now() - maxAgeMs;
  for (const name of names) {
    const target = join(dir, name);
    try {
      const info = statSync(target);
      if (info.mtimeMs < cutoff) rmSync(target, { force: true });
    } catch {
      // ignore
    }
  }
}

/** 渲染端与 AI 看到的合并作品列表（用户作品在前，内置随包作品在后）。 */
function visibleGalleryApps(): GalleryApp[] {
  return mergeBundledGalleryApps(galleryApps, bundledGalleryApps);
}

/** 全量推送作品清单（发布/删除/更新/记录运行/启动时）。 */
function emitGallery(): void {
  post({ type: "gallery.apps", apps: visibleGalleryApps() });
}

/** 封面图片体积上限（显式 cover / 入口图片）：超过就不读，避免把巨大图片丢给离屏缩放。 */
const GALLERY_COVER_MAX_BYTES = 8 * 1024 * 1024;

function coverExtensionAllowed(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return GALLERY_COVER_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** 封面文件存在、非空、不超限（不抛错：封面缺失不该阻断发布）。 */
async function coverFileAllowed(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0 && info.size <= GALLERY_COVER_MAX_BYTES;
  } catch {
    return false;
  }
}

interface GalleryCoverResult {
  /** 写进清单的缩略图文件名（thumbs 目录内）；undefined = 没生成。 */
  thumb?: string;
  source?: GalleryCoverSource;
  /** 没生成时的原因（回执用）。 */
  failure?: string;
}

/** 作品封面统一的离屏请求字段：16:10、直写全局 thumbs。 */
function gallerySnapshotRequest(workspace: string): Omit<DesignSnapshotRequest, "htmlPath" | "url" | "imagePath"> {
  return {
    contentWidth: GALLERY_COVER_WIDTH,
    contentHeight: GALLERY_COVER_HEIGHT,
    workspace,
    thumbDir: galleryThumbsPath(),
    thumbPrefix: "gallery",
    // 作品页/服务页可能有外链资源与慢接口：比 design 导出更宽的预算。
    loadTimeoutMs: 20_000
  };
}

async function snapshotCover(request: DesignSnapshotRequest, source: GalleryCoverSource): Promise<GalleryCoverResult | undefined> {
  try {
    const shot = await requestDesignSnapshot(request);
    if (!shot.ok) return undefined;
    // design-snapshot 已经写盘：文件名直接取回执里的路径，**不要再自己写一份**
    // （旧实现用另一个 galleryThumbName() 重写字节，thumbs 里会多一个孤儿文件）。
    return { thumb: basename(shot.savedPath), source };
  } catch {
    return undefined;
  }
}

/**
 * 生成作品封面（唯一实现，发布与启动补齐共用）。
 *
 * 优先级（2026-10-28 与用户对齐）：
 * 1. 发布时显式指定的 cover（工作区内图片）；
 * 2. 入口本身就是图片 → 直接缩放；
 * 3. 入口页（file / panel）离屏截图；server 在服务**此刻可达**时截服务页；
 * 4. 程序化占位封面（保证每个作品都有图）。
 *
 * 不自动起服务：发布不应被 dev server 的启动时间/端口占用拖住；服务没跑起来时
 * 用占位封面，回执提示「服务跑起来后重新发布可更新」。
 */
async function generateGalleryCover(app: GalleryApp, cover: string | undefined, root: string): Promise<GalleryCoverResult> {
  const explicit = cover?.trim();
  if (explicit) {
    const absolute = isAbsolute(explicit) ? resolve(explicit) : resolve(root, explicit);
    if (!pathIsWithin(root, absolute)) return { failure: "封面图片必须位于作品工作区内" };
    // 软链接 / 目录联接能把封面指向工作区外：真实路径再复核一次（同一口径）。
    if ((await realPathInsideWorkspace(root, absolute)) === false) return { failure: "封面图片通过链接指向工作区外" };
    if (!coverExtensionAllowed(absolute)) return { failure: "封面图片格式不支持（png / jpg / webp / gif / svg）" };
    if (!(await coverFileAllowed(absolute))) return { failure: "封面图片不存在、为空或超过 8MB" };
    const shot = await snapshotCover({ ...gallerySnapshotRequest(app.workspace), imagePath: absolute }, "custom");
    return shot ?? { failure: "封面图片读取失败" };
  }

  const target = gallerySnapshotTarget(app);
  if (target) {
    const request = gallerySnapshotRequest(app.workspace);
    if (target.kind === "image") {
      const shot = await snapshotCover({ ...request, imagePath: target.path }, "entry");
      if (shot) return shot;
    } else if (target.kind === "file") {
      const shot = await snapshotCover({ ...request, htmlPath: target.path }, "entry");
      if (shot) return shot;
    } else {
      const address = parseServiceAddress(target.url);
      if (address && (await probeService(address))) {
        const shot = await snapshotCover({ ...request, url: target.url }, "service");
        if (shot) return shot;
      }
    }
  }

  // 兜底：程序化占位封面（data: URL，不落临时文件）。
  const placeholder = await snapshotCover(
    { ...gallerySnapshotRequest(app.workspace), url: `data:text/html;charset=utf-8,${encodeURIComponent(galleryPlaceholderCoverHtml(app))}` },
    "generated"
  );
  return placeholder ?? { failure: "离屏截图不可用" };
}

/**
 * 启动补齐：给清单里没有封面的旧作品生成封面（后台串行，不阻塞启动）。
 *
 * 为什么需要：封面上线前登记的作品卡片只有一个类型图标。串行是刻意的：离屏窗口
 * 是真实的渲染器进程，并发会同时拉起多个；单条失败跳过，不阻断其它作品。
 */
async function backfillGalleryCovers(): Promise<void> {
  const missing = galleryApps.filter((app) => !app.thumb);
  if (missing.length === 0) return;
  let changed = false;
  for (const app of missing) {
    const cover = await generateGalleryCover(app, undefined, app.workspace);
    if (!cover.thumb) continue;
    // 就地补字段，不走 upsertGalleryApp（它会把 updatedAt 推到 now，旧作品会
    // 因为补一张封面就跳到作品墙最前面）。
    galleryApps = galleryApps.map((item) => item.id === app.id ? { ...item, thumb: cover.thumb!, coverSource: cover.source } : item);
    changed = true;
  }
  if (!changed) return;
  galleryApps = persistGallery(galleryFilePath(), galleryApps, galleryThumbsPath(), galleryAppsPath());
  emitGallery();
}

/**
 * 发布/更新一个作品（唯一实现，工具与实体对话框共用）。
 *
 * 2026-11-16 契约：入口解析（path + entry）、appId 更新、面板本地服务成对规则、
 * 工作区归属全部收在 shared 的 `resolveGalleryPublish`（纯函数、可单测）；这里只
 * 补三件 IO 事实：最终入口真的存在且类型正确、封面截图、落盘与推送。
 *
 * 缩略图是增益不是必要条件：失败只回一句降级说明，发布本身照常成功
 * （同 design_export 的“截图失败不得让导出失败”）。
 */
async function publishGalleryApp(draft: GalleryDraft, workspaceRoot: string | undefined): Promise<runtimeGallery.GalleryPublishOutcome> {
  // 权威工作区 = 调用会话的工作区（命令带 sessionId，工具拿 recordWorkspace）。
  // draft.workspace 只是回显：它**不能**改变校验根，否则填一个别的目录就能绕开越界检查
  //（resolveGalleryPublish 会把它与权威工作区比对，不一致就拒）。
  const root = (workspaceRoot ?? "").trim() || workspace;
  if (!root) throw new Error("请先打开一个工作区，再发布作品");
  const resolution = resolveGalleryPublish({ apps: galleryApps, draft, workspace: root });
  const entryPath = resolution.entry.absolutePath;

  // ——— 发布前校验（全部在 upsert / 写盘之前）：任何一条不过都不产生条目变化 ———
  // 1) 词法 + 真实路径越界（软链接 / 目录联接；`link/../x` 这种也要能拦下来）。
  //    路径校验拿**用户原样写的 path**（已折叠的最终入口会丢掉 `..` 的信息）。
  await assertGalleryPathInside(root, draft.path, "作品路径");
  if (draft.entry) await assertGalleryPathInside(root, `${draft.path}/${draft.entry}`, "最终入口");
  await assertGalleryPathInside(root, entryPath, "最终入口");
  // 2) 显式封面：越界直接拒发布（封面缺不漏不该阻断发布，但**越界**是另一回事）。
  if (draft.cover?.trim()) await assertGalleryPathInside(root, draft.cover, "封面图片");
  // 3) 最终入口必须真的存在且类型正确：面板指向目录、服务指向文件都是配置错误，
  //    发布时就报错（否则用户点「运行」才看到一个打不开的窗口/404）。
  const entryStat = await stat(entryPath).catch(() => undefined);
  if (!entryStat) throw new Error(`入口不存在：${resolution.entry.entry}（工作区 ${root}）：先确认文件真的写出来了再发布`);
  if (draft.kind === "server") {
    if (!entryStat.isDirectory()) throw new Error(`kind=server 的 path 必须是项目目录：${resolution.entry.entry} 是个文件`);
  } else if (!entryStat.isFile()) {
    throw new Error(`kind=${draft.kind} 的最终入口必须是文件（${resolution.entry.entry} 是个目录）：要发布目录里的页面就再传 entry`);
  }
  // 4) 面板只能是网页（.html/.htm/.svg，口径与 panel-window 一致）：入口不是网页时
  //    发布就拒，而不是等用户点「运行」才看到开窗失败。file 保持既有宽容度（图片等）。
  if (draft.kind === "panel" && !isPanelEntryFile(resolution.entry.entry)) {
    throw new Error(`面板作品的入口必须是网页文件（.html / .htm / .svg）：${resolution.entry.entry} 不是`);
  }

  // 本地服务：回执只陈述**配置**（平台托管 / 未配 / 不成对），不断言已启动。
  const serviceNote = draft.kind === "panel"
    ? galleryServiceNote({ kind: "panel", command: resolution.app.command, url: resolution.app.url })
    : "";

  const upserted = upsertGalleryApp(galleryApps, resolution.app);
  galleryApps = upserted.list;

  // 封面：显式 cover → 入口图/截图 → 占位（失败不阻断发布，沿用旧封面）。
  const previousThumb = resolution.target?.thumb;
  const cover = await generateGalleryCover(upserted.app, draft.cover, root);
  if (cover.thumb) {
    galleryApps = upsertGalleryApp(galleryApps, { ...upserted.app, thumb: cover.thumb, coverSource: cover.source }).list;
  }

  galleryApps = persistGallery(galleryFilePath(), galleryApps, galleryThumbsPath(), galleryAppsPath());
  if (cover.thumb && previousThumb && previousThumb !== cover.thumb) {
    removeGalleryThumb(galleryThumbsPath(), previousThumb);
  }
  emitGallery();
  const published = galleryApps.find((candidate) => candidate.id === upserted.app.id) ?? upserted.app;
  // 回执说清封面结果：占位/失败要告诉用户「怎样更新成真实画面」。
  const coverNote = cover.thumb
    ? galleryCoverNote(cover.source)
    : published.thumb
      ? `封面未更新（沿用上一张）：${cover.failure ?? "未知原因"}`
      : galleryCoverNote(undefined, cover.failure);
  return { app: published, coverNote, coverSource: cover.source ?? published.coverSource, created: resolution.created, serviceNote };
}

/**
 * 默认工作区路径解析 + 目录确保（内置目录首次落位 mkdir 幂等，不覆盖已有内容）；
 * 失败返回 undefined，调用方据此走 landing 极端兜底（保留现有 landing 代码路径）。
 */
function agentDefaultWorkspace(): string | undefined {
  if (!settings) return undefined;
  try {
    return ensureDefaultWorkspaceDir(getAgentDir(), settings.defaultWorkspace);
  } catch {
    return undefined;
  }
}

/** 给最近工作区补目录存在性（渲染端不做 fs 探测；空组靠这个字段显示「目录不存在」）。 */
function annotateRecentWorkspaces(): void {
  recentWorkspaces = recentWorkspaces.map((item) => {
    try {
      return statSync(item.path).isDirectory() ? { path: item.path, openedAt: item.openedAt } : { ...item, missing: true };
    } catch {
      return { ...item, missing: true };
    }
  });
}

/** Record a workspace as recently opened and persist the list. */
function touchRecentWorkspace(path: string): void {
  // 个人总控中性主目录与分组级会话专用主目录均不写入最近工作区（不伪装成普通业务仓库）。
  if (isPersonalHomeWorkspace(path)) return;
  if (findGroupByHomeWorkspace(workspaceGroups, path)) return;
  recentWorkspaces = recordRecentWorkspace(recentWorkspaces, path);
  writeRecentWorkspaces(recentWorkspacesPath(), recentWorkspaces);
  annotateRecentWorkspaces();
}

/** utility → main 的唯一持久化入口：激活成功后上报当前工作区/助手，main 只落盘不转发。 */
function postRuntimeContext(): void {
  const persistWorkspace = workspace && !isPersonalHomeWorkspace(workspace) ? workspace : undefined;
  const persistAgent = currentAgent && currentAgent.id !== PERSONAL_BUILTIN_AGENT_ID ? currentAgent : undefined;
  if (!persistWorkspace && !persistAgent) return;
  post({
    type: "runtime-context",
    ...(persistWorkspace ? { workspace: persistWorkspace } : {}),
    ...(persistAgent ? { agentId: persistAgent.id, agentName: persistAgent.name } : {}),
    ...(activeRuntime ? { sessionId: activeRuntime.session.sessionId } : {})
  });
}

interface ReadOnlyCheckEntry { reason?: string; checkedAt: number; }
const readOnlyChecks = new Map<string, ReadOnlyCheckEntry>();
const READ_ONLY_CHECK_TTL_MS = 10_000;

/**
 * 工作区目录可用性判定（10s 缓存）：目录不存在/不是目录 → 只读原因。
 * 每次 activate 与写入入口都重查，目录被删/移动后最长 10s 转只读，恢复后同样自动解除。
 */
function readOnlyReasonFor(targetWorkspace: string, options?: { force?: boolean }): string | undefined {
  const key = resolve(targetWorkspace).toLowerCase();
  const now = Date.now();
  const cached = readOnlyChecks.get(key);
  if (!options?.force && cached && now - cached.checkedAt < READ_ONLY_CHECK_TTL_MS) return cached.reason;
  let reason: string | undefined;
  try {
    const info = statSync(targetWorkspace);
    if (!info.isDirectory()) reason = "工作区路径不是目录，只能查看历史";
  } catch {
    reason = "工作区目录不存在，只能查看历史；请重新打开或新建工作区";
  }
  readOnlyChecks.set(key, { ...(reason ? { reason } : {}), checkedAt: now });
  return reason;
}

function refreshReadOnlyReason(record: SessionRuntimeRecord): void {
  record.readOnlyReason = readOnlyReasonFor(record.workspace);
}

/** 写入入口的统一守卫：发送/重生成/压缩/斜杠调用/队列都先过这里。 */
function assertSessionWritable(record: SessionRuntimeRecord): void {
  refreshReadOnlyReason(record);
  if (record.readOnlyReason) throw new Error(record.readOnlyReason);
}

function agentSessionRoot(): string | undefined {
  if (!currentAgent) return undefined;
  return join(getAgentDir(), "chatanytime-sessions", currentAgent.id);
}

function pathIsWithin(root: string, target: string): boolean {
  const relation = relativePath(resolve(root), resolve(target));
  return Boolean(relation) && relation !== ".." && !relation.startsWith(`..${sep}`) && !isAbsolute(relation);
}

/** 存在性判据（fs.stat，出错一律当不存在）：识别未落盘的会话文件。 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 列出全量会话作用域（含内置虚拟 Personal 总控角色，避免未落盘的 Personal 会话
 * 在 rename/pin/archive/delete/open 时因尚未创建目录而找不到归属）。
 */
async function allSessionScopes(): Promise<SessionScope[]> {
  const configured = settings?.agents ?? [];
  const personalAgent = runtimePersonal.resolvePersonalAgent(configured, settings?.personal);
  const hasPersonal = configured.some((agent) => agent.id.toLowerCase() === personalAgent.id.toLowerCase());
  return listSessionScopes(getAgentDir(), hasPersonal ? configured : [...configured, personalAgent]);
}

/** 判定待打开的会话文件是否属于 Personal 模式（用于冷恢复时保留总控轻工具集与主线绑定）。 */
function isPersonalSessionTarget(
  target: string,
  ownerAgentId: string,
  recordWorkspace: string,
  summary?: SessionSummary
): boolean {
  if (summary && isPersonalSessionSummary(summary, settings?.personal?.mainSessionPath)) return true;
  if (ownerAgentId.toLowerCase() === PERSONAL_BUILTIN_AGENT_ID) return true;
  if (settings?.personal?.mainSessionPath && resolve(settings.personal.mainSessionPath).toLowerCase() === target.toLowerCase()) return true;
  return isPersonalHomeWorkspace(recordWorkspace);
}

/** 同步当前激活的 Personal 会话为主线指针，保证「返回总控」、重启恢复与外部单 Bot 指向最新切换的会话。 */
function syncPersonalMainSessionPointer(sessionPath: string | undefined, sessionId: string): void {
  if (!sessionPath) return;
  if (settings?.personal) settings.personal = { ...settings.personal, mainSessionPath: sessionPath };
  post({ type: "personal.mainSession", sessionPath, sessionId });
}

/**
 * 会话路径归属校验（rename/delete/archive/pin 共用）：会话可能属于任意助手
 * （含已归档助手），归属优先取摘要/live，其次按助手会话根前缀匹配。
 * 返回 owner 的 agentId；无法归属直接抛错，绝不按“当前助手”兜底。
 */
async function ownerAgentIdForSessionPath(target: string): Promise<string> {
  const scopes = await allSessionScopes();
  const owner = resolveSessionOwner(target, scopes, {
    summaries: currentSessions,
    live: [...liveSessions.values()].flatMap((record) => {
      const path = record.session.sessionManager.getSessionFile();
      return path ? [{ path, agentId: record.agent.id }] : [];
    })
  });
  if (!owner) throw new Error("会话不属于任何已配置的助手");
  return owner.agentId;
}

/** Resolve browser_upload file arguments to absolute paths inside the record workspace. */
function resolveWorkspaceUploadFiles(recordWorkspace: string, files: string[]): string[] {
  return files.map((file) => {
    if (isAbsolute(file)) throw new Error(`browser_upload 只接受工作区相对路径：${file}`);
    const target = resolve(recordWorkspace, file);
    if (!pathIsWithin(recordWorkspace, target)) throw new Error(`上传文件必须位于当前工作区内：${file}`);
    return target;
  });
}

async function agentSessionDirectories(agentId: string): Promise<string[]> {
  const root = join(getAgentDir(), "chatanytime-sessions", agentId);
  try {
    const entries = await readdir(root, { withFileTypes: true });
    // 排除 delegations 子目录：子会话以 goal 文本为标题混进侧边栏话题列表是噪声
    // （checkpoints/*.jsonl 已被 buildSessionInfo 的首行校验自然过滤，无需处理）。
    return [root, ...entries.filter((entry) => entry.isDirectory() && entry.name !== "delegations").map((entry) => join(root, entry.name))];
  } catch {
    return [root];
  }
}

/** 当前 Agent 的会话目录集合（跨角色定位走 agentSessionDirectories(agentId)）。 */
async function sessionDirectories(): Promise<string[]> {
  const agentId = currentAgent?.id;
  return agentId ? agentSessionDirectories(agentId) : [];
}

/**
 * 在会话目录集合里按 sessionId 定位会话文件。
 * 文件名优先（零读盘）：Pi 的 SessionManager 以 `<ISO 时间戳>_<sessionId>.jsonl`
 * 落盘（见 sessionFileMatchesId 注释），故**不能**按 `<sessionId>.jsonl` 拼路径。
 * 命中后仍用首行头部校验一次：会话目录里还躺着 `checkpoints/<sessionId>.jsonl`
 * 这类同名文件（应用自有存储），头部 `type` 不是 `session` 就不会被当成会话。
 * 文件名没命中时退回首行 id 全扫（权威身份，与侧边栏列表同源），
 * 这样 Pi 改命名规则也不会让运行记录回看失效。
 */
async function findSessionFileById(directories: readonly string[], sessionId: string): Promise<string | undefined> {
  const candidates: string[] = [];
  for (const directory of directories) {
    try {
      for (const name of await readdir(directory)) {
        if (name.toLowerCase().endsWith(".jsonl")) candidates.push(join(directory, name));
      }
    } catch {
      // 目录不存在/不可读：跳过，由调用方兜底提示
    }
  }
  const byName = candidates.find((candidate) => sessionFileMatchesId(basename(candidate), sessionId));
  if (byName && readSessionHeaderId(byName) === sessionId) return byName;
  return candidates.find((candidate) => readSessionHeaderId(candidate) === sessionId);
}

/** 读会话文件首行的头部 id（有界读 8KB，不扫整文件）；非会话文件/损坏返回 undefined。 */
function readSessionHeaderId(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.allocUnsafe(8192);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    const firstLine = buffer.subarray(0, bytesRead).toString("utf8").split("\n", 1)[0] ?? "";
    const header = JSON.parse(firstLine) as { type?: unknown; id?: unknown };
    return header?.type === "session" && typeof header.id === "string" ? header.id : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function activeAgent(): AgentProfile {
  const list = settings?.agents ?? [];
  return list.find((agent) => agent.id === settings?.currentAgentId && !agent.archived) ?? list.find((agent) => agent.id === "default") ?? list[0] ?? { id: "default", name: "默认助手", description: "", systemPrompt: "", divMode: "off", defaultThinkingLevel: "medium", tools: defaultTools() };
}

/**
 * 应用侧默认（助手 defaultModel → 全局 settings.model）之后的第三来源：Pi 自己
 * 持久化的默认模型（agentDir settings.json）。我们每次 switchSessionModel 都会
 * 经 Pi 的 setModel 把当前模型写进去，等于「最近一次使用的模型」——新会话在
 * 未设默认的助手下沿用它，是 Pi findInitialModel 的既有行为，这里只是把解析
 * 挪到应用侧以便套覆盖。
 */
function piPersistedDefaultModel(manager: SettingsManager): { provider: string; id: string } | undefined {
  const provider = manager.getDefaultProvider();
  const modelId = manager.getDefaultModel();
  return provider && modelId ? { provider, id: modelId } : undefined;
}

function hasImageInput(model: { provider?: string; id?: string; input?: readonly string[] } | undefined): boolean {
  // 设置里手动标记的图片输入覆盖目录元数据（内置服务商拉取的新模型没有输入类型信息）。
  const override = imageInputOverride(model ?? {}, settings?.providers);
  return override ?? Boolean(model?.input?.includes("image"));
}

/**
 * 某个会话当前模型真实可用的思考等级。Pi 的 getAvailableThinkingLevels 已经做了
 * 这一步，但它读的是**会话里那个模型对象**；模型切换/叠加用户声明后可能滞后，
 * 所以对当前会话模型再跑一次共享纯函数（两者口径逐行对齐，见 shared/thinking-levels）。
 * 无模型时返回全档（无能力信息可判定，不偷藏档位）。
 */
function availableThinkingLevels(record: { session: AgentSession }): ThinkingLevel[] {
  const model = record.session.model as Model<Api> | undefined;
  if (!model) return [...THINKING_LEVELS];
  // 先叠设置里的声明再算能力：会话模型本身可能还是不带声明的旧对象（声明只在
  // 「下一个模型对象」上生效），而请求前 streamSimple 那层会叠——这里必须同源，
  // 否则菜单说「很高」可用、会话层却按未声明把请求钳回 high，又是「点了没反应」。
  const effective = applyModelOverrides(model) as { reasoning?: boolean; thinkingLevelMap?: ThinkingLevelMap };
  return supportedThinkingLevels(effective.thinkingLevelMap, effective.reasoning);
}

/**
 * 把设置里的 per-model 覆盖（含思考等级声明）落到**会话里那个模型对象**上。
 *
 * 为什么必须做：Pi 的 `setThinkingLevel` / `getAvailableThinkingLevels` 直接读
 * `model.thinkingLevelMap`，而声明只在使用**下一个模型对象**时才生效——用户在设置页
 * 刚声明「支持很高」后，会话模型仍是不带声明的旧对象，`setThinkingLevel("xhigh")`
 * 照样被钳回 high（用户看到的就是「声明了还是切不过去」）。这里做纯元数据纠偏，
 * 与 createSession 的兜底纠偏同一姿势：不走 setModel（那会追加 model_change 条目、
 * 重写 Pi 默认），直接替换 state.model 引用；只在真有覆盖时替换。
 */
function syncSessionModelMetadata(record: SessionRuntimeRecord): void {
  const current = record.session.model as Model<Api> | undefined;
  if (!current) return;
  const corrected = applyModelOverrides(current);
  if (corrected !== current) record.session.agent.state.model = corrected;
}

/**
 * 声明刚落盘后补一次落值：用当前档位在**新能力**下重新钳制，避免「声明了很高但
 * 档位还停在 high」。`setThinkingLevel` 自带 clamp，这里只是把起点交给它。
 */
function applyDeclaredThinkingLevel(record: SessionRuntimeRecord | undefined, model: Model<Api>): void {
  if (!record) return;
  const target = applyModelOverrides(model) as { reasoning?: boolean; thinkingLevelMap?: ThinkingLevelMap };
  const desired = clampThinkingLevel(supportedThinkingLevels(target.thinkingLevelMap, target.reasoning), record.session.thinkingLevel);
  if (desired !== record.session.thinkingLevel) record.session.setThinkingLevel(desired);
}

/**
 * Apply per-model overrides stored in settings.providers onto the catalog
 * Model — token limits plus the imageInput mark landing on Model.input (why:
 * see model-catalog.applyModelOverrides). Rides every model→session handoff;
 * returns a shallow clone when an override hits — never mutate the shared
 * runtime objects.
 */
function applyModelOverrides<T extends Model<Api>>(model: T): T {
  return applyStoredModelOverrides(model, settings?.providers);
}

/**
 * 图片预算门（413 防护）在请求咽喉处的单例。
 *
 * 压缩器是进程级单例，它的 LRU 缓存跨会话生效：同一张截图被多个会话/多个
 * 请求重发时只压一次。日志只在真实发生裁剪时打（含前后体积与压缩/省略张数），
 * 是这条链路上唯一的可见性来源。
 */
// 附件入库前通过共享 imageBudgetGate / 降采样策略处理，避免未使用的重复 downsampler 实例常驻。
/** 只有超大附件才在入库前压缩，避免普通截图发送时多等一轮压缩（实测 2.28MB PNG 约 850ms）。 */
const INGEST_IMAGE_DOWNSAMPLE_MIN_CHARS = 8 * 1024 * 1024;
const imageBudgetGate = createImageBudgetGate({
  downsample: createImageDownsampler(),
  warn: (message) => void post({ type: "log", level: "warn", message }),
  log: (message) => void post({ type: "log", level: "info", message })
});

/**
 * Transport guard enforcing the vision invariant at the single choke point
 * every LLM request passes (main sessions and subagents share this runtime): a
 * model without image input never receives image parts. Attached images stay
 * in the session transcript — the renderer shows them in the user's bubble,
 * the JSONL persists them, reopen/regenerate replay them — and the trailing
 * hint tells the model to call recognize_images instead. completeSimple
 * bypasses the guard on purpose: the only caller is the recognize_images tool,
 * whose vision model takes images.
 *
 * Multimodal models get the second guard on the same choke point: an image
 * byte budget (see request-image-budget.ts). Real 413 payload_too_large
 * failures showed history images accumulating to 6.5–7.9MB base64 within
 * minutes (mostly the model re-reading its own screenshots), while Pi's
 * built-in per-image cap (4.5MB) and token-based compaction can never see the
 * total. Budgeting runs in the async setup of lazyStream — the same shape Pi
 * uses internally — so the synchronous "return a stream" contract holds and a
 * budget failure only degrades to sending the original context.
 */
function wrapModelRuntimeForVision(runtime: ModelRuntime): ModelRuntime {
  return new Proxy(runtime, {
    get(target, property) {
      if (property === "streamSimple") {
        // 每次请求前对模型套上 settings.providers 里的覆盖值（图片输入标记落到
        // model.input、token 限额同样生效），让 hasImageInput 与实际发给 Pi 的
        // 模型对象同源。否则会分叉：hasImageInput 逐请求读覆盖值（判定能收图
        // → 不剥离上下文），但传给 streamSimple 的还是未刷新的会话模型，Pi 的
        // transformMessages 按 model.input 判断又把图片降级成占位符——「图片输入
        // 勾选不生效」。applyModelOverrides 只在命中覆盖时返回浅克隆，绝不改动
        // 共享的会话模型对象。
        return (model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions) => {
          const effectiveModel = applyModelOverrides(model);
          if (!hasImageInput(effectiveModel)) return target.streamSimple(effectiveModel, runtimeVision.stripContextImages(context), options);
          return budgetedStreamSimple((effective, ctx, opts) => target.streamSimple(effective, ctx, opts), imageBudgetGate)(effectiveModel, context, options);
        };
      }
      if (property === "completeSimple") {
        // 视觉兜底模型同样套覆盖：识别工具的模型可能被用户在目录里手动标记了
        // 「支持图片输入」（目录元数据滞后），否则 completeSimple 按未刷新的
        // model.input 又把图片降级，视觉识别拿不到图。
        return (model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions) =>
          target.completeSimple(applyModelOverrides(model), context, options);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    }
  });
}

/**
 * Rebuild the full registered customTool set for a record (app-owned).
 * customTools arrays are held by reference inside Pi, so hot-path updates
 * rebuild in place (`length = 0` + push) instead of swapping the array.
 * MCP tools are NOT here: they register through Pi's built-in MCP extension
 * (mcp-bridge), living in the session tool registry instead.
 */
function buildRecordTools(record: Pick<SessionRuntimeRecord, "subagentTools" | "todoTools" | "memoryTools" | "historyTools" | "questionTools" | "planTools" | "visionTools" | "browserTools" | "sshTools" | "computerTools" | "automationTools" | "galleryTools" | "jevTools" | "teamTools" | "calendarTools">): ToolDefinition[] {
  // teamTools **注册常驻**（定义固定不变）：是否进活动集只由 toolNamesFor 按
  // 会话级 teamMode 决定，不在这里分叉。
  return [...record.subagentTools, ...record.todoTools, ...record.memoryTools, ...record.historyTools, ...record.questionTools, ...record.planTools, ...record.visionTools, ...record.browserTools, ...record.sshTools, ...record.computerTools, ...record.automationTools, ...record.calendarTools, ...record.galleryTools, ...record.jevTools, ...record.teamTools];
}

/**
 * Active tool names for a record. Vision tools are registered for every
 * session (byte-stable definition) but active only for text-only conversation
 * models — multimodal models see the same tool set as before, so the request
 * prefix stays stable within each session/model configuration (cache discipline).
 *
 * Computer tools (5 definitions, ≈580 tokens measured) follow the same
 * session-gated discipline: a desktop-driving capability nobody asked for in a
 * coding/document chat is pure prefix waste, and its global switch is a
 * capability toggle (下架), not a per-call gate. Browser/SSH families use the
 * same capability-toggle semantics (master switch AND agent-level overlay).
 */
function toolNamesFor(record: Pick<SessionRuntimeRecord, "agent" | "session" | "subagentTools" | "todoTools" | "memoryTools" | "historyTools" | "questionTools" | "planTools" | "visionTools" | "browserTools" | "sshTools" | "computerTools" | "computerCodeTools" | "automationTools" | "personalTools" | "personalQuickReadTools" | "workerReportTools" | "personalMode" | "galleryTools" | "jevTools" | "computerMode" | "teamMode" | "teamTools" | "calendarTools" | "computerGlobalEnabled" | "computerCodeModeEnabled" | "jevGlobalEnabled" | "unattended">, includeVision: boolean): string[] {
  const historyActive = settings?.memory?.enabled !== false && settings?.memory?.historySearchEnabled !== false;
  if (record.personalMode) {
    return runtimePersonal.personalSessionToolNames({
      personalTools: record.personalTools,
      automationTools: record.automationTools,
      memoryTools: record.memoryTools,
      historyTools: historyActive ? record.historyTools : [],
      visionTools: record.visionTools,
      calendarTools: record.agent.toolOverrides?.calendar !== false ? record.calendarTools : [],
      quickReadTools: record.personalQuickReadTools,
      includeVision,
      includeQuickRead: settings?.personal?.autonomy?.foregroundQuickReadEnabled === true
    });
  }
  const builtin = Object.entries(record.agent.tools ?? {}).filter(([, enabled]) => enabled).map(([name]) => name);
  // 浏览器/SSH 整族开关：全局总闸 AND 角色级 overlay（agent.toolOverrides），任一关闭
  // 即整族从活动集摘除（schema 不进请求前缀）；execute 内的 enabled 闭包仅作在途回合
  // 兑底。jev 工具叠加 browser 判据：它驱动的就是内置浏览器。
  const browserActive = runtimeBrowser.shouldActivateBrowserTools({ globalEnabled: settings?.browser?.enabled !== false, agentEnabled: record.agent.toolOverrides?.browser !== false });
  const sshActive = runtimeSsh.shouldActivateSshTools({ globalEnabled: settings?.ssh?.enabled !== false, agentEnabled: record.agent.toolOverrides?.ssh !== false });
  return [
    ...builtin,
    // MCP 工具以「当前活动集」为源（不是 getActiveTools 的注册表全集）：
    // 激活/去激活由 Pi 的内置 MCP 扩展自己管（direct 注册即激活；服务器被
    // unregister 时扩展把它从活动集摘出，但**注册表里仍有条目**——Pi 没有工具
    // 移除 API）。因此从注册表现读会把已删服务器的僵尸工具重新激活，而读活动集
    // 则尊重扩展的决策：本函数算出的列表只是把现状固化下来（幂等）。
    // 角色级 mcp:<server> overlay 不在这里过滤：它在注册期就决定了 exposure
    // （禁用→hidden，工具根本不进活动集），见 mcp-bridge 的 registerOne。
    //
    // 再叠一道注册表校验（防「越切越大」）：只保留仍以 direct/model-only 声明的
    // 名字。已注销、已 hidden、或上游改名后留下的**残留活动名**必须丢掉——
    // 并集语义下它们是唯一能让活动集单调增长的入口，而活动集直接等于每请求前缀。
    ...record.session.getActiveToolNames()
      .filter((name) => name.startsWith("mcp__"))
      .filter((name) => {
        const tool = record.session.getAllTools().find((entry) => entry.name === name);
        return tool !== undefined && (tool.exposure === undefined || tool.exposure === "direct" || tool.exposure === "model-only");
      }),
    // Pi 内置 MCP 扩展自己维护的共享 resource 工具（服务器有 resources 且 exposure
    // 为 direct 时由它注册并激活）。名字不带 `mcp__` 前缀，因此不在上面的管辖
    // 范围内：归位时必须原样保留，否则一切模型/翻一次能力开关就会把它们从声明
    // 里摘掉，而 Pi 不会自动补回（重注册不重新激活已在活动集里的工具）。
    ...record.session.getActiveToolNames().filter((name) => PI_MCP_RESOURCE_TOOL_NAMES.has(name)),
    ...record.subagentTools.map((tool) => tool.name),
    ...record.todoTools.map((tool) => tool.name),
    ...record.memoryTools.map((tool) => tool.name),
    ...(historyActive ? record.historyTools.map((tool) => tool.name) : []),
    // 无人值守会话不暴露提问工具：ask_question 会走 questionBroker 挂起且不可见。
    ...(record.unattended ? [] : record.questionTools.map((tool) => tool.name)),
    ...record.planTools.map((tool) => tool.name),
    ...(includeVision ? record.visionTools.map((tool) => tool.name) : []),
    // 浏览器/SSH 整族按总闸+角色开关注入（见上方 browserActive/sshActive）；总闸翻转由
    // settings.save 遍历 liveSessions reconcile，角色开关随 agent.save 重建会话生效。
    ...(browserActive ? record.browserTools.map((tool) => tool.name) : []),
    ...(sshActive ? record.sshTools.map((tool) => tool.name) : []),
    // 电脑控制工具与 design 同策略：仅在本会话开了电脑控制模式且总闸开着时
    // 注入（五个定义实测 ≈580 tokens/请求）；无人值守后台会话天然不满足。
    ...(runtimeComputer.shouldActivateComputerTools({ sessionEnabled: record.computerMode.enabled, globalEnabled: record.computerGlobalEnabled() })
      ? record.computerTools.map((tool) => tool.name)
      : []),
    // M3-2 代码编排工具（computer_run_code）：默认关闭，须会话电脑控制 + 总闸 + settings.computer.codeMode 三者均开。
    ...(runtimeComputer.shouldActivateComputerCodeTool({
      sessionEnabled: record.computerMode.enabled,
      globalEnabled: record.computerGlobalEnabled(),
      codeModeEnabled: record.computerCodeModeEnabled()
    })
      ? record.computerCodeTools.map((tool) => tool.name)
      : []),
    ...record.automationTools.map((tool) => tool.name),
    // Personal 后台派发会话专属的结构化回报工具（仅派单会话非空，普通会话零前缀成本）。
    ...record.workerReportTools.map((tool) => tool.name),
    // 团队工具只在开了团队模式的会话里激活（9 个 schema 实测 ≈1.1K tokens/请求；
    // 工具定义注册常驻、激活按会话冻结，关掉时零前缀成本）。
    ...(record.teamMode.enabled ? record.teamTools.map((tool) => tool.name) : []),
    // 作品发布工具只有一个且很轻（≈200 tokens/请求），因此**无条件激活**
    // （同 automation 策略）——它服务的是「做完就发布」这个随时可能发生的动作，
    // 做成开关只会让用户/模型多用一次才能找到它。
    ...record.galleryTools.map((tool) => tool.name),
    // Jev 工具同样按开关注入（而不是 browser 那种常驻激活）：它的描述与内部指令块
    // 远大于普通工具，而绝大多数部署（内网）根本连不到 TypeSafe——不该替它们付这份
    // 前缀成本。开关 = settings.jev.enabled（缺省关闭），会话内不变则前缀整段有效。
    ...(record.jevGlobalEnabled() && browserActive ? record.jevTools.map((tool) => tool.name) : []),
    // 日历与个人待办内置工具（1 个轻量定义，按助手配置开关）。
    ...(record.agent.toolOverrides?.calendar !== false ? record.calendarTools.map((tool) => tool.name) : []),
    // codemode 常驻激活（上游注册即不激活，必须显式点名）；缺省 mode:"on"：其它工具
    // 保持声明，脚本额外可编排（纯增量，模型行为不变）。
    "codemode"
  ];
}

/**
 * 工具编排提示块（实验分支）：codemode 的主动使用提示。实测结论：不提示时模型
 * 几乎不主动用 codemode，用户明示后才用且效果好——把提示内置到系统提示词（会话
 * 级常量，符合 dsh 缓存纪律：不随回合变化）。tool_search 撤回后恢复路径那半句
 * 一并移除（完整版留在分支历史 2bcfe45）。
 *
 * 第二句是「脚本只做确定性编排」的软约束：Pi 的脚本可调集是「已注册且
 * exposure 为 codemode/deferred + 当前激活的 direct」再减掉 codemode 自己
 * （`getCodemodeCallableTools`），delegate_agent / team_* / ask_question 都是
 * active direct，所以脚本里天然可调。那三条会另开 LLM 会话或要用户交互，与
 * codemode「不花 LLM 轮次、把大输出挡在上下文外」的定位冲突，且脚本内并发
 * 委派没有任何并发上限。上游没有「声明给模型但脚本不可调」的档位，硬禁只能
 * 在 tool_call 钩子里按 parentToolCallId 拦（用户 2026-11-17 决定先走提示层，
 * 不砍能力）。
 */
const TOOL_ORCHESTRATION_PROMPT_BLOCK = [
  "【工具编排】并行读多个文件、批量统计、需要在大输出里筛选结论，或连续执行多步确定性浏览器操作（如 navigate(reuse=true) → wait → type/click(selector/label/text) → get/snapshot）时，优先用 codemode 写一段脚本一次完成（Promise.allSettled 并行调用工具，return 汇总结果），而不是连续多次独立工具调用；脚本 API 与全局清单见 codemode 工具描述。",
  "脚本只做确定性编排：不要在脚本里调用 delegate_agent、team_*、ask_question、browser_handoff（会另开会话或要用户交互），需要委派、提问或人工接管就直接发工具调用。",
  "\n【延时自检】在前台对话中遇到需等待数分钟的后台长任务（编译、训练、压测、部署或等待外部状态）时，不要用 sleep 干等或只口头让用户稍后催你，可主动调用 automation_create(after_seconds=..., target=\"session\") 定时唤起当前会话继续排查进度。"
].join("");

/**
 * 输出格式提示块（静态常量，不随回合变化，符合 dsh 缓存纪律）。
 *
 * 2026-10-23 用户报「代码块全是 TEXT，没有语法高亮」：统计本机会话里 assistant 写的
 * 围栏，无语言标注 928 次、带标注约 350 次——界面只能对**已知语言**着色（无标注/未知
 * 语言一律按纯文本渲染，见 RichContent 的 highlightCode），所以根因是模型不写标注。
 * 渲染端已兜底（别名、`lang-x` 变体、`$ ` / JSON / diff / SQL 等高置信度识别），
 * 但兜底永远比不上明确标注。
 */
const OUTPUT_FORMAT_PROMPT_BLOCK = [
  "【输出格式】所有 ``` 围栏都必须写语言标注：代码写语言 id（ts / tsx / js / css / json / python / sql / bash / powershell / yaml / dockerfile / html / markdown …），命令与终端输出用 bash（Windows 用 powershell），纯日志与测试结果用 text。没有标注的围栏界面只能当纯文本显示、不会着色；Div 气泡内的代码统一写 <pre><code class=\"language-语言\">。",
  "\n交互图/可视化演示用 ```widget title=\"标题\" 围栏（须写在顶层勿嵌进气泡，自动展开、内置 Tailwind 与 --surface/--text/--accent/--chart-1..6，禁 100vh，支持 themechange）；完整独立页用 ```html。"
].join("");


/**
 * Append the model-directed hint to a prompt whose images the conversation
 * model cannot see. The images themselves stay in the payload: they live in
 * the session transcript (rendered in the user's bubble, persisted to the
 * JSONL) and are stripped per-request by the wrapped ModelRuntime, so they
 * never reach a text-only model. The dynamic image count lives in the
 * trailing user text (conversation tail), never in the tool schema or system
 * prompt — the provider prefix cache is untouched.
 */
function appendVisionHint(payload: { text: string; images: ImageContent[] }): void {
  payload.text += runtimeVision.visionHintText(payload.images.length);
}

/**
 * Re-align the live session's active tool set after a model switch: the
 * recognize_images tool is activated only when the conversation model cannot
 * take image input itself. Registered-but-inactive tools are never offered to
 * multimodal models, so their request prefix stays identical to the pre-tool
 * era.
 */
function reconcileVisionTool(record: SessionRuntimeRecord | undefined): void {
  if (!record || record.visionTools.length === 0) return;
  reconcileActiveTools(record);
}

/**
 * 重算会话的活动工具集（模型切换、设计模式切换、MCP 热更新共用）。活动集变化
 * 即请求前缀变化（缓存键失配自动重算），因此只在真实状态切换时调用——不要在
 * 每回合调用。
 */
function reconcileActiveTools(record: SessionRuntimeRecord): void {
  const includeVision = !hasImageInput(record.session.model);
  record.session.setActiveToolsByName(toolNamesFor(record, includeVision));
  // 活动集变化：上下文三段明细的工具段跟随（缓存键失配自动重算）。
  refreshContextBreakdown(record);
}

/**
 * Switch a live record's conversation model and re-align the active tool set.
 * Every setModel call site must go through here: a bare setModel keeps the
 * recognize_images activation computed for the previous model — e.g. a session
 * created under a multimodal model never offers the tool after switching to a
 * text-only one, so staged images could never be recognized.
 */
async function switchSessionModel(record: SessionRuntimeRecord | undefined, model: Model<Api>): Promise<void> {
  if (!record) return;
  // Token-limit overrides ride along on every model handoff to a session.
  await record.session.setModel(applyModelOverrides(model));
  reconcileVisionTool(record);
  // 模型切换可能改变 contextWindow 与工具段估算：上下文占用缓存必须跟着重算。
  refreshContextBreakdown(record);
}

function emitState(): void {
  // Default callers (commands, lifecycle hooks) flush immediately.
  scheduleEmit(true);
}

/**
 * 分支显示跟随的 workspace（与 snapshot 的 workspace 同源：激活会话优先）。
 */
function gitBranchTarget(): string | undefined {
  return activeRuntime?.workspace ?? workspace;
}

/**
 * 让常驻分支监听跟随当前工作区：目标没变复用，变了关旧挂新；无工作区时卸载。
 * fs.watch 只负责“快”（~150ms 去抖），低频轮询负责兜底与首次进入非 git 目录后
 * `git init` 的场景（此时目录里还没有 .git 可监听）。
 */
function syncGitBranchWatch(): void {
  const target = gitBranchTarget();
  if (!target) {
    if (!gitBranchWatch && !gitBranchWatchPending) return;
    gitBranchWatchToken++;
    gitBranchWatchPending = undefined;
    const previous = gitBranchWatch;
    gitBranchWatch = undefined;
    previous?.handle.close();
    return;
  }
  if (gitBranchWatch?.target === target) return;
  if (gitBranchWatchPending?.target === target) return;
  const previous = gitBranchWatch;
  gitBranchWatch = undefined;
  previous?.handle.close();
  const token = ++gitBranchWatchToken;
  gitBranchWatchPending = { target, token };
  void watchGitBranch(target, () => refreshGitBranch())
    .then((handle) => {
      if (token !== gitBranchWatchToken || !handle || gitBranchTarget() !== target) {
        handle?.close();
        return;
      }
      gitBranchWatch = { target, handle };
    })
    .catch(() => {
      // 挂载失败不影响分支显示：轮询仍会刷新。
    })
    .finally(() => {
      if (gitBranchWatchPending?.token === token) gitBranchWatchPending = undefined;
    });
}

/** 启动分支兜底轮询（initialize 调用一次，幂等；定时器不阻止进程退出）。 */
function startGitBranchPolling(): void {
  if (gitBranchPollTimer) return;
  gitBranchPollTimer = setInterval(() => {
    syncGitBranchWatch();
    refreshGitBranch();
  }, GIT_BRANCH_POLL_MS);
  if (typeof gitBranchPollTimer.unref === "function") gitBranchPollTimer.unref();
}

/**
 * 异步刷新当前工作区的 git 分支。工作区在读取期间切换时丢弃过期结果。
 * 既由生命周期事件（切会话/工作区）驱动，也由 .git/HEAD 监听和兜底轮询驱动。
 */
function refreshGitBranch(): void {
  const target = gitBranchTarget();
  syncGitBranchWatch();
  if (!target) {
    gitBranch = undefined;
    return;
  }
  const seq = ++gitBranchReadSeq;
  const current = (): boolean => seq === gitBranchReadSeq && gitBranchTarget() === target;
  void readGitBranch(target)
    .then((branch) => {
      if (!current()) return;
      if (gitBranch === branch) return;
      gitBranch = branch;
      emitState();
    })
    .catch(() => {
      // 读取失败按非 git 项目处理；只在工作区仍为当前目标、且本次读取仍最新时落值。
      if (!current()) return;
      if (gitBranch === undefined) return;
      gitBranch = undefined;
      emitState();
    });
}

function beginTurn(record: SessionRuntimeRecord): void {
  record.turnTiming = { startedAt: Date.now() };
  record.speedStats = speedStats.beginSpeedTurn(record.speedStats);
  record.personalDispatchTurnBatchId = undefined;
  record.personalDispatchedInTurn = false;
}

function markAnswerStarted(record: SessionRuntimeRecord): void {
  if (!record.turnTiming || record.turnTiming.answerStartedAt !== undefined) return;
  record.turnTiming = { ...record.turnTiming, answerStartedAt: Date.now() };
}

function completeTurn(record: SessionRuntimeRecord): void {
  if (!record.turnTiming || record.turnTiming.completedAt !== undefined) return;
  record.turnTiming = { ...record.turnTiming, completedAt: Date.now() };
}

// Permission gate wiring: one deps object per session record so background
// sessions gate tool calls against their own workspace/agent/session, never
// against whatever is currently active.
function permissionDepsFor(holder: { session: AgentSession | undefined }, recordWorkspace: string, recordAgent: AgentProfile, accessModeOverride?: () => AccessMode, permissionTimeoutMs?: () => number | undefined, dispatch?: () => ExecutionPrincipal["dispatch"]): runtimePermissions.PermissionGateDeps {
  return {
    broker: permissionBroker,
    workspace: () => recordWorkspace,
    allowedWorkspaces: () => workspaceAllowedBoundary(recordWorkspace),
    // 后台自动化会话用任务级 accessMode（默认 full 自动放行，避免无人值守时遇权限确认挂死）；
    // 普通会话沿用全局 accessMode。
    accessMode: () => accessModeOverride?.() ?? accessMode,
    session: () => holder.session,
    agent: () => recordAgent,
    computerAppAccess: {
      resolveApp: (target) => runtimeComputer.resolveComputerAppSubject(target, {
        enabled: () => settings?.computer?.enabled !== false,
        locateHelperExe: () => runtimeComputer.locateDesktopHelperExe()
      }),
      getGrant: (appId) => ensureComputerAppGrantStore().get(appId),
      saveGrant: (app, decision) => {
        const grants = ensureComputerAppGrantStore().set(app, decision);
        post({ type: "computer.appGrants", grants });
      }
    },
    personalRules: {
      match: (input) => Boolean(ensurePersonalPermissionRulesStore().match(input)),
      learn: (input) => {
        const added = ensurePersonalPermissionRulesStore().add(input);
        if (added) emitPersonalPermissionRules();
      }
    },
    ...(permissionTimeoutMs ? { permissionTimeoutMs } : {}),
    ...(dispatch ? { dispatch } : {})
  };
}

function textFromToolResult(result: unknown): string {
  if (!result || typeof result !== "object") return result == null ? "" : String(result);
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return JSON.stringify(result, null, 2);
  return content
    .filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

function patchFromToolResult(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== "object") return undefined;
  const patch = (details as { patch?: unknown }).patch;
  return typeof patch === "string" ? patch : undefined;
}

/**
 * 从工具结果（partial/最终）的 details 提取 delegate_agent 进度快照；形状不符返回
 * undefined。两种形态都兼容：onUpdate 转发的 partial details 是嵌套的
 * `{ delegation }`，最终 toolResult 的 details 是顶层扁平展开的 DelegationProgress
 * （runDelegation 返回值，也是持久化进父会话 JSONL 的形态）。
 */
function delegationFromToolResult(result: unknown): DelegationProgress | undefined {
  if (!result || typeof result !== "object") return undefined;
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== "object") return undefined;
  if (isDelegationProgress(details)) return details;
  const delegation = (details as { delegation?: unknown }).delegation;
  return isDelegationProgress(delegation) ? delegation : undefined;
}

/** 从工具结果的 details 提取显式回传的 changedFiles（例如 delegate_agent 落盘的文件）。 */
function changedFilesFromToolResult(result: unknown): { relativePath: string }[] | undefined {
  if (!result || typeof result !== "object") return undefined;
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== "object") return undefined;
  const raw = (details as { changedFiles?: unknown }).changedFiles;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const valid = raw.filter((item): item is { relativePath: string } =>
    Boolean(item && typeof item === "object" && typeof (item as { relativePath?: unknown }).relativePath === "string" && (item as { relativePath: string }).relativePath.trim())
  );
  return valid.length > 0 ? valid : undefined;
}

/**
 * Resolve the sidebar dot at the end of a run: aborted（用户中止）/ failed
 * （真实错误）/ completed。判定口径见 run-outcome.ts——中止不靠英文文案识别。
 * 激活会话不设终端圆点（见 setTerminalRunStatus）。
 */
function resolveRunOutcome(record: SessionRuntimeRecord, messages: readonly AgentMessage[]): void {
  const outcome = resolveRunOutcomeStatus(record.abortRequested, messages);
  record.abortRequested = false;
  setTerminalRunStatus(record, outcome);
}

// —— IM 通道 sink（2026-11-12，飞书长连接 P1）——
// 只有被 IM 绑定的会话（record.im 存在）才推 im.* 事件；主进程网关消费，**不转发
// 渲染端**。文本口径与桌面端一致（assistantText 只取 text 块）。

/**
 * 回合收尾：发 im.turn(phase=end)。
 *
 * 从 agent_end 与 agent_settled 两处触发（后者兜住「中止时没有 agent_end」的情况），
 * `im.ended` 保证一轮只发一次。abortRequested 必须在 resolveRunOutcome 清掉它
 * **之前**读——所以 agent_end 分支在 completeTurn 之前就调用本函数。
 */
function imTurnEnd(record: SessionRuntimeRecord, messages: readonly OutcomeMessageLike[]): void {
  const im = record.im;
  if (!im || im.ended) return;
  im.ended = true;
  im.turnOpen = false;
  im.imTurnActive = false;
  if (im.deltaTimer) {
    clearTimeout(im.deltaTimer);
    im.deltaTimer = undefined;
  }
  const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  const outcome = resolveRunOutcomeStatus(record.abortRequested, messages);
  const text = lastAssistant ? assistantText(lastAssistant) : "";
  const error = outcome === "failed"
    ? (lastAssistant?.errorMessage?.trim() || "模型返回了错误（详情见桌面端会话）")
    : undefined;
  post({
    type: "im.turn",
    sessionId: record.session.sessionId,
    phase: "end",
    status: outcome === "aborted" ? "aborted" : outcome === "failed" ? "error" : "ok",
    ...(text ? { text } : {}),
    ...(error ? { error } : {})
  });
}

/** 回合进行中的状态：起点 / 流式增量（700ms 合并）/ 兜底收尾与队列排空。 */
function handleImSessionEvent(record: SessionRuntimeRecord, event: AgentSessionEvent): void {
  const im = record.im;
  if (!im) return;
  switch (event.type) {
    case "agent_start":
      im.turnOpen = true;
      im.ended = false;
      im.deltaText = undefined;
      post({ type: "im.turn", sessionId: record.session.sessionId, phase: "start" });
      break;
    case "message_update":
      if (!im.turnOpen || event.message.role !== "assistant") break;
      im.deltaText = assistantText(event.message);
      if (im.deltaTimer) break;
      im.deltaTimer = setTimeout(() => {
        im.deltaTimer = undefined;
        const current = record.im;
        if (!current || !current.turnOpen || !current.deltaText) return;
        if (!liveSessions.has(record.session.sessionId)) return;
        post({ type: "im.delta", sessionId: record.session.sessionId, text: current.deltaText });
      }, IM_DELTA_INTERVAL_MS);
      (im.deltaTimer as unknown as { unref?: () => void }).unref?.();
      break;
    case "agent_settled":
      // 中止（用户点停止、工具 kill）可能没有 agent_end：在这里兜底收尾。
      if (im.turnOpen) imTurnEnd(record, record.session.state.messages);
      im.imTurnActive = false;
      drainImPromptQueue(record);
      break;
    default:
      break;
  }
}

/** 回合结束后排空 IM 队列（一次一条）。 */
function drainImPromptQueue(record: SessionRuntimeRecord): void {
  const sessionId = record.session.sessionId;
  const queue = imPromptQueues.get(sessionId);
  if (!queue || queue.length === 0) return;
  if (runActive(record)) return;
  const next = queue.shift();
  if (queue.length === 0) imPromptQueues.delete(sessionId);
  if (next) startImTurn(record, next.text, { attachments: next.attachments });
}

/**
 * 启动一个 IM 回合。与 session.prompt 命令同款纪律（todo 回合清空、打点、状态
 * 推送、失败兜底），但目标可以是 parked 会话（用户没在看它，也要能干活）。
 */
function startImTurn(
  record: SessionRuntimeRecord,
  text: string,
  options?: { attachments?: PromptAttachment[]; onError?: (error: unknown) => boolean | void }
): void {
  if (!liveSessions.has(record.session.sessionId)) return;
  if (record.personalMode && text.trimStart().startsWith("@")) {
    void tryHandlePersonalDirectMention(record, text, "im", options?.attachments).then((handled) => {
      if (handled) {
        if (record.im) record.im.imTurnActive = false;
        drainImPromptQueue(record);
        return;
      }
      startImTurnDirect(record, text, options);
    }).catch((error) => {
      if (!liveSessions.has(record.session.sessionId)) return;
      if (options?.onError?.(error) === true) return;
      post({ type: "im.turn", sessionId: record.session.sessionId, phase: "end", status: "error", error: errorText(error) });
    });
    return;
  }
  startImTurnDirect(record, text, options);
}

function startImTurnDirect(
  record: SessionRuntimeRecord,
  text: string,
  options?: { attachments?: PromptAttachment[]; onError?: (error: unknown) => boolean | void }
): void {
  if (!liveSessions.has(record.session.sessionId)) return;
  if (!record.session.model) {
    post({ type: "im.turn", sessionId: record.session.sessionId, phase: "end", status: "error", error: "还没有可用模型，请先在桌面端配置并选择模型" });
    options?.onError?.(new Error("还没有可用模型，请先在桌面端配置并选择模型"));
    return;
  }
  if (record.im) record.im.imTurnActive = true;
  record.busy = true;
  record.status = "IM 正在处理";
  record.abortRequested = false;
  record.runStatus = "running";
  patchSessionRunStatus(record);
  beginTurn(record);
  if (record.todoStore.list().length > 0) record.todoStore.replaceAll([]);
  if (record === activeRuntime) emitState();
  emitPaneStateFor(record);
  void (async () => {
    const prepared = options?.attachments?.length
      ? await preparePromptPayload(text, options.attachments, record.workspace)
      : { text, images: [] as ImageContent[] };
    if (prepared.images.length && record.session.model && !hasImageInput(record.session.model) && visionModel) {
      appendVisionHint(prepared);
    }
    await record.session.prompt(prepared.text, prepared.images.length ? { images: prepared.images } : undefined);
  })().catch((error) => {
    if (!liveSessions.has(record.session.sessionId)) return;
    if (options?.onError?.(error) === true) return;
    const stillStreaming = record.session.isStreaming;
    if (!stillStreaming) {
      completeTurn(record);
      record.busy = false;
      record.status = "请求失败";
      setTerminalRunStatus(record, "failed");
    }
    post({ type: "error", message: errorText(error) });
    const im = record.im;
    if (im && !im.ended && !stillStreaming) {
      // prompt 在 agent_start 之前就抛（模型/网络）：不会有 agent_end 来收尾。
      im.ended = true;
      im.turnOpen = false;
      post({ type: "im.turn", sessionId: record.session.sessionId, phase: "end", status: "error", error: errorText(error) });
    }
    emitState();
    emitPaneStateFor(record);
    scheduleSessionsRefresh();
  });
}

function handleSessionEvent(record: SessionRuntimeRecord, event: AgentSessionEvent): void {
  // Pure streaming accumulation can safely batch at 20fps; everything that
  // changes busy/status/executions must flush immediately so the UI never
  // lags on lifecycle transitions.
  let immediate = true;
  const passiveWatchAllowed = record.origin?.kind !== "automation" || record.isolatedWorktree === true;
  // Lifecycle transitions (busy/runStatus) must also reach the renderer when
  // they happen on a parked background session — they drive the sidebar dot.
  let lifecycle = false;
  switch (event.type) {
    case "agent_start":
      record.busy = true;
      record.status = "CA 正在工作";
      record.abortRequested = false;
      record.runStatus = "running";
      if (record.workspace && passiveWatchAllowed) record.artifactTracker.start(record.workspace);
      // 新回合开始：若计划模式仍开启且无待注入叙事，安排一段短提醒（完整
      // 指引只在进入时注入一次；regenerate/截断重放不携带注入，需重新提示）。
      if (record.planState.enabled && record.planState.narrate === undefined) {
        record.planState = { ...record.planState, narrate: "reminder" };
      }
      lifecycle = true;
      break;
    case "agent_end":
      if (event.willRetry) {
        record.busy = true;
        record.status = "正在重试";
      } else {
        // IM 收尾必须在 resolveRunOutcome 清掉 abortRequested 之前读结局。
        imTurnEnd(record, event.messages);
        // **这里不收回合、不落「就绪」**：`agent_end` 只是 Pi 的底层 run 边界，
        // 自动重试 / 阈值与溢出压缩恢复 / 排队的 followUp / agent_before_settle
        // 之后 Pi 还会继续（官方 docs/json.md）。会话级终点是 `agent_settled`
        // ——回合定稿、busy、状态文案、结局圆点一律在那里落（2026-11-13 内网
        // 用户报：收尾窗口里输入框已显示完成、回车被 session.prompt 以英文
        // "Agent is already processing…" 拒收，还把正在跑的回合标成失败）。
        // Idempotent backstop: regenerate/navigateTree truncates the transcript,
        // so re-derive the counters from what actually remains.
        record.cacheUsage = runtimeContextUsage.scanCacheUsage(record.session.state.messages);
        record.speedStats = speedStats.syncSpeedCounters(record.speedStats, record.session.state.messages);
        record.speedStep = undefined;
        record.speedLive = undefined;
        // regenerate/abort 会截断 transcript：占用估算在这里再对齐一次稳定边界。
        refreshContextBreakdown(record);
        lifecycle = true;
      }
      break;
    case "agent_settled":
      computerPreviewCast.onTurnEnd(record.session.sessionId);
      post({ type: "computer-overlay.request", kind: "hide" });
      void runtimeComputer.restoreComputerForeground();
      record.busy = false;
      record.status = "就绪";
      // 回合在这里才定稿（含中止时没有 agent_end 的情况）；重试 / 压缩恢复 /
      // 排队 continue 期间气泡保持「正在处理」，不会假完成。
      completeTurn(record);
      // 结局圆点与「已完成」记录的唯一出口：settle 之后 Pi 不会再自动继续
      // （agent_end 之后还会，所以它不再是出口）。不按 runStatus 设门槛——
      // 切进会话时清掉圆点并不代表这一轮没结束，completedAt 仍要记上。
      resolveRunOutcome(record, record.session.state.messages);
      record.cacheUsage = runtimeContextUsage.scanCacheUsage(record.session.state.messages);
      record.speedStats = speedStats.syncSpeedCounters(record.speedStats, record.session.state.messages);
      record.speedStep = undefined;
      record.speedLive = undefined;
      refreshContextBreakdown(record);
      // 落盘本回合检测到的模型自动触发 Skill（已排除手动重计与编辑态），并重置回合追踪状态。
      flushTurnSkillUsage(record);
      // 忙时以 followUp 排队的定时提醒：等整个回合定稿后再兜底补推至 IM，不再漏推。
      if (record.pendingImProactiveTitles && record.pendingImProactiveTitles.length > 0) {
        const titles = record.pendingImProactiveTitles.splice(0);
        if (!record.abortRequested && !record.im && record.personalMode && settings?.personal?.enabled && liveSessions.has(record.session.sessionId)) {
          const reply = lastAssistantText(record).trim();
          if (reply) {
            post({
              type: "im.proactive",
              sessionId: record.session.sessionId,
              title: titles.length === 1 ? titles[0]! : `定时提醒（${titles.length} 项合并）`,
              text: reply,
              tone: "answer"
            });
          }
        }
      }
      // 回合定稿后等待在途产物探测完成、复核磁盘存在性，并在空闲后释放工作区监听句柄。
      void settleTurnArtifacts(record);
      // Personal 主线本轮定稿：关闭本轮隐式派发批次，检查是否有极速完成的批次、忙期间攒下的 Outbox 或待投递 Webhook 需排空。
      if (record.personalMode) {
        const finishedBatchId = record.personalDispatchTurnBatchId;
        record.personalDispatchTurnBatchId = undefined;
        queueMicrotask(() => {
          if (finishedBatchId) evaluatePersonalBatchFlush(finishedBatchId);
          if (personalReliability?.dueCallbacks().length) void pumpPersonalCallbackOutbox();
          if (pendingWebhookDispatches.length > 0) void pumpPendingWebhookDispatches();
        });
      }
      // busy/状态变了就是生命周期帧，必须立即刷（几十毫秒的收尾窗口也要如实推送）。
      lifecycle = true;
      break;
    case "turn_start":
      // 一次模型调用周期开始（步起点 ≈ 请求发出）：开新打点，覆盖残留的旧步。
      record.speedStep = { startedAt: Date.now() };
      record.speedLive = { startedAt: record.speedStep.startedAt, tokens: 0 };
      break;
    case "turn_end":
      // 步收尾兜底：message_end 已收步，这里只清可能的残留（无消息完成的周期）。
      record.speedStep = undefined;
      record.speedLive = undefined;
      break;
    case "message_start":
      if (event.message.role === "assistant") {
        markAnswerStarted(record);
        const firstTokenAt = Date.now();
        if (record.speedStep && record.speedStep.firstTokenAt === undefined) {
          record.speedStep = { ...record.speedStep, firstTokenAt };
        }
        if (record.speedLive && record.speedLive.firstTokenAt === undefined) {
          record.speedLive = { ...record.speedLive, firstTokenAt };
        }
      }
      break;
    case "message_update":
      // Token-batch partial; high frequency — throttle. 实时速度读数随节流帧
      // 刷新（当前步部分消息的本地 token 估算，收步后被 usage 口径接管）。
      if (event.message.role === "assistant" && record.speedLive?.firstTokenAt !== undefined) {
        record.speedLive = { ...record.speedLive, tokens: estimateTokens(event.message) };
      }
      immediate = false;
      break;
    case "message_end":
      // Accumulate the finalized usage now. The snapshot below follows Pi's
      // commit of the completed message so it can read the new branch leaf.
      record.cacheUsage = runtimeContextUsage.addMessageToCacheUsage(record.cacheUsage, event.message);
      if (event.message.role === "assistant" && record.speedStep) {
        const usage = runtimeContextUsage.validAssistantUsage(event.message);
        record.speedStats = speedStats.closeSpeedStep(record.speedStats, record.speedStep, Date.now(), usage ? { output: usage.output } : undefined);
        record.speedStep = undefined;
        record.speedLive = undefined;
      }
      // 消息落定 = 上下文构成变化的稳定边界（assistant 步 / 工具结果 / 排队
      // 注入），重算三段明细；流式期间沿用上一帧。
      refreshContextBreakdown(record);
      // 会话文件直到第一条 assistant 消息完成才落盘（SDK hasAssistant 门槛），
      // 侧栏标题（firstMessage）随之才可读。此前只在 agent_end 等生命周期事件
      // 才重扫列表，新会话要等整个回合结束才从「新会话」变成真实标题；这里在
      // 每条 assistant 消息完成时立即调度（500ms 防抖合并），让名字在首条回复
      // 完成时就出现，无需等回合收官。
      if (event.message.role === "assistant") scheduleSessionsRefresh();
      break;
    case "tool_execution_start": {
      const startedAt = Date.now();
      const boundary = workspaceAllowedBoundary(record.workspace);
      const changedFile = changedWorkspaceFileInBoundary(record.workspace, boundary, event.toolName, event.args);
      const changedFiles = changedWorkspaceFilesInBoundary(record.workspace, boundary, event.toolName, event.args);
      if (record.workspace && passiveWatchAllowed) {
        record.artifactTracker.start(record.workspace);
        if (changedFile?.relativePath && !changedFile.workspace) {
          record.artifactTracker.recordExplicitWrite(changedFile.relativePath, startedAt);
        }
      }
      record.executions.set(event.toolCallId, {
        id: event.toolCallId,
        name: event.toolName,
        args: event.args,
        status: "running",
        startedAt,
        changedFile,
        changedFiles,
        // codemode 脚本内的嵌套调用：标记父调用，渲染端加「脚本内」标签；
        // 状态栏不跟随嵌套调用（并行脚本会把它抢成刷屏）。
        ...(event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {})
      });
      if (!event.parentToolCallId) record.status = `正在${toolLabel(event.toolName)}`;
      if (record.origin?.kind === "automation" && automationRunSessions.size > 0) scheduleAutomationQueueEmit();
      break;
    }
    case "tool_execution_update": {
      // Partial tool output; high frequency — throttle.
      const current = record.executions.get(event.toolCallId);
      if (current) {
        current.output = textFromToolResult(event.partialResult);
        const delegation = delegationFromToolResult(event.partialResult);
        if (delegation) {
          current.delegation = delegation;
          // 状态栏同步最后一步（事件本就经 50ms 节流推送）。脚本内的嵌套委派只写
          // 卡片、不抢状态栏：与 tool_execution_start 同一约定（脚本卡片才是用户
          // 在等的调用，嵌套进度跟着卡片渲染）。
          if (!event.parentToolCallId) {
            const lastStep = delegation.steps.at(-1);
            record.status = lastStep ? `子代理·${lastStep.label}` : "子代理·正在启动";
          }
        }
      }
      immediate = false;
      break;
    }
    case "tool_execution_end": {
      const current = record.executions.get(event.toolCallId);
      const output = textFromToolResult(event.result);
      const completedAt = Date.now();
      const startedAt = current?.startedAt ?? completedAt;
      // 中止保持：session.abort 已把运行中的执行标为 aborted，但 Pi 随后的
      // tool_execution_end（被 kill 的工具返回错误结果）不能把它改回「失败」。
      // 只认 execution 自身的标记，不用 record.abortRequested 兜底——后者会
      // 误标中止前已正常完成、但 end 事件延迟到达的其它工具。
      const aborted = current?.status === "aborted";
      // 工具耗时累计（dsh 口径：单次调用 end − start；与 LLM 耗时互斥配对）。
      record.speedStats = speedStats.addSpeedToolMs(record.speedStats, completedAt - startedAt);
      const boundary = workspaceAllowedBoundary(record.workspace);
      const detailChangedFiles = changedFilesFromToolResult(event.result);
      const baseChangedFile = current?.changedFile ?? changedWorkspaceFileInBoundary(record.workspace, boundary, event.toolName, current?.args);
      const mergedInitialMap = new Map<string, { relativePath: string; workspace?: string }>();
      const candidateChangedFiles: Array<{ relativePath: string; workspace?: string }> = [
        ...(current?.changedFiles ?? []),
        ...(baseChangedFile ? [baseChangedFile] : []),
        ...(detailChangedFiles ?? [])
      ];
      for (const item of candidateChangedFiles) {
        const wsPart = item.workspace ? `${item.workspace.toLowerCase()}::` : "";
        const key = `${wsPart}${item.relativePath.toLowerCase()}`;
        if (!mergedInitialMap.has(key)) mergedInitialMap.set(key, item);
      }
      const changedFiles = mergedInitialMap.size > 0
        ? [...mergedInitialMap.values()]
        : changedWorkspaceFilesInBoundary(record.workspace, boundary, event.toolName, current?.args);
      const delegation = delegationFromToolResult(event.result) ?? current?.delegation;
      const parentToolCallId = event.parentToolCallId ?? current?.parentToolCallId;
      record.executions.set(event.toolCallId, {
        id: event.toolCallId,
        name: event.toolName,
        args: current?.args ?? {},
        startedAt,
        completedAt,
        status: aborted ? "aborted" : event.isError ? "error" : "completed",
        output,
        patch: patchFromToolResult(event.result),
        changedFile: baseChangedFile,
        changedFiles,
        ...(parentToolCallId ? { parentToolCallId } : {}),
        ...(delegation ? { delegation } : {})
      });
      if (record.origin?.kind === "automation" && automationRunSessions.size > 0) scheduleAutomationQueueEmit();
      // codemode 脚本内嵌套调用落盘的文件同步汇总到父调用，确保交付产物面板可见且重启可恢复。
      if (!event.isError && !aborted && parentToolCallId && changedFiles && changedFiles.length > 0) {
        applyArtifactBackfill(record, parentToolCallId, changedFiles, { persist: true, allowRunning: true });
      }
      // 产出型工具（bash/powershell 落盘、MCP 生图、扩展工具等）可能生成工作区文件：
      // 融合显式命令参数、stdout/stderr 路径解析、目标目录扫描与实时文件系统监听，
      // 异步存在性校验后回填并持久化到会话自定义条目。
      if (!event.isError && !aborted && current && record.workspace && isArtifactProducingTool(event.toolName)) {
        const toolWorkspace = record.workspace;
        const toolArgs = current.args;
        const toolStartedAt = current.startedAt;
        const toolCallId = event.toolCallId;
        const toolName = event.toolName;
        const probe = (async () => {
          const watchedCandidates = passiveWatchAllowed && !isNonArtifactShellCommand(toolName, toolArgs)
            ? await record.artifactTracker.collectSince(toolStartedAt, { workspace: toolWorkspace })
            : undefined;
          const artifacts = await collectProducedArtifacts(toolWorkspace, toolName, toolArgs, output, toolStartedAt, { watchedCandidates });
          applyArtifactBackfill(record, toolCallId, artifacts, { persist: true });
        })().catch(() => undefined).finally(() => {
          record.pendingArtifactProbes.delete(probe);
        });
        record.pendingArtifactProbes.add(probe);
      }
      // AI 通过 write/edit 新建或更新了全局/项目 Skill 文件：立刻刷新目录缓存并推送，
      // 不打断进行中的回合、不重建会话（不破 KV 缓存），但 `/` 菜单与设置页即刻可见。
      if (!event.isError && current) {
        const mutatedSkillScope = runtimeSkills.detectSkillMutationScope(event.toolName, current.args, record.workspace, getAgentDir());
        if (mutatedSkillScope) {
          if (mutatedSkillScope === "global") workspaceResources.invalidate();
          else workspaceResources.invalidate(record.workspace);
          syncSkills(workspace);
          emitResourceCatalog();
        }
        // Skill 自动触发追踪：read 命中某个 SKILL.md 时暂存到回合待落盘队列；
        // 若同回合对同一 SKILL.md 做了 write/edit（编辑而非使用）则取消该条计数。
        const rawToolPath = current.args && typeof current.args === "object" && typeof (current.args as { path?: unknown }).path === "string"
          ? (current.args as { path: string }).path
          : "";
        if (rawToolPath && (event.toolName === "read" || event.toolName === "write" || event.toolName === "edit")) {
          const matchedSkill = resolveSkillFromFilePath(rawToolPath, record.workspace, workspaceResources.load(record.workspace).discoveredSkills);
          if (matchedSkill) {
            const slugKey = matchedSkill.slug.toLowerCase();
            if (event.toolName === "write" || event.toolName === "edit") {
              record.turnPendingAutoSkills.delete(slugKey);
              record.turnSkillSlugs.add(slugKey);
            } else if (!record.turnSkipAutoSkillDetection && !record.turnSkillSlugs.has(slugKey) && !record.turnPendingAutoSkills.has(slugKey)) {
              const ts = Date.now();
              record.turnPendingAutoSkills.set(slugKey, {
                ts,
                date: localDateStamp(ts),
                slug: matchedSkill.slug,
                name: matchedSkill.name,
                ...(matchedSkill.scope ? { scope: matchedSkill.scope } : {}),
                trigger: "auto",
                agentId: record.agent.id,
                sessionId: record.session.sessionId
              });
            }
          }
        }
      }
      // Bash commands with background patterns (`nohup ... &`, `( ... & )`)
      // leave detached descendants running after the shell exits. Scan for
      // survivors so the task panel can show and kill them.
      if (current?.name === "bash") {
        const command = (current.args as { command?: unknown } | undefined)?.command;
        if (typeof command === "string" && isBackgroundCommand(command)) {
          void backgroundProcesses.scanForCommand(command, current.startedAt);
        }
      }
      break;
    }
    case "compaction_start":
      record.status = "正在压缩上下文";
      if (record.personalMode && settings?.personal?.autonomy?.preCompactionFlushEnabled === true) {
        try {
          const flushed = flushPreCompactionMemories(record.memoryStore, record.session.state.messages as unknown as readonly unknown[]);
          writePersonalAutonomyState(personalAutonomyStatePath(getAgentDir()), {
            lastFlush: {
              at: Date.now(),
              savedCount: flushed.savedCount,
              candidateCount: flushed.candidateCount,
              titles: flushed.titles,
              source: "compact"
            }
          });
          emitPersonalAutonomyStatus();
          if (flushed.savedCount > 0) {
            post({ type: "log", level: "info", message: `压缩前记忆刷盘：已保存 ${flushed.savedCount} 条长期偏好（${flushed.titles.join(" / ")}）` });
          }
        } catch {
          /* 刷盘失败不阻断压缩 */
        }
      }
      break;
    case "compaction_end": {
      // 手动 /compact 的失败已由 runManualCompaction 的控制消息兜底；这里只暴露
      // 自动压缩（阈值触发/溢出恢复，0.84.4 起可发生在工具执行与下次请求之间）
      // 的失败——此前完全静默，用户只会看到上下文用量没有下降。中止（用户停止）
      // 不带 errorMessage，不会误报。
      const failureNotice = autoCompactionFailureNotice(event);
      if (failureNotice) {
        post({ type: "error", message: `话题「${record.session.sessionManager.getSessionName()}」${failureNotice}` });
      }
      // 压缩把消息替换为摘要：构成明细立即跟随缩小（占用总量要等下一次
      // usage 采样才更新，明细不受此限制）。
      refreshContextBreakdown(record);
      if (record.personalMode && pendingWebhookDispatches.length > 0) {
        queueMicrotask(() => void pumpPendingWebhookDispatches());
      }
      break;
    }
    case "auto_retry_start":
      record.status = `正在重试（${event.attempt}/${event.maxAttempts}）`;
      break;
    default:
      // Unknown event types also flush immediately to be safe.
      break;
  }
  handleImSessionEvent(record, event);
  if (event.type === "message_end") {
    // Pi 先同步通知订阅者，再追加该消息。完成帧在同一事件循环内读已提交分支，
    // 保留流式气泡到定稿的连续性，也避免旧会话的微任务在重建后推帧。
    queueMicrotask(() => {
      if (liveSessions.get(record.session.sessionId) !== record) return;
      if (record === activeRuntime) scheduleEmit(true);
      else schedulePaneEmit(record, true);
    });
    return;
  }
  if (record !== activeRuntime) {
    // Parked session: lifecycle changes drive the sidebar dot + list freshness;
    // streaming content is dropped unless the session is rendered in a split
    // pane (watched), which keeps streaming over its own session.state channel.
    if (lifecycle) {
      patchSessionRunStatus(record);
      emitState();
      scheduleSessionsRefresh();
    }
    if (renderedSessions.has(record.session.sessionId)) schedulePaneEmit(record, immediate);
    return;
  }
  if (lifecycle) scheduleSessionsRefresh();
  scheduleEmit(immediate);
}

/** 把存在性校验通过的产物合并进执行记录并推送刷新（活动会话全量推，分屏格走 pane 通道）。 */
function applyArtifactBackfill(
  record: SessionRuntimeRecord,
  executionId: string,
  artifacts: { relativePath: string }[],
  options?: { persist?: boolean; allowRunning?: boolean }
): void {
  if (artifacts.length === 0) return;
  const execution = record.executions.get(executionId);
  if (!execution) return;
  if (execution.status !== "completed" && !(options?.allowRunning && execution.status === "running")) return;
  const existingKeys = new Set<string>();
  const merged = new Map<string, { relativePath: string }>();
  for (const item of [...(execution.changedFiles ?? []), ...(execution.changedFile ? [execution.changedFile] : [])]) {
    const key = item.relativePath.toLowerCase();
    existingKeys.add(key);
    merged.set(key, item);
  }
  const newlyAdded: string[] = [];
  for (const item of artifacts) {
    const key = item.relativePath.toLowerCase();
    if (!merged.has(key)) {
      merged.set(key, item);
      if (!existingKeys.has(key)) newlyAdded.push(item.relativePath);
    }
  }
  if (newlyAdded.length === 0) return;
  execution.changedFiles = [...merged.values()];
  if (options?.persist && liveSessions.get(record.session.sessionId) === record) {
    try {
      record.session.sessionManager.appendCustomEntry(PI_DESKTOP_ARTIFACTS_ENTRY_TYPE, {
        executionId,
        files: newlyAdded
      });
    } catch {
      // 产物元数据持久化失败不阻断当前会话渲染
    }
  }
  if (execution.parentToolCallId) {
    applyArtifactBackfill(record, execution.parentToolCallId, artifacts, { ...options, allowRunning: true });
  }
  if (record === activeRuntime) {
    emitState();
  } else if (renderedSessions.has(record.session.sessionId)) {
    schedulePaneEmit(record, true);
  }
}

/** 回合收口：等待异步产物探测完成、剔除运行中途删掉的临时文件，并在空闲后释放工作区监听句柄。 */
async function settleTurnArtifacts(record: SessionRuntimeRecord): Promise<void> {
  if (record.pendingArtifactProbes.size > 0) {
    await Promise.allSettled([...record.pendingArtifactProbes]);
  }
  await pruneMissingDeliverables(record);
  if (!record.busy) {
    record.artifactTracker.stop();
  }
}

/**
 * 历史会话恢复时重建的执行记录只带 edit/write 的 changedFile：bash/MCP 产出型
 * 工具的交付产物（技能脚本生成的 png/pdf 等）在此异步回填——扫描持久化的输出
 * 文本 + mtime 门槛（文件修改时间须落在该次执行窗口内）+ 存在性校验。只看最近
 * 一段产出型执行，防止超长会话拖慢打开。
 */
function backfillRestoredArtifacts(record: SessionRuntimeRecord): void {
  const workspace = record.workspace;
  if (!workspace) return;
  const producing = [...record.executions.values()]
    .filter((execution) => execution.status === "completed" && isArtifactProducingTool(execution.name))
    .slice(-30);
  for (const execution of producing) {
    void collectProducedArtifacts(workspace, execution.name, execution.args, execution.output, execution.startedAt)
      .then((artifacts) => applyArtifactBackfill(record, execution.id, artifacts, { persist: false }));
  }
}

/**
 * 复核会话执行记录里的交付产物是否仍存在于磁盘（回合结束 / 历史会话恢复后调用）：
 * 剔除已被删除的临时文件（如探针脚本、临时 HTML），仅更新确实存在缺失路径的执行记录，
 * 避免交付产物面板展示点开即报“文件不存在”的失效入口。
 */
async function pruneMissingDeliverables(record: SessionRuntimeRecord): Promise<void> {
  const workspace = record.workspace;
  if (!workspace || record.executions.size === 0) return;
  const sessionId = record.session.sessionId;
  const candidates: string[] = [];
  for (const execution of record.executions.values()) {
    if (execution.status !== "completed") continue;
    if (execution.changedFile) candidates.push(execution.changedFile.relativePath);
    if (execution.changedFiles) {
      for (const file of execution.changedFiles) candidates.push(file.relativePath);
    }
  }
  if (candidates.length === 0) return;
  const existing = await filterExistingWorkspacePaths(workspace, candidates);
  if (!existing) return;
  if (liveSessions.get(sessionId) !== record) return;
  const missing = new Set<string>();
  for (const relativePath of candidates) {
    if (!existing.has(relativePath)) missing.add(relativePath);
  }
  if (missing.size === 0) return;
  let changed = false;
  for (const [id, execution] of record.executions.entries()) {
    if (execution.status !== "completed") continue;
    const pruned = pruneExecutionMissingFiles(execution, missing);
    if (pruned !== execution) {
      record.executions.set(id, pruned);
      changed = true;
    }
  }
  if (!changed) return;
  if (record === activeRuntime) {
    emitState();
  } else if (renderedSessions.has(sessionId)) {
    schedulePaneEmit(record, true);
  }
}

function appendCompactControlMessage(record: SessionRuntimeRecord, kind: "compact-command" | "compact-result", text: string): void {
  record.session.sessionManager.appendCustomEntry(PI_DESKTOP_CONTROL_ENTRY_TYPE, { kind, text });
}

/** 服务商是否有已配置鉴权（会话模型回退用，口径同 provider.delete 旧实现）。 */
function providerConfigured(providerId: string): boolean {
  return Boolean(modelRuntime?.getProviderAuthStatus(providerId)?.configured);
}

async function refreshCatalog(): Promise<void> {
  const runtime = modelRuntime;
  if (!runtime) return;
  let available = runtime.getAvailableSnapshot();
  try {
    available = await runtime.getAvailable();
  } catch (error) {
    post({ type: "log", level: "warn", message: `检查模型可用性失败：${errorText(error)}` });
  }
  const providerAuth = new Map(runtime.getProviders().map((provider) => [
    provider.id,
    runtime.getProviderAuthStatus(provider.id)
  ] as const));
  const configured = new Set(available
    .filter((model) => isDesktopConfiguredProvider(providerAuth.get(model.provider)))
    .map((model) => model.provider));
  const providers: ProviderOption[] = runtime.getProviders().map((provider) => {
    const auth = providerAuth.get(provider.id);
    return {
      id: provider.id,
      name: provider.name,
      configured: isDesktopConfiguredProvider(auth),
      authSource: auth?.source,
      // 手动添加模型只对 PiDesktop 直连管理覆盖层的内置渠道开放（radius 等
      // 远程目录渠道的覆盖键归 SDK 管，写入会破坏其刷新门控）。
      ...(provider.id in BUILTIN_MODELS_ENDPOINTS ? { manualModels: true } : {}),
      // 服务启用开关（内置缺省关闭）：设置页左栏据此显示「已停用」徽标。
      enabled: isProviderEnabled(provider.id, settings?.providers)
    };
  });
  if (!providers.some((provider) => provider.id === customProviderId)) {
    providers.push({ id: customProviderId, name: settings?.providers.find((item) => item.id === customProviderId)?.name ?? "自定义 OpenAI 兼容服务", configured: false, manualModels: true, enabled: isProviderEnabled(customProviderId, settings?.providers) });
  }
  const models: ModelOption[] = buildCatalogModels(runtime.getModels(), settings?.providers, configured);
  post({ type: "catalog", models, providers });
}

function registerCustomProvider(config: ProviderSettings): void {
  const registration = resolveCustomProviderRegistration(config);
  // null = built-in visibility marker entry (`custom: false`): the catalog
  // already defines the provider, and built-in overrides (baseUrl/api) ride
  // the models-store overlay via syncBuiltinProviderOverlays.
  if (!registration) return;
  modelRuntime?.registerProvider(config.id, {
    name: registration.name,
    baseUrl: registration.baseUrl,
    // 服务商级 API 模式（响应式调用 /v1/responses 等）：缺省按 OpenAI 兼容
    // chat/completions 解析，保持无配置时的历史行为。
    api: registration.api ?? "openai-completions",
    models: registration.models
  });
}

/**
 * 把设置里内置服务商（custom: false）的接口地址/API 模式覆盖同步进
 * models-store 覆盖层（~/.pi/agent/models-store.json）。
 *
 * 为什么走覆盖层而非 registerProvider：applyExtension 的 models 数组是整体
 * 替换语义，对内置服务商传部分模型会丢掉目录其余模型；覆盖层模型带完整元数据，
 * 只改 api/baseUrl 不丢失流式所需字段（refreshBuiltinModelsFallback 同通道）。
 *
 * 只处理 BUILTIN_MODELS_ENDPOINTS 中 PiDesktop 直连管理的内置渠道：这些键由
 * refreshBuiltinModelsFallback / 本函数写入，可安全删写；远程目录渠道（radius）
 * 的键由 SDK 管理，不在设置覆盖能力范围内。规则：有覆盖的条目写 entry，无覆盖
 * （或条目已删）的条目删除残留键还原目录；不产生任何变更时不写文件。
 */
async function syncBuiltinProviderOverlays(): Promise<void> {
  const runtime = modelRuntime;
  if (!runtime || !settings) return;
  const storePath = join(getAgentDir(), "models-store.json");
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(storePath, "utf8")) as unknown;
    // 畸形内容（数组/标量）按空对象处理，避免属性写入异常；不抛错放行后续覆盖。
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      current = parsed as Record<string, unknown>;
    } else if (parsed !== undefined && parsed !== null) {
      post({ type: "log", level: "warn", message: "models-store.json 内容异常（非对象），已忽略旧覆盖层" });
    }
  } catch {
    // 文件不存在或损坏：从空对象开始（与 writeRemoteCatalogOverlay 同口径）。
  }
  let changed = false;
  for (const providerId of Object.keys(BUILTIN_MODELS_ENDPOINTS)) {
    const entry = settings.providers.find((provider) => provider.id === providerId && provider.custom === false);
    const existing = current[providerId] as { _overlaySource?: "settings" | "pull" } | undefined;
    const action = resolveBuiltinOverlayAction(entry, runtime.getModels(providerId), existing?._overlaySource);
    if (!action) continue;
    if (action === "drop") {
      // 该覆盖层是设置覆盖残留：用户已清空接口地址/API 覆盖，删键还原目录
      // （拉取目录与 SDK 远程目录不带 settings 标记，不会被误删——审查 P1-1）。
      delete current[providerId];
      changed = true;
      continue;
    }
    current[providerId] = {
      models: action.models,
      checkedAt: Date.now(),
      // 时间戳取当前时间，保证 SDK 的 lastModified 门控（> 本地目录生成时间）放行。
      lastModified: Date.now(),
      etag: undefined,
      _overlaySource: action.source
    };
    changed = true;
  }
  if (!changed) return;
  await writeFile(storePath, JSON.stringify(current, null, 2), "utf8");
  // 重新加载覆盖层（allowNetwork:false 只应用已持久化的目录，不再访问网络）。
  await runtime.refresh({ allowNetwork: false, force: true });
  await refreshCatalog();
}

async function fetchCustomProviderModels(baseUrlInput: string, apiKey: string): Promise<ProviderModelSettings[]> {
  const baseUrl = baseUrlInput.trim().replace(/\/+$/u, "");
  if (!baseUrl || !apiKey.trim()) throw new Error("拉取模型需要填写接口地址和 API Key");
  try {
    new URL(baseUrl);
  } catch {
    throw new Error("接口地址必须是有效的 URL，例如 https://api.example.com/v1");
  }
  const response = await fetch(`${baseUrl}/models`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${apiKey.trim()}` }
  });
  if (!response.ok) throw new Error(`拉取模型失败：上游返回 HTTP ${response.status}`);
  const payload = await response.json() as { data?: unknown } | unknown[];
  const items = Array.isArray(payload) ? payload : payload.data;
  if (!Array.isArray(items)) throw new Error("拉取模型失败：返回内容不是模型列表");
  // 条目映射（含上游限额/图片输入声明提取，见 buildFetchedProviderModels）
  // 是纯函数，测试覆盖在 custom-provider.test.ts。
  const models = buildFetchedProviderModels(items);
  if (!models.length) throw new Error("拉取模型失败：上游没有返回可用模型");
  return models;
}

/** 内置服务商模型列表直连接口（pi.dev 远程目录不可达时的兜底）。 */
interface BuiltinModelsEndpoint {
  url: string;
  /** 认证方式：Bearer 头 / x-api-key 头 / URL query 参数 / 无需认证。 */
  auth: "bearer" | "x-api-key" | "query" | "none";
  keyParam?: string;
  headers?: Record<string, string>;
}

const BUILTIN_MODELS_ENDPOINTS: Readonly<Record<string, BuiltinModelsEndpoint>> = {
  openai: { url: "https://api.openai.com/v1/models", auth: "bearer" },
  anthropic: { url: "https://api.anthropic.com/v1/models", auth: "x-api-key", headers: { "anthropic-version": "2023-06-01" } },
  deepseek: { url: "https://api.deepseek.com/models", auth: "bearer" },
  moonshotai: { url: "https://api.moonshot.ai/v1/models", auth: "bearer" },
  "moonshotai-cn": { url: "https://api.moonshot.cn/v1/models", auth: "bearer" },
  groq: { url: "https://api.groq.com/openai/v1/models", auth: "bearer" },
  mistral: { url: "https://api.mistral.ai/v1/models", auth: "bearer" },
  xai: { url: "https://api.x.ai/v1/models", auth: "bearer" },
  nvidia: { url: "https://integrate.api.nvidia.com/v1/models", auth: "bearer" },
  together: { url: "https://api.together.ai/v1/models", auth: "bearer" },
  cerebras: { url: "https://api.cerebras.ai/v1/models", auth: "bearer" },
  fireworks: { url: "https://api.fireworks.ai/inference/v1/models", auth: "bearer" },
  huggingface: { url: "https://router.huggingface.co/v1/models", auth: "bearer" },
  "qwen-token-plan": { url: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/models", auth: "bearer" },
  "qwen-token-plan-cn": { url: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models", auth: "bearer" },
  xiaomi: { url: "https://api.xiaomimimo.com/v1/models", auth: "bearer" },
  "xiaomi-token-plan-cn": { url: "https://token-plan-cn.xiaomimimo.com/v1/models", auth: "bearer" },
  "xiaomi-token-plan-ams": { url: "https://token-plan-ams.xiaomimimo.com/v1/models", auth: "bearer" },
  "xiaomi-token-plan-sgp": { url: "https://token-plan-sgp.xiaomimimo.com/v1/models", auth: "bearer" },
  google: { url: "https://generativelanguage.googleapis.com/v1beta/models", auth: "query", keyParam: "key" },
  openrouter: { url: "https://openrouter.ai/api/v1/models", auth: "none" },
  // —— 以下为 SDK 内置静态模型表渠道：官方均提供 OpenAI 兼容 /models 列表接口，
  // 点“拉取最新模型”只能通过这里直连获取最新目录 ——
  "opencode-go": { url: "https://opencode.ai/zen/go/v1/models", auth: "none" },
  opencode: { url: "https://opencode.ai/zen/v1/models", auth: "none" },
  "zai-coding-cn": { url: "https://open.bigmodel.cn/api/coding/paas/v4/models", auth: "bearer" },
  minimax: { url: "https://api.minimax.io/v1/models", auth: "bearer" },
  "minimax-cn": { url: "https://api.minimaxi.com/v1/models", auth: "bearer" }
};

/** 解析服务商已保存/环境提供的 API Key（供直连拉取使用）。 */
async function resolveProviderApiKey(runtime: ModelRuntime, providerId: string): Promise<string> {
  try {
    const auth = await runtime.getAuth(providerId);
    const key = (auth?.auth as { apiKey?: unknown } | undefined)?.apiKey;
    return typeof key === "string" && key.trim() ? key.trim() : "";
  } catch {
    return "";
  }
}

/** 直连内置服务商的模型列表接口（15 秒超时），返回 id/name。 */
async function fetchBuiltinProviderModels(providerId: string, apiKey: string): Promise<{ id: string; name: string }[]> {
  const endpoint = BUILTIN_MODELS_ENDPOINTS[providerId];
  if (!endpoint) throw new Error(`暂不支持直连拉取 ${providerId} 的模型列表`);
  const url = new URL(endpoint.url);
  const headers: Record<string, string> = { Accept: "application/json", ...endpoint.headers };
  switch (endpoint.auth) {
    case "bearer":
      if (!apiKey) throw new Error("需要 API 密钥才能拉取模型列表");
      headers.Authorization = `Bearer ${apiKey}`;
      break;
    case "x-api-key":
      if (!apiKey) throw new Error("需要 API 密钥才能拉取模型列表");
      headers["x-api-key"] = apiKey;
      break;
    case "query":
      if (!apiKey) throw new Error("需要 API 密钥才能拉取模型列表");
      url.searchParams.set(endpoint.keyParam ?? "key", apiKey);
      break;
    case "none":
      break;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) throw new Error(`服务商模型接口返回 HTTP ${response.status}`);
    const payload = await response.json() as { data?: unknown; models?: unknown } | unknown[];
    const items = Array.isArray(payload)
      ? payload
      : Array.isArray((payload as { data?: unknown }).data)
        ? (payload as { data: unknown[] }).data
        : Array.isArray((payload as { models?: unknown }).models)
          ? (payload as { models: unknown[] }).models
          : undefined;
    if (!items) throw new Error("服务商返回内容不是模型列表");
    const models = items
      .map((item) => {
        if (!item || typeof item !== "object") return undefined;
        const record = item as { id?: unknown; name?: unknown; display_name?: unknown; displayName?: unknown };
        let id = typeof record.id === "string" && record.id.trim() ? record.id.trim() : "";
        if (!id) {
          // Google 的列表项 name 形如 "models/gemini-2.5-pro"。
          const name = typeof record.name === "string" ? record.name : "";
          if (name.startsWith("models/")) id = name.slice("models/".length);
        }
        if (!id) return undefined;
        const display = record.display_name ?? record.displayName ?? record.name;
        return { id, name: typeof display === "string" && display.trim() ? display.trim() : id };
      })
      .filter((model): model is { id: string; name: string } => Boolean(model));
    if (!models.length) throw new Error("服务商没有返回可用模型");
    return [...new Map(models.map((model) => [model.id, model])).values()].sort((left, right) => left!.id.localeCompare(right!.id));
  } finally {
    clearTimeout(timer);
  }
}

/** 把直连拉取的模型写入 SDK 的 models-store 覆盖层（与远程目录同格式）。 */
async function writeRemoteCatalogOverlay(providerId: string, models: unknown[]): Promise<void> {
  const storePath = join(getAgentDir(), "models-store.json");
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(await readFile(storePath, "utf8")) as Record<string, unknown>;
  } catch {
    // 文件不存在或损坏：从空对象开始。
  }
  current[providerId] = {
    models,
    checkedAt: Date.now(),
    // 时间戳取当前时间，保证 SDK 的 lastModified 门控（> 本地目录生成时间）放行。
    lastModified: Date.now(),
    etag: undefined,
    // 来源标记（拉取目录）：syncBuiltinProviderOverlays 据此区分设置覆盖残留，
    // 无覆盖时不会误删本次拉取结果（审查 P1-1）。
    _overlaySource: "pull"
  };
  await writeFile(storePath, JSON.stringify(current, null, 2), "utf8");
}

/** 兜底：pi.dev 远程目录不可用时，直连服务商接口并注入 SDK 目录覆盖层。 */
async function refreshBuiltinModelsFallback(providerId: string): Promise<void> {
  const runtime = modelRuntime;
  if (!runtime) return;
  try {
    const apiKey = await resolveProviderApiKey(runtime, providerId);
    const fetched = await fetchBuiltinProviderModels(providerId, apiKey);
    const baseline = runtime.getModels(providerId);
    const baselineById = new Map(baseline.map((model) => [model.id, model]));
    const template = baseline[0];
    // 已知模型保留本地完整元数据（api/baseUrl/价格/输入类型等），新模型克隆
    // 模板元数据，只覆盖 id/name，避免覆盖层丢失流式所需字段。注意不覆盖
    // 已知模型的显示名——不少官方 /models 列表项只有 id 没有 name（如
    // opencode/minimax），若强行覆盖会把内置的 “MiniMax-M3” 退化成
    // “minimax-m3”。
    const overlay = fetched.map((model) => {
      const base = baselineById.get(model.id);
      if (base) return base;
      if (template) return { ...template, id: model.id, name: model.name };
      return { id: model.id, name: model.name, provider: providerId };
    });
    await writeRemoteCatalogOverlay(providerId, overlay);
    // 重新加载覆盖层（allowNetwork:false 只应用已持久化的目录，不再访问网络）。
    await runtime.refresh({ allowNetwork: false, force: true });
    // 拉取后重新叠加设置里的接口地址/API 模式覆盖（拉取结果保留，覆盖只改字段）。
    await syncBuiltinProviderOverlays();
    post({ type: "models-refreshed", providerId });
  } catch (error) {
    post({ type: "models-refresh-error", providerId, message: `拉取模型列表失败：${errorText(error)}` });
  }
}

let sessionsRefreshInFlight: Promise<void> | undefined;
let sessionsRefreshQueued = false;

/**
 * 单飞 + 合并：同一时刻只跑一轮磁盘扫描；进行中再来请求只记一个「还要再跑
 * 一轮」标记。agentIds 指定时只重建这些助手的条目，其余助手的列表保持原样
 * （新建会话/回合结束/重命名等日常路径只脏刷新对应 agent）。
 */
function refreshSessions(agentIds?: readonly string[]): Promise<void> {
  if (sessionsRefreshInFlight) {
    sessionsRefreshQueued = true;
    return sessionsRefreshInFlight;
  }
  const run = performSessionsRefresh(agentIds).then(
    (value) => {
      finishSessionsRefresh();
      return value;
    },
    (error: unknown) => {
      finishSessionsRefresh();
      throw error;
    }
  );
  sessionsRefreshInFlight = run;
  return run;
}

function finishSessionsRefresh(): void {
  sessionsRefreshInFlight = undefined;
  if (!sessionsRefreshQueued) return;
  sessionsRefreshQueued = false;
  // 排队的那一轮没人 await：自带错误兜底与状态推送（重复 emit 是幂等的）。
  void refreshSessions().then(() => emitState()).catch((error) => {
    post({ type: "log", level: "warn", message: `刷新会话列表失败：${errorText(error)}` });
  });
}

/** 会话路径 → 所属助手 id（chatanytime-sessions/<agentId>/<workspaceHash>/<file>）。 */
function agentIdFromSessionPath(path: string): string | undefined {
  const root = join(getAgentDir(), "chatanytime-sessions");
  const relative = relativePath(root, resolve(path));
  if (!relative || relative.startsWith("..") || isAbsolute(relative)) return undefined;
  const segment = relative.split(/[\\/]/u)[0];
  return segment && segment !== "delegations" ? segment : undefined;
}

/**
 * 启动首屏水合：只读持久化索引到内存（不扫盘）。让侧栏在冷启动第一帧就有
 * 内容，随后后台 refreshSessions() 做一次全量 mtime/size 校验。索引里的路径
 * 天然带 agentId 目录，跨助手归属可直接解析。
 */
function hydrateSessionsFromIndex(): void {
  const cache = sessionSummaryCacheFor();
  const pinnedPaths = settings?.pinnedSessionPaths ?? [];
  const archivedPaths = settings?.archivedSessionPaths ?? [];
  const items: SessionSummary[] = [];
  for (const entry of cache.values()) {
    const summary = entry.summary;
    if (!summary) continue;
    const agentId = agentIdFromSessionPath(summary.path);
    if (!agentId) continue;
    const runStatus = liveSessions.get(summary.id)?.runStatus;
    items.push({
      id: summary.id,
      path: summary.path,
      workspace: summary.cwd || "未知工作区",
      agentId,
      // 与 session-catalog 同一份标题口径：首帧索引水合也不能把斜杠调用的
      // marker 原文当标题（否则侧栏会在刷新完成前短暂闪出 `<!-- … -->`）。
      title: displaySessionTitle(summary.name, summary.firstMessage) ?? "新会话",
      modifiedAt: summary.modified.getTime(),
      messageCount: summary.messageCount,
      ...(summary.origin ? { origin: summary.origin } : {}),
      pinned: isSessionPinned(pinnedPaths, summary.path) || undefined,
      archived: isSessionArchived(archivedPaths, summary.path) || undefined,
      ...(runStatus ? { runStatus } : {})
    });
  }
  if (items.length === 0) return;
  currentSessions = sortSessionSummaries(items);
  // 「已完成」标记是持久化记录，不是磁盘摘要的一部分：首帧就必须贴上，
  // 否则要等第一次全量刷新完成后顶部才出现分区（2026-11-13）。
  currentSessions = applyRecentCompletions(currentSessions, recentCompletions);
  sessionsLoaded = true;
}

async function performSessionsRefresh(agentIds?: readonly string[]): Promise<void> {
  // 最近工作区的目录存在性随列表刷新重查：空目录被删/移动后徽标与新建禁用
  // 能在一个刷新周期内出现，而不必等重启。
  annotateRecentWorkspaces();
  const previousSessions = currentSessions;
  const scopes = await allSessionScopes();
  const targetScopes = agentIds && agentIds.length > 0
    ? scopes.filter((scope) => agentIds.includes(scope.agentId))
    : scopes;
  if (targetScopes.length === 0 && scopes.length === 0) {
    currentSessions = [];
    sessionsLoaded = true;
    return;
  }
  // 内存里已有的会话是权威且零 I/O：当前回合正在写的那个文件连读都不需要。
  const liveSummaries = [...liveSessions.values()].flatMap((record) => {
    const manager = record.session.sessionManager;
    const path = manager.getSessionFile();
    if (!path) return [];
    return [summarizeLiveSession({
      path,
      id: manager.getSessionId(),
      cwd: manager.getCwd() || record.workspace,
      entries: manager.getEntries(),
      fallbackTime: record.activatedAt
    })];
  });
  const items = await summarizeAllSessions(targetScopes, {
    cache: sessionSummaryCacheFor(),
    liveSummaries,
    pinnedPaths: settings?.pinnedSessionPaths ?? [],
    archivedPaths: settings?.archivedSessionPaths ?? [],
    workspaceExistsCache,
    // 扫描真的读了正文时把 manager 交出来：下一次打开同一会话零解析。
    onManagerParsed: rememberScannedSessionManager
  });
  scheduleSessionIndexSave();
  const targetKeys = new Set(targetScopes.map((scope) => scope.agentId));
  const kept = agentIds && agentIds.length > 0
    ? currentSessions.filter((item) => !targetKeys.has(item.agentId))
    : [];
  currentSessions = sortSessionSummaries([...kept, ...items]);
  sessionsLoaded = true;
  const liveForkById = new Map(
    liveSummaries.flatMap((summary) => summary.fork ? [[summary.id, summary.fork] as const] : [])
  );
  const liveSeeds: LiveSessionSeed[] = [...liveSessions.values()].map((record) => {
    const fork = liveForkById.get(record.session.sessionId);
    return {
      sessionId: record.session.sessionId,
      path: record.session.sessionManager.getSessionFile(),
      workspace: record.workspace,
      agentId: record.agent.id,
      activatedAt: record.activatedAt,
      title: record.session.sessionManager.getSessionName(),
      ...(record.origin ? { origin: record.origin } : {}),
      ...(fork ? { fork } : {}),
      runStatus: record.runStatus
    };
  });
  // 会话文件直到首条 assistant 消息才落盘（Pi _persist 的 hasAssistant 门槛），
  // 新建的空会话只存在于 liveSessions——全量重建若不回填，会把刚建的新话题
  // 从侧边栏抹掉。现在列表跨助手，回填不再按 listAgentId 过滤。
  currentSessions = backfillUnpersistedSessions(currentSessions, previousSessions, liveSeeds);
  // 磁盘摘要不带 runStatus（纯运行时状态）：已落盘会话的「执行中」/绿红点必须
  // 由内存记录覆盖回来，否则回合开始/每条 assistant 消息后的防抖刷新会把圆点
  // 抹掉（回填只管未落盘行，压不住这条）。
  currentSessions = overlayLiveRunStatus(currentSessions, liveSeeds);
  // 全量重扫会重建每一条摘要（completedAt/completedOutcome 不是磁盘字段）：重新贴上。
  currentSessions = applyRecentCompletions(currentSessions, recentCompletions);
  scheduleLiveEmit(true);
}

function sessionReadyStatus(hasModel: boolean, usedFallback: boolean): string {
  if (usedFallback) return "已自动切换到可用模型";
  if (hasModel) return "就绪";
  return "请先配置模型";
}

/**
 * 激活记录是否还是「未开始」的空话题（口径见 session-scope 的 isUnstartedSession）。
 * 会话文件存在性读失败时按「已落定」处理：宁可按旧路径打开历史会话，也不把
 * 一个已经有内容的会话重建掉。
 */
function isUnstartedRecord(record: SessionRuntimeRecord): boolean {
  const sessionFile = record.session.sessionManager.getSessionFile();
  let sessionFileExists = false;
  if (sessionFile) {
    try {
      sessionFileExists = existsSync(sessionFile);
    } catch {
      sessionFileExists = true;
    }
  }
  return isUnstartedSession({
    busy: runActive(record),
    messageCount: record.session.state.messages.length,
    steeringCount: record.session.getSteeringMessages().length,
    followUpCount: record.session.getFollowUpMessages().length,
    sessionFileExists
  });
}

/**
 * Build a session and make it the active one. The previously active session is
 * parked, not disposed: it keeps running in the background and can be
 * reactivated later. When the resolved session is already live:
 * - implicit resolution (continueRecent, i.e. no explicit sessionManager) with
 *   `reactivate: true` reactivates the existing record instead of double-
 *   opening the JSONL — this is what lets a parked/running session survive an
 *   agent switch away and back, or a workspace reopen;
 * - otherwise (explicit sessionManager, or agent.save's config-apply rebuild)
 *   the record is rebuilt over the same history.
 */
async function createSession(sessionManager?: SessionManager, options: { reactivate?: boolean; skipActivate?: boolean; modelOverride?: { provider: string; id: string }; accessModeOverride?: AccessMode; unattended?: boolean; noGenerationGuard?: boolean; agentOverride?: AgentProfile; workspaceOverride?: string; inheritComputerMode?: boolean; inheritTeamMode?: boolean; sessionOrigin?: SessionOrigin; im?: { approvalTimeoutMs?: number; sessionKey?: string }; personalMode?: boolean; permissionTimeoutMs?: number; dispatchPermission?: ExecutionPrincipal["dispatch"]; onWorkerReport?: SessionRuntimeRecord["onWorkerReport"]; suppressHookNotify?: string; isCancelled?: () => boolean; onAbandoned?: (stage: "prepared" | "built") => void } = {}): Promise<void> {
  if (!modelRuntime || options.isCancelled?.()) return;
  // noGenerationGuard（后台自动化会话）：不参与全局代际竞争，避免与用户
  // 的新建/切会话管线互相作废（reviewer P1-2）；它捕获自己的 record 上下文。
  const generation = options.noGenerationGuard ? sessionGeneration : ++sessionGeneration;
  // 可中断的前台冷开（2026-11-18 P0 第二批）：新增的**让出点**只对带
  // `isCancelled` 的调用启用，后台/自动化会话的调度语义保持原样。
  const cancellation = options.isCancelled;
  const isAbandoned = (): boolean => (!options.noGenerationGuard && generation !== sessionGeneration) || cancellation?.() === true;
  /**
   * 阶段边界检查：已作废就返回 true；可取消路径先让出一次事件循环，让连续
   * 点击产生的新意图（以及真正的取消）有机会在下一个昂贵段之前到达。
   */
  const abandonCheckpoint = async (): Promise<boolean> => {
    if (isAbandoned()) return true;
    if (!cancellation) return false;
    await yieldToEventLoop();
    return isAbandoned();
  };
  // 未提交会话的资源回收（后进先出）。**不走 disposeRecord**：这时 record 还没
  // 进 liveSessions，那条路会发出不该发生的生命周期事件（session_end 钩子、
  // 侧栏帧），甚至误删同 id 的有效记录。
  const teardown: Array<() => void> = [];
  let sdkSessionCreated = false;
  const discardUncommitted = (session?: AgentSession): void => {
    for (const step of teardown.splice(0).reverse()) {
      try {
        step();
      } catch {
        // 回收是 best-effort：它自己的异常不能反过来影响管线。
      }
    }
    try {
      session?.dispose();
    } catch {
      // 同上。
    }
    // 通知调用方按阶段善后（`prepared` = 还没进 SDK，manager 可以安全回缓存）。
    try {
      options.onAbandoned?.(sdkSessionCreated ? "built" : "prepared");
    } catch {
      // 善后回调的异常不能反过来影响管线。
    }
  };
  // 首屏列表刷新可能在本函数里启动（见下方 sessionsPromise）；提前声明，让
  // 早期的阶段检查点也能在有返回前把它 await 掉，避免浮空 promise。
  let sessionsPromise: Promise<void> | undefined;
  // Drop any pending throttled emit so a stale streaming flush from the
  // previous session cannot fire against the freshly reset state below.
  if (pendingFlushTimer) {
    clearTimeout(pendingFlushTimer);
    pendingFlushTimer = undefined;
    hasPendingFlush = false;
  }

  // agentOverride（跨角色自动化会话）：record 全链路按任务归属角色构建——系统提示、
  // 记忆库、技能开关、审计/checkpoint 目录、会话目录全部跟随任务 agent，而非当前激活角色。
  const recordAgent = options.agentOverride ?? (currentAgent?.archived ? activeAgent() : currentAgent);
  if (!recordAgent) return;
  // workspaceOverride（会话绑定任务冷恢复）：按目标会话自己的工作区构建，不依赖
  // 全局 workspace 镜像；缺省仍走当前工作区，普通新建/打开路径行为不变。
  const recordWorkspace = options.workspaceOverride ? resolve(options.workspaceOverride) : workspace;
  if (!recordWorkspace) return;
  // 本会话自己的项目资源（skills/commands/subagents/hooks）：按 recordWorkspace 读取，
  // 不读当前激活工作区；agent 维开关在取用处叠加，不进入这份缓存。
  const resources = workspaceResources.load(recordWorkspace);
  const activeSessionManager = sessionManager ?? SessionManager.continueRecent(recordWorkspace, agentWorkspaceSessionDir(getAgentDir(), recordAgent.id, recordWorkspace));
  const existing = liveSessions.get(activeSessionManager.getSessionId());
  if (existing && !sessionManager && options.reactivate) {
    activate(existing);
    void refreshSessions().then(() => emitState()).catch((error) => {
      post({ type: "log", level: "warn", message: `刷新会话列表失败：${errorText(error)}` });
    });
    emitState();
    return;
  }
  // 自动化后台会话：把来源写进会话文件的 custom entry（Pi 保证不参与 LLM 上下文）。
  // 首次落盘会随 fileEntries 一起写入；写失败只记 warn，不影响任务运行。
  if (options.sessionOrigin && !existing) {
    try {
      activeSessionManager.appendCustomEntry(AUTOMATION_SESSION_ORIGIN_CUSTOM_TYPE, options.sessionOrigin);
    } catch (error) {
      void post({ type: "log", level: "warn", message: `写入会话来源失败：${errorText(error)}` });
    }
  }
  // 同 id 重建（空话题换角色、agent.save 应用配置）会复用同一渲染绑定：dispose
  // 会把会话从 renderedSessions/pendingWatchSessions 里摘掉，而渲染端的 watch
  // 注册是粘性的（sessionId 未变不会重发），不恢复会让分屏的该格在后台冻结。
  const rebuildPaneBinding = existing
    ? { rendered: renderedSessions.has(existing.session.sessionId), pending: pendingWatchSessions.has(existing.session.sessionId) }
    : undefined;
  if (existing) disposeRecord(existing, { keepBrowserTab: true, cacheForReopen: false });

  const settingsManager = withCacheWarmingOff(SettingsManager.create(recordWorkspace, getAgentDir()), {
    compaction: () => settings?.compaction
  });
  // Pi's own discovery is fully disabled: no extensions, no skills, no themes,
  // no ambient context files. The app injects its own system prompt, skills,
  // AGENTS.md instructions, MCP/subagent/todo tools explicitly (built in later
  // phases). Only app-owned inline extensions remain: the permission hook and
  // the tool audit logger.
  const sessionHolder: { session: AgentSession | undefined } = { session: undefined };
  let recordBox: SessionRuntimeRecord | undefined;
  // MCP 工具集变化通知（Pi 内置 MCP 扩展的 registerTool/setActiveTools 公开调用）。
  // 用微任务合并同一批注册：一个服务器连接完成会连续注册 N 个工具，逐个推帧
  // 没有意义。消费时校验 record 仍在 liveSessions 且是同一实例——销毁后的晚到
  // 通知不得复活旧会话、不得推旧帧。record 尚未建立时的通知由创建末尾的首次
  // 显式 refreshContextBreakdown 兜住（连接本身也是异步的）。
  let toolSetRefreshScheduled = false;
  const scheduleToolSetRefresh = (): void => {
    if (toolSetRefreshScheduled) return;
    toolSetRefreshScheduled = true;
    queueMicrotask(() => {
      toolSetRefreshScheduled = false;
      const record = recordBox;
      if (!record || liveSessions.get(record.session.sessionId) !== record) return;
      try {
        applyToolSetChange(record);
      } catch (error) {
        // 会话已拆除时 setActiveToolsByName 会抛（扩展上下文失效）；其余异常
        // 同样不阻断会话，但必须留痕——否则工具估算静默冻结无人知晓。
        post({ type: "log", level: "warn", message: `MCP 工具集变更后重算失败：${errorText(error)}` });
      }
    });
  };
  // 权限确认超时（IM 会话）：读 recordBox 而不是构造时快照——会话可能在创建后
  // 才被 IM 绑定（用户在桌面打开同一会话），快照会让后来挂上的超时永远不生效。
  const permissionDeps = permissionDepsFor(
    sessionHolder,
    recordWorkspace,
    recordAgent,
    () => recordBox?.accessModeOverride ?? options.accessModeOverride ?? accessMode,
    () => recordBox?.im?.approvalTimeoutMs ?? options.permissionTimeoutMs,
    () => recordBox?.dispatchPermission ?? options.dispatchPermission
  );
  // 长期记忆（双库，2026-11-09 GitHub issue #2 配套）：助手库（用户偏好/协作纪律，跟人走）
  // + 工作区项目库（<workspace>/.pidesktop/memory/，跟项目走——任意被派到该工作区
  // 的助手都能接续，总控分发场景的前提）。治理块与索引快照在此一次性冻结、整个
  // 会话字节不变（dsh 缓存纪律：系统提示词只含会话级常量，后续记忆变化全部经
  // memory_* 工具调用出现在对话尾部）。enabled 开关从下一个会话起改变注入；
  // 工具 execute 则按实时开关判断。项目库按 recordWorkspace 解析：跨工作区自动化/
  // 总控派发的子会话带 workspaceOverride，天然拿到目标工作区的项目记忆（#2 核心诉求）。
  const recordGroupMatch = options.personalMode ? undefined : resolveWorkspaceGroupContext(recordWorkspace);
  if (options.personalMode) {
    maybeMigrateLegacyPersonalHomeMemory(recordAgent.id);
  }
  const recordMemoryStore = agentMemoryStoreFor(recordAgent.id);
  const recordWorkspaceMemoryStore = (options.personalMode || recordGroupMatch?.isGroupHome) ? undefined : workspaceMemoryStoreFor(recordWorkspace);
  const recordGroupMemoryStore = recordGroupMatch
    ? groupMemoryStoreFor(recordGroupMatch.group.id, recordGroupMatch.group.name)
    : undefined;
  const groupContextBlock = recordGroupMatch
    ? buildGroupContextPromptBlock({
        group: recordGroupMatch.group,
        workspace: recordWorkspace,
        isGroupHome: recordGroupMatch.isGroupHome
      })
    : undefined;
  const projectSnapshotBudget = recordGroupMemoryStore ? MEMORY_SNAPSHOT_GROUPED_PROJECT_CHARS : MEMORY_SNAPSHOT_PROJECT_CHARS;
  const groupSnapshotBudget = recordGroupMatch?.isGroupHome ? MEMORY_SNAPSHOT_GROUP_HOME_CHARS : MEMORY_SNAPSHOT_GROUP_CHARS;
  const workerUserPrefsMarkdown = (!options.personalMode && options.dispatchPermission)
    ? personalUserPrefsForWorker(recordAgent.id)
    : undefined;
  const memoryPromptBlock = settings?.memory?.enabled === false
    ? undefined
    : [
        runtimeMemoryTools.buildMemorySystemPromptBlock(
          options.personalMode
            ? { personalMode: true }
            : recordGroupMatch
              ? { hasGroup: true, groupName: recordGroupMatch.group.name, isGroupHome: recordGroupMatch.isGroupHome }
              : undefined
        ),
        runtimeMemoryTools.buildMultiMemorySnapshotBlock({
          projectMarkdown: recordWorkspaceMemoryStore?.snapshotMarkdown(projectSnapshotBudget),
          groupMarkdown: recordGroupMemoryStore?.snapshotMarkdown(groupSnapshotBudget),
          groupName: recordGroupMatch?.group.name,
          agentMarkdown: recordMemoryStore.snapshotMarkdown(MEMORY_SNAPSHOT_AGENT_CHARS),
          ...(workerUserPrefsMarkdown ? { userPrefsMarkdown: workerUserPrefsMarkdown } : {})
        })
      ].filter(Boolean).join("\n\n");
  // 钩子依赖在会话创建时建一次：既给 pidesktop-hooks 扩展，也给 todo 的验收命令做
  // block 规则评估——验收命令由 todo_write 内部执行、不是真的 bash 工具调用，但用户
  // 配的 deny 规则（`rm -rf` 之类）必须同样生效，否则就多出一条绕开钩子的 shell 通路。
  const recordHooksDeps = hooksDepsFor({
    workspace: () => recordWorkspace,
    agentName: () => recordAgent.name,
    sessionId: () => sessionHolder.session?.sessionId ?? activeSessionManager.getSessionId(),
    sessionTitle: () => {
      const sessionId = sessionHolder.session?.sessionId ?? activeSessionManager.getSessionId();
      return hookSessionTitle(sessionId, () => recordBox?.session.sessionManager.getSessionName());
    },
    suppressNotify: (context) => {
      if (webhookTriageSessionIds.has(context.sessionId)) {
        return "Webhook 静默分诊会话，已抑制桌面通知";
      }
      if (recordBox?.hookNotifySuppressedReason) {
        return recordBox.hookNotifySuppressedReason;
      }
      // 总控主线本轮派发了会向自己回调的后台任务时，这轮仅是「已派单」中间态，
      // 真正完成通知留到后台任务回报总控汇总后统一发一次，避免连续重复弹窗。
      if (context.event === "agent_end" && !context.isError && recordBox?.personalMode && recordBox.personalDispatchedInTurn) {
        return "总控已派发后台任务，待汇总结果后再通知";
      }
      return undefined;
    }
  });
  // IM 会话（飞书等）不注入 Div 气泡：飞书卡片正文是受限 markdown，不渲染 HTML——
  // 模型照着气泡规范写一页 <assistant_html><div>…，手机端看到的就是满屏标签与 CSS
  // 全文。桌面端同绑的会话（先在桌面创建、后被 IM 绑上，系统提示词里早 Bake 了规范）
  // 由 im-gateway 的 toImMarkdown 兜底压平。纯 IM 会话始终关 Div；Personal 共享主线按
  // 回合来源解耦（仅外部 IM 触发回合 imTurnActive 强关 Div，桌面回合仍尊重 personal.divMode）。
  const divModeForSession = (): DivBubbleMode => (
    (recordBox?.personalMode ?? options.personalMode)
      ? (recordBox?.im?.imTurnActive ? "off" : recordAgent.divMode)
      : (recordBox?.im || options.im ? "off" : recordAgent.divMode)
  );
  const resourceLoader = new DefaultResourceLoader({
    cwd: recordWorkspace,
    agentDir: getAgentDir(),
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      ...(options.personalMode ? [] : [
      // MCP 桥接扩展（app 自有）：工厂期把双作用域配置逐台 registerMcpServer 注册
      // （方言翻译在 mcp-bridge/runtime-mcp）；必须排在 builtin-mcp 之前——它的
      // session_start 要读到这里的注册。控制柄经 onApi 回灌给命令层。
      createPidesktopMcpBridge({
        // 会话自己的项目配置：workspaceOverride 的后台会话/切换工作区后的 parked
        // 会话不能去读当前全局工作区的 .mcp.json。
        configPaths: () => mcpConfigPaths(recordWorkspace),
        disabledServers: () => {
          const overrides = recordAgent.toolOverrides;
          const disabled = new Set<string>();
          for (const [key, enabled] of Object.entries(overrides ?? {})) {
            if (!enabled && key.startsWith("mcp:")) disabled.add(key.slice("mcp:".length));
          }
          return disabled;
        },
        onServersChange: () => {
          rebuildMcpSummariesFromConfig();
          emitResourceCatalog();
          // 注册/注销本身会触发 Pi 的工具 API 通知；这里再兜一次（例如 unregister
          // 只改了注册集），由微任务合并，不会每个工具推一帧。
          scheduleToolSetRefresh();
        },
        onNotify: handleMcpNotify,
        onApi: (control) => {
          // 按会话持有：每个 record 自己的控制柄（见 SessionRuntimeRecord 注释）。
          // onApi 现在由 session_start 交付（bindExtensions 内触发），recordBox
          // 此时已建立；工厂期交付会被丢弃是旧实现的根因。
          if (recordBox) {
            recordBox.mcpBridgeControl = control ?? undefined;
            // 控制柄就绪才能接热重载（watchMcpConfigFiles 内部会先关旧监听）。
            if (control) watchMcpConfigFiles(recordBox);
            else recordBox.mcpConfigWatcher?.();
          }
        }
      }),
      // Pi 内置 MCP 扩展：连接/OAuth/工具注册/lazy 重连全在这层（loadConfig 恒空，
      // 服务器一律经上面的桥接注册，动态增删改 = register/unregister）。包装层把
      // 公开的 registerTool/setActiveTools 调用转成宿主通知（替代固定延时猜测）。
      createPiMcpExtensionLayer({
        openExternal: (url) => post({ type: "open-external", url }),
        onToolSetChange: scheduleToolSetRefresh
      })
      ]),
      // 子 shell 方言归一化：Windows 上 bash 工具走 Git Bash，模型写的 cmd 方言
      // `2>nul` 不是「丢弃输出」而是「写进工作区根部的 nul 文件」（每次命令都
      // 留一个）。这里在 tool_call 阶段把它换成 /dev/null / $null。排在权限门
      // 之前，权限卡展示的才是真正要执行的命令。
      createShellNormalizeExtension(),
      // 文件新鲜度守卫：排在权限门与 checkpoint 之前，已过期的 write/edit 直接拦截并要求先 read，
      // 不打扰用户弹无意义的权限确认、也不产生无效快照；同时在下次新提问尾部挂一次性编辑提醒。
      createFileFreshnessExtension({
        workspace: () => recordWorkspace,
        state: () => recordBox?.fileFreshness
      }),
      runtimePermissions.createPermissionExtension(permissionDeps, (api) => {
        // Rebound on every session creation; the captured API drives the MCP
        // (MCP hot reload moved to Pi registerMcpServer — see mcp-bridge.)
        if (recordBox) recordBox.extensionApi = api;
      }),
      // 用户钩子（第三内联扩展）：事件触发时读 hooksRules 缓存，配置增删改
      // 只需 refreshHooksConfig()，无需重建会话。命令是用户自写配置，等同
      // 终端输入，不经 agent 权限门；输出只走 stdin/通知/日志，不进提示词。
      runtimeHooks.createHooksExtension(recordHooksDeps),
      // Tool executions land in chatanytime-sessions/<agentId>/tool-audit.jsonl
      // for post-hoc debugging; write failures never affect the turn. The start
      // hook also feeds the per-session todo pace tracker (anti-batching nudge).
      createToolAudit({
        // 按闭包 recordAgent 落位（跨角色后台会话不得随全局 currentAgent 写错目录；
        // 手动切角色后的 parked 会话同理）。
        auditDir: () => join(getAgentDir(), "chatanytime-sessions", recordAgent.id),
        sessionId: () => sessionHolder.session?.sessionId ?? activeSessionManager.getSessionId(),
        warn: (message) => void post({ type: "log", level: "warn", message }),
        onToolStart: () => recordBox?.todoPace.record()
      }).extension,
      // checkpoint 快照（第五个内联扩展）：write/edit 与 bash 显式输出路径动手前
      // 把目标文件「改之前」的内容存进会话级 JSONL，供渲染端按消息一键回滚。Pi
      // 会 await tool_execution_start handler，快照完成后工具才开始执行，无竞态；
      // 路径按 record.agent.id 计算（parked 会话切助手不写错目录），best-effort。
      createCheckpointExtension({
        workspace: () => recordWorkspace,
        allowedWorkspaces: () => workspaceAllowedBoundary(recordWorkspace),
        sessionId: () => sessionHolder.session?.sessionId ?? activeSessionManager.getSessionId(),
        agentSessionRoot: () => join(getAgentDir(), "chatanytime-sessions", recordAgent.id),
        enabled: () => settings?.checkpoint?.enabled !== false,
        warn: (message) => void post({ type: "log", level: "warn", message })
      }),
      // 计划模式叙事注入（第四个内联扩展）：只改「有叙事待注入的那一次」LLM
      // 请求的消息尾部，其余请求原样放行（保前缀缓存）；叙事不进 transcript。
      runtimePlanTools.createPlanModeExtension({
        state: () => recordBox?.planState
      }),
      // 电脑控制技能联动注入（与 computerMode + 全局总闸绑定）：未开启电脑控制模式时
      // 零前缀开销；中途开启 `/computer` 后下一轮自动把解析好的 computer-use/SKILL.md
      // 路径逐字节稳定地挂到提示词尾部（排在 ui-theme / div-mode 之前，不扰动末尾顺序）。
      ...(options.personalMode
        ? []
        : [
            runtimeComputer.createComputerSkillExtension({
              active: () =>
                runtimeComputer.shouldActivateComputerTools({
                  sessionEnabled: recordBox?.computerMode.enabled ?? false,
                  globalEnabled: settings?.computer?.enabled !== false
                }),
              skill: () => {
                const loaded = workspaceResources.load(recordWorkspace);
                const found = runtimeSkills.findActiveComputerSkill(loaded.skillSummaries, recordAgent);
                return found ? { name: found.name, filePath: found.filePath, description: found.description } : undefined;
              }
            })
          ]),
      // 界面主题注入（第五个内联扩展）：Div 气泡的配色由模型自己写，模型看不到界面——
      // 每回合把「当前明暗 + 是否壁纸 + 主题色值」追到系统提示词尾部（主题不变时逐字节
      // 相同 ⇒ 前缀缓存照常命中）；divMode 为 off 时完全不注入。
      createUiThemeExtension({
        divMode: divModeForSession,
        context: () => uiThemeContext
      }),
      // Div 气泡合规重申（第六个内联扩展）：always 档每回合在系统提示词最末尾补一行
      // 「最终回复必须是一页气泡」。静态规范在 systemPromptOverride 里被技能/工具/
      // 记忆块挤到中段，长任务里会漂移（2026-11-02 用户报「开了还是都用 markdown」）。
      // 排在上一个扩展之后 ⇒ 尾部次序是「主题块 → 本轮输出格式那一行」。
      createDivModeExtension({
        divMode: divModeForSession
      }),
      // 实验分支（feat/codemode-toolsearch）最终保留：codemode（脚本编排工具，QuickJS
      // 沙箱）。上游注册即不激活，激活点在 toolNamesFor 里显式点名；缺省 mode:"on"
      // （工具保持声明，脚本额外可编排）；脚本内工具调用走同一条 tool pipeline，权限门
      // 与审计钩子照常生效（parentToolCallId 标记嵌套调用）。tool_search 与 deferred
      // 暴露本批撤回：缓存 bust 代价与模型自主搜索可靠性等上游再迭代几版（完整实现
      // 留在分支历史 5569137/2bcfe45，恢复时 cherry-pick 即可）。
      createCodemodeExtension()
    ],
    // 拼接次序有意义：Div 气泡规范排在最后（离生成点最近、零额外 token 的位置修正，
    // 配合 createDivModeExtension 的每回合尾部重申），其余块沿用原次序。
    // Personal 主线省略技能/codemode/子代理块，确保轻前缀与清晰派单边界。
    systemPromptOverride: (base) => [
      base,
      recordAgent.systemPrompt,
      ...(options.personalMode
        ? []
        : [
            buildSkillsSystemPromptBlock(
              runtimeSkills.activeSkillsFor(resources.skillSummaries, recordAgent, { includeComputerSkill: false })
            ),
            TOOL_ORCHESTRATION_PROMPT_BLOCK
          ]),
      OUTPUT_FORMAT_PROMPT_BLOCK,
      ...(options.personalMode ? [] : [buildSubagentPromptBlock(resources.subagents)]),
      groupContextBlock,
      memoryPromptBlock,
      buildDivModePrompt(divModeForSession())
    ].filter(Boolean).join("\n\n")
  });
  // 资源装配前的让出点（仅可取消路径）：新意图能在进入后续昂贵段之前被看见。
  if (await abandonCheckpoint()) {
    discardUncommitted();
    if (sessionsPromise) await sessionsPromise;
    return;
  }
  await resourceLoader.reload();
  // 装配完成、构造 SDK 会话前再检查一次：已被取代的请求不再做整套装配。
  if (await abandonCheckpoint()) {
    discardUncommitted();
    if (sessionsPromise) await sessionsPromise;
    return;
  }
  // Connect to configured MCP servers and rebuild the customTool set. Runs
  // concurrently with session manager setup since neither depends on the other.
  // Steady-state switches are served from the MCP tool cache (no network);
  // only explicit resource reloads / MCP config changes force a roundtrip.
  // MCP：服务器注册在桥接扩展的工厂里随会话装配（零网络），连接在后台异步进行。
  // 目录状态板在启动后分段补推（连接完成前后各一次），对齐迁移前「面板在会话
  // 建好后很快可见连接态」的体验。
  rebuildMcpSummariesFromConfig();
  const mcpStatusTimer = setTimeout(() => void refreshMcpCatalog(), 2500);
  const mcpStatusTimer2 = setTimeout(() => void refreshMcpCatalog(), 9000);
  mcpStatusTimer.unref?.();
  mcpStatusTimer2.unref?.();
  // 创建后立刻登记清理：即使在 createAgentSession 之前被取消或抛错，也不泄露定时器。
  const clearMcpStatusTimers = (): void => {
    clearTimeout(mcpStatusTimer);
    clearTimeout(mcpStatusTimer2);
  };
  teardown.push(clearMcpStatusTimers);
  // Todos are session-scoped: each session id gets its own store so the task
  // panel follows the opened session. The first session opened after the
  // upgrade inherits the legacy global todo file exactly once.
  const todosPath = sessionTodosPath(activeSessionManager.getSessionId(), recordAgent.id);
  migrateLegacyTodoFile(todosPath, join(getAgentDir(), "pidesktop-todos.json"));
  const recordTodoStore = createTodoStore(todosPath, refreshTodos);
  const sessionContext = activeSessionManager.buildSessionContext();
  const hasExistingMessages = sessionContext.messages.length > 0;
  // 恢复路径的模型必须在应用侧解析并套覆盖：Pi 的缺省恢复分支从注册表裸取
  // 模型，绕过 applyModelOverrides——「拉取模型」注入覆盖层的新模型只带模板
  // 克隆的限额（glm-5.3-flash 落了模板 glm-4.5 的 204800），重启后 settings
  // 修正全部丢失。注册表没有该模型或未配置鉴权时保持 undefined，沿用 Pi 恢复
  // 分支的门槛，保留其 findInitialModel 回退与 modelFallbackMessage。
  const persistedModel = hasExistingMessages && sessionContext.model
    ? modelRuntime.getModel(sessionContext.model.provider, sessionContext.model.modelId)
    : undefined;
  const restoredModel = resolveRestoredSessionModel(
    persistedModel,
    Boolean(persistedModel && modelRuntime.hasConfiguredAuth(persistedModel.provider)),
    settings?.providers
  );
  // modelOverride（自动化后台会话用）优先；其余按**会话归属角色**的 defaultModel 回落全局 settings.model
  // （不读全局 currentAgent：IM 通道的 agentId 等跨角色会话会拿错默认模型）。
  const requested = hasExistingMessages ? undefined : pickNewSessionModel(recordAgent.defaultModel, settings?.model, options.modelOverride);
  // 新会话且应用侧无默认（助手未设、全局 settings.model 未设）时，Pi 会走
  // findInitialModel 的 settings-default 分支——用它自己持久化的默认模型裸取
  // 注册表（我们每次 switchSessionModel 都会写进去），同样绕过覆盖。这里镜像
  // 该分支自行解析并套覆盖；鉴权不通过或解析不出时保持 undefined，交给 Pi 的
  // 后续兜底（首个可用模型），行为与之前一致。
  const piDefault = requested ? undefined : piPersistedDefaultModel(settingsManager);
  const piDefaultModel = piDefault ? modelRuntime.getModel(piDefault.provider, piDefault.id) : undefined;
  const requestedModel = restoredModel
    ?? (requested ? modelRuntime.getModel(requested.provider, requested.id) : undefined)
    ?? resolveRestoredSessionModel(
      piDefaultModel,
      Boolean(piDefaultModel && modelRuntime.hasConfiguredAuth(piDefaultModel.provider)),
      settings?.providers
    );
  // 服务被停用 / 模型被取消勾选时绝不静默沿用（否则会话会跑在一个任何选择入口
  // 都看不到的模型上）：落到 undefined，交给下方 Pi 兜底 + 兜底后的可见性纠正。
  const usableRequestedModel = requestedModel && isModelEnabled(requestedModel.provider, requestedModel.id, settings?.providers)
    ? requestedModel
    : undefined;
  const resolvedModel = usableRequestedModel ? applyModelOverrides(usableRequestedModel) : undefined;
  // refreshSessions re-reads every session file from disk (line-by-line), which
  // is slow with many/large sessions. It only needs to be fresh for the sidebar,
  // so on switches with a known list it runs in the background instead of
  // delaying the state emit; the follow-up emit is generation-guarded.
  const hasSessionList = sessionsLoaded && currentSessions.length > 0;
  sessionsPromise = hasSessionList ? undefined : refreshSessions();
  emitResourceCatalog();
  const sessionRecordSeed: Pick<SessionRuntimeRecord, "workspace" | "agent" | "permissionDeps" | "unattended"> = {
    workspace: recordWorkspace,
    agent: recordAgent,
    permissionDeps,
    unattended: Boolean(options.unattended)
  };
  const subagentTools = buildSubagentTools(sessionRecordSeed, activeSessionManager.getSessionId(), requested ?? selectedModel, false, () => sessionHolder.session);
  const recordTodoPace = runtimeTodoTools.createTodoPaceTracker();
  const todoVerifyContext = {
    ...sessionRecordSeed,
    shellPath: settingsManager.getShellPath() ?? undefined,
    commandPrefix: settingsManager.getShellCommandPrefix() ?? undefined,
    checkBlock: (command: string) => runtimeHooks.evaluateToolCallBlock(recordHooksDeps, "bash", { command })
  };
  const todoTools = buildTodoTools(recordTodoStore, recordTodoPace, todoVerifyContext);
  const memoryTools = runtimeMemoryTools.buildMemoryTools({
    store: recordMemoryStore,
    workspaceStore: recordWorkspaceMemoryStore,
    groupStore: recordGroupMemoryStore,
    resolveWorkspaceStore: (targetWorkspace) => {
      const clean = targetWorkspace.trim();
      if (!clean || !isAbsolute(clean)) return undefined;
      const resolvedWs = resolve(clean);
      const dbPath = workspaceMemoryDbPathFor(resolvedWs);
      try {
        if (!existsSync(resolvedWs) || !statSync(resolvedWs).isDirectory()) return undefined;
        if (!existsSync(dbPath)) return undefined;
      } catch {
        return undefined;
      }
      return workspaceMemoryStoreFor(resolvedWs);
    },
    resolveGroupStore: (groupQuery) => {
      const targetGroup = findGroupByQuery(workspaceGroups, groupQuery);
      if (!targetGroup) return undefined;
      const dbPath = workspaceGroupMemoryDbPath(getAgentDir(), targetGroup.id);
      if (!existsSync(dbPath) && !groupMemoryStores.has(targetGroup.id)) return undefined;
      return groupMemoryStoreFor(targetGroup.id, targetGroup.name);
    },
    enabled: () => settings?.memory?.enabled !== false
  });
  const historyTools = runtimeSessionHistoryTools.buildSessionHistoryTools({
    personalMode: Boolean(options.personalMode),
    currentAgentId: recordAgent.id,
    currentWorkspace: recordWorkspace,
    currentSessionId: () => recordSessionId || undefined,
    mainSessionPath: () => settings?.personal?.mainSessionPath,
    listSessions: () => currentSessions,
    listGroups: () => workspaceGroups,
    listAgents: () => (settings?.agents ?? []).map((agent) => ({ id: agent.id, name: agent.name })),
    ensureIndexSynced: (targets) => ensureSessionTextIndexSynced(targets),
    enabled: () => settings?.memory?.enabled !== false && settings?.memory?.historySearchEnabled !== false
  });
  // 计划模式：会话级状态从磁盘恢复（enabled 保留，narrate 从空开始——
  // 完整指引仅在新进入时注入，恢复的会话由 agent_start 安排短提醒）。
  const recordPlanState: runtimePlanTools.PlanModeState = {
    enabled: readPlanMode(sessionPlansPath(recordAgent.id, activeSessionManager.getSessionId())),
    narrate: undefined
  };
  // 电脑控制模式：从磁盘恢复（会话内不再变动，前缀缓存整段有效）；仅在 session.new
  // 显式继承（省下 ≈580 tokens/请求），工作区/角色切换与自动化后台会话都不带过去。
  const inheritComputerMode = !hasExistingMessages && options.inheritComputerMode === true;
  const recordComputerMode: { enabled: boolean } = {
    enabled: inheritComputerMode || readComputerMode(sessionComputerModePath(recordAgent.id, activeSessionManager.getSessionId()))
  };
  if (inheritComputerMode) {
    try {
      writeComputerMode(sessionComputerModePath(recordAgent.id, activeSessionManager.getSessionId()), true);
    } catch (error) {
      void post({ type: "log", level: "warn", message: `继承电脑控制模式状态失败：${errorText(error)}` });
    }
  }
  // 团队模式：默认关，只在 session.new 显式继承（新话题里想继续用团队时用户已经
  // 明确开过一次）；工作区/角色切换与无人值守自动化会话都不带过去。
  const inheritTeamMode = !hasExistingMessages && options.inheritTeamMode === true;
  const recordTeamMode: { enabled: boolean } = {
    enabled: inheritTeamMode || readTeamMode(sessionTeamModePath(recordAgent.id, activeSessionManager.getSessionId()))
  };
  if (inheritTeamMode) {
    try {
      writeTeamMode(sessionTeamModePath(recordAgent.id, activeSessionManager.getSessionId()), true);
    } catch (error) {
      void post({ type: "log", level: "warn", message: `继承团队模式状态失败：${errorText(error)}` });
    }
  }
  const planTools = runtimePlanTools.buildPlanTools({
    getSessionId: () => recordSessionId,
    getEnabled: () => recordBox?.planState.enabled ?? false,
    setEnabled: (enabled) => {
      if (recordBox) setPlanMode(recordBox, enabled);
    },
    enableTeamMode: () => {
      if (recordBox) setTeamMode(recordBox, true);
    },
    broker: questionBroker,
    workspace: () => recordWorkspace,
    // 批准落盘：主进程侧直接写 docs/plans/（不经过模型工具，无权限门语义）。
    savePlan: (plan) => saveApprovedPlan(recordWorkspace, plan),
    // 批准移交：闭包捕获规划会话自身的 record（不是 activeRuntime——用户可能在
    // 规划进行中把焦点切到了别的会话/格子），由编排函数在 utility 内新建前台会话。
    handoff: (input) => {
      const source = recordBox;
      if (!source) throw new Error("规划会话运行记录不可用");
      return handoffPlanToNewSession({ source, ...input });
    }
  });
  // ask_question 的挂起按会话清理（disposeRecord → broker.reset），而新会话的
  // sessionId 在 createAgentSession 之后才确定，因此以 getter 延迟读取。
  let recordSessionId = activeSessionManager.getSessionId();
  const questionTools = runtimeQuestionTool.buildQuestionTools({
    getSessionId: () => recordSessionId,
    broker: questionBroker
  });
  // recognize_images 始终注册（定义字节恒定），是否激活由会话模型是否支持
  // 图片决定（见 reconcileVisionTool / createSession 的 setActiveToolsByName）。
  // execute 闭包运行时读取全局 visionModel，vision.save 后无需重注册；待识别
  // 图片不暂存——每次调用实时扫描会话消息中当前轮的用户附图（见
  // currentTurnUserImages），传输层由包装后的 ModelRuntime 剥离图片部分。
  const visionTools = runtimeVision.buildVisionTools({
    resolve: () => {
      if (!visionModel || !modelRuntime) throw new Error("当前模型不支持图片输入，请先切换多模态模型，或在设置的模型服务中启用视觉识别");
      return { runtime: modelRuntime, model: visionModel, prompt: settings?.vision?.prompt };
    },
    pendingUserImages: () => runtimeVision.currentTurnUserImages(recordBox?.session.state.messages ?? []),
    readImageFile: (path) => readImageFile(recordWorkspace, path),
    errorText
  });
  // 浏览器自动化工具：操作经 RPC 转发到 main 进程的 CDP 控制器（复用可见
  // 预览标签页）。sessionKey 与 ask_question 同模式——createAgentSession 之后
  // 才确定 sessionId，因此 request 闭包延迟读取 recordSessionId。权限上
  // browser_navigate / write 型 browser_eval 经 toolRisk 标记 browse 风险走
  // permission gate，其余页面内操作放行；总开关 settings.browser.enabled
  // 在 execute 内实时读取（关闭时工具保留注册、返回停用提示，无需重建会话）。
  const browserTools = runtimeBrowser.buildBrowserTools({
    request: (op, signal) => requestBrowserAutomation(recordSessionId, op, Boolean(options.unattended), undefined, signal),
    enabled: () => settings?.browser?.enabled !== false,
    // 本地文件导航（file:// → 静态预览服务）需要知道记录工作区，作为挂载根。
    workspace: () => recordWorkspace || undefined,
      resolveUploadFiles: (files) => Promise.resolve(resolveWorkspaceUploadFiles(recordWorkspace, files)),
    // 把截图落盘到本记录工作区的 .pidesktop/screenshots/，返回可交给
    // recognize_images 的工作区相对路径；走 recordWorkspace 而非全局
    // workspace，parked 背景会话仍写自己的目录。
    saveScreenshot: (data, mimeType) => saveBrowserScreenshot(recordWorkspace, data, mimeType)
  });
  // SSH 远程终端工具：操作经 RPC 转发到 main 进程的连接管理器（人工与 AI
  // 共享同一 shell 流，命令实时回显在用户终端 tab——主进程 reveal 揭示）。
  // 权限上 ssh_connect/exec/write/close 标记 ssh 风险走 permission gate
  //（read-only 拒、workspace 问、full 放）；总开关 settings.ssh.enabled 在
  // execute 内实时读取，工具常驻激活（browser 同款策略，不重建会话）。
  const sshTools = runtimeSsh.buildSshTools({
    request: (request, timeoutMs) => requestSshAutomation(recordSessionId, request, timeoutMs),
    enabled: () => settings?.ssh?.enabled !== false,
    // AI 输密码的口子（缺省关）：实时读，与 enabled 同一口径（不重建会话）。
    allowPassword: () => settings?.ssh?.allowAiPassword === true,
    // AI 上传本地文件锁在工作区内（与 browser_upload 同口径）；下载落到本记录
    // 工作区的 .pidesktop/downloads/（与浏览器下载同一落点，便于模型统一 ls 找产物）。
    // 走 recordWorkspace 而非全局 workspace：parked 背景会话仍写自己的目录。
    resolveUploadFile: (relativePath) => resolveWorkspaceUploadFiles(recordWorkspace, [relativePath])[0]!,
    downloadDir: () => downloadDirFor(recordWorkspace),
    relativeDownloadPath: (absolutePath) => workspaceRelativeAttachment(recordWorkspace, absolutePath)
  });
  // 自动化定时任务工具（每会话注册，绑定本记录所属 Agent 的 store）。
  // 会话信息用 getter 延迟读取：创建工具时会话可能尚未落盘（getSessionFile 为空），
  // 真正调用 automation_create 时再取当前路径/标题即可。
  const automationSessionInfo: AutomationSessionInfo = {
    id: activeSessionManager.getSessionId(),
    get path() { return activeSessionManager.getSessionFile(); },
    get title() { return currentSessions.find((item) => item.id === activeSessionManager.getSessionId())?.title; },
    workspace: recordWorkspace
  };
  const automationTools = buildAutomationTools(automationToolContextFor(recordAgent.id, automationSessionInfo, {
    personalMode: options.personalMode === true,
    unattended: options.unattended === true,
    hasWorkerReport: Boolean(options.onWorkerReport),
    imSessionKey: () => recordBox?.im?.sessionKey
  }));
  const personalTools = runtimePersonal.buildPersonalTools(
    personalToolContextFor(recordAgent.id, automationSessionInfo, () => recordBox?.im?.sessionKey)
  );
  const personalQuickReadTools: ToolDefinition[] = options.personalMode
    ? [runtimePersonal.buildPersonalQuickReadTool({ allowedRoots: () => personalQuickReadAllowedRoots() })]
    : [];
  const workerReportTools: ToolDefinition[] = options.onWorkerReport
    ? [runtimePersonal.buildPersonalWorkerReportTool((payload) => recordBox?.onWorkerReport?.(payload))]
    : [];
  // 电脑控制工具（原生 Windows C# .NET 4.8 desktop-helper.exe，零 Python 依赖）：
  // 5 个高语义工具（computer_apps / computer_observe / computer_act / computer_window /
  // computer_wait）+ M3-1 后台实时画中画预览 + M3-2 可选持久 JS 编排 + M3-3 Grounding VLM 坐标路由。
  const computerCodeRunner = new runtimeComputer.ComputerCodeRunner();
  const computerSharedDeps: runtimeComputer.ComputerToolDeps = {
    enabled: () => settings?.computer?.enabled !== false,
    workspace: () => recordWorkspace || undefined,
    locateHelperExe: () => runtimeComputer.locateDesktopHelperExe(),
    saveScreenshot: (data, mimeType) => saveBrowserScreenshot(recordWorkspace, data, mimeType, "computer"),
    screenLocked: () => screenLocked,
    onScreenLocked: (op) => {
      if (!recordSessionId) return;
      const imKey = recordBox?.im?.sessionKey;
      const queued = ensurePersonalLockQueue().enqueue({
        sessionId: recordSessionId,
        agentId: recordAgent.id,
        workspace: recordWorkspace,
        toolName: op,
        reason: `锁屏期间尝试调用桌面工具 ${op}`,
        ...(imKey ? { imSessionKey: imKey } : {})
      });
      if (queued.created) {
        post({ type: "log", level: "info", message: `桌面锁屏中，已将 ${recordAgent.name} 的桌面操作（${op}）挂入待解锁队列` });
        if (imKey || settings?.personal?.enabled) {
          post({
            type: "im.proactive",
            ...(imKey ? { sessionKey: imKey } : {}),
            sessionId: recordSessionId,
            title: "桌面锁屏 · 已挂起等待解锁",
            text: `本机当前处于锁屏状态，无法执行桌面操作（${op}）。已为你记入待解锁队列，电脑解锁后会自动提醒恢复。`,
            tone: "neutral"
          });
        }
      }
    },
    // 桌面共驾视觉覆盖层（main 进程 ComputerOverlayController）：目标窗口高亮边框 + 点击涟漪 + 状态胶囊
    notify: (signal) => post({ type: "computer-overlay.request", ...signal }),
    // M3-1：后台窗口实时画中画预览推流（纯本地 UI，不进模型上下文、零 Token 消耗）
    onWindowActivity: (event) => {
      if (!recordSessionId) return;
      computerPreviewCast.noteActivity({ sessionId: recordSessionId, ...event });
    },
    // M3-3：Grounding VLM 坐标路由（优先用 settings.vision，其次当前支持识图的会话模型）
    grounding: {
      enabled: () => settings?.computer?.groundingVlm === true,
      resolveModel: () => {
        if (visionModel) return visionModel;
        const current = sessionHolder.session?.model;
        return current && hasImageInput(current) ? current : undefined;
      },
      caller: () => modelRuntime
    },
    // M3-2：脚本内每一次 desktop.* 调用走与普通工具完全相同的权限门与按应用授权
    authorizeCodeTool: async (toolName, args) => {
      let settled: PermissionSettlement | undefined;
      const decision = await runtimePermissions.requestPermission(
        permissionDeps,
        toolName,
        args,
        `code-${Date.now().toString(36)}`,
        "root-agent",
        { onSettled: (s) => { settled = s; } }
      );
      if (isPermissionDenied(decision)) {
        return {
          allowed: false,
          reason: runtimePermissions.formatPermissionDenyReason(settled?.cause, permissionDeps.accessMode(), toolName)
        };
      }
      return { allowed: true };
    }
  };
  const computerTools = runtimeComputer.buildComputerTools(computerSharedDeps);
  const computerCodeTools: ToolDefinition[] = [runtimeComputer.buildComputerCodeTool(computerSharedDeps, computerCodeRunner)];
  // 作品发布工具（每会话注册，无条件激活）：把完成的成果登记到全局作品墙。
  // 发布是写入动作，权限走 write 风险轴（已加进 toolRisk 白名单）。
  const galleryTools = runtimeGallery.buildGalleryTools({
    publish: (draft) => publishGalleryApp(draft, recordWorkspace || undefined),
    list: () => visibleGalleryApps(),
    pushPanel: (input) => post({ type: "panel.push", ...input })
  });
  // Jev 快速决策通路（实验性，缺省关闭）：循环在工具层，每一步通过既有 browser RPC
  // 落到主进程的 CDP 控制器（jevObserve/jevAct/jevReset），因此不碰任何现有 browser_* 行为。
  // 文本助手从**本记录可见的已配置模型**里解析（settings.jev.textProvider/textModel），
  // 走同一个 ModelRuntime.completeSimple 通道（视觉识别同款）；apiKey 走 credentials.json
  // 下发的内存镜像，永不落进 settings。
  const jevTools = runtimeJev.buildJevTools({
    request: (op) => requestBrowserAutomation(recordSessionId, op, Boolean(options.unattended)),
    enabled: () => settings?.jev?.enabled === true,
    settings: () => settings?.jev,
    apiKey: () => apiKeys[JEV_CREDENTIAL_ID]?.trim() || undefined,
    callJev: (query) => {
      const jev = settings?.jev;
      const key = apiKeys[JEV_CREDENTIAL_ID]?.trim();
      if (!jev || !key) throw new Error("Jev 未配置（缺少接口地址或 TypeSafe API Key）");
      return runtimeJev.makeJevCaller({ baseUrl: jev.baseUrl, apiKey: key })(query);
    },
    writeFieldText: async (request) => {
      const jev = settings?.jev;
      const target = jev && modelRuntime ? modelRuntime.getModel(jev.textProvider, jev.textModel) : undefined;
      if (!target || !modelRuntime) throw new Error(`Jev 的文本助手模型不可用：${jev?.textProvider ?? ""}/${jev?.textModel ?? ""}（请在设置的模型服务里配置后重选）`);
      const result = await runtimeVision.writeFieldTextOnce(modelRuntime, target, {
        systemPrompt: runtimeJev.TEXT_VALUE_PROMPT,
        context: {
          goal: request.goal,
          field: request.action,
          page: { title: request.page.title, text: request.page.text.slice(0, 6000) },
          recent_actions: request.recentActions.slice(-6)
        }
      });
      return result.text;
    }
  });
  // 可单独终止的 shell 工具：同名 customTools 覆盖内建 bash/powershell（工厂与
  // 选项同 Pi 内部构造，schema/description 字节不变、不影响前缀缓存）。任务面板
  // 「按命令停止」经 record.shellKill 只杀该调用的进程树，会话继续本轮。
  const shellKill = runtimeShellKill.buildKillableShellTools({
    cwd: recordWorkspace,
    commandPrefix: settingsManager.getShellCommandPrefix() ?? undefined,
    shellPath: settingsManager.getShellPath() ?? undefined
  });
  // Each record owns its customTools array: Pi stores it by reference and
  // re-reads it on every tool-registry refresh, so per-record arrays let parked
  // sessions keep their tool set while the active one hot-swaps MCP tools.
  // MCP 工具不进 customTools：由 Pi 内置 MCP 扩展注册进会话工具注册表（见
  // extensionFactories 里的 builtin-mcp 与 pidesktop-mcp 桥接）。
  // 团队工具用惰性 ref：定义要在 createAgentSession 之前进 customTools，而运行时
  // 需要 Lead 的 AgentSession 才能构造（记录装配后回填）。
  const teamRef: { runtime?: TeamRuntime } = {};
  const teamTools = buildTeamTools(teamRef);
  const calendarTools = buildCalendarTodoTools({
    store: getCalendarTodoStore(),
    onChanged: emitCalendarTodos,
    isEnabled: () => recordAgent.toolOverrides?.calendar !== false
  });
  const recordCustomTools: ToolDefinition[] = [shellKill.tools[0]!, shellKill.tools[1]!, ...subagentTools, ...todoTools, ...memoryTools, ...historyTools, ...questionTools, ...planTools, ...visionTools, ...browserTools, ...sshTools, ...computerTools, ...computerCodeTools, ...automationTools, ...calendarTools, ...personalTools, ...personalQuickReadTools, ...workerReportTools, ...galleryTools, ...jevTools, ...teamTools];
  // 工具装配的最后一个同步段之后、进入 SDK 之前：过期请求在这里停下。
  if (await abandonCheckpoint()) {
    discardUncommitted();
    if (sessionsPromise) await sessionsPromise;
    return;
  }
  const result = await createAgentSession({
    cwd: recordWorkspace,
    modelRuntime,
    model: resolvedModel,
    thinkingLevel: hasExistingMessages ? undefined : (recordAgent.defaultThinkingLevel ?? settings?.thinkingLevel ?? "medium"),
    sessionManager: activeSessionManager,
    settingsManager,
    resourceLoader,
    customTools: recordCustomTools
  });
  sdkSessionCreated = true;
  const createdSession = result.session;
  let committedRecord!: SessionRuntimeRecord;
  try {
    if (await abandonCheckpoint()) {
      // 还没绑定扩展：这一阶段没有 MCP 控制柄/监听器可收，直接释放 SDK 会话。
      discardUncommitted(result.session);
      if (sessionsPromise) await sessionsPromise;
      return;
    }
    // 交给 Pi 兜底落位的模型（首个可用模型等更深的 findInitialModel 分支）同样
    // 可能命中用户修正。这里做纯元数据纠偏——不走 setModel（会追加 model_change
    // 条目、重写 Pi 默认），直接替换 state.model 引用，与 Pi 自身的
    // _refreshCurrentModelFromRegistry 同一姿势；覆盖只动 contextWindow/maxTokens/
    // input，不影响 setModel 时已按模型能力钳过的思考档位。
    if (!resolvedModel && result.session.model) {
      const corrected = applyModelOverrides(result.session.model);
      if (corrected !== result.session.model) result.session.agent.state.model = corrected;
    }
    // 兜底落位的模型也可能属于**已停用服务**（内置服务缺省停用，Pi 的 findInitialModel
    // 只看鉴权不看我们的开关）：就地切到一个真正可见的模型；一个都没有时不动模型，
    // 只如实告知（绝不崩，也不静默用一个不可见的模型继续跑）。
    if (result.session.model && !isModelEnabled(result.session.model.provider, result.session.model.id, settings?.providers)) {
      const hidden = result.session.model;
      const fallback = pickFallbackModel(modelRuntime.getModels(), settings?.providers, providerConfigured);
      if (fallback) {
        // setModel 自带思考档位钳制；此刻 record 尚未建好，不能走 switchSessionModel
        //（它要 reconcileVisionTool / refreshContextBreakdown），工具活动集在后面
        // 按 result.session.model 重新定型。
        await result.session.setModel(applyModelOverrides(fallback));
        post({ type: "log", level: "warn", message: `原模型 ${hidden.provider}/${hidden.id} 所在服务已停用或未勾选，已切换到 ${fallback.name}` });
      } else {
        post({ type: "log", level: "warn", message: `原模型 ${hidden.provider}/${hidden.id} 所在服务已停用或未勾选，且没有其它可用模型：请到设置 → 模型服务中启用服务` });
      }
    }
    const displayHistory = createSessionDisplay(activeSessionManager);
    // 早水合（分屏）：历史已由 createAgentSession 装载，而扩展绑定/工具激活/
    // activate 还要一小会儿。若该会话已被渲染端 watch（或等待 watch），先推一
    // 帧会话级快照让格子显示历史，随后的 activate/emitState 与常规推送接管。
    const earlyPaneId = result.session.sessionId;
    if (pendingWatchSessions.has(earlyPaneId) || renderedSessions.has(earlyPaneId)) {
      const earlySession = result.session;
      post({
        type: "session.state",
        snapshot: {
          sessionId: earlyPaneId,
          sessionFile: activeSessionManager.getSessionFile(),
          workspace: recordWorkspace,
          agentId: recordAgent.id,
          agentName: recordAgent.name,
          model: earlySession.model ? { provider: earlySession.model.provider, id: earlySession.model.id } : undefined,
          thinkingLevel: earlySession.thinkingLevel,
          busy: false,
          status: "",
          queuedMessages: [],
          planMode: recordPlanState.enabled,
          computerMode: recordComputerMode.enabled,
          teamMode: recordTeamMode.enabled,
          messages: displayHistory.timeline(earlySession.state.streamingMessage),
          executions: []
        }
      });
    }
    const record: SessionRuntimeRecord = {
      session: result.session,
      mcpStatusTimers: [mcpStatusTimer, mcpStatusTimer2],
      unsubscribe: () => undefined,
      workspace: recordWorkspace,
      ...(options.sessionOrigin ? { origin: options.sessionOrigin } : {}),
      ...(options.im ? { im: { ...options.im } } : {}),
      ...(options.personalMode ? { personalMode: true } : {}),
      ...(options.accessModeOverride ? { accessModeOverride: options.accessModeOverride } : {}),
      ...(options.dispatchPermission ? { dispatchPermission: options.dispatchPermission } : {}),
      ...(options.onWorkerReport ? { onWorkerReport: options.onWorkerReport } : {}),
      ...(options.suppressHookNotify ? { hookNotifySuppressedReason: options.suppressHookNotify } : {}),
      readOnlyReason: readOnlyReasonFor(recordWorkspace),
      agent: recordAgent,
      busy: false,
      status: "",
      turnTiming: undefined,
      executions: new Map(),
      artifactTracker: new WorkspaceArtifactTracker(),
      pendingArtifactProbes: new Set(),
      displayHistory,
      todoStore: recordTodoStore,
      todoPace: recordTodoPace,
      planState: recordPlanState,
      fileFreshness: createFileFreshnessState(),
      turnSkillSlugs: new Set(),
      turnPendingAutoSkills: new Map(),
      turnSkipAutoSkillDetection: false,
      computerMode: recordComputerMode,
      teamMode: recordTeamMode,
      teamTools,
      memoryStore: recordMemoryStore,
      ...(recordWorkspaceMemoryStore ? { workspaceMemoryStore: recordWorkspaceMemoryStore } : {}),
      ...(recordGroupMemoryStore ? { groupMemoryStore: recordGroupMemoryStore } : {}),
      ...(recordGroupMatch ? { groupId: recordGroupMatch.group.id, groupName: recordGroupMatch.group.name, isGroupHome: recordGroupMatch.isGroupHome } : {}),
      customTools: recordCustomTools,
      subagentTools,
      todoTools,
      memoryTools,
      historyTools,
      questionTools,
      planTools,
      extensionApi: undefined,
      permissionDeps,
      visionTools,
      browserTools,
      sshTools,
      computerTools,
      computerCodeTools,
      computerCodeRunner,
      automationTools,
      personalTools,
      personalQuickReadTools,
      workerReportTools,
      galleryTools,
      calendarTools,
      jevTools,
      jevGlobalEnabled: () => settings?.jev?.enabled === true,
      computerGlobalEnabled: () => settings?.computer?.enabled !== false,
      computerCodeModeEnabled: () => settings?.computer?.codeMode === true,
      shellKill,
      steeringImages: [],
      followUpImages: [],
      unattended: Boolean(options.unattended),
      runStatus: undefined,
      abortRequested: false,
      cacheUsage: runtimeContextUsage.scanCacheUsage(result.session.state.messages),
      // 恢复会话只回填轮步计数（时间打点不落盘，重启后从零累计）。
      speedStats: speedStats.seedSpeedStats(result.session.state.messages),
      activatedAt: Date.now()
    };
    recordBox = record;
    sessionHolder.session = result.session;
    recordSessionId = result.session.sessionId;
    // 未提交时按阶段回收：MCP 注销 → 配置监听 → 团队运行时 → 订阅 → 会话本身
    // （顺序与 disposeRecord 一致，dispose 仍最后）。
    teardown.push(() => {
      record.mcpBridgeControl?.unregisterAll();
      record.mcpConfigWatcher?.();
      record.teamRuntime?.dispose();
      record.unsubscribe();
      if (record.paneFlushTimer) {
        clearTimeout(record.paneFlushTimer);
        record.paneFlushTimer = undefined;
      }
    });
    // Activate the app-owned inline extension(s) only. The permission hook lives
    // in the permission extension factory and gates risky tool calls; no
    // third-party extension code is ever loaded.
    // uiContext + mode:"rpc"：MCP 扩展的 notify（/mcp 状态板、登录结果）与登录中的
    // input（回环不可达时的粘贴回退）经宿主上下文导出；commands 扩展在非 TUI 模式
    // 的所有交互都走这两个面（PoC 实证）。bindExtensions 的 uiContext 也让 ctx.hasUI
    // 为真——否则 /mcp login 会拒绝执行（"requires interactive mode"）。
    await result.session.bindExtensions({
      uiContext: mcpUiContext,
      mode: "rpc",
      onError: (error) => {
        post({ type: "log", level: "warn", message: `权限拦截扩展错误：${error.error}` });
      }
    });
    // Re-check after the awaits: a session switch that started mid-creation must
    // win, so a superseded pipeline drops its freshly built session instead of
    // stealing the active slot back. 这一阶段已经拿到扩展（MCP 控制柄/配置监听/
    // 定时器）：按阶段回收，MCP 注销仍先于 session.dispose。
    if (await abandonCheckpoint()) {
      discardUncommitted(result.session);
      if (sessionsPromise) await sessionsPromise;
      return;
    }
    // 团队运行时：记录装配完成后再建（需要 Lead 的 AgentSession；工具定义已先注册）。
    // 构造期会做 provisioning 对账（创建中崩溃的成员转 failed），不触发 onChange。
    teamRef.runtime = new TeamRuntime({
      leadSession: result.session,
      workspace: recordWorkspace,
      agentDir: getAgentDir(),
      agent: recordAgent,
      modelRuntime,
      getThinkingLevel: () => record.session.thinkingLevel,
      getSubagentCatalog: () => workspaceResources.load(recordWorkspace).subagents,
      isModelEnabled: (providerId, modelId) => isModelEnabled(providerId, modelId, settings?.providers),
      transformModel: (candidate) => applyModelOverrides(candidate),
      getCompactionSettings: () => settings?.compaction,
      // 团队成员权限：principal 带 Lead 会话 + 不可复用的成员 id（审批卡显示成员名，
      // 长期授权按成员隔离，取消也按成员精确取消）。上限逐次取严：成员 accessModeCap
      // （可选）与 Lead 当前模式各算一次动作后取更严格结果；缺省成员继承原会话策略。
      requestPermission: (toolName, args, toolCallId, member, hooks) => runtimePermissions.requestPermission(
        record.permissionDeps,
        toolName,
        args,
        toolCallId,
        "subagent",
        {
          team: {
            leadSessionId: record.session.sessionId,
            memberId: member.memberId,
            memberName: member.memberName
          },
          ...(memberAccessModeCap(record, member.memberId) ? { accessModeCap: memberAccessModeCap(record, member.memberId) } : {}),
          // 复用 IM 的 10 分钟审批兜底：无人值守时成员不能把回合永久挂住。
          timeoutMs: TEAM_PERMISSION_TIMEOUT_MS,
          onPending: (requestId) => hooks.onPending({ memberName: member.memberName, toolName, summary: runtimePermissions.summarizeArgs(toolName, args) }, requestId),
          onSettled: (settlement) => hooks.onSettled({
            ...settlement,
            request: { memberName: member.memberName, toolName, summary: runtimePermissions.summarizeArgs(toolName, args) }
          })
        }
      ),
      cancelMemberPermissions: (memberId) => permissionBroker.cancelTeamMember(memberId),
      // Codex 外部运行时：配置来自 settings.codex（`codex.settings.save` 是唯一写入口）；
      // 进程仍归 main 监管。权限轴（C 阶段）有三条，全部在这里注入，不缓存：
      // - 逐轮读 Lead 会话当前访问模式（`ask` 时才需要本轮确认，`read-only` 恒只读）；
      // - `ask` 的工作区写入确认走共享 PermissionBroker（成员卡 + 10 分钟兜底超时）；
      // - 设置关闭接入或权限收紧时，由下面的 `stopCodexMembers` 终止正在跑的 Codex 回合。
      codex: new CodexTeamBackend({
        readConfig: readCodexCliConfig,
        startProcess: (options) => codexBridge.start(options),
        leadAccessMode: () => (record.permissionDeps ? record.permissionDeps.accessMode() : accessMode),
        requestRoundApproval: async (input) => {
          // 一张卡只覆盖一轮：toolName 带**逐轮**序号，broker 的 allow-session 授权缓存
          // 因此永远命中不到下一轮（"本轮批准" 不会被悄悄升级成 "本会话永久批准"）。
          codexApprovalSeq += 1;
          const toolName = `codex_round_${codexApprovalSeq}`;
          const notice = { memberName: input.memberName, toolName: "codex", summary: input.summary };
          // 审批登记按 broker 的真实请求 id（与 settlement.id 同键）：team_wait 能看到
          // 成员在等授权，收场时也能精确摘除（用回合序号/工具名登记会留一张永不清的卡）。
          let pendingId: string | undefined;
          const decision = await permissionBroker.request({
            // 固定 ask：无论全局模式是什么，这里都**必须**弹卡（mode 直通不允许绕）。
            accessMode: "ask",
            toolName,
            summary: input.summary,
            args: { memberName: input.memberName, workspace: input.workspace, turn: input.turn },
            risk: "write",
            principal: {
              kind: "subagent",
              sessionId: record.session.sessionId,
              parentSessionId: record.session.sessionId,
              agentId: record.agent.id,
              team: {
                leadSessionId: record.session.sessionId,
                memberId: input.memberId,
                memberName: input.memberName
              }
            },
            onPending: (id) => {
              pendingId = id;
              teamRef.runtime?.noteCodexApprovalPending(input.memberId, notice, id);
            },
            onSettled: (settlement) => {
              const id = settlement.id || pendingId;
              if (id) teamRef.runtime?.noteCodexApprovalSettled(input.memberId, id);
            },
            // 无人值守时不能把回合永久挂在卡上：超时按拒绝收场（与团队审批同口径）。
            timeoutMs: TEAM_PERMISSION_TIMEOUT_MS
          });
          return !isPermissionDenied(decision);
        },
        log: (level, message) => post({ type: "log", level, message: `Codex：${message}` })
      }),
      // Antigravity CLI 外部运行时（与 Codex 同口径：逐轮读 Lead 模式、ask 弹本轮确认卡、收紧即停）。
      antigravity: new AntigravityTeamBackend({
        readConfig: readAntigravityCliConfig,
        startProcess: (options) => antigravityBridge.start(options),
        leadAccessMode: () => (record.permissionDeps ? record.permissionDeps.accessMode() : accessMode),
        requestRoundApproval: async (input) => {
          antigravityApprovalSeq += 1;
          const toolName = `antigravity_round_${antigravityApprovalSeq}`;
          const notice = { memberName: input.memberName, toolName: "antigravity", summary: input.summary };
          let pendingId: string | undefined;
          const decision = await permissionBroker.request({
            accessMode: "ask",
            toolName,
            summary: input.summary,
            args: { memberName: input.memberName, workspace: input.workspace, turn: input.turn },
            risk: "write",
            principal: {
              kind: "subagent",
              sessionId: record.session.sessionId,
              parentSessionId: record.session.sessionId,
              agentId: record.agent.id,
              team: {
                leadSessionId: record.session.sessionId,
                memberId: input.memberId,
                memberName: input.memberName
              }
            },
            onPending: (id) => {
              pendingId = id;
              teamRef.runtime?.noteCodexApprovalPending(input.memberId, notice, id);
            },
            onSettled: (settlement) => {
              const id = settlement.id || pendingId;
              if (id) teamRef.runtime?.noteCodexApprovalSettled(input.memberId, id);
            },
            timeoutMs: TEAM_PERMISSION_TIMEOUT_MS
          });
          return !isPermissionDenied(decision);
        },
        log: (level, message) => post({ type: "log", level, message: `Antigravity：${message}` })
      }),
      buildBrowserTools: () => runtimeBrowser.buildBrowserTools({
        request: (op, signal) => requestBrowserAutomation(record.session.sessionId, op, Boolean(record.unattended), undefined, signal),
        enabled: () => settings?.browser?.enabled !== false,
        workspace: () => recordWorkspace || undefined,
        resolveUploadFiles: (files) => Promise.resolve(resolveWorkspaceUploadFiles(recordWorkspace, files)),
        saveScreenshot: (data, mimeType) => saveBrowserScreenshot(recordWorkspace, data, mimeType)
      }),
      // Pi 团队成员的写操作快照同样归档进 Lead 的 checkpoints/<leadSessionId>.jsonl
      // （按成员回合结算 id 标识），看板产物列表可直接一键回滚。
      checkpoint: {
        workspace: () => recordWorkspace,
        sessionId: () => record.session.sessionId,
        agentSessionRoot: () => join(getAgentDir(), "chatanytime-sessions", recordAgent.id),
        enabled: () => settings?.checkpoint?.enabled !== false,
        warn: (message) => void post({ type: "log", level: "warn", message })
      },
      onCodexMemberStopped: (memberName, reason) => post({ type: "log", level: "info", message: `Codex 成员「${memberName}」已要求停止：${reason}` }),
      onAntigravityMemberStopped: (memberName, reason) => post({ type: "log", level: "info", message: `Antigravity 成员「${memberName}」已要求停止：${reason}` }),
      onChange: () => {
        if (record === activeRuntime) emitState();
        else emitPaneStateFor(record);
      }
    });
    record.teamRuntime = teamRef.runtime;
    // Activate the agent's enabled built-in tools plus every customTool (MCP,
    // subagent delegation, todo, memory, question, vision). customTools are
    // registered but not active unless explicitly enabled here; the vision tool
    // is activated only for text-only conversation models (toolNamesFor).
    result.session.setActiveToolsByName(toolNamesFor(record, !hasImageInput(result.session.model)));
    // 工具活动集在此定型；三段明细的首次重算放在 record 进入 liveSessions 之后
    // （applyToolSetChange），与后续的工具事件走同一条路径。
    const restoredExecutions = restoreToolExecutions(record.displayHistory.committedMessages() as readonly PersistedSessionMessage[], recordWorkspace);
    const persistedArtifacts = restorePersistedArtifacts(record.session.sessionManager.getBranch() as readonly PersistedSessionEntry[], recordWorkspace);
    record.executions = new Map(mergePersistedArtifacts(restoredExecutions, persistedArtifacts).map((execution) => [execution.id, execution]));
    backfillRestoredArtifacts(record);
    // Background processes launched by earlier sessions keep running across
    // restarts; rediscover them from the session's bash history (throttled).
    const discoveryNow = Date.now();
    if (discoveryNow - lastBackgroundDiscoveryAt > 30_000) {
      lastBackgroundDiscoveryAt = discoveryNow;
      void backgroundProcesses.discoverFromHistory(bashCommandsFromMessages(result.session.state.messages as unknown as readonly unknown[])).catch(() => { /* discovery is best-effort */ });
    }
    record.unsubscribe = result.session.subscribe((event) => handleSessionEvent(record, event));
    record.status = sessionReadyStatus(Boolean(result.session.model), Boolean(result.modelFallbackMessage));
    committedRecord = record;
  } catch (error) {
    // 任何初始化阶段异常（setModel / bindExtensions / TeamRuntime 等）必须回收尚未提交的会话、MCP 子进程与监听器。
    discardUncommitted(createdSession);
    throw error;
  }
  const record = committedRecord;
  liveSessions.set(result.session.sessionId, record);
  // 初始化窗口的显式兜底：MCP 连接可能在 record 进入 liveSessions 之前就完成了
  // 工具注册（那批通知被 liveSessions 校验挡掉，避免给尚未就绪的会话推帧）。
  // 之后一律由工具事件驱动（applyToolSetChange），不再有任何固定延时猜测。
  applyToolSetChange(record);
  scheduleLiveEmit(true);
  // 历史会话恢复后同步清理已被删除的交付产物（与 backfillRestoredArtifacts 同为异步回填）。
  void pruneMissingDeliverables(record);
  // 恢复同 id 重建前的格子绑定（见 rebuildPaneBinding）：pending 先恢复，
  // 让下面的「启动恢复分屏格子」逻辑照常把它转成 rendered。
  if (rebuildPaneBinding?.pending) pendingWatchSessions.add(result.session.sessionId);
  if (rebuildPaneBinding?.rendered) renderedSessions.add(result.session.sessionId);
  // 启动恢复的分屏格子：watch 先于会话 live 到达（pendingWatchSessions），
  // 记录建立后补注册并立即推送水合帧。该记录随即被 activate，激活期间的
  // 更新走 state 通道，失焦后自然切回 session.state。
  if (pendingWatchSessions.delete(result.session.sessionId)) {
    renderedSessions.add(result.session.sessionId);
  }
  // 背景格（skipActivate，session.open activate:false）：不激活、不动全局
  // 镜像（workspace/model/todo/memory 保持焦点格），watch 排队已在上面补挂，
  // 立即推一帧水合让格子显示历史。
  if (options.skipActivate) {
    emitPaneStateFor(record);
    if (sessionsPromise) await sessionsPromise;
    ensureSessionInList(record);
    emitState();
    return;
  }
  activate(record);
  if (sessionsPromise) {
    // First list (app start): wait so the sidebar is populated on the first emit.
    await sessionsPromise;
  }
  // Newly created sessions are not on disk (or not yet) and refreshSessions is
  // intentionally skipped on switches with a known list — merge it into the
  // sidebar list in memory right now so it shows up immediately, and the
  // "running" dot can be patched on instantly once a turn starts.
  ensureSessionInList(record);
  // Note: emitResourceCatalog()/emitTodos() are intentionally NOT re-called
  // here. Todos were published right after the session-scoped store was built,
  // the resource catalog right after the MCP sync completed, and none of the
  // native capability sources change between then and now.
  emitState();
}

/**
 * 把随包内置的 fd / rg 同步到 `<agentDir>/bin`（Pi 的 find / grep 只认这个目录与系统 PATH）。
 * 失败不致命：Pi 自己还会回退系统 PATH / 联网下载；日志留一条便于排查内网部署问题。
 * 幂等 + 不覆盖用户版本，规则见 bundled-tools.ts。
 */
function syncBundledToolsToAgentDir(): void {
  if (!bundledToolsDir) return;
  const agentDir = getAgentDir();
  const targetDir = join(agentDir, "bin");
  try {
    const outcome = syncBundledTools({ bundledDir: bundledToolsDir, targetDir, manifestPath: join(agentDir, TOOL_DEPLOY_MANIFEST) });
    const acted = outcome.copied.length > 0 || outcome.updated.length > 0 || outcome.failed.length > 0;
    if (!acted) return;
    const parts: string[] = [];
    if (outcome.copied.length > 0) parts.push(`落地 ${outcome.copied.join(" / ")}`);
    if (outcome.updated.length > 0) parts.push(`更新 ${outcome.updated.join(" / ")}`);
    if (outcome.kept.length > 0) parts.push(`保留用户自带 ${outcome.kept.join(" / ")}`);
    if (outcome.failed.length > 0) parts.push(`失败 ${outcome.failed.map((item) => `${item.name}（${item.error}）`).join(" / ")}`);
    void post({
      type: "log",
      level: outcome.failed.length > 0 ? "warn" : "info",
      message: `内置查找工具同步到 ${targetDir}：${parts.join("；")}`
    });
  } catch (error) {
    void post({ type: "log", level: "warn", message: `内置查找工具同步失败（find/grep 将回退系统 PATH 或联网下载）：${errorText(error)}` });
  }
}

async function initialize(command: Extract<RuntimeCommand, { type: "initialize" }>): Promise<void> {
  settings = command.settings;
  apiKeys = command.apiKeys;
  bundledSkillsDir = command.bundledSkillsDir;
  bundledSubagentsDir = command.bundledSubagentsDir;
  bundledToolsDir = command.bundledToolsDir;
  bundledGalleryDir = command.bundledGalleryDir;
  applyUtilityRuntimeEnv(command.runtimeEnv);
  // 内置 fd / rg 落到 <agentDir>/bin：随包分发、启动即落地，不依赖外网（内网安装时 Pi
  // 自己下载不到，只会每轮卡超时）。同步规则保守：不覆盖用户自己放的版本，详见 bundled-tools.ts。
  syncBundledToolsToAgentDir();
  refreshHooksConfig();
  refreshSubagents();
  recentWorkspaces = loadRecentWorkspaces(recentWorkspacesPath());
  // 自愈清理：历史版本切换模式时可能把 personal-home 写进 recents，加载时剔除并回写。
  const cleanedRecents = recentWorkspaces.filter((item) => !isPersonalHomeWorkspace(item.path));
  if (cleanedRecents.length !== recentWorkspaces.length) {
    recentWorkspaces = cleanedRecents;
    writeRecentWorkspaces(recentWorkspacesPath(), recentWorkspaces);
  }
  workspaceGroups = annotateWorkspaceGroups(loadWorkspaceGroups(workspaceGroupsFilePath(getAgentDir())), getAgentDir());
  // 一次性迁移：旧配置的 per-agent 工作区/legacy workspace 播种 recents，
  // 否则升级后首屏只剩新打开过的目录，历史工作区看不到（但仍可按路径找回）。
  if (recentWorkspaces.length === 0) {
    const seeds = [
      ...Object.values(settings.agentWorkspaces ?? {}),
      ...(settings.workspace ? [settings.workspace] : []),
      ...(settings.defaultWorkspace ? [settings.defaultWorkspace] : [])
    ];
    for (const seed of seeds) {
      if (typeof seed === "string" && seed.trim()) touchRecentWorkspace(seed.trim());
    }
  }
  annotateRecentWorkspaces();
  // 作品清单：全局一份池子（跨工作区），读盘 + 清掉孤儿缩略图。
  // 读盘 + 顺手修复「缺 id」的历史条目（首版发布路径写过 id:""，见 gallery-store 注释）。
  galleryApps = loadGalleryRepairingIds(galleryFilePath());
  bundledGalleryApps = loadBundledGalleryApps(bundledGalleryDir);
  void pruneGalleryThumbs(galleryThumbsPath(), galleryApps);
  void pruneGalleryManagedApps(galleryAppsPath(), galleryApps);
  pruneStaleMarketCache();
  emitGallery();
  // 存量作品补封面：封面上线前登记的作品只有一个类型图标。延后一点再跑，
  // 一是避开启动高峰，二是等 main 侧的离屏截图通道就绪（它走 RPC）。
  setTimeout(() => { void backfillGalleryCovers(); }, 4_000);
  // 启动恢复（workspace-first）：lastWorkspace → agentWorkspaces[currentAgentId]（迁移期）
  // → legacy settings.workspace → 默认工作区；前三级按目录存在性逐项校验，失效的
  // lastWorkspace 不会跳过仍有效的旧映射。默认档只有在真正落到它时才 mkdir。
  const legacyWorkspace = settings.workspace ? resolve(settings.workspace) : undefined;
  const defaultWorkspacePath = resolveDefaultWorkspace(getAgentDir(), settings.defaultWorkspace);
  const lastWorkspaceWasPersonalHome = isPersonalHomeWorkspace(settings.lastWorkspace);
  const startup = resolveStartupWorkspace({
    ...(settings.lastWorkspace ? { lastWorkspace: settings.lastWorkspace } : {}),
    ...(settings.agentWorkspaces ? { agentWorkspaces: settings.agentWorkspaces } : {}),
    agentId: activeAgent().id,
    ...(legacyWorkspace ? { legacyWorkspace } : {}),
    defaultWorkspace: defaultWorkspacePath,
    excludeWorkspaces: [personalHomeDirPath()]
  });
  if (lastWorkspaceWasPersonalHome) {
    const recentFallback = recentWorkspaces.map((item) => item.path).find((path) => {
      if (isPersonalHomeWorkspace(path) || findGroupByHomeWorkspace(workspaceGroups, path)) return false;
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    });
    workspace = recentFallback
      ?? (startup && resolve(startup).toLowerCase() === defaultWorkspacePath.toLowerCase()
        ? agentDefaultWorkspace()
        : startup);
  } else if (startup && resolve(startup).toLowerCase() === defaultWorkspacePath.toLowerCase()) {
    workspace = agentDefaultWorkspace();
  } else {
    workspace = startup;
  }
  if (workspace) touchRecentWorkspace(workspace);
  currentAgent = activeAgent();
  if (lastWorkspaceWasPersonalHome && workspace && !isPersonalHomeWorkspace(workspace)) {
    postRuntimeContext();
  }
  thinkingLevel = settings.thinkingLevel ?? "medium";
  accessMode = settings.accessMode ?? "ask";
  selectedModel = settings.model;
  modelRuntime = wrapModelRuntimeForVision(await ModelRuntime.create());
  const initializedProviderIds = new Set<string>();
  for (const provider of settings.providers) {
    registerCustomProvider(provider);
    initializedProviderIds.add(provider.id);
    const key = apiKeys[provider.id];
    if (key) await modelRuntime.setRuntimeApiKey(provider.id, key);
  }
  // 内置服务商覆盖层（baseUrl/api 覆盖）在自定义注册后统一同步一次；
  // 拉取造成的覆盖层变更在 refreshBuiltinModelsFallback 内再叠加设置覆盖。
  await syncBuiltinProviderOverlays();
  // `auth.set` stores built-in provider keys separately from provider settings.
  // Rehydrate those keys after restart so explicit app configuration remains
  // distinguishable from inherited environment credentials.
  for (const [providerId, key] of Object.entries(apiKeys)) {
    if (initializedProviderIds.has(providerId) || !key || !modelRuntime.getProvider(providerId)) continue;
    await modelRuntime.setRuntimeApiKey(providerId, key);
  }
  visionModel = resolveVisionModel(settings.vision, modelRuntime, (model) => hasImageInput(model));
  await refreshCatalog();
  automationConfig = readAutomationConfig(getAgentDir());
  automationRuns = readAutomationRuns(getAgentDir());
  automationTasks = readAllAutomations(getAgentDir());
  personalReliability = createPersonalReliabilityStore(getAgentDir());
  personalDispatchIntel = createPersonalDispatchIntelStore(getAgentDir(), automationRuns);
  // 启动中断恢复：把上次进程意外退出时仍在执行的后台派发任务显式记为「中断待恢复」，
  // 同时停用其一次性派单触发器防 `scheduler.start()` 盲目重跑重复副作用；用户可在抽屉一键重试恢复原会话。
  const interruptedDispatches = personalReliability.drainInterruptedDispatches();
  if (interruptedDispatches.length > 0) {
    const now = Date.now();
    for (const item of interruptedDispatches) {
      if (isInterruptedDispatchAlreadyRecorded(automationRuns, item)) continue;
      automationRuns = appendAutomationRun(getAgentDir(), {
        id: randomUUID(),
        taskId: item.taskId,
        taskName: item.taskName,
        agentId: item.agentId,
        agentName: item.agentName,
        sessionId: item.sessionId || randomUUID(),
        startedAt: item.startedAt,
        durationMs: Math.max(0, now - item.startedAt),
        status: "error",
        deliveryMode: "background",
        trigger: "dispatch",
        workspace: item.workspace,
        reviewState: "pending",
        completionPolicy: "review",
        reportedToPersonal: true,
        interrupted: true,
        ...(item.round ? { round: item.round } : {}),
        ...(item.worktreePath ? { worktreePath: item.worktreePath } : {}),
        ...(item.worktreeBranch ? { worktreeBranch: item.worktreeBranch } : {}),
        error: "应用重启导致后台任务中断，点击「重试」可在原会话核对现状后继续"
      });
      const existingTask = automationTasks.find((candidate) => candidate.id === item.taskId);
      if (existingTask && existingTask.schedule.kind !== "cron" && !existingTask.completedAt) {
        recordAutomationRun(
          automationStorePath(existingTask.agentId),
          existingTask.id,
          { sessionId: item.sessionId || "interrupted", startedAt: item.startedAt, status: "error", error: "应用重启导致后台任务中断" },
          { completeOneShot: true, completedAt: now }
        );
      }
      const interruptedBatch = personalReliability.findBatchByTaskId(item.taskId);
      if (interruptedBatch) {
        personalReliability.recordBatchTaskOutcome(interruptedBatch.batchId, item.taskId, { status: "error" }, now);
      }
    }
    emitAutomationRuns();
  }
  // 恢复重启前仍在排队未执行的 rework 上下文：将对应原记录还原为待处理，避免追问静默蒸发。
  const staleReworks = personalReliability.listReworkContexts();
  if (staleReworks.length > 0) {
    for (const rw of staleReworks) {
      personalReliability.deleteReworkContext(rw.reworkTaskId);
      const sourceRun = automationRuns.find((run) => run.id === rw.sourceRunId);
      if (sourceRun && sourceRun.reviewState === "reworked") {
        automationRuns = updateAutomationRun(getAgentDir(), rw.sourceRunId, { reviewState: "pending", feedback: rw.feedback });
      }
    }
    emitAutomationRuns();
  }
  // 自动化定时任务调度器：支持有限并发 + 工作区读写锁 + 优先槽位 + 全局暂停 + 显式派发 + 错过补跑。
  automationScheduler = createAutomationScheduler({
    getTasks: () => readAllAutomations(getAgentDir()),
    getMaxConcurrent: () => automationConfig.maxConcurrent,
    isPaused: () => personalReliability?.getState().paused === true,
    runTask: (task, trigger) => runAutomationTask(task, trigger),
    onError: (message) => void post({ type: "log", level: "warn", message: `自动化任务错误：${message}` }),
    onSkip: (task, reason, at) => recordSkippedRun(task, reason, at),
    onCatchup: (task, missedAt) => void post({ type: "log", level: "info", message: `自动化任务「${task.name}」在今日 ${new Date(missedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} 错过触发，已按补跑策略自动入队。` }),
    onQueueChange: () => emitAutomationQueue(),
    hasRunSince: (taskId, since) => automationRuns.some((run) => run.taskId === taskId && run.status !== "skipped" && run.startedAt >= since)
  });
  if (callbackOutboxTimer) clearInterval(callbackOutboxTimer);
  callbackOutboxTimer = setInterval(() => {
    checkPersonalBatchDigests();
    if (personalReliability?.dueCallbacks().length) void pumpPersonalCallbackOutbox();
  }, 5_000);
  callbackOutboxTimer.unref?.();
  // 启动后检查是否有重启前遗留且已无活跃任务的批次，及时收口未汇报结果。
  checkPersonalBatchDigests();
  emitPersonalStatus();
  refreshAutomation();
  // 首屏水合：先读持久化索引上屏（不扫盘），再后台全量 mtime/size 校验。
  // 「已完成」记录（跨重启保留）必须在 hydrate 之前读入，hydrate 才能贴上字段。
  recentCompletions = loadRecentCompletions(recentCompletionsFilePath());
  hydrateSessionsFromIndex();
  void refreshSessions().then(() => emitState()).catch((error) => {
    void post({ type: "log", level: "warn", message: `后台校验会话列表失败：${errorText(error)}` });
  });
  // checkpoint 快照的全局清扫（mtime 过期/总量超限）：异步不阻塞启动。
  void sweepCheckpoints(getAgentDir(), Date.now(), (message) => void post({ type: "log", level: "warn", message }));
  // 分支徽章准实时：HEAD 监听 + 低频兜底轮询，随工作区切换重挂。
  startGitBranchPolling();
  if (settings.personal?.enabled) {
    // 冷启动直入总控模式前先记住工作台上下文，避免 ensurePersonalMainSession 覆盖全局
    // workspace 为 personal-home 后，切回工程模式时把 personal-home 当成工程工作区打开。
    if (workspace && !isPersonalHomeWorkspace(workspace)) {
      lastWorkbenchContext = {
        workspace,
        agentId: currentAgent?.id && currentAgent.id !== PERSONAL_BUILTIN_AGENT_ID ? currentAgent.id : activeAgent().id
      };
    }
    await ensurePersonalMainSession({ activate: true });
  } else if (workspace) {
    await createSession();
  } else {
    refreshTodos();
    emitResourceCatalog();
    emitState();
  }
  // 在主线/初始会话就绪后再启动调度器与错过扫描，避免开机补投先于 ensurePersonalMainSession
  // 把总控主线按冷路径重复拉起。
  automationScheduler.start();
  automationScheduler.reportMissed();
  reconcilePersonalProactiveTicker();
  reconcileMemoryAutoOrganizeTicker();
}

async function runResourceOperation(label: string, operation: () => Promise<void>): Promise<void> {
  const record = activeRuntime;
  if (!record) throw new Error("请先打开工作区，再管理能力");
  // Only the active session is rebuilt by resource operations; parked sessions
  // are never touched, so their busy state is irrelevant here.
  if (runActive(record) || resourceOperationBusy) throw new Error("当前会话正在运行，请等待完成后再管理能力");
  resourceOperationBusy = true;
  // The rebuild disposes the active record midway, so the busy overlay rides on
  // transitionStatus instead of the record (which is replaced before the end).
  transitionStatus = label;
  emitState();
  try {
    await operation();
    emitResourceCatalog();
  } finally {
    resourceOperationBusy = false;
    transitionStatus = undefined;
    const current = activeRuntime;
    if (current) current.status = "就绪";
    emitResourceCatalog();
    emitState();
  }
}

async function reloadRuntimeResources(): Promise<void> {
  workspaceResources.clear();
  const record = activeRuntime;
  if (!record) {
    // 落地页未打开工作区时也允许刷新全局/内置/共享资源（避免停用/启用 Skill 或点「重载资源」报错并状态脱节）。
    syncSkills(undefined);
    syncCommands(undefined);
    refreshSubagents(undefined);
    refreshHooksConfig(undefined);
    emitResourceCatalog();
    return;
  }
  // customTools are fixed at AgentSession creation and Pi has no tool-removal
  // API, so removals (server deleted/disabled) still require recreating the
  // session while keeping the same SessionManager (JSONL history preserved).
  await createSession(record.session.sessionManager);
}

/**
 * 保存子智能体定义后重建活动会话：定义本身在 execute 时实读（新增即可引用），但
 * 系统提示里的「可用子智能体」清单是创建会话时写入的——新增与修改描述（两者都要
 * 被模型看到）不重建就不生效。与 skill.toggle 同款纪律：忙时不打断（只记日志，回退
 * 到「已保存，下次重建生效」），失败不阻断保存。空闲时重建代价可忽略。
 */
async function refreshActiveSessionForSubagents(): Promise<void> {
  const record = activeRuntime;
  if (!record || !record.extensionApi) return;
  if (runActive(record)) {
    // 与 skill.toggle 同款纪律：不打断进行中的回合；渲染端的 log 通道只转 warn，
    // 所以这里用 warn 级别（info 会被静默丢掉）。
    void post({ type: "log", level: "warn", message: "子智能体已保存；当前会话正在运行，新定义将在下次重建会话后出现在可用清单里。" });
    return;
  }
  try {
    await createSession(record.session.sessionManager);
  } catch (error) {
    void post({ type: "log", level: "warn", message: `子智能体已保存，但刷新会话失败（新定义将在下次重建会话后生效）：${errorText(error)}` });
  }
}

/**
 * Skill 商店安装/卸载后的活动会话刷新：系统提示里的可用 Skill 清单是会话创建时写入的
 * （buildSkillsSystemPromptBlock 在 systemPromptOverride 里冻结），不重建就不被模型看见。
 * 与 refreshActiveSessionForSubagents 同款纪律：空闲时重建（保留聊天历史），忙碌时
 * **不打断**，只发 warn 提示下次重建生效；失败不阻断安装结果。返回是否真的重建了。
 */
async function refreshActiveSessionForSkills(): Promise<boolean> {
  const record = activeRuntime;
  if (!record || !record.extensionApi) return false;
  if (runActive(record)) {
    void post({ type: "log", level: "warn", message: "Skill 商店：当前会话正在运行，新技能将在下次重建会话后对模型可见（清单已即时更新）。" });
    return false;
  }
  try {
    await createSession(record.session.sessionManager);
    return true;
  } catch (error) {
    void post({ type: "log", level: "warn", message: `Skill 商店：刷新会话失败（新技能将在下次重建会话后生效）：${errorText(error)}` });
    return false;
  }
}

// —— Skill 商店（SkillHub Open API）命令分发 ——
// 全部 fire-and-forget（同 usage.stats.request 形态）：安装要逐文件下载+校验，
// 不能占住串行命令队列；结果统一以 {type:"skill-store-result"} 推送回渲染端，
// 错误在结果里内联（不走全局 error toast）。requestId 由渲染端生成并原样带回。

/** SKILL.md 预览的截断上限（解码后字节；原文本身受 /file 的 1MB 硬限）。 */
const SKILL_STORE_README_PREVIEW_MAX_BYTES = 64 * 1024;

/** 查询结果的短 TTL 缓存 + 在途合并（降低共享 API 压力）；安装请求不缓存。 */
const SKILL_STORE_CACHE_TTL_MS = 30_000;
const skillStoreQueryCache = new Map<string, { at: number; payload: unknown }>();
const skillStoreInFlight = new Map<string, Promise<unknown>>();

async function withSkillStoreCache<T>(key: string, producer: () => Promise<T>, bypassCache = false): Promise<T> {
  if (!bypassCache) {
    const cached = skillStoreQueryCache.get(key);
    if (cached && Date.now() - cached.at < SKILL_STORE_CACHE_TTL_MS) return cached.payload as T;
  } else {
    skillStoreQueryCache.delete(key);
  }
  const inFlight = !bypassCache ? skillStoreInFlight.get(key) : undefined;
  if (inFlight) return inFlight as Promise<T>;
  const promise = producer()
    .then((payload) => {
      skillStoreQueryCache.set(key, { at: Date.now(), payload });
      return payload;
    })
    .finally(() => {
      if (skillStoreInFlight.get(key) === promise) skillStoreInFlight.delete(key);
    });
  skillStoreInFlight.set(key, promise);
  return promise;
}

/** 安装/卸载或手动刷新时按来源清掉短 TTL 缓存，确保刚发的新版立即可见。 */
function invalidateSkillStoreCache(source: "public" | "intranet"): void {
  const prefix = `${source}:`;
  for (const key of skillStoreQueryCache.keys()) {
    if (key.startsWith(prefix)) skillStoreQueryCache.delete(key);
  }
}

/** 账本快照（渲染端「已安装 / 有更新 / 本地已修改」徽标用；不带 files 明细，减小推送体积）。 */
function skillStoreInstalls(): { slug: string; scope: "global" | "project"; version: string; installedAt: number; installDir: string; sourceId: "public" | "intranet"; sourceUrl?: string; locallyModified?: boolean }[] {
  return listInstallRecords(getAgentDir()).map((record) => {
    const modified = detectLocalSkillModifications(record);
    return {
      slug: record.slug,
      scope: record.scope,
      version: record.version,
      installedAt: record.installedAt,
      installDir: record.installDir,
      // 旧账本没有 sourceId：那些记录都是公开商店装的。
      sourceId: record.sourceId ?? "public",
      ...(record.sourceUrl ? { sourceUrl: record.sourceUrl } : {}),
      ...(modified ? { locallyModified: true } : {})
    };
  });
}

/** 一次安装/卸载后刷新技能清单并尽量重建空闲会话（忙碌则只提示）。 */
async function refreshSkillsAfterStoreChange(scope: "global" | "project", workspace: string | undefined): Promise<boolean> {
  // 顺序有讲究：先失效缓存（emitResourceCatalog 的 20+ 调用点都不重扫，不失效就永远推旧清单），
  // 再重扫 + 重推目录，最后空闲重建会话。
  if (scope === "global") workspaceResources.invalidate();
  else workspaceResources.invalidate(workspace);
  syncSkills(workspace);
  emitResourceCatalog();
  return refreshActiveSessionForSkills();
}

function skillStoreResultKind(command: Extract<RuntimeCommand, { type: `skill-store.${string}` }>): SkillStoreResult["kind"] {
  switch (command.type) {
    case "skill-store.install":
      return "install";
    case "skill-store.uninstall":
      return "uninstall";
    case "skill-store.detail":
      return "detail";
    case "skill-store.top":
      return "top";
    case "skill-store.categories":
      return "categories";
    case "skill-store.check-updates":
      return "check-updates";
    case "skill-store.diff":
      return "diff";
    case "skill-store.source.test":
      return "source-test";
    default:
      return "list";
  }
}

function runSkillStoreCommand(command: Extract<RuntimeCommand, { type: `skill-store.${string}` }>): void {
  void (async () => {
    const { requestId } = command;
    // 地址配置命令由主进程处理（不转发到 utility）；防御性忽略，避免进入下面的存在性判断。
    if (command.type === "skill-store.source.save" || command.type === "skill-store.source.clear") return;
    try {
      // 内网商店连接测试：主进程已把 baseUrl 注入（未配置时为空 → 明确报错）。
      if (command.type === "skill-store.source.test") {
        const baseUrl = command.baseUrl?.trim();
        if (!baseUrl) throw new Error("请先在设置 → 内网 Skill 商店里填写服务地址");
        const startedAt = Date.now();
        const ping = await intranetSkillStoreClient.intranetPing(baseUrl);
        post({
          type: "skill-store-result",
          result: {
            kind: "source-test",
            requestId,
            ok: true,
            message: `已连接 ${ping.name}${ping.version ? ` v${ping.version}` : ""} · ${ping.skillCount} 个技能`,
            latencyMs: Date.now() - startedAt,
            ...(ping.version ? { version: ping.version } : {}),
            skillCount: ping.skillCount
          }
        });
        return;
      }

      const source = command.source;
      const intranet = source === "intranet";
      const baseUrl = intranet ? (command.baseUrl?.trim() || "") : SKILL_STORE_BASE_URL;
      const requireBase = (): string => {
        if (!baseUrl) throw new Error("请先在设置 → 内网 Skill 商店里填写服务地址");
        return baseUrl;
      };
      const cacheKey = (key: string): string => `${source}:${key}`;

      switch (command.type) {
        case "skill-store.list": {
          const bypass = command.bypassCache === true;
          const { skills, total } = intranet
            ? await withSkillStoreCache(cacheKey(`list:${JSON.stringify(command.query)}`), () => intranetSkillStoreClient.intranetList(requireBase(), command.query), bypass)
            : await withSkillStoreCache(cacheKey(`list:${JSON.stringify(command.query)}`), () => skillStoreClient.storeListSkills(command.query), bypass);
          post({ type: "skill-store-result", result: { kind: "list", source, requestId, ok: true, query: command.query, total, skills, installs: skillStoreInstalls() } });
          break;
        }
        case "skill-store.top": {
          const bypass = command.bypassCache === true;
          // 内网商店没有「下载量/评分」维度：用最近更新的前 20 个兜底（UI 隐藏了入口）。
          const skills = intranet
            ? (await withSkillStoreCache(cacheKey("top"), () => intranetSkillStoreClient.intranetList(requireBase(), { sortBy: "updated_at", order: "desc", page: 1, pageSize: 20 }), bypass)).skills
            : await withSkillStoreCache(cacheKey("top"), () => skillStoreClient.storeTopSkills(), bypass);
          post({ type: "skill-store-result", result: { kind: "top", source, requestId, ok: true, skills } });
          break;
        }
        case "skill-store.categories": {
          const bypass = command.bypassCache === true;
          const categories = intranet
            ? await withSkillStoreCache(cacheKey("categories"), () => intranetSkillStoreClient.intranetCategories(requireBase()), bypass)
            : await withSkillStoreCache(cacheKey("categories"), () => skillStoreClient.storeCategories(), bypass);
          post({ type: "skill-store-result", result: { kind: "categories", source, requestId, ok: true, categories } });
          break;
        }
        case "skill-store.detail": {
          const bypass = command.bypassCache === true;
          const detailKey = cacheKey(`detail:${command.slug}:${command.version ?? ""}`);
          const { detail, versions, files, totalBytes, readme } = await withSkillStoreCache(detailKey, async () => {
            if (intranet) {
              return intranetSkillStoreClient.intranetDetail(requireBase(), command.slug, command.version);
            }
            const [detail, versions, filesInfo] = await Promise.all([
              skillStoreClient.storeSkillDetail(command.slug),
              skillStoreClient.storeSkillVersions(command.slug),
              skillStoreClient.storeSkillFiles(command.slug, command.version)
            ]);
            let readme: string | undefined;
            try {
              const bytes = await skillStoreClient.storeSkillFileBytes(command.slug, command.version ?? filesInfo.version, "SKILL.md");
              if (bytes.byteLength <= SKILL_STORE_README_PREVIEW_MAX_BYTES) readme = new TextDecoder().decode(bytes);
            } catch {
              // 预览失败不阻断详情（网络抖动/清单缺 SKILL.md 时面板仍可安装决策）。
            }
            return {
              detail,
              versions,
              files: filesInfo.files,
              totalBytes: filesInfo.files.reduce((sum, file) => sum + file.size, 0),
              // SKILL.md 拉不到时用详情自带的 overviewMd 兜底（实测字段），避免预览一直空着。
              ...(readme !== undefined ? { readme } : detail.overviewMd ? { readme: detail.overviewMd } : {})
            };
          }, bypass);
          post({ type: "skill-store-result", result: { kind: "detail", source, requestId, ok: true, detail, versions, files, totalBytes, ...(readme !== undefined ? { readme } : {}), installs: skillStoreInstalls() } });
          break;
        }
        case "skill-store.install": {
          const targetWorkspace = workspace;
          if (command.scope === "project" && !targetWorkspace) throw new Error("请先打开工作区，再安装到当前项目");
          // 详情只用来取 canonicalName（异源冲突判定）与缺省版本；清单以 files 为准。
          const detail = intranet
            ? await intranetSkillStoreClient.intranetDetail(requireBase(), command.slug, undefined).then((result) => result.detail).catch(() => undefined)
            : await skillStoreClient.storeSkillDetail(command.slug).catch(() => undefined);
          const filesInfo = intranet
            ? await intranetSkillStoreClient.intranetFiles(requireBase(), command.slug, command.version)
            : await skillStoreClient.storeSkillFiles(command.slug, command.version);
          const version = command.version?.trim() || filesInfo.version || detail?.latestVersion?.version || "latest";
          const outcome = await installSkillFromStore({
            slug: command.slug,
            version,
            scope: command.scope,
            sourceId: source,
            ...(intranet ? { sourceUrl: baseUrl } : {}),
            agentDir: getAgentDir(),
            workspace: targetWorkspace,
            ...(detail?.canonicalName ? { canonicalName: detail.canonicalName } : {}),
            confirmReplace: command.confirmReplace === true,
            allowSourceSwitch: command.allowSourceSwitch === true,
            keepBackup: command.keepBackup === true,
            files: filesInfo.files,
            ...(intranet ? { fetchBytes: (slug: string, fileVersion: string | undefined, path: string) => intranetSkillStoreClient.intranetFileBytes(baseUrl, slug, fileVersion, path) } : {})
          });
          invalidateSkillStoreCache(source);
          const sessionRefreshDeferred = !(await refreshSkillsAfterStoreChange(command.scope, targetWorkspace));
          post({ type: "skill-store-result", result: { kind: "install", source, requestId, ok: true, outcome: { ...outcome, ...(sessionRefreshDeferred ? { sessionRefreshDeferred: true } : {}) }, installs: skillStoreInstalls() } });
          break;
        }
        case "skill-store.uninstall": {
          const targetWorkspace = workspace;
          if (command.scope === "project" && !targetWorkspace) throw new Error("请先打开工作区，再卸载项目内安装的技能");
          const outcome = uninstallStoreSkill({
            slug: command.slug,
            scope: command.scope,
            sourceId: source,
            targetRoot: storeScopeRoot(command.scope, getAgentDir(), targetWorkspace),
            metadataDir: getAgentDir()
          });
          invalidateSkillStoreCache(source);
          const sessionRefreshDeferred = !(await refreshSkillsAfterStoreChange(command.scope, targetWorkspace));
          post({ type: "skill-store-result", result: { kind: "uninstall", source, requestId, ok: true, outcome: { ...outcome, ...(sessionRefreshDeferred ? { sessionRefreshDeferred: true } : {}) }, installs: skillStoreInstalls() } });
          break;
        }
        case "skill-store.check-updates": {
          const installs = skillStoreInstalls();
          const targetSlugs = command.slugs && command.slugs.length > 0
            ? [...new Set(command.slugs.map((item) => item.trim()).filter(Boolean))]
            : [...new Set(installs.filter((record) => record.sourceId === source).map((record) => record.slug))];
          if (targetSlugs.length === 0) {
            post({ type: "skill-store-result", result: { kind: "check-updates", source, requestId, ok: true, items: [], checkedAt: Date.now(), installs } });
            break;
          }
          if (intranet) {
            const { items, checkedAt } = await intranetSkillStoreClient.intranetCheckUpdates(requireBase(), targetSlugs);
            post({ type: "skill-store-result", result: { kind: "check-updates", source, requestId, ok: true, items, checkedAt, installs } });
          } else {
            // 公开商店逐个查详情（并发 ≤4），单条 404/失败按不存在处理，不拖垮整批检查。
            const queue = [...targetSlugs];
            const items: { slug: string; exists: boolean; name?: string; version?: string; changelog?: string; updatedAt?: number }[] = [];
            const worker = async (): Promise<void> => {
              for (;;) {
                const slug = queue.shift();
                if (!slug) return;
                try {
                  const detail = await skillStoreClient.storeSkillDetail(slug);
                  const version = detail.latestVersion?.version ?? detail.version;
                  items.push({
                    slug,
                    exists: true,
                    name: detail.name,
                    ...(version ? { version } : {}),
                    ...(detail.latestVersion?.changelog ? { changelog: detail.latestVersion.changelog } : {}),
                    ...(detail.updatedAt ? { updatedAt: detail.updatedAt } : {})
                  });
                } catch {
                  items.push({ slug, exists: false });
                }
              }
            };
            await Promise.all(Array.from({ length: Math.min(4, targetSlugs.length) }, () => worker()));
            post({ type: "skill-store-result", result: { kind: "check-updates", source, requestId, ok: true, items, checkedAt: Date.now(), installs } });
          }
          break;
        }
        case "skill-store.diff": {
          if (!intranet) throw new Error("公开 SkillHub 暂不支持版本文件差异对比");
          const diff = await intranetSkillStoreClient.intranetDiff(requireBase(), command.slug, command.fromVersion, command.toVersion);
          post({ type: "skill-store-result", result: { kind: "diff", source, requestId, ok: true, diff } });
          break;
        }
      }
    } catch (error) {
      const kind = skillStoreResultKind(command);
      const source = command.type === "skill-store.source.test" ? undefined : command.source;
      post({
        type: "skill-store-result",
        result: (source
          ? { kind, source, requestId, ok: false, error: errorText(error) }
          : { kind, requestId, ok: false, error: errorText(error) }) as SkillStoreResult
      });
    }
  })();
}

/**
 * Apply MCP registration changes to the live (active) session via the bridge
 * control (`registerMcpServer` replaces, `unregisterMcpServer` closes the
 * connection and removes the tools). No session rebuild in any direction —
 * Pi's MCP extension owns the registry updates; we just re-derive the active
 * set afterwards so the prompt prefix follows the tool list. Parked sessions
 * keep the servers registered at their creation (re-read on next creation).
 */
async function applyMcpToolChanges(names: string[]): Promise<void> {
  const record = activeRuntime;
  if (!record) throw new Error("请先打开工作区，再管理 MCP Server");
  if (!record.mcpBridgeControl) {
    // 会话还没建好（或已被处置）：下一次 createSession 会从配置重读注册。
    await refreshMcpCatalog();
    return;
  }
  for (const name of names) {
    record.mcpBridgeControl.reapply(name);
  }
  // 注册集变化会触发 mcp_servers_change → 目录重推；活动集先按现状归位，真正的
  // 工具摘除/落地由 Pi 重新注册时的工具 API 通知驱动（异步，无需猜延时）。
  try {
    applyToolSetChange(record);
  } catch (error) {
    post({ type: "log", level: "warn", message: `MCP 注册变更后活动集重算失败：${errorText(error)}` });
  }
  await refreshMcpCatalog();
}

async function preparePromptPayload(text: string, attachments: PromptAttachment[] = [], targetWorkspace?: string): Promise<{ text: string; images: ImageContent[] }> {
  // 解析根必须是目标会话自己的工作区：跨工作区附件不能拿全局镜像做越界校验
  // （否则要么误报越界，要么把另一个项目的同名文件静默塞进提示词）。
  // 注意：当前任务清单不再进入任何提示词位置。dsh 式单一所有者语义下
  // 清单状态只通过 todo_write 的调用参数出现在对话尾部（纯追加）。
  return preparePromptAttachments(text, attachments, targetWorkspace ?? workspace);
}

/**
 * Read an image file for the recognize_images tool: workspace-bounded via
 * realpath + workspaceRelativeAttachment (mirrors the attachment import
 * checks), size and MIME whitelisted. Model-supplied paths are its own
 * screenshots/artifacts inside the workspace. The root is the record's own
 * workspace, not the global one, so a parked background session keeps reading
 * its own files after the user switches workspaces.
 */
async function readImageFile(root: string, imagePath: string): Promise<ImageContent> {
  const mimeType = runtimeVision.imageMimeForPath(imagePath);
  if (!mimeType) throw new Error("不支持的图片格式（支持 png/jpg/jpeg/webp/gif/bmp）");
  const candidate = resolve(root, imagePath);
  const info = await stat(candidate);
  if (!info.isFile()) throw new Error("不是普通文件");
  if (info.size > runtimeVision.MAX_VISION_FILE_BYTES) throw new Error(`图片文件超过 20 MB 限制：${imagePath}`);
  const rootReal = await realpath(resolve(root));
  const targetReal = await realpath(candidate);
  workspaceRelativeAttachment(rootReal, targetReal); // 越界抛错
  // 扩展名只是快速预门：真实格式按字节嗅探（Pi 0.84.4 公开导出，含 PNG 结构/
  // 动图与 BMP 头校验），防改名文件把垃圾喂给视觉模型；嗅探结果即权威 MIME
  // （jpg 扩展名的 png 会按 image/png 上送）。
  const sniffed = await detectSupportedImageMimeTypeFromFile(targetReal);
  if (!sniffed) throw new Error("文件内容不是有效的图片（png/jpg/webp/gif/bmp）");
  const data = await readFile(targetReal);
  return { type: "image", data: data.toString("base64"), mimeType: sniffed };
}

/**
 * 会话删除的公共体（session.delete / session.deleteMany 共用）。
 *
 * 路径校验留在调用方（两条命令的 containment 纪律一致），这里只做落地：销毁
 * live 记录 + 硬删 JSONL + 五个 sidecar，并回答「删掉的是不是当前活动会话」
 * （调用方据此决定要不要补空白会话）。
 */
async function removePathIfExists(target: string, recursive = false): Promise<string | undefined> {
  try {
    await stat(target);
  } catch {
    // 不存在 = 无需清理，不算失败。
    return undefined;
  }
  try {
    if (recursive) await rm(target, { recursive: true, force: true });
    else await unlink(target);
    return undefined;
  } catch (error) {
    return `${target}: ${errorText(error)}`;
  }
}

/**
 * 会话删除的公共体（session.delete / session.deleteMany 共用）。
 *
 * 路径校验留在调用方；这里销毁 live 记录 + 硬删 JSONL + 7 类 sidecar，并返回
 * 真实结果：sidecar 先 stat 再删，失败不再被 `catch {}` 吞掉——批量删除的
 * 「失败 N」提示必须是真的。
 */
async function deleteSessionByPath(deleteTarget: string, agentId?: string): Promise<{ wasActive: boolean; deleted: boolean; error?: string }> {
  const listItem = currentSessions.find((candidate) => resolve(candidate.path).toLowerCase() === deleteTarget.toLowerCase());
  const sessionId = listItem?.id ?? deleteTarget.slice(deleteTarget.lastIndexOf(sep) + 1).replace(/\.jsonl$/iu, "");
  const live = [...liveSessions.values()].find((record) => {
    const liveFile = record.session.sessionManager.getSessionFile();
    return Boolean(liveFile) && resolve(liveFile!).toLowerCase() === deleteTarget.toLowerCase();
  });
  const wasActive = live === activeRuntime;
  const ownerAgentId = agentId ?? listItem?.agentId ?? agentIdFromSessionPath(deleteTarget);
  if (live) {
    // 删除意味着文件即将消失：不要把它全部历史顺手塞进复用缓存（删文件前的
    // 一次销毁不是「用户还会切回来」）。
    disposeRecord(live, { cacheForReopen: false });
  }
  recentSessionManagers.forget(deleteTarget);
  if (sessionTextIndex) {
    const textKey = sessionPathKey(deleteTarget);
    if (textKey in sessionTextIndex.files) {
      delete sessionTextIndex.files[textKey];
      sessionTextIndex.updatedAt = Date.now();
      scheduleSessionTextIndexSave();
    }
  }
  if (settings?.personal?.mainSessionPath && resolve(settings.personal.mainSessionPath).toLowerCase() === deleteTarget.toLowerCase()) {
    const { mainSessionPath: _dropped, ...restPersonal } = settings.personal;
    settings.personal = restPersonal;
  }
  const deleteRoot = ownerAgentId ? join(getAgentDir(), "chatanytime-sessions", ownerAgentId) : undefined;
  const teamLeadId = listItem?.id ?? readSessionHeaderId(deleteTarget) ?? sessionId;
  const failures: string[] = [];
  const fileError = await removePathIfExists(deleteTarget);
  if (fileError) failures.push(fileError);
  if (deleteRoot) {
    // 团队子会话按 Lead id 归档在 delegations/teams/<leadId>/；删会话要连带清掉，
    // 否则成员文件会变成永远没人引用的孤儿。header id 在文件删除前已读。
    for (const [path, recursive] of [
      [join(deleteRoot, "team-mode", `${teamLeadId}.json`), false],
      [join(deleteRoot, "delegations", "teams", teamLeadId), true],
      [join(deleteRoot, "todos", `${sessionId}.json`), false],
      [join(deleteRoot, "plans", `${sessionId}.json`), false],
      [join(deleteRoot, "computer-mode", `${sessionId}.json`), false],
      [join(deleteRoot, "checkpoints", `${sessionId}.jsonl`), false]
    ] as const) {
      const error = await removePathIfExists(path, recursive);
      if (error) failures.push(error);
    }
  }
  return {
    wasActive,
    deleted: !failures.some((failure) => failure === deleteTarget || failure.startsWith(`${deleteTarget}:`)),
    ...(failures.length > 0 ? { error: failures.join("；") } : {})
  };
}

/** 删除收尾：删掉当前活动会话时补空白会话，然后只刷新一次列表 + 推一次状态。 */
async function finishSessionDeletion(wasActive: boolean): Promise<void> {
  // 删除当前在用的会话后立即补一个空白会话，保持「当前话题」可用。
  // Personal 模式下必须走 ensurePersonalMainSession 保持总控轻工具集与主线绑定；
  // 工作台下若当前会话属于归档助手，新空白会话按未归档默认助手创建。
  const recreateAsPersonal = Boolean(
    settings?.personal?.enabled
    || currentAgent?.id === PERSONAL_BUILTIN_AGENT_ID
    || isPersonalHomeWorkspace(workspace)
  );
  if (wasActive && recreateAsPersonal) {
    await ensurePersonalMainSession({ activate: true, fresh: true });
  } else if (wasActive && workspace) {
    const freshAgent = currentAgent?.archived ? activeAgent() : currentAgent;
    if (freshAgent) {
      await createSession(SessionManager.create(workspace, agentWorkspaceSessionDir(getAgentDir(), freshAgent.id, workspace)), {
        agentOverride: freshAgent,
        workspaceOverride: workspace
      });
    }
  }
  await refreshSessions();
  emitState();
}

/**
 * IM 会话准备（`im.session.ensure`）：有 sessionPath 且文件在 → 按路径冷恢复并复用；
 * 否则新建（首条消息自动建会话，之后按绑定路径复用）。
 *
 * 纪律：**永不 throw**。命令级异常只会变成一条全局 error toast，而网关会一直等
 * `im.session.ready` —— 失败必须走 ready.error 回报。
 */
async function ensureImSession(command: Extract<RuntimeCommand, { type: "im.session.ensure" }>): Promise<void> {
  const { requestId, sessionKey } = command;
  const ready = (payload: { sessionId?: string; sessionPath?: string; created: boolean; error?: string; model?: string }): void => {
    post({ type: "im.session.ready", requestId, sessionKey, ...payload });
  };
  const imState = command.approvalTimeoutMs !== undefined ? { approvalTimeoutMs: command.approvalTimeoutMs } : {};
  const modelOf = (record: SessionRuntimeRecord): { model?: string } => record.session.model
    ? { model: `${record.session.model.provider}/${record.session.model.id}` }
    : {};
  try {
    // Personal 模式唯一主通道：直接复用/绑定个人总控共享主线（桌面与外部 Bot 共用一条会话）。
    // 当收到 /new（freshMain=true）时滚动全新主线并同步更新 mainSessionPath。
    if (command.personalPrimary === true && settings?.personal?.enabled === true) {
      const fresh = command.freshMain === true;
      const activateNewMain = fresh && Boolean(
        activeRuntime?.personalMode
        && settings?.personal?.mainSessionPath
        && activeRuntime.session.sessionManager.getSessionFile()
        && resolve(activeRuntime.session.sessionManager.getSessionFile()!).toLowerCase() === resolve(settings.personal.mainSessionPath).toLowerCase()
      );
      const record = await ensurePersonalMainSession({
        activate: activateNewMain,
        fresh,
        attachIm: { ...imState, sessionKey },
        accessMode: command.accessMode
      });
      ready({
        sessionId: record.session.sessionId,
        sessionPath: record.session.sessionManager.getSessionFile(),
        created: fresh,
        ...modelOf(record)
      });
      return;
    }
    const target = command.sessionPath ? resolve(command.sessionPath) : undefined;
    if (target) {
      // 1) 已是 live：直接把 im 标记挂上（会话可能在桌面端被打开过）。
      const live = [...liveSessions.values()].find((record) => {
        const file = record.session.sessionManager.getSessionFile();
        return Boolean(file) && resolve(file!).toLowerCase() === target.toLowerCase();
      });
      if (live) {
        live.im = { ...live.im, ...imState };
        ready({ sessionId: live.session.sessionId, sessionPath: target, created: false, ...modelOf(live) });
        return;
      }
      // 2) 文件在磁盘上：按归属冷恢复（skipActivate + unattended）。
      if (await pathExists(target)) {
        const header = readSessionHeaderLine(target);
        const headerCwd = header?.cwd?.trim() ? resolve(header.cwd) : undefined;
        const fallbackWorkspace = command.workspace && isAbsolute(command.workspace) ? resolve(command.workspace) : undefined;
        const recordWorkspace = headerCwd ?? fallbackWorkspace;
        const requestedAgentId = (command.agentId ?? "").trim() || currentAgent?.id || "default";
        const agent = resolveAutomationAgent(settings?.agents ?? [], requestedAgentId) ?? currentAgent ?? activeAgent();
        if (header?.id && recordWorkspace) {
          const recordRoot = agentWorkspaceSessionDir(getAgentDir(), agent.id, recordWorkspace);
          const agentRoot = join(getAgentDir(), "chatanytime-sessions", agent.id);
          const owned = sameSessionDir(recordRoot, dirname(target)) || pathIsWithin(agentRoot, target);
          if (owned) {
            const manager = acquireSessionManagerForReopen(target, recordRoot, recordWorkspace, agent.id).manager;
            await createSession(manager, {
              skipActivate: true,
              unattended: true,
              agentOverride: agent,
              workspaceOverride: recordWorkspace,
              accessModeOverride: command.accessMode,
              noGenerationGuard: true,
              im: imState
            });
            const record = liveSessions.get(manager.getSessionId());
            if (record) {
              ready({ sessionId: record.session.sessionId, sessionPath: target, created: false, ...modelOf(record) });
              return;
            }
            void post({ type: "log", level: "warn", message: `IM 会话冷恢复失败，改为新建：${target}` });
          } else {
            void post({ type: "log", level: "warn", message: `IM 绑定的会话不属于该助手/工作区，改为新建：${target}` });
          }
        }
      }
    }
    // 3) 新建会话（工作区取配置值，缺省跟随当前工作区）。
    const requestedWorkspace = command.workspace?.trim() ? (isAbsolute(command.workspace.trim()) ? resolve(command.workspace.trim()) : undefined) : workspace;
    if (!requestedWorkspace) throw new Error("还没有打开工作区，无法创建 IM 会话（请先在桌面端打开一个工作区）");
    try {
      if (!statSync(requestedWorkspace).isDirectory()) throw new Error("不是目录");
    } catch {
      throw new Error(`IM 会话的工作区不存在：${requestedWorkspace}`);
    }
    const requestedAgentId = (command.agentId ?? "").trim() || currentAgent?.id || "default";
    const agent = resolveAutomationAgent(settings?.agents ?? [], requestedAgentId) ?? currentAgent ?? activeAgent();
    const parsedKey = parseImSessionKey(sessionKey);
    if (!parsedKey) throw new Error(`会话键形状不合法：${sessionKey}`);
    const manager = SessionManager.create(requestedWorkspace, agentWorkspaceSessionDir(getAgentDir(), agent.id, requestedWorkspace));
    const newSessionId = manager.getSessionId();
    await createSession(manager, {
      skipActivate: true,
      unattended: true,
      agentOverride: agent,
      workspaceOverride: requestedWorkspace,
      accessModeOverride: command.accessMode,
      noGenerationGuard: true,
      sessionOrigin: { kind: "im", channelId: parsedKey.channelId, sessionKey, peerId: parsedKey.peerId },
      im: imState
    });
    const record = liveSessions.get(newSessionId);
    if (!record) throw new Error("IM 会话创建失败（模型运行时可能尚未初始化）");
    // 命名失败不阻塞：未持久化会话（首条助手消息前 JSONL 未落盘）的命名行为可能受限。
    try {
      manager.appendSessionInfo(command.title);
    } catch (error) {
      void post({ type: "log", level: "warn", message: `为 IM 会话命名「${command.title}」失败：${errorText(error)}` });
    }
    ready({ sessionId: newSessionId, sessionPath: manager.getSessionFile(), created: true, ...modelOf(record) });
  } catch (error) {
    ready({ created: false, error: errorText(error) });
  }
}

/** 访问模式的中文标签（与输入框里的菜单同口径）。 */
const ACCESS_MODE_LABELS: Record<string, string> = {
  "read-only": "只读",
  ask: "每次询问",
  workspace: "工作区访问",
  full: "完全访问"
};

/** Div 气泡档位的中文标签。 */
const DIV_MODE_LABELS: Record<string, string> = { off: "关", always: "全部回合", auto: "按场景" };

/**
 * 上下文中心的「当前配置块」：只用于标记定位与「本会话未注入」对照。
 *
 * 会话实况里冻结的文本由 context-inspection 从转录的 system sections 切出来；
 * 这里的重算文本只在某块当前开启、但本会话创建时没注入时给页面一个对照，绝不
 * 冒充成模型看到的内容（页面用 present=false 标注）。
 */
function currentPromptBlocks(record: SessionRuntimeRecord): contextInspection.ContextInspectionSource["currentBlocks"] {
  const loaded = workspaceResources.load(record.workspace);
  const groupMatch = record.personalMode ? undefined : resolveWorkspaceGroupContext(record.workspace);
  const groupBlock = groupMatch
    ? buildGroupContextPromptBlock({ group: groupMatch.group, workspace: record.workspace, isGroupHome: groupMatch.isGroupHome })
    : undefined;
  const projectBudget = record.groupMemoryStore ? MEMORY_SNAPSHOT_GROUPED_PROJECT_CHARS : MEMORY_SNAPSHOT_PROJECT_CHARS;
  const groupBudget = record.isGroupHome ? MEMORY_SNAPSHOT_GROUP_HOME_CHARS : MEMORY_SNAPSHOT_GROUP_CHARS;
  const workerUserPrefsMarkdown = (!record.personalMode && record.dispatchPermission)
    ? personalUserPrefsForWorker(record.agent.id)
    : undefined;
  const memoryBlock = settings?.memory?.enabled === false
    ? ""
    : [
        runtimeMemoryTools.buildMemorySystemPromptBlock(
          record.personalMode
            ? { personalMode: true }
            : groupMatch
              ? { hasGroup: true, groupName: groupMatch.group.name, isGroupHome: groupMatch.isGroupHome }
              : undefined
        ),
        runtimeMemoryTools.buildMultiMemorySnapshotBlock({
          projectMarkdown: record.workspaceMemoryStore?.snapshotMarkdown(projectBudget),
          groupMarkdown: record.groupMemoryStore?.snapshotMarkdown(groupBudget),
          groupName: groupMatch?.group.name ?? record.groupName,
          agentMarkdown: record.memoryStore.snapshotMarkdown(MEMORY_SNAPSHOT_AGENT_CHARS),
          ...(workerUserPrefsMarkdown ? { userPrefsMarkdown: workerUserPrefsMarkdown } : {})
        })
      ].filter(Boolean).join("\n\n");
  return {
    skills:
      buildSkillsSystemPromptBlock(
        runtimeSkills.activeSkillsFor(loaded.skillSummaries, record.agent, { includeComputerSkill: false })
      ) ?? "",
    orchestration: TOOL_ORCHESTRATION_PROMPT_BLOCK,
    output: OUTPUT_FORMAT_PROMPT_BLOCK,
    subagents: buildSubagentPromptBlock(loaded.subagents) ?? "",
    ...(groupBlock ? { group: groupBlock } : {}),
    memory: memoryBlock,
    div: buildDivModePrompt(
      record.personalMode
        ? (record.im?.imTurnActive ? "off" : record.agent.divMode)
        : (record.im ? "off" : record.agent.divMode)
    ) ?? ""
  };
}

/** 每回合尾部注入：与扩展里调用的是同一组构建器，文案不会漂。 */
function currentTurnInjections(record: SessionRuntimeRecord): { label: string; origin: string; text?: string }[] {
  const divMode = record.personalMode
    ? (record.im?.imTurnActive ? "off" : record.agent.divMode)
    : (record.im ? "off" : record.agent.divMode);
  const computerActive =
    !record.personalMode &&
    runtimeComputer.shouldActivateComputerTools({
      sessionEnabled: record.computerMode.enabled,
      globalEnabled: record.computerGlobalEnabled()
    });
  const computerSkill = computerActive
    ? runtimeSkills.findActiveComputerSkill(workspaceResources.load(record.workspace).skillSummaries, record.agent)
    : undefined;
  const computerGuide = computerActive
    ? runtimeComputer.buildComputerSkillReminder(
        computerSkill ? { name: computerSkill.name, filePath: computerSkill.filePath, description: computerSkill.description } : undefined
      )
    : undefined;
  const theme = buildUiThemeContextBlock(divMode, uiThemeContext);
  const reminder = buildDivModeReminder(divMode);
  return [
    { label: "电脑控制技能（联动模式）", origin: "runtime-computer · before_agent_start", ...(computerGuide ? { text: computerGuide } : {}) },
    { label: "界面主题（一行）", origin: "runtime-ui-theme · before_agent_start", ...(theme ? { text: theme } : {}) },
    { label: "Div 气泡合规重申", origin: "runtime-div-mode · always 档", ...(reminder ? { text: reminder } : {}) }
  ];
}

/** 运行参数行：只用能确定的事实，不猜 Pi 的内部状态。 */
function contextRuntimeRows(
  record: SessionRuntimeRecord,
  frozenSkills: number,
  currentSkills: number
): { label: string; value: string; note?: string; frozen?: boolean }[] {
  const session = record.session;
  const model = session.model;
  const divMode = record.personalMode
    ? (record.im?.imTurnActive ? "off" : record.agent.divMode)
    : (record.im ? "off" : record.agent.divMode);
  const enabledHooks = hookSummaries(record.workspace).filter((hook) => hook.enabled).length;
  const cacheHitRate = runtimeContextUsage.cacheHitRateFrom(record.cacheUsage);
  return [
    { label: "模型", value: model?.id ?? "—", ...(model ? { note: model.provider } : {}) },
    { label: "思考等级", value: session.thinkingLevel },
    { label: "上下文窗口", value: model?.contextWindow ? model.contextWindow.toLocaleString("en-US") : "—" },
    { label: "最大输出", value: model?.maxTokens ? model.maxTokens.toLocaleString("en-US") : "—" },
    { label: "访问模式", value: ACCESS_MODE_LABELS[settings?.accessMode ?? ""] ?? "—" },
    { label: "计划模式", value: record.planState.enabled ? "开" : "关" },
    {
      label: "Div 气泡",
      value: record.im ? "关（IM 会话）" : DIV_MODE_LABELS[divMode] ?? divMode,
      note: "静态规范按创建时档位冻结"
    },
    { label: "团队模式", value: record.teamMode.enabled ? "开" : "关" },
    { label: "电脑控制", value: record.computerMode.enabled ? "开" : "关" },
    { label: "记忆注入", value: settings?.memory?.enabled === false ? "关" : "开（项目库 + 助手库）", frozen: true },
    {
      label: "技能注入",
      value: `${frozenSkills} 个`,
      ...(currentSkills !== frozenSkills ? { note: `当前配置 ${currentSkills} 个` } : {}),
      frozen: true
    },
    { label: "钩子", value: settings?.hooks?.enabled === false ? "停用" : `启用 · ${enabledHooks} 条` },
    { label: "可中止 Shell", value: "是" },
    { label: "缓存命中", value: cacheHitRate == null ? "—" : `${Math.round(cacheHitRate * 10) / 10}%` }
  ];
}

async function handleCommand(command: RuntimeCommand): Promise<void> {
  switch (command.type) {
    case "initialize":
      await initialize(command);
      break;
    case "workspace.open": {
      // 工作区是路径身份：打开前必须真实存在且是目录（缺失路径不允许进入，避免
      // 建出一个永远不可写的会话）；分组级会话主目录按需自动创建。
      const targetWorkspace = resolve(command.path);
      const openingGroupHome = findGroupByHomeWorkspace(workspaceGroups, targetWorkspace);
      if (openingGroupHome) ensureWorkspaceGroupHomeDir(getAgentDir(), openingGroupHome.id);
      let info;
      try {
        info = statSync(targetWorkspace);
      } catch {
        throw new Error("工作区目录不存在，请重新选择或创建目录");
      }
      if (!info.isDirectory()) throw new Error("工作区路径不是目录");
      workspace = targetWorkspace;
      touchRecentWorkspace(workspace);
      // 跨助手打开该工作区最近的未归档会话（会话归属以 record.workspace 为准）；
      // 没有历史会话时用当前助手新建一个空白会话。
      const recent = pickRecentSession(currentSessions, workspace, {
        agents: settings?.agents ?? [],
        excludeArchivedAgents: true
      });
      if (recent) {
        try {
          await handleCommand({ type: "session.open", path: recent.path, agentId: recent.agentId, workspace });
          break;
        } catch (error) {
          // 列表可能来自索引水合（文件已被删）：失败退回新建，不让工作区打不开。
          void post({ type: "log", level: "warn", message: `恢复最近会话失败，已新建空白会话：${errorText(error)}` });
        }
      }
      const freshAgent = currentAgent?.archived ? activeAgent() : (currentAgent ?? activeAgent());
      await createSession(SessionManager.create(workspace, agentWorkspaceSessionDir(getAgentDir(), freshAgent.id, workspace)), {
        agentOverride: freshAgent,
        workspaceOverride: workspace
      });
      break;
    }
    case "workspace.forget": {
      // 只从最近列表移除，不碰任何会话文件。当前工作区被 forget 时回落到最近
      // 一个仍存在的工作区，其次默认工作区；绝不因为「非当前」把空目录卡死。
      const forgotKey = resolve(command.path).toLowerCase();
      recentWorkspaces = removeRecentWorkspace(recentWorkspaces, command.path);
      writeRecentWorkspaces(recentWorkspacesPath(), recentWorkspaces);
      annotateRecentWorkspaces();
      const forgettingActive = workspace !== undefined && resolve(workspace).toLowerCase() === forgotKey;
      if (forgettingActive) {
        const fallback = recentWorkspaces.map((item) => item.path).find((path) => {
          try { return statSync(path).isDirectory(); } catch { return false; }
        }) ?? resolveDefaultWorkspace(getAgentDir(), settings?.defaultWorkspace);
        const ensureFallback = resolve(fallback).toLowerCase() === resolveDefaultWorkspace(getAgentDir(), settings?.defaultWorkspace).toLowerCase()
          ? agentDefaultWorkspace()
          : fallback;
        if (!ensureFallback) throw new Error("没有可用的回落工作区，请先打开一个目录");
        workspace = ensureFallback;
        const recent = pickRecentSession(currentSessions, workspace, { agents: settings?.agents ?? [], excludeArchivedAgents: true });
        let opened = false;
        if (recent) {
          try {
            await handleCommand({ type: "session.open", path: recent.path, agentId: recent.agentId, workspace });
            opened = true;
          } catch (error) {
            void post({ type: "log", level: "warn", message: `恢复最近会话失败，已新建空白会话：${errorText(error)}` });
          }
        }
        if (!opened) {
          const freshAgent = currentAgent?.archived ? activeAgent() : (currentAgent ?? activeAgent());
          await createSession(SessionManager.create(workspace, agentWorkspaceSessionDir(getAgentDir(), freshAgent.id, workspace)), {
            agentOverride: freshAgent,
            workspaceOverride: workspace
          });
        }
      } else {
        emitState();
      }
      break;
    }
    case "workspace.group.save": {
      const outcome = saveWorkspaceGroup(workspaceGroups, command.group, { agentDir: getAgentDir() });
      workspaceGroups = annotateWorkspaceGroups(outcome.groups, getAgentDir());
      writeWorkspaceGroups(workspaceGroupsFilePath(getAgentDir()), workspaceGroups);
      ensureWorkspaceGroupHomeDir(getAgentDir(), outcome.saved.id);
      // 成员工作区若尚未进 recents，顺手补齐注解（但不覆盖排序）；刷新全量资源与记忆。
      workspaceResources.invalidate();
      syncSkills(workspace);
      syncCommands(workspace);
      refreshHooksConfig(workspace);
      refreshSubagents(workspace);
      rebuildMcpSummariesFromConfig();
      if (activeRuntime && !activeRuntime.personalMode) {
        const match = resolveWorkspaceGroupContext(activeRuntime.workspace);
        activeRuntime.groupId = match?.group.id;
        activeRuntime.groupName = match?.group.name;
        activeRuntime.isGroupHome = match?.isGroupHome;
        activeRuntime.groupMemoryStore = match ? groupMemoryStoreFor(match.group.id, match.group.name) : undefined;
        activeRuntime.mcpBridgeControl?.resync();
        watchMcpConfigFiles(activeRuntime);
      }
      refreshMemory();
      emitResourceCatalog();
      emitState();
      break;
    }
    case "workspace.group.delete": {
      const outcome = deleteWorkspaceGroup(workspaceGroups, command.groupId);
      if (!outcome.removed) throw new Error("找不到要删除的工作区分组");
      workspaceGroups = annotateWorkspaceGroups(outcome.groups, getAgentDir());
      writeWorkspaceGroups(workspaceGroupsFilePath(getAgentDir()), workspaceGroups);
      const cachedStore = groupMemoryStores.get(command.groupId);
      if (cachedStore) {
        groupMemoryStores.delete(command.groupId);
        try { cachedStore.close(); } catch { /* ignore */ }
      }
      workspaceResources.invalidate();
      syncSkills(workspace);
      syncCommands(workspace);
      refreshHooksConfig(workspace);
      refreshSubagents(workspace);
      rebuildMcpSummariesFromConfig();
      if (activeRuntime && activeRuntime.groupId === command.groupId) {
        activeRuntime.groupId = undefined;
        activeRuntime.groupName = undefined;
        activeRuntime.isGroupHome = undefined;
        activeRuntime.groupMemoryStore = undefined;
        activeRuntime.mcpBridgeControl?.resync();
        watchMcpConfigFiles(activeRuntime);
      }
      refreshMemory();
      emitResourceCatalog();
      emitState();
      break;
    }
    case "workspace.group.assign": {
      const targetGroupId = command.groupId?.trim() || undefined;
      workspaceGroups = annotateWorkspaceGroups(
        assignWorkspaceToGroup(workspaceGroups, command.workspace, targetGroupId),
        getAgentDir()
      );
      writeWorkspaceGroups(workspaceGroupsFilePath(getAgentDir()), workspaceGroups);
      workspaceResources.invalidate();
      syncSkills(workspace);
      syncCommands(workspace);
      refreshHooksConfig(workspace);
      refreshSubagents(workspace);
      rebuildMcpSummariesFromConfig();
      if (activeRuntime && !activeRuntime.personalMode) {
        const match = resolveWorkspaceGroupContext(activeRuntime.workspace);
        activeRuntime.groupId = match?.group.id;
        activeRuntime.groupName = match?.group.name;
        activeRuntime.isGroupHome = match?.isGroupHome;
        activeRuntime.groupMemoryStore = match ? groupMemoryStoreFor(match.group.id, match.group.name) : undefined;
        activeRuntime.mcpBridgeControl?.resync();
        watchMcpConfigFiles(activeRuntime);
      }
      refreshMemory();
      emitResourceCatalog();
      emitState();
      break;
    }
    case "workspace.group.newSession": {
      const targetGroup = workspaceGroups.find((item) => item.id === command.groupId);
      if (!targetGroup) throw new Error("找不到目标工作区分组");
      const homeDir = ensureWorkspaceGroupHomeDir(getAgentDir(), targetGroup.id);
      await handleCommand({
        type: "session.new",
        workspace: homeDir,
        ...(command.agentId ? { agentId: command.agentId } : {}),
        ...(command.requestId ? { requestId: command.requestId } : {}),
        ...(command.activate !== undefined ? { activate: command.activate } : {})
      });
      break;
    }
    case "session.new": {
      const claim = command.requestId ? sessionNewClaims.get(command.requestId) : undefined;
      if (claim?.cancelled) throw new Error("新话题创建已取消");
      const activateNew = command.activate !== false;
      const targetWorkspace = command.workspace ? resolve(command.workspace) : workspace;
      if (!targetWorkspace) throw new Error("请先打开工作区，再新建话题");
      const newGroupHome = findGroupByHomeWorkspace(workspaceGroups, targetWorkspace);
      if (newGroupHome) ensureWorkspaceGroupHomeDir(getAgentDir(), newGroupHome.id);
      let targetInfo;
      try {
        targetInfo = statSync(targetWorkspace);
      } catch {
        throw new Error("工作区目录不存在，只能查看历史；请重新打开或新建工作区");
      }
      if (!targetInfo.isDirectory()) throw new Error("工作区路径不是目录");
      const targetAgent = command.agentId
        ? settings?.agents.find((agent) => agent.id === command.agentId && !agent.archived)
        : (currentAgent?.archived ? activeAgent() : currentAgent);
      if (!targetAgent) throw new Error("目标助手不存在或已归档");
      const previousWorkspace = workspace;
      const previousActive = activeRuntime;
      if (activateNew) {
        workspace = targetWorkspace;
        touchRecentWorkspace(targetWorkspace);
      }
      // Always a fresh session id: the previously active session is parked and
      // keeps running, so a busy turn never blocks starting a new topic.
      const manager = SessionManager.create(targetWorkspace, agentWorkspaceSessionDir(getAgentDir(), targetAgent.id, targetWorkspace));
      const newSessionId = manager.getSessionId();
      await createSession(manager, {
        agentOverride: targetAgent,
        workspaceOverride: targetWorkspace,
        inheritComputerMode: activeRuntime?.computerMode.enabled === true,
        inheritTeamMode: activeRuntime?.teamMode.enabled === true,
        ...(activateNew ? {} : { skipActivate: true, noGenerationGuard: true }),
        ...(claim ? { isCancelled: () => claim.cancelled } : {})
      });
      const createdInStore = liveSessions.has(newSessionId) && (!activateNew || activeRuntime?.session.sessionId === newSessionId);
      const resolution = sessionNewResolution(createdInStore, claim?.cancelled === true);
      if (resolution === "cancelled") {
        if (activateNew && activeRuntime === previousActive && workspace === targetWorkspace) workspace = previousWorkspace;
        throw new Error("新话题创建已取消");
      }
      if (command.requestId) {
        // 创建已完成后的取消不回滚现有话题；只有实际激活成功才返回成功回执。
        if (resolution !== "created") {
          throw new Error("新话题未能创建或已被其他操作取代");
        }
        post({ type: "session.new-result", requestId: command.requestId, ok: true, sessionId: newSessionId });
      }
      break;
    }
    case "session.open": {
      const target = resolve(command.path);
      if (!target.toLowerCase().endsWith(".jsonl")) throw new Error("只能打开会话文件");
      // 0) 请求合并：票根只在消息入口登记（见 parentPort.on("message")）。已过期
      //    且未开始的请求直接跳过——用户已经切走，新目标会接管 opening 提示，
      //    这里既不解析也不报错。内部递归的 session.open 没有票根，顺序不变。
      const ticket = sessionOpenTickets.get(command);
      if (ticket && !sessionOpenCoordinator.begin(ticket.seq)) break;
      // 1) 已 live：直接激活（不重建，保留运行中的回合）；背景格不激活。
      const fileLive = [...liveSessions.values()].find((candidate) => {
        const liveFile = candidate.session.sessionManager.getSessionFile();
        return Boolean(liveFile) && resolve(liveFile!).toLowerCase() === target.toLowerCase();
      });
      if (fileLive) {
        if (command.activate === false) break;
        // 接管上一次冷开遗留的 opening 提示（见 pendingOpeningHintPath）：本目标
        // 的状态帧才是它的收尾依据，否则那一行会一直转到 15s 兜底。同目标不必重发。
        if (pendingOpeningHintPath) {
          if (pendingOpeningHintPath !== target.toLowerCase()) post({ type: "session.opening", path: target });
          pendingOpeningHintPath = undefined;
        }
        activate(fileLive);
        // 锁定主线：查阅过往主线或临时支线绝不覆盖 settings.personal.mainSessionPath（仅在尚未建立主线且非支线时兜底初始化）。
        if (fileLive.personalMode && !settings?.personal?.mainSessionPath && !(fileLive.origin?.kind === "personal" && fileLive.origin.role === "side")) {
          syncPersonalMainSessionPointer(fileLive.session.sessionManager.getSessionFile(), fileLive.session.sessionId);
        }
        emitState();
        break;
      }
      const fileExists = await pathExists(target);
      const header = fileExists ? readSessionHeaderLine(target) : undefined;
      // 2) 归属解析：会话可能属于任意助手（含已归档助手与内置 Personal 总控）；
      //    路径必须在该助手的会话根下。优先使用摘要/live，索引水合的行也能命中。
      const scopes = await allSessionScopes();
      const owner = resolveSessionOwner(target, scopes, {
        summaries: currentSessions,
        live: [...liveSessions.values()].flatMap((record) => {
          const path = record.session.sessionManager.getSessionFile();
          return path ? [{ path, agentId: record.agent.id }] : [];
        })
      });
      if (!owner) throw new Error("会话不属于任何已配置的助手，无法打开");
      const summary = currentSessions.find((item) => resolve(item.path).toLowerCase() === target.toLowerCase());
      const recordWorkspace = resolve(header?.cwd || (summary?.workspace && summary.workspace !== "未知工作区" ? summary.workspace : "") || command.workspace || "");
      if (!recordWorkspace) throw new Error("会话缺少工作区信息，无法打开");
      const isPersonalTarget = isPersonalSessionTarget(target, owner.agentId, recordWorkspace, summary);
      const ownerAgent: AgentProfile = isPersonalTarget
        ? runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], settings?.personal)
        : settings?.agents.find((agent) => agent.id === owner.agentId)
          ?? { ...createDefaultAgent(), id: owner.agentId, name: owner.agentName, archived: true };
      const recordRoot = agentWorkspaceSessionDir(getAgentDir(), owner.agentId, recordWorkspace);
      const ownerRoot = join(getAgentDir(), "chatanytime-sessions", owner.agentId);
      if (!sameSessionDir(recordRoot, dirname(target)) && !owner.dirs.some((dir) => sameSessionDir(dir, dirname(target)) || pathIsWithin(dir, target)) && !pathIsWithin(ownerRoot, target)) {
        throw new Error("会话路径与工作区不匹配");
      }
      if (!fileExists) throw new Error("该会话文件不存在（未发过消息的空话题或已被移除）");
      if (command.activate === false) {
        // 分屏背景格 / 指定不激活：不参与前台淘汰，也不碰全局镜像（原语义）。
        const acquisition = acquireSessionManagerForReopen(target, recordRoot, recordWorkspace, owner.agentId, header);
        await createSession(acquisition.manager, {
          skipActivate: true,
          agentOverride: ownerAgent,
          workspaceOverride: recordWorkspace,
          ...(isPersonalTarget ? { personalMode: true, sessionOrigin: { kind: "personal" as const } } : {})
        });
        break;
      }
      post({ type: "session.opening", path: target, ...(header?.id ? { sessionId: header.id } : {}) });
      pendingOpeningHintPath = target.toLowerCase();
      // 2) 进入昂贵同步解析前的让出点：连续点击的新意图有机会在这里被看见。
      //    只对**前台可取消**打开启用（内部递归恢复没有票根，保持原调度语义）。
      if (ticket) {
        await yieldToEventLoop();
        if (ticket.isSuperseded()) break;
      }
      // 3) manager 获取（缓存未命中时是一次同步整文件解析）。
      const acquisition = acquireSessionManagerForReopen(target, recordRoot, recordWorkspace, owner.agentId, header);
      // 4) 解析后再次让出并检查：过期请求不再做后面的整套装配（缓存/释放都
      //    只碰这一份 manager，不触碰任何现有会话）。
      if (ticket) {
        await yieldToEventLoop();
        if (ticket.isSuperseded()) {
          // 提示不在这里清：它要留给接管的新目标（见 pendingOpeningHintPath）。
          releaseUnusedSessionManager(acquisition, target, recordWorkspace, owner.agentId);
          break;
        }
      }
      // 准备阶段不再预写全局 workspace：record 的上下文全部走显式 override，
      // 成功提交时由 activate(record) 统一更新（被取代/失败不留痕）。
      await createSession(acquisition.manager, {
        agentOverride: ownerAgent,
        workspaceOverride: recordWorkspace,
        ...(isPersonalTarget
          ? {
              personalMode: true,
              sessionOrigin: summary?.origin?.kind === "personal" ? summary.origin : { kind: "personal" as const }
            }
          : {}),
        ...(ticket ? { isCancelled: () => ticket.isSuperseded() } : {}),
        // 装配中途被取代（还没进 SDK）：manager 没被任何会话用过，回缓存等下一次。
        onAbandoned: (stage) => {
          if (stage === "prepared") releaseUnusedSessionManager(acquisition, target, recordWorkspace, owner.agentId);
        }
      });
      // 查阅历史 Personal 会话或临时支线时不覆盖 mainSessionPath，避免拽偏手机端主线同步。
      if (isPersonalTarget && activeRuntime?.personalMode && !settings?.personal?.mainSessionPath && !(summary?.origin?.kind === "personal" && summary.origin.role === "side")) {
        syncPersonalMainSessionPointer(target, activeRuntime.session.sessionId);
      }
      pendingOpeningHintPath = undefined;
      break;
    }
    case "session.focus": {
      const targetId = command.sessionId.trim();
      if (!targetId) break;
      const live = liveSessions.get(targetId);
      if (live) {
        activate(live);
        if (live.personalMode && !settings?.personal?.mainSessionPath && !(live.origin?.kind === "personal" && live.origin.role === "side")) {
          syncPersonalMainSessionPointer(live.session.sessionManager.getSessionFile(), live.session.sessionId);
        }
        emitState();
        const livePath = live.session.sessionManager.getSessionFile();
        post({
          type: "session.focused",
          sessionId: live.session.sessionId,
          ...(livePath ? { path: livePath } : {}),
          workspace: live.workspace
        });
        break;
      }
      let targetPath: string | undefined;
      let targetWorkspace: string | undefined;
      let targetAgentId: string | undefined;
      const summary = currentSessions.find((item) => item.id === targetId);
      if (summary) {
        targetPath = summary.path;
        targetWorkspace = summary.workspace && summary.workspace !== "未知工作区" ? summary.workspace : undefined;
        targetAgentId = summary.agentId;
      } else {
        const run = automationRuns.find((entry) => entry.sessionId === targetId);
        if (run?.agentId) {
          targetPath = await findSessionFileById(await agentSessionDirectories(run.agentId), targetId);
          if (targetPath) {
            targetWorkspace = run.workspace;
            targetAgentId = run.agentId;
          }
        }
        if (!targetPath) {
          const scopes = await allSessionScopes();
          for (const scope of scopes) {
            const found = await findSessionFileById(scope.dirs, targetId);
            if (found) {
              targetPath = found;
              targetAgentId = scope.agentId;
              break;
            }
          }
        }
      }
      if (!targetPath) {
        if (!command.silent) post({ type: "error", message: "对应会话不存在（可能尚未持久化或已被删除）" });
        else post({ type: "log", level: "info", message: `点击通知跳转失败：未找到会话 ${targetId}` });
        break;
      }
      try {
        await handleCommand({
          type: "session.open",
          path: targetPath,
          ...(targetWorkspace ? { workspace: targetWorkspace } : {}),
          ...(targetAgentId ? { agentId: targetAgentId } : {})
        });
        const focusedRecord = liveSessions.get(targetId) ?? activeRuntime;
        if (focusedRecord && focusedRecord.session.sessionId === targetId) {
          post({
            type: "session.focused",
            sessionId: targetId,
            path: focusedRecord.session.sessionManager.getSessionFile() ?? targetPath,
            workspace: focusedRecord.workspace
          });
        }
      } catch (error) {
        if (!command.silent) throw error;
        post({ type: "log", level: "warn", message: `点击通知跳转会话失败：${errorText(error)}` });
      }
      break;
    }
    case "session.search": {
      const requestId = command.requestId;
      latestSessionSearchRequest = requestId;
      // 搜全部助手的会话（与全局列表同源），元数据直接复用摘要，不重复读盘。
      const sessions = command.showAutomation === true
        ? [...currentSessions]
        : currentSessions.filter((session) => !isAutomationSessionSummary(session));
      if (!sessionTextIndex) sessionTextIndex = loadSessionTextIndex(sessionTextIndexPath());
      try {
        let changed = false;
        for (const session of sessions) {
          // 新查询已在路上：旧扫描立刻收手，不抢事件循环也不再回推结果。
          if (latestSessionSearchRequest !== requestId) return;
          if (updateSessionTextEntry(sessionTextIndex, session.path)) changed = true;
          // 每个文件后都让出一次：单个大文件的同步读可能几十到几百毫秒，
          // 十几个文件连读会把事件循环按住一秒以上；setImmediate 的开销可以忽略。
          await yieldToEventLoop();
        }
        if (latestSessionSearchRequest !== requestId) return;
        if (changed) {
          pruneSessionTextIndex(sessionTextIndex, MAX_INDEX_CHARS);
          scheduleSessionTextIndexSave();
        }
        const hits = searchSessionText(sessionTextIndex, sessions, command.query);
        post({ type: "session.search-result", requestId, hits, scanned: sessions.length, total: sessions.length, done: true });
      } catch (error) {
        post({ type: "session.search-result", requestId, hits: [], scanned: 0, total: sessions.length, done: true, error: errorText(error) });
      }
      break;
    }
    case "session.inspect": {
      const requestId = command.requestId;
      let record: SessionRuntimeRecord;
      try {
        record = resolveTargetRecord(command.sessionId);
      } catch (error) {
        post({ type: "session.inspect-result", requestId, ...(command.sessionId ? { sessionId: command.sessionId } : {}), error: errorText(error) });
        break;
      }
      const session = record.session;
      try {
        // 冻结的技能个数从真实 preamble 里数：当前配置可能已经变了，页面要能对照。
        const folded = contextInspection.foldSystemPromptSections(session.state.messages);
        const frozenSkills = (folded.preamble.match(/^- \/skill:/gmu) ?? []).length;
        const loaded = workspaceResources.load(record.workspace);
        const currentSkills = runtimeSkills.activeSkillsFor(loaded.skillSummaries, record.agent, { includeComputerSkill: false }).length;
        const model = session.model;
        let usage: { tokens: number | null; contextWindow: number; percent: number | null; cacheHitRate: number | null } | undefined;
        try {
          const official = session.getContextUsage();
          usage = official ? { ...official, cacheHitRate: runtimeContextUsage.cacheHitRateFrom(record.cacheUsage) } : undefined;
        } catch {
          usage = undefined;
        }
        const inspection = contextInspection.buildContextInspection({
          at: Date.now(),
          sessionId: session.sessionId,
          agent: { id: record.agent.id, name: record.agent.name, systemPrompt: record.agent.systemPrompt, divMode: record.agent.divMode },
          ...(model
            ? {
                model: {
                  provider: model.provider,
                  id: model.id,
                  ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
                  ...(model.maxTokens ? { maxTokens: model.maxTokens } : {})
                }
              }
            : {}),
          thinkingLevel: session.thinkingLevel,
          ...(usage ? { usage } : {}),
          systemPrompt: session.systemPrompt,
          messages: session.state.messages,
          declaredTools: session.state.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })),
          registryTools: session.getAllTools().map((tool) => ({
            name: tool.name,
            exposure: tool.exposure,
            ...(tool.sourceInfo ? { sourceInfo: { path: tool.sourceInfo.path } } : {}),
            ...(tool.promptGuidelines ? { promptGuidelines: tool.promptGuidelines } : {})
          })),
          currentBlocks: currentPromptBlocks(record),
          turnInjections: currentTurnInjections(record),
          runtime: contextRuntimeRows(record, frozenSkills, currentSkills)
        });
        post({ type: "session.inspect-result", requestId, sessionId: session.sessionId, inspection });
      } catch (error) {
        post({ type: "session.inspect-result", requestId, sessionId: session.sessionId, error: errorText(error) });
      }
      break;
    }
    case "session.rename": {
      const renameTarget = resolve(command.path);
      if (!renameTarget.toLowerCase().endsWith(".jsonl")) throw new Error("只能重命名会话文件");
      const ownerAgentId = await ownerAgentIdForSessionPath(renameTarget);
      const liveTarget = [...liveSessions.values()].find((record) => {
        const file = record.session.sessionManager.getSessionFile();
        return Boolean(file) && resolve(file!).toLowerCase() === renameTarget.toLowerCase();
      });
      if (liveTarget) liveTarget.session.sessionManager.appendSessionInfo(command.title);
      else SessionManager.open(renameTarget).appendSessionInfo(command.title);
      await refreshSessions([ownerAgentId]);
      emitState();
      break;
    }
    case "session.pin": {
      const pinTarget = resolve(command.path);
      await ownerAgentIdForSessionPath(pinTarget);
      if (settings) {
        // 集合更新走匹配键（分隔符/大小写归一）：旧实现按字面量 includes 判断，
        // 列表里回来的路径写法与落盘时的写法只要不一致，就会置顶出两条同义记录、
        // 取消置顶又删不掉。
        settings = { ...settings, pinnedSessionPaths: togglePinnedSessionPath(settings.pinnedSessionPaths, command.path, command.pinned) };
      }
      await refreshSessions();
      emitState();
      break;
    }
    case "session.archive": {
      // 归档是「用户动作」的落盘（同 pin）：接受任意助手会话根下的路径，
      // 但必须能解析出归属（含已归档助手的会话）。
      const accepted: string[] = [];
      const touchedAgents = new Set<string>();
      for (const path of command.paths) {
        const target = resolve(path);
        if (!target.toLowerCase().endsWith(".jsonl")) continue;
        try {
          const ownerAgentId = await ownerAgentIdForSessionPath(target);
          accepted.push(target);
          touchedAgents.add(ownerAgentId);
        } catch {
          // 无法归属的路径不写入归档集合（宁可不操作，也不污染 settings）。
        }
      }
      if (accepted.length === 0) throw new Error("没有可归档的会话");
      if (settings) {
        settings = { ...settings, archivedSessionPaths: setArchivedSessionPaths(settings.archivedSessionPaths, accepted, command.archived) };
      }
      await refreshSessions([...touchedAgents]);
      emitState();
      break;
    }
    case "session.delete": {
      const deleteTarget = resolve(command.path);
      if (!deleteTarget.toLowerCase().endsWith(".jsonl")) throw new Error("只能删除会话文件");
      const ownerAgentId = await ownerAgentIdForSessionPath(deleteTarget);
      const { wasActive, deleted, error } = await deleteSessionByPath(deleteTarget, ownerAgentId);
      if (!deleted) throw new Error(`会话删除失败：${error ?? "未知错误"}`);
      if (error) post({ type: "error", message: `会话已删除，但部分附属数据清理失败：${error}` });
      await finishSessionDeletion(wasActive);
      break;
    }
    case "session.deleteMany": {
      // 批量删除（归档区清理出口）：一条命令删多条，期间**不做**列表重建。
      // 失败不伪装成功：逐条汇总真实 deleted/error，结束后显式报告失败数。
      let anyActiveDeleted = false;
      let deletedCount = 0;
      const failures: string[] = [];
      for (const path of command.paths) {
        const deleteTarget = resolve(path);
        if (!deleteTarget.toLowerCase().endsWith(".jsonl")) { failures.push(`${deleteTarget}：不是会话文件`); continue; }
        let ownerAgentId: string;
        try {
          ownerAgentId = await ownerAgentIdForSessionPath(deleteTarget);
        } catch (error) {
          failures.push(`${deleteTarget}：${errorText(error)}`);
          continue;
        }
        const { wasActive, deleted, error } = await deleteSessionByPath(deleteTarget, ownerAgentId);
        anyActiveDeleted = anyActiveDeleted || wasActive;
        if (deleted) deletedCount += 1;
        else failures.push(`${deleteTarget}：${error ?? "未知错误"}`);
        if (deleted && error) failures.push(`${deleteTarget}（附属数据）：${error}`);
      }
      if (deletedCount === 0) throw new Error(`没有成功删除任何会话${failures.length ? `（失败 ${failures.length}）` : ""}`);
      await finishSessionDeletion(anyActiveDeleted);
      if (failures.length > 0) post({ type: "error", message: `已删除 ${deletedCount} 个会话，失败 ${failures.length} 个：${failures.slice(0, 3).join("；")}` });
      break;
    }
    case "state.sync": {
      // 订阅建立前可能错过若干增量帧：以全量重建基线，并让 renderer 用同一份
      // 全量覆盖本地快照（幂等；只在启动/重载时调用一次）。
      activeEmit.reset();
      emitActiveSnapshot();
      for (const sessionId of renderedSessions) {
        const record = liveSessions.get(sessionId);
        if (record && record !== activeRuntime) emitPaneSnapshot(record, true);
      }
      break;
    }
    case "workspace.recheck": {
      // 轻量目录复检：绝不重置 activeEmit 基线，只在目录可用性（readOnlyReason）真实变化时推送增量帧。
      const target = command.sessionId ? liveSessions.get(command.sessionId) : activeRuntime;
      if (!target) break;
      const previous = target.readOnlyReason;
      const next = readOnlyReasonFor(target.workspace, { force: true });
      if (next === previous) break;
      target.readOnlyReason = next;
      if (target === activeRuntime) emitActiveSnapshot();
      else if (renderedSessions.has(target.session.sessionId)) emitPaneSnapshot(target, false);
      break;
    }
    case "state.recover": {
      // 定向全量恢复：receiver 的基线缺失/不匹配时只为了**这一个** active 会话回到
      // 可继续差分的状态。绝不广播别的会话、也绝不把旧恢复帧当成当前会话：
      // 目标已经切走（不再 active）时安静丢弃——接收端会按 requestId/sessionId 过期处理。
      if (!command.requestId || !command.sessionId) break;
      const target = liveSessions.get(command.sessionId);
      if (!target || target !== activeRuntime) break;
      const next = snapshot();
      if (next.sessionId !== command.sessionId) break;
      const frame = activeEmit.plan(next, { forceFull: true });
      if (!frame || frame.type !== "state") break;
      post({ type: "state.recovery", requestId: command.requestId, sessionId: command.sessionId, snapshot: frame.snapshot });
      break;
    }
    case "session.watch": {
      if (!command.watch) {
        renderedSessions.delete(command.sessionId);
        pendingWatchSessions.delete(command.sessionId);
        hiddenPaneSessions.delete(command.sessionId);
        lastPaneEmit.delete(command.sessionId);
        const watched = liveSessions.get(command.sessionId);
        if (watched?.paneFlushTimer) {
          clearTimeout(watched.paneFlushTimer);
          watched.paneFlushTimer = undefined;
        }
        break;
      }
      const record = liveSessions.get(command.sessionId);
      renderedSessions.add(command.sessionId);
      if (command.hidden) {
        // 隐藏格：只登记模式，不推帧（渲染端仍有旧 paneStates，恢复可见时补水合）。
        hiddenPaneSessions.add(command.sessionId);
        if (record?.paneFlushTimer) {
          clearTimeout(record.paneFlushTimer);
          record.paneFlushTimer = undefined;
        }
        break;
      }
      if (hiddenPaneSessions.delete(command.sessionId) && record) {
        // 从隐藏切回可见：补推一帧全量，补上隐藏期间错过的更新。
        emitPaneSnapshot(record, true);
        break;
      }
      if (record) {
        // 立即推一帧全量，格子无需等该会话的下一个事件即可水合。
        emitPaneSnapshot(record, true);
      } else {
        // 会话还没 live（启动恢复逐格打开中）：挂起，createSession 后补挂。
        pendingWatchSessions.add(command.sessionId);
      }
      break;
    }
    case "session.invoke": {
      const prompt = runtimeInvocationPrompt(command.invocations, command.text, resolveTargetRecord(command.sessionId));
      await handleCommand({ type: "session.prompt", text: prompt, attachments: command.attachments, sessionId: command.sessionId });
      break;
    }
    case "session.prompt": {
      const record = resolveTargetRecord(command.sessionId);
      assertSessionWritable(record);
      if (record.personalMode && command.text.trimStart().startsWith("@") && !runActive(record)) {
        const handledDirect = await tryHandlePersonalDirectMention(record, command.text, "desktop", command.attachments, command.directWorkspace);
        if (handledDirect) break;
      }
      if (!record.session.model) throw new Error("请先配置并选择模型，再发送消息");
      const prompt = await preparePromptPayload(command.text, command.attachments, record.workspace);
      if (runActive(record)) throw new Error(record.busy ? "当前话题正在执行，请等待完成或停止后再发送" : "上一回合仍在收尾（自动重试 / 压缩上下文），请稍候再发送");
      if (prompt.images.length && !hasImageInput(record.session.model)) {
        if (!visionModel) throw new Error("当前模型不支持图片输入，请先切换多模态模型，或在设置的模型服务中启用视觉识别");
        appendVisionHint(prompt);
      }
      // dsh 式回合边界寿命（todo-plan-clears-on-next-turn）：显式发起新消息 =
      // 新任务周期，上一单的待办清单翻篇清空（写盘 + 广播），避免陈旧清单跨
      // 回合悬挂误导「本轮在做什么」。排队注入（followUp/steering，同一 agent
      // run 的延续）与 regenerate（重跑当前任务）不算边界、不清。
      if (record.todoStore.list().length > 0) record.todoStore.replaceAll([]);
      // 用户在聊天窗手动发消息接管会话时，清除后台上报任务的通知抑制标记，恢复正常通知。
      record.hookNotifySuppressedReason = undefined;
      record.busy = true;
      record.status = "CA 正在工作";
      record.abortRequested = false;
      record.runStatus = "running";
      patchSessionRunStatus(record);
      beginTurn(record);
      emitState();
      emitPaneStateFor(record);
      void record.session.prompt(prompt.text, prompt.images.length ? { images: prompt.images } : undefined).catch((error) => {
        // The record may have been parked (still live — update it so the dot
        // resolves) or torn down (workspace removal — nothing left to update).
        if (!liveSessions.has(record.session.sessionId)) return;
        flushTurnSkillUsage(record);
        completeTurn(record);
        record.busy = false;
        record.status = "请求失败";
        setTerminalRunStatus(record, "failed");
        post({ type: "error", message: errorText(error) });
        emitState();
        emitPaneStateFor(record);
        scheduleSessionsRefresh();
      });
      break;
    }
    case "session.queue.add": {
      const record = resolveTargetRecord(command.sessionId);
      assertSessionWritable(record);
      if (!record.session.model) throw new Error("请先配置并选择模型，再发送消息");
      const queueText = command.invocations?.length
        ? runtimeInvocationPrompt(command.invocations, command.text, record)
        : command.text;
      const prompt = await preparePromptPayload(queueText, command.attachments, record.workspace);
      // Pi 的队列显示数组按非空文本寻址移除：空串会残留成幽灵队列项，之后任何
      // 整队重建还会把它（含图片）重新入队重复投递。纯图片排队没有正文时补一个
      // 占位文本（与文件附件折叠为路径清单同理，正文只进显示/注入，图仍完整）。
      const queueMessage = queuedMessageText(prompt.text, prompt.images.length);
      // 图片排队与直接发送同口径：模型不支持图片输入时给 recognize_images 提示
      // （不入队列拒绝——Pi 的 followUp 队列原生保存带图消息）。
      if (prompt.images.length && !hasImageInput(record.session.model)) {
        if (!visionModel) throw new Error("当前模型不支持图片输入，请先切换多模态模型，或在设置的模型服务中启用视觉识别");
        appendVisionHint(prompt);
      }
      if (runActive(record)) {
        // followUp 语义：本轮回复自然结束后，该消息（含图片）作为下一轮 user
        // 消息注入。Pi 队列本体完整保存带图消息；record.followUpImages 镜像与
        // Pi 的文本数组 index 对齐，供快照展示与整队重建时图片重放。
        await record.session.prompt(queueMessage, { streamingBehavior: "followUp", ...(prompt.images.length ? { images: prompt.images } : {}) });
        if (prompt.images.length) record.followUpImages.push(prompt.images);
      } else {
        // 排队瞬间回合恰好结束：直接按普通消息发送，避免消息滞留队列。文件附件
        // 已折叠进 prompt.text，只回传图片附件，防第二次折叠；hint 先剥一次让
        // session.prompt 管线重新追加，避免重复拼接。
        const strippedQueue = stripTrailingImageAttachmentsBlock(runtimeVision.stripVisionHint(queueMessage));
        await handleCommand({
          type: "session.prompt",
          text: strippedQueue.text,
          attachments: prompt.images.length ? imageAttachmentsFrom(prompt.images, strippedQueue.imagePaths) : undefined,
          sessionId: command.sessionId
        });
      }
      emitState();
      emitPaneStateFor(record);
      break;
    }
    case "session.queue.sendNow":
    case "session.queue.remove": {
      const record = command.sessionId ? liveSessions.get(command.sessionId) : activeRuntime;
      if (!record) break;
      if (command.type === "session.queue.sendNow") assertSessionWritable(record);
      const sendNow = command.type === "session.queue.sendNow";
      const state = alignQueueState(record.session.getSteeringMessages(), record.session.getFollowUpMessages(), record);
      // 快照与点击之间队列可能已投递/变动：text 校验失败即拒绝，防止误伤相邻消息。
      const outcome: PromoteOutcome = sendNow
        ? promoteQueueMessage(state, command.kind, command.index, command.text, runActive(record))
        : { state: removeQueueMessage(state, command.kind, command.index, command.text), target: undefined };
      // 图片镜像跟随新队列（Pi 队列由 clearQueue + 重放重建；无图项为空数组）。
      record.steeringImages = outcome.state.steeringImages;
      record.followUpImages = outcome.state.followUpImages;
      // Pi 队列没有单项编辑 API：整队清空后按原顺序重建（sendNow 把目标提升为
      // steering，在当前回合下一次模型调用前插入，无需中断工具执行）。
      record.session.clearQueue();
      for (const item of replayQueueArgs(outcome.state)) {
        if (item.images.length) {
          await record.session[item.kind === "steering" ? "steer" : "followUp"](item.text, item.images);
        } else {
          await record.session[item.kind === "steering" ? "steer" : "followUp"](item.text);
        }
      }
      // 用户在聊天里「立即发送」：叫醒等团队事件的 Lead，让新指令尽快进模型
      // （团队工具事件自身不叫醒等待者，见 TeamRuntime.notify / notifyActivity）。
      if (sendNow) record.teamRuntime?.wakeForUserInput();
      if (sendNow && !runActive(record) && outcome.target) {
        // 回合已结束（如失败收尾后队列仍在）：立即发送退化为直接开新回合，
        // 目标带图时还原为附件载荷走完整发送管线（hint 剥一次让管线重新
        // 追加，避免与排队时已拼入的提示重复）。
        const strippedTarget = stripTrailingImageAttachmentsBlock(runtimeVision.stripVisionHint(outcome.target.text));
        await handleCommand({
          type: "session.prompt",
          text: strippedTarget.text,
          attachments: outcome.target.images.length ? imageAttachmentsFrom(outcome.target.images, strippedTarget.imagePaths) : undefined,
          sessionId: command.sessionId
        });
      }
      emitState();
      emitPaneStateFor(record);
      break;
    }
    case "session.regenerate": {
      const record = resolveTargetRecord(command.sessionId);
      assertSessionWritable(record);
      if (!record.session.model) throw new Error("请先配置并选择模型，再重新生成");
      if (runActive(record)) throw new Error(record.busy ? "当前话题正在执行，请等待完成或停止后再重新生成" : "上一回合仍在收尾（自动重试 / 压缩上下文），请稍候再重新生成");
      if (!command.text.trim() && !command.invocations?.length && !command.attachments?.length) throw new Error("没有可重新生成的用户消息");
      const regeneratedText = command.invocations?.length
        ? runtimeInvocationPrompt(command.invocations, command.text, record)
        : command.text.trim();
      const regeneratedPrompt = await preparePromptPayload(regeneratedText, command.attachments, record.workspace);
      if (regeneratedPrompt.images.length && !hasImageInput(record.session.model)) {
        if (!visionModel) throw new Error("当前模型不支持图片输入，请先切换多模态模型，或在设置的模型服务中启用视觉识别");
        appendVisionHint(regeneratedPrompt);
      }
      const regenerateSession = record.session;
      record.busy = true;
      record.status = "CA 正在重新生成";
      record.abortRequested = false;
      record.runStatus = "running";
      patchSessionRunStatus(record);
      beginTurn(record);
      emitState();
      emitPaneStateFor(record);
      void (async () => {
        const branch = regenerateSession.sessionManager.getBranch();
        const target = branch.filter((entry) => {
          if (entry.type !== "message" || entry.message.role !== "user") return false;
          if (command.timestamp !== undefined) return entry.message.timestamp === command.timestamp;
          const rawText = userMessageText(entry.message);
          const text = extractFileAttachmentsBlock(rawText).text;
          if (!command.invocations?.length) return rawText === command.text.trim() || text === command.text.trim();
          // 斜杠调用消息本体是展开后的 prompt：按展示 marker 还原调用清单与共享文本
          // 再比对（skill/命令单调用走 legacy marker，多调用走 invoke marker，同一入口）。
          const display = parseInvocationPrompt(text) ?? parseInvocationPrompt(rawText);
          return sameInvocations(display?.invocations, command.invocations)
            && (display?.text === command.text.trim() || (display ? extractFileAttachmentsBlock(display.text).text === command.text.trim() : false));
        }).at(-1);
        if (!target || target.type !== "message") throw new Error("找不到要重新生成的用户消息");
        await regenerateSession.navigateTree(target.id);
        // navigateTree 内部会调 _restoreToolsFromTranscript：按转录重放工具集时，
        // 任何「转录里没提过」的扩展工具都会被一次性激活（浏览器/SSH/设计/团队/电脑
        // 控制的开关全部失效，且每重放一次就可能多一批——实测 tools 55→61→85）。
        // 这里立即按 toolNamesFor 归位，并重算工具段。
        reconcileActiveTools(record);
        await regenerateSession.prompt(regeneratedPrompt.text, regeneratedPrompt.images.length ? { images: regeneratedPrompt.images } : undefined);
      })().catch((error) => {
        if (!liveSessions.has(record.session.sessionId)) return;
        flushTurnSkillUsage(record);
        completeTurn(record);
        record.busy = false;
        record.status = "请求失败";
        setTerminalRunStatus(record, "failed");
        post({ type: "error", message: errorText(error) });
        emitState();
        emitPaneStateFor(record);
        scheduleSessionsRefresh();
      });
      break;
    }
    case "session.fork": {
      try {
        const record = resolveTargetRecord(command.sessionId);
        if (!record) throw new Error("找不到要分叉的会话");
        if (runActive(record)) {
          throw new Error(record.busy ? "当前话题正在执行，请等待完成或停止后再分叉" : "上一回合仍在收尾，请稍候再分叉");
        }
        const sourceSessionId = record.session.sessionId;
        const sourceSessionPath = record.session.sessionManager.getSessionFile();
        if (!sourceSessionPath) throw new Error("当前会话尚未保存，无法分叉");
        const targetAgent = record.personalMode || record.agent.archived ? activeAgent() : record.agent;
        if (!targetAgent || targetAgent.archived) throw new Error("目标助手不存在或已归档");
        const sessionDir = agentWorkspaceSessionDir(getAgentDir(), targetAgent.id, record.workspace);
        const branch = record.session.sessionManager.getBranch();
        const entries = record.session.sessionManager.getEntries();
        const leafId = resolveForkLeafEntryId(branch, {
          targetRole: command.targetRole,
          ...(command.timestamp !== undefined ? { timestamp: command.timestamp } : {}),
          ...(command.text !== undefined ? { text: command.text } : {})
        });
        const parentSummary = currentSessions.find((item) => item.id === sourceSessionId);
        const parentTitle = record.session.sessionManager.getSessionName() ?? parentSummary?.title;
        const built = buildForkedSessionFile({
          entries,
          branch,
          leafId,
          sourceSessionId,
          sourceSessionPath,
          sourceCwd: record.workspace,
          ...(parentTitle ? { parentTitle } : {}),
          ...(command.turnIndex !== undefined ? { fromTurnIndex: command.turnIndex } : {}),
          mode: command.targetRole === "user" ? "before-user" : "after-assistant",
          ...(command.title ? { title: command.title } : {})
        });
        const forkPath = writeForkedSessionFile(sessionDir, built);
        const forkManager = SessionManager.open(forkPath, sessionDir, record.workspace);
        const skipActivate = command.activate === false;
        await createSession(forkManager, {
          agentOverride: targetAgent,
          workspaceOverride: record.workspace,
          skipActivate,
          noGenerationGuard: skipActivate,
          inheritComputerMode: record.computerMode.enabled === true,
          inheritTeamMode: record.teamMode.enabled === true
        });
        await refreshSessions([targetAgent.id]);
        emitState();
        if (command.requestId) {
          post({
            type: "session.fork-result",
            requestId: command.requestId,
            ok: true,
            sessionId: built.sessionId,
            path: forkPath,
            workspace: record.workspace,
            agentId: targetAgent.id,
            fork: built.fork
          });
        }
      } catch (error) {
        if (command.requestId) {
          post({ type: "session.fork-result", requestId: command.requestId, ok: false, error: errorText(error) });
          break;
        }
        throw error;
      }
      break;
    }
    case "session.abort": {
      const record = command.sessionId ? liveSessions.get(command.sessionId) : activeRuntime;
      if (!record) break;
      // Aborts resolve the status dot to red: the run did not complete.
      record.abortRequested = true;
      record.session.abortCompaction();
      // 中断即放弃排队消息（Pi CLI 同款语义）：渲染端在点停止时把队列文本
      // 回填输入框供编辑重发；不清空的话滞留消息会混进下一次运行。
      record.session.clearQueue();
      record.steeringImages = [];
      record.followUpImages = [];
      void record.session.abort();
      // 中止必须同步解除挂起中的交互请求：ask_question / exit_plan_mode / 权限确认
      // 都阻塞在各自 broker 的 Promise 上，而 session.abort() 只停模型流，不会替
      // 这些工具返回。漏掉这一步，工具会永久挂起 → 运行永远不 settle → 停止按钮
      // 看起来完全无效（2026-10-21 实测：计划审查面板被 HMR 重载吞掉后，
      // exit_plan_mode 已挂起 55 分钟，busy 一直为 true）。
      // 权限侧只取消挂起请求，保留本会话的 allow-session 授权（中止不是撤销授权）。
      questionBroker.reset(record.session.sessionId);
      // Lead 停止只收尾自身与同步子代理的请求；团队成员的权限由成员停止或「全部停止」控制。
      permissionBroker.cancelPendingNonTeam(record.session.sessionId);
      post({ type: "browser-automation.cancel-session", sessionKey: record.session.sessionId });
      cancelPendingBrowserRequests(record.session.sessionId);
      // 中止会话时同步释放原生桌面控制可能按住的键鼠输入、归还借用的前台焦点并收起桌面高亮边框。
      void runtimeComputer.releaseComputerInputs();
      void runtimeComputer.restoreComputerForeground();
      post({ type: "computer-overlay.request", kind: "hide" });
      computerPreviewCast.closeSession(record.session.sessionId);
      // Make the task panel reflect the abort immediately: mark every running
      // tool execution as aborted so its card disappears without waiting for
      // the SDK's tool_execution_end (which may be delayed or never arrive
      // if the killed process tree hangs the tool promise). 中止不是失败：
      // 状态单列 aborted，渲染端转中性「已中止」而非红色失败。
      {
        let changed = false;
        for (const execution of record.executions.values()) {
          if (execution.status !== "running") continue;
          execution.status = "aborted";
          execution.completedAt = Date.now();
          execution.output = `${execution.output ?? ""}${execution.output ? "\n\n" : ""}（已中止）`;
          // 委派卡内的步骤同步封口：父执行中止后子代理的后续回报不再可信，
          // 残留的 running 步骤会在卡里无限转圈（与 subagent 的封口语义一致）。
          if (execution.delegation) {
            const delegation = execution.delegation;
            execution.delegation = {
              ...delegation,
              steps: delegation.steps.map((step) => step.status === "running" ? { ...step, status: "aborted" as const, completedAt: execution.completedAt } : step)
            };
          }
          changed = true;
        }
        if (changed) emitState();
        emitPaneStateFor(record);
      }
      break;
    }
    case "session.killExecution": {
      // 任务面板按命令停止：只杀这一条 shell 调用的进程树，会话不中止。
      // 工具会以错误结果收场（模型收到用户终止说明后继续本轮）；先标记
      // aborted 让面板卡片立即消失，tool_execution_end 的「中止保持」检查
      // 保证延迟到达的 end 事件不会把它翻回失败。
      const record = resolveTargetRecord(command.sessionId);
      if (!record.shellKill.kill(command.executionId)) throw new Error("该命令已结束，无需停止");
      const execution = record.executions.get(command.executionId);
      if (execution && execution.status === "running") {
        execution.status = "aborted";
        execution.completedAt = Date.now();
        emitState();
        emitPaneStateFor(record);
      }
      break;
    }
    case "session.planMode": {
      setPlanMode(resolveTargetRecord(command.sessionId), command.enabled);
      break;
    }
    case "session.computerMode": {
      setComputerMode(resolveTargetRecord(command.sessionId), command.enabled);
      break;
    }
    case "session.teamMode": {
      setTeamMode(resolveTargetRecord(command.sessionId), command.enabled);
      break;
    }
    case "team.stopAll": {
      const record = resolveTargetRecord(command.sessionId);
      record.teamRuntime?.stopAll();
      if (record === activeRuntime) emitState();
      else emitPaneStateFor(record);
      break;
    }
    case "team.send": {
      const record = resolveTargetRecord(command.sessionId);
      if (!record.teamRuntime) throw new Error("当前会话没有团队运行时");
      await record.teamRuntime.send({ role: "lead", name: "lead" }, command.target, command.text);
      if (record === activeRuntime) emitState();
      else emitPaneStateFor(record);
      break;
    }
    case "team.interrupt": {
      const record = resolveTargetRecord(command.sessionId);
      if (!record.teamRuntime) throw new Error("当前会话没有团队运行时");
      // 回执直接进命令通道：受理（stopping）与「没活跃执行/已完成/未绑定」都如实返回。
      const result = record.teamRuntime.interrupt({ role: "lead", name: "lead" }, {
        ...(command.name === undefined ? {} : { name: command.name }),
        ...(command.taskId === undefined ? {} : { taskId: command.taskId })
      });
      post({ type: "team.stop-result", result, sessionId: record.session.sessionId });
      if (record === activeRuntime) emitState();
      else emitPaneStateFor(record);
      break;
    }
    case "checkpoint.rollback": {
      const record = resolveTargetRecord(command.sessionId);
      assertSessionWritable(record);
      const sessionId = record.session.sessionId;
      // 快照文件按 record.agent.id 算目录（同 plan-store 的教训：parked 会话
      // 切助手后不能用全局 currentAgent，否则写错目录）。
      const filePath = checkpointPathFor(join(getAgentDir(), "chatanytime-sessions", record.agent.id), sessionId);
      const entries = await readCheckpoints(filePath);
      const results = await rollbackPlan(record.workspace, command.targets, entries);
      for (const item of results) {
        const targetWs = item.workspace ?? record.workspace;
        if (item.action === "restored") recordUserFileEdit(record.fileFreshness, targetWs, item.relativePath);
        else if (item.action === "deleted") clearFileFreshnessTracking(record.fileFreshness, targetWs, item.relativePath);
      }
      // 给每个成功结果回填它的调用 id：渲染端据此把对应产物行标记为已回滚。
      const targetKey = (relativePath: string, ws?: string): string => `${ws ? `${normalizeWorkspaceGroupPathKey(ws)}::` : ""}${relativePath}`;
      const callIdsByPath = new Map(command.targets.map((target) => [targetKey(target.relativePath, target.workspace), target.toolCallIds]));
      const annotated = results.map((result) => result.action === "skipped" ? result : { ...result, toolCallIds: callIdsByPath.get(targetKey(result.relativePath, result.workspace)) ?? [] });
      const restored = annotated.filter((item) => item.action === "restored").length;
      const deleted = annotated.filter((item) => item.action === "deleted").length;
      const skipped = annotated.filter((item) => item.action === "skipped").length;
      const message = annotated.length === 0
        ? "该文件没有可回滚的快照（可能早于该功能上线，或改动不经 write/edit/显式输出路径）"
        : `已回滚：恢复 ${restored} 个文件、删除 ${deleted} 个新建文件${skipped ? `、跳过 ${skipped} 个（详见结果）` : ""}`;
      post({ type: "checkpoint-result", sessionId, results: annotated, message });
      // 回滚改了盘上文件：重拉会话标题等不受影响，但需要刷新激活快照让渲染端
      // 重新读取预览索引（writeWorkspaceFile 内部已失效索引缓存）。
      emitState();
      emitPaneStateFor(record);
      break;
    }
    case "usage.stats.request": {
      // 跨助手扫会话 JSONL 聚合用量（按需拉取，不进快照）；按文件缓存命中时
      // 只重聚合，毫秒级返回。扫盘在 utility 进程，不阻塞主进程/渲染端。
      const filterAgentId = command.agentId;
      void collectUsageStats(join(getAgentDir(), "chatanytime-sessions"), usageStatsCache, filterAgentId)
        .then((stats) => post({ type: "usage-stats-result", stats }))
        .catch((error: unknown) => {
          post({ type: "error", message: `用量统计失败：${error instanceof Error ? error.message : String(error)}` });
        });
      break;
    }
    case "calendar.todo.list": {
      emitCalendarTodos();
      break;
    }
    case "calendar.todo.create": {
      getCalendarTodoStore().create({ ...command.input, source: command.input.source ?? "manual" });
      emitCalendarTodos();
      break;
    }
    case "calendar.todo.update": {
      getCalendarTodoStore().update(command.id, command.patch);
      emitCalendarTodos();
      break;
    }
    case "calendar.todo.delete": {
      getCalendarTodoStore().remove(command.id);
      emitCalendarTodos();
      break;
    }
    case "automation.save": {
      if (!currentAgent) throw new Error("当前没有可用 Agent");
      // 用户在表单里重新选了工作区：旧 workspaceIssue 不再成立，先清掉再归一化。
      const task = normalizeAutomation({ ...command.task, ...(command.task.workspace ? { workspaceIssue: undefined } : {}) });
      if (!task) throw new Error("自动化任务字段校验失败");
      // 按任务自身归属落位（设置页聚合列表可能编辑其他角色的任务）。
      upsertAutomation(automationStorePath(task.agentId), { ...task, agentId: task.agentId });
      afterAutomationChange(task.agentId);
      break;
    }
    case "automation.delete": {
      if (!currentAgent) throw new Error("当前没有可用 Agent");
      const deleteAgentId = command.agentId || currentAgent.id;
      automationScheduler?.cancelQueued(command.id);
      deleteAutomation(automationStorePath(deleteAgentId), command.id);
      afterAutomationChange(deleteAgentId);
      break;
    }
    case "automation.toggle": {
      if (!currentAgent) throw new Error("当前没有可用 Agent");
      const toggleAgentId = command.agentId || currentAgent.id;
      if (!command.enabled) automationScheduler?.cancelQueued(command.id);
      toggleAutomation(automationStorePath(toggleAgentId), command.id, command.enabled);
      afterAutomationChange(toggleAgentId);
      break;
    }
    case "automation.run": {
      const runTask = readAllAutomations(getAgentDir()).find((candidate) => candidate.id === command.id);
      if (!runTask) throw new Error(`未找到任务 ${command.id}`);
      if (automationScheduler) {
        const queued = automationScheduler.enqueue(runTask, "manual");
        if (!queued.accepted) post({ type: "log", level: "info", message: queued.reason ?? `任务「${runTask.name}」已在排队中。` });
      } else {
        void runAutomationTask(runTask, "manual").catch((error: unknown) => {
          post({ type: "automation-run", id: command.id, status: "error", taskName: runTask.name, message: error instanceof Error ? error.message : String(error) });
        });
      }
      break;
    }
    case "automation.dispatch": {
      dispatchAutomationTask(command.input, currentAgent?.id);
      break;
    }
    case "automation.dispatch.batch": {
      if (!Array.isArray(command.inputs) || command.inputs.length === 0) break;
      const errors: string[] = [];
      for (const item of command.inputs) {
        try {
          dispatchAutomationTask(item, currentAgent?.id);
        } catch (error) {
          errors.push(`${item.workspace || item.name}：${errorText(error)}`);
        }
      }
      if (errors.length > 0) {
        post({ type: "error", message: `部分批量派发未入队：${errors.join("；")}` });
      }
      break;
    }
    case "automation.queue.cancel": {
      const cancelled = automationScheduler?.cancelQueued(command.taskId);
      if (cancelled) {
        markCancelledBatchTask(command.taskId);
        restoreSupersededFailureRuns(command.taskId);
      }
      const rework = automationReworkContexts.get(command.taskId);
      if (cancelled && rework) {
        automationReworkContexts.delete(command.taskId);
        personalReliability?.deleteReworkContext(command.taskId);
        automationRuns = updateAutomationRun(getAgentDir(), rework.sourceRunId, { reviewState: "pending" });
        emitAutomationRuns();
      }
      break;
    }
    case "automation.run.review": {
      automationRuns = updateAutomationRun(getAgentDir(), command.runId, {
        reviewState: command.reviewState,
        reviewedAt: Date.now()
      });
      emitAutomationRuns();
      break;
    }
    case "automation.run.review.batch": {
      const ids = command.runIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
      if (ids.length > 0) {
        automationRuns = updateAutomationRunsBatch(getAgentDir(), ids, {
          reviewState: command.reviewState,
          reviewedAt: Date.now()
        });
        emitAutomationRuns();
      }
      break;
    }
    case "automation.run.reject": {
      rejectAndReworkAutomationRun(command.runId, command.feedback);
      break;
    }
    case "automation.run.retry": {
      retryAutomationRun(command.runId);
      break;
    }
    case "automation.run.pushIm": {
      const run = automationRuns.find((item) => item.id === command.runId);
      if (!run) {
        post({ type: "log", level: "warn", message: "未找到对应执行记录，无法推送至飞书" });
        break;
      }
      const wsName = run.workspace ? (basename(run.workspace) || run.workspace) : "";
      const meta = [
        run.agentName,
        wsName ? `工作区 ${wsName}` : "",
        run.changedFiles?.length ? `改动 ${run.changedFiles.length} 个文件` : "",
        run.worktreeBranch ? `分支 ${run.worktreeBranch}` : ""
      ].filter(Boolean).join(" · ");
      const summary = (run.preview?.trim() || run.error?.trim() || `状态：${run.status}`).slice(0, 2_000);
      const body = [meta ? `_${meta}_` : "", summary].filter(Boolean).join("\n\n");
      const attachments = run.workspace
        ? collectProactiveAttachmentsForIm({
            runId: run.id,
            taskId: run.taskId,
            taskName: run.taskName,
            agentName: run.agentName,
            workspace: run.workspace,
            status: run.status === "error" ? "error" : run.status === "aborted" ? "aborted" : "ok",
            durationMs: run.durationMs,
            ...(run.changedFiles?.length ? { changedFiles: run.changedFiles.map((f) => f.path) } : {}),
            preview: summary
          })
        : undefined;
      post({
        type: "im.proactive",
        title: `${run.agentName} · ${run.taskName}`,
        text: body,
        tone: run.status === "error" ? "error" : "answer",
        ...(attachments ? { attachments } : {})
      });
      post({ type: "log", level: "info", message: `已将「${run.taskName}」推送到外部 IM` });
      break;
    }
    case "automation.config.save": {
      automationConfig = writeAutomationConfig(getAgentDir(), command.config);
      emitAutomationConfig();
      emitResourceCatalog();
      automationScheduler?.refresh();
      break;
    }
    case "automation.stop": {
      const runSessionId = automationRunSessions.get(command.id);
      if (!runSessionId) {
        if (automationScheduler?.cancelQueued(command.id)) {
          markCancelledBatchTask(command.id);
          post({ type: "log", level: "info", message: "已从排队队列取消该任务。" });
          break;
        }
        post({ type: "log", level: "info", message: "该任务当前没有运行中的后台会话（可能已结束、仍在队列中，或是会话投递任务）。" });
        break;
      }
      if (!liveSessions.has(runSessionId)) {
        automationRunSessions.delete(command.id);
        post({ type: "log", level: "info", message: "该任务的后台会话已结束，无需停止。" });
        break;
      }
      // 复用 session.abort 的完整中止语义（队列清空、挂起交互取消、工具执行封口）。
      await handleCommand({ type: "session.abort", sessionId: runSessionId });
      break;
    }
    case "automation.run.transcript": {
      const key = command.runId?.trim() || command.sessionId?.trim() || "";
      if (!key) break;
      const run = command.runId ? automationRuns.find((candidate) => candidate.id === command.runId) : undefined;
      if (command.runId && !run) {
        post({ type: "automation.run.transcript-error", key, message: "运行记录不存在（可能已被裁剪或尚未落盘）。" });
        break;
      }
      if (run && (run.status === "skipped" || !run.sessionId)) {
        post({ type: "automation.run.transcript-error", key, message: `本轮未运行（${run.skipReason ?? "已跳过"}），没有会话记录。` });
        break;
      }
      const targetSessionId = run?.sessionId ?? command.sessionId?.trim();
      const targetAgentId = run?.agentId ?? command.agentId?.trim() ?? currentAgent?.id ?? "default";
      if (!targetSessionId) {
        post({ type: "automation.run.transcript-error", key, message: "该运行没有关联会话。" });
        break;
      }
      const live = liveSessions.get(targetSessionId);
      if (live) {
        const messages = live.displayHistory.timeline(live.session.state.streamingMessage);
        post({ type: "automation.run.transcript-result", key, messages, live: runActive(live) });
        break;
      }
      const target = await findSessionFileById(await agentSessionDirectories(targetAgentId), targetSessionId);
      if (!target) {
        post({ type: "automation.run.transcript-error", key, message: "该运行的会话文件不存在（可能尚未产生输出或已被删除）。" });
        break;
      }
      try {
        const content = await readFile(target, "utf8");
        const rows = content.split(/\r?\n/u).filter(Boolean).map((line) => {
          try { return JSON.parse(line) as PersistedSessionEntry; } catch { return undefined; }
        }).filter((entry): entry is PersistedSessionEntry => Boolean(entry));
        post({ type: "automation.run.transcript-result", key, messages: transcriptMessagesFromEntries(rows), live: false });
      } catch (error) {
        post({ type: "automation.run.transcript-error", key, message: `读取运行记录失败：${errorText(error)}` });
      }
      break;
    }
    case "automation.run.open": {
      const run = automationRuns.find((candidate) => candidate.id === command.runId);
      if (!run) {
        post({ type: "error", message: "运行记录不存在（可能已被裁剪或尚未落盘）" });
        break;
      }
      // skipped 记录没有会话（跳过不是一次运行）：入口显式拒绝，给中性提示而不是
      // 让下游按 sessionId 去扫一个不存在的文件。
      if (run.status === "skipped" || !run.sessionId) {
        post({ type: "log", level: "info", message: `该条目是「已跳过」记录（${run.skipReason ?? "本轮未运行"}）：没有可回看的会话。` });
        break;
      }
      if (run.status === "ok" && (!run.reviewState || run.reviewState === "pending")) {
        const linked = automationTasks.find((candidate) => candidate.id === run.taskId);
        const policy = inferAutomationCompletionPolicy({
          explicit: run.completionPolicy ?? linked?.completionPolicy,
          trigger: run.trigger,
          taskName: run.taskName,
          changedFileCount: run.changedFiles?.length ?? 0,
          taskKind: linked?.kind
        });
        if (policy === "briefing") {
          automationRuns = updateAutomationRun(getAgentDir(), run.id, { reviewState: "approved", reviewedAt: Date.now() });
          emitAutomationRuns();
        }
      }
      const runSessionId = run.sessionId;
      // 定位会话：live 命中直接激活（不切工作区、不额外建会话）；未命中按
      // run.agentId 的会话目录扫 JSONL，走 session.open 的跨助手恢复（agentId
      // 显式传入，避免依赖“当前助手”）。
      const live = liveSessions.get(runSessionId);
      if (live) {
        activate(live);
        emitState();
        break;
      }
      const target = await findSessionFileById(await agentSessionDirectories(run.agentId), runSessionId);
      if (!target) {
        post({ type: "error", message: "该运行的会话不存在（可能未持久化或已删除）" });
        break;
      }
      await handleCommand({ type: "session.open", path: target, agentId: run.agentId });
      emitState();
      break;
    }
    case "automation.session.open": {
      const rework = automationReworkContexts.get(command.taskId);
      const task = readAllAutomations(getAgentDir()).find((candidate) => candidate.id === command.taskId);
      const latestRun = automationRuns.find((run) =>
        run.status !== "skipped"
        && Boolean(run.sessionId)
        && (run.taskId === command.taskId || (rework && run.taskId === rework.originalTaskId))
      );
      const targetSessionId = command.sessionId?.trim()
        || automationRunSessions.get(command.taskId)
        || rework?.sessionId
        || task?.sessionId
        || latestRun?.sessionId;
      const targetAgentId = command.agentId?.trim() || task?.agentId || latestRun?.agentId;

      if (!targetSessionId) {
        const queued = automationScheduler?.snapshot().queued.some((entry) => entry.task.id === command.taskId);
        post({
          type: "log",
          level: "info",
          message: queued
            ? "该任务仍在排队等待启动，尚未创建执行会话，开始运行后点击即可直接切入对话。"
            : task
              ? "该任务尚未关联运行中的会话，可在近期交付记录中查看历史对话。"
              : "未找到该任务对应的运行会话。"
        });
        break;
      }
      try {
        const live = liveSessions.get(targetSessionId);
        if (live) {
          activate(live);
          emitState();
          break;
        }
        const target = (task?.sessionId === targetSessionId ? await findAutomationSessionFile(task) : undefined)
          ?? (targetAgentId ? await findSessionFileById(await agentSessionDirectories(targetAgentId), targetSessionId) : undefined);
        if (!target) {
          post({ type: "error", message: "对应会话尚未落盘或已被删除，请稍后重试。" });
          break;
        }
        await handleCommand({ type: "session.open", path: target, ...(targetAgentId ? { agentId: targetAgentId } : {}) });
        emitState();
      } catch (error) {
        post({ type: "error", message: `切换至任务会话失败：${errorText(error)}` });
      }
      break;
    }
    case "session.compact": {
      const record = resolveTargetRecord(command.sessionId);
      assertSessionWritable(record);
      if (!record.session.model) throw new Error("请先配置并选择模型，再压缩上下文");
      if (runActive(record)) throw new Error(record.busy ? "当前话题正在执行，请等待完成后再压缩上下文" : "上一回合仍在收尾（自动重试 / 压缩上下文），请稍候再压缩");
      record.busy = true;
      record.status = "CA 正在压缩上下文";
      record.runStatus = "running";
      patchSessionRunStatus(record);
      beginTurn(record);
      appendCompactControlMessage(record, "compact-command", command.instructions ? `/compact ${command.instructions}` : "/compact");
      emitState();
      emitPaneStateFor(record);
      let preFlushNote = "";
      if (record.personalMode && settings?.personal?.autonomy?.preCompactionFlushEnabled === true) {
        try {
          const flushed = flushPreCompactionMemories(record.memoryStore, record.session.state.messages as unknown as readonly unknown[]);
          writePersonalAutonomyState(personalAutonomyStatePath(getAgentDir()), {
            lastFlush: {
              at: Date.now(),
              savedCount: flushed.savedCount,
              candidateCount: flushed.candidateCount,
              titles: flushed.titles,
              source: "compact"
            }
          });
          emitPersonalAutonomyStatus();
          if (flushed.savedCount > 0) {
            preFlushNote = `\n压缩前记忆刷盘：已保存 ${flushed.savedCount} 条长期偏好（${flushed.titles.join(" / ")}）`;
            post({ type: "log", level: "info", message: `压缩前记忆刷盘：已保存 ${flushed.savedCount} 条长期偏好（${flushed.titles.join(" / ")}）` });
          }
        } catch {
          /* 刷盘失败不阻断压缩 */
        }
      }
      void runManualCompaction(() => record.session.compact(command.instructions)).then((outcome) => {
        if (!liveSessions.has(record.session.sessionId)) return;
        appendCompactControlMessage(record, "compact-result", preFlushNote ? `${outcome.message}${preFlushNote}` : outcome.message);
        completeTurn(record);
        record.busy = false;
        record.status = outcome.status;
        setTerminalRunStatus(record, outcome.type === "failed" ? "failed" : outcome.type === "cancelled" ? "aborted" : "completed");
        if (outcome.type === "failed") post({ type: "error", message: errorText(outcome.error) });
        emitState();
        emitPaneStateFor(record);
      });
      break;
    }
    case "model.select": {
      if (!modelRuntime) break;
      const model = modelRuntime.getModel(command.provider, command.id);
      if (!model) throw new Error(`无法识别模型 ${command.provider}/${command.id}`);
      // 服务停用 / 模型取消勾选后不再可选（所有入口的列表已不显示，这里是最后一道闸）。
      if (!isModelEnabled(command.provider, command.id, settings?.providers)) {
        throw new Error(`模型 ${command.provider}/${command.id} 所在服务已停用或未勾选，请先在设置 → 模型服务中启用`);
      }
      const record = command.sessionId ? liveSessions.get(command.sessionId) : activeRuntime;
      if (record) {
        await switchSessionModel(record, model);
        // 全局镜像（新建会话的默认模型）只跟随激活会话的选择。
        if (record === activeRuntime) {
          selectedModel = { provider: command.provider, id: command.id };
          emitState();
        } else {
          emitPaneStateFor(record);
        }
      } else {
        selectedModel = { provider: command.provider, id: command.id };
        emitState();
      }
      break;
    }
    case "thinking.select": {
      const record = command.sessionId ? liveSessions.get(command.sessionId) : activeRuntime;
      if (record) {
        // 先算出该会话当前模型真实可用的档位再落值：Pi 的 setThinkingLevel 对不支持
        // 的档位会**静默 clamp**（比如请求 xhigh 而模型未声明映射 → 落回 high），
        // 用户看到的是「点了没反应」。这里把降级结果如实回报，菜单也有据可依。
        // 先把设置里的声明落到会话模型对象上：否则 Pi 会按「未声明」把很高/最高
        // 静默钳回 high，用户看到的就是「声明了还是选不中」。
        syncSessionModelMetadata(record);
        const available = availableThinkingLevels(record);
        const effective = clampThinkingLevel(available, command.level);
        record.session.setThinkingLevel(effective);
        if (effective !== command.level) {
          post({ type: "log", level: "warn", message: `思考等级 ${command.level} 在该模型上不可用，已使用 ${effective}（可选：${available.join("/") || "无"}）` });
        }
        if (record === activeRuntime) {
          thinkingLevel = record.session.thinkingLevel;
          emitState();
        } else {
          emitPaneStateFor(record);
        }
      } else {
        // 无活动会话（落地页）：只记全局默认，七档全开（无模型可判定）。
        thinkingLevel = command.level;
        emitState();
      }
      break;
    }
    case "auth.set":
      if (!modelRuntime) break;
      // 空 key = 沿用已保存的 key：不要用空串覆盖运行中的凭据。否则覆盖后
      // checkAuth 立即失败，配置页“仅勾选模型、留空 key”保存时会误报
      // “No API key for …”（自定义服务商 provider.save 已有此保护）。
      if (command.apiKey.trim()) await modelRuntime.setRuntimeApiKey(command.provider, command.apiKey.trim());
      await refreshCatalog();
      if (!activeRuntime?.session.model || activeRuntime.session.model.provider === command.provider) {
        // 只在本服务确实启用时才会自动落位（内置服务缺省停用，填密钥不等于启用）。
        const first = isProviderEnabled(command.provider, settings?.providers)
          ? modelRuntime.getModels(command.provider).find((model) => isModelEnabled(command.provider, model.id, settings?.providers))
          : undefined;
        if (first) {
          selectedModel = { provider: first.provider, id: first.id };
          await switchSessionModel(activeRuntime, first);
        }
      }
      emitState();
      break;
    case "provider.save":
      if (!modelRuntime) break;
      registerCustomProvider(command.provider);
      await syncBuiltinProviderOverlays();
      if (settings) {
        settings.providers = settings.providers.some((provider) => provider.id === command.provider.id) ? settings.providers.map((provider) => provider.id === command.provider.id ? command.provider : provider) : [...settings.providers, command.provider];
        // 取消全部模型（清空自定义服务）是合法操作：默认模型/助手默认/视觉模型
        // 不能再指向已移除的模型（与 provider.models.save 的落位一致）。
        settings = pruneDisabledModelRefs(settings, command.provider.id, command.provider.models, isProviderEnabled(command.provider.id, settings.providers));
      }
      if (command.apiKey?.trim()) {
        apiKeys[command.provider.id] = command.apiKey.trim();
        await modelRuntime.setRuntimeApiKey(command.provider.id, command.apiKey.trim());
      }
      await refreshCatalog();
      {
        const first = modelRuntime.getModels(command.provider.id)[0];
        if (first) {
          selectedModel = { provider: first.provider, id: first.id };
          await switchSessionModel(activeRuntime, first);
          // 思考等级声明顺带落值（原因见 applyDeclaredThinkingLevel）。
          applyDeclaredThinkingLevel(activeRuntime, first);
        } else if (selectedModel?.provider === command.provider.id) {
          const fallback = pickFallbackModel(modelRuntime.getModels(), settings?.providers, providerConfigured, command.provider.id);
          selectedModel = fallback ? { provider: fallback.provider, id: fallback.id } : undefined;
          if (fallback) await switchSessionModel(activeRuntime, fallback);
          applyStatusToActive(fallback ? `当前服务没有启用模型，已切换到 ${fallback.name}` : "当前服务没有启用模型，请在设置中勾选模型");
        }
      }
      emitState();
      break;
    case "provider.models.save": {
      if (!modelRuntime) break;
      if (settings) settings.providers = settings.providers.some((provider) => provider.id === command.provider.id) ? settings.providers.map((provider) => provider.id === command.provider.id ? command.provider : provider) : [...settings.providers, command.provider];
      await syncBuiltinProviderOverlays();
      await refreshCatalog();
      // 服务开关关闭时等同于「全部模型不可用」（下面三处落位都靠它）。
      const providerEnabled = isProviderEnabled(command.provider.id, settings?.providers);
      const enabledIds = new Set(providerEnabled ? command.provider.models.filter((model) => model.enabled !== false).map((model) => model.id) : []);
      // 取消勾选的模型不能继续留在会话上（2026-09 修复：现在允许保存「零启用
      // 模型」以清空某服务商）：空闲会话就地切到本服务剩余启用模型，没有则
      // 退回任意已配置且启用的模型；运行中的会话不动，等下一次手动切换。
      for (const record of liveSessions.values()) {
        const current = record.session.model;
        if (!current || current.provider !== command.provider.id) continue;
        if (runActive(record)) {
          // 运行中的会话不中途换模型（与既有取舍一致），但被取消勾选至少要有感知：
          // 提示用户本轮结束后手动切换（2026-09-02 审查）。
          if (record === activeRuntime && !enabledIds.has(current.id)) {
            applyStatusToActive(providerEnabled
              ? `当前会话正在使用已取消勾选的模型 ${current.name}，本轮结束后请在顶栏切换`
              : `当前会话正在使用已停用服务「${command.provider.name}」的模型 ${current.name}，本轮结束后请在顶栏切换`);
          }
          continue;
        }
        if (enabledIds.has(current.id)) {
          // Token 限额/图片标记/思考等级声明手动修正后立即对正使用该服务商模型的空闲
          // 会话生效（switchSessionModel 内部走 applyModelOverrides）。
          const refreshed = modelRuntime.getModel(current.provider, current.id) ?? current;
          await switchSessionModel(record, refreshed);
          applyDeclaredThinkingLevel(record, refreshed);
          continue;
        }
        const next = modelRuntime.getModels(command.provider.id).find((model) => enabledIds.has(model.id))
          ?? pickFallbackModel(modelRuntime.getModels(), settings?.providers, providerConfigured, command.provider.id);
        if (record === activeRuntime) selectedModel = next ? { provider: next.provider, id: next.id } : undefined;
        if (next) {
          await switchSessionModel(record, next);
          if (record === activeRuntime) applyStatusToActive(providerEnabled ? `${current.name} 已取消勾选，已切换到 ${next.name}` : `服务「${command.provider.name}」已停用，已切换到 ${next.name}`);
        } else if (record === activeRuntime) {
          applyStatusToActive(providerEnabled ? "当前服务没有启用模型，请在设置中勾选模型" : "当前服务已停用，请在设置中启用该服务或勾选模型");
        }
      }
      if (settings) {
        // 默认模型/助手默认模型/视觉模型指向已取消勾选的模型时同步失效（与
        // provider.delete 同款落位，保存后重建会话不会又拉起被移除的模型）。
        settings = pruneDisabledModelRefs(settings, command.provider.id, command.provider.models, providerEnabled);
      }
      emitState();
      break;
    }
    case "provider.delete":
      modelRuntime?.unregisterProvider(command.providerId);
      // 删除条目时清掉该服务商残留的 models-store 覆盖键，还原目录（幂等）。
      await syncBuiltinProviderOverlays();
      await refreshCatalog();
      if (settings) {
        settings.providers = settings.providers.filter((provider) => provider.id !== command.providerId);
        settings.model = settings.model?.provider === command.providerId ? undefined : settings.model;
        settings.agents = settings.agents.map((agent) => agent.defaultModel?.provider === command.providerId ? { ...agent, defaultModel: undefined } : agent);
        // 视觉模型引用一并失效（2026-09-02 审查：与模型清理同口径）。
        if (settings.vision?.provider === command.providerId) settings.vision = { ...settings.vision, enabled: false };
        if (selectedModel?.provider === command.providerId) {
          const fallbackModel = modelRuntime ? pickFallbackModel(modelRuntime.getModels(), settings?.providers, providerConfigured, command.providerId) : undefined;
          selectedModel = fallbackModel ? { provider: fallbackModel.provider, id: fallbackModel.id } : undefined;
          if (fallbackModel) await switchSessionModel(activeRuntime, fallbackModel);
          applyStatusToActive(fallbackModel ? `原模型已删除，已切换到 ${fallbackModel.name}` : "原模型已删除，请先配置模型");
          emitState();
        }
      }
      break;
    case "provider.models.fetch":
      try {
        const fetched = await fetchCustomProviderModels(command.baseUrl, command.apiKey ?? apiKeys[command.providerId] ?? "");
        const current = settings?.providers.find((provider) => provider.id === command.providerId)?.models ?? [];
        post({ type: "custom-models", providerId: command.providerId, models: mergeProviderModels(current, fetched) });
      } catch (error) {
        post({ type: "custom-model-error", providerId: command.providerId, message: errorText(error) });
      }
      break;
    case "provider.models.refresh": {
      // 内置服务商拉取最新模型。SDK 的目录刷新仅覆盖 Radius 网关等实现了
      // refreshModels 的渠道；大多数内置渠道（opencode-go/zai-coding-cn/minimax/
      // deepseek 等）的模型表是随应用版本打包的静态表，主路径 refresh 对它们
      // 无操作且不报错——若按“errors 为空即成功”判定会误报刷新完成而模型
      // 一个都没更新。这里改为：目标渠道有官方 /models 接口（直连表）就一律
      // 直连拉最新并注入覆盖层；只有 Radius 类远程目录渠道走 SDK 远程刷新；
      // 其余无官方列表接口的渠道给出明确提示，不假装成功。
      if (!modelRuntime) break;
      const refreshProviderId = command.providerId;
      if (refreshProviderId in BUILTIN_MODELS_ENDPOINTS) {
        await refreshBuiltinModelsFallback(refreshProviderId);
        break;
      }
      if (refreshProviderId !== "radius") {
        post({ type: "models-refresh-error", providerId: refreshProviderId, message: "该服务商暂未开放官方模型列表接口，模型目录随应用版本更新" });
        break;
      }
      // Radius 网关：走 SDK 远程目录刷新（带 30 秒超时，失败给出可读错误）。
      const refreshController = new AbortController();
      const refreshTimeout = setTimeout(() => refreshController.abort(), 30_000);
      try {
        const auth = modelRuntime.getProviderAuthStatus(refreshProviderId);
        if (!auth?.configured) {
          post({ type: "models-refresh-error", providerId: refreshProviderId, message: "请先填写并保存该服务商的 API 密钥，再拉取最新模型列表" });
          break;
        }
        post({ type: "log", level: "info", message: `开始拉取 ${refreshProviderId} 模型列表` });
        const result = await modelRuntime.refresh({ allowNetwork: true, force: true, signal: refreshController.signal });
        // 无论结果如何都重新发布目录，反映已应用的部分刷新。
        await refreshCatalog();
        // 网络刷新（pi.dev 远程目录）会整体覆写各渠道的持久化条目；重放设置里的
        // 接口地址/API 覆盖，避免 UI 显示的覆盖值与实际请求端点分叉（审查 P1-2）。
        await syncBuiltinProviderOverlays();
        const relevantErrors = [...result.errors].filter(([providerId]) => providerId === refreshProviderId);
        for (const [providerId, error] of [...result.errors]) {
          if (providerId !== refreshProviderId) {
            post({ type: "log", level: "warn", message: `刷新服务商 ${providerId} 模型列表失败：${errorText(error)}` });
          }
        }
        if (!refreshController.signal.aborted && relevantErrors.length === 0) {
          post({ type: "models-refreshed", providerId: refreshProviderId });
        } else {
          post({ type: "models-refresh-error", providerId: refreshProviderId, message: refreshController.signal.aborted ? "拉取模型列表超时" : (relevantErrors.map(([, error]) => errorText(error)).join("；") || "拉取模型列表失败") });
        }
      } catch (error) {
        post({ type: "models-refresh-error", providerId: refreshProviderId, message: errorText(error) });
      } finally {
        clearTimeout(refreshTimeout);
      }
      break;
    }
    case "vision.save": {
      if (settings) settings.vision = command.vision;
      visionModel = modelRuntime ? resolveVisionModel(command.vision, modelRuntime, (model) => hasImageInput(model)) : undefined;
      break;
    }
    // Jev 配置镜像与密钥写入（utility 侧）。密钥只进 apiKeys 内存表：它随 initialize
    // 整包下发（main 侧 credentialsCache），所以这里写入后同一进程内立即生效；
    // 下一次启动仍由 initialize 重放。总闸翻转要重算活动集（browser_jev_run 的注入
    // 与否 = 前缀是否变化），否则已开会话要等重启才能拿到/丢掉工具。
    case "jev.save": {
      const switchChanged = (settings?.jev?.enabled === true) !== (command.jev?.enabled === true);
      if (settings) settings.jev = command.jev;
      if (command.apiKey?.trim()) apiKeys[JEV_CREDENTIAL_ID] = command.apiKey.trim();
      if (switchChanged) for (const record of liveSessions.values()) reconcileActiveTools(record);
      break;
    }
    case "jev.clearKey":
      delete apiKeys[JEV_CREDENTIAL_ID];
      break;
    // 「测试连接」：拿设置页的草稿值（未保存的也必须能测）发一次真实探测请求。
    // 刻意不看 `settings.jev.enabled`、也不写任何配置——否则用户会卡在「不启用不能测、不测不敢启用」。
    // 草稿全空时用已保存值兵底（用户已经配好、只想确认一下时不必重填）。
    case "jev.test": {
      const saved = settings?.jev;
      const baseUrl = command.baseUrl?.trim() || saved?.baseUrl || "";
      const model = command.model?.trim() || saved?.model || "jev-latest";
      const key = command.apiKey?.trim() || apiKeys[JEV_CREDENTIAL_ID]?.trim() || "";
      const result = await runtimeJev.probeJev({ baseUrl, model, apiKey: key });
      post({ type: "jev-test-result", ok: result.ok, message: result.message, ...(result.model ? { model: result.model } : {}), ...(result.latencyMs !== undefined ? { latencyMs: result.latencyMs } : {}) });
      break;
    }
    // Codex CLI 接入配置（独立写入口，见 index.ts 的同名分支）：只更新内存镜像。
    // 团队成员的下一次回合、`team_list` 的可用性投影都按这份配置重算（后端按配置内容
    // 缓存，内容一变 key 就变，不需要额外的失效调用）。
    // 正在跑的 Codex 回合不会自己缩权：关闭接入 / 把访问上限从工作区可写收紧到只读时
    // 必须主动停掉（逐轮重算只能管到下一轮，管不到正在写盘的本轮）。
    case "codex.settings.save": {
      const previous = settings?.codex;
      const next = normalizeCodexCliConfig(command.codex);
      if (settings) settings.codex = next;
      const disabled = Boolean(previous?.enabled) && next?.enabled !== true;
      const tightened = previous?.access === "workspace-write" && next?.access !== "workspace-write";
      if (disabled || tightened) {
        const reason = disabled
          ? "设置里关闭了 Codex 接入，正在运行的 Codex 回合已按新配置停止"
          : "访问上限从「当前工作区可写」收紧为「只读」，正在运行的 Codex 回合已停止（下一轮按只读重算）";
        for (const live of liveSessions.values()) live.teamRuntime?.stopCodexMembers(reason);
      }
      break;
    }
    // Codex「测试连接」：用设置页的**草稿配置**（未保存也能测），只握手 + 读登录状态，
    // 不建线程、不跑模型、不写任何配置。回执原样带回 requestId，渲染端据此丢弃过期结果。
    case "codex.connection.test": {
      const config = normalizeCodexCliConfig(command.codex) ?? readCodexCliConfig();
      if (!config) {
        post({ type: "codex-test-result", requestId: command.requestId, ok: false, state: "not-enabled", access: "read-only", message: "还没配置 Codex CLI：先在设置 → 子智能体 → Codex CLI 里启用接入" });
        break;
      }
      const result = await probeCodexConnection({
        config,
        startProcess: (options) => codexBridge.start(options),
        cwd: workspace ?? process.cwd()
      });
      post({
        type: "codex-test-result",
        requestId: command.requestId,
        ok: result.ok,
        state: result.state,
        message: result.message,
        access: result.access,
        ...(result.executable ? { executable: result.executable } : {}),
        ...(result.version ? { version: result.version } : {}),
        ...(result.auth ? { auth: result.auth } : {}),
        ...(result.platformOs ? { platformOs: result.platformOs } : {}),
        ...(result.currentModel ? { currentModel: result.currentModel } : {}),
        ...(result.availableModels ? { availableModels: result.availableModels } : {})
      });
      break;
    }
    // Antigravity CLI 接入配置（独立写入口，与 codex.settings.save 同口径）。
    case "antigravity.settings.save": {
      const previous = settings?.antigravity;
      const next = normalizeAntigravityCliConfig(command.antigravity);
      if (settings) settings.antigravity = next;
      const disabled = Boolean(previous?.enabled) && next?.enabled !== true;
      const tightened = previous?.access === "workspace-write" && next?.access !== "workspace-write";
      if (disabled || tightened) {
        const reason = disabled
          ? "设置里关闭了 Antigravity CLI 接入，正在运行的 Antigravity 回合已按新配置停止"
          : "访问上限从「当前工作区可写」收紧为「只读」，正在运行的 Antigravity 回合已停止（下一轮按只读重算）";
        for (const live of liveSessions.values()) live.teamRuntime?.stopAntigravityMembers(reason);
      }
      break;
    }
    // Antigravity CLI「测试连接」：用草稿配置握手 + 建会话后立即关闭（不跑模型、不写配置）。
    case "antigravity.connection.test": {
      const config = normalizeAntigravityCliConfig(command.antigravity) ?? readAntigravityCliConfig();
      if (!config) {
        post({ type: "antigravity-test-result", requestId: command.requestId, ok: false, state: "not-enabled", access: "read-only", message: "还没配置 Antigravity CLI：先在设置 → 子智能体 → Antigravity CLI 里启用接入" });
        break;
      }
      const result = await probeAntigravityConnection({
        config,
        startProcess: (options) => antigravityBridge.start(options),
        cwd: workspace ?? process.cwd()
      });
      post({
        type: "antigravity-test-result",
        requestId: command.requestId,
        ok: result.ok,
        state: result.state,
        message: result.message,
        access: result.access,
        ...(result.executable ? { executable: result.executable } : {}),
        ...(result.version ? { version: result.version } : {}),
        ...(result.currentModel ? { currentModel: result.currentModel } : {}),
        ...(result.availableModels ? { availableModels: result.availableModels } : {})
      });
      break;
    }
    case "memory.save": {
      // 快照/治理块按会话冻结，开关自下一个会话生效；工具 execute 与历史检索活动集实时同步。
      if (settings) {
        const prevHistory = settings.memory?.enabled !== false && settings.memory?.historySearchEnabled !== false;
        settings.memory = normalizeMemory(command.memory) ?? { enabled: true };
        const nextHistory = settings.memory.enabled !== false && settings.memory?.historySearchEnabled !== false;
        if (prevHistory !== nextHistory) {
          for (const candidate of liveSessions.values()) {
            try {
              reconcileActiveTools(candidate);
            } catch {
              /* 会话销毁边界忽略 */
            }
          }
        }
        reconcileMemoryAutoOrganizeTicker();
        emitMemoryOrganizeStatus();
      }
      break;
    }
    case "agent.select": {
      if (!settings?.agents.some((agent) => agent.id === command.agentId && !agent.archived)) throw new Error("Agent 不存在或已归档");
      // 工作区优先：切助手不切工作区。openSession=false 只改默认助手
      // （automation.run.open 的跨角色定位用），不打开/新建任何会话。
      const previousAgentId = settings.currentAgentId;
      const previousAgent = currentAgent;
      const previousModel = selectedModel;
      settings.currentAgentId = command.agentId;
      currentAgent = activeAgent();
      selectedModel = currentAgent.defaultModel ?? settings.model;
      refreshAutomation();
      automationScheduler?.refresh();
      if (command.openSession === false) {
        // 只改默认助手：有激活会话时运行时 currentAgent 仍属于激活 record，
        // 不能因为 automation.run.open 的跨角色定位把当前会话的助手换掉。
        if (activeRuntime) {
          currentAgent = activeRuntime.agent;
          selectedModel = activeRuntime.session.model
            ? { provider: activeRuntime.session.model.provider, id: activeRuntime.session.model.id }
            : (currentAgent.defaultModel ?? settings.model);
        }
        const persistWorkspace = workspace && !isPersonalHomeWorkspace(workspace) ? workspace : undefined;
        post({
          type: "runtime-context",
          ...(persistWorkspace ? { workspace: persistWorkspace } : {}),
          agentId: command.agentId,
          ...(settings.agents.find((agent) => agent.id === command.agentId)?.name
            ? { agentName: settings.agents.find((agent) => agent.id === command.agentId)!.name }
            : {}),
          ...(activeRuntime ? { sessionId: activeRuntime.session.sessionId } : {})
        });
        emitState();
        break;
      }
      if (!workspace) {
        postRuntimeContext();
        emitState();
        break;
      }
      // 空话题（新建后还没「跑起来」）里切助手 = 就地换角色，不是打开该助手的
      // 最近会话：用户在新建话题里想先选角色，旧实现会把他直接带去另一个会话，
      // 输入框的助手切换因此等于废掉（2026-10-27 用户报）。用同一个 sessionId
      // 在新助手的会话目录下重建：渲染端的输入框草稿与分屏绑定都按 sessionId
      // 存，整个切换对用户只是「同一行换了角色徽标」。模型/思考等级回落到新助手
      // 的默认（与切到该助手任一会话的语义一致）。
      // 例外：置顶/归档是用户显式动作、按**路径**落盘，重建会换路径——键失联
      // 后 prune 又故意保留这类行，会留下点了报错的死行；这种边缘情况宁可走
      // 旧的「打开最近会话」，也不静默丢用户标记。
      const unstartedPath = activeRuntime?.session.sessionManager.getSessionFile();
      const unstartedMarked = Boolean(unstartedPath && (isSessionPinned(settings.pinnedSessionPaths ?? [], unstartedPath) || isSessionArchived(settings.archivedSessionPaths ?? [], unstartedPath)));
      if (activeRuntime && activeRuntime.agent.id !== command.agentId && !unstartedMarked && isUnstartedRecord(activeRuntime)) {
        const previousRuntime = activeRuntime;
        const previousSessionName = previousRuntime.session.sessionManager.getSessionName();
        transitionStatus = `正在切换到 ${currentAgent.name}`;
        emitState();
        try {
          const nextManager = SessionManager.create(previousRuntime.workspace, agentWorkspaceSessionDir(getAgentDir(), command.agentId, previousRuntime.workspace), { id: previousRuntime.session.sessionId });
          // 空话题可能被用户改过名（Pi 的 session_info 还在内存里）：名字是用户的，
          // 换角色不该把它丢掉。
          if (previousSessionName) nextManager.appendSessionInfo(previousSessionName);
          // inherit*：换角色不是换话题，电脑控制/团队模式应当跟着走
          // （session.new 的同一套语义，见 createSession 的注释）。
          await createSession(nextManager, {
            agentOverride: currentAgent,
            workspaceOverride: previousRuntime.workspace,
            inheritComputerMode: previousRuntime.computerMode.enabled,
            inheritTeamMode: previousRuntime.teamMode.enabled
          });
          // 旧空话题在内存列表里的那一行指向已经不存在的旧路径（ensureSessionInList
          // 只按路径 upsert，不会把它换掉）；内存级清一次（零 I/O），侧栏不会
          // 短暂出现两行「新会话」。
          pruneVanishedSessionRows();
        } catch (error) {
          // 同 id 重建可能已经把旧记录销毁了：这里只能恢复默认助手与状态，
          // 用户重新新建话题即可（与会话被删除后的落点一致）。
          settings.currentAgentId = previousAgentId;
          currentAgent = previousAgent;
          selectedModel = previousModel;
          status = "Agent 切换失败";
          void refreshSessions().then(() => emitState()).catch((refreshError) => {
            post({ type: "log", level: "warn", message: `刷新会话列表失败：${errorText(refreshError)}` });
          });
          emitState();
          throw error;
        } finally {
          transitionStatus = undefined;
          emitState();
        }
        break;
      }
      transitionStatus = `正在切换到 ${currentAgent.name}`;
      emitState();
      try {
        // 在当前工作区里找该助手最近的未归档会话；没有则新建（不跳回该助手的
        // “最后工作区”——工作区是用户当前上下文，助手只是会话配置层）。
        const recent = pickRecentSession(
          currentSessions.filter((item) => item.agentId === command.agentId),
          workspace,
          { agents: settings.agents, excludeArchivedAgents: true }
        );
        let opened = false;
        if (recent) {
          try {
            await handleCommand({ type: "session.open", path: recent.path, agentId: command.agentId, workspace });
            opened = true;
          } catch (error) {
            void post({ type: "log", level: "warn", message: `恢复最近会话失败，已新建空白会话：${errorText(error)}` });
          }
        }
        if (!opened) {
          await createSession(SessionManager.create(workspace, agentWorkspaceSessionDir(getAgentDir(), command.agentId, workspace)), {
            agentOverride: currentAgent,
            workspaceOverride: workspace
          });
        }
      } catch (error) {
        settings.currentAgentId = previousAgentId;
        currentAgent = previousAgent;
        selectedModel = previousModel;
        status = "Agent 切换失败";
        void refreshSessions().then(() => emitState()).catch((refreshError) => {
          post({ type: "log", level: "warn", message: `刷新会话列表失败：${errorText(refreshError)}` });
        });
        emitState();
        throw error;
      } finally {
        transitionStatus = undefined;
        emitState();
      }
      break;
    }
    case "agent.save":
      if (settings) {
        if (activeRuntime?.busy && activeRuntime.agent.id === command.agent.id) throw new Error("当前会话正在运行，请等待完成后再保存当前 Agent");
        const isCurrent = activeRuntime?.agent.id === command.agent.id || (!activeRuntime && settings.currentAgentId === command.agent.id);
        settings.agents = settings.agents.some((item) => item.id === command.agent.id) ? settings.agents.map((item) => item.id === command.agent.id ? command.agent : item) : [...settings.agents, command.agent];
        if (isCurrent) currentAgent = activeAgent();
        if (isCurrent && workspace) {
          transitionStatus = `正在应用 ${command.agent.name} 配置`;
          emitState();
          try {
            // No reactivate here: applying an agent profile must rebuild the
              // active session even when its session id is already live. 用 record
              // 自己的 workspace/agent 重建，避免把焦点格的配置应用到别的格子。
              await createSession(undefined, { agentOverride: command.agent, workspaceOverride: activeRuntime?.workspace ?? workspace });
            } catch (error) {
              status = "Agent 配置应用失败";
              emitState();
              throw error;
            } finally {
              transitionStatus = undefined;
              emitState();
            }
        } else emitState();
      }
      break;
    // 渲染端上报的界面主题快照：只更内存镜像，不落盘、不改任何设置（main 侧 updateSettings
    // 对该命令无操作、空 diff 不写文件）。整体校验不过时清空——宁可不注入，也不把可疑文本
    // 拼进系统提示词。
    case "ui.themeContext":
      uiThemeContext = normalizeUiThemeContext(command.context);
      break;
    case "workspace.fileEdited":
      for (const record of liveSessions.values()) {
        if (sameWorkspacePath(record.workspace, command.workspace)) {
          recordUserFileEdit(record.fileFreshness, record.workspace!, command.relativePath);
          continue;
        }
        const boundary = workspaceAllowedBoundary(record.workspace);
        if (boundary?.some((candidate) => sameWorkspacePath(candidate, command.workspace))) {
          recordUserFileEdit(record.fileFreshness, command.workspace, command.relativePath);
        }
      }
      break;
    case "settings.save": {
      if (!settings) break;
      // 总闸是否真的翻转：只有翻转才需要重算活动集（computer_* / jev 注入与否）。
      // 无关保存（只改模型/外观等）不碰活动集，避免白做一次前缀重算。
      // 电脑控制总闸同时是能力下架开关与会话级注入的总闸。
      const computerSwitchChanged = (settings.computer?.enabled !== false) !== (command.settings.computer?.enabled !== false)
        || (settings.computer?.codeMode === true) !== (command.settings.computer?.codeMode === true);
      const computerPreviewTurnedOff = (settings.computer?.enabled !== false && settings.computer?.livePreview !== false)
        && (command.settings.computer?.enabled === false || command.settings.computer?.livePreview === false);
      // Jev 总闸同理（缺省关闭：=== true 才算开）：它决定 browser_jev_run 是否注入
      // 本次请求的活动工具集，所以翻转必须重算，否则已开的会话要等重启才生效。
      const jevSwitchChanged = (settings.jev?.enabled === true) !== (command.settings.jev?.enabled === true);
      // 浏览器/SSH 总闸同理：它们现在决定整族工具是否注入活动集（不再是「常驻激活 +
      // execute 拒绝」），翻转要重算——且遍历全部 live 会话（含 parked 后台会话），与
      // jev.save 同款。
      const browserSwitchChanged = (settings.browser?.enabled !== false) !== (command.settings.browser?.enabled !== false);
      const sshSwitchChanged = (settings.ssh?.enabled !== false) !== (command.settings.ssh?.enabled !== false);
      // 收紧后，正在运行的回合可能仍持有之前的工作区写入权限。
      const nextAccessMode = command.settings.accessMode;
      const accessModeTightened = (nextAccessMode === "read-only" && accessMode !== "read-only")
        || (nextAccessMode === "ask" && (accessMode === "workspace" || accessMode === "full"));
      settings.model = command.settings.model;
      settings.thinkingLevel = command.settings.thinkingLevel;
      settings.accessMode = command.settings.accessMode;
      settings.appearance = command.settings.appearance;
      // browser/computer 总开关镜像补齐（若内存镜像滞后，保存后开关不生效直至重启）。
      // browser/ssh 总闸兼作活动集摘除开关（翻转在下方遍历 liveSessions 重算）；
      // computer 总闸重算活动集（决定 computer_* 是否注入前缀）。
      // 人工下载偏好（downloadDir/downloadAsk）由主进程单点写入（浏览器面板），
      // 渲染端提交的 browser 对象里没有它们：合并而不是直接赋值，否则在设置页
      // 保存任意其他项就会静默抹掉下载配置。
      settings.browser = mergeBrowserSettings(command.settings.browser, settings.browser);
      settings.jev = command.settings.jev;
      settings.computer = command.settings.computer;
      settings.ssh = command.settings.ssh;
      settings.defaultWorkspace = command.settings.defaultWorkspace;
      // 全局快捷键只有主进程消费；utility 镜像一份只为满足 settings.save 的三处镜像契约。
      settings.shortcuts = command.settings.shortcuts;
      settings.compaction = normalizeCompactionSettings(command.settings.compaction);
      settings.pastedTextFold = normalizePastedTextFoldSettings(command.settings.pastedTextFold);
      thinkingLevel = command.settings.thinkingLevel;
      accessMode = command.settings.accessMode;
      if (accessModeTightened) {
        const reason = "访问模式已收紧，正在停止外部 CLI 回合。继续时按新权限执行。";
        for (const record of liveSessions.values()) {
          record.teamRuntime?.stopCodexMembers(reason);
          record.teamRuntime?.stopAntigravityMembers(reason);
        }
      }
      selectedModel = command.settings.model;
      if (activeRuntime) {
        activeRuntime.session.setThinkingLevel(thinkingLevel);
        if (selectedModel) {
          const model = modelRuntime?.getModel(selectedModel.provider, selectedModel.id);
          if (model) await switchSessionModel(activeRuntime, model);
        }
        // 总闸刚被切换（settings.computer.enabled / settings.jev.enabled）：工具的注入
        // 由它们把关，重算活动集——已开的会话内关总闸立即撤工具，不必重建会话。放在模型
        // 切换之后，保证最终活动集以最新镜像为准。
        if (computerSwitchChanged || jevSwitchChanged) reconcileActiveTools(activeRuntime);
      }
      if (computerPreviewTurnedOff) computerPreviewCast.stopAll();
      // 浏览器/SSH 总闸翻转：整族注入与否变化，遍历全部 live 会话（含 parked 后台
      // 会话）重算活动集；无关保存不碰，避免白做前缀重算。放在镜像赋值之后，以最新镜像为准。
      if (browserSwitchChanged || sshSwitchChanged) for (const record of liveSessions.values()) reconcileActiveTools(record);
      if (computerSwitchChanged) for (const record of liveSessions.values()) if (record !== activeRuntime) reconcileActiveTools(record);
      // 改 defaultWorkspace 只更新兜底值，不切换当前工作区（workspace-first 语义）。
      emitState();
      break;
    }
    case "agent.archive": {
      if (!settings || command.agentId === "default") break;
      settings.agents = settings.agents.map((item) => item.id === command.agentId ? { ...item, archived: command.archived } : item);
      // 归档的是当前/激活助手：默认助手在当前工作区打开最近会话或新建；被归档
      // 助手的旧会话仍显示、可打开、可继续（profile 保留）。
      const archivingActive = settings.currentAgentId === command.agentId || activeRuntime?.agent.id === command.agentId;
      if (command.archived && archivingActive) {
        const fallback = settings.agents.find((agent) => !agent.archived) ?? settings.agents.find((agent) => agent.id === "default");
        if (!fallback) throw new Error("没有可用的替补助手");
        settings.currentAgentId = fallback.id;
        currentAgent = fallback;
        selectedModel = currentAgent.defaultModel ?? settings.model;
        refreshAutomation();
        automationScheduler?.refresh();
        if (workspace) {
          const recent = pickRecentSession(
            currentSessions.filter((item) => item.agentId === fallback.id),
            workspace,
            { agents: settings.agents, excludeArchivedAgents: true }
          );
          let opened = false;
          if (recent) {
            try {
              await handleCommand({ type: "session.open", path: recent.path, agentId: fallback.id, workspace });
              opened = true;
            } catch (error) {
              void post({ type: "log", level: "warn", message: `恢复最近会话失败，已新建空白会话：${errorText(error)}` });
            }
          }
          if (!opened) {
            await createSession(SessionManager.create(workspace, agentWorkspaceSessionDir(getAgentDir(), fallback.id, workspace)), {
              agentOverride: fallback,
              workspaceOverride: workspace
            });
          }
        }
      }
      postRuntimeContext();
      emitState();
      break;
    }
    case "appearance.save":
      break;
    case "resources.reload":
      await runResourceOperation("正在重载能力资源", reloadRuntimeResources);
      break;
    case "mcp.server.save": {
      const server = command.server;
      const name = server.name.trim();
      if (!/^[A-Za-z0-9._-]+$/u.test(name)) throw new Error("MCP Server 名称只能包含字母、数字、点、下划线和短横线");
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const paths = mcpConfigPaths(targetWorkspace);
      const original = command.original;
      await runResourceOperation("正在保存 MCP Server", async () => {
        // 计划里带「原位置删除」：编辑时切换写入范围 = 迁移条目，而不是在两个
        // 文件里各留一份（同名时项目配置优先，残留副本会静默遮蔽这次修改）。
        const plan = runtimeMcp.planMcpServerSave(paths, { ...server, name }, original);
        if (plan.remove) removeMcpServerConfig(plan.remove.path, plan.remove.name);
        upsertMcpServerConfig(plan.targetPath, name, plan.entry);
        // 改名 = 旧名注销 + 新名注册；同名 = 替换注册（连接/工具随 Pi 侧更新）。
        const names = [name, ...(plan.remove && plan.remove.name !== name ? [plan.remove.name] : [])];
        await applyMcpToolChanges(names);
      });
      break;
    }
    case "mcp.server.auth": {
      if (!/^[A-Za-z0-9._-]+$/u.test(command.name)) throw new Error("MCP Server 名称无效");
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const { project, group, global } = mcpConfigPaths(targetWorkspace);
      const target = readConfiguredMcpServers(project, global, group).find((server) => server.name === command.name);
      if (!target) throw new Error("找不到要认证的 MCP Server");
      if (!runtimeMcp.mcpOauthEligible(target)) throw new Error("仅 HTTP（且未使用 Bearer 环境变量）的 MCP Server 支持 OAuth 认证");
      const record = command.sessionId ? resolveTargetRecord(command.sessionId) : activeRuntime;
      if (!record) throw new Error("请先打开工作区，再管理 MCP Server");
      await runResourceOperation("正在准备 MCP 授权", async () => {
        // 走 Pi 的 /mcp login：无凭据→发现/注册/开浏览器（openUrl→open-external）；
        // 已有可用凭据→直接重连。授权页等待期间 prompt 挂起，回调完成（或 90s
        // 输入超时）后返回；结果经 notify（handleMcpNotify）重推目录。
        mcpAuthPending.add(command.name);
        try {
          await record.session.prompt(`/mcp login ${command.name}`, { preflightResult: () => {} });
        } finally {
          mcpAuthPending.delete(command.name);
        }
        await refreshMcpCatalog();
      });
      break;
    }
    case "mcp.server.auth.clear": {
      if (!/^[A-Za-z0-9._-]+$/u.test(command.name)) throw new Error("MCP Server 名称无效");
      const record = command.sessionId ? resolveTargetRecord(command.sessionId) : activeRuntime;
      if (!record) throw new Error("请先打开工作区，再管理 MCP Server");
      await runResourceOperation("正在清除 MCP 凭据", async () => {
        await record.session.prompt(`/mcp logout ${command.name}`, { preflightResult: () => {} });
        await refreshMcpCatalog();
      });
      break;
    }
    case "mcp.server.toggle": {
      if (!/^[A-Za-z0-9._-]+$/u.test(command.name)) throw new Error("MCP Server 名称无效");
      await runResourceOperation(command.enabled ? "正在启用 MCP Server" : "正在停用 MCP Server", async () => {
        const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
        const { project, group, global } = mcpConfigPaths(targetWorkspace);
        const toggled = (project ? setMcpServerDisabled(project, command.name, !command.enabled) : false)
          || (group ? setMcpServerDisabled(group, command.name, !command.enabled) : false)
          || setMcpServerDisabled(global, command.name, !command.enabled);
        if (!toggled) {
          throw new Error("找不到要切换的 MCP Server");
        }
        // 停用 = 注销（关连接移工具）；启用 = 重新注册。不再需要会话重建。
        await applyMcpToolChanges([command.name]);
      });
      break;
    }
    case "mcp.server.delete": {
      if (!/^[A-Za-z0-9._-]+$/u.test(command.name)) throw new Error("MCP Server 名称无效");
      await runResourceOperation("正在删除 MCP Server", async () => {
        const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
        const { project, group, global } = mcpConfigPaths(targetWorkspace);
        const primary = command.scope === "project" ? project : command.scope === "group" ? group : global;
        const fallbacks = [project, group, global].filter((item): item is string => Boolean(item) && item !== primary);
        const removed = (primary ? removeMcpServerConfig(primary, command.name) : false)
          || fallbacks.some((candidate) => removeMcpServerConfig(candidate, command.name));
        if (!removed) throw new Error("找不到要删除的 MCP Server");
        // 删除 = 注销：unregisterMcpServer 关连接并移除工具，零会话重建。
        await applyMcpToolChanges([command.name]);
      });
      break;
    }
    case "command.save": {
      // 与 hooks.save 同款轻量模式：只写文件 + 刷目录，不重建会话、不拒绝
      // 运行中的会话（发送时重读文件，下一次发送自然生效）。
      const draft = commandCatalog.validateCommandDraft(command.command);
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const { globalDir, groupDir, projectDir } = commandPaths(targetWorkspace);
      const targetDir = command.command.scope === "project"
        ? projectDir
        : command.command.scope === "group"
          ? groupDir
          : globalDir;
      if (!targetDir) {
        throw new Error(command.command.scope === "group" ? "当前工作区未归属分组，无法保存分组级命令" : "请先打开工作区，再保存项目级命令");
      }
      commandCatalog.writeCommandFile(targetDir, draft.name, draft.description, draft.template);
      if (command.command.scope === "project") workspaceResources.invalidate(targetWorkspace);
      else workspaceResources.invalidate();
      syncCommands(targetWorkspace);
      emitResourceCatalog();
      break;
    }
    case "command.delete": {
      if (!COMMAND_NAME_PATTERN.test(command.name)) throw new Error("命令名无效");
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const { globalDir, groupDir, projectDir } = commandPaths(targetWorkspace);
      const targetDir = command.scope === "project"
        ? projectDir
        : command.scope === "group"
          ? groupDir
          : globalDir;
      if (!targetDir) {
        throw new Error(command.scope === "group" ? "当前工作区未归属分组，无法删除分组级命令" : "请先打开工作区，再删除项目级命令");
      }
      if (!commandCatalog.deleteCommandFile(targetDir, command.name)) throw new Error("找不到要删除的命令文件");
      if (command.scope === "project") workspaceResources.invalidate(targetWorkspace);
      else workspaceResources.invalidate();
      syncCommands(targetWorkspace);
      emitResourceCatalog();
      break;
    }
    case "hooks.save": {
      const draft = command.hook;
      const rule: HookRule = {
        name: draft.name.trim(),
        event: draft.event,
        ...(draft.matcher?.trim() ? { matcher: draft.matcher.trim() } : {}),
        ...(draft.timeoutMs ? { timeoutMs: draft.timeoutMs } : {}),
        action: draft.action
      };
      validateHookRule(rule);
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const { project, group, global } = hooksConfigPaths(targetWorkspace);
      const target = draft.scope === "project" ? project : draft.scope === "group" ? group : global;
      if (!target) {
        throw new Error(draft.scope === "group" ? "当前工作区未归属分组，无法保存分组级钩子" : "请先打开工作区，再保存项目级钩子");
      }
      // 钩子规则是事件触发时读取的缓存，不重建会话；也无需像 MCP 一样拒绝
      // 运行中的会话——用户可能正想在中途停用某条危险钩子。
      upsertHookConfig(target, rule);
      if (draft.scope === "project" && targetWorkspace) {
        const key = workspaceTrustKey(targetWorkspace);
        const nextTrust = applyHookSaveTrust(hookTrustData, key, rule);
        try {
          if (writeHookTrust(hooksTrustPath(), nextTrust)) hookTrustData = nextTrust;
          else post({ type: "hook-notice", kind: "warn", message: "项目钩子已保存，但信任库损坏，未覆盖原文件；该规则需在信任库修复后批准" });
        } catch (error) {
          post({ type: "hook-notice", kind: "warn", message: `项目钩子已保存，但信任记录写入失败：${errorText(error)}` });
        }
      }
      if (draft.scope === "project") workspaceResources.invalidate(targetWorkspace);
      else workspaceResources.invalidate();
      refreshHooksConfig(targetWorkspace);
      emitResourceCatalog();
      break;
    }
    case "hooks.toggle": {
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const { project, group, global } = hooksConfigPaths(targetWorkspace);
      const primary = command.scope === "project" ? project : command.scope === "group" ? group : global;
      const fallbacks = [project, group, global].filter((item): item is string => Boolean(item) && item !== primary);
      const toggled = (primary ? setHookDisabled(primary, command.name, !command.enabled) : false)
        || fallbacks.some((candidate) => setHookDisabled(candidate, command.name, !command.enabled));
      if (!toggled) throw new Error("找不到要切换的钩子");
      if (command.scope === "project") workspaceResources.invalidate(targetWorkspace);
      else workspaceResources.invalidate();
      refreshHooksConfig(targetWorkspace);
      emitResourceCatalog();
      break;
    }
    case "hooks.delete": {
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const { project, group, global } = hooksConfigPaths(targetWorkspace);
      const target = command.scope === "project" ? project : command.scope === "group" ? group : global;
      if (!target || !removeHookConfig(target, command.name)) throw new Error("找不到要删除的钩子");
      if (command.scope === "project" && targetWorkspace) {
        const key = workspaceTrustKey(targetWorkspace);
        const liveNames = project ? readConfiguredHooks(project, project).map((entry) => entry.name) : [];
        const nextTrust = pruneTrust(hookTrustData, key, liveNames);
        try {
          if (writeHookTrust(hooksTrustPath(), nextTrust)) hookTrustData = nextTrust;
          else post({ type: "hook-notice", kind: "warn", message: "项目钩子已删除，但损坏的信任库未被覆盖" });
        } catch (error) {
          post({ type: "hook-notice", kind: "warn", message: `项目钩子已删除，但信任记录清理失败：${errorText(error)}` });
        }
      }
      if (command.scope === "project") workspaceResources.invalidate(targetWorkspace);
      else workspaceResources.invalidate();
      refreshHooksConfig(targetWorkspace);
      emitResourceCatalog();
      break;
    }
    case "hooks.trust": {
      if (command.scope !== "project") throw new Error("全局钩子不需要审批");
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      if (!targetWorkspace) throw new Error("项目级钩子需要先打开工作区");
      const entry = (command.sessionId ? workspaceResources.load(targetWorkspace).hooks : hooksRules).find((item) => item.name === command.name && item.scope === "project");
      if (!entry) throw new Error("找不到要审批的项目级钩子");
      const key = workspaceTrustKey(targetWorkspace);
      const nextTrust = command.trusted
        ? trustRule(hookTrustData, key, entry.rule)
        : revokeRule(hookTrustData, key, command.name);
      if (!writeHookTrust(hooksTrustPath(), nextTrust)) throw new Error("钩子信任库损坏，未覆盖原文件；请先修复 pidesktop-hook-trust.json");
      hookTrustData = nextTrust;
      refreshHooksConfig(targetWorkspace);
      emitResourceCatalog();
      break;
    }
    case "hooks.settings": {
      if (settings) settings.hooks = command.hooks;
      emitResourceCatalog();
      break;
    }
    case "hooks.run": {
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const entry = workspaceResources.load(targetWorkspace).hooks.find((item) => item.name === command.name && item.scope === command.scope);
      if (!entry) throw new Error("找不到要测试的钩子");
      if (entry.scope === "project" && evaluateHookTrust({ scope: entry.scope, workspace: targetWorkspace, rule: entry.rule, data: hookTrustData }) !== "trusted") {
        throw new Error("项目级钩子尚未批准，测试也不会执行；请先批准执行");
      }
      const outcome = await runtimeHooks.testHook(entry.rule, command.sample, {
        agentName: () => currentAgent?.name ?? "",
        workspace: () => targetWorkspace,
        post
      });
      post({ type: "hook-run", name: command.name, scope: command.scope, event: entry.rule.event, ok: outcome.ok, ...(outcome.blocked ? { blocked: outcome.blocked } : {}), detail: outcome.detail, durationMs: outcome.durationMs, source: "test", at: Date.now() });
      break;
    }
    case "skill.toggle": {
      await runResourceOperation(command.enabled ? "正在启用 Skill" : "正在停用 Skill", async () => {
        setSkillEnabled(skillPaths().statePath, command.id, command.enabled);
        await reloadRuntimeResources();
      });
      break;
    }
    case "skill.inspect": {
      // 设置页选中条目时按需读：只认目录里已有的 id（不接受任意路径），读失败也走
      // 同一条推送（error 内联），渲染端只需要处理一种形态。
      const skill = findKnownSkillById(command.id);
      post({
        type: "skill-detail",
        detail: skill
          ? inspectSkill(skill)
          : { id: command.id, filePath: "", content: "", files: [], error: "找不到该 Skill（可能已被删除，点「重载资源」刷新列表）" }
      });
      break;
    }
    case "skill.inspect-file": {
      const skill = findKnownSkillById(command.id);
      post({
        type: "skill-file-preview",
        preview: skill
          ? inspectSkillFile(skill, command.path)
          : { id: command.id, path: command.path, content: "", error: "找不到该 Skill（可能已被删除，点「重载资源」刷新列表）" }
      });
      break;
    }
    case "skill.reveal": {
      const skill = findKnownSkillById(command.id);
      if (!skill?.filePath) throw new Error("找不到该 Skill 所在目录（请点「重载资源」刷新列表）");
      post({ type: "open-path", path: dirname(skill.filePath) });
      break;
    }
    case "skill.fork": {
      const skill = findKnownSkillById(command.id);
      if (!skill) throw new Error("找不到要复制的 Skill");
      await runResourceOperation("正在复制 Skill 到全局目录", async () => {
        forkSkillToGlobal(skill, join(getAgentDir(), "pidesktop-skills"));
        workspaceResources.invalidate();
        syncSkills(workspace);
        emitResourceCatalog();
        await refreshActiveSessionForSkills();
      });
      break;
    }
    case "skill.delete": {
      const skill = findKnownSkillById(command.id);
      if (!skill) throw new Error("找不到要删除的 Skill");
      await runResourceOperation("正在删除 Skill", async () => {
        const projectWorkspace = skill.workspacePath ?? workspace;
        const skillGroupId = skill.groupId ?? resolveWorkspaceGroupContext(workspace)?.group.id;
        const deleted = deleteLocalSkill(skill, {
          globalDir: join(getAgentDir(), "pidesktop-skills"),
          ...(skillGroupId ? { groupDir: workspaceGroupSkillsDir(getAgentDir(), skillGroupId) } : {}),
          ...(projectWorkspace ? { projectDir: resolve(projectWorkspace, ".pidesktop-skills") } : {})
        });
        // 若该目录曾由商店安装，一并清理账本记录，避免商店页残留「已安装」状态。
        if (deleted.scope === "global" || deleted.scope === "project") {
          removeInstallRecord(getAgentDir(), deleted.scope, deleted.deletedDir);
        }
        if (deleted.scope === "project") workspaceResources.invalidate(projectWorkspace);
        else workspaceResources.invalidate();
        syncSkills(workspace);
        emitResourceCatalog();
        await refreshActiveSessionForSkills();
      });
      break;
    }
    case "skill.usage.request":
    case "skill.usage.backfill": {
      const forceBackfill = command.type === "skill.usage.backfill";
      void collectAndPublishSkillUsage({ days: command.days, agentId: command.agentId, forceBackfill }).catch((error: unknown) => {
        post({ type: "error", message: `Skill 调用统计失败：${error instanceof Error ? error.message : String(error)}` });
      });
      break;
    }
    case "skill.usage.clear": {
      const { eventsPath, metaPath } = skillUsagePaths(getAgentDir());
      clearSkillUsageEvents(eventsPath, metaPath);
      void collectAndPublishSkillUsage({ days: command.days, agentId: command.agentId, forceBackfill: false }).catch((error: unknown) => {
        post({ type: "error", message: `清空 Skill 调用统计失败：${error instanceof Error ? error.message : String(error)}` });
      });
      break;
    }
    // —— Skill 商店：浏览/安装全部 fire-and-forget（不占串行命令队列），
    // 结果以 skill-store-result 推送回渲染端（错误内联，不走全局 toast）。 ——
    case "skill-store.list":
    case "skill-store.top":
    case "skill-store.categories":
    case "skill-store.detail":
    case "skill-store.install":
    case "skill-store.uninstall":
    case "skill-store.check-updates":
    case "skill-store.diff":
      runSkillStoreCommand(command);
      break;
    case "subagent.save": {
      // 子智能体定义写入目标作用域文件（项目级用当前工作区、分组级用所属分组目录）；刷新渲染端列表。
      // 保存后重建活动会话：按名委派靠 execute 实读的定义已即时可用，但系统提示里
      // 的可用清单与会话内新增的参考文本是创建会话时写入的，不重建就看不到改动。
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const groupMatch = resolveWorkspaceGroupContext(targetWorkspace);
      const effectiveProjectWorkspace = groupMatch?.isGroupHome ? undefined : targetWorkspace;
      const groupPath = groupMatch ? workspaceGroupSubagentsPath(getAgentDir(), groupMatch.group.id) : undefined;
      saveSubagent(effectiveProjectWorkspace, getAgentDir(), command.subagent, groupPath);
      if (command.subagent.scope === "project") workspaceResources.invalidate(targetWorkspace);
      else workspaceResources.invalidate();
      refreshSubagents(targetWorkspace);
      emitResourceCatalog();
      await refreshActiveSessionForSubagents();
      break;
    }
    case "subagent.delete": {
      const scope = command.scope as SubagentScope;
      const targetWorkspace = command.sessionId ? resolveTargetRecord(command.sessionId).workspace : workspace;
      const groupMatch = resolveWorkspaceGroupContext(targetWorkspace);
      const effectiveProjectWorkspace = groupMatch?.isGroupHome ? undefined : targetWorkspace;
      const groupPath = groupMatch ? workspaceGroupSubagentsPath(getAgentDir(), groupMatch.group.id) : undefined;
      if (!deleteSubagent(effectiveProjectWorkspace, getAgentDir(), command.id, scope, groupPath)) throw new Error("找不到要删除的子智能体");
      if (scope === "project") workspaceResources.invalidate(targetWorkspace);
      else workspaceResources.invalidate();
      refreshSubagents(targetWorkspace);
      emitResourceCatalog();
      break;
    }
    case "subagent.model": {
      // 内置定义只读，用户能改的只有「执行模型 / 思考等级」：写覆盖表 → 重读目录 → 刷新列表。
      saveSubagentModelOverride(getAgentDir(), command.id, command.model);
      refreshSubagents();
      emitResourceCatalog();
      break;
    }
    case "subagent.thinking": {
      // 与 subagent.model 同口径：覆盖表在执行时经 subagentCatalog 实读，不必重建会话。
      saveSubagentThinkingOverride(getAgentDir(), command.id, command.thinkingLevel);
      refreshSubagents();
      emitResourceCatalog();
      break;
    }
    case "subagent.backend": {
      // 内置定义只读，用户可通过覆盖表切换运行后端（pi / codex / antigravity），实读生效。
      saveSubagentBackendOverride(getAgentDir(), command.id, command.backend);
      refreshSubagents();
      emitResourceCatalog();
      break;
    }
    case "subagent.transcript": {
      // 只读子代理完整记录：校验路径落在当前 Agent 的 delegations/ 内（防目录逃逸，
      // pathIsWithin 现成），逐行 parse JSONL 的 message entries，经 normalizeMessages
      // 归一化为 ChatMessage[] 推送回渲染端；文件不存在（子代理尚无 assistant 输出，
      // Pi _persist 的 hasAssistant 门槛）或校验失败时走专用错误消息（弹窗内展示），
      // 不走全局 toast——否则弹窗会一直停在「正在读取」spinner。
      const root = agentSessionRoot();
      const delegationsRoot = root ? join(root, "delegations") : undefined;
      const target = resolve(command.path);
      const teamTranscript = command.kind === "team";
      if (!delegationsRoot || !pathIsWithin(delegationsRoot, target) || !target.toLowerCase().endsWith(".jsonl")) {
        post({ type: "subagent.transcript-error", childSessionId: command.childSessionId, message: teamTranscript ? "只能读取当前 Agent 的团队成员记录。" : "只能读取当前 Agent 的委派子代理记录。" });
        break;
      }
      let content: string;
      try {
        content = await readFile(target, "utf8");
      } catch {
        post({ type: "subagent.transcript-error", childSessionId: command.childSessionId, message: teamTranscript ? "成员尚未产生输出，无法查看完整记录。" : "子代理尚未产生输出，无法查看完整记录。" });
        break;
      }
      const rows = content.split(/\r?\n/u).filter(Boolean).map((line) => {
        try { return JSON.parse(line) as PersistedSessionEntry; } catch { return undefined; }
      }).filter((entry): entry is PersistedSessionEntry => Boolean(entry));
      const bundle = transcriptBundleFromEntries(rows);
      post({ type: "subagent.transcript-result", childSessionId: command.childSessionId, messages: bundle.messages, executions: bundle.executions });
      break;
    }
    case "memory.create": {
      const targetWorkspace = command.workspace
        ?? (command.sessionId ? resolveTargetRecord(command.sessionId).workspace : (activeRuntime?.workspace ?? workspace));
      const groupMatch = resolveWorkspaceGroupContext(targetWorkspace);
      const defaultLibrary = command.library
        ?? (groupMatch?.isGroupHome ? "group" : targetWorkspace ? "project" : "agent");
      const targetStore = resolveMemoryCommandStore({
        library: defaultLibrary,
        ...(command.agentId ? { agentId: command.agentId } : {}),
        ...(targetWorkspace ? { workspace: targetWorkspace } : {}),
        ...(command.groupId ? { groupId: command.groupId } : groupMatch ? { groupId: groupMatch.group.id } : {})
      });
      const outcome = targetStore.save({
        kind: command.kind,
        title: command.title,
        body: command.body,
        evidence: command.evidence,
        ...(command.rejected ? { rejected: command.rejected } : {}),
        ...(command.anchors ? { anchors: command.anchors } : {}),
        ...(command.keywords ? { keywords: command.keywords } : {}),
        ...(command.pinned !== undefined ? { pinned: command.pinned } : {}),
        force: command.force ?? true
      });
      if (!outcome.saved) throw new Error(outcome.reason);
      break;
    }
    case "memory.update": {
      const targetStore = locateMemoryStoreById(command.id, command);
      const outcome = targetStore.save({
        id: command.id,
        ...(command.kind !== undefined ? { kind: command.kind } : {}),
        ...(command.title !== undefined ? { title: command.title } : {}),
        ...(command.body !== undefined ? { body: command.body } : {}),
        ...(command.evidence !== undefined ? { evidence: command.evidence } : {}),
        ...(command.rejected !== undefined ? { rejected: command.rejected } : {}),
        ...(command.anchors !== undefined ? { anchors: command.anchors } : {}),
        ...(command.keywords !== undefined ? { keywords: command.keywords } : {}),
        ...(command.pinned !== undefined ? { pinned: command.pinned } : {}),
        ...(command.status !== undefined ? { status: command.status } : {})
      });
      if (!outcome.saved) throw new Error(outcome.reason);
      break;
    }
    case "memory.indexPreview": {
      const markdown = activeMemoryIndexMarkdown();
      post({ type: "memory.index-preview", markdown, characters: markdown.length, budget: MEMORY_SNAPSHOT_BUDGET_CHARS });
      break;
    }
    case "memory.health": {
      const entries = activeRuntime ? recordMemoryEntries(activeRuntime) : (memoryStore ? memoryStore.list() : []);
      const indexChars = activeMemoryIndexMarkdown().length;
      const activeWs = activeRuntime?.workspace ?? workspace;
      post({
        type: "memory.health",
        health: analyzeMemoryHealth(entries, {
          indexChars,
          indexBudget: MEMORY_SNAPSHOT_BUDGET_CHARS,
          anchorExists: anchorCheckerFor(activeWs)
        })
      });
      break;
    }
    case "memory.delete": {
      const targetStore = locateMemoryStoreById(command.id, command);
      const result = targetStore.forget(command.id, { permanent: command.permanent ?? true });
      if (!result.found) throw new Error(`未找到记忆条目「${command.id}」`);
      break;
    }
    case "memory.overview": {
      post({ type: "memory.overview", overview: buildMemoryOverview() });
      break;
    }
    case "memory.export": {
      const targetStore = resolveMemoryCommandStore(command);
      const libraryName = targetStore.library === "project"
        ? `项目库 · ${basename(targetStore.workspace ?? "") || "project"}`
        : targetStore.library === "group"
          ? `分组库 · ${targetStore.groupName ?? targetStore.groupId ?? "group"}`
          : `助手库 · ${targetStore.agentId}`;
      post({ type: "memory.export-result", markdown: targetStore.exportMarkdown(libraryName), libraryName });
      break;
    }
    case "memory.organize.status": {
      emitMemoryOrganizeStatus();
      break;
    }
    case "memory.organize.run": {
      await runMemoryAutoOrganizePass({
        source: "manual",
        filter: command.library ? {
          library: command.library,
          ...(command.agentId ? { agentId: command.agentId } : {}),
          ...(command.workspace ? { workspace: command.workspace } : {}),
          ...(command.groupId ? { groupId: command.groupId } : {})
        } : undefined,
        forceLlm: command.forceLlm !== false
      });
      break;
    }
    case "memory.organize.undo": {
      const historyFile = memoryOrganizeHistoryPath(getAgentDir());
      const state = readMemoryOrganizeState(historyFile);
      const closeHandles: Array<() => void> = [];
      try {
        const outcome = undoMemoryOrganizeBatch(state, command.batchId, (batch) => {
          const handle = resolveBatchStoreHandle(batch);
          if (handle.close) closeHandles.push(handle.close);
          return handle.store;
        });
        if (outcome.ok) {
          writeMemoryOrganizeState(historyFile, state);
          const text = `已撤销「${outcome.libraryName ?? "记忆库"}」整理：无损恢复 ${outcome.restoredCount} 条记忆${outcome.removedCreatedCount > 0 ? `，收回 ${outcome.removedCreatedCount} 条合并条` : ""}`;
          refreshMemory();
          post({ type: "memory.overview", overview: buildMemoryOverview() });
          emitMemoryOrganizeStatus({ at: Date.now(), ok: true, text });
          post({ type: "log", level: "info", message: text });
        } else {
          emitMemoryOrganizeStatus({ at: Date.now(), ok: false, text: outcome.error ?? "撤销失败" });
        }
      } finally {
        for (const close of closeHandles) {
          try { close(); } catch { /* ignore */ }
        }
      }
      break;
    }
    case "background.kill":
      if (!backgroundProcesses.kill(command.id)) throw new Error("找不到该后台进程");
      break;
    // —— IM 通道（2026-11-12，飞书长连接 P1）——
    // 会话准备 / 投递 / 中止都在 utility：会话文件、工具、权限、模型全在这儿。
    case "im.session.ensure":
      await ensureImSession(command);
      break;
    case "personal.save": {
      const prev = settings?.personal;
      const wasEnabled = prev?.enabled === true;
      const next = normalizePersonalSettings(command.settings);
      const modelKey = (m?: { provider: string; id: string }): string => (m ? `${m.provider}/${m.id}` : "");
      const profileChanged =
        (prev?.agentId ?? "") !== (next?.agentId ?? "")
        || (prev?.name ?? "") !== (next?.name ?? "")
        || (prev?.tagline ?? "") !== (next?.tagline ?? "")
        || (prev?.systemPrompt ?? "") !== (next?.systemPrompt ?? "")
        || modelKey(prev?.defaultModel) !== modelKey(next?.defaultModel)
        || (prev?.defaultThinkingLevel ?? "") !== (next?.defaultThinkingLevel ?? "")
        || (prev?.divMode ?? "") !== (next?.divMode ?? "");
      if (settings) settings.personal = next;
      reconcilePersonalProactiveTicker();
      const quickReadFlipped = (prev?.autonomy?.foregroundQuickReadEnabled === true) !== (next?.autonomy?.foregroundQuickReadEnabled === true);
      if (quickReadFlipped) {
        for (const candidate of liveSessions.values()) {
          if (!candidate.personalMode) continue;
          try {
            candidate.session.setActiveToolsByName(toolNamesFor(candidate, !hasImageInput(candidate.session.model)));
            refreshContextBreakdown(candidate);
          } catch {
            /* 会话已关闭时忽略 */
          }
        }
      }
      emitPersonalAutonomyStatus();
      // 若用户将回报聚合策略切为「逐条即时汇报」，立刻排空此前积压的批次待汇报项。
      if (effectivePersonalCallbackPolicy(next) === "immediate") {
        checkPersonalBatchDigests();
      }
      const allLivePersonal = [...liveSessions.values()].filter((candidate) => candidate.personalMode);
      const livePersonal = isPersonalMainCandidate(activeRuntime)
        ? activeRuntime
        : allLivePersonal.find((candidate) => isPersonalMainCandidate(candidate));
      const resolvedPersonal = runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], next);
      if (profileChanged) {
        for (const candidate of allLivePersonal) {
          if (candidate === livePersonal) continue;
          if (!runActive(candidate)) disposeRecord(candidate, { cacheForReopen: false });
          else candidate.agent = resolvedPersonal;
        }
      }
      if (next?.enabled) {
        if (!wasEnabled && activeRuntime && !activeRuntime.personalMode && !isPersonalHomeWorkspace(activeRuntime.workspace)) {
          lastWorkbenchContext = {
            workspace: activeRuntime.workspace,
            sessionId: activeRuntime.session.sessionId,
            agentId: activeRuntime.agent.id !== PERSONAL_BUILTIN_AGENT_ID ? activeRuntime.agent.id : activeAgent().id
          };
        }
        if (profileChanged && livePersonal) {
          if (!runActive(livePersonal)) {
            const wasActivePersonal = activeRuntime === livePersonal;
            const prevIm = livePersonal.im;
            disposeRecord(livePersonal, { cacheForReopen: false });
            await ensurePersonalMainSession({
              activate: wasActivePersonal || !activeRuntime,
              ...(prevIm ? { attachIm: prevIm } : {})
            });
          } else {
            livePersonal.agent = resolvedPersonal;
            emitState();
          }
        } else if (!wasEnabled || !livePersonal) {
          await ensurePersonalMainSession({ activate: true });
        } else {
          livePersonal.agent = resolvedPersonal;
          emitState();
        }
      } else {
        if (profileChanged && livePersonal) {
          if (!runActive(livePersonal)) {
            disposeRecord(livePersonal, { cacheForReopen: false });
          } else {
            livePersonal.agent = resolvedPersonal;
          }
        }
        if (wasEnabled) {
          // 若用户当前正在查看某个后台工作区会话（且非 personal-home），切回工作台直接留在该会话无缝接管；
          // 只有当前还停留在个人总控主线（或误落在 personal-home）时，才恢复工程工作台会话。
          if (activeRuntime && !activeRuntime.personalMode && !isPersonalHomeWorkspace(activeRuntime.workspace)) {
            if (settings && !activeRuntime.agent.archived && activeRuntime.agent.id !== PERSONAL_BUILTIN_AGENT_ID) {
              settings.currentAgentId = activeRuntime.agent.id;
            }
            touchRecentWorkspace(activeRuntime.workspace);
            postRuntimeContext();
            emitState();
          } else {
            const previousLive = lastWorkbenchContext?.sessionId ? liveSessions.get(lastWorkbenchContext.sessionId) : undefined;
            if (previousLive && !previousLive.personalMode && !isPersonalHomeWorkspace(previousLive.workspace)) {
              activate(previousLive);
              emitState();
            } else {
              const restoreWorkspace = resolveWorkbenchRestoreWorkspace();
              const restoreAgent = (
                lastWorkbenchContext?.agentId && lastWorkbenchContext.agentId !== PERSONAL_BUILTIN_AGENT_ID
                  ? settings?.agents.find((agent) => agent.id === lastWorkbenchContext?.agentId && !agent.archived)
                  : undefined
              ) ?? activeAgent();
              if (restoreWorkspace) {
                await createSession(undefined, {
                  reactivate: true,
                  workspaceOverride: restoreWorkspace,
                  agentOverride: restoreAgent
                });
              } else {
                emitState();
              }
            }
          }
        } else {
          emitState();
        }
      }
      break;
    }
    case "personal.newSession": {
      if (command.kind === "main") {
        await ensurePersonalMainSession({ activate: true, fresh: true });
      } else {
        await createPersonalSideSession({ activate: true, directAgentId: command.directAgentId });
      }
      break;
    }
    case "personal.focusMain": {
      await ensurePersonalMainSession({ activate: true });
      break;
    }
    case "personal.pause": {
      personalReliability?.setPaused(command.paused);
      automationScheduler?.setPaused(command.paused);
      emitPersonalStatus();
      emitAutomationQueue();
      break;
    }
    case "personal.callbacks.retry": {
      personalReliability?.resetFailedCallbacksForRetry(Date.now());
      emitPersonalStatus();
      await pumpPersonalCallbackOutbox();
      break;
    }
    case "personal.callbacks.flush": {
      if (personalReliability) {
        if (command.batchId) {
          flushPersonalBatch(command.batchId, { forceProgress: true });
        } else {
          for (const batch of personalReliability.listBatches()) {
            if (batch.pendingPayloads.length > 0) {
              flushPersonalBatch(batch.batchId, { forceProgress: true });
            }
          }
        }
        emitPersonalStatus();
        await pumpPersonalCallbackOutbox();
      }
      break;
    }
    case "personal.proposal.resolve": {
      const proposal = personalReliability?.getObserveProposal(command.id);
      if (!proposal) break;
      personalReliability?.removeObserveProposal(command.id);
      emitPersonalStatus();
      if (command.action === "approve") {
        const livePersonal = [...liveSessions.values()].find((candidate) => candidate.personalMode);
        const replyTo: AutomationReplyTarget = livePersonal
          ? {
              sessionId: livePersonal.session.sessionId,
              ...(livePersonal.session.sessionManager.getSessionFile() ? { sessionPath: livePersonal.session.sessionManager.getSessionFile() } : {}),
              agentId: livePersonal.agent.id,
              ...(livePersonal.im?.sessionKey ? { imSessionKey: livePersonal.im.sessionKey } : {}),
              source: "personal"
            }
          : { sessionId: "personal-main", source: "personal" };
        const route = findPersonalRouteByWorkspace(settings?.personal?.routes, proposal.workspace);
        dispatchAutomationTask({
          name: proposal.name,
          prompt: proposal.prompt,
          workspace: proposal.workspace,
          agentId: proposal.agentId,
          accessMode: proposal.accessMode,
          ...(route?.worktreeIsolation ? { worktreeIsolation: true } : {}),
          ...(proposal.gitTarget ? { gitTarget: proposal.gitTarget } : {}),
          replyTo
        }, proposal.agentId);
      }
      break;
    }
    case "personal.question.answer": {
      const answer = command.answer.trim();
      if (!answer) break;
      const activeSessionId = command.taskId ? automationRunSessions.get(command.taskId) : undefined;
      const live = activeSessionId ? liveSessions.get(activeSessionId) : undefined;
      if (command.taskId && live && runActive(live)) {
        const currentReport = automationWorkerReports.get(command.taskId);
        if (currentReport?.humanQuestion) {
          automationWorkerReports.set(command.taskId, { ...currentReport, humanQuestion: undefined, questionOptions: undefined });
          emitAutomationQueue();
        }
        // 拍板答复直接唤醒运行中会话时，同步刷新会话权限至当前路由/全局上限，避免困在首次降权模式。
        live.accessModeOverride = resolvePersonalReworkAccessMode(settings?.personal, live.workspace);
        await live.session.prompt(`[用户拍板答复]\n${answer}`, { streamingBehavior: "steer" });
        emitState();
        emitPaneStateFor(live);
        break;
      }
      const targetRun = resolvePersonalTargetRun(automationRuns, {
        runId: command.runId,
        taskId: command.taskId
      });
      if (targetRun) {
        rejectAndReworkAutomationRun(targetRun.id, `[用户拍板答复]\n${answer}`);
      }
      break;
    }
    case "personal.intel.get": {
      post({ type: "personal.intel", workspaces: buildPersonalIntelWorkspaces() });
      break;
    }
    case "personal.intel.reset": {
      personalDispatchIntel?.reset(automationRuns, Date.now());
      dispatchIntelSnapshotCache = undefined;
      post({ type: "personal.intel", workspaces: buildPersonalIntelWorkspaces() });
      break;
    }
    case "personal.rules.get": {
      emitPersonalPermissionRules();
      break;
    }
    case "personal.rules.revoke": {
      const store = ensurePersonalPermissionRulesStore();
      const { revoked, rules } = store.revoke(command.id);
      if (revoked) {
        permissionBroker.revokeScope(permissionScope(revoked.toolName, revoked.risk));
      }
      post({ type: "personal.rules", rules });
      break;
    }
    case "personal.rules.clear": {
      const store = ensurePersonalPermissionRulesStore();
      const existing = store.list();
      store.clear();
      for (const rule of existing) {
        permissionBroker.revokeScope(permissionScope(rule.toolName, rule.risk));
      }
      post({ type: "personal.rules", rules: [] });
      break;
    }
    case "webhook.event": {
      try {
        await handleIncomingWebhookEvent(command.rule, command.event);
      } catch (error) {
        const deliveryIds = command.event.deliveryIds?.length ? command.event.deliveryIds : [command.event.deliveryId];
        const msg = `处理 Webhook 事件异常：${errorText(error)}`;
        reportWebhookOutcome(deliveryIds, "error", msg);
        post({ type: "log", level: "warn", message: msg });
      }
      break;
    }
    case "im.prompt": {
      const record = liveSessions.get(command.sessionId);
      if (!record) {
        post({ type: "im.turn", sessionId: command.sessionId, phase: "end", status: "error", error: "会话已关闭（可能已被回收），请发送 /new 重新开始" });
        break;
      }
      if (!record.im) record.im = {};
      if (runActive(record)) {
        const queue = imPromptQueues.get(command.sessionId) ?? [];
        if (queue.length >= IM_MAX_QUEUED_PROMPTS) {
          post({ type: "im.turn", sessionId: command.sessionId, phase: "end", status: "error", error: `上一条还在处理（本会话最多排队 ${IM_MAX_QUEUED_PROMPTS} 条）` });
          break;
        }
        queue.push({ text: command.text, ...(command.attachments?.length ? { attachments: command.attachments } : {}) });
        imPromptQueues.set(command.sessionId, queue);
        post({ type: "im.turn", sessionId: command.sessionId, phase: "queued" });
        break;
      }
      startImTurn(record, command.text, { attachments: command.attachments });
      break;
    }
    case "im.steer": {
      const record = liveSessions.get(command.sessionId);
      if (!record) {
        post({ type: "im.turn", sessionId: command.sessionId, phase: "end", status: "error", error: "会话已关闭（可能已被回收），请发送 /new 重新开始" });
        break;
      }
      if (!record.im) record.im = {};
      if (runActive(record)) {
        void record.session.prompt(command.text, { streamingBehavior: "steer" }).catch((error) => {
          post({ type: "log", level: "warn", message: `IM 热插话（/steer）注入失败：${errorText(error)}` });
        });
        break;
      }
      startImTurn(record, command.text);
      break;
    }
    case "personal.autonomy.get": {
      emitPersonalAutonomyStatus();
      break;
    }
    case "personal.flush.run": {
      const targetRecord = (activeRuntime?.personalMode ? activeRuntime : undefined)
        ?? [...liveSessions.values()].find((candidate) => candidate.personalMode);
      if (!targetRecord) {
        emitPersonalAutonomyStatus({
          at: Date.now(),
          ok: false,
          text: "当前没有活跃的个人总控会话，请先切入总控并聊几句后再试"
        });
        break;
      }
      const flushed = flushPreCompactionMemories(
        targetRecord.memoryStore,
        targetRecord.session.state.messages as unknown as readonly unknown[]
      );
      const nowMs = Date.now();
      writePersonalAutonomyState(personalAutonomyStatePath(getAgentDir()), {
        lastFlush: {
          at: nowMs,
          savedCount: flushed.savedCount,
          candidateCount: flushed.candidateCount,
          titles: flushed.titles,
          source: "manual"
        }
      });
      const text = flushed.savedCount > 0
        ? `已从当前主线提取并保存 ${flushed.savedCount} 条长期偏好：${flushed.titles.join(" / ")}`
        : flushed.candidateCount > 0
          ? `识别到 ${flushed.candidateCount} 条偏好原话，但记忆库中已存在同类记录（已自动去重）`
          : "当前主线暂未发现以「记住 / 以后 / 默认 / 不要再…」表达的长期偏好原话";
      if (flushed.savedCount > 0) emitState();
      emitPersonalAutonomyStatus({ at: nowMs, ok: true, text });
      post({ type: "log", level: "info", message: `手动记忆刷盘：${text}` });
      break;
    }
    case "personal.dream.run": {
      const personalAgent = runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], settings?.personal);
      const store = agentMemoryStoreFor(personalAgent.id);
      const nowMs = Date.now();
      const res = runIdleMemoryDream(store, personalDreamUndoPath(getAgentDir()), () => nowMs);
      writePersonalAutonomyState(personalAutonomyStatePath(getAgentDir()), {
        lastDream: { at: nowMs, scanned: res.scanned, archivedCount: res.archivedCount, source: "manual" }
      });
      const text = res.archivedCount > 0
        ? `扫描 ${res.scanned} 条活跃记忆，已可逆归档 ${res.archivedCount} 条高度重复项（随时可点撤销恢复）`
        : `扫描 ${res.scanned} 条活跃记忆，库内很干净，暂无高度重复项`;
      if (res.archivedCount > 0) emitState();
      emitPersonalAutonomyStatus({ at: nowMs, ok: true, text });
      post({ type: "log", level: "info", message: `个人记忆整理完成：${text}` });
      break;
    }
    case "personal.dream.undo": {
      const personalAgent = runtimePersonal.resolvePersonalAgent(settings?.agents ?? [], settings?.personal);
      const store = agentMemoryStoreFor(personalAgent.id);
      const nowMs = Date.now();
      const undone = undoLastMemoryDream(store, personalDreamUndoPath(getAgentDir()));
      const text = undone.restoredCount > 0
        ? `已撤销上次记忆整理，无损恢复 ${undone.restoredCount} 条记忆`
        : "暂无可撤销的记忆整理快照";
      if (undone.restoredCount > 0) emitState();
      emitPersonalAutonomyStatus({ at: nowMs, ok: undone.restoredCount > 0, text });
      post({ type: "log", level: "info", message: text });
      break;
    }
    case "system.screenLock": {
      screenLocked = command.locked;
      if (!command.locked) {
        const drained = ensurePersonalLockQueue().drain();
        if (drained.length > 0) {
          const lines = drained.map((item, idx) => `${idx + 1}. 工具 \`${item.toolName}\`（${item.reason}）`);
          post({ type: "log", level: "info", message: `桌面已解锁，取出 ${drained.length} 条锁屏待解锁任务` });
          for (const item of drained) {
            const targetRecord = liveSessions.get(item.sessionId);
            if (targetRecord && !runActive(targetRecord)) {
              const resumePrompt = `[系统通知] 电脑现已解锁，刚才在锁屏期间被挂起的桌面操作（${item.toolName}）现可继续执行。请检查当前状态并按原目标继续完成。`;
              if (item.imSessionKey || targetRecord.im) {
                startImTurn(targetRecord, resumePrompt);
              } else {
                void targetRecord.session.prompt(resumePrompt).catch((error) => {
                  post({ type: "log", level: "warn", message: `解锁后恢复会话失败：${errorText(error)}` });
                });
              }
            }
          }
          if (settings?.personal?.enabled || drained.some((item) => item.imSessionKey)) {
            post({
              type: "im.proactive",
              ...(drained[0]?.imSessionKey ? { sessionKey: drained[0].imSessionKey } : {}),
              title: `桌面已解锁 · ${drained.length} 条挂起任务待续`,
              text: `电脑已解锁，锁屏期间挂起的桌面操作已恢复/就绪：\n${lines.join("\n")}`,
              tone: "answer"
            });
          }
        }
      }
      break;
    }
    case "im.abort": {
      // 中止即放弃排队消息（与 session.abort 同口径）。
      imPromptQueues.delete(command.sessionId);
      await handleCommand({ type: "session.abort", sessionId: command.sessionId });
      break;
    }
    case "permission.resolve": {
      permissionBroker.resolve(command.id, command.decision);
      break;
    }
    case "computer.appGrants.get": {
      emitComputerAppGrants();
      break;
    }
    case "computer.appGrants.revoke": {
      const store = ensureComputerAppGrantStore();
      const res = store.revoke(command.appId);
      permissionBroker.revokeScope(computerAppPermissionScope(command.appId));
      post({ type: "computer.appGrants", grants: res.grants });
      break;
    }
    case "computer.appGrants.clear": {
      const store = ensureComputerAppGrantStore();
      const res = store.clear();
      permissionBroker.clearDesktopAppSessionGrants();
      post({ type: "computer.appGrants", grants: res.grants });
      break;
    }
    case "computer.preview.dismiss": {
      computerPreviewCast.dismiss(command.sessionId, command.hwnd);
      break;
    }
    case "computer.preview.focus": {
      void computerPreviewCast.focus(command.hwnd);
      break;
    }
    case "question.resolve": {
      questionBroker.resolve(command.id, command.answers, command.model);
      break;
    }
    // —— 作品（Gallery）：全局清单命令（与 gallery_publish 工具共用同一实现）——
    case "gallery.publish": {
      // 实体按钮路径：人操作，不过权限门；目标 workspace 取命令携带的会话，
      // 缺省回落到焦点会话（跨工作区分屏时不能在激活格的项目里发布）。
      const record = command.sessionId ? resolveTargetRecord(command.sessionId) : (liveSessions.get(activeRuntime?.session.sessionId ?? "") ?? activeRuntime);
      const { app, coverNote, coverSource, created, serviceNote } = await publishGalleryApp(command.draft, record?.workspace ?? workspace);
      // 头部要分「新建」与「更新」（用户靠它判断自己改到的是不是原作品）；
      // 面板还要说清本地服务归谁托管（平台托管 / 外部复用 / 未配）。
      const headline = runtimeGallery.publishHeadline(app, created);
      const extra = [serviceNote, coverNote].filter((line) => Boolean(line)).join("；");
      // 封面没拿到真实画面（占位/失败）时如实告知用户怎么更新；正常封面不必扰。
      if (!coverSource || coverSource === "generated") post({ type: "gallery.notice", kind: "warn", message: extra ? `${headline}：${extra}` : headline });
      else post({ type: "gallery.notice", kind: "ok", message: extra ? `${headline}：${extra}` : headline });
      break;
    }
    case "gallery.remove": {
      if (bundledGalleryApps.some((candidate) => candidate.id === command.id)) {
        throw new Error("内置随包作品不支持移除");
      }
      const { list, removed } = removeGalleryApp(galleryApps, command.id);
      if (!removed) throw new Error("找不到该作品");
      galleryApps = persistGallery(galleryFilePath(), list, galleryThumbsPath(), galleryAppsPath());
      removeGalleryThumb(galleryThumbsPath(), removed.thumb);
      if (isManagedGalleryApp(removed)) {
        removeGalleryManagedApp(galleryAppsPath(), removed.id);
      }
      emitGallery();
      break;
    }
    case "gallery.update": {
      if (bundledGalleryApps.some((candidate) => candidate.id === command.id)) {
        throw new Error("内置随包作品不支持修改");
      }
      const app = galleryApps.find((candidate) => candidate.id === command.id);
      if (!app) throw new Error("找不到该作品");
      const patchKeys = Object.keys(command.patch ?? {});
      const orderOnly = patchKeys.length === 1 && patchKeys[0] === "order" && !command.cover?.trim();
      // patch 走同一套读侧归一化：非法字段被丢掉，绝不会把坏数据写进文件；
      // 身份与入口保持不变（换入口走 gallery.publish），只改 order（置顶/取消置顶）不改 updatedAt。
      const candidateRaw: Record<string, unknown> = {
        ...app,
        ...command.patch,
        id: app.id,
        kind: app.kind,
        workspace: app.workspace,
        entry: app.entry,
        thumb: app.thumb,
        coverSource: app.coverSource,
        createdAt: app.createdAt,
        updatedAt: orderOnly ? app.updatedAt : Date.now()
      };
      const merged = normalizeGalleryApp(candidateRaw);
      if (!merged) throw new Error("作品字段校验失败");
      // panel 的本地服务成对规则在「编辑登记信息」这条路上也要守：否则改一个字段
      // 就能造出「只给 command 」的面板，而它运行时只能直接开窗、服务永远起不来。
      if (merged.kind === "panel") {
        const pairError = galleryPanelServicePairError(merged.command, merged.url);
        if (pairError) throw new Error(pairError);
      }
      let nextApp = merged;
      let previousThumb: string | undefined;
      if (command.cover?.trim()) {
        await assertGalleryPathInside(app.workspace, command.cover, "封面图片");
        const cover = await generateGalleryCover(merged, command.cover, app.workspace);
        if (cover.thumb) {
          previousThumb = app.thumb;
          nextApp = { ...merged, thumb: cover.thumb, coverSource: cover.source };
        } else if (cover.failure) {
          post({ type: "gallery.notice", kind: "warn", message: `已更新作品「${merged.title}」，但封面未更新：${cover.failure}` });
        }
      }
      // 直接按 id 替换而非 upsertGalleryApp：upsert 的 `{ ...existing, ...draft }` 会把显式清空的可选字段（order/description/tags/command/url/runMode）重新复活。
      const replaced = sortGalleryApps(galleryApps.map((candidate) => (candidate.id === app.id ? nextApp : candidate)));
      galleryApps = persistGallery(galleryFilePath(), replaced, galleryThumbsPath(), galleryAppsPath());
      if (previousThumb && previousThumb !== nextApp.thumb) removeGalleryThumb(galleryThumbsPath(), previousThumb);
      emitGallery();
      break;
    }
    case "gallery.run": {
      // 内置作品只更新内存态 lastRunAt（不写入用户 gallery.json）。
      if (bundledGalleryApps.some((candidate) => candidate.id === command.id)) {
        bundledGalleryApps = bundledGalleryApps.map((candidate) => (candidate.id === command.id ? { ...candidate, lastRunAt: Date.now() } : candidate));
        emitGallery();
        break;
      }
      // 记录一次运行（只更新 lastRunAt，不覆盖 updatedAt，避免「最近运行」与「最近修改」混为一谈）。
      const app = galleryApps.find((candidate) => candidate.id === command.id);
      if (!app) throw new Error("找不到该作品");
      const updated = sortGalleryApps(galleryApps.map((candidate) => (candidate.id === app.id ? { ...candidate, lastRunAt: Date.now() } : candidate)));
      galleryApps = persistGallery(galleryFilePath(), updated, galleryThumbsPath(), galleryAppsPath());
      emitGallery();
      break;
    }
    // —— 作品包（.catapp）导出 / 导入 / 派生 ——
    case "gallery.export.preview": {
      try {
        const app = visibleGalleryApps().find((candidate) => candidate.id === command.appId);
        if (!app) throw new Error("找不到该作品");
        const preview = previewGalleryExport({
          app,
          thumbsDir: galleryThumbsPath(),
          bundledDir: bundledGalleryDir,
          rootMode: command.rootMode
        });
        post({ type: "gallery.package-result", result: { kind: "export-preview", requestId: command.requestId, ok: true, preview } });
      } catch (error) {
        post({ type: "gallery.package-result", result: { kind: "export-preview", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
      }
      break;
    }
    case "gallery.export": {
      try {
        const app = visibleGalleryApps().find((candidate) => candidate.id === command.options.appId);
        if (!app) throw new Error("找不到该作品");
        const outcome = await exportGalleryPackage({
          app,
          options: command.options,
          outputPath: command.outputPath,
          thumbsDir: galleryThumbsPath(),
          bundledDir: bundledGalleryDir
        });
        post({ type: "gallery.package-result", result: { kind: "export", requestId: command.requestId, ok: true, outcome } });
        post({ type: "gallery.notice", kind: "ok", message: `已导出作品包「${outcome.slug}-${outcome.version}.catapp」（${outcome.fileCount} 个文件）` });
      } catch (error) {
        post({ type: "gallery.package-result", result: { kind: "export", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
      }
      break;
    }
    case "gallery.import.inspect": {
      try {
        const inspect = await inspectGalleryPackage({
          packagePath: command.packagePath,
          existingApps: galleryApps,
          marketBaseUrl: command.marketBaseUrl
        });
        post({ type: "gallery.package-result", result: { kind: "import-inspect", requestId: command.requestId, ok: true, inspect } });
      } catch (error) {
        post({ type: "gallery.package-result", result: { kind: "import-inspect", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
      }
      break;
    }
    case "gallery.import.commit": {
      try {
        const previousThumbById = new Map(galleryApps.map((item) => [item.id, item.thumb]));
        post({
          type: "gallery.package-progress",
          progress: { requestId: command.requestId, stage: "extracting", message: "正在校验并解压作品包…", elapsedMs: 0 }
        });
        const outcome = await commitGalleryPackageImport({
          options: command.options,
          existingApps: galleryApps,
          appsDir: galleryAppsPath(),
          thumbsDir: galleryThumbsPath(),
          runSetup: ({ appDir, setup }) =>
            gallerySetupRunner.run({
              requestId: command.requestId,
              appDir,
              setup,
              onProgress: (update) => {
                post({
                  type: "gallery.package-progress",
                  progress: { requestId: command.requestId, ...update }
                });
              }
            })
        });
        const prevThumb = previousThumbById.get(outcome.app.id);
        const replaced = galleryApps.some((item) => item.id === outcome.app.id)
          ? sortGalleryApps(galleryApps.map((item) => (item.id === outcome.app.id ? outcome.app : item)))
          : sortGalleryApps([outcome.app, ...galleryApps]);
        galleryApps = persistGallery(galleryFilePath(), replaced, galleryThumbsPath(), galleryAppsPath());
        if (prevThumb && prevThumb !== outcome.app.thumb) removeGalleryThumb(galleryThumbsPath(), prevThumb);
        // 清理市场下载的临时缓存包（若来自 .market-cache）
        const cacheDir = resolve(galleryMarketCachePath());
        const resolvedPkg = resolve(command.options.packagePath);
        if (resolvedPkg.startsWith(`${cacheDir}${sep}`) || resolvedPkg.startsWith(`${cacheDir}/`)) {
          try { rmSync(resolvedPkg, { force: true }); } catch { /* ignore */ }
        }
        emitGallery();
        post({ type: "gallery.package-result", result: { kind: "import-commit", requestId: command.requestId, ok: true, outcome } });
        const actionWord = outcome.upgraded ? "已更新作品" : command.options.source === "market" ? "已从市场安装作品" : "已导入作品";
        const setupSuffix = outcome.setupStatus === "ok" ? "（依赖已安装）" : outcome.setupStatus === "skipped" ? "（已跳过依赖安装）" : "";
        post({ type: "gallery.notice", kind: "ok", message: `${actionWord}「${outcome.app.title}」（v${outcome.app.package?.version ?? "1.0.0"}）${setupSuffix}` });
      } catch (error) {
        if (error instanceof GalleryPackageSetupError) {
          post({
            type: "gallery.package-result",
            result: {
              kind: "import-commit",
              requestId: command.requestId,
              ok: false,
              error: error.message,
              ...(error.logTail ? { setupLog: error.logTail } : {}),
              ...(error.cancelled ? { cancelled: true } : {})
            }
          });
        } else {
          post({ type: "gallery.package-result", result: { kind: "import-commit", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
        }
      }
      break;
    }
    case "gallery.setup.run": {
      const targetApp = galleryApps.find((candidate) => candidate.id === command.appId && isManagedGalleryApp(candidate));
      if (!targetApp) {
        post({ type: "gallery.package-result", result: { kind: "setup-run", requestId: command.requestId, ok: false, error: "找不到可安装依赖的托管作品", appId: command.appId } });
        break;
      }
      const declaredSetup = targetApp.package?.setup;
      const effectiveCommand = command.commandOverride?.trim() || declaredSetup?.command?.trim();
      if (!effectiveCommand) {
        post({ type: "gallery.package-result", result: { kind: "setup-run", requestId: command.requestId, ok: false, error: "该作品未配置依赖安装命令", appId: targetApp.id } });
        break;
      }
      const effectiveSetup = {
        ...(declaredSetup ?? { command: effectiveCommand }),
        command: effectiveCommand
      };
      const outcome = await gallerySetupRunner.run({
        requestId: command.requestId,
        appDir: targetApp.workspace,
        setup: effectiveSetup,
        onProgress: (update) => {
          post({
            type: "gallery.package-progress",
            progress: { requestId: command.requestId, appId: targetApp.id, ...update }
          });
        }
      });
      const updatedApp = {
        ...targetApp,
        updatedAt: Date.now(),
        package: {
          ...targetApp.package!,
          setup: effectiveSetup,
          setupStatus: (outcome.ok ? "ok" : "failed") as "ok" | "failed",
          ...(outcome.ok ? {} : outcome.error ? { setupError: outcome.error.slice(0, 600) } : {})
        }
      };
      if (outcome.ok) {
        delete updatedApp.package.setupError;
      }
      galleryApps = persistGallery(
        galleryFilePath(),
        sortGalleryApps(galleryApps.map((item) => (item.id === updatedApp.id ? updatedApp : item))),
        galleryThumbsPath(),
        galleryAppsPath()
      );
      emitGallery();
      if (outcome.ok) {
        post({
          type: "gallery.package-result",
          result: {
            kind: "setup-run",
            requestId: command.requestId,
            ok: true,
            outcome: { app: updatedApp, setupStatus: "ok", logTail: outcome.logTail, elapsedMs: outcome.elapsedMs }
          }
        });
        post({ type: "gallery.notice", kind: "ok", message: `已为「${updatedApp.title}」完成依赖安装` });
      } else {
        post({
          type: "gallery.package-result",
          result: {
            kind: "setup-run",
            requestId: command.requestId,
            ok: false,
            error: outcome.error || "依赖安装失败",
            appId: updatedApp.id,
            ...(outcome.logTail ? { setupLog: outcome.logTail } : {}),
            ...(outcome.cancelled ? { cancelled: true } : {})
          }
        });
        post({ type: "gallery.notice", kind: "warn", message: `「${updatedApp.title}」依赖安装失败：${outcome.error || "请查看错误日志"}` });
      }
      break;
    }
    case "gallery.fork": {
      try {
        const sourceApp = visibleGalleryApps().find((candidate) => candidate.id === command.appId);
        if (!sourceApp) throw new Error("找不到源作品");
        const outcome = forkGalleryAppToDir({
          sourceApp,
          targetParentDir: command.targetParentDir,
          thumbsDir: galleryThumbsPath(),
          bundledDir: bundledGalleryDir
        });
        galleryApps = persistGallery(galleryFilePath(), sortGalleryApps([outcome.app, ...galleryApps]), galleryThumbsPath(), galleryAppsPath());
        emitGallery();
        post({ type: "gallery.package-result", result: { kind: "fork", requestId: command.requestId, ok: true, outcome } });
        post({ type: "gallery.notice", kind: "ok", message: `已派生「${outcome.app.title}」到 ${outcome.targetDir}` });
      } catch (error) {
        post({ type: "gallery.package-result", result: { kind: "fork", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
      }
      break;
    }
    // —— 自定义作品市场（内网/外网 REST API 与静态 JSON 索引）——
    case "gallery-market.source.test": {
      try {
        const baseUrl = command.baseUrl?.trim();
        if (!baseUrl) throw new Error("请先填写作品市场地址");
        const info = await galleryMarketClient.marketPing(baseUrl);
        const modeLabel = info.mode === "static" ? "静态索引源" : "市场服务";
        const countLabel = info.workCount !== undefined ? `，共 ${info.workCount} 个作品` : "";
        const message = `连接成功（${info.name ?? modeLabel}${countLabel}，延迟 ${info.latencyMs}ms）`;
        post({ type: "gallery-market-result", result: { kind: "source-test", requestId: command.requestId, ok: true, info, message } });
      } catch (error) {
        post({ type: "gallery-market-result", result: { kind: "source-test", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
      }
      break;
    }
    case "gallery-market.list": {
      try {
        const baseUrl = command.baseUrl?.trim();
        if (!baseUrl) throw new Error("尚未配置作品市场地址");
        const { total, works, marketName } = await galleryMarketClient.marketList(baseUrl, command.query);
        post({
          type: "gallery-market-result",
          result: { kind: "list", requestId: command.requestId, ok: true, query: command.query, total, works, ...(marketName ? { marketName } : {}) }
        });
      } catch (error) {
        post({ type: "gallery-market-result", result: { kind: "list", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
      }
      break;
    }
    case "gallery-market.detail": {
      try {
        const baseUrl = command.baseUrl?.trim();
        if (!baseUrl) throw new Error("尚未配置作品市场地址");
        const detail = await galleryMarketClient.marketDetail(baseUrl, command.slug, command.version);
        post({ type: "gallery-market-result", result: { kind: "detail", requestId: command.requestId, ok: true, detail } });
      } catch (error) {
        post({ type: "gallery-market-result", result: { kind: "detail", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) } });
      }
      break;
    }
    case "gallery-market.prepare-install": {
      try {
        const baseUrl = command.baseUrl?.trim();
        if (!baseUrl) throw new Error("尚未配置作品市场地址");
        pruneStaleMarketCache();
        const downloaded = await galleryMarketClient.marketDownloadPackage(baseUrl, command.slug, command.version);
        const cacheDir = galleryMarketCachePath();
        mkdirSync(cacheDir, { recursive: true });
        const safeFile = `${command.slug.replace(/[^a-zA-Z0-9._-]/gu, "_")}-${Date.now()}.catapp`;
        const cachePath = join(cacheDir, safeFile);
        writeFileSync(cachePath, downloaded.bytes);
        try {
          const inspect = await inspectGalleryPackage({
            packagePath: cachePath,
            existingApps: galleryApps,
            marketBaseUrl: downloaded.marketBaseUrl
          });
          post({
            type: "gallery-market-result",
            result: {
              kind: "prepare-install",
              requestId: command.requestId,
              ok: true,
              slug: command.slug,
              version: inspect.manifest.version,
              marketBaseUrl: downloaded.marketBaseUrl,
              inspect
            }
          });
        } catch (inspectError) {
          try { rmSync(cachePath, { force: true }); } catch { /* ignore */ }
          throw inspectError;
        }
      } catch (error) {
        post({
          type: "gallery-market-result",
          result: { kind: "prepare-install", requestId: command.requestId, ok: false, slug: command.slug, error: error instanceof Error ? error.message : String(error) }
        });
      }
      break;
    }
    case "gallery-market.publish": {
      const cacheDir = galleryMarketCachePath();
      const tmpPath = join(cacheDir, `publish-${process.pid}-${Date.now()}.catapp`);
      try {
        const baseUrl = command.baseUrl?.trim();
        if (!baseUrl) throw new Error("尚未配置作品市场地址，请先在「作品墙 → 作品市场」中填写市场地址");
        const app = visibleGalleryApps().find((candidate) => candidate.id === command.options.appId);
        if (!app) throw new Error("找不到要上架的作品");
        mkdirSync(cacheDir, { recursive: true });
        const exported = await exportGalleryPackage({
          app,
          options: command.options,
          outputPath: tmpPath,
          thumbsDir: galleryThumbsPath(),
          bundledDir: bundledGalleryDir
        });
        const archiveBytes = await readFile(tmpPath);
        const uploaded = await galleryMarketClient.marketUploadPackage(baseUrl, archiveBytes, {
          ...(command.changelog ? { changelog: command.changelog } : {}),
          ...(command.token ? { token: command.token } : {}),
          ...(command.overwrite ? { overwrite: true } : {})
        });
        post({
          type: "gallery-market-result",
          result: {
            kind: "publish",
            requestId: command.requestId,
            ok: true,
            slug: uploaded.slug,
            version: uploaded.version,
            marketBaseUrl: uploaded.marketBaseUrl,
            ...(uploaded.replaced ? { replaced: true } : {}),
            fileCount: exported.fileCount,
            archiveBytes: exported.archiveBytes
          }
        });
        post({
          type: "gallery.notice",
          kind: "ok",
          message: `已将「${command.options.title}」v${uploaded.version} 上架到作品市场`
        });
      } catch (error) {
        post({
          type: "gallery-market-result",
          result: { kind: "publish", requestId: command.requestId, ok: false, error: error instanceof Error ? error.message : String(error) }
        });
      } finally {
        try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
      }
      break;
    }
  }
}

// —— 面板作品零 Key AI 推理桥（独立于会话串行队列，不阻塞主聊天）——
const panelAiControllers = new Map<string, AbortController>();
// —— 作品包安装期依赖执行器（npm / pip / .venv，独立于串行队列，支持实时进度与取消）——
const gallerySetupRunner = new GallerySetupRunner();

async function resolvePanelAiModel(requested?: string): Promise<Model<Api> | undefined> {
  if (!modelRuntime) return undefined;
  const pick = (candidate: Model<Api> | undefined): Model<Api> | undefined => {
    if (!candidate) return undefined;
    if (!modelRuntime!.hasConfiguredAuth(candidate.provider)) return undefined;
    return applyModelOverrides(candidate);
  };
  const spec = requested?.trim();
  if (spec) {
    const slash = spec.indexOf("/");
    if (slash > 0) {
      const exact = pick(modelRuntime.getModel(spec.slice(0, slash), spec.slice(slash + 1)));
      if (exact) return exact;
    }
    const available = await modelRuntime.getAvailable();
    const byId = available.find((item) => item.id === spec || `${item.provider}/${item.id}` === spec);
    if (byId) return pick(byId);
    return undefined;
  }
  const active = pick(activeRuntime?.session.model);
  if (active) return active;
  const preferred = pickNewSessionModel(currentAgent?.defaultModel, settings?.model);
  if (preferred) {
    const resolved = pick(modelRuntime.getModel(preferred.provider, preferred.id));
    if (resolved) return resolved;
  }
  const available = await modelRuntime.getAvailable();
  return pick(available[0]);
}

async function handlePanelAiRequest(requestId: string, request: PanelAiRequest): Promise<void> {
  const model = await resolvePanelAiModel(request.model);
  if (!model || !modelRuntime) {
    post({
      type: "panel.ai.event",
      requestId,
      event: {
        type: "error",
        message: request.model
          ? `找不到已配置鉴权的模型：${request.model}（请在设置 → 模型服务中检查）`
          : "当前没有可用的已配置模型（请先在设置 → 模型服务中配置至少一个模型）"
      }
    });
    return;
  }
  const controller = new AbortController();
  panelAiControllers.set(requestId, controller);
  const now = Date.now();
  const messages: Context["messages"] = request.messages.map((msg, index) => {
    if (msg.role === "user") {
      return { role: "user", content: msg.content, timestamp: now + index } satisfies UserMessage;
    }
    if (msg.role === "tool") {
      return {
        role: "toolResult",
        toolCallId: msg.toolCallId,
        toolName: msg.toolName,
        content: [{ type: "text", text: msg.content }],
        isError: msg.isError === true,
        timestamp: now + index
      } satisfies ToolResultMessage;
    }
    const parts: (TextContent | ThinkingContent | ToolCall)[] = [];
    if (msg.thinking || msg.thinkingSignature) {
      parts.push({
        type: "thinking",
        thinking: msg.thinking ?? "",
        ...(msg.thinkingSignature ? { thinkingSignature: msg.thinkingSignature } : {})
      });
    }
    if (msg.content) {
      parts.push({ type: "text", text: msg.content });
    }
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      for (const call of msg.toolCalls) {
        parts.push({
          type: "toolCall",
          id: call.id,
          name: call.name,
          arguments: call.arguments as JsonObject,
          ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {})
        });
      }
    }
    return {
      role: "assistant",
      content: parts,
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: msg.toolCalls && msg.toolCalls.length > 0 ? "toolUse" : "stop",
      timestamp: now + index
    } satisfies AssistantMessage;
  });
  const piTools: Tool[] | undefined = request.tools && request.tools.length > 0
    ? request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
      }))
    : undefined;
  const context: Context = {
    ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
    messages,
    ...(piTools ? { tools: piTools } : {})
  };
  const effectiveModel = applyModelOverrides(model) as Model<Api> & { thinkingLevelMap?: ThinkingLevelMap };
  const availableThinking = supportedThinkingLevels(effectiveModel.thinkingLevelMap, effectiveModel.reasoning);
  const requestedThinking = request.thinkingLevel ?? activeRuntime?.session.thinkingLevel ?? settings?.thinkingLevel ?? "medium";
  const effectiveThinking = clampThinkingLevel(availableThinking, requestedThinking);
  const normalizePanelToolCall = (call: ToolCall): { id: string; name: string; arguments: Record<string, unknown>; thoughtSignature?: string } => ({
    id: call.id,
    name: call.name,
    arguments: (call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments) ? call.arguments : {}) as Record<string, unknown>,
    ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {})
  });
  try {
    const stream = modelRuntime.streamSimple(effectiveModel, context, {
      signal: controller.signal,
      ...(effectiveThinking !== "off" ? { reasoning: effectiveThinking } : {}),
      ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {})
    });
    let accumulated = "";
    let accumulatedThinking = "";
    const streamedToolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown>; thoughtSignature?: string }> = [];
    let emittedTerminal = false;
    for await (const event of stream) {
      if (controller.signal.aborted) break;
      if (event.type === "text_delta") {
        accumulated += event.delta;
        post({ type: "panel.ai.event", requestId, event: { type: "delta", text: event.delta } });
      } else if (event.type === "thinking_delta") {
        accumulatedThinking += event.delta;
        post({ type: "panel.ai.event", requestId, event: { type: "thinking", text: event.delta } });
      } else if (event.type === "toolcall_end") {
        const toolCall = normalizePanelToolCall(event.toolCall);
        streamedToolCalls.push(toolCall);
        post({ type: "panel.ai.event", requestId, event: { type: "tool_call", toolCall } });
      } else if (event.type === "done") {
        const finalText = event.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") || accumulated;
        const thinkingParts = event.message.content.filter((part): part is ThinkingContent => part.type === "thinking");
        const finalThinking = thinkingParts.map((part) => part.thinking).join("") || accumulatedThinking || undefined;
        const thinkingSignature = thinkingParts.find((part) => part.thinkingSignature)?.thinkingSignature;
        const finalToolCalls = event.message.content
          .filter((part): part is ToolCall => part.type === "toolCall")
          .map(normalizePanelToolCall);
        const resolvedToolCalls = finalToolCalls.length > 0 ? finalToolCalls : streamedToolCalls;
        const stopReason = event.reason === "toolUse" || event.reason === "length" || event.reason === "stop"
          ? event.reason
          : resolvedToolCalls.length > 0
            ? "toolUse"
            : "stop";
        const usage = event.message.usage ? { input: event.message.usage.input, output: event.message.usage.output } : undefined;
        post({
          type: "panel.ai.event",
          requestId,
          event: {
            type: "done",
            text: finalText,
            model: `${model.provider}/${model.id}`,
            thinkingLevel: effectiveThinking,
            stopReason,
            ...(resolvedToolCalls.length > 0 ? { toolCalls: resolvedToolCalls } : {}),
            ...(finalThinking ? { thinking: finalThinking } : {}),
            ...(thinkingSignature ? { thinkingSignature } : {}),
            ...(usage ? { usage } : {})
          }
        });
        emittedTerminal = true;
      } else if (event.type === "error") {
        post({
          type: "panel.ai.event",
          requestId,
          event: { type: "error", message: event.error.errorMessage || "模型推理失败" }
        });
        emittedTerminal = true;
      }
    }
    if (!emittedTerminal && !controller.signal.aborted) {
      post({
        type: "panel.ai.event",
        requestId,
        event: {
          type: "done",
          text: accumulated,
          model: `${model.provider}/${model.id}`,
          thinkingLevel: effectiveThinking,
          stopReason: streamedToolCalls.length > 0 ? "toolUse" : "stop",
          ...(streamedToolCalls.length > 0 ? { toolCalls: streamedToolCalls } : {}),
          ...(accumulatedThinking ? { thinking: accumulatedThinking } : {})
        }
      });
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      post({ type: "panel.ai.event", requestId, event: { type: "error", message: errorText(error) } });
    }
  } finally {
    panelAiControllers.delete(requestId);
  }
}

/** 面板作品长期记忆桥接（复用项目库 + 助手库 SQLite 检索与三道写入门禁）。 */
function handlePanelMemoryRequest(requestId: string, panelWorkspace: string, request: PanelMemoryRequest): void {
  try {
    if (settings?.memory?.enabled === false) {
      post({ type: "panel.memory.result", requestId, ok: false, error: "长期记忆功能当前已停用（可在记忆面板重新开启）" });
      return;
    }
    const agentId = currentAgent?.id ?? "default";
    const agentStore = agentMemoryStoreFor(agentId);
    const targetWorkspace = panelWorkspace.trim() || workspace;
    const panelGroupMatch = resolveWorkspaceGroupContext(targetWorkspace);
    const projectStore = targetWorkspace && !panelGroupMatch?.isGroupHome ? workspaceMemoryStoreFor(targetWorkspace) : undefined;
    const groupStore = panelGroupMatch ? groupMemoryStoreFor(panelGroupMatch.group.id, panelGroupMatch.group.name) : undefined;
    const allStores = [projectStore, groupStore, agentStore].filter((item): item is MemoryStore => Boolean(item));

    if (request.action === "search") {
      const selectedStores = request.scope === "project"
        ? (projectStore ? [projectStore] : [])
        : request.scope === "group"
          ? (groupStore ? [groupStore] : [])
          : request.scope === "agent"
            ? [agentStore]
            : allStores;
      const kind = request.kind && (MEMORY_KINDS as readonly string[]).includes(request.kind)
        ? (request.kind as MemoryKind)
        : undefined;
      if (request.kind && !kind) {
        post({ type: "panel.memory.result", requestId, ok: false, error: `kind 必须是 ${MEMORY_KINDS.join(" / ")} 之一` });
        return;
      }
      const hits = searchAcrossMemoryStores(selectedStores, {
        ...(request.query ? { query: request.query } : {}),
        ...(kind ? { kind } : {}),
        ...(request.anchor ? { anchor: request.anchor } : {}),
        ...(request.pinnedOnly ? { pinnedOnly: true } : {}),
        ...(request.limit ? { limit: request.limit } : {})
      });
      post({
        type: "panel.memory.result",
        requestId,
        ok: true,
        data: {
          hits: hits.map((hit) => ({ score: hit.score, entry: hit.entry })),
          total: hits.length
        }
      });
      return;
    }

    if (request.action === "get") {
      const entries = [];
      for (const id of request.ids) {
        for (const store of allStores) {
          const entry = store.get(id, { touch: true });
          if (entry) {
            entries.push(entry);
            break;
          }
        }
      }
      post({ type: "panel.memory.result", requestId, ok: true, data: { entries } });
      return;
    }

    // action === "save"
    const kind = request.kind && (MEMORY_KINDS as readonly string[]).includes(request.kind)
      ? (request.kind as MemoryKind)
      : undefined;
    if (request.kind && !kind) {
      post({ type: "panel.memory.result", requestId, ok: false, error: `kind 必须是 ${MEMORY_KINDS.join(" / ")} 之一` });
      return;
    }
    let targetStore: MemoryStore | undefined;
    if (request.id) {
      targetStore = allStores.find((store) => Boolean(store.get(request.id!)));
      if (!targetStore) {
        post({ type: "panel.memory.result", requestId, ok: false, error: `未找到记忆条目「${request.id}」` });
        return;
      }
    } else if (request.supersedes) {
      targetStore = allStores.find((store) => Boolean(store.get(request.supersedes!)));
      if (!targetStore) {
        post({ type: "panel.memory.result", requestId, ok: false, error: `要取代的旧记忆「${request.supersedes}」不存在` });
        return;
      }
    } else {
      targetStore = request.agentScoped || !projectStore ? agentStore : projectStore;
    }
    const outcome = targetStore.save({
      ...(request.id ? { id: request.id } : {}),
      ...(kind ? { kind } : {}),
      ...(request.title !== undefined ? { title: request.title } : {}),
      ...(request.body !== undefined ? { body: request.body } : {}),
      ...(request.evidence !== undefined ? { evidence: request.evidence } : {}),
      ...(request.rejected !== undefined ? { rejected: request.rejected } : {}),
      ...(request.anchors ? { anchors: request.anchors } : {}),
      ...(request.keywords ? { keywords: request.keywords } : {}),
      ...(request.pinned !== undefined ? { pinned: request.pinned } : {}),
      ...(request.supersedes ? { supersedes: request.supersedes } : {}),
      ...(request.force ? { force: true } : {})
    });
    post({ type: "panel.memory.result", requestId, ok: true, data: outcome });
  } catch (error) {
    post({ type: "panel.memory.result", requestId, ok: false, error: errorText(error) });
  }
}

let commandQueue = Promise.resolve();
let runtimeShuttingDown = false;

/**
 * 优雅退出收尾（幂等）：回收全部活跃会话（含 stdio MCP 子进程、Team、目录监听）、
 * 定时调度器、后台进程扫描、Python Computer Worker、SQLite 记忆库句柄以及待落盘索引。
 * 同时挂在 `runtime.shutdown` 指令与 `parentPort.on("close")` 两条路径上，保证任何关闭都不漏收。
 */
function shutdownRuntime(): void {
  if (runtimeShuttingDown) return;
  runtimeShuttingDown = true;
  gallerySetupRunner.dispose();
  if (pendingFlushTimer) {
    clearTimeout(pendingFlushTimer);
    pendingFlushTimer = undefined;
    hasPendingFlush = false;
  }
  if (liveFlushTimer) {
    clearTimeout(liveFlushTimer);
    liveFlushTimer = undefined;
  }
  if (webhookRetryTimer) {
    clearTimeout(webhookRetryTimer);
    webhookRetryTimer = undefined;
  }
  pendingWebhookDispatches.length = 0;
  for (const controller of panelAiControllers.values()) controller.abort();
  panelAiControllers.clear();
  codexBridge.shutdown();
  antigravityBridge.shutdown();
  try {
    runtimeHooks.disposeHookProcesses();
  } catch {
    // best-effort
  }
  try {
    automationScheduler?.stop();
  } catch {
    // best-effort
  }
  stopPersonalProactiveTicker();
  stopMemoryAutoOrganizeTicker();
  for (const record of [...liveSessions.values()]) {
    try {
      disposeRecord(record, { cacheForReopen: false, keepBrowserTab: true, shuttingDown: true });
    } catch {
      // best-effort
    }
  }
  try {
    void Promise.resolve(modelRuntime?.dispose()).catch(() => {});
  } catch {
    // best-effort
  }
  for (const store of agentMemoryStores.values()) {
    try {
      store.close();
    } catch {
      // best-effort
    }
  }
  agentMemoryStores.clear();
  for (const store of workspaceMemoryStores.values()) {
    try {
      store.close();
    } catch {
      // best-effort
    }
  }
  workspaceMemoryStores.clear();
  for (const store of groupMemoryStores.values()) {
    try {
      store.close();
    } catch {
      // best-effort
    }
  }
  groupMemoryStores.clear();
  try {
    computerPreviewCast.stopAll();
    disposeComputerWorkers();
  } catch {
    // best-effort
  }
  try {
    personalDispatchIntel?.flush();
  } catch {
    // best-effort
  }
  try {
    backgroundProcesses.dispose();
  } catch {
    // best-effort
  }
  if (sessionIndexSaveTimer) {
    flushSessionIndex();
  }
  if (sessionTextIndexSaveTimer) {
    clearTimeout(sessionTextIndexSaveTimer);
    sessionTextIndexSaveTimer = undefined;
    if (sessionTextIndex) {
      try {
        saveSessionTextIndex(sessionTextIndexPath(), sessionTextIndex);
      } catch {
        // best-effort
      }
    }
  }
}

// 主进程关掉通道（退出/重建运行时）时尽力释放 OAuth 回调服务器与全部子资源；
// （Electron 类型只声明了 message 事件，close 需按通用 EventEmitter 挂。）
(parentPort as unknown as NodeJS.EventEmitter).on("close", () => {
  shutdownRuntime();
});
parentPort.on("message", (event: { data: RuntimeCommand }) => {
  if (event.data.type === "runtime.shutdown") {
    shutdownRuntime();
    post({ type: "runtime.shutdown-ack" });
    return;
  }
  if (event.data.type === "runtime-pack.updated") {
    applyUtilityRuntimeEnv(event.data.runtimeEnv);
    return;
  }
  // 面板作品 AI 底座请求：并发执行、不入会话串行队列，避免阻塞主聊天。
  if (event.data.type === "panel.ai.request") {
    void handlePanelAiRequest(event.data.requestId, event.data.request);
    return;
  }
  if (event.data.type === "panel.ai.cancel") {
    const controller = panelAiControllers.get(event.data.requestId);
    if (controller) {
      controller.abort();
      panelAiControllers.delete(event.data.requestId);
    }
    return;
  }
  if (event.data.type === "panel.memory.request") {
    handlePanelMemoryRequest(event.data.requestId, event.data.workspace, event.data.request);
    return;
  }
  // 作品包导入/依赖安装可能持续数分钟（npm/pip），不能阻塞主会话串行队列；取消指令同步立即生效。
  if (event.data.type === "gallery.import.cancel") {
    gallerySetupRunner.cancel(event.data.requestId);
    return;
  }
  if (event.data.type === "gallery.import.commit" || event.data.type === "gallery.setup.run") {
    void dispatchWithQueueReceipt(event.data, handleCommand, post, errorText).catch((error) => {
      post({ type: "error", message: errorText(error) });
    });
    return;
  }
  // 外部 CLI 进程桥的内部消息（启动回执 / stdio 事件）：必须最先消费，不入串行命令队列。
  if (codexBridge.handleMessage(event.data)) return;
  if (antigravityBridge.handleMessage(event.data)) return;
  // Browser RPC results resolve tool executions directly — queueing them
  // behind serialized commands would stall the run for no reason.
  if (event.data.type === "browser-automation.result") {
    resolveBrowserAutomation(event.data.requestId, event.data.result);
    return;
  }
  if (event.data.type === "browser-automation.hold") {
    setBrowserSessionHold(event.data.sessionKey, event.data.held);
    return;
  }
  if (event.data.type === "ssh-automation.result") {
    resolveSshAutomation(event.data.requestId, event.data.result);
    return;
  }
  if (event.data.type === "design-snapshot.result") {
    resolveDesignSnapshot(event.data.requestId, event.data.result);
    return;
  }
  // 取消不能排在新建命令后面，否则它总会等到创建完成才生效。
  if (event.data.type === "session.cancel-new") {
    sessionNewClaims.cancel(event.data.requestId);
    return;
  }
  // 停止会话 / 杀单条 shell 执行同样不能排在 session.open / settings 等串行队列后面，
  // 否则切话题建会话期间点击「停止」会等前一条命令全部跑完才生效（内部全同步操作）。
  if (event.data.type === "session.abort" || event.data.type === "session.killExecution") {
    void dispatchWithQueueReceipt(event.data, handleCommand, post, errorText).catch((error) => {
      post({ type: "error", message: errorText(error), sessionId: commandSessionId(event.data) });
    });
    return;
  }
  // 前台会话打开的请求合并（2026-11-18 P0）：意图必须在**入队之前**登记，
  // 正在等待/执行的旧恢复才能在阶段边界发现「用户已经切走」。其余入队命令
  // 一律关闭当前连续批次（屏障：open A → prompt → open B 里 B 不能越过 A）。
  // watch 同时登记/解除分屏保护，供协调器判断哪些打开不得跳过。
  const openTicket = event.data.type === "session.open" ? registerSessionOpenIntent(event.data) : undefined;
  if (!openTicket) {
    if (event.data.type === "session.watch") {
      if (event.data.watch) sessionOpenCoordinator.protectSession(event.data.sessionId);
      else sessionOpenCoordinator.unprotectSession(event.data.sessionId);
    }
    sessionOpenCoordinator.barrier();
  }
  const requestId = event.data.type === "session.new" ? event.data.requestId : undefined;
  const claim = requestId ? sessionNewClaims.register(requestId) : undefined;
  commandQueue = commandQueue
    .then(() => dispatchWithQueueReceipt(event.data, handleCommand, post, errorText))
    .catch((error) => {
      // 被更晚的前台打开取代属于正常流程：不弹「打开失败」，新目标接管 opening 提示。
      if (openTicket?.isSuperseded()) return;
      if (event.data.type === "session.new" && event.data.requestId) {
        post({ type: "session.new-result", requestId: event.data.requestId, ok: false, error: errorText(error) });
        return;
      }
      // 带上命令所属会话：渲染端据此收起那一格的乐观待回复并就地提示（见
      // command-error.ts —— runtime:send 永不 reject，失败只能靠推送告知）。
      post({ type: "error", message: errorText(error), sessionId: commandSessionId(event.data) });
    })
    .finally(() => {
      if (requestId && claim) sessionNewClaims.finish(requestId, claim);
      // 票根必须释放（成功/失败/跳过都走这里），否则登记表会无界增长。
      if (openTicket) sessionOpenCoordinator.finish(openTicket.seq);
    });
});
