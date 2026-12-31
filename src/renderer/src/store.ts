import { create } from "zustand";
import { applyResumeStatePatch, applyRuntimeStatePatch, applySessionStatePatch } from "../../shared/snapshot-patch";
import { MAX_SESSION_BASELINES, createSessionBaselineCache } from "../../shared/session-baseline-cache";
import { DEFAULT_AUTOMATION_CONFIG } from "../../shared/automation";
import { appearanceCommitOpen, committedAppearance } from "./lib/appearance-commit";
import type {
  AutomationConfig,
  AutomationQueueState,
  AutomationRunRecord,
  AutomationTask,
  ChatMessage,
  CheckpointRollbackResult,
  ComputerAppGrant,
  ComputerPreviewFrame,
  ContextInspection,
  CustomProviderModel,
  CustomThemeDefinition,
  DesktopSettings,
  GalleryApp,
  GalleryImportInspectResult,
  GalleryMarketPingInfo,
  GalleryMarketResult,
  GalleryMarketSettings,
  GalleryMarketWork,
  GalleryMarketWorkDetail,
  ThemeMarketPingInfo,
  ThemeMarketResult,
  ThemeMarketSettings,
  ThemeMarketTheme,
  ThemeMarketThemeDetail,
  GalleryServiceRecord,
  HookEventName,
  ImStatus,
  IntranetUpdateNotice,
  IntranetUpdateState,
  MemoryEntry,
  MemoryHealth,
  MemoryOrganizeStatus,
  MemoryOverview,
  ModelOption,
  PermissionRequest,
  PersonalAutonomyStatus,
  PersonalDispatchIntelWorkspace,
  PersonalPermissionRule,
  PersonalRuntimeStatus,
  ProviderOption,
  ProviderSettings,
  QuestionRequest,
  RemoteBridgeStatus,
  ResourceCatalog,
  RuntimeMessage,
  RuntimeSnapshot,
  SessionPaneSnapshot,
  SessionSearchHit,
  SkillDetail,
  SkillFilePreview,
  SkillStoreCategory,
  SkillUsageStats,
  SkillStoreDetail,
  WebhookDeliveryRecord,
  WebhookGatewayConfig,
  WebhookGatewayStatus,
  SkillStoreFile,
  SkillStoreInstallSummary,
  SkillStoreIntranetSettings,
  SkillStoreQuery,
  SkillStoreResult,
  SkillStoreSkill,
  SkillStoreUpdateItem,
  SkillStoreVersion,
  SkillStoreVersionDiff,
  TeamSnapshot,
  Todo,
  ToolExecution,
  TeamLeadSummary,
  TeamMemberActivity,
  TeamMemberActivityStep,
  TeamMemberReport,
  TeamMemberSummary,
  TeamMessageSummary,
  TeamMemberSettlement,
  TeamStopResult,
  TeamTaskSummary,
  UsageStats
} from "../../shared/protocol";

/** 团队快照的内容比较：IPC 结构化克隆后引用必不相等，只能逐字段比较。 */
export function teamSnapshotEqual(left: TeamSnapshot | undefined, right: TeamSnapshot | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.running !== right.running || (left.stopping ?? 0) !== (right.stopping ?? 0)) return false;
  if (left.members.length !== right.members.length) return false;
  if (!left.members.every((member, index) => memberSummaryEqual(member, right.members[index]))) return false;
  const leftTasks = left.tasks ?? [];
  const rightTasks = right.tasks ?? [];
  if (leftTasks.length !== rightTasks.length) return false;
  if (!leftTasks.every((task, index) => taskSummaryEqual(task, rightTasks[index]))) return false;
  if (!leadSummaryEqual(left.lead, right.lead)) return false;
  const leftMessages = left.messages ?? [];
  const rightMessages = right.messages ?? [];
  if (leftMessages.length !== rightMessages.length) return false;
  return leftMessages.every((message, index) => messageSummaryEqual(message, rightMessages[index]));
}

function reportEqual(left: TeamMemberReport | undefined, right: TeamMemberReport | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.text === right.text && left.at === right.at;
}

function leadSummaryEqual(left: TeamLeadSummary | undefined, right: TeamLeadSummary | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.model === right.model
    && left.status === right.status
    && left.tokens === right.tokens
    && left.cost === right.cost
    && left.steps === right.steps
    && left.contextPercent === right.contextPercent;
}

function messageSummaryEqual(left: TeamMessageSummary | undefined, right: TeamMessageSummary | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.id === right.id
    && left.sender === right.sender
    && left.target === right.target
    && left.text === right.text
    && left.at === right.at
    && left.kind === right.kind;
}

function activityStepEqual(left: TeamMemberActivityStep | undefined, right: TeamMemberActivityStep | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.tool === right.tool
    && left.detail === right.detail
    && left.status === right.status
    && left.startedAt === right.startedAt
    && left.endedAt === right.endedAt
    && left.durationMs === right.durationMs
    && left.toolCallId === right.toolCallId;
}

function memberActivityEqual(left: TeamMemberActivity | undefined, right: TeamMemberActivity | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.steps !== right.steps
    || left.startedAt !== right.startedAt
    || left.lastActiveAt !== right.lastActiveAt
    || left.currentTool !== right.currentTool
    || left.currentDetail !== right.currentDetail
    || left.tokens !== right.tokens
    || left.cost !== right.cost
    || left.contextPercent !== right.contextPercent
    || left.recent.length !== right.recent.length) return false;
  return left.recent.every((step, index) => activityStepEqual(step, right.recent[index]));
}

function settlementEqual(left: TeamMemberSettlement | undefined, right: TeamMemberSettlement | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.id === right.id
    && left.outcome === right.outcome
    && left.summary === right.summary
    && left.error === right.error
    && left.reported === right.reported
    && left.at === right.at
    && stringArrayEqual(left.artifacts, right.artifacts)
    && stringArrayEqual(left.taskIds, right.taskIds)
    && (left.blocker === undefined ? right.blocker === undefined
      : right.blocker !== undefined && left.blocker.kind === right.blocker.kind
        && left.blocker.toolName === right.blocker.toolName && left.blocker.summary === right.blocker.summary);
}

function memberSummaryEqual(left: TeamMemberSummary | undefined, right: TeamMemberSummary | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.name === right.name
    && left.status === right.status
    && left.description === right.description
    && left.subagent === right.subagent
    // 运行来源（codex / 缺省 Pi）也必须参与比较：漏了它，同一成员从 Pi 变成 Codex 时
    // 快照被判「没变」，看板上的来源标识会停在旧值。
    && left.backend === right.backend
    && left.color === right.color
    && left.error === right.error
    && left.sessionId === right.sessionId
    && left.sessionFile === right.sessionFile
    && left.model === right.model
    && left.thinkingLevel === right.thinkingLevel
    && left.taskId === right.taskId
    && left.taskSubject === right.taskSubject
    && memberActivityEqual(left.activity, right.activity)
    && reportEqual(left.lastReport, right.lastReport)
    && settlementEqual(left.settlement, right.settlement);
}

function stringArrayEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function taskSummaryEqual(left: TeamTaskSummary | undefined, right: TeamTaskSummary | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.id === right.id
    && left.revision === right.revision
    && left.subject === right.subject
    && left.status === right.status
    && left.ownerName === right.ownerName
    && left.ready === right.ready
    && stringArrayEqual(left.blockedBy, right.blockedBy)
    && stringArrayEqual(left.writeScopes, right.writeScopes)
    && stringArrayEqual(left.writeScopeWarnings, right.writeScopeWarnings);
}

export interface HookNotice {
  kind: "info" | "warn";
  message: string;
  at: number;
}

/** 面板“测试”按钮最近一次钩子试跑的结果（hooks.run → hook-run 推送）。 */
export interface HookRunResult {
  name: string;
  scope: "project" | "group" | "global";
  event: HookEventName;
  ok: boolean;
  blocked?: boolean;
  detail: string;
  durationMs: number;
  source: "trigger" | "test";
  at: number;
}

/** 最近一次 checkpoint 回滚结果（checkpoint-result 推送）；App 据此 toast + 刷新工作区树。 */
export interface CheckpointResultInfo {
  sessionId: string;
  results: CheckpointRollbackResult[];
  message?: string;
  at: number;
}

/** 最近一次自动化任务运行结果（automation-run 推送）；App 据此给**失败/中止**弹 toast（成功与投递静默）。running=开始（置顶运行中条目），ok/error/aborted/delivered=终态。 */
export interface AutomationRunInfo {
  id: string;
  status: "ok" | "error" | "aborted" | "delivered" | "running";
  taskName?: string;
  /** 终态推送携带的运行记录 id（失败/中止 toast 的「查看结果」直达寻址）。 */
  runId?: string;
  message?: string;
  at: number;
}

function queuedMessagesEqual(left: RuntimeSnapshot["queuedMessages"], right: RuntimeSnapshot["queuedMessages"]): boolean {
  return left.length === right.length && left.every((item, index) => {
    const other = right[index];
    return other && item.kind === other.kind && item.index === other.index && item.text === other.text && item.imageCount === other.imageCount;
  });
}

/**
 * delegation 进度的轻量指纹：步骤变化（长度/末步状态/label）都会改变签名。
 * 当前 delegation 与 output（tracker.logText）同源，output 已驱动数组替换；
 * 这里做防御性比较，防止未来 output 与进度解耦后委托步骤视图陈旧。
 */
function delegationSignature(delegation: ToolExecution["delegation"] | undefined): string {
  if (!delegation) return "";
  const last = delegation.steps.at(-1);
  return `${delegation.childSessionId}:${delegation.steps.length}:${last?.status ?? ""}:${last?.label ?? ""}`;
}

/**
 * 单条 execution 的内容等价判定：快照合并逐项保留身份的比较依据。
 * args 在 tool_execution_start 后内容恒定，不参与比较（深度比较大且无必要）；
 * output 已由主进程截断到 60K，字符串比较有界。changedFiles 逐项比 relativePath
 * （artifact backfill 异步回填时列表会变化，需据此判定为新对象）。
 */
function executionIdentityEqual(item: ToolExecution, other: ToolExecution): boolean {
  if (item.id !== other.id || item.name !== other.name || item.status !== other.status
    || item.startedAt !== other.startedAt || item.completedAt !== other.completedAt
    || item.output !== other.output || item.patch !== other.patch
    || item.changedFile?.relativePath !== other.changedFile?.relativePath) return false;
  if (item.delegation !== other.delegation && delegationSignature(item.delegation) !== delegationSignature(other.delegation)) return false;
  const leftFiles = item.changedFiles ?? [];
  const rightFiles = other.changedFiles ?? [];
  return leftFiles.length === rightFiles.length && leftFiles.every((file, fileIndex) => file.relativePath === rightFiles[fileIndex]?.relativePath);
}

/**
 * 快照合并的 executions 身份保留（逐项）：主进程每帧 spread 出新数组且经结构化
 * 克隆，若直接透传，订阅 executions 的选择器与 memo 化气泡在流式期间会每帧全量
 * 重渲染。这里逐项比较：内容未变的 execution 复用上一帧的对象身份，仅变化的项
 * （通常是正在流式输出 output 的那一条）取新引用；全部未变时返回原数组，命中
 * “无变化早退”。这样历史气泡引用的已完成 execution 身份跨帧稳定，配合按消息
 * 派生的执行子集，MessageView 的 memo 才能在流式期间真正跳过历史气泡。
 * 长度变化（新增/移除 execution）是低频事件，直接取 incoming。
 */
function mergeExecutionsPreservingIdentity(previous: RuntimeSnapshot["executions"], incoming: RuntimeSnapshot["executions"]): RuntimeSnapshot["executions"] {
  if (previous === incoming) return previous;
  if (previous.length !== incoming.length) return incoming;
  let changed = false;
  const merged = incoming.map((item, index) => {
    const prev = previous[index];
    if (prev && executionIdentityEqual(prev, item)) return prev;
    changed = true;
    return item;
  });
  return changed ? merged : previous;
}

/**
 * sessions 列表的身份保留：utility 进程经结构化克隆推送，每帧的 sessions 都是
 * 新数组引用；直接透传会让订阅它的选择器（侧栏分组、分屏校验）在流式期间每帧
 * 触发。SessionSummary 全部是原始值字段，逐项浅比较即可。
 */
function sameSessionFork(
  left: RuntimeSnapshot["sessions"][number]["fork"],
  right: RuntimeSnapshot["sessions"][number]["fork"]
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.parentSessionId === right.parentSessionId
    && left.parentSessionPath === right.parentSessionPath
    && left.parentTitle === right.parentTitle
    && left.fromTurnIndex === right.fromTurnIndex
    && left.mode === right.mode
    && left.forkedAt === right.forkedAt;
}

export function mergeSessionsPreservingIdentity(previous: RuntimeSnapshot["sessions"], incoming: RuntimeSnapshot["sessions"]): RuntimeSnapshot["sessions"] {
  if (previous === incoming) return previous;
  if (previous.length !== incoming.length) return incoming;
  const equal = previous.every((item, index) => {
    const other = incoming[index];
    return other !== undefined && item.id === other.id && item.path === other.path && item.workspace === other.workspace
      && item.agentId === other.agentId && item.workspaceMissing === other.workspaceMissing
      && item.title === other.title && item.modifiedAt === other.modifiedAt && item.messageCount === other.messageCount
      && item.pinned === other.pinned && item.archived === other.archived && item.runStatus === other.runStatus
      // 「已完成」标记（2026-11-13）：parked 会话回合结束时只有这两个字段变化，
      // 漏比就会被早退吞掉——切走后顶部「已完成」分区不刷新。
      && item.completedAt === other.completedAt && item.completedOutcome === other.completedOutcome
      && sameSessionFork(item.fork, other.fork);
  });
  return equal ? previous : incoming;
}

/** recentWorkspaces 的身份保留：与 sessions 同理，字段全为原始值。 */
export function mergeRecentWorkspacesPreservingIdentity(previous: RuntimeSnapshot["recentWorkspaces"], incoming: RuntimeSnapshot["recentWorkspaces"]): RuntimeSnapshot["recentWorkspaces"] {
  if (previous === incoming) return previous;
  if (previous.length !== incoming.length) return incoming;
  const equal = previous.every((item, index) => {
    const other = incoming[index];
    return other !== undefined && item.path === other.path && item.openedAt === other.openedAt && item.missing === other.missing;
  });
  return equal ? previous : incoming;
}

/** workspaceGroups 的身份保留：跨帧内容未变时复用原数组引用，避免侧栏整树重渲染。 */
export function mergeWorkspaceGroupsPreservingIdentity(
  previous: RuntimeSnapshot["workspaceGroups"],
  incoming: RuntimeSnapshot["workspaceGroups"]
): RuntimeSnapshot["workspaceGroups"] {
  if (previous === incoming) return previous;
  const prev = previous ?? [];
  const next = incoming ?? [];
  if (prev.length !== next.length) return incoming;
  const equal = prev.every((item, index) => {
    const other = next[index];
    return other !== undefined
      && item.id === other.id
      && item.name === other.name
      && item.note === other.note
      && item.defaultAgentId === other.defaultAgentId
      && item.accessMode === other.accessMode
      && item.worktreeIsolation === other.worktreeIsolation
      && item.homeWorkspace === other.homeWorkspace
      && item.updatedAt === other.updatedAt
      && item.aliases.length === other.aliases.length
      && item.aliases.every((alias, i) => alias === other.aliases[i])
      && item.workspaces.length === other.workspaces.length
      && item.workspaces.every((ws, i) => ws === other.workspaces[i]);
  });
  return equal ? previous : incoming;
}

/**
 * 当前激活会话应展示的权限请求。store 的 permissions 是跨会话累积的全局数组，
 * 若不做会话过滤，切换到新会话时仍会取出上一个（后台/parked）会话待决的权限弹窗。
 * 这里按请求携带的 principal.sessionId 匹配 snapshot.sessionId；非激活会话的请求
 * 保留在数组里（等切回对应会话时再浮出），仅不向当前视图冒泡。
 */
export function currentPermissionRequest(permissions: PermissionRequest[], sessionId: string | undefined): PermissionRequest | undefined {
  if (!sessionId) return undefined;
  return permissions.find((request) =>
    request.principal.sessionId === sessionId || request.principal.dispatch?.replySessionId === sessionId
  );
}

/** 当前激活会话应展示的提问（ask_question）请求；与非激活会话的权限弹窗同理做会话过滤。 */
export function currentQuestionRequest(questions: QuestionRequest[], sessionId: string | undefined): QuestionRequest | undefined {
  if (!sessionId) return undefined;
  return questions.find((request) => request.sessionId === sessionId);
}

/**
 * bootstrap 恢复的待决提问与运行期已收到的请求按 id 合并（运行期帧优先）。
 * 渲染端重载时 `questions` 是空数组，bootstrap 里的镜像把面板补回来；
 * 若同一请求在 bootstrap 返回前又推送了一次，以更新的运行期对象为准。
 */
export function mergeQuestionRequests(restored: QuestionRequest[], current: QuestionRequest[]): QuestionRequest[] {
  if (restored.length === 0) return current;
  const byId = new Map<string, QuestionRequest>();
  for (const request of restored) byId.set(request.id, request);
  for (const request of current) byId.set(request.id, request);
  return [...byId.values()];
}

/** 初始化窗口内收到 dismiss 的 id 不允许被稍晚到达的 bootstrap 复活。 */
let permissionBootstrapPending = false;
const permissionBootstrapDismissals = new Set<string>();
export function mergePermissionRequests(restored: PermissionRequest[], current: PermissionRequest[], dismissed: ReadonlySet<string>): PermissionRequest[] {
  const byId = new Map<string, PermissionRequest>();
  for (const request of restored) if (!dismissed.has(request.id)) byId.set(request.id, request);
  for (const request of current) if (!dismissed.has(request.id)) byId.set(request.id, request);
  return [...byId.values()];
}

/**
 * 分屏格子集合应展示的权限请求：焦点格（激活会话）优先，其余按格子顺序取
 * 第一个命中的——多个格子同时待决时一次只弹一个，处理完自动轮到下一个。
 * 单窗口调用方传 [activeSessionId]，行为与 currentPermissionRequest 一致。
 */
export function panePermissionRequest(permissions: PermissionRequest[], sessionIds: string[]): PermissionRequest | undefined {
  for (const sessionId of sessionIds) {
    const found = currentPermissionRequest(permissions, sessionId);
    if (found) return found;
  }
  return undefined;
}

/** 分屏格子集合应展示的提问请求；与 panePermissionRequest 同理，焦点格优先。 */
export function paneQuestionRequest(questions: QuestionRequest[], sessionIds: string[]): QuestionRequest | undefined {
  for (const sessionId of sessionIds) {
    const found = currentQuestionRequest(questions, sessionId);
    if (found) return found;
  }
  return undefined;
}

/** 会话全文检索的状态（侧栏搜索框与命令面板各一份；query 与结果同帧更新）。 */
export interface SessionSearchState {
  /** 当前查询的请求 id：结果推送不匹配则丢弃（旧查询晚到）。 */
  requestId?: string;
  query: string;
  loading: boolean;
  hits: SessionSearchHit[];
  scanned?: number;
  total?: number;
  error?: string;
}

/** 上下文中心的按需快照状态（session.inspect-result 按 requestId 认领）。 */
export interface ContextInspectionState {
  requestId: string;
  /** 正在请求的会话；切会话时页面用它判断旧数据是否还属于当前会话。 */
  sessionId?: string;
  loading: boolean;
  data?: ContextInspection;
  error?: string;
  /** 数据时间戳（inspection.at），页面头部展示「更新于」。 */
  at?: number;
}

/** 从检索结果跳到具体消息的一次性目标；消息渲染后消费并清空。 */
export interface PendingReveal {
  sessionId: string;
  timestamp: number;
  role: "user" | "assistant";
  /** 同一目标重复点击时强制重新触发（effect 依赖用）。 */
  nonce: number;
  /** 挂起时刻：目标迟迟不出现（压缩/打开失败）时按 TTL 丢弃，避免很久后突发滚动。 */
  createdAt: number;
}

/**
 * Skill 商店面板的状态机（skill-store-result 推送按 requestId 认领，旧结果丢弃）。
 * 与 sessionSearch 同款纪律：查询发起时把 requestId 存入状态，推送不匹配则整包丢弃
 * （列表/详情/安装并发时状态不串台）。
 */
export interface SkillStoreState {
  /** 当前列表查询的请求 id：推送不匹配则丢弃（旧查询晚到）。 */
  listRequestId?: string;
  listQuery?: SkillStoreQuery;
  listLoading: boolean;
  listSkills: SkillStoreSkill[];
  listTotal: number;
  listError?: string;
  topSkills: SkillStoreSkill[];
  topLoading: boolean;
  topError?: string;
  categories: SkillStoreCategory[];
  categoriesLoading: boolean;
  detailRequestId?: string;
  detailLoading: boolean;
  detail?: SkillStoreDetail;
  detailVersions: SkillStoreVersion[];
  detailFiles: SkillStoreFile[];
  detailTotalBytes: number;
  detailReadme?: string;
  detailError?: string;
  /** 正在安装（卸载共用 busy）：requestId → slug。 */
  installing?: { requestId: string; slug: string };
  /** 安装账本快照（list/detail/install/uninstall/check-updates 结果顺带更新；「已安装 / 有更新」徽标用）。 */
  installs: SkillStoreInstallSummary[];
  /** 最近一次批量更新检查结果（按 slug 索引）。 */
  updates?: Record<string, SkillStoreUpdateItem>;
  updatesChecking?: boolean;
  updatesCheckedAt?: number;
  updatesError?: string;
  /** 详情抽屉内当前查看的版本差异。 */
  detailDiffRequestId?: string;
  detailDiffLoading?: boolean;
  detailDiff?: SkillStoreVersionDiff;
  detailDiffError?: string;
  /** 最近一次安装/卸载的终态反馈（面板内联展示；at 供 effect 触发）。 */
  lastInstall?: { ok: boolean; kind: "install" | "uninstall"; slug: string; message: string; scope?: string; installDir?: string; at: number };
}

/**
 * 内网商店连接状态（设置页「内网 Skill 商店」头部）。
 * 配置本身存 settings.json；这里放渲染端可见的那一份 + 保存/测速的瞬时状态。
 */
export interface IntranetStoreConnectionState {
  config?: SkillStoreIntranetSettings;
  /** 保存地址 / 测试连接进行中。 */
  saving: boolean;
  /** 最近一次连接测试结果（面板内联展示）。 */
  test?: { requestId: string; ok: boolean; message: string; latencyMs?: number; at: number };
  /** 保存失败的原因（地址非法等）。 */
  error?: string;
}

/**
 * skill-store-result → skillStore 状态（纯函数，单测可直接调）。
 * requestId 不匹配的**列表/详情**结果整包丢弃（并发查询时旧结果不串台）；
 * 安装/卸载结果带 installing 的 requestId 匹配才清 busy（失败分支不清，保留正在安装的 slug）。
 */
export function applySkillStoreResult(state: SkillStoreState, result: SkillStoreResult): { skillStore: SkillStoreState } | Record<string, never> {
  switch (result.kind) {
    // 连接配置类结果不属于浏览切片（由 applySkillStoreMessage 处理）。
    case "source":
    case "source-test":
      return {};
    case "list":
      if (result.requestId !== state.listRequestId) return {};
      return {
        skillStore: result.ok
          ? { ...state, listLoading: false, listSkills: result.skills, listTotal: result.total, listError: undefined, installs: result.installs }
          : { ...state, listLoading: false, listError: result.error }
      };
    case "top":
      return { skillStore: result.ok ? { ...state, topLoading: false, topSkills: result.skills, topError: undefined } : { ...state, topLoading: false, topError: result.error } };
    case "categories":
      return { skillStore: result.ok ? { ...state, categoriesLoading: false, categories: result.categories } : { ...state, categoriesLoading: false } };
    case "detail":
      if (result.requestId !== state.detailRequestId) return {};
      return {
        skillStore: result.ok
          ? { ...state, detailLoading: false, detail: result.detail, detailVersions: result.versions, detailFiles: result.files, detailTotalBytes: result.totalBytes, detailReadme: result.readme, detailError: undefined, detailDiff: undefined, detailDiffError: undefined, detailDiffLoading: false, installs: result.installs }
          : { ...state, detailLoading: false, detailError: result.error }
      };
    case "check-updates": {
      if (!result.ok) {
        return { skillStore: { ...state, updatesChecking: false, updatesError: result.error } };
      }
      const updates: Record<string, SkillStoreUpdateItem> = { ...(state.updates ?? {}) };
      for (const item of result.items) updates[item.slug] = item;
      return {
        skillStore: {
          ...state,
          updatesChecking: false,
          updatesCheckedAt: result.checkedAt,
          updatesError: undefined,
          updates,
          installs: result.installs
        }
      };
    }
    case "diff":
      if (state.detailDiffRequestId && result.requestId !== state.detailDiffRequestId) return {};
      return {
        skillStore: result.ok
          ? { ...state, detailDiffLoading: false, detailDiff: result.diff, detailDiffError: undefined }
          : { ...state, detailDiffLoading: false, detailDiffError: result.error }
      };
    case "install":
    case "uninstall": {
      const pendingSlug = state.installing?.requestId === result.requestId ? state.installing.slug : undefined;
      if (result.ok) {
        const scopeLabel = result.outcome.scope === "project" ? "当前项目" : "用户全局";
        const versionTransition =
          result.kind === "install" && result.outcome.previousVersion && result.outcome.previousVersion !== result.outcome.version
            ? `已更新 v${result.outcome.previousVersion} → v${result.outcome.version}`
            : result.kind === "install"
              ? `已安装 v${result.outcome.version} 到${scopeLabel}`
              : "";
        const backupHint = result.kind === "install" && result.outcome.backupDir ? `；旧目录已备份至 ${result.outcome.backupDir}` : "";
        const message = result.kind === "install"
          ? `${versionTransition}（${scopeLabel} · ${result.outcome.fileCount} 个文件）· 清单已更新${backupHint}${result.outcome.sessionRefreshDeferred ? "；当前对话正在回复，新技能将在下次重建会话后可用" : ""}`
          : `已卸载（${result.outcome.removedFiles} 个文件）· 清单已更新${result.outcome.sessionRefreshDeferred ? "；当前对话正在回复，下次重建会话后移除" : ""}`;
        return {
          skillStore: {
            ...state,
            installing: undefined,
            installs: result.installs,
            lastInstall: { ok: true, kind: result.kind, slug: result.outcome.slug, message, scope: result.outcome.scope, installDir: result.outcome.installDir, at: Date.now() }
          }
        };
      }
      return {
        skillStore: {
          ...state,
          installing: undefined,
          lastInstall: { ok: false, kind: result.kind, slug: pendingSlug ?? "", message: result.error, at: Date.now() }
        }
      };
    }
  }
}

/**
 * skill-store-result 的**总入口**：连接配置类结果写 intranetSource；浏览/安装类按
 * `result.source` 路由到对应切片（public → skillStore，intranet → intranetStore）。
 * 两个切片共用同一套状态机与 requestId 认领规则。
 */
export function applySkillStoreMessage(
  state: Pick<DesktopState, "skillStore" | "intranetStore" | "intranetSource">,
  result: SkillStoreResult
): Partial<Pick<DesktopState, "skillStore" | "intranetStore" | "intranetSource">> {
  if (result.kind === "source") {
    if (!result.ok) {
      return { intranetSource: { ...state.intranetSource, saving: false, error: result.error } };
    }
    return {
      intranetSource: {
        ...state.intranetSource,
        saving: false,
        error: undefined,
        ...(result.config ? { config: result.config } : { config: undefined })
      }
    };
  }
  if (result.kind === "source-test") {
    return {
      intranetSource: {
        ...state.intranetSource,
        saving: false,
        test: {
          requestId: result.requestId,
          ok: result.ok,
          message: result.ok ? result.message : result.error,
          ...(result.ok ? { latencyMs: result.latencyMs } : {}),
          at: Date.now()
        }
      }
    };
  }
  const intranet = result.source === "intranet";
  const next = applySkillStoreResult(intranet ? state.intranetStore : state.skillStore, result);
  if (!("skillStore" in next)) return {};
  return intranet ? { intranetStore: next.skillStore } : { skillStore: next.skillStore };
}

/** 作品市场连接配置与测试状态（与 intranetSource 同构）。 */
export interface GalleryMarketSourceState {
  config?: GalleryMarketSettings;
  saving: boolean;
  error?: string;
  test?: { requestId: string; ok: boolean; message: string; info?: GalleryMarketPingInfo; at: number };
}

/** 作品市场浏览/详情/准备安装的状态切片。 */
export interface GalleryMarketState {
  listLoading: boolean;
  listRequestId?: string;
  listError?: string;
  listWorks: GalleryMarketWork[];
  listTotal: number;
  marketName?: string;
  detailLoading: boolean;
  detailRequestId?: string;
  detailError?: string;
  detailWork?: GalleryMarketWorkDetail;
  preparingSlug?: string;
  prepareRequestId?: string;
  prepareError?: string;
  preparedInstall?: {
    requestId: string;
    slug: string;
    version: string;
    marketBaseUrl: string;
    inspect: GalleryImportInspectResult;
    at: number;
  };
  /** 最近一次一键发布到作品市场的回执（分享弹窗按 requestId 认领）。 */
  publishEvent?: (Extract<GalleryMarketResult, { kind: "publish" }> & { at: number });
}

export const EMPTY_GALLERY_MARKET_STATE: GalleryMarketState = {
  listLoading: false,
  listWorks: [],
  listTotal: 0,
  detailLoading: false
};

/** 作品市场结果归约纯函数（按 requestId 丢弃过期结果）。 */
export function applyGalleryMarketMessage(
  state: Pick<DesktopState, "galleryMarket" | "galleryMarketSource">,
  result: GalleryMarketResult
): Partial<Pick<DesktopState, "galleryMarket" | "galleryMarketSource">> {
  if (result.kind === "source") {
    if (!result.ok) {
      return { galleryMarketSource: { ...state.galleryMarketSource, saving: false, error: result.error } };
    }
    return {
      galleryMarketSource: {
        ...state.galleryMarketSource,
        saving: false,
        error: undefined,
        ...(result.config ? { config: result.config } : { config: undefined })
      },
      // 切换或清空市场地址后复位浏览态，避免看到上一个市场的缓存列表。
      galleryMarket: { ...EMPTY_GALLERY_MARKET_STATE }
    };
  }
  if (result.kind === "source-test") {
    return {
      galleryMarketSource: {
        ...state.galleryMarketSource,
        saving: false,
        test: {
          requestId: result.requestId,
          ok: result.ok,
          message: result.ok ? result.message : result.error,
          ...(result.ok ? { info: result.info } : {}),
          at: Date.now()
        }
      }
    };
  }
  if (result.kind === "list") {
    if (state.galleryMarket.listRequestId && result.requestId !== state.galleryMarket.listRequestId) return {};
    if (!result.ok) {
      return { galleryMarket: { ...state.galleryMarket, listLoading: false, listError: result.error } };
    }
    return {
      galleryMarket: {
        ...state.galleryMarket,
        listLoading: false,
        listError: undefined,
        listWorks: result.works,
        listTotal: result.total,
        ...(result.marketName ? { marketName: result.marketName } : {})
      }
    };
  }
  if (result.kind === "detail") {
    if (state.galleryMarket.detailRequestId && result.requestId !== state.galleryMarket.detailRequestId) return {};
    if (!result.ok) {
      return { galleryMarket: { ...state.galleryMarket, detailLoading: false, detailError: result.error } };
    }
    return {
      galleryMarket: {
        ...state.galleryMarket,
        detailLoading: false,
        detailError: undefined,
        detailWork: result.detail
      }
    };
  }
  if (result.kind === "prepare-install") {
    if (state.galleryMarket.prepareRequestId && result.requestId !== state.galleryMarket.prepareRequestId) return {};
    if (!result.ok) {
      return {
        galleryMarket: {
          ...state.galleryMarket,
          preparingSlug: undefined,
          prepareError: result.error
        }
      };
    }
    return {
      galleryMarket: {
        ...state.galleryMarket,
        preparingSlug: undefined,
        prepareError: undefined,
        preparedInstall: {
          requestId: result.requestId,
          slug: result.slug,
          version: result.version,
          marketBaseUrl: result.marketBaseUrl,
          inspect: result.inspect,
          at: Date.now()
        }
      }
    };
  }
  if (result.kind === "publish") {
    return {
      galleryMarket: {
        ...state.galleryMarket,
        publishEvent: { ...result, at: Date.now() }
      }
    };
  }
  return {};
}

/** 自定义主题商店连接配置与测试状态。 */
export interface ThemeMarketSourceState {
  config?: ThemeMarketSettings;
  saving: boolean;
  error?: string;
  test?: { requestId: string; ok: boolean; message: string; info?: ThemeMarketPingInfo; at: number };
}

/** 主题商店浏览/详情/安装/发布的状态切片。 */
export interface ThemeMarketState {
  listLoading: boolean;
  listRequestId?: string;
  listError?: string;
  listThemes: ThemeMarketTheme[];
  listTotal: number;
  storeName?: string;
  detailLoading: boolean;
  detailRequestId?: string;
  detailError?: string;
  detailTheme?: ThemeMarketThemeDetail;
  installingSlug?: string;
  installRequestId?: string;
  installError?: string;
  installEvent?: (Extract<ThemeMarketResult, { kind: "install" }> & { at: number });
  publishEvent?: (Extract<ThemeMarketResult, { kind: "publish" }> & { at: number });
}

export const EMPTY_THEME_MARKET_STATE: ThemeMarketState = {
  listLoading: false,
  listThemes: [],
  listTotal: 0,
  detailLoading: false
};

/** 主题商店结果归约纯函数（按 requestId 丢弃过期结果）。 */
export function applyThemeMarketMessage(
  state: Pick<DesktopState, "themeMarket" | "themeMarketSource"> & { settings?: DesktopSettings },
  result: ThemeMarketResult
): Partial<Pick<DesktopState, "themeMarket" | "themeMarketSource" | "settings">> {
  if (result.kind === "source") {
    if (!result.ok) {
      return { themeMarketSource: { ...state.themeMarketSource, saving: false, error: result.error } };
    }
    return {
      themeMarketSource: {
        ...state.themeMarketSource,
        saving: false,
        error: undefined,
        ...(result.config ? { config: result.config } : { config: undefined }),
        test: undefined
      },
      themeMarket: { ...EMPTY_THEME_MARKET_STATE }
    };
  }
  if (result.kind === "source-test") {
    return {
      themeMarketSource: {
        ...state.themeMarketSource,
        saving: false,
        error: undefined,
        test: result.ok
          ? { requestId: result.requestId, ok: true, message: result.message, info: result.info, at: Date.now() }
          : { requestId: result.requestId, ok: false, message: result.error, at: Date.now() }
      }
    };
  }
  if (result.kind === "list") {
    if (state.themeMarket.listRequestId && result.requestId !== state.themeMarket.listRequestId) return {};
    if (!result.ok) {
      return { themeMarket: { ...state.themeMarket, listLoading: false, listError: result.error } };
    }
    return {
      themeMarket: {
        ...state.themeMarket,
        listLoading: false,
        listError: undefined,
        listThemes: result.themes,
        listTotal: result.total,
        ...(result.storeName ? { storeName: result.storeName } : {})
      }
    };
  }
  if (result.kind === "detail") {
    if (state.themeMarket.detailRequestId && result.requestId !== state.themeMarket.detailRequestId) return {};
    if (!result.ok) {
      return { themeMarket: { ...state.themeMarket, detailLoading: false, detailError: result.error } };
    }
    return {
      themeMarket: {
        ...state.themeMarket,
        detailLoading: false,
        detailError: undefined,
        detailTheme: result.detail
      }
    };
  }
  if (result.kind === "install") {
    if (!result.ok) {
      if (state.themeMarket.installRequestId && result.requestId !== state.themeMarket.installRequestId) return {};
      return {
        themeMarket: {
          ...state.themeMarket,
          installingSlug: undefined,
          installError: result.error,
          installEvent: { ...result, at: Date.now() }
        }
      };
    }
    // 安装成功的主题已由主进程落盘并写入 customThemes：即使回执属于过期请求或弹窗已关闭，
    // 也必须把新条目合入渲染端设置；否则下一次「应用 / 保存外观」会提交旧列表，使主进程把刚装的主题抹掉。
    const outcome = result.outcome;
    const nextEntry: CustomThemeDefinition = {
      id: outcome.themeId,
      name: outcome.name,
      css: outcome.css,
      market: outcome.market
    };
    let settingsPatch: Partial<Pick<DesktopState, "settings">> = {};
    if (state.settings) {
      const current = state.settings.appearance.customThemes;
      const customThemes = current.some((item) => item.id === outcome.themeId)
        ? current.map((item) => (item.id === outcome.themeId ? nextEntry : item))
        : [...current, nextEntry];
      settingsPatch = {
        settings: {
          ...state.settings,
          appearance: {
            ...state.settings.appearance,
            customThemes,
            ...(outcome.applied ? { customCss: outcome.css, customCssThemeId: outcome.themeId } : {})
          }
        }
      };
    }
    if (state.themeMarket.installRequestId && result.requestId !== state.themeMarket.installRequestId) return settingsPatch;
    return {
      themeMarket: {
        ...state.themeMarket,
        installingSlug: undefined,
        installError: undefined,
        installEvent: { ...result, at: Date.now() }
      },
      ...settingsPatch
    };
  }
  if (result.kind === "publish") {
    return {
      themeMarket: {
        ...state.themeMarket,
        publishEvent: { ...result, at: Date.now() }
      }
    };
  }
  return {};
}

interface DesktopState {
  ready: boolean;
  /** 正在运行的版本（来自主进程 bootstrap 的 `app.getVersion()`）：设置弹窗左栏底部常驻展示。 */
  appVersion: string;
  /** 首次安装启动标记（来自主进程 bootstrap）：用于仅向全新安装用户展示首次欢迎引导。 */
  firstRun: boolean;
  /** bootstrap 回传的主进程存活浏览器标签 id：渲染端重载后恢复面板标签用（一次性消费，App 里恢复后不再变）。 */
  restoredBrowserTabs: string[];
  snapshot: RuntimeSnapshot;
  /** 分屏格子（watched 非激活会话）的会话级快照，按 sessionId 键控。 */
  paneStates: Record<string, SessionPaneSnapshot>;
  /**
   * 焦点切换留档的多槽缓存：旧激活会话刚变成 parked 格子时，主进程的
   * session.state 水合帧还在路上（watch 补发需要一个 IPC 往返），先用切换
   * 前最后一份完整快照渲染该格子，避免闪“正在载入会话”。真实的
   * session.state 到达后写入 paneStates 接管。
   * 用多槽而非单槽：三分屏下焦点在多个格子间切换，非“上一任”的格子也必须
   * 兜得住，否则会一直被误渲染成“正在载入会话”（parkedSeed 旧实现只保
   * 上一次被切走的格子，多格场景必然有格子漏兜）。key = sessionId，值 = 最近
   * 一次完整快照；格子数上限 MAX_SPLIT_PANES(=4)，内存恒定有界，格子移除
   * 时随 dropPaneStates 一并清理。
   */
  parkedPanels: Record<string, SessionPaneSnapshot>;
  models: ModelOption[];
  providers: ProviderOption[];
  resources: ResourceCatalog;
  /**
   * Skill 详情按需缓存：`skill.id` → SKILL.md 正文 + 附件清单（响应 skill.inspect）。
   * 与 ResourceCatalog 分开：目录是高频推送，正文只在设置页选中时读一次。
   */
  skillDetails: Record<string, SkillDetail>;
  /** Skill 附件按需预览缓存：`${skillId}:${relativePath}` → 预览内容（响应 skill.inspect-file）。 */
  skillFilePreviews: Record<string, SkillFilePreview>;
  todos: Todo[];
  /** 全局跨会话的日历与个人待办。 */
  calendarTodos: import("../../shared/protocol").CalendarTodo[];
  /** 会话全文检索状态（侧栏内联结果区）。 */
  sessionSearch: SessionSearchState;
  /**
   * 命令面板内的会话检索状态（`session.search-result` 按 requestId 分流到这里）：
   * 与侧栏那份分开，否则面板的查询会把侧栏结果淹没、反之亦反。
   */
  paletteSearch: SessionSearchState;
  /** 待定位的检索命中（打开会话后由 ConversationPane 消费）。 */
  pendingReveal?: PendingReveal;
  /**
   * 上下文中心的按需快照（session.inspect-result）。requestId 用于丢弃过期结果：
   * 页面连点刷新/切会话时，晚到的旧帧不能覆盖新帧。关闭页面不清空——再打开先用
   * 旧数据渲染再由新一轮请求接管，避免每次开页都闪空白。
   */
  contextInspection?: ContextInspectionState;
  /** 冷会话解析中（utility 在同步读 JSONL 前推送）；侧栏行显示 spinner。 */
  openingSession?: { path: string; sessionId?: string; at: number };
  memory: MemoryEntry[];
  /** 记忆中心「模型实际看到的索引快照」（响应 memory.indexPreview）。 */
  memoryIndexPreview?: { markdown: string; characters: number; budget: number; at: number };
  /** 记忆中心「健康」页结果（响应 memory.health）。 */
  memoryHealth?: MemoryHealth;
  /** 记忆中心总览：所有项目库与助手库的原子条目、索引快照与健康（响应 memory.overview）。 */
  memoryOverview?: MemoryOverview;
  /** 记忆中心最近一次导出 Markdown 结果（响应 memory.export-result）。 */
  memoryExport?: { markdown: string; libraryName: string; at: number };
  /** 内置无感自动记忆整理的运行态与最近可撤销批次（响应 memory.organize-status）。 */
  memoryOrganizeStatus?: MemoryOrganizeStatus;
  /** 全部角色的自动化定时任务与派发任务列表（automation 推送/目录下发维护）。 */
  automation: AutomationTask[];
  /** 全角色自动化运行历史（automation-runs 推送全量替换）。 */
  automationRuns: AutomationRunRecord[];
  /** 自动化工作台全局运行策略（并发上限/默认超时）。 */
  automationConfig: AutomationConfig;
  /** 自动化调度器实时队列状态（活跃运行 + 排队等待）。 */
  automationQueue: AutomationQueueState;
  /** 个人总控运行态（暂停态 / 未送达回报数 / 观察模式待批准建议）。 */
  personalStatus: PersonalRuntimeStatus;
  /** 个人总控已学习的派单偏好（响应 personal.intel.get / reset；undefined 表示尚未拉取）。 */
  personalIntel?: PersonalDispatchIntelWorkspace[];
  personalRules?: PersonalPermissionRule[];
  personalAutonomy?: PersonalAutonomyStatus;
  /** 电脑控制按应用持久化授权清单（响应 computer.appGrants.get / revoke / clear 与实时变更广播）。 */
  computerAppGrants?: ComputerAppGrant[];
  /** 电脑控制后台窗口实时画中画预览帧表（键为 `${sessionId}:${hwnd}`）。 */
  computerPreviews: Record<string, ComputerPreviewFrame>;
  /** 工作台内就地预览的运行转写缓存：key = runId 或 sessionId。 */
  automationTranscripts: Record<string, { messages: ChatMessage[]; live?: boolean }>;
  /** 运行转写读取错误：key = runId 或 sessionId。 */
  automationTranscriptErrors: Record<string, string>;
  /** 上次打开工作台审阅异常的时间戳（用于侧栏工作台徽标计数，打开后清零）。 */
  automationSeenAttentionAt: number;
  /** 收件箱内已被用户手动忽略/已读的跨来源条目键（会话终态回执 / 团队卡点）。 */
  dismissedInboxKeys: string[];
  dismissInboxKey(key: string): void;
  dismissInboxKeys(keys: string[]): void;
  restoreInboxKey(key: string): void;
  /** 最近一次自动化任务运行结果；App 监听变化，仅在失败/中止时弹 toast。 */
  automationRun?: AutomationRunInfo;
  /** toast「查看结果」直达信号。 */
  automationRunsSignal?: { runId: string; at: number };
  /** 聊天里「打开定时任务」信号：App 监听后打开任务工作台。 */
  automationOpenSignal?: number;
  /** 点击桌面通知等外部入口聚焦会话信号：App 监听后收起遮罩并同步分屏焦点。 */
  sessionFocusSignal?: { sessionId: string; path?: string; workspace?: string; at: number };
  /** 聊天里 ssh_batch 卡片「在右侧打开 / 全页差异对比」信号：App 监听后打开批量控制台标签。 */
  sshBatchOpenSignal?: {
    batchId?: string;
    hostId?: string;
    hostIds?: string[];
    viewMode?: "grouped" | "waterfall" | "detail";
    fullscreen?: boolean;
    at: number;
  };
  /** 聊天卡片 / 批量控制台「交给 AI 排查」信号：App 退出全屏并把精简诊断提示填进焦点输入框。 */
  sshBatchPromptSignal?: { prompt: string; at: number };
  settings: DesktopSettings;
  customProvider?: ProviderSettings;
  customProviderKeyConfigured: boolean;
  /** TypeSafe（Jev）密钥是否已保存：仅由 bootstrap 填充（明文永不跨进程/进 settings）。 */
  jevKeyConfigured: boolean;
  /** 「测试连接」的进行状态与最近一次结果（设置页按钮与提示行用）。 */
  jevTestStatus: "idle" | "loading" | "success" | "error";
  jevTestMessage?: string;
  /** Codex 连接测试（`codex.connection.test`）：只握手，结果按 requestId 归位。 */
  codexTestStatus: "idle" | "loading" | "success" | "error";
  codexTestMessage?: string;
  /** 进行中/最近一次请求的 id：迟到的旧回执按它丢弃（用户连点两次时不会串台）。 */
  codexTestRequestId?: string;
  codexAvailableModels?: string[];
  /** Antigravity CLI 连接测试（`antigravity.connection.test`）：按 requestId 归位。 */
  antigravityTestStatus: "idle" | "loading" | "success" | "error";
  antigravityTestMessage?: string;
  antigravityTestRequestId?: string;
  antigravityAvailableModels?: string[];
  customModels: CustomProviderModel[];
  customModelFetchStatus: "idle" | "loading" | "success" | "error";
  customModelFetchError?: string;
  modelRefreshStatus: "idle" | "loading" | "success" | "error";
  modelRefreshError?: string;
  modelRefreshProvider?: string;
  permissions: PermissionRequest[];
  questions: QuestionRequest[];
  /** 每条钩子规则最近 3 次测试/触发结果；键为 `${scope}/${name}`，只保留内存态。 */
  hookRuns: Record<string, HookRunResult[]>;
  /** 钩子运行治理提示（hook-notice 推送）；App 据此弹 toast。 */
  hookNotice?: HookNotice;
  /** 最近一次 checkpoint 回滚结果；App 监听变化弹 toast 并刷新工作区树。 */
  checkpointResult?: CheckpointResultInfo;
  /** 作品清单（gallery.apps 推送全量替换）；全局跨工作区，启动时由 initialize 推一次。 */
  galleryApps: GalleryApp[];
  /**
   * 后台服务看板（gallery.services 推送全量替换 + bootstrap 水合一帧）。
   *
   * 服务进程在主进程里跑，不随渲染端重载消失——所以重载后必须靠 bootstrap 补一帧，
   * 否则「刷新页面 → 看板空了但进程还在」。
   */
  galleryServices: GalleryServiceRecord[];
  /** Skill 商店（公开 SkillHub）面板状态（skill-store-result 推送按 requestId 认领）。 */
  skillStore: SkillStoreState;
  /** 内网 Skill 商店（LanSkills）面板状态：与 skillStore 同构，结果按 source 路由。 */
  intranetStore: SkillStoreState;
  /** 内网商店连接配置与测试状态。 */
  intranetSource: IntranetStoreConnectionState;
  /** 自定义作品市场浏览与下载预检状态。 */
  galleryMarket: GalleryMarketState;
  /** 自定义作品市场连接配置与测试状态。 */
  galleryMarketSource: GalleryMarketSourceState;
  /** 自定义主题商店浏览、详情、安装与发布状态。 */
  themeMarket: ThemeMarketState;
  /** 自定义主题商店连接配置与测试状态。 */
  themeMarketSource: ThemeMarketSourceState;
  /** 内网自动更新（PkgStore）与运行环境扩展包快照（主进程推送）。 */
  intranetUpdate?: IntranetUpdateState;
  intranetUpdateNotice?: IntranetUpdateNotice & { at: number };
  /** 最近一次作品包导出/导入/派生回执（弹窗按 requestId 认领）。 */
  galleryPackageEvent?: Extract<RuntimeMessage, { type: "gallery.package-result" }>["result"] & { at: number };
  /** 正在进行的 `.catapp` 导入/依赖安装实时进度与日志尾部（按 requestId 认领）。 */
  galleryPackageProgress?: Extract<RuntimeMessage, { type: "gallery.package-progress" }>["progress"] & { at: number };
  /** IM 通道当前状态（主进程网关快照；bootstrap 与 im.status 推送同源）。 */
  imStatus?: ImStatus;
  /** 移动端远程桥接状态与配对回执（主进程推送）。 */
  remoteStatus?: RemoteBridgeStatus;
  remoteSave?: { requestId: string; ok: boolean; message: string; at: number };
  /** 入站 Webhook 网关配置、运行态、近期投递记录与操作回执（主进程独占）。 */
  webhookConfig?: WebhookGatewayConfig;
  webhookStatus?: WebhookGatewayStatus;
  webhookDeliveries: WebhookDeliveryRecord[];
  webhookOp?: { requestId: string; ok: boolean; message: string; at: number };
  /** 最近一次「停止成员」的受理回执（team.stop-result 推送）：带来源会话，按 pane 过滤。 */
  teamStopResult?: TeamStopResult & { at: number; sessionId?: string };
  /** IM「测试连接」的最近一次结果（im.test-result 推送）。 */
  imTest?: { requestId: string; ok: boolean; message: string; botName?: string; latencyMs?: number; at: number };
  /**
   * IM 保存结果（im.save-result 推送）：面板只认这条来显示「已保存」。
   * 载荷里的 channel 是主进程落盘后的权威配置，同步写回 settings.im。
   */
  imSave?: { requestId: string; ok: boolean; message: string; at: number };
  /** 最近一次作品发布结果（gallery.notice 推送）；App 监听变化弹 toast（含缩略图降级说明）。 */
  galleryNotice?: { kind: "ok" | "warn"; message: string; at: number };
  /** 用量统计（设置页「用量统计」tab，按需拉取）；undefined=尚未请求。 */
  usageStats?: UsageStats;
  /** 用量统计请求中（面板显示载入态）。 */
  usageStatsLoading: boolean;
  /** Skill 调用统计（设置页「Skill」与「用量统计」共享，按需拉取）。 */
  skillUsage?: SkillUsageStats;
  skillUsageLoading: boolean;
  /**
   * 已回滚标记：key = `${sessionId}:${toolCallId}`，值 = 回滚动作。产物行内
   * 任一调用 id 命中即显示「已回滚/已删除」徽标（新回复的新调用 id 不受影响）。
   * 内存态：应用重启后消失，重复回滚无害（幂等恢复同一内容）。
   */
  rollbacks: Record<string, "restored" | "deleted">;
  /** 子代理完整记录缓存：childSessionId → ChatMessage[]（响应 subagent.transcript）。 */
  transcripts: Record<string, ChatMessage[]>;
  /** 子代理完整记录工具执行态缓存：childSessionId → ToolExecution[]（与 transcripts 同序淘汰）。 */
  transcriptExecutions: Record<string, ToolExecution[]>;
  /** 子代理完整记录读取失败：childSessionId → 错误文案。 */
  transcriptErrors: Record<string, string>;
  /** 主进程全局快捷键呼出面板的信号（自增计数；App 消费后打开面板）。 */
  paletteOpenTick: number;
  error?: string;
  /**
   * 最近一条**命令级失败**（带所属会话）：命令分发 catch 的 error 推送。全局 `error` 只管
   * 右下角 toast，这里给会话格用——同一格要就地收起乐观待回复并给一条内联提示。
   * 缺省 sessionId = 无法归属到某一格（进程级失败），会话格一律不消费。
   */
  commandError?: { sessionId?: string; message: string; at: number };
  initialize(): Promise<() => void>;
  handleRuntimeMessage(message: RuntimeMessage): void;
  clearError(): void;
  requestUsageStats(agentId?: string): void;
  requestSkillUsage(days?: number, agentId?: string): void;
  backfillSkillUsage(days?: number, agentId?: string): void;
  clearSkillUsage(days?: number, agentId?: string): void;
}

const emptySnapshot: RuntimeSnapshot = {
  agentId: "default",
  agentName: "默认助手",
  thinkingLevel: "medium",
  busy: false,
  status: "正在启动 CA 运行时",
  messages: [],
  executions: [],
  backgroundProcesses: [],
  sessions: [],
  recentWorkspaces: [],
  workspaceGroups: [],
  queuedMessages: []
};
const emptySettings: DesktopSettings = { version: 2, thinkingLevel: "medium", accessMode: "ask", providers: [], agents: [], currentAgentId: "default", lastWorkspace: "", defaultWorkspace: "", appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true } };
const emptyResources: ResourceCatalog = { skills: [], commands: [], mcpServers: [], todos: [], memory: [], subagents: [], hooks: [], hooksEnabled: true, automation: [], automationRuns: [], gallery: [], diagnostics: [] };

/**
 * 高频流式推送的消息数组按 uuid 复用旧对象引用：内容未变的消息保持同一
 * ChatMessage 引用，让 memo 化的气泡在只影响别的气泡的流式更新中跳过重渲染。
 */
function mergeMessagesPreservingIdentity(previous: RuntimeSnapshot["messages"], incoming: RuntimeSnapshot["messages"]): { messages: RuntimeSnapshot["messages"]; changed: boolean } {
  const prevByUuid = new Map(previous.map((msg) => [msg.uuid, msg]));
  let changed = previous.length !== incoming.length;
  const messages = incoming.map((msg) => {
    const prev = msg.uuid !== undefined ? prevByUuid.get(msg.uuid) : undefined;
    // Skip streaming messages when reusing the identity: a streaming
    // bubble keeps the same uuid while its content grows token by
    // token, so we must take the fresh reference to render new tokens.
    // aborted 与 error 一样参与判定：中止帧若沿用旧引用，中性提示就永不出场。
    if (prev && !msg.streaming && prev.streaming === msg.streaming && prev.error === msg.error && prev.aborted === msg.aborted) return prev;
    changed = true;
    return msg;
  });
  return { messages, changed };
}

function normalizeSessionPath(value: string): string {
  return value.split(String.fromCharCode(92)).join("/").toLowerCase();
}

/**
 * 冷打开会话的 spinner（`openingSession`）何时收尾：该会话的 active 帧到达就算到了。
 *
 * 两条匹配依据：「路径相同」（全量 `state` 总带 sessionFile）与「会话 id 相同」
 * （`state.resume.patch` / `state.recovery` 的差量不带 sessionFile，但一定带 sessionId）。
 * 漏了后一条，侧栏 spinner 就只能等 App 的 15s 兑底才消失。
 */
function openingSessionAfterFrame(
  opening: DesktopState["openingSession"],
  frame: { sessionId?: string; sessionFile?: string }
): DesktopState["openingSession"] {
  if (!opening) return undefined;
  if (frame.sessionFile && normalizeSessionPath(frame.sessionFile) === normalizeSessionPath(opening.path)) return undefined;
  if (opening.sessionId && frame.sessionId === opening.sessionId) return undefined;
  return opening;
}

/** 补丁断档（丢帧）时请求一次全量；500ms 节流避免坏帧风暴。 */
let lastStateSyncRequestAt = 0;
function requestStateSync(): void {
  const now = Date.now();
  if (now - lastStateSyncRequestAt < 500) return;
  lastStateSyncRequestAt = now;
  try {
    void window.piDesktop.send({ type: "state.sync" }).catch(() => undefined);
  } catch {
    // 演示环境/测试替身没有 send 时忽略。
  }
}

/**
 * active 通道的**按会话**基线（与 paneStates、parkedPanels 完全分离）。
 *
 * 为什么需要它：`state.resume.patch`（切回旧会话）的底座是**目标会话自己**的上一帧
 * 快照，而不是眼前的 `snapshot`（那时还是别的会话）。拿错底座就是「把 A 的差量算到
 * B 的头上」——数据看起来正常，内容全错。
 *
 * 容量/淘汰规则与 utility、main 共用 `shared/session-baseline-cache.ts`：三处对
 * 「哪个会话还有基线」的判断必须一致，命中失败一律退化为定向全量恢复。
 */
interface ActiveSessionBaseline {
  sessionId: string;
  revision?: number;
  snapshot: RuntimeSnapshot;
}
const activeBaselines = createSessionBaselineCache<ActiveSessionBaseline>(MAX_SESSION_BASELINES);
/**
 * 在途的定向恢复请求（同一时刻最多一个）：基线缺失/不匹配时发出，`state.recovery`
 * 必须回带同一 `requestId` 且 `sessionId` 一致才认领——过期响应绝不覆盖后来激活的会话。
 */
let pendingRecovery: { requestId: string; sessionId: string } | undefined;
let recoveryRequestSeq = 0;
let lastRecoveryRequestAt = 0;
/** 同一目标的最小重试间隔：持续缺基线时也不该每帧都发一次恢复请求。 */
const RECOVERY_RETRY_INTERVAL_MS = 1000;

function rememberActiveBaseline(snapshot: RuntimeSnapshot): void {
  if (!snapshot.sessionId) return;
  activeBaselines.set({ sessionId: snapshot.sessionId, revision: snapshot.revision, snapshot });
}

/**
 * 基线缺失/不匹配/补丁无法应用：只向 utility 要**这一个**会话的定向全量恢复。
 *
 * 绝不退化成 `state.sync`：全量重同步会让所有会话的基线一起作废，一次坏帧就退化成
 * 「每次切会话都重传整段历史」——正是这条协议要修的病。
 */
function requestTargetedRecovery(sessionId: string | undefined): void {
  if (!sessionId) return;
  const now = Date.now();
  if (pendingRecovery?.sessionId === sessionId && now - lastRecoveryRequestAt < RECOVERY_RETRY_INTERVAL_MS) return;
  const requestId = `state-recover-${now.toString(36)}-${++recoveryRequestSeq}`;
  pendingRecovery = { requestId, sessionId };
  lastRecoveryRequestAt = now;
  let sent: Promise<void> | undefined;
  try {
    sent = window.piDesktop.send({ type: "state.recover", sessionId, requestId });
  } catch {
    sent = undefined;
  }
  void sent?.catch(() => {
    // 发送失败（演示环境/运行时就没起来）：撤回在途标记，让下一帧再试。
    if (pendingRecovery?.requestId === requestId) pendingRecovery = undefined;
  });
  if (!sent && pendingRecovery?.requestId === requestId) pendingRecovery = undefined;
}

/** 初始化/重载：基线全部作废（bootstrap 只能恢复当前 active 的快照；其余会话切回时各触发一次定向恢复）。 */
export function resetActiveSessionBaselines(): void {
  activeBaselines.clear();
  pendingRecovery = undefined;
  lastRecoveryRequestAt = 0;
}

export function handleRuntimeMessage(message: RuntimeMessage): void {
  useDesktopStore.getState().handleRuntimeMessage(message);
}

/** 分屏格子移除（关闭/布局裁剪）后丢弃对应的 paneStates 与 parkedPanels 缓存；再次 watch 会重新水合。 */
export function dropPaneStates(sessionIds: string[]): void {
  for (const id of sessionIds) activeBaselines.delete(id);
  if (pendingRecovery && sessionIds.includes(pendingRecovery.sessionId)) pendingRecovery = undefined;
  useDesktopStore.setState((state) => {
    let changed = false;
    const next = { ...state.paneStates };
    const nextParked = { ...state.parkedPanels };
    for (const id of sessionIds) {
      if (next[id]) {
        delete next[id];
        changed = true;
      }
      if (nextParked[id]) {
        delete nextParked[id];
        changed = true;
      }
    }
    return changed ? { paneStates: next, parkedPanels: nextParked } : state;
  });
}

/**
 * 修剪 parkedPanels 留档：state 通道在每次焦点切换时无条件写入旧会话的完整
 * 快照（防分屏格子闪烁），但单窗口模式下切过的会话永远不会再被读取——没有
 * 这道修剪，切 N 个话题就永久保留 N 份完整消息数组（含 base64 图片）。
 * 由 App 的 watch 同步 effect 在格子集合稳定后调用，keep = 当前格子集合。
 */
export function pruneParkedPanels(keepIds: ReadonlySet<string>): void {
  useDesktopStore.setState((state) => {
    const stale = Object.keys(state.parkedPanels).filter((id) => !keepIds.has(id));
    if (stale.length === 0) return state;
    const nextParked = { ...state.parkedPanels };
    for (const id of stale) delete nextParked[id];
    return { parkedPanels: nextParked };
  });
}

/**
 * 清空 Skill 详情缓存（设置页「重载资源」前调用）：SKILL.md 可能在外部被改过，
 * 清掉后由详情页的选中效应重新拉取，同一条目也能看到新内容。
 */
export function clearSkillDetails(): void {
  useDesktopStore.setState({ skillDetails: {}, skillFilePreviews: {} });
}

export const useDesktopStore = create<DesktopState>((set, get) => ({
  ready: false,
  appVersion: "",
  firstRun: false,
  snapshot: emptySnapshot,
  paneStates: {},
  parkedPanels: {},
  models: [],
  providers: [],
  resources: emptyResources,
  skillDetails: {},
  skillFilePreviews: {},
  todos: [],
  calendarTodos: [],
  sessionSearch: { query: "", loading: false, hits: [] },
  paletteSearch: { query: "", loading: false, hits: [] },
  memory: [],
  memoryIndexPreview: undefined,
  memoryHealth: undefined,
  memoryOverview: undefined,
  memoryExport: undefined,
  memoryOrganizeStatus: undefined,
  automation: [],
  automationRuns: [],
  automationConfig: { ...DEFAULT_AUTOMATION_CONFIG },
  automationQueue: { active: [], queued: [] },
  personalStatus: { paused: false, failedCallbackCount: 0, observeProposals: [] },
  personalIntel: undefined,
  personalRules: undefined,
  personalAutonomy: undefined,
  computerPreviews: {},
  automationTranscripts: {},
  automationTranscriptErrors: {},
  automationSeenAttentionAt: (() => {
    try {
      const raw = window.localStorage.getItem("pidesktop.automation-seen-attention-at");
      const parsed = raw ? Number(raw) : 0;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  })(),
  permissions: [],
  questions: [],
  dismissedInboxKeys: [],
  dismissInboxKey(key) {
    set((state) => (
      state.dismissedInboxKeys.includes(key)
        ? state
        : { dismissedInboxKeys: [...state.dismissedInboxKeys, key] }
    ));
  },
  dismissInboxKeys(keys) {
    if (keys.length === 0) return;
    set((state) => {
      const existing = new Set(state.dismissedInboxKeys);
      let changed = false;
      for (const key of keys) {
        if (!existing.has(key)) {
          existing.add(key);
          changed = true;
        }
      }
      return changed ? { dismissedInboxKeys: [...existing] } : state;
    });
  },
  restoreInboxKey(key) {
    set((state) => (
      state.dismissedInboxKeys.includes(key)
        ? { dismissedInboxKeys: state.dismissedInboxKeys.filter((item) => item !== key) }
        : state
    ));
  },
  hookRuns: {},
  rollbacks: {},
  transcripts: {},
  transcriptExecutions: {},
  transcriptErrors: {},
  paletteOpenTick: 0,
  galleryApps: [],
  galleryServices: [],
  skillStore: { listLoading: false, listSkills: [], listTotal: 0, topSkills: [], topLoading: false, categories: [], categoriesLoading: false, detailLoading: false, detailVersions: [], detailFiles: [], detailTotalBytes: 0, installs: [], updates: {}, updatesChecking: false, detailDiffLoading: false },
  intranetStore: { listLoading: false, listSkills: [], listTotal: 0, topSkills: [], topLoading: false, categories: [], categoriesLoading: false, detailLoading: false, detailVersions: [], detailFiles: [], detailTotalBytes: 0, installs: [], updates: {}, updatesChecking: false, detailDiffLoading: false },
  intranetSource: { saving: false },
  galleryMarket: { ...EMPTY_GALLERY_MARKET_STATE },
  galleryMarketSource: { saving: false },
  themeMarket: { ...EMPTY_THEME_MARKET_STATE },
  themeMarketSource: { saving: false },
  galleryPackageEvent: undefined,
  galleryPackageProgress: undefined,
  imStatus: undefined,
  remoteStatus: undefined,
  remoteSave: undefined,
  webhookConfig: undefined,
  webhookStatus: undefined,
  webhookDeliveries: [],
  webhookOp: undefined,
  restoredBrowserTabs: [],
  usageStatsLoading: false,
  skillUsageLoading: false,
  settings: emptySettings,
  customProviderKeyConfigured: false,
  jevKeyConfigured: false,
  jevTestStatus: "idle",
  codexTestStatus: "idle",
  antigravityTestStatus: "idle",
  customModels: [],
  customModelFetchStatus: "idle",
  modelRefreshStatus: "idle",
  async initialize() {
    permissionBootstrapPending = true;
    permissionBootstrapDismissals.clear();
    const unsubscribe = window.piDesktop.onRuntimeMessage((message) => get().handleRuntimeMessage(message));
    const bootstrap = await window.piDesktop.bootstrap();
    const restoredSnapshot = bootstrap.runtime ?? get().snapshot;
    set({
      ready: true,
      appVersion: bootstrap.version,
      firstRun: Boolean(bootstrap.firstRun),
      error: bootstrap.securityWarning,
      settings: bootstrap.settings,
      snapshot: restoredSnapshot,
      models: bootstrap.catalog?.models ?? [],
      providers: bootstrap.catalog?.providers ?? [],
      resources: bootstrap.resources ?? get().resources,
      // 待决提问镜像：渲染端重载（Vite HMR/Ctrl+R/崩溃恢复）会清空 questions，
      // 但 utility 的 QuestionBroker 仍在等答案；不恢复就会面板消失、工具永久挂起。
      questions: mergeQuestionRequests(bootstrap.questions ?? [], get().questions),
      permissions: mergePermissionRequests(bootstrap.permissions ?? [], get().permissions, permissionBootstrapDismissals),
      todos: bootstrap.resources?.todos ?? get().todos,
      calendarTodos: bootstrap.resources?.calendarTodos ?? get().calendarTodos,
      memory: bootstrap.resources?.memory ?? get().memory,
      automation: bootstrap.resources?.automation ?? [],
      automationRuns: bootstrap.resources?.automationRuns ?? [],
      automationConfig: bootstrap.resources?.automationConfig ?? get().automationConfig,
      automationQueue: bootstrap.resources?.automationQueue ?? get().automationQueue,
      personalStatus: bootstrap.resources?.personalStatus ?? get().personalStatus,
      // 作品清单必须从 bootstrap 水合一帧：utility 的启动推送早于本订阅（main 先
      // fork runtime 再建窗口），只靠推送则冷启动后作品墙一直空到下一次变更。
      galleryApps: bootstrap.resources?.gallery ?? get().galleryApps,
      galleryServices: bootstrap.galleryServices ?? get().galleryServices,
      // 主进程存活的浏览器标签：渲染端重载后 React 状态全丢，靠这份清单恢复面板标签
      //（见 App 的启动恢复 effect；不自动开面板，AI 下次 navigate 的 when-hidden reveal 会兕底）。
      restoredBrowserTabs: bootstrap.browserTabs ?? [],
      customProvider: bootstrap.settings.providers.find((provider) => provider.id === "chatanytime-openai-compatible"),
      customProviderKeyConfigured: Boolean(bootstrap.settings.providers.find((provider) => provider.id === "chatanytime-openai-compatible")?.keyConfigured),
      jevKeyConfigured: Boolean(bootstrap.settings.jevKeyConfigured),
      intranetSource: { saving: false, ...(bootstrap.settings.intranetStore ? { config: bootstrap.settings.intranetStore } : {}) },
      galleryMarketSource: { saving: false, ...(bootstrap.settings.galleryMarket ? { config: bootstrap.settings.galleryMarket } : {}) },
      themeMarketSource: { saving: false, ...(bootstrap.settings.themeMarket ? { config: bootstrap.settings.themeMarket } : {}) },
      ...(bootstrap.intranetUpdate ? { intranetUpdate: bootstrap.intranetUpdate } : {}),
      imStatus: bootstrap.imStatus ?? get().imStatus,
      remoteStatus: bootstrap.remoteStatus ?? get().remoteStatus,
      webhookConfig: bootstrap.webhookConfig ?? get().webhookConfig,
      webhookStatus: bootstrap.webhookStatus ?? get().webhookStatus,
      customModels: bootstrap.settings.providers.find((provider) => provider.id === "chatanytime-openai-compatible")?.models ?? []
    });
    permissionBootstrapPending = false;
    permissionBootstrapDismissals.clear();
    // active 基线是内存态：重载后只能从 bootstrap 恢复当前 active 会话那一份，其余
    // 会话切成真空（它们切回时各触发一次定向全量恢复，这正是协议允许的兑底）。
    resetActiveSessionBaselines();
    rememberActiveBaseline(restoredSnapshot);
    return unsubscribe;
  },
  handleRuntimeMessage(message) {
    switch (message.type) {
      case "state": {
        const state = get();
        const incoming = message.snapshot;
        const previous = state.snapshot;
        const opening = openingSessionAfterFrame(state.openingSession, incoming);
        const { messages: mergedMessages, changed } = mergeMessagesPreservingIdentity(previous.messages, incoming.messages);
        const mergedExecutions = mergeExecutionsPreservingIdentity(previous.executions, incoming.executions);
        // sessions/recentWorkspaces 经结构化克隆每帧都是新引用，必须走内容
        // 比较的身份保留合并，否则“无变化早退”永远不命中、订阅方每帧重渲染。
        const mergedSessions = mergeSessionsPreservingIdentity(previous.sessions, incoming.sessions);
        const mergedRecentWorkspaces = mergeRecentWorkspacesPreservingIdentity(previous.recentWorkspaces, incoming.recentWorkspaces);
        const mergedWorkspaceGroups = mergeWorkspaceGroupsPreservingIdentity(previous.workspaceGroups, incoming.workspaceGroups);
        const next: RuntimeSnapshot = {
          ...incoming,
          messages: mergedMessages,
          executions: mergedExecutions,
          sessions: mergedSessions,
          recentWorkspaces: mergedRecentWorkspaces,
          workspaceGroups: mergedWorkspaceGroups
        };
        // 全量帧永远是当前 active 会话的权威：基线直接换成这一份（无论内容是否变化）；
        // 它也满足任何在途的定向恢复请求（世界已经被重建过了）。
        rememberActiveBaseline(next);
        pendingRecovery = undefined;
        // 会话级布尔标志（计划/电脑/设计/团队模式）与团队快照必须入比较：它们都
        // 可能整帧只有自己变化（其余字段与上帧恒等，如 model/speedStats 同为
        // undefined 时），漏比会让本次切换被早退吐掉——画布/计划横幅/团队开关与
        // 状态条不响应。团队快照必须走内容比较：IPC 后引用必不相等。
        // gitBranch 同理：切分支只会改变这一个字段，漏比则顶栏徽章永远停在旧分支。
        if (!changed && previous.busy === incoming.busy && previous.status === incoming.status &&
            previous.turnTiming === incoming.turnTiming && previous.executions === mergedExecutions &&
            previous.sessions === mergedSessions && previous.recentWorkspaces === mergedRecentWorkspaces &&
            previous.workspaceGroups === mergedWorkspaceGroups &&
            previous.model === incoming.model && previous.gitBranch === incoming.gitBranch &&
            previous.workspace === incoming.workspace && previous.readOnlyReason === incoming.readOnlyReason &&
            previous.agentId === incoming.agentId && previous.agentName === incoming.agentName &&
            previous.planMode === incoming.planMode && previous.computerMode === incoming.computerMode &&
            previous.teamMode === incoming.teamMode && teamSnapshotEqual(previous.team, incoming.team) &&
            previous.sessionId === incoming.sessionId && previous.sessionFile === incoming.sessionFile &&
            queuedMessagesEqual(previous.queuedMessages, incoming.queuedMessages) &&
            previous.thinkingLevel === incoming.thinkingLevel &&
            previous.revision === incoming.revision &&
            opening === state.openingSession) {
          // Nothing changed at all — keep the exact same snapshot reference
          // so downstream useMemo/useEffect dependency checks stay no-ops.
          return;
        }
        // 焦点切换留档：旧激活会话的完整数据就在手上，写入 parkedPanels[旧格]，
        // 它若是分屏格子则立刻有内容可渲染（水合帧随后写入 paneStates 接管）。
        // 多槽而非单槽：三分屏焦点在多格间切换时，非“上一任”的格子也有数据可
        // 兜住，不会误显示“正在载入会话”。
        const parkedPanels = previous.sessionId && previous.sessionId !== incoming.sessionId
          ? { ...state.parkedPanels, [previous.sessionId]: previous satisfies SessionPaneSnapshot }
          : state.parkedPanels;
        set({ snapshot: next, parkedPanels, ...(opening !== state.openingSession ? { openingSession: opening } : {}) });
        break;
      }
      case "settings": {
        // 主进程回推的权威快照（settings.save / codex / antigravity 落盘后）。
        // 设置弹窗开着时**不覆盖 appearance**：那份是外观页正在编辑的草稿，覆盖它等于
        // 把用户改到一半的东西瞬移回旧值（然后点「保存外观设置」又把旧值写回去）。
        // 已落盘外观由弹窗自己的保存路径推进（updateAppearanceCommit）。
        const live = get().settings;
        set({ settings: appearanceCommitOpen() && committedAppearance() ? { ...message.settings, appearance: live.appearance } : message.settings });
        break;
      }
      case "session.opening":
        set({ openingSession: { path: message.path, ...(message.sessionId ? { sessionId: message.sessionId } : {}), at: Date.now() } });
        break;
      case "session.focused":
        set({
          sessionFocusSignal: {
            sessionId: message.sessionId,
            ...(message.path ? { path: message.path } : {}),
            ...(message.workspace ? { workspace: message.workspace } : {}),
            at: Date.now()
          }
        });
        break;
      case "state.patch": {
        const state = get();
        const current = state.snapshot;
        const frameSessionId = message.snapshot.sessionId;
        // 普通补丁只接受当前 active 会话：跨会话的差分套到眼前的快照上就是错误内容。
        // 出现这种帧通常意味着一次切回帧被丢了（丢帧/基线不符），改要目标的定向恢复。
        if ((frameSessionId ?? undefined) !== (current.sessionId ?? undefined)) {
          requestTargetedRecovery(frameSessionId ?? current.sessionId);
          break;
        }
        const revision = message.snapshot.revision;
        if (revision !== undefined && current.revision !== undefined) {
          if (revision <= current.revision) break;
          if (revision !== current.revision + 1) {
            // 断档（丢帧）：只要当前会话的定向恢复，不拉全体 state.sync。
            requestTargetedRecovery(current.sessionId);
            break;
          }
        }
        const merged = applyRuntimeStatePatch(current, message);
        if (!merged) {
          // 消息/执行索引越界（补丁无法应用）：同样只走定向恢复。
          requestTargetedRecovery(current.sessionId);
          break;
        }
        rememberActiveBaseline(merged);
        pendingRecovery = undefined;
        set({ snapshot: merged });
        break;
      }
      case "state.resume.patch": {
        const state = get();
        const baseline = activeBaselines.get(message.sessionId);
        // 基线缺失或令牌不精确相等（会话被淘汰/重载过、或中间漏了帧）：
        // 绝不对错基线修补，直接要这一会话的全量恢复。
        if (!baseline || baseline.revision === undefined || baseline.revision !== message.baseRevision) {
          requestTargetedRecovery(message.sessionId);
          break;
        }
        const merged = applyResumeStatePatch(baseline.snapshot, message);
        if (!merged) {
          requestTargetedRecovery(message.sessionId);
          break;
        }
        rememberActiveBaseline(merged);
        pendingRecovery = undefined;
        const previous = state.snapshot;
        const parkedPanels = previous.sessionId && previous.sessionId !== merged.sessionId
          ? { ...state.parkedPanels, [previous.sessionId]: previous satisfies SessionPaneSnapshot }
          : state.parkedPanels;
        const opening = openingSessionAfterFrame(state.openingSession, merged);
        set({ snapshot: merged, parkedPanels, ...(opening !== state.openingSession ? { openingSession: opening } : {}) });
        break;
      }
      case "state.recovery": {
        const pending = pendingRecovery;
        // 严格认领：请求 id 或目标对不上就是过期响应（用户已经切走/换了请求），
        // 绝不能把旧会话的全量帧盖到当前画面上。
        if (!pending || pending.requestId !== message.requestId || pending.sessionId !== message.sessionId) break;
        pendingRecovery = undefined;
        const incoming = message.snapshot;
        if (incoming.sessionId !== message.sessionId) break;
        const state = get();
        const previous = state.snapshot;
        // 同一会话的恢复（最常见：流式中丢帧）按 uuid 复用旧消息对象，否则整条时间线
        // 会因每帧新引用而全部重渲染；切会话时没有可复用的历史，直接收下全量。
        const sameSession = (previous.sessionId ?? undefined) === (incoming.sessionId ?? undefined);
        const { messages: mergedMessages } = sameSession
          ? mergeMessagesPreservingIdentity(previous.messages, incoming.messages)
          : { messages: incoming.messages };
        const mergedExecutions = sameSession
          ? mergeExecutionsPreservingIdentity(previous.executions, incoming.executions)
          : incoming.executions;
        // sessions / recentWorkspaces 与 active 会话无关（同一份全局列表），走内容比较的
        // 身份保留合并：否则每次恢复都白刷一遍侧栏与「最近工作区」。
        const mergedSessions = mergeSessionsPreservingIdentity(previous.sessions, incoming.sessions);
        const mergedRecentWorkspaces = mergeRecentWorkspacesPreservingIdentity(previous.recentWorkspaces, incoming.recentWorkspaces);
        const mergedWorkspaceGroups = mergeWorkspaceGroupsPreservingIdentity(previous.workspaceGroups, incoming.workspaceGroups);
        const snapshot: RuntimeSnapshot = {
          ...incoming,
          messages: mergedMessages,
          executions: mergedExecutions,
          sessions: mergedSessions,
          recentWorkspaces: mergedRecentWorkspaces,
          workspaceGroups: mergedWorkspaceGroups
        };
        rememberActiveBaseline(snapshot);
        const parkedPanels = previous.sessionId && previous.sessionId !== snapshot.sessionId
          ? { ...state.parkedPanels, [previous.sessionId]: previous satisfies SessionPaneSnapshot }
          : state.parkedPanels;
        const opening = openingSessionAfterFrame(state.openingSession, snapshot);
        set({ snapshot, parkedPanels, ...(opening !== state.openingSession ? { openingSession: opening } : {}) });
        break;
      }
      case "session.state.patch":
        set((state) => {
          const sessionId = message.snapshot.sessionId;
          if (!sessionId || sessionId === state.snapshot.sessionId) return state;
          const previous = state.paneStates[sessionId];
          if (!previous) return state;
          const revision = message.snapshot.revision;
          if (revision !== undefined && previous.revision !== undefined) {
            if (revision <= previous.revision) return state;
            if (revision !== previous.revision + 1) {
              requestStateSync();
              return state;
            }
          }
          const merged = applySessionStatePatch(previous, message);
          return merged ? { paneStates: { ...state.paneStates, [sessionId]: merged } } : state;
        });
        break;
      case "session.state":
        set((state) => {
          const incoming = message.snapshot;
          const sessionId = incoming.sessionId;
          // 激活会话的更新走 state 通道：这里只接收分屏格子（parked）的快照；
          // 会话在格子间切换焦点的瞬间可能收到迟到的 session.state，直接跳过
          // （下一帧 state 快照已携带最新内容）。
          if (!sessionId || sessionId === state.snapshot.sessionId) return state;
          const previous = state.paneStates[sessionId];
          if (previous) {
            const { messages: mergedMessages, changed } = mergeMessagesPreservingIdentity(previous.messages, incoming.messages);
            const mergedExecutions = mergeExecutionsPreservingIdentity(previous.executions, incoming.executions);
            if (!changed && previous.busy === incoming.busy && previous.status === incoming.status &&
                previous.turnTiming === incoming.turnTiming && previous.executions === mergedExecutions &&
                previous.model === incoming.model && previous.workspace === incoming.workspace &&
                previous.agentId === incoming.agentId && previous.agentName === incoming.agentName &&
                previous.readOnlyReason === incoming.readOnlyReason &&
                queuedMessagesEqual(previous.queuedMessages, incoming.queuedMessages) &&
                previous.thinkingLevel === incoming.thinkingLevel && previous.planMode === incoming.planMode &&
                previous.computerMode === incoming.computerMode &&
                previous.teamMode === incoming.teamMode &&
                teamSnapshotEqual(previous.team, incoming.team) &&
                previous.contextUsage === incoming.contextUsage &&
                previous.revision === incoming.revision) {
              return state;
            }
            return { paneStates: { ...state.paneStates, [sessionId]: { ...incoming, messages: mergedMessages, executions: mergedExecutions } } };
          }
          return { paneStates: { ...state.paneStates, [sessionId]: incoming } };
        });
        break;
      case "resources":
        set((state) => ({
          resources: message.resources,
          ...(message.resources.automationConfig ? { automationConfig: message.resources.automationConfig } : {}),
          ...(message.resources.calendarTodos ? { calendarTodos: message.resources.calendarTodos } : {}),
          ...(message.resources.automationQueue ? { automationQueue: message.resources.automationQueue } : {}),
          ...(message.resources.personalStatus ? { personalStatus: message.resources.personalStatus } : {}),
          ...(state.automation.length === 0 && message.resources.automation.length > 0 ? { automation: message.resources.automation } : {}),
          ...(state.automationRuns.length === 0 && message.resources.automationRuns.length > 0 ? { automationRuns: message.resources.automationRuns } : {})
        }));
        break;
      case "skill-detail":
        // 按 id 归位：用户连点不同条目时，晚到的旧回执不会覆盖当前选中项。
        set((state) => ({ skillDetails: { ...state.skillDetails, [message.detail.id]: message.detail } }));
        break;
      case "skill-file-preview": {
        const key = `${message.preview.id}:${message.preview.path}`;
        set((state) => ({ skillFilePreviews: { ...state.skillFilePreviews, [key]: message.preview } }));
        break;
      }
      case "automation":
        set({ automation: message.tasks });
        break;
      case "automation-runs":
        set({ automationRuns: message.runs });
        break;
      case "automation-config":
        set({ automationConfig: message.config });
        break;
      case "automation-queue":
        set({ automationQueue: message.queue });
        break;
      case "automation.run.transcript-result":
        set((state) => {
          // 与 subagent transcripts 同口径：保留最近 16 条按访问/写入序淘汰，防止连续翻阅运行记录无限占堆。
          const automationTranscripts = { ...state.automationTranscripts };
          delete automationTranscripts[message.key];
          automationTranscripts[message.key] = { messages: message.messages, live: message.live };
          const keys = Object.keys(automationTranscripts);
          for (const key of keys.slice(0, Math.max(0, keys.length - 16))) {
            delete automationTranscripts[key];
          }
          const automationTranscriptErrors = { ...state.automationTranscriptErrors };
          delete automationTranscriptErrors[message.key];
          return {
            automationTranscripts,
            automationTranscriptErrors
          };
        });
        break;
      case "automation.run.transcript-error":
        set((state) => {
          const automationTranscriptErrors = { ...state.automationTranscriptErrors };
          delete automationTranscriptErrors[message.key];
          automationTranscriptErrors[message.key] = message.message;
          const keys = Object.keys(automationTranscriptErrors);
          for (const key of keys.slice(0, Math.max(0, keys.length - 32))) {
            delete automationTranscriptErrors[key];
          }
          return { automationTranscriptErrors };
        });
        break;
      case "automation-run":
        set({ automationRun: { id: message.id, status: message.status, taskName: message.taskName, runId: message.runId, message: message.message, at: Date.now() } });
        break;
      case "todos":
        set({ todos: message.todos });
        break;
      case "calendar-todos":
        set({ calendarTodos: message.todos });
        break;
      case "session.inspect-result":
        set((state) => {
          const current = state.contextInspection;
          // requestId 对不上 = 过期请求（切了会话/连点刷新），整帧丢弃。
          if (!current || !current.requestId || current.requestId !== message.requestId) return state;
          return {
            contextInspection: {
              ...current,
              loading: false,
              ...(message.inspection ? { data: message.inspection, at: message.inspection.at } : {}),
              ...(message.sessionId ? { sessionId: message.sessionId } : {}),
              error: message.error
            }
          };
        });
        break;
      case "session.search-result":
        set((state) => {
          // 同一份结果可能属于命令面板或侧栏：按 requestId 精确认领（requestId 全局唯一），
          // 两边都不会被对方的结果覆盖。**两处都不认领就丢弃**：查询被放弃（清空/关面板）
          // 时切片里已经没有 requestId，晚到的结果不能再写进任何一份——旧实现在这里会
          // 落到 side-effect 的“没人认领就写 sessionSearch”，让侧栏冒出与搜索框无关的命中。
          const target = state.paletteSearch.requestId === message.requestId && state.paletteSearch.requestId
            ? "paletteSearch"
            : state.sessionSearch.requestId === message.requestId && state.sessionSearch.requestId
              ? "sessionSearch"
              : undefined;
          if (!target) return state;
          return {
            [target]: {
              ...state[target],
              loading: false,
              hits: message.hits,
              scanned: message.scanned,
              total: message.total,
              error: message.error
            }
          };
        });
        break;
      case "memory":
        set({ memory: message.memory });
        break;
      case "memory.overview":
        set({ memoryOverview: message.overview });
        break;
      case "memory.health":
        set({ memoryHealth: message.health });
        break;
      case "memory.index-preview":
        set({
          memoryIndexPreview: {
            markdown: message.markdown,
            characters: message.characters,
            budget: message.budget,
            at: Date.now()
          }
        });
        break;
      case "memory.export-result":
        set({
          memoryExport: {
            markdown: message.markdown,
            libraryName: message.libraryName,
            at: Date.now()
          }
        });
        break;
      case "memory.organize-status":
        set({ memoryOrganizeStatus: message.status });
        break;
      case "catalog":
        set({ models: message.models, providers: message.providers });
        break;
      case "custom-models":
        set((state) => {
          const providers = state.settings.providers.map((provider) => provider.id === message.providerId ? { ...provider, models: message.models } : provider);
          return {
            customModels: message.models,
            customModelFetchStatus: "success",
            customModelFetchError: undefined,
            customProvider: providers.find((provider) => provider.id === message.providerId),
            settings: { ...state.settings, providers }
          };
        });
        break;
      case "custom-model-error":
        set({ customModelFetchStatus: "error", customModelFetchError: message.message });
        break;
      // 「测试连接」结果：成功/失败都在同一处收发，渲染端只做投影（不另立状态源）。
      case "jev-test-result":
        set({ jevTestStatus: message.ok ? "success" : "error", jevTestMessage: message.message });
        break;
      // Codex 连接测试回执：requestId 不匹配说明回执已过期（用户改完设置又点了一次），
      // 直接丢掉——否则界面上会出现「新配置 + 旧结果」的错配。
      case "codex-test-result": {
        if (get().codexTestRequestId !== undefined && get().codexTestRequestId !== message.requestId) break;
        set({
          codexTestStatus: message.ok ? "success" : "error",
          codexTestMessage: message.message,
          ...(message.availableModels ? { codexAvailableModels: message.availableModels } : {})
        });
        break;
      }
      case "antigravity-test-result": {
        if (get().antigravityTestRequestId !== undefined && get().antigravityTestRequestId !== message.requestId) break;
        set({
          antigravityTestStatus: message.ok ? "success" : "error",
          antigravityTestMessage: message.message,
          ...(message.availableModels ? { antigravityAvailableModels: message.availableModels } : {})
        });
        break;
      }
      case "models-refreshed":        set({ modelRefreshStatus: "success", modelRefreshError: undefined, modelRefreshProvider: message.providerId });
        break;
      case "models-refresh-error":
        set({ modelRefreshStatus: "error", modelRefreshError: message.message, modelRefreshProvider: message.providerId });
        break;
      case "permission":
        set((state) => state.permissions.some((request) => request.id === message.request.id)
          ? state
          : { permissions: [...state.permissions, message.request] });
        break;
      case "permission.dismiss":
        if (permissionBootstrapPending) permissionBootstrapDismissals.add(message.id);
        set((state) => ({ permissions: state.permissions.filter((request) => request.id !== message.id) }));
        break;
      case "question":
        set((state) => state.questions.some((request) => request.id === message.request.id)
          ? state
          : { questions: [...state.questions, message.request] });
        break;
      case "question.dismiss":
        set((state) => ({ questions: state.questions.filter((request) => request.id !== message.id) }));
        break;
      case "hook-notice":
        set({ hookNotice: { kind: message.kind, message: message.message, at: Date.now() } });
        break;
      case "hook-run":
        set((state) => {
          const key = `${message.scope}/${message.name}`;
          const result: HookRunResult = {
            name: message.name,
            scope: message.scope,
            event: message.event,
            ok: message.ok,
            blocked: message.blocked,
            detail: message.detail,
            durationMs: message.durationMs,
            source: message.source,
            at: message.at
          };
          return { hookRuns: { ...state.hookRuns, [key]: [result, ...(state.hookRuns[key] ?? [])].slice(0, 3) } };
        });
        break;
      case "checkpoint-result":
        set((state) => {
          const rollbacks = { ...state.rollbacks };
          for (const result of message.results) {
            if (result.action === "skipped") continue;
            const wsPrefix = result.workspace ? `${result.workspace.trim().replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase()}::` : "";
            const pathKey = `${wsPrefix}${result.relativePath.toLowerCase()}`;
            for (const toolCallId of result.toolCallIds ?? []) {
              // 同时带路径键：同一调用（如 delegate_agent / bash / 团队回合）改动多个文件时，
              // 回滚单个文件不会把同一次调用下的其他文件误标为「已回滚」。
              rollbacks[`${message.sessionId}:${toolCallId}:${pathKey}`] = result.action;
            }
          }
          return {
            rollbacks,
            checkpointResult: { sessionId: message.sessionId, results: message.results, message: message.message, at: Date.now() }
          };
        });
        break;
      case "subagent.transcript-result":
        set((state) => {
          const transcripts = { ...state.transcripts, [message.childSessionId]: message.messages };
          const transcriptExecutions = { ...state.transcriptExecutions };
          if (message.executions) {
            transcriptExecutions[message.childSessionId] = message.executions;
          } else {
            delete transcriptExecutions[message.childSessionId];
          }
          // 看板会 1.5s 轮询一次成员记录；缓存无上限时长时间运行会把所有历史
          // 子代理完整 transcript 常驻内存。保留最近 16 份，超出按插入序淘汰。
          const keys = Object.keys(transcripts);
          for (const key of keys.slice(0, Math.max(0, keys.length - 16))) {
            delete transcripts[key];
            delete transcriptExecutions[key];
          }
          const transcriptErrors = { ...state.transcriptErrors };
          delete transcriptErrors[message.childSessionId];
          return { transcripts, transcriptExecutions, transcriptErrors };
        });
        break;
      case "subagent.transcript-error":
        set((state) => {
          const transcriptErrors = { ...state.transcriptErrors, [message.childSessionId]: message.message };
          const keys = Object.keys(transcriptErrors);
          for (const key of keys.slice(0, Math.max(0, keys.length - 32))) delete transcriptErrors[key];
          return { transcriptErrors };
        });
        break;
      case "gallery.apps":
        // 全量替换（清单在主进程；渲染端只做投影）。
        set({ galleryApps: message.apps });
        break;
      case "gallery.notice":
        set({ galleryNotice: { kind: message.kind, message: message.message, at: Date.now() } });
        break;
      case "gallery.services":
        // 全量替换（主进程侧已节流）；看板只做投影，不缓存任何进程状态。
        set({ galleryServices: message.services });
        break;
      case "gallery.package-progress":
        set({ galleryPackageProgress: { ...message.progress, at: Date.now() } });
        break;
      case "gallery.package-result":
        set({ galleryPackageEvent: { ...message.result, at: Date.now() } });
        break;
      case "gallery-market-result":
        set((state) => applyGalleryMarketMessage(state, message.result));
        break;
      case "theme-market-result":
        set((state) => applyThemeMarketMessage(state, message.result));
        break;
      case "intranet-update.state":
        set((state) => ({
          intranetUpdate: message.state,
          settings: {
            ...state.settings,
            intranetUpdate: Object.keys(message.state.config).length > 0 ? message.state.config : undefined
          },
          ...(message.notice ? { intranetUpdateNotice: { ...message.notice, at: Date.now() } } : {})
        }));
        break;
      case "skill-store-result":
        set((state) => applySkillStoreMessage(state, message.result));
        break;
      case "im.status":
        set({ imStatus: message.status });
        break;
      case "remote.status":
        set({ remoteStatus: message.status });
        break;
      case "webhook.config":
        set({ webhookConfig: message.config });
        break;
      case "webhook.status":
        set({ webhookStatus: message.status });
        break;
      case "webhook.deliveries":
        set({ webhookDeliveries: message.items });
        break;
      case "webhook.op-result":
        set({
          webhookOp: {
            requestId: message.requestId,
            ok: message.ok,
            message: message.ok ? (message.message ?? "操作成功") : (message.error ?? "操作失败"),
            at: Date.now()
          }
        });
        break;
      case "remote.settings":
        set((state) => {
          const next = { ...state.settings };
          if (message.remote) next.remote = message.remote;
          else delete next.remote;
          return { settings: next };
        });
        break;
      case "remote.save-result":
        set((state) => ({
          remoteSave: {
            requestId: message.requestId,
            ok: message.ok,
            message: message.ok ? "已保存" : (message.error ?? "保存失败"),
            at: Date.now()
          },
          settings: message.remote ? { ...state.settings, remote: message.remote } : state.settings
        }));
        break;
      case "im.settings":
        // 主进程独占的 IM 配置（保存/删除后的权威快照）：整体替换，不做增量合并。
        // 关键作用是让弹窗关闭时的回滚基线能追上磁盘真值（见 settingsAfterDialogClose）。
        set((state) => {
          const next = { ...state.settings };
          if (message.im) next.im = message.im;
          else delete next.im;
          return { settings: next };
        });
        break;
      case "personal.settings":
        // Personal Agent 单入口总控模式的权威快照：同步到 store，关闭设置弹窗不回滚。
        set((state) => {
          const next = { ...state.settings };
          if (message.personal) next.personal = message.personal;
          else delete next.personal;
          return { settings: next };
        });
        break;
      case "personal.status":
        set({ personalStatus: message.status });
        break;
      case "personal.intel":
        set({ personalIntel: message.workspaces });
        break;
      case "personal.rules":
        set({ personalRules: message.rules });
        break;
      case "personal.autonomy":
        set({ personalAutonomy: message.status });
        break;
      case "computer.appGrants":
        set({ computerAppGrants: message.grants });
        break;
      case "computer.preview":
        set((state) => {
          const next = { ...state.computerPreviews };
          if (message.kind === "frame") {
            next[`${message.frame.sessionId}:${message.frame.hwnd}`] = message.frame;
            return { computerPreviews: next };
          }
          if (message.hwnd !== undefined) {
            delete next[`${message.sessionId}:${message.hwnd}`];
          } else {
            const prefix = `${message.sessionId}:`;
            for (const key of Object.keys(next)) {
              if (key.startsWith(prefix)) delete next[key];
            }
          }
          return { computerPreviews: next };
        });
        break;
      case "im.save-result": {
        const channel = message.channel;
        const messageText = message.ok ? "已保存" : (message.error ?? "保存失败");
        set((state) => ({
          imSave: { requestId: message.requestId, ok: message.ok, message: messageText, at: Date.now() },
          settings: channel
            ? {
                ...state.settings,
                im: {
                  enabled: message.enabled === true,
                  channels: [...(state.settings.im?.channels ?? []).filter((item) => item.id !== channel.id), channel]
                }
              }
            : state.settings
        }));
        break;
      }
      case "team.stop-result":
        set({ teamStopResult: { ...message.result, at: Date.now(), ...(message.sessionId ? { sessionId: message.sessionId } : {}) } });
        break;
      case "im.test-result":
        set({
          imTest: {
            requestId: message.requestId,
            ok: message.ok,
            message: message.message,
            ...(message.botName ? { botName: message.botName } : {}),
            ...(typeof message.latencyMs === "number" ? { latencyMs: message.latencyMs } : {}),
            at: Date.now()
          }
        });
        break;
      case "usage-stats-result":
        set({ usageStats: message.stats, usageStatsLoading: false });
        break;
      case "skill-usage-result":
        set({ skillUsage: message.stats, skillUsageLoading: false });
        break;
      case "error":
        set({ error: message.message, commandError: { sessionId: message.sessionId, message: message.message, at: Date.now() }, openingSession: undefined });
        break;
      case "palette.open":
        set((state) => ({ paletteOpenTick: state.paletteOpenTick + 1 }));
        break;
      case "shortcut.error":
        // 全局快捷键注册失败：用现有 toast 通道告知（不新增弹窗）。
        set({ error: message.message });
        break;
      case "log":
        if (message.level === "warn") console.warn(message.message);
        break;
    }
  },
  clearError() {
    set({ error: undefined });
  },
  /** 拉取用量统计（设置页「用量统计」tab 进入/切筛选时调）；重复点击防抖由 loading 门闸承担。 */
  requestUsageStats(agentId?: string) {
    if (get().usageStatsLoading) return;
    set({ usageStatsLoading: true });
    void window.piDesktop.send({ type: "usage.stats.request", ...(agentId ? { agentId } : {}) });
  },
  /** 拉取 Skill 调用统计（切换窗口/助手时允许直接覆盖发起新请求）。 */
  requestSkillUsage(days = 30, agentId?: string) {
    set({ skillUsageLoading: true });
    void window.piDesktop.send({ type: "skill.usage.request", days, ...(agentId ? { agentId } : {}) });
  },
  backfillSkillUsage(days = 30, agentId?: string) {
    set({ skillUsageLoading: true });
    void window.piDesktop.send({ type: "skill.usage.backfill", days, ...(agentId ? { agentId } : {}) });
  },
  clearSkillUsage(days = 30, agentId?: string) {
    set({ skillUsageLoading: true });
    void window.piDesktop.send({ type: "skill.usage.clear", days, ...(agentId ? { agentId } : {}) });
  }
}));
