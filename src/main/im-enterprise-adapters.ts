import { randomUUID } from "node:crypto";
import type { ImEventNormalization, ImInboundMessage } from "./im-feishu-channel.js";
import type { CustomChannelActionButton, CustomChannelAttachment } from "./im-custom-channel.js";

/**
 * 企业 IM 通道适配器底座（P3.2）：纯函数、零外部依赖、Fail-Closed。
 *
 * 覆盖两类国内高频办公 IM 载荷归一化与出站格式化：
 * 1. 企业微信（WeCom 智能机器人 / 自建应用 JSON 回调 / aibot_subscribe 帧）
 * 2. 钉钉（DingTalk Stream / Outgoing Robot JSON 回调）
 *
 * 统一输出为 `ImEventNormalization`（与飞书 / 自定义通道共用同一网关入站出口），
 * 网关侧的白名单、去重、会话绑定、排队与审批逻辑零分叉复用。
 */

export type EnterpriseImProvider = "wecom" | "dingtalk";

const MAX_TEXT_CHARS = 20_000;

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function clipText(text: string): string {
  return text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text;
}

function stripLeadingAtMentions(text: string): string {
  return text.replace(/^(?:@\S+\s+)+/u, "").trim();
}

export interface EnterpriseNormalizeOptions {
  /** 群聊默认关闭（Fail-Closed）；仅显式开启且命中 @bot 才放行。 */
  allowGroup?: boolean;
}

/**
 * 归一化企业微信机器人 / 智能机器人入站 JSON 载荷。
 * 支持常见形状：
 * - `{ msgid, chattype, chatid, from: { userid }, msgtype: "text", text: { content } }`
 * - `{ MsgId, FromUserName, MsgType: "text", Content }`（XML 转 JSON 桥接）
 * - `{ msgid, from: { userid }, msgtype: "event", event: { eventtype: "template_card_event", event_key } }`
 */
export function normalizeWeComInbound(
  body: unknown,
  options: EnterpriseNormalizeOptions = {}
): ImEventNormalization {
  const root = recordOf(body);
  if (!root) return { kind: "ignore", reason: "企微载荷不是 JSON 对象" };

  const from = recordOf(root.from);
  const openId = trimmed(from?.userid)
    || trimmed(from?.open_userid)
    || trimmed(root.FromUserName)
    || trimmed(root.userid)
    || trimmed(root.senderId);
  if (!openId) return { kind: "ignore", reason: "企微载荷缺少发送人 userid" };
  if (openId.length > 120) return { kind: "ignore", reason: "企微发送人 userid 过长" };

  const rawChatType = (trimmed(root.chattype) || trimmed(root.chat_type) || "single").toLowerCase();
  const isGroup = rawChatType === "group";
  if (isGroup && !options.allowGroup) {
    return { kind: "ignore", reason: "企微群聊默认关闭（需显式开启 allowGroup）" };
  }
  const chatId = trimmed(root.chatid) || trimmed(root.chat_id) || openId;
  const messageId = (trimmed(root.msgid) || trimmed(root.MsgId) || `wecom-${randomUUID()}`).slice(0, 200);
  const msgType = (trimmed(root.msgtype) || trimmed(root.MsgType) || "text").toLowerCase();

  let text = "";
  let messageType: ImInboundMessage["messageType"] = "text";

  if (msgType === "text") {
    const textObj = recordOf(root.text);
    const raw = trimmed(textObj?.content) ?? trimmed(root.Content) ?? (typeof root.text === "string" ? root.text.trim() : "");
    if (!raw) return { kind: "ignore", reason: "企微文本消息为空" };
    text = isGroup ? stripLeadingAtMentions(raw) : raw;
  } else if (msgType === "image") {
    const imgObj = recordOf(root.image);
    const url = trimmed(imgObj?.url) || trimmed(root.PicUrl);
    if (!url) return { kind: "ignore", reason: "企微图片消息缺少 url" };
    messageType = "image";
    text = `[企微图片] ${url}`;
  } else if (msgType === "file") {
    const fileObj = recordOf(root.file);
    const url = trimmed(fileObj?.url);
    const name = trimmed(fileObj?.filename) || trimmed(fileObj?.name) || "未命名文件";
    if (!url) return { kind: "ignore", reason: "企微文件消息缺少 url" };
    messageType = "file";
    text = `[企微文件: ${name}] ${url}`;
  } else if (msgType === "event") {
    const eventObj = recordOf(root.event);
    const eventKey = trimmed(eventObj?.event_key) || trimmed(root.EventKey);
    if (!eventKey) return { kind: "ignore", reason: "企微卡片事件缺少 event_key" };
    text = eventKey;
  } else {
    return { kind: "ignore", reason: `暂不支持的企微消息类型：${msgType}` };
  }

  if (!text.trim()) return { kind: "ignore", reason: "企微消息正文为空" };
  return {
    kind: "message",
    message: {
      messageId,
      chatId,
      chatType: isGroup ? "group" : "p2p",
      openId,
      senderType: "user",
      messageType,
      text: clipText(text),
      ...(isGroup ? { mentionedBot: true } : {})
    }
  };
}

/**
 * 归一化钉钉机器人（Stream 模式 / Outgoing Webhook）入站 JSON 载荷。
 * 支持常见形状：
 * - `{ msgId, senderStaffId, senderId, conversationId, conversationType: "1" | "2", msgtype: "text", text: { content }, isInAtList }`
 * - `{ msgId, senderStaffId, msgtype: "picture" | "file", content: { downloadCode, fileName } }`
 */
export function normalizeDingTalkInbound(
  body: unknown,
  options: EnterpriseNormalizeOptions = {}
): ImEventNormalization {
  const root = recordOf(body);
  if (!root) return { kind: "ignore", reason: "钉钉载荷不是 JSON 对象" };

  const openId = trimmed(root.senderStaffId) || trimmed(root.senderId);
  if (!openId) return { kind: "ignore", reason: "钉钉载荷缺少发送人 senderStaffId/senderId" };
  if (openId.length > 120) return { kind: "ignore", reason: "钉钉发送人标识过长" };

  // conversationType: "1" = 单聊, "2" = 群聊
  const convType = String(root.conversationType ?? "1").trim();
  const isGroup = convType === "2" || convType.toLowerCase() === "group";
  if (isGroup && !options.allowGroup) {
    return { kind: "ignore", reason: "钉钉群聊默认关闭（需显式开启 allowGroup）" };
  }
  if (isGroup && root.isInAtList === false) {
    return { kind: "ignore", reason: "钉钉群聊未 @ 机器人，已忽略" };
  }

  const chatId = trimmed(root.conversationId) || openId;
  const messageId = (trimmed(root.msgId) || trimmed(root.messageId) || `dingtalk-${randomUUID()}`).slice(0, 200);
  const msgType = (trimmed(root.msgtype) || trimmed(root.msgType) || "text").toLowerCase();

  let text = "";
  let messageType: ImInboundMessage["messageType"] = "text";

  if (msgType === "text") {
    const textObj = recordOf(root.text);
    const raw = trimmed(textObj?.content) ?? (typeof root.text === "string" ? root.text.trim() : "");
    if (!raw) return { kind: "ignore", reason: "钉钉文本消息为空" };
    text = isGroup ? stripLeadingAtMentions(raw) : raw;
  } else if (msgType === "richtext") {
    const contentObj = recordOf(root.content);
    const richList = Array.isArray(contentObj?.richText) ? contentObj.richText : [];
    const parts = richList
      .map((item) => trimmed(recordOf(item)?.text))
      .filter((item): item is string => Boolean(item));
    if (parts.length === 0) return { kind: "ignore", reason: "钉钉富文本消息不含可提取文字" };
    text = parts.join(" ");
  } else if (msgType === "picture" || msgType === "file") {
    const contentObj = recordOf(root.content);
    const downloadCode = trimmed(contentObj?.downloadCode) || trimmed(contentObj?.pictureDownloadCode);
    const fileName = trimmed(contentObj?.fileName) || (msgType === "picture" ? "image.png" : "file");
    if (!downloadCode) return { kind: "ignore", reason: `钉钉${msgType === "picture" ? "图片" : "文件"}缺少 downloadCode` };
    messageType = msgType === "picture" ? "image" : "file";
    text = `[钉钉${msgType === "picture" ? "图片" : "文件"}: ${fileName}] downloadCode=${downloadCode}`;
  } else if (msgType === "action_callback" || msgType === "card") {
    const val = trimmed(root.actionValue) || trimmed(recordOf(root.content)?.value);
    if (!val) return { kind: "ignore", reason: "钉钉按钮回调缺少 actionValue" };
    text = val;
  } else {
    return { kind: "ignore", reason: `暂不支持的钉钉消息类型：${msgType}` };
  }

  if (!text.trim()) return { kind: "ignore", reason: "钉钉消息正文为空" };
  return {
    kind: "message",
    message: {
      messageId,
      chatId,
      chatType: isGroup ? "group" : "p2p",
      openId,
      senderType: "user",
      messageType,
      text: clipText(text),
      ...(isGroup ? { mentionedBot: true } : {})
    }
  };
}

/** 统一企业 IM 入站分发归一化器。 */
export function normalizeEnterpriseInbound(
  provider: EnterpriseImProvider,
  body: unknown,
  options: EnterpriseNormalizeOptions = {}
): ImEventNormalization {
  return provider === "wecom"
    ? normalizeWeComInbound(body, options)
    : normalizeDingTalkInbound(body, options);
}

export interface EnterpriseOutboundInput {
  text: string;
  title?: string;
  actions?: readonly CustomChannelActionButton[];
  attachments?: readonly CustomChannelAttachment[];
}

/** 将 PiDesktop 出站回复格式化为企业微信 Markdown / 按钮交互卡片载荷。 */
export function formatWeComOutbound(input: EnterpriseOutboundInput): Record<string, unknown> {
  const attachmentLines = (input.attachments ?? []).map((att) => `- 📎 ${att.name}${att.url ? ` (${att.url})` : ""}`);
  const fullContent = [input.text.trim(), ...attachmentLines].filter(Boolean).join("\n");
  if (input.actions && input.actions.length > 0) {
    return {
      msgtype: "template_card",
      template_card: {
        card_type: "button_interaction",
        main_title: { title: input.title || "个人总控通知" },
        sub_title_text: fullContent.slice(0, 1_000),
        button_list: input.actions.slice(0, 4).map((btn) => ({
          text: btn.label.slice(0, 16),
          style: btn.style === "primary" ? 1 : btn.style === "danger" ? 3 : 2,
          key: btn.value
        }))
      }
    };
  }
  return {
    msgtype: "markdown",
    markdown: { content: fullContent.slice(0, 4_096) }
  };
}

/** 将 PiDesktop 出站回复格式化为钉钉 Markdown / ActionCard 按钮载荷。 */
export function formatDingTalkOutbound(input: EnterpriseOutboundInput): Record<string, unknown> {
  const attachmentLines = (input.attachments ?? []).map((att) => `- 📎 ${att.name}${att.url ? ` (${att.url})` : ""}`);
  const fullContent = [input.text.trim(), ...attachmentLines].filter(Boolean).join("\n");
  const title = input.title || "个人总控通知";
  if (input.actions && input.actions.length > 0) {
    return {
      msgtype: "actionCard",
      actionCard: {
        title,
        text: fullContent.slice(0, 4_000),
        btnOrientation: "1",
        btns: input.actions.slice(0, 4).map((btn) => ({
          title: btn.label.slice(0, 20),
          actionURL: btn.value
        }))
      }
    };
  }
  return {
    msgtype: "markdown",
    markdown: { title, text: fullContent.slice(0, 4_000) }
  };
}
