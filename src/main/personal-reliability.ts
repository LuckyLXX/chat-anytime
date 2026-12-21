import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AutomationReplyTarget,
  PersonalDispatchBatchSummary,
  PersonalObserveProposal,
  PersonalRuntimeStatus
} from "../shared/protocol.js";
import type { PersonalBatchCallbackInput, PersonalTaskCallbackInput } from "./runtime-personal.js";

/**
 * Personal 总控模式的持久化可靠性层（借鉴 dsh-superagent 的 Stored Work / Outbox / Restart Recovery）。
 *
 * 落盘位置：`<agentDir>/pidesktop-personal/runtime-state.json`（与 `pidesktop-automation/*.json` 完全隔离，
 * 不会干扰 `readAllAutomations`；全部使用 tmp+rename 原子写）。
 *
 * 解决四类工程可靠性缺口：
 * 1) `paused`：全局「暂停后台调度」开关跨重启保持；
 * 2) `activeDispatches`：记录运行中的派发任务，应用意外重启后识别为「中断待恢复」而非静默蒸发或盲目重跑；
 * 3) `reworkContexts`：持久化追问/打回续跑的 sessionId/round/feedback，不再因内存 Map 重启丢失；
 * 4) `callbackOutbox`：先落盘后投递 `[后台任务回报]`，瞬时失败指数退避重试，多次失败冒泡健康条供一键重发；
 * 5) `observeProposals`：持久化 `proactiveMode="observe"` 产出的拟派单建议卡。
 */

export interface PersistedActiveDispatch {
  taskId: string;
  taskName: string;
  agentId: string;
  agentName: string;
  workspace: string;
  sessionId?: string;
  startedAt: number;
  round?: number;
  worktreePath?: string;
  worktreeBranch?: string;
}

export interface PersistedReworkContext {
  reworkTaskId: string;
  sourceRunId: string;
  originalTaskId: string;
  sessionId?: string;
  feedback: string;
  round: number;
  createdAt: number;
}

export interface PersonalCallbackOutboxItem {
  id: string;
  /** 幂等去重键（同一次运行 + 同一问题只入队一次）。 */
  dedupeKey: string;
  replyTo: AutomationReplyTarget;
  payload: PersonalTaskCallbackInput;
  /** 可选批量汇聚载荷：存在时投递为批量/进度汇总消息，缺省按单条 payload 投递。 */
  batch?: PersonalBatchCallbackInput;
  attempts: number;
  nextRetryAt: number;
  createdAt: number;
  lastError?: string;
  status: "pending" | "failed";
}

/** 持久化多任务派发批次状态（防应用重启丢失已完成但尚未汇总的结果）。 */
export interface PersistedDispatchBatch {
  batchId: string;
  replyTo: AutomationReplyTarget;
  taskIds: string[];
  settledTaskIds: string[];
  succeeded: number;
  failed: number;
  aborted: number;
  /** 已结算但尚未向总控主线汇报的任务载荷。 */
  pendingPayloads: PersonalTaskCallbackInput[];
  createdAt: number;
  /** 首个进入 pendingPayloads 的时间戳（用于计算定时阶段播报窗口）。 */
  firstPendingAt?: number;
  /** 最近一次向总控主线汇报该批次的时间戳。 */
  lastReportedAt?: number;
}

export interface PersonalRuntimePersistedState {
  version: 1;
  paused: boolean;
  activeDispatches: Record<string, PersistedActiveDispatch>;
  reworkContexts: Record<string, PersistedReworkContext>;
  callbackOutbox: PersonalCallbackOutboxItem[];
  observeProposals: PersonalObserveProposal[];
  dispatchBatches: Record<string, PersistedDispatchBatch>;
}

export const CALLBACK_FAILURES_BEFORE_ALERT = 3;
export const CALLBACK_MAX_ATTEMPTS = 5;
export const MAX_OBSERVE_PROPOSALS = 30;
export const MAX_CALLBACK_OUTBOX = 50;
export const MAX_DISPATCH_BATCHES = 30;

const TRANSIENT_ERROR_RE = new RegExp(
  [
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "ENOTFOUND",
    "EPIPE",
    "UND_ERR",
    "socket hang up",
    "other side closed",
    "request timed out",
    "connect timeout",
    "connection error",
    "terminated",
    "fetch failed",
    "network error",
    "overloaded",
    "rate limit",
    "too many requests",
    "\\b(?:408|429|50[0-4])\\b"
  ].join("|"),
  "iu"
);

/**
 * 判断错误是否为瞬时网络/模型服务抖动（HTTP 408/429/5xx、断连、限流）：
 * 这类错误值得在原会话按指数退避自动重试，而确定性业务/配置错误不盲目重跑。
 */
export function isTransientAutomationError(error: unknown): boolean {
  const status = (error as { status?: unknown } | undefined)?.status;
  if (typeof status === "number" && (status === 408 || status === 429 || (status >= 500 && status <= 504))) {
    return true;
  }
  const text = error instanceof Error
    ? `${error.name} ${error.message} ${String((error as { code?: unknown }).code ?? "")}`
    : String(error ?? "");
  return TRANSIENT_ERROR_RE.test(text);
}

/** 回报 Outbox 退避延迟：5s → 15s → 45s → 135s → 180s（上限 3 分钟）。 */
export function callbackRetryBackoffMs(attempts: number): number {
  const step = Math.max(0, Math.min(3, Math.round(attempts) - 1));
  return Math.min(180_000, 5_000 * 3 ** step);
}

/** 瞬时任务重试退避延迟：第 1 次 5s，第 2 次 15s，第 3 次 30s。 */
export function transientTaskBackoffMs(attempt: number): number {
  if (attempt <= 1) return 5_000;
  if (attempt === 2) return 15_000;
  return 30_000;
}

export function personalRuntimeStatePath(agentDir: string): string {
  return join(agentDir, "pidesktop-personal", "runtime-state.json");
}

function emptyState(): PersonalRuntimePersistedState {
  return {
    version: 1,
    paused: false,
    activeDispatches: {},
    reworkContexts: {},
    callbackOutbox: [],
    observeProposals: [],
    dispatchBatches: {}
  };
}

function normalizeState(raw: unknown): PersonalRuntimePersistedState {
  if (!raw || typeof raw !== "object") return emptyState();
  const obj = raw as Record<string, unknown>;
  const paused = obj.paused === true;
  const activeDispatches: Record<string, PersistedActiveDispatch> = {};
  if (obj.activeDispatches && typeof obj.activeDispatches === "object") {
    for (const [key, value] of Object.entries(obj.activeDispatches as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const item = value as Record<string, unknown>;
      if (typeof item.taskId !== "string" || typeof item.taskName !== "string" || typeof item.agentId !== "string" || typeof item.workspace !== "string") continue;
      activeDispatches[key] = {
        taskId: item.taskId,
        taskName: item.taskName,
        agentId: item.agentId,
        agentName: typeof item.agentName === "string" && item.agentName ? item.agentName : item.agentId,
        workspace: item.workspace,
        ...(typeof item.sessionId === "string" && item.sessionId ? { sessionId: item.sessionId } : {}),
        startedAt: typeof item.startedAt === "number" && Number.isFinite(item.startedAt) ? item.startedAt : Date.now(),
        ...(typeof item.round === "number" && item.round > 1 ? { round: Math.round(item.round) } : {}),
        ...(typeof item.worktreePath === "string" && item.worktreePath ? { worktreePath: item.worktreePath } : {}),
        ...(typeof item.worktreeBranch === "string" && item.worktreeBranch ? { worktreeBranch: item.worktreeBranch } : {})
      };
    }
  }
  const reworkContexts: Record<string, PersistedReworkContext> = {};
  if (obj.reworkContexts && typeof obj.reworkContexts === "object") {
    for (const [key, value] of Object.entries(obj.reworkContexts as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const item = value as Record<string, unknown>;
      if (typeof item.reworkTaskId !== "string" || typeof item.sourceRunId !== "string" || typeof item.originalTaskId !== "string" || typeof item.feedback !== "string") continue;
      reworkContexts[key] = {
        reworkTaskId: item.reworkTaskId,
        sourceRunId: item.sourceRunId,
        originalTaskId: item.originalTaskId,
        ...(typeof item.sessionId === "string" && item.sessionId ? { sessionId: item.sessionId } : {}),
        feedback: item.feedback,
        round: typeof item.round === "number" && item.round >= 2 ? Math.round(item.round) : 2,
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now()
      };
    }
  }
  const callbackOutbox: PersonalCallbackOutboxItem[] = [];
  if (Array.isArray(obj.callbackOutbox)) {
    for (const entry of obj.callbackOutbox) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.id !== "string" || typeof item.dedupeKey !== "string" || !item.replyTo || !item.payload) continue;
      callbackOutbox.push({
        id: item.id,
        dedupeKey: item.dedupeKey,
        replyTo: item.replyTo as AutomationReplyTarget,
        payload: item.payload as PersonalTaskCallbackInput,
        ...(item.batch && typeof item.batch === "object" ? { batch: item.batch as PersonalBatchCallbackInput } : {}),
        attempts: typeof item.attempts === "number" && Number.isFinite(item.attempts) ? Math.max(0, Math.round(item.attempts)) : 0,
        nextRetryAt: typeof item.nextRetryAt === "number" && Number.isFinite(item.nextRetryAt) ? item.nextRetryAt : Date.now(),
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
        ...(typeof item.lastError === "string" && item.lastError ? { lastError: item.lastError } : {}),
        status: item.status === "failed" ? "failed" : "pending"
      });
      if (callbackOutbox.length >= MAX_CALLBACK_OUTBOX) break;
    }
  }
  const observeProposals: PersonalObserveProposal[] = [];
  if (Array.isArray(obj.observeProposals)) {
    for (const entry of obj.observeProposals) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      if (typeof item.id !== "string" || typeof item.name !== "string" || typeof item.prompt !== "string" || typeof item.workspace !== "string" || typeof item.agentId !== "string") continue;
      const accessMode = item.accessMode === "read-only" || item.accessMode === "ask" || item.accessMode === "workspace" || item.accessMode === "full"
        ? item.accessMode
        : "workspace";
      const rawGit = item.gitTarget && typeof item.gitTarget === "object" ? (item.gitTarget as Record<string, unknown>) : undefined;
      const gitTargetSha = typeof rawGit?.targetSha === "string" ? rawGit.targetSha.trim() : "";
      const gitTarget = gitTargetSha
        ? {
            ...(typeof rawGit?.remote === "string" && rawGit.remote.trim() ? { remote: rawGit.remote.trim() } : {}),
            ...(typeof rawGit?.ref === "string" && rawGit.ref.trim() ? { ref: rawGit.ref.trim() } : {}),
            targetSha: gitTargetSha,
            ...(typeof rawGit?.baseSha === "string" && rawGit.baseSha.trim() ? { baseSha: rawGit.baseSha.trim() } : {}),
            ...(rawGit?.cleanupOnFinish === false ? { cleanupOnFinish: false } : { cleanupOnFinish: true })
          }
        : undefined;
      observeProposals.push({
        id: item.id,
        name: item.name,
        prompt: item.prompt,
        workspace: item.workspace,
        agentId: item.agentId,
        ...(typeof item.agentName === "string" && item.agentName ? { agentName: item.agentName } : {}),
        accessMode,
        ...(typeof item.reason === "string" && item.reason ? { reason: item.reason } : {}),
        source: item.source === "cron" ? "cron" : item.source === "webhook" ? "webhook" : "proactive",
        ...(typeof item.sourceTaskId === "string" && item.sourceTaskId ? { sourceTaskId: item.sourceTaskId } : {}),
        ...(gitTarget ? { gitTarget } : {}),
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now()
      });
      if (observeProposals.length >= MAX_OBSERVE_PROPOSALS) break;
    }
  }
  const dispatchBatches: Record<string, PersistedDispatchBatch> = {};
  if (obj.dispatchBatches && typeof obj.dispatchBatches === "object") {
    const entries = Object.entries(obj.dispatchBatches as Record<string, unknown>).slice(-MAX_DISPATCH_BATCHES);
    for (const [key, value] of entries) {
      if (!value || typeof value !== "object") continue;
      const item = value as Record<string, unknown>;
      if (typeof item.batchId !== "string" || !item.batchId || !item.replyTo || typeof item.replyTo !== "object") continue;
      const taskIds = Array.isArray(item.taskIds)
        ? [...new Set(item.taskIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0))]
        : [];
      const settledTaskIds = Array.isArray(item.settledTaskIds)
        ? [...new Set(item.settledTaskIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0))]
        : [];
      const pendingPayloads = Array.isArray(item.pendingPayloads)
        ? item.pendingPayloads.filter((p): p is PersonalTaskCallbackInput => Boolean(p && typeof p === "object" && typeof (p as { runId?: unknown }).runId === "string"))
        : [];
      dispatchBatches[key] = {
        batchId: item.batchId,
        replyTo: item.replyTo as AutomationReplyTarget,
        taskIds,
        settledTaskIds,
        succeeded: typeof item.succeeded === "number" && Number.isFinite(item.succeeded) ? Math.max(0, Math.round(item.succeeded)) : 0,
        failed: typeof item.failed === "number" && Number.isFinite(item.failed) ? Math.max(0, Math.round(item.failed)) : 0,
        aborted: typeof item.aborted === "number" && Number.isFinite(item.aborted) ? Math.max(0, Math.round(item.aborted)) : 0,
        pendingPayloads,
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
        ...(typeof item.firstPendingAt === "number" && Number.isFinite(item.firstPendingAt) ? { firstPendingAt: item.firstPendingAt } : {}),
        ...(typeof item.lastReportedAt === "number" && Number.isFinite(item.lastReportedAt) ? { lastReportedAt: item.lastReportedAt } : {})
      };
    }
  }
  return { version: 1, paused, activeDispatches, reworkContexts, callbackOutbox, observeProposals, dispatchBatches };
}

export interface PersonalReliabilityStore {
  getState(): PersonalRuntimePersistedState;
  getStatus(): PersonalRuntimeStatus;
  setPaused(paused: boolean): PersonalRuntimeStatus;
  markActiveDispatch(entry: PersistedActiveDispatch): void;
  updateActiveDispatchSession(taskId: string, sessionId: string): void;
  clearActiveDispatch(taskId: string): void;
  /** 启动期调用一次：取出上次进程中断残留的运行中派发任务并清空登记表。 */
  drainInterruptedDispatches(): PersistedActiveDispatch[];
  saveReworkContext(entry: PersistedReworkContext): void;
  deleteReworkContext(reworkTaskId: string): void;
  listReworkContexts(): PersistedReworkContext[];
  enqueueCallback(replyTo: AutomationReplyTarget, payload: PersonalTaskCallbackInput, now?: number): PersonalCallbackOutboxItem;
  enqueueBatchCallback(replyTo: AutomationReplyTarget, batch: PersonalBatchCallbackInput, now?: number): PersonalCallbackOutboxItem;
  markCallbackDelivered(id: string): boolean;
  markCallbacksDelivered(ids: readonly string[]): number;
  markCallbackFailed(id: string, error: string, now?: number): PersonalCallbackOutboxItem | undefined;
  dueCallbacks(now?: number): PersonalCallbackOutboxItem[];
  resetFailedCallbacksForRetry(now?: number): number;
  addObserveProposal(proposal: Omit<PersonalObserveProposal, "id" | "createdAt"> & { id?: string; createdAt?: number }): PersonalObserveProposal;
  getObserveProposal(id: string): PersonalObserveProposal | undefined;
  removeObserveProposal(id: string): boolean;
  /** 登记一个属于某批次的派发任务（同轮连发自动归组）。 */
  registerBatchTask(batchId: string, taskId: string, replyTo: AutomationReplyTarget, now?: number): PersistedDispatchBatch;
  /** 记录批次中某任务已结算（含静默/中止），可选附带待汇聚汇报载荷。 */
  recordBatchTaskOutcome(
    batchId: string,
    taskId: string,
    outcome: { status: "ok" | "error" | "aborted"; payload?: PersonalTaskCallbackInput },
    now?: number
  ): PersistedDispatchBatch | undefined;
  getBatch(batchId: string): PersistedDispatchBatch | undefined;
  findBatchByTaskId(taskId: string): PersistedDispatchBatch | undefined;
  listBatches(): PersistedDispatchBatch[];
  /** 取出批次当前待汇报载荷并更新 lastReportedAt；若已全部结算且 removeIfSettled=true 则同步清理批次。 */
  takeBatchPending(
    batchId: string,
    options?: { now?: number; removeIfSettled?: boolean }
  ): { batch: PersistedDispatchBatch; payloads: PersonalTaskCallbackInput[]; isFinal: boolean } | undefined;
  removeBatch(batchId: string): boolean;
  /** 计算前端展示的活跃批次进度摘要（仅返回多任务或仍有待汇报项的批次）。 */
  buildBatchSummaries(queue: { activeTaskIds: ReadonlySet<string>; queuedTaskIds: ReadonlySet<string> }): PersonalDispatchBatchSummary[];
}

/** 构造 Personal 运行态可靠性存储（零全局单例，支持任意目录单测）。 */
export function createPersonalReliabilityStore(agentDir: string): PersonalReliabilityStore {
  const filePath = personalRuntimeStatePath(agentDir);
  let state = readFromDisk();

  function readFromDisk(): PersonalRuntimePersistedState {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      return normalizeState(parsed);
    } catch {
      return emptyState();
    }
  }

  function flush(): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    renameSync(tempPath, filePath);
  }

  function getStatus(): PersonalRuntimeStatus {
    const failedCallbackCount = state.callbackOutbox.filter(
      (item) => item.status === "failed" || item.attempts >= CALLBACK_FAILURES_BEFORE_ALERT
    ).length;
    return {
      paused: state.paused,
      failedCallbackCount,
      observeProposals: [...state.observeProposals]
    };
  }

  return {
    getState: () => state,
    getStatus,
    setPaused(paused: boolean): PersonalRuntimeStatus {
      if (state.paused !== paused) {
        state = { ...state, paused };
        flush();
      }
      return getStatus();
    },
    markActiveDispatch(entry: PersistedActiveDispatch): void {
      state = {
        ...state,
        activeDispatches: { ...state.activeDispatches, [entry.taskId]: entry }
      };
      flush();
    },
    updateActiveDispatchSession(taskId: string, sessionId: string): void {
      const current = state.activeDispatches[taskId];
      if (!current || current.sessionId === sessionId) return;
      state = {
        ...state,
        activeDispatches: { ...state.activeDispatches, [taskId]: { ...current, sessionId } }
      };
      flush();
    },
    clearActiveDispatch(taskId: string): void {
      if (!(taskId in state.activeDispatches)) return;
      const next = { ...state.activeDispatches };
      delete next[taskId];
      state = { ...state, activeDispatches: next };
      flush();
    },
    drainInterruptedDispatches(): PersistedActiveDispatch[] {
      const entries = Object.values(state.activeDispatches);
      if (entries.length === 0) return [];
      state = { ...state, activeDispatches: {} };
      flush();
      return entries.sort((a, b) => a.startedAt - b.startedAt);
    },
    saveReworkContext(entry: PersistedReworkContext): void {
      state = {
        ...state,
        reworkContexts: { ...state.reworkContexts, [entry.reworkTaskId]: entry }
      };
      flush();
    },
    deleteReworkContext(reworkTaskId: string): void {
      if (!(reworkTaskId in state.reworkContexts)) return;
      const next = { ...state.reworkContexts };
      delete next[reworkTaskId];
      state = { ...state, reworkContexts: next };
      flush();
    },
    listReworkContexts(): PersistedReworkContext[] {
      return Object.values(state.reworkContexts).sort((a, b) => a.createdAt - b.createdAt);
    },
    enqueueCallback(replyTo: AutomationReplyTarget, payload: PersonalTaskCallbackInput, now = Date.now()): PersonalCallbackOutboxItem {
      const dedupeKey = `${payload.runId}:${payload.workerOutcome ?? payload.status}:${payload.humanQuestion ?? ""}`;
      const existing = state.callbackOutbox.find((item) => item.dedupeKey === dedupeKey);
      if (existing) return existing;
      const created: PersonalCallbackOutboxItem = {
        id: randomUUID(),
        dedupeKey,
        replyTo,
        payload,
        attempts: 0,
        nextRetryAt: now,
        createdAt: now,
        status: "pending"
      };
      const trimmed = [...state.callbackOutbox, created].slice(-MAX_CALLBACK_OUTBOX);
      state = { ...state, callbackOutbox: trimmed };
      flush();
      return created;
    },
    enqueueBatchCallback(replyTo: AutomationReplyTarget, batch: PersonalBatchCallbackInput, now = Date.now()): PersonalCallbackOutboxItem {
      const representative = batch.items[0] ?? {
        runId: `batch-${batch.batchId ?? "adhoc"}-${now}`,
        taskId: batch.batchId ?? "batch",
        taskName: batch.kind === "progress" ? "阶段进度汇总" : "批量任务汇总",
        agentName: "多助手",
        workspace: "",
        status: batch.failed > 0 ? "error" : "ok",
        durationMs: 0
      };
      const itemKey = batch.items.map((item) => item.runId).sort().join(",");
      const dedupeKey = `batch:${batch.kind}:${batch.batchId ?? "adhoc"}:${itemKey || now}`;
      const existing = state.callbackOutbox.find((item) => item.dedupeKey === dedupeKey);
      if (existing) return existing;
      const created: PersonalCallbackOutboxItem = {
        id: randomUUID(),
        dedupeKey,
        replyTo,
        payload: representative,
        batch,
        attempts: 0,
        nextRetryAt: now,
        createdAt: now,
        status: "pending"
      };
      const trimmed = [...state.callbackOutbox, created].slice(-MAX_CALLBACK_OUTBOX);
      state = { ...state, callbackOutbox: trimmed };
      flush();
      return created;
    },
    markCallbackDelivered(id: string): boolean {
      const next = state.callbackOutbox.filter((item) => item.id !== id);
      if (next.length === state.callbackOutbox.length) return false;
      state = { ...state, callbackOutbox: next };
      flush();
      return true;
    },
    markCallbacksDelivered(ids: readonly string[]): number {
      if (ids.length === 0) return 0;
      const idSet = new Set(ids);
      const next = state.callbackOutbox.filter((item) => !idSet.has(item.id));
      const removed = state.callbackOutbox.length - next.length;
      if (removed > 0) {
        state = { ...state, callbackOutbox: next };
        flush();
      }
      return removed;
    },
    markCallbackFailed(id: string, error: string, now = Date.now()): PersonalCallbackOutboxItem | undefined {
      let updatedItem: PersonalCallbackOutboxItem | undefined;
      const next = state.callbackOutbox.map((item) => {
        if (item.id !== id) return item;
        const attempts = item.attempts + 1;
        const status: "pending" | "failed" = attempts >= CALLBACK_MAX_ATTEMPTS ? "failed" : "pending";
        updatedItem = {
          ...item,
          attempts,
          status,
          lastError: error.slice(0, 400),
          nextRetryAt: now + callbackRetryBackoffMs(attempts)
        };
        return updatedItem;
      });
      if (!updatedItem) return undefined;
      state = { ...state, callbackOutbox: next };
      flush();
      return updatedItem;
    },
    dueCallbacks(now = Date.now()): PersonalCallbackOutboxItem[] {
      return state.callbackOutbox.filter((item) => item.status === "pending" && item.nextRetryAt <= now);
    },
    resetFailedCallbacksForRetry(now = Date.now()): number {
      let count = 0;
      const next = state.callbackOutbox.map((item) => {
        if (item.status === "failed" || item.attempts > 0) {
          count += 1;
          return { ...item, status: "pending" as const, attempts: 0, nextRetryAt: now, lastError: undefined };
        }
        return item;
      });
      if (count > 0) {
        state = { ...state, callbackOutbox: next };
        flush();
      }
      return count;
    },
    addObserveProposal(input): PersonalObserveProposal {
      const proposal: PersonalObserveProposal = {
        id: input.id ?? randomUUID().slice(0, 12),
        name: input.name,
        prompt: input.prompt,
        workspace: input.workspace,
        agentId: input.agentId,
        ...(input.agentName ? { agentName: input.agentName } : {}),
        accessMode: input.accessMode,
        ...(input.reason ? { reason: input.reason } : {}),
        source: input.source,
        ...(input.sourceTaskId ? { sourceTaskId: input.sourceTaskId } : {}),
        ...(input.gitTarget ? { gitTarget: input.gitTarget } : {}),
        createdAt: input.createdAt ?? Date.now()
      };
      const next = [proposal, ...state.observeProposals].slice(0, MAX_OBSERVE_PROPOSALS);
      state = { ...state, observeProposals: next };
      flush();
      return proposal;
    },
    getObserveProposal(id: string): PersonalObserveProposal | undefined {
      return state.observeProposals.find((item) => item.id === id);
    },
    removeObserveProposal(id: string): boolean {
      const next = state.observeProposals.filter((item) => item.id !== id);
      if (next.length === state.observeProposals.length) return false;
      state = { ...state, observeProposals: next };
      flush();
      return true;
    },
    registerBatchTask(batchId: string, taskId: string, replyTo: AutomationReplyTarget, now = Date.now()): PersistedDispatchBatch {
      const existing = state.dispatchBatches[batchId];
      const nextBatch: PersistedDispatchBatch = existing
        ? {
            ...existing,
            replyTo,
            taskIds: existing.taskIds.includes(taskId) ? existing.taskIds : [...existing.taskIds, taskId]
          }
        : {
            batchId,
            replyTo,
            taskIds: [taskId],
            settledTaskIds: [],
            succeeded: 0,
            failed: 0,
            aborted: 0,
            pendingPayloads: [],
            createdAt: now
          };
      const nextMap: Record<string, PersistedDispatchBatch> = { ...state.dispatchBatches, [batchId]: nextBatch };
      const keys = Object.keys(nextMap);
      if (keys.length > MAX_DISPATCH_BATCHES) {
        const sorted = keys.sort((a, b) => (nextMap[a]!.createdAt - nextMap[b]!.createdAt));
        for (const oldKey of sorted.slice(0, keys.length - MAX_DISPATCH_BATCHES)) {
          delete nextMap[oldKey];
        }
      }
      state = { ...state, dispatchBatches: nextMap };
      flush();
      return nextBatch;
    },
    recordBatchTaskOutcome(batchId, taskId, outcome, now = Date.now()): PersistedDispatchBatch | undefined {
      const existing = state.dispatchBatches[batchId];
      if (!existing) return undefined;
      const alreadySettled = existing.settledTaskIds.includes(taskId);
      const taskIds = existing.taskIds.includes(taskId) ? existing.taskIds : [...existing.taskIds, taskId];
      const settledTaskIds = alreadySettled ? existing.settledTaskIds : [...existing.settledTaskIds, taskId];
      let succeeded = existing.succeeded;
      let failed = existing.failed;
      let aborted = existing.aborted;
      if (!alreadySettled) {
        if (outcome.status === "ok") succeeded += 1;
        else if (outcome.status === "aborted") aborted += 1;
        else failed += 1;
      }
      let pendingPayloads = existing.pendingPayloads;
      let firstPendingAt = existing.firstPendingAt;
      if (outcome.payload && !pendingPayloads.some((p) => p.runId === outcome.payload!.runId)) {
        pendingPayloads = [...pendingPayloads, outcome.payload];
        if (firstPendingAt === undefined) firstPendingAt = now;
      }
      const nextBatch: PersistedDispatchBatch = {
        ...existing,
        taskIds,
        settledTaskIds,
        succeeded,
        failed,
        aborted,
        pendingPayloads,
        ...(firstPendingAt !== undefined ? { firstPendingAt } : {})
      };
      state = { ...state, dispatchBatches: { ...state.dispatchBatches, [batchId]: nextBatch } };
      flush();
      return nextBatch;
    },
    getBatch(batchId: string): PersistedDispatchBatch | undefined {
      return state.dispatchBatches[batchId];
    },
    findBatchByTaskId(taskId: string): PersistedDispatchBatch | undefined {
      return Object.values(state.dispatchBatches).find((batch) => batch.taskIds.includes(taskId));
    },
    listBatches(): PersistedDispatchBatch[] {
      return Object.values(state.dispatchBatches).sort((a, b) => a.createdAt - b.createdAt);
    },
    takeBatchPending(batchId: string, options = {}) {
      const existing = state.dispatchBatches[batchId];
      if (!existing) return undefined;
      const now = options.now ?? Date.now();
      const isFinal = existing.settledTaskIds.length >= existing.taskIds.length;
      const payloads = [...existing.pendingPayloads];
      if (isFinal && options.removeIfSettled !== false) {
        const nextMap = { ...state.dispatchBatches };
        delete nextMap[batchId];
        state = { ...state, dispatchBatches: nextMap };
        flush();
        return { batch: { ...existing, pendingPayloads: [], lastReportedAt: now }, payloads, isFinal: true };
      }
      const updated: PersistedDispatchBatch = {
        ...existing,
        pendingPayloads: [],
        firstPendingAt: undefined,
        lastReportedAt: now
      };
      state = { ...state, dispatchBatches: { ...state.dispatchBatches, [batchId]: updated } };
      flush();
      return { batch: updated, payloads, isFinal };
    },
    removeBatch(batchId: string): boolean {
      if (!(batchId in state.dispatchBatches)) return false;
      const nextMap = { ...state.dispatchBatches };
      delete nextMap[batchId];
      state = { ...state, dispatchBatches: nextMap };
      flush();
      return true;
    },
    buildBatchSummaries(queue): PersonalDispatchBatchSummary[] {
      const summaries: PersonalDispatchBatchSummary[] = [];
      for (const batch of Object.values(state.dispatchBatches)) {
        // 单任务批次不展示多任务进度条，保持界面安静。
        if (batch.taskIds.length < 2) continue;
        const settledSet = new Set(batch.settledTaskIds);
        let running = 0;
        let queued = 0;
        for (const taskId of batch.taskIds) {
          if (settledSet.has(taskId)) continue;
          if (queue.activeTaskIds.has(taskId)) running += 1;
          else if (queue.queuedTaskIds.has(taskId)) queued += 1;
        }
        const completed = batch.settledTaskIds.length;
        // 若全部已结算且没有待汇报载荷，则无需再展示。
        if (completed >= batch.taskIds.length && batch.pendingPayloads.length === 0) continue;
        summaries.push({
          batchId: batch.batchId,
          total: batch.taskIds.length,
          completed,
          succeeded: batch.succeeded,
          failed: batch.failed,
          aborted: batch.aborted,
          running,
          queued,
          pendingReportCount: batch.pendingPayloads.length,
          createdAt: batch.createdAt
        });
      }
      return summaries.sort((a, b) => b.createdAt - a.createdAt);
    }
  };
}
