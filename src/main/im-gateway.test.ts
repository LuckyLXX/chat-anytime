import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DesktopSettings, ImChannelConfig, RuntimeCommand, RuntimeMessage } from "../shared/protocol";
import { defaultSettings } from "./settings";
import { ImGateway, imSessionTitle, IM_SESSION_TITLE_MAX, sanitizeImInboxFileName, type ImApiLike, type ImWsHandlers } from "./im-gateway";
import type { ImApiResult } from "./im-feishu-api";
import type { ImWsCardAck } from "./im-feishu-ws";
import { ImStore } from "./im-store";

/**
 * IM 网关的端到端回归网（假 api / 假 ws / 手动时钟，零网络）。
 *
 * 覆盖计划里点名的七件「静默会坏」的事：白名单、去重、绑定复用、ACK 顺序、
 * 审批回调载荷、审批超时文案、卡片更新失败的回退。全部通过**真实入口**驱动
 * （ws 的 onEvent / onCardAction、runtime 消息），不是直接调私有方法。
 */

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function tempDir(label: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `pidesktop-im-gateway-${label}-`));
  directories.push(directory);
  return directory;
}

const flush = async (rounds = 5): Promise<void> => {
  for (let index = 0; index < rounds; index += 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
};

interface HarnessOptions {
  channel?: Partial<ImChannelConfig>;
  enabled?: boolean;
  secret?: string | null;
  cardSendFails?: boolean;
  patchFails?: boolean;
  textSendFails?: boolean;
}

interface SentCard {
  chatId: string;
  card: { config: { update_multi: boolean }; header?: { title: { content: string } }; elements: unknown[] };
}

async function createHarness(options: HarnessOptions = {}) {
  const userDataDir = await tempDir("store");
  const channel: ImChannelConfig = {
    id: "feishu",
    kind: "feishu",
    enabled: true,
    appId: "cli_1",
    allowFrom: ["ou_owner"],
    accessMode: "workspace",
    approvalTimeoutMs: 60_000,
    ...options.channel
  };
  const settings: DesktopSettings = {
    ...defaultSettings(),
    im: { enabled: options.enabled ?? true, channels: [channel] }
  };
  const commands: RuntimeCommand[] = [];
  const pushes: RuntimeMessage[] = [];
  const texts: string[] = [];
  const cards: SentCard[] = [];
  const patches: { messageId: string; card: unknown }[] = [];
  const order: string[] = [];
  let sequence = 0;
  let handlers: ImWsHandlers | undefined;
  let wsDisposed = 0;

  const api = (): ImApiLike => ({
    tenantToken: async () => ({ ok: true, data: "token" }),
    botInfo: async () => ({ ok: true, data: { name: "值班机器人" } }),
    sendText: async (_chatId, text): Promise<ImApiResult<{ messageId: string }>> => {
      if (options.textSendFails) return { ok: false, code: 230013, message: "Bot 未开启接收消息权限（im:message:send_as_bot）" };
      texts.push(text);
      order.push("text");
      return { ok: true, data: { messageId: `om_t${++sequence}` } };
    },
    sendCard: async (chatId, card): Promise<ImApiResult<{ messageId: string }>> => {
      if (options.cardSendFails) return { ok: false, message: "卡片发送失败" };
      cards.push({ chatId, card: card as SentCard["card"] });
      order.push("card");
      return { ok: true, data: { messageId: `om_c${++sequence}` } };
    },
    patchCard: async (messageId, card): Promise<ImApiResult<{ messageId: string }>> => {
      if (options.patchFails) return { ok: false, message: "卡片更新失败" };
      patches.push({ messageId, card });
      order.push("patch");
      return { ok: true, data: { messageId } };
    }
  });

  // 手动时钟：审批超时的断言不需要等真的 10 分钟。
  let now = 1_000_000;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock = {
    now: (): number => now,
    schedule: (fn: () => void, ms: number): number => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    cancel: (id: number): void => { timers.delete(id); },
    advance(ms: number): void {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((left, right) => left[1].at - right[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = target;
    }
  };

  const gateway = new ImGateway({
    userDataDir,
    getSettings: () => settings,
    getSecret: (channelId) => (options.secret === null ? undefined : options.secret ?? "app-secret"),
    sendCommand: (command) => {
      commands.push(command);
      order.push(`command:${command.type}`);
    },
    push: (message) => pushes.push(message),
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
    createApi: () => api(),
    createWs: (_config, _secret, wsHandlers) => {
      handlers = wsHandlers;
      return { start: async () => undefined, dispose: () => { wsDisposed += 1; }, connected: () => true };
    },
    makeApprovalCode: () => "ABCD2345",
    log: () => undefined
  });

  return {
    gateway,
    settings,
    channel,
    commands,
    pushes,
    texts,
    cards,
    patches,
    order,
    clock,
    userDataDir,
    handlers: (): ImWsHandlers => {
      if (!handlers) throw new Error("ws 还没建立");
      return handlers;
    },
    wsDisposed: () => wsDisposed
  };
}

function feishuEvent(input: { openId?: string; messageId?: string; text?: string; chatType?: string } = {}) {
  return {
    schema: "2.0",
    header: { event_id: "ev_1", event_type: "im.message.receive_v1" },
    event: {
      sender: { sender_id: { open_id: input.openId ?? "ou_owner" }, sender_type: "user" },
      message: {
        message_id: input.messageId ?? "om_1",
        chat_id: "oc_chat",
        chat_type: input.chatType ?? "p2p",
        message_type: "text",
        content: JSON.stringify({ text: input.text ?? "帮我跑一下测试" })
      }
    }
  };
}

const SESSION_KEY = "feishu:feishu:p2p:ou_owner";

function ready(harness: Awaited<ReturnType<typeof createHarness>>, overrides: { requestId?: string; sessionId?: string; sessionPath?: string; created?: boolean } = {}) {
  const ensure = [...harness.commands].reverse().find((command) => command.type === "im.session.ensure");
  if (!ensure || ensure.type !== "im.session.ensure") throw new Error("没有 im.session.ensure 命令");
  harness.gateway.handleRuntimeMessage({
    type: "im.session.ready",
    requestId: overrides.requestId ?? ensure.requestId,
    sessionKey: SESSION_KEY,
    sessionId: overrides.sessionId ?? "sess-1",
    sessionPath: overrides.sessionPath ?? "C:/agent/chatanytime-sessions/default/hash/2026.jsonl",
    created: overrides.created ?? true,
    model: "anthropic/claude"
  });
}

describe("startup / status", () => {
  it("connects only when master switch + channel + secret are all present", async () => {
    const disabled = await createHarness({ enabled: false });
    disabled.gateway.start();
    expect(disabled.pushes.at(-1)).toMatchObject({ type: "im.status", status: { enabled: false } });
    const disabledStatus = disabled.pushes.at(-1);
    expect(disabledStatus?.type === "im.status" && disabledStatus.status.channels[0]?.state).toBe("disabled");

    const noSecret = await createHarness({ secret: null });
    noSecret.gateway.start();
    const status = noSecret.pushes.at(-1);
    expect(status?.type === "im.status" && status.status.channels[0]).toMatchObject({ state: "disabled", message: "未保存 App Secret" });
  });

  it("reports connecting, then reads the bot name after the socket connects", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onStatus("connected");
    await flush();
    const status = harness.pushes.at(-1);
    expect(status?.type === "im.status" && status.status.channels[0]).toMatchObject({ state: "connected", botName: "值班机器人" });
  });

  it("dispose closes the socket once and stops pushing status", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.gateway.dispose();
    expect(harness.wsDisposed()).toBe(1);
  });
});

describe("inbound routing", () => {
  it("refuses an unknown sender without creating any session", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent({ openId: "ou_stranger" }));
    await flush();
    expect(harness.commands).toHaveLength(0);
    expect(harness.texts).toHaveLength(1);
    expect(harness.texts[0]).toContain("ou_stranger");
    expect(harness.texts[0]).toContain("授权名单");
  });

  it("replies with the open_id when the allowlist is empty (and keeps the channel idle)", async () => {
    const harness = await createHarness({ channel: { allowFrom: [] } });
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    expect(harness.commands).toHaveLength(0);
    expect(harness.texts[0]).toContain("ou_owner");
    expect(harness.texts[0]).toContain("白名单");
  });

  it("dedupes by message_id (a platform redelivery must not run the task twice)", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent({ messageId: "om_same" }));
    await flush();
    // 第二次投递发生在会话还没就绪时：去重失效的话它会进待发队列，就绪后被投递两遍。
    harness.handlers().onEvent(feishuEvent({ messageId: "om_same" }));
    await flush();
    ready(harness);
    await flush();
    expect(harness.commands.filter((command) => command.type === "im.session.ensure")).toHaveLength(1);
    expect(harness.commands.filter((command) => command.type === "im.prompt")).toHaveLength(1);
  });

  it("同一事件连投 3 次（平台重推 + 长连接重连重放）只执行一次", async () => {
    // 现场依据（2026-11-27）：用户看到同一条旧命令在会话里反复出现，第一嫌疑永远是
    // 「入站事件被重复消费」。飞书平台重推（15s/5min/1h/6h，最多 4 次）与本机重连重放
    // 都会把同一个 message_id 再送一遍，网关必须只认第一次。
    const harness = await createHarness();
    harness.gateway.start();
    for (let round = 0; round < 3; round += 1) {
      harness.handlers().onEvent(feishuEvent({ messageId: "om_replay" }));
      await flush();
    }
    ready(harness);
    await flush();
    expect(harness.commands.filter((command) => command.type === "im.session.ensure")).toHaveLength(1);
    expect(harness.commands.filter((command) => command.type === "im.prompt")).toHaveLength(1);
    // 去重命中不应该被当成「未授权」或「空消息」再回一条提示（那也会被用户看成重复）
    expect(harness.texts).toHaveLength(0);
  });

  it("ignores group chat and non-text events entirely", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent({ chatType: "group" }));
    await flush();
    expect(harness.commands).toHaveLength(0);
    expect(harness.texts).toHaveLength(0);
  });

  it("ACKs first (a card), then asks the runtime for the session", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    expect(harness.order.slice(0, 2)).toEqual(["card", "command:im.session.ensure"]);
    expect(harness.cards[0]?.card.header?.title.content).toContain("处理中");
    const ensure = harness.commands[0]!;
    expect(ensure.type === "im.session.ensure" && ensure).toMatchObject({
      sessionKey: SESSION_KEY,
      title: "飞书 · ou_owner",
      accessMode: "workspace",
      approvalTimeoutMs: 60_000
    });
    expect(ensure.type === "im.session.ensure" && ensure.sessionPath).toBeUndefined();
  });

  it("forwards the prompt once the session is ready and streams the answer into the same card", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    ready(harness);
    await flush();
    expect(harness.commands.at(-1)).toEqual({ type: "im.prompt", sessionId: "sess-1", text: "帮我跑一下测试" });

    // 回合进行中：进度补丁打到同一条回执卡片上（节流 ≥1.5s，先把时钟推进）。
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.clock.advance(2_000);
    harness.gateway.handleRuntimeMessage({ type: "im.delta", sessionId: "sess-1", text: "正在跑…" });
    await flush();
    expect(harness.patches).toHaveLength(1);
    expect(harness.patches[0]?.messageId).toBe("om_c1");

    // 收尾：最终答案 patch 同一张卡（不是再发一条）。
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "ok", text: "全部通过 ✅" });
    await flush();
    expect(harness.patches.at(-1)?.messageId).toBe("om_c1");
    expect(JSON.stringify(harness.patches.at(-1)?.card)).toContain("全部通过");
    expect(harness.cards).toHaveLength(1);
  });

  it("reuses the bound sessionPath on the next message", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent({ messageId: "om_1" }));
    await flush();
    ready(harness);
    await flush();
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "ok", text: "done" });
    await flush();
    harness.handlers().onEvent(feishuEvent({ messageId: "om_2" }));
    await flush();
    const ensures = harness.commands.filter((command) => command.type === "im.session.ensure");
    expect(ensures).toHaveLength(2);
    const second = ensures[1];
    expect(second?.type === "im.session.ensure" && second.sessionPath).toBe("C:/agent/chatanytime-sessions/default/hash/2026.jsonl");
    // 绑定也落了盘（重启后仍能复用）。
    const store = new ImStore(join(harness.userDataDir, "pidesktop-im.json"));
    expect(store.binding(SESSION_KEY)?.sessionPath).toContain("2026.jsonl");
  });

  it("survives a settings-triggered restart (in-flight conversation keeps its binding)", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    ready(harness);
    await flush();
    // 保存设置 → 主进程重建连接（start 只回收 socket，不丢会话映射）。
    harness.gateway.start();
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "ok", text: "重连后的答案" });
    await flush();
    expect(JSON.stringify(harness.patches.at(-1)?.card)).toContain("重连后的答案");
  });

  it("ignores events for a channel that is no longer enabled", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.channel.enabled = false;
    harness.handlers().onEvent(feishuEvent({ messageId: "om_disabled" }));
    await flush();
    expect(harness.commands).toHaveLength(0);
  });

  it("answers /status, /help, /new and /stop without touching the model", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    for (const [index, text] of ["/status", "/help", "/new", "/stop"].entries()) {
      harness.handlers().onEvent(feishuEvent({ messageId: `om_cmd_${index}`, text }));
      await flush();
    }
    expect(harness.commands).toHaveLength(0);
    expect(harness.texts.some((line) => line.includes("会话键"))).toBe(true);
    expect(harness.texts.some((line) => line.includes("/allow <code>"))).toBe(true);
    expect(harness.texts.some((line) => line.includes("已开启新话题"))).toBe(true);
    expect(harness.texts.some((line) => line.includes("还没有进行中的会话"))).toBe(true);
  });

  it("reports aborted turns and execution failures with text", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    ready(harness);
    await flush();
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "aborted" });
    await flush();
    // 中止停在原回执卡上（中性文案），不是另发一条。
    expect(JSON.stringify(harness.patches.at(-1)?.card)).toContain("已停止当前回复。");

    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "error", error: "模型超时" });
    await flush();
    expect(harness.texts.at(-1)).toContain("执行失败：模型超时");
  });

  it("falls back to a new card when the status card cannot be patched", async () => {
    const harness = await createHarness({ patchFails: true });
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    ready(harness);
    await flush();
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "ok", text: "答案正文" });
    await flush();
    expect(harness.patches).toHaveLength(0);
    expect(harness.cards).toHaveLength(2);
    expect(JSON.stringify(harness.cards.at(-1)?.card)).toContain("答案正文");
  });

  it("still delivers the answer as text when every card send fails", async () => {
    const harness = await createHarness({ cardSendFails: true });
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    ready(harness);
    await flush();
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "ok", text: "兜底文本" });
    await flush();
    expect(harness.texts.at(-1)).toContain("兜底文本");
  });

  it("flattens a Div bubble before it hits the card (Feishu renders no HTML)", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    ready(harness);
    await flush();
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({
      type: "im.turn",
      sessionId: "sess-1",
      phase: "end",
      status: "ok",
      text: "<assistant_html>\n<div>\n<style>.a{color:red}</style>\n<h2>已配好</h2>\n<p>通道通了</p>\n</div>\n</assistant_html>"
    });
    await flush();
    const sent = JSON.stringify(harness.patches.at(-1)?.card);
    expect(sent).not.toContain("assistant_html");
    expect(sent).not.toContain("color:red");
    expect(sent).toContain("已配好");
    expect(sent).toContain("通道通了");
  });

  it("splits a very long answer across several cards", async () => {    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    ready(harness);
    await flush();
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "ok", text: "段".repeat(30_000) });
    await flush();
    // 第一段 patch 回执卡，其余按切片发新卡。
    expect(harness.patches.length).toBeGreaterThanOrEqual(1);
    expect(harness.cards.length).toBeGreaterThanOrEqual(2);
  });
});

describe("通道诊断（「发了消息没反应」的可观测性）", () => {
  it("records inbound frames, message events and pushes them with im.status", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onStatus("connected");
    harness.handlers().onInbound();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    harness.clock.advance(1_000);
    await flush();
    const status = harness.pushes.filter((message) => message.type === "im.status").at(-1);
    expect(status?.type === "im.status" && status.status.channels[0]?.state).toBe("connected");
    const channel = status?.type === "im.status" ? status.status.channels[0] : undefined;
    expect(channel?.lastFrameAt).toBeGreaterThan(0);
    expect(channel?.lastEventAt).toBeGreaterThan(0);
    expect(channel?.lastEventSummary).toContain("ou_owner");
  });

  it("records the ignore reason (a dropped event must not be invisible)", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent({ chatType: "group" }));
    await flush();
    harness.clock.advance(1_000);
    await flush();
    const status = harness.pushes.filter((message) => message.type === "im.status").at(-1);
    const channel = status?.type === "im.status" ? status.status.channels[0] : undefined;
    expect(channel?.lastIgnored).toContain("私聊");
    expect(channel?.lastEventAt).toBeGreaterThan(0);
  });

  it("records outbound failures (missing send permission is visible in the panel)", async () => {
    const harness = await createHarness({ channel: { allowFrom: [] }, textSendFails: true });
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent({ openId: "ou_stranger" }));
    await flush();
    harness.clock.advance(1_000);
    await flush();
    const status = harness.pushes.filter((message) => message.type === "im.status").at(-1);
    const channel = status?.type === "im.status" ? status.status.channels[0] : undefined;
    expect(channel?.lastError).toContain("send_as_bot");
  });
});

describe("approvals", () => {
  function permissionRequest(sessionId = "sess-1") {
    return {
      type: "permission" as const,
      request: {
        id: "permission-1",
        toolName: "bash",
        summary: "执行命令：npm test",
        args: { command: "npm test" },
        risk: "command" as const,
        principal: { kind: "root-agent" as const, sessionId, agentId: "default", toolCallId: "call-1" }
      }
    };
  }

  async function withConversation() {
    const harness = await createHarness();
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    ready(harness);
    await flush();
    return harness;
  }

  it("sends an approval card whose buttons carry perm:<code>:<decision>", async () => {
    const harness = await withConversation();
    expect(harness.gateway.handleRuntimeMessage(permissionRequest())).toBe(false);
    await flush();
    const card = harness.cards.at(-1);
    expect(card?.card.config.update_multi).toBe(true);
    const json = JSON.stringify(card?.card);
    expect(json).toContain("perm:ABCD2345:allow-once");
    expect(json).toContain("/allow ABCD2345");
    expect(json).toContain("npm test");
  });

  it("resolves the permission when the button is clicked (and answers with a toast)", async () => {
    const harness = await withConversation();
    harness.gateway.handleRuntimeMessage(permissionRequest());
    await flush();
    const ack: ImWsCardAck | undefined = await harness.handlers().onCardAction({
      schema: "2.0",
      header: { event_type: "card.action.trigger" },
      event: { operator: { open_id: "ou_owner" }, action: { tag: "button", value: { k: "perm:ABCD2345:allow-once" } } }
    });
    expect(ack?.toast?.content).toContain("已放行");
    expect(harness.commands.at(-1)).toEqual({ type: "permission.resolve", id: "permission-1", decision: "allow-once" });
    // 卡片被就地改成「结果」，按钮不再挂着。
    expect(JSON.stringify(harness.patches.at(-1)?.card)).toContain("已允许一次");
  });

  it("resolves the same approval from a /deny text command", async () => {
    const harness = await withConversation();
    harness.gateway.handleRuntimeMessage(permissionRequest());
    await flush();
    harness.handlers().onEvent(feishuEvent({ messageId: "om_deny", text: "/deny ABCD2345" }));
    await flush();
    expect(harness.commands.at(-1)).toEqual({ type: "permission.resolve", id: "permission-1", decision: "deny" });
  });

  it("refuses a click from someone outside the allowlist", async () => {
    const harness = await withConversation();
    harness.gateway.handleRuntimeMessage(permissionRequest());
    await flush();
    const ack = await harness.handlers().onCardAction({ event: { operator: { open_id: "ou_stranger" }, action: { value: { k: "perm:ABCD2345:allow-once" } } } });
    expect(ack?.toast?.content).toContain("授权名单");
    expect(harness.commands.some((command) => command.type === "permission.resolve")).toBe(false);
  });

  it("tells the phone when the approval times out (broker denies on its own)", async () => {
    const harness = await withConversation();
    harness.gateway.handleRuntimeMessage(permissionRequest());
    await flush();
    harness.clock.advance(60_000);
    await flush();
    expect(harness.texts.at(-1)).toContain("审批超时");
    // 超时后再点按钮：只回一条「已处理」，不再产生 permission.resolve。
    const ack = await harness.handlers().onCardAction({ event: { operator: { open_id: "ou_owner" }, action: { value: { k: "perm:ABCD2345:allow-once" } } } });
    expect(ack?.toast?.content).toContain("已处理");
    expect(harness.commands.some((command) => command.type === "permission.resolve")).toBe(false);
  });

  it("ignores permission requests from sessions that are not IM-bound", async () => {
    const harness = await createHarness();
    harness.gateway.start();
    harness.gateway.handleRuntimeMessage(permissionRequest("other-session"));
    await flush();
    expect(harness.cards).toHaveLength(0);
  });

  it("clears the pending approval when the desktop answered first", async () => {
    const harness = await withConversation();
    harness.gateway.handleRuntimeMessage(permissionRequest());
    await flush();
    harness.gateway.handleRuntimeMessage({ type: "permission.dismiss", id: "permission-1" });
    await flush();
    expect(JSON.stringify(harness.patches.at(-1)?.card)).toContain("已在桌面端处理");
    const ack = await harness.handlers().onCardAction({ event: { operator: { open_id: "ou_owner" }, action: { value: { k: "perm:ABCD2345:allow-once" } } } });
    expect(ack?.toast?.content).toContain("已处理");
  });
});

describe("testChannel", () => {
  it("reports the bot name on success and a readable error on a bad secret", async () => {
    const harness = await createHarness();
    await harness.gateway.testChannel({ requestId: "r1", channelId: "feishu" });
    expect(harness.pushes.at(-1)).toMatchObject({ type: "im.test-result", requestId: "r1", ok: true, botName: "值班机器人" });

    const failing = await createHarness({ secret: null });
    await failing.gateway.testChannel({ requestId: "r2", channelId: "feishu" });
    const result = failing.pushes.at(-1);
    expect(result?.type === "im.test-result" && result).toMatchObject({ ok: false });
    expect(result?.type === "im.test-result" && result.message).toContain("App Secret");
  });
});

describe("自定义通道（脚本接入的本地 HTTP 端点）", () => {
  /** HTTP 服务器要真的跑完一次事件循环，光 await setTimeout(0) 不够稳定。 */
  const waitFor = async (check: () => Promise<boolean> | boolean, timeoutMs = 2_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    throw new Error("等待超时");
  };

  it("POST 一条消息走同一条网关链路（白名单/绑定/模型），答案从 /v1/replies 取回", async () => {
    const harness = await createHarness({
      channel: { id: "hook", kind: "custom", appId: "", host: "127.0.0.1", port: 0, allowFrom: ["ou_owner"] }
    });
    harness.gateway.start();
    await flush();
    const status = harness.gateway.status().channels.find((item) => item.channelId === "hook");
    expect(status?.state).toBe("connected");
    expect(status?.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/u);
    const base = status!.endpoint!;

    // Token 不对：401，而且绝不能有会话被建出来。
    const denied = await fetch(`${base}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong" },
      body: JSON.stringify({ peerId: "ou_owner", text: "hi" })
    });
    expect(denied.status).toBe(401);

    const accepted = await fetch(`${base}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer app-secret" },
      body: JSON.stringify({ peerId: "ou_owner", text: "帮我看看今天发了什么版", messageId: "custom-1" })
    });
    expect(accepted.status).toBe(202);
    await waitFor(() => harness.commands.some((command) => command.type === "im.session.ensure"));
    const ensure = [...harness.commands].reverse().find((command) => command.type === "im.session.ensure");
    expect(ensure?.type === "im.session.ensure" && ensure.sessionKey).toBe("custom:hook:p2p:ou_owner");

    ready(harness);
    await flush();
    expect(harness.commands.at(-1)).toMatchObject({ type: "im.prompt", sessionId: "sess-1" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "ok", text: "今天发了 1.15.1，只含毛玻璃修复。" });

    await waitFor(async () => {
      const response = await fetch(`${base}/replies?since=0&token=app-secret`);
      const body = await response.json() as { items?: { text: string }[] };
      return (body.items ?? []).some((item) => item.text.includes("1.15.1"));
    });
  });

  it("同一个 messageId 重投不会跑第二次（平台重投是常态）", async () => {
    const harness = await createHarness({
      channel: { id: "hook", kind: "custom", appId: "", host: "127.0.0.1", port: 0, allowFrom: ["ou_owner"] }
    });
    harness.gateway.start();
    await flush();
    const base = harness.gateway.status().channels.find((item) => item.channelId === "hook")!.endpoint!;
    for (let index = 0; index < 2; index += 1) {
      await fetch(`${base}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer app-secret" },
        body: JSON.stringify({ peerId: "ou_owner", text: "重投测试", messageId: "dup-1" })
      });
    }
    await flush(20);
    const ensures = harness.commands.filter((command) => command.type === "im.session.ensure");
    expect(ensures).toHaveLength(1);
  });

  // 2026-11-17：内网脚本已经做了鉴权，通道侧允许「放行所有 peerId」。
  // 一人一会话本来就是既有行为（会话键带 peerId、绑定落盘），这里钉住的是**放行**本身。
  const customHarness = async (patch: Partial<ImChannelConfig>) => {
    const harness = await createHarness({
      channel: { id: "hook", kind: "custom", appId: "", host: "127.0.0.1", port: 0, allowFrom: ["ou_owner"], ...patch }
    });
    harness.gateway.start();
    await flush();
    const base = harness.gateway.status().channels.find((item) => item.channelId === "hook")!.endpoint!;
    const post = (peerId: string, messageId: string) => fetch(`${base}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer app-secret" },
      body: JSON.stringify({ peerId, text: "帮我看看", messageId })
    });
    return { harness, post, base };
  };
  const ensuresOf = (harness: Awaited<ReturnType<typeof createHarness>>) =>
    harness.commands.filter((command) => command.type === "im.session.ensure");
  /** 自定义通道的出站都进 outbox：拒绝提示从 /v1/replies 读回来（不走 fake api）。 */
  const repliesOf = async (base: string): Promise<string[]> => {
    const response = await fetch(`${base}/replies?since=0&token=app-secret`);
    const body = await response.json() as { items?: { text: string }[] };
    return (body.items ?? []).map((item) => item.text);
  };

  it("放行所有 peerId：白名单空也受理，且每个 peer 各自一条独立会话", async () => {
    const { harness, post, base } = await customHarness({ allowFrom: [], allowAny: true });
    expect((await post("zhangsan", "m-1")).status).toBe(202);
    await waitFor(() => ensuresOf(harness).length === 1);
    expect((await post("lisi", "m-2")).status).toBe(202);
    await waitFor(() => ensuresOf(harness).length === 2);
    const keys = ensuresOf(harness).map((command) => (command as { sessionKey: string }).sessionKey);
    expect(new Set(keys)).toEqual(new Set(["custom:hook:p2p:zhangsan", "custom:hook:p2p:lisi"]));
    expect((await repliesOf(base)).some((text) => text.includes("授权名单"))).toBe(false);
  });

  it("放行所有 peerId：开关优先于白名单（名单里有别人也照样受理）", async () => {
    const { harness, post, base } = await customHarness({ allowFrom: ["someone-else"], allowAny: true });
    expect((await post("zhangsan", "m-3")).status).toBe(202);
    await waitFor(() => ensuresOf(harness).length === 1);
    expect((await repliesOf(base)).some((text) => text.includes("授权名单"))).toBe(false);
  });

  it("allowAny 缺省时白名单空仍拒绝（安全默认不能破）", async () => {
    const { harness, post, base } = await customHarness({ allowFrom: [] });
    expect((await post("zhangsan", "m-4")).status).toBe(202);
    await waitFor(async () => (await repliesOf(base)).some((text) => text.includes("未配置授权名单")));
    expect(ensuresOf(harness)).toHaveLength(0);
  });

  it("飞书通道即使配置了 allowAny 也仍按白名单拒绝（公网平台不受这个开关影响）", async () => {
    const harness = await createHarness({ channel: { allowFrom: ["ou_someone_else"], allowAny: true } });
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush(20);
    expect(harness.commands.filter((command) => command.type === "im.session.ensure")).toHaveLength(0);
    expect(harness.texts.some((text) => text.includes("你不在授权名单里"))).toBe(true);
  });
});

describe("会话标题按通道名生成", () => {
  const base = (patch: Partial<ImChannelConfig>): ImChannelConfig => ({
    id: "hook",
    kind: "custom",
    enabled: true,
    appId: "",
    allowFrom: ["zhangsan"],
    accessMode: "workspace",
    ...patch
  });

  it("自定义通道用「label · 完整 peerId」（peerId 是脚本给的账号，不截断）", () => {
    expect(imSessionTitle(base({ label: "内网工单" }), "zhangsan")).toBe("内网工单 · zhangsan");
  });

  it("飞书用「label · open_id 前 8 位」；label 为空时回落中文名", () => {
    const feishu = base({ id: "feishu", kind: "feishu", appId: "cli_1", allowFrom: ["ou_owner"] });
    expect(imSessionTitle({ ...feishu, label: "值班机器人" }, "ou_0123456789")).toBe("值班机器人 · ou_01234");
    expect(imSessionTitle(feishu, "ou_0123456789")).toBe("飞书 · ou_01234");
    expect(imSessionTitle(base({}), "zhangsan")).toBe("自定义通道 · zhangsan");
  });

  it("超长标题按上限截断（peerId 上限 120 字，不能把侧栏撑爆）", () => {
    const title = imSessionTitle(base({ label: "内网工单" }), "p".repeat(120));
    expect(title.length).toBe(IM_SESSION_TITLE_MAX);
    expect(title.startsWith("内网工单 · p")).toBe(true);
  });

  it("新会话请求带的是通道名，而不是写死的「飞书」", async () => {
    const harness = await createHarness({ channel: { label: "值班机器人" } });
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent());
    await flush();
    const ensure = harness.commands.find((command) => command.type === "im.session.ensure");
    expect(ensure?.type === "im.session.ensure" && ensure.title).toBe("值班机器人 · ou_owner");
  });
});

describe("P1.1 Always-On 品牌去 CA 化与休眠自愈联动", () => {
  it("Personal 模式所有卡片标题与回复使用自定义总控名称而非硬编码 CA", async () => {
    const harness = await createHarness();
    harness.settings.personal = {
      enabled: true,
      primaryChannelId: "feishu",
      workerAccessMode: "workspace",
      name: "黄土豆大管家"
    };
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent({ messageId: "om_brand_1", text: "帮我看看今天日程" }));
    await flush();
    expect(harness.cards[0]?.card.header?.title.content).toBe("黄土豆大管家 · 处理中");
    expect(harness.cards[0]?.card.header?.title.content).not.toContain("CA");

    ready(harness);
    await flush();
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "start" });
    harness.gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-1", phase: "end", status: "ok", text: "今天下午 3 点有评审会。" });
    await flush();
    expect(JSON.stringify(harness.patches.at(-1)?.card)).toContain("黄土豆大管家");
    expect(JSON.stringify(harness.patches.at(-1)?.card)).not.toContain('"CA"');

    // 审批卡与主动推送卡同样带自定义名称
    harness.gateway.handleRuntimeMessage({
      type: "permission",
      request: {
        id: "perm-brand-1",
        toolName: "bash",
        summary: "git status",
        args: { command: "git status" },
        risk: "command",
        principal: { kind: "root-agent", sessionId: "sess-1", agentId: "default" }
      }
    });
    await flush();
    expect(harness.cards.at(-1)?.card.header?.title.content).toBe("黄土豆大管家 · 需要你确认");

    harness.gateway.handleRuntimeMessage({
      type: "im.proactive",
      sessionId: "sess-1",
      title: "",
      text: "巡检已完成"
    });
    await flush();
    expect(harness.cards.at(-1)?.card.header?.title.content).toBe("黄土豆大管家 · 任务回报");
  });

  it("onPowerSuspend 与 onPowerResume 仅通知活跃启用通道，跳过已挂起的次通道", async () => {
    const dir = await tempDir("power");
    const calls: string[] = [];
    const primary: ImChannelConfig = {
      id: "feishu-main",
      kind: "feishu",
      enabled: true,
      appId: "cli_main",
      allowFrom: ["ou_owner"],
      accessMode: "workspace"
    };
    const secondary: ImChannelConfig = {
      id: "feishu-sub",
      kind: "feishu",
      enabled: true,
      appId: "cli_sub",
      allowFrom: ["ou_owner"],
      accessMode: "workspace"
    };
    const settings: DesktopSettings = {
      ...defaultSettings(),
      im: { enabled: true, channels: [primary, secondary] },
      personal: { enabled: true, primaryChannelId: "feishu-main", workerAccessMode: "workspace" }
    };
    const gateway = new ImGateway({
      userDataDir: dir,
      getSettings: () => settings,
      getSecret: () => "secret",
      sendCommand: () => undefined,
      push: () => undefined,
      createApi: () => ({
        tenantToken: async () => ({ ok: true, data: "t" }),
        botInfo: async () => ({ ok: true, data: { name: "Bot" } }),
        sendText: async () => ({ ok: true, data: { messageId: "m" } }),
        sendCard: async () => ({ ok: true, data: { messageId: "c" } }),
        patchCard: async (messageId) => ({ ok: true, data: { messageId } })
      }),
      createWs: (cfg) => ({
        start: async () => undefined,
        dispose: () => undefined,
        suspendForSleep: () => { calls.push(`suspend:${cfg.id}`); },
        reconnectNow: (reason) => { calls.push(`resume:${cfg.id}:${reason}`); }
      })
    });
    gateway.start();
    gateway.onPowerSuspend();
    gateway.onPowerResume();
    expect(calls).toEqual(["suspend:feishu-main", "resume:feishu-main:power-resume"]);
    gateway.dispose();
  });

  it("P1.3: Personal 主通道发送 /new 后，下一条消息携带 freshMain=true 且不再复用旧 mainSessionPath", async () => {
    const harness = await createHarness();
    harness.settings.personal = {
      enabled: true,
      primaryChannelId: "feishu",
      workerAccessMode: "workspace",
      name: "黄土豆大管家",
      mainSessionPath: "D:/sessions/old-main.jsonl"
    };
    harness.gateway.start();

    // 首条消息正常复用已有主线
    harness.handlers().onEvent(feishuEvent({ messageId: "om_p13_1", text: "你好" }));
    await flush();
    const firstEnsure = harness.commands.find((cmd) => cmd.type === "im.session.ensure");
    expect(firstEnsure?.type === "im.session.ensure" && firstEnsure.sessionPath).toBe("D:/sessions/old-main.jsonl");
    expect(firstEnsure?.type === "im.session.ensure" && firstEnsure.freshMain).toBeUndefined();
    ready(harness, { sessionId: "sess-old", sessionPath: "D:/sessions/old-main.jsonl", created: false });
    await flush();

    // 发送 /new 开启新主线
    harness.handlers().onEvent(feishuEvent({ messageId: "om_p13_new", text: "/new" }));
    await flush();
    expect(harness.texts.at(-1)).toContain("新主线话题");
    expect(harness.texts.at(-1)).toContain("黄土豆大管家");

    // 下一条消息必须携带 freshMain=true 且省略旧 mainSessionPath
    harness.handlers().onEvent(feishuEvent({ messageId: "om_p13_2", text: "开启新话题聊聊周报" }));
    await flush();
    const ensures = harness.commands.filter((cmd) => cmd.type === "im.session.ensure");
    expect(ensures).toHaveLength(2);
    const secondEnsure = ensures[1];
    expect(secondEnsure?.type === "im.session.ensure" && secondEnsure.freshMain).toBe(true);
    expect(secondEnsure?.type === "im.session.ensure" && secondEnsure.sessionPath).toBeUndefined();

    // ready 之后清零 pendingFreshMain，后续消息恢复复用新主线
    harness.settings.personal.mainSessionPath = "D:/sessions/new-main.jsonl";
    ready(harness, { sessionId: "sess-new", sessionPath: "D:/sessions/new-main.jsonl", created: true });
    await flush();

    harness.handlers().onEvent(feishuEvent({ messageId: "om_p13_3", text: "继续聊" }));
    await flush();
    const thirdEnsure = harness.commands.filter((cmd) => cmd.type === "im.session.ensure")[2];
    expect(thirdEnsure?.type === "im.session.ensure" && thirdEnsure.freshMain).toBeUndefined();
    expect(thirdEnsure?.type === "im.session.ensure" && thirdEnsure.sessionPath).toBe("D:/sessions/new-main.jsonl");
  });
});

describe("P1.5 审批持久化、归属校验、交互拍板/建议卡与图文件闭环", () => {
  it("审批持久化跨重启恢复，且拒绝跨账号 / 跨会话 /allow 越权批复", async () => {
    const dir = await tempDir("p15-persist");
    const commands: RuntimeCommand[] = [];
    const texts: string[] = [];
    let wsHandlers: ImWsHandlers | undefined;
    const settings: DesktopSettings = {
      ...defaultSettings(),
      im: {
        enabled: true,
        channels: [{
          id: "feishu",
          kind: "feishu",
          enabled: true,
          appId: "cli_1",
          allowFrom: ["ou_owner", "ou_other"],
          accessMode: "workspace",
          approvalTimeoutMs: 60_000
        }]
      },
      personal: { enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace", name: "黄土豆大管家" }
    };
    const makeGateway = () => new ImGateway({
      userDataDir: dir,
      getSettings: () => settings,
      getSecret: () => "secret",
      sendCommand: (cmd) => commands.push(cmd),
      push: () => undefined,
      now: () => 2_000_000,
      makeApprovalCode: () => "SAFE9988",
      createApi: () => ({
        tenantToken: async () => ({ ok: true, data: "t" }),
        botInfo: async () => ({ ok: true, data: { name: "Bot" } }),
        sendText: async (_c, text) => { texts.push(text); return { ok: true, data: { messageId: "m-t" } }; },
        sendCard: async () => ({ ok: true, data: { messageId: "m-c" } }),
        patchCard: async (id) => ({ ok: true, data: { messageId: id } })
      }),
      createWs: (_cfg, _secret, h) => {
        wsHandlers = h;
        return { start: async () => undefined, dispose: () => undefined };
      }
    });

    // 第一实例：建立对话并发出审批卡
    const gw1 = makeGateway();
    gw1.start();
    wsHandlers!.onEvent(feishuEvent({ openId: "ou_owner", messageId: "om_init", text: "跑一下构建" }));
    await flush();
    const ensure = commands.find((c) => c.type === "im.session.ensure") as Extract<RuntimeCommand, { type: "im.session.ensure" }>;
    gw1.handleRuntimeMessage({ type: "im.session.ready", requestId: ensure.requestId, sessionKey: ensure.sessionKey, sessionId: "sess-p15", sessionPath: "D:/s.jsonl", created: true });
    gw1.handleRuntimeMessage({
      type: "permission",
      request: {
        id: "perm-persist-1",
        toolName: "bash",
        summary: "npm test",
        args: { command: "npm test" },
        risk: "command",
        principal: { kind: "root-agent", sessionId: "sess-p15", agentId: "coder" }
      }
    });
    await flush();
    gw1.dispose();

    // 第二实例（模拟重启）：自动恢复待审状态
    const gw2 = makeGateway();
    gw2.start();
    // 另一个白名单成员尝试 /allow SAFE9988 -> 必须被归属校验拦截！
    wsHandlers!.onEvent(feishuEvent({ openId: "ou_other", messageId: "om_hijack", text: "/allow SAFE9988" }));
    await flush();
    expect(commands.some((c) => c.type === "permission.resolve")).toBe(false);
    expect(texts.at(-1)).toContain("无权批复");

    // 原 Owner 通过卡片点击 allow-always -> 放行并下发 allow-always！
    const ack = await wsHandlers!.onCardAction({
      event: { operator: { open_id: "ou_owner" }, action: { value: { k: "perm:SAFE9988:allow-always" } } }
    });
    expect(ack?.toast?.content).toContain("记住");
    expect(commands.at(-1)).toEqual({ type: "permission.resolve", id: "perm-persist-1", decision: "allow-always" });
    gw2.dispose();
  });

  it("处理 im.question 与 im.proposal 交互卡并转发 personal.question.answer / personal.proposal.resolve", async () => {
    const harness = await createHarness();
    harness.settings.personal = { enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace", name: "黄土豆大管家" };
    harness.gateway.start();
    harness.handlers().onEvent(feishuEvent({ messageId: "om_q_init", text: "开始" }));
    await flush();
    ready(harness);
    await flush();

    expect(harness.gateway.handleRuntimeMessage({
      type: "im.question",
      sessionId: "sess-1",
      taskId: "task_42",
      runId: "run_42",
      taskName: "升级路由",
      agentName: "研发助手",
      workspace: "D:/Projects/pay-svc",
      question: "采用方案 A 还是 B？",
      options: ["方案 A", "方案 B"]
    })).toBe(true);
    await flush();
    expect(JSON.stringify(harness.cards.at(-1)?.card)).toContain("q:task_42:run_42:1");

    const qAck = await harness.handlers().onCardAction({
      event: { operator: { open_id: "ou_owner" }, action: { value: { k: "q:task_42:run_42:1" } } }
    });
    expect(qAck?.toast?.content).toContain("方案 B");
    expect(harness.commands.at(-1)).toEqual({
      type: "personal.question.answer",
      taskId: "task_42",
      runId: "run_42",
      answer: "方案 B"
    });

    expect(harness.gateway.handleRuntimeMessage({
      type: "im.proposal",
      proposal: {
        id: "prop_9",
        name: "每日代码巡检",
        prompt: "检查 PR",
        workspace: "D:/Projects/pay-svc",
        agentId: "coder",
        agentName: "研发助手",
        accessMode: "read-only",
        source: "cron",
        createdAt: 1000
      }
    })).toBe(true);
    await flush();
    expect(JSON.stringify(harness.cards.at(-1)?.card)).toContain("obs:prop_9:approve");

    const obsAck = await harness.handlers().onCardAction({
      event: { operator: { open_id: "ou_owner" }, action: { value: { k: "obs:prop_9:approve" } } }
    });
    expect(obsAck?.toast?.content).toContain("批准");
    expect(harness.commands.at(-1)).toEqual({
      type: "personal.proposal.resolve",
      id: "prop_9",
      action: "approve"
    });
  });

  it("入站文件防路径穿越安全落盘 inbox，出站主动回报附带上传并回传可读交付文件/图片", async () => {
    expect(sanitizeImInboxFileName("../../etc/passwd", ".txt")).toBe("passwd.txt");
    expect(sanitizeImInboxFileName("C:\\evil\\..\\report.pdf", ".bin")).toBe("report.pdf");

    const dir = await tempDir("p15-media");
    const inboxDir = join(dir, "inbox");
    const reportPath = join(dir, "daily-brief.md");
    const chartPath = join(dir, "trend.png");
    writeFileSync(reportPath, "# AI 每日新闻日报\n测试正文", "utf8");
    writeFileSync(chartPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const uploadedFiles: string[] = [];
    const uploadedImages: string[] = [];
    const sentMedia: string[] = [];
    const commands: RuntimeCommand[] = [];
    let wsHandlers: ImWsHandlers | undefined;
    const settings: DesktopSettings = {
      ...defaultSettings(),
      im: {
        enabled: true,
        channels: [{ id: "feishu", kind: "feishu", enabled: true, appId: "cli_1", allowFrom: ["ou_owner"], accessMode: "workspace" }]
      },
      personal: { enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace", name: "黄土豆大管家" }
    };

    const gateway = new ImGateway({
      userDataDir: dir,
      inboxDir,
      getSettings: () => settings,
      getSecret: () => "secret",
      sendCommand: (cmd) => commands.push(cmd),
      push: () => undefined,
      now: () => Date.UTC(2026, 11, 30, 8, 0, 0),
      createApi: () => ({
        tenantToken: async () => ({ ok: true, data: "t" }),
        botInfo: async () => ({ ok: true, data: { name: "Bot" } }),
        sendText: async () => ({ ok: true, data: { messageId: "mt" } }),
        sendCard: async () => ({ ok: true, data: { messageId: "mc" } }),
        patchCard: async (id) => ({ ok: true, data: { messageId: id } }),
        downloadMessageResource: async () => ({ ok: true, data: { buffer: Buffer.from("hello file"), contentType: "application/pdf" } }),
        uploadFile: async (_buf, name) => { uploadedFiles.push(name); return { ok: true, data: { fileKey: `fk_${name}` } }; },
        uploadImage: async (_buf, name) => { uploadedImages.push(name ?? ""); return { ok: true, data: { imageKey: `ik_${name}` } }; },
        sendFile: async (_chat, key) => { sentMedia.push(`file:${key}`); return { ok: true, data: { messageId: "mf" } }; },
        sendImage: async (_chat, key) => { sentMedia.push(`image:${key}`); return { ok: true, data: { messageId: "mi" } }; }
      }),
      createWs: (_cfg, _s, h) => {
        wsHandlers = h;
        return { start: async () => undefined, dispose: () => undefined };
      }
    });
    gateway.start();

    // 1) 入站带路径穿越文件名的飞书文件事件 -> 安全落盘在 inbox/2026-12-30/
    wsHandlers!.onEvent({
      schema: "2.0",
      header: { event_id: "ev_f1", event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_owner" }, sender_type: "user" },
        message: {
          message_id: "om_file_1",
          chat_id: "oc_chat",
          chat_type: "p2p",
          message_type: "file",
          content: JSON.stringify({ file_key: "fk_1", file_name: "../../secret/spec.pdf" })
        }
      }
    });
    await flush();
    const ensure = commands.find((c) => c.type === "im.session.ensure") as Extract<RuntimeCommand, { type: "im.session.ensure" }>;
    gateway.handleRuntimeMessage({ type: "im.session.ready", requestId: ensure.requestId, sessionKey: ensure.sessionKey, sessionId: "sess-media", sessionPath: "D:/m.jsonl", created: true });
    await flush();
    const promptCmd = commands.find((c) => c.type === "im.prompt") as Extract<RuntimeCommand, { type: "im.prompt" }>;
    expect(promptCmd.text).toContain("spec.pdf");
    const expectedPath = join(inboxDir, "2026-12-30", `${Date.UTC(2026, 11, 30, 8, 0, 0)}-spec.pdf`);
    expect(existsSync(expectedPath)).toBe(true);

    // 2) 出站主动汇报附带 .md 报告与 .png 图表 -> 自动上传并直传飞书
    gateway.handleRuntimeMessage({
      type: "im.proactive",
      sessionId: "sess-media",
      title: "离歌 · AI每日新闻日报",
      text: "今日日报已生成",
      attachments: [
        { path: reportPath, name: "daily-brief.md" },
        { path: chartPath, name: "trend.png" }
      ]
    });
    await flush();
    expect(uploadedFiles).toEqual(["daily-brief.md"]);
    expect(uploadedImages).toEqual(["trend.png"]);
    expect(sentMedia).toEqual(["file:fk_daily-brief.md", "image:ik_trend.png"]);
    gateway.dispose();
  });

  it("P2.2: coalesces rapid consecutive messages into one turn, supports /steer while busy, and swaps EYES->DONE reaction", async () => {
    const dir = await tempDir("p2-2-coalesce");
    const commands: RuntimeCommand[] = [];
    const texts: string[] = [];
    const cards: unknown[] = [];
    const reactionOps: string[] = [];
    let wsHandlers: ImWsHandlers | undefined;
    let now = 1_000_000;
    let nextTimer = 1;
    const timers = new Map<number, { at: number; fn: () => void }>();
    const advance = (ms: number): void => {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = target;
    };

    const settings: DesktopSettings = {
      ...defaultSettings(),
      im: {
        enabled: true,
        channels: [{ id: "feishu", kind: "feishu", enabled: true, appId: "cli_1", allowFrom: ["ou_owner"], accessMode: "workspace" }]
      }
    };

    const gateway = new ImGateway({
      userDataDir: dir,
      collectDebounceMs: 1_500,
      getSettings: () => settings,
      getSecret: () => "secret",
      sendCommand: (cmd) => commands.push(cmd),
      push: () => undefined,
      now: () => now,
      schedule: (fn, ms) => {
        const id = nextTimer++;
        timers.set(id, { at: now + ms, fn });
        return id;
      },
      cancel: (id) => { timers.delete(id); },
      createApi: () => ({
        tenantToken: async () => ({ ok: true, data: "t" }),
        botInfo: async () => ({ ok: true, data: { name: "Bot" } }),
        sendText: async (_chat, text) => { texts.push(text); return { ok: true, data: { messageId: "mt" } }; },
        sendCard: async (_chat, card) => { cards.push(card); return { ok: true, data: { messageId: "mc" } }; },
        patchCard: async (id) => ({ ok: true, data: { messageId: id } }),
        addReaction: async (msgId, emoji) => { reactionOps.push(`add:${msgId}:${emoji}`); return { ok: true, data: { reactionId: `r_${emoji}` } }; },
        deleteReaction: async (msgId, reactId) => { reactionOps.push(`del:${msgId}:${reactId}`); return { ok: true, data: {} }; }
      }),
      createWs: (_cfg, _s, h) => {
        wsHandlers = h;
        return { start: async () => undefined, dispose: () => undefined };
      }
    });
    gateway.start();

    const sendEvent = (messageId: string, text: string) => wsHandlers!.onEvent({
      schema: "2.0",
      header: { event_id: `ev_${messageId}`, event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_owner" }, sender_type: "user" },
        message: { message_id: messageId, chat_id: "oc_chat", chat_type: "p2p", message_type: "text", content: JSON.stringify({ text }) }
      }
    });

    // 连发两条消息（间隔 400ms < 1500ms）-> 合并为一条 prompt，且只发一张「处理中」卡片
    sendEvent("om_b1", "帮我查一下今天的日志");
    await flush();
    advance(400);
    sendEvent("om_b2", "重点看支付超时报错");
    await flush();
    expect(commands.filter((c) => c.type === "im.session.ensure")).toHaveLength(0);
    expect(cards).toHaveLength(0);

    advance(1_500);
    await flush();
    const ensures = commands.filter((c) => c.type === "im.session.ensure") as Extract<RuntimeCommand, { type: "im.session.ensure" }>[];
    expect(ensures).toHaveLength(1);
    expect(cards).toHaveLength(1);

    gateway.handleRuntimeMessage({
      type: "im.session.ready",
      requestId: ensures[0]!.requestId,
      sessionKey: ensures[0]!.sessionKey,
      sessionId: "sess-p22",
      sessionPath: "D:/s.jsonl",
      created: true
    });
    await flush();
    const prompts = commands.filter((c) => c.type === "im.prompt") as Extract<RuntimeCommand, { type: "im.prompt" }>[];
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.text).toBe("帮我查一下今天的日志\n重点看支付超时报错");

    // 回合运行中发送 /steer -> 下发 im.steer，不中断当前回复
    gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-p22", phase: "start" });
    sendEvent("om_steer", "/steer 顺便按接口名分组统计");
    await flush();
    expect(commands).toContainEqual({ type: "im.steer", sessionId: "sess-p22", text: "顺便按接口名分组统计" });
    expect(texts.some((t) => t.includes("热插话"))).toBe(true);

    // 回合正常结束 -> 删除 EYES 并追加 DONE 表情
    gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-p22", phase: "end", status: "ok", text: "已查完日志" });
    await flush();
    expect(reactionOps).toContain("add:om_b2:EYES");
    expect(reactionOps).toContain("del:om_b2:r_EYES");
    expect(reactionOps).toContain("add:om_b2:DONE");
    gateway.dispose();
  });

  it("P2.3: enforces Feishu group allowlist (deny-first), isolates thread sessions, and hard-clamps accessMode to read-only without Personal mainline access", async () => {
    const dir = await tempDir("p2-3-group");
    const commands: RuntimeCommand[] = [];
    const texts: string[] = [];
    let wsHandlers: ImWsHandlers | undefined;

    const settings: DesktopSettings = {
      ...defaultSettings(),
      im: {
        enabled: true,
        channels: [{
          id: "feishu",
          kind: "feishu",
          enabled: true,
          appId: "cli_1",
          allowFrom: ["ou_owner"],
          accessMode: "full",
          groupEnabled: true,
          allowGroups: ["oc_team_allowed"]
        }]
      },
      personal: {
        enabled: true,
        primaryChannelId: "feishu",
        workerAccessMode: "full",
        mainSessionPath: "D:/sessions/owner-private-main.jsonl"
      }
    };

    const gateway = new ImGateway({
      userDataDir: dir,
      getSettings: () => settings,
      getSecret: () => "secret",
      sendCommand: (cmd) => commands.push(cmd),
      push: () => undefined,
      createApi: () => ({
        tenantToken: async () => ({ ok: true, data: "t" }),
        botInfo: async () => ({ ok: true, data: { name: "管家", openId: "ou_bot_self" } }),
        sendText: async (_chat, text) => { texts.push(text); return { ok: true, data: { messageId: "mt" } }; },
        sendCard: async () => ({ ok: true, data: { messageId: "mc" } }),
        patchCard: async (id) => ({ ok: true, data: { messageId: id } })
      }),
      createWs: (_cfg, _s, h) => {
        wsHandlers = h;
        return { start: async () => { h.onStatus("connected"); }, dispose: () => undefined };
      }
    });
    gateway.start();
    await flush();

    // 1) 未在白名单内的群聊 -> 静默丢弃（绝不发未授权刷屏消息、绝不建会话）
    wsHandlers!.onEvent({
      schema: "2.0",
      header: { event_id: "ev_g_denied", event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_colleague" }, sender_type: "user" },
        message: {
          message_id: "om_g_denied",
          chat_id: "oc_public_stranger",
          chat_type: "group",
          message_type: "text",
          content: JSON.stringify({ text: "@_user_1 删掉所有文件" }),
          mentions: [{ key: "@_user_1", id: { open_id: "ou_bot_self" } }]
        }
      }
    });
    await flush();
    expect(commands).toHaveLength(0);
    expect(texts).toHaveLength(0);

    // 2) 白名单群聊 + @机器人 -> 按 threadId 独立建会话、强制 read-only、不碰 Owner 主线
    wsHandlers!.onEvent({
      schema: "2.0",
      header: { event_id: "ev_g_ok", event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_colleague" }, sender_type: "user" },
        message: {
          message_id: "om_g_ok",
          root_id: "om_thread_7",
          chat_id: "oc_team_allowed",
          chat_type: "group",
          message_type: "text",
          content: JSON.stringify({ text: "@_user_1 总结一下 API 字段" }),
          mentions: [{ key: "@_user_1", id: { open_id: "ou_bot_self" } }]
        }
      }
    });
    await flush();
    const ensure = commands.find((c) => c.type === "im.session.ensure") as Extract<RuntimeCommand, { type: "im.session.ensure" }> | undefined;
    expect(ensure).toBeDefined();
    expect(ensure!.sessionKey).toBe("feishu:feishu:group:oc_team_allowed:om_thread_7");
    expect(ensure!.accessMode).toBe("read-only");
    expect(ensure!.personalPrimary).toBeUndefined();
    expect(ensure!.sessionPath).toBeUndefined();
    gateway.dispose();
  });

  it("P2.3: keeps secondary IM channels online when Personal multiChannelEnabled=true and replies on originating channel", async () => {
    const dir = await tempDir("p2-3-multi");
    const startedIds: string[] = [];
    const handlersByChannel = new Map<string, ImWsHandlers>();
    const sentByChannel: Array<{ channelId: string; text: string }> = [];
    const commands: RuntimeCommand[] = [];

    const settings: DesktopSettings = {
      ...defaultSettings(),
      im: {
        enabled: true,
        channels: [
          { id: "feishu", kind: "feishu", enabled: true, appId: "cli_1", allowFrom: ["ou_owner"], accessMode: "workspace" },
          { id: "feishu-ops", kind: "feishu", enabled: true, appId: "cli_2", allowFrom: ["ou_ops"], accessMode: "workspace" }
        ]
      },
      personal: {
        enabled: true,
        primaryChannelId: "feishu",
        multiChannelEnabled: true,
        workerAccessMode: "workspace",
        mainSessionPath: "D:/sessions/personal-main.jsonl"
      }
    };

    const gateway = new ImGateway({
      userDataDir: dir,
      getSettings: () => settings,
      getSecret: () => "secret",
      sendCommand: (cmd) => commands.push(cmd),
      push: () => undefined,
      createApi: (cfg) => ({
        tenantToken: async () => ({ ok: true, data: "t" }),
        botInfo: async () => ({ ok: true, data: { name: "Bot" } }),
        sendText: async (_chat, text) => { sentByChannel.push({ channelId: cfg.id, text }); return { ok: true, data: { messageId: "mt" } }; },
        sendCard: async () => ({ ok: false, message: "plain" }),
        patchCard: async (id) => ({ ok: true, data: { messageId: id } })
      }),
      createWs: (cfg, _s, h) => {
        handlersByChannel.set(cfg.id, h);
        return {
          start: async () => { startedIds.push(cfg.id); h.onStatus("connected"); },
          dispose: () => undefined
        };
      }
    });
    gateway.start();
    await flush();

    // 开启 multiChannelEnabled 后两条通道同时在线（不挂起副通道）
    expect(startedIds).toEqual(["feishu", "feishu-ops"]);
    const st = gateway.status();
    expect(st.channels.find((c) => c.channelId === "feishu")?.personalRole).toBe("primary");
    expect(st.channels.find((c) => c.channelId === "feishu-ops")?.personalRole).toBe("secondary");
    expect(st.channels.find((c) => c.channelId === "feishu-ops")?.state).toBe("connected");

    // 经副通道 feishu-ops 发起对话，回复只走 feishu-ops，不串台到 feishu
    handlersByChannel.get("feishu-ops")!.onEvent({
      schema: "2.0",
      header: { event_id: "ev_c1", event_type: "im.message.receive_v1" },
      event: {
        sender: { sender_id: { open_id: "ou_ops" }, sender_type: "user" },
        message: { message_id: "om_c1", chat_id: "oc_ops", chat_type: "p2p", message_type: "text", content: JSON.stringify({ text: "查一下构建状态" }) }
      }
    });
    await flush();
    const ensure = commands.find((c) => c.type === "im.session.ensure") as Extract<RuntimeCommand, { type: "im.session.ensure" }>;
    expect(ensure.sessionKey).toBe("feishu:feishu-ops:p2p:ou_ops");
    expect(ensure.personalPrimary).toBeUndefined();
    gateway.handleRuntimeMessage({ type: "im.session.ready", requestId: ensure.requestId, sessionKey: ensure.sessionKey, sessionId: "sess-ops", sessionPath: "D:/c.jsonl", created: true });
    gateway.handleRuntimeMessage({ type: "im.turn", sessionId: "sess-ops", phase: "end", status: "ok", text: "构建全部通过" });
    await flush();
    expect(sentByChannel.some((item) => item.channelId === "feishu-ops" && item.text.includes("构建全部通过"))).toBe(true);
    expect(sentByChannel.some((item) => item.channelId === "feishu")).toBe(false);
    gateway.dispose();
  });
});
