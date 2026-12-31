import { normalizeAvatarDataUrl } from "./avatar.js";
import type {
  AccessMode,
  AgentProfile,
  AutomationQueueState,
  AutomationRunRecord,
  ChatMessage,
  DivBubbleMode,
  ImChannelConfig,
  ImSettings,
  ImStatus,
  MessageBlock,
  PermissionRequest,
  PersonalAutonomySettings,
  PersonalCallbackPolicy,
  PersonalDispatchRoute,
  PersonalModeSettings,
  PersonalObserveProposal,
  PersonalProactiveMode,
  PersonalProactiveRhythmSettings,
  PersonalRuntimeStatus,
  PersonalWorkerOutcome,
  ThinkingLevel
} from "./protocol.js";
import { THINKING_LEVELS } from "./thinking-levels.js";

/**
 * Personal Agent 模式（单入口个人总控 + 后台多工作区助手分发）的共享纯逻辑。
 *
 * 这一层不碰 Node/Electron、不做 I/O：主进程（设置落盘、IM 单一 Bot 收敛）、
 * utility（主线会话与派发闭环）与渲染端（顶栏模式切换、配置页与抽屉）共用同一口径。
 */

/** 内置个人总控的固定虚拟角色 id（无需用户预先建助手也能一键切入 Personal Agent 模式）。 */
export const PERSONAL_BUILTIN_AGENT_ID = "personal-concierge";

/** 个人总控默认名称。 */
export const PERSONAL_DEFAULT_NAME = "个人总控";

/** 个人总控默认副标题 / 简介。 */
export const PERSONAL_DEFAULT_TAGLINE = "单一入口总控 · 后台分发专业助手至各工作区";

/** 个人总控默认主目录名（位于 `<agentDir>/personal-home`，与任何业务代码仓库解耦）。 */
export const PERSONAL_HOME_DIR_NAME = "personal-home";

/** 个人主线会话的默认标题。 */
export const PERSONAL_MAIN_SESSION_TITLE = "个人总控 · 主线";

/** Personal 模式下后台工作区任务的缺省访问权限：工作区内写文件自动放行，高风险命令/越界走审批回传单 Bot。 */
export const PERSONAL_DEFAULT_WORKER_ACCESS_MODE: AccessMode = "workspace";

const VALID_ACCESS_MODES: readonly AccessMode[] = ["read-only", "ask", "workspace", "full"];
const VALID_DIV_MODES: readonly DivBubbleMode[] = ["off", "auto", "always"];
const VALID_PROACTIVE_MODES: readonly PersonalProactiveMode[] = ["off", "observe", "auto"];
const VALID_CALLBACK_POLICIES: readonly PersonalCallbackPolicy[] = ["digest", "batch-only", "immediate"];

/** 多任务回报汇聚缺省策略（定时阶段汇报 + 全部完成汇总）。 */
export const PERSONAL_DEFAULT_CALLBACK_POLICY: PersonalCallbackPolicy = "digest";

/** `digest` 模式默认阶段播报间隔（秒）：3 分钟。 */
export const PERSONAL_DEFAULT_DIGEST_INTERVAL_SECONDS = 180;
export const PERSONAL_MIN_DIGEST_INTERVAL_SECONDS = 30;
export const PERSONAL_MAX_DIGEST_INTERVAL_SECONDS = 1800;

/** 权限严格偏序（数值越大权限越高）：宿主强约束下，模型派单只能降权、不可越过路由/全局上限提权。 */
export const PERSONAL_ACCESS_MODE_RANK: Readonly<Record<AccessMode, number>> = {
  "read-only": 0,
  ask: 1,
  workspace: 2,
  full: 3
};

/** 判断请求的权限是否高于宿主允许上限（true = 越界提权，应由宿主拒绝）。 */
export function accessModeExceedsCeiling(requested: AccessMode, ceiling: AccessMode): boolean {
  return PERSONAL_ACCESS_MODE_RANK[requested] > PERSONAL_ACCESS_MODE_RANK[ceiling];
}

/** 将可选请求权限钳制在上限之内（缺省直接返回上限）。 */
export function clampAccessModeToCeiling(requested: AccessMode | undefined, ceiling: AccessMode): AccessMode {
  if (!requested) return ceiling;
  return accessModeExceedsCeiling(requested, ceiling) ? ceiling : requested;
}

/** 读取 Personal 模式下生效的主动巡检/拟派单模式（缺省 `"auto"` 兼容旧配置）。 */
export function effectivePersonalProactiveMode(personal?: PersonalModeSettings): PersonalProactiveMode {
  return personal?.proactiveMode && VALID_PROACTIVE_MODES.includes(personal.proactiveMode)
    ? personal.proactiveMode
    : "auto";
}

/** 读取 Personal 模式下生效的多任务回报汇聚策略（缺省 `"digest"`）。 */
export function effectivePersonalCallbackPolicy(personal?: PersonalModeSettings): PersonalCallbackPolicy {
  return personal?.callbackPolicy && VALID_CALLBACK_POLICIES.includes(personal.callbackPolicy)
    ? personal.callbackPolicy
    : PERSONAL_DEFAULT_CALLBACK_POLICY;
}

/** 读取 `digest` 模式下生效的阶段播报间隔（秒，范围 30–1800，缺省 180）。 */
export function effectivePersonalDigestIntervalSeconds(personal?: PersonalModeSettings): number {
  const raw = personal?.callbackDigestIntervalSeconds;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return PERSONAL_DEFAULT_DIGEST_INTERVAL_SECONDS;
  return Math.min(PERSONAL_MAX_DIGEST_INTERVAL_SECONDS, Math.max(PERSONAL_MIN_DIGEST_INTERVAL_SECONDS, Math.round(raw)));
}

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeModelRef(value: unknown): { provider: string; id: string } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const provider = trimmed(raw.provider);
  const id = trimmed(raw.id);
  return provider && id ? { provider, id } : undefined;
}

function normalizeAliases(value: unknown): string[] {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,，;；\n]+/u)
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of source) {
    const clean = trimmed(item);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= 20) break;
  }
  return result;
}

function normalizePersonalRoutes(value: unknown): PersonalDispatchRoute[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seenIds = new Set<string>();
  const routes: PersonalDispatchRoute[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const name = trimmed(raw.name);
    const workspace = trimmed(raw.workspace);
    if (!name || !workspace) continue;
    let id = trimmed(raw.id) ?? `route-${index + 1}`;
    while (seenIds.has(id)) id = `${id}-${routes.length + 1}`;
    seenIds.add(id);
    const aliases = normalizeAliases(raw.aliases);
    const agentId = trimmed(raw.agentId);
    const note = trimmed(raw.note);
    const accessMode = VALID_ACCESS_MODES.includes(raw.accessMode as AccessMode)
      ? (raw.accessMode as AccessMode)
      : undefined;
    const worktreeIsolation = raw.worktreeIsolation === true ? true : undefined;
    routes.push({
      id,
      name,
      aliases,
      workspace,
      ...(agentId && agentId !== PERSONAL_BUILTIN_AGENT_ID ? { agentId } : {}),
      ...(note ? { note } : {}),
      ...(accessMode ? { accessMode } : {}),
      ...(worktreeIsolation ? { worktreeIsolation } : {})
    });
    if (routes.length >= 64) break;
  }
  return routes.length > 0 ? routes : undefined;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/u;

function normalizeHhmm(value: unknown): string | undefined {
  const clean = trimmed(value);
  return clean && HHMM_RE.test(clean) ? clean : undefined;
}

function normalizeProactiveRhythm(value: unknown): PersonalProactiveRhythmSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const morningBriefingEnabled = raw.morningBriefingEnabled === true ? true : undefined;
  const morningBriefingTime = normalizeHhmm(raw.morningBriefingTime);
  const todoReminderEnabled = raw.todoReminderEnabled === true ? true : undefined;
  const todoReminderLeadMinutes = typeof raw.todoReminderLeadMinutes === "number" && Number.isFinite(raw.todoReminderLeadMinutes)
    ? Math.max(5, Math.min(120, Math.round(raw.todoReminderLeadMinutes)))
    : undefined;
  const quietHoursEnabled = raw.quietHoursEnabled === true ? true : undefined;
  const quietHoursStart = normalizeHhmm(raw.quietHoursStart);
  const quietHoursEnd = normalizeHhmm(raw.quietHoursEnd);
  if (
    !morningBriefingEnabled
    && !morningBriefingTime
    && !todoReminderEnabled
    && todoReminderLeadMinutes === undefined
    && !quietHoursEnabled
    && !quietHoursStart
    && !quietHoursEnd
  ) {
    return undefined;
  }
  return {
    ...(morningBriefingEnabled ? { morningBriefingEnabled: true } : {}),
    ...(morningBriefingTime ? { morningBriefingTime } : {}),
    ...(todoReminderEnabled ? { todoReminderEnabled: true } : {}),
    ...(todoReminderLeadMinutes !== undefined ? { todoReminderLeadMinutes } : {}),
    ...(quietHoursEnabled ? { quietHoursEnabled: true } : {}),
    ...(quietHoursStart ? { quietHoursStart } : {}),
    ...(quietHoursEnd ? { quietHoursEnd } : {})
  };
}

function normalizeAutonomy(value: unknown): PersonalAutonomySettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const preCompactionFlushEnabled = raw.preCompactionFlushEnabled === true;
  const idleMemoryDreamEnabled = raw.idleMemoryDreamEnabled === true;
  const foregroundQuickReadEnabled = raw.foregroundQuickReadEnabled === true;
  if (!preCompactionFlushEnabled && !idleMemoryDreamEnabled && !foregroundQuickReadEnabled) {
    return undefined;
  }
  return {
    ...(preCompactionFlushEnabled ? { preCompactionFlushEnabled: true } : {}),
    ...(idleMemoryDreamEnabled ? { idleMemoryDreamEnabled: true } : {}),
    ...(foregroundQuickReadEnabled ? { foregroundQuickReadEnabled: true } : {})
  };
}

function normalizeAllowedAgentIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    const clean = trimmed(item);
    if (!clean || clean === PERSONAL_BUILTIN_AGENT_ID || seen.has(clean)) continue;
    seen.add(clean);
    ids.push(clean);
  }
  return ids.length > 0 ? ids : undefined;
}

/** 规范化路径键（统一斜杠、去末尾多余斜杠、小写比较，用于跨平台匹配路由工作区）。 */
export function normalizePersonalWorkspaceKey(path: string): string {
  const unified = path.trim().replace(/\\/gu, "/").replace(/\/+$/u, "");
  return (unified || "/").toLowerCase();
}

/** 判断候选路径是否指向个人总控中性主目录（`<agentDir>/personal-home`）。 */
export function isPersonalHomePath(candidate: string | undefined, personalHomeDir: string): boolean {
  if (!candidate || !candidate.trim() || !personalHomeDir.trim()) return false;
  return normalizePersonalWorkspaceKey(candidate) === normalizePersonalWorkspaceKey(personalHomeDir);
}

/**
 * 解析从 Personal 总控模式切回工程工作台时应恢复的工作区目录：
 * 严格排除 `personalHomeDir`（绝不把总控中性主目录带回工程模式）。
 * 优先级：切入前记录的 lastWorkbenchWorkspace → 当前非 personal-home 的 currentWorkspace
 * → recentWorkspaces 中首个可用业务目录 → fallbackWorkspace（启动回退链/默认目录）。
 */
export function pickWorkbenchRestoreWorkspace(input: {
  personalHomeDir: string;
  lastWorkbenchWorkspace?: string;
  currentWorkspace?: string;
  recentWorkspaces?: readonly { path: string }[];
  fallbackWorkspace?: string;
  isExcluded?: (path: string) => boolean;
  isDirectory: (path: string) => boolean;
}): string | undefined {
  const usable = (candidate: string | undefined): string | undefined => {
    const trimmedPath = candidate?.trim();
    if (!trimmedPath) return undefined;
    if (isPersonalHomePath(trimmedPath, input.personalHomeDir)) return undefined;
    if (input.isExcluded?.(trimmedPath)) return undefined;
    return input.isDirectory(trimmedPath) ? trimmedPath : undefined;
  };
  const fromLast = usable(input.lastWorkbenchWorkspace);
  if (fromLast) return fromLast;
  const fromCurrent = usable(input.currentWorkspace);
  if (fromCurrent) return fromCurrent;
  for (const item of input.recentWorkspaces ?? []) {
    const fromRecent = usable(item.path);
    if (fromRecent) return fromRecent;
  }
  const fallback = input.fallbackWorkspace?.trim();
  if (fallback && !isPersonalHomePath(fallback, input.personalHomeDir) && !input.isExcluded?.(fallback)) {
    return fallback;
  }
  return undefined;
}

/**
 * 归一化 `settings.personal`（主进程持久化、migrateSettings、utility 镜像与渲染端共用）。
 * 缺省未配置时返回 undefined（不往 settings.json 落空壳）；只要显式配置了任一有效字段或 enabled=true 即保留。
 */
export function normalizePersonalSettings(value: unknown): PersonalModeSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const enabled = raw.enabled === true;
  const name = trimmed(raw.name);
  const avatar = normalizeAvatarDataUrl(raw.avatar);
  const tagline = trimmed(raw.tagline);
  const systemPrompt = trimmed(raw.systemPrompt);
  const defaultModel = normalizeModelRef(raw.defaultModel);
  const defaultThinkingLevel = THINKING_LEVELS.includes(raw.defaultThinkingLevel as ThinkingLevel)
    ? (raw.defaultThinkingLevel as ThinkingLevel)
    : undefined;
  const divMode = VALID_DIV_MODES.includes(raw.divMode as DivBubbleMode)
    ? (raw.divMode as DivBubbleMode)
    : undefined;
  const agentId = trimmed(raw.agentId);
  const primaryChannelId = trimmed(raw.primaryChannelId);
  // 通道开关：只记显式的 false（缺省 = 启用，旧配置行为不变）。
  const channelEnabled = raw.channelEnabled === false ? false : undefined;
  const workerAccessMode = VALID_ACCESS_MODES.includes(raw.workerAccessMode as AccessMode)
    ? (raw.workerAccessMode as AccessMode)
    : undefined;
  const proactiveMode = VALID_PROACTIVE_MODES.includes(raw.proactiveMode as PersonalProactiveMode)
    ? (raw.proactiveMode as PersonalProactiveMode)
    : undefined;
  const callbackPolicy = VALID_CALLBACK_POLICIES.includes(raw.callbackPolicy as PersonalCallbackPolicy)
    ? (raw.callbackPolicy as PersonalCallbackPolicy)
    : undefined;
  const callbackDigestIntervalSeconds = typeof raw.callbackDigestIntervalSeconds === "number" && Number.isFinite(raw.callbackDigestIntervalSeconds)
    ? Math.min(
        PERSONAL_MAX_DIGEST_INTERVAL_SECONDS,
        Math.max(PERSONAL_MIN_DIGEST_INTERVAL_SECONDS, Math.round(raw.callbackDigestIntervalSeconds))
      )
    : undefined;
  const routes = normalizePersonalRoutes(raw.routes);
  const homeWorkspace = trimmed(raw.homeWorkspace);
  const allowedAgentIds = normalizeAllowedAgentIds(raw.allowedAgentIds);
  const multiChannelEnabled = raw.multiChannelEnabled === true ? true : undefined;
  const autoStartHidden = raw.autoStartHidden === true ? true : undefined;
  const proactiveRhythm = normalizeProactiveRhythm(raw.proactiveRhythm);
  const autonomy = normalizeAutonomy(raw.autonomy);
  const mainSessionPath = trimmed(raw.mainSessionPath);
  if (
    !enabled
    && !name
    && !avatar
    && !tagline
    && !systemPrompt
    && !defaultModel
    && !defaultThinkingLevel
    && !divMode
    && !agentId
    && !primaryChannelId
    && channelEnabled !== false
    && !workerAccessMode
    && !proactiveMode
    && !callbackPolicy
    && callbackDigestIntervalSeconds === undefined
    && !routes
    && !homeWorkspace
    && !allowedAgentIds
    && !multiChannelEnabled
    && !autoStartHidden
    && !proactiveRhythm
    && !autonomy
    && !mainSessionPath
  ) {
    return undefined;
  }
  return {
    enabled,
    ...(name ? { name } : {}),
    ...(avatar ? { avatar } : {}),
    ...(tagline ? { tagline } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(defaultModel ? { defaultModel } : {}),
    ...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
    ...(divMode ? { divMode } : {}),
    ...(agentId ? { agentId } : {}),
    ...(primaryChannelId ? { primaryChannelId } : {}),
    ...(channelEnabled === false ? { channelEnabled: false } : {}),
    ...(workerAccessMode ? { workerAccessMode } : {}),
    ...(proactiveMode ? { proactiveMode } : {}),
    ...(callbackPolicy ? { callbackPolicy } : {}),
    ...(callbackDigestIntervalSeconds !== undefined ? { callbackDigestIntervalSeconds } : {}),
    ...(routes ? { routes } : {}),
    ...(homeWorkspace ? { homeWorkspace } : {}),
    ...(allowedAgentIds ? { allowedAgentIds } : {}),
    ...(multiChannelEnabled ? { multiChannelEnabled: true } : {}),
    ...(autoStartHidden ? { autoStartHidden: true } : {}),
    ...(proactiveRhythm ? { proactiveRhythm } : {}),
    ...(autonomy ? { autonomy } : {}),
    ...(mainSessionPath ? { mainSessionPath } : {})
  };
}

/**
 * 按 Personal 配置过滤允许总控调度的专业助手：
 * - 始终排除已归档助手与内置虚拟总控 `personal-concierge`；
 * - 若配置了非空 `allowedAgentIds` 白名单，则只保留白名单内助手。
 */
export function filterPersonalDispatchAgents(
  agents: readonly AgentProfile[],
  personal?: PersonalModeSettings
): AgentProfile[] {
  const candidates = agents.filter((agent) => !agent.archived && agent.id !== PERSONAL_BUILTIN_AGENT_ID);
  const allow = personal?.allowedAgentIds;
  if (!allow || allow.length === 0) return candidates;
  const allowSet = new Set(allow);
  return candidates.filter((agent) => allowSet.has(agent.id));
}

/** 按工作区路径查找命中的显式项目路由（用于继承项目级专属权限覆盖）。 */
export function findPersonalRouteByWorkspace(
  routes: readonly PersonalDispatchRoute[] | undefined,
  workspace: string | undefined
): PersonalDispatchRoute | undefined {
  if (!routes || routes.length === 0 || !workspace?.trim()) return undefined;
  const targetKey = normalizePersonalWorkspaceKey(workspace);
  return routes.find((route) => normalizePersonalWorkspaceKey(route.workspace) === targetKey);
}

/** 解析个人总控对用户展示的名称（显式自定义名 > 绑定角色名 > 默认「个人总控」）。 */
export function resolvePersonalDisplayName(
  agents: readonly AgentProfile[] | undefined,
  personal?: PersonalModeSettings
): string {
  const customName = trimmed(personal?.name);
  if (customName) return customName;
  const agentId = trimmed(personal?.agentId);
  if (agentId && agentId !== PERSONAL_BUILTIN_AGENT_ID) {
    const matched = agents?.find((agent) => agent.id === agentId && !agent.archived);
    if (matched?.name?.trim()) return matched.name.trim();
  }
  return PERSONAL_DEFAULT_NAME;
}

/** 解析个人总控对用户展示的副标题/简介（显式自定义副标题 > 绑定角色简介 > 默认说明）。 */
export function resolvePersonalTagline(
  agents: readonly AgentProfile[] | undefined,
  personal?: PersonalModeSettings
): string {
  const customTagline = trimmed(personal?.tagline);
  if (customTagline) return customTagline;
  const agentId = trimmed(personal?.agentId);
  if (agentId && agentId !== PERSONAL_BUILTIN_AGENT_ID) {
    const matched = agents?.find((agent) => agent.id === agentId && !agent.archived);
    if (matched?.description?.trim()) return matched.description.trim();
  }
  return PERSONAL_DEFAULT_TAGLINE;
}

/** 读取 Personal 模式下后台工作区任务的生效访问权限（缺省 `"workspace"`）。 */
export function effectivePersonalWorkerAccessMode(personal?: PersonalModeSettings): AccessMode {
  return personal?.workerAccessMode && VALID_ACCESS_MODES.includes(personal.workerAccessMode)
    ? personal.workerAccessMode
    : PERSONAL_DEFAULT_WORKER_ACCESS_MODE;
}

/**
 * 解析 Personal 后台任务续跑 / 拍板答复时的生效访问权限：
 * 始终对齐当前命中路由或全局的宿主配置，既严守用户配置的上限，也不被首次派单时的模型降权或旧设置永久锁死。
 */
export function resolvePersonalReworkAccessMode(
  personal: PersonalModeSettings | undefined,
  workspace: string | undefined
): AccessMode {
  const routeMode = findPersonalRouteByWorkspace(personal?.routes, workspace)?.accessMode;
  return routeMode ?? effectivePersonalWorkerAccessMode(personal);
}

/** 解析个人总控对用户展示的头像（显式自定义头像 > 绑定角色头像 > undefined）。 */
export function resolvePersonalAvatar(
  agents: readonly AgentProfile[] | undefined,
  personal?: PersonalModeSettings
): string | undefined {
  const customAvatar = normalizeAvatarDataUrl(personal?.avatar);
  if (customAvatar) return customAvatar;
  const agentId = trimmed(personal?.agentId);
  if (agentId && agentId !== PERSONAL_BUILTIN_AGENT_ID) {
    const matched = agents?.find((agent) => agent.id === agentId && !agent.archived);
    const boundAvatar = normalizeAvatarDataUrl(matched?.avatar);
    if (boundAvatar) return boundAvatar;
  }
  return undefined;
}

/** 注入 Personal 主线会话的后台任务回执前缀（由 main/runtime-personal.ts 生成）。 */
export const PERSONAL_TASK_CALLBACK_PREFIX = "[后台任务回报]";
/** 注入 Personal 主线会话的多任务批量完成回执前缀。 */
export const PERSONAL_BATCH_CALLBACK_PREFIX = "[后台任务批量回报]";
/** 注入 Personal 主线会话的多任务阶段进度汇总前缀。 */
export const PERSONAL_PROGRESS_CALLBACK_PREFIX = "[后台任务进度汇总]";

const CALLBACK_TRAILING_INSTRUCTIONS = [
  "请向用户简洁汇报这次后台任务的结论与关键产物",
  "请向用户原样转述这个待拍板问题",
  "该任务被后台助手退单",
  "请向用户简洁说明失败/未完成原因与当前进展"
];
const BATCH_CALLBACK_TRAILING_INSTRUCTIONS = [
  "请向用户做一份结构化的全局汇总",
  "请用 2–4 句极简告知用户当前整体进度",
  "（如需单个任务完整输出请调 task_result"
];

export interface ParsedPersonalBatchCallbackItem {
  taskName: string;
  status: "ok" | "error" | "aborted";
  statusLabel: string;
  agentName?: string;
  workspaceName?: string;
  durationText?: string;
  changedFileCount?: number;
  runId?: string;
  taskId?: string;
  summary?: string;
}

export interface ParsedPersonalTaskCallback {
  taskName: string;
  status: "ok" | "error" | "aborted";
  statusLabel: string;
  round?: number;
  runId?: string;
  taskId?: string;
  agentName?: string;
  workspaceName?: string;
  workspacePath?: string;
  durationSeconds?: number;
  durationText?: string;
  changedFileCount?: number;
  changedFiles?: string[];
  changedFilesTruncated?: boolean;
  error?: string;
  preview?: string;
  /** 非空表示多任务汇聚回执（final=全部完成批量回报，progress=阶段进度汇总）。 */
  batchKind?: "final" | "progress";
  batchItems?: ParsedPersonalBatchCallbackItem[];
  batchRunningCount?: number;
  batchQueuedCount?: number;
}

/**
 * 纯 JS UTF-8 解码旧历史里遗留的 git 八进制转义串（例如 `\351\200\232`），
 * 让修复 core.quotePath 之前已经落盘的历史会话回执也能正常显示中文路径。
 */
export function decodeGitOctalEscapes(text: string): string {
  if (!text.includes("\\")) return text;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  return text.replace(/(?:\\[0-7]{3})+/gu, (seq) => {
    const bytes = new Uint8Array(seq.length / 4);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Number.parseInt(seq.slice(i * 4 + 1, i * 4 + 4), 8);
    }
    return decoder.decode(bytes);
  });
}

/** 将回执里的秒数格式化为更紧凑易读的耗时标签（如 `12s` / `16m05s` / `1h02m`）。 */
export function formatCallbackDurationSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return `${safe}s`;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  return `${minutes}m${String(secs).padStart(2, "0")}s`;
}

function parseBatchCallbackText(
  trimmedText: string,
  prefix: string,
  batchKind: "final" | "progress"
): ParsedPersonalTaskCallback | undefined {
  const lines = trimmedText.split(/\r?\n/u);
  const headerRest = (lines[0] ?? "").slice(prefix.length).trim();
  if (!headerRest) return undefined;

  const batchItems: ParsedPersonalBatchCallbackItem[] = [];
  let inRunningSection = false;
  let runningCount = 0;
  let queuedCount = 0;

  const runningMatch = headerRest.match(/运行中\s*(\d+)/u);
  if (runningMatch) runningCount = Number(runningMatch[1]) || 0;
  const queuedMatch = headerRest.match(/排队\s*(\d+)/u);
  if (queuedMatch) queuedCount = Number(queuedMatch[1]) || 0;

  for (let i = 1; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    const clean = rawLine.trim();
    if (!clean) continue;
    if (BATCH_CALLBACK_TRAILING_INSTRUCTIONS.some((prefixText) => clean.startsWith(prefixText))) break;
    if (clean.startsWith("仍在执行") || clean.startsWith("排队等待")) {
      inRunningSection = true;
      continue;
    }
    if (clean.startsWith("本阶段新完成") || clean.startsWith("任务明细")) {
      inRunningSection = false;
      continue;
    }
    if (inRunningSection) continue;

    if (clean.startsWith("- ")) {
      const body = clean.slice(2).trim();
      const segments = body.split("|").map((part) => part.trim()).filter(Boolean);
      const firstSeg = (segments[0] ?? "").replace(/^(?:✅|❌|⚠️|⏹|❓|↩️|•)\s*/u, "").trim();
      let itemName = firstSeg;
      let itemStatus: "ok" | "error" | "aborted" = "ok";
      let itemStatusLabel = "已完成";
      const nameMatch = firstSeg.match(/^(.*?)\s*[（(](已完成|已中止|执行失败|待拍板|半成品|受阻|退单重路由|无需改动)(?:\s*·\s*第\s*\d+\s*轮)?[）)]\s*$/u);
      if (nameMatch) {
        itemName = (nameMatch[1] ?? "").trim() || firstSeg;
        itemStatusLabel = nameMatch[2] ?? "已完成";
        itemStatus = itemStatusLabel === "执行失败" || itemStatusLabel === "受阻"
          ? "error"
          : itemStatusLabel === "已中止"
            ? "aborted"
            : "ok";
      }
      const item: ParsedPersonalBatchCallbackItem = {
        taskName: itemName || "后台任务",
        status: itemStatus,
        statusLabel: itemStatusLabel
      };
      for (let s = 1; s < segments.length; s += 1) {
        const seg = segments[s] ?? "";
        if (seg.startsWith("助手:") || seg.startsWith("助手：")) item.agentName = seg.slice(3).trim() || undefined;
        else if (seg.startsWith("工作区:") || seg.startsWith("工作区：")) item.workspaceName = seg.slice(4).trim() || undefined;
        else if (seg.startsWith("耗时:") || seg.startsWith("耗时：")) {
          const rawDur = seg.slice(3).trim();
          const secMatch = rawDur.match(/^(\d+)s$/u);
          item.durationText = secMatch ? formatCallbackDurationSeconds(Number(secMatch[1])) : (rawDur || undefined);
        } else if (seg.startsWith("runId:")) item.runId = seg.slice(6).trim() || undefined;
        else if (seg.startsWith("taskId:")) item.taskId = seg.slice(7).trim() || undefined;
        else {
          const fileMatch = seg.match(/^改动\s*(\d+)\s*个?文件$/u);
          if (fileMatch) item.changedFileCount = Number(fileMatch[1]) || undefined;
        }
      }
      batchItems.push(item);
      continue;
    }

    if ((rawLine.startsWith("  ") || rawLine.startsWith("\t")) && batchItems.length > 0) {
      const last = batchItems[batchItems.length - 1]!;
      const detail = decodeGitOctalEscapes(clean.replace(/^(?:摘要|失败|待拍板|退单)[：:]\s*/u, ""));
      if (detail) {
        last.summary = last.summary ? `${last.summary}\n${detail}` : detail;
      }
    }
  }

  const hasError = batchItems.some((item) => item.status === "error") || /失败\s*[1-9]/u.test(headerRest);
  const allAborted = batchItems.length > 0 && batchItems.every((item) => item.status === "aborted");
  const overallStatus: "ok" | "error" | "aborted" = hasError ? "error" : allAborted ? "aborted" : "ok";
  const statusLabel = batchKind === "progress" ? "阶段进度" : hasError ? "部分异常" : "批量完成";

  return {
    taskName: headerRest,
    status: overallStatus,
    statusLabel,
    batchKind,
    ...(batchItems.length > 0 ? { batchItems } : {}),
    ...(runningCount > 0 ? { batchRunningCount: runningCount } : {}),
    ...(queuedCount > 0 ? { batchQueuedCount: queuedCount } : {})
  };
}

/**
 * 解析 Personal 主线会话里注入的 `[后台任务回报]` / `[后台任务批量回报]` / `[后台任务进度汇总]` 文本，
 * 供聊天 UI 渲染为轻量折叠胶囊、缩略导航展示简洁标题，同时兼容历史会话 JSONL。非回执消息返回 undefined。
 */
export function parsePersonalTaskCallbackText(text: string): ParsedPersonalTaskCallback | undefined {
  const trimmedText = text.trimStart();
  if (trimmedText.startsWith(PERSONAL_BATCH_CALLBACK_PREFIX)) {
    return parseBatchCallbackText(trimmedText, PERSONAL_BATCH_CALLBACK_PREFIX, "final");
  }
  if (trimmedText.startsWith(PERSONAL_PROGRESS_CALLBACK_PREFIX)) {
    return parseBatchCallbackText(trimmedText, PERSONAL_PROGRESS_CALLBACK_PREFIX, "progress");
  }
  if (!trimmedText.startsWith(PERSONAL_TASK_CALLBACK_PREFIX)) return undefined;
  const lines = trimmedText.split(/\r?\n/u);
  const headerRest = (lines[0] ?? "").slice(PERSONAL_TASK_CALLBACK_PREFIX.length).trim();
  if (!headerRest) return undefined;

  let taskName = headerRest;
  let status: "ok" | "error" | "aborted" = "ok";
  let statusLabel = "已完成";
  let round: number | undefined;

  const headerMatch = headerRest.match(/^(.*?)\s*[（(](已完成|已中止|执行失败|待拍板|半成品|受阻|退单重路由|无需改动)(?:\s*·\s*第\s*(\d+)\s*轮)?[）)]\s*$/u);
  if (headerMatch) {
    taskName = (headerMatch[1] ?? "").trim() || headerRest;
    statusLabel = headerMatch[2] ?? "已完成";
    status = statusLabel === "执行失败" || statusLabel === "受阻" ? "error" : statusLabel === "已中止" ? "aborted" : "ok";
    if (headerMatch[3]) {
      const parsedRound = Number(headerMatch[3]);
      if (Number.isFinite(parsedRound) && parsedRound > 1) round = parsedRound;
    }
  }

  let runId: string | undefined;
  let taskId: string | undefined;
  let agentName: string | undefined;
  let workspaceName: string | undefined;
  let workspacePath: string | undefined;
  let durationSeconds: number | undefined;
  let durationText: string | undefined;
  let changedFileCount: number | undefined;
  let changedFiles: string[] | undefined;
  let changedFilesTruncated: boolean | undefined;
  let error: string | undefined;
  const previewLines: string[] = [];
  let inPreview = false;

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const cleanLine = line.trim();
    if (CALLBACK_TRAILING_INSTRUCTIONS.some((prefix) => cleanLine.startsWith(prefix))) break;

    if (!inPreview && i === 1 && cleanLine.includes("runId:")) {
      for (const part of cleanLine.split("|")) {
        const segment = part.trim();
        if (segment.startsWith("runId:")) runId = segment.slice("runId:".length).trim() || undefined;
        else if (segment.startsWith("taskId:")) taskId = segment.slice("taskId:".length).trim() || undefined;
        else if (segment.startsWith("助手:") || segment.startsWith("助手：")) agentName = segment.slice(3).trim() || undefined;
        else if (segment.startsWith("工作区:") || segment.startsWith("工作区：")) {
          const rawWs = segment.slice(4).trim();
          const wsMatch = rawWs.match(/^(.*?)\s*\((.+)\)$/u);
          if (wsMatch) {
            workspaceName = wsMatch[1]?.trim() || undefined;
            workspacePath = wsMatch[2]?.trim() || undefined;
          } else if (rawWs) {
            workspaceName = rawWs;
          }
        } else if (segment.startsWith("耗时:") || segment.startsWith("耗时：")) {
          const rawDur = segment.slice(3).trim();
          const secMatch = rawDur.match(/^(\d+)s$/u);
          if (secMatch) {
            durationSeconds = Number(secMatch[1]);
            durationText = formatCallbackDurationSeconds(durationSeconds);
          } else if (rawDur) {
            durationText = rawDur;
          }
        }
      }
      continue;
    }

    if (!inPreview) {
      const filesMatch = cleanLine.match(/^改动文件[（(](\d+)[）)][：:]\s*(.*)$/u);
      if (filesMatch) {
        changedFileCount = Number(filesMatch[1]);
        let rest = decodeGitOctalEscapes((filesMatch[2] ?? "").trim());
        if (rest.endsWith("…") || rest.endsWith("...")) {
          changedFilesTruncated = true;
          rest = rest.replace(/(?:…|\.{3})$/u, "").trim();
        }
        const items = rest.split(/,\s*/u).map((item) => item.trim()).filter(Boolean);
        if (items.length > 0) changedFiles = items;
        continue;
      }

      if (cleanLine.startsWith("失败原因：") || cleanLine.startsWith("失败原因:")) {
        error = cleanLine.slice(5).trim() || undefined;
        continue;
      }

      if (cleanLine.startsWith("输出摘要：") || cleanLine.startsWith("输出摘要:")) {
        inPreview = true;
        const firstPreview = decodeGitOctalEscapes(cleanLine.slice(5).trim());
        if (firstPreview) previewLines.push(firstPreview);
        continue;
      }
    } else {
      previewLines.push(decodeGitOctalEscapes(line));
    }
  }

  const preview = previewLines.join("\n").trim() || undefined;
  return {
    taskName,
    status,
    statusLabel,
    ...(round ? { round } : {}),
    ...(runId ? { runId } : {}),
    ...(taskId ? { taskId } : {}),
    ...(agentName ? { agentName } : {}),
    ...(workspaceName ? { workspaceName } : {}),
    ...(workspacePath ? { workspacePath } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(durationText ? { durationText } : {}),
    ...(changedFileCount !== undefined ? { changedFileCount } : {}),
    ...(changedFiles ? { changedFiles } : {}),
    ...(changedFilesTruncated ? { changedFilesTruncated } : {}),
    ...(error ? { error } : {}),
    ...(preview ? { preview } : {})
  };
}

/** 个人总控是否启用「对外单一 IM 通道」（缺省 true；只有显式 `channelEnabled: false` 才关闭）。 */
export function personalChannelEnabled(personal?: PersonalModeSettings): boolean {
  return personal?.channelEnabled !== false;
}

/**
 * 解析 Personal 模式下唯一对外提供服务的 IM 主通道：
 * - Personal 模式未开启：返回 undefined（工作台模式，全部已启用通道各自按原配置运行）；
 * - 显式关闭通道（`channelEnabled: false`）：返回 undefined（个人总控仅桌面端运行，不接管任何通道）；
 * - 指定了 `primaryChannelId` 且该通道存在于 `im.channels`：以它为唯一对外 Bot；
 * - 未指定或指向已删除通道：优先选择第一条 `enabled` 的飞书通道 → 第一条 `enabled` 通道 → 第一条已配置通道；
 * - 无任何通道时返回 undefined。
 */
export function resolvePersonalPrimaryChannel(
  im: ImSettings | undefined,
  personal: PersonalModeSettings | undefined
): ImChannelConfig | undefined {
  if (!personal?.enabled) return undefined;
  if (!personalChannelEnabled(personal)) return undefined;
  const channels = im?.channels ?? [];
  if (channels.length === 0) return undefined;
  if (personal.primaryChannelId) {
    const exact = channels.find((channel) => channel.id === personal.primaryChannelId);
    if (exact) return exact;
  }
  return channels.find((channel) => channel.enabled && channel.kind === "feishu")
    ?? channels.find((channel) => channel.enabled)
    ?? channels[0];
}

/** 异常健康条条目（Quiet by default：系统健康时数组为空，不占空间）。 */
export interface PersonalHealthIssue {
  id: string;
  severity: "warn" | "error";
  label: string;
  detail: string;
  action?: "open-im" | "retry-callbacks" | "resume-scheduler";
}

/**
 * PersonalModeDrawer 的互斥分类视图模型（借鉴 dsh-superagent「以需我处理为中心」的状态机）：
 * 顶栏警告徽标与抽屉置顶区共用同一口径，彻底区分「需人拍板/处理」与「后台静默执行」。
 */
export interface PersonalDrawerClassification {
  /** 1) 待审批（权限门）。 */
  approvals: PermissionRequest[];
  /** 2) 待拍板提问（运行中或已结算但带有未决 humanQuestion）。 */
  questions: Array<{
    kind: "active" | "run";
    id: string;
    taskId: string;
    taskName: string;
    agentName: string;
    workspace?: string;
    question: string;
    options?: string[];
    sessionId?: string;
    runId?: string;
  }>;
  /** 3) 观察模式拟派单建议卡（等待一键批准执行或忽略）。 */
  proposals: PersonalObserveProposal[];
  /** 4) 失败 / 重启中断 / 受阻 / 半成品 / 退单待处理运行（可直接一键重试或忽略）。 */
  failures: AutomationRunRecord[];
  /** 5) 有代码改动待验收交付（status=ok, reviewState=pending, changedFiles>0）。 */
  reviews: AutomationRunRecord[];
  /** 其余近期已归档/无待办记录（最多 10 条）。 */
  recentArchived: AutomationRunRecord[];
  /** 真正需要人工处理的互斥总数（顶栏警告红点唯一口径）。 */
  needsMeCount: number;
  /** Quiet-by-default 异常健康提示（健康时为空）。 */
  healthIssues: PersonalHealthIssue[];
}

export interface PersonalTaskSupersedeTarget {
  taskId?: string;
  sessionId?: string;
  taskName?: string;
  agentId?: string;
  workspace?: string;
}

function normalizePersonalTaskTitle(name?: string): string {
  return (name ?? "").trim().replace(/\s+/gu, " ").toLowerCase();
}

function isPersonalFailureLikeRun(run: AutomationRunRecord): boolean {
  if (run.status === "error" || run.interrupted) return true;
  const outcome: PersonalWorkerOutcome | undefined = run.workerOutcome;
  return outcome === "blocked" || outcome === "partial" || outcome === "handback";
}

/**
 * 判定一条历史运行记录是否被指定的新派单或运行/排队中任务接替：
 * - 同会话 id 或同 taskId 直接命中；
 * - 总控未走 `task_followup` 而重新 `task_dispatch` 时，按「同工作区 + 同助手 + 同规范化任务名」兜底匹配。
 */
export function isPersonalRunSupersededByTarget(
  run: Pick<AutomationRunRecord, "taskId" | "sessionId" | "taskName" | "agentId" | "workspace">,
  target: PersonalTaskSupersedeTarget
): boolean {
  if (target.sessionId && run.sessionId && target.sessionId === run.sessionId) return true;
  if (target.taskId && run.taskId === target.taskId) return true;
  if (!run.workspace?.trim() || !target.workspace?.trim()) return false;
  if (!run.agentId || !target.agentId || run.agentId !== target.agentId) return false;
  const runTitle = normalizePersonalTaskTitle(run.taskName);
  const targetTitle = normalizePersonalTaskTitle(target.taskName);
  if (!runTitle || runTitle !== targetTitle) return false;
  return normalizePersonalWorkspaceKey(run.workspace) === normalizePersonalWorkspaceKey(target.workspace);
}

/** 判定一条运行记录是否属于「已被后续重试/续跑/重派接替的旧失败尝试」（不应再混入「近期交付」）。 */
export function isPersonalRunSupersededFailure(run: AutomationRunRecord): boolean {
  return run.reviewState === "reworked" && isPersonalFailureLikeRun(run);
}

const ARCHIVED_RETRY_HINT_SUFFIX_RE = /[，,]\s*点击「重试」可在原会话核对现状后继续\s*$/u;

/** 清洗归档态运行记录摘要：剥离仅在「需我处理」卡片才存在「重试」按钮时的操作引导后缀。 */
export function sanitizeArchivedRunError(error?: string): string {
  const clean = error?.trim() ?? "";
  if (!clean) return "";
  return clean.replace(ARCHIVED_RETRY_HINT_SUFFIX_RE, "").trim();
}

export function isPersonalRunNeedingDecision(run: AutomationRunRecord): boolean {
  if (run.reviewState === "approved" || run.reviewState === "reworked") return false;
  return Boolean(run.humanQuestion?.trim());
}

export function isPersonalRunNeedingRecovery(run: AutomationRunRecord): boolean {
  if (run.reviewState === "approved" || run.reviewState === "reworked") return false;
  if (run.status === "skipped" || run.status === "delivered") return false;
  if (isPersonalRunNeedingDecision(run)) return false;
  return isPersonalFailureLikeRun(run);
}

export function isPersonalRunNeedingReview(run: AutomationRunRecord): boolean {
  if (run.status !== "ok") return false;
  if (run.reviewState === "approved" || run.reviewState === "reworked") return false;
  if (run.workerOutcome === "dropped" || isPersonalRunNeedingDecision(run) || isPersonalRunNeedingRecovery(run)) return false;
  return Boolean(run.changedFiles && run.changedFiles.length > 0);
}

/** 统一计算 PersonalModeDrawer 与顶栏的「需我处理」分类与系统健康条。 */
export function classifyPersonalDrawerState(input: {
  queue: AutomationQueueState;
  runs: readonly AutomationRunRecord[];
  permissions: readonly PermissionRequest[];
  personalStatus?: PersonalRuntimeStatus;
  imSettings?: ImSettings;
  imStatus?: ImStatus;
  personal?: PersonalModeSettings;
}): PersonalDrawerClassification {
  const approvals = input.permissions.filter((item) => Boolean(item.principal.dispatch));
  const questions: PersonalDrawerClassification["questions"] = [];
  const seenQuestionTaskIds = new Set<string>();

  for (const active of input.queue.active) {
    if (!active.humanQuestion?.trim()) continue;
    seenQuestionTaskIds.add(active.taskId);
    questions.push({
      kind: "active",
      id: `active:${active.taskId}`,
      taskId: active.taskId,
      taskName: active.taskName,
      agentName: active.agentName,
      workspace: active.workspace,
      question: active.humanQuestion.trim(),
      ...(active.questionOptions?.length ? { options: active.questionOptions } : {}),
      ...(active.sessionId ? { sessionId: active.sessionId } : {})
    });
  }

  const liveTargets: PersonalTaskSupersedeTarget[] = [...input.queue.active, ...input.queue.queued];
  const failures: AutomationRunRecord[] = [];
  const reviews: AutomationRunRecord[] = [];
  const recentArchived: AutomationRunRecord[] = [];

  for (const run of input.runs) {
    if (run.status === "skipped") continue;
    if (isPersonalRunNeedingDecision(run) && !seenQuestionTaskIds.has(run.taskId)) {
      seenQuestionTaskIds.add(run.taskId);
      questions.push({
        kind: "run",
        id: `run:${run.id}`,
        taskId: run.taskId,
        taskName: run.taskName,
        agentName: run.agentName,
        workspace: run.workspace,
        question: run.humanQuestion!.trim(),
        ...(run.questionOptions?.length ? { options: run.questionOptions } : {}),
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
        runId: run.id
      });
      continue;
    }
    if (isPersonalRunNeedingRecovery(run)) {
      if (liveTargets.some((target) => isPersonalRunSupersededByTarget(run, target))) continue;
      failures.push(run);
      continue;
    }
    if (isPersonalRunSupersededFailure(run)) continue;
    if (isPersonalRunNeedingReview(run)) {
      reviews.push(run);
      continue;
    }
    if (recentArchived.length < 10) recentArchived.push(run);
  }

  const proposals = [...(input.personalStatus?.observeProposals ?? [])];
  const healthIssues: PersonalHealthIssue[] = [];
  const paused = input.personalStatus?.paused === true || input.queue.paused === true;
  if (paused) {
    healthIssues.push({
      id: "scheduler-paused",
      severity: "warn",
      label: "后台调度已暂停",
      detail: "排队任务与新派单暂不启动，运行中任务不受影响",
      action: "resume-scheduler"
    });
  }
  const failedCallbacks = input.personalStatus?.failedCallbackCount ?? 0;
  if (failedCallbacks > 0) {
    healthIssues.push({
      id: "failed-callbacks",
      severity: "error",
      label: `${failedCallbacks} 条后台回报未送达`,
      detail: "多次投递主线或 IM 通道失败，可一键重发",
      action: "retry-callbacks"
    });
  }
  if (input.personal?.enabled && personalChannelEnabled(input.personal) && input.imSettings?.enabled) {
    const primary = resolvePersonalPrimaryChannel(input.imSettings, input.personal);
    if (primary && primary.enabled) {
      const chStatus = input.imStatus?.channels.find((item) => item.channelId === primary.id);
      if (chStatus && chStatus.state === "error") {
        healthIssues.push({
          id: `im-${primary.id}`,
          severity: "error",
          label: `主通道「${primary.label || primary.id}」连接异常`,
          detail: chStatus.message || "外部 IM 推送与手机审批暂不可用",
          action: "open-im"
        });
      }
    }
  }

  const needsMeCount = approvals.length + questions.length + proposals.length + failures.length + reviews.length;
  return {
    approvals,
    questions,
    proposals,
    failures,
    reviews,
    recentArchived,
    needsMeCount,
    healthIssues
  };
}

/** 从后台运行转写记录提取最后一条非空 assistant 正文 Markdown，供总控原地渲染完整报告。 */
export function extractRunFinalReportMarkdown(messages: readonly ChatMessage[] | undefined): string | undefined {
  if (!messages || messages.length === 0) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!;
    if (msg.role !== "assistant") continue;
    const texts = msg.blocks
      .filter((block): block is Extract<MessageBlock, { type: "text" }> => block.type === "text" && block.text.trim().length > 0)
      .map((block) => block.text.trim());
    if (texts.length > 0) return texts.join("\n\n");
  }
  return undefined;
}

const SYNTHETIC_QUESTION_RUN_ID_RE = /^question-(.+)-\d{10,}$/u;

/** 从旧版紧急待拍板回调合成的 `question-<taskId>-<ts>` 中提取原始 `taskId`。 */
export function extractSyntheticQuestionTaskId(runId?: string): string | undefined {
  const trimmedId = runId?.trim();
  if (!trimmedId) return undefined;
  const match = SYNTHETIC_QUESTION_RUN_ID_RE.exec(trimmedId);
  const extracted = match?.[1]?.trim();
  return extracted || undefined;
}

/**
 * 解析总控 `task_followup` / `task_result` / 拍板答复定位的历史运行记录：
 * 1) 优先按 `runId` 精确匹配；
 * 2) `runId` 未命中（例如旧会话里的合成 `question-<taskId>-<ts>`、或前轮已被裁剪/替换的 runId）时，
 *    自动回退到显式 `taskId`（或从合成 `question-<taskId>-<ts>` 提取出的 `taskId`）查找最近一条有效记录；
 * 3) 均未指定目标时，仅在 `fallbackLatest: true` 时回退到最新记录（`task_result` 允许，`task_followup` 禁止误续跑无关任务）。
 */
export function resolvePersonalTargetRun<T extends Pick<AutomationRunRecord, "id" | "taskId" | "status">>(
  runs: readonly T[],
  input: { runId?: string; taskId?: string; fallbackLatest?: boolean; excludeSkipped?: boolean }
): T | undefined {
  const runId = input.runId?.trim();
  const explicitTaskId = input.taskId?.trim();
  const excludeSkipped = input.excludeSkipped !== false;
  const usable = (run: T): boolean => !excludeSkipped || run.status !== "skipped";
  if (runId) {
    const exact = runs.find((run) => run.id === runId && usable(run));
    if (exact) return exact;
  }
  const targetTaskId = explicitTaskId || extractSyntheticQuestionTaskId(runId);
  if (targetTaskId) {
    const byTask = runs.find((run) => run.taskId === targetTaskId && usable(run));
    if (byTask) return byTask;
  }
  if (input.fallbackLatest && !runId && !targetTaskId) {
    return runs.find(usable) ?? runs[0];
  }
  return undefined;
}
