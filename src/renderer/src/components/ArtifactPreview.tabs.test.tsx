// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactPreview, type PreviewTab } from "./ArtifactPreview";
import { BrowserPreview } from "./BrowserPreview";
import { DockedPanelView } from "./DockedPanelView";
import { resolvePreviewKind } from "../lib/preview-kind";

vi.mock("./RichContent", () => ({
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  MarkdownPreviewContent: ({ content }: { content: string }) => <p>{content}</p>
}));
vi.mock("./MarkdownOutline", () => ({ MarkdownOutline: () => null }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const tabs: PreviewTab[] = [
  { id: "p1", target: { type: "plan", title: "计划一", content: "一" } },
  { id: "p2", target: { type: "plan", title: "计划二", content: "二" } },
  { id: "p3", target: { type: "plan", title: "计划三", content: "三" } },
  { id: "p4", target: { type: "plan", title: "计划四", content: "四" } }
];

let container: HTMLDivElement;
let root: Root;
const onSelectTab = vi.fn();
const onCloseTab = vi.fn();
const onCloseTabs = vi.fn();

function renderPreview(source: PreviewTab[], activeTabId: string): void {
  act(() => root.render(<ArtifactPreview tabs={source} activeTabId={activeTabId} onSelectTab={onSelectTab} onCloseTab={onCloseTab} onCloseTabs={onCloseTabs} onOpenArtifact={vi.fn()} />));
}

function tabElement(index: number): HTMLElement {
  const element = container.querySelectorAll<HTMLElement>(".preview-tab")[index];
  if (!element) throw new Error(`第 ${index} 个标签不存在`);
  return element;
}

function rightClickTab(index: number): void {
  act(() => {
    tabElement(index).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 40 }));
  });
}

function menuLabels(): string[] {
  return [...document.querySelectorAll<HTMLElement>(".context-menu .context-menu-label")].map((node) => node.textContent ?? "");
}

function clickMenuItem(label: string): void {
  const button = [...document.querySelectorAll<HTMLButtonElement>(".context-menu .context-menu-item")]
    .find((node) => node.querySelector(".context-menu-label")?.textContent === label);
  if (!button) throw new Error(`菜单项不存在：${label}（当前：${menuLabels().join(" / ")}）`);
  act(() => button.click());
}

function menuItemDisabled(label: string): boolean {
  const button = [...document.querySelectorAll<HTMLButtonElement>(".context-menu .context-menu-item")]
    .find((node) => node.querySelector(".context-menu-label")?.textContent === label);
  if (!button) throw new Error(`菜单项不存在：${label}`);
  return button.disabled;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onSelectTab.mockClear();
  onCloseTab.mockClear();
  onCloseTabs.mockClear();
  renderPreview(tabs, "p2");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.querySelectorAll(".context-menu-overlay").forEach((node) => node.remove());
});

describe("预览标签标准操作：右键菜单", () => {
  it("右键任意标签都弹出完整标签操作（不再只限文件标签）", () => {
    rightClickTab(2);
    expect(menuLabels()).toEqual(["关闭", "关闭其他", "关闭左侧", "关闭右侧", "全部关闭"]);
  });

  it("以右键点中的标签为参考关闭其他", () => {
    rightClickTab(2);
    clickMenuItem("关闭其他");
    expect(onCloseTabs).toHaveBeenCalledWith(["p1", "p2", "p4"]);
  });

  it("关闭左侧与关闭右侧按标签顺序切分", () => {
    rightClickTab(1);
    clickMenuItem("关闭左侧");
    expect(onCloseTabs).toHaveBeenLastCalledWith(["p1"]);

    rightClickTab(1);
    clickMenuItem("关闭右侧");
    expect(onCloseTabs).toHaveBeenLastCalledWith(["p3", "p4"]);

    rightClickTab(1);
    clickMenuItem("全部关闭");
    expect(onCloseTabs).toHaveBeenLastCalledWith(["p1", "p2", "p3", "p4"]);
  });

  it("关闭自己走批量入口（上层统一回收原生视图 / PTY）", () => {
    rightClickTab(0);
    clickMenuItem("关闭");
    expect(onCloseTabs).toHaveBeenCalledWith(["p1"]);
    expect(onCloseTab).not.toHaveBeenCalled();
  });

  it("首尾标签的不可用项置灰", () => {
    rightClickTab(0);
    expect(menuItemDisabled("关闭左侧")).toBe(true);
    expect(menuItemDisabled("关闭右侧")).toBe(false);

    act(() => document.body.querySelector<HTMLElement>(".context-menu-overlay")!.click());
    rightClickTab(3);
    expect(menuItemDisabled("关闭左侧")).toBe(false);
    expect(menuItemDisabled("关闭右侧")).toBe(true);
  });
});

describe("预览标签标准操作：中键与标签操作按钮", () => {
  it("中键点击标签即关闭", () => {
    act(() => {
      tabElement(2).dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    });
    expect(onCloseTabs).toHaveBeenCalledWith(["p3"]);
  });

  it("左键 / 右键不触发中键关闭", () => {
    act(() => {
      tabElement(0).dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 0 }));
    });
    expect(onCloseTabs).not.toHaveBeenCalled();
  });

  it("≥2 个标签时出现标签操作按钮，菜单以激活标签为参考且不重复「关闭」", () => {
    const button = container.querySelector<HTMLButtonElement>(".preview-tab-more");
    expect(button).not.toBeNull();
    act(() => button!.click());
    expect(menuLabels()).toEqual(["关闭其他", "关闭左侧", "关闭右侧", "全部关闭"]);
    clickMenuItem("关闭其他");
    expect(onCloseTabs).toHaveBeenCalledWith(["p1", "p3", "p4"]);
  });

  it("只剩一个标签时不给标签操作按钮", () => {
    renderPreview([tabs[1]!], "p2");
    expect(container.querySelector(".preview-tab-more")).toBeNull();
  });

  it("支持停靠微应用 panel-app 标签、钉选标记、专属动作按钮与 + 菜单入口", () => {
    const onTogglePin = vi.fn();
    const onReload = vi.fn();
    const onUndock = vi.fn();
    const onDock = vi.fn();
    const onCreate = vi.fn();
    const dockTab: PreviewTab = {
      id: "panel-app:git-manager",
      target: {
        type: "panel-app",
        appId: "git-manager",
        title: "Git 管理器",
        workspace: "D:/repo",
        entry: "works/git-manager/index.html"
      }
    };
    const appFixture = {
      id: "git-manager",
      title: "Git 管理器",
      kind: "panel" as const,
      workspace: "D:/repo",
      entry: "works/git-manager/index.html",
      createdAt: 1,
      updatedAt: 1
    };
    (globalThis as Record<string, unknown>).piDesktop = {
      galleryDockLayout: vi.fn().mockResolvedValue(undefined)
    };
    act(() => root.render(
      <ArtifactPreview
        tabs={[dockTab]}
        activeTabId={dockTab.id}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onCloseTabs={onCloseTabs}
        onOpenArtifact={vi.fn()}
        dockableApps={[appFixture]}
        pinnedPanelAppIds={new Set(["git-manager"])}
        onDockPanelApp={onDock}
        onTogglePinPanelApp={onTogglePin}
        onReloadPanelApp={onReload}
        onUndockPanelApp={onUndock}
        onCreateMicroApp={onCreate}
      />
    ));

    expect(container.querySelector(".docked-panel-view")).not.toBeNull();
    expect(container.querySelector(".preview-tab-pin")).not.toBeNull();

    const pinBtn = container.querySelector<HTMLButtonElement>('button[aria-label="取消钉选到此项目"]');
    const reloadBtn = container.querySelector<HTMLButtonElement>('button[aria-label="重新加载微应用"]');
    const undockBtn = container.querySelector<HTMLButtonElement>('button[aria-label="弹出独立窗口"]');
    expect(pinBtn).not.toBeNull();
    expect(reloadBtn).not.toBeNull();
    expect(undockBtn).not.toBeNull();

    act(() => pinBtn!.click());
    act(() => reloadBtn!.click());
    act(() => undockBtn!.click());
    expect(onTogglePin).toHaveBeenCalledWith("git-manager");
    expect(onReload).toHaveBeenCalledWith("git-manager");
    expect(onUndock).toHaveBeenCalledWith("git-manager");

    const addBtn = container.querySelector<HTMLButtonElement>(".preview-tab-add");
    act(() => addBtn!.click());
    const menuItems = [...container.querySelectorAll<HTMLButtonElement>(".preview-open-menu button")];
    const createBtn = menuItems.find((btn) => btn.textContent?.includes("为本项目生成微应用"));
    expect(createBtn).toBeDefined();
    act(() => createBtn!.click());
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it("emits data-preview-zone, data-preview-kind, data-part=preview-tab, and data-tab-active hooks", () => {
    act(() => root.render(<ArtifactPreview key="empty" tabs={[]} activeTabId="" onSelectTab={onSelectTab} onCloseTab={onCloseTab} onCloseTabs={onCloseTabs} onOpenArtifact={vi.fn()} />));
    const emptyPane = container.querySelector<HTMLElement>('[data-pane="preview"]');
    expect(emptyPane?.getAttribute("data-preview-kind")).toBe("empty");
    expect(container.querySelector('[data-preview-zone="empty"]')).not.toBeNull();
    expect(container.querySelector('[data-preview-zone="empty"] [data-part="preview-empty-card"]')).not.toBeNull();
    for (const control of ["preview-add-browser", "preview-add-file", "preview-add-terminal", "preview-add-ssh"]) {
      expect(container.querySelector(`[data-part="preview-empty-card"] [data-control="${control}"]`)).not.toBeNull();
    }

    const mixedTabs: PreviewTab[] = [
      { id: "m1", target: { type: "plan", title: "设计方案", content: "# Hi" } },
      { id: "m2", target: { type: "diff", title: "变更", patch: "@@ -1 +1 @@\n-a\n+b" } }
    ];
    act(() => root.render(<ArtifactPreview key="filled" tabs={mixedTabs} activeTabId="m1" onSelectTab={onSelectTab} onCloseTab={onCloseTab} onCloseTabs={onCloseTabs} onOpenArtifact={vi.fn()} />));
    const pane = container.querySelector<HTMLElement>('[data-pane="preview"]');
    expect(pane?.getAttribute("data-preview-kind")).toBe("markdown");
    expect(container.querySelector('[data-preview-zone="tabs"]')).not.toBeNull();
    expect(container.querySelector('[data-preview-zone="actions"]')).not.toBeNull();
    expect(container.querySelector('[data-preview-zone="body"]')).not.toBeNull();

    const tabNodes = [...container.querySelectorAll<HTMLElement>('[data-part="preview-tab"]')];
    expect(tabNodes).toHaveLength(2);
    expect(tabNodes[0]?.hasAttribute("data-tab-active")).toBe(true);
    expect(tabNodes[0]?.getAttribute("data-preview-kind")).toBe("markdown");
    expect(tabNodes[1]?.hasAttribute("data-tab-active")).toBe(false);
    expect(tabNodes[1]?.getAttribute("data-preview-kind")).toBe("diff");

    expect(resolvePreviewKind(undefined)).toBe("empty");
    expect(resolvePreviewKind({ type: "terminal" })).toBe("terminal");
    expect(resolvePreviewKind({ type: "ssh-terminal" })).toBe("ssh");
    expect(resolvePreviewKind({ type: "browser" })).toBe("browser");
    expect(resolvePreviewKind({ type: "file", file: { kind: "html", content: "<h1>ok</h1>" } })).toBe("artifact");
    expect(resolvePreviewKind({ type: "file", file: { kind: "html", content: "<h1>ok</h1>", truncated: true } })).toBe("code");
    expect(resolvePreviewKind({ type: "file", file: { kind: "pdf" } })).toBe("media");
    expect(resolvePreviewKind({ type: "loading" })).toBe("status");
  });
});

describe("native preview views under sidebar collapse/expand transition", () => {
  const emptyBrowserState = {
    attached: true,
    url: "https://chatgpt.com/c/demo",
    title: "ChatGPT",
    loading: false,
    canGoBack: false,
    canGoForward: false
  };

  function rectAt(left: number, top = 74, width = 700, height = 800): DOMRect {
    return {
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({})
    } as DOMRect;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("BrowserPreview settles bounds to final left after fixed-width slide-in and rapid suspend/resume", async () => {
    vi.useFakeTimers();
    const commands: Array<Record<string, unknown>> = [];
    const host = globalThis as unknown as {
      ResizeObserver?: unknown;
      window: { piDesktop?: unknown };
    };
    const prevRo = host.ResizeObserver;
    const prevDesktop = host.window.piDesktop;
    host.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    host.window.piDesktop = {
      browserPreview: vi.fn((cmd: Record<string, unknown>) => {
        commands.push(cmd);
        return Promise.resolve(emptyBrowserState);
      }),
      onBrowserPreviewState: vi.fn(() => () => {}),
      onBrowserElementPicked: vi.fn(() => () => {}),
      onBrowserTextSelected: vi.fn(() => () => {})
    };

    try {
      let currentLeft = 1280; // 刚展开时处于 translateX 过渡中途（只露出一小条）
      const origRect = HTMLElement.prototype.getBoundingClientRect;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("browser-preview-viewport")) return rectAt(currentLeft);
        return origRect.call(this);
      });

      await act(async () => { root.render(<BrowserPreview tabId="tab-1" suspended={false} />); });
      const boundsAfterMount = commands.filter((c) => c.type === "bounds");
      expect((boundsAfterMount.at(-1)?.bounds as { x: number })?.x).toBe(1280);

      // 面板以固定宽度滑到位，ResizeObserver 不会触发；祖先 transitionend + 追帧应把 x 落到 640
      currentLeft = 960;
      await act(async () => { vi.advanceTimersByTime(60); });
      currentLeft = 640;
      await act(async () => {
        container.dispatchEvent(new Event("transitionend", { bubbles: true }));
        vi.advanceTimersByTime(220);
      });
      const boundsAfterOpen = commands.filter((c) => c.type === "bounds");
      expect((boundsAfterOpen.at(-1)?.bounds as { x: number })?.x).toBe(640);

      // 快速重复折叠→展开（退场 180ms 内再次点击，组件未卸载，仅 suspended: true → false）
      currentLeft = 1040;
      await act(async () => { root.render(<BrowserPreview tabId="tab-1" suspended={true} />); });
      await act(async () => { root.render(<BrowserPreview tabId="tab-1" suspended={false} />); });
      currentLeft = 640;
      await act(async () => {
        container.dispatchEvent(new Event("transitionend", { bubbles: true }));
        vi.advanceTimersByTime(260);
      });
      const boundsAfterRapidToggle = commands.filter((c) => c.type === "bounds");
      expect((boundsAfterRapidToggle.at(-1)?.bounds as { x: number })?.x).toBe(640);

      await act(async () => { root.render(null); });
    } finally {
      host.ResizeObserver = prevRo;
      host.window.piDesktop = prevDesktop;
    }
  });

  it("DockedPanelView settles bounds to final left after fixed-width slide-in", async () => {
    vi.useFakeTimers();
    const calls: Array<Record<string, unknown>> = [];
    const host = globalThis as unknown as {
      ResizeObserver?: unknown;
      window: { piDesktop?: unknown };
    };
    const prevRo = host.ResizeObserver;
    const prevDesktop = host.window.piDesktop;
    host.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    host.window.piDesktop = {
      galleryDockLayout: vi.fn((payload: Record<string, unknown>) => {
        calls.push(payload);
        return Promise.resolve();
      })
    };

    try {
      let currentLeft = 1200;
      const origRect = HTMLElement.prototype.getBoundingClientRect;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("docked-panel-view")) return rectAt(currentLeft);
        return origRect.call(this);
      });

      await act(async () => { root.render(<DockedPanelView appId="app-1" title="测试面板" suspended={false} />); });
      expect((calls.at(-1)?.bounds as { x: number })?.x).toBe(1200);

      currentLeft = 640;
      await act(async () => {
        container.dispatchEvent(new Event("transitionend", { bubbles: true }));
        vi.advanceTimersByTime(260);
      });
      expect((calls.at(-1)?.bounds as { x: number })?.x).toBe(640);

      await act(async () => { root.render(null); });
    } finally {
      host.ResizeObserver = prevRo;
      host.window.piDesktop = prevDesktop;
    }
  });
});
