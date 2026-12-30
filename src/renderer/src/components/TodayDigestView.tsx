import { useMemo, useState, type ReactNode } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Folder,
  HelpCircle,
  Inbox,
  Key,
  Loader2,
  Sparkles,
  Sun,
  Users
} from "lucide-react";
import type {
  CalendarTodo,
  PermissionRequest,
  SessionSummary
} from "../../../shared/protocol";
import {
  formatDateKey,
  parseDateKey,
  shiftDateKey
} from "../../../shared/calendar-todo";
import { formatShortTime } from "../lib/automation-task-view";
import {
  collectActiveWorkspaces,
  collectDigestDecisions,
  collectDigestTodos,
  digestGreeting,
  resolveWorkspaceLabel,
  type DigestDecisionKind
} from "../lib/today-digest";
import type { UnifiedInboxSelection } from "../lib/workbench-inbox";
import { useDesktopStore } from "../store";

export interface TodayDigestViewProps {
  variant: "workbench" | "personal";
  permissions?: PermissionRequest[];
  onOpenInbox(selection?: UnifiedInboxSelection): void;
  onOpenCalendar(): void;
  onHandoffTodo?(todo: CalendarTodo): void;
  onOpenWorkspace(workspace: string, latestSession?: SessionSummary): void;
}

function decisionIcon(kind: DigestDecisionKind): ReactNode {
  if (kind === "permission") return <Key size={12} />;
  if (kind === "question") return <HelpCircle size={12} />;
  if (kind === "team-blocker") return <Users size={12} />;
  if (kind === "run-review") return <Sparkles size={12} />;
  return <AlertTriangle size={12} />;
}

function formatTodoWhen(todo: CalendarTodo, todayKey: string): string {
  if (!todo.dueDate) return "未排期";
  const tomorrowKey = shiftDateKey(todayKey, 1);
  let dayLabel = todo.dueDate;
  if (todo.dueDate === todayKey) {
    dayLabel = "今天";
  } else if (todo.dueDate === tomorrowKey) {
    dayLabel = "明天";
  } else {
    const parsed = parseDateKey(todo.dueDate);
    if (parsed) dayLabel = `${parsed.getMonth() + 1}/${parsed.getDate()}`;
  }
  return todo.dueTime ? `${dayLabel} ${todo.dueTime}` : dayLabel;
}

export function TodayDigestView({
  variant,
  permissions: permissionsProp,
  onOpenInbox,
  onOpenCalendar,
  onHandoffTodo,
  onOpenWorkspace
}: TodayDigestViewProps): ReactNode {
  const automation = useDesktopStore((state) => state.automation);
  const runs = useDesktopStore((state) => state.automationRuns);
  const queue = useDesktopStore((state) => state.automationQueue);
  const storePermissions = useDesktopStore((state) => state.permissions);
  const questions = useDesktopStore((state) => state.questions);
  const calendarTodos = useDesktopStore((state) => state.calendarTodos);
  const snapshot = useDesktopStore((state) => state.snapshot);
  const paneStates = useDesktopStore((state) => state.paneStates);
  const parkedPanels = useDesktopStore((state) => state.parkedPanels);
  const dismissedInboxKeys = useDesktopStore((state) => state.dismissedInboxKeys);
  const recentWorkspaces = useDesktopStore((state) => state.snapshot.recentWorkspaces);
  const settings = useDesktopStore((state) => state.settings);

  const [actionError, setActionError] = useState<string>();
  const permissions = permissionsProp ?? storePermissions;
  const now = Date.now();
  const todayKey = formatDateKey(now);
  const { greeting, dateLabel } = digestGreeting(now);

  const personalRoutes = useMemo(() => settings.personal?.routes ?? [], [settings.personal?.routes]);
  const agentNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const agent of settings.agents) names.set(agent.id, agent.name);
    return names;
  }, [settings.agents]);
  const dismissedSet = useMemo(() => new Set(dismissedInboxKeys), [dismissedInboxKeys]);

  const decisionData = useMemo(
    () => collectDigestDecisions({
      permissions,
      questions,
      snapshot,
      paneStates,
      parkedPanels,
      automation,
      runs,
      agentNames,
      personalRoutes,
      dismissedKeys: dismissedSet
    }),
    [permissions, questions, snapshot, paneStates, parkedPanels, automation, runs, agentNames, personalRoutes, dismissedSet]
  );

  const todosSummary = useMemo(
    () => collectDigestTodos(calendarTodos, todayKey),
    [calendarTodos, todayKey]
  );

  const activeWorkspaces = useMemo(
    () => collectActiveWorkspaces({
      sessions: snapshot.sessions,
      recentWorkspaces,
      decisions: decisionData.items,
      todos: calendarTodos,
      todayKey,
      personalRoutes,
      mainSessionPath: settings.personal?.mainSessionPath
    }),
    [snapshot.sessions, recentWorkspaces, decisionData.items, calendarTodos, todayKey, personalRoutes, settings.personal?.mainSessionPath]
  );

  const runningCount = queue.active.length;
  const decisionTotal = decisionData.items.length;
  const topDecisions = decisionData.items.slice(0, 3);
  const allClear = decisionTotal === 0 && todosSummary.dueTodayCount === 0 && runningCount === 0;

  const sourceChips = [
    decisionData.counts.permission > 0 ? `权限 ${decisionData.counts.permission}` : "",
    decisionData.counts.question > 0 ? `提问 ${decisionData.counts.question}` : "",
    decisionData.counts.teamBlocker > 0 ? `卡点 ${decisionData.counts.teamBlocker}` : "",
    decisionData.counts.runAttention > 0 ? `异常 ${decisionData.counts.runAttention}` : "",
    decisionData.counts.runReview > 0 ? `待验收 ${decisionData.counts.runReview}` : "",
    decisionData.counts.sessionFailed > 0 ? `失败 ${decisionData.counts.sessionFailed}` : ""
  ].filter(Boolean);

  function markTodoDone(todo: CalendarTodo): void {
    setActionError(undefined);
    void window.piDesktop.send({
      type: "calendar.todo.update",
      id: todo.id,
      patch: { status: "done" }
    }).catch((cause: unknown) => {
      setActionError(cause instanceof Error ? cause.message : "更新待办状态失败");
    });
  }

  return (
    <div
      className={`today-digest today-digest--${variant}`}
      data-digest-variant={variant}
      aria-label="今日驾驶舱"
    >
      <header className="today-digest-head">
        <div className="today-digest-greeting">
          <div className="today-digest-title-row">
            <Sun size={18} className="today-digest-sun" aria-hidden="true" />
            <h1>{greeting}</h1>
            <span className="today-digest-date">{dateLabel}</span>
          </div>
          <p className="today-digest-subtitle">
            {allClear
              ? "今日无阻塞事项，可以安心推进。"
              : `${decisionTotal} 项待拍板 · ${todosSummary.dueTodayCount} 条今日到期 Todo · ${runningCount} 个后台运行中`}
          </p>
        </div>

        <div className="today-digest-stats">
          <button
            type="button"
            className={`today-digest-stat${decisionTotal > 0 ? " is-warn" : ""}`}
            onClick={() => onOpenInbox()}
          >
            <Inbox size={13} />
            <span>待拍板 <b>{decisionTotal}</b></span>
          </button>
          <button
            type="button"
            className={`today-digest-stat${todosSummary.dueTodayCount > 0 ? " is-accent" : ""}`}
            onClick={onOpenCalendar}
          >
            <CalendarDays size={13} />
            <span>到期 Todo <b>{todosSummary.dueTodayCount}</b></span>
          </button>
          {runningCount > 0 && (
            <button
              type="button"
              className="today-digest-stat is-live"
              onClick={() => onOpenInbox()}
            >
              <Loader2 size={13} className="spinning" />
              <span>运行中 <b>{runningCount}</b></span>
            </button>
          )}
        </div>
      </header>

      {actionError && (
        <div className="today-digest-error" role="alert">
          <AlertCircle size={13} />
          <span>{actionError}</span>
        </div>
      )}

      <div className="today-digest-grid">
        <section className="today-digest-card" data-section="digest-decisions" aria-label="待我拍板">
          <header className="today-digest-card-head">
            <div className="today-digest-card-title">
              <Inbox size={14} />
              <strong>待我拍板</strong>
              {decisionTotal > 0 && <em className="today-digest-count is-warn">{decisionTotal}</em>}
            </div>
            <button type="button" className="today-digest-link" onClick={() => onOpenInbox()}>
              {decisionTotal > 3 || decisionData.otherUnreadCount > 0 ? "进入收件箱处理全部" : "查看收件箱"}
              <ArrowRight size={12} />
            </button>
          </header>

          {sourceChips.length > 0 && (
            <div className="today-digest-source-chips">
              {sourceChips.map((chip) => (
                <span key={chip} className="today-digest-source-chip">{chip}</span>
              ))}
            </div>
          )}

          {topDecisions.length === 0 ? (
            <div className="today-digest-empty">
              <CheckCircle2 size={18} className="tone-ok" />
              <span>所有待拍板事项已清空</span>
              <button type="button" className="today-digest-ghost-btn" onClick={() => onOpenInbox()}>
                查看收件箱
              </button>
            </div>
          ) : (
            <div className="today-digest-list">
              {topDecisions.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`today-digest-row is-${item.tone}`}
                  data-decision-kind={item.kind}
                  onClick={() => onOpenInbox(item.selection)}
                >
                  <span className={`today-digest-badge is-${item.tone}`}>
                    {decisionIcon(item.kind)}
                    {item.badge}
                  </span>
                  <span className="today-digest-row-main">
                    <strong>{item.title}</strong>
                    {item.meta ? <small>{item.meta}</small> : null}
                  </span>
                  <ArrowRight size={13} className="today-digest-row-arrow" aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="today-digest-card" data-section="digest-todos" aria-label="今日与本周 Todo">
          <header className="today-digest-card-head">
            <div className="today-digest-card-title">
              <CalendarDays size={14} />
              <strong>今日与本周 Todo</strong>
              {todosSummary.dueTodayCount > 0 && <em className="today-digest-count is-accent">{todosSummary.dueTodayCount} 今日</em>}
              {todosSummary.unscheduledCount > 0 && <span className="today-digest-meta-note">未排期 {todosSummary.unscheduledCount}</span>}
            </div>
            <button type="button" className="today-digest-link" onClick={onOpenCalendar}>
              打开日历排期
              <ArrowRight size={12} />
            </button>
          </header>

          {todosSummary.items.length === 0 ? (
            <div className="today-digest-empty">
              <CalendarDays size={18} />
              <span>未来 7 天暂无待办</span>
              <button type="button" className="today-digest-ghost-btn" onClick={onOpenCalendar}>
                去日历新建 Todo
              </button>
            </div>
          ) : (
            <div className="today-digest-list">
              {todosSummary.items.map((todo) => {
                const overdue = Boolean(todo.dueDate && todo.dueDate < todayKey);
                const where = resolveWorkspaceLabel(todo.workspace, personalRoutes);
                return (
                  <div key={todo.id} className={`today-digest-todo-row${overdue ? " is-overdue" : ""}`} data-todo-id={todo.id}>
                    <button
                      type="button"
                      className="today-digest-check"
                      aria-label={`完成待办：${todo.title}`}
                      title="标记完成"
                      onClick={() => markTodoDone(todo)}
                    >
                      <Check size={11} />
                    </button>
                    <span className={`today-digest-priority is-${todo.priority}`} aria-hidden="true" />
                    <div className="today-digest-todo-main">
                      <div className="today-digest-todo-title">
                        <strong title={todo.title}>{todo.title}</strong>
                        {overdue && <span className="today-digest-mini-tag is-danger">逾期</span>}
                        {todo.source === "ai" && <span className="today-digest-mini-tag is-ai">AI建</span>}
                      </div>
                      <small className="today-digest-todo-meta">
                        <span>{formatTodoWhen(todo, todayKey)}</span>
                        {where ? <span>· {where}</span> : null}
                      </small>
                    </div>
                    {onHandoffTodo && (
                      <button
                        type="button"
                        className="today-digest-handoff"
                        onClick={() => onHandoffTodo(todo)}
                      >
                        交给 AI
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <section className="today-digest-card today-digest-card--wide" data-section="digest-workspaces" aria-label="活跃工作区速览">
        <header className="today-digest-card-head">
          <div className="today-digest-card-title">
            <Folder size={14} />
            <strong>活跃工作区</strong>
          </div>
          <span className="today-digest-meta-note">
            {activeWorkspaces.length > 0 ? `最近 ${activeWorkspaces.length} 个项目` : ""}
          </span>
        </header>

        {activeWorkspaces.length === 0 ? (
          <div className="today-digest-empty compact">
            <span>暂无最近活跃的工作区</span>
          </div>
        ) : (
          <div className="today-digest-ws-grid">
            {activeWorkspaces.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`today-digest-ws-card${item.running ? " is-running" : ""}`}
                onClick={() => onOpenWorkspace(item.workspace, item.latestSession)}
              >
                <div className="today-digest-ws-head">
                  <span className="today-digest-ws-name">
                    <span className={`today-digest-ws-dot${item.running ? " running" : ""}`} aria-hidden="true" />
                    <strong title={item.workspace}>{item.label}</strong>
                  </span>
                  {item.lastActiveAt > 0 && (
                    <span className="today-digest-ws-time">{formatShortTime(item.lastActiveAt, now)}</span>
                  )}
                </div>
                <p className="today-digest-ws-topic" title={item.latestSession?.title ?? item.workspace}>
                  {item.latestSession ? item.latestSession.title : item.workspace}
                </p>
                <div className="today-digest-ws-foot">
                  <span>{item.sessionCount > 0 ? `${item.sessionCount} 个会话` : "打开工作区"}</span>
                  <div className="today-digest-ws-badges">
                    {item.running && <span className="today-digest-mini-tag is-live">运行中</span>}
                    {item.decisionCount > 0 && <span className="today-digest-mini-tag is-danger">待拍板 {item.decisionCount}</span>}
                    {item.dueTodoCount > 0 && <span className="today-digest-mini-tag is-accent">Todo {item.dueTodoCount}</span>}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export interface PersonalDigestStripProps {
  permissions?: PermissionRequest[];
  onOpenInbox(selection?: UnifiedInboxSelection): void;
  onOpenCalendar(): void;
  onOpenToday(): void;
}

/**
 * 个人主线对话顶部折叠简报条：与 `TodayDigestView` 共用同一份决策与待办数据源，
 * 默认折叠为 32px 单行汇总条；全部清零时自动隐藏，不抢占对话区。
 */
export function PersonalDigestStrip({
  permissions: permissionsProp,
  onOpenInbox,
  onOpenCalendar,
  onOpenToday
}: PersonalDigestStripProps): ReactNode {
  const automation = useDesktopStore((state) => state.automation);
  const runs = useDesktopStore((state) => state.automationRuns);
  const storePermissions = useDesktopStore((state) => state.permissions);
  const questions = useDesktopStore((state) => state.questions);
  const calendarTodos = useDesktopStore((state) => state.calendarTodos);
  const snapshot = useDesktopStore((state) => state.snapshot);
  const paneStates = useDesktopStore((state) => state.paneStates);
  const parkedPanels = useDesktopStore((state) => state.parkedPanels);
  const dismissedInboxKeys = useDesktopStore((state) => state.dismissedInboxKeys);
  const settings = useDesktopStore((state) => state.settings);

  const [expanded, setExpanded] = useState(false);
  const permissions = permissionsProp ?? storePermissions;
  const todayKey = formatDateKey(Date.now());

  const personalRoutes = useMemo(() => settings.personal?.routes ?? [], [settings.personal?.routes]);
  const agentNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const agent of settings.agents) names.set(agent.id, agent.name);
    return names;
  }, [settings.agents]);
  const dismissedSet = useMemo(() => new Set(dismissedInboxKeys), [dismissedInboxKeys]);

  const decisionData = useMemo(
    () => collectDigestDecisions({
      permissions,
      questions,
      snapshot,
      paneStates,
      parkedPanels,
      automation,
      runs,
      agentNames,
      personalRoutes,
      dismissedKeys: dismissedSet
    }),
    [permissions, questions, snapshot, paneStates, parkedPanels, automation, runs, agentNames, personalRoutes, dismissedSet]
  );

  const todosSummary = useMemo(
    () => collectDigestTodos(calendarTodos, todayKey, 3),
    [calendarTodos, todayKey]
  );

  const decisionCount = decisionData.items.length;
  const dueTodayCount = todosSummary.dueTodayCount;
  const briefingCount = decisionData.otherUnreadCount;
  if (decisionCount === 0 && dueTodayCount === 0 && briefingCount === 0) {
    return null;
  }

  const urgentTodos = todosSummary.items.filter((todo) => Boolean(todo.dueDate && todo.dueDate <= todayKey));
  const previewDecisions = decisionData.items.slice(0, 3);
  const previewTodos = urgentTodos.slice(0, Math.max(0, 3 - previewDecisions.length));

  return (
    <div className={`personal-digest-strip${expanded ? " is-expanded" : ""}`} role="region" aria-label="今日驾驶舱简报">
      <div className="personal-digest-strip-bar">
        <button
          type="button"
          className="personal-digest-strip-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          title={expanded ? "收起今日简报明细" : "展开今日需拍板与到期事项"}
        >
          <Sun size={13} aria-hidden="true" />
          <span className="personal-digest-strip-label">今日简报</span>
          <span className="personal-digest-strip-chips">
            {decisionCount > 0 && (
              <span className="personal-digest-chip is-danger">需拍板 {decisionCount}</span>
            )}
            {dueTodayCount > 0 && (
              <span className="personal-digest-chip is-accent">今日待办 {dueTodayCount}</span>
            )}
            {briefingCount > 0 && (
              <span className="personal-digest-chip is-muted">未读简报 {briefingCount}</span>
            )}
          </span>
          {expanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
        </button>

        <div className="personal-digest-strip-actions">
          {decisionCount + briefingCount > 0 && (
            <button
              type="button"
              className="personal-digest-strip-link"
              onClick={() => onOpenInbox()}
            >
              <Inbox size={12} aria-hidden="true" />
              <span>收件箱</span>
            </button>
          )}
          {dueTodayCount > 0 && (
            <button
              type="button"
              className="personal-digest-strip-link"
              onClick={onOpenCalendar}
            >
              <CalendarDays size={12} aria-hidden="true" />
              <span>日历</span>
            </button>
          )}
          <button
            type="button"
            className="personal-digest-strip-link"
            onClick={onOpenToday}
          >
            <span>驾驶舱</span>
            <ArrowRight size={11} aria-hidden="true" />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="personal-digest-strip-body">
          {previewDecisions.map((item) => (
            <button
              key={item.key}
              type="button"
              className="personal-digest-strip-item"
              onClick={() => onOpenInbox(item.selection)}
            >
              <span className={`personal-digest-item-badge is-${item.tone}`}>
                {decisionIcon(item.kind)}
                <span>{item.badge}</span>
              </span>
              <span className="personal-digest-item-title">{item.title}</span>
              {item.meta && <span className="personal-digest-item-meta">{item.meta}</span>}
              <ArrowRight size={12} className="personal-digest-item-arrow" aria-hidden="true" />
            </button>
          ))}
          {previewTodos.map((todo) => (
            <button
              key={todo.id}
              type="button"
              className="personal-digest-strip-item"
              onClick={onOpenCalendar}
            >
              <span className="personal-digest-item-badge is-accent">
                <CalendarDays size={11} aria-hidden="true" />
                <span>{todo.dueDate && todo.dueDate < todayKey ? "逾期" : "今日"}</span>
              </span>
              <span className="personal-digest-item-title">{todo.title}</span>
              <span className="personal-digest-item-meta">{formatTodoWhen(todo, todayKey)}</span>
              <ArrowRight size={12} className="personal-digest-item-arrow" aria-hidden="true" />
            </button>
          ))}
          {previewDecisions.length === 0 && previewTodos.length === 0 && briefingCount > 0 && (
            <button
              type="button"
              className="personal-digest-strip-item"
              onClick={() => onOpenInbox()}
            >
              <span className="personal-digest-item-badge is-muted">
                <Inbox size={11} aria-hidden="true" />
                <span>未读简报</span>
              </span>
              <span className="personal-digest-item-title">有 {briefingCount} 条定时简报或已完成汇报待查阅</span>
              <ArrowRight size={12} className="personal-digest-item-arrow" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
