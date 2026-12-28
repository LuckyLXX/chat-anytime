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
    visible = false;
    minimized = false;
    title = "";
    contentBounds = { x: 0, y: 0, width: 1280, height: 844 };
    private readonly winListeners = new Map<string, Array<(...args: unknown[]) => void>>();
    webContents = new FakeWebContents();
    contentView = { addChildView: bgAddChildView, removeChildView: bgRemoveChildView };
    setIgnoreMouseEvents = vi.fn();
    showInactive = vi.fn(() => { this.visible = true; });
    show = vi.fn(() => { this.visible = true; });
    focus = vi.fn();
    restore = vi.fn(() => { this.minimized = false; });
    isMinimized = (): boolean => this.minimized;
    isVisible = (): boolean => this.visible;
    getContentBounds = () => this.contentBounds;
    setTitle = vi.fn((next: string) => { this.title = next; });
    loadURL = vi.fn(async () => undefined);
    on = vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const list = this.winListeners.get(event) ?? [];
      list.push(listener);
      this.winListeners.set(event, list);
    });
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.winListeners.get(event) ?? []) listener(...args);
    }
    destroy = vi.fn(() => {
      if (this.destroyed) return;
      this.emit("close");
      this.destroyed = true;
      this.emit("closed");
    });
    isDestroyed = (): boolean => this.destroyed;
    constructor(public readonly options: Record<string, unknown>) {
      if (typeof options.width === "number" && typeof options.height === "number") {
        this.contentBounds = { x: 0, y: 0, width: options.width, height: options.height };
      }
      bgHosts.push(this);
    }
  }

  class FakeWebContents {
    destroyed = false;
    url = "";
    userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DesktopTest/1.0";
    zoomFactor = 1;
    session = { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), on: vi.fn(), removeListener: vi.fn() };
    private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    setWindowOpenHandler = vi.fn();
    send = vi.fn();
    setZoomFactor = vi.fn((factor: number) => { this.zoomFactor = factor; });
    getZoomFactor = vi.fn(() => this.zoomFactor);
    enableDeviceEmulation = vi.fn();
    disableDeviceEmulation = vi.fn();
    getUserAgent = vi.fn(() => this.userAgent);
    setUserAgent = vi.fn((ua: string) => { this.userAgent = ua; });
    reload = vi.fn();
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
const { buildOverflowMeasureScript } = await import("./browser-viewport.js");
const {
  buildPopoutChromeHtml,
  computePopoutWindowSize,
  parsePopoutActionUrl,
  POPOUT_ACTION_ORIGIN,
  POPOUT_BANNER_HEIGHT,
  POPOUT_TOOLBAR_HEIGHT,
  popoutHeaderHeight
} = await import("./browser-popout-shell.js");

const RECT = { x: 100, y: 60, width: 480, height: 720 };

function makeController(
  onTextSelection?: (selection: import("../shared/protocol.js").BrowserTextSelection) => void,
  onPopoutAutomationAction?: (tabId: string, action: "resume" | "takeover" | "cancel") => void
): InstanceType<typeof BrowserPreviewController> {
  const window = {
    isDestroyed: () => false,
    contentView: { addChildView: hoisted.addChildView, removeChildView: hoisted.removeChildView }
  };
  return new BrowserPreviewController(
    window as never,
    vi.fn(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    onTextSelection,
    onPopoutAutomationAction
  );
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

describe("browser viewport & emulation controller", () => {
  it("未知标签发 viewport 不创建视图，但记忆配置并在 visible 后生效", async () => {
    const controller = makeController();
    await controller.handle({ type: "viewport", tabId: "pre-cfg", config: { preset: "desktop-compact", fit: true } });
    expect(controller.tabIds()).toEqual([]);
    expect(hoisted.views).toHaveLength(0);

    await controller.handle({ type: "bounds", tabId: "pre-cfg", bounds: RECT });
    const state = await controller.handle({ type: "visible", tabId: "pre-cfg", visible: true });
    const view = hoisted.views[0]!;
    expect(state.viewport?.config.preset).toBe("desktop-compact");
    expect(state.viewport?.scale).toBeCloseTo(480 / 1280);
    expect(view.webContents.enableDeviceEmulation).toHaveBeenCalledWith(expect.objectContaining({
      screenPosition: "desktop",
      viewSize: expect.objectContaining({ width: 1280 }),
      scale: 480 / 1280
    }));
    expect(controller.inputScaleFor("pre-cfg")).toBeCloseTo(480 / 1280);
    controller.dispose();
  });

  it("防自锁回归：宽屏桌面 1440 触发仿真后测得 scrollWidth===clientWidth，切回自适应立即退出仿真", async () => {
    vi.useFakeTimers();
    try {
      const controller = makeController();
      await controller.handle({ type: "bounds", tabId: "t-lock", bounds: RECT });
      await controller.handle({ type: "visible", tabId: "t-lock", visible: true });
      await controller.handle({ type: "navigate", tabId: "t-lock", url: "https://example.com/" });
      const wc = hoisted.views[0]!.webContents;
      // 仿真 1440 宽时，正常页面的 clientWidth 和 scrollWidth 均为 1440（未额外溢出）。
      wc.executeJavaScript.mockResolvedValue([1440, 1440]);

      const desktopState = await controller.handle({ type: "viewport", tabId: "t-lock", config: { preset: "desktop", fit: true } });
      expect(desktopState.viewport?.scale).toBeCloseTo(480 / 1440);
      await vi.advanceTimersByTimeAsync(350);

      // 切回自适应：旧版本会把 1440 当成内容宽永久锁死在 33%；新架构必须立刻解除仿真恢复 100%。
      const responsiveState = await controller.handle({ type: "viewport", tabId: "t-lock", config: { preset: "responsive", fit: true } });
      expect(responsiveState.viewport?.scale).toBe(1);
      expect(responsiveState.viewport?.viewportWidth).toBe(480);
      expect(wc.disableDeviceEmulation).toHaveBeenCalledTimes(1);
      expect(controller.inputScaleFor("t-lock")).toBe(1);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("真实水平溢出自动缩放，页内跳转 / SPA 路由 / 刷新时清空旧溢出量测", async () => {
    vi.useFakeTimers();
    try {
      const controller = makeController();
      await controller.handle({ type: "bounds", tabId: "t-ovf", bounds: RECT });
      await controller.handle({ type: "visible", tabId: "t-ovf", visible: true });
      await controller.handle({ type: "navigate", tabId: "t-ovf", url: "https://example.com/wide" });
      const wc = hoisted.views[0]!.webContents;
      // 页面在 480px 视口中真实溢出到 1200px
      wc.executeJavaScript.mockResolvedValue([480, 1200]);
      wc.emit("did-stop-loading");
      await vi.advanceTimersByTimeAsync(300);

      expect(controller.snapshot("t-ovf").viewport?.overflowDetected).toBe(true);
      expect(controller.snapshot("t-ovf").viewport?.scale).toBeCloseTo(480 / 1200);

      // 点击站内链接跳转到正常页面（did-navigate）：必须清空旧溢出，恢复 1:1
      wc.executeJavaScript.mockResolvedValue([480, 480]);
      wc.url = "https://example.com/normal";
      wc.emit("did-navigate", {}, "https://example.com/normal");
      expect(controller.snapshot("t-ovf").viewport?.scale).toBe(1);
      expect(controller.snapshot("t-ovf").viewport?.overflowDetected).toBe(false);

      // 再次触发溢出，验证 SPA 路由（did-navigate-in-page）也会清空旧溢出
      wc.executeJavaScript.mockResolvedValue([480, 960]);
      wc.emit("did-stop-loading");
      await vi.advanceTimersByTimeAsync(300);
      expect(controller.snapshot("t-ovf").viewport?.scale).toBeCloseTo(0.5);

      wc.executeJavaScript.mockResolvedValue([480, 480]);
      wc.emit("did-navigate-in-page", {}, "https://example.com/normal#tab2");
      expect(controller.snapshot("t-ovf").viewport?.scale).toBe(1);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("手机模式启用 mobile 仿真与移动版 UA 并在已加载页面自动刷新，切回桌面还原默认 UA", async () => {
    const controller = makeController();
    const wideRect = { x: 100, y: 60, width: 600, height: 720 };
    await controller.handle({ type: "bounds", tabId: "t-mob", bounds: wideRect });
    await controller.handle({ type: "visible", tabId: "t-mob", visible: true });
    await controller.handle({ type: "navigate", tabId: "t-mob", url: "https://example.com/" });
    const view = hoisted.views[0]!;
    const wc = view.webContents;
    const defaultUa = wc.userAgent;

    const phoneState = await controller.handle({ type: "viewport", tabId: "t-mob", config: { preset: "phone", fit: true } });
    expect(phoneState.viewport?.useMobileUa).toBe(true);
    expect(phoneState.viewport?.letterboxed).toBe(true);
    expect(view.bounds).toEqual({ x: 100 + 105, y: 60, width: 390, height: 720 });
    expect(wc.enableDeviceEmulation).toHaveBeenCalledWith(expect.objectContaining({
      screenPosition: "mobile",
      deviceScaleFactor: 2,
      viewSize: { width: 390, height: 720 },
      scale: 1
    }));
    expect(wc.setUserAgent).toHaveBeenCalledWith(expect.stringContaining("iPhone"));
    expect(wc.reload).toHaveBeenCalledTimes(1);

    // 跨文档导航（dom-ready）自动重套仿真（Electron 43 导航会重置仿真）
    wc.enableDeviceEmulation.mockClear();
    wc.emit("dom-ready");
    expect(wc.enableDeviceEmulation).toHaveBeenCalledTimes(1);

    // 切回自适应：还原原始桌面 UA 并自动刷新
    await controller.handle({ type: "viewport", tabId: "t-mob", config: { preset: "responsive", fit: true } });
    expect(wc.userAgent).toBe(defaultUa);
    expect(wc.disableDeviceEmulation).toHaveBeenCalled();
    expect(wc.reload).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("后台托管暂停前台仿真避免污染自动化 1280×800，拉回前台围观后自动恢复", async () => {
    const controller = makeController();
    controller.ensureTab("bg-vp", { background: true });
    const view = hoisted.views[0]!;
    const wc = view.webContents;

    // 拉到前台围观并切「标准桌面 1280」
    await controller.handle({ type: "bounds", tabId: "bg-vp", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "bg-vp", visible: true });
    await controller.handle({ type: "viewport", tabId: "bg-vp", config: { preset: "desktop-compact", fit: true } });
    expect(controller.inputScaleFor("bg-vp")).toBeCloseTo(480 / 1280);
    expect(wc.enableDeviceEmulation).toHaveBeenCalled();

    // 放回后台：必须暂停仿真、恢复 1280×800 原生矩形，inputScale 回到 1
    await controller.handle({ type: "visible", tabId: "bg-vp", visible: false });
    expect(wc.disableDeviceEmulation).toHaveBeenCalledTimes(1);
    expect(view.bounds).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    expect(controller.inputScaleFor("bg-vp")).toBe(1);

    // 再次拉到前台：自动恢复「标准桌面 1280」仿真
    wc.enableDeviceEmulation.mockClear();
    await controller.handle({ type: "visible", tabId: "bg-vp", visible: true });
    expect(wc.enableDeviceEmulation).toHaveBeenCalledTimes(1);
    expect(controller.inputScaleFor("bg-vp")).toBeCloseTo(480 / 1280);
    controller.dispose();
  });

  it("休眠复活后保留原视口配置并自动重套到重建的视图上", async () => {
    const controller = makeController();
    await controller.handle({ type: "bounds", tabId: "t-hib", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "t-hib", visible: true });
    await controller.handle({ type: "viewport", tabId: "t-hib", config: { preset: "desktop-compact", fit: true } });
    landOnPage(hoisted.views[0]!);
    await controller.handle({ type: "visible", tabId: "t-hib", visible: false });
    expect(controller.hibernateTab("t-hib")).toBe(true);

    // 用户重新切回该标签：重建视图并自动应用之前配置的「标准桌面 1280」
    await controller.handle({ type: "bounds", tabId: "t-hib", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "t-hib", visible: true });
    const revived = hoisted.views[1]!;
    expect(revived.webContents.enableDeviceEmulation).toHaveBeenCalledWith(expect.objectContaining({
      screenPosition: "desktop",
      viewSize: expect.objectContaining({ width: 1280 })
    }));
    controller.dispose();
  });

  it("AI 自动化标签默认采用 1280 桌面画布并铺满面板高度，普通标签在未手动定制时经 ensureAutomationDesktop 自动升级且不覆盖用户定制", async () => {
    const controller = makeController();
    // 1. pi-browser-* 自动新建即默认 1280 桌面，且 100% 铺满面板高度不留空黑区
    await controller.handle({ type: "bounds", tabId: "pi-browser-1", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "pi-browser-1", visible: true });
    expect(controller.snapshot("pi-browser-1").viewport).toMatchObject({
      config: { preset: "desktop-compact", fit: true, manualZoom: 1 },
      viewportWidth: 1280,
      viewportHeight: Math.round(RECT.height / (RECT.width / 1280)),
      frameHeight: RECT.height,
      letterboxed: false
    });

    // 2. 普通标签默认 responsive；AI 接管后自动升级为 1280 桌面
    await controller.handle({ type: "bounds", tabId: "default", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "default", visible: true });
    expect(controller.snapshot("default").viewport?.config.preset).toBe("responsive");
    expect(controller.ensureAutomationDesktop("default")).toBe(true);
    expect(controller.snapshot("default").viewport?.config.preset).toBe("desktop-compact");

    // 3. 用户手动切过手机模式的标签，AI 接管时绝不覆盖用户定制
    await controller.handle({ type: "bounds", tabId: "user-mob", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "user-mob", visible: true });
    await controller.handle({ type: "viewport", tabId: "user-mob", config: { preset: "phone", fit: true } });
    expect(controller.ensureAutomationDesktop("user-mob")).toBe(false);
    expect(controller.snapshot("user-mob").viewport?.config.preset).toBe("phone");
    controller.dispose();
  });

  it("溢出探测排除 overflow-x:hidden 与 fixed/pointer-events:none 水印层，且 1280 桌面预设不扫描内层局部容器", () => {
    const desktopScript = buildOverflowMeasureScript(false);
    expect(desktopScript).toContain("if (false && cw > 0)");
    const responsiveScript = buildOverflowMeasureScript(true);
    expect(responsiveScript).toContain("if (true && cw > 0)");
    expect(responsiveScript).toContain("style.pointerEvents === 'none'");
    expect(responsiveScript).toContain("style.position === 'fixed' || style.position === 'absolute'");
    expect(responsiveScript).not.toContain("overlay|hidden");
  });

  it("SPA 异步宽内容首测无溢出时经延迟复测检出并自动缩放", async () => {
    vi.useFakeTimers();
    try {
      const controller = makeController();
      await controller.handle({ type: "bounds", tabId: "t-spa", bounds: RECT });
      await controller.handle({ type: "visible", tabId: "t-spa", visible: true });
      await controller.handle({ type: "navigate", tabId: "t-spa", url: "https://spa.example.com/" });
      const wc = hoisted.views[0]!.webContents;
      // 首次 250ms 时表格尚未加载完 → 无溢出；1200ms 延迟复测时宽表格撑开到 1200px
      wc.executeJavaScript
        .mockResolvedValueOnce([480, 480])
        .mockResolvedValueOnce([480, 1200]);
      wc.emit("did-stop-loading");
      await vi.advanceTimersByTimeAsync(300);
      expect(controller.snapshot("t-spa").viewport?.scale).toBe(1);
      await vi.advanceTimersByTimeAsync(1300);
      expect(controller.snapshot("t-spa").viewport?.overflowDetected).toBe(true);
      expect(controller.snapshot("t-spa").viewport?.scale).toBeCloseTo(480 / 1200);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("独立 1280×800 弹窗（2B）：零刷新迁入原生 1:1 窗口、顶栏动作路由、收回或关闭无损归位原宿主", async () => {
    const actions: Array<{ tabId: string; action: string }> = [];
    const controller = makeController(undefined, (tabId, action) => actions.push({ tabId, action }));

    // 1. 后台总控任务标签弹出独立窗口：原生 1:1，inputScale=1，不污染主窗口；关闭后自动回后台宿主
    controller.ensureTab("bg-handoff", { background: true });
    controller.setHandoff("bg-handoff", { mode: "delegated", reason: "请扫码登录", startedAt: Date.now() });
    const bgView = hoisted.views[0]!;
    expect(controller.openPopout("bg-handoff", { reason: "handoff" })).toBe(true);
    expect(controller.isTabPoppedOut("bg-handoff")).toBe(true);
    expect(controller.isTabRendered("bg-handoff")).toBe(true);
    expect(controller.inputScaleFor("bg-handoff")).toBe(1);
    expect(controller.snapshot("bg-handoff").poppedOut).toBe(true);
    // 顶部带 handoff 横幅（86px），网页视图紧贴其下占据 1280×800
    const popWin = hoisted.bgHosts[hoisted.bgHosts.length - 1]!;
    expect(bgView.bounds).toEqual({
      x: 0,
      y: POPOUT_TOOLBAR_HEIGHT + POPOUT_BANNER_HEIGHT,
      width: 1280,
      height: 800
    });
    // 弹窗顶栏点击「已完成，交回 AI」经 will-navigate 路由到自动化控制器，并拦截真实跳转
    const navEvent = { preventDefault: vi.fn() };
    popWin.webContents.emit("will-navigate", navEvent, `${POPOUT_ACTION_ORIGIN}/resume?n=1`);
    expect(navEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(actions).toEqual([{ tabId: "bg-handoff", action: "resume" }]);
    // handoff 结束自动收回弹窗：零刷新回到后台 1280×800 宿主，view 未销毁
    expect(controller.closePopout("bg-handoff", { onlyIfReason: "handoff" })).toBe(true);
    expect(controller.isTabPoppedOut("bg-handoff")).toBe(false);
    expect(controller.isTabBackgroundHosted("bg-handoff")).toBe(true);
    expect(bgView.webContents.isDestroyed()).toBe(false);
    expect(controller.snapshot("bg-handoff").poppedOut).toBe(false);

    // 2. 前台标签通过命令手动弹出：暂停窄栏缩放；用户点系统 X 关闭时自动归位主窗口并恢复缩放
    await controller.handle({ type: "bounds", tabId: "pi-browser-fg", bounds: RECT });
    await controller.handle({ type: "visible", tabId: "pi-browser-fg", visible: true });
    await controller.handle({ type: "navigate", tabId: "pi-browser-fg", url: "https://oa.example.com/" });
    const fgView = hoisted.views[1]!;
    expect(controller.inputScaleFor("pi-browser-fg")).toBeCloseTo(480 / 1280);

    await controller.handle({ type: "popout", tabId: "pi-browser-fg", open: true });
    expect(controller.isTabPoppedOut("pi-browser-fg")).toBe(true);
    expect(controller.inputScaleFor("pi-browser-fg")).toBe(1);
    // onlyIfReason="handoff" 不会误关用户主动弹出的窗口
    expect(controller.closePopout("pi-browser-fg", { onlyIfReason: "handoff" })).toBe(false);
    expect(controller.isTabPoppedOut("pi-browser-fg")).toBe(true);

    // 模拟用户直接关闭独立弹窗（点系统 X）：view 先摘离再归位主窗口，不销毁网页
    const fgPopWin = hoisted.bgHosts[hoisted.bgHosts.length - 1]!;
    fgPopWin.destroy();
    expect(controller.isTabPoppedOut("pi-browser-fg")).toBe(false);
    expect(fgView.webContents.isDestroyed()).toBe(false);
    expect(controller.snapshot("pi-browser-fg").poppedOut).toBe(false);
    expect(controller.inputScaleFor("pi-browser-fg")).toBeCloseTo(480 / 1280);
    controller.dispose();
  });

  it("popout-shell 纯函数正确计算高度、屏幕收敛尺寸与 hash 动作解析", () => {
    expect(popoutHeaderHeight({})).toBe(POPOUT_TOOLBAR_HEIGHT);
    expect(popoutHeaderHeight({ automating: "点击中" })).toBe(POPOUT_TOOLBAR_HEIGHT + POPOUT_BANNER_HEIGHT);
    expect(popoutHeaderHeight({ handoff: { mode: "delegated", reason: "扫码", startedAt: 1 } }))
      .toBe(POPOUT_TOOLBAR_HEIGHT + POPOUT_BANNER_HEIGHT);

    expect(computePopoutWindowSize({ width: 1920, height: 1080 }, 86)).toEqual({ width: 1280, height: 886 });
    expect(computePopoutWindowSize({ width: 1100, height: 700 }, 86)).toEqual({ width: 1052, height: 636 });

    expect(parsePopoutActionUrl(`${POPOUT_ACTION_ORIGIN}/resume?n=1`)).toEqual({ kind: "resume" });
    expect(parsePopoutActionUrl(`${POPOUT_ACTION_ORIGIN}/dock?n=2`)).toEqual({ kind: "dock" });
    expect(parsePopoutActionUrl(`${POPOUT_ACTION_ORIGIN}/navigate?url=${encodeURIComponent("https://a.com/p")}&n=3`))
      .toEqual({ kind: "navigate", url: "https://a.com/p" });
    expect(parsePopoutActionUrl(`${POPOUT_ACTION_ORIGIN}/evil?n=4`)).toBeUndefined();
    expect(parsePopoutActionUrl("https://evil.example.com/resume")).toBeUndefined();
    expect(buildPopoutChromeHtml()).toContain("__updatePopout");
    expect(buildPopoutChromeHtml()).toContain("Content-Security-Policy");
  });

  it("AI 虚拟光标仅向前台/弹窗可见视图派发，后台离屏零开销，接管时自动立即隐身", async () => {
    const controller = makeController();

    // 1. 后台离屏宿主：直接跳过，零 IPC 发送
    controller.ensureTab("bg-cur", { background: true });
    const bgWc = hoisted.views[0]!.webContents;
    expect(controller.emitAiCursor("bg-cur", { kind: "click", x: 100, y: 100 })).toBe(false);
    expect(controller.hasActiveAiCursor("bg-cur")).toBe(false);
    expect(bgWc.send).not.toHaveBeenCalledWith("browser-preview:ai-cursor", expect.anything());

    // 2. 弹出到独立可见 1280×800 窗口后恢复派发，进入 handoff 时自动立即隐身
    expect(controller.openPopout("bg-cur", { reason: "manual" })).toBe(true);
    expect(controller.emitAiCursor("bg-cur", { kind: "click", x: 240, y: 180, label: "AI 点击" })).toBe(true);
    expect(controller.hasActiveAiCursor("bg-cur")).toBe(true);
    expect(bgWc.send).toHaveBeenCalledWith("browser-preview:ai-cursor", { kind: "click", x: 240, y: 180, label: "AI 点击" });

    controller.setHandoff("bg-cur", { mode: "delegated", reason: "请扫码", startedAt: Date.now() });
    expect(controller.hasActiveAiCursor("bg-cur")).toBe(false);
    expect(bgWc.send).toHaveBeenCalledWith("browser-preview:ai-cursor", { kind: "hide", immediate: true });
    controller.dispose();
  });
});
