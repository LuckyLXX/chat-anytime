import { describe, expect, it } from "vitest";
import {
  formatDingTalkOutbound,
  formatWeComOutbound,
  normalizeDingTalkInbound,
  normalizeEnterpriseInbound,
  normalizeWeComInbound
} from "./im-enterprise-adapters.js";

describe("im-enterprise-adapters (P3.2)", () => {
  it("normalizes WeCom text, file, and template_card_event payloads while keeping groups fail-closed by default", () => {
    const p2p = normalizeWeComInbound({
      msgid: "wc-100",
      chattype: "single",
      from: { userid: "alice" },
      msgtype: "text",
      text: { content: "汇总今日待办" }
    });
    expect(p2p).toEqual({
      kind: "message",
      message: {
        messageId: "wc-100",
        chatId: "alice",
        chatType: "p2p",
        openId: "alice",
        senderType: "user",
        messageType: "text",
        text: "汇总今日待办"
      }
    });

    // 群聊默认关闭
    const blockedGroup = normalizeWeComInbound({
      msgid: "wc-101",
      chattype: "group",
      chatid: "grp-1",
      from: { userid: "alice" },
      msgtype: "text",
      text: { content: "@管家 查下构建" }
    });
    expect(blockedGroup.kind).toBe("ignore");

    // 显式开启 allowGroup 时剥离句首 @提及
    const allowedGroup = normalizeWeComInbound({
      msgid: "wc-102",
      chattype: "group",
      chatid: "grp-1",
      from: { userid: "alice" },
      msgtype: "text",
      text: { content: "@管家 查下构建" }
    }, { allowGroup: true });
    expect(allowedGroup.kind === "message" && allowedGroup.message).toMatchObject({
      chatType: "group",
      chatId: "grp-1",
      text: "查下构建",
      mentionedBot: true
    });

    const cardEvt = normalizeWeComInbound({
      msgid: "wc-103",
      from: { userid: "alice" },
      msgtype: "event",
      event: { eventtype: "template_card_event", event_key: "/allow Z1X2" }
    });
    expect(cardEvt.kind === "message" && cardEvt.message.text).toBe("/allow Z1X2");

    // 缺发送人 fail-closed
    expect(normalizeWeComInbound({ msgtype: "text", text: { content: "hi" } }).kind).toBe("ignore");
  });

  it("normalizes DingTalk p2p, group (@bot gate), file downloadCode, and action callbacks", () => {
    const p2p = normalizeDingTalkInbound({
      msgId: "dt-1",
      senderStaffId: "staff_01",
      conversationType: "1",
      msgtype: "text",
      text: { content: "运行日报" }
    });
    expect(p2p.kind === "message" && p2p.message).toMatchObject({
      messageId: "dt-1",
      openId: "staff_01",
      chatType: "p2p",
      text: "运行日报"
    });

    // 群聊默认关；开启后未 @bot 仍拦截
    expect(normalizeDingTalkInbound({
      msgId: "dt-2",
      senderStaffId: "staff_01",
      conversationId: "cid-9",
      conversationType: "2",
      isInAtList: true,
      msgtype: "text",
      text: { content: "@Bot 看下日志" }
    }).kind).toBe("ignore");

    expect(normalizeDingTalkInbound({
      msgId: "dt-3",
      senderStaffId: "staff_01",
      conversationId: "cid-9",
      conversationType: "2",
      isInAtList: false,
      msgtype: "text",
      text: { content: "随便聊聊" }
    }, { allowGroup: true }).kind).toBe("ignore");

    const fileMsg = normalizeEnterpriseInbound("dingtalk", {
      msgId: "dt-4",
      senderStaffId: "staff_01",
      conversationType: "1",
      msgtype: "file",
      content: { downloadCode: "dl_999", fileName: "report.pdf" }
    });
    expect(fileMsg.kind === "message" && fileMsg.message.text).toContain("report.pdf");
    expect(fileMsg.kind === "message" && fileMsg.message.text).toContain("dl_999");
  });

  it("formats WeCom and DingTalk outbound markdown & action button payloads", () => {
    const wecomMd = formatWeComOutbound({ text: "已完成巡检" });
    expect(wecomMd).toEqual({ msgtype: "markdown", markdown: { content: "已完成巡检" } });

    const wecomCard = formatWeComOutbound({
      title: "权限确认",
      text: "允许执行构建？",
      actions: [
        { label: "允许一次", value: "/allow A1B2", style: "primary" },
        { label: "拒绝", value: "/deny A1B2", style: "danger" }
      ]
    });
    expect(wecomCard).toMatchObject({
      msgtype: "template_card",
      template_card: {
        card_type: "button_interaction",
        button_list: [
          { text: "允许一次", style: 1, key: "/allow A1B2" },
          { text: "拒绝", style: 3, key: "/deny A1B2" }
        ]
      }
    });

    const dtCard = formatDingTalkOutbound({
      title: "权限确认",
      text: "允许执行构建？",
      actions: [{ label: "允许一次", value: "/allow A1B2", style: "primary" }],
      attachments: [{ kind: "file", name: "build.log", url: "https://files.corp/build.log" }]
    });
    expect(dtCard).toMatchObject({
      msgtype: "actionCard",
      actionCard: {
        title: "权限确认",
        btns: [{ title: "允许一次", actionURL: "/allow A1B2" }]
      }
    });
    expect(String((dtCard.actionCard as { text: string }).text)).toContain("build.log");
  });
});
