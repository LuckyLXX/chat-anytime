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

/** 透传给 Personal 派发后台助手的用户核心偏好上限（会话建联时冻结一次，保前缀缓存）。 */
export const PERSONAL_USER_PREFS_MAX_CHARS = 400;

/**
 * 静态记忆治理块（约 280 字，较 v4 压缩 75%）：
 * 长度/类型/来源/去重已下沉到工具 Schema 与 SQLite 门禁，提示词只需交代核心判据与用法。
 * 保留「【长期记忆」前缀以兼容 prompt-composition / context-inspection 区块识别。
 */
export function buildMemorySystemPromptBlock(options?: {
  hasGroup?: boolean;
  groupName?: string;
  isGroupHome?: boolean;
  personalMode?: boolean;
}): string {
  const lines = [
    "【长期记忆（memory_* 工具）】",
    "代码与 git 是最终事实源：只记「读代码看不出来且影响未来决策」的原子事实（用户偏好、关键决策与被否决方案、实测数值/阈值、跨会话硬坑、外部平台约束、不可试错流程）；不记代码复述、文件清单、改动流水、临时进度或 AGENTS.md 已有约束。",
    "每条记忆独立原子（正文 ≤800 字，必填依据 evidence），写入时自动查重：重复请传 id 局部更新，规则变更请传 supersedes 取代旧条，不要堆叠冲突记录。",
    options?.personalMode
      ? "当前为个人总控会话：用户偏好、称呼习惯与跨项目长期事实默认直接写个人记忆库；需要让所有后台专业助手在任意项目里自动继承的核心偏好请设 pinned=true；工具结果即权威，索引快照在会话创建时冻结。"
      : options?.hasGroup
        ? options.isGroupHome
          ? `当前处于分组「${options.groupName ?? "工作区分组"}」级会话：系统级公共规范/跨服务约定/环境拓扑默认写分组库（同组所有工作区共享），个人偏好/跨系统纪律传 scope="agent"（或 agent_scoped=true）写助手库；工具结果即权威，索引快照在会话创建时冻结。`
          : `单仓知识默认写项目库（scope="project"），属于「${options.groupName ?? "当前分组"}」全组共享的系统级规范/跨服务约定/公共环境传 scope="group" 写分组库，个人偏好/跨项目纪律传 scope="agent"（或 agent_scoped=true）写助手库；工具结果即权威，索引快照在会话创建时冻结。`
        : "项目知识默认写项目库（所有助手共享），个人偏好/跨项目纪律传 agent_scoped=true 写助手库；工具结果即权威，索引快照在会话创建时冻结。"
  ];
  return lines.join("\n");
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

/**
 * 提取总控个人记忆库中的「核心常驻偏好」冻结快照（仅取 `active && pinned` 条目，硬上限 ≤400 字）。
 * 无常驻条目时返回 `undefined`（零字符注入，绝不污染非 Personal 或空记忆会话前缀）。
 */
export function buildPersonalUserPrefsSnapshot(
  store: Pick<MemoryStore, "list">,
  maxChars = PERSONAL_USER_PREFS_MAX_CHARS
): string | undefined {
  const cap = Math.max(40, maxChars);
  const pinned = store
    .list({ status: "active" })
    .filter((entry) => entry.pinned)
    .sort((left, right) => (right.updatedAt - left.updatedAt) || (right.useCount - left.useCount));
  if (pinned.length === 0) return undefined;
  const lines: string[] = [];
  let used = 0;
  for (const entry of pinned) {
    const title = entry.title.replace(/\s+/gu, " ").trim();
    const body = entry.body.replace(/\s+/gu, " ").trim();
    const compactBody = body && body !== title ? `：${truncateChars(body, 110)}` : "";
    const rawLine = `- [${MEMORY_KIND_LABEL[entry.kind]}] ${title}${compactBody}`;
    const remaining = cap - used - (lines.length > 0 ? 1 : 0);
    if (remaining < 16) break;
    const clipped = truncateChars(rawLine, remaining);
    lines.push(clipped);
    used += clipped.length + (lines.length > 1 ? 1 : 0);
    if (used >= cap) break;
  }
  const text = lines.join("\n").trim();
  return text ? truncateChars(text, cap) : undefined;
}

/**
 * 一次性平滑迁移：把早期误落盘在 `personal-home/.pidesktop/memory.db` 项目库的活跃条目
 * 归并到个人总控的助手记忆库。幂等（按标准化标题去重）；若目标库置顶配额已满则自动降为非置顶，绝不丢数据。
 */
export function migrateLegacyPersonalHomeMemories(
  sourceStore: Pick<MemoryStore, "list">,
  targetStore: Pick<MemoryStore, "list" | "save">
): { migrated: number; skipped: number } {
  const activeLegacy = sourceStore.list({ status: "active" });
  if (activeLegacy.length === 0) return { migrated: 0, skipped: 0 };
  const existingTitles = new Set(
    targetStore
      .list({ status: "active" })
      .map((entry) => entry.title.trim().toLowerCase())
  );
  let migrated = 0;
  let skipped = 0;
  for (const entry of activeLegacy) {
    const titleKey = entry.title.trim().toLowerCase();
    if (!titleKey || existingTitles.has(titleKey)) {
      skipped += 1;
      continue;
    }
    const payload = {
      kind: entry.kind,
      title: entry.title,
      body: entry.body,
      evidence: entry.evidence,
      ...(entry.rejected ? { rejected: entry.rejected } : {}),
      ...(entry.anchors.length > 0 ? { anchors: entry.anchors } : {}),
      ...(entry.keywords.length > 0 ? { keywords: entry.keywords } : {}),
      pinned: entry.pinned,
      force: true,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt
    };
    try {
      const outcome = targetStore.save(payload);
      if (outcome.saved) {
        existingTitles.add(titleKey);
        migrated += 1;
      } else {
        skipped += 1;
      }
    } catch {
      // 目标库 pinned 配额已满等边界：取消 pinned 重试一次，优先保住记忆不丢。
      if (entry.pinned) {
        try {
          const retry = targetStore.save({ ...payload, pinned: false });
          if (retry.saved) {
            existingTitles.add(titleKey);
            migrated += 1;
            continue;
          }
        } catch {
          /* ignore single malformed entry */
        }
      }
      skipped += 1;
    }
  }
  return { migrated, skipped };
}

/** 多库冻结快照拼接（含分组库与可选个人核心偏好：无分组且无偏好时退回双库格式逐字节一致）。 */
export function buildMultiMemorySnapshotBlock(input: {
  projectMarkdown?: string;
  groupMarkdown?: string;
  groupName?: string;
  agentMarkdown?: string;
  userPrefsMarkdown?: string;
}): string | undefined {
  const project = input.projectMarkdown?.trim() ?? "";
  const group = input.groupMarkdown?.trim() ?? "";
  const agent = input.agentMarkdown?.trim() ?? "";
  const userPrefsRaw = input.userPrefsMarkdown?.trim() ?? "";
  const userPrefs = userPrefsRaw ? truncateChars(userPrefsRaw, PERSONAL_USER_PREFS_MAX_CHARS) : "";
  if (!group && !userPrefs) return buildDualMemorySnapshotBlock(project, agent);
  const titleParts = [
    project ? "项目库" : "",
    group ? "分组库" : "",
    agent ? "助手库" : "",
    userPrefs ? "用户核心偏好" : ""
  ].filter(Boolean);
  const lines: string[] = [`【长期记忆索引（${titleParts.join(" + ")}）】`];
  if (project) lines.push(group ? "【本项目记忆（单工作区）】" : "【本项目记忆（工作区共享）】", project);
  if (group) lines.push(`【本分组记忆（${input.groupName?.trim() || "工作区分组"} · 组内共享）】`, group);
  if (agent) lines.push("【助手记忆（个人偏好与纪律）】", agent);
  if (userPrefs) lines.push("【用户核心偏好（来自个人总控，跨助手生效）】", userPrefs);
  lines.push("详情用 memory_get(ids) 按 ID 读取，更多条目用 memory_search 检索（支持关键词/类型/代码路径锚点）。");
  return lines.join("\n");
}

export interface MemoryToolContext {
  /** 助手库（个人偏好与协作纪律）。 */
  store: MemoryStore;
  /** 当前工作区项目库（单仓知识，跨助手共享；分组级会话为空）。 */
  workspaceStore?: MemoryStore;
  /** 当前所属工作区分组库（组内所有成员工作区与分组会话共享）。 */
  groupStore?: MemoryStore;
  /** 可选：按工作区绝对路径只读解析其他项目的记忆库（供总控跨项目检索，不建空库）。 */
  resolveWorkspaceStore?: (workspacePath: string) => MemoryStore | undefined;
  /** 可选：按分组 id / 名称 / 别名解析分组记忆库（供总控跨分组检索）。 */
  resolveGroupStore?: (groupQuery: string) => MemoryStore | undefined;
  /** 记忆总开关（实时判定，停用无需重建会话）。 */
  enabled: () => boolean;
}

const DISABLED_REPLY = "长期记忆功能当前已停用，本次操作未执行（可在记忆面板重新开启）。";

function libraryLabel(entry: Pick<MemoryEntry, "library" | "groupName">): string {
  if (entry.library === "project") return "项目库";
  if (entry.library === "group") return entry.groupName ? `分组库·${entry.groupName}` : "分组库";
  return "助手库";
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

const BATCH_FORGET_MAX_IDS = 30;

/** 构建 v5 精简 4 工具：memory_save / memory_search / memory_get / memory_forget。 */
export function buildMemoryTools({ store, workspaceStore, groupStore, resolveWorkspaceStore, resolveGroupStore, enabled }: MemoryToolContext): ToolDefinition[] {
  const disabled = () => !enabled();
  const stores = (overrides?: { workspace?: string; group?: string }): { list: MemoryStore[]; projectStore?: MemoryStore; targetGroupStore?: MemoryStore } => {
    const ws = overrides?.workspace?.trim();
    const grp = overrides?.group?.trim();
    const projectStore = ws ? resolveWorkspaceStore?.(ws) : workspaceStore;
    const targetGroupStore = grp ? resolveGroupStore?.(grp) : groupStore;
    const list: MemoryStore[] = [];
    if (projectStore) list.push(projectStore);
    if (targetGroupStore && !list.includes(targetGroupStore)) list.push(targetGroupStore);
    if (!list.includes(store)) list.push(store);
    return { list, projectStore, targetGroupStore };
  };

  const locateById = (id: string, overrides?: { workspace?: string; group?: string }): { store: MemoryStore; entry: MemoryEntry } | undefined => {
    for (const candidate of stores(overrides).list) {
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
        title: Type.Optional(Type.String({ description: `一句话结论（新增必填，建议 ≤60 字，上限 ${MEMORY_TITLE_MAX_CHARS} 字）` })),
        body: Type.Optional(Type.String({ description: `核心细节/数值/边界（新增必填，建议 400–650 字，上限 ${MEMORY_BODY_MAX_CHARS} 字）` })),
        evidence: Type.Optional(Type.String({ description: `来源依据（新增必填，建议 ≤180 字，上限 ${MEMORY_EVIDENCE_MAX_CHARS} 字：用户原话+日期 / 实测命令 / 报错原文）` })),
        rejected: Type.Optional(Type.String({ description: `被否决方案及原因（≤${MEMORY_REJECTED_MAX_CHARS} 字，推荐 decision/pitfall 填写）` })),
        anchors: Type.Optional(Type.Array(Type.String(), { description: `关联代码相对路径（≤${MEMORY_ANCHOR_MAX_COUNT} 个，如 src/main/ssh.ts）` })),
        keywords: Type.Optional(Type.Array(Type.String(), { description: `反直觉检索词/别名（≤${MEMORY_KEYWORD_MAX_COUNT} 个）` })),
        pinned: Type.Optional(Type.Boolean({ description: `是否置顶常驻会话前缀（单库上限 ${MEMORY_PINNED_MAX_PER_LIBRARY} 条）` })),
        supersedes: Type.Optional(Type.String({ description: "本条取代的旧记忆 ID（事务内自动将旧条标为 superseded）" })),
        scope: Type.Optional(Type.String({ description: "写入目标库：project（当前单仓项目库）| group（当前分组共享库）| agent（助手个人库）；省略时单仓会话默认 project、分组级会话默认 group" })),
        agent_scoped: Type.Optional(Type.Boolean({ description: "true 写助手库（等价于 scope=\"agent\"）；缺省走默认库" })),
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
        const requestedScope = params?.scope ? String(params.scope).trim().toLowerCase() : undefined;
        if (requestedScope && requestedScope !== "project" && requestedScope !== "group" && requestedScope !== "agent") {
          throw new Error("scope 必须是 project / group / agent 之一");
        }
        let targetStore: MemoryStore;

        if (editId) {
          const found = locateById(editId);
          if (!found) throw new Error(`未找到记忆条目「${editId}」；先用 memory_search 确认 ID`);
          targetStore = found.store;
        } else if (supersedes) {
          const found = locateById(supersedes);
          if (!found) throw new Error(`要取代的旧记忆「${supersedes}」不存在；先用 memory_search 确认 ID`);
          targetStore = found.store;
        } else if (requestedScope === "agent" || params?.agent_scoped === true) {
          targetStore = store;
        } else if (requestedScope === "group") {
          if (!groupStore) throw new Error("当前工作区未归属任何分组，无法写入分组记忆库（可改为默认项目库或 scope=\"agent\"）");
          targetStore = groupStore;
        } else if (requestedScope === "project") {
          if (!workspaceStore) {
            if (groupStore) targetStore = groupStore;
            else throw new Error("当前会话没有单工作区项目库，请改用 scope=\"group\" 或 scope=\"agent\"");
          } else {
            targetStore = workspaceStore;
          }
        } else if (workspaceStore) {
          targetStore = workspaceStore;
        } else if (groupStore) {
          targetStore = groupStore;
        } else {
          targetStore = store;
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
        const activeCount = stores().list.reduce((sum, item) => sum + item.countActive(), 0);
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
        scope: Type.Optional(Type.String({ description: "限定库：project | group | agent | all（默认 all）" })),
        workspace: Type.Optional(Type.String({ description: "可选：指定其他项目工作区绝对路径检索其项目记忆库，适用于跨项目查询" })),
        group: Type.Optional(Type.String({ description: "可选：指定分组 id / 名称 / 别名检索该分组共享记忆库，适用于跨系统查询" })),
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
        const workspaceParam = params?.workspace ? String(params.workspace).trim() : undefined;
        const groupParam = params?.group ? String(params.group).trim() : undefined;
        const resolved = stores({ ...(workspaceParam ? { workspace: workspaceParam } : {}), ...(groupParam ? { group: groupParam } : {}) });
        const scopeFilter = String(params?.scope ?? "all").trim().toLowerCase();
        const selectedStores = scopeFilter === "project"
          ? (resolved.projectStore ? [resolved.projectStore] : [])
          : scopeFilter === "group"
            ? (resolved.targetGroupStore ? [resolved.targetGroupStore] : [])
            : scopeFilter === "agent"
              ? [store]
              : resolved.list;
        if (workspaceParam && !resolved.projectStore && scopeFilter === "project") {
          return { content: [{ type: "text" as const, text: `工作区「${workspaceParam}」暂无项目记忆库（未找到 memory.db）。` }], details: { skipped: false, count: 0 } };
        }
        if (groupParam && !resolved.targetGroupStore && scopeFilter === "group") {
          return { content: [{ type: "text" as const, text: `未找到分组「${groupParam}」或该分组暂无记忆库。` }], details: { skipped: false, count: 0 } };
        }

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
        ids: Type.Array(Type.String(), { description: "要读取的记忆 ID 列表（如 [\"mem_a1b2c3d4\"]）" }),
        workspace: Type.Optional(Type.String({ description: "可选：读取其他项目工作区记忆库中的条目详情" })),
        group: Type.Optional(Type.String({ description: "可选：读取指定分组记忆库中的条目详情（传分组 id/名称/别名）" }))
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

        const workspaceParam = params?.workspace ? String(params.workspace).trim() : undefined;
        const groupParam = params?.group ? String(params.group).trim() : undefined;
        const uniqueIds = [...new Set(ids)];
        const matchedById = new Map<string, MemoryEntry>();
        let remaining = uniqueIds;
        for (const candidate of stores({ ...(workspaceParam ? { workspace: workspaceParam } : {}), ...(groupParam ? { group: groupParam } : {}) }).list) {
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
      description: "按 ID（或 ids 批量，最多 30 条）归档过时记忆（默认软归档可恢复；传 permanent=true 永久删除，删除前应有用户确认或整理授权）。",
      promptSnippet: "memory_forget: 单个或批量归档/删除长期记忆",
      parameters: Type.Object({
        id: Type.Optional(Type.String({ description: "要归档或删除的记忆 ID（与 ids 二选一）" })),
        ids: Type.Optional(Type.Array(Type.String(), { description: `批量归档/删除的记忆 ID 列表（最多 ${BATCH_FORGET_MAX_IDS} 条，与 id 二选一）` })),
        reason: Type.Optional(Type.String({ description: "归档/删除原因（简述）" })),
        permanent: Type.Optional(Type.Boolean({ description: "true 时物理永久删除；缺省软归档（可恢复）" }))
      }),
      execute: async (_id, params): Promise<{
        content: { type: "text"; text: string }[];
        details: { skipped: boolean; removed: boolean; count?: number; missing?: string[]; permanent?: boolean; id?: string };
      }> => {
        if (disabled()) {
          return { content: [{ type: "text" as const, text: DISABLED_REPLY }], details: { skipped: true, removed: false } };
        }
        const rawIds: string[] = [];
        if (typeof params?.id === "string" && params.id.trim()) rawIds.push(params.id.trim());
        if (Array.isArray(params?.ids)) {
          for (const item of params.ids) {
            const clean = String(item ?? "").trim();
            if (clean) rawIds.push(clean);
          }
        }
        const uniqueIds = [...new Set(rawIds)];
        if (uniqueIds.length === 0) throw new Error("请提供 id 或 ids（至少一条记忆 ID）");
        if (uniqueIds.length > BATCH_FORGET_MAX_IDS) {
          throw new Error(`单次批量最多操作 ${BATCH_FORGET_MAX_IDS} 条记忆（当前 ${uniqueIds.length} 条），请分批调用`);
        }

        const permanent = params?.permanent === true;
        const reason = params?.reason ? String(params.reason) : undefined;
        const verb = permanent ? "已永久删除" : "已归档（可恢复）";

        if (uniqueIds.length === 1) {
          const id = uniqueIds[0]!;
          const found = locateById(id);
          if (!found) throw new Error(`未找到记忆条目「${id}」；先用 memory_search 确认 ID`);
          const outcome = found.store.forget(id, { permanent, ...(reason ? { reason } : {}) });
          return {
            content: [{
              type: "text" as const,
              text: `${verb}记忆 [${found.entry.id}]「${found.entry.title}」（${libraryLabel(found.entry)}）`
            }],
            details: { skipped: false, removed: outcome.found, count: outcome.found ? 1 : 0, permanent, id: found.entry.id }
          };
        }

        const succeeded: string[] = [];
        const missing: string[] = [];
        for (const id of uniqueIds) {
          const found = locateById(id);
          if (!found) {
            missing.push(id);
            continue;
          }
          const outcome = found.store.forget(id, { permanent, ...(reason ? { reason } : {}) });
          if (outcome.found) succeeded.push(`[${found.entry.id}] ${found.entry.title}`);
          else missing.push(id);
        }
        const lines = [`${verb} ${succeeded.length} 条记忆：`];
        if (succeeded.length > 0) lines.push(...succeeded.map((item) => `- ${item}`));
        if (missing.length > 0) lines.push(`未找到（${missing.length} 条）：${missing.join("、")}`);
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          details: { skipped: false, removed: succeeded.length > 0, count: succeeded.length, missing, permanent }
        };
      }
    })
  ];
}
