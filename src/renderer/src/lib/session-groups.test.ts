import { describe, expect, it } from "vitest";
import type { SessionSummary, WorkspaceGroup } from "../../../shared/protocol";
import { groupSessionsByWorkspace, orderWorkspaceSessionsTree, organizeWorkspaceGroupsForSidebar, workspaceDisplayLabel } from "./session-groups";

function session(overrides: Partial<SessionSummary> & Pick<SessionSummary, "id" | "path" | "workspace" | "title">): SessionSummary {
  return {
    agentId: "default",
    modifiedAt: 1,
    messageCount: 1,
    ...overrides
  };
}

describe("session workspace groups", () => {
  it("groups sessions by workspace and keeps each group newest first", () => {
    const groups = groupSessionsByWorkspace([
      session({ id: "old", path: "old.jsonl", workspace: "C:\\Projects\\PiDesktop", title: "旧话题", modifiedAt: 10 }),
      session({ id: "new", path: "new.jsonl", workspace: "C:/Projects/PiDesktop", title: "新话题", modifiedAt: 30 }),
      session({ id: "other", path: "other.jsonl", workspace: "C:/Projects/Other", title: "另一个话题", modifiedAt: 20 })
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.workspace).toBe("C:\\Projects\\PiDesktop");
    expect(groups[0]?.sessions.map((item) => item.id)).toEqual(["new", "old"]);
  });

  it("searches both topic titles and workspace names", () => {
    expect(groupSessionsByWorkspace([
      session({ id: "one", path: "one.jsonl", workspace: "C:/Projects/PiDesktop", title: "检查渲染" }),
      session({ id: "two", path: "two.jsonl", workspace: "C:/Projects/Other", title: "其他", modifiedAt: 2 })
    ], "pidesktop").flatMap((group) => group.sessions.map((item) => item.id))).toEqual(["one"]);
  });

  it("searches resolved assistant names across agents", () => {
    const groups = groupSessionsByWorkspace([
      session({ id: "default-one", path: "a.jsonl", workspace: "C:/Projects/A", title: "检查渲染", agentId: "default" }),
      session({ id: "reviewer-one", path: "b.jsonl", workspace: "C:/Projects/A", title: "审查代码", agentId: "reviewer", modifiedAt: 2 }),
      session({ id: "reviewer-two", path: "c.jsonl", workspace: "C:/Projects/B", title: "另一件事", agentId: "reviewer", modifiedAt: 3 })
    ], "审查助手", [], undefined, { default: "默认助手", reviewer: "审查助手" });

    expect(groups).toHaveLength(2);
    expect(groups.flatMap((group) => group.sessions.map((item) => item.id)).sort()).toEqual(["reviewer-one", "reviewer-two"]);
  });

  it("ignores unknown assistant ids when searching by agent name", () => {
    const groups = groupSessionsByWorkspace([
      session({ id: "one", path: "one.jsonl", workspace: "C:/Projects/A", title: "普通话题", agentId: "ghost" })
    ], "已归档助手", [], undefined, { default: "默认助手" });
    expect(groups).toEqual([]);
  });

  it("pins sessions to the top of their group regardless of modified time", () => {
    const groups = groupSessionsByWorkspace([
      session({ id: "fresh", path: "fresh.jsonl", workspace: "C:/Projects/PiDesktop", title: "最新", modifiedAt: 30 }),
      session({ id: "starred", path: "starred.jsonl", workspace: "C:/Projects/PiDesktop", title: "置顶", modifiedAt: 5, pinned: true }),
      session({ id: "mid", path: "mid.jsonl", workspace: "C:/Projects/PiDesktop", title: "中间", modifiedAt: 20 })
    ]);

    expect(groups[0]?.sessions.map((item) => item.id)).toEqual(["starred", "fresh", "mid"]);
  });

  it("ranks a group by its newest activity, not by the pinned row on top", () => {
    // 回归网：置顶行排第一后 groups[0].sessions[0] 是那条**旧的**置顶话题，
    // 旧实现拿它当分组时间戳 → 「置顶一个老话题」会把整个工作区分组往列表
    // 下方拖（新会话所在的组反超到它上面）。组排名应看组内真正最新的活动。
    const groups = groupSessionsByWorkspace([
      session({ id: "a-pinned", path: "a/p.jsonl", workspace: "C:/Projects/A", title: "置顶的老话题", modifiedAt: 10, pinned: true }),
      session({ id: "a-new", path: "a/n.jsonl", workspace: "C:/Projects/A", title: "A 新话题", modifiedAt: 900 }),
      session({ id: "b-new", path: "b/n.jsonl", workspace: "C:/Projects/B", title: "B 新话题", modifiedAt: 500 }),
      session({ id: "c-new", path: "c/n.jsonl", workspace: "C:/Projects/C", title: "C 新话题", modifiedAt: 100 })
    ]);

    expect(groups.map((group) => group.workspace)).toEqual(["C:/Projects/A", "C:/Projects/B", "C:/Projects/C"]);
    // 组内顺序仍是置顶优先，但组的排名由 a-new（900）决定。
    expect(groups[0]?.sessions.map((item) => item.id)).toEqual(["a-pinned", "a-new"]);
  });

  it("shows every empty recent workspace, not just the active one", () => {
    const groups = groupSessionsByWorkspace([], "", [
      { path: "C:/Projects/Older", openedAt: 30 },
      { path: "C:\\Projects\\Fresh", openedAt: 40 }
    ], "c:/projects/fresh");

    expect(groups.map((group) => group.workspace)).toEqual(["C:\\Projects\\Fresh", "C:/Projects/Older"]);
    expect(groups.every((group) => group.sessions.length === 0)).toBe(true);
  });

  it("shows empty recent workspaces even when no workspace is active", () => {
    // 新建助手：全局最近工作区仍应上屏，而不是只显示当前激活的空工作区。
    const groups = groupSessionsByWorkspace([], "", [
      { path: "C:/Projects/Older", openedAt: 30 },
      { path: "C:/Projects/Fresh", openedAt: 40 }
    ]);

    expect(groups.map((group) => group.workspace)).toEqual(["C:/Projects/Fresh", "C:/Projects/Older"]);
  });

  it("ranks recent empty workspaces against session groups by recency", () => {
    const groups = groupSessionsByWorkspace(
      [session({ id: "one", path: "one.jsonl", workspace: "C:/Projects/Used", title: "标题", modifiedAt: 20 })],
      "",
      [
        { path: "C:/Projects/Used", openedAt: 10 },
        { path: "C:/Projects/Fresh", openedAt: 50 }
      ],
      "C:/Projects/Fresh"
    );

    expect(groups.map((group) => group.workspace)).toEqual(["C:/Projects/Fresh", "C:/Projects/Used"]);
  });

  it("adds an active workspace that is missing from recents", () => {
    const groups = groupSessionsByWorkspace([], "", [
      { path: "C:/Projects/Older", openedAt: 30 }
    ], "C:/Projects/Active");

    expect(groups.map((group) => group.workspace)).toEqual(["C:/Projects/Active", "C:/Projects/Older"]);
    expect(groups[0]?.sessions).toEqual([]);
  });

  it("hides a workspace removed from recents even when it still has sessions (non-destructive forget)", () => {
    const groups = groupSessionsByWorkspace(
      [session({ id: "kept", path: "kept.jsonl", workspace: "C:/Projects/Kept", title: "保留" }),
       session({ id: "forgotten", path: "forgotten.jsonl", workspace: "C:/Projects/Forgotten", title: "从列表移除但会话仍在" })],
      "",
      [{ path: "C:/Projects/Kept", openedAt: 20 }],
      "C:/Projects/Kept"
    );
    expect(groups.map((group) => group.workspace)).toEqual(["C:/Projects/Kept"]);
    expect(groups[0]?.sessions.map((item) => item.id)).toEqual(["kept"]);
  });

  it("does not duplicate a workspace already covered by a session group", () => {
    const groups = groupSessionsByWorkspace(
      [session({ id: "one", path: "one.jsonl", workspace: "C:/Projects/PiDesktop", title: "标题", modifiedAt: 20 })],
      "",
      [{ path: "C:/Projects/PiDesktop", openedAt: 50 }]
    );

    expect(groups).toHaveLength(1);
    expect(groups[0]?.sessions).toHaveLength(1);
  });

  it("filters every empty workspace by the search query", () => {
    const groups = groupSessionsByWorkspace([], "fresh", [
      { path: "C:/Projects/Other", openedAt: 20 },
      { path: "C:/Projects/Fresh", openedAt: 10 }
    ], "C:/Projects/Other");

    expect(groups.map((group) => group.workspace)).toEqual(["C:/Projects/Fresh"]);
  });

  it("carries missing from RecentWorkspace to empty and non-empty groups", () => {
    const groups = groupSessionsByWorkspace(
      [session({ id: "one", path: "one.jsonl", workspace: "C:/Projects/Gone", title: "历史", modifiedAt: 5 })],
      "",
      [{ path: "C:/Projects/Gone", openedAt: 10, missing: true }]
    );

    expect(groups[0]?.missing).toBe(true);
    const empty = groupSessionsByWorkspace([], "", [{ path: "C:/Projects/EmptyGone", openedAt: 10, missing: true }]);
    expect(empty[0]?.missing).toBe(true);
  });
});

describe("workspaceDisplayLabel", () => {
  it("returns the basename when it is unique", () => {
    expect(workspaceDisplayLabel("C:\\Projects\\PiDesktop", ["C:\\Projects\\PiDesktop", "C:\\Projects\\Other"])).toBe("PiDesktop");
  });

  it("appends parent folders when basenames collide", () => {
    const paths = ["C:\\Projects\\Alpha\\src", "D:\\Work\\Beta\\src", "C:\\Projects\\Unique"];
    expect(workspaceDisplayLabel(paths[0]!, paths)).toBe("Alpha\\src");
    expect(workspaceDisplayLabel(paths[1]!, paths)).toBe("Beta\\src");
    expect(workspaceDisplayLabel(paths[2]!, paths)).toBe("Unique");
  });

  it("keeps adding parents until the label is unique", () => {
    const paths = ["C:/root/one/shared/src", "C:/root/two/shared/src"];
    expect(workspaceDisplayLabel(paths[0]!, paths)).toBe("one/shared/src");
    expect(workspaceDisplayLabel(paths[1]!, paths)).toBe("two/shared/src");
  });

  it("falls back to a basename when allPaths is omitted", () => {
    expect(workspaceDisplayLabel("C:/Projects/PiDesktop")).toBe("PiDesktop");
  });
});

describe("orderWorkspaceSessionsTree", () => {
  it("groups child branches directly under their parent and floats the family by newest activity", () => {
    const rows = orderWorkspaceSessionsTree([
      session({ id: "other", path: "other.jsonl", workspace: "C:/P", title: "独立话题", modifiedAt: 200 }),
      session({ id: "parent", path: "parent.jsonl", workspace: "C:/P", title: "母会话", modifiedAt: 100 }),
      session({
        id: "child-1",
        path: "child-1.jsonl",
        workspace: "C:/P",
        title: "分支 1",
        modifiedAt: 300,
        fork: { parentSessionId: "parent", parentSessionPath: "parent.jsonl", mode: "after-assistant", forkedAt: 300 }
      }),
      session({
        id: "grandchild",
        path: "grandchild.jsonl",
        workspace: "C:/P",
        title: "孙分支",
        modifiedAt: 350,
        fork: { parentSessionId: "child-1", parentSessionPath: "child-1.jsonl", mode: "after-assistant", forkedAt: 350 }
      }),
      session({
        id: "great-grandchild",
        path: "ggc.jsonl",
        workspace: "C:/P",
        title: "曾孙分支",
        modifiedAt: 360,
        fork: { parentSessionId: "grandchild", parentSessionPath: "grandchild.jsonl", mode: "after-assistant", forkedAt: 360 }
      })
    ]);

    expect(rows.map((r) => [r.session.id, r.depth])).toEqual([
      ["parent", 0],
      ["child-1", 1],
      ["grandchild", 2],
      ["great-grandchild", 2],
      ["other", 0]
    ]);
  });

  it("keeps orphan branches at depth 0 and guards against cycles", () => {
    const rows = orderWorkspaceSessionsTree([
      session({
        id: "orphan",
        path: "orphan.jsonl",
        workspace: "C:/P",
        title: "孤儿分支",
        modifiedAt: 50,
        fork: { parentSessionId: "deleted-parent", parentSessionPath: "deleted.jsonl", mode: "after-assistant", forkedAt: 50 }
      }),
      session({
        id: "cyc-a",
        path: "a.jsonl",
        workspace: "C:/P",
        title: "环 A",
        modifiedAt: 40,
        fork: { parentSessionId: "cyc-b", parentSessionPath: "b.jsonl", mode: "after-assistant", forkedAt: 40 }
      }),
      session({
        id: "cyc-b",
        path: "b.jsonl",
        workspace: "C:/P",
        title: "环 B",
        modifiedAt: 30,
        fork: { parentSessionId: "cyc-a", parentSessionPath: "a.jsonl", mode: "after-assistant", forkedAt: 30 }
      })
    ]);

    expect(rows.map((r) => [r.session.id, r.depth])).toEqual([
      ["orphan", 0],
      ["cyc-a", 0],
      ["cyc-b", 0]
    ]);
  });
});

describe("organizeWorkspaceGroupsForSidebar", () => {
  it("groups member workspaces and group-home sessions under each group while keeping ungrouped workspaces separate", () => {
    const groupA: WorkspaceGroup = {
      id: "grp_a",
      name: "A 系统",
      aliases: ["交易"],
      workspaces: ["D:/sys-a/order-svc", "D:/sys-a/pay-svc"],
      homeWorkspace: "C:/agent/pidesktop-groups/grp_a/workspace",
      createdAt: 1,
      updatedAt: 1
    };
    const sessions: SessionSummary[] = [
      session({ id: "gh1", path: "gh1.jsonl", workspace: groupA.homeWorkspace!, title: "排查全链路超时", modifiedAt: 50, runStatus: "running" }),
      session({ id: "ord1", path: "ord1.jsonl", workspace: "D:/sys-a/order-svc", title: "改订单状态", modifiedAt: 40 }),
      session({ id: "solo1", path: "solo1.jsonl", workspace: "D:/solo/app", title: "独立项目", modifiedAt: 30 })
    ];
    const recents = [
      { path: "D:/sys-a/order-svc", openedAt: 40 },
      { path: "D:/solo/app", openedAt: 30 }
    ];
    const baseGroups = groupSessionsByWorkspace(sessions, "", recents);
    const layout = organizeWorkspaceGroupsForSidebar(baseGroups, [groupA], sessions, "", recents);

    expect(layout.groupedSections).toHaveLength(1);
    const sec = layout.groupedSections[0]!;
    expect(sec.group.id).toBe("grp_a");
    expect(sec.groupHomeSessions.map((s) => s.id)).toEqual(["gh1"]);
    // pay-svc 即使不在 recentWorkspaces 中，也仍保留在分组下展示
    expect(sec.memberWorkspaces.map((m) => m.workspace)).toEqual(["D:/sys-a/order-svc", "D:/sys-a/pay-svc"]);
    expect(sec.hasRunning).toBe(true);
    expect(sec.totalSessions).toBe(2);
    // 分组 homeWorkspace 和成员仓不重复出现在未分组区
    expect(layout.ungroupedWorkspaces.map((u) => u.workspace)).toEqual(["D:/solo/app"]);

    // 按分组别名搜索：整组命中，未分组项被过滤掉
    const filtered = organizeWorkspaceGroupsForSidebar(baseGroups, [groupA], sessions, "交易", recents);
    expect(filtered.groupedSections).toHaveLength(1);
    expect(filtered.groupedSections[0]!.memberWorkspaces).toHaveLength(2);
    expect(filtered.ungroupedWorkspaces).toEqual([]);
  });
});
