/**
 * Skill 调用次数统计与冷热健康度分析（纯逻辑模块，供 utility 进程与单测复用）。
 *
 * 架构选型：混合方案（轻量实时事件日志 + 首次自动历史会话回填）
 * 1. 实时埋点追加到 `<agentDir>/pidesktop-skill-usage.jsonl`（与 tool-audit.jsonl 同构，
 *    失败只告警绝不打断回合）；
 * 2. 首次请求且尚无 meta 标记时，自动扫描 `<agentDir>/chatanytime-sessions/` 下的历史
 *    会话 JSONL 做一次性回填（跳过 delegations/ 子代理目录避免评测刷高计数），之后全部
 *    毫秒级直读本地日志；用户也可随时手动「回溯历史会话」或「清空统计」；
 * 3. 以 `slug`（目录名）为稳定主键跨全局/内置/项目聚合，并估算每个常驻 Skill 占用的
 *    系统提示前缀字符数，直接服务「迭代、优化描述与淘汰沉睡技能」。
 */

import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import createReadline from "node:readline";
import type { ResourceScope, SkillSummary, SkillUsageDayEntry, SkillUsageEntry, SkillUsageStats, SkillUsageTrigger } from "../shared/protocol.js";
import { parseInvocationPrompt } from "./invocation-prompt.js";
import type { DiscoveredSkill } from "./skill-catalog.js";
import { localDateFromTs } from "./usage-stats.js";

/** workspaceHash 目录名（20 位 sha256 前缀）；跳过 delegations/、todos/ 等非主会话目录。 */
const WORKSPACE_DIR_PATTERN = /^[0-9a-f]{20}$/;
const SMALL_FILE_LIMIT = 256 * 1024;
/** 自动触发审查/创建 Skill 时不把被读取的目标 SKILL.md 误计为一次自动调用。 */
const META_CREATOR_SLUGS = new Set(["chatanytime-skill-creator", "skill-creator"]);
const SKILL_PATH_PATTERN = /(?:^|\/)(?:pidesktop-skills|\.pidesktop-skills|resources\/skills|\.agents\/skills)\/([^/]+)\/skill\.md$/iu;
const SKILL_READ_PROMPT_PATH_PATTERN = /首先调用 read 工具读取 Skill 文件：([^\r\n]+)/u;
const SKILL_INLINE_PATH_PATTERN = /<skill_content\s+path="([^"]+)"/u;

export interface SkillUsageEvent {
  ts: number;
  date: string;
  slug: string;
  name: string;
  scope?: ResourceScope;
  trigger: SkillUsageTrigger;
  agentId: string;
  sessionId?: string;
  backfilled?: boolean;
}

export interface SkillUsageMeta {
  backfilledAt?: number;
  scannedFiles?: number;
  imported?: number;
}

export function skillUsagePaths(agentDir: string): { eventsPath: string; metaPath: string } {
  return {
    eventsPath: join(agentDir, "pidesktop-skill-usage.jsonl"),
    metaPath: join(agentDir, "pidesktop-skill-usage.meta.json")
  };
}

export function readSkillUsageMeta(metaPath: string): SkillUsageMeta {
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      return {
        ...(typeof record.backfilledAt === "number" ? { backfilledAt: record.backfilledAt } : {}),
        ...(typeof record.scannedFiles === "number" ? { scannedFiles: record.scannedFiles } : {}),
        ...(typeof record.imported === "number" ? { imported: record.imported } : {})
      };
    }
  } catch {
    // 缺失或损坏按未回填处理
  }
  return {};
}

export function writeSkillUsageMeta(metaPath: string, meta: SkillUsageMeta): void {
  mkdirSync(dirname(metaPath), { recursive: true });
  writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
}

function normalizePathLower(target: string): string {
  return target.replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
}

/**
 * 判断一次工具读/写路径是否指向某个 Skill 的 SKILL.md：
 * 1. 先按当前已发现 Skill 的精确 `filePath` 匹配（兼容软链/外部路径）；
 * 2. 再按标准四档目录形态 `<...skills>/<slug>/SKILL.md` 提取 slug（兼容历史已移动/已删除路径）。
 */
export function resolveSkillFromFilePath(
  rawPath: string,
  workspaceDir: string | undefined,
  knownSkills: readonly Pick<DiscoveredSkill, "slug" | "name" | "filePath" | "scope">[]
): { slug: string; name: string; scope?: ResourceScope } | undefined {
  const trimmed = rawPath.trim();
  if (!trimmed) return undefined;
  const resolved = workspaceDir ? resolve(workspaceDir, trimmed) : trimmed;
  const targetLower = normalizePathLower(resolved);
  const rawLower = normalizePathLower(trimmed);

  for (const skill of knownSkills) {
    if (!skill.filePath) continue;
    const knownLower = normalizePathLower(skill.filePath);
    if (targetLower === knownLower || rawLower === knownLower) {
      return { slug: skill.slug, name: skill.name, scope: skill.scope };
    }
  }

  const matched = SKILL_PATH_PATTERN.exec(targetLower) ?? SKILL_PATH_PATTERN.exec(rawLower);
  if (!matched?.[1]) return undefined;
  const slug = matched[1];
  const bySlug = knownSkills.find((item) => item.slug.toLowerCase() === slug.toLowerCase());
  if (bySlug) return { slug: bySlug.slug, name: bySlug.name, scope: bySlug.scope };
  return { slug, name: slug };
}

/** 判定 slug 是否属于 Skill 创作/审查类元技能（这类回合内读其他 SKILL.md 不算自动触发）。 */
export function isMetaSkillCreatorSlug(slug: string): boolean {
  return META_CREATOR_SLUGS.has(slug.trim().toLowerCase());
}

/** 估算单个 Skill 注入系统提示的字符数（与 buildSkillsSystemPromptBlock 逐字节同口径）。 */
export function estimateSkillPrefixChars(skill: Pick<SkillSummary, "name" | "description" | "filePath" | "enabled" | "disableModelInvocation">): number {
  if (!skill.enabled || skill.disableModelInvocation) return 0;
  const line = `- /skill:${skill.name} — ${skill.description}${skill.filePath ? ` (file: ${skill.filePath})` : ""}\n`;
  return line.length;
}

const SKILL_USAGE_MAX_BYTES = 4 * 1024 * 1024;
const SKILL_USAGE_KEEP_LINES = 5_000;

/** 日志超过 4 MB 时保留最新 5,000 行做原子裁剪，避免长期运行后 readFileSync 拖慢事件循环。 */
function rotateSkillUsageIfOversized(eventsPath: string): void {
  try {
    const info = statSync(eventsPath);
    if (info.size <= SKILL_USAGE_MAX_BYTES) return;
    const lines = readFileSync(eventsPath, "utf8").split(/\r?\n/u).filter((line) => line.trim().length > 0);
    const kept = lines.slice(-SKILL_USAGE_KEEP_LINES);
    const tmp = `${eventsPath}.${process.pid}.tmp`;
    writeFileSync(tmp, kept.length > 0 ? `${kept.join("\n")}\n` : "", "utf8");
    renameSync(tmp, eventsPath);
  } catch {
    // 轮转失败不影响正常追加与对话
  }
}

/** 安全追加一条 Skill 调用事件（永不抛异常阻断正常对话；按体积轮转防无限增长）。 */
export function appendSkillUsageEvent(eventsPath: string, event: SkillUsageEvent): void {
  try {
    mkdirSync(dirname(eventsPath), { recursive: true });
    appendFileSync(eventsPath, `${JSON.stringify(event)}\n`, "utf8");
    rotateSkillUsageIfOversized(eventsPath);
  } catch (error) {
    console.warn(`写入 Skill 调用统计失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

export function readSkillUsageEvents(eventsPath: string): SkillUsageEvent[] {
  if (!existsSync(eventsPath)) return [];
  let raw: string;
  try {
    raw = readFileSync(eventsPath, "utf8");
  } catch {
    return [];
  }
  const events: SkillUsageEvent[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<SkillUsageEvent>;
      if (
        typeof parsed.ts === "number"
        && Number.isFinite(parsed.ts)
        && parsed.ts > 0
        && typeof parsed.slug === "string"
        && parsed.slug.trim()
        && (parsed.trigger === "manual" || parsed.trigger === "auto" || parsed.trigger === "automation")
      ) {
        events.push({
          ts: parsed.ts,
          date: typeof parsed.date === "string" && parsed.date ? parsed.date : localDateFromTs(parsed.ts),
          slug: parsed.slug.trim(),
          name: typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : parsed.slug.trim(),
          ...(parsed.scope ? { scope: parsed.scope } : {}),
          trigger: parsed.trigger,
          agentId: typeof parsed.agentId === "string" && parsed.agentId ? parsed.agentId : "default",
          ...(typeof parsed.sessionId === "string" && parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
          ...(parsed.backfilled === true ? { backfilled: true } : {})
        });
      }
    } catch {
      // 跳过损坏行，不让单行坏数据毁掉全部历史
    }
  }
  return events;
}

/** 清空调用统计日志（保留 backfilledAt 标记，避免清空后下次打开又立刻把历史自动回填回来）。 */
export function clearSkillUsageEvents(eventsPath: string, metaPath: string): void {
  rmSync(eventsPath, { force: true });
  const prev = readSkillUsageMeta(metaPath);
  writeSkillUsageMeta(metaPath, { ...prev, backfilledAt: prev.backfilledAt ?? Date.now() });
}

// ─── 历史会话 JSONL 回填解析 ───

function textFromMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string") {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.join("\n");
}

function toTimestampMs(...candidates: unknown[]): number {
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) return candidate;
    if (typeof candidate === "string" && candidate) {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

function extractToolCalls(content: unknown): Array<{ name: string; path: string }> {
  if (!Array.isArray(content)) return [];
  const calls: Array<{ name: string; path: string }> = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const part = block as { type?: unknown; name?: unknown; toolName?: unknown; arguments?: unknown; input?: unknown };
    if (part.type !== "toolCall" && part.type !== "tool_use") continue;
    const name = typeof part.name === "string" ? part.name : typeof part.toolName === "string" ? part.toolName : "";
    const args = (part.arguments ?? part.input) as { path?: unknown; file_path?: unknown } | undefined;
    const filePath = typeof args?.path === "string" ? args.path : typeof args?.file_path === "string" ? args.file_path : "";
    if (name && filePath) calls.push({ name: name.toLowerCase(), path: filePath });
  }
  return calls;
}

function resolveExplicitSkillSlug(
  displayName: string,
  rawPromptText: string,
  knownSkills: readonly Pick<DiscoveredSkill, "slug" | "name" | "filePath" | "scope">[]
): { slug: string; name: string; scope?: ResourceScope } {
  const matchedKnown = knownSkills.find((item) => item.name === displayName || item.slug === displayName);
  if (matchedKnown) return { slug: matchedKnown.slug, name: matchedKnown.name, scope: matchedKnown.scope };
  const readMatch = SKILL_READ_PROMPT_PATH_PATTERN.exec(rawPromptText) ?? SKILL_INLINE_PATH_PATTERN.exec(rawPromptText);
  if (readMatch?.[1]) {
    const resolved = resolveSkillFromFilePath(readMatch[1], undefined, knownSkills);
    if (resolved) return { ...resolved, name: displayName || resolved.name };
    const parentSlug = basename(dirname(readMatch[1].trim()));
    if (parentSlug) return { slug: parentSlug, name: displayName || parentSlug };
  }
  return { slug: displayName, name: displayName };
}

function createSkillUsageLineScanner(
  agentId: string,
  sessionId: string,
  knownSkills: readonly Pick<DiscoveredSkill, "slug" | "name" | "filePath" | "scope">[]
): { pushLine(line: string): void; finish(): SkillUsageEvent[] } {
  const events: SkillUsageEvent[] = [];
  let turnExplicit = new Set<string>();
  let turnSkipAuto = false;
  let turnEdited = new Set<string>();
  let turnPendingAuto = new Map<string, SkillUsageEvent>();

  const flushTurn = (): void => {
    if (!turnSkipAuto) {
      for (const [slug, event] of turnPendingAuto) {
        if (!turnExplicit.has(slug) && !turnEdited.has(slug)) {
          events.push(event);
        }
      }
    }
    turnExplicit = new Set<string>();
    turnSkipAuto = false;
    turnEdited = new Set<string>();
    turnPendingAuto = new Map<string, SkillUsageEvent>();
  };

  const pushLine = (line: string): void => {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const envelope = parsed as { timestamp?: unknown; message?: unknown };
    const message = (envelope.message ?? envelope) as { role?: unknown; content?: unknown; timestamp?: unknown };
    const ts = toTimestampMs(envelope.timestamp, message.timestamp);

    if (message.role === "user") {
      flushTurn();
      const text = textFromMessageContent(message.content);
      if (!text || ts <= 0) return;
      const invocation = parseInvocationPrompt(text);
      if (!invocation) return;
      const skillInvocations = invocation.invocations.filter((item) => item.kind === "skill");
      if (skillInvocations.length === 0) return;
      for (const item of skillInvocations) {
        const resolved = resolveExplicitSkillSlug(item.name, text, knownSkills);
        if (turnExplicit.has(resolved.slug)) continue;
        turnExplicit.add(resolved.slug);
        if (isMetaSkillCreatorSlug(resolved.slug)) turnSkipAuto = true;
        events.push({
          ts,
          date: localDateFromTs(ts),
          slug: resolved.slug,
          name: resolved.name,
          ...(resolved.scope ? { scope: resolved.scope } : {}),
          trigger: "manual",
          agentId,
          sessionId,
          backfilled: true
        });
      }
      return;
    }

    if (message.role === "assistant" && ts > 0) {
      const toolCalls = extractToolCalls(message.content);
      for (const call of toolCalls) {
        const resolved = resolveSkillFromFilePath(call.path, undefined, knownSkills);
        if (!resolved) continue;
        if (call.name === "write" || call.name === "edit") {
          turnEdited.add(resolved.slug);
          turnPendingAuto.delete(resolved.slug);
        } else if (call.name === "read") {
          if (!turnExplicit.has(resolved.slug) && !turnEdited.has(resolved.slug) && !turnPendingAuto.has(resolved.slug)) {
            turnPendingAuto.set(resolved.slug, {
              ts,
              date: localDateFromTs(ts),
              slug: resolved.slug,
              name: resolved.name,
              ...(resolved.scope ? { scope: resolved.scope } : {}),
              trigger: "auto",
              agentId,
              sessionId,
              backfilled: true
            });
          }
        }
      }
    }
  };

  return {
    pushLine,
    finish: () => {
      flushTurn();
      return events;
    }
  };
}

/**
 * 扫描单份会话 JSONL 内容，按回合提取历史 Skill 调用事件（自动去重 + 排除编辑/审查态误计）。
 */
export function scanSessionContentForSkillUsage(
  content: string,
  agentId: string,
  sessionId: string,
  knownSkills: readonly Pick<DiscoveredSkill, "slug" | "name" | "filePath" | "scope">[]
): SkillUsageEvent[] {
  const scanner = createSkillUsageLineScanner(agentId, sessionId, knownSkills);
  for (const line of content.split(/\r?\n/u)) {
    scanner.pushLine(line);
  }
  return scanner.finish();
}

async function scanSessionFileForSkillUsage(
  filePath: string,
  size: number,
  agentId: string,
  knownSkills: readonly Pick<DiscoveredSkill, "slug" | "name" | "filePath" | "scope">[]
): Promise<SkillUsageEvent[]> {
  const sessionId = basename(filePath).replace(/\.jsonl$/iu, "");
  try {
    if (size <= SMALL_FILE_LIMIT) {
      return scanSessionContentForSkillUsage(await readFile(filePath, "utf8"), agentId, sessionId, knownSkills);
    }
    // 大文件流式逐行消费，避免把过滤行全部攒进 chunks 再 join("\n") 造成双倍峰值内存。
    const scanner = createSkillUsageLineScanner(agentId, sessionId, knownSkills);
    const stream = createReadStream(filePath, { encoding: "utf8" });
    const reader = createReadline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of reader) {
      if (line.includes('"role":"user"') || line.includes('"role": "user"') || line.includes("SKILL.md") || line.includes("skill.md") || line.includes("pidesktop-skill-display") || line.includes("pidesktop-invoke-display")) {
        scanner.pushLine(line);
      }
    }
    return scanner.finish();
  } catch {
    return [];
  }
}

function dedupKey(event: SkillUsageEvent): string {
  // 按 (sessionId, 秒级时间戳, slug, trigger) 去重，重复点「回溯历史会话」幂等不翻倍。
  return `${event.sessionId ?? ""}|${Math.floor(event.ts / 1000)}|${event.slug.toLowerCase()}|${event.trigger}`;
}

/**
 * 扫描全部助手的历史会话 JSONL，将未收录的 Skill 调用一次性回填进事件日志（幂等去重）。
 */
export async function backfillSkillUsageFromSessions(
  sessionsRoot: string,
  eventsPath: string,
  metaPath: string,
  knownSkills: readonly Pick<DiscoveredSkill, "slug" | "name" | "filePath" | "scope">[]
): Promise<{ scannedFiles: number; imported: number }> {
  const existing = readSkillUsageEvents(eventsPath);
  const seen = new Set(existing.map(dedupKey));
  const importedEvents: SkillUsageEvent[] = [];
  let scannedFiles = 0;

  let agentDirs: Awaited<ReturnType<typeof readdir>>;
  try {
    agentDirs = await readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    agentDirs = [];
  }
  for (const agentDir of agentDirs) {
    if (!agentDir.isDirectory()) continue;
    const agentId = agentDir.name;
    let workspaceDirs: Awaited<ReturnType<typeof readdir>>;
    try {
      workspaceDirs = await readdir(join(sessionsRoot, agentId), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const wsDir of workspaceDirs) {
      if (!wsDir.isDirectory() || !WORKSPACE_DIR_PATTERN.test(wsDir.name)) continue;
      const wsPath = join(sessionsRoot, agentId, wsDir.name);
      let files: Awaited<ReturnType<typeof readdir>>;
      try {
        files = await readdir(wsPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const fullPath = join(wsPath, file.name);
        let fileStat;
        try {
          fileStat = await stat(fullPath);
        } catch {
          continue;
        }
        scannedFiles += 1;
        const found = await scanSessionFileForSkillUsage(fullPath, fileStat.size, agentId, knownSkills);
        for (const event of found) {
          const key = dedupKey(event);
          if (seen.has(key)) continue;
          seen.add(key);
          importedEvents.push(event);
        }
      }
    }
  }

  if (importedEvents.length > 0) {
    importedEvents.sort((left, right) => left.ts - right.ts);
    mkdirSync(dirname(eventsPath), { recursive: true });
    appendFileSync(eventsPath, `${importedEvents.map((item) => JSON.stringify(item)).join("\n")}\n`, "utf8");
  }

  writeSkillUsageMeta(metaPath, {
    backfilledAt: Date.now(),
    scannedFiles,
    imported: importedEvents.length
  });
  return { scannedFiles, imported: importedEvents.length };
}

// ─── 聚合计算 ───

export interface AggregateSkillUsageOptions {
  /** 时间窗口天数（0 表示全部历史）。 */
  days: number;
  agentId?: string;
  now?: number;
  backfilled: boolean;
  backfillImported?: number;
  backfillScannedFiles?: number;
}

/**
 * 将事件列表与当前已发现 Skill 目录融合聚合为前端看板所需的 SkillUsageStats。
 */
export function aggregateSkillUsage(
  events: readonly SkillUsageEvent[],
  currentSkills: readonly SkillSummary[],
  options: AggregateSkillUsageOptions
): SkillUsageStats {
  const now = options.now ?? Date.now();
  const days = options.days > 0 ? Math.floor(options.days) : 0;
  const cutoffTs = days > 0 ? now - days * 24 * 60 * 60 * 1000 : 0;
  const filterAgent = options.agentId?.trim() || undefined;

  const bySlug = new Map<string, SkillUsageEntry>();

  // 1. 先灌入当前磁盘发现的全部 Skill（保证 0 次沉睡技能完整可见）。
  for (const skill of currentSkills) {
    const slug = skill.slug?.trim() || skill.name;
    const key = slug.toLowerCase();
    bySlug.set(key, {
      slug,
      name: skill.name,
      skillId: skill.id,
      scope: skill.scope,
      source: skill.source,
      installed: true,
      enabled: skill.enabled,
      disableModelInvocation: skill.disableModelInvocation,
      prefixChars: estimateSkillPrefixChars(skill),
      total: 0,
      manual: 0,
      auto: 0,
      automation: 0,
      allTimeTotal: 0
    });
  }

  const dayBuckets = new Map<string, SkillUsageDayEntry>();
  let totalCalls = 0;
  let manualCalls = 0;
  let autoCalls = 0;
  let automationCalls = 0;
  let matchedEventCount = 0;

  // 2. 叠加事件计数（区分窗口内计数与历史累计）。
  for (const event of events) {
    if (filterAgent && event.agentId !== filterAgent) continue;
    matchedEventCount += 1;
    const key = event.slug.toLowerCase();
    let entry = bySlug.get(key);
    if (!entry) {
      entry = {
        slug: event.slug,
        name: event.name,
        ...(event.scope ? { scope: event.scope } : {}),
        installed: false,
        enabled: false,
        disableModelInvocation: false,
        prefixChars: 0,
        total: 0,
        manual: 0,
        auto: 0,
        automation: 0,
        allTimeTotal: 0
      };
      bySlug.set(key, entry);
    }

    entry.allTimeTotal += 1;
    if (entry.firstAt === undefined || event.ts < entry.firstAt) entry.firstAt = event.ts;
    if (entry.lastAt === undefined || event.ts > entry.lastAt) entry.lastAt = event.ts;

    if (cutoffTs > 0 && event.ts < cutoffTs) continue;

    entry.total += 1;
    totalCalls += 1;
    if (event.trigger === "manual") {
      entry.manual += 1;
      manualCalls += 1;
    } else if (event.trigger === "auto") {
      entry.auto += 1;
      autoCalls += 1;
    } else {
      entry.automation += 1;
      automationCalls += 1;
    }

    const dayKey = event.date || localDateFromTs(event.ts);
    let day = dayBuckets.get(dayKey);
    if (!day) {
      day = { date: dayKey, total: 0, manual: 0, auto: 0, automation: 0 };
      dayBuckets.set(dayKey, day);
    }
    day.total += 1;
    if (event.trigger === "manual") day.manual += 1;
    else if (event.trigger === "auto") day.auto += 1;
    else day.automation += 1;
  }

  const items = [...bySlug.values()].sort(
    (left, right) =>
      (right.total - left.total)
      || (right.allTimeTotal - left.allTimeTotal)
      || ((right.lastAt ?? 0) - (left.lastAt ?? 0))
      || left.name.localeCompare(right.name)
  );

  let enabledSkillCount = 0;
  let activeSkillCount = 0;
  let dormantSkillCount = 0;
  let dormantPrefixChars = 0;
  let totalPrefixChars = 0;

  for (const item of items) {
    if (!item.installed || !item.enabled) continue;
    enabledSkillCount += 1;
    totalPrefixChars += item.prefixChars;
    if (item.total > 0) {
      activeSkillCount += 1;
    } else if (!item.disableModelInvocation) {
      dormantSkillCount += 1;
      dormantPrefixChars += item.prefixChars;
    }
  }

  const byDay = [...dayBuckets.values()].sort((left, right) => left.date.localeCompare(right.date));

  return {
    days,
    ...(filterAgent ? { agentId: filterAgent } : {}),
    totalCalls,
    manualCalls,
    autoCalls,
    automationCalls,
    enabledSkillCount,
    activeSkillCount,
    dormantSkillCount,
    dormantPrefixChars,
    totalPrefixChars,
    items,
    byDay,
    eventCount: matchedEventCount,
    backfilled: options.backfilled,
    ...(options.backfillImported !== undefined ? { backfillImported: options.backfillImported } : {}),
    ...(options.backfillScannedFiles !== undefined ? { backfillScannedFiles: options.backfillScannedFiles } : {}),
    generatedAt: now
  };
}
