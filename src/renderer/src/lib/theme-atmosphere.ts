import type { RuntimeSnapshot, SessionSummary } from "../../../shared/protocol";

export type LiveAiPhase = "idle" | "thinking" | "tooling" | "streaming";
export type AiPhase = LiveAiPhase | "settled-ok" | "settled-error";
export type BgActivity = "idle" | "running" | "attention";

export const AI_PHASE_SETTLE_PULSE_MS = 2400;

/**
 * Derive the current live phase of the active session as a primitive string so
 * Zustand `Object.is` skips re-rendering App while streaming frames keep arriving
 * within the same phase. Zero allocations.
 */
export function deriveLiveAiPhase(
  snapshot: Pick<RuntimeSnapshot, "busy" | "turnTiming" | "executions" | "messages">
): LiveAiPhase {
  if (!(snapshot.busy && snapshot.turnTiming && snapshot.turnTiming.completedAt === undefined)) {
    return "idle";
  }

  for (let index = snapshot.executions.length - 1; index >= 0; index -= 1) {
    if (snapshot.executions[index]?.status === "running") {
      return "tooling";
    }
  }

  const lastMessage = snapshot.messages[snapshot.messages.length - 1];
  if (lastMessage?.role === "assistant" && lastMessage.blocks.length > 0) {
    const lastBlock = lastMessage.blocks[lastMessage.blocks.length - 1];
    if (lastBlock?.type === "text" && lastBlock.text.length > 0) {
      return "streaming";
    }
    if (lastBlock?.type === "thinking" || lastBlock?.type === "tool-call") {
      return "thinking";
    }
  }

  return snapshot.turnTiming.answerStartedAt !== undefined ? "streaming" : "thinking";
}

export function resolveSettledAiPhase(input: {
  error?: string;
  sessionRunStatus?: SessionSummary["runStatus"];
  lastMessageAborted?: boolean;
  completedAt?: number;
}): "settled-ok" | "settled-error" | undefined {
  if (Boolean(input.error) || input.sessionRunStatus === "failed") {
    return "settled-error";
  }
  if (input.lastMessageAborted || input.sessionRunStatus === "aborted") {
    return undefined;
  }
  if (input.completedAt !== undefined || input.sessionRunStatus === "completed") {
    return "settled-ok";
  }
  return "settled-ok";
}

export function deriveBgActivity(input: {
  activeSessionId?: string;
  sessions: readonly SessionSummary[];
  permissionsCount: number;
  questionsCount: number;
  personalPendingApprovalCount: number;
  automationActiveCount: number;
  automationQueuedCount: number;
  automationRunning: boolean;
  teamRunning: boolean;
}): BgActivity {
  if (
    input.permissionsCount > 0 ||
    input.questionsCount > 0 ||
    input.personalPendingApprovalCount > 0 ||
    input.sessions.some((session) => session.id !== input.activeSessionId && session.runStatus === "failed")
  ) {
    return "attention";
  }

  if (
    input.sessions.some((session) => session.id !== input.activeSessionId && session.runStatus === "running") ||
    input.automationActiveCount > 0 ||
    input.automationQueuedCount > 0 ||
    input.automationRunning ||
    input.teamRunning
  ) {
    return "running";
  }

  return "idle";
}
