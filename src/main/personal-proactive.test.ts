import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AutomationRunRecord, CalendarTodo } from "../shared/protocol.js";
import {
  buildMorningBriefingDigest,
  findDueSoonCalendarTodos,
  isMorningBriefingWindowOpen,
  isWithinQuietHours,
  PersonalProactiveGate
} from "./personal-proactive.js";

const tempDirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-proactive-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("personal-proactive (P2.1)", () => {
  it("evaluates same-day and overnight Quiet Hours deterministically", () => {
    const overnight = { quietHoursEnabled: true, quietHoursStart: "22:30", quietHoursEnd: "08:00" };
    expect(isWithinQuietHours(new Date(2026, 11, 30, 23, 0).getTime(), overnight)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 30, 7, 30).getTime(), overnight)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 30, 9, 0).getTime(), overnight)).toBe(false);
    expect(isWithinQuietHours(new Date(2026, 11, 30, 23, 0).getTime(), { ...overnight, quietHoursEnabled: false })).toBe(false);

    const midday = { quietHoursEnabled: true, quietHoursStart: "12:00", quietHoursEnd: "13:30" };
    expect(isWithinQuietHours(new Date(2026, 11, 30, 12, 45).getTime(), midday)).toBe(true);
    expect(isWithinQuietHours(new Date(2026, 11, 30, 14, 0).getTime(), midday)).toBe(false);
  });

  it("opens morning briefing window only within 2 hours after configured HH:mm", () => {
    const rhythm = { morningBriefingEnabled: true, morningBriefingTime: "08:30" };
    expect(isMorningBriefingWindowOpen(new Date(2026, 11, 30, 8, 29).getTime(), rhythm)).toBe(false);
    expect(isMorningBriefingWindowOpen(new Date(2026, 11, 30, 8, 30).getTime(), rhythm)).toBe(true);
    expect(isMorningBriefingWindowOpen(new Date(2026, 11, 30, 9, 45).getTime(), rhythm)).toBe(true);
    expect(isMorningBriefingWindowOpen(new Date(2026, 11, 30, 11, 0).getTime(), rhythm)).toBe(false);
    expect(isMorningBriefingWindowOpen(new Date(2026, 11, 30, 8, 35).getTime(), { morningBriefingEnabled: false })).toBe(false);
  });

  it("finds open calendar todos due within lead minutes and skips done/unscheduled items", () => {
    const nowMs = new Date(2026, 11, 30, 14, 0, 0).getTime();
    const todos: CalendarTodo[] = [
      { id: "t1", title: "架构评审", status: "todo", priority: "high", dueDate: "2026-12-30", dueTime: "14:10", source: "manual", createdAt: 1, updatedAt: 1 },
      { id: "t2", title: "已完成事项", status: "done", priority: "medium", dueDate: "2026-12-30", dueTime: "14:05", source: "manual", createdAt: 1, updatedAt: 1 },
      { id: "t3", title: "晚些会议", status: "todo", priority: "low", dueDate: "2026-12-30", dueTime: "16:00", source: "manual", createdAt: 1, updatedAt: 1 },
      { id: "t4", title: "无时刻待办", status: "todo", priority: "medium", dueDate: "2026-12-30", source: "manual", createdAt: 1, updatedAt: 1 }
    ];
    const hits = findDueSoonCalendarTodos(todos, nowMs, 15);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      todo: { id: "t1" },
      minutesLeft: 10,
      fingerprint: "todo-due:t1:2026-12-30:14:10"
    });
  });

  it("returns undefined for morning briefing when everything is clear, and summarizes actionable items when present", () => {
    const nowMs = new Date(2026, 11, 30, 8, 30, 0).getTime();
    expect(buildMorningBriefingDigest({ nowMs, todos: [], runs: [] })).toBeUndefined();

    const todos: CalendarTodo[] = [
      { id: "t1", title: "提交周报", status: "todo", priority: "medium", dueDate: "2026-12-30", dueTime: "10:00", source: "manual", createdAt: 1, updatedAt: 1 }
    ];
    const runs: AutomationRunRecord[] = [
      {
        id: "r1",
        taskId: "task-news",
        taskName: "AI每日新闻日报",
        agentId: "lige",
        agentName: "离歌",
        sessionId: "s1",
        trigger: "cron",
        startedAt: nowMs - 2 * 60 * 60 * 1000,
        durationMs: 12_000,
        status: "ok",
        deliveryMode: "background",
        completionPolicy: "briefing",
        reviewState: "pending"
      }
    ];
    const digest = buildMorningBriefingDigest({ nowMs, todos, runs, pendingProposalCount: 1 });
    expect(digest).toBeDefined();
    expect(digest!.fingerprint).toBe("morning-briefing:2026-12-30");
    expect(digest!.text).toContain("1 条派单建议");
    expect(digest!.text).toContain("10:00 提交周报");
    expect(digest!.text).toContain("AI每日新闻日报");
  });

  it("dedupes emitted fingerprints across restarts and respects Quiet Hours", () => {
    const dir = makeDir();
    const stateFile = join(dir, "proactive-state.json");
    const dayTime = new Date(2026, 11, 30, 10, 0).getTime();
    const nightTime = new Date(2026, 11, 30, 23, 30).getTime();
    const rhythm = { quietHoursEnabled: true, quietHoursStart: "22:30", quietHoursEnd: "08:00" };

    const gate1 = new PersonalProactiveGate(stateFile, () => dayTime);
    expect(gate1.shouldEmit({ fingerprint: "fp-1", cooldownMs: 60_000, rhythm, nowMs: nightTime })).toBe(false);
    expect(gate1.shouldEmit({ fingerprint: "fp-1", cooldownMs: 60_000, rhythm, urgent: true, nowMs: nightTime })).toBe(true);
    expect(gate1.shouldEmit({ fingerprint: "fp-1", cooldownMs: 60_000, rhythm, nowMs: dayTime })).toBe(true);
    gate1.markEmitted("fp-1", dayTime);

    // Reload persisted state in new instance
    const gate2 = new PersonalProactiveGate(stateFile, () => dayTime + 30_000);
    expect(gate2.lastEmittedAt("fp-1")).toBe(dayTime);
    expect(gate2.lastEmittedAt("fp-missing")).toBeUndefined();
    expect(gate2.shouldEmit({ fingerprint: "fp-1", cooldownMs: 60_000, rhythm, nowMs: dayTime + 30_000 })).toBe(false);
    expect(gate2.shouldEmit({ fingerprint: "fp-1", cooldownMs: 60_000, rhythm, nowMs: dayTime + 61_000 })).toBe(true);
  });
});
