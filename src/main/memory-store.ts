import { existsSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  MEMORY_ANCHOR_MAX_CHARS,
  MEMORY_ANCHOR_MAX_COUNT,
  MEMORY_BODY_MAX_CHARS,
  MEMORY_DEDUPE_SIMILARITY_THRESHOLD,
  MEMORY_EVIDENCE_MAX_CHARS,
  MEMORY_KIND_LABEL,
  MEMORY_KINDS,
  MEMORY_KEYWORD_MAX_CHARS,
  MEMORY_KEYWORD_MAX_COUNT,
  MEMORY_PINNED_MAX_PER_LIBRARY,
  MEMORY_RECENCY_HALF_LIFE_DAYS,
  MEMORY_RECENCY_IMMUNE_DAYS,
  MEMORY_RECENCY_MIN,
  MEMORY_REJECTED_MAX_CHARS,
  MEMORY_SEARCH_LIMIT,
  MEMORY_SEARCH_LIMIT_MAX,
  MEMORY_SNAPSHOT_PINNED_BODY_MAX,
  MEMORY_STATUSES,
  MEMORY_TITLE_MAX_CHARS,
  type MemoryEntry,
  type MemoryKind,
  type MemoryLibrary,
  type MemoryScope,
  type MemorySnapshot,
  type MemorySnapshotEntry,
  type MemoryStatus
} from "../shared/memory.js";
import { tokenSimilarity, tokenizeMemorySimilarity } from "../shared/memory-health.js";

/**
 * SQLite-backed 原子长期记忆库（v5，基于 Node 22+/24 原生 `node:sqlite` + FTS5 + WAL）。
 *
 * 物理布局（最多 2 个单文件库，零外部原生依赖）：
 * - 项目库：`<workspace>/.pidesktop/memory.db`（跟随项目，跨助手共享，不绑定绝对路径）
 * - 助手库：`<agentDir>/pidesktop-memory/memory.db`（按 agent_id 分区，总览单连接直查）
 *
 * 写入三道门禁：
 * 1. Schema 硬门禁：强类型 kind + 必填 evidence + body ≤ 800 字（超限拒写，绝不静默截断）+ 置顶上限；
 * 2. 写前查重门禁：新增时自动跑 FTS5 + Jaccard 相似度检测，命中即拦并返回候选旧条目；
 * 3. 取代链 & 软归档：规则演进用 supersedes 原子标记旧条 superseded，遗忘默认软归档可恢复。
 */

const SNAPSHOT_FOOTER_RESERVE = 72;

export interface MemoryStoreOptions {
  dbPath: string;
  library: MemoryLibrary;
  /** 助手库时绑定助手 id；项目库与分组库留空。 */
  agentId?: string;
  /** 项目库展示用工作区路径（绝不用于可见性过滤）。 */
  workspace?: string;
  /** 分组库所属分组 id（仅 library === "group" 时填充）。 */
  groupId?: string;
  /** 分组库展示用分组名称（仅 library === "group" 时填充）。 */
  groupName?: string;
  onChanged?: () => void;
}

export interface MemorySaveInput {
  /** 传入既有 id 时执行局部更新；缺省为新增。 */
  id?: string;
  kind?: MemoryKind;
  title?: string;
  body?: string;
  rejected?: string;
  evidence?: string;
  anchors?: string[];
  keywords?: string[];
  pinned?: boolean;
  status?: MemoryStatus;
  /** 新增时显式取代的旧记忆 id（原子事务标为 superseded）。 */
  supersedes?: string;
  /** 跳过写前重复检测拦截（模型确认与候选是不同事实时使用）。 */
  force?: boolean;
  /** 内部/迁移可指定时间戳。 */
  createdAt?: number;
  updatedAt?: number;
}

export type MemorySaveOutcome =
  | { saved: true; created: boolean; entry: MemoryEntry; superseded?: MemoryEntry }
  | { saved: false; duplicates: MemoryEntry[]; reason: string };

export interface MemorySearchOptions {
  query?: string;
  kind?: MemoryKind;
  anchor?: string;
  includeArchived?: boolean;
  pinnedOnly?: boolean;
  limit?: number;
}

export interface MemorySearchHit {
  entry: MemoryEntry;
  score: number;
}

export interface MemoryForgetOutcome {
  found: boolean;
  permanent: boolean;
  entry?: MemoryEntry;
}

export interface MemoryStore {
  readonly dbPath: string;
  readonly library: MemoryLibrary;
  readonly agentId: string;
  readonly workspace?: string;
  readonly groupId?: string;
  readonly groupName?: string;
  /** 列出本库全部条目（默认含 archived/superseded，UI 与总览用）。 */
  list(options?: { status?: MemoryStatus | "all"; kind?: MemoryKind }): MemoryEntry[];
  /** 统计当前活跃记忆条数（走 SQL COUNT(*)，避免整表加载与 JSON 解析）。 */
  countActive(): number;
  /** 按 id 读取单条；touch=true 时自增 use_count 与 last_used_at。 */
  get(id: string, options?: { touch?: boolean }): MemoryEntry | undefined;
  /** 按 ids 批量读取；touch=true 时自增命中统计。 */
  getMany(ids: readonly string[], options?: { touch?: boolean }): MemoryEntry[];
  /** 写入/局部更新/取代，内置 Schema + 写前查重门禁。 */
  save(input: MemorySaveInput): MemorySaveOutcome;
  /** 软归档或物理删除。 */
  forget(id: string, options?: { permanent?: boolean; reason?: string }): MemoryForgetOutcome;
  /** FTS5 BM25 × 新近度 × 使用频次检索（空 query 时按置顶/频次/时间列出）。 */
  search(options?: MemorySearchOptions): MemorySearchHit[];
  /** 冻结索引快照（文本版，用于会话创建时拼接前缀）。 */
  snapshotMarkdown(maxChars: number): string;
  /** 冻结索引快照（结构化同源版，供记忆中心展示预算与放置状态）。 */
  snapshotDetailed(maxChars: number): MemorySnapshot;
  /** 导出可读 Markdown（单向导出视图，不作为事实源）。 */
  exportMarkdown(heading?: string): string;
  /** 关闭底层 SQLite 连接（测试清理或进程退出时调用）。 */
  close(): void;
}

interface MemoryRow {
  id: string;
  scope: string;
  agent_id: string;
  kind: string;
  title: string;
  body: string;
  rejected: string;
  evidence: string;
  anchors_json: string;
  keywords_json: string;
  pinned: number;
  status: string;
  superseded_by: string | null;
  use_count: number;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS memories (
  id            TEXT PRIMARY KEY,
  scope         TEXT NOT NULL,
  agent_id      TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  rejected      TEXT NOT NULL DEFAULT '',
  evidence      TEXT NOT NULL,
  anchors_json  TEXT NOT NULL DEFAULT '[]',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  pinned        INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',
  superseded_by TEXT,
  use_count     INTEGER NOT NULL DEFAULT 0,
  last_used_at  INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_scope_agent_status ON memories(scope, agent_id, status);
CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories(updated_at DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  id UNINDEXED,
  title_tokens,
  keywords_tokens,
  anchors_tokens,
  body_tokens,
  tokenize = 'unicode61 remove_diacritics 0'
);
`;

function openConfiguredDb(dbPath: string): DatabaseSync {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000; PRAGMA synchronous = NORMAL;");
  db.exec(SCHEMA_SQL);
  return db;
}

/** 进程内按规范化 dbPath 复用的连接池：同文件多角色助手库共享唯一 SQLite 连接，消除同进程锁竞争与句柄倍增。 */
const sharedDbPool = new Map<string, { db: DatabaseSync; refs: number }>();

function dbPoolKey(dbPath: string): string {
  return resolve(dbPath).toLowerCase();
}

function acquireSharedDb(dbPath: string): DatabaseSync {
  const key = dbPoolKey(dbPath);
  const existing = sharedDbPool.get(key);
  if (existing) {
    existing.refs += 1;
    return existing.db;
  }
  const db = openConfiguredDb(dbPath);
  sharedDbPool.set(key, { db, refs: 1 });
  return db;
}

function releaseSharedDb(dbPath: string, conn: DatabaseSync): void {
  const key = dbPoolKey(dbPath);
  const existing = sharedDbPool.get(key);
  if (existing && existing.db === conn) {
    existing.refs -= 1;
    if (existing.refs > 0) return;
    sharedDbPool.delete(key);
  }
  try {
    conn.close();
  } catch {
    // ignore close errors on shutdown
  }
}

function generateMemoryId(): string {
  return `mem_${randomBytes(4).toString("hex")}`;
}

function singleLine(value: string): string {
  return value.replace(/[\r\n]+/gu, " ").replace(/\s+/gu, " ").trim();
}

function charLength(value: string): number {
  return Array.from(value).length;
}

export function truncateChars(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  if (maxChars <= 1) return "…";
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function normalizeAnchor(raw: string): string {
  return singleLine(raw)
    .replaceAll("\\", "/")
    .replace(/^\.\/+/u, "")
    .replace(/\/+$/u, "")
    .slice(0, MEMORY_ANCHOR_MAX_CHARS);
}

function normalizeAnchors(values: readonly string[] | undefined): string[] {
  const result: string[] = [];
  for (const item of values ?? []) {
    const cleaned = normalizeAnchor(String(item));
    if (!cleaned || result.includes(cleaned)) continue;
    result.push(cleaned);
    if (result.length >= MEMORY_ANCHOR_MAX_COUNT) break;
  }
  return result;
}

function normalizeKeywords(values: readonly string[] | undefined): string[] {
  const result: string[] = [];
  for (const item of values ?? []) {
    const cleaned = truncateChars(singleLine(String(item)), MEMORY_KEYWORD_MAX_CHARS);
    if (!cleaned || result.includes(cleaned)) continue;
    result.push(cleaned);
    if (result.length >= MEMORY_KEYWORD_MAX_COUNT) break;
  }
  return result;
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/**
 * 将中英文/代码路径切成适合 FTS5 `unicode61` 的词元列表：
 * - 连续中文生成 2-gram（单字保留）；
 * - 英文/数字标识符保留整词，带斜杠/点/连字符的路径同时拆段。
 */
export function extractSearchTokens(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const tokens: string[] = [];
  for (const match of normalized.matchAll(/[a-z0-9_]+|[\u3400-\u9fff]+/gu)) {
    const run = match[0]!;
    if (/^[a-z0-9_]+$/u.test(run)) {
      tokens.push(run);
      if (run.includes("_")) {
        for (const part of run.split("_")) {
          if (part.length >= 2) tokens.push(part);
        }
      }
      continue;
    }
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }
    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.push(run.slice(index, index + 2));
    }
  }
  return tokens;
}

function toFtsField(text: string): string {
  return extractSearchTokens(text).join(" ");
}

function buildFtsQuery(tokens: readonly string[]): string {
  const unique = [...new Set(tokens)].slice(0, 24);
  if (unique.length === 0) return "";
  return unique.map((token) => `"${token.replaceAll("\"", "\"\"")}"`).join(" OR ");
}

function recencyFactor(updatedAt: number, now = Date.now()): number {
  const days = Math.max(0, (now - updatedAt) / 86_400_000);
  if (days <= MEMORY_RECENCY_IMMUNE_DAYS) return 1;
  const factor = 0.5 ** ((days - MEMORY_RECENCY_IMMUNE_DAYS) / MEMORY_RECENCY_HALF_LIFE_DAYS);
  return Math.max(MEMORY_RECENCY_MIN, factor);
}

function usageBoost(useCount: number): number {
  return 1 + Math.min(0.35, Math.log1p(Math.max(0, useCount)) * 0.12);
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

export function createMemoryStore(options: MemoryStoreOptions): MemoryStore {
  const { dbPath, library, workspace, groupId, groupName, onChanged } = options;
  const scope: MemoryScope = library === "project" ? "project" : library === "group" ? "group" : "agent";
  const agentId = library === "agent" ? (options.agentId ?? "").trim() : "";

  let db: DatabaseSync | undefined;

  function ensureOpen(createIfMissing: boolean): DatabaseSync | undefined {
    if (db) return db;
    if (!createIfMissing && !existsSync(dbPath)) return undefined;
    db = acquireSharedDb(dbPath);
    return db;
  }

  function rowToEntry(row: MemoryRow): MemoryEntry {
    return {
      id: row.id,
      scope: row.scope as MemoryScope,
      agentId: row.agent_id,
      kind: (MEMORY_KINDS.includes(row.kind as MemoryKind) ? row.kind : "fact") as MemoryKind,
      title: row.title,
      body: row.body,
      ...(row.rejected ? { rejected: row.rejected } : {}),
      evidence: row.evidence,
      anchors: parseJsonArray(row.anchors_json),
      keywords: parseJsonArray(row.keywords_json),
      pinned: row.pinned === 1,
      status: (MEMORY_STATUSES.includes(row.status as MemoryStatus) ? row.status : "active") as MemoryStatus,
      ...(row.superseded_by ? { supersededBy: row.superseded_by } : {}),
      useCount: row.use_count,
      ...(row.last_used_at !== null ? { lastUsedAt: row.last_used_at } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      library,
      ...(workspace ? { workspace } : {}),
      ...(groupId ? { groupId } : {}),
      ...(groupName ? { groupName } : {})
    };
  }

  function upsertFts(conn: DatabaseSync, entry: MemoryEntry): void {
    conn.prepare("DELETE FROM memories_fts WHERE id = ?").run(entry.id);
    conn
      .prepare(
        "INSERT INTO memories_fts(id, title_tokens, keywords_tokens, anchors_tokens, body_tokens) VALUES (?, ?, ?, ?, ?)"
      )
      .run(
        entry.id,
        toFtsField(entry.title),
        toFtsField(entry.keywords.join(" ")),
        toFtsField(entry.anchors.join(" ")),
        toFtsField([entry.body, entry.rejected ?? "", entry.evidence].filter(Boolean).join(" "))
      );
  }

  function listEntries(opts?: { status?: MemoryStatus | "all"; kind?: MemoryKind }): MemoryEntry[] {
    const conn = ensureOpen(false);
    if (!conn) return [];
    const clauses = ["scope = ?", "agent_id = ?"];
    const params: Array<string | number> = [scope, agentId];
    if (opts?.status && opts.status !== "all") {
      clauses.push("status = ?");
      params.push(opts.status);
    }
    if (opts?.kind) {
      clauses.push("kind = ?");
      params.push(opts.kind);
    }
    const rows = conn
      .prepare(
        `SELECT * FROM memories WHERE ${clauses.join(" AND ")} ORDER BY pinned DESC, CASE status WHEN 'active' THEN 0 WHEN 'superseded' THEN 1 ELSE 2 END, use_count DESC, updated_at DESC`
      )
      .all(...params) as unknown as MemoryRow[];
    return rows.map(rowToEntry);
  }

  function findById(conn: DatabaseSync, id: string): MemoryEntry | undefined {
    const row = conn
      .prepare("SELECT * FROM memories WHERE id = ? AND scope = ? AND agent_id = ?")
      .get(id.trim(), scope, agentId) as unknown as MemoryRow | undefined;
    return row ? rowToEntry(row) : undefined;
  }

  function countActiveEntries(): number {
    const conn = ensureOpen(false);
    if (!conn) return 0;
    const row = conn
      .prepare("SELECT COUNT(*) AS count FROM memories WHERE scope = ? AND agent_id = ? AND status = 'active'")
      .get(scope, agentId) as unknown as { count: number } | undefined;
    return row?.count ?? 0;
  }

  function touchEntries(conn: DatabaseSync, ids: readonly string[]): void {
    if (ids.length === 0) return;
    const now = Date.now();
    const stmt = conn.prepare("UPDATE memories SET use_count = use_count + 1, last_used_at = ? WHERE id = ? AND scope = ? AND agent_id = ?");
    if (ids.length === 1) {
      stmt.run(now, ids[0]!, scope, agentId);
      return;
    }
    conn.exec("BEGIN IMMEDIATE");
    try {
      for (const id of ids) {
        stmt.run(now, id, scope, agentId);
      }
      conn.exec("COMMIT");
    } catch (error) {
      conn.exec("ROLLBACK");
      throw error;
    }
  }

  function findDuplicateCandidates(conn: DatabaseSync, title: string, keywords: readonly string[], body: string): MemoryEntry[] {
    const totalActive = countActiveEntries();
    if (totalActive === 0) return [];

    let candidates: MemoryEntry[];
    if (totalActive <= 50) {
      candidates = listEntries({ status: "active" });
    } else {
      // 大库走 FTS5 预召回 + 标题精确命中，避免每次保存全表拉出并 JSON 解析。
      const candidateMap = new Map<string, MemoryEntry>();
      const exactRows = conn
        .prepare("SELECT * FROM memories WHERE scope = ? AND agent_id = ? AND status = 'active' AND lower(title) = lower(?)")
        .all(scope, agentId, title) as unknown as MemoryRow[];
      for (const row of exactRows) candidateMap.set(row.id, rowToEntry(row));

      const ftsQuery = buildFtsQuery(extractSearchTokens(`${title} ${keywords.join(" ")} ${body.slice(0, 240)}`));
      if (ftsQuery) {
        try {
          const ftsRows = conn
            .prepare(
              `SELECT m.* FROM memories_fts f
               JOIN memories m ON m.id = f.id
               WHERE memories_fts MATCH ? AND m.scope = ? AND m.agent_id = ? AND m.status = 'active'
               ORDER BY bm25(memories_fts, 4.0, 3.0, 2.0, 1.0)
               LIMIT 40`
            )
            .all(ftsQuery, scope, agentId) as unknown as MemoryRow[];
          for (const row of ftsRows) {
            if (!candidateMap.has(row.id)) candidateMap.set(row.id, rowToEntry(row));
          }
        } catch {
          // FTS 查询语法异常时退化为全量检查
          candidates = listEntries({ status: "active" });
          candidateMap.clear();
          for (const item of candidates) candidateMap.set(item.id, item);
        }
      } else {
        for (const item of listEntries({ status: "active" })) candidateMap.set(item.id, item);
      }
      candidates = [...candidateMap.values()];
    }
    if (candidates.length === 0) return [];

    const titleLower = title.normalize("NFKC").toLowerCase();
    const newTitleTokens = tokenizeMemorySimilarity(`${title}\n${keywords.join(" ")}`);
    const newFullTokens = tokenizeMemorySimilarity(`${title}\n${keywords.join(" ")}\n${body}`);

    const scored: Array<{ entry: MemoryEntry; score: number }> = [];
    for (const candidate of candidates) {
      const candTitleLower = candidate.title.normalize("NFKC").toLowerCase();
      if (candTitleLower === titleLower) {
        scored.push({ entry: candidate, score: 1 });
        continue;
      }
      const candTitleTokens = tokenizeMemorySimilarity(`${candidate.title}\n${candidate.keywords.join(" ")}`);
      const titleSim = tokenSimilarity(newTitleTokens, candTitleTokens);
      if (titleSim >= MEMORY_DEDUPE_SIMILARITY_THRESHOLD) {
        scored.push({ entry: candidate, score: titleSim });
        continue;
      }
      const candFullTokens = tokenizeMemorySimilarity(`${candidate.title}\n${candidate.keywords.join(" ")}\n${candidate.body}`);
      const fullSim = tokenSimilarity(newFullTokens, candFullTokens);
      if (fullSim >= MEMORY_DEDUPE_SIMILARITY_THRESHOLD + 0.1) {
        scored.push({ entry: candidate, score: fullSim });
      }
    }

    scored.sort((left, right) => right.score - left.score || right.entry.updatedAt - left.entry.updatedAt);
    return scored.slice(0, 3).map((item) => item.entry);
  }

  function validateEntryFields(fields: {
    kind: MemoryKind;
    title: string;
    body: string;
    rejected: string;
    evidence: string;
  }): void {
    if (!MEMORY_KINDS.includes(fields.kind)) {
      throw new Error(`kind 必须是 ${MEMORY_KINDS.join(" / ")} 之一`);
    }
    if (!fields.title) {
      throw new Error("title（一句话结论）不能为空");
    }
    const titleLen = charLength(fields.title);
    if (titleLen > MEMORY_TITLE_MAX_CHARS) {
      throw new Error(`title 共 ${titleLen} 字，超出 ${titleLen - MEMORY_TITLE_MAX_CHARS} 字（上限 ${MEMORY_TITLE_MAX_CHARS} 字），请压成 ≤60 字的一句话结论`);
    }
    if (!fields.body) {
      throw new Error("body（核心细节）不能为空");
    }
    const bodyLen = charLength(fields.body);
    if (bodyLen > MEMORY_BODY_MAX_CHARS) {
      throw new Error(`body 共 ${bodyLen} 字，超出 ${bodyLen - MEMORY_BODY_MAX_CHARS} 字（原子上限 ${MEMORY_BODY_MAX_CHARS} 字）；请压至 650 字内或拆成多条独立记忆`);
    }
    if (!fields.evidence) {
      throw new Error("evidence（来源依据）不能为空：请写明用户原话/日期、实测命令或报错原文，无依据不入库");
    }
    const evidenceLen = charLength(fields.evidence);
    if (evidenceLen > MEMORY_EVIDENCE_MAX_CHARS) {
      throw new Error(`evidence 共 ${evidenceLen} 字，超出 ${evidenceLen - MEMORY_EVIDENCE_MAX_CHARS} 字（上限 ${MEMORY_EVIDENCE_MAX_CHARS} 字），请压至 180 字内`);
    }
    const rejectedLen = charLength(fields.rejected);
    if (rejectedLen > MEMORY_REJECTED_MAX_CHARS) {
      throw new Error(`rejected 共 ${rejectedLen} 字，超出 ${rejectedLen - MEMORY_REJECTED_MAX_CHARS} 字（上限 ${MEMORY_REJECTED_MAX_CHARS} 字）`);
    }
  }

  function snapshotDetailed(maxChars: number): MemorySnapshot {
    const all = listEntries();
    const active = all.filter((entry) => entry.status === "active");
    const archivedCount = all.filter((entry) => entry.status === "archived").length;
    if (active.length === 0 && archivedCount === 0) {
      return { markdown: "", characters: 0, budget: maxChars, entries: [], omitted: 0, compacted: false };
    }

    const pinned = active
      .filter((entry) => entry.pinned)
      .sort((left, right) => right.updatedAt - left.updatedAt || left.title.localeCompare(right.title, "zh"));
    const regular = active
      .filter((entry) => !entry.pinned)
      .sort((left, right) => right.useCount - left.useCount || right.updatedAt - left.updatedAt || left.title.localeCompare(right.title, "zh"));

    const lines: string[] = [];
    const snapshotEntries: MemorySnapshotEntry[] = [];
    const limit = Math.max(120, maxChars - SNAPSHOT_FOOTER_RESERVE);
    // 有活跃非置顶条目时，常驻区最多占 50% 预算，避免置顶要点吃干索引空间。
    const pinnedLimit = regular.length > 0 ? Math.max(200, Math.floor(limit * 0.5)) : limit;
    let used = 0;
    let omitted = 0;
    let compacted = false;

    const pushWithin = (text: string, capLimit: number): number => {
      const cost = text.length + (lines.length > 0 ? 1 : 0);
      if (used + cost > capLimit) return 0;
      lines.push(text);
      used += cost;
      return cost;
    };
    const push = (text: string): number => pushWithin(text, limit);

    if (pinned.length > 0) {
      pushWithin("[常驻核心]", limit);
      for (const entry of pinned) {
        const tag = `[${entry.id}][${MEMORY_KIND_LABEL[entry.kind]}]`;
        const summaryBody = singleLine(entry.body);
        const titleShort = truncateChars(entry.title, 36);
        let placedChars = 0;
        let wasCompacted = false;
        for (const cap of [MEMORY_SNAPSHOT_PINNED_BODY_MAX, 36, 0]) {
          const line = cap > 0
            ? `- ${tag} ${titleShort}：${truncateChars(summaryBody, cap)}`
            : `- ${tag} ${titleShort}`;
          placedChars = pushWithin(line, cap > 0 ? pinnedLimit : limit);
          if (placedChars > 0) {
            wasCompacted = cap < MEMORY_SNAPSHOT_PINNED_BODY_MAX || titleShort !== entry.title;
            break;
          }
        }
        if (wasCompacted) compacted = true;
        if (placedChars === 0) {
          omitted += 1;
          compacted = true;
        }
        snapshotEntries.push({
          id: entry.id,
          title: entry.title,
          kind: entry.kind,
          pinned: true,
          placed: placedChars > 0,
          chars: placedChars,
          omitted: placedChars === 0
        });
      }
    }

    if (regular.length > 0) {
      push("[活跃索引]");
      for (const entry of regular) {
        const tag = `[${entry.id}][${MEMORY_KIND_LABEL[entry.kind]}]`;
        let placedChars = push(`- ${tag} ${truncateChars(entry.title, 34)}`);
        if (placedChars === 0) {
          placedChars = push(`- ${tag} ${truncateChars(entry.title, 20)}`);
          if (placedChars > 0) compacted = true;
        }
        if (placedChars === 0) {
          omitted += 1;
          compacted = true;
        }
        snapshotEntries.push({
          id: entry.id,
          title: entry.title,
          kind: entry.kind,
          pinned: false,
          placed: placedChars > 0,
          chars: placedChars,
          omitted: placedChars === 0
        });
      }
    }

    if (archivedCount > 0) {
      push(`[归档] ${archivedCount} 条（memory_search include_archived=true 可查）`);
    }

    if (omitted > 0) {
      lines.push(`（另有 ${omitted} 条活跃记忆未列出，用 memory_search 检索）`);
    }

    const markdown = lines.join("\n").trim();
    return {
      markdown,
      characters: markdown.length,
      budget: maxChars,
      entries: snapshotEntries,
      omitted,
      compacted
    };
  }

  function search(opts: MemorySearchOptions = {}): MemorySearchHit[] {
    const conn = ensureOpen(false);
    if (!conn) return [];
    const limit = Math.max(1, Math.min(MEMORY_SEARCH_LIMIT_MAX, Math.round(opts.limit ?? MEMORY_SEARCH_LIMIT)));
    const anchorNeedle = opts.anchor ? normalizeAnchor(opts.anchor).toLowerCase() : "";
    const query = (opts.query ?? "").trim();

    const matchesFilter = (entry: MemoryEntry): boolean => {
      if (!opts.includeArchived && entry.status !== "active") return false;
      if (opts.kind && entry.kind !== opts.kind) return false;
      if (opts.pinnedOnly && !entry.pinned) return false;
      if (anchorNeedle) {
        const hitAnchor = entry.anchors.some((item) => item.toLowerCase().includes(anchorNeedle));
        if (!hitAnchor) return false;
      }
      return true;
    };

    if (!query) {
      const entries = listEntries({ status: opts.includeArchived ? "all" : "active", ...(opts.kind ? { kind: opts.kind } : {}) })
        .filter(matchesFilter)
        .slice(0, limit);
      return entries.map((entry, index) => ({ entry, score: Math.max(0.1, 10 - index * 0.05) }));
    }

    const queryTokens = [...new Set(extractSearchTokens(query))];
    const ftsQuery = buildFtsQuery(queryTokens);
    if (!ftsQuery) return [];

    const queryLower = query.normalize("NFKC").toLowerCase();
    const minMatched = queryTokens.length <= 2 ? 1 : Math.max(2, Math.ceil(queryTokens.length * 0.35));

    const rows = conn
      .prepare(
        `SELECT m.*, bm25(memories_fts, 0.0, 3.5, 3.0, 2.0, 1.0) AS rank
         FROM memories_fts f
         JOIN memories m ON m.id = f.id
         WHERE memories_fts MATCH ? AND m.scope = ? AND m.agent_id = ?
         ORDER BY rank
         LIMIT ?`
      )
      .all(ftsQuery, scope, agentId, Math.max(limit * 5, 40)) as unknown as Array<MemoryRow & { rank: number }>;

    const now = Date.now();
    const hits: MemorySearchHit[] = [];
    for (const row of rows) {
      const entry = rowToEntry(row);
      if (!matchesFilter(entry)) continue;

      const haystack = [entry.title, entry.keywords.join(" "), entry.anchors.join(" "), entry.body, entry.rejected ?? "", entry.evidence]
        .join("\n")
        .normalize("NFKC")
        .toLowerCase();
      const exactPhrase = haystack.includes(queryLower);
      const matchedCount = queryTokens.filter((token) => haystack.includes(token)).length;
      if (!exactPhrase && matchedCount < minMatched) continue;

      const baseBm25 = Math.max(0.25, -Number(row.rank || 0));
      const coverage = 0.55 + 0.45 * (matchedCount / Math.max(1, queryTokens.length));
      const phraseBoost = exactPhrase ? 1.4 : 1;
      const pinBoost = entry.pinned ? 1.15 : 1;
      const statusWeight = entry.status === "active" ? 1 : 0.6;
      const score = baseBm25 * coverage * phraseBoost * pinBoost * statusWeight * recencyFactor(entry.updatedAt, now) * usageBoost(entry.useCount);
      hits.push({ entry, score });
    }

    hits.sort((left, right) => right.score - left.score || right.entry.updatedAt - left.entry.updatedAt);
    return hits.slice(0, limit);
  }

  return {
    dbPath,
    library,
    agentId,
    ...(workspace ? { workspace } : {}),
    ...(groupId ? { groupId } : {}),
    ...(groupName ? { groupName } : {}),

    list: listEntries,

    countActive: countActiveEntries,

    get(id: string, opts?: { touch?: boolean }): MemoryEntry | undefined {
      const conn = ensureOpen(false);
      if (!conn) return undefined;
      const found = findById(conn, id);
      if (!found) return undefined;
      if (opts?.touch) {
        touchEntries(conn, [found.id]);
        return findById(conn, found.id);
      }
      return found;
    },

    getMany(ids: readonly string[], opts?: { touch?: boolean }): MemoryEntry[] {
      const conn = ensureOpen(false);
      if (!conn || ids.length === 0) return [];
      const uniqueIds = [...new Set(ids.map((item) => item.trim()).filter(Boolean))];
      const results: MemoryEntry[] = [];
      const touchedIds: string[] = [];
      for (const id of uniqueIds) {
        const entry = findById(conn, id);
        if (entry) {
          results.push(entry);
          touchedIds.push(entry.id);
        }
      }
      if (opts?.touch && touchedIds.length > 0) {
        touchEntries(conn, touchedIds);
        return touchedIds.map((id) => findById(conn, id)).filter((item): item is MemoryEntry => Boolean(item));
      }
      return results;
    },

    save(input: MemorySaveInput): MemorySaveOutcome {
      const conn = ensureOpen(true)!;
      const now = Date.now();
      const targetId = input.id?.trim();

      if (targetId) {
        const existing = findById(conn, targetId);
        if (!existing) throw new Error(`未找到记忆条目「${targetId}」`);

        const nextKind = input.kind ?? existing.kind;
        const nextTitle = input.title !== undefined ? singleLine(input.title) : existing.title;
        const nextBody = input.body !== undefined ? input.body.trim() : existing.body;
        const nextRejected = input.rejected !== undefined ? singleLine(input.rejected) : (existing.rejected ?? "");
        const nextEvidence = input.evidence !== undefined ? singleLine(input.evidence) : existing.evidence;
        const nextAnchors = input.anchors !== undefined ? normalizeAnchors(input.anchors) : existing.anchors;
        const nextKeywords = input.keywords !== undefined ? normalizeKeywords(input.keywords) : existing.keywords;
        const nextStatus = input.status ?? existing.status;
        if (!MEMORY_STATUSES.includes(nextStatus)) {
          throw new Error(`status 必须是 ${MEMORY_STATUSES.join(" / ")} 之一`);
        }
        const nextPinned = nextStatus !== "active" ? false : (input.pinned !== undefined ? Boolean(input.pinned) : existing.pinned);

        validateEntryFields({
          kind: nextKind,
          title: nextTitle,
          body: nextBody,
          rejected: nextRejected,
          evidence: nextEvidence
        });

        if (nextPinned && !existing.pinned) {
          const pinnedRow = conn
            .prepare("SELECT COUNT(*) AS count FROM memories WHERE scope = ? AND agent_id = ? AND status = 'active' AND pinned = 1")
            .get(scope, agentId) as unknown as { count: number };
          if (pinnedRow.count >= MEMORY_PINNED_MAX_PER_LIBRARY) {
            throw new Error(`常驻置顶已达上限（${MEMORY_PINNED_MAX_PER_LIBRARY} 条）；请先取消一条旧置顶后再置顶本条`);
          }
        }

        const updated: MemoryEntry = {
          ...existing,
          kind: nextKind,
          title: nextTitle,
          body: nextBody,
          ...(nextRejected ? { rejected: nextRejected } : { rejected: undefined }),
          evidence: nextEvidence,
          anchors: nextAnchors,
          keywords: nextKeywords,
          pinned: nextPinned,
          status: nextStatus,
          updatedAt: input.updatedAt ?? now
        };

        conn.exec("BEGIN IMMEDIATE");
        try {
          conn
            .prepare(
              `UPDATE memories
               SET kind = ?, title = ?, body = ?, rejected = ?, evidence = ?, anchors_json = ?, keywords_json = ?, pinned = ?, status = ?, superseded_by = CASE WHEN ? = 'active' THEN NULL ELSE superseded_by END, updated_at = ?
               WHERE id = ? AND scope = ? AND agent_id = ?`
            )
            .run(
              updated.kind,
              updated.title,
              updated.body,
              nextRejected,
              updated.evidence,
              JSON.stringify(updated.anchors),
              JSON.stringify(updated.keywords),
              updated.pinned ? 1 : 0,
              updated.status,
              updated.status,
              updated.updatedAt,
              updated.id,
              scope,
              agentId
            );
          upsertFts(conn, updated);
          conn.exec("COMMIT");
        } catch (error) {
          conn.exec("ROLLBACK");
          throw error;
        }
        onChanged?.();
        return { saved: true, created: false, entry: findById(conn, updated.id)! };
      }

      // 新增条目
      const kind = input.kind ?? ("fact" as MemoryKind);
      const title = singleLine(input.title ?? "");
      const body = (input.body ?? "").trim();
      const rejected = singleLine(input.rejected ?? "");
      const evidence = singleLine(input.evidence ?? "");
      const anchors = normalizeAnchors(input.anchors);
      const keywords = normalizeKeywords(input.keywords);
      const status: MemoryStatus = input.status ?? "active";
      if (!MEMORY_STATUSES.includes(status)) {
        throw new Error(`status 必须是 ${MEMORY_STATUSES.join(" / ")} 之一`);
      }
      const pinned = status === "active" && Boolean(input.pinned);

      validateEntryFields({ kind, title, body, rejected, evidence });

      const supersedesId = input.supersedes?.trim();
      let oldEntry: MemoryEntry | undefined;
      if (supersedesId) {
        oldEntry = findById(conn, supersedesId);
        if (!oldEntry) throw new Error(`要取代的旧记忆「${supersedesId}」不存在`);
      }

      // 门禁 2：写前自动查重拦截（非取代且非强制时）
      if (!supersedesId && !input.force && status === "active") {
        const duplicates = findDuplicateCandidates(conn, title, keywords, body);
        if (duplicates.length > 0) {
          return {
            saved: false,
            duplicates,
            reason: `检测到 ${duplicates.length} 条高度相似的活跃记忆，已拦截重复新建；请传 id 更新旧条、传 supersedes 取代旧条，或确认不重复后传 force=true`
          };
        }
      }

      if (pinned) {
        const pinnedRow = conn
          .prepare("SELECT COUNT(*) AS count FROM memories WHERE scope = ? AND agent_id = ? AND status = 'active' AND pinned = 1")
          .get(scope, agentId) as unknown as { count: number };
        const releasingOldPin = oldEntry?.pinned ? 1 : 0;
        if (pinnedRow.count - releasingOldPin >= MEMORY_PINNED_MAX_PER_LIBRARY) {
          throw new Error(`常驻置顶已达上限（${MEMORY_PINNED_MAX_PER_LIBRARY} 条）；请先取消一条旧置顶后再置顶本条`);
        }
      }

      let id = generateMemoryId();
      while (findById(conn, id)) id = generateMemoryId();

      const createdAt = input.createdAt ?? now;
      const updatedAt = input.updatedAt ?? createdAt;
      const entry: MemoryEntry = {
        id,
        scope,
        agentId,
        kind,
        title,
        body,
        ...(rejected ? { rejected } : {}),
        evidence,
        anchors,
        keywords,
        pinned,
        status,
        useCount: 0,
        createdAt,
        updatedAt,
        library,
        ...(workspace ? { workspace } : {})
      };

      conn.exec("BEGIN IMMEDIATE");
      try {
        conn
          .prepare(
            `INSERT INTO memories
             (id, scope, agent_id, kind, title, body, rejected, evidence, anchors_json, keywords_json, pinned, status, superseded_by, use_count, last_used_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?, ?)`
          )
          .run(
            entry.id,
            entry.scope,
            entry.agentId,
            entry.kind,
            entry.title,
            entry.body,
            rejected,
            entry.evidence,
            JSON.stringify(entry.anchors),
            JSON.stringify(entry.keywords),
            entry.pinned ? 1 : 0,
            entry.status,
            entry.createdAt,
            entry.updatedAt
          );
        upsertFts(conn, entry);

        if (oldEntry) {
          conn
            .prepare("UPDATE memories SET status = 'superseded', superseded_by = ?, pinned = 0, updated_at = ? WHERE id = ? AND scope = ? AND agent_id = ?")
            .run(entry.id, now, oldEntry.id, scope, agentId);
        }
        conn.exec("COMMIT");
      } catch (error) {
        conn.exec("ROLLBACK");
        throw error;
      }

      onChanged?.();
      return {
        saved: true,
        created: true,
        entry: findById(conn, entry.id)!,
        ...(oldEntry ? { superseded: findById(conn, oldEntry.id) } : {})
      };
    },

    forget(id: string, opts?: { permanent?: boolean; reason?: string }): MemoryForgetOutcome {
      const conn = ensureOpen(false);
      if (!conn) return { found: false, permanent: Boolean(opts?.permanent) };
      const existing = findById(conn, id);
      if (!existing) return { found: false, permanent: Boolean(opts?.permanent) };

      conn.exec("BEGIN IMMEDIATE");
      try {
        if (opts?.permanent) {
          conn.prepare("DELETE FROM memories WHERE id = ? AND scope = ? AND agent_id = ?").run(existing.id, scope, agentId);
          conn.prepare("DELETE FROM memories_fts WHERE id = ?").run(existing.id);
        } else {
          const reasonNote = opts?.reason?.trim()
            ? truncateChars(`${existing.evidence} | 归档原因：${singleLine(opts.reason)}`, MEMORY_EVIDENCE_MAX_CHARS)
            : existing.evidence;
          conn
            .prepare("UPDATE memories SET status = 'archived', pinned = 0, evidence = ?, updated_at = ? WHERE id = ? AND scope = ? AND agent_id = ?")
            .run(reasonNote, Date.now(), existing.id, scope, agentId);
        }
        conn.exec("COMMIT");
      } catch (error) {
        conn.exec("ROLLBACK");
        throw error;
      }

      onChanged?.();
      const updated = opts?.permanent ? existing : findById(conn, existing.id);
      return { found: true, permanent: Boolean(opts?.permanent), ...(updated ? { entry: updated } : {}) };
    },

    search,

    snapshotMarkdown(maxChars: number): string {
      return snapshotDetailed(maxChars).markdown;
    },

    snapshotDetailed,

    exportMarkdown(heading?: string): string {
      const entries = listEntries();
      const title = heading || (library === "project" ? `项目记忆库${workspace ? `（${workspace}）` : ""}` : `助手记忆库（${agentId || "默认"}）`);
      if (entries.length === 0) return `# ${title}\n\n（暂无记忆条目）\n`;
      const lines: string[] = [
        `# ${title}`,
        "",
        `> 导出时间：${formatDate(Date.now())} · 共 ${entries.length} 条（单向导出视图，权威存储为 SQLite memory.db）`,
        ""
      ];
      const active = entries.filter((item) => item.status === "active");
      const inactive = entries.filter((item) => item.status !== "active");

      const emitEntry = (entry: MemoryEntry): void => {
        const pin = entry.pinned ? " 📌" : "";
        const statusMark = entry.status === "archived" ? " [已归档]" : entry.status === "superseded" ? ` [已被 ${entry.supersededBy ?? "新条目"} 取代]` : "";
        lines.push(`### [${entry.id}] [${MEMORY_KIND_LABEL[entry.kind]}] ${entry.title}${pin}${statusMark}`);
        lines.push("");
        lines.push(entry.body);
        lines.push("");
        if (entry.rejected) lines.push(`- **被否决**：${entry.rejected}`);
        lines.push(`- **依据**：${entry.evidence}`);
        if (entry.anchors.length > 0) lines.push(`- **锚点**：\`${entry.anchors.join("`, `")}\``);
        if (entry.keywords.length > 0) lines.push(`- **关键词**：${entry.keywords.join("、")}`);
        lines.push(`- **统计**：命中 ${entry.useCount} 次 · 更新于 ${formatDate(entry.updatedAt)}`);
        lines.push("");
      };

      if (active.length > 0) {
        lines.push("## 活跃记忆", "");
        for (const entry of active) emitEntry(entry);
      }
      if (inactive.length > 0) {
        lines.push("## 归档与历史取代", "");
        for (const entry of inactive) emitEntry(entry);
      }
      return `${lines.join("\n").trimEnd()}\n`;
    },

    close(): void {
      if (!db) return;
      const conn = db;
      db = undefined;
      releaseSharedDb(dbPath, conn);
    }
  };
}

/**
 * 双库融合检索：项目库与助手库各自算分后按分数全局归并排序，
 * 修复旧版「项目库凑满条数直接把助手库高分命中挤掉」的缺陷。
 */
export function searchAcrossMemoryStores(
  stores: readonly MemoryStore[],
  options: MemorySearchOptions = {}
): MemorySearchHit[] {
  const limit = Math.max(1, Math.min(MEMORY_SEARCH_LIMIT_MAX, Math.round(options.limit ?? MEMORY_SEARCH_LIMIT)));
  const combined: MemorySearchHit[] = [];
  for (const store of stores) {
    for (const hit of store.search({ ...options, limit })) {
      combined.push(hit);
    }
  }
  combined.sort((left, right) =>
    right.score - left.score
    || right.entry.updatedAt - left.entry.updatedAt
    || left.entry.title.localeCompare(right.entry.title, "zh")
  );
  return combined.slice(0, limit);
}

/** 助手记忆库统一 SQLite 文件路径：`<agentDir>/pidesktop-memory/memory.db`。 */
export function agentMemoryDbPathFor(agentDir: string): string {
  return join(agentDir, "pidesktop-memory", "memory.db");
}

/** 工作区项目记忆库 SQLite 文件路径：`<workspace>/.pidesktop/memory.db`。 */
export function workspaceMemoryDbPathFor(workspace: string): string {
  return join(resolve(workspace), ".pidesktop", "memory.db");
}

/** 列出助手记忆库中所有存在记忆条目的 agentId（用于记忆中心总览）。 */
export function listStoredMemoryAgentIds(dbPath: string): string[] {
  if (!existsSync(dbPath)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = openConfiguredDb(dbPath);
    const rows = db
      .prepare("SELECT DISTINCT agent_id FROM memories WHERE scope = 'agent' AND agent_id != '' ORDER BY agent_id")
      .all() as unknown as Array<{ agent_id: string }>;
    return rows.map((row) => row.agent_id);
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

/** 快速读取分组库前几条活跃记忆标题（供总控分组画像使用，零扫描目录）。 */
export function peekGroupMemoryTitles(dbPath: string, limit = 4): string[] {
  if (!existsSync(dbPath)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = openConfiguredDb(dbPath);
    const rows = db
      .prepare(
        "SELECT title FROM memories WHERE scope = 'group' AND status = 'active' ORDER BY pinned DESC, use_count DESC, updated_at DESC LIMIT ?"
      )
      .all(limit) as unknown as Array<{ title: string }>;
    return rows.map((row) => row.title);
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

/** 快速读取工作区项目库前几条活跃记忆标题（供 Personal 总控画像使用，零扫描目录）。 */
export function peekProjectMemoryTitles(workspace: string, limit = 4): string[] {
  const dbPath = workspaceMemoryDbPathFor(workspace);
  if (!existsSync(dbPath)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = openConfiguredDb(dbPath);
    const rows = db
      .prepare(
        "SELECT title FROM memories WHERE scope = 'project' AND status = 'active' ORDER BY pinned DESC, use_count DESC, updated_at DESC LIMIT ?"
      )
      .all(limit) as unknown as Array<{ title: string }>;
    return rows.map((row) => row.title);
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}
