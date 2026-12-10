// 长期记忆能力簇（v5 SQLite 原子记忆）：4 个极简工具 + 紧凑治理块 + 会话冻结快照。
// 严守缓存纪律：系统提示词只含静态治理块与会话创建时冻结一次的双库索引快照，
// 会话内的全部变动通过工具参数/回执出现在对话尾部，绝不破坏前缀 KV 缓存。

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  MEMORY_ANCHOR_MAX_COUNT,
  MEMORY_BODY_MAX_CHARS,
  MEMORY_EVIDENCE_MAX_CHARS,
  MEMORY_KIND_LABEL,
  MEMORY_KINDS,
  MEMORY_KEYWORD_MAX_COUNT,
  MEMORY_PINNED_MAX_PER_LIBRARY,
  MEMORY_REJECTED_MAX_CHARS,
  MEMORY_SEARCH_LIMIT,
  MEMORY_SEARCH_LIMIT_MAX,
  MEMORY_SEARCH_PREVIEW_CHARS,
  MEMORY_SEARCH_TOTAL_MAX_CHARS,
  MEMORY_TITLE_MAX_CHARS,
  type MemoryEntry,
  type MemoryKind
} from "../shared/memory.js";
import { searchAcrossMemoryStores, truncateChars, type MemoryStore } from "./memory-store.js";

/**
 * 静态记忆治理块（约 280 字，较 v4 压缩 75%）：
 * 长度/类型/来源/去重已下沉到工具 Schema 与 SQLite 门禁，提示词只需交代核心判据与用法。
 * 保留「【长期记忆」前缀以兼容 prompt-composition / context-inspection 区块识别。
 */
export function buildMemorySystemPromptBlock(): string {
  return [
    "【长期记忆（memory_* 工具）】",
    "代码与 git 是最终事实源：只记「读代码看不出来且影响未来决策」的原子事实（用户偏好、关键决策与被否决方案、实测数值/阈值、跨会话硬坑、外部平台约束、不可试错流程）；不记代码复述、文件清单、改动流水、临时进度或 AGENTS.md 已有约束。",
    "每条记忆独立原子（正文 ≤800 字，必填依据 evidence），写入时自动查重：重复请传 id 局部更新，规则变更请传 supersedes 取代旧条，不要堆叠冲突记录。",
    "项目知识默认写项目库（所有助手共享），个人偏好/跨项目纪律传 agent_scoped=true 写助手库；工具结果即权威，索引快照在会话创建时冻结。"
  ].join("\n");
}

/** 单库快照包装（兼容无项目库场景）。 */
export function buildMemorySnapshotBlock(indexMarkdown: string): string | undefined {
  const body = indexMarkdown.trim();
  if (!body) return undefined;
  return [
    "【长期记忆索引】",
    "以下为会话创建时冻结的记忆索引（常驻核心 + 活跃条目 ID）。需要细节用 memory_get(ids) 或 memory_search 检索：",
    body
  ].join("\n");
}

/** 双库冻结快照拼接（项目库 1,400 字 + 助手库 600 字 = 2,000 字总预算）。 */
export function buildDualMemorySnapshotBlock(projectMarkdown: string, agentMarkdown: string): string | undefined {
  const project = projectMarkdown.trim();
  const agent = agentMarkdown.trim();
  if (!project && !agent) return undefined;
  const lines: string[] = ["【长期记忆索引（项目库 + 助手库）】"];
  if (project) {
    lines.push("【本项目记忆（工作区共享）】", project);
  }
  if (agent) {
    lines.push("【助手记忆（个人偏好与纪律）】", agent);
  }
  lines.push("详情用 memory_get(ids) 按 ID 读取，更多条目用 memory_search 检索（支持关键词/类型/代码路径锚点）。");
  return lines.join("\n");
}

export interface MemoryToolContext {
  /** 助手库（个人偏好与协作纪律）。 */
  store: MemoryStore;
  /** 当前工作区项目库（项目知识，跨助手共享）。 */
  workspaceStore?: MemoryStore;
  /** 记忆总开关（实时判定，停用无需重建会话）。 */
  enabled: () => boolean;
}

const DISABLED_REPLY = "长期记忆功能当前已停用，本次操作未执行（可在记忆面板重新开启）。";

function libraryLabel(entry: Pick<MemoryEntry, "library">): string {
  return entry.library === "project" ? "项目库" : "助手库";
}

function formatDate(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function formatFullEntry(entry: MemoryEntry): string {
  const pin = entry.pinned ? " · 常驻" : "";
  const status = entry.status === "archived"
    ? " · 已归档"
    : entry.status === "superseded"
      ? ` · 已被 ${entry.supersededBy ?? "新条目"} 取代`
      : "";
  const lines = [
    `[${entry.id}] [${MEMORY_KIND_LABEL[entry.kind]}] ${entry.title}（${libraryLabel(entry)}${pin}${status}，命中 ${entry.useCount} 次，更新于 ${formatDate(entry.updatedAt)}）`,
    `正文：${entry.body}`
  ];
  if (entry.rejected) lines.push(`被否决：${entry.rejected}`);
  lines.push(`依据：${entry.evidence}`);
  if (entry.anchors.length > 0) lines.push(`锚点：${entry.anchors.join(", ")}`);
  if (entry.keywords.length > 0) lines.push(`关键词：${entry.keywords.join(" / ")}`);
  return lines.join("\n");
}

/** 构建 v5 精简 4 工具：memory_save / memory_search / memory_get / memory_forget。 */
export function buildMemoryTools({ store, workspaceStore, enabled }: MemoryToolContext): ToolDefinition[] {
  const disabled = () => !enabled();
  const stores = (): MemoryStore[] => (workspaceStore ? [workspaceStore, store] : [store]);

  const locateById = (id: string): { store: MemoryStore; entry: MemoryEntry } | undefined => {
    for (const candidate of stores()) {
      const entry = candidate.get(id);
      if (entry) return { store: candidate, entry };
    }
    return undefined;
  };

  return [
    defineTool({
      name: "memory_save",
      label: "保存记忆",
      description: "新增、按 id 局部更新或用 supersedes 取代一条原子长期记忆（必填来源依据，正文 ≤800 字，自动查重）。",
      promptSnippet: "memory_save: 新增/更新/取代原子长期记忆（自带查重与字数门禁）",
      parameters: Type.Object({
        id: Type.Optional(Type.String({ description: "既有记忆 ID；传入则执行局部更新（未传字段保持原值）" })),
        kind: Type.Optional(Type.String({ description: `记忆类型（新增必填）：${MEMORY_KINDS.join(" | ")}` })),
        title: Type.Optional(Type.String({ description: `一句话结论（新增必填，≤${MEMORY_TITLE_MAX_CHARS} 字）` })),
        body: Type.Optional(Type.String({ description: `核心细节/数值/边界（新增必填，≤${MEMORY_BODY_MAX_CHARS} 字）` })),
        evidence: Type.Optional(Type.String({ description: `来源依据（新增必填，≤${MEMORY_EVIDENCE_MAX_CHARS} 字：用户原话+日期 / 实测命令 / 报错原文）` })),
        rejected: Type.Optional(Type.String({ description: `被否决方案及原因（≤${MEMORY_REJECTED_MAX_CHARS} 字，推荐 decision/pitfall 填写）` })),
        anchors: Type.Optional(Type.Array(Type.String(), { description: `关联代码相对路径（≤${MEMORY_ANCHOR_MAX_COUNT} 个，如 src/main/ssh.ts）` })),
        keywords: Type.Optional(Type.Array(Type.String(), { description: `反直觉检索词/别名（≤${MEMORY_KEYWORD_MAX_COUNT} 个）` })),
        pinned: Type.Optional(Type.Boolean({ description: `是否置顶常驻会话前缀（单库上限 ${MEMORY_PINNED_MAX_PER_LIBRARY} 条）` })),
        supersedes: Type.Optional(Type.String({ description: "本条取代的旧记忆 ID（事务内自动将旧条标为 superseded）" })),
        agent_scoped: Type.Optional(Type.Boolean({ description: "true 写助手库（个人偏好/跨项目纪律）；缺省写当前工作区项目库" })),
        force: Type.Optional(Type.Boolean({ description: "确认为全新事实时传 true 跳过写前重复拦截" }))
      }),
      execute: async (_id, params): Promise<{
        content: { type: "text"; text: string }[];
        details: { skipped: boolean; saved: boolean; id?: string; library?: string; duplicateIds?: string[] };
      }> => {
        if (disabled()) {
          return { content: [{ type: "text" as const, text: DISABLED_REPLY }], details: { skipped: true, saved: false } };
        }
        const editId = params?.id ? String(params.id).trim() : undefined;
        const supersedes = params?.supersedes ? String(params.supersedes).trim() : undefined;
        let targetStore: MemoryStore;

        if (editId) {
          const found = locateById(editId);
          if (!found) throw new Error(`未找到记忆条目「${editId}」；先用 memory_search 确认 ID`);
          targetStore = found.store;
        } else if (supersedes) {
          const found = locateById(supersedes);
          if (!found) throw new Error(`要取代的旧记忆「${supersedes}」不存在；先用 memory_search 确认 ID`);
          targetStore = found.store;
        } else if (params?.agent_scoped === true || !workspaceStore) {
          targetStore = store;
        } else {
          targetStore = workspaceStore;
        }

        const kindRaw = params?.kind !== undefined ? String(params.kind).trim().toLowerCase() as MemoryKind : undefined;
        if (kindRaw !== undefined && !MEMORY_KINDS.includes(kindRaw)) {
          throw new Error(`kind 必须是 ${MEMORY_KINDS.join(" / ")} 之一`);
        }

        const outcome = targetStore.save({
          ...(editId ? { id: editId } : {}),
          ...(kindRaw ? { kind: kindRaw } : {}),
          ...(params?.title !== undefined ? { title: String(params.title) } : {}),
          ...(params?.body !== undefined ? { body: String(params.body) } : {}),
          ...(params?.evidence !== undefined ? { evidence: String(params.evidence) } : {}),
          ...(params?.rejected !== undefined ? { rejected: String(params.rejected) } : {}),
          ...(Array.isArray(params?.anchors) ? { anchors: params.anchors.map(String) } : {}),
          ...(Array.isArray(params?.keywords) ? { keywords: params.keywords.map(String) } : {}),
          ...(params?.pinned !== undefined ? { pinned: Boolean(params.pinned) } : {}),
          ...(supersedes ? { supersedes } : {}),
          ...(params?.force === true ? { force: true } : {})
        });

        if (!outcome.saved) {
          const candidates = outcome.duplicates.map((item) =>
            `- [${item.id}] [${MEMORY_KIND_LABEL[item.kind]}] ${item.title}\n  正文：${truncateChars(item.body, 140)}`
          );
          const text = [
            `未写入：${outcome.reason}`,
            "相似既有记忆：",
            ...candidates
          ].join("\n");
          return {
            content: [{ type: "text" as const, text }],
            details: { skipped: false, saved: false, duplicateIds: outcome.duplicates.map((item) => item.id) }
          };
        }

        const verb = outcome.superseded
          ? `已保存新记忆并取代旧条 [${outcome.superseded.id}]`
          : outcome.created
            ? "已新增记忆"
            : "已更新记忆";
        const activeCount = stores().reduce((sum, item) => sum + item.countActive(), 0);
        const text = `${verb} [${outcome.entry.id}] [${MEMORY_KIND_LABEL[outcome.entry.kind]}] ${outcome.entry.title}（${libraryLabel(outcome.entry)}${outcome.entry.pinned ? " · 常驻" : ""}，当前共 ${activeCount} 条活跃记忆）`;
        return {
          content: [{ type: "text" as const, text }],
          details: { skipped: false, saved: true, id: outcome.entry.id, library: outcome.entry.library }
        };
      }
    }),

    defineTool({
      name: "memory_search",
      label: "检索记忆",
      description: "检索或列出长期记忆（双库 FTS5 融合排序）；支持关键词、类型、代码路径锚点过滤，空 query 返回活跃列表。",
      promptSnippet: "memory_search: 关键词/类型/代码路径检索或列出长期记忆",
      parameters: Type.Object({
        query: Type.Optional(Type.String({ description: "检索关键词（中英文皆可；省略则按置顶/频次/时间列出）" })),
        kind: Type.Optional(Type.String({ description: `按类型过滤：${MEMORY_KINDS.join(" | ")}` })),
        anchor: Type.Optional(Type.String({ description: "按代码路径片段过滤（如 ssh.ts 或 src/main/）" })),
        scope: Type.Optional(Type.String({ description: "限定库：project | agent | all（默认 all）" })),
        include_archived: Type.Optional(Type.Boolean({ description: "true 时包含已归档与历史取代条目" })),
        limit: Type.Optional(Type.Number({ description: `返回条数，默认 ${MEMORY_SEARCH_LIMIT}，最多 ${MEMORY_SEARCH_LIMIT_MAX}` }))
      }),
      execute: async (_id, params) => {
        if (disabled()) {
          return { content: [{ type: "text" as const, text: DISABLED_REPLY }], details: { skipped: true, count: 0 } };
        }
        const kindRaw = params?.kind ? String(params.kind).trim().toLowerCase() as MemoryKind : undefined;
        if (kindRaw && !MEMORY_KINDS.includes(kindRaw)) {
          throw new Error(`kind 必须是 ${MEMORY_KINDS.join(" / ")} 之一`);
        }
        const scopeFilter = String(params?.scope ?? "all").trim().toLowerCase();
        const selectedStores = scopeFilter === "project"
          ? (workspaceStore ? [workspaceStore] : [])
          : scopeFilter === "agent"
            ? [store]
            : stores();

        const query = params?.query ? String(params.query).trim() : "";
        const anchor = params?.anchor ? String(params.anchor).trim() : undefined;
        const limit = Math.max(1, Math.min(MEMORY_SEARCH_LIMIT_MAX, Math.round(params?.limit ?? MEMORY_SEARCH_LIMIT)));
        const hits = searchAcrossMemoryStores(selectedStores, {
          ...(query ? { query } : {}),
          ...(kindRaw ? { kind: kindRaw } : {}),
          ...(anchor ? { anchor } : {}),
          includeArchived: params?.include_archived === true,
          limit
        });

        if (hits.length === 0) {
          const hint = query
            ? `未检索到与「${query}」相关的记忆。可换短词、按 anchor 路径查，或省略 query 浏览全部活跃记忆。`
            : "当前条件下没有记忆条目。";
          return { content: [{ type: "text" as const, text: hint }], details: { skipped: false, count: 0 } };
        }

        const header = query ? `检索「${query}」命中 ${hits.length} 条：` : `活跃记忆（显示 ${hits.length} 条）：`;
        const lines: string[] = [header];
        let used = header.length + 60;
        let shown = 0;

        for (const { entry } of hits) {
          const marks = [
            libraryLabel(entry),
            entry.pinned ? "常驻" : "",
            entry.status === "archived" ? "已归档" : entry.status === "superseded" ? `被${entry.supersededBy}取代` : ""
          ].filter(Boolean).join("·");
          const anchorPart = entry.anchors.length > 0 ? ` | 锚点: ${entry.anchors.slice(0, 2).join(", ")}` : "";
          const head = `- [${entry.id}] [${MEMORY_KIND_LABEL[entry.kind]}] ${entry.title}（${marks}）${anchorPart}`;
          const preview = `  ${truncateChars(entry.body.replace(/\s+/gu, " "), MEMORY_SEARCH_PREVIEW_CHARS)}`;
          const blockCost = head.length + preview.length + 2;
          if (used + blockCost > MEMORY_SEARCH_TOTAL_MAX_CHARS && shown > 0) break;
          lines.push(head, preview);
          used += blockCost;
          shown += 1;
        }

        if (shown < hits.length) {
          lines.push(`（另有 ${hits.length - shown} 条未展开，缩小关键词或调 memory_get(ids) 看完整依据/否决项）`);
        } else {
          lines.push("需要完整依据/被否决方案请用 memory_get(ids=[...])。");
        }
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          details: { skipped: false, count: shown }
        };
      }
    }),

    defineTool({
      name: "memory_get",
      label: "读取记忆详情",
      description: "按 ID 批量读取完整记忆详情（正文、被否决方案、来源依据、代码锚点）并记录命中次数。",
      promptSnippet: "memory_get: 按 ID 批量读取记忆完整详情",
      parameters: Type.Object({
        ids: Type.Array(Type.String(), { description: "要读取的记忆 ID 列表（如 [\"mem_a1b2c3d4\"]）" })
      }),
      execute: async (_id, params): Promise<{
        content: { type: "text"; text: string }[];
        details: { skipped: boolean; count: number; ids?: string[] };
      }> => {
        if (disabled()) {
          return { content: [{ type: "text" as const, text: DISABLED_REPLY }], details: { skipped: true, count: 0 } };
        }
        const ids = Array.isArray(params?.ids) ? params.ids.map((item) => String(item).trim()).filter(Boolean) : [];
        if (ids.length === 0) throw new Error("ids 不能为空");

        const uniqueIds = [...new Set(ids)];
        const matchedById = new Map<string, MemoryEntry>();
        let remaining = uniqueIds;
        for (const candidate of stores()) {
          if (remaining.length === 0) break;
          const entries = candidate.getMany(remaining, { touch: true });
          for (const entry of entries) matchedById.set(entry.id, entry);
          if (entries.length > 0) {
            remaining = remaining.filter((id) => !matchedById.has(id));
          }
        }
        const found: MemoryEntry[] = [];
        const missing: string[] = [];
        for (const id of uniqueIds) {
          const matched = matchedById.get(id);
          if (matched) found.push(matched);
          else missing.push(id);
        }

        if (found.length === 0) {
          throw new Error(`未找到记忆条目：${missing.join("、")}；请先用 memory_search 确认 ID`);
        }

        const blocks = found.map(formatFullEntry);
        if (missing.length > 0) {
          blocks.push(`未找到的 ID：${missing.join("、")}`);
        }
        return {
          content: [{ type: "text" as const, text: blocks.join("\n\n") }],
          details: { skipped: false, count: found.length, ids: found.map((item) => item.id) }
        };
      }
    }),

    defineTool({
      name: "memory_forget",
      label: "归档或删除记忆",
      description: "按 ID 归档过时记忆（默认软归档可恢复；传 permanent=true 永久删除，删除前应有用户确认或整理授权）。",
      promptSnippet: "memory_forget: 归档或删除指定 ID 的长期记忆",
      parameters: Type.Object({
        id: Type.String({ description: "要归档或删除的记忆 ID" }),
        reason: Type.Optional(Type.String({ description: "归档/删除原因（简述）" })),
        permanent: Type.Optional(Type.Boolean({ description: "true 时物理永久删除；缺省软归档（可恢复）" }))
      }),
      execute: async (_id, params): Promise<{
        content: { type: "text"; text: string }[];
        details: { skipped: boolean; removed: boolean; permanent?: boolean; id?: string };
      }> => {
        if (disabled()) {
          return { content: [{ type: "text" as const, text: DISABLED_REPLY }], details: { skipped: true, removed: false } };
        }
        const id = String(params?.id ?? "").trim();
        if (!id) throw new Error("id 不能为空");
        const found = locateById(id);
        if (!found) throw new Error(`未找到记忆条目「${id}」；先用 memory_search 确认 ID`);
        const permanent = params?.permanent === true;
        const outcome = found.store.forget(id, {
          permanent,
          ...(params?.reason ? { reason: String(params.reason) } : {})
        });
        const verb = permanent ? "已永久删除" : "已归档（可恢复）";
        return {
          content: [{
            type: "text" as const,
            text: `${verb}记忆 [${found.entry.id}]「${found.entry.title}」（${libraryLabel(found.entry)}）`
          }],
          details: { skipped: false, removed: outcome.found, permanent, id: found.entry.id }
        };
      }
    })
  ];
}
