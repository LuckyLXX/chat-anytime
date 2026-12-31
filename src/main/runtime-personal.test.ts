import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildPersonalQuickReadTool,
  buildPersonalTools,
  buildPersonalWorkerReportTool,
  createPersonalConciergeAgent,
  formatPersonalBatchCallbackPrompt,
  formatPersonalBatchProactiveNotice,
  formatPersonalProactiveNotice,
  formatPersonalTaskCallbackPrompt,
  inspectWorkspaceSummary,
  isUrgentPersonalCallback,
  PERSONAL_CONCIERGE_SYSTEM_PROMPT,
  personalSessionToolNames,
  resolvePersonalAgent,
  shouldSkipPersonalCallback,
  summarizeAgentCapabilities
} from "./runtime-personal.js";
import type { AgentProfile, AutomationRunRecord } from "../shared/protocol.js";
import { parsePersonalTaskCallbackText, PERSONAL_BUILTIN_AGENT_ID } from "../shared/personal.js";

function estimateToolTokens(tool: { name: string; description?: string; parameters?: unknown }): number {
  return Math.ceil(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }).length / 4) + 4;
}

const SAMPLE_RUN: AutomationRunRecord = {
  id: "run-1",
  taskId: "task-1",
  taskName: "修复登录单测",
  agentId: "coder",
  agentName: "代码助手",
  sessionId: "sess-worker-1",
  startedAt: 1_700_000_000_000,
  durationMs: 42_000,
  status: "ok",
  deliveryMode: "background",
  trigger: "dispatch",
  workspace: "D:/Projects/pay-svc",
  changedFiles: [
    { path: "src/auth.ts", status: "modified" },
    { path: "src/auth.test.ts", status: "added" }
  ],
  preview: "18/18 单测全部通过"
};

describe("runtime-personal", () => {
  it("built-in personal concierge disables all heavy execution tools and keeps divMode off", () => {
    const concierge = createPersonalConciergeAgent();
    expect(concierge.id).toBe(PERSONAL_BUILTIN_AGENT_ID);
    expect(concierge.divMode).toBe("off");
    expect(Object.values(concierge.tools).every((enabled) => enabled === false)).toBe(true);
    expect(concierge.toolOverrides).toEqual({ browser: false, ssh: false });
  });

  it("resolvePersonalAgent uses configured active custom agent or falls back to built-in concierge", () => {
    const custom: AgentProfile = {
      ...createPersonalConciergeAgent(),
      id: "jarvis",
      name: "贾维斯"
    };
    const archived: AgentProfile = { ...custom, id: "old", archived: true };
    expect(resolvePersonalAgent([custom, archived], { enabled: true }).id).toBe(PERSONAL_BUILTIN_AGENT_ID);
    expect(resolvePersonalAgent([custom, archived], { enabled: true, agentId: "jarvis" }).id).toBe("jarvis");
    expect(resolvePersonalAgent([custom, archived], { enabled: true, agentId: "old" }).id).toBe(PERSONAL_BUILTIN_AGENT_ID);
    expect(resolvePersonalAgent([custom, archived], { enabled: true, agentId: "missing" }).id).toBe(PERSONAL_BUILTIN_AGENT_ID);

    const customized = resolvePersonalAgent([custom], {
      enabled: true,
      name: "阿福",
      tagline: "私人管家",
      systemPrompt: "称呼我为老板",
      defaultModel: { provider: "openai", id: "gpt-5" },
      defaultThinkingLevel: "high",
      divMode: "always"
    });
    expect(customized.id).toBe(PERSONAL_BUILTIN_AGENT_ID);
    expect(customized.name).toBe("阿福");
    expect(customized.description).toBe("私人管家");
    expect(customized.systemPrompt).toContain("阿福");
    expect(customized.systemPrompt).toContain("称呼我为老板");
    expect(customized.defaultModel).toEqual({ provider: "openai", id: "gpt-5" });
    expect(customized.defaultThinkingLevel).toBe("high");
    expect(customized.divMode).toBe("always");

    const overriddenCustom = resolvePersonalAgent([custom], {
      enabled: true,
      agentId: "jarvis",
      divMode: "auto"
    });
    expect(overriddenCustom.id).toBe("jarvis");
    expect(overriddenCustom.divMode).toBe("auto");
  });

  it("builds lightweight personal dispatch tools within strict prefix budget", async () => {
    const followupTask = vi.fn().mockImplementation(async (input: { taskId?: string; runId?: string; mode?: string }) => {
      if (input.taskId === "task-live") {
        return { delivery: input.mode === "steer" ? "steer" : "followUp", taskId: "task-live", taskName: "修复登录单测", sessionId: "sess-live-1" };
      }
      if (input.taskId === "task-queued") {
        return { delivery: "queued", taskId: "task-queued", taskName: "补齐文档" };
      }
      return { delivery: "rework", runId: input.runId ?? "run-1", taskId: "task-1", taskName: "修复登录单测", round: 2 };
    });
    const cancelTask = vi.fn().mockReturnValue({ stopped: true, message: "已停止 #task-1" });
    const tools = buildPersonalTools({
      listRoutes: () => [
        { id: "r-pay", name: "支付服务", aliases: ["pay", "收银台"], workspace: "D:/Projects/pay-svc", agentId: "coder", accessMode: "workspace", note: "核心交易库" }
      ],
      allowedAgentIds: () => ["coder", "researcher"],
      listAgents: () => [
        {
          id: "coder",
          name: "代码助手",
          description: "负责后端代码",
          defaultModel: "openai/gpt-5",
          boundWorkspace: "D:/Projects/pay-svc",
          capabilities: ["代码读写", "终端"],
          skills: ["code-review", "git-workflow"],
          recentTasks: ["修复登录单测"]
        },
        { id: "researcher", name: "研究助手", description: "负责调研与文档", capabilities: ["只读检索", "浏览器"] }
      ],
      listWorkspaces: () => [
        {
          name: "pay-svc",
          path: "D:/Projects/pay-svc",
          exists: true,
          summary: "Node｜支付微服务｜约束:改动前跑 npm test",
          compactSummary: "Node｜支付微服务",
          topAgents: [
            { id: "coder", name: "代码助手", uses: 12, rate: 0.92 },
            { id: "qa", name: "测试助手", uses: 2, warn: "handback" }
          ],
          hotDirs: ["src/auth", "src/ledger"],
          recentTasks: ["修复登录单测", "优化对账脚本"],
          notes: ["「前端页面不在此仓」"],
          activity: 14
        },
        { name: "docs", path: "D:/Projects/docs", exists: true, summary: "文档库｜技术方案归档", compactSummary: "文档库｜技术方案归档", activity: 3 }
      ],
      workerAccessMode: () => "workspace",
      findRun: ({ runId, taskId }) => (runId === "run-1" || taskId === "task-1" || (!runId && !taskId)) ? SAMPLE_RUN : undefined,
      readRunFullReport: () => "完整报告：修复了 token 过期边界并补齐 3 个单测。",
      followupTask,
      cancelTask
    });

    const totalTokens = tools.reduce((sum, tool) => sum + estimateToolTokens(tool), 0);
    expect(totalTokens).toBeLessThan(950);

    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    const call = async (name: string, params: Record<string, unknown>) =>
      (byName[name]!.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>)("c1", params);

    const roster = await call("roster_list", { filter: "pay-svc" });
    const rosterText = roster.content[0]!.text;
    expect(rosterText).toContain("项目路由表");
    expect(rosterText).toContain("支付服务 [别名:pay/收银台]");
    expect(rosterText.indexOf("项目路由表")).toBeLessThan(rosterText.indexOf("可用专业助手"));
    expect(rosterText).toContain("coder（代码助手）");
    expect(rosterText).toContain("能力:代码读写/终端");
    expect(rosterText).toContain("技能:code-review/git-workflow");
    expect(rosterText).toContain("近期任务:修复登录单测");
    expect(rosterText).toContain("[pay-svc] D:/Projects/pay-svc");
    expect(rosterText).toContain("画像：Node｜支付微服务");
    expect(rosterText).toContain("近期热区：src/auth · src/ledger");
    expect(rosterText).toContain("1. coder（代码助手）12次 · 成功92%");
    expect(rosterText).toContain("2. qa（测试助手）2次 · ⚠近期退单");
    expect(rosterText).toContain("避坑：「前端页面不在此仓」");
    expect(rosterText).toContain("常用=派单+工作台使用按时间衰减");
    expect(rosterText).not.toContain("研究助手");
    expect(rosterText).toContain("workspace");

    // 无 filter 时切精简单行视图
    const compactRoster = await call("roster_list", {});
    const compactText = compactRoster.content[0]!.text;
    expect(compactText).toContain("- pay-svc：D:/Projects/pay-svc [");
    expect(compactText).toContain("常用:coder(12次·92%)/qa(2次·⚠)");
    expect(compactText).not.toContain("近期热区：");

    // P3.3: SSH 主机纳管进 roster_list，零前缀开销（工具描述不变）
    const toolsWithSsh = buildPersonalTools({
      listAgents: () => [{ id: "ops", name: "运维助手", description: "巡检" }],
      listWorkspaces: () => [],
      listSshHosts: async () => [
        { id: "h1", name: "prod-api-01", host: "10.1.1.8", port: 22, username: "deploy", groupName: "生产集群", connected: true }
      ],
      workerAccessMode: () => "workspace",
      findRun: () => undefined,
      followupTask: () => ({ delivery: "queued", taskId: "t1", taskName: "demo" }),
      cancelTask: () => ({ stopped: true, message: "ok" })
    });
    expect(toolsWithSsh.reduce((sum, tool) => sum + estimateToolTokens(tool), 0)).toBeLessThan(950);
    const sshRosterTool = toolsWithSsh.find((t) => t.name === "roster_list")!;
    const sshOut = await (sshRosterTool.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>)("c-ssh", {});
    expect(sshOut.content[0]!.text).toContain("可用 SSH 主机");
    expect(sshOut.content[0]!.text).toContain("[生产集群] prod-api-01（deploy@10.1.1.8:22） [已连接]");

    const result = await call("task_result", { runId: "run-1" });
    expect(result.content[0]!.text).toContain("修复登录单测");
    expect(result.content[0]!.text).toContain("src/auth.ts");
    expect(result.content[0]!.text).toContain("补齐 3 个单测");

    const liveSteer = await call("task_followup", { taskId: "task-live", feedback: "改用方案 B", mode: "steer" });
    expect(followupTask).toHaveBeenCalledWith({ taskId: "task-live", feedback: "改用方案 B", mode: "steer" });
    expect(liveSteer.content[0]!.text).toContain("立即插话纠偏");

    const liveFollow = await call("task_followup", { taskId: "task-live", feedback: "顺便更新 README" });
    expect(followupTask).toHaveBeenCalledWith({ taskId: "task-live", feedback: "顺便更新 README", mode: "followUp" });
    expect(liveFollow.content[0]!.text).toContain("追加消息");

    const queuedFollow = await call("task_followup", { taskId: "task-queued", feedback: "加上示例命令" });
    expect(queuedFollow.content[0]!.text).toContain("并入其执行指令");

    const followup = await call("task_followup", { runId: "run-1", feedback: "再补一个空密码用例" });
    expect(followupTask).toHaveBeenCalledWith({ runId: "run-1", feedback: "再补一个空密码用例", mode: "followUp" });
    expect(followup.content[0]!.text).toContain("第 2 轮");

    const cancel = await call("task_cancel", { taskId: "task-1" });
    expect(cancelTask).toHaveBeenCalledWith("task-1");
    expect(cancel.content[0]!.text).toContain("已停止");
  });

  it("personalSessionToolNames keeps only routing, automation, memory, and conditional vision tools", () => {
    const stub = (name: string) => ({ name }) as never;
    const withoutVision = personalSessionToolNames({
      personalTools: [stub("roster_list"), stub("task_result")],
      automationTools: [stub("task_dispatch"), stub("task_status")],
      memoryTools: [stub("memory_read"), stub("memory_write")],
      visionTools: [stub("recognize_images")],
      includeVision: false
    });
    expect(withoutVision).toEqual(["roster_list", "task_result", "task_dispatch", "task_status", "memory_read", "memory_write"]);

    const withVision = personalSessionToolNames({
      personalTools: [stub("roster_list")],
      automationTools: [stub("task_dispatch")],
      memoryTools: [stub("memory_read")],
      historyTools: [stub("history_search"), stub("history_read")],
      visionTools: [stub("recognize_images")],
      includeVision: true
    });
    expect(withVision).toContain("recognize_images");
    expect(withVision).toContain("history_search");
    expect(withVision).toContain("history_read");
  });

  it("P3.4 personal_quick_read stays OFF by default (zero prefix cost) and enforces Home/Inbox boundary when enabled", async () => {
    const stub = (name: string) => ({ name }) as never;
    const homeDir = mkdtempSync(join(tmpdir(), "pidesktop-quick-home-"));
    const outsideDir = mkdtempSync(join(tmpdir(), "pidesktop-quick-out-"));
    try {
      const okFile = join(homeDir, "memo.md");
      const secretFile = join(outsideDir, "secret.txt");
      writeFileSync(okFile, "今日备忘：完成 Phase 3 收口", "utf8");
      writeFileSync(secretFile, "outside secret", "utf8");
      const quickReadTool = buildPersonalQuickReadTool({ allowedRoots: () => [homeDir] });

      const offNames = personalSessionToolNames({
        personalTools: [stub("roster_list")],
        automationTools: [stub("task_dispatch")],
        memoryTools: [stub("memory_read")],
        visionTools: [],
        quickReadTools: [quickReadTool],
        includeVision: false,
        includeQuickRead: false
      });
      expect(offNames).not.toContain("personal_quick_read");

      const onNames = personalSessionToolNames({
        personalTools: [stub("roster_list")],
        automationTools: [stub("task_dispatch")],
        memoryTools: [stub("memory_read")],
        visionTools: [],
        quickReadTools: [quickReadTool],
        includeVision: false,
        includeQuickRead: true
      });
      expect(onNames).toContain("personal_quick_read");

      const execQuick = quickReadTool.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
      const okOut = await execQuick("q1", { path: "memo.md" });
      expect(okOut.content[0]!.text).toContain("今日备忘：完成 Phase 3 收口");
      await expect(execQuick("q2", { path: secretFile })).rejects.toThrow("安全边界拦截");
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("formats callback prompt and proactive IM notice cleanly", () => {
    const prompt = formatPersonalTaskCallbackPrompt({
      runId: "run-1",
      taskId: "task-1",
      taskName: "修复登录单测",
      agentName: "代码助手",
      workspace: "D:/Projects/pay-svc",
      status: "ok",
      durationMs: 42_000,
      changedFiles: ["src/auth.ts"],
      preview: "单测全绿"
    });
    expect(prompt).toContain("[后台任务回报] 修复登录单测（已完成）");
    expect(prompt).toContain("runId: run-1");
    expect(prompt).toContain("src/auth.ts");

    const errPrompt = formatPersonalTaskCallbackPrompt({
      runId: "run-err",
      taskId: "task-err",
      taskName: "发布 3.3.0",
      agentName: "开发助手",
      workspace: "D:/Projects/app",
      status: "error",
      durationMs: 2_700_000,
      error: "执行超时（超过 45 分钟已自动中止）"
    });
    expect(errPrompt).toContain("优先调用 task_followup(runId/taskId)");
    expect(errPrompt).toContain("避免重复 task_dispatch");

    const notice = formatPersonalProactiveNotice({
      runId: "run-2",
      taskId: "task-2",
      taskName: "数据库迁移",
      agentName: "运维助手",
      workspace: "D:/Projects/ops",
      status: "error",
      durationMs: 9_000,
      error: "连接超时"
    });
    expect(notice.tone).toBe("error");
    expect(notice.text).toContain("连接超时");
    expect(notice.title).toContain("数据库迁移");
  });

  it("extracts workspace summary from package.json, memory topics, and AGENTS.md fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pidesktop-ws-summary-"));
    try {
      const appDir = join(dir, "app");
      mkdirSync(appDir, { recursive: true });
      writeFileSync(join(appDir, "package.json"), JSON.stringify({ name: "order-svc", description: "订单聚合服务" }), "utf8");
      const { createMemoryStore, workspaceMemoryDbPathFor } = await import("./memory-store.js");
      const memStore = createMemoryStore({ dbPath: workspaceMemoryDbPathFor(appDir), library: "project", workspace: appDir });
      memStore.save({ kind: "decision", title: "订单状态机设计", body: "状态流转不可回退。", evidence: "架构评审" });
      memStore.close();

      const summary = inspectWorkspaceSummary(appDir, { bypassCache: true });
      expect(summary).toContain("Node｜订单聚合服务");
      expect(summary).toContain("订单状态机设计");

      const docDir = join(dir, "doc-only");
      mkdirSync(docDir, { recursive: true });
      writeFileSync(join(docDir, "AGENTS.md"), "# Guide\n\n> 本仓库负责多语言文档同步与校验。\n", "utf8");
      const docSummary = inspectWorkspaceSummary(docDir, { bypassCache: true });
      expect(docSummary).toContain("本仓库负责多语言文档同步与校验");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("summarizes agent capabilities and keeps 3-tier routing protocol in concierge prompt", () => {
    const devCaps = summarizeAgentCapabilities({
      tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true },
      toolOverrides: { ssh: false }
    });
    expect(devCaps).toEqual(["代码读写", "终端", "浏览器"]);

    const readerCaps = summarizeAgentCapabilities({
      tools: { read: true, bash: false, powershell: false, edit: false, write: false, grep: true, find: false, ls: true },
      toolOverrides: { browser: false, ssh: false }
    });
    expect(readerCaps).toEqual(["只读检索"]);

    expect(PERSONAL_CONCIERGE_SYSTEM_PROMPT).toContain("高置信度");
    expect(PERSONAL_CONCIERGE_SYSTEM_PROMPT).toContain("中置信度");
    expect(PERSONAL_CONCIERGE_SYSTEM_PROMPT).toContain("低置信度");
    expect(PERSONAL_CONCIERGE_SYSTEM_PROMPT).toContain('accessMode="read-only"');
    expect(PERSONAL_CONCIERGE_SYSTEM_PROMPT).toContain("涉及 SSH/终端/浏览器查询或操作时严禁降权到 `read-only`");
    expect(PERSONAL_CONCIERGE_SYSTEM_PROMPT).toContain("纯路由纪律");
    expect(PERSONAL_CONCIERGE_SYSTEM_PROMPT).toContain("personal_route_upsert");
  });

  it("supports worker_report structured outcomes, callback noise suppression, and concise IM notices", async () => {
    const reports: unknown[] = [];
    const tool = buildPersonalWorkerReportTool((payload) => { reports.push(payload); });
    expect(estimateToolTokens(tool)).toBeLessThan(320);

    const exec = (params: Record<string, unknown>) =>
      (tool.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>)("w1", params);

    await expect(exec({ state: "handback", summary: "派错仓库" })).rejects.toThrow("handback_reason");
    const qRes = await exec({ state: "blocked", summary: "发现两种配色方案", human_question: "弹窗背景选浅色还是深色？", question_options: ["浅色", "深色"] });
    expect(qRes.content[0]!.text).toContain("待拍板问题");
    expect(reports).toHaveLength(1);

    expect(shouldSkipPersonalCallback({ status: "aborted" })).toBe(true);
    expect(shouldSkipPersonalCallback({ status: "ok", workerOutcome: "dropped" })).toBe(true);
    expect(shouldSkipPersonalCallback({ status: "ok", workerOutcome: "blocked", humanQuestion: "选 A 还是 B？" })).toBe(false);
    expect(shouldSkipPersonalCallback({ status: "ok" })).toBe(false);

    const qNotice = formatPersonalProactiveNotice({
      runId: "r-q",
      taskId: "t-q",
      taskName: "改按钮样式",
      agentName: "前端助手",
      workspace: "D:/repo/web",
      status: "ok",
      durationMs: 12_000,
      changedFiles: ["src/a.tsx", "src/b.tsx"],
      workerOutcome: "blocked",
      humanQuestion: "确认改主按钮还是次按钮？",
      questionOptions: ["主按钮", "次按钮"]
    });
    expect(qNotice.text).toContain("待拍板");
    expect(qNotice.text).toContain("改动 2 个文件");
    expect(qNotice.text).not.toContain("src/a.tsx");
    expect(qNotice.text).toContain("确认改主按钮还是次按钮？");
  });

  it("classifies urgent callbacks (humanQuestion/handback only) and round-trips batch & progress prompts", () => {
    // 普通失败不提前打断，仅待拍板与退单重路由直通。
    expect(isUrgentPersonalCallback({ workerOutcome: undefined })).toBe(false);
    expect(isUrgentPersonalCallback({ workerOutcome: "blocked" })).toBe(false);
    expect(isUrgentPersonalCallback({ workerOutcome: "partial" })).toBe(false);
    expect(isUrgentPersonalCallback({ workerOutcome: "handback" })).toBe(true);
    expect(isUrgentPersonalCallback({ humanQuestion: "是否保留旧接口？" })).toBe(true);

    const items = [
      {
        runId: "r1",
        taskId: "t1",
        taskName: "修登录",
        agentName: "后端助手",
        workspace: "D:/repo/auth",
        status: "ok" as const,
        durationMs: 32_000,
        changedFiles: ["a.ts", "b.ts"],
        preview: "修复 token 刷新竞态"
      },
      {
        runId: "r2",
        taskId: "t2",
        taskName: "跑集成测试",
        agentName: "测试助手",
        workspace: "D:/repo/e2e",
        status: "error" as const,
        durationMs: 75_000,
        error: "端口 3000 已被占用"
      }
    ];

    const finalPrompt = formatPersonalBatchCallbackPrompt({
      kind: "final",
      batchId: "batch-1",
      total: 2,
      completed: 2,
      succeeded: 1,
      failed: 1,
      aborted: 0,
      items
    });
    expect(finalPrompt).toContain("[后台任务批量回报]");
    expect(finalPrompt).toContain("成功 1 · 失败 1");
    const parsedFinal = parsePersonalTaskCallbackText(finalPrompt);
    expect(parsedFinal?.batchKind).toBe("final");
    expect(parsedFinal?.batchItems).toHaveLength(2);
    expect(parsedFinal?.batchItems?.[0]?.runId).toBe("r1");
    expect(parsedFinal?.batchItems?.[1]?.summary).toContain("端口 3000");

    const progressPrompt = formatPersonalBatchCallbackPrompt({
      kind: "progress",
      batchId: "batch-1",
      total: 5,
      completed: 2,
      succeeded: 1,
      failed: 1,
      aborted: 0,
      items,
      runningTasks: [{ taskId: "t3", taskName: "构建镜像", agentName: "运维助手", elapsedSec: 120 }],
      queuedTasks: [{ taskId: "t4", taskName: "发布灰度", agentName: "运维助手" }]
    });
    expect(progressPrompt).toContain("[后台任务进度汇总]");
    expect(progressPrompt).toContain("仍在执行（1）");
    expect(progressPrompt).toContain("排队等待（1）");
    const parsedProgress = parsePersonalTaskCallbackText(progressPrompt);
    expect(parsedProgress?.batchKind).toBe("progress");
    expect(parsedProgress?.batchRunningCount).toBe(1);
    expect(parsedProgress?.batchQueuedCount).toBe(1);

    const notice = formatPersonalBatchProactiveNotice({
      kind: "final",
      total: 2,
      completed: 2,
      succeeded: 1,
      failed: 1,
      aborted: 0,
      items
    });
    expect(notice.title).toContain("批量任务汇总");
    expect(notice.text).toContain("修登录");
    expect(notice.text).toContain("跑集成测试");
    expect(notice.tone).toBe("neutral");
  });

  it("keeps 30-workspace unfiltered roster_list under 3.5k chars and sorts routed & active workspaces first", async () => {
    const workspaces = Array.from({ length: 30 }, (_, i) => ({
      name: `repo-${String(i + 1).padStart(2, "0")}`,
      path: `D:/Work/repo-${String(i + 1).padStart(2, "0")}`,
      exists: true,
      summary: `Electron+React｜第 ${i + 1} 号核心业务系统与多端服务平台｜约束:必须运行单测`,
      compactSummary: `Electron+React｜第 ${i + 1} 号核心业务系统与多端服务平台`,
      topAgents: [
        { id: "coder", name: "代码助手", uses: 10 + i, rate: 0.9 },
        { id: "ui", name: "界面助手", uses: 4, rate: 0.75 }
      ],
      activity: i === 25 ? 99 : i
    }));
    const tools = buildPersonalTools({
      listRoutes: () => [
        { id: "r1", name: "置顶项目", aliases: ["top"], workspace: "D:/Work/repo-02", agentId: "coder" }
      ],
      listAgents: () => [{ id: "coder", name: "代码助手", description: "负责后端代码" }],
      listWorkspaces: () => workspaces,
      workerAccessMode: () => "workspace",
      findRun: () => undefined,
      followupTask: async () => ({ delivery: "queued", taskId: "t", taskName: "t" }),
      cancelTask: () => ({ stopped: false, message: "" })
    });
    const rosterTool = tools.find((t) => t.name === "roster_list")!;
    const out = await (rosterTool.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>)("c1", {});
    const text = out.content[0]!.text;
    expect(text.length).toBeLessThanOrEqual(3_500);
    // 路由命中（repo-02）排第一，其次按 activity 降序（repo-26 活跃度 99 排在 repo-01 前）
    expect(text.indexOf("- repo-02：")).toBeLessThan(text.indexOf("- repo-26："));
    expect(text.indexOf("- repo-26：")).toBeLessThan(text.indexOf("- repo-01："));
  });

  it("worker_report validates and passes through optional deliverables", async () => {
    const reported: unknown[] = [];
    const tool = buildPersonalWorkerReportTool((payload) => { reported.push(payload); });
    const exec = tool.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ details: unknown }>;
    await exec("c1", {
      state: "ready",
      summary: "报告已生成",
      deliverables: ["outputs/report.md", "http://localhost:5173", "outputs/report.md", "  "]
    });
    expect(reported).toEqual([{
      state: "ready",
      summary: "报告已生成",
      deliverables: ["outputs/report.md", "http://localhost:5173"]
    }]);
  });

  it("renders workspace groups with members, aliases, group home, and filters cleanly in roster_list", async () => {
    const tools = buildPersonalTools({
      listGroups: () => [
        {
          id: "grp_a",
          name: "A 系统",
          aliases: ["A系统", "交易链路"],
          note: "核心交易微服务集群",
          homeWorkspace: "C:/agent/pidesktop-groups/grp_a/workspace",
          defaultAgentId: "coder",
          accessMode: "workspace",
          worktreeIsolation: true,
          memoryTitles: ["统一透传 X-Tenant-Id"],
          members: [
            { name: "order-svc", path: "D:/sys-a/order-svc", exists: true, compactSummary: "Java｜订单服务" },
            { name: "pay-svc", path: "D:/sys-a/pay-svc", exists: true, compactSummary: "Java｜支付服务" }
          ]
        }
      ],
      listAgents: () => [{ id: "coder", name: "代码助手", description: "负责后端代码" }],
      listWorkspaces: () => [
        { name: "order-svc", path: "D:/sys-a/order-svc", exists: true },
        { name: "pay-svc", path: "D:/sys-a/pay-svc", exists: true },
        { name: "standalone-tool", path: "D:/tools/standalone-tool", exists: true }
      ],
      workerAccessMode: () => "workspace",
      findRun: () => undefined,
      followupTask: async () => ({ delivery: "queued", taskId: "t", taskName: "t" }),
      cancelTask: () => ({ stopped: false, message: "" })
    });

    const rosterTool = tools.find((t) => t.name === "roster_list")!;
    const full = await (rosterTool.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>)("g1", {});
    const fullText = full.content[0]!.text;
    expect(fullText).toContain("工作区分组（同组共享分组记忆/资源与读写边界，共 1 组）");
    expect(fullText).toContain("【A 系统】 [别名:A系统/交易链路]");
    expect(fullText).toContain("分组级工作区：C:/agent/pidesktop-groups/grp_a/workspace");
    expect(fullText).toContain("分组记忆：统一透传 X-Tenant-Id");
    expect(fullText).toContain("order-svc");
    expect(fullText).toContain("未分组工作区（1）：");
    expect(fullText).toContain("standalone-tool");

    // 按分组别名过滤：命中整组且不带出无关未分组工作区
    const filtered = await (rosterTool.execute as unknown as (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>)("g2", { filter: "交易链路" });
    const filteredText = filtered.content[0]!.text;
    expect(filteredText).toContain("【A 系统】");
    expect(filteredText).toContain("order-svc");
    expect(filteredText).toContain("pay-svc");
    expect(filteredText).not.toContain("standalone-tool");
  });
});
