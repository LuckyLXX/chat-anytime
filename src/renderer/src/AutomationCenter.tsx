// 统一全页「任务工作台（Agent Workbench）」：
// - 任务看板（overview / runs 统一）：去聊天框化，聚焦四列异步工单流转（待执行 → 执行中 → 待验收 → 已归档）
//   与右侧交付验收抽屉（改动文件摘要 + 结论要点 + 一键验收归档 / 打回原会话续跑 / 完整转写）；
// - 定时规则（tasks）：周期与提醒规则管理 + 提示词/参数详情 + 7 天趋势 + 单任务运行回放；
// - 派发任务单（+ 派发任务单弹窗）：支持常用模板与多工作区一键批量并发派发。

import {
  AlertCircle,
  ArrowLeft,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleSlash,
  CircleStop,
  Clock,
  Cpu,
  ExternalLink,
  FileCode2,
  Folder,
  Key,
  Layers,
  Loader2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Undo2,
  Users,
  X,
  XCircle,
  Zap
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  AccessMode,
  AutomationActiveRun,
  AutomationDeliverableFile,
  AutomationDispatchInput,
  AutomationQueuedRun,
  AutomationReviewState,
  AutomationRunRecord,
  AutomationTask,
  DesktopSettings,
  ModelOption,
  ProviderOption
} from "../../shared/protocol";
import { formatAutomationNextRun, formatAutomationSchedule, isDispatchTask, nextAutomationRun, plainTextAutomationPreview } from "../../shared/automation";
import { humanCronLabel } from "./lib/automation-schedule";
import { AutomationDispatchDialog } from "./AutomationDispatchDialog";
import { AutomationForm } from "./AutomationSettings";
import { AutomationRuns, formatRunDuration, runSummaryLine, type AutomationRunsHighlight } from "./AutomationRuns";
import {
  AUTOMATION_LAST_RUN_LABEL,
  AUTOMATION_STATE_LABEL,
  automationTaskState,
  automationTaskStateRank,
  formatElapsed,
  formatShortTime,
  workspaceDisplayName,
  type AutomationTaskState
} from "./lib/automation-task-view";
import { workspaceKey } from "./lib/session-groups";
import type { Artifact } from "./lib/content";
import { TranscriptTimeline } from "./components/DelegationTranscript";
import { ExitWrap, useExitPresenceValue } from "./components/Presence";
import { useDesktopStore } from "./store";

export type AutomationCenterTab = "overview" | "tasks" | "runs";
type ActiveView = "overview" | "tasks";

export interface AutomationCenterProps {
  models: ModelOption[];
  providers: ProviderOption[];
  settings: DesktopSettings;
  workspacePath?: string;
  activeAgentId: string;
  initialTab?: AutomationCenterTab;
  initialTaskId?: string;
  highlight?: AutomationRunsHighlight;
  onClose(): void;
  /** 进入完整交互会话后由宿主收起工作台。 */
  onOpenSession(): void;
  /** 转写预览里点击产物时由宿主打开预览面板。 */
  onOpenArtifact?(artifact: Artifact): void;
}

type TaskFilter = "all" | "active" | "paused" | "dispatch";

type DrawerTarget =
  | { kind: "run"; run: AutomationRunRecord }
  | { kind: "live"; active: AutomationActiveRun }
  | { kind: "queued"; queued: AutomationQueuedRun };

const TASK_FILTERS: { value: TaskFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "启用中" },
  { value: "paused", label: "已暂停" },
  { value: "dispatch", label: "派发单" }
];

const ACCESS_LABEL: Record<AccessMode, string> = {
  full: "完全访问",
  workspace: "工作区访问",
  ask: "每次询问",
  "read-only": "只读"
};

const TRIGGER_LABEL: Record<AutomationRunRecord["trigger"], string> = {
  cron: "定时触发",
  manual: "手动 / 返工",
  dispatch: "任务派发"
};

const FILE_STATUS_LABEL: Record<AutomationDeliverableFile["status"], string> = {
  added: "新增",
  modified: "修改",
  deleted: "删除",
  renamed: "重命名"
};

const DAY_MS = 86_400_000;
const WEEKDAY_LABEL = ["日", "一", "二", "三", "四", "五", "六"] as const;

function normalizeView(tab?: AutomationCenterTab, initialTaskId?: string): ActiveView {
  if (tab === "tasks") return "tasks";
  if (tab === "overview" || tab === "runs") return "overview";
  return initialTaskId ? "tasks" : "overview";
}

/** 推导运行记录的看板验收态（兼容未写入 reviewState 的历史记录）。 */
export function effectiveReviewState(run: AutomationRunRecord): AutomationReviewState {
  if (run.reviewState) return run.reviewState;
  if (run.status === "skipped" || run.status === "delivered") return "approved";
  return "pending";
}

function taskScheduleSubtitle(task: AutomationTask, next: number | undefined, now: number): string {
  if (task.schedule.kind === "cron") {
    const base = humanCronLabel(task.schedule.cron);
    return next !== undefined ? `${base} · 下次 ${formatAutomationNextRun(next, now)}` : base;
  }
  if (isDispatchTask(task)) return "一次性派发单";
  return formatAutomationSchedule(task.schedule, now);
}

function taskFilterMatch(task: AutomationTask, state: AutomationTaskState, filter: TaskFilter): boolean {
  if (filter === "all") return !isDispatchTask(task);
  if (filter === "active") return !isDispatchTask(task) && (state === "running" || state === "queued" || state === "scheduled");
  if (filter === "paused") return !isDispatchTask(task) && (state === "paused" || state === "issue" || state === "completed");
  return isDispatchTask(task);
}

function weekTrend(taskRuns: readonly AutomationRunRecord[], taskId: string, now: number): { label: string; total: number; errors: number; today: boolean }[] {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  return Array.from({ length: 7 }, (_, index) => {
    const dayStart = startOfToday.getTime() - (6 - index) * DAY_MS;
    const dayEnd = dayStart + DAY_MS;
    const runs = taskRuns.filter((run) => run.taskId === taskId && run.startedAt >= dayStart && run.startedAt < dayEnd && run.status !== "skipped");
    const date = new Date(dayStart);
    return {
      label: index === 6 ? "今天" : `周${WEEKDAY_LABEL[date.getDay()]}`,
      total: runs.length,
      errors: runs.filter((run) => run.status === "error").length,
      today: index === 6
    };
  });
}

function ParamRow({ icon, label, value, title }: { icon: ReactNode; label: string; value: ReactNode; title?: string }): ReactNode {
  return <div className="automation-center-param" title={title}><span className="automation-center-param-icon">{icon}</span><span>{label}</span><b>{value}</b></div>;
}

/**
 * 交付验收与转写抽屉：
 * - 完结任务默认展示「交付摘要」（结论 + 改动文件清单 + 风险提示 + 任务要求），不用翻原始聊天泡泡；
 * - 一键切换「完整转写」查看实时或历史对话；
 * - 底部固定验收闭环动作：「验收通过（归档）」/「打回并补充要求（原会话续跑）」/「进入会话接管」。
 */
function ReviewDrawer({
  target,
  tasks,
  now,
  onOpenFullSession,
  onSelectTask,
  onRunTask,
  onStopTask,
  onCancelQueued,
  onApproveRun,
  onReopenReview,
  onRejectRun,
  onOpenArtifact,
  onClose,
  inline = false
}: {
  target: DrawerTarget;
  tasks: readonly AutomationTask[];
  now: number;
  onOpenFullSession(target: DrawerTarget): void;
  onSelectTask(taskId: string): void;
  onRunTask(task: AutomationTask): void;
  onStopTask(taskId: string, agentId: string): void;
  onCancelQueued(taskId: string): void;
  onApproveRun(runId: string): void;
  onReopenReview(runId: string): void;
  onRejectRun(runId: string, feedback: string): void;
  onOpenArtifact(artifact: Artifact): void;
  onClose?: () => void;
  inline?: boolean;
}): ReactNode {
  const isLive = target.kind === "live";
  const isQueued = target.kind === "queued";
  const isRun = target.kind === "run";

  const key = isRun
    ? target.run.id
    : isLive
      ? (target.active.sessionId ?? target.active.taskId)
      : undefined;
  const transcript = useDesktopStore((state) => (key ? state.automationTranscripts[key] : undefined));
  const transcriptError = useDesktopStore((state) => (key ? state.automationTranscriptErrors[key] : undefined));

  const targetRunId = isRun ? target.run.id : undefined;
  const targetSessionId = isRun ? target.run.sessionId : isLive ? target.active.sessionId : undefined;
  const targetAgentId = isRun ? target.run.agentId : isLive ? target.active.agentId : target.queued.agentId;

  const [drawerTab, setDrawerTab] = useState<"summary" | "transcript">(() => (isLive ? "transcript" : "summary"));
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectText, setRejectText] = useState("");

  useEffect(() => {
    setDrawerTab(isLive ? "transcript" : "summary");
    setRejectOpen(false);
    setRejectText("");
  }, [key, isLive, isQueued]);

  // 预拉转写：实时任务 2.5s 轮询，历史运行打开抽屉即预载以便切到「完整转写」零等待。
  useEffect(() => {
    if (isQueued || !key) return;
    if (isRun && (target.run.status === "skipped" || !target.run.sessionId)) return;
    const fetchTranscript = (): void => {
      if (targetRunId) {
        void window.piDesktop.send({ type: "automation.run.transcript", runId: targetRunId });
      } else if (targetSessionId) {
        void window.piDesktop.send({ type: "automation.run.transcript", sessionId: targetSessionId, agentId: targetAgentId });
      }
    };
    fetchTranscript();
    if (!isLive) return;
    const timer = window.setInterval(fetchTranscript, 2_500);
    return () => window.clearInterval(timer);
  }, [isQueued, isRun, isLive, key, targetRunId, targetSessionId, targetAgentId, target]);

  const taskId = isRun ? target.run.taskId : isLive ? target.active.taskId : target.queued.taskId;
  const taskName = isRun ? target.run.taskName : isLive ? target.active.taskName : target.queued.taskName;
  const agentName = isRun ? target.run.agentName : isLive ? target.active.agentName : target.queued.agentName;
  const agentId = targetAgentId;
  const workspace = isRun ? target.run.workspace : isLive ? target.active.workspace : target.queued.workspace;
  const startedAt = isRun ? target.run.startedAt : isLive ? target.active.startedAt : target.queued.enqueuedAt;
  const durationMs = isRun ? target.run.durationMs : isLive ? Math.max(0, now - target.active.startedAt) : Math.max(0, now - target.queued.enqueuedAt);
  const trigger = isRun ? target.run.trigger : isLive ? target.active.trigger : target.queued.trigger;
  const teamMode = isRun ? target.run.teamMode : isLive ? target.active.teamMode : false;
  const skillName = isRun ? target.run.skillName : isLive ? target.active.skillName : undefined;
  const round = isRun ? target.run.round : isLive ? target.active.round : target.queued.round;
  const feedback = isRun ? target.run.feedback : isLive ? target.active.feedback : target.queued.feedback;
  const modelId = isRun ? target.run.modelId : undefined;
  const linkedTask = tasks.find((item) => item.id === taskId);

  const reviewState = isRun ? effectiveReviewState(target.run) : undefined;
  const canOpenSession = isLive
    ? Boolean(target.active.sessionId)
    : isRun
      ? target.run.status !== "skipped" && Boolean(target.run.sessionId)
      : false;

  const statusTone = isLive
    ? "running"
    : isQueued
      ? "queued"
      : target.run.status === "error"
        ? "error"
        : reviewState === "pending"
          ? "review"
          : target.run.status;

  const statusLabel = isLive
    ? "后台执行中"
    : isQueued
      ? "队列等待"
      : target.run.status === "skipped"
        ? "已跳过"
        : target.run.timedOut
          ? "超时中止"
          : target.run.status === "error"
            ? "执行失败"
            : target.run.status === "aborted"
              ? "已中止"
              : reviewState === "pending"
                ? "待验收交付"
                : reviewState === "approved"
                  ? "已验收归档"
                  : AUTOMATION_LAST_RUN_LABEL[target.run.status as keyof typeof AUTOMATION_LAST_RUN_LABEL] ?? target.run.status;

  const fullSummary = isRun && target.run.preview ? plainTextAutomationPreview(target.run.preview, 1_200) : undefined;
  const changedFiles = isRun ? (target.run.changedFiles ?? []) : [];

  function refreshNow(): void {
    if (targetRunId) void window.piDesktop.send({ type: "automation.run.transcript", runId: targetRunId });
    else if (targetSessionId) void window.piDesktop.send({ type: "automation.run.transcript", sessionId: targetSessionId, agentId });
  }

  function submitReject(): void {
    if (!isRun) return;
    const trimmed = rejectText.trim();
    if (!trimmed) return;
    onRejectRun(target.run.id, trimmed);
    setRejectOpen(false);
    setRejectText("");
  }

  return (
    <section className={`workbench-drawer${inline ? " inline" : ""}`} aria-label="交付验收详情">
      <header className="workbench-drawer-head">
        <div className="workbench-drawer-top">
          <span className={`workbench-status-pill ${statusTone}`}>
            {isLive ? <Loader2 size={11} className="spinning" /> : isQueued ? <Clock size={11} /> : target.run.status === "error" ? <XCircle size={11} /> : target.run.status === "aborted" ? <CircleStop size={11} /> : target.run.status === "skipped" ? <CircleSlash size={11} /> : <CheckCircle2 size={11} />}
            {statusLabel}
          </span>
          {round && round > 1 ? <span className="workbench-round-pill">第 {round} 轮</span> : null}
          <h2 title={taskName}>{taskName}</h2>
          {canOpenSession && (
            <button type="button" className="automation-center-action icon-only" title="刷新转写" aria-label="刷新转写" onClick={refreshNow}>
              <RefreshCw size={12} />
            </button>
          )}
          {onClose && (
            <button type="button" className="automation-center-action icon-only" title="关闭详情" aria-label="关闭详情" onClick={onClose}>
              <X size={12} />
            </button>
          )}
        </div>

        <div className="workbench-inspector-meta">
          <span><Bot size={11} />{agentName}</span>
          {workspace && <span title={workspace}><Folder size={11} />{workspaceDisplayName(workspace)}</span>}
          <span><Clock size={11} />{formatShortTime(startedAt, now)}{durationMs > 0 ? ` · ${formatRunDuration(durationMs)}` : ""}</span>
          <span>{TRIGGER_LABEL[trigger]}</span>
          {modelId && <span><Cpu size={11} />{modelId}</span>}
          {skillName && <span><Sparkles size={11} />/skill:{skillName}</span>}
          {teamMode && <span><Users size={11} />团队模式</span>}
        </div>

        {!isQueued && (
          <div className="workbench-drawer-tabs" role="tablist" aria-label="详情内容切换">
            <button type="button" role="tab" aria-selected={drawerTab === "summary"} className={drawerTab === "summary" ? "active" : ""} onClick={() => setDrawerTab("summary")}>
              <FileCode2 size={11} />交付摘要{changedFiles.length > 0 ? <em>{changedFiles.length}</em> : null}
            </button>
            <button type="button" role="tab" aria-selected={drawerTab === "transcript"} className={drawerTab === "transcript" ? "active" : ""} onClick={() => setDrawerTab("transcript")}>
              <ScrollText size={11} />完整转写{isLive ? <em className="live">实时</em> : null}
            </button>
          </div>
        )}
      </header>

      <div className="workbench-drawer-body">
        {isQueued ? (
          <div className="workbench-summary-stack">
            <div className="workbench-callout warning">
              <Clock size={14} />
              <span>当前正在队列等待：<strong>{target.queued.waitingFor}</strong></span>
            </div>
            {feedback && (
              <div className="workbench-summary-block">
                <h4>打回修改意见（第 {round ?? 2} 轮）</h4>
                <p>{feedback}</p>
              </div>
            )}
            {linkedTask?.prompt && (
              <div className="workbench-summary-block">
                <h4>任务要求</h4>
                <p>{linkedTask.prompt}</p>
              </div>
            )}
          </div>
        ) : drawerTab === "summary" ? (
          <div className="workbench-summary-stack">
            {isRun && target.run.status === "error" && target.run.error && (
              <div className="workbench-callout error">
                <AlertCircle size={14} />
                <span>{target.run.error}</span>
              </div>
            )}
            {isRun && target.run.status === "aborted" && (
              <div className="workbench-callout warning">
                <CircleStop size={14} />
                <span>{target.run.error ?? "该次运行已中止，可检查中间产出或直接打回续跑。"}</span>
              </div>
            )}
            {isRun && target.run.status === "skipped" && (
              <div className="workbench-callout muted">
                <CircleSlash size={14} />
                <span>{target.run.skipReason ?? "本轮未运行（没有可回看的会话记录）。"}</span>
              </div>
            )}
            {feedback && (
              <div className="workbench-callout accent">
                <Undo2 size={13} />
                <span><strong>第 {round ?? 2} 轮返工要求：</strong>{feedback}</span>
              </div>
            )}

            {isLive ? (
              <div className="workbench-summary-block">
                <h4>运行状态</h4>
                <p>助手正在后台工作区独立执行中（已运行 {formatElapsed(durationMs)}）。切换到「完整转写」可实时查看每一步工具调用与输出。</p>
              </div>
            ) : fullSummary ? (
              <div className="workbench-summary-block">
                <h4>交付结论摘要</h4>
                <p>{fullSummary}</p>
              </div>
            ) : isRun && target.run.status === "ok" ? (
              <div className="workbench-summary-block">
                <h4>交付结论摘要</h4>
                <p className="muted">已完成执行，可切换「完整转写」或进入会话查看详细输出。</p>
              </div>
            ) : null}

            {isRun && target.run.status !== "skipped" && (
              <div className="workbench-summary-block">
                <div className="workbench-summary-block-head">
                  <h4>工作区改动文件</h4>
                  <span>{changedFiles.length > 0 ? `共 ${changedFiles.length} 个文件` : "无文件改动"}</span>
                </div>
                {changedFiles.length > 0 ? (
                  <ul className="workbench-file-list">
                    {changedFiles.map((file) => (
                      <li key={file.path} className="workbench-file-row">
                        <span className={`workbench-file-status ${file.status}`}>{FILE_STATUS_LABEL[file.status]}</span>
                        <code title={file.path}>{file.path}</code>
                        {(file.added !== undefined || file.removed !== undefined) && (
                          <span className="workbench-file-stat">
                            {file.added ? <b className="add">+{file.added}</b> : null}
                            {file.removed ? <b className="del">-{file.removed}</b> : null}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">本次运行未检测到工作区 git 文件变更（可能是纯分析/巡检类报告，或该目录非 git 仓库）。</p>
                )}
              </div>
            )}

            {linkedTask?.prompt && (
              <div className="workbench-summary-block">
                <h4>原任务要求</h4>
                <p className="muted">{linkedTask.prompt}</p>
              </div>
            )}
          </div>
        ) : (
          <div className="workbench-transcript-wrap">
            {isRun && target.run.status === "skipped" ? (
              <div className="workbench-inspector-placeholder">
                <CircleSlash size={20} />
                <span>该记录为「已跳过」中性条目，无会话内容。</span>
              </div>
            ) : !canOpenSession ? (
              <div className="workbench-inspector-placeholder">
                <Loader2 size={18} className="spinning" />
                <span>正在初始化后台会话…</span>
              </div>
            ) : transcriptError ? (
              <div className="workbench-inspector-placeholder">
                <AlertCircle size={18} />
                <span>{transcriptError}</span>
              </div>
            ) : transcript === undefined ? (
              <div className="workbench-inspector-placeholder">
                <Loader2 size={18} className="spinning" />
                <span>正在读取运行记录…</span>
              </div>
            ) : transcript.messages.length === 0 ? (
              <div className="workbench-inspector-placeholder">
                <span>{isLive ? "助手已启动，正在等待首条输出…" : "该次运行尚未产生可展示的对话消息。"}</span>
              </div>
            ) : (
              <TranscriptTimeline messages={transcript.messages} onOpenArtifact={onOpenArtifact} />
            )}
          </div>
        )}
      </div>

      {/* 底部验收与操作闭环 */}
      <footer className="workbench-drawer-foot">
        {isRun && reviewState === "pending" && rejectOpen && (
          <div className="workbench-reject-box">
            <label>
              <span>补充返工意见（将在原后台会话中接着修改）：</span>
              <textarea
                rows={2}
                value={rejectText}
                placeholder="例如：把报错根因补进文档并重新跑通回归测试…"
                onChange={(event) => setRejectText(event.target.value)}
              />
            </label>
            <div className="workbench-reject-actions">
              <button type="button" className="automation-center-action" onClick={() => setRejectOpen(false)}>取消</button>
              <button type="button" className="automation-center-action primary" disabled={!rejectText.trim()} onClick={submitReject}>
                <Undo2 size={11} />确认打回续跑
              </button>
            </div>
          </div>
        )}

        {!(isRun && reviewState === "pending" && rejectOpen) && (
          <div className="workbench-drawer-actions">
            {isQueued ? (
              <button type="button" className="automation-center-action danger" onClick={() => onCancelQueued(target.queued.taskId)}>
                <X size={12} />取消排队
              </button>
            ) : isLive ? (
              <>
                {canOpenSession && (
                  <button type="button" className="automation-center-action primary" onClick={() => onOpenFullSession(target)}>
                    <ExternalLink size={12} />进入会话接管
                  </button>
                )}
                <button type="button" className="automation-center-action danger" data-control="automation-stop" onClick={() => onStopTask(taskId, agentId)}>
                  <Square size={11} />停止本次
                </button>
              </>
            ) : reviewState === "pending" ? (
              <>
                <button type="button" className="workbench-approve-btn" data-action="approve-run" onClick={() => onApproveRun(target.run.id)}>
                  <Check size={13} />验收通过（归档）
                </button>
                {target.run.status !== "skipped" && (
                  <button type="button" className="automation-center-action" data-action="reject-run" onClick={() => setRejectOpen(true)}>
                    <Undo2 size={12} />打回补充要求
                  </button>
                )}
              </>
            ) : (
              <>
                {target.run.status !== "skipped" && (
                  <button type="button" className="automation-center-action" onClick={() => onReopenReview(target.run.id)}>
                    <RotateCcw size={11} />移回待验收
                  </button>
                )}
                {linkedTask && (
                  <button type="button" className="automation-center-action primary" data-control="automation-run" disabled={Boolean(linkedTask.workspaceIssue)} onClick={() => onRunTask(linkedTask)}>
                    <Play size={11} />重跑一次
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {!isQueued && (
          <div className="workbench-drawer-links">
            {canOpenSession && !isLive && (
              <button type="button" className="workbench-text-action" onClick={() => onOpenFullSession(target)}>
                <ExternalLink size={11} />进入完整会话
              </button>
            )}
            {isRun && reviewState === "pending" && linkedTask && (
              <button type="button" className="workbench-text-action" data-control="automation-run" disabled={Boolean(linkedTask.workspaceIssue)} onClick={() => onRunTask(linkedTask)}>
                <Play size={10} />全新重跑
              </button>
            )}
            {linkedTask && !inline && !isDispatchTask(linkedTask) && (
              <button type="button" className="workbench-text-action" onClick={() => onSelectTask(linkedTask.id)}>
                <Layers size={11} />查看定时规则
              </button>
            )}
          </div>
        )}
      </footer>
    </section>
  );
}

export function AutomationCenter({
  models,
  providers,
  settings,
  workspacePath,
  activeAgentId,
  initialTab,
  initialTaskId,
  highlight,
  onClose,
  onOpenSession,
  onOpenArtifact
}: AutomationCenterProps): ReactNode {
  const automation = useDesktopStore((state) => state.automation);
  const runs = useDesktopStore((state) => state.automationRuns);
  const live = useDesktopStore((state) => state.automationRun);
  const queue = useDesktopStore((state) => state.automationQueue);
  const config = useDesktopStore((state) => state.automationConfig);

  const [view, setView] = useState<ActiveView>(() => normalizeView(initialTab, initialTaskId));
  const [selectedTaskId, setSelectedTaskId] = useState<string | undefined>(initialTaskId);
  const [drawerKey, setDrawerKey] = useState<{ kind: "run"; id: string } | { kind: "live"; taskId: string } | { kind: "queued"; taskId: string } | undefined>(() =>
    highlight ? { kind: "run", id: highlight.runId } : undefined
  );
  const [taskDetailPreviewRun, setTaskDetailPreviewRun] = useState<AutomationRunRecord | undefined>(undefined);
  const [boardQuery, setBoardQuery] = useState("");
  const [boardWorkspace, setBoardWorkspace] = useState<string>("all");
  const [showSkipped, setShowSkipped] = useState(false);
  const [query, setQuery] = useState("");
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("all");
  const [now, setNow] = useState(() => Date.now());
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [form, setForm] = useState<{ mode: "create" } | { mode: "edit"; task: AutomationTask } | null>(null);
  const [actionError, setActionError] = useState<string>();
  const formPresence = useExitPresenceValue(form, 160);
  const dispatchPresence = useExitPresenceValue(dispatchOpen ? true : null, 160);

  const activeTaskIds = useMemo(() => {
    const ids = new Set<string>(queue.active.map((item) => item.taskId));
    if (live?.status === "running") ids.add(live.id);
    return ids;
  }, [queue.active, live]);

  const queuedTaskIds = useMemo(() => new Set<string>(queue.queued.map((item) => item.taskId)), [queue.queued]);
  const hasRunning = activeTaskIds.size > 0;

  useEffect(() => {
    if (initialTab) setView(normalizeView(initialTab, initialTaskId));
  }, [initialTab, initialTaskId]);

  useEffect(() => {
    if (initialTaskId) {
      setSelectedTaskId(initialTaskId);
      setTaskDetailPreviewRun(undefined);
    }
  }, [initialTaskId]);

  const highlightAt = highlight?.at;
  useEffect(() => {
    if (!highlight) return;
    setView("overview");
    setDrawerKey({ kind: "run", id: highlight.runId });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- at 唯一驱动
  }, [highlightAt]);

  // 严格按开始时间倒序。
  const sortedRuns = useMemo(() => [...runs].sort((left, right) => right.startedAt - left.startedAt), [runs]);

  useEffect(() => {
    if (selectedTaskId && automation.some((task) => task.id === selectedTaskId)) return;
    const preferred = automation.find((task) => !isDispatchTask(task) && automationTaskState(task, activeTaskIds, queuedTaskIds) === "running")
      ?? automation.find((task) => !isDispatchTask(task) && automationTaskState(task, activeTaskIds, queuedTaskIds) === "scheduled")
      ?? automation.find((task) => !isDispatchTask(task))
      ?? automation[0];
    setSelectedTaskId(preferred?.id);
  }, [automation, selectedTaskId, activeTaskIds, queuedTaskIds]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), hasRunning ? 1_000 : 30_000);
    return () => window.clearInterval(timer);
  }, [hasRunning]);

  // Esc 关闭右侧抽屉（弹窗打开时由弹窗自己接管）。
  useEffect(() => {
    if (!drawerKey || form || dispatchOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setDrawerKey(undefined);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerKey, form, dispatchOpen]);

  const agentNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const agent of settings.agents) names.set(agent.id, agent.name);
    return names;
  }, [settings.agents]);

  // 看板工作区筛选下拉项
  const boardWorkspaces = useMemo(() => {
    const map = new Map<string, string>();
    const add = (ws?: string): void => {
      const trimmed = ws?.trim();
      if (!trimmed) return;
      const key = workspaceKey(trimmed);
      if (!map.has(key)) map.set(key, trimmed);
    };
    for (const item of queue.active) add(item.workspace);
    for (const item of queue.queued) add(item.workspace);
    for (const run of sortedRuns) add(run.workspace);
    return [...map.values()];
  }, [queue.active, queue.queued, sortedRuns]);

  const matchesBoardFilter = (title: string, agentName: string, workspace?: string, extra?: string): boolean => {
    if (boardWorkspace !== "all") {
      if (!workspace || workspaceKey(workspace) !== workspaceKey(boardWorkspace)) return false;
    }
    const kw = boardQuery.trim().toLowerCase();
    if (!kw) return true;
    return title.toLowerCase().includes(kw)
      || agentName.toLowerCase().includes(kw)
      || (workspace?.toLowerCase().includes(kw) ?? false)
      || (extra?.toLowerCase().includes(kw) ?? false);
  };

  // 四列看板数据
  const queuedColumn = useMemo(
    () => queue.queued.filter((item) => matchesBoardFilter(item.taskName, item.agentName, item.workspace, item.waitingFor)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queue.queued, boardWorkspace, boardQuery]
  );

  const runningColumn = useMemo(
    () => queue.active.filter((item) => matchesBoardFilter(item.taskName, item.agentName, item.workspace, item.feedback)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queue.active, boardWorkspace, boardQuery]
  );

  const pendingReviewAll = useMemo(
    () => sortedRuns.filter((run) => effectiveReviewState(run) === "pending"),
    [sortedRuns]
  );

  const reviewColumn = useMemo(
    () => pendingReviewAll.filter((run) => matchesBoardFilter(run.taskName, run.agentName, run.workspace, run.preview ?? run.error)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendingReviewAll, boardWorkspace, boardQuery]
  );

  const archivedColumn = useMemo(() => {
    return sortedRuns
      .filter((run) => {
        const rs = effectiveReviewState(run);
        if (rs !== "approved") return false;
        if (run.status === "skipped" && !showSkipped) return false;
        return matchesBoardFilter(run.taskName, run.agentName, run.workspace, run.preview ?? run.skipReason);
      })
      .slice(0, 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedRuns, showSkipped, boardWorkspace, boardQuery]);

  const drawerTarget: DrawerTarget | undefined = useMemo(() => {
    if (!drawerKey) return undefined;
    if (drawerKey.kind === "live") {
      const found = queue.active.find((item) => item.taskId === drawerKey.taskId);
      return found ? { kind: "live", active: found } : undefined;
    }
    if (drawerKey.kind === "queued") {
      const found = queue.queued.find((item) => item.taskId === drawerKey.taskId);
      return found ? { kind: "queued", queued: found } : undefined;
    }
    const found = sortedRuns.find((run) => run.id === drawerKey.id);
    return found ? { kind: "run", run: found } : undefined;
  }, [drawerKey, queue.active, queue.queued, sortedRuns]);

  const scheduledRulesCount = useMemo(() => automation.filter((task) => !isDispatchTask(task)).length, [automation]);

  const filteredTasks = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return automation
      .filter((task) => {
        const state = automationTaskState(task, activeTaskIds, queuedTaskIds);
        if (!taskFilterMatch(task, state, taskFilter)) return false;
        if (!keyword) return true;
        return task.name.toLowerCase().includes(keyword)
          || task.prompt.toLowerCase().includes(keyword)
          || (task.skillName?.toLowerCase().includes(keyword) ?? false)
          || formatAutomationSchedule(task.schedule).toLowerCase().includes(keyword);
      })
      .sort((left, right) => {
        const rank = automationTaskStateRank(automationTaskState(left, activeTaskIds, queuedTaskIds)) - automationTaskStateRank(automationTaskState(right, activeTaskIds, queuedTaskIds));
        return rank !== 0 ? rank : right.createdAt - left.createdAt;
      });
  }, [automation, taskFilter, query, activeTaskIds, queuedTaskIds]);

  const groupedTasks = useMemo(() => {
    const order: AutomationTaskState[] = ["running", "queued", "scheduled", "paused", "issue", "completed"];
    return order
      .map((state) => ({ state, tasks: filteredTasks.filter((task) => automationTaskState(task, activeTaskIds, queuedTaskIds) === state) }))
      .filter((group) => group.tasks.length > 0);
  }, [filteredTasks, activeTaskIds, queuedTaskIds]);

  const selectedTask = automation.find((task) => task.id === selectedTaskId);
  const selectedTaskRuns = useMemo(() => sortedRuns.filter((run) => run.taskId === selectedTask?.id), [sortedRuns, selectedTask?.id]);
  const last7Runs = useMemo(() => {
    const since = now - 7 * DAY_MS;
    return selectedTaskRuns.filter((run) => run.startedAt >= since && run.status !== "skipped");
  }, [selectedTaskRuns, now]);
  const successCount = last7Runs.filter((run) => run.status === "ok" || run.status === "delivered").length;
  const successRate = last7Runs.length > 0 ? Math.round((successCount / last7Runs.length) * 100) : undefined;
  const averageDuration = useMemo(() => {
    const timed = last7Runs.filter((run) => run.durationMs > 0);
    if (timed.length === 0) return undefined;
    return Math.round(timed.reduce((sum, run) => sum + run.durationMs, 0) / timed.length);
  }, [last7Runs]);
  const nextRunAt = selectedTask && selectedTask.enabled && !selectedTask.completedAt && !selectedTask.workspaceIssue
    ? nextAutomationRun(selectedTask.schedule, now)
    : undefined;
  const trend = useMemo(() => (selectedTask ? weekTrend(sortedRuns, selectedTask.id, now) : []), [sortedRuns, selectedTask, now]);
  const trendMax = Math.max(1, ...trend.map((day) => day.total));

  const nextAny = automation
    .filter((task) => task.enabled && !task.completedAt && !task.workspaceIssue)
    .map((task) => nextAutomationRun(task.schedule, now))
    .filter((value): value is number => value !== undefined)
    .sort((left, right) => left - right)[0];

  const handleOpenArtifact = onOpenArtifact ?? (() => {});

  function send(command: Parameters<typeof window.piDesktop.send>[0]): void {
    setActionError(undefined);
    void window.piDesktop.send(command).catch((error: unknown) => {
      setActionError(error instanceof Error ? error.message : "操作失败");
    });
  }

  function handleDispatchSubmit(inputs: AutomationDispatchInput[]): void {
    if (inputs.length === 1) {
      send({ type: "automation.dispatch", input: inputs[0]! });
    } else if (inputs.length > 1) {
      send({ type: "automation.dispatch.batch", inputs });
    }
    setDispatchOpen(false);
    setView("overview");
  }

  function handleApproveRun(runId: string): void {
    send({ type: "automation.run.review", runId, reviewState: "approved" });
    if (drawerKey?.kind === "run" && drawerKey.id === runId) {
      const nextPending = reviewColumn.find((item) => item.id !== runId);
      setDrawerKey(nextPending ? { kind: "run", id: nextPending.id } : undefined);
    }
  }

  function handleReopenReview(runId: string): void {
    send({ type: "automation.run.review", runId, reviewState: "pending" });
  }

  function handleRejectRun(runId: string, feedback: string): void {
    send({ type: "automation.run.reject", runId, feedback });
    if (drawerKey?.kind === "run" && drawerKey.id === runId) {
      setDrawerKey(undefined);
    }
  }

  function deleteTask(task: AutomationTask): void {
    if (!window.confirm(`删除规则「${task.name}」？`)) return;
    send({ type: "automation.delete", id: task.id, agentId: task.agentId });
  }

  function openBoundSession(task: AutomationTask): void {
    if (!task.sessionId) return;
    send({ type: "automation.session.open", taskId: task.id });
    onOpenSession();
  }

  function openDrawerSession(target: DrawerTarget): void {
    if (target.kind === "queued") return;
    if (target.kind === "run") {
      if (target.run.status === "skipped" || !target.run.sessionId) return;
      send({ type: "automation.run.open", runId: target.run.id });
      onOpenSession();
      return;
    }
    const sessionId = target.active.sessionId;
    if (!sessionId) return;
    const summary = useDesktopStore.getState().snapshot.sessions.find((item) => item.id === sessionId);
    if (summary) {
      send({ type: "session.open", path: summary.path, agentId: summary.agentId });
      onOpenSession();
    } else {
      setActionError("该后台会话尚在初始化，请稍候再试。");
    }
  }

  function runAction(task: AutomationTask): void {
    const state = automationTaskState(task, activeTaskIds, queuedTaskIds);
    if (state === "running") {
      if (!task.sessionId) send({ type: "automation.stop", id: task.id, agentId: task.agentId });
      return;
    }
    if (state === "queued") {
      send({ type: "automation.queue.cancel", taskId: task.id });
      return;
    }
    send({ type: "automation.run", id: task.id, agentId: task.agentId });
  }

  const capacityTooltip = [
    `并发槽位：${activeTaskIds.size}/${config.maxConcurrent}（不同工作区并发，同工作区自动串行互斥）`,
    `待验收交付：${pendingReviewAll.length} 项`,
    nextAny !== undefined ? `下次定时触发：${formatAutomationNextRun(nextAny, now)}` : "当前无待触发定时规则"
  ].join("\n");

  return (
    <section className="automation-center" data-pane="automation-center" aria-label="任务工作台">
      <header className="automation-center-head">
        <button type="button" className="automation-center-back" data-control="automation-center-back" title="返回对话" onClick={onClose}>
          <ArrowLeft size={14} />返回对话
        </button>
        <div className="automation-center-heading">
          <Zap size={16} />
          <strong>任务工作台</strong>
        </div>

        <nav className="workbench-tabs" role="tablist" aria-label="工作台视图">
          <button
            type="button"
            role="tab"
            aria-selected={view === "overview"}
            className={view === "overview" ? "active" : ""}
            data-control="automation-runs-tab"
            onClick={() => setView("overview")}
          >
            <Layers size={12} />任务看板
            {activeTaskIds.size > 0
              ? <em className="live">{activeTaskIds.size}</em>
              : pendingReviewAll.length > 0
                ? <em className="review">{pendingReviewAll.length}</em>
                : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "tasks"}
            className={view === "tasks" ? "active" : ""}
            onClick={() => setView("tasks")}
          >
            <CalendarClock size={12} />定时规则<em>{scheduledRulesCount}</em>
          </button>
        </nav>

        <span className="automation-center-grow" />

        <span className={`workbench-capacity-pill${hasRunning ? " busy" : ""}`} title={capacityTooltip}>
          <span className={`automation-center-dot ${hasRunning ? "running" : "paused"}`} />
          {hasRunning ? (
            <>执行 <b>{activeTaskIds.size}/{config.maxConcurrent}</b>{queue.queued.length > 0 ? <> · 排队 <b>{queue.queued.length}</b></> : null}</>
          ) : (
            <>待验收 <b>{pendingReviewAll.length}</b> · 并发上限 <b>{config.maxConcurrent}</b></>
          )}
        </span>

        {view === "overview" ? (
          <>
            <button type="button" className="automation-center-action" onClick={() => setForm({ mode: "create" })}>
              <CalendarClock size={12} />新建定时
            </button>
            <button type="button" className="workbench-primary-cta" data-control="automation-dispatch" onClick={() => setDispatchOpen(true)}>
              <Plus size={14} />派发任务单
            </button>
          </>
        ) : (
          <button type="button" className="workbench-primary-cta" onClick={() => setForm({ mode: "create" })}>
            <Plus size={14} />新建定时规则
          </button>
        )}
      </header>

      {view === "overview" ? (
        <div className="workbench-kanban-shell">
          <div className="workbench-board-bar">
            <div className="workbench-board-filters">
              <label className="workbench-board-search">
                <Search size={12} />
                <input
                  value={boardQuery}
                  placeholder="筛选任务单、助手或工作区…"
                  aria-label="筛选任务单"
                  onChange={(event) => setBoardQuery(event.target.value)}
                />
              </label>
              {boardWorkspaces.length > 0 && (
                <label className="workbench-feed-task-select" aria-label="按工作区筛选">
                  <Folder size={11} />
                  <select value={boardWorkspace} onChange={(event) => setBoardWorkspace(event.target.value)}>
                    <option value="all">全部工作区</option>
                    {boardWorkspaces.map((ws) => <option key={workspaceKey(ws)} value={ws}>{workspaceDisplayName(ws)}</option>)}
                  </select>
                </label>
              )}
              <button
                type="button"
                className={`workbench-bar-toggle${showSkipped ? " active" : ""}`}
                aria-pressed={showSkipped}
                onClick={() => setShowSkipped((v) => !v)}
              >
                显示已跳过
              </button>
            </div>
            <span className="workbench-board-tip">同步讨论留主对话，也可让助手直接拆单入队；后台结果在此集中验收</span>
          </div>

          <div className={`workbench-board-stage${drawerTarget ? " has-drawer" : ""}`}>
            <div className="workbench-board" aria-label="四列任务看板">
              {/* 列 1：待执行（队列） */}
              <section className="workbench-col" data-col="queued" aria-label="待执行列">
                <header className="workbench-col-head">
                  <span className="automation-center-dot queued" />
                  <h3>待执行</h3>
                  <em>{queuedColumn.length}</em>
                </header>
                <div className="workbench-col-body">
                  {queuedColumn.length === 0 ? (
                    <div className="workbench-col-empty">暂无排队任务</div>
                  ) : queuedColumn.map((item) => {
                    const selected = drawerKey?.kind === "queued" && drawerKey.taskId === item.taskId;
                    return (
                      <div
                        key={`q-${item.taskId}`}
                        role="button"
                        tabIndex={0}
                        className={`workbench-ticket queued${selected ? " selected" : ""}`}
                        onClick={() => setDrawerKey({ kind: "queued", taskId: item.taskId })}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDrawerKey({ kind: "queued", taskId: item.taskId }); } }}
                      >
                        <div className="workbench-ticket-top">
                          <Clock size={12} className="workbench-queued-icon" />
                          <strong title={item.taskName}>{item.taskName}</strong>
                          {item.round && item.round > 1 ? <span className="workbench-round-pill">第{item.round}轮</span> : null}
                        </div>
                        <div className="workbench-ticket-meta">
                          <span>{item.agentName}{item.workspace ? ` · ${workspaceDisplayName(item.workspace)}` : ""}</span>
                        </div>
                        <div className="workbench-ticket-wait">{item.waitingFor}</div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* 列 2：执行中 */}
              <section className="workbench-col" data-col="running" aria-label="执行中列">
                <header className="workbench-col-head">
                  <span className="automation-center-dot running" />
                  <h3>执行中</h3>
                  <em>{runningColumn.length}</em>
                </header>
                <div className="workbench-col-body">
                  {runningColumn.length === 0 ? (
                    <div className="workbench-col-empty">当前空闲（并发上限 {config.maxConcurrent}）</div>
                  ) : runningColumn.map((item) => {
                    const selected = drawerKey?.kind === "live" && drawerKey.taskId === item.taskId;
                    return (
                      <div
                        key={`a-${item.taskId}`}
                        role="button"
                        tabIndex={0}
                        className={`workbench-ticket running${selected ? " selected" : ""}`}
                        onClick={() => setDrawerKey({ kind: "live", taskId: item.taskId })}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDrawerKey({ kind: "live", taskId: item.taskId }); } }}
                      >
                        <div className="workbench-ticket-top">
                          <Loader2 size={12} className="spinning workbench-running-icon" />
                          <strong title={item.taskName}>{item.taskName}</strong>
                          {item.round && item.round > 1 ? <span className="workbench-round-pill">第{item.round}轮</span> : null}
                        </div>
                        <div className="workbench-ticket-meta">
                          <span>{item.agentName}{item.workspace ? ` · ${workspaceDisplayName(item.workspace)}` : ""}</span>
                          <span className="workbench-live-elapsed">{formatElapsed(now - item.startedAt)}</span>
                        </div>
                        {item.feedback ? (
                          <p className="workbench-ticket-summary">返工：{item.feedback}</p>
                        ) : (
                          <div className="workbench-ticket-progress">后台独立执行中 · 点击查看实时输出</div>
                        )}
                        <div className="workbench-ticket-tags">
                          {item.teamMode && <span className="workbench-mini-tag"><Users size={9} />团队</span>}
                          {item.maxAttempts > 1 && <span className="workbench-mini-tag">第 {item.attempt}/{item.maxAttempts} 次</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* 列 3：待验收（核心价值列） */}
              <section className="workbench-col highlight" data-col="review" aria-label="待验收列">
                <header className="workbench-col-head">
                  <span className="automation-center-dot review" />
                  <h3>待验收</h3>
                  <em>{reviewColumn.length}</em>
                </header>
                <div className="workbench-col-body">
                  {reviewColumn.length === 0 ? (
                    <div className="workbench-col-empty">
                      <span>✓ 全部已验收</span>
                      <small>后台任务完成后会汇总交付物出现在这里</small>
                    </div>
                  ) : reviewColumn.map((run) => {
                    const summary = runSummaryLine(run);
                    const where = workspaceDisplayName(run.workspace);
                    const selected = drawerKey?.kind === "run" && drawerKey.id === run.id;
                    const fileCount = run.changedFiles?.length ?? 0;
                    const isProblem = run.status === "error" || run.status === "aborted";
                    return (
                      <div
                        key={run.id}
                        data-run-id={run.id}
                        role="button"
                        tabIndex={0}
                        className={`workbench-ticket review ${run.status}${selected ? " selected" : ""}`}
                        onClick={() => setDrawerKey({ kind: "run", id: run.id })}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDrawerKey({ kind: "run", id: run.id }); } }}
                      >
                        <div className="workbench-ticket-top">
                          <span className={`automation-runs-status ${run.status}`} aria-hidden="true">
                            {run.status === "ok" ? <CheckCircle2 size={13} /> : run.status === "aborted" ? <CircleStop size={13} /> : <XCircle size={13} />}
                          </span>
                          <strong title={run.taskName}>{run.taskName}</strong>
                          {run.round && run.round > 1 ? <span className="workbench-round-pill">第{run.round}轮</span> : null}
                          <button
                            type="button"
                            className="workbench-quick-approve"
                            title="直接验收通过并归档"
                            aria-label={`验收通过：${run.taskName}`}
                            onClick={(event) => { event.stopPropagation(); handleApproveRun(run.id); }}
                          >
                            <Check size={11} />
                          </button>
                        </div>
                        <div className="workbench-ticket-meta">
                          <span>{run.agentName}{where ? ` · ${where}` : ""}</span>
                          <span>{formatShortTime(run.startedAt, now)}</span>
                        </div>
                        {summary && <p className={`workbench-ticket-summary ${run.status}`}>{summary}</p>}
                        <div className="workbench-ticket-tags">
                          {fileCount > 0 && <span className="workbench-mini-tag"><FileCode2 size={9} />改动 {fileCount} 文件</span>}
                          {run.teamMode && <span className="workbench-mini-tag"><Users size={9} />团队</span>}
                          <span className={`workbench-ticket-badge ${isProblem ? "warn" : "ok"}`}>
                            {run.status === "error" ? "失败需处理" : run.status === "aborted" ? "已中止" : "可验收"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* 列 4：已归档 */}
              <section className="workbench-col muted" data-col="done" aria-label="已归档列">
                <header className="workbench-col-head">
                  <span className="automation-center-dot scheduled" />
                  <h3>已归档</h3>
                  <em>{archivedColumn.length}</em>
                </header>
                <div className="workbench-col-body">
                  {archivedColumn.length === 0 ? (
                    <div className="workbench-col-empty">暂无已归档任务</div>
                  ) : archivedColumn.map((run) => {
                    const summary = runSummaryLine(run);
                    const where = workspaceDisplayName(run.workspace);
                    const selected = drawerKey?.kind === "run" && drawerKey.id === run.id;
                    const fileCount = run.changedFiles?.length ?? 0;
                    return (
                      <div
                        key={run.id}
                        data-run-id={run.id}
                        role="button"
                        tabIndex={0}
                        className={`workbench-ticket done ${run.status}${selected ? " selected" : ""}`}
                        onClick={() => setDrawerKey({ kind: "run", id: run.id })}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDrawerKey({ kind: "run", id: run.id }); } }}
                      >
                        <div className="workbench-ticket-top">
                          <span className={`automation-runs-status ${run.status}`} aria-hidden="true">
                            {run.status === "skipped" ? <CircleSlash size={12} /> : run.status === "delivered" ? <Check size={12} /> : run.status === "error" ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
                          </span>
                          <strong title={run.taskName}>{run.taskName}</strong>
                        </div>
                        <div className="workbench-ticket-meta">
                          <span>{run.agentName}{where ? ` · ${where}` : ""}</span>
                          <span>{formatShortTime(run.startedAt, now)}</span>
                        </div>
                        {summary && <p className="workbench-ticket-summary">{summary}</p>}
                        {fileCount > 0 && (
                          <div className="workbench-ticket-tags">
                            <span className="workbench-mini-tag"><FileCode2 size={9} />改动 {fileCount} 文件</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>

            {drawerTarget && (
              <div className="workbench-drawer-host">
                <ReviewDrawer
                  target={drawerTarget}
                  tasks={automation}
                  now={now}
                  onOpenFullSession={openDrawerSession}
                  onSelectTask={(taskId) => { setSelectedTaskId(taskId); setDrawerKey(undefined); setView("tasks"); }}
                  onRunTask={(task) => runAction(task)}
                  onStopTask={(taskId, agentId) => send({ type: "automation.stop", id: taskId, agentId })}
                  onCancelQueued={(taskId) => { send({ type: "automation.queue.cancel", taskId }); setDrawerKey(undefined); }}
                  onApproveRun={handleApproveRun}
                  onReopenReview={handleReopenReview}
                  onRejectRun={handleRejectRun}
                  onOpenArtifact={handleOpenArtifact}
                  onClose={() => setDrawerKey(undefined)}
                />
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="automation-center-body">
          <aside className="automation-center-list" aria-label="定时规则列表">
            <div className="automation-center-list-tools">
              <label className="automation-center-search">
                <Search size={12} />
                <input value={query} placeholder="搜索规则名称或提示词" aria-label="搜索任务" onChange={(event) => setQuery(event.target.value)} />
              </label>
              <div className="automation-center-filters" role="tablist" aria-label="规则筛选">
                {TASK_FILTERS.map((item) => (
                  <button key={item.value} type="button" role="tab" aria-selected={taskFilter === item.value} className={taskFilter === item.value ? "active" : ""} onClick={() => setTaskFilter(item.value)}>
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="automation-center-list-scroll">
              {groupedTasks.length === 0 ? (
                <div className="automation-center-list-empty">{automation.length === 0 ? "还没有定时规则" : "没有匹配的规则"}</div>
              ) : groupedTasks.map((group) => (
                <div className="automation-center-group" key={group.state}>
                  <div className={`automation-center-group-label ${group.state}`}>
                    <span className={`automation-center-dot ${group.state}`} />
                    {AUTOMATION_STATE_LABEL[group.state]}
                    <em>{group.tasks.length}</em>
                  </div>
                  {group.tasks.map((task) => {
                    const state = automationTaskState(task, activeTaskIds, queuedTaskIds);
                    const next = task.enabled && !task.completedAt && !task.workspaceIssue ? nextAutomationRun(task.schedule, now) : undefined;
                    return (
                      <button
                        type="button"
                        key={task.id}
                        className={`automation-center-task${selectedTask?.id === task.id ? " selected" : ""}${state === "running" ? " running" : ""}`}
                        onClick={() => { setSelectedTaskId(task.id); setTaskDetailPreviewRun(undefined); }}
                      >
                        <span className={`automation-center-dot ${state}`} />
                        <span className="automation-center-task-copy">
                          <strong>{task.name}</strong>
                          <small>{taskScheduleSubtitle(task, next, now)}</small>
                        </span>
                        {state === "running" ? <span className="automation-center-live">运行</span> : state === "queued" ? <span className="automation-center-live">排队</span> : null}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="automation-center-list-foot">
              <span>共 {scheduledRulesCount} 条规则</span>
              <span>{automation.filter((task) => !isDispatchTask(task) && task.enabled && !task.completedAt).length} 启用中</span>
            </div>
          </aside>

          <main className="automation-center-detail">
            {!selectedTask ? (
              <div className="automation-center-empty">
                <CalendarClock size={24} />
                <strong>{automation.length === 0 ? "还没有定时规则" : "选择左侧规则查看详情"}</strong>
                <p>定时规则会按周期自动交由所选助手在后台执行，结果进入「任务看板 · 待验收」统一审阅。</p>
                <button type="button" className="automation-center-new" onClick={() => setForm({ mode: "create" })}>
                  <Plus size={14} />新建第一条定时规则
                </button>
              </div>
            ) : (() => {
              const state = automationTaskState(selectedTask, activeTaskIds, queuedTaskIds);
              const running = state === "running";
              const queued = state === "queued";
              return (
                <>
                  <div className="automation-center-detail-head">
                    <div className="automation-center-avatar"><Zap size={20} /></div>
                    <div className="automation-center-detail-title">
                      <div className="automation-center-title-row">
                        <h1>{selectedTask.name}</h1>
                        <span className={`automation-center-state ${state}`}>{AUTOMATION_STATE_LABEL[state]}</span>
                        {selectedTask.workspaceIssue ? <span className="automation-center-issue" title={selectedTask.workspaceIssue}><AlertCircle size={12} />需重新选择工作区</span> : null}
                      </div>
                      <div className="automation-center-detail-sub">
                        <CalendarClock size={12} />
                        {selectedTask.schedule.kind === "cron" ? humanCronLabel(selectedTask.schedule.cron) : formatAutomationSchedule(selectedTask.schedule, now)}
                        {selectedTask.schedule.kind === "cron" && nextRunAt !== undefined ? <><span>·</span>下次 <b>{formatAutomationNextRun(nextRunAt, now)}</b></> : null}
                      </div>
                      <div className="automation-center-chips">
                        <span><Bot size={11} />{agentNames.get(selectedTask.agentId) ?? selectedTask.agentId}</span>
                        {selectedTask.workspace ? <span><Folder size={11} />{workspaceDisplayName(selectedTask.workspace)}</span> : null}
                        <span><Cpu size={11} />{selectedTask.model ? selectedTask.model.id : "沿用默认模型"}</span>
                        <span><Key size={11} />{ACCESS_LABEL[selectedTask.accessMode]}</span>
                        {selectedTask.sessionId ? <span><MessageSquare size={11} />关联会话投递</span> : selectedTask.sessionPolicy === "daily" ? <span><MessageSquare size={11} />按日复用会话</span> : null}
                        {selectedTask.skillName ? <span><Sparkles size={11} />/skill:{selectedTask.skillName}</span> : null}
                        {selectedTask.teamMode ? <span><Users size={11} />团队模式</span> : null}
                      </div>
                    </div>
                    <div className="automation-center-actions">
                      {running ? (
                        selectedTask.sessionId
                          ? <span className="automation-center-action muted">投递中…</span>
                          : <button type="button" className="automation-center-action danger" data-control="automation-stop" title="停止本次运行" onClick={() => runAction(selectedTask)}><Square size={12} />停止本次</button>
                      ) : queued ? (
                        <button type="button" className="automation-center-action danger" title="从排队队列取消" onClick={() => runAction(selectedTask)}><X size={12} />取消排队</button>
                      ) : (
                        <button type="button" className="automation-center-action primary" data-control="automation-run" disabled={Boolean(selectedTask.workspaceIssue)} onClick={() => runAction(selectedTask)}><Play size={12} />运行一次</button>
                      )}
                      <button
                        type="button"
                        className={`automation-center-toggle${selectedTask.enabled ? " on" : ""}`}
                        data-control="automation-toggle"
                        role="switch"
                        aria-checked={selectedTask.enabled}
                        aria-label={selectedTask.enabled ? "暂停规则" : "启用规则"}
                        disabled={Boolean(selectedTask.completedAt) || Boolean(selectedTask.workspaceIssue)}
                        title={selectedTask.enabled ? "暂停规则" : "启用规则"}
                        onClick={() => send({ type: "automation.toggle", id: selectedTask.id, enabled: !selectedTask.enabled, agentId: selectedTask.agentId })}
                      />
                      <button type="button" className="automation-center-action" title="编辑规则" onClick={() => setForm({ mode: "edit", task: selectedTask })}><Pencil size={12} />编辑</button>
                      {selectedTask.sessionId ? <button type="button" className="automation-center-action" title="打开关联会话" onClick={() => openBoundSession(selectedTask)}><MessageSquare size={12} />关联会话</button> : null}
                      <button type="button" className="automation-center-action danger" title="删除规则" onClick={() => deleteTask(selectedTask)}><Trash2 size={12} /></button>
                    </div>
                  </div>

                  <div className="automation-center-stats">
                    <div><span>近 7 天运行</span><strong>{last7Runs.length}<em>次</em></strong></div>
                    <div><span>近 7 天成功率</span><strong className={successRate === 100 ? "good" : ""}>{successRate === undefined ? "—" : `${successRate}%`}</strong></div>
                    <div><span>平均耗时</span><strong>{averageDuration === undefined ? "—" : formatElapsed(averageDuration)}</strong></div>
                  </div>

                  <div className={`automation-center-main${taskDetailPreviewRun ? " previewing" : ""}`}>
                    <section className="automation-center-runs-card">
                      <header className="automation-center-card-head">
                        <h3><Clock size={13} />近期运行</h3>
                        <span>共 {selectedTaskRuns.length} 条</span>
                        <span className="automation-center-grow" />
                        <span className="automation-center-hint">点击就地查看交付</span>
                      </header>
                      <AutomationRuns
                        settings={settings}
                        activeAgentId={activeAgentId}
                        initialTaskFilter={selectedTask.id}
                        hideTaskFilter
                        compact
                        selectedRunId={taskDetailPreviewRun?.id}
                        onSelectRun={(run) => setTaskDetailPreviewRun(run)}
                        onOpenSession={onOpenSession}
                      />
                    </section>
                    {taskDetailPreviewRun ? (
                      <ReviewDrawer
                        inline
                        target={{ kind: "run", run: taskDetailPreviewRun }}
                        tasks={automation}
                        now={now}
                        onOpenFullSession={openDrawerSession}
                        onSelectTask={(taskId) => setSelectedTaskId(taskId)}
                        onRunTask={(task) => runAction(task)}
                        onStopTask={(taskId, agentId) => send({ type: "automation.stop", id: taskId, agentId })}
                        onCancelQueued={(taskId) => send({ type: "automation.queue.cancel", taskId })}
                        onApproveRun={(runId) => { handleApproveRun(runId); setTaskDetailPreviewRun((prev) => (prev && prev.id === runId ? { ...prev, reviewState: "approved" } : prev)); }}
                        onReopenReview={(runId) => { handleReopenReview(runId); setTaskDetailPreviewRun((prev) => (prev && prev.id === runId ? { ...prev, reviewState: "pending" } : prev)); }}
                        onRejectRun={(runId, feedback) => { handleRejectRun(runId, feedback); setTaskDetailPreviewRun(undefined); setView("overview"); }}
                        onOpenArtifact={handleOpenArtifact}
                        onClose={() => setTaskDetailPreviewRun(undefined)}
                      />
                    ) : (
                      <aside className="automation-center-rail">
                        <section className="automation-center-card">
                          <header className="automation-center-card-head">
                            <h3><Zap size={13} />任务提示词</h3>
                            <span className="automation-center-grow" />
                            <button type="button" className="automation-center-link" onClick={() => setForm({ mode: "edit", task: selectedTask })}>编辑<ChevronRight size={11} /></button>
                          </header>
                          <p className="automation-center-prompt">{selectedTask.prompt}</p>
                        </section>

                        <section className="automation-center-card">
                          <header className="automation-center-card-head"><h3><CalendarClock size={13} />执行参数</h3></header>
                          <div className="automation-center-params">
                            <ParamRow icon={<CalendarClock size={11} />} label="调度" value={selectedTask.schedule.kind === "cron" ? selectedTask.schedule.cron : isDispatchTask(selectedTask) ? "派发单" : "仅一次"} title={formatAutomationSchedule(selectedTask.schedule, now)} />
                            {selectedTask.schedule.kind === "cron" && selectedTask.schedule.timezone && <ParamRow icon={<Clock size={11} />} label="时区" value={selectedTask.schedule.timezone} />}
                            {selectedTask.schedule.kind === "cron" && <ParamRow icon={<RotateCcw size={11} />} label="错过策略" value={selectedTask.misfirePolicy === "catchup" ? "4h 内补跑" : "跳过"} />}
                            <ParamRow icon={<Bot size={11} />} label="执行助手" value={agentNames.get(selectedTask.agentId) ?? selectedTask.agentId} />
                            <ParamRow icon={<Folder size={11} />} label="工作区" value={selectedTask.workspace ? workspaceDisplayName(selectedTask.workspace) : selectedTask.sessionId ? "关联会话" : "默认工作区"} title={selectedTask.workspace} />
                            <ParamRow icon={<MessageSquare size={11} />} label="会话策略" value={selectedTask.sessionId ? "关联会话" : selectedTask.sessionPolicy === "daily" ? "按日复用" : "每次新建"} />
                            {selectedTask.skillName && <ParamRow icon={<Sparkles size={11} />} label="开场技能" value={`/skill:${selectedTask.skillName}`} />}
                            {selectedTask.subagentName && <ParamRow icon={<Bot size={11} />} label="委派子代理" value={selectedTask.subagentName} />}
                            <ParamRow icon={<Timer size={11} />} label="超时上限" value={selectedTask.timeoutMinutes === undefined ? `默认 (${config.defaultTimeoutMinutes === 0 ? "不限时" : `${config.defaultTimeoutMinutes}m`})` : selectedTask.timeoutMinutes === 0 ? "不限时" : `${selectedTask.timeoutMinutes} 分钟`} />
                            {selectedTask.maxRetries ? <ParamRow icon={<RotateCcw size={11} />} label="失败重试" value={`最多 ${selectedTask.maxRetries} 次`} /> : null}
                            {selectedTask.lastRun && <ParamRow icon={<Check size={11} />} label="上次运行" value={`${formatShortTime(selectedTask.lastRun.startedAt, now)} · ${AUTOMATION_LAST_RUN_LABEL[selectedTask.lastRun.status]}`} title={selectedTask.lastRun.preview ?? selectedTask.lastRun.error} />}
                          </div>
                        </section>

                        <section className="automation-center-card">
                          <header className="automation-center-card-head"><h3><Clock size={13} />近 7 天运行</h3><span>{last7Runs.length} 次</span></header>
                          <div className="automation-center-trend">
                            {trend.map((day) => (
                              <div className={`automation-center-trend-day${day.today ? " today" : ""}`} key={day.label} title={`${day.label}：${day.total} 次${day.errors ? `，${day.errors} 次失败` : ""}`}>
                                <div className="automation-center-trend-bar"><i className={day.errors > 0 ? "bad" : ""} style={{ height: `${Math.max(6, Math.round((day.total / trendMax) * 100))}%` }} /></div>
                                <span>{day.label}</span>
                              </div>
                            ))}
                          </div>
                        </section>
                      </aside>
                    )}
                  </div>
                </>
              );
            })()}
          </main>
        </div>
      )}

      {actionError ? <div className="automation-center-error"><AlertCircle size={13} /><span>{actionError}</span><button type="button" title="关闭" aria-label="关闭错误提示" onClick={() => setActionError(undefined)}><X size={12} /></button></div> : null}

      {dispatchPresence.rendered && (
        <ExitWrap exiting={dispatchPresence.exiting}>
          <AutomationDispatchDialog
            models={models}
            providers={providers}
            settings={settings}
            workspacePath={workspacePath}
            activeAgentId={activeAgentId}
            onCancel={() => setDispatchOpen(false)}
            onDispatch={handleDispatchSubmit}
          />
        </ExitWrap>
      )}

      {formPresence.rendered && (() => {
        const current = formPresence.value;
        if (!current) return null;
        return (
          <ExitWrap exiting={formPresence.exiting}>
            <AutomationForm
              initial={current.mode === "edit" ? current.task : null}
              models={models}
              providers={providers}
              settings={settings}
              workspacePath={workspacePath}
              activeAgentId={activeAgentId}
              onCancel={() => setForm(null)}
              onSubmit={(task) => { send({ type: "automation.save", task }); setForm(null); }}
            />
          </ExitWrap>
        );
      })()}
    </section>
  );
}
