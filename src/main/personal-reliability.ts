import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AutomationReplyTarget,
  PersonalObserveProposal,
  PersonalRuntimeStatus
} from "../shared/protocol.js";
import type { PersonalTaskCallbackInput } from "./runtime-personal.js";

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
  attempts: number;
  nextRetryAt: number;
  createdAt: number;
  lastError?: string;
  status: "pending" | "failed";
}

export interface PersonalRuntimePersistedState {
  version: 1;
  paused: boolean;
  activeDispatches: Record<string, PersistedActiveDispatch>;
  reworkContexts: Record<string, PersistedReworkContext>;
  callbackOutbox: PersonalCallbackOutboxItem[];
  observeProposals: PersonalObserveProposal[];
}

export const CALLBACK_FAILURES_BEFORE_ALERT = 3;
export const CALLBACK_MAX_ATTEMPTS = 5;
export const MAX_OBSERVE_PROPOSALS = 30;
export const MAX_CALLBACK_OUTBOX = 50;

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
    observeProposals: []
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
      observeProposals.push({
        id: item.id,
        name: item.name,
        prompt: item.prompt,
        workspace: item.workspace,
        agentId: item.agentId,
        ...(typeof item.agentName === "string" && item.agentName ? { agentName: item.agentName } : {}),
        accessMode,
        ...(typeof item.reason === "string" && item.reason ? { reason: item.reason } : {}),
        source: item.source === "cron" ? "cron" : "proactive",
        ...(typeof item.sourceTaskId === "string" && item.sourceTaskId ? { sourceTaskId: item.sourceTaskId } : {}),
        createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now()
      });
      if (observeProposals.length >= MAX_OBSERVE_PROPOSALS) break;
    }
  }
  return { version: 1, paused, activeDispatches, reworkContexts, callbackOutbox, observeProposals };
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
  markCallbackDelivered(id: string): boolean;
  markCallbackFailed(id: string, error: string, now?: number): PersonalCallbackOutboxItem | undefined;
  dueCallbacks(now?: number): PersonalCallbackOutboxItem[];
  resetFailedCallbacksForRetry(now?: number): number;
  addObserveProposal(proposal: Omit<PersonalObserveProposal, "id" | "createdAt"> & { id?: string; createdAt?: number }): PersonalObserveProposal;
  getObserveProposal(id: string): PersonalObserveProposal | undefined;
  removeObserveProposal(id: string): boolean;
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
    markCallbackDelivered(id: string): boolean {
      const next = state.callbackOutbox.filter((item) => item.id !== id);
      if (next.length === state.callbackOutbox.length) return false;
      state = { ...state, callbackOutbox: next };
      flush();
      return true;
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
    }
  };
}
