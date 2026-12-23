import { describe, expect, it } from "vitest";
import type { PermissionRequest, QuestionRequest, SessionPaneSnapshot, SessionSummary, TeamSnapshot } from "../../../shared/protocol";
import {
  collectTeamBlockers,
  collectUnreadSessionNotices,
  countTeamBlockersFromState,
  countUnifiedInboxAttention,
  enrichPermissionInboxItem,
  enrichQuestionInboxItem,
  matchesSourceFilter,
  sessionNoticeKey,
  teamBlockerKey
} from "./workbench-inbox";

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "s1",
    path: "/tmp/s1.jsonl",
    workspace: "D:/repo/a",
    agentId: "dev",
    title: "重构登录鉴权",
    modifiedAt: 1000,
    messageCount: 5,
    ...overrides
  };
}

const agents = new Map([["dev", "开发助手"], ["default", "默认助手"]]);

describe("workbench-inbox", () => {
  it("enrichPermissionInboxItem / enrichQuestionInboxItem 正确补齐会话元信息", () => {
    const s = session();
    const perm = {
      id: "p1",
      toolName: "bash",
      summary: "npm run migrate",
      args: { command: "npm run migrate" },
      risk: "command",
      principal: { kind: "session", sessionId: "s1" }
    } as unknown as PermissionRequest;

    const pItem = enrichPermissionInboxItem(perm, [s], agents);
    expect(pItem).toMatchObject({
      title: "npm run migrate",
      sourceName: "重构登录鉴权",
      workspace: "D:/repo/a",
      agentName: "开发助手",
      isDispatch: false,
      sessionPath: "/tmp/s1.jsonl"
    });

    const qReq: QuestionRequest = {
      id: "q1",
      sessionId: "s1",
      toolCallId: "tc1",
      questions: [{ text: "选择拆分方案", type: "single", options: ["方案 A", "方案 B"] }]
    };
    const qItem = enrichQuestionInboxItem(qReq, [s], agents);
    expect(qItem).toMatchObject({
      title: "选择拆分方案",
      sourceName: "重构登录鉴权",
      workspace: "D:/repo/a",
      agentName: "开发助手",
      sessionPath: "/tmp/s1.jsonl"
    });
  });

  it("collectTeamBlockers 跨主快照与分屏去重并尊重 dismissedKeys", () => {
    const failedMember = { name: "db-analyst", status: "failed" as const, error: "只读账号无权限", taskSubject: "慢查询排查" };
    const team: TeamSnapshot = {
      members: [failedMember, { name: "qa", status: "running" }],
      running: 1
    };
    const s = session({ id: "s-team", title: "性能排查" });
    const pane = { sessionId: "s-team", workspace: "D:/repo/a", agentId: "dev", agentName: "开发助手", team } as SessionPaneSnapshot;

    const blockers = collectTeamBlockers({
      snapshot: { sessionId: "s-team", workspace: "D:/repo/a", agentId: "dev", agentName: "开发助手", team },
      paneStates: { "s-team": pane },
      parkedPanels: {},
      sessions: [s],
      agentNames: agents,
      dismissedKeys: new Set()
    });
    expect(blockers).toHaveLength(1);
    expect(blockers[0]!.member.name).toBe("db-analyst");
    expect(countTeamBlockersFromState({
      snapshot: { sessionId: "s-team", team },
      paneStates: { "s-team": pane },
      parkedPanels: {},
      dismissedInboxKeys: []
    })).toBe(1);

    const dismissed = new Set([teamBlockerKey("s-team", failedMember)]);
    expect(collectTeamBlockers({
      snapshot: { sessionId: "s-team", agentId: "dev", agentName: "开发助手", team },
      paneStates: {},
      parkedPanels: {},
      sessions: [s],
      agentNames: agents,
      dismissedKeys: dismissed
    })).toHaveLength(0);
    expect(countTeamBlockersFromState({
      snapshot: { sessionId: "s-team", team },
      paneStates: {},
      parkedPanels: {},
      dismissedInboxKeys: [...dismissed]
    })).toBe(0);
  });

  it("collectUnreadSessionNotices 过滤自动化会话/已读/已忽略，新 completedAt 会重新浮出", () => {
    const doneSession = session({ id: "s-done", runStatus: "completed", completedAt: 2000 });
    const failedSession = session({ id: "s-fail", runStatus: "failed", completedAt: 3000 });
    const runningSession = session({ id: "s-run", runStatus: "running", completedAt: 4000 });
    const autoSession = session({
      id: "s-auto",
      runStatus: "completed",
      completedAt: 5000,
      origin: { kind: "automation", taskId: "t1", taskName: "巡检" }
    });

    const items = collectUnreadSessionNotices({
      sessions: [doneSession, failedSession, runningSession, autoSession],
      agentNames: agents,
      dismissedKeys: new Set([sessionNoticeKey(doneSession)])
    });
    expect(items.map((item) => item.session.id)).toEqual(["s-fail"]);

    const nextDone = { ...doneSession, completedAt: 9000 };
    const nextItems = collectUnreadSessionNotices({
      sessions: [nextDone, failedSession],
      agentNames: agents,
      dismissedKeys: new Set([sessionNoticeKey(doneSession)])
    });
    expect(nextItems.map((item) => item.session.id)).toEqual(["s-done", "s-fail"]);
  });

  it("matchesSourceFilter 与 countUnifiedInboxAttention 口径正确", () => {
    expect(matchesSourceFilter("permission", "decision", false)).toBe(true);
    expect(matchesSourceFilter("permission", "automation", false)).toBe(false);
    expect(matchesSourceFilter("permission", "automation", true)).toBe(true);
    expect(matchesSourceFilter("permission", "session", false)).toBe(true);
    expect(matchesSourceFilter("permission", "session", true)).toBe(false);
    expect(matchesSourceFilter("session-done", "decision")).toBe(false);
    expect(matchesSourceFilter("session-done", "session")).toBe(true);
    expect(matchesSourceFilter("run-briefing", "decision")).toBe(false);
    expect(matchesSourceFilter("run-briefing", "automation")).toBe(true);

    expect(countUnifiedInboxAttention({
      permissionCount: 2,
      questionCount: 1,
      teamBlockerCount: 1,
      automationAttentionCount: 3,
      failedSessionCount: 1
    })).toBe(8);
  });
});
