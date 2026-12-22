import { describe, expect, it } from "vitest";
import type { ChatMessage, RuntimeSnapshot, SessionSummary, ToolExecution } from "../../../shared/protocol";
import { deriveBgActivity, deriveLiveAiPhase, resolveSettledAiPhase } from "./theme-atmosphere";

function makeSnapshot(
  overrides: Partial<Pick<RuntimeSnapshot, "busy" | "turnTiming" | "executions" | "messages">> = {}
): Pick<RuntimeSnapshot, "busy" | "turnTiming" | "executions" | "messages"> {
  return {
    busy: true,
    turnTiming: { startedAt: 1000 },
    executions: [],
    messages: [],
    ...overrides
  };
}

function makeExecution(status: ToolExecution["status"], id = "exec-1"): ToolExecution {
  return { id, name: "read", args: {}, status, startedAt: 1000 };
}

function makeAssistantMessage(blocks: ChatMessage["blocks"]): ChatMessage {
  return {
    id: "msg-1",
    role: "assistant",
    timestamp: 1000,
    blocks
  };
}

function makeSession(id: string, runStatus?: SessionSummary["runStatus"]): SessionSummary {
  return {
    id,
    path: `/sessions/${id}.jsonl`,
    workspace: "/workspace",
    agentId: "default",
    title: id,
    modifiedAt: 1000,
    messageCount: 1,
    ...(runStatus ? { runStatus } : {})
  };
}

describe("deriveLiveAiPhase", () => {
  it("returns idle when not busy, missing turnTiming, or already completed", () => {
    expect(deriveLiveAiPhase(makeSnapshot({ busy: false }))).toBe("idle");
    expect(deriveLiveAiPhase(makeSnapshot({ turnTiming: undefined }))).toBe("idle");
    expect(deriveLiveAiPhase(makeSnapshot({ turnTiming: { startedAt: 1000, completedAt: 2000 } }))).toBe("idle");
  });

  it("prioritizes tooling when any execution is running", () => {
    expect(
      deriveLiveAiPhase(
        makeSnapshot({
          turnTiming: { startedAt: 1000, answerStartedAt: 1200 },
          executions: [makeExecution("completed", "e1"), makeExecution("running", "e2")],
          messages: [makeAssistantMessage([{ type: "text", text: "checking" }])]
        })
      )
    ).toBe("tooling");
  });

  it("returns streaming when last assistant block has non-empty text", () => {
    expect(
      deriveLiveAiPhase(
        makeSnapshot({
          executions: [makeExecution("completed")],
          messages: [makeAssistantMessage([{ type: "thinking", text: "plan" }, { type: "text", text: "hello" }])]
        })
      )
    ).toBe("streaming");
  });

  it("returns thinking when last assistant block is thinking or tool-call after tools finish", () => {
    expect(
      deriveLiveAiPhase(
        makeSnapshot({
          messages: [makeAssistantMessage([{ type: "thinking", text: "hmm" }])]
        })
      )
    ).toBe("thinking");

    expect(
      deriveLiveAiPhase(
        makeSnapshot({
          executions: [makeExecution("completed")],
          messages: [
            makeAssistantMessage([
              { type: "text", text: "calling tool" },
              { type: "tool-call", id: "tc-1", name: "read", arguments: {} }
            ])
          ]
        })
      )
    ).toBe("thinking");
  });

  it("falls back to streaming when answerStartedAt is set without text block yet, else thinking", () => {
    expect(deriveLiveAiPhase(makeSnapshot({ turnTiming: { startedAt: 1000 } }))).toBe("thinking");
    expect(deriveLiveAiPhase(makeSnapshot({ turnTiming: { startedAt: 1000, answerStartedAt: 1100 } }))).toBe("streaming");
    expect(
      deriveLiveAiPhase(
        makeSnapshot({
          turnTiming: { startedAt: 1000, answerStartedAt: 1100 },
          messages: [makeAssistantMessage([{ type: "text", text: "" }])]
        })
      )
    ).toBe("streaming");
  });
});

describe("resolveSettledAiPhase", () => {
  it("returns settled-error when error string or session error status is present", () => {
    expect(resolveSettledAiPhase({ error: "boom" })).toBe("settled-error");
    expect(resolveSettledAiPhase({ sessionRunStatus: "failed" })).toBe("settled-error");
  });

  it("returns undefined when aborted by user", () => {
    expect(resolveSettledAiPhase({ lastMessageAborted: true })).toBeUndefined();
    expect(resolveSettledAiPhase({ sessionRunStatus: "aborted" })).toBeUndefined();
  });

  it("returns settled-ok on normal completion", () => {
    expect(resolveSettledAiPhase({ completedAt: 2000 })).toBe("settled-ok");
    expect(resolveSettledAiPhase({ sessionRunStatus: "completed" })).toBe("settled-ok");
    expect(resolveSettledAiPhase({})).toBe("settled-ok");
  });
});

describe("deriveBgActivity", () => {
  const baseInput = {
    activeSessionId: "s-active",
    sessions: [] as SessionSummary[],
    permissionsCount: 0,
    questionsCount: 0,
    personalPendingApprovalCount: 0,
    automationActiveCount: 0,
    automationQueuedCount: 0,
    automationRunning: false,
    teamRunning: false
  };

  it("returns idle when nothing runs or needs attention", () => {
    expect(deriveBgActivity({ ...baseInput, sessions: [makeSession("s-active", "running")] })).toBe("idle");
    expect(deriveBgActivity({ ...baseInput, sessions: [makeSession("s-active", "failed")] })).toBe("idle");
  });

  it("returns running for background sessions, automation, or team activity", () => {
    expect(deriveBgActivity({ ...baseInput, sessions: [makeSession("s-other", "running")] })).toBe("running");
    expect(deriveBgActivity({ ...baseInput, automationActiveCount: 1 })).toBe("running");
    expect(deriveBgActivity({ ...baseInput, automationQueuedCount: 2 })).toBe("running");
    expect(deriveBgActivity({ ...baseInput, automationRunning: true })).toBe("running");
    expect(deriveBgActivity({ ...baseInput, teamRunning: true })).toBe("running");
  });

  it("prioritizes attention over running", () => {
    expect(deriveBgActivity({ ...baseInput, teamRunning: true, permissionsCount: 1 })).toBe("attention");
    expect(deriveBgActivity({ ...baseInput, automationActiveCount: 1, questionsCount: 1 })).toBe("attention");
    expect(deriveBgActivity({ ...baseInput, automationRunning: true, personalPendingApprovalCount: 1 })).toBe("attention");
    expect(
      deriveBgActivity({
        ...baseInput,
        sessions: [makeSession("s-bg-run", "running"), makeSession("s-bg-err", "failed")]
      })
    ).toBe("attention");
  });
});
