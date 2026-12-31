import {
  AlertCircle,
  AppWindow,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Computer,
  Copy,
  ChevronDown,
  CircleStop,
  CodeXml,
  ExternalLink,
  File,
  FileDiff,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Globe2,
  Hammer,
  Image as ImageIcon,
  Layers,
  LoaderCircle,
  Maximize2,
  MessageCircle,
  MessageSquarePlus,
  PackageOpen,
  Paperclip,
  Pencil,
  Play,
  Plus,
  Puzzle,
  Quote,
  RefreshCw,
  Server,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  Users,
  Workflow,
  X,
  Zap,
  ClipboardList,
  History
} from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  AccessMode,
  AttachmentImportOutcome,
  AutomationDeliverableFile,
  AutomationRunRecord,
  ChatMessage,
  DelegationProgress,
  MemoryEntry,
  PromptAttachment,
  QueuedMessage,
  RuntimeCommand,
  RuntimeSnapshot,
  SessionForkInfo,
  SessionPaneSnapshot,
  SessionRunStatus,
  SessionSummary,
  SlashInvocation,
  TextAttachment,
  ThinkingLevel,
  ToolExecution,
  TurnTiming,
  WorkspaceFileSearchEntry
} from "../../shared/protocol";
import { extensionCalloutTitle, sessionRunStatusLabels, thinkingLevelLabels, toolLabel } from "../../shared/locale";
import { THINKING_LEVELS, thinkingLevelDraftFrom, thinkingLevelMapFromDraft, thinkingLevelMenu, type ThinkingLevelDraft } from "../../shared/thinking-levels";
import { CodeBlock, RichContent } from "./components/RichContent";
import { DelegationMissionCard, DelegationParallelDeck, type DelegationCardItem } from "./components/DelegationCard";
import { ContextMenu, type ContextMenuItem } from "./components/ContextMenu";
import { FileTypeIcon, fileExtensionBadge } from "./components/FileTypeIcon";
import { ImageLightbox, type LightboxImage } from "./components/ImageLightbox";
import { TextAttachmentModal, type TextAttachmentModalTarget } from "./components/TextAttachmentModal";
import { SshBatchCallCard, parseSshBatchToolArgs } from "./components/SshBatchCallCard";
import { ModelMenu } from "./components/ModelMenu";
import { QuestionPanel } from "./components/QuestionPanel";
import { useFileContextMenu } from "./lib/use-file-context-menu";
import { compactPath, formatDuration, type Artifact } from "./lib/content";
import { formatDateDividerLabel, formatFullDateTime, formatMessageClock, shouldShowDateDivider } from "./lib/message-time";
import { contextUsageCacheLabel, contextUsagePercentLabel, contextUsageTone, contextUsageTooltip, formatTokenCount } from "./lib/context-usage";
import { speedStatsGroups } from "./lib/speed-stats-format";
import {
  actionTimelineSegments,
  actionTimelineStats,
  formatProcessDuration,
  isActiveTurnAssistantMessage,
  latestTurnAssistantIndex,
  type ActionTimelineSegment
} from "./lib/action-timeline";
import { artifactKindForPath, changedFilesForMessage, type ReplyChangedFile } from "./lib/changed-files";
import { createAssistantMessageGrouper } from "./lib/chat-layout";
import { createMessageExecutionSubsetter, EMPTY_EXECUTIONS } from "./lib/message-executions";
import { commandErrorTargetsPane, localTurnDeadline, localTurnForPane, type LocalTurn } from "./lib/local-turn";
import { buildTurnSummaries, type TurnSummary } from "./lib/turn-summary";
import { TIMELINE_LIVE_MARGIN, TIMELINE_WINDOW_MIN_MESSAGES, createTimelineObserver, estimateMessageHeight, placeholderHeightFor, shouldRenderLive, type TimelineObserver } from "./lib/timeline-window";
import { followTimelineBottom } from "./lib/timeline-scroll";
import { ComposerInlineEditor, type ActiveInlineToken, type AttachmentChipVisual, type ComposerInlineEditorHandle } from "./components/ComposerInlineEditor";
import {
  collectInlineAttachmentIds,
  composerChipFromMention,
  composerSegmentsHaveCommand,
  composerSegmentsHaveInvocation,
  createComposerChipId,
  deserializeComposerDraft,
  hasComposerSegmentsContent,
  messageToComposerSegments,
  serializeComposerDraft,
  serializeComposerSegments,
  tokenizeUserMessageInline,
  type ComposerChip,
  type ComposerSegment,
  type MessageToSegmentsRestoreContext,
  type UserMessageInlinePart
} from "./lib/composer-inline";
import { derivePastedTextTitle, formatPastedTextBadge, shouldFoldPastedText } from "../../shared/pasted-text";
import { findRevealMessage, findRevealTurnKey } from "./lib/reveal";
import { buildEditDiffs, delegateArgsSummary, editArgsSummary, languageFromPath, parseDelegateCallArgs, parseEditCallArgs, parseReadCallArgs, parseWriteCallArgs, toolCallTargetSummary, writeArgsSummary, type EditCallPreview, type EditDiffBlock, type WriteCallPreview } from "./lib/tool-call-preview";
import {
  cleanAttachmentDisplayName,
  extractFileAttachmentsBlock,
  formatQueuedMessageDisplay,
  isImageOnlyQueuePlaceholder,
  parseBrowserPickText,
  parsePreviewSelectionText,
  parseQueuedMessageForEdit,
  type NormalizedFileAttachment,
  type NormalizedPastedTextAttachment
} from "../../shared/user-message-display";
import {
  composePanelContextSubmission,
  parsePanelContextMessage,
  type PanelContextCapsule
} from "../../shared/panel";
import {
  composeGalleryDevSubmission,
  GALLERY_KIND_LABELS,
  parseGalleryDevMessage,
  type GalleryDevContextChip
} from "../../shared/gallery";
import { DiffView } from "./components/DiffView";
import { BrandMark } from "./components/BrandMark";
import { TurnMinimap } from "./components/TurnMinimap";
import { shareElementAsImage } from "./lib/share-image";
import { automationTaskIdFromOutput, parseAutomationCreateArgs } from "./lib/automation-call-preview";
import { matchSkillSlashQuery, parseRawSkillCommand } from "./lib/skill-slash";
import { AUTOMATION_LAST_RUN_LABEL, formatElapsed, formatShortTime } from "./lib/automation-task-view";
import { formatAutomationSchedule, parseScheduledReminderText } from "../../shared/automation";
import {
  PERSONAL_BUILTIN_AGENT_ID,
  parsePersonalTaskCallbackText,
  resolvePersonalAvatar,
  resolvePersonalDisplayName,
  type ParsedPersonalTaskCallback
} from "../../shared/personal";
import {
  buildPersonalMentionMenuGroups,
  detectLeadingDirectMentionAgent,
  parsePersonalDirectMention,
  resolveDirectMentionWorkspaceWithReason,
  type KnownWorkspaceCandidate,
  type PersonalMentionCandidates,
  type PersonalMentionMenuItem
} from "../../shared/personal-mention";
import { isAutomationSessionSummary, isBackgroundAutomationRun } from "../../shared/session-origin";
import { AgentAvatar } from "./components/AgentAvatar";
import { selectableCatalogModels } from "./lib/model-list";
import { currentQuestionRequest, useDesktopStore } from "./store";
import { committedAppearance } from "./lib/appearance-commit";
import { PanelDock } from "./PanelDock";
import { TeamStrip } from "./components/TeamStrip";
import { TeamBoard } from "./components/TeamBoard";

const accessModeOptions: readonly { value: AccessMode; label: string }[] = [
  { value: "read-only", label: "只读" },
  { value: "ask", label: "每次询问" },
  { value: "workspace", label: "工作区访问" },
  { value: "full", label: "完全访问" }
];
const accessModeDescriptions: Record<AccessMode, string> = {
  "read-only": "只允许读取，不执行修改和命令",
  ask: "危险操作执行前逐次询问",
  workspace: "工作区内文件写入自动允许",
  full: "自动允许全部工具操作"
};

/** 会话级指令（/compact、/plan、/computer）——发送时附加格子 sessionId 定位目标会话。 */
type SessionTargetCommand = Extract<RuntimeCommand, { type: "session.compact" } | { type: "session.planMode" } | { type: "session.computerMode" } | { type: "session.teamMode" }>;

type SlashCommand = {
  trigger: string;
  label: string;
  description: string;
} & (
  | { kind: "skill"; skillName: string; skillSlug?: string }
  | { kind: "command"; command: SessionTargetCommand }
  | { kind: "custom"; commandName: string }
  | { kind: "new" }
);

/**
 * 会话区数据源：单窗口/焦点格直接复用主快照（RuntimeSnapshot 是
 * SessionPaneSnapshot 的超集），分屏中 parked 的格子读取 store.paneStates。
 */
export type PaneConversationData = RuntimeSnapshot | SessionPaneSnapshot;

const emptyPaneData: SessionPaneSnapshot = {
  thinkingLevel: "medium",
  busy: false,
  status: "",
  queuedMessages: [],
  messages: [],
  executions: [],
  readOnlyReason: undefined
};

/** 切会话后「钉底窗口」的最长时长（ms）：期间内容还在长就继续钉，用户上滚即中止。 */
const BOTTOM_HOLD_MAX_MS = 5000;
/** 高度连续这么多帧不变 ⇒ 布局已定，钉底窗口提前收工（正常会话 4 帧内退出）。 */
const BOTTOM_HOLD_STABLE_FRAMES = 3;

function timelineEntryCacheKey(sessionId: string | undefined, entryKey: string): string {
  return `${sessionId ?? ""}::${entryKey}`;
}

function usePaneData(sessionId: string | undefined): PaneConversationData {
  const selector = useCallback((state: { snapshot: RuntimeSnapshot; paneStates: Record<string, SessionPaneSnapshot>; parkedPanels: Record<string, SessionPaneSnapshot> }): PaneConversationData => {
    if (sessionId === undefined || state.snapshot.sessionId === sessionId) return state.snapshot;
    if (state.paneStates[sessionId]) return state.paneStates[sessionId];
    // 焦点刚切走：该会话最近一份完整快照在 parkedPanels 里，主进程的
    // session.state 水合帧到达前先用它渲染（零闪烁）。多槽：三分屏里非
    // “上一任”的格子也能兜住，不会被误渲染成“正在载入会话”。
    if (state.parkedPanels[sessionId]) return state.parkedPanels[sessionId];
    return emptyPaneData;
  }, [sessionId]);
  return useDesktopStore(selector);
}

/** App 层主动写入输入框的通道（浏览器元素选择 / HTML 动作回填），路由到焦点格。 */
export interface PaneComposerApi {
  focus(): void;
  /** 在草稿末尾追加文本块；已选 Skill/编辑态一并复位。 */
  insertText(text: string): void;
  /** 挂载「继续开发」作品上下文芯片（不往输入框灌大段文本，保留正文给用户打字）。 */
  attachGalleryContext?(context: GalleryDevContextChip): void;
  /** 挂载项目微应用发送的结构化上下文胶囊（最多 5 条，发送时自动拼装为可折叠上下文块）。 */
  attachPanelCapsule?(capsule: Omit<PanelContextCapsule, "id">): void;
  /** 选中指定 Skill chip 并可选预填提示词（供设置页「新建/优化 Skill」等入口跳转使用）。 */
  selectSkill(skillName: string, prompt?: string): void;
  /** 追加附件（去重 + 5 个上限），供文件树「添加到聊天」等 App 层入口使用。 */
  addAttachments(attachments: PromptAttachment[]): void;
  /** 将指定用户消息回填至输入框（供「分叉改问」新分支预填原问题与附件）。 */
  prefillFromMessage?(message: ChatMessage): void;
  /**
   * 跨工作区附件：侧栏文件树能浏览任意工作区的文件，来源工作区可以不是本格会话的工作区。
   * 由本格按自己的 `data.workspace` 走主进程导入（工作区外的复制进来），App 层不用关心归属。
   */
  addWorkspaceFiles(files: Array<{ workspace: string; relativePath: string }>): void;
}

/** 会话级草稿存取（App 层 Map 持有，格子 remount 后恢复）。 */
export interface PaneDraftStore {
  load(sessionId: string): string | undefined;
  save(sessionId: string, text: string): void;
}

interface ComposerAttachmentEntry {
  id: string;
  attachment: PromptAttachment;
}

let composerAttachmentIdSeq = 0;

function nextComposerAttachmentId(prefix = "att"): string {
  composerAttachmentIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${composerAttachmentIdSeq}`;
}

function disambiguateAttachmentName(name: string, usedNames: ReadonlySet<string>, kind: PromptAttachment["kind"]): string {
  if (!usedNames.has(name)) return name;
  if (kind === "image") {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let n = 2;
    while (usedNames.has(`${stem}-${n}${ext}`)) n += 1;
    return `${stem}-${n}${ext}`;
  }
  let n = 2;
  while (usedNames.has(`${name} (${n})`)) n += 1;
  return `${name} (${n})`;
}

function attachmentKey(attachment: PromptAttachment): string {
  if (attachment.kind === "text") return `text:${attachment.id}`;
  if (attachment.kind === "file") return attachment.relativePath;
  return attachment.relativePath ? `image:${attachment.relativePath}` : `${attachment.name}:${attachment.size}:${attachment.data.slice(0, 64)}`;
}

function composerChipFromAttachmentEntry(entry: ComposerAttachmentEntry): ComposerChip {
  const { attachment } = entry;
  if (attachment.kind === "text") {
    return {
      kind: "attachment",
      attachmentId: entry.id,
      attachmentKind: "text",
      name: attachment.name,
      badge: formatPastedTextBadge(attachment.content)
    };
  }
  if (attachment.kind === "image") {
    return {
      kind: "attachment",
      attachmentId: entry.id,
      attachmentKind: "image",
      name: attachment.name
    };
  }
  return {
    kind: "attachment",
    attachmentId: entry.id,
    attachmentKind: "file",
    name: attachment.name,
    relativePath: attachment.relativePath
  };
}

function messageText(message: ChatMessage): string {
  return message.blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

/** 流式期间把「缩略导航摘要」降到 2fps：turns 数组每帧重建会带着整列缩略块重渲染。 */
function useThrottledValue<T>(value: T, intervalMs: number, active: boolean): T {
  const [shown, setShown] = useState(value);
  const valueRef = useRef(value);
  valueRef.current = value;
  const lastRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!active) {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
        timerRef.current = undefined;
      }
      lastRef.current = Date.now();
      setShown(value);
      return;
    }
    const now = Date.now();
    if (now - lastRef.current >= intervalMs) {
      lastRef.current = now;
      setShown(value);
      return;
    }
    if (timerRef.current !== undefined) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      lastRef.current = Date.now();
      setShown(valueRef.current);
    }, intervalMs - (now - lastRef.current));
  }, [value, active, intervalMs]);
  useEffect(() => () => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
  }, []);
  return shown;
}

function useElapsedNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      setNow(Date.now());
      return;
    }
    const update = (): void => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

export function TimingMeta({ timing }: { timing: TurnTiming }): ReactNode {
  // 计时下沉（2026-09-25）：时钟挂在本组件，而不是整格 ConversationPane。
  // 原先 Pane 持有 now，导致流式期间整格每 100ms 重渲染一次（与 50ms 的流式帧
  // 叠成 ~30 次/秒）；现在只有「还在计时」的这几个叶子组件自己走时钟。
  // completedAt 已存在时 active=false，时钟自动停摆。
  const now = useElapsedNow(timing.completedAt === undefined);
  const completedAt = timing.completedAt ?? now;
  return (
    <div className="message-timing" aria-label="回答耗时与总耗时">
      <span>回答耗时 {timing.answerStartedAt === undefined ? "等待输出" : formatDuration(timing.answerStartedAt, completedAt)}</span>
      <span>总耗时 {formatDuration(timing.startedAt, completedAt)}</span>
    </div>
  );
}

/** 分屏头部状态行里的「已耗时」──同样自己持钟，不把整格 Pane 卷进 10fps 重渲染。 */
function ElapsedText({ startedAt, active }: { startedAt: number; active: boolean }): ReactNode {
  const now = useElapsedNow(active);
  return <>{formatDuration(startedAt, now)}</>;
}

function PendingResponse({ label, timing, assistantName, assistantAvatar }: { label: string; timing?: TurnTiming; assistantName?: string; assistantAvatar?: string }): ReactNode {
  return (
    <article className="message message-assistant pending-response" data-role="assistant">
      <AgentAvatar name={assistantName} avatar={assistantAvatar} className="message-avatar pi-avatar" part="avatar" />
      <div className="message-body message-bubble pending-response-body" data-part="bubble">
        <div className="response-progress pending-pill">
          <span className="progress-pulse-dot" aria-hidden="true" />
          <LoaderCircle size={13} className="spinning" />
          <span>{label}</span>
        </div>
      </div>
      {timing && <TimingMeta timing={timing} />}
    </article>
  );
}

const CALLBACK_DELIVERABLE_FOLD_LIMIT = 4;

/**
 * 总控模式后台任务回报的轻量胶囊视图：
 * - 默认收起为单行胶囊（状态图标 + 后台回报标签 + 任务名 + 助手/耗时/文件数），
 *   不顶着「我」头像刷屏，也保留上下两轮总控发言的视觉边界；
 * - 若本次回报包含交付物（文件 / 预览链接），直接在胶囊下方露出可点击交付物条，
 *   单击在总控右侧原地预览、支持看 Diff 与右键系统打开，无需跳离总控主线；
 * - 支持一键「报告」原地展开后台助手的完整 Markdown 最终输出。
 */
function TaskCallbackCapsule({
  callback,
  timestamp,
  onOpenFile,
  onOpenFileDiff,
  onOpenRunReport,
  onOpenDeliverableUrl,
  onOpenAutomationWorkbench
}: {
  callback: ParsedPersonalTaskCallback;
  timestamp?: number;
  onOpenFile?(relativePath: string, workspace?: string): void;
  onOpenFileDiff?(workspace: string, relativePath: string): void;
  onOpenRunReport?(run: AutomationRunRecord): void;
  onOpenDeliverableUrl?(url: string): void;
  onOpenAutomationWorkbench?(options?: { tab?: "overview" | "tasks" | "runs"; taskId?: string; highlight?: { runId: string; at: number } }): void;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const [filesExpanded, setFilesExpanded] = useState(false);
  const { fileMenu, closeFileMenu, openFileMenu } = useFileContextMenu();
  const automationRuns = useDesktopStore((state) => state.automationRuns);

  const runById = useMemo(() => {
    const map = new Map<string, AutomationRunRecord>();
    for (const run of automationRuns) map.set(run.id, run);
    return map;
  }, [automationRuns]);

  const matchedRun = callback.runId ? runById.get(callback.runId) : undefined;
  const statusIcon = callback.status === "ok"
    ? <CheckCircle2 size={13} className="task-callback-status-icon is-ok" />
    : callback.status === "aborted"
      ? <CircleStop size={13} className="task-callback-status-icon is-aborted" />
      : <AlertCircle size={13} className="task-callback-status-icon is-error" />;
  const isBatch = Boolean(callback.batchKind);
  const batchItems = callback.batchItems ?? [];

  // 聚合可直接预览的交付物列表（单任务直接取 run / callback；批量任务汇总各子 run 交付物）
  const stripItems = useMemo(() => {
    const entries: Array<
      | { kind: "file"; key: string; file: AutomationDeliverableFile; workspace?: string; taskName?: string }
      | { kind: "url"; key: string; url: string; taskName?: string }
    > = [];
    const seen = new Set<string>();
    if (isBatch) {
      for (const item of batchItems) {
        const subRun = item.runId ? runById.get(item.runId) : undefined;
        if (!subRun) continue;
        for (const url of subRun.deliverables ?? []) {
          const key = `url:${url.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          entries.push({ kind: "url", key, url, taskName: item.taskName });
        }
        for (const file of subRun.changedFiles ?? []) {
          const key = `file:${(subRun.workspace ?? "").toLowerCase()}::${file.path.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          entries.push({ kind: "file", key, file, workspace: subRun.workspace, taskName: item.taskName });
        }
      }
      return entries;
    }
    const effectiveWorkspace = matchedRun?.workspace ?? callback.workspacePath;
    for (const url of matchedRun?.deliverables ?? []) {
      const key = `url:${url.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ kind: "url", key, url });
    }
    const files: AutomationDeliverableFile[] = matchedRun?.changedFiles?.length
      ? matchedRun.changedFiles
      : (callback.changedFiles ?? []).map((path) => ({ path, status: "modified" as const }));
    for (const file of files) {
      const key = `file:${(effectiveWorkspace ?? "").toLowerCase()}::${file.path.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ kind: "file", key, file, workspace: effectiveWorkspace });
    }
    return entries;
  }, [isBatch, batchItems, runById, matchedRun, callback.workspacePath, callback.changedFiles]);

  const metaParts: string[] = [];
  if (isBatch) {
    if (batchItems.length > 0) metaParts.push(`${batchItems.length} 项明细`);
    if (callback.batchRunningCount) metaParts.push(`${callback.batchRunningCount} 运行中`);
    if (callback.batchQueuedCount) metaParts.push(`${callback.batchQueuedCount} 排队`);
  } else {
    if (callback.agentName) metaParts.push(callback.agentName);
    if (callback.durationText) metaParts.push(callback.durationText);
    const count = matchedRun?.changedFiles?.length ?? callback.changedFileCount ?? 0;
    if (count > 0) metaParts.push(`${count} 个文件`);
    if (callback.round && callback.round > 1) metaParts.push(`第 ${callback.round} 轮`);
  }
  const hasDetails = Boolean(
    batchItems.length > 0
    || callback.workspaceName
    || callback.workspacePath
    || callback.error
    || callback.preview
    || callback.runId
  );
  const canOpenReport = Boolean(!isBatch && matchedRun && onOpenRunReport && (matchedRun.sessionId || matchedRun.preview));
  const canJumpWorkbench = Boolean(onOpenAutomationWorkbench && (callback.runId || callback.taskId || isBatch));
  const kindLabel = callback.batchKind === "progress"
    ? "阶段进度"
    : callback.batchKind === "final"
      ? "批量回报"
      : "后台回报";

  const openDeliverableFile = (file: AutomationDeliverableFile, ws?: string): void => {
    if (!ws || !onOpenFile || file.status === "deleted") return;
    onOpenFile(file.path, ws);
  };

  const openDeliverableContextMenu = (x: number, y: number, file: AutomationDeliverableFile, ws?: string): void => {
    if (!ws) return;
    const isImage = artifactKindForPath(file.path) === "image";
    const extraBottomItems: ContextMenuItem[] = [];
    if (!isImage && onOpenFileDiff) {
      extraBottomItems.push({
        key: "diff",
        label: "查看变更",
        icon: <FileDiff size={14} />,
        onClick: () => onOpenFileDiff(ws, file.path)
      });
    }
    openFileMenu({
      x,
      y,
      workspace: ws,
      relativePath: file.path,
      ...(file.status !== "deleted" && onOpenFile ? { onOpenPreview: () => onOpenFile(file.path, ws) } : {}),
      extraBottomItems
    });
  };

  const foldableStrip = stripItems.length > CALLBACK_DELIVERABLE_FOLD_LIMIT;
  const visibleStripItems = foldableStrip && !filesExpanded ? stripItems.slice(0, CALLBACK_DELIVERABLE_FOLD_LIMIT) : stripItems;

  return (
    <div className={`task-callback-wrap${expanded ? " is-expanded" : ""}${isBatch ? " is-batch" : ""}`} data-status={callback.status}>
      <div className="task-callback-bar">
        <button
          type="button"
          className="task-callback-pill"
          aria-expanded={expanded}
          disabled={!hasDetails}
          title={hasDetails ? (expanded ? "收起后台任务回报详情" : "展开后台任务回报详情") : undefined}
          onClick={() => { if (hasDetails) setExpanded((open) => !open); }}
        >
          {statusIcon}
          <span className="task-callback-kind">{kindLabel}</span>
          <strong className="task-callback-name">{callback.taskName}</strong>
          <span className={`task-callback-status is-${callback.status}`}>{callback.statusLabel}</span>
          {metaParts.length > 0 && <span className="task-callback-meta">{metaParts.join(" · ")}</span>}
          {(() => {
            const clock = formatMessageClock(timestamp);
            return clock ? (
              <time className="task-callback-time" title={formatFullDateTime(timestamp)}>
                {clock}
              </time>
            ) : null;
          })()}
          {hasDetails && (
            <span className="task-callback-chevron" aria-hidden="true">
              {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </span>
          )}
        </button>
        {canOpenReport && matchedRun && (
          <button
            type="button"
            className="task-callback-report-btn"
            title="在总控右侧原地查看后台助手完整报告"
            aria-label={`查看「${callback.taskName}」完整报告`}
            onClick={() => onOpenRunReport?.(matchedRun)}
          >
            <FileText size={12} />
            <span>报告</span>
          </button>
        )}
        {canJumpWorkbench && (
          <button
            type="button"
            className="task-callback-jump"
            title="在任务工作台查看运行与交付物"
            aria-label={`查看「${callback.taskName}」运行详情`}
            onClick={() => onOpenAutomationWorkbench?.({
              tab: "runs",
              ...(callback.taskId ? { taskId: callback.taskId } : {}),
              ...(callback.runId ? { highlight: { runId: callback.runId, at: Date.now() } } : {})
            })}
          >
            <span>{isBatch ? "工作台" : "查看"}</span>
            <ArrowUpRight size={12} />
          </button>
        )}
      </div>

      {/* 交付物快捷预览条：折叠态也直接可见，单击原地预览、右键系统打开 */}
      {stripItems.length > 0 && (
        <div className="task-callback-deliverables-strip" aria-label="本次后台交付物">
          <span className="task-callback-deliverables-label">
            <PackageOpen size={12} />
            <span>交付物</span>
            <em>{stripItems.length}</em>
          </span>
          <div className="task-callback-deliverables-list">
            {visibleStripItems.map((entry) => {
              if (entry.kind === "url") {
                const label = entry.url.replace(/^https?:\/\//iu, "");
                return (
                  <button
                    key={entry.key}
                    type="button"
                    className="task-callback-deliverable-chip is-url is-featured"
                    title={`${entry.taskName ? `${entry.taskName} · ` : ""}${entry.url}`}
                    onClick={() => onOpenDeliverableUrl?.(entry.url)}
                  >
                    <Globe2 size={12} />
                    <span>{label}</span>
                  </button>
                );
              }
              const { file, workspace: fileWs, taskName } = entry;
              const name = file.path.split(/[\\/]/u).at(-1) ?? file.path;
              const isDeleted = file.status === "deleted";
              const isImage = artifactKindForPath(file.path) === "image";
              const canOpen = Boolean(fileWs && onOpenFile && !isDeleted);
              const canDiff = Boolean(fileWs && onOpenFileDiff && !isImage);
              return (
                <span
                  key={entry.key}
                  className={`task-callback-deliverable-group${file.featured ? " is-featured" : ""}${isDeleted ? " is-deleted" : ""}`}
                  onContextMenu={(event) => {
                    if (!fileWs) return;
                    event.preventDefault();
                    event.stopPropagation();
                    openDeliverableContextMenu(event.clientX, event.clientY, file, fileWs);
                  }}
                >
                  <button
                    type="button"
                    className="task-callback-deliverable-chip"
                    disabled={!canOpen && !canDiff}
                    title={`${taskName ? `[${taskName}] ` : ""}${file.path}${canOpen ? "（点击预览，右键更多）" : ""}`}
                    onClick={() => {
                      if (canOpen) openDeliverableFile(file, fileWs);
                      else if (canDiff && fileWs) onOpenFileDiff?.(fileWs, file.path);
                    }}
                  >
                    {file.featured && <Sparkles size={11} className="deliverable-featured-icon" />}
                    <FileTypeIcon path={file.path} size={13} />
                    <span>{name}</span>
                    {(file.added || file.removed) ? (
                      <small className="deliverable-diff-stat">
                        {file.added ? <b className="add">+{file.added}</b> : null}
                        {file.removed ? <b className="del">-{file.removed}</b> : null}
                      </small>
                    ) : null}
                  </button>
                  {canDiff && fileWs && (
                    <button
                      type="button"
                      className="task-callback-deliverable-diff"
                      title={`查看 ${file.path} 变更 Diff`}
                      aria-label={`查看 ${name} 变更`}
                      onClick={() => onOpenFileDiff?.(fileWs, file.path)}
                    >
                      <FileDiff size={11} />
                    </button>
                  )}
                </span>
              );
            })}
            {foldableStrip && (
              <button
                type="button"
                className="task-callback-deliverables-more"
                onClick={() => setFilesExpanded((v) => !v)}
              >
                {filesExpanded ? "收起" : `+${stripItems.length - CALLBACK_DELIVERABLE_FOLD_LIMIT} 全部`}
              </button>
            )}
          </div>
        </div>
      )}

      {expanded && hasDetails && (
        <div className="task-callback-details">
          {batchItems.length > 0 && (
            <div className="task-callback-batch-list">
              {batchItems.map((item, idx) => {
                const subRun = item.runId ? runById.get(item.runId) : undefined;
                const subFiles = subRun?.changedFiles ?? [];
                return (
                  <div key={`${idx}:${item.runId ?? item.taskId ?? item.taskName}`} className={`task-callback-batch-item is-${item.status}`}>
                    <div className="task-callback-batch-item-head">
                      <span className={`task-callback-batch-dot is-${item.status}`} aria-hidden="true" />
                      <strong className="task-callback-batch-item-name">{item.taskName}</strong>
                      <span className={`task-callback-status is-${item.status}`}>{item.statusLabel}</span>
                      <span className="task-callback-batch-item-meta">
                        {[
                          item.agentName,
                          item.workspaceName,
                          item.durationText,
                          (subFiles.length || item.changedFileCount) ? `${subFiles.length || item.changedFileCount} 文件` : ""
                        ].filter(Boolean).join(" · ")}
                      </span>
                      {subRun && onOpenRunReport && (subRun.sessionId || subRun.preview) && (
                        <button
                          type="button"
                          className="task-callback-batch-jump"
                          title={`原地查看「${item.taskName}」完整报告`}
                          onClick={() => onOpenRunReport(subRun)}
                        >
                          <FileText size={11} />
                        </button>
                      )}
                      {onOpenAutomationWorkbench && (item.runId || item.taskId) && (
                        <button
                          type="button"
                          className="task-callback-batch-jump"
                          title={`查看「${item.taskName}」运行详情`}
                          onClick={() => onOpenAutomationWorkbench({
                            tab: "runs",
                            ...(item.taskId ? { taskId: item.taskId } : {}),
                            ...(item.runId ? { highlight: { runId: item.runId, at: Date.now() } } : {})
                          })}
                        >
                          <ArrowUpRight size={11} />
                        </button>
                      )}
                    </div>
                    {item.summary && <p className="task-callback-batch-item-summary">{item.summary}</p>}
                    {subFiles.length > 0 && subRun?.workspace && (
                      <div className="task-callback-files">
                        {subFiles.slice(0, 6).map((file) => (
                          <button
                            key={file.path}
                            type="button"
                            className="task-callback-file-chip is-interactive"
                            title={`${file.path}（点击预览）`}
                            onClick={() => openDeliverableFile(file, subRun.workspace)}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              openDeliverableContextMenu(event.clientX, event.clientY, file, subRun.workspace);
                            }}
                          >
                            <FileTypeIcon path={file.path} size={11} />
                            <span>{file.path}</span>
                          </button>
                        ))}
                        {subFiles.length > 6 && <span className="task-callback-more">+{subFiles.length - 6}</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {(callback.workspaceName || callback.workspacePath) && (
            <div className="task-callback-detail-row">
              <span className="task-callback-detail-label">工作区</span>
              <span className="task-callback-detail-value" title={callback.workspacePath}>
                {callback.workspaceName || callback.workspacePath}
                {callback.workspacePath && callback.workspaceName ? ` (${callback.workspacePath})` : ""}
              </span>
            </div>
          )}
          {callback.error && (
            <div className="task-callback-detail-row is-error">
              <span className="task-callback-detail-label">失败原因</span>
              <span className="task-callback-detail-value">{callback.error}</span>
            </div>
          )}
          {!isBatch && ((matchedRun?.changedFiles && matchedRun.changedFiles.length > 0) || (callback.changedFiles && callback.changedFiles.length > 0)) && (() => {
            const detailWs = matchedRun?.workspace ?? callback.workspacePath;
            const detailFiles: AutomationDeliverableFile[] = matchedRun?.changedFiles?.length
              ? matchedRun.changedFiles
              : (callback.changedFiles ?? []).map((path) => ({ path, status: "modified" as const }));
            return (
              <div className="task-callback-detail-row">
                <span className="task-callback-detail-label">改动文件{matchedRun?.changedFiles?.length ?? callback.changedFileCount ? ` (${matchedRun?.changedFiles?.length ?? callback.changedFileCount})` : ""}</span>
                <div className="task-callback-files">
                  {detailFiles.map((file, idx) => (
                    <button
                      key={`${idx}:${file.path}`}
                      type="button"
                      className="task-callback-file-chip is-interactive"
                      title={detailWs ? `点击预览 ${file.path}` : file.path}
                      onClick={() => openDeliverableFile(file, detailWs)}
                      onContextMenu={(event) => {
                        if (!detailWs) return;
                        event.preventDefault();
                        event.stopPropagation();
                        openDeliverableContextMenu(event.clientX, event.clientY, file, detailWs);
                      }}
                    >
                      <FileTypeIcon path={file.path} size={11} />
                      <span>{file.path}</span>
                    </button>
                  ))}
                  {!matchedRun?.changedFiles?.length && callback.changedFilesTruncated && <span className="task-callback-more">…</span>}
                </div>
              </div>
            );
          })()}
          {callback.preview && (
            <div className="task-callback-detail-row">
              <span className="task-callback-detail-label">输出摘要</span>
              <p className="task-callback-preview">{callback.preview}</p>
            </div>
          )}
          {callback.runId && (
            <div className="task-callback-detail-foot">
              <span>runId: {callback.runId.slice(0, 8)}</span>
              {callback.taskId && <span>taskId: {callback.taskId.slice(0, 8)}</span>}
            </div>
          )}
        </div>
      )}
      {fileMenu && createPortal(<ContextMenu x={fileMenu.x} y={fileMenu.y} items={fileMenu.items} onClose={closeFileMenu} />, document.body)}
    </div>
  );
}

// 图片 data URL 是超长字符串：每次渲染重新拼一次等于复制数 MB。块/附件对象在
// 生命周期内不可变，用 WeakMap 按对象身份缓存，输入框每敲一个字都零拷贝。
const imageSrcCache = new WeakMap<object, string>();
function cachedImageSrc(key: object, mimeType: string, data: string): string {
  const cached = imageSrcCache.get(key);
  if (cached) return cached;
  const src = `data:${mimeType};base64,${data}`;
  imageSrcCache.set(key, src);
  return src;
}

function ImageMessageBlock({ block }: { block: Extract<import("../../shared/protocol").MessageBlock, { type: "image" }> }): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const src = cachedImageSrc(block, block.mimeType, block.data);
  return (
    <>
      <button className="image-message" type="button" aria-label="放大图片" onClick={() => setExpanded(true)}><img src={src} alt="用户上传的图片" /></button>
      <ImageLightbox image={expanded ? { src, alt: "用户上传的图片" } : undefined} onClose={() => setExpanded(false)} />
    </>
  );
}

function toolCallStatusIcon(execution: ToolExecution | undefined, streaming?: boolean): ReactNode {
  if (execution?.status === "running" || (!execution && streaming)) return <LoaderCircle size={14} className="spinning" />;
  // 中止与失败分开：中止是用户主动停止，用中性停止图标而非错误警告。
  if (execution?.status === "aborted") return <CircleStop size={14} />;
  if (execution?.status === "error") return <AlertCircle size={14} />;
  return <Check size={14} />;
}

function toolCallStatusLabel(execution: ToolExecution | undefined, streaming?: boolean): string {
  if (execution?.status === "aborted") return "已中止";
  if (execution?.status === "error") return "失败";
  if (execution?.status === "completed") return "已运行";
  return streaming ? "运行中" : "已运行";
}

function formatToolArgs(args: unknown): string {
  if (args === undefined || args === null) return "（无参数）";
  try {
    const text = JSON.stringify(args, null, 2);
    return text === undefined ? String(args) : text;
  } catch {
    return String(args);
  }
}

const MAX_TOOL_OUTPUT_CHARS = 20_000;
/** 工具内容走 CodeBlock 语法高亮的字符上限；超过则退化为可截断的纯文本块。 */
const MAX_TOOL_PREVIEW_CHARS = 60_000;

function truncateToolOutput(output: string): string {
  return output.length > MAX_TOOL_OUTPUT_CHARS ? `${output.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（输出过长，已截断显示）` : output;
}

/**
 * 根据时间线滚动位置，找出「当前可视区中最靠下的轮次锚点」的 key：
 * 这些锚点即每轮首条消息的 [data-turn-key]。滚动在锚点下方（或粘底）时返回
 * 最近一个位于视口内的锚点，用于高亮缩略导航的当前轮。无可用锚点返回 undefined。
 */
/** 消息高度估算按消息对象缓存：窗口化每帧对全部占位调用 estimate（遍历 blocks），
 *  ChatMessage 不可变，缓存后长会话流式重渲不再重复数文本长度。 */
const messageHeightEstimateCache = new WeakMap<object, number>();
function estimateMessageHeightCached(message: ChatMessage): number {
  const cached = messageHeightEstimateCache.get(message);
  if (cached !== undefined) return cached;
  const height = estimateMessageHeight(message);
  messageHeightEstimateCache.set(message, height);
  return height;
}

/**
 * 轮次锚点集合的内容签名：只有 key 集合变化才需要重挂滚动监听 / 重扫锚点。
 *
 * `turns` 每帧都会因流式文本换引用；直接把它（或由它派生的 Set）放进 effect deps，
 * 会让「拆监听 → 挂回 → 立刻 querySelectorAll + 全量 offsetTop」每帧跑一次，长会话
 * 等于每帧一次强制布局。签名取 key 的滚动哈希，内容不变时 effect 不重建。
 */
function turnKeySignature(turns: readonly { key: string }[]): string {
  let hash = 2166136261;
  for (const turn of turns) {
    for (let index = 0; index < turn.key.length; index += 1) {
      hash ^= turn.key.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    hash ^= 0x1f;
    hash = Math.imul(hash, 16777619);
  }
  return `${turns.length}:${hash >>> 0}`;
}

function nearestVisibleTurnKey(timeline: HTMLElement, turnStartKeys: ReadonlySet<string>): string | undefined {
  const anchors = [...timeline.querySelectorAll<HTMLElement>("[data-turn-key]")];
  if (anchors.length === 0) return undefined;
  const viewportBottom = timeline.scrollTop + timeline.clientHeight;
  let best: { offsetTop: number; key: string } | undefined;
  for (const anchor of anchors) {
    const key = anchor.dataset.turnKey;
    if (!key || !turnStartKeys.has(key)) continue;
    const top = anchor.offsetTop;
    if (top <= viewportBottom && (!best || top > best.offsetTop)) best = { offsetTop: top, key };
  }
  return best?.key;
}

function actionTimelineIcon(segment: ActionTimelineSegment, execution: ToolExecution | undefined, streaming: boolean): ReactNode {
  if (segment.type === "thinking") return <Brain size={14} />;
  if (segment.type === "text") return <MessageCircle size={14} />;
  return toolCallStatusIcon(execution, streaming);
}

function actionTimelineNodeState(segment: ActionTimelineSegment, execution: ToolExecution | undefined, streaming: boolean): string {
  if (segment.type === "thinking") return "thinking";
  if (segment.type === "text") return "text";
  return execution?.status ?? (streaming ? "running" : "completed");
}

/** Expandable tool-call node: shows the call arguments and the tool output. */
function ToolCallDetails({ call, execution, streaming }: { call: Extract<import("../../shared/protocol").MessageBlock, { type: "tool-call" }>; execution: ToolExecution | undefined; streaming: boolean }): ReactNode {
  const running = execution?.status === "running" || (!execution && streaming);
  // 默认全部折叠：工具调用气泡初始收拢，程序不干预开合——运行中 / 已结束都不自动展开，
  // 长会话不会被一排展开的工具调用节点淹没；运行状态由 summary 的「运行中 · 转圈」提示承载。
  // 用户想看细节时手动点开，开合状态完全由用户控制（onToggle 记录）。
  const [open, setOpen] = useState(false);
  const args = execution?.args ?? call.arguments;
  const editPreview = useMemo(() => (call.name === "edit" ? parseEditCallArgs(args) : undefined), [call.name, args]);
  const writePreview = useMemo(() => (call.name === "write" ? parseWriteCallArgs(args) : undefined), [call.name, args]);
  const readPreview = useMemo(() => (call.name === "read" ? parseReadCallArgs(args) : undefined), [call.name, args]);
  const delegatePreview = useMemo(() => (call.name === "delegate_agent" ? parseDelegateCallArgs(args) : undefined), [call.name, args]);
  const editDiffs = useMemo(() => (editPreview ? buildEditDiffs(editPreview.edits) : undefined), [editPreview]);
  const patch = execution?.status === "completed" ? execution.patch : undefined;
  const writeContent = writePreview && writePreview.content.length <= MAX_TOOL_PREVIEW_CHARS ? writePreview.content : undefined;
  const readContent = execution && execution.status === "completed" && readPreview && execution.output && execution.output.length <= MAX_TOOL_PREVIEW_CHARS ? execution.output : undefined;
  const targetSummary = useMemo(() => (delegatePreview ? delegatePreview.goal : toolCallTargetSummary(call.name, args)), [delegatePreview, call.name, args]);
  // automation_create 的紧凑任务卡：从调用参数先展示标题/触发方式，结果落盘后
  // 用输出里的 `#<id>` 反查当前任务列表（任务被删则标「已删除」）。
  const automationPreview = useMemo(
    () => (call.name === "automation_create" ? parseAutomationCreateArgs(args) : undefined),
    [call.name, args]
  );
  const automationTaskId = useMemo(
    () => (automationPreview ? automationTaskIdFromOutput(execution?.output) : undefined),
    [automationPreview, execution?.output]
  );
  const automationTask = useDesktopStore((state) => (automationTaskId ? state.automation.find((task) => task.id === automationTaskId) : undefined));
  const automationStatus = execution?.status;
  const automationSchedule = automationTask?.schedule ?? automationPreview?.schedule;
  const automationTitle = automationTask?.name ?? automationPreview?.name ?? "定时任务";
  const showAutomationCard = Boolean(automationPreview) && automationStatus !== "error" && automationStatus !== "aborted";
  const sshBatchCall = useMemo(
    () => (call.name === "ssh_batch" ? parseSshBatchToolArgs(args) : undefined),
    [call.name, args]
  );
  const showSshBatchCard = Boolean(sshBatchCall) && execution?.status !== "error" && execution?.status !== "aborted";
  return (
    <>
    {showAutomationCard && (
      <div className="automation-call-card" data-automation-card="true">
        <span className="automation-call-icon" aria-hidden="true"><Clock size={14} /></span>
        <div className="automation-call-main">
          <strong>{automationTitle}</strong>
          <span>
            {automationStatus === "running" || automationStatus === undefined
              ? "创建中…"
              : automationSchedule
                ? formatAutomationSchedule(automationSchedule)
                : "定时任务"}
            {automationTaskId && automationStatus === "completed" && !automationTask ? " · 已删除" : ""}
          </span>
        </div>
        {automationStatus === "completed" && automationTaskId && (
          <button type="button" className="automation-call-open" onClick={() => useDesktopStore.setState({ automationOpenSignal: Date.now() })}>打开</button>
        )}
      </div>
    )}
    {showSshBatchCard && sshBatchCall && (
      <SshBatchCallCard call={sshBatchCall} executionStatus={execution?.status} executionOutput={execution?.output} />
    )}
    <details className="action-timeline-call" open={open} onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
      <summary className="action-timeline-call-summary">
        <span className="action-timeline-call-main">
          <strong>{toolLabel(call.name)}</strong>
          {targetSummary && <code className="action-timeline-call-target" title={targetSummary}>{targetSummary}</code>}
        </span>
        {execution?.parentToolCallId && <em className="action-timeline-nested-tag" title="由上一个工具的脚本内调用发起（如 codemode）">脚本内</em>}
        <span className="action-timeline-call-status">{toolCallStatusLabel(execution, streaming)}{execution?.completedAt ? ` · ${formatDuration(execution.startedAt, execution.completedAt)}` : ""}</span>
        <ChevronDown size={12} className="action-timeline-call-chevron" />
      </summary>
      {open && (
        <div className="action-timeline-call-detail">
          {editPreview && <EditChangeSection preview={editPreview} diffs={editDiffs} patch={patch} />}
          {writePreview && (
            <div className="action-timeline-call-section">
              <span className="action-timeline-call-section-title">写入内容</span>
              <div className="action-timeline-call-meta">
                {writePreview.path && <span className="action-timeline-call-path" title={writePreview.path}>{compactPath(writePreview.path)}</span>}
                <span>{writePreview.content.length} 字符</span>
              </div>
              {writeContent ? <CodeBlock language={languageFromPath(writePreview.path) ?? ""} code={writeContent} /> : <pre className="action-timeline-call-code">{writePreview.content.length > MAX_TOOL_OUTPUT_CHARS ? `${writePreview.content.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…（内容过长，已截断显示）` : writePreview.content}</pre>}
            </div>
          )}
          <div className="action-timeline-call-section">
            <span className="action-timeline-call-section-title">调用指令</span>
            <pre className="action-timeline-call-code">{editPreview ? editArgsSummary(editPreview) : writePreview ? writeArgsSummary(writePreview) : delegatePreview ? delegateArgsSummary(delegatePreview) : formatToolArgs(args)}</pre>
          </div>
          <div className="action-timeline-call-section">
            <span className="action-timeline-call-section-title">输出</span>
            {execution?.output ? (readContent ? <CodeBlock language={languageFromPath(readPreview?.path) ?? ""} code={readContent} /> : <pre className="action-timeline-call-code">{truncateToolOutput(execution.output)}</pre>) : <span className="action-timeline-call-empty">{running ? "运行中…" : "（无输出）"}</span>}
          </div>
        </div>
      )}
    </details>
    </>
  );
}

/** `edit` 调用的人类可读变更视图：优先展示工具返回的统一 patch，否则按 edits 计算行级 diff。 */
function EditChangeSection({ preview, diffs, patch }: { preview: EditCallPreview; diffs: EditDiffBlock[] | undefined; patch: string | undefined }): ReactNode {
  return (
    <div className="action-timeline-call-section">
      <span className="action-timeline-call-section-title">变更</span>
      <div className="action-timeline-call-meta">
        {preview.path && <span className="action-timeline-call-path" title={preview.path}>{compactPath(preview.path)}</span>}
        <span>{preview.edits.length} 处编辑</span>
      </div>
      <div className="action-timeline-call-diff-scroll">
        {patch ? <DiffView patch={patch} /> : diffs?.map((block, index) => (
          <div className="action-timeline-edit-block" key={index}>
            {diffs.length > 1 && <span className="action-timeline-edit-block-label">变更 {index + 1}</span>}
            {block.lines ? (
              <pre className="diff-view">{block.lines.map((line, lineIndex) => <span className={line.type === "context" ? "diff-context" : `diff-${line.type}`} key={lineIndex}>{line.text || " "}{"\n"}</span>)}</pre>
            ) : (
              <pre className="action-timeline-call-code">…（变更区域过长，请展开查看调用指令）</pre>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 思考块溢出测量节流窗口（见 ThinkingBlock 注释）。 */
const THINKING_MEASURE_INTERVAL_MS = 200;

/**
 * 思考内容块：折叠时限制在固定高度内滚动输出，超出限高才出现展开按钮；
 * 点击展开后展示全文，再点收起恢复限高。流式输出期间文本变化会重新测量。
 */
export function ThinkingBlock({ text, label }: { text: string; label: string }): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const bodyRef = useRef<HTMLParagraphElement | null>(null);
  const lastMeasuredAtRef = useRef(0);

  // 思考流式期间 text 每帧都在变，而 scrollHeight 是同步布局读取：原先每次
  // text 变化都量一次 = 每个流式帧强制 reflow 一次。改为「前缘节流 + 尾部补测」：
  // 窗口内先跳过，但安排一次尾部测量，保证最终状态不会停在中间态。
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || expanded) return; // 展开时保持按钮状态，避免测量全高后误判为不溢出
    const measure = (): void => {
      const node = bodyRef.current;
      if (!node) return;
      lastMeasuredAtRef.current = Date.now();
      setOverflowing(node.scrollHeight > node.clientHeight + 1);
    };
    const sinceLast = Date.now() - lastMeasuredAtRef.current;
    if (sinceLast >= THINKING_MEASURE_INTERVAL_MS) {
      measure();
      return;
    }
    const timer = window.setTimeout(measure, THINKING_MEASURE_INTERVAL_MS - sinceLast);
    return () => window.clearTimeout(timer);
  }, [text, expanded]);

  return (
    <>
      <strong>{label}</strong>
      <p ref={bodyRef} className={`thinking-body${expanded ? " expanded" : ""}`}>{text}</p>
      {overflowing && (
        <button type="button" className="thinking-expand" data-control="thinking-expand" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? "收起" : "展开全文"}
        </button>
      )}
    </>
  );
}

interface ActionTimelineProps {
  message: ChatMessage;
  executions: ToolExecution[];
  turnActive: boolean;
  showThinking: boolean;
  thinkingLabel?: string;
  onOpenArtifact(artifact: Artifact): void;
  onHtmlAction(text: string): void;
  onOpenTranscript?(delegation: DelegationProgress): void;
  timing?: TurnTiming;
  workspace?: string;
}

function ActionTimeline({ message, executions, turnActive, showThinking, thinkingLabel, onOpenArtifact, onHtmlAction, timing, onOpenTranscript, workspace }: ActionTimelineProps): ReactNode {
  const segments = actionTimelineSegments(message, showThinking);
  const lastActionIndex = segments.reduce((index, segment, currentIndex) => segment.type === "thinking" || segment.type === "tool-call" ? currentIndex : index, -1);
  if (lastActionIndex < 0) return segments[0]?.type === "text" ? <RichContent streaming={message.streaming} artifactPrefix={message.id} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} workspace={workspace}>{segments[0].text}</RichContent> : null;
  const process = segments.slice(0, lastActionIndex + 1);
  const trailing = segments.slice(lastActionIndex + 1).filter((segment): segment is Extract<ActionTimelineSegment, { type: "text" }> => segment.type === "text");
  const processActive = turnActive || Boolean(message.streaming);
  const stats = actionTimelineStats(process, executions, processActive);
  const executionById = new Map(executions.map((execution) => [execution.id, execution]));
  // 把连续的、已携带 delegation 快照的 delegate_agent 节点归并成组：
  // 单个走独立任务卡（方案 A），连续 ≥2 个自动聚合成并发编组总览（方案 B）。
  const renderRows: Array<
    | { kind: "segment"; segment: ActionTimelineSegment; index: number }
    | { kind: "delegation-group"; items: DelegationCardItem[]; key: string }
  > = [];
  let delegationCount = 0;
  for (let index = 0; index < process.length; index += 1) {
    const segment = process[index]!;
    const execution = segment.type === "tool-call" ? executionById.get(segment.call.id) : undefined;
    if (segment.type === "tool-call" && execution?.delegation) {
      delegationCount += 1;
      const item: DelegationCardItem = {
        call: segment.call,
        execution,
        delegation: execution.delegation,
        streaming: Boolean(message.streaming)
      };
      const prev = renderRows[renderRows.length - 1];
      if (prev && prev.kind === "delegation-group") {
        prev.items.push(item);
      } else {
        renderRows.push({ kind: "delegation-group", items: [item], key: `delegation-group-${segment.call.id}` });
      }
      continue;
    }
    renderRows.push({ kind: "segment", segment, index });
  }
  const historicalStartedAt = stats.startedAt === undefined ? message.timestamp : Math.min(message.timestamp, stats.startedAt);
  const startedAt = timing?.startedAt ?? historicalStartedAt;
  const completedAt = timing?.completedAt ?? stats.completedAt;
  const elapsed = !stats.active && startedAt !== undefined && completedAt !== undefined ? formatProcessDuration(startedAt, completedAt) : undefined;
  const summary = stats.active ? "正在处理" : elapsed ? `已处理 ${elapsed}` : "已处理";
  return (
    <>
      <details className={`action-timeline${stats.active ? " active" : ""}`} data-part="timeline" open={stats.active}>
        <summary className="action-timeline-summary">
          <span className="action-timeline-summary-title">
            {stats.active ? <span className="progress-pulse-dot" aria-hidden="true" /> : <Workflow size={14} />}
            <strong>{summary}</strong>
          </span>
          <span className="action-timeline-summary-meta">
            {stats.thinkingCount > 0 && <span className="action-timeline-pill">{stats.thinkingCount} 段思考</span>}
            {delegationCount > 0 && <span className="action-timeline-pill is-delegation">{delegationCount} 个子代理</span>}
            {stats.toolCount > 0 && <span className="action-timeline-pill">{stats.toolCount} 次工具调用</span>}
            {stats.failedCount > 0 && <span className="action-timeline-pill is-error">{stats.failedCount} 个失败</span>}
          </span>
          <ChevronDown size={14} className="action-timeline-chevron" />
        </summary>
        <div className="action-timeline-body">
          {renderRows.map((row) => {
            if (row.kind === "delegation-group") {
              const hasRunning = row.items.some((item) => (item.execution?.status ?? (processActive ? "running" : "completed")) === "running");
              const hasError = !hasRunning && row.items.some((item) => item.execution?.status === "error");
              const allAborted = !hasRunning && !hasError && row.items.every((item) => item.execution?.status === "aborted");
              const groupState = hasRunning ? "running" : hasError ? "error" : allAborted ? "aborted" : "completed";
              const icon = hasRunning
                ? <LoaderCircle size={14} className="spinning" />
                : row.items.length > 1
                  ? <Layers size={13} />
                  : <Bot size={13} />;
              return (
                <div className={`action-timeline-node tool-call delegation-node ${groupState}`} data-node-kind="tool-call" data-node-state={groupState} key={row.key}>
                  <span className="action-timeline-node-icon">{icon}</span>
                  <div className="action-timeline-node-content">
                    {row.items.length === 1 ? (
                      <DelegationMissionCard
                        item={row.items[0]!}
                        onOpenTranscript={onOpenTranscript}
                        onOpenArtifact={onOpenArtifact}
                        onHtmlAction={onHtmlAction}
                        workspace={workspace}
                      />
                    ) : (
                      <DelegationParallelDeck
                        items={row.items}
                        onOpenTranscript={onOpenTranscript}
                        onOpenArtifact={onOpenArtifact}
                        onHtmlAction={onHtmlAction}
                        workspace={workspace}
                      />
                    )}
                  </div>
                </div>
              );
            }
            const { segment, index } = row;
            const execution = segment.type === "tool-call" ? executionById.get(segment.call.id) : undefined;
            const stateClass = actionTimelineNodeState(segment, execution, processActive);
            return (
              <div className={`action-timeline-node ${segment.type} ${stateClass}`} data-node-kind={segment.type} data-node-state={stateClass || undefined} key={segment.type === "tool-call" ? segment.call.id : `${segment.type}-${index}`}>
                <span className="action-timeline-node-icon">{actionTimelineIcon(segment, execution, processActive)}</span>
                <div className="action-timeline-node-content">
                  {segment.type === "thinking" ? <ThinkingBlock text={segment.text} label={thinkingLabel || "思考过程"} /> : segment.type === "tool-call" ? <ToolCallDetails call={segment.call} execution={execution} streaming={Boolean(message.streaming)} /> : <RichContent streaming={false} artifactPrefix={`${message.id}-process-${index}`} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} workspace={workspace}>{segment.text}</RichContent>}
                </div>
              </div>
            );
          })}
        </div>
      </details>
      {trailing.map((segment, index) => <RichContent key={`trailing-${index}`} streaming={message.streaming} artifactPrefix={`${message.id}-trailing-${index}`} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} workspace={workspace}>{segment.text}</RichContent>)}
    </>
  );
}

function CompactTimingMeta({ timing }: { timing: TurnTiming }): ReactNode {
  const now = useElapsedNow(timing.completedAt === undefined);
  return (
    <div className="message-timing" aria-label="压缩耗时">
      <span>压缩耗时 {formatDuration(timing.startedAt, timing.completedAt ?? now)}</span>
    </div>
  );
}

const DELIVERABLE_FOLD_LIMIT = 4;

function ChangedFilesPanel({ files, workspace, onOpenFile, onOpenDiff, onRollback, rollbackStates, rollbackDisabled }: { files: ReplyChangedFile[]; workspace?: string; onOpenFile(relativePath: string, workspace?: string): void; onOpenDiff(execution: ToolExecution): void; onRollback?(file: ReplyChangedFile): void; rollbackStates?: ReadonlyMap<string, "restored" | "deleted">; rollbackDisabled?: boolean }): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const { fileMenu, closeFileMenu, openFileMenu } = useFileContextMenu();
  const foldable = files.length > DELIVERABLE_FOLD_LIMIT;
  const visibleFiles = foldable && !expanded ? files.slice(0, DELIVERABLE_FOLD_LIMIT) : files;

  const openExternal = useCallback((relativePath: string, targetWorkspace?: string): void => {
    const resolvedWs = targetWorkspace ?? workspace;
    if (!resolvedWs) return;
    if (window.piDesktop.openWorkspaceFileDefault) {
      void window.piDesktop.openWorkspaceFileDefault(resolvedWs, relativePath).catch(() => {
        void window.piDesktop.revealInExplorer(resolvedWs, relativePath).catch(() => undefined);
      });
    } else {
      void window.piDesktop.revealInExplorer(resolvedWs, relativePath).catch(() => undefined);
    }
  }, [workspace]);

  return (
    <details className="reply-files-panel" data-part="reply-files" open>
      <summary>
        <span><PackageOpen size={14} /><strong>交付产物</strong><em>{files.length}</em></span>
        <ChevronDown size={14} className="reply-files-chevron" aria-hidden="true" />
      </summary>
      <div className="reply-files-grid" data-single={visibleFiles.length === 1 ? "true" : undefined}>
        {visibleFiles.map((file) => {
          const { relativePath, kind, execution } = file;
          const fileWorkspace = file.workspace ?? workspace;
          const siblingRepoName = file.workspace ? (file.workspace.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) ?? "") : "";
          const displaySubpath = siblingRepoName ? `${siblingRepoName}/${relativePath}` : relativePath;
          const name = relativePath.split("/").at(-1) ?? relativePath;
          const hasDiff = Boolean(execution.patch);
          const isImage = kind === "image";
          // 本文件已回滚：优先按「调用id:路径」精确命中（支持单次委派/多产物/多仓独立回滚），
          // 兼容不带路径后缀的旧键格式。
          const wsPrefix = file.workspace ? `${file.workspace.trim().replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase()}::` : "";
          const pathKey = `${wsPrefix}${relativePath.toLowerCase()}`;
          const rollbackAction = file.toolCallIds
            .map((id) => rollbackStates?.get(`${id}:${pathKey}`) ?? rollbackStates?.get(id))
            .find((action) => action !== undefined);

          const openRowContextMenu = (x: number, y: number): void => {
            if (!fileWorkspace) return;
            const extraBottomItems: ContextMenuItem[] = [];
            if (!isImage && hasDiff) {
              extraBottomItems.push({
                key: "diff",
                label: "查看变更",
                icon: <FileDiff size={14} />,
                onClick: () => onOpenDiff(execution)
              });
            }
            if (!rollbackAction && onRollback && !rollbackDisabled) {
              extraBottomItems.push({
                key: "rollback",
                label: "回滚此文件",
                icon: <History size={14} />,
                danger: true,
                onClick: () => onRollback(file)
              });
            }
            openFileMenu({
              x,
              y,
              workspace: fileWorkspace,
              relativePath,
              onOpenPreview: () => onOpenFile(relativePath, fileWorkspace),
              extraBottomItems
            });
          };

          return (
            <div
              className="reply-file-row reply-file-card"
              key={`${file.workspace ?? ""}:${relativePath}`}
              onContextMenu={(event) => {
                if (!fileWorkspace) return;
                event.preventDefault();
                event.stopPropagation();
                openRowContextMenu(event.clientX, event.clientY);
              }}
            >
              <button
                type="button"
                className={isImage ? "reply-file-open reply-file-open-image" : "reply-file-open"}
                title={isImage ? `预览图片 ${displaySubpath}（右键查看更多打开方式）` : `预览 ${displaySubpath}（右键查看更多打开方式）`}
                aria-label={`预览 ${name}`}
                onClick={() => onOpenFile(relativePath, fileWorkspace)}
              >
                <FileTypeIcon path={relativePath} size={17} tile />
                <span className="reply-file-text"><strong>{name}</strong><small>{displaySubpath}</small></span>
              </button>
              <span className="reply-file-actions">
                {fileWorkspace && (
                  <button
                    type="button"
                    className="reply-file-action"
                    title={`用系统默认应用打开 ${name}`}
                    aria-label={`用默认应用打开 ${name}`}
                    onClick={() => openExternal(relativePath, fileWorkspace)}
                  >
                    <ExternalLink size={13} />
                  </button>
                )}
                {!isImage && (
                  <button
                    type="button"
                    className="reply-file-action"
                    title={hasDiff ? `查看 ${relativePath} 变更` : "暂无变更记录"}
                    aria-label={`查看 ${name} 变更`}
                    disabled={!hasDiff}
                    onClick={() => onOpenDiff(execution)}
                  >
                    <FileDiff size={14} />
                  </button>
                )}
                {rollbackAction
                  ? <span className={`reply-file-rolled-back${rollbackAction === "deleted" ? " deleted" : ""}`} title={rollbackAction === "deleted" ? "该文件是本次新建，已随回滚删除" : "该文件已恢复到本次改动前的状态"}><Check size={12} />{rollbackAction === "deleted" ? "已删除" : "已回滚"}</span>
                  : onRollback && !rollbackDisabled && (
                    <button
                      type="button"
                      className="reply-file-action"
                      title={`回滚 ${relativePath} 到本次改动前（若是本次新建的文件则删除）`}
                      aria-label={`回滚 ${name}`}
                      onClick={() => onRollback(file)}
                    >
                      <History size={14} />
                    </button>
                  )}
              </span>
            </div>
          );
        })}
      </div>
      {foldable && (
        <button
          type="button"
          className="reply-files-more"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          <span>{expanded ? "收起部分产物" : `展开其余 ${files.length - DELIVERABLE_FOLD_LIMIT} 个产物`}</span>
        </button>
      )}
      {fileMenu && createPortal(<ContextMenu x={fileMenu.x} y={fileMenu.y} items={fileMenu.items} onClose={closeFileMenu} />, document.body)}
    </details>
  );
}

function fileAttachmentsForMessage(message: ChatMessage): NormalizedFileAttachment[] {
  const fromField: NormalizedFileAttachment[] = (message.attachments ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => ({
      kind: "file" as const,
      name: item.name || cleanAttachmentDisplayName(item.relativePath ?? ""),
      relativePath: item.relativePath ?? item.name
    }));
  const fromText = extractFileAttachmentsBlock(messageText(message)).attachments;
  if (fromText.length === 0) return fromField;
  const seen = new Set(fromField.map((item) => item.relativePath));
  const merged = [...fromField];
  for (const item of fromText) {
    if (seen.has(item.relativePath)) continue;
    seen.add(item.relativePath);
    merged.push(item);
  }
  return merged;
}

function fileAttachmentSubtitle(relativePath: string, name: string): string {
  const normalized = relativePath.replaceAll("\\", "/");
  const ext = fileExtensionBadge(name);
  if (normalized.startsWith(".pidesktop/attachments/")) {
    return ext ? `${ext} · 外部导入` : "外部导入";
  }
  const slash = normalized.lastIndexOf("/");
  if (slash > 0) {
    const dir = normalized.slice(0, slash);
    return ext ? `${ext} · ${dir}` : dir;
  }
  return ext ?? "工作区文件";
}

function pastedTextsForMessage(
  message: ChatMessage,
  rawPastedTexts: readonly NormalizedPastedTextAttachment[]
): NormalizedPastedTextAttachment[] {
  const fromField: NormalizedPastedTextAttachment[] = (message.pastedTexts ?? []).map((item) => ({
    kind: "text" as const,
    id: item.id,
    name: item.name,
    content: item.content
  }));
  if (rawPastedTexts.length === 0) return fromField;
  const seen = new Set(fromField.map((item) => item.id));
  const merged = [...fromField];
  for (const item of rawPastedTexts) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

function cleanUserDisplayText(message: ChatMessage): {
  text: string;
  fileAttachments: NormalizedFileAttachment[];
  pastedTexts: NormalizedPastedTextAttachment[];
  imagePaths: string[];
} {
  const raw = messageText(message);
  const stripped = extractFileAttachmentsBlock(raw);
  const hasImages = message.blocks.some((block) => block.type === "image");
  const clean = isImageOnlyQueuePlaceholder(stripped.text, hasImages) ? "" : stripped.text;
  const imagePathsFromField = (message.imageAttachments ?? []).map((item) => item.relativePath);
  const seenImagePaths = new Set(imagePathsFromField);
  const mergedImagePaths = [...imagePathsFromField];
  for (const path of stripped.imagePaths) {
    if (seenImagePaths.has(path)) continue;
    seenImagePaths.add(path);
    mergedImagePaths.push(path);
  }
  return {
    text: clean,
    fileAttachments: fileAttachmentsForMessage(message),
    pastedTexts: pastedTextsForMessage(message, stripped.pastedTexts),
    imagePaths: mergedImagePaths
  };
}

function imageNamesForMessage(message: ChatMessage, imagePaths: readonly string[]): string[] {
  if (message.imageAttachments && message.imageAttachments.length > 0) {
    return message.imageAttachments.map((item) => item.name || cleanAttachmentDisplayName(item.relativePath) || item.relativePath);
  }
  const fromField = (message.attachments ?? [])
    .filter((item) => item.kind === "image")
    .map((item) => item.name || cleanAttachmentDisplayName(item.relativePath ?? ""));
  if (fromField.length > 0) return fromField;
  return imagePaths.map((relativePath) => cleanAttachmentDisplayName(relativePath) || relativePath);
}

// Memoized so an unchanged message bubble (stable ChatMessage reference from
// the store's uuid-based reuse) is skipped during high-frequency streaming
// updates that only mutate other bubbles.
const EMPTY_FORK_CHILDREN: readonly SessionSummary[] = [];

/** 紧贴气泡操作栏的 2 项分叉微菜单（1-A：分屏并排对照 / 切到新分支），挂到 body 避免被气泡裁切或样式污染。 */
function ForkMenuButton({
  title,
  ariaLabel,
  align = "left",
  canSplitFork,
  onSelect
}: {
  title: string;
  ariaLabel: string;
  align?: "left" | "right";
  canSplitFork: boolean;
  onSelect(delivery: "split" | "switch"): void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<CSSProperties | undefined>(undefined);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    const onViewportChange = (): void => setOpen(false);
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open]);

  function toggleMenu(event: React.MouseEvent<HTMLButtonElement>): void {
    event.stopPropagation();
    if (open) {
      setOpen(false);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const menuWidth = 204;
      const rawLeft = align === "right" ? rect.right - menuWidth : rect.left;
      const left = Math.max(8, Math.min(rawLeft, window.innerWidth - menuWidth - 8));
      const openUp = window.innerHeight - rect.bottom < 124 && rect.top >= 124;
      setCoords(
        openUp
          ? { left: `${left}px`, bottom: `${window.innerHeight - rect.top + 6}px` }
          : { left: `${left}px`, top: `${rect.bottom + 6}px` }
      );
    }
    setOpen(true);
  }

  return (
    <span className={`message-fork-wrap${open ? " open" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className="message-fork-trigger"
        data-action="fork"
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggleMenu}
      >
        <GitBranch size={13} />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="message-fork-menu"
          style={coords}
          role="menu"
          aria-label={title}
        >
          <button
            type="button"
            role="menuitem"
            className="message-fork-menu-item"
            disabled={!canSplitFork}
            title={canSplitFork ? "左侧保留母会话，右侧打开新分支并排对照" : "当前模式或分屏格数已满，暂不支持分屏对照"}
            onClick={(event) => { event.stopPropagation(); setOpen(false); onSelect("split"); }}
          >
            <strong>分屏并排对照</strong>
            <small>{canSplitFork ? "左母右子，方便 A/B 对比" : "当前不可分屏"}</small>
          </button>
          <button
            type="button"
            role="menuitem"
            className="message-fork-menu-item"
            onClick={(event) => { event.stopPropagation(); setOpen(false); onSelect("switch"); }}
          >
            <strong>切到新分支</strong>
            <small>单窗专注推进新方案</small>
          </button>
        </div>,
        document.body
      )}
    </span>
  );
}

export const MessageView = memo(function MessageView({ message, executions, workspace, assistantName, assistantAvatar, onOpenArtifact, onOpenFile, onOpenDiff, onOpenFileDiff, onOpenRunReport, onOpenDeliverableUrl, onOpenPastedText, onPreviewImage, onHtmlAction, onCopy, onEdit, onRegenerate, onFork, canSplitFork = false, turnIndex, forkChildren = EMPTY_FORK_CHILDREN, onOpenForkChild, onShare, onRollback, rollbackStates, showThinking = true, hiddenThinkingLabel, busy = false, turnActive = false, timing, turnKey, revealed = false, onOpenTranscript, onOpenAutomationWorkbench, onOpenDirectSideChat, onOpenDirectRun, rootRef }: { message: ChatMessage; executions: ToolExecution[]; workspace?: string; assistantName?: string; assistantAvatar?: string; onOpenArtifact(artifact: Artifact): void; onOpenFile(relativePath: string, workspace?: string): void; onOpenDiff(execution: ToolExecution): void; onOpenFileDiff?(workspace: string, relativePath: string): void; onOpenRunReport?(run: AutomationRunRecord): void; onOpenDeliverableUrl?(url: string): void; onOpenPastedText?(item: NormalizedPastedTextAttachment): void; onPreviewImage?(image: LightboxImage): void; onHtmlAction(text: string): void; onCopy(message: ChatMessage): void; onEdit(message: ChatMessage): void; onRegenerate(message: ChatMessage): void; onFork?(message: ChatMessage, turnIndex: number, delivery: "split" | "switch"): void; canSplitFork?: boolean; turnIndex?: number; forkChildren?: readonly SessionSummary[]; onOpenForkChild?(child: SessionSummary, delivery: "split" | "switch"): void; onShare(message: ChatMessage, target: HTMLElement): Promise<void>; onRollback?(file: ReplyChangedFile): void; rollbackStates?: ReadonlyMap<string, "restored" | "deleted">; showThinking?: boolean; hiddenThinkingLabel?: string; busy?: boolean; turnActive?: boolean; timing?: TurnTiming; turnKey?: string; revealed?: boolean; onOpenTranscript?(delegation: DelegationProgress): void; onOpenAutomationWorkbench?(options?: { tab?: "overview" | "tasks" | "runs"; taskId?: string; highlight?: { runId: string; at: number } }): void; onOpenDirectSideChat?(agentId: string): void; onOpenDirectRun?(runId?: string, taskId?: string): void; /** 窗口化需要观察消息根元素（见 lib/timeline-window.ts）。 */ rootRef?: (element: HTMLElement | null) => void }): ReactNode {
  const text = messageText(message);
  const shareTargetRef = useRef<HTMLDivElement | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shared, setShared] = useState(false);
  const isControlMessage = message.control !== undefined;
  const hasShareableContent = Boolean(text);
  const changedFiles = changedFilesForMessage(message, executions);

  async function share(): Promise<void> {
    const target = shareTargetRef.current;
    if (!target || sharing) return;
    setSharing(true);
    setShared(false);
    try {
      await onShare(message, target);
      setShared(true);
      window.setTimeout(() => setShared(false), 1500);
    } finally {
      setSharing(false);
    }
  }

  const timeLabel = formatMessageClock(message.timestamp);
  const timeFull = formatFullDateTime(message.timestamp);

  if (message.role === "extension") {
    const images = message.blocks.filter((block): block is Extract<import("../../shared/protocol").MessageBlock, { type: "image" }> => block.type === "image");
    return (
      <article ref={rootRef} className="message message-extension" data-role="extension" data-turn-key={turnKey} data-revealed={revealed || undefined}>
        <div className="message-avatar extension-avatar" data-part="avatar"><Puzzle size={16} /></div>
        <div className="message-body extension-message-callout" data-part="bubble">
          <div className="extension-callout-head">
            <span className="extension-callout-pill">{extensionCalloutTitle(message.extension?.customType, message.extension?.details)}</span>
            {timeLabel && <time className="message-time extension-callout-time" title={timeFull}>{timeLabel}</time>}
          </div>
          {images.length > 0 && <div className="image-message-list">{images.map((block, index) => <ImageMessageBlock key={`${message.id}-extension-image-${index}`} block={block} />)}</div>}
          {text && <RichContent streaming={false} artifactPrefix={`${message.id}-extension`} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} workspace={workspace}>{text}</RichContent>}
        </div>
      </article>
    );
  }

  if (message.role === "user") {
    const images = message.blocks.filter((block): block is Extract<import("../../shared/protocol").MessageBlock, { type: "image" }> => block.type === "image");
    // 总控模式后台任务回报：收起为单行事件胶囊（无「我」头像与用户气泡），可点开看详情或跳工作台。
    const taskCallback = images.length === 0 ? parsePersonalTaskCallbackText(text) : undefined;
    if (taskCallback) {
      return (
        <article ref={rootRef} className="message message-task-callback" data-role="user" data-task-callback="true" data-status={taskCallback.status} data-turn-key={turnKey} data-revealed={revealed || undefined}>
          <TaskCallbackCapsule
            callback={taskCallback}
            timestamp={message.timestamp}
            onOpenFile={onOpenFile}
            onOpenFileDiff={onOpenFileDiff}
            onOpenRunReport={onOpenRunReport}
            onOpenDeliverableUrl={onOpenDeliverableUrl}
            onOpenAutomationWorkbench={onOpenAutomationWorkbench}
          />
        </article>
      );
    }
    const { text: cleanBaseText, fileAttachments, pastedTexts, imagePaths } = cleanUserDisplayText(message);
    const imageNames = imageNamesForMessage(message, imagePaths);
    // 定时任务 / 选区修改 / 浏览器拾取 / 继续开发作品先在完整原文上识别，再对其正文做行内芯片渲染。
    const scheduled = parseScheduledReminderText(cleanBaseText);
    const displayBody = scheduled ? scheduled.body : cleanBaseText;
    const previewSelection = scheduled ? undefined : parsePreviewSelectionText(displayBody);
    const browserPick = scheduled || previewSelection ? undefined : parseBrowserPickText(displayBody);
    const galleryDev = scheduled || previewSelection || browserPick ? undefined : parseGalleryDevMessage(displayBody);
    const panelContext = scheduled || previewSelection || browserPick || galleryDev ? undefined : parsePanelContextMessage(displayBody);
    const bodyTextForInline = previewSelection
      ? previewSelection.feedback
      : browserPick
        ? browserPick.note
        : galleryDev
          ? galleryDev.note
          : panelContext
            ? panelContext.note
            : displayBody;
    // @文件/目录引用、Skill/命令、粘贴文本与附件按输入顺序渲染在正文中；未出现在正文里的历史项仍在顶部兜底展示。
    const {
      parts: inlineParts,
      leadingInvocations,
      leadingPastedTexts,
      leadingFileAttachments
    } = tokenizeUserMessageInline(bodyTextForInline, message.invocations, {
      pastedTexts,
      fileAttachments,
      imageNames
    });
    const hasMetaChips = Boolean(leadingInvocations.length > 0 || scheduled);
    const renderInlineParts = (parts: readonly UserMessageInlinePart[]): ReactNode => parts.map((part, index) => {
      if (part.type === "text") return <Fragment key={`t-${index}`}>{part.text}</Fragment>;
      if (part.type === "mention") {
        return (
          <button
            type="button"
            className={`message-skill-badge msg-chip is-mention is-inline${part.isFolder ? " is-folder" : ""}`}
            key={`m-${index}-${part.token}`}
            title={part.isFolder ? (workspace ? `在文件管理器中打开目录：${part.token}` : part.token) : (workspace ? `打开引用文件：${part.token}` : part.token)}
            onClick={() => {
              if (!workspace) return;
              if (part.isFolder) {
                if (part.cleanPath) void window.piDesktop.revealInExplorer?.(workspace, part.cleanPath).catch(() => undefined);
                return;
              }
              onOpenFile(part.token, workspace);
            }}
          >
            {part.isFolder ? <Folder size={13} className="mention-folder-icon" /> : <FileTypeIcon path={part.token} size={13} />}
            <strong>{part.label}</strong>
          </button>
        );
      }
      if (part.type === "pastedText") {
        return (
          <button
            type="button"
            className="message-skill-badge msg-chip is-pasted-text is-inline"
            key={`pt-${index}-${part.id}`}
            title={`${part.name}（${part.content.length} 字 · 点击查看全文）`}
            onClick={() => onOpenPastedText?.({ kind: "text", id: part.id, name: part.name, content: part.content })}
          >
            <FileText size={12} />
            <strong>{part.name}</strong>
            <small className="msg-chip-badge">{formatPastedTextBadge(part.content)}</small>
          </button>
        );
      }
      if (part.type === "fileAttachment") {
        return (
          <button
            type="button"
            className="message-skill-badge msg-chip is-mention is-attachment-file is-inline"
            key={`fa-${index}-${part.relativePath}`}
            title={workspace ? `打开附件：${part.relativePath}` : part.relativePath}
            onClick={() => { if (workspace) onOpenFile(part.relativePath, workspace); }}
          >
            <FileTypeIcon path={part.relativePath || part.name} size={13} />
            <strong>{part.name}</strong>
          </button>
        );
      }
      if (part.type === "imageAttachment") {
        const block = images[part.index];
        return (
          <button
            type="button"
            className="message-skill-badge msg-chip is-attachment-image is-inline"
            key={`ia-${index}-${part.name}`}
            title={block ? `点击放大预览：${part.name}` : part.name}
            onClick={() => {
              if (block && onPreviewImage) {
                onPreviewImage({ src: cachedImageSrc(block, block.mimeType, block.data), alt: part.name });
              }
            }}
          >
            {block
              ? <img className="msg-chip-thumb" src={cachedImageSrc(block, block.mimeType, block.data)} alt="" />
              : <ImageIcon size={12} />}
            <strong>{part.name}</strong>
          </button>
        );
      }
      return (
        <span className={`message-skill-badge msg-chip is-${part.kind} is-inline`} key={`i-${index}-${part.kind}:${part.name}`}>
          {part.kind === "skill" ? <Puzzle size={12} /> : <Zap size={12} />}
          <strong>{part.kind === "skill" ? part.name : `/${part.name}`}</strong>
        </span>
      );
    });
    return (
      <article ref={rootRef} className="message message-user" data-role="user" data-turn-key={turnKey} data-revealed={revealed || undefined}>
        <div className="message-avatar user-avatar" data-part="avatar">我</div>
        <div className="message-body message-bubble" data-part="bubble">
          {hasMetaChips && (
            <div className="message-user-chips">
              {leadingInvocations.map((item) => (
                <span className={`message-skill-badge msg-chip is-${item.kind}`} key={`${item.kind}:${item.name}`}>
                  {item.kind === "skill" ? <Puzzle size={12} /> : <Zap size={12} />}
                  <strong>{item.kind === "skill" ? item.name : `/${item.name}`}</strong>
                </span>
              ))}
              {scheduled && (
                <span className="message-skill-badge message-schedule-badge msg-chip is-schedule">
                  <Clock size={12} />
                  <strong>定时任务{scheduled.title ? ` · ${scheduled.title}` : ""}</strong>
                </span>
              )}
            </div>
          )}
          {(leadingFileAttachments.length > 0 || leadingPastedTexts.length > 0) && (
            <div className="message-user-attachments">
              {leadingFileAttachments.map((file) => (
                <button
                  type="button"
                  className="message-attachment-card"
                  key={file.relativePath}
                  title={workspace ? `打开附件：${file.relativePath}` : file.relativePath}
                  onClick={() => { if (workspace) onOpenFile(file.relativePath, workspace); }}
                >
                  <FileTypeIcon path={file.relativePath || file.name} size={16} tile />
                  <span className="message-attachment-meta">
                    <strong>{file.name}</strong>
                    <small>{fileAttachmentSubtitle(file.relativePath, file.name)}</small>
                  </span>
                </button>
              ))}
              {leadingPastedTexts.map((item) => (
                <button
                  type="button"
                  className="message-attachment-card"
                  key={item.id}
                  title={`${item.name}（${item.content.length} 字 · 点击查看全文）`}
                  onClick={() => onOpenPastedText?.(item)}
                >
                  <span className="message-pasted-text-tile" aria-hidden="true"><FileText size={16} /></span>
                  <span className="message-attachment-meta">
                    <strong>{item.name}</strong>
                    <small>{`粘贴文本 · ${item.content.length} 字`}</small>
                  </span>
                </button>
              ))}
            </div>
          )}
          {images.length > 0 && <div className="image-message-list">{images.map((block, index) => <ImageMessageBlock key={`${message.id}-image-${index}`} block={block} />)}</div>}
          {previewSelection ? (
            <>
              <details className="message-context-card is-selection">
                <summary className="message-context-summary">
                  <Quote size={12} className="message-context-icon" />
                  <span className="message-context-tag">选区修改</span>
                  <FileTypeIcon path={previewSelection.source} size={12} />
                  <strong className="message-context-source" title={previewSelection.source}>{cleanAttachmentDisplayName(previewSelection.source) || previewSelection.source}</strong>
                  <span className="message-context-preview">{previewSelection.selectedText}</span>
                  <ChevronDown size={12} className="message-context-chevron" />
                </summary>
                <div className="message-context-body">
                  <div className="message-context-meta">来源：{previewSelection.source}</div>
                  <pre className="message-context-snippet">{previewSelection.selectedText}</pre>
                </div>
              </details>
              {inlineParts.length > 0 && <p className="user-text">{renderInlineParts(inlineParts)}</p>}
            </>
          ) : browserPick ? (
            <>
              <details className="message-context-card is-browser">
                <summary className="message-context-summary">
                  <Globe2 size={12} className="message-context-icon" />
                  <span className="message-context-tag">浏览器元素</span>
                  <strong className="message-context-source" title={browserPick.element}>{browserPick.element}</strong>
                  <span className="message-context-preview" title={browserPick.url}>{browserPick.url}</span>
                  <ChevronDown size={12} className="message-context-chevron" />
                </summary>
                <div className="message-context-body">
                  <div className="message-context-meta">页面：{browserPick.url}</div>
                  {browserPick.path && <div className="message-context-meta">路径：{browserPick.path}</div>}
                  {browserPick.href && <div className="message-context-meta">链接：{browserPick.href}</div>}
                  {browserPick.snippet && <pre className="message-context-snippet">{browserPick.snippet}</pre>}
                </div>
              </details>
              {inlineParts.length > 0 && <p className="user-text">{renderInlineParts(inlineParts)}</p>}
            </>
          ) : galleryDev ? (
            <>
              <details className="message-context-card is-gallery">
                <summary className="message-context-summary">
                  <Hammer size={12} className="message-context-icon" />
                  <span className="message-context-tag">继续开发</span>
                  <strong className="message-context-source" title={galleryDev.title}>{galleryDev.title}</strong>
                  {galleryDev.entry && <span className="message-context-preview" title={galleryDev.entry}>{galleryDev.entry}</span>}
                  <ChevronDown size={12} className="message-context-chevron" />
                </summary>
                <div className="message-context-body">
                  {galleryDev.appId && <div className="message-context-meta">作品 ID：{galleryDev.appId}</div>}
                  {galleryDev.kind && <div className="message-context-meta">类型：{galleryDev.kind}</div>}
                  {galleryDev.entry && <div className="message-context-meta">入口：{galleryDev.entry}</div>}
                  {galleryDev.command && <div className="message-context-meta">启动命令：{galleryDev.command}</div>}
                  {galleryDev.url && <div className="message-context-meta">服务地址：{galleryDev.url}</div>}
                </div>
              </details>
              {inlineParts.length > 0 && <p className="user-text">{renderInlineParts(inlineParts)}</p>}
            </>
          ) : panelContext ? (
            <>
              <details className="message-context-card is-panel-context">
                <summary className="message-context-summary">
                  <AppWindow size={12} className="message-context-icon" />
                  <span className="message-context-tag">微应用上下文</span>
                  <strong className="message-context-source">
                    {panelContext.capsules.length === 1
                      ? (panelContext.capsules[0]!.badge ? `[${panelContext.capsules[0]!.badge}] ${panelContext.capsules[0]!.title}` : panelContext.capsules[0]!.title)
                      : `${panelContext.capsules.length} 条上下文胶囊`}
                  </strong>
                  {panelContext.capsules[0]?.source && <span className="message-context-preview">{panelContext.capsules[0].source}</span>}
                  <ChevronDown size={12} className="message-context-chevron" />
                </summary>
                <div className="message-context-body">
                  {panelContext.capsules.map((cap, idx) => (
                    <div key={`${cap.title}-${idx}`} className="message-context-meta">
                      {cap.badge ? `[${cap.badge}] ` : ""}{cap.title}{cap.source ? `（${cap.source}）` : ""}{cap.summary ? ` · ${cap.summary}` : ""}
                    </div>
                  ))}
                  <pre className="message-context-snippet">{panelContext.contextBlock}</pre>
                </div>
              </details>
              {inlineParts.length > 0 && <p className="user-text">{renderInlineParts(inlineParts)}</p>}
            </>
          ) : (
            inlineParts.length > 0 && <p className="user-text">{renderInlineParts(inlineParts)}</p>
          )}
        </div>
        {(timeLabel || !isControlMessage) && (
          <div className="message-foot">
            {timeLabel && <time className="message-time" title={timeFull}>{timeLabel}</time>}
            {!isControlMessage && (
              <div className="message-actions" data-part="actions">
                <button type="button" data-control="copy" title="复制" aria-label="复制用户消息" onClick={() => onCopy(message)}><Copy size={13} /></button>
                <button type="button" data-control="edit" title="重新编辑" aria-label="重新编辑用户消息" onClick={() => onEdit(message)}><Pencil size={13} /></button>
                {onFork && !busy && turnIndex !== undefined && (
                  <ForkMenuButton
                    title="分叉改问"
                    ariaLabel="从此提问前分叉改问"
                    align="right"
                    canSplitFork={canSplitFork}
                    onSelect={(delivery) => onFork(message, turnIndex, delivery)}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </article>
    );
  }

  const effectiveAssistantName = message.directAgent?.name ?? assistantName;
  // 专职助手气泡严禁回落到总控主头像（没配自定义图片时应渲染专职助手首字徽标）。
  const effectiveAssistantAvatar = message.directAgent ? message.directAgent.avatar : assistantAvatar;
  const directWorkspaceName = message.directAgent?.workspace
    ? message.directAgent.workspace.split(/[\\/]/u).filter(Boolean).at(-1) ?? message.directAgent.workspace
    : undefined;
  const isDirectDispatching = message.directAgent?.stage === "dispatch";

  return (
    <article ref={rootRef} className={`message message-assistant${message.directAgent ? " is-direct-agent" : ""}${isDirectDispatching ? " is-direct-dispatch" : ""}`} data-role="assistant" data-turn-key={turnKey} data-revealed={revealed || undefined}>
      <AgentAvatar name={effectiveAssistantName} avatar={effectiveAssistantAvatar} className="message-avatar pi-avatar" part="avatar" />
      <div className="message-body message-bubble" data-part="bubble">
        {message.directAgent && (
          <div className="direct-agent-header">
            <span className="direct-agent-identity">
              <strong className="direct-agent-name">{message.directAgent.name}</strong>
              <span className="direct-agent-badge">专职助手</span>
              {directWorkspaceName && <span className="direct-agent-ws" title={message.directAgent.workspace}>{directWorkspaceName}</span>}
              {message.directAgent.statusLabel && (
                <span className={`direct-agent-status${isDirectDispatching ? " is-running" : ""}`}>
                  {isDirectDispatching ? <LoaderCircle size={11} className="spinning" /> : null}
                  {message.directAgent.statusLabel}
                  {message.directAgent.changedFileCount ? ` · 改动 ${message.directAgent.changedFileCount} 文件` : ""}
                  {message.directAgent.worktreeBranch ? ` · ${message.directAgent.worktreeBranch}` : ""}
                </span>
              )}
            </span>
            <span className="direct-agent-actions">
              {(message.directAgent.runId || message.directAgent.taskId) && onOpenDirectRun && (
                <button
                  type="button"
                  className="direct-agent-action-btn"
                  title="查看该专职助手本次执行的完整对话"
                  onClick={() => onOpenDirectRun(message.directAgent!.runId, message.directAgent!.taskId)}
                >
                  进入完整对话
                </button>
              )}
              {onOpenDirectSideChat && (
                <button
                  type="button"
                  className="direct-agent-action-btn"
                  title={`与「${message.directAgent.name}」开一条独立的专属深聊支线`}
                  onClick={() => onOpenDirectSideChat(message.directAgent!.id)}
                >
                  拉进专属支线
                </button>
              )}
            </span>
          </div>
        )}
        <div className="assistant-share-content" ref={shareTargetRef}>
          <ActionTimeline message={message} executions={executions} turnActive={turnActive} showThinking={showThinking} thinkingLabel={hiddenThinkingLabel} onOpenArtifact={onOpenArtifact} onHtmlAction={onHtmlAction} timing={timing} onOpenTranscript={onOpenTranscript} workspace={workspace} />
          {message.error && <p className="inline-error"><AlertCircle size={15} /><span>{message.error}</span></p>}
          {message.aborted && <p className="inline-abort"><CircleStop size={14} /><span>已停止生成</span></p>}
        </div>
        {changedFiles.length > 0 && <ChangedFilesPanel files={changedFiles} workspace={workspace} onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} onRollback={onRollback} rollbackStates={rollbackStates} rollbackDisabled={busy} />}
      </div>
      {(timeLabel || (!isControlMessage && !message.streaming && !busy)) && (
        <div className="message-foot">
          {timeLabel && <time className="message-time" title={timeFull}>{timeLabel}</time>}
          {!isControlMessage && !message.streaming && !busy && (
            <div className="message-actions" data-part="actions">
              {!message.directAgent && (
                <button type="button" data-control="regenerate" title="重新生成" aria-label="重新生成回复" onClick={() => onRegenerate(message)}><RefreshCw size={13} /></button>
              )}
              {!message.directAgent && onFork && turnIndex !== undefined && (
                <ForkMenuButton
                  title="从此节点分叉"
                  ariaLabel="从此回复后创建新分支"
                  align="left"
                  canSplitFork={canSplitFork}
                  onSelect={(delivery) => onFork(message, turnIndex, delivery)}
                />
              )}
              <button type="button" data-control="copy" title="复制" aria-label="复制 AI 回复" onClick={() => onCopy(message)}><Copy size={13} /></button>
              {hasShareableContent && <button type="button" data-control="share" title={sharing ? "正在生成图片" : shared ? "已复制图片" : "分享图片"} aria-label={sharing ? "正在生成回复图片" : shared ? "回复图片已复制" : "分享 AI 回复图片"} disabled={sharing} onClick={() => void share()}>{sharing ? <LoaderCircle size={13} className="spinning" /> : shared ? <Check size={13} /> : <Share2 size={13} />}</button>}
            </div>
          )}
        </div>
      )}
      {forkChildren.length > 0 && onOpenForkChild && (
        <div className="fork-anchor-row">
          <button
            type="button"
            className="fork-anchor-pill"
            onClick={() => onOpenForkChild(forkChildren[0]!, canSplitFork ? "split" : "switch")}
          >
            <GitBranch size={11} />
            <span>
              {turnIndex ? `第 ${turnIndex} 轮` : "此节点"}已分叉
              {forkChildren.length > 1 ? ` (${forkChildren.length})` : ""} · 查看分支
            </span>
          </button>
        </div>
      )}
      {timing && (isControlMessage ? <CompactTimingMeta timing={timing} /> : <TimingMeta timing={timing} />)}
    </article>
  );
});

/**
 * 时间线条目：`live=false` 时只留**等高占位**（见 lib/timeline-window.ts 的取舍说明）。
 * 占位保留 `data-turn-key`（缩略导航的锚点语义不变）与 `.message` 类（主题/CSS 关系不变）。
 */
export const TimelineEntry = memo(function TimelineEntry({ live, placeholderHeight, entryKey, entryTurnKey, register, onEntryRendered, ...messageProps }: ComponentProps<typeof MessageView> & {
  live: boolean;
  placeholderHeight: number;
  entryKey: string;
  entryTurnKey?: string;
  register: (key: string, element: HTMLElement | null) => void;
  onEntryRendered: (key: string, element: HTMLElement) => void;
}): ReactNode {
  const elementRef = useRef<HTMLElement | null>(null);
  const rootRef = useCallback((element: HTMLElement | null) => {
    elementRef.current = element;
    register(entryKey, element);
  }, [entryKey, register]);
  // 展开后（或首次真实渲染后）把实测高度写回缓存，并让调用方决定是否补偿滚动。
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (live && element) onEntryRendered(entryKey, element);
  }, [entryKey, live, onEntryRendered]);
  if (!live) {
    return <div ref={rootRef} className="message message-tombstone" data-role="tombstone" data-tombstone="true" data-turn-key={entryTurnKey} style={{ height: placeholderHeight }} />;
  }
  return <MessageView {...messageProps} rootRef={rootRef} />;
});

export interface ConversationPaneProps {
  /** 本格绑定的会话 id；单窗口空态（未开工作区）为 undefined。 */
  sessionId: string | undefined;
  /** 分屏紧凑模式：渲染格子头部。 */
  compact?: boolean;
  /** 是否焦点格（决定 PanelDock 渲染与主题态）。 */
  focused?: boolean;
  maximized?: boolean;
  /** 分屏头部展示的会话标题（App 从 sessions 列表解析）。 */
  title?: string;
  /** 侧栏圆点语义（分屏头部展示运行状态）。 */
  runStatus?: SessionRunStatus;
  /** 任务/记忆面板只在焦点格（单窗口）渲染。 */
  showDock?: boolean;
  /** Personal 模式内联查看后台工作区会话时由上层统一渲染头部条，避免与自动化来源条双重堆叠。 */
  hideAutomationOriginBanner?: boolean;
  onFocus?(): void;
  onClose?(): void;
  onToggleMaximize?(): void;
  /** 会话级 /new：单窗口 = App 新建话题；分屏 = 替换本格。 */
  onNewSession(): Promise<void> | void;
  /** App 层主动写入通道注册（browser-pick / html action 路由到焦点格）。 */
  registerComposerApi?(api: PaneComposerApi | undefined, sessionId: string | undefined): void;
  draftStore?: PaneDraftStore;
  onOpenArtifact(artifact: Artifact): void;
  onOpenFile(relativePath: string, workspace?: string): void;
  onOpenDiff(execution: ToolExecution): void;
  onOpenFileDiff?(workspace: string, relativePath: string): void;
  onOpenRunReport?(run: AutomationRunRecord): void;
  onOpenDeliverableUrl?(url: string): void;
  onOpenPlanDetail(detail: string): void;
  /** 记忆面板点击主题：在右侧预览窗口打开该主题的 markdown 正文。 */
  onOpenMemoryTopic(entry: MemoryEntry): void;
  /** 打开记忆中心（卡片墙 + 索引预览）；缺省时面板不显示入口。 */
  onOpenMemoryCenter?(): void;
  /** 打开上下文中心（会话成分页）；缺省时上下文弹层不显示「查看全部成分」入口。 */
  onOpenContextCenter?(): void;
  /** 打开任务工作台（自动化会话顶部来源条返回用）。 */
  onOpenAutomationWorkbench?(options?: { tab?: "today" | "overview" | "calendar" | "tasks" | "runs"; taskId?: string; highlight?: { runId: string; at: number } }): void;
  /** 查看委派子代理的完整记录（App 层弹只读弹窗）。 */
  onOpenTranscript?(delegation: DelegationProgress): void;
  /** 会话操作失败提示（App 层 toast）。传 undefined 清除。 */
  onActionError(message?: string): void;
  /** 回滚该回复内单个文件的改动（App 层弹确认对话框后发命令）。缺省不显示回滚按钮。 */
  onRollback?(file: ReplyChangedFile): void;
  /** 从任意消息节点非破坏性分叉创建新分支。 */
  onForkMessage?(input: { sourceSessionId: string; message: ChatMessage; turnIndex: number; delivery: "split" | "switch" }): void;
  /** 当前是否允许「分屏并排对照」（工程模式且分屏格数未达上限）。 */
  canSplitFork?: boolean;
  /** 当前分屏是否已同时展示母会话（若已展示则溯源条隐藏「与母会话分屏对照」）。 */
  isSplitWithParent?: boolean;
  /** 当前分屏中的所有 sessionId 集合（供格子自行判定母/子徽标，解耦 App 的 renderSplitLeaf 依赖）。 */
  splitPaneIds?: ReadonlySet<string>;
  /** 从分支溯源条跳回母会话或与母会话分屏对照。 */
  onOpenForkParent?(fork: SessionForkInfo, delivery: "switch" | "split"): void;
  /** 从母会话分叉锚点打开对应子分支。 */
  onOpenForkChild?(child: SessionSummary, delivery: "split" | "switch"): void;
  /** 总控模式空态主页（今日驾驶舱）；缺省不改变既有空态行为。 */
  renderPersonalHome?(): ReactNode;
  /** Personal 主线 `@助手` / `@项目` / `@规则:` 确定性直呼候选与专属支线回调。 */
  personalMentionContext?: PersonalMentionCandidates & {
    homeWorkspace?: string;
    agentWorkspaces?: Readonly<Record<string, string>>;
    knownWorkspaces?: readonly KnownWorkspaceCandidate[];
    onOpenDirectSideChat?: (agentId: string) => void;
    onOpenDirectRun?: (runId?: string, taskId?: string) => void;
  };
  /** 工程模式空态顶部的极轻 32px 今日提示条；仅在无消息且非生成中显示。 */
  emptyTopBanner?: ReactNode;
  /**
   * 空态（landing）里渲染的「作品墙」内容。缺省时退回原有的「今天想开发什么？」
   * 空态。为什么要靠 App 传：作品清单与运行/发布动作都在 App 层（与顶栏下拉
   * 共用同一套行为），且分屏下各格子传同一份（作品墙不是会话级数据）。
   */
  renderLanding?(): ReactNode;
}

/**
 * 单个会话区（时间线 + 提问面板 + 完整输入框）。单窗口与分屏格子共用：
 * 通过 sessionId 订阅自己的数据切片（焦点格 = 主快照，parked 格 =
 * store.paneStates），所有发送类命令都携带本格 sessionId，多个格子并发
 * 运行互不干扰。
 *
 * memo：格子 props（含 App 层稳定化的分屏回调）在无关渲染中保持身份，
 * 拖动分隔条等布局变化只重渲染受影响的 split 容器；会话数据经 usePaneData
 * 订阅 store，不依赖 props 驱动更新。
 */
export const ConversationPane = memo(function ConversationPane({
  sessionId,
  compact = false,
  focused = false,
  maximized = false,
  title,
  runStatus,
  showDock = false,
  hideAutomationOriginBanner = false,
  onFocus,
  onClose,
  onToggleMaximize,
  onNewSession,
  registerComposerApi,
  draftStore,
  onOpenArtifact,
  onOpenFile,
  onOpenDiff,
  onOpenFileDiff,
  onOpenRunReport,
  onOpenDeliverableUrl,
  onOpenPlanDetail,
  onOpenMemoryTopic,
  onOpenMemoryCenter,
  onOpenContextCenter,
  onOpenAutomationWorkbench,
  onOpenTranscript,
  onActionError,
  onRollback,
  onForkMessage,
  canSplitFork = false,
  isSplitWithParent = false,
  splitPaneIds,
  onOpenForkParent,
  onOpenForkChild,
  renderPersonalHome,
  personalMentionContext,
  emptyTopBanner,
  renderLanding
}: ConversationPaneProps): ReactNode {
  const data = usePaneData(sessionId);
  const settings = useDesktopStore((state) => state.settings);
  const agentOptions = useMemo(() => settings.agents.filter((agent) => !agent.archived), [settings.agents]);
  const sessionSummary = useDesktopStore((state) => {
    const id = sessionId ?? state.snapshot.sessionId;
    return id ? state.snapshot.sessions.find((item) => item.id === id) : undefined;
  });
  const isPersonalMainPane = data.agentId === PERSONAL_BUILTIN_AGENT_ID
    || sessionSummary?.origin?.kind === "personal";
  const matchedAgent = settings.agents.find((agent) => agent.id === data.agentId);
  const currentAgentName = isPersonalMainPane
    ? resolvePersonalDisplayName(settings.agents, settings.personal)
    : (matchedAgent?.name ?? data.agentName ?? "助手");
  const currentAgentAvatar = isPersonalMainPane
    ? resolvePersonalAvatar(settings.agents, settings.personal)
    : matchedAgent?.avatar;
  const [teamBoardOpen, setTeamBoardOpen] = useState(false);
  const [teamBoardMode, setTeamBoardMode] = useState<"dock" | "full">("dock");
  const [teamBoardWidth, setTeamBoardWidth] = useState(424);
  const [teamBoardSelected, setTeamBoardSelected] = useState<string>();
  // 本会话已回滚标记（callId → 动作）：产物行内任一调用 id 命中即显示已回滚徽标。
  const rollbacks = useDesktopStore((state) => state.rollbacks);
  const rollbackStates = useMemo(() => {
    const prefix = `${data.sessionId ?? ""}:`;
    if (prefix === ":") return undefined;
    let hit = false;
    const map = new Map<string, "restored" | "deleted">();
    for (const [key, action] of Object.entries(rollbacks)) {
      if (key.startsWith(prefix)) {
        map.set(key.slice(prefix.length), action);
        hit = true;
      }
    }
    return hit ? map : undefined;
  }, [data.sessionId, rollbacks]);
  const models = useDesktopStore((state) => state.models);
  const providers = useDesktopStore((state) => state.providers);
  const resources = useDesktopStore((state) => state.resources);
  const automationTasks = useDesktopStore((state) => state.automation);
  const automationRuns = useDesktopStore((state) => state.automationRuns);
  const automationQueue = useDesktopStore((state) => state.automationQueue);
  const automationOrigin = useMemo(() => {
    const currentId = data.sessionId ?? sessionId;
    if (!currentId || isPersonalMainPane) return undefined;
    const isAuto = sessionSummary ? isAutomationSessionSummary(sessionSummary) : false;
    const origin = sessionSummary?.origin?.kind === "automation" ? sessionSummary.origin : undefined;
    const matchedRun = automationRuns.find((run) => run.sessionId === currentId && isBackgroundAutomationRun(run));
    const activeEntry = automationQueue.active.find((entry) => entry.sessionId === currentId || (origin?.taskId && entry.taskId === origin.taskId));
    if (!isAuto && !origin && !matchedRun && !activeEntry) return undefined;
    const taskId = origin?.taskId ?? matchedRun?.taskId ?? activeEntry?.taskId;
    const task = taskId ? automationTasks.find((item) => item.id === taskId) : undefined;
    const taskRuns = taskId
      ? automationRuns.filter((run) => run.taskId === taskId && run.status !== "skipped" && Boolean(run.sessionId))
      : [];
    const currentIndex = matchedRun ? taskRuns.findIndex((run) => run.id === matchedRun.id) : -1;
    const newerRun = currentIndex > 0 ? taskRuns[currentIndex - 1] : undefined;
    const olderRun = currentIndex >= 0 && currentIndex + 1 < taskRuns.length ? taskRuns[currentIndex + 1] : undefined;
    const running = Boolean(activeEntry) || data.busy;
    return {
      taskId,
      task,
      taskName: task?.name ?? origin?.taskName ?? matchedRun?.taskName ?? activeEntry?.taskName ?? sessionSummary?.title.replace(/^自动化 · /u, "") ?? "自动化任务",
      run: matchedRun,
      activeEntry,
      running,
      newerRun,
      olderRun
    };
  }, [data.sessionId, data.busy, sessionId, isPersonalMainPane, sessionSummary, automationTasks, automationRuns, automationQueue.active]);
  const ready = useDesktopStore((state) => state.ready);
  const questions = useDesktopStore((state) => state.questions);
  const question = currentQuestionRequest(questions, data.sessionId);
  const showThinking = settings.appearance.showThinking;
  // 最近一条命令级失败（带所属会话）：本格据此收起乐观待回复并给内联提示。
  const commandError = useDesktopStore((state) => state.commandError);
  /** composer 上方状态条堆栈是否出现（计划 / 团队共用同一个容器）。 */
  const composerStatusStackVisible = data.planMode || (data.team?.members.length ?? 0) > 0;

  // 输入框有序行内段：文字与 @文件 / Skill / 自定义命令芯片按输入顺序混排，不再堆到输入框上方。
  const initialSegments = useMemo<ComposerSegment[]>(
    () => deserializeComposerDraft(sessionId !== undefined ? draftStore?.load(sessionId) : undefined),
    // 仅首次挂载取初始草稿；后续会话切换由下方 effect 主动切换。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [composerSegments, setComposerSegments] = useState<ComposerSegment[]>(initialSegments);
  const composerSegmentsRef = useRef<ComposerSegment[]>(composerSegments);
  composerSegmentsRef.current = composerSegments;
  // 光标处的活跃 @ / 触发器（由 ComposerInlineEditor 实时检测并回传）。
  const [activeToken, setActiveToken] = useState<ActiveInlineToken | undefined>(undefined);
  const [slashDismissedToken, setSlashDismissedToken] = useState<string>();
  const [editingMessageTimestamp, setEditingMessageTimestamp] = useState<number>();
  // 本地待回复计时必须绑定发起回合时的会话：跨会话/跨格子同时执行时 busy 恒为
  // true，按 busy 清理的 effect 不会触发；绑定 sessionId 后格子间自动失效。
  const [localTurn, setLocalTurn] = useState<LocalTurn>();
  // 最近一次「本格发送被运行时拒了」：就地内联提示（发送前已清空输入框，光靠
  // 右下角 toast 用户很容易错过）。只对本格生效，会切会话自动隐藏。
  const [sendFailure, setSendFailure] = useState<{ sessionId?: string; message: string; at: number }>();
  const [attachments, setAttachments] = useState<ComposerAttachmentEntry[]>([]);
  const [attachmentError, setAttachmentError] = useState<string>();
  // composerBridge 跨层合并附件时读取的镜像：api 闭包固定在首次挂载，状态经 ref 同步。
  const attachmentsRef = useRef<ComposerAttachmentEntry[]>([]);
  useEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
  // 输入框行内图片胶囊或历史气泡图片胶囊的放大预览（复用 image-lightbox 模式）。
  const [previewingLightboxImage, setPreviewingLightboxImage] = useState<LightboxImage | undefined>(undefined);
  // 粘贴文本附件的展开编辑 / 只读查看弹窗。
  const [textModalTarget, setTextModalTarget] = useState<TextAttachmentModalTarget | undefined>(undefined);
  const [accessModeMenuOpen, setAccessModeMenuOpen] = useState(false);
  const [composerMenu, setComposerMenu] = useState<"model" | "thinking" | "agent">();
  // 上下文占用明细卡（点击 chip 展开，dsh ContextMeter 同款三段构成）。
  const [contextUsageOpen, setContextUsageOpen] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionResults, setMentionResults] = useState<WorkspaceFileSearchEntry[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedToken, setMentionDismissedToken] = useState<string>();
  // 作品「继续开发」上下文芯片：挂在输入框上方，正文留空给用户输入修改需求，发送时再自动附带精简上下文。
  const [galleryContext, setGalleryContext] = useState<GalleryDevContextChip | undefined>(undefined);
  const [panelCapsules, setPanelCapsules] = useState<PanelContextCapsule[]>([]);
  const [expandedPanelCapsuleId, setExpandedPanelCapsuleId] = useState<string | undefined>(undefined);

  const accessModeMenuRef = useRef<HTMLDivElement>(null);
  const contextUsageRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const editorRef = useRef<ComposerInlineEditorHandle>(null);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const mentionMenuRef = useRef<HTMLDivElement>(null);
  const questionPanelRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const bottomScrollFrameRef = useRef<number | undefined>(undefined);
  const requestBottomScroll = useCallback((): void => {
    if (bottomScrollFrameRef.current !== undefined) return;
    bottomScrollFrameRef.current = window.requestAnimationFrame(() => {
      bottomScrollFrameRef.current = undefined;
      const timeline = timelineRef.current;
      if (timeline && stickToBottomRef.current) timeline.scrollTo({ top: timeline.scrollHeight, behavior: "auto" });
    });
  }, []);
  useEffect(() => () => {
    if (bottomScrollFrameRef.current !== undefined) window.cancelAnimationFrame(bottomScrollFrameRef.current);
  }, []);
  // 默认粘底：单窗口切会话、分屏格子打开都直接位于底部（最新消息），保持与
  // 单窗口一致；用户上滚历史时 stickToBottom 置假、停止跟随，滚到底即恢复。
  const stickToBottomRef = useRef(true);
  // 初始 undefined：任何新挂载（分屏格子初次、分屏回归单窗口、应用启动）首次都
  // 按「会话切换」处理，直接 auto 瞬跳到底部（无平滑滚动动画）。若初始等于 sessionId，
  // 新挂载会走 idle 的 smooth 滚动，正是「从顶滚到底部」动画的来源。
  const previousSessionIdRef = useRef<string | undefined>(undefined);
  // 同上的第二把尺：**渲染数据的**会话身份（data.sessionId）。水合/分屏首批数据
  // 可能晚于 prop 一帧到达，那时内容「空 → 整个会话」地换入，只比 prop 会漏判。
  const previousRenderedSessionIdRef = useRef<string | undefined>(undefined);
  const previousDraftSessionIdRef = useRef<string | undefined>(sessionId);
  // 时间线窗口化（T10，见 lib/timeline-window.ts）：只给「±1 屏内 / 尾部若干条 / 跳转目标 /
  // Ctrl+F 临时展开」的条目渲染真实内容，其余留等高占位——长会话首帧不再解析全部 markdown
  // （实测 400 条：16,612 节点 / 1,747 ms → 3,472 节点 / 404 ms）。
  const [windowVisibleKeys, setWindowVisibleKeys] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [windowExpandAll, setWindowExpandAll] = useState(false);
  const [windowPinned, setWindowPinned] = useState<{ key: string; nonce: number } | undefined>(undefined);
  // 检索跳转：待定位目标来自 store（侧栏点击写入），高亮 2 秒后自动消退。
  const pendingReveal = useDesktopStore((state) => state.pendingReveal);
  const [revealedKey, setRevealedKey] = useState<string | undefined>(undefined);
  const revealHandledRef = useRef(0);
  // 键由原 uuid 改为 sessionId::uuid，避免切换会话时拿错高度缓存
  const windowHeightsRef = useRef(new Map<string, number>());
  const windowObserverRef = useRef<TimelineObserver | undefined>(undefined);
  // 已挂载条目的元素表（key → 元素）。观察器是在**父组件的 layout effect** 里建的，
  // 而条目的 ref 回调在同一提交里先于它执行——那时 `windowObserverRef.current` 还是
  // undefined，注册会被静默丢掉，且条目的 ref 是稳定引用、不会重新挂载。所以这里留
  // 一份元素表，观察器（重）建后补注册一遍（见下方 useLayoutEffect）。
  const windowElementsRef = useRef(new Map<string, HTMLElement>());
  const [activeTurnKey, setActiveTurnKey] = useState<string | undefined>(undefined);
  const activeTurnKeyRef = useRef<string | undefined>(undefined);
  activeTurnKeyRef.current = activeTurnKey;
  const handleComposerSegmentsChange = useCallback((segments: ComposerSegment[]): void => {
    composerSegmentsRef.current = segments;
    setComposerSegments(segments);
    // 行内附件胶囊被 Backspace 或 × 删除后，同步清理已不再被引用的附件载荷。
    const referencedIds = new Set(collectInlineAttachmentIds(segments));
    const current = attachmentsRef.current;
    if (current.length > 0 && current.some((entry) => !referencedIds.has(entry.id))) {
      const next = current.filter((entry) => referencedIds.has(entry.id));
      attachmentsRef.current = next;
      setAttachments(next);
      setTextModalTarget((modal) => (modal?.mode === "edit" && !referencedIds.has(modal.id) ? undefined : modal));
    }
  }, []);
  const handleActiveTokenChange = useCallback((token: ActiveInlineToken | undefined): void => {
    setActiveToken((previous) => {
      if (
        previous?.kind === token?.kind &&
        previous?.query === token?.query &&
        previous?.tokenKey === token?.tokenKey &&
        previous?.caretAtEnd === token?.caretAtEnd
      ) {
        return previous;
      }
      return token;
    });
  }, []);
  const selectedModel = data.model ? `${data.model.provider}/${data.model.id}` : "";
  const availableModels = useMemo(() => selectableCatalogModels(models).filter((model) => model.configured), [models]);
  const selectedModelOption = availableModels.find((model) => `${model.provider}/${model.id}` === selectedModel);
  // 思考等级菜单：固定七行，但「支持与否」按该模型声明推导（与主进程/Pi 同口径）。
  // 不支持的档位置灰并说明——此前菜单七档全可点，而 Pi 会把不支持的档位静默
  // clamp（点「很高」落到 high、请求带着 high 被上游 400 拒），用户只能看到
  // 「点了没反应」。
  const thinkingMenu = useMemo(
    () => thinkingLevelMenu(selectedModelOption?.thinkingLevelMap, selectedModelOption?.reasoning),
    [selectedModelOption]
  );
  const unsupportedThinkingHint = thinkingMenu.every((option) => !option.supported)
    ? "当前模型未声明支持思考"
    : `当前模型仅支持：${thinkingMenu.filter((option) => option.supported).map((option) => thinkingLevelLabels[option.level]).join("、")}`;
  const visionFallbackAvailable = Boolean(settings.vision?.enabled && settings.vision.provider && settings.vision.model
    && models.some((item) => item.provider === settings.vision?.provider && item.id === settings.vision?.model && item.configured && item.imageInput && item.enabled !== false && item.providerEnabled !== false));
  const modelAcceptsImages = Boolean(models.find((item) => `${item.provider}/${item.id}` === selectedModel)?.imageInput);
  // 身份保留的分组器：缓存上一帧每个分组的源消息引用与输出对象，源引用未变时
  // 复用旧输出，使历史气泡的 message prop 跨帧稳定（配合 store 的 uuid 复用）。
  const groupMessages = useRef(createAssistantMessageGrouper()).current;
  const displayMessages = useMemo(() => groupMessages(data.messages), [groupMessages, data.messages]);
  // 短会话完全不启用窗口化（绝大多数会话不受影响）。
  const windowEnabled = displayMessages.length >= TIMELINE_WINDOW_MIN_MESSAGES;
  // 每消息稳定执行子集：MessageView 只消费「本消息 tool-call id 命中的 execution」
  // （changedFilesForMessage 按 callIds 过滤、ActionTimeline 按 call.id 查 Map），
  // 传全量 data.executions 会让任一 execution 流式变化时所有气泡的 executions prop
  // 换引用、击穿 memo。派生器跨帧缓存：消息引用与命中 execution 引用都未变时复用
  // 上一帧子集数组，历史气泡得以在流式期间跳过重渲染。
  const subsetExecutions = useRef(createMessageExecutionSubsetter()).current;
  const executionsForMessages = useMemo(() => subsetExecutions(displayMessages, data.executions), [subsetExecutions, displayMessages, data.executions]);
  // 每轮以 user 消息为錨点；turn 首条的 key 用于缩略导航定位（data-turn-key）。
  const turns = useMemo(() => buildTurnSummaries(displayMessages), [displayMessages]);
  // 缩略导航只展示摘要；流式期间每帧重建整列缩略块是纯浪费，节流到 500ms。
  const minimapTurns = useThrottledValue(turns, 500, data.busy);
  const turnStartKeys = useMemo(() => new Set(turns.map((turn) => turn.key)), [turns]);
  // effect 只认内容签名：流式追加消息但轮次锚点没变时，不重挂监听、不重扫锚点。
  const turnKeyId = useMemo(() => turnKeySignature(turns), [turns]);
  const currentTurnAssistantIndex = useMemo(() => latestTurnAssistantIndex(displayMessages), [displayMessages]);
  const paneSessionId = data.sessionId ?? sessionId;
  const localTiming = localTurnForPane(localTurn, paneSessionId);
  // 本格的发送失败提示（只显示归属本格的）：切会话自然隐藏。
  const failedSend = sendFailure !== undefined && sendFailure.sessionId === paneSessionId ? sendFailure : undefined;
  const localTurnPending = localTiming !== undefined && (data.turnTiming === undefined || data.turnTiming.startedAt < localTiming.startedAt);
  // 新一轮刚发出、尚未收到本轮首条 assistant 消息（answerStartedAt 仍为空）期间，
  // 时间线末尾如果仍是上一轮的 assistant 气泡，不能把它当成本轮活跃回复。
  const awaitingTurnAnswer = localTurnPending || Boolean(
    data.busy && data.turnTiming && data.turnTiming.completedAt === undefined && data.turnTiming.answerStartedAt === undefined
  );
  const activeTurnTiming = localTurnPending ? localTiming : data.turnTiming;
  const isGenerating = localTurnPending || Boolean(data.busy && data.turnTiming && data.turnTiming.completedAt === undefined);
  // The avatar'd pending bubble shows from the moment a turn starts (including
  // the local-pending window before the snapshot round-trips) until this
  // turn's assistant reply actually renders; afterwards the plain inline
  // progress row continues under the existing assistant bubble.
  const lastDisplayMessage = displayMessages[displayMessages.length - 1];
  const assistantBubbleVisible = !awaitingTurnAnswer && lastDisplayMessage?.role === "assistant" && !lastDisplayMessage.control;
  // 耗时元信息只在气泡外出现：回合进行中由底部行内进度（response-progress-inline
  // / PendingResponse 的 caption）展示实时耗时；回合结束后在最新一条回复的气泡
  // 下方展示定格值，不再嵌进气泡内容（用户反馈：气泡内不应出现回答耗时/总耗时）。
  const showTurnTimingOnLatest = Boolean(data.turnTiming && !isGenerating);
  // 工作区缺失时后端把会话标记为只读：发送按钮、Enter 与输入框三处都要拦住
  // （Enter 走 requestSubmit()，会绕过 disabled 的提交按钮）。
  const readOnlyReason = data.readOnlyReason?.trim() || undefined;
  const hasComposerContent = useMemo(() => hasComposerSegmentsContent(composerSegments), [composerSegments]);
  const hasInvocationChip = useMemo(() => composerSegmentsHaveInvocation(composerSegments), [composerSegments]);
  const hasCommandChip = useMemo(() => composerSegmentsHaveCommand(composerSegments), [composerSegments]);
  const canSubmit = Boolean(!readOnlyReason && data.workspace && (hasComposerContent || attachments.length > 0 || galleryContext || panelCapsules.length > 0) && data.model);
  // 只读是“10s 复检”的状态：目录恢复后如果用户正好停在这一格，按 10s 轻量复检
  // （不走会清空全部会话基线的 state.sync；窗口不可见时暂停）。
  useEffect(() => {
    if (!readOnlyReason) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void window.piDesktop.send({ type: "workspace.recheck", ...(data.sessionId ? { sessionId: data.sessionId } : {}) }).catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [readOnlyReason, data.sessionId]);
  const workingLabel = title
    ? `${title}正在努力输出中……`
    : personalMentionContext
      ? `${currentAgentName || "个人总控"} 正在努力输出中……`
      : "CA 正在努力输出中……";
  let composerPlaceholder = "请先打开一个项目";
  if (readOnlyReason) composerPlaceholder = "工作区不可用，当前会话只读";
  else if (data.workspace) {
    composerPlaceholder = galleryContext
      ? `输入想对「${galleryContext.title}」做的修改，回车发送…`
      : panelCapsules.length > 0
        ? `已挂载 ${panelCapsules.length} 条微应用上下文胶囊，补充说明后回车发送…`
        : hasInvocationChip
        ? (hasCommandChip ? "输入命令参数（可留空直接发送）" : "输入任务要求")
        : "让 CA 检查、修改或运行这个项目，@ 引用文件，/ 调用技能";
  }
  if (!readOnlyReason && data.workspace && data.busy) composerPlaceholder = "连续输入以排队后续修改";

  // —— 斜杠指令 ——
  // Skill 的 trigger 仍是 /skill:<名字>（选中后回填用），但候选框里只展示裸名，
  // 匹配时同时接受 /sk 前缀与裸名前缀两种输入方式。
  const slashCommands = useMemo<SlashCommand[]>(() => {
    const fixed: SlashCommand[] = [
      { trigger: "/compact", label: "/compact", description: "压缩当前会话上下文", kind: "command", command: { type: "session.compact" } },
      { trigger: "/new", label: "/new", description: "开启新话题", kind: "new" },
      { trigger: "/plan", label: "/plan", description: data.planMode ? "退出计划模式" : "进入计划模式：先出计划，批准后实施", kind: "command", command: { type: "session.planMode", enabled: !data.planMode } },
      { trigger: "/computer", label: "/computer", description: data.computerMode ? "关闭电脑控制（撤下 computer_* 工具）" : "开启电脑控制：AI 可操作本机窗口（约 580 tokens/请求）", kind: "command", command: { type: "session.computerMode", enabled: !data.computerMode } },
      { trigger: "/team", label: "/team", description: data.teamMode ? "关闭团队模式（撤下 team_* 工具；已创建的成员继续在后台）" : "开启团队模式：AI 可创建常驻成员、互发消息与共享任务板（约 1.1K tokens/请求）", kind: "command", command: { type: "session.teamMode", enabled: !data.teamMode } }
    ];
    const commands: SlashCommand[] = resources.commands.map((entry) => ({
      trigger: `/${entry.name}`,
      label: `/${entry.name}`,
      description: entry.description || "自定义命令",
      kind: "custom",
      commandName: entry.name
    }));
    const skills: SlashCommand[] = resources.skills.filter((skill) => skill.enabled).map((skill) => ({
      trigger: `/skill:${skill.name}`,
      label: skill.name,
      description: skill.description || "调用 Skill",
      kind: "skill",
      skillName: skill.name,
      ...(skill.slug ? { skillSlug: skill.slug } : {})
    }));
    return [...fixed, ...commands, ...skills];
  }, [resources.commands, resources.skills, data.planMode, data.computerMode, data.teamMode]);

  const slash = activeToken?.kind === "slash" ? activeToken : undefined;
  const mention = activeToken?.kind === "mention" ? activeToken : undefined;

  const slashToken = useMemo(() => {
    if (!slash) return undefined;
    if (slash.tokenKey === slashDismissedToken) return undefined;
    return `/${slash.query}`.toLowerCase();
  }, [slash, slashDismissedToken]);

  const slashMatches = useMemo(() => {
    if (!slashToken) return [];
    const nonSkills: SlashCommand[] = [];
    const matchedSkills: Array<{ cmd: SlashCommand; rank: number; order: number }> = [];
    slashCommands.forEach((cmd, order) => {
      if (cmd.kind === "skill") {
        const rank = matchSkillSlashQuery({ name: cmd.skillName, slug: cmd.skillSlug }, slashToken, hasInvocationChip);
        if (rank !== undefined) matchedSkills.push({ cmd, rank, order });
        return;
      }
      const trigger = cmd.trigger.toLowerCase();
      // 完全匹配时收起菜单（用户把名字敲完了，Enter 就是直接发）；已挂芯片时不收起
      // ——否则「已选 Skill 后再敲 /compact」会把指令当参数发给模型。
      if (trigger.startsWith(slashToken) && (trigger !== slashToken || hasInvocationChip)) {
        nonSkills.push(cmd);
      }
    });
    matchedSkills.sort((left, right) => (left.rank - right.rank) || (left.order - right.order));
    return [...nonSkills, ...matchedSkills.map((item) => item.cmd)];
  }, [slashToken, slashCommands, hasInvocationChip]);

  // 候选框按「会话指令 / 技能」分组渲染；flatIndex 保持键盘导航指向扁平 slashMatches。
  const slashGroups = useMemo(() => {
    const groups = [
      { key: "command", title: "会话指令", items: new Array<{ cmd: SlashCommand; flatIndex: number }>() },
      { key: "custom", title: "自定义命令", items: new Array<{ cmd: SlashCommand; flatIndex: number }>() },
      { key: "skill", title: "技能", items: new Array<{ cmd: SlashCommand; flatIndex: number }>() }
    ];
    slashMatches.forEach((cmd, flatIndex) => {
      // /new 归入「会话指令」组（它与 /compact、/plan 同为会话级切换）；不映射的话
      // kind "new" 找不到归属组会被静默丢掉，但它在扁平 slashMatches 里占着索引，
      // 上下键会选中一个看不见的项、Enter 直接建新话题。
      groups.find((group) => group.key === (cmd.kind === "new" ? "command" : cmd.kind))?.items.push({ cmd, flatIndex });
    });
    return groups.filter((group) => group.items.length > 0);
  }, [slashMatches]);

  const slashOpen = slashMatches.length > 0;
  const activeSlashIndex = Math.min(slashIndex, slashMatches.length - 1);

  useEffect(() => {
    if (slashIndex > slashMatches.length - 1) setSlashIndex(Math.max(0, slashMatches.length - 1));
  }, [slashMatches.length, slashIndex]);

  // 新 token（改词/重新匹配）从第一项开始高亮，避免沿用上一个 token 的游标。
  useEffect(() => {
    setSlashIndex(0);
  }, [slashToken]);

  // 键盘上下键只移动高亮；菜单可滚动（技能多时超 max-height）时，滚动条必须跟随高亮，
  // 否则激活项会滚出可视区，看起来像「上下键翻不动滚动条」。
  useEffect(() => {
    if (!slashOpen) return;
    slashMenuRef.current?.querySelector<HTMLElement>(".slash-menu-item.active")?.scrollIntoView({ block: "nearest" });
  }, [slashOpen, activeSlashIndex]);

  // —— @ 提及（Personal 主线：@专职助手 / @项目路由 / @定时规则；普通工作区：@工作区文件）——
  const mentionToken = mention?.tokenKey ?? "";
  const personalMentionGroups = useMemo(
    () => (personalMentionContext && mention && mentionToken !== mentionDismissedToken
      ? buildPersonalMentionMenuGroups(mention.query, personalMentionContext)
      : []),
    [personalMentionContext, mention, mentionToken, mentionDismissedToken]
  );
  const personalMentionFlat = useMemo(
    () => personalMentionGroups.flatMap((group) => group.items),
    [personalMentionGroups]
  );
  const personalMentionOpen = Boolean(personalMentionContext && mention && mentionToken !== mentionDismissedToken && personalMentionFlat.length > 0);
  const mentionOpen = personalMentionContext
    ? false
    : Boolean(mention && data.workspace && mentionToken !== mentionDismissedToken && mentionResults.length > 0);
  const activeMentionTotal = personalMentionContext ? personalMentionFlat.length : mentionResults.length;
  const activeMentionIndex = Math.min(mentionIndex, Math.max(0, activeMentionTotal - 1));
  const [directMentionWorkspaceOverride, setDirectMentionWorkspaceOverride] = useState<string | undefined>(undefined);
  const leadingDirectMention = useMemo(() => {
    if (!personalMentionContext) return undefined;
    const rawDraft = composerSegments.map((seg) => (seg.type === "text" ? seg.text : "")).join("");
    return detectLeadingDirectMentionAgent(rawDraft, personalMentionContext);
  }, [personalMentionContext, composerSegments]);

  useEffect(() => {
    if (!leadingDirectMention) setDirectMentionWorkspaceOverride(undefined);
  }, [leadingDirectMention?.agent.id]);

  const directMentionWorkspaceOptions = useMemo(() => {
    if (!personalMentionContext) return [] as Array<{ workspace: string; label: string }>;
    const list: Array<{ workspace: string; label: string }> = [];
    const seen = new Set<string>();
    const add = (ws: string | undefined, label: string): void => {
      const clean = ws?.trim();
      if (!clean) return;
      const key = clean.replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ workspace: clean, label });
    };
    const homeWs = personalMentionContext.homeWorkspace?.trim();
    if (homeWs) {
      const base = homeWs.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) || homeWs;
      add(homeWs, `${base} (Home)`);
    }
    for (const route of personalMentionContext.routes ?? []) {
      add(route.workspace, route.name);
    }
    for (const item of personalMentionContext.knownWorkspaces ?? []) {
      add(item.workspace, item.name);
    }
    return list;
  }, [personalMentionContext]);

  const directMentionResolved = useMemo(() => {
    if (!personalMentionContext || !leadingDirectMention) return undefined;
    const rawDraft = composerSegments.map((seg) => (seg.type === "text" ? seg.text : "")).join("");
    const fullParsed = parsePersonalDirectMention(rawDraft, personalMentionContext);
    return resolveDirectMentionWorkspaceWithReason({
      agentId: leadingDirectMention.agent.id,
      explicitRoute: fullParsed?.kind === "agent" ? fullParsed.route : undefined,
      selectedWorkspace: directMentionWorkspaceOverride,
      homeWorkspace: personalMentionContext.homeWorkspace,
      prompt: fullParsed?.kind === "agent" ? fullParsed.prompt : leadingDirectMention.rest,
      knownWorkspaces: personalMentionContext.knownWorkspaces,
      agentWorkspaces: personalMentionContext.agentWorkspaces,
      routes: personalMentionContext.routes,
      personalHomeDir: "__internal_personal_home__",
      isDirectory: () => true
    });
  }, [personalMentionContext, leadingDirectMention, composerSegments, directMentionWorkspaceOverride]);

  useEffect(() => {
    if (mentionIndex > activeMentionTotal - 1) setMentionIndex(Math.max(0, activeMentionTotal - 1));
  }, [activeMentionTotal, mentionIndex]);

  // @ 提及菜单可滚动时的同一跟随逻辑（复用 slash-menu 骨架）。
  useEffect(() => {
    if (!mentionOpen && !personalMentionOpen) return;
    mentionMenuRef.current?.querySelector<HTMLElement>(".slash-menu-item.active")?.scrollIntoView({ block: "nearest" });
  }, [mentionOpen, personalMentionOpen, activeMentionIndex]);

  useEffect(() => {
    const workspace = data.workspace;
    if (personalMentionContext || !mention || !workspace || mentionToken === mentionDismissedToken) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void window.piDesktop.searchWorkspaceFiles(workspace, mention.query)
        .then((result) => { if (!cancelled) setMentionResults(result.entries); })
        .catch(() => { if (!cancelled) setMentionResults([]); });
    }, 120);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [personalMentionContext, mention, mentionToken, mentionDismissedToken, data.workspace]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionToken]);

  // 菜单关闭时清空旧结果，避免下次弹开瞬间闪现上一次的列表；
  // 打开状态下连续输入时保留旧列表直到新结果到达（标准自动补全体验）。
  useEffect(() => {
    if (!mention) setMentionResults([]);
  }, [mention]);

  // composer 高度变量写入自己的 parent（每格独立，QuestionPanel 锚定用）。
  useEffect(() => {
    if (!ready) return;
    const composer = composerRef.current;
    const pane = composer?.parentElement;
    if (!composer || !pane) return;
    const update = (): void => {
      const height = composer.getBoundingClientRect().height;
      // 底部预留 = composer 高度 + margin-bottom(15px) + 一个与消息之间的呼吸间距。
      // 之前固定 +40 在 composer 较高（占位/多行/交付产物面板）时余量偏小，
      // 最后一条消息底部会与 composer 顶部贴得过近乃至重叠——放宽到 +56。
      pane.style.setProperty("--composer-space", `${height + 56}px`);
      // 提问面板锚定在输入栏正上方，需要输入栏的精确高度。
      pane.style.setProperty("--composer-height", `${height}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(composer);
    return () => {
      observer.disconnect();
      pane.style.removeProperty("--composer-space");
      pane.style.removeProperty("--composer-height");
    };
  }, [ready]);

  // 问题面板出现/高度变化（翻页、详情展开）时，时间线底部让出等高空间
  // （--question-panel-space），最新气泡被顶到面板上方而不是被面板盖住；
  // 粘底状态下瞬跳到底保持最新消息可见，用户上滚历史时则不打断当前位置。
  // 面板消失后由 cleanup 移除变量，时间线恢复原底部留白（浏览器自动钳回底部）。
  useEffect(() => {
    const pane = composerRef.current?.parentElement;
    const panel = questionPanelRef.current;
    if (!question || !ready || !pane || !panel) return;
    const update = (): void => {
      // 面板底缘悬在 composer 上方 21px，而 --composer-space 已含 56px 余量，
      // 补足面板实测高度后，最后一条消息与面板顶缘自然保留约 35px 呼吸间距。
      pane.style.setProperty("--question-panel-space", `${Math.ceil(panel.getBoundingClientRect().height)}px`);
      const timeline = timelineRef.current;
      if (timeline && stickToBottomRef.current) timeline.scrollTo({ top: timeline.scrollHeight, behavior: "auto" });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    return () => {
      observer.disconnect();
      pane.style.removeProperty("--question-panel-space");
    };
  }, [question, ready]);

  useEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    return followTimelineBottom(timeline, stickToBottomRef, focused);
  }, [focused]);

  // —— 会话切换后的「钉底窗口」——
  // 切换那一帧的瞬跳只覆盖当帧布局：此后还会继续有东西抬升视口上方的高度——
  // 窗口化条目实体化（占位 div → 真实内容，DOM 节点被**替换**）、历史里的图片解码、
  // md/html 产物测高。Chromium 的滚动锚定对「节点被替换」的成长**不补偿**（真浏览器
  // 探针实测：40 条占位里实体化 16 条后 gap 0 → 1600px），于是切完会话视口停在滚动条
  // 中间，用户得手动滚到底。窗口期内每帧重新瞬跳到底部（auto，无动画），用户上滚
  // （粘底解除）或高度连续几帧不变即收工——前者防止抢用户，后者让正常会话几十毫秒退出。
  const bottomHoldRef = useRef<{ raf: number; deadline: number; lastHeight: number; stable: number } | undefined>(undefined);
  const stopBottomHold = useCallback((): void => {
    const hold = bottomHoldRef.current;
    if (!hold) return;
    bottomHoldRef.current = undefined;
    window.cancelAnimationFrame(hold.raf);
  }, []);
  const startBottomHold = useCallback((): void => {
    stopBottomHold();
    const hold = { raf: 0, deadline: performance.now() + BOTTOM_HOLD_MAX_MS, lastHeight: -1, stable: 0 };
    const tick = (): void => {
      const timeline = timelineRef.current;
      if (!timeline || !stickToBottomRef.current || performance.now() > hold.deadline) {
        stopBottomHold();
        return;
      }
      const height = timeline.scrollHeight;
      if (height - timeline.clientHeight - timeline.scrollTop > 1) timeline.scrollTo({ top: height, behavior: "auto" });
      if (height === hold.lastHeight) hold.stable += 1;
      else {
        hold.lastHeight = height;
        hold.stable = 0;
      }
      if (hold.stable >= BOTTOM_HOLD_STABLE_FRAMES) {
        stopBottomHold();
        return;
      }
      hold.raf = window.requestAnimationFrame(tick);
    };
    bottomHoldRef.current = hold;
    hold.raf = window.requestAnimationFrame(tick);
  }, [stopBottomHold]);
  useEffect(() => stopBottomHold, [stopBottomHold]);

  useLayoutEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    // 会话身份 = 格子渲染的数据身份，不只是格子拿到的 sessionId：水合/分屏首批
    // 数据可能晚一帧才到（prop 早就变了、内容还是空的），只比 prop 会把那次
    // 「空 → 整个会话」的换入当成普通新消息，走 idle 的平滑滚动——正是
    // 「切会话时从顶滚到底部」动画的来源。
    const renderedSessionId = data.sessionId;
    const sessionChanged = previousSessionIdRef.current !== sessionId || previousRenderedSessionIdRef.current !== renderedSessionId;
    previousSessionIdRef.current = sessionId;
    previousRenderedSessionIdRef.current = renderedSessionId;
    if (sessionChanged) {
      // Session switch: jump straight to the newest content instead of smooth-
      // scrolling through the swapped-in history, then keep it pinned while the
      // layout settles (windowed entries materializing, images decoding).
      stickToBottomRef.current = true;
      timeline.scrollTo({ top: timeline.scrollHeight, behavior: "auto" });
      startBottomHold();
      return;
    }
    if (!stickToBottomRef.current) return;
    // Instant scroll while busy: streaming fires frequent updates, and smooth
    // scrolling on every frame stacks competing animations and janks. Reserve
    // smooth scrolling for the occasional new message when idle.
    // 分屏格子（compact）数据更新一律瞬跳到底（auto）：它打开/水合时自带一次大的
    // 平滑滚动，正是“从头滚到尾部”动画的来源；单窗口 idle 则保留 smooth。钉底
    // 窗口期内也一律 auto：切换会话的过程中任何平滑滚动都是用户要的那条动画。
    timeline.scrollTo({ top: timeline.scrollHeight, behavior: data.busy || compact || bottomHoldRef.current ? "auto" : "smooth" });
    // 依赖里带「本格是否挂了发送失败提示」：提示是时间线尾部新增的一行，而收起到它
    // 的那次错误推送不伴随 messages/busy 变化——不带这个依赖，粘底时新提示会落在
    // 可视区外（用户看不到自己刚失败的那条）。
  }, [data.messages, data.busy, data.sessionId, sessionId, compact, failedSend !== undefined, startBottomHold]);

  useEffect(() => {
    if (!data.busy) setLocalTurn(undefined);
  }, [data.busy]);

  // 个人总控 `@助手` 直呼等无 LLM 回合的快速路径会直接落盘一条控制/直连回复气泡，
  // 全程不会翻转 `data.busy`（始终为 false），因此当最新消息已是本轮到达的助手气泡时
  // 立即收起本地乐观待回复，避免在专职助手「处理中」卡片下方残留假的「正在努力输出中」。
  useEffect(() => {
    if (data.busy || !localTurn) return;
    const latest = data.messages[data.messages.length - 1];
    if (!latest || latest.role !== "assistant") return;
    if (latest.timestamp >= localTurn.startedAt - 2_000 && (latest.directAgent || latest.control)) {
      setLocalTurn(undefined);
    }
  }, [data.busy, data.messages, localTurn]);

  // 命令级失败（发送被运行时拒了）：命令分发 catch 把 sessionId 带回 error 推送。
  // 本格必须立刻收起乐观待回复 —— 过去本地乐观只有「data.busy 翻转」一条清除路径，
  // 于是留下一条假的「正在努力输出中」+ 从点击时刻起算、一直跳的耗时读数，
  // 且要等到该格 busy 翻转（常常是被别的事件带着翻）才消失。
  useEffect(() => {
    if (!commandError || !commandErrorTargetsPane(commandError, paneSessionId)) return;
    setLocalTurn(undefined);
    setSendFailure({ sessionId: paneSessionId, message: commandError.message, at: commandError.at });
  }, [commandError, paneSessionId]);

  // 兜底窗口：静默失败（user_input 钩子吞掉输入、命令排在长任务后面）不会带回任何
  // 错误推送，超窗且没有快照证据就收起本地乐观；若运行时其实接受了，快照里的
  // busy / turnTiming 会自己把进度行接回来。
  useEffect(() => {
    if (!localTurn) return;
    const startedAt = localTurn.startedAt;
    const timer = window.setTimeout(() => {
      setLocalTurn((current) => (current && current.startedAt === startedAt ? undefined : current));
    }, Math.max(0, localTurnDeadline(localTurn) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [localTurn]);

  // 估算当前可视底部所属的轮次（缩略导航高亮用）。滚动监听写入 ref 避免频繁 setState；
  // turnStartKeys 变化时取一次初始值（粘底即最新轮）。
  // 滚动事件经 rAF 合帧：一次滚动会连发几十个事件，每个都全量扫 400 个 offsetTop 是
  // 纯浪费；合并到每帧一次即可（与流式渲染同频）。
  useEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    let frame = 0;
    const updateActiveTurn = (): void => {
      frame = 0;
      const key = nearestVisibleTurnKey(timeline, turnStartKeys);
      if (key !== activeTurnKeyRef.current) setActiveTurnKey(key);
    };
    const scheduleUpdate = (): void => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(updateActiveTurn);
    };
    // 初始定位保持同步：切会话/新增轮次时缩略导航要立刻指向正确轮次。
    updateActiveTurn();
    timeline.addEventListener("scroll", scheduleUpdate, { passive: true });
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      timeline.removeEventListener("scroll", scheduleUpdate);
    };
  }, [turnKeyId]);

  // 点击缩略导航 → 平滑滚动到该轮首条消息，并解除粘底（否则会被拉回底部）。
  // 窗口化：观察器挂在时间线滚动容器上，±1 屏内算「可见」。
  useLayoutEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline || !windowEnabled) {
      windowObserverRef.current?.disconnect();
      windowObserverRef.current = undefined;
      return;
    }
    const observer = createTimelineObserver({
      root: timeline,
      margin: TIMELINE_LIVE_MARGIN,
      onChange: (key, visible) => {
        const cacheKey = key;
        if (!visible) {
          // 折叠前量一次真实高度（此刻元素还在，是唯一能拿到真值的机会）。
          const element = windowObserverRef.current?.elementFor(cacheKey);
          if (element) {
            const height = Math.round(element.getBoundingClientRect().height);
            if (height > 0) windowHeightsRef.current.set(cacheKey, height);
          }
        }
        setWindowVisibleKeys((previous) => {
          const had = previous.has(cacheKey);
          if (had === visible) return previous;
          const next = new Set(previous);
          if (visible) next.add(cacheKey);
          else next.delete(cacheKey);
          return next;
        });
      }
    });
    windowObserverRef.current = observer;
    // 补注册：本次提交里已挂载条目的 ref 回调早于本 effect，注册打在了 undefined 上；
    // 不补的话这些条目永远不会被观察 → 除了尾部若干条，整段历史只剩空白占位、
    // 滚动也唤不回来（2026-10-26 用户报「长会话历史轮次内容丢失，像被删了」）。
    // 观察器重建（`ready`/`windowEnabled`/会话切换）走的是同一条补注册路径。
    const prefix = timelineEntryCacheKey(sessionId, "");
    for (const [key, element] of windowElementsRef.current) {
      if (key.startsWith(prefix)) observer.register(key, element);
    }
    return () => {
      observer.disconnect();
      windowObserverRef.current = undefined;
    };
  }, [windowEnabled, ready, sessionId]);

  // 会话切换：可见集合只保留当前会话，实测高度按 sessionId::uuid 留存，切回时直接复用。
  useEffect(() => {
    const prefix = timelineEntryCacheKey(sessionId, "");
    setWindowVisibleKeys((previous) => {
      const current = [...previous].filter((key) => key.startsWith(prefix));
      return current.length === previous.size ? previous : new Set(current);
    });
    setWindowPinned(undefined);
    setWindowExpandAll(false);
    for (const key of windowElementsRef.current.keys()) {
      if (!key.startsWith(prefix)) windowElementsRef.current.delete(key);
    }
  }, [sessionId]);

  // Ctrl/Cmd+F：**不 preventDefault**，只把全部条目临时展开——浏览器查找栏照常打开，
  // 用户开始输入时内容已实体化，页内查找不会因为折叠而「找不到」。
  useEffect(() => {
    if (!windowEnabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") setWindowExpandAll(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [windowEnabled]);

  const registerTimelineEntry = useCallback((key: string, element: HTMLElement | null): void => {
    // 元素表是权威的「当前挂载了什么」，观察器只是它的消费者（可能还没建/刚被重建）。
    // 缓存 key 加上 sessionId 确保唯一性
    const fullKey = timelineEntryCacheKey(sessionId, key);
    if (element) windowElementsRef.current.set(fullKey, element);
    else windowElementsRef.current.delete(fullKey);
    windowObserverRef.current?.register(fullKey, element);
  }, [sessionId]);

  /**
   * 条目真实渲染后：写回实测高度；若它整体位于视口上方且高度与占位不同，补偿滚动位置
   * ——展开不改变当前阅读位置（占位用的通常就是上一次实测高度，因此差值为 0）。
   */
  const handleEntryRendered = useCallback((key: string, element: HTMLElement): void => {
    const fullKey = timelineEntryCacheKey(sessionId, key);
    const height = Math.round(element.getBoundingClientRect().height);
    const previous = windowHeightsRef.current.get(fullKey);
    if (height > 0) windowHeightsRef.current.set(fullKey, height);
    const timeline = timelineRef.current;
    if (stickToBottomRef.current) {
      // 粘底（含切会话后的实体化）：条目实体化会把占位高度换成真实高度，视口上方
      // 一变高就会被滚动锚定漏掉（节点被替换时不补偿），必须重新钉到底部，否则
      // 视口停在滚动条中间。旧的「粘底时由粘底逻辑接管」只等下一次 messages/busy
      // 变化，中间这段用户看不到最新输出。
      if (timeline) requestBottomScroll();
      return;
    }
    if (!previous || Math.abs(previous - height) < 1) return;
    if (!timeline) return;
    if (element.offsetTop + height <= timeline.scrollTop) timeline.scrollTop += height - previous;
  }, [sessionId, requestBottomScroll]);

  const navigateToTurn = useCallback((key: string): void => {
    stickToBottomRef.current = false;
    setActiveTurnKey(key);
    // 目标可能还在折叠态（占位高度是估算值）：先钉住让它实体化，真正的滚动放到
    // 实体化之后的 layout effect —— 否则会先滚到估算位置再被真实高度弹一下。
    setWindowPinned((previous) => ({ key, nonce: (previous?.nonce ?? 0) + 1 }));
  }, []);

  useLayoutEffect(() => {
    if (!windowPinned) return;
    const timeline = timelineRef.current;
    if (!timeline) return;
    const anchor = timeline.querySelector<HTMLElement>(`[data-turn-key="${CSS.escape(windowPinned.key)}"]`);
    // 锚点找不到（消息被压缩/定位失败）也要解除钉住，否则它会一直占着下一轮的
    // 真实渲染名额，直到用户再次导航。
    if (!anchor) { setWindowPinned(undefined); return; }
    const target = anchor.offsetTop - timeline.clientHeight * 0.2;
    timeline.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
    // 滚完解除钉住（目标已进入 ±1 屏，由观察器接管），避免它长期占用真实渲染。
    const timer = window.setTimeout(() => setWindowPinned(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [windowPinned]);

  // 检索跳转：目标消息到达后钉住并高亮。消息按 timestamp+role 匹配（扫描端
  // 无法复刻渲染端下标，见 lib/reveal.ts）；冷开时消息晚一帧到，本 effect 会
  // 在 messages 更新后重试。
  useEffect(() => {
    if (!pendingReveal || pendingReveal.sessionId !== sessionId) return;
    // 目标迟迟不出现（压缩/打开失败/没有挂载中的格子）时按 TTL 丢弃：
    // 否则很久以后再打开该会话会突发滚动到一条用户早已忘记的命中。
    if (Date.now() - pendingReveal.createdAt > 10_000) {
      useDesktopStore.setState({ pendingReveal: undefined });
      return;
    }
    if (revealHandledRef.current === pendingReveal.nonce) return;
    const message = findRevealMessage(data.messages, pendingReveal);
    if (!message) return;
    revealHandledRef.current = pendingReveal.nonce;
    const messageKey = message.uuid ?? message.id;
    // data-turn-key 只挂在轮首 user 消息上：助手命中的滚动必须用所属轮的锚点，
    // 否则 pinned 只实体化不滚动（长回复是检索主力，不能默默失效）。
    const turnKey = findRevealTurnKey(data.messages, message, (item) => turnStartKeys.has(item.uuid ?? item.id)) ?? messageKey;
    navigateToTurn(turnKey);
    setRevealedKey(messageKey);
    useDesktopStore.setState({ pendingReveal: undefined });
  }, [pendingReveal, data.messages, sessionId, navigateToTurn, turnStartKeys]);

  // 高亮 2 秒后消退：单独一个 effect，避免流式帧反复清掉计时器。
  useEffect(() => {
    if (!revealedKey) return;
    const timer = window.setTimeout(() => setRevealedKey(undefined), 2_000);
    return () => window.clearTimeout(timer);
  }, [revealedKey]);

  // 目标迟迟不出现（被压缩/定位失败）：10 秒后放弃，不让待定位状态一直挂着。
  useEffect(() => {
    if (!pendingReveal || pendingReveal.sessionId !== sessionId) return;
    const nonce = pendingReveal.nonce;
    const timer = window.setTimeout(() => {
      if (useDesktopStore.getState().pendingReveal?.nonce === nonce) useDesktopStore.setState({ pendingReveal: undefined });
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [pendingReveal, sessionId]);

  // 会话切换：草稿属于会话（存/取互逆）；Skill 选择、编辑态与附件复位（沿用单窗口语义）。
  // 附件必须跟着会话一起清：文件附件是**相对工作区的路径**，上一格的附件跟到下一格
  // （尤其跨工作区切换）就会被运行时判成越界（「附件必须位于当前工作区内」）。
  // 独立 ref：滚动 effect（useLayoutEffect 先执行）也写 previousSessionIdRef，
  // 共用会让这里的“已切换”判断永远命中而跳过草稿存取。
  useEffect(() => {
    if (previousDraftSessionIdRef.current === sessionId) return;
    const previous = previousDraftSessionIdRef.current;
    previousDraftSessionIdRef.current = sessionId;
    if (previous !== undefined && draftStore) draftStore.save(previous, serializeComposerDraft(composerSegmentsRef.current));
    const nextSegments = deserializeComposerDraft(sessionId !== undefined ? draftStore?.load(sessionId) : undefined);
    editorRef.current?.setSegments(nextSegments, false);
    setGalleryContext(undefined);
    setPanelCapsules([]);
    setExpandedPanelCapsuleId(undefined);
    setActiveToken(undefined);
    setSlashDismissedToken(undefined);
    setMentionDismissedToken(undefined);
    setEditingMessageTimestamp(undefined);
    attachmentsRef.current = [];
    setAttachments([]);
    setAttachmentError(undefined);
    setPreviewingLightboxImage(undefined);
    setTextModalTarget(undefined);
  }, [sessionId, draftStore]);

  // 卸载时保存草稿。
  useEffect(() => {
    const store = draftStore;
    const currentSessionId = sessionId;
    return () => {
      if (store && currentSessionId !== undefined) store.save(currentSessionId, serializeComposerDraft(composerSegmentsRef.current));
    };
  }, [draftStore, sessionId]);

  // 草稿持续落盘（ref 写入，不触发 App 重渲染）。
  useEffect(() => {
    if (sessionId !== undefined) draftStore?.save(sessionId, serializeComposerDraft(composerSegments));
  }, [composerSegments, sessionId, draftStore]);

  // 注册 App 层主动写入通道。
  useEffect(() => {
    if (!registerComposerApi) return;
    const focus = (): void => {
      window.setTimeout(() => {
        editorRef.current?.focus(true);
      }, 0);
    };
    const api: PaneComposerApi = {
      focus,
      insertText: (text) => {
        editorRef.current?.appendTextBlock(text, "\n", true);
        setEditingMessageTimestamp(undefined);
        focus();
      },
      attachGalleryContext: (context) => {
        setGalleryContext(context);
        setEditingMessageTimestamp(undefined);
        focus();
      },
      attachPanelCapsule: (capsule) => {
        setPanelCapsules((prev) => {
          const dup = prev.some((item) => item.appId === capsule.appId && item.title === capsule.title && item.text === capsule.text);
          if (dup) return prev;
          const id = `pcap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const next = [...prev, { ...capsule, id }].slice(-5);
          setExpandedPanelCapsuleId(id);
          return next;
        });
        setEditingMessageTimestamp(undefined);
        focus();
      },
      selectSkill: (skillName, prompt) => {
        const nextSegments: ComposerSegment[] = [
          { type: "chip", id: createComposerChipId(), chip: { kind: "skill", name: skillName } },
          ...(prompt ? [{ type: "text" as const, text: ` ${prompt}` }] : [])
        ];
        editorRef.current?.setSegments(nextSegments, true);
        setEditingMessageTimestamp(undefined);
        focus();
      },
      addAttachments: (incoming) => {
        mergeIncomingAttachments(incoming);
        focus();
      },
      prefillFromMessage: (message) => {
        editMessage(message);
      },
      addWorkspaceFiles: (files) => {
        void (async () => {
          try {
            const outcome = await window.piDesktop.importAttachments({
              ...(latestDataRef.current.workspace ? { workspace: latestDataRef.current.workspace } : {}),
              workspaceFiles: files
            });
            mergeIncomingAttachments(outcome.attachments, outcome.errors.join("；"));
          } catch (error) {
            setAttachmentError(error instanceof Error ? error.message : "附件导入失败");
          }
          focus();
        })();
      }
    };
    registerComposerApi(api, sessionId);
    return () => registerComposerApi(undefined, sessionId);
  }, [registerComposerApi, sessionId]);

  useEffect(() => {
    if (!accessModeMenuOpen && !composerMenu && !contextUsageOpen) return;
    const closeOnPointerDown = (event: PointerEvent): void => {
      if (!accessModeMenuRef.current?.contains(event.target as Node)) setAccessModeMenuOpen(false);
      if (!composerRef.current?.contains(event.target as Node)) setComposerMenu(undefined);
      if (!contextUsageRef.current?.contains(event.target as Node)) setContextUsageOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setAccessModeMenuOpen(false);
        setComposerMenu(undefined);
        setContextUsageOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOnPointerDown);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointerDown);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [accessModeMenuOpen, composerMenu, contextUsageOpen]);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    // 只读会话的硬拦截：输入框的 readOnly 与 disabled 的发送按钮都挡不住
    // Enter 触发的 requestSubmit()（表单提交不检查按钮 disabled）。
    if (readOnlyReason) {
      setSendFailure({ sessionId: paneSessionId, message: readOnlyReason, at: Date.now() });
      return;
    }
    const currentSegments = editorRef.current?.getSegments() ?? composerSegmentsRef.current;
    const serialized = serializeComposerSegments(currentSegments);
    const inlineOrder = collectInlineAttachmentIds(currentSegments);
    const byId = new Map(attachmentsRef.current.map((entry) => [entry.id, entry.attachment]));
    const orderedAttachments: PromptAttachment[] = [];
    const seenOrdered = new Set<string>();
    for (const id of inlineOrder) {
      const found = byId.get(id);
      if (found && !seenOrdered.has(id)) {
        seenOrdered.add(id);
        orderedAttachments.push(found);
      }
    }
    for (const entry of attachmentsRef.current) {
      if (!seenOrdered.has(entry.id)) {
        seenOrdered.add(entry.id);
        orderedAttachments.push(entry.attachment);
      }
    }
    if (!serialized.hasContent && orderedAttachments.length === 0 && !galleryContext && panelCapsules.length === 0) return;
    const text = serialized.text;
    // 客户端执行的固定指令：不透传给 Pi（会话层会当噪声），直接发协议命令。
    // /new 在生成中也可用：新会话独立于正在运行的旧会话。
    if (!serialized.hasChips && !galleryContext && panelCapsules.length === 0 && text === "/new") {
      try {
        await onNewSession();
        editorRef.current?.setSegments([], false);
        attachmentsRef.current = [];
        setAttachments([]);
        setGalleryContext(undefined);
        setEditingMessageTimestamp(undefined);
      } catch (error) {
        onActionError(error instanceof Error ? error.message : "新建话题失败");
      }
      return;
    }
    if (!serialized.hasChips && !galleryContext && (text === "/compact" || text.startsWith("/compact "))) {
      const instructions = text.startsWith("/compact ") ? text.slice("/compact ".length).trim() || undefined : undefined;
      try {
        await window.piDesktop.send({ type: "session.compact", instructions, sessionId: data.sessionId });
        editorRef.current?.setSegments([], false);
        attachmentsRef.current = [];
        setAttachments([]);
        setGalleryContext(undefined);
        setEditingMessageTimestamp(undefined);
      } catch (error) {
        onActionError(error instanceof Error ? error.message : "压缩上下文失败");
      }
      return;
    }
    // 没有斜杠调用芯片时兼容裸输入直达（菜单在完全匹配时会收起）：/skill:名字 要求、
    // /命令名 参数。Skill 走最长前缀匹配（容忍带空格的技能名与 slug），命令名必须命中已发现列表。
    const rawSkill = serialized.invocations.length === 0 && !galleryContext && panelCapsules.length === 0 ? parseRawSkillCommand(text, resources.skills) : undefined;
    const commandMatch = serialized.invocations.length === 0 && !galleryContext && panelCapsules.length === 0 ? text.match(/^\/([A-Za-z0-9_\-\u4e00-\u9fff]+)(?:\s+([\s\S]*))?$/u) : null;
    const rawCommandName = !rawSkill && commandMatch && resources.commands.some((entry) => entry.name === commandMatch[1]) ? commandMatch[1] : undefined;
    const resolved: SlashInvocation[] = serialized.invocations.length > 0
      ? serialized.invocations
      : rawSkill
        ? [{ kind: "skill", name: rawSkill.name }]
        : rawCommandName ? [{ kind: "command", name: rawCommandName }] : [];
    // @ 提及、Skill/命令与附件芯片已按输入顺序内联在 serialized.text 中；仅附带「继续开发」与微应用上下文块。
    const withGallery = galleryContext ? composeGalleryDevSubmission(galleryContext.contextBlock, text) : text;
    const composedText = panelCapsules.length > 0 ? composePanelContextSubmission(panelCapsules, withGallery) : withGallery;
    // 行内芯片路径：带顺序的完整正文直接作为用户要求/命令参数；裸输入路径：取解析出的参数段。
    const invocationText = serialized.invocations.length > 0 ? composedText : rawSkill?.instructions ?? (commandMatch?.[2]?.trim() || "");
    const sendText = resolved.length > 0 ? invocationText : composedText;
    if (orderedAttachments.some((item) => item.kind === "image") && !modelAcceptsImages && !visionFallbackAvailable) { setAttachmentError("当前模型不支持图片输入，请先切换多模态模型，或在设置的模型服务中启用视觉识别"); return; }
    // 生成中回车不丢弃输入：进入输入框上方的待发送队列，默认在本轮回复
    // 结束后作为下一轮消息发出，可编辑、立即发送或删除。
    if (data.busy) {
      if (editingMessageTimestamp !== undefined) return; // 编辑重发要求会话空闲，不排队
      try {
        await window.piDesktop.send({ type: "session.queue.add", text: sendText, invocations: resolved.length > 0 ? resolved : undefined, attachments: orderedAttachments, sessionId: data.sessionId });
        editorRef.current?.setSegments([], false);
        attachmentsRef.current = [];
        setAttachments([]);
        setGalleryContext(undefined);
        setPanelCapsules([]);
        setExpandedPanelCapsuleId(undefined);
      } catch (error) {
        setAttachmentError(error instanceof Error ? error.message : "消息排队失败");
      }
      return;
    }
    setLocalTurn({ startedAt: Date.now(), sessionId: data.sessionId });
    setSendFailure(undefined);
    try {
      if (editingMessageTimestamp !== undefined) {
        await window.piDesktop.send({ type: "session.regenerate", text: sendText, timestamp: editingMessageTimestamp, invocations: resolved.length > 0 ? resolved : undefined, attachments: orderedAttachments, sessionId: data.sessionId });
      } else if (resolved.length > 0) {
        await window.piDesktop.send({ type: "session.invoke", invocations: resolved, text: sendText, attachments: orderedAttachments, sessionId: data.sessionId });
      } else {
        await window.piDesktop.send({
          type: "session.prompt",
          text: composedText,
          attachments: orderedAttachments,
          sessionId: data.sessionId,
          ...(leadingDirectMention && directMentionWorkspaceOverride ? { directWorkspace: directMentionWorkspaceOverride } : {})
        });
      }
      editorRef.current?.setSegments([], false);
      attachmentsRef.current = [];
      setAttachments([]);
      setGalleryContext(undefined);
      setPanelCapsules([]);
      setExpandedPanelCapsuleId(undefined);
      setDirectMentionWorkspaceOverride(undefined);
      setActiveToken(undefined);
      setSlashDismissedToken(undefined);
      setMentionDismissedToken(undefined);
      setEditingMessageTimestamp(undefined);
      setTextModalTarget(undefined);
    } catch (error) {
      setLocalTurn(undefined);
      setAttachmentError(error instanceof Error ? error.message : "附件发送失败");
    }
  }

  const copyMessage = useCallback(async (message: ChatMessage): Promise<void> => {
    const clean = message.role === "user"
      ? (cleanUserDisplayText(message).text || fileAttachmentsForMessage(message).map((file) => file.name).join("\n"))
      : messageText(message);
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
    } catch {
      onActionError("复制失败，请检查剪贴板权限");
    }
  }, [onActionError]);

  const shareMessage = useCallback(async (_message: ChatMessage, target: HTMLElement): Promise<void> => {
    onActionError(undefined);
    try {
      await shareElementAsImage(target);
    } catch (error) {
      onActionError(error instanceof Error ? `分享失败：${error.message}` : "分享失败，请重试");
      throw error;
    }
  }, [onActionError]);

  const editMessage = useCallback((message: ChatMessage): void => {
    const { text: clean, fileAttachments, pastedTexts, imagePaths } = cleanUserDisplayText(message);
    const imageBlocks = message.blocks.filter((block): block is Extract<import("../../shared/protocol").MessageBlock, { type: "image" }> => block.type === "image");
    const imageNames = imageNamesForMessage(message, imagePaths);
    const restoredEntries: ComposerAttachmentEntry[] = [];
    const restoreFileEntries: Array<NormalizedFileAttachment & { attachmentId: string }> = [];
    const restorePastedEntries: Array<NormalizedPastedTextAttachment & { attachmentId: string; badge?: string }> = [];
    const restoreImageEntries: Array<{ attachmentId: string; name: string }> = [];

    for (const file of fileAttachments) {
      const id = nextComposerAttachmentId("file");
      restoredEntries.push({
        id,
        attachment: {
          kind: "file",
          name: file.name,
          path: file.relativePath,
          relativePath: file.relativePath,
          size: 0
        }
      });
      restoreFileEntries.push({ ...file, attachmentId: id });
    }
    for (const pasted of pastedTexts) {
      const id = nextComposerAttachmentId("pt");
      restoredEntries.push({
        id,
        attachment: {
          kind: "text",
          id,
          name: pasted.name,
          content: pasted.content,
          size: new TextEncoder().encode(pasted.content).byteLength
        }
      });
      restorePastedEntries.push({ ...pasted, attachmentId: id, badge: formatPastedTextBadge(pasted.content) });
    }
    imageBlocks.forEach((block, index) => {
      const id = nextComposerAttachmentId("img");
      const name = imageNames[index] || `图片 ${index + 1}.png`;
      const relativePath = imagePaths[index];
      restoredEntries.push({
        id,
        attachment: {
          kind: "image",
          name,
          mimeType: block.mimeType,
          size: Math.ceil((block.data.length * 3) / 4),
          data: block.data,
          ...(relativePath ? { relativePath } : {})
        }
      });
      restoreImageEntries.push({ attachmentId: id, name });
    });

    const parsedGallery = parseGalleryDevMessage(clean);
    let bodyForEditor = clean;
    if (parsedGallery) {
      const kindMatch = /\((file|server|panel)\)|（(file|server|panel)）/u.exec(parsedGallery.kind ?? "");
      const restoredKind = (kindMatch?.[1] ?? kindMatch?.[2] ?? "file") as "file" | "server" | "panel";
      setGalleryContext({
        appId: parsedGallery.appId ?? "",
        title: parsedGallery.title,
        kind: restoredKind,
        entry: parsedGallery.entry ?? ".",
        contextBlock: parsedGallery.contextBlock
      });
      bodyForEditor = parsedGallery.note;
    } else {
      setGalleryContext(undefined);
    }
    attachmentsRef.current = restoredEntries;
    setAttachments(restoredEntries);
    editorRef.current?.setSegments(
      messageToComposerSegments(bodyForEditor, message.invocations, {
        fileAttachments: restoreFileEntries,
        pastedTexts: restorePastedEntries,
        imageAttachments: restoreImageEntries
      }),
      true
    );
    setEditingMessageTimestamp(message.timestamp);
    onActionError(undefined);
    window.setTimeout(() => editorRef.current?.focus(true), 0);
  }, [onActionError]);

  /** 编辑排队消息：文本、行内芯片与粘贴文本/文件附件完整回填输入框，同时从队列移除。 */
  function editQueuedMessage(item: QueuedMessage): void {
    const parsed = parseQueuedMessageForEdit(item.text);
    const restoredInvocations: SlashInvocation[] = parsed.invocationNames.map((label) => (
      label.startsWith("/") ? { kind: "command", name: label.slice(1) } : { kind: "skill", name: label }
    ));
    const restoredEntries: ComposerAttachmentEntry[] = [];
    const restoreFileEntries: Array<NormalizedFileAttachment & { attachmentId: string }> = [];
    const restorePastedEntries: Array<NormalizedPastedTextAttachment & { attachmentId: string; badge?: string }> = [];
    for (const file of parsed.fileAttachments) {
      const id = nextComposerAttachmentId("file");
      restoredEntries.push({
        id,
        attachment: {
          kind: "file",
          name: file.name,
          path: file.relativePath,
          relativePath: file.relativePath,
          size: 0
        }
      });
      restoreFileEntries.push({ ...file, attachmentId: id });
    }
    for (const pasted of parsed.pastedTexts) {
      const id = nextComposerAttachmentId("pt");
      restoredEntries.push({
        id,
        attachment: {
          kind: "text",
          id,
          name: pasted.name,
          content: pasted.content,
          size: new TextEncoder().encode(pasted.content).byteLength
        }
      });
      restorePastedEntries.push({ ...pasted, attachmentId: id, badge: formatPastedTextBadge(pasted.content) });
    }
    attachmentsRef.current = restoredEntries;
    setAttachments(restoredEntries);
    editorRef.current?.setSegments(
      messageToComposerSegments(parsed.text, restoredInvocations, {
        fileAttachments: restoreFileEntries,
        pastedTexts: restorePastedEntries
      }),
      true
    );
    setEditingMessageTimestamp(undefined);
    removeQueuedMessage(item);
    window.setTimeout(() => editorRef.current?.focus(true), 0);
  }

  /** 立即发送：升级为 steering，AI 在当前回合下一次模型调用前就能读到，不打断正在执行的工具。 */
  function sendQueuedMessageNow(item: QueuedMessage): void {
    void window.piDesktop.send({ type: "session.queue.sendNow", kind: item.kind, index: item.index, text: item.text, sessionId: data.sessionId }).catch((error) => {
      onActionError(error instanceof Error ? error.message : "立即发送失败");
    });
  }

  function removeQueuedMessage(item: QueuedMessage): void {
    void window.piDesktop.send({ type: "session.queue.remove", kind: item.kind, index: item.index, text: item.text, sessionId: data.sessionId }).catch((error) => {
      onActionError(error instanceof Error ? error.message : "移除排队消息失败");
    });
  }

  function stopTeam(): void {
    void window.piDesktop.send({ type: "team.stopAll", ...(data.sessionId === undefined ? {} : { sessionId: data.sessionId }) }).catch((error) => {
      onActionError(error instanceof Error ? error.message : "停止团队成员失败");
    });
  }

  async function sendTeamMessage(target: string, text: string): Promise<void> {
    await window.piDesktop.send({ type: "team.send", target, text, ...(data.sessionId === undefined ? {} : { sessionId: data.sessionId }) });
  }

  async function stopTeamMember(name: string): Promise<void> {
    await window.piDesktop.send({ type: "team.interrupt", name, ...(data.sessionId === undefined ? {} : { sessionId: data.sessionId }) });
  }

  const teamBoardVisible = teamBoardOpen && (data.team?.members.length ?? 0) > 0;

  // 停止受理回执：命令通道是单向的，回执走推送（带来源会话）。只有「没活跃执行 /
  // 任务已完成 / 未绑定」这类明确拒绝才提示；delivered 由状态条自己显示「正在停止」。
  const teamStopResult = useDesktopStore((state) => state.teamStopResult);
  const seenStopAtRef = useRef(0);
  useEffect(() => {
    if (!teamStopResult || teamStopResult.at === seenStopAtRef.current) return;
    seenStopAtRef.current = teamStopResult.at;
    if (teamStopResult.sessionId !== data.sessionId) return;
    if (teamStopResult.status === "delivered") return;
    onActionError(teamStopResult.message);
  }, [teamStopResult, data.sessionId, onActionError]);

  useEffect(() => {
    if (!data.team || data.team.members.length === 0) {
      setTeamBoardOpen(false);
      return;
    }
    if (!data.team.members.some((member) => member.name === teamBoardSelected)) {
      setTeamBoardSelected(data.team.members.find((member) => member.status === "running")?.name ?? data.team.members[0]?.name);
    }
  }, [data.team, teamBoardSelected]);

  function stopGeneration(): void {
    // 先取队列再发中断：主进程 abort 会清空队列，这里把文本回填输入框供编辑
    // 重发；输入框已有草稿时追加在草稿之后，不丢内容。
    const pending = data.queuedMessages;
    void window.piDesktop.send({ type: "session.abort", sessionId: data.sessionId }).catch((error) => {
      onActionError(error instanceof Error ? error.message : "停止失败");
    });
    if (pending.length > 0) editorRef.current?.appendTextBlock(pending.map((item) => item.text).join("\n\n"), "\n\n", false);
  }

  // Latest data ref so regenerateMessage keeps a stable identity instead of
  // rebuilding on every streaming frame — rebuilding it would hand a new
  // onRegenerate to every MessageView and bust their memo during streaming.
  const latestDataRef = useRef(data);
  latestDataRef.current = data;
  const regenerateMessage = useCallback(async (message: ChatMessage): Promise<void> => {
    const { busy, messages } = latestDataRef.current;
    if (busy) return;
    const index = messages.findIndex((item) => item.id === message.id);
    const previousUser = index > 0 ? [...messages.slice(0, index)].reverse().find((item) => item.role === "user") : undefined;
    const clean = previousUser ? cleanUserDisplayText(previousUser) : undefined;
    const text = clean?.text ?? "";
    const restoredAttachments: PromptAttachment[] = (clean?.fileAttachments ?? []).map((file) => ({
      kind: "file",
      name: file.name,
      path: file.relativePath,
      relativePath: file.relativePath,
      size: 0
    }));
    if (!text && !previousUser?.invocations?.length && restoredAttachments.length === 0) return;
    setLocalTurn({ startedAt: Date.now(), sessionId: latestDataRef.current.sessionId });
    setSendFailure(undefined);
    try {
      await window.piDesktop.send({
        type: "session.regenerate",
        text,
        timestamp: previousUser?.timestamp,
        invocations: previousUser?.invocations,
        ...(restoredAttachments.length > 0 ? { attachments: restoredAttachments } : {}),
        sessionId: latestDataRef.current.sessionId
      });
    } catch (error) {
      setLocalTurn(undefined);
      onActionError(error instanceof Error ? error.message : "重新生成失败");
    }
  }, [onActionError]);

  const handleForkFromMessage = useCallback((message: ChatMessage, turnIndex: number, delivery: "split" | "switch"): void => {
    const sourceSessionId = latestDataRef.current.sessionId ?? sessionId;
    if (!sourceSessionId || !onForkMessage || latestDataRef.current.busy) return;
    onForkMessage({ sourceSessionId, message, turnIndex, delivery });
  }, [onForkMessage, sessionId]);

  const handleForkFromTurn = useCallback((turn: TurnSummary, delivery: "split" | "switch"): void => {
    const sourceSessionId = latestDataRef.current.sessionId ?? sessionId;
    if (!sourceSessionId || !onForkMessage || latestDataRef.current.busy) return;
    const startIdx = displayMessages.findIndex((msg) => (msg.uuid ?? msg.id) === turn.key);
    if (startIdx < 0) return;
    let lastAssistant: ChatMessage | undefined;
    for (let idx = startIdx + 1; idx < displayMessages.length; idx += 1) {
      const msg = displayMessages[idx]!;
      if (msg.role === "user") break;
      if (msg.role === "assistant") lastAssistant = msg;
    }
    const target = lastAssistant ?? displayMessages[startIdx]!;
    onForkMessage({ sourceSessionId, message: target, turnIndex: turn.index + 1, delivery });
  }, [displayMessages, onForkMessage, sessionId]);

  const allSessions = useDesktopStore((state) => state.snapshot.sessions);

  const forkChildrenMap = useMemo(() => {
    if (!paneSessionId) return undefined;
    let map: Map<number, SessionSummary[]> | undefined;
    for (const child of allSessions) {
      if (child.fork?.parentSessionId !== paneSessionId) continue;
      const turnIdx = child.fork.fromTurnIndex;
      if (turnIdx === undefined) continue;
      if (!map) map = new Map<number, SessionSummary[]>();
      const list = map.get(turnIdx) ?? [];
      list.push(child);
      map.set(turnIdx, list);
    }
    if (!map) return undefined;
    for (const list of map.values()) list.sort((a, b) => b.modifiedAt - a.modifiedAt);
    return map;
  }, [allSessions, paneSessionId]);

  const turnIndexForMessages = useMemo(() => {
    let current = 0;
    return displayMessages.map((msg) => {
      if (msg.role === "user") current += 1;
      return current > 0 ? current : undefined;
    });
  }, [displayMessages]);

  const forkOrigin = sessionSummary?.fork;
  const displayTitle = title ?? sessionSummary?.title ?? "会话";
  const displayRunStatus = runStatus ?? sessionSummary?.runStatus;
  const inSplitWithParent = isSplitWithParent || Boolean(forkOrigin && splitPaneIds?.has(forkOrigin.parentSessionId));
  const hasSplitChildBranch = useMemo(() => {
    if (!compact || !splitPaneIds || !forkChildrenMap) return false;
    for (const list of forkChildrenMap.values()) {
      if (list.some((child) => splitPaneIds.has(child.id))) return true;
    }
    return false;
  }, [compact, splitPaneIds, forkChildrenMap]);
  const shortModelLabel = selectedModelOption?.name ?? data.model?.id;

  // 附件合并：去重（文件按相对路径、图片按名称+体积、粘贴文本按唯一 id）+ 5 个上限，
  // 并在当前光标位置插入行内胶囊，保证与正文/@文件/Skill 的精确语序。
  function mergeIncomingAttachments(incoming: PromptAttachment[], warning?: string): void {
    const current = attachmentsRef.current;
    const seen = new Set(current.map((entry) => attachmentKey(entry.attachment)));
    const accepted = incoming.filter((item) => {
      const key = attachmentKey(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, Math.max(0, 5 - current.length));
    const skipped = accepted.length < incoming.length ? "已跳过重复附件或超出 5 个附件上限" : undefined;
    const notes = [warning?.trim(), skipped].filter((note): note is string => Boolean(note));
    if (notes.length) setAttachmentError(notes.join("；"));
    if (accepted.length === 0) return;
    // 同名剪贴板图片（浏览器默认全叫 image.png）或同标题粘贴文本自动编号区分，
    // 让行内胶囊与发给模型的正文都能明确区分多张截图/多段文本。
    const usedImageNames = new Set(
      current.filter((entry) => entry.attachment.kind === "image").map((entry) => entry.attachment.name)
    );
    const usedTextNames = new Set(
      current.filter((entry) => entry.attachment.kind === "text").map((entry) => entry.attachment.name)
    );
    const newEntries: ComposerAttachmentEntry[] = accepted.map((rawAttachment) => {
      let attachment = rawAttachment;
      if (attachment.kind === "image") {
        const nextName = disambiguateAttachmentName(attachment.name, usedImageNames, "image");
        usedImageNames.add(nextName);
        if (nextName !== attachment.name) attachment = { ...attachment, name: nextName };
      } else if (attachment.kind === "text") {
        const nextName = disambiguateAttachmentName(attachment.name, usedTextNames, "text");
        usedTextNames.add(nextName);
        if (nextName !== attachment.name) attachment = { ...attachment, name: nextName };
      }
      return {
        id: attachment.kind === "text" ? attachment.id : nextComposerAttachmentId(attachment.kind === "image" ? "img" : "file"),
        attachment
      };
    });
    // ref 与 state 同步落地：连续两次导入（拖一批再拖一批）时第二次的“当前”不能是旧值。
    const next = [...current, ...newEntries];
    attachmentsRef.current = next;
    setAttachments(next);
    editorRef.current?.insertChipsAtCaret(newEntries.map(composerChipFromAttachmentEntry), true);
  }

  async function addAttachments(): Promise<void> {
    let outcome: AttachmentImportOutcome;
    try {
      outcome = await window.piDesktop.chooseAttachments(data.workspace);
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : "读取附件失败");
      return;
    }
    mergeIncomingAttachments(outcome.attachments, outcome.errors.join("；"));
  }

  /**
   * 本地文件 → 附件（拖拽 / Ctrl+V / 侧栏文件树共用）。
   *
   * 附件不挑来源：拖进来的文件可能在别的目录、甚至是另一个工作区——有磁盘路径就一律交给
   * 主进程导入（工作区外的复制进 `.pidesktop/attachments`），不再在渲染端按「必须在本工作区」
   * 拦截。只有**没有磁盘路径**的文件（剪贴板位图：截图 / 网页复制图片）才在本地内联成图片附件。
   */
  async function localFilesToAttachments(files: FileList | File[]): Promise<{ attachments: PromptAttachment[]; errors: string[] }> {
    const attachmentsFromLocal: PromptAttachment[] = [];
    const errors: string[] = [];
    const paths: string[] = [];
    for (const file of Array.from(files)) {
      let path = "";
      try {
        path = window.piDesktop.getPathForFile?.(file)?.trim() ?? "";
      } catch {
        path = "";
      }
      if (path) {
        paths.push(path);
        continue;
      }
      const mimeType = ["image/png", "image/jpeg", "image/webp", "image/gif"].find((item) => item === file.type);
      if (!mimeType) {
        errors.push(`${file.name || "剪贴板内容"} 没有可读取的文件路径`);
        continue;
      }
      if (file.size > 20 * 1024 * 1024) {
        errors.push(`${file.name || "剪贴板图片"} 超过 20 MB 限制`);
        continue;
      }
      const data = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
        reader.readAsDataURL(file);
      });
      attachmentsFromLocal.push({ kind: "image", name: file.name || "剪贴板图片.png", mimeType, size: file.size, data });
    }
    if (paths.length === 0) return { attachments: attachmentsFromLocal, errors };
    try {
      const outcome = await window.piDesktop.importAttachments({ ...(data.workspace ? { workspace: data.workspace } : {}), paths });
      return { attachments: [...outcome.attachments, ...attachmentsFromLocal], errors: [...errors, ...outcome.errors] };
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "附件导入失败");
      return { attachments: attachmentsFromLocal, errors };
    }
  }

  async function addLocalFiles(files: FileList | File[]): Promise<void> {
    const remaining = Math.max(0, 5 - attachmentsRef.current.length);
    if (remaining === 0) {
      setAttachmentError("已跳过重复附件或超出 5 个附件上限");
      return;
    }
    const { attachments: imported, errors } = await localFilesToAttachments(Array.from(files).slice(0, remaining));
    mergeIncomingAttachments(imported, errors.join("；"));
  }

  function handlePaste(event: React.ClipboardEvent<HTMLDivElement>): void {
    const files = Array.from(event.clipboardData.files);
    // 部分来源的图片只出现在 items 里（files 为空），用 getAsFile 补齐。
    const pastedFiles = files.length ? files : Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((item): item is File => item !== null);
    if (pastedFiles.length) { event.preventDefault(); void addLocalFiles(pastedFiles); return; }
    const plain = event.clipboardData.getData("text/plain");
    // 无文件也无文本（微信/QQ 截图、浏览器“复制图片”只写位图格式）：交给主进程
    // 读系统剪贴板兜底，同时拦截原生粘贴，避免系统弹“不支持图片插入”提示。
    if (!plain.trim()) {
      event.preventDefault();
      void pasteClipboardImage();
      return;
    }
    // 长文本粘贴自动折叠：按用户配置的字数/行数阈值就地折叠为行内小文档附件；
    // 附件已满 5 个上限时退回普通粘贴，绝不丢弃剪贴板内容。
    if (shouldFoldPastedText(plain, settings.pastedTextFold)) {
      if (attachmentsRef.current.length >= 5) {
        setAttachmentError("已达 5 个附件上限，本次长文本已直接粘贴进输入框");
        return;
      }
      event.preventDefault();
      const textCount = attachmentsRef.current.filter((entry) => entry.attachment.kind === "text").length + 1;
      const id = nextComposerAttachmentId("pt");
      const textAttachment: TextAttachment = {
        kind: "text",
        id,
        name: derivePastedTextTitle(plain, textCount),
        content: plain,
        size: new TextEncoder().encode(plain).byteLength
      };
      mergeIncomingAttachments([textAttachment]);
    }
  }

  async function pasteClipboardImage(): Promise<void> {
    try {
      const image = await window.piDesktop.readClipboardImage();
      if (!image?.data) return;
      const bytes = Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0));
      if (bytes.byteLength === 0) return;
      const stamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
      // lucide-react 的 File 图标遮蔽了 DOM 构造器，这里走 window.File。
      const file = new window.File([bytes], `剪贴板图片 ${stamp}.png`, { type: "image/png" });
      await addLocalFiles([file]);
    } catch {
      /* 剪贴板不可读时保持静默，等价于无图可贴 */
    }
  }

  function handleDrop(event: React.DragEvent<HTMLFormElement>): void {
    event.preventDefault();
    void addLocalFiles(event.dataTransfer.files);
  }

  function applySlashCommand(command: SlashCommand): void {
    setEditingMessageTimestamp(undefined);
    setSlashDismissedToken(undefined);
    setSlashIndex(0);
    if (command.kind === "skill") {
      editorRef.current?.replaceActiveTokenWithChip("slash", { kind: "skill", name: command.skillName });
      return;
    }
    if (command.kind === "custom") {
      editorRef.current?.replaceActiveTokenWithChip("slash", { kind: "command", name: command.commandName });
      return;
    }
    if (command.kind === "new") {
      editorRef.current?.setSegments([], false);
      attachmentsRef.current = [];
      setAttachments([]);
      setGalleryContext(undefined);
      void onNewSession();
      return;
    }
    editorRef.current?.replaceActiveTokenWithText("slash", "");
    if (data.busy) return;
    // 会话级固定指令立即执行：输入框内已有的文字与行内芯片不受影响。
    void window.piDesktop.send({ ...command.command, sessionId: data.sessionId }).catch((error) => {
      onActionError(error instanceof Error ? error.message : "指令执行失败");
    });
  }

  function drillIntoMentionDirectory(entry: WorkspaceFileSearchEntry): void {
    if (!mention || entry.kind !== "directory") return;
    // 二级钻取：就地替换为 @目录/ 文本，菜单继续列出子级文件/目录，直到最终选为行内芯片。
    const query = `${entry.relativePath.replace(/\/+$/u, "")}/`;
    setMentionDismissedToken(undefined);
    editorRef.current?.replaceActiveTokenWithText("mention", `@${query}`);
  }

  function applyPersonalMention(item: PersonalMentionMenuItem): void {
    setMentionDismissedToken(undefined);
    editorRef.current?.replaceActiveTokenWithText("mention", item.insertText);
  }

  function clearLeadingDirectMention(): void {
    if (!leadingDirectMention) return;
    const rest = leadingDirectMention.rest;
    editorRef.current?.setSegments(rest ? [{ type: "text", text: rest }] : [], true);
  }

  function applyMention(entry: WorkspaceFileSearchEntry): void {
    // 默认选择（点击行 / Enter / Tab）无论文件还是文件夹都直接就地转为行内芯片；
    // 若要继续进入目录挑子文件，可点右侧「进入」或按 → 键。
    setMentionDismissedToken(undefined);
    editorRef.current?.replaceActiveTokenWithChip("mention", composerChipFromMention(entry));
  }

  function handleComposerKey(event: React.KeyboardEvent<HTMLDivElement>): void {
    // IME 组合期（拼音候选、回车上屏）不劫持按键，避免选词被菜单吞掉。
    if (event.nativeEvent?.isComposing) return;
    if (personalMentionOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionIndex((current) => (current + 1) % personalMentionFlat.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex((current) => (current - 1 + personalMentionFlat.length) % personalMentionFlat.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        const selected = personalMentionFlat[activeMentionIndex];
        if (selected) applyPersonalMention(selected);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionDismissedToken(mentionToken);
        return;
      }
    }
    if (mentionOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionIndex((current) => (current + 1) % mentionResults.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex((current) => (current - 1 + mentionResults.length) % mentionResults.length);
        return;
      }
      if (event.key === "ArrowRight") {
        const selected = mentionResults[activeMentionIndex];
        if (selected?.kind === "directory" && mention?.caretAtEnd) {
          event.preventDefault();
          drillIntoMentionDirectory(selected);
          return;
        }
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        const selected = mentionResults[activeMentionIndex];
        if (selected) applyMention(selected);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionDismissedToken(mentionToken);
        return;
      }
    }
    if (slashOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((current) => (current + 1) % slashMatches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex((current) => (current - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        const selected = slashMatches[activeSlashIndex];
        if (selected) applySlashCommand(selected);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        // 与 @ 提及同款：只收起菜单并记住本 token，不动输入内容。
        setSlashDismissedToken(slash?.tokenKey);
        return;
      }
    }
  }

  /** 输入框快捷角色切换：主行切换角色（打开该助手在当前工作区的最近会话），
   *  行尾 + 直接以该角色新建话题。 */
  async function switchAgent(agentId: string): Promise<void> {
    if (agentId === data.agentId) { setComposerMenu(undefined); return; }
    setComposerMenu(undefined);
    useDesktopStore.setState({ sessionSearch: { query: "", loading: false, hits: [] } });
    try {
      await window.piDesktop.send({ type: "agent.select", agentId });
    } catch (error) {
      onActionError(error instanceof Error ? error.message : "切换助手失败");
    }
  }

  async function createSessionForAgent(agentId: string): Promise<void> {
    setComposerMenu(undefined);
    if (!data.workspace) {
      onActionError("请先打开工作区，再新建话题");
      return;
    }
    useDesktopStore.setState({ sessionSearch: { query: "", loading: false, hits: [] } });
    try {
      await window.piDesktop.send({ type: "session.new", workspace: data.workspace, agentId });
    } catch (error) {
      onActionError(error instanceof Error ? error.message : "新建话题失败");
    }
  }

  async function selectModel(value: string): Promise<void> {
    setComposerMenu(undefined);
    const slash = value.indexOf("/");
    if (slash < 1) return;
    await window.piDesktop.send({ type: "model.select", provider: value.slice(0, slash), id: value.slice(slash + 1), sessionId: data.sessionId });
  }

  /** 计划模式是独立于访问模式的协作轴：下拉项只做开关入口，不写 settings。 */
  function togglePlanMode(): void {
    setAccessModeMenuOpen(false);
    setComposerMenu(undefined);
    void window.piDesktop.send({ type: "session.planMode", enabled: !data.planMode, sessionId: data.sessionId }).catch((error) => {
      onActionError(error instanceof Error ? error.message : "计划模式切换失败");
    });
  }

  /** 电脑控制与团队模式同属单会话级能力开关，收进访问模式菜单后分屏各格独立生效。 */
  function toggleComputerMode(): void {
    setAccessModeMenuOpen(false);
    setComposerMenu(undefined);
    void window.piDesktop.send({ type: "session.computerMode", enabled: !data.computerMode, sessionId: data.sessionId }).catch((error) => {
      onActionError(error instanceof Error ? error.message : "电脑控制切换失败");
    });
  }

  function toggleTeamMode(): void {
    setAccessModeMenuOpen(false);
    setComposerMenu(undefined);
    void window.piDesktop.send({ type: "session.teamMode", enabled: !data.teamMode, sessionId: data.sessionId }).catch((error) => {
      onActionError(error instanceof Error ? error.message : "团队模式切换失败");
    });
  }

  async function selectAccessMode(value: AccessMode): Promise<void> {
    setAccessModeMenuOpen(false);
    setComposerMenu(undefined);
    if (value === settings.accessMode) return;
    const previousSettings = settings;
    const nextSettings = { ...settings, accessMode: value };
    useDesktopStore.setState({ settings: nextSettings });
    try {
      // 设置弹窗开着时（正常点不到这里，但程序化触发可能发生）不能把外观草稿顺手写盘：
      // 只提交「已落盘外观」，弹窗关闭时 = store 本身（见 lib/appearance-commit.ts）。
      await window.piDesktop.send({ type: "settings.save", settings: { model: nextSettings.model, thinkingLevel: nextSettings.thinkingLevel, accessMode: value, appearance: committedAppearance() ?? nextSettings.appearance, browser: nextSettings.browser, computer: nextSettings.computer, ssh: nextSettings.ssh, jev: nextSettings.jev, defaultWorkspace: nextSettings.defaultWorkspace, shortcuts: nextSettings.shortcuts, compaction: nextSettings.compaction, pastedTextFold: nextSettings.pastedTextFold } });
    } catch (error) {
      useDesktopStore.setState({ settings: previousSettings });
      onActionError(error instanceof Error ? error.message : "访问模式切换失败");
    }
  }

  async function selectThinkingLevel(level: ThinkingLevel): Promise<void> {
    setComposerMenu(undefined);
    await window.piDesktop.send({ type: "thinking.select", level, sessionId: data.sessionId });
  }

  const openPastedTextFromBubble = useCallback((item: NormalizedPastedTextAttachment): void => {
    setTextModalTarget({ mode: "view", id: item.id, name: item.name, content: item.content });
  }, []);

  const openImageFromBubble = useCallback((image: LightboxImage): void => {
    setPreviewingLightboxImage(image);
  }, []);

  const resolveComposerAttachmentVisual = useCallback((attachmentId: string): AttachmentChipVisual | undefined => {
    const entry = attachmentsRef.current.find((item) => item.id === attachmentId);
    if (!entry) return undefined;
    const { attachment } = entry;
    if (attachment.kind === "image") {
      return {
        thumbnailSrc: cachedImageSrc(attachment, attachment.mimeType, attachment.data),
        ...(!modelAcceptsImages && visionFallbackAvailable ? { note: "视觉识别" } : {}),
        tooltip: `${attachment.name} · 点击放大预览`
      };
    }
    if (attachment.kind === "text") {
      const preview = attachment.content.replace(/\s+/gu, " ").trim();
      const snippet = preview.length > 80 ? `${preview.slice(0, 80)}…` : preview;
      return {
        tooltip: `${attachment.name}（${attachment.content.length} 字 · 点击展开继续编辑）\n${snippet}`
      };
    }
    return {
      tooltip: data.workspace ? `${attachment.relativePath} · 点击预览文件` : attachment.relativePath
    };
  }, [data.workspace, modelAcceptsImages, visionFallbackAvailable]);

  const handleComposerChipClick = useCallback((chip: ComposerChip): void => {
    if (chip.kind !== "attachment") return;
    const entry = attachmentsRef.current.find((item) => item.id === chip.attachmentId);
    if (!entry) return;
    const { attachment } = entry;
    if (attachment.kind === "text") {
      setTextModalTarget({ mode: "edit", id: entry.id, name: attachment.name, content: attachment.content });
      return;
    }
    if (attachment.kind === "image") {
      setPreviewingLightboxImage({ src: cachedImageSrc(attachment, attachment.mimeType, attachment.data), alt: attachment.name });
      return;
    }
    if (data.workspace) {
      onOpenFile(attachment.relativePath, data.workspace);
    }
  }, [data.workspace, onOpenFile]);

  const handleSaveTextAttachment = useCallback((id: string, next: { name: string; content: string }): void => {
    if (!next.content.trim()) {
      editorRef.current?.removeAttachmentChip(id);
      const remaining = attachmentsRef.current.filter((entry) => entry.id !== id);
      attachmentsRef.current = remaining;
      setAttachments(remaining);
      setTextModalTarget(undefined);
      return;
    }
    const updated: ComposerAttachmentEntry[] = attachmentsRef.current.map((entry) => {
      if (entry.id !== id || entry.attachment.kind !== "text") return entry;
      return {
        ...entry,
        attachment: {
          ...entry.attachment,
          name: next.name,
          content: next.content,
          size: new TextEncoder().encode(next.content).byteLength
        }
      };
    });
    attachmentsRef.current = updated;
    setAttachments(updated);
    editorRef.current?.updateAttachmentChip(id, {
      name: next.name,
      badge: formatPastedTextBadge(next.content)
    });
    setTextModalTarget(undefined);
  }, []);

  const handleInlineTextAttachment = useCallback((id: string, content: string): void => {
    editorRef.current?.replaceAttachmentChipWithText(id, content);
    const remaining = attachmentsRef.current.filter((entry) => entry.id !== id);
    attachmentsRef.current = remaining;
    setAttachments(remaining);
    setTextModalTarget(undefined);
  }, []);

  const handleDeleteTextAttachment = useCallback((id: string): void => {
    editorRef.current?.removeAttachmentChip(id);
    const remaining = attachmentsRef.current.filter((entry) => entry.id !== id);
    attachmentsRef.current = remaining;
    setAttachments(remaining);
    setTextModalTarget(undefined);
  }, []);

  const referencedInlineAttachmentIds = useMemo(() => new Set(collectInlineAttachmentIds(composerSegments)), [composerSegments]);
  // 正常情况下全部附件以内联胶囊嵌入输入框正文；此兜底列表仅在极端未内联时呈现，并保持主题契约 data-composer-zone="attachments"。
  const unpinnedAttachments = useMemo(
    () => attachments.filter((entry) => !referencedInlineAttachmentIds.has(entry.id)),
    [attachments, referencedInlineAttachmentIds]
  );

  // 分屏格子的会话数据未水合（session.state 未到）时短暂出现：占位而不是
  // 误渲染“打开一个项目”落地页——格子必然绑定已有会话，只是数据在路上。
  const awaitingHydration = !data.workspace && sessionId !== undefined;

  // 根级主题状态 data-ui-attachments 由焦点格投影（主题契约：语义 = 焦点格
  // 输入框有附件）；非焦点格不触碰，焦点切换时 cleanup + 重新投影自然交接。
  useEffect(() => {
    if (!focused) return;
    const root = document.documentElement;
    if (attachments.length > 0) root.setAttribute("data-ui-attachments", "");
    else root.removeAttribute("data-ui-attachments");
    return () => root.removeAttribute("data-ui-attachments");
  }, [focused, attachments.length]);

  /** 气泡内 HTML 动作回填：文本追加进本格草稿，编辑态复位。 */
  const handleHtmlAction = useCallback((text: string): void => {
    editorRef.current?.appendTextBlock(text, "\n", true);
    setEditingMessageTimestamp(undefined);
    onActionError(undefined);
  }, [onActionError]);

  async function openWorkspace(): Promise<void> {
    const path = await window.piDesktop.chooseWorkspace();
    if (path) await window.piDesktop.send({ type: "workspace.open", path });
  }

  return (
    <section className={`conversation-pane${compact ? " pane-compact" : ""}${teamBoardVisible ? " team-board-open" : ""}${teamBoardVisible && teamBoardMode === "full" ? " team-board-full" : ""}`} style={teamBoardVisible ? { "--team-board-width": `${teamBoardWidth}px` } as CSSProperties : undefined} data-pane="conversation" data-pane-active={focused || undefined} onPointerDownCapture={onFocus ? (event) => {
      // 关闭按钮点击不应先聚焦激活该格：关闭动作与「点击即聚焦」解耦。
      // 否则关闭非焦点格会先 focusPane（异步 session.open 激活它）再 removePane，
      // 产生两次激活竞态，用户会感知为「关错格」。最大化按钮仍要聚焦（用户想专注看它）。
      if ((event.target as Element).closest('[data-control="pane-close"]')) return;
      onFocus();
    } : undefined}>
      {compact && !maximized && (
        <header
          className="split-pane-header"
          data-part="split-pane-header"
          title="双击快速专注放大此格"
          onDoubleClick={(event) => {
            if ((event.target as Element).closest("button")) return;
            onToggleMaximize?.();
          }}
        >
          <span className="split-pane-title" title={displayTitle}>
            {data.busy
              ? <LoaderCircle size={13} className="spinning split-pane-status-icon" />
              : displayRunStatus
                ? <i className={`session-status-dot ${displayRunStatus}`} title={sessionRunStatusLabels[displayRunStatus]} aria-label={sessionRunStatusLabels[displayRunStatus]!} />
                : <MessageCircle size={13} className="split-pane-status-icon" />}
            {forkOrigin ? (
              <span className="split-pane-badge is-branch" title={`分支自「${forkOrigin.parentTitle || "母会话"}」`}>
                <GitBranch size={10} aria-hidden="true" />
                <span>{forkOrigin.fromTurnIndex ? `第${forkOrigin.fromTurnIndex}轮` : "分支"}</span>
              </span>
            ) : hasSplitChildBranch ? (
              <span className="split-pane-badge">母会话</span>
            ) : null}
            <strong>{displayTitle}</strong>
            {data.busy ? (
              <small className="split-pane-status-text">{data.status}{isGenerating && activeTurnTiming ? <>{" · "}<ElapsedText startedAt={activeTurnTiming.startedAt} active /></> : ""}</small>
            ) : shortModelLabel ? (
              <small className="split-pane-model" title={selectedModel}>{shortModelLabel}</small>
            ) : null}
          </span>
          <span className="split-pane-actions">
            <button type="button" data-control="pane-maximize" title="专注放大此格（也可双击顶条）" aria-label="专注放大此会话" disabled={!onToggleMaximize} onClick={onToggleMaximize}><Maximize2 size={13} /></button>
            <button type="button" data-control="pane-close" title="关闭此分屏" aria-label="关闭此分屏" disabled={!onClose} onClick={onClose}><X size={13} /></button>
          </span>
        </header>
      )}
      {automationOrigin && !hideAutomationOriginBanner && (
        <div className="automation-origin-banner" data-part="session-banner" role="region" aria-label="自动化任务来源">
          <span className="automation-origin-badge"><Zap size={13} /></span>
          <div className="automation-origin-copy">
            <strong title={automationOrigin.taskName}>{automationOrigin.taskName}</strong>
            <span className={`automation-origin-status ${automationOrigin.running ? "running" : automationOrigin.run?.status ?? "ok"}`}>
              {automationOrigin.running
                ? "运行中"
                : automationOrigin.run
                  ? `${AUTOMATION_LAST_RUN_LABEL[automationOrigin.run.status as keyof typeof AUTOMATION_LAST_RUN_LABEL] ?? automationOrigin.run.status} · ${formatElapsed(automationOrigin.run.durationMs)}`
                  : "后台任务会话"}
            </span>
            {automationOrigin.run && (
              <small>{formatShortTime(automationOrigin.run.startedAt, Date.now())}</small>
            )}
            {automationOrigin.task?.teamMode && <span className="automation-origin-chip">团队</span>}
            {automationOrigin.task?.skillName && <span className="automation-origin-chip">技能: {automationOrigin.task.skillName}</span>}
          </div>
          <div className="automation-origin-actions">
            {(automationOrigin.olderRun || automationOrigin.newerRun) && (
              <span className="automation-origin-nav">
                <button
                  type="button"
                  disabled={!automationOrigin.olderRun}
                  title="查看上一次运行"
                  aria-label="查看上一次运行"
                  onClick={() => { if (automationOrigin.olderRun) void window.piDesktop.send({ type: "automation.run.open", runId: automationOrigin.olderRun.id }); }}
                ><ChevronLeft size={13} /></button>
                <button
                  type="button"
                  disabled={!automationOrigin.newerRun}
                  title="查看下一次运行"
                  aria-label="查看下一次运行"
                  onClick={() => { if (automationOrigin.newerRun) void window.piDesktop.send({ type: "automation.run.open", runId: automationOrigin.newerRun.id }); }}
                ><ChevronRight size={13} /></button>
              </span>
            )}
            {automationOrigin.task && (
              automationOrigin.running ? (
                <button
                  type="button"
                  className="automation-origin-btn danger"
                  title="停止本次运行"
                  onClick={() => void window.piDesktop.send({ type: "automation.stop", id: automationOrigin.task!.id, agentId: automationOrigin.task!.agentId })}
                ><Square size={11} />停止</button>
              ) : (
                <button
                  type="button"
                  className="automation-origin-btn"
                  title="重新运行一次该任务"
                  onClick={() => void window.piDesktop.send({ type: "automation.run", id: automationOrigin.task!.id, agentId: automationOrigin.task!.agentId })}
                ><Play size={11} />重跑</button>
              )
            )}
            {onOpenAutomationWorkbench && (
              <button
                type="button"
                className="automation-origin-btn primary"
                title="返回任务工作台"
                onClick={() => onOpenAutomationWorkbench({
                  tab: automationOrigin.task ? "tasks" : "overview",
                  ...(automationOrigin.task ? { taskId: automationOrigin.task.id } : {}),
                  ...(automationOrigin.run ? { highlight: { runId: automationOrigin.run.id, at: Date.now() } } : {})
                })}
              ><ArrowLeft size={12} />工作台</button>
            )}
          </div>
        </div>
      )}
      {!compact && forkOrigin && !automationOrigin && (
        <div className="fork-origin-banner" data-part="session-banner" role="region" aria-label="分支来源">
          <span className="fork-origin-copy">
            <GitBranch size={12} aria-hidden="true" />
            <span className="fork-origin-label">分支自</span>
            <span className="fork-origin-title-pill" title={forkOrigin.parentTitle || "母会话"}>
              {forkOrigin.parentTitle || "母会话"}
            </span>
            {forkOrigin.fromTurnIndex && (
              <span className="fork-origin-turn-pill">
                第 {forkOrigin.fromTurnIndex} 轮{forkOrigin.mode === "before-user" ? "提问前" : "后"}
              </span>
            )}
          </span>
          {onOpenForkParent && (
            <div className="fork-origin-actions">
              {canSplitFork && !inSplitWithParent && (
                <button
                  type="button"
                  className="fork-origin-btn"
                  onClick={() => onOpenForkParent(forkOrigin, "split")}
                >
                  分屏对照
                </button>
              )}
              <button
                type="button"
                className="fork-origin-btn link"
                onClick={() => onOpenForkParent(forkOrigin, "switch")}
              >
                跳回母会话
              </button>
            </div>
          )}
        </div>
      )}
      {!awaitingHydration && data.workspace && displayMessages.length === 0 && !isGenerating && emptyTopBanner}
      <div className={`timeline${turns.length >= 2 ? " has-turn-minimap" : ""}`} data-pane="timeline" ref={timelineRef}>
        {awaitingHydration ? (
          <div className="empty-conversation" data-pane="landing"><div className="empty-icon"><LoaderCircle size={22} className="spinning" /></div><h1>正在载入会话{title ? `「${title}」` : ""}…</h1></div>
        ) : !data.workspace && !renderPersonalHome ? (
          <div className="empty-workspace" data-pane="landing"><div className="empty-icon"><FolderOpen size={27} /></div><h1>打开一个项目</h1><button className="primary-button" data-control="workspace-open" type="button" onClick={() => void openWorkspace()}><FolderOpen size={16} />选择文件夹</button></div>
        ) : displayMessages.length === 0 && !isGenerating ? (
          // 空态优先渲染作品墙（App 注入）；无 renderLanding 时保留原空态文案。
          // `landing-empty` 只是给壁纸模式用的钩子（见 styles.css：壁纸下隐藏图标与标题，
          // 别压在壁纸上）；载入中的空态是另一条分支，故意没有这个类，保持可见。
          renderPersonalHome ? renderPersonalHome() : renderLanding ? renderLanding() : <div className="empty-conversation landing-empty" data-pane="landing">
            <div className="empty-icon"><BrandMark size={32} /></div>
            <h1>今天想开发什么？</h1>
            <p className="landing-subtitle">{(data.workspace ?? "").split(/[\\/]/u).filter(Boolean).at(-1) ?? data.workspace ?? ""} · {currentAgentName}</p>
            <div className="landing-quick-grid">
              {[
                { title: "梳理项目结构", hint: "快速查看仓库模块与核心入口", prompt: "请帮我梳理当前工作区的目录结构与核心模块入口。" },
                { title: "制定改动计划", hint: "进入计划模式先评审方案", prompt: "/plan 我想重构或新增一个功能，请先帮我调研并拟定实施计划：" },
                { title: "排查报错与测试", hint: "定位失败用例并修复验证", prompt: "请检查工作区最近改动与测试状态，排查潜在问题。" },
                { title: "检索会话与记忆", hint: "回顾项目沉淀与上下文", prompt: "请回顾当前项目的记忆沉淀，总结我们目前的上下文与下一步。" }
              ].map((item) => (
                <button
                  key={item.title}
                  type="button"
                  className="landing-quick-card"
                  onClick={() => {
                    editorRef.current?.setSegments([{ type: "text", text: item.prompt }], true);
                  }}
                >
                  <strong>{item.title}</strong>
                  <small>{item.hint}</small>
                </button>
              ))}
            </div>
          </div>
        ) : <>
          {(() => {
            const timelineNow = Date.now();
            return displayMessages.map((message, index) => {
              const timing = showTurnTimingOnLatest && index === currentTurnAssistantIndex && message.role === "assistant" ? data.turnTiming : undefined;
              const turnActive = isActiveTurnAssistantMessage(displayMessages, index, data.busy, awaitingTurnAnswer);
              const turnKey = turnStartKeys.has(message.uuid ?? message.id) ? (message.uuid ?? message.id) : undefined;
              const entryKey = message.uuid ?? message.id;
              const cacheKey = timelineEntryCacheKey(sessionId, entryKey);
              const messageTurnIndex = turnIndexForMessages[index];
              const isLastAssistantOfTurn = message.role === "assistant"
                && (index === displayMessages.length - 1 || displayMessages[index + 1]?.role === "user");
              const turnForkChildren = isLastAssistantOfTurn && messageTurnIndex !== undefined
                ? (forkChildrenMap?.get(messageTurnIndex) ?? EMPTY_FORK_CHILDREN)
                : EMPTY_FORK_CHILDREN;
              const entryLive = !windowEnabled || shouldRenderLive({
                index,
                total: displayMessages.length,
                visible: windowVisibleKeys.has(cacheKey),
                expandAll: windowExpandAll,
                pinned: windowPinned?.key === entryKey
              });
              const prevTimestamp = index > 0 ? displayMessages[index - 1]?.timestamp : undefined;
              const showDateDivider = shouldShowDateDivider(prevTimestamp, message.timestamp, timelineNow);
              const dateDividerLabel = showDateDivider ? formatDateDividerLabel(message.timestamp, timelineNow) : "";
              return <Fragment key={entryKey}>
                {showDateDivider && dateDividerLabel && (
                  <div className="timeline-date-divider" role="separator" aria-label={dateDividerLabel}>
                    <span>{dateDividerLabel}</span>
                  </div>
                )}
                <TimelineEntry
                  entryKey={entryKey}
                  entryTurnKey={turnKey}
                  live={entryLive}
                  placeholderHeight={placeholderHeightFor(windowHeightsRef.current.get(cacheKey), estimateMessageHeightCached(message))}
                  register={registerTimelineEntry}
                  onEntryRendered={handleEntryRendered}
                  message={message}
                  executions={executionsForMessages[index] ?? EMPTY_EXECUTIONS}
                  workspace={data.workspace}
                  assistantName={currentAgentName}
                  assistantAvatar={currentAgentAvatar}
                  onOpenArtifact={onOpenArtifact}
                  onOpenFile={onOpenFile}
                  onOpenDiff={onOpenDiff}
                  onOpenFileDiff={onOpenFileDiff}
                  onOpenRunReport={onOpenRunReport}
                  onOpenDeliverableUrl={onOpenDeliverableUrl}
                  onOpenPastedText={openPastedTextFromBubble}
                  onPreviewImage={openImageFromBubble}
                  onHtmlAction={handleHtmlAction}
                  onCopy={copyMessage}
                  onEdit={editMessage}
                  onRegenerate={regenerateMessage}
                  onFork={onForkMessage ? handleForkFromMessage : undefined}
                  canSplitFork={canSplitFork}
                  turnIndex={messageTurnIndex}
                  forkChildren={turnForkChildren}
                  onOpenForkChild={onOpenForkChild}
                  onShare={shareMessage}
                  onRollback={onRollback}
                  rollbackStates={rollbackStates}
                  showThinking={showThinking}
                  busy={data.busy}
                  turnActive={turnActive}
                  timing={timing}
                  turnKey={turnKey}
                  revealed={entryKey === revealedKey}
                  onOpenTranscript={onOpenTranscript}
                  onOpenAutomationWorkbench={onOpenAutomationWorkbench}
                  onOpenDirectSideChat={personalMentionContext?.onOpenDirectSideChat}
                  onOpenDirectRun={personalMentionContext?.onOpenDirectRun}
                />
              </Fragment>;
            });
          })()}
          {isGenerating && (assistantBubbleVisible ? <div className="response-progress response-progress-inline"><div className="response-progress-inline-pill"><span className="progress-pulse-dot" aria-hidden="true" /><LoaderCircle size={13} className="spinning" /><span>{workingLabel}</span>{activeTurnTiming && <TimingMeta timing={activeTurnTiming} />}</div></div> : <PendingResponse label={workingLabel} timing={activeTurnTiming} assistantName={currentAgentName} assistantAvatar={currentAgentAvatar} />)}
          {failedSend && (
            // 发送被拒的内联提示：与待回复行同位（时间线尾部、气泡列宽），一眼能看出
            // 「这条没发出去」，而不是只在右下角弹一条 toast 了事。
            <div className="timeline-notice" role="alert">
              <AlertCircle size={14} />
              <span>{failedSend.message}</span>
              <button type="button" title="关闭提示" aria-label="关闭发送失败提示" onClick={() => setSendFailure(undefined)}><X size={13} /></button>
            </div>
          )}
        </>}
      </div>
      <div className="timeline-fade-mask" aria-hidden="true" />
      {turns.length >= 2 && (
        <TurnMinimap
          turns={minimapTurns}
          activeKey={activeTurnKey}
          onNavigate={navigateToTurn}
          onForkTurn={onForkMessage ? handleForkFromTurn : undefined}
          canSplitFork={canSplitFork}
          busy={data.busy}
        />
      )}
      {question && <QuestionPanel request={question} onOpenDetail={onOpenPlanDetail} rootRef={(element) => { questionPanelRef.current = element; }} />}
      {!question && (() => {
        // dsh StatsLine：聊天区与输入框之间的会话性能读数（组间｜组内·，
        // 空组省略；流式期间行首附带实时速度/首 token 计时，无数据整行隐藏）。
        // 提问面板同锚在输入栏上方，出现时本行让位。
        const groups = speedStatsGroups(data.speedStats, data.contextUsage?.cacheHitRate);
        if (groups.length === 0) return null;
        return (
          <div className="conversation-stats-line" data-composer-zone="stats" role="status" aria-label="会话性能统计">
            {groups.map((group, index) => (
              <Fragment key={index}>
                {index > 0 && <span className="conversation-stats-sep" aria-hidden="true" />}
                <span className={index === 0 && data.speedStats?.live ? "conversation-stats-group live" : "conversation-stats-group"}>{group}</span>
              </Fragment>
            ))}
          </div>
        );
      })()}
      <form ref={composerRef} className={`composer${data.queuedMessages.length > 0 ? " has-queue" : ""}${composerStatusStackVisible ? " has-status-stack" : ""}`} data-pane="composer" onSubmit={submit} onDragOver={(event) => event.preventDefault()} onDrop={handleDrop}>
        {composerStatusStackVisible && (
          // 状态条堆栈：计划 / 团队共用**同一个自适应容器**（一个网格行）。
          // 为什么不各自占一行：多条任意组合相乘会在 styles.css 里长成
          // has-plan×has-team×has-queue 的指数级单元格规则，漏一格就是重叠。
          // 这里只给容器定位一次，新增状态条不再改 CSS。
          // 队列/输入/工具栏各自占位（见 styles.css 的 .composer.has-status-stack）。
          <div className="composer-status-stack" data-pane="composer-status-stack" data-composer-zone="status-stack">
            {data.planMode && (
              <div className="composer-plan-banner" data-composer-zone="plan" role="status" title="计划模式：先产出计划，审查批准后才实施。退出请使用访问权限下拉或 /plan">
                <ClipboardList size={12} />
                <span className="composer-plan-banner-title">计划模式</span>
              </div>
            )}
            {(data.team?.members.length ?? 0) > 0 && <TeamStrip snapshot={data.team} onStopAll={stopTeam} onOpenBoard={() => { setTeamBoardMode("dock"); setTeamBoardOpen(true); }} />}
          </div>
        )}
        {data.queuedMessages.length > 0 && (
          <div className="composer-queue" role="list" aria-label="排队输入" data-composer-zone="queue">
            <div className="composer-queue-caption"><Clock size={11} /><span>排队输入 {data.queuedMessages.length} 条 · 本轮回复结束后自动发出</span></div>
            {data.queuedMessages.map((item) => {
              const queuedDisplay = formatQueuedMessageDisplay(item.text);
              return (
                <div className="composer-queue-item" role="listitem" data-queue-kind={item.kind} key={`${item.kind}:${item.index}`} title={queuedDisplay.text || item.text}>
                  {item.kind === "steering" && <span className="composer-queue-badge">即将插入</span>}
                  {queuedDisplay.invocationNames.map((name, idx) => (
                    <span className="composer-queue-badge" key={`${name}-${idx}`}>{name}</span>
                  ))}
                  {queuedDisplay.fileCount > 0 && (
                    <span className="composer-queue-badge composer-queue-images" title={`${queuedDisplay.fileCount} 个文件`}>
                      <Paperclip size={9} />{queuedDisplay.fileCount}
                    </span>
                  )}
                  {item.imageCount !== undefined && item.imageCount > 0 && (
                    <span className="composer-queue-badge composer-queue-images" title={`${item.imageCount} 张图片`}>
                      <ImageIcon size={9} />{item.imageCount}
                    </span>
                  )}
                  <span className="composer-queue-text">{queuedDisplay.text || (queuedDisplay.fileCount > 0 ? `${queuedDisplay.fileCount} 个文件附件` : item.text)}</span>
                  <span className="composer-queue-actions">
                    <button type="button" className="composer-queue-send" data-control="queue-send-now" title="立即发送：AI 下一轮模型调用前插入，不打断工具执行" aria-label="立即发送这条消息" onClick={() => sendQueuedMessageNow(item)}><Zap size={11} />立即</button>
                    <button type="button" data-control="queue-edit" title="编辑这条排队消息" aria-label="编辑排队消息" onClick={() => editQueuedMessage(item)}><Pencil size={12} /></button>
                    <button type="button" data-control="queue-remove" title="删除这条排队消息" aria-label="删除排队消息" onClick={() => removeQueuedMessage(item)}><Trash2 size={12} /></button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {unpinnedAttachments.length > 0 && (
          <div className="attachment-list" data-composer-zone="attachments">
            {unpinnedAttachments.map((entry) => {
              const { attachment } = entry;
              return (
                <span className={`attachment-chip${attachment.kind === "image" ? " is-image" : attachment.kind === "text" ? " is-text" : " is-file"}`} key={entry.id} title={attachment.kind === "file" ? attachment.relativePath : attachment.name}>
                  {attachment.kind === "image"
                    ? <button type="button" className="attachment-chip-preview" title="点击放大预览" aria-label={`放大预览 ${attachment.name}`} onClick={() => setPreviewingLightboxImage({ src: cachedImageSrc(attachment, attachment.mimeType, attachment.data), alt: attachment.name })}><img src={cachedImageSrc(attachment, attachment.mimeType, attachment.data)} alt="" /></button>
                    : attachment.kind === "text"
                      ? <button type="button" className="attachment-chip-preview" title="点击展开编辑" aria-label={`编辑 ${attachment.name}`} onClick={() => setTextModalTarget({ mode: "edit", id: entry.id, name: attachment.name, content: attachment.content })}><FileText size={14} /></button>
                      : <FileTypeIcon path={attachment.relativePath || attachment.name} size={14} />}
                  <span>{attachment.name}</span>
                  {attachment.kind === "image" && !modelAcceptsImages && visionFallbackAvailable && <small className="attachment-chip-note" title="当前模型不支持图片，将自动调用视觉模型识别">视觉识别</small>}
                  <button type="button" className="attachment-chip-remove" title="移除附件" aria-label={`移除 ${attachment.name}`} onClick={() => {
                    const remaining = attachmentsRef.current.filter((item) => item.id !== entry.id);
                    attachmentsRef.current = remaining;
                    setAttachments(remaining);
                  }}><X size={12} /></button>
                </span>
              );
            })}
          </div>
        )}
        {(readOnlyReason || attachmentError) && <div className="attachment-error" data-composer-zone="error" role="alert">{readOnlyReason && <span title={readOnlyReason}>{readOnlyReason}</span>}{attachmentError && <span>{attachmentError}</span>}{attachmentError && <button type="button" title="关闭提示" aria-label="关闭附件提示" onClick={() => setAttachmentError(undefined)}><X size={12} /></button>}</div>}
        {slashOpen && (
          <div className="slash-menu" role="listbox" aria-label="斜杠指令" data-composer-zone="popup" data-surface="popover" ref={slashMenuRef}>
            {slashGroups.map((group) => (
              <div className="composer-menu-group slash-menu-group" role="group" aria-label={group.title} key={group.key}>
                <small>{group.title}</small>
                {group.items.map(({ cmd, flatIndex }) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={flatIndex === activeSlashIndex}
                    key={`${cmd.kind}:${cmd.trigger}`}
                    className={`slash-menu-item${flatIndex === activeSlashIndex ? " active" : ""}`}
                    disabled={cmd.kind === "command" && data.busy}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setSlashIndex(flatIndex)}
                    onClick={() => applySlashCommand(cmd)}
                  >
                    <span className="slash-menu-icon">{cmd.kind === "skill" ? <Puzzle size={14} /> : cmd.kind === "custom" ? <Zap size={14} /> : cmd.kind === "new" ? <MessageSquarePlus size={14} /> : <Layers size={14} />}</span>
                    <span className="slash-menu-copy"><strong>{cmd.label}</strong><small>{cmd.description}</small></span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}

        {personalMentionOpen && (() => {
          let runningIndex = 0;
          return (
            <div className="slash-menu mention-menu personal-mention-menu" role="listbox" aria-label="直呼专职助手、项目路由或定时规则" data-composer-zone="popup" data-surface="popover" ref={mentionMenuRef}>
              {personalMentionGroups.map((group) => (
                <div className="composer-menu-group slash-menu-group" role="group" aria-label={group.title} key={group.key}>
                  <small>{group.title}</small>
                  {group.items.map((item) => {
                    const flatIndex = runningIndex++;
                    return (
                      <button
                        type="button"
                        role="option"
                        aria-selected={flatIndex === activeMentionIndex}
                        key={item.key}
                        className={`slash-menu-item${flatIndex === activeMentionIndex ? " active" : ""}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setMentionIndex(flatIndex)}
                        onClick={() => applyPersonalMention(item)}
                      >
                        <span className="slash-menu-icon">
                          {item.kind === "agent"
                            ? <AgentAvatar name={item.agent.name} avatar={item.agent.avatar} className="personal-mention-avatar" />
                            : item.kind === "route"
                              ? <Folder size={14} className="mention-folder-icon" />
                              : item.kind === "ssh"
                                ? <Server size={14} />
                                : <Clock size={14} />}
                        </span>
                        <span className="slash-menu-copy">
                          <strong>@{item.label}</strong>
                          <small>{item.description}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          );
        })()}

        {mentionOpen && (
          <div className="slash-menu mention-menu" role="listbox" aria-label="引用工作区文件" data-composer-zone="popup" data-surface="popover" ref={mentionMenuRef}>
            {mentionResults.map((entry, index) => (
              <div
                key={`${entry.kind}:${entry.relativePath}`}
                className={`mention-menu-row${index === activeMentionIndex ? " active" : ""}`}
                onMouseEnter={() => setMentionIndex(index)}
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={index === activeMentionIndex}
                  className={`slash-menu-item${index === activeMentionIndex ? " active" : ""}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => applyMention(entry)}
                >
                  <span className="slash-menu-icon">{entry.kind === "directory" ? <Folder size={14} className="mention-folder-icon" /> : <File size={14} />}</span>
                  <span className="slash-menu-copy"><strong>{entry.kind === "directory" ? `${entry.name}/` : entry.name}</strong><small>{entry.relativePath.includes("/") ? entry.relativePath.slice(0, entry.relativePath.lastIndexOf("/")) : "工作区根目录"}</small></span>
                </button>
                {entry.kind === "directory" && (
                  <button
                    type="button"
                    className="mention-folder-enter"
                    title="进入目录选择子文件（或按 →）"
                    aria-label={`进入目录 ${entry.relativePath}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation();
                      drillIntoMentionDirectory(entry);
                    }}
                  >
                    进入
                    <ChevronRight size={11} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="composer-input-row" data-composer-zone="input">
          {(galleryContext || panelCapsules.length > 0 || leadingDirectMention) && (
            <div className="composer-chips-tray">
              {leadingDirectMention && (
                <span className="composer-skill-chip composer-direct-mention-chip" title={`直连专职助手「${leadingDirectMention.agent.name}」隔离执行，不经过大管家路由猜测`}>
                  <AgentAvatar name={leadingDirectMention.agent.name} avatar={leadingDirectMention.agent.avatar} className="personal-mention-chip-avatar" />
                  <strong>直呼 @{leadingDirectMention.agent.name}</strong>
                  {personalMentionContext?.onOpenDirectSideChat && (
                    <button
                      type="button"
                      className="composer-direct-side-btn"
                      title={`与「${leadingDirectMention.agent.name}」开启独立深聊支线`}
                      onClick={() => personalMentionContext.onOpenDirectSideChat?.(leadingDirectMention.agent.id)}
                    >
                      拉进专属支线
                    </button>
                  )}
                  <button
                    type="button"
                    title="切回大管家智能分发"
                    aria-label="切回大管家分发"
                    onClick={clearLeadingDirectMention}
                  ><X size={12} /></button>
                </span>
              )}
              {leadingDirectMention && directMentionWorkspaceOptions.length > 0 && (() => {
                const currentWs = directMentionWorkspaceOverride ?? directMentionResolved?.workspace ?? "";
                const sourceText = directMentionResolved?.source === "home"
                  ? "个人主目录 Home"
                  : directMentionResolved?.source === "prompt"
                    ? "正文提及"
                    : directMentionResolved?.source === "explicit"
                      ? "@项目指定"
                      : directMentionResolved?.source === "selected"
                        ? "已手动指定"
                        : directMentionResolved?.source === "route"
                          ? "挂载项目"
                          : "待确认";
                const hasCurrentOption = !currentWs || directMentionWorkspaceOptions.some((opt) => opt.workspace === currentWs);
                const fallbackBase = currentWs ? (currentWs.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) || currentWs) : "";
                return (
                  <label
                    className="composer-skill-chip composer-direct-ws-chip"
                    title={currentWs ? `本次直呼将前往：${currentWs}（来源：${sourceText}），点击可临时切换` : "当前未匹配到唯一工作区，可点击指定或由大管家追问确认"}
                  >
                    <Folder size={12} aria-hidden="true" />
                    <select
                      aria-label="选择本次直呼目标工作区"
                      className="composer-direct-ws-select"
                      value={currentWs}
                      onChange={(event) => setDirectMentionWorkspaceOverride(event.target.value || undefined)}
                    >
                      <option value="">自动 / 待确认</option>
                      {!hasCurrentOption && currentWs && (
                        <option value={currentWs}>{fallbackBase}</option>
                      )}
                      {directMentionWorkspaceOptions.map((opt) => (
                        <option key={opt.workspace} value={opt.workspace}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                );
              })()}
              {galleryContext && (
                <span
                  className="composer-skill-chip is-gallery"
                  data-chip="gallery-context"
                  title={`继续开发：${galleryContext.title}（${GALLERY_KIND_LABELS[galleryContext.kind]} · ${galleryContext.entry}${galleryContext.appId ? ` · ID ${galleryContext.appId}` : ""}）\n发送时自动附带精简作品上下文`}
                >
                  <Hammer size={12} />
                  <strong>作品 · {galleryContext.title}</strong>
                  <button
                    type="button"
                    title="移除作品上下文"
                    aria-label={`移除作品上下文 ${galleryContext.title}`}
                    onClick={() => setGalleryContext(undefined)}
                  ><X size={12} /></button>
                </span>
              )}
              {panelCapsules.map((cap) => {
                const expanded = expandedPanelCapsuleId === cap.id;
                return (
                  <span
                    key={cap.id}
                    className={`composer-panel-capsule${expanded ? " is-expanded" : ""}`}
                    title={`来源微应用：${cap.appTitle}${cap.summary ? `\n${cap.summary}` : ""}`}
                  >
                    <button
                      type="button"
                      className="composer-panel-capsule-toggle"
                      aria-expanded={expanded}
                      onClick={() => setExpandedPanelCapsuleId((cur) => (cur === cap.id ? undefined : cap.id))}
                    >
                      {cap.badge && <em className="composer-panel-capsule-badge">{cap.badge}</em>}
                      <strong>{cap.title}</strong>
                      <ChevronDown size={11} className="composer-panel-capsule-chevron" />
                    </button>
                    <button
                      type="button"
                      className="composer-panel-capsule-remove"
                      title="移除此上下文胶囊"
                      aria-label={`移除上下文胶囊 ${cap.title}`}
                      onClick={() => {
                        setPanelCapsules((prev) => prev.filter((item) => item.id !== cap.id));
                        setExpandedPanelCapsuleId((cur) => (cur === cap.id ? undefined : cur));
                      }}
                    ><X size={11} /></button>
                  </span>
                );
              })}
            </div>
          )}
          {expandedPanelCapsuleId && (() => {
            const activeCap = panelCapsules.find((item) => item.id === expandedPanelCapsuleId);
            if (!activeCap) return null;
            return (
              <div className="composer-panel-capsule-preview">
                <div className="composer-panel-capsule-preview-head">
                  <span>来源：{activeCap.appTitle}{activeCap.workspace ? ` · ${activeCap.workspace}` : ""}</span>
                  <button type="button" onClick={() => setExpandedPanelCapsuleId(undefined)}>收起</button>
                </div>
                <pre>{activeCap.text}</pre>
              </div>
            );
          })()}
          <ComposerInlineEditor
            ref={editorRef}
            initialSegments={initialSegments}
            placeholder={composerPlaceholder}
            disabled={!data.workspace}
            readOnly={Boolean(readOnlyReason)}
            title={readOnlyReason}
            onSegmentsChange={handleComposerSegmentsChange}
            onActiveTokenChange={handleActiveTokenChange}
            onKeyDown={handleComposerKey}
            onPaste={handlePaste}
            onChipClick={handleComposerChipClick}
            resolveAttachmentVisual={resolveComposerAttachmentVisual}
            onSubmitRequest={() => composerRef.current?.requestSubmit()}
          />
        </div>
        <div className="composer-footer" data-composer-zone="footer">
          <div className="composer-footer-left">
            <button className="icon-button attach-button" data-control="attach" type="button" title="添加附件" aria-label="添加附件" disabled={data.busy || attachments.length >= 5} onClick={() => void addAttachments()}><Plus size={18} /></button>
            <div className="access-mode-menu-shell" ref={accessModeMenuRef}>
              <button className={`access-mode-button${settings.accessMode === "full" ? " full" : ""}`} data-control="access-mode" type="button" aria-haspopup="menu" aria-expanded={accessModeMenuOpen} onClick={() => { setComposerMenu(undefined); setContextUsageOpen(false); setAccessModeMenuOpen((open) => !open); }}>{settings.accessMode === "full" ? <ShieldAlert size={15} /> : <ShieldCheck size={15} />}<span>{accessModeOptions.find((option) => option.value === settings.accessMode)?.label ?? "访问模式"}</span><ChevronDown size={13} /></button>
              {accessModeMenuOpen && <div className="access-mode-menu" data-composer-zone="popup" data-surface="popover" role="menu" aria-label="访问模式">
                {accessModeOptions.map((option) => <button className={`access-mode-menu-item${option.value === settings.accessMode ? " active" : ""}${option.value === "full" ? " full" : ""}`} type="button" role="menuitemradio" aria-checked={option.value === settings.accessMode} key={option.value} onClick={() => void selectAccessMode(option.value)}>{option.value === "full" ? <ShieldAlert size={15} /> : <ShieldCheck size={15} />}<span><strong>{option.label}</strong><small>{accessModeDescriptions[option.value]}</small></span>{option.value === settings.accessMode && <Check size={14} />}</button>)}
                <div className="access-mode-menu-divider" />
                <button className={`access-mode-menu-item plan-mode${data.planMode ? " active" : ""}`} data-control="plan-toggle" type="button" role="menuitemcheckbox" aria-checked={data.planMode} onClick={togglePlanMode}><ClipboardList size={15} /><span><strong>计划模式</strong><small>{data.planMode ? "已开启：先产出计划，批准后才实施" : "先产出计划，批准后才实施"}</small></span>{data.planMode && <Check size={14} />}</button>
                <button className={`access-mode-menu-item computer-mode${data.computerMode ? " active" : ""}`} data-control="computer-toggle" type="button" role="menuitemcheckbox" aria-checked={Boolean(data.computerMode)} disabled={!data.sessionId} title={!data.sessionId ? "请先创建或打开一个话题" : "AI 可枚举/截图/点击/输入本机窗口；本会话注入 computer_* 工具"} onClick={toggleComputerMode}><Computer size={15} /><span><strong>电脑控制</strong><small>{data.computerMode ? "已开启：AI 可操作本机窗口（≈580 tokens）" : "AI 可截图/点击/输入本机窗口（≈580 tokens）"}</small></span>{data.computerMode && <Check size={14} />}</button>
                <button className={`access-mode-menu-item team-mode${data.teamMode ? " active" : ""}`} data-control="team-toggle" type="button" role="menuitemcheckbox" aria-checked={Boolean(data.teamMode)} disabled={!data.sessionId} title={!data.sessionId ? "请先创建或打开一个话题" : "AI 可创建常驻成员、互发消息与共享任务板；本会话注入 team_* 工具"} onClick={toggleTeamMode}><Users size={15} /><span><strong>团队模式</strong><small>{data.teamMode ? "已开启：常驻成员协作与共享任务板（≈1.1K tokens）" : "创建常驻成员协作与共享任务板（≈1.1K tokens）"}</small></span>{data.teamMode && <Check size={14} />}</button>
              </div>}
            </div>
            {data.computerMode && (
              <button
                type="button"
                className="composer-computer-badge"
                title="电脑控制已开启，点击关闭（撤下 computer_* 工具）"
                aria-label="关闭电脑控制"
                onClick={toggleComputerMode}
              >
                <Computer size={12} />
                <span>电脑控制</span>
                <X size={11} />
              </button>
            )}
            {data.contextUsage && (
              <div className="context-usage-menu-shell" ref={contextUsageRef}>
                <button className={`context-usage-chip tone-${contextUsageTone(data.contextUsage)}`} data-control="context-usage" type="button" aria-haspopup="dialog" aria-expanded={contextUsageOpen} aria-label={`上下文占用 ${contextUsagePercentLabel(data.contextUsage)}`} title={contextUsageTooltip(data.contextUsage)} onClick={() => { setComposerMenu(undefined); setAccessModeMenuOpen(false); setContextUsageOpen((open) => !open); }}>
                  <span>上下文</span><strong>{contextUsagePercentLabel(data.contextUsage)}</strong>
                  {data.contextUsage.cacheHitRate != null && <span className="context-usage-cache">缓存 {contextUsageCacheLabel(data.contextUsage)}</span>}
                  <ChevronDown size={11} className={`context-usage-chevron${contextUsageOpen ? " open" : ""}`} />
                </button>
                {contextUsageOpen && (() => {
                  const usage = data.contextUsage!;
                  const breakdown = usage.breakdown;
                  const breakdownTotal = breakdown ? breakdown.system + breakdown.tools + breakdown.messages : 0;
                  return (
                    <div className={`context-usage-popover tone-${contextUsageTone(usage)}`} data-composer-zone="popup" data-surface="popover" role="dialog" aria-label="上下文占用明细">
                      <div className="context-usage-popover-head">
                        <strong>{usage.percent == null ? "上下文占用" : `上下文已用 ${contextUsagePercentLabel(usage)}`}</strong>
                        <span className="context-usage-popover-size">{usage.tokens == null ? `— / ${formatTokenCount(usage.contextWindow)}` : `~${formatTokenCount(usage.tokens)} / ${formatTokenCount(usage.contextWindow)}`}</span>
                      </div>
                      {usage.percent != null && breakdown && breakdownTotal > 0 && (
                        <div className="context-usage-bar" role="presentation">
                          <div className="context-usage-bar-fill" style={{ width: `${Math.min(100, Math.max(0, usage.percent))}%` }}>
                            <span className="seg-system" style={{ flexGrow: Math.max(breakdown.system, 1) }} />
                            <span className="seg-tools" style={{ flexGrow: Math.max(breakdown.tools, 1) }} />
                            <span className="seg-messages" style={{ flexGrow: Math.max(breakdown.messages, 1) }} />
                          </div>
                        </div>
                      )}
                      {breakdown && (
                        <dl className="context-usage-breakdown">
                          <div><dt><span className="seg-dot seg-system" />系统提示词</dt><dd>~{formatTokenCount(breakdown.system)}</dd></div>
                          <div><dt><span className="seg-dot seg-tools" />工具</dt><dd>~{formatTokenCount(breakdown.tools)}</dd></div>
                          <div><dt><span className="seg-dot seg-messages" />对话消息</dt><dd>~{formatTokenCount(breakdown.messages)}</dd></div>
                        </dl>
                      )}
                      {usage.tokens == null && <div className="context-usage-popover-note">压缩后暂无法估算，下一条回复后更新</div>}
                      {usage.cacheHitRate != null && <div className="context-usage-popover-note">会话累计缓存命中 {Math.round(usage.cacheHitRate * 10) / 10}%（越接近 100% 越省钱）</div>}
                      {breakdown && <div className="context-usage-popover-note">明细为本地估算（≈4 字符/token），加总不必等于实际占用</div>}
                      {!data.busy && usage.tokens != null && ((usage.percent != null && usage.percent >= 60) || usage.tokens >= 120_000) && (
                        <>
                          <div className="context-usage-popover-note">上下文已较长，建议压缩以降低开销与保持专注</div>
                          <button
                            className="context-usage-popover-open context-usage-popover-action"
                            type="button"
                            aria-label="立即压缩上下文"
                            onClick={() => {
                              setContextUsageOpen(false);
                              void window.piDesktop.send({ type: "session.compact", sessionId: data.sessionId });
                            }}
                          >
                            <span>立即压缩上下文（/compact）</span>
                          </button>
                        </>
                      )}
                      {onOpenContextCenter && (
                        <button
                          className="context-usage-popover-open"
                          data-control="context-center-open"
                          type="button"
                          onClick={() => { setContextUsageOpen(false); onOpenContextCenter(); }}
                        >
                          <Layers size={13} />
                          <span>查看全部成分</span>
                          <small>提示词与工具</small>
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}
            {showDock && (
              <PanelDock
                onOpenMemoryTopic={onOpenMemoryTopic}
                onOpenMemoryCenter={onOpenMemoryCenter}
                onBeforeOpen={() => {
                  setAccessModeMenuOpen(false);
                  setContextUsageOpen(false);
                  setComposerMenu(undefined);
                }}
              />
            )}
          </div>
          <div className="composer-footer-right">
            <div className="composer-param-cluster">
              <div className="composer-control-menu agent-control">
                <button className="composer-menu-trigger agent-switch-trigger" data-control="agent-switch" type="button" title={`当前助手：${currentAgentName}（点击切换，或在助手下新建话题）`} aria-label="切换助手" aria-haspopup="menu" aria-expanded={composerMenu === "agent"} onClick={() => { setAccessModeMenuOpen(false); setContextUsageOpen(false); setComposerMenu((current) => current === "agent" ? undefined : "agent"); }}><UserRound size={14} /><span>{currentAgentName}</span><ChevronDown size={13} /></button>
                {composerMenu === "agent" && <div className="composer-select-menu agent-select-menu" data-composer-zone="popup" data-surface="popover" role="menu" aria-label="切换助手">
                  <div className="agent-select-head"><strong>切换助手</strong><small>点名字切换；＋ 直接以该角色新建话题</small></div>
                  {agentOptions.map((agent) => {
                    const current = agent.id === data.agentId;
                    return <div className={`agent-select-row${current ? " active" : ""}`} key={agent.id}>
                      <button className="agent-select-main" type="button" role="menuitemradio" aria-checked={current} title={current ? `当前助手：${agent.name}` : `切换到 ${agent.name}`} onClick={() => void switchAgent(agent.id)}>
                        <span className="agent-select-icon"><UserRound size={14} /></span>
                        <span className="agent-select-copy"><strong>{agent.name}</strong><small>{agent.description || "未填写说明"}</small></span>
                        {current && <Check size={13} />}
                      </button>
                      <button className="agent-select-new" data-control="agent-new-session" type="button" title={`在 ${agent.name} 下新建话题`} aria-label={`在 ${agent.name} 下新建话题`} disabled={!data.workspace} onClick={() => void createSessionForAgent(agent.id)}><Plus size={14} /></button>
                    </div>;
                  })}
                </div>}
              </div>
              <div className="composer-control-menu">
                <button className="composer-menu-trigger" data-control="model-select" type="button" title="模型快捷切换" aria-label="模型快捷切换" aria-haspopup="menu" aria-expanded={composerMenu === "model"} disabled={data.busy} onClick={() => { setAccessModeMenuOpen(false); setContextUsageOpen(false); setComposerMenu((current) => current === "model" ? undefined : "model"); }}><Bot size={14} /><span>{selectedModelOption?.name ?? data.model?.id ?? "选择模型"}</span><ChevronDown size={13} /></button>
                {composerMenu === "model" && <ModelMenu models={availableModels} providers={providers} value={selectedModel} onSelect={(value) => void selectModel(value)} onClose={() => setComposerMenu(undefined)} />}
              </div>
              <div className="composer-control-menu thinking-control">
                <button className="composer-menu-trigger" data-control="thinking-select" type="button" title="思考级别" aria-label="思考级别" aria-haspopup="menu" aria-expanded={composerMenu === "thinking"} disabled={data.busy} onClick={() => { setAccessModeMenuOpen(false); setContextUsageOpen(false); setComposerMenu((current) => current === "thinking" ? undefined : "thinking"); }}><span>思考</span><strong>{thinkingLevelLabels[data.thinkingLevel]}</strong><ChevronDown size={13} /></button>
                {composerMenu === "thinking" && <div className="composer-select-menu thinking-select-menu" data-composer-zone="popup" data-surface="popover" role="menu" aria-label="思考级别">{thinkingMenu.map((option) => <button className={[option.level === data.thinkingLevel ? "active" : "", option.supported ? "" : "unsupported"].filter(Boolean).join(" ")} type="button" role="menuitemradio" aria-checked={option.level === data.thinkingLevel} aria-disabled={!option.supported} title={option.supported ? undefined : `该档位不可选：${unsupportedThinkingHint}。它会被自动降级为${option.fallback ? thinkingLevelLabels[option.fallback] : "无"}；想启用请在设置 → 模型服务里为该模型声明`} key={option.level} onClick={() => { if (option.supported) void selectThinkingLevel(option.level); }}><span>{thinkingLevelLabels[option.level]}</span>{!option.supported ? <AlertCircle size={12} /> : option.level === data.thinkingLevel ? <Check size={13} /> : null}</button>)}{thinkingMenu.some((option) => !option.supported) && <p className="thinking-select-note" role="note">{unsupportedThinkingHint}。其余档位会被自动降级；要放开请在设置 → 模型服务里点该模型的「思考等级」声明。</p>}</div>}
              </div>
            </div>
            {data.busy ? (
              <button className="stop-button" data-control="stop" type="button" title="停止" aria-label="停止" onClick={stopGeneration}><CircleStop size={17} /></button>
            ) : (
              <button className="send-button" data-control="send" type="submit" title="发送" aria-label="发送" disabled={!canSubmit}><ArrowUp size={17} strokeWidth={2.3} /></button>
            )}
          </div>
        </div>
      </form>
      {teamBoardVisible && data.team && (
        <TeamBoard
          snapshot={data.team}
          mode={teamBoardMode}
          width={teamBoardWidth}
          sessionId={data.sessionId}
          selectedName={teamBoardSelected}
          onSelect={setTeamBoardSelected}
          onResize={setTeamBoardWidth}
          onToggleMode={() => setTeamBoardMode((current) => current === "dock" ? "full" : "dock")}
          onClose={() => setTeamBoardOpen(false)}
          onStopAll={stopTeam}
          onStopMember={stopTeamMember}
          onSend={sendTeamMessage}
          onOpenArtifact={onOpenArtifact}
          onRollbackArtifact={onRollback && !data.busy
            ? (relativePath, settlementId) => onRollback({
              relativePath,
              kind: artifactKindForPath(relativePath),
              toolCallIds: [settlementId],
              execution: { id: settlementId, name: "team", args: {}, status: "completed", startedAt: Date.now() }
            })
            : undefined}
          rollbackStates={rollbackStates}
        />
      )}
      <ImageLightbox
        image={previewingLightboxImage}
        onClose={() => setPreviewingLightboxImage(undefined)}
      />
      <TextAttachmentModal
        target={textModalTarget}
        onClose={() => setTextModalTarget(undefined)}
        onSave={handleSaveTextAttachment}
        onInlineToEditor={handleInlineTextAttachment}
        onDelete={handleDeleteTextAttachment}
      />
    </section>
  );
});
