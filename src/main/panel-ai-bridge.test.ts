import { describe, expect, it, vi } from "vitest";
import { PanelAiBridge, PanelBridgeError, PanelPushStore } from "./panel-ai-bridge.js";
import type { GalleryCapability } from "../shared/gallery.js";
import type { PanelAiModelsResponse } from "../shared/panel.js";
import type { ThinkingLevel } from "../shared/protocol.js";

function createBridge(options: {
  capabilities?: Record<string, GalleryCapability[]>;
  listModels?: (appId: string) => PanelAiModelsResponse;
  resolveDefaults?: (appId: string) => { model?: string; thinkingLevel?: ThinkingLevel };
  maxConcurrentPerApp?: number;
  maxRequestsPerMinute?: number;
  maxSessionPerMinute?: number;
  timeoutMs?: number;
  now?: () => number;
  dispatchOk?: boolean;
} = {}) {
  const sent: Array<{ requestId: string; appId: string; prompt?: string; model?: string; thinkingLevel?: ThinkingLevel }> = [];
  const sentMemory: Array<{ requestId: string; appId: string; workspace: string; action: string }> = [];
  const cancelled: string[] = [];
  const dispatched: Array<{ appId: string; text: string; mode: string }> = [];
  const caps = options.capabilities ?? {};
  const bridge = new PanelAiBridge({
    hasCapability: (appId, cap) => (caps[appId] ?? []).includes(cap),
    sendRequest: (input) => {
      sent.push({
        requestId: input.requestId,
        appId: input.appId,
        prompt: input.request.messages[0]?.content,
        ...(input.request.model ? { model: input.request.model } : {}),
        ...(input.request.thinkingLevel ? { thinkingLevel: input.request.thinkingLevel } : {})
      });
    },
    sendCancel: (requestId) => {
      cancelled.push(requestId);
    },
    ...(options.listModels ? { listModels: options.listModels } : {}),
    ...(options.resolveDefaults ? { resolveDefaults: options.resolveDefaults } : {}),
    sendMemoryRequest: (input) => {
      sentMemory.push({ requestId: input.requestId, appId: input.appId, workspace: input.workspace, action: input.request.action });
    },
    dispatchSession: (appId, req) => {
      dispatched.push({ appId, text: req.text, mode: req.mode });
      return options.dispatchOk ?? true;
    },
    ...(options.now ? { now: options.now } : {}),
    ...(options.maxConcurrentPerApp !== undefined ? { maxConcurrentPerApp: options.maxConcurrentPerApp } : {}),
    ...(options.maxRequestsPerMinute !== undefined ? { maxRequestsPerMinute: options.maxRequestsPerMinute } : {}),
    ...(options.maxSessionPerMinute !== undefined ? { maxSessionPerMinute: options.maxSessionPerMinute } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
  });
  return { bridge, sent, sentMemory, cancelled, dispatched };
}

describe("PanelAiBridge", () => {
  it("未授权 ai.complete 时直接拒绝（403）且不发往 utility", async () => {
    const { bridge, sent } = createBridge({ capabilities: {} });
    await expect(
      bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "你好" }] })
    ).rejects.toMatchObject({ status: 403 });
    expect(sent).toHaveLength(0);
  });

  it("非流式推理：收齐 done 事件返回 JSON，且不暴露任何凭据", async () => {
    const { bridge, sent } = createBridge({ capabilities: { g1: ["ai.complete"] } });
    const promise = bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "翻译 hello" }] });
    expect(sent).toHaveLength(1);
    expect(bridge.activeCountForApp("g1")).toBe(1);
    bridge.handleEvent({ requestId: sent[0]!.requestId, event: { type: "delta", text: "你好" } });
    bridge.handleEvent({ requestId: sent[0]!.requestId, event: { type: "done", text: "你好", model: "openai/gpt-5", usage: { input: 10, output: 2 } } });
    const response = await promise;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, text: "你好", model: "openai/gpt-5", usage: { input: 10, output: 2 } });
    expect(bridge.activeCountForApp("g1")).toBe(0);
  });

  it("流式推理：输出 SSE 帧序列并在 done 后关闭流", async () => {
    const { bridge, sent } = createBridge({ capabilities: { g1: ["ai.complete"] } });
    const response = await bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "讲个笑话" }], stream: true });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(sent).toHaveLength(1);
    bridge.handleEvent({ requestId: sent[0]!.requestId, event: { type: "thinking", text: "构思中" } });
    bridge.handleEvent({ requestId: sent[0]!.requestId, event: { type: "delta", text: "哈哈" } });
    bridge.handleEvent({ requestId: sent[0]!.requestId, event: { type: "done", text: "哈哈", model: "anthropic/claude" } });
    const text = await response.text();
    expect(text).toContain('"type":"thinking"');
    expect(text).toContain('"type":"delta"');
    expect(text).toContain('"type":"done"');
    expect(bridge.activeCountForApp("g1")).toBe(0);
  });

  it("并发护栏：单作品超过并发上限回 429，且不影响其它作品", async () => {
    const { bridge, sent } = createBridge({
      capabilities: { g1: ["ai.complete"], g2: ["ai.complete"] },
      maxConcurrentPerApp: 1
    });
    const pending = bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "1" }] });
    await expect(
      bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "2" }] })
    ).rejects.toMatchObject({ status: 429 });
    // g2 独立计数，不受 g1 影响
    const other = bridge.handleAiRequest("g2", { messages: [{ role: "user", content: "hi" }] });
    expect(sent).toHaveLength(2);
    bridge.handleEvent({ requestId: sent[0]!.requestId, event: { type: "done", text: "ok1", model: "m" } });
    bridge.handleEvent({ requestId: sent[1]!.requestId, event: { type: "done", text: "ok2", model: "m" } });
    expect((await pending).status).toBe(200);
    expect((await other).status).toBe(200);
  });

  it("滑窗频控：超每分钟上限回 429 + retryAfterSec，过窗恢复", async () => {
    let clock = 1_000_000;
    const { bridge, sent } = createBridge({
      capabilities: { g1: ["ai.complete"] },
      maxRequestsPerMinute: 2,
      now: () => clock
    });
    const runOne = async (): Promise<void> => {
      const p = bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "x" }] });
      const id = sent.at(-1)!.requestId;
      bridge.handleEvent({ requestId: id, event: { type: "done", text: "ok", model: "m" } });
      await p;
    };
    await runOne();
    clock += 1_000;
    await runOne();
    let caught: unknown;
    try {
      await bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "3" }] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PanelBridgeError);
    expect((caught as PanelBridgeError).status).toBe(429);
    expect((caught as PanelBridgeError).retryAfterSec).toBeGreaterThan(0);
    // 窗口滑过后恢复放行
    clock += 61_000;
    await runOne();
  });

  it("取消与关窗收尾：AbortSignal 与 cancelApp 都会发 panel.ai.cancel 并释放并发槽", async () => {
    const { bridge, sent, cancelled } = createBridge({ capabilities: { g1: ["ai.complete"] } });
    const ac = new AbortController();
    const p1 = bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "a" }] }, ac.signal);
    const p2 = bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "b" }] });
    expect(bridge.activeCountForApp("g1")).toBe(2);
    ac.abort();
    const r1 = await p1;
    expect(r1.status).toBe(502);
    expect(cancelled).toContain(sent[0]!.requestId);
    bridge.cancelApp("g1");
    const r2 = await p2;
    expect(r2.status).toBe(502);
    expect(cancelled).toContain(sent[1]!.requestId);
    expect(bridge.activeCountForApp("g1")).toBe(0);
  });

  it("session.send 能力门禁、派发与频控", async () => {
    const { bridge, dispatched } = createBridge({
      capabilities: { g1: ["session.send"] },
      maxSessionPerMinute: 1
    });
    expect(() => bridge.handleSessionDispatch("g2", { text: "hi", mode: "insert" })).toThrowError(PanelBridgeError);
    const res = bridge.handleSessionDispatch("g1", { text: "请帮我审查 diff", mode: "send", newSession: true });
    expect(res.status).toBe(200);
    expect(dispatched).toEqual([{ appId: "g1", text: "请帮我审查 diff", mode: "send" }]);
    // 超频回 429
    expect(() => bridge.handleSessionDispatch("g1", { text: "again", mode: "insert" })).toThrowError(/过于频繁/u);
  });

  it("utility 退出 failAll 让在途请求立即返回错误不悬挂", async () => {
    const { bridge } = createBridge({ capabilities: { g1: ["ai.complete"] } });
    const p = bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "hello" }] });
    bridge.failAll("runtime crashed");
    const res = await p;
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ ok: false, error: "runtime crashed" });
  });

  it("超时自动发 cancel 并报错", async () => {
    vi.useFakeTimers();
    try {
      const { bridge, sent, cancelled } = createBridge({ capabilities: { g1: ["ai.complete"] }, timeoutMs: 500 });
      const p = bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "slow" }] });
      vi.advanceTimersByTime(600);
      const res = await p;
      expect(res.status).toBe(502);
      expect(cancelled).toEqual([sent[0]!.requestId]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("长期记忆桥接：读写分别受 memory.read 与 memory.write 门禁保护并返回结果", async () => {
    const { bridge, sentMemory } = createBridge({ capabilities: { g1: ["memory.read"] } });
    // 有读无写：search 放行，save 被 403 拒绝
    const searchPromise = bridge.handleMemoryRequest("g1", "D:/ws", { action: "search", query: "面板" });
    expect(sentMemory).toHaveLength(1);
    bridge.handleMemoryResult({ requestId: sentMemory[0]!.requestId, ok: true, data: { hits: [{ score: 1, entry: { id: "m1", title: "测试" } }], total: 1 } });
    const searchRes = await searchPromise;
    expect(searchRes.status).toBe(200);
    expect(await searchRes.json()).toMatchObject({ ok: true, data: { total: 1 } });
    await expect(
      bridge.handleMemoryRequest("g1", "D:/ws", { action: "save", kind: "decision", title: "t", body: "b", evidence: "e" })
    ).rejects.toMatchObject({ status: 403 });
  });

  it("模型目录（handleAiModels）与作品默认模型/思考等级回落", async () => {
    const { bridge, sent } = createBridge({
      capabilities: { g1: ["ai.complete"] },
      listModels: () => ({
        ok: true,
        defaultModel: "openai/gpt-5",
        defaultThinkingLevel: "high",
        models: [
          {
            ref: "openai/gpt-5",
            provider: "openai",
            id: "gpt-5",
            name: "GPT-5",
            imageInput: true,
            reasoning: true,
            thinkingLevels: ["off", "low", "medium", "high"]
          }
        ]
      }),
      resolveDefaults: (appId) => (appId === "g1" ? { model: "openai/gpt-5", thinkingLevel: "high" } : {})
    });

    // 未授权拒绝
    expect(() => bridge.handleAiModels("g2")).toThrowError(PanelBridgeError);
    // 已授权返回可用模型与默认思考等级
    const modelsRes = bridge.handleAiModels("g1");
    expect(modelsRes.status).toBe(200);
    expect(await modelsRes.json()).toMatchObject({
      ok: true,
      defaultModel: "openai/gpt-5",
      defaultThinkingLevel: "high"
    });

    // 请求不传 model / thinkingLevel 时自动回落到作品默认，并透传 done.thinkingLevel
    const p1 = bridge.handleAiRequest("g1", { messages: [{ role: "user", content: "hello" }] });
    expect(sent[0]).toMatchObject({ model: "openai/gpt-5", thinkingLevel: "high" });
    bridge.handleEvent({
      requestId: sent[0]!.requestId,
      event: { type: "done", text: "ok", model: "openai/gpt-5", thinkingLevel: "high" }
    });
    expect(await (await p1).json()).toEqual({ ok: true, text: "ok", model: "openai/gpt-5", thinkingLevel: "high" });

    // 请求显式覆盖时优先使用请求值
    const p2 = bridge.handleAiRequest("g1", {
      messages: [{ role: "user", content: "fast" }],
      model: "anthropic/claude-haiku",
      thinkingLevel: "off"
    });
    expect(sent[1]).toMatchObject({ model: "anthropic/claude-haiku", thinkingLevel: "off" });
    bridge.handleEvent({
      requestId: sent[1]!.requestId,
      event: { type: "done", text: "fast-ok", model: "anthropic/claude-haiku", thinkingLevel: "off" }
    });
    expect(await (await p2).json()).toEqual({ ok: true, text: "fast-ok", model: "anthropic/claude-haiku", thinkingLevel: "off" });
  });

  it("原生 Tool Calling：非流式与流式均透传 tool_call、toolCalls、stopReason 与 thinkingSignature", async () => {
    const { bridge, sent } = createBridge({ capabilities: { g1: ["ai.complete"] } });
    const toolCall = { id: "call_1", name: "query_sql", arguments: { sql: "SELECT 1" }, thoughtSignature: "ts_1" };

    // 非流式返回 toolCalls 与 stopReason
    const pJson = bridge.handleAiRequest("g1", {
      messages: [{ role: "user", content: "执行 SELECT 1" }],
      tools: [{ name: "query_sql", description: "执行 SQL", parameters: { type: "object", properties: { sql: { type: "string" } } } }],
      toolChoice: "auto"
    });
    bridge.handleEvent({ requestId: sent[0]!.requestId, event: { type: "tool_call", toolCall } });
    bridge.handleEvent({
      requestId: sent[0]!.requestId,
      event: {
        type: "done",
        text: "",
        model: "openai/gpt-5",
        stopReason: "toolUse",
        toolCalls: [toolCall],
        thinking: "准备查库",
        thinkingSignature: "sig_1"
      }
    });
    expect(await (await pJson).json()).toEqual({
      ok: true,
      text: "",
      model: "openai/gpt-5",
      stopReason: "toolUse",
      toolCalls: [toolCall],
      thinking: "准备查库",
      thinkingSignature: "sig_1"
    });

    // 流式输出包含 tool_call 与 done(toolCalls)
    const streamRes = await bridge.handleAiRequest("g1", {
      messages: [{ role: "user", content: "再查一次" }],
      stream: true
    });
    bridge.handleEvent({ requestId: sent[1]!.requestId, event: { type: "tool_call", toolCall } });
    bridge.handleEvent({
      requestId: sent[1]!.requestId,
      event: { type: "done", text: "", model: "openai/gpt-5", stopReason: "toolUse", toolCalls: [toolCall] }
    });
    const sse = await streamRes.text();
    expect(sse).toContain('"type":"tool_call"');
    expect(sse).toContain('"name":"query_sql"');
    expect(sse).toContain('"stopReason":"toolUse"');
  });
});

describe("PanelPushStore", () => {
  it("按 appId + channel 缓存推送、广播订阅并维持上限与清理", () => {
    let clock = 1000;
    const store = new PanelPushStore(() => (clock += 10));
    const received: string[] = [];
    const unsub = store.subscribe("g1", (rec) => received.push(`${rec.channel}:${rec.seq}`));
    const r1 = store.push("g1", { channel: "review", summary: "审查结果", data: { issues: 2 } });
    expect(r1.seq).toBe(1);
    expect(received).toEqual(["review:1"]);
    const snap = store.snapshot("g1");
    expect(snap.latest?.channel).toBe("review");
    expect(snap.channels.review?.data).toEqual({ issues: 2 });
    // 超 64KB 拒绝
    expect(() => store.push("g1", { data: "x".repeat(70_000) })).toThrow(/过大/u);
    unsub();
    store.push("g1", { channel: "metrics", data: { qps: 100 } });
    expect(received).toEqual(["review:1"]);
    store.clear("g1");
    expect(store.snapshot("g1").latest).toBeUndefined();
  });
});
