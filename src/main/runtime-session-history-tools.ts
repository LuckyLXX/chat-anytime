// 历史对话检索工具簇：2 个只读极简工具（history_search / history_read）。
// 直接复用 SessionTextIndex（仅含 user + assistant 纯文本，天然隔离图片 base64 与巨型 toolResult），
// 严守上下文防洪（硬截断）与两级权限边界：
// - 普通助手：本助手跨区历史 + 当前/指定工作区与整个工作区分组（支持跨组）下的工程会话，严禁触碰个人总控私聊；
// - 个人总控：全局范围，可查所有助手、所有工作区与全部分组的历史对话。

import { basename } from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { SessionSummary, WorkspaceGroup } from "../shared/protocol.js";
import { isAutomationSessionSummary, isPersonalSessionSummary } from "../shared/session-origin.js";
import {
  findGroupByQuery,
  findGroupForWorkspace,
  groupBoundaryWorkspaces,
  normalizeWorkspaceGroupPathKey
} from "../shared/workspace-groups.js";
import { sessionPathKey } from "./session-scope.js";
import { buildSnippet, normalizeSearchQuery, searchSessionText, searchTerms } from "./session-search.js";
import type { SessionTextDoc, SessionTextIndex } from "./session-text-index.js";

export const HISTORY_SEARCH_LIMIT_DEFAULT = 8;
export const HISTORY_SEARCH_LIMIT_MAX = 15;
export const HISTORY_SEARCH_TOTAL_MAX_CHARS = 3_600;
export const HISTORY_SEARCH_SNIPPET_MAX_CHARS = 180;

export const HISTORY_READ_WINDOW_DEFAULT = 6;
export const HISTORY_READ_WINDOW_MAX = 12;
export const HISTORY_READ_MSG_MAX_CHARS = 1_200;
export const HISTORY_READ_TOTAL_MAX_CHARS = 6_400;

const DISABLED_REPLY = "历史对话检索功能当前已停用（可在记忆中心重新开启）。";

export interface SessionHistoryAgentInfo {
  id: string;
  name: string;
}

export interface SessionHistoryToolContext {
  /** true = 个人总控（全局范围，可查全部助手与所有工作区/分组）。 */
  personalMode: boolean;
  /** 当前会话助手 ID。 */
  currentAgentId: string;
  /** 当前会话所属工作区路径（可为空）。 */
  currentWorkspace?: string;
  /** 延迟读取当前会话 ID（用于排除本会话自身，防自指循环）。 */
  currentSessionId: () => string | undefined;
  /** 可选：个人总控当前主线路径（供 isPersonalSessionSummary 兜底隔离）。 */
  mainSessionPath?: () => string | undefined;
  /** 实时读取全量已知会话摘要（与侧栏同源）。 */
  listSessions: () => readonly SessionSummary[];
  /** 实时读取全量工作区分组定义。 */
  listGroups: () => readonly WorkspaceGroup[];
  /** 实时读取已知助手列表（供名称解析与筛选）。 */
  listAgents: () => readonly SessionHistoryAgentInfo[];
  /** 对指定会话集合执行增量索引更新并返回共享正文索引。 */
  ensureIndexSynced: (sessions: readonly SessionSummary[]) => Promise<SessionTextIndex>;
  /** 实时能力开关（停用时无需重建会话）。 */
  enabled: () => boolean;
  /** 可选时钟注入（便于确定性单测）。 */
  now?: () => number;
}

export interface SessionHistoryFilterInput {
  workspace?: string;
  group?: string;
  agent?: string;
  days?: number;
  includeArchived?: boolean;
  includeAutomation?: boolean;
}

export interface VisibleHistoryFilterResult {
  sessions: SessionSummary[];
  error?: string;
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return clean.slice(0, maxChars);
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function workspaceLabel(workspace: string | undefined): string {
  const clean = workspace?.trim();
  if (!clean) return "无工作区";
  const normalized = clean.replace(/[\\/]+$/u, "");
  return basename(normalized) || normalized;
}

function formatDateTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "未知时间";
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function workspaceMatchesQuery(sessionWorkspace: string | undefined, query: string): boolean {
  const ws = sessionWorkspace?.trim();
  if (!ws) return false;
  const wsKey = normalizeWorkspaceGroupPathKey(ws);
  const queryKey = normalizeWorkspaceGroupPathKey(query);
  if (wsKey === queryKey) return true;
  const base = workspaceLabel(ws).toLowerCase();
  const qLower = query.trim().toLowerCase();
  return base === qLower || wsKey.includes(qLower);
}

function resolveGroupWorkspaceKeys(group: WorkspaceGroup): Set<string> {
  const keys = new Set<string>();
  if (group.homeWorkspace?.trim()) keys.add(normalizeWorkspaceGroupPathKey(group.homeWorkspace));
  for (const member of group.workspaces) {
    if (member.trim()) keys.add(normalizeWorkspaceGroupPathKey(member));
  }
  return keys;
}

function resolveAgentIdByQuery(agents: readonly SessionHistoryAgentInfo[], query: string): string | undefined {
  const clean = query.trim().toLowerCase();
  if (!clean) return undefined;
  return agents.find((agent) => agent.id.toLowerCase() === clean)?.id
    ?? agents.find((agent) => agent.name.toLowerCase() === clean)?.id
    ?? agents.find((agent) => agent.name.toLowerCase().includes(clean))?.id;
}

/**
 * 判定单条会话对当前上下文是否具备基础读权限（用于 history_read 防越权）：
 * - 个人总控：全局（排除当前会话自身）；
 * - 普通助手：严禁读取个人总控会话；可读取本助手跨区历史，以及工作区/分组内的非个人工程会话。
 */
export function isSessionAccessibleForHistory(
  session: SessionSummary,
  ctx: Pick<SessionHistoryToolContext, "personalMode" | "currentAgentId" | "currentSessionId" | "mainSessionPath">
): boolean {
  const selfId = ctx.currentSessionId()?.trim();
  if (selfId && session.id === selfId) return false;
  if (ctx.personalMode) return true;
  if (isPersonalSessionSummary(session, ctx.mainSessionPath?.())) return false;
  if (session.agentId === ctx.currentAgentId) return true;
  return Boolean(session.workspace?.trim());
}

/**
 * 按两级权限与查询条件筛选可见历史会话列表（纯函数，便于单测全覆盖）。
 */
export function filterVisibleHistorySessions(
  sessions: readonly SessionSummary[],
  ctx: Pick<SessionHistoryToolContext, "personalMode" | "currentAgentId" | "currentWorkspace" | "currentSessionId" | "mainSessionPath" | "listGroups" | "listAgents" | "now">,
  filters: SessionHistoryFilterInput = {}
): VisibleHistoryFilterResult {
  const selfId = ctx.currentSessionId()?.trim();
  const groups = ctx.listGroups();
  const agents = ctx.listAgents();
  const now = ctx.now?.() ?? Date.now();

  let groupWorkspaceKeys: Set<string> | undefined;
  if (filters.group?.trim()) {
    const matchedGroup = findGroupByQuery(groups, filters.group);
    if (!matchedGroup) {
      const available = groups.map((g) => g.name).slice(0, 8).join(" / ");
      return {
        sessions: [],
        error: available
          ? `未找到分组「${filters.group.trim()}」。可用分组：${available}`
          : `未找到分组「${filters.group.trim()}」（当前未配置工作区分组）。`
      };
    }
    groupWorkspaceKeys = resolveGroupWorkspaceKeys(matchedGroup);
  }

  let agentFilterId: string | undefined;
  if (filters.agent?.trim()) {
    agentFilterId = resolveAgentIdByQuery(agents, filters.agent);
    if (!agentFilterId) {
      const known = agents.map((a) => a.name).slice(0, 8).join(" / ");
      return {
        sessions: [],
        error: known
          ? `未找到助手「${filters.agent.trim()}」。可用助手：${known}`
          : `未找到助手「${filters.agent.trim()}」。`
      };
    }
  }

  const workspaceQuery = filters.workspace?.trim() || undefined;
  const hasExplicitScope = Boolean(workspaceQuery || groupWorkspaceKeys);
  const currentBoundaryKeys = new Set(
    groupBoundaryWorkspaces(groups, ctx.currentWorkspace).map((ws) => normalizeWorkspaceGroupPathKey(ws))
  );
  const cutoffMs = typeof filters.days === "number" && Number.isFinite(filters.days) && filters.days > 0
    ? now - Math.min(3650, filters.days) * 86_400_000
    : undefined;

  const visible: SessionSummary[] = [];
  for (const session of sessions) {
    if (selfId && session.id === selfId) continue;
    if (filters.includeAutomation !== true && isAutomationSessionSummary(session)) continue;
    if (filters.includeArchived !== true && session.archived === true) continue;
    if (cutoffMs !== undefined && session.modifiedAt < cutoffMs) continue;

    if (!ctx.personalMode) {
      // 普通助手硬隔离红线：严禁窥探个人总控主线/支线。
      if (isPersonalSessionSummary(session, ctx.mainSessionPath?.())) continue;
      if (!hasExplicitScope) {
        // 默认可见：本助手跨全部工作区 + 当前工作区/当前所属分组下全部工作区的工程会话。
        const isOwn = session.agentId === ctx.currentAgentId;
        const inCurrentBoundary = Boolean(
          session.workspace?.trim() && currentBoundaryKeys.has(normalizeWorkspaceGroupPathKey(session.workspace))
        );
        if (!isOwn && !inCurrentBoundary) continue;
      } else {
        // 显式传 workspace / group 时，不允许用无工作区条目混入他人的私聊。
        if (session.agentId !== ctx.currentAgentId && !session.workspace?.trim()) continue;
      }
    }

    if (groupWorkspaceKeys) {
      const ws = session.workspace?.trim();
      if (!ws || !groupWorkspaceKeys.has(normalizeWorkspaceGroupPathKey(ws))) continue;
    }
    if (workspaceQuery && !workspaceMatchesQuery(session.workspace, workspaceQuery)) continue;
    if (agentFilterId && session.agentId !== agentFilterId) continue;

    visible.push(session);
  }

  visible.sort((left, right) => right.modifiedAt - left.modifiedAt);
  return { sessions: visible };
}

function locateDocIndex(docs: readonly SessionTextDoc[], timestamp: number, role: "user" | "assistant"): number {
  let exact = -1;
  let nearest = -1;
  let nearestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < docs.length; i += 1) {
    const doc = docs[i]!;
    if (doc.timestamp === timestamp && doc.role === role) {
      exact = i;
      break;
    }
    const diff = Math.abs(doc.timestamp - timestamp);
    if (diff < nearestDiff) {
      nearestDiff = diff;
      nearest = i;
    }
  }
  return exact >= 0 ? exact : Math.max(0, nearest);
}

/**
 * 跨消息会话级 AND 兜底检索：当多个关键词分别出现在同一会话的问与答（或标题与正文）中，
 * 单条消息 AND 为空时自动回退到会话级匹配，定位命中词最多的那条消息。
 */
function fallbackCrossTurnSearch(
  index: SessionTextIndex,
  sessions: readonly SessionSummary[],
  query: string,
  limit: number
): ReturnType<typeof searchSessionText> {
  const terms = searchTerms(query);
  if (terms.length < 2) return [];
  const hits: ReturnType<typeof searchSessionText> = [];
  for (const session of sessions) {
    const entry = index.files[sessionPathKey(session.path)];
    if (!entry || entry.docs.length === 0) continue;
    const titleLower = normalizeSearchQuery(session.title);
    const covered = new Set<string>();
    for (const term of terms) {
      if (titleLower.includes(term)) covered.add(term);
    }
    let bestDoc: SessionTextDoc | undefined;
    let bestMatchedTerms: string[] = [];
    for (const doc of entry.docs) {
      const lower = normalizeSearchQuery(doc.text);
      const matched = terms.filter((term) => lower.includes(term));
      for (const term of matched) covered.add(term);
      if (matched.length > bestMatchedTerms.length || (matched.length === bestMatchedTerms.length && matched.length > 0 && bestDoc && doc.timestamp > bestDoc.timestamp)) {
        bestMatchedTerms = matched;
        bestDoc = doc;
      }
    }
    if (covered.size < terms.length) continue;
    const anchor = bestDoc ?? entry.docs[entry.docs.length - 1]!;
    const snippetTerms = bestMatchedTerms.length > 0 ? bestMatchedTerms : terms;
    hits.push({
      sessionId: session.id,
      path: session.path,
      title: session.title,
      workspace: session.workspace,
      agentId: session.agentId,
      ...(session.archived ? { archived: true } : {}),
      modifiedAt: session.modifiedAt,
      timestamp: anchor.timestamp,
      role: anchor.role,
      snippet: buildSnippet(anchor.text, snippetTerms),
      score: 5 + bestMatchedTerms.length * 2
    });
  }
  hits.sort((left, right) => right.score - left.score || right.modifiedAt - left.modifiedAt);
  return hits.slice(0, limit);
}

/** 构建历史对话检索工具（history_search / history_read）。 */
export function buildSessionHistoryTools(ctx: SessionHistoryToolContext): ToolDefinition[] {
  const agentNameOf = (agentId: string): string =>
    ctx.listAgents().find((agent) => agent.id === agentId)?.name ?? agentId;

  const groupTagFor = (workspace: string | undefined): string => {
    const matched = findGroupForWorkspace(ctx.listGroups(), workspace);
    return matched ? `·组:${matched.group.name}` : "";
  };

  const searchDescription = ctx.personalMode
    ? "全局检索所有助手、工作区与分组的历史对话原文（或省略 query 列出最近对话）。传 1–3 个核心短词效果最佳。"
    : "检索历史对话原文（支持本助手跨工作区、当前/指定工作区及整个分组/跨组检索；省略 query 列出最近对话）。传 1–3 个核心短词效果最佳。";

  return [
    defineTool({
      name: "history_search",
      label: "检索历史对话",
      description: searchDescription,
      promptSnippet: "history_search: 按关键词/分组/工作区/时间检索或列出历史对话（配合 history_read 读原文）",
      parameters: Type.Object({
        query: Type.Optional(Type.String({ description: "1–3 个核心短词（空格 AND 匹配）；省略则按时间倒序列出最近历史对话" })),
        workspace: Type.Optional(Type.String({ description: "可选：按工作区路径或目录名筛选（支持跨区查询）" })),
        group: Type.Optional(Type.String({ description: "可选：按工作区分组 id/名称/别名检索该分组下全部工作区（支持跨组）" })),
        ...(ctx.personalMode
          ? { agent: Type.Optional(Type.String({ description: "可选：按助手 id 或名称筛选（个人总控可查任意助手）" })) }
          : { agent: Type.Optional(Type.String({ description: "可选：在当前组/工作区范围内按助手名筛选" })) }),
        days: Type.Optional(Type.Number({ description: "可选：只查最近 N 天内的对话（如 7 或 30）" })),
        include_archived: Type.Optional(Type.Boolean({ description: "true 时包含已归档历史会话" })),
        limit: Type.Optional(Type.Number({ description: `返回条数，默认 ${HISTORY_SEARCH_LIMIT_DEFAULT}，最多 ${HISTORY_SEARCH_LIMIT_MAX}` }))
      }),
      execute: async (_id, params): Promise<{
        content: { type: "text"; text: string }[];
        details: { skipped: boolean; count: number; mode?: "list" | "search" };
      }> => {
        if (!ctx.enabled()) {
          return { content: [{ type: "text" as const, text: DISABLED_REPLY }], details: { skipped: true, count: 0 } };
        }
        const query = params?.query ? String(params.query).trim() : "";
        const limit = Math.max(1, Math.min(HISTORY_SEARCH_LIMIT_MAX, Math.round(params?.limit ?? HISTORY_SEARCH_LIMIT_DEFAULT)));
        const filtered = filterVisibleHistorySessions(ctx.listSessions(), ctx, {
          ...(params?.workspace ? { workspace: String(params.workspace) } : {}),
          ...(params?.group ? { group: String(params.group) } : {}),
          ...(params?.agent ? { agent: String(params.agent) } : {}),
          ...(typeof params?.days === "number" ? { days: params.days } : {}),
          includeArchived: params?.include_archived === true
        });
        if (filtered.error) {
          return { content: [{ type: "text" as const, text: filtered.error }], details: { skipped: false, count: 0 } };
        }
        if (filtered.sessions.length === 0) {
          return {
            content: [{ type: "text" as const, text: "当前筛选条件下没有可检索的历史对话。" }],
            details: { skipped: false, count: 0 }
          };
        }

        // 无 query：快速按时间倒序列出最近历史会话清单（免全量扫盘）。
        if (!query) {
          const picked = filtered.sessions.slice(0, limit);
          const lines: string[] = [`最近历史对话（共 ${filtered.sessions.length} 个候选，显示前 ${picked.length} 个）：`];
          let used = lines[0]!.length + 40;
          let shown = 0;
          for (const session of picked) {
            const ws = `${workspaceLabel(session.workspace)}${groupTagFor(session.workspace)}`;
            const archivedTag = session.archived ? " · 已归档" : "";
            const line = `- [${session.id}] ${truncateText(session.title || "未命名对话", 64)}（${agentNameOf(session.agentId)} · ${ws} · ${formatDateTime(session.modifiedAt)}${archivedTag}）`;
            if (used + line.length + 1 > HISTORY_SEARCH_TOTAL_MAX_CHARS && shown > 0) break;
            lines.push(line);
            used += line.length + 1;
            shown += 1;
          }
          lines.push("调用 history_read(session_id) 可读取具体对话原文。");
          return {
            content: [{ type: "text" as const, text: lines.join("\n") }],
            details: { skipped: false, count: shown, mode: "list" }
          };
        }

        const index = await ctx.ensureIndexSynced(filtered.sessions);
        let hits = searchSessionText(index, filtered.sessions, query, { limit });
        if (hits.length === 0) {
          hits = fallbackCrossTurnSearch(index, filtered.sessions, query, limit);
        }
        if (hits.length === 0) {
          return {
            content: [{
              type: "text" as const,
              text: `未在 ${filtered.sessions.length} 个可见历史会话中搜到「${query}」。建议换 1–2 个更短的核心词，或省略 query 浏览最近对话列表。`
            }],
            details: { skipped: false, count: 0, mode: "search" }
          };
        }

        const lines: string[] = [`历史对话检索「${query}」命中 ${hits.length} 条：`];
        let used = lines[0]!.length + 60;
        let shown = 0;
        for (const hit of hits) {
          const entry = index.files[sessionPathKey(hit.path)];
          const docIndex = entry ? locateDocIndex(entry.docs, hit.timestamp, hit.role) : 0;
          const ws = `${workspaceLabel(hit.workspace)}${groupTagFor(hit.workspace)}`;
          const roleLabel = hit.role === "user" ? "用户" : "助手";
          const head = `- [${hit.sessionId}] #${docIndex} ${truncateText(hit.title || "未命名对话", 56)}（${agentNameOf(hit.agentId)} · ${ws} · ${formatDateTime(hit.timestamp || hit.modifiedAt)}）`;
          const snippet = `  [${roleLabel}] ${truncateText(hit.snippet, HISTORY_SEARCH_SNIPPET_MAX_CHARS)}`;
          const cost = head.length + snippet.length + 2;
          if (used + cost > HISTORY_SEARCH_TOTAL_MAX_CHARS && shown > 0) break;
          lines.push(head, snippet);
          used += cost;
          shown += 1;
        }
        lines.push("需要完整上下文请调用 history_read(session_id, around_index=#序号)。");
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          details: { skipped: false, count: shown, mode: "search" }
        };
      }
    }),

    defineTool({
      name: "history_read",
      label: "读取历史对话片段",
      description: "按 session_id 读取历史对话中的纯文本上下文窗口（自动跳过图片与大工具日志，默认读尾部或围绕 around_index 展开）。",
      promptSnippet: "history_read: 按 session_id 读取历史会话前后几轮原文",
      parameters: Type.Object({
        session_id: Type.String({ description: "目标历史会话 ID（从 history_search 获取）" }),
        around_index: Type.Optional(Type.Number({ description: "围绕某条命中消息的 0-based 序号展开前后上下文；省略则读取会话末尾几轮" })),
        window: Type.Optional(Type.Number({ description: `返回消息条数，默认 ${HISTORY_READ_WINDOW_DEFAULT}，最多 ${HISTORY_READ_WINDOW_MAX}` }))
      }),
      execute: async (_id, params): Promise<{
        content: { type: "text"; text: string }[];
        details: { skipped: boolean; count: number; totalDocs?: number; sessionId?: string };
      }> => {
        if (!ctx.enabled()) {
          return { content: [{ type: "text" as const, text: DISABLED_REPLY }], details: { skipped: true, count: 0 } };
        }
        const sessionId = String(params?.session_id ?? "").trim();
        if (!sessionId) throw new Error("session_id 不能为空");

        const target = ctx.listSessions().find((item) => item.id === sessionId);
        if (!target) {
          throw new Error(`未找到历史会话「${sessionId}」，请先用 history_search 确认 session_id`);
        }
        if (!isSessionAccessibleForHistory(target, ctx)) {
          throw new Error(`无权读取会话「${sessionId}」（超出当前助手可见范围或为当前会话自身）`);
        }

        const index = await ctx.ensureIndexSynced([target]);
        const entry = index.files[sessionPathKey(target.path)];
        const docs = entry?.docs ?? [];
        if (docs.length === 0) {
          return {
            content: [{ type: "text" as const, text: `会话「${target.title || target.id}」暂无可读正文记录。` }],
            details: { skipped: false, count: 0, sessionId: target.id }
          };
        }

        const windowSize = Math.max(1, Math.min(HISTORY_READ_WINDOW_MAX, Math.round(params?.window ?? HISTORY_READ_WINDOW_DEFAULT)));
        let start: number;
        let end: number;
        if (typeof params?.around_index === "number" && Number.isFinite(params.around_index)) {
          const center = Math.max(0, Math.min(docs.length - 1, Math.round(params.around_index)));
          const halfBefore = Math.floor(windowSize / 2);
          start = Math.max(0, center - halfBefore);
          end = Math.min(docs.length, start + windowSize);
          start = Math.max(0, end - windowSize);
        } else {
          end = docs.length;
          start = Math.max(0, end - windowSize);
        }

        const header = [
          `【历史会话】${target.title || target.id}（${agentNameOf(target.agentId)} · ${workspaceLabel(target.workspace)}${groupTagFor(target.workspace)}）`,
          `显示消息 #${start}–#${end - 1}（共 ${docs.length} 条纯文本消息）：`
        ].join("\n");

        const blocks: string[] = [header];
        let used = header.length + 40;
        let shown = 0;
        for (let i = start; i < end; i += 1) {
          const doc = docs[i]!;
          const roleLabel = doc.role === "user" ? "用户" : "助手";
          const tsLabel = doc.timestamp > 0 ? ` · ${formatDateTime(doc.timestamp)}` : "";
          const body = truncateText(doc.text, HISTORY_READ_MSG_MAX_CHARS);
          const block = `[#${i} ${roleLabel}${tsLabel}]\n${body}`;
          if (used + block.length + 2 > HISTORY_READ_TOTAL_MAX_CHARS && shown > 0) break;
          blocks.push(block);
          used += block.length + 2;
          shown += 1;
        }
        if (start > 0 || start + shown < docs.length) {
          blocks.push(`（如需翻看更早或更晚内容，可调整 around_index；合法范围 0–${docs.length - 1}）`);
        }
        return {
          content: [{ type: "text" as const, text: blocks.join("\n\n") }],
          details: { skipped: false, count: shown, totalDocs: docs.length, sessionId: target.id }
        };
      }
    })
  ];
}
