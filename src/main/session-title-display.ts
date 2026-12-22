import type { SlashInvocation } from "../shared/protocol.js";
import { extractFileAttachmentsBlock, FILE_ATTACHMENTS_HEADER, IMAGE_ATTACHMENTS_HEADER } from "../shared/user-message-display.js";
import { parseInvocationPrompt } from "./invocation-prompt.js";

/**
 * 侧栏会话标题的**展示层**归一化（2026-12-01）。
 *
 * 起因：会话标题取的是「第一条 user 消息原文」（`SessionFileSummary.firstMessage`
 * → `SessionSummary.title`）。从会话首行发起斜杠调用时，那条消息是以
 * `<!-- pidesktop-skill-display:<base64> -->` 开头的 marker + 展开模板，
 * 于是侧栏列表直接显示 `<!-- pidesktop-skill-display:ey…` —— 用户看不出
 * 这个会话到底在做什么。用户消息气泡本身没问题（它走 `parseInvocationPrompt`
 * 渲染徽标），只有标题这条链路漏掉了同一套解析。
 *
 * 口径（只改展示，不改数据）：
 * - 普通消息原样返回（IM 的「通道名 · 对方」、自动化的「自动化 · 任务名」、
 *   用户重命名后的名字都是人类可读文本，一个字符都不动）；
 * - 单个 Skill 调用：优先用用户要求正文（技能名通常已在正文里，重复前缀只会
 *   挤掉真正有用的信息）；
 * - 自定义命令与多调用：`调用名 · 正文`（`/review src/a.ts` 只留参数会莫名其妙）；
 * - 没有正文（只点了 `/skill:xxx` 不发要求）：退回调用名，命令带 `/` 前缀；
 * - marker 坏掉时也不把 `<!-- … -->` 露到列表：剥掉 marker/模板行再取正文。
 *
 * **不碰** `firstMessage` 本身：那份字段与 Pi 的 `SessionManager.listAll`
 * 逐字段对拍（见 session-summary-cache.ts 的模块注释），语义是「消息原文」，
 * 历史会话/钩子/检索索引都按原文工作。归一化只发生在组装标题的两个入口
 * （`session-catalog.summarizeAllSessions` 与 `pi-runtime.hydrateSessionsFromIndex`），
 * 所以**旧会话无需迁移**，重启或下一次列表刷新即变可读。
 */

/** 展示层标题上限：悬停 tooltip 要能看全，但不允许一条长消息把列表帧撑大。 */
const DISPLAY_TITLE_MAX = 160;

/** marker 与旧版 Skill 模板的共同开头：只有这两类文本走解析，普通标题零成本返回。 */
const MARKER_PREFIX = "<!-- pidesktop-";
const LEGACY_SKILL_PREFIX = "使用 Skill「";

/** 旧版/坏 marker 文本里的模板行（剥掉后剩下的才是用户写的内容）。 */
const TEMPLATE_LINE_PATTERNS: readonly RegExp[] = [
  /^<!--.*-->$/u,
  /^使用 Skill「[^」]*」完成任务。$/u,
  /^使用以下 Skill \/ 命令完成任务（共 \d+ 项，按顺序执行）。$/u,
  /^首先调用 read 工具读取 Skill 文件：/u,
  /^完整阅读后遵循其中的说明；/u,
  /^当前助手未启用本地 read 工具/u,
  /^【Skill：/u,
  /^【命令：\//u
];

/**
 * 取第一个能作为标题显示的候选文案。
 *
 * 参数顺序即优先级，与 Pi/本应用既有的取名口径一致：`name`（用户重命名、
 * IM 通道名、自动化任务名）→ `firstMessage`（消息原文）。全部不可用时返回
 * `undefined`，由调用方套「新会话」兜底（不在这里写死，避免两处口径漂移）。
 */
export function displaySessionTitle(...candidates: Array<string | undefined | null>): string | undefined {
  for (const candidate of candidates) {
    const title = displayOne(candidate);
    if (title) return title;
  }
  return undefined;
}

function stripTrailingAttachmentNoise(raw: string): string {
  if (
    !raw.includes("<!-- pidesktop-pasted-text:") &&
    !raw.includes(FILE_ATTACHMENTS_HEADER) &&
    !raw.includes(IMAGE_ATTACHMENTS_HEADER) &&
    !raw.includes("【附带 ") &&
    !raw.includes("[Image:")
  ) {
    return raw;
  }
  const stripped = extractFileAttachmentsBlock(raw);
  if (stripped.text.trim()) return stripped.text;
  if (stripped.pastedTexts.length > 0) return `粘贴文本「${stripped.pastedTexts[0]!.name}」`;
  if (stripped.attachments.length > 0) return `附件「${stripped.attachments[0]!.name}」`;
  return stripped.text;
}

function displayOne(candidate: string | undefined | null): string | undefined {
  const raw = typeof candidate === "string" ? candidate.trim() : "";
  if (!raw) return undefined;
  const cleanedRaw = stripTrailingAttachmentNoise(raw);
  if (!cleanedRaw.startsWith(MARKER_PREFIX) && !cleanedRaw.startsWith(LEGACY_SKILL_PREFIX)) {
    return cleanedRaw || undefined;
  }
  const display = parseInvocationPrompt(cleanedRaw);
  if (display) {
    const body = compact(stripTrailingAttachmentNoise(display.text));
    // 单个 Skill：正文就是用户的原意；其余（命令 / 多调用）调用名是必要上下文。
    if (body && display.invocations.length === 1 && display.invocations[0]!.kind === "skill") return body;
    const label = invocationLabel(display.invocations);
    if (label && body) return clamp(`${label} · ${body}`);
    return label ?? body;
  }
  // 坏 marker（base64 坏掉、模板改过版本）：剥掉模板行再取正文，绝不显示 marker。
  return stripTemplateNoise(cleanedRaw);
}

function invocationLabel(invocations: readonly SlashInvocation[]): string | undefined {
  const labels = invocations
    .map((item) => (item.kind === "command" ? `/${item.name}` : item.name))
    .filter((label) => label.trim().length > 0);
  return labels.length > 0 ? labels.join(" + ") : undefined;
}

/** 压平多行并限长：侧栏是单行省略，工具提示要能读完整，先把控制字符清掉。 */
function compact(text: string): string | undefined {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat ? clamp(flat) : undefined;
}

function clamp(text: string): string {
  return text.length > DISPLAY_TITLE_MAX ? `${text.slice(0, DISPLAY_TITLE_MAX)}…` : text;
}

/**
 * 坏 marker 的兜底：逐行丢掉 marker/模板行与内联 `<skill_content>` 大段正文，
 * 「用户要求：」之后的整段即为正文。真实旧会话（无 read 工具的轻助手会把整份
 * SKILL.md 内联进来）靠这条不把几 KB 的技能说明变成标题。
 */
function stripTemplateNoise(raw: string): string | undefined {
  const body: string[] = [];
  let afterUserHint = false;
  let inSkillContent = false;
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (inSkillContent) {
      if (trimmed.startsWith("</skill_content>")) inSkillContent = false;
      continue;
    }
    if (trimmed.startsWith("<skill_content")) {
      inSkillContent = true;
      continue;
    }
    if (trimmed === "用户要求：") {
      afterUserHint = true;
      continue;
    }
    if (!afterUserHint && TEMPLATE_LINE_PATTERNS.some((pattern) => pattern.test(trimmed))) continue;
    body.push(trimmed);
  }
  return compact(body.join(" "));
}
