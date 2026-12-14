// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactPreview, type PreviewTab } from "./ArtifactPreview";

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
});
