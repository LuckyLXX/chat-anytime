// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AutomationQueueState, AutomationRunRecord, AutomationTask, DesktopSettings } from "../../shared/protocol";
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
  agents: [{ id: "default", name: "默认助手", systemPrompt: "", archived: false } as DesktopSettings["agents"][number]],
  currentAgentId: "default",
  appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true },
  browser: { enabled: true },
  ssh: { enabled: true }
};

function task(overrides: Partial<AutomationTask> = {}): AutomationTask {
  return {
    id: "task-1",
    name: "每日新闻日报",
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
  options: { initialTab?: AutomationCenterTab; initialTaskId?: string; queue?: AutomationQueueState; workspacePath?: string } = {}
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

describe("AutomationCenter (Kanban Agent Workbench)", () => {
  it("renders 4-column Kanban with no chat-like top bar, opens deliverable drawer, and supports approve + reject-resume", async () => {
    useDesktopStore.setState({
      automationTranscripts: {
        "run-1": {
          live: false,
          messages: [{ id: "m1", role: "assistant", timestamp: Date.now(), blocks: [{ type: "text", text: "工作台就地回放正文" }] }]
        }
      }
    });
    render([task()], [
      run({ id: "run-1", taskName: "待验收任务", reviewState: "pending" }),
      run({ id: "run-2", taskName: "已归档任务", reviewState: "approved" })
    ], {
      initialTab: "overview",
      queue: {
        active: [],
        queued: [{ taskId: "task-2", taskName: "排队巡检", agentId: "default", agentName: "默认助手", workspace: "D:\\projects\\demo", trigger: "dispatch", enqueuedAt: Date.now(), waitingFor: "同工作区执行中" }]
      }
    });

    expect(container.querySelector('[data-pane="automation-center"]')).not.toBeNull();
    expect(container.querySelector('[data-col="queued"]')?.textContent).toContain("排队巡检");
    expect(container.querySelector('[data-col="review"]')?.textContent).toContain("待验收任务");
    expect(container.querySelector('[data-col="review"]')?.textContent).toContain("改动 1 文件");
    expect(container.querySelector('[data-col="done"]')?.textContent).toContain("已归档任务");
    expect(container.textContent).not.toContain("不绑定技能");

    // 点击待验收卡片打开右侧交付验收抽屉
    const ticket = container.querySelector<HTMLElement>('[data-run-id="run-1"]')!;
    act(() => ticket.click());
    expect(container.textContent).toContain("reports/daily.md");
    expect(sent).toContainEqual({ type: "automation.run.transcript", runId: "run-1" });

    // 打回并填写返工意见 → 发 automation.run.reject
    act(() => button('[data-action="reject-run"]').click());
    const textarea = container.querySelector<HTMLTextAreaElement>(".workbench-reject-box textarea")!;
    setTextareaValue(textarea, "把表格补全并重跑验证");
    const confirmReject = [...container.querySelectorAll<HTMLButtonElement>(".workbench-reject-actions button")].find((b) => b.textContent?.includes("确认打回续跑"))!;
    act(() => confirmReject.click());
    expect(sent).toContainEqual({ type: "automation.run.reject", runId: "run-1", feedback: "把表格补全并重跑验证" });

    // 重新点开卡片点验收通过 → 发 automation.run.review (approved)
    act(() => ticket.click());
    act(() => button('[data-action="approve-run"]').click());
    expect(sent).toContainEqual({ type: "automation.run.review", runId: "run-1", reviewState: "approved" });
  });

  it("opens dispatch modal, applies SOP preset, selects multiple workspaces, and submits batch dispatch", () => {
    render([task()], [], { initialTab: "overview", workspacePath: "D:\\projects\\demo" });
    act(() => button('[data-control="automation-dispatch"]').click());

    // 点击「代码审查与回归」SOP 模板（自动填提示词并勾团队模式）
    const presetBtn = [...container.querySelectorAll<HTMLButtonElement>(".dispatch-preset-card")].find((b) => b.textContent?.includes("代码审查与回归"))!;
    act(() => presetBtn.click());

    // 勾选第二个工作区 repo-b，触发批量派发
    const secondWs = [...container.querySelectorAll<HTMLButtonElement>(".dispatch-ws-chip")].find((b) => b.textContent?.includes("repo-b"))!;
    act(() => secondWs.click());

    const submitBtn = button('[data-action="dispatch-submit"]');
    expect(submitBtn.textContent).toContain("批量派发到 2 个工作区");
    act(() => submitBtn.click());

    expect(sent).toContainEqual({
      type: "automation.dispatch.batch",
      inputs: expect.arrayContaining([
        expect.objectContaining({ name: "代码审查与回归", workspace: "D:\\projects\\demo", teamMode: true }),
        expect.objectContaining({ name: "代码审查与回归", workspace: "D:\\projects\\repo-b", teamMode: true })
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
});
