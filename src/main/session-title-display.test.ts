import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCommandPrompt } from "./command-catalog.js";
import { buildMultiInvocationPrompt, composeInvocationBody } from "./invocation-prompt.js";
import { displaySessionTitle } from "./session-title-display.js";
import { buildSkillPrompt } from "./skill-prompt.js";
import { formatPastedTextBlock, IMAGE_ATTACHMENTS_HEADER } from "../shared/user-message-display.js";

/**
 * 侧栏标题的展示归一化：用户消息气泡早就能解析 marker，但标题取自
 * `firstMessage` 原文，实测会出现 `<!-- pidesktop-skill-display:ey…`。
 * 这里钉住标题口径（见 session-title-display.ts 的模块注释）。
 */

const SKILL = "pidesktop-theme-creator";
const USER_TEXT = "themes/ 使用最新的skill，重构一下目录下的几个主题";

/** 与 runtime-skills.buildRuntimeSkillBody 同构（有 read 工具时的那一支）。 */
function skillBody(name: string, userText?: string): string {
  return [
    `使用 Skill「${name}」完成任务。`,
    `首先调用 read 工具读取 Skill 文件：D:\\Utools插件\\PiDesktop\\resources\\skills\\${name}\\SKILL.md`,
    "完整阅读后遵循其中的说明；其中的相对路径均以该 Skill 文件所在目录为基准。",
    userText ? `用户要求：\n${userText}` : undefined
  ].filter(Boolean).join("\n\n");
}

describe("displaySessionTitle", () => {
  it("shows the user's own ask for a skill invocation instead of the raw marker", () => {
    const prompt = buildSkillPrompt(SKILL, USER_TEXT, skillBody(SKILL, USER_TEXT));
    expect(prompt.startsWith("<!-- pidesktop-skill-display:")).toBe(true);
    expect(displaySessionTitle(prompt)).toBe(USER_TEXT);
  });

  it("falls back to the skill name when the invocation carried no text", () => {
    const prompt = buildSkillPrompt(SKILL, "", skillBody(SKILL));
    expect(displaySessionTitle(prompt)).toBe(SKILL);
  });

  it("keeps the command name for custom slash commands (args alone are meaningless)", () => {
    const withArgs = buildCommandPrompt("review", "src/main/pi-runtime.ts", "审查 src/main/pi-runtime.ts");
    expect(displaySessionTitle(withArgs)).toBe("/review · src/main/pi-runtime.ts");
    const withoutArgs = buildCommandPrompt("daily", "", "每日巡检模板");
    expect(displaySessionTitle(withoutArgs)).toBe("/daily");
  });

  it("labels every invocation in a multi-call message", () => {
    const prompt = buildMultiInvocationPrompt(
      [{ kind: "skill", name: "code-review" }, { kind: "command", name: "commit" }],
      "帮我检查一下这次改动",
      composeInvocationBody([
        { kind: "skill", name: "code-review", body: "【Skill：code-review】\n正文" },
        { kind: "command", name: "commit", body: "【命令：/commit】\n正文" }
      ], "帮我检查一下这次改动")
    );
    expect(displaySessionTitle(prompt)).toBe("code-review + /commit · 帮我检查一下这次改动");
  });

  it("still recovers the user's ask when the marker is corrupt", () => {
    const broken = `<!-- pidesktop-skill-display:!!!not-base64!!! -->\n${skillBody(SKILL, USER_TEXT)}`;
    expect(displaySessionTitle(broken)).toBe(USER_TEXT);
  });

  it("never leaks an inlined SKILL.md body into the title", () => {
    const inline = [
      "<!-- pidesktop-skill-display:!!! -->",
      `使用 Skill「${SKILL}」完成任务。`,
      "当前助手未启用本地 read 工具，已直接附带 Skill 文件（D:\\skills\\SKILL.md）的完整说明；请完整阅读并遵循其中的要求。",
      `<skill_content path="D:\\skills\\SKILL.md">`,
      "# PiDesktop 主题规范\n\n" + "很长很长的技能正文。".repeat(200),
      "</skill_content>",
      `用户要求：\n${USER_TEXT}`
    ].join("\n\n");
    expect(displaySessionTitle(inline)).toBe(USER_TEXT);
  });

  it("flattens multi-line asks and clamps runaway text", () => {
    const prompt = buildSkillPrompt(SKILL, "第一行要求\n\n第二行补充", skillBody(SKILL, "第一行要求\n\n第二行补充"));
    expect(displaySessionTitle(prompt)).toBe("第一行要求 第二行补充");

    const long = "很长的要求".repeat(100);
    const clamped = displaySessionTitle(buildSkillPrompt(SKILL, long, skillBody(SKILL, long)));
    expect(clamped?.endsWith("…")).toBe(true);
    expect(clamped?.length).toBeLessThanOrEqual(161);
  });

  it("leaves ordinary titles untouched (IM, automation, renames, plain messages)", () => {
    expect(displaySessionTitle("飞书 · ou_12345")).toBe("飞书 · ou_12345");
    expect(displaySessionTitle("自动化 · 每日新闻")).toBe("自动化 · 每日新闻");
    expect(displaySessionTitle("第一行\n第二行")).toBe("第一行\n第二行");
    expect(displaySessionTitle("(no messages)")).toBe("(no messages)");
  });

  it("prefers the persisted name over the first message, same as before", () => {
    const prompt = buildSkillPrompt(SKILL, USER_TEXT, skillBody(SKILL, USER_TEXT));
    expect(displaySessionTitle("置顶标题", prompt)).toBe("置顶标题");
    expect(displaySessionTitle(undefined, "", prompt)).toBe(USER_TEXT);
    expect(displaySessionTitle(undefined, "")).toBeUndefined();
  });

  it("strips trailing pasted-text blocks and attachment lists from sidebar titles", () => {
    const withPastedAndImage = [
      "请对比 粘贴文本「演练说明」 和 图片「image.png」",
      "",
      formatPastedTextBlock({ id: "pt-1", name: "演练说明", content: "完整正文内容" }),
      "",
      IMAGE_ATTACHMENTS_HEADER,
      "- .pidesktop/attachments/1111111111111111-image.png"
    ].join("\n");
    expect(displaySessionTitle(withPastedAndImage)).toBe("请对比 粘贴文本「演练说明」 和 图片「image.png」");

    const skillWithPasted = [
      buildSkillPrompt(SKILL, "结合 粘贴文本「演练说明」 审查", skillBody(SKILL, "结合 粘贴文本「演练说明」 审查")),
      "",
      formatPastedTextBlock({ id: "pt-1", name: "演练说明", content: "完整正文内容" })
    ].join("\n");
    expect(displaySessionTitle(skillWithPasted)).toBe("结合 粘贴文本「演练说明」 审查");
  });
});

describe("session title display wiring", () => {
  const catalog = readFileSync(new URL("./session-catalog.ts", import.meta.url), "utf8");
  const runtime = readFileSync(new URL("./pi-runtime.ts", import.meta.url), "utf8");

  it("routes both title assembly points through the display normalizer", () => {
    // 两处镜像（磁盘全量扫描 + 启动首帧索引水合）都要走同一份口径，
    // 漏一处的表现是「首帧闪一串 marker，刷新后才正常」。
    expect(catalog).toContain('import { displaySessionTitle } from "./session-title-display.js";');
    expect(catalog).toContain("title: displaySessionTitle(item.name, item.firstMessage) ?? NEW_SESSION_TITLE");
    expect(runtime).toContain('import { displaySessionTitle } from "./session-title-display.js";');
    expect(runtime).toContain('title: displaySessionTitle(summary.name, summary.firstMessage) ?? "新会话"');
  });

  it("no longer feeds the raw first message straight into a title", () => {
    expect(catalog).not.toContain("item.name || item.firstMessage");
    expect(runtime).not.toContain("summary.name || summary.firstMessage");
  });
});
