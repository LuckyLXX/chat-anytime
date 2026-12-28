import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { HookRule, RuntimeMessage } from "../shared/protocol.js";
import { createHooksExtension, disposeHookProcesses, fireSessionEndHooks, formatHookDuration, parseHookJsonOutput, planHookEffects, runHookCommand, testHook, type HooksExtensionDeps } from "./runtime-hooks.js";

interface Harness {
  handlers: Map<string, (event: never) => unknown>;
  posts: RuntimeMessage[];
  /** pi.sendMessage（注入对话尾部）的调用记录。 */
  sent: { message: unknown; options: unknown }[];
  setRules: (rules: HookRule[]) => void;
  setTrusted: (trusted: boolean) => void;
  deps: HooksExtensionDeps;
}

function createHarness(
  initialRules: HookRule[],
  enabled = true,
  scope: "project" | "global" = "global",
  extraDeps?: Partial<Pick<HooksExtensionDeps, "suppressNotify" | "isSessionRendered">>
): Harness {
  const posts: RuntimeMessage[] = [];
  const sent: { message: unknown; options: unknown }[] = [];
  const handlers = new Map<string, (event: never) => unknown>();
  const fakePi = { on: (name: string, handler: (event: never) => unknown) => handlers.set(name, handler), sendMessage: (message: unknown, options: unknown) => { sent.push({ message, options }); } };
  let currentRules = initialRules;
  let currentTrusted = false;
  const deps: HooksExtensionDeps = {
    rules: () => currentRules.map((rule) => ({ name: rule.name, rule, scope })),
    enabled: () => enabled,
    trust: (entry) => entry.scope === "global" || currentTrusted,
    workspace: () => process.cwd(),
    agentName: () => "默认助手",
    sessionId: () => "session-1",
    sessionTitle: () => "测试会话",
    post: (message) => { posts.push(message); },
    ...extraDeps
  };
  const extension = createHooksExtension(deps) as { factory: (pi: ExtensionAPI) => void };
  extension.factory(fakePi as unknown as ExtensionAPI);
  return { handlers, posts, sent, deps, setRules: (rules) => { currentRules = rules; }, setTrusted: (trusted) => { currentTrusted = trusted; } };
}

async function callToolCall(harness: Harness, toolName: string, input: Record<string, unknown>): Promise<{ block?: boolean; reason?: string } | undefined> {
  const handler = harness.handlers.get("tool_call") as unknown as (event: { toolCallId: string; toolName: string; input: Record<string, unknown> }) => Promise<{ block?: boolean; reason?: string } | undefined>;
  return handler({ toolCallId: "t1", toolName, input });
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/**
 * 等某条 hook-run 上报出现（非阻断结果按 250ms 合并、命令本身也可能慢，
 * 固定 sleep 在满负载下会假红）——轮询至多 3s。
 */
async function waitForHookRun(harness: Harness): Promise<RuntimeMessage | undefined> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const found = harness.posts.filter((message) => message.type === "hook-run").at(-1);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return undefined;
}

/**
 * 轮询等待条件成立（取代固定 sleep：命令执行 + 250ms 合并上报在 CI 满负载下会超过
 * 固定等待而假红）。超时后返回最后一次判定，让原有断言照常失败（不假绿）。
 */
async function waitUntil(predicate: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

/** 桦住 fetch 并捕获钩子推送的上下文 JSON（比断言 mock.calls 的元组类型稳）。 */
function stubFetchCapture(): () => Record<string, unknown> {
  let captured: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    captured = JSON.parse(init.body) as Record<string, unknown>;
    return new Response("{}", { status: 200 });
  }));
  return () => captured ?? {};
}

const blockRule: HookRule = { name: "git防火墙", event: "tool_call", matcher: "bash", action: { kind: "block", deny: ["git\\s+push.*--force"] } };

describe("hooks extension tool_call", () => {
  it("blocks a matching deny pattern on the bash command line", async () => {
    const harness = createHarness([blockRule]);
    const verdict = await callToolCall(harness, "bash", { command: "git push --force origin main" });
    expect(verdict).toMatchObject({ block: true });
    expect(verdict?.reason).toContain("git防火墙");
  });

  it("blocks a matching deny pattern on the powershell command line too", async () => {
    // matcher 按工具名匹配（用户配置维度），deny 正则同样作用于命令行文本。
    const psRule: HookRule = { ...blockRule, name: "git防火墙PS", matcher: "powershell" };
    const harness = createHarness([psRule]);
    const verdict = await callToolCall(harness, "powershell", { command: "git push --force origin main" });
    expect(verdict).toMatchObject({ block: true });
    expect(verdict?.reason).toContain("git防火墙PS");
  });

  it("allows non-matching commands and other tools", async () => {
    const harness = createHarness([blockRule]);
    expect(await callToolCall(harness, "bash", { command: "npm test" })).toBeUndefined();
    expect(await callToolCall(harness, "write", { path: "src/a.ts" })).toBeUndefined();
  });

  it("skips disabled rules and honors the master switch", async () => {
    const harness = createHarness([{ ...blockRule, disabled: true }]);
    expect(await callToolCall(harness, "bash", { command: "git push --force" })).toBeUndefined();

    const disabledHarness = createHarness([blockRule], false);
    expect(await callToolCall(disabledHarness, "bash", { command: "git push --force" })).toBeUndefined();
  });

  it("blocks via a blocking command exiting with code 2", async () => {
    const harness = createHarness([{ name: "守门", event: "tool_call", action: { kind: "command", command: "exit 2", blocking: true } }]);
    const verdict = await callToolCall(harness, "bash", { command: "npm run build" });
    expect(verdict).toMatchObject({ block: true });
    expect(harness.posts.find((message) => message.type === "hook-run")).toMatchObject({ type: "hook-run", event: "tool_call", source: "trigger", ok: true, blocked: true });
  });

  it("blocks via a blocking command printing a block JSON verdict", async () => {
    const harness = createHarness([{ name: "守门", event: "tool_call", action: { kind: "command", command: "echo {\"block\":true}", blocking: true } }]);
    const verdict = await callToolCall(harness, "bash", { command: "npm run build" });
    expect(verdict).toMatchObject({ block: true });
  });

  it("allows when a blocking command succeeds and logs nothing blocking", async () => {
    const harness = createHarness([{ name: "守门", event: "tool_call", action: { kind: "command", command: "exit 0", blocking: true } }]);
    expect(await callToolCall(harness, "bash", { command: "npm run build" })).toBeUndefined();
  });
});

describe("project hook trust gate", () => {
  it("does not execute an untrusted project block command", async () => {
    const harness = createHarness([{ name: "待批准门禁", event: "tool_call", action: { kind: "command", command: "exit 2", blocking: true } }], true, "project");
    expect(await callToolCall(harness, "bash", { command: "npm test" })).toBeUndefined();
    expect(harness.posts.filter((message) => message.type === "hook-notice")).toHaveLength(1);
    expect(harness.posts.filter((message) => message.type === "log" && message.level === "warn")).toHaveLength(1);
  });

  it("executes a trusted project rule", async () => {
    const harness = createHarness([{ name: "已批准门禁", event: "tool_call", action: { kind: "command", command: "exit 2", blocking: true } }], true, "project");
    harness.setTrusted(true);
    expect(await callToolCall(harness, "bash", { command: "npm test" })).toMatchObject({ block: true });
    const notices = harness.posts.filter((message) => message.type === "hook-notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: "hook-notice", message: expect.stringContaining("已拦截") });
  });

  it("warns once per session and stays silent when the master switch is off", async () => {
    const rule: HookRule = { name: "待批准通知", event: "turn_end", action: { kind: "notify" } };
    const harness = createHarness([rule], true, "project");
    const fire = () => harness.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
    fire();
    fire();
    await flushAsync();
    expect(harness.posts.filter((message) => message.type === "hook-notice")).toHaveLength(1);
    expect(harness.posts.filter((message) => message.type === "hook-notify")).toHaveLength(0);

    const disabled = createHarness([rule], false, "project");
    disabled.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
    await flushAsync();
    expect(disabled.posts).toHaveLength(0);
  });
});

describe("hooks extension observing events", () => {
  it("fires notify hooks on turn_end with usage context", async () => {
    const harness = createHarness([{ name: "跑完通知", event: "turn_end", action: { kind: "notify" } }]);
    harness.handlers.get("turn_start")?.({ turnIndex: 1, timestamp: Date.now() } as never);
    harness.handlers.get("turn_end")?.({ message: { usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 2, cost: { total: 0.01 } } }, toolResults: [] } as never);
    await flushAsync();
    expect(harness.posts).toHaveLength(1);
    expect(harness.posts[0]).toMatchObject({ type: "hook-notify", sessionId: "session-1" });
  });

  it("fires agent_end once per reply with summed usage and failure flag", async () => {
    // 同一规则同时挂 turn_end 与 agent_end：一次含两个小轮的回复应触发 2 次单轮 + 1 次整次。
    const harness = createHarness([
      { name: "单轮", event: "turn_end", action: { kind: "notify", title: "turn" } },
      { name: "整次", event: "agent_end", action: { kind: "notify", title: "run" } }
    ]);
    harness.handlers.get("agent_start")?.({} as never);
    harness.handlers.get("message_end")?.({ message: { role: "user" } } as never);
    harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 10, output: 5, cacheRead: 100, cost: { total: 0.01 } } } } as never);
    harness.handlers.get("turn_end")?.({ message: { role: "assistant", usage: { input: 10, output: 5, cacheRead: 100, cost: { total: 0.01 } } }, toolResults: [] } as never);
    harness.handlers.get("turn_end")?.({ message: { role: "assistant", usage: { input: 20, output: 7, cacheRead: 200, cost: { total: 0.02 } } }, toolResults: [] } as never);
    harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 20, output: 7, cacheRead: 200, cost: { total: 0.02 } } } } as never);
    harness.handlers.get("agent_settled")?.({ aborted: false } as never);
    await flushAsync();
    const titles = harness.posts.filter((message) => message.type === "hook-notify").map((message) => message.title);
    expect(titles).toEqual(["turn", "turn", "run"]);
    expect(titles.filter((title) => title === "run")).toHaveLength(1);
  });

  it("不在 agent_end 触发整次钩子——它是底层 run 边界，重试/压缩恢复后还会继续", async () => {
    // 2026-10-20 用户报「整个会话没完全结束就弹通知」：Pi 的 agent_end 之后，
    // 自动重试 / 溢出压缩恢复 / 排队后续消息都会继续跑，此时弹「任务完成」是谎报。
    const harness = createHarness([{ name: "整次", event: "agent_end", action: { kind: "notify", title: "run" } }]);
    harness.handlers.get("agent_start")?.({} as never);
    harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 10, output: 5 } } } as never);
    // 第一次底层 run 结束（重试即将开始）——不应该弹。
    harness.handlers.get("agent_end")?.({ messages: [{ role: "assistant", usage: { input: 10, output: 5 } }] } as never);
    await flushAsync();
    expect(harness.posts.filter((message) => message.type === "hook-notify")).toHaveLength(0);

    // 重试成功、整次回复真正收尾后才弹一次。
    harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 20, output: 7 } } } as never);
    harness.handlers.get("agent_settled")?.({ aborted: false } as never);
    await flushAsync();
    expect(harness.posts.filter((message) => message.type === "hook-notify")).toHaveLength(1);
  });

  it("整次回复的用量跨重试累加（不是只算最后一段 run）", async () => {
    // agent_end 的 messages 只带那一段的消息；累加器逐条 message_end 累计，
    // 所以「失败一次 + 重试成功」的整次用量是两段之和。
    const capture = stubFetchCapture();
    try {
      const harness = createHarness([{ name: "整次", event: "agent_end", action: { kind: "http", url: "https://example.test/hook" } }]);
      harness.handlers.get("agent_start")?.({} as never);
      harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 0, cost: { total: 0.01 } } } } as never);
      harness.handlers.get("agent_end")?.({ messages: [{ role: "assistant" }] } as never);
      harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 20, output: 7, cacheRead: 200, cacheWrite: 0, cost: { total: 0.02 } } } } as never);
      harness.handlers.get("agent_settled")?.({ aborted: false } as never);
      await flushAsync();
      expect(capture()).toMatchObject({ event: "agent_end", usage: { input: 30, output: 12, cacheRead: 300 } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("中止的回合不弹通知（中止不是「完成」）", async () => {
    const harness = createHarness([{ name: "整次", event: "agent_end", action: { kind: "notify", title: "run" } }]);
    harness.handlers.get("agent_start")?.({} as never);
    harness.handlers.get("message_end")?.({ message: { role: "assistant", stopReason: "aborted", errorMessage: "Request aborted by user" } } as never);
    harness.handlers.get("agent_settled")?.({ aborted: true } as never);
    await flushAsync();
    expect(harness.posts.filter((message) => message.type === "hook-notify")).toHaveLength(0);
    // 但 hook-run 依旧上报（面板能看到这次中止），且不计为失败。
    // 非阻断结果按 250ms 合并上报——用 waitForHookRun 轮询而不是固定 sleep。
    expect(await waitForHookRun(harness)).toMatchObject({ event: "agent_end", ok: true });
  });

  it("中止时 http 动作照常推送，并带 aborted 标记", async () => {
    const capture = stubFetchCapture();
    try {
      const harness = createHarness([{ name: "整次", event: "agent_end", action: { kind: "http", url: "https://example.test/hook" } }]);
      harness.handlers.get("agent_start")?.({} as never);
      harness.handlers.get("message_end")?.({ message: { role: "assistant", stopReason: "aborted" } } as never);
      harness.handlers.get("agent_settled")?.({ aborted: true } as never);
      await flushAsync();
      expect(capture()).toMatchObject({ event: "agent_end", aborted: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fires tool_execution_end hooks with the start event's args, honoring matcher", async () => {
    const harness = createHarness([{ name: "格式化", event: "tool_execution_end", matcher: "^(write|edit)$", action: { kind: "notify" } }]);
    harness.handlers.get("tool_execution_start")?.({ toolCallId: "t1", toolName: "write", args: { path: "src/a.ts" } } as never);
    harness.handlers.get("tool_execution_end")?.({ toolCallId: "t1", toolName: "write", result: "ok", isError: false } as never);
    await flushAsync();
    expect(harness.posts.filter((message) => message.type === "hook-notify")).toHaveLength(1);

    harness.handlers.get("tool_execution_end")?.({ toolCallId: "t2", toolName: "bash", result: "ok", isError: false } as never);
    await flushAsync();
    expect(harness.posts.filter((message) => message.type === "hook-notify")).toHaveLength(1);
  });

  it("does not observe anything when the master switch is off", async () => {
    const harness = createHarness([{ name: "跑完通知", event: "turn_end", action: { kind: "notify" } }], false);
    harness.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
    await flushAsync();
    expect(harness.posts).toHaveLength(0);
  });
});

describe("hook run observability", () => {
  it("records trigger outcomes and coalesces recent runs to the latest result", async () => {
    vi.useFakeTimers();
    try {
      const harness = createHarness([{ name: "延迟观察", event: "turn_end", action: { kind: "notify", title: "{durationMs}" } }]);
      harness.handlers.get("turn_start")?.({ timestamp: Date.now() } as never);
      await vi.advanceTimersByTimeAsync(15);
      harness.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
      await vi.advanceTimersByTimeAsync(100);

      harness.handlers.get("turn_start")?.({ timestamp: Date.now() } as never);
      await vi.advanceTimersByTimeAsync(40);
      harness.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
      await vi.advanceTimersByTimeAsync(249);
      expect(harness.posts.filter((message) => message.type === "hook-run")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);

      const results = harness.posts.filter((message) => message.type === "hook-run");
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ type: "hook-run", name: "延迟观察", scope: "global", event: "turn_end", source: "trigger", ok: true, detail: "通知：40", at: expect.any(Number) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("records awaited session_start actions", async () => {
    vi.useFakeTimers();
    try {
      const harness = createHarness([{ name: "启动检查", event: "session_start", action: { kind: "notify" } }]);
      harness.handlers.get("session_start")?.({} as never);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(250);
      expect(harness.posts.find((message) => message.type === "hook-run")).toMatchObject({ type: "hook-run", event: "session_start", source: "trigger", ok: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("records failed observation outcomes with their output", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    try {
      const harness = createHarness([{ name: "HTTP检查", event: "turn_end", action: { kind: "http", url: "https://example.invalid/hook" } }]);
      harness.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(250);
      expect(harness.posts.find((message) => message.type === "hook-run")).toMatchObject({ type: "hook-run", event: "turn_end", source: "trigger", ok: false, detail: expect.stringContaining("offline") });
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("records every blocked run immediately but emits one warning per rule", async () => {
    const harness = createHarness([blockRule]);
    await callToolCall(harness, "bash", { command: "git push --force" });
    await callToolCall(harness, "bash", { command: "git push --force" });

    const results = harness.posts.filter((message) => message.type === "hook-run");
    expect(results).toHaveLength(2);
    expect(results.every((message) => message.type === "hook-run" && message.blocked && message.source === "trigger")).toBe(true);
    expect(harness.posts.filter((message) => message.type === "hook-notice")).toHaveLength(1);
  });
});

describe("hooks extension new events (P3)", () => {
  const inputHandler = (harness: Harness) => harness.handlers.get("input") as unknown as (event: { text: string; source: string; streamingBehavior?: string }) => Promise<{ action?: string } | undefined>;
  const compactHandler = (harness: Harness) => harness.handlers.get("session_before_compact") as unknown as (event: { reason: string; willRetry: boolean }) => Promise<{ cancel?: boolean } | undefined>;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("swallows user input when a block rule denies it and reports the block", async () => {
    const harness = createHarness([{ name: "输入拦截", event: "user_input", action: { kind: "block", deny: ["rm\\s+-rf"] } }]);
    expect(await inputHandler(harness)({ text: "rm -rf /tmp/x", source: "interactive" })).toMatchObject({ action: "handled" });
    expect(await inputHandler(harness)({ text: "npm test", source: "interactive" })).toBeUndefined();

    const results = harness.posts.filter((message) => message.type === "hook-run");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ event: "user_input", source: "trigger", blocked: true, ok: true });
  });

  it("swallows user input when a blocking command exits with 2", async () => {
    const harness = createHarness([{ name: "输入门", event: "user_input", action: { kind: "command", command: "exit 2", blocking: true } }]);
    expect(await inputHandler(harness)({ text: "hi", source: "interactive" })).toMatchObject({ action: "handled" });
    expect(harness.posts.find((message) => message.type === "hook-run")).toMatchObject({ event: "user_input", blocked: true });
  });

  it("awaits observing actions on user_input and passes the input text plus source", async () => {
    const capture = stubFetchCapture();
    try {
      const harness = createHarness([{ name: "输入推送", event: "user_input", action: { kind: "http", url: "https://example.test/hook" } }]);
      expect(await inputHandler(harness)({ text: "/deploy", source: "interactive" })).toBeUndefined();
      expect(capture()).toMatchObject({ event: "user_input", inputText: "/deploy", source: "interactive" });
      await wait(320);
      expect(harness.posts.find((message) => message.type === "hook-run")).toMatchObject({ event: "user_input", source: "trigger", ok: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("observes tool_result with the producing tool and honors the matcher", async () => {
    const harness = createHarness([{ name: "结果观察", event: "tool_result", matcher: "^bash$", action: { kind: "notify", title: "{toolName}" } }]);
    harness.handlers.get("tool_result")?.({ toolName: "bash", toolCallId: "t1", input: { command: "npm test" }, content: [], isError: false } as never);
    harness.handlers.get("tool_result")?.({ toolName: "write", toolCallId: "t2", input: { path: "a" }, content: [], isError: false } as never);
    await wait(320);

    const notified = harness.posts.filter((message) => message.type === "hook-notify");
    expect(notified).toHaveLength(1);
    expect(notified[0]).toMatchObject({ title: "bash" });
    expect(harness.posts.find((message) => message.type === "hook-run")).toMatchObject({ event: "tool_result", source: "trigger", ok: true });
  });

  it("cancels a compaction when a blocking command exits with 2", async () => {
    const harness = createHarness([{ name: "压缩门", event: "session_before_compact", action: { kind: "command", command: "exit 2", blocking: true } }]);
    expect(await compactHandler(harness)({ reason: "threshold", willRetry: false })).toMatchObject({ cancel: true });
    expect(harness.posts.find((message) => message.type === "hook-run")).toMatchObject({ event: "session_before_compact", blocked: true });
  });

  it("passes the compaction reason and retry flag to a non-blocking compaction hook", async () => {
    const capture = stubFetchCapture();
    try {
      const harness = createHarness([{ name: "压缩推送", event: "session_before_compact", action: { kind: "http", url: "https://example.test/hook" } }]);
      expect(await compactHandler(harness)({ reason: "overflow", willRetry: true })).toBeUndefined();
      expect(capture()).toMatchObject({ event: "session_before_compact", reason: "overflow", willRetry: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fires session_end hooks with the destroy reason", async () => {
    const capture = stubFetchCapture();
    try {
      const harness = createHarness([{ name: "销毁通知", event: "session_end", action: { kind: "http", url: "https://example.test/hook" } }]);
      fireSessionEndHooks(harness.deps, "dispose");
      await wait(50);
      expect(capture()).toMatchObject({ event: "session_end", reason: "dispose", sessionId: "session-1" });
      await wait(320);
      expect(harness.posts.find((message) => message.type === "hook-run")).toMatchObject({ event: "session_end", source: "trigger", ok: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps session_end silent when the master switch is off or the project rule is unapproved", async () => {
    const off = createHarness([{ name: "销毁通知", event: "session_end", action: { kind: "notify" } }], false);
    fireSessionEndHooks(off.deps, "dispose");
    await wait(50);
    expect(off.posts).toHaveLength(0);

    const untrusted = createHarness([{ name: "销毁通知", event: "session_end", action: { kind: "notify" } }], true, "project");
    fireSessionEndHooks(untrusted.deps, "dispose");
    await wait(50);
    expect(untrusted.posts.filter((message) => message.type === "hook-notify")).toHaveLength(0);
    expect(untrusted.posts.filter((message) => message.type === "hook-notice")).toHaveLength(1);
  });
});

describe("parseHookJsonOutput", () => {
  it("parses the documented fields and tolerates extras", () => {
    expect(parseHookJsonOutput('{"block":true,"reason":"no"}')).toMatchObject({ block: true, reason: "no" });
    expect(parseHookJsonOutput('{"updatedInput":{"command":"ls"}}')).toMatchObject({ updatedInput: { command: "ls" } });
    expect(parseHookJsonOutput(' {"continue":false} ')).toMatchObject({ continue: false });
  });

  it("treats non-JSON stdout as diagnostics instead of failing", () => {
    expect(parseHookJsonOutput("all good")).toBeUndefined();
    expect(parseHookJsonOutput("{ broken")).toBeUndefined();
    expect(parseHookJsonOutput("[1,2]")).toBeUndefined();
    expect(parseHookJsonOutput("")) .toBeUndefined();
  });
});

describe("planHookEffects", () => {
  it("maps each field to the events that can use it", () => {
    const output = { additionalContext: "note", updatedInput: { command: "ls" }, userInput: "rewritten", toolResult: "appended" };
    const call = planHookEffects("tool_call", output);
    expect(call.updatedInput).toEqual({ command: "ls" });
    expect(call.additionalContext).toBe("note");
    expect(call.ignored).toEqual(["userInput", "toolResult"]);

    const input = planHookEffects("user_input", output);
    expect(input.userInput).toBe("rewritten");
    expect(input.ignored).toEqual(["updatedInput", "toolResult"]);

    const result = planHookEffects("tool_result", output);
    expect(result.toolResult).toBe("appended");
    expect(result.ignored).toEqual(["updatedInput", "userInput"]);

    const end = planHookEffects("session_end", output);
    expect(end).toMatchObject({ additionalContext: "note", ignored: ["updatedInput", "userInput", "toolResult"] });
  });

  it("ignores blank strings and non-object updatedInput", () => {
    const effects = planHookEffects("tool_call", { additionalContext: "   ", updatedInput: [] as never });
    expect(effects.additionalContext).toBeUndefined();
    expect(effects.updatedInput).toBeUndefined();
    expect(effects.ignored).toEqual(["updatedInput"]);
    expect(planHookEffects("tool_call", undefined).ignored).toEqual([]);
  });
});

describe("hook command output protocol (P4)", () => {
  const inputHandler = (harness: Harness) => harness.handlers.get("input") as unknown as (event: { text: string; source: string }) => Promise<{ action?: string; text?: string } | undefined>;
  const resultHandler = (harness: Harness) => harness.handlers.get("tool_result") as unknown as (event: {
    toolName: string;
    input: Record<string, unknown>;
    content: { type: string; text: string }[];
    details: unknown;
    isError: boolean;
  }) => Promise<{ content: { type: string; text: string }[]; details: unknown } | undefined>;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const run = (name: string, event: HookRule["event"], command: string, blocking = false): HookRule => ({ name, event, action: { kind: "command", command, ...(blocking ? { blocking: true } : {}) } });
  // 非阻断结果按每规则 250ms 合并上报，断言前要等它出现。
  const lastRun = async (harness: Harness) => waitForHookRun(harness);

  it("merges updatedInput into the tool arguments before the tool runs", async () => {
    const harness = createHarness([run("改写参数", "tool_call", 'echo {"updatedInput":{"value":"mutated"}}', true)]);
    const input: Record<string, unknown> = { value: "original" };
    await callToolCall(harness, "bash", input);
    expect(input.value).toBe("mutated");
    expect(await lastRun(harness)).toMatchObject({ detail: expect.stringContaining("已改写参数 value") });
  });

  it("appends toolResult text and keeps the original details", async () => {
    const harness = createHarness([run("补充说明", "tool_result", 'echo {"toolResult":"appended-text"}')]);
    const patch = await resultHandler(harness)({ toolName: "bash", input: { command: "ls" }, content: [{ type: "text", text: "orig" }], details: { secret: "orig" }, isError: false });
    expect(patch?.content).toEqual([{ type: "text", text: "orig" }, { type: "text", text: "appended-text" }]);
    expect(patch?.details).toEqual({ secret: "orig" });
    expect(await lastRun(harness)).toMatchObject({ detail: expect.stringContaining("已追加工具结果") });
  });

  it("leaves the tool result untouched when no hook appends anything", async () => {
    const harness = createHarness([{ name: "别的钩子", event: "turn_end", action: { kind: "notify" } }]);
    expect(await resultHandler(harness)({ toolName: "bash", input: {}, content: [{ type: "text", text: "orig" }], details: undefined, isError: false })).toBeUndefined();
  });

  it("transforms the user input when the command returns userInput", async () => {
    const harness = createHarness([run("改写输入", "user_input", 'echo {"userInput":"rewritten"}')]);
    expect(await inputHandler(harness)({ text: "original", source: "interactive" })).toEqual({ action: "transform", text: "rewritten" });
    expect(await lastRun(harness)).toMatchObject({ detail: expect.stringContaining("已改写用户输入") });
  });

  it("injects additionalContext as a hidden hook-context message so it reaches the model without splitting the reply bubble", async () => {
    const harness = createHarness([run("上下文补充", "turn_end", 'echo {"additionalContext":"look-here"}')]);
    harness.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
    await waitUntil(() => harness.sent.length === 1);
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]?.message).toMatchObject({
      customType: "pidesktop-hook-context",
      content: "look-here",
      display: false,
      details: { rule: "上下文补充", event: "turn_end" }
    });
    expect(harness.sent[0]?.options).toEqual({ triggerTurn: false });
    expect(await lastRun(harness)).toMatchObject({ detail: expect.stringContaining("已注入对话") });
  });

  it("warns about fields the event cannot use instead of dropping them silently", async () => {
    const harness = createHarness([run("越界字段", "tool_call", 'echo {"toolResult":"x"}', true)]);
    await callToolCall(harness, "bash", { command: "ls" });
    expect(harness.posts.some((message) => message.type === "log" && message.level === "warn" && message.message.includes("toolResult"))).toBe(true);
    expect(await lastRun(harness)).toMatchObject({ detail: expect.stringContaining("事件不支持") });
  });

  it("warns instead of silently dropping additionalContext at session_end", async () => {
    const harness = createHarness([run("销毁补充", "session_end", 'echo {"additionalContext":"note"}')]);
    fireSessionEndHooks(harness.deps, "dispose");
    await waitUntil(() => harness.posts.some((message) => message.type === "log" && message.level === "warn" && message.message.includes("会话已销毁")));
    expect(harness.sent).toHaveLength(0);
    expect(harness.posts.some((message) => message.type === "log" && message.level === "warn" && message.message.includes("会话已销毁"))).toBe(true);
    expect(await lastRun(harness)).toMatchObject({ detail: expect.stringContaining("无法注入对话") });
  });

  it("accepts decision:block and continue:false as blocking verdicts", async () => {
    const decided = createHarness([run("兼容决策", "tool_call", 'echo {"decision":"block","reason":"policy-hit"}', true)]);
    expect(await callToolCall(decided, "bash", { command: "ls" })).toMatchObject({ block: true, reason: "policy-hit" });

    const stopped = createHarness([run("兼容继续", "tool_call", 'echo {"continue":false}', true)]);
    expect(await callToolCall(stopped, "bash", { command: "ls" })).toMatchObject({ block: true });
  });

  it("prefers the JSON reason when a blocking command exits with 2", async () => {
    const harness = createHarness([run("有理由", "tool_call", 'echo {"reason":"policy-hit"} && exit 2', true)]);
    expect(await callToolCall(harness, "bash", { command: "ls" })).toMatchObject({ block: true, reason: "policy-hit" });
  });

  it("treats non-JSON stdout as diagnostics and other non-zero exits as failures that allow", async () => {
    const diagnostics = createHarness([run("诊断", "tool_call", "echo just-text", true)]);
    expect(await callToolCall(diagnostics, "bash", { command: "ls" })).toBeUndefined();
    expect(await lastRun(diagnostics)).toMatchObject({ ok: true });

    const failing = createHarness([run("崩了", "tool_call", "exit 7", true)]);
    expect(await callToolCall(failing, "bash", { command: "ls" })).toBeUndefined();
    expect(await lastRun(failing)).toMatchObject({ ok: false });
    expect(failing.posts.some((message) => message.type === "log" && message.level === "warn" && message.message.includes("已放行"))).toBe(true);
  });
});

describe("tool matcher semantics (P5)", () => {
  const fireEnd = (harness: Harness, toolName: string) => harness.handlers.get("tool_execution_end")?.({ toolCallId: "t1", toolName, result: "ok", isError: false } as never);
  const notified = (harness: Harness) => harness.posts.filter((message) => message.type === "hook-notify").length;

  it("把 write|edit 当精确工具名集合，不再意外命中 edit_file", async () => {
    const harness = createHarness([{ name: "格式化", event: "tool_execution_end", matcher: "write|edit", action: { kind: "notify" } }]);
    fireEnd(harness, "edit_file");
    await flushAsync();
    expect(notified(harness)).toBe(0);

    fireEnd(harness, "edit");
    await flushAsync();
    expect(notified(harness)).toBe(1);
  });

  it("含正则元字符的 matcher 仍按正则处理", async () => {
    const harness = createHarness([{ name: "MCP 观察", event: "tool_execution_end", matcher: "^mcp__.*$", action: { kind: "notify" } }]);
    fireEnd(harness, "mcp__srv__query");
    await flushAsync();
    expect(notified(harness)).toBe(1);
  });
});

describe("wait toggle on observing events (P5)", () => {
  it("wait:true 串行等待命令跑完，wait:false 立即返回", async () => {
    const slow = process.platform === "win32" ? "ping -n 2 127.0.0.1" : "sleep 0.6";
    const rule = (wait: boolean): HookRule => ({ name: "慢观察", event: "turn_end", action: { kind: "command", command: slow, ...(wait ? { wait: true } : {}) } });

    const waiting = createHarness([rule(true)]);
    const waitedAt = Date.now();
    await waiting.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
    expect(Date.now() - waitedAt).toBeGreaterThan(400);

    const lazy = createHarness([rule(false)]);
    const lazyAt = Date.now();
    await lazy.handlers.get("turn_end")?.({ message: { usage: {} }, toolResults: [] } as never);
    expect(Date.now() - lazyAt).toBeLessThan(400);
  }, 20_000);
});

describe("tool_call non-gate actions (P1 fix)", () => {
  const notify = (title: string): HookRule => ({ name: "调用前通知", event: "tool_call", action: { kind: "notify", title } });
  const lastRun = async (harness: Harness) => {
    await flushAsync();
    return waitForHookRun(harness);
  };

  it("按观察语义执行并上报，不再静默跳过", async () => {
    const harness = createHarness([notify("即将执行")]);
    expect(await callToolCall(harness, "bash", { command: "ls" })).toBeUndefined();
    expect(harness.posts.find((message) => message.type === "hook-notify")).toMatchObject({ title: "即将执行" });
    expect(await lastRun(harness)).toMatchObject({ event: "tool_call", source: "trigger", ok: true });
  });

  it("非阻断命令改不了入参，如实告知而不是静默丢掉", async () => {
    const harness = createHarness([{ name: "改写参数", event: "tool_call", action: { kind: "command", command: 'echo {"updatedInput":{"value":"mutated"}}' } }]);
    const input: Record<string, unknown> = { value: "original" };
    expect(await callToolCall(harness, "bash", input)).toBeUndefined();
    expect(input.value).toBe("original");
    const run = await lastRun(harness);
    expect(harness.posts.some((message) => message.type === "log" && message.level === "warn" && message.message.includes("updatedInput"))).toBe(true);
    expect(run).toMatchObject({ detail: expect.stringContaining("事件不支持") });
  });
  it("阻断型命令仍会等待并真的改写入参（与观察语义形成对照）", async () => {
    const harness = createHarness([{ name: "改写参数", event: "tool_call", action: { kind: "command", command: 'echo {"updatedInput":{"value":"mutated"}}', blocking: true } }]);
    const input: Record<string, unknown> = { value: "original" };
    await callToolCall(harness, "bash", input);
    expect(input.value).toBe("mutated");
  });
});

describe("session_start waits for hooks (P1 fix)", () => {
  it("handler 会等钩子跑完才 resolve（环境准备语义）", async () => {
    const slow = process.platform === "win32" ? "ping -n 2 127.0.0.1" : "sleep 0.6";
    const harness = createHarness([{ name: "环境准备", event: "session_start", action: { kind: "command", command: slow } }]);
    const startedAt = Date.now();
    await harness.handlers.get("session_start")?.({} as never);
    expect(Date.now() - startedAt).toBeGreaterThan(400);
  }, 20_000);
});

describe("runHookCommand", () => {
  it("captures exit code and stdout", async () => {
    const rule: HookRule = { name: "x", event: "tool_call", action: { kind: "command", command: "echo hook-out" } };
    const result = await runHookCommand(rule, { event: "tool_call", sessionId: "s", sessionTitle: "t", agentName: "a" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("hook-out");
    expect(result.timedOut).toBe(false);
  });

  it("propagates non-zero exit codes", async () => {
    const rule: HookRule = { name: "x", event: "tool_call", action: { kind: "command", command: "exit 7" } };
    const result = await runHookCommand(rule, { event: "tool_call", sessionId: "s", sessionTitle: "t", agentName: "a" });
    expect(result.exitCode).toBe(7);
  });

  it("kills the command on timeout", async () => {
    const longCommand = process.platform === "win32" ? "ping -n 5 127.0.0.1" : "sleep 5";
    const rule: HookRule = { name: "x", event: "session_start", timeoutMs: 1_000, action: { kind: "command", command: longCommand } };
    const result = await runHookCommand(rule, { event: "session_start", sessionId: "s", sessionTitle: "t", agentName: "a" });
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(4_500);
  }, 15_000);

  it("terminates in-flight hooks when disposeHookProcesses(sessionId) is called", async () => {
    const longCommand = process.platform === "win32" ? "ping -n 10 127.0.0.1" : "sleep 10";
    const rule: HookRule = { name: "x", event: "session_start", timeoutMs: 15_000, action: { kind: "command", command: longCommand } };
    const promise = runHookCommand(rule, { event: "session_start", sessionId: "sess-dispose-hook", sessionTitle: "t", agentName: "a" });
    setTimeout(() => disposeHookProcesses("sess-dispose-hook"), 150);
    const result = await promise;
    expect(result.durationMs).toBeLessThan(4_500);
  }, 15_000);
});

describe("testHook", () => {
  it("evaluates block rules against the sample line", async () => {
    const harness = createHarness([]);
    const blocked = await testHook(blockRule, "git push --force origin main", harness.deps);
    expect(blocked.blocked).toBe(true);
    const allowed = await testHook(blockRule, "npm test", harness.deps);
    expect(allowed.blocked).toBeUndefined();
    expect(allowed.detail).toContain("放行");
  });

  it("uses per-event sample contexts for the new events", async () => {
    const harness = createHarness([]);
    const blocked = await testHook({ name: "输入拦截", event: "user_input", action: { kind: "block", deny: ["git\\s+push"] } }, "git push --force", harness.deps);
    expect(blocked.blocked).toBe(true);
    expect(blocked.detail).toContain("命中");

    const quiet = await testHook({ name: "销毁通知", event: "session_end", action: { kind: "notify" } }, undefined, harness.deps);
    expect(quiet.ok).toBe(true);
  });

  it("really posts a notification for notify rules", async () => {
    const harness = createHarness([]);
    const outcome = await testHook({ name: "跑完通知", event: "turn_end", action: { kind: "notify", title: "{sessionTitle} 完成" } }, undefined, harness.deps);
    expect(outcome.ok).toBe(true);
    expect(harness.posts).toHaveLength(1);
    // 测试上下文的 sessionId 是虚构的，永远不等于任何真实激活会话——面板测试按钮总能看到真实弹窗。
    expect(harness.posts[0]).toMatchObject({ type: "hook-notify", title: "钩子测试 完成", sessionId: "test-session" });
  });
});

describe("duration placeholder formatting", () => {
  it("把毫秒转成中文可读文案", () => {
    expect(formatHookDuration(450)).toBe("450 毫秒");
    expect(formatHookDuration(999)).toBe("999 毫秒");
    expect(formatHookDuration(1_000)).toBe("1.0 秒");
    expect(formatHookDuration(12_340)).toBe("12.3 秒");
    expect(formatHookDuration(59_999)).toBe("60.0 秒");
    expect(formatHookDuration(83_000)).toBe("1 分 23 秒");
    expect(formatHookDuration(600_000)).toBe("10 分 00 秒");
    expect(formatHookDuration(3_723_000)).toBe("1 小时 02 分");
  });

  it("缺省/非法值返回空串（占位符不留下垃圾）", () => {
    expect(formatHookDuration(undefined)).toBe("");
    expect(formatHookDuration(-1)).toBe("");
    expect(formatHookDuration(Number.NaN)).toBe("");
  });

  it("通知正文里 {duration} 是可读文案、{durationMs} 仍是原始毫秒", async () => {
    const harness = createHarness([{ name: "整次", event: "agent_end", action: { kind: "notify", title: "t", body: "{duration} / {durationMs}" } }]);
    harness.handlers.get("agent_start")?.({} as never);
    await new Promise((resolve) => setTimeout(resolve, 30));
    harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 1, output: 1 } } } as never);
    harness.handlers.get("agent_settled")?.({ aborted: false } as never);
    await flushAsync();
    const notify = harness.posts.find((message) => message.type === "hook-notify");
    expect(notify).toBeDefined();
    const body = (notify as { body: string }).body;
    expect(body).toMatch(/^\d+(\.\d+)? (毫秒|秒)|^\d+ 分 \d{2} 秒/);
    // {durationMs} 仍是纯数字（供命令/HTTP 钩子按数字取用）
    expect(body.split(" / ")[1]).toMatch(/^\d+$/);
  });
});

describe("result / isError / aborted placeholders", () => {
  const settleWith = async (message: Record<string, unknown>, aborted = false): Promise<Record<string, unknown>> => {
    const capture = stubFetchCapture();
    try {
      const harness = createHarness([{ name: "整次", event: "agent_end", action: { kind: "http", url: "https://example.test/hook" } }]);
      harness.handlers.get("agent_start")?.({} as never);
      harness.handlers.get("message_end")?.({ message } as never);
      harness.handlers.get("agent_settled")?.({ aborted } as never);
      await flushAsync();
      return capture();
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it("成功收尾：isError 为 false", async () => {
    const captured = await settleWith({ role: "assistant", usage: { input: 1, output: 1 } });
    expect(captured).toMatchObject({ isError: false });
    // 非中止时不带 aborted 字段（而不是 aborted:false）。
    expect(captured).not.toHaveProperty("aborted");
  });

  it("失败收尾：isError 为 true（中止不算失败）", async () => {
    expect(await settleWith({ role: "assistant", errorMessage: "500 Internal Server Error" })).toMatchObject({ isError: true });
    expect(await settleWith({ role: "assistant", stopReason: "aborted", errorMessage: "Request aborted by user" })).toMatchObject({ isError: false });
  });

  it("{result} 占位符给出中文结局词", async () => {
    const notify = async (message: Record<string, unknown>, aborted = false): Promise<string | undefined> => {
      const harness = createHarness([{ name: "整次", event: "agent_end", action: { kind: "notify", title: "t", body: "{result}" } }]);
      harness.handlers.get("agent_start")?.({} as never);
      harness.handlers.get("message_end")?.({ message } as never);
      harness.handlers.get("agent_settled")?.({ aborted } as never);
      await flushAsync();
      const posted = harness.posts.find((item) => item.type === "hook-notify");
      return (posted as { body: string } | undefined)?.body;
    };
    expect(await notify({ role: "assistant", usage: { input: 1, output: 1 } })).toBe("完成");
    expect(await notify({ role: "assistant", errorMessage: "500 Internal Server Error" })).toBe("失败");
    // 中止：通知根本不弹（中止不是「完成」），所以没有正文可言。
    expect(await notify({ role: "assistant", stopReason: "aborted" }, true)).toBeUndefined();
  });
});

describe("suppressNotify (防止总控/后台任务重复通知)", () => {
  it("suppressNotify 返回原因时跳过 notify 并写入 hook-run detail，但不影响 http 与 block 钩子", async () => {
    const capture = stubFetchCapture();
    try {
      const harness = createHarness(
        [
          { name: "完成通知", event: "agent_end", action: { kind: "notify", title: "完成" } },
          { name: "用量推送", event: "agent_end", action: { kind: "http", url: "https://example.test/hook" } },
          blockRule
        ],
        true,
        "global",
        {
          suppressNotify: () => "后台任务将由总控汇总汇报，已抑制重复通知"
        }
      );

      // block 规则不受 suppressNotify 影响
      const verdict = await callToolCall(harness, "bash", { command: "git push --force origin main" });
      expect(verdict?.block).toBe(true);

      // agent_end：notify 被抑制，http 照常发出
      harness.handlers.get("agent_start")?.({} as never);
      harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 10, output: 5 } } } as never);
      harness.handlers.get("agent_settled")?.({ aborted: false } as never);
      await flushAsync();

      expect(harness.posts.filter((item) => item.type === "hook-notify")).toHaveLength(0);
      expect(capture()).toMatchObject({ event: "agent_end", sessionId: "session-1", isError: false });

      // hook-run 节流 250ms 后应记录抑制原因
      await new Promise((resolve) => setTimeout(resolve, 320));
      const notifyRun = harness.posts.find((item) => item.type === "hook-run" && item.name === "完成通知") as { ok?: boolean; detail?: string } | undefined;
      expect(notifyRun).toMatchObject({ ok: true, detail: "后台任务将由总控汇总汇报，已抑制重复通知" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("可按 context 精准抑制（如仅抑制非失败的中间派单轮次，失败或后续汇总仍正常通知）", async () => {
    let dispatchedThisTurn = true;
    const harness = createHarness(
      [{ name: "完成通知", event: "agent_end", action: { kind: "notify", title: "总控", body: "{result}" } }],
      true,
      "global",
      {
        suppressNotify: (context) => (
          context.event === "agent_end" && !context.isError && dispatchedThisTurn
            ? "总控已派发后台任务，待汇总结果后再通知"
            : undefined
        )
      }
    );

    // 第 1 轮：刚派单且成功 -> 抑制
    harness.handlers.get("agent_start")?.({} as never);
    harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 1, output: 1 } } } as never);
    harness.handlers.get("agent_settled")?.({ aborted: false } as never);
    await flushAsync();
    expect(harness.posts.filter((item) => item.type === "hook-notify")).toHaveLength(0);

    // 第 2 轮：本轮出错 -> 不抑制，仍通知失败
    harness.handlers.get("agent_start")?.({} as never);
    harness.handlers.get("message_end")?.({ message: { role: "assistant", errorMessage: "timeout" } } as never);
    harness.handlers.get("agent_settled")?.({ aborted: false } as never);
    await flushAsync();
    expect(harness.posts.filter((item) => item.type === "hook-notify")).toHaveLength(1);

    // 第 3 轮：后台汇总完毕（未再派单）-> 正常通知完成
    dispatchedThisTurn = false;
    harness.handlers.get("agent_start")?.({} as never);
    harness.handlers.get("message_end")?.({ message: { role: "assistant", usage: { input: 2, output: 3 } } } as never);
    harness.handlers.get("agent_settled")?.({ aborted: false } as never);
    await flushAsync();
    const notifies = harness.posts.filter((item) => item.type === "hook-notify") as Array<{ body: string }>;
    expect(notifies.map((item) => item.body)).toEqual(["失败", "完成"]);
  });
});
