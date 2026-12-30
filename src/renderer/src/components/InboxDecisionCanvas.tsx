import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  CircleCheck,
  CircleHelp,
  CircleStop,
  ExternalLink,
  Folder,
  Loader2,
  Monitor,
  Send,
  ShieldAlert,
  Users,
  XCircle
} from "lucide-react";
import type { ChatMessage, MessageBlock, PermissionDecision, PermissionRequest } from "../../../shared/protocol";
import { toolLabel } from "../../../shared/locale";
import { useDesktopStore } from "../store";
import { sendPreviewSelectionToSession } from "../lib/preview-selection-send";
import type {
  PermissionInboxItem,
  QuestionInboxItem,
  SessionNoticeItem,
  TeamBlockerItem
} from "../lib/workbench-inbox";
import { emptyQuestionDraft, serializeAnswer, type QuestionDraft } from "./QuestionPanel";
import type { Artifact } from "../lib/content";
import { RichContent } from "./RichContent";

const NOOP_OPEN_ARTIFACT = (_artifact: Artifact): void => {};

const RISK_LABEL: Record<PermissionRequest["risk"], string> = {
  command: "高风险命令",
  "outside-workspace": "工作区外写入",
  desktop: "桌面控制",
  ssh: "SSH 远程操作",
  browse: "网页浏览",
  write: "文件写入"
};

function formatPermissionArgs(args: unknown): string {
  if (args === undefined || args === null) return "";
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

function extractLastAssistantText(messages: readonly ChatMessage[] | undefined): string | undefined {
  if (!messages?.length) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.role !== "assistant") continue;
    const text = message.blocks
      .filter((block): block is Extract<MessageBlock, { type: "text" }> => block.type === "text" && block.text.trim().length > 0)
      .map((block) => block.text)
      .join("\n\n");
    if (text.trim()) return text;
  }
  return undefined;
}

export function PermissionDecisionCanvas({
  item,
  workspaceLabel,
  onResolve,
  onOpenSession
}: {
  item: PermissionInboxItem;
  workspaceLabel?: string;
  onResolve(requestId: string, decision: PermissionDecision): void;
  onOpenSession?(): void;
}): ReactNode {
  const { request } = item;
  const formattedArgs = formatPermissionArgs(request.args);
  const riskLabel = RISK_LABEL[request.risk] ?? request.risk;

  return (
    <div className="workbench-decision-canvas" data-decision-kind="permission">
      <header className="workbench-decision-head">
        <div className="workbench-decision-head-top">
          <span className="workbench-ticket-badge error">
            <ShieldAlert size={11} />{riskLabel}
          </span>
          <span className="workbench-decision-meta-chip">{toolLabel(request.toolName)}</span>
          {workspaceLabel ? (
            <span className="workbench-decision-meta-chip">
              <Folder size={10} />{workspaceLabel}
            </span>
          ) : null}
          {onOpenSession && (
            <button type="button" className="automation-center-action compact workbench-decision-origin" onClick={onOpenSession}>
              <ExternalLink size={11} />进入原会话
            </button>
          )}
        </div>
        <h3>{item.title}</h3>
        <p className="workbench-decision-sub">来源：{item.sourceName} · {item.agentName}</p>
      </header>

      <div className="workbench-decision-body">
        {request.desktopApp && (
          <div className="workbench-desktop-app-card">
            <div className="workbench-desktop-app-icon">
              {request.desktopApp.iconDataUrl ? (
                <img src={request.desktopApp.iconDataUrl} alt="" width={28} height={28} />
              ) : (
                <Monitor size={18} />
              )}
            </div>
            <div className="workbench-desktop-app-copy">
              <strong>{request.desktopApp.appName}</strong>
              <span title={request.desktopApp.exePath || request.desktopApp.appId}>
                {request.desktopApp.exePath || request.desktopApp.appId}
              </span>
            </div>
          </div>
        )}
        <div className="workbench-decision-callout warning">
          <AlertTriangle size={14} />
          <div>
            <strong>等待你授权后继续执行</strong>
            <p>{request.summary || `工具 ${toolLabel(request.toolName)} 申请执行操作。`}</p>
          </div>
        </div>
        {formattedArgs && (
          <div className="workbench-decision-section">
            <span className="workbench-decision-label">请求参数</span>
            <pre className="workbench-decision-pre">{formattedArgs}</pre>
          </div>
        )}
      </div>

      <footer className="workbench-decision-foot wrap">
        <div className="workbench-decision-foot-left">
          <button type="button" className="automation-center-action danger" onClick={() => onResolve(request.id, "deny")}>
            拒绝
          </button>
          {request.desktopApp?.persistable && (
            <button type="button" className="automation-center-action" onClick={() => onResolve(request.id, "deny-always")}>
              始终禁止
            </button>
          )}
        </div>
        <div className="workbench-decision-foot-right">
          <button type="button" className="automation-center-action" onClick={() => onResolve(request.id, "allow-session")}>
            {request.desktopApp ? "本会话允许此应用" : "本会话允许"}
          </button>
          {!request.desktopApp?.persistable && (item.isDispatch || Boolean(request.principal.dispatch)) && (
            <button type="button" className="automation-center-action" onClick={() => onResolve(request.id, "allow-always")}>
              本工作区同类始终允许
            </button>
          )}
          <button type="button" className={request.desktopApp?.persistable ? "automation-center-action" : "automation-center-action primary"} onClick={() => onResolve(request.id, "allow-once")}>
            <Check size={12} />仅本次允许 (A)
          </button>
          {request.desktopApp?.persistable && (
            <button type="button" className="automation-center-action primary" onClick={() => onResolve(request.id, "allow-always")}>
              <Check size={12} />始终允许此应用
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

export function QuestionDecisionCanvas({
  item,
  workspaceLabel,
  onResolved,
  onOpenSession,
  onError
}: {
  item: QuestionInboxItem;
  workspaceLabel?: string;
  onResolved(message: string): void;
  onOpenSession?(): void;
  onError(message: string): void;
}): ReactNode {
  const { request } = item;
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => request.questions.map(() => emptyQuestionDraft()));
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setDrafts(request.questions.map(() => emptyQuestionDraft()));
    setSubmitting(false);
  }, [request.id, request.questions]);

  const patchDraft = (index: number, patch: Partial<QuestionDraft>): void => {
    setDrafts((current) => current.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)));
  };

  const toggleOption = (index: number, type: "single" | "multiple" | "text", option: string): void => {
    const current = drafts[index] ?? emptyQuestionDraft();
    if (type === "multiple") {
      const selected = current.selected.includes(option)
        ? current.selected.filter((entry) => entry !== option)
        : [...current.selected, option];
      patchDraft(index, { selected });
      return;
    }
    patchDraft(index, { selected: [option] });
  };

  const submit = async (skip = false): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const answers = skip
        ? undefined
        : request.questions.map((question, index) => serializeAnswer(question, drafts[index] ?? emptyQuestionDraft()));
      await window.piDesktop.send({
        type: "question.resolve",
        id: request.id,
        ...(answers ? { answers } : {})
      });
      useDesktopStore.setState((state) => ({
        questions: state.questions.filter((entry) => entry.id !== request.id)
      }));
      onResolved(skip ? `已忽略「${item.sourceName}」的提问` : `已提交「${item.sourceName}」的回答`);
    } catch (error) {
      onError(error instanceof Error ? error.message : "提交回答失败");
      setSubmitting(false);
    }
  };

  return (
    <div className="workbench-decision-canvas" data-decision-kind="question">
      <header className="workbench-decision-head">
        <div className="workbench-decision-head-top">
          <span className="workbench-ticket-badge warning">
            <CircleHelp size={11} />待回答提问
          </span>
          <span className="workbench-decision-meta-chip">{request.questions.length} 个问题</span>
          {workspaceLabel ? (
            <span className="workbench-decision-meta-chip">
              <Folder size={10} />{workspaceLabel}
            </span>
          ) : null}
          {onOpenSession && (
            <button type="button" className="automation-center-action compact workbench-decision-origin" onClick={onOpenSession}>
              <ExternalLink size={11} />进入原会话
            </button>
          )}
        </div>
        <h3>{item.title}</h3>
        <p className="workbench-decision-sub">来源：{item.sourceName} · {item.agentName}</p>
      </header>

      <div className="workbench-decision-body">
        {request.questions.map((question, qIndex) => {
          const draft = drafts[qIndex] ?? emptyQuestionDraft();
          return (
            <div className="workbench-question-item" key={`${request.id}-${qIndex}`}>
              <div className="workbench-question-title">
                <strong>{`${qIndex + 1}. ${question.text}`}</strong>
                {question.type === "multiple" ? <span className="workbench-decision-meta-chip">可多选</span> : null}
              </div>
              {question.detail && (
                <div className="workbench-question-detail">
                  <RichContent artifactPrefix={`inbox-q-${request.id}-${qIndex}`} onOpenArtifact={NOOP_OPEN_ARTIFACT}>
                    {question.detail}
                  </RichContent>
                </div>
              )}
              {question.options.length > 0 && (
                <div className="workbench-question-options">
                  {question.options.map((option, optIndex) => {
                    const selected = draft.selected.includes(option);
                    return (
                      <button
                        key={option}
                        type="button"
                        className={`workbench-question-option${selected ? " selected" : ""}`}
                        aria-pressed={selected}
                        onClick={() => toggleOption(qIndex, question.type, option)}
                      >
                        <span className="workbench-question-option-text">
                          {option}
                          {optIndex === 0 ? <em>（推荐）</em> : null}
                        </span>
                        {selected && <Check size={13} />}
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                type="text"
                className="workbench-decision-input"
                placeholder={question.options.length > 0 ? "补充说明或自定义回答（可选）…" : "输入你的回答…"}
                value={draft.custom}
                onChange={(event) => patchDraft(qIndex, { custom: event.target.value })}
              />
            </div>
          );
        })}
      </div>

      <footer className="workbench-decision-foot">
        <button type="button" className="automation-center-action" disabled={submitting} onClick={() => void submit(true)}>
          忽略提问
        </button>
        <div className="workbench-decision-foot-right">
          <button type="button" className="automation-center-action primary" disabled={submitting} onClick={() => void submit(false)}>
            <Send size={12} />{submitting ? "提交中…" : "提交回答并继续"}
          </button>
        </div>
      </footer>
    </div>
  );
}

export function TeamBlockerCanvas({
  item,
  workspaceLabel,
  replySignal,
  onDismiss,
  onOpenSession,
  onError
}: {
  item: TeamBlockerItem;
  workspaceLabel?: string;
  replySignal: number;
  onDismiss(key: string, label: string): void;
  onOpenSession?(): void;
  onError(message: string): void;
}): ReactNode {
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setReply("");
  }, [item.key]);

  useEffect(() => {
    if (replySignal > 0) inputRef.current?.focus();
  }, [replySignal]);

  const sendReply = async (): Promise<void> => {
    const text = reply.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await window.piDesktop.send({
        type: "team.send",
        target: item.member.name,
        text,
        sessionId: item.sessionId
      });
      setReply("");
      onDismiss(item.key, `已向「${item.member.name}」发送指示`);
    } catch (error) {
      onError(error instanceof Error ? error.message : "发送团队指示失败");
    } finally {
      setSending(false);
    }
  };

  const stopMember = async (): Promise<void> => {
    try {
      await window.piDesktop.send({
        type: "team.interrupt",
        name: item.member.name,
        sessionId: item.sessionId
      });
      onDismiss(item.key, `已请求停止成员「${item.member.name}」`);
    } catch (error) {
      onError(error instanceof Error ? error.message : "停止成员失败");
    }
  };

  return (
    <div className="workbench-decision-canvas" data-decision-kind="team-blocker">
      <header className="workbench-decision-head">
        <div className="workbench-decision-head-top">
          <span className="workbench-ticket-badge warning">
            <Users size={11} />团队卡点
          </span>
          <span className="workbench-decision-meta-chip">{item.member.name}</span>
          {workspaceLabel ? (
            <span className="workbench-decision-meta-chip">
              <Folder size={10} />{workspaceLabel}
            </span>
          ) : null}
          {onOpenSession && (
            <button type="button" className="automation-center-action compact workbench-decision-origin" onClick={onOpenSession}>
              <ExternalLink size={11} />进入原会话
            </button>
          )}
        </div>
        <h3>{`${item.member.name}${item.member.taskSubject ? ` · ${item.member.taskSubject}` : " 等待指示"}`}</h3>
        <p className="workbench-decision-sub">来源：{item.sessionTitle} · {item.agentName}</p>
      </header>

      <div className="workbench-decision-body">
        <div className="workbench-decision-section">
          <span className="workbench-decision-label">团队成员状态</span>
          <div className="workbench-team-members">
            {item.team.members.map((member) => (
              <span
                key={member.name}
                className={`workbench-team-pill is-${member.status}`}
              >
                {member.name}
                <em>
                  {member.status === "failed"
                    ? "异常"
                    : member.status === "running"
                      ? "运行中"
                      : member.status === "stopping"
                        ? "停止中"
                        : member.status === "provisioning"
                          ? "启动中"
                          : "空闲"}
                </em>
              </span>
            ))}
          </div>
        </div>

        {(item.member.error || item.member.lastReport?.text || item.member.settlement?.blocker?.summary) && (
          <div className="workbench-decision-callout warning">
            <AlertTriangle size={14} />
            <div>
              <strong>{item.member.error ? "失败原因" : item.member.settlement?.blocker ? "卡点原因" : "最新回报"}</strong>
              <p>{item.member.error ?? item.member.settlement?.blocker?.summary ?? item.member.lastReport?.text}</p>
            </div>
          </div>
        )}
      </div>

      <footer className="workbench-decision-foot wrap">
        <input
          ref={inputRef}
          type="text"
          className="workbench-decision-input grow"
          placeholder={`给「${item.member.name}」发指示（按 R 聚焦）…`}
          value={reply}
          onChange={(event) => setReply(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void sendReply();
            }
          }}
        />
        <div className="workbench-decision-foot-right">
          <button type="button" className="automation-center-action danger" onClick={() => void stopMember()}>
            停止成员
          </button>
          <button type="button" className="automation-center-action" onClick={() => onDismiss(item.key, `已忽略「${item.member.name}」卡点`)}>
            忽略 (E)
          </button>
          <button type="button" className="automation-center-action primary" disabled={sending || !reply.trim()} onClick={() => void sendReply()}>
            <Send size={12} />发送指示
          </button>
        </div>
      </footer>
    </div>
  );
}

export function SessionNoticeCanvas({
  item,
  workspaceLabel,
  replySignal,
  onDismiss,
  onOpenSession,
  onError
}: {
  item: SessionNoticeItem;
  workspaceLabel?: string;
  replySignal: number;
  onDismiss(key: string, label: string): void;
  onOpenSession?(): void;
  onError(message: string): void;
}): ReactNode {
  const { session } = item;
  const transcript = useDesktopStore((state) => state.automationTranscripts[session.id]);
  const transcriptError = useDesktopStore((state) => state.automationTranscriptErrors[session.id]);
  const [followUp, setFollowUp] = useState("");
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setFollowUp("");
    void window.piDesktop.send({
      type: "automation.run.transcript",
      sessionId: session.id,
      agentId: session.agentId
    }).catch(() => undefined);
  }, [session.id, session.agentId]);

  useEffect(() => {
    if (replySignal > 0) inputRef.current?.focus();
  }, [replySignal]);

  const lastOutput = extractLastAssistantText(transcript?.messages);
  const badgeClass = item.status === "failed" ? "error" : item.status === "aborted" ? "warning" : "primary";
  const badgeText = item.status === "failed" ? "执行失败" : item.status === "aborted" ? "已中止" : "后台已完成";

  const sendFollowUp = async (): Promise<void> => {
    const text = followUp.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await sendPreviewSelectionToSession(window.piDesktop, session.id, text);
      setFollowUp("");
      onDismiss(item.key, `已向「${session.title}」发送追问`);
    } catch (error) {
      onError(error instanceof Error ? error.message : "发送追问失败");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="workbench-decision-canvas" data-decision-kind="session-done">
      <header className="workbench-decision-head">
        <div className="workbench-decision-head-top">
          <span className={`workbench-ticket-badge ${badgeClass}`}>
            {item.status === "failed" ? <XCircle size={11} /> : item.status === "aborted" ? <CircleStop size={11} /> : <CircleCheck size={11} />}
            {badgeText}
          </span>
          <span className="workbench-decision-meta-chip">{item.agentName}</span>
          {workspaceLabel ? (
            <span className="workbench-decision-meta-chip">
              <Folder size={10} />{workspaceLabel}
            </span>
          ) : null}
          {onOpenSession && (
            <button type="button" className="automation-center-action compact workbench-decision-origin" onClick={onOpenSession}>
              <ExternalLink size={11} />进入原会话
            </button>
          )}
        </div>
        <h3>{session.title}</h3>
        <p className="workbench-decision-sub">{`共 ${session.messageCount} 条消息`}</p>
      </header>

      <div className="workbench-decision-body">
        {lastOutput ? (
          <div className="workbench-mail-prose">
            <RichContent artifactPrefix={`inbox-sess-${session.id}`} onOpenArtifact={NOOP_OPEN_ARTIFACT}>
              {lastOutput}
            </RichContent>
          </div>
        ) : transcriptError ? (
          <div className="workbench-decision-callout warning">
            <AlertTriangle size={14} />
            <div>
              <strong>读取会话摘要失败</strong>
              <p>{transcriptError}</p>
            </div>
          </div>
        ) : (
          <div className="workbench-decision-loading">
            <Loader2 size={14} className="spinning" />
            <span>正在加载会话最后一条回复…</span>
          </div>
        )}
      </div>

      <footer className="workbench-decision-foot wrap">
        <input
          ref={inputRef}
          type="text"
          className="workbench-decision-input grow"
          placeholder="继续追问该会话（按 R 聚焦）…"
          value={followUp}
          onChange={(event) => setFollowUp(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void sendFollowUp();
            }
          }}
        />
        <div className="workbench-decision-foot-right">
          <button type="button" className="automation-center-action" onClick={() => onDismiss(item.key, `已标为已读：${session.title}`)}>
            标为已读并归档 (E)
          </button>
          <button type="button" className="automation-center-action primary" disabled={sending || !followUp.trim()} onClick={() => void sendFollowUp()}>
            <Send size={12} />发送追问
          </button>
        </div>
      </footer>
    </div>
  );
}
