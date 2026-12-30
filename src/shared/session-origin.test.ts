import { describe, expect, it } from "vitest";
import {
  classifyPersonalSessionRole,
  isAutomationSessionSummary,
  isBackgroundAutomationRun,
  isPersonalSessionSummary,
  isViewingPersonalMainSession,
  normalizeSessionOrigin
} from "./session-origin.js";
import { PERSONAL_BUILTIN_AGENT_ID } from "./personal.js";

describe("normalizeSessionOrigin", () => {
  it("keeps a valid automation marker and trims its fields", () => {
    expect(normalizeSessionOrigin({ kind: "automation", taskId: " task-1 ", taskName: " 日报 ", runId: " run-1 " }))
      .toEqual({ kind: "automation", taskId: "task-1", taskName: "日报", runId: "run-1" });
  });

  it("rejects malformed markers instead of poisoning the session summary", () => {
    expect(normalizeSessionOrigin(undefined)).toBeUndefined();
    expect(normalizeSessionOrigin({ kind: "automation" })).toBeUndefined();
    expect(normalizeSessionOrigin({ kind: "automation", taskId: "  " })).toBeUndefined();
    expect(normalizeSessionOrigin({ kind: "other", taskId: "task-1" })).toBeUndefined();
  });

  it("preserves personal role and directAgentId while staying backward-compatible with bare personal origin", () => {
    expect(normalizeSessionOrigin({ kind: "personal" })).toEqual({ kind: "personal" });
    expect(normalizeSessionOrigin({ kind: "personal", role: "main" })).toEqual({ kind: "personal", role: "main" });
    expect(normalizeSessionOrigin({ kind: "personal", role: "side", directAgentId: " coder " })).toEqual({
      kind: "personal",
      role: "side",
      directAgentId: "coder"
    });
    expect(normalizeSessionOrigin({ kind: "personal", role: "invalid" })).toEqual({ kind: "personal" });
  });
});

describe("classifyPersonalSessionRole", () => {
  it("partitions current main, side threads, and past mainlines cleanly", () => {
    const mainPath = "D:/agent/personal-home/main-today.jsonl";
    expect(classifyPersonalSessionRole({ path: "d:\\agent\\personal-home\\main-today.jsonl", origin: { kind: "personal", role: "main" } }, mainPath)).toBe("main");
    expect(classifyPersonalSessionRole({ path: "D:/agent/personal-home/side-1.jsonl", origin: { kind: "personal", role: "side" } }, mainPath)).toBe("side");
    expect(classifyPersonalSessionRole({ path: "D:/agent/personal-home/main-yesterday.jsonl", origin: { kind: "personal" } }, mainPath)).toBe("past-main");
    expect(classifyPersonalSessionRole({ path: "D:/agent/personal-home/main-yesterday.jsonl", origin: { kind: "personal", role: "main" } }, mainPath)).toBe("past-main");
  });
});

describe("isAutomationSessionSummary", () => {
  it("recognizes the persistent origin marker and the legacy title prefix", () => {
    expect(isAutomationSessionSummary({ title: "任意标题", origin: { kind: "automation", taskId: "task-1" } })).toBe(true);
    expect(isAutomationSessionSummary({ title: "自动化 · 旧日报" })).toBe(true);
    expect(isAutomationSessionSummary({ title: "普通话题" })).toBe(false);
  });
});

describe("isPersonalSessionSummary", () => {
  it("recognizes personal origin, builtin concierge agentId, and mainSessionPath fallback", () => {
    expect(isPersonalSessionSummary({ origin: { kind: "personal" } })).toBe(true);
    expect(isPersonalSessionSummary({ origin: undefined, agentId: PERSONAL_BUILTIN_AGENT_ID })).toBe(true);
    expect(isPersonalSessionSummary({ origin: undefined, agentId: "custom", path: "D:\\sessions\\main.jsonl" }, "d:/sessions/main.jsonl")).toBe(true);
    expect(isPersonalSessionSummary({ origin: undefined, agentId: "default", path: "D:/sessions/other.jsonl" }, "D:/sessions/main.jsonl")).toBe(false);
    expect(isPersonalSessionSummary({ origin: { kind: "automation", taskId: "t1" }, agentId: "coder" })).toBe(false);
  });
});

describe("isBackgroundAutomationRun", () => {
  it("excludes session-bound reminder deliveries while keeping background runs", () => {
    expect(isBackgroundAutomationRun({ deliveryMode: "session", status: "delivered" })).toBe(false);
    expect(isBackgroundAutomationRun({ deliveryMode: "session", status: "error" })).toBe(false);
    expect(isBackgroundAutomationRun({ status: "delivered" })).toBe(false);
    expect(isBackgroundAutomationRun({ deliveryMode: "background", status: "ok" })).toBe(true);
    expect(isBackgroundAutomationRun({ status: "ok" })).toBe(true);
    expect(isBackgroundAutomationRun({ status: "error" })).toBe(true);
  });
});

describe("isViewingPersonalMainSession", () => {
  it("keeps Personal sessions as main even after a session-bound scheduled reminder delivers into them", () => {
    // 复现：总控会话里创建定时提醒，到点投递后 automationRuns 命中同 sessionId，仍应视为总控主线（不弹「返回总控」）。
    expect(isViewingPersonalMainSession({
      personalModeActive: true,
      activeAgentId: PERSONAL_BUILTIN_AGENT_ID,
      activeSessionFile: "D:\\agent\\personal-home\\main.jsonl",
      activeSessionSummary: {
        origin: { kind: "personal" },
        agentId: PERSONAL_BUILTIN_AGENT_ID,
        path: "D:\\agent\\personal-home\\main.jsonl"
      },
      mainSessionPath: "D:/agent/personal-home/main.jsonl",
      hasRecentRun: true
    })).toBe(true);

    // 新建总控会话尚未进摘要列表时，仍靠内置总控角色 id 或 mainSessionPath 识别。
    expect(isViewingPersonalMainSession({
      personalModeActive: true,
      activeAgentId: PERSONAL_BUILTIN_AGENT_ID,
      hasRecentRun: true
    })).toBe(true);

    expect(isViewingPersonalMainSession({
      personalModeActive: true,
      activeAgentId: "custom-butler",
      activeSessionFile: "D:\\sessions\\butler-main.jsonl",
      mainSessionPath: "d:/sessions/butler-main.jsonl",
      hasRecentRun: true
    })).toBe(true);
  });

  it("still marks background worker or non-personal sessions as non-main so '返回总控' shows", () => {
    expect(isViewingPersonalMainSession({
      personalModeActive: true,
      activeAgentId: "coder",
      activeSessionFile: "D:\\sessions\\worker-1.jsonl",
      activeSessionSummary: {
        origin: { kind: "automation", taskId: "task-1" },
        agentId: "coder",
        path: "D:\\sessions\\worker-1.jsonl"
      },
      mainSessionPath: "D:\\agent\\personal-home\\main.jsonl",
      hasRecentRun: true
    })).toBe(false);

    expect(isViewingPersonalMainSession({
      personalModeActive: true,
      activeAgentId: "coder",
      activeSessionFile: "D:\\sessions\\eng-chat.jsonl",
      activeSessionSummary: {
        origin: undefined,
        agentId: "coder",
        path: "D:\\sessions\\eng-chat.jsonl"
      },
      mainSessionPath: "D:\\agent\\personal-home\\main.jsonl",
      hasRecentRun: true
    })).toBe(false);

    expect(isViewingPersonalMainSession({
      personalModeActive: true,
      activeAgentId: "coder",
      hasActiveQueueTask: true
    })).toBe(false);
  });

  it("returns true outside Personal mode", () => {
    expect(isViewingPersonalMainSession({
      personalModeActive: false,
      activeAgentId: "coder",
      hasRecentRun: true
    })).toBe(true);
  });
});
