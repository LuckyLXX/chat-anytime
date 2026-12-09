import {
  AlertCircle,
  Bot,
  Check,
  ChevronRight,
  CircleStop,
  FilePenLine,
  FileText,
  Globe,
  LoaderCircle,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  X
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ChatMessage, DelegationProgress, DelegationRole, MessageBlock, ToolExecution } from "../../../shared/protocol";
import { delegationRoleLabels, thinkingLevelLabels, toolLabel } from "../../../shared/locale";
import { useDesktopStore } from "../store";
import { CodeBlock, RichContent } from "./RichContent";
import { DiffView } from "./DiffView";
import {
  buildEditDiffs,
  delegateArgsSummary,
  editArgsSummary,
  languageFromPath,
  parseDelegateCallArgs,
  parseEditCallArgs,
  parseReadCallArgs,
  parseWriteCallArgs,
  writeArgsSummary
} from "../lib/tool-call-preview";
import { compactPath, formatDuration, type Artifact } from "../lib/content";

export type TraceFilterKind = "all" | "notes" | "edits" | "errors";

const MAX_TRACE_OUTPUT_CHARS = 16_000;
const MAX_TRACE_HIGHLIGHT_CHARS = 48_000;
/** 连续工具/思考操作超过该阈值时默认折叠成一行汇总，避免 100+ 步长任务刷屏。 */
const AUTO_FOLD_ACTIVITY_THRESHOLD = 6;

function isEditToolName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === "edit" || lower === "write" || lower.includes("patch");
}

function extractFilePathFromArgs(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const record = args as Record<string, unknown>;
  for (const key of ["path", "file_path", "filePath"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function formatTraceArgs(args: unknown): string {
  if (args === undefined || args === null) return "（无参数）";
  try {
    const text = JSON.stringify(args, null, 2);
    return text === undefined ? String(args) : text;
  } catch {
    return String(args);
  }
}

function truncateTraceOutput(output: string): string {
  return output.length > MAX_TRACE_OUTPUT_CHARS
    ? `${output.slice(0, MAX_TRACE_OUTPUT_CHARS)}\n…（输出过长，已截断显示）`
    : output;
}

function summarizeTranscriptMetrics(
  messages: readonly ChatMessage[] | undefined,
  executions: readonly ToolExecution[] | undefined,
  delegation: DelegationProgress
): {
  toolCount: number;
  thinkingCount: number;
  noteCount: number;
  editCount: number;
  editedFiles: number;
  errorCount: number;
  status: "running" | "completed" | "error" | "aborted";
  durationText?: string;
} {
  let toolCount = 0;
  let thinkingCount = 0;
  let noteCount = 0;
  let editCount = 0;
  const editedPaths = new Set<string>();
  const execMap = new Map((executions ?? []).map((item) => [item.id, item]));
  let errorCount = 0;
  let minStart: number | undefined;
  let maxEnd: number | undefined;

  if (messages && messages.length > 0) {
    for (const msg of messages) {
      if (msg.timestamp) {
        minStart = minStart === undefined ? msg.timestamp : Math.min(minStart, msg.timestamp);
        maxEnd = maxEnd === undefined ? msg.timestamp : Math.max(maxEnd, msg.timestamp);
      }
      if (msg.role !== "assistant") continue;
      for (const block of msg.blocks) {
        if (block.type === "text" && block.text.trim()) {
          noteCount += 1;
        } else if (block.type === "thinking" && block.text.trim()) {
          thinkingCount += 1;
        } else if (block.type === "tool-call") {
          toolCount += 1;
          if (isEditToolName(block.name)) {
            editCount += 1;
            const p = extractFilePathFromArgs(block.arguments);
            if (p) editedPaths.add(p.toLowerCase());
          }
          const exec = execMap.get(block.id);
          if (exec?.status === "error") errorCount += 1;
        }
      }
    }
  }
  if (toolCount === 0 && delegation.steps.length > 0) {
    toolCount = delegation.steps.length;
    for (const step of delegation.steps) {
      if (isEditToolName(step.tool)) editCount += 1;
      if (step.status === "error") errorCount += 1;
    }
  }

  for (const exec of executions ?? []) {
    if (exec.startedAt) minStart = minStart === undefined ? exec.startedAt : Math.min(minStart, exec.startedAt);
    const end = exec.completedAt ?? exec.startedAt;
    if (end) maxEnd = maxEnd === undefined ? end : Math.max(maxEnd, end);
  }
  for (const step of delegation.steps) {
    if (step.startedAt) minStart = minStart === undefined ? step.startedAt : Math.min(minStart, step.startedAt);
    const end = step.completedAt ?? step.startedAt;
    if (end) maxEnd = maxEnd === undefined ? end : Math.max(maxEnd, end);
  }

  const hasRunningStep = delegation.steps.some((step) => step.status === "running");
  const hasAbortedStep = !hasRunningStep && delegation.steps.some((step) => step.status === "aborted");
  const status: "running" | "completed" | "error" | "aborted" = hasRunningStep
    ? "running"
    : hasAbortedStep
      ? "aborted"
      : errorCount > 0 && noteCount === 0
        ? "error"
        : "completed";

  const durationText = minStart !== undefined && maxEnd !== undefined && maxEnd >= minStart
    ? formatDuration(minStart, maxEnd)
    : undefined;

  return {
    toolCount,
    thinkingCount,
    noteCount,
    editCount,
    editedFiles: editedPaths.size || editCount,
    errorCount,
    status,
    durationText
  };
}

/**
 * 子代理完整记录主体面板（无弹窗外壳）：
 * - 直接嵌入右侧预览侧边栏 `ArtifactPreview`（原生复用拖动调宽、多 Tab、全屏、主题与壁纸毛玻璃）；
 * - 也可被 `DelegationTranscript` 弹窗复用（如团队看板）；
 * - 若该子代理仍在活跃会话中运行，自动从 store 同步最新 `delegation` 快照，实时跟进步骤进度。
 */
export function DelegationTranscriptPane({ delegation: initialDelegation, onOpenArtifact, onClose, title, subtitle, kind = "subagent", mode = "sidebar" }: {
  delegation: DelegationProgress;
  onOpenArtifact(artifact: Artifact): void;
  onClose?(): void;
  title?: string;
  subtitle?: string;
  kind?: "subagent" | "team";
  mode?: "sidebar" | "dialog";
}): ReactNode {
  const childSessionId = initialDelegation.childSessionId;
  const transcript = useDesktopStore((state) => state.transcripts[childSessionId]);
  const transcriptExecutions = useDesktopStore((state) => state.transcriptExecutions[childSessionId]);
  const transcriptError = useDesktopStore((state) => state.transcriptErrors[childSessionId]);
  const liveDelegation = useDesktopStore((state) => {
    const fromMain = state.snapshot.executions.find((item) => item.delegation?.childSessionId === childSessionId)?.delegation;
    if (fromMain) return fromMain;
    for (const pane of Object.values(state.paneStates)) {
      const hit = pane.executions.find((item) => item.delegation?.childSessionId === childSessionId)?.delegation;
      if (hit) return hit;
    }
    return undefined;
  });
  const delegation = liveDelegation ?? initialDelegation;
  const [filter, setFilter] = useState<TraceFilterKind>("all");

  const requestTranscript = useCallback(() => {
    useDesktopStore.setState((state) => {
      if (!state.transcripts[childSessionId] && !state.transcriptErrors[childSessionId] && !state.transcriptExecutions[childSessionId]) return state;
      const transcripts = { ...state.transcripts };
      delete transcripts[childSessionId];
      const transcriptExecutions = { ...state.transcriptExecutions };
      delete transcriptExecutions[childSessionId];
      const transcriptErrors = { ...state.transcriptErrors };
      delete transcriptErrors[childSessionId];
      return { transcripts, transcriptExecutions, transcriptErrors };
    });
    void window.piDesktop.send({
      type: "subagent.transcript",
      childSessionId,
      path: delegation.childSessionFile,
      ...(kind === "team" ? { kind: "team" as const } : {})
    });
  }, [childSessionId, delegation.childSessionFile, kind]);

  useEffect(() => {
    setFilter("all");
    requestTranscript();
  }, [requestTranscript]);

  const metrics = useMemo(
    () => summarizeTranscriptMetrics(transcript, transcriptExecutions, delegation),
    [transcript, transcriptExecutions, delegation]
  );

  const actorTitle = title
    ?? (delegation.subagentName
      ? delegation.subagentName
      : delegationRoleLabels[delegation.role] ?? delegation.role);

  const subtitleParts = [
    delegation.model && delegation.model.id !== "unknown" ? `${delegation.model.provider}/${delegation.model.id}` : undefined,
    delegation.backend === "codex" ? "Codex" : delegation.backend === "antigravity" ? "Antigravity" : undefined,
    delegation.thinkingLevel ? `思考 ${thinkingLevelLabels[delegation.thinkingLevel]}` : undefined
  ].filter(Boolean);

  const hasLiveFallback = Boolean(transcriptError) && delegation.steps.length > 0;
  const hasLoadedMessages = Array.isArray(transcript) && transcript.length > 0;
  // 运行中 JSONL 常先落盘首条 user 任务指令，此时尚无 assistant 工具/文字记录；
  // 若 delegation.steps 已有实时步骤，顺手在时间线下方追加实时步骤流，避免一片空白。
  const hasAssistantTrace = Boolean(transcript?.some((msg) => msg.role === "assistant" && msg.blocks.length > 0));
  const showLiveStepsAppendix = hasLoadedMessages && !hasAssistantTrace && delegation.steps.length > 0;

  return (
    <div
      className={`delegation-transcript-pane is-${mode}`}
      data-color={delegation.subagentColor ?? "slate"}
    >
      <header className="delegation-transcript-header">
        <div className="delegation-transcript-avatar" data-color={delegation.subagentColor ?? "slate"} aria-hidden="true">
          <Bot size={17} />
        </div>
        <div className="delegation-transcript-head-copy">
          <div className="delegation-transcript-title-row">
            <h2>{actorTitle}</h2>
            <span className={`delegation-transcript-status is-${metrics.status}`}>
              {metrics.status === "running"
                ? <><LoaderCircle size={11} className="spinning" />运行中</>
                : metrics.status === "aborted"
                  ? <><CircleStop size={11} />已中止</>
                  : metrics.status === "error"
                    ? <><AlertCircle size={11} />异常</>
                    : <><Check size={11} />已完成</>}
            </span>
          </div>
          <p>{subtitle ?? (subtitleParts.join(" · ") || "子代理完整记录")}</p>
        </div>
        <div className="delegation-transcript-head-actions">
          <button
            className="icon-button"
            type="button"
            title="重新读取完整记录"
            aria-label="重新读取完整记录"
            onClick={requestTranscript}
          >
            <RefreshCw size={15} />
          </button>
          {onClose && (
            <button className="icon-button" type="button" title="关闭" aria-label="关闭" onClick={onClose}>
              <X size={18} />
            </button>
          )}
        </div>
      </header>

      {(hasLoadedMessages || hasLiveFallback) && (
        <div className="delegation-transcript-toolbar">
          <div className="delegation-transcript-stats">
            {metrics.durationText && (
              <span className="delegation-stat-item">
                <span>耗时</span>
                <strong>{metrics.durationText}</strong>
              </span>
            )}
            <span className="delegation-stat-item">
              <span>工具调用</span>
              <strong>{metrics.toolCount} 次</strong>
            </span>
            {metrics.editedFiles > 0 && (
              <span className="delegation-stat-item">
                <span>文件变更</span>
                <strong>{metrics.editedFiles} 个</strong>
              </span>
            )}
            {metrics.thinkingCount > 0 && (
              <span className="delegation-stat-item">
                <span>思考</span>
                <strong>{metrics.thinkingCount} 段</strong>
              </span>
            )}
            {metrics.errorCount > 0 && (
              <span className="delegation-stat-item is-error">
                <span>报错</span>
                <strong>{metrics.errorCount} 次</strong>
              </span>
            )}
          </div>

          {hasLoadedMessages && (
            <div className="delegation-transcript-filters" role="tablist" aria-label="记录筛选">
              <button
                type="button"
                role="tab"
                aria-selected={filter === "all"}
                className={filter === "all" ? "is-active" : undefined}
                onClick={() => setFilter("all")}
              >
                全部轨迹
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === "notes"}
                className={filter === "notes" ? "is-active" : undefined}
                onClick={() => setFilter("notes")}
              >
                说明与结论<em>{metrics.noteCount}</em>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === "edits"}
                className={filter === "edits" ? "is-active" : undefined}
                onClick={() => setFilter("edits")}
              >
                文件变更<em>{metrics.editCount}</em>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === "errors"}
                className={`${filter === "errors" ? "is-active" : ""}${metrics.errorCount > 0 ? " has-errors" : ""}`.trim() || undefined}
                onClick={() => setFilter("errors")}
              >
                仅报错<em>{metrics.errorCount}</em>
              </button>
            </div>
          )}
        </div>
      )}

      <div className="delegation-transcript-body">
        {hasLiveFallback ? (
          <div className="delegation-live-fallback">
            <div className="delegation-live-banner">
              <LoaderCircle size={14} className="spinning" />
              <span>子代理仍在执行中，尚未落盘完整文本记录；以下为实时步骤，点击右上角刷新可同步最新轨迹。</span>
            </div>
            <ol className="delegation-steps">
              {delegation.steps.map((step) => (
                <li key={step.toolCallId} className={`delegation-step ${step.status}`}>
                  <span className="delegation-step-icon">
                    {step.status === "running"
                      ? <LoaderCircle size={12} className="spinning" />
                      : step.status === "aborted"
                        ? <CircleStop size={12} />
                        : step.status === "error"
                          ? <AlertCircle size={12} />
                          : <Check size={12} />}
                  </span>
                  <span className="delegation-step-label" title={step.label}>{step.label}</span>
                  {step.completedAt !== undefined && (
                    <span className="delegation-step-duration">{formatDuration(step.startedAt, step.completedAt)}</span>
                  )}
                </li>
              ))}
            </ol>
          </div>
        ) : transcriptError ? (
          <div className="delegation-transcript-placeholder"><AlertCircle size={18} /><span>{transcriptError}</span></div>
        ) : transcript === undefined ? (
          <div className="delegation-transcript-placeholder"><LoaderCircle size={18} className="spinning" /><span>正在读取子代理记录…</span></div>
        ) : transcript.length === 0 ? (
          <div className="delegation-transcript-placeholder"><span>该子代理会话没有可展示的消息。</span></div>
        ) : (
          <>
            <TranscriptTimeline
              messages={transcript}
              executions={transcriptExecutions}
              filter={filter}
              onOpenArtifact={onOpenArtifact}
            />
            {showLiveStepsAppendix && filter === "all" && (
              <div className="delegation-live-fallback is-appendix">
                <div className="delegation-live-banner">
                  <LoaderCircle size={14} className="spinning" />
                  <span>正在实时同步执行步骤（共 {delegation.steps.length} 步），完成后或点击右上角刷新可查看完整记录。</span>
                </div>
                <ol className="delegation-steps">
                  {delegation.steps.map((step) => (
                    <li key={step.toolCallId} className={`delegation-step ${step.status}`}>
                      <span className="delegation-step-icon">
                        {step.status === "running"
                          ? <LoaderCircle size={12} className="spinning" />
                          : step.status === "aborted"
                            ? <CircleStop size={12} />
                            : step.status === "error"
                              ? <AlertCircle size={12} />
                              : <Check size={12} />}
                      </span>
                      <span className="delegation-step-label" title={step.label}>{step.label}</span>
                      {step.completedAt !== undefined && (
                        <span className="delegation-step-duration">{formatDuration(step.startedAt, step.completedAt)}</span>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * 子代理完整记录弹窗包装器（供团队看板等无右侧预览栏的场景使用）。
 */
export function DelegationTranscript({ delegation, onClose, onOpenArtifact, title, subtitle, kind = "subagent" }: {
  delegation: DelegationProgress;
  onClose(): void;
  onOpenArtifact(artifact: Artifact): void;
  /** 团队看板复用同一套时间线时的标题/副标题与读取范围。 */
  title?: string;
  subtitle?: string;
  kind?: "subagent" | "team";
}): ReactNode {
  return (
    <div className="modal-backdrop permission-backdrop" onClick={onClose}>
      <div
        className="delegation-transcript-dialog"
        data-pane="settings-dialog"
        data-color={delegation.subagentColor ?? "slate"}
        role="dialog"
        aria-modal="true"
        aria-label="子代理完整记录"
        onClick={(event) => event.stopPropagation()}
      >
        <DelegationTranscriptPane
          delegation={delegation}
          onOpenArtifact={onOpenArtifact}
          onClose={onClose}
          title={title}
          subtitle={subtitle}
          kind={kind}
          mode="dialog"
        />
      </div>
    </div>
  );
}

type TraceActivityItem =
  | { kind: "tool"; key: string; id: string; name: string; label: string; summary: string; args: unknown; timestamp?: number }
  | { kind: "thinking"; key: string; text: string; preview: string; timestamp?: number };

type TraceTimelineEntry =
  | { kind: "prompt"; key: string; index: number; texts: string[]; preview: string; defaultOpen: boolean; timestamp?: number }
  | { kind: "note"; key: string; text: string; timestamp?: number }
  | { kind: "activity"; key: string; items: TraceActivityItem[]; startAt?: number; endAt?: number }
  | { kind: "extension"; key: string; texts: string[]; timestamp?: number };

function formatTraceClock(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const pad = (v: number): string => String(v).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function singleLinePreview(text: string, max = 96): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

/**
 * 把原始 ChatMessage[] 归并成干净的纵向执行时间线：
 * - 不再给每条工具调用渲染机器人头像与聊天气泡；
 * - 连续的 assistant 工具调用与思考块收拢到同一组平铺活动行（超过 6 步默认折叠为单行汇总）；
 * - 较长的初始指令默认折叠为一行摘要，进入页面即可直接看到执行脉络。
 */
export function buildTraceEntries(messages: readonly ChatMessage[]): TraceTimelineEntry[] {
  const entries: TraceTimelineEntry[] = [];
  let promptIndex = 0;

  const pushActivity = (item: TraceActivityItem): void => {
    const prev = entries[entries.length - 1];
    if (prev && prev.kind === "activity") {
      prev.items.push(item);
      if (item.timestamp) prev.endAt = item.timestamp;
    } else {
      entries.push({
        kind: "activity",
        key: `act-${item.key}`,
        items: [item],
        startAt: item.timestamp,
        endAt: item.timestamp
      });
    }
  };

  for (const message of messages) {
    if (message.role === "user") {
      const texts = message.blocks
        .filter((block): block is Extract<MessageBlock, { type: "text" }> => block.type === "text" && block.text.trim().length > 0)
        .map((block) => block.text);
      if (texts.length === 0) continue;
      const joined = texts.join("\n").trim();
      const lineCount = joined.split(/\r?\n/u).length;
      const defaultOpen = joined.length <= 160 && lineCount <= 2;
      entries.push({
        kind: "prompt",
        key: `prompt-${message.id}`,
        index: promptIndex,
        texts,
        preview: singleLinePreview(joined, 110),
        defaultOpen,
        timestamp: message.timestamp
      });
      promptIndex += 1;
      continue;
    }

    if (message.role === "extension") {
      const texts = message.blocks
        .filter((block): block is Extract<MessageBlock, { type: "text" }> => block.type === "text" && block.text.trim().length > 0)
        .map((block) => block.text);
      if (texts.length === 0) continue;
      entries.push({
        kind: "extension",
        key: `ext-${message.id}`,
        texts,
        timestamp: message.timestamp
      });
      continue;
    }

    for (let blockIndex = 0; blockIndex < message.blocks.length; blockIndex += 1) {
      const block = message.blocks[blockIndex]!;
      const blockKey = `${message.id}-${blockIndex}`;
      if (block.type === "text") {
        if (!block.text.trim()) continue;
        entries.push({
          kind: "note",
          key: `note-${blockKey}`,
          text: block.text,
          timestamp: message.timestamp
        });
      } else if (block.type === "thinking") {
        if (!block.text.trim()) continue;
        pushActivity({
          kind: "thinking",
          key: blockKey,
          text: block.text,
          preview: singleLinePreview(block.text, 88),
          timestamp: message.timestamp
        });
      } else if (block.type === "tool-call") {
        pushActivity({
          kind: "tool",
          key: blockKey,
          id: block.id,
          name: block.name,
          label: toolLabel(block.name),
          summary: toolCallRowSummary(block.name, block.arguments),
          args: block.arguments,
          timestamp: message.timestamp
        });
      }
    }
  }

  return entries;
}

function summarizeActivityGroup(
  items: readonly TraceActivityItem[],
  executionMap?: ReadonlyMap<string, ToolExecution>
): { headline: string; breakdown: string; errorCount: number } {
  const counts = new Map<string, number>();
  let toolCount = 0;
  let thinkingCount = 0;
  let errorCount = 0;
  for (const item of items) {
    if (item.kind === "tool") {
      toolCount += 1;
      counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
      if (executionMap?.get(item.id)?.status === "error") errorCount += 1;
    } else {
      thinkingCount += 1;
    }
  }
  const headlineParts: string[] = [];
  if (toolCount > 0) headlineParts.push(`${toolCount} 次操作`);
  if (thinkingCount > 0) headlineParts.push(`${thinkingCount} 段思考`);
  const topBreakdown = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([label, count]) => `${label} ${count}`)
    .join(" · ");
  return {
    headline: headlineParts.join(" · ") || `${items.length} 步`,
    breakdown: topBreakdown,
    errorCount
  };
}

function renderToolIcon(name: string): ReactNode {
  const lower = name.toLowerCase();
  if (lower.includes("bash") || lower.includes("shell") || lower.includes("exec") || lower.includes("ssh") || lower.includes("terminal")) {
    return <Terminal size={13} />;
  }
  if (lower.includes("edit") || lower.includes("patch") || lower.includes("write")) {
    return <FilePenLine size={13} />;
  }
  if (lower.includes("read") || lower.includes("file") || lower.includes("ls") || lower.includes("list")) {
    return <FileText size={13} />;
  }
  if (lower.includes("grep") || lower.includes("find") || lower.includes("search") || lower.includes("glob")) {
    return <Search size={13} />;
  }
  if (lower.includes("browser") || lower.includes("web") || lower.includes("http") || lower.includes("fetch")) {
    return <Globe size={13} />;
  }
  if (lower.includes("delegate") || lower.includes("agent") || lower.includes("team")) {
    return <Bot size={13} />;
  }
  return <Wrench size={13} />;
}

/** 仅在点击展开单条工具时才挂载的详情内容（Diff / 代码块 / 参数 / 输出），闭合态零开销。 */
function TraceToolDetail({ item, execution }: { item: Extract<TraceActivityItem, { kind: "tool" }>; execution?: ToolExecution }): ReactNode {
  const args = execution?.args ?? item.args;
  const editPreview = useMemo(() => (item.name === "edit" ? parseEditCallArgs(args) : undefined), [item.name, args]);
  const writePreview = useMemo(() => (item.name === "write" ? parseWriteCallArgs(args) : undefined), [item.name, args]);
  const readPreview = useMemo(() => (item.name === "read" ? parseReadCallArgs(args) : undefined), [item.name, args]);
  const delegatePreview = useMemo(() => (item.name === "delegate_agent" ? parseDelegateCallArgs(args) : undefined), [item.name, args]);
  const editDiffs = useMemo(() => (editPreview ? buildEditDiffs(editPreview.edits) : undefined), [editPreview]);
  const patch = execution?.status === "completed" ? execution.patch : undefined;
  const writeContent = writePreview && writePreview.content.length <= MAX_TRACE_HIGHLIGHT_CHARS ? writePreview.content : undefined;
  const readContent = execution?.status === "completed" && readPreview && execution.output && execution.output.length <= MAX_TRACE_HIGHLIGHT_CHARS ? execution.output : undefined;
  const isError = execution?.status === "error";

  return (
    <div className="trace-tool-detail">
      {editPreview && (
        <div className="trace-tool-section">
          <span className="trace-tool-section-title">
            代码变更{editPreview.path ? ` · ${compactPath(editPreview.path)}` : ""}（{editPreview.edits.length} 处）
          </span>
          <div className="action-timeline-call-diff-scroll">
            {patch ? (
              <DiffView patch={patch} />
            ) : (
              editDiffs?.map((block, index) => (
                <div className="action-timeline-edit-block" key={index}>
                  {editDiffs.length > 1 && <span className="action-timeline-edit-block-label">变更 {index + 1}</span>}
                  {block.lines ? (
                    <pre className="diff-view">
                      {block.lines.map((line, lineIndex) => (
                        <span className={line.type === "context" ? "diff-context" : `diff-${line.type}`} key={lineIndex}>
                          {line.text || " "}{"\n"}
                        </span>
                      ))}
                    </pre>
                  ) : (
                    <pre className="trace-tool-code">…（变更区域过长，请查看参数）</pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {writePreview && (
        <div className="trace-tool-section">
          <span className="trace-tool-section-title">
            写入内容{writePreview.path ? ` · ${compactPath(writePreview.path)}` : ""}（{writePreview.content.length} 字符）
          </span>
          {writeContent ? (
            <CodeBlock language={languageFromPath(writePreview.path) ?? ""} code={writeContent} />
          ) : (
            <pre className="trace-tool-code">{truncateTraceOutput(writePreview.content)}</pre>
          )}
        </div>
      )}

      <div className="trace-tool-section">
        <span className="trace-tool-section-title">调用参数</span>
        <pre className="trace-tool-code">
          {editPreview
            ? editArgsSummary(editPreview)
            : writePreview
              ? writeArgsSummary(writePreview)
              : delegatePreview
                ? delegateArgsSummary(delegatePreview)
                : formatTraceArgs(args)}
        </pre>
      </div>

      {execution && (
        <div className="trace-tool-section">
          <span className="trace-tool-section-title">{isError ? "错误输出" : "执行输出"}</span>
          {execution.output ? (
            readContent ? (
              <CodeBlock language={languageFromPath(readPreview?.path) ?? ""} code={readContent} />
            ) : (
              <pre className={`trace-tool-code${isError ? " is-error" : ""}`}>{truncateTraceOutput(execution.output)}</pre>
            )
          ) : (
            <span className="trace-tool-empty">{execution.status === "running" ? "运行中…" : "（无输出）"}</span>
          )}
        </div>
      )}
    </div>
  );
}

/** 单条工具轨迹行：无 execution 且无参数时保持纯静态行；否则支持点击原地懒展开详情。 */
function TraceToolRow({
  item,
  execution,
  defaultOpen = false
}: {
  item: Extract<TraceActivityItem, { kind: "tool" }>;
  execution?: ToolExecution;
  defaultOpen?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(defaultOpen);
  const expandable = Boolean(execution || (item.args !== undefined && item.args !== null));
  const status = execution?.status;
  const duration = execution && execution.completedAt !== undefined
    ? formatDuration(execution.startedAt, execution.completedAt)
    : undefined;

  if (!expandable) {
    return (
      <div className="delegation-transcript-tool">
        <span className="trace-tool-icon" aria-hidden="true">{renderToolIcon(item.name)}</span>
        <strong>{item.label}</strong>
        {item.summary ? <span title={item.summary}>{item.summary}</span> : null}
      </div>
    );
  }

  return (
    <div className={`trace-tool-item${status ? ` is-${status}` : ""}${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="delegation-transcript-tool is-interactive"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight size={12} className="trace-chevron" />
        {status && (
          <span className={`trace-tool-status is-${status}`} aria-hidden="true">
            {status === "running"
              ? <LoaderCircle size={12} className="spinning" />
              : status === "error"
                ? <AlertCircle size={12} />
                : status === "aborted"
                  ? <CircleStop size={12} />
                  : <Check size={12} />}
          </span>
        )}
        <span className="trace-tool-icon" aria-hidden="true">{renderToolIcon(item.name)}</span>
        <strong>{item.label}</strong>
        {item.summary ? <span className="trace-tool-summary" title={item.summary}>{item.summary}</span> : <span className="trace-tool-summary" />}
        {status === "error" && <em className="trace-tool-error-badge">失败</em>}
        {duration && <time className="trace-tool-duration">{duration}</time>}
      </button>
      {open && <TraceToolDetail item={item} execution={execution} />}
    </div>
  );
}

function ActivityRows({
  items,
  executionMap,
  autoExpandErrors = false
}: {
  items: readonly TraceActivityItem[];
  executionMap?: ReadonlyMap<string, ToolExecution>;
  autoExpandErrors?: boolean;
}): ReactNode {
  return (
    <div className="trace-activity-rows">
      {items.map((item) =>
        item.kind === "tool" ? (
          <TraceToolRow
            key={item.key}
            item={item}
            execution={executionMap?.get(item.id)}
            defaultOpen={autoExpandErrors && executionMap?.get(item.id)?.status === "error"}
          />
        ) : (
          <details className="delegation-transcript-thinking" key={item.key}>
            <summary>
              <ChevronRight size={12} className="trace-chevron" />
              <Sparkles size={12} className="trace-thinking-icon" />
              <span className="trace-thinking-label">思考过程</span>
              {item.preview ? <em className="trace-thinking-preview">{item.preview}</em> : null}
            </summary>
            <pre>{item.text}</pre>
          </details>
        )
      )}
    </div>
  );
}

/** 自动折叠的工具组：未展开时不渲染内部 ActivityRows，超长任务打开弹窗保持秒开。 */
function FoldedActivityGroup({
  items,
  executionMap,
  headline,
  breakdown,
  errorCount,
  timeRange,
  forceOpen
}: {
  items: readonly TraceActivityItem[];
  executionMap?: ReadonlyMap<string, ToolExecution>;
  headline: string;
  breakdown: string;
  errorCount: number;
  timeRange: string;
  forceOpen: boolean;
}): ReactNode {
  const [open, setOpen] = useState(forceOpen);
  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);

  return (
    <details
      className="trace-activity-fold"
      open={open}
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="trace-activity-fold-head">
        <ChevronRight size={12} className="trace-chevron" />
        <strong>{headline}</strong>
        {errorCount > 0 && <span className="trace-activity-error-pill">{errorCount} 个失败</span>}
        {breakdown ? <span className="trace-activity-breakdown">{breakdown}</span> : null}
        {timeRange ? <time className="trace-clock">{timeRange}</time> : null}
      </summary>
      {open && (
        <div className="trace-activity-fold-body">
          <ActivityRows items={items} executionMap={executionMap} autoExpandErrors={forceOpen} />
        </div>
      )}
    </details>
  );
}

export const TranscriptTimeline = memo(function TranscriptTimeline({
  messages,
  executions,
  filter = "all",
  onOpenArtifact
}: {
  messages: ChatMessage[];
  executions?: readonly ToolExecution[];
  filter?: TraceFilterKind;
  onOpenArtifact(artifact: Artifact): void;
}): ReactNode {
  const entries = useMemo(() => buildTraceEntries(messages), [messages]);
  const executionMap = useMemo(
    () => (executions && executions.length > 0 ? new Map(executions.map((item) => [item.id, item])) : undefined),
    [executions]
  );

  // 定位最后一条助手文字输出，有实际执行过程时将它高亮为「最终交付汇报」。
  const lastNoteKey = useMemo(() => {
    const hasActivity = entries.some((entry) => entry.kind === "activity");
    if (!hasActivity) return undefined;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i]!.kind === "note") return entries[i]!.key;
    }
    return undefined;
  }, [entries]);

  const filteredEntries = useMemo(() => {
    if (filter === "all") return entries;
    const result: TraceTimelineEntry[] = [];
    for (const entry of entries) {
      if (filter === "notes") {
        if (entry.kind === "note") result.push(entry);
        continue;
      }
      if (entry.kind !== "activity") continue;
      const items = entry.items.filter((item) => {
        if (item.kind !== "tool") return false;
        if (filter === "edits") return isEditToolName(item.name);
        if (filter === "errors") return executionMap?.get(item.id)?.status === "error";
        return true;
      });
      if (items.length > 0) result.push({ ...entry, items });
    }
    return result;
  }, [entries, filter, executionMap]);

  if (filteredEntries.length === 0) {
    const emptyLabel = filter === "errors"
      ? "本次执行没有报错记录。"
      : filter === "edits"
        ? "本次执行没有文件编辑或写入操作。"
        : filter === "notes"
          ? "暂无文字说明或汇报。"
          : "没有可展示的执行记录。";
    return <div className="delegation-transcript-filter-empty">{emptyLabel}</div>;
  }

  return (
    <div className="delegation-transcript-timeline">
      {filteredEntries.map((entry) => {
        if (entry.kind === "prompt") {
          const clock = formatTraceClock(entry.timestamp);
          return (
            <div className="trace-node prompt" key={entry.key}>
              <span className="trace-rail-dot muted" aria-hidden="true" />
              <details className="trace-prompt-card" open={entry.defaultOpen}>
                <summary className="trace-prompt-head">
                  <ChevronRight size={12} className="trace-chevron" />
                  <strong>{entry.index === 0 ? "任务指令" : "补充指令"}</strong>
                  {entry.preview ? <span className="trace-prompt-preview">{entry.preview}</span> : null}
                  {clock ? <time className="trace-clock">{clock}</time> : null}
                </summary>
                <div className="trace-prompt-body">
                  {entry.texts.map((text, idx) => (
                    <RichContent key={`${entry.key}-${idx}`} streaming={false} artifactPrefix={`delegation-${entry.key}-${idx}`} onOpenArtifact={onOpenArtifact}>
                      {text}
                    </RichContent>
                  ))}
                </div>
              </details>
            </div>
          );
        }

        if (entry.kind === "note") {
          const clock = formatTraceClock(entry.timestamp);
          const isFinal = entry.key === lastNoteKey;
          return (
            <div className={`trace-node note${isFinal ? " is-final" : ""}`} key={entry.key}>
              <span className={`trace-rail-dot ${isFinal ? "final" : "primary"}`} aria-hidden="true" />
              <div className={`trace-note-content${isFinal ? " is-final" : ""}`}>
                {isFinal ? (
                  <div className="trace-final-head">
                    <span className="trace-final-badge"><Check size={12} />最终交付汇报</span>
                    {clock ? <time className="trace-clock">{clock}</time> : null}
                  </div>
                ) : (
                  clock ? <time className="trace-clock trace-note-clock">{clock}</time> : null
                )}
                <div className="trace-prose">
                  <RichContent streaming={false} artifactPrefix={`delegation-${entry.key}`} onOpenArtifact={onOpenArtifact}>
                    {entry.text}
                  </RichContent>
                </div>
              </div>
            </div>
          );
        }

        if (entry.kind === "extension") {
          const clock = formatTraceClock(entry.timestamp);
          return (
            <div className="trace-node extension" key={entry.key}>
              <span className="trace-rail-dot muted" aria-hidden="true" />
              <div className="trace-extension-line">
                {clock ? <time className="trace-clock">{clock}</time> : null}
                <div className="trace-prose muted">
                  {entry.texts.map((text, idx) => (
                    <RichContent key={`${entry.key}-${idx}`} streaming={false} artifactPrefix={`delegation-${entry.key}-${idx}`} onOpenArtifact={onOpenArtifact}>
                      {text}
                    </RichContent>
                  ))}
                </div>
              </div>
            </div>
          );
        }

        // 连续工具调用与思考块合并为一组平铺活动流
        const forceOpen = filter === "edits" || filter === "errors";
        const shouldFold = !forceOpen && entry.items.length > AUTO_FOLD_ACTIVITY_THRESHOLD;
        const { headline, breakdown, errorCount } = summarizeActivityGroup(entry.items, executionMap);
        const startClock = formatTraceClock(entry.startAt);
        const endClock = formatTraceClock(entry.endAt);
        const timeRange = startClock && endClock && startClock !== endClock ? `${startClock} – ${endClock}` : startClock;

        return (
          <div className="trace-node activity" key={entry.key}>
            <span className={`trace-rail-dot ${errorCount > 0 ? "error" : "ring"}`} aria-hidden="true" />
            {shouldFold ? (
              <FoldedActivityGroup
                items={entry.items}
                executionMap={executionMap}
                headline={headline}
                breakdown={breakdown}
                errorCount={errorCount}
                timeRange={timeRange}
                forceOpen={false}
              />
            ) : (
              <div className="trace-activity-card">
                <ActivityRows items={entry.items} executionMap={executionMap} autoExpandErrors={filter === "errors"} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

/** 工具调用行的紧凑摘要：delegate_agent 用 goal 首行，路径型工具用 path，命令型用命令文本。 */
function toolCallRowSummary(name: string, args: unknown): string {
  if (name === "delegate_agent") {
    const preview = parseDelegateCallArgs(args);
    if (preview) {
      const actor = preview.subagent ?? delegationRoleLabels[preview.role as DelegationRole] ?? preview.role;
      return `委派${actor}：${preview.goal}`;
    }
  }
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const pathVal = typeof record.path === "string"
    ? record.path
    : typeof record.file_path === "string"
      ? record.file_path
      : typeof record.filePath === "string"
        ? record.filePath
        : undefined;
  if (pathVal) return pathVal;
  const cmdVal = typeof record.command === "string"
    ? record.command
    : typeof record.cmd === "string"
      ? record.cmd
      : undefined;
  if (cmdVal) return cmdVal.length > 100 ? `${cmdVal.slice(0, 99)}…` : cmdVal;
  const queryVal = typeof record.pattern === "string"
    ? record.pattern
    : typeof record.query === "string"
      ? record.query
      : typeof record.url === "string"
        ? record.url
        : undefined;
  if (queryVal) return queryVal.length > 90 ? `${queryVal.slice(0, 89)}…` : queryVal;
  return "";
}
