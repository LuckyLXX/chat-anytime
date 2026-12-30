import { describe, expect, it } from "vitest";
import {
  buildImAnswerCard,
  buildImApprovalCard,
  buildImObserveCard,
  buildImQuestionCard,
  parseImCardAction,
  parseImInteractiveCardAction,
  parseImCommand,
  normalizeFeishuEvent,
  parseTextContent
} from "./im-feishu-channel";
import { splitByBytes, splitMarkdown } from "../shared/im";

/**
 * 飞书「方言层」的回归网：事件归一化、卡片形状、指令解析、长答案切片。
 *
 * 这些判定错一条就是用户体验级的 bug（群聊被当私聊执行、按钮回调认错、代码块
 * 被劈成两半），而且都不会抛错——只能靠断言钉住。
 */

function event(overrides: {
  chatType?: string;
  senderType?: string;
  messageType?: string;
  content?: string;
  openId?: string;
  messageId?: string;
  chatId?: string;
  eventType?: string;
} = {}) {
  const content = overrides.content ?? JSON.stringify({ text: "帮我看看这个 bug" });
  return {
    schema: "2.0",
    header: { event_id: "ev_1", event_type: overrides.eventType ?? "im.message.receive_v1", create_time: "1" },
    event: {
      sender: { sender_id: { open_id: overrides.openId ?? "ou_owner", union_id: "on_x" }, sender_type: overrides.senderType ?? "user" },
      message: {
        message_id: overrides.messageId ?? "om_1",
        chat_id: overrides.chatId ?? "oc_chat",
        chat_type: overrides.chatType ?? "p2p",
        message_type: overrides.messageType ?? "text",
        content
      }
    }
  };
}

describe("normalizeFeishuEvent", () => {
  it("accepts a p2p text message and exposes the fields the gateway needs", () => {
    expect(normalizeFeishuEvent(event())).toEqual({
      kind: "message",
      message: { messageId: "om_1", chatId: "oc_chat", chatType: "p2p", openId: "ou_owner", senderType: "user", messageType: "text", text: "帮我看看这个 bug" }
    });
  });

  it("drops group chat messages (P1.5 scope) with a reason", () => {
    const result = normalizeFeishuEvent(event({ chatType: "group" }));
    expect(result.kind).toBe("ignore");
    expect(result.kind === "ignore" && result.reason).toContain("私聊");
  });

  it("drops messages from other bots (otherwise two bots answer forever)", () => {
    const result = normalizeFeishuEvent(event({ senderType: "app" }));
    expect(result.kind).toBe("ignore");
  });

  it("accepts p2p image and file messages while dropping unsupported types and group media", () => {
    const img = normalizeFeishuEvent(event({ messageType: "image", content: JSON.stringify({ image_key: "img_1" }) }));
    expect(img).toEqual({
      kind: "message",
      message: {
        messageId: "om_1",
        chatId: "oc_chat",
        chatType: "p2p",
        openId: "ou_owner",
        senderType: "user",
        messageType: "image",
        text: "",
        attachment: { kind: "image", key: "img_1" }
      }
    });

    const file = normalizeFeishuEvent(event({ messageType: "file", content: JSON.stringify({ file_key: "file_1", file_name: "report.pdf" }) }));
    expect(file).toEqual({
      kind: "message",
      message: {
        messageId: "om_1",
        chatId: "oc_chat",
        chatType: "p2p",
        openId: "ou_owner",
        senderType: "user",
        messageType: "file",
        text: "",
        attachment: { kind: "file", key: "file_1", fileName: "report.pdf" }
      }
    });

    const groupImg = normalizeFeishuEvent(event({ chatType: "group", messageType: "image", content: JSON.stringify({ image_key: "img_2" }) }));
    expect(groupImg.kind).toBe("ignore");

    const audio = normalizeFeishuEvent(event({ messageType: "audio", content: JSON.stringify({ file_key: "a_1" }) }));
    expect(audio.kind).toBe("ignore");
  });

  it("ignores other event types and malformed bodies without throwing", () => {
    expect(normalizeFeishuEvent(event({ eventType: "im.chat.updated_v1" })).kind).toBe("ignore");
    expect(normalizeFeishuEvent(undefined).kind).toBe("ignore");
    expect(normalizeFeishuEvent({ header: {}, event: {} }).kind).toBe("ignore");
    expect(normalizeFeishuEvent({ header: { event_type: "im.message.receive_v1" }, event: { message: { message_id: "" } } }).kind).toBe("ignore");
  });

  it("strips @-mention placeholders and collapses whitespace", () => {
    expect(parseTextContent(JSON.stringify({ text: "@_user_1  <at user_id=\"ou_bot\">机器人</at>   帮 我 看看" }))).toBe("帮 我 看看");
  });

  it("P2.3: keeps group messages off by default, and when allowGroup=true requires bot @mention and carries threadId", () => {
    const groupEvent = (extraMessage: Record<string, unknown> = {}) => ({
      schema: "2.0",
      header: { event_id: "ev_g1", event_type: "im.message.receive_v1", create_time: "1" },
      event: {
        sender: { sender_id: { open_id: "ou_colleague" }, sender_type: "user" },
        message: {
          message_id: "om_g1",
          root_id: "om_root_9",
          chat_id: "oc_group_1",
          chat_type: "group",
          message_type: "text",
          content: JSON.stringify({ text: "@_user_1 帮我查下部署文档" }),
          mentions: [{ key: "@_user_1", id: { open_id: "ou_bot_self" }, name: "管家" }],
          ...extraMessage
        }
      }
    });

    // 默认关：群聊消息一律丢弃
    expect(normalizeFeishuEvent(groupEvent()).kind).toBe("ignore");
    // 开启群聊但未 @ 机器人（或 @ 了其他人）：静默忽略
    expect(normalizeFeishuEvent(groupEvent({ mentions: [], content: JSON.stringify({ text: "大家中午吃啥" }) }), { allowGroup: true, botOpenId: "ou_bot_self" }).kind).toBe("ignore");
    expect(normalizeFeishuEvent(groupEvent({ mentions: [{ key: "@_user_1", id: { open_id: "ou_someone_else" } }] }), { allowGroup: true, botOpenId: "ou_bot_self" }).kind).toBe("ignore");
    // 命中 @ 机器人：归一化并提取 threadId
    expect(normalizeFeishuEvent(groupEvent(), { allowGroup: true, botOpenId: "ou_bot_self" })).toEqual({
      kind: "message",
      message: {
        messageId: "om_g1",
        chatId: "oc_group_1",
        chatType: "group",
        openId: "ou_colleague",
        senderType: "user",
        messageType: "text",
        text: "帮我查下部署文档",
        threadId: "om_root_9",
        mentionedBot: true
      }
    });
  });
});

describe("parseImCommand", () => {
  it("parses the approval commands case-insensitively", () => {
    expect(parseImCommand("/allow abcd2345")).toEqual({ kind: "allow", code: "ABCD2345" });
    expect(parseImCommand("/DENY abcd2345")).toEqual({ kind: "deny", code: "ABCD2345" });
    expect(parseImCommand("/allow")).toEqual({ kind: "text", text: "/allow" });
  });

  it("parses control commands and treats everything else as model text", () => {
    expect(parseImCommand("/new")).toEqual({ kind: "new" });
    expect(parseImCommand("/steer 顺便把单测也补上")).toEqual({ kind: "steer", text: "顺便把单测也补上" });
    expect(parseImCommand("/steer")).toEqual({ kind: "text", text: "/steer" });
    expect(parseImCommand("/stop")).toEqual({ kind: "stop" });
    expect(parseImCommand("/abort")).toEqual({ kind: "stop" });
    expect(parseImCommand("/status")).toEqual({ kind: "status" });
    expect(parseImCommand("/help")).toEqual({ kind: "help" });
    expect(parseImCommand("帮我改一下 README")).toEqual({ kind: "text", text: "帮我改一下 README" });
    expect(parseImCommand("/unknown x")).toEqual({ kind: "text", text: "/unknown x" });
  });
});

describe("cards", () => {
  it("always carries update_multi (required for PATCH) and wide screen", () => {
    expect(buildImAnswerCard("hi").config).toEqual({ wide_screen_mode: true, update_multi: true });
    expect(buildImApprovalCard({ code: "ABCD2345", toolName: "bash", summary: "rm -rf dist", risk: "command", timeoutMs: 600_000 }).config.update_multi).toBe(true);
  });

  it("renders the approval card buttons with perm:<code>:<decision> values and the text fallback", () => {
    const card = buildImApprovalCard({ code: "ABCD2345", toolName: "bash", summary: "执行命令：npm test", risk: "command", timeoutMs: 600_000 });
    const action = card.elements.find((element) => (element as { tag?: string }).tag === "action") as { actions: { value: { k: string }; text: { content: string } }[] };
    expect(action.actions.map((button) => button.value.k)).toEqual([
      "perm:ABCD2345:allow-once",
      "perm:ABCD2345:allow-session",
      "perm:ABCD2345:deny"
    ]);
    expect(action.actions.map((button) => button.text.content)).toEqual(["允许一次", "本会话信任", "拒绝"]);
    const body = (card.elements[0] as { content: string }).content;
    expect(body).toContain("/allow ABCD2345");
    expect(body).toContain("/deny ABCD2345");
    expect(body).toContain("10 分钟内未处理将自动拒绝");
    expect(body).toContain("npm test");
  });

  it("parses our approval button payloads and rejects foreign ones", () => {
    const body = (value: unknown, openId = "ou_owner") => ({ schema: "2.0", header: { event_type: "card.action.trigger" }, event: { operator: { open_id: openId }, action: { tag: "button", value } } });
    expect(parseImCardAction(body({ k: "perm:ABCD2345:allow-once" }))).toEqual({ code: "ABCD2345", decision: "allow-once", openId: "ou_owner" });
    expect(parseImCardAction(body({ k: "perm:ABCD2345:allow-always" }))).toEqual({ code: "ABCD2345", decision: "allow-always", openId: "ou_owner" });
    expect(parseImCardAction(body({ k: "perm:ABCD2345:deny" }))).toEqual({ code: "ABCD2345", decision: "deny", openId: "ou_owner" });
    expect(parseImCardAction(body({ k: "other:1" }))).toBeUndefined();
    expect(parseImCardAction(body({ k: "perm:lower:allow-once" }))).toBeUndefined();
    expect(parseImCardAction(undefined)).toBeUndefined();

    // P1.5: 3-button allowAlways card + question / observe interactive cards
    const personalApproval = buildImApprovalCard({ code: "ABCD2345", toolName: "bash", summary: "npm test", risk: "command", timeoutMs: 600_000, allowAlways: true });
    const permActions = (personalApproval.elements[1] as { actions: { value: { k: string }; text: { content: string } }[] }).actions;
    expect(permActions.map((b) => b.value.k)).toEqual(["perm:ABCD2345:allow-once", "perm:ABCD2345:allow-always", "perm:ABCD2345:deny"]);
    expect(permActions[1]!.text.content).toBe("本工作区同类始终允许");

    const qCard = buildImQuestionCard({ taskId: "task_1", runId: "run_9", taskName: "重构登录", agentName: "研发助手", workspaceName: "pay-svc", question: "采用方案 A 还是 B？", options: ["方案 A", "方案 B"] });
    expect(JSON.stringify(qCard)).toContain("q:task_1:run_9:0");
    expect(parseImInteractiveCardAction(body({ k: "q:task_1:run_9:1" }))).toEqual({ kind: "question", taskId: "task_1", runId: "run_9", optionIndex: 1, openId: "ou_owner" });

    const obsCard = buildImObserveCard({ proposalId: "prop_7", name: "巡检", agentName: "离歌", workspaceName: "daily", reason: "定时巡检" });
    expect(JSON.stringify(obsCard)).toContain("obs:prop_7:approve");
    expect(parseImInteractiveCardAction(body({ k: "obs:prop_7:approve" }))).toEqual({ kind: "observe", proposalId: "prop_7", action: "approve", openId: "ou_owner" });
    expect(parseImInteractiveCardAction(body({ k: "obs:prop_7:dismiss" }))).toEqual({ kind: "observe", proposalId: "prop_7", action: "dismiss", openId: "ou_owner" });
    expect(parseImInteractiveCardAction(body({ k: "obs:prop_7:bad" }))).toBeUndefined();
  });
});

describe("long answer slicing", () => {
  it("keeps every fenced block balanced across chunks", () => {
    const fence = `\`\`\`ts\n${Array.from({ length: 12 }, (_, index) => `const a${index} = "${"x".repeat(20)}";`).join("\n")}\n\`\`\``;
    const text = `开头说明。\n\n${fence}\n\n结尾。`;
    const chunks = splitMarkdown(text, 120);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect((chunk.match(/```/gu) ?? []).length % 2).toBe(0);
    }
  });

  it("splits by card bytes for CJK text (chars × 3 bytes is not the same budget)", () => {
    const text = "汉".repeat(20_000);
    const chunks = splitByBytes(text, 28 * 1024);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(Buffer.byteLength(chunk, "utf8")).toBeLessThanOrEqual(28 * 1024);
    expect(chunks.join("")).toBe(text);
  });

  it("never splits a surrogate pair (emoji stays intact)", () => {
    const text = "😀".repeat(1000);
    const chunks = splitByBytes(text, 100);
    for (const chunk of chunks) expect(chunk).not.toMatch(/[\ud800-\udbff]$/u);
    expect(chunks.join("")).toBe(text);
  });
});
