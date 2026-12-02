import { describe, expect, it } from "vitest";
import {
  accessModeExceedsCeiling,
  clampAccessModeToCeiling,
  classifyPersonalDrawerState,
  decodeGitOctalEscapes,
  effectivePersonalProactiveMode,
  effectivePersonalWorkerAccessMode,
  filterPersonalDispatchAgents,
  findPersonalRouteByWorkspace,
  formatCallbackDurationSeconds,
  normalizePersonalSettings,
  parsePersonalTaskCallbackText,
  personalChannelEnabled,
  PERSONAL_BUILTIN_AGENT_ID,
  PERSONAL_DEFAULT_NAME,
  PERSONAL_DEFAULT_TAGLINE,
  PERSONAL_DEFAULT_WORKER_ACCESS_MODE,
  resolvePersonalAvatar,
  resolvePersonalDisplayName,
  resolvePersonalPrimaryChannel,
  resolvePersonalTagline
} from "./personal.js";
import type { AgentProfile, ImChannelConfig, ImSettings } from "./protocol.js";

const FEISHU: ImChannelConfig = {
  id: "feishu",
  kind: "feishu",
  enabled: true,
  label: "主飞书",
  appId: "cli_123",
  allowFrom: ["ou_owner"],
  accessMode: "workspace"
};

const CUSTOM: ImChannelConfig = {
  id: "custom-ops",
  kind: "custom",
  enabled: true,
  label: "内网桥",
  appId: "",
  host: "127.0.0.1",
  port: 8788,
  allowFrom: ["alice"],
  accessMode: "workspace"
};

describe("shared/personal", () => {
  it("normalizePersonalSettings drops empty shells and strips invalid fields", () => {
    expect(normalizePersonalSettings(undefined)).toBeUndefined();
    expect(normalizePersonalSettings({ enabled: false })).toBeUndefined();
    expect(normalizePersonalSettings({ enabled: true, workerAccessMode: "bogus" })).toEqual({ enabled: true });
    expect(normalizePersonalSettings({
      enabled: true,
      name: "  贾维斯  ",
      tagline: " 我的专属总控 ",
      systemPrompt: " 先给结论再给清单 ",
      defaultModel: { provider: " openai ", id: " gpt-5 " },
      defaultThinkingLevel: "high",
      divMode: "auto",
      agentId: "  helper-1 ",
      primaryChannelId: " feishu ",
      workerAccessMode: "workspace",
      mainSessionPath: " D:/sessions/main.jsonl "
    })).toEqual({
      enabled: true,
      name: "贾维斯",
      tagline: "我的专属总控",
      systemPrompt: "先给结论再给清单",
      defaultModel: { provider: "openai", id: "gpt-5" },
      defaultThinkingLevel: "high",
      divMode: "auto",
      agentId: "helper-1",
      primaryChannelId: "feishu",
      workerAccessMode: "workspace",
      mainSessionPath: "D:/sessions/main.jsonl"
    });
    expect(normalizePersonalSettings({
      enabled: false,
      name: "  阿福 ",
      defaultModel: { provider: "openai", id: "" },
      defaultThinkingLevel: "invalid",
      divMode: "bogus",
      routes: [
        { id: "r1", name: " PiDesktop ", aliases: ["插件", " 插件 ", "pi"], workspace: " D:/work/PiDesktop ", agentId: "coder", accessMode: "workspace", note: " 桌面端 " },
        { id: "bad", name: "", workspace: "D:/work/missing" },
        { id: "r2", name: "只读库", aliases: "docs, 文档", workspace: "D:/work/docs", agentId: PERSONAL_BUILTIN_AGENT_ID, accessMode: "bogus" }
      ],
      allowedAgentIds: ["coder", " coder ", PERSONAL_BUILTIN_AGENT_ID, "researcher"]
    })).toEqual({
      enabled: false,
      name: "阿福",
      routes: [
        { id: "r1", name: "PiDesktop", aliases: ["插件", "pi"], workspace: "D:/work/PiDesktop", agentId: "coder", accessMode: "workspace", note: "桌面端" },
        { id: "r2", name: "只读库", aliases: ["docs", "文档"], workspace: "D:/work/docs" }
      ],
      allowedAgentIds: ["coder", "researcher"]
    });
  });

  it("filterPersonalDispatchAgents applies allowedAgentIds whitelist and excludes archived/concierge", () => {
    const mk = (id: string, archived = false): AgentProfile => ({
      id,
      name: id,
      description: "",
      systemPrompt: "",
      divMode: "off",
      defaultThinkingLevel: "medium",
      archived,
      tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
    });
    const list = [mk(PERSONAL_BUILTIN_AGENT_ID), mk("coder"), mk("ops"), mk("old", true)];
    expect(filterPersonalDispatchAgents(list, { enabled: true }).map((a) => a.id)).toEqual(["coder", "ops"]);
    expect(filterPersonalDispatchAgents(list, { enabled: true, allowedAgentIds: ["ops"] }).map((a) => a.id)).toEqual(["ops"]);
  });

  it("findPersonalRouteByWorkspace matches case-insensitively across slash styles", () => {
    const routes = [
      { id: "r1", name: "PiDesktop", aliases: ["插件"], workspace: "D:\\work\\PiDesktop\\", accessMode: "full" as const }
    ];
    expect(findPersonalRouteByWorkspace(routes, "d:/work/pidesktop")?.accessMode).toBe("full");
    expect(findPersonalRouteByWorkspace(routes, "D:/work/other")).toBeUndefined();
  });

  it("resolvePersonalDisplayName and resolvePersonalTagline follow custom > bound agent > default", () => {
    const helper = {
      id: "helper-1",
      name: "开发专家",
      description: "专注工程",
      systemPrompt: "",
      divMode: "off",
      defaultThinkingLevel: "medium",
      tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
    } as AgentProfile;
    expect(resolvePersonalDisplayName([helper], undefined)).toBe(PERSONAL_DEFAULT_NAME);
    expect(resolvePersonalTagline([helper], undefined)).toBe(PERSONAL_DEFAULT_TAGLINE);
    expect(resolvePersonalDisplayName([helper], { enabled: true, agentId: "helper-1" })).toBe("开发专家");
    expect(resolvePersonalTagline([helper], { enabled: true, agentId: "helper-1" })).toBe("专注工程");
    expect(resolvePersonalDisplayName([helper], { enabled: true, agentId: "helper-1", name: "贾维斯" })).toBe("贾维斯");
    expect(resolvePersonalTagline([helper], { enabled: true, agentId: "helper-1", tagline: "私人总控" })).toBe("私人总控");
  });

  it("effectivePersonalWorkerAccessMode defaults to workspace", () => {
    expect(effectivePersonalWorkerAccessMode(undefined)).toBe(PERSONAL_DEFAULT_WORKER_ACCESS_MODE);
    expect(effectivePersonalWorkerAccessMode({ enabled: true })).toBe("workspace");
    expect(effectivePersonalWorkerAccessMode({ enabled: true, workerAccessMode: "full" })).toBe("full");
  });

  it("resolvePersonalPrimaryChannel converges only when Personal Mode is enabled", () => {
    const im: ImSettings = { enabled: true, channels: [CUSTOM, FEISHU] };
    expect(resolvePersonalPrimaryChannel(im, undefined)).toBeUndefined();
    expect(resolvePersonalPrimaryChannel(im, { enabled: false, primaryChannelId: "custom-ops" })).toBeUndefined();
    // Auto selection prefers enabled Feishu channel.
    expect(resolvePersonalPrimaryChannel(im, { enabled: true })?.id).toBe("feishu");
    // Explicit primaryChannelId overrides auto selection.
    expect(resolvePersonalPrimaryChannel(im, { enabled: true, primaryChannelId: "custom-ops" })?.id).toBe("custom-ops");
    // Missing explicit channel falls back to auto selection.
    expect(resolvePersonalPrimaryChannel(im, { enabled: true, primaryChannelId: "deleted" })?.id).toBe("feishu");
    // Falls back to enabled custom when Feishu is disabled.
    const disabledFeishu: ImSettings = { enabled: true, channels: [{ ...FEISHU, enabled: false }, CUSTOM] };
    expect(resolvePersonalPrimaryChannel(disabledFeishu, { enabled: true })?.id).toBe("custom-ops");
  });

  it("个人总控可显式关闭对外通道：关闭态落盘、关闭后不选主通道、重新启用恢复上次值", () => {
    const im: ImSettings = { enabled: true, channels: [CUSTOM, FEISHU] };
    // 只有显式 false 才落字段；true / 缺省都不写（旧配置行为不变）。
    expect(normalizePersonalSettings({ enabled: true, channelEnabled: false })).toEqual({ enabled: true, channelEnabled: false });
    expect(normalizePersonalSettings({ enabled: true, channelEnabled: true })).toEqual({ enabled: true });
    // 只关了通道也算一份有效配置：工作台模式下先关掉，重启后仍然是关的。
    expect(normalizePersonalSettings({ enabled: false, channelEnabled: false })).toEqual({ enabled: false, channelEnabled: false });

    // 关闭后不选主通道：自动兜底失效，也不会因为「没有通道」而报错。
    const closed = normalizePersonalSettings({ enabled: true, channelEnabled: false, primaryChannelId: "custom-ops" });
    expect(personalChannelEnabled(closed)).toBe(false);
    expect(resolvePersonalPrimaryChannel(im, closed)).toBeUndefined();
    expect(resolvePersonalPrimaryChannel({ enabled: true, channels: [] }, closed)).toBeUndefined();

    // 从关闭切回启用：上次选的主通道原样还在。
    const reopened = normalizePersonalSettings({ ...closed, channelEnabled: true });
    expect(reopened?.channelEnabled).toBeUndefined();
    expect(reopened?.primaryChannelId).toBe("custom-ops");
    expect(personalChannelEnabled(reopened)).toBe(true);
    expect(resolvePersonalPrimaryChannel(im, reopened)?.id).toBe("custom-ops");

    // 旧配置（完全没这个字段）= 启用。
    expect(personalChannelEnabled(undefined)).toBe(true);
    expect(personalChannelEnabled({ enabled: true })).toBe(true);
  });

  it("preserves valid avatar data URLs and resolves custom > bound agent > undefined", () => {
    const validAvatar = "data:image/png;base64,iVBORw0KGgo=";
    const agentAvatar = "data:image/webp;base64,UklGRh4AAABXRUJQ";
    const helper = {
      id: "helper-1",
      name: "黑鱼河",
      description: "开发",
      avatar: agentAvatar,
      systemPrompt: "",
      divMode: "off",
      defaultThinkingLevel: "medium",
      tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
    } as AgentProfile;
    expect(normalizePersonalSettings({ enabled: true, avatar: validAvatar })?.avatar).toBe(validAvatar);
    expect(normalizePersonalSettings({ enabled: true, avatar: "javascript:alert(1)" })?.avatar).toBeUndefined();
    expect(resolvePersonalAvatar([helper], { enabled: true, agentId: "helper-1" })).toBe(agentAvatar);
    expect(resolvePersonalAvatar([helper], { enabled: true, agentId: "helper-1", avatar: validAvatar })).toBe(validAvatar);
    expect(resolvePersonalAvatar([helper], { enabled: true })).toBeUndefined();
  });

  it("parsePersonalTaskCallbackText extracts structured capsule fields and decodes legacy git octal escapes", () => {
    const sample = [
      "[后台任务回报] ChatAnyTime 未提交改动提交（已完成 · 第 2 轮）",
      "runId: 66b8fc39-d54b | taskId: 92c99029-6702 | 助手: 黑鱼河 (开发) | 工作区: PiDesktop (D:\\Utools插件\\PiDesktop) | 耗时: 965s",
      String.raw`改动文件（20）：AGENTS.md, docs/IM/\344\270\255\346\226\207.md …`,
      "输出摘要：提交完成：4 个本地 commit",
      "",
      "请向用户简洁汇报这次后台任务的结论与关键产物（如需更多细节可调用 task_result；若用户后续要求补充可直接用 task_followup）。"
    ].join("\n");
    const parsed = parsePersonalTaskCallbackText(sample);
    expect(parsed).toEqual({
      taskName: "ChatAnyTime 未提交改动提交",
      status: "ok",
      statusLabel: "已完成",
      round: 2,
      runId: "66b8fc39-d54b",
      taskId: "92c99029-6702",
      agentName: "黑鱼河 (开发)",
      workspaceName: "PiDesktop",
      workspacePath: "D:\\Utools插件\\PiDesktop",
      durationSeconds: 965,
      durationText: "16m05s",
      changedFileCount: 20,
      changedFiles: ["AGENTS.md", "docs/IM/中文.md"],
      changedFilesTruncated: true,
      preview: "提交完成：4 个本地 commit"
    });
    expect(parsePersonalTaskCallbackText("普通用户消息")).toBeUndefined();
    expect(decodeGitOctalEscapes(String.raw`docs/\344\270\255\346\226\207.md`)).toBe("docs/中文.md");
    expect(formatCallbackDurationSeconds(45)).toBe("45s");
    expect(formatCallbackDurationSeconds(965)).toBe("16m05s");
    expect(formatCallbackDurationSeconds(3720)).toBe("1h02m");
  });

  it("enforces access mode ceiling ordering and normalizes proactiveMode & worktreeIsolation", () => {
    expect(accessModeExceedsCeiling("full", "workspace")).toBe(true);
    expect(accessModeExceedsCeiling("workspace", "read-only")).toBe(true);
    expect(accessModeExceedsCeiling("read-only", "workspace")).toBe(false);
    expect(accessModeExceedsCeiling("workspace", "workspace")).toBe(false);
    expect(clampAccessModeToCeiling("full", "ask")).toBe("ask");
    expect(clampAccessModeToCeiling("read-only", "workspace")).toBe("read-only");
    expect(clampAccessModeToCeiling(undefined, "workspace")).toBe("workspace");

    const normalized = normalizePersonalSettings({
      enabled: true,
      proactiveMode: "observe",
      routes: [{ id: "r1", name: "Core", aliases: ["c"], workspace: "D:/core", worktreeIsolation: true }]
    });
    expect(normalized?.proactiveMode).toBe("observe");
    expect(effectivePersonalProactiveMode(normalized)).toBe("observe");
    expect(effectivePersonalProactiveMode(undefined)).toBe("auto");
    expect(normalized?.routes?.[0]?.worktreeIsolation).toBe(true);
  });

  it("classifies PersonalModeDrawer items into mutually exclusive Needs-Me buckets and quiet-by-default health issues", () => {
    const healthy = classifyPersonalDrawerState({
      queue: { active: [{ taskId: "t-run", taskName: "正在跑", agentId: "coder", agentName: "代码助手", trigger: "dispatch", startedAt: 1, attempt: 1, maxAttempts: 1 }], queued: [] },
      runs: [
        { id: "r-drop", taskId: "t-drop", taskName: "核对无事", agentId: "coder", agentName: "代码助手", sessionId: "s-drop", startedAt: 1, durationMs: 1000, status: "ok", trigger: "dispatch", workerOutcome: "dropped", reviewState: "approved" }
      ],
      permissions: []
    });
    expect(healthy.needsMeCount).toBe(0);
    expect(healthy.healthIssues).toEqual([]);
    expect(healthy.recentArchived).toHaveLength(1);

    const busy = classifyPersonalDrawerState({
      queue: {
        active: [{ taskId: "t-q", taskName: "前端改造", agentId: "coder", agentName: "代码助手", trigger: "dispatch", startedAt: 1, attempt: 1, maxAttempts: 1, humanQuestion: "按钮颜色选蓝还是绿？", questionOptions: ["蓝", "绿"] }],
        queued: [],
        paused: true
      },
      runs: [
        { id: "r-fail", taskId: "t-fail", taskName: "编译失败", agentId: "coder", agentName: "代码助手", sessionId: "s-fail", startedAt: 2, durationMs: 1000, status: "error", trigger: "dispatch", interrupted: true, reviewState: "pending" },
        { id: "r-rev", taskId: "t-rev", taskName: "修样式", agentId: "coder", agentName: "代码助手", sessionId: "s-rev", startedAt: 3, durationMs: 1000, status: "ok", trigger: "dispatch", reviewState: "pending", changedFiles: [{ path: "a.css", status: "modified" }] }
      ],
      permissions: [],
      personalStatus: {
        paused: true,
        failedCallbackCount: 2,
        observeProposals: [{ id: "p-1", name: "巡检建议", prompt: "跑一次", workspace: "D:/repo", agentId: "coder", accessMode: "read-only", source: "cron", createdAt: 1 }]
      }
    });
    expect(busy.questions).toHaveLength(1);
    expect(busy.proposals).toHaveLength(1);
    expect(busy.failures).toHaveLength(1);
    expect(busy.reviews).toHaveLength(1);
    expect(busy.needsMeCount).toBe(4);
    expect(busy.healthIssues.map((h) => h.id)).toEqual(["scheduler-paused", "failed-callbacks"]);
  });
});
