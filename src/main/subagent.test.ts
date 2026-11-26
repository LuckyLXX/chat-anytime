import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { assistantText, buildEmptyDelegationOutputError, buildSubagentPromptBlock, buildSubagentReferenceError, createSubagentTools, DelegationTracker, delegationModelEnabled, findDelegationSessionFile, parseModelId, resolveDelegationModelTarget, resolveSubagentDefinition, type SubagentContext } from "./subagent.js";
import { checkpointPathFor, readCheckpoints, resetCheckpointState } from "./checkpoint-store.js";
import { rollbackPlan } from "./runtime-checkpoint.js";
import type { SubagentDefinition } from "../shared/protocol.js";

const tempDirs: string[] = [];
afterEach(() => {
  resetCheckpointState();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const catalog: SubagentDefinition[] = [
  { id: "subagent-a", name: "code-reviewer", description: "审查代码", systemPrompt: "x", tools: "inherit", scope: "global" }
];

function makeCtx(overrides: Partial<SubagentContext> = {}): SubagentContext {
  return {
    // modelRuntime is only touched when a delegation actually runs, so cast a
    // minimal stub — these tests never execute a real child session.
    modelRuntime: {} as SubagentContext["modelRuntime"],
    workspace: "/ws",
    agentDir: "/agent",
    agent: { id: "default", name: "默认", description: "", systemPrompt: "", divMode: "off", defaultThinkingLevel: "medium", tools: { read: true, bash: true, edit: true, write: true, grep: true, find: true, ls: true } },
    thinkingLevel: "medium",
    accessMode: "ask",
    model: { provider: "p", id: "m" },
    getSubagentCatalog: () => catalog,
    requestPermission: async () => "allow-once",
    isDelegationChild: false,
    ...overrides
  } as SubagentContext;
}

describe("subagent tools", () => {
  it("exposes a single delegate_agent tool for root sessions", () => {
    const tools = createSubagentTools(makeCtx());
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe("delegate_agent");
  });

  it("blocks nesting by returning no delegate tool for child sessions", () => {
    expect(createSubagentTools(makeCtx({ isDelegationChild: true }))).toEqual([]);
  });

  it("parses provider/id model identifiers and falls back otherwise", () => {
    expect(parseModelId("anthropic/claude-4", { provider: "x", id: "y" })).toEqual({ provider: "anthropic", id: "claude-4" });
    expect(parseModelId("no-slash", { provider: "x", id: "y" })).toEqual({ provider: "x", id: "y" });
  });

  it("falls back to the parent model when an explicit target was unchecked", () => {
    const enabled = (providerId: string, modelId: string): boolean => !(providerId === "p" && modelId === "gone");
    // 未被取消勾选：保留显式指定。
    expect(resolveDelegationModelTarget({ provider: "p", id: "keep" }, { provider: "q", id: "m" }, enabled)).toEqual({ provider: "p", id: "keep" });
    // 已被取消勾选：回退主会话模型。
    expect(resolveDelegationModelTarget({ provider: "p", id: "gone" }, { provider: "q", id: "m" }, enabled)).toEqual({ provider: "q", id: "m" });
    // 无校验器（主进程未挂目录）时显式指定照用，兼容旧行为。
    expect(resolveDelegationModelTarget({ provider: "p", id: "gone" }, { provider: "q", id: "m" }, undefined)).toEqual({ provider: "p", id: "gone" });
    expect(delegationModelEnabled({ provider: "p", id: "x" }, undefined)).toBe(true);
    expect(delegationModelEnabled({ provider: "p", id: "gone" }, enabled)).toBe(false);
  });

  it("extracts concatenated text from an assistant message", () => {
    expect(assistantText({ role: "assistant", content: [{ type: "text", text: "a" }, { type: "thinking", text: "skip" }, { type: "text", text: "b" }] })).toBe("a\nb");
    expect(assistantText({ role: "assistant", content: "plain" })).toBe("");
    expect(assistantText(undefined)).toBe("");
  });

  it("resolves a subagent definition by id or name and falls back otherwise", () => {
    expect(resolveSubagentDefinition(catalog, "subagent-a")?.name).toBe("code-reviewer");
    expect(resolveSubagentDefinition(catalog, "code-reviewer")?.id).toBe("subagent-a");
    expect(resolveSubagentDefinition(catalog, "missing")).toBeUndefined();
    expect(resolveSubagentDefinition(undefined, "anything")).toBeUndefined();
  });

  it("builds a prompt block listing available subagents as the only delegation target with read/write and model cues", () => {
    const richCatalog: SubagentDefinition[] = [
      { id: "subagent-a", name: "code-reviewer", description: "审查代码", systemPrompt: "x", tools: { read: true, bash: true, powershell: false, edit: false, write: false, grep: true, find: true, ls: true }, scope: "global", model: { provider: "p", id: "fast-model" } },
      { id: "subagent-b", name: "general-purpose", description: "实现", systemPrompt: "y", tools: "inherit", scope: "bundled" }
    ];
    const block = buildSubagentPromptBlock(richCatalog);
    expect(block).toBeDefined();
    expect(block).toContain("code-reviewer");
    expect(block).toContain("[只读 · 模型: fast-model]");
    expect(block).toContain("[可写]");
    // 硬约束口径：唯一委派对象 + subagent 必填，挡住模型自由发明子代理。
    expect(block).toContain("唯一委派对象");
    expect(block).toContain("subagent 参数必填");
    expect(block).toContain("resumeSessionId");
    expect(buildSubagentPromptBlock([])).toBeUndefined();
    expect(buildSubagentPromptBlock(undefined)).toBeUndefined();
  });

  it("locates resumable delegation JSONL safely inside delegations/ and rejects traversal", () => {
    const dir = mkdtempSync(join(tmpdir(), "pidesktop-subagent-find-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "2026-11-26_child-abc.jsonl"), '{"type":"session","id":"child-abc"}\n', "utf8");
    writeFileSync(join(dir, "custom-name.jsonl"), '{"type":"session","id":"child-header"}\n', "utf8");
    mkdirSync(join(dir, "teams"), { recursive: true });
    writeFileSync(join(dir, "teams", "team-child.jsonl"), '{"type":"session","id":"team-child"}\n', "utf8");

    expect(findDelegationSessionFile(dir, "child-abc")).toBe(join(dir, "2026-11-26_child-abc.jsonl"));
    expect(findDelegationSessionFile(dir, "child-header")).toBe(join(dir, "custom-name.jsonl"));
    expect(findDelegationSessionFile(dir, "team-child")).toBeUndefined();
    expect(findDelegationSessionFile(dir, "../escape")).toBeUndefined();
    expect(findDelegationSessionFile(dir, "missing")).toBeUndefined();
  });

  it("supports resumeSessionId, live context getters, and parent-keyed Checkpoint snapshots on real Pi sessions", async () => {
    const root = mkdtempSync(join(tmpdir(), "pidesktop-subagent-real-"));
    tempDirs.push(root);
    const workspace = join(root, "ws");
    const agentDir = join(root, "agent");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "app.ts"), "export const v = 1;\n", "utf8");

    const settingsManager = SettingsManager.create(workspace, agentDir);
    const resourceLoader = new DefaultResourceLoader({ cwd: workspace, agentDir, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true });
    await resourceLoader.reload();
    const faux = fauxProvider();
    const { session: parent } = await createAgentSession({
      cwd: workspace,
      agentDir,
      settingsManager,
      resourceLoader,
      customTools: [],
      model: faux.getModel(),
      sessionManager: SessionManager.inMemory(workspace)
    });
    parent.modelRuntime.registerNativeProvider(faux.provider);
    await parent.modelRuntime.refresh({ allowNetwork: false });

    const implCatalog: SubagentDefinition[] = [{
      id: "general-purpose",
      name: "general-purpose",
      description: "实现",
      systemPrompt: "负责修改代码",
      tools: { read: true, bash: false, powershell: false, edit: true, write: true, grep: true, find: true, ls: true },
      scope: "bundled"
    }];
    let liveThinking: "low" | "high" = "low";
    const agentSessionRoot = join(agentDir, "chatanytime-sessions", "default");
    const ctx: SubagentContext = {
      modelRuntime: parent.modelRuntime,
      workspace,
      agentDir,
      agent: { id: "default", name: "默认", description: "", systemPrompt: "", divMode: "off", defaultThinkingLevel: "medium", tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true } },
      get thinkingLevel() { return liveThinking; },
      accessMode: "workspace",
      model: { provider: faux.getModel().provider, id: faux.getModel().id },
      getSubagentCatalog: () => implCatalog,
      requestPermission: async () => "allow-once",
      checkpoint: {
        workspace: () => workspace,
        sessionId: () => "parent-session-1",
        agentSessionRoot: () => agentSessionRoot,
        enabled: () => true,
        warn: () => undefined
      },
      isDelegationChild: false
    };

    try {
      const tool = createSubagentTools(ctx)[0]!;
      const execute = (tool as unknown as { execute: (id: string, params: unknown) => Promise<{ content: { text: string }[]; details: { childSessionId: string; childSessionFile: string; changedFiles?: { relativePath: string }[] } }> }).execute;

      // 1) 首轮委派写文件：父会话 checkpoint 记下动手前原文，details 返回 changedFiles，content 附带 subagent_session。
      faux.setResponses([
        fauxAssistantMessage([
          fauxText("修改 app.ts"),
          fauxToolCall("write", { path: "app.ts", content: "export const v = 2;\n" })
        ], { stopReason: "toolUse" }),
        fauxAssistantMessage("已将 v 改为 2")
      ]);
      const first = await execute("parent-call-1", { goal: "把 v 改成 2", subagent: "general-purpose" });
      expect(first.content[0]?.text).toContain("已将 v 改为 2");
      expect(first.content[0]?.text).toContain(`[subagent_session: ${first.details.childSessionId}]`);
      expect(first.details.changedFiles).toEqual([{ relativePath: "app.ts" }]);
      expect(readFileSync(join(workspace, "app.ts"), "utf8")).toBe("export const v = 2;\n");

      const entries = await readCheckpoints(checkpointPathFor(agentSessionRoot, "parent-session-1"));
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ toolCallId: "parent-call-1", relativePath: "app.ts", existed: true, content: "export const v = 1;\n" });

      // 2) 续接同一子代理会话返工，且实时读取切换后的 thinkingLevel。
      liveThinking = "high";
      faux.setResponses([fauxAssistantMessage("续接完成：保持原会话")]);
      const resumed = await execute("parent-call-2", {
        goal: "再核对一下",
        subagent: "general-purpose",
        resumeSessionId: first.details.childSessionId
      });
      expect(resumed.details.childSessionId).toBe(first.details.childSessionId);
      expect(existsSync(resumed.details.childSessionFile)).toBe(true);
      const transcriptRaw = readFileSync(resumed.details.childSessionFile, "utf8");
      expect(transcriptRaw).toContain("把 v 改成 2");
      expect(transcriptRaw).toContain("再核对一下");

      // 3) 用父会话的 rollbackPlan 按 parent-call-1 回滚，文件恢复到子代理动手前。
      const rollbackResults = await rollbackPlan(workspace, [{ relativePath: "app.ts", toolCallIds: ["parent-call-1"] }], entries);
      expect(rollbackResults).toEqual([{ relativePath: "app.ts", action: "restored" }]);
      expect(readFileSync(join(workspace, "app.ts"), "utf8")).toBe("export const v = 1;\n");
    } finally {
      parent.dispose();
    }
  }, 20_000);

  it("names the available subagents when a delegation misses", () => {
    const missing = buildSubagentReferenceError("invented-agent", catalog);
    expect(missing).toContain("invented-agent");
    expect(missing).toContain("code-reviewer（subagent-a）");
    const omitted = buildSubagentReferenceError("", catalog);
    expect(omitted).toContain("必须指定 subagent");
    // 目录为空时给出「先定义或不要委派」而不是一个空清单。
    expect(buildSubagentReferenceError("x", [])).toContain("没有可用的子智能体");
    expect(buildSubagentReferenceError("x", undefined)).toContain("没有可用的子智能体");
  });

  it("turns an empty delegation output into an explicit error", () => {
    expect(buildEmptyDelegationOutputError("code-reviewer", 0, "/agent/delegations/c.jsonl")).toContain("空响应");
    expect(buildEmptyDelegationOutputError("code-reviewer", 12, "/agent/delegations/c.jsonl")).toContain("12 个步骤");
    expect(buildEmptyDelegationOutputError("code-reviewer", 0, "/agent/delegations/c.jsonl")).toContain("/agent/delegations/c.jsonl");
  });

  it("rejects a delegation without a matching subagent before touching the model runtime", async () => {
    const tool = createSubagentTools(makeCtx())[0]!;
    const execute = (tool as unknown as { execute: (id: string, params: unknown) => Promise<unknown> }).execute;
    await expect(execute("call", { goal: "做点事" })).rejects.toThrow(/必须指定 subagent/u);
    await expect(execute("call", { goal: "做点事", role: "review" })).rejects.toThrow(/必须指定 subagent/u);
    await expect(execute("call", { goal: "做点事", subagent: "not-defined" })).rejects.toThrow(/没有名为「not-defined」的子智能体/u);
    // 报错要带上可用名单，否则模型只会反复换名字重试。
    await expect(execute("call", { goal: "做点事", subagent: "not-defined" })).rejects.toThrow(/code-reviewer/u);
  });

  it("routes delegate_agent to Antigravity CLI when backend=antigravity or subagent defines backend=antigravity", async () => {
    const calls: Array<{ goal: string; subagent: string; modelOverride?: string }> = [];
    const agyCatalog: SubagentDefinition[] = [
      ...catalog,
      { id: "subagent-agy", name: "agy-helper", description: "走 agy", systemPrompt: "helper", tools: "inherit", scope: "global", backend: "antigravity", model: { provider: "antigravity", id: "gemini-4-flash" } }
    ];
    expect(buildSubagentPromptBlock(agyCatalog)).toContain("[可写 · Antigravity CLI · gemini-4-flash]");
    const tool = createSubagentTools(makeCtx({
      getSubagentCatalog: () => agyCatalog,
      runAntigravityDelegation: async (input) => {
        calls.push({ goal: input.goal, subagent: input.subagentDef.name, ...(input.modelOverride ? { modelOverride: input.modelOverride } : {}) });
        return { content: [{ type: "text", text: "from-agy" }], details: {} };
      }
    }))[0]!;
    const execute = (tool as unknown as { execute: (id: string, params: unknown) => Promise<{ content: { text: string }[] }> }).execute;
    // 1. 子智能体本身绑定了 antigravity 与专属模型
    const res1 = await execute("c1", { goal: "任务1", subagent: "agy-helper" });
    expect(res1.content[0]?.text).toBe("from-agy");
    // 2. 普通子智能体临时传 backend="antigravity" + modelId（不误用 Pi 侧 model）
    const res2 = await execute("c2", { goal: "任务2", subagent: "code-reviewer", backend: "antigravity", modelId: "antigravity/gemini-4-neon-high" });
    expect(res2.content[0]?.text).toBe("from-agy");
    expect(calls).toEqual([
      { goal: "任务1", subagent: "agy-helper", modelOverride: "gemini-4-flash" },
      { goal: "任务2", subagent: "code-reviewer", modelOverride: "gemini-4-neon-high" }
    ]);
  });

  it("routes delegate_agent to Codex CLI when backend=codex or subagent defines backend=codex", async () => {
    const calls: Array<{ goal: string; subagent: string; modelOverride?: string }> = [];
    const codexCatalog: SubagentDefinition[] = [
      ...catalog,
      { id: "subagent-codex", name: "codex-coder", description: "走 codex", systemPrompt: "coder", tools: "inherit", scope: "global", backend: "codex", model: { provider: "codex", id: "gpt-5.4-mini" } }
    ];
    expect(buildSubagentPromptBlock(codexCatalog)).toContain("[可写 · Codex CLI · gpt-5.4-mini]");
    const tool = createSubagentTools(makeCtx({
      getSubagentCatalog: () => codexCatalog,
      runCodexDelegation: async (input) => {
        calls.push({ goal: input.goal, subagent: input.subagentDef.name, ...(input.modelOverride ? { modelOverride: input.modelOverride } : {}) });
        return { content: [{ type: "text", text: "from-codex" }], details: {} };
      }
    }))[0]!;
    const execute = (tool as unknown as { execute: (id: string, params: unknown) => Promise<{ content: { text: string }[] }> }).execute;
    // 1. 未显式传 modelId 时自动采用子智能体定义的 Codex 专属模型
    const res1 = await execute("c1", { goal: "任务1", subagent: "codex-coder" });
    expect(res1.content[0]?.text).toBe("from-codex");
    // 2. 显式 modelId 优先于定义模型；Pi 子智能体的非 codex 模型不会串入 Codex
    const res2 = await execute("c2", { goal: "任务2", subagent: "code-reviewer", backend: "codex", modelId: "codex/gpt-5.3-codex" });
    expect(res2.content[0]?.text).toBe("from-codex");
    const res3 = await execute("c3", { goal: "任务3", subagent: "code-reviewer", backend: "codex" });
    expect(res3.content[0]?.text).toBe("from-codex");
    await expect(execute("c4", { goal: "续接", subagent: "codex-coder", resumeSessionId: "prev-1" }))
      .rejects.toThrow(/暂不支持 resumeSessionId/u);
    expect(calls).toEqual([
      { goal: "任务1", subagent: "codex-coder", modelOverride: "gpt-5.4-mini" },
      { goal: "任务2", subagent: "code-reviewer", modelOverride: "gpt-5.3-codex" },
      { goal: "任务3", subagent: "code-reviewer" }
    ]);
  });
});

describe("DelegationTracker", () => {
  const base = {
    childSessionId: "child-1",
    childSessionFile: "/agent/sessions/default/delegations/child-1.jsonl",
    subagentName: "Explorer",
    subagentColor: "amber",
    role: "explore" as const,
    model: { provider: "p", id: "m" }
  };

  it("accumulates steps with running/completed transitions and logs", () => {
    const tracker = new DelegationTracker(base);
    tracker.onToolStart("t1", "read", "读取文件：src/a.ts", 100);
    expect(tracker.logText()).toBe("● 读取文件：src/a.ts");
    tracker.onToolEnd("t1", false);
    expect(tracker.snapshot().steps[0]).toMatchObject({ toolCallId: "t1", status: "completed" });
    expect(tracker.snapshot().steps[0]?.completedAt).toBeGreaterThanOrEqual(100);
    expect(tracker.logText()).toMatch(/^✓ 读取文件：src\/a\.ts · /u);
    expect(tracker.snapshot()).toMatchObject({ childSessionId: "child-1", subagentName: "Explorer", role: "explore" });
  });

  it("marks errors and seals still-running steps on settle", () => {
    const tracker = new DelegationTracker(base);
    tracker.onToolStart("t1", "bash", "执行命令 npm test", 100);
    tracker.onToolStart("t2", "edit", "编辑文件：src/b.ts", 120);
    tracker.onToolEnd("t1", true);
    expect(tracker.snapshot().steps.find((step) => step.toolCallId === "t1")?.status).toBe("error");
    tracker.seal();
    const steps = tracker.snapshot().steps;
    expect(steps.find((step) => step.toolCallId === "t2")?.status).toBe("error");
    expect(steps.find((step) => step.toolCallId === "t2")?.completedAt).toBeDefined();
  });

  it("caps steps at 200 (placeholder included) and drops the oldest with a header", () => {
    const tracker = new DelegationTracker(base);
    for (let i = 0; i < 205; i++) tracker.onToolStart(`t${i}`, "read", `步骤 ${i}`, 1000 + i);
    const steps = tracker.snapshot().steps;
    expect(steps).toHaveLength(200);
    expect(steps[0]?.toolCallId).toBe("__dropped__");
    expect(steps[0]?.label).toContain("已省略 6 个早期步骤");
    expect(steps[1]?.toolCallId).toBe("t6");
  });

  it("keeps the placeholder label in sync as more steps are dropped", () => {
    const tracker = new DelegationTracker(base);
    for (let i = 0; i < 210; i++) tracker.onToolStart(`t${i}`, "read", `步骤 ${i}`, 1000 + i);
    const steps = tracker.snapshot().steps;
    expect(steps).toHaveLength(200);
    expect(steps[0]?.label).toContain("已省略 11 个早期步骤");
    expect(steps[1]?.toolCallId).toBe("t11");
  });

  it("truncates long labels to 120 characters", () => {
    const tracker = new DelegationTracker(base);
    tracker.onToolStart("t1", "bash", "x".repeat(300), 0);
    expect(tracker.snapshot().steps[0]?.label.length).toBeLessThanOrEqual(120);
    expect(tracker.snapshot().steps[0]?.label.endsWith("…")).toBe(true);
  });

  it("returns an empty log placeholder before any step", () => {
    const tracker = new DelegationTracker(base);
    expect(tracker.logText()).toBe("● 子代理正在启动…");
    expect(tracker.snapshot().steps).toEqual([]);
  });

  it("ignores end events for steps dropped by the cap", () => {
    const tracker = new DelegationTracker(base);
    for (let i = 0; i < 205; i++) tracker.onToolStart(`t${i}`, "read", `步骤 ${i}`, 1000 + i);
    tracker.onToolEnd("t0", false); // 已被截断丢弃，不抛错也不改动
    expect(tracker.snapshot().steps).toHaveLength(200);
  });
});
