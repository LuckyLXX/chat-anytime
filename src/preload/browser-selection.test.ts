// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureBrowserSelection, resolveBrowserSelectionReply, setBrowserSelectionAutomation, setBrowserSelectionPickMode } from "./browser-selection-ui.js";

const highlightMocks = vi.hoisted(() => ({ keep: vi.fn(), release: vi.fn() }));
vi.mock("../shared/selection-highlight.js", () => ({ keepPreviewSelectionHighlighted: highlightMocks.keep }));

let shadow: ShadowRoot;
const send = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  setBrowserSelectionPickMode(false);
  setBrowserSelectionAutomation(false);
  vi.advanceTimersByTime(250);
  document.body.innerHTML = '<p id="content">  原文</p><input id="input">';
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [{ left: 40, top: 80, right: 120, bottom: 100, width: 80, height: 20 }] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => ({ left: 40, top: 80, right: 120, bottom: 100, width: 80, height: 20 }) });
  const original = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init) { shadow = original.call(this, init); return shadow; });
  send.mockReset();
  highlightMocks.keep.mockReset();
  highlightMocks.release.mockReset();
  highlightMocks.keep.mockReturnValue(highlightMocks.release);
});
afterEach(() => {
  document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function eventFor(target: Element, trusted = true): Event {
  return { isTrusted: trusted, composedPath: () => [target, document.body, document, window] } as unknown as Event;
}
function select(): Element {
  const target = document.querySelector("#content")!;
  const range = document.createRange();
  range.selectNodeContents(target);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  return target;
}

describe("网页选区就地浮层", () => {
  it("选中后显示双按钮，输入提交并按请求 ID 接收回执", () => {
    const target = select();
    captureBrowserSelection(document, eventFor(target), send);
    const buttons = Array.from(shadow.querySelectorAll("button"));
    expect(buttons.map((b) => b.textContent)).toEqual(["加入批注篮", "AI优化"]);
    expect(highlightMocks.keep).not.toHaveBeenCalled();
    buttons[0]!.click();
    expect(highlightMocks.keep).toHaveBeenCalledWith(document, expect.any(Range), false);
    const input = shadow.querySelector("input")!;
    input.value = "更简洁";
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toMatchObject({ text: "  原文", note: "更简洁", mode: "basket", requestId: expect.any(String) });
    expect(input.disabled).toBe(true);
    resolveBrowserSelectionReply({ requestId: "wrong", ok: true });
    expect(input.disabled).toBe(true);
    const requestId = send.mock.calls[0]![0].requestId;
    resolveBrowserSelectionReply({ requestId, ok: false, error: "会话不可用" });
    expect(input.disabled).toBe(false);
    expect(input.value).toBe("更简洁");
    expect(highlightMocks.release).not.toHaveBeenCalled();
    expect(shadow.querySelector('[role="alert"]')?.textContent).toContain("会话不可用");
    resolveBrowserSelectionReply({ requestId, ok: true });
    expect(highlightMocks.release).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-pi-selection]")).toBeNull();

    // 验证次按钮「AI优化」携带 mode: "instant"
    captureBrowserSelection(document, eventFor(select()), send);
    shadow.querySelectorAll("button")[1]!.click();
    const instantInput = shadow.querySelector("input")!;
    instantInput.value = "立即润色";
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0]).toMatchObject({ text: "  原文", note: "立即润色", mode: "instant", requestId: expect.any(String) });
    resolveBrowserSelectionReply({ requestId: send.mock.calls[1]![0].requestId, ok: true });
    expect(document.querySelector("[data-pi-selection]")).toBeNull();
  });

  it("页面离开时清理已保存高亮", () => {
    captureBrowserSelection(document, eventFor(select()), send);
    shadow.querySelector("button")!.click();
    expect(highlightMocks.keep).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pagehide"));
    expect(highlightMocks.release).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-pi-selection]")).toBeNull();
  });

  it("自动化期间隐藏现有浮层，结束后的保护窗口届满才恢复", () => {
    const target = select();
    captureBrowserSelection(document, eventFor(target), send);
    const host = document.querySelector<HTMLElement>("[data-pi-selection]")!;
    setBrowserSelectionAutomation(true);
    expect(host.style.display).toBe("none");
    setBrowserSelectionAutomation(false);
    vi.advanceTimersByTime(249);
    expect(host.style.display).toBe("none");
    vi.advanceTimersByTime(1);
    expect(host.style.display).toBe("");
  });

  it("回执超时提示状态不确定并保留原意见", () => {
    captureBrowserSelection(document, eventFor(select()), send);
    shadow.querySelector("button")!.click();
    const input = shadow.querySelector("input")!;
    input.value = "继续修改";
    shadow.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    vi.advanceTimersByTime(15_000);
    expect(input.value).toBe("继续修改");
    expect(input.disabled).toBe(false);
    expect(shadow.querySelector('[role="alert"]')?.textContent).toContain("状态未确认");
  });

  it("自动化、页面伪造事件与输入控件不显示按钮", () => {
    const target = select();
    setBrowserSelectionAutomation(true);
    captureBrowserSelection(document, eventFor(target), send);
    expect(document.querySelector("[data-pi-selection]")).toBeNull();
    setBrowserSelectionAutomation(false);
    vi.advanceTimersByTime(250);
    captureBrowserSelection(document, eventFor(target, false), send);
    captureBrowserSelection(document, eventFor(document.querySelector("input")!), send);
    expect(document.querySelector("[data-pi-selection]")).toBeNull();
  });
});
