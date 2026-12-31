import { describe, expect, it } from "vitest";
import {
  buildPersonalMentionMenuGroups,
  detectLeadingDirectMentionAgent,
  filterDirectMentionAgents,
  parsePersonalDirectMention,
  resolveDirectMentionWorkspace,
  resolveDirectMentionWorkspaceWithReason,
  type PersonalMentionCandidates
} from "./personal-mention.js";
import { PERSONAL_BUILTIN_AGENT_ID } from "./personal.js";

const CANDIDATES: PersonalMentionCandidates = {
  agents: [
    { id: "lige", name: "离歌", description: "负责每日 AI 简报与调研" },
    { id: "coder", name: "研发助手", description: "后端代码与单测" },
    { id: "coder-pro", name: "研发助手Pro", description: "高难重构" },
    { id: "ops", name: "运维助手", description: "巡检与发布" },
    { id: "old", name: "旧助手", archived: true },
    { id: PERSONAL_BUILTIN_AGENT_ID, name: "黄土豆大管家" }
  ],
  routes: [
    { id: "r-pay", name: "支付服务", aliases: ["pay", "收银台"], workspace: "D:/Projects/pay-svc", agentId: "coder" },
    { id: "r-daily", name: "日常工作区", aliases: ["daily"], workspace: "D:/Work/daily", agentId: "lige" }
  ],
  rules: [
    { id: "rule-news", name: "AI每日新闻日报", agentId: "lige", workspace: "D:/Work/daily", enabled: true },
    { id: "rule-off", name: "停用规则", agentId: "ops", enabled: false }
  ],
  allowedAgentIds: ["lige", "coder", "coder-pro"],
  personalAgentId: PERSONAL_BUILTIN_AGENT_ID
};

describe("personal-mention", () => {
  it("filters out archived agents, personal self, and agents outside allowedAgentIds", () => {
    const allowed = filterDirectMentionAgents(CANDIDATES);
    expect(allowed.map((a) => a.id)).toEqual(["lige", "coder", "coder-pro"]);
  });

  it("parses leading @中文助手名 and @agentId with longest-match precedence", () => {
    const zh = parsePersonalDirectMention("@离歌 补一段 Meta Muse 更新", CANDIDATES);
    expect(zh).toMatchObject({
      kind: "agent",
      agent: { id: "lige", name: "离歌" },
      prompt: "补一段 Meta Muse 更新",
      rawMention: "@离歌"
    });

    const pro = parsePersonalDirectMention("@研发助手Pro：检查一下并发锁", CANDIDATES);
    expect(pro).toMatchObject({
      kind: "agent",
      agent: { id: "coder-pro" },
      prompt: "检查一下并发锁"
    });

    const byId = parsePersonalDirectMention("@coder 跑一遍单测", CANDIDATES);
    expect(byId).toMatchObject({
      kind: "agent",
      agent: { id: "coder" },
      prompt: "跑一遍单测"
    });
  });

  it("supports chaining @助手 + @项目路由/别名", () => {
    const withRoute = parsePersonalDirectMention("@研发助手 @pay 修一下登录边界测试", CANDIDATES);
    expect(withRoute).toMatchObject({
      kind: "agent",
      agent: { id: "coder" },
      route: { id: "r-pay", workspace: "D:/Projects/pay-svc" },
      prompt: "修一下登录边界测试",
      rawMention: "@研发助手 @pay"
    });

    // 支持句首连写多个 @助手（如 `@离歌 @研发助手 在干嘛呢`）
    const multi = parsePersonalDirectMention("@离歌 @研发助手 在干嘛呢", CANDIDATES);
    expect(multi).toMatchObject({
      kind: "agent",
      agent: { id: "lige" },
      extraAgents: [{ id: "coder" }],
      prompt: "在干嘛呢",
      rawMention: "@离歌 @研发助手"
    });
  });

  it("parses @规则:<定时名> and ignores disabled rules", () => {
    const rule = parsePersonalDirectMention("@规则:AI每日新闻日报", CANDIDATES);
    expect(rule).toMatchObject({
      kind: "rule",
      rule: { id: "rule-news", name: "AI每日新闻日报" },
      prompt: ""
    });
    expect(parsePersonalDirectMention("@规则:停用规则", CANDIDATES)).toBeUndefined();
  });

  it("never false-triggers on inline emails, bare @agent without task, archived, or disallowed agents", () => {
    expect(parsePersonalDirectMention("请联系 foo@bar.com 确认方案", CANDIDATES)).toBeUndefined();
    expect(parsePersonalDirectMention("@coder@example.com 邮箱错了", CANDIDATES)).toBeUndefined();
    expect(parsePersonalDirectMention("@离歌", CANDIDATES)).toBeUndefined();
    expect(parsePersonalDirectMention("@离歌   ", CANDIDATES)).toBeUndefined();
    expect(parsePersonalDirectMention("@旧助手 帮忙看看", CANDIDATES)).toBeUndefined();
    expect(parsePersonalDirectMention("@运维助手 重启服务", CANDIDATES)).toBeUndefined();
    expect(parsePersonalDirectMention("@黄土豆大管家 帮我看看", CANDIDATES)).toBeUndefined();
  });

  it("resolves direct mention workspace deterministically and refuses to guess when ambiguous", () => {
    const dirs = new Set(["D:/Projects/pay-svc", "D:/Projects/order-svc", "D:/Work/daily"]);
    const isDir = (p: string) => dirs.has(p);

    // 1) Explicit @route wins
    expect(resolveDirectMentionWorkspace({
      agentId: "coder",
      explicitRoute: { workspace: "D:/Projects/pay-svc" },
      personalHomeDir: "D:/agent/personal-home",
      isDirectory: isDir
    })).toBe("D:/Projects/pay-svc");

    // 2) Unique bound route resolves cleanly
    expect(resolveDirectMentionWorkspace({
      agentId: "lige",
      routes: CANDIDATES.routes,
      personalHomeDir: "D:/agent/personal-home",
      isDirectory: isDir
    })).toBe("D:/Work/daily");

    // 3) Multiple routes bound to same agent -> returns undefined (ask user instead of guessing)
    expect(resolveDirectMentionWorkspace({
      agentId: "coder",
      routes: [
        { id: "r1", name: "pay", aliases: [], workspace: "D:/Projects/pay-svc", agentId: "coder" },
        { id: "r2", name: "order", aliases: [], workspace: "D:/Projects/order-svc", agentId: "coder" }
      ],
      personalHomeDir: "D:/agent/personal-home",
      isDirectory: isDir
    })).toBeUndefined();

    // 4) Never resolves to personal-home
    expect(resolveDirectMentionWorkspace({
      agentId: "lige",
      agentWorkspaces: { lige: "D:/agent/personal-home" },
      personalHomeDir: "D:/agent/personal-home",
      isDirectory: () => true
    })).toBeUndefined();

    // 5) Prompt body naturally mentions a known workspace name -> beats agentWorkspaces cache!
    const dirsWithDaily = new Set(["D:/Projects/production-inspection-checklist", "D:/Work/日常工作区", "D:/Projects/pay-svc"]);
    expect(resolveDirectMentionWorkspace({
      agentId: "gougou",
      prompt: "看看日常工作区里访客报告docx 格式的有生成吗",
      knownWorkspaces: [
        { name: "日常工作区", workspace: "D:/Work/日常工作区" },
        { name: "production-inspection-checklist", workspace: "D:/Projects/production-inspection-checklist" }
      ],
      agentWorkspaces: { gougou: "D:/Projects/production-inspection-checklist" },
      personalHomeDir: "D:/agent/personal-home",
      isDirectory: (p) => dirsWithDaily.has(p)
    })).toBe("D:/Work/日常工作区");

    // 6) Prompt mentions TWO conflicting workspaces -> returns undefined (ask user, never guess)
    expect(resolveDirectMentionWorkspace({
      agentId: "gougou",
      prompt: "对比一下日常工作区和支付服务里的配置",
      routes: CANDIDATES.routes,
      knownWorkspaces: [{ name: "日常工作区", workspace: "D:/Work/daily" }],
      agentWorkspaces: { gougou: "D:/Projects/production-inspection-checklist" },
      personalHomeDir: "D:/agent/personal-home",
      isDirectory: (p) => new Set(["D:/Work/daily", "D:/Projects/pay-svc", "D:/Projects/production-inspection-checklist"]).has(p)
    })).toBeUndefined();

    // 7) Home + Mounts: configured homeWorkspace wins over stale Engineering agentWorkspaces cache
    expect(resolveDirectMentionWorkspaceWithReason({
      agentId: "gougou",
      prompt: "在干嘛呢",
      homeWorkspace: "D:/Work/日常工作区",
      agentWorkspaces: { gougou: "D:/Projects/production-inspection-checklist" },
      personalHomeDir: "D:/agent/personal-home",
      isDirectory: (p) => new Set(["D:/Work/日常工作区", "D:/Projects/production-inspection-checklist"]).has(p)
    })).toEqual({ workspace: "D:/Work/日常工作区", source: "home" });

    // 8) Manual selectedWorkspace in composer pill wins over homeWorkspace & prompt fallback
    expect(resolveDirectMentionWorkspaceWithReason({
      agentId: "gougou",
      prompt: "帮我看看代码",
      selectedWorkspace: "D:/Projects/pay-svc",
      homeWorkspace: "D:/Work/日常工作区",
      personalHomeDir: "D:/agent/personal-home",
      isDirectory: (p) => new Set(["D:/Work/日常工作区", "D:/Projects/pay-svc"]).has(p)
    })).toEqual({ workspace: "D:/Projects/pay-svc", source: "selected" });
  });

  it("detects leading agent for composer pill and builds grouped menu items", () => {
    expect(detectLeadingDirectMentionAgent("@离歌 ", CANDIDATES)?.agent.id).toBe("lige");
    expect(detectLeadingDirectMentionAgent("@规则:AI每日新闻日报", CANDIDATES)).toBeUndefined();

    const groups = buildPersonalMentionMenuGroups("", CANDIDATES);
    expect(groups.map((g) => g.key)).toEqual(["agent", "route", "rule"]);
    expect(groups[0]!.items.map((i) => i.label)).toEqual(["离歌", "研发助手", "研发助手Pro"]);

    const ruleOnly = buildPersonalMentionMenuGroups("规则:新闻", CANDIDATES);
    expect(ruleOnly.map((g) => g.key)).toEqual(["rule"]);
    expect(ruleOnly[0]!.items[0]!.insertText).toBe("@规则:AI每日新闻日报 ");

    // P3.3: SSH hosts appear in @ menu when provided and filter cleanly by name/host/group
    const withSsh = buildPersonalMentionMenuGroups("", {
      ...CANDIDATES,
      sshHosts: [
        { id: "h1", name: "prod-web-01", host: "10.0.1.10", port: 22, username: "ops", groupName: "生产环境" },
        { id: "h2", name: "db-staging", host: "10.0.2.20", port: 2222, username: "dba" }
      ]
    });
    expect(withSsh.map((g) => g.key)).toEqual(["agent", "route", "ssh", "rule"]);
    const sshGroup = withSsh.find((g) => g.key === "ssh")!;
    expect(sshGroup.items[0]).toMatchObject({ label: "主机:prod-web-01", insertText: "@主机:prod-web-01 " });

    const filteredSsh = buildPersonalMentionMenuGroups("主机:prod", {
      ...CANDIDATES,
      sshHosts: [
        { id: "h1", name: "prod-web-01", host: "10.0.1.10", port: 22, username: "ops", groupName: "生产环境" },
        { id: "h2", name: "db-staging", host: "10.0.2.20", port: 2222, username: "dba" }
      ]
    });
    expect(filteredSsh.find((g) => g.key === "ssh")?.items.map((i) => i.label)).toEqual(["主机:prod-web-01"]);
  });
});
