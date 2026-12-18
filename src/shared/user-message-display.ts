export const FILE_ATTACHMENTS_HEADER = "项目文件附件（请使用 read 工具按需读取）：";
export const IMAGE_ATTACHMENTS_HEADER = "图片附件本地路径（已附带图片内容，如需写入文档或脚本引用可直接使用以下工作区路径）：";

export interface NormalizedFileAttachment {
  kind: "file";
  name: string;
  relativePath: string;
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

const IMPORTED_ATTACHMENT_PATH_PATTERN = /^\.pidesktop\/attachments\/[a-f0-9]{16}-(.+)$/u;
const FILE_ATTACHMENTS_BLOCK_PATTERN = /(?:^|\r?\n\r?\n)项目文件附件（请使用 read 工具按需读取）：\r?\n((?:- [^\r\n]+(?:\r?\n)?)+)\s*$/u;
const IMAGE_ATTACHMENTS_BLOCK_PATTERN = /(?:^|\r?\n\r?\n)图片附件本地路径（已附带图片内容，如需写入文档或脚本引用可直接使用以下工作区路径）：\r?\n((?:- [^\r\n]+(?:\r?\n)?)+)\s*$/u;
const PREVIEW_SELECTION_PATTERN = /^【预览选区修改】\r?\n来源：([^\r\n]+)\r?\n\r?\n选中内容：\r?\n([\s\S]*?)\r?\n\r?\n修改意见：\r?\n([\s\S]+)$/u;
const MULTI_INVOKE_MARKER_PATTERN = /^<!-- pidesktop-invoke-display:([A-Za-z0-9_-]+) -->\r?\n([\s\S]*)$/u;
const LEGACY_SKILL_MARKER_PATTERN = /^<!-- pidesktop-skill-display:([^\n]+?) -->\r?\n([\s\S]*)$/u;
const LEGACY_COMMAND_MARKER_PATTERN = /^<!-- pidesktop-command-display:([^\n]+?) -->\r?\n([\s\S]*)$/u;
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

export function extractFileAttachmentsBlock(text: string): {
  text: string;
  attachments: NormalizedFileAttachment[];
  imagePaths: string[];
} {
  if (!text) return { text, attachments: [], imagePaths: [] };
  let remaining = text;
  const seenFiles = new Set<string>();
  const attachments: NormalizedFileAttachment[] = [];
  const seenImages = new Set<string>();
  const imagePaths: string[] = [];

  // 尾部可能依次存在「项目文件附件」「图片附件本地路径」「视觉识别提示」「Pi 图片缩放/转换提示」等块，循环剥离干净。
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

    break;
  }

  return { text: remaining, attachments, imagePaths };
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

export function formatQueuedMessageDisplay(rawText: string): QueuedMessageDisplay {
  let working = stripPiImageHints(rawText).replace(VISION_HINT_SUFFIX_PATTERN, "");
  const invocationNames: string[] = [];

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

  const stripped = extractFileAttachmentsBlock(working);
  return {
    text: stripped.text,
    fileCount: stripped.attachments.length,
    invocationNames
  };
}
