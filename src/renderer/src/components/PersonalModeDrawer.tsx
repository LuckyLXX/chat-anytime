import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  CircleStop,
  ExternalLink,
  FileDiff,
  FileText,
  Folder,
  GitBranch,
  Globe2,
  HelpCircle,
  LoaderCircle,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
  XCircle
} from "lucide-react";
import type {
  AutomationActiveRun,
  AutomationDeliverableFile,
  AutomationQueuedRun,
  AutomationQueueState,
  AutomationRunRecord,
  BrowserBackgroundSessionInfo,
  ImSettings,
  ImStatus,
  PermissionDecision,
  PermissionRequest,
  PersonalModeSettings,
  PersonalRuntimeStatus
} from "../../../shared/protocol";
import { toolLabel } from "../../../shared/locale";
import { plainTextAutomationPreview } from "../../../shared/automation";
import { classifyPersonalDrawerState, sanitizeArchivedRunError } from "../../../shared/personal";
import { useDesktopStore } from "../store";
import { artifactKindForPath } from "../lib/changed-files";
import { useFileContextMenu } from "../lib/use-file-context-menu";
import { formatFullDateTime, formatRelativeDateTime } from "../lib/message-time";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { FileTypeIcon } from "./FileTypeIcon";

interface PersonalModeDrawerProps {
  activeSessionId?: string;
  queue: AutomationQueueState;
  runs: AutomationRunRecord[];
  permissions: PermissionRequest[];
  personalStatus?: PersonalRuntimeStatus;
  imSettings?: ImSettings;
  imStatus?: ImStatus;
  personal?: PersonalModeSettings;
  backgroundBrowsers?: BrowserBackgroundSessionInfo[];
  onOpenBackgroundBrowser?: (tabId: string) => void;
  onOpenImSettings: () => void;
  onOpenActiveTask: (item: AutomationActiveRun) => void;
  onOpenQueuedTask: (item: AutomationQueuedRun) => void;
  onOpenRun: (runId: string) => void;
  onOpenRunInWorkbench: (runId: string) => void;
  onOpenFile?: (relativePath: string, workspace?: string) => void;
  onOpenFileDiff?: (workspace: string, relativePath: string) => void;
  onOpenRunReport?: (run: AutomationRunRecord) => void;
  onOpenDeliverableUrl?: (url: string) => void;
  onClose: () => void;
}

const CARD_DELIVERABLE_FOLD_LIMIT = 3;

function workspaceBasename(path?: string): string {
  if (!path) return "未绑定工作区";
  const parts = path.split(/[\\/]/u).filter(Boolean);
  return parts.at(-1) ?? path;
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  return rest > 0 ? `${min}m ${rest}s` : `${min}m`;
}

function failureBadgeText(run: AutomationRunRecord): string {
  if (run.interrupted) return "重启中断";
  if (run.workerOutcome === "blocked") return "受阻";
  if (run.workerOutcome === "partial") return "半成品";
  if (run.workerOutcome === "handback") return "退单重路由";
  return "执行失败";
}

export function PersonalModeDrawer({
  activeSessionId,
  queue,
  runs,
  permissions,
  personalStatus,
  imSettings,
  imStatus,
  personal,
  backgroundBrowsers = [],
  onOpenBackgroundBrowser,
  onOpenImSettings,
  onOpenActiveTask,
  onOpenQueuedTask,
  onOpenRun,
  onOpenRunInWorkbench,
  onOpenFile,
  onOpenFileDiff,
  onOpenRunReport,
  onOpenDeliverableUrl,
  onClose
}: PersonalModeDrawerProps): ReactNode {
  const [expandedFileRuns, setExpandedFileRuns] = useState<Record<string, boolean>>({});
  const [reworkRunId, setReworkRunId] = useState<string | undefined>(undefined);
  const [reworkText, setReworkText] = useState("");
  const [questionDrafts, setQuestionDrafts] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const { fileMenu, closeFileMenu, openFileMenu } = useFileContextMenu();

  const model = classifyPersonalDrawerState({
    queue,
    runs,
    permissions,
    personalStatus,
    imSettings,
    imStatus,
    personal
  });
  const paused = personalStatus?.paused === true || queue.paused === true;
  const browserBySession = new Map(backgroundBrowsers.map((entry) => [entry.sessionKey, entry]));

  function openDeliverableContextMenu(
    x: number,
    y: number,
    file: Pick<AutomationDeliverableFile, "path" | "status">,
    workspace: string | undefined,
    runId?: string
  ): void {
    if (!workspace) return;
    const isImage = artifactKindForPath(file.path) === "image";
    const extraBottomItems: ContextMenuItem[] = [];
    if (!isImage && onOpenFileDiff) {
      extraBottomItems.push({
        key: "diff",
        label: "查看变更",
        icon: <FileDiff size={14} />,
        onClick: () => onOpenFileDiff(workspace, file.path)
      });
    }
    if (runId) {
      extraBottomItems.push({
        key: "open-run",
        label: "进入任务对话",
        icon: <ArrowUpRight size={14} />,
        onClick: () => onOpenRun(runId)
      });
    }
    openFileMenu({
      x,
      y,
      workspace,
      relativePath: file.path,
      ...(file.status !== "deleted" && onOpenFile ? { onOpenPreview: () => onOpenFile(file.path, workspace) } : {}),
      extraBottomItems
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

  async function stopActiveTask(taskId: string, agentId: string): Promise<void> {
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "automation.stop", id: taskId, agentId });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "停止任务失败");
    }
  }

  async function cancelQueuedTask(taskId: string): Promise<void> {
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "automation.queue.cancel", taskId });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "取消排队失败");
    }
  }

  async function togglePaused(): Promise<void> {
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "personal.pause", paused: !paused });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "切换调度暂停状态失败");
    }
  }

  async function retryCallbacks(): Promise<void> {
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "personal.callbacks.retry" });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "重发后台回报失败");
    }
  }

  async function resolveProposal(id: string, action: "approve" | "dismiss"): Promise<void> {
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "personal.proposal.resolve", id, action });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "处理拟派单建议失败");
    }
  }

  async function answerQuestion(item: { id: string; taskId: string; runId?: string }, answer: string): Promise<void> {
    const clean = answer.trim();
    if (!clean) return;
    setActionError(undefined);
    try {
      await window.piDesktop.send({
        type: "personal.question.answer",
        taskId: item.taskId,
        ...(item.runId ? { runId: item.runId } : {}),
        answer: clean
      });
      setQuestionDrafts((cur) => {
        const next = { ...cur };
        delete next[item.id];
        return next;
      });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "提交拍板答复失败");
    }
  }

  async function retryRun(runId: string): Promise<void> {
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "automation.run.retry", runId });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "重试任务失败");
    }
  }

  async function approveRun(runId: string): Promise<void> {
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "automation.run.review", runId, reviewState: "approved" });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "归档记录失败");
    }
  }

  async function submitRework(runId: string): Promise<void> {
    const feedback = reworkText.trim();
    if (!feedback) return;
    setActionError(undefined);
    try {
      await window.piDesktop.send({ type: "automation.run.reject", runId, feedback });
      setReworkRunId(undefined);
      setReworkText("");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "派发续跑失败");
    }
  }

  function renderRunCard(run: AutomationRunRecord, mode: "failure" | "review" | "archived"): ReactNode {
    const isReworking = reworkRunId === run.id;
    const isCurrent = Boolean(run.sessionId && activeSessionId && run.sessionId === activeSessionId);
    const errorSummary = mode === "archived" ? sanitizeArchivedRunError(run.error) : (run.error?.trim() ?? "");
    const summary = run.handbackReason?.trim()
      || errorSummary
      || (run.preview ? plainTextAutomationPreview(run.preview, 140) : "");
    const cardState = mode === "failure"
      ? "error"
      : mode === "review"
        ? "review"
        : run.status === "aborted"
          ? "aborted"
          : (run.status === "error" || run.interrupted)
            ? "error"
            : "completed";
    return (
      <div
        key={run.id}
        className={`personal-run-card status-${run.status}${mode === "failure" ? " is-attention" : mode === "review" ? " is-review" : ""} is-clickable${isCurrent ? " is-current" : ""}`}
        data-card-kind="run"
        data-card-state={cardState}
        role="button"
        tabIndex={0}
        title="点击切换到该任务的实际对话"
        onClick={() => onOpenRun(run.id)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpenRun(run.id);
          }
        }}
      >
        <div className="personal-task-head">
          <span className="personal-task-name">
            {mode === "failure"
              ? <XCircle size={13} className="tone-error" />
              : run.status === "ok" || run.status === "delivered"
                ? <CheckCircle2 size={13} className="tone-ok" />
                : run.status === "aborted"
                  ? <CircleStop size={13} className="tone-muted" />
                  : <XCircle size={13} className="tone-error" />}
            {run.taskName}
          </span>
          <span className={`personal-run-duration${isCurrent ? " is-current" : ""}`}>
            {isCurrent ? "查看中" : mode === "failure" ? failureBadgeText(run) : formatDuration(run.durationMs)}
          </span>
        </div>
        <div className="personal-task-meta">
          <span>{run.agentName}</span>
          {run.workspace && <><span>·</span><span><Folder size={11} />{workspaceBasename(run.workspace)}</span></>}
          {run.worktreeBranch && <><span>·</span><span><GitBranch size={11} />{run.worktreeBranch}</span></>}
          {run.changedFiles && run.changedFiles.length > 0 && <><span>·</span><span>改动 {run.changedFiles.length} 文件</span></>}
          {run.round && run.round > 1 && <><span>·</span><span>第 {run.round} 轮</span></>}
          {(() => {
            const runAt = run.startedAt + Math.max(0, run.durationMs);
            const timeLabel = formatRelativeDateTime(runAt);
            return timeLabel ? <><span>·</span><time className="personal-run-time" title={formatFullDateTime(runAt)}>{timeLabel}</time></> : null;
          })()}
          {mode === "archived" && (run.status === "error" || run.interrupted) && run.reviewState === "approved" && <><span>·</span><span>已忽略</span></>}
        </div>
        {summary ? <p className="personal-run-preview">{summary}</p> : null}
        {((run.changedFiles && run.changedFiles.length > 0) || (run.deliverables && run.deliverables.length > 0)) && (() => {
          const files = run.changedFiles ?? [];
          const urls = run.deliverables ?? [];
          const expandedFiles = expandedFileRuns[run.id] === true;
          const foldable = files.length > CARD_DELIVERABLE_FOLD_LIMIT;
          const visibleFiles = foldable && !expandedFiles ? files.slice(0, CARD_DELIVERABLE_FOLD_LIMIT) : files;
          return (
            <div className="personal-run-deliverables" onClick={(event) => event.stopPropagation()}>
              {urls.map((url) => (
                <button
                  key={url}
                  type="button"
                  className="personal-deliverable-chip is-url is-featured"
                  title={`内置浏览器打开 ${url}`}
                  onClick={() => onOpenDeliverableUrl?.(url)}
                >
                  <Globe2 size={11} />
                  <span>{url.replace(/^https?:\/\//iu, "")}</span>
                </button>
              ))}
              {visibleFiles.map((file) => {
                const name = file.path.split(/[\\/]/u).at(-1) ?? file.path;
                const isDeleted = file.status === "deleted";
                const isImage = artifactKindForPath(file.path) === "image";
                const canOpen = Boolean(run.workspace && onOpenFile && !isDeleted);
                const canDiff = Boolean(run.workspace && onOpenFileDiff && !isImage);
                return (
                  <span
                    key={file.path}
                    className={`personal-deliverable-group${file.featured ? " is-featured" : ""}${isDeleted ? " is-deleted" : ""}`}
                    onContextMenu={(event) => {
                      if (!run.workspace) return;
                      event.preventDefault();
                      event.stopPropagation();
                      openDeliverableContextMenu(event.clientX, event.clientY, file, run.workspace, run.id);
                    }}
                  >
                    <button
                      type="button"
                      className="personal-deliverable-chip"
                      disabled={!canOpen && !canDiff}
                      title={`${file.path}${canOpen ? "（点击原地预览，右键更多）" : ""}`}
                      onClick={() => {
                        if (canOpen && run.workspace) onOpenFile?.(file.path, run.workspace);
                        else if (canDiff && run.workspace) onOpenFileDiff?.(run.workspace, file.path);
                      }}
                    >
                      {file.featured && <Sparkles size={10} className="deliverable-featured-icon" />}
                      <FileTypeIcon path={file.path} size={12} />
                      <span>{name}</span>
                      {(file.added || file.removed) ? (
                        <small className="deliverable-diff-stat">
                          {file.added ? <b className="add">+{file.added}</b> : null}
                          {file.removed ? <b className="del">-{file.removed}</b> : null}
                        </small>
                      ) : null}
                    </button>
                    {canDiff && run.workspace && (
                      <button
                        type="button"
                        className="personal-deliverable-diff"
                        title={`查看 ${file.path} 变更 Diff`}
                        aria-label={`查看 ${name} 变更`}
                        onClick={() => onOpenFileDiff?.(run.workspace!, file.path)}
                      >
                        <FileDiff size={11} />
                      </button>
                    )}
                  </span>
                );
              })}
              {foldable && (
                <button
                  type="button"
                  className="personal-deliverable-more"
                  onClick={() => setExpandedFileRuns((prev) => ({ ...prev, [run.id]: !expandedFiles }))}
                >
                  {expandedFiles ? "收起" : `+${files.length - CARD_DELIVERABLE_FOLD_LIMIT} 全部`}
                </button>
              )}
            </div>
          );
        })()}
        <div className="personal-run-actions" onClick={(event) => event.stopPropagation()}>
          {onOpenRunReport && (run.sessionId || run.preview) && (
            <button
              type="button"
              className="text-action-button"
              title="在总控右侧原地查看该任务的完整输出报告"
              onClick={() => onOpenRunReport(run)}
            >
              <FileText size={12} />
              <span>报告</span>
            </button>
          )}
          {mode === "failure" && (
            <button
              type="button"
              className="text-action-button is-primary"
              onClick={() => void retryRun(run.id)}
            >
              <RefreshCw size={12} />
              <span>重试</span>
            </button>
          )}
          {mode === "review" && (
            <button
              type="button"
              className="text-action-button is-primary"
              onClick={() => void approveRun(run.id)}
            >
              <Check size={12} />
              <span>通过</span>
            </button>
          )}
          <button
            type="button"
            className="text-action-button"
            onClick={() => {
              setReworkRunId(isReworking ? undefined : run.id);
              setReworkText("");
            }}
          >
            <RotateCcw size={12} />
            <span>追问续跑</span>
          </button>
          {mode === "failure" ? (
            <button
              type="button"
              className="text-action-button"
              onClick={() => void approveRun(run.id)}
            >
              <Check size={12} />
              <span>忽略</span>
            </button>
          ) : (
            <button
              type="button"
              className="text-action-button"
              onClick={() => onOpenRunInWorkbench(run.id)}
            >
              <ExternalLink size={12} />
              <span>工作台打开</span>
            </button>
          )}
        </div>
        {isReworking && (
          <div className="personal-rework-form" onClick={(event) => event.stopPropagation()}>
            <input
              type="text"
              value={reworkText}
              onChange={(event) => setReworkText(event.target.value)}
              placeholder="输入补充修改意见，高优先级唤醒原工作区会话…"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void submitRework(run.id);
                }
              }}
            />
            <button
              type="button"
              className="primary-button compact-button"
              disabled={!reworkText.trim()}
              onClick={() => void submitRework(run.id)}
            >
              派回
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <aside className="personal-drawer" data-pane="personal-drawer" aria-label="Personal Agent 后台任务流">
      <header className="personal-drawer-head">
        <div className="personal-drawer-title">
          <Bot size={15} />
          <strong>后台任务流</strong>
          {model.needsMeCount > 0 && <span className="personal-badge warning">{model.needsMeCount} 需处理</span>}
          {queue.active.length > 0 && <span className="personal-badge running">{queue.active.length} 运行中</span>}
        </div>
        <div className="personal-drawer-head-actions">
          <button
            type="button"
            className={`icon-button compact-icon${paused ? " is-active-warn" : ""}`}
            title={paused ? "恢复后台任务调度" : "暂停后台任务调度（不打断运行中任务）"}
            aria-label={paused ? "恢复后台任务调度" : "暂停后台任务调度"}
            onClick={() => void togglePaused()}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
          <button type="button" className="icon-button compact-icon" title="收起任务流" aria-label="收起任务流" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="personal-drawer-body">
        {actionError && (
          <div className="personal-drawer-error" role="alert">
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError(undefined)} aria-label="关闭提示"><X size={12} /></button>
          </div>
        )}

        {/* Quiet-by-default 异常健康条：健康时不占任何空间 */}
        {model.healthIssues.length > 0 && (
          <section className="personal-health-list" aria-label="系统健康提示">
            {model.healthIssues.map((issue) => (
              <div key={issue.id} className={`personal-health-bar is-${issue.severity}`}>
                <div className="personal-health-copy">
                  <strong>{issue.label}</strong>
                  <small>{issue.detail}</small>
                </div>
                {issue.action === "resume-scheduler" && (
                  <button type="button" className="secondary-button compact-button" onClick={() => void togglePaused()}>恢复</button>
                )}
                {issue.action === "retry-callbacks" && (
                  <button type="button" className="secondary-button compact-button" onClick={() => void retryCallbacks()}>重发</button>
                )}
                {issue.action === "open-im" && (
                  <button type="button" className="secondary-button compact-button" onClick={onOpenImSettings}>查看</button>
                )}
              </div>
            ))}
          </section>
        )}

        {/* 需我处理（Needs Me）置顶区：待审批 → 待拍板 → 观察建议 → 失败/受阻 → 待验收 */}
        {model.needsMeCount > 0 && (
          <section className="personal-section" aria-label="需我处理">
            <div className="personal-section-title is-needs-me">
              <AlertTriangle size={13} />
              <span>需我处理（{model.needsMeCount}）</span>
            </div>
            <div className="personal-card-list">
              {model.approvals.map((req) => {
                const dispatch = req.principal.dispatch!;
                return (
                  <div key={req.id} className="personal-approval-card" data-card-kind="approval" data-card-state="attention">
                    <div className="personal-approval-head">
                      <strong>{dispatch.agentName}</strong>
                      <span className="personal-ws-chip"><Folder size={11} />{workspaceBasename(dispatch.workspace)}</span>
                    </div>
                    <div className="personal-approval-sub">
                      <span>{toolLabel(req.toolName)}：{req.summary}</span>
                    </div>
                    <div className="personal-approval-actions">
                      <button type="button" className="danger-button compact-button" onClick={() => void resolvePermission(req.id, "deny")}>拒绝</button>
                      <button type="button" className="secondary-button compact-button" onClick={() => void resolvePermission(req.id, "allow-once")}>允许一次</button>
                      <button type="button" className="primary-button compact-button" onClick={() => void resolvePermission(req.id, "allow-session")}>本次允许</button>
                    </div>
                  </div>
                );
              })}

              {model.questions.map((item) => {
                const draftVal = questionDrafts[item.id] ?? "";
                return (
                  <div key={item.id} className="personal-question-card" data-card-kind="question" data-card-state="attention">
                    <div className="personal-approval-head">
                      <strong><HelpCircle size={12} /> {item.taskName}</strong>
                      <span className="personal-ws-chip">{item.agentName}</span>
                    </div>
                    <div className="personal-approval-sub">{item.question}</div>
                    {item.options && item.options.length > 0 && (
                      <div className="personal-question-options">
                        {item.options.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            className="secondary-button compact-button"
                            onClick={() => void answerQuestion(item, opt)}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="personal-rework-form">
                      <input
                        type="text"
                        value={draftVal}
                        onChange={(event) => setQuestionDrafts((cur) => ({ ...cur, [item.id]: event.target.value }))}
                        placeholder="输入拍板答复，直接回传后台助手…"
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            void answerQuestion(item, draftVal);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="primary-button compact-button"
                        disabled={!draftVal.trim()}
                        onClick={() => void answerQuestion(item, draftVal)}
                      >
                        答复
                      </button>
                    </div>
                  </div>
                );
              })}

              {model.proposals.map((prop) => (
                <div key={prop.id} className="personal-proposal-card" data-card-kind="proposal" data-card-state="attention">
                  <div className="personal-approval-head">
                    <strong><Sparkles size={12} /> {prop.name}</strong>
                    <span className="personal-ws-chip">观察建议 · {workspaceBasename(prop.workspace)}</span>
                  </div>
                  <div className="personal-task-meta">
                    <span>{prop.agentName || prop.agentId}</span>
                    <span>·</span>
                    <span>权限 {prop.accessMode}</span>
                  </div>
                  <p className="personal-run-preview">{prop.reason || prop.prompt}</p>
                  <div className="personal-approval-actions">
                    <button type="button" className="secondary-button compact-button" onClick={() => void resolveProposal(prop.id, "dismiss")}>忽略</button>
                    <button type="button" className="primary-button compact-button" onClick={() => void resolveProposal(prop.id, "approve")}>批准执行</button>
                  </div>
                </div>
              ))}

              {model.failures.map((run) => renderRunCard(run, "failure"))}
              {model.reviews.map((run) => renderRunCard(run, "review"))}
            </div>
          </section>
        )}

        {/* 进行中 & 排队中 */}
        <section className="personal-section">
          <div className="personal-section-title">
            <span>执行队列（{queue.active.length} 运行 / {queue.queued.length} 排队）</span>
          </div>
          {queue.active.length === 0 && queue.queued.length === 0 ? (
            <div className="personal-empty">当前无后台执行中的任务。在左侧直接交代需求，总控会自动派发给合适助手。</div>
          ) : (
            <div className="personal-card-list">
              {queue.active.map((item) => {
                const isCurrent = Boolean(item.sessionId && activeSessionId && item.sessionId === activeSessionId);
                const bgBrowser = item.sessionId ? browserBySession.get(item.sessionId) : undefined;
                return (
                  <div
                    key={`active-${item.taskId}`}
                    className={`personal-task-card is-running is-clickable${isCurrent ? " is-current" : ""}`}
                    data-card-kind="task"
                    data-card-state="running"
                    role="button"
                    tabIndex={0}
                    title="点击直接切换到该后台助手的实际对话"
                    onClick={() => onOpenActiveTask(item)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onOpenActiveTask(item);
                      }
                    }}
                  >
                    <div className="personal-task-head">
                      <span className="personal-task-name"><LoaderCircle size={13} className="spinning" />{item.taskName}</span>
                      <div className="personal-task-head-actions">
                        <span className="personal-open-hint">{isCurrent ? "查看中" : <><span>查看</span><ArrowUpRight size={12} /></>}</span>
                        <button
                          type="button"
                          className="icon-button compact-icon"
                          title="停止该后台任务"
                          aria-label={`停止 ${item.taskName}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            void stopActiveTask(item.taskId, item.agentId);
                          }}
                        >
                          <CircleStop size={14} />
                        </button>
                      </div>
                    </div>
                    <div className="personal-task-meta">
                      <span>{item.agentName}</span>
                      <span>·</span>
                      <span><Folder size={11} />{workspaceBasename(item.workspace)}</span>
                      {item.readOnly && <><span>·</span><span>只读并发</span></>}
                      {item.worktreeBranch && <><span>·</span><span><GitBranch size={11} />{item.worktreeBranch}</span></>}
                      {item.round && item.round > 1 && <><span>·</span><span className="personal-priority-chip">第 {item.round} 轮</span></>}
                      <span>·</span>
                      <span>{formatDuration(Date.now() - item.startedAt)}</span>
                    </div>
                    {bgBrowser && onOpenBackgroundBrowser && (
                      <div className="personal-task-browser-row" onClick={(event) => event.stopPropagation()}>
                        <button
                          type="button"
                          className="personal-browser-pill"
                          title={bgBrowser.url || "后台浏览器运行中，点击一键拉到侧边栏实时围观或人工接管"}
                          onClick={() => onOpenBackgroundBrowser(bgBrowser.tabId)}
                        >
                          <Globe2 size={12} />
                          <span>{bgBrowser.automating ? `浏览器：${bgBrowser.automating}` : (bgBrowser.title || "后台浏览器运行中")}</span>
                          <em>{bgBrowser.foreground ? "围观中" : "查看/接管"}</em>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {queue.queued.map((item) => {
                const hasSession = Boolean(item.sessionId);
                const isCurrent = Boolean(item.sessionId && activeSessionId && item.sessionId === activeSessionId);
                return (
                  <div
                    key={`queued-${item.taskId}`}
                    className={`personal-task-card is-queued${hasSession ? " is-clickable" : ""}${isCurrent ? " is-current" : ""}`}
                    data-card-kind="task"
                    data-card-state="queued"
                    role={hasSession ? "button" : undefined}
                    tabIndex={hasSession ? 0 : undefined}
                    title={hasSession ? "点击切换到该排队任务的原会话" : "排队等待启动中，开始运行后点击即可进入实时对话"}
                    onClick={hasSession ? () => onOpenQueuedTask(item) : undefined}
                    onKeyDown={hasSession ? (event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onOpenQueuedTask(item);
                      }
                    } : undefined}
                  >
                    <div className="personal-task-head">
                      <span className="personal-task-name">{item.taskName}</span>
                      <div className="personal-task-head-actions">
                        {item.priority === "high" && <span className="personal-priority-chip">优先</span>}
                        {hasSession && <span className="personal-open-hint">{isCurrent ? "查看中" : "查看原会话"}</span>}
                        <button
                          type="button"
                          className="icon-button compact-icon"
                          title="取消排队"
                          aria-label={`取消排队 ${item.taskName}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            void cancelQueuedTask(item.taskId);
                          }}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                    <div className="personal-task-meta">
                      <span>{item.agentName}</span>
                      {item.round && item.round > 1 && <><span>·</span><span className="personal-priority-chip">第 {item.round} 轮</span></>}
                      <span>·</span>
                      <span>{item.waitingFor}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 近期已归档交付 */}
        <section className="personal-section">
          <div className="personal-section-title">
            <span>近期交付（{model.recentArchived.length}）</span>
          </div>
          {model.recentArchived.length === 0 ? (
            <div className="personal-empty">还没有已归档的后台交付记录。</div>
          ) : (
            <div className="personal-card-list">
              {model.recentArchived.map((run) => renderRunCard(run, "archived"))}
            </div>
          )}
        </section>
      </div>

      {/* 页脚只放**顶栏没有的**入口：总控配置已经固定在总控顶栏（唯一注册点见
          components/PersonalTopbarActions.tsx），这里再画一个就会同屏出现两个同名按钮。 */}
      <footer className="personal-drawer-foot">
        <button type="button" className="personal-drawer-foot-btn" onClick={onOpenImSettings}>
          <Radio size={13} />
          <span>通道设置</span>
        </button>
      </footer>
      {fileMenu && createPortal(<ContextMenu x={fileMenu.x} y={fileMenu.y} items={fileMenu.items} onClose={closeFileMenu} />, document.body)}
    </aside>
  );
}
