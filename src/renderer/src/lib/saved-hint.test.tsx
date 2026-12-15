// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAVED_HINT_MS, useSavedHint } from "./saved-hint";

/**
 * 「已保存」瞬时提示 hook（2026-12-15）：设置页保存不再自动关闭弹窗后，
 * 保存成功必须原地亮一句确认，并且到点熄灭 / 继续编辑立刻熄灭 / 卸载不留定时器。
 */

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function Probe(): ReactNode {
  const { saved, markSaved, clearSaved } = useSavedHint();
  return (
    <div>
      <span data-role="state">{saved ? "saved" : "idle"}</span>
      <button type="button" data-role="mark" onClick={markSaved}>mark</button>
      <button type="button" data-role="clear" onClick={clearSaved}>clear</button>
    </div>
  );
}

describe("useSavedHint", () => {
  let container: HTMLDivElement;
  let root: Root;

  const state = (): string => container.querySelector("[data-role=\"state\"]")?.textContent ?? "";
  const click = (role: string): void => {
    act(() => { (container.querySelector(`[data-role="${role}"]`) as HTMLButtonElement).click(); });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => { root.render(<Probe />); });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("markSaved 立即亮起，停留 SAVED_HINT_MS 后自动熄灭", () => {
    expect(state()).toBe("idle");
    click("mark");
    expect(state()).toBe("saved");
    act(() => { vi.advanceTimersByTime(SAVED_HINT_MS - 1); });
    expect(state()).toBe("saved");
    act(() => { vi.advanceTimersByTime(1); });
    expect(state()).toBe("idle");
  });

  it("连续两次保存重新计时，不会第一次到点就把提示熄掉", () => {
    click("mark");
    act(() => { vi.advanceTimersByTime(2000); });
    click("mark");
    act(() => { vi.advanceTimersByTime(2000); });
    expect(state()).toBe("saved");
    act(() => { vi.advanceTimersByTime(500); });
    expect(state()).toBe("idle");
  });

  it("clearSaved 立刻熄灭并取消尚未触发的定时器", () => {
    click("mark");
    click("clear");
    expect(state()).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("卸载时清掉定时器（弹窗被 X 关掉后不留悬挂回调）", () => {
    click("mark");
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
  });
});
