import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { AccessMode, AgentProfile, AutomationCompletionPolicy, AutomationConfig, AutomationReplyTarget, AutomationSchedule, AutomationTask } from "../shared/protocol.js";
import { DEFAULT_AUTOMATION_CONFIG, normalizeAutomationConfig } from "../shared/automation.js";
import { isValidCron } from "../shared/automation-cron.js";

/**
 * 自动化定时任务持久化：按 Agent 划分，原子写（tmp+rename，同 todo/plan 风格）
 * 于 `<agentDir>/pidesktop-automation/<agentId>.json`；工作台全局运行策略存于
 * 同目录 `config.json`（`readAllAutomations` 显式跳过）。
 */

const ACCESS_MODES: readonly AccessMode[] = ["read-only", "ask", "workspace", "full"];
const CONFIG_FILE_NAME = "config.json";

/** 任务文件路径（按 Agent 划分）。 */
export function automationPathFor(agentDir: string, agentId: string): string {
  return join(agentDir, "pidesktop-automation", `${agentId}.json`);
}

/** 全局运行策略文件路径。 */
export function automationConfigPath(agentDir: string): string {
  return join(agentDir, "pidesktop-automation", CONFIG_FILE_NAME);
}

/** 读取全局运行策略；缺省或损坏回落默认值。 */
export function readAutomationConfig(agentDir: string): AutomationConfig {
  try {
    const parsed = JSON.parse(readFileSync(automationConfigPath(agentDir), "utf8")) as unknown;
    return normalizeAutomationConfig(parsed);
  } catch {
    return { ...DEFAULT_AUTOMATION_CONFIG };
  }
}

/** 原子写入全局运行策略（tmp+rename），返回归一化后的结果。 */
export function writeAutomationConfig(agentDir: string, patch: Partial<AutomationConfig>): AutomationConfig {
  const current = readAutomationConfig(agentDir);
  const next = normalizeAutomationConfig({ ...current, ...patch });
  const filePath = automationConfigPath(agentDir);
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
  return next;
}

/**
 * 归一化一条任务：校验/净化字段。非法即返回 undefined（调用方丢弃）。
 * 缺省 id 用随机 UUID；enabled 缺省 true；accessMode 缺省 "full"（无人值守）。
 * model 必须是 `{provider,id}` 形状；cron 必须合法。
 *
 * 兼容 v1 数据：`schedule` 没有 `kind` 时按 cron 处理；一次性任务必须带
 * `scheduledAt`（after 缺失时用 createdAt + afterSeconds 补齐），非法整条丢弃。
 */
export function normalizeAutomation(raw: unknown): AutomationTask | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const task = raw as Record<string, unknown>;
  if (typeof task.name !== "string" || !task.name.trim()) return undefined;
  if (typeof task.prompt !== "string" || !task.prompt.trim()) return undefined;

  const createdAt = typeof task.createdAt === "number" && Number.isFinite(task.createdAt) ? task.createdAt : Date.now();
  const schedule = task.schedule as Record<string, unknown> | undefined;
  const rawKind = typeof schedule?.kind === "string" ? schedule.kind : "cron";
  let normalizedSchedule: AutomationSchedule;

  if (rawKind === "cron") {
    const cron = typeof schedule?.cron === "string" ? schedule.cron.trim() : "";
    if (!isValidCron(cron)) return undefined;
    // 校验时区：非法 IANA 名会让 cronMatches 抛 RangeError 而被调度器跳过（任务静默永不触发）。
    // 这里用 Intl 试构造校验，非法则回退为跟随系统（留空）。
    const rawTimezone = typeof schedule?.timezone === "string" && schedule.timezone.trim() ? schedule.timezone.trim() : undefined;
    let timezone = rawTimezone;
    if (rawTimezone) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: rawTimezone });
      } catch {
        timezone = undefined;
      }
    }
    normalizedSchedule = { kind: "cron", cron, ...(timezone ? { timezone } : {}) };
  } else if (rawKind === "after") {
    const afterSeconds = typeof schedule?.afterSeconds === "number" ? schedule.afterSeconds : Number.NaN;
    if (!Number.isSafeInteger(afterSeconds) || afterSeconds <= 0) return undefined;
    const rawScheduledAt = typeof schedule?.scheduledAt === "number" && Number.isFinite(schedule.scheduledAt)
      ? schedule.scheduledAt
      : createdAt + afterSeconds * 1_000;
    if (!Number.isFinite(rawScheduledAt) || rawScheduledAt <= 0) return undefined;
    normalizedSchedule = { kind: "after", afterSeconds, scheduledAt: Math.round(rawScheduledAt) };
  } else if (rawKind === "at") {
    const rawScheduledAt = typeof schedule?.scheduledAt === "number" && Number.isFinite(schedule.scheduledAt) ? schedule.scheduledAt : Number.NaN;
    if (!Number.isFinite(rawScheduledAt) || rawScheduledAt <= 0) return undefined;
    normalizedSchedule = { kind: "at", scheduledAt: Math.round(rawScheduledAt) };
  } else {
    return undefined;
  }

  const accessMode = ACCESS_MODES.includes(task.accessMode as AccessMode) ? (task.accessMode as AccessMode) : "full";
  const agentId = typeof task.agentId === "string" && task.agentId.trim() ? task.agentId.trim() : "default";

  let model: AutomationTask["model"];
  const rawModel = task.model as Record<string, unknown> | undefined;
  if (rawModel && typeof rawModel.provider === "string" && typeof rawModel.id === "string" && rawModel.provider.trim() && rawModel.id.trim()) {
    model = { provider: rawModel.provider.trim(), id: rawModel.id.trim() };
  }

  const id = typeof task.id === "string" && task.id.trim() ? task.id.trim() : randomUUID();
  const workspace = typeof task.workspace === "string" && task.workspace.trim() ? task.workspace.trim() : undefined;
  const workspaceIssue = typeof task.workspaceIssue === "string" && task.workspaceIssue.trim() ? task.workspaceIssue.trim() : undefined;
  const sessionId = typeof task.sessionId === "string" && task.sessionId.trim() ? task.sessionId.trim() : undefined;
  const sessionPath = typeof task.sessionPath === "string" && task.sessionPath.trim() && isAbsolute(task.sessionPath.trim()) ? task.sessionPath.trim() : undefined;
  const sessionTitle = typeof task.sessionTitle === "string" && task.sessionTitle.trim() ? task.sessionTitle.trim() : undefined;
  const completedAt = typeof task.completedAt === "number" && Number.isFinite(task.completedAt) && task.completedAt > 0 ? task.completedAt : undefined;
  // 已完成的一次性任务强制停用：即使旧数据里 enabled 仍是 true，也不该重启后再触发一次。
  const enabled = normalizedSchedule.kind !== "cron" && completedAt ? false : task.enabled !== false;
  const kind = task.kind === "dispatch" ? "dispatch" : task.kind === "schedule" ? "schedule" : undefined;
  const teamMode = task.teamMode === true ? true : undefined;
  const timeoutMinutes = typeof task.timeoutMinutes === "number" && Number.isFinite(task.timeoutMinutes) && task.timeoutMinutes >= 0
    ? Math.min(1_440, Math.round(task.timeoutMinutes))
    : undefined;
  const maxRetries = typeof task.maxRetries === "number" && Number.isFinite(task.maxRetries) && task.maxRetries > 0
    ? Math.min(3, Math.round(task.maxRetries))
    : undefined;
  const sessionPolicy = task.sessionPolicy === "daily" ? "daily" : task.sessionPolicy === "new" ? "new" : undefined;
  const misfirePolicy = task.misfirePolicy === "catchup" ? "catchup" : task.misfirePolicy === "skip" ? "skip" : undefined;
  const completionPolicy: AutomationCompletionPolicy | undefined =
    task.completionPolicy === "review" || task.completionPolicy === "briefing" || task.completionPolicy === "silent"
      ? task.completionPolicy
      : undefined;
  const reportToPersonal = task.reportToPersonal === true ? true : undefined;
  const silentWhenNoChange = task.silentWhenNoChange === true ? true : undefined;
  const worktreeIsolation = task.worktreeIsolation === true ? true : undefined;
  let gitTarget: AutomationTask["gitTarget"];
  if (task.gitTarget && typeof task.gitTarget === "object") {
    const rawGit = task.gitTarget as Record<string, unknown>;
    const targetSha = typeof rawGit.targetSha === "string" ? rawGit.targetSha.trim() : "";
    if (targetSha) {
      const remote = typeof rawGit.remote === "string" && rawGit.remote.trim() ? rawGit.remote.trim() : undefined;
      const ref = typeof rawGit.ref === "string" && rawGit.ref.trim() ? rawGit.ref.trim() : undefined;
      const baseSha = typeof rawGit.baseSha === "string" && rawGit.baseSha.trim() ? rawGit.baseSha.trim() : undefined;
      gitTarget = {
        ...(remote ? { remote } : {}),
        ...(ref ? { ref } : {}),
        targetSha,
        ...(baseSha ? { baseSha } : {}),
        ...(rawGit.cleanupOnFinish === false ? { cleanupOnFinish: false } : { cleanupOnFinish: true })
      };
    }
  }
  let replyTo: AutomationReplyTarget | undefined;
  if (task.replyTo && typeof task.replyTo === "object") {
    const rawReply = task.replyTo as Record<string, unknown>;
    const replySessionId = typeof rawReply.sessionId === "string" && rawReply.sessionId.trim() ? rawReply.sessionId.trim() : undefined;
    if (replySessionId) {
      const replySessionPath = typeof rawReply.sessionPath === "string" && rawReply.sessionPath.trim() && isAbsolute(rawReply.sessionPath.trim())
        ? rawReply.sessionPath.trim()
        : undefined;
      const replyAgentId = typeof rawReply.agentId === "string" && rawReply.agentId.trim() ? rawReply.agentId.trim() : undefined;
      const replyImSessionKey = typeof rawReply.imSessionKey === "string" && rawReply.imSessionKey.trim() ? rawReply.imSessionKey.trim() : undefined;
      const replyBatchId = typeof rawReply.batchId === "string" && rawReply.batchId.trim() ? rawReply.batchId.trim() : undefined;
      const rawDirect = rawReply.directAgent && typeof rawReply.directAgent === "object"
        ? rawReply.directAgent as Record<string, unknown>
        : undefined;
      const directAgentId = rawDirect && typeof rawDirect.id === "string" && rawDirect.id.trim() ? rawDirect.id.trim() : undefined;
      const directAgentName = rawDirect && typeof rawDirect.name === "string" && rawDirect.name.trim() ? rawDirect.name.trim() : undefined;
      replyTo = {
        sessionId: replySessionId,
        ...(replySessionPath ? { sessionPath: replySessionPath } : {}),
        ...(replyAgentId ? { agentId: replyAgentId } : {}),
        ...(replyImSessionKey ? { imSessionKey: replyImSessionKey } : {}),
        ...(rawReply.source === "personal" ? { source: "personal" as const } : {}),
        ...(replyBatchId ? { batchId: replyBatchId } : {}),
        ...(directAgentId && directAgentName ? { directAgent: { id: directAgentId, name: directAgentName } } : {})
      };
    }
  }

  return {
    id,
    name: task.name.trim(),
    ...(kind ? { kind } : {}),
    schedule: normalizedSchedule,
    prompt: task.prompt.trim(),
    agentId,
    ...(sessionId ? { sessionId } : {}),
    ...(sessionPath ? { sessionPath } : {}),
    ...(sessionTitle ? { sessionTitle } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(workspace ? { workspace } : {}),
    ...(workspaceIssue ? { workspaceIssue } : {}),
    ...(model ? { model } : {}),
    accessMode,
    ...(typeof task.skillName === "string" && task.skillName.trim() ? { skillName: task.skillName.trim() } : {}),
    ...(typeof task.subagentName === "string" && task.subagentName.trim() ? { subagentName: task.subagentName.trim() } : {}),
    ...(teamMode ? { teamMode } : {}),
    ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(sessionPolicy ? { sessionPolicy } : {}),
    ...(misfirePolicy ? { misfirePolicy } : {}),
    ...(completionPolicy ? { completionPolicy } : {}),
    ...(reportToPersonal ? { reportToPersonal } : {}),
    ...(silentWhenNoChange ? { silentWhenNoChange } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(worktreeIsolation ? { worktreeIsolation } : {}),
    ...(gitTarget ? { gitTarget } : {}),
    enabled,
    createdAt,
    ...(task.lastRun && typeof task.lastRun === "object"
      ? {
          lastRun: ((): AutomationTask["lastRun"] => {
            const run = task.lastRun as Record<string, unknown>;
            if (typeof run.sessionId !== "string" || !run.sessionId) return undefined;
            const startedAt = typeof run.startedAt === "number" && Number.isFinite(run.startedAt) ? run.startedAt : Date.now();
            const status = run.status === "error" ? "error" : run.status === "aborted" ? "aborted" : run.status === "delivered" ? "delivered" : "ok";
            return {
              sessionId: run.sessionId,
              startedAt,
              status,
              ...(typeof run.preview === "string" && run.preview ? { preview: run.preview } : {}),
              ...(typeof run.error === "string" && run.error ? { error: run.error } : {})
            };
          })()
        }
      : {})
  };
}

/** 读取任务列表；缺省/损坏返回空数组。 */
export function readAutomation(filePath: string): AutomationTask[] {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    const rawTasks = parsed && typeof parsed === "object" ? (parsed as { tasks?: unknown[] }).tasks : undefined;
    if (!Array.isArray(rawTasks)) return [];
    return rawTasks.map(normalizeAutomation).filter((task): task is AutomationTask => Boolean(task));
  } catch {
    return [];
  }
}

/** 原子写入任务列表（tmp+rename）。 */
export function writeAutomation(filePath: string, tasks: readonly AutomationTask[]): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify({ tasks }, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}

/**
 * 聚合读取全部角色的任务：遍历 `pidesktop-automation/*.json` 合并（容错跳过
 * 缺失/损坏文件）。排序稳定：按 agentId 分组相邻（同名任务混杂时易对齐），
 * 组内按 createdAt 升序。设置页与对话侧工具据此看到全角色任务。
 */
export function readAllAutomations(agentDir: string): AutomationTask[] {
  let files: string[];
  try {
    files = readdirSync(join(agentDir, "pidesktop-automation")).filter((name) => name.endsWith(".json") && name !== CONFIG_FILE_NAME);
  } catch {
    return [];
  }
  const tasks: AutomationTask[] = [];
  for (const name of files) tasks.push(...readAutomation(join(agentDir, "pidesktop-automation", name)));
  tasks.sort((a, b) => a.agentId.localeCompare(b.agentId) || a.createdAt - b.createdAt);
  return tasks;
}

/** 保存（按 id 覆盖或追加）。任务必须在 normalize 后传入。返回最新列表。 */
export function upsertAutomation(filePath: string, task: AutomationTask): AutomationTask[] {
  const tasks = readAutomation(filePath);
  const index = tasks.findIndex((candidate) => candidate.id === task.id);
  const next = index >= 0 ? tasks.map((candidate) => (candidate.id === task.id ? task : candidate)) : [...tasks, task];
  writeAutomation(filePath, next);
  return next;
}

/** 删除任务；返回最新列表（不存在时原样返回）。 */
export function deleteAutomation(filePath: string, id: string): AutomationTask[] {
  const tasks = readAutomation(filePath);
  const next = tasks.filter((candidate) => candidate.id !== id);
  if (next.length !== tasks.length) writeAutomation(filePath, next);
  return next;
}

/** 切换任务启用状态；返回最新列表。 */
export function toggleAutomation(filePath: string, id: string, enabled: boolean): AutomationTask[] {
  const tasks = readAutomation(filePath);
  const next = tasks.map((candidate) => (candidate.id === id ? { ...candidate, enabled } : candidate));
  writeAutomation(filePath, next);
  return next;
}

/**
 * 解析任务归属的角色档案（跨角色调度执行用）：id 命中且未归档才算有效；
 * 归档/未知角色返回 undefined（调用方跳过执行——归档即停用其全部定时任务）。
 */
export function resolveAutomationAgent(agents: readonly AgentProfile[], agentId: string): AgentProfile | undefined {
  return agents.find((agent) => agent.id === agentId && !agent.archived);
}

/** 更新某任务的近一次运行信息；返回最新列表。 */
export interface RecordAutomationRunOptions {
  /** 一次性任务成功投递/执行后置为完成（enabled=false + completedAt）。 */
  completeOneShot?: boolean;
  /** 完成时间；缺省 Date.now()。 */
  completedAt?: number;
}

export function recordAutomationRun(
  filePath: string,
  id: string,
  run: AutomationTask["lastRun"],
  options: RecordAutomationRunOptions = {}
): AutomationTask[] {
  const tasks = readAutomation(filePath);
  const completedAt = options.completedAt ?? Date.now();
  const next = tasks.map((candidate) => {
    if (candidate.id !== id) return candidate;
    return {
      ...candidate,
      lastRun: run,
      ...(options.completeOneShot && candidate.schedule.kind !== "cron" ? { enabled: false, completedAt } : {})
    };
  });
  if (next.some((candidate) => candidate.id === id)) writeAutomation(filePath, next);
  return next;
}
