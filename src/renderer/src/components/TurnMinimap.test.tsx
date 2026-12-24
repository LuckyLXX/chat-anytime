// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnSummary } from "../lib/turn-summary";
import { TurnMinimap } from "./TurnMinimap";

const turns: TurnSummary[] = [
  { key: "t1", index: 0, userText: "第一轮提问", aiText: "第一轮回复", messageCount: 2, timestamp: new Date(2026, 11, 24, 9, 15, 0).getTime() },
  { key: "t2", index: 1, userText: "第二轮提问", aiText: "第二轮回复", messageCount: 2, timestamp: new Date(2026, 11, 24, 16, 18, 0).getTime() }
];

describe("TurnMinimap", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("shows quick fork actions in hover card and emits split/switch callbacks", () => {
    const onNavigate = vi.fn();
    const onForkTurn = vi.fn();

    act(() => {
      root.render(
        <TurnMinimap
          turns={turns}
          activeKey="t1"
          onNavigate={onNavigate}
          onForkTurn={onForkTurn}
          canSplitFork
        />
      );
    });

    const thumb = container.querySelector<HTMLElement>('[data-turn-index="1"]')!;
    act(() => {
      thumb.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      thumb.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });

    const pop = container.querySelector("[data-turn-pop]");
    expect(pop).not.toBeNull();
    expect(pop?.textContent).toContain("第 2 轮");
    expect(pop?.querySelector(".turn-thumb-pop-time")?.textContent).toContain("16:18");

    const splitBtn = container.querySelector<HTMLButtonElement>('[data-action="minimap-fork-split"]')!;
    act(() => splitBtn.click());
    expect(onForkTurn).toHaveBeenCalledWith(turns[1], "split");
  });

  it("hides split fork button when canSplitFork is false", () => {
    const onForkTurn = vi.fn();

    act(() => {
      root.render(
        <TurnMinimap
          turns={turns}
          activeKey="t1"
          onNavigate={vi.fn()}
          onForkTurn={onForkTurn}
          canSplitFork={false}
        />
      );
    });

    const thumb = container.querySelector<HTMLElement>('[data-turn-index="0"]')!;
    act(() => {
      thumb.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });

    expect(container.querySelector('[data-action="minimap-fork-split"]')).toBeNull();
    const switchBtn = container.querySelector<HTMLButtonElement>('[data-action="minimap-fork-switch"]')!;
    act(() => switchBtn.click());
    expect(onForkTurn).toHaveBeenCalledWith(turns[0], "switch");
  });
});
