import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AttachmentImportOutcome, AttachmentImportRequest, PromptAttachment } from "../shared/protocol.js";
import { PASTED_TEXT_INLINE_MODEL_LIMIT } from "../shared/pasted-text.js";
import { FILE_ATTACHMENTS_HEADER, IMAGE_ATTACHMENTS_HEADER, formatPastedTextBlock, sanitizePastedTextId } from "../shared/user-message-display.js";

const desktopDataDirectoryName = ".pidesktop";
const attachmentImportDirectoryName = "attachments";

/** 单个附件体积上限（图片内联 base64 与文件引用同一口径）。 */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** 可内联为图片附件的扩展名（模型侧只认这几种图片 MIME）。 */
export const imageMimeByExtension: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif"
};

const imageExtensionByMime: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif"
};

export function imageMimeForPath(path: string): string | undefined {
  return imageMimeByExtension[extname(basename(path)).toLowerCase()];
}

export function workspaceRelativeAttachment(workspace: string, attachmentPath: string): string {
  const root = resolve(workspace);
  const candidate = resolve(attachmentPath);
  const value = relative(root, candidate);
  if (!value || value === ".." || value.startsWith(`..${sep}`) || isAbsolute(value)) throw new Error("附件必须位于当前工作区内");
  return value.replaceAll(sep, "/");
}

function normalizePathForCompare(path: string): string {
  const resolved = resolve(path).replace(/\\/gu, "/").replace(/\/+$/u, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isWithinDir(parentDir: string, candidatePath: string): boolean {
  const parent = normalizePathForCompare(parentDir);
  const candidate = normalizePathForCompare(candidatePath);
  return candidate === parent || candidate.startsWith(`${parent}/`);
}

function extractAttachmentFilenames(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  // 匹配 `.pidesktop/attachments/<name>` 或 `.pidesktop\attachments\<name>`（截断于空白/引号/括号/中文标点）
  const pattern = /\.pidesktop[\\/]attachments[\\/]([^\s"'<>()[\]{}，。；：、！？）]+)([\\/][^\s"'<>()[\]{}，。；：、！？）]+)*/gu;
  for (const match of text.matchAll(pattern)) {
    const rawRel = match[0]!.replace(/\\/gu, "/");
    const sub = rawRel.replace(/^\.pidesktop\/attachments\//u, "");
    if (!sub || sub.includes("..")) continue;
    if (!seen.has(sub)) {
      seen.add(sub);
      found.push(sub);
    }
  }
  return found;
}

/**
 * 跨工作区派单时，把源工作区 `.pidesktop/attachments/` 下被 prompt 或显式列表引用的附件
 * 安全复制到目标工作区 `.pidesktop/attachments/`，并改写 prompt 中指向源工作区的绝对路径。
 * 同工作区或缺失源工作区时零拷贝原样返回；越界路径与单文件失败安全跳过，不阻断派单。
 */
export function mirrorPromptAttachmentsToWorkspace(
  prompt: string,
  sourceWorkspace: string | undefined,
  targetWorkspace: string,
  explicitAttachments?: readonly string[]
): { prompt: string; copied: string[] } {
  const sourceRoot = sourceWorkspace?.trim() ? resolve(sourceWorkspace.trim()) : undefined;
  const targetRoot = resolve(targetWorkspace.trim());
  if (!sourceRoot || !targetRoot || normalizePathForCompare(sourceRoot) === normalizePathForCompare(targetRoot)) {
    return { prompt, copied: [] };
  }

  const sourceAttachDir = join(sourceRoot, desktopDataDirectoryName, attachmentImportDirectoryName);
  const targetAttachDir = join(targetRoot, desktopDataDirectoryName, attachmentImportDirectoryName);
  const candidates = new Set<string>();

  for (const name of extractAttachmentFilenames(prompt)) {
    candidates.add(name);
  }
  for (const rawItem of explicitAttachments ?? []) {
    const trimmed = rawItem.trim();
    if (!trimmed) continue;
    const normalized = trimmed.replace(/\\/gu, "/");
    const relMatch = /\.pidesktop\/attachments\/(.+)$/u.exec(normalized);
    if (relMatch) {
      const sub = relMatch[1]!;
      if (!sub.includes("..")) candidates.add(sub);
    } else if (!isAbsolute(trimmed) && !normalized.includes("/") && !normalized.includes("..")) {
      candidates.add(normalized);
    }
  }

  if (candidates.size === 0 || !existsSync(sourceAttachDir)) {
    return { prompt, copied: [] };
  }

  let sourceAttachReal: string;
  try {
    sourceAttachReal = realpathSync(sourceAttachDir);
  } catch {
    return { prompt, copied: [] };
  }

  const copied: string[] = [];
  const mirroredNames: string[] = [];
  let nextPrompt = prompt;
  const sourceRootEscaped = sourceRoot.replace(/\\/gu, "[\\\\/]").replace(/[.*+?^${}()|[\]]/g, (ch) => (ch === "\\" || ch === "[" || ch === "]" ? ch : `\\${ch}`));

  for (const sub of candidates) {
    const safeSegments = sub.split("/").filter(Boolean);
    if (safeSegments.length === 0 || safeSegments.some((seg) => seg === "." || seg === "..")) continue;
    const srcCandidate = resolve(sourceAttachDir, ...safeSegments);
    if (!isWithinDir(sourceAttachDir, srcCandidate)) continue;
    let srcReal: string;
    try {
      if (!existsSync(srcCandidate)) continue;
      srcReal = realpathSync(srcCandidate);
      if (!isWithinDir(sourceAttachReal, srcReal)) continue;
      if (!statSync(srcReal).isFile()) continue;
    } catch {
      continue;
    }

    const dstPath = resolve(targetAttachDir, ...safeSegments);
    if (!isWithinDir(targetAttachDir, dstPath)) continue;
    try {
      mkdirSync(resolve(dstPath, ".."), { recursive: true });
      if (!existsSync(dstPath)) {
        copyFileSync(srcReal, dstPath);
        copied.push(`${desktopDataDirectoryName}/${attachmentImportDirectoryName}/${safeSegments.join("/")}`);
      }
    } catch {
      continue;
    }

    const targetRel = `${desktopDataDirectoryName}/${attachmentImportDirectoryName}/${safeSegments.join("/")}`;
    mirroredNames.push(targetRel);

    // 改写指向源工作区的绝对路径引用为目标工作区相对路径
    const subEscaped = safeSegments.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]");
    const absRe = new RegExp(`${sourceRootEscaped}[\\\\/]\\.pidesktop[\\\\/]attachments[\\\\/]${subEscaped}`, "giu");
    nextPrompt = nextPrompt.replace(absRe, targetRel);
  }

  // 仅显式 attachments 传入且 prompt 未提及的附件，补一行相对路径说明
  const missingInPrompt = mirroredNames.filter((rel) => !nextPrompt.replace(/\\/gu, "/").includes(rel));
  if (missingInPrompt.length > 0) {
    nextPrompt = `${nextPrompt}\n\n附件（已同步至目标工作区）：\n${missingInPrompt.map((rel) => `- ${rel}`).join("\n")}`;
  }

  return { prompt: nextPrompt, copied };
}

function safeAttachmentName(name: string): string {
  const sanitized = basename(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_")
    .replace(/[. ]+$/u, "")
    .slice(0, 120);
  return sanitized || "attachment";
}

async function ensureWorkspaceDirectory(rootReal: string, path: string): Promise<void> {
  try {
    await mkdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("附件导入目录必须是工作区内的普通目录");
  workspaceRelativeAttachment(rootReal, await realpath(path));
}

async function validateImportedTarget(rootReal: string, target: string): Promise<string> {
  const info = await lstat(target);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("附件导入目标不是普通文件");
  return workspaceRelativeAttachment(rootReal, await realpath(target));
}

function ensureImageFileName(name: string, mimeType: string): string {
  const safe = safeAttachmentName(name || "剪贴板图片");
  const existingMime = imageMimeByExtension[extname(safe).toLowerCase()];
  if (existingMime === mimeType) return safe;
  const fallbackExt = imageExtensionByMime[mimeType] ?? ".png";
  if (existingMime) return safe;
  return `${safe}${fallbackExt}`;
}

async function writeImportedAttachment(workspace: string, sourceData: Buffer, fileName: string): Promise<string> {
  const rootReal = await realpath(resolve(workspace));
  const appDirectory = join(rootReal, desktopDataDirectoryName);
  const importDirectory = join(appDirectory, attachmentImportDirectoryName);
  await ensureWorkspaceDirectory(rootReal, appDirectory);
  await ensureWorkspaceDirectory(rootReal, importDirectory);

  const contentHash = createHash("sha256").update(sourceData).digest("hex").slice(0, 16);
  const target = join(importDirectory, `${contentHash}-${safeAttachmentName(fileName)}`);
  let targetExisted = false;
  try {
    await writeFile(target, sourceData, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    targetExisted = true;
  }

  const relativePath = await validateImportedTarget(rootReal, target);
  if (targetExisted && !(await readFile(target)).equals(sourceData)) throw new Error("附件导入目标内容不一致");
  return relativePath;
}

export async function importExternalAttachment(workspace: string, attachmentPath: string): Promise<string> {
  const sourcePath = resolve(attachmentPath);
  const sourceInfo = await lstat(sourcePath);
  if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink()) throw new Error(`附件不是普通文件：${attachmentPath}`);
  const sourceReal = await realpath(sourcePath);
  const sourceData = await readFile(sourceReal);
  return writeImportedAttachment(workspace, sourceData, sourceReal);
}

/**
 * 将内存中的图片字节（剪贴板截图 / 远程消息等没有本机源路径的图片）落盘到
 * 目标工作区的 `.pidesktop/attachments/`（内容哈希命名，重复发送幂等）。
 */
export async function importImageBuffer(workspace: string, data: Buffer, name: string, mimeType: string): Promise<string> {
  if (data.byteLength === 0) throw new Error(`图片附件为空：${name}`);
  if (data.byteLength > MAX_ATTACHMENT_BYTES) throw new Error(`附件超过 20 MB 限制：${name}`);
  return writeImportedAttachment(workspace, data, ensureImageFileName(name, mimeType));
}

function ensureTextFileName(name: string): string {
  const safe = safeAttachmentName(name || "粘贴文本");
  return extname(safe) ? safe : `${safe}.txt`;
}

/**
 * 将超长粘贴文本落盘到 `.pidesktop/attachments/`（UTF-8，内容哈希命名，防上下文洪泛）。
 */
export async function importTextBuffer(workspace: string, content: string, name: string): Promise<string> {
  const data = Buffer.from(content, "utf8");
  if (data.byteLength === 0) throw new Error(`文本附件为空：${name}`);
  if (data.byteLength > MAX_ATTACHMENT_BYTES) throw new Error(`附件超过 20 MB 限制：${name}`);
  return writeImportedAttachment(workspace, data, ensureTextFileName(name));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 工作区相对文件 → 本机绝对路径。来源工作区可以**不是**目标会话工作区
 * （侧栏文件树能浏览任意工作区），所以这里只做词法校验，越界交给后续 realpath 口径。
 */
function sourcePathForWorkspaceFile(entry: { workspace: string; relativePath: string }): string {
  const requested = entry.relativePath.trim();
  if (!requested || isAbsolute(requested)) throw new Error(`附件路径无效：${entry.relativePath}`);
  const segments = requested.split(/[\\/]+/u);
  if (segments.some((segment) => segment === ".." || segment === "")) throw new Error(`附件路径无效：${entry.relativePath}`);
  return resolve(entry.workspace, ...segments);
}

/**
 * 单个本机文件 → 附件：
 * - 图片内联 base64（模型侧视觉通道要 data），同时保留工作区相对路径：
 *   在当前工作区内直接引用原相对路径（不重复拷贝），工作区外则复制进 `.pidesktop/attachments`；
 *   未打开工作区时先只内联 base64，发送时由运行时落盘到目标会话工作区。
 * - 其余文件在工作区内就用相对路径，**工作区外则复制进 `.pidesktop/attachments`**——
 *   附件不受「来源必须在本工作区」限制，但 AI 读到的路径始终落在目标工作区内。
 */
async function attachmentForPath(sourcePath: string, rootReal: string | undefined): Promise<PromptAttachment> {
  const resolved = resolve(sourcePath);
  const info = await stat(resolved).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw new Error(`附件不存在或已被移动：${basename(resolved)}`);
    throw error;
  });
  const name = basename(resolved);
  if (!info.isFile()) throw new Error(`附件不是普通文件：${name}`);
  if (info.size > MAX_ATTACHMENT_BYTES) throw new Error(`附件超过 20 MB 限制：${name}`);
  const real = await realpath(resolved);
  const mimeType = imageMimeForPath(name);
  if (mimeType) {
    const raw = await readFile(real);
    const data = raw.toString("base64");
    let relativePath: string | undefined;
    if (rootReal) {
      try {
        relativePath = workspaceRelativeAttachment(rootReal, real);
      } catch {
        relativePath = await writeImportedAttachment(rootReal, raw, real);
      }
    }
    return { kind: "image", name, mimeType, size: info.size, data, ...(relativePath ? { relativePath } : {}) };
  }
  if (!rootReal) throw new Error(`请先打开工作区，再添加项目文件：${name}`);
  let relativePath: string;
  try {
    relativePath = workspaceRelativeAttachment(rootReal, real);
  } catch {
    relativePath = await importExternalAttachment(rootReal, real);
  }
  return { kind: "file", name, path: relativePath, relativePath, size: info.size };
}

/**
 * 统一附件导入管线：加号对话框、拖拽、Ctrl+V 粘贴、文件树「添加到聊天」共用一条路。
 *
 * 语义（2026-11-30 用户拍板）：**附件不挑来源**——别的目录、别的工作区的文件都能带进来。
 * 做法不是放开 AI 读工作区外文件（那会破掉工具边界），而是把工作区外的文件复制进
 * 目标工作区的 `.pidesktop/attachments/`（内容哈希命名，重复导入幂等）。
 *
 * 逐条失败不拖垮整批：成功项照常返回，失败原因按条聚合成 errors 给界面提示。
 */
const supportedImageMimeTypes = new Set(Object.values(imageMimeByExtension));

async function resolveWorkspaceRelativeFile(rootReal: string, rel: string, name: string): Promise<string> {
  if (!rel || isAbsolute(rel) || rel.split(/[\\/]/u).includes("..")) throw new Error(`附件路径无效：${name}`);
  const candidateReal = await realpath(resolve(rootReal, rel));
  const relativeReal = workspaceRelativeAttachment(rootReal, candidateReal);
  if (!relativeReal || relativeReal === ".." || relativeReal.startsWith(`..${sep}`)) throw new Error(`附件必须位于当前工作区内：${name}`);
  const info = await stat(candidateReal);
  if (!info.isFile()) throw new Error(`附件不是普通文件：${name}`);
  if (info.size > MAX_ATTACHMENT_BYTES) throw new Error(`附件超过 20 MB 限制：${name}`);
  return relativeReal;
}

/**
 * 发送前统一校验并组装附件负载：
 * - 图片：既保留 base64（供多模态视觉 / recognize_images），也确保落到工作区相对路径并写入尾部清单：
 *   已有合法工作区路径直接复用（不重复拷贝）；没有路径（如剪贴板粘贴位图或远程图片）按内容哈希落盘到 `.pidesktop/attachments/`。
 * - 普通文件：校验在目标工作区内，写入项目文件附件清单。
 */
export async function preparePromptAttachments(
  text: string,
  attachments: PromptAttachment[] = [],
  attachmentRoot?: string
): Promise<{ text: string; images: ImageContent[] }> {
  if (attachments.length > 5) throw new Error("最多同时发送 5 个附件");
  if (!attachmentRoot) throw new Error("请先打开工作区，再发送消息");
  const images: ImageContent[] = [];
  const fileRefs: string[] = [];
  const imageRefs: string[] = [];
  const pastedTextBlocks: string[] = [];
  const seenFileRefs = new Set<string>();
  const seenImageRefs = new Set<string>();
  const seenPastedIds = new Set<string>();
  let rootReal: string | undefined;

  for (const attachment of attachments) {
    if (attachment.kind === "text") {
      if (typeof attachment.content !== "string" || !attachment.content.trim()) {
        throw new Error(`文本附件为空：${attachment.name}`);
      }
      const byteLength = Buffer.byteLength(attachment.content, "utf8");
      if (byteLength > MAX_ATTACHMENT_BYTES) {
        throw new Error(`附件超过 20 MB 限制：${attachment.name}`);
      }
      if (attachment.content.length > PASTED_TEXT_INLINE_MODEL_LIMIT) {
        rootReal ??= await realpath(attachmentRoot);
        const textPath = await importTextBuffer(rootReal, attachment.content, attachment.name);
        if (!seenFileRefs.has(textPath)) {
          seenFileRefs.add(textPath);
          fileRefs.push(textPath);
        }
      } else {
        let blockId = sanitizePastedTextId(attachment.id || `pt-${pastedTextBlocks.length + 1}`);
        while (seenPastedIds.has(blockId)) blockId = `${blockId}_${seenPastedIds.size + 1}`;
        seenPastedIds.add(blockId);
        pastedTextBlocks.push(formatPastedTextBlock({
          id: blockId,
          name: attachment.name || "粘贴文本",
          content: attachment.content
        }));
      }
      continue;
    }
    if (attachment.kind === "image") {
      if (!supportedImageMimeTypes.has(attachment.mimeType) || !attachment.data || !/^[A-Za-z0-9+/]+=*$/u.test(attachment.data)) {
        throw new Error(`图片附件无效：${attachment.name}`);
      }
      if (Math.ceil((attachment.data.length * 3) / 4) > MAX_ATTACHMENT_BYTES) {
        throw new Error(`附件超过 20 MB 限制：${attachment.name}`);
      }
      images.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType });
      rootReal ??= await realpath(attachmentRoot);
      let imagePath: string | undefined;
      if (attachment.relativePath) {
        try {
          imagePath = await resolveWorkspaceRelativeFile(rootReal, attachment.relativePath, attachment.name);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      if (!imagePath) {
        imagePath = await importImageBuffer(rootReal, Buffer.from(attachment.data, "base64"), attachment.name, attachment.mimeType);
      }
      if (!seenImageRefs.has(imagePath)) {
        seenImageRefs.add(imagePath);
        imageRefs.push(imagePath);
      }
      continue;
    }
    const rel = attachment.relativePath || attachment.path;
    rootReal ??= await realpath(attachmentRoot);
    const relativeReal = await resolveWorkspaceRelativeFile(rootReal, rel, attachment.name);
    if (!seenFileRefs.has(relativeReal)) {
      seenFileRefs.add(relativeReal);
      fileRefs.push(relativeReal);
    }
  }

  const sections: string[] = [];
  if (text.trim()) sections.push(text);
  if (pastedTextBlocks.length) {
    sections.push(...pastedTextBlocks);
  }
  if (fileRefs.length) {
    sections.push(`${FILE_ATTACHMENTS_HEADER}\n${fileRefs.map((path) => `- ${path}`).join("\n")}`);
  }
  if (imageRefs.length) {
    sections.push(`${IMAGE_ATTACHMENTS_HEADER}\n${imageRefs.map((path) => `- ${path}`).join("\n")}`);
  }
  return {
    text: sections.length > 0 ? sections.join("\n\n") : text,
    images
  };
}

export async function collectPromptAttachments(request: AttachmentImportRequest): Promise<AttachmentImportOutcome> {
  const errors: string[] = [];
  const attachments: PromptAttachment[] = [];
  let rootReal: string | undefined;
  if (request.workspace?.trim()) {
    try {
      rootReal = await realpath(resolve(request.workspace));
    } catch {
      errors.push(`工作区不可用：${request.workspace}`);
    }
  }
  const sources: string[] = [];
  for (const entry of request.workspaceFiles ?? []) {
    try {
      sources.push(sourcePathForWorkspaceFile(entry));
    } catch (error) {
      errors.push(errorMessage(error));
    }
  }
  for (const path of request.paths ?? []) {
    if (typeof path === "string" && path.trim()) sources.push(path);
  }
  for (const source of sources) {
    try {
      attachments.push(await attachmentForPath(source, rootReal));
    } catch (error) {
      errors.push(errorMessage(error));
    }
  }
  return { attachments, errors };
}
