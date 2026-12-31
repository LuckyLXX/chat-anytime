import { describe, expect, it } from "vitest";
import {
  accessModeExceedsCeiling,
  clampAccessModeToCeiling,
  classifyPersonalDrawerState,
  decodeGitOctalEscapes,
  effectivePersonalCallbackPolicy,
  effectivePersonalDigestIntervalSeconds,
  effectivePersonalProactiveMode,
  effectivePersonalWorkerAccessMode,
  extractSyntheticQuestionTaskId,
  extractRunFinalReportMarkdown,
  filterPersonalDispatchAgents,
  findPersonalRouteByWorkspace,
  formatCallbackDurationSeconds,
  isPersonalHomePath,
  isPersonalRunSupersededByTarget,
  isPersonalRunSupersededFailure,
  normalizePersonalSettings,
  parsePersonalTaskCallbackText,
  personalChannelEnabled,
  PERSONAL_BUILTIN_AGENT_ID,
  PERSONAL_DEFAULT_NAME,
  PERSONAL_DEFAULT_TAGLINE,
  PERSONAL_DEFAULT_WORKER_ACCESS_MODE,
  pickWorkbenchRestoreWorkspace,
  resolvePersonalAvatar,
  resolvePersonalDisplayName,
  resolvePersonalPrimaryChannel,
  resolvePersonalReworkAccessMode,
  resolvePersonalTagline,
  resolvePersonalTargetRun,
  sanitizeArchivedRunError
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
    // P3.4 autonomy: 全部 false 时自动省略（默认全 OFF，零配置噪音），开启任一项才保留
    expect(normalizePersonalSettings({
      enabled: true,
      autonomy: { preCompactionFlushEnabled: false, idleMemoryDreamEnabled: false, foregroundQuickReadEnabled: false }
    })).toEqual({ enabled: true });
    expect(normalizePersonalSettings({
      enabled: true,
      autonomy: { preCompactionFlushEnabled: true, idleMemoryDreamEnabled: false, foregroundQuickReadEnabled: true }
    })).toEqual({
      enabled: true,
      autonomy: { preCompactionFlushEnabled: true, foregroundQuickReadEnabled: true }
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

  it("resolvePersonalReworkAccessMode aligns rework to current route or global worker ceiling", () => {
    const personal = {
      enabled: true,
      workerAccessMode: "full" as const,
      routes: [
        { id: "r1", name: "运维", aliases: [], workspace: "D:\\架构运维工作", accessMode: "full" as const },
        { id: "r2", name: "只读库", aliases: [], workspace: "D:\\readonly-repo", accessMode: "read-only" as const }
      ]
    };
    expect(resolvePersonalReworkAccessMode(personal, "d:/架构运维工作/")).toBe("full");
    expect(resolvePersonalReworkAccessMode(personal, "D:/readonly-repo")).toBe("read-only");
    expect(resolvePersonalReworkAccessMode(personal, "D:/unrouted")).toBe("full");
    expect(resolvePersonalReworkAccessMode({ enabled: true }, "D:/unrouted")).toBe("workspace");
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

  it("normalizes callbackPolicy & callbackDigestIntervalSeconds and parses batch/progress callback messages", () => {
    expect(effectivePersonalCallbackPolicy(undefined)).toBe("digest");
    expect(effectivePersonalDigestIntervalSeconds(undefined)).toBe(180);

    const custom = normalizePersonalSettings({
      enabled: true,
      callbackPolicy: "batch-only",
      callbackDigestIntervalSeconds: 5
    });
    expect(custom?.callbackPolicy).toBe("batch-only");
    expect(custom?.callbackDigestIntervalSeconds).toBe(30);
    expect(effectivePersonalCallbackPolicy(custom)).toBe("batch-only");
    expect(effectivePersonalDigestIntervalSeconds(custom)).toBe(30);

    const capped = normalizePersonalSettings({
      enabled: true,
      callbackPolicy: "digest",
      callbackDigestIntervalSeconds: 99999
    });
    expect(capped?.callbackDigestIntervalSeconds).toBe(1800);

    const batchText = [
      "[后台任务批量回报] 批次完成（共 2 项：成功 1 · 失败 1）",
      "任务明细（2）：",
      "- ✅ 修登录单测（已完成） | 助手: 代码助手 | 工作区: pay-svc | 耗时: 45s | 改动 3 个文件 | runId: run-a | taskId: t-a",
      "  摘要：18/18 单测通过",
      "- ❌ 查日志报错（执行失败） | 助手: 运维助手 | 工作区: ops | 耗时: 90s | runId: run-b | taskId: t-b",
      "  失败：SSH 连接超时",
      "",
      "（如需单个任务完整输出请调 task_result(runId)）",
      "请向用户做一份结构化的全局汇总（按成功/异常分组呈现核心结论与关键产物），并明确指出需要人工介入或重试的项。"
    ].join("\n");
    const parsedFinal = parsePersonalTaskCallbackText(batchText);
    expect(parsedFinal?.batchKind).toBe("final");
    expect(parsedFinal?.status).toBe("error");
    expect(parsedFinal?.statusLabel).toBe("部分异常");
    expect(parsedFinal?.batchItems).toHaveLength(2);
    expect(parsedFinal?.batchItems?.[0]).toMatchObject({
      taskName: "修登录单测",
      status: "ok",
      agentName: "代码助手",
      workspaceName: "pay-svc",
      durationText: "45s",
      changedFileCount: 3,
      runId: "run-a",
      taskId: "t-a",
      summary: "18/18 单测通过"
    });
    expect(parsedFinal?.batchItems?.[1]).toMatchObject({
      taskName: "查日志报错",
      status: "error",
      summary: "SSH 连接超时"
    });

    const progressText = [
      "[后台任务进度汇总] 阶段进展（已完成 6/10 · 运行中 3 · 排队 1）",
      "本阶段新完成（1）：",
      "- ✅ 补前端样式（已完成） | 助手: 前端助手 | 工作区: web | 耗时: 120s | runId: run-c | taskId: t-c",
      "",
      "仍在执行（3）：任务G（后端助手，已运行 95s）",
      "",
      "请用 2–4 句极简告知用户当前整体进度与本阶段关键结论，不要逐条冗长展开（其余任务仍在后台运行）。"
    ].join("\n");
    const parsedProgress = parsePersonalTaskCallbackText(progressText);
    expect(parsedProgress?.batchKind).toBe("progress");
    expect(parsedProgress?.status).toBe("ok");
    expect(parsedProgress?.statusLabel).toBe("阶段进度");
    expect(parsedProgress?.batchRunningCount).toBe(3);
    expect(parsedProgress?.batchQueuedCount).toBe(1);
    expect(parsedProgress?.batchItems).toHaveLength(1);
  });

  it("extractRunFinalReportMarkdown extracts the latest assistant text blocks cleanly", () => {
    const md = extractRunFinalReportMarkdown([
      { id: "m1", role: "user", timestamp: 1, blocks: [{ type: "text", text: "hi" }] },
      { id: "m2", role: "assistant", timestamp: 2, blocks: [{ type: "thinking", text: "hmm" }, { type: "text", text: "## 结论\n通过" }] }
    ]);
    expect(md).toBe("## 结论\n通过");
  });

  it("suppresses stale failures superseded by active/queued retries and hides reworked failures from recentArchived", () => {
    const classified = classifyPersonalDrawerState({
      queue: {
        active: [{
          taskId: "t-redispatch",
          taskName: "发布 ChatAnyTime 3.3.0 版本",
          agentId: "dev",
          agentName: "黑鱼河（开发）",
          workspace: "D:\\Utools插件\\PiDesktop",
          trigger: "dispatch",
          startedAt: 3000,
          attempt: 1,
          maxAttempts: 1,
          round: 2
        }],
        queued: []
      },
      runs: [
        {
          id: "r-timeout",
          taskId: "t-old",
          taskName: "发布 ChatAnyTime 3.3.0 版本",
          agentId: "dev",
          agentName: "黑鱼河（开发）",
          workspace: "d:/Utools插件/PiDesktop/",
          sessionId: "s-timeout",
          startedAt: 2000,
          durationMs: 2_700_000,
          status: "error",
          timedOut: true,
          trigger: "dispatch",
          reviewState: "pending",
          error: "执行超时（超过 45 分钟已自动中止）"
        },
        {
          id: "r-reworked-interrupt",
          taskId: "t-older",
          taskName: "发布 ChatAnyTime 3.3.0 版本",
          agentId: "dev",
          agentName: "黑鱼河（开发）",
          workspace: "D:/Utools插件/PiDesktop",
          sessionId: "s-older",
          startedAt: 1000,
          durationMs: 60_000,
          status: "error",
          interrupted: true,
          trigger: "dispatch",
          reviewState: "reworked",
          error: "应用重启导致后台任务中断，点击「重试」可在原会话核对现状后继续"
        },
        {
          id: "r-other-fail",
          taskId: "t-other",
          taskName: "修另一个仓库的测试",
          agentId: "dev",
          agentName: "黑鱼河（开发）",
          workspace: "D:/Projects/other",
          sessionId: "s-other",
          startedAt: 1500,
          durationMs: 10_000,
          status: "error",
          trigger: "dispatch",
          reviewState: "pending",
          error: "测试失败"
        },
        {
          id: "r-ignored-interrupt",
          taskId: "t-ignored",
          taskName: "旧巡检任务",
          agentId: "dev",
          agentName: "黑鱼河（开发）",
          workspace: "D:/Projects/other",
          sessionId: "s-ignored",
          startedAt: 900,
          durationMs: 5_000,
          status: "error",
          interrupted: true,
          trigger: "dispatch",
          reviewState: "approved",
          error: "应用重启导致后台任务中断，点击「重试」可在原会话核对现状后继续"
        }
      ],
      permissions: []
    });

    // 同工作区+同助手+同名的新单正在跑，旧超时失败不再报警，旧 reworked 重启中断也不再混进近期交付
    expect(classified.failures.map((r) => r.id)).toEqual(["r-other-fail"]);
    expect(classified.needsMeCount).toBe(1);
    expect(classified.recentArchived.map((r) => r.id)).toEqual(["r-ignored-interrupt"]);
    expect(isPersonalRunSupersededByTarget(
      { taskId: "t-old", sessionId: "s-1", taskName: "发布  3.3.0", agentId: "dev", workspace: "D:\\repo\\" },
      { taskId: "t-new", taskName: "发布 3.3.0", agentId: "dev", workspace: "d:/repo" }
    )).toBe(true);
    expect(isPersonalRunSupersededFailure({
      id: "r1",
      taskId: "t1",
      taskName: "x",
      agentId: "dev",
      agentName: "开发",
      startedAt: 1,
      durationMs: 1,
      status: "error",
      trigger: "dispatch",
      reviewState: "reworked"
    })).toBe(true);
    expect(sanitizeArchivedRunError("应用重启导致后台任务中断，点击「重试」可在原会话核对现状后继续")).toBe("应用重启导致后台任务中断");
  });

  it("parsePersonalTaskCallbackText strips trailing failure followup instruction from preview", () => {
    const failedText = [
      "[后台任务回报] 发布 3.3.0（执行失败）",
      "runId: run-err | taskId: task-err | 助手: 黑鱼河 | 工作区: PiDesktop (D:\\PiDesktop) | 耗时: 2700s",
      "失败原因：执行超时（超过 45 分钟已自动中止）",
      "输出摘要：已更新版本号，等待打包阶段超时",
      "",
      "请向用户简洁说明失败/未完成原因与当前进展（外部 IM 限 1–2 句）；若需继续或重试该任务，请优先调用 task_followup(runId/taskId) 在原会话续跑，避免重复 task_dispatch。"
    ].join("\n");
    const parsed = parsePersonalTaskCallbackText(failedText);
    expect(parsed?.status).toBe("error");
    expect(parsed?.error).toBe("执行超时（超过 45 分钟已自动中止）");
    expect(parsed?.preview).toBe("已更新版本号，等待打包阶段超时");
  });

  it("extractSyntheticQuestionTaskId & resolvePersonalTargetRun fall back from synthetic/stale runId to taskId", () => {
    const taskId = "0ecb3cce-b027-4091-9618-923a79740d86";
    const syntheticRunId = `question-${taskId}-1798081031189`;
    expect(extractSyntheticQuestionTaskId(syntheticRunId)).toBe(taskId);
    expect(extractSyntheticQuestionTaskId("normal-uuid-run-id")).toBeUndefined();

    const runs = [
      { id: "run-skipped", taskId, status: "skipped" as const },
      { id: "run-real-2", taskId, status: "ok" as const },
      { id: "run-real-1", taskId, status: "ok" as const },
      { id: "run-other", taskId: "other-task", status: "ok" as const }
    ];

    // 精确复现：同时传入旧版合成 question-* runId 与真实 taskId，必须回退到该 taskId 的最近有效运行记录。
    expect(resolvePersonalTargetRun(runs, { runId: syntheticRunId, taskId })?.id).toBe("run-real-2");
    // 即使只传了合成 question-* runId（未显式传 taskId），也能从中解析 taskId 命中。
    expect(resolvePersonalTargetRun(runs, { runId: syntheticRunId })?.id).toBe("run-real-2");
    // 精确 runId 命中时优先返回对应轮次（不被同 taskId 的更新轮次覆盖）。
    expect(resolvePersonalTargetRun(runs, { runId: "run-real-1", taskId })?.id).toBe("run-real-1");
    // 过期/被裁剪的 runId + 有效 taskId 回退到 taskId。
    expect(resolvePersonalTargetRun(runs, { runId: "pruned-run-id", taskId })?.id).toBe("run-real-2");
    // task_followup 场景未传目标时不盲目回退到最新无关任务；task_result 开启 fallbackLatest 时兜底最新记录。
    expect(resolvePersonalTargetRun(runs, {})).toBeUndefined();
    expect(resolvePersonalTargetRun(runs, { fallbackLatest: true })?.id).toBe("run-real-2");
    expect(resolvePersonalTargetRun(runs, { fallbackLatest: true, excludeSkipped: false })?.id).toBe("run-skipped");
  });

  it("isPersonalHomePath & pickWorkbenchRestoreWorkspace never leak personal-home into workbench mode", () => {
    const homeDir = "C:\\Users\\demo\\.pi\\agent\\personal-home";
    expect(isPersonalHomePath("c:/users/demo/.pi/agent/personal-home/", homeDir)).toBe(true);
    expect(isPersonalHomePath("C:\\Projects\\app", homeDir)).toBe(false);
    expect(isPersonalHomePath(undefined, homeDir)).toBe(false);

    const existing = new Set([
      "c:/users/demo/.pi/agent/personal-home",
      "d:/projects/last",
      "d:/projects/recent-1",
      "d:/projects/group-home",
      "d:/projects/default"
    ]);
    const isDirectory = (path: string): boolean => existing.has(path.replaceAll("\\", "/").toLowerCase());

    // 切入前记录了有效工作台目录：优先恢复它。
    expect(pickWorkbenchRestoreWorkspace({
      personalHomeDir: homeDir,
      lastWorkbenchWorkspace: "D:\\Projects\\last",
      currentWorkspace: homeDir,
      recentWorkspaces: [{ path: "D:\\Projects\\recent-1" }],
      fallbackWorkspace: "D:\\Projects\\default",
      isDirectory
    })).toBe("D:\\Projects\\last");

    // 冷启动直入总控模式（无 lastWorkbenchWorkspace），全局 currentWorkspace 是 personal-home：
    // 绝不回落到 personal-home，而是跳过它并取最近业务工作区（同时跳过分组主目录）。
    expect(pickWorkbenchRestoreWorkspace({
      personalHomeDir: homeDir,
      currentWorkspace: homeDir,
      recentWorkspaces: [
        { path: homeDir },
        { path: "D:\\Projects\\group-home" },
        { path: "D:\\Projects\\recent-1" }
      ],
      fallbackWorkspace: "D:\\Projects\\default",
      isExcluded: (path) => path.replaceAll("\\", "/").toLowerCase() === "d:/projects/group-home",
      isDirectory
    })).toBe("D:\\Projects\\recent-1");

    // lastWorkbenchWorkspace 已删除且无可用 recents：回落到 fallbackWorkspace；若 fallback 也是 personal-home 则返回 undefined。
    expect(pickWorkbenchRestoreWorkspace({
      personalHomeDir: homeDir,
      lastWorkbenchWorkspace: "D:\\Projects\\gone",
      currentWorkspace: homeDir,
      recentWorkspaces: [{ path: homeDir }],
      fallbackWorkspace: "D:\\Projects\\default",
      isDirectory
    })).toBe("D:\\Projects\\default");
    expect(pickWorkbenchRestoreWorkspace({
      personalHomeDir: homeDir,
      lastWorkbenchWorkspace: homeDir,
      currentWorkspace: homeDir,
      recentWorkspaces: [{ path: homeDir }],
      fallbackWorkspace: homeDir,
      isDirectory
    })).toBeUndefined();
  });

  it("normalizes proactiveRhythm (all default OFF omitted, HH:mm validated, lead minutes clamped)", () => {
    // 默认全关不落空壳
    expect(normalizePersonalSettings({
      enabled: true,
      proactiveRhythm: {
        morningBriefingEnabled: false,
        todoReminderEnabled: false,
        quietHoursEnabled: false
      }
    })).toEqual({ enabled: true });

    const configured = normalizePersonalSettings({
      enabled: true,
      proactiveRhythm: {
        morningBriefingEnabled: true,
        morningBriefingTime: "08:45",
        todoReminderEnabled: true,
        todoReminderLeadMinutes: 2,
        quietHoursEnabled: true,
        quietHoursStart: "23:00",
        quietHoursEnd: "07:30"
      }
    });
    expect(configured?.proactiveRhythm).toEqual({
      morningBriefingEnabled: true,
      morningBriefingTime: "08:45",
      todoReminderEnabled: true,
      todoReminderLeadMinutes: 5,
      quietHoursEnabled: true,
      quietHoursStart: "23:00",
      quietHoursEnd: "07:30"
    });

    // 非法时间格式会被过滤
    const invalidTimes = normalizePersonalSettings({
      enabled: true,
      proactiveRhythm: {
        morningBriefingEnabled: true,
        morningBriefingTime: "25:99",
        todoReminderLeadMinutes: 999,
        quietHoursStart: "bad"
      }
    });
    expect(invalidTimes?.proactiveRhythm).toEqual({
      morningBriefingEnabled: true,
      todoReminderLeadMinutes: 120
    });

    // Home 主目录字段归一化
    expect(normalizePersonalSettings({ enabled: true, homeWorkspace: "  D:\\Work\\日常工作区  " })?.homeWorkspace).toBe("D:\\Work\\日常工作区");
    expect(normalizePersonalSettings({ enabled: true, homeWorkspace: "   " })?.homeWorkspace).toBeUndefined();
  });
});
