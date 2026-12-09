// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DelegationProgress, ToolExecution } from "../../../shared/protocol";
import {
  DelegationMissionCard,
  DelegationParallelDeck,
  extractPlainOutputPreview,
  formatCardGoalPreview,
  type DelegationCardItem
} from "./DelegationCard";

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
});

function makeItem(overrides?: {
  id?: string;
  name?: string;
  color?: string;
  goal?: string;
  status?: ToolExecution["status"];
  output?: string;
  steps?: DelegationProgress["steps"];
}): DelegationCardItem {
  const id = overrides?.id ?? "call-1";
  const status = overrides?.status ?? "completed";
  const now = 1_700_000_000_000;
  const delegation: DelegationProgress = {
    childSessionId: `child-${id}`,
    childSessionFile: `/tmp/delegations/${id}.jsonl`,
    subagentName: overrides?.name ?? "explorer",
    subagentColor: overrides?.color ?? "amber",
    role: "explore",
    model: { provider: "anthropic", id: "claude-sonnet-4" },
    thinkingLevel: "medium",
    steps: overrides?.steps ?? [
      { toolCallId: "s1", tool: "read", label: "读取 src/app.ts", status: "completed", startedAt: now, completedAt: now + 400 },
      { toolCallId: "s2", tool: "grep", label: "搜索 styles.css", status: status === "running" ? "running" : "completed", startedAt: now + 400, ...(status === "running" ? {} : { completedAt: now + 900 }) }
    ]
  };
  const execution: ToolExecution = {
    id,
    name: "delegate_agent",
    args: { goal: overrides?.goal ?? "定位子代理渲染组件并给出改造建议", subagent: delegation.subagentName },
    status,
    startedAt: now,
    ...(status === "running" ? {} : { completedAt: now + 2_500 }),
    output: overrides?.output ?? "## 结论\n\n已定位 3 处核心文件。",
    delegation
  };
  return {
    call: { type: "tool-call", id, name: "delegate_agent", arguments: execution.args },
    execution,
    delegation,
    streaming: status === "running"
  };
}

describe("DelegationCard (Mission Card & Parallel Deck)", () => {
  it("extracts plain single-line preview without markdown markers", () => {
    const preview = extractPlainOutputPreview("## 核心结论\n\n- **第一点**：已修复 `styles.css`\n- 第二点：补齐单测");
    expect(preview).toContain("核心结论");
    expect(preview).toContain("第一点：已修复 styles.css");
    expect(preview).not.toContain("##");
    expect(preview).not.toContain("**");

    const goalPreview = formatCardGoalPreview("【严格只读】\n## 背景\n手机端连不上 `relay`");
    expect(goalPreview).toBe("【严格只读】 背景 手机端连不上 relay");
  });

  it("renders mission card collapsed by default with live pulse and lazy-mounts detail body only when expanded", () => {
    const onOpenTranscript = vi.fn();
    const item = makeItem({ status: "running" });

    act(() => {
      root.render(
        <DelegationMissionCard
          item={item}
          onOpenTranscript={onOpenTranscript}
          onOpenArtifact={() => {}}
          onHtmlAction={() => {}}
        />
      );
    });

    // 顶栏直接展示身份与完整记录入口
    expect(container.querySelector(".delegation-card-name")?.textContent).toBe("explorer");
    expect(container.querySelector(".delegation-card-goal")?.textContent).toContain("定位子代理渲染组件");
    // 运行中底部露出当前执行步
    expect(container.querySelector(".delegation-card-pulse")?.textContent).toContain("正在执行");
    expect(container.querySelector(".delegation-card-pulse")?.textContent).toContain("搜索 styles.css");
    // 默认折叠时，详情 DOM 完全未挂载（零步骤/Markdown 渲染开销）
    expect(container.querySelector(".delegation-card-detail")).toBeNull();

    // 顶栏一键触发完整记录
    const logBtn = container.querySelector<HTMLButtonElement>(".delegation-card-transcript-btn");
    act(() => { logBtn?.click(); });
    expect(onOpenTranscript).toHaveBeenCalledTimes(1);
    expect(onOpenTranscript).toHaveBeenCalledWith(item.delegation);

    // 点开详情后才挂载步骤列表
    const toggleBtn = container.querySelector<HTMLButtonElement>(".delegation-card-pulse");
    act(() => { toggleBtn?.click(); });
    expect(container.querySelector(".delegation-card-detail")).not.toBeNull();
    expect(container.querySelectorAll(".delegation-step").length).toBe(2);
  });

  it("renders parallel deck collapsed by default and toggles selected member detail on click", () => {
    const items = [
      makeItem({ id: "p1", name: "explorer", color: "amber", status: "completed", goal: "梳理渲染层" }),
      makeItem({ id: "p2", name: "code-reviewer", color: "blue", status: "running", goal: "审查协议兼容性" })
    ];

    act(() => {
      root.render(
        <DelegationParallelDeck
          items={items}
          onOpenTranscript={() => {}}
          onOpenArtifact={() => {}}
          onHtmlAction={() => {}}
        />
      );
    });

    expect(container.querySelector(".delegation-deck-title")?.textContent).toContain("并行委派 · 2 个子代理");
    expect(container.querySelector(".delegation-deck-pill")?.textContent).toContain("1/2 完成");
    expect(container.querySelector(".delegation-deck-pill")?.textContent).toContain("1 运行中");
    expect(container.querySelectorAll(".delegation-deck-tile").length).toBe(2);
    // 默认不展开任何成员详情
    expect(container.querySelector(".delegation-deck-drawer")).toBeNull();

    // 点击第一个成员展开详情
    const firstSelect = container.querySelector<HTMLButtonElement>(".delegation-deck-tile-select");
    act(() => { firstSelect?.click(); });
    expect(container.querySelector(".delegation-deck-drawer")).not.toBeNull();
    expect(container.querySelector(".delegation-deck-drawer-actor")?.textContent).toContain("explorer");

    // 再次点击收起
    act(() => { firstSelect?.click(); });
    expect(container.querySelector(".delegation-deck-drawer")).toBeNull();
  });
});
