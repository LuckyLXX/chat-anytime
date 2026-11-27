// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AutomationRunRecord, DesktopSettings } from "../../shared/protocol";
import { AutomationRuns } from "./AutomationRuns";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const sent: unknown[] = [];
let opened = 0;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  sent.length = 0;
  opened = 0;
  (window as unknown as { piDesktop: { send: (command: unknown) => Promise<void> } }).piDesktop = {
    send: (command) => { sent.push(command); return Promise.resolve(); }
  };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useDesktopStore.setState({ automation: [], automationRuns: [], automationRun: undefined, automationQueue: { active: [], queued: [] } });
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
    preview: "<assistant_html><style>.x{color:red}</style><div class=\"card\">今日 8 条要闻已生成</div></assistant_html>",
    ...overrides
  };
}

function render(runs: AutomationRunRecord[], options: { compact?: boolean; onSelectRun?: (r: AutomationRunRecord) => void } = {}): void {
  act(() => useDesktopStore.setState({ automationRuns: runs }));
  act(() => {
    root.render(
      <AutomationRuns
        settings={settings}
        activeAgentId="default"
        compact={options.compact}
        onSelectRun={options.onSelectRun}
        onOpenSession={() => { opened += 1; }}
      />
    );
  });
}

describe("AutomationRuns", () => {
  it("strips raw HTML tags from preview text and opens session directly when onSelectRun is absent", () => {
    render([run()]);
    expect(container.textContent).not.toContain("<assistant_html>");
    expect(container.textContent).not.toContain("color:red");
    expect(container.textContent).toContain("今日 8 条要闻已生成");
    expect(container.textContent).toContain("成功 · 用时 12s");
    const row = container.querySelector<HTMLElement>('[data-run-id="run-1"]')!;
    act(() => row.click());
    expect(sent).toEqual([{ type: "automation.run.open", runId: "run-1" }]);
    expect(opened).toBe(1);
  });

  it("supports in-place selection via onSelectRun while keeping a dedicated open-session button", () => {
    const selected: string[] = [];
    render([run()], { onSelectRun: (item) => selected.push(item.id) });
    const row = container.querySelector<HTMLElement>('[data-run-id="run-1"]')!;
    act(() => row.click());
    expect(selected).toEqual(["run-1"]);
    expect(sent).toEqual([]);
    expect(opened).toBe(0);

    const openBtn = container.querySelector<HTMLButtonElement>(".automation-runs-open-btn")!;
    act(() => openBtn.click());
    expect(sent).toEqual([{ type: "automation.run.open", runId: "run-1" }]);
    expect(opened).toBe(1);
  });

  it("keeps skipped rows non-openable while showing readable skip reason", () => {
    render([run({ status: "skipped", sessionId: undefined, durationMs: 0, skipReason: "上一轮尚未结束" })]);
    const row = container.querySelector<HTMLElement>('[data-run-id="run-1"]')!;
    expect(row.getAttribute("role")).toBeNull();
    expect(container.textContent).toContain("未运行");
    expect(container.textContent).toContain("上一轮尚未结束");
    act(() => row.click());
    expect(sent).toEqual([]);
    expect(opened).toBe(0);
  });
});
