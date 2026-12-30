// 统一全页「任务工作台（类邮箱交付收件箱 + 定时规则 + 已归档）」：
// - 顶部统一单栏（返回对话 · 品牌 · 收件箱/定时规则/已归档分段导航 · 紧凑运行状态胶囊 · 派发任务单主 CTA）；
// - 动态 Live 运行与审批条：仅在存在活跃运行 / 排队 / 后台审批时展开，空闲时不占纵向空间；
// - 收件箱 / 已归档采用类邮箱双栏：左侧 340px（内置搜索/工作区筛选/仅待验收/全部已读 + 分组分隔行列表 + 快捷键提示），
//   右侧常驻邮件阅读画布（默认直接展示完整「最终输出」正文 + 可折叠工作区改动附件条 + 独立「改动文件 / 执行过程」标签 + 底部类邮箱内联回复/验收栏）；
// - 定时规则（tasks）：周期与提醒规则管理 + 提示词/结算策略/Personal 回报参数 + 7 天趋势 + 单任务运行回放；
// - 派发任务单（+ 派发任务单弹窗）：复用 Personal 项目路由表，支持 SOP 模板与多工作区并发派发。

import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Bot,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  CircleStop,
  Clock,
  Cpu,
  ExternalLink,
  FileCode2,
  Folder,
  GitBranch,
  Globe2,
  History,
  Inbox,
  Key,
  Layers,
  Loader2,
  Mail,
  MessageSquare,
  Newspaper,
  Paperclip,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Reply,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Square,
  Sun,
  Timer,
  Trash2,
  Undo2,
  Users,
  X,
  XCircle,
  Zap
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  CalendarTodo,
  ChatMessage,
  DesktopSettings,
  MessageBlock,
  ModelOption,
  PermissionDecision,
  PermissionRequest,
  ProviderOption,
  SessionSummary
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
import {
  countDueTodayCalendarTodos,
  formatDateKey
} from "../../shared/calendar-todo";
import { CalendarTodoView } from "./components/CalendarTodoView";
import { TodayDigestView } from "./components/TodayDigestView";
import { TranscriptTimeline } from "./components/DelegationTranscript";
import {
  PermissionDecisionCanvas,
  QuestionDecisionCanvas,
  SessionNoticeCanvas,
  TeamBlockerCanvas
} from "./components/InboxDecisionCanvas";
import { RichContent } from "./components/RichContent";
import { ExitWrap, useExitPresenceValue } from "./components/Presence";
import {
  collectTeamBlockers,
  collectUnreadSessionNotices,
  enrichPermissionInboxItem,
  enrichQuestionInboxItem,
  matchesSourceFilter,
  type InboxSourceFilter,
  type PermissionInboxItem,
  type QuestionInboxItem,
  type SessionNoticeItem,
  type TeamBlockerItem,
  type UnifiedInboxSelection
} from "./lib/workbench-inbox";
import { useDesktopStore } from "./store";

export type AutomationCenterTab = "today" | "overview" | "calendar" | "tasks" | "runs";
type ActiveView = "today" | "inbox" | "calendar" | "tasks" | "history";
type HistoryGroupMode = "day" | "task";
type HistoryStatusFilter = "all" | "ok" | "error" | "aborted";
type DetailTab = "output" | "files" | "transcript";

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
  initialSelection?: { selection: UnifiedInboxSelection; at: number };
  highlight?: AutomationRunsHighlight;
  onClose(): void;
  /** 进入完整交互会话后由宿主收起工作台。 */
  onOpenSession(): void;
  /** 转写预览里点击产物时由宿主打开预览面板。 */
  onOpenArtifact?(artifact: Artifact): void;
  /** 点击交付物文件行时由宿主在右侧预览面板打开对应工作区文件。 */
  onOpenFile?(relativePath: string, workspace?: string): void;
  /** 点击交付物文件 Diff 按钮时由宿主打开变更对比。 */
  onOpenFileDiff?(workspace: string, relativePath: string): void;
  /** 点击个人 Todo「交给 AI 处理」时由宿主收起工作台并填入输入框。 */
  onHandoffTodo?(todo: CalendarTodo): void;
  /** 从「今日」驾驶舱点击活跃工作区卡片时切换/打开工作区与最新会话。 */
  onOpenWorkspace?(workspace: string, latestSession?: SessionSummary): void;
  /** 内部切换工作台标签时通知宿主同步侧栏高亮与二次点击语义。 */
  onTabChange?(tab: AutomationCenterTab): void;
}

type TaskFilter = "all" | "active" | "paused" | "dispatch";

type CanvasSelection = UnifiedInboxSelection;

type ReviewCanvasTarget =
  | { kind: "run"; run: AutomationRunRecord; bucket: WorkbenchInboxBucket }
  | { kind: "live"; active: AutomationActiveRun }
  | { kind: "queued"; queued: AutomationQueuedRun };

type CanvasTarget =
  | { kind: "permission"; item: PermissionInboxItem }
  | { kind: "question"; item: QuestionInboxItem }
  | { kind: "team-blocker"; item: TeamBlockerItem }
  | { kind: "session-done"; item: SessionNoticeItem }
  | ReviewCanvasTarget;

interface WorkbenchToast {
  message: string;
  undoRunId?: string;
  undoDismissKey?: string;
}

const SOURCE_FILTERS: { value: InboxSourceFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "decision", label: "需我拍板" },
  { value: "automation", label: "定时/派发" },
  { value: "session", label: "后台会话" }
];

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
  cron: "定时规则",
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
  if (tab === "today") return "today";
  if (tab === "calendar") return "calendar";
  if (tab === "tasks") return "tasks";
  if (tab === "runs") return hasHighlight ? "inbox" : "history";
  if (tab === "overview") return "inbox";
  return initialTaskId ? "tasks" : "inbox";
}

function viewToCenterTab(view: ActiveView): AutomationCenterTab {
  if (view === "today") return "today";
  if (view === "calendar") return "calendar";
  if (view === "tasks") return "tasks";
  if (view === "history") return "runs";
  return "overview";
}

/** 推导运行记录的看板验收态（兼容未写入 reviewState 的历史记录）。 */
function effectiveReviewState(run: AutomationRunRecord): AutomationReviewState {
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

/** 从完整转写里提取最后一条包含非空文本块的 assistant 输出，作为邮件正文「最终输出」。 */
function extractFinalOutputTexts(messages: readonly ChatMessage[] | undefined): string[] {
  if (!messages || messages.length === 0) return [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!;
    if (msg.role !== "assistant") continue;
    const texts = msg.blocks
      .filter((block): block is Extract<MessageBlock, { type: "text" }> => block.type === "text" && block.text.trim().length > 0)
      .map((block) => block.text);
    if (texts.length > 0) return texts;
  }
  return [];
}

function computeFileStats(files: readonly AutomationDeliverableFile[]): {
  added: number;
  removed: number;
  addedFiles: number;
  modifiedFiles: number;
  deletedFiles: number;
  renamedFiles: number;
} {
  let added = 0;
  let removed = 0;
  let addedFiles = 0;
  let modifiedFiles = 0;
  let deletedFiles = 0;
  let renamedFiles = 0;
  for (const file of files) {
    added += file.added ?? 0;
    removed += file.removed ?? 0;
    if (file.status === "added") addedFiles += 1;
    else if (file.status === "modified") modifiedFiles += 1;
    else if (file.status === "deleted") deletedFiles += 1;
    else if (file.status === "renamed") renamedFiles += 1;
  }
  return { added, removed, addedFiles, modifiedFiles, deletedFiles, renamedFiles };
}

function formatFileBreakdown(stats: ReturnType<typeof computeFileStats>): string {
  const parts: string[] = [];
  if (stats.addedFiles > 0) parts.push(`新增 ${stats.addedFiles}`);
  if (stats.modifiedFiles > 0) parts.push(`修改 ${stats.modifiedFiles}`);
  if (stats.deletedFiles > 0) parts.push(`删除 ${stats.deletedFiles}`);
  if (stats.renamedFiles > 0) parts.push(`重命名 ${stats.renamedFiles}`);
  return parts.join(" · ");
}

function compactAttachmentChipLabel(filePath: string): string {
  if (filePath.length <= 24) return filePath;
  const normalized = filePath.replaceAll("\\", "/");
  return normalized.split("/").pop() || filePath;
}

function agentInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? Array.from(trimmed)[0]!.toUpperCase() : "A";
}

function ParamRow({ icon, label, value, title }: { icon: ReactNode; label: string; value: ReactNode; title?: string }): ReactNode {
  return <div className="automation-center-param" title={title}><span className="automation-center-param-icon">{icon}</span><span>{label}</span><b>{value}</b></div>;
}

/**
 * 类邮箱常驻阅读 / 验收画布（Master-Detail 右栏，或规则详情内联预览）：
 * - 邮件信封头：状态徽标 + 标题 + 右上角次级动作（完整对话 / 重跑 / 刷新）+ 发件助手/工作区/模型/耗时元信息 + 简洁下划线标签；
 * - 默认标签「最终输出」直接以邮件正文形态渲染最后一段完整输出，工作区改动文件收敛为顶部可折叠附件条；
 * - 独立标签「改动文件」与「执行过程」按需展开；
 * - 底部粘性类邮箱快捷回复输入触发条 + 紧致主按钮（验收通过 / 标为已读并归档 / 重新运行）。
 */
function ReviewCanvas({
  target,
  tasks,
  now,
  workspaceLabelFor,
  replySignal = 0,
  onOpenFullSession,
  onSelectTask,
  onRunTask,
  onStopTask,
  onCancelQueued,
  onApproveRun,
  onReopenReview,
  onRejectRun,
  onSaveAsSchedule,
  onPushToIm,
  onOpenArtifact,
  onOpenFile,
  onOpenFileDiff,
  onOpenBackgroundBrowser,
  backgroundBrowser,
  onClose,
  inline = false
}: {
  target: ReviewCanvasTarget;
  tasks: readonly AutomationTask[];
  now: number;
  workspaceLabelFor(ws?: string): string;
  replySignal?: number;
  onOpenFullSession(target: ReviewCanvasTarget): void;
  onSelectTask(taskId: string): void;
  onRunTask(task: AutomationTask): void;
  onStopTask(taskId: string, agentId: string): void;
  onCancelQueued(taskId: string): void;
  onApproveRun(runId: string): void;
  onReopenReview(runId: string): void;
  onRejectRun(runId: string, feedback: string): void;
  onSaveAsSchedule?(run: AutomationRunRecord, linkedTask?: AutomationTask): void;
  onPushToIm?(run: AutomationRunRecord): void;
  onOpenArtifact(artifact: Artifact): void;
  onOpenFile?(relativePath: string, workspace?: string): void;
  onOpenFileDiff?(workspace: string, relativePath: string): void;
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
  const targetRunStatus = isRun ? target.run.status : undefined;
  const targetSessionId = isRun ? target.run.sessionId : isLive ? target.active.sessionId : undefined;
  const targetAgentId = isRun ? target.run.agentId : isLive ? target.active.agentId : target.queued.agentId;

  const isBriefing = isRun && target.bucket === "briefing";
  const isAttention = isRun && target.bucket === "attention";

  const [detailTab, setDetailTab] = useState<DetailTab>(() => (isLive ? "transcript" : "output"));
  const [attachExpanded, setAttachExpanded] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectText, setRejectText] = useState("");
  const replyTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setDetailTab(isLive ? "transcript" : "output");
    setAttachExpanded(false);
    setRejectOpen(false);
    setRejectText("");
  }, [key, isLive, isQueued]);

  // 键盘快捷键 R 唤起内联回复框。
  useEffect(() => {
    if (replySignal <= 0 || !isRun || targetRunStatus === "skipped") return;
    setRejectOpen(true);
  }, [replySignal, isRun, targetRunStatus]);

  useEffect(() => {
    if (!rejectOpen) return;
    const frame = window.requestAnimationFrame(() => replyTextareaRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [rejectOpen]);

  // 预拉转写：实时任务 2.5s 轮询，历史/收件箱条目打开即预载以直接呈现完整最终输出。
  // 仅依赖原始标识字段，避免父组件 1Hz 时钟重渲染传入新 target 引用时反复重发 IPC。
  useEffect(() => {
    if (isQueued || !key) return;
    if (isRun && (targetRunStatus === "skipped" || !targetSessionId)) return;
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
  }, [isQueued, isRun, isLive, key, targetRunId, targetRunStatus, targetSessionId, targetAgentId]);

  const taskId = isRun ? target.run.taskId : isLive ? target.active.taskId : target.queued.taskId;
  const taskName = isRun ? target.run.taskName : isLive ? target.active.taskName : target.queued.taskName;
  const agentName = isRun ? target.run.agentName : isLive ? target.active.agentName : target.queued.agentName;
  const agentId = targetAgentId;
  const workspace = isRun ? target.run.workspace : isLive ? target.active.workspace : target.queued.workspace;
  const workspaceName = workspaceLabelFor(workspace);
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
                    ? "已验收归档"
                    : reviewState === "reworked"
                      ? "已打回续跑"
                      : AUTOMATION_LAST_RUN_LABEL[target.run.status as keyof typeof AUTOMATION_LAST_RUN_LABEL] ?? target.run.status;

  const fullSummary = isRun && target.run.preview ? plainTextAutomationPreview(target.run.preview, 1_200) : undefined;
  const changedFiles = useMemo(() => (isRun ? (target.run.changedFiles ?? []) : []), [isRun, target]);
  const fileStats = useMemo(() => computeFileStats(changedFiles), [changedFiles]);
  const finalOutputTexts = useMemo(() => extractFinalOutputTexts(transcript?.messages), [transcript?.messages]);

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

  function renderFileRows(files: readonly AutomationDeliverableFile[]): ReactNode {
    return (
      <ul className="workbench-file-list-email">
        {files.map((file) => {
          const canOpen = Boolean(workspace && onOpenFile && file.status !== "deleted");
          const canDiff = Boolean(workspace && onOpenFileDiff);
          return (
            <li key={file.path} className={`workbench-file-row-email${canOpen ? " is-clickable" : ""}`}>
              <span className={`workbench-file-status ${file.status}`}>{FILE_STATUS_LABEL[file.status]}</span>
              {canOpen ? (
                <button
                  type="button"
                  className="workbench-file-open-btn"
                  title={`预览 ${file.path}`}
                  onClick={() => onOpenFile?.(file.path, workspace)}
                >
                  <code>{file.path}</code>
                </button>
              ) : (
                <code title={file.path}>{file.path}</code>
              )}
              {(file.added !== undefined || file.removed !== undefined) && (
                <span className="workbench-file-stat">
                  {file.added ? <b className="add">+{file.added}</b> : null}
                  {file.removed ? <b className="del">-{file.removed}</b> : null}
                </span>
              )}
              {canDiff && workspace && (
                <button
                  type="button"
                  className="workbench-file-diff-btn"
                  title={`查看 ${file.path} 变更 Diff`}
                  onClick={() => onOpenFileDiff?.(workspace, file.path)}
                >
                  Diff
                </button>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  const previewFiles = changedFiles.slice(0, 3);
  const remainingFiles = Math.max(0, changedFiles.length - previewFiles.length);
  const fileBreakdown = formatFileBreakdown(fileStats);

  return (
    <section className={`workbench-drawer${inline ? " inline" : " canvas"}`} aria-label="交付验收详情">
      {/* 邮件信封头 + 右上角次级工具栏 + 简洁下划线标签 */}
      <header className="workbench-drawer-head">
        <div className="workbench-drawer-top-row">
          <div className="workbench-drawer-title-col">
            <div className="workbench-drawer-badges">
              <span className={`workbench-status-pill ${statusTone}`}>
                {isLive ? <Loader2 size={11} className="spinning" /> : isQueued ? <Clock size={11} /> : target.run.status === "error" ? <XCircle size={11} /> : target.run.status === "aborted" ? <CircleStop size={11} /> : target.run.status === "skipped" ? <CircleSlash size={11} /> : isBriefing ? <Newspaper size={11} /> : <CheckCircle2 size={11} />}
                {statusLabel}
              </span>
              {round && round > 1 ? <span className="workbench-round-pill">第 {round} 轮</span> : null}
              {isRun && changedFiles.length > 0 ? (
                <span className="workbench-meta-chip" title={`本次运行客观检测到 ${changedFiles.length} 个文件变动`}>
                  <FileCode2 size={10} />
                  改动 {changedFiles.length} 文件{fileStats.added || fileStats.removed ? ` (+${fileStats.added}/-${fileStats.removed})` : ""}
                </span>
              ) : null}
              {isRun && target.run.worktreeBranch ? (
                <span className="workbench-meta-chip" title={`Worktree 隔离分支：${target.run.worktreeBranch}`}>
                  <GitBranch size={10} />
                  {target.run.worktreeBranch}
                </span>
              ) : null}
              {isRun && (target.run.deliverables?.length ?? 0) > 0 ? (
                <span className="workbench-meta-chip" title="助手显式声明的可验证产物">
                  <Paperclip size={10} />
                  产物 {target.run.deliverables!.length} 项
                </span>
              ) : null}
              {isRun && target.run.reportedToPersonal ? <span className="workbench-meta-chip" title="已自动向 Personal 总控主线汇报"><Radio size={10} />已报总控</span> : null}
              {teamMode ? <span className="workbench-meta-chip"><Users size={10} />团队模式</span> : null}
            </div>
            <h1 className="workbench-drawer-subject" title={taskName}>{taskName}</h1>
          </div>

          <div className="workbench-drawer-toolbar">
            {isLive && backgroundBrowser && onOpenBackgroundBrowser && (
              <button
                type="button"
                className="workbench-inline-browser-pill"
                onClick={() => onOpenBackgroundBrowser(backgroundBrowser.tabId)}
              >
                <Globe2 size={12} />
                <span>{backgroundBrowser.handoffReason ? `需人工接管：${backgroundBrowser.handoffReason}` : backgroundBrowser.automating ? `浏览器：${backgroundBrowser.automating}` : "围观浏览器"}</span>
              </button>
            )}
            {canOpenSession && (
              <button type="button" className="workbench-toolbar-btn" title="打开原会话上下文" onClick={() => onOpenFullSession(target)}>
                <MessageSquare size={13} />
                <span>完整对话</span>
              </button>
            )}
            {isRun && linkedTask && (
              <button
                type="button"
                className="workbench-toolbar-btn"
                data-control="automation-run"
                disabled={Boolean(linkedTask.workspaceIssue)}
                title="使用相同指令重新执行"
                onClick={() => onRunTask(linkedTask)}
              >
                <RotateCcw size={13} />
                <span>重跑</span>
              </button>
            )}
            {isRun && onSaveAsSchedule && (!linkedTask || isDispatchTask(linkedTask)) && (
              <button
                type="button"
                className="workbench-toolbar-btn"
                title="将此次派发任务沉淀为周期定时规则"
                onClick={() => onSaveAsSchedule(target.run, linkedTask)}
              >
                <CalendarClock size={13} />
                <span>存为定时规则</span>
              </button>
            )}
            {isRun && onPushToIm && target.run.status !== "skipped" && (
              <button
                type="button"
                className="workbench-toolbar-btn"
                title="将执行摘要与可读产物发送到外部 IM（如飞书）"
                onClick={() => onPushToIm(target.run)}
              >
                <Send size={13} />
                <span>发到飞书</span>
              </button>
            )}
            {linkedTask && !inline && !isDispatchTask(linkedTask) && (
              <button type="button" className="workbench-toolbar-btn icon-only" title="查看定时规则" aria-label="查看定时规则" onClick={() => onSelectTask(linkedTask.id)}>
                <Layers size={13} />
              </button>
            )}
            {canOpenSession && (
              <button type="button" className="workbench-toolbar-btn icon-only" title="刷新内容" aria-label="刷新内容" onClick={refreshNow}>
                <RefreshCw size={13} />
              </button>
            )}
            {onClose && (
              <button type="button" className="workbench-toolbar-btn icon-only" title="关闭详情" aria-label="关闭详情" onClick={onClose}>
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* 发件人信封元信息行 */}
        <div className="workbench-envelope-meta">
          <div className="workbench-envelope-sender">
            <span className="workbench-agent-chip">
              <span className="workbench-agent-avatar" aria-hidden="true">{agentInitial(agentName)}</span>
              <strong>{agentName}</strong>
            </span>
            {workspaceName && (
              <>
                <span className="workbench-meta-sep" aria-hidden="true">·</span>
                <span title={workspace}>工作区：<b>{workspaceName}</b></span>
              </>
            )}
            <span className="workbench-meta-sep" aria-hidden="true">·</span>
            <span>{TRIGGER_LABEL[trigger]}</span>
            {modelId && (
              <>
                <span className="workbench-meta-sep" aria-hidden="true">·</span>
                <code className="workbench-meta-mono">{modelId}</code>
              </>
            )}
            {skillName && (
              <>
                <span className="workbench-meta-sep" aria-hidden="true">·</span>
                <span className="workbench-meta-skill"><Sparkles size={11} />/skill:{skillName}</span>
              </>
            )}
          </div>
          <div className="workbench-envelope-time">
            {formatShortTime(startedAt, now)}
            {durationMs > 0 ? ` · 耗时 ${formatRunDuration(durationMs)}` : ""}
          </div>
        </div>

        {/* 简洁下划线标签（默认「最终输出」） */}
        {!isQueued && (
          <div className="workbench-drawer-tabs" role="tablist" aria-label="详情内容切换">
            <button
              type="button"
              role="tab"
              aria-selected={detailTab === "output"}
              className={detailTab === "output" ? "active" : ""}
              onClick={() => setDetailTab("output")}
            >
              <span>最终输出</span>
            </button>
            {isRun && target.run.status !== "skipped" && (
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === "files"}
                className={detailTab === "files" ? "active" : ""}
                onClick={() => setDetailTab("files")}
              >
                <span>改动文件</span>
                {changedFiles.length > 0 ? <em>{changedFiles.length}</em> : null}
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={detailTab === "transcript"}
              className={detailTab === "transcript" ? "active" : ""}
              onClick={() => setDetailTab("transcript")}
            >
              <span>执行过程</span>
              {isLive ? <em className="live">实时</em> : transcript?.messages.length ? <em>{transcript.messages.length}</em> : null}
            </button>
          </div>
        )}
      </header>

      {/* 阅读正文区 */}
      <div className="workbench-drawer-body">
        <div className="workbench-reading-column">
          {isQueued ? (
            <div className="workbench-summary-stack">
              <div className="workbench-callout warning">
                <Clock size={14} />
                <span>当前正在队列等待：<strong>{target.queued.waitingFor}</strong></span>
              </div>
              {feedback && (
                <div className="workbench-lead-card">
                  <div className="workbench-lead-card-label">补充修改意见（第 {round ?? 2} 轮）</div>
                  <p>{feedback}</p>
                </div>
              )}
              {linkedTask?.prompt && (
                <div className="workbench-lead-card">
                  <div className="workbench-lead-card-label">任务要求</div>
                  <p>{linkedTask.prompt}</p>
                </div>
              )}
            </div>
          ) : detailTab === "output" ? (
            <div className="workbench-output-view">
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

              {/* 类邮箱折叠附件条（默认收起，不挤占最终输出正文） */}
              {changedFiles.length > 0 && (
                <div className="workbench-attach-drawer" data-section="attachments">
                  <button
                    type="button"
                    className="workbench-attach-summary"
                    aria-expanded={attachExpanded}
                    onClick={() => setAttachExpanded((prev) => !prev)}
                  >
                    <div className="workbench-attach-left">
                      <span className="workbench-attach-title">
                        <Paperclip size={13} />
                        <span>附件：工作区改动 {changedFiles.length} 个文件</span>
                      </span>
                      {(fileStats.added > 0 || fileStats.removed > 0) && (
                        <span className="workbench-attach-diff">
                          {fileStats.added > 0 ? <b className="add">+{fileStats.added}</b> : null}
                          {fileStats.removed > 0 ? <b className="del">-{fileStats.removed}</b> : null}
                        </span>
                      )}
                      {!attachExpanded && (
                        <span className="workbench-attach-chips">
                          {previewFiles.map((file) => (
                            <span key={file.path} className="workbench-attach-chip" title={file.path}>
                              {compactAttachmentChipLabel(file.path)}
                            </span>
                          ))}
                          {remainingFiles > 0 ? <span className="workbench-attach-more">+{remainingFiles}</span> : null}
                        </span>
                      )}
                    </div>
                    <span className="workbench-attach-toggle">
                      <span>{attachExpanded ? "收起附件" : "展开查看"}</span>
                      <ChevronDown size={13} className={attachExpanded ? "rotated" : ""} />
                    </span>
                  </button>

                  {attachExpanded && (
                    <div className="workbench-attach-body">
                      <div className="workbench-attach-body-head">
                        <span>{fileBreakdown || `共 ${changedFiles.length} 个文件`}</span>
                        <button type="button" className="workbench-attach-link" onClick={() => setDetailTab("files")}>
                          在独立标签页查看全部 →
                        </button>
                      </div>
                      <div className="workbench-attach-scroll">
                        {renderFileRows(changedFiles)}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 邮件正文：默认直接渲染完整最终输出 */}
              {finalOutputTexts.length > 0 ? (
                <article className="workbench-mail-prose">
                  {finalOutputTexts.map((text, index) => (
                    <RichContent
                      key={`${key ?? "run"}-${index}`}
                      streaming={false}
                      workspace={workspace}
                      artifactPrefix={`workbench-output-${key ?? "run"}-${index}`}
                      onOpenArtifact={onOpenArtifact}
                    >
                      {text}
                    </RichContent>
                  ))}
                </article>
              ) : isLive ? (
                <div className="workbench-lead-card">
                  <div className="workbench-lead-card-label">运行状态</div>
                  <p>
                    助手正在后台工作区独立执行中（已运行 {formatElapsed(durationMs)}）。切换到「执行过程」可实时查看每一步工具调用与输出。
                    {target.kind === "live" && target.active.todoProgress && target.active.todoProgress.total > 0
                      ? ` 当前进度 ${target.active.todoProgress.done}/${target.active.todoProgress.total}${target.active.todoProgress.current ? `：${target.active.todoProgress.current}` : ""}。`
                      : ""}
                    {target.kind === "live" && target.active.activeTool
                      ? ` 正在执行 ${target.active.activeTool.label ?? target.active.activeTool.name}。`
                      : ""}
                  </p>
                </div>
              ) : canOpenSession && transcript === undefined && !transcriptError ? (
                <>
                  {fullSummary ? (
                    <div className="workbench-lead-card">
                      <div className="workbench-lead-card-label">交付结论摘要</div>
                      <p>{fullSummary}</p>
                    </div>
                  ) : null}
                  <div className="workbench-inline-loading">
                    <Loader2 size={14} className="spinning" />
                    <span>正在载入完整最终输出…</span>
                  </div>
                </>
              ) : fullSummary ? (
                <div className="workbench-lead-card">
                  <div className="workbench-lead-card-label">最终交付结论</div>
                  <p>{fullSummary}</p>
                </div>
              ) : transcriptError ? (
                <div className="workbench-inspector-placeholder">
                  <AlertCircle size={18} />
                  <span>{transcriptError}</span>
                </div>
              ) : isRun && target.run.status === "ok" ? (
                <div className="workbench-lead-card">
                  <div className="workbench-lead-card-label">交付说明</div>
                  <p className="muted">已完成执行，可切换「执行过程」或点击右上角「完整对话」查看原始上下文。</p>
                </div>
              ) : null}

              {linkedTask?.prompt && (
                <details className="workbench-prompt-details">
                  <summary>
                    <ChevronRight size={12} />
                    <span>查看原任务要求</span>
                  </summary>
                  <p>{linkedTask.prompt}</p>
                </details>
              )}
            </div>
          ) : detailTab === "files" ? (
            <div className="workbench-files-view">
              {changedFiles.length === 0 ? (
                <div className="workbench-inspector-placeholder">
                  <span>该任务未产生工作区文件改动</span>
                </div>
              ) : (
                <>
                  <div className="workbench-files-summary">
                    <span>共 {changedFiles.length} 个文件{fileBreakdown ? `（${fileBreakdown}）` : ""}</span>
                    {(fileStats.added > 0 || fileStats.removed > 0) && (
                      <span className="workbench-attach-diff">
                        {fileStats.added > 0 ? <b className="add">+{fileStats.added}</b> : null}
                        {fileStats.removed > 0 ? <b className="del">-{fileStats.removed}</b> : null}
                      </span>
                    )}
                  </div>
                  <div className="workbench-files-card">
                    {renderFileRows(changedFiles)}
                  </div>
                </>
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
                  <span>正在读取执行过程…</span>
                </div>
              ) : transcript.messages.length === 0 ? (
                <div className="workbench-inspector-placeholder">
                  <span>{isLive ? "助手已启动，正在等待首条输出…" : "该次运行尚未产生可展示的对话消息。"}</span>
                </div>
              ) : (
                <>
                  <div className="workbench-transcript-hint">
                    执行过程与完整工具调用（如需继续交互可点击右上角「完整对话」）
                  </div>
                  <TranscriptTimeline messages={transcript.messages} onOpenArtifact={onOpenArtifact} />
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 底部粘性类邮箱快捷回复 + 决策栏 */}
      <footer className="workbench-drawer-foot">
        <div className="workbench-footer-inner">
          {isRun && rejectOpen ? (
            <div className="workbench-reject-box">
              <div className="workbench-reject-head">
                <span>回复给 <strong>{agentName}</strong>（打回并在原后台会话继续处理）</span>
                <button type="button" className="workbench-reject-cancel" onClick={() => setRejectOpen(false)}>取消</button>
              </div>
              <textarea
                ref={replyTextareaRef}
                rows={3}
                value={rejectText}
                placeholder="例如：把报错根因补进文档并重新跑通回归测试…（Ctrl/Cmd + Enter 发送）"
                onChange={(event) => setRejectText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    submitReject();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setRejectOpen(false);
                  }
                }}
              />
              <div className="workbench-reject-actions">
                <button type="button" className="automation-center-action" onClick={() => setRejectOpen(false)}>取消</button>
                <button type="button" className="workbench-reject-submit" disabled={!rejectText.trim()} onClick={submitReject}>
                  <Undo2 size={12} />确认打回续跑
                </button>
              </div>
            </div>
          ) : isQueued ? (
            <div className="workbench-footer-row">
              <span className="workbench-footer-note">正在队列等待：{target.queued.waitingFor}</span>
              <button type="button" className="automation-center-action danger" onClick={() => onCancelQueued(target.queued.taskId)}>
                <X size={12} />取消排队
              </button>
            </div>
          ) : isLive ? (
            <div className="workbench-footer-row">
              <span className="workbench-footer-note">
                <Loader2 size={13} className="spinning" />
                <span>
                  后台执行中 · 已耗时 {formatElapsed(durationMs)}
                  {target.kind === "live" && target.active.todoProgress && target.active.todoProgress.total > 0
                    ? ` · 进度 ${target.active.todoProgress.done}/${target.active.todoProgress.total}`
                    : ""}
                  {target.kind === "live" && target.active.activeTool
                    ? ` · ${target.active.activeTool.label ?? target.active.activeTool.name}`
                    : ""}
                </span>
              </span>
              <div className="workbench-footer-btns">
                {canOpenSession && (
                  <button type="button" className="workbench-approve-btn" onClick={() => onOpenFullSession(target)}>
                    <ExternalLink size={13} />进入会话接管
                  </button>
                )}
                <button type="button" className="automation-center-action danger" data-control="automation-stop" onClick={() => onStopTask(taskId, agentId)}>
                  <Square size={11} />停止本次
                </button>
              </div>
            </div>
          ) : isAttention ? (
            <div className="workbench-footer-row">
              <button
                type="button"
                className="workbench-reply-trigger"
                data-action="reject-run"
                onClick={() => setRejectOpen(true)}
              >
                <Reply size={14} />
                <span>像回复邮件一样输入补充要求，打回给 {agentName} 继续处理…</span>
              </button>
              <div className="workbench-footer-btns">
                <button type="button" className="workbench-toolbar-btn" data-action="approve-run" onClick={() => onApproveRun(target.run.id)}>
                  <X size={13} />忽略归档
                </button>
                {linkedTask && (
                  <button type="button" className="workbench-approve-btn" disabled={Boolean(linkedTask.workspaceIssue)} onClick={() => onRunTask(linkedTask)}>
                    <Play size={13} />重新运行
                  </button>
                )}
              </div>
            </div>
          ) : isBriefing ? (
            <div className="workbench-footer-row">
              <button
                type="button"
                className="workbench-reply-trigger"
                data-action="reject-run"
                onClick={() => setRejectOpen(true)}
              >
                <Reply size={14} />
                <span>输入追问或后续要求，发给 {agentName} 继续跟进…</span>
              </button>
              <button type="button" className="workbench-approve-btn" data-action="approve-run" onClick={() => onApproveRun(target.run.id)}>
                <Check size={14} />标为已读并归档
              </button>
            </div>
          ) : reviewState === "pending" ? (
            <div className="workbench-footer-row">
              {target.run.status !== "skipped" ? (
                <button
                  type="button"
                  className="workbench-reply-trigger"
                  data-action="reject-run"
                  onClick={() => setRejectOpen(true)}
                >
                  <Reply size={14} />
                  <span>像回复邮件一样输入补充要求，打回给 {agentName} 继续处理…</span>
                </button>
              ) : (
                <span className="workbench-footer-note">本轮已跳过，无需审核。</span>
              )}
              <button type="button" className="workbench-approve-btn" data-action="approve-run" onClick={() => onApproveRun(target.run.id)}>
                <Check size={14} />验收通过（归档）
              </button>
            </div>
          ) : (
            <div className="workbench-footer-row">
              <span className="workbench-footer-status">
                <Check size={14} />
                <span>
                  {target.run.status === "skipped"
                    ? "该条记录已跳过并归档"
                    : reviewState === "reworked"
                      ? "此任务已打回续跑并归档"
                      : "此任务已验收通过并归档"}
                </span>
              </span>
              <div className="workbench-footer-btns">
                {target.run.status !== "skipped" && (
                  <button type="button" className="workbench-toolbar-btn" data-action="reject-run" onClick={() => setRejectOpen(true)}>
                    <Reply size={13} />追问续跑
                  </button>
                )}
                {target.run.status !== "skipped" && (
                  <button type="button" className="workbench-toolbar-btn" onClick={() => onReopenReview(target.run.id)}>
                    <RotateCcw size={13} />移回收件箱
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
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
  permissions: permissionsProp,
  backgroundBrowsers = [],
  onOpenBackgroundBrowser,
  initialTab,
  initialTaskId,
  initialSelection,
  highlight,
  onClose,
  onOpenSession,
  onOpenArtifact,
  onOpenFile,
  onOpenFileDiff,
  onHandoffTodo,
  onOpenWorkspace,
  onTabChange
}: AutomationCenterProps): ReactNode {
  const automation = useDesktopStore((state) => state.automation);
  const runs = useDesktopStore((state) => state.automationRuns);
  const live = useDesktopStore((state) => state.automationRun);
  const queue = useDesktopStore((state) => state.automationQueue);
  const config = useDesktopStore((state) => state.automationConfig);
  const calendarTodos = useDesktopStore((state) => state.calendarTodos);
  const storePermissions = useDesktopStore((state) => state.permissions);
  const questions = useDesktopStore((state) => state.questions);
  const snapshot = useDesktopStore((state) => state.snapshot);
  const paneStates = useDesktopStore((state) => state.paneStates);
  const parkedPanels = useDesktopStore((state) => state.parkedPanels);
  const dismissedInboxKeys = useDesktopStore((state) => state.dismissedInboxKeys);
  const dismissInboxKey = useDesktopStore((state) => state.dismissInboxKey);
  const dismissInboxKeys = useDesktopStore((state) => state.dismissInboxKeys);
  const restoreInboxKey = useDesktopStore((state) => state.restoreInboxKey);
  const permissions = permissionsProp ?? storePermissions;

  const [view, setView] = useState<ActiveView>(() => normalizeView(initialTab, initialTaskId, Boolean(highlight)));
  const [selectedTaskId, setSelectedTaskId] = useState<string | undefined>(initialTaskId);
  const [inboxSelection, setInboxSelection] = useState<CanvasSelection | undefined>(() =>
    initialSelection?.selection ?? (highlight ? { kind: "run", id: highlight.runId } : undefined)
  );
  const [historySelectionId, setHistorySelectionId] = useState<string | undefined>(undefined);
  const [taskDetailPreviewRun, setTaskDetailPreviewRun] = useState<AutomationRunRecord | undefined>(undefined);

  // 收件箱筛选
  const [boardQuery, setBoardQuery] = useState("");
  const [boardWorkspace, setBoardWorkspace] = useState<string>("all");
  const [onlyPending, setOnlyPending] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<InboxSourceFilter>("all");

  // 已归档 / 执行历史筛选与折叠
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
  const [form, setForm] = useState<{ mode: "create"; prefill?: AutomationTask } | { mode: "edit"; task: AutomationTask } | null>(null);
  const [actionError, setActionError] = useState<string>();
  const [toast, setToast] = useState<WorkbenchToast | null>(null);
  const [replySignal, setReplySignal] = useState(0);
  const toastTimerRef = useRef<number | undefined>(undefined);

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

  const onTabChangeRef = useRef(onTabChange);
  onTabChangeRef.current = onTabChange;

  useEffect(() => {
    onTabChangeRef.current?.(viewToCenterTab(view));
  }, [view]);

  useEffect(() => {
    if (initialTab) setView(normalizeView(initialTab, initialTaskId, Boolean(highlight)));
  }, [initialTab, initialTaskId, highlight]);

  useEffect(() => {
    if (initialTaskId) {
      setSelectedTaskId(initialTaskId);
      setTaskDetailPreviewRun(undefined);
    }
  }, [initialTaskId]);

  const initialSelectionAt = initialSelection?.at;
  useEffect(() => {
    if (!initialSelection) return;
    setView("inbox");
    setInboxSelection(initialSelection.selection);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- at 唯一驱动
  }, [initialSelectionAt]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  function showWorkbenchToast(message: string, undo?: { undoRunId?: string; undoDismissKey?: string }): void {
    setToast({ message, ...undo });
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = undefined;
    }, 4_000);
  }

  const sortedRuns = useMemo(() => [...runs].sort((left, right) => right.startedAt - left.startedAt), [runs]);
  const taskById = useMemo(() => new Map(automation.map((item) => [item.id, item])), [automation]);
  const partitions = useMemo(() => partitionWorkbenchRuns(sortedRuns, automation), [sortedRuns, automation]);

  // 高亮直达：若该记录仍在收件箱则切收件箱，否则切已归档并精准选中。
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

  const dismissedSet = useMemo(() => new Set(dismissedInboxKeys), [dismissedInboxKeys]);

  // 跨来源待拍板与未读会话回执
  const permissionInboxItems = useMemo(
    () => permissions.map((req) => enrichPermissionInboxItem(req, snapshot.sessions, agentNames)),
    [permissions, snapshot.sessions, agentNames]
  );
  const questionInboxItems = useMemo(
    () => questions.map((req) => enrichQuestionInboxItem(req, snapshot.sessions, agentNames)),
    [questions, snapshot.sessions, agentNames]
  );
  const teamBlockerItems = useMemo(
    () => collectTeamBlockers({ snapshot, paneStates, parkedPanels, sessions: snapshot.sessions, agentNames, dismissedKeys: dismissedSet }),
    [snapshot, paneStates, parkedPanels, agentNames, dismissedSet]
  );
  const sessionNoticeItems = useMemo(
    () => collectUnreadSessionNotices({ sessions: snapshot.sessions, agentNames, dismissedKeys: dismissedSet }),
    [snapshot.sessions, agentNames, dismissedSet]
  );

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
    for (const item of permissionInboxItems) add(item.workspace);
    for (const item of questionInboxItems) add(item.workspace);
    for (const item of teamBlockerItems) add(item.workspace);
    for (const item of sessionNoticeItems) add(item.session.workspace);
    for (const run of sortedRuns) add(run.workspace);
    return [...map.values()];
  }, [personalRoutes, queue.active, queue.queued, permissionInboxItems, questionInboxItems, teamBlockerItems, sessionNoticeItems, sortedRuns]);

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
  const filteredPermissions = useMemo(
    () => permissionInboxItems.filter((item) => (
      matchesSourceFilter("permission", sourceFilter, item.isDispatch)
      && matchesFilter(boardQuery, boardWorkspace, item.title, item.agentName, item.workspace, item.sourceName)
    )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [permissionInboxItems, sourceFilter, boardQuery, boardWorkspace, personalRoutes]
  );
  const filteredQuestions = useMemo(
    () => questionInboxItems.filter((item) => (
      matchesSourceFilter("question", sourceFilter)
      && matchesFilter(boardQuery, boardWorkspace, item.title, item.agentName, item.workspace, item.sourceName)
    )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [questionInboxItems, sourceFilter, boardQuery, boardWorkspace, personalRoutes]
  );
  const filteredTeamBlockers = useMemo(
    () => teamBlockerItems.filter((item) => (
      matchesSourceFilter("team-blocker", sourceFilter)
      && matchesFilter(boardQuery, boardWorkspace, `${item.member.name} ${item.member.taskSubject ?? ""}`, item.agentName, item.workspace, item.member.error ?? item.sessionTitle)
    )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [teamBlockerItems, sourceFilter, boardQuery, boardWorkspace, personalRoutes]
  );
  const attentionList = useMemo(
    () => (
      matchesSourceFilter("run-attention", sourceFilter)
        ? partitions.attention.filter((run) => matchesFilter(boardQuery, boardWorkspace, run.taskName, run.agentName, run.workspace, run.error ?? run.preview))
        : []
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partitions.attention, sourceFilter, boardQuery, boardWorkspace, personalRoutes]
  );
  const reviewList = useMemo(
    () => (
      matchesSourceFilter("run-review", sourceFilter)
        ? partitions.review.filter((run) => matchesFilter(boardQuery, boardWorkspace, run.taskName, run.agentName, run.workspace, run.preview))
        : []
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partitions.review, sourceFilter, boardQuery, boardWorkspace, personalRoutes]
  );
  const filteredSessionNotices = useMemo(
    () => (
      matchesSourceFilter("session-done", sourceFilter)
        ? sessionNoticeItems.filter((item) => {
            if (onlyPending && item.status === "completed") return false;
            return matchesFilter(boardQuery, boardWorkspace, item.session.title, item.agentName, item.session.workspace);
          })
        : []
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionNoticeItems, sourceFilter, onlyPending, boardQuery, boardWorkspace, personalRoutes]
  );
  const briefingList = useMemo(
    () => (
      onlyPending || !matchesSourceFilter("run-briefing", sourceFilter)
        ? []
        : partitions.briefing.filter((run) => matchesFilter(boardQuery, boardWorkspace, run.taskName, run.agentName, run.workspace, run.preview))
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partitions.briefing, onlyPending, sourceFilter, boardQuery, boardWorkspace, personalRoutes]
  );

  const visibleInboxRuns = useMemo(() => [...attentionList, ...reviewList, ...briefingList], [attentionList, reviewList, briefingList]);
  const visibleDecisionCount = filteredPermissions.length + filteredQuestions.length + filteredTeamBlockers.length;
  const inboxItemsCount = visibleDecisionCount + visibleInboxRuns.length + filteredSessionNotices.length;
  const totalDecisionAllCount = permissionInboxItems.length + questionInboxItems.length + teamBlockerItems.length;
  const totalAutomationAllCount = partitions.attention.length + partitions.review.length + partitions.briefing.length;
  const failedSessionCount = sessionNoticeItems.filter((item) => item.status === "failed").length;
  const totalInboxCount = totalDecisionAllCount + totalAutomationAllCount + sessionNoticeItems.length;
  const totalAttentionCount = totalDecisionAllCount + partitions.attentionCount + failedSessionCount;

  // 跨分组统一顺序：供 J/K 快捷键顺畅上下切条
  const visibleUnifiedSelections = useMemo<UnifiedInboxSelection[]>(() => [
    ...filteredPermissions.map((item): UnifiedInboxSelection => ({ kind: "permission", id: item.request.id })),
    ...filteredQuestions.map((item): UnifiedInboxSelection => ({ kind: "question", id: item.request.id })),
    ...filteredTeamBlockers.map((item): UnifiedInboxSelection => ({ kind: "team-blocker", key: item.key })),
    ...attentionList.map((run): UnifiedInboxSelection => ({ kind: "run", id: run.id })),
    ...reviewList.map((run): UnifiedInboxSelection => ({ kind: "run", id: run.id })),
    ...filteredSessionNotices.map((item): UnifiedInboxSelection => ({ kind: "session-done", key: item.key })),
    ...briefingList.map((run): UnifiedInboxSelection => ({ kind: "run", id: run.id }))
  ], [filteredPermissions, filteredQuestions, filteredTeamBlockers, attentionList, reviewList, filteredSessionNotices, briefingList]);

  const sourceCounts = useMemo<Record<InboxSourceFilter, number>>(() => ({
    all: totalInboxCount,
    decision: totalDecisionAllCount + partitions.attention.length + partitions.review.length,
    automation: totalAutomationAllCount + permissionInboxItems.filter((item) => item.isDispatch).length,
    session: sessionNoticeItems.length + questionInboxItems.length + teamBlockerItems.length + permissionInboxItems.filter((item) => !item.isDispatch).length
  }), [totalInboxCount, totalDecisionAllCount, partitions.attention.length, partitions.review.length, totalAutomationAllCount, permissionInboxItems, sessionNoticeItems.length, questionInboxItems.length, teamBlockerItems.length]);

  // 收件箱默认选中第一项（保持画布常驻）
  const resolvedInboxTarget: CanvasTarget | undefined = useMemo(() => {
    const resolveSelection = (sel: CanvasSelection | undefined): CanvasTarget | undefined => {
      if (!sel) return undefined;
      if (sel.kind === "permission") {
        const found = permissionInboxItems.find((item) => item.request.id === sel.id);
        return found ? { kind: "permission", item: found } : undefined;
      }
      if (sel.kind === "question") {
        const found = questionInboxItems.find((item) => item.request.id === sel.id);
        return found ? { kind: "question", item: found } : undefined;
      }
      if (sel.kind === "team-blocker") {
        const found = teamBlockerItems.find((item) => item.key === sel.key);
        return found ? { kind: "team-blocker", item: found } : undefined;
      }
      if (sel.kind === "session-done") {
        const found = sessionNoticeItems.find((item) => item.key === sel.key);
        return found ? { kind: "session-done", item: found } : undefined;
      }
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
    if (filteredPermissions[0]) return { kind: "permission", item: filteredPermissions[0] };
    if (filteredQuestions[0]) return { kind: "question", item: filteredQuestions[0] };
    if (filteredTeamBlockers[0]) return { kind: "team-blocker", item: filteredTeamBlockers[0] };
    if (attentionList[0]) return { kind: "run", run: attentionList[0], bucket: "attention" };
    if (reviewList[0]) return { kind: "run", run: reviewList[0], bucket: "review" };
    if (filteredSessionNotices[0]) return { kind: "session-done", item: filteredSessionNotices[0] };
    if (briefingList[0]) return { kind: "run", run: briefingList[0], bucket: "briefing" };
    if (liveQueued[0]) return { kind: "queued", queued: liveQueued[0] };
    return undefined;
  }, [inboxSelection, permissionInboxItems, questionInboxItems, teamBlockerItems, sessionNoticeItems, queue.active, queue.queued, sortedRuns, partitions, liveActive, filteredPermissions, filteredQuestions, filteredTeamBlockers, attentionList, reviewList, filteredSessionNotices, briefingList, liveQueued]);

  // 已归档 / 执行历史视图数据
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

  const todayDayStart = useMemo(() => {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }, [Math.floor((now - new Date(now).getTimezoneOffset() * 60_000) / 86_400_000)]);

  const historyByDay = useMemo(() => {
    const map = new Map<string, AutomationRunRecord[]>();
    for (const run of filteredHistoryRuns) {
      const label = historyDayLabel(run.startedAt, todayDayStart);
      const list = map.get(label) ?? [];
      list.push(run);
      map.set(label, list);
    }
    return [...map.entries()];
  }, [filteredHistoryRuns, todayDayStart]);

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

  const taskDetailPreviewTarget: CanvasTarget | undefined = useMemo(() => {
    if (!taskDetailPreviewRun) return undefined;
    return { kind: "run", run: taskDetailPreviewRun, bucket: classifyWorkbenchRun(taskDetailPreviewRun, { taskById }) };
  }, [taskDetailPreviewRun, taskById]);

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
    const remaining = visibleInboxRuns.find((item) => !removedIds.has(item.id));
    setInboxSelection(remaining ? { kind: "run", id: remaining.id } : undefined);
  }

  function handleApproveRun(runId: string): void {
    const run = sortedRuns.find((item) => item.id === runId);
    send({ type: "automation.run.review", runId, reviewState: "approved" });
    advanceInboxSelection(new Set([runId]));
    if (run) showWorkbenchToast(`已归档「${run.taskName}」`, { undoRunId: runId });
  }

  function handleSaveRunAsSchedule(run: AutomationRunRecord, linkedTask?: AutomationTask): void {
    const prefill: AutomationTask = {
      id: "",
      name: run.taskName,
      kind: "schedule",
      schedule: { kind: "cron", cron: "0 9 * * 1-5" },
      prompt: linkedTask?.prompt?.trim() || run.taskName,
      agentId: run.agentId,
      ...(run.workspace ? { workspace: run.workspace } : {}),
      accessMode: linkedTask?.accessMode ?? "workspace",
      ...(run.skillName ? { skillName: run.skillName } : {}),
      ...(run.teamMode ? { teamMode: true } : {}),
      reportToPersonal: true,
      enabled: true,
      createdAt: Date.now()
    };
    setForm({ mode: "create", prefill });
  }

  function handlePushRunToIm(run: AutomationRunRecord): void {
    send({ type: "automation.run.pushIm", runId: run.id });
    showWorkbenchToast(`已将「${run.taskName}」推送到飞书`);
  }

  function handleDismissInboxItem(key: string, message: string): void {
    dismissInboxKey(key);
    if (
      (inboxSelection?.kind === "team-blocker" || inboxSelection?.kind === "session-done")
      && inboxSelection.key === key
    ) {
      setInboxSelection(undefined);
    }
    showWorkbenchToast(message, { undoDismissKey: key });
  }

  function handleBatchApprove(runIds: string[], extraDismissKeys: string[] = []): void {
    if (runIds.length > 0) {
      send({ type: "automation.run.review.batch", runIds, reviewState: "approved" });
      advanceInboxSelection(new Set(runIds));
    }
    if (extraDismissKeys.length > 0) {
      dismissInboxKeys(extraDismissKeys);
    }
    const total = runIds.length + extraDismissKeys.length;
    if (total > 0) showWorkbenchToast(`已批量归档 ${total} 项`);
  }

  function openTargetSession(path?: string, workspace?: string, agentId?: string): void {
    if (!path) return;
    send({
      type: "session.open",
      path,
      ...(workspace ? { workspace } : {}),
      ...(agentId ? { agentId } : {})
    });
    onOpenSession();
  }

  function handleReopenReview(runId: string): void {
    send({ type: "automation.run.review", runId, reviewState: "pending" });
    setToast(null);
    setView("inbox");
    setInboxSelection({ kind: "run", id: runId });
  }

  function handleRejectRun(runId: string, feedback: string): void {
    const run = sortedRuns.find((item) => item.id === runId);
    send({ type: "automation.run.reject", runId, feedback });
    advanceInboxSelection(new Set([runId]));
    if (run) showWorkbenchToast(`已将补充要求发给 ${run.agentName}，助手将继续处理`);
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

  function openCanvasSession(target: ReviewCanvasTarget): void {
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

  const calendarDueTodayCount = useMemo(
    () => countDueTodayCalendarTodos(calendarTodos, formatDateKey(now)),
    [calendarTodos, now]
  );

  // 类邮箱快捷键：J / K 跨来源上下切换，A 主批准/验收，E 归档，R 回复。
  useEffect(() => {
    if (view === "today" || view === "tasks" || view === "calendar" || dispatchOpen || form) return;
    const isSameSelection = (a: UnifiedInboxSelection, b: CanvasTarget | undefined): boolean => {
      if (!b || a.kind !== b.kind) return false;
      if (a.kind === "run" && b.kind === "run") return a.id === b.run.id;
      if (a.kind === "permission" && b.kind === "permission") return a.id === b.item.request.id;
      if (a.kind === "question" && b.kind === "question") return a.id === b.item.request.id;
      if (a.kind === "team-blocker" && b.kind === "team-blocker") return a.key === b.item.key;
      if (a.kind === "session-done" && b.kind === "session-done") return a.key === b.item.key;
      return false;
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && (["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) || active.isContentEditable)) return;

      const key = event.key.toLowerCase();
      if (view === "inbox") {
        if (key === "j" || key === "k") {
          if (visibleUnifiedSelections.length === 0) return;
          const idx = visibleUnifiedSelections.findIndex((sel) => isSameSelection(sel, resolvedInboxTarget));
          const nextIdx = key === "j"
            ? (idx < 0 ? 0 : Math.min(visibleUnifiedSelections.length - 1, idx + 1))
            : (idx <= 0 ? 0 : idx - 1);
          const next = visibleUnifiedSelections[nextIdx];
          if (next) {
            event.preventDefault();
            setInboxSelection(next);
          }
        } else if (key === "a") {
          if (resolvedInboxTarget?.kind === "permission") {
            event.preventDefault();
            void resolvePermission(resolvedInboxTarget.item.request.id, "allow-once");
          } else if (resolvedInboxTarget?.kind === "run") {
            event.preventDefault();
            handleApproveRun(resolvedInboxTarget.run.id);
          } else if (resolvedInboxTarget?.kind === "team-blocker") {
            event.preventDefault();
            handleDismissInboxItem(resolvedInboxTarget.item.key, `已忽略「${resolvedInboxTarget.item.member.name}」卡点`);
          } else if (resolvedInboxTarget?.kind === "session-done") {
            event.preventDefault();
            handleDismissInboxItem(resolvedInboxTarget.item.key, `已标为已读：${resolvedInboxTarget.item.session.title}`);
          }
        } else if (key === "e") {
          if (resolvedInboxTarget?.kind === "run") {
            event.preventDefault();
            handleApproveRun(resolvedInboxTarget.run.id);
          } else if (resolvedInboxTarget?.kind === "team-blocker") {
            event.preventDefault();
            handleDismissInboxItem(resolvedInboxTarget.item.key, `已忽略「${resolvedInboxTarget.item.member.name}」卡点`);
          } else if (resolvedInboxTarget?.kind === "session-done") {
            event.preventDefault();
            handleDismissInboxItem(resolvedInboxTarget.item.key, `已标为已读：${resolvedInboxTarget.item.session.title}`);
          }
        } else if (key === "r") {
          if (
            (resolvedInboxTarget?.kind === "run" && resolvedInboxTarget.run.status !== "skipped")
            || resolvedInboxTarget?.kind === "team-blocker"
            || resolvedInboxTarget?.kind === "session-done"
          ) {
            event.preventDefault();
            setReplySignal((n) => n + 1);
          }
        }
      } else if (view === "history") {
        if (key === "j" || key === "k") {
          if (filteredHistoryRuns.length === 0) return;
          const currentId = resolvedHistoryTarget?.kind === "run" ? resolvedHistoryTarget.run.id : undefined;
          const idx = currentId ? filteredHistoryRuns.findIndex((r) => r.id === currentId) : -1;
          const nextIdx = key === "j"
            ? (idx < 0 ? 0 : Math.min(filteredHistoryRuns.length - 1, idx + 1))
            : (idx <= 0 ? 0 : idx - 1);
          const next = filteredHistoryRuns[nextIdx];
          if (next) {
            event.preventDefault();
            setHistorySelectionId(next.id);
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 快捷键响应最新列表与选中项
  }, [view, dispatchOpen, form, visibleUnifiedSelections, resolvedInboxTarget, filteredHistoryRuns, resolvedHistoryTarget]);

  const capacityTooltip = [
    `并发槽位：${activeTaskIds.size}/${config.maxConcurrent}（不同工作区并发，同工作区自动串行互斥）`,
    `需处理 / 待验收：${totalAttentionCount} 项`,
    `未读简报：${partitions.briefing.length} 条`,
    nextScheduledEntry ? `下次值守：${nextScheduledEntry.task.name} · ${formatAutomationNextRun(nextScheduledEntry.nextAt, now)}` : "当前无待触发定时规则"
  ].join("\n");

  const hasLiveStripContent = dispatchPermissions.length > 0 || liveActive.length > 0 || liveQueued.length > 0;
  const activeCanvasBrowser = resolvedInboxTarget?.kind === "live" && resolvedInboxTarget.active.sessionId
    ? browserBySession.get(resolvedInboxTarget.active.sessionId)
    : undefined;

  function renderInboxRow(run: AutomationRunRecord, bucket: "attention" | "review" | "briefing"): ReactNode {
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
        className={`workbench-mail-row ${bucket} ${run.status}${selected ? " selected" : ""}`}
        onClick={() => setInboxSelection({ kind: "run", id: run.id })}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "run", id: run.id }); } }}
      >
        {/* Row 1: 状态圆点 + 助手 + 工作区 + 时间 */}
        <div className="workbench-mail-row-meta">
          <div className="workbench-mail-row-sender">
            <span className={`workbench-mail-dot ${bucket}`} aria-hidden="true" />
            <span className="workbench-mail-agent">{run.agentName}</span>
            {where ? <span className="workbench-mail-ws">· {where}</span> : null}
          </div>
          <div className="workbench-mail-row-right">
            <span className="workbench-mail-time">{formatShortTime(run.startedAt, now)}</span>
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
        </div>

        {/* Row 2: 邮件主题 */}
        <div className="workbench-mail-subject-line">
          <strong title={run.taskName}>{run.taskName}</strong>
          {run.round && run.round > 1 ? <span className="workbench-round-pill">第{run.round}轮</span> : null}
        </div>

        {/* Row 3: 2 行正文摘要 */}
        {summary && <p className={`workbench-mail-snippet ${run.status}`}>{summary}</p>}

        {/* Row 4: 附件/汇报元信息 + 状态软徽标 */}
        <div className="workbench-mail-foot">
          <div className="workbench-mail-chips">
            {fileCount > 0 && (
              <span className="workbench-mini-tag">
                <Paperclip size={10} />改动 {fileCount} 文件
              </span>
            )}
            {run.reportedToPersonal && <span className="workbench-mail-reported">已报总控</span>}
            {run.teamMode && <span className="workbench-mini-tag"><Users size={10} />团队</span>}
          </div>
          {bucket === "attention" && (
            <span className="workbench-ticket-badge error">
              {run.timedOut ? "超时中止" : run.status === "aborted" ? "已中止" : "执行失败"}
            </span>
          )}
          {bucket === "review" && <span className="workbench-ticket-badge warning">待验收改动</span>}
          {bucket === "briefing" && <span className="workbench-ticket-badge primary">自动简报</span>}
        </div>
      </div>
    );
  }

  return (
    <section className="automation-center" data-pane="automation-center" aria-label="任务工作台">
      {/* 顶部统一单栏：收拢原先三层顶栏 */}
      <header className="automation-center-head">
        <button type="button" className="automation-center-back" data-control="automation-center-back" title="返回对话" onClick={onClose}>
          <ArrowLeft size={14} />返回对话
        </button>

        <span className="workbench-head-divider" aria-hidden="true" />

        <div className="automation-center-heading">
          <Mail size={16} />
          <strong>任务工作台</strong>
        </div>

        <nav className="workbench-tabs" role="tablist" aria-label="工作台视图">
          <button
            type="button"
            role="tab"
            aria-selected={view === "today"}
            className={view === "today" ? "active" : ""}
            onClick={() => setView("today")}
          >
            <Sun size={13} />
            <span>今日</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "inbox"}
            className={view === "inbox" ? "active" : ""}
            data-control="automation-runs-tab"
            onClick={() => setView("inbox")}
          >
            <span>收件箱</span>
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
            aria-selected={view === "calendar"}
            className={view === "calendar" ? "active" : ""}
            onClick={() => setView("calendar")}
          >
            <CalendarDays size={13} />
            <span>日历</span>
            {calendarDueTodayCount > 0 ? <em className="review">{calendarDueTodayCount}</em> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "tasks"}
            className={view === "tasks" ? "active" : ""}
            onClick={() => setView("tasks")}
          >
            <span>定时规则</span>
            <em>{scheduledRulesCount}</em>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "history"}
            className={view === "history" ? "active" : ""}
            data-control="automation-history-tab"
            onClick={() => setView("history")}
          >
            <span>已归档</span>
            <em>{sortedRuns.length}</em>
          </button>
        </nav>

        <span className="automation-center-grow" />

        {/* 紧凑状态胶囊（取代原先占据整行的空闲状态横幅） */}
        <span className={`workbench-capacity-pill${hasRunning ? " busy" : ""}`} title={capacityTooltip}>
          <span className={`automation-center-dot ${hasRunning ? "running" : "scheduled"}`} />
          {hasRunning ? (
            <>运行 <b>{activeTaskIds.size}/{config.maxConcurrent}</b>{queue.queued.length > 0 ? <> · 排队 <b>{queue.queued.length}</b></> : null}</>
          ) : (
            <>
              空闲 <b>0/{config.maxConcurrent}</b>
              {nextScheduledEntry ? (
                <>
                  <span className="workbench-pill-sep">·</span>
                  <span className="workbench-pill-next">下次 {formatAutomationNextRun(nextScheduledEntry.nextAt, now)} {nextScheduledEntry.task.name}</span>
                </>
              ) : null}
            </>
          )}
        </span>

        {view === "tasks" ? (
          <button type="button" className="workbench-primary-cta" onClick={() => setForm({ mode: "create" })}>
            <Plus size={14} />新建定时规则
          </button>
        ) : (
          <button type="button" className="workbench-primary-cta" data-control="automation-dispatch" onClick={() => setDispatchOpen(true)}>
            <Plus size={14} />派发任务单
          </button>
        )}
      </header>

      {view === "today" ? (
        <TodayDigestView
          variant="workbench"
          permissions={permissions}
          onOpenInbox={(selection) => {
            if (selection) setInboxSelection(selection);
            setView("inbox");
          }}
          onOpenCalendar={() => setView("calendar")}
          onHandoffTodo={onHandoffTodo}
          onOpenWorkspace={(workspace, latestSession) => {
            if (onOpenWorkspace) {
              onOpenWorkspace(workspace, latestSession);
              return;
            }
            if (latestSession) {
              openTargetSession(latestSession.path, latestSession.workspace, latestSession.agentId);
              return;
            }
            send({ type: "workspace.open", path: workspace });
            onOpenSession();
          }}
        />
      ) : view === "inbox" ? (
        <div className="workbench-inbox-shell">
          {/* 动态 Live 运行与审批条：仅在存在活跃运行 / 排队 / 审批时展开，空闲时零占位 */}
          {hasLiveStripContent && (
            <section className="workbench-live-strip expanded" data-section="live-strip" aria-label="后台实时动态">
              <div className="workbench-live-strip-grid">
                {dispatchPermissions.map((req) => {
                  const dispatch = req.principal.dispatch!;
                  return (
                    <div
                      key={req.id}
                      className="workbench-live-chip approval"
                      data-permission-id={req.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setInboxSelection({ kind: "permission", id: req.id })}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "permission", id: req.id }); } }}
                    >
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
                        <span>
                          {item.agentName}
                          {item.workspace ? ` · ${workspaceLabelFor(item.workspace)}` : ""}
                          {item.todoProgress && item.todoProgress.total > 0
                            ? ` · 进度 ${item.todoProgress.done}/${item.todoProgress.total}${item.todoProgress.current ? `（${item.todoProgress.current}）` : ""}`
                            : ""}
                          {item.activeTool ? ` · ${item.activeTool.label ?? item.activeTool.name}` : ""}
                        </span>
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
            </section>
          )}

          {/* 类邮箱双栏：左 340px 列表（含搜索与筛选）+ 右阅读画布 */}
          <div className="workbench-inbox-stage">
            <aside className="workbench-inbox-list" aria-label="聚焦收件箱">
              <div className="workbench-pane-search-box">
                <label className="workbench-pane-search">
                  <Search size={13} />
                  <input
                    value={boardQuery}
                    placeholder="搜索主题、助手或项目…"
                    aria-label="筛选收件箱"
                    onChange={(event) => setBoardQuery(event.target.value)}
                  />
                  {boardQuery && (
                    <button type="button" className="workbench-input-clear" aria-label="清空搜索" onClick={() => setBoardQuery("")}>
                      <X size={12} />
                    </button>
                  )}
                </label>

                <div className="workbench-pane-filter-row">
                  <div className="workbench-pane-filter-left">
                    {allWorkspaces.length > 0 && (
                      <select
                        className="workbench-pane-select"
                        aria-label="按工作区筛选"
                        value={boardWorkspace}
                        onChange={(event) => setBoardWorkspace(event.target.value)}
                      >
                        <option value="all">全部工作区</option>
                        {allWorkspaces.map((ws) => <option key={workspaceKey(ws)} value={ws}>{workspaceLabelFor(ws)}</option>)}
                      </select>
                    )}
                    <button
                      type="button"
                      className={`workbench-only-pending-btn${onlyPending ? " active" : ""}`}
                      aria-pressed={onlyPending}
                      onClick={() => setOnlyPending((prev) => !prev)}
                    >
                      仅待验收
                    </button>
                  </div>
                  {inboxItemsCount > 0 && (visibleInboxRuns.length > 0 || filteredSessionNotices.length > 0 || filteredTeamBlockers.length > 0) && (
                    <button
                      type="button"
                      className="workbench-mark-all-btn"
                      data-action="clear-inbox"
                      title="将当前筛选出的全部待处理/待验收/简报与会话回执归档（高危权限审批与提问保留）"
                      onClick={() => handleBatchApprove(
                        visibleInboxRuns.map((item) => item.id),
                        [...filteredSessionNotices.map((item) => item.key), ...filteredTeamBlockers.map((item) => item.key)]
                      )}
                    >
                      全部已读
                    </button>
                  )}
                </div>

                <div className="workbench-source-filters" role="group" aria-label="按来源筛选">
                  {SOURCE_FILTERS.map((filter) => {
                    const count = sourceCounts[filter.value];
                    return (
                      <button
                        key={filter.value}
                        type="button"
                        data-source-filter={filter.value}
                        className={`workbench-source-chip${sourceFilter === filter.value ? " active" : ""}`}
                        aria-pressed={sourceFilter === filter.value}
                        onClick={() => setSourceFilter(filter.value)}
                      >
                        <span>{filter.label}</span>
                        {count > 0 ? <em>{count}</em> : null}
                      </button>
                    );
                  })}
                </div>
              </div>

              {inboxItemsCount === 0 ? (
                <div className="workbench-inbox-empty">
                  <CheckCircle2 size={24} className="tone-ok" />
                  <strong>{totalInboxCount === 0 ? "收件箱很清爽" : "当前筛选条件下没有待处理任务"}</strong>
                  <p>
                    {totalInboxCount === 0
                      ? "例行自维护已静默归档；新简报与代码改动会投递到这里，历史可在「已归档」回看。"
                      : "清空搜索词或调整筛选即可查看全部待处理项。"}
                  </p>
                  <div className="workbench-inbox-empty-actions">
                    <button type="button" className="automation-center-action primary" onClick={() => setDispatchOpen(true)}>
                      <Plus size={12} />派发任务单
                    </button>
                    {sortedRuns.length > 0 && (
                      <button type="button" className="automation-center-action" onClick={() => setView("history")}>
                        <History size={12} />看已归档
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="workbench-mail-scroll">
                  {visibleDecisionCount > 0 && (
                    <section className="workbench-mail-group" data-group="decision" aria-label="需我拍板分组">
                      <header className="workbench-mail-group-head decision">
                        <span>需我拍板</span>
                        <div className="workbench-mail-group-right">
                          <em>{visibleDecisionCount}</em>
                        </div>
                      </header>
                      <div className="workbench-mail-rows">
                        {filteredPermissions.map((item) => {
                          const where = workspaceLabelFor(item.workspace);
                          const selected = resolvedInboxTarget?.kind === "permission" && resolvedInboxTarget.item.request.id === item.request.id;
                          return (
                            <div
                              key={item.key}
                              data-inbox-key={item.key}
                              role="button"
                              tabIndex={0}
                              className={`workbench-mail-row decision permission${selected ? " selected" : ""}`}
                              onClick={() => setInboxSelection({ kind: "permission", id: item.request.id })}
                              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "permission", id: item.request.id }); } }}
                            >
                              <div className="workbench-mail-row-meta">
                                <div className="workbench-mail-row-sender">
                                  <span className="workbench-mail-dot attention" aria-hidden="true" />
                                  <span className="workbench-mail-agent">{item.agentName}</span>
                                  {where ? <span className="workbench-mail-ws">· {where}</span> : null}
                                </div>
                                <span className="workbench-mail-time">{toolLabel(item.request.toolName)}</span>
                              </div>
                              <div className="workbench-mail-subject-line">
                                <strong title={item.title}>{item.title}</strong>
                              </div>
                              <p className="workbench-mail-snippet">{item.sourceName}</p>
                              <div className="workbench-mail-foot">
                                <div className="workbench-mail-chips">
                                  {item.isDispatch && <span className="workbench-mini-tag">派发单</span>}
                                </div>
                                <span className="workbench-ticket-badge error">权限审批</span>
                              </div>
                            </div>
                          );
                        })}

                        {filteredQuestions.map((item) => {
                          const where = workspaceLabelFor(item.workspace);
                          const selected = resolvedInboxTarget?.kind === "question" && resolvedInboxTarget.item.request.id === item.request.id;
                          return (
                            <div
                              key={item.key}
                              data-inbox-key={item.key}
                              role="button"
                              tabIndex={0}
                              className={`workbench-mail-row decision question${selected ? " selected" : ""}`}
                              onClick={() => setInboxSelection({ kind: "question", id: item.request.id })}
                              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "question", id: item.request.id }); } }}
                            >
                              <div className="workbench-mail-row-meta">
                                <div className="workbench-mail-row-sender">
                                  <span className="workbench-mail-dot review" aria-hidden="true" />
                                  <span className="workbench-mail-agent">{item.agentName}</span>
                                  {where ? <span className="workbench-mail-ws">· {where}</span> : null}
                                </div>
                                <span className="workbench-mail-time">{`${item.request.questions.length} 题`}</span>
                              </div>
                              <div className="workbench-mail-subject-line">
                                <strong title={item.title}>{item.title}</strong>
                              </div>
                              <p className="workbench-mail-snippet">{item.sourceName}</p>
                              <div className="workbench-mail-foot">
                                <div className="workbench-mail-chips" />
                                <span className="workbench-ticket-badge warning">待回答提问</span>
                              </div>
                            </div>
                          );
                        })}

                        {filteredTeamBlockers.map((item) => {
                          const where = workspaceLabelFor(item.workspace);
                          const selected = resolvedInboxTarget?.kind === "team-blocker" && resolvedInboxTarget.item.key === item.key;
                          return (
                            <div
                              key={item.key}
                              data-inbox-key={item.key}
                              role="button"
                              tabIndex={0}
                              className={`workbench-mail-row decision team-blocker${selected ? " selected" : ""}`}
                              onClick={() => setInboxSelection({ kind: "team-blocker", key: item.key })}
                              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "team-blocker", key: item.key }); } }}
                            >
                              <div className="workbench-mail-row-meta">
                                <div className="workbench-mail-row-sender">
                                  <span className="workbench-mail-dot review" aria-hidden="true" />
                                  <span className="workbench-mail-agent">{item.member.name}</span>
                                  {where ? <span className="workbench-mail-ws">· {where}</span> : null}
                                </div>
                                <button
                                  type="button"
                                  className="workbench-quick-approve dismiss"
                                  title="忽略并归档"
                                  aria-label={`忽略卡点：${item.member.name}`}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleDismissInboxItem(item.key, `已忽略「${item.member.name}」卡点`);
                                  }}
                                >
                                  <X size={11} />
                                </button>
                              </div>
                              <div className="workbench-mail-subject-line">
                                <strong title={item.member.taskSubject ?? item.sessionTitle}>{item.member.taskSubject ?? item.sessionTitle}</strong>
                              </div>
                              {item.member.error && <p className="workbench-mail-snippet error">{item.member.error}</p>}
                              <div className="workbench-mail-foot">
                                <div className="workbench-mail-chips">
                                  <span className="workbench-mini-tag"><Users size={10} />团队</span>
                                </div>
                                <span className="workbench-ticket-badge warning">团队卡点</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {attentionList.length > 0 && (
                    <section className="workbench-mail-group" data-group="attention" aria-label="需处理分组">
                      <header className="workbench-mail-group-head attention">
                        <span>需处理（异常 / 中止）</span>
                        <div className="workbench-mail-group-right">
                          <button
                            type="button"
                            className="workbench-group-clear"
                            onClick={() => handleBatchApprove(attentionList.map((r) => r.id))}
                          >
                            全部忽略
                          </button>
                          <em>{attentionList.length}</em>
                        </div>
                      </header>
                      <div className="workbench-mail-rows">
                        {attentionList.map((run) => renderInboxRow(run, "attention"))}
                      </div>
                    </section>
                  )}

                  {reviewList.length > 0 && (
                    <section className="workbench-mail-group" data-group="review" aria-label="待验收改动分组">
                      <header className="workbench-mail-group-head review">
                        <span>待验收</span>
                        <div className="workbench-mail-group-right">
                          <button
                            type="button"
                            className="workbench-group-clear"
                            onClick={() => handleBatchApprove(reviewList.map((r) => r.id))}
                          >
                            全部通过
                          </button>
                          <em>{reviewList.length}</em>
                        </div>
                      </header>
                      <div className="workbench-mail-rows">
                        {reviewList.map((run) => renderInboxRow(run, "review"))}
                      </div>
                    </section>
                  )}

                  {filteredSessionNotices.length > 0 && (
                    <section className="workbench-mail-group" data-group="sessions" aria-label="后台会话回执分组">
                      <header className="workbench-mail-group-head sessions">
                        <span>后台会话回执</span>
                        <div className="workbench-mail-group-right">
                          <button
                            type="button"
                            className="workbench-group-clear"
                            onClick={() => handleBatchApprove([], filteredSessionNotices.map((item) => item.key))}
                          >
                            全部已读
                          </button>
                          <em>{filteredSessionNotices.length}</em>
                        </div>
                      </header>
                      <div className="workbench-mail-rows">
                        {filteredSessionNotices.map((item) => {
                          const where = workspaceLabelFor(item.session.workspace);
                          const selected = resolvedInboxTarget?.kind === "session-done" && resolvedInboxTarget.item.key === item.key;
                          const ts = item.session.completedAt ?? item.session.modifiedAt;
                          return (
                            <div
                              key={item.key}
                              data-inbox-key={item.key}
                              data-session-id={item.session.id}
                              role="button"
                              tabIndex={0}
                              className={`workbench-mail-row session-notice ${item.status}${selected ? " selected" : ""}`}
                              onClick={() => setInboxSelection({ kind: "session-done", key: item.key })}
                              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setInboxSelection({ kind: "session-done", key: item.key }); } }}
                            >
                              <div className="workbench-mail-row-meta">
                                <div className="workbench-mail-row-sender">
                                  <span className={`workbench-mail-dot ${item.status === "failed" ? "attention" : "briefing"}`} aria-hidden="true" />
                                  <span className="workbench-mail-agent">{item.agentName}</span>
                                  {where ? <span className="workbench-mail-ws">· {where}</span> : null}
                                </div>
                                <div className="workbench-mail-row-right">
                                  <span className="workbench-mail-time">{formatShortTime(ts, now)}</span>
                                  <button
                                    type="button"
                                    className="workbench-quick-approve"
                                    title="标为已读"
                                    aria-label={`标为已读：${item.session.title}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      handleDismissInboxItem(item.key, `已标为已读：${item.session.title}`);
                                    }}
                                  >
                                    <Check size={11} />
                                  </button>
                                </div>
                              </div>
                              <div className="workbench-mail-subject-line">
                                <strong title={item.session.title}>{item.session.title}</strong>
                              </div>
                              <div className="workbench-mail-foot">
                                <div className="workbench-mail-chips">
                                  <span className="workbench-mini-tag">{`${item.session.messageCount} 条消息`}</span>
                                </div>
                                <span className={`workbench-ticket-badge ${item.status === "failed" ? "error" : item.status === "aborted" ? "warning" : "primary"}`}>
                                  {item.status === "failed" ? "执行失败" : item.status === "aborted" ? "已中止" : "后台已完成"}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {briefingList.length > 0 && (
                    <section className="workbench-mail-group" data-group="briefing" aria-label="最新简报分组">
                      <header className="workbench-mail-group-head briefing">
                        <span>其他汇报</span>
                        <div className="workbench-mail-group-right">
                          <button
                            type="button"
                            className="workbench-group-clear"
                            onClick={() => handleBatchApprove(briefingList.map((r) => r.id))}
                          >
                            全部已读
                          </button>
                          <em>{briefingList.length}</em>
                        </div>
                      </header>
                      <div className="workbench-mail-rows">
                        {briefingList.map((run) => renderInboxRow(run, "briefing"))}
                      </div>
                    </section>
                  )}
                </div>
              )}

              <footer className="workbench-kbd-foot" aria-hidden="true">
                <span><kbd>J</kbd> / <kbd>K</kbd> 切换</span>
                <span><kbd>A</kbd> 批准 · <kbd>E</kbd> 归档 · <kbd>R</kbd> 回复</span>
              </footer>
            </aside>

            <main className="workbench-canvas-pane">
              {resolvedInboxTarget?.kind === "permission" ? (
                <PermissionDecisionCanvas
                  item={resolvedInboxTarget.item}
                  workspaceLabel={workspaceLabelFor(resolvedInboxTarget.item.workspace)}
                  onResolve={(id, decision) => void resolvePermission(id, decision)}
                  onOpenSession={resolvedInboxTarget.item.sessionPath
                    ? () => openTargetSession(resolvedInboxTarget.item.sessionPath, resolvedInboxTarget.item.workspace, resolvedInboxTarget.item.sessionAgentId)
                    : undefined}
                />
              ) : resolvedInboxTarget?.kind === "question" ? (
                <QuestionDecisionCanvas
                  item={resolvedInboxTarget.item}
                  workspaceLabel={workspaceLabelFor(resolvedInboxTarget.item.workspace)}
                  onResolved={(message) => {
                    setInboxSelection(undefined);
                    showWorkbenchToast(message);
                  }}
                  onOpenSession={resolvedInboxTarget.item.sessionPath
                    ? () => openTargetSession(resolvedInboxTarget.item.sessionPath, resolvedInboxTarget.item.workspace, resolvedInboxTarget.item.sessionAgentId)
                    : undefined}
                  onError={setActionError}
                />
              ) : resolvedInboxTarget?.kind === "team-blocker" ? (
                <TeamBlockerCanvas
                  item={resolvedInboxTarget.item}
                  workspaceLabel={workspaceLabelFor(resolvedInboxTarget.item.workspace)}
                  replySignal={replySignal}
                  onDismiss={handleDismissInboxItem}
                  onOpenSession={resolvedInboxTarget.item.sessionPath
                    ? () => openTargetSession(resolvedInboxTarget.item.sessionPath, resolvedInboxTarget.item.workspace, resolvedInboxTarget.item.agentId)
                    : undefined}
                  onError={setActionError}
                />
              ) : resolvedInboxTarget?.kind === "session-done" ? (
                <SessionNoticeCanvas
                  item={resolvedInboxTarget.item}
                  workspaceLabel={workspaceLabelFor(resolvedInboxTarget.item.session.workspace)}
                  replySignal={replySignal}
                  onDismiss={handleDismissInboxItem}
                  onOpenSession={() => openTargetSession(
                    resolvedInboxTarget.item.session.path,
                    resolvedInboxTarget.item.session.workspace,
                    resolvedInboxTarget.item.session.agentId
                  )}
                  onError={setActionError}
                />
              ) : resolvedInboxTarget ? (
                <ReviewCanvas
                  target={resolvedInboxTarget}
                  tasks={automation}
                  now={now}
                  workspaceLabelFor={workspaceLabelFor}
                  replySignal={replySignal}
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
                  onSaveAsSchedule={handleSaveRunAsSchedule}
                  onPushToIm={handlePushRunToIm}
                  onOpenArtifact={handleOpenArtifact}
                  onOpenFile={onOpenFile}
                  onOpenFileDiff={onOpenFileDiff}
                />
              ) : (
                <div className="workbench-canvas-empty">
                  <Sparkles size={24} />
                  <strong>准备就绪</strong>
                  <p>选择左侧一条任务查看完整最终输出，或在右上角派发新的后台任务单。</p>
                </div>
              )}
            </main>
          </div>
        </div>
      ) : view === "calendar" ? (
        <CalendarTodoView
          todos={calendarTodos}
          automationTasks={automation}
          agents={settings.agents}
          workspaces={allWorkspaces}
          defaultWorkspace={workspacePath ?? ""}
          onCreate={(input) => send({ type: "calendar.todo.create", input: { ...input, source: "manual" } })}
          onUpdate={(id, patch) => send({ type: "calendar.todo.update", id, patch })}
          onDelete={(id) => send({ type: "calendar.todo.delete", id })}
          onHandoffTodo={onHandoffTodo}
        />
      ) : view === "history" ? (
        <div className="workbench-inbox-shell">
          <div className="workbench-inbox-stage">
            <aside className="workbench-inbox-list history" aria-label="已归档执行历史列表">
              <div className="workbench-pane-search-box">
                <label className="workbench-pane-search">
                  <Search size={13} />
                  <input
                    value={historyQuery}
                    placeholder="搜索历史任务、助手或摘要…"
                    aria-label="搜索执行历史"
                    onChange={(event) => setHistoryQuery(event.target.value)}
                  />
                  {historyQuery && (
                    <button type="button" className="workbench-input-clear" aria-label="清空搜索" onClick={() => setHistoryQuery("")}>
                      <X size={12} />
                    </button>
                  )}
                </label>

                <div className="workbench-pane-filter-row">
                  <div className="workbench-pane-filter-left">
                    {allWorkspaces.length > 0 && (
                      <select
                        className="workbench-pane-select"
                        aria-label="按工作区筛选历史"
                        value={historyWorkspace}
                        onChange={(event) => setHistoryWorkspace(event.target.value)}
                      >
                        <option value="all">全部工作区</option>
                        {allWorkspaces.map((ws) => <option key={workspaceKey(ws)} value={ws}>{workspaceLabelFor(ws)}</option>)}
                      </select>
                    )}
                    <select
                      className="workbench-pane-select compact"
                      aria-label="按状态筛选历史"
                      value={historyStatus}
                      onChange={(event) => setHistoryStatus(event.target.value as HistoryStatusFilter)}
                    >
                      <option value="all">全部状态</option>
                      <option value="ok">成功</option>
                      <option value="error">失败</option>
                      <option value="aborted">已中止</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    className={`workbench-only-pending-btn${showSkipped ? " active" : ""}`}
                    aria-pressed={showSkipped}
                    onClick={() => setShowSkipped((v) => !v)}
                  >
                    含已跳过
                  </button>
                </div>

                <div className="workbench-pane-filter-row">
                  <div className="workbench-seg-group full" role="tablist" aria-label="历史分组方式">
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
              </div>

              {filteredHistoryRuns.length === 0 ? (
                <div className="workbench-inbox-empty">
                  <History size={22} />
                  <strong>暂无符合条件的记录</strong>
                  <p>任务执行完毕后会按时间自动归档保存在这里。</p>
                </div>
              ) : historyGroupMode === "day" ? (
                <div className="workbench-mail-scroll">
                  {historyByDay.map(([label, dayRuns]) => (
                    <section key={label} className="workbench-mail-group">
                      <header className="workbench-mail-group-head muted">
                        <span>{label}</span>
                        <em>{dayRuns.length}</em>
                      </header>
                      <div className="workbench-mail-rows">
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
                              className={`workbench-mail-row history ${run.status}${selected ? " selected" : ""}`}
                              onClick={() => setHistorySelectionId(run.id)}
                            >
                              <div className="workbench-mail-row-meta">
                                <div className="workbench-mail-row-sender">
                                  <span className={`automation-runs-status ${run.status}`} aria-hidden="true">
                                    {run.status === "skipped" ? <CircleSlash size={12} /> : run.status === "delivered" ? <Check size={12} /> : run.status === "error" ? <XCircle size={12} /> : run.status === "aborted" ? <CircleStop size={12} /> : <CheckCircle2 size={12} />}
                                  </span>
                                  <span className="workbench-mail-agent">{run.agentName}</span>
                                  {where ? <span className="workbench-mail-ws">· {where}</span> : null}
                                </div>
                                <span className="workbench-mail-time">{formatShortTime(run.startedAt, now)}</span>
                              </div>
                              <div className="workbench-mail-subject-line">
                                <strong title={run.taskName}>{run.taskName}</strong>
                              </div>
                              {summary && <p className="workbench-mail-snippet">{summary}</p>}
                              <div className="workbench-mail-foot">
                                <div className="workbench-mail-chips">
                                  {fileCount > 0 && (
                                    <span className="workbench-mini-tag"><Paperclip size={10} />改动 {fileCount} 文件</span>
                                  )}
                                  {run.durationMs > 0 && <span className="workbench-mail-reported">{formatRunDuration(run.durationMs)}</span>}
                                </div>
                                <span className={`workbench-ticket-badge ${run.status === "error" ? "error" : run.status === "aborted" ? "warning" : run.status === "skipped" ? "muted" : "success"}`}>
                                  {run.status === "error" ? "执行失败" : run.status === "aborted" ? "已中止" : run.status === "skipped" ? "已跳过" : "已验收归档"}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <div className="workbench-mail-scroll workbench-rule-fold-list">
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
                                    {run.silentNoChange && <span className="workbench-muted-badge">无变更</span>}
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

              <footer className="workbench-kbd-foot" aria-hidden="true">
                <span><kbd>J</kbd> / <kbd>K</kbd> 切换</span>
                <span>共 {filteredHistoryRuns.length} 条记录</span>
              </footer>
            </aside>

            <main className="workbench-canvas-pane">
              {resolvedHistoryTarget ? (
                <ReviewCanvas
                  target={resolvedHistoryTarget}
                  tasks={automation}
                  now={now}
                  workspaceLabelFor={workspaceLabelFor}
                  onOpenFullSession={openCanvasSession}
                  onSelectTask={(taskId) => { setSelectedTaskId(taskId); setView("tasks"); }}
                  onRunTask={(task) => runAction(task)}
                  onStopTask={(taskId, agentId) => send({ type: "automation.stop", id: taskId, agentId })}
                  onCancelQueued={(taskId) => send({ type: "automation.queue.cancel", taskId })}
                  onApproveRun={handleApproveRun}
                  onReopenReview={handleReopenReview}
                  onRejectRun={handleRejectRun}
                  onSaveAsSchedule={handleSaveRunAsSchedule}
                  onPushToIm={handlePushRunToIm}
                  onOpenArtifact={handleOpenArtifact}
                  onOpenFile={onOpenFile}
                  onOpenFileDiff={onOpenFileDiff}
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
              <label className="workbench-pane-search">
                <Search size={13} />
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
                <p>定时触发的结果会像普通邮件一样投递到收件箱，无需审核的会自动归档或标记为简报。</p>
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
                    <div className="automation-center-avatar"><Zap size={18} /></div>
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
                    {taskDetailPreviewTarget ? (
                      <ReviewCanvas
                        inline
                        target={taskDetailPreviewTarget}
                        tasks={automation}
                        now={now}
                        workspaceLabelFor={workspaceLabelFor}
                        onOpenFullSession={openCanvasSession}
                        onSelectTask={(taskId) => setSelectedTaskId(taskId)}
                        onRunTask={(task) => runAction(task)}
                        onStopTask={(taskId, agentId) => send({ type: "automation.stop", id: taskId, agentId })}
                        onCancelQueued={(taskId) => send({ type: "automation.queue.cancel", taskId })}
                        onApproveRun={(runId) => { handleApproveRun(runId); setTaskDetailPreviewRun((prev) => (prev && prev.id === runId ? { ...prev, reviewState: "approved" } : prev)); }}
                        onReopenReview={(runId) => { handleReopenReview(runId); setTaskDetailPreviewRun((prev) => (prev && prev.id === runId ? { ...prev, reviewState: "pending" } : prev)); }}
                        onRejectRun={(runId, feedback) => { handleRejectRun(runId, feedback); setTaskDetailPreviewRun(undefined); setView("inbox"); }}
                        onSaveAsSchedule={handleSaveRunAsSchedule}
                        onPushToIm={handlePushRunToIm}
                        onOpenArtifact={handleOpenArtifact}
                  onOpenFile={onOpenFile}
                  onOpenFileDiff={onOpenFileDiff}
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
                            {selectedTask.silentWhenNoChange && <ParamRow icon={<CircleSlash size={11} />} label="无变更静默" value="已开启" />}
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

      {toast && (
        <div className="workbench-toast" data-surface="toast" role="status" aria-live="polite">
          <span>{toast.message}</span>
          {toast.undoRunId && (
            <button type="button" className="workbench-toast-undo" onClick={() => handleReopenReview(toast.undoRunId!)}>
              撤销
            </button>
          )}
          {toast.undoDismissKey && (
            <button
              type="button"
              className="workbench-toast-undo"
              onClick={() => {
                restoreInboxKey(toast.undoDismissKey!);
                setToast(null);
              }}
            >
              撤销
            </button>
          )}
        </div>
      )}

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
              initial={current.mode === "edit" ? current.task : (current.prefill ?? null)}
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
