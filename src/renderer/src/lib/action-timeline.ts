import type { ChatMessage, MessageBlock, ToolExecution } from "../../../shared/protocol";

export type ActionTimelineSegment =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool-call"; call: Extract<MessageBlock, { type: "tool-call" }> };

export interface ActionTimelineStats {
  thinkingCount: number;
  toolCount: number;
  failedCount: number;
  active: boolean;
  startedAt?: number;
  completedAt?: number;
}

/** Keep prose runs intact while preserving the model's think -> act order. */
export function actionTimelineSegments(message: ChatMessage, showThinking = true): ActionTimelineSegment[] {
  if (message.role !== "assistant") return [];
  const segments: ActionTimelineSegment[] = [];
  for (const block of message.blocks) {
    if (block.type === "thinking") {
      if (showThinking && block.text) segments.push({ type: "thinking", text: block.text });
      continue;
    }
    if (block.type === "tool-call") {
      segments.push({ type: "tool-call", call: block });
      continue;
    }
    if (block.type !== "text" || !block.text) continue;
    const previous = segments.at(-1);
    if (previous?.type === "text") previous.text += block.text;
    else segments.push({ type: "text", text: block.text });
  }
  return segments;
}

export function actionTimelineStats(segments: ActionTimelineSegment[], executions: ToolExecution[], processActive = false): ActionTimelineStats {
  const calls = segments.filter((segment): segment is Extract<ActionTimelineSegment, { type: "tool-call" }> => segment.type === "tool-call");
  const executionById = new Map(executions.map((execution) => [execution.id, execution]));
  const running = calls.some(({ call }) => executionById.get(call.id)?.status === "running");
  const times = calls
    .map(({ call }) => executionById.get(call.id))
    .filter((execution): execution is ToolExecution => execution !== undefined);
  const starts = times.map((execution) => execution.startedAt);
  const ends = times.map((execution) => execution.completedAt).filter((value): value is number => value !== undefined);
  return {
    thinkingCount: segments.filter((segment) => segment.type === "thinking").length,
    toolCount: calls.length,
    failedCount: times.filter((execution) => execution.status === "error").length,
    active: processActive || running,
    startedAt: starts.length ? Math.min(...starts) : undefined,
    completedAt: ends.length === times.length && ends.length ? Math.max(...ends) : undefined
  };
}

export function formatProcessDuration(startedAt: number, completedAt: number): string {
  const duration = Math.max(0, completedAt - startedAt);
  if (duration < 1000) return `${duration} 毫秒`;
  const seconds = Math.round(duration / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) return remainder ? `${minutes} 分 ${remainder} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  const minuteRemainder = minutes % 60;
  return minuteRemainder ? `${hours} 小时 ${minuteRemainder} 分` : `${hours} 小时`;
}

/**
 * 找出「当前最后一轮」里最新一条非控制 assistant 消息的下标。
 * 遇到 user 消息即停：下一轮用户消息发出后，绝不把上一轮的 assistant 当成当前轮回复。
 */
export function latestTurnAssistantIndex(messages: readonly ChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (!candidate) continue;
    if (candidate.role === "user") return -1;
    if (candidate.role === "assistant" && !candidate.control) return index;
  }
  return -1;
}

/**
 * 判定时间线中某条消息是否属于「当前正在活跃输出的回合」。
 * 必须同时满足：会话正忙、已进入本轮回复阶段（不是刚发出新消息等待首包的空窗）、
 * 且该消息位于时间线最末尾的非控制 assistant 气泡——防止新一轮刚开始（新回复尚未
 * 出现，甚至新 user 消息还没回传）时误把上一轮已折叠的「已处理」过程气泡顶开又折回。
 */
export function isActiveTurnAssistantMessage(
  messages: readonly ChatMessage[],
  index: number,
  busy: boolean,
  awaitingTurnAnswer: boolean
): boolean {
  if (!busy || awaitingTurnAnswer || index !== messages.length - 1) return false;
  const candidate = messages[index];
  return candidate?.role === "assistant" && !candidate.control;
}
