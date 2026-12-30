// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../shared/protocol";
import { MessageView } from "./ConversationPane";
import { buildTurnSummaries } from "./lib/turn-summary";

const noop = (): void => undefined;
const asyncNoop = async (): Promise<void> => undefined;

const SAMPLE_CALLBACK = [
  "[后台任务回报] ChatAnyTime 未提交改动提交（已完成）",
  "runId: 66b8fc39-d54b | taskId: 92c99029-6702 | 助手: 黑鱼河 (开发) | 工作区: PiDesktop (D:\\Utools插件\\PiDesktop) | 耗时: 965s",
  String.raw`改动文件（2）：AGENTS.md, docs/IM/\344\270\255\346\226\207.md`,
  "输出摘要：提交完成，4 个本地 commit",
  "",
  "请向用户简洁汇报这次后台任务的结论与关键产物（如需更多细节可调用 task_result；若用户后续要求补充可直接用 task_followup）。"
].join("\n");

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  container.remove();
});

describe("ConversationPane 后台任务回报胶囊与角色头像", () => {
  it("将 [后台任务回报] 渲染为可折叠单行胶囊，不渲染「我」用户气泡，并支持跳转工作台", () => {
    const msg: ChatMessage = {
      id: "cb-1",
      uuid: "cb-1",
      role: "user",
      timestamp: 1000,
      blocks: [{ type: "text", text: SAMPLE_CALLBACK }]
    };
    const onOpenWorkbench = vi.fn();
    const onOpenFile = vi.fn();
    const root = createRoot(container);
    act(() => {
      root.render(
        <MessageView
          message={msg}
          executions={[]}
          onOpenArtifact={noop}
          onOpenFile={onOpenFile}
          onOpenDiff={noop}
          onHtmlAction={noop}
          onCopy={noop}
          onEdit={noop}
          onRegenerate={noop}
          onShare={asyncNoop}
          onOpenAutomationWorkbench={onOpenWorkbench}
        />
      );
    });

    expect(container.querySelector(".message-user")).toBeNull();
    expect(container.querySelector(".user-avatar")).toBeNull();
    const article = container.querySelector(".message-task-callback");
    expect(article).not.toBeNull();
    expect(article?.textContent).toContain("后台回报");
    expect(article?.textContent).toContain("ChatAnyTime 未提交改动提交");
    expect(article?.textContent).toContain("16m05s");
    expect(article?.textContent).toContain("2 个文件");
    // 折叠态即可直接看到交付物快捷条，且单击可直接原地预览对应工作区文件。
    const strip = container.querySelector(".task-callback-deliverables-strip");
    expect(strip).not.toBeNull();
    const firstChip = strip?.querySelector(".task-callback-deliverable-chip") as HTMLButtonElement | null;
    expect(firstChip).not.toBeNull();
    act(() => { firstChip?.click(); });
    expect(onOpenFile).toHaveBeenCalledWith("AGENTS.md", "D:\\Utools插件\\PiDesktop");
    // 默认收起时不显示详情区，也不暴露给模型看的指令尾巴。
    expect(container.querySelector(".task-callback-details")).toBeNull();
    expect(article?.textContent).not.toContain("请向用户简洁汇报");

    // 点击胶囊展开详情，旧八进制转义路径也正常解码成中文。
    const pill = container.querySelector(".task-callback-pill") as HTMLButtonElement;
    act(() => { pill.click(); });
    const details = container.querySelector(".task-callback-details");
    expect(details).not.toBeNull();
    expect(details?.textContent).toContain("docs/IM/中文.md");
    expect(details?.textContent).toContain("提交完成，4 个本地 commit");
    expect(details?.textContent).not.toContain("请向用户简洁汇报");

    // 点击「查看」跳转任务工作台并高亮对应 runId。
    const jump = container.querySelector(".task-callback-jump") as HTMLButtonElement;
    act(() => { jump.click(); });
    expect(onOpenWorkbench).toHaveBeenCalledTimes(1);
    expect(onOpenWorkbench.mock.calls[0]?.[0]).toMatchObject({
      tab: "runs",
      taskId: "92c99029-6702",
      highlight: { runId: "66b8fc39-d54b" }
    });

    // 缩略导航也使用简洁回报标题。
    const summaries = buildTurnSummaries([msg]);
    expect(summaries[0]?.userText).toBe("回报：ChatAnyTime 未提交改动提交（已完成）");
  });

  it("助手消息默认显示角色名首字，设置自定义头像时渲染图片", () => {
    const assistantMsg: ChatMessage = {
      id: "a-1",
      uuid: "a-1",
      role: "assistant",
      timestamp: 2000,
      blocks: [{ type: "text", text: "好的" }]
    };
    const root = createRoot(container);
    act(() => {
      root.render(
        <MessageView
          message={assistantMsg}
          executions={[]}
          assistantName="黑鱼河"
          onOpenArtifact={noop}
          onOpenFile={noop}
          onOpenDiff={noop}
          onHtmlAction={noop}
          onCopy={noop}
          onEdit={noop}
          onRegenerate={noop}
          onShare={asyncNoop}
        />
      );
    });
    const defaultAvatar = container.querySelector(".pi-avatar");
    expect(defaultAvatar?.textContent).toBe("黑");
    expect(defaultAvatar?.querySelector("img")).toBeNull();

    const customAvatar = "data:image/png;base64,iVBORw0KGgo=";
    act(() => {
      root.render(
        <MessageView
          message={assistantMsg}
          executions={[]}
          assistantName="黑鱼河"
          assistantAvatar={customAvatar}
          onOpenArtifact={noop}
          onOpenFile={noop}
          onOpenDiff={noop}
          onHtmlAction={noop}
          onCopy={noop}
          onEdit={noop}
          onRegenerate={noop}
          onShare={asyncNoop}
        />
      );
    });
    const imageAvatar = container.querySelector(".pi-avatar");
    expect(imageAvatar?.classList.contains("has-avatar-image")).toBe(true);
    const img = imageAvatar?.querySelector("img");
    expect(img?.getAttribute("src")).toBe(customAvatar);
  });

  it("P1.4: 带 directAgent 署名的回复气泡使用专职助手头像（不串用总控头像）、名牌与状态栏，并隐藏不适用的重生成/分叉钮", () => {
    const directMsg: ChatMessage = {
      id: "direct-1",
      uuid: "direct-1",
      role: "assistant",
      timestamp: 3000,
      blocks: [{ type: "text", text: "你好，我在呢。有啥事儿说就行。" }],
      directAgent: {
        id: "lige",
        name: "离歌",
        taskId: "task-99",
        runId: "run-99",
        workspace: "D:/Work/daily",
        stage: "result",
        statusLabel: "已完成"
      }
    };
    const onOpenDirectRun = vi.fn();
    const onOpenDirectSideChat = vi.fn();
    const root = createRoot(container);
    act(() => {
      root.render(
        <MessageView
          message={directMsg}
          executions={[]}
          assistantName="黄土豆大管家"
          assistantAvatar="data:image/png;base64,iVBORw0KGgo="
          onOpenArtifact={noop}
          onOpenFile={noop}
          onOpenDiff={noop}
          onHtmlAction={noop}
          onCopy={noop}
          onEdit={noop}
          onRegenerate={noop}
          onShare={asyncNoop}
          onOpenDirectRun={onOpenDirectRun}
          onOpenDirectSideChat={onOpenDirectSideChat}
        />
      );
    });
    // 专职助手未配自定义图片时渲染自身首字「离」，严禁回落到总控自定义图片头像
    const avatar = container.querySelector(".pi-avatar");
    expect(avatar?.textContent).toBe("离");
    expect(avatar?.querySelector("img")).toBeNull();
    expect(container.querySelector(".direct-agent-name")?.textContent).toBe("离歌");
    expect(container.querySelector(".direct-agent-badge")?.textContent).toBe("专职助手");
    expect(container.querySelector(".direct-agent-ws")?.textContent).toBe("daily");
    expect(container.querySelector(".direct-agent-status")?.textContent).toContain("已完成");
    expect(container.querySelector('[data-control="regenerate"]')).toBeNull();

    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".direct-agent-action-btn")];
    expect(buttons.map((b) => b.textContent)).toEqual(["进入完整对话", "拉进专属支线"]);
    act(() => { buttons[0]!.click(); });
    expect(onOpenDirectRun).toHaveBeenCalledWith("run-99", "task-99");
    act(() => { buttons[1]!.click(); });
    expect(onOpenDirectSideChat).toHaveBeenCalledWith("lige");
  });
});
