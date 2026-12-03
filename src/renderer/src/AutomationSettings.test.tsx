// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AutomationTask, DesktopSettings, RecentWorkspace, SessionSummary } from "../../shared/protocol";
import { AutomationForm, AutomationSettings } from "./AutomationSettings";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useDesktopStore.setState({
    automation: [],
    automationRuns: [],
    automationConfig: { maxConcurrent: 2, defaultTimeoutMinutes: 30 },
    automationQueue: { active: [], queued: [] },
    snapshot: { ...useDesktopStore.getState().snapshot, sessions: [], recentWorkspaces: [] }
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
    accessMode: "full",
    enabled: true,
    createdAt: 1_700_000_000_000,
    ...overrides
  };
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function selectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  act(() => {
    setter.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  act(() => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function session(id: string, agentId: string, title: string): SessionSummary {
  return {
    id,
    path: `/sessions/${id}.jsonl`,
    workspace: "D:\\projects\\A",
    agentId,
    title,
    modifiedAt: 1,
    messageCount: 1
  };
}

function workspaceSelect(): HTMLSelectElement {
  const select = container.querySelector<HTMLSelectElement>('[data-control="automation-workspace"]');
  if (!select) throw new Error("workspace select not found");
  return select;
}

describe("AutomationSettings global policy tab", () => {
  it("renders theme pane hook, workbench CTA, and saves concurrency/timeout config", () => {
    const sent: unknown[] = [];
    let openedWorkbench = 0;
    (window as unknown as { piDesktop: { send: (command: unknown) => Promise<void> } }).piDesktop = {
      send: (command) => { sent.push(command); return Promise.resolve(); }
    };
    useDesktopStore.setState({
      automation: [task()],
      automationConfig: { maxConcurrent: 2, defaultTimeoutMinutes: 30 }
    });
    act(() => {
      root.render(
        <AutomationSettings
          models={[]}
          providers={[]}
          settings={settings}
          workspaceConfigured
          onCreateInSession={() => {}}
          onOpenWorkbench={() => { openedWorkbench += 1; }}
        />
      );
    });

    expect(container.querySelector('[data-pane="automation-settings"]')).not.toBeNull();
    const openBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("打开任务工作台"))!;
    click(openBtn);
    expect(openedWorkbench).toBe(1);

    const threeBtn = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent?.includes("3 路"))!;
    click(threeBtn);
    const timeoutSelect = container.querySelector<HTMLSelectElement>('select[aria-label="默认单次运行超时"]')!;
    selectValue(timeoutSelect, "60");

    expect(sent).toEqual([
      { type: "automation.config.save", config: { maxConcurrent: 3 } },
      { type: "automation.config.save", config: { defaultTimeoutMinutes: 60 } }
    ]);
  });
});

describe("AutomationForm workspace, session binding and workbench fields", () => {
  function renderForm(
    initial: AutomationTask | null,
    options: { workspacePath?: string; activeAgentId?: string; recentWorkspaces?: RecentWorkspace[]; onSubmit?: (t: AutomationTask) => void } = {}
  ): void {
    useDesktopStore.setState({
      snapshot: { ...useDesktopStore.getState().snapshot, recentWorkspaces: options.recentWorkspaces ?? [] }
    });
    act(() => {
      root.render(
        <AutomationForm
          initial={initial}
          models={[]}
          providers={[]}
          settings={settings}
          workspacePath={options.workspacePath}
          activeAgentId={options.activeAgentId ?? "default"}
          onCancel={() => {}}
          onSubmit={options.onSubmit ?? (() => {})}
        />
      );
    });
  }

  it("clears workspaceIssue after the user reselects a workspace and submits", () => {
    const submitted: AutomationTask[] = [];
    renderForm(task({ workspaceIssue: "工作区目录不存在", enabled: false }), {
      workspacePath: "D:\\projects\\A",
      onSubmit: (t) => submitted.push(t)
    });
    const select = workspaceSelect();
    expect(select.value).toBe("");
    selectValue(select, "D:\\projects\\A");
    click(container.querySelector<HTMLButtonElement>(".automation-dialog > footer .primary-button")!);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.workspace).toBe("D:\\projects\\A");
    expect(submitted[0]!.workspaceIssue).toBeUndefined();
  });

  it("filters session choices to the task owner so another agent's session is not bound silently", () => {
    useDesktopStore.setState({ snapshot: { ...useDesktopStore.getState().snapshot, sessions: [session("sess-a", "agent-a", "A 的会话"), session("sess-b", "agent-b", "B 的会话")] } });
    renderForm(task({ agentId: "agent-a" }), { workspacePath: "D:\\projects\\A", activeAgentId: "agent-a" });
    const targetLabel = [...container.querySelectorAll("label")].find((label) => label.textContent?.startsWith("执行位置"))!;
    selectValue(targetLabel.querySelector("select")!, "session");
    const sessionLabel = [...container.querySelectorAll("label")].find((label) => label.textContent?.startsWith("关联会话"))!;
    const titles = [...sessionLabel.querySelectorAll("option")].map((option) => option.textContent);
    expect(titles).toContain("A 的会话");
    expect(titles).not.toContain("B 的会话");
    // 关联会话投递沿用原会话的模型与权限，表单不再展示无效的「访问权限」和「覆盖模型」控件。
    expect([...container.querySelectorAll("label")].some((label) => label.textContent?.startsWith("访问权限"))).toBe(false);
    const advToggle = container.querySelector<HTMLButtonElement>(".automation-advanced-toggle");
    if (advToggle) {
      click(advToggle);
      expect([...container.querySelectorAll("label")].some((label) => label.textContent?.startsWith("覆盖模型"))).toBe(false);
    }
  });

  it("lists current, recent and session workspaces, browses new folders, and submits teamMode/daily/timeout/retries", async () => {
    const submitted: AutomationTask[] = [];
    (window as unknown as { piDesktop: Record<string, unknown> }).piDesktop = {
      chooseWorkspace: async () => "F:\\brand-new"
    };
    useDesktopStore.setState({ snapshot: { ...useDesktopStore.getState().snapshot, sessions: [session("sess-a", "default", "A 的会话")] } });
    renderForm(null, {
      workspacePath: "D:\\projects\\A",
      recentWorkspaces: [
        { path: "D:\\projects\\B", openedAt: 2 },
        { path: "E:\\gone", openedAt: 1, missing: true }
      ],
      onSubmit: (t) => submitted.push(t)
    });

    const select = workspaceSelect();
    expect([...select.options].map((option) => option.value)).toEqual(["D:\\projects\\A", "D:\\projects\\B", "E:\\gone"]);

    await act(async () => {
      click(container.querySelector('[data-control="automation-choose-workspace"]')!);
      await Promise.resolve();
    });
    expect(select.value).toBe("F:\\brand-new");

    setInputValue(container.querySelector<HTMLInputElement>('.automation-dialog input[placeholder^="例如"]')!, "每日巡检");
    setInputValue(container.querySelector<HTMLTextAreaElement>(".automation-dialog textarea")!, "检查项目状态");
    // 高级执行选项默认折叠，展开后再设置会话策略、超时、重试、团队模式；且文案绝不出现「不绑定技能」。
    click(container.querySelector<HTMLButtonElement>(".automation-advanced-toggle")!);
    expect(container.textContent).toContain("自动（沿用助手已启用的技能）");
    expect(container.textContent).not.toContain("不绑定技能");
    const sessionPolicySelect = [...container.querySelectorAll("label")].find((label) => label.textContent?.startsWith("会话策略"))!.querySelector("select")!;
    selectValue(sessionPolicySelect, "daily");
    selectValue(container.querySelector<HTMLSelectElement>('select[aria-label="单次超时"]')!, "15");
    selectValue(container.querySelector<HTMLSelectElement>('select[aria-label="失败重试次数"]')!, "2");
    click(container.querySelector<HTMLInputElement>('.automation-checkbox-row input[type="checkbox"]')!);
    click(container.querySelector<HTMLButtonElement>(".automation-dialog > footer .primary-button")!);

    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.workspace).toBe("F:\\brand-new");
    expect(submitted[0]!.teamMode).toBe(true);
    expect(submitted[0]!.sessionPolicy).toBe("daily");
    expect(submitted[0]!.timeoutMinutes).toBe(15);
    expect(submitted[0]!.maxRetries).toBe(2);
  });
});
