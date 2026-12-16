import { describe, expect, it } from "vitest";
import {
  composerChipFromMention,
  deserializeComposerDraft,
  detectInlineTriggerAtText,
  messageToComposerSegments,
  serializeComposerDraft,
  serializeComposerSegments,
  tokenizeUserMessageInline,
  type ComposerSegment
} from "./composer-inline";

describe("composer-inline 有序行内芯片模型", () => {
  it("按输入顺序序列化混合文本、@文件与 /skill，自动补边界空格不粘连", () => {
    const segments: ComposerSegment[] = [
      { type: "text", text: "将" },
      { type: "chip", id: "1", chip: composerChipFromMention({ name: "app.ts", relativePath: "src/app.ts", kind: "file" }) },
      { type: "text", text: "，使用" },
      { type: "chip", id: "2", chip: { kind: "skill", name: "design-taste" } },
      { type: "text", text: "进行编辑" }
    ];
    expect(serializeComposerSegments(segments)).toEqual({
      text: "将 @src/app.ts ，使用 Skill「design-taste」 进行编辑",
      invocations: [{ kind: "skill", name: "design-taste" }],
      hasContent: true,
      hasChips: true
    });
  });

  it("多文件与多 Skill/命令交错时保持文本顺序且 invocations 按首次出现顺序去重", () => {
    const segments: ComposerSegment[] = [
      { type: "text", text: "先用 " },
      { type: "chip", id: "1", chip: { kind: "skill", name: "research" } },
      { type: "text", text: " 读取 " },
      { type: "chip", id: "2", chip: composerChipFromMention({ name: "docs", relativePath: "docs", kind: "directory" }) },
      { type: "text", text: "，再用 " },
      { type: "chip", id: "3", chip: { kind: "command", name: "review" } },
      { type: "text", text: " 和 " },
      { type: "chip", id: "4", chip: { kind: "skill", name: "research" } },
      { type: "text", text: " 修改 " },
      { type: "chip", id: "5", chip: composerChipFromMention({ name: "index.ts", relativePath: "src/index.ts", kind: "file" }) }
    ];
    expect(serializeComposerSegments(segments)).toEqual({
      text: "先用 Skill「research」 读取 @docs/ ，再用 /review 和 Skill「research」 修改 @src/index.ts",
      invocations: [
        { kind: "skill", name: "research" },
        { kind: "command", name: "review" }
      ],
      hasContent: true,
      hasChips: true
    });
  });

  it("仅选单个 Skill/命令且无其它文本或引用时正文留空，保持历史单调用语义", () => {
    expect(serializeComposerSegments([
      { type: "chip", id: "1", chip: { kind: "skill", name: "daily-check" } }
    ])).toEqual({
      text: "",
      invocations: [{ kind: "skill", name: "daily-check" }],
      hasContent: true,
      hasChips: true
    });
  });

  it("触发器检测：支持中文/标点后直接敲 @ 与 /，同时拦截邮箱和路径", () => {
    expect(detectInlineTriggerAtText("将@foo")).toEqual({ kind: "mention", query: "foo", startOffset: 1, endOffset: 5 });
    expect(detectInlineTriggerAtText("将 @src/app")).toEqual({ kind: "mention", query: "src/app", startOffset: 2, endOffset: 10 });
    expect(detectInlineTriggerAtText("使用/design")).toEqual({ kind: "slash", query: "design", startOffset: 2, endOffset: 9 });
    expect(detectInlineTriggerAtText("，/skill:中文")).toEqual({ kind: "slash", query: "skill:中文", startOffset: 1, endOffset: 10 });
    expect(detectInlineTriggerAtText("someone@example.com")).toBeUndefined();
    expect(detectInlineTriggerAtText("https://example.com/a")).toBeUndefined();
    expect(detectInlineTriggerAtText("src/app.ts")).toBeUndefined();
    expect(detectInlineTriggerAtText("请分析 @docs/")).toEqual({ kind: "mention", query: "docs/", startOffset: 4, endOffset: 10 });
  });

  it("用户消息行内解析：保持顺序，并把未内联的历史 invocations 归到 leadingInvocations", () => {
    const inline = tokenizeUserMessageInline(
      "将 @src/app.ts ，使用 Skill「ChatAnyTime 配置」 和 /review 进行编辑",
      [{ kind: "skill", name: "ChatAnyTime 配置" }, { kind: "command", name: "review" }]
    );
    expect(inline.leadingInvocations).toEqual([]);
    expect(inline.parts).toEqual([
      { type: "text", text: "将 " },
      { type: "mention", token: "src/app.ts", isFolder: false, cleanPath: "src/app.ts", label: "app.ts" },
      { type: "text", text: " ，使用 " },
      { type: "invocation", kind: "skill", name: "ChatAnyTime 配置" },
      { type: "text", text: " 和 " },
      { type: "invocation", kind: "command", name: "review" },
      { type: "text", text: " 进行编辑" }
    ]);

    // 历史旧消息：invocations 不在正文里
    const legacy = tokenizeUserMessageInline("帮我改一下样式", [{ kind: "skill", name: "design-taste" }]);
    expect(legacy.leadingInvocations).toEqual([{ kind: "skill", name: "design-taste" }]);
    expect(legacy.parts).toEqual([{ type: "text", text: "帮我改一下样式" }]);
  });

  it("草稿序列化与消息回填均保留芯片顺序", () => {
    const segments: ComposerSegment[] = [
      { type: "text", text: "把 " },
      { type: "chip", id: "1", chip: composerChipFromMention({ name: "a.md", relativePath: "docs/a.md", kind: "file" }) },
      { type: "text", text: " 交给 " },
      { type: "chip", id: "2", chip: { kind: "skill", name: "polish" } }
    ];
    const draft = serializeComposerDraft(segments);
    const restoredDraft = deserializeComposerDraft(draft);
    expect(serializeComposerSegments(restoredDraft)).toEqual(serializeComposerSegments(segments));

    const serialized = serializeComposerSegments(segments);
    const editSegments = messageToComposerSegments(serialized.text, serialized.invocations);
    expect(serializeComposerSegments(editSegments)).toEqual(serialized);
  });
});
