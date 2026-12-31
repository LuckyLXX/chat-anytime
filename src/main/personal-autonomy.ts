import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { MemoryEntry, MemoryKind } from "../shared/memory.js";
import type { PersonalAutonomyStatus } from "../shared/protocol.js";
import { tokenSimilarity, tokenizeMemorySimilarity } from "../shared/memory-health.js";
import type { MemoryStore } from "./memory-store.js";
import { writeJsonAtomic } from "./settings-store.js";

/**
 * 个人总控深度自治引擎（P3.4 — 全部默认 OFF）：
 * 1) 压缩前记忆刷盘（Pre-Compaction Flush）：零额外 LLM Token，确定性从即将压缩的
 *    个人主线对话里提炼用户明确交代的长期偏好/约束，落入个人记忆库（复用 SQLite 查重门禁）；
 * 2) 空闲期记忆去重整理（Idle Dream）：仅在空闲期运行，将同类别高度重复的非置顶记忆
 *    做可逆软归档，并持久化 Undo 快照，支持一键无损恢复。
 */

export const PRE_COMPACTION_MAX_ITEMS = 3;
export const IDLE_DREAM_SIMILARITY_THRESHOLD = 0.78;

export interface PreCompactionCandidate {
  kind: MemoryKind;
  title: string;
  body: string;
  evidence: string;
  keywords: string[];
}

export interface DreamUndoSnapshot {
  version: 1;
  runAt: number;
  archivedIds: string[];
  keptByArchivedId: Record<string, string>;
}

export interface IdleMemoryDreamResult {
  scanned: number;
  archivedCount: number;
  archivedIds: string[];
  keptByArchivedId: Record<string, string>;
}

export interface UndoMemoryDreamResult {
  restoredCount: number;
  restoredIds: string[];
}

export function personalDreamUndoPath(agentDir: string): string {
  return join(agentDir, "pidesktop-personal", "dream-undo.json");
}

export function personalAutonomyStatePath(agentDir: string): string {
  return join(agentDir, "pidesktop-personal", "autonomy-state.json");
}

export interface PersistedPersonalAutonomyState {
  version: 1;
  lastFlush?: PersonalAutonomyStatus["lastFlush"];
  lastDream?: PersonalAutonomyStatus["lastDream"];
}

export function readPersonalAutonomyState(filePath: string): PersistedPersonalAutonomyState {
  if (!existsSync(filePath)) return { version: 1 };
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedPersonalAutonomyState>;
    return {
      version: 1,
      ...(raw?.lastFlush && typeof raw.lastFlush === "object" ? { lastFlush: raw.lastFlush } : {}),
      ...(raw?.lastDream && typeof raw.lastDream === "object" ? { lastDream: raw.lastDream } : {})
    };
  } catch {
    return { version: 1 };
  }
}

export function writePersonalAutonomyState(
  filePath: string,
  patch: Partial<Pick<PersistedPersonalAutonomyState, "lastFlush" | "lastDream">>
): PersistedPersonalAutonomyState {
  const next: PersistedPersonalAutonomyState = {
    ...readPersonalAutonomyState(filePath),
    ...patch,
    version: 1
  };
  try {
    writeJsonAtomic(filePath, next);
  } catch {
    /* 写盘失败不中断主流程 */
  }
  return next;
}

export function readDreamUndoSummary(undoFilePath: string): { canUndo: boolean; count: number; runAt?: number } {
  if (!existsSync(undoFilePath)) return { canUndo: false, count: 0 };
  try {
    const snapshot = JSON.parse(readFileSync(undoFilePath, "utf8")) as Partial<DreamUndoSnapshot>;
    const ids = Array.isArray(snapshot.archivedIds)
      ? snapshot.archivedIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    return {
      canUndo: ids.length > 0,
      count: ids.length,
      ...(typeof snapshot.runAt === "number" ? { runAt: snapshot.runAt } : {})
    };
  } catch {
    return { canUndo: false, count: 0 };
  }
}

const DURABLE_PREF_PATTERNS: ReadonlyArray<{ re: RegExp; kind: MemoryKind }> = [
  { re: /^(?:以后|今后|从现在起|记住|帮我记住|请记住|默认都|统一用|一律用|以后都|不要再|千万别|严禁)/u, kind: "preference" },
  { re: /(?:记住|以后都|默认使用|统一使用|偏好|规范|约定|不要再用|严禁使用)/u, kind: "workflow" },
  { re: /^(?:remember|preference|rule|always use|never use|from now on)\b/iu, kind: "preference" }
];

function extractPlainUserText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const rec = message as Record<string, unknown>;
  if (rec.role !== "user") return "";
  const content = rec.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && (part as Record<string, unknown>).type === "text") {
          const t = (part as Record<string, unknown>).text;
          return typeof t === "string" ? t : "";
        }
        return "";
      })
      .join("\n")
      .trim();
  }
  return "";
}

/**
 * 从即将压缩的对话历史里确定性提炼显式长期偏好/规则候选（零额外 LLM 调用）。
 * - 跳过系统注入回调（`[后台任务` / `[外部 Webhook` / `[系统通知]`）与超短/超长噪声；
 * - 仅捕获带明确长期偏好/规范措辞的用户原话，按行切分，最多保留 3 条。
 */
export function extractPreCompactionMemoryCandidates(messages: readonly unknown[]): PreCompactionCandidate[] {
  const candidates: PreCompactionCandidate[] = [];
  const seenNormalized = new Set<string>();

  for (let i = messages.length - 1; i >= 0 && candidates.length < PRE_COMPACTION_MAX_ITEMS; i -= 1) {
    const raw = extractPlainUserText(messages[i]);
    if (!raw || raw.startsWith("[后台任务") || raw.startsWith("[外部 Webhook") || raw.startsWith("[系统通知]") || raw.startsWith("/")) {
      continue;
    }
    const sentences = raw
      .split(/[\r\n。！？!?]+/u)
      .map((s) => s.trim())
      .filter((s) => s.length >= 10 && s.length <= 260);

    for (const sentence of sentences) {
      if (candidates.length >= PRE_COMPACTION_MAX_ITEMS) break;
      const matched = DURABLE_PREF_PATTERNS.find((pattern) => pattern.re.test(sentence));
      if (!matched) continue;
      const normKey = sentence.toLowerCase().replace(/\s+/gu, "");
      if (seenNormalized.has(normKey)) continue;
      seenNormalized.add(normKey);
      const title = sentence.length > 52 ? `${sentence.slice(0, 52).trim()}…` : sentence;
      candidates.push({
        kind: matched.kind,
        title,
        body: sentence.slice(0, 320),
        evidence: "压缩前自动刷盘（用户在主线会话中的明确交代）",
        keywords: ["pre-compaction", "auto-flush"]
      });
    }
  }
  return candidates;
}

/** 将提炼出的长期偏好刷盘写入个人记忆库（依赖 MemoryStore 内置 FTS5+Jaccard 防重门禁）。 */
export function flushPreCompactionMemories(
  store: MemoryStore,
  messages: readonly unknown[]
): { savedCount: number; candidateCount: number; titles: string[] } {
  const candidates = extractPreCompactionMemoryCandidates(messages);
  const titles: string[] = [];
  for (const item of candidates) {
    const outcome = store.save({
      kind: item.kind,
      title: item.title,
      body: item.body,
      evidence: item.evidence,
      keywords: item.keywords
    });
    if (outcome.saved) {
      titles.push(outcome.entry.title);
    }
  }
  return { savedCount: titles.length, candidateCount: candidates.length, titles };
}

function entryStrengthCompare(a: MemoryEntry, b: MemoryEntry): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.useCount !== b.useCount) return b.useCount - a.useCount;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return b.body.length - a.body.length;
}

/**
 * 空闲期可逆记忆去重整理（Idle Dream）：
 * - 绝不触碰置顶（`pinned`）或非活跃记忆；
 * - 同 `kind` 下按高阈值相似度（>= 0.78）识别高度重复条目，保留使用最多/最新的主条目，
 *   对冗余副本做软归档（`permanent: false`），并写出 Undo 快照以便随时一键撤销。
 */
export function runIdleMemoryDream(
  store: MemoryStore,
  undoFilePath?: string,
  now: () => number = () => Date.now()
): IdleMemoryDreamResult {
  const active = store.list({ status: "active" });
  const sorted = [...active].sort(entryStrengthCompare);
  const tokensById = new Map<string, Set<string>>();
  for (const entry of sorted) {
    tokensById.set(entry.id, tokenizeMemorySimilarity(`${entry.title} ${entry.body}`));
  }

  const kept: MemoryEntry[] = [];
  const archivedIds: string[] = [];
  const keptByArchivedId: Record<string, string> = {};

  for (const entry of sorted) {
    if (entry.pinned) {
      kept.push(entry);
      continue;
    }
    const entryTokens = tokensById.get(entry.id)!;
    const duplicateOf = kept.find((existing) => {
      if (existing.kind !== entry.kind) return false;
      const existingTokens = tokensById.get(existing.id)!;
      return tokenSimilarity(existingTokens, entryTokens) >= IDLE_DREAM_SIMILARITY_THRESHOLD;
    });
    if (duplicateOf) {
      const outcome = store.forget(entry.id, { permanent: false, reason: "idle-dream-dedupe" });
      if (outcome.found) {
        archivedIds.push(entry.id);
        keptByArchivedId[entry.id] = duplicateOf.id;
      }
    } else {
      kept.push(entry);
    }
  }

  if (archivedIds.length > 0 && undoFilePath) {
    writeJsonAtomic(undoFilePath, {
      version: 1,
      runAt: now(),
      archivedIds,
      keptByArchivedId
    } satisfies DreamUndoSnapshot);
  }

  return {
    scanned: active.length,
    archivedCount: archivedIds.length,
    archivedIds,
    keptByArchivedId
  };
}

/** 一键撤销最近一次空闲期记忆整理，将软归档条目恢复为 `active`。 */
export function undoLastMemoryDream(store: MemoryStore, undoFilePath: string): UndoMemoryDreamResult {
  if (!existsSync(undoFilePath)) {
    return { restoredCount: 0, restoredIds: [] };
  }
  let snapshot: Partial<DreamUndoSnapshot>;
  try {
    snapshot = JSON.parse(readFileSync(undoFilePath, "utf8")) as Partial<DreamUndoSnapshot>;
  } catch {
    return { restoredCount: 0, restoredIds: [] };
  }
  const ids = Array.isArray(snapshot.archivedIds)
    ? snapshot.archivedIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  const restoredIds: string[] = [];
  for (const id of ids) {
    const existing = store.get(id);
    if (!existing || existing.status === "active") continue;
    const res = store.save({ id, status: "active", force: true });
    if (res.saved) restoredIds.push(id);
  }
  try {
    rmSync(undoFilePath, { force: true });
  } catch {
    /* 清理失败不影响恢复结果 */
  }
  return { restoredCount: restoredIds.length, restoredIds };
}
