import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 内置浏览器预览标签页的**可见性契约**（2026-09-28 原生视图残留事故的回归网）。
 *
 * 事故：dev 下 Vite 热更新的整页刷新不会跑 React 的 cleanup，主进程那条
 * `visible=true` 就永久留着；而渲染端重建后**不认识**这些标签（bootstrap 不带标签
 * 清单），于是原生 `WebContentsView` 永远浮在窗口最上层遮住界面，只能重启应用
 * （用户实测：点预览按钮只开出空面板）。
 *
 * `browser-preview.ts` 直接持有 `WebContentsView`，原本没有单测（见
 * `tab-hibernation-wiring.test.ts` 的说明）。这里用假 `electron` 注入一个记录
 * `setVisible/setBounds` 的假视图，驱动**真**控制器，把「谁能把视图点亮」这件事
 * 钉成行为断言——比读源码断言更接近真机。
 */

const hoisted = vi.hoisted(() => {
  const views: FakeView[] = [];
  const bgHosts: FakeBrowserWindow[] = [];
  const addChildView = vi.fn();
  const removeChildView = vi.fn();
  const bgAddChildView = vi.fn();
  const bgRemoveChildView = vi.fn();

  class FakeBrowserWindow {
    destroyed = false;
    contentView = { addChildView: bgAddChildView, removeChildView: bgRemoveChildView };
    setIgnoreMouseEvents = vi.fn();
    showInactive = vi.fn();
    destroy = vi.fn(() => { this.destroyed = true; });
    isDestroyed = (): boolean => this.destroyed;
    constructor(public readonly options: Record<string, unknown>) {
      bgHosts.push(this);
    }
  }

  class FakeWebContents {
    destroyed = false;
    url = "";
    session = { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), on: vi.fn(), removeListener: vi.fn() };
    private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    setWindowOpenHandler = vi.fn();
    send = vi.fn();
    setZoomFactor = vi.fn();
    executeJavaScript = vi.fn(async () => [0, 0]);
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    on = vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      const list = this.listeners.get(channel) ?? [];
      list.push(listener);
      this.listeners.set(channel, list);
    });
    loadURL = vi.fn(async () => undefined);
    isLoading = (): boolean => false;
    isDestroyed = (): boolean => this.destroyed;
    getURL = (): string => this.url;
    getTitle = (): string => "";
    close = (): void => { this.destroyed = true; };
    /** 测试里手动派发一个页面事件（模拟真实导航）。 */
    emit(channel: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(channel) ?? []) listener(...args);
    }
  }

  class FakeView {
    webContents = new FakeWebContents();
    visible = true;
    bounds: { x: number; y: number; width: number; height: number } | undefined;
    setVisibleLog: boolean[] = [];
    constructor() { views.push(this); }
    setBackgroundColor(): void { /* no-op */ }
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void { this.bounds = bounds; }
    setVisible(next: boolean): void { this.visible = next; this.setVisibleLog.push(next); }
  }

  return { views, bgHosts, addChildView, removeChildView, bgAddChildView, bgRemoveChildView, FakeView, FakeWebContents, FakeBrowserWindow };
});

type FakeWebContents = InstanceType<typeof hoisted.FakeWebContents>;
type FakeView = { webContents: FakeWebContents } & {
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number } | undefined;
  setVisibleLog: boolean[];
  setBackgroundColor(): void;
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
  setVisible(next: boolean): void;
};

vi.mock("electron", () => ({
  BrowserWindow: hoisted.FakeBrowserWindow,
  WebContentsView: hoisted.FakeView,
  shell: { openExternal: vi.fn(async () => undefined) }
}));

const { BrowserPreviewController } = await import("./browser-preview.js");

const RECT = { x: 100, y: 60, width: 480, height: 720 };

function makeController(onTextSelection?: (selection: import("../shared/protocol.js").BrowserTextSelection) => void): InstanceType<typeof BrowserPreviewController> {
  const window = {
    isDestroyed: () => false,
    contentView: { addChildView: hoisted.addChildView, removeChildView: hoisted.removeChildView }
  };
  return new BrowserPreviewController(window as never, vi.fn(), undefined, undefined, undefined, undefined, undefined, onTextSelection);
}

/** 模拟一次真实导航（休眠要求标签有可恢复地址）。 */
function landOnPage(view: FakeView, url = "https://example.com/page"): void {
  view.webContents.url = url;
  view.webContents.emit("did-navigate", { preventDefault: vi.fn() }, url);
}

beforeEach(() => {
  hoisted.views.length = 0;
  hoisted.bgHosts.length = 0;
  hoisted.addChildView.mockClear();
  hoisted.removeChildView.mockClear();
  hoisted.bgAddChildView.mockClear();
  hoisted.bgRemoveChildView.mockClear();
});

describe("preview tab visibility contract", () => {
  it("网页选区经主进程补充 tabId，自动化期间及刚结束时丢弃", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const onTextSelection = vi.fn();
    const controller = makeController(onTextSelection);
    await controller.handle({ type: "visible", tabId: "selection-tab", visible: true });
    const contents = hoisted.views[0]!.webContents;
    contents.url = "https://fallback.example";
    const payload = { text: "  正文\n", note: "修改", requestId: "req-1" };
    contents.emit("ipc-message", {}, "browser-preview:selection-result", payload);
    expect(onTextSelection).toHaveBeenCalledWith({ tabId: "selection-tab", url: "https://fallback.example", ...payload });
    contents.emit("ipc-message", {}, "browser-preview:selection-result", { ...payload, text: "  " });
    controller.setAutomating("selection-tab", "正在点击");
    contents.emit("ipc-message", {}, "browser-preview:selection-result", { ...payload, text: "AI 选区" });
    controller.setAutomating("selection-tab", undefined);
    contents.emit("ipc-message", {}, "browser-preview:selection-result", { ...payload, text: "刚结束" });
    expect(onTextSelection).toHaveBeenCalledTimes(1);
    expect(contents.send).toHaveBeenCalledWith("browser-preview:selection-reply", expect.objectContaining({ requestId: "req-1", ok: false }));
    now.mockReturnValue(1_251);
    contents.emit("ipc-message", {}, "browser-preview:selection-result", { ...payload, text: "用户选区", url: "https://example.com" });
    expect(onTextSelection).toHaveBeenCalledTimes(2);
    await controller.handle({ type: "selection-reply", tabId: "selection-tab", requestId: "req-1", ok: true });
    expect(contents.send).toHaveBeenCalledWith("browser-preview:selection-reply", expect.objectContaining({ requestId: "req-1", ok: true }));
    contents.emit("dom-ready");
    expect(contents.send).toHaveBeenCalledWith("browser-preview:selection-automation", false);
    controller.dispose();
    now.mockRestore();
  });
  it("未知标签的 bounds 不建视图、不上屏（首帧 bounds 先于 visible 到达）", async () => {
    const controller = makeController();
    await controller.handle({ type: "bounds", tabId: "t1", bounds: RECT });
    expect(controller.tabIds()).toEqual([]);
    expect(hoisted.views).toHaveLength(0);
    controller.dispose();
  });

  it("bounds → visible:true 的顺序下，视图用暂存的矩形上屏", async () => {
    const controller = makeController();
    await controller.handle({ type: "bounds", tabId: "t1", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "t1", visible: true });
    const view = hoisted.views[0]!;
    expect(controller.tabIds()).toEqual(["t1"]);
    expect(view.bounds).toEqual(RECT);
    // 未导航的新标签页只有 about:blank 白底，不上屏（导航后才上屏，见后一用例）。
    expect(view.visible).toBe(false);
    expect(controller.isTabRendered("t1")).toBe(true);
    controller.dispose();
  });

  it("新标签页不上屏白底 about:blank 视图，开始导航后才上屏（书签菜单让位不再露出白色空白）", async () => {
    const controller = makeController();
    await controller.handle({ type: "bounds", tabId: "new-tab", bounds: RECT });
    const fresh = await controller.handle({ type: "visible", tabId: "new-tab", visible: true });
    const view = hoisted.views[0]!;
    expect(fresh.attached).toBe(false);
    expect(view.visible).toBe(false);
    // 书签菜单打开：页面顶部让位 360px，视图仍保持隐藏（渲染端占位与主题底色可见）。
    await controller.handle({ type: "bounds", tabId: "new-tab", bounds: { ...RECT, y: RECT.y + 360, height: RECT.height - 360 } });
    expect(view.visible).toBe(false);
    // 菜单关闭 + 从书签导航：开始导航即按全高矩形上屏。
    await controller.handle({ type: "bounds", tabId: "new-tab", bounds: RECT });
    await controller.handle({ type: "navigate", tabId: "new-tab", url: "https://example.com/" });
    expect(view.visible).toBe(true);
    expect(view.bounds).toEqual(RECT);
    controller.dispose();
  });

  it("未知标签的 visible:false 不建视图（关标签后渲染端的收尾命令不复活空 webContents）", async () => {
    const controller = makeController();
    await controller.handle({ type: "visible", tabId: "closed-tab", visible: false });
    expect(controller.tabIds()).toEqual([]);
    expect(hoisted.views).toHaveLength(0);
    controller.dispose();
  });

  it("主进程自建的标签默认不可见：单靠 bounds 点不亮它，声明可见且有页面后才上屏", async () => {
    const controller = makeController();
    controller.ensureTab("ai-tab");
    const view = hoisted.views[0]!;
    expect(view.visible).toBe(false);
    await controller.handle({ type: "bounds", tabId: "ai-tab", bounds: RECT });
    expect(view.visible).toBe(false);
    expect(controller.isTabRendered("ai-tab")).toBe(false);
    await controller.handle({ type: "visible", tabId: "ai-tab", visible: true });
    // 尚未导航（只有预置白底文档）：声明可见仍不上屏，避免盖住新标签页占位。
    expect(view.visible).toBe(false);
    await controller.handle({ type: "navigate", tabId: "ai-tab", url: "https://example.com/" });
    expect(view.visible).toBe(true);
    expect(controller.isTabRendered("ai-tab")).toBe(true);
    controller.dispose();
  });

  it("休眠复位可见性：复活后必须等渲染端重新声明才上屏", async () => {
    const controller = makeController();
    await controller.handle({ type: "bounds", tabId: "t1", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "t1", visible: true });
    landOnPage(hoisted.views[0]!);
    await controller.handle({ type: "visible", tabId: "t1", visible: false });
    expect(controller.hibernateTab("t1")).toBe(true);
    expect(controller.isHibernated("t1")).toBe(true);

    controller.ensureTab("t1"); // AI 显式要这个标签 → 复活
    const revived = hoisted.views[1]!;
    expect(revived.visible).toBe(false);
    await controller.handle({ type: "bounds", tabId: "t1", bounds: RECT });
    expect(revived.visible).toBe(false); // 渲染端还没说「我在看它」
    await controller.handle({ type: "visible", tabId: "t1", visible: true });
    expect(revived.visible).toBe(true);
    controller.dispose();
  });

  it("hideAllViews 摘掉所有视图，且之后的 bounds 不会把它点亮", async () => {
    const controller = makeController();
    for (const tabId of ["a", "b"]) {
      await controller.handle({ type: "bounds", tabId, bounds: RECT });
      await controller.handle({ type: "visible", tabId, visible: true });
      await controller.handle({ type: "navigate", tabId, url: "https://example.com/" });
    }
    expect(hoisted.views.every((view) => view.visible)).toBe(true);

    controller.hideAllViews();
    expect(hoisted.views.every((view) => !view.visible)).toBe(true);
    expect(controller.isTabRendered("a")).toBe(false);

    await controller.handle({ type: "bounds", tabId: "a", bounds: RECT });
    expect(hoisted.views[0]!.visible).toBe(false);

    await controller.handle({ type: "visible", tabId: "a", visible: true });
    expect(hoisted.views[0]!.visible).toBe(true);
    controller.dispose();
  });

  it("close 真正销毁视图（与「只是隐藏」区分开）", async () => {
    const controller = makeController();
    await controller.handle({ type: "bounds", tabId: "t1", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "t1", visible: true });
    await controller.handle({ type: "navigate", tabId: "t1", url: "https://example.com/" });
    const view = hoisted.views[0]!;
    expect(view.visible).toBe(true);
    await controller.handle({ type: "close", tabId: "t1" });
    expect(controller.tabIds()).toEqual([]);
    expect(view.visible).toBe(false);
    expect(view.webContents.destroyed).toBe(true);
    expect(hoisted.removeChildView).toHaveBeenCalledWith(view);
    controller.dispose();
  });

  it("后台宿主使用屏外零透明 showInactive 窗口且穿透鼠标事件（保证 CDP 视口/元素截图出帧）", async () => {
    const controller = makeController();
    controller.ensureTab("bg-tab", { background: true });
    expect(hoisted.bgHosts).toHaveLength(1);
    const host = hoisted.bgHosts[0]!;
    expect(host.options).toMatchObject({
      show: false,
      x: -32_000,
      y: -32_000,
      width: 1280,
      height: 800,
      frame: false,
      opacity: 0,
      hasShadow: false,
      skipTaskbar: true,
      focusable: false
    });
    expect(host.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(host.showInactive).toHaveBeenCalledTimes(1);
    expect(hoisted.bgAddChildView).toHaveBeenCalledWith(hoisted.views[0]);
    expect(controller.isTabBackgroundHosted("bg-tab")).toBe(true);

    // 拉到前台围观后再放回后台：无损迁移且复用同一个后台宿主
    await controller.handle({ type: "bounds", tabId: "bg-tab", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "bg-tab", visible: true });
    expect(hoisted.bgRemoveChildView).toHaveBeenCalledWith(hoisted.views[0]);
    expect(hoisted.addChildView).toHaveBeenCalledWith(hoisted.views[0]);
    expect(controller.isTabBackgroundHosted("bg-tab")).toBe(false);

    await controller.handle({ type: "visible", tabId: "bg-tab", visible: false });
    expect(hoisted.bgHosts).toHaveLength(1);
    expect(controller.isTabBackgroundHosted("bg-tab")).toBe(true);
    controller.dispose();
    expect(host.destroy).toHaveBeenCalledTimes(1);
  });

  it("导航期间发生 render-process-gone 崩溃时，失败诊断保留崩溃原因而非只报 ERR_FAILED", async () => {
    const controller = makeController();
    controller.ensureTab("crash-tab", { background: true });
    const view = hoisted.views[0]!;
    await controller.ensurePageReady("crash-tab");

    view.webContents.loadURL.mockImplementationOnce(async () => {
      view.webContents.emit("render-process-gone", {}, { reason: "crashed" });
      throw new Error("ERR_FAILED (-2) loading 'https://example.com/'");
    });

    const state = await controller.handle({ type: "navigate", tabId: "crash-tab", url: "https://example.com/" });
    expect(state.loading).toBe(false);
    expect(state.error).toContain("页面渲染进程已停止（crashed）");
    expect(state.error).toContain("ERR_FAILED (-2)");

    // 下一次恢复正常导航后，旧崩溃原因被清掉，不污染后续报错
    view.webContents.loadURL.mockImplementationOnce(async () => {
      throw new Error("ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:5199/'");
    });
    const nextState = await controller.handle({ type: "navigate", tabId: "crash-tab", url: "http://127.0.0.1:5199/" });
    expect(nextState.error).toBe("ERR_CONNECTION_REFUSED (-102) loading 'http://127.0.0.1:5199/'");
    controller.dispose();
  });

  it("dispose() 从全局 session 移除 will-download 监听，避免重建窗口后残留监听误取消下载", () => {
    const controller = makeController();
    controller.ensureTab("t-dl");
    const view = hoisted.views[0]!;
    expect(view.webContents.session.on).toHaveBeenCalledWith("will-download", expect.any(Function));
    const registeredListener = view.webContents.session.on.mock.calls.find(([event]) => event === "will-download")?.[1];
    controller.dispose();
    expect(view.webContents.session.removeListener).toHaveBeenCalledWith("will-download", registeredListener);
  });

  it("关闭最后一个后台标签后立即销毁闲置的 backgroundHost 合成窗口", async () => {
    const controller = makeController();
    controller.ensureTab("bg-only", { background: true });
    expect(hoisted.bgHosts).toHaveLength(1);
    const host = hoisted.bgHosts[0]!;
    await controller.handle({ type: "close", tabId: "bg-only" });
    expect(host.destroy).toHaveBeenCalledTimes(1);
    controller.dispose();
  });
});
