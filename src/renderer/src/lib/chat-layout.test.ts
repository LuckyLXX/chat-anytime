import { describe, expect, it } from "vitest";
import type { ChatMessage, MessageBlock } from "../../../shared/protocol";
import { groupAssistantMessages, splitAssistantToolLayout } from "./chat-layout";

function message(id: string, role: ChatMessage["role"], text: string, extra: ChatMessage["blocks"] = []): ChatMessage {
  return { id, role, timestamp: 1, blocks: [{ type: "text", text }, ...extra] };
}

describe("chat message layout", () => {
  it("groups continuous assistant segments, including tool calls", () => {
    const result = groupAssistantMessages([
      message("u1", "user", "检查项目"),
      message("a1", "assistant", "先读取文件", [{ type: "tool-call", id: "t1", name: "read", arguments: {} }]),
      message("a2", "assistant", "再总结"),
      message("u2", "user", "继续")
    ]);

    expect(result).toHaveLength(3);
    expect(result[1]?.role).toBe("assistant");
    expect(result[1]?.blocks).toHaveLength(3);
    expect(result[1]?.id).toBe("a1");
  });

  it("carries the abort marker through grouping so the neutral hint survives", () => {
    const result = groupAssistantMessages([
      message("u1", "user", "跑一下"),
      message("a1", "assistant", "先读取文件", [{ type: "tool-call", id: "t1", name: "read", arguments: {} }]),
      { ...message("a2", "assistant", "写到一半"), aborted: true }
    ]);

    expect(result).toHaveLength(2);
    expect(result[1]?.aborted).toBe(true);
    expect(result[1]?.blocks).toHaveLength(3);
  });

  it("does not merge assistant replies across a user message", () => {
    const result = groupAssistantMessages([
      message("u1", "user", "第一问"),
      message("a1", "assistant", "第一答"),
      message("u2", "user", "第二问"),
      message("a2", "assistant", "第二答")
    ]);

    expect(result.map((item) => item.id)).toEqual(["u1", "a1", "u2", "a2"]);
  });

  it("keeps extension callouts as boundaries between assistant segments", () => {
    const extension = { ...message("ext", "extension", "notice"), extension: { customType: "sample" } };
    const result = groupAssistantMessages([
      message("a1", "assistant", "before"),
      extension,
      message("a2", "assistant", "after")
    ]);

    expect(result.map((item) => item.role)).toEqual(["assistant", "extension", "assistant"]);
  });

  it("keeps prose before and after the folded tool process", () => {
    const layout = splitAssistantToolLayout(message("a1", "assistant", "开始", [
      { type: "tool-call", id: "t1", name: "read", arguments: {} },
      { type: "text", text: "继续处理" },
      { type: "tool-call", id: "t2", name: "edit", arguments: {} },
      { type: "text", text: "处理完成" }
    ]));
    expect(layout?.leading).toEqual([{ type: "text", text: "开始" }]);
    expect(layout?.process.map((item) => item.id)).toEqual(["t1", "t2"]);
    expect(layout?.trailing).toEqual([{ type: "text", text: "继续处理" }, { type: "text", text: "处理完成" }]);
  });

  it("keeps each thinking segment as a separate turn after grouping assistant messages", () => {
    const result = groupAssistantMessages([
      message("u1", "user", "改一下"),
      message("a1", "assistant", "", [{ type: "thinking", text: "先读文件" }, { type: "tool-call", id: "t1", name: "read", arguments: {} }]),
      message("a2", "assistant", "", [{ type: "thinking", text: "再修改" }, { type: "tool-call", id: "t2", name: "edit", arguments: {} }]),
      message("a3", "assistant", "完成")
    ]);

    expect(result).toHaveLength(2);
    const turns = result[1]!.blocks.filter((block): block is Extract<MessageBlock, { type: "thinking" }> => block.type === "thinking");
    expect(turns.map((block) => block.text)).toEqual(["先读文件", "再修改"]);
  });

  it("never merges directAgent bubbles and supersedes dispatch ack once final result arrives", () => {
    const dispatchAck: ChatMessage = {
      ...message("a-ack", "assistant", "正在日常工作区处理中…"),
      directAgent: { id: "lige", name: "离歌", taskId: "task-1", stage: "dispatch", statusLabel: "处理中" }
    };
    const finalReply: ChatMessage = {
      ...message("a-res", "assistant", "你好，我在呢。有啥事儿说就行。"),
      directAgent: { id: "lige", name: "离歌", taskId: "task-1", runId: "run-1", stage: "result", statusLabel: "已完成" }
    };
    const anotherReply: ChatMessage = {
      ...message("a-other", "assistant", "我这边也看好了。"),
      directAgent: { id: "coder", name: "研发助手", taskId: "task-2", runId: "run-2", stage: "result", statusLabel: "已完成" }
    };

    // 仍在处理中时保留过渡气泡
    const pending = groupAssistantMessages([message("u1", "user", "@离歌 离歌在吗"), dispatchAck]);
    expect(pending).toHaveLength(2);
    expect(pending[1]!.directAgent?.stage).toBe("dispatch");

    // 结果到达后自动替换同 taskId 的过渡气泡，且不同专职助手气泡绝不粘连
    const settled = groupAssistantMessages([message("u1", "user", "@离歌 离歌在吗"), dispatchAck, finalReply, anotherReply]);
    expect(settled).toHaveLength(3);
    expect(settled[1]!.id).toBe("a-res");
    expect(settled[1]!.blocks).toEqual([{ type: "text", text: "你好，我在呢。有啥事儿说就行。" }]);
    expect(settled[2]!.id).toBe("a-other");
  });
});
