import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import {
  BrowserAutomationController,
  buildGetScript,
  buildLocateScript,
  buildScrollScript,
  buildSelectScript,
  buildSnapshotScript,
  buildTypeScript,
  canonicalReuseUrl,
  DOWNLOAD_START_FAST_GRACE_MS,
  DOWNLOAD_START_GRACE_MS,
  downloadStartGraceMs,
  elementSignature,
  formatSnapshotLine,
  formatSnapshotViewport,
  stableSignatureOf
} from "./browser-automation.js";
import type { BrowserPreviewController } from "./browser-preview.js";
import { buildBrowserTools } from "./runtime-browser.js";
import { buildActionSpace, lowConfidenceRiskReason, resolveDecision } from "./jev-action-space.js";
import { runJevLoop, type JevToolDeps } from "./runtime-jev.js";
import type { BrowserAutomationRequest, BrowserAutomationResult, BrowserHandoffState, BrowserPreviewState, JevObservePage } from "../shared/protocol.js";

/** 在真实 happy-dom 浏览器环境中执行生成的页面脚本，验证真实 DOM 行为而非字符串猜测。 */
function evalInDom<T>(html: string, script: string, setup?: (win: Window) => void): { result: T; win: Window } {
  const win = new Window({ url: "https://example.com/app", width: 1280, height: 800 });
  win.document.body.innerHTML = html;
  // happy-dom 默认 getBoundingClientRect 返回全 0，这里给可见元素补上合理矩形以贴近真实渲染布局。
  const proto = win.HTMLElement.prototype as unknown as { getBoundingClientRect: () => unknown };
  const origRect = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function mockRect(this: unknown) {
    const el = this as { hidden?: boolean };
    const style = win.getComputedStyle(this as never);
    if (style.display === "none" || style.visibility === "hidden" || el.hidden) {
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) };
    }
    const base = origRect.call(this) as { width: number; height: number };
    if (base.width > 0 && base.height > 0) return base;
    return { left: 20, top: 20, right: 140, bottom: 52, width: 120, height: 32, x: 20, y: 20, toJSON: () => ({}) };
  };
  setup?.(win);
  const fn = new Function("window", "document", "location", "innerWidth", "innerHeight", "getComputedStyle", "HTMLInputElement", "HTMLTextAreaElement", "NodeFilter", `return (${script});`);
  const result = fn(
    win,
    win.document,
    win.location,
    1280,
    800,
    win.getComputedStyle.bind(win),
    win.HTMLInputElement,
    win.HTMLTextAreaElement,
    win.NodeFilter
  ) as T;
  return { result, win };
}

describe("real DOM execution of upgraded browser scripts (happy-dom)", () => {
  it("filters script/style/hidden elements from pageText while keeping visible text", () => {
    const { result } = evalInDom<{ pageText: string }>(
      `
        <script>window.__NEXT_DATA__ = {"secret":"请输入密码 验证码"};</script>
        <style>.hidden-css { content: "支付失败"; }</style>
        <div style="display:none">请先登录输入验证码</div>
        <div aria-hidden="true">隐藏错误提示</div>
        <main><h1>商品详情</h1><p>库存充足，欢迎选购</p></main>
      `,
      buildSnapshotScript(50, 3000)
    );
    expect(result.pageText).toContain("商品详情");
    expect(result.pageText).toContain("库存充足");
    expect(result.pageText).not.toContain("__NEXT_DATA__");
    expect(result.pageText).not.toContain("hidden-css");
    expect(result.pageText).not.toContain("请输入密码");
    expect(result.pageText).not.toContain("请先登录");
    expect(result.pageText).not.toContain("隐藏错误提示");
  });

  it("collects <label for> accessible names, <select> options, hidden file inputs, and modern contenteditable variants", () => {
    const { result } = evalInDom<{ items: Array<Record<string, unknown>> }>(
      `
        <label for="user-email">工作邮箱</label>
        <input id="user-email" type="text" class="flex items-center Button_root__9a2bc" />
        <select id="city"><option value="bj">北京</option><option value="sh">上海</option></select>
        <div style="display:none"><input id="uploader" type="file" /></div>
        <div id="rich1" contenteditable="">富文本草稿</div>
        <div id="rich2" contenteditable="plaintext-only">纯文本编辑</div>
      `,
      buildSnapshotScript(50, 1000)
    );
    const email = result.items.find((i) => i.id === "user-email");
    expect(email?.name).toBe("工作邮箱");
    // 噪点 CSS Module 哈希类被清洗掉
    expect(String(email?.cls ?? "")).not.toContain("Button_root__9a2bc");

    const city = result.items.find((i) => i.id === "city");
    expect(city?.options).toEqual([
      { value: "bj", label: "北京" },
      { value: "sh", label: "上海" }
    ]);

    // 隐藏在 display:none 容器里的 file input 仍被捞出供 browser_upload 使用
    expect(result.items.some((i) => i.id === "uploader" && i.type === "file")).toBe(true);
    // 空串和 plaintext-only 的 contenteditable 均被采集
    expect(result.items.some((i) => i.id === "rich1")).toBe(true);
    expect(result.items.some((i) => i.id === "rich2")).toBe(true);
  });

  it("keeps @eN targeting the exact same DOM node via __piRefs even after dynamic elements are prepended", () => {
    const { win } = evalInDom(
      `<button id="btn-a">按钮A</button><button id="btn-b">按钮B</button>`,
      buildSnapshotScript(50, 1000)
    );
    // 动态在页面最顶部插入 2 个新通知按钮（旧数组下标体系会导致 @e2 错位成 btn-a！）
    const toast = win.document.createElement("button");
    toast.id = "toast-1";
    toast.textContent = "新消息";
    win.document.body.prepend(toast);

    const locateFn = new Function("window", "document", "innerWidth", "innerHeight", "getComputedStyle", `return (${buildLocateScript(1)});`);
    const located = locateFn(win, win.document, 1280, 800, win.getComputedStyle.bind(win)) as { ok: boolean; description?: string; resolvedByRefCache?: boolean };
    expect(located.ok).toBe(true);
    expect(located.resolvedByRefCache).toBe(true);
    expect(located.description).toContain("#btn-b");
  });

  it("selects options by visible label when exact option value is not passed", () => {
    const { win } = evalInDom(
      `<select id="city"><option value="110000">北京</option><option value="310000">上海</option></select>`,
      buildSnapshotScript(50, 1000)
    );
    const runSelect = new Function("window", "document", "getComputedStyle", "Event", `return (${buildSelectScript(0, ["上海"])});`);
    const res = runSelect(win, win.document, win.getComputedStyle.bind(win), win.Event) as { ok: boolean };
    expect(res.ok).toBe(true);
    expect((win.document.getElementById("city") as unknown as { value: string }).value).toBe("310000");
  });

  it("flags contenteditable fill mode without wiping textContent directly", () => {
    const { win } = evalInDom(
      `<div id="editor" contenteditable="true">原始内容</div>`,
      buildSnapshotScript(50, 1000)
    );
    const runType = new Function("window", "document", "getComputedStyle", "HTMLInputElement", "HTMLTextAreaElement", `return (${buildTypeScript(0, "fill")});`);
    const res = runType(win, win.document, win.getComputedStyle.bind(win), win.HTMLInputElement, win.HTMLTextAreaElement) as { ok: boolean; isContentEditable?: boolean };
    expect(res.ok).toBe(true);
    expect(res.isContentEditable).toBe(true);
    // 没有粗暴清空 textContent（留给主进程用真实 SelectAll + Backspace，保护富文本编辑器状态树）
    expect(win.document.getElementById("editor")?.textContent).toBe("原始内容");
  });

  it("extracts deduplicated links and scoped text/html in browser_get scripts", () => {
    const html = `
      <nav><a href="https://example.com/home">首页</a><a href="https://example.com/home">首页重复</a></nav>
      <section id="box"><a href="https://example.com/docs">文档</a><p>核心正文</p></section>
    `;
    const { result: links } = evalInDom<{ ok: boolean; text: string }>(html, buildGetScript(undefined, "links"));
    expect(links.ok).toBe(true);
    expect(links.text).toContain("[首页](https://example.com/home)");
    expect(links.text).toContain("[文档](https://example.com/docs)");
    expect(links.text.split("\n")).toHaveLength(2);

    const { result: scopedText } = evalInDom<{ ok: boolean; text: string }>(html, buildGetScript(undefined, "text", "#box"));
    expect(scopedText.text).toContain("核心正文");
    expect(scopedText.text).not.toContain("首页");

    const { result: scopedHtml } = evalInDom<{ ok: boolean; text: string }>(html, buildGetScript(undefined, "html", "#box"));
    expect(scopedHtml.text).toContain('<section id="box">');
  });

  it("scrolls internal SPA scroll containers when document window.scrollY cannot move", () => {
    const { result } = evalInDom<{ ok: boolean; scrollY: number; description: string }>(
      `<main id="feed" style="overflow-y:auto;height:400px;width:600px"><div>list</div></main>`,
      buildScrollScript("down", 300),
      (win) => {
        // 模拟 100vh overflow:hidden 的 SPA 应用壳：window.scrollBy 不改变 window.scrollY。
        (win as unknown as { scrollBy: () => void }).scrollBy = () => undefined;
        const feed = win.document.getElementById("feed") as unknown as {
          scrollHeight: number;
          clientHeight: number;
          scrollTop: number;
          scrollBy: (x: number, y: number) => void;
          getBoundingClientRect: () => unknown;
        };
        Object.defineProperty(feed, "scrollHeight", { value: 2000, configurable: true });
        Object.defineProperty(feed, "clientHeight", { value: 400, configurable: true });
        feed.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, x: 0, y: 0 });
        feed.scrollTop = 0;
        feed.scrollBy = (_x: number, y: number) => { feed.scrollTop += y; };
      }
    );
    expect(result.ok).toBe(true);
    expect(result.scrollY).toBe(300);
    expect(result.description).toContain("容器滚动");
    expect(result.description).toContain("main#feed");
  });
});

describe("latency, concurrency, accuracy, and efficiency upgrades in BrowserAutomationController", () => {
  const controllers: BrowserAutomationController[] = [];
  afterEach(() => {
    for (const c of controllers) c.dispose();
    controllers.length = 0;
  });

  it("tiers download grace cleanly: 0ms for non-download controls/keys, 120ms for normal buttons, 800ms for download targets", () => {
    expect(downloadStartGraceMs({ op: "click", ref: "@e1" }, { noDownloadControl: true })).toBe(0);
    expect(downloadStartGraceMs({ op: "click", ref: "@e1" }, { maybeDownload: false })).toBe(DOWNLOAD_START_FAST_GRACE_MS);
    expect(downloadStartGraceMs({ op: "click", ref: "@e1" }, { maybeDownload: true })).toBe(DOWNLOAD_START_GRACE_MS);
    expect(downloadStartGraceMs({ op: "press", key: "Escape" })).toBe(0);
    expect(downloadStartGraceMs({ op: "press", key: "Tab" })).toBe(0);
    expect(downloadStartGraceMs({ op: "press", key: "Enter" })).toBe(DOWNLOAD_START_FAST_GRACE_MS);
    expect(downloadStartGraceMs({ op: "jevAct", nodeId: 1, action: { kind: "click" } }, { noDownloadControl: true })).toBe(0);
    expect(downloadStartGraceMs({ op: "jevAct", nodeId: 1, action: { kind: "click" } })).toBe(DOWNLOAD_START_FAST_GRACE_MS);
  });

  it("serializes same-session parallel tool calls via FIFO queue without busy rejection, while still isolating different sessions", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const fakeContents = {
      isDestroyed: () => false,
      getURL: () => "https://example.com/",
      getTitle: () => "页",
      debugger: {
        isAttached: () => true,
        attach: () => undefined,
        on: () => undefined,
        sendCommand: async (method: string, params?: Record<string, unknown>) => {
          if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            order.push(`start:${expr}`);
            if (expr === "first") await firstGate;
            order.push(`end:${expr}`);
            return { result: { value: expr } };
          }
          return {};
        }
      }
    };
    const preview = {
      tabIds: () => ["default"],
      foregroundTab: () => "default",
      ensureTab: () => undefined,
      webContentsFor: () => fakeContents as unknown as WebContents,
      snapshot: () => ({ attached: true, url: "https://example.com/", title: "页", loading: false, canGoBack: false, canGoForward: false }),
      setAutomating: () => undefined,
      handle: async () => ({ attached: true, url: "https://example.com/", title: "页", loading: false, canGoBack: false, canGoForward: false }),
      isTabRendered: () => true,
      isWindowRenderable: () => true,
      ensurePageReady: async () => undefined
    } as unknown as BrowserPreviewController;

    const controller = new BrowserAutomationController(preview);
    controllers.push(controller);

    // 同一会话并行发出 3 条请求 → 按 FIFO 顺序执行，不抛忙错
    const p1 = controller.handle("s1", { op: "eval", expression: "first", mode: "read" });
    await new Promise((r) => setTimeout(r, 15));
    const p2 = controller.handle("s1", { op: "eval", expression: "second", mode: "read" });
    const p3 = controller.handle("s1", { op: "eval", expression: "third", mode: "read" });
    // 不同会话强行访问同一忙碌 tab → 仍被互斥拦截
    const otherTab = await controller.handle("s2", { op: "tabs", action: "switch", tabId: "default" });
    expect(otherTab.ok).toBe(true);
    const conflict = await controller.handle("s2", { op: "eval", expression: "intrude", mode: "read" });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error).toContain("标签页正忙");

    releaseFirst();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.ok && r2.ok && r3.ok).toBe(true);
    expect(order).toEqual(["start:first", "end:first", "start:second", "end:second", "start:third", "end:third"]);
  });

  it("allows pure DOM read eval automatically when V8 throwOnSideEffect falsely rejects, and still blocks writes", async () => {
    const evalCalls: Array<Record<string, unknown>> = [];
    const fakeContents = {
      isDestroyed: () => false,
      debugger: {
        isAttached: () => true,
        attach: () => undefined,
        on: () => undefined,
        sendCommand: async (method: string, params?: Record<string, unknown>) => {
          if (method === "Runtime.evaluate") {
            evalCalls.push(params ?? {});
            if (params?.throwOnSideEffect) {
              return { exceptionDetails: { exception: { description: "EvalError: Possible side-effect in debug-evaluate" } } };
            }
            return { result: { value: ["a", "b"] } };
          }
          return {};
        }
      }
    };
    const preview = {
      tabIds: () => ["default"],
      foregroundTab: () => "default",
      ensureTab: () => undefined,
      webContentsFor: () => fakeContents as unknown as WebContents,
      snapshot: () => ({ attached: true, url: "https://example.com/", title: "页", loading: false, canGoBack: false, canGoForward: false }),
      setAutomating: () => undefined,
      handle: async () => ({}),
      isTabRendered: () => true,
      isWindowRenderable: () => true,
      ensurePageReady: async () => undefined
    } as unknown as BrowserPreviewController;

    const controller = new BrowserAutomationController(preview);
    controllers.push(controller);

    const safeRes = await controller.handle("s1", { op: "eval", expression: "Array.from(document.querySelectorAll('li')).map(x => x.textContent)", mode: "read" });
    expect(safeRes.ok).toBe(true);
    if (safeRes.ok && safeRes.data.kind === "eval") expect(safeRes.data.value).toBe('["a","b"]');
    expect(evalCalls).toHaveLength(2);

    evalCalls.length = 0;
    const unsafeRes = await controller.handle("s1", { op: "eval", expression: "document.querySelector('button').click()", mode: "read" });
    expect(unsafeRes.ok).toBe(false);
    if (!unsafeRes.ok) {
      expect(unsafeRes.error).toContain("只读求值被拦截");
      expect(unsafeRes.error).toContain("mode=write");
    }
    // 写入表达式被守卫拦截，绝不发起第二次无保护求值
    expect(evalCalls).toHaveLength(1);
  });

  it("tolerates transient class/value changes when __piRefs resolved the exact same live node, while rejecting identity change", async () => {
    const item = { tag: "button", role: null, type: "submit", id: "go", cls: "btn", name: null, text: "提交", value: null, checked: null, selected: null, expanded: null, href: null, x: 10, y: 20 };
    const mutatedClsSig = elementSignature({ ...item, cls: "btn-hover", text: "提交 (3s)" });
    const wrongBtnSig = elementSignature({ ...item, id: "cancel", text: "取消" });
    expect(stableSignatureOf(elementSignature(item))).toBe(stableSignatureOf(mutatedClsSig));
    expect(stableSignatureOf(elementSignature(item))).not.toBe(stableSignatureOf(wrongBtnSig));

    let nextLocate: Record<string, unknown> = { ok: true, x: 10, y: 20, signature: mutatedClsSig, description: "button#go", resolvedByRefCache: true, noDownloadControl: true };
    const fakeContents = {
      isDestroyed: () => false,
      debugger: {
        isAttached: () => true,
        attach: () => undefined,
        on: () => undefined,
        sendCommand: async (method: string, params?: Record<string, unknown>) => {
          if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            if (expr.includes("collectInteractiveElements") && expr.includes("pageText")) {
              return { result: { value: { url: "https://example.com/", title: "页", pageText: "", items: [item], truncated: false } } };
            }
            return { result: { value: nextLocate } };
          }
          return {};
        }
      }
    };
    const preview = {
      tabIds: () => ["default"],
      foregroundTab: () => "default",
      ensureTab: () => undefined,
      webContentsFor: () => fakeContents as unknown as WebContents,
      snapshot: () => ({ attached: true, url: "https://example.com/", title: "页", loading: false, canGoBack: false, canGoForward: false }),
      setAutomating: () => undefined,
      handle: async () => ({}),
      isTabRendered: () => true,
      isWindowRenderable: () => true,
      ensurePageReady: async () => undefined
    } as unknown as BrowserPreviewController;

    const controller = new BrowserAutomationController(preview);
    controllers.push(controller);
    await controller.handle("s1", { op: "snapshot" });
    const okClick = await controller.handle("s1", { op: "click", ref: "@e1" });
    expect(okClick.ok).toBe(true);

    // 换了不同 id 的按钮即使走 cache 也必须拒绝
    nextLocate = { ok: true, x: 10, y: 20, signature: wrongBtnSig, description: "button#cancel", resolvedByRefCache: true };
    const badClick = await controller.handle("s1", { op: "click", ref: "@e1" });
    expect(badClick.ok).toBe(false);
    if (!badClick.ok) expect(badClick.error).toContain("与快照不匹配");
  });

  it("supports diff snapshots, inline navigate+snapshot, PNG header dimension shortcut, event-driven wait, chords, pageChange, and passive Log error issues", async () => {
    const emitter = new EventEmitter();
    const listeners: Array<(...args: unknown[]) => void> = [];
    const cdpCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let currentUrl = "https://example.com/a";
    const pngHeader = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngHeader, 0);
    pngHeader.writeUInt32BE(13, 8);
    pngHeader.write("IHDR", 12, "ascii");
    pngHeader.writeUInt32BE(1280, 16);
    pngHeader.writeUInt32BE(720, 20);

    const item1 = { tag: "button", role: null, type: null, id: "b1", cls: null, name: null, text: "旧按钮", value: null, checked: null, selected: null, expanded: null, href: null, x: 10, y: 20 };
    const item2 = { tag: "button", role: null, type: null, id: "b2", cls: null, name: null, text: "新弹窗确定", value: null, checked: null, selected: null, expanded: null, href: null, x: 50, y: 60 };
    let snapshotCount = 0;

    const fakeContents = Object.assign(emitter, {
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => currentUrl,
      getTitle: () => "测试页",
      debugger: {
        isAttached: () => true,
        attach: () => undefined,
        on: (_ev: string, fn: (...args: unknown[]) => void) => listeners.push(fn),
        sendCommand: async (method: string, params?: Record<string, unknown>) => {
          cdpCalls.push({ method, params: params ?? {} });
          if (method === "Page.captureScreenshot") return { data: pngHeader.toString("base64") };
          if (method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased") {
            currentUrl = "https://example.com/b";
            for (const l of listeners) {
              l({}, "Log.entryAdded", { entry: { level: "error", source: "network", text: "Failed to load resource: 500", url: "https://example.com/api" } });
            }
          }
          if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            if (expr === "document.readyState === 'complete'") return { result: { value: true } };
            if (expr.includes("collectInteractiveElements") && expr.includes("pageText")) {
              snapshotCount += 1;
              return {
                result: {
                  value: {
                    url: currentUrl,
                    title: "测试页",
                    pageText: "正文",
                    items: snapshotCount === 1 ? [item1] : [item1, item2],
                    truncated: false
                  }
                }
              };
            }
            return { result: { value: { ok: true, x: 10, y: 20, signature: elementSignature(item1), description: "button#b1", noDownloadControl: true } } };
          }
          return {};
        }
      }
    });
    const preview = {
      tabIds: () => ["default"],
      foregroundTab: () => "default",
      ensureTab: () => undefined,
      webContentsFor: () => fakeContents as unknown as WebContents,
      snapshot: () => ({ attached: true, url: currentUrl, title: "测试页", loading: false, canGoBack: false, canGoForward: false }),
      setAutomating: () => undefined,
      handle: async () => ({ attached: true, url: currentUrl, title: "测试页", loading: false, canGoBack: false, canGoForward: false }),
      isTabRendered: () => true,
      isWindowRenderable: () => true,
      ensurePageReady: async () => undefined
    } as unknown as BrowserPreviewController;

    const controller = new BrowserAutomationController(preview);
    controllers.push(controller);

    // 1. navigate + inline snapshot
    const nav = await controller.handle("s1", { op: "navigate", url: "https://example.com/a", snapshot: true });
    expect(nav.ok).toBe(true);
    if (nav.ok && nav.data.kind === "navigate") {
      expect(nav.data.snapshotText).toContain("旧按钮");
      expect(nav.data.refCount).toBe(1);
    }

    // 2. diff snapshot 只输出新增的 @e2
    const diff = await controller.handle("s1", { op: "snapshot", diff: true });
    expect(diff.ok).toBe(true);
    if (diff.ok && diff.data.kind === "snapshot") {
      expect(diff.data.text).toContain("增量模式");
      expect(diff.data.text).toContain("新弹窗确定");
      expect(diff.data.text).not.toContain("旧按钮");
    }

    // 3. click 触发 URL 跳转与网络错误日志 → 回执自动附带 pageChange 与 issues
    const clicked = await controller.handle("s1", { op: "click", ref: "@e1" });
    expect(clicked.ok).toBe(true);
    if (clicked.ok) {
      expect(clicked.pageChange?.toUrl).toBe("https://example.com/b");
      expect(clicked.issues?.[0]?.kind).toBe("network");
      expect(clicked.issues?.[0]?.summary).toContain("500");
    }

    // 4. screenshot 直接从 PNG 头读出 1280x720，不再额外发 Runtime.evaluate
    cdpCalls.length = 0;
    const shot = await controller.handle("s1", { op: "screenshot" });
    expect(shot.ok).toBe(true);
    if (shot.ok && shot.data.kind === "screenshot") {
      expect(shot.data.width).toBe(1280);
      expect(shot.data.height).toBe(720);
    }
    expect(cdpCalls.filter((c) => c.method === "Runtime.evaluate")).toHaveLength(0);

    // 5. wait(load) 已就绪时立即返回（< 100ms，而非旧实现的 150–300ms）
    const t0 = Date.now();
    const waited = await controller.handle("s1", { op: "wait", wait: { kind: "load", timeoutMs: 5000 } });
    expect(waited.ok).toBe(true);
    expect(Date.now() - t0).toBeLessThan(100);

    // 6. 组合键 Control+a 带 modifiers=2 与 commands=["selectAll"]
    cdpCalls.length = 0;
    const pressed = await controller.handle("s1", { op: "press", key: "Control+a" });
    expect(pressed.ok).toBe(true);
    const keyDown = cdpCalls.find((c) => c.method === "Input.dispatchKeyEvent" && c.params.type === "rawKeyDown");
    expect(keyDown?.params).toMatchObject({ key: "a", code: "KeyA", modifiers: 2, commands: ["selectAll"] });
  });
});

describe("runtime-browser new parameters & receipts + Jev PRESS_ENTER / safety upgrades", () => {
  const execTool = (tool: { execute: (id: string, params: never, signal: undefined, onUpdate: undefined, ctx: ExtensionToolContext) => Promise<unknown> }, params: unknown) =>
    tool.execute("call-1", params as never, undefined, undefined, undefined as unknown as ExtensionToolContext);

  it("wires navigate(snapshot), type(submit), snapshot(scope/diff), wait(hidden/text/networkIdle), get(links/selector), and renders pageChange/issues", async () => {
    const calls: BrowserAutomationRequest[] = [];
    const tools = buildBrowserTools({
      enabled: () => true,
      request: async (op) => {
        calls.push(op);
        if (op.op === "navigate") return { ok: true, data: { kind: "navigate", url: op.url, title: "T", snapshotText: "@e1 <button> \"Go\"", refCount: 1, truncated: false } };
        if (op.op === "type") return { ok: true, data: { kind: "type", description: "<input>" }, pageChange: { fromUrl: "https://a", toUrl: "https://b", title: "结果页" } };
        if (op.op === "click") return { ok: true, data: { kind: "click", description: "<button>" }, issues: [{ kind: "network", summary: "HTTP 500" }] };
        if (op.op === "snapshot") return { ok: true, data: { kind: "snapshot", text: "ok", refCount: 0, truncated: false } };
        if (op.op === "wait") return { ok: true, data: { kind: "wait", description: "done" } };
        if (op.op === "get") return { ok: true, data: { kind: "get", value: "- [A](https://a)" } };
        return { ok: true, data: { kind: "press", key: "Enter" } };
      }
    });
    const byName = (name: string) => tools.find((t) => t.name === name)!;

    const nav = await execTool(byName("browser_navigate"), { url: "https://a", snapshot: true }) as { content: Array<{ text: string }> };
    expect(calls[0]).toEqual({ op: "navigate", url: "https://a", snapshot: true });
    expect(nav.content[0]!.text).toContain('@e1 <button> "Go"');

    const typed = await execTool(byName("browser_type"), { ref: "@e1", text: "query", submit: true }) as { content: Array<{ text: string }> };
    expect(calls[1]).toEqual({ op: "type", ref: "@e1", text: "query", mode: "fill", submit: true });
    expect(typed.content[0]!.text).toContain("已跳转到 https://b（结果页）");

    const clicked = await execTool(byName("browser_click"), { ref: "@e1" }) as { content: Array<{ text: string }> };
    expect(clicked.content[0]!.text).toContain("页面网络异常：HTTP 500");

    await execTool(byName("browser_snapshot"), { scope: "viewport", selector: "#modal", diff: true, includeText: false });
    expect(calls[3]).toEqual({ op: "snapshot", scope: "viewport", selector: "#modal", diff: true, includeText: false });

    await execTool(byName("browser_wait"), { what: "hidden", value: ".spinner", timeoutMs: 3000 });
    await execTool(byName("browser_wait"), { what: "text", value: "生成完成" });
    await execTool(byName("browser_wait"), { what: "networkIdle", value: "600" });
    expect(calls[4]).toEqual({ op: "wait", wait: { kind: "hidden", selector: ".spinner", timeoutMs: 3000 } });
    expect(calls[5]).toEqual({ op: "wait", wait: { kind: "text", text: "生成完成", timeoutMs: 15000 } });
    expect(calls[6]).toEqual({ op: "wait", wait: { kind: "networkIdle", idleMs: 600, timeoutMs: 15000 } });

    await execTool(byName("browser_get"), { what: "links", selector: "main" });
    expect(calls[7]).toEqual({ op: "get", what: "links", selector: "main" });
  });

  it("offers PRESS_ENTER in Jev when editable inputs exist, guards low-confidence risky actions, and aborts TYPE_TEXT if live URL changed", async () => {
    const page: JevObservePage = {
      url: "https://example.com/search",
      title: "搜索",
      pageText: "搜索",
      scroll: { y: 0, height: 800, viewH: 800, canDown: false },
      items: [
        { nodeId: 1, sig: "s1", role: "textbox", label: "搜索框", value: "苹果", editable: true, x: 10, y: 10 },
        { nodeId: 2, sig: "s2", role: "button", label: "永久删除全部数据", x: 10, y: 50 }
      ]
    };
    const space = buildActionSpace(page);
    expect(space.operations.PRESS_ENTER).toBeDefined();
    const ops = Object.keys(space.operations);
    const choice = (keys: string[], pick: string, conf = 1) => {
      const rest = keys.length > 1 ? (1 - conf) / (keys.length - 1) : 0;
      return { choice: pick, confidence: conf, probabilities: Object.fromEntries(keys.map((k) => [k, k === pick ? conf : rest])) };
    };

    // 1. 低置信度高风险删除按钮被刹车拦截
    const risky = resolveDecision({
      operation: choice(ops, "CLICK", 0.35),
      click_target: choice(Object.keys(space.targets.CLICK!), "2", 0.55)
    }, space);
    expect(lowConfidenceRiskReason(risky)).toContain("高风险操作");

    // 2. PRESS_ENTER 正确落到 jevAct({ kind: "press", key: "Enter" })
    const sent: BrowserAutomationRequest[] = [];
    let obs = 0;
    const deps: JevToolDeps = {
      settings: () => ({ enabled: true, baseUrl: "https://api.ts/v1", model: "jev-latest", textProvider: "p", textModel: "m", maxSteps: 10, autoPilot: true }),
      apiKey: () => "k",
      request: async (op): Promise<BrowserAutomationResult> => {
        sent.push(op);
        if (op.op === "jevObserve") {
          obs += 1;
          return { ok: true, data: { kind: "jevObserve", page: obs === 1 ? page : { ...page, url: "https://example.com/results" } } };
        }
        return { ok: true, data: { kind: "jevAct", description: "已按键：Enter" } };
      },
      callJev: async () => ({
        answers: obs === 1 ? { operation: choice(ops, "PRESS_ENTER") } : { operation: choice(ops, "DONE") },
        latencyMs: 5
      }),
      writeFieldText: async () => "x",
      wait: async () => undefined
    };
    const run1 = await runJevLoop(deps, "按回车搜索", 5, undefined);
    expect(run1.outcome).toBe("done");
    expect(sent.some((r) => r.op === "jevAct" && r.action.kind === "press" && r.action.key === "Enter")).toBe(true);

    // 3. writeFieldText 期间页面跳转 → 实时 URL 复核拦截，绝不硬塞输入
    const sent2: BrowserAutomationRequest[] = [];
    const deps2: JevToolDeps = {
      ...deps,
      request: async (op): Promise<BrowserAutomationResult> => {
        sent2.push(op);
        if (op.op === "jevObserve") return { ok: true, data: { kind: "jevObserve", page } };
        if (op.op === "get" && op.what === "url") return { ok: true, data: { kind: "get", value: "https://example.com/redirected" } };
        return { ok: true, data: { kind: "jevAct", description: "ok" } };
      },
      callJev: async () => ({
        answers: {
          operation: choice(ops, "TYPE_TEXT"),
          type_text_target: choice(Object.keys(space.targets.TYPE_TEXT!), "1")
        },
        latencyMs: 5
      }),
      writeFieldText: async () => "香蕉"
    };
    const run2 = await runJevLoop(deps2, "输入香蕉", 5, undefined);
    expect(run2.outcome).toBe("blocked");
    expect(run2.notice).toContain("生成字段值期间页面已变化");
    expect(sent2.some((r) => r.op === "jevAct")).toBe(false);
  });
});

describe("formatSnapshotLine select options formatting", () => {
  it("renders select options compactly while keeping lines without options unchanged", () => {
    const line = formatSnapshotLine({
      tag: "select",
      role: null,
      type: null,
      id: "city",
      cls: null,
      name: "城市",
      text: null,
      value: "bj",
      options: [{ value: "bj", label: "北京" }, { value: "sh", label: "上海" }],
      x: 1,
      y: 1
    }, 0);
    expect(line).toContain('选项=["bj":北京, "sh":上海]');
  });
});

describe("script-friendly DOM query locators (happy-dom)", () => {
  it("locates clickable elements by selector, text, and selector+text while skipping hidden duplicates", () => {
    const html = `
      <div class="wrapper"><button class="submit" style="display:none">提交订单</button></div>
      <div class="modal"><button id="real-submit" class="submit">提交订单</button><button id="other">取消</button></div>
      <section class="panel"><button id="panel-ok">确认</button></section>
      <section class="dialog"><button id="dialog-ok">确认</button></section>
    `;
    const bySelector = evalInDom<{ ok: boolean; description?: string }>(
      html,
      buildLocateScript({ kind: "query", selector: "button.submit" })
    );
    expect(bySelector.result.ok).toBe(true);
    expect(bySelector.result.description).toContain("#real-submit");

    const byText = evalInDom<{ ok: boolean; description?: string }>(
      html,
      buildLocateScript({ kind: "query", text: "提交订单" })
    );
    expect(byText.result.ok).toBe(true);
    expect(byText.result.description).toContain("#real-submit");

    const byBoth = evalInDom<{ ok: boolean; description?: string }>(
      html,
      buildLocateScript({ kind: "query", selector: ".dialog button", text: "确认" })
    );
    expect(byBoth.result.ok).toBe(true);
    expect(byBoth.result.description).toContain("#dialog-ok");
  });

  it("locates inputs by <label for> and selects by label in query mode", () => {
    const html = `
      <label for="work-email">工作邮箱</label>
      <input id="work-email" type="text" value="old@example.com" />
      <label for="city-select">所在城市</label>
      <select id="city-select"><option value="bj">北京</option><option value="sh">上海</option></select>
    `;
    const win = new Window({ url: "https://example.com/form", width: 1280, height: 800 });
    win.document.body.innerHTML = html;
    const proto = win.HTMLElement.prototype as unknown as { getBoundingClientRect: () => unknown };
    proto.getBoundingClientRect = () => ({ left: 10, top: 10, right: 130, bottom: 42, width: 120, height: 32, x: 10, y: 10, toJSON: () => ({}) });

    const runType = new Function("window", "document", "getComputedStyle", "HTMLInputElement", "HTMLTextAreaElement", "Event", `return (${buildTypeScript({ kind: "query", text: "工作邮箱", editableOnly: true }, "fill")});`);
    const typed = runType(win, win.document, win.getComputedStyle.bind(win), win.HTMLInputElement, win.HTMLTextAreaElement, win.Event) as { ok: boolean; description?: string; cleared?: boolean };
    expect(typed.ok).toBe(true);
    expect(typed.description).toContain("#work-email");
    expect(typed.cleared).toBe(true);

    const runSelect = new Function("window", "document", "getComputedStyle", "Event", `return (${buildSelectScript({ kind: "query", text: "所在城市", tagFilter: "select" }, ["上海"])});`);
    const selected = runSelect(win, win.document, win.getComputedStyle.bind(win), win.Event) as { ok: boolean; description?: string };
    expect(selected.ok).toBe(true);
    expect(selected.description).toContain("#city-select");
    expect((win.document.getElementById("city-select") as unknown as { value: string }).value).toBe("sh");
  });
});

interface FakeHandoffContents extends EventEmitter {
  url: string;
  loading: boolean;
  isDestroyed: () => boolean;
  isLoading: () => boolean;
  getURL: () => string;
  debugger: {
    isAttached: () => boolean;
    attach: () => void;
    detach: () => void;
    on: () => void;
    sendCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  };
}

function createHandoffHarness(controllers: BrowserAutomationController[]) {
  const tabs = new Map<string, { state: BrowserPreviewState; contents: FakeHandoffContents }>();
  const bgOwned = new Set<string>();
  const reveals: Array<{ tabId: string; reveal?: string }> = [];
  const holds: Array<{ sessionKey: string; held: boolean }> = [];
  const handoffUpdates: Array<{ tabId: string; handoff?: BrowserHandoffState }> = [];
  let navigateCount = 0;

  const addTab = (id: string, url: string, opts?: { title?: string; background?: boolean; attached?: boolean }) => {
    const emitter = new EventEmitter() as FakeHandoffContents;
    emitter.url = url;
    emitter.loading = false;
    emitter.isDestroyed = () => false;
    emitter.isLoading = () => emitter.loading;
    emitter.getURL = () => emitter.url;
    emitter.debugger = {
      isAttached: () => true,
      attach: () => undefined,
      detach: () => undefined,
      on: () => undefined,
      sendCommand: async (method) => {
        if (method === "Runtime.evaluate") {
          return { result: { value: { url: emitter.url, title: opts?.title ?? "Page", pageText: "正文", items: [], truncated: false } } };
        }
        return {};
      }
    };
    if (opts?.background) bgOwned.add(id);
    tabs.set(id, {
      state: {
        attached: opts?.attached ?? true,
        url,
        title: opts?.title ?? "Page",
        loading: false,
        canGoBack: false,
        canGoForward: false,
        ...(opts?.background ? { backgroundOwned: true, background: true } : {})
      },
      contents: emitter
    });
  };

  addTab("default", "about:blank", { title: "Blank", attached: false });

  const preview = {
    tabIds: () => [...tabs.keys()],
    foregroundTab: () => "default",
    snapshot: (id: string): BrowserPreviewState => tabs.get(id)?.state ?? { attached: false, url: "", title: "", loading: false, canGoBack: false, canGoForward: false },
    webContentsFor: (id: string) => tabs.get(id)?.contents as unknown as WebContents | undefined,
    ensurePageReady: async () => undefined,
    ensureTab: (id: string, opts?: { background?: boolean }) => { addTab(id, "about:blank", { background: opts?.background }); },
    isTabRendered: (id: string) => tabs.has(id) && !bgOwned.has(id),
    isTabBackgroundOwned: (id: string) => bgOwned.has(id),
    isTabBackgroundHosted: (id: string) => bgOwned.has(id),
    setAutomating: (id: string, description?: string) => {
      const t = tabs.get(id);
      if (t) t.state = { ...t.state, automating: description };
    },
    setHandoff: (id: string, handoff?: BrowserHandoffState) => {
      const t = tabs.get(id);
      if (t) t.state = { ...t.state, handoff };
      handoffUpdates.push({ tabId: id, handoff });
    },
    handle: async (cmd: { type: string; tabId?: string; url?: string }) => {
      const id = cmd.tabId ?? "default";
      if (cmd.type === "navigate" && cmd.url) {
        navigateCount += 1;
        const t = tabs.get(id);
        if (t) {
          t.contents.url = cmd.url;
          t.state = { ...t.state, attached: true, url: cmd.url, title: `Nav-${navigateCount}` };
        }
      }
      if (cmd.type === "close") tabs.delete(id);
      return preview.snapshot(id);
    },
    awaitDownloadsSettled: async () => undefined
  } as unknown as BrowserPreviewController;

  const controller = new BrowserAutomationController(
    preview,
    (tabId, reveal) => { reveals.push({ tabId, reveal }); },
    undefined,
    undefined,
    (sessionKey, held) => { holds.push({ sessionKey, held }); }
  );
  controllers.push(controller);
  return { controller, tabs, addTab, reveals, holds, handoffUpdates, getNavigateCount: () => navigateCount };
}

describe("tab reuse and human handoff/takeover lifecycle", () => {
  const controllers: BrowserAutomationController[] = [];
  afterEach(() => {
    while (controllers.length > 0) controllers.pop()!.dispose();
  });

  it("normalizes URLs for reuse and reuses matching unbound foreground tabs without reloading", async () => {
    expect(canonicalReuseUrl("https://Example.COM/app/?a=1#section")).toBe("https://example.com/app?a=1");
    expect(canonicalReuseUrl("https://example.com/app/#/orders")).toBe("https://example.com/app#/orders");

    const h = createHandoffHarness(controllers);
    h.addTab("existing-fg", "https://example.com/orders/", { title: "Orders" });
    h.addTab("bg-only", "https://example.com/secret", { title: "Secret", background: true });

    const reused = await h.controller.handle("s1", { op: "navigate", url: "https://example.com/orders", reuse: true });
    expect(reused.ok).toBe(true);
    if (reused.ok && reused.data.kind === "navigate") {
      expect(reused.data.reused).toBe(true);
    }
    expect(h.getNavigateCount()).toBe(0);

    // 另一会话不会抢占 s1 已绑定的 existing-fg，而是走自己独立导航
    const other = await h.controller.handle("s2", { op: "navigate", url: "https://example.com/orders", reuse: true });
    expect(other.ok).toBe(true);
    expect(h.getNavigateCount()).toBe(1);

    // 前台会话不会复用后台专属标签
    const noStealBg = await h.controller.handle("s3", { op: "navigate", url: "https://example.com/secret", reuse: true });
    expect(noStealBg.ok).toBe(true);
    expect(h.getNavigateCount()).toBe(2);
  });

  it("reveals tab on handoff, resumes via user click or matching resumeUrl, and cancels cleanly", async () => {
    const h = createHandoffHarness(controllers);
    const tab = h.tabs.get("default")!;
    tab.contents.url = "https://example.com/login";
    tab.state = { ...tab.state, url: "https://example.com/login", title: "Login" };

    // 1. 用户手动交回
    const p1 = h.controller.handle("s1", { op: "handoff", reason: "请扫码登录" });
    await vi.waitFor(() => {
      expect(tab.state.handoff?.mode).toBe("delegated");
    });
    expect(h.reveals.some((r) => r.tabId === "default" && r.reveal === "force")).toBe(true);
    expect(tab.state.handoff?.reason).toBe("请扫码登录");
    h.controller.resumeTab("default");
    const r1 = await p1;
    expect(r1.ok).toBe(true);
    if (r1.ok && r1.data.kind === "handoff") {
      expect(r1.data.resumedBy).toBe("user");
      expect(r1.data.snapshotText).toContain("正文");
    }
    expect(tab.state.handoff).toBeUndefined();

    // 2. resumeUrl 自动交回（忽略初始 URL）
    const p2 = h.controller.handle("s1", { op: "handoff", reason: "完成登录", resumeUrl: "https://example.com/*" });
    await vi.waitFor(() => {
      expect(tab.state.handoff?.reason).toBe("完成登录");
    });
    tab.contents.emit("did-navigate"); // 仍停留在 initialUrl -> 不应误触发
    tab.contents.url = "https://example.com/dashboard";
    tab.state = { ...tab.state, url: "https://example.com/dashboard", title: "Dash" };
    tab.contents.emit("did-navigate");
    const r2 = await p2;
    expect(r2.ok).toBe(true);
    if (r2.ok && r2.data.kind === "handoff") {
      expect(r2.data.resumedBy).toBe("url");
      expect(r2.data.url).toBe("https://example.com/dashboard");
    }

    // 3. 取消 handoff
    const p3 = h.controller.handle("s1", { op: "handoff", reason: "等待验证码" });
    await vi.waitFor(() => {
      expect(tab.state.handoff?.reason).toBe("等待验证码");
    });
    h.controller.cancelSession("s1");
    const r3 = await p3;
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.error).toContain("取消");
  });

  it("pauses queued AI operations during user takeover, notifies hold state, and attaches takeover notice on resume", async () => {
    const h = createHandoffHarness(controllers);
    await h.controller.handle("s1", { op: "attach" });
    h.controller.takeOverTab("default");
    expect(h.holds).toContainEqual({ sessionKey: "s1", held: true });
    expect(h.tabs.get("default")!.state.handoff?.mode).toBe("takeover");

    let settled = false;
    const pending = h.controller.handle("s1", { op: "get", what: "url" }).then((res) => {
      settled = true;
      return res;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    const tab = h.tabs.get("default")!;
    tab.contents.url = "https://example.com/after-takeover";
    tab.state = { ...tab.state, url: "https://example.com/after-takeover", title: "After" };
    h.controller.resumeTab("default");

    const res = await pending;
    expect(h.holds).toContainEqual({ sessionKey: "s1", held: false });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.notices?.some((n) => n.kind === "takeover" && n.url === "https://example.com/after-takeover")).toBe(true);
    }
  });

  it("uses independent pop-out window for handoff without forcing main-panel reveal, and auto-closes on resume", async () => {
    const h = createHandoffHarness(controllers);
    const popoutCalls: Array<{ op: "open" | "close"; tabId: string; opts?: unknown }> = [];
    const previewAny = (h.controller as unknown as { preview: Record<string, unknown> }).preview;
    previewAny.openPopout = (tabId: string, opts?: unknown) => {
      popoutCalls.push({ op: "open", tabId, opts });
      return true;
    };
    previewAny.closePopout = (tabId: string, opts?: unknown) => {
      popoutCalls.push({ op: "close", tabId, opts });
      return true;
    };

    h.addTab("pi-browser-bg", "https://sso.example.com/qr", { title: "QR Login", background: true });
    h.reveals.length = 0;

    const handoffPromise = h.controller.handle("bg-master", { op: "handoff", reason: "总控后台需要扫码" }, { background: true });
    await vi.waitFor(() => {
      expect(popoutCalls.some((c) => c.op === "open" && (c.opts as { reason?: string })?.reason === "handoff")).toBe(true);
    });
    // 独立弹窗成功打开后，不得强行把主窗口/总控预览面板顶出来
    expect(h.reveals).toHaveLength(0);
    const poppedTabId = popoutCalls[0]!.tabId;
    expect(poppedTabId).toBeTruthy();

    h.controller.resumeTab(poppedTabId);
    const result = await handoffPromise;
    expect(result.ok).toBe(true);
    expect(popoutCalls).toContainEqual({ op: "close", tabId: poppedTabId, opts: { onlyIfReason: "handoff" } });
    expect(h.tabs.get("pi-browser-bg")!.state.url).toBe("https://sso.example.com/qr");
  });
});

describe("anti-scroll snapshot metrics, horizontal scroll, sticky-header nudge, and scaled screenshot clarity", () => {
  const controllers: BrowserAutomationController[] = [];
  afterEach(() => {
    for (const c of controllers) c.dispose();
    controllers.length = 0;
  });

  it("reports viewport/scroll metrics and offscreen directions in snapshot without polluting elementSignature", () => {
    const { result } = evalInDom<{
      viewport?: { width: number; height: number; scrollY: number; scrollHeight: number; viewH: number; scrollX: number; scrollWidth: number; viewW: number };
      items: Array<import("./browser-automation.js").SnapshotElement>;
    }>(
      `<button id="top-btn">顶部按钮</button><button id="far-btn">底部按钮</button>`,
      buildSnapshotScript(50, 1000),
      (win) => {
        const far = win.document.getElementById("far-btn") as unknown as { getBoundingClientRect: () => unknown };
        far.getBoundingClientRect = () => ({ left: 20, top: 1400, right: 140, bottom: 1432, width: 120, height: 32, x: 20, y: 1400 });
        Object.defineProperty(win.document.documentElement, "scrollHeight", { value: 2400, configurable: true });
        Object.defineProperty(win.document.documentElement, "scrollWidth", { value: 1800, configurable: true });
      }
    );
    expect(result.viewport).toMatchObject({ width: 1280, height: 800, scrollHeight: 2400, scrollWidth: 1800 });
    const vpLine = formatSnapshotViewport(result.viewport);
    expect(vpLine).toContain("【视口】1280×800");
    expect(vpLine).toContain("纵向 0–800/2400px (33%)");
    expect(vpLine).toContain("横向 0–1280/1800px (溢出 +520px)");

    const topItem = result.items.find((i) => i.id === "top-btn")!;
    const farItem = result.items.find((i) => i.id === "far-btn")!;
    expect(topItem.offscreen).toBeNull();
    expect(farItem.offscreen).toBe("below");
    expect(formatSnapshotLine(farItem, 1)).toContain("[视口下]");
    // offscreen 不参与 elementSignature：滚进视口后签名不变
    expect(elementSignature({ ...farItem, offscreen: null })).toBe(elementSignature(farItem));
  });

  it("scrolls horizontal SPA containers on left/right with progress reporting", () => {
    const { result } = evalInDom<{ ok: boolean; description: string }>(
      `<div id="wide-table" style="overflow-x:auto;height:300px;width:600px"><table><tr><td>wide</td></tr></table></div>`,
      buildScrollScript("right", 400),
      (win) => {
        (win as unknown as { scrollBy: () => void }).scrollBy = () => undefined;
        const wrap = win.document.getElementById("wide-table") as unknown as {
          scrollWidth: number;
          clientWidth: number;
          scrollLeft: number;
          scrollBy: (x: number, y: number) => void;
          getBoundingClientRect: () => unknown;
        };
        Object.defineProperty(wrap, "scrollWidth", { value: 1600, configurable: true });
        Object.defineProperty(wrap, "clientWidth", { value: 600, configurable: true });
        wrap.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 300, width: 600, height: 300, x: 0, y: 0 });
        wrap.scrollLeft = 0;
        wrap.scrollBy = (x: number) => { wrap.scrollLeft += x; };
      }
    );
    expect(result.ok).toBe(true);
    expect(result.description).toContain("容器横向滚动（div#wide-table）");
    expect(result.description).toContain("0 → 400 / 1600px");
    expect(result.description).toContain("63%");
  });

  it("nudges past a fixed top header covering the target element instead of failing immediately", () => {
    const { win } = evalInDom(
      `<header id="sticky-nav" style="position:fixed;top:0;left:0;width:1280px;height:64px">导航</header><button id="target-btn">保存</button>`,
      buildSnapshotScript(50, 1000)
    );
    let scrollY = 300;
    let scrolledDelta = 0;
    Object.defineProperty(win, "scrollY", { get: () => scrollY, configurable: true });
    (win as unknown as { scrollBy: (x: number, y: number) => void }).scrollBy = (_x, y) => {
      scrolledDelta += y;
      scrollY = Math.max(0, scrollY + y);
    };
    const header = win.document.getElementById("sticky-nav") as unknown as { getBoundingClientRect: () => unknown };
    const btn = win.document.getElementById("target-btn") as unknown as {
      getBoundingClientRect: () => unknown;
      scrollIntoView: () => void;
    };
    btn.scrollIntoView = () => undefined;
    header.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 64, width: 1280, height: 64, x: 0, y: 0 });
    btn.getBoundingClientRect = () => {
      // 滚走后按钮下移离开 64px 顶栏遮挡区
      const top = scrolledDelta < 0 ? 110 : 30;
      return { left: 20, top, right: 140, bottom: top + 32, width: 120, height: 32, x: 20, y: top };
    };
    (win.document as unknown as { elementFromPoint: (x: number, y: number) => unknown }).elementFromPoint = (_x, y) => (
      y <= 64 ? win.document.getElementById("sticky-nav") : win.document.getElementById("target-btn")
    );

    const runLocate = new Function("window", "document", "innerWidth", "innerHeight", "getComputedStyle", `return (${buildLocateScript({ kind: "query", selector: "#target-btn" })});`);
    const located = runLocate(win, win.document, 1280, 800, win.getComputedStyle.bind(win)) as { ok: boolean; y?: number };
    expect(located.ok).toBe(true);
    expect(scrolledDelta).toBeLessThan(0);
    expect(located.y).toBeGreaterThan(64);
  });

  it("compensates screenshot clarity via logical CSS viewport clip when narrow sidebar scales emulation below 0.95", async () => {
    const cdpCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const fakeContents = {
      isDestroyed: () => false,
      getURL: () => "https://oa.example.com/",
      getTitle: () => "OA",
      debugger: {
        isAttached: () => true,
        attach: () => undefined,
        on: () => undefined,
        sendCommand: async (method: string, params?: Record<string, unknown>) => {
          cdpCalls.push({ method, params });
          if (method === "Runtime.evaluate") {
            return { result: { value: { x: 0, y: 120, width: 1280, height: 960 } } };
          }
          if (method === "Page.captureScreenshot") {
            return { data: Buffer.from("fake-png").toString("base64") };
          }
          return {};
        }
      }
    };
    const preview = {
      tabIds: () => ["pi-browser-scaled"],
      foregroundTab: () => "pi-browser-scaled",
      ensureTab: () => undefined,
      ensurePageReady: async () => undefined,
      webContentsFor: () => fakeContents as unknown as WebContents,
      snapshot: () => ({ attached: true, url: "https://oa.example.com/", title: "OA", loading: false, canGoBack: false, canGoForward: false }),
      isTabRendered: () => true,
      isWindowRenderable: () => true,
      inputScaleFor: () => 0.4,
      setAutomating: () => undefined,
      handle: async () => ({ attached: true, url: "https://oa.example.com/", title: "OA", loading: false, canGoBack: false, canGoForward: false })
    } as unknown as BrowserPreviewController;

    const controller = new BrowserAutomationController(preview);
    controllers.push(controller);
    const res = await controller.handle("s-shot", { op: "screenshot" });
    expect(res.ok).toBe(true);
    const shotCall = cdpCalls.find((c) => c.method === "Page.captureScreenshot");
    expect(shotCall?.params).toMatchObject({
      captureBeyondViewport: true,
      clip: { x: 0, y: 120, width: 1280, height: 960, scale: 1 }
    });
    if (res.ok && res.data.kind === "screenshot") {
      expect(res.data.width).toBe(1280);
      expect(res.data.height).toBe(960);
    }
  });

  it("skips data-pi-ai-cursor overlay in snapshot/pageText, emits move→click cursor events, and hides cursor before screenshot", async () => {
    // 1. 快照与正文采集完全跳过 AI 光标宿主节点
    const { result } = evalInDom<{ pageText: string; items: Array<{ id: string | null }> }>(
      `<div data-pi-ai-cursor="1"><button id="ghost">AI 点击中</button></div><button id="real-btn">提交</button>`,
      buildSnapshotScript(50, 1000)
    );
    expect(result.items.some((i) => i.id === "real-btn")).toBe(true);
    expect(result.items.some((i) => i.id === "ghost")).toBe(false);
    expect(result.pageText).not.toContain("AI 点击中");

    // 2. click 依次派发 move → click，screenshot 在光标活跃时同步隐身防污染
    const cursorEvents: unknown[] = [];
    const evalExprs: string[] = [];
    let cursorActive = false;
    const fakeContents = {
      isDestroyed: () => false,
      getURL: () => "https://example.com/",
      getTitle: () => "Test",
      debugger: {
        isAttached: () => true,
        attach: () => undefined,
        on: () => undefined,
        sendCommand: async (method: string, params?: Record<string, unknown>) => {
          if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            evalExprs.push(expr);
            if (expr.includes("querySelectorAll('[data-pi-ai-cursor]')")) return { result: { value: true } };
            return {
              result: {
                value: {
                  ok: true,
                  x: 200,
                  y: 120,
                  rect: { x: 140, y: 104, width: 120, height: 32 },
                  signature: "button||||||提交|||||",
                  description: '<button> "提交"',
                  noDownloadControl: true
                }
              }
            };
          }
          if (method === "Page.captureScreenshot") {
            return { data: Buffer.from("fake-png").toString("base64") };
          }
          return {};
        }
      }
    };
    const preview = {
      tabIds: () => ["default"],
      foregroundTab: () => "default",
      ensureTab: () => undefined,
      ensurePageReady: async () => undefined,
      webContentsFor: () => fakeContents as unknown as WebContents,
      snapshot: () => ({ attached: true, url: "https://example.com/", title: "Test", loading: false, canGoBack: false, canGoForward: false }),
      isTabRendered: () => true,
      isWindowRenderable: () => true,
      emitAiCursor: (_tabId: string, ev: { kind: string }) => {
        cursorEvents.push(ev);
        if (ev.kind === "hide") { cursorActive = false; return false; }
        cursorActive = true;
        return false; // 返回 false 跳过测试内 120ms 滑行等待，保持单测毫秒级
      },
      hasActiveAiCursor: () => cursorActive,
      setAutomating: () => undefined,
      handle: async () => ({ attached: true, url: "https://example.com/", title: "Test", loading: false, canGoBack: false, canGoForward: false })
    } as unknown as BrowserPreviewController;

    const controller = new BrowserAutomationController(preview);
    controllers.push(controller);

    const clickRes = await controller.handle("s-cur", { op: "click", text: "提交" });
    expect(clickRes.ok).toBe(true);
    expect(cursorEvents).toMatchObject([
      { kind: "move", x: 200, y: 120, rect: { x: 140, y: 104, width: 120, height: 32 }, label: "AI 点击「提交」" },
      { kind: "click", x: 200, y: 120, rect: { x: 140, y: 104, width: 120, height: 32 }, label: "AI 点击「提交」" }
    ]);

    const shotRes = await controller.handle("s-cur", { op: "screenshot" });
    expect(shotRes.ok).toBe(true);
    expect(cursorEvents[cursorEvents.length - 1]).toEqual({ kind: "hide", immediate: true });
    expect(evalExprs.some((e) => e.includes("[data-pi-ai-cursor]") && e.includes("visibility = 'hidden'"))).toBe(true);
  });
});
