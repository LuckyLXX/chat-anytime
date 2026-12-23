import type {
  AutomationRunRecord,
  AutomationTask,
  CalendarTodo,
  CalendarTodoPriority,
  PermissionRequest,
  PersonalDispatchRoute,
  QuestionRequest,
  RecentWorkspace,
  RuntimeSnapshot,
  SessionPaneSnapshot,
  SessionSummary
} from "../../../shared/protocol";
import { partitionWorkbenchRuns } from "../../../shared/automation";
import {
  countDueTodayCalendarTodos,
  shiftDateKey
} from "../../../shared/calendar-todo";
import { findPersonalRouteByWorkspace } from "../../../shared/personal";
import { isAutomationSessionSummary, isPersonalSessionSummary } from "../../../shared/session-origin";
import { workspaceDisplayName } from "./automation-task-view";
import { workspaceKey } from "./session-groups";
import {
  collectTeamBlockers,
  collectUnreadSessionNotices,
  enrichPermissionInboxItem,
  enrichQuestionInboxItem,
  type UnifiedInboxSelection
} from "./workbench-inbox";

const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

const PRIORITY_RANK: Record<CalendarTodoPriority, number> = {
  high: 0,
  medium: 1,
  low: 2
};

export type DigestDecisionKind =
  | "permission"
  | "question"
  | "team-blocker"
  | "run-attention"
  | "run-review"
  | "session-failed";

export interface DigestDecisionItem {
  key: string;
  kind: DigestDecisionKind;
  badge: string;
  tone: "danger" | "warning";
  rank: number;
  title: string;
  meta: string;
  workspace?: string;
  timestamp: number;
  selection: UnifiedInboxSelection;
}

export interface DigestTodosSummary {
  dueTodayCount: number;
  unscheduledCount: number;
  items: CalendarTodo[];
  totalUpcoming: number;
}

export interface DigestWorkspaceItem {
  key: string;
  workspace: string;
  label: string;
  running: boolean;
  latestSession?: SessionSummary;
  sessionCount: number;
  decisionCount: number;
  dueTodoCount: number;
  lastActiveAt: number;
}

export function resolveWorkspaceLabel(ws: string | undefined, routes: readonly PersonalDispatchRoute[]): string {
  if (!ws) return "";
  const route = findPersonalRouteByWorkspace(routes, ws);
  return route ? route.name : (workspaceDisplayName(ws) ?? ws);
}

/** 根据本地时间返回中文时段问候与日期标题。 */
export function digestGreeting(now: number): { greeting: string; dateLabel: string } {
  const date = new Date(now);
  const hour = date.getHours();
  const greeting = hour >= 5 && hour < 11
    ? "早上好"
    : hour >= 11 && hour < 13
      ? "中午好"
      : hour >= 13 && hour < 18
        ? "下午好"
        : "晚上好";
  const dateLabel = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${WEEKDAY_CN[date.getDay()]}`;
  return { greeting, dateLabel };
}

/** 汇总所有需要用户拍板的跨来源紧急事项，并按优先级排序。 */
export function collectDigestDecisions({
  permissions,
  questions,
  snapshot,
  paneStates,
  parkedPanels,
  automation,
  runs,
  agentNames,
  personalRoutes,
  dismissedKeys
}: {
  permissions: readonly PermissionRequest[];
  questions: readonly QuestionRequest[];
  snapshot: Pick<RuntimeSnapshot, "sessionId" | "sessionFile" | "workspace" | "agentId" | "agentName" | "team" | "sessions">;
  paneStates: Readonly<Record<string, SessionPaneSnapshot>>;
  parkedPanels: Readonly<Record<string, SessionPaneSnapshot>>;
  automation: readonly AutomationTask[];
  runs: readonly AutomationRunRecord[];
  agentNames: ReadonlyMap<string, string>;
  personalRoutes: readonly PersonalDispatchRoute[];
  dismissedKeys: ReadonlySet<string>;
}): {
  items: DigestDecisionItem[];
  counts: {
    permission: number;
    question: number;
    teamBlocker: number;
    runAttention: number;
    runReview: number;
    sessionFailed: number;
  };
  otherUnreadCount: number;
} {
  const sessions = snapshot.sessions;
  const permissionItems = permissions.map((req) => enrichPermissionInboxItem(req, sessions, agentNames));
  const questionItems = questions.map((req) => enrichQuestionInboxItem(req, sessions, agentNames));
  const teamBlockers = collectTeamBlockers({ snapshot, paneStates, parkedPanels, sessions, agentNames, dismissedKeys });
  const sessionNotices = collectUnreadSessionNotices({ sessions, agentNames, dismissedKeys });
  const failedSessions = sessionNotices.filter((item) => item.status === "failed");
  const completedSessionsCount = sessionNotices.length - failedSessions.length;
  const sortedRuns = [...runs].sort((left, right) => right.startedAt - left.startedAt);
  const partitions = partitionWorkbenchRuns(sortedRuns, automation);

  const items: DigestDecisionItem[] = [];

  for (const item of permissionItems) {
    const where = resolveWorkspaceLabel(item.workspace, personalRoutes);
    items.push({
      key: item.key,
      kind: "permission",
      badge: "权限审批",
      tone: "danger",
      rank: 0,
      title: item.title,
      meta: [item.agentName, where || item.sourceName].filter(Boolean).join(" · "),
      ...(item.workspace ? { workspace: item.workspace } : {}),
      timestamp: 0,
      selection: { kind: "permission", id: item.request.id }
    });
  }

  for (const item of questionItems) {
    const where = resolveWorkspaceLabel(item.workspace, personalRoutes);
    items.push({
      key: item.key,
      kind: "question",
      badge: "提问",
      tone: "warning",
      rank: 1,
      title: item.title,
      meta: [item.agentName, where || item.sourceName].filter(Boolean).join(" · "),
      ...(item.workspace ? { workspace: item.workspace } : {}),
      timestamp: 0,
      selection: { kind: "question", id: item.request.id }
    });
  }

  for (const item of teamBlockers) {
    const where = resolveWorkspaceLabel(item.workspace, personalRoutes);
    items.push({
      key: item.key,
      kind: "team-blocker",
      badge: "团队卡点",
      tone: "danger",
      rank: 2,
      title: `${item.member.name}${item.member.taskSubject ? `：${item.member.taskSubject}` : ""}`,
      meta: [item.sessionTitle, where].filter(Boolean).join(" · "),
      ...(item.workspace ? { workspace: item.workspace } : {}),
      timestamp: item.member.settlement?.at ?? 0,
      selection: { kind: "team-blocker", key: item.key }
    });
  }

  for (const run of partitions.attention) {
    const where = resolveWorkspaceLabel(run.workspace, personalRoutes);
    items.push({
      key: `run-attention:${run.id}`,
      kind: "run-attention",
      badge: "异常",
      tone: "danger",
      rank: 3,
      title: run.taskName,
      meta: [run.agentName, where].filter(Boolean).join(" · "),
      ...(run.workspace ? { workspace: run.workspace } : {}),
      timestamp: run.startedAt,
      selection: { kind: "run", id: run.id }
    });
  }

  for (const run of partitions.review) {
    const where = resolveWorkspaceLabel(run.workspace, personalRoutes);
    items.push({
      key: `run-review:${run.id}`,
      kind: "run-review",
      badge: "待验收",
      tone: "warning",
      rank: 4,
      title: run.taskName,
      meta: [run.agentName, where, run.changedFiles?.length ? `改动 ${run.changedFiles.length} 文件` : ""].filter(Boolean).join(" · "),
      ...(run.workspace ? { workspace: run.workspace } : {}),
      timestamp: run.startedAt,
      selection: { kind: "run", id: run.id }
    });
  }

  for (const notice of failedSessions) {
    const where = resolveWorkspaceLabel(notice.session.workspace, personalRoutes);
    items.push({
      key: notice.key,
      kind: "session-failed",
      badge: "会话失败",
      tone: "danger",
      rank: 5,
      title: notice.session.title,
      meta: [notice.agentName, where].filter(Boolean).join(" · "),
      ...(notice.session.workspace ? { workspace: notice.session.workspace } : {}),
      timestamp: notice.session.completedAt ?? notice.session.modifiedAt,
      selection: { kind: "session-done", key: notice.key }
    });
  }

  items.sort((left, right) => left.rank - right.rank || right.timestamp - left.timestamp);

  return {
    items,
    counts: {
      permission: permissionItems.length,
      question: questionItems.length,
      teamBlocker: teamBlockers.length,
      runAttention: partitions.attention.length,
      runReview: partitions.review.length,
      sessionFailed: failedSessions.length
    },
    otherUnreadCount: partitions.briefing.length + completedSessionsCount
  };
}

/** 筛出逾期、今日与未来 7 天内的未完成个人 Todo，按紧迫度排序并取前 5 条。 */
export function collectDigestTodos(
  todos: readonly CalendarTodo[],
  todayKey: string,
  limit = 5
): DigestTodosSummary {
  const weekEndKey = shiftDateKey(todayKey, 6);
  const dueTodayCount = countDueTodayCalendarTodos(todos, todayKey);
  let unscheduledCount = 0;
  const upcoming: CalendarTodo[] = [];

  for (const todo of todos) {
    if (todo.status !== "todo") continue;
    if (!todo.dueDate) {
      unscheduledCount += 1;
      continue;
    }
    if (todo.dueDate <= weekEndKey) {
      upcoming.push(todo);
    }
  }

  upcoming.sort((left, right) => {
    const leftDue = left.dueDate ?? "";
    const rightDue = right.dueDate ?? "";
    const leftUrgent = leftDue <= todayKey ? 0 : 1;
    const rightUrgent = rightDue <= todayKey ? 0 : 1;
    if (leftUrgent !== rightUrgent) return leftUrgent - rightUrgent;
    if (leftDue !== rightDue) return leftDue.localeCompare(rightDue);
    const leftTime = left.dueTime ?? "99:99";
    const rightTime = right.dueTime ?? "99:99";
    if (leftTime !== rightTime) return leftTime.localeCompare(rightTime);
    const priDiff = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
    if (priDiff !== 0) return priDiff;
    return right.updatedAt - left.updatedAt;
  });

  return {
    dueTodayCount,
    unscheduledCount,
    items: upcoming.slice(0, limit),
    totalUpcoming: upcoming.length
  };
}

/** 汇总最近活跃工作区（运行中优先），附带最新非自动化会话与待处理计数。 */
export function collectActiveWorkspaces({
  sessions,
  recentWorkspaces,
  decisions,
  todos,
  todayKey,
  personalRoutes,
  mainSessionPath,
  limit = 4
}: {
  sessions: readonly SessionSummary[];
  recentWorkspaces: readonly RecentWorkspace[];
  decisions: readonly DigestDecisionItem[];
  todos: readonly CalendarTodo[];
  todayKey: string;
  personalRoutes: readonly PersonalDispatchRoute[];
  mainSessionPath?: string;
  limit?: number;
}): DigestWorkspaceItem[] {
  const map = new Map<string, DigestWorkspaceItem>();

  const ensure = (rawWorkspace: string, lastActiveAt = 0): DigestWorkspaceItem => {
    const key = workspaceKey(rawWorkspace);
    const existing = map.get(key);
    if (existing) {
      if (lastActiveAt > existing.lastActiveAt) existing.lastActiveAt = lastActiveAt;
      return existing;
    }
    const created: DigestWorkspaceItem = {
      key,
      workspace: rawWorkspace,
      label: resolveWorkspaceLabel(rawWorkspace, personalRoutes),
      running: false,
      sessionCount: 0,
      decisionCount: 0,
      dueTodoCount: 0,
      lastActiveAt
    };
    map.set(key, created);
    return created;
  };

  for (const session of sessions) {
    if (!session.workspace?.trim()) continue;
    if (isAutomationSessionSummary(session)) continue;
    if (isPersonalSessionSummary(session, mainSessionPath)) continue;
    const entry = ensure(session.workspace, session.modifiedAt);
    entry.sessionCount += 1;
    if (session.runStatus === "running") entry.running = true;
    if (!entry.latestSession || session.modifiedAt > entry.latestSession.modifiedAt) {
      entry.latestSession = session;
    }
    if (session.modifiedAt > entry.lastActiveAt) entry.lastActiveAt = session.modifiedAt;
  }

  for (const recent of recentWorkspaces) {
    if (!recent.path?.trim() || recent.missing) continue;
    ensure(recent.path, recent.openedAt ?? 0);
  }

  for (const decision of decisions) {
    if (!decision.workspace?.trim()) continue;
    const entry = map.get(workspaceKey(decision.workspace));
    if (entry) entry.decisionCount += 1;
  }

  for (const todo of todos) {
    if (todo.status !== "todo" || !todo.dueDate || todo.dueDate > todayKey || !todo.workspace?.trim()) continue;
    const entry = map.get(workspaceKey(todo.workspace));
    if (entry) entry.dueTodoCount += 1;
  }

  return [...map.values()]
    .sort((left, right) => {
      if (left.running !== right.running) return left.running ? -1 : 1;
      return right.lastActiveAt - left.lastActiveAt;
    })
    .slice(0, limit);
}
