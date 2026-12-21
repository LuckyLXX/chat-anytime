import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AutomationCompletionPolicy, AutomationDeliverableFile, AutomationReviewState, AutomationRunRecord, PersonalWorkerOutcome } from "../shared/protocol.js";

/**
 * 自动化运行历史持久化：全角色共用一份 append-only 事件流
 * `<agentDir>/pidesktop-automation/runs.jsonl`（与任务文件同目录；
 * `readAllAutomations` 只读 `*.json`，不受影响）。运行历史是全局事件流，
 * 不按角色分文件，与「跨角色调度、全角色聚合展示」的既有口径一致。
 * 容量：全局保留最近 {@link MAX_RUNS} 条，追加后超限即整表重写（tmp+rename，
 * 低频事件可接受读-过滤-写）。
 */

export const MAX_RUNS = 200;

/** 运行历史文件路径（全局共用一份）。 */
export function automationRunsPath(agentDir: string): string {
  return join(agentDir, "pidesktop-automation", "runs.jsonl");
}

function normalizeDeliverableFiles(raw: unknown): AutomationDeliverableFile[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const files: AutomationDeliverableFile[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.path !== "string" || !entry.path.trim()) continue;
    const status = entry.status === "added" || entry.status === "modified" || entry.status === "deleted" || entry.status === "renamed"
      ? entry.status
      : "modified";
    const added = typeof entry.added === "number" && Number.isFinite(entry.added) && entry.added >= 0 ? Math.round(entry.added) : undefined;
    const removed = typeof entry.removed === "number" && Number.isFinite(entry.removed) && entry.removed >= 0 ? Math.round(entry.removed) : undefined;
    files.push({
      path: entry.path.trim(),
      status,
      ...(added !== undefined ? { added } : {}),
      ...(removed !== undefined ? { removed } : {}),
      ...(entry.featured === true ? { featured: true } : {})
    });
    if (files.length >= 20) break;
  }
  return files.length > 0 ? files : undefined;
}

function normalizeDeclaredDeliverables(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const items: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(clean.slice(0, 300));
    if (items.length >= 8) break;
  }
  return items.length > 0 ? items : undefined;
}

function normalizeReviewState(raw: unknown): AutomationReviewState | undefined {
  if (raw === "pending" || raw === "approved" || raw === "reworked") return raw;
  return undefined;
}

function normalizeCompletionPolicy(raw: unknown): AutomationCompletionPolicy | undefined {
  if (raw === "review" || raw === "briefing" || raw === "silent") return raw;
  return undefined;
}

function normalizeWorkerOutcome(raw: unknown): PersonalWorkerOutcome | undefined {
  if (raw === "ready" || raw === "partial" || raw === "blocked" || raw === "dropped" || raw === "handback") return raw;
  return undefined;
}

function normalizeQuestionOptions(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options = raw
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 80))
    .slice(0, 4);
  return options.length > 0 ? options : undefined;
}

/**
 * 归一化一条运行记录：校验必填字段（id/taskId/taskName/agentId/agentName/
 * sessionId/startedAt/durationMs/status/trigger），非法即 undefined（调用方丢弃）。
 * 可选字段（modelId/preview/error/reviewState/changedFiles 等）仅在合法时携带。
 */
export function normalizeAutomationRun(raw: unknown): AutomationRunRecord | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const run = raw as Record<string, unknown>;
  const str = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
  if (!str(run.id) || !str(run.taskId) || !str(run.taskName) || !str(run.agentId) || !str(run.agentName)) return undefined;
  if (typeof run.startedAt !== "number" || !Number.isFinite(run.startedAt)) return undefined;
  if (typeof run.durationMs !== "number" || !Number.isFinite(run.durationMs)) return undefined;
  if (run.status !== "ok" && run.status !== "error" && run.status !== "aborted" && run.status !== "skipped" && run.status !== "delivered") return undefined;
  // sessionId 对 skipped 放宽（跳过没有会话），普通运行仍必填——放宽时不能过头，
  // 因此测试同时钉住「skipped 无会话通过」与「ok 无会话仍被丢弃」两条。
  if (run.status !== "skipped" && !str(run.sessionId)) return undefined;
  if (run.trigger !== "cron" && run.trigger !== "manual" && run.trigger !== "dispatch") return undefined;
  const reviewState = normalizeReviewState(run.reviewState);
  const completionPolicy = normalizeCompletionPolicy(run.completionPolicy);
  const changedFiles = normalizeDeliverableFiles(run.changedFiles);
  const deliverables = normalizeDeclaredDeliverables(run.deliverables);
  const workerOutcome = normalizeWorkerOutcome(run.workerOutcome);
  const questionOptions = normalizeQuestionOptions(run.questionOptions);
  return {
    id: run.id,
    taskId: run.taskId,
    taskName: run.taskName,
    agentId: run.agentId,
    agentName: run.agentName,
    ...(str(run.sessionId) ? { sessionId: run.sessionId } : {}),
    startedAt: run.startedAt,
    durationMs: run.durationMs,
    status: run.status,
    trigger: run.trigger,
    ...(run.deliveryMode === "session" || run.deliveryMode === "background" ? { deliveryMode: run.deliveryMode } : {}),
    ...(str(run.skipReason) ? { skipReason: run.skipReason } : {}),
    ...(str(run.workspace) ? { workspace: run.workspace } : {}),
    ...(str(run.modelId) ? { modelId: run.modelId } : {}),
    ...(str(run.skillName) ? { skillName: run.skillName } : {}),
    ...(run.teamMode === true ? { teamMode: true } : {}),
    ...(typeof run.attempt === "number" && Number.isFinite(run.attempt) && run.attempt > 1 ? { attempt: Math.round(run.attempt) } : {}),
    ...(run.timedOut === true ? { timedOut: true } : {}),
    ...(run.silentNoChange === true ? { silentNoChange: true } : {}),
    ...(reviewState ? { reviewState } : {}),
    ...(completionPolicy ? { completionPolicy } : {}),
    ...(run.reportedToPersonal === true ? { reportedToPersonal: true } : {}),
    ...(typeof run.reviewedAt === "number" && Number.isFinite(run.reviewedAt) && run.reviewedAt > 0 ? { reviewedAt: Math.round(run.reviewedAt) } : {}),
    ...(typeof run.round === "number" && Number.isFinite(run.round) && run.round > 1 ? { round: Math.round(run.round) } : {}),
    ...(str(run.feedback) ? { feedback: run.feedback.trim() } : {}),
    ...(changedFiles ? { changedFiles } : {}),
    ...(deliverables ? { deliverables } : {}),
    ...(workerOutcome ? { workerOutcome } : {}),
    ...(str(run.humanQuestion) ? { humanQuestion: run.humanQuestion.trim() } : {}),
    ...(questionOptions ? { questionOptions } : {}),
    ...(str(run.handbackReason) ? { handbackReason: run.handbackReason.trim() } : {}),
    ...(run.interrupted === true ? { interrupted: true } : {}),
    ...(str(run.worktreePath) ? { worktreePath: run.worktreePath.trim() } : {}),
    ...(str(run.worktreeBranch) ? { worktreeBranch: run.worktreeBranch.trim() } : {}),
    ...(str(run.preview) ? { preview: run.preview } : {}),
    ...(str(run.error) ? { error: run.error } : {})
  };
}

/** 读取全部运行记录；逐行解析，坏行跳过，按 startedAt 倒序。缺失/损坏文件返回空数组。 */
export function readAutomationRuns(agentDir: string): AutomationRunRecord[] {
  let content: string;
  try {
    content = readFileSync(automationRunsPath(agentDir), "utf8");
  } catch {
    return [];
  }
  const runs: AutomationRunRecord[] = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const normalized = normalizeAutomationRun(JSON.parse(trimmed) as unknown);
      if (normalized) runs.push(normalized);
    } catch {
      // 坏行跳过
    }
  }
  runs.sort((left, right) => right.startedAt - left.startedAt);
  return runs;
}

/**
 * 追加一条运行记录；追加后若超 {@link MAX_RUNS} 条则重写文件保留最新
 * MAX_RUNS 条（tmp+rename 原子写）。返回全量最新列表（按 startedAt 倒序）。
 */
export function appendAutomationRun(agentDir: string, record: AutomationRunRecord): AutomationRunRecord[] {
  const file = automationRunsPath(agentDir);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    return [record];
  }
  const lines = content.split("\n").filter((line) => line.trim() !== "");
  if (lines.length <= MAX_RUNS) return readAutomationRuns(agentDir);
  // 超限裁剪：读-过滤-写（低频事件，可接受）。
  const runs: AutomationRunRecord[] = [];
  for (const line of lines) {
    try {
      const normalized = normalizeAutomationRun(JSON.parse(line) as unknown);
      if (normalized) runs.push(normalized);
    } catch {
      // 坏行随裁剪一并丢弃
    }
  }
  const keep = runs.sort((left, right) => right.startedAt - left.startedAt).slice(0, MAX_RUNS);
  const tempPath = `${file}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${keep.map((run) => JSON.stringify(run)).join("\n")}\n`, "utf8");
  renameSync(tempPath, file);
  return keep;
}

/**
 * 原地更新某条运行记录的验收状态 / 审阅时间 / 反馈并原子写回（tmp+rename）。
 * 找不到该 runId 时不做写入，返回现有有序列表。
 */
export function updateAutomationRun(
  agentDir: string,
  runId: string,
  patch: Partial<Pick<AutomationRunRecord, "reviewState" | "reviewedAt" | "feedback">>
): AutomationRunRecord[] {
  return updateAutomationRunsBatch(agentDir, [runId], patch);
}

/**
 * 批量原地更新多条运行记录的验收状态 / 审阅时间 / 反馈并单次原子写回（tmp+rename）。
 * 用于「一键全部归档 / 标已读 / 忽略异常」以及新简报覆盖旧期未读态，避免 N 次重写整文件。
 */
export function updateAutomationRunsBatch(
  agentDir: string,
  runIds: readonly string[],
  patch: Partial<Pick<AutomationRunRecord, "reviewState" | "reviewedAt" | "feedback">>
): AutomationRunRecord[] {
  const runs = readAutomationRuns(agentDir);
  if (runIds.length === 0) return runs;
  const targetSet = new Set(runIds);
  let changed = false;
  const updated = runs.map((run) => {
    if (!targetSet.has(run.id)) return run;
    changed = true;
    const next: AutomationRunRecord = {
      ...run,
      ...(patch.reviewState ? { reviewState: patch.reviewState } : {}),
      ...(typeof patch.reviewedAt === "number" && Number.isFinite(patch.reviewedAt) ? { reviewedAt: Math.round(patch.reviewedAt) } : {}),
      ...(patch.feedback !== undefined ? (patch.feedback.trim() ? { feedback: patch.feedback.trim() } : { feedback: undefined }) : {})
    };
    if (next.feedback === undefined) delete next.feedback;
    return next;
  });
  if (!changed) return runs;
  const file = automationRunsPath(agentDir);
  mkdirSync(dirname(file), { recursive: true });
  const tempPath = `${file}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${updated.map((run) => JSON.stringify(run)).join("\n")}\n`, "utf8");
  renameSync(tempPath, file);
  return updated;
}

/**
 * 判断重启前登记的「活跃派发任务」是否已在 `runs.jsonl` 中落盘终态记录
 * （防止超时收口与进程重启竞态导致同一运行写入两条 error）。
 */
export function isInterruptedDispatchAlreadyRecorded(
  runs: readonly Pick<AutomationRunRecord, "taskId" | "sessionId" | "startedAt">[],
  item: { taskId: string; sessionId?: string; startedAt: number }
): boolean {
  return runs.some((run) =>
    run.taskId === item.taskId
    && (
      (Boolean(item.sessionId) && run.sessionId === item.sessionId)
      || Math.abs(run.startedAt - item.startedAt) < 120_000
    )
  );
}