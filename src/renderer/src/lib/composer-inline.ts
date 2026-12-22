import type { SlashInvocation, WorkspaceFileSearchEntry } from "../../../shared/protocol";
import {
  cleanAttachmentDisplayName,
  type NormalizedFileAttachment,
  type NormalizedPastedTextAttachment
} from "../../../shared/user-message-display";

export type InlineAttachmentKind = "text" | "file" | "image";

export type ComposerChip =
  | { kind: "mention"; relativePath: string; name: string; entryKind: "file" | "directory" }
  | { kind: "skill"; name: string }
  | { kind: "command"; name: string }
  | {
      kind: "attachment";
      attachmentId: string;
      attachmentKind: InlineAttachmentKind;
      name: string;
      relativePath?: string;
      badge?: string;
    };

export type ComposerSegment =
  | { type: "text"; text: string }
  | { type: "chip"; id: string; chip: ComposerChip };

export interface SerializedComposerSubmission {
  /** 按输入顺序拼出的完整消息正文；仅含单个斜杠调用且无其它文字/引用时为空串（兼容历史单调用格式）。 */
  text: string;
  /** 本次消息引用的所有 Skill / 自定义命令，按首次出现顺序去重。 */
  invocations: SlashInvocation[];
  /** 是否有可提交内容（非空白文本或至少一个芯片）。 */
  hasContent: boolean;
  /** 是否包含任意行内芯片。 */
  hasChips: boolean;
}

export interface InlineTriggerMatch {
  kind: "mention" | "slash";
  query: string;
  startOffset: number;
  endOffset: number;
}

export type UserMessageInlinePart =
  | { type: "text"; text: string }
  | { type: "mention"; token: string; isFolder: boolean; cleanPath: string; label: string }
  | { type: "invocation"; kind: SlashInvocation["kind"]; name: string }
  | { type: "pastedText"; id: string; name: string; content: string }
  | { type: "fileAttachment"; name: string; relativePath: string }
  | { type: "imageAttachment"; name: string; index: number };

export interface UserMessageAttachmentContext {
  pastedTexts?: readonly NormalizedPastedTextAttachment[];
  fileAttachments?: readonly NormalizedFileAttachment[];
  imageNames?: readonly string[];
}

export interface TokenizedUserMessage {
  parts: UserMessageInlinePart[];
  /** 未在正文里内联出现的调用（历史旧消息或单调用无正文），继续展示在气泡顶部。 */
  leadingInvocations: SlashInvocation[];
  /** 未在正文里内联出现的粘贴文本块（兜底展示在气泡顶部）。 */
  leadingPastedTexts: NormalizedPastedTextAttachment[];
  /** 未在正文里内联出现的文件附件（历史旧消息等，继续展示在气泡顶部）。 */
  leadingFileAttachments: NormalizedFileAttachment[];
}

const DRAFT_SERIALIZED_PREFIX = "\u0000pidesktop-composer-draft:v1:";
const MENTION_TRIGGER_PATTERN = /(?:^|[^A-Za-z0-9._%+-])@([^\s@]*)$/u;
const SLASH_TRIGGER_PATTERN = /(?:^|[^A-Za-z0-9._:/~\\-])\/([^\s]*)$/u;
const INLINE_MENTION_PATTERN = /@([\p{L}\p{N}._\-/\\]+)/gu;
const EMAIL_LOCAL_BEFORE_AT = /[A-Za-z0-9._%+-]$/u;
const PATH_CHAR_BEFORE_SLASH = /[A-Za-z0-9._:/~\\-]$/u;
const COMMAND_NAME_CHAR_AFTER = /^[A-Za-z0-9_\-\u4e00-\u9fff]/u;

let chipIdSeq = 0;

export function createComposerChipId(): string {
  chipIdSeq += 1;
  return `chip-${chipIdSeq}`;
}

export function composerChipFromMention(entry: WorkspaceFileSearchEntry): Extract<ComposerChip, { kind: "mention" }> {
  const clean = entry.relativePath.replace(/[\\/]+$/u, "");
  const fallbackName = cleanAttachmentDisplayName(clean) || clean;
  return {
    kind: "mention",
    relativePath: clean,
    name: entry.name?.replace(/[\\/]+$/u, "") || fallbackName,
    entryKind: entry.kind
  };
}

export function composerChipLabel(chip: ComposerChip): string {
  if (chip.kind === "mention") return chip.entryKind === "directory" ? `${chip.name}/` : chip.name;
  if (chip.kind === "command") return `/${chip.name}`;
  if (chip.kind === "attachment") return chip.name;
  return chip.name;
}

export function composerChipTooltip(chip: ComposerChip): string {
  if (chip.kind === "mention") return chip.entryKind === "directory" ? `${chip.relativePath}/` : chip.relativePath;
  if (chip.kind === "command") return `命令：/${chip.name}`;
  if (chip.kind === "attachment") {
    if (chip.attachmentKind === "text") {
      return `${chip.name}${chip.badge ? `（${chip.badge}）` : ""} · 点击展开继续编辑`;
    }
    if (chip.attachmentKind === "image") {
      return `${chip.name} · 点击放大预览`;
    }
    return chip.relativePath ? `${chip.relativePath} · 点击预览文件` : chip.name;
  }
  return `Skill：${chip.name}`;
}

export function formatComposerChipToken(chip: ComposerChip): string {
  if (chip.kind === "mention") {
    const clean = chip.relativePath.replace(/[\\/]+$/u, "");
    return chip.entryKind === "directory" ? `@${clean}/` : `@${clean}`;
  }
  if (chip.kind === "command") return `/${chip.name}`;
  if (chip.kind === "attachment") {
    if (chip.attachmentKind === "text") return `粘贴文本「${chip.name}」`;
    if (chip.attachmentKind === "image") return `图片「${chip.name}」`;
    return `附件「${chip.name}」`;
  }
  return `Skill「${chip.name}」`;
}

/** 按正文内联出现顺序提取所有引用的附件 ID（去重），供提交时按语序排列附件载荷。 */
export function collectInlineAttachmentIds(segments: readonly ComposerSegment[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const segment of segments) {
    if (segment.type !== "chip" || segment.chip.kind !== "attachment") continue;
    if (seen.has(segment.chip.attachmentId)) continue;
    seen.add(segment.chip.attachmentId);
    ids.push(segment.chip.attachmentId);
  }
  return ids;
}

export function normalizeComposerSegments(segments: readonly ComposerSegment[]): ComposerSegment[] {
  const out: ComposerSegment[] = [];
  for (const segment of segments) {
    if (segment.type === "text") {
      if (!segment.text) continue;
      const last = out[out.length - 1];
      if (last?.type === "text") {
        last.text += segment.text;
      } else {
        out.push({ type: "text", text: segment.text });
      }
      continue;
    }
    out.push(segment);
  }
  return out;
}

export function hasComposerSegmentsContent(segments: readonly ComposerSegment[]): boolean {
  return segments.some((segment) => segment.type === "chip" || segment.text.trim().length > 0);
}

export function composerSegmentsHaveCommand(segments: readonly ComposerSegment[]): boolean {
  return segments.some((segment) => segment.type === "chip" && segment.chip.kind === "command");
}

export function composerSegmentsHaveInvocation(segments: readonly ComposerSegment[]): boolean {
  return segments.some((segment) => segment.type === "chip" && (segment.chip.kind === "skill" || segment.chip.kind === "command"));
}

/**
 * 把输入框中的有序段序列化为发送载荷：
 * - 文本与 @文件 / Skill / 自定义命令严格保持输入顺序；
 * - 芯片两侧若紧邻非空白字符，自动补单空格，防止 `@file.ts改为` 这类粘连导致模型或解析器切词错误；
 * - `invocations` 按首次出现顺序去重，避免同一 Skill 的 SKILL.md 在后端被重复展开；
 * - 仅有一个斜杠调用且无其它文字/引用时，`text` 留空以完全保持历史单调用语义。
 */
export function serializeComposerSegments(segments: readonly ComposerSegment[]): SerializedComposerSubmission {
  const normalized = normalizeComposerSegments(segments);
  const invocations: SlashInvocation[] = [];
  const seenInvocations = new Set<string>();
  let chipCount = 0;
  let mentionCount = 0;
  let attachmentCount = 0;
  let hasNonWhitespaceText = false;

  for (const segment of normalized) {
    if (segment.type === "text") {
      if (segment.text.trim().length > 0) hasNonWhitespaceText = true;
      continue;
    }
    chipCount += 1;
    if (segment.chip.kind === "mention") {
      mentionCount += 1;
    } else if (segment.chip.kind === "attachment") {
      attachmentCount += 1;
    } else {
      const key = `${segment.chip.kind}:${segment.chip.name}`;
      if (!seenInvocations.has(key)) {
        seenInvocations.add(key);
        invocations.push({ kind: segment.chip.kind, name: segment.chip.name });
      }
    }
  }

  const hasChips = chipCount > 0;
  const hasContent = hasChips || hasNonWhitespaceText;
  if (!hasContent) {
    return { text: "", invocations: [], hasContent: false, hasChips: false };
  }

  // 仅包含单个 Skill / 命令芯片且没有任何正文、@引用或附件：正文留空，沿用既有单调用无额外要求格式。
  if (chipCount === 1 && mentionCount === 0 && attachmentCount === 0 && !hasNonWhitespaceText && invocations.length === 1) {
    return { text: "", invocations, hasContent: true, hasChips: true };
  }

  let out = "";
  let prevWasChip = false;
  for (const segment of normalized) {
    if (segment.type === "text") {
      if (prevWasChip && segment.text.length > 0 && !/^\s/u.test(segment.text)) {
        out += " ";
      }
      out += segment.text;
      prevWasChip = false;
      continue;
    }
    const token = formatComposerChipToken(segment.chip);
    if (out.length > 0 && !/\s$/u.test(out)) {
      out += " ";
    }
    out += token;
    prevWasChip = true;
  }

  return {
    text: out.trim(),
    invocations,
    hasContent: true,
    hasChips
  };
}

/**
 * 从当前光标前的同段纯文本（上一个芯片/换行之后）识别活跃的 `@` 或 `/` 补全触发器。
 * 既兼容行首/空格后触发，也允许中文正文/标点后直接敲 `@` 或 `/`（如 `将@foo，使用/skill`），
 * 同时拦截邮箱（`user@example.com`）与路径/URL（`https://`、`src/app.ts`、`@docs/`）。
 */
export function detectInlineTriggerAtText(textBeforeCaret: string): InlineTriggerMatch | undefined {
  const mentionMatch = MENTION_TRIGGER_PATTERN.exec(textBeforeCaret);
  if (mentionMatch) {
    const query = mentionMatch[1] ?? "";
    const endOffset = textBeforeCaret.length;
    const startOffset = endOffset - query.length - 1;
    return { kind: "mention", query, startOffset, endOffset };
  }
  const slashMatch = SLASH_TRIGGER_PATTERN.exec(textBeforeCaret);
  if (slashMatch) {
    const query = slashMatch[1] ?? "";
    const endOffset = textBeforeCaret.length;
    const startOffset = endOffset - query.length - 1;
    return { kind: "slash", query, startOffset, endOffset };
  }
  return undefined;
}

export function serializeComposerDraft(segments: readonly ComposerSegment[]): string {
  // 附件不跨会话持久化（切会话会清空附件，避免跨工作区越界或悬空引用）。
  const normalized = normalizeComposerSegments(
    segments.filter((segment) => !(segment.type === "chip" && segment.chip.kind === "attachment"))
  );
  if (normalized.length === 0) return "";
  if (normalized.every((segment) => segment.type === "text")) {
    return normalized.map((segment) => segment.text).join("");
  }
  const payload = normalized.map((segment) => (
    segment.type === "text"
      ? { t: segment.text }
      : { c: segment.chip }
  ));
  return `${DRAFT_SERIALIZED_PREFIX}${JSON.stringify(payload)}`;
}

export function deserializeComposerDraft(draft: string | undefined): ComposerSegment[] {
  if (!draft) return [];
  if (!draft.startsWith(DRAFT_SERIALIZED_PREFIX)) {
    return [{ type: "text", text: draft }];
  }
  try {
    const parsed = JSON.parse(draft.slice(DRAFT_SERIALIZED_PREFIX.length)) as Array<{ t?: unknown; c?: unknown }>;
    if (!Array.isArray(parsed)) return [];
    const out: ComposerSegment[] = [];
    for (const item of parsed) {
      if (typeof item?.t === "string") {
        if (item.t) out.push({ type: "text", text: item.t });
        continue;
      }
      const chip = parseSerializedChip(item?.c);
      if (chip) out.push({ type: "chip", id: createComposerChipId(), chip });
    }
    return normalizeComposerSegments(out);
  } catch {
    return [];
  }
}

function parseSerializedChip(value: unknown): ComposerChip | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === "skill" && typeof record.name === "string" && record.name.trim()) {
    return { kind: "skill", name: record.name };
  }
  if (record.kind === "command" && typeof record.name === "string" && record.name.trim()) {
    return { kind: "command", name: record.name };
  }
  if (
    record.kind === "mention" &&
    typeof record.relativePath === "string" &&
    record.relativePath.trim() &&
    (record.entryKind === "file" || record.entryKind === "directory")
  ) {
    const clean = record.relativePath.replace(/[\\/]+$/u, "");
    const name = typeof record.name === "string" && record.name.trim()
      ? record.name
      : (cleanAttachmentDisplayName(clean) || clean);
    return { kind: "mention", relativePath: clean, name, entryKind: record.entryKind };
  }
  return undefined;
}

interface InlineMatchCandidate {
  start: number;
  end: number;
  part: Exclude<UserMessageInlinePart, { type: "text" }>;
  invocationKey?: string;
  pastedTextIndex?: number;
  fileAttachmentIndex?: number;
}

function findInlineMatches(
  text: string,
  invocations: readonly SlashInvocation[],
  attachmentContext?: UserMessageAttachmentContext
): InlineMatchCandidate[] {
  const candidates: InlineMatchCandidate[] = [];

  // 1. @路径引用（必须含 . / \ 且不紧跟邮箱字符）
  INLINE_MENTION_PATTERN.lastIndex = 0;
  let mentionMatch: RegExpExecArray | null;
  while ((mentionMatch = INLINE_MENTION_PATTERN.exec(text)) !== null) {
    const start = mentionMatch.index;
    const token = mentionMatch[1] ?? "";
    if (!token || (!token.includes(".") && !token.includes("/") && !token.includes("\\"))) continue;
    const before = text.slice(0, start);
    if (EMAIL_LOCAL_BEFORE_AT.test(before)) continue;
    const isFolder = token.endsWith("/") || token.endsWith("\\");
    const cleanPath = token.replace(/[\\/]+$/u, "");
    const label = isFolder
      ? `${cleanAttachmentDisplayName(cleanPath) || cleanPath}/`
      : (cleanAttachmentDisplayName(token) || token);
    candidates.push({
      start,
      end: start + mentionMatch[0].length,
      part: { type: "mention", token, isFolder, cleanPath, label }
    });
  }

  // 2. Skill「name」 与 /commandName（只匹配本消息真实调用清单里的项，按长名优先防前缀误切）
  const uniqueSkills = [...new Set(invocations.filter((item) => item.kind === "skill").map((item) => item.name))]
    .sort((left, right) => right.length - left.length);
  for (const name of uniqueSkills) {
    const needle = `Skill「${name}」`;
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(needle, from);
      if (idx < 0) break;
      candidates.push({
        start: idx,
        end: idx + needle.length,
        part: { type: "invocation", kind: "skill", name },
        invocationKey: `skill:${name}`
      });
      from = idx + needle.length;
    }
  }

  const uniqueCommands = [...new Set(invocations.filter((item) => item.kind === "command").map((item) => item.name))]
    .sort((left, right) => right.length - left.length);
  for (const name of uniqueCommands) {
    const needle = `/${name}`;
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(needle, from);
      if (idx < 0) break;
      const before = text.slice(0, idx);
      const after = text.slice(idx + needle.length);
      if (!PATH_CHAR_BEFORE_SLASH.test(before) && !COMMAND_NAME_CHAR_AFTER.test(after)) {
        candidates.push({
          start: idx,
          end: idx + needle.length,
          part: { type: "invocation", kind: "command", name },
          invocationKey: `command:${name}`
        });
      }
      from = idx + needle.length;
    }
  }

  // 3. 粘贴文本「name」 / 附件「name」 / 图片「name」（只匹配本消息真实携带的附件）
  const pastedList = attachmentContext?.pastedTexts ?? [];
  const pastedByName = new Map<string, number[]>();
  pastedList.forEach((item, index) => {
    const bucket = pastedByName.get(item.name) ?? [];
    bucket.push(index);
    pastedByName.set(item.name, bucket);
  });
  for (const name of [...pastedByName.keys()].sort((a, b) => b.length - a.length)) {
    const needle = `粘贴文本「${name}」`;
    const indices = pastedByName.get(name) ?? [];
    let occurrence = 0;
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(needle, from);
      if (idx < 0) break;
      const matchedIdx = indices[Math.min(occurrence, indices.length - 1)]!;
      const item = pastedList[matchedIdx]!;
      candidates.push({
        start: idx,
        end: idx + needle.length,
        part: { type: "pastedText", id: item.id, name: item.name, content: item.content },
        pastedTextIndex: matchedIdx
      });
      occurrence += 1;
      from = idx + needle.length;
    }
  }

  const fileList = attachmentContext?.fileAttachments ?? [];
  const fileByName = new Map<string, number[]>();
  fileList.forEach((item, index) => {
    const bucket = fileByName.get(item.name) ?? [];
    bucket.push(index);
    fileByName.set(item.name, bucket);
  });
  for (const name of [...fileByName.keys()].sort((a, b) => b.length - a.length)) {
    const needle = `附件「${name}」`;
    const indices = fileByName.get(name) ?? [];
    let occurrence = 0;
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(needle, from);
      if (idx < 0) break;
      const matchedIdx = indices[Math.min(occurrence, indices.length - 1)]!;
      const item = fileList[matchedIdx]!;
      candidates.push({
        start: idx,
        end: idx + needle.length,
        part: { type: "fileAttachment", name: item.name, relativePath: item.relativePath },
        fileAttachmentIndex: matchedIdx
      });
      occurrence += 1;
      from = idx + needle.length;
    }
  }

  // 超长粘贴文本（> 12,000 字）发送时落盘为 `.pidesktop/attachments/<hash>-<标题>.txt` 进 fileAttachments，
  // 而正文仍保留 `粘贴文本「<标题>」`：若 pastedTexts 未匹配，回退按落盘的 .txt 文件名/去扩展名匹配为可点击文件芯片。
  const pastedFileByLabel = new Map<string, number[]>();
  fileList.forEach((item, index) => {
    const labels = new Set<string>([item.name]);
    if (item.name.toLowerCase().endsWith(".txt") && item.name.length > 4) {
      labels.add(item.name.slice(0, -4));
    }
    for (const label of labels) {
      if (pastedByName.has(label)) continue;
      const bucket = pastedFileByLabel.get(label) ?? [];
      bucket.push(index);
      pastedFileByLabel.set(label, bucket);
    }
  });
  for (const label of [...pastedFileByLabel.keys()].sort((a, b) => b.length - a.length)) {
    const needle = `粘贴文本「${label}」`;
    const indices = pastedFileByLabel.get(label) ?? [];
    let occurrence = 0;
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(needle, from);
      if (idx < 0) break;
      const matchedIdx = indices[Math.min(occurrence, indices.length - 1)]!;
      const item = fileList[matchedIdx]!;
      candidates.push({
        start: idx,
        end: idx + needle.length,
        part: { type: "fileAttachment", name: label, relativePath: item.relativePath },
        fileAttachmentIndex: matchedIdx
      });
      occurrence += 1;
      from = idx + needle.length;
    }
  }

  const imageNames = attachmentContext?.imageNames ?? [];
  const imageByName = new Map<string, number[]>();
  imageNames.forEach((name, index) => {
    if (!name) return;
    const bucket = imageByName.get(name) ?? [];
    bucket.push(index);
    imageByName.set(name, bucket);
  });
  for (const name of [...imageByName.keys()].sort((a, b) => b.length - a.length)) {
    const needle = `图片「${name}」`;
    const indices = imageByName.get(name) ?? [];
    let occurrence = 0;
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(needle, from);
      if (idx < 0) break;
      const matchedIdx = indices[Math.min(occurrence, indices.length - 1)]!;
      candidates.push({
        start: idx,
        end: idx + needle.length,
        part: { type: "imageAttachment", name, index: matchedIdx }
      });
      occurrence += 1;
      from = idx + needle.length;
    }
  }

  // 按起始下标升序、同起点按更长优先，去重重叠区间
  candidates.sort((left, right) => (left.start - right.start) || ((right.end - right.start) - (left.end - left.start)));
  const accepted: InlineMatchCandidate[] = [];
  let cursor = 0;
  for (const candidate of candidates) {
    if (candidate.start < cursor) continue;
    accepted.push(candidate);
    cursor = candidate.end;
  }
  return accepted;
}

/**
 * 把用户消息正文按原始顺序切分为文本与行内芯片（@文件/目录、Skill、自定义命令、粘贴文本、附件、图片）。
 * 未在正文内联出现的 `invocations` / `pastedTexts` / `fileAttachments` 会进入对应 `leading*` 列表供气泡顶部兜底展示。
 */
export function tokenizeUserMessageInline(
  text: string,
  invocations?: readonly SlashInvocation[],
  attachmentContext?: UserMessageAttachmentContext
): TokenizedUserMessage {
  const list = invocations ?? [];
  const pastedList = attachmentContext?.pastedTexts ?? [];
  const fileList = attachmentContext?.fileAttachments ?? [];
  if (!text) {
    return {
      parts: [],
      leadingInvocations: [...list],
      leadingPastedTexts: [...pastedList],
      leadingFileAttachments: [...fileList]
    };
  }
  const matches = findInlineMatches(text, list, attachmentContext);
  const parts: UserMessageInlinePart[] = [];
  const matchedKeys = new Set<string>();
  const matchedPastedIndices = new Set<number>();
  const matchedFileIndices = new Set<number>();
  let cursor = 0;
  for (const match of matches) {
    if (match.start > cursor) {
      parts.push({ type: "text", text: text.slice(cursor, match.start) });
    }
    parts.push(match.part);
    if (match.invocationKey) matchedKeys.add(match.invocationKey);
    if (match.pastedTextIndex !== undefined) matchedPastedIndices.add(match.pastedTextIndex);
    if (match.fileAttachmentIndex !== undefined) matchedFileIndices.add(match.fileAttachmentIndex);
    cursor = match.end;
  }
  if (cursor < text.length) {
    parts.push({ type: "text", text: text.slice(cursor) });
  }
  const leadingInvocations = list.filter((item) => !matchedKeys.has(`${item.kind}:${item.name}`));
  const leadingPastedTexts = pastedList.filter((_, index) => !matchedPastedIndices.has(index));
  const leadingFileAttachments = fileList.filter((_, index) => !matchedFileIndices.has(index));
  return { parts, leadingInvocations, leadingPastedTexts, leadingFileAttachments };
}

export interface MessageToSegmentsRestoreContext {
  pastedTexts?: readonly (NormalizedPastedTextAttachment & { attachmentId: string; badge?: string })[];
  fileAttachments?: readonly (NormalizedFileAttachment & { attachmentId: string })[];
  imageAttachments?: readonly { attachmentId: string; name: string }[];
}

/** 重新编辑消息/排队消息时，把文本、调用列表与附件按原始顺序还原为输入框的行内段。 */
export function messageToComposerSegments(
  text: string,
  invocations?: readonly SlashInvocation[],
  restore?: MessageToSegmentsRestoreContext
): ComposerSegment[] {
  const pastedList = restore?.pastedTexts ?? [];
  const fileList = restore?.fileAttachments ?? [];
  const imageList = restore?.imageAttachments ?? [];
  const tokenized = tokenizeUserMessageInline(text, invocations, {
    pastedTexts: pastedList,
    fileAttachments: fileList,
    imageNames: imageList.map((item) => item.name)
  });
  const segments: ComposerSegment[] = [];
  const pushLeadingChip = (chip: ComposerChip, addSpace: boolean): void => {
    segments.push({ type: "chip", id: createComposerChipId(), chip });
    if (addSpace) segments.push({ type: "text", text: " " });
  };
  const hasTrailingBody = tokenized.parts.length > 0;
  for (const item of tokenized.leadingInvocations) {
    pushLeadingChip(
      item.kind === "skill" ? { kind: "skill", name: item.name } : { kind: "command", name: item.name },
      hasTrailingBody || tokenized.leadingInvocations.length > 1 || tokenized.leadingFileAttachments.length > 0 || tokenized.leadingPastedTexts.length > 0
    );
  }
  const matchedImageIndices = new Set<number>();
  for (const part of tokenized.parts) {
    if (part.type === "imageAttachment") matchedImageIndices.add(part.index);
  }
  for (let i = 0; i < imageList.length; i += 1) {
    if (matchedImageIndices.has(i)) continue;
    const item = imageList[i]!;
    pushLeadingChip(
      { kind: "attachment", attachmentId: item.attachmentId, attachmentKind: "image", name: item.name },
      hasTrailingBody || i < imageList.length - 1 || tokenized.leadingFileAttachments.length > 0 || tokenized.leadingPastedTexts.length > 0
    );
  }
  for (const file of tokenized.leadingFileAttachments) {
    const matched = fileList.find((item) => item.relativePath === file.relativePath);
    if (!matched) continue;
    pushLeadingChip(
      { kind: "attachment", attachmentId: matched.attachmentId, attachmentKind: "file", name: matched.name, relativePath: matched.relativePath },
      hasTrailingBody || tokenized.leadingPastedTexts.length > 0
    );
  }
  for (const pasted of tokenized.leadingPastedTexts) {
    const matched = pastedList.find((item) => item.id === pasted.id);
    if (!matched) continue;
    pushLeadingChip(
      { kind: "attachment", attachmentId: matched.attachmentId, attachmentKind: "text", name: matched.name, badge: matched.badge },
      hasTrailingBody
    );
  }

  for (const part of tokenized.parts) {
    if (part.type === "text") {
      segments.push({ type: "text", text: part.text });
    } else if (part.type === "mention") {
      const name = part.isFolder
        ? part.label.replace(/\/$/u, "")
        : part.label;
      segments.push({
        type: "chip",
        id: createComposerChipId(),
        chip: {
          kind: "mention",
          relativePath: part.cleanPath,
          name: name || part.cleanPath,
          entryKind: part.isFolder ? "directory" : "file"
        }
      });
    } else if (part.type === "pastedText") {
      const matched = pastedList.find((item) => item.id === part.id) ?? pastedList.find((item) => item.name === part.name);
      if (matched) {
        segments.push({
          type: "chip",
          id: createComposerChipId(),
          chip: { kind: "attachment", attachmentId: matched.attachmentId, attachmentKind: "text", name: matched.name, badge: matched.badge }
        });
      } else {
        segments.push({ type: "text", text: `粘贴文本「${part.name}」` });
      }
    } else if (part.type === "fileAttachment") {
      const matched = fileList.find((item) => item.relativePath === part.relativePath) ?? fileList.find((item) => item.name === part.name);
      if (matched) {
        segments.push({
          type: "chip",
          id: createComposerChipId(),
          chip: { kind: "attachment", attachmentId: matched.attachmentId, attachmentKind: "file", name: matched.name, relativePath: matched.relativePath }
        });
      } else {
        segments.push({ type: "text", text: `附件「${part.name}」` });
      }
    } else if (part.type === "imageAttachment") {
      const matched = imageList[part.index];
      if (matched) {
        segments.push({
          type: "chip",
          id: createComposerChipId(),
          chip: { kind: "attachment", attachmentId: matched.attachmentId, attachmentKind: "image", name: matched.name }
        });
      } else {
        segments.push({ type: "text", text: `图片「${part.name}」` });
      }
    } else {
      segments.push({
        type: "chip",
        id: createComposerChipId(),
        chip: part.kind === "skill" ? { kind: "skill", name: part.name } : { kind: "command", name: part.name }
      });
    }
  }
  return normalizeComposerSegments(segments);
}
