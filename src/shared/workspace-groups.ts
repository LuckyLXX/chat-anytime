import type { AccessMode, WorkspaceGroup, WorkspaceGroupDraft } from "./protocol.js";

/**
 * 工作区分组（Workspace Group）的跨进程共享纯逻辑（main / utility / renderer 共用）。
 *
 * 设计约束：
 * - 单归属（V1）：一个工作区最多属于一个分组；跨组迁入时自动从旧组移除，保证
 *   `全局 → 分组 → 项目` 的资源覆盖链严格单链、零歧义。
 * - 分组级会话锚定在 `<agentDir>/pidesktop-groups/<groupId>/workspace`（通过
 *   运行时注解字段 `homeWorkspace` 透传），与成员工作区共同构成同组访问边界。
 */

const VALID_ACCESS_MODES: readonly AccessMode[] = ["read-only", "ask", "workspace", "full"];

export const MAX_WORKSPACE_GROUPS = 64;
export const MAX_WORKSPACES_PER_GROUP = 64;
export const MAX_GROUP_ALIASES = 20;

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** 归一化路径比较键（统一斜杠、去末尾多余斜杠、小写比较，兼容 Windows 盘符与大小写）。 */
export function normalizeWorkspaceGroupPathKey(path: string): string {
  const unified = path.trim().replace(/\\/gu, "/").replace(/\/+$/u, "");
  return (unified || "/").toLowerCase();
}

export function normalizeWorkspaceGroupAliases(value: unknown): string[] {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,，;；\n]+/u)
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of source) {
    const clean = trimmed(item);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= MAX_GROUP_ALIASES) break;
  }
  return result;
}

export function normalizeWorkspaceGroupPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    const clean = trimmed(item);
    if (!clean) continue;
    const key = normalizeWorkspaceGroupPathKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= MAX_WORKSPACES_PER_GROUP) break;
  }
  return result;
}

/** 归一化单条分组定义（非法或无名称返回 undefined）。 */
export function normalizeWorkspaceGroup(value: unknown, fallbackNow = Date.now()): WorkspaceGroup | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const id = trimmed(raw.id);
  const name = trimmed(raw.name);
  if (!id || !name) return undefined;
  const aliases = normalizeWorkspaceGroupAliases(raw.aliases);
  const note = trimmed(raw.note);
  const workspaces = normalizeWorkspaceGroupPaths(raw.workspaces);
  const defaultAgentId = trimmed(raw.defaultAgentId);
  const accessMode = VALID_ACCESS_MODES.includes(raw.accessMode as AccessMode)
    ? (raw.accessMode as AccessMode)
    : undefined;
  const worktreeIsolation = raw.worktreeIsolation === true ? true : undefined;
  const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : fallbackNow;
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;
  const homeWorkspace = trimmed(raw.homeWorkspace);
  return {
    id,
    name,
    aliases,
    ...(note ? { note } : {}),
    workspaces,
    ...(defaultAgentId ? { defaultAgentId } : {}),
    ...(accessMode ? { accessMode } : {}),
    ...(worktreeIsolation ? { worktreeIsolation } : {}),
    createdAt,
    updatedAt,
    ...(homeWorkspace ? { homeWorkspace } : {})
  };
}

/**
 * 归一化整张分组表：
 * - 去重分组 id；
 * - 强制单归属（同一工作区路径若在损坏文件里出现于多个组，先出现的组保留，后续组剔除）；
 * - 限制分组总数上限。
 */
export function normalizeWorkspaceGroups(value: unknown, fallbackNow = Date.now()): WorkspaceGroup[] {
  if (!Array.isArray(value)) return [];
  const seenIds = new Set<string>();
  const claimedWorkspaces = new Set<string>();
  const result: WorkspaceGroup[] = [];
  for (const item of value) {
    const normalized = normalizeWorkspaceGroup(item, fallbackNow);
    if (!normalized || seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    const owned: string[] = [];
    for (const ws of normalized.workspaces) {
      const key = normalizeWorkspaceGroupPathKey(ws);
      if (claimedWorkspaces.has(key)) continue;
      claimedWorkspaces.add(key);
      owned.push(ws);
    }
    result.push({ ...normalized, workspaces: owned });
    if (result.length >= MAX_WORKSPACE_GROUPS) break;
  }
  return result;
}

/** 校验草稿并返回规范化字段（名称必填）。 */
export function validateWorkspaceGroupDraft(draft: WorkspaceGroupDraft): {
  id?: string;
  name: string;
  aliases: string[];
  note?: string;
  workspaces: string[];
  defaultAgentId?: string;
  accessMode?: AccessMode;
  worktreeIsolation?: boolean;
} {
  const name = trimmed(draft.name);
  if (!name) throw new Error("分组名称不能为空");
  if (name.length > 64) throw new Error("分组名称过长（最多 64 字符）");
  const id = trimmed(draft.id);
  const aliases = normalizeWorkspaceGroupAliases(draft.aliases);
  const note = trimmed(draft.note);
  const workspaces = normalizeWorkspaceGroupPaths(draft.workspaces);
  const defaultAgentId = trimmed(draft.defaultAgentId);
  const accessMode = VALID_ACCESS_MODES.includes(draft.accessMode as AccessMode)
    ? (draft.accessMode as AccessMode)
    : undefined;
  const worktreeIsolation = draft.worktreeIsolation === true ? true : undefined;
  return {
    ...(id ? { id } : {}),
    name,
    aliases,
    ...(note ? { note } : {}),
    workspaces,
    ...(defaultAgentId ? { defaultAgentId } : {}),
    ...(accessMode ? { accessMode } : {}),
    ...(worktreeIsolation ? { worktreeIsolation } : {})
  };
}

export interface WorkspaceGroupMatch {
  group: WorkspaceGroup;
  /** true = 该工作区路径正是分组级会话专用主目录（`homeWorkspace`），而非某个具体成员仓库。 */
  isGroupHome: boolean;
}

/** 按工作区路径查找所属分组（同时匹配分组会话主目录 `homeWorkspace` 与成员工作区）。 */
export function findGroupForWorkspace(
  groups: readonly WorkspaceGroup[] | undefined,
  workspace: string | undefined
): WorkspaceGroupMatch | undefined {
  if (!groups || groups.length === 0 || !workspace?.trim()) return undefined;
  const key = normalizeWorkspaceGroupPathKey(workspace);
  for (const group of groups) {
    if (group.homeWorkspace && normalizeWorkspaceGroupPathKey(group.homeWorkspace) === key) {
      return { group, isGroupHome: true };
    }
    if (group.workspaces.some((member) => normalizeWorkspaceGroupPathKey(member) === key)) {
      return { group, isGroupHome: false };
    }
  }
  return undefined;
}

/** 判断某工作区路径是否为某个分组的分组级会话主目录。 */
export function findGroupByHomeWorkspace(
  groups: readonly WorkspaceGroup[] | undefined,
  workspace: string | undefined
): WorkspaceGroup | undefined {
  const match = findGroupForWorkspace(groups, workspace);
  return match?.isGroupHome ? match.group : undefined;
}

/** 按分组 id、名称或别名查找分组（大小写不敏感，优先 id 精确匹配，其次名称，再别名）。 */
export function findGroupByQuery(
  groups: readonly WorkspaceGroup[] | undefined,
  query: string | undefined
): WorkspaceGroup | undefined {
  if (!groups || groups.length === 0 || !query?.trim()) return undefined;
  const clean = query.trim().toLowerCase();
  return groups.find((group) => group.id.toLowerCase() === clean)
    ?? groups.find((group) => group.name.toLowerCase() === clean)
    ?? groups.find((group) => group.aliases.some((alias) => alias.toLowerCase() === clean));
}

/**
 * 解析某个会话的工作区边界路径集合：
 * - 未归属任何分组：返回 `[workspace]`（无 workspace 则为空）；
 * - 归属分组（成员工作区或分组级会话）：返回同组全部成员工作区 + 分组主目录（去重），
 *   同组读写全部视为工作区内。
 */
export function groupBoundaryWorkspaces(
  groups: readonly WorkspaceGroup[] | undefined,
  workspace: string | undefined
): string[] {
  const match = findGroupForWorkspace(groups, workspace);
  if (!match) return workspace?.trim() ? [workspace.trim()] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string | undefined): void => {
    const clean = trimmed(raw);
    if (!clean) return;
    const key = normalizeWorkspaceGroupPathKey(clean);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  push(workspace);
  push(match.group.homeWorkspace);
  for (const member of match.group.workspaces) push(member);
  return out;
}

/** 构造同组其它成员工作区列表（排除当前主工作区自身）。 */
export function groupSiblingWorkspaces(
  groups: readonly WorkspaceGroup[] | undefined,
  workspace: string | undefined
): string[] {
  const match = findGroupForWorkspace(groups, workspace);
  if (!match) return [];
  const selfKey = workspace?.trim() ? normalizeWorkspaceGroupPathKey(workspace) : "";
  return match.group.workspaces.filter((member) => normalizeWorkspaceGroupPathKey(member) !== selfKey);
}
