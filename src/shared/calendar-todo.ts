import { nextAutomationRun } from "./automation.js";
import type { AutomationTask, CalendarTodo } from "./protocol.js";

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DUE_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;

export interface CalendarWeekDay {
  dateKey: string;
  weekdayLabel: string;
  shortLabel: string;
  dayNumber: number;
  isToday: boolean;
}

export interface CalendarMonthCell {
  dateKey?: string;
  dayNumber?: number;
  isToday: boolean;
}

export interface CalendarCronEntry {
  taskId: string;
  taskName: string;
  time: string;
  workspace?: string;
  agentId: string;
  kind: "cron" | "at";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 格式化为本地时区 YYYY-MM-DD。 */
export function formatDateKey(input: Date | number): string {
  const date = typeof input === "number" ? new Date(input) : input;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 严格解析本地日期 YYYY-MM-DD（拒绝 2026-02-30 等非法日期）。 */
export function parseDateKey(value: string): Date | undefined {
  const match = DATE_KEY_RE.exec(value.trim());
  if (!match) return undefined;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return undefined;
  }
  return date;
}

/** 校验并归一化 HH:mm（00:00–23:59）。 */
export function normalizeDueTime(value?: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return DUE_TIME_RE.test(trimmed) ? trimmed : undefined;
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = parseDateKey(dateKey);
  if (!base) return dateKey;
  base.setDate(base.getDate() + deltaDays);
  return formatDateKey(base);
}

/** 返回包含指定日期的周一至周日 7 天数组。 */
export function weekDaysContaining(dateKey: string, todayKey: string): CalendarWeekDay[] {
  const base = parseDateKey(dateKey) ?? parseDateKey(todayKey) ?? new Date();
  const jsDay = base.getDay(); // 0=周日..6=周六
  const offsetFromMonday = (jsDay + 6) % 7;
  const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offsetFromMonday);
  return Array.from({ length: 7 }, (_, index) => {
    const current = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index);
    const key = formatDateKey(current);
    return {
      dateKey: key,
      weekdayLabel: WEEKDAY_LABELS[index]!,
      shortLabel: `${current.getMonth() + 1}/${current.getDate()}`,
      dayNumber: current.getDate(),
      isToday: key === todayKey
    };
  });
}

/** 返回周一为首列的月历网格（包含前补空白格）。 */
export function monthCalendarCells(year: number, monthIndex0: number, todayKey: string): CalendarMonthCell[] {
  const first = new Date(year, monthIndex0, 1);
  const leadingEmpty = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  const cells: CalendarMonthCell[] = Array.from({ length: leadingEmpty }, () => ({ isToday: false }));
  for (let day = 1; day <= daysInMonth; day += 1) {
    const key = `${year}-${pad2(monthIndex0 + 1)}-${pad2(day)}`;
    cells.push({ dateKey: key, dayNumber: day, isToday: key === todayKey });
  }
  return cells;
}

/** 将启用的定时任务（cron / at）按日期展开到 [startDateKey, endDateKey] 区间（每条规则每天最多展示一次）。 */
export function expandAutomationTasksForRange(
  tasks: readonly AutomationTask[],
  startDateKey: string,
  endDateKey: string
): Record<string, CalendarCronEntry[]> {
  const start = parseDateKey(startDateKey);
  const end = parseDateKey(endDateKey);
  if (!start || !end || end.getTime() < start.getTime()) return {};

  const map: Record<string, CalendarCronEntry[]> = {};
  const endInclusiveMs = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59, 59, 999).getTime();

  for (const task of tasks) {
    if (!task.enabled || task.completedAt || task.workspaceIssue) continue;
    if (task.schedule.kind === "at") {
      const ts = task.schedule.scheduledAt;
      if (ts < start.getTime() || ts > endInclusiveMs) continue;
      const date = new Date(ts);
      const key = formatDateKey(date);
      (map[key] ??= []).push({
        taskId: task.id,
        taskName: task.name,
        time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}`,
        ...(task.workspace ? { workspace: task.workspace } : {}),
        agentId: task.agentId,
        kind: "at"
      });
      continue;
    }

    // cron：按日探测当日首个触发点，避免高频任务把格子刷爆
    const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    while (cursor.getTime() <= end.getTime()) {
      const dayKey = formatDateKey(cursor);
      const probeFrom = cursor.getTime() - 1;
      const next = nextAutomationRun(task.schedule, probeFrom);
      if (next !== undefined && formatDateKey(next) === dayKey) {
        const nextDate = new Date(next);
        (map[dayKey] ??= []).push({
          taskId: task.id,
          taskName: task.name,
          time: `${pad2(nextDate.getHours())}:${pad2(nextDate.getMinutes())}`,
          ...(task.workspace ? { workspace: task.workspace } : {}),
          agentId: task.agentId,
          kind: "cron"
        });
      }
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  for (const list of Object.values(map)) {
    list.sort((left, right) => left.time.localeCompare(right.time) || left.taskName.localeCompare(right.taskName, "zh"));
  }
  return map;
}

/** 统计今日到期与逾期的未完成个人 Todo 数。 */
export function countDueTodayCalendarTodos(todos: readonly CalendarTodo[], todayKey: string): number {
  let count = 0;
  for (const todo of todos) {
    if (todo.status === "todo" && todo.dueDate && todo.dueDate <= todayKey) count += 1;
  }
  return count;
}
