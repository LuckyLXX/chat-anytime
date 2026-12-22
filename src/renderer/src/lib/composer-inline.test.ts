import { describe, expect, it } from "vitest";
import {
  collectInlineAttachmentIds,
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

  it("行内附件（粘贴文本 / 图片 / 文件）与 Skill 交错保序序列化、气泡切分与重新编辑还原", () => {
    const segments: ComposerSegment[] = [
      { type: "text", text: "请对比" },
      { type: "chip", id: "c1", chip: { kind: "attachment", attachmentId: "pt-1", attachmentKind: "text", name: "需求说明", badge: "520字" } },
      { type: "text", text: "和" },
      { type: "chip", id: "c2", chip: { kind: "attachment", attachmentId: "img-1", attachmentKind: "image", name: "设计稿.png" } },
      { type: "text", text: "，对照" },
      { type: "chip", id: "c3", chip: { kind: "attachment", attachmentId: "file-1", attachmentKind: "file", name: "schema.sql", relativePath: "db/schema.sql" } },
      { type: "text", text: "用" },
      { type: "chip", id: "c4", chip: { kind: "skill", name: "review" } },
      { type: "text", text: "检查" }
    ];
    expect(collectInlineAttachmentIds(segments)).toEqual(["pt-1", "img-1", "file-1"]);
    const serialized = serializeComposerSegments(segments);
    expect(serialized).toEqual({
      text: "请对比 粘贴文本「需求说明」 和 图片「设计稿.png」 ，对照 附件「schema.sql」 用 Skill「review」 检查",
      invocations: [{ kind: "skill", name: "review" }],
      hasContent: true,
      hasChips: true
    });

    const tokenized = tokenizeUserMessageInline(serialized.text, serialized.invocations, {
      pastedTexts: [{ kind: "text", id: "pt-1", name: "需求说明", content: "完整需求正文" }],
      fileAttachments: [{ kind: "file", name: "schema.sql", relativePath: "db/schema.sql" }],
      imageNames: ["设计稿.png"]
    });
    expect(tokenized.leadingInvocations).toEqual([]);
    expect(tokenized.leadingPastedTexts).toEqual([]);
    expect(tokenized.leadingFileAttachments).toEqual([]);
    expect(tokenized.parts).toEqual([
      { type: "text", text: "请对比 " },
      { type: "pastedText", id: "pt-1", name: "需求说明", content: "完整需求正文" },
      { type: "text", text: " 和 " },
      { type: "imageAttachment", name: "设计稿.png", index: 0 },
      { type: "text", text: " ，对照 " },
      { type: "fileAttachment", name: "schema.sql", relativePath: "db/schema.sql" },
      { type: "text", text: " 用 " },
      { type: "invocation", kind: "skill", name: "review" },
      { type: "text", text: " 检查" }
    ]);

    const restored = messageToComposerSegments(serialized.text, serialized.invocations, {
      pastedTexts: [{ kind: "text", id: "pt-1", name: "需求说明", content: "完整需求正文", attachmentId: "pt-1", badge: "6字" }],
      fileAttachments: [{ kind: "file", name: "schema.sql", relativePath: "db/schema.sql", attachmentId: "file-1" }],
      imageAttachments: [{ attachmentId: "img-1", name: "设计稿.png" }]
    });
    expect(serializeComposerSegments(restored)).toEqual(serialized);
    expect(collectInlineAttachmentIds(restored)).toEqual(["pt-1", "img-1", "file-1"]);

    // 附件不进跨会话字符串草稿
    expect(deserializeComposerDraft(serializeComposerDraft(segments))).toEqual([
      { type: "text", text: "请对比和，对照用" },
      { type: "chip", id: expect.any(String), chip: { kind: "skill", name: "review" } },
      { type: "text", text: "检查" }
    ]);
  });

  it("超长粘贴文本落盘为 .txt 文件后，气泡仍把 粘贴文本「标题」 识别为可点击文件胶囊不重复挂顶部", () => {
    const tokenized = tokenizeUserMessageInline(
      "帮我分析 粘贴文本「超长日志」 里的超时报错",
      [],
      {
        pastedTexts: [],
        fileAttachments: [
          { kind: "file", name: "超长日志.txt", relativePath: ".pidesktop/attachments/0123456789abcdef-超长日志.txt" }
        ]
      }
    );
    expect(tokenized.leadingFileAttachments).toEqual([]);
    expect(tokenized.parts).toEqual([
      { type: "text", text: "帮我分析 " },
      { type: "fileAttachment", name: "超长日志", relativePath: ".pidesktop/attachments/0123456789abcdef-超长日志.txt" },
      { type: "text", text: " 里的超时报错" }
    ]);
  });
});
