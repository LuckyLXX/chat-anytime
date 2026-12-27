import type { RecentWorkspace, SessionSummary, WorkspaceGroup } from "../../../shared/protocol";
import { normalizeWorkspaceGroupPathKey } from "../../../shared/workspace-groups";

export interface SessionWorkspaceGroup {
  key: string;
  workspace: string;
  sessions: SessionSummary[];
  /** When the workspace was last opened, when known (drives group ordering). */
  openedAt?: number;
  /** 目录不存在/不是目录（由 RecentWorkspace.missing 透传；有会话的组也可由摘要补充）。 */
  missing?: boolean;
}

export function workspaceKey(workspace: string): string {
  return workspace.trim().replaceAll("\\", "/").toLowerCase();
}

function splitWorkspacePath(path: string): string[] {
  return path.replaceAll("\\", "/").replace(/\/+$/u, "").split("/").filter(Boolean);
}

/**
 * 侧栏工作区分组标题：默认显示目录名（basename）；多个工作区同名时逐级
 * 追加上级目录，直到能唯一区分（例如两个 `src` → `A/src` / `B/src`）。
 * 全路径本身重复或已无更多上级时返回完整路径。
 */
export function workspaceDisplayLabel(path: string, allPaths: readonly string[] = []): string {
  const segments = splitWorkspacePath(path);
  if (segments.length === 0) return path;
  const basename = segments.at(-1)!;
  const normalizedAll = [...new Map(allPaths
    .map((item) => splitWorkspacePath(item))
    .filter((parts) => parts.length > 0)
    .map((parts) => [parts.join("/").toLowerCase(), parts] as const)).values()];
  const sameBasename = normalizedAll.filter((parts) => parts.at(-1)?.toLowerCase() === basename.toLowerCase());
  if (sameBasename.length <= 1) return basename;
  const separator = path.includes("\\") ? "\\" : "/";
  for (let depth = 1; depth < segments.length; depth += 1) {
    const candidate = segments.slice(-(depth + 1));
    const matches = sameBasename.filter((parts) => parts.slice(-(depth + 1)).join("/").toLowerCase() === candidate.join("/").toLowerCase());
    if (matches.length <= 1) return candidate.join(separator);
  }
  return segments.join(separator);
}

/**
 * Group sessions by workspace and merge in every recent workspace that has no
 * session yet. `recentWorkspaces` is now a global workspace list (not an
 * assistant-scoped history), so empty projects are part of the sidebar; the
 * active workspace is still added as a fallback when it has not made it into
 * recents yet (startup/default-directory case).
 *
 * 搜索命中范围：话题标题、工作区路径、以及调用方解析好的助手名（避免把
 * agentName 塞进每轮 IPC 的 SessionSummary）。
 */
export interface SessionTreeRow {
  session: SessionSummary;
  depth: 0 | 1 | 2;
}

function normalizeForkPathKey(path: string): string {
  return path.trim().replaceAll("\\", "/").toLowerCase();
}

/**
 * 同工作区话题列表的家族树排序（3-B 轻缩进树）：
 * - 仅在传入的同工作区 `sessions` 内部按 `fork.parentSessionId` / 归一化 `fork.parentSessionPath`
 *   建立父子关系（防环，缩进深度封顶 2 级）；
 * - 母会话不在当前列表（已删/已归档/搜索未命中）时，子分支自然回到 `depth: 0`；
 * - 根级保持置顶优先，非置顶根组按整棵家族树的最新 `modifiedAt` 降序（新建分支会连同母会话上浮）；
 * - 同一母会话下的子分支按 `modifiedAt` 降序。
 */
export function orderWorkspaceSessionsTree(sessions: readonly SessionSummary[]): SessionTreeRow[] {
  if (sessions.length <= 1) {
    return sessions.map((session) => ({ session, depth: 0 }));
  }

  const byId = new Map<string, SessionSummary>();
  const byPath = new Map<string, SessionSummary>();
  for (const session of sessions) {
    if (!byId.has(session.id)) byId.set(session.id, session);
    byPath.set(normalizeForkPathKey(session.path), session);
  }

  const findParent = (item: SessionSummary): SessionSummary | undefined => {
    const fork = item.fork;
    if (!fork) return undefined;
    const parent = byId.get(fork.parentSessionId) ?? byPath.get(normalizeForkPathKey(fork.parentSessionPath));
    if (!parent || parent.path === item.path) return undefined;
    return parent;
  };

  // 防环检查：沿父链向上走，若回到自身则断开父关系回退根级。
  const parentPathByChildPath = new Map<string, string>();
  const childrenByParentPath = new Map<string, SessionSummary[]>();
  const roots: SessionSummary[] = [];

  for (const item of sessions) {
    const candidate = findParent(item);
    if (!candidate) {
      roots.push(item);
      continue;
    }
    let cycle = false;
    const seen = new Set<string>([item.path]);
    let cursor: SessionSummary | undefined = candidate;
    while (cursor) {
      if (seen.has(cursor.path)) {
        cycle = true;
        break;
      }
      seen.add(cursor.path);
      cursor = findParent(cursor);
    }
    if (cycle) {
      roots.push(item);
      continue;
    }
    parentPathByChildPath.set(item.path, candidate.path);
    const list = childrenByParentPath.get(candidate.path) ?? [];
    list.push(item);
    childrenByParentPath.set(candidate.path, list);
  }

  const latestCache = new Map<string, number>();
  const familyLatest = (item: SessionSummary): number => {
    const cached = latestCache.get(item.path);
    if (cached !== undefined) return cached;
    let latest = item.modifiedAt;
    for (const child of childrenByParentPath.get(item.path) ?? []) {
      const childLatest = familyLatest(child);
      if (childLatest > latest) latest = childLatest;
    }
    latestCache.set(item.path, latest);
    return latest;
  };

  const hasPinnedInFamily = (item: SessionSummary): boolean => {
    if (item.pinned) return true;
    return (childrenByParentPath.get(item.path) ?? []).some(hasPinnedInFamily);
  };

  roots.sort((left, right) => {
    const pinDiff = Number(hasPinnedInFamily(right)) - Number(hasPinnedInFamily(left));
    if (pinDiff !== 0) return pinDiff;
    return familyLatest(right) - familyLatest(left);
  });

  const rows: SessionTreeRow[] = [];
  const emitted = new Set<string>();
  const visit = (item: SessionSummary, depth: number): void => {
    if (emitted.has(item.path)) return;
    emitted.add(item.path);
    rows.push({ session: item, depth: (depth >= 2 ? 2 : depth) as 0 | 1 | 2 });
    const children = [...(childrenByParentPath.get(item.path) ?? [])].sort(
      (left, right) => (Number(right.pinned ?? false) - Number(left.pinned ?? false)) || familyLatest(right) - familyLatest(left)
    );
    for (const child of children) {
      visit(child, depth + 1);
    }
  };

  for (const root of roots) visit(root, 0);
  // 兜底：若存在未归入根列表的条目（理论不会发生），保持不丢失。
  for (const item of sessions) {
    if (!emitted.has(item.path)) visit(item, 0);
  }
  return rows;
}

export function groupSessionsByWorkspace(
  sessions: readonly SessionSummary[],
  query = "",
  recentWorkspaces: readonly RecentWorkspace[] = [],
  activeWorkspace?: string,
  agentNames?: Record<string, string>
): SessionWorkspaceGroup[] {
  const search = query.trim().toLowerCase();
  const recentByKey = new Map(recentWorkspaces.map((item) => [workspaceKey(item.path), item]));
  const groups = new Map<string, SessionWorkspaceGroup>();

  // 侧栏工作区清单以 recents 为准（workspace-first）：空工作区与有会话的工作区
  // 一视同仁；"从列表移除"（workspace.forget）只动 recents，因此有会话但已
  // forget 的工作区会从侧栏消失（搜索/顶栏仍可达）——这是非破坏性移除的关键。
  // 首次启动 recents 为空/仅测试数据时退回按会话分组，避免整屏空白。
  const activePath = activeWorkspace?.trim();
  const activeKey = activePath ? workspaceKey(activePath) : undefined;
  for (const recent of recentWorkspaces) {
    const key = workspaceKey(recent.path);
    groups.set(key, { key, workspace: recent.path, sessions: [], openedAt: recent.openedAt, missing: recent.missing });
  }
  if (activeKey && activePath && !groups.has(activeKey)) {
    // 当前工作区即使尚未进入 recents 也应出现（它是用户此刻正在看的目录）。
    groups.set(activeKey, { key: activeKey, workspace: activePath, sessions: [], openedAt: Date.now() });
  }
  const restrictToKnown = groups.size > 0;

  for (const session of sessions) {
    const workspace = session.workspace.trim() || "未知工作区";
    const key = workspaceKey(workspace);
    // 归档视图仍要能找到“已从列表移除”的工作区里的归档会话（否则只能靠搜索）；
    // 活跃视图不因归档会话把整个工作区重新顶回来。
    if (restrictToKnown && !groups.has(key) && session.archived !== true) continue;
    const haystack = `${session.title} ${workspace} ${agentNames?.[session.agentId] ?? ""}`.toLowerCase();
    if (search && !haystack.includes(search)) continue;
    const group = groups.get(key) ?? { key, workspace, sessions: [] };
    if (recentByKey.get(key)?.missing) group.missing = true;
    if (session.workspaceMissing) group.missing = true;
    group.sessions.push(session);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    group.sessions.sort((left, right) => (Number(right.pinned ?? false) - Number(left.pinned ?? false)) || right.modifiedAt - left.modifiedAt);
  }

  // 搜索时隐藏完全无匹配的空工作区（有会话的组已经按 haystack 过滤过）。
  for (const [key, group] of [...groups]) {
    if (!search) continue;
    if (group.sessions.length > 0) continue;
    if (group.workspace.toLowerCase().includes(search)) continue;
    groups.delete(key);
  }

  /**
   * 分组排序取组内**真正的**最新活动，而不是排序后的第一行。
   *
   * 置顶项排第一后 `sessions[0]` 就是那条**旧的**置顶话题 —— 旧实现拿它当分组的
   * 时间戳，于是「置顶一个老话题」会把整个工作区分组往列表下方拖（刷新后该组跳到
   * 后面，别的工作区的新会话跑到它上面）。分组的时间语义应该是「这个工作区最近活动
   * 到什么时候」，置顶只影响组内行序，不该影响组的排名。
   */
  const latestActivity = (group: SessionWorkspaceGroup): number => group.sessions.reduce((latest, session) => Math.max(latest, session.modifiedAt), 0);

  return [...groups.values()].sort((left, right) =>
    Math.max(latestActivity(right), right.openedAt ?? 0) - Math.max(latestActivity(left), left.openedAt ?? 0)
  );
}

export interface SidebarWorkspaceGroupSection {
  group: WorkspaceGroup;
  /** 分组级会话（anchor = `group.homeWorkspace`）。 */
  groupHomeSessions: SessionSummary[];
  /** 组内各成员工作区（按组内顺序排列；即使跌出 recentWorkspaces 仍保留）。 */
  memberWorkspaces: SessionWorkspaceGroup[];
  /** 分组下所有会话总数（分组会话 + 成员工作区会话）。 */
  totalSessions: number;
  /** 本分组（含分组会话或任一成员仓）是否有运行中话题。 */
  hasRunning: boolean;
}

export interface SidebarWorkspaceLayout {
  groupedSections: SidebarWorkspaceGroupSection[];
  ungroupedWorkspaces: SessionWorkspaceGroup[];
}

/**
 * 将平铺的 `sessionGroups` 与 `workspaceGroups` 组装为侧栏的「分组 → 成员工作区 → 话题」结构：
 * - 未创建任何分组时，`groupedSections` 为空、`ungroupedWorkspaces` 原样返回（零变化）；
 * - 分组级会话（匹配 `group.homeWorkspace`）直接归拢到分组头下方，不再伪装成独立工作区；
 * - 搜索时同时匹配分组名/别名、成员工作区路径、会话标题与助手名。
 */
export function organizeWorkspaceGroupsForSidebar(
  sessionGroups: readonly SessionWorkspaceGroup[],
  workspaceGroups: readonly WorkspaceGroup[] | undefined,
  allSessions: readonly SessionSummary[],
  query = "",
  recentWorkspaces: readonly RecentWorkspace[] = [],
  agentNames?: Record<string, string>
): SidebarWorkspaceLayout {
  if (!workspaceGroups || workspaceGroups.length === 0) {
    return { groupedSections: [], ungroupedWorkspaces: [...sessionGroups] };
  }
  const search = query.trim().toLowerCase();
  const groupByKey = new Map<string, SessionWorkspaceGroup>();
  for (const item of sessionGroups) {
    groupByKey.set(normalizeWorkspaceGroupPathKey(item.workspace), item);
  }
  const recentByKey = new Map<string, RecentWorkspace>();
  for (const recent of recentWorkspaces) {
    recentByKey.set(normalizeWorkspaceGroupPathKey(recent.path), recent);
  }

  const sessionsByWs = new Map<string, SessionSummary[]>();
  for (const session of allSessions) {
    const k = normalizeWorkspaceGroupPathKey(session.workspace);
    const list = sessionsByWs.get(k) ?? [];
    list.push(session);
    sessionsByWs.set(k, list);
  }
  const sortSessions = (list: SessionSummary[]): SessionSummary[] =>
    [...list].sort((left, right) => (Number(right.pinned ?? false) - Number(left.pinned ?? false)) || right.modifiedAt - left.modifiedAt);

  const claimedKeys = new Set<string>();
  const groupedSections: SidebarWorkspaceGroupSection[] = [];

  for (const group of workspaceGroups) {
    const homeKey = group.homeWorkspace ? normalizeWorkspaceGroupPathKey(group.homeWorkspace) : undefined;
    if (homeKey) claimedKeys.add(homeKey);
    const groupMetaHit = !search
      || group.name.toLowerCase().includes(search)
      || group.aliases.some((alias) => alias.toLowerCase().includes(search))
      || (group.note?.toLowerCase().includes(search) ?? false);

    const rawHomeSessions = homeKey ? (sessionsByWs.get(homeKey) ?? []) : [];
    const homeSessions = sortSessions(
      search && !groupMetaHit
        ? rawHomeSessions.filter((s) => `${s.title} ${agentNames?.[s.agentId] ?? ""}`.toLowerCase().includes(search))
        : rawHomeSessions
    );

    const memberWorkspaces: SessionWorkspaceGroup[] = [];
    for (const memberPath of group.workspaces) {
      const memberKey = normalizeWorkspaceGroupPathKey(memberPath);
      claimedKeys.add(memberKey);
      const existing = groupByKey.get(memberKey);
      const rawMemberSessions = sessionsByWs.get(memberKey) ?? [];
      const memberPathHit = !search || groupMetaHit || memberPath.toLowerCase().includes(search);
      const filteredSessions = sortSessions(
        memberPathHit
          ? rawMemberSessions
          : rawMemberSessions.filter((s) => `${s.title} ${memberPath} ${agentNames?.[s.agentId] ?? ""}`.toLowerCase().includes(search))
      );
      if (search && !memberPathHit && filteredSessions.length === 0) continue;
      const recent = recentByKey.get(memberKey);
      memberWorkspaces.push({
        key: workspaceKey(memberPath),
        workspace: existing?.workspace ?? memberPath,
        sessions: filteredSessions,
        openedAt: existing?.openedAt ?? recent?.openedAt,
        missing: existing?.missing ?? recent?.missing
      });
    }

    if (search && !groupMetaHit && homeSessions.length === 0 && memberWorkspaces.length === 0) {
      continue;
    }

    const totalSessions = homeSessions.length + memberWorkspaces.reduce((sum, item) => sum + item.sessions.length, 0);
    const hasRunning = homeSessions.some((s) => s.runStatus === "running")
      || memberWorkspaces.some((m) => m.sessions.some((s) => s.runStatus === "running"));

    groupedSections.push({
      group,
      groupHomeSessions: homeSessions,
      memberWorkspaces,
      totalSessions,
      hasRunning
    });
  }

  const ungroupedWorkspaces: SessionWorkspaceGroup[] = [];
  for (const item of sessionGroups) {
    if (claimedKeys.has(normalizeWorkspaceGroupPathKey(item.workspace))) continue;
    if (!search) {
      ungroupedWorkspaces.push(item);
      continue;
    }
    if (item.workspace.toLowerCase().includes(search)) {
      ungroupedWorkspaces.push(item);
      continue;
    }
    const matchingSessions = item.sessions.filter((s) =>
      `${s.title} ${item.workspace} ${agentNames?.[s.agentId] ?? ""}`.toLowerCase().includes(search)
    );
    if (matchingSessions.length > 0) {
      ungroupedWorkspaces.push({ ...item, sessions: matchingSessions });
    }
  }

  return { groupedSections, ungroupedWorkspaces };
}
