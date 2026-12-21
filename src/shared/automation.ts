import type {
  AutomationCompletionPolicy,
  AutomationConfig,
  AutomationDeliverableFile,
  AutomationRunRecord,
  AutomationSchedule,
  AutomationTask,
  PersonalWorkerOutcome,
  Todo
} from "./protocol.js";
import { parseCron, zonedDateTimeParts } from "./automation-cron.js";

/** 工作台全局运行策略缺省值：最多 2 路并发（同工作区/同任务自动互斥），默认单次 30 分钟超时。 */
export const DEFAULT_AUTOMATION_CONFIG: AutomationConfig = {
  maxConcurrent: 2,
  defaultTimeoutMinutes: 30
};

/** 归一化自动化全局策略：钳制范围防脏数据导致 0 并发或负超时。 */
export function normalizeAutomationConfig(raw: unknown): AutomationConfig {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawMax = typeof input.maxConcurrent === "number" && Number.isFinite(input.maxConcurrent)
    ? Math.round(input.maxConcurrent)
    : DEFAULT_AUTOMATION_CONFIG.maxConcurrent;
  const maxConcurrent = Math.min(5, Math.max(1, rawMax));
  const rawTimeout = typeof input.defaultTimeoutMinutes === "number" && Number.isFinite(input.defaultTimeoutMinutes)
    ? Math.round(input.defaultTimeoutMinutes)
    : DEFAULT_AUTOMATION_CONFIG.defaultTimeoutMinutes;
  const defaultTimeoutMinutes = Math.min(1_440, Math.max(0, rawTimeout));
  return { maxConcurrent, defaultTimeoutMinutes };
}

/** 是否为工作台派发任务（一次性派单，区别于周期定时规则）。 */
export function isDispatchTask(task: Pick<AutomationTask, "kind" | "schedule">): boolean {
  if (task.kind === "dispatch") return true;
  if (task.kind === "schedule") return false;
  return false;
}

/**
 * 把助手最后一段输出清洗为可读纯文本摘要：
 * - 剥掉 `<assistant_html>` 气泡包装与 `<style>`/`<script>` 块（含历史截断造成的未闭合块）及 HTML 标签（含截断的未闭合标签），
 *   防止原始 div/style/CSS 源码泄进工作台摘要行；
 * - 还原常见 HTML 实体、剥掉残留的 CSS 变量声明噪声与 Markdown 标题/代码围栏噪声，折叠空白后截断。
 */
export function plainTextAutomationPreview(text: string, max = 240): string {
  if (!text) return "";
  let cleaned = text
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replace(/<style\b[\s\S]*$/giu, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replace(/<script\b[\s\S]*$/giu, " ")
    .replace(/<\/?assistant_html>/giu, " ")
    .replace(/<br\s*\/?>/giu, " ")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer)>/giu, " ")
    .replace(/<[^>]+>/gu, " ")
    .replace(/<[a-zA-Z!/][^>]*$/gu, " ")
    .replace(/&nbsp;/giu, " ")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&amp;/giu, "&")
    .replace(/&quot;/giu, "\"")
    .replace(/&#39;/giu, "'")
    .replace(/```[a-zA-Z0-9_-]*\s*/gu, " ");

  // 兜底清理历史截断残留的裸 CSS 变量块（例如 `aidrl --bg: 060e18; --panel: 0b1626; ...`）。
  const cssVarMatches = cleaned.match(/--[a-zA-Z0-9_-]+\s*:\s*[^;]{1,80};?/gu);
  if (cssVarMatches && cssVarMatches.length >= 2) {
    cleaned = cleaned.replace(/(?:[.#]?[a-zA-Z0-9_-]+\s*\{?\s*)?(?:--[a-zA-Z0-9_-]+\s*:\s*[^;{}]{1,80};?\s*){2,}\}?/gu, " ");
  }

  cleaned = cleaned
    .replace(/[#*_`~>|]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!cleaned || /^[.…\-:;{}\s]+$/u.test(cleaned)) return "";
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

const SILENT_TASK_NAME_HINT = /(?:无需审核|自删自改|静默|记忆整理|自动维护|自动清理)/u;

/**
 * 推导一条运行记录在工作台收件箱中的结算策略：
 * - 显式配置（`completionPolicy`）始终最高优先级；
 * - 实际改动了工作区文件（`changedFileCount > 0`）→ `review`（必须进待验收改动）；
 * - 一次性派发单（`dispatch`）→ `review`；
 * - 名称显式表明静默/无需审核的例行维护 → `silent`；
 * - 其余周期定时/巡检/日报 → `briefing`（仅保留最新一期未读）。
 */
export function inferAutomationCompletionPolicy(input: {
  explicit?: AutomationCompletionPolicy;
  trigger: AutomationRunRecord["trigger"];
  taskName?: string;
  changedFileCount?: number;
  taskKind?: AutomationTask["kind"];
}): AutomationCompletionPolicy {
  if (input.explicit === "review" || input.explicit === "briefing" || input.explicit === "silent") {
    return input.explicit;
  }
  if ((input.changedFileCount ?? 0) > 0) return "review";
  if (input.trigger === "dispatch" || input.taskKind === "dispatch") return "review";
  if (input.taskName && SILENT_TASK_NAME_HINT.test(input.taskName)) return "silent";
  if (input.trigger === "cron" || input.taskKind === "schedule") return "briefing";
  return "review";
}

export type WorkbenchInboxBucket = "attention" | "review" | "briefing" | "archived";

/** 为每条简报类规则计算最新一次成功运行 id，保证收件箱「最新简报」不堆积多天历史红点。 */
export function computeLatestBriefingRunIds(
  runs: readonly AutomationRunRecord[],
  taskById?: ReadonlyMap<string, AutomationTask>
): Map<string, string> {
  const latest = new Map<string, { id: string; startedAt: number }>();
  for (const run of runs) {
    if (run.status !== "ok") continue;
    const task = taskById?.get(run.taskId);
    const policy = inferAutomationCompletionPolicy({
      explicit: run.completionPolicy ?? task?.completionPolicy,
      trigger: run.trigger,
      taskName: run.taskName,
      changedFileCount: run.changedFiles?.length ?? 0,
      taskKind: task?.kind
    });
    if (policy !== "briefing") continue;
    const prev = latest.get(run.taskId);
    if (!prev || run.startedAt > prev.startedAt) {
      latest.set(run.taskId, { id: run.id, startedAt: run.startedAt });
    }
  }
  const result = new Map<string, string>();
  for (const [taskId, entry] of latest) result.set(taskId, entry.id);
  return result;
}

/** 将单条运行记录归入工作台收件箱分组（attention / review / briefing / archived）。 */
export function classifyWorkbenchRun(
  run: AutomationRunRecord,
  options: {
    taskById?: ReadonlyMap<string, AutomationTask>;
    latestBriefingByTask?: ReadonlyMap<string, string>;
  } = {}
): WorkbenchInboxBucket {
  if (run.status === "skipped" || run.status === "delivered") return "archived";
  if (run.reviewState === "approved" || run.reviewState === "reworked") return "archived";
  if (run.status === "error" || run.status === "aborted") return "attention";
  const task = options.taskById?.get(run.taskId);
  const policy = inferAutomationCompletionPolicy({
    explicit: run.completionPolicy ?? task?.completionPolicy,
    trigger: run.trigger,
    taskName: run.taskName,
    changedFileCount: run.changedFiles?.length ?? 0,
    taskKind: task?.kind
  });
  if (policy === "silent") return "archived";
  if (policy === "briefing") {
    const latestId = options.latestBriefingByTask?.get(run.taskId);
    if (latestId && latestId !== run.id) return "archived";
    return "briefing";
  }
  return "review";
}

export interface WorkbenchRunPartitions {
  /** 异常/中止且未忽略处理。 */
  attention: AutomationRunRecord[];
  /** 有改动或显式需验收的交付单。 */
  review: AutomationRunRecord[];
  /** 每个简报类规则最新一期未读简报。 */
  briefing: AutomationRunRecord[];
  /** 已归档/已读/静默维护/旧期简报/已跳过。 */
  archived: AutomationRunRecord[];
  /** 真正需要用户关注的计数（仅异常 + 待验收改动，不含日报简报，避免红点疲劳）。 */
  attentionCount: number;
}

/** 统一把运行历史划分为收件箱四桶（按开始时间倒序），供工作台与侧栏角标共用同一口径。 */
export function partitionWorkbenchRuns(
  runs: readonly AutomationRunRecord[],
  tasks: readonly AutomationTask[] = []
): WorkbenchRunPartitions {
  const sorted = [...runs].sort((left, right) => right.startedAt - left.startedAt);
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const latestBriefingByTask = computeLatestBriefingRunIds(sorted, taskById);
  const attention: AutomationRunRecord[] = [];
  const review: AutomationRunRecord[] = [];
  const briefing: AutomationRunRecord[] = [];
  const archived: AutomationRunRecord[] = [];
  for (const run of sorted) {
    const bucket = classifyWorkbenchRun(run, { taskById, latestBriefingByTask });
    if (bucket === "attention") attention.push(run);
    else if (bucket === "review") review.push(run);
    else if (bucket === "briefing") briefing.push(run);
    else archived.push(run);
  }
  return {
    attention,
    review,
    briefing,
    archived,
    attentionCount: attention.length + review.length
  };
}

/**
 * 自动化任务调度/提醒的纯展示与解析工具。
 *
 * main 侧（工具摘要、提醒文案）与 renderer 侧（设置页、聊天卡片、消息徽标）
 * 共用同一套文案，避免「5 分钟后」在三个地方各写一种口径。
 */

/** 是否一次性调度（after / at）。 */
export function isOneShotSchedule(schedule: AutomationSchedule): schedule is Extract<AutomationSchedule, { kind: "after" | "at" }> {
  return schedule.kind === "after" || schedule.kind === "at";
}

/** 把秒数写成人类可读时长（5 分钟 / 2 小时 30 分 / 45 秒）。 */
export function formatAutomationDelay(seconds: number): string {
  const total = Math.max(1, Math.round(seconds));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 本地时区的 MM-DD HH:mm（一次性任务展示）。 */
function formatLocalInstant(timestamp: number): string {
  const date = new Date(timestamp);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * 一条调度规则的一行摘要。
 *
 * cron 保留表达式与时区；一次性任务显示本地目标时间与相对距离
 * （`仅一次 · 10-21 15:30（5 分钟后）`），已过期显示「已到期」。
 */
export function formatAutomationSchedule(schedule: AutomationSchedule, now = Date.now()): string {
  if (schedule.kind === "cron") {
    return `${schedule.cron}${schedule.timezone ? ` · ${schedule.timezone}` : " · 本地"}`;
  }
  const when = formatLocalInstant(schedule.scheduledAt);
  const diff = schedule.scheduledAt - now;
  if (diff <= 0) return `仅一次 · ${when}（已到期）`;
  return `仅一次 · ${when}（${formatAutomationDelay(Math.ceil(diff / 1000))}后）`;
}

/** 会话绑定任务到期时投递进原会话的提醒消息头。 */
export const SCHEDULED_REMINDER_PREFIX = "[定时任务提醒]";

/** 聊天里从投递消息中解析出的展示信息。 */
export interface ParsedScheduledReminder {
  /** 任务名（提醒头 `[定时任务提醒] 任务名` 的后半段）。 */
  title?: string;
  /** 去掉提醒头与元信息后的提示词正文。 */
  body: string;
}

/**
 * 解析会话绑定任务的投递消息，供聊天 UI 收起元信息、只展示任务名与提示词。
 *
 * 格式（由 main/automation-delivery.ts 生成）：
 * ```
 * [定时任务提醒] 任务名
 * 任务 ID：...
 * 计划时间：...
 * 说明：...
 *
 * <prompt>
 * ```
 * 非提醒消息返回 undefined，渲染端照常显示原文。
 */
export function parseScheduledReminderText(text: string): ParsedScheduledReminder | undefined {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(SCHEDULED_REMINDER_PREFIX)) return undefined;
  const lines = trimmed.split(/\r?\n/u);
  const header = (lines[0] ?? "").slice(SCHEDULED_REMINDER_PREFIX.length).trim();
  let index = 1;
  while (index < lines.length && (lines[index] ?? "").trim() !== "") index += 1;
  const body = lines.slice(index).join("\n").trim();
  return { ...(header ? { title: header } : {}), body };
}

/** 星期短名（周日 … 周六），用于「下次触发」的相对日期。 */
const WEEKDAY_SHORT = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/**
 * 计算下一次触发时间（epoch ms）。
 *
 * 支持本地时区与 IANA `timezone`：后者用 `zonedDateTimeParts` 把墙钟时间反算成
 * epoch（两次偏移校正，含 DST；DST 空档时间跳过）。
 *
 * cron 按「日 → 时 → 分」推进而不是逐分钟扫描：每天先做一次 月/日/星期 的集合
 * 判断，命中后再取当天最近的 时/分，年度任务也只需 366 次日判断。
 */
export function nextAutomationRun(schedule: AutomationSchedule, now = Date.now()): number | undefined {
  if (schedule.kind !== "cron") {
    return schedule.scheduledAt > now ? schedule.scheduledAt : undefined;
  }
  let cron;
  try {
    cron = parseCron(schedule.cron);
  } catch {
    return undefined;
  }
  const hours = [...cron.hour].sort((a, b) => a - b);
  const minutes = [...cron.minute].sort((a, b) => a - b);
  const matchesDay = (year: number, month: number, day: number, dayOfWeek: number): boolean => {
    // 与调度器同一口径：日与星期是纯 AND（不是 Vixie 的 OR）。
    return cron.month.has(month) && cron.day.has(day) && cron.dayOfWeek.has(dayOfWeek);
  };

  if (schedule.timezone) {
    let startParts;
    try {
      startParts = zonedDateTimeParts(new Date(now), schedule.timezone);
    } catch {
      return undefined;
    }
    // 以目标时区的「今天」为起点逐日推进（用 UTC 日期只做日历运算，不参与时区换算）。
    const startDay = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
    for (let dayOffset = 0; dayOffset <= 366; dayOffset += 1) {
      const day = new Date(startDay + dayOffset * 86_400_000);
      const year = day.getUTCFullYear();
      const month = day.getUTCMonth() + 1;
      const date = day.getUTCDate();
      if (!matchesDay(year, month, date, day.getUTCDay())) continue;
      for (const hour of hours) {
        for (const minute of minutes) {
          const candidate = zonedWallTimeToEpoch(year, month, date, hour, minute, schedule.timezone);
          if (candidate !== undefined && candidate >= now) return candidate;
        }
      }
    }
    return undefined;
  }

  const start = new Date(now);
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);
  const from = start.getTime();
  for (let dayOffset = 0; dayOffset <= 366; dayOffset += 1) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + dayOffset);
    if (!matchesDay(day.getFullYear(), day.getMonth() + 1, day.getDate(), day.getDay())) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime();
        if (candidate >= from) return candidate;
      }
    }
  }
  return undefined;
}

/**
 * 时区墙钟时间 → epoch：用「实际时区偏移」迭代校正（两次足够，含 DST）。
 * 目标落在 DST 不存在的空档时返回 undefined（跳过该候选，交给下一分钟/下一天）。
 */
function zonedWallTimeToEpoch(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number | undefined {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let parts;
    try {
      parts = zonedDateTimeParts(new Date(guess), timeZone);
    } catch {
      return undefined;
    }
    const actual = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const delta = actual - target;
    if (delta === 0) break;
    guess -= delta;
  }
  let parts;
  try {
    parts = zonedDateTimeParts(new Date(guess), timeZone);
  } catch {
    return undefined;
  }
  return parts.year === year && parts.month === month && parts.day === day && parts.hour === hour && parts.minute === minute
    ? guess
    : undefined;
}

/**
 * 「下次触发」的一行展示：今天/明天/周几/日期 + 相对时间。
 * 传入非法值返回 undefined，调用方自行决定占位文案。
 */
export function formatAutomationNextRun(nextAt: number | undefined, now = Date.now()): string | undefined {
  if (nextAt === undefined || !Number.isFinite(nextAt)) return undefined;
  const date = new Date(nextAt);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (value: number): string => String(value).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const startOfThatDay = new Date(nextAt);
  startOfThatDay.setHours(0, 0, 0, 0);
  const dayDiff = Math.round((startOfThatDay.getTime() - startOfToday.getTime()) / 86_400_000);
  const dayLabel = dayDiff === 0
    ? `今天 ${time}`
    : dayDiff === 1
      ? `明天 ${time}`
      : dayDiff > 1 && dayDiff < 7
        ? `${WEEKDAY_SHORT[date.getDay()]} ${time}`
        : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
  const diff = nextAt - now;
  if (diff <= 0) return `${dayLabel} · 已到期`;
  const relative = diff < 3_600_000
    ? `${Math.max(1, Math.ceil(diff / 60_000))} 分钟后`
    : diff < 86_400_000
      ? `${Math.floor(diff / 3_600_000)} 小时后`
      : `${dayDiff} 天后`;
  return `${dayLabel} · ${relative}`;
}

/**
 * 为超时/中断后的断点续跑构造紧凑结构化摘要（已完成步骤 / 待完成步骤 / 已改动文件）。
 * 若 todos 与 changedFiles 均为空则返回空串。
 */
export function buildResumeCheckpointSummary(
  todos: readonly Pick<Todo, "content" | "status">[],
  changedFiles?: readonly Pick<AutomationDeliverableFile, "path">[]
): string {
  const lines: string[] = [];
  const done = todos.filter((item) => item.status === "completed").map((item) => item.content.trim()).filter(Boolean);
  const pending = todos.filter((item) => item.status !== "completed").map((item) => `${item.status === "in_progress" ? "[进行中] " : ""}${item.content.trim()}`).filter(Boolean);
  if (done.length > 0) {
    lines.push(`已完成（${done.length}）：${done.slice(0, 8).join("；")}${done.length > 8 ? "…" : ""}`);
  }
  if (pending.length > 0) {
    lines.push(`待完成（${pending.length}）：${pending.slice(0, 8).join("；")}${pending.length > 8 ? "…" : ""}`);
  }
  if (changedFiles && changedFiles.length > 0) {
    const paths = changedFiles.map((file) => file.path).filter(Boolean);
    if (paths.length > 0) {
      lines.push(`已触碰文件（${paths.length}）：${paths.slice(0, 12).join(", ")}${paths.length > 12 ? "…" : ""}`);
    }
  }
  return lines.join("\n");
}

const NO_CHANGE_MARKER_RE = /(?:^|\r?\n)\s*\[?NO_CHANGE\]?(?:\s|$)/u;
const NO_CHANGE_TEXT_RE = /(?:今日|本次|本轮)?(?:无新|没有新的|暂无新|未发现新|无变更|无动态|无更新)/u;
const NO_CHANGE_ALERT_RE = /(?:报错|异常|失败|待处理|告警|错误|需要确认|阻塞|P0|P1)/u;

/**
 * 保守判定一次值守/巡检运行是否「无增量变更」（用于 silentWhenNoChange 静默归档）。
 * 仅在 status=ok、无文件改动、无待处理/阻塞信号时才可能返回 true。
 */
export function detectAutomationNoChange(input: {
  status: AutomationRunRecord["status"];
  changedFileCount: number;
  workerOutcome?: PersonalWorkerOutcome;
  hasHumanQuestion?: boolean;
  preview?: string;
  rawText?: string;
}): boolean {
  if (input.status !== "ok") return false;
  if (input.changedFileCount > 0) return false;
  if (input.hasHumanQuestion) return false;
  if (input.workerOutcome === "blocked" || input.workerOutcome === "partial" || input.workerOutcome === "handback") {
    return false;
  }
  if (input.workerOutcome === "dropped") return true;
  const full = (input.rawText ?? "").trim();
  if (full && NO_CHANGE_MARKER_RE.test(full)) return true;
  const summary = (input.preview ?? full).replace(/\s+/gu, " ").trim();
  if (summary && summary.length <= 320 && NO_CHANGE_TEXT_RE.test(summary) && !NO_CHANGE_ALERT_RE.test(summary)) {
    return true;
  }
  return false;
}
