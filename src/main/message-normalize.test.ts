import { beforeEach, describe, expect, it } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { buildCommandPrompt } from "./command-catalog.js";
import { buildMultiInvocationPrompt } from "./invocation-prompt.js";
import { buildSkillPrompt } from "./skill-prompt.js";
import { normalizeMessages, resetNormalizeCacheForTest } from "./message-normalize.js";
import { formatPastedTextBlock, IMAGE_ATTACHMENTS_HEADER } from "../shared/user-message-display.js";

function user(text: string, timestamp: number): AgentMessage {
  return { role: "user", content: text, timestamp } as unknown as AgentMessage;
}

function assistant(text: string, timestamp: number): AgentMessage {
  return { role: "assistant", content: [{ type: "text", text }], timestamp } as unknown as AgentMessage;
}

describe("normalizeMessages 身份缓存", () => {
  beforeEach(() => {
    resetNormalizeCacheForTest();
  });

  it("同一消息对象二次归一化复用 ChatMessage 引用（快照热路径不再重复解析）", () => {
    const committed = [user("你好", 1), assistant("在", 2)];
    const first = normalizeMessages(committed);
    const second = normalizeMessages(committed);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
  });

  it("流式消息对象不缓存：每帧重算（内容在增长）", () => {
    const committed = user("问", 1);
    const streaming = assistant("正在输出", 3);
    const first = normalizeMessages([committed], streaming);
    const second = normalizeMessages([committed], streaming);
    expect(second[0]).toBe(first[0]); // committed 部分命中
    expect(second[1]).not.toBe(first[1]); // streaming 部分重算
    expect(second[1]?.streaming).toBe(true);
  });

  it("regenerate 截断/压缩重排导致 index 位移时，幸存消息重算（uuid 跟随 index）", () => {
    const early = user("第一条", 1);
    const late = assistant("第二条", 2);
    const before = normalizeMessages([early, late]);
    // 压缩移除了 early，late 的 index 从 1 变 0。
    const after = normalizeMessages([late]);
    expect(after[0]).not.toBe(before[1]);
    expect(after[0]?.uuid).toBe(`${2}-assistant-0`);
  });

  it("visible 序列中 role/display 过滤参与 index 计算（custom 非 display 不占位）", () => {
    const hiddenCustom = { role: "custom", customType: "audit", content: "x", display: false, timestamp: 5 } as unknown as AgentMessage;
    const visibleCustom = { role: "custom", customType: "progress", content: "y", display: true, timestamp: 6 } as unknown as AgentMessage;
    const result = normalizeMessages([user("问", 1), hiddenCustom, visibleCustom]);
    expect(result).toHaveLength(2);
    expect(result[1]?.role).toBe("extension");
    expect(result[1]?.uuid).toBe(`${6}-custom-1`); // hidden custom 不占 index
  });

  it("钩子上下文（pidesktop-hook-context）即使历史记录为 display:true 也不渲染到时间线，保证连续 assistant 不被拆断", () => {
    const legacyHookContext = { role: "custom", customType: "pidesktop-hook-context", content: "删除守卫：已放行删除 tmp-probe", display: true, details: { rule: "危险删除拦截", event: "tool_call" }, timestamp: 3 } as unknown as AgentMessage;
    const teamCustom = { role: "custom", customType: "pidesktop-team-message", content: "成员来信", display: true, timestamp: 5 } as unknown as AgentMessage;
    const result = normalizeMessages([user("修一下", 1), assistant("先改代码", 2), legacyHookContext, assistant("修好了", 4), teamCustom]);
    expect(result.map((item) => item.role)).toEqual(["user", "assistant", "assistant", "extension"]);
    expect(result[3]?.extension?.customType).toBe("pidesktop-team-message");
  });

  it("归一化行为回归：文本块、streaming 标志、错误透出", () => {
    const failing = { role: "assistant", content: [{ type: "text", text: "半截" }], timestamp: 9, errorMessage: "超时" } as unknown as AgentMessage;
    const result = normalizeMessages([failing]);
    expect(result[0]?.blocks).toEqual([{ type: "text", text: "半截" }]);
    expect(result[0]?.error).toBe("超时");
    expect(result[0]?.streaming).toBe(false);
    expect(result[0]?.aborted).toBeUndefined();
  });

  it("用户中止（stopReason=aborted）：剥离各家 SDK 英文原文，只留 aborted 标记", () => {
    const aborted = { role: "assistant", content: [], timestamp: 11, stopReason: "aborted", errorMessage: "This operation was aborted" } as unknown as AgentMessage;
    const result = normalizeMessages([aborted]);
    expect(result[0]?.error).toBeUndefined();
    expect(result[0]?.aborted).toBe(true);
    expect(result[0]?.blocks).toEqual([]);
  });

  it("带部分输出的中止：已生成内容保留，错误行不再透出", () => {
    const aborted = { role: "assistant", content: [{ type: "text", text: "写到一半" }], timestamp: 12, stopReason: "aborted", errorMessage: "Request aborted by user" } as unknown as AgentMessage;
    const result = normalizeMessages([aborted]);
    expect(result[0]?.blocks).toEqual([{ type: "text", text: "写到一半" }]);
    expect(result[0]?.error).toBeUndefined();
    expect(result[0]?.aborted).toBe(true);
  });

  it("Pi 把中止报成 stopReason=error 时也不爆红（中止原文降级为 aborted）", () => {
    const aborted = { role: "assistant", content: [{ type: "text", text: "半截输出" }], timestamp: 13, stopReason: "error", errorMessage: "This operation was aborted" } as unknown as AgentMessage;
    const result = normalizeMessages([aborted]);
    expect(result[0]?.error).toBeUndefined();
    expect(result[0]?.aborted).toBe(true);
  });

  it("stopReason=error + 真实错误仍然爆红（补救判定不洗白失败）", () => {
    const failed = { role: "assistant", content: [], timestamp: 14, stopReason: "error", errorMessage: "429 status code (no body)" } as unknown as AgentMessage;
    const result = normalizeMessages([failed]);
    expect(result[0]?.error).toBe("429 status code (no body)");
    expect(result[0]?.aborted).toBeUndefined();
  });
});

describe("normalizeMessages 斜杠调用徽标", () => {
  beforeEach(() => {
    resetNormalizeCacheForTest();
  });

  it("命令消息：徽标带命令名，气泡只回显参数正文，模板本体不透出", () => {
    const prompt = buildCommandPrompt("commit", "feat: 登录修复", "按规范生成提交信息：feat: 登录修复");
    const result = normalizeMessages([user(prompt, 1)]);
    expect(result[0]?.invocations).toEqual([{ kind: "command", name: "commit" }]);
    expect(result[0]?.blocks).toEqual([{ type: "text", text: "feat: 登录修复" }]);
  });

  it("无参数命令：徽标仍在，正文为空块列表", () => {
    const prompt = buildCommandPrompt("review", "", "审查当前分支");
    const result = normalizeMessages([user(prompt, 1)]);
    expect(result[0]?.invocations).toEqual([{ kind: "command", name: "review" }]);
    expect(result[0]?.blocks).toEqual([]);
  });

  it("旧 skill marker 归一成单项调用（读旧会话无差异）", () => {
    const skillExecution = buildSkillPrompt("demo", "要求", "使用 Skill「demo」完成任务。");
    const result = normalizeMessages([user(skillExecution, 1)]);
    expect(result[0]?.invocations).toEqual([{ kind: "skill", name: "demo" }]);
  });

  it("多调用 marker：徽标按选择顺序保留全部调用，气泡只回显共享文本一次", () => {
    const prompt = buildMultiInvocationPrompt(
      [{ kind: "skill", name: "a" }, { kind: "command", name: "commit" }],
      "修复登录",
      [
        "使用以下 Skill / 命令完成任务（共 2 项，按顺序执行）。",
        "【Skill：a】",
        "读取文件",
        "【命令：/commit】",
        "按规范生成",
        "用户要求：",
        "修复登录"
      ].join("\n\n")
    );
    const result = normalizeMessages([user(prompt, 3)]);
    expect(result[0]?.invocations).toEqual([{ kind: "skill", name: "a" }, { kind: "command", name: "commit" }]);
    expect(result[0]?.blocks).toEqual([{ type: "text", text: "修复登录" }]);
  });

  it("坏 marker（空调用清单）当普通文本，不误判", () => {
    const broken = buildMultiInvocationPrompt([], "", "正文");
    const result = normalizeMessages([user(broken, 4)]);
    expect(result[0]?.invocations).toBeUndefined();
  });

  it("命令消息携带图片附件时图片块保留", () => {
    const prompt = buildCommandPrompt("截图分析", "看这张图", "分析：看这张图");
    const withImage = { role: "user", content: [{ type: "text", text: prompt }, { type: "image", data: "abc", mimeType: "image/png" }], timestamp: 2 } as unknown as AgentMessage;
    const result = normalizeMessages([withImage]);
    expect(result[0]?.invocations).toEqual([{ kind: "command", name: "截图分析" }]);
    expect(result[0]?.blocks).toEqual([{ type: "text", text: "看这张图" }, { type: "image", data: "abc", mimeType: "image/png" }]);
  });

  it("用户文件附件提示词被剥离到 attachments，正文与哈希前缀保持干净", () => {
    const prompt = [
      "请分析这几个文件",
      "",
      "项目文件附件（请使用 read 工具按需读取）：",
      "- .pidesktop/attachments/0123456789abcdef-需求.docx",
      "- src/index.ts"
    ].join("\n");
    const result = normalizeMessages([user(prompt, 3)]);
    expect(result[0]?.blocks).toEqual([{ type: "text", text: "请分析这几个文件" }]);
    expect(result[0]?.attachments).toEqual([
      { kind: "file", name: "需求.docx", relativePath: ".pidesktop/attachments/0123456789abcdef-需求.docx" },
      { kind: "file", name: "src/index.ts".split("/").at(-1)!, relativePath: "src/index.ts" }
    ]);
  });

  it("Skill/命令与文件附件同时发送时，附件不被 invocation 解析吞掉", () => {
    const innerText = "审查一下\n\n项目文件附件（请使用 read 工具按需读取）：\n- src/app.ts";
    const prompt = buildMultiInvocationPrompt(
      [{ kind: "skill", name: "review" }],
      innerText,
      "展开正文"
    );
    const result = normalizeMessages([user(prompt, 4)]);
    expect(result[0]?.invocations).toEqual([{ kind: "skill", name: "review" }]);
    expect(result[0]?.blocks).toEqual([{ type: "text", text: "审查一下" }]);
    expect(result[0]?.attachments).toEqual([
      { kind: "file", name: "app.ts", relativePath: "src/app.ts" }
    ]);
  });

  it("用户图片附件本地路径提示词在气泡展示层被剥离，不污染正文也不重复生成文件卡片", () => {
    const prompt = [
      "把这张图插进文档",
      "",
      IMAGE_ATTACHMENTS_HEADER,
      "- .pidesktop/attachments/0123456789abcdef-剪贴板图片.png"
    ].join("\n");
    const withImage = {
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "image", data: "YWJj", mimeType: "image/png" }
      ],
      timestamp: 5
    } as unknown as AgentMessage;
    const result = normalizeMessages([withImage]);
    expect(result[0]?.blocks).toEqual([
      { type: "text", text: "把这张图插进文档" },
      { type: "image", data: "YWJj", mimeType: "image/png" }
    ]);
    expect(result[0]?.attachments).toBeUndefined();
    expect(result[0]?.imageAttachments).toEqual([
      { name: "剪贴板图片.png", relativePath: ".pidesktop/attachments/0123456789abcdef-剪贴板图片.png" }
    ]);
  });

  it("带超大图缩放提示词时，仍能剥离图片路径与视觉提示并把文件附件提成卡片", () => {
    const prompt = [
      "结合这两份材料一起写",
      "",
      "项目文件附件（请使用 read 工具按需读取）：",
      "- .pidesktop/attachments/2f6e23a3663afd9f-重点工作.pdf",
      "",
      IMAGE_ATTACHMENTS_HEADER,
      "- .pidesktop/attachments/48a38566c8a60ce4-image.png",
      "",
      "【附带 1 张图片，请调用 recognize_images 工具识别后再回答。】",
      "",
      "[Image: original 5124x1681, displayed at 2000x656. Multiply coordinates by 2.56 to map to original image.]"
    ].join("\n");
    const withImage = {
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "image", data: "YWJj", mimeType: "image/png" }
      ],
      timestamp: 6
    } as unknown as AgentMessage;
    const result = normalizeMessages([withImage]);
    expect(result[0]?.blocks).toEqual([
      { type: "text", text: "结合这两份材料一起写" },
      { type: "image", data: "YWJj", mimeType: "image/png" }
    ]);
    expect(result[0]?.attachments).toEqual([
      { kind: "file", name: "重点工作.pdf", relativePath: ".pidesktop/attachments/2f6e23a3663afd9f-重点工作.pdf" }
    ]);
    expect(result[0]?.imageAttachments).toEqual([
      { name: "image.png", relativePath: ".pidesktop/attachments/48a38566c8a60ce4-image.png" }
    ]);
  });

  it("尾部粘贴文本块与多张图片路径被归一到 pastedTexts 与 imageAttachments，供气泡行内胶囊渲染", () => {
    const prompt = [
      "服务器清单 图片「image.png」 ，告警信息 图片「image-2.png」 ，结合 粘贴文本「演练说明」 排查原因",
      "",
      formatPastedTextBlock({
        id: "pt-1",
        name: "演练说明",
        content: "故障注入时间：15:30\n影响节点：node-1"
      }),
      "",
      IMAGE_ATTACHMENTS_HEADER,
      "- .pidesktop/attachments/1111111111111111-image.png",
      "- .pidesktop/attachments/2222222222222222-image-2.png"
    ].join("\n");
    const withImages = {
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "image", data: "AAAA", mimeType: "image/png" },
        { type: "image", data: "BBBB", mimeType: "image/png" }
      ],
      timestamp: 7
    } as unknown as AgentMessage;
    const result = normalizeMessages([withImages]);
    expect(result[0]?.blocks).toEqual([
      { type: "text", text: "服务器清单 图片「image.png」 ，告警信息 图片「image-2.png」 ，结合 粘贴文本「演练说明」 排查原因" },
      { type: "image", data: "AAAA", mimeType: "image/png" },
      { type: "image", data: "BBBB", mimeType: "image/png" }
    ]);
    expect(result[0]?.pastedTexts).toEqual([
      { id: "pt-1", name: "演练说明", content: "故障注入时间：15:30\n影响节点：node-1" }
    ]);
    expect(result[0]?.imageAttachments).toEqual([
      { name: "image.png", relativePath: ".pidesktop/attachments/1111111111111111-image.png" },
      { name: "image-2.png", relativePath: ".pidesktop/attachments/2222222222222222-image-2.png" }
    ]);
  });
});
