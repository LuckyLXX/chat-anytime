import { Window } from "happy-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { AI_CURSOR_HOST_ATTR, computePillFlip, createBrowserAiCursor, normalizeCursorRect } from "./browser-ai-cursor.js";

vi.mock("electron", () => ({
  ipcRenderer: { on: vi.fn(), send: vi.fn() }
}));

type PickModule = typeof import("./browser-pick.js");

describe("browser pick event target (shadow DOM piercing)", () => {
  let mod: PickModule;

  beforeAll(async () => {
    Object.defineProperty(globalThis, "MutationObserver", {
      value: class {
        observe(): void { /* no-op */ }
      }
    });
    Object.defineProperty(globalThis, "document", {
      value: {
        defaultView: { addEventListener: vi.fn() },
        querySelectorAll: () => [],
        addEventListener: vi.fn()
      }
    });
    mod = await import("./browser-pick.js");
  });

  const element = (overrides: Record<string, unknown> = {}) => ({ tagName: "BUTTON", getAttribute: () => null, ...overrides });

  it("returns the first element of the path", () => {
    const target = element();
    expect(mod.firstElementTarget([target] as unknown as EventTarget[])).toBe(target);
  });

  it("pierces shadow DOM: prefers the inner target over the retargeted host", () => {
    const inner = element({ tagName: "BUTTON" });
    const host = element({ tagName: "X-PUBLISH" });
    const path = [inner, { host }, host, { tagName: "HTML" }];
    expect(mod.firstElementTarget(path as unknown as EventTarget[])).toBe(inner);
  });

  it("skips non-element path entries (documents, shadow roots, text nodes)", () => {
    const target = element();
    const path = [{ nodeType: 3 }, { nodeType: 11 }, target, { nodeType: 9 }];
    expect(mod.firstElementTarget(path as unknown as EventTarget[])).toBe(target);
  });

  it("returns undefined when the path carries no element", () => {
    expect(mod.firstElementTarget([{ nodeType: 9 }, { nodeType: 11 }] as unknown as EventTarget[])).toBeUndefined();
    expect(mod.firstElementTarget([] as unknown as EventTarget[])).toBeUndefined();
  });
});

describe("browser pick element path (CSS selector)", () => {
  let mod: PickModule;

  beforeAll(async () => {
    mod = await import("./browser-pick.js");
  });

  const el = (tagName: string, extra: Record<string, unknown> = {}): Element =>
    ({ tagName, ...extra }) as unknown as Element;

  it("uses an id anchor when the element has a safe id", () => {
    expect(mod.elementPath(el("BUTTON", { id: "submit" }))).toBe("button#submit");
  });

  it("ignores ids that are not valid selector identifiers", () => {
    const button = el("BUTTON", { id: "sub mit", parentElement: el("FORM", { parentElement: el("BODY") }) });
    expect(mod.elementPath(button)).toBe("body > form > button");
  });

  it("walks ancestors with nth-of-type only among same-tag siblings", () => {
    const second = el("LI");
    const list = { tagName: "UL", children: [el("LI"), second, el("SPAN")] };
    (second as unknown as Record<string, unknown>).parentElement = list;
    expect(mod.elementPath(second as Element)).toBe("ul > li:nth-of-type(2)");
  });

  it("omits nth-of-type for unique tags", () => {
    const only = el("LI");
    const list = { tagName: "UL", children: [only] };
    (only as unknown as Record<string, unknown>).parentElement = list;
    expect(mod.elementPath(only as Element)).toBe("ul > li");
  });

  it("pierces shadow roots via getRootNode().host", () => {
    const host = el("SECTION", { parentElement: el("BODY") });
    const inner = el("SPAN", { parentElement: null, getRootNode: () => ({ host }) });
    expect(mod.elementPath(inner as Element)).toBe("body > section > span");
  });
});

describe("browser AI virtual cursor overlay", () => {
  it("flips pill near right/bottom viewport edges and validates cursor rects", () => {
    expect(computePillFlip(200, 200, 1280, 800)).toEqual({ flipLeft: false, flipTop: false });
    expect(computePillFlip(1220, 770, 1280, 800)).toEqual({ flipLeft: true, flipTop: true });
    expect(normalizeCursorRect({ x: 10.4, y: 20.6, width: 100.2, height: 32.8 })).toEqual({ x: 10, y: 21, width: 100, height: 33 });
    expect(normalizeCursorRect({ x: 0, y: 0, width: 1, height: 1 })).toBeUndefined();
    expect(normalizeCursorRect(undefined)).toBeUndefined();
  });

  it("lazily mounts a pointer-events-none closed Shadow DOM host, handles events, and hides immediately on demand", () => {
    vi.useFakeTimers();
    try {
      const win = new Window({ url: "https://example.com/", width: 1280, height: 800 });
      const doc = win.document as unknown as Document;
      const cursor = createBrowserAiCursor(doc);

      // 初始未触发事件时零 DOM 挂载
      expect(win.document.querySelector(`[${AI_CURSOR_HOST_ATTR}]`)).toBeNull();
      cursor.handle({ kind: "hide", immediate: true });
      expect(win.document.querySelector(`[${AI_CURSOR_HOST_ATTR}]`)).toBeNull();

      // move / click / type / scroll / press 后挂载隔离宿主
      cursor.handle({ kind: "move", x: 320, y: 180, rect: { x: 260, y: 164, width: 120, height: 32 }, label: "AI 点击「保存」" });
      const host = win.document.querySelector(`[${AI_CURSOR_HOST_ATTR}="1"]`) as HTMLElement | null;
      expect(host).not.toBeNull();
      expect(host?.getAttribute("aria-hidden")).toBe("true");
      expect(host?.style.pointerEvents).toBe("none");
      expect(host?.shadowRoot).toBeNull(); // closed Shadow DOM 对页面脚本不可见

      cursor.handle({ kind: "click", x: 320, y: 180, rect: { x: 260, y: 164, width: 120, height: 32 }, label: "AI 点击「保存」" });
      cursor.handle({ kind: "type", x: 400, y: 240, rect: { x: 300, y: 224, width: 200, height: 32 }, label: "AI 输入" });
      cursor.handle({ kind: "scroll", direction: "down", label: "AI 向下滚动" });
      cursor.handle({ kind: "press", key: "Enter" });

      // 截图前立即隐身（0ms 同步隐藏）
      cursor.handle({ kind: "hide", immediate: true });
      expect(host?.style.display).toBe("none");

      // 下一次动作自动恢复显示
      cursor.handle({ kind: "click", x: 100, y: 100, label: "AI 点击" });
      expect(host?.style.display).toBe("");

      vi.advanceTimersByTime(2500);
      cursor.dispose();
      expect(win.document.querySelector(`[${AI_CURSOR_HOST_ATTR}]`)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
