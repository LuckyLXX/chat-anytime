import { describe, expect, it } from "vitest";
import { isAutomationSessionSummary, isPersonalSessionSummary, normalizeSessionOrigin } from "./session-origin.js";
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
