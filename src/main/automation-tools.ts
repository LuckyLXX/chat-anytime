// 自动化定时任务与工作台派发自定义工具（自建能力，utility 进程内，暴露给 Pi 会话）。
// 工具是「怎么落库/派单/查态」的载体，系统的 DSL 与参数在此统一；skill 是「怎么建」的指引。
// 工具执行直接读写存储与调度器（经回调），不重建会话、不依赖全局状态。

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type {
  AccessMode,
  AutomationDispatchInput,
  AutomationQueueState,
  AutomationReplyTarget,
  AutomationRunRecord,
  AutomationSchedule,
  AutomationTask
} from "../shared/protocol.js";
import { formatAutomationSchedule } from "../shared/automation.js";
import { isValidCron } from "../shared/automation-cron.js";
import { accessModeExceedsCeiling, normalizePersonalWorkspaceKey, PERSONAL_BUILTIN_AGENT_ID } from "../shared/personal.js";

const ACCESS_MODES: readonly AccessMode[] = ["read-only", "ask", "workspace", "full"];

export type AutomationTarget = "session" | "background";

/** 当前会话的快照：创建会话绑定任务时由 pi-runtime 注入。 */
export interface AutomationSessionInfo {
  id: string;
  path?: string;
  title?: string;
  workspace?: string;
}

export interface AutomationCreateInput {
  name: string;
  schedule: AutomationSchedule;
  prompt: string;
  target: AutomationTarget;
  agentId?: string;
  model?: { provider: string; id: string };
  workspace?: string;
  accessMode: AccessMode;
  skillName?: string;
  subagentName?: string;
  teamMode?: boolean;
  timeoutMinutes?: number;
  maxRetries?: number;
  sessionPolicy?: "new" | "daily";
  misfirePolicy?: "skip" | "catchup";
  silentWhenNoChange?: boolean;
}

export interface AutomationUpdateInput {
  name?: string;
  prompt?: string;
  schedule?: AutomationSchedule;
  target?: AutomationTarget;
  model?: { provider: string; id: string };
  accessMode?: AccessMode;
  skillName?: string;
  subagentName?: string;
  teamMode?: boolean;
  timeoutMinutes?: number;
  maxRetries?: number;
  sessionPolicy?: "new" | "daily";
  misfirePolicy?: "skip" | "catchup";
  silentWhenNoChange?: boolean;
  enabled?: boolean;
}

export interface AutomationToolContext {
  /** 当前会话信息（创建/改绑 target:"session" 时写进任务）。 */
  getSession: () => AutomationSessionInfo;
  /** 归一化并插入/覆盖一条任务，返回最新列表与落库后的任务。 */
  addTask: (input: AutomationCreateInput) => { task: AutomationTask; tasks: AutomationTask[] };
  /** 按 id 更新任务；返回 undefined 表示任务不存在。 */
  updateTask?: (id: string, patch: AutomationUpdateInput) => { task: AutomationTask; tasks: AutomationTask[] } | undefined;
  /** 全角色任务列表。 */
  listTasks: () => AutomationTask[];
  removeTask: (id: string) => AutomationTask[];
  setTaskEnabled: (id: string, enabled: boolean) => AutomationTask[];
  /** 手动运行一次（经调度器入队或直接执行）。 */
  runTaskNow: (id: string) => Promise<{ ok: boolean; message?: string }>;
  /** 立即或延时派发一条一次性后台工作台任务（跨角色/跨工作区）。 */
  dispatchTask?: (input: AutomationDispatchInput) => { task: AutomationTask; queue: AutomationQueueState; proposed?: { id: string; mode: "observe" | "off" } };
  /** 查询当前调度器活跃与排队状态。 */
  getQueueState?: () => AutomationQueueState;
  /** 查询近期运行记录（可按 taskId 筛选）。 */
  listRuns?: (taskId?: string, limit?: number) => AutomationRunRecord[];
  /** 是否允许创建/改绑「会话内投递（target="session"）」任务（默认 true；无人值守后台 Worker 传 false，防提前结案与脱管续跑）。 */
  allowSessionTarget?: boolean;
  /** 禁止 target="session" 时的错误说明（缺省使用通用说明）。 */
  disallowSessionTargetReason?: string;
  /** 校验模型是否已配置可用（命中返回 true）；缺省恒 true（不校验）。 */
  modelAvailable?: (provider: string, id: string) => boolean;
  /** 派发后台任务缺省访问权限（普通工作台默认 full；Personal 模式默认 workspace + 审批回传）。 */
  defaultDispatchAccessMode?: () => AccessMode;
  /** 派发后台任务自动附带的回传目标（Personal 主线会话绑定）。 */
  dispatchReplyTo?: () => AutomationReplyTarget | undefined;
  /**
   * Personal 总控模式派单硬护栏：
   * - 禁止缺省 workspace 或落到 personal-home；
   * - 禁止省略 agentId 或派给内置总控自己；
   * - 若配置了 allowedAgentIds 白名单，拒绝白名单外的助手；
   * - 权限上限硬约束：目标工作区命中路由专属权限或全局默认权限即作为上限，只能降权（如 read-only）、禁止模型参数提权；
   * - 可选继承命中路由的 Git Worktree 隔离标记。
   */
  personalDispatchGuard?: () => {
    homeDir: string;
    personalAgentId: string;
    allowedAgentIds?: string[];
    routeAccessModeFor?: (workspace: string) => AccessMode | undefined;
    routeWorktreeFor?: (workspace: string) => boolean | undefined;
  };
}

function parseExplicitAccessMode(raw: unknown): AccessMode | undefined {
  return ACCESS_MODES.includes(raw as AccessMode) ? (raw as AccessMode) : undefined;
}

/** 校验 Personal 模式下的工作区、助手白名单与权限上限（`task_dispatch`、后台 `automation_create` 与 `@助手` 确定性直呼共用）。 */
export function enforcePersonalBackgroundGuard(
  raw: Record<string, unknown>,
  guard: NonNullable<ReturnType<NonNullable<AutomationToolContext["personalDispatchGuard"]>>>,
  defaultCeiling: AccessMode
): { ceilingMode: AccessMode; worktreeIsolation?: boolean } {
  const explicitWorkspace = trimmedString(raw.workspace);
  if (!explicitWorkspace) {
    throw new Error("个人总控派单必须明确指定目标工作区 workspace（不能留空或落到 personal-home）。请先调用 roster_list 查看项目路由表与已知工作区，或向用户确认目标项目路径。");
  }
  const homeKey = normalizePersonalWorkspaceKey(guard.homeDir);
  const wsKey = normalizePersonalWorkspaceKey(explicitWorkspace);
  if (wsKey === homeKey || wsKey.startsWith(`${homeKey}/`)) {
    throw new Error("禁止把后台任务派发到 personal-home 目录。请先调用 roster_list 选择真实的业务工作区路径，或向用户确认目标项目目录。");
  }
  const explicitAgentId = trimmedString(raw.agentId);
  if (!explicitAgentId) {
    throw new Error("个人总控派单必须明确指定执行助手 agentId（不能省略或回落到总控自身）。请先调用 roster_list 选择合适的专业助手。");
  }
  if (explicitAgentId === PERSONAL_BUILTIN_AGENT_ID) {
    throw new Error(`不能将后台任务派给个人总控自身（${PERSONAL_BUILTIN_AGENT_ID} 无本地执行工具）。请先调用 roster_list 选择专业助手。`);
  }
  if (guard.allowedAgentIds && guard.allowedAgentIds.length > 0 && !guard.allowedAgentIds.includes(explicitAgentId)) {
    throw new Error(`助手「${explicitAgentId}」不在当前个人总控允许调度的助手范围内（允许：${guard.allowedAgentIds.join(", ")}）。请先调用 roster_list 选择范围内助手或在「设置 → 个人总控」调整白名单。`);
  }
  const ceilingMode = guard.routeAccessModeFor?.(explicitWorkspace) ?? defaultCeiling;
  const requestedMode = parseExplicitAccessMode(raw.accessMode);
  if (requestedMode && accessModeExceedsCeiling(requestedMode, ceilingMode)) {
    throw new Error(`权限越界：目标工作区允许上限为 ${ceilingMode}，禁止以 ${requestedMode} 派发（总控只允许在上限内降权，如需提权请由用户在「设置 → 个人总控」调整上限）。`);
  }
  const worktreeIsolation = guard.routeWorktreeFor?.(explicitWorkspace) === true ? true : undefined;
  return { ceilingMode, worktreeIsolation };
}

function normalizeAccessMode(raw: unknown, fallback: AccessMode = "full"): AccessMode {
  return ACCESS_MODES.includes(raw as AccessMode) ? (raw as AccessMode) : fallback;
}

function trimmedString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

function parseModel(raw: unknown): { provider: string; id: string } | undefined {
  const value = raw as Record<string, unknown> | undefined;
  if (!value || typeof value.provider !== "string" || typeof value.id !== "string") return undefined;
  const provider = value.provider.trim();
  const id = value.id.trim();
  return provider && id ? { provider, id } : undefined;
}

function parseOptionalTimeout(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1_440) {
    throw new Error("timeoutMinutes 必须在 0 到 1440 分钟之间（0 表示不限时）");
  }
  return Math.round(raw);
}

function parseOptionalRetries(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 3) {
    throw new Error("maxRetries 必须在 0 到 3 之间");
  }
  return Math.round(raw);
}

function parseSessionPolicy(raw: unknown): "new" | "daily" | undefined {
  if (raw === undefined) return undefined;
  if (raw !== "new" && raw !== "daily") throw new Error("sessionPolicy 只能是 new 或 daily");
  return raw;
}

function parseMisfirePolicy(raw: unknown): "skip" | "catchup" | undefined {
  if (raw === undefined) return undefined;
  if (raw !== "skip" && raw !== "catchup") throw new Error("misfirePolicy 只能是 skip 或 catchup");
  return raw;
}

/** 校验 IANA 时区；非法直接拒绝，避免任务静默永不触发。 */
function validateTimezone(raw: unknown): string | undefined {
  const timezone = trimmedString(raw);
  if (!timezone) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new Error(`时区非法：${JSON.stringify(timezone)}（需 IANA 名称，如 Asia/Shanghai）`);
  }
  return timezone;
}

/**
 * 从工具参数里解析「恰好一个」调度选择器。
 */
export function validateScheduleInput(raw: unknown): AutomationSchedule {
  const input = (raw ?? {}) as Record<string, unknown>;
  const cron = trimmedString(input.cron);
  const at = trimmedString(input.at);
  const afterSeconds = typeof input.after_seconds === "number" ? input.after_seconds : undefined;
  const provided = Number(cron.length > 0) + Number(at.length > 0) + Number(afterSeconds !== undefined);
  if (provided !== 1) {
    throw new Error("必须且只能提供 cron、after_seconds、at 三个调度参数之一");
  }

  if (cron) {
    if (!isValidCron(cron)) throw new Error(`cron 表达式非法：${JSON.stringify(cron)}（需 分 时 日 月 周 5 字段，如 "0 9 * * 1-5"）`);
    const timezone = validateTimezone(input.timezone);
    return { kind: "cron", cron, ...(timezone ? { timezone } : {}) };
  }

  if (afterSeconds !== undefined) {
    if (!Number.isSafeInteger(afterSeconds) || afterSeconds <= 0) {
      throw new Error("after_seconds 必须是正安全整数（秒；5 分钟 = 300）");
    }
    return { kind: "after", afterSeconds, scheduledAt: Date.now() + afterSeconds * 1_000 };
  }

  const scheduledAt = Date.parse(at);
  if (!Number.isFinite(scheduledAt)) {
    throw new Error(`at 不是可解析的时间：${JSON.stringify(at)}（推荐带时区偏移的 ISO 8601，如 2026-10-21T15:30:00+08:00）`);
  }
  if (scheduledAt <= Date.now()) throw new Error("at 必须是未来的时间");
  return { kind: "at", scheduledAt };
}

export function validateCreateInput(raw: unknown, defaultAccessMode: AccessMode = "full"): AutomationCreateInput {
  const input = (raw ?? {}) as Record<string, unknown>;
  const name = trimmedString(input.name);
  const prompt = trimmedString(input.prompt);
  if (!name) throw new Error("任务名称不能为空");
  if (!prompt) throw new Error("任务提示词不能为空");

  if (input.target !== undefined && input.target !== "session" && input.target !== "background") {
    throw new Error("target 只能是 session 或 background");
  }
  const target: AutomationTarget = input.target === "background" ? "background" : "session";
  const timeoutMinutes = parseOptionalTimeout(input.timeoutMinutes);
  const maxRetries = parseOptionalRetries(input.maxRetries);
  const sessionPolicy = parseSessionPolicy(input.sessionPolicy);
  const misfirePolicy = parseMisfirePolicy(input.misfirePolicy);
  return {
    name,
    schedule: validateScheduleInput(input),
    prompt,
    target,
    ...(trimmedString(input.agentId) ? { agentId: trimmedString(input.agentId) } : {}),
    ...(parseModel(input.model) ? { model: parseModel(input.model) } : {}),
    ...(trimmedString(input.workspace) ? { workspace: trimmedString(input.workspace) } : {}),
    accessMode: normalizeAccessMode(input.accessMode, defaultAccessMode),
    ...(trimmedString(input.skillName) ? { skillName: trimmedString(input.skillName) } : {}),
    ...(trimmedString(input.subagentName) ? { subagentName: trimmedString(input.subagentName) } : {}),
    ...(input.teamMode === true ? { teamMode: true } : {}),
    ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(sessionPolicy ? { sessionPolicy } : {}),
    ...(misfirePolicy ? { misfirePolicy } : {}),
    ...(input.silentWhenNoChange === true ? { silentWhenNoChange: true } : {})
  };
}

export function validateUpdateInput(raw: unknown): AutomationUpdateInput {
  const input = (raw ?? {}) as Record<string, unknown>;
  const patch: AutomationUpdateInput = {};
  if (input.name !== undefined) {
    const name = trimmedString(input.name);
    if (!name) throw new Error("任务名称不能为空");
    patch.name = name;
  }
  if (input.prompt !== undefined) {
    const prompt = trimmedString(input.prompt);
    if (!prompt) throw new Error("任务提示词不能为空");
    patch.prompt = prompt;
  }
  if (input.cron !== undefined || input.after_seconds !== undefined || input.at !== undefined) {
    patch.schedule = validateScheduleInput(input);
  }
  if (input.target !== undefined) {
    if (input.target !== "session" && input.target !== "background") throw new Error("target 只能是 session 或 background");
    patch.target = input.target;
  }
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") throw new Error("enabled 必须是布尔值");
    patch.enabled = input.enabled;
  }
  if (input.model !== undefined) {
    const model = parseModel(input.model);
    if (!model) throw new Error("model 必须是 { provider, id } 形状");
    patch.model = model;
  }
  if (input.accessMode !== undefined) patch.accessMode = normalizeAccessMode(input.accessMode);
  if (input.skillName !== undefined) patch.skillName = trimmedString(input.skillName);
  if (input.subagentName !== undefined) patch.subagentName = trimmedString(input.subagentName);
  if (input.teamMode !== undefined) patch.teamMode = Boolean(input.teamMode);
  if (input.timeoutMinutes !== undefined) patch.timeoutMinutes = parseOptionalTimeout(input.timeoutMinutes);
  if (input.maxRetries !== undefined) patch.maxRetries = parseOptionalRetries(input.maxRetries);
  if (input.sessionPolicy !== undefined) patch.sessionPolicy = parseSessionPolicy(input.sessionPolicy);
  if (input.misfirePolicy !== undefined) patch.misfirePolicy = parseMisfirePolicy(input.misfirePolicy);
  if (input.silentWhenNoChange !== undefined) patch.silentWhenNoChange = Boolean(input.silentWhenNoChange);
  return patch;
}

export function validateDispatchInput(raw: unknown, fallbackWorkspace?: string, defaultAccessMode: AccessMode = "full"): AutomationDispatchInput {
  const input = (raw ?? {}) as Record<string, unknown>;
  const name = trimmedString(input.name);
  const prompt = trimmedString(input.prompt);
  if (!name) throw new Error("任务名称不能为空");
  if (!prompt) throw new Error("任务提示词不能为空");
  const workspace = trimmedString(input.workspace) || fallbackWorkspace?.trim() || "";
  if (!workspace) throw new Error("派发后台任务需要有效的工作区路径");
  const delaySeconds = input.delay_seconds === undefined
    ? undefined
    : typeof input.delay_seconds === "number" && Number.isSafeInteger(input.delay_seconds) && input.delay_seconds >= 0
      ? input.delay_seconds
      : (() => { throw new Error("delay_seconds 必须是非负整数（秒）"); })();
  const timeoutMinutes = parseOptionalTimeout(input.timeoutMinutes);
  const maxRetries = parseOptionalRetries(input.maxRetries);
  const rawRoutingNote = trimmedString(input.routing_note ?? input.routingNote);
  if (rawRoutingNote.length > 160) {
    throw new Error("routing_note 过长（最多 160 字）：只写简短路由背景或显式约束，不要替后台助手写实现方案。");
  }
  const proactive = input.proactive === true ? true : undefined;
  const rawGitTarget = input.gitTarget && typeof input.gitTarget === "object" && !Array.isArray(input.gitTarget)
    ? (input.gitTarget as Record<string, unknown>)
    : undefined;
  const targetSha = trimmedString(rawGitTarget?.targetSha);
  const gitTarget = targetSha
    ? {
        ...(trimmedString(rawGitTarget?.remote) ? { remote: trimmedString(rawGitTarget?.remote) } : {}),
        ...(trimmedString(rawGitTarget?.ref) ? { ref: trimmedString(rawGitTarget?.ref) } : {}),
        targetSha,
        ...(trimmedString(rawGitTarget?.baseSha) ? { baseSha: trimmedString(rawGitTarget?.baseSha) } : {}),
        ...(rawGitTarget?.cleanupOnFinish === false ? { cleanupOnFinish: false } : { cleanupOnFinish: true })
      }
    : undefined;
  const rawAttachments = Array.isArray(input.attachments)
    ? input.attachments.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
    : undefined;
  return {
    name,
    prompt,
    workspace,
    ...(trimmedString(input.agentId) ? { agentId: trimmedString(input.agentId) } : {}),
    ...(parseModel(input.model) ? { model: parseModel(input.model) } : {}),
    accessMode: normalizeAccessMode(input.accessMode, defaultAccessMode),
    ...(trimmedString(input.skillName) ? { skillName: trimmedString(input.skillName) } : {}),
    ...(trimmedString(input.subagentName) ? { subagentName: trimmedString(input.subagentName) } : {}),
    ...(input.teamMode === true ? { teamMode: true } : {}),
    ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(delaySeconds && delaySeconds > 0 ? { delaySeconds } : {}),
    ...(rawRoutingNote ? { routingNote: rawRoutingNote } : {}),
    ...(proactive ? { proactive } : {}),
    ...(gitTarget ? { gitTarget } : {}),
    ...(rawAttachments && rawAttachments.length > 0 ? { attachments: rawAttachments } : {})
  };
}

/** 建一条任务摘要（供模型回显，简短）。 */
function taskSummary(task: AutomationTask): string {
  const schedule = formatAutomationSchedule(task.schedule);
  const target = task.sessionId ? ` · 会话 ${task.sessionTitle ?? task.sessionId}` : " · 后台会话";
  const state = task.completedAt ? " · 已完成" : task.enabled ? "" : " · 已暂停";
  const extras = [
    task.skillName ? `技能:${task.skillName}` : "",
    task.teamMode ? "团队" : "",
    task.sessionPolicy === "daily" ? "按日复用" : ""
  ].filter(Boolean);
  return `#${task.id} ${task.name}（${schedule}${state}${target}${task.model ? ` · ${task.model.id}` : ""}${extras.length ? ` · ${extras.join("/")}` : ""}）`;
}

function createResultText(task: AutomationTask, tasks: readonly AutomationTask[]): string {
  const delivery = task.sessionId ? "到期会作为提醒消息投递回当前会话。" : "到期会在后台会话执行。";
  return `已创建定时任务：${taskSummary(task)}。${delivery}当前共有 ${tasks.length} 条。`;
}

/** Build the automation & dispatch customTools. */
export function buildAutomationTools(ctx: AutomationToolContext): ToolDefinition[] {
  return [
    defineTool({
      name: "automation_create",
      label: "创建定时任务",
      description: [
        "创建定时任务。提供且只提供一种调度：cron（5 字段：分 时 日 月 周，如 \"0 9 * * 1-5\"）、after_seconds（相对延时一次性，5 分钟 = 300）、at（绝对时间，ISO 8601）。",
        "target 缺省 session：绑定当前会话，到期自动唤起原对话继续处理（适合用户定时提醒、后台长任务/构建/等待状态延时复查，无需死等 sleep）；target=background 在独立后台会话执行。",
        "可选绑定 skillName（自动按技能规范执行）、subagentName、teamMode（后台开启团队协作）、sessionPolicy（new/daily 按日复用）、timeoutMinutes、maxRetries、misfirePolicy（skip/catchup）。"
      ].join(""),
      promptSnippet: "automation_create: 创建定时任务或延时唤起当前会话（支持 after_seconds / at / cron，默认投递回原对话）",
      parameters: Type.Object({
        name: Type.String({ description: "任务名称" }),
        prompt: Type.String({ description: "触发后让 Agent 做什么" }),
        cron: Type.Optional(Type.String({ description: "cron 5 字段：分 时 日 月 周（周期任务）" })),
        after_seconds: Type.Optional(Type.Number({ description: "相对延时秒数（一次性任务；5 分钟 = 300）。与 cron/at 三选一" })),
        at: Type.Optional(Type.String({ description: "绝对时间（一次性任务；ISO 8601）。与 cron/after_seconds 三选一" })),
        target: Type.Optional(Type.String({ description: "session（默认，投递回当前会话）| background（后台会话）" })),
        agentId: Type.Optional(Type.String({ description: "可选执行角色 id；缺省归属当前角色" })),
        timezone: Type.Optional(Type.String({ description: "cron 的 IANA 时区名；缺省跟随系统" })),
        model: Type.Optional(Type.Object({ provider: Type.String(), id: Type.String() }, { description: "执行所用模型；缺省用该 Agent 默认模型" })),
        workspace: Type.Optional(Type.String({ description: "后台任务执行使用的工作区（完整绝对路径）；缺省用当前会话工作区" })),
        accessMode: Type.Optional(Type.String({ description: "read-only | ask | workspace | full（无人值守建议 full）" })),
        skillName: Type.Optional(Type.String({ description: "可选绑定技能名（触发时按技能规范展开）" })),
        subagentName: Type.Optional(Type.String({ description: "可选绑定子智能体名（沿用其角色指令与默认模型）" })),
        teamMode: Type.Optional(Type.Boolean({ description: "后台执行时是否启用团队模式（默认 false）" })),
        timeoutMinutes: Type.Optional(Type.Number({ description: "单次超时分钟数（0=不限时；缺省继承全局默认）" })),
        maxRetries: Type.Optional(Type.Number({ description: "失败自动重试次数（0–3，默认 0）" })),
        sessionPolicy: Type.Optional(Type.String({ description: "new（每次新建，默认）| daily（同任务当日复用会话）" })),
        misfirePolicy: Type.Optional(Type.String({ description: "skip（错过跳过，默认）| catchup（4 小时内开机补跑；日报/巡检/值守类每日定时任务推荐传 catchup）" })),
        silentWhenNoChange: Type.Optional(Type.Boolean({ description: "值守/巡检类任务无增量变更时自动静默归档（不标未读、不唤醒总控）" }))
      }),
      execute: async (_id, params) => {
        const raw = (params ?? {}) as Record<string, unknown>;
        const guard = ctx.personalDispatchGuard?.();
        let defaultAccessMode: AccessMode = "full";
        if (guard && raw.target === "background") {
          const baseCeiling = ctx.defaultDispatchAccessMode ? ctx.defaultDispatchAccessMode() : "workspace";
          defaultAccessMode = enforcePersonalBackgroundGuard(raw, guard, baseCeiling).ceilingMode;
        }
        const input = validateCreateInput(params, defaultAccessMode);
        if (input.target === "session" && ctx.allowSessionTarget === false) {
          throw new Error(
            ctx.disallowSessionTargetReason
            ?? "后台执行会话不支持创建「会话内投递（target=\"session\"）」任务（当前工单回合结束后会立刻结算并释放锁）。如需独立后台定时任务，请显式传 target=\"background\"。"
          );
        }
        const { model: requestedModel, ...rest } = input;
        const model = requestedModel && ctx.modelAvailable && !ctx.modelAvailable(requestedModel.provider, requestedModel.id) ? undefined : requestedModel;
        const { task, tasks } = ctx.addTask({ ...rest, ...(model ? { model } : {}) });
        return {
          content: [{ type: "text" as const, text: createResultText(task, tasks) }],
          details: { id: task.id, name: task.name, schedule: task.schedule, sessionId: task.sessionId, count: tasks.length }
        };
      }
    }),
    defineTool({
      name: "automation_list",
      label: "列出定时与派发任务",
      description: "列出全角色的全部定时任务与派发任务（名称/调度/状态/绑定技能与团队模式）。",
      promptSnippet: "automation_list: 列出定时与派发任务",
      parameters: Type.Object({}),
      execute: async () => {
        const tasks = ctx.listTasks();
        if (tasks.length === 0) {
          return { content: [{ type: "text" as const, text: "当前没有定时或派发任务。" }], details: { count: 0 } };
        }
        const lines = tasks.map(taskSummary);
        return { content: [{ type: "text" as const, text: `当前 ${tasks.length} 条任务：\n${lines.join("\n")}` }], details: { count: tasks.length } };
      }
    }),
    defineTool({
      name: "automation_update",
      label: "修改定时任务",
      description: "按 id 修改任务：名称、提示词、调度、target、技能、团队模式、超时/重试、会话策略或启停状态。不传的字段保持原值。",
      promptSnippet: "automation_update: 修改定时任务",
      parameters: Type.Object({
        id: Type.String({ description: "任务 id" }),
        name: Type.Optional(Type.String()),
        prompt: Type.Optional(Type.String()),
        cron: Type.Optional(Type.String()),
        after_seconds: Type.Optional(Type.Number()),
        at: Type.Optional(Type.String()),
        target: Type.Optional(Type.String({ description: "session | background" })),
        enabled: Type.Optional(Type.Boolean()),
        model: Type.Optional(Type.Object({ provider: Type.String(), id: Type.String() })),
        accessMode: Type.Optional(Type.String({ description: "read-only | ask | workspace | full" })),
        skillName: Type.Optional(Type.String()),
        subagentName: Type.Optional(Type.String()),
        teamMode: Type.Optional(Type.Boolean()),
        timeoutMinutes: Type.Optional(Type.Number()),
        maxRetries: Type.Optional(Type.Number()),
        sessionPolicy: Type.Optional(Type.String({ description: "new | daily" })),
        misfirePolicy: Type.Optional(Type.String({ description: "skip | catchup" })),
        silentWhenNoChange: Type.Optional(Type.Boolean({ description: "无变更时静默归档" }))
      }),
      execute: async (_id, params) => {
        const id = trimmedString((params as { id?: unknown })?.id);
        if (!id) throw new Error("任务 id 不能为空");
        if (!ctx.updateTask) throw new Error("当前会话不支持修改定时任务");
        const patch = validateUpdateInput(params);
        if (patch.target === "session" && ctx.allowSessionTarget === false) {
          throw new Error(
            ctx.disallowSessionTargetReason
            ?? "后台执行会话不支持将任务改绑为「会话内投递（target=\"session\"）」。"
          );
        }
        const guard = ctx.personalDispatchGuard?.();
        if (guard && patch.accessMode) {
          const existing = ctx.listTasks().find((item) => item.id === id);
          const baseCeiling = ctx.defaultDispatchAccessMode ? ctx.defaultDispatchAccessMode() : "workspace";
          const ceiling = existing?.workspace ? (guard.routeAccessModeFor?.(existing.workspace) ?? baseCeiling) : baseCeiling;
          if (accessModeExceedsCeiling(patch.accessMode, ceiling)) {
            throw new Error(`权限越界：当前任务权限上限为 ${ceiling}，禁止提权至 ${patch.accessMode}。`);
          }
        }
        const result = ctx.updateTask(id, patch);
        if (!result) throw new Error(`未找到任务 ${id}`);
        return {
          content: [{ type: "text" as const, text: `已更新定时任务：${taskSummary(result.task)}。` }],
          details: { id: result.task.id, schedule: result.task.schedule, sessionId: result.task.sessionId, count: result.tasks.length }
        };
      }
    }),
    defineTool({
      name: "automation_delete",
      label: "删除定时任务",
      description: "按 id 删除一条定时或派发任务。",
      promptSnippet: "automation_delete: 删除定时任务",
      parameters: Type.Object({ id: Type.String({ description: "任务 id" }) }),
      execute: async (_id, params) => {
        const id = String((params as { id?: unknown })?.id ?? "").trim();
        if (!id) throw new Error("任务 id 不能为空");
        const tasks = ctx.removeTask(id);
        return { content: [{ type: "text" as const, text: `已删除任务 ${id}。剩余 ${tasks.length} 条。` }], details: { count: tasks.length } };
      }
    }),
    defineTool({
      name: "automation_toggle",
      label: "启停定时任务",
      description: "启用/暂停一条定时任务（暂停后不再自动触发；一次性任务完成后编辑改期才会重新启用）。",
      promptSnippet: "automation_toggle: 启停定时任务",
      parameters: Type.Object({ id: Type.String(), enabled: Type.Boolean() }),
      execute: async (_id, params) => {
        const id = String((params as { id?: unknown })?.id ?? "").trim();
        const enabled = Boolean((params as { enabled?: unknown })?.enabled);
        if (!id) throw new Error("任务 id 不能为空");
        const tasks = ctx.setTaskEnabled(id, enabled);
        const found = tasks.some((task) => task.id === id);
        return { content: [{ type: "text" as const, text: found ? `已${enabled ? "启用" : "暂停"}任务 ${id}。` : `未找到任务 ${id}。` }], details: { found, count: tasks.length } };
      }
    }),
    defineTool({
      name: "automation_run",
      label: "运行定时任务",
      description: "立即入队运行一条已有任务（受并发上限与工作区互斥锁保护），用于验证或手动触发。",
      promptSnippet: "automation_run: 立即入队运行已有任务",
      parameters: Type.Object({ id: Type.String() }),
      execute: async (_id, params) => {
        const id = String((params as { id?: unknown })?.id ?? "").trim();
        if (!id) throw new Error("任务 id 不能为空");
        const result = await ctx.runTaskNow(id);
        if (!result.ok) throw new Error(result.message || `任务 ${id} 运行失败`);
        return { content: [{ type: "text" as const, text: result.message || `已将任务 ${id} 加入执行队列。` }], details: { id } };
      }
    }),
    defineTool({
      name: "task_dispatch",
      label: "派发后台任务",
      description: "向智能体工作台派发一条独立的一次性后台任务（立即或延时执行，不阻塞当前对话）。可指定工作区、执行角色、模型、技能、子智能体与团队模式；可用 task_status 跟踪进度与结果。",
      promptSnippet: "task_dispatch: 向工作台派发独立后台任务（支持跨角色/工作区/团队模式）",
      parameters: Type.Object({
        name: Type.String({ description: "任务名称（简短清晰）" }),
        prompt: Type.String({ description: "原样保留用户原始诉求与显式约束（勿由总控脑补实现方案或验收清单）" }),
        workspace: Type.Optional(Type.String({ description: "目标工作区绝对路径；缺省使用当前会话工作区" })),
        agentId: Type.Optional(Type.String({ description: "目标执行角色 id；缺省使用当前角色" })),
        model: Type.Optional(Type.Object({ provider: Type.String(), id: Type.String() }, { description: "可选模型覆盖" })),
        accessMode: Type.Optional(Type.String({ description: "可选：read-only | ask | workspace | full；默认留空直接继承路由/全局上限（read-only 会拦截 SSH/命令/浏览器，需用 SSH 或命令时勿传 read-only）" })),
        routing_note: Type.Optional(Type.String({ description: "可选路由背景/约束（≤160字，不写实现方案）" })),
        proactive: Type.Optional(Type.Boolean({ description: "是否为主动建议派单（观察模式下会先转建议卡待人工确认）" })),
        skillName: Type.Optional(Type.String({ description: "可选绑定技能名" })),
        subagentName: Type.Optional(Type.String({ description: "可选绑定子智能体名" })),
        teamMode: Type.Optional(Type.Boolean({ description: "是否启用团队模式（默认 false）" })),
        timeoutMinutes: Type.Optional(Type.Number({ description: "超时分钟数（0=不限时）" })),
        maxRetries: Type.Optional(Type.Number({ description: "失败自动重试次数（0–3）" })),
        delay_seconds: Type.Optional(Type.Number({ description: "延时派发秒数；缺省或 0 表示立刻入队执行" })),
        attachments: Type.Optional(Type.Array(Type.String(), { description: "可选：随单同步到目标工作区的附件路径列表（如 .pidesktop/attachments/xxx.png）" })),
        gitTarget: Type.Optional(Type.Object({
          remote: Type.Optional(Type.String()),
          ref: Type.Optional(Type.String()),
          targetSha: Type.String(),
          baseSha: Type.Optional(Type.String()),
          cleanupOnFinish: Type.Optional(Type.Boolean())
        }, { description: "可选远端 Git 快照（自动 fetch 并建独立只读 Worktree，适用于代码 Review）" }))
      }),
      execute: async (_id, params) => {
        if (!ctx.dispatchTask) throw new Error("当前会话不支持派发后台任务");
        const raw = (params ?? {}) as Record<string, unknown>;
        const guard = ctx.personalDispatchGuard?.();
        let defaultMode = ctx.defaultDispatchAccessMode ? ctx.defaultDispatchAccessMode() : "full";
        let fallbackWorkspace = ctx.getSession().workspace;
        let worktreeIsolation: boolean | undefined;
        if (guard) {
          const checked = enforcePersonalBackgroundGuard(raw, guard, defaultMode);
          defaultMode = checked.ceilingMode;
          worktreeIsolation = checked.worktreeIsolation;
          fallbackWorkspace = undefined;
        }
        const input = validateDispatchInput(params, fallbackWorkspace, defaultMode);
        const { model: requestedModel, ...rest } = input;
        const model = requestedModel && ctx.modelAvailable && !ctx.modelAvailable(requestedModel.provider, requestedModel.id) ? undefined : requestedModel;
        const replyTo = ctx.dispatchReplyTo?.();
        const sourceWorkspace = ctx.getSession().workspace;
        const { task, queue, proposed } = ctx.dispatchTask({
          ...rest,
          ...(model ? { model } : {}),
          ...(worktreeIsolation ? { worktreeIsolation: true } : {}),
          ...(replyTo ? { replyTo } : {}),
          ...(sourceWorkspace ? { sourceWorkspace } : {})
        });
        if (proposed) {
          const text = proposed.mode === "off"
            ? `当前主动派单模式为 off，已忽略主动任务「${task.name}」。`
            : `当前处于观察模式（observe），已将主动任务「${task.name}」登记为拟派单建议卡（#${proposed.id}），等待用户在抽屉一键批准后执行。`;
          return {
            content: [{ type: "text" as const, text }],
            details: {
              id: proposed.id,
              name: task.name,
              active: queue.active.length,
              queued: queue.queued.length,
              proposed: proposed.mode as "observe" | "off" | undefined
            }
          };
        }
        const inActive = queue.active.some((item) => item.taskId === task.id);
        const queuedEntry = queue.queued.find((item) => item.taskId === task.id);
        const stateText = input.delaySeconds
          ? `将在 ${input.delaySeconds} 秒后自动触发`
          : inActive
            ? "已开始在后台执行"
            : queuedEntry
              ? `已入队等待（${queuedEntry.waitingFor}）`
              : "已提交到工作台";
        return {
          content: [{ type: "text" as const, text: `已派发后台任务 #${task.id}「${task.name}」：${stateText}（当前活跃 ${queue.active.length}，排队 ${queue.queued.length}）。` }],
          details: {
            id: task.id,
            name: task.name,
            active: queue.active.length,
            queued: queue.queued.length,
            proposed: undefined as "observe" | "off" | undefined
          }
        };
      }
    }),
    defineTool({
      name: "task_status",
      label: "查看工作台任务状态",
      description: "查看工作台当前正在运行的任务、排队队列与最近运行结果摘要（可按 taskId 过滤）。",
      promptSnippet: "task_status: 查询工作台活跃队列与任务运行结果",
      parameters: Type.Object({
        taskId: Type.Optional(Type.String({ description: "可选：只查看指定任务 id 的状态与近期运行" })),
        limit: Type.Optional(Type.Number({ description: "返回最近运行条数（默认 5，最多 20）" }))
      }),
      execute: async (_id, params) => {
        const input = (params ?? {}) as { taskId?: unknown; limit?: unknown };
        const taskId = trimmedString(input.taskId) || undefined;
        const limit = typeof input.limit === "number" && Number.isFinite(input.limit) ? Math.min(20, Math.max(1, Math.round(input.limit))) : 5;
        const queue = ctx.getQueueState?.() ?? { active: [], queued: [] };
        const active = taskId ? queue.active.filter((item) => item.taskId === taskId) : queue.active;
        const queued = taskId ? queue.queued.filter((item) => item.taskId === taskId) : queue.queued;
        const runs = (ctx.listRuns?.(taskId, limit) ?? []).slice(0, limit);
        const lines: string[] = [];
        lines.push(`运行中（${active.length}）：${active.length === 0 ? "无" : active.map((item) => {
          const elapsed = Math.max(0, Math.round((Date.now() - item.startedAt) / 1000));
          const extras: string[] = [`${item.agentName}，已运行 ${elapsed}s`];
          if (item.todoProgress && item.todoProgress.total > 0) {
            const cur = item.todoProgress.current ? `：${item.todoProgress.current}` : "";
            extras.push(`进度 ${item.todoProgress.done}/${item.todoProgress.total}${cur}`);
          }
          if (item.activeTool) {
            const toolElapsed = Math.max(0, Math.round((Date.now() - item.activeTool.startedAt) / 1000));
            extras.push(`当前工具：${item.activeTool.name}${toolElapsed > 0 ? ` ${toolElapsed}s` : ""}`);
          }
          return `#${item.taskId} ${item.taskName}（${extras.join("｜")}）`;
        }).join("；")}`);
        lines.push(`排队中（${queued.length}）：${queued.length === 0 ? "无" : queued.map((item) => `#${item.taskId} ${item.taskName}（${item.waitingFor}）`).join("；")}`);
        if (runs.length > 0) {
          lines.push("近期运行：");
          for (const run of runs) {
            const detail = run.status === "error" ? (run.error ?? "失败") : run.status === "skipped" ? (run.skipReason ?? "跳过") : (run.preview ?? "完成");
            lines.push(`- #${run.taskId} ${run.taskName} [${run.status}] ${Math.round(run.durationMs / 1000)}s：${detail}`);
          }
        } else {
          lines.push("近期运行：无");
        }
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          details: { activeCount: active.length, queuedCount: queued.length, runCount: runs.length }
        };
      }
    })
  ];
}
