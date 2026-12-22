export const FILE_ATTACHMENTS_HEADER = "项目文件附件（请使用 read 工具按需读取）：";
export const IMAGE_ATTACHMENTS_HEADER = "图片附件本地路径（已附带图片内容，如需写入文档或脚本引用可直接使用以下工作区路径）：";

export interface NormalizedFileAttachment {
  kind: "file";
  name: string;
  relativePath: string;
}

export interface NormalizedPastedTextAttachment {
  kind: "text";
  id: string;
  name: string;
  content: string;
}

export interface ParsedPreviewSelection {
  source: string;
  selectedText: string;
  feedback: string;
}

export interface ParsedBrowserPick {
  url: string;
  element: string;
  path?: string;
  href?: string;
  src?: string;
  snippet?: string;
  note: string;
}

export interface QueuedMessageDisplay {
  text: string;
  fileCount: number;
  invocationNames: string[];
}

export interface QueuedMessageForEdit {
  text: string;
  invocationNames: string[];
  fileAttachments: NormalizedFileAttachment[];
  pastedTexts: NormalizedPastedTextAttachment[];
  imagePaths: string[];
}

const IMPORTED_ATTACHMENT_PATH_PATTERN = /^\.pidesktop\/attachments\/[a-f0-9]{16}-(.+)$/u;
const FILE_ATTACHMENTS_BLOCK_PATTERN = /(?:^|\r?\n\r?\n)项目文件附件（请使用 read 工具按需读取）：\r?\n((?:- [^\r\n]+(?:\r?\n)?)+)\s*$/u;
const IMAGE_ATTACHMENTS_BLOCK_PATTERN = /(?:^|\r?\n\r?\n)图片附件本地路径（已附带图片内容，如需写入文档或脚本引用可直接使用以下工作区路径）：\r?\n((?:- [^\r\n]+(?:\r?\n)?)+)\s*$/u;
const PREVIEW_SELECTION_PATTERN = /^【预览选区修改】\r?\n来源：([^\r\n]+)\r?\n\r?\n选中内容：\r?\n([\s\S]*?)\r?\n\r?\n修改意见：\r?\n([\s\S]+)$/u;
const MULTI_INVOKE_MARKER_PATTERN = /^<!-- pidesktop-invoke-display:([A-Za-z0-9_-]+) -->\r?\n([\s\S]*)$/u;
const LEGACY_SKILL_MARKER_PATTERN = /^<!-- pidesktop-skill-display:([^\n]+?) -->\r?\n([\s\S]*)$/u;
const LEGACY_COMMAND_MARKER_PATTERN = /^<!-- pidesktop-command-display:([^\n]+?) -->\r?\n([\s\S]*)$/u;
const PASTED_TEXT_END_PATTERN = /\r?\n<!-- pidesktop-pasted-text:end:([A-Za-z0-9_-]+) -->\s*$/u;
const VISION_HINT_SUFFIX_PATTERN = /(?:^|(?:\r?\n){2,})【附带 \d+ 张图片，请调用 recognize_images 工具识别后再回答。】\s*$/u;
// Pi SDK (_normalizePromptImages) 在超大图缩放、格式转换或超限省略后，会把下列英文元信息拼到用户消息文本末尾。
const PI_IMAGE_HINT_LINE_SOURCE = [
  "\\[Image: original \\d+x\\d+, displayed at \\d+x\\d+\\. Multiply coordinates by \\d+(?:\\.\\d+)? to map to original image\\.\\]",
  "\\[Image converted from [^\\r\\n\\]]+ to [^\\r\\n\\]]+\\.\\]",
  "\\[Image omitted: could not be (?:converted to a supported inline image format|resized below the inline image size limit)\\.\\]"
].join("|");
const PI_IMAGE_HINTS_BLOCK_PATTERN = new RegExp(
  `(?:^|(?:\\r?\\n){2,})(?:${PI_IMAGE_HINT_LINE_SOURCE})(?:\\r?\\n(?:${PI_IMAGE_HINT_LINE_SOURCE}))*\\s*$`,
  "u"
);

/** 剥离 Pi SDK 在用户消息尾部追加的图片缩放/格式转换/省略提示，保留正文与中间出现的内容。 */
export function stripPiImageHints(text: string): string {
  if (!text) return text;
  let remaining = text;
  while (remaining) {
    const match = PI_IMAGE_HINTS_BLOCK_PATTERN.exec(remaining);
    if (!match) break;
    remaining = remaining.slice(0, match.index).replace(/\s+$/u, "");
  }
  return remaining;
}

export function cleanAttachmentDisplayName(relativePath: string): string {
  const normalized = relativePath.trim().replaceAll("\\", "/");
  if (!normalized) return "";
  const imported = IMPORTED_ATTACHMENT_PATH_PATTERN.exec(normalized);
  if (imported?.[1]) return imported[1];
  const segments = normalized.split("/").filter(Boolean);
  return segments.at(-1) ?? normalized;
}

function parseBulletPaths(rawList: string): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const line of rawList.split(/\r?\n/u).map((item) => item.trim()).filter((item) => item.startsWith("- "))) {
    const relativePath = line.slice(2).trim();
    if (!relativePath || seen.has(relativePath)) continue;
    seen.add(relativePath);
    paths.push(relativePath);
  }
  return paths;
}

export function sanitizePastedTextId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/gu, "");
  return cleaned || "pt";
}

function encodeBase64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

/**
 * 将粘贴文本附件格式化为发送给模型与历史消息可无损剥离的尾部具名块。
 * 保留可读中文头部 `【粘贴文本：标题】`，方便模型首轮直接阅读；首尾带唯一 id 锚点，
 * 避免正文内部包含注释或代码块时误截断。
 */
export function formatPastedTextBlock(item: { id: string; name: string; content: string }): string {
  const safeId = sanitizePastedTextId(item.id);
  const safeName = item.name.trim() || "粘贴文本";
  const encodedMeta = encodeBase64UrlUtf8(JSON.stringify({ id: safeId, name: safeName }));
  const normalizedContent = item.content.replace(/\r\n?/gu, "\n");
  return [
    `<!-- pidesktop-pasted-text:start:${safeId}:${encodedMeta} -->`,
    `【粘贴文本：${safeName}】`,
    normalizedContent,
    `<!-- pidesktop-pasted-text:end:${safeId} -->`
  ].join("\n");
}

function extractTrailingPastedTextBlock(text: string): {
  rest: string;
  item: NormalizedPastedTextAttachment;
} | undefined {
  const endMatch = PASTED_TEXT_END_PATTERN.exec(text);
  if (!endMatch?.[1]) return undefined;
  const id = endMatch[1];
  const startPrefix = `<!-- pidesktop-pasted-text:start:${id}:`;
  const startIdx = text.lastIndexOf(startPrefix, endMatch.index);
  if (startIdx < 0) return undefined;
  // 起始标记必须位于文本开头或换行之后，避免误吃正文中的字面文本。
  if (startIdx > 0 && text[startIdx - 1] !== "\n") return undefined;
  const startLineEnd = text.indexOf("\n", startIdx);
  if (startLineEnd < 0 || startLineEnd > endMatch.index) return undefined;
  const startLine = text.slice(startIdx, startLineEnd).replace(/\r$/u, "");
  const startMatch = /^<!-- pidesktop-pasted-text:start:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+) -->$/u.exec(startLine);
  if (!startMatch || startMatch[1] !== id) return undefined;

  let name = "粘贴文本";
  const decoded = decodeBase64UrlUtf8(startMatch[2]!);
  if (decoded) {
    try {
      const parsed = JSON.parse(decoded) as { name?: unknown };
      if (typeof parsed.name === "string" && parsed.name.trim()) name = parsed.name.trim();
    } catch {
      /* 保持兜底标题 */
    }
  }

  let body = text.slice(startLineEnd + 1, endMatch.index).replace(/\r\n?/gu, "\n");
  const expectedHeader = `【粘贴文本：${name}】\n`;
  if (body.startsWith(expectedHeader)) {
    body = body.slice(expectedHeader.length);
  } else {
    const firstNewline = body.indexOf("\n");
    if (firstNewline >= 0 && /^【粘贴文本：.*】$/u.test(body.slice(0, firstNewline))) {
      body = body.slice(firstNewline + 1);
    }
  }

  const rest = text.slice(0, startIdx).replace(/\s+$/u, "");
  return {
    rest,
    item: {
      kind: "text",
      id,
      name,
      content: body
    }
  };
}

export function extractFileAttachmentsBlock(text: string): {
  text: string;
  attachments: NormalizedFileAttachment[];
  imagePaths: string[];
  pastedTexts: NormalizedPastedTextAttachment[];
} {
  if (!text) return { text, attachments: [], imagePaths: [], pastedTexts: [] };
  let remaining = text;
  const seenFiles = new Set<string>();
  const attachments: NormalizedFileAttachment[] = [];
  const seenImages = new Set<string>();
  const imagePaths: string[] = [];
  const pastedTexts: NormalizedPastedTextAttachment[] = [];

  // 尾部可能依次存在「粘贴文本块」「项目文件附件」「图片附件本地路径」「视觉识别提示」「Pi 图片缩放/转换提示」等块，循环剥离干净。
  while (remaining) {
    const piImageHintMatch = PI_IMAGE_HINTS_BLOCK_PATTERN.exec(remaining);
    if (piImageHintMatch) {
      remaining = remaining.slice(0, piImageHintMatch.index).replace(/\s+$/u, "");
      continue;
    }

    const visionHintMatch = VISION_HINT_SUFFIX_PATTERN.exec(remaining);
    if (visionHintMatch) {
      remaining = remaining.slice(0, visionHintMatch.index).replace(/\s+$/u, "");
      continue;
    }

    const imageMatch = IMAGE_ATTACHMENTS_BLOCK_PATTERN.exec(remaining);
    if (imageMatch) {
      const parsed = parseBulletPaths(imageMatch[1] ?? "");
      if (parsed.length === 0) break;
      for (const relativePath of parsed) {
        if (seenImages.has(relativePath)) continue;
        seenImages.add(relativePath);
        imagePaths.push(relativePath);
      }
      remaining = remaining.slice(0, imageMatch.index).replace(/\s+$/u, "");
      continue;
    }

    const fileMatch = FILE_ATTACHMENTS_BLOCK_PATTERN.exec(remaining);
    if (fileMatch) {
      const parsed = parseBulletPaths(fileMatch[1] ?? "");
      if (parsed.length === 0) break;
      for (const relativePath of parsed) {
        if (seenFiles.has(relativePath)) continue;
        seenFiles.add(relativePath);
        attachments.push({
          kind: "file",
          name: cleanAttachmentDisplayName(relativePath) || relativePath,
          relativePath
        });
      }
      remaining = remaining.slice(0, fileMatch.index).replace(/\s+$/u, "");
      continue;
    }

    const pastedMatch = extractTrailingPastedTextBlock(remaining);
    if (pastedMatch) {
      pastedTexts.unshift(pastedMatch.item);
      remaining = pastedMatch.rest;
      continue;
    }

    break;
  }

  return { text: remaining, attachments, imagePaths, pastedTexts };
}

export function isImageOnlyQueuePlaceholder(text: string, hasImages: boolean): boolean {
  return hasImages && text.trim() === "（图片）";
}

export function parsePreviewSelectionText(text: string): ParsedPreviewSelection | undefined {
  const normalized = text.trim();
  const match = PREVIEW_SELECTION_PATTERN.exec(normalized);
  if (!match) return undefined;
  const source = match[1]?.trim() ?? "";
  const selectedText = match[2]?.trim() ?? "";
  const feedback = match[3]?.trim() ?? "";
  if (!source || !feedback) return undefined;
  return { source, selectedText, feedback };
}

export function parseBrowserPickText(text: string): ParsedBrowserPick | undefined {
  const normalized = text.replace(/\r\n?/gu, "\n").trim();
  if (!normalized.startsWith("【来自内置浏览器】\n")) return undefined;
  const lines = normalized.split("\n");
  if (lines[0]?.trim() !== "【来自内置浏览器】") return undefined;
  const urlLine = lines[1] ?? "";
  const elementLine = lines[2] ?? "";
  if (!urlLine.startsWith("页面：") || !elementLine.startsWith("元素：")) return undefined;
  const url = urlLine.slice("页面：".length).trim();
  const element = elementLine.slice("元素：".length).trim();
  if (!url || !element) return undefined;

  let index = 3;
  let path: string | undefined;
  let href: string | undefined;
  let src: string | undefined;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) break;
    if (line.startsWith("路径：")) {
      path = line.slice("路径：".length).trim() || undefined;
    } else if (line.startsWith("链接：")) {
      href = line.slice("链接：".length).trim() || undefined;
    } else if (line.startsWith("图片：")) {
      src = line.slice("图片：".length).trim() || undefined;
    } else {
      break;
    }
    index += 1;
  }

  const tail = lines.slice(index).join("\n").replace(/^\n+/u, "").trim();
  let snippet: string | undefined;
  let note = "";

  if (tail.startsWith("内容：\n") || tail === "内容：") {
    const afterLabel = tail === "内容：" ? "" : tail.slice("内容：\n".length);
    const sepIndex = afterLabel.lastIndexOf("\n\n");
    if (sepIndex >= 0) {
      snippet = afterLabel.slice(0, sepIndex).trim() || undefined;
      note = afterLabel.slice(sepIndex + 2).trim();
    } else {
      snippet = afterLabel.trim() || undefined;
    }
  } else {
    note = tail;
  }

  return {
    url,
    element,
    ...(path ? { path } : {}),
    ...(href ? { href } : {}),
    ...(src ? { src } : {}),
    ...(snippet ? { snippet } : {}),
    note
  };
}

function decodeBase64UrlUtf8(encoded: string): string | undefined {
  try {
    const base64 = encoded.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return undefined;
  }
}

/** 仅剥离尾部「图片附件本地路径」清单并提取其中的相对路径，保留正文、粘贴文本块与文件附件清单。 */
export function stripTrailingImageAttachmentsBlock(text: string): {
  text: string;
  imagePaths: string[];
} {
  if (!text) return { text, imagePaths: [] };
  let remaining = text;
  const imagePaths: string[] = [];
  const seen = new Set<string>();
  while (remaining) {
    const match = IMAGE_ATTACHMENTS_BLOCK_PATTERN.exec(remaining);
    if (!match) break;
    const parsed = parseBulletPaths(match[1] ?? "");
    if (parsed.length === 0) break;
    for (const relativePath of parsed) {
      if (seen.has(relativePath)) continue;
      seen.add(relativePath);
      imagePaths.push(relativePath);
    }
    remaining = remaining.slice(0, match.index).replace(/\s+$/u, "");
  }
  return { text: remaining, imagePaths };
}

export function parseQueuedMessageForEdit(rawText: string): QueuedMessageForEdit {
  let working = stripPiImageHints(rawText).replace(VISION_HINT_SUFFIX_PATTERN, "");
  const invocationNames: string[] = [];
  const outer = extractFileAttachmentsBlock(working);
  working = outer.text;

  const multiMatch = MULTI_INVOKE_MARKER_PATTERN.exec(working);
  if (multiMatch?.[1]) {
    const decoded = decodeBase64UrlUtf8(multiMatch[1]);
    if (decoded) {
      try {
        const parsed = JSON.parse(decoded) as { invocations?: Array<{ kind?: string; name?: string }>; text?: string };
        if (Array.isArray(parsed.invocations)) {
          for (const item of parsed.invocations) {
            if (typeof item?.name === "string" && item.name.trim()) {
              invocationNames.push(item.kind === "command" ? `/${item.name.trim()}` : item.name.trim());
            }
          }
        }
        if (typeof parsed.text === "string") working = parsed.text;
      } catch {
        working = multiMatch[2] ?? working;
      }
    }
  } else {
    const legacySkill = LEGACY_SKILL_MARKER_PATTERN.exec(working);
    if (legacySkill?.[1]) {
      try {
        const parsed = JSON.parse(decodeURIComponent(legacySkill[1])) as { name?: string; instructions?: string };
        if (typeof parsed.name === "string" && parsed.name.trim()) invocationNames.push(parsed.name.trim());
        if (typeof parsed.instructions === "string") working = parsed.instructions;
      } catch {
        working = legacySkill[2] ?? working;
      }
    } else {
      const legacyCmd = LEGACY_COMMAND_MARKER_PATTERN.exec(working);
      if (legacyCmd?.[1]) {
        try {
          const parsed = JSON.parse(decodeURIComponent(legacyCmd[1])) as { name?: string; args?: string };
          if (typeof parsed.name === "string" && parsed.name.trim()) invocationNames.push(`/${parsed.name.trim()}`);
          if (typeof parsed.args === "string") working = parsed.args;
        } catch {
          working = legacyCmd[2] ?? working;
        }
      }
    }
  }

  const inner = extractFileAttachmentsBlock(working);
  const seenFiles = new Set(inner.attachments.map((item) => item.relativePath));
  const fileAttachments = [
    ...inner.attachments,
    ...outer.attachments.filter((item) => !seenFiles.has(item.relativePath))
  ];
  const seenPasted = new Set(inner.pastedTexts.map((item) => item.id));
  const pastedTexts = [
    ...inner.pastedTexts,
    ...outer.pastedTexts.filter((item) => !seenPasted.has(item.id))
  ];
  const seenImages = new Set(inner.imagePaths);
  const imagePaths = [
    ...inner.imagePaths,
    ...outer.imagePaths.filter((path) => !seenImages.has(path))
  ];
  return {
    text: inner.text,
    invocationNames,
    fileAttachments,
    pastedTexts,
    imagePaths
  };
}

export function formatQueuedMessageDisplay(rawText: string): QueuedMessageDisplay {
  const parsed = parseQueuedMessageForEdit(rawText);
  return {
    text: parsed.text,
    fileCount: parsed.fileAttachments.length + parsed.pastedTexts.length,
    invocationNames: parsed.invocationNames
  };
}
