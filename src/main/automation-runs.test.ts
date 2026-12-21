import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AutomationRunRecord } from "../shared/protocol.js";
import { appendAutomationRun, automationRunsPath, isInterruptedDispatchAlreadyRecorded, MAX_RUNS, normalizeAutomationRun, readAutomationRuns, updateAutomationRun, updateAutomationRunsBatch } from "./automation-runs.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-automation-runs-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeRun(overrides: Partial<AutomationRunRecord> = {}): AutomationRunRecord {
  return {
    id: "run-1",
    taskId: "task-1",
    taskName: "每日巡检",
    agentId: "default",
    agentName: "默认助手",
    sessionId: "sess-1",
    startedAt: 2000,
    durationMs: 60_000,
    status: "ok",
    trigger: "cron",
    ...overrides
  };
}

describe("automationRunsPath", () => {
  it("points at the shared full-agent runs.jsonl", () => {
    expect(automationRunsPath(dir)).toBe(join(dir, "pidesktop-automation", "runs.jsonl"));
  });
});

describe("normalizeAutomationRun", () => {
  it("accepts a complete valid record", () => {
    const record = makeRun({ startedAt: 1000, durationMs: 500, status: "error", trigger: "manual", modelId: "deepseek-v4", preview: "ok", error: "boom" });
    expect(normalizeAutomationRun(record)).toEqual(record);
  });

  it("drops entries missing required fields", () => {
    const base = makeRun();
    expect(normalizeAutomationRun({ ...base, id: "" })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, taskId: " " })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, taskName: undefined })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, agentId: "" })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, agentName: "" })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, sessionId: "" })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, startedAt: "2000" })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, startedAt: Number.NaN })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, durationMs: undefined })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, status: "running" })).toBeUndefined();
    expect(normalizeAutomationRun({ ...base, trigger: "hourly" })).toBeUndefined();
  });

  it("keeps optional fields only when non-empty strings", () => {
    const normalized = normalizeAutomationRun(makeRun({ modelId: "", preview: "text", error: "" }));
    expect(normalized?.modelId).toBeUndefined();
    expect(normalized?.preview).toBe("text");
    expect(normalized?.error).toBeUndefined();
  });

  it("returns undefined for non-objects and nulls", () => {
    expect(normalizeAutomationRun(null)).toBeUndefined();
    expect(normalizeAutomationRun("run")).toBeUndefined();
    expect(normalizeAutomationRun(42)).toBeUndefined();
  });

  it("accepts the aborted status (中止不是失败，与 ok/error 并列的第三态)", () => {
    const record = makeRun({ status: "aborted", error: "This operation was aborted" });
    expect(normalizeAutomationRun(record)).toEqual(record);
    expect(normalizeAutomationRun({ ...makeRun(), status: "cancelled" })).toBeUndefined();
  });

  it("accepts delivered and preserves deliveryMode (投递≠执行完成)", () => {
    const record = makeRun({ status: "delivered", deliveryMode: "session", preview: "已投递" });
    expect(normalizeAutomationRun(record)).toEqual(record);
  });
});

describe("readAutomationRuns", () => {
  it("returns an empty list for a missing or empty file", () => {
    expect(readAutomationRuns(dir)).toEqual([]);
  });

  it("parses lines and sorts by startedAt descending", () => {
    mkdirSync(dirname(automationRunsPath(dir)), { recursive: true });
    writeFileSync(automationRunsPath(dir), [
      JSON.stringify(makeRun({ id: "old", startedAt: 1000 })),
      JSON.stringify(makeRun({ id: "new", startedAt: 3000 })),
      JSON.stringify(makeRun({ id: "mid", startedAt: 2000 }))
    ].join("\n") + "\n", "utf8");
    expect(readAutomationRuns(dir).map((run) => run.id)).toEqual(["new", "mid", "old"]);
  });

  it("skips corrupt lines and invalid records without failing", () => {
    mkdirSync(dirname(automationRunsPath(dir)), { recursive: true });
    writeFileSync(automationRunsPath(dir), [
      "{ not json",
      JSON.stringify(makeRun({ id: "valid" })),
      JSON.stringify({ id: "bad", taskName: "no required fields" }),
      "   ",
      JSON.stringify(makeRun({ id: "second", startedAt: 5000 }))
    ].join("\n") + "\n", "utf8");
    expect(readAutomationRuns(dir).map((run) => run.id)).toEqual(["second", "valid"]);
  });
});

describe("appendAutomationRun", () => {
  it("appends a line and returns the full latest list", () => {
    const first = appendAutomationRun(dir, makeRun({ startedAt: 1000 }));
    expect(first.map((run) => run.id)).toEqual(["run-1"]);
    const second = appendAutomationRun(dir, makeRun({ id: "run-2", startedAt: 2000 }));
    expect(second.map((run) => run.id)).toEqual(["run-2", "run-1"]);
    const rawLines = readFileSync(automationRunsPath(dir), "utf8").split("\n").filter((line) => line.trim() !== "");
    expect(rawLines).toHaveLength(2);
  });

  it("trims to the latest MAX_RUNS entries when exceeded", () => {
    const start = Date.now();
    for (let index = 0; index < MAX_RUNS + 25; index += 1) {
      appendAutomationRun(dir, makeRun({ id: `run-${index}`, startedAt: start + index }));
    }
    const runs = readAutomationRuns(dir);
    expect(runs).toHaveLength(MAX_RUNS);
    // 保留的是 startedAt 最新的 200 条（即最后追加的 200 条）。
    const firstId = runs[0]!.id;
    expect(firstId).toBe(`run-${MAX_RUNS + 24}`);
    expect(runs.some((run) => run.id === "run-0")).toBe(false);
    // 裁剪后文件就是最新 200 条（坏行也会随裁剪被丢弃）。
    const rawLines = readFileSync(automationRunsPath(dir), "utf8").split("\n").filter((line) => line.trim() !== "");
    expect(rawLines).toHaveLength(MAX_RUNS);
  });

  it("keeps the file readable through the trim path (tmp+rename)", () => {
    for (let index = 0; index < MAX_RUNS + 3; index += 1) {
      appendAutomationRun(dir, makeRun({ id: `run-${index}`, startedAt: index }));
    }
    expect(readAutomationRuns(dir)).toHaveLength(MAX_RUNS);
    expect(readFileSync(automationRunsPath(dir), "utf8")).toContain("run-202");
  });
});
/**
 * skipped 态（2026-09-13 C1）：可观测性补位——用户发现「今天没跑」时，运行记录
 * 必须能区分「应用没开 / 被暂停 / 队列跳过」，而不是一片空白。
 */
describe("skipped run records", () => {
  const skipped = (overrides: Partial<AutomationRunRecord> = {}): AutomationRunRecord => {
    const { sessionId: _sessionId, ...base } = makeRun({ status: "skipped", durationMs: 0, skipReason: "应用未在计划时间运行（今日已错过该时间点）", ...overrides }) as AutomationRunRecord & { sessionId?: string };
    return base as AutomationRunRecord;
  };

  it("accepts a skipped record without a sessionId and keeps the reason", () => {
    const record = skipped();
    const normalized = normalizeAutomationRun(record);
    expect(normalized?.status).toBe("skipped");
    expect(normalized?.skipReason).toBe("应用未在计划时间运行（今日已错过该时间点）");
    expect(normalized?.sessionId).toBeUndefined();
  });

  it("still drops a non-skipped record without a sessionId", () => {
    // 放宽不能过度：普通运行没有会话仍是坏数据（回看入口会指向不存在的文件）。
    const { sessionId: _drop, ...withoutSession } = makeRun();
    expect(normalizeAutomationRun(withoutSession)).toBeUndefined();
  });

  it("round-trips a skipped record through the jsonl file", () => {
    appendAutomationRun(dir, skipped({ id: "run-skip", startedAt: 5000 }));
    appendAutomationRun(dir, makeRun({ id: "run-ok", startedAt: 6000 }));
    const runs = readAutomationRuns(dir);
    expect(runs.map((run) => run.id)).toEqual(["run-ok", "run-skip"]);
    expect(runs[1]?.skipReason).toContain("今日已错过");
    expect(runs[1]?.sessionId).toBeUndefined();
  });

  it("survives a MAX_RUNS trim alongside ordinary records", () => {
    for (let index = 0; index < MAX_RUNS + 5; index++) {
      appendAutomationRun(dir, index % 2 === 0 ? skipped({ id: `skip-${index}`, startedAt: 1000 + index }) : makeRun({ id: `ok-${index}`, startedAt: 1000 + index }));
    }
    const runs = readAutomationRuns(dir);
    expect(runs).toHaveLength(MAX_RUNS);
    expect(runs.some((run) => run.status === "skipped")).toBe(true);
    expect(runs.some((run) => run.status === "ok")).toBe(true);
  });
});

describe("review state, deliverables, and updateAutomationRun", () => {
  it("preserves reviewState, reviewedAt, round, feedback, and changedFiles through round-trip", () => {
    const record = makeRun({
      id: "run-review",
      reviewState: "pending",
      round: 2,
      feedback: "补上单测与对比表",
      changedFiles: [
        { path: "src/app.ts", status: "modified", added: 18, removed: 4, featured: true },
        { path: "src/new.ts", status: "added", added: 42, removed: 0 }
      ],
      deliverables: ["http://localhost:5173/report"]
    });
    appendAutomationRun(dir, record);
    const loaded = readAutomationRuns(dir)[0];
    expect(loaded).toEqual(record);
  });

  it("updates reviewState atomically in-place without dropping other runs", () => {
    appendAutomationRun(dir, makeRun({ id: "run-a", startedAt: 1000, reviewState: "pending" }));
    appendAutomationRun(dir, makeRun({ id: "run-b", startedAt: 2000, reviewState: "pending" }));

    const afterApprove = updateAutomationRun(dir, "run-b", { reviewState: "approved", reviewedAt: 5000 });
    expect(afterApprove.find((r) => r.id === "run-b")).toMatchObject({ reviewState: "approved", reviewedAt: 5000 });
    expect(afterApprove.find((r) => r.id === "run-a")?.reviewState).toBe("pending");

    const afterReject = updateAutomationRun(dir, "run-a", { reviewState: "reworked", reviewedAt: 6000, feedback: "再改一下样式" });
    expect(afterReject.find((r) => r.id === "run-a")).toMatchObject({ reviewState: "reworked", reviewedAt: 6000, feedback: "再改一下样式" });

    // 磁盘持久化验证
    const reread = readAutomationRuns(dir);
    expect(reread.find((r) => r.id === "run-b")?.reviewState).toBe("approved");
    expect(reread.find((r) => r.id === "run-a")?.reviewState).toBe("reworked");
  });

  it("preserves completionPolicy/reportedToPersonal and supports batch atomic review updates", () => {
    appendAutomationRun(dir, makeRun({ id: "b1", startedAt: 1000, reviewState: "pending", completionPolicy: "briefing", reportedToPersonal: true }));
    appendAutomationRun(dir, makeRun({ id: "b2", startedAt: 2000, reviewState: "pending", completionPolicy: "review" }));
    appendAutomationRun(dir, makeRun({ id: "b3", startedAt: 3000, reviewState: "pending", completionPolicy: "silent" }));

    const loaded = readAutomationRuns(dir);
    expect(loaded.find((r) => r.id === "b1")).toMatchObject({ completionPolicy: "briefing", reportedToPersonal: true });

    const batched = updateAutomationRunsBatch(dir, ["b1", "b2"], { reviewState: "approved", reviewedAt: 9000 });
    expect(batched.find((r) => r.id === "b1")?.reviewState).toBe("approved");
    expect(batched.find((r) => r.id === "b2")?.reviewState).toBe("approved");
    expect(batched.find((r) => r.id === "b3")?.reviewState).toBe("pending");
  });

  it("round-trips silentNoChange and deduplicates interrupted dispatches already settled", () => {
    appendAutomationRun(dir, makeRun({ id: "nc-1", taskId: "watch-1", sessionId: "sess-w1", startedAt: 100_000, silentNoChange: true, reviewState: "approved" }));
    expect(readAutomationRuns(dir)[0]?.silentNoChange).toBe(true);

    const existing = [makeRun({ id: "r1", taskId: "t1", sessionId: "s1", startedAt: 500_000 })];
    expect(isInterruptedDispatchAlreadyRecorded(existing, { taskId: "t1", sessionId: "s1", startedAt: 900_000 })).toBe(true);
    expect(isInterruptedDispatchAlreadyRecorded(existing, { taskId: "t1", sessionId: "other", startedAt: 560_000 })).toBe(true);
    expect(isInterruptedDispatchAlreadyRecorded(existing, { taskId: "t1", sessionId: "other", startedAt: 900_000 })).toBe(false);
    expect(isInterruptedDispatchAlreadyRecorded(existing, { taskId: "t2", sessionId: "s1", startedAt: 500_000 })).toBe(false);
  });
});
