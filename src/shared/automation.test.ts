import { describe, expect, it } from "vitest";
import {
  buildResumeCheckpointSummary,
  DEFAULT_AUTOMATION_CONFIG,
  detectAutomationNoChange,
  classifyWorkbenchRun,
  formatAutomationDelay,
  formatAutomationNextRun,
  formatAutomationSchedule,
  inferAutomationCompletionPolicy,
  isDispatchTask,
  isOneShotSchedule,
  nextAutomationRun,
  normalizeAutomationConfig,
  parseScheduledReminderText,
  partitionWorkbenchRuns,
  plainTextAutomationPreview
} from "./automation.js";
import type { AutomationRunRecord, AutomationSchedule, AutomationTask } from "./protocol.js";

const CRON: AutomationSchedule = { kind: "cron", cron: "0 9 * * 1-5" };
const AFTER: AutomationSchedule = { kind: "after", afterSeconds: 300, scheduledAt: new Date(2026, 9, 21, 15, 30).getTime() };
const AT: AutomationSchedule = { kind: "at", scheduledAt: new Date(2026, 9, 21, 15, 30).getTime() };

describe("formatAutomationDelay", () => {
  it("formats seconds, minutes, and hours", () => {
    expect(formatAutomationDelay(45)).toBe("45 秒");
    expect(formatAutomationDelay(300)).toBe("5 分钟");
    expect(formatAutomationDelay(3_600)).toBe("1 小时");
    expect(formatAutomationDelay(9_000)).toBe("2 小时 30 分");
  });

  it("never renders zero", () => {
    expect(formatAutomationDelay(0)).toBe("1 秒");
  });
});

describe("formatAutomationSchedule", () => {
  it("keeps cron expression and zone", () => {
    expect(formatAutomationSchedule(CRON)).toBe("0 9 * * 1-5 · 本地");
    expect(formatAutomationSchedule({ kind: "cron", cron: "0 9 * * *", timezone: "Asia/Shanghai" })).toBe("0 9 * * * · Asia/Shanghai");
  });

  it("renders the one-shot local target and relative distance", () => {
    const now = new Date(2026, 9, 21, 15, 25).getTime();
    expect(formatAutomationSchedule(AFTER, now)).toBe("仅一次 · 10-21 15:30（5 分钟后）");
    expect(formatAutomationSchedule(AT, now)).toBe("仅一次 · 10-21 15:30（5 分钟后）");
  });

  it("marks an overdue one-shot as 已到期", () => {
    expect(formatAutomationSchedule(AFTER, AFTER.scheduledAt + 1)).toBe("仅一次 · 10-21 15:30（已到期）");
  });
});

describe("isOneShotSchedule", () => {
  it("distinguishes cron from after/at", () => {
    expect(isOneShotSchedule(CRON)).toBe(false);
    expect(isOneShotSchedule(AFTER)).toBe(true);
    expect(isOneShotSchedule(AT)).toBe(true);
  });
});

describe("parseScheduledReminderText", () => {
  it("extracts title and prompt body from the delivered reminder", () => {
    const text = [
      "[定时任务提醒] 检查后台任务",
      "任务 ID：task-1",
      "计划时间：2026-10-21 15:30",
      "说明：这是你在本会话中创建的定时任务触发消息，请直接结合上文继续处理。",
      "",
      "检查刚才启动的后台任务是否完成。"
    ].join("\n");
    expect(parseScheduledReminderText(text)).toEqual({
      title: "检查后台任务",
      body: "检查刚才启动的后台任务是否完成。"
    });
  });

  it("keeps a body-only reminder and ignores ordinary user text", () => {
    expect(parseScheduledReminderText("[定时任务提醒]\n\n继续执行")).toEqual({ body: "继续执行" });
    expect(parseScheduledReminderText("普通用户消息")).toBeUndefined();
  });
});

describe("nextAutomationRun", () => {
  it("picks today's next cron minute, otherwise the next day", () => {
    const before = new Date(2026, 10, 2, 8, 30).getTime();
    const today = nextAutomationRun({ kind: "cron", cron: "0 9 * * *" }, before);
    expect(today).toBe(new Date(2026, 10, 2, 9, 0).getTime());

    const after = new Date(2026, 10, 2, 10, 0).getTime();
    const tomorrow = nextAutomationRun({ kind: "cron", cron: "0 9 * * *" }, after);
    expect(tomorrow).toBe(new Date(2026, 10, 3, 9, 0).getTime());
  });

  it("supports step, weekly, and monthly schedules", () => {
    const now = new Date(2026, 10, 2, 10, 7).getTime();
    expect(nextAutomationRun({ kind: "cron", cron: "*/15 * * * *" }, now)).toBe(new Date(2026, 10, 2, 10, 15).getTime());
    expect(nextAutomationRun({ kind: "cron", cron: "0 9 * * 1" }, now)).toBe(new Date(2026, 10, 9, 9, 0).getTime());
    expect(nextAutomationRun({ kind: "cron", cron: "0 9 1 * *" }, now)).toBe(new Date(2026, 11, 1, 9, 0).getTime());
  });

  it("returns one-shot targets only while they are in the future", () => {
    const now = 1_700_000_000_000;
    expect(nextAutomationRun({ kind: "after", afterSeconds: 300, scheduledAt: now + 300_000 }, now)).toBe(now + 300_000);
    expect(nextAutomationRun({ kind: "at", scheduledAt: now - 1 }, now)).toBeUndefined();
  });

  it("converts IANA-timezone cron to the exact epoch (including DST-aware offsets)", () => {
    const shanghaiNow = Date.parse("2026-11-02T00:30:00.000Z"); // 08:30 Asia/Shanghai
    expect(nextAutomationRun({ kind: "cron", cron: "0 9 * * *", timezone: "Asia/Shanghai" }, shanghaiNow))
      .toBe(Date.parse("2026-11-02T01:00:00.000Z"));

    const newYorkSummer = Date.parse("2026-07-01T12:00:00.000Z"); // 08:00 EDT
    expect(nextAutomationRun({ kind: "cron", cron: "0 9 * * *", timezone: "America/New_York" }, newYorkSummer))
      .toBe(Date.parse("2026-07-01T13:00:00.000Z"));

    const newYorkWinter = Date.parse("2026-12-01T13:00:00.000Z"); // 08:00 EST
    expect(nextAutomationRun({ kind: "cron", cron: "0 9 * * *", timezone: "America/New_York" }, newYorkWinter))
      .toBe(Date.parse("2026-12-01T14:00:00.000Z"));
  });
});

describe("formatAutomationNextRun", () => {
  it("renders today / tomorrow / weekday / date labels with relative distance", () => {
    const now = new Date(2026, 10, 2, 8, 0).getTime();
    expect(formatAutomationNextRun(new Date(2026, 10, 2, 9, 0).getTime(), now)).toBe("今天 09:00 · 1 小时后");
    expect(formatAutomationNextRun(new Date(2026, 10, 3, 9, 0).getTime(), now)).toBe("明天 09:00 · 1 天后");
    expect(formatAutomationNextRun(new Date(2026, 10, 5, 9, 0).getTime(), now)).toBe("周四 09:00 · 3 天后");
    expect(formatAutomationNextRun(undefined, now)).toBeUndefined();
  });
});

describe("normalizeAutomationConfig", () => {
  it("returns defaults when missing or invalid", () => {
    expect(normalizeAutomationConfig(undefined)).toEqual(DEFAULT_AUTOMATION_CONFIG);
    expect(normalizeAutomationConfig("bad")).toEqual(DEFAULT_AUTOMATION_CONFIG);
  });

  it("clamps maxConcurrent to 1..5 and defaultTimeoutMinutes to 0..1440", () => {
    expect(normalizeAutomationConfig({ maxConcurrent: 0, defaultTimeoutMinutes: -5 })).toEqual({
      maxConcurrent: 1,
      defaultTimeoutMinutes: 0
    });
    expect(normalizeAutomationConfig({ maxConcurrent: 99, defaultTimeoutMinutes: 9999 })).toEqual({
      maxConcurrent: 5,
      defaultTimeoutMinutes: 1440
    });
    expect(normalizeAutomationConfig({ maxConcurrent: 3, defaultTimeoutMinutes: 45 })).toEqual({
      maxConcurrent: 3,
      defaultTimeoutMinutes: 45
    });
  });
});

describe("plainTextAutomationPreview", () => {
  it("strips assistant_html wrappers, style/script blocks, HTML tags, entities, and fences", () => {
    const html = [
      "<assistant_html>",
      "<style>.card { color: red; }</style>",
      "<script>alert(1)</script>",
      "<div class=\"card\"><h3>今日巡检</h3><p>全部通过 &amp; 无告警</p></div>",
      "</assistant_html>"
    ].join("\n");
    expect(plainTextAutomationPreview(html)).toBe("今日巡检 全部通过 & 无告警");
  });

  it("strips markdown fences and collapses whitespace with ellipsis truncation", () => {
    const md = "```ts\nconst a = 1;\n```\n\n第二行   内容";
    expect(plainTextAutomationPreview(md)).toBe("const a = 1; 第二行 内容");
    expect(plainTextAutomationPreview("一二三四五六七八九十", 5)).toBe("一二三四五…");
  });

  it("returns empty string for empty or markup-only content", () => {
    expect(plainTextAutomationPreview("")).toBe("");
    expect(plainTextAutomationPreview("<style>.a{}</style><div>   </div>")).toBe("");
  });

  it("strips truncated unclosed div/style tags and raw CSS variable fragments from legacy runs", () => {
    const truncatedDiv = '<div style="background:var(--surface, 0a1526);color:var(--text, e8f0fb);border:1px solid var(--border, 22394f);border-…';
    expect(plainTextAutomationPreview(truncatedDiv)).toBe("");

    const truncatedStyle = "aidrl --bg: 060e18; --panel: 0b1626; --line: 22394f; --txt: e8f0fb; --dim: 93abc6; --amber: f2a65a; --green: 7fd6a2;";
    expect(plainTextAutomationPreview(truncatedStyle)).toBe("");

    const mixed = "自检完成，已整理 24 主题。 <div style=\"background:var(--surface…";
    expect(plainTextAutomationPreview(mixed)).toBe("自检完成，已整理 24 主题。");
  });
});

describe("completion policy and workbench inbox partitioning", () => {
  const baseRun = (overrides: Partial<AutomationRunRecord>): AutomationRunRecord => ({
    id: "r1",
    taskId: "t1",
    taskName: "每日新闻日报",
    agentId: "a1",
    agentName: "助手",
    sessionId: "s1",
    startedAt: 1_000,
    durationMs: 3_000,
    status: "ok",
    trigger: "cron",
    reviewState: "pending",
    ...overrides
  });

  it("infers sensible default policies when not explicitly configured", () => {
    expect(inferAutomationCompletionPolicy({ trigger: "cron", taskName: "AI每日新闻日报" })).toBe("briefing");
    expect(inferAutomationCompletionPolicy({ trigger: "cron", taskName: "记忆整理·每日（自删自改，无需审核）" })).toBe("silent");
    expect(inferAutomationCompletionPolicy({ trigger: "cron", taskName: "每日巡检", changedFileCount: 2 })).toBe("review");
    expect(inferAutomationCompletionPolicy({ trigger: "dispatch", taskName: "提交改动" })).toBe("review");
    expect(inferAutomationCompletionPolicy({ explicit: "silent", trigger: "dispatch", changedFileCount: 5 })).toBe("silent");
  });

  it("partitions runs cleanly: deduplicates older briefings, silences self-maintenance, isolates failures", () => {
    const tasks: AutomationTask[] = [
      {
        id: "t-news",
        name: "AI每日新闻日报",
        kind: "schedule",
        schedule: CRON,
        prompt: "news",
        agentId: "a1",
        accessMode: "full",
        enabled: true,
        createdAt: 1
      },
      {
        id: "t-mem",
        name: "记忆整理·每日（自删自改，无需审核）",
        kind: "schedule",
        schedule: CRON,
        prompt: "mem",
        agentId: "a1",
        accessMode: "full",
        enabled: true,
        createdAt: 1
      }
    ];
    const runs: AutomationRunRecord[] = [
      baseRun({ id: "news-old", taskId: "t-news", taskName: "AI每日新闻日报", startedAt: 1_000 }),
      baseRun({ id: "news-new", taskId: "t-news", taskName: "AI每日新闻日报", startedAt: 2_000 }),
      baseRun({ id: "mem-ok", taskId: "t-mem", taskName: "记忆整理·每日（自删自改，无需审核）", startedAt: 3_000 }),
      baseRun({ id: "aborted-1", taskId: "t-disp", taskName: "未提交改动", trigger: "dispatch", status: "aborted", startedAt: 4_000 }),
      baseRun({
        id: "review-1",
        taskId: "t-code",
        taskName: "修复构建",
        trigger: "dispatch",
        changedFiles: [{ path: "src/index.ts", status: "modified" }],
        startedAt: 5_000
      })
    ];

    const parts = partitionWorkbenchRuns(runs, tasks);
    expect(parts.attention.map((r) => r.id)).toEqual(["aborted-1"]);
    expect(parts.review.map((r) => r.id)).toEqual(["review-1"]);
    expect(parts.briefing.map((r) => r.id)).toEqual(["news-new"]);
    expect(parts.archived.map((r) => r.id)).toEqual(["mem-ok", "news-old"]);
    // 全局角标只计 attention + review，不把日报简报算成红点
    expect(parts.attentionCount).toBe(2);
    expect(classifyWorkbenchRun(runs[2]!)).toBe("archived");
  });
});

describe("isDispatchTask", () => {
  it("identifies dispatch tasks only when kind === 'dispatch'", () => {
    expect(isDispatchTask({ kind: "dispatch", schedule: AT })).toBe(true);
    expect(isDispatchTask({ kind: "schedule", schedule: CRON })).toBe(false);
    expect(isDispatchTask({ schedule: CRON })).toBe(false);
  });
});

describe("buildResumeCheckpointSummary & detectAutomationNoChange", () => {
  it("summarizes completed/pending todos and changed files for resume checkpoints", () => {
    const summary = buildResumeCheckpointSummary(
      [
        { content: "同步远端 main", status: "completed" },
        { content: "下载安装包", status: "in_progress" },
        { content: "静默安装", status: "pending" }
      ],
      [{ path: "package.json" }, { path: "docs/迭代记录.md" }]
    );
    expect(summary).toContain("已完成（1）：同步远端 main");
    expect(summary).toContain("待完成（2）：[进行中] 下载安装包；静默安装");
    expect(summary).toContain("已触碰文件（2）：package.json, docs/迭代记录.md");
    expect(buildResumeCheckpointSummary([])).toBe("");
  });

  it("conservatively detects no-change watch runs and refuses alerts or file edits", () => {
    expect(detectAutomationNoChange({ status: "ok", changedFileCount: 0, workerOutcome: "dropped" })).toBe(true);
    expect(detectAutomationNoChange({ status: "ok", changedFileCount: 0, rawText: "[NO_CHANGE]\n本轮无新 issue" })).toBe(true);
    expect(detectAutomationNoChange({ status: "ok", changedFileCount: 0, preview: "今日无新 issue 动态" })).toBe(true);
    expect(detectAutomationNoChange({ status: "ok", changedFileCount: 1, rawText: "[NO_CHANGE]" })).toBe(false);
    expect(detectAutomationNoChange({ status: "ok", changedFileCount: 0, preview: "今日无新动态但存在报错需处理" })).toBe(false);
    expect(detectAutomationNoChange({ status: "error", changedFileCount: 0, preview: "今日无新动态" })).toBe(false);
    expect(detectAutomationNoChange({ status: "ok", changedFileCount: 0, workerOutcome: "partial", rawText: "[NO_CHANGE]" })).toBe(false);
  });
});
