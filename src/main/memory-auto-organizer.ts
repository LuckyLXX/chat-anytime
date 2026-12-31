import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  MEMORY_ANCHOR_MAX_COUNT,
  MEMORY_BODY_MAX_CHARS,
  MEMORY_EVIDENCE_MAX_CHARS,
  MEMORY_KINDS,
  MEMORY_KEYWORD_MAX_COUNT,
  MEMORY_PINNED_MAX_PER_LIBRARY,
  MEMORY_REJECTED_MAX_CHARS,
  MEMORY_TITLE_MAX_CHARS,
  type MemoryEntry,
  type MemoryKind,
  type MemoryLibrary,
  type MemoryStatus
} from "../shared/memory.js";
import {
  analyzeMemoryHealth,
  tokenSimilarity,
  tokenizeMemorySimilarity,
  type MemoryHealth
} from "../shared/memory-health.js";
import type {
  MemoryOrganizeActionSummary,
  MemoryOrganizeBatchSummary,
  MemoryOrganizeStatus
} from "../shared/protocol.js";
import { truncateChars, type MemoryStore } from "./memory-store.js";
import { writeJsonAtomic } from "./settings-store.js";

/**
 * 内置无感自动记忆整理引擎（全库覆盖：项目库 + 分组库 + 全部助手库）。
 *
 * 双层架构：
 * - L1（确定性维护，0 Token）：高相似度重复软归档 + 健康探针（失效代码锚点、代码实现细节嫌疑、
 *   疑似重复组、60 天零命中、索引/置顶压力）+ 计算 L2 脏触发条件；
 * - L2（按需 AI 语义精整，走单次结构化 completeSimple 通道，无 bash/edit/browser/MCP）：
 *   仅在库确实有脏信号且超过冷却期时唤醒；严格剔除代码实现细节/文件清单/改动流水，
 *   保留并精炼决策（含 rejected）、踩坑经验、用户偏好、实测数值与不可试错流程；
 * - 安全护栏：自动整理严禁物理硬删（仅软归档/取代/局部瘦身/取消低频置顶）；写库前代码级
 *   原子备份 memory.db（按库轮转保留最近 5 份）；落盘完整变更前快照支持一键无损撤销。
 */

export const L1_DEDUPE_SIMILARITY_THRESHOLD = 0.78;
export const MEMORY_BACKUP_KEEP_COUNT = 5;
export const MAX_PERSISTED_ORGANIZE_BATCHES = 15;
export const L2_DEFAULT_COOLDOWN_HOURS = 24;
export const L2_BATCH_ENTRY_LIMIT = 40;
export const L2_NEW_ENTRIES_TRIGGER = 5;
export const L2_PERIODIC_SWEEP_DAYS = 14;
export const L2_PERIODIC_MIN_ACTIVE = 10;
export const L2_REQUEST_TIMEOUT_MS = 90_000;

export interface MemoryOrganizeEntrySnapshot {
  id: string;
  kind: MemoryKind;
  title: string;
  body: string;
  evidence: string;
  rejected?: string;
  anchors: string[];
  keywords: string[];
  pinned: boolean;
  status: MemoryStatus;
}

export interface PersistedMemoryOrganizeBatch extends MemoryOrganizeBatchSummary {
  beforeEntries: MemoryOrganizeEntrySnapshot[];
  createdIds: string[];
}

export interface PersistedLibraryOrganizeCursor {
  lastL1At?: number;
  lastL2At?: number;
  lastKnownActiveCount?: number;
}

export interface PersistedMemoryOrganizeState {
  version: 1;
  lastRunAt?: number;
  cursors: Record<string, PersistedLibraryOrganizeCursor>;
  batches: PersistedMemoryOrganizeBatch[];
}

export interface MemoryOrganizeLibraryTarget {
  id: string;
  name: string;
  library: MemoryLibrary;
  store: MemoryStore;
  indexBudget: number;
  agentId?: string;
  workspace?: string;
  groupId?: string;
  anchorExists?: (anchor: string) => boolean;
}

export interface MemoryOrganizeLlmResponse {
  rawText: string;
  modelLabel?: string;
}

export type MemoryOrganizeLlmCaller = (input: {
  systemPrompt: string;
  userPayload: string;
  timeoutMs: number;
}) => Promise<MemoryOrganizeLlmResponse>;

export type L2PlannedAction =
  | { type: "archive"; id: string; reason: string }
  | {
      type: "supersede";
      oldIds: string[];
      entry: {
        kind: MemoryKind;
        title: string;
        body: string;
        evidence: string;
        rejected?: string;
        anchors?: string[];
        keywords?: string[];
        pinned?: boolean;
      };
      reason: string;
    }
  | {
      type: "update";
      id: string;
      patch: {
        title?: string;
        body?: string;
        rejected?: string;
        anchors?: string[];
        keywords?: string[];
      };
      reason: string;
    }
  | { type: "unpin"; id: string; reason: string };

export interface LibraryDirtyAssessment {
  shouldRunL2: boolean;
  urgency: number;
  reasons: string[];
  health: MemoryHealth;
  newSinceLastL2: number;
}

export interface OrganizeLibraryResult {
  libraryId: string;
  libraryName: string;
  scanned: number;
  tier: "none" | "l1" | "l2" | "l1+l2";
  changed: boolean;
  l2Attempted: boolean;
  l2Error?: string;
  batch?: PersistedMemoryOrganizeBatch;
  healthAfter: MemoryHealth;
}

export interface UndoOrganizeBatchResult {
  ok: boolean;
  restoredCount: number;
  removedCreatedCount: number;
  libraryName?: string;
  error?: string;
}

export function memoryOrganizeHistoryPath(agentDir: string): string {
  return join(agentDir, "pidesktop-memory", "organize-history.json");
}

export function memoryBackupRootDir(agentDir: string): string {
  return join(agentDir, "pidesktop-memory-backups");
}

export function readMemoryOrganizeState(filePath: string): PersistedMemoryOrganizeState {
  if (!existsSync(filePath)) return { version: 1, cursors: {}, batches: [] };
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedMemoryOrganizeState>;
    const cursors = raw?.cursors && typeof raw.cursors === "object" && !Array.isArray(raw.cursors)
      ? raw.cursors as Record<string, PersistedLibraryOrganizeCursor>
      : {};
    const batches = Array.isArray(raw?.batches)
      ? (raw.batches as PersistedMemoryOrganizeBatch[]).filter((item) => item && typeof item.id === "string" && typeof item.libraryId === "string")
      : [];
    return {
      version: 1,
      ...(typeof raw?.lastRunAt === "number" ? { lastRunAt: raw.lastRunAt } : {}),
      cursors,
      batches: batches.slice(0, MAX_PERSISTED_ORGANIZE_BATCHES)
    };
  } catch {
    return { version: 1, cursors: {}, batches: [] };
  }
}

export function writeMemoryOrganizeState(filePath: string, state: PersistedMemoryOrganizeState): void {
  const trimmed: PersistedMemoryOrganizeState = {
    version: 1,
    ...(typeof state.lastRunAt === "number" ? { lastRunAt: state.lastRunAt } : {}),
    cursors: state.cursors,
    batches: state.batches.slice(0, MAX_PERSISTED_ORGANIZE_BATCHES)
  };
  writeJsonAtomic(filePath, trimmed);
}

export function toMemoryOrganizeStatus(
  state: PersistedMemoryOrganizeState,
  runtime: { running: boolean; runningLibraryName?: string; lastNotice?: MemoryOrganizeStatus["lastNotice"] }
): MemoryOrganizeStatus {
  const recentBatches: MemoryOrganizeBatchSummary[] = state.batches.map((batch) => ({
    id: batch.id,
    at: batch.at,
    source: batch.source,
    tier: batch.tier,
    libraryId: batch.libraryId,
    libraryName: batch.libraryName,
    library: batch.library,
    ...(batch.agentId ? { agentId: batch.agentId } : {}),
    ...(batch.workspace ? { workspace: batch.workspace } : {}),
    ...(batch.groupId ? { groupId: batch.groupId } : {}),
    scanned: batch.scanned,
    archivedCount: batch.archivedCount,
    supersededCount: batch.supersededCount,
    updatedCount: batch.updatedCount,
    unpinnedCount: batch.unpinnedCount,
    ...(batch.model ? { model: batch.model } : {}),
    ...(batch.backupPath ? { backupPath: batch.backupPath } : {}),
    ...(typeof batch.undoneAt === "number" ? { undoneAt: batch.undoneAt } : {}),
    actions: batch.actions
  }));
  return {
    running: runtime.running,
    ...(runtime.runningLibraryName ? { runningLibraryName: runtime.runningLibraryName } : {}),
    ...(typeof state.lastRunAt === "number" ? { lastRunAt: state.lastRunAt } : {}),
    ...(runtime.lastNotice ? { lastNotice: runtime.lastNotice } : {}),
    recentBatches
  };
}

function sanitizeBackupSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]+/gu, "_").replace(/^_+|_+$/gu, "").slice(0, 48) || "lib";
}

function formatBackupStamp(nowMs: number): string {
  const d = new Date(nowMs);
  const p = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${p(d.getUTCMilliseconds(), 3)}`;
}

/**
 * 写库前代码级原子备份 memory.db（含 -wal/-shm），并按库轮转保留最近 N 份。
 * 返回本次备份目录；若物理库尚未落盘（例如空库）则返回 undefined。
 */
export function backupMemoryDatabase(
  dbPath: string,
  backupRoot: string,
  libraryKey: string,
  nowMs = Date.now(),
  keepCount = MEMORY_BACKUP_KEEP_COUNT
): string | undefined {
  if (!dbPath || !existsSync(dbPath)) return undefined;
  const libDir = join(backupRoot, sanitizeBackupSegment(libraryKey));
  const destDir = join(libDir, `${formatBackupStamp(nowMs)}-${randomBytes(2).toString("hex")}`);
  mkdirSync(destDir, { recursive: true });
  const base = basename(dbPath);
  copyFileSync(dbPath, join(destDir, base));
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${dbPath}${suffix}`;
    if (existsSync(sidecar)) {
      try {
        copyFileSync(sidecar, join(destDir, `${base}${suffix}`));
      } catch {
        /* WAL sidecar 在 checkpoint 边界可能瞬间消失，主库已备份即可 */
      }
    }
  }
  // 轮转清理旧备份，只保留最近 keepCount 份。
  try {
    const dirs = readdirSync(libDir)
      .map((name) => {
        const full = join(libDir, name);
        try {
          const st = statSync(full);
          return st.isDirectory() ? { name, full, mtimeMs: st.mtimeMs } : undefined;
        } catch {
          return undefined;
        }
      })
      .filter((item): item is { name: string; full: string; mtimeMs: number } => Boolean(item))
      .sort((a, b) => b.name.localeCompare(a.name) || b.mtimeMs - a.mtimeMs);
    for (const stale of dirs.slice(Math.max(1, keepCount))) {
      rmSync(stale.full, { recursive: true, force: true });
    }
  } catch {
    /* 清理旧备份失败不阻塞主流程 */
  }
  return destDir;
}

function entryStrengthCompare(a: MemoryEntry, b: MemoryEntry): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.useCount !== b.useCount) return b.useCount - a.useCount;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return b.body.length - a.body.length;
}

function snapshotEntry(entry: MemoryEntry): MemoryOrganizeEntrySnapshot {
  return {
    id: entry.id,
    kind: entry.kind,
    title: entry.title,
    body: entry.body,
    evidence: entry.evidence,
    ...(entry.rejected ? { rejected: entry.rejected } : {}),
    anchors: [...entry.anchors],
    keywords: [...entry.keywords],
    pinned: entry.pinned,
    status: entry.status
  };
}

/**
 * L1 确定性重复候选扫描（只读规划，不直接写库，便于统一先备份后执行）。
 */
export function planL1DedupeActions(activeEntries: readonly MemoryEntry[]): Array<{ id: string; keptId: string; keptTitle: string }> {
  const sorted = [...activeEntries].sort(entryStrengthCompare);
  const tokensById = new Map<string, Set<string>>();
  for (const entry of sorted) {
    tokensById.set(entry.id, tokenizeMemorySimilarity(`${entry.title} ${entry.body}`));
  }
  const kept: MemoryEntry[] = [];
  const planned: Array<{ id: string; keptId: string; keptTitle: string }> = [];
  for (const entry of sorted) {
    if (entry.pinned) {
      kept.push(entry);
      continue;
    }
    const entryTokens = tokensById.get(entry.id)!;
    const duplicateOf = kept.find((existing) => {
      if (existing.kind !== entry.kind) return false;
      const existingTokens = tokensById.get(existing.id)!;
      return tokenSimilarity(existingTokens, entryTokens) >= L1_DEDUPE_SIMILARITY_THRESHOLD;
    });
    if (duplicateOf) {
      planned.push({ id: entry.id, keptId: duplicateOf.id, keptTitle: duplicateOf.title });
    } else {
      kept.push(entry);
    }
  }
  return planned;
}

/**
 * 评估某个记忆库当前是否需要唤醒 L2 AI 语义精整（干净库零 Token 消耗）。
 */
export function assessLibraryForL2(
  target: MemoryOrganizeLibraryTarget,
  cursor: PersistedLibraryOrganizeCursor | undefined,
  options: { nowMs: number; cooldownHours?: number; forceLlm?: boolean }
): LibraryDirtyAssessment {
  const entries = target.store.list();
  const active = entries.filter((entry) => entry.status === "active");
  const snapshot = target.store.snapshotDetailed(target.indexBudget);
  const health = analyzeMemoryHealth(entries, {
    indexChars: snapshot.characters,
    indexBudget: target.indexBudget,
    now: options.nowMs,
    ...(target.anchorExists ? { anchorExists: target.anchorExists } : {})
  });

  const lastL2At = cursor?.lastL2At ?? 0;
  const newSinceLastL2 = active.filter((entry) => entry.updatedAt > lastL2At).length;
  if (active.length === 0) {
    return { shouldRunL2: false, urgency: 0, reasons: [], health, newSinceLastL2: 0 };
  }

  const cooldownMs = Math.max(1, options.cooldownHours ?? L2_DEFAULT_COOLDOWN_HOURS) * 3_600_000;
  const inCooldown = !options.forceLlm && lastL2At > 0 && (options.nowMs - lastL2At) < cooldownMs;
  if (inCooldown) {
    return { shouldRunL2: false, urgency: 0, reasons: [], health, newSinceLastL2 };
  }

  const reasons: string[] = [];
  let urgency = 0;

  const missingAnchors = health.issues.filter((i) => i.kind === "missing-anchor").length;
  const codeSuspects = health.issues.filter((i) => i.kind === "code-detail-suspect").length;
  const duplicateIssues = health.issues.filter((i) => i.kind === "duplicate").length;
  const indexPressure = health.issues.some((i) => i.kind === "index-pressure");
  const pinnedPressure = health.issues.some((i) => i.kind === "pinned-pressure");

  if (missingAnchors > 0) {
    reasons.push(`存在 ${missingAnchors} 条失效代码锚点`);
    urgency += missingAnchors * 5;
  }
  if (codeSuspects > 0) {
    reasons.push(`存在 ${codeSuspects} 条疑似代码实现细节噪音`);
    urgency += codeSuspects * 4;
  }
  if (duplicateIssues > 0) {
    reasons.push(`存在 ${duplicateIssues} 处疑似语义重复`);
    urgency += duplicateIssues * 4;
  }
  if (indexPressure) {
    reasons.push("冻结索引预算告急（>90%）");
    urgency += 8;
  }
  if (pinnedPressure) {
    reasons.push("常驻置顶已满额");
    urgency += 6;
  }
  if (newSinceLastL2 >= L2_NEW_ENTRIES_TRIGGER) {
    reasons.push(`距上次整理新增/变更 ${newSinceLastL2} 条`);
    urgency += newSinceLastL2;
  }
  const staleSweep = active.length >= L2_PERIODIC_MIN_ACTIVE
    && (lastL2At === 0 || (options.nowMs - lastL2At) >= L2_PERIODIC_SWEEP_DAYS * 86_400_000);
  if (staleSweep) {
    reasons.push(`定期语义巡检（${active.length} 条活跃）`);
    urgency += 3;
  }
  if (options.forceLlm && reasons.length === 0) {
    reasons.push("用户手动触发语义整理");
    urgency += 1;
  }

  return {
    shouldRunL2: options.forceLlm === true || reasons.length > 0,
    urgency,
    reasons,
    health,
    newSinceLastL2
  };
}

export const MEMORY_ORGANIZE_SYSTEM_PROMPT = [
  "你是 PiDesktop 的内置长期记忆整理器。你的职责是保持 SQLite 原子记忆库极简、高信噪比，绝不滥删有价值经验。",
  "",
  "【核心判据（唯一铁律）】",
  "代码与 git 是最终事实源。判断每条记忆：删掉它之后，未来会话会不会因此做错事？",
  "- 会 → 保留（精炼为原子条目，正文 ≤800 字）；",
  "- 不会 → archive（软归档）。",
  "",
  "【坚决清理（archive）】",
  "1. 代码实现细节：函数签名、类/模块内部实现步骤、调用链路复述、文件清单、目录结构说明（能直接看源码文件就知道的一切）；",
  "2. 改动流水与临时状态：本轮修改了什么、已修复完毕的旧状态、临时进度；",
  "3. 与 AGENTS.md / 通用开发常识重复的空话、无来源依据的猜测；",
  "4. 关联代码锚点已删除且对应机制已下线的过时条目。",
  "",
  "【坚决保留与精炼（严禁误删）】",
  "1. preference — 用户明确表达的偏好、称呼、协作风格与原话；",
  "2. decision — 架构/产品决策（必须保留被否决方案 rejected 与理由）；",
  "3. pitfall — 跨会话仍生效的硬坑与后果（保留 anchors）；",
  "4. fact — 读代码推不出的实测数值、阈值、耗时或外部平台硬约束；",
  "5. workflow — 发布、打包、冒烟、探针等不可试错的操作步骤。",
  "",
  "【严格输出格式】",
  "只输出一个合法 JSON 对象（不要 Markdown 解释文字）：{ \"actions\": [ ... ] }。",
  "若库内全是有价值的原子事实，直接输出 { \"actions\": [] }，绝不为了凑数而改写！",
  "actions 仅允许以下 4 种可逆操作（严禁物理删除）：",
  "- { \"type\": \"archive\", \"id\": \"mem_xxx\", \"reason\": \"简短中文原因\" }",
  "- { \"type\": \"supersede\", \"oldIds\": [\"mem_1\", \"mem_2\"], \"entry\": { \"kind\": \"decision|pitfall|preference|fact|workflow\", \"title\": \"≤60字结论\", \"body\": \"≤650字精炼正文\", \"evidence\": \"保留原依据\", \"rejected\": \"可选\", \"anchors\": [\"可选\"], \"keywords\": [\"可选\"], \"pinned\": false }, \"reason\": \"合并原因\" }",
  "- { \"type\": \"update\", \"id\": \"mem_xxx\", \"patch\": { \"title\": \"可选\", \"body\": \"可选\", \"rejected\": \"可选\", \"anchors\": [\"可选\"], \"keywords\": [\"可选\"] }, \"reason\": \"瘦身/去代码细节原因\" }",
  "- { \"type\": \"unpin\", \"id\": \"mem_xxx\", \"reason\": \"置顶接近上限，取消低频常驻\" }",
  "注意：同一条 ID 只能出现在一个 action 中；update / supersede 不得丢弃实测数值与用户原话。"
].join("\n");

function extractJsonObject(raw: string): unknown {
  const cleaned = raw.replace(/^```(?:json)?\s*|\s*```$/gu, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("无法解析整理器返回的 JSON");
  }
}

function cleanStringList(value: unknown, maxCount: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = [...new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean))].slice(0, maxCount);
  return list;
}

/**
 * 解析并安全校验 L2 模型输出的整理动作清单（含防误清空熔断保护）。
 */
export function parseAndValidateL2Actions(
  rawText: string,
  activeEntries: readonly MemoryEntry[],
  health: MemoryHealth
): L2PlannedAction[] {
  let parsed: unknown;
  try {
    parsed = extractJsonObject(rawText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { actions?: unknown }).actions)) {
    return [];
  }

  const byId = new Map(activeEntries.map((entry) => [entry.id, entry]));
  const flaggedIds = new Set(
    health.issues
      .filter((i) => i.entryId && (i.kind === "code-detail-suspect" || i.kind === "missing-anchor" || i.kind === "duplicate"))
      .map((i) => i.entryId!)
  );
  const pinnedCount = activeEntries.filter((e) => e.pinned).length;
  const touched = new Set<string>();
  const validated: L2PlannedAction[] = [];

  // 熔断上限：单次对「未被 L1 标疑」条目的归档数不超过 max(3, ceil(active * 0.5))，防幻觉误清空整库。
  const unflaggedArchiveCap = Math.max(3, Math.ceil(activeEntries.length * 0.5));
  let unflaggedArchiveUsed = 0;

  for (const rawAction of (parsed as { actions: unknown[] }).actions) {
    if (!rawAction || typeof rawAction !== "object") continue;
    const item = rawAction as Record<string, unknown>;
    const type = String(item.type ?? "").trim();
    const reason = truncateChars(String(item.reason ?? "").trim() || "内置记忆整理", 140);

    if (type === "archive") {
      const id = String(item.id ?? "").trim();
      const target = byId.get(id);
      if (!target || touched.has(id)) continue;
      if (!flaggedIds.has(id)) {
        if (unflaggedArchiveUsed >= unflaggedArchiveCap) continue;
        unflaggedArchiveUsed += 1;
      }
      touched.add(id);
      validated.push({ type: "archive", id, reason });
      continue;
    }

    if (type === "unpin") {
      const id = String(item.id ?? "").trim();
      const target = byId.get(id);
      if (!target || !target.pinned || touched.has(id)) continue;
      // 只有置顶数较高（≥7）时才允许自动取消常驻。
      if (pinnedCount < Math.min(7, MEMORY_PINNED_MAX_PER_LIBRARY - 2)) continue;
      touched.add(id);
      validated.push({ type: "unpin", id, reason });
      continue;
    }

    if (type === "update") {
      const id = String(item.id ?? "").trim();
      const target = byId.get(id);
      if (!target || touched.has(id) || !item.patch || typeof item.patch !== "object") continue;
      const rawPatch = item.patch as Record<string, unknown>;
      const patch: Extract<L2PlannedAction, { type: "update" }>["patch"] = {};
      if (typeof rawPatch.title === "string" && rawPatch.title.trim()) {
        patch.title = truncateChars(rawPatch.title.trim(), MEMORY_TITLE_MAX_CHARS);
      }
      if (typeof rawPatch.body === "string" && rawPatch.body.trim()) {
        patch.body = truncateChars(rawPatch.body.trim(), MEMORY_BODY_MAX_CHARS);
      }
      if (typeof rawPatch.rejected === "string") {
        patch.rejected = truncateChars(rawPatch.rejected.trim(), MEMORY_REJECTED_MAX_CHARS);
      }
      const anchors = cleanStringList(rawPatch.anchors, MEMORY_ANCHOR_MAX_COUNT);
      if (anchors) patch.anchors = anchors;
      const keywords = cleanStringList(rawPatch.keywords, MEMORY_KEYWORD_MAX_COUNT);
      if (keywords) patch.keywords = keywords;
      if (Object.keys(patch).length === 0) continue;
      touched.add(id);
      validated.push({ type: "update", id, patch, reason });
      continue;
    }

    if (type === "supersede") {
      const rawOldIds = Array.isArray(item.oldIds)
        ? item.oldIds.map((v) => String(v ?? "").trim()).filter(Boolean)
        : (typeof item.oldId === "string" && item.oldId.trim() ? [item.oldId.trim()] : []);
      const oldIds = [...new Set(rawOldIds)].filter((id) => byId.has(id) && !touched.has(id));
      if (oldIds.length === 0 || !item.entry || typeof item.entry !== "object") continue;
      const rawEntry = item.entry as Record<string, unknown>;
      const fallbackFirst = byId.get(oldIds[0]!)!;
      const rawKind = String(rawEntry.kind ?? fallbackFirst.kind).trim().toLowerCase() as MemoryKind;
      const kind = MEMORY_KINDS.includes(rawKind) ? rawKind : fallbackFirst.kind;
      const title = truncateChars(String(rawEntry.title ?? "").trim(), MEMORY_TITLE_MAX_CHARS);
      const body = truncateChars(String(rawEntry.body ?? "").trim(), MEMORY_BODY_MAX_CHARS);
      const evidence = truncateChars(String(rawEntry.evidence ?? fallbackFirst.evidence).trim() || fallbackFirst.evidence, MEMORY_EVIDENCE_MAX_CHARS);
      if (!title || !body) continue;
      const rejected = typeof rawEntry.rejected === "string" && rawEntry.rejected.trim()
        ? truncateChars(rawEntry.rejected.trim(), MEMORY_REJECTED_MAX_CHARS)
        : undefined;
      const anchors = cleanStringList(rawEntry.anchors, MEMORY_ANCHOR_MAX_COUNT);
      const keywords = cleanStringList(rawEntry.keywords, MEMORY_KEYWORD_MAX_COUNT);
      const pinned = typeof rawEntry.pinned === "boolean"
        ? rawEntry.pinned
        : oldIds.some((id) => byId.get(id)?.pinned);
      for (const oldId of oldIds) touched.add(oldId);
      validated.push({
        type: "supersede",
        oldIds,
        entry: {
          kind,
          title,
          body,
          evidence,
          ...(rejected ? { rejected } : {}),
          ...(anchors ? { anchors } : {}),
          ...(keywords ? { keywords } : {}),
          pinned
        },
        reason
      });
    }
  }

  return validated;
}

function buildL2UserPayload(
  target: MemoryOrganizeLibraryTarget,
  entries: readonly MemoryEntry[],
  health: MemoryHealth,
  reasons: readonly string[]
): string {
  const flaggedSet = new Set(health.issues.map((issue) => issue.entryId).filter(Boolean));
  // 优先送入健康探针标疑条目，其余按更新时间排序补足至单批上限。
  const ordered = [...entries].sort((left, right) => {
    const lf = flaggedSet.has(left.id) ? 1 : 0;
    const rf = flaggedSet.has(right.id) ? 1 : 0;
    if (lf !== rf) return rf - lf;
    return right.updatedAt - left.updatedAt;
  }).slice(0, L2_BATCH_ENTRY_LIMIT);

  return JSON.stringify({
    library: {
      name: target.name,
      kind: target.library,
      activeCount: entries.length,
      pinnedCount: health.pinned,
      pinnedLimit: MEMORY_PINNED_MAX_PER_LIBRARY,
      indexChars: health.indexChars,
      indexBudget: health.indexBudget
    },
    triggerReasons: reasons,
    healthSignals: health.issues.slice(0, 30).map((issue) => ({
      kind: issue.kind,
      entryId: issue.entryId,
      message: issue.message
    })),
    entries: ordered.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      title: entry.title,
      body: entry.body,
      ...(entry.rejected ? { rejected: entry.rejected } : {}),
      evidence: entry.evidence,
      anchors: entry.anchors,
      keywords: entry.keywords,
      pinned: entry.pinned,
      useCount: entry.useCount,
      updatedAt: new Date(entry.updatedAt).toISOString().slice(0, 10)
    }))
  });
}

/**
 * 对单个记忆库执行完整的内置自动整理（L1 确定性维护 + 条件触发 L2 AI 语义精整）。
 */
export async function organizeMemoryLibrary(input: {
  target: MemoryOrganizeLibraryTarget;
  source: "idle" | "manual";
  llmEnabled: boolean;
  llmCaller?: MemoryOrganizeLlmCaller;
  forceLlm?: boolean;
  cooldownHours?: number;
  backupRootDir?: string;
  cursor?: PersistedLibraryOrganizeCursor;
  now?: () => number;
}): Promise<{ result: OrganizeLibraryResult; nextCursor: PersistedLibraryOrganizeCursor }> {
  const nowMs = input.now?.() ?? Date.now();
  const { target } = input;
  const initialActive = target.store.list({ status: "active" });
  const nextCursor: PersistedLibraryOrganizeCursor = {
    ...(input.cursor ?? {}),
    lastL1At: nowMs,
    lastKnownActiveCount: initialActive.length
  };

  const beforeMap = new Map<string, MemoryOrganizeEntrySnapshot>();
  const recordBefore = (entry: MemoryEntry): void => {
    if (!beforeMap.has(entry.id)) beforeMap.set(entry.id, snapshotEntry(entry));
  };

  let backupPath: string | undefined;
  let backupDone = false;
  const ensureBackupBeforeWrite = (): void => {
    if (backupDone) return;
    backupDone = true;
    if (input.backupRootDir) {
      backupPath = backupMemoryDatabase(target.store.dbPath, input.backupRootDir, target.id, nowMs);
    }
  };

  const actions: MemoryOrganizeActionSummary[] = [];
  const createdIds: string[] = [];
  let archivedCount = 0;
  let supersededCount = 0;
  let updatedCount = 0;
  let unpinnedCount = 0;
  let l1Changed = false;
  let l2Changed = false;
  let l2Attempted = false;
  let l2Error: string | undefined;
  let modelUsed: string | undefined;

  // ── L1：确定性高度重复软归档（0 Token）──
  const l1Plans = planL1DedupeActions(initialActive);
  if (l1Plans.length > 0) {
    ensureBackupBeforeWrite();
    for (const plan of l1Plans) {
      const current = target.store.get(plan.id);
      if (!current || current.status !== "active") continue;
      recordBefore(current);
      const out = target.store.forget(plan.id, { permanent: false, reason: `auto-l1-dedupe -> ${plan.keptId}` });
      if (out.found) {
        archivedCount += 1;
        l1Changed = true;
        actions.push({
          action: "archive",
          entryId: current.id,
          title: current.title,
          reason: `与「${truncateChars(plan.keptTitle, 32)}」高度重复（L1 自动去重）`
        });
      }
    }
  }

  // ── L2：评估脏信号，按需唤醒 AI 语义精整 ──
  const assessment = assessLibraryForL2(target, input.cursor, {
    nowMs,
    cooldownHours: input.cooldownHours,
    forceLlm: input.forceLlm
  });

  if (input.llmEnabled && input.llmCaller && assessment.shouldRunL2) {
    const activeForL2 = target.store.list({ status: "active" });
    if (activeForL2.length > 0) {
      l2Attempted = true;
      try {
        const response = await input.llmCaller({
          systemPrompt: MEMORY_ORGANIZE_SYSTEM_PROMPT,
          userPayload: buildL2UserPayload(target, activeForL2, assessment.health, assessment.reasons),
          timeoutMs: L2_REQUEST_TIMEOUT_MS
        });
        modelUsed = response.modelLabel;
        nextCursor.lastL2At = nowMs;

        const plannedL2 = parseAndValidateL2Actions(response.rawText, activeForL2, assessment.health);
        if (plannedL2.length > 0) {
          ensureBackupBeforeWrite();
          for (const plan of plannedL2) {
            if (plan.type === "archive") {
              const current = target.store.get(plan.id);
              if (!current || current.status !== "active") continue;
              recordBefore(current);
              const out = target.store.forget(plan.id, { permanent: false, reason: plan.reason });
              if (out.found) {
                archivedCount += 1;
                l2Changed = true;
                actions.push({ action: "archive", entryId: current.id, title: current.title, reason: plan.reason });
              }
            } else if (plan.type === "unpin") {
              const current = target.store.get(plan.id);
              if (!current || current.status !== "active" || !current.pinned) continue;
              recordBefore(current);
              const out = target.store.save({ id: current.id, pinned: false, force: true });
              if (out.saved) {
                unpinnedCount += 1;
                l2Changed = true;
                actions.push({ action: "unpin", entryId: current.id, title: current.title, reason: plan.reason });
              }
            } else if (plan.type === "update") {
              const current = target.store.get(plan.id);
              if (!current || current.status !== "active") continue;
              const noChange =
                (plan.patch.title === undefined || plan.patch.title === current.title)
                && (plan.patch.body === undefined || plan.patch.body === current.body)
                && (plan.patch.rejected === undefined || plan.patch.rejected === (current.rejected ?? ""))
                && (plan.patch.anchors === undefined || JSON.stringify(plan.patch.anchors) === JSON.stringify(current.anchors))
                && (plan.patch.keywords === undefined || JSON.stringify(plan.patch.keywords) === JSON.stringify(current.keywords));
              if (noChange) continue;
              recordBefore(current);
              try {
                const out = target.store.save({ id: current.id, ...plan.patch, force: true });
                if (out.saved) {
                  updatedCount += 1;
                  l2Changed = true;
                  actions.push({ action: "update", entryId: current.id, title: out.entry.title, reason: plan.reason });
                }
              } catch {
                /* 单条不满足门禁时跳过，不影响整批 */
              }
            } else if (plan.type === "supersede") {
              const existingOlds = plan.oldIds
                .map((id) => target.store.get(id))
                .filter((entry): entry is MemoryEntry => Boolean(entry && entry.status === "active"));
              if (existingOlds.length === 0) continue;
              for (const oldEntry of existingOlds) recordBefore(oldEntry);
              const primaryOld = existingOlds[0]!;
              const savePayload = {
                kind: plan.entry.kind,
                title: plan.entry.title,
                body: plan.entry.body,
                evidence: plan.entry.evidence,
                ...(plan.entry.rejected ? { rejected: plan.entry.rejected } : {}),
                ...(plan.entry.anchors ? { anchors: plan.entry.anchors } : {}),
                ...(plan.entry.keywords ? { keywords: plan.entry.keywords } : {}),
                pinned: plan.entry.pinned === true,
                supersedes: primaryOld.id,
                force: true
              };
              let savedOutcome: ReturnType<MemoryStore["save"]> | undefined;
              try {
                savedOutcome = target.store.save(savePayload);
              } catch {
                if (savePayload.pinned) {
                  try {
                    savedOutcome = target.store.save({ ...savePayload, pinned: false });
                  } catch {
                    savedOutcome = undefined;
                  }
                }
              }
              if (savedOutcome && savedOutcome.saved) {
                createdIds.push(savedOutcome.entry.id);
                supersededCount += 1;
                l2Changed = true;
                actions.push({
                  action: "supersede",
                  entryId: primaryOld.id,
                  title: primaryOld.title,
                  replacementId: savedOutcome.entry.id,
                  replacementTitle: savedOutcome.entry.title,
                  reason: plan.reason
                });
                for (const extraOld of existingOlds.slice(1)) {
                  const extraOut = target.store.forget(extraOld.id, {
                    permanent: false,
                    reason: `已合并取代为 ${savedOutcome.entry.id}：${plan.reason}`
                  });
                  if (extraOut.found) {
                    archivedCount += 1;
                    actions.push({
                      action: "archive",
                      entryId: extraOld.id,
                      title: extraOld.title,
                      replacementId: savedOutcome.entry.id,
                      replacementTitle: savedOutcome.entry.title,
                      reason: `已合并入「${truncateChars(savedOutcome.entry.title, 32)}」`
                    });
                  }
                }
              }
            }
          }
        }
      } catch (error) {
        l2Error = error instanceof Error ? error.message : String(error);
      }
    }
  }

  const finalEntries = target.store.list();
  const finalActiveCount = finalEntries.filter((e) => e.status === "active").length;
  nextCursor.lastKnownActiveCount = finalActiveCount;
  const finalSnapshot = target.store.snapshotDetailed(target.indexBudget);
  const healthAfter = analyzeMemoryHealth(finalEntries, {
    indexChars: finalSnapshot.characters,
    indexBudget: target.indexBudget,
    now: nowMs,
    ...(target.anchorExists ? { anchorExists: target.anchorExists } : {})
  });

  const changed = actions.length > 0;
  const tier: OrganizeLibraryResult["tier"] = l1Changed && l2Changed
    ? "l1+l2"
    : l2Changed
      ? "l2"
      : l1Changed
        ? "l1"
        : "none";

  let batch: PersistedMemoryOrganizeBatch | undefined;
  if (changed && tier !== "none") {
    batch = {
      id: `org_${nowMs.toString(36)}_${randomBytes(3).toString("hex")}`,
      at: nowMs,
      source: input.source,
      tier,
      libraryId: target.id,
      libraryName: target.name,
      library: target.library,
      ...(target.agentId ? { agentId: target.agentId } : {}),
      ...(target.workspace ? { workspace: target.workspace } : {}),
      ...(target.groupId ? { groupId: target.groupId } : {}),
      scanned: initialActive.length,
      archivedCount,
      supersededCount,
      updatedCount,
      unpinnedCount,
      ...(modelUsed ? { model: modelUsed } : {}),
      ...(backupPath ? { backupPath } : {}),
      actions,
      beforeEntries: [...beforeMap.values()],
      createdIds
    };
  }

  return {
    result: {
      libraryId: target.id,
      libraryName: target.name,
      scanned: initialActive.length,
      tier,
      changed,
      l2Attempted,
      ...(l2Error ? { l2Error } : {}),
      ...(batch ? { batch } : {}),
      healthAfter
    },
    nextCursor
  };
}

/**
 * 一键无损撤销某次整理批次：
 * - 将本次 supersede 新建条目软归档；
 * - 将本次被归档/取代/修改/取消置顶的每条旧记忆精确还原至变更前快照。
 */
export function undoMemoryOrganizeBatch(
  state: PersistedMemoryOrganizeState,
  batchId: string,
  resolveStore: (batch: PersistedMemoryOrganizeBatch) => MemoryStore | undefined,
  nowMs = Date.now()
): UndoOrganizeBatchResult {
  const batch = state.batches.find((item) => item.id === batchId);
  if (!batch) {
    return { ok: false, restoredCount: 0, removedCreatedCount: 0, error: "未找到对应的记忆整理批次记录" };
  }
  if (batch.undoneAt) {
    return { ok: false, restoredCount: 0, removedCreatedCount: 0, libraryName: batch.libraryName, error: "该整理批次已经撤销过了" };
  }
  const store = resolveStore(batch);
  if (!store) {
    return { ok: false, restoredCount: 0, removedCreatedCount: 0, libraryName: batch.libraryName, error: `无法打开记忆库「${batch.libraryName}」` };
  }

  let removedCreatedCount = 0;
  for (const createdId of batch.createdIds) {
    const existing = store.get(createdId);
    if (!existing || existing.status !== "active") continue;
    const out = store.forget(createdId, { permanent: false, reason: `undo-organize:${batch.id}` });
    if (out.found) removedCreatedCount += 1;
  }

  let restoredCount = 0;
  for (const before of batch.beforeEntries) {
    const existing = store.get(before.id);
    if (!existing) continue;
    const payload = {
      id: before.id,
      kind: before.kind,
      title: before.title,
      body: before.body,
      evidence: before.evidence,
      rejected: before.rejected ?? "",
      anchors: before.anchors,
      keywords: before.keywords,
      pinned: before.pinned,
      status: before.status,
      force: true
    };
    try {
      const out = store.save(payload);
      if (out.saved) restoredCount += 1;
    } catch {
      // 置顶上限冲突时先恢复正文与 active 状态，确保不丢记忆。
      if (before.pinned) {
        try {
          const retry = store.save({ ...payload, pinned: false });
          if (retry.saved) restoredCount += 1;
        } catch {
          /* ignore single entry failure */
        }
      }
    }
  }

  batch.undoneAt = nowMs;
  return {
    ok: true,
    restoredCount,
    removedCreatedCount,
    libraryName: batch.libraryName
  };
}
