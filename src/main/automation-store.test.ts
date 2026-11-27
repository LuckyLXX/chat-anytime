import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  automationConfigPath,
  automationPathFor,
  deleteAutomation,
  normalizeAutomation,
  readAllAutomations,
  readAutomation,
  readAutomationConfig,
  recordAutomationRun,
  resolveAutomationAgent,
  toggleAutomation,
  upsertAutomation,
  writeAutomation,
  writeAutomationConfig
} from "./automation-store.js";
import type { AgentProfile, AutomationTask } from "../shared/protocol.js";
import { defaultTools } from "./settings.js";
import { dirname } from "node:path";

let dir: string;
let agentDir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-automation-"));
  agentDir = join(dir, "agent");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeTask(overrides: Partial<AutomationTask> = {}): AutomationTask {
  return {
    id: "task-1",
    name: "每日巡检",
    schedule: { kind: "cron", cron: "0 9 * * 1-5" },
    prompt: "巡检仓库并汇报",
    agentId: "default",
    accessMode: "full",
    enabled: true,
    createdAt: 1000,
    ...overrides
  };
}

describe("automationPathFor", () => {
  it("scopes the store under pidesktop-automation/<agentId>.json", () => {
    expect(automationPathFor(agentDir, "alice")).toBe(join(agentDir, "pidesktop-automation", "alice.json"));
  });
});

describe("normalizeAutomation", () => {
  it("requires name, prompt and a valid cron; drops invalid entries", () => {
    expect(normalizeAutomation({ name: "", prompt: "x", schedule: { cron: "0 9 * * *" } })).toBeUndefined();
    expect(normalizeAutomation({ name: "x", prompt: "", schedule: { cron: "0 9 * * *" } })).toBeUndefined();
    expect(normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "not a cron" } })).toBeUndefined();
    expect(normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "0 9 * * *" } })).toBeDefined();
  });

  it("defaults accessMode to full, enabled to true, and agents to default", () => {
    const task = normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "0 9 * * *" } });
    expect(task?.accessMode).toBe("full");
    expect(task?.enabled).toBe(true);
    expect(task?.agentId).toBe("default");
  });

  it("generates an id when missing and keeps a provided one", () => {
    const generated = normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "0 9 * * *" } });
    expect(generated?.id).toBeTruthy();
    const withId = normalizeAutomation({ id: "keep", name: "x", prompt: "y", schedule: { cron: "0 9 * * *" } });
    expect(withId?.id).toBe("keep");
  });

  it("validates the model shape and drops malformed models", () => {
    const good = normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "0 9 * * *" }, model: { provider: "p", id: "m" } });
    expect(good?.model).toEqual({ provider: "p", id: "m" });
    const bad = normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "0 9 * * *" }, model: { provider: "", id: "m" } });
    expect(bad?.model).toBeUndefined();
  });

  it("drops an invalid timezone (avoids silent never-fire) but keeps the cron", () => {
    const bad = normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "0 9 * * *", timezone: "Bad/Zone" } });
    expect(bad?.schedule.kind === "cron" ? bad.schedule.timezone : undefined).toBeUndefined();
    const good = normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "0 9 * * *", timezone: "Asia/Shanghai" } });
    expect(good?.schedule.kind === "cron" ? good.schedule.timezone : undefined).toBe("Asia/Shanghai");
  });

  it("trims whitespace and carries a bare timezone when present", () => {
    const task = normalizeAutomation({ name: "  x  ", prompt: "  y  ", schedule: { cron: " 0 9 * * * ", timezone: "Asia/Shanghai" } });
    expect(task?.name).toBe("x");
    expect(task?.prompt).toBe("y");
    expect(task?.schedule).toEqual({ kind: "cron", cron: "0 9 * * *", timezone: "Asia/Shanghai" });
  });
});

describe("readAllAutomations", () => {
  it("merges tasks from every agent file, sorted by agentId then createdAt", () => {
    const agentDir = join(dir, "multi-agent");
    upsertAutomation(automationPathFor(agentDir, "alice"), makeTask({ id: "a-1", agentId: "alice", createdAt: 500 }));
    upsertAutomation(automationPathFor(agentDir, "bob"), makeTask({ id: "b-1", agentId: "bob", createdAt: 100 }));
    upsertAutomation(automationPathFor(agentDir, "alice"), makeTask({ id: "a-2", agentId: "alice", createdAt: 200 }));
    expect(readAllAutomations(agentDir).map((task) => task.id)).toEqual(["a-2", "a-1", "b-1"]);
  });

  it("returns an empty list when the directory is missing or empty", () => {
    expect(readAllAutomations(join(dir, "no-dir"))).toEqual([]);
    expect(readAllAutomations(join(dir, "empty-dir"))).toEqual([]);
  });
});

describe("read/write/upsert/delete/toggle/record", () => {
  it("round-trips tasks through the JSON file (atomic write)", () => {
    const file = automationPathFor(agentDir, "default");
    writeAutomation(file, [makeTask()]);
    expect(readAutomation(file)).toEqual([makeTask()]);
    const raw = JSON.parse(readFileSync(file, "utf8")) as { tasks: AutomationTask[] };
    expect(raw.tasks).toHaveLength(1);
  });

  it("returns an empty list for a missing/corrupt file", () => {
    const file = automationPathFor(agentDir, "default");
    expect(readAutomation(file)).toEqual([]);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{ not json", "utf8");
    expect(readAutomation(file)).toEqual([]);
  });

  it("upserts by id (append new, overwrite existing) and returns the list", () => {
    const file = automationPathFor(agentDir, "default");
    const first = upsertAutomation(file, makeTask());
    expect(first).toHaveLength(1);
    const updated = upsertAutomation(file, { ...makeTask(), name: "改名" });
    expect(updated).toHaveLength(1);
    expect(updated[0]!.name).toBe("改名");
  });

  it("deletes by id", () => {
    const file = automationPathFor(agentDir, "default");
    upsertAutomation(file, makeTask());
    const rest = deleteAutomation(file, "task-1");
    expect(rest).toEqual([]);
    expect(readAutomation(file)).toEqual([]);
  });

  it("toggles enabled", () => {
    const file = automationPathFor(agentDir, "default");
    upsertAutomation(file, makeTask());
    const toggled = toggleAutomation(file, "task-1", false);
    expect(toggled[0]!.enabled).toBe(false);
  });

  it("records a run summary", () => {
    const file = automationPathFor(agentDir, "default");
    upsertAutomation(file, makeTask());
    const run = { sessionId: "sess-1", startedAt: 2000, status: "ok" as const, preview: "完成" };
    const updated = recordAutomationRun(file, "task-1", run);
    expect(updated[0]!.lastRun).toEqual(run);
  });

  it("keeps the aborted status through a store round-trip (不塌成 error)", () => {
    const file = automationPathFor(agentDir, "default");
    upsertAutomation(file, makeTask());
    const run = { sessionId: "sess-1", startedAt: 2000, status: "aborted" as const, error: "This operation was aborted" };
    recordAutomationRun(file, "task-1", run);
    // 重新读取（normalizeAutomation 走一遍）：aborted 必须原样保住。
    expect(readAutomation(file)[0]!.lastRun?.status).toBe("aborted");
  });

  it("normalizes legacy/corrupt entries on read", () => {
    const file = automationPathFor(agentDir, "default");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ tasks: [makeTask(), { name: "bad" }] }), "utf8");
    expect(readAutomation(file)).toEqual([makeTask()]);
  });
});

describe("resolveAutomationAgent", () => {
  const agent = (id: string, archived = false): AgentProfile => ({
    id,
    name: id,
    description: "",
    systemPrompt: "",
    divMode: "off",
    defaultThinkingLevel: "medium",
    tools: defaultTools(),
    archived
  });

  it("resolves the matching unarchived agent", () => {
    const list = [agent("a"), agent("b")];
    expect(resolveAutomationAgent(list, "b")?.id).toBe("b");
  });

  it("returns undefined for archived agents", () => {
    const list = [agent("a"), agent("b", true)];
    expect(resolveAutomationAgent(list, "b")).toBeUndefined();
  });

  it("returns undefined for unknown ids and empty lists", () => {
    expect(resolveAutomationAgent([agent("a")], "zzz")).toBeUndefined();
    expect(resolveAutomationAgent([], "a")).toBeUndefined();
  });
});

/**
 * 2026-10-21：一次性调度与会话绑定。
 * - 旧数据 `{cron}` 补 kind；
 * - after 缺 scheduledAt 时按 createdAt + afterSeconds 补齐；
 * - 非法 at/after 丢弃；
 * - 会话字段 round-trip；
 * - recordAutomationRun 的 completeOneShot 会把任务置为已完成。
 */
describe("normalizeAutomation one-shot + session fields", () => {
  it("upgrades legacy cron schedules to the discriminated union", () => {
    const task = normalizeAutomation({ name: "x", prompt: "y", schedule: { cron: "0 9 * * *" } });
    expect(task?.schedule).toEqual({ kind: "cron", cron: "0 9 * * *" });
  });

  it("round-trips an after task and fills scheduledAt from createdAt", () => {
    const task = normalizeAutomation({
      name: "x",
      prompt: "y",
      createdAt: 1_000,
      schedule: { kind: "after", afterSeconds: 300 }
    });
    expect(task?.schedule).toEqual({ kind: "after", afterSeconds: 300, scheduledAt: 301_000 });
  });

  it("keeps an explicit scheduledAt and session binding", () => {
    const task = normalizeAutomation({
      id: "task-2",
      name: "检查后台任务",
      prompt: "看看跑完没",
      schedule: { kind: "at", scheduledAt: 500_000 },
      sessionId: "sess-1",
      sessionPath: "C:/agent/chatanytime-sessions/default/abc/x.jsonl",
      sessionTitle: "分析任务",
      workspace: "C:/work"
    });
    expect(task?.schedule).toEqual({ kind: "at", scheduledAt: 500_000 });
    expect(task?.sessionId).toBe("sess-1");
    expect(task?.sessionTitle).toBe("分析任务");
    expect(task?.sessionPath).toContain("x.jsonl");
  });

  it("drops invalid one-shot rules and relative session paths", () => {
    expect(normalizeAutomation({ name: "x", prompt: "y", schedule: { kind: "at" } })).toBeUndefined();
    expect(normalizeAutomation({ name: "x", prompt: "y", schedule: { kind: "after", afterSeconds: 0 } })).toBeUndefined();
    const task = normalizeAutomation({
      name: "x", prompt: "y", schedule: { kind: "at", scheduledAt: 1 }, sessionPath: "relative/x.jsonl"
    });
    expect(task?.sessionPath).toBeUndefined();
  });

  it("keeps delivered as a lastRun status", () => {
    const task = normalizeAutomation({
      name: "x", prompt: "y", schedule: { kind: "at", scheduledAt: 1 },
      lastRun: { sessionId: "s", startedAt: 1, status: "delivered", preview: "已投递" }
    });
    expect(task?.lastRun?.status).toBe("delivered");
  });

  it("forces completed one-shot tasks to disabled", () => {
    const task = normalizeAutomation({
      name: "x", prompt: "y", schedule: { kind: "at", scheduledAt: 1 }, enabled: true, completedAt: 2
    });
    expect(task?.enabled).toBe(false);
    expect(task?.completedAt).toBe(2);
  });
});

describe("recordAutomationRun completeOneShot", () => {
  it("marks a one-shot complete and disables it", () => {
    const file = automationPathFor(agentDir, "default");
    const task = makeTask({ schedule: { kind: "at", scheduledAt: 9_999 } });
    upsertAutomation(file, task);
    const run = { sessionId: "sess-1", startedAt: 2_000, status: "delivered" as const, preview: "已投递" };
    const updated = recordAutomationRun(file, "task-1", run, { completeOneShot: true, completedAt: 2_100 });
    expect(updated[0]!.lastRun).toEqual(run);
    expect(updated[0]!.enabled).toBe(false);
    expect(updated[0]!.completedAt).toBe(2_100);
  });

  it("does not disable recurring cron tasks", () => {
    const file = automationPathFor(agentDir, "default");
    upsertAutomation(file, makeTask());
    const run = { sessionId: "sess-1", startedAt: 2_000, status: "ok" as const };
    const updated = recordAutomationRun(file, "task-1", run, { completeOneShot: true });
    expect(updated[0]!.enabled).toBe(true);
    expect(updated[0]!.completedAt).toBeUndefined();
  });
});

describe("automation config & workbench fields", () => {
  it("round-trips global config in pidesktop-automation/config.json and excludes it from readAllAutomations", () => {
    expect(automationConfigPath(agentDir)).toBe(join(agentDir, "pidesktop-automation", "config.json"));
    expect(readAutomationConfig(agentDir)).toEqual({ maxConcurrent: 2, defaultTimeoutMinutes: 30 });

    const saved = writeAutomationConfig(agentDir, { maxConcurrent: 4, defaultTimeoutMinutes: 60 });
    expect(saved).toEqual({ maxConcurrent: 4, defaultTimeoutMinutes: 60 });
    expect(readAutomationConfig(agentDir)).toEqual({ maxConcurrent: 4, defaultTimeoutMinutes: 60 });

    upsertAutomation(automationPathFor(agentDir, "default"), makeTask({ id: "t-1" }));
    expect(readAllAutomations(agentDir).map((t) => t.id)).toEqual(["t-1"]);
  });

  it("preserves and clamps workbench execution fields in normalizeAutomation", () => {
    const task = normalizeAutomation({
      name: "巡检",
      prompt: "检查仓库",
      schedule: { kind: "cron", cron: "0 9 * * *" },
      kind: "dispatch",
      teamMode: true,
      timeoutMinutes: 45,
      maxRetries: 2,
      sessionPolicy: "daily",
      misfirePolicy: "catchup"
    });
    expect(task).toMatchObject({
      kind: "dispatch",
      teamMode: true,
      timeoutMinutes: 45,
      maxRetries: 2,
      sessionPolicy: "daily",
      misfirePolicy: "catchup"
    });

    const clamped = normalizeAutomation({
      name: "边界",
      prompt: "测试",
      schedule: { kind: "cron", cron: "0 9 * * *" },
      kind: "invalid",
      teamMode: false,
      timeoutMinutes: 9999,
      maxRetries: 10,
      sessionPolicy: "new",
      misfirePolicy: "skip"
    });
    expect(clamped?.kind).toBeUndefined();
    expect(clamped?.teamMode).toBeUndefined();
    expect(clamped?.timeoutMinutes).toBe(1440);
    expect(clamped?.maxRetries).toBe(3);
    expect(clamped?.sessionPolicy).toBe("new");
    expect(clamped?.misfirePolicy).toBe("skip");
  });
});
