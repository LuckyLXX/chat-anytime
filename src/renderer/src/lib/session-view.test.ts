import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../../../shared/protocol";
import { PERSONAL_BUILTIN_AGENT_ID } from "../../../shared/personal";
import {
  archivedSessionCount,
  personalArchivedSessionCount,
  personalSessionsForView,
  selectSessionPaths,
  selectedPathsInView,
  sessionsForView,
  toggleSessionSelection
} from "./session-view";

function session(overrides: Partial<SessionSummary> & { path: string }): SessionSummary {
  return { id: overrides.path, workspace: "C:/work", agentId: "default", title: "话题", modifiedAt: 1, messageCount: 1, ...overrides };
}

const active = session({ path: "C:/pi/sessions/a.jsonl" });
const archived = session({ path: "C:/pi/sessions/b.jsonl", archived: true });
const alsoArchived = session({ path: "C:/pi/sessions/c.jsonl", archived: true });
const automation = session({ path: "C:/pi/sessions/d.jsonl", origin: { kind: "automation", taskId: "task-1", taskName: "日报" } });
const legacyAutomation = session({ path: "C:/pi/sessions/e.jsonl", title: "自动化 · 旧日报" });
const all = [active, archived, alsoArchived];

describe("session view projection", () => {
  it("splits archived and active sessions (缺省视为未归档)", () => {
    expect(sessionsForView(all, "active").map((item) => item.path)).toEqual([active.path]);
    expect(sessionsForView(all, "archived").map((item) => item.path)).toEqual([archived.path, alsoArchived.path]);
  });

  it("hides automation sessions by default and reveals them with the toggle", () => {
    expect(sessionsForView([...all, automation, legacyAutomation], "active").map((item) => item.path))
      .toEqual([active.path]);
    expect(sessionsForView([...all, automation, legacyAutomation], "active", { showAutomation: true }).map((item) => item.path))
      .toEqual([active.path, automation.path, legacyAutomation.path]);
  });

  it("counts only archived sessions", () => {
    expect(archivedSessionCount(all)).toBe(2);
    expect(archivedSessionCount([active])).toBe(0);
    expect(archivedSessionCount([])).toBe(0);
    expect(archivedSessionCount([{ ...automation, archived: true }], { showAutomation: false })).toBe(0);
    expect(archivedSessionCount([{ ...automation, archived: true }], { showAutomation: true })).toBe(1);
  });

  it("isolates personal sessions out of workbench views and projects them in dedicated personal list", () => {
    const personalOlder = session({
      path: "C:/pi/sessions/p1.jsonl",
      agentId: PERSONAL_BUILTIN_AGENT_ID,
      title: "旧的总控会话",
      modifiedAt: 100,
      origin: { kind: "personal" }
    });
    const personalPinned = session({
      path: "C:/pi/sessions/p2.jsonl",
      agentId: "custom-concierge",
      title: "置顶主线",
      modifiedAt: 50,
      pinned: true,
      origin: { kind: "personal" }
    });
    const personalNewest = session({
      path: "C:/pi/sessions/p3.jsonl",
      agentId: PERSONAL_BUILTIN_AGENT_ID,
      title: "今日日程安排",
      modifiedAt: 200
    });
    const personalArchived = session({
      path: "C:/pi/sessions/p4.jsonl",
      agentId: PERSONAL_BUILTIN_AGENT_ID,
      title: "已归档总控",
      modifiedAt: 150,
      archived: true,
      origin: { kind: "personal" }
    });
    const mixed = [active, archived, automation, personalOlder, personalPinned, personalNewest, personalArchived];

    // 工作台视图默认完全排除 Personal 会话与 Personal 归档计数
    expect(sessionsForView(mixed, "active").map((item) => item.path)).toEqual([active.path]);
    expect(archivedSessionCount(mixed)).toBe(1);

    // Personal 模式独立列表只列出 Personal 会话，置顶优先、同级按 modifiedAt 降序
    expect(personalSessionsForView(mixed, "active").map((item) => item.path))
      .toEqual([personalPinned.path, personalNewest.path, personalOlder.path]);
    expect(personalSessionsForView(mixed, "active", { query: "日程" }).map((item) => item.path))
      .toEqual([personalNewest.path]);
    expect(personalSessionsForView(mixed, "archived").map((item) => item.path))
      .toEqual([personalArchived.path]);
    expect(personalArchivedSessionCount(mixed)).toBe(1);
  });
});

describe("session selection", () => {
  it("toggles a path on and off without mutating the input", () => {
    const empty = {};
    const one = toggleSessionSelection(empty, active.path);
    expect(one).toEqual({ [active.path]: true });
    expect(empty).toEqual({});
    expect(toggleSessionSelection(one, active.path)).toEqual({});
    // 两个键各留一份（不共享同一个引用被误删）
    const two = toggleSessionSelection(one, archived.path);
    expect(Object.keys(two).sort()).toEqual([active.path, archived.path].sort());
    expect(toggleSessionSelection(two, active.path)).toEqual({ [archived.path]: true });
  });

  it("selects a whole list at once (全选)", () => {
    expect(selectSessionPaths([active.path, archived.path])).toEqual({ [active.path]: true, [archived.path]: true });
    expect(selectSessionPaths([])).toEqual({});
  });

  it("returns only selected paths that still exist in the current view", () => {
    const selected = selectSessionPaths([active.path, archived.path, "C:/pi/sessions/gone.jsonl"]);
    // 陈旧键（列表里已不存在）与另一视图的项都不进操作入参
    expect(selectedPathsInView(selected, all, "active")).toEqual([active.path]);
    expect(selectedPathsInView(selected, all, "archived")).toEqual([archived.path]);
    expect(selectedPathsInView(selected, [archived], "active")).toEqual([]);
    expect(selectedPathsInView({}, all, "archived")).toEqual([]);
    const withAutomation = selectSessionPaths([active.path, automation.path]);
    expect(selectedPathsInView(withAutomation, [active, automation], "active")).toEqual([active.path]);
    expect(selectedPathsInView(withAutomation, [active, automation], "active", { showAutomation: true }))
      .toEqual([active.path, automation.path]);
  });
});
