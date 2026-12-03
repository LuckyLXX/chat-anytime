// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, RuntimeSnapshot, ToolExecution, WorkspaceFileSearchEntry } from "../../shared/protocol";
import { ConversationPane, MessageView } from "./ConversationPane";
import { useDesktopStore } from "./store";

const noop = (): void => undefined;
const asyncNoop = async (): Promise<void> => undefined;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderMessage(
  message: ChatMessage,
  options: { executions?: ToolExecution[]; workspace?: string; onOpenFile?: (relativePath: string, workspace?: string) => void } = {}
): void {
  act(() => {
    root.render(
      <MessageView
        message={message}
        executions={options.executions ?? []}
        workspace={options.workspace ?? "D:/workspace"}
        onOpenArtifact={noop}
        onOpenFile={options.onOpenFile ?? noop}
        onOpenDiff={noop}
        onHtmlAction={noop}
        onCopy={noop}
        onEdit={noop}
        onRegenerate={noop}
        onShare={asyncNoop}
      />
    );
  });
}

describe("MessageView 气泡、文件附件卡、引用卡与工具目标摘要", () => {
  it("用户发送文件附件时渲染干净的附件卡片，不裸露系统提示词或哈希前缀", () => {
    const onOpenFile = vi.fn();
    const message: ChatMessage = {
      id: "u-file",
      uuid: "u-file",
      role: "user",
      timestamp: 1000,
      blocks: [{
        type: "text",
        text: [
          "请帮我检查这份方案",
          "",
          "项目文件附件（请使用 read 工具按需读取）：",
          "- .pidesktop/attachments/0123456789abcdef-架构方案.md",
          "- src/main.ts"
        ].join("\n")
      }]
    };
    renderMessage(message, { onOpenFile, workspace: "D:/repo" });

    expect(container.textContent).not.toContain("项目文件附件");
    expect(container.textContent).not.toContain("请使用 read 工具");
    expect(container.textContent).not.toContain("0123456789abcdef-");
    expect(container.querySelector(".user-text")?.textContent).toBe("请帮我检查这份方案");

    const cards = [...container.querySelectorAll<HTMLButtonElement>(".message-attachment-card")];
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain("架构方案.md");
    expect(cards[1]?.textContent).toContain("main.ts");

    act(() => { cards[0]?.click(); });
    expect(onOpenFile).toHaveBeenCalledWith(".pidesktop/attachments/0123456789abcdef-架构方案.md", "D:/repo");
  });

  it("纯图片排队消息的「（图片）」占位符不裸露在气泡正文中", () => {
    const message: ChatMessage = {
      id: "u-img",
      uuid: "u-img",
      role: "user",
      timestamp: 1000,
      blocks: [
        { type: "text", text: "（图片）" },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" }
      ]
    };
    renderMessage(message);

    expect(container.querySelector(".image-message")).not.toBeNull();
    expect(container.querySelector(".user-text")).toBeNull();
  });

  it("预览选区修改与浏览器元素拾取渲染为结构化折叠引用卡片", () => {
    const selectionMsg: ChatMessage = {
      id: "u-sel",
      uuid: "u-sel",
      role: "user",
      timestamp: 1000,
      blocks: [{
        type: "text",
        text: "【预览选区修改】\n来源：docs/spec.md\n\n选中内容：\n旧段落内容\n\n修改意见：\n精简成三点"
      }]
    };
    renderMessage(selectionMsg);
    expect(container.querySelector(".message-context-card.is-selection")?.textContent).toContain("选区修改");
    expect(container.querySelector(".message-context-card.is-selection")?.textContent).toContain("spec.md");
    expect(container.querySelector(".user-text")?.textContent).toBe("精简成三点");

    const pickMsg: ChatMessage = {
      id: "u-pick",
      uuid: "u-pick",
      role: "user",
      timestamp: 1001,
      blocks: [{
        type: "text",
        text: "【来自内置浏览器】\n页面：https://example.com\n元素：<button> \"提交\"\n\n内容：\n提交\n\n把这个按钮变蓝"
      }]
    };
    renderMessage(pickMsg);
    expect(container.querySelector(".message-context-card.is-browser")?.textContent).toContain("浏览器元素");
    expect(container.querySelector(".user-text")?.textContent).toBe("把这个按钮变蓝");
  });

  it("操作按钮位于气泡外层而非内部，避免气泡套按钮行", () => {
    const message: ChatMessage = {
      id: "u-act",
      uuid: "u-act",
      role: "user",
      timestamp: 1000,
      blocks: [{ type: "text", text: "你好" }]
    };
    renderMessage(message);
    const body = container.querySelector('.message-user [data-part="bubble"]');
    const actions = container.querySelector('.message-user [data-part="actions"]');
    expect(body).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(body?.contains(actions)).toBe(false);
  });

  it("过程时间线的工具节点在折叠态展示目标路径/命令摘要", () => {
    const message: ChatMessage = {
      id: "a-tool",
      uuid: "a-tool",
      role: "assistant",
      timestamp: 2000,
      blocks: [
        { type: "tool-call", id: "tc-1", name: "read", arguments: { path: "src/renderer/src/ConversationPane.tsx" } },
        { type: "tool-call", id: "tc-2", name: "bash", arguments: { command: "npm test" } },
        { type: "text", text: "已完成检查。" }
      ]
    };
    const executions: ToolExecution[] = [
      { id: "tc-1", name: "read", args: { path: "src/renderer/src/ConversationPane.tsx" }, status: "completed", startedAt: 1000, completedAt: 1120 },
      { id: "tc-2", name: "bash", args: { command: "npm test" }, status: "completed", startedAt: 1120, completedAt: 1500 }
    ];
    renderMessage(message, { executions });

    const targets = [...container.querySelectorAll(".action-timeline-call-target")].map((el) => el.textContent);
    expect(targets).toEqual(["…/src/ConversationPane.tsx", "npm test"]);
  });

  it("用户消息里的 @文件夹/ 引用渲染为文件夹 chip，点击在资源管理器中打开", () => {
    const revealInExplorer = vi.fn().mockResolvedValue(undefined);
    const onOpenFile = vi.fn();
    (globalThis as unknown as { piDesktop?: unknown }).piDesktop = { revealInExplorer };
    const message: ChatMessage = {
      id: "u-dir",
      uuid: "u-dir",
      role: "user",
      timestamp: 1000,
      blocks: [{ type: "text", text: "帮我检查一下 @src/main/ 目录" }]
    };
    renderMessage(message, { onOpenFile, workspace: "D:/repo" });

    const chip = container.querySelector<HTMLButtonElement>(".msg-chip.is-mention.is-folder");
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toBe("main/");
    expect(container.querySelector(".user-text")?.textContent).toBe("帮我检查一下 目录");

    act(() => { chip?.click(); });
    expect(revealInExplorer).toHaveBeenCalledWith("D:/repo", "src/main");
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("输入框 @ 选择文件夹直接转为文件夹 chip，点「进入」才展开 @目录/ 子级", async () => {
    const host = globalThis as unknown as { ResizeObserver?: unknown; IntersectionObserver?: unknown; window: unknown; piDesktop?: unknown };
    host.ResizeObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} };
    host.IntersectionObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} takeRecords(): unknown[] { return []; } };
    host.window ??= host;
    const send = vi.fn().mockResolvedValue(undefined);
    const searchEntries: WorkspaceFileSearchEntry[] = [{ name: "docs", relativePath: "docs", kind: "directory" }];
    host.piDesktop = {
      send,
      onRuntimeMessage: () => () => undefined,
      searchWorkspaceFiles: vi.fn().mockResolvedValue({ entries: searchEntries })
    };

    const snapshot: RuntimeSnapshot = {
      agentId: "default",
      agentName: "默认助手",
      thinkingLevel: "medium",
      busy: false,
      status: "",
      sessionId: "s-dir",
      workspace: "D:/repo",
      model: { provider: "openai", id: "gpt-4o" },
      messages: [],
      executions: [],
      queuedMessages: [],
      backgroundProcesses: [],
      sessions: [],
      recentWorkspaces: []
    };
    useDesktopStore.setState({ ready: true, snapshot, paneStates: {}, parkedPanels: {}, error: undefined, commandError: undefined });

    act(() => {
      root.render(
        <ConversationPane
          sessionId="s-dir"
          focused
          onNewSession={noop}
          onOpenArtifact={noop}
          onOpenFile={noop}
          onOpenDiff={noop}
          onOpenPlanDetail={noop}
          onOpenMemoryTopic={noop}
          onActionError={noop}
        />
      );
    });

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(textarea, "请分析 @doc");
      textarea.setSelectionRange(9, 9);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 150));
    });

    const option = container.querySelector<HTMLButtonElement>(".mention-menu [role='option']");
    expect(option?.textContent).toContain("docs/");

    // 点击「进入」按钮：保留 @docs/ 以便继续钻取子目录
    const enterBtn = container.querySelector<HTMLButtonElement>(".mention-folder-enter");
    expect(enterBtn).not.toBeNull();
    await act(async () => {
      enterBtn?.click();
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(textarea.value).toBe("请分析 @docs/");

    // 点击目录选项本身：直接转为文件夹 chip，清掉文本里的 @docs/，并在提交时带上 @docs/
    const drilledOption = container.querySelector<HTMLButtonElement>(".mention-menu [role='option']");
    expect(drilledOption?.textContent).toContain("docs/");
    act(() => { drilledOption?.click(); });

    const chip = container.querySelector(".composer-skill-chip.is-mention.is-folder");
    expect(chip?.textContent).toContain("docs/");
    expect(textarea.value).toBe("请分析 ");

    const form = container.querySelector<HTMLFormElement>("form.composer")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: "session.prompt",
      text: "请分析\n\n@docs/"
    }));
  });
});
