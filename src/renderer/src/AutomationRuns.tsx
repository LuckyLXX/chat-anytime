// 自动化运行记录列表：支持全角色筛选、活跃并发置顶、清洗摘要展示与就地预览选中。
// 数据源 store.automationRuns（automation-runs 全量替换）+ store.automationQueue.active（多路并发运行中）。

import { CheckCircle2, CheckCheck, ChevronDown, CircleSlash, CircleStop, Clock, ExternalLink, Loader2, MessageSquare, Users, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AutomationRunRecord, DesktopSettings } from "../../shared/protocol";
import { plainTextAutomationPreview } from "../../shared/automation";
import { workspaceDisplayName } from "./lib/automation-task-view";
import { useDesktopStore } from "./store";

export interface AutomationRunsHighlight {
  runId: string;
  at: number;
}

export interface AutomationRunsProps {
  settings: DesktopSettings;
  /** 激活会话的助手 id（快照 agentId）；缺省读 store 快照。 */
  activeAgentId?: string;
  /** toast「查看结果」直达信号：切到本视图后滚动+描边高亮该条（描边 2s 后消隐）。 */
  highlight?: AutomationRunsHighlight;
  /** 进入完整会话后通知宿主收起覆盖页。 */
  onOpenSession: () => void;
  /** 就地预览选中回调：提供时点击行选中预览，行尾图标按钮直接打开完整会话。 */
  selectedRunId?: string;
  onSelectRun?: (run: AutomationRunRecord) => void;
  /** 紧凑形态（仅保留全部/成功/失败）。 */
  compact?: boolean;
  /** 宿主选中的任务：进入运行记录时默认把任务筛选切到它。 */
  initialTaskFilter?: string;
  /** 隐藏任务下拉（已在任务详情内按单任务展示时）。 */
  hideTaskFilter?: boolean;
}

type StatusFilter = "all" | "ok" | "error" | "aborted" | "skipped" | "delivered";

function pad2(value: number): string {
  return `${value}`.padStart(2, "0");
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 用时：少于 1 分钟显示秒（12s），否则 1m32s / 2m。 */
export function formatRunDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest > 0 ? `${minutes}m${pad2(rest)}s` : `${minutes}m`;
}

/** 日期分组标签：今天 / 昨天 / 更早显示完整日期（本地时区）。 */
function dayLabel(ts: number): string {
  const date = new Date(ts);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const startOfThatDay = new Date(date);
  startOfThatDay.setHours(0, 0, 0, 0);
  const diffDays = Math.round((startOfToday.getTime() - startOfThatDay.getTime()) / 86_400_000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 按日期分组（保持出现顺序：运行倒序时今天在前），返回有序 [label, runs] 数组。 */
function groupByDay(runs: AutomationRunRecord[]): [string, AutomationRunRecord[]][] {
  const groups = new Map<string, AutomationRunRecord[]>();
  for (const run of runs) {
    const label = dayLabel(run.startedAt);
    const bucket = groups.get(label) ?? [];
    bucket.push(run);
    groups.set(label, bucket);
  }
  return [...groups.entries()];
}

/** 提取行内可读摘要（清洗 HTML 标签，不泄露原始 div/style 源码）。 */
export function runSummaryLine(run: AutomationRunRecord): string | undefined {
  if (run.status === "error") return run.error?.trim() || undefined;
  if (run.status === "aborted") return run.error?.trim() || undefined;
  if (run.status === "skipped") return run.skipReason?.trim() || undefined;
  if (!run.preview) return undefined;
  const cleaned = plainTextAutomationPreview(run.preview, 140);
  return cleaned || undefined;
}

export function AutomationRuns({
  settings,
  activeAgentId,
  highlight,
  onOpenSession,
  selectedRunId,
  onSelectRun,
  compact = false,
  initialTaskFilter,
  hideTaskFilter = false
}: AutomationRunsProps): ReactNode {
  const runs = useDesktopStore((state) => state.automationRuns);
  const automation = useDesktopStore((state) => state.automation);
  const automationRun = useDesktopStore((state) => state.automationRun);
  const automationQueue = useDesktopStore((state) => state.automationQueue);
  const snapshotAgentId = useDesktopStore((state) => state.snapshot.agentId);
  const currentAgentId = activeAgentId ?? snapshotAgentId;
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [taskFilter, setTaskFilter] = useState<string>(initialTaskFilter ?? "all");
  const [highlightRunId, setHighlightRunId] = useState<string | undefined>(undefined);
  const panelRef = useRef<HTMLDivElement>(null);

  const highlightAt = highlight?.at;
  useEffect(() => {
    if (!highlight) return;
    setHighlightRunId(highlight.runId);
    const frame = requestAnimationFrame(() => {
      const element = panelRef.current?.querySelector<HTMLElement>(`[data-run-id="${CSS.escape(highlight.runId)}"]`);
      element?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    const timer = setTimeout(() => setHighlightRunId(undefined), 2000);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- highlight 仅用于读取，at 唯一驱动
  }, [highlightAt]);

  useEffect(() => {
    if (initialTaskFilter) setTaskFilter(initialTaskFilter);
  }, [initialTaskFilter]);

  const taskOptions = useMemo(() => {
    return automation
      .filter((task) => task.id === initialTaskFilter || runs.some((run) => run.taskId === task.id))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      .map((task) => ({ id: task.id, name: task.name, agentId: task.agentId, agentName: settings.agents.find((agent) => agent.id === task.agentId)?.name ?? task.agentId }));
  }, [automation, runs, settings.agents, initialTaskFilter]);

  const filtered = useMemo(() => {
    return runs.filter((run) => {
      if (statusFilter !== "all" && run.status !== statusFilter) return false;
      if (taskFilter !== "all" && run.taskId !== taskFilter) return false;
      return true;
    });
  }, [runs, statusFilter, taskFilter]);

  const groups = useMemo(() => groupByDay(filtered), [filtered]);
  const activeEntries = useMemo(() => {
    const filteredActive = taskFilter === "all"
      ? automationQueue.active
      : automationQueue.active.filter((item) => item.taskId === taskFilter);
    if (filteredActive.length > 0) return filteredActive;
    if (automationRun?.status === "running" && (taskFilter === "all" || automationRun.id === taskFilter)) {
      return [{
        taskId: automationRun.id,
        taskName: automationRun.taskName ?? "定时任务",
        agentId: currentAgentId,
        agentName: settings.agents.find((a) => a.id === currentAgentId)?.name ?? currentAgentId,
        trigger: "cron" as const,
        startedAt: automationRun.at,
        attempt: 1,
        maxAttempts: 1
      }];
    }
    return [];
  }, [automationQueue.active, automationRun, taskFilter, currentAgentId, settings.agents]);

  const filteredCount = filtered.length + activeEntries.length;

  function send(command: Parameters<typeof window.piDesktop.send>[0]): void { void window.piDesktop.send(command); }

  function openRun(run: AutomationRunRecord): void {
    if (run.status === "skipped" || !run.sessionId) return;
    send({ type: "automation.run.open", runId: run.id });
    onOpenSession();
  }

  function outcomeText(run: AutomationRunRecord): string {
    if (run.status === "skipped") return "未运行";
    if (run.status === "delivered") return "已投递";
    const status = run.status === "ok" ? "成功" : run.status === "aborted" ? "已中止" : run.timedOut ? "超时" : "失败";
    return `${status} · 用时 ${formatRunDuration(run.durationMs)}`;
  }

  return (
    <div className={`automation-runs${compact ? " compact" : ""}`} ref={panelRef}>
      <div className="automation-runs-toolbar">
        <div className="automation-filter-tabs" role="tablist" aria-label="运行状态筛选">
          <button type="button" className={statusFilter === "all" ? "active" : ""} role="tab" aria-selected={statusFilter === "all"} onClick={() => setStatusFilter("all")}>全部</button>
          <button type="button" className={statusFilter === "ok" ? "active" : ""} role="tab" aria-selected={statusFilter === "ok"} onClick={() => setStatusFilter("ok")}>成功</button>
          <button type="button" className={statusFilter === "error" ? "active" : ""} role="tab" aria-selected={statusFilter === "error"} onClick={() => setStatusFilter("error")}>失败</button>
          {!compact && <><button type="button" className={statusFilter === "aborted" ? "active" : ""} role="tab" aria-selected={statusFilter === "aborted"} onClick={() => setStatusFilter("aborted")}>已中止</button>
          <button type="button" className={statusFilter === "skipped" ? "active" : ""} role="tab" aria-selected={statusFilter === "skipped"} onClick={() => setStatusFilter("skipped")}>已跳过</button>
          <button type="button" className={statusFilter === "delivered" ? "active" : ""} role="tab" aria-selected={statusFilter === "delivered"} onClick={() => setStatusFilter("delivered")}>已投递</button></>}
        </div>
        {!compact && !hideTaskFilter && <label className="automation-runs-task-filter" aria-label="任务筛选"><span>任务</span>
          <select value={taskFilter} onChange={(event) => setTaskFilter(event.target.value)}>
            <option value="all">全部任务</option>
            {taskOptions.map((task) => <option key={task.id} value={task.id}>{task.name}{task.agentName !== task.agentId ? ` · ${task.agentName}` : ""}</option>)}
          </select>
          <ChevronDown size={12} className="automation-runs-task-chevron" aria-hidden="true" />
        </label>}
        {!compact && <span className="automation-runs-count">共 {filteredCount} 条 · 保留最近 200 条</span>}
      </div>

      {activeEntries.map((entry) => (
        <div className="automation-runs-row running" key={`live-${entry.taskId}`} data-role="automation-running" aria-live="polite">
          <div className="automation-runs-row-line">
            <span className="automation-runs-status running"><Loader2 size={14} className="spinning" /></span>
            <strong>{entry.taskName}</strong>
            <span className="automation-runs-running-since">运行中 · {formatTime(entry.startedAt)} 起</span>
          </div>
        </div>
      ))}

      {groups.length === 0
        ? <div className="automation-empty">
            <Clock size={22} />
            <strong>{activeEntries.length > 0 ? "没有匹配的运行记录" : "还没有运行记录"}</strong>
            <p>{activeEntries.length > 0 ? "换个筛选条件试试。" : "任务下一次触发或派发后会出现在这里，点击即可就地查看执行摘要与转写。"}</p>
          </div>
        : <div className="automation-runs-groups">
            {groups.map(([label, dayRuns]) => (
              <section className="automation-runs-group" key={label}>
                <header className="automation-runs-group-head"><strong>{label}</strong><span>{dayRuns.length} 条</span></header>
                <div className="automation-runs-list">
                  {dayRuns.map((run) => {
                    const canOpen = run.status !== "skipped" && Boolean(run.sessionId);
                    const clickable = Boolean(onSelectRun) || canOpen;
                    const crossRole = run.agentId !== currentAgentId;
                    const summary = runSummaryLine(run);
                    const where = workspaceDisplayName(run.workspace);
                    const isSelected = selectedRunId === run.id;
                    return (
                      <div
                        className={`automation-runs-row ${run.status}${clickable ? " clickable" : " static"}${isSelected ? " selected" : ""}${highlightRunId === run.id ? " highlight" : ""}`}
                        key={run.id}
                        data-run-id={run.id}
                        role={clickable ? "button" : undefined}
                        tabIndex={clickable ? 0 : undefined}
                        title={onSelectRun
                          ? "点击就地查看运行摘要与对话记录"
                          : canOpen
                            ? (crossRole ? "打开会话（将切换到该运行所属角色）" : "打开该运行的会话")
                            : run.status === "skipped" ? (run.skipReason ?? "本轮未运行") : undefined}
                        onClick={clickable ? () => {
                          if (onSelectRun) onSelectRun(run);
                          else openRun(run);
                        } : undefined}
                        onKeyDown={clickable ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            if (onSelectRun) onSelectRun(run);
                            else openRun(run);
                          }
                        } : undefined}
                      >
                        <div className="automation-runs-row-line">
                          <span className={`automation-runs-status ${run.status}`} aria-hidden="true">{run.status === "ok" ? <CheckCircle2 size={14} /> : run.status === "aborted" ? <CircleStop size={14} /> : run.status === "skipped" ? <CircleSlash size={14} /> : run.status === "delivered" ? <CheckCheck size={14} /> : <XCircle size={14} />}</span>
                          <strong>{run.taskName}</strong>
                          {run.teamMode && <span className="automation-runs-chip" title="团队模式执行"><Users size={10} />团队</span>}
                          {run.trigger === "dispatch" && <span className="automation-runs-chip">派发</span>}
                          <span className="automation-runs-time">{formatTime(run.startedAt)}</span>
                          <span className={`automation-runs-duration ${run.status}`}>{outcomeText(run)}</span>
                          {canOpen && (onSelectRun ? (
                            <button
                              type="button"
                              className="automation-runs-open-btn"
                              title={crossRole ? "进入会话接管（将切换角色）" : "进入会话接管"}
                              aria-label="进入会话"
                              onClick={(event) => { event.stopPropagation(); openRun(run); }}
                            ><ExternalLink size={12} /></button>
                          ) : (
                            <MessageSquare size={13} className="automation-runs-open-icon" aria-hidden="true" />
                          ))}
                        </div>
                        {(summary || where || run.agentName) && (
                          <div className="automation-runs-row-sub">
                            <span className="automation-runs-meta-tag">{run.agentName}{where ? ` · ${where}` : ""}</span>
                            {summary && <span className={`automation-runs-summary ${run.status}`}>{summary}</span>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>}
    </div>
  );
}
