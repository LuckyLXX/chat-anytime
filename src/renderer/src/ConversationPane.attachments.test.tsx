// @vitest-environment happy-dom
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentImportRequest, AttachmentImportOutcome, RuntimeSnapshot } from "../../shared/protocol";
import { ConversationPane, type PaneComposerApi } from "./ConversationPane";
import { useDesktopStore } from "./store";

/**
 * 附件不挑来源（2026-11-30 用户报告）：输入框加号 / 拖拽 / Ctrl+V 上传附件时，
 * 从别目录、别工作区选的文件被「不是本工作区的附件」拦掉。约定是——有磁盘路径的文件
 * 一律交给主进程导入（工作区外的复制进目标工作区），渲染端不再按归属拦截。
 *
 * 这里钉三件事：① 拖拽外部路径走 importAttachments 且参数带绝对路径 + 当前工作区；
 * ② 粘贴同一口径；③ 侧栏文件树「添加到聊天」（来源工作区可不同）走 workspaceFiles。
 */

const noop = (): void => undefined;

function snapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    agentId: "default",
    agentName: "默认助手",
    thinkingLevel: "medium",
    busy: false,
    status: "",
    sessionId: "session-a",
    workspace: "D:/w",
    messages: [],
    executions: [],
    queuedMessages: [],
    backgroundProcesses: [],
    sessions: [],
    recentWorkspaces: [],
    ...overrides
  };
}

const importedAttachment: AttachmentImportOutcome = {
  attachments: [{ kind: "file", name: "外部文件.txt", path: ".pidesktop/attachments/0123456789abcdef-外部文件.txt", relativePath: ".pidesktop/attachments/0123456789abcdef-外部文件.txt", size: 5 }],
  errors: []
};

let container: HTMLDivElement;
let importAttachments: ReturnType<typeof vi.fn>;
let pathsByFileName: Record<string, string>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = globalThis as unknown as { ResizeObserver?: unknown; IntersectionObserver?: unknown; window: unknown };
  host.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  host.IntersectionObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] {
      return [];
    }
  };
  host.window ??= host;
  // getPathForFile 只对「真磁盘文件」返回路径，剪贴板位图返回空串——与 webUtils 行为一致。
  pathsByFileName = { "外部文件.txt": "D:/另一个目录/外部文件.txt" };
  importAttachments = vi.fn(async (request: AttachmentImportRequest): Promise<AttachmentImportOutcome> => {
    expect(request.paths ?? request.workspaceFiles).toBeTruthy();
    return importedAttachment;
  });
  (host as { piDesktop?: unknown }).piDesktop = {
    send: async () => undefined,
    searchWorkspaceFiles: async () => ({ entries: [] }),
    onRuntimeMessage: () => () => undefined,
    getPathForFile: (file: File) => pathsByFileName[file.name] ?? "",
    importAttachments
  };
  useDesktopStore.setState({
    ready: true,
    snapshot: snapshot(),
    paneStates: {},
    parkedPanels: {},
    error: undefined,
    commandError: undefined
  });
});

afterEach(() => {
  container.remove();
});

function pane(sessionId: string, capture?: (api: PaneComposerApi) => void): ReactElement {
  return (
    <ConversationPane
      sessionId={sessionId}
      focused
      onNewSession={noop}
      onOpenArtifact={noop}
      onOpenFile={noop}
      onOpenDiff={noop}
      onOpenPlanDetail={noop}
      onOpenMemoryTopic={noop}
      onActionError={noop}
      registerComposerApi={(api) => {
        if (api && capture) capture(api);
      }}
    />
  );
}

function render(capture?: (api: PaneComposerApi) => void, sessionId = "session-a"): { root: ReturnType<typeof createRoot> } {
  const root = createRoot(container);
  act(() => {
    root.render(pane(sessionId, capture));
  });
  return { root };
}

function attachmentChips(): string {
  return Array.from(container.querySelectorAll(".attachment-chip")).map((chip) => chip.textContent ?? "").join("|");
}

function attachmentError(): string {
  return container.querySelector(".attachment-error")?.textContent ?? "";
}

/**
 * 等到条件成立再断言（最多 3s）。
 *
 * 粘贴链路里 FileReader 读位图是宏任务，固定 `setTimeout(20)` 在 CI 高并发下会被
 * 事件循环滞后拖过（2026-12-10 CI 红：20ms 后 importAttachments 还没被调用）。
 * 这里按真实状态轮询，不放大超时也不会假绿。
 */
async function flushUntil(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

describe("附件来源不受工作区限制", () => {
  it("拖拽别的目录里的文件：走统一导入，不再提示「不在当前工作区内」", async () => {
    const { root } = render();
    const file = new File(["hello"], "外部文件.txt", { type: "text/plain" });
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });

    await act(async () => {
      container.querySelector("form")?.dispatchEvent(drop);
      await Promise.resolve();
    });

    expect(importAttachments).toHaveBeenCalledWith({ workspace: "D:/w", paths: ["D:/另一个目录/外部文件.txt"] });
    expect(attachmentChips()).toContain("外部文件.txt");
    expect(attachmentError()).not.toContain("工作区");
    act(() => root.unmount());
  });

  it("Ctrl+V 粘贴磁盘文件：同一口径导进来；没有路径的剪贴板位图仍内联为图片", async () => {
    const { root } = render();
    const editor = container.querySelector<HTMLElement>('[data-composer-input="true"]');
    if (!editor) throw new Error("找不到输入框");
    const diskFile = new File(["hello"], "外部文件.txt", { type: "text/plain" });
    const bitmap = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
    const paste = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    Object.defineProperty(paste, "clipboardData", { value: { files: [diskFile, bitmap], items: [], getData: () => "" } });

    await act(async () => {
      editor.dispatchEvent(paste);
    });
    // 等到位图也读完（chips 同时有磁盘文件与内联图片）再断言，避免时序抖动。
    await flushUntil(() => attachmentChips().includes("image.png"));

    expect(importAttachments).toHaveBeenCalledWith({ workspace: "D:/w", paths: ["D:/另一个目录/外部文件.txt"] });
    expect(attachmentChips()).toContain("外部文件.txt");
    // 剪贴板位图没有磁盘路径：走 FileReader 内联，不丢。
    expect(attachmentChips()).toContain("image.png");
    act(() => root.unmount());
  });

  it("侧栏文件树「添加到聊天」：来源工作区可以不是本格工作区", async () => {
    let captured: PaneComposerApi | undefined;
    const { root } = render((api) => {
      captured = api;
    });
    if (!captured) throw new Error("没有拿到输入框 API");

    await act(async () => {
      captured!.addWorkspaceFiles([{ workspace: "D:/别的工作区", relativePath: "notes.md" }]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(importAttachments).toHaveBeenCalledWith({ workspace: "D:/w", workspaceFiles: [{ workspace: "D:/别的工作区", relativePath: "notes.md" }] });
    expect(attachmentChips()).toContain("外部文件.txt");
    act(() => root.unmount());
  });

  it("切会话清空附件：上一格的文件附件不会跟到别的工作区会话里被运行时判越界", async () => {
    const { root } = render();
    const file = new File(["hello"], "外部文件.txt", { type: "text/plain" });
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });
    await act(async () => {
      container.querySelector("form")?.dispatchEvent(drop);
      await Promise.resolve();
    });
    expect(attachmentChips()).toContain("外部文件.txt");

    act(() => {
      useDesktopStore.setState({ snapshot: snapshot({ sessionId: "session-b", workspace: "D:/另一个工作区" }), paneStates: {}, parkedPanels: {} });
      root.render(pane("session-b"));
    });

    expect(attachmentChips()).toBe("");
    act(() => root.unmount());
  });

  it("粘贴超过阈值的长文本自动折叠为行内小文档附件，点击可展开编辑或就地展开为正文", async () => {
    const { root } = render();
    const editor = container.querySelector<HTMLElement>('[data-composer-input="true"]');
    if (!editor) throw new Error("找不到输入框");

    const longText = `支付清分需求文档\n${"细节说明内容。".repeat(90)}`;
    const paste = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    Object.defineProperty(paste, "clipboardData", { value: { files: [], items: [], getData: (type: string) => (type === "text/plain" ? longText : "") } });

    await act(async () => {
      editor.dispatchEvent(paste);
    });

    const chip = editor.querySelector<HTMLElement>('[data-composer-chip="true"][data-attachment-kind="text"]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain("支付清分需求文档");
    expect(chip?.textContent).toContain(`${longText.length}字`);

    // 点击行内小文档芯片 → 打开编辑弹窗
    await act(async () => {
      chip!.click();
    });
    const titleInput = document.body.querySelector<HTMLInputElement>('input[aria-label="文本附件标题"]');
    const contentEditor = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="粘贴文本内容"]');
    expect(titleInput?.value).toBe("支付清分需求文档");
    expect(contentEditor?.value).toBe(longText);

    // 修改标题和正文并保存 → 行内胶囊实时更新
    const setInputValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    await act(async () => {
      setInputValue(titleInput!, "改造清单 v2");
      setInputValue(contentEditor!, "更新后的短正文");
    });
    const saveBtn = Array.from(document.body.querySelectorAll("button")).find((btn) => btn.textContent?.includes("保存修改"));
    await act(async () => {
      saveBtn?.click();
    });
    expect(chip?.textContent).toContain("改造清单 v2");
    expect(chip?.textContent).toContain("7字");

    // 再次点击并选择「就地展开为正文」 → 芯片替换为纯文本
    await act(async () => {
      chip!.click();
    });
    const inlineBtn = Array.from(document.body.querySelectorAll("button")).find((btn) => btn.textContent?.includes("就地展开为正文"));
    await act(async () => {
      inlineBtn?.click();
    });
    expect(editor.querySelector('[data-attachment-kind="text"]')).toBeNull();
    expect(editor.textContent).toContain("更新后的短正文");

    act(() => root.unmount());
  });

  it("遵循 settings.pastedTextFold 自定义阈值与总开关", async () => {
    const prevSettings = useDesktopStore.getState().settings;
    useDesktopStore.setState({
      settings: { ...prevSettings, pastedTextFold: { enabled: true, charThreshold: 60, lineThreshold: 5 } }
    });
    const { root } = render();
    const editor = container.querySelector<HTMLElement>('[data-composer-input="true"]')!;

    const mediumText = `自定义阈值测试标题\n${"细节说明内容。".repeat(12)}`;
    const paste1 = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    Object.defineProperty(paste1, "clipboardData", { value: { files: [], items: [], getData: (type: string) => (type === "text/plain" ? mediumText : "") } });
    await act(async () => { editor.dispatchEvent(paste1); });
    expect(editor.querySelector('[data-attachment-kind="text"]')).not.toBeNull();

    // 关闭折叠开关 → 粘贴超长文本不再折叠，直接进正文
    act(() => {
      useDesktopStore.setState({
        settings: { ...prevSettings, pastedTextFold: { enabled: false } }
      });
    });
    const hugeRaw = "关闭开关后的长文本".repeat(80);
    const paste2 = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    Object.defineProperty(paste2, "clipboardData", { value: { files: [], items: [], getData: (type: string) => (type === "text/plain" ? hugeRaw : "") } });
    await act(async () => { editor.dispatchEvent(paste2); });
    expect(editor.querySelectorAll('[data-attachment-kind="text"]')).toHaveLength(1);
    expect(editor.textContent).toContain("关闭开关后的长文本");

    act(() => root.unmount());
    useDesktopStore.setState({ settings: prevSettings });
  });

  it("连续粘贴两张同名剪贴板截图时自动编号区分，且已发送消息气泡把图片与粘贴文本渲染为行内胶囊而非纯文本", async () => {
    const { root } = render();
    const editor = container.querySelector<HTMLElement>('[data-composer-input="true"]')!;

    const shot1 = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
    const shot2 = new File([new Uint8Array([4, 5, 6, 7])], "image.png", { type: "image/png" });
    const paste1 = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    Object.defineProperty(paste1, "clipboardData", { value: { files: [shot1], items: [], getData: () => "" } });
    const paste2 = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    Object.defineProperty(paste2, "clipboardData", { value: { files: [shot2], items: [], getData: () => "" } });

    await act(async () => { editor.dispatchEvent(paste1); });
    await flushUntil(() => attachmentChips().includes("image.png"));
    await act(async () => { editor.dispatchEvent(paste2); });
    await flushUntil(() => attachmentChips().includes("image-2.png"));

    expect(attachmentChips()).toContain("image.png");
    expect(attachmentChips()).toContain("image-2.png");

    // 渲染归一化后的已发送用户消息：图片与粘贴文本都应成为可点击行内胶囊，不露原始 `图片「...」` / `粘贴文本「...」` 字面量
    act(() => {
      useDesktopStore.setState({
        snapshot: snapshot({
          messages: [
            {
              id: "u-1",
              uuid: "u-1",
              role: "user",
              timestamp: 100,
              blocks: [
                { type: "text", text: "服务器清单 图片「image.png」 ，告警信息 图片「image-2.png」 ，结合 粘贴文本「演练说明」 排查原因" },
                { type: "image", mimeType: "image/png", data: "AQID" },
                { type: "image", mimeType: "image/png", data: "BAUGBw==" }
              ],
              imageAttachments: [
                { name: "image.png", relativePath: ".pidesktop/attachments/1111111111111111-image.png" },
                { name: "image-2.png", relativePath: ".pidesktop/attachments/2222222222222222-image-2.png" }
              ],
              pastedTexts: [
                { id: "pt-1", name: "演练说明", content: "故障注入时间：15:30" }
              ]
            }
          ]
        })
      });
    });

    const userText = container.querySelector(".message-user .user-text");
    expect(userText).not.toBeNull();
    expect(userText?.textContent).not.toContain("图片「");
    expect(userText?.textContent).not.toContain("粘贴文本「");
    const inlineImgChips = Array.from(userText!.querySelectorAll(".msg-chip.is-attachment-image"));
    expect(inlineImgChips.map((el) => el.textContent)).toEqual(["image.png", "image-2.png"]);
    const inlinePastedChip = userText!.querySelector<HTMLButtonElement>(".msg-chip.is-pasted-text");
    expect(inlinePastedChip?.textContent).toContain("演练说明");

    // 点击已发送气泡里的粘贴文本胶囊 → 打开只读预览弹窗
    await act(async () => { inlinePastedChip!.click(); });
    expect(document.body.querySelector(".text-attachment-modal-viewer")?.textContent).toBe("故障注入时间：15:30");

    act(() => root.unmount());
  });
});
