import { describe, expect, it } from "vitest";
import {
  cleanAttachmentDisplayName,
  extractFileAttachmentsBlock,
  formatPastedTextBlock,
  formatQueuedMessageDisplay,
  IMAGE_ATTACHMENTS_HEADER,
  isImageOnlyQueuePlaceholder,
  parseBrowserPickText,
  parsePreviewSelectionText,
  parseQueuedMessageForEdit,
  stripPiImageHints,
  stripTrailingImageAttachmentsBlock
} from "./user-message-display.js";
import { derivePastedTextTitle, normalizePastedTextFoldSettings, shouldFoldPastedText } from "./pasted-text.js";

describe("user-message-display", () => {
  it("清洗导入附件的 16 位哈希前缀与路径", () => {
    expect(cleanAttachmentDisplayName(".pidesktop/attachments/0123456789abcdef-设计稿.docx")).toBe("设计稿.docx");
    expect(cleanAttachmentDisplayName("src\\renderer\\App.tsx")).toBe("App.tsx");
    expect(cleanAttachmentDisplayName("README.md")).toBe("README.md");
  });

  it("剥离结尾的项目文件附件提示词并去重还原列表", () => {
    const raw = [
      "请帮我总结这两个文档",
      "",
      "项目文件附件（请使用 read 工具按需读取）：",
      "- .pidesktop/attachments/0123456789abcdef-report.pdf",
      "- docs/notes.md",
      "- docs/notes.md"
    ].join("\n");
    const result = extractFileAttachmentsBlock(raw);
    expect(result.text).toBe("请帮我总结这两个文档");
    expect(result.attachments).toEqual([
      { kind: "file", name: "report.pdf", relativePath: ".pidesktop/attachments/0123456789abcdef-report.pdf" },
      { kind: "file", name: "notes.md", relativePath: "docs/notes.md" }
    ]);
  });

  it("仅发送文件附件（无正文）也能正确剥离提示词", () => {
    const raw = "项目文件附件（请使用 read 工具按需读取）：\n- package.json";
    const result = extractFileAttachmentsBlock(raw);
    expect(result.text).toBe("");
    expect(result.attachments).toEqual([{ kind: "file", name: "package.json", relativePath: "package.json" }]);
  });

  it("剥离图片附件本地路径提示词且不混入文件附件卡片（兼容与文件块同发）", () => {
    const raw = [
      "把这张图替换到文档中",
      "",
      "项目文件附件（请使用 read 工具按需读取）：",
      "- docs/report.docx",
      "",
      IMAGE_ATTACHMENTS_HEADER,
      "- .pidesktop/attachments/0123456789abcdef-剪贴板图片.png",
      "- assets/banner.png"
    ].join("\n");
    const result = extractFileAttachmentsBlock(raw);
    expect(result.text).toBe("把这张图替换到文档中");
    expect(result.attachments).toEqual([{ kind: "file", name: "report.docx", relativePath: "docs/report.docx" }]);
    expect(result.imagePaths).toEqual([
      ".pidesktop/attachments/0123456789abcdef-剪贴板图片.png",
      "assets/banner.png"
    ]);
  });

  it("纯图片发送（无正文）剥离图片路径提示词后正文为空", () => {
    const raw = `${IMAGE_ATTACHMENTS_HEADER}\n- .pidesktop/attachments/0123456789abcdef-剪贴板图片.png`;
    const result = extractFileAttachmentsBlock(raw);
    expect(result.text).toBe("");
    expect(result.attachments).toEqual([]);
    expect(result.imagePaths).toEqual([".pidesktop/attachments/0123456789abcdef-剪贴板图片.png"]);
    expect(formatQueuedMessageDisplay(`${raw}\n\n【附带 1 张图片，请调用 recognize_images 工具识别后再回答。】`)).toEqual({
      text: "",
      fileCount: 0,
      invocationNames: []
    });
  });

  it("尾部带 Pi 图片缩放/转换/视觉识别提示词时仍完整剥离并还原文件附件", () => {
    const raw = [
      "这是25 26年的重点工作，我觉得我们的研究应该结合架构运维工作的演进来写",
      "",
      "项目文件附件（请使用 read 工具按需读取）：",
      "- .pidesktop/attachments/2f6e23a3663afd9f-个人产品研发部2025年架构运维重点工作.pdf",
      "",
      IMAGE_ATTACHMENTS_HEADER,
      "- .pidesktop/attachments/48a38566c8a60ce4-image.png",
      "",
      "【附带 1 张图片，请调用 recognize_images 工具识别后再回答。】",
      "",
      "[Image converted from image/bmp to image/png.]",
      "[Image: original 5124x1681, displayed at 2000x656. Multiply coordinates by 2.56 to map to original image.]"
    ].join("\n");
    const result = extractFileAttachmentsBlock(raw);
    expect(result.text).toBe("这是25 26年的重点工作，我觉得我们的研究应该结合架构运维工作的演进来写");
    expect(result.attachments).toEqual([
      {
        kind: "file",
        name: "个人产品研发部2025年架构运维重点工作.pdf",
        relativePath: ".pidesktop/attachments/2f6e23a3663afd9f-个人产品研发部2025年架构运维重点工作.pdf"
      }
    ]);
    expect(result.imagePaths).toEqual([".pidesktop/attachments/48a38566c8a60ce4-image.png"]);
  });

  it("stripPiImageHints 只剥离尾部提示，不误删正文中间引用的同类文本", () => {
    expect(stripPiImageHints("\n\n[Image: original 4000x3000, displayed at 2000x1500. Multiply coordinates by 2.00 to map to original image.]")).toBe("");
    const quoted = "你看这行日志：\n\n[Image: original 5124x1681, displayed at 2000x656. Multiply coordinates by 2.56 to map to original image.]\n\n怎么回事？";
    expect(stripPiImageHints(quoted)).toBe(quoted);
  });

  it("识别纯图片排队占位文本", () => {
    expect(isImageOnlyQueuePlaceholder("（图片）", true)).toBe(true);
    expect(isImageOnlyQueuePlaceholder("（图片）", false)).toBe(false);
    expect(isImageOnlyQueuePlaceholder("看下这张图", true)).toBe(false);
  });

  it("解析预览选区修改消息", () => {
    const raw = [
      "【预览选区修改】",
      "来源：docs/plan.md",
      "",
      "选中内容：",
      "第一段内容",
      "第二行",
      "",
      "修改意见：",
      "把这一段改得更简洁"
    ].join("\n");
    expect(parsePreviewSelectionText(raw)).toEqual({
      source: "docs/plan.md",
      selectedText: "第一段内容\n第二行",
      feedback: "把这一段改得更简洁"
    });
  });

  it("解析内置浏览器元素拾取消息（含与不含备注）", () => {
    const withNote = [
      "【来自内置浏览器】",
      "页面：https://example.com/login",
      '元素：<button type="submit"> "登录"',
      "路径：form > button.primary",
      "链接：https://example.com/auth",
      "",
      "内容：",
      "登录",
      "",
      "把这个按钮改成圆角渐变样式"
    ].join("\n");
    expect(parseBrowserPickText(withNote)).toEqual({
      url: "https://example.com/login",
      element: '<button type="submit"> "登录"',
      path: "form > button.primary",
      href: "https://example.com/auth",
      snippet: "登录",
      note: "把这个按钮改成圆角渐变样式"
    });

    const withoutSnippet = [
      "【来自内置浏览器】",
      "页面：https://example.com",
      "元素：<input>"
    ].join("\n");
    expect(parseBrowserPickText(withoutSnippet)).toEqual({
      url: "https://example.com",
      element: "<input>",
      note: ""
    });
  });

  it("格式化排队消息显示文本并隐藏 marker 与附件提示词", () => {
    const json = JSON.stringify({ invocations: [{ kind: "skill", name: "review" }, { kind: "command", name: "fix" }], text: "检查这里\n\n项目文件附件（请使用 read 工具按需读取）：\n- a.ts" });
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const meta = btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
    const raw = `<!-- pidesktop-invoke-display:${meta} -->\n展开提示词\n\n【附带 1 张图片，请调用 recognize_images 工具识别后再回答。】`;
    expect(formatQueuedMessageDisplay(raw)).toEqual({
      text: "检查这里",
      fileCount: 1,
      invocationNames: ["review", "/fix"]
    });
  });

  it("剥离多个尾部粘贴文本块（含多行与代码块）并保持原始顺序", () => {
    const first = formatPastedTextBlock({ id: "pt-1", name: "需求说明", content: "第一段\n```ts\nconst x = 1;\n```" });
    const second = formatPastedTextBlock({ id: "pt-2", name: "错误栈", content: "Error: boom\n  at main.ts:12" });
    const raw = [
      "请对比 粘贴文本「需求说明」 和 粘贴文本「错误栈」",
      "",
      first,
      "",
      second,
      "",
      "项目文件附件（请使用 read 工具按需读取）：",
      "- src/app.ts"
    ].join("\n");
    const result = extractFileAttachmentsBlock(raw);
    expect(result.text).toBe("请对比 粘贴文本「需求说明」 和 粘贴文本「错误栈」");
    expect(result.pastedTexts).toEqual([
      { kind: "text", id: "pt-1", name: "需求说明", content: "第一段\n```ts\nconst x = 1;\n```" },
      { kind: "text", id: "pt-2", name: "错误栈", content: "Error: boom\n  at main.ts:12" }
    ]);
    expect(result.attachments).toEqual([{ kind: "file", name: "app.ts", relativePath: "src/app.ts" }]);
    expect(formatQueuedMessageDisplay(raw)).toEqual({
      text: "请对比 粘贴文本「需求说明」 和 粘贴文本「错误栈」",
      fileCount: 3,
      invocationNames: []
    });
  });

  it("粘贴长文本折叠阈值判定与配置归一化", () => {
    expect(shouldFoldPastedText("a".repeat(499), undefined)).toBe(false);
    expect(shouldFoldPastedText("a".repeat(500), undefined)).toBe(true);
    expect(shouldFoldPastedText(Array.from({ length: 15 }, (_, i) => `line ${i}`).join("\n"), undefined)).toBe(true);
    expect(shouldFoldPastedText("a".repeat(2000), { enabled: false })).toBe(false);
    expect(shouldFoldPastedText("a".repeat(80), { enabled: true, charThreshold: 60 })).toBe(true);
    expect(normalizePastedTextFoldSettings({ enabled: true, charThreshold: 500, lineThreshold: 15 })).toBeUndefined();
    expect(normalizePastedTextFoldSettings({ enabled: true, charThreshold: 20, lineThreshold: 999 })).toEqual({
      enabled: true,
      charThreshold: 50,
      lineThreshold: 500
    });
    expect(derivePastedTextTitle("# 【支付清分改造方案】\n正文内容", 1)).toBe("支付清分改造方案");
  });

  it("排队消息编辑解析保留粘贴文本与文件附件，且仅剥图片路径清单时保留正文与粘贴文本", () => {
    const pasted = formatPastedTextBlock({ id: "pt-9", name: "排查步骤", content: "步骤一\n步骤二" });
    const raw = [
      "请看 粘贴文本「排查步骤」 和 附件「a.ts」 以及 图片「shot.png」",
      "",
      pasted,
      "",
      "项目文件附件（请使用 read 工具按需读取）：",
      "- src/a.ts",
      "",
      IMAGE_ATTACHMENTS_HEADER,
      "- .pidesktop/attachments/1111111111111111-shot.png"
    ].join("\n");
    const forEdit = parseQueuedMessageForEdit(raw);
    expect(forEdit.text).toBe("请看 粘贴文本「排查步骤」 和 附件「a.ts」 以及 图片「shot.png」");
    expect(forEdit.pastedTexts).toEqual([{ kind: "text", id: "pt-9", name: "排查步骤", content: "步骤一\n步骤二" }]);
    expect(forEdit.fileAttachments).toEqual([{ kind: "file", name: "a.ts", relativePath: "src/a.ts" }]);
    expect(forEdit.imagePaths).toEqual([".pidesktop/attachments/1111111111111111-shot.png"]);

    const imgOnly = stripTrailingImageAttachmentsBlock(raw);
    expect(imgOnly.imagePaths).toEqual([".pidesktop/attachments/1111111111111111-shot.png"]);
    expect(imgOnly.text).toContain("<!-- pidesktop-pasted-text:start:pt-9:");
    expect(imgOnly.text).toContain("- src/a.ts");
    expect(imgOnly.text).not.toContain(IMAGE_ATTACHMENTS_HEADER);
  });
});
