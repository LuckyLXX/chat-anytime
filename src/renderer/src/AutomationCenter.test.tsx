// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AutomationQueueState, AutomationRunRecord, AutomationTask, DesktopSettings, PermissionRequest } from "../../shared/protocol";
import { AutomationCenter, type AutomationCenterTab } from "./AutomationCenter";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const sent: unknown[] = [];
let closed = 0;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  sent.length = 0;
  closed = 0;
  (window as unknown as { piDesktop: { send: (command: unknown) => Promise<void>; chooseWorkspace?: () => Promise<string | undefined> } }).piDesktop = {
    send: (command) => { sent.push(command); return Promise.resolve(); },
    chooseWorkspace: async () => "D:\\projects\\extra"
  };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useDesktopStore.setState({
    automation: [],
    automationRuns: [],
    automationRun: undefined,
    automationQueue: { active: [], queued: [] },
    automationTranscripts: {},
    automationTranscriptErrors: {},
    snapshot: { ...useDesktopStore.getState().snapshot, recentWorkspaces: [], sessions: [] }
  });
});

const settings: DesktopSettings = {
  version: 2,
  model: { provider: "anthropic", id: "claude-sonnet-4-6" },
  thinkingLevel: "medium",
  accessMode: "ask",
  providers: [],
  agents: [
    { id: "default", name: "默认助手", systemPrompt: "", archived: false } as DesktopSettings["agents"][number],
    { id: "dev", name: "开发助手", systemPrompt: "", archived: false } as DesktopSettings["agents"][number]
  ],
  currentAgentId: "default",
  appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true },
  browser: { enabled: true },
  ssh: { enabled: true },
  personal: {
    enabled: true,
    routes: [
      { id: "route-1", name: "核心仓库", aliases: ["core"], workspace: "D:\\projects\\repo-b", agentId: "dev", accessMode: "workspace" }
    ]
  }
};

function task(overrides: Partial<AutomationTask> = {}): AutomationTask {
  return {
    id: "task-1",
    name: "每日新闻日报",
    kind: "schedule",
    schedule: { kind: "cron", cron: "0 9 * * *" },
    prompt: "汇总今日新闻",
    agentId: "default",
    workspace: "D:\\projects\\demo",
    accessMode: "full",
    enabled: true,
    createdAt: 1_700_000_000_000,
    ...overrides
  };
}

function run(overrides: Partial<AutomationRunRecord> = {}): AutomationRunRecord {
  return {
    id: "run-1",
    taskId: "task-1",
    taskName: "每日新闻日报",
    agentId: "default",
    agentName: "默认助手",
    sessionId: "sess-1",
    startedAt: Date.now() - 60_000,
    durationMs: 12_000,
    status: "ok",
    trigger: "cron",
    workspace: "D:\\projects\\demo",
    reviewState: "pending",
    changedFiles: [{ path: "reports/daily.md", status: "added", added: 24, removed: 0 }],
    preview: "8 条要闻已生成",
    ...overrides
  };
}

function render(
  tasks: AutomationTask[],
  runs: AutomationRunRecord[] = [],
  options: {
    initialTab?: AutomationCenterTab;
    initialTaskId?: string;
    queue?: AutomationQueueState;
    workspacePath?: string;
    permissions?: PermissionRequest[];
  } = {}
): void {
  act(() => {
    useDesktopStore.setState({
      automation: tasks,
      automationRuns: runs,
      automationRun: undefined,
      automationQueue: options.queue ?? { active: [], queued: [] },
      snapshot: {
        ...useDesktopStore.getState().snapshot,
        recentWorkspaces: [
          { path: "D:\\projects\\demo", openedAt: 2 },
          { path: "D:\\projects\\repo-b", openedAt: 1 }
        ]
      }
    });
  });
  act(() => {
    root.render(
      <AutomationCenter
        models={[]}
        providers={[]}
        settings={settings}
        workspacePath={options.workspacePath ?? "D:\\projects\\demo"}
        activeAgentId="default"
        permissions={options.permissions}
        initialTab={options.initialTab}
        initialTaskId={options.initialTaskId}
        onClose={() => { closed += 1; }}
        onOpenSession={() => {}}
      />
    );
  });
}

function button(selector: string): HTMLButtonElement {
  const element = container.querySelector<HTMLButtonElement>(selector);
  if (!element) throw new Error(`button not found: ${selector}`);
  return element;
}

function setTextareaValue(element: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("AutomationCenter (Personal Agent Inbox Workbench)", () => {
  it("renders dynamic live strip, separates attention/review/latest-briefing, and supports inline approve, reject-resume, and batch clear", () => {
    useDesktopStore.setState({
      automationTranscripts: {
        "run-review": {
          live: false,
          messages: [{ id: "m1", role: "assistant", timestamp: Date.now(), blocks: [{ type: "text", text: "工作台就地回放正文" }] }]
        }
      }
    });
    const now = Date.now();
    render(
      [task({ id: "task-news", name: "AI每日新闻日报" })],
      [
        run({ id: "run-aborted", taskId: "task-d", taskName: "中止的任务", trigger: "dispatch", status: "aborted", changedFiles: undefined, error: "Request was aborted", startedAt: now - 10_000 }),
        run({ id: "run-review", taskId: "task-code", taskName: "待验收改动任务", trigger: "dispatch", startedAt: now - 20_000 }),
        run({ id: "run-news-new", taskId: "task-news", taskName: "AI每日新闻日报", trigger: "cron", changedFiles: undefined, preview: "今日 8 条新闻", startedAt: now - 30_000 }),
        run({ id: "run-news-old", taskId: "task-news", taskName: "AI每日新闻日报", trigger: "cron", changedFiles: undefined, preview: "昨日新闻", startedAt: now - 86_400_000 }),
        run({ id: "run-silent", taskId: "task-mem", taskName: "记忆整理·每日（自删自改，无需审核）", trigger: "cron", changedFiles: undefined, preview: "自检完成", startedAt: now - 40_000 })
      ],
      {
        initialTab: "overview",
        queue: {
          active: [],
          queued: [{ taskId: "task-2", taskName: "排队巡检", agentId: "default", agentName: "默认助手", workspace: "D:\\projects\\demo", trigger: "dispatch", enqueuedAt: now, waitingFor: "同工作区执行中" }]
        }
      }
    );

    expect(container.querySelector('[data-pane="automation-center"]')).not.toBeNull();
    // 顶部动态运行条展开并显示排队任务
    expect(container.querySelector('[data-section="live-strip"]')?.textContent).toContain("排队巡检");
    // 三个聚焦分组严格分流，旧日报与静默维护不污染收件箱
    expect(container.querySelector('[data-group="attention"]')?.textContent).toContain("中止的任务");
    expect(container.querySelector('[data-group="review"]')?.textContent).toContain("待验收改动任务");
    expect(container.querySelector('[data-group="review"]')?.textContent).toContain("改动 1 文件");
    expect(container.querySelector('[data-group="briefing"]')?.textContent).toContain("AI每日新闻日报");
    expect(container.querySelector('[data-run-id="run-news-old"]')).toBeNull();
    expect(container.querySelector('[data-run-id="run-silent"]')).toBeNull();

    // 选中「待验收改动任务」并在右侧常驻画布查看改动文件 + 打回续跑 + 验收通过
    const reviewTicket = container.querySelector<HTMLElement>('[data-run-id="run-review"]')!;
    act(() => reviewTicket.click());
    expect(container.textContent).toContain("reports/daily.md");
    expect(sent).toContainEqual({ type: "automation.run.transcript", runId: "run-review" });

    act(() => button('[data-action="reject-run"]').click());
    const textarea = container.querySelector<HTMLTextAreaElement>(".workbench-reject-box textarea")!;
    setTextareaValue(textarea, "把表格补全并重跑验证");
    const confirmReject = [...container.querySelectorAll<HTMLButtonElement>(".workbench-reject-actions button")].find((b) => b.textContent?.includes("确认打回续跑"))!;
    act(() => confirmReject.click());
    expect(sent).toContainEqual({ type: "automation.run.reject", runId: "run-review", feedback: "把表格补全并重跑验证" });

    act(() => reviewTicket.click());
    act(() => button('[data-action="approve-run"]').click());
    expect(sent).toContainEqual({ type: "automation.run.review", runId: "run-review", reviewState: "approved" });

    // 一键清空收件箱发批量归档命令
    act(() => button('[data-action="clear-inbox"]').click());
    expect(sent).toContainEqual({
      type: "automation.run.review.batch",
      runIds: expect.arrayContaining(["run-aborted", "run-review", "run-news-new"]),
      reviewState: "approved"
    });
  });

  it("surfaces Personal dispatch permission approvals in live strip and supports history fold-by-rule", () => {
    const now = Date.now();
    render(
      [task()],
      [
        run({ id: "h1", taskId: "task-1", taskName: "每日新闻日报", reviewState: "approved", changedFiles: undefined, startedAt: now - 10_000 }),
        run({ id: "h2", taskId: "task-1", taskName: "每日新闻日报", reviewState: "approved", changedFiles: undefined, startedAt: now - 90_000 })
      ],
      {
        initialTab: "overview",
        permissions: [
          {
            id: "perm-1",
            toolName: "bash",
            summary: "git push origin main",
            reason: "高风险命令",
            principal: {
              kind: "subagent",
              dispatch: { taskId: "t1", taskName: "发布构建", agentId: "dev", agentName: "开发助手", workspace: "D:\\projects\\repo-b" }
            }
          } as unknown as PermissionRequest
        ]
      }
    );

    const approvalCard = container.querySelector('[data-permission-id="perm-1"]');
    expect(approvalCard).not.toBeNull();
    expect(approvalCard?.textContent).toContain("开发助手");
    expect(approvalCard?.textContent).toContain("核心仓库");

    // 切到执行历史并按规则折叠
    act(() => button('[data-control="automation-history-tab"]').click());
    act(() => button('[data-action="history-group-task"]').click());
    expect(container.querySelector(".workbench-rule-fold-head")?.textContent).toContain("2 次");
  });

  it("opens dispatch modal with Personal project routes, applies SOP preset, and submits batch dispatch", () => {
    render([task()], [], { initialTab: "overview", workspacePath: "D:\\projects\\demo" });
    act(() => button('[data-control="automation-dispatch"]').click());

    // Personal 项目路由胶囊可见
    const routeChip = [...container.querySelectorAll<HTMLButtonElement>(".dispatch-ws-chip.route")].find((b) => b.textContent?.includes("核心仓库"))!;
    expect(routeChip).toBeDefined();

    // 点击「代码审查与回归」SOP 模板（自动填提示词并勾团队模式）
    const presetBtn = [...container.querySelectorAll<HTMLButtonElement>(".dispatch-preset-card")].find((b) => b.textContent?.includes("代码审查与回归"))!;
    act(() => presetBtn.click());

    // 点击 Personal 项目路由「核心仓库」自动勾选 repo-b 并切默认助手
    act(() => routeChip.click());

    const submitBtn = button('[data-action="dispatch-submit"]');
    expect(submitBtn.textContent).toContain("批量派发到 2 个工作区");
    act(() => submitBtn.click());

    expect(sent).toContainEqual({
      type: "automation.dispatch.batch",
      inputs: expect.arrayContaining([
        expect.objectContaining({ name: "代码审查与回归", workspace: "D:\\projects\\demo", teamMode: true }),
        expect.objectContaining({ name: "代码审查与回归", workspace: "D:\\projects\\repo-b", agentId: "dev", accessMode: "workspace", teamMode: true })
      ])
    });
  });

  it("renders tasks tab cleanly, switches detail, runs/toggles rules, and closes via back button", () => {
    render([task(), task({ id: "task-2", name: "项目巡检", prompt: "巡检工作区" })], [run()], { initialTab: "tasks" });
    expect(container.textContent).toContain("每日新闻日报");
    expect(container.textContent).toContain("项目巡检");
    expect(container.textContent).toContain("近 7 天运行");
    expect(container.textContent).toContain("执行参数");

    act(() => button('[data-control="automation-run"]').click());
    act(() => button('[data-control="automation-toggle"]').click());
    expect(sent).toEqual([
      { type: "automation.run", id: "task-1", agentId: "default" },
      { type: "automation.toggle", id: "task-1", enabled: false, agentId: "default" }
    ]);

    const second = [...container.querySelectorAll<HTMLButtonElement>(".automation-center-task")].find((element) => element.textContent?.includes("项目巡检"));
    if (!second) throw new Error("second task not found");
    act(() => second.click());
    expect(container.textContent).toContain("巡检工作区");

    act(() => button('[data-control="automation-center-back"]').click());
    expect(closed).toBe(1);
  });

  it("honours initialTaskId and shows empty state when no rules exist", () => {
    render([task(), task({ id: "task-2", name: "项目巡检", prompt: "巡检工作区" })], [], { initialTaskId: "task-2" });
    expect(container.textContent).toContain("巡检工作区");

    act(() => useDesktopStore.setState({ automation: [], automationRuns: [] }));
    act(() => {
      root.render(
        <AutomationCenter key="empty" models={[]} providers={[]} settings={settings} activeAgentId="default" initialTab="tasks" onClose={() => {}} onOpenSession={() => {}} />
      );
    });
    expect(container.textContent).toContain("还没有定时规则");
  });

  it("defaults to full final output with collapsible attachments, omits idle live strip, filters only-pending, and supports J/K/E/R shortcuts + undo toast", () => {
    const now = Date.now();
    useDesktopStore.setState({
      automationTranscripts: {
        "run-1": {
          live: false,
          messages: [
            { id: "u1", role: "user", timestamp: now - 5_000, blocks: [{ type: "text", text: "请实现批量执行" }] },
            { id: "a1", role: "assistant", timestamp: now - 3_000, blocks: [{ type: "tool-call", id: "tc1", name: "bash", arguments: { command: "npm test" } }] },
            { id: "a2", role: "assistant", timestamp: now - 1_000, blocks: [{ type: "text", text: "最终交付结论：全部测试与构建通过。" }] }
          ]
        }
      }
    });

    render(
      [task({ id: "task-news", name: "AI每日新闻日报" })],
      [
        run({
          id: "run-1",
          taskId: "task-code",
          taskName: "新增 SSH 批量后台执行",
          trigger: "dispatch",
          startedAt: now - 10_000,
          changedFiles: [
            { path: "src/main/ssh-batch.ts", status: "added", added: 524, removed: 0 },
            { path: "src/renderer/src/SshBatchBar.tsx", status: "modified", added: 278, removed: 12 }
          ]
        }),
        run({
          id: "run-2",
          taskId: "task-news",
          taskName: "AI每日新闻日报",
          trigger: "cron",
          changedFiles: undefined,
          preview: "今日简报摘要",
          startedAt: now - 20_000
        })
      ],
      { initialTab: "overview" }
    );

    // 空闲时不占整行 live-strip，状态信息收拢到顶栏胶囊
    expect(container.querySelector('[data-section="live-strip"]')).toBeNull();
    expect(container.querySelector(".workbench-capacity-pill")?.textContent).toContain("空闲 0/");

    // 默认在「最终输出」标签直接渲染最后一条完整助手回复，附件条默认收起
    const activeTab = container.querySelector('.workbench-drawer-tabs button[aria-selected="true"]');
    expect(activeTab?.textContent).toContain("最终输出");
    expect(container.querySelector(".workbench-mail-prose")?.textContent).toContain("最终交付结论：全部测试与构建通过。");
    const attachToggle = container.querySelector<HTMLButtonElement>(".workbench-attach-summary")!;
    expect(attachToggle.getAttribute("aria-expanded")).toBe("false");
    expect(attachToggle.textContent).toContain("工作区改动 2 个文件");

    // 展开附件条后可见完整文件路径，并可切换到独立「改动文件」标签
    act(() => attachToggle.click());
    expect(attachToggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector(".workbench-attach-body")?.textContent).toContain("src/main/ssh-batch.ts");
    act(() => button(".workbench-attach-link").click());
    expect(container.querySelector('.workbench-drawer-tabs button[aria-selected="true"]')?.textContent).toContain("改动文件");

    // 「仅待验收」开关隐藏自动简报
    const onlyPendingBtn = [...container.querySelectorAll<HTMLButtonElement>(".workbench-only-pending-btn")].find((b) => b.textContent?.includes("仅待验收"))!;
    act(() => onlyPendingBtn.click());
    expect(container.querySelector('[data-run-id="run-2"]')).toBeNull();
    expect(container.querySelector('[data-run-id="run-1"]')).not.toBeNull();
    act(() => onlyPendingBtn.click());
    expect(container.querySelector('[data-run-id="run-2"]')).not.toBeNull();

    // 快捷键 J/K 切换、R 唤起回复框、E 归档并弹撤销 toast
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "j" })); });
    expect(container.querySelector('[data-run-id="run-2"]')?.classList.contains("selected")).toBe(true);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "k" })); });
    expect(container.querySelector('[data-run-id="run-1"]')?.classList.contains("selected")).toBe(true);

    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "r" })); });
    expect(container.querySelector(".workbench-reject-box textarea")).not.toBeNull();
    act(() => button(".workbench-reject-cancel").click());
    expect(container.querySelector(".workbench-reject-box textarea")).toBeNull();

    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "e" })); });
    expect(sent).toContainEqual({ type: "automation.run.review", runId: "run-1", reviewState: "approved" });
    const undoBtn = container.querySelector<HTMLButtonElement>(".workbench-toast-undo");
    expect(undoBtn).not.toBeNull();
    act(() => undoBtn!.click());
    expect(sent).toContainEqual({ type: "automation.run.review", runId: "run-1", reviewState: "pending" });
  });
});
