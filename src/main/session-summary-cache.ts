import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { SessionForkInfo, SessionOrigin } from "../shared/protocol.js";
import {
  AUTOMATION_SESSION_ORIGIN_CUSTOM_TYPE,
  normalizeSessionForkInfo,
  normalizeSessionOrigin,
  SESSION_FORK_CUSTOM_TYPE
} from "../shared/session-origin.js";
import { writeTextAtomic } from "./settings-store.js";

/**
 * 会话摘要缓存（2026-09-25 性能 P0）。
 *
 * 为什么必须有这个模块：`refreshSessions` 原来每轮都调 Pi 的
 * `SessionManager.listAll`，而它的 `buildSessionInfo` 对**每个**会话文件整读 +
 * 逐行 `JSON.parse`（还把全部消息文本拼成 `allMessagesText`——本项目从不消费），
 * 且**没有 mtime/size 缓存**。实测本机一个助手 179 文件 / 264 MB、单次扫描
 * 2056 ms（全 439 文件 5159 ms），而这笔钱**每轮对话都要付一次**
 * （`pi-runtime.ts` 在每条 assistant 消息与每个生命周期事件后触发 500 ms 防抖刷新），
 * 就压在流式输出与工具 RPC 的事件循环上。
 *
 * 这里的做法：
 * 1. 每目录 `readdir` + 逐文件 `stat`（几毫秒）；
 * 2. `mtimeMs + size` 缓存命中 → 复用摘要，**不读文件**（负缓存同样生效：非会话
 *    文件与空文件一次判定、永久跳过）；
 * 3. 未命中 → 先**有界读首行**（≤256 KB）廉价拒绝非会话文件（`tool-audit.jsonl`
 *    13.4 MB、`checkpoints/*.jsonl` 36 MB 都在同一批目录里）；首行确认是 Pi 会话
 *    头之后才 `SessionManager.open`（该文件本来就变了，这一次读不可避免）；
 * 4. 调用方传入 `liveSummaries`（内存中已有记录的摘要）→ 当前正在写的那个会话
 *    **零 I/O**。
 *
 * 失效口径：`mtimeMs + size`。Pi 追加写同时改二者；`pin`/`rename` 走
 * `appendSessionInfo`（文件变了）→ 正确重解析；删除 → prune。**假设**不存在
 * 「mtime 与 size 都没变但内容变了」的写法（Pi 是 append-only）；若将来出现，
 * 表现是列表标题滞后，不是数据损坏。
 *
 * 与 Pi 的字段口径**必须逐字段对齐**（`src/main/session-summary-cache.test.ts`
 * 直接与 `SessionManager.listAll` 在同一夹具目录上对拍）：`messageCount` 数
 * `type === "message"` 的所有消息；`modified` 取 message 活动时间最大值 → 回退
 * 头时间戳 → 回退 `stat.mtime`；`firstMessage` 取第一条 role 为 user 且文本非空
 * 的消息（content 兼容字符串与 parts 数组），空则 `"(no messages)"`；`name` 取
 * 最后一个 `session_info`（含显式清空）。
 */

/** 会话文件摘要 = Pi `SessionInfo` 去掉本应用从不消费的 `allMessagesText`/`parentSessionPath`。 */
export interface SessionFileSummary {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  /** 自动化后台运行的来源标记（custom entry 投影）；旧会话可能没有。 */
  origin?: SessionOrigin;
  /** 分支溯源元数据（custom entry 投影）；普通会话缺省。 */
  fork?: SessionForkInfo;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
}

/** 会话文件首行的有界读结果（session.open 的决策输入）。 */
export interface SessionHeaderLine {
  id: string;
  /** 头部 cwd；缺失/非字符串时为空串。 */
  cwd: string;
  /** 头部原始时间戳（ISO 字符串）。 */
  timestamp?: string;
  /** `Date.parse(timestamp)`；缺失/非法为 undefined。 */
  createdAt?: number;
}

/** 单文件缓存项（`mtimeMs + size` 为失效口径；`seenAt` 供磁盘索引做陈旧淘汰）。 */
export interface CachedSessionSummary {
  mtimeMs: number;
  size: number;
  /** null = 已判定为非会话文件（负缓存：不再重读首行）。 */
  summary: SessionFileSummary | null;
  /** 最近一次被扫描确认的时间（ms）；磁盘索引按它淘汰陈条目。 */
  seenAt?: number;
}

/** 摘要扫描实际解析出的 manager（同一轮的 header 与文件签名一并交出）。 */
export interface ParsedSessionManager {
  path: string;
  header: SessionHeaderLine;
  mtimeMs: number;
  size: number;
  manager: SessionEntrySource;
}

/** 注入点：fs、首行读、会话打开（测试用来计数与造夹具）。 */
export interface SessionSummaryDeps {
  readdir?: (directory: string) => Promise<string[]>;
  stat?: (path: string) => Promise<{ mtimeMs: number; size: number; mtime: Date }>;
  readHeader?: (path: string) => SessionHeaderLine | undefined;
  openSession?: (path: string) => SessionEntrySource;
  /** 已在内存的会话摘要（按路径覆盖磁盘结果，零 I/O）。 */
  liveSummaries?: readonly SessionFileSummary[];
  /** 缓存实例（缺省用模块级共享缓存；测试传自己的 Map 以隔离）。 */
  cache?: Map<string, CachedSessionSummary>;
  /** 时钟（测试注入以便断言 seenAt）。 */
  now?: () => number;
  /**
   * 摘要扫描真的读了正文（内存摘要未被 live 覆盖、mtime/size 未命中）时，
   * 把刚解析出的 manager 连同 header 与文件签名交出去——调用方据此做
   * 「扫描产生的 manager 复用」准入（见 session-manager-cache.ts）。
   * 磁盘索引命中时不会触发（那是本函数存在的意义：不多读一次正文）。
   */
  onManagerParsed?: (input: ParsedSessionManager) => void;
}

export interface SessionEntrySource {
  getEntries(): readonly SessionEntry[];
  getSessionId(): string;
}

const HEADER_SCAN_BYTES = 256 * 1024;

const sharedCache = new Map<string, CachedSessionSummary>();

function cacheKey(path: string): string {
  return resolve(path).toLowerCase();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * 有界读会话文件首行（≤256 KB）判身份。
 *
 * - 空行 / 坏 JSON 行跳过，与 Pi `buildSessionInfo` 的行循环同口径；
 * - 第一条可解析的行必须是 `type === "session"` 且 `id` 是字符串，否则不是会话文件；
 * - 窗口内没有换行且已读满窗口 → 放弃（真会话的头部只有几百字节；放弃的后果只是
 *   这个文件不进侧边栏，而 Pi 的 `SessionManager.open` 遇到它会直接抛错，
 *   绝不能靠它兜底）；
 * - 文件小于窗口且没有换行时，整个内容就是第一行（用不用最后一个换行符都算完整行）。
 */
export function readSessionHeaderLine(path: string): SessionHeaderLine | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.allocUnsafe(HEADER_SCAN_BYTES);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    if (bytesRead === 0) return undefined;
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    const lines = text.split("\n");
    // 读满窗口时最后一段可能是被截断的半行——丢掉，只认完整行。
    if (bytesRead >= HEADER_SCAN_BYTES) lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isPlainRecord(parsed) || parsed.type !== "session" || typeof parsed.id !== "string") return undefined;
      const cwd = typeof parsed.cwd === "string" ? parsed.cwd : "";
      const timestamp = typeof parsed.timestamp === "string" ? parsed.timestamp : undefined;
      const createdAt = timestamp !== undefined ? Date.parse(timestamp) : undefined;
      return { id: parsed.id, cwd, timestamp, ...(createdAt !== undefined && !Number.isNaN(createdAt) ? { createdAt } : {}) };
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** 消息活动时间：优先 message.timestamp（数字），否则回退条目时间戳（与 Pi 同口径）。 */
function messageActivityTime(entry: SessionEntry, message: Record<string, unknown>): number | undefined {
  if (typeof message.timestamp === "number") return message.timestamp;
  const parsed = Date.parse(String(entry.timestamp));
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Pi `extractTextContent`：字符串原样，parts 数组只拼 text 块（用空格连接）。 */
function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => (isPlainRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    .join(" ");
}

/**
 * 从 entries 算 `messageCount` / `firstMessage` / `modified` / `name`（与 Pi
 * `buildSessionInfo` 的同名字段逐字段对齐）。
 */
export function summarizeEntries(
  entries: readonly SessionEntry[],
  header: { timestamp?: unknown } | undefined,
  stats?: { mtime?: Date }
): Omit<SessionFileSummary, "path" | "id" | "cwd"> {
  let name: string | undefined;
  let origin: SessionOrigin | undefined;
  let fork: SessionForkInfo | undefined;
  let messageCount = 0;
  let lastActivity: number | undefined;
  let firstMessage = "";
  for (const entry of entries) {
    if (entry.type === "session_info") {
      // 最新一条赢（显式的空名字=清空标题，同样生效）。
      const trimmed = typeof entry.name === "string" ? entry.name.trim() : "";
      name = trimmed || undefined;
      continue;
    }
    if (entry.type === "custom" && entry.customType === AUTOMATION_SESSION_ORIGIN_CUSTOM_TYPE) {
      // 恶意/损坏的 data 不能让整条摘要失败：能解析就覆盖，不能解析就沿用上一条。
      const parsed = normalizeSessionOrigin(entry.data);
      if (parsed) origin = parsed;
      continue;
    }
    if (entry.type === "custom" && entry.customType === SESSION_FORK_CUSTOM_TYPE) {
      const parsed = normalizeSessionForkInfo(entry.data);
      if (parsed) fork = parsed;
      continue;
    }
    if (entry.type !== "message") continue;
    messageCount++;
    const message = entry.message as unknown as Record<string, unknown>;
    if (typeof message.role !== "string" || !("content" in message)) continue;
    if (message.role !== "user" && message.role !== "assistant") continue;
    const activity = messageActivityTime(entry, message);
    if (typeof activity === "number") lastActivity = Math.max(lastActivity ?? 0, activity);
    const text = extractText(message.content);
    if (!text) continue;
    if (!firstMessage && message.role === "user") firstMessage = text.length > 4_000 ? text.slice(0, 4_000) : text;
  }
  const headerTime = typeof header?.timestamp === "string" ? Date.parse(header.timestamp) : Number.NaN;
  const fallback = stats?.mtime ?? new Date(0);
  const modified = typeof lastActivity === "number" && lastActivity > 0
    ? new Date(lastActivity)
    : !Number.isNaN(headerTime)
      ? new Date(headerTime)
      : fallback;
  return {
    ...(name !== undefined ? { name } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(fork !== undefined ? { fork } : {}),
    // 与 Pi 的 `new Date(header.timestamp)` 同口径：头部时间戳缺失/非法 → Invalid Date。
    created: new Date(headerTime),
    modified,
    messageCount,
    firstMessage: firstMessage || "(no messages)"
  };
}

/**
 * 内存中已有会话的摘要（调用方从 live record 的 `sessionManager.getEntries()`
 * 直接算，**零 I/O**）。`fallbackTime` 用于极端情况（文件已落盘但没有任何消息
 * 活动）——传 record 的激活时间即可。
 */
export function summarizeLiveSession(input: {
  path: string;
  id: string;
  cwd: string;
  entries: readonly SessionEntry[];
  fallbackTime?: number;
}): SessionFileSummary {
  return {
    path: input.path,
    id: input.id,
    cwd: input.cwd,
    ...summarizeEntries(input.entries, undefined, { mtime: input.fallbackTime !== undefined ? new Date(input.fallbackTime) : new Date(0) })
  };
}

function readSummary(
  path: string,
  info: { mtimeMs: number; size: number; mtime: Date },
  deps: Required<Pick<SessionSummaryDeps, "readHeader" | "openSession">> & Pick<SessionSummaryDeps, "onManagerParsed">
): SessionFileSummary | null {
  const header = deps.readHeader(path);
  if (!header) return null;
  const manager = deps.openSession(path);
  const entries = manager.getEntries();
  // 摘要先算完再交 manager 出去：准入失败也不影响本轮列表结果。
  const summary: SessionFileSummary = {
    path,
    id: manager.getSessionId(),
    // cwd 取头部原值（与 Pi `buildSessionInfo` 同源）：`SessionManager.getCwd()` 会
    // 再走一次 resolvePath 归一（Windows 上把 / 换成 \），侧边栏分组是按字符串
    // 匹配的，两边口径必须一致。
    cwd: header.cwd,
    ...summarizeEntries(entries, { timestamp: header.timestamp }, { mtime: info.mtime })
  };
  try {
    deps.onManagerParsed?.({ path, header, mtimeMs: info.mtimeMs, size: info.size, manager });
  } catch {
    // 准入逻辑是纯缓存增益：它抛错不能影响列表（摘要已经算好）。
  }
  return summary;
}

/**
 * 用一份已经解析好的 entries 更新摘要缓存（普通冷开复用解析结果的入口）。
 *
 * 为什么需要：冷开必须整文件解析一次，紧接着的列表刷新若又按 mtime/size 未命中
 * 再解析一次同一个文件，等于一次切换付两遍。冷开方在拿到 manager 后调这里，
 * 刷新就能直接命中（`mtimeMs + size` 与解析时的 stat 一致时）。
 *
 * 口径与 `readSummary` 完全一致：`cwd` 保留头部原始字符串、`created` 取头部时间戳。
 * 拒绝的情况（返回 undefined，调用方无须处理）：
 * - 头部 id 与 manager 的 session id 不一致（拿错文件/文件被替换）；
 * - 签名为非法值（-1 / NaN）。
 */
export function seedSessionSummary(
  cache: Map<string, CachedSessionSummary>,
  input: {
    path: string;
    header: SessionHeaderLine;
    mtimeMs: number;
    size: number;
    mtime?: Date;
    manager: SessionEntrySource;
    seenAt?: number;
  }
): SessionFileSummary | undefined {
  if (!input.path || !input.header.id || !input.header.cwd) return undefined;
  if (!Number.isFinite(input.mtimeMs) || !Number.isFinite(input.size) || input.size <= 0) return undefined;
  if (input.manager.getSessionId() !== input.header.id) return undefined;
  const summary: SessionFileSummary = {
    path: input.path,
    id: input.header.id,
    cwd: input.header.cwd,
    ...summarizeEntries(input.manager.getEntries(), { timestamp: input.header.timestamp }, { mtime: input.mtime ?? new Date(input.mtimeMs) })
  };
  cache.set(cacheKey(input.path), {
    mtimeMs: input.mtimeMs,
    size: input.size,
    summary,
    seenAt: input.seenAt ?? Date.now()
  });
  return summary;
}

/**
 * 列出给定目录下的会话摘要。目录不存在的直接跳过（与 Pi `listAll` 同口径）。
 * 每轮结束把本轮扫过的目录里、本轮没见到的路径从缓存 prune（删除的会话不留下永久缓存）。
 *
 * prune **只限本轮扫过的目录范围**（不整表清）：`refreshSessions` 的目录集是「当前助手的
 * 会话根 + 其工作区子目录」，全局 prune 会在切助手时把另一个助手的缓存整体冲掉——
 * 而「切换助手/切换会话」正是这次优化要治的场景，来回切会反复付全量冷扫（约 1.4 s）。
 * 范围外的陈条目无害：它们只在被 readdir 枚举到时才会被读到，条目本身约 0.2 KB。
 */
export async function listSessionSummaries(directories: readonly string[], deps: SessionSummaryDeps = {}): Promise<SessionFileSummary[]> {
  const readdirImpl = deps.readdir ?? readdir;
  const statImpl = deps.stat ?? stat;
  const readHeader = deps.readHeader ?? readSessionHeaderLine;
  const openSession = deps.openSession ?? ((path: string) => SessionManager.open(path));
  const onManagerParsed = deps.onManagerParsed;
  const cache = deps.cache ?? sharedCache;
  const now = deps.now ?? Date.now;
  const liveByPath = new Map<string, SessionFileSummary>();
  for (const summary of deps.liveSummaries ?? []) liveByPath.set(cacheKey(summary.path), summary);

  const seen = new Set<string>();
  const scannedScopes = directories.map((directory) => `${resolve(directory).toLowerCase()}${sep}`);
  const summaries: SessionFileSummary[] = [];
  for (const directory of directories) {
    let names: string[];
    try {
      names = await readdirImpl(directory);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.toLowerCase().endsWith(".jsonl")) continue;
      const path = join(directory, name);
      const key = cacheKey(path);
      if (seen.has(key)) continue;
      seen.add(key);
      // live 会话（内存里就是权威）直接复用，连 stat 都不做。
      const live = liveByPath.get(key);
      if (live) {
        summaries.push(live);
        continue;
      }
      let info: { mtimeMs: number; size: number; mtime: Date };
      try {
        info = await statImpl(path);
      } catch {
        continue;
      }
      const cached = cache.get(key);
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        cached.seenAt = now();
        if (cached.summary) summaries.push(cached.summary);
        continue;
      }
      const summary = readSummary(path, info, { readHeader, openSession, ...(onManagerParsed ? { onManagerParsed } : {}) });
      cache.set(key, { mtimeMs: info.mtimeMs, size: info.size, summary, seenAt: now() });
      if (summary) summaries.push(summary);
    }
  }
  for (const key of [...cache.keys()]) {
    if (seen.has(key)) continue;
    if (scannedScopes.some((scope) => key.startsWith(scope))) cache.delete(key);
  }
  return summaries;
}

/**
 * 磁盘索引（2026-09-26 性能 P1）：把上面的内存缓存持久化，消掉「重启后首次全量重解析」。
 *
 * 为什么值得做：内存缓存只解决**同一次运行内**的重复扫描（热扫描实测 13 ms），
 * 但每次应用重启后第一轮刷新仍要把 264 MB / 179 个会话文件全读一遍（实测 1461 ms，
 * 全助手 439 文件则 5159 ms）——那是纯同步 `JSON.parse`，压在 utility 进程的
 * 事件循环上，表现为「刚启动那会儿点什么都要等一下」。有了索引之后冷启动这轮
 * 只剩 `readdir + stat`（十几毫秒）+ 一次 100 KB 级 JSON 读。
 *
 * 安全性质（与内存缓存同口径，不新增假设）：
 * - 失效仍是 `mtimeMs + size`（Pi 是 append-only；`pin`/`rename` 走
 *   `appendSessionInfo` 会改文件）；索引只是一个**更长寿的缓存**，任何
 *   「拿不准」的情况（版本不符、解析失败、字段非法、条目过期）一律**当作没有**
 *   → 退回全量扫描，绝不会因为索引而报错或返回错数据。
 * - 条目按 `seenAt` 淘汰（默认 30 天，同 checkpoint 口径）+ 总条目上限，
 *   所以删掉的工作区/助手不会在索引里留垃圾，文件也不会无限增长。
 */

/** 索引格式版本；不匹配一律丢弃（宁可全量扫一次，也不冒字段错位的风险）。 */
export const SESSION_INDEX_VERSION = 2;
/** 超过这么久没被扫描确认的条目直接丢掉。 */
export const SESSION_INDEX_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** 条目总上限（超限丢最旧）。全助手口径下按 agent 分区后再做全局兜底。 */
export const SESSION_INDEX_MAX_ENTRIES = 20_000;
/** 每个助手保留的条目上限：单个助手不能吃掉其他助手的索引预算。 */
export const SESSION_INDEX_MAX_ENTRIES_PER_AGENT = 2_000;

/** 路径里的 agent 分区键（chatanytime-sessions/<agentId>/…）；识别不了归入空分区。 */
function sessionIndexAgentKey(key: string): string {
  const parts = key.replaceAll("\\", "/").toLowerCase().split("/");
  const index = parts.lastIndexOf("chatanytime-sessions");
  return index >= 0 && parts[index + 1] ? parts[index + 1]! : "";
}

/**
 * 按 agent 分区裁剪：每助手先保留最近 N 条（避免一个庞大的助手把其他助手的
 * 全部缓存挤掉），再按全局上限兜底。返回按 seenAt 降序的条目。
 */
function selectIndexEntries<T extends { key: string; seenAt: number }>(entries: readonly T[], maxEntries: number, maxPerAgent: number): T[] {
  const byAgent = new Map<string, T[]>();
  for (const entry of entries) {
    const agent = sessionIndexAgentKey(entry.key);
    const list = byAgent.get(agent) ?? [];
    list.push(entry);
    byAgent.set(agent, list);
  }
  const kept: T[] = [];
  for (const list of byAgent.values()) {
    list.sort((left, right) => right.seenAt - left.seenAt);
    kept.push(...list.slice(0, maxPerAgent));
  }
  kept.sort((left, right) => right.seenAt - left.seenAt);
  return kept.slice(0, maxEntries);
}

interface SerializedSessionSummary {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  origin?: SessionOrigin;
  fork?: SessionForkInfo;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
}

interface SerializedSessionEntry {
  key: string;
  mtimeMs: number;
  size: number;
  seenAt: number;
  summary: SerializedSessionSummary | null;
}

function safeIsoString(date: Date): string {
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function serializeSummary(summary: SessionFileSummary): SerializedSessionSummary {
  return {
    path: summary.path,
    id: summary.id,
    cwd: summary.cwd,
    ...(summary.name === undefined ? {} : { name: summary.name }),
    ...(summary.origin === undefined ? {} : { origin: summary.origin }),
    ...(summary.fork === undefined ? {} : { fork: summary.fork }),
    created: safeIsoString(summary.created),
    modified: safeIsoString(summary.modified),
    messageCount: summary.messageCount,
    firstMessage: summary.firstMessage.length > 4_000 ? summary.firstMessage.slice(0, 4_000) : summary.firstMessage
  };
}

function reviveSummary(value: unknown): SessionFileSummary | null | undefined {
  if (value === null) return null;
  if (!isPlainRecord(value)) return undefined;
  const { path, id, cwd, name, created, modified, messageCount, firstMessage } = value;
  if (typeof path !== "string" || typeof id !== "string" || typeof cwd !== "string") return undefined;
  if (typeof created !== "string" || typeof modified !== "string") return undefined;
  if (typeof messageCount !== "number" || !Number.isFinite(messageCount)) return undefined;
  if (typeof firstMessage !== "string") return undefined;
  const createdDate = new Date(created);
  const modifiedDate = new Date(modified);
  if (Number.isNaN(createdDate.getTime()) || Number.isNaN(modifiedDate.getTime())) return undefined;
  const origin = normalizeSessionOrigin(value.origin);
  const fork = normalizeSessionForkInfo(value.fork);
  return {
    path,
    id,
    cwd,
    ...(typeof name === "string" ? { name } : {}),
    ...(origin ? { origin } : {}),
    ...(fork ? { fork } : {}),
    created: createdDate,
    modified: modifiedDate,
    messageCount,
    firstMessage
  };
}

/**
 * 读磁盘索引。**任何异常都退化为空 Map**（调用方随后走全量扫描）：
 * 索引是纯派生缓存，绝不能因为它坏了而影响会话列表。
 */
export function loadSessionIndex(
  filePath: string,
  options: { maxAgeMs?: number; maxEntries?: number; maxEntriesPerAgent?: number; now?: number } = {}
): Map<string, CachedSessionSummary> {
  const maxAgeMs = options.maxAgeMs ?? SESSION_INDEX_MAX_AGE_MS;
  const maxEntries = options.maxEntries ?? SESSION_INDEX_MAX_ENTRIES;
  const maxEntriesPerAgent = options.maxEntriesPerAgent ?? SESSION_INDEX_MAX_ENTRIES_PER_AGENT;
  const now = options.now ?? Date.now();
  const empty = new Map<string, CachedSessionSummary>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return empty;
  }
  if (!isPlainRecord(parsed) || parsed.version !== SESSION_INDEX_VERSION || !Array.isArray(parsed.entries)) return empty;
  const loaded: Array<{ key: string; entry: CachedSessionSummary }> = [];
  for (const raw of parsed.entries) {
    if (!isPlainRecord(raw)) continue;
    const key = raw.key;
    const { mtimeMs, size, seenAt } = raw;
    if (typeof key !== "string" || !key) continue;
    if (typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs)) continue;
    if (typeof size !== "number" || !Number.isFinite(size)) continue;
    if (typeof seenAt !== "number" || !Number.isFinite(seenAt)) continue;
    if (seenAt < now - maxAgeMs) continue;
    const summary = reviveSummary(raw.summary);
    if (summary === undefined) continue;
    loaded.push({ key, entry: { mtimeMs, size, summary, seenAt } });
  }
  // 按 agent 分区保留（每助手保底配额），再按全局上限兜底。
  const selected = selectIndexEntries(loaded.map(({ key, entry }) => ({ key, entry, seenAt: entry.seenAt ?? 0 })), maxEntries, maxEntriesPerAgent);
  const result = new Map<string, CachedSessionSummary>();
  for (const { key, entry } of selected) result.set(key, entry);
  return result;
}

/** 落盘磁盘索引（原子写；返回统计供日志/测试断言）。 */
export function saveSessionIndex(
  filePath: string,
  cache: Map<string, CachedSessionSummary>,
  options: { maxEntries?: number; maxEntriesPerAgent?: number; now?: number } = {}
): { entries: number; bytes: number } {
  const maxEntries = options.maxEntries ?? SESSION_INDEX_MAX_ENTRIES;
  const maxEntriesPerAgent = options.maxEntriesPerAgent ?? SESSION_INDEX_MAX_ENTRIES_PER_AGENT;
  const now = options.now ?? Date.now();
  const entries: SerializedSessionEntry[] = [];
  for (const [key, entry] of cache) {
    if (entry.summary === null && entry.seenAt === undefined) continue;
    entries.push({
      key,
      mtimeMs: entry.mtimeMs,
      size: entry.size,
      seenAt: entry.seenAt ?? now,
      summary: entry.summary ? serializeSummary(entry.summary) : null
    });
  }
  const payload = { version: SESSION_INDEX_VERSION, entries: selectIndexEntries(entries, maxEntries, maxEntriesPerAgent) };
  const text = JSON.stringify(payload);
  writeTextAtomic(filePath, text);
  return { entries: payload.entries.length, bytes: text.length };
}
