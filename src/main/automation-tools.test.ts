import { describe, expect, it } from "vitest";
import { buildAutomationTools, validateCreateInput, validateUpdateInput, type AutomationToolContext } from "./automation-tools.js";
import type { AutomationTask } from "../shared/protocol.js";

function makeCtx(overrides: Partial<AutomationToolContext> = {}): AutomationToolContext {
  let tasks: AutomationTask[] = [];
  const session = { id: "sess-1", path: "C:/sessions/one.jsonl", title: "当前会话", workspace: "C:/work" };
  const ctx: AutomationToolContext = {
    getSession: () => session,
    addTask: (input) => {
      const task = {
        id: `new-${tasks.length + 1}`,
        name: input.name,
        schedule: input.schedule,
        prompt: input.prompt,
        agentId: "default",
        ...(input.target === "session" ? { sessionId: session.id, sessionPath: session.path, sessionTitle: session.title, workspace: session.workspace } : {}),
        accessMode: input.accessMode ?? "full",
        enabled: true,
        createdAt: 0,
        ...(input.model ? { model: input.model } : {})
      } satisfies AutomationTask;
      tasks = [...tasks, task];
      return { task, tasks };
    },
    updateTask: (id, patch) => {
      const existing = tasks.find((item) => item.id === id);
      if (!existing) return undefined;
      const next = {
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
        ...(patch.schedule !== undefined ? { schedule: patch.schedule } : {}),
        ...(patch.accessMode !== undefined ? { accessMode: patch.accessMode } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.target === "background" ? { sessionId: undefined, sessionPath: undefined, sessionTitle: undefined } : {}),
        ...(patch.target === "session" ? { sessionId: session.id, sessionPath: session.path, sessionTitle: session.title, workspace: session.workspace } : {})
      } as AutomationTask;
      tasks = tasks.map((item) => (item.id === id ? next : item));
      return { task: next, tasks };
    },
    listTasks: () => tasks,
    removeTask: (id) => {
      tasks = tasks.filter((item) => item.id !== id);
      return tasks;
    },
    setTaskEnabled: (id, enabled) => {
      tasks = tasks.map((item) => (item.id === id ? { ...item, enabled } : item));
      return tasks;
    },
    runTaskNow: async () => ({ ok: true, message: "已触发" }),
    dispatchTask: (input) => {
      const task: AutomationTask = {
        id: `dispatch-${tasks.length + 1}`,
        name: input.name,
        kind: "dispatch",
        schedule: input.delaySeconds
          ? { kind: "after", afterSeconds: input.delaySeconds, scheduledAt: Date.now() + input.delaySeconds * 1_000 }
          : { kind: "at", scheduledAt: Date.now() },
        prompt: input.prompt,
        agentId: input.agentId ?? "default",
        workspace: input.workspace,
        accessMode: input.accessMode ?? "full",
        ...(input.model ? { model: input.model } : {}),
        ...(input.skillName ? { skillName: input.skillName } : {}),
        ...(input.subagentName ? { subagentName: input.subagentName } : {}),
        ...(input.teamMode ? { teamMode: true } : {}),
        enabled: true,
        createdAt: Date.now()
      };
      tasks = [...tasks, task];
      return {
        task,
        queue: {
          active: input.delaySeconds ? [] : [{ taskId: task.id, taskName: task.name, agentId: task.agentId, agentName: "默认助手", workspace: task.workspace, trigger: "dispatch", startedAt: Date.now(), attempt: 1, maxAttempts: 1 }],
          queued: []
        }
      };
    },
    getQueueState: () => ({ active: [], queued: [] }),
    listRuns: () => [],
    ...overrides
  };
  return ctx;
}

describe("validateCreateInput", () => {
  it("requires name, prompt and exactly one schedule selector", () => {
    expect(() => validateCreateInput({ name: "", cron: "0 9 * * *", prompt: "x" })).toThrow();
    expect(() => validateCreateInput({ name: "x", cron: "0 9 * * *", prompt: "" })).toThrow();
    expect(() => validateCreateInput({ name: "x", cron: "bad", prompt: "y" })).toThrow();
    expect(() => validateCreateInput({ name: "x", prompt: "y" })).toThrow();
    expect(() => validateCreateInput({ name: "x", cron: "0 9 * * *", after_seconds: 300, prompt: "y" })).toThrow();
    expect(validateCreateInput({ name: "x", cron: "0 9 * * *", prompt: "y" }).schedule).toEqual({ kind: "cron", cron: "0 9 * * *" });
  });

  it("builds after/at one-shot schedules", () => {
    const after = validateCreateInput({ name: "x", after_seconds: 300, prompt: "y" });
    expect(after.schedule.kind).toBe("after");
    if (after.schedule.kind === "after") {
      expect(after.schedule.afterSeconds).toBe(300);
      expect(after.schedule.scheduledAt).toBeGreaterThan(Date.now());
    }
    const at = validateCreateInput({ name: "x", at: new Date(Date.now() + 60_000).toISOString(), prompt: "y" });
    expect(at.schedule.kind).toBe("at");
  });

  it("rejects non-future at and invalid timezone", () => {
    expect(() => validateCreateInput({ name: "x", at: new Date(Date.now() - 60_000).toISOString(), prompt: "y" })).toThrow();
    expect(() => validateCreateInput({ name: "x", cron: "0 9 * * *", timezone: "Bad/Zone", prompt: "y" })).toThrow();
  });

  it("defaults target to session and normalizes accessMode", () => {
    const input = validateCreateInput({ name: "x", after_seconds: 300, prompt: "y" });
    expect(input.target).toBe("session");
    expect(input.accessMode).toBe("full");
    expect(validateCreateInput({ name: "x", after_seconds: 300, prompt: "y", target: "background", accessMode: "ask" }).accessMode).toBe("ask");
  });
});

describe("validateUpdateInput", () => {
  it("accepts partial fields and at most one timing selector", () => {
    expect(validateUpdateInput({ name: " 新名字 " })).toEqual({ name: "新名字" });
    expect(validateUpdateInput({ after_seconds: 60 }).schedule?.kind).toBe("after");
    expect(() => validateUpdateInput({ cron: "0 9 * * *", at: new Date(Date.now() + 60_000).toISOString() })).toThrow();
    expect(validateUpdateInput({ target: "background" })).toEqual({ target: "background" });
  });
});

describe("buildAutomationTools", () => {
  it("names every tool within the OpenAI-compatible [a-zA-Z0-9_-] charset", () => {
    const tools = buildAutomationTools(makeCtx());
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-zA-Z0-9_-]+$/u);
    }
  });

  it("creates a session-bound after task by default", async () => {
    const ctx = makeCtx();
    const create = buildAutomationTools(ctx).find((tool) => tool.name === "automation_create")!;
    const result = await (create as unknown as { execute: (id: string, params: unknown) => Promise<{ details: Record<string, unknown> }> }).execute("call", { name: "检查后台任务", after_seconds: 300, prompt: "看看跑完没" });
    expect(result.details.sessionId).toBe("sess-1");
    expect(ctx.listTasks()[0]?.sessionId).toBe("sess-1");
    expect(ctx.listTasks()[0]?.sessionTitle).toBe("当前会话");
    expect(ctx.listTasks()[0]?.schedule.kind).toBe("after");
  });

  it("keeps target:background free of session fields", async () => {
    const ctx = makeCtx();
    const create = buildAutomationTools(ctx).find((tool) => tool.name === "automation_create")!;
    await (create as unknown as { execute: (id: string, params: unknown) => Promise<unknown> }).execute("call", { name: "后台巡检", cron: "0 9 * * *", prompt: "跑", target: "background" });
    expect(ctx.listTasks()[0]?.sessionId).toBeUndefined();
  });

  it("drops an unavailable model with no error", async () => {
    const ctx = makeCtx({ modelAvailable: () => false });
    const create = buildAutomationTools(ctx).find((tool) => tool.name === "automation_create")!;
    const result = await (create as unknown as { execute: (id: string, params: unknown) => Promise<{ details: Record<string, unknown> }> }).execute("call", { name: "n", cron: "0 9 * * *", prompt: "p", model: { provider: "p", id: "m" } });
    expect(result.details.count).toBe(1);
    expect(ctx.listTasks()[0]?.model).toBeUndefined();
  });

  it("creates, updates, lists, deletes, toggles and runs", async () => {
    const ctx = makeCtx();
    const tools = buildAutomationTools(ctx);
    const run = async (toolName: string, params: unknown): Promise<{ details: Record<string, unknown> }> =>
      (tools.find((tool) => tool.name === toolName) as unknown as { execute: (id: string, params: unknown) => Promise<{ details: Record<string, unknown> }> }).execute("call", params);

    await run("automation_create", { name: "n", cron: "0 9 * * *", prompt: "p" });
    expect((await run("automation_list", {})).details.count).toBe(1);
    const updated = await run("automation_update", { id: "new-1", name: "改名", after_seconds: 600 });
    expect(updated.details.id).toBe("new-1");
    expect(ctx.listTasks()[0]?.name).toBe("改名");
    expect(ctx.listTasks()[0]?.schedule.kind).toBe("after");
    expect((await run("automation_toggle", { id: "new-1", enabled: false })).details.found).toBe(true);
    expect(ctx.listTasks()[0]?.enabled).toBe(false);
    const runNow = await run("automation_run", { id: "new-1" });
    expect(runNow.details.id).toBe("new-1");
    expect((await run("automation_delete", { id: "new-1" })).details.count).toBe(0);
  });

  it("dispatches background tasks via task_dispatch and queries live status via task_status", async () => {
    const ctx = makeCtx();
    const tools = buildAutomationTools(ctx);
    const call = async (toolName: string, params: unknown): Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> =>
      (tools.find((tool) => tool.name === toolName) as unknown as { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> }).execute("call", params);

    const dispatched = await call("task_dispatch", {
      name: "夜间巡检",
      prompt: "检查未提交改动并跑测试",
      teamMode: true,
      skillName: "issue-watch"
    });
    expect(dispatched.details.id).toBe("dispatch-1");
    expect(dispatched.content[0]?.text).toContain("已开始在后台执行");
    expect(ctx.listTasks()[0]?.teamMode).toBe(true);
    expect(ctx.listTasks()[0]?.skillName).toBe("issue-watch");

    const status = await call("task_status", { limit: 5 });
    expect(status.content[0]?.text).toContain("运行中");
    expect(status.content[0]?.text).toContain("排队中");

    // 验证 todoProgress 与 activeTool 在 task_status 实时输出
    const liveCtx = makeCtx({
      getQueueState: () => ({
        active: [{
          taskId: "t-live",
          taskName: "CA 发版",
          agentId: "coder",
          agentName: "黑鱼河",
          trigger: "dispatch",
          startedAt: Date.now() - 45_000,
          attempt: 1,
          maxAttempts: 1,
          todoProgress: { done: 2, total: 5, current: "跑门禁测试" },
          activeTool: { name: "bash", startedAt: Date.now() - 12_000 }
        }],
        queued: []
      })
    });
    const liveStatus = await (buildAutomationTools(liveCtx).find((t) => t.name === "task_status") as unknown as { execute: (id: string, p: unknown) => Promise<{ content: Array<{ text: string }> }> }).execute("c", {});
    expect(liveStatus.content[0]?.text).toContain("进度 2/5：跑门禁测试");
    expect(liveStatus.content[0]?.text).toContain("当前工具：bash");
  });

  it("enforces Personal Mode hard guardrails on task_dispatch and applies route accessMode override", async () => {
    const base = makeCtx();
    const ctx = {
      ...base,
      getSession: () => ({ id: "sess-personal", workspace: "D:/agent/personal-home" }),
      defaultDispatchAccessMode: () => "workspace" as const,
      personalDispatchGuard: () => ({
        homeDir: "D:/agent/personal-home",
        personalAgentId: "personal-concierge",
        allowedAgentIds: ["coder", "ops"],
        routeAccessModeFor: (ws: string) => (ws.toLowerCase().includes("pay-svc") ? ("read-only" as const) : undefined)
      })
    };
    const tools = buildAutomationTools(ctx);
    const call = async (params: unknown): Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> =>
      (tools.find((tool) => tool.name === "task_dispatch") as unknown as { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> }).execute("call", params);

    await expect(call({ name: "缺工作区", prompt: "修 bug", agentId: "coder" })).rejects.toThrow("必须明确指定目标工作区");
    await expect(call({ name: "落主目录", prompt: "修 bug", workspace: "D:\\agent\\personal-home", agentId: "coder" })).rejects.toThrow("personal-home");
    await expect(call({ name: "缺助手", prompt: "修 bug", workspace: "D:/work/pay-svc" })).rejects.toThrow("必须明确指定执行助手");
    await expect(call({ name: "派给自己", prompt: "修 bug", workspace: "D:/work/pay-svc", agentId: "personal-concierge" })).rejects.toThrow("personal-concierge");
    await expect(call({ name: "越界助手", prompt: "修 bug", workspace: "D:/work/pay-svc", agentId: "writer" })).rejects.toThrow("不在当前个人总控允许调度");

    const ok = await call({ name: "查支付报错", prompt: "只读排查", workspace: "D:/work/pay-svc", agentId: "coder" });
    expect(ok.details.id).toBe("dispatch-1");
    expect(ctx.listTasks()[0]?.accessMode).toBe("read-only");

    // 权限上限硬护栏：命中 read-only 路由时禁止提权至 workspace/full；命中全局 workspace 上限时禁止提权至 full，允许降权至 read-only。
    await expect(call({ name: "越权改支付", prompt: "改代码", workspace: "D:/work/pay-svc", agentId: "coder", accessMode: "workspace" })).rejects.toThrow("权限越界");
    await expect(call({ name: "越权全放行", prompt: "改代码", workspace: "D:/work/other-svc", agentId: "coder", accessMode: "full" })).rejects.toThrow("权限越界");
    const downgraded = await call({ name: "只读探查", prompt: "排查日志", workspace: "D:/work/other-svc", agentId: "coder", accessMode: "read-only" });
    expect(downgraded.details.id).toBe("dispatch-2");
    expect(ctx.listTasks()[1]?.accessMode).toBe("read-only");

    // routing_note 长度受控（防总控脑补长篇实现方案）。
    await expect(call({ name: "超长备注", prompt: "改按钮", workspace: "D:/work/other-svc", agentId: "coder", routing_note: "x".repeat(161) })).rejects.toThrow("routing_note 过长");

    // automation_create 在 Personal 模式下创建 background 任务同样受护栏与权限上限约束。
    const createCall = async (params: unknown) =>
      (tools.find((tool) => tool.name === "automation_create") as unknown as { execute: (id: string, params: unknown) => Promise<{ details: Record<string, unknown> }> }).execute("call", params);
    await expect(createCall({ name: "绕过护栏", cron: "0 9 * * *", prompt: "跑", target: "background", workspace: "D:/work/pay-svc", agentId: "coder", accessMode: "full" })).rejects.toThrow("权限越界");
    const bgCron = await createCall({ name: "合规巡检", cron: "0 9 * * *", prompt: "巡检", target: "background", workspace: "D:/work/pay-svc", agentId: "coder" });
    expect(bgCron.details.id).toBeDefined();
    expect(ctx.listTasks().find((t) => t.name === "合规巡检")?.accessMode).toBe("read-only");

    // target="session" 在 Personal 模式下不触发后台派单护栏，允许为总控自身会话创建延时复查提醒。
    const sessionFollow = await createCall({ name: "复查发版状态", after_seconds: 240, prompt: "检查发版进度", target: "session" });
    expect(sessionFollow.details.id).toBeDefined();
    expect(sessionFollow.details.sessionId).toBe("sess-1");
  });

  it("blocks target:session creation and rebinding in unattended background worker sessions", async () => {
    const reason = "后台派发工单禁止自建会话内投递，请通过 worker_report 交由总控调度";
    const ctx = makeCtx({ allowSessionTarget: false, disallowSessionTargetReason: reason });
    const tools = buildAutomationTools(ctx);
    const call = async (toolName: string, params: unknown) =>
      (tools.find((tool) => tool.name === toolName) as unknown as { execute: (id: string, params: unknown) => Promise<{ details: Record<string, unknown> }> }).execute("call", params);

    // 缺省 target（即 session）与显式 target="session" 均被拒绝。
    await expect(call("automation_create", { name: "5 分钟后复查", after_seconds: 300, prompt: "检查日志" })).rejects.toThrow(reason);
    await expect(call("automation_create", { name: "显式会话投递", after_seconds: 300, prompt: "检查日志", target: "session" })).rejects.toThrow(reason);

    // 显式 target="background" 仍允许创建。
    const created = await call("automation_create", { name: "独立后台巡检", cron: "0 9 * * *", prompt: "巡检", target: "background" });
    expect(created.details.id).toBe("new-1");

    // 禁止通过 automation_update 把后台任务改绑为 session。
    await expect(call("automation_update", { id: "new-1", target: "session" })).rejects.toThrow(reason);
  });
});
