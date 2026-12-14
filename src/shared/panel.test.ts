import { describe, expect, it } from "vitest";
import {
  PANEL_AI_ENDPOINT,
  PANEL_EVENTS_ENDPOINT,
  PANEL_MEMORY_ENDPOINT,
  PANEL_PUSH_ENDPOINT,
  PANEL_SDK_ENDPOINT,
  PANEL_SDK_SOURCE,
  PANEL_SESSION_ENDPOINT,
  PANEL_STATE_ENDPOINT,
  isPanelAiPath,
  isPanelEntryFile,
  isPanelEventsPath,
  isPanelMemoryPath,
  isPanelPushPath,
  isPanelSdkPath,
  isPanelSessionPath,
  isPanelStatePath,
  panelDevHint,
  parsePanelAiRequest,
  parsePanelMemoryRequest,
  parsePanelRequest,
  parsePanelSessionDispatchRequest,
  summarizeTodos
} from "./panel.js";

describe("parsePanelRequest", () => {
  it("accepts whitelisted actions", () => {
    expect(parsePanelRequest({ action: "show-main" })).toEqual({ action: "show-main" });
    expect(parsePanelRequest({ action: "  show-main  " })).toEqual({ action: "show-main" });
    // 窗口级动作：无边框形态（桌宠/抽屉）的页面靠它们关窗、切两态、调大小
    expect(parsePanelRequest({ action: "close" })).toEqual({ action: "close" });
    expect(parsePanelRequest({ action: "toggle" })).toEqual({ action: "toggle" });
    expect(parsePanelRequest({ action: "grow" })).toEqual({ action: "grow" });
    expect(parsePanelRequest({ action: "shrink" })).toEqual({ action: "shrink" });
    expect(parsePanelRequest({ action: "reset-size" })).toEqual({ action: "reset-size" });
  });

  it("resize 必须带合法的正数尺寸（缺参数就当非法，不退到某个缺省尺寸）", () => {
    expect(parsePanelRequest({ action: "resize", width: 360.4, height: 320.6 })).toEqual({ action: "resize", width: 360, height: 321 });
    expect(parsePanelRequest({ action: "resize" })).toBeUndefined();
    expect(parsePanelRequest({ action: "resize", width: 360 })).toBeUndefined();
    expect(parsePanelRequest({ action: "resize", width: 0, height: 320 })).toBeUndefined();
    expect(parsePanelRequest({ action: "resize", width: -100, height: 320 })).toBeUndefined();
    expect(parsePanelRequest({ action: "resize", width: Number.NaN, height: 320 })).toBeUndefined();
    expect(parsePanelRequest({ action: "resize", width: "360", height: "320" })).toBeUndefined();
  });

  it("rejects anything outside the whitelist", () => {
    expect(parsePanelRequest({ action: "abort" })).toBeUndefined();
    expect(parsePanelRequest({ action: "show-main " + "x".repeat(10) })).toBeUndefined();
    expect(parsePanelRequest({ action: "SHOW-MAIN" })).toBeUndefined();
    expect(parsePanelRequest({ action: 7 })).toBeUndefined();
    expect(parsePanelRequest({})).toBeUndefined();
  });

  it("rejects non-object bodies (数组/字符串/null 都不算动作)", () => {
    expect(parsePanelRequest(undefined)).toBeUndefined();
    expect(parsePanelRequest(null)).toBeUndefined();
    expect(parsePanelRequest("show-main")).toBeUndefined();
    expect(parsePanelRequest(["show-main"])).toBeUndefined();
  });
});

describe("isPanelStatePath", () => {
  it("matches the endpoint at any depth (面板页可以用相对路径取数)", () => {
    expect(isPanelStatePath(`/${PANEL_STATE_ENDPOINT}`)).toBe(true);
    expect(isPanelStatePath(`/${PANEL_STATE_ENDPOINT}`.replace(/^\//u, ""))).toBe(true);
    expect(isPanelStatePath(`/panels/status/${PANEL_STATE_ENDPOINT}`)).toBe(true);
    expect(isPanelStatePath(`/a/b/c/${PANEL_STATE_ENDPOINT}`)).toBe(true);
  });

  it("does not hijack lookalike files", () => {
    expect(isPanelStatePath(`/${PANEL_STATE_ENDPOINT}.bak`)).toBe(false);
    expect(isPanelStatePath(`/x${PANEL_STATE_ENDPOINT}`)).toBe(false);
    expect(isPanelStatePath("/index.html")).toBe(false);
    expect(isPanelStatePath("/")).toBe(false);
  });
});

describe("summarizeTodos", () => {
  it("counts by status", () => {
    expect(
      summarizeTodos([
        { content: "a", status: "completed" },
        { content: "b", status: "in_progress" },
        { content: "c", status: "pending" },
        { content: "d", status: "completed" }
      ])
    ).toEqual({ total: 4, completed: 2, inProgress: 1 });
  });

  it("returns a zeroed summary for an empty list", () => {
    expect(summarizeTodos([])).toEqual({ total: 0, completed: 0, inProgress: 0 });
  });
});

describe("isPanelEntryFile", () => {
  it("accepts web pages only", () => {
    expect(isPanelEntryFile("panels/status/index.html")).toBe(true);
    expect(isPanelEntryFile("D:\\ws\\panel.HTM")).toBe(true);
    expect(isPanelEntryFile("panel.svg")).toBe(true);
  });

  it("rejects everything else (面板是网页，不是任意文件)", () => {
    expect(isPanelEntryFile("panels/status")).toBe(false);
    expect(isPanelEntryFile("panel.md")).toBe(false);
    expect(isPanelEntryFile("panel.js")).toBe(false);
    expect(isPanelEntryFile("panel.html.bak")).toBe(false);
  });
});

describe("panelDevHint", () => {
  it("names the endpoint so 继续开发 的模型不用猜", () => {
    expect(panelDevHint()).toContain(PANEL_STATE_ENDPOINT);
    expect(panelDevHint()).toContain("show-main");
  });

  it("写清窗口级动作与桌宠/抽屉的页面契约（否则新形态作品只能靠猜）", () => {
    const hint = panelDevHint();
    expect(hint).toContain('"action\":\"close\"');
    expect(hint).toContain('"action\":\"toggle\"');
    expect(hint).toContain('"action\":\"grow\"');
    expect(hint).toContain("resize");
    expect(hint).toContain("-webkit-app-region: drag");
    expect(hint).toContain("no-drag");
    expect(hint).toContain('"pet"');
    expect(hint).toContain('"drawer"');
    expect(hint).toContain("left/right/top/bottom");
    expect(hint).toContain("不要自己搭本地代理");
    expect(hint).toContain(PANEL_SDK_ENDPOINT);
    expect(hint).toContain(PANEL_AI_ENDPOINT);
    expect(hint).toContain(PANEL_SESSION_ENDPOINT);
    expect(hint).toContain(PANEL_EVENTS_ENDPOINT);
  });
});

describe("Phase 2 面板底座端点解析（AI / 会话派发 / SSE / SDK）", () => {
  it("虚拟路径按最后一段匹配，不劫持普通文件", () => {
    expect(isPanelEventsPath(`/sub/${PANEL_EVENTS_ENDPOINT}`)).toBe(true);
    expect(isPanelAiPath(`/sub/${PANEL_AI_ENDPOINT}`)).toBe(true);
    expect(isPanelSessionPath(`/sub/${PANEL_SESSION_ENDPOINT}`)).toBe(true);
    expect(isPanelSdkPath(`/sub/${PANEL_SDK_ENDPOINT}`)).toBe(true);
    expect(isPanelAiPath(`/${PANEL_AI_ENDPOINT}.bak`)).toBe(false);
    expect(PANEL_SDK_SOURCE).toContain("export const pidesktop");
    expect(PANEL_SDK_SOURCE).toContain("async models(");
  });

  it("parsePanelAiRequest 支持 thinkingLevel 与 reasoning 别名并拒绝非法等级", () => {
    expect(parsePanelAiRequest({ prompt: "hi", thinkingLevel: "HIGH" })).toEqual({
      ok: true,
      request: { messages: [{ role: "user", content: "hi" }], thinkingLevel: "high" }
    });
    expect(parsePanelAiRequest({ prompt: "hi", reasoning: "low" })).toEqual({
      ok: true,
      request: { messages: [{ role: "user", content: "hi" }], thinkingLevel: "low" }
    });
    expect(parsePanelAiRequest({ prompt: "hi", thinkingLevel: "off" })).toEqual({
      ok: true,
      request: { messages: [{ role: "user", content: "hi" }], thinkingLevel: "off" }
    });
    expect(parsePanelAiRequest({ prompt: "hi", thinkingLevel: "ultra" }).ok).toBe(false);
  });

  it("parsePanelAiRequest 支持 prompt 简写与 messages 数组并夹取参数", () => {
    expect(parsePanelAiRequest({ prompt: "你好", temperature: 5, maxTokens: 999999, stream: true })).toEqual({
      ok: true,
      request: { messages: [{ role: "user", content: "你好" }], temperature: 2, maxTokens: 16384, stream: true }
    });
    expect(parsePanelAiRequest({ messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }], systemPrompt: "  sys  ", model: "openai/gpt-5" })).toEqual({
      ok: true,
      request: {
        messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }],
        systemPrompt: "sys",
        model: "openai/gpt-5"
      }
    });
    expect(parsePanelAiRequest({}).ok).toBe(false);
    expect(parsePanelAiRequest({ messages: [{ role: "system", content: "bad" }] }).ok).toBe(false);
    expect(parsePanelAiRequest({ messages: [{ role: "user", content: "   " }] }).ok).toBe(false);
  });

  it("parsePanelAiRequest 支持原生 tools、toolChoice、assistant.toolCalls 与 role:tool 回传", () => {
    const parsed = parsePanelAiRequest({
      systemPrompt: "你是数据库助手",
      tools: [
        {
          name: "query_sql",
          description: "执行只读 SQL 查询",
          parameters: { type: "object", properties: { sql: { type: "string" } }, required: ["sql"] }
        }
      ],
      toolChoice: "auto",
      messages: [
        { role: "user", content: "查前 5 条订单" },
        {
          role: "assistant",
          thinking: "先查表",
          thinkingSignature: "sig-1",
          toolCalls: [{ id: "tc-1", name: "query_sql", arguments: { sql: "SELECT * FROM orders LIMIT 5" }, thoughtSignature: "ts-1" }]
        },
        {
          role: "tool",
          toolCallId: "tc-1",
          toolName: "query_sql",
          content: JSON.stringify([{ id: 1 }])
        }
      ]
    });
    expect(parsed).toEqual({
      ok: true,
      request: {
        systemPrompt: "你是数据库助手",
        tools: [
          {
            name: "query_sql",
            description: "执行只读 SQL 查询",
            parameters: { type: "object", properties: { sql: { type: "string" } }, required: ["sql"] }
          }
        ],
        toolChoice: "auto",
        messages: [
          { role: "user", content: "查前 5 条订单" },
          {
            role: "assistant",
            thinking: "先查表",
            thinkingSignature: "sig-1",
            toolCalls: [{ id: "tc-1", name: "query_sql", arguments: { sql: "SELECT * FROM orders LIMIT 5" }, thoughtSignature: "ts-1" }]
          },
          {
            role: "tool",
            toolCallId: "tc-1",
            toolName: "query_sql",
            content: '[{"id":1}]'
          }
        ]
      }
    });
    // 非法工具名、重复工具名、非法 toolChoice、空 assistant 均拒绝
    expect(parsePanelAiRequest({ prompt: "hi", tools: [{ name: "bad name!", description: "x" }] }).ok).toBe(false);
    expect(parsePanelAiRequest({ prompt: "hi", tools: [{ name: "dup", description: "a" }, { name: "dup", description: "b" }] }).ok).toBe(false);
    expect(parsePanelAiRequest({ prompt: "hi", toolChoice: "required" }).ok).toBe(false);
    expect(parsePanelAiRequest({ messages: [{ role: "assistant", content: "   " }] }).ok).toBe(false);
    expect(parsePanelAiRequest({ messages: [{ role: "tool", toolCallId: "", toolName: "query_sql", content: "ok" }] }).ok).toBe(false);
    expect(PANEL_SDK_SOURCE).toContain("async runTools(");
    expect(PANEL_SDK_SOURCE).toContain('payload.type === "tool_call"');
  });

  it("PANEL_SDK_SOURCE 中 pidesktop.ai.runTools 能真实跑通多轮工具调用与错误回传", async () => {
    const sdkModuleCode = `${PANEL_SDK_SOURCE.replace("export const pidesktop =", "const pidesktop =")}\nreturn pidesktop;`;
    const calls: Array<Record<string, unknown>> = [];
    let turn = 0;
    const mockFetch = async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push(body);
      turn += 1;
      const events = turn === 1
        ? [
            { type: "tool_call", toolCall: { id: "tc-1", name: "query_sql", arguments: { sql: "SELECT 42 AS n" } } },
            { type: "done", text: "", model: "openai/gpt-5", stopReason: "toolUse", toolCalls: [{ id: "tc-1", name: "query_sql", arguments: { sql: "SELECT 42 AS n" } }] }
          ]
        : [
            { type: "delta", text: "查询结果是 42。" },
            { type: "done", text: "查询结果是 42。", model: "openai/gpt-5", stopReason: "stop" }
          ];
      const payload = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join("");
      const bytes = new TextEncoder().encode(payload);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        }
      }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
    const pidesktop = new Function("fetch", sdkModuleCode)(mockFetch) as {
      ai: {
        runTools: (input: Record<string, unknown>) => Promise<{
          text: string;
          steps: number;
          toolCalls: Array<{ id: string; name: string }>;
          messages: Array<Record<string, unknown>>;
        }>;
      };
    };
    const seenToolResults: Array<{ content: string; isError: boolean }> = [];
    const result = await pidesktop.ai.runTools({
      prompt: "帮我查一下数字",
      tools: [{ name: "query_sql", description: "执行 SQL", parameters: { type: "object", properties: { sql: { type: "string" } } } }],
      handlers: {
        query_sql: async (args: { sql: string }) => ({ rows: [{ n: 42 }], sql: args.sql })
      },
      onToolResult: (info: { content: string; isError: boolean }) => seenToolResults.push(info)
    });
    expect(result.text).toBe("查询结果是 42。");
    expect(result.steps).toBe(2);
    expect(result.toolCalls).toHaveLength(1);
    expect(seenToolResults).toHaveLength(1);
    expect(seenToolResults[0]!.isError).toBe(false);
    expect(calls).toHaveLength(2);
    expect((calls[1]!.messages as Array<Record<string, unknown>>).at(-1)).toMatchObject({
      role: "tool",
      toolCallId: "tc-1",
      toolName: "query_sql"
    });
  });

  it("parsePanelSessionDispatchRequest 校验文本与模式缺省", () => {
    expect(parsePanelSessionDispatchRequest({ text: "帮我看 diff" })).toEqual({
      ok: true,
      request: { text: "帮我看 diff", mode: "insert" }
    });
    expect(parsePanelSessionDispatchRequest({ text: "跑一下", mode: "send", newSession: true, showMain: false })).toEqual({
      ok: true,
      request: { text: "跑一下", mode: "send", newSession: true, showMain: false }
    });
    expect(parsePanelSessionDispatchRequest({ text: "   " }).ok).toBe(false);
  });

  it("parsePanelMemoryRequest 覆盖 search / get / save 校验与路径匹配", () => {
    expect(isPanelMemoryPath(`/sub/${PANEL_MEMORY_ENDPOINT}`)).toBe(true);
    expect(isPanelPushPath(`/sub/${PANEL_PUSH_ENDPOINT}`)).toBe(true);
    expect(parsePanelMemoryRequest({ action: "search", query: "面板", limit: 99 })).toEqual({
      ok: true,
      request: { action: "search", query: "面板", limit: 20 }
    });
    expect(parsePanelMemoryRequest({ action: "get", ids: ["m1", "  ", "m2"] })).toEqual({
      ok: true,
      request: { action: "get", ids: ["m1", "m2"] }
    });
    expect(parsePanelMemoryRequest({ action: "save", kind: "decision", title: "标题", body: "正文", evidence: "依据" }).ok).toBe(true);
    expect(parsePanelMemoryRequest({ action: "save", title: "缺证据" }).ok).toBe(false);
    expect(parsePanelMemoryRequest({ action: "drop" }).ok).toBe(false);
  });
});
