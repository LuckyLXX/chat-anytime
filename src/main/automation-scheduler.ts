import type { AutomationTask } from "../shared/protocol.js";
import { cronMatches } from "../shared/automation-cron.js";

/**
 * 自动化与工作台任务调度器（utility 进程内，零 Electron 依赖）。
 *
 * 2026-11-26 工作台升级 / 2026-12-01 Personal 调度增强：
 * - 支持有限并发（`getMaxConcurrent`，默认 1 兼容既有串行单测；运行时默认 2）；
 * - 工作区读写锁：同工作区的只读（`read-only`）任务共享并发，写任务独占互斥；开启 `worktreeIsolation` 的任务使用独立锁键并行；
 * - 人类交互优先槽位：`priority: "high"`（追问续跑/人工重试）插队到普通任务前，且在并发满时可使用 `maxConcurrent + 1` 预留槽位；
 * - 支持全局暂停/恢复（冻结新排队任务启动，不中断运行中任务）；
 * - 支持显式 `enqueue`（快速派发/手动运行/AI 派单）与 `cancelQueued`（取消排队）；
 * - 支持 `misfirePolicy: "catchup"`（4 小时内错过的周期任务开机自动补跑一次）。
 */

export type AutomationTrigger = "cron" | "manual" | "dispatch";
export type SchedulerPriority = "high" | "normal";

export interface SchedulerActiveEntry {
  task: AutomationTask;
  trigger: AutomationTrigger;
  startedAt: number;
  lockKey: string;
  readOnly: boolean;
  priority: SchedulerPriority;
}

export interface SchedulerQueuedEntry {
  task: AutomationTask;
  trigger: AutomationTrigger;
  enqueuedAt: number;
  lockKey: string;
  readOnly: boolean;
  priority: SchedulerPriority;
  waitingFor: string;
}

export interface SchedulerQueueSnapshot {
  active: SchedulerActiveEntry[];
  queued: SchedulerQueuedEntry[];
  paused: boolean;
}

export interface AutomationSchedulerDeps {
  /** 实时读取全角色任务列表（每次 tick 调用）。 */
  getTasks: () => AutomationTask[];
  /** 执行一个任务（pi-runtime 提供：后台建会话或投递提醒）。 */
  runTask: (task: AutomationTask, trigger: AutomationTrigger) => Promise<void>;
  /** 调度层异常兜底（记录日志）。 */
  onError?: (message: string) => void;
  /** 本轮命中 cron 但没有执行时回调（写进运行记录的 skipped 条目）。 */
  onSkip?: (task: AutomationTask, reason: string, at: number) => void;
  /** 启动时命中 misfirePolicy="catchup" 并自动补跑时回调（便于打日志）。 */
  onCatchup?: (task: AutomationTask, missedAt: number) => void;
  /** 给定 taskId 与时间点，返回该时间点之后是否已有运行记录。 */
  hasRunSince?: (taskId: string, since: number) => boolean;
  /** 全局最大并发数（1–5；缺省 1，保持既有串行单测语义）。 */
  getMaxConcurrent?: () => number;
  /** 是否处于全局暂停态（缺省 false）。 */
  isPaused?: () => boolean;
  /** 活跃/排队集合变化时通知（供 pi-runtime 实时广播给工作台 UI）。 */
  onQueueChange?: (snapshot: SchedulerQueueSnapshot) => void;
}

export interface AutomationScheduler {
  start(): void;
  stop(): void;
  /** 立即执行一次匹配扫描（测试或手动触发用）。 */
  tick(now?: Date): void;
  /** 显式入队一条任务（工作台快速派发 / 手动运行一次 / AI 派单 / 人工追问续跑）。 */
  enqueue(task: AutomationTask, trigger?: AutomationTrigger, options?: { priority?: SchedulerPriority }): { accepted: boolean; reason?: string };
  /** 暂停或恢复调度（暂停期间不启动新排队任务，不打断已运行任务）。 */
  setPaused(paused: boolean): void;
  /** 当前是否已暂停。 */
  paused(): boolean;
  /** 取消尚在队列里等待执行的任务（已在运行中的不受影响）。 */
  cancelQueued(taskId: string): boolean;
  /** 向仍在队列等待启动的任务追加补充要求（并入待执行 prompt）；不在队列返回 undefined。 */
  appendQueuedPrompt(taskId: string, note: string): AutomationTask | undefined;
  /** 当前活跃 + 排队的只读快照。 */
  snapshot(): SchedulerQueueSnapshot;
  /** 任务增删改或并发配置变化后清防重键并尝试唤醒队列；传 preserveMinuteGuard 时保留当前分钟防重（任务运行完成后使用）。 */
  refresh(options?: { preserveMinuteGuard?: boolean }): void;
  /**
   * 启动时扫描今日已错过的最后一次 cron 命中：
   * - `misfirePolicy === "catchup"` 且错过在 {@link CATCHUP_WINDOW_MS}（4 小时）内 → 补跑一次；
   * - 否则回调 onSkip（原因「应用未在计划时间运行（今日已错过该时间点）」）。
   */
  reportMissed(now?: Date): void;
  /** 是否有任务正在执行或等待排空。 */
  draining(): boolean;
}

const TICK_MS = 60_000;
/** 单次 setTimeout 上界（32 位有符号毫秒最大值，Node 超出后会退化为 1ms）。 */
const MAX_TIMEOUT_MS = 2_147_483_647;
/** 报告「错过」的缓冲：距上一个命中分钟不足这段时间时不报（正常触发可能正在进行）。 */
export const MISSED_GRACE_MS = 2 * 60_000;
/** misfirePolicy="catchup" 的最大补跑窗口：错过超过 4 小时则回归 skip，不补跑陈旧任务。 */
export const CATCHUP_WINDOW_MS = 4 * 60 * 60_000;

function minuteKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}-${date.getHours()}-${date.getMinutes()}`;
}

/** 是否为工作区只读共享锁任务（同工作区可多路只读并发，仅在存在活跃写任务时等待）。 */
export function isReadOnlyWorkspaceTask(task: Pick<AutomationTask, "sessionId" | "workspace" | "accessMode" | "worktreeIsolation">): boolean {
  return !task.sessionId && Boolean(task.workspace?.trim()) && task.accessMode === "read-only" && task.worktreeIsolation !== true;
}

/** 互斥锁键：同关联会话互斥、启用 Worktree 隔离按独立任务锁、其余同工作区读写锁互斥，缺失工作区时按任务 id 互斥。 */
export function automationLockKey(task: Pick<AutomationTask, "id" | "sessionId" | "workspace" | "worktreeIsolation">): string {
  if (task.sessionId) return `session:${task.sessionId}`;
  const workspace = task.workspace?.trim();
  if (workspace) {
    if (task.worktreeIsolation === true) return `worktree:${task.id}`;
    return `workspace:${workspace.replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase()}`;
  }
  return `task:${task.id}`;
}

export function createAutomationScheduler(deps: AutomationSchedulerDeps): AutomationScheduler {
  let timer: ReturnType<typeof setInterval> | undefined;
  let oneShotTimer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let stopped = false;
  let pausedLocal = false;
  const lastFiredMinute = new Map<string, string>();
  /** 已入队的一次性任务（键 taskId:scheduledAt）：防止执行期间跨 tick 重复入队；改期会生成新键。 */
  const firedOneShots = new Set<string>();
  const MAX_FIRED_ONE_SHOTS = 500;
  function recordFiredOneShot(oneShotKey: string): void {
    firedOneShots.add(oneShotKey);
    if (firedOneShots.size > MAX_FIRED_ONE_SHOTS) {
      const excess = firedOneShots.size - Math.floor(MAX_FIRED_ONE_SHOTS / 2);
      let dropped = 0;
      for (const oldKey of firedOneShots) {
        firedOneShots.delete(oldKey);
        dropped += 1;
        if (dropped >= excess) break;
      }
    }
  }
  const active = new Map<string, SchedulerActiveEntry>();
  const queue: SchedulerQueuedEntry[] = [];

  function isPaused(): boolean {
    return pausedLocal || deps.isPaused?.() === true;
  }

  function maxConcurrent(): number {
    const raw = deps.getMaxConcurrent?.();
    if (typeof raw !== "number" || !Number.isFinite(raw)) return 1;
    return Math.min(5, Math.max(1, Math.round(raw)));
  }

  function hasLockConflict(entry: Pick<SchedulerQueuedEntry, "task" | "lockKey" | "readOnly">): boolean {
    if (active.has(entry.task.id)) return true;
    for (const running of active.values()) {
      if (running.lockKey !== entry.lockKey) continue;
      // 同工作区读写锁：只读任务之间可共享并发；写任务与任何读写任务互斥。
      if (entry.lockKey.startsWith("workspace:") && entry.readOnly && running.readOnly) {
        continue;
      }
      return true;
    }
    return false;
  }

  function refreshWaitingReasons(): void {
    const paused = isPaused();
    for (const entry of queue) {
      if (paused && !entry.task.sessionId) {
        entry.waitingFor = "调度已暂停";
      } else if (active.has(entry.task.id)) {
        entry.waitingFor = "同任务上一轮执行中";
      } else if (hasLockConflict(entry)) {
        entry.waitingFor = entry.task.sessionId ? "关联会话执行中" : "同工作区执行中";
      } else {
        entry.waitingFor = "等待并发槽位";
      }
    }
  }

  function snapshot(): SchedulerQueueSnapshot {
    refreshWaitingReasons();
    return {
      active: [...active.values()].map((entry) => ({ ...entry })),
      queued: queue.map((entry) => ({ ...entry })),
      paused: isPaused()
    };
  }

  function notifyQueue(): void {
    deps.onQueueChange?.(snapshot());
  }

  function pushQueuedEntry(entry: SchedulerQueuedEntry): void {
    if (entry.priority === "high") {
      // 高优先级（人工追问/重试）排在已有高优先级项之后、所有普通任务之前。
      const firstNormal = queue.findIndex((item) => item.priority !== "high");
      if (firstNormal < 0) queue.push(entry);
      else queue.splice(firstNormal, 0, entry);
      return;
    }
    queue.push(entry);
  }

  function pump(): void {
    if (stopped) return;
    const paused = isPaused();
    const limit = maxConcurrent();
    let changed = false;
    while (queue.length > 0) {
      const index = queue.findIndex((entry) => {
        // 后台派单全局暂停不拦截「会话内投递」提醒（轻量唤醒对话，非重型后台工单）。
        if (paused && !entry.task.sessionId) return false;
        if (hasLockConflict(entry)) return false;
        // 会话内投递只发一条消息回执即返回，与高优追问共用 +1 槽位，避免被长后台任务堵死。
        const effectiveLimit = entry.priority === "high" || entry.task.sessionId ? limit + 1 : limit;
        return active.size < effectiveLimit;
      });
      if (index < 0) break;
      const entry = queue.splice(index, 1)[0]!;
      const activeEntry: SchedulerActiveEntry = {
        task: entry.task,
        trigger: entry.trigger,
        startedAt: Date.now(),
        lockKey: entry.lockKey,
        readOnly: entry.readOnly,
        priority: entry.priority
      };
      active.set(entry.task.id, activeEntry);
      changed = true;
      void (async () => {
        try {
          await deps.runTask(entry.task, entry.trigger);
        } catch (error) {
          deps.onError?.(error instanceof Error ? error.message : String(error));
        } finally {
          if (active.get(entry.task.id) === activeEntry) active.delete(entry.task.id);
          pump();
          notifyQueue();
        }
      })();
    }
    if (changed) notifyQueue();
  }

  function enqueue(
    task: AutomationTask,
    trigger: AutomationTrigger = "manual",
    options: { priority?: SchedulerPriority } = {}
  ): { accepted: boolean; reason?: string } {
    if (queue.some((candidate) => candidate.task.id === task.id)) {
      return { accepted: false, reason: "该任务已在排队等待执行" };
    }
    if (task.schedule.kind !== "cron") {
      recordFiredOneShot(`${task.id}:${task.schedule.scheduledAt}`);
    }
    const priority: SchedulerPriority = options.priority === "high" ? "high" : "normal";
    pushQueuedEntry({
      task,
      trigger,
      enqueuedAt: Date.now(),
      lockKey: automationLockKey(task),
      readOnly: isReadOnlyWorkspaceTask(task),
      priority,
      waitingFor: "等待调度"
    });
    pump();
    notifyQueue();
    return { accepted: true };
  }

  function setPaused(paused: boolean): void {
    pausedLocal = paused;
    if (!isPaused()) pump();
    notifyQueue();
  }

  function cancelQueued(taskId: string): boolean {
    const index = queue.findIndex((entry) => entry.task.id === taskId);
    if (index < 0) return false;
    queue.splice(index, 1);
    notifyQueue();
    return true;
  }

  function appendQueuedPrompt(taskId: string, note: string): AutomationTask | undefined {
    const trimmed = note.trim();
    if (!trimmed) return undefined;
    const entry = queue.find((candidate) => candidate.task.id === taskId);
    if (!entry) return undefined;
    entry.task = {
      ...entry.task,
      prompt: `${entry.task.prompt}\n\n[总控补充要求]\n${trimmed}`
    };
    notifyQueue();
    return entry.task;
  }

  /** 为最近一条待触发的一次性任务（after/at）挂精准单次定时器，避免 60s 轮询造成最高 1 分钟滞后。 */
  function scheduleNextOneShot(nowMs = Date.now()): void {
    if (oneShotTimer) {
      clearTimeout(oneShotTimer);
      oneShotTimer = undefined;
    }
    if (!started) return;
    let earliest: number | undefined;
    for (const task of deps.getTasks()) {
      if (!task.enabled || task.completedAt || task.schedule.kind === "cron") continue;
      const scheduledAt = task.schedule.scheduledAt;
      const oneShotKey = `${task.id}:${scheduledAt}`;
      if (firedOneShots.has(oneShotKey)) continue;
      if (active.has(task.id) || queue.some((candidate) => candidate.task.id === task.id)) continue;
      if (earliest === undefined || scheduledAt < earliest) earliest = scheduledAt;
    }
    if (earliest === undefined) return;
    const delayMs = Math.min(MAX_TIMEOUT_MS, Math.max(0, earliest - nowMs + 20));
    oneShotTimer = setTimeout(() => {
      oneShotTimer = undefined;
      try {
        tick();
      } catch (error) {
        deps.onError?.(error instanceof Error ? error.message : String(error));
      }
    }, delayMs);
    oneShotTimer.unref?.();
  }

  function tick(now: Date = new Date()): void {
    const key = minuteKey(now);
    const nowMs = now.getTime();
    let enqueuedAny = false;
    for (const task of deps.getTasks()) {
      if (!task.enabled || task.completedAt) continue;
      // 一次性任务（after/at）：到点即入队，用 scheduledAt 键防重复；不走 cron 的每分钟防重。
      if (task.schedule.kind !== "cron") {
        if (task.schedule.scheduledAt > nowMs) continue;
        const oneShotKey = `${task.id}:${task.schedule.scheduledAt}`;
        if (firedOneShots.has(oneShotKey)) continue;
        if (active.has(task.id) || queue.some((candidate) => candidate.task.id === task.id)) continue;
        recordFiredOneShot(oneShotKey);
        pushQueuedEntry({
          task,
          trigger: task.kind === "dispatch" ? "dispatch" : "cron",
          enqueuedAt: nowMs,
          lockKey: automationLockKey(task),
          readOnly: isReadOnlyWorkspaceTask(task),
          priority: "normal",
          waitingFor: "等待调度"
        });
        enqueuedAny = true;
        continue;
      }
      if (lastFiredMinute.get(task.id) === key) continue;
      let hit = false;
      try {
        hit = cronMatches(task.schedule.cron, now, task.schedule.timezone);
      } catch {
        continue;
      }
      if (!hit) continue;
      // 仅在 cron 真正命中本分钟时才判定是否因同任务已在队列中等待而跳过，
      // 避免暂停或锁等待期间对未到点的周期任务每分钟刷 skipped 记录冲光 runs.jsonl。
      if (queue.some((candidate) => candidate.task.id === task.id)) {
        deps.onSkip?.(task, "上一轮尚未结束，本轮已跳过（同任务避免并发）", nowMs);
        lastFiredMinute.set(task.id, key);
        continue;
      }
      lastFiredMinute.set(task.id, key);
      pushQueuedEntry({
        task,
        trigger: "cron",
        enqueuedAt: nowMs,
        lockKey: automationLockKey(task),
        readOnly: isReadOnlyWorkspaceTask(task),
        priority: "normal",
        waitingFor: "等待调度"
      });
      enqueuedAny = true;
    }
    if (enqueuedAny) {
      pump();
      notifyQueue();
    }
    scheduleNextOneShot(nowMs);
  }

  function lastMatchToday(task: AutomationTask, now: Date): number | undefined {
    if (task.schedule.kind !== "cron") return undefined;
    const { cron, timezone } = task.schedule;
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let last: number | undefined;
    for (let minute = 0; ; minute++) {
      const moment = new Date(startOfDay.getTime() + minute * 60_000);
      if (moment.getTime() > now.getTime()) break;
      let hit = false;
      try {
        hit = cronMatches(cron, moment, timezone);
      } catch {
        return undefined;
      }
      if (hit) last = moment.getTime();
    }
    return last;
  }

  function reportMissed(now: Date = new Date()): void {
    const nowMs = now.getTime();
    for (const task of deps.getTasks()) {
      if (!task.enabled) continue;
      if (task.schedule.kind !== "cron") continue;
      const lastMatch = lastMatchToday(task, now);
      if (lastMatch === undefined) continue;
      const elapsed = nowMs - lastMatch;
      if (elapsed < MISSED_GRACE_MS) continue;
      if (deps.hasRunSince?.(task.id, lastMatch)) continue;
      if (task.misfirePolicy === "catchup" && elapsed <= CATCHUP_WINDOW_MS) {
        deps.onCatchup?.(task, lastMatch);
        enqueue(task, "cron");
        continue;
      }
      deps.onSkip?.(task, "应用未在计划时间运行（今日已错过该时间点）", lastMatch);
    }
  }

  function start(): void {
    if (timer) return;
    started = true;
    stopped = false;
    try {
      tick();
    } catch (error) {
      deps.onError?.(error instanceof Error ? error.message : String(error));
    }
    timer = setInterval(() => {
      try {
        tick();
      } catch (error) {
        deps.onError?.(error instanceof Error ? error.message : String(error));
      }
    }, TICK_MS);
    timer.unref?.();
  }

  function stop(): void {
    started = false;
    stopped = true;
    queue.length = 0;
    if (oneShotTimer) {
      clearTimeout(oneShotTimer);
      oneShotTimer = undefined;
    }
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  return {
    start,
    stop,
    tick,
    enqueue,
    setPaused,
    paused: isPaused,
    cancelQueued,
    appendQueuedPrompt,
    snapshot,
    reportMissed,
    refresh: (options) => {
      if (options?.preserveMinuteGuard) {
        const currentMinute = minuteKey(new Date());
        for (const [taskId, firedKey] of lastFiredMinute) {
          if (firedKey !== currentMinute) lastFiredMinute.delete(taskId);
        }
      } else {
        lastFiredMinute.clear();
      }
      pump();
      notifyQueue();
      scheduleNextOneShot();
    },
    draining: () => active.size > 0 || queue.length > 0
  };
}
