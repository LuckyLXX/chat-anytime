import { describe, expect, it } from "vitest";
import type { SessionSummary, WorkspaceGroup } from "../shared/protocol.js";
import { sessionPathKey } from "./session-scope.js";
import { createEmptySessionTextIndex, type SessionTextDoc, type SessionTextIndex } from "./session-text-index.js";
import {
  buildSessionHistoryTools,
  filterVisibleHistorySessions,
  HISTORY_READ_TOTAL_MAX_CHARS,
  isSessionAccessibleForHistory
} from "./runtime-session-history-tools.js";

function makeSession(overrides: Partial<SessionSummary> & { id: string }): SessionSummary {
  return {
    path: `/sessions/${overrides.id}.jsonl`,
    title: `会话 ${overrides.id}`,
    workspace: "/ws/alpha",
    agentId: "dev",
    modifiedAt: 1_700_000_000_000,
    messageCount: 4,
    ...overrides
  };
}

function makeIndex(docsByPath: Record<string, SessionTextDoc[]>): SessionTextIndex {
  const index = createEmptySessionTextIndex();
  for (const [path, docs] of Object.entries(docsByPath)) {
    index.files[sessionPathKey(path)] = { mtimeMs: 1, size: 100, parsedBytes: 100, docs };
  }
  return index;
}

const GROUPS: WorkspaceGroup[] = [
  {
    id: "grp-pay",
    name: "支付系统",
    aliases: ["pay", "payment"],
    workspaces: ["/ws/pay-api", "/ws/pay-web"],
    homeWorkspace: "/groups/grp-pay",
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: "grp-ops",
    name: "运维平台",
    aliases: ["ops"],
    workspaces: ["/ws/ops-console"],
    homeWorkspace: "/groups/grp-ops",
    createdAt: 1,
    updatedAt: 1
  }
];

const AGENTS = [
  { id: "dev", name: "研发助手" },
  { id: "qa", name: "测试助手" },
  { id: "personal-concierge", name: "大管家" }
];

type ToolExec = (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[]; details?: Record<string, unknown> }>;

describe("runtime-session-history-tools", () => {
  const now = 1_700_100_000_000;
  const sessions: SessionSummary[] = [
    makeSession({ id: "s-self", agentId: "dev", workspace: "/ws/pay-api", title: "当前进行中会话", modifiedAt: now }),
    makeSession({ id: "s-own-other-ws", agentId: "dev", workspace: "/ws/unrelated", title: "我自己在别的工作区的历史", modifiedAt: now - 10_000 }),
    makeSession({ id: "s-same-group-other-agent", agentId: "qa", workspace: "/ws/pay-web", title: "同分组另一个工作区的测试排查", modifiedAt: now - 20_000 }),
    makeSession({ id: "s-other-group", agentId: "qa", workspace: "/ws/ops-console", title: "运维平台告警配置", modifiedAt: now - 30_000 }),
    makeSession({ id: "s-personal-main", agentId: "personal-concierge", workspace: "/personal-home", title: "私人主线日程安排", origin: { kind: "personal" }, modifiedAt: now - 5_000 }),
    makeSession({ id: "s-auto", agentId: "dev", workspace: "/ws/pay-api", title: "定时巡检任务", origin: { kind: "automation", taskId: "t1", taskName: "巡检" }, modifiedAt: now - 15_000 }),
    makeSession({ id: "s-archived", agentId: "dev", workspace: "/ws/pay-api", title: "已归档老需求", archived: true, modifiedAt: now - 60_000 })
  ];

  it("ordinary agent defaults to own cross-workspace history + current group workspaces, excluding personal & self & automation", () => {
    const res = filterVisibleHistorySessions(sessions, {
      personalMode: false,
      currentAgentId: "dev",
      currentWorkspace: "/ws/pay-api",
      currentSessionId: () => "s-self",
      listGroups: () => GROUPS,
      listAgents: () => AGENTS,
      now: () => now
    });
    expect(res.sessions.map((s) => s.id)).toEqual(["s-own-other-ws", "s-same-group-other-agent"]);
  });

  it("ordinary agent can explicitly search across another workspace group while still never seeing personal sessions", () => {
    const res = filterVisibleHistorySessions(
      sessions,
      {
        personalMode: false,
        currentAgentId: "dev",
        currentWorkspace: "/ws/pay-api",
        currentSessionId: () => "s-self",
        listGroups: () => GROUPS,
        listAgents: () => AGENTS,
        now: () => now
      },
      { group: "ops" }
    );
    expect(res.sessions.map((s) => s.id)).toEqual(["s-other-group"]);
    expect(isSessionAccessibleForHistory(sessions.find((s) => s.id === "s-personal-main")!, {
      personalMode: false,
      currentAgentId: "dev",
      currentSessionId: () => "s-self"
    })).toBe(false);
  });

  it("personal concierge has global scope across all agents, workspaces, and personal sessions", () => {
    const res = filterVisibleHistorySessions(sessions, {
      personalMode: true,
      currentAgentId: "personal-concierge",
      currentWorkspace: "/personal-home",
      currentSessionId: () => "s-personal-active",
      listGroups: () => GROUPS,
      listAgents: () => AGENTS,
      now: () => now
    });
    expect(res.sessions.map((s) => s.id)).toEqual([
      "s-self",
      "s-personal-main",
      "s-own-other-ws",
      "s-same-group-other-agent",
      "s-other-group"
    ]);

    const byAgent = filterVisibleHistorySessions(
      sessions,
      {
        personalMode: true,
        currentAgentId: "personal-concierge",
        currentWorkspace: "/personal-home",
        currentSessionId: () => "s-personal-active",
        listGroups: () => GROUPS,
        listAgents: () => AGENTS,
        now: () => now
      },
      { agent: "测试助手" }
    );
    expect(byAgent.sessions.map((s) => s.id)).toEqual(["s-same-group-other-agent", "s-other-group"]);
  });

  it("searches, lists recent sessions when query is omitted, and reads bounded context windows", async () => {
    const longBody = "这是一段很长的历史对话回复。".repeat(200);
    const index = makeIndex({
      "/sessions/s-same-group-other-agent.jsonl": [
        { timestamp: now - 25_000, role: "user", text: "之前支付回调签名验签报错怎么解决的？" },
        { timestamp: now - 24_000, role: "assistant", text: "原因是 Nginx 转发时吞掉了 X-Signature 头，必须在 proxy_set_header 显式透传。" },
        { timestamp: now - 23_000, role: "user", text: "好的，另外把长输出截断逻辑也记一下" },
        { timestamp: now - 22_000, role: "assistant", text: longBody }
      ]
    });
    const tools = buildSessionHistoryTools({
      personalMode: false,
      currentAgentId: "dev",
      currentWorkspace: "/ws/pay-api",
      currentSessionId: () => "s-self",
      listSessions: () => sessions,
      listGroups: () => GROUPS,
      listAgents: () => AGENTS,
      ensureIndexSynced: async () => index,
      enabled: () => true,
      now: () => now
    });
    const call = (name: string, params: Record<string, unknown>) =>
      (tools.find((t) => t.name === name)!.execute as unknown as ToolExec)("c1", params);

    const recent = await call("history_search", {});
    expect(recent.content[0]!.text).toContain("s-own-other-ws");
    expect(recent.content[0]!.text).toContain("s-same-group-other-agent");
    expect(recent.content[0]!.text).not.toContain("s-personal-main");

    const hit = await call("history_search", { query: "Nginx 签名" });
    expect(hit.content[0]!.text).toContain("s-same-group-other-agent");
    expect(hit.content[0]!.text).toContain("#1");

    const read = await call("history_read", { session_id: "s-same-group-other-agent", around_index: 1, window: 4 });
    expect(read.content[0]!.text).toContain("proxy_set_header");
    expect(read.content[0]!.text.length).toBeLessThanOrEqual(HISTORY_READ_TOTAL_MAX_CHARS + 200);

    await expect(call("history_read", { session_id: "s-personal-main" })).rejects.toThrow("无权读取会话");
  });

  it("short-circuits gracefully when disabled", async () => {
    const tools = buildSessionHistoryTools({
      personalMode: false,
      currentAgentId: "dev",
      currentSessionId: () => undefined,
      listSessions: () => sessions,
      listGroups: () => GROUPS,
      listAgents: () => AGENTS,
      ensureIndexSynced: async () => createEmptySessionTextIndex(),
      enabled: () => false
    });
    const res = await (tools[0]!.execute as unknown as ToolExec)("c1", { query: "任何词" });
    expect(res.content[0]!.text).toContain("已停用");
    expect(res.details?.skipped).toBe(true);
  });
});
