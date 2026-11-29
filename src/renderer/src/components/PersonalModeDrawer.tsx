import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  CircleStop,
  ExternalLink,
  Folder,
  Globe2,
  LoaderCircle,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  X,
  XCircle
} from "lucide-react";
import type {
  AutomationActiveRun,
  AutomationQueuedRun,
  AutomationQueueState,
  AutomationRunRecord,
  BrowserBackgroundSessionInfo,
  PermissionDecision,
  PermissionRequest
} from "../../../shared/protocol";
import { toolLabel } from "../../../shared/locale";
import { plainTextAutomationPreview } from "../../../shared/automation";
import { useDesktopStore } from "../store";

interface PersonalModeDrawerProps {
  activeSessionId?: string;
  queue: AutomationQueueState;
  runs: AutomationRunRecord[];
  permissions: PermissionRequest[];
  backgroundBrowsers?: BrowserBackgroundSessionInfo[];
  onOpenBackgroundBrowser?: (tabId: string) => void;
  onOpenPersonalSettings: () => void;
  onOpenImSettings: () => void;
  onOpenActiveTask: (item: AutomationActiveRun) => void;
  onOpenQueuedTask: (item: AutomationQueuedRun) => void;
  onOpenRun: (runId: string) => void;
  onOpenRunInWorkbench: (runId: string) => void;
  onClose: () => void;
}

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

export function PersonalModeDrawer({
  activeSessionId,
  queue,
  runs,
  permissions,
  backgroundBrowsers = [],
  onOpenBackgroundBrowser,
  onOpenPersonalSettings,
  onOpenImSettings,
  onOpenActiveTask,
  onOpenQueuedTask,
  onOpenRun,
  onOpenRunInWorkbench,
  onClose
}: PersonalModeDrawerProps): ReactNode {
  const [reworkRunId, setReworkRunId] = useState<string | undefined>(undefined);
  const [reworkText, setReworkText] = useState("");
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const recentRuns = runs.filter((run) => run.status !== "skipped").slice(0, 10);
  const dispatchPermissions = permissions.filter((item) => Boolean(item.principal.dispatch));
  const browserBySession = new Map(backgroundBrowsers.map((entry) => [entry.sessionKey, entry]));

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

  return (
    <aside className="personal-drawer" data-pane="personal-drawer" aria-label="Personal Agent 后台任务流">
      <header className="personal-drawer-head">
        <div className="personal-drawer-title">
          <Bot size={15} />
          <strong>后台任务流</strong>
          {queue.active.length > 0 && <span className="personal-badge running">{queue.active.length} 运行中</span>}
          {dispatchPermissions.length > 0 && <span className="personal-badge warning">{dispatchPermissions.length} 待审批</span>}
        </div>
        <button type="button" className="icon-button compact-icon" title="收起任务流" aria-label="收起任务流" onClick={onClose}>
          <X size={15} />
        </button>
      </header>

      <div className="personal-drawer-body">
        {actionError && (
          <div className="personal-drawer-error" role="alert">
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError(undefined)} aria-label="关闭提示"><X size={12} /></button>
          </div>
        )}

        {/* 后台工作区权限待审批（桌面与飞书先到先得） */}
        {dispatchPermissions.length > 0 && (
          <section className="personal-section">
            <div className="personal-section-title">
              <AlertTriangle size={13} />
              <span>后台待审批（{dispatchPermissions.length}）</span>
            </div>
            <div className="personal-card-list">
              {dispatchPermissions.map((req) => {
                const dispatch = req.principal.dispatch!;
                return (
                  <div key={req.id} className="personal-approval-card">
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
                      <span>·</span>
                      <span>{item.waitingFor}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 近期后台交付 */}
        <section className="personal-section">
          <div className="personal-section-title">
            <span>近期交付（{recentRuns.length}）</span>
          </div>
          {recentRuns.length === 0 ? (
            <div className="personal-empty">还没有后台交付记录。</div>
          ) : (
            <div className="personal-card-list">
              {recentRuns.map((run) => {
                const isReworking = reworkRunId === run.id;
                const isCurrent = Boolean(run.sessionId && activeSessionId && run.sessionId === activeSessionId);
                return (
                  <div
                    key={run.id}
                    className={`personal-run-card status-${run.status} is-clickable${isCurrent ? " is-current" : ""}`}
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
                        {run.status === "ok"
                          ? <CheckCircle2 size={13} className="tone-ok" />
                          : run.status === "aborted"
                            ? <CircleStop size={13} className="tone-muted" />
                            : <XCircle size={13} className="tone-error" />}
                        {run.taskName}
                      </span>
                      <span className={`personal-run-duration${isCurrent ? " is-current" : ""}`}>
                        {isCurrent ? "查看中" : formatDuration(run.durationMs)}
                      </span>
                    </div>
                    <div className="personal-task-meta">
                      <span>{run.agentName}</span>
                      {run.workspace && <><span>·</span><span><Folder size={11} />{workspaceBasename(run.workspace)}</span></>}
                      {run.changedFiles && run.changedFiles.length > 0 && <><span>·</span><span>改动 {run.changedFiles.length} 文件</span></>}
                    </div>
                    {(() => {
                      const summary = run.error?.trim() || (run.preview ? plainTextAutomationPreview(run.preview, 140) : "");
                      return summary ? <p className="personal-run-preview">{summary}</p> : null;
                    })()}
                    <div className="personal-run-actions" onClick={(event) => event.stopPropagation()}>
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
                      <button
                        type="button"
                        className="text-action-button"
                        onClick={() => onOpenRunInWorkbench(run.id)}
                      >
                        <ExternalLink size={12} />
                        <span>工作台打开</span>
                      </button>
                    </div>
                    {isReworking && (
                      <div className="personal-rework-form" onClick={(event) => event.stopPropagation()}>
                        <input
                          type="text"
                          value={reworkText}
                          onChange={(event) => setReworkText(event.target.value)}
                          placeholder="输入补充修改意见，直接唤醒原工作区会话…"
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
              })}
            </div>
          )}
        </section>
      </div>

      <footer className="personal-drawer-foot">
        <button type="button" className="personal-drawer-foot-btn" onClick={onOpenPersonalSettings}>
          <SlidersHorizontal size={13} />
          <span>总控配置</span>
        </button>
        <button type="button" className="personal-drawer-foot-btn" onClick={onOpenImSettings}>
          <Radio size={13} />
          <span>通道设置</span>
        </button>
      </footer>
    </aside>
  );
}
