import { describe, expect, it } from "vitest";
import { MCP_STATUS_REFRESH_MAX_KEYS, MCP_STATUS_REFRESH_THROTTLE_MS, McpStatusRefreshThrottle, shouldInjectMcpStatusPrompt } from "./mcp-status-refresh.js";

/**
 * `/mcp` 注入准入与节流（2026-11-27「一条命令不停从飞书重复进来」的回归网）。
 *
 * 这一层的存在意义：`refreshMcpCatalog()` 向活跃会话 `prompt("/mcp")` 只有在目标
 * 会话注册了该扩展命令时才是「零模型调用、不写 JSONL」的状态板刷新；对 personal
 * 主线（不装 MCP 扩展）它是一条真实用户消息，而主线又挂着 im 标记 ⇒ 每个回合都往
 * 飞书推一张卡。现场证据：一条 personal 主线里 8 条 `/mcp` 用户消息，用户否认发过。
 */

describe("shouldInjectMcpStatusPrompt", () => {
  it("装了 MCP 扩展、空闲、非 IM 绑定的会话才注入", () => {
    expect(shouldInjectMcpStatusPrompt({ commandsAvailable: true, imBound: false, busy: false })).toBe(true);
  });

  it("没有 /mcp 命令就不注入（personal 主线：否则 prompt 会变成一条真实用户消息）", () => {
    expect(shouldInjectMcpStatusPrompt({ commandsAvailable: false, imBound: false, busy: false })).toBe(false);
  });

  it("IM 绑定的会话不注入（这一轮会被镜像到手机，被当成「又来一条命令」）", () => {
    expect(shouldInjectMcpStatusPrompt({ commandsAvailable: true, imBound: true, busy: false })).toBe(false);
  });

  it("正在跑回合不注入（忙时 prompt 会拒绝或排队）", () => {
    expect(shouldInjectMcpStatusPrompt({ commandsAvailable: true, imBound: false, busy: true })).toBe(false);
  });

  it("任一道闸不满足都退回本地重建（不会因为两票通过就放行）", () => {
    const cases = [
      { commandsAvailable: false, imBound: true, busy: true },
      { commandsAvailable: false, imBound: true, busy: false },
      { commandsAvailable: false, imBound: false, busy: true },
      { commandsAvailable: true, imBound: true, busy: true }
    ] as const;
    for (const gate of cases) expect(shouldInjectMcpStatusPrompt(gate)).toBe(false);
  });
});

describe("McpStatusRefreshThrottle", () => {
  it("同一会话窗口内只放行一次，窗口外放行", () => {
    let now = 1_000;
    const throttle = new McpStatusRefreshThrottle(MCP_STATUS_REFRESH_THROTTLE_MS, () => now);
    expect(throttle.take("session-a")).toBe(true);
    expect(throttle.take("session-a")).toBe(false);
    now += MCP_STATUS_REFRESH_THROTTLE_MS - 1;
    expect(throttle.take("session-a")).toBe(false);
    now += 1;
    expect(throttle.take("session-a")).toBe(true);
  });

  it("不同会话各自独立（后台会话刷新不该吞掉活跃会话的那一次）", () => {
    const throttle = new McpStatusRefreshThrottle(60_000, () => 5_000);
    expect(throttle.take("session-a")).toBe(true);
    expect(throttle.take("session-b")).toBe(true);
    expect(throttle.take("session-a")).toBe(false);
  });

  it("表有上限：会话再多也不会无限长", () => {
    let now = 0;
    const throttle = new McpStatusRefreshThrottle(60_000, () => now);
    for (let index = 0; index < MCP_STATUS_REFRESH_MAX_KEYS + 10; index += 1) {
      now += 1;
      throttle.take(`session-${index}`);
    }
    expect(throttle.size()).toBeLessThanOrEqual(MCP_STATUS_REFRESH_MAX_KEYS);
  });

  it("过期项会被顺手清掉，clear 支持单键与全清", () => {
    let now = 0;
    const throttle = new McpStatusRefreshThrottle(1_000, () => now);
    expect(throttle.take("a")).toBe(true);
    expect(throttle.take("b")).toBe(true);
    now += 5_000;
    expect(throttle.take("c")).toBe(true);
    expect(throttle.size()).toBe(1);
    throttle.clear("c");
    expect(throttle.size()).toBe(0);
    expect(throttle.take("c")).toBe(true);
    throttle.clear();
    expect(throttle.size()).toBe(0);
  });
});
