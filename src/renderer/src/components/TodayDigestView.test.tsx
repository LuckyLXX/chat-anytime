// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarTodo, DesktopSettings, PermissionRequest, RuntimeCommand, SessionSummary } from "../../../shared/protocol";
import { formatDateKey, shiftDateKey } from "../../../shared/calendar-todo";
import { useDesktopStore } from "../store";
import { digestGreeting } from "../lib/today-digest";
import { PersonalDigestStrip, TodayDigestView } from "./TodayDigestView";

const baseSettings: DesktopSettings = {
  workspace: "D:\\projects\\alpha",
  accessMode: "full",
  activeAgentId: "default",
  agents: [
    { id: "default", name: "总助手", description: "", systemPrompt: "", accessMode: "full" },
    { id: "dev", name: "开发助手", description: "", systemPrompt: "", accessMode: "full" }
  ],
  providers: [],
  skills: [],
  plugins: [],
  mcpServers: [],
  appearance: { theme: "dark", fontSize: 14, density: "comfortable", sidebarWidth: 260, customCss: "", themePreset: "default", blur: true } as unknown as DesktopSettings["appearance"]
} as unknown as DesktopSettings;

function resetStore(): void {
  useDesktopStore.setState({
    automation: [],
    automationRuns: [],
    automationQueue: { active: [], queued: [] },
    permissions: [],
    questions: [],
    calendarTodos: [],
    paneStates: {},
    parkedPanels: {},
    dismissedInboxKeys: [],
    settings: baseSettings,
    snapshot: {
      ...useDesktopStore.getState().snapshot,
      sessionId: "s-active",
      workspace: "D:\\projects\\alpha",
      agentId: "dev",
      agentName: "开发助手",
      team: undefined,
      sessions: [],
      recentWorkspaces: []
    }
  });
}

describe("TodayDigestView", () => {
  let container: HTMLDivElement;
  let root: Root;
  let sent: RuntimeCommand[];

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    sent = [];
    (window as unknown as { piDesktop: { send: (cmd: RuntimeCommand) => Promise<void> } }).piDesktop = {
      send: vi.fn(async (cmd: RuntimeCommand) => {
        sent.push(cmd);
      })
    };
    resetStore();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("computes Chinese greeting windows cleanly", () => {
    expect(digestGreeting(new Date(2026, 11, 23, 8, 30).getTime()).greeting).toBe("早上好");
    expect(digestGreeting(new Date(2026, 11, 23, 12, 0).getTime()).greeting).toBe("中午好");
    expect(digestGreeting(new Date(2026, 11, 23, 15, 0).getTime()).greeting).toBe("下午好");
    expect(digestGreeting(new Date(2026, 11, 23, 21, 0).getTime()).greeting).toBe("晚上好");
  });

  it("ranks decisions Top3, handles Todo completion/handoff, and summarizes active workspaces", async () => {
    const todayKey = formatDateKey(Date.now());
    const yesterdayKey = shiftDateKey(todayKey, -1);
    const tomorrowKey = shiftDateKey(todayKey, 1);
    const nextMonthKey = shiftDateKey(todayKey, 20);
    const now = Date.now();

    const sessions: SessionSummary[] = [
      { id: "s-run", path: "D:\\s\\run.jsonl", workspace: "D:\\projects\\beta", agentId: "dev", title: "修复支付重试", modifiedAt: now - 5_000, messageCount: 4, runStatus: "running" },
      { id: "s-alpha", path: "D:\\s\\alpha.jsonl", workspace: "D:\\projects\\alpha", agentId: "dev", title: "重构登录态", modifiedAt: now - 1_000, messageCount: 8 },
      { id: "s-auto", path: "D:\\s\\auto.jsonl", workspace: "D:\\projects\\auto", agentId: "dev", title: "定时巡检会话", modifiedAt: now - 100, messageCount: 2, origin: { kind: "automation", taskId: "t1", taskName: "巡检" } },
      { id: "s-personal", path: "D:\\s\\personal.jsonl", workspace: "D:\\projects\\personal", agentId: "personal", title: "总控主线", modifiedAt: now - 50, messageCount: 10, origin: { kind: "personal" } }
    ];

    const todos: CalendarTodo[] = [
      { id: "td-overdue", title: "补齐回滚文档", dueDate: yesterdayKey, priority: "medium", status: "todo", source: "manual", createdAt: 1, updatedAt: 1 },
      { id: "td-today", title: "评审鉴权 PR", dueDate: todayKey, dueTime: "14:00", priority: "high", status: "todo", workspace: "D:\\projects\\alpha", source: "ai", createdAt: 2, updatedAt: 2 },
      { id: "td-tomorrow", title: "整理发版清单", dueDate: tomorrowKey, priority: "low", status: "todo", source: "manual", createdAt: 3, updatedAt: 3 },
      { id: "td-far", title: "下月压测", dueDate: nextMonthKey, priority: "high", status: "todo", source: "manual", createdAt: 4, updatedAt: 4 },
      { id: "td-backlog", title: "清理旧分支", priority: "low", status: "todo", source: "manual", createdAt: 5, updatedAt: 5 }
    ];

    useDesktopStore.setState({
      permissions: [
        {
          id: "perm-1",
          toolName: "bash",
          summary: "npm run migrate",
          args: { command: "npm run migrate" },
          risk: "command",
          principal: { kind: "session", sessionId: "s-alpha" }
        } as unknown as PermissionRequest
      ],
      questions: [
        {
          id: "q-1",
          sessionId: "s-alpha",
          toolCallId: "tc-1",
          questions: [{ text: "选择哪种缓存策略？", type: "single", options: ["LRU", "TTL"] }]
        }
      ],
      calendarTodos: todos,
      snapshot: {
        ...useDesktopStore.getState().snapshot,
        sessionId: "s-alpha",
        team: {
          running: 0,
          members: [{ name: "worker-1", status: "failed", taskSubject: "构建产物检查", error: "缺少环境变量" }]
        },
        sessions,
        recentWorkspaces: [
          { path: "D:\\projects\\alpha", openedAt: now - 10_000 },
          { path: "D:\\projects\\beta", openedAt: now - 20_000 }
        ]
      },
      automationRuns: [
        {
          id: "run-review-1",
          taskId: "t-r",
          taskName: "晨间代码扫描",
          agentId: "dev",
          agentName: "开发助手",
          workspace: "D:\\projects\\alpha",
          trigger: "cron",
          status: "ok",
          reviewState: "pending",
          startedAt: now - 3_000,
          durationMs: 1200,
          changedFiles: [{ path: "src/index.ts", status: "modified" }]
        }
      ] as never[]
    });

    const onOpenInbox = vi.fn();
    const onOpenCalendar = vi.fn();
    const onHandoffTodo = vi.fn();
    const onOpenWorkspace = vi.fn();

    act(() => {
      root.render(
        <TodayDigestView
          variant="personal"
          onOpenInbox={onOpenInbox}
          onOpenCalendar={onOpenCalendar}
          onHandoffTodo={onHandoffTodo}
          onOpenWorkspace={onOpenWorkspace}
        />
      );
    });

    // Top 3 决策顺序：权限审批 -> 提问 -> 团队卡点（第 4 条待验收不占 Top 3，总数为 4）
    const decisionRows = [...container.querySelectorAll<HTMLButtonElement>('[data-section="digest-decisions"] .today-digest-row')];
    expect(decisionRows).toHaveLength(3);
    expect(decisionRows[0]?.dataset.decisionKind).toBe("permission");
    expect(decisionRows[1]?.dataset.decisionKind).toBe("question");
    expect(decisionRows[2]?.dataset.decisionKind).toBe("team-blocker");
    expect(container.querySelector('[data-section="digest-decisions"] .today-digest-count')?.textContent).toBe("4");

    act(() => decisionRows[0]!.click());
    expect(onOpenInbox).toHaveBeenCalledWith({ kind: "permission", id: "perm-1" });

    // Todo：逾期、今日（AI建）、明天共 3 条展示；远期与未排期不挤进列表
    const todoRows = [...container.querySelectorAll<HTMLElement>('[data-section="digest-todos"] .today-digest-todo-row')];
    expect(todoRows.map((el) => el.dataset.todoId)).toEqual(["td-overdue", "td-today", "td-tomorrow"]);
    expect(container.textContent).toContain("未排期 1");
    expect(container.textContent).toContain("逾期");
    expect(container.textContent).toContain("AI建");

    await act(async () => {
      todoRows[1]!.querySelector<HTMLButtonElement>(".today-digest-check")!.click();
      await Promise.resolve();
    });
    expect(sent).toContainEqual({ type: "calendar.todo.update", id: "td-today", patch: { status: "done" } });

    act(() => todoRows[1]!.querySelector<HTMLButtonElement>(".today-digest-handoff")!.click());
    expect(onHandoffTodo).toHaveBeenCalledWith(expect.objectContaining({ id: "td-today" }));

    act(() => container.querySelector<HTMLButtonElement>('[data-section="digest-todos"] .today-digest-link')!.click());
    expect(onOpenCalendar).toHaveBeenCalledTimes(1);

    // 活跃工作区：运行中的 beta 排第一，自动化与总控主线被排除
    const wsCards = [...container.querySelectorAll<HTMLButtonElement>(".today-digest-ws-card")];
    expect(wsCards).toHaveLength(2);
    expect(wsCards[0]?.textContent).toContain("beta");
    expect(wsCards[0]?.textContent).toContain("运行中");
    expect(wsCards[1]?.textContent).toContain("alpha");
    expect(container.querySelector('[data-section="digest-workspaces"]')?.textContent).not.toContain("总控主线");
    expect(container.querySelector('[data-section="digest-workspaces"]')?.textContent).not.toContain("定时巡检会话");

    act(() => wsCards[1]!.click());
    expect(onOpenWorkspace).toHaveBeenCalledWith("D:\\projects\\alpha", expect.objectContaining({ id: "s-alpha" }));
  });

  it("shows clean zero states when nothing is pending", () => {
    const onOpenInbox = vi.fn();
    const onOpenCalendar = vi.fn();
    const onOpenWorkspace = vi.fn();

    act(() => {
      root.render(
        <TodayDigestView
          variant="workbench"
          onOpenInbox={onOpenInbox}
          onOpenCalendar={onOpenCalendar}
          onOpenWorkspace={onOpenWorkspace}
        />
      );
    });

    expect(container.textContent).toContain("今日无阻塞事项，可以安心推进。");
    expect(container.textContent).toContain("所有待拍板事项已清空");
    expect(container.textContent).toContain("未来 7 天暂无待办");
    expect(container.textContent).toContain("暂无最近活跃的工作区");
  });

  it("PersonalDigestStrip hides when clear and collapses/expands live decisions and due todos", () => {
    const onOpenInbox = vi.fn();
    const onOpenCalendar = vi.fn();
    const onOpenToday = vi.fn();

    act(() => {
      root.render(
        <PersonalDigestStrip
          onOpenInbox={onOpenInbox}
          onOpenCalendar={onOpenCalendar}
          onOpenToday={onOpenToday}
        />
      );
    });
    expect(container.querySelector(".personal-digest-strip")).toBeNull();

    const todayKey = formatDateKey(Date.now());
    act(() => {
      useDesktopStore.setState({
        permissions: [
          {
            id: "perm-strip-1",
            toolName: "bash",
            summary: "npm run release",
            args: { command: "npm run release" },
            risk: "command",
            principal: { kind: "session", sessionId: "s-alpha" }
          } as unknown as PermissionRequest
        ],
        calendarTodos: [
          { id: "td-strip-1", title: "发版前核对", dueDate: todayKey, dueTime: "15:00", priority: "high", status: "todo", source: "manual", createdAt: 1, updatedAt: 1 }
        ]
      });
    });

    act(() => {
      root.render(
        <PersonalDigestStrip
          onOpenInbox={onOpenInbox}
          onOpenCalendar={onOpenCalendar}
          onOpenToday={onOpenToday}
        />
      );
    });
    expect(container.querySelector(".personal-digest-strip")).not.toBeNull();
    expect(container.textContent).toContain("需拍板 1");
    expect(container.textContent).toContain("今日待办 1");
    // 默认折叠，不展示明细列表
    expect(container.querySelector(".personal-digest-strip-body")).toBeNull();

    act(() => {
      container.querySelector<HTMLButtonElement>(".personal-digest-strip-toggle")!.click();
    });
    const items = [...container.querySelectorAll<HTMLButtonElement>(".personal-digest-strip-item")];
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("npm run release");
    expect(items[1]?.textContent).toContain("发版前核对");

    act(() => items[0]!.click());
    expect(onOpenInbox).toHaveBeenCalledWith({ kind: "permission", id: "perm-strip-1" });

    act(() => items[1]!.click());
    expect(onOpenCalendar).toHaveBeenCalledTimes(1);
  });
});
