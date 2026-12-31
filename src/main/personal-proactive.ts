import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatDateKey, normalizeDueTime, parseDateKey } from "../shared/calendar-todo.js";
import type {
  AutomationRunRecord,
  CalendarTodo,
  PersonalProactiveRhythmSettings
} from "../shared/protocol.js";
import { writeJsonAtomic } from "./settings-store.js";

/**
 * 个人总控低打扰主动节律纯引擎（Phase 2.1）：
 *
 * 纪律：
 * 1. 全项默认 OFF —— 未显式开启时零定时器、零磁盘写、零 Token 消耗；
 * 2. 确定性指纹去重 + 冷却表 + 全局 Quiet Hours（免打扰时段调度层零 Token 拦截）；
 * 3. 早间 1 条简报采用纯代码探针：无待处理/无今日待办/无昨夜简报时彻底静默；
 * 4. `calendar_todo` 到期提前提醒：支持 5–120 分钟提前量，同一待办同日程只提醒一次。
 */

export const DEFAULT_MORNING_BRIEFING_TIME = "08:30";
export const DEFAULT_TODO_REMINDER_LEAD_MINUTES = 15;
export const DEFAULT_QUIET_HOURS_START = "22:30";
export const DEFAULT_QUIET_HOURS_END = "08:00";

const MAX_FINGERPRINT_ENTRIES = 400;
const FINGERPRINT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** 早间简报唤醒宽限窗口（2 小时）：笔记本若 08:30 休眠、09:40 唤醒仍能补发当日早报，下午才开则不打扰。 */
const MORNING_BRIEFING_CATCHUP_MINUTES = 120;

interface PersistedProactiveState {
  version: 1;
  emitted: Record<string, number>;
}

export function personalProactiveStatePath(agentDir: string): string {
  return join(agentDir, "pidesktop-personal", "proactive-state.json");
}

function parseMinutesOfDay(hhmm: string | undefined, fallback: string): number {
  const clean = normalizeDueTime(hhmm) ?? fallback;
  const [h, m] = clean.split(":").map((part) => Number.parseInt(part, 10));
  return (h ?? 0) * 60 + (m ?? 0);
}

/** 判定本地时间 `nowMs` 是否落入免打扰时段（Quiet Hours，支持跨午夜如 22:30–08:00）。 */
export function isWithinQuietHours(
  nowMs: number,
  rhythm?: PersonalProactiveRhythmSettings
): boolean {
  if (!rhythm?.quietHoursEnabled) return false;
  const startMin = parseMinutesOfDay(rhythm.quietHoursStart, DEFAULT_QUIET_HOURS_START);
  const endMin = parseMinutesOfDay(rhythm.quietHoursEnd, DEFAULT_QUIET_HOURS_END);
  if (startMin === endMin) return false;
  const d = new Date(nowMs);
  const curMin = d.getHours() * 60 + d.getMinutes();
  if (startMin < endMin) {
    return curMin >= startMin && curMin < endMin;
  }
  // 跨午夜（例如 22:30 → 次日 08:00）
  return curMin >= startMin || curMin < endMin;
}

/** 判断早间简报当前是否已进入触发窗口（`HH:mm` 起 2 小时内，避免下午开机误发早报）。 */
export function isMorningBriefingWindowOpen(
  nowMs: number,
  rhythm?: PersonalProactiveRhythmSettings
): boolean {
  if (!rhythm?.morningBriefingEnabled) return false;
  const targetMin = parseMinutesOfDay(rhythm.morningBriefingTime, DEFAULT_MORNING_BRIEFING_TIME);
  const d = new Date(nowMs);
  const curMin = d.getHours() * 60 + d.getMinutes();
  return curMin >= targetMin && curMin <= targetMin + MORNING_BRIEFING_CATCHUP_MINUTES;
}

export interface DueSoonCalendarTodo {
  todo: CalendarTodo;
  dueAtMs: number;
  minutesLeft: number;
  fingerprint: string;
}

/** 扫描即将到期的个人日历待办（必须有 dueDate + dueTime 且 status === "todo"）。 */
export function findDueSoonCalendarTodos(
  todos: readonly CalendarTodo[],
  nowMs: number,
  leadMinutes = DEFAULT_TODO_REMINDER_LEAD_MINUTES
): DueSoonCalendarTodo[] {
  const clampedLead = Math.max(5, Math.min(120, Math.round(leadMinutes || DEFAULT_TODO_REMINDER_LEAD_MINUTES)));
  const windowEndMs = nowMs + clampedLead * 60_000;
  // 向后宽容 5 分钟，防止 60s 定时器抖动或刚唤醒错过整点
  const windowStartMs = nowMs - 5 * 60_000;
  const matches: DueSoonCalendarTodo[] = [];
  for (const todo of todos) {
    if (todo.status !== "todo") continue;
    if (!todo.dueDate || !todo.dueTime) continue;
    const baseDate = parseDateKey(todo.dueDate);
    const validTime = normalizeDueTime(todo.dueTime);
    if (!baseDate || !validTime) continue;
    const [h, m] = validTime.split(":").map((part) => Number.parseInt(part, 10));
    const dueAtMs = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate(),
      h ?? 0,
      m ?? 0,
      0,
      0
    ).getTime();
    if (dueAtMs < windowStartMs || dueAtMs > windowEndMs) continue;
    const minutesLeft = Math.max(0, Math.round((dueAtMs - nowMs) / 60_000));
    matches.push({
      todo,
      dueAtMs,
      minutesLeft,
      fingerprint: `todo-due:${todo.id}:${todo.dueDate}:${validTime}`
    });
  }
  matches.sort((left, right) => left.dueAtMs - right.dueAtMs);
  return matches;
}

export interface MorningBriefingDigest {
  fingerprint: string;
  title: string;
  text: string;
}

/**
 * 纯代码早间简报探针（零 Token）：
 * 仅在存在「需拍板/异常」「今日到期/逾期待办」「待验收改动」或「近 18 小时自动简报」时生成 3–6 行精简早报；
 * 全部清空时返回 `undefined`（彻底静默不打扰）。
 */
export function buildMorningBriefingDigest(input: {
  nowMs: number;
  todos: readonly CalendarTodo[];
  runs: readonly AutomationRunRecord[];
  pendingProposalCount?: number;
  pendingPermissionCount?: number;
}): MorningBriefingDigest | undefined {
  const todayKey = formatDateKey(input.nowMs);
  const dueTodos = input.todos.filter(
    (todo) => todo.status === "todo" && Boolean(todo.dueDate) && todo.dueDate! <= todayKey
  );
  const cutoffMs = input.nowMs - 18 * 60 * 60 * 1000;
  const recentRuns = input.runs.filter((run) => run.startedAt >= cutoffMs && run.status !== "skipped");
  const pendingQuestions = input.runs.filter(
    (run) => run.status !== "skipped" && Boolean(run.humanQuestion?.trim()) && run.reviewState !== "approved"
  );
  const pendingReviews = input.runs.filter(
    (run) => run.status === "ok" && run.reviewState === "pending" && !run.humanQuestion?.trim()
  );
  const recentFailures = recentRuns.filter((run) => run.status === "error" && run.reviewState !== "approved");
  const overnightBriefings = recentRuns.filter(
    (run) => run.status === "ok" && run.completionPolicy === "briefing"
  );

  const proposalCount = input.pendingProposalCount ?? 0;
  const permCount = input.pendingPermissionCount ?? 0;
  const decisionTotal = pendingQuestions.length + proposalCount + permCount;

  if (
    decisionTotal === 0
    && dueTodos.length === 0
    && pendingReviews.length === 0
    && recentFailures.length === 0
    && overnightBriefings.length === 0
  ) {
    return undefined;
  }

  const lines: string[] = [];
  if (decisionTotal > 0) {
    const bits = [
      permCount > 0 ? `${permCount} 项审批` : "",
      pendingQuestions.length > 0 ? `${pendingQuestions.length} 项待拍板` : "",
      proposalCount > 0 ? `${proposalCount} 条派单建议` : ""
    ].filter(Boolean);
    lines.push(`• **需你处理**：${bits.join("、")}`);
  }
  if (dueTodos.length > 0) {
    const preview = dueTodos.slice(0, 3).map((t) => (t.dueTime ? `${t.dueTime} ${t.title}` : t.title)).join("；");
    lines.push(`• **今日待办（${dueTodos.length}）**：${preview}${dueTodos.length > 3 ? " …" : ""}`);
  }
  if (overnightBriefings.length > 0) {
    const names = [...new Set(overnightBriefings.map((r) => r.taskName))].slice(0, 3).join("、");
    lines.push(`• **昨夜简报（${overnightBriefings.length}）**：${names}`);
  }
  if (pendingReviews.length > 0) {
    lines.push(`• **待验收改动**：${pendingReviews.length} 项（可在桌面收件箱或今日驾驶舱一键处理）`);
  }
  if (recentFailures.length > 0) {
    lines.push(`• **近 18 小时异常**：${recentFailures.length} 项任务执行失败`);
  }

  return {
    fingerprint: `morning-briefing:${todayKey}`,
    title: `今日简报 · ${todayKey}`,
    text: lines.join("\n")
  };
}

/**
 * 确定性主动推送门控器（指纹去重 + 冷却表 + 免打扰时段），支持原子持久化防重启重复推送。
 */
export class PersonalProactiveGate {
  private emitted: Map<string, number> | undefined;

  constructor(
    private readonly filePath?: string,
    private readonly now: () => number = () => Date.now()
  ) {}

  private load(): Map<string, number> {
    if (this.emitted) return this.emitted;
    const map = new Map<string, number>();
    if (this.filePath) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PersistedProactiveState>;
        const raw = parsed?.emitted && typeof parsed.emitted === "object" ? parsed.emitted : {};
        const cutoff = this.now() - FINGERPRINT_RETENTION_MS;
        for (const [key, ts] of Object.entries(raw)) {
          if (typeof ts === "number" && Number.isFinite(ts) && ts >= cutoff) {
            map.set(key, ts);
          }
        }
      } catch {
        /* 新文件或坏文件按空表起步 */
      }
    }
    this.emitted = map;
    return map;
  }

  private persist(): void {
    if (!this.filePath || !this.emitted) return;
    const cutoff = this.now() - FINGERPRINT_RETENTION_MS;
    for (const [key, ts] of this.emitted) {
      if (ts < cutoff) this.emitted.delete(key);
    }
    while (this.emitted.size > MAX_FINGERPRINT_ENTRIES) {
      const oldest = this.emitted.keys().next().value;
      if (!oldest) break;
      this.emitted.delete(oldest);
    }
    try {
      const obj: Record<string, number> = {};
      for (const [k, v] of this.emitted) obj[k] = v;
      writeJsonAtomic(this.filePath, { version: 1, emitted: obj } satisfies PersistedProactiveState);
    } catch {
      /* 状态写失败不中断主流程 */
    }
  }

  shouldEmit(input: {
    fingerprint: string;
    cooldownMs: number;
    rhythm?: PersonalProactiveRhythmSettings;
    urgent?: boolean;
    nowMs?: number;
  }): boolean {
    const nowMs = input.nowMs ?? this.now();
    if (!input.urgent && isWithinQuietHours(nowMs, input.rhythm)) {
      return false;
    }
    const last = this.load().get(input.fingerprint);
    if (last !== undefined && nowMs - last < input.cooldownMs) {
      return false;
    }
    return true;
  }

  lastEmittedAt(fingerprint: string): number | undefined {
    return this.load().get(fingerprint);
  }

  markEmitted(fingerprint: string, nowMs = this.now()): void {
    const map = this.load();
    map.delete(fingerprint);
    map.set(fingerprint, nowMs);
    this.persist();
  }
}
