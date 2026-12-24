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

  it("历史消息尾部含 Pi 图片缩放提示词时仍剥离系统提示并渲染附件卡片", () => {
    const message: ChatMessage = {
      id: "u-file-resized-img",
      uuid: "u-file-resized-img",
      role: "user",
      timestamp: 1001,
      blocks: [
        {
          type: "text",
          text: [
            "这是25 26年的重点工作",
            "",
            "项目文件附件（请使用 read 工具按需读取）：",
            "- .pidesktop/attachments/2f6e23a3663afd9f-重点工作.pdf",
            "",
            "图片附件本地路径（已附带图片内容，如需写入文档或脚本引用可直接使用以下工作区路径）：",
            "- .pidesktop/attachments/48a38566c8a60ce4-image.png",
            "",
            "[Image: original 5124x1681, displayed at 2000x656. Multiply coordinates by 2.56 to map to original image.]"
          ].join("\n")
        },
        { type: "image", data: "aGVsbG8=", mimeType: "image/png" }
      ]
    };
    renderMessage(message, { workspace: "D:/repo" });

    expect(container.textContent).not.toContain("项目文件附件");
    expect(container.textContent).not.toContain("图片附件本地路径");
    expect(container.textContent).not.toContain("Multiply coordinates");
    expect(container.querySelector(".user-text")?.textContent).toBe("这是25 26年的重点工作");
    const cards = [...container.querySelectorAll<HTMLButtonElement>(".message-attachment-card")];
    expect(cards).toHaveLength(1);
    expect(cards[0]?.textContent).toContain("重点工作.pdf");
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

  it("用户消息里的 @文件夹/ 引用按原位行内渲染为文件夹 chip，点击在资源管理器中打开", () => {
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

    const userText = container.querySelector(".user-text");
    const chip = userText?.querySelector<HTMLButtonElement>(".msg-chip.is-mention.is-folder.is-inline");
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toBe("main/");
    expect(userText?.textContent).toBe("帮我检查一下 main/ 目录");

    act(() => { chip?.click(); });
    expect(revealInExplorer).toHaveBeenCalledWith("D:/repo", "src/main");
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("用户消息里混合 @文件 与 Skill 调用按输入顺序在正文中行内渲染，不堆到气泡顶部", () => {
    const onOpenFile = vi.fn();
    const message: ChatMessage = {
      id: "u-ordered",
      uuid: "u-ordered",
      role: "user",
      timestamp: 1000,
      invocations: [{ kind: "skill", name: "design-taste" }],
      blocks: [{ type: "text", text: "将 @src/app.ts ，使用 Skill「design-taste」 进行编辑" }]
    };
    renderMessage(message, { onOpenFile, workspace: "D:/repo" });

    expect(container.querySelector(".message-user-chips")).toBeNull();
    const userText = container.querySelector(".user-text");
    expect(userText?.textContent).toBe("将 app.ts ，使用 design-taste 进行编辑");
    const chips = [...(userText?.querySelectorAll(".msg-chip.is-inline") ?? [])];
    expect(chips).toHaveLength(2);
    expect(chips[0]?.classList.contains("is-mention")).toBe(true);
    expect(chips[0]?.textContent).toBe("app.ts");
    expect(chips[1]?.classList.contains("is-skill")).toBe(true);
    expect(chips[1]?.textContent).toBe("design-taste");

    act(() => { (chips[0] as HTMLButtonElement).click(); });
    expect(onOpenFile).toHaveBeenCalledWith("src/app.ts", "D:/repo");
  });

  it("输入框 @ 选择文件夹就地转为行内文件夹 chip，点「进入」才展开 @目录/ 子级", async () => {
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

    const editor = container.querySelector<HTMLDivElement>('[data-composer-input="true"]')!;
    await act(async () => {
      editor.textContent = "请分析 @doc";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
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
    expect(editor.textContent).toBe("请分析 @docs/");

    // 点击目录选项本身：就地转为行内文件夹 chip，不在文字上方单独建托盘
    const drilledOption = container.querySelector<HTMLButtonElement>(".mention-menu [role='option']");
    expect(drilledOption?.textContent).toContain("docs/");
    act(() => { drilledOption?.click(); });

    expect(container.querySelector(".composer-chips-tray")).toBeNull();
    const chip = editor.querySelector(".composer-skill-chip.composer-inline-chip.is-mention.is-folder");
    expect(chip?.textContent).toContain("docs/");

    const form = container.querySelector<HTMLFormElement>("form.composer")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: "session.prompt",
      text: "请分析 @docs/"
    }));
  });

  it("输入框按顺序混排 @文件 与 /skill，提交给 AI 的正文与调用列表保持严格顺序", async () => {
    const host = globalThis as unknown as { ResizeObserver?: unknown; IntersectionObserver?: unknown; window: unknown; piDesktop?: unknown };
    host.ResizeObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} };
    host.IntersectionObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} takeRecords(): unknown[] { return []; } };
    host.window ??= host;
    const send = vi.fn().mockResolvedValue(undefined);
    const searchEntries: WorkspaceFileSearchEntry[] = [{ name: "app.ts", relativePath: "src/app.ts", kind: "file" }];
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
      sessionId: "s-ordered",
      workspace: "D:/repo",
      model: { provider: "openai", id: "gpt-4o" },
      messages: [],
      executions: [],
      queuedMessages: [],
      backgroundProcesses: [],
      sessions: [],
      recentWorkspaces: []
    };
    useDesktopStore.setState({
      ready: true,
      snapshot,
      paneStates: {},
      parkedPanels: {},
      error: undefined,
      commandError: undefined,
      resources: {
        ...useDesktopStore.getState().resources,
        skills: [{
          id: "skill:design-taste",
          name: "design-taste",
          slug: "design-taste",
          description: "页面视觉美化",
          source: "global",
          scope: "global",
          filePath: "/skills/design-taste/SKILL.md",
          defaultEnabled: true,
          enabled: true,
          toggleable: true,
          disableModelInvocation: false
        }],
        commands: []
      }
    });

    act(() => {
      root.render(
        <ConversationPane
          sessionId="s-ordered"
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

    const editor = container.querySelector<HTMLDivElement>('[data-composer-input="true"]')!;

    // 1. 输入「将 @app」并选中 src/app.ts
    await act(async () => {
      editor.textContent = "将 @app";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 150));
    });
    const mentionOption = container.querySelector<HTMLButtonElement>(".mention-menu [role='option']");
    expect(mentionOption?.textContent).toContain("app.ts");
    act(() => { mentionOption?.click(); });

    // 2. 在芯片后继续输入「，使用 /design」并选中 design-taste
    await act(async () => {
      const tail = document.createTextNode("，使用 /design");
      editor.appendChild(tail);
      const sel = document.getSelection();
      if (sel) {
        const range = document.createRange();
        range.setStart(tail, tail.data.length);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const slashOption = container.querySelector<HTMLButtonElement>(".slash-menu [role='option']");
    expect(slashOption?.textContent).toContain("design-taste");
    act(() => { slashOption?.click(); });

    // 3. 继续输入「进行编辑」
    await act(async () => {
      const endText = document.createTextNode("进行编辑");
      editor.appendChild(endText);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // 验证：角标都在输入框内部按顺序排列，上方没有托盘
    expect(container.querySelector(".composer-chips-tray")).toBeNull();
    const inlineChips = [...editor.querySelectorAll<HTMLElement>('[data-composer-chip="true"]')];
    expect(inlineChips.map((el) => `${el.dataset.chipKind}:${el.dataset.chipName}`)).toEqual([
      "mention:app.ts",
      "skill:design-taste"
    ]);

    // 4. 提交并校验发给后端的正文严格保持顺序
    const form = container.querySelector<HTMLFormElement>("form.composer")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: "session.invoke",
      invocations: [{ kind: "skill", name: "design-taste" }],
      text: "将 @src/app.ts ，使用 Skill「design-taste」 进行编辑"
    }));
  });

  it("点击行内芯片 × 移除单个芯片，点击历史消息「重新编辑」按原顺序回填行内芯片", async () => {
    const host = globalThis as unknown as { ResizeObserver?: unknown; IntersectionObserver?: unknown; window: unknown; piDesktop?: unknown };
    host.ResizeObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} };
    host.IntersectionObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} takeRecords(): unknown[] { return []; } };
    host.window ??= host;
    const send = vi.fn().mockResolvedValue(undefined);
    host.piDesktop = {
      send,
      onRuntimeMessage: () => () => undefined,
      searchWorkspaceFiles: vi.fn().mockResolvedValue({ entries: [] })
    };

    const snapshot: RuntimeSnapshot = {
      agentId: "default",
      agentName: "默认助手",
      thinkingLevel: "medium",
      busy: false,
      status: "",
      sessionId: "s-edit",
      workspace: "D:/repo",
      model: { provider: "openai", id: "gpt-4o" },
      messages: [{
        id: "u-edit",
        uuid: "u-edit",
        role: "user",
        timestamp: 1234,
        invocations: [{ kind: "skill", name: "design-taste" }],
        blocks: [{ type: "text", text: "将 @src/app.ts ，使用 Skill「design-taste」 进行编辑" }]
      }],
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
          sessionId="s-edit"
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

    // 点击「重新编辑」：两个芯片按原顺序回到输入框里
    const editBtn = container.querySelector<HTMLButtonElement>('.message-user [data-control="edit"]');
    expect(editBtn).not.toBeNull();
    act(() => { editBtn?.click(); });

    const editor = container.querySelector<HTMLDivElement>('[data-composer-input="true"]')!;
    const chipsBefore = [...editor.querySelectorAll<HTMLElement>('[data-composer-chip="true"]')];
    expect(chipsBefore.map((el) => `${el.dataset.chipKind}:${el.dataset.chipName}`)).toEqual([
      "mention:app.ts",
      "skill:design-taste"
    ]);

    // 点击第一个芯片（app.ts）的移除按钮 ×，仅移除它，保留后面的 design-taste 与正文
    const removeFirst = chipsBefore[0]?.querySelector<HTMLButtonElement>('[data-chip-remove="true"]');
    expect(removeFirst).not.toBeNull();
    act(() => { removeFirst?.click(); });

    const chipsAfter = [...editor.querySelectorAll<HTMLElement>('[data-composer-chip="true"]')];
    expect(chipsAfter.map((el) => `${el.dataset.chipKind}:${el.dataset.chipName}`)).toEqual([
      "skill:design-taste"
    ]);

    const form = container.querySelector<HTMLFormElement>("form.composer")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: "session.regenerate",
      timestamp: 1234,
      invocations: [{ kind: "skill", name: "design-taste" }],
      text: "将  ，使用 Skill「design-taste」 进行编辑"
    }));
  });

  it("多轮对话开始新一轮时，上一轮已折叠的输出过程气泡绝不会先展开再折回", () => {
    const host = globalThis as unknown as { ResizeObserver?: unknown; IntersectionObserver?: unknown; window: unknown; piDesktop?: unknown };
    host.ResizeObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} };
    host.IntersectionObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} takeRecords(): unknown[] { return []; } };
    host.window ??= host;
    host.piDesktop = {
      send: vi.fn().mockResolvedValue(undefined),
      onRuntimeMessage: () => () => undefined,
      searchWorkspaceFiles: vi.fn().mockResolvedValue({ entries: [] })
    };

    const user1: ChatMessage = {
      id: "u1",
      uuid: "u1",
      role: "user",
      timestamp: 1000,
      blocks: [{ type: "text", text: "第一轮提问" }]
    };
    const assistant1: ChatMessage = {
      id: "a1",
      uuid: "a1",
      role: "assistant",
      timestamp: 1100,
      streaming: false,
      blocks: [
        { type: "thinking", text: "第一轮思考过程" },
        { type: "tool-call", id: "call-1", name: "read", arguments: { path: "src/a.ts" } },
        { type: "text", text: "第一轮回答完成" }
      ]
    };
    const user2: ChatMessage = {
      id: "u2",
      uuid: "u2",
      role: "user",
      timestamp: 2000,
      blocks: [{ type: "text", text: "第二轮提问" }]
    };
    const assistant2: ChatMessage = {
      id: "a2",
      uuid: "a2",
      role: "assistant",
      timestamp: 2200,
      streaming: true,
      blocks: [
        { type: "thinking", text: "第二轮正在思考" }
      ]
    };
    const exec1: ToolExecution = {
      id: "call-1",
      name: "read",
      args: { path: "src/a.ts" },
      status: "completed",
      startedAt: 1120,
      completedAt: 1180,
      output: "ok"
    };

    const baseSnapshot = (overrides: Partial<RuntimeSnapshot>): RuntimeSnapshot => ({
      agentId: "default",
      agentName: "默认助手",
      thinkingLevel: "medium",
      busy: false,
      status: "",
      sessionId: "s-multiturn",
      workspace: "D:/repo",
      model: { provider: "openai", id: "gpt-4o" },
      messages: [user1, assistant1],
      executions: [exec1],
      queuedMessages: [],
      backgroundProcesses: [],
      sessions: [],
      recentWorkspaces: [],
      ...overrides
    });

    const renderPane = () => {
      act(() => {
        root.render(
          <ConversationPane
            sessionId="s-multiturn"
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
    };

    // 阶段 1：第一轮已结束，第一轮过程气泡处于折叠态。
    useDesktopStore.setState({
      ready: true,
      snapshot: baseSnapshot({ busy: false, turnTiming: { startedAt: 1000, answerStartedAt: 1100, completedAt: 1300 } }),
      paneStates: {},
      parkedPanels: {},
      error: undefined,
      commandError: undefined
    });
    renderPane();
    const timelines1 = [...container.querySelectorAll<HTMLDetailsElement>("details.action-timeline")];
    expect(timelines1).toHaveLength(1);
    expect(timelines1[0]!.open).toBe(false);

    // 阶段 2：第二轮刚开始（agent_start 使 busy=true、turnTiming 已开账且尚无 answerStartedAt，u2 尚未落地）。
    act(() => {
      useDesktopStore.setState({
        snapshot: baseSnapshot({ busy: true, messages: [user1, assistant1], turnTiming: { startedAt: 2000 } })
      });
    });
    const timelines2 = [...container.querySelectorAll<HTMLDetailsElement>("details.action-timeline")];
    expect(timelines2).toHaveLength(1);
    expect(timelines2[0]!.open).toBe(false);
    expect(timelines2[0]!.classList.contains("active")).toBe(false);

    // 阶段 3：u2 已落地但第二轮 assistant 尚未返回首包（最容易触发旧气泡弹开的窗口）。
    act(() => {
      useDesktopStore.setState({
        snapshot: baseSnapshot({ busy: true, messages: [user1, assistant1, user2], turnTiming: { startedAt: 2000 } })
      });
    });
    const timelines3 = [...container.querySelectorAll<HTMLDetailsElement>("details.action-timeline")];
    expect(timelines3).toHaveLength(1);
    expect(timelines3[0]!.open).toBe(false);
    expect(timelines3[0]!.classList.contains("active")).toBe(false);

    // 阶段 4：第二轮 assistant 开始流式输出——第一轮继续折叠，第二轮过程气泡展开。
    act(() => {
      useDesktopStore.setState({
        snapshot: baseSnapshot({
          busy: true,
          messages: [user1, assistant1, user2, assistant2],
          turnTiming: { startedAt: 2000, answerStartedAt: 2200 }
        })
      });
    });
    const timelines4 = [...container.querySelectorAll<HTMLDetailsElement>("details.action-timeline")];
    expect(timelines4).toHaveLength(2);
    expect(timelines4[0]!.open).toBe(false);
    expect(timelines4[1]!.open).toBe(true);
  });

  it("气泡分叉微菜单通过 Portal 挂载到 document.body，脱离 .message-actions 约束并正常触发回调", () => {
    const onFork = vi.fn();
    const message: ChatMessage = {
      id: "u-fork",
      uuid: "u-fork",
      role: "user",
      timestamp: 3000,
      blocks: [{ type: "text", text: "测试分叉菜单" }]
    };

    act(() => {
      root.render(
        <MessageView
          message={message}
          executions={[]}
          onOpenArtifact={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenDiff={vi.fn()}
          onHtmlAction={vi.fn()}
          onCopy={vi.fn()}
          onEdit={vi.fn()}
          onRegenerate={vi.fn()}
          onFork={onFork}
          canSplitFork
          turnIndex={1}
          onShare={vi.fn().mockResolvedValue(undefined)}
        />
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>('[data-action="fork"]')!;
    act(() => trigger.click());

    // 菜单必须挂在 document.body 下，而不是 .message / .message-actions 内
    expect(container.querySelector(".message-fork-menu")).toBeNull();
    const menu = document.body.querySelector<HTMLElement>(".message-fork-menu");
    expect(menu).not.toBeNull();
    const items = [...menu!.querySelectorAll<HTMLButtonElement>(".message-fork-menu-item")];
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("分屏并排对照");
    expect(items[1]?.textContent).toContain("切到新分支");

    act(() => items[0]!.click());
    expect(onFork).toHaveBeenCalledWith(message, 1, "split");
    expect(document.body.querySelector(".message-fork-menu")).toBeNull();
  });

  it("母会话存在子分支与切回子分支时稳定渲染锚点胶囊和溯源条，不触发 selector 无限循环", () => {
    const host = globalThis as unknown as { ResizeObserver?: unknown; IntersectionObserver?: unknown; window: unknown; piDesktop?: unknown };
    host.ResizeObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} };
    host.IntersectionObserver ??= class { observe(): void {} unobserve(): void {} disconnect(): void {} takeRecords(): unknown[] { return []; } };
    host.window ??= host;
    host.piDesktop = {
      send: vi.fn().mockResolvedValue(undefined),
      onRuntimeMessage: () => () => undefined,
      searchWorkspaceFiles: vi.fn().mockResolvedValue({ entries: [] })
    };

    const user1: ChatMessage = { id: "u-p1", uuid: "u-p1", role: "user", timestamp: 1000, blocks: [{ type: "text", text: "母会话提问" }] };
    const assistant1: ChatMessage = { id: "a-p1", uuid: "a-p1", role: "assistant", timestamp: 1100, streaming: false, blocks: [{ type: "text", text: "母会话回答" }] };
    const sessions = [
      { id: "s-parent", path: "D:/s/parent.jsonl", workspace: "D:/repo", agentId: "default", title: "母会话", modifiedAt: 1100, messageCount: 2 },
      {
        id: "s-child",
        path: "D:/s/child.jsonl",
        workspace: "D:/repo",
        agentId: "default",
        title: "母会话 · 第 1 轮分支",
        modifiedAt: 1200,
        messageCount: 2,
        fork: {
          parentSessionId: "s-parent",
          parentSessionPath: "D:/s/parent.jsonl",
          parentTitle: "母会话",
          fromTurnIndex: 1,
          mode: "after-assistant" as const,
          forkedAt: 1200
        }
      }
    ];

    const baseSnapshot = (sessionId: string): RuntimeSnapshot => ({
      agentId: "default",
      agentName: "默认助手",
      thinkingLevel: "medium",
      busy: false,
      status: "",
      sessionId,
      workspace: "D:/repo",
      messages: [user1, assistant1],
      executions: [],
      queuedMessages: [],
      backgroundProcesses: [],
      sessions,
      recentWorkspaces: []
    });

    act(() => {
      useDesktopStore.setState({ snapshot: baseSnapshot("s-parent") });
      root.render(
        <ConversationPane
          sessionId="s-parent"
          onNewSession={vi.fn()}
          onOpenArtifact={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenDiff={vi.fn()}
          onOpenPlanDetail={vi.fn()}
          onOpenMemoryTopic={vi.fn()}
          onActionError={vi.fn()}
          onForkMessage={vi.fn()}
          canSplitFork
          onOpenForkParent={vi.fn()}
          onOpenForkChild={vi.fn()}
        />
      );
    });

    expect(container.querySelector(".fork-anchor-pill")?.textContent).toContain("第 1 轮已分叉");

    // 切到子分支：溯源条渲染且无崩溃
    act(() => {
      useDesktopStore.setState({ snapshot: baseSnapshot("s-child") });
      root.render(
        <ConversationPane
          sessionId="s-child"
          onNewSession={vi.fn()}
          onOpenArtifact={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenDiff={vi.fn()}
          onOpenPlanDetail={vi.fn()}
          onOpenMemoryTopic={vi.fn()}
          onActionError={vi.fn()}
          onForkMessage={vi.fn()}
          canSplitFork
          onOpenForkParent={vi.fn()}
          onOpenForkChild={vi.fn()}
        />
      );
    });

    expect(container.querySelector(".fork-origin-title-pill")?.textContent).toBe("母会话");
    expect(container.querySelector(".fork-origin-turn-pill")?.textContent).toBe("第 1 轮后");
    expect(container.querySelector(".fork-anchor-pill")).toBeNull();
  });

  it("微应用上下文胶囊支持折叠气泡渲染与输入框挂载/展开/移除", () => {
    const contextMessage: ChatMessage = {
      id: "u-panel-ctx",
      uuid: "u-panel-ctx",
      role: "user",
      timestamp: 3000,
      blocks: [{
        type: "text",
        text: [
          "【微应用上下文】",
          "#1 [DB] ord_99214 · 重复扣款（来源：AI DB Studio）",
          "摘要：同一幂等键写入两条流水",
          "SELECT * FROM payment_orders WHERE id = 'ord_99214';",
          "",
          "请定位为什么会出现重复扣款"
        ].join("\n")
      }]
    };
    renderMessage(contextMessage);
    const card = container.querySelector(".message-context-card.is-panel-context");
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("[DB] ord_99214 · 重复扣款");
    expect(container.querySelector(".user-text")?.textContent).toBe("请定位为什么会出现重复扣款");

    let composerApi: import("./ConversationPane").PaneComposerApi | undefined;
    act(() => {
      useDesktopStore.setState({
        snapshot: {
          agentId: "default",
          agentName: "默认助手",
          thinkingLevel: "medium",
          busy: false,
          status: "",
          sessionId: "s-cap",
          workspace: "D:/repo",
          messages: [],
          executions: [],
          queuedMessages: [],
          backgroundProcesses: [],
          sessions: [],
          recentWorkspaces: []
        }
      });
      root.render(
        <ConversationPane
          sessionId="s-cap"
          registerComposerApi={(api) => { composerApi = api; }}
          onNewSession={vi.fn()}
          onOpenArtifact={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenDiff={vi.fn()}
          onOpenPlanDetail={vi.fn()}
          onOpenMemoryTopic={vi.fn()}
          onActionError={vi.fn()}
        />
      );
    });

    expect(composerApi?.attachPanelCapsule).toBeTypeOf("function");
    act(() => {
      composerApi?.attachPanelCapsule?.({
        appId: "git-manager",
        appTitle: "Git 管理器",
        badge: "GIT",
        title: "bbecf61 重设计分屏顶栏",
        summary: "3 个文件改动",
        text: "commit bbecf61 details"
      });
    });
    expect(container.querySelector(".composer-panel-capsule-badge")?.textContent).toBe("GIT");
    expect(container.querySelector(".composer-panel-capsule-preview")?.textContent).toContain("commit bbecf61 details");

    const removeBtn = container.querySelector<HTMLButtonElement>(".composer-panel-capsule-remove");
    expect(removeBtn).not.toBeNull();
    act(() => removeBtn!.click());
    expect(container.querySelector(".composer-panel-capsule")).toBeNull();
  });

  it("每条消息展示 HH:mm 时刻，跨天消息自动插入日期分隔线且当天会话不冗余插入", () => {
    const now = new Date();
    const todayTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 16, 18, 5).getTime();
    const yesterdayTs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 18, 42, 0).getTime();

    act(() => {
      useDesktopStore.setState({
        snapshot: {
          agentId: "default",
          agentName: "默认助手",
          thinkingLevel: "medium",
          busy: false,
          status: "",
          sessionId: "s-time",
          workspace: "D:/repo",
          messages: [
            { id: "u-y", uuid: "u-y", role: "user", timestamp: yesterdayTs, blocks: [{ type: "text", text: "昨天的问题" }] },
            { id: "a-y", uuid: "a-y", role: "assistant", timestamp: yesterdayTs + 60_000, blocks: [{ type: "text", text: "昨天的回复" }] },
            { id: "u-t", uuid: "u-t", role: "user", timestamp: todayTs, blocks: [{ type: "text", text: "今天的问题" }] },
            { id: "a-t", uuid: "a-t", role: "assistant", timestamp: todayTs + 60_000, blocks: [{ type: "text", text: "今天的回复" }] }
          ],
          executions: [],
          queuedMessages: [],
          backgroundProcesses: [],
          sessions: [],
          recentWorkspaces: []
        }
      });
      root.render(
        <ConversationPane
          sessionId="s-time"
          onNewSession={vi.fn()}
          onOpenArtifact={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenDiff={vi.fn()}
          onOpenPlanDetail={vi.fn()}
          onOpenMemoryTopic={vi.fn()}
          onActionError={vi.fn()}
        />
      );
    });

    const times = [...container.querySelectorAll(".message-time")].map((el) => el.textContent);
    expect(times).toEqual(["18:42", "18:43", "16:18", "16:19"]);

    const dividers = [...container.querySelectorAll(".timeline-date-divider")].map((el) => el.textContent);
    expect(dividers).toHaveLength(2);
    expect(dividers[0]).toContain("昨天");
    expect(dividers[1]).toContain("今天");

    // 仅今天的消息：不插冗余日期分隔线
    act(() => {
      useDesktopStore.setState({
        snapshot: {
          agentId: "default",
          agentName: "默认助手",
          thinkingLevel: "medium",
          busy: false,
          status: "",
          sessionId: "s-time-today",
          workspace: "D:/repo",
          messages: [
            { id: "u-only", uuid: "u-only", role: "user", timestamp: todayTs, blocks: [{ type: "text", text: "今天提问" }] },
            { id: "a-only", uuid: "a-only", role: "assistant", timestamp: todayTs + 60_000, blocks: [{ type: "text", text: "今天回复" }] }
          ],
          executions: [],
          queuedMessages: [],
          backgroundProcesses: [],
          sessions: [],
          recentWorkspaces: []
        }
      });
      root.render(
        <ConversationPane
          sessionId="s-time-today"
          onNewSession={vi.fn()}
          onOpenArtifact={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenDiff={vi.fn()}
          onOpenPlanDetail={vi.fn()}
          onOpenMemoryTopic={vi.fn()}
          onActionError={vi.fn()}
        />
      );
    });
    expect(container.querySelectorAll(".timeline-date-divider")).toHaveLength(0);
    expect([...container.querySelectorAll(".message-time")].map((el) => el.textContent)).toEqual(["16:18", "16:19"]);
  });
});
