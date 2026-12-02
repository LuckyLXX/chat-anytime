/**
 * 文件新鲜度守卫与用户手动编辑提醒（app-owned 内联扩展 `pidesktop-file-freshness`）。
 *
 * 解决两类真实风险：
 * 1. **防覆盖硬门禁（`tool_call` + `tool_result`）**：记录本会话内模型每次成功
 *    `read` / `write` / `edit` 后的文件版本（`mtimeMs` + `size`），以及用户经侧边栏
 *    编辑器保存但模型尚未重读的文件。模型再次 `write` / `edit` 前若发现文件已被用户
 *    或外部编辑器（VS Code 等）修改，直接阻断并提示先 `read` 最新内容，避免用旧上下文
 *    把用户改动静默冲掉。
 * 2. **侧边栏编辑一次性尾部提醒（`context`）**：用户经侧边栏保存文件后，在下一次
 *    新提问（消息队列末尾为 `user`）时把一行短提醒附到该条用户消息尾部，不碰系统提示词、
 *    不回写历史消息、不进 transcript——零前缀缓存损耗，且能避免纯问答场景下模型沿用旧版。
 */

import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { NarrationMessage } from "./runtime-plan-tools.js";

/** 文件版本指纹：同时比对 mtimeMs（1ms 容差）与字节数，兼顾低精度时钟与同毫秒改写。 */
export interface FileVersionSnapshot {
  mtimeMs: number;
  size: number;
}

/** 会话级文件新鲜度状态。 */
export interface FileFreshnessState {
  /** 本会话模型最近一次成功 read/write/edit 时观测到的磁盘版本（key = 归一化绝对路径）。 */
  seenFiles: Map<string, FileVersionSnapshot>;
  /** 用户通过侧边栏编辑（或 checkpoint 恢复）后模型尚未重新 read 的文件（key → 展示路径）。 */
  unreadUserEdits: Map<string, string>;
  /** 待在下一次新提问尾部提醒模型的文件（key → 展示路径）。 */
  pendingUserEdits: Map<string, string>;
  /** 最近一次已注入但尚未确认请求成功的提醒，用于 4xx/5xx 重试时恢复。 */
  lastInjectedEdits?: Array<[string, string]>;
}

const MAX_TRACKED_USER_EDITS = 20;
const MTIME_TOLERANCE_MS = 1;

export function createFileFreshnessState(): FileFreshnessState {
  return {
    seenFiles: new Map(),
    unreadUserEdits: new Map(),
    pendingUserEdits: new Map()
  };
}

/** 归一化绝对路径键：Windows 忽略盘符与大小写差异。 */
export function normalizeFilePathKey(absolutePath: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = resolve(absolutePath);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 归一化工作区根路径，用于把主进程的文件编辑通知精准路由到同工作区的活会话。 */
export function sameWorkspacePath(left: string | undefined, right: string | undefined, platform: NodeJS.Platform = process.platform): boolean {
  if (!left || !right) return false;
  return normalizeFilePathKey(left, platform) === normalizeFilePathKey(right, platform);
}

/** 解析 read/write/edit 工具的 `path` 参数（兼容 Pi 的 `@` 前缀与 `~` 家目录展开）。 */
export function resolveToolFilePath(workspace: string | undefined, rawPath: unknown): string | undefined {
  if (typeof rawPath !== "string") return undefined;
  let cleaned = rawPath.trim();
  if (!cleaned) return undefined;
  if (cleaned.startsWith("@")) cleaned = cleaned.slice(1).trim();
  if (!cleaned) return undefined;
  if (cleaned === "~") return resolve(homedir());
  if (cleaned.startsWith("~/") || cleaned.startsWith("~\\")) {
    return resolve(homedir(), cleaned.slice(2));
  }
  if (isAbsolute(cleaned)) return resolve(cleaned);
  return workspace ? resolve(workspace, cleaned) : undefined;
}

function displayPathFor(workspace: string | undefined, absolutePath: string, fallback: string): string {
  if (workspace) {
    const rel = relative(resolve(workspace), absolutePath).replace(/\\/gu, "/");
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  }
  return fallback.replace(/\\/gu, "/");
}

function setBounded(map: Map<string, string>, key: string, value: string): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_TRACKED_USER_EDITS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** 记录用户通过侧边栏保存（或 checkpoint 恢复）的工作区文件。 */
export function recordUserFileEdit(
  state: FileFreshnessState,
  workspace: string,
  relativePath: string,
  platform: NodeJS.Platform = process.platform
): void {
  const normalizedRel = relativePath.trim().replace(/\\/gu, "/").replace(/^\/+/u, "");
  if (!normalizedRel) return;
  const absolutePath = resolve(workspace, ...normalizedRel.split("/"));
  const key = normalizeFilePathKey(absolutePath, platform);
  setBounded(state.unreadUserEdits, key, normalizedRel);
  setBounded(state.pendingUserEdits, key, normalizedRel);
}

/** 文件被显式删除（例如 checkpoint 回滚删掉新建文件）时清理其追踪记录。 */
export function clearFileFreshnessTracking(
  state: FileFreshnessState,
  workspace: string,
  relativePath: string,
  platform: NodeJS.Platform = process.platform
): void {
  const normalizedRel = relativePath.trim().replace(/\\/gu, "/").replace(/^\/+/u, "");
  if (!normalizedRel) return;
  const absolutePath = resolve(workspace, ...normalizedRel.split("/"));
  const key = normalizeFilePathKey(absolutePath, platform);
  state.seenFiles.delete(key);
  state.unreadUserEdits.delete(key);
  state.pendingUserEdits.delete(key);
}

/** 构造挂在新用户消息尾部的一次性软提醒文本。 */
export function formatUserEditsReminder(relativePaths: readonly string[]): string | undefined {
  if (relativePaths.length === 0) return undefined;
  return `【工作区提示】用户刚手动编辑了以下文件：${relativePaths.join("、")}。继续引用、讨论或修改前，请先调用 read 读取磁盘最新内容，不要沿用上下文里的旧版本。`;
}

function isTextPart(part: unknown): part is { type?: string; text?: string } {
  return Boolean(part && typeof part === "object" && (part as { type?: string }).type !== "toolCall");
}

/**
 * 仅当消息列表的最后一条就是 `user` 消息时，把提醒附加到它的文本尾部（纯函数）。
 * 绝不回改历史 user 消息——回合中段工具循环期间留待下一次新提问再注入（由 tool_call 硬门禁兜底），
 * 从而保证前半段上下文前缀字节稳定、缓存命中不受影响。
 */
export function injectTailUserNote(messages: readonly NarrationMessage[], text: string): NarrationMessage[] | undefined {
  const lastIndex = messages.length - 1;
  if (lastIndex < 0) return undefined;
  const lastMessage = messages[lastIndex]!;
  if (lastMessage.role !== "user") return undefined;
  const content = lastMessage.content;
  if (typeof content === "string") {
    return messages.map((item, index) => index === lastIndex ? { ...item, content: `${content}\n\n${text}` } : item);
  }
  if (Array.isArray(content)) {
    const parts = [...content];
    const lastPart = parts[parts.length - 1];
    if (isTextPart(lastPart) && typeof lastPart.text === "string") {
      parts[parts.length - 1] = { ...lastPart, text: `${lastPart.text}\n\n${text}` };
    } else {
      parts.push({ type: "text", text });
    }
    return messages.map((item, index) => index === lastIndex ? { ...item, content: parts } : item);
  }
  return undefined;
}

export interface FileFreshnessExtensionDeps {
  workspace: () => string | undefined;
  state: () => FileFreshnessState | undefined;
  /** 测试可注入 stat 替换真实磁盘访问。 */
  statFile?: (absolutePath: string) => Promise<{ isFile(): boolean; mtimeMs: number; size: number } | undefined>;
  platform?: NodeJS.Platform;
}

async function defaultStatFile(absolutePath: string): Promise<{ isFile(): boolean; mtimeMs: number; size: number } | undefined> {
  return stat(absolutePath).catch(() => undefined);
}

function versionChanged(seen: FileVersionSnapshot, disk: { mtimeMs: number; size: number }): boolean {
  return Math.abs(disk.mtimeMs - seen.mtimeMs) > MTIME_TOLERANCE_MS || disk.size !== seen.size;
}

export function createFileFreshnessExtension(deps: FileFreshnessExtensionDeps): InlineExtension {
  const statFile = deps.statFile ?? defaultStatFile;
  const platform = deps.platform ?? process.platform;

  return {
    name: "pidesktop-file-freshness",
    hidden: true,
    factory(pi: ExtensionAPI) {
      pi.on("context", (event) => {
        const state = deps.state();
        if (!state || state.pendingUserEdits.size === 0) return undefined;
        const text = formatUserEditsReminder([...state.pendingUserEdits.values()]);
        if (!text) return undefined;
        const messages = injectTailUserNote(event.messages, text) as unknown as AgentMessage[] | undefined;
        if (!messages) return undefined;
        state.lastInjectedEdits = [...state.pendingUserEdits.entries()];
        state.pendingUserEdits.clear();
        return { messages };
      });

      pi.on("after_provider_response", (event) => {
        const state = deps.state();
        if (!state || !state.lastInjectedEdits) return;
        const injected = state.lastInjectedEdits;
        state.lastInjectedEdits = undefined;
        if (event.status < 400) return;
        // 请求失败/重试时把仍未重读的文件放回待提醒集合，确保重试请求仍能看到提示。
        for (const [key, rel] of injected) {
          if (state.unreadUserEdits.has(key)) setBounded(state.pendingUserEdits, key, rel);
        }
      });

      pi.on("tool_call", async (event) => {
        if (event.toolName !== "write" && event.toolName !== "edit") return undefined;
        const state = deps.state();
        if (!state) return undefined;
        const rawPath = (event.input as { path?: unknown } | undefined)?.path;
        const workspace = deps.workspace();
        const absolutePath = resolveToolFilePath(workspace, rawPath);
        if (!absolutePath) return undefined;
        const key = normalizeFilePathKey(absolutePath, platform);

        const editedLabel = state.unreadUserEdits.get(key);
        if (editedLabel !== undefined) {
          const info = await statFile(absolutePath);
          if (info?.isFile()) {
            return {
              block: true,
              reason: `文件「${editedLabel}」已被用户手动编辑，请先调用 read 读取磁盘最新内容后再修改，避免覆盖用户改动。`
            };
          }
          // 目标已被删除：放行本次写入并清掉过期标记。
          state.unreadUserEdits.delete(key);
          state.pendingUserEdits.delete(key);
        }

        const seen = state.seenFiles.get(key);
        if (!seen) return undefined;
        const info = await statFile(absolutePath);
        if (!info?.isFile()) return undefined;
        if (versionChanged(seen, info)) {
          const label = displayPathFor(workspace, absolutePath, typeof rawPath === "string" ? rawPath : absolutePath);
          return {
            block: true,
            reason: `文件「${label}」自你上次读取/修改后在磁盘上已被外部更改，请先调用 read 读取最新内容后再修改，避免覆盖外部改动。`
          };
        }
        return undefined;
      });

      pi.on("tool_result", async (event) => {
        if (event.isError) return undefined;
        if (event.toolName !== "read" && event.toolName !== "write" && event.toolName !== "edit") return undefined;
        const state = deps.state();
        if (!state) return undefined;
        const rawPath = (event.input as { path?: unknown } | undefined)?.path;
        const absolutePath = resolveToolFilePath(deps.workspace(), rawPath);
        if (!absolutePath) return undefined;
        const key = normalizeFilePathKey(absolutePath, platform);
        const info = await statFile(absolutePath);
        if (info?.isFile()) {
          state.seenFiles.set(key, { mtimeMs: info.mtimeMs, size: info.size });
          if (event.toolName === "read") {
            state.unreadUserEdits.delete(key);
            state.pendingUserEdits.delete(key);
          }
        }
        return undefined;
      });
    }
  };
}
