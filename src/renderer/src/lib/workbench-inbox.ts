import type {
  PermissionRequest,
  QuestionRequest,
  RuntimeSnapshot,
  SessionPaneSnapshot,
  SessionSummary,
  TeamMemberSummary,
  TeamSnapshot
} from "../../../shared/protocol";
import { isAutomationSessionSummary } from "../../../shared/session-origin";

export type InboxSourceFilter = "all" | "decision" | "automation" | "session";

export type UnifiedInboxItemKind =
  | "permission"
  | "question"
  | "team-blocker"
  | "session-done"
  | "run-attention"
  | "run-review"
  | "run-briefing";

export interface PermissionInboxItem {
  key: string;
  request: PermissionRequest;
  title: string;
  sourceName: string;
  workspace?: string;
  agentName: string;
  isDispatch: boolean;
  sessionId?: string;
  sessionPath?: string;
  sessionAgentId?: string;
}

export interface QuestionInboxItem {
  key: string;
  request: QuestionRequest;
  title: string;
  sourceName: string;
  workspace?: string;
  agentName: string;
  sessionPath?: string;
  sessionAgentId?: string;
}

export interface TeamBlockerItem {
  key: string;
  sessionId: string;
  sessionPath?: string;
  sessionTitle: string;
  workspace?: string;
  agentId?: string;
  agentName: string;
  member: TeamMemberSummary;
  team: TeamSnapshot;
}

export interface SessionNoticeItem {
  key: string;
  session: SessionSummary;
  agentName: string;
  status: "completed" | "failed" | "aborted";
}

export type UnifiedInboxSelection =
  | { kind: "permission"; id: string }
  | { kind: "question"; id: string }
  | { kind: "team-blocker"; key: string }
  | { kind: "session-done"; key: string }
  | { kind: "run"; id: string }
  | { kind: "live"; taskId: string }
  | { kind: "queued"; taskId: string };

/** 生成未读会话回执键：同一会话下次跑完产生新时间戳时自动重新浮出。 */
export function sessionNoticeKey(session: SessionSummary): string {
  return `session:${session.id}:${session.completedAt ?? session.modifiedAt}`;
}

/** 生成团队成员卡点键：同一成员在后续回合产生新状态时自动重新浮出。 */
export function teamBlockerKey(sessionId: string, member: TeamMemberSummary): string {
  return `team:${sessionId}:${member.name}:${member.settlement?.id ?? member.settlement?.at ?? member.error ?? member.status}`;
}

export function enrichPermissionInboxItem(
  request: PermissionRequest,
  sessions: readonly SessionSummary[],
  agentNames: ReadonlyMap<string, string>
): PermissionInboxItem {
  const dispatch = request.principal.dispatch;
  const sessionId = request.principal.sessionId ?? undefined;
  const session = sessionId ? sessions.find((item) => item.id === sessionId) : undefined;
  const workspace = dispatch?.workspace ?? session?.workspace;
  const agentId = session?.agentId;
  const agentName = dispatch?.agentName
    ?? (agentId ? agentNames.get(agentId) : undefined)
    ?? "助手";
  const sourceName = dispatch?.taskName ?? session?.title ?? "后台会话";
  const title = request.summary.trim() || `${request.toolName} 权限请求`;
  return {
    key: `permission:${request.id}`,
    request,
    title,
    sourceName,
    ...(workspace ? { workspace } : {}),
    agentName,
    isDispatch: Boolean(dispatch),
    ...(sessionId ? { sessionId } : {}),
    ...(session?.path ? { sessionPath: session.path } : {}),
    ...(session?.agentId ? { sessionAgentId: session.agentId } : {})
  };
}

export function enrichQuestionInboxItem(
  request: QuestionRequest,
  sessions: readonly SessionSummary[],
  agentNames: ReadonlyMap<string, string>
): QuestionInboxItem {
  const session = sessions.find((item) => item.id === request.sessionId);
  const firstPrompt = request.questions[0]?.text.trim();
  const agentName = session?.agentId ? (agentNames.get(session.agentId) ?? "助手") : "助手";
  return {
    key: `question:${request.id}`,
    request,
    title: firstPrompt || "等待你回答提问",
    sourceName: session?.title ?? "后台会话",
    ...(session?.workspace ? { workspace: session.workspace } : {}),
    agentName,
    ...(session?.path ? { sessionPath: session.path } : {}),
    ...(session?.agentId ? { sessionAgentId: session.agentId } : {})
  };
}

interface SnapshotCandidate {
  sessionId?: string;
  sessionFile?: string;
  workspace?: string;
  agentId?: string;
  agentName?: string;
  team?: TeamSnapshot;
}

export function collectTeamBlockers({
  snapshot,
  paneStates,
  parkedPanels,
  sessions,
  agentNames,
  dismissedKeys
}: {
  snapshot: Pick<RuntimeSnapshot, "sessionId" | "sessionFile" | "workspace" | "agentId" | "agentName" | "team">;
  paneStates: Readonly<Record<string, SessionPaneSnapshot>>;
  parkedPanels: Readonly<Record<string, SessionPaneSnapshot>>;
  sessions: readonly SessionSummary[];
  agentNames: ReadonlyMap<string, string>;
  dismissedKeys: ReadonlySet<string>;
}): TeamBlockerItem[] {
  const candidates: SnapshotCandidate[] = [
    snapshot,
    ...Object.values(paneStates),
    ...Object.values(parkedPanels)
  ];
  const seen = new Set<string>();
  const result: TeamBlockerItem[] = [];

  for (const candidate of candidates) {
    const team = candidate.team;
    const sessionId = candidate.sessionId;
    if (!team?.members?.length || !sessionId) continue;
    const session = sessions.find((item) => item.id === sessionId);
    for (const member of team.members) {
      const blocked = member.status === "failed" || member.settlement?.outcome === "failed";
      if (!blocked) continue;
      const dedupeId = `${sessionId}\0${member.name}`;
      if (seen.has(dedupeId)) continue;
      seen.add(dedupeId);
      const key = teamBlockerKey(sessionId, member);
      if (dismissedKeys.has(key)) continue;
      const workspace = candidate.workspace ?? session?.workspace;
      const agentId = candidate.agentId ?? session?.agentId;
      const agentName = candidate.agentName ?? (agentId ? agentNames.get(agentId) : undefined) ?? "助手";
      result.push({
        key,
        sessionId,
        ...(session?.path ? { sessionPath: session.path } : {}),
        sessionTitle: session?.title ?? "团队会话",
        ...(workspace ? { workspace } : {}),
        ...(agentId ? { agentId } : {}),
        agentName,
        member,
        team
      });
    }
  }

  return result;
}

/** 零分配原始计数器：供 App.tsx 订阅团队卡点数，避免流式渲染触发整树重渲染。 */
export function countTeamBlockersFromState(state: {
  snapshot: Pick<RuntimeSnapshot, "sessionId" | "team">;
  paneStates: Readonly<Record<string, Pick<SessionPaneSnapshot, "sessionId" | "team">>>;
  parkedPanels: Readonly<Record<string, Pick<SessionPaneSnapshot, "sessionId" | "team">>>;
  dismissedInboxKeys: readonly string[];
}): number {
  const dismissed = state.dismissedInboxKeys.length > 0 ? new Set(state.dismissedInboxKeys) : undefined;
  const seen = new Set<string>();
  let count = 0;

  const inspect = (candidate: Pick<SessionPaneSnapshot, "sessionId" | "team">): void => {
    const members = candidate.team?.members;
    const sessionId = candidate.sessionId;
    if (!members?.length || !sessionId) return;
    for (const member of members) {
      if (member.status !== "failed" && member.settlement?.outcome !== "failed") continue;
      const dedupeId = `${sessionId}\0${member.name}`;
      if (seen.has(dedupeId)) continue;
      seen.add(dedupeId);
      if (dismissed && dismissed.has(teamBlockerKey(sessionId, member))) continue;
      count += 1;
    }
  };

  inspect(state.snapshot);
  for (const pane of Object.values(state.paneStates)) inspect(pane);
  for (const parked of Object.values(state.parkedPanels)) inspect(parked);
  return count;
}

/** 收集未读的后台非自动化会话终态回执（看过后运行时自动清空 runStatus）。 */
export function collectUnreadSessionNotices({
  sessions,
  agentNames,
  dismissedKeys
}: {
  sessions: readonly SessionSummary[];
  agentNames: ReadonlyMap<string, string>;
  dismissedKeys: ReadonlySet<string>;
}): SessionNoticeItem[] {
  const items: SessionNoticeItem[] = [];
  for (const session of sessions) {
    if (isAutomationSessionSummary(session)) continue;
    const status = session.runStatus;
    if (status !== "completed" && status !== "failed" && status !== "aborted") continue;
    const key = sessionNoticeKey(session);
    if (dismissedKeys.has(key)) continue;
    items.push({
      key,
      session,
      agentName: agentNames.get(session.agentId) ?? "助手",
      status
    });
  }
  items.sort((left, right) => {
    const lt = left.session.completedAt ?? left.session.modifiedAt;
    const rt = right.session.completedAt ?? right.session.modifiedAt;
    return rt - lt;
  });
  return items;
}

export function matchesSourceFilter(
  kind: UnifiedInboxItemKind,
  sourceFilter: InboxSourceFilter,
  isDispatchPermission = false
): boolean {
  if (sourceFilter === "all") return true;
  if (sourceFilter === "decision") {
    return kind === "permission"
      || kind === "question"
      || kind === "team-blocker"
      || kind === "run-attention"
      || kind === "run-review";
  }
  if (sourceFilter === "automation") {
    return kind === "run-attention"
      || kind === "run-review"
      || kind === "run-briefing"
      || (kind === "permission" && isDispatchPermission);
  }
  return kind === "session-done"
    || kind === "question"
    || kind === "team-blocker"
    || (kind === "permission" && !isDispatchPermission);
}

/** 统计全源收件箱的需关注/告警计数（普通已完成回执进收件箱但不点亮红点告警）。 */
export function countUnifiedInboxAttention({
  permissionCount,
  questionCount,
  teamBlockerCount,
  automationAttentionCount,
  failedSessionCount
}: {
  permissionCount: number;
  questionCount: number;
  teamBlockerCount: number;
  automationAttentionCount: number;
  failedSessionCount: number;
}): number {
  return permissionCount + questionCount + teamBlockerCount + automationAttentionCount + failedSessionCount;
}
