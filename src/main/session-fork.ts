import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CURRENT_SESSION_VERSION, type SessionEntry, type SessionHeader } from "@earendil-works/pi-coding-agent";
import type { SessionForkInfo, SessionForkMode } from "../shared/protocol.js";
import { SESSION_FORK_CUSTOM_TYPE, SESSION_ORIGIN_CUSTOM_TYPE } from "../shared/session-origin.js";
import { writeTextAtomic } from "./settings-store.js";

export interface ForkTargetSpec {
  targetRole: "user" | "assistant";
  timestamp?: number;
  text?: string;
}

export interface BuiltForkedSession {
  sessionId: string;
  fileName: string;
  jsonl: string;
  fork: SessionForkInfo;
  title: string;
}

const FORK_TITLE_SUFFIX_RE = /\s*·\s*(?:第\s*\d+\s*轮)?分支$/u;
const MAX_FORK_PARENT_TITLE_CHARS = 22;

function extractPlainText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (!block || typeof block !== "object") return [];
      const rec = block as Record<string, unknown>;
      return rec.type === "text" && typeof rec.text === "string" ? [rec.text] : [];
    })
    .join("")
    .trim();
}

function generateEntryId(used: Set<string>): string {
  for (let i = 0; i < 64; i += 1) {
    const id = randomUUID().slice(0, 8);
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
  const fallback = randomUUID();
  used.add(fallback);
  return fallback;
}

/**
 * 清理母会话标题尾部已有的分支后缀，避免从分支再分叉时标题无限堆叠。
 */
export function buildForkedTitle(parentTitle: string | undefined, fromTurnIndex?: number): string {
  const normalized = (parentTitle ?? "").replace(/\s+/gu, " ").trim().replace(FORK_TITLE_SUFFIX_RE, "").trim() || "会话";
  const shortened = normalized.length > MAX_FORK_PARENT_TITLE_CHARS
    ? `${normalized.slice(0, MAX_FORK_PARENT_TITLE_CHARS)}…`
    : normalized;
  const suffix = typeof fromTurnIndex === "number" && Number.isInteger(fromTurnIndex) && fromTurnIndex >= 1
    ? `第 ${fromTurnIndex} 轮分支`
    : "分支";
  return `${shortened} · ${suffix}`;
}

/**
 * 在当前分支上解析非破坏性分叉的截断叶子节点 ID：
 * - `before-user`：定位目标 user 消息，返回其 `parentId`（若为首条用户消息则返回 `null`）。
 * - `after-assistant`：定位目标 assistant 消息，并推进至下一条 `user` 消息之前的最后一条条目，
 *   确保同一轮内的多段 assistant、toolResult 以及产物 custom entry 都被完整保留。
 */
export function resolveForkLeafEntryId(branch: readonly SessionEntry[], target: ForkTargetSpec): string | null {
  const normalizedText = target.text?.trim();
  let matchIndex = -1;

  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index]!;
    if (entry.type !== "message") continue;
    const message = entry.message as unknown as Record<string, unknown>;
    if (message.role !== target.targetRole) continue;
    if (target.timestamp !== undefined) {
      if (message.timestamp === target.timestamp) {
        matchIndex = index;
        break;
      }
      continue;
    }
    if (normalizedText && extractPlainText(message.content) === normalizedText) {
      matchIndex = index;
      break;
    }
  }

  if (matchIndex < 0) {
    throw new Error(target.targetRole === "user" ? "找不到要分叉的用户消息" : "找不到要分叉的回复消息");
  }

  if (target.targetRole === "user") {
    return branch[matchIndex]!.parentId ?? null;
  }

  let endIndex = matchIndex;
  for (let index = matchIndex + 1; index < branch.length; index += 1) {
    const entry = branch[index]!;
    if (entry.type === "message") {
      const message = entry.message as unknown as Record<string, unknown>;
      if (message.role === "user") break;
    }
    endIndex = index;
  }
  return branch[endIndex]!.id;
}

/**
 * 纯函数构建新分支的完整 JSONL 内容（绝不修改任何活跃 SessionManager 实例）。
 */
export function buildForkedSessionFile(input: {
  entries: readonly SessionEntry[];
  branch?: readonly SessionEntry[];
  leafId: string | null;
  sourceSessionId: string;
  sourceSessionPath: string;
  sourceCwd: string;
  parentTitle?: string;
  fromTurnIndex?: number;
  mode: SessionForkMode;
  title?: string;
  now?: number;
}): BuiltForkedSession {
  const now = input.now ?? Date.now();
  const timestamp = new Date(now).toISOString();
  const fileTimestamp = timestamp.replace(/[:.]/g, "-");
  const newSessionId = randomUUID();
  const byId = new Map<string, SessionEntry>();
  for (const entry of input.entries) byId.set(entry.id, entry);

  let rawPath: SessionEntry[];
  if (input.leafId !== null) {
    const collected: SessionEntry[] = [];
    const seen = new Set<string>();
    let cursor: string | null = input.leafId;
    while (cursor) {
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const entry = byId.get(cursor);
      if (!entry) break;
      collected.push(entry);
      cursor = entry.parentId ?? null;
    }
    if (collected.length === 0) {
      throw new Error(`找不到分叉节点：${input.leafId}`);
    }
    rawPath = collected.reverse();
  } else {
    const sourceBranch = input.branch ?? input.entries;
    rawPath = [];
    for (const entry of sourceBranch) {
      if (entry.type === "message") {
        const message = entry.message as unknown as Record<string, unknown>;
        if (message.role === "user") break;
      }
      if (entry.type === "model_change" || entry.type === "thinking_level_change") {
        rawPath.push(entry);
      }
    }
  }

  // 从整份条目里收集最新 label（含清空）
  const latestLabelByTarget = new Map<string, { label: string; timestamp: string }>();
  for (const entry of input.entries) {
    if (entry.type !== "label") continue;
    const text = typeof entry.label === "string" ? entry.label.trim() : "";
    if (!text) latestLabelByTarget.delete(entry.targetId);
    else latestLabelByTarget.set(entry.targetId, { label: text, timestamp: entry.timestamp });
  }

  // 剔除旧 label / session_info / origin / fork，并重链 parentId 与 compaction.firstKeptEntryId
  const retained: SessionEntry[] = [];
  const replacementBySkippedId = new Map<string, string>();
  const pendingSkippedIds: string[] = [];
  let prevId: string | null = null;

  for (const entry of rawPath) {
    const shouldDrop = entry.type === "label"
      || entry.type === "session_info"
      || (entry.type === "custom" && (
        entry.customType === SESSION_ORIGIN_CUSTOM_TYPE
        || entry.customType === SESSION_FORK_CUSTOM_TYPE
      ));
    if (shouldDrop) {
      pendingSkippedIds.push(entry.id);
      continue;
    }
    for (const skippedId of pendingSkippedIds) {
      replacementBySkippedId.set(skippedId, entry.id);
    }
    pendingSkippedIds.length = 0;

    if (entry.type === "compaction") {
      retained.push({
        ...entry,
        parentId: prevId,
        firstKeptEntryId: entry.firstKeptEntryId === entry.id
          ? entry.id
          : (replacementBySkippedId.get(entry.firstKeptEntryId) ?? entry.firstKeptEntryId)
      });
    } else {
      retained.push({ ...entry, parentId: prevId });
    }
    prevId = entry.id;
  }

  const usedIds = new Set(retained.map((entry) => entry.id));
  const retainedIdSet = new Set(usedIds);

  // 重建指向保留节点的有效 label
  for (const [targetId, meta] of latestLabelByTarget) {
    if (!retainedIdSet.has(targetId)) continue;
    const labelEntry: SessionEntry = {
      type: "label",
      id: generateEntryId(usedIds),
      parentId: prevId,
      timestamp: meta.timestamp,
      targetId,
      label: meta.label
    };
    retained.push(labelEntry);
    prevId = labelEntry.id;
  }

  const parentTitle = input.parentTitle?.trim() || undefined;
  const title = input.title?.trim() || buildForkedTitle(parentTitle, input.fromTurnIndex);

  const sessionInfoEntry: SessionEntry = {
    type: "session_info",
    id: generateEntryId(usedIds),
    parentId: prevId,
    timestamp,
    name: title
  };
  retained.push(sessionInfoEntry);
  prevId = sessionInfoEntry.id;

  const fork: SessionForkInfo = {
    parentSessionId: input.sourceSessionId,
    parentSessionPath: input.sourceSessionPath,
    ...(parentTitle ? { parentTitle } : {}),
    ...(typeof input.fromTurnIndex === "number" && Number.isInteger(input.fromTurnIndex) && input.fromTurnIndex >= 1
      ? { fromTurnIndex: input.fromTurnIndex }
      : {}),
    mode: input.mode,
    forkedAt: now
  };

  const forkMetaEntry: SessionEntry = {
    type: "custom",
    id: generateEntryId(usedIds),
    parentId: prevId,
    timestamp,
    customType: SESSION_FORK_CUSTOM_TYPE,
    data: fork
  };
  retained.push(forkMetaEntry);

  const header: SessionHeader = {
    type: "session",
    version: CURRENT_SESSION_VERSION,
    id: newSessionId,
    timestamp,
    cwd: input.sourceCwd,
    parentSession: input.sourceSessionPath
  };

  const jsonl = `${[header, ...retained].map((line) => JSON.stringify(line)).join("\n")}\n`;
  return {
    sessionId: newSessionId,
    fileName: `${fileTimestamp}_${newSessionId}.jsonl`,
    jsonl,
    fork,
    title
  };
}

/** 原子写入新建分支会话 JSONL 文件，返回绝对路径。 */
export function writeForkedSessionFile(sessionDir: string, built: BuiltForkedSession): string {
  mkdirSync(sessionDir, { recursive: true });
  const targetPath = join(sessionDir, built.fileName);
  writeTextAtomic(targetPath, built.jsonl);
  return targetPath;
}
