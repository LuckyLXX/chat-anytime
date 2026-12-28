import { describe, expect, it } from "vitest";
import {
  buildComputerCodeTool,
  buildComputerTools,
  shouldActivateComputerCodeTool,
  shouldActivateComputerTools
} from "./runtime-computer.js";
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
 * 2. 5 个高语义原生工具合计定义保持在紧凑 token 预算内（教学落回执/SKILL.md，不写进 description）。
 */
describe("computer 工具前缀成本与 promptSnippet", () => {
  it("五个定义全部带 promptSnippet 且合计仍在紧凑 token 预算内", () => {
    const tools = buildComputerTools({ workspace: () => "/ws", enabled: () => true });
    expect(tools.map((tool) => tool.name)).toEqual([
      "computer_apps",
      "computer_observe",
      "computer_act",
      "computer_window",
      "computer_wait"
    ]);
    for (const tool of tools) {
      expect(typeof tool.promptSnippet === "string" && tool.promptSnippet.trim().length > 0, `${tool.name} missing promptSnippet`).toBe(true);
    }
    const tokens = estimateToolTokens(tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })));
    expect(tokens).toBeGreaterThan(300);
    expect(tokens).toBeLessThan(1200);
  });

  it("M3-2 computer_run_code 默认关闭，仅三闸齐开才激活，且定义紧凑", () => {
    expect(shouldActivateComputerCodeTool({ sessionEnabled: true, globalEnabled: true, codeModeEnabled: false })).toBe(false);
    expect(shouldActivateComputerCodeTool({ sessionEnabled: false, globalEnabled: true, codeModeEnabled: true })).toBe(false);
    expect(shouldActivateComputerCodeTool({ sessionEnabled: true, globalEnabled: false, codeModeEnabled: true })).toBe(false);
    expect(shouldActivateComputerCodeTool({ sessionEnabled: true, globalEnabled: true, codeModeEnabled: true })).toBe(true);

    const codeTool = buildComputerCodeTool({ workspace: () => "/ws", enabled: () => true });
    expect(codeTool.name).toBe("computer_run_code");
    expect(codeTool.promptSnippet?.trim().length ?? 0).toBeGreaterThan(0);
    const codeTokens = estimateToolTokens([{ name: codeTool.name, description: codeTool.description, parameters: codeTool.parameters }]);
    expect(codeTokens).toBeLessThan(300);
  });
});
