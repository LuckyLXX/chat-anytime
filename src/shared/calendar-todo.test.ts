import { describe, expect, it } from "vitest";
import type { AutomationTask, CalendarTodo } from "./protocol.js";
import {
  countDueTodayCalendarTodos,
  expandAutomationTasksForRange,
  formatDateKey,
  monthCalendarCells,
  normalizeDueTime,
  parseDateKey,
  shiftDateKey,
  weekDaysContaining
} from "./calendar-todo.js";

describe("calendar-todo shared helpers", () => {
  it("严格校验日期与时间格式", () => {
    expect(parseDateKey("2026-12-23")).toBeInstanceOf(Date);
    expect(parseDateKey("2026-02-30")).toBeUndefined();
    expect(parseDateKey("bad")).toBeUndefined();
    expect(formatDateKey(parseDateKey("2026-12-23")!)).toBe("2026-12-23");
    expect(shiftDateKey("2026-12-23", 7)).toBe("2026-12-30");

    expect(normalizeDueTime("09:30")).toBe("09:30");
    expect(normalizeDueTime("23:59")).toBe("23:59");
    expect(normalizeDueTime("24:00")).toBeUndefined();
    expect(normalizeDueTime("9:30")).toBeUndefined();
  });

  it("生成周一至周日周视图和 7 列月视图网格", () => {
    const week = weekDaysContaining("2026-12-23", "2026-12-23");
    expect(week.map((day) => day.dateKey)).toEqual([
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
      "2026-12-27"
    ]);
    expect(week[2]!.isToday).toBe(true);

    // 2026-12-01 是周二 -> 周一位置前补 1 格
    const cells = monthCalendarCells(2026, 11, "2026-12-23");
    expect(cells[0]!.dateKey).toBeUndefined();
    expect(cells[1]!.dateKey).toBe("2026-12-01");
    expect(cells.at(-1)!.dateKey).toBe("2026-12-31");
    expect(cells.filter((cell) => cell.isToday).map((cell) => cell.dateKey)).toEqual(["2026-12-23"]);
  });

  it("展开启用的 cron 与 at 定时任务到区间日期", () => {
    const cronTask: AutomationTask = {
      id: "t-cron",
      name: "每日巡检",
      kind: "schedule",
      schedule: { kind: "cron", cron: "0 9 * * *" },
      prompt: "巡检",
      agentId: "default",
      accessMode: "full",
      enabled: true,
      createdAt: 1
    };
    const atTs = new Date(2026, 11, 24, 15, 30, 0, 0).getTime();
    const atTask: AutomationTask = {
      id: "t-at",
      name: "一次性提醒",
      kind: "schedule",
      schedule: { kind: "at", scheduledAt: atTs },
      prompt: "提醒",
      agentId: "dev",
      accessMode: "full",
      enabled: true,
      createdAt: 2
    };
    const disabledTask: AutomationTask = { ...cronTask, id: "t-off", enabled: false };

    const map = expandAutomationTasksForRange([cronTask, atTask, disabledTask], "2026-12-23", "2026-12-25");
    expect(map["2026-12-23"]?.map((e) => e.taskName)).toEqual(["每日巡检"]);
    expect(map["2026-12-24"]?.map((e) => e.taskName)).toEqual(["每日巡检", "一次性提醒"]);
    expect(map["2026-12-24"]?.[1]?.time).toBe("15:30");
    expect(map["2026-12-25"]?.map((e) => e.taskName)).toEqual(["每日巡检"]);
  });

  it("统计今日到期与逾期未完成 Todo", () => {
    const todos: CalendarTodo[] = [
      { id: "1", title: "逾期", dueDate: "2026-12-22", priority: "high", status: "todo", source: "manual", createdAt: 1, updatedAt: 1 },
      { id: "2", title: "今天", dueDate: "2026-12-23", priority: "medium", status: "todo", source: "ai", createdAt: 2, updatedAt: 2 },
      { id: "3", title: "今天已完成", dueDate: "2026-12-23", priority: "low", status: "done", source: "manual", createdAt: 3, updatedAt: 3 },
      { id: "4", title: "明天", dueDate: "2026-12-24", priority: "low", status: "todo", source: "manual", createdAt: 4, updatedAt: 4 },
      { id: "5", title: "无日期", priority: "low", status: "todo", source: "manual", createdAt: 5, updatedAt: 5 }
    ];
    expect(countDueTodayCalendarTodos(todos, "2026-12-23")).toBe(2);
  });
});
