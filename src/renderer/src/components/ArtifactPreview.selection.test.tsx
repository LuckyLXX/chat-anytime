// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArtifactPreview } from "./ArtifactPreview";

vi.mock("./RichContent", () => ({
  CodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
  MarkdownPreviewContent: ({ content }: { content: string }) => <p>{content}</p>
}));
vi.mock("./MemoryPreview", () => ({ MemoryPreviewContent: () => null }));
vi.mock("./MarkdownOutline", () => ({ MarkdownOutline: () => null }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
const onSelectionSubmit = vi.fn(async () => undefined);
const onCloseTab = vi.fn();

beforeEach(() => {
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [{ left: 120, top: 160, right: 200, bottom: 180, width: 80, height: 20 }] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => ({ left: 120, top: 160, right: 200, bottom: 180, width: 80, height: 20 }) });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onSelectionSubmit.mockClear();
  onCloseTab.mockClear();
  act(() => root.render(<ArtifactPreview
    tabs={[{ id: "p1", target: { type: "plan", title: "计划 A", content: "要修改的内容" } }]}
    activeTabId="p1" onSelectTab={vi.fn()} onCloseTab={onCloseTab} onOpenArtifact={vi.fn()}
    onSelectionSubmit={onSelectionSubmit}
  />));
  vi.spyOn(container.querySelector(".content-preview-body")!, "getBoundingClientRect").mockReturnValue({ left: 100, top: 50, right: 500, bottom: 450, width: 400, height: 400 } as DOMRect);
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("预览内容选区", () => {
  it("选中后出现按钮，输入意见提交时带上来源与原文", async () => {
    const paragraph = container.querySelector(".preview-markdown p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    act(() => paragraph.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 })));
    act(() => document.querySelector<HTMLButtonElement>(".preview-selection-trigger")!.click());
    const input = document.querySelector<HTMLInputElement>(".preview-selection-popover input")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => { setter.call(input, "修改"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(onSelectionSubmit).toHaveBeenCalledWith({ source: "计划 A", text: "要修改的内容" }, "修改");
  });

  it("输入框里的 Escape 不关闭预览标签", () => {
    const composer = document.createElement("textarea");
    composer.className = "composer";
    container.appendChild(composer);
    composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onCloseTab).not.toHaveBeenCalled();
  });

  it("普通右键不被拦截", () => {
    const paragraph = container.querySelector(".preview-markdown p")!;
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => paragraph.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
  });

  it("Diff 行级批注支持单行与 Shift+点击范围选择并提交真实 hunk 行号", async () => {
    const onAdd = vi.fn();
    const patch = [
      "@@ -10,2 +20,3 @@ function demo() {",
      " const a = 1;",
      "+const b = 2;",
      "+const c = 3;"
    ].join("\n");
    await act(async () => {
      await import("./DiffView");
      root.render(<ArtifactPreview
        tabs={[{ id: "d1", target: { type: "diff", title: "demo.ts", path: "src/demo.ts", patch } }]}
        activeTabId="d1" onSelectTab={vi.fn()} onCloseTab={onCloseTab} onOpenArtifact={vi.fn()}
        onSelectionSubmit={onSelectionSubmit}
        onAddReviewAnnotation={onAdd}
      />);
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(container.querySelectorAll(".diff-review-add-btn").length).toBe(3);
    });
    const addButtons = Array.from(container.querySelectorAll<HTMLButtonElement>(".diff-review-add-btn"));

    // 点击第 2 行（newLine=21），再 Shift+点击第 3 行（newLine=22）
    act(() => addButtons[1]!.click());
    act(() => addButtons[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));

    const ta = container.querySelector<HTMLTextAreaElement>(".diff-review-editor textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => { setter.call(ta, "合并这两行"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    act(() => container.querySelector<HTMLButtonElement>(".diff-review-editor-actions button.primary")!.click());

    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({
      kind: "diff",
      tabId: "d1",
      source: "src/demo.ts",
      anchor: "demo.ts:L21–L22",
      lineStart: 21,
      lineEnd: 22,
      lineSide: "new",
      note: "合并这两行"
    }));
  });

  it("底部批注篮支持零占位、展开查看 Prompt、行内编辑删除、失败保留与撤销恢复", async () => {
    const sample = [
      {
        id: "r1",
        kind: "selection" as const,
        tabId: "p1",
        source: "计划 A",
        anchor: "计划 A · 选区",
        excerpt: "要修改的内容",
        note: "调整措辞",
        createdAt: 1
      }
    ];
    const onUpdate = vi.fn();
    const onDelete = vi.fn();
    const onUndo = vi.fn();
    const onSendAll = vi.fn(async () => { throw new Error("网络超时"); });

    // 空态零渲染
    act(() => root.render(<ArtifactPreview
      tabs={[{ id: "p1", target: { type: "plan", title: "计划 A", content: "要修改的内容" } }]}
      activeTabId="p1" onSelectTab={vi.fn()} onCloseTab={onCloseTab} onOpenArtifact={vi.fn()}
      reviewAnnotations={[]}
    />));
    expect(container.querySelector(".review-tray")).toBeNull();

    // 有批注时渲染收起态汇总条，标签显示批注角标
    act(() => root.render(<ArtifactPreview
      tabs={[{ id: "p1", target: { type: "plan", title: "计划 A", content: "要修改的内容" } }]}
      activeTabId="p1" onSelectTab={vi.fn()} onCloseTab={onCloseTab} onOpenArtifact={vi.fn()}
      reviewAnnotations={sample}
      onUpdateReviewAnnotation={onUpdate}
      onDeleteReviewAnnotation={onDelete}
      onSendReviewAnnotations={onSendAll}
      onInsertReviewAnnotations={vi.fn()}
    />));
    expect(container.querySelector(".preview-tab-review-badge")?.textContent).toBe("1");
    expect(container.querySelector(".review-tray-send-btn")?.textContent).toContain("直接发送 (1)");
    expect(container.querySelector(".review-tray-insert-btn")?.textContent).toBe("填入");

    // 展开编辑并切换 Prompt 视图
    act(() => container.querySelector<HTMLButtonElement>(".review-tray-toggle")!.click());
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="编辑批注"]')!.click());
    const editTa = container.querySelector<HTMLTextAreaElement>(".review-tray-edit-box textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => { setter.call(editTa, "更新后的意见"); editTa.dispatchEvent(new Event("input", { bubbles: true })); });
    act(() => container.querySelector<HTMLButtonElement>(".review-tray-edit-actions button.primary")!.click());
    expect(onUpdate).toHaveBeenCalledWith("r1", "更新后的意见");

    act(() => container.querySelector<HTMLButtonElement>(".review-tray-tabs button:nth-child(2)")!.click());
    expect(container.querySelector(".review-tray-prompt-pre")?.textContent).toContain("### 计划 A");

    // 直接发送失败时保留抽屉并展示错误
    await act(async () => {
      container.querySelector<HTMLButtonElement>(".review-tray-send-btn")!.click();
      await Promise.resolve();
    });
    expect(container.querySelector(".review-tray-error")?.textContent).toContain("网络超时");
    expect(container.querySelector(".review-tray")).not.toBeNull();

    // 删除按钮回调
    act(() => container.querySelector<HTMLButtonElement>(".review-tray-tabs button:nth-child(1)")!.click());
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="删除批注"]')!.click());
    expect(onDelete).toHaveBeenCalledWith("r1");

    // 撤销提示条
    act(() => root.render(<ArtifactPreview
      tabs={[{ id: "p1", target: { type: "plan", title: "计划 A", content: "要修改的内容" } }]}
      activeTabId="p1" onSelectTab={vi.fn()} onCloseTab={onCloseTab} onOpenArtifact={vi.fn()}
      reviewAnnotations={[]}
      reviewUndoMessage="已发送 1 条批注并清空批注篮"
      onUndoReviewAnnotations={onUndo}
    />));
    act(() => container.querySelector<HTMLButtonElement>(".review-tray-undo-btn")!.click());
    expect(onUndo).toHaveBeenCalledOnce();
  });
});
