/**
 * 长期记忆 v5（SQLite 原子记忆）的跨进程常量与核心类型（main / utility / renderer 共用）。
 *
 * 设计理念：
 * - 最小单元是「原子条目」而非长篇 Markdown 文档：单条正文硬限 800 字，
 *   不再需要分节切片、4 档截断、已读去重或定期大清洗。
 * - 三道写入门禁：Schema（强类型 + 必填依据 + 硬字数上限）、写前自动查重拦截、
 *   取代链（superseded_by）与软归档。
 * - 前缀缓存纪律不变：会话创建时按 2,000 字预算（项目库 1,400 + 助手库 600）
 *   冻结一次索引快照，会话内零变化。
 */

export type MemoryKind = "preference" | "decision" | "pitfall" | "fact" | "workflow";

export const MEMORY_KINDS: readonly MemoryKind[] = [
  "preference",
  "decision",
  "pitfall",
  "fact",
  "workflow"
];

export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  preference: "偏好",
  decision: "决策",
  pitfall: "踩坑",
  fact: "实测",
  workflow: "流程"
};

export type MemoryScope = "project" | "group" | "agent" | "user";

export const MEMORY_SCOPES: readonly MemoryScope[] = ["project", "group", "agent", "user"];

export type MemoryStatus = "active" | "superseded" | "archived";

export const MEMORY_STATUSES: readonly MemoryStatus[] = ["active", "superseded", "archived"];

/** 记忆所在的物理库：project = `<workspace>/.pidesktop/memory.db`，group = `<agentDir>/pidesktop-groups/<groupId>/memory.db`，agent = `<agentDir>/pidesktop-memory/memory.db`。 */
export type MemoryLibrary = "project" | "group" | "agent";

/** 字段硬上限（Schema 门禁：超限直接拒写，绝不静默截断）。 */
export const MEMORY_TITLE_MAX_CHARS = 100;
export const MEMORY_BODY_MAX_CHARS = 800;
export const MEMORY_REJECTED_MAX_CHARS = 300;
export const MEMORY_EVIDENCE_MAX_CHARS = 300;
export const MEMORY_KEYWORD_MAX_CHARS = 16;
export const MEMORY_KEYWORD_MAX_COUNT = 5;
export const MEMORY_ANCHOR_MAX_COUNT = 6;
export const MEMORY_ANCHOR_MAX_CHARS = 160;

/** 单库常驻置顶（pinned）条目上限，防止把整个库都钉进每轮前缀。 */
export const MEMORY_PINNED_MAX_PER_LIBRARY = 10;

/** 会话创建时注入的冻结索引快照总预算（字符）：未分组 = 项目 1,400 + 助手 600 = 2,000；归属分组时 = 项目 1,000 + 分组 800 + 助手 600；分组级会话 = 分组 1,400 + 助手 600。 */
export const MEMORY_SNAPSHOT_BUDGET_CHARS = 2000;
export const MEMORY_SNAPSHOT_PROJECT_CHARS = 1400;
export const MEMORY_SNAPSHOT_GROUPED_PROJECT_CHARS = 1000;
export const MEMORY_SNAPSHOT_GROUP_CHARS = 800;
export const MEMORY_SNAPSHOT_GROUP_HOME_CHARS = 1400;
export const MEMORY_SNAPSHOT_AGENT_CHARS = 600;
/** 常驻条目在快照里附带正文要点的最大字数。 */
export const MEMORY_SNAPSHOT_PINNED_BODY_MAX = 72;

/** 检索参数上限。 */
export const MEMORY_SEARCH_LIMIT = 8;
export const MEMORY_SEARCH_LIMIT_MAX = 20;
export const MEMORY_SEARCH_TOTAL_MAX_CHARS = 3200;
export const MEMORY_SEARCH_PREVIEW_CHARS = 240;

/** 检索排序的新近度与使用频次权重。 */
export const MEMORY_RECENCY_HALF_LIFE_DAYS = 45;
export const MEMORY_RECENCY_MIN = 0.55;
export const MEMORY_RECENCY_IMMUNE_DAYS = 14;

/** 写前自动查重门禁：标题 + 关键词 Jaccard 相似度阈值，超过即拦截并给出已有候选。 */
export const MEMORY_DEDUPE_SIMILARITY_THRESHOLD = 0.52;

/** 健康检查：创建超过该天数且 0 命中的非置顶条目提示复核。 */
export const MEMORY_UNUSED_STALE_DAYS = 60;

/** 一条原子长期记忆（完整投影，跨进程共用；单条 ≤800 字，无需按需二次拉取）。 */
export interface MemoryEntry {
  id: string;
  scope: MemoryScope;
  /** scope="agent" 时为助手 id；项目库或全局用户偏好为空串。 */
  agentId: string;
  kind: MemoryKind;
  /** 一句话结论（≤80 字，同时作为冻结索引行）。 */
  title: string;
  /** 核心边界、数值与操作细节（≤800 字）。 */
  body: string;
  /** 被否决方案及原因（避免未来反复提出已否决方案）。 */
  rejected?: string;
  /** 来源依据：用户原话+日期 / 实测命令 / 报错原文 / commit。 */
  evidence: string;
  /** 关联的代码文件或目录相对路径，用于按文件召回与自动检测失效。 */
  anchors: string[];
  /** 反直觉检索词 / 别名（≤5 个）。 */
  keywords: string[];
  /** 是否置顶常驻（会话创建时直接带正文要点进入前缀）。 */
  pinned: boolean;
  status: MemoryStatus;
  /** 若已被新规则/决策取代，指向新条目 id。 */
  supersededBy?: string;
  /** 真实被检索/读取次数。 */
  useCount: number;
  /** 最近一次被检索/读取的时间戳（epoch ms）。 */
  lastUsedAt?: number;
  createdAt: number;
  updatedAt: number;
  /** 所属物理库（project / group / agent）。 */
  library: MemoryLibrary;
  /** 项目库展示用工作区路径（不参与可见性过滤）。 */
  workspace?: string;
  /** 分组库所属分组 id（仅 library === "group" 时填充）。 */
  groupId?: string;
  /** 分组库展示用分组名称（仅 library === "group" 时填充）。 */
  groupName?: string;
}

export interface MemorySnapshotEntry {
  id: string;
  title: string;
  kind: MemoryKind;
  pinned: boolean;
  placed: boolean;
  chars: number;
  omitted: boolean;
}

export interface MemorySnapshot {
  markdown: string;
  characters: number;
  budget: number;
  entries: MemorySnapshotEntry[];
  omitted: number;
  compacted: boolean;
}
