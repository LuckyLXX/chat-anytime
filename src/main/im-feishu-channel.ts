import type { PermissionDecision } from "../shared/protocol.js";
import { formatImApprovalCode, formatImDenyCode } from "../shared/im.js";

/**
 * 飞书通道的「方言层」（2026-11-12，IM 通道 P1）：
 *
 * - 入站：`im.message.receive_v1` 事件体 → 归一化的 {@link ImInboundMessage}；
 * - 出站：答案/审批/状态 → 卡片 JSON（1.0 结构，兼容所有客户端）；
 * - 指令：`/allow <code>` `/deny <code>` `/new` `/stop` `/status` `/help`。
 *
 * 这里只做纯函数（无 I/O、无状态）：平台形状变化只改这个文件，路由与绑定逻辑
 * 留在 im-gateway。卡片一律带 `config.update_multi: true`——更新卡片（PATCH）
 * 的前后都必须有它，漏了就只能发新消息。
 */

export interface ImInboundAttachment {
  kind: "image" | "file";
  key: string;
  fileName?: string;
}

export interface ImInboundMessage {
  messageId: string;
  chatId: string;
  chatType: string;
  openId: string;
  senderType: string;
  messageType: string;
  text: string;
  /** P1.5: 私聊图片 / 文件附件元信息（后续由网关安全下载至 inbox）。 */
  attachment?: ImInboundAttachment;
  /** P2.3: 群聊话题隔离键（root_id / parent_id / message_id）。 */
  threadId?: string;
  /** P2.3: 群聊消息是否明确 @ 提及机器人。 */
  mentionedBot?: boolean;
}

export interface NormalizeFeishuEventOptions {
  /** 默认 false（仅私聊）；仅当飞书通道显式开启 groupEnabled 时设为 true。 */
  allowGroup?: boolean;
  /** 机器人自身的 open_id（若已获取，群聊必须命中该 open_id 才视为 @ 机器人）。 */
  botOpenId?: string;
}

export type ImEventNormalization =
  | { kind: "message"; message: ImInboundMessage }
  | { kind: "ignore"; reason: string };

export type ImCommand =
  | { kind: "allow"; code: string }
  | { kind: "deny"; code: string }
  | { kind: "steer"; text: string }
  | { kind: "new" }
  | { kind: "stop" }
  | { kind: "status" }
  | { kind: "help" }
  | { kind: "text"; text: string };

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function extractMentionOpenIds(rawMentions: unknown): string[] {
  if (!Array.isArray(rawMentions)) return [];
  const ids: string[] = [];
  for (const item of rawMentions) {
    const rec = recordOf(item);
    const idRec = recordOf(rec?.id);
    const openId = textOf(idRec?.open_id);
    if (openId) ids.push(openId);
  }
  return ids;
}

function rawTextOfContent(content: unknown): string {
  if (typeof content === "string") {
    try {
      const parsed = JSON.parse(content) as unknown;
      const record = recordOf(parsed);
      return record ? textOf(record.text) : content;
    } catch {
      return content;
    }
  }
  const record = recordOf(content);
  return record ? textOf(record.text) : "";
}

/**
 * 事件体归一化。
 *
 * 缺省只接私聊（`allowGroup !== true` 时 `chat_type !== "p2p"` 一律忽略）；
 * 显式开启群聊时仅放行 `@机器人` 的群文本消息，并携带 `threadId` 供话题隔离与只读降权；
 * 别的机器人发来的消息一律不处理（`sender_type === "app"`，否则两个 bot 会互相回话形成环）。
 */
export function normalizeFeishuEvent(body: unknown, options: NormalizeFeishuEventOptions = {}): ImEventNormalization {
  const root = recordOf(body);
  if (!root) return { kind: "ignore", reason: "事件体不是 JSON 对象" };
  const header = recordOf(root.header) ?? {};
  const eventType = textOf(header.event_type);
  if (eventType && eventType !== "im.message.receive_v1") {
    return { kind: "ignore", reason: `事件类型 ${eventType} 不在本通道处理范围` };
  }
  const event = recordOf(root.event);
  if (!event) return { kind: "ignore", reason: "事件缺少 event 字段" };
  const message = recordOf(event.message);
  if (!message) return { kind: "ignore", reason: "事件缺少 message 字段" };
  const sender = recordOf(event.sender) ?? {};
  const senderId = recordOf(sender.sender_id) ?? {};
  const openId = textOf(senderId.open_id);
  const senderType = textOf(sender.sender_type) || "user";
  const messageId = textOf(message.message_id);
  const chatId = textOf(message.chat_id);
  const chatType = textOf(message.chat_type) || "unknown";
  const messageType = textOf(message.message_type) || "unknown";

  if (!messageId || !chatId || !openId) {
    return { kind: "ignore", reason: "事件缺少 message_id / chat_id / open_id" };
  }
  if (senderType === "app") return { kind: "ignore", reason: "消息来自其他机器人，避免互相回话" };

  if (chatType === "group") {
    if (options.allowGroup !== true) {
      return { kind: "ignore", reason: `本批只处理私聊（收到 chat_type=${chatType}）` };
    }
    if (messageType !== "text") {
      return { kind: "ignore", reason: `群聊暂只支持文本消息（收到 message_type=${messageType}）` };
    }
    const mentionOpenIds = extractMentionOpenIds(message.mentions);
    const rawText = rawTextOfContent(message.content);
    const mentionedBot = options.botOpenId
      ? mentionOpenIds.includes(options.botOpenId)
      : mentionOpenIds.length > 0 || /<at\b|@_user_\d+/u.test(rawText);
    if (!mentionedBot) {
      return { kind: "ignore", reason: "群聊消息未 @ 机器人，已静默忽略" };
    }
    const content = parseTextContent(message.content);
    if (!content) return { kind: "ignore", reason: "群聊文本消息内容为空或无法解析" };
    const threadId = textOf(message.root_id) || textOf(message.parent_id) || messageId;
    return {
      kind: "message",
      message: {
        messageId,
        chatId,
        chatType,
        openId,
        senderType,
        messageType,
        text: content,
        threadId,
        mentionedBot: true
      }
    };
  }

  if (chatType !== "p2p") return { kind: "ignore", reason: `本批只处理私聊（收到 chat_type=${chatType}）` };

  if (messageType === "image") {
    const parsed = parseJsonRecord(message.content);
    const imageKey = textOf(parsed?.image_key);
    if (!imageKey) return { kind: "ignore", reason: "图片消息缺少 image_key" };
    return {
      kind: "message",
      message: {
        messageId,
        chatId,
        chatType,
        openId,
        senderType,
        messageType,
        text: "",
        attachment: { kind: "image", key: imageKey }
      }
    };
  }

  if (messageType === "file") {
    const parsed = parseJsonRecord(message.content);
    const fileKey = textOf(parsed?.file_key);
    if (!fileKey) return { kind: "ignore", reason: "文件消息缺少 file_key" };
    const fileName = textOf(parsed?.file_name) || undefined;
    return {
      kind: "message",
      message: {
        messageId,
        chatId,
        chatType,
        openId,
        senderType,
        messageType,
        text: "",
        attachment: { kind: "file", key: fileKey, ...(fileName ? { fileName } : {}) }
      }
    };
  }

  if (messageType !== "text") return { kind: "ignore", reason: `暂不支持该消息类型（收到 message_type=${messageType}）` };

  const content = parseTextContent(message.content);
  if (!content) return { kind: "ignore", reason: "文本消息内容为空或无法解析" };
  return { kind: "message", message: { messageId, chatId, chatType, openId, senderType, messageType, text: content } };
}

function parseJsonRecord(content: unknown): Record<string, unknown> | undefined {
  if (typeof content === "string") {
    try {
      return recordOf(JSON.parse(content));
    } catch {
      return undefined;
    }
  }
  return recordOf(content);
}

/**
 * `content` 是 JSON 字符串（`{"text":"..."}`）。群里 @ 机器人会留下
 * `@_user_1`、`<at user_id="ou_xxx"></at>` 之类的占位，统一剥掉再 trim。
 */
export function parseTextContent(content: unknown): string {
  let text = "";
  if (typeof content === "string") {
    try {
      const parsed = JSON.parse(content) as unknown;
      const record = recordOf(parsed);
      text = record ? textOf(record.text) : "";
    } catch {
      text = content;
    }
  } else {
    const record = recordOf(content);
    text = record ? textOf(record.text) : "";
  }
  return text
    .replace(/<at[^>]*>[^<]*<\/at>/gu, "")
    .replace(/@_user_\d+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** 解析一条消息里的斜杠指令；不是已知指令就当普通消息透给模型。 */
export function parseImCommand(text: string): ImCommand {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return { kind: "text", text: trimmed };
  const [command, ...rest] = trimmed.split(/\s+/u);
  const name = (command ?? "").slice(1).toLowerCase();
  const argument = rest.join(" ").trim();
  if (name === "allow" || name === "deny") {
    const code = argument.toUpperCase();
    if (!code) return { kind: "text", text: trimmed };
    return name === "allow" ? { kind: "allow", code } : { kind: "deny", code };
  }
  if (name === "steer") {
    if (!argument) return { kind: "text", text: trimmed };
    return { kind: "steer", text: argument };
  }
  if (name === "new") return { kind: "new" };
  if (name === "stop" || name === "abort") return { kind: "stop" };
  if (name === "status") return { kind: "status" };
  if (name === "help") return { kind: "help" };
  return { kind: "text", text: trimmed };
}

// —— 出站卡片（飞书卡片 1.0 结构） ——

export interface ImCard {
  config: { wide_screen_mode: boolean; update_multi: boolean };
  header?: { title: { tag: "plain_text"; content: string }; template?: string };
  elements: unknown[];
}

function card(input: { title?: string; template?: string; elements: unknown[] }): ImCard {
  return {
    // update_multi 必须前后都有：PATCH 更新卡片的前提条件。
    config: { wide_screen_mode: true, update_multi: true },
    ...(input.title ? { header: { title: { tag: "plain_text" as const, content: input.title }, ...(input.template ? { template: input.template } : {}) } } : {}),
    elements: input.elements
  };
}

/** 答案/进度卡：正文走 markdown 元素（飞书渲染代码块、列表）。 */
export function buildImAnswerCard(text: string, options: { title?: string; template?: string } = {}): ImCard {
  return card({
    ...(options.title ? { title: options.title } : {}),
    ...(options.template ? { template: options.template } : {}),
    elements: [{ tag: "markdown", content: text }]
  });
}

/** 审批卡：标题 + 摘要 + 三个按钮；正文同时写出 `/allow <code>` 回退指令。 */
export function buildImApprovalCard(input: {
  code: string;
  toolName: string;
  summary: string;
  risk: string;
  timeoutMs: number;
  source?: string;
  title?: string;
  /** Personal 三键审批：传 true 时第二按钮走 `allow-always`（「本工作区同类始终允许」），否则沿用 `allow-session`。 */
  allowAlways?: boolean;
}): ImCard {
  const minutes = Math.max(1, Math.round(input.timeoutMs / 60_000));
  const body = [
    `**${input.toolName}** · 风险 ${input.risk}`,
    input.summary,
    input.source ? `来源会话：${input.source}` : "",
    "",
    `点按钮即可批复；卡片点不动时发送：\`${formatImApprovalCode(input.code)}\`（拒绝：\`${formatImDenyCode(input.code)}\`）`,
    `${minutes} 分钟内未处理将自动拒绝。`
  ].filter((line) => line !== "").join("\n");
  const button = (label: string, decision: PermissionDecision, style: "primary" | "danger" | "default") => ({
    tag: "button",
    text: { tag: "plain_text", content: label },
    ...(style === "default" ? {} : { type: style }),
    value: { k: `perm:${input.code}:${decision}` }
  });
  const secondButton = input.allowAlways
    ? button("本工作区同类始终允许", "allow-always", "default")
    : button("本会话信任", "allow-session", "default");
  return card({
    title: input.title?.trim() || "CA · 需要你确认",
    template: "orange",
    elements: [
      { tag: "markdown", content: body },
      { tag: "action", actions: [button("允许一次", "allow-once", "primary"), secondButton, button("拒绝", "deny", "danger")] }
    ]
  });
}

/** 后台 `human_question` 候选项一键拍板卡。 */
export function buildImQuestionCard(input: {
  taskId: string;
  runId?: string;
  taskName: string;
  agentName: string;
  workspaceName: string;
  question: string;
  options: readonly string[];
  title?: string;
}): ImCard {
  const runSeg = (input.runId ?? "").replace(/:/gu, "");
  const taskSeg = input.taskId.replace(/:/gu, "");
  const body = [
    `**${input.taskName}**`,
    `${input.agentName} @ \`${input.workspaceName}\``,
    "",
    input.question
  ].join("\n");
  const actions = input.options.slice(0, 4).map((label, idx) => ({
    tag: "button",
    text: { tag: "plain_text", content: label.slice(0, 32) },
    ...(idx === 0 ? { type: "primary" } : {}),
    value: { k: `q:${taskSeg}:${runSeg}:${idx}` }
  }));
  return card({
    title: input.title?.trim() || "需要你拍板",
    template: "blue",
    elements: [
      { tag: "markdown", content: body },
      ...(actions.length > 0 ? [{ tag: "action", actions }] : [])
    ]
  });
}

/** 观察模式 `observe` 拟派单建议卡（一键批准 / 忽略）。 */
export function buildImObserveCard(input: {
  proposalId: string;
  name: string;
  agentName: string;
  workspaceName: string;
  reason?: string;
  title?: string;
}): ImCard {
  const propSeg = input.proposalId.replace(/:/gu, "");
  const body = [
    `**拟派单：${input.name}**`,
    `${input.agentName} @ \`${input.workspaceName}\``,
    ...(input.reason?.trim() ? ["", input.reason.trim()] : [])
  ].join("\n");
  return card({
    title: input.title?.trim() || "派单建议",
    template: "turquoise",
    elements: [
      { tag: "markdown", content: body },
      {
        tag: "action",
        actions: [
          { tag: "button", text: { tag: "plain_text", content: "批准执行" }, type: "primary", value: { k: `obs:${propSeg}:approve` } },
          { tag: "button", text: { tag: "plain_text", content: "忽略" }, value: { k: `obs:${propSeg}:dismiss` } }
        ]
      }
    ]
  });
}

/** 纯文本提示卡（错误/已停止/白名单提示等）：和答案卡同结构，方便统一 patch。 */
export function buildImTextCard(text: string, options: { title?: string; template?: string } = {}): ImCard {
  return buildImAnswerCard(text, options);
}

/** 统一卡片按钮回调联合动作：三键权限审批 / 后台拍板候选项 / 观察建议放行。 */
export type ImInteractiveCardAction =
  | { kind: "perm"; code: string; decision: PermissionDecision; openId?: string }
  | { kind: "question"; taskId: string; runId?: string; optionIndex: number; openId?: string }
  | { kind: "observe"; proposalId: string; action: "approve" | "dismiss"; openId?: string };

/** 解析任意飞书交互卡片按钮回调（支持 `perm:` / `q:` / `obs:`；未知或非法 payload 返回 undefined）。 */
export function parseImInteractiveCardAction(body: unknown): ImInteractiveCardAction | undefined {
  const root = recordOf(body);
  const event = recordOf(root?.event);
  const action = recordOf(event?.action);
  const value = recordOf(action?.value);
  const raw = value && typeof value.k === "string" ? value.k : "";
  if (!raw) return undefined;
  const operator = recordOf(event?.operator);
  const openId = textOf(operator?.open_id) || undefined;

  const permMatch = /^perm:([A-Z0-9]{4,16}):(allow-once|allow-session|allow-always|deny)$/u.exec(raw);
  if (permMatch) {
    return {
      kind: "perm",
      code: permMatch[1]!,
      decision: permMatch[2]! as PermissionDecision,
      ...(openId ? { openId } : {})
    };
  }

  const questionMatch = /^q:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{0,64}):(\d{1,2})$/u.exec(raw);
  if (questionMatch) {
    const optionIndex = Number(questionMatch[3]);
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex > 10) return undefined;
    const runId = questionMatch[2] || undefined;
    return {
      kind: "question",
      taskId: questionMatch[1]!,
      ...(runId ? { runId } : {}),
      optionIndex,
      ...(openId ? { openId } : {})
    };
  }

  const obsMatch = /^obs:([A-Za-z0-9_-]{1,64}):(approve|dismiss)$/u.exec(raw);
  if (obsMatch) {
    return {
      kind: "observe",
      proposalId: obsMatch[1]!,
      action: obsMatch[2]! as "approve" | "dismiss",
      ...(openId ? { openId } : {})
    };
  }

  return undefined;
}

/**
 * 卡片按钮回调体 → 审批动作（兼容既有调用点，同时支持 `allow-always`）。
 */
export function parseImCardAction(body: unknown): { code: string; decision: PermissionDecision; openId?: string } | undefined {
  const parsed = parseImInteractiveCardAction(body);
  if (!parsed || parsed.kind !== "perm") return undefined;
  return { code: parsed.code, decision: parsed.decision, ...(parsed.openId ? { openId: parsed.openId } : {}) };
}

/** 审批是否属于本次点击的「按钮值」形状（供网关判定是否为我们的卡片）。 */
export function isImApprovalAction(body: unknown): boolean {
  return parseImCardAction(body) !== undefined;
}
