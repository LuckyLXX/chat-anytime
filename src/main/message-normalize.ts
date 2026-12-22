/**
 * 会话消息 → 渲染端 ChatMessage 的归一化(Pi AgentMessage → 协议消息)。
 *
 * 从 pi-runtime.ts 拆出的纯构建器:快照(state)与分屏推送(session.state)共用,
 * 每 50/100ms flush 都要跑一遍,是热路径——因此带按消息对象身份的 WeakMap 缓存:
 * committed 消息对象在两次提交之间引用稳定(Pi 只对流式中的消息逐事件 spread
 * 新对象),命中条件 = 对象身份 + visible 序列中的 index 相同,命中即复用归一化
 * 结果,把每次 flush 的 O(历史) 正则/重建/克隆降为 O(1)(仅流式消息重算)。
 * index 参与校验是因为 uuid 含 index,regenerate 截断或压缩重排会让幸存消息
 * 的 index 位移,此时必须重算。流式消息不缓存:它的对象每帧都换,缓存永不命中,
 * 排除写入反而明确「缓存条目永远是已定稿消息」。
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import { messageUuid } from "./message-identity.js";
import { isAbortedOutcome } from "./run-outcome.js";
import { parseInvocationPrompt, type InvocationDisplay } from "./invocation-prompt.js";
import { stripVisionHint } from "./runtime-vision.js";
import {
  cleanAttachmentDisplayName,
  extractFileAttachmentsBlock,
  isImageOnlyQueuePlaceholder,
  stripPiImageHints,
  type NormalizedFileAttachment,
  type NormalizedPastedTextAttachment
} from "../shared/user-message-display.js";
import type { ChatMessage, MessageBlock } from "../shared/protocol.js";

interface RuntimeCustomMessage {
  role: "custom";
  customType: string;
  content: string | Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  display: boolean;
  details?: unknown;
  timestamp: number;
}

function cloneProtocolValue(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return undefined;
  }
}

export function userMessageText(message: AgentMessage): string {
  if (message.role !== "user") return "";
  const text = typeof message.content === "string" ? message.content : message.content.filter((block) => block.type === "text").map((block) => block.text).join("");
  // The vision hint and Pi's image-resize/conversion notes are model-directed
  // transport, not user content: display and regenerate matching see the original text without them.
  return stripVisionHint(stripPiImageHints(text));
}

function mergeFileAttachments(
  first: readonly NormalizedFileAttachment[],
  second: readonly NormalizedFileAttachment[]
): NormalizedFileAttachment[] {
  if (second.length === 0) return [...first];
  const seen = new Set(first.map((item) => item.relativePath));
  const merged = [...first];
  for (const item of second) {
    if (seen.has(item.relativePath)) continue;
    seen.add(item.relativePath);
    merged.push(item);
  }
  return merged;
}

function mergePastedTexts(
  first: readonly NormalizedPastedTextAttachment[],
  second: readonly NormalizedPastedTextAttachment[]
): NormalizedPastedTextAttachment[] {
  if (second.length === 0) return [...first];
  const seen = new Set(first.map((item) => item.id));
  const merged = [...first];
  for (const item of second) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

function mergeImagePaths(first: readonly string[], second: readonly string[]): string[] {
  if (second.length === 0) return [...first];
  const seen = new Set(first);
  const merged = [...first];
  for (const path of second) {
    if (seen.has(path)) continue;
    seen.add(path);
    merged.push(path);
  }
  return merged;
}

function normalizeUserParts(
  message: AgentMessage
): {
  blocks: MessageBlock[];
  invocation: InvocationDisplay | undefined;
  attachments: NormalizedFileAttachment[];
  pastedTexts: Array<{ id: string; name: string; content: string }>;
  imageAttachments: Array<{ name: string; relativePath: string }>;
} {
  const user = message as UserMessage;
  const rawText = userMessageText(message);
  const outer = extractFileAttachmentsBlock(rawText);
  const invocation = parseInvocationPrompt(outer.text);
  const imageBlocks: MessageBlock[] = typeof user.content === "string"
    ? []
    : user.content
      .filter((content) => content.type === "image")
      .map((content) => ({ type: "image" as const, data: content.data, mimeType: content.mimeType }));

  let cleanText = outer.text;
  let attachments = outer.attachments;
  let pastedTexts = outer.pastedTexts;
  let imagePaths = outer.imagePaths;
  if (invocation) {
    const inner = extractFileAttachmentsBlock(invocation.text);
    cleanText = inner.text;
    attachments = mergeFileAttachments(inner.attachments, outer.attachments);
    pastedTexts = mergePastedTexts(inner.pastedTexts, outer.pastedTexts);
    imagePaths = mergeImagePaths(inner.imagePaths, outer.imagePaths);
  }

  const blocks: MessageBlock[] = [];
  if (cleanText && !isImageOnlyQueuePlaceholder(cleanText, imageBlocks.length > 0)) {
    blocks.push({ type: "text", text: cleanText });
  }
  blocks.push(...imageBlocks);
  return {
    blocks,
    invocation,
    attachments,
    pastedTexts: pastedTexts.map(({ id, name, content }) => ({ id, name, content })),
    imageAttachments: imagePaths.map((relativePath) => ({
      name: cleanAttachmentDisplayName(relativePath) || relativePath,
      relativePath
    }))
  };
}

function blocksFromMessage(message: AgentMessage): MessageBlock[] {
  if (message.role === "custom") {
    const custom = message as unknown as RuntimeCustomMessage;
    if (typeof custom.content === "string") return [{ type: "text", text: custom.content }];
    return custom.content.map((content) => content.type === "text"
      ? { type: "text" as const, text: content.text }
      : { type: "image" as const, data: content.data, mimeType: content.mimeType });
  }

  if (message.role !== "assistant") return [];
  return (message as AssistantMessage).content.map((content) => {
    if (content.type === "text") return { type: "text" as const, text: content.text };
    if (content.type === "thinking") return { type: "thinking" as const, text: content.thinking };
    return {
      type: "tool-call" as const,
      id: content.id,
      name: content.name,
      arguments: content.arguments
    };
  });
}

let normalizedCache = new WeakMap<AgentMessage, { index: number; message: ChatMessage }>();

/**
 * visible 序列（过滤掉 toolResult / hidden custom）的缓存：会话热路径每 50ms
 * 调一次 normalizeMessages，长会话（数千条）每次 filter+map 都是 O(n)。committed
 * 消息数组只在追加/截断时变化，用「数组引用 + 长度 + 末元素引用」校验即可安全复用；
 * 流式消息是独立对象，不会污染这份基线。
 */
interface VisibleBaseCache {
  length: number;
  first: AgentMessage | undefined;
  last: AgentMessage | undefined;
  visible: AgentMessage[];
  normalized: ChatMessage[];
}
let visibleBaseCache = new WeakMap<AgentMessage[], VisibleBaseCache>();

// Maps each Pi AgentMessage object to a stable uuid so a message keeps its
// identity across the partial (streamingMessage) and final (committed into
// session.state.messages) frames. Pi 每个流式事件都 spread 出新对象、提交时
// 又是另一对象，但 timestamp/role/index 三者全帧一致，故用确定性 uuid
// （message-identity.ts）；含自增序号的旧实现会让每帧 uuid 不同，渲染端
// key 逐帧变化、气泡每帧重挂载闪烁。
/** 判断 custom 消息是否应出现在时间线：钩子 additionalContext 只给模型看，兼容过滤历史 JSONL 里的 display:true。 */
function isVisibleCustomMessage(message: RuntimeCustomMessage): boolean {
  return Boolean(message.display) && message.customType !== "pidesktop-hook-context";
}

export function normalizeMessages(messages: AgentMessage[], streamingMessage?: AgentMessage): ChatMessage[] {
  // streaming 已混进 messages 且对象被原地修改时不能复用基线（内容会变但引用不变）。
  const streamingInsideMessages = Boolean(streamingMessage && messages.at(-1) === streamingMessage);
  let base = streamingInsideMessages ? undefined : visibleBaseCache.get(messages);
  if (base && (base.length !== messages.length || base.first !== messages[0] || base.last !== messages.at(-1))) base = undefined;
  if (!base) {
    const visible = messages.filter((message) => message.role === "user" || message.role === "assistant" || (message.role === "custom" && isVisibleCustomMessage(message as unknown as RuntimeCustomMessage)));
    base = { length: messages.length, first: messages[0], last: messages.at(-1), visible, normalized: normalizeVisible(visible) };
    if (!streamingInsideMessages) visibleBaseCache.set(messages, base);
  }
  if (!streamingMessage || streamingMessage.role !== "assistant") return base.normalized;
  const last = base.visible.at(-1);
  if (last === streamingMessage) {
    // 极少数路径把流式消息放在 messages 尾部：只重算最后一条，基线保持可复用。
    const normalized = base.normalized.slice();
    normalized[normalized.length - 1] = normalizeOne(streamingMessage, normalized.length - 1, true);
    return normalized;
  }
  return [...base.normalized, normalizeOne(streamingMessage, base.normalized.length, true)];
}

function normalizeOne(message: AgentMessage, index: number, streaming: boolean): ChatMessage {
  const cached = normalizedCache.get(message);
  // 流式帧必须拿到 streaming=true 的新对象；同一对象即使被 committed 缓存过也不能复用。
  if (!streaming && cached && cached.index === index) return cached.message;
  const userParts = message.role === "user" ? normalizeUserParts(message) : undefined;
  // 用户中止不是失败：剥离各家 SDK 的中止英文原文，只留 aborted 标记给渲染
  // 端做中性提示（历史会话同样受益——JSONL 里存着 stopReason）。error 与
  // aborted 互斥。这里用宽版判定：Pi 偶尔把中止落成 stopReason=error + 中止
  // 原文，只认 stopReason 会让用户主动停止爆红（run-outcome.ts 同口径）。
  const aborted = isAbortedOutcome(message);
  const normalized: ChatMessage = {
    id: `${message.timestamp ?? 0}-${index}-${message.role}`,
    uuid: messageUuid(message, index),
    role: message.role === "custom" ? "extension" : message.role as "user" | "assistant",
    timestamp: message.timestamp ?? Date.now(),
    blocks: userParts ? userParts.blocks : blocksFromMessage(message),
    extension: message.role === "custom" ? { customType: (message as unknown as RuntimeCustomMessage).customType, details: cloneProtocolValue((message as unknown as RuntimeCustomMessage).details) } : undefined,
    invocations: userParts?.invocation?.invocations,
    attachments: userParts && userParts.attachments.length > 0 ? userParts.attachments : undefined,
    pastedTexts: userParts && userParts.pastedTexts.length > 0 ? userParts.pastedTexts : undefined,
    imageAttachments: userParts && userParts.imageAttachments.length > 0 ? userParts.imageAttachments : undefined,
    streaming,
    error: message.role === "assistant" && !aborted ? (message as AssistantMessage).errorMessage : undefined,
    aborted: aborted || undefined
  };
  if (!streaming) normalizedCache.set(message, { index, message: normalized });
  return normalized;
}

function normalizeVisible(visible: AgentMessage[]): ChatMessage[] {
  return visible.map((message, index) => normalizeOne(message, index, false));
}

/** 测试用：清空归一化缓存（模块级 WeakMap 单例，换新实例）。 */
export function resetNormalizeCacheForTest(): void {
  normalizedCache = new WeakMap();
  visibleBaseCache = new WeakMap();
}
