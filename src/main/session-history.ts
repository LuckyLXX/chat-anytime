import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ChatMessage, ChatMessageDirectAgent, DelegationProgress, ToolExecution } from "../shared/protocol.js";
import { isDelegationProgress } from "../shared/protocol.js";
import { normalizeMessages } from "./message-normalize.js";
import { isAbortedOutcome } from "./run-outcome.js";
import { changedWorkspaceFile, changedWorkspaceFiles, safeRelativePath } from "./workspace-preview.js";

export const PI_DESKTOP_CONTROL_ENTRY_TYPE = "pidesktop-control";
/** 会话级产物持久化条目（CustomEntry，不进模型上下文、不影响前缀缓存）。 */
export const PI_DESKTOP_ARTIFACTS_ENTRY_TYPE = "pidesktop-artifacts";

export interface PersistedSessionEntry {
  id: string;
  type: string;
  customType?: string;
  data?: unknown;
  timestamp?: string;
  /** Pi 消息型 entry 的 envelope 负载（appendMessage 写入的 {type:"message", message}）。 */
  message?: unknown;
}

type CompactControlEntryData = {
  kind: "compact-command" | "compact-result";
  text: string;
};

type DirectMentionControlEntryData =
  | {
      kind: "direct-mention-user";
      text: string;
      timestamp?: number;
    }
  | {
      kind: "direct-mention-reply";
      text: string;
      timestamp?: number;
      directAgent: ChatMessageDirectAgent;
    };

type DesktopControlEntryData = CompactControlEntryData | DirectMentionControlEntryData;

export interface PersistedToolCallBlock {
  type: "toolCall";
  id: string;
  name: string;
  arguments: unknown;
}

export interface PersistedAssistantMessage {
  role: "assistant";
  timestamp: number;
  content: ReadonlyArray<PersistedToolCallBlock | { type: "text" | "thinking" | "image" }>;
  /** Pi 持久化的停止原因（"aborted" = 用户中止）；旧会话/其他写入方可能缺省。 */
  stopReason?: string;
}

export interface PersistedToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: ReadonlyArray<{ type: "text" | "image"; text?: string }>;
  details?: unknown;
  isError: boolean;
  timestamp: number;
}

export type PersistedSessionMessage = PersistedAssistantMessage | PersistedToolResultMessage | { role: "user" | "bashExecution" | "custom" | "compactionSummary" | "branchSummary" };

function isDesktopControlEntryData(value: unknown): value is DesktopControlEntryData {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  if (typeof data.text !== "string") return false;
  if (data.kind === "compact-command" || data.kind === "compact-result" || data.kind === "direct-mention-user") {
    return true;
  }
  if (data.kind === "direct-mention-reply") {
    const da = data.directAgent as Record<string, unknown> | undefined;
    return Boolean(da && typeof da === "object" && typeof da.id === "string" && da.id.trim() && typeof da.name === "string" && da.name.trim());
  }
  return false;
}

function controlMessageFromEntry(entry: PersistedSessionEntry, data: DesktopControlEntryData): ChatMessage {
  const customTs = "timestamp" in data && typeof data.timestamp === "number" && Number.isFinite(data.timestamp) ? data.timestamp : NaN;
  const entryTs = entry.timestamp ? Date.parse(entry.timestamp) : NaN;
  const messageTimestamp = Number.isFinite(customTs) ? customTs : Number.isFinite(entryTs) ? entryTs : Date.now();
  const id = `pidesktop-control-${entry.id}`;
  if (data.kind === "direct-mention-user") {
    return {
      id,
      uuid: id,
      role: "user",
      timestamp: messageTimestamp,
      blocks: [{ type: "text", text: data.text }]
    };
  }
  if (data.kind === "direct-mention-reply") {
    return {
      id,
      uuid: id,
      role: "assistant",
      timestamp: messageTimestamp,
      blocks: [{ type: "text", text: data.text }],
      directAgent: data.directAgent
    };
  }
  return {
    id,
    uuid: id,
    role: data.kind === "compact-command" ? "user" : "assistant",
    timestamp: messageTimestamp,
    blocks: [{ type: "text", text: data.text }],
    control: "compact"
  };
}

export function restoreControlMessages(entries: readonly PersistedSessionEntry[]): ChatMessage[] {
  return entries.flatMap((entry) => {
    const isDesktopControl = entry.type === "custom" && entry.customType === PI_DESKTOP_CONTROL_ENTRY_TYPE;
    if (!isDesktopControl || !isDesktopControlEntryData(entry.data)) return [];
    return [controlMessageFromEntry(entry, entry.data)];
  });
}

/**
 * 从会话分支的 `pidesktop-artifacts` 自定义条目还原实时检测到的交付产物（按 executionId 聚合）。
 * 脚本静默写盘（未在 stdout 打印路径）的产物在实时阶段落盘到 CustomEntry，重启/切会话恢复时
 * 由本函数读回，避免仅靠 stdout 回填丢失产物；同时不进入 LLM 上下文。
 */
export function restorePersistedArtifacts(
  entries: readonly PersistedSessionEntry[],
  workspace?: string
): Map<string, { relativePath: string }[]> {
  const byExecution = new Map<string, Map<string, { relativePath: string }>>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== PI_DESKTOP_ARTIFACTS_ENTRY_TYPE) continue;
    if (!entry.data || typeof entry.data !== "object") continue;
    const { executionId, files } = entry.data as { executionId?: unknown; files?: unknown };
    if (typeof executionId !== "string" || !executionId.trim() || !Array.isArray(files) || files.length === 0) continue;
    let bucket = byExecution.get(executionId);
    for (const item of files) {
      if (typeof item !== "string" || !item.trim()) continue;
      const relativePath = workspace
        ? safeRelativePath(workspace, item)
        : item.trim().replaceAll("\\", "/").replace(/^\.\//u, "");
      if (!relativePath || relativePath.startsWith("/") || /^[A-Za-z]:/u.test(relativePath) || relativePath.split("/").includes("..")) continue;
      if (!bucket) {
        bucket = new Map();
        byExecution.set(executionId, bucket);
      }
      const key = relativePath.toLowerCase();
      if (!bucket.has(key)) bucket.set(key, { relativePath });
    }
  }
  const result = new Map<string, { relativePath: string }[]>();
  for (const [id, bucket] of byExecution.entries()) {
    if (bucket.size > 0) result.set(id, [...bucket.values()]);
  }
  return result;
}

/** 把持久化的实时产物合并进恢复出的执行记录（仅补齐 completed 执行，按小写路径去重）。 */
export function mergePersistedArtifacts(
  executions: readonly ToolExecution[],
  persisted: ReadonlyMap<string, { relativePath: string }[]>
): ToolExecution[] {
  if (persisted.size === 0) return [...executions];
  return executions.map((execution) => {
    if (execution.status !== "completed") return execution;
    const extra = persisted.get(execution.id);
    if (!extra || extra.length === 0) return execution;
    const merged = new Map<string, { relativePath: string }>();
    for (const item of [...(execution.changedFiles ?? []), ...(execution.changedFile ? [execution.changedFile] : []), ...extra]) {
      const key = item.relativePath.toLowerCase();
      if (!merged.has(key)) merged.set(key, item);
    }
    return { ...execution, changedFiles: [...merged.values()] };
  });
}

function resultText(message: PersistedToolResultMessage): string | undefined {
  const text = message.content
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
  return text || undefined;
}

function resultPatch(message: PersistedToolResultMessage): string | undefined {
  if (!message.details || typeof message.details !== "object") return undefined;
  const patch = (message.details as { patch?: unknown }).patch;
  return typeof patch === "string" ? patch : undefined;
}

/**
 * 从持久化的 toolResult details 提取 delegate_agent 进度快照：最终 toolResult 的
 * details 是顶层扁平展开的 DelegationProgress（runDelegation 返回值原样落盘）；
 * 另兼容嵌套 `{ delegation }` 形态（历史/防御），形状不符返回 undefined——被中断
 * 的执行（running→error 兜底分支）无 details，落回通用渲染。
 */
function delegationFromDetails(message: PersistedToolResultMessage): DelegationProgress | undefined {
  if (!message.details || typeof message.details !== "object") return undefined;
  if (isDelegationProgress(message.details)) return message.details;
  const delegation = (message.details as { delegation?: unknown }).delegation;
  return isDelegationProgress(delegation) ? delegation : undefined;
}

/** 从 toolResult.details 提取显式回传的 changedFiles（如子代理委派落盘的文件清单）。 */
function changedFilesFromDetails(message: PersistedToolResultMessage): { relativePath: string }[] | undefined {
  if (!message.details || typeof message.details !== "object") return undefined;
  const raw = (message.details as { changedFiles?: unknown }).changedFiles;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const valid = raw.filter((item): item is { relativePath: string } =>
    Boolean(item && typeof item === "object" && typeof (item as { relativePath?: unknown }).relativePath === "string" && (item as { relativePath: string }).relativePath.trim())
  );
  return valid.length > 0 ? valid : undefined;
}

/**
 * 子代理完整记录查看：把 delegations/*.jsonl 的 message entries 归一化为
 * ChatMessage[]（与主会话同构，经 normalizeMessages 走同一渲染管线）。
 */
export function transcriptMessagesFromEntries(entries: readonly PersistedSessionEntry[]): ChatMessage[] {
  return transcriptBundleFromEntries(entries).messages;
}

/**
 * 子代理完整记录打包还原：一次遍历同时产出对话消息与工具执行态（状态/耗时/输出/patch），
 * 供「完整记录」弹窗渲染可展开的工具详情，避免前端只剩静态不可点击的工具名称行。
 */
export function transcriptBundleFromEntries(entries: readonly PersistedSessionEntry[]): {
  messages: ChatMessage[];
  executions: ToolExecution[];
} {
  const messages = entries
    .map((entry) => (entry as { message?: unknown }).message)
    .filter((message): message is PersistedSessionMessage => Boolean(
      message && typeof message === "object" && typeof (message as { role?: unknown }).role === "string"
    ));
  if (messages.length === 0) return { messages: [], executions: [] };
  return {
    messages: normalizeMessages(messages as unknown as AgentMessage[]),
    executions: restoreToolExecutions(messages)
  };
}

/**
 * Rebuild the right activity panel from Pi's persisted assistant/tool messages.
 * An unfinished call is marked as interrupted so a restarted app never shows
 * a stale spinner as if the tool were still running.
 */
export function restoreToolExecutions(messages: readonly PersistedSessionMessage[], workspace?: string): ToolExecution[] {
  const executions = new Map<string, ToolExecution>();
  // 中止回合的工具不再显示「失败」：SDK 为被中止的工具合成 isError 结果
  // （"Operation aborted"），但紧随其后的 assistant 消息 stopReason=aborted
  // 才是权威判定（同 run-outcome 宽版口径：stopReason=error + 中止原文也算中止）。nextAssistant[i]
  // = 下标 i 之后最近的一条 assistant 消息，一次反向扫描预计算。
  const nextAssistant: Array<PersistedSessionMessage | undefined> = new Array(messages.length);
  let seen: PersistedSessionMessage | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    nextAssistant[index] = seen;
    if (messages[index]?.role === "assistant") seen = messages[index];
  }
  const trailingAborted = isAbortedOutcome([...messages].reverse().find((message) => message.role === "assistant"));

  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant") {
      for (const block of message.content) {
        if (block.type !== "toolCall") continue;
        executions.set(block.id, {
          id: block.id,
          name: block.name,
          args: block.arguments,
          status: "running",
          startedAt: message.timestamp,
          changedFile: changedWorkspaceFile(workspace, block.name, block.arguments),
          changedFiles: changedWorkspaceFiles(workspace, block.name, block.arguments)
        });
      }
      continue;
    }

    if (message.role !== "toolResult") continue;
    const previous = executions.get(message.toolCallId);
    const output = resultText(message);
    const delegation = delegationFromDetails(message);
    const aborted = isAbortedOutcome(nextAssistant[index]);
    const detailChangedFiles = changedFilesFromDetails(message);
    executions.set(message.toolCallId, {
      id: message.toolCallId,
      name: previous?.name ?? message.toolName,
      args: previous?.args ?? {},
      status: aborted ? "aborted" : message.isError ? "error" : "completed",
      startedAt: previous?.startedAt ?? message.timestamp,
      completedAt: message.timestamp,
      changedFile: previous?.changedFile ?? changedWorkspaceFile(workspace, message.toolName, previous?.args),
      changedFiles: detailChangedFiles ?? previous?.changedFiles ?? changedWorkspaceFiles(workspace, message.toolName, previous?.args),
      ...(output ? { output } : {}),
      ...(resultPatch(message) ? { patch: resultPatch(message) } : {}),
      ...(delegation ? { delegation } : {})
    });
  }

  return [...executions.values()].map((execution) => execution.status === "running"
    ? {
      ...execution,
      status: trailingAborted ? "aborted" : "error",
      completedAt: execution.startedAt,
      output: trailingAborted ? "工具执行在用户中止前未返回结果。" : "工具执行在应用关闭或会话切换前未返回结果。"
    }
    : execution);
}
