// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "../../../shared/protocol";
import { buildTraceEntries, TranscriptTimeline } from "./DelegationTranscript";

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

function makeMessages(): ChatMessage[] {
  const base = 1_700_000_000_000;
  return [
    {
      id: "u1",
      role: "user",
      timestamp: base,
      blocks: [{ type: "text", text: "1. 读取规范\n2. 实现功能\n3. 跑单测与构建并提交代码".repeat(6) }]
    },
    {
      id: "a1",
      role: "assistant",
      timestamp: base + 1_000,
      blocks: [
        { type: "text", text: "开始排查 SSH 批量执行路径。" },
        { type: "tool-call", id: "tc1", name: "bash", arguments: { command: "git status --short" } }
      ]
    },
    {
      id: "a2",
      role: "assistant",
      timestamp: base + 2_000,
      blocks: [
        { type: "thinking", text: "先读取 AGENTS.md 与连接池实现" },
        { type: "tool-call", id: "tc2", name: "read", arguments: { path: "AGENTS.md" } }
      ]
    },
    {
      id: "a3",
      role: "assistant",
      timestamp: base + 3_000,
      blocks: [
        { type: "tool-call", id: "tc3", name: "read", arguments: { path: "src/main/ssh-connections.ts" } }
      ]
    },
    {
      id: "a4",
      role: "assistant",
      timestamp: base + 4_000,
      blocks: [
        { type: "text", text: "全部单测与构建均已通过。" }
      ]
    }
  ];
}

describe("TranscriptTimeline (flat execution trace)", () => {
  it("merges consecutive assistant tool/thinking turns without chat bubbles or avatars and collapses long prompts", () => {
    const messages = makeMessages();
    const entries = buildTraceEntries(messages);
    expect(entries.map((entry) => entry.kind)).toEqual(["prompt", "note", "activity", "note"]);
    expect(entries[0]?.kind === "prompt" && entries[0].defaultOpen).toBe(false);
    expect(entries[2]?.kind === "activity" && entries[2].items.length).toBe(4);

    act(() => {
      root.render(<TranscriptTimeline messages={messages} onOpenArtifact={() => {}} />);
    });

    // 无聊天气泡与机器人头像堆叠
    expect(container.querySelector(".message-bubble")).toBeNull();
    expect(container.querySelector(".message-avatar")).toBeNull();

    // 长指令默认折叠
    const promptDetails = container.querySelector<HTMLDetailsElement>(".trace-prompt-card");
    expect(promptDetails?.open).toBe(false);
    expect(promptDetails?.textContent).toContain("任务指令");

    // 4 步连续活动直接以等宽平铺卡片呈现（未超折叠阈值）
    expect(container.querySelector(".trace-activity-card")).not.toBeNull();
    expect(container.querySelector(".trace-activity-fold")).toBeNull();
    expect(container.querySelectorAll(".delegation-transcript-tool").length).toBe(3);
    expect(container.querySelectorAll(".delegation-transcript-thinking").length).toBe(1);
    expect(container.textContent).toContain("src/main/ssh-connections.ts");
    expect(container.textContent).toContain("全部单测与构建均已通过。");
  });

  it("auto-folds long consecutive tool bursts (>6 items) into a single summary line with breakdown", () => {
    const base = 1_700_000_000_000;
    const burst: ChatMessage[] = Array.from({ length: 8 }, (_, index) => ({
      id: `step-${index}`,
      role: "assistant" as const,
      timestamp: base + index * 1_000,
      blocks: [
        { type: "tool-call" as const, id: `tc-${index}`, name: index % 2 === 0 ? "read" : "bash", arguments: { path: `file-${index}.ts` } }
      ]
    }));

    act(() => {
      root.render(<TranscriptTimeline messages={burst} onOpenArtifact={() => {}} />);
    });

    const fold = container.querySelector<HTMLDetailsElement>(".trace-activity-fold");
    expect(fold).not.toBeNull();
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector(".trace-activity-fold-head")?.textContent).toContain("8 次操作");
  });
});
