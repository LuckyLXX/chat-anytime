import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowRight,
  Bot,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Folder,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X
} from "lucide-react";
import type {
  AgentProfile,
  AutomationTask,
  CalendarTodo,
  CalendarTodoPriority
} from "../../../shared/protocol";
import {
  expandAutomationTasksForRange,
  formatDateKey,
  monthCalendarCells,
  parseDateKey,
  shiftDateKey,
  weekDaysContaining
} from "../../../shared/calendar-todo";
import { workspaceDisplayName } from "../lib/automation-task-view";
import { workspaceKey } from "../lib/session-groups";

const MONTH_WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;
const PRIORITY_LABEL: Record<CalendarTodoPriority, string> = {
  high: "高",
  medium: "中",
  low: "低"
};

interface TodoDraft {
  mode: "create" | "edit";
  id?: string;
  title: string;
  dueDate: string;
  dueTime: string;
  priority: CalendarTodoPriority;
  workspace: string;
  agentId: string;
  note: string;
}

export interface CalendarTodoViewProps {
  todos: readonly CalendarTodo[];
  automationTasks: readonly AutomationTask[];
  agents: readonly AgentProfile[];
  workspaces: readonly string[];
  defaultWorkspace?: string;
  onCreate(input: {
    title: string;
    dueDate?: string;
    dueTime?: string;
    priority: CalendarTodoPriority;
    workspace?: string;
    agentId?: string;
    note?: string;
  }): void;
  onUpdate(id: string, patch: {
    title?: string;
    dueDate?: string;
    dueTime?: string;
    priority?: CalendarTodoPriority;
    status?: "todo" | "done";
    workspace?: string;
    agentId?: string;
    note?: string;
  }): void;
  onDelete(id: string): void;
  onHandoffTodo?(todo: CalendarTodo): void;
}

function workspaceShort(ws?: string): string {
  if (!ws) return "";
  return workspaceDisplayName(ws) ?? ws.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) ?? ws;
}

export function CalendarTodoView({
  todos,
  automationTasks,
  agents,
  workspaces,
  defaultWorkspace = "",
  onCreate,
  onUpdate,
  onDelete,
  onHandoffTodo
}: CalendarTodoViewProps): ReactNode {
  const todayKey = formatDateKey(Date.now());
  const [viewMode, setViewMode] = useState<"week" | "month">("week");
  const [anchorDateKey, setAnchorDateKey] = useState(todayKey);
  const [selectedDateKey, setSelectedDateKey] = useState(todayKey);
  const [showCron, setShowCron] = useState(true);
  const [draft, setDraft] = useState<TodoDraft | null>(null);

  const visibleAgents = useMemo(() => agents.filter((agent) => !agent.archived), [agents]);
  const agentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agents) map.set(agent.id, agent.name);
    return map;
  }, [agents]);

  const uniqueWorkspaces = useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) {
      const trimmed = ws.trim();
      if (!trimmed) continue;
      const key = workspaceKey(trimmed);
      if (!map.has(key)) map.set(key, trimmed);
    }
    return [...map.values()];
  }, [workspaces]);

  const anchorDate = parseDateKey(anchorDateKey) ?? new Date();
  const weekDays = useMemo(() => weekDaysContaining(anchorDateKey, todayKey), [anchorDateKey, todayKey]);
  const monthCells = useMemo(
    () => monthCalendarCells(anchorDate.getFullYear(), anchorDate.getMonth(), todayKey),
    [anchorDate, todayKey]
  );

  const rangeBounds = useMemo(() => {
    if (viewMode === "week") {
      return { start: weekDays[0]!.dateKey, end: weekDays[6]!.dateKey };
    }
    const dated = monthCells.filter((cell): cell is { dateKey: string; dayNumber: number; isToday: boolean } => Boolean(cell.dateKey));
    return { start: dated[0]!.dateKey, end: dated[dated.length - 1]!.dateKey };
  }, [viewMode, weekDays, monthCells]);

  const cronByDate = useMemo(
    () => (showCron ? expandAutomationTasksForRange(automationTasks, rangeBounds.start, rangeBounds.end) : {}),
    [showCron, automationTasks, rangeBounds.start, rangeBounds.end]
  );

  const todosByDate = useMemo(() => {
    const map = new Map<string, CalendarTodo[]>();
    for (const todo of todos) {
      if (!todo.dueDate) continue;
      const list = map.get(todo.dueDate) ?? [];
      list.push(todo);
      map.set(todo.dueDate, list);
    }
    return map;
  }, [todos]);

  const backlogTodos = useMemo(
    () => todos.filter((todo) => !todo.dueDate && todo.status === "todo"),
    [todos]
  );

  const selectedDayTodos = todosByDate.get(selectedDateKey) ?? [];
  const selectedDayCrons = cronByDate[selectedDateKey] ?? [];

  const periodTitle = viewMode === "week"
    ? `${weekDays[0]!.shortLabel} – ${weekDays[6]!.shortLabel}`
    : `${anchorDate.getFullYear()} 年 ${anchorDate.getMonth() + 1} 月`;

  const stepPeriod = (direction: -1 | 1): void => {
    if (viewMode === "week") {
      setAnchorDateKey((current) => shiftDateKey(current, direction * 7));
      return;
    }
    const d = parseDateKey(anchorDateKey) ?? new Date();
    const next = new Date(d.getFullYear(), d.getMonth() + direction, 1);
    setAnchorDateKey(formatDateKey(next));
  };

  const openCreateModal = (dueDate?: string): void => {
    setDraft({
      mode: "create",
      title: "",
      dueDate: dueDate ?? selectedDateKey,
      dueTime: "",
      priority: "medium",
      workspace: defaultWorkspace,
      agentId: "",
      note: ""
    });
  };

  const openEditModal = (todo: CalendarTodo): void => {
    setDraft({
      mode: "edit",
      id: todo.id,
      title: todo.title,
      dueDate: todo.dueDate ?? "",
      dueTime: todo.dueTime ?? "",
      priority: todo.priority,
      workspace: todo.workspace ?? "",
      agentId: todo.agentId ?? "",
      note: todo.note ?? ""
    });
  };

  const submitDraft = (event: FormEvent): void => {
    event.preventDefault();
    if (!draft) return;
    const title = draft.title.trim();
    if (!title) return;
    if (draft.mode === "create") {
      onCreate({
        title,
        ...(draft.dueDate ? { dueDate: draft.dueDate } : {}),
        ...(draft.dueTime ? { dueTime: draft.dueTime } : {}),
        priority: draft.priority,
        ...(draft.workspace ? { workspace: draft.workspace } : {}),
        ...(draft.agentId ? { agentId: draft.agentId } : {}),
        ...(draft.note.trim() ? { note: draft.note.trim() } : {})
      });
      if (draft.dueDate) {
        setSelectedDateKey(draft.dueDate);
        setAnchorDateKey(draft.dueDate);
      }
    } else if (draft.id) {
      onUpdate(draft.id, {
        title,
        dueDate: draft.dueDate,
        dueTime: draft.dueTime,
        priority: draft.priority,
        workspace: draft.workspace,
        agentId: draft.agentId,
        note: draft.note.trim()
      });
    }
    setDraft(null);
  };

  return (
    <div className="calendar-todo-view">
      <div className="calendar-todo-toolbar">
        <div className="calendar-todo-toolbar-left">
          <div className="calendar-todo-nav">
            <button type="button" className="calendar-todo-icon-btn" aria-label="上一周期" onClick={() => stepPeriod(-1)}>
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              className="calendar-todo-today-btn"
              onClick={() => {
                setAnchorDateKey(todayKey);
                setSelectedDateKey(todayKey);
              }}
            >
              今天
            </button>
            <button type="button" className="calendar-todo-icon-btn" aria-label="下一周期" onClick={() => stepPeriod(1)}>
              <ChevronRight size={14} />
            </button>
          </div>
          <strong className="calendar-todo-period">{periodTitle}</strong>
          <div className="calendar-todo-mode-switch" role="tablist" aria-label="日历视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "week"}
              className={viewMode === "week" ? "active" : ""}
              onClick={() => setViewMode("week")}
            >
              周视图
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "month"}
              className={viewMode === "month" ? "active" : ""}
              onClick={() => setViewMode("month")}
            >
              月视图
            </button>
          </div>
          <label className="calendar-todo-cron-toggle">
            <input
              type="checkbox"
              checked={showCron}
              onChange={(event) => setShowCron(event.target.checked)}
            />
            <span>叠放定时规则</span>
          </label>
        </div>

        <button type="button" className="workbench-primary-cta" onClick={() => openCreateModal(selectedDateKey)}>
          <Plus size={14} />新建 Todo
        </button>
      </div>

      <div className="calendar-todo-split">
        <div className="calendar-todo-grid-pane">
          {viewMode === "week" ? (
            <div className="calendar-week-grid">
              {weekDays.map((day) => {
                const dayTodos = todosByDate.get(day.dateKey) ?? [];
                const dayCrons = cronByDate[day.dateKey] ?? [];
                const selected = day.dateKey === selectedDateKey;
                return (
                  <div
                    key={day.dateKey}
                    className={`calendar-week-col${day.isToday ? " is-today" : ""}${selected ? " is-selected" : ""}`}
                    onClick={() => setSelectedDateKey(day.dateKey)}
                  >
                    <header className="calendar-week-col-head">
                      <div>
                        <strong>{day.weekdayLabel}</strong>
                        <span>{day.shortLabel}</span>
                        {day.isToday && <em>今</em>}
                      </div>
                      <button
                        type="button"
                        className="calendar-day-add-btn"
                        aria-label={`在 ${day.dateKey} 新建 Todo`}
                        onClick={(event) => {
                          event.stopPropagation();
                          openCreateModal(day.dateKey);
                        }}
                      >
                        <Plus size={12} />
                      </button>
                    </header>
                    <div className="calendar-week-col-body">
                      {dayTodos.map((todo) => (
                        <div key={todo.id} className={`calendar-todo-chip${todo.status === "done" ? " is-done" : ""}`}>
                          <label className="calendar-todo-chip-main" onClick={(event) => event.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={todo.status === "done"}
                              onChange={(event) => onUpdate(todo.id, { status: event.target.checked ? "done" : "todo" })}
                            />
                            <span>{todo.title}</span>
                          </label>
                          <div className="calendar-todo-chip-meta">
                            <i className={`calendar-prio-dot is-${todo.priority}`} />
                            {todo.dueTime && <span>{todo.dueTime}</span>}
                            {todo.source === "ai" && <em className="calendar-ai-tag">AI建</em>}
                            {todo.workspace && <span className="calendar-ws-tag">{workspaceShort(todo.workspace)}</span>}
                          </div>
                        </div>
                      ))}
                      {dayCrons.map((cron) => (
                        <div key={`${cron.taskId}-${day.dateKey}`} className="calendar-cron-chip">
                          <Clock size={10} />
                          <span>{`${cron.time} ${cron.taskName}`}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="calendar-month-wrap">
              <div className="calendar-month-weekdays">
                {MONTH_WEEKDAYS.map((label) => <span key={label}>{label}</span>)}
              </div>
              <div className="calendar-month-grid">
                {monthCells.map((cell, index) => {
                  if (!cell.dateKey) {
                    return <div key={`empty-${index}`} className="calendar-month-cell is-empty" />;
                  }
                  const dayTodos = todosByDate.get(cell.dateKey) ?? [];
                  const dayCrons = cronByDate[cell.dateKey] ?? [];
                  const selected = cell.dateKey === selectedDateKey;
                  return (
                    <button
                      key={cell.dateKey}
                      type="button"
                      className={`calendar-month-cell${cell.isToday ? " is-today" : ""}${selected ? " is-selected" : ""}`}
                      onClick={() => setSelectedDateKey(cell.dateKey!)}
                    >
                      <div className="calendar-month-cell-head">
                        <span className="calendar-month-day">{cell.dayNumber}</span>
                        {dayTodos.length > 0 && <em>{dayTodos.length}</em>}
                      </div>
                      <div className="calendar-month-cell-items">
                        {dayTodos.slice(0, 2).map((todo) => (
                          <span key={todo.id} className={`calendar-month-pill${todo.status === "done" ? " is-done" : ""}`}>
                            {todo.title}
                          </span>
                        ))}
                        {dayTodos.length > 2 && <span className="calendar-month-more">{`+${dayTodos.length - 2} 项`}</span>}
                        {dayCrons.length > 0 && <span className="calendar-month-cron">{`${dayCrons.length} 条定时`}</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <aside className="calendar-todo-side">
          <section className="calendar-day-detail">
            <header className="calendar-side-head">
              <div>
                <strong>
                  <CalendarDays size={13} />
                  {selectedDateKey === todayKey ? `${selectedDateKey.slice(5)} · 今天` : selectedDateKey}
                </strong>
                <span>{`${selectedDayTodos.length} 条 Todo · ${selectedDayCrons.length} 条定时`}</span>
              </div>
              <button type="button" className="automation-center-action compact" onClick={() => openCreateModal(selectedDateKey)}>
                <Plus size={12} />添加
              </button>
            </header>

            <div className="calendar-day-list">
              {selectedDayTodos.length === 0 && selectedDayCrons.length === 0 ? (
                <p className="calendar-side-empty">这一天还没有安排，点右上角添加或直接在对话中让 AI 创建。</p>
              ) : (
                <>
                  {selectedDayTodos.map((todo) => {
                    const assignedAgent = todo.agentId ? (agentNameById.get(todo.agentId) ?? todo.agentId) : undefined;
                    return (
                      <div key={todo.id} className={`calendar-detail-card${todo.status === "done" ? " is-done" : ""}`}>
                        <div className="calendar-detail-card-head">
                          <label>
                            <input
                              type="checkbox"
                              checked={todo.status === "done"}
                              onChange={(event) => onUpdate(todo.id, { status: event.target.checked ? "done" : "todo" })}
                            />
                            <strong>{todo.title}</strong>
                          </label>
                          <div className="calendar-detail-card-actions">
                            <button type="button" aria-label="编辑 Todo" onClick={() => openEditModal(todo)}>
                              <Pencil size={11} />
                            </button>
                            <button type="button" aria-label="删除 Todo" onClick={() => onDelete(todo.id)}>
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </div>
                        {todo.note && <p className="calendar-detail-note">{todo.note}</p>}
                        <div className="calendar-detail-meta">
                          <span className={`calendar-prio-label is-${todo.priority}`}>{`${PRIORITY_LABEL[todo.priority]}优`}</span>
                          {todo.dueTime && <span>{todo.dueTime}</span>}
                          {todo.source === "ai" && <span className="calendar-ai-tag"><Sparkles size={10} />AI建</span>}
                          {todo.workspace && <span className="calendar-meta-chip"><Folder size={10} />{workspaceShort(todo.workspace)}</span>}
                          {assignedAgent && <span className="calendar-meta-chip"><Bot size={10} />{assignedAgent}</span>}
                        </div>
                        {onHandoffTodo && todo.status !== "done" && (
                          <button type="button" className="calendar-handoff-btn" onClick={() => onHandoffTodo(todo)}>
                            <span>交给 AI 处理</span>
                            <ArrowRight size={11} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {selectedDayCrons.map((cron) => (
                    <div key={`side-${cron.taskId}-${selectedDateKey}`} className="calendar-cron-card">
                      <div className="calendar-cron-card-head">
                        <Clock size={12} />
                        <strong>{`${cron.time} · ${cron.taskName}`}</strong>
                      </div>
                      <span>{`${cron.kind === "cron" ? "周期定时规则" : "一次性定时任务"}${cron.workspace ? ` · ${workspaceShort(cron.workspace)}` : ""}`}</span>
                    </div>
                  ))}
                </>
              )}
            </div>
          </section>

          <section className="calendar-backlog">
            <header className="calendar-side-head compact">
              <strong>{`随时待办（${backlogTodos.length}）`}</strong>
              <button type="button" className="calendar-link-btn" onClick={() => openCreateModal("")}>+ 新增</button>
            </header>
            <div className="calendar-backlog-list">
              {backlogTodos.length === 0 ? (
                <p className="calendar-side-empty">暂无未排期事项</p>
              ) : (
                backlogTodos.map((todo) => (
                  <div key={todo.id} className="calendar-backlog-item">
                    <div className="calendar-backlog-main">
                      <strong>{todo.title}</strong>
                      <span>
                        {todo.source === "ai" ? "AI建 · " : ""}
                        {todo.workspace ? workspaceShort(todo.workspace) : "未绑工作区"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="automation-center-action compact"
                      onClick={() => onUpdate(todo.id, { dueDate: todayKey })}
                    >
                      排到今天
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          <p className="calendar-side-footnote">
            可在「设置 → 助手配置」按角色开关 <code>calendar_todo</code> 工具，对话中直接查/建日程。
          </p>
        </aside>
      </div>

      {draft && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setDraft(null)}>
          <form className="calendar-todo-dialog" onMouseDown={(event) => event.stopPropagation()} onSubmit={submitDraft}>
            <header className="calendar-todo-dialog-head">
              <h3>{draft.mode === "create" ? "新建个人 Todo" : "编辑个人 Todo"}</h3>
              <button type="button" className="icon-button" aria-label="关闭" onClick={() => setDraft(null)}>
                <X size={16} />
              </button>
            </header>
            <div className="calendar-todo-dialog-body">
              <label className="calendar-field">
                <span>标题</span>
                <input
                  autoFocus
                  required
                  placeholder="例如：评审登录鉴权中间件 PR"
                  value={draft.title}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                />
              </label>
              <div className="calendar-field-row">
                <label className="calendar-field">
                  <span>日期（留空进随时待办）</span>
                  <input
                    type="date"
                    value={draft.dueDate}
                    onChange={(event) => setDraft({ ...draft, dueDate: event.target.value })}
                  />
                </label>
                <label className="calendar-field">
                  <span>时间（可选）</span>
                  <input
                    type="time"
                    value={draft.dueTime}
                    onChange={(event) => setDraft({ ...draft, dueTime: event.target.value })}
                  />
                </label>
              </div>
              <div className="calendar-field-row">
                <label className="calendar-field">
                  <span>优先级</span>
                  <select
                    value={draft.priority}
                    onChange={(event) => setDraft({ ...draft, priority: event.target.value as CalendarTodoPriority })}
                  >
                    <option value="high">高</option>
                    <option value="medium">中</option>
                    <option value="low">低</option>
                  </select>
                </label>
                <label className="calendar-field">
                  <span>关联助手（可选）</span>
                  <select
                    value={draft.agentId}
                    onChange={(event) => setDraft({ ...draft, agentId: event.target.value })}
                  >
                    <option value="">自动（当前助手）</option>
                    {visibleAgents.map((agent) => (
                      <option key={agent.id} value={agent.id}>{agent.name}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="calendar-field">
                <span>关联工作区（可选）</span>
                <select
                  value={draft.workspace}
                  onChange={(event) => setDraft({ ...draft, workspace: event.target.value })}
                >
                  <option value="">不指定工作区</option>
                  {uniqueWorkspaces.map((ws) => (
                    <option key={workspaceKey(ws)} value={ws}>{workspaceShort(ws)}</option>
                  ))}
                </select>
              </label>
              <label className="calendar-field">
                <span>备注（交给 AI 处理时会一并带入）</span>
                <textarea
                  rows={3}
                  placeholder="可选补充背景或验收要点…"
                  value={draft.note}
                  onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                />
              </label>
            </div>
            <footer className="calendar-todo-dialog-foot">
              <button type="button" className="secondary-button" onClick={() => setDraft(null)}>取消</button>
              <button type="submit" className="primary-button">保存到日历</button>
            </footer>
          </form>
        </div>
      )}
    </div>
  );
}
