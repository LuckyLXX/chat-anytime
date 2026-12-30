import { describe, expect, it } from "vitest";
import {
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_ITEMS,
  filterSettingsNavGroups,
  inferConnectionDetailFromQuery,
  inferSkillSegmentFromQuery,
  normalizeSettingsTab,
  resolveConnectionDetail,
  resolveSettingsNavContext,
  resolveSkillCenterSegment
} from "./settings-nav";

describe("settings-nav 分组与检索", () => {
  it("14 个可见设置项全部归入 5 个分组且无重复", () => {
    expect(SETTINGS_NAV_GROUPS.map((group) => group.label)).toEqual([
      "基础",
      "模型与智能体",
      "工具与扩展",
      "连接与远程",
      "自动化与统计"
    ]);
    const tabs = SETTINGS_NAV_ITEMS.map((item) => item.tab);
    expect(tabs).toHaveLength(14);
    expect(new Set(tabs).size).toBe(14);
    for (const tab of ["general", "appearance", "updates", "models", "agents", "subagents", "personal", "mcp", "skills", "commands", "connections", "automation", "hooks", "usage"] as const) {
      expect(tabs).toContain(tab);
    }
  });

  it("旧路由别名归一到对应中心并可解析子分段/钻取目标", () => {
    expect(normalizeSettingsTab("resources")).toBe("mcp");
    expect(normalizeSettingsTab("skill-store")).toBe("skills");
    expect(normalizeSettingsTab("intranet-store")).toBe("skills");
    expect(normalizeSettingsTab("im")).toBe("connections");
    expect(normalizeSettingsTab("webhooks")).toBe("connections");
    expect(normalizeSettingsTab("remote")).toBe("connections");

    expect(resolveSkillCenterSegment("skill-store")).toBe("public");
    expect(resolveSkillCenterSegment("intranet-store")).toBe("intranet");
    expect(resolveSkillCenterSegment("skills")).toBeUndefined();

    expect(resolveConnectionDetail("im")).toBe("im");
    expect(resolveConnectionDetail("webhooks")).toBe("webhooks");
    expect(resolveConnectionDetail("remote")).toBe("remote");
    expect(resolveConnectionDetail("connections")).toBeUndefined();

    const ctx = resolveSettingsNavContext("resources");
    expect(ctx.group.label).toBe("工具与扩展");
    expect(ctx.item.tab).toBe("mcp");
    expect(ctx.item.label).toBe("MCP Server");
  });

  it("支持按旧子功能关键词过滤并返回命中线索与直达分段", () => {
    const shortcutGroups = filterSettingsNavGroups("快捷键");
    expect(shortcutGroups).toHaveLength(1);
    expect(shortcutGroups[0]?.items[0]?.item.tab).toBe("general");
    expect(shortcutGroups[0]?.items[0]?.matchedKeyword).toBe("快捷键");

    const feishuGroups = filterSettingsNavGroups("飞书");
    expect(feishuGroups).toHaveLength(1);
    expect(feishuGroups[0]?.items[0]?.item.tab).toBe("connections");
    expect(feishuGroups[0]?.items[0]?.matchedKeyword).toBe("飞书");
    expect(inferConnectionDetailFromQuery("飞书")).toBe("im");
    expect(inferConnectionDetailFromQuery("webhook")).toBe("webhooks");
    expect(inferConnectionDetailFromQuery("扫码")).toBe("remote");

    const healthGroups = filterSettingsNavGroups("健康度");
    expect(healthGroups).toHaveLength(1);
    expect(healthGroups[0]?.items[0]?.item.tab).toBe("skills");
    expect(inferSkillSegmentFromQuery("健康度")).toBe("health");
    expect(inferSkillSegmentFromQuery("skillhub")).toBe("public");
    expect(inferSkillSegmentFromQuery("lanskills")).toBe("intranet");

    const titleHit = filterSettingsNavGroups("外观");
    expect(titleHit).toHaveLength(1);
    expect(titleHit[0]?.items[0]?.item.tab).toBe("appearance");
    expect(titleHit[0]?.items[0]?.matchedKeyword).toBeUndefined();
  });

  it("支持多词交集过滤与空结果", () => {
    const intranet = filterSettingsNavGroups("内网 skill");
    expect(intranet.flatMap((group) => group.items.map((entry) => entry.item.tab))).toEqual(["skills"]);

    expect(filterSettingsNavGroups("完全不存在的词xyz")).toEqual([]);
  });

  it("P2.4: 个人总控 / Bot 设置关键词支持检索主动节律、免打扰、放行规则与 Bot 设置", () => {
    for (const kw of ["Bot 设置", "早间简报", "免打扰", "放行规则", "@助手"]) {
      const hit = filterSettingsNavGroups(kw).flatMap((g) => g.items.map((e) => e.item.tab));
      expect(hit).toContain("personal");
    }
  });
});
