import { describe, expect, it } from "vitest";
import {
  filterSettingsNavGroups,
  normalizeSettingsTab,
  resolveSettingsNavContext,
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_ITEMS
} from "./settings-nav";

describe("settings-nav 分组与检索", () => {
  it("18 个可见设置项全部归入 5 个分组且无重复", () => {
    expect(SETTINGS_NAV_GROUPS.map((group) => group.label)).toEqual([
      "基础",
      "模型与智能体",
      "工具与扩展",
      "连接与远程",
      "自动化与统计"
    ]);
    const tabs = SETTINGS_NAV_ITEMS.map((item) => item.tab);
    expect(tabs).toHaveLength(18);
    expect(new Set(tabs).size).toBe(18);
    // 确认包含此前命令面板遗漏的 im / remote、资源三拆的 mcp / skills / commands，以及更新与环境
    for (const tab of ["general", "appearance", "updates", "models", "agents", "subagents", "personal", "mcp", "skills", "commands", "skill-store", "intranet-store", "im", "webhooks", "remote", "automation", "hooks", "usage"] as const) {
      expect(tabs).toContain(tab);
    }
  });

  it("旧 resources 别名归一到 mcp 并可解析分组上下文", () => {
    expect(normalizeSettingsTab("resources")).toBe("mcp");
    const ctx = resolveSettingsNavContext("resources");
    expect(ctx.group.label).toBe("工具与扩展");
    expect(ctx.item.tab).toBe("mcp");
    expect(ctx.item.label).toBe("MCP Server");
  });

  it("支持按子功能关键词过滤并返回命中线索", () => {
    const shortcutGroups = filterSettingsNavGroups("快捷键");
    expect(shortcutGroups).toHaveLength(1);
    expect(shortcutGroups[0]?.items[0]?.item.tab).toBe("general");
    expect(shortcutGroups[0]?.items[0]?.matchedKeyword).toBe("快捷键");

    const feishuGroups = filterSettingsNavGroups("飞书");
    expect(feishuGroups).toHaveLength(1);
    expect(feishuGroups[0]?.items[0]?.item.tab).toBe("im");
    expect(feishuGroups[0]?.items[0]?.matchedKeyword).toBe("飞书");

    const titleHit = filterSettingsNavGroups("外观");
    expect(titleHit).toHaveLength(1);
    expect(titleHit[0]?.items[0]?.item.tab).toBe("appearance");
    expect(titleHit[0]?.items[0]?.matchedKeyword).toBeUndefined();
  });

  it("支持多词交集过滤与空结果", () => {
    const intranet = filterSettingsNavGroups("内网 skill");
    expect(intranet.flatMap((group) => group.items.map((entry) => entry.item.tab))).toEqual(["intranet-store"]);

    expect(filterSettingsNavGroups("完全不存在的词xyz")).toEqual([]);
  });
});
