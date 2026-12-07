import { describe, expect, it } from "vitest";
import { buildComputerTools, shouldActivateComputerTools } from "./runtime-computer.js";
import { estimateToolTokens } from "./context-breakdown.js";

/**
 * 工具激活判据的回归网。决定 computer_* 定义是否进入每请求前缀；
 * 漏激活 = 开了电脑控制模式的会话用不了；误激活 = 普通会话白付前缀成本。
 */
describe("shouldActivateComputerTools", () => {
  it("仅当会话开关与全局总闸同时打开时激活", () => {
    expect(shouldActivateComputerTools({ sessionEnabled: true, globalEnabled: true })).toBe(true);
  });

  it("普通会话不注入（核心收益：省下每请求前缀成本）", () => {
    expect(shouldActivateComputerTools({ sessionEnabled: false, globalEnabled: true })).toBe(false);
  });

  it("全局总闸关闭时任何会话都不注入（总闸 = 能力下架，优先于会话开关）", () => {
    expect(shouldActivateComputerTools({ sessionEnabled: true, globalEnabled: false })).toBe(false);
    expect(shouldActivateComputerTools({ sessionEnabled: false, globalEnabled: false })).toBe(false);
  });

  it("自动化后台会话（无对应状态文件 → sessionEnabled=false）默认不注入", () => {
    expect(shouldActivateComputerTools({ sessionEnabled: false, globalEnabled: true })).toBe(false);
  });
});

/**
 * 前缀成本与系统提示词可见性守门：
 * 1. 所有 computer_* 工具都必须带 promptSnippet，才能出现在 Pi 默认 Available tools 列表里；
 * 2. 7 个工具合计定义保持精炼（教学落回执/SKILL.md，不写进 description）。
 */
describe("computer 工具前缀成本与 promptSnippet", () => {
  it("七个定义全部带 promptSnippet 且合计仍在紧凑 token 预算内", () => {
    const tools = buildComputerTools({ workspace: () => "/ws", enabled: () => true, locateScriptDir: () => "/skill-dir" });
    expect(tools.map((tool) => tool.name)).toEqual([
      "computer_windows",
      "computer_screenshot",
      "computer_click",
      "computer_type",
      "computer_press",
      "computer_inspect",
      "computer_mouse"
    ]);
    for (const tool of tools) {
      expect(typeof tool.promptSnippet === "string" && tool.promptSnippet.trim().length > 0, `${tool.name} missing promptSnippet`).toBe(true);
    }
    const tokens = estimateToolTokens(tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })));
    expect(tokens).toBeGreaterThan(400);
    expect(tokens).toBeLessThan(1100);
  });
});
