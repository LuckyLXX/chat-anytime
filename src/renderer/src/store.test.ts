import { beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage, PermissionRequest, QuestionRequest, RuntimeCommand, RuntimeSnapshot, SessionPaneSnapshot, SessionSearchHit, ToolExecution, Todo, UsageStats } from "../../shared/protocol.js";
import { applyGalleryMarketMessage, applyThemeMarketMessage, currentPermissionRequest, currentQuestionRequest, dropPaneStates, EMPTY_GALLERY_MARKET_STATE, EMPTY_THEME_MARKET_STATE, mergeQuestionRequests, mergeRecentWorkspacesPreservingIdentity, mergeSessionsPreservingIdentity, pruneParkedPanels, resetActiveSessionBaselines, useDesktopStore } from "./store.js";

function permission(id: string, sessionId: string): PermissionRequest {
  return {
    id,
    toolName: "bash",
    summary: "运行命令",
    args: { command: "npm test" },
    risk: "command",
    principal: { kind: "root-agent", sessionId, toolCallId: `tool-${id}` }
  };
}

const emptySnapshot: RuntimeSnapshot = {
  agentId: "default",
  agentName: "默认助手",
  thinkingLevel: "medium",
  busy: false,
  status: "",
  queuedMessages: [],
  messages: [],
  executions: [],
  backgroundProcesses: [],
  sessions: [],
  recentWorkspaces: []
};

function snap(sessionId: string, workspace = `/w/${sessionId}`): RuntimeSnapshot {
  return { ...emptySnapshot, sessionId, sessionFile: `/p/${sessionId}.jsonl`, workspace };
}

describe("desktop permission queue", () => {
  beforeEach(() => {
    useDesktopStore.setState({ permissions: [], todos: [] });
  });

  it("keeps concurrent permission requests in arrival order", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "permission", request: permission("permission-1", "session-a") });
    state.handleRuntimeMessage({ type: "permission", request: permission("permission-2", "session-b") });

    expect(useDesktopStore.getState().permissions.map((request) => request.id)).toEqual([
      "permission-1",
      "permission-2"
    ]);
  });

  it("ignores duplicate permission frames", () => {
    const state = useDesktopStore.getState();
    const request = permission("permission-1", "session-a");
    state.handleRuntimeMessage({ type: "permission", request });
    state.handleRuntimeMessage({ type: "permission", request });

    expect(useDesktopStore.getState().permissions).toHaveLength(1);
  });

  it("dismisses permissions invalidated by a runtime reset", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "permission", request: permission("permission-1", "session-a") });
    state.handleRuntimeMessage({ type: "permission.dismiss", id: "permission-1" });

    expect(useDesktopStore.getState().permissions).toEqual([]);
  });

  it("restores pending permissions without reviving a request dismissed during bootstrap", async () => {
    const host = globalThis as { piDesktop?: unknown; window?: unknown };
    const originalWindow = host.window;
    const original = host.piDesktop;
    let deliver: ((message: { type: "permission.dismiss"; id: string }) => void) | undefined;
    host.window = host;
    host.piDesktop = {
      onRuntimeMessage: (listener: typeof deliver) => { deliver = listener; return () => {}; },
      bootstrap: async () => {
        deliver?.({ type: "permission.dismiss", id: "dismissed" });
        return {
          platform: "test", version: "1",
          settings: { version: 2, thinkingLevel: "medium", accessMode: "ask", providers: [], agents: [], currentAgentId: "default", appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [] } },
          permissions: [permission("dismissed", "session-a"), permission("pending", "session-a")]
        };
      }
    };
    try {
      useDesktopStore.setState({ permissions: [] });
      await useDesktopStore.getState().initialize();
      expect(useDesktopStore.getState().permissions.map((item) => item.id)).toEqual(["pending"]);
    } finally {
      host.piDesktop = original;
      host.window = originalWindow;
      useDesktopStore.setState({ permissions: [] });
    }
  });

  it("publishes the native todo list over the todos channel", () => {
    const state = useDesktopStore.getState();
    const todos: Todo[] = [
      { content: "审阅变更", status: "in_progress" },
      { content: "提交", status: "pending" }
    ];
    state.handleRuntimeMessage({ type: "todos", todos });

    expect(useDesktopStore.getState().todos).toEqual(todos);

    state.handleRuntimeMessage({ type: "todos", todos: [{ ...todos[0]!, status: "completed" }] });
    expect(useDesktopStore.getState().todos).toHaveLength(1);
    expect(useDesktopStore.getState().todos[0]?.status).toBe("completed");
  });

  it("tracks built-in provider model refresh results", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "models-refresh-error", providerId: "deepseek", message: "拉取失败" });

    expect(useDesktopStore.getState().modelRefreshStatus).toBe("error");
    expect(useDesktopStore.getState().modelRefreshError).toBe("拉取失败");
    expect(useDesktopStore.getState().modelRefreshProvider).toBe("deepseek");

    state.handleRuntimeMessage({ type: "models-refreshed", providerId: "deepseek" });
    expect(useDesktopStore.getState().modelRefreshStatus).toBe("success");
    expect(useDesktopStore.getState().modelRefreshError).toBeUndefined();
    expect(useDesktopStore.getState().modelRefreshProvider).toBe("deepseek");
  });
});

describe("hook notices", () => {
  it("stores trust-gate notices for the App toast effect", () => {
    useDesktopStore.getState().handleRuntimeMessage({ type: "hook-notice", kind: "warn", message: "项目钩子待批准" });
    expect(useDesktopStore.getState().hookNotice).toMatchObject({ kind: "warn", message: "项目钩子待批准" });
    expect(useDesktopStore.getState().hookNotice?.at).toBeGreaterThan(0);
  });
});

describe("hook run history", () => {
  beforeEach(() => {
    useDesktopStore.setState({ hookRuns: {} });
  });

  it("keeps only the three latest results under each scope/name key", () => {
    const state = useDesktopStore.getState();
    for (let index = 1; index <= 4; index++) {
      state.handleRuntimeMessage({
        type: "hook-run",
        name: "same-name",
        scope: "project",
        event: "agent_end",
        ok: true,
        detail: `project-${index}`,
        durationMs: index,
        source: index % 2 ? "trigger" : "test",
        at: index
      });
    }
    state.handleRuntimeMessage({
      type: "hook-run",
      name: "same-name",
      scope: "global",
      event: "agent_end",
      ok: false,
      detail: "global",
      durationMs: 1,
      source: "test",
      at: 5
    });

    const runs = useDesktopStore.getState().hookRuns;
    expect(runs["project/same-name"]?.map((run) => run.detail)).toEqual(["project-4", "project-3", "project-2"]);
    expect(runs["global/same-name"]?.map((run) => run.detail)).toEqual(["global"]);
  });
});

describe("split-pane parked data cache", () => {
  beforeEach(() => {
    useDesktopStore.setState({ snapshot: emptySnapshot, paneStates: {}, parkedPanels: {} });
  });

  it("焦点切换到 B 时，把旧激活格 A 的数据写入 parkedPanels[A]", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: snap("a", "/w/a") });
    state.handleRuntimeMessage({ type: "state", snapshot: snap("b", "/w/b") });
    const parked = useDesktopStore.getState().parkedPanels;
    expect(parked["a"]?.workspace).toBe("/w/a");
    expect(parked["b"]).toBeUndefined(); // 当前激活格不应留档
  });

  it("三分屏焦点依次 A→B→C 后，同时保留 A 与 B（旧单槽会丢 A）", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: snap("a") });
    state.handleRuntimeMessage({ type: "state", snapshot: snap("b") });
    state.handleRuntimeMessage({ type: "state", snapshot: snap("c") });
    const parked = useDesktopStore.getState().parkedPanels;
    expect(parked["a"]?.sessionId).toBe("a");
    expect(parked["b"]?.sessionId).toBe("b");
    expect(parked["c"]).toBeUndefined();
  });

  it("dropPaneStates 清理对应格的 parkedPanels，不影响其余格", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: snap("a") });
    state.handleRuntimeMessage({ type: "state", snapshot: snap("b") });
    state.handleRuntimeMessage({ type: "state", snapshot: snap("c") });
    dropPaneStates(["a"]);
    const parked = useDesktopStore.getState().parkedPanels;
    expect(parked["a"]).toBeUndefined();
    expect(parked["b"]?.sessionId).toBe("b");
  });

  it("pruneParkedPanels 清掉不在格子集合里的留档（单窗口切话题不积累），保留仍在格子里的", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: snap("a") });
    state.handleRuntimeMessage({ type: "state", snapshot: snap("b") });
    state.handleRuntimeMessage({ type: "state", snapshot: snap("c") });
    pruneParkedPanels(new Set(["b"]));
    let parked = useDesktopStore.getState().parkedPanels;
    expect(parked["a"]).toBeUndefined();
    expect(parked["b"]?.sessionId).toBe("b");
    expect(parked["c"]).toBeUndefined();
    // 空集合（单窗口）全部清空。
    pruneParkedPanels(new Set());
    parked = useDesktopStore.getState().parkedPanels;
    expect(Object.keys(parked)).toEqual([]);
  });
});

describe("snapshot merge execution identity", () => {
  function execution(id: string, output: string): ToolExecution {
    return { id, name: "bash", args: { command: "ls" }, status: "completed", startedAt: 1, completedAt: 2, output };
  }

  function paneState(sessionId: string, executions: ToolExecution[]): SessionPaneSnapshot {
    return { sessionId, thinkingLevel: "medium", busy: false, status: "", queuedMessages: [], messages: [], executions };
  }

  beforeEach(() => {
    useDesktopStore.setState({ snapshot: { ...emptySnapshot, sessionId: "active" }, paneStates: {}, parkedPanels: {} });
  });

  it("session.state 内容未变（含全新 args 引用）时复用旧 executions 数组引用", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "session.state", snapshot: paneState("pane-1", [execution("t1", "out")]) });
    const first = useDesktopStore.getState().paneStates["pane-1"]!;
    // 主进程每帧 spread 新数组 + IPC 克隆出新 args 对象，内容相同。
    state.handleRuntimeMessage({ type: "session.state", snapshot: paneState("pane-1", [{ ...execution("t1", "out"), args: { command: "ls" } }]) });
    const second = useDesktopStore.getState().paneStates["pane-1"]!;
    expect(second.executions).toBe(first.executions);
  });

  it("executions 完全相同的一帧不触发 store 更新（paneStates 引用不变）", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "session.state", snapshot: paneState("pane-1", [execution("t1", "out")]) });
    const panesBefore = useDesktopStore.getState().paneStates;
    state.handleRuntimeMessage({ type: "session.state", snapshot: paneState("pane-1", [{ ...execution("t1", "out"), args: { command: "ls" } }]) });
    expect(useDesktopStore.getState().paneStates).toBe(panesBefore);
  });

  it("output 或状态变化时换新引用", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "session.state", snapshot: paneState("pane-1", [execution("t1", "out-1")]) });
    const first = useDesktopStore.getState().paneStates["pane-1"]!;
    state.handleRuntimeMessage({ type: "session.state", snapshot: paneState("pane-1", [execution("t1", "out-2")]) });
    const second = useDesktopStore.getState().paneStates["pane-1"]!;
    expect(second.executions).not.toBe(first.executions);
    expect(second.executions[0]?.output).toBe("out-2");
    state.handleRuntimeMessage({ type: "session.state", snapshot: paneState("pane-1", [execution("t1", "out-2"), execution("t2", "")]) });
    const third = useDesktopStore.getState().paneStates["pane-1"]!;
    expect(third.executions).not.toBe(second.executions);
    expect(third.executions).toHaveLength(2);
  });

  it("state 通道（激活会话）同样复用未变 executions 的数组引用", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("active"), executions: [execution("t1", "out")] } });
    const first = useDesktopStore.getState().snapshot;
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("active"), executions: [{ ...execution("t1", "out"), args: { command: "ls" } }] } });
    const second = useDesktopStore.getState().snapshot;
    expect(second.executions).toBe(first.executions);
  });
});

describe("session-scoped pending panels", () => {
  function question(id: string, sessionId: string): QuestionRequest {
    return { id, sessionId, toolCallId: `tool-${id}`, questions: [{ text: "请选择", type: "single", options: ["A", "B"] }] };
  }

  it("returns only the request belonging to the active session", () => {
    const permissions = [permission("permission-a", "session-a"), permission("permission-b", "session-b")];
    const questions = [question("question-a", "session-a"), question("question-b", "session-b")];

    expect(currentPermissionRequest(permissions, "session-a")?.id).toBe("permission-a");
    expect(currentQuestionRequest(questions, "session-a")?.id).toBe("question-a");
  });

  it("hides a parked/background session's request from the current view", () => {
    const permissions = [permission("permission-a", "session-a")];
    const questions = [question("question-a", "session-a")];

    expect(currentPermissionRequest(permissions, "session-b")).toBeUndefined();
    expect(currentQuestionRequest(questions, "session-b")).toBeUndefined();
  });

  it("keeps the non-active request in the store until that session is viewed again", () => {
    const questions = [question("question-a", "session-a")];
    // 切到 session-b 时不展示，切回 session-a 时再次浮出。
    expect(currentQuestionRequest(questions, "session-b")).toBeUndefined();
    expect(currentQuestionRequest(questions, "session-a")?.id).toBe("question-a");
  });

  it("returns nothing when there is no active session", () => {
    expect(currentPermissionRequest([permission("permission-a", "session-a")], undefined)).toBeUndefined();
    expect(currentQuestionRequest([question("question-a", "session-a")], undefined)).toBeUndefined();
  });

  it("restores pending questions from bootstrap and lets live frames win by id", () => {
    const restored = question("question-a", "session-a");
    const live = question("question-a", "session-a");
    live.questions = [{ text: "运行期最新问题", type: "text", options: [] }];

    const merged = mergeQuestionRequests([restored, question("question-b", "session-b")], [live]);
    expect(merged.map((item) => item.id)).toEqual(["question-a", "question-b"]);
    expect(merged[0]!.questions[0]!.text).toBe("运行期最新问题");
  });

  it("keeps the live question array reference when bootstrap has nothing to restore", () => {
    const live = [question("question-a", "session-a")];
    expect(mergeQuestionRequests([], live)).toBe(live);
  });
});

describe("checkpoint rollback markers", () => {
  beforeEach(() => {
    useDesktopStore.setState({ rollbacks: {}, checkpointResult: undefined });
  });

  it("records per-call rollback markers from checkpoint-result and skips skipped files", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({
      type: "checkpoint-result",
      sessionId: "session-a",
      results: [
        { relativePath: "a.txt", action: "restored", toolCallIds: ["call-1", "call-2"] },
        { relativePath: "created.txt", action: "deleted", toolCallIds: ["call-3"] },
        { relativePath: "huge.txt", action: "skipped" }
      ],
      message: "已回滚"
    });
    const rollbacks = useDesktopStore.getState().rollbacks;
    // 每个调用 id + 路径独立标记（同一调用改动多文件时互不误标）。
    expect(rollbacks).toEqual({
      "session-a:call-1:a.txt": "restored",
      "session-a:call-2:a.txt": "restored",
      "session-a:call-3:created.txt": "deleted"
    });
    // skipped 不标记（按钮保持可点）。
    expect(Object.keys(rollbacks).some((key) => key.includes("huge"))).toBe(false);
    expect(useDesktopStore.getState().checkpointResult?.sessionId).toBe("session-a");
  });

  it("scopes markers by session and path so sibling files or fresh call ids are unaffected", () => {
    useDesktopStore.setState({ rollbacks: { "session-a:call-1:a.txt": "restored" } });
    useDesktopStore.getState().handleRuntimeMessage({
      type: "checkpoint-result",
      sessionId: "session-b",
      results: [{ relativePath: "a.txt", action: "restored", toolCallIds: ["call-9"] }],
      message: "已回滚"
    });
    const rollbacks = useDesktopStore.getState().rollbacks;
    expect(rollbacks["session-a:call-1:a.txt"]).toBe("restored");
    expect(rollbacks["session-a:call-1:b.txt"]).toBeUndefined();
    expect(rollbacks["session-b:call-9:a.txt"]).toBe("restored");
    // 同会话同文件的新回复（新 call id）不会命中旧标记。
    expect(rollbacks["session-a:call-2:a.txt"]).toBeUndefined();
  });
});

describe("usage stats", () => {
  it("usage-stats-result stores the payload and clears the loading flag", () => {
    useDesktopStore.setState({ usageStats: undefined, usageStatsLoading: true });
    const stats: UsageStats = {
      generatedAt: 1,
      scannedFiles: 2,
      scanMs: 5,
      total: { requests: 3, input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0, cacheHitRate: null },
      byDay: [],
      byModel: [],
      byAgent: [],
      bySession: []
    };
    useDesktopStore.getState().handleRuntimeMessage({ type: "usage-stats-result", stats });
    const state = useDesktopStore.getState();
    expect(state.usageStats).toEqual(stats);
    expect(state.usageStatsLoading).toBe(false);
  });
});

describe("session-level collaboration flags", () => {
  beforeEach(() => {
    useDesktopStore.setState({ snapshot: emptySnapshot, paneStates: {}, parkedPanels: {} });
  });

  it("整帧只有 planMode 变化时同样不被早退吐掉（同一早退比较里的邻座字段）", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: snap("a") });
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("a"), planMode: true } });
    expect(useDesktopStore.getState().snapshot.planMode).toBe(true);
  });

  it("整帧只有 computerMode 变化时不被早退吐掉（否则顶栏开关点了没反应）", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: snap("a") });
    expect(useDesktopStore.getState().snapshot.computerMode).toBeFalsy();
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("a"), computerMode: true } });
    expect(useDesktopStore.getState().snapshot.computerMode).toBe(true);
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("a"), computerMode: false } });
    expect(useDesktopStore.getState().snapshot.computerMode).toBe(false);
  });

  it("分屏格子推送的 computerMode 变化不被引用早退吞掉", () => {
    function pane(sessionId: string, computerMode: boolean): SessionPaneSnapshot {
      return { sessionId, thinkingLevel: "medium", busy: false, status: "", queuedMessages: [], messages: [], executions: [], computerMode };
    }
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "session.state", snapshot: pane("pane-c1", false) });
    expect(useDesktopStore.getState().paneStates["pane-c1"]?.computerMode).toBe(false);
    state.handleRuntimeMessage({ type: "session.state", snapshot: pane("pane-c1", true) });
    expect(useDesktopStore.getState().paneStates["pane-c1"]?.computerMode).toBe(true);
  });

  it("整帧只有 teamMode 变化时不被早退吐掉（否则顶栏团队开关点了没反应）", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: snap("team-1") });
    expect(useDesktopStore.getState().snapshot.teamMode).toBeFalsy();
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("team-1"), teamMode: true } });
    expect(useDesktopStore.getState().snapshot.teamMode).toBe(true);
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("team-1"), teamMode: false } });
    expect(useDesktopStore.getState().snapshot.teamMode).toBe(false);
  });

  it("整帧只有团队快照变化时不被早退吐掉（否则 Lead 空闲时状态条冻结）", () => {
    const team = (status: "running" | "inactive") => ({
      running: status === "running" ? 1 : 0,
      members: [{ name: "reviewer", status }]
    });
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("team-2"), team: team("running") } });
    expect(useDesktopStore.getState().snapshot.team?.running).toBe(1);
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("team-2"), team: team("inactive") } });
    expect(useDesktopStore.getState().snapshot.team?.running).toBe(0);
    expect(useDesktopStore.getState().snapshot.team?.members[0]?.status).toBe("inactive");
  });

  it("团队快照里的活动与任务内容变化不被早退吞掉（看板实时刷新）", () => {
    const team = (detail: string, taskStatus: "pending" | "in_progress") => ({
      running: 1,
      members: [{
        name: "reviewer",
        status: "running" as const,
        activity: { steps: 2, currentTool: "edit", currentDetail: detail, recent: [{ tool: "edit", detail, status: "running" as const, startedAt: 1 }] }
      }],
      tasks: [{ id: "task-1", revision: 2, subject: "渲染器", status: taskStatus, ownerName: "reviewer", blockedBy: [], writeScopes: [], ready: false, writeScopeWarnings: [] }]
    });
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("team-3"), team: team("src/a.ts", "pending") } });
    expect(useDesktopStore.getState().snapshot.team?.members[0]?.activity?.currentDetail).toBe("src/a.ts");
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("team-3"), team: team("src/b.ts", "in_progress") } });
    expect(useDesktopStore.getState().snapshot.team?.members[0]?.activity?.currentDetail).toBe("src/b.ts");
    expect(useDesktopStore.getState().snapshot.team?.tasks?.[0]?.status).toBe("in_progress");
  });

  it("编队页数据（lead / messages / lastReport）变化不被早退吞掉", () => {
    const team = (report: string, tokens: number, message: string) => ({
      running: 1,
      members: [{ name: "reviewer", status: "running" as const, lastReport: { text: report, at: 1 } }],
      lead: { model: "p/m", status: "inactive" as const, tokens, cost: 0.1, steps: 3, contextPercent: 20 },
      messages: [{ id: "m-1", sender: "reviewer", target: "lead", text: message, at: 1, kind: "report" as const }]
    });
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("team-4"), team: team("A 完成", 100, "旧回报") } });
    expect(useDesktopStore.getState().snapshot.team?.lead?.tokens).toBe(100);
    expect(useDesktopStore.getState().snapshot.team?.members[0]?.lastReport?.text).toBe("A 完成");

    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("team-4"), team: team("B 完成", 200, "新回报") } });
    expect(useDesktopStore.getState().snapshot.team?.lead?.tokens).toBe(200);
    expect(useDesktopStore.getState().snapshot.team?.members[0]?.lastReport?.text).toBe("B 完成");
    expect(useDesktopStore.getState().snapshot.team?.messages?.[0]?.text).toBe("新回报");
  });

  it("分屏格子的团队快照变化（结构化克隆后引用不同）不被引用早退吞掉", () => {
    function pane(sessionId: string, running: boolean): SessionPaneSnapshot {
      return {
        sessionId,
        thinkingLevel: "medium",
        busy: false,
        status: "",
        queuedMessages: [],
        messages: [],
        executions: [],
        team: { running: running ? 1 : 0, members: [{ name: "reviewer", status: running ? "running" : "inactive" }] }
      };
    }
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "session.state", snapshot: pane("pane-t1", true) });
    expect(useDesktopStore.getState().paneStates["pane-t1"]?.team?.running).toBe(1);
    state.handleRuntimeMessage({ type: "session.state", snapshot: pane("pane-t1", false) });
    expect(useDesktopStore.getState().paneStates["pane-t1"]?.team?.running).toBe(0);
  });

  it("整帧只有 gitBranch 变化时不被早退吐掉（否则顶栏分支徽章停在旧分支）", () => {
    const state = useDesktopStore.getState();
    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("git-1"), gitBranch: "main" } });
    expect(useDesktopStore.getState().snapshot.gitBranch).toBe("main");

    state.handleRuntimeMessage({ type: "state", snapshot: { ...snap("git-1"), gitBranch: "feature/foo" } });
    expect(useDesktopStore.getState().snapshot.gitBranch).toBe("feature/foo");

    // 切到非 git 工作区时徽章必须消失（undefined 与旧值不同也要落帧）。
    state.handleRuntimeMessage({ type: "state", snapshot: snap("git-1") });
    expect(useDesktopStore.getState().snapshot.gitBranch).toBeUndefined();
  });
});

describe("message identity merge", () => {
  it("aborted 标记变化时换新引用（否则中止提示帧被引用复用吞掉）", () => {
    const base = snap("session-a");
    const settled = { id: "m1", uuid: "u1", role: "assistant" as const, timestamp: 1, blocks: [], streaming: false };
    useDesktopStore.getState().handleRuntimeMessage({ type: "state", snapshot: { ...base, messages: [settled] } });
    const first = useDesktopStore.getState().snapshot.messages[0];
    expect(first?.aborted).toBeUndefined();

    // 同一 uuid、同一 error、仅 aborted 变化：必须换新引用，否则 memo 气泡不重渲。
    useDesktopStore.getState().handleRuntimeMessage({ type: "state", snapshot: { ...base, messages: [{ ...settled, aborted: true }] } });
    const second = useDesktopStore.getState().snapshot.messages[0];
    expect(second?.aborted).toBe(true);
    expect(second).not.toBe(first);

    // 内容完全一致的重复帧仍复用旧引用（流式高频推送的既有纪律）。
    useDesktopStore.getState().handleRuntimeMessage({ type: "state", snapshot: { ...base, messages: [{ ...settled, aborted: true }] } });
    expect(useDesktopStore.getState().snapshot.messages[0]).toBe(second);
  });
});

describe("作品清单的水合与推送", () => {
  beforeEach(() => {
    useDesktopStore.setState({ galleryApps: [] });
  });

  it("gallery.apps 推送全量替换清单（发布/删除/开机推送）", () => {
    const state = useDesktopStore.getState();
    const app = { id: "g1", title: "示例", kind: "file" as const, workspace: "D:/ws", entry: "a.html", createdAt: 1, updatedAt: 1 };
    state.handleRuntimeMessage({ type: "gallery.apps", apps: [app] });
    expect(useDesktopStore.getState().galleryApps).toHaveLength(1);
    state.handleRuntimeMessage({ type: "gallery.apps", apps: [] });
    expect(useDesktopStore.getState().galleryApps).toHaveLength(0);
  });

  it("启动推送早于订阅时，冷启动靠 bootstrap 水合（否则重启后作品墙一直空）", async () => {
    // 回归：utility 的启动推送（gallery.apps）发得比渲染端订阅早（main 先 fork
    // runtime 再建窗口）——顺序实测为 startRuntime() → createWindow()。所以只靠
    // 推送时，冷启动后清单会**一直空到下一次清单变更**（用户报的「重启后作品没了」，
    // 而磁盘上 gallery.json 完好）。这里走真实的 initialize() 水合路径。
    const app = { id: "g1", title: "Jev 潜台词读心器", kind: "server" as const, workspace: "D:/日常工作区", entry: "jev-demo", command: "node proxy.cjs", url: "http://localhost:8787", createdAt: 1, updatedAt: 2 };
    // store 在 node 环境下跑（vitest 默认 environment: node），store.initialize()
    // 直接引用 window（生产代码如此，不该为测试改），故临时把 window 指向 globalThis。
    const host = globalThis as { piDesktop?: unknown; window?: unknown };
    const originalWindow = host.window;
    const original = host.piDesktop;
    host.window = host;
    host.piDesktop = {
      onRuntimeMessage: () => () => {},
      bootstrap: async () => ({
        platform: "test",
        version: "0",
        settings: { version: 2, thinkingLevel: "medium", accessMode: "ask", providers: [], agents: [], currentAgentId: "default", appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true } },
        resources: { skills: [], commands: [], mcpServers: [], todos: [], memory: [], subagents: [], hooks: [], hooksEnabled: true, automation: [], automationRuns: [], gallery: [app], diagnostics: [] }
      })
    };
    try {
      await useDesktopStore.getState().initialize();
      expect(useDesktopStore.getState().galleryApps).toHaveLength(1);
      expect(useDesktopStore.getState().galleryApps[0]!.title).toBe("Jev 潜台词读心器");
      expect(useDesktopStore.getState().galleryApps[0]!.id).toBe("g1");
    } finally {
      host.piDesktop = original;
      host.window = originalWindow;
      useDesktopStore.setState({ galleryApps: [] });
    }
  });
});

describe("命令级失败的会话归属", () => {
  /**
   * `runtime:send` 永不 reject（main 侧 handler 同步返回 void），渲染端只能靠这条
   * 推送知道「刚才那次发送被拒了」；缺了它，会话格会留下一条假的乐观待回复
   * （用户 2026-10-09 报告）。
   */
  it("带 sessionId 的 error 推送写进 commandError（全局 toast 照旧）", () => {
    useDesktopStore.setState({ error: undefined, commandError: undefined });
    useDesktopStore.getState().handleRuntimeMessage({ type: "error", message: "该会话不在运行中（可能已被回收），请重新打开", sessionId: "session-a" });

    expect(useDesktopStore.getState().error).toBe("该会话不在运行中（可能已被回收），请重新打开");
    expect(useDesktopStore.getState().commandError).toMatchObject({ sessionId: "session-a", message: "该会话不在运行中（可能已被回收），请重新打开" });
    expect(typeof useDesktopStore.getState().commandError?.at).toBe("number");
  });

  it("不带 sessionId 的失败保留缺省（会话格一律不消费）", () => {
    useDesktopStore.setState({ error: undefined, commandError: undefined });
    useDesktopStore.getState().handleRuntimeMessage({ type: "error", message: "进程级失败" });

    expect(useDesktopStore.getState().commandError?.sessionId).toBeUndefined();
  });
});

describe("当前版本的水合", () => {
  it("bootstrap 的 version 被接住（设置弹窗左栏底部的版本标签靠它，dev 版也看得到版本）", async () => {
    const host = globalThis as { piDesktop?: unknown; window?: unknown };
    const originalWindow = host.window;
    const original = host.piDesktop;
    host.window = host;
    host.piDesktop = {
      onRuntimeMessage: () => () => {},
      bootstrap: async () => ({
        platform: "test",
        version: "1.3.1",
        settings: { version: 2, thinkingLevel: "medium", accessMode: "ask", providers: [], agents: [], currentAgentId: "default", appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true } },
        resources: { skills: [], commands: [], mcpServers: [], todos: [], memory: [], subagents: [], hooks: [], hooksEnabled: true, automation: [], automationRuns: [], gallery: [], diagnostics: [] }
      })
    };
    try {
      useDesktopStore.setState({ appVersion: "" });
      await useDesktopStore.getState().initialize();
      expect(useDesktopStore.getState().appVersion).toBe("1.3.1");
    } finally {
      host.piDesktop = original;
      host.window = originalWindow;
      useDesktopStore.setState({ appVersion: "" });
    }
  });

  it("bootstrap.questions 把渲染端重载时丢掉的提问面板恢复回来", async () => {
    const host = globalThis as { piDesktop?: unknown; window?: unknown };
    const originalWindow = host.window;
    const original = host.piDesktop;
    host.window = host;
    const pending: QuestionRequest = { id: "question-restored", sessionId: "session-a", toolCallId: "tool-1", questions: [{ text: "继续吗？", type: "single", options: ["继续", "停止"] }] };
    host.piDesktop = {
      onRuntimeMessage: () => () => {},
      bootstrap: async () => ({
        platform: "test",
        version: "1.3.1",
        settings: { version: 2, thinkingLevel: "medium", accessMode: "ask", providers: [], agents: [], currentAgentId: "default", appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true } },
        resources: { skills: [], commands: [], mcpServers: [], todos: [], memory: [], subagents: [], hooks: [], hooksEnabled: true, automation: [], automationRuns: [], gallery: [], diagnostics: [] },
        questions: [pending]
      })
    };
    try {
      useDesktopStore.setState({ questions: [] });
      await useDesktopStore.getState().initialize();
      expect(useDesktopStore.getState().questions.map((item) => item.id)).toEqual(["question-restored"]);
    } finally {
      host.piDesktop = original;
      host.window = originalWindow;
      useDesktopStore.setState({ questions: [] });
    }
  });
});

describe("authoritative settings", () => {
  it("accepts authoritative settings pushed by the main process", () => {
    const incoming = { ...useDesktopStore.getState().settings, accessMode: "full" as const };
    useDesktopStore.getState().handleRuntimeMessage({ type: "settings", settings: incoming });
    expect(useDesktopStore.getState().settings.accessMode).toBe("full");
  });
});

describe("streaming snapshot patches", () => {
  beforeEach(() => {
    useDesktopStore.setState({
      snapshot: {
        ...snap("session-patch"),
        revision: 1,
        messages: [{ id: "m1", uuid: "m1", role: "user", timestamp: 1, blocks: [{ type: "text", text: "问" }] }],
        executions: []
      }
    });
  });

  it("applies an appended streaming message and advances the revision", () => {
    useDesktopStore.getState().handleRuntimeMessage({
      type: "state.patch",
      snapshot: { sessionId: "session-patch", revision: 2, busy: true, status: "Pi 正在工作" },
      messages: { append: [{ id: "m2", uuid: "m2", role: "assistant", timestamp: 2, blocks: [{ type: "text", text: "答" }], streaming: true }] }
    });
    const state = useDesktopStore.getState().snapshot;
    expect(state.revision).toBe(2);
    expect(state.busy).toBe(true);
    expect(state.messages.map((message) => message.id)).toEqual(["m1", "m2"]);
  });

  it("drops duplicate frames instead of appending the same message twice", () => {
    const patch = {
      type: "state.patch" as const,
      snapshot: { sessionId: "session-patch", revision: 2 },
      messages: { append: [{ id: "m2", uuid: "m2", role: "assistant" as const, timestamp: 2, blocks: [] }] }
    };
    useDesktopStore.getState().handleRuntimeMessage(patch);
    useDesktopStore.getState().handleRuntimeMessage(patch);
    expect(useDesktopStore.getState().snapshot.messages).toHaveLength(2);
  });
});

describe("snapshot identity retention with agent and missing fields", () => {
  function summary(overrides: Partial<RuntimeSnapshot["sessions"][number]> = {}): RuntimeSnapshot["sessions"][number] {
    return {
      id: "session-1",
      path: "/sessions/session-1.jsonl",
      workspace: "/w/project",
      agentId: "default",
      title: "标题",
      modifiedAt: 1,
      messageCount: 1,
      ...overrides
    };
  }

  it("reuses the previous sessions array when all fields (including agentId/workspaceMissing) are unchanged", () => {
    const previous = [summary()];
    const incoming = [summary()];
    expect(mergeSessionsPreservingIdentity(previous, incoming)).toBe(previous);
  });

  it("replaces sessions when only agentId changes", () => {
    const previous = [summary()];
    const incoming = [summary({ agentId: "reviewer" })];
    expect(mergeSessionsPreservingIdentity(previous, incoming)).toBe(incoming);
  });

  it("replaces sessions when only workspaceMissing changes", () => {
    const previous = [summary()];
    const incoming = [summary({ workspaceMissing: true })];
    expect(mergeSessionsPreservingIdentity(previous, incoming)).toBe(incoming);
  });

  it("reuses recent workspaces when missing is unchanged and replaces it when missing flips", () => {
    const previous = [{ path: "/w/project", openedAt: 1 }];
    expect(mergeRecentWorkspacesPreservingIdentity(previous, [{ path: "/w/project", openedAt: 1 }])).toBe(previous);
    const incoming = [{ path: "/w/project", openedAt: 1, missing: true }];
    expect(mergeRecentWorkspacesPreservingIdentity(previous, incoming)).toBe(incoming);
  });

  it("does not early-return a state frame that only changes agentId/agentName", () => {
    useDesktopStore.setState({ snapshot: { ...snap("agent-only") } });
    const before = useDesktopStore.getState().snapshot;
    useDesktopStore.getState().handleRuntimeMessage({
      type: "state",
      snapshot: { ...snap("agent-only"), agentId: "reviewer", agentName: "审查助手" }
    });
    const after = useDesktopStore.getState().snapshot;
    expect(after).not.toBe(before);
    expect(after.agentId).toBe("reviewer");
    expect(after.agentName).toBe("审查助手");
  });

  it("does not early-return a state frame that only changes readOnlyReason", () => {
    useDesktopStore.setState({ snapshot: { ...snap("readonly") } });
    useDesktopStore.getState().handleRuntimeMessage({
      type: "state",
      snapshot: { ...snap("readonly"), readOnlyReason: "工作区目录不存在，只能查看历史" }
    });
    expect(useDesktopStore.getState().snapshot.readOnlyReason).toBe("工作区目录不存在，只能查看历史");
  });

  it("does not early-return a pane frame that only changes agentName/readOnlyReason", () => {
    function pane(overrides: Partial<SessionPaneSnapshot> = {}): SessionPaneSnapshot {
      return { sessionId: "pane-agent", agentId: "default", agentName: "默认助手", thinkingLevel: "medium", busy: false, status: "", queuedMessages: [], messages: [], executions: [], ...overrides };
    }
    useDesktopStore.setState({ snapshot: { ...emptySnapshot, sessionId: "active" }, paneStates: {}, parkedPanels: {} });
    useDesktopStore.getState().handleRuntimeMessage({ type: "session.state", snapshot: pane() });
    useDesktopStore.getState().handleRuntimeMessage({ type: "session.state", snapshot: pane({ agentName: "审查助手" }) });
    expect(useDesktopStore.getState().paneStates["pane-agent"]?.agentName).toBe("审查助手");
    useDesktopStore.getState().handleRuntimeMessage({ type: "session.state", snapshot: pane({ agentName: "审查助手", readOnlyReason: "只读" }) });
    expect(useDesktopStore.getState().paneStates["pane-agent"]?.readOnlyReason).toBe("只读");
  });

  it("replaces sessions when only the completion stamp changes", () => {
    const previous = [summary()];
    const incoming = [summary({ completedAt: 900, completedOutcome: "failed" })];
    expect(mergeSessionsPreservingIdentity(previous, incoming)).toBe(incoming);
  });

  it("does not early-return a state frame that only changes the completion stamp", () => {
    // 「已完成」分区（2026-11-13）：parked 会话回合结束时可能只有这两个字段变化，
    // 比较漏掉它们 ⇒ 整帧被早退吐掉，侧栏顶部永远看不到刚跑完的那一条。
    useDesktopStore.setState({ snapshot: { ...snap("recent"), sessions: [summary()] } });
    const before = useDesktopStore.getState().snapshot;
    useDesktopStore.getState().handleRuntimeMessage({
      type: "state",
      snapshot: { ...snap("recent"), sessions: [summary({ completedAt: 900, completedOutcome: "completed" })] }
    });
    const after = useDesktopStore.getState().snapshot;
    expect(after).not.toBe(before);
    expect(after.sessions[0]?.completedAt).toBe(900);
    expect(after.sessions[0]?.completedOutcome).toBe("completed");
  });
});

describe("会话检索结果的分流（命令面板 / 侧栏各一份）", () => {
  function hit(sessionId: string): SessionSearchHit {
    return {
      sessionId,
      path: `/p/${sessionId}.jsonl`,
      title: sessionId,
      workspace: "/w",
      agentId: "default",
      modifiedAt: 1,
      timestamp: 2,
      role: "user",
      snippet: "片段",
      score: 1
    };
  }

  beforeEach(() => {
    useDesktopStore.setState({
      sessionSearch: { requestId: "sidebar-1", query: "侧栏", loading: true, hits: [] },
      paletteSearch: { requestId: "palette-1", query: "面板", loading: true, hits: [] }
    });
  });

  it("把面板查询的结果落进 paletteSearch，侧栏那份不受影响", () => {
    useDesktopStore.getState().handleRuntimeMessage({
      type: "session.search-result", requestId: "palette-1", hits: [hit("s1")], scanned: 3, total: 3, done: true
    });
    const state = useDesktopStore.getState();
    expect(state.paletteSearch.loading).toBe(false);
    expect(state.paletteSearch.hits.map((entry) => entry.sessionId)).toEqual(["s1"]);
    expect(state.paletteSearch.scanned).toBe(3);
    expect(state.sessionSearch.loading).toBe(true);
    expect(state.sessionSearch.hits).toHaveLength(0);
  });

  it("侧栏查询的结果仍然落进 sessionSearch", () => {
    useDesktopStore.getState().handleRuntimeMessage({
      type: "session.search-result", requestId: "sidebar-1", hits: [hit("s2")], scanned: 5, total: 5, done: true
    });
    const state = useDesktopStore.getState();
    expect(state.sessionSearch.loading).toBe(false);
    expect(state.sessionSearch.hits.map((entry) => entry.sessionId)).toEqual(["s2"]);
    expect(state.paletteSearch.loading).toBe(true);
    expect(state.paletteSearch.hits).toHaveLength(0);
  });

  it("两边都不认领的过期结果被丢弃", () => {
    const before = useDesktopStore.getState();
    useDesktopStore.getState().handleRuntimeMessage({
      type: "session.search-result", requestId: "stale", hits: [hit("s3")], scanned: 1, total: 1, done: true
    });
    expect(useDesktopStore.getState()).toBe(before);
  });
});

describe("IM 通道权威配置推送（im.settings）", () => {
  /** 主进程独占 settings.im；保存/删除后推一帧权威快照，渲染端整体替换。 */
  const customChannel = {
    id: "custom-ab12cd",
    kind: "custom" as const,
    enabled: true,
    label: "内网工单",
    appId: "",
    host: "127.0.0.1" as const,
    port: 8799,
    allowFrom: ["zhangsan"],
    accessMode: "workspace" as const
  };

  beforeEach(() => {
    useDesktopStore.setState({
      settings: {
        ...useDesktopStore.getState().settings,
        im: { enabled: true, channels: [{ ...customChannel, id: "feishu-other" } as never] }
      }
    });
  });

  it("整体替换 settings.im：保存后的通道列表与总开关以主进程为准", () => {
    useDesktopStore.getState().handleRuntimeMessage({ type: "im.settings", im: { enabled: true, channels: [customChannel] } });
    expect(useDesktopStore.getState().settings.im).toEqual({ enabled: true, channels: [customChannel] });
  });

  it("缺省 im（删掉最后一条通道）时把 settings.im 清掉，列表不留已删通道", () => {
    useDesktopStore.getState().handleRuntimeMessage({ type: "im.settings" });
    expect(useDesktopStore.getState().settings.im).toBeUndefined();
    expect("im" in useDesktopStore.getState().settings).toBe(false);
  });
});

// —— 会话切换增量恢复协议（A→B→A 的 state.resume.patch / state.recover / state.recovery）——

function msg(id: string, text = id): ChatMessage {
  return { id, uuid: id, role: "assistant", timestamp: 1, blocks: [{ type: "text", text }] };
}

/** 记录渲染端发出的命令（定向恢复请求会走 window.piDesktop.send）。 */
function installSendSpy(): { sent: RuntimeCommand[]; restore: () => void } {
  const host = globalThis as { piDesktop?: unknown; window?: unknown };
  const originalWindow = host.window;
  const original = host.piDesktop;
  const sent: RuntimeCommand[] = [];
  host.window = host;
  host.piDesktop = {
    send: async (command: RuntimeCommand) => {
      sent.push(command);
    },
    onRuntimeMessage: () => () => {}
  };
  return {
    sent,
    restore: () => {
      host.piDesktop = original;
      host.window = originalWindow;
    }
  };
}

function seedActiveState(sessionId: string, revision: number, extra: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  useDesktopStore.getState().handleRuntimeMessage({ type: "state", snapshot: { ...snap(sessionId), revision, ...extra } });
  return useDesktopStore.getState().snapshot;
}

describe("active 通道的会话切换增量恢复", () => {
  beforeEach(() => {
    resetActiveSessionBaselines();
    useDesktopStore.setState({ snapshot: { ...snap("placeholder") }, paneStates: {}, parkedPanels: {} });
    useDesktopStore.getState().handleRuntimeMessage({ type: "state", snapshot: { ...snap("placeholder"), revision: 0 } });
  });

  it("A→B→A：切回帧套在**目标会话自己**的基线上，B 的历史不会混进来", () => {
    const spy = installSendSpy();
    try {
      seedActiveState("a", 1, { messages: [msg("a1")], status: "A 就绪" });
      seedActiveState("b", 2, { messages: [msg("b1")], status: "B 就绪" });
      // 全局 revision 已经跨过 B 的那一帧：5 > baseRevision(1) + 1 完全合法。
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.resume.patch",
        sessionId: "a",
        baseRevision: 1,
        snapshot: { sessionId: "a", revision: 5, status: "A 正在工作" },
        messages: { append: [msg("a2")] }
      });
      const snapshot = useDesktopStore.getState().snapshot;
      expect(snapshot.sessionId).toBe("a");
      expect(snapshot.revision).toBe(5);
      expect(snapshot.status).toBe("A 正在工作");
      expect(snapshot.messages.map((item) => item.id)).toEqual(["a1", "a2"]);
      // 焦点切换留档：旧 active（B）的完整快照留在 parkedPanels 里给分屏格子兜底。
      expect(useDesktopStore.getState().parkedPanels.b?.messages.map((item) => item.id)).toEqual(["b1"]);
      // 基线命中：不该请求任何恢复。
      expect(spy.sent).toEqual([]);
    } finally {
      spy.restore();
    }
  });

  it("令牌不精确相等（基线不符）：拒绝修补，只请求该会话的定向恢复", () => {
    const spy = installSendSpy();
    try {
      seedActiveState("a", 1, { messages: [msg("a1")] });
      seedActiveState("b", 2, { messages: [msg("b1")] });
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.resume.patch",
        sessionId: "a",
        baseRevision: 99,
        snapshot: { sessionId: "a", revision: 5 },
        messages: { append: [msg("a2")] }
      });
      // 当前画面仍是 B（不被错误差分污染），且只发了一次 state.recover。
      expect(useDesktopStore.getState().snapshot.sessionId).toBe("b");
      expect(spy.sent).toEqual([{ type: "state.recover", sessionId: "a", requestId: expect.any(String) }]);
    } finally {
      spy.restore();
    }
  });

  it("缺基线（重载后未恢复的旧会话）：请求定向恢复，绝不退化成全体 state.sync", () => {
    const spy = installSendSpy();
    try {
      seedActiveState("b", 2, { messages: [msg("b1")] });
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.resume.patch",
        sessionId: "a",
        baseRevision: 1,
        snapshot: { sessionId: "a", revision: 5 }
      });
      expect(spy.sent.map((command) => command.type)).toEqual(["state.recover"]);
      expect(useDesktopStore.getState().snapshot.sessionId).toBe("b");
    } finally {
      spy.restore();
    }
  });

  it("定向恢复成功后基线重建，下一帧 state.patch 可以继续应用", () => {
    const spy = installSendSpy();
    try {
      seedActiveState("b", 2, { messages: [msg("b1")] });
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.resume.patch",
        sessionId: "a",
        baseRevision: 1,
        snapshot: { sessionId: "a", revision: 5 }
      });
      const requestId = (spy.sent[0] as Extract<RuntimeCommand, { type: "state.recover" }>).requestId;
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.recovery",
        requestId,
        sessionId: "a",
        snapshot: { ...snap("a"), revision: 6, messages: [msg("a1")], status: "A 恢复" }
      });
      expect(useDesktopStore.getState().snapshot.sessionId).toBe("a");
      expect(useDesktopStore.getState().snapshot.status).toBe("A 恢复");
      // 恢复帧之后：同一会话的补丁按 rev+1 继续应用。
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.patch",
        snapshot: { sessionId: "a", revision: 7, busy: true },
        messages: { append: [msg("a2")] }
      });
      const snapshot = useDesktopStore.getState().snapshot;
      expect(snapshot.busy).toBe(true);
      expect(snapshot.messages.map((item) => item.id)).toEqual(["a1", "a2"]);
    } finally {
      spy.restore();
    }
  });

  it("同一会话的定向恢复按 uuid 复用旧消息对象（整条时间线不因恢复全部重渲染）", () => {
    const spy = installSendSpy();
    try {
      const first = msg("m1");
      seedActiveState("a", 1, { messages: [first] });
      // 断档 → 请求恢复（当前会话仍是 a）。
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.patch",
        snapshot: { sessionId: "a", revision: 9 },
        messages: { append: [msg("m2")] }
      });
      const requestId = (spy.sent[0] as Extract<RuntimeCommand, { type: "state.recover" }>).requestId;
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.recovery",
        requestId,
        sessionId: "a",
        // IPC 结构化克隆后每条消息都是新引用，内容与旧的一致。
        snapshot: { ...snap("a"), revision: 10, messages: [{ ...first }, msg("m2")] }
      });
      expect(useDesktopStore.getState().snapshot.messages[0]).toBe(first);
    } finally {
      spy.restore();
    }
  });

  it("过期/重复的恢复帧不能覆盖后来激活的会话", () => {
    const spy = installSendSpy();
    try {
      seedActiveState("b", 2, { messages: [msg("b1")] });
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.resume.patch",
        sessionId: "a",
        baseRevision: 1,
        snapshot: { sessionId: "a", revision: 5 }
      });
      const requestId = (spy.sent[0] as Extract<RuntimeCommand, { type: "state.recover" }>).requestId;
      // 用户又切到了 C（全量帧，清掉在途请求）。
      seedActiveState("c", 8, { messages: [msg("c1")] });
      // A 的恢复帧这时才到：requestId/目标都过期，必须丢弃。
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.recovery",
        requestId,
        sessionId: "a",
        snapshot: { ...snap("a"), revision: 9, messages: [msg("a1")] }
      });
      expect(useDesktopStore.getState().snapshot.sessionId).toBe("c");
      expect(useDesktopStore.getState().snapshot.messages.map((item) => item.id)).toEqual(["c1"]);
      // 再重复一次（同一 requestId 已认领过）同样无效。
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.recovery",
        requestId,
        sessionId: "a",
        snapshot: { ...snap("a"), revision: 10 }
      });
      expect(useDesktopStore.getState().snapshot.sessionId).toBe("c");
    } finally {
      spy.restore();
    }
  });

  it("普通 state.patch 的跨会话目标：拒绝套用并要求目标会话的定向恢复", () => {
    const spy = installSendSpy();
    try {
      seedActiveState("b", 2, { messages: [msg("b1")] });
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.patch",
        snapshot: { sessionId: "a", revision: 3, status: "A 正在工作" },
        messages: { append: [msg("a1")] }
      });
      const snapshot = useDesktopStore.getState().snapshot;
      expect(snapshot.sessionId).toBe("b");
      expect(snapshot.messages.map((item) => item.id)).toEqual(["b1"]);
      expect(spy.sent).toEqual([{ type: "state.recover", sessionId: "a", requestId: expect.any(String) }]);
    } finally {
      spy.restore();
    }
  });

  it("补丁序号断档（丢帧）改走定向恢复，不再拉全体 state.sync", () => {
    const spy = installSendSpy();
    try {
      seedActiveState("a", 1, { messages: [msg("a1")] });
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.patch",
        snapshot: { sessionId: "a", revision: 9, status: "跳号了" },
        messages: { append: [msg("a2")] }
      });
      expect(useDesktopStore.getState().snapshot.status).not.toBe("跳号了");
      expect(useDesktopStore.getState().snapshot.messages.map((item) => item.id)).toEqual(["a1"]);
      expect(spy.sent.map((command) => command.type)).toEqual(["state.recover"]);
    } finally {
      spy.restore();
    }
  });

  it("resume 帧收尾冷打开的 spinner（差量不带 sessionFile，按 sessionId 认）", () => {
    const spy = installSendSpy();
    try {
      seedActiveState("a", 1);
      seedActiveState("b", 2);
      useDesktopStore.setState({ openingSession: { path: "/p/a.jsonl", sessionId: "a", at: Date.now() } });
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.resume.patch",
        sessionId: "a",
        baseRevision: 1,
        snapshot: { sessionId: "a", revision: 6 }
      });
      expect(useDesktopStore.getState().snapshot.sessionId).toBe("a");
      // 不能等 App 的 15s 兜底：会话已经到了，spinner 必须立刻收。
      expect(useDesktopStore.getState().openingSession).toBeUndefined();
    } finally {
      spy.restore();
    }
  });

  it("state.recovery 也收尾 spinner，并复用 sessions/recentWorkspaces 引用（不白刷侧栏）", () => {
    const spy = installSendSpy();
    try {
      const sessions = [{ id: "s1", path: "/p/s1.jsonl", workspace: "/w", agentId: "default", title: "话题", modifiedAt: 1, messageCount: 1 }];
      const workspaces = [{ path: "/w", openedAt: 1 }];
      seedActiveState("a", 1, { messages: [msg("a1")], sessions, recentWorkspaces: workspaces });
      // 断档 → 请求恢复
      useDesktopStore.getState().handleRuntimeMessage({ type: "state.patch", snapshot: { sessionId: "a", revision: 8 } });
      const requestId = (spy.sent[0] as Extract<RuntimeCommand, { type: "state.recover" }>).requestId;
      useDesktopStore.setState({ openingSession: { path: "/p/a.jsonl", sessionId: "a", at: Date.now() } });
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.recovery",
        requestId,
        sessionId: "a",
        // IPC 克隆后两张列表都是新数组、内容相同。
        snapshot: { ...snap("a"), revision: 9, messages: [msg("a1")], sessions: [...sessions], recentWorkspaces: [...workspaces] }
      });
      const snapshot = useDesktopStore.getState().snapshot;
      expect(snapshot.revision).toBe(9);
      expect(snapshot.sessions).toBe(sessions);
      expect(snapshot.recentWorkspaces).toBe(workspaces);
      expect(useDesktopStore.getState().openingSession).toBeUndefined();
    } finally {
      spy.restore();
    }
  });

  it("bootstrap 的 active 快照成为基线：重载后当前会话的切回帧仍可增量应用", async () => {
    const host = globalThis as { piDesktop?: unknown; window?: unknown };
    const originalWindow = host.window;
    const original = host.piDesktop;
    host.window = host;
    host.piDesktop = {
      onRuntimeMessage: () => () => {},
      send: async () => undefined,
      bootstrap: async () => ({
        platform: "test",
        version: "1.18.0",
        settings: { version: 2, thinkingLevel: "medium", accessMode: "ask", providers: [], agents: [], currentAgentId: "default", appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true } },
        resources: { skills: [], commands: [], mcpServers: [], todos: [], memory: [], subagents: [], hooks: [], hooksEnabled: true, automation: [], automationRuns: [], gallery: [], diagnostics: [] },
        runtime: { ...snap("a"), revision: 4, messages: [msg("a1")] }
      })
    };
    try {
      resetActiveSessionBaselines();
      await useDesktopStore.getState().initialize();
      expect(useDesktopStore.getState().snapshot.sessionId).toBe("a");
      // 另一个会话全量帧之后切回 A：底座就是 bootstrap 那一帧（revision 4）。
      seedActiveState("b", 5);
      useDesktopStore.getState().handleRuntimeMessage({
        type: "state.resume.patch",
        sessionId: "a",
        baseRevision: 4,
        snapshot: { sessionId: "a", revision: 6 },
        messages: { append: [msg("a2")] }
      });
      expect(useDesktopStore.getState().snapshot.sessionId).toBe("a");
      expect(useDesktopStore.getState().snapshot.messages.map((item) => item.id)).toEqual(["a1", "a2"]);
    } finally {
      host.piDesktop = original;
      host.window = originalWindow;
      resetActiveSessionBaselines();
    }
  });
});

describe("分屏 pane 通道语义不变", () => {
  it("session.state.patch 仍按自身 revision 连号应用，且不影响 active 快照", () => {
    useDesktopStore.setState({
      snapshot: { ...snap("active"), revision: 10 },
      paneStates: { pane: { ...snap("pane"), revision: 1, messages: [msg("p1")] } }
    });
    useDesktopStore.getState().handleRuntimeMessage({
      type: "session.state.patch",
      snapshot: { sessionId: "pane", revision: 2, busy: true },
      messages: { append: [msg("p2")] }
    });
    expect(useDesktopStore.getState().paneStates.pane?.messages.map((item) => item.id)).toEqual(["p1", "p2"]);
    expect(useDesktopStore.getState().paneStates.pane?.busy).toBe(true);
    expect(useDesktopStore.getState().snapshot.sessionId).toBe("active");
    expect(useDesktopStore.getState().snapshot.revision).toBe(10);
  });
});

describe("initialize 水合", () => {
  it("订阅建立并水合完毕后不发 state.sync（基线只按会话定向恢复，绝不全体重传）", async () => {
    const host = globalThis as { piDesktop?: unknown; window?: unknown };
    const originalWindow = host.window;
    const original = host.piDesktop;
    const sent: RuntimeCommand[] = [];
    host.window = host;
    host.piDesktop = {
      onRuntimeMessage: () => () => {},
      send: async (command: RuntimeCommand) => { sent.push(command); },
      bootstrap: async () => ({
        platform: "test",
        version: "1",
        settings: { version: 2, thinkingLevel: "medium", accessMode: "ask", providers: [], agents: [], currentAgentId: "default", appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [] } }
      })
    };
    try {
      await useDesktopStore.getState().initialize();
      expect(sent.some((command) => command.type === "state.sync")).toBe(false);
    } finally {
      host.piDesktop = original;
      host.window = originalWindow;
    }
  });
});

describe("作品市场状态归约（applyGalleryMarketMessage）", () => {
  it("按 requestId 丢弃过期列表结果，并在切换市场源时重置浏览态", () => {
    const baseState = {
      galleryMarket: { ...EMPTY_GALLERY_MARKET_STATE, listLoading: true, listRequestId: "req-2" },
      galleryMarketSource: { saving: true }
    };

    expect(applyGalleryMarketMessage(baseState, {
      kind: "list",
      requestId: "req-1",
      ok: true,
      query: { sortBy: "updated_at", order: "desc", page: 1, pageSize: 20 },
      total: 1,
      works: []
    })).toEqual({});

    const next = applyGalleryMarketMessage(baseState, {
      kind: "list",
      requestId: "req-2",
      ok: true,
      query: { sortBy: "updated_at", order: "desc", page: 1, pageSize: 20 },
      total: 1,
      marketName: "团队市场",
      works: [{
        slug: "demo",
        title: "示例",
        kind: "panel",
        version: "1.0.0",
        tags: [],
        capabilities: [],
        hasCommand: false,
        downloads: 5
      }]
    });
    expect(next.galleryMarket?.listLoading).toBe(false);
    expect(next.galleryMarket?.listWorks).toHaveLength(1);
    expect(next.galleryMarket?.marketName).toBe("团队市场");

    const switched = applyGalleryMarketMessage(
      { galleryMarket: next.galleryMarket!, galleryMarketSource: { saving: true } },
      { kind: "source", requestId: "req-3", ok: true, config: { baseUrl: "http://new.local" } }
    );
    expect(switched.galleryMarketSource?.config?.baseUrl).toBe("http://new.local");
    expect(switched.galleryMarket?.listWorks).toEqual([]);
  });
});

describe("主题商店状态归约（applyThemeMarketMessage）", () => {
  it("按 requestId 丢弃过期列表结果，并在切换商店源时重置浏览态", () => {
    const baseState = {
      themeMarket: { ...EMPTY_THEME_MARKET_STATE, listLoading: true, listRequestId: "req-new" },
      themeMarketSource: { saving: true }
    };

    expect(applyThemeMarketMessage(baseState, {
      kind: "list",
      requestId: "req-old",
      ok: true,
      query: { sortBy: "updated_at", order: "desc", page: 1, pageSize: 24 },
      total: 1,
      themes: []
    })).toEqual({});

    const next = applyThemeMarketMessage(baseState, {
      kind: "list",
      requestId: "req-new",
      ok: true,
      query: { sortBy: "updated_at", order: "desc", page: 1, pageSize: 24 },
      total: 1,
      storeName: "团队主题商店",
      themes: [{ slug: "frost", name: "霜焰", version: "1.0.0", tags: [], modes: ["light", "dark"], hasWallpaper: true, assetCount: 2, downloads: 5 }]
    });
    expect(next.themeMarket?.listLoading).toBe(false);
    expect(next.themeMarket?.listThemes).toHaveLength(1);
    expect(next.themeMarket?.storeName).toBe("团队主题商店");

    const switched = applyThemeMarketMessage(
      { themeMarket: next.themeMarket!, themeMarketSource: { saving: true } },
      { kind: "source", requestId: "req-3", ok: true, config: { baseUrl: "http://new.local/themes" } }
    );
    expect(switched.themeMarketSource?.config?.baseUrl).toBe("http://new.local/themes");
    expect(switched.themeMarket?.listThemes).toEqual([]);
  });

  it("安装成功回执把新主题合入渲染端 customThemes（弹窗已关 / 请求过期也要合并），主进程已应用时同步生效主题", () => {
    const baseSettings = structuredClone(useDesktopStore.getState().settings);
    const settings = {
      ...baseSettings,
      appearance: {
        ...baseSettings.appearance,
        customCss: "old-css",
        customCssThemeId: "custom-old",
        customThemes: [{ id: "custom-old", name: "旧主题", css: ":root{}" }]
      }
    };
    const baseState = {
      settings,
      themeMarket: { ...EMPTY_THEME_MARKET_STATE, installRequestId: "req-new", installingSlug: "frost" },
      themeMarketSource: { saving: false }
    };
    const outcome = {
      themeId: "custom-new",
      name: "霜焰",
      css: ":root{--accent:#fff}",
      slug: "frost",
      version: "1.0.0",
      assetCount: 2,
      bytes: 1234,
      updatedExisting: false,
      applied: true,
      market: { slug: "frost", version: "1.0.0", marketBaseUrl: "http://m.local/themes" }
    };

    // 过期 requestId：不动浏览态，但 customThemes 与主进程已生效的主题仍要合并到渲染端设置
    const stale = applyThemeMarketMessage(baseState, { kind: "install", requestId: "req-old", ok: true, outcome });
    expect(stale.themeMarket).toBeUndefined();
    expect(stale.settings?.appearance.customThemes.map((item) => item.id)).toEqual(["custom-old", "custom-new"]);
    expect(stale.settings?.appearance.customCss).toBe(":root{--accent:#fff}");
    expect(stale.settings?.appearance.customCssThemeId).toBe("custom-new");

    // 未要求立即应用（applied=false）：只新增主题池，不动当前生效主题
    const previewOnly = applyThemeMarketMessage(baseState, { kind: "install", requestId: "req-old", ok: true, outcome: { ...outcome, applied: false } });
    expect(previewOnly.settings?.appearance.customCss).toBe("old-css");
    expect(previewOnly.settings?.appearance.customThemes).toHaveLength(2);

    // 当前请求成功：同步浏览态，重复合并不产生重复条目
    const fresh = applyThemeMarketMessage(
      { ...baseState, settings: stale.settings! },
      { kind: "install", requestId: "req-new", ok: true, outcome }
    );
    expect(fresh.themeMarket?.installingSlug).toBeUndefined();
    expect(fresh.themeMarket?.installEvent?.ok).toBe(true);
    expect(fresh.settings?.appearance.customThemes.map((item) => item.id)).toEqual(["custom-old", "custom-new"]);
  });
});

describe("automationTranscripts 有界缓存", () => {
  it("caps automationTranscripts at 16 entries and automationTranscriptErrors at 32 entries", () => {
    useDesktopStore.setState({ automationTranscripts: {}, automationTranscriptErrors: {} });
    const handle = useDesktopStore.getState().handleRuntimeMessage;
    for (let i = 1; i <= 20; i += 1) {
      handle({
        type: "automation.run.transcript-result",
        key: `run-${i}`,
        messages: [{ id: `m-${i}`, role: "assistant", timestamp: i, blocks: [{ type: "text", text: `ok ${i}` }] }]
      });
    }
    const transcripts = useDesktopStore.getState().automationTranscripts;
    expect(Object.keys(transcripts)).toHaveLength(16);
    expect(transcripts["run-1"]).toBeUndefined();
    expect(transcripts["run-4"]).toBeUndefined();
    expect(transcripts["run-5"]).toBeDefined();
    expect(transcripts["run-20"]).toBeDefined();

    for (let i = 1; i <= 36; i += 1) {
      handle({ type: "automation.run.transcript-error", key: `err-${i}`, message: `fail ${i}` });
    }
    const errors = useDesktopStore.getState().automationTranscriptErrors;
    expect(Object.keys(errors)).toHaveLength(32);
    expect(errors["err-1"]).toBeUndefined();
    expect(errors["err-4"]).toBeUndefined();
    expect(errors["err-36"]).toBe("fail 36");
  });
});
