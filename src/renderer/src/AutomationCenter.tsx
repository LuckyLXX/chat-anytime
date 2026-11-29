// 统一全页「任务工作台（Personal Agent 后台控制塔与交付收件箱）」：
// - 收件箱（inbox / overview）：顶部动态 Live 运行与审批条（空闲自动折叠为单行）+ 左聚焦高信号收件箱
//   （需处理异常 / 待验收改动 / 最新简报，空组不占位、日报同规则仅留最新一期）+ 右常驻阅读/验收画布；
// - 定时规则（tasks）：周期与提醒规则管理 + 提示词/结算策略/Personal 回报参数 + 7 天趋势 + 单任务运行回放；
// - 执行历史（history / runs）：独立归档流水，支持按日期分组或按规则折叠，避免旧日报挤占主视图；
// - 派发任务单（+ 派发任务单弹窗）：复用 Personal 项目路由表，支持 SOP 模板与多工作区并发派发。

import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowLeft,
  Bot,
  CalendarClock,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  CircleStop,
  Clock,
  Cpu,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  Globe2,
  History,
  Inbox,
  Key,
  Layers,
  Loader2,
  MessageSquare,
  Newspaper,
  Pencil,
  Play,
  Plus,
  Radio,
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
  AutomationCompletionPolicy,
  AutomationDeliverableFile,
  AutomationDispatchInput,
  AutomationQueuedRun,
  AutomationReviewState,
  AutomationRunRecord,
  AutomationTask,
  BrowserBackgroundSessionInfo,
  DesktopSettings,
  ModelOption,
  PermissionDecision,
  PermissionRequest,
  ProviderOption
} from "../../shared/protocol";
import {
  classifyWorkbenchRun,
  formatAutomationNextRun,
  formatAutomationSchedule,
  inferAutomationCompletionPolicy,
  isDispatchTask,
  nextAutomationRun,
  partitionWorkbenchRuns,
  plainTextAutomationPreview,
  type WorkbenchInboxBucket
} from "../../shared/automation";
import { findPersonalRouteByWorkspace } from "../../shared/personal";
import { toolLabel } from "../../shared/locale";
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
type ActiveView = "inbox" | "tasks" | "history";
type HistoryGroupMode = "day" | "task";
type HistoryStatusFilter = "all" | "ok" | "error" | "aborted";

export interface AutomationCenterProps {
  models: ModelOption[];
  providers: ProviderOption[];
  settings: DesktopSettings;
  workspacePath?: string;
  activeAgentId: string;
  /** 后台派发任务的待审批权限（Personal Agent 透传审批）。 */
  permissions?: PermissionRequest[];
  /** 当前活跃的后台浏览器会话（供运行条一键拉起围观/接管）。 */
  backgroundBrowsers?: BrowserBackgroundSessionInfo[];
  onOpenBackgroundBrowser?(tabId: string): void;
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

type CanvasSelection =
  | { kind: "run"; id: string }
  | { kind: "live"; taskId: string }
  | { kind: "queued"; taskId: string };

type CanvasTarget =
  | { kind: "run"; run: AutomationRunRecord; bucket: WorkbenchInboxBucket }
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

const POLICY_LABEL: Record<AutomationCompletionPolicy, string> = {
  review: "待验收改动",
  briefing: "仅留最新简报",
  silent: "静默归档"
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

function normalizeView(tab?: AutomationCenterTab, initialTaskId?: string, hasHighlight?: boolean): ActiveView {
  if (tab === "tasks") return "tasks";
  if (tab === "runs") return hasHighlight ? "inbox" : "history";
  if (tab === "overview") return "inbox";
  return initialTaskId ? "tasks" : "inbox";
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

function historyDayLabel(ts: number, now: number): string {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const date = new Date(ts);
  const startOfThatDay = new Date(date);
  startOfThatDay.setHours(0, 0, 0, 0);
  const diffDays = Math.round((startOfToday.getTime() - startOfThatDay.getTime()) / DAY_MS);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  const pad = (v: number): string => String(v).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function ParamRow({ icon, label, value, title }: { icon: ReactNode; label: string; value: ReactNode; title?: string }): ReactNode {
  return <div className="automation-center-param" title={title}><span className="automation-center-param-icon">{icon}</span><span>{label}</span><b>{value}</b></div>;
}

/**
 * 常驻阅读 / 验收画布（Master-Detail 右栏，或规则详情内联预览）：
 * - 简报（briefing）默认优先切到「正文阅读（完整转写）」，直接舒适阅读排版后的日报内容；
 * - 有文件改动的交付单默认展「交付摘要」（结论 + 改动文件清单 + 任务要求）；
 * - 异常/已中止单语义明确，主操作是「重新运行」与「忽略归档」，不误导为“验收通过”；
 * - 底部提供完整闭环：「验收通过 / 标为已读 / 忽略归档」「打回补充要求（原会话续跑）」「进入完整会话」。
 */
function ReviewCanvas({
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
  onOpenBackgroundBrowser,
  backgroundBrowser,
  onClose,
  inline = false
}: {
  target: CanvasTarget;
  tasks: readonly AutomationTask[];
  now: number;
  onOpenFullSession(target: CanvasTarget): void;
  onSelectTask(taskId: string): void;
  onRunTask(task: AutomationTask): void;
  onStopTask(taskId: string, agentId: string): void;
  onCancelQueued(taskId: string): void;
  onApproveRun(runId: string): void;
  onReopenReview(runId: string): void;
  onRejectRun(runId: string, feedback: string): void;
  onOpenArtifact(artifact: Artifact): void;
  onOpenBackgroundBrowser?: (tabId: string) => void;
  backgroundBrowser?: BrowserBackgroundSessionInfo;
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

  const isBriefing = isRun && target.bucket === "briefing";
  const isAttention = isRun && target.bucket === "attention";
  const defaultTab: "summary" | "transcript" = isLive || isBriefing ? "transcript" : "summary";

  const [drawerTab, setDrawerTab] = useState<"summary" | "transcript">(defaultTab);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectText, setRejectText] = useState("");

  useEffect(() => {
    setDrawerTab(isLive || isBriefing ? "transcript" : "summary");
    setRejectOpen(false);
    setRejectText("");
  }, [key, isLive, isQueued, isBriefing]);

  // 预拉转写：实时任务 2.5s 轮询，历史/收件箱条目打开即预载。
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
        : target.run.status === "aborted"
          ? "aborted"
          : isBriefing
            ? "briefing"
            : target.bucket === "review"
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
              : isBriefing
                ? "最新简报"
                : target.bucket === "review"
                  ? "待验收改动"
                  : reviewState === "approved"
                    ? "已归档"
                    : reviewState === "reworked"
                      ? "已打回续跑"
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
    <section className={`workbench-drawer${inline ? " inline" : " canvas"}`} aria-label="交付验收详情">
      <header className="workbench-drawer-head">
        <div className="workbench-drawer-top">
          <span className={`workbench-status-pill ${statusTone}`}>
            {isLive ? <Loader2 size={11} className="spinning" /> : isQueued ? <Clock size={11} /> : target.run.status === "error" ? <XCircle size={11} /> : target.run.status === "aborted" ? <CircleStop size={11} /> : target.run.status === "skipped" ? <CircleSlash size={11} /> : isBriefing ? <Newspaper size={11} /> : <CheckCircle2 size={11} />}
            {statusLabel}
          </span>
          {round && round > 1 ? <span className="workbench-round-pill">第 {round} 轮</span> : null}
          {isRun && target.run.reportedToPersonal ? <span className="workbench-personal-pill" title="已自动向 Personal 总控主线汇报"><Radio size={10} />已报总控</span> : null}
          <h2 title={taskName}>{taskName}</h2>
          {canOpenSession && (
            <button type="button" className="automation-center-action icon-only" title="刷新内容" aria-label="刷新内容" onClick={refreshNow}>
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
          {isLive && backgroundBrowser && onOpenBackgroundBrowser && (
            <button
              type="button"
              className="workbench-inline-browser-pill"
              onClick={() => onOpenBackgroundBrowser(backgroundBrowser.tabId)}
            >
              <Globe2 size={11} />
              <span>{backgroundBrowser.automating ? `浏览器：${backgroundBrowser.automating}` : "围观/接管后台浏览器"}</span>
            </button>
          )}
        </div>

        {!isQueued && (
          <div className="workbench-drawer-tabs" role="tablist" aria-label="详情内容切换">
            {isBriefing ? (
              <>
                <button type="button" role="tab" aria-selected={drawerTab === "transcript"} className={drawerTab === "transcript" ? "active" : ""} onClick={() => setDrawerTab("transcript")}>
                  <FileText size={11} />正文阅读
                </button>
                <button type="button" role="tab" aria-selected={drawerTab === "summary"} className={drawerTab === "summary" ? "active" : ""} onClick={() => setDrawerTab("summary")}>
                  <FileCode2 size={11} />摘要与元信息{changedFiles.length > 0 ? <em>{changedFiles.length}</em> : null}
                </button>
              </>
            ) : (
              <>
                <button type="button" role="tab" aria-selected={drawerTab === "summary"} className={drawerTab === "summary" ? "active" : ""} onClick={() => setDrawerTab("summary")}>
                  <FileCode2 size={11} />交付摘要{changedFiles.length > 0 ? <em>{changedFiles.length}</em> : null}
                </button>
                <button type="button" role="tab" aria-selected={drawerTab === "transcript"} className={drawerTab === "transcript" ? "active" : ""} onClick={() => setDrawerTab("transcript")}>
                  <ScrollText size={11} />完整转写{isLive ? <em className="live">实时</em> : null}
                </button>
              </>
            )}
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
                <h4>补充修改意见（第 {round ?? 2} 轮）</h4>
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
                <span>{target.run.error ?? "该次运行已中止，可直接重新运行、补充要求续跑或忽略归档。"}</span>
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
                <p className="muted">已完成执行，可切换「{isBriefing ? "正文阅读" : "完整转写"}」查看排版后的完整输出。</p>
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
                  <p className="muted">本次运行未检测到工作区 git 文件变更（纯分析 / 简报 / 巡检任务，或该目录非 git 仓库）。</p>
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
                <span>正在读取运行内容…</span>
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

      {/* 底部语义化操作闭环 */}
      <footer className="workbench-drawer-foot">
        {isRun && rejectOpen && (
          <div className="workbench-reject-box">
            <label>
              <span>补充要求（将在原后台会话中接着修改，完成后自动回报）：</span>
              <textarea
                rows={2}
                value={rejectText}
                placeholder="例如：把报错根因补进文档并重新跑通回归测试…"
                onChange={(event) => setRejectText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    submitReject();
                  }
                }}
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

        {!(isRun && rejectOpen) && (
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
            ) : isAttention ? (
              <>
                {linkedTask && (
                  <button type="button" className="workbench-approve-btn" data-control="automation-run" disabled={Boolean(linkedTask.workspaceIssue)} onClick={() => onRunTask(linkedTask)}>
                    <Play size={13} />重新运行
                  </button>
                )}
                <button type="button" className="automation-center-action" data-action="reject-run" onClick={() => setRejectOpen(true)}>
                  <Undo2 size={12} />补充要求续跑
                </button>
                <button type="button" className="automation-center-action" data-action="approve-run" onClick={() => onApproveRun(target.run.id)}>
                  <X size={12} />忽略并归档
                </button>
              </>
            ) : isBriefing ? (
              <>
                <button type="button" className="workbench-approve-btn" data-action="approve-run" onClick={() => onApproveRun(target.run.id)}>
                  <Check size={13} />标为已读
                </button>
                <button type="button" className="automation-center-action" data-action="reject-run" onClick={() => setRejectOpen(true)}>
                  <Undo2 size={12} />追问续跑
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
                  <button type="button" className="automation-center-action" data-action="reject-run" onClick={() => setRejectOpen(true)}>
                    <Undo2 size={11} />追问续跑
                  </button>
                )}
                {target.run.status !== "skipped" && (
                  <button type="button" className="automation-center-action" onClick={() => onReopenReview(target.run.id)}>
                    <RotateCcw size={11} />移回收件箱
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
            {isRun && !isAttention && reviewState === "pending" && linkedTask && (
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
  permissions = [],
  backgroundBrowsers = [],
  onOpenBackgroundBrowser,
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

  const [view, setView] = useState<ActiveView>(() => normalizeView(initialTab, initialTaskId, Boolean(highlight)));
  const [selectedTaskId, setSelectedTaskId] = useState<string | undefined>(initialTaskId);
  const [inboxSelection, setInboxSelection] = useState<CanvasSelection | undefined>(() =>
    highlight ? { kind: "run", id: highlight.runId } : undefined
  );
  const [historySelectionId, setHistorySelectionId] = useState<string | undefined>(undefined);
  const [taskDetailPreviewRun, setTaskDetailPreviewRun] = useState<AutomationRunRecord | undefined>(undefined);

  // 收件箱筛选
  const [boardQuery, setBoardQuery] = useState("");
  const [boardWorkspace, setBoardWorkspace] = useState<string>("all");

  // 执行历史筛选与折叠
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyWorkspace, setHistoryWorkspace] = useState<string>("all");
  const [historyStatus, setHistoryStatus] = useState<HistoryStatusFilter>("all");
  const [historyGroupMode, setHistoryGroupMode] = useState<HistoryGroupMode>("day");
  const [showSkipped, setShowSkipped] = useState(false);
  const [expandedRuleGroups, setExpandedRuleGroups] = useState<Record<string, boolean>>({});

  // 定时规则筛选
  const [query, setQuery] = useState("");
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("all");

  const [now, setNow] = useState(() => Date.now());
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [form, setForm] = useState<{ mode: "create" } | { mode: "edit"; task: AutomationTask } | null>(null);
  const [actionError, setActionError] = useState<string>();
  const formPresence = useExitPresenceValue(form, 160);
  const dispatchPresence = useExitPresenceValue(dispatchOpen ? true : null, 160);

  const dispatchPermissions = useMemo(() => permissions.filter((item) => Boolean(item.principal.dispatch)), [permissions]);
  const browserBySession = useMemo(() => new Map(backgroundBrowsers.map((entry) => [entry.sessionKey, entry])), [backgroundBrowsers]);
  const personalRoutes = useMemo(() => settings.personal?.routes ?? [], [settings.personal?.routes]);

  const activeTaskIds = useMemo(() => {
    const ids = new Set<string>(queue.active.map((item) => item.taskId));
    if (live?.status === "running") ids.add(live.id);
    return ids;
  }, [queue.active, live]);

  const queuedTaskIds = useMemo(() => new Set<string>(queue.queued.map((item) => item.taskId)), [queue.queued]);
  const hasRunning = activeTaskIds.size > 0;

  useEffect(() => {
    if (initialTab) setView(normalizeView(initialTab, initialTaskId, Boolean(highlight)));
  }, [initialTab, initialTaskId, highlight]);

  useEffect(() => {
    if (initialTaskId) {
      setSelectedTaskId(initialTaskId);
      setTaskDetailPreviewRun(undefined);
    }
  }, [initialTaskId]);

  const sortedRuns = useMemo(() => [...runs].sort((left, right) => right.startedAt - left.startedAt), [runs]);
  const taskById = useMemo(() => new Map(automation.map((item) => [item.id, item])), [automation]);
  const partitions = useMemo(() => partitionWorkbenchRuns(sortedRuns, automation), [sortedRuns, automation]);

  // 高亮直达：若该记录仍在收件箱则切收件箱，否则切执行历史并精准选中。
  const highlightAt = highlight?.at;
  useEffect(() => {
    if (!highlight) return;
    const targetRun = sortedRuns.find((run) => run.id === highlight.runId);
    if (!targetRun) return;
    const inInbox = partitions.attention.some((r) => r.id === targetRun.id)
      || partitions.review.some((r) => r.id === targetRun.id)
      || partitions.briefing.some((r) => r.id === targetRun.id);
    if (inInbox) {
      setView("inbox");
      setInboxSelection({ kind: "run", id: targetRun.id });
    } else {
      setView("history");
      setHistorySelectionId(targetRun.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- at 唯一驱动
  }, [highlightAt]);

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

  const agentNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const agent of settings.agents) names.set(agent.id, agent.name);
    return names;
  }, [settings.agents]);

  const workspaceLabelFor = (ws?: string): string => {
    if (!ws) return "";
    const route = findPersonalRouteByWorkspace(personalRoutes, ws);
    return route ? route.name : (workspaceDisplayName(ws) ?? ws);
  };

  // 工作区筛选选项（Personal 项目路由置顶）
  const allWorkspaces = useMemo(() => {
    const map = new Map<string, string>();
    const add = (ws?: string): void => {
      const trimmed = ws?.trim();
      if (!trimmed) return;
      const key = workspaceKey(trimmed);
      if (!map.has(key)) map.set(key, trimmed);
    };
    for (const route of personalRoutes) add(route.workspace);
    for (const item of queue.active) add(item.workspace);
    for (const item of queue.queued) add(item.workspace);
    for (const run of sortedRuns) add(run.workspace);
    return [...map.values()];
  }, [personalRoutes, queue.active, queue.queued, sortedRuns]);

  const matchesFilter = (queryText: string, wsFilter: string, title: string, agentName: string, workspace?: string, extra?: string): boolean => {
    if (wsFilter !== "all") {
      if (!workspace || workspaceKey(workspace) !== workspaceKey(wsFilter)) return false;
    }
    const kw = queryText.trim().toLowerCase();
    if (!kw) return true;
    const routeName = workspace ? (findPersonalRouteByWorkspace(personalRoutes, workspace)?.name ?? "") : "";
    return title.toLowerCase().includes(kw)
      || agentName.toLowerCase().includes(kw)
      || routeName.toLowerCase().includes(kw)
      || (workspace?.toLowerCase().includes(kw) ?? false)
      || (extra?.toLowerCase().includes(kw) ?? false);
  };

  // 收件箱过滤后分组
  const liveActive = useMemo(
    () => queue.active.filter((item) => matchesFilter(boardQuery, boardWorkspace, item.taskName, item.agentName, item.workspace, item.feedback)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queue.active, boardQuery, boardWorkspace, personalRoutes]
  );
  const liveQueued = useMemo(
    () => queue.queued.filter((item) => matchesFilter(boardQuery, boardWorkspace, item.taskName, item.agentName, item.workspace, item.waitingFor)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queue.queued, boardQuery, boardWorkspace, personalRoutes]
  );
  const attentionList = useMemo(
    () => partitions.attention.filter((run) => matchesFilter(boardQuery, boardWorkspace, run.taskName, run.agentName, run.workspace, run.error ?? run.preview)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partitions.attention, boardQuery, boardWorkspace, personalRoutes]
  );
  const reviewList = useMemo(
    () => partitions.review.filter((run) => matchesFilter(boardQuery, boardWorkspace, run.taskName, run.agentName, run.workspace, run.preview)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partitions.review, boardQuery, boardWorkspace, personalRoutes]
  );
  const briefingList = useMemo(
    () => partitions.briefing.filter((run) => matchesFilter(boardQuery, boardWorkspace, run.taskName, run.agentName, run.workspace, run.preview)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partitions.briefing, boardQuery, boardWorkspace, personalRoutes]
  );

  const inboxItemsCount = attentionList.length + reviewList.length + briefingList.length;
  const totalInboxCount = partitions.attention.length + partitions.review.length + partitions.briefing.length;
  const totalAttentionCount = dispatchPermissions.length + partitions.attentionCount;

  // 收件箱默认选中第一项（保持画布常驻，不再空屏或弹浮层遮挡）
  const resolvedInboxTarget: CanvasTarget | undefined = useMemo(() => {
    const resolveSelection = (sel: CanvasSelection | undefined): CanvasTarget | undefined => {
      if (!sel) return undefined;
      if (sel.kind === "live") {
        const found = queue.active.find((item) => item.taskId === sel.taskId);
        return found ? { kind: "live", active: found } : undefined;
      }
      if (sel.kind === "queued") {
        const found = queue.queued.find((item) => item.taskId === sel.taskId);
        return found ? { kind: "queued", queued: found } : undefined;
      }
      const found = sortedRuns.find((run) => run.id === sel.id);
      if (!found) return undefined;
      const bucket = partitions.attention.some((r) => r.id === found.id)
        ? "attention"
        : partitions.review.some((r) => r.id === found.id)
          ? "review"
          : partitions.briefing.some((r) => r.id === found.id)
            ? "briefing"
            : "archived";
      return { kind: "run", run: found, bucket };
    };

    const explicit = resolveSelection(inboxSelection);
    if (explicit) return explicit;
    if (liveActive[0]) return { kind: "live", active: liveActive[0] };
    if (attentionList[0]) return { kind: "run", run: attentionList[0], bucket: "attention" };
    if (reviewList[0]) return { kind: "run", run: reviewList[0], bucket: "review" };
    if (briefingList[0]) return { kind: "run", run: briefingList[0], bucket: "briefing" };
    if (liveQueued[0]) return { kind: "queued", queued: liveQueued[0] };
    return undefined;
  }, [inboxSelection, queue.active, queue.queued, sortedRuns, partitions, liveActive, attentionList, reviewList, briefingList, liveQueued]);

  // 执行历史视图数据
  const filteredHistoryRuns = useMemo(() => {
    return sortedRuns.filter((run) => {
      if (run.status === "skipped" && !showSkipped) return false;
      if (historyStatus === "ok" && run.status !== "ok" && run.status !== "delivered") return false;
      if (historyStatus === "error" && run.status !== "error") return false;
      if (historyStatus === "aborted" && run.status !== "aborted") return false;
      return matchesFilter(historyQuery, historyWorkspace, run.taskName, run.agentName, run.workspace, run.preview ?? run.error ?? run.skipReason);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedRuns, showSkipped, historyStatus, historyQuery, historyWorkspace, personalRoutes]);

  const historyByDay = useMemo(() => {
    const map = new Map<string, AutomationRunRecord[]>();
    for (const run of filteredHistoryRuns) {
      const label = historyDayLabel(run.startedAt, now);
      const list = map.get(label) ?? [];
      list.push(run);
      map.set(label, list);
    }
    return [...map.entries()];
  }, [filteredHistoryRuns, now]);

  const historyByTask = useMemo(() => {
    const map = new Map<string, { taskId: string; taskName: string; agentName: string; workspace?: string; runs: AutomationRunRecord[]; okCount: number; errCount: number }>();
    for (const run of filteredHistoryRuns) {
      const existing = map.get(run.taskId);
      if (existing) {
        existing.runs.push(run);
        if (run.status === "ok" || run.status === "delivered") existing.okCount += 1;
        else if (run.status === "error") existing.errCount += 1;
      } else {
        map.set(run.taskId, {
          taskId: run.taskId,
          taskName: run.taskName,
          agentName: run.agentName,
          workspace: run.workspace,
          runs: [run],
          okCount: run.status === "ok" || run.status === "delivered" ? 1 : 0,
          errCount: run.status === "error" ? 1 : 0
        });
      }
    }
    return [...map.values()];
  }, [filteredHistoryRuns]);

  const resolvedHistoryTarget: CanvasTarget | undefined = useMemo(() => {
    const picked = (historySelectionId ? filteredHistoryRuns.find((run) => run.id === historySelectionId) : undefined)
      ?? filteredHistoryRuns[0];
    if (!picked) return undefined;
    const bucket = classifyWorkbenchRun(picked, { taskById });
    return { kind: "run", run: picked, bucket };
  }, [historySelectionId, filteredHistoryRuns, taskById]);

  // 定时规则视图数据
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

  const nextScheduledEntry = useMemo(() => {
    let best: { task: AutomationTask; nextAt: number } | undefined;
    for (const task of automation) {
      if (!task.enabled || task.completedAt || task.workspaceIssue) continue;
      const nextAt = nextAutomationRun(task.schedule, now);
      if (nextAt === undefined) continue;
      if (!best || nextAt < best.nextAt) best = { task, nextAt };
    }
    return best;
  }, [automation, now]);

  const handleOpenArtifact = onOpenArtifact ?? (() => {});

  function send(command: Parameters<typeof window.piDesktop.send>[0]): void {
    setActionError(undefined);
    void window.piDesktop.send(command).catch((error: unknown) => {
      setActionError(error instanceof Error ? error.message : "操作失败");
    });
  }

  async function resolvePermission(requestId: string, decision: PermissionDecision): Promise<void> {
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "permission.resolve", id: requestId, decision });
      useDesktopStore.getState().handleRuntimeMessage({ type: "permission.dismiss", id: requestId });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "提交审批失败");
    }
  }

  function handleDispatchSubmit(inputs: AutomationDispatchInput[]): void {
    if (inputs.length === 1) {
      send({ type: "automation.dispatch", input: inputs[0]! });
    } else if (inputs.length > 1) {
      send({ type: "automation.dispatch.batch", inputs });
    }
    setDispatchOpen(false);
    setView("inbox");
  }

  function advanceInboxSelection(removedIds: ReadonlySet<string>): void {
    if (inboxSelection?.kind !== "run" || !removedIds.has(inboxSelection.id)) return;
    const remaining = [...attentionList, ...reviewList, ...briefingList].find((item) => !removedIds.has(item.id));
    setInboxSelection(remaining ? { kind: "run", id: remaining.id } : undefined);
  }

  function handleApproveRun(runId: string): void {
    send({ type: "automation.run.review", runId, reviewState: "approved" });
    advanceInboxSelection(new Set([runId]));
  }

  function handleBatchApprove(runIds: string[]): void {
    if (runIds.length === 0) return;
    send({ type: "automation.run.review.batch", runIds, reviewState: "approved" });
    advanceInboxSelection(new Set(runIds));
  }

  function handleReopenReview(runId: string): void {
    send({ type: "automation.run.review", runId, reviewState: "pending" });
  }

  function handleRejectRun(runId: string, feedback: string): void {
    send({ type: "automation.run.reject", runId, feedback });
    advanceInboxSelection(new Set([runId]));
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

  function openCanvasSession(target: CanvasTarget): void {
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
    `需处理 / 待验收：${totalAttentionCount} 项`,
    `未读简报：${partitions.briefing.length} 条`,
    nextScheduledEntry ? `下次定时：${formatAutomationNextRun(nextScheduledEntry.nextAt, now)}（${nextScheduledEntry.task.name}）` : "当前无待触发定时规则"
  ].join("\n");

  const hasLiveStripContent = dispatchPermissions.length > 0 || liveActive.length > 0 || liveQueued.length > 0;
  const activeCanvasBrowser = resolvedInboxTarget?.kind === "live" && resolvedInboxTarget.active.sessionId
    ? browserBySession.get(resolvedInboxTarget.active.sessionId)
    : undefined;

  function renderInboxCard(run: AutomationRunRecord, bucket: "attention" | "review" | "briefing"): ReactNode {
    const summary = runSummaryLine(run);
    const where = workspaceLabelFor(run.workspace);
    const selected = resolvedInboxTarget?.kind === "run" && resolvedInboxTarget.run.id === run.id;
    const fileCount = run.changedFiles?.length ?? 0;
    const quickTitle = bucket === "attention" ? "忽略并归档" : bucket === "briefing" ? "标为已读" : "直接验收通过并归档";
    return (
      <div
        key={run.id}
        data-run-id={run.id}
        data-bucket={bucket}
        role="button"
        tabIndex={0}
        className={`workbench-inbox-card ${bucket} ${run.status}${selected ? " selected" : ""}`}
        onClick={() => setInboxSelection({ kind: "run", id: run.id })}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "run", id: run.id }); } }}
      >
        <div className="workbench-ticket-top">
          <span className={`automation-runs-status ${bucket === "briefing" ? "briefing" : run.status}`} aria-hidden="true">
            {bucket === "briefing"
              ? <Newspaper size={13} />
              : run.status === "ok"
                ? <CheckCircle2 size={13} />
                : run.status === "aborted"
                  ? <CircleStop size={13} />
                  : <XCircle size={13} />}
          </span>
          <strong title={run.taskName}>{run.taskName}</strong>
          {run.round && run.round > 1 ? <span className="workbench-round-pill">第{run.round}轮</span> : null}
          <button
            type="button"
            className={`workbench-quick-approve${bucket === "attention" ? " dismiss" : ""}`}
            title={quickTitle}
            aria-label={`${quickTitle}：${run.taskName}`}
            onClick={(event) => { event.stopPropagation(); handleApproveRun(run.id); }}
          >
            {bucket === "attention" ? <X size={11} /> : <Check size={11} />}
          </button>
        </div>
        <div className="workbench-ticket-meta">
          <span>{run.agentName}{where ? ` · ${where}` : ""}</span>
          <span>{formatShortTime(run.startedAt, now)}</span>
        </div>
        {summary && <p className={`workbench-ticket-summary ${run.status}`}>{summary}</p>}
        <div className="workbench-ticket-tags">
          {fileCount > 0 && <span className="workbench-mini-tag"><FileCode2 size={9} />改动 {fileCount} 文件</span>}
          {run.reportedToPersonal && <span className="workbench-mini-tag accent"><Radio size={9} />已报总控</span>}
          {run.teamMode && <span className="workbench-mini-tag"><Users size={9} />团队</span>}
          {bucket === "attention" && (
            <span className="workbench-ticket-badge warn">
              {run.timedOut ? "超时中止" : run.status === "aborted" ? "已中止" : "执行失败"}
            </span>
          )}
          {bucket === "review" && <span className="workbench-ticket-badge ok">待验收</span>}
          {bucket === "briefing" && <span className="workbench-ticket-badge briefing">最新一期</span>}
        </div>
      </div>
    );
  }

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
            aria-selected={view === "inbox"}
            className={view === "inbox" ? "active" : ""}
            data-control="automation-runs-tab"
            onClick={() => setView("inbox")}
          >
            <Inbox size={12} />收件箱
            {activeTaskIds.size > 0
              ? <em className="live">{activeTaskIds.size}</em>
              : totalAttentionCount > 0
                ? <em className="review">{totalAttentionCount}</em>
                : partitions.briefing.length > 0
                  ? <em>{partitions.briefing.length}</em>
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
          <button
            type="button"
            role="tab"
            aria-selected={view === "history"}
            className={view === "history" ? "active" : ""}
            data-control="automation-history-tab"
            onClick={() => setView("history")}
          >
            <History size={12} />执行历史<em>{sortedRuns.length}</em>
          </button>
        </nav>

        <span className="automation-center-grow" />

        <span className={`workbench-capacity-pill${hasRunning ? " busy" : ""}`} title={capacityTooltip}>
          <span className={`automation-center-dot ${hasRunning ? "running" : "paused"}`} />
          {hasRunning ? (
            <>执行 <b>{activeTaskIds.size}/{config.maxConcurrent}</b>{queue.queued.length > 0 ? <> · 排队 <b>{queue.queued.length}</b></> : null}</>
          ) : (
            <>并发上限 <b>{config.maxConcurrent}</b>{nextScheduledEntry ? <> · 下次 <b>{formatAutomationNextRun(nextScheduledEntry.nextAt, now)}</b></> : null}</>
          )}
        </span>

        {view !== "tasks" ? (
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

      {view === "inbox" ? (
        <div className="workbench-inbox-shell">
          {/* 顶部动态 Live 运行与审批条：空闲时折叠为紧凑单行，不浪费半屏空白 */}
          <section className={`workbench-live-strip${hasLiveStripContent ? " expanded" : " idle"}`} data-section="live-strip" aria-label="后台实时动态">
            {hasLiveStripContent ? (
              <div className="workbench-live-strip-grid">
                {dispatchPermissions.map((req) => {
                  const dispatch = req.principal.dispatch!;
                  return (
                    <div key={req.id} className="workbench-live-chip approval" data-permission-id={req.id}>
                      <div className="workbench-live-chip-head">
                        <AlertTriangle size={12} className="tone-warn" />
                        <strong>待审批 · {dispatch.agentName}</strong>
                        <span className="workbench-live-chip-ws"><Folder size={10} />{workspaceLabelFor(dispatch.workspace)}</span>
                      </div>
                      <p className="workbench-live-chip-desc" title={req.summary}>{toolLabel(req.toolName)}：{req.summary}</p>
                      <div className="workbench-live-chip-actions">
                        <button type="button" className="automation-center-action danger compact" onClick={() => void resolvePermission(req.id, "deny")}>拒绝</button>
                        <button type="button" className="automation-center-action compact" onClick={() => void resolvePermission(req.id, "allow-once")}>允许一次</button>
                        <button type="button" className="automation-center-action primary compact" onClick={() => void resolvePermission(req.id, "allow-session")}>本次允许</button>
                      </div>
                    </div>
                  );
                })}
                {liveActive.map((item) => {
                  const selected = resolvedInboxTarget?.kind === "live" && resolvedInboxTarget.active.taskId === item.taskId;
                  const bgBrowser = item.sessionId ? browserBySession.get(item.sessionId) : undefined;
                  return (
                    <div
                      key={`live-${item.taskId}`}
                      role="button"
                      tabIndex={0}
                      className={`workbench-live-chip running${selected ? " selected" : ""}`}
                      onClick={() => setInboxSelection({ kind: "live", taskId: item.taskId })}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "live", taskId: item.taskId }); } }}
                    >
                      <div className="workbench-live-chip-head">
                        <Loader2 size={12} className="spinning workbench-running-icon" />
                        <strong title={item.taskName}>{item.taskName}</strong>
                        <span className="workbench-live-elapsed">{formatElapsed(now - item.startedAt)}</span>
                        <button
                          type="button"
                          className="workbench-quick-approve dismiss visible"
                          title="停止本次运行"
                          aria-label={`停止 ${item.taskName}`}
                          onClick={(event) => { event.stopPropagation(); send({ type: "automation.stop", id: item.taskId, agentId: item.agentId }); }}
                        >
                          <Square size={10} />
                        </button>
                      </div>
                      <div className="workbench-live-chip-meta">
                        <span>{item.agentName}{item.workspace ? ` · ${workspaceLabelFor(item.workspace)}` : ""}</span>
                        {bgBrowser && onOpenBackgroundBrowser && (
                          <button
                            type="button"
                            className="workbench-inline-browser-pill"
                            onClick={(event) => { event.stopPropagation(); onOpenBackgroundBrowser(bgBrowser.tabId); }}
                          >
                            <Globe2 size={10} />围观浏览器
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {liveQueued.map((item) => {
                  const selected = resolvedInboxTarget?.kind === "queued" && resolvedInboxTarget.queued.taskId === item.taskId;
                  return (
                    <div
                      key={`queued-${item.taskId}`}
                      role="button"
                      tabIndex={0}
                      className={`workbench-live-chip queued${selected ? " selected" : ""}`}
                      onClick={() => setInboxSelection({ kind: "queued", taskId: item.taskId })}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "queued", taskId: item.taskId }); } }}
                    >
                      <div className="workbench-live-chip-head">
                        <Clock size={12} className="workbench-queued-icon" />
                        <strong title={item.taskName}>{item.taskName}</strong>
                        <button
                          type="button"
                          className="workbench-quick-approve dismiss visible"
                          title="取消排队"
                          aria-label={`取消排队 ${item.taskName}`}
                          onClick={(event) => { event.stopPropagation(); send({ type: "automation.queue.cancel", taskId: item.taskId }); }}
                        >
                          <X size={11} />
                        </button>
                      </div>
                      <div className="workbench-live-chip-meta">
                        <span>{item.agentName}{item.workspace ? ` · ${workspaceLabelFor(item.workspace)}` : ""}</span>
                        <span className="workbench-live-wait-tag">{item.waitingFor}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="workbench-live-idle-row">
                <span className="workbench-live-idle-status">
                  <span className="automation-center-dot scheduled" />
                  后台空闲（并发上限 {config.maxConcurrent}）
                </span>
                {nextScheduledEntry && (
                  <span className="workbench-live-idle-next">
                    <CalendarClock size={11} />
                    下次值守：<strong>{nextScheduledEntry.task.name}</strong> · {formatAutomationNextRun(nextScheduledEntry.nextAt, now)}
                  </span>
                )}
                <span className="automation-center-grow" />
                <span className="workbench-board-tip">
                  {settings.personal?.enabled ? "Personal 总控主线已联动：只读核对自动汇报，改动与简报在此集中处理" : "后台任务在此集中阅读简报、验收改动与处理异常"}
                </span>
              </div>
            )}
          </section>

          {/* 筛选与批量操作栏 */}
          <div className="workbench-board-bar">
            <div className="workbench-board-filters">
              <label className="workbench-board-search">
                <Search size={12} />
                <input
                  value={boardQuery}
                  placeholder="筛选任务、助手或项目路由…"
                  aria-label="筛选收件箱"
                  onChange={(event) => setBoardQuery(event.target.value)}
                />
              </label>
              {allWorkspaces.length > 0 && (
                <label className="workbench-feed-task-select" aria-label="按工作区筛选">
                  <Folder size={11} />
                  <select value={boardWorkspace} onChange={(event) => setBoardWorkspace(event.target.value)}>
                    <option value="all">全部项目 / 工作区</option>
                    {allWorkspaces.map((ws) => <option key={workspaceKey(ws)} value={ws}>{workspaceLabelFor(ws)}</option>)}
                  </select>
                </label>
              )}
            </div>
            <div className="workbench-board-filters">
              {inboxItemsCount > 0 && (
                <button
                  type="button"
                  className="workbench-bar-toggle"
                  data-action="clear-inbox"
                  title="将当前筛选出的全部待处理/待验收/简报一次性归档"
                  onClick={() => handleBatchApprove([...attentionList, ...reviewList, ...briefingList].map((item) => item.id))}
                >
                  <CheckCheck size={12} />全部标已处理（{inboxItemsCount}）
                </button>
              )}
              <button type="button" className="workbench-bar-toggle" onClick={() => setView("history")}>
                <Archive size={11} />执行历史（{sortedRuns.length}）
              </button>
            </div>
          </div>

          {/* Master-Detail 双栏：左高信号收件箱 + 右常驻阅读/验收画布 */}
          <div className="workbench-inbox-stage">
            <aside className="workbench-inbox-list" aria-label="聚焦收件箱">
              {inboxItemsCount === 0 ? (
                <div className="workbench-inbox-empty">
                  <CheckCircle2 size={24} className="tone-ok" />
                  <strong>{totalInboxCount === 0 ? "收件箱已清空" : "没有匹配的条目"}</strong>
                  <p>
                    {totalInboxCount === 0
                      ? "例行自维护已静默归档；新简报与代码改动会出现在这里，旧历史可在「执行历史」按天或按规则回看。"
                      : "清空搜索词或切换项目筛选即可查看全部待处理项。"}
                  </p>
                  <div className="workbench-inbox-empty-actions">
                    <button type="button" className="automation-center-action primary" onClick={() => setDispatchOpen(true)}>
                      <Plus size={12} />派发任务单
                    </button>
                    {sortedRuns.length > 0 && (
                      <button type="button" className="automation-center-action" onClick={() => setView("history")}>
                        <History size={12} />看执行历史
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="workbench-inbox-scroll">
                  {attentionList.length > 0 && (
                    <section className="workbench-inbox-group" data-group="attention" aria-label="需处理分组">
                      <header className="workbench-inbox-group-head attention">
                        <AlertCircle size={12} />
                        <h3>需处理（异常 / 中止）</h3>
                        <em>{attentionList.length}</em>
                        <button
                          type="button"
                          className="workbench-group-clear"
                          onClick={() => handleBatchApprove(attentionList.map((r) => r.id))}
                        >
                          全部忽略
                        </button>
                      </header>
                      <div className="workbench-inbox-cards">
                        {attentionList.map((run) => renderInboxCard(run, "attention"))}
                      </div>
                    </section>
                  )}

                  {reviewList.length > 0 && (
                    <section className="workbench-inbox-group" data-group="review" aria-label="待验收改动分组">
                      <header className="workbench-inbox-group-head review">
                        <FileCode2 size={12} />
                        <h3>待验收改动</h3>
                        <em>{reviewList.length}</em>
                        <button
                          type="button"
                          className="workbench-group-clear"
                          onClick={() => handleBatchApprove(reviewList.map((r) => r.id))}
                        >
                          全部通过
                        </button>
                      </header>
                      <div className="workbench-inbox-cards">
                        {reviewList.map((run) => renderInboxCard(run, "review"))}
                      </div>
                    </section>
                  )}

                  {briefingList.length > 0 && (
                    <section className="workbench-inbox-group" data-group="briefing" aria-label="最新简报分组">
                      <header className="workbench-inbox-group-head briefing">
                        <Newspaper size={12} />
                        <h3>最新简报</h3>
                        <em>{briefingList.length}</em>
                        <button
                          type="button"
                          className="workbench-group-clear"
                          onClick={() => handleBatchApprove(briefingList.map((r) => r.id))}
                        >
                          全部已读
                        </button>
                      </header>
                      <div className="workbench-inbox-cards">
                        {briefingList.map((run) => renderInboxCard(run, "briefing"))}
                      </div>
                    </section>
                  )}
                </div>
              )}
            </aside>

            <main className="workbench-canvas-pane">
              {resolvedInboxTarget ? (
                <ReviewCanvas
                  target={resolvedInboxTarget}
                  tasks={automation}
                  now={now}
                  backgroundBrowser={activeCanvasBrowser}
                  onOpenBackgroundBrowser={onOpenBackgroundBrowser}
                  onOpenFullSession={openCanvasSession}
                  onSelectTask={(taskId) => { setSelectedTaskId(taskId); setView("tasks"); }}
                  onRunTask={(task) => runAction(task)}
                  onStopTask={(taskId, agentId) => send({ type: "automation.stop", id: taskId, agentId })}
                  onCancelQueued={(taskId) => { send({ type: "automation.queue.cancel", taskId }); setInboxSelection(undefined); }}
                  onApproveRun={handleApproveRun}
                  onReopenReview={handleReopenReview}
                  onRejectRun={handleRejectRun}
                  onOpenArtifact={handleOpenArtifact}
                />
              ) : (
                <div className="workbench-canvas-empty">
                  <Sparkles size={24} />
                  <strong>准备就绪</strong>
                  <p>从左侧选择任意简报或待验收任务即可在此直接阅读与操作，或在右上角派发新的后台任务单。</p>
                </div>
              )}
            </main>
          </div>
        </div>
      ) : view === "history" ? (
        <div className="workbench-inbox-shell">
          <div className="workbench-board-bar">
            <div className="workbench-board-filters">
              <label className="workbench-board-search">
                <Search size={12} />
                <input
                  value={historyQuery}
                  placeholder="搜索历史任务、助手或摘要…"
                  aria-label="搜索执行历史"
                  onChange={(event) => setHistoryQuery(event.target.value)}
                />
              </label>
              {allWorkspaces.length > 0 && (
                <label className="workbench-feed-task-select" aria-label="按工作区筛选历史">
                  <Folder size={11} />
                  <select value={historyWorkspace} onChange={(event) => setHistoryWorkspace(event.target.value)}>
                    <option value="all">全部项目 / 工作区</option>
                    {allWorkspaces.map((ws) => <option key={workspaceKey(ws)} value={ws}>{workspaceLabelFor(ws)}</option>)}
                  </select>
                </label>
              )}
              <div className="workbench-seg-group" role="tablist" aria-label="历史状态筛选">
                {([
                  ["all", "全部"],
                  ["ok", "成功"],
                  ["error", "失败"],
                  ["aborted", "已中止"]
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={historyStatus === value}
                    className={historyStatus === value ? "active" : ""}
                    onClick={() => setHistoryStatus(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={`workbench-bar-toggle${showSkipped ? " active" : ""}`}
                aria-pressed={showSkipped}
                onClick={() => setShowSkipped((v) => !v)}
              >
                显示已跳过
              </button>
            </div>
            <div className="workbench-seg-group" role="tablist" aria-label="历史分组方式">
              <button
                type="button"
                role="tab"
                aria-selected={historyGroupMode === "day"}
                className={historyGroupMode === "day" ? "active" : ""}
                onClick={() => setHistoryGroupMode("day")}
              >
                按日期
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={historyGroupMode === "task"}
                className={historyGroupMode === "task" ? "active" : ""}
                data-action="history-group-task"
                onClick={() => setHistoryGroupMode("task")}
              >
                按规则折叠
              </button>
            </div>
          </div>

          <div className="workbench-inbox-stage">
            <aside className="workbench-inbox-list history" aria-label="执行历史列表">
              {filteredHistoryRuns.length === 0 ? (
                <div className="workbench-inbox-empty">
                  <History size={22} />
                  <strong>暂无符合条件的执行历史</strong>
                  <p>任务执行完毕后会按时间自动归档保存在这里。</p>
                </div>
              ) : historyGroupMode === "day" ? (
                <div className="workbench-inbox-scroll">
                  {historyByDay.map(([label, dayRuns]) => (
                    <section key={label} className="workbench-inbox-group">
                      <header className="workbench-inbox-group-head muted">
                        <Clock size={11} />
                        <h3>{label}</h3>
                        <em>{dayRuns.length}</em>
                      </header>
                      <div className="workbench-history-rows">
                        {dayRuns.map((run) => {
                          const selected = resolvedHistoryTarget?.kind === "run" && resolvedHistoryTarget.run.id === run.id;
                          const summary = runSummaryLine(run);
                          const where = workspaceLabelFor(run.workspace);
                          const fileCount = run.changedFiles?.length ?? 0;
                          return (
                            <button
                              key={run.id}
                              type="button"
                              data-run-id={run.id}
                              className={`workbench-history-row ${run.status}${selected ? " selected" : ""}`}
                              onClick={() => setHistorySelectionId(run.id)}
                            >
                              <div className="workbench-ticket-top">
                                <span className={`automation-runs-status ${run.status}`} aria-hidden="true">
                                  {run.status === "skipped" ? <CircleSlash size={12} /> : run.status === "delivered" ? <Check size={12} /> : run.status === "error" ? <XCircle size={12} /> : run.status === "aborted" ? <CircleStop size={12} /> : <CheckCircle2 size={12} />}
                                </span>
                                <strong title={run.taskName}>{run.taskName}</strong>
                                <span className="workbench-history-time">{formatShortTime(run.startedAt, now)}</span>
                              </div>
                              <div className="workbench-ticket-meta">
                                <span>{run.agentName}{where ? ` · ${where}` : ""}</span>
                                <span>
                                  {fileCount > 0 ? `改动 ${fileCount} 文件 · ` : ""}
                                  {run.durationMs > 0 ? formatRunDuration(run.durationMs) : ""}
                                </span>
                              </div>
                              {summary && <p className="workbench-ticket-summary">{summary}</p>}
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <div className="workbench-inbox-scroll">
                  {historyByTask.map((group) => {
                    const expanded = expandedRuleGroups[group.taskId] === true;
                    const latest = group.runs[0]!;
                    const where = workspaceLabelFor(group.workspace);
                    return (
                      <section key={group.taskId} className="workbench-rule-fold">
                        <button
                          type="button"
                          className={`workbench-rule-fold-head${expanded ? " open" : ""}`}
                          onClick={() => {
                            setExpandedRuleGroups((prev) => ({ ...prev, [group.taskId]: !expanded }));
                            setHistorySelectionId(latest.id);
                          }}
                        >
                          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <div className="workbench-rule-fold-copy">
                            <strong>{group.taskName}</strong>
                            <small>
                              {group.agentName}{where ? ` · ${where}` : ""} · 最近 {formatShortTime(latest.startedAt, now)}
                            </small>
                          </div>
                          <span className="workbench-rule-fold-stats">
                            <em>{group.runs.length} 次</em>
                            {group.errCount > 0 && <b className="err">{group.errCount} 失败</b>}
                          </span>
                        </button>
                        {expanded && (
                          <div className="workbench-rule-fold-body">
                            {group.runs.map((run) => {
                              const selected = resolvedHistoryTarget?.kind === "run" && resolvedHistoryTarget.run.id === run.id;
                              const summary = runSummaryLine(run);
                              return (
                                <button
                                  key={run.id}
                                  type="button"
                                  data-run-id={run.id}
                                  className={`workbench-history-row compact ${run.status}${selected ? " selected" : ""}`}
                                  onClick={() => setHistorySelectionId(run.id)}
                                >
                                  <div className="workbench-ticket-top">
                                    <span className={`automation-runs-status ${run.status}`} aria-hidden="true">
                                      {run.status === "error" ? <XCircle size={11} /> : run.status === "aborted" ? <CircleStop size={11} /> : run.status === "skipped" ? <CircleSlash size={11} /> : <CheckCircle2 size={11} />}
                                    </span>
                                    <span>{formatShortTime(run.startedAt, now)}</span>
                                    <span className="workbench-history-time">{run.durationMs > 0 ? formatRunDuration(run.durationMs) : ""}</span>
                                  </div>
                                  {summary && <p className="workbench-ticket-summary">{summary}</p>}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}
            </aside>

            <main className="workbench-canvas-pane">
              {resolvedHistoryTarget ? (
                <ReviewCanvas
                  target={resolvedHistoryTarget}
                  tasks={automation}
                  now={now}
                  onOpenFullSession={openCanvasSession}
                  onSelectTask={(taskId) => { setSelectedTaskId(taskId); setView("tasks"); }}
                  onRunTask={(task) => runAction(task)}
                  onStopTask={(taskId, agentId) => send({ type: "automation.stop", id: taskId, agentId })}
                  onCancelQueued={(taskId) => send({ type: "automation.queue.cancel", taskId })}
                  onApproveRun={handleApproveRun}
                  onReopenReview={handleReopenReview}
                  onRejectRun={handleRejectRun}
                  onOpenArtifact={handleOpenArtifact}
                />
              ) : (
                <div className="workbench-canvas-empty">
                  <History size={24} />
                  <strong>选择任意历史记录查看详情</strong>
                  <p>可切换「按规则折叠」把同一定时任务的数十次运行收拢成一行。</p>
                </div>
              )}
            </main>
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
                <p>定时规则会按周期自动交由所选助手执行，并按「收件箱策略」静默归档、保留最新简报或进入待验收。</p>
                <button type="button" className="automation-center-new" onClick={() => setForm({ mode: "create" })}>
                  <Plus size={14} />新建第一条定时规则
                </button>
              </div>
            ) : (() => {
              const state = automationTaskState(selectedTask, activeTaskIds, queuedTaskIds);
              const running = state === "running";
              const queued = state === "queued";
              const effectivePolicy = inferAutomationCompletionPolicy({
                explicit: selectedTask.completionPolicy,
                trigger: isDispatchTask(selectedTask) ? "dispatch" : "cron",
                taskName: selectedTask.name,
                taskKind: selectedTask.kind
              });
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
                        {selectedTask.workspace ? <span><Folder size={11} />{workspaceLabelFor(selectedTask.workspace)}</span> : null}
                        <span><Cpu size={11} />{selectedTask.model ? selectedTask.model.id : "沿用默认模型"}</span>
                        <span><Key size={11} />{ACCESS_LABEL[selectedTask.accessMode]}</span>
                        <span><Inbox size={11} />{POLICY_LABEL[effectivePolicy]}</span>
                        {selectedTask.reportToPersonal ? <span><Radio size={11} />回报 Personal 总控</span> : null}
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
                      <ReviewCanvas
                        inline
                        target={{ kind: "run", run: taskDetailPreviewRun, bucket: classifyWorkbenchRun(taskDetailPreviewRun, { taskById }) }}
                        tasks={automation}
                        now={now}
                        onOpenFullSession={openCanvasSession}
                        onSelectTask={(taskId) => setSelectedTaskId(taskId)}
                        onRunTask={(task) => runAction(task)}
                        onStopTask={(taskId, agentId) => send({ type: "automation.stop", id: taskId, agentId })}
                        onCancelQueued={(taskId) => send({ type: "automation.queue.cancel", taskId })}
                        onApproveRun={(runId) => { handleApproveRun(runId); setTaskDetailPreviewRun((prev) => (prev && prev.id === runId ? { ...prev, reviewState: "approved" } : prev)); }}
                        onReopenReview={(runId) => { handleReopenReview(runId); setTaskDetailPreviewRun((prev) => (prev && prev.id === runId ? { ...prev, reviewState: "pending" } : prev)); }}
                        onRejectRun={(runId, feedback) => { handleRejectRun(runId, feedback); setTaskDetailPreviewRun(undefined); setView("inbox"); }}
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
                            <ParamRow icon={<Inbox size={11} />} label="收件箱策略" value={`${POLICY_LABEL[effectivePolicy]}${selectedTask.completionPolicy ? "" : "（自动）"}`} />
                            <ParamRow icon={<Radio size={11} />} label="总控汇报" value={selectedTask.reportToPersonal ? "已开启" : "关闭"} />
                            <ParamRow icon={<Bot size={11} />} label="执行助手" value={agentNames.get(selectedTask.agentId) ?? selectedTask.agentId} />
                            <ParamRow icon={<Folder size={11} />} label="工作区" value={selectedTask.workspace ? workspaceLabelFor(selectedTask.workspace) : selectedTask.sessionId ? "关联会话" : "默认工作区"} title={selectedTask.workspace} />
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
