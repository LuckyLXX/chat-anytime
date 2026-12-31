import {
  Activity,
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowLeftRight,
  Bot,
  Boxes,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleStop,
  Clock,
  Columns2,
  Computer,
  Cpu,
  Download,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe2,
  ListChecks,
  LoaderCircle,
  MessageSquarePlus,
  MessageCircle,
  Minimize2,
  LayoutGrid,
  PlugZap,
  Puzzle,
  Rows2,
  Search,
  Server,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  SquarePen,
  SquareTerminal,
  Sun,
  Zap,
  Users,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  Plus,
  Radio,
  RefreshCw,
  Pencil,
  Settings,
  Trash2,
  FolderTree,
  GitBranch,
  ChevronLeft,
  Pin,
  History,
  Brain,
  Layers,
  Webhook,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type {
  AccessMode,
  AutomationActiveRun,
  AutomationQueuedRun,
  AutomationRunRecord,
  BrowserBackgroundSessionInfo,
  BrowserElementPick,
  AgentProfile,
  BuiltinToolName,
  ChatMessage,
  ModelOption,
  MemoryEntry,
  PersonalModeSettings,
  ProviderOption,
  DivBubbleMode,
  ThinkingLevel,
  DelegationProgress,
  ToolExecution,
  RecentWorkspace,
  ResourceCatalog,
  RuntimeCommand,
  SessionForkInfo,
  SessionSummary,
  SessionSearchHit,
  SshHostSummary,
  WorkspaceGroup,
} from "../../shared/protocol";
import type { ReplyChangedFile } from "./lib/changed-files";
import { lastCompletedChangedExecutionId, lastReviewExecutionId } from "./lib/execution-select";
import { ArtifactPreview, type PreviewEditorState, type PreviewTab, type PreviewTarget } from "./components/ArtifactPreview";
import { ModelSelect } from "./components/ModelSelect";
import { AgentSettings } from "./AgentSettings";
import type { EditorSaveStatus } from "./components/MarkdownEditor";
import { WorkspaceTree } from "./components/WorkspaceTree";
import { ContextMenu, type ContextMenuItem } from "./components/ContextMenu";
import { ThemeVideoLayer } from "./components/ThemeVideoLayer";
import { ExitWrap, useExitPresence, useExitPresenceValue } from "./components/Presence";
import { PermissionDialog } from "./components/RuntimeDialogs";
import { ComputerPreviewFloat } from "./components/ComputerPreviewFloat";
import { PersonalModeDrawer } from "./components/PersonalModeDrawer";
import { PersonalTopbarActions } from "./components/PersonalTopbarActions";
import { WorkspaceModeSwitch } from "./components/WorkspaceModeSwitch";
import { PersonalSettings } from "./PersonalSettings";
import { WebhookSettings } from "./WebhookSettings";
import {
  classifyPersonalDrawerState,
  extractRunFinalReportMarkdown,
  PERSONAL_BUILTIN_AGENT_ID,
  personalChannelEnabled,
  resolvePersonalAvatar,
  resolvePersonalDisplayName,
  resolvePersonalPrimaryChannel,
  resolvePersonalTagline
} from "../../shared/personal";
import { AgentAvatar } from "./components/AgentAvatar";
import { DelegationTranscript } from "./components/DelegationTranscript";
import { detailTitle } from "./components/QuestionPanel";
import { compactPath, type Artifact } from "./lib/content";
import { composePickMessage, formatPickedElementDescription } from "./lib/browser-pick";
import { composePreviewSelectionMessage, type PreviewSelection } from "./lib/preview-selection";
import { sendPreviewSelectionToSession } from "./lib/preview-selection-send";
import {
  compileReviewAnnotationsPrompt,
  EMPTY_REVIEW_ANNOTATIONS,
  formatBrowserAnchor,
  type ReviewAnnotation,
  type ReviewAnnotationInput
} from "./lib/review-annotations";
import {
  countTeamBlockersFromState,
  countUnifiedInboxAttention,
  sessionNoticeKey,
  type UnifiedInboxSelection
} from "./lib/workbench-inbox";
import { PersonalDigestStrip, TodayDigestView } from "./components/TodayDigestView";
import { countDueTodayCalendarTodos, formatDateKey } from "../../shared/calendar-todo";
import { buildGalleryDevContext, GALLERY_KIND_LABELS, galleryAbsolutePath, galleryRunMode, galleryRunPlan, galleryServiceLive, isManagedGalleryApp, panelMode, workspaceLabel, GALLERY_SERVICE_WAIT_MS, type GalleryApp, type GalleryDraft, type GalleryKind, type GalleryPanelOptions, type GalleryServiceRecord } from "../../shared/gallery";
import { composePanelContextSubmission } from "../../shared/panel";
import { insertGalleryDevelopmentText, requestGallerySession } from "./lib/gallery-develop";
import { GalleryMenu } from "./components/GalleryMenu";
import { GalleryWall } from "./components/GalleryWall";
import { GalleryDataDialog, GalleryEditDialog, GalleryPublishDialog, GalleryRemoveDialog, GalleryWallDialog } from "./components/GalleryDialogs";
import { GalleryImportDialog, GalleryShareDialog } from "./components/GalleryPackageDialogs";
import { DiffView } from "./components/DiffView";
import { BrandMark } from "./components/BrandMark";
import {
  FirstRunOnboarding,
  readOnboardingCompleted,
  shouldShowFirstRunOnboarding
} from "./components/FirstRunOnboarding";
import { UpdateInstallDialog } from "./components/UpdateInstallDialog";
import { SessionSearchResults } from "./components/SessionSearchResults";
import { AutomationCenter, type AutomationCenterTab } from "./AutomationCenter";
import { partitionWorkbenchRuns } from "../../shared/automation";
import { MemoryCenter } from "./MemoryCenter";
import { ContextCenter } from "./ContextCenter";
import type { AutomationRunsHighlight } from "./AutomationRuns";
import { CommandPalette } from "./components/CommandPalette";
import type { PaletteAction } from "./lib/command-palette";
import { APP_SHORTCUT_LABELS, matchAppShortcut } from "./lib/keyboard-shortcuts";
import { formatFullDateTime, formatSessionListTime } from "./lib/message-time";
import { clampPreviewSplit, PREVIEW_SPLIT_MAX, PREVIEW_SPLIT_MIN, previewSplitFromKey } from "./lib/preview-split";
import { resolvePreviewKind } from "./lib/preview-kind";
import { workAreaPreviewClasses } from "./lib/preview-layout";
import { nextActivePreviewTabId } from "./lib/preview-tabs";
import { classifyPersonalSessionRole, isAutomationSessionSummary, isPersonalSessionSummary, isViewingPersonalMainSession } from "../../shared/session-origin";
import { groupSessionsByWorkspace, orderWorkspaceSessionsTree, organizeWorkspaceGroupsForSidebar, workspaceDisplayLabel, workspaceKey, type SessionWorkspaceGroup } from "./lib/session-groups";
import { findGroupByHomeWorkspace, findGroupForWorkspace, normalizeWorkspaceGroupPathKey } from "../../shared/workspace-groups";
import { WorkspaceGroupModal } from "./components/WorkspaceGroupModal";
import { requestSessionFork, waitAndPrefillForkMessage } from "./lib/session-fork-client";
import { pickTopicAgentId } from "./lib/topic-agent";
import { archivedSessionCount, personalArchivedSessionCount, personalSessionsForView, selectSessionPaths, selectedPathsInView, sessionsForView, toggleSessionSelection, type SessionSelection, type SessionView } from "./lib/session-view";
import { collectRunningSessions, hasRunningSession } from "./lib/running-sessions";
import { collectRecentCompletedSessions } from "./lib/recent-completions";
import { resolveThemeAssetUrls } from "../../shared/theme-assets";
import { resolveActiveThemeAssetScope } from "./lib/theme-store";
import { AI_PHASE_SETTLE_PULSE_MS, deriveBgActivity, deriveLiveAiPhase, resolveSettledAiPhase, type AiPhase, type LiveAiPhase } from "./lib/theme-atmosphere";
import { bubbleOpacityCss, chatStyleOverrideCss, collectThemeLayers, panelOpacityCss, scopeCustomThemeCss, themePresetCss, wallpaperOpacityCss } from "./lib/theme-presets";
import { panePermissionRequest, paneQuestionRequest, dropPaneStates, pruneParkedPanels, useDesktopStore } from "./store";
import { ConversationPane, type PaneComposerApi, type PaneDraftStore } from "./ConversationPane";
import { SplitLayout } from "./SplitLayout";
import {
  MAX_SPLIT_PANES,
  balancedAddPane,
  countLeaves,
  firstLeafId,
  leafIds,
  parseStoredSplitLayout,
  pruneToIds,
  removePane,
  replaceLeaf,
  swapRootChildren,
  toggleRootDirection,
  updateRatio,
  type SplitNode
} from "./lib/split-layout";
import { cssColorToHex, customCssHasWallpaper, readUiThemeContext, resolveEffectiveChatStyle } from "./lib/theme-runtime";
import { useOverlayLayer, useOverlayLayersOpen } from "./lib/overlay-layers";
import { useChatOverlayRegion } from "./lib/chat-overlay-region";
import { isSoftwareRenderer, readWebglRenderer, resolveBlurEnabled } from "./lib/graphics-tier";
import { showGalleryWallLanding } from "./lib/landing-gallery";
import { settingsAfterDialogClose } from "./lib/settings-rollback";
import { appearanceCommitOpen, closeAppearanceCommit, committedAppearance, openAppearanceCommit, updateAppearanceCommit } from "./lib/appearance-commit";
import { AppearanceSettings } from "./AppearanceSettings";
import { HooksSettings } from "./HooksSettings";
import { selectableCatalogModels } from "./lib/model-list";
import { automationRunToastMessage } from "./lib/automation-task-view";
import { shouldRevealBrowserTab } from "./lib/browser-reveal";
import { resourceScopeLabels, sessionRunStatusLabels, toolLabel } from "../../shared/locale";
import { SubagentSettings } from "./SubagentSettings";
import { UsageSettings } from "./UsageSettings";
import { AutomationSettings } from "./AutomationSettings";
import { GeneralSettings } from "./GeneralSettings";
import {
  SETTINGS_NAV_ITEMS,
  filterSettingsNavGroups,
  inferConnectionDetailFromQuery,
  inferSkillSegmentFromQuery,
  normalizeSettingsTab,
  resolveConnectionDetail,
  resolveSettingsNavContext,
  resolveSkillCenterSegment,
  type ConnectionDetailId,
  type SettingsTab,
  type SkillCenterSegment,
  type VisibleSettingsTab
} from "./lib/settings-nav";
import { McpSettings, CommandSettings } from "./ResourceSettings";
import { SkillsCenterSettings } from "./SkillsCenterSettings";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { UpdatesSettings } from "./UpdatesSettings";
import { ModelSettings } from "./ModelSettings";

function normalizeSessionPath(value: string): string {
  return value.split(String.fromCharCode(92)).join("/").toLowerCase();
}

function sameSessionPath(left: string, right: string): boolean {
  return normalizeSessionPath(left) === normalizeSessionPath(right);
}

function previewTargetKey(target: PreviewTarget): string {
  switch (target.type) {
    case "artifact": return target.artifact.id;
    case "browser": return target.id ?? "browser";
    case "terminal": return "terminal";
    case "ssh": return "ssh";
    case "ssh-batch": return "ssh-batch";
    case "ssh-terminal": return target.terminalId;
    case "file": return target.file.relativePath;
    case "plan": return "plan";
    case "report": return `report-${target.runId ?? target.title}`;
    case "delegation": return `delegation-${target.delegation.childSessionId}`;
    case "panel-app": return `panel-app:${target.appId}`;
    default: return `${target.type}-${target.path ?? target.title}`;
  }
}

interface PreviewState {
  tabs: PreviewTab[];
  activeTabId: string;
}
// powershell 为 opt-in：新建 Agent 默认关闭（与 settings.defaultToolEnabled 对齐）。
const agentTools: BuiltinToolName[] = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];

type SlashCommandBase = {
  trigger: string;
  label: string;
  description: string;
};

type SlashCommand = SlashCommandBase & (
  | { kind: "skill"; skillName: string }
  | { kind: "command"; command: RuntimeCommand }
);

function readStoredPreviewSplit(): number {
  try {
    const value = window.localStorage.getItem("pidesktop.preview-split");
    return value === null ? 50 : clampPreviewSplit(Number(value));
  } catch {
    return 50;
  }
}

/**
 * 作品「继续开发」跨工作区新建话题后的注入预算。
 *
 * 用户切走/新会话迟迟不挂载时不能把旧文本一直挂在待注入队列里（否则若干秒后
 * 用户在别的会话里打字，文本会突然被追进去）。超时即丢，退回「请手动再点一次」。
 */
const GALLERY_DEV_INJECT_TIMEOUT_MS = 10_000;
/** 新会话的 composer 尚未注册时的重试间隔（一次 snapshot 往返的粒度）。 */
const GALLERY_DEV_INJECT_RETRY_MS = 60;
/**
 * 「正在后台启动服务…」横幅里报的等待预算（秒）。
 * 与主进程的就绪预算同源（GALLERY_SERVICE_WAIT_MS）：写死一个数字过段时间就会和真值分叉，
 * 用户看到「最多等 30 秒」而实际等到 60 秒，比不给数字更糟。
 */
const GALLERY_SERVICE_WAIT_SECONDS = Math.round(GALLERY_SERVICE_WAIT_MS / 1000);

/** 启动时恢复上次的分屏布局（会话列表就绪后逐格激活；失效格子被修剪）。
 *  单叶布局归一化为 null（单格不该走分屏渲染分支）。 */
function readStoredSplitState(): { tree: SplitNode | null; focusedPane?: string } {
  try {
    const parsed = parseStoredSplitLayout(window.localStorage.getItem("pidesktop.split-layout"));
    if (!parsed || parsed.tree.kind === "leaf") return { tree: null };
    return parsed;
  } catch {
    return { tree: null };
  }
}

function PreviewDivider({ split, dragging, onStart, onMove, onEnd, onCancel, onKeyDown, onReset }: {
  split: number;
  dragging: boolean;
  onStart(event: ReactPointerEvent<HTMLDivElement>): void;
  onMove(event: ReactPointerEvent<HTMLDivElement>): void;
  onEnd(event: ReactPointerEvent<HTMLDivElement>): void;
  onCancel(event: ReactPointerEvent<HTMLDivElement>): void;
  onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void;
  onReset(): void;
}): ReactNode {
  const [stacked, setStacked] = useState(() => window.matchMedia("(max-width: 760px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = (): void => setStacked(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return (
    <div
      className={`preview-divider${dragging ? " dragging" : ""}`}
      data-part="preview-divider"
      role="separator"
      aria-label="调整聊天和预览宽度"
      aria-orientation={stacked ? "horizontal" : "vertical"}
      aria-valuemin={PREVIEW_SPLIT_MIN}
      aria-valuemax={PREVIEW_SPLIT_MAX}
      aria-valuenow={Math.round(split)}
      aria-valuetext={`${Math.round(split)}% 聊天区域`}
      title="拖动调整分屏，双击恢复均分"
      tabIndex={0}
      onPointerDown={onStart}
      onPointerMove={onMove}
      onPointerUp={onEnd}
      onPointerCancel={onCancel}
      onLostPointerCapture={onCancel}
      onKeyDown={onKeyDown}
      onDoubleClick={onReset}
    />
  );
}
const SETTINGS_TAB_ICONS: Record<VisibleSettingsTab, typeof Settings> = {
  general: SlidersHorizontal,
  appearance: Sparkles,
  updates: Download,
  models: Cpu,
  agents: Bot,
  subagents: Users,
  personal: Bot,
  mcp: PlugZap,
  skills: Puzzle,
  commands: SquareTerminal,
  connections: Radio,
  automation: Zap,
  hooks: GitBranch,
  usage: Activity
};

interface WorkspaceMenuEntry {
  path: string;
  openedAt?: number;
  missing?: boolean;
}

const EMPTY_WORKSPACE_GROUPS: WorkspaceGroup[] = [];

/** 顶栏工作区切换菜单：当前 + 分组 + 全部最近工作区 + 有会话的工作区（按路径去重）。 */
function WorkspaceMenu({ activeWorkspace, subtitle, recentWorkspaces, workspaceGroups, sessions, onOpen, onOpenGroupSession, onManageGroups, onChoose, onMenuOpenChange }: {
  activeWorkspace?: string;
  subtitle?: string;
  recentWorkspaces: readonly RecentWorkspace[];
  workspaceGroups: readonly WorkspaceGroup[];
  sessions: readonly SessionSummary[];
  onOpen(path: string): void;
  onOpenGroupSession(groupId: string): void;
  onManageGroups(): void;
  onChoose(): void;
  onMenuOpenChange?(open: boolean): void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  function toggle(next: boolean): void {
    setOpen(next);
    onMenuOpenChange?.(next);
  }

  useEffect(() => {
    if (!open) return;
    const closeOnPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) toggle(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        toggle(false);
      }
    };
    document.addEventListener("pointerdown", closeOnPointerDown);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointerDown);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
    // toggle 每次渲染重建；open 变化才会真正重挂监听，无需进依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const groupHomeKeys = useMemo(() => {
    const set = new Set<string>();
    for (const group of workspaceGroups) {
      if (group.homeWorkspace) set.add(normalizeWorkspaceGroupPathKey(group.homeWorkspace));
    }
    return set;
  }, [workspaceGroups]);

  const items = useMemo(() => {
    const byKey = new Map<string, WorkspaceMenuEntry>();
    const add = (path: string, openedAt?: number, missing?: boolean): void => {
      const trimmed = path.trim();
      if (!trimmed) return;
      if (groupHomeKeys.has(normalizeWorkspaceGroupPathKey(trimmed))) return;
      const key = workspaceKey(trimmed);
      const existing = byKey.get(key);
      if (existing) {
        if (openedAt !== undefined && existing.openedAt === undefined) existing.openedAt = openedAt;
        if (missing) existing.missing = true;
        return;
      }
      byKey.set(key, { path: trimmed, openedAt, missing });
    };
    if (activeWorkspace) add(activeWorkspace);
    for (const group of workspaceGroups) {
      for (const member of group.workspaces) add(member);
    }
    for (const recent of recentWorkspaces) add(recent.path, recent.openedAt, recent.missing);
    for (const session of sessions) add(session.workspace, undefined, session.workspaceMissing);
    return [...byKey.values()];
  }, [activeWorkspace, workspaceGroups, recentWorkspaces, sessions, groupHomeKeys]);
  const allPaths = items.map((item) => item.path);

  const activeGroupMatch = findGroupForWorkspace(workspaceGroups, activeWorkspace);
  const workspaceTitle = activeGroupMatch?.isGroupHome
    ? `分组 · ${activeGroupMatch.group.name}`
    : (activeWorkspace?.split(/[\\/]/u).at(-1) ?? "选择工作区");
  const effectiveSubtitle = activeGroupMatch?.isGroupHome
    ? `${activeGroupMatch.group.workspaces.length} 个成员工作区${subtitle ? ` · ${subtitle}` : ""}`
    : activeGroupMatch
      ? `${activeGroupMatch.group.name}${subtitle ? ` · ${subtitle}` : ""}`
      : subtitle;

  const itemByKey = useMemo(() => new Map(items.map((item) => [normalizeWorkspaceGroupPathKey(item.path), item])), [items]);
  const groupedPathKeys = useMemo(() => {
    const set = new Set<string>();
    for (const group of workspaceGroups) {
      for (const ws of group.workspaces) set.add(normalizeWorkspaceGroupPathKey(ws));
    }
    return set;
  }, [workspaceGroups]);
  const ungroupedItems = useMemo(
    () => items.filter((item) => !groupedPathKeys.has(normalizeWorkspaceGroupPathKey(item.path))),
    [items, groupedPathKeys]
  );

  return (
    <div className="workspace-menu-shell" ref={rootRef}>
      <button
        className="workspace-title-trigger"
        data-control="workspace-open"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={activeGroupMatch?.isGroupHome
          ? `分组级会话：${activeGroupMatch.group.name}（${activeGroupMatch.group.workspaces.length} 个工作区）`
          : activeWorkspace
            ? `${activeWorkspace}（点击切换工作区）`
            : "点击打开工作区"}
        onClick={() => toggle(!open)}
      >
        {activeGroupMatch?.isGroupHome ? <Layers size={15} /> : <Folder size={15} />}
        <span className="workspace-title-text">
          <strong>{workspaceTitle}</strong>
          {effectiveSubtitle && <small>{effectiveSubtitle}</small>}
        </span>
        <ChevronDown size={13} />
      </button>
      {open ? (
        <div className="workspace-switch-menu" role="menu" aria-label="切换工作区">
          <div className="workspace-switch-head"><span>切换工作区</span><small>{items.length} 个</small></div>
          {workspaceGroups.map((group) => {
            const isHomeCurrent = Boolean(
              activeWorkspace && group.homeWorkspace && normalizeWorkspaceGroupPathKey(activeWorkspace) === normalizeWorkspaceGroupPathKey(group.homeWorkspace)
            );
            return (
              <div className="workspace-switch-group" key={group.id}>
                <button
                  className={`workspace-switch-item workspace-switch-group-home${isHomeCurrent ? " current" : ""}`}
                  type="button"
                  role="menuitem"
                  title={`新建或进入分组「${group.name}」级会话（覆盖组内 ${group.workspaces.length} 个工作区）`}
                  onClick={() => { toggle(false); onOpenGroupSession(group.id); }}
                >
                  <Layers size={14} />
                  <span><strong>{group.name}</strong><small>分组级会话 · {group.workspaces.length} 个工作区</small></span>
                  {isHomeCurrent ? <Check size={13} /> : null}
                </button>
                {group.workspaces.map((memberPath) => {
                  const entry = itemByKey.get(normalizeWorkspaceGroupPathKey(memberPath)) ?? { path: memberPath };
                  const current = activeWorkspace !== undefined && workspaceKey(entry.path) === workspaceKey(activeWorkspace);
                  return (
                    <button
                      className={`workspace-switch-item workspace-switch-group-member${current ? " current" : ""}`}
                      type="button"
                      role="menuitem"
                      key={workspaceKey(entry.path)}
                      title={entry.missing ? `目录不存在：${entry.path}` : entry.path}
                      disabled={entry.missing}
                      onClick={() => { toggle(false); onOpen(entry.path); }}
                    >
                      <Folder size={13} />
                      <span><strong>{workspaceDisplayLabel(entry.path, allPaths)}</strong><small>{entry.path}</small></span>
                      {entry.missing ? <span className="session-workspace-missing">目录不存在</span> : current ? <Check size={13} /> : null}
                    </button>
                  );
                })}
              </div>
            );
          })}
          {ungroupedItems.map((item) => {
            const current = activeWorkspace !== undefined && workspaceKey(item.path) === workspaceKey(activeWorkspace);
            return (
              <button
                className={`workspace-switch-item${current ? " current" : ""}`}
                type="button"
                role="menuitem"
                key={workspaceKey(item.path)}
                title={item.missing ? `目录不存在：${item.path}` : item.path}
                disabled={item.missing}
                onClick={() => { toggle(false); onOpen(item.path); }}
              >
                <Folder size={14} />
                <span><strong>{workspaceDisplayLabel(item.path, allPaths)}</strong><small>{item.path}</small></span>
                {item.missing ? <span className="session-workspace-missing">目录不存在</span> : current ? <Check size={13} /> : null}
              </button>
            );
          })}
          <div className="workspace-switch-footer-actions">
            <button className="workspace-switch-open-folder" type="button" data-control="workspace-choose" onClick={() => { toggle(false); onChoose(); }}>
              <FolderOpen size={14} />打开文件夹…
            </button>
            <button className="workspace-switch-open-folder" type="button" onClick={() => { toggle(false); onManageGroups(); }}>
              <FolderPlus size={14} />新建分组…
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}


function SettingsDialog({ settings, models, providers, resources, workspaceOpen, workspacePath, initialTab, jevKeyConfigured, onClose, onCreateInSession, onInvokeSkill, onOpenWorkbench, onOpenMemoryCenter, registerClose }: { settings: import("../../shared/protocol").DesktopSettings; jevKeyConfigured: boolean; models: ModelOption[]; providers: ProviderOption[]; resources: ResourceCatalog; workspaceOpen: boolean; workspacePath?: string; initialTab?: SettingsTab; onClose(): void; onCreateInSession(): void; onInvokeSkill?(skillName: string, prompt?: string): void; onOpenWorkbench(): void; onOpenMemoryCenter?(): void; registerClose?(close: (() => void) | undefined): void }): ReactNode {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "general");
  const [skillSegment, setSkillSegment] = useState<SkillCenterSegment>(() => resolveSkillCenterSegment(initialTab ?? "general") ?? "installed");
  const [connectionDetail, setConnectionDetail] = useState<ConnectionDetailId | undefined>(() => resolveConnectionDetail(initialTab ?? "general"));
  const [navQuery, setNavQuery] = useState("");
  const navigateTab = useCallback((next: SettingsTab, opts?: { skillSeg?: SkillCenterSegment; connDetail?: ConnectionDetailId | null }) => {
    const resolvedSkillSeg = opts?.skillSeg ?? resolveSkillCenterSegment(next);
    if (resolvedSkillSeg) setSkillSegment(resolvedSkillSeg);
    else if (next === "skills") setSkillSegment("installed");
    if (opts?.connDetail !== undefined) {
      setConnectionDetail(opts.connDetail ?? undefined);
    } else {
      setConnectionDetail(resolveConnectionDetail(next));
    }
    setTab(next);
  }, []);
  // 命令面板/侧栏入口：设置页已打开（初始 tab 已固定）时也能切到指定 tab。
  useEffect(() => {
    if (initialTab) navigateTab(initialTab);
  }, [initialTab, navigateTab]);
  const activeTab = normalizeSettingsTab(tab);
  const navContext = useMemo(() => resolveSettingsNavContext(tab), [tab]);
  const filteredNavGroups = useMemo(() => filterSettingsNavGroups(navQuery), [navQuery]);
  const initialSettingsRef = useRef<import("../../shared/protocol").DesktopSettings>(structuredClone(settings));
  // 弹窗打开期间持有「已落盘外观」：弹窗外的保存（命令面板切访问模式 / 切主题）只能提交它，
  // 弹窗里的外观草稿不会跟着无关保存写进磁盘（见 lib/appearance-commit.ts）。
  const committedAppearanceRef = useRef<import("../../shared/protocol").AppearanceSettings>(structuredClone(settings.appearance));
  useEffect(() => {
    openAppearanceCommit(committedAppearanceRef.current);
    return () => closeAppearanceCommit();
  }, []);
  const [agentList, setAgentList] = useState<AgentProfile[]>(settings.agents);
  const [selectedAgentId, setSelectedAgentId] = useState(settings.currentAgentId);
  // 列表「使用中」徽标读快照的 agentId（运行时真值），而不是 settings.currentAgentId
  // ——后者只在 agent.select/save 时同步，切角色后可能落后一拍。
  const activeAgentId = useDesktopStore((state) => state.snapshot.agentId);
  // 左栏底部的版本标签：读 bootstrap 带下来的 app.getVersion()（打包版 = 安装包版本，
  // dev 版 = package.json 版本），用于一眼确认当前跑的是哪一版。
  const appVersion = useDesktopStore((state) => state.appVersion);
  const dialogUpdateVersion = useDesktopStore((state) =>
    state.intranetUpdate?.app.hasUpdate || state.intranetUpdate?.app.status === "ready"
      ? (state.intranetUpdate.app.readyVersion ?? state.intranetUpdate.app.latest?.version ?? "")
      : ""
  );
  const selectedAgent = agentList.find((agent) => agent.id === selectedAgentId) ?? agentList[0];
  const configuredModels = selectableCatalogModels(models).filter((model) => model.configured);
  function closeSettings(): void {
    // 回滚弹窗草稿，但主进程已落盘的 IM 通道配置取 live 值（否则「保存成功、重进就没了」）。
    // appearance 一律回到**已落盘**那份（弹窗打开时记下、每次真保存推进）：草稿必须彻底丢弃，
    // 不能因为弹窗期间别的保存写过 appearance 就把半成品留在内存里。
    const restored = settingsAfterDialogClose(initialSettingsRef.current, useDesktopStore.getState().settings);
    restored.appearance = structuredClone(committedAppearanceRef.current);
    useDesktopStore.setState({ settings: restored });
    onClose();
  }
  // 窗口内 Ctrl+, 收起设置时也必须走同一条回滚（2026-12-05）：它此前直接
  // setSettingsOpen(false)，外观草稿原封不动留在 store 里继续生效，而下次打开时
  // initialSettingsRef 会把这份草稿当成新基线——用户再也回不到打开前的样子。
  // 用 ref 桥接而不是把回滚逻辑搬去 App：SettingsDialog 是 ExitWrap 的子树（单实例），
  // 卸载时必须归还 undefined，避免留下指向已卸载组件的闭包。
  const closeSettingsRef = useRef(closeSettings);
  closeSettingsRef.current = closeSettings;
  useEffect(() => {
    registerClose?.(() => closeSettingsRef.current());
    return () => registerClose?.(undefined);
  }, [registerClose]);
  /**
   * 刷新取消回滚基线，并把 store 同步成刚提交的这份。
   *
   * `appearanceSaved` = 这次提交**真的带着 appearance 落盘**（外观页保存 / 通用页整包保存）。
   * 为 false 时（只提交了模型服务 / Jev / 视觉 / 角色等）基线里的 appearance 必须保持打开
   * 时的已提交值：否则「外观页改了一半 → 切到通用页保存 Jev → 点取消」会把外观草稿当成
   * 已保存内容留在内存里，随后任何一次无关的 settings.save 就把它写进磁盘（2026-12-05）。
   * store 仍写 live（含未提交草稿），这条规则只约束基线。
   */
  function markSettingsSaved(nextSettings: import("../../shared/protocol").DesktopSettings, options: { appearanceSaved?: boolean } = {}): void {
    const saved = structuredClone(nextSettings);
    initialSettingsRef.current = options.appearanceSaved === true
      ? saved
      : { ...saved, appearance: structuredClone(initialSettingsRef.current.appearance) };
    if (options.appearanceSaved === true) {
      committedAppearanceRef.current = structuredClone(saved.appearance);
      updateAppearanceCommit(saved.appearance);
    }
    useDesktopStore.setState({ settings: saved });
  }


  function newAgent(): void {
    const id = `agent-${Date.now()}`;
    const agent: AgentProfile = { id, name: "新 Agent", description: "", systemPrompt: "", divMode: "auto", defaultThinkingLevel: "medium", tools: Object.fromEntries(agentTools.map((tool) => [tool, tool !== "powershell"])) as Record<BuiltinToolName, boolean> };
    setAgentList((current) => [...current, agent]);
    setSelectedAgentId(id);
  }

  function updateAgent(patch: Partial<AgentProfile>): void {
    if (!selectedAgent) return;
    setAgentList((current) => current.map((agent) => agent.id === selectedAgent.id ? { ...agent, ...patch } : agent));
  }

  /**
   * 单键 Skill overlay 写回：必须用函数式 setState 从 current 里取最新
   * skillOverrides 再合并——从闭包里的 selectedAgent 取会拿到本次渲染的
   * 旧值，同一事件里连续多次调用（批量场景）会互相覆盖只剩最后一次。
   */
  function updateAgentSkillOverride(skillId: string, enabled: boolean): void {
    if (!selectedAgent) return;
    setAgentList((current) => current.map((agent) => agent.id === selectedAgent.id
      ? { ...agent, skillOverrides: { ...agent.skillOverrides, [skillId]: enabled } }
      : agent));
  }

  /** 能力工具 overlay 写回：缺省启用 → 启用即删键，只存显式禁用（与 skillOverrides 同构）。 */
  function updateAgentToolOverride(key: string, enabled: boolean): void {
    if (!selectedAgent) return;
    const overrides = { ...selectedAgent.toolOverrides };
    if (enabled) delete overrides[key];
    else overrides[key] = false;
    updateAgent({ toolOverrides: Object.keys(overrides).length > 0 ? overrides : undefined });
  }

  async function saveAgent(): Promise<void> {
    if (!selectedAgent || !selectedAgent.name.trim()) return;
    const normalized = { ...selectedAgent, name: selectedAgent.name.trim() };
    await window.piDesktop.send({ type: "agent.save", agent: normalized });
    const nextSettings = { ...settings, agents: agentList.map((agent) => agent.id === normalized.id ? normalized : agent) };
    setAgentList(nextSettings.agents);
    markSettingsSaved(nextSettings);
  }

  function duplicateAgent(): void {
    if (!selectedAgent) return;
    const copy: AgentProfile = { ...selectedAgent, id: `agent-${Date.now()}`, name: `${selectedAgent.name} 副本`, tools: { ...selectedAgent.tools }, ...(selectedAgent.skillOverrides ? { skillOverrides: { ...selectedAgent.skillOverrides } } : {}), ...(selectedAgent.toolOverrides ? { toolOverrides: { ...selectedAgent.toolOverrides } } : {}) };
    setAgentList((current) => [...current, copy]);
    setSelectedAgentId(copy.id);
  }

  async function archiveAgent(): Promise<void> {
    if (!selectedAgent || selectedAgent.id === "default") return;
    await window.piDesktop.send({ type: "agent.archive", agentId: selectedAgent.id, archived: true });
    const nextAgents = agentList.map((agent) => agent.id === selectedAgent.id ? { ...agent, archived: true } : agent);
    setAgentList(nextAgents);
    setSelectedAgentId("default");
    // 不本地乐观回写 currentAgentId：等 runtime 的 snapshot.agentId 回推（失败时 UI 不能先假装切走）。
    markSettingsSaved({ ...settings, agents: nextAgents });
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={closeSettings}>
      <section className="settings-dialog settings-center settings-wide" data-pane="settings-dialog" onMouseDown={(event) => event.stopPropagation()}>
        <header className="settings-dialog-header">
          <div>
            <Settings size={19} />
            <div>
              <div className="settings-dialog-title-row">
                <h2>ChatAnyTime 设置</h2>
                <span className="settings-dialog-crumb" aria-label="当前设置位置">
                  <span>{navContext.group.label}</span>
                  <ChevronRight size={12} aria-hidden="true" />
                  <strong>{navContext.item.label}</strong>
                </span>
              </div>
              <p>{navContext.item.description}</p>
            </div>
          </div>
          <button className="icon-button" type="button" title="关闭设置" aria-label="关闭设置" onClick={closeSettings}><X size={18} /></button>
        </header>
        <div className="settings-body">
          <nav className="settings-tabs" aria-label="设置分类导航">
            <div className="settings-nav-search">
              <Search size={13} className="settings-nav-search-icon" aria-hidden="true" />
              <input
                type="search"
                value={navQuery}
                placeholder="搜索设置项…"
                aria-label="搜索设置项"
                onChange={(event) => setNavQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    const first = filteredNavGroups[0]?.items[0]?.item;
                    if (first) {
                      event.preventDefault();
                      navigateTab(first.tab, {
                        ...(first.tab === "skills" ? { skillSeg: inferSkillSegmentFromQuery(navQuery) ?? "installed" } : {}),
                        ...(first.tab === "connections" ? { connDetail: inferConnectionDetailFromQuery(navQuery) ?? null } : {})
                      });
                    }
                  } else if (event.key === "Escape" && navQuery) {
                    event.preventDefault();
                    event.stopPropagation();
                    setNavQuery("");
                  }
                }}
              />
              {navQuery && (
                <button
                  type="button"
                  className="settings-nav-search-clear"
                  aria-label="清空搜索"
                  title="清空搜索"
                  onClick={() => setNavQuery("")}
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <div className="settings-tabs-scroll">
              {filteredNavGroups.length === 0 ? (
                <div className="settings-nav-empty">
                  <span>未找到匹配的设置项</span>
                  <button type="button" className="secondary-button compact-button" onClick={() => setNavQuery("")}>重置搜索</button>
                </div>
              ) : (
                filteredNavGroups.map((group) => (
                  <div className="settings-nav-group" key={group.id}>
                    <div className="settings-nav-group-label">{group.label}</div>
                    <div className="settings-nav-group-items">
                      {group.items.map(({ item, matchedKeyword }) => {
                        const Icon = SETTINGS_TAB_ICONS[item.tab];
                        const isActive = activeTab === item.tab;
                        return (
                          <button
                            key={item.tab}
                            type="button"
                            data-settings-tab={item.tab}
                            className={isActive ? "settings-nav-item active" : "settings-nav-item"}
                            aria-current={isActive ? "page" : undefined}
                            title={item.description}
                            onClick={() => {
                              navigateTab(item.tab, {
                                ...(item.tab === "skills" ? { skillSeg: inferSkillSegmentFromQuery(navQuery) ?? "installed" } : {}),
                                ...(item.tab === "connections" ? { connDetail: inferConnectionDetailFromQuery(navQuery) ?? null } : {})
                              });
                            }}
                          >
                            <Icon size={14} className="settings-nav-icon" aria-hidden="true" />
                            <span className="settings-nav-copy">
                              <span className="settings-nav-label">{item.label}</span>
                              {matchedKeyword && <small className="settings-nav-hit">含：{matchedKeyword}</small>}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
            <div
              className={dialogUpdateVersion ? "settings-version has-update" : "settings-version"}
              data-control="settings-version"
              title={dialogUpdateVersion ? `发现新版本 v${dialogUpdateVersion}，点击查看更新` : appVersion ? `当前运行版本 ${appVersion}` : undefined}
              onClick={() => setTab("updates")}
            >
              {appVersion ? `版本 ${appVersion}` : ""}
              {dialogUpdateVersion && <em className="settings-version-badge">v{dialogUpdateVersion}</em>}
            </div>
          </nav>
          <div className="settings-content">
            {activeTab === "general" ? <GeneralSettings settings={settings} models={models} providers={providers} jevKeyConfigured={jevKeyConfigured} onSaved={(nextSettings) => { markSettingsSaved(nextSettings, { appearanceSaved: true }); }} onDraftCommitted={(nextSettings) => markSettingsSaved(nextSettings)} onCancel={closeSettings} /> : activeTab === "models" ? <ModelSettings settings={settings} models={models} providers={providers} onSaved={(nextSettings) => { markSettingsSaved(nextSettings); }} onDraftCommitted={(nextSettings) => markSettingsSaved(nextSettings)} onCancel={closeSettings} /> : activeTab === "agents" ? <AgentSettings agents={agentList} activeAgentId={activeAgentId} selectedAgentId={selectedAgent?.id ?? ""} models={configuredModels} providers={providers} resources={resources} onSelect={setSelectedAgentId} onCreate={newAgent} onUpdate={updateAgent} onUpdateSkillOverride={updateAgentSkillOverride} onUpdateToolOverride={updateAgentToolOverride} onSave={() => void saveAgent()} onDuplicate={duplicateAgent} onArchive={() => void archiveAgent()} /> : activeTab === "personal" ? <PersonalSettings settings={settings} models={models} providers={providers} onOpenImSettings={() => navigateTab("im")} onOpenWebhookSettings={() => navigateTab("webhooks")} onOpenMemoryCenter={onOpenMemoryCenter ? () => { closeSettings(); onOpenMemoryCenter(); } : undefined} /> : activeTab === "subagents" ? <SubagentSettings resources={resources} workspaceOpen={workspaceOpen} models={models} providers={providers} /> : activeTab === "mcp" ? <McpSettings resources={resources} /> : activeTab === "skills" ? <SkillsCenterSettings resources={resources} segment={skillSegment} onSegmentChange={setSkillSegment} onInvokeSkill={workspaceOpen && onInvokeSkill ? (name, prompt) => { closeSettings(); onInvokeSkill(name, prompt); } : undefined} /> : activeTab === "commands" ? <CommandSettings resources={resources} /> : activeTab === "updates" ? <UpdatesSettings /> : activeTab === "connections" ? <ConnectionsSettings detail={connectionDetail} onSelectDetail={setConnectionDetail} /> : activeTab === "hooks" ? <HooksSettings resources={resources} workspaceOpen={workspaceOpen} /> : activeTab === "usage" ? <UsageSettings onOpenSkillUsage={() => { navigateTab("skills", { skillSeg: "health" }); }} /> : activeTab === "automation" ? <AutomationSettings {...({ workspacePath, activeAgentId } as { workspacePath?: string; activeAgentId: string })} models={models} providers={providers} settings={settings} workspaceConfigured={workspaceOpen} workspaceName={workspacePath ? workspaceDisplayLabel(workspacePath, []) : undefined} onCreateInSession={() => { closeSettings(); onCreateInSession(); }} onOpenWorkbench={() => { closeSettings(); onOpenWorkbench(); }} onOpenRunSession={closeSettings} /> : <AppearanceSettings settings={settings} onSaved={(nextSettings) => { markSettingsSaved(nextSettings, { appearanceSaved: true }); }} onThemeApplied={(nextSettings) => markSettingsSaved(nextSettings, { appearanceSaved: true })} onCancel={closeSettings} />}
          </div>
        </div>
      </section>
    </div>
  );
}

const AUTOMATION_CENTER_TABS = new Set<string>(["today", "overview", "calendar", "tasks", "runs"]);
const EMPTY_PANE_IDS: string[] = [];

export function App(): ReactNode {
  // 细粒度订阅：流式期间 store 每 50ms 收到一帧新 snapshot，全量解构会让 App
  // 整棵子树（侧栏、标题栏、预览面板）每帧重渲染。这里只订阅真正被消费的
  // 字段；messages 整体不进入 App（消息流由 ConversationPane 自行订阅），
  // executions 也只取两个派生原始值（见 execution-select.ts）。
  const ready = useDesktopStore((state) => state.ready);
  const models = useDesktopStore((state) => state.models);
  const providers = useDesktopStore((state) => state.providers);
  const resources = useDesktopStore((state) => state.resources);
  const jevKeyConfigured = useDesktopStore((state) => state.jevKeyConfigured);
  const permissions = useDesktopStore((state) => state.permissions);
  const questions = useDesktopStore((state) => state.questions);
  const calendarTodos = useDesktopStore((state) => state.calendarTodos);
  const error = useDesktopStore((state) => state.error);
  const checkpointResult = useDesktopStore((state) => state.checkpointResult);
  const automationRun = useDesktopStore((state) => state.automationRun);
  const automation = useDesktopStore((state) => state.automation);
  const automationRuns = useDesktopStore((state) => state.automationRuns);
  const automationQueue = useDesktopStore((state) => state.automationQueue);
  const automationSeenAttentionAt = useDesktopStore((state) => state.automationSeenAttentionAt);
  const automationOpenSignal = useDesktopStore((state) => state.automationOpenSignal);
  const sessionFocusSignal = useDesktopStore((state) => state.sessionFocusSignal);
  const sshBatchOpenSignal = useDesktopStore((state) => state.sshBatchOpenSignal);
  const sshBatchPromptSignal = useDesktopStore((state) => state.sshBatchPromptSignal);
  const imStatus = useDesktopStore((state) => state.imStatus);
  const appUpdateState = useDesktopStore((state) => state.intranetUpdate?.app);
  const appUpdateStatus = appUpdateState?.status ?? "idle";
  const appUpdateActive = appUpdateStatus === "downloading" || appUpdateStatus === "verifying" || appUpdateStatus === "installing";
  const appUpdateReady = appUpdateStatus === "ready";
  const appUpdateBadgeVersion =
    appUpdateState && (appUpdateState.hasUpdate || appUpdateReady || appUpdateActive)
      ? (appUpdateState.readyVersion ?? appUpdateState.latest?.version ?? "")
      : "";
  const appUpdatePercent =
    appUpdateStatus === "verifying" || appUpdateStatus === "installing"
      ? 100
      : appUpdateState && appUpdateState.totalBytes > 0
        ? Math.max(0, Math.min(100, Math.round((appUpdateState.downloadedBytes / appUpdateState.totalBytes) * 100)))
        : 0;
  const appVersion = useDesktopStore((state) => state.appVersion);
  const firstRun = useDesktopStore((state) => state.firstRun);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState("");
  const [updateInstallDialogOpen, setUpdateInstallDialogOpen] = useState(false);
  const pendingAutoOpenInstallRef = useRef(false);
  const prevAppUpdateStatusRef = useRef(appUpdateStatus);
  useEffect(() => {
    const prev = prevAppUpdateStatusRef.current;
    prevAppUpdateStatusRef.current = appUpdateStatus;
    if ((prev === "downloading" || prev === "verifying") && appUpdateStatus === "ready" && pendingAutoOpenInstallRef.current) {
      pendingAutoOpenInstallRef.current = false;
      setUpdateInstallDialogOpen(true);
      return;
    }
    if (appUpdateStatus === "installing") {
      pendingAutoOpenInstallRef.current = false;
      setUpdateInstallDialogOpen(true);
      return;
    }
    if (appUpdateStatus === "idle" || appUpdateStatus === "error") {
      pendingAutoOpenInstallRef.current = false;
    }
  }, [appUpdateStatus]);
  const initialize = useDesktopStore((state) => state.initialize);
  const clearError = useDesktopStore((state) => state.clearError);
  // snapshot 字段级订阅。sessions/recentWorkspaces 在 store 合并层做了身份保留
  // （内容不变则复用旧引用），流式帧不会触发这些选择器。
  const activeSessionId = useDesktopStore((state) => state.snapshot.sessionId);
  const activeSessionFile = useDesktopStore((state) => state.snapshot.sessionFile);
  const planMode = useDesktopStore((state) => state.snapshot.planMode === true);
  const paletteOpenTick = useDesktopStore((state) => state.paletteOpenTick);
  const activeWorkspace = useDesktopStore((state) => state.snapshot.workspace);
  const sessionSummaries = useDesktopStore((state) => state.snapshot.sessions);
  /** 有启用中定时任务的会话 id：侧栏行显示时钟标记（参考 dsh 的 schedule mark）。 */
  const automationSessionIds = useMemo(
    () => new Set(automation.filter((task) => task.enabled && task.sessionId).map((task) => task.sessionId!)),
    [automation]
  );
  const sessionSearch = useDesktopStore((state) => state.sessionSearch);
  /** 命令面板的会话检索结果（与侧栏那份分开，避免两边互相淹没）。 */
  const paletteSearch = useDesktopStore((state) => state.paletteSearch);
  const recentWorkspaces = useDesktopStore((state) => state.snapshot.recentWorkspaces);
  const workspaceGroups = useDesktopStore((state) => state.snapshot.workspaceGroups ?? EMPTY_WORKSPACE_GROUPS);
  const activeAgentId = useDesktopStore((state) => state.snapshot.agentId);
  const activeAgentName = useDesktopStore((state) => state.snapshot.agentName);
  const gitBranch = useDesktopStore((state) => state.snapshot.gitBranch);
  const runtimeBusy = useDesktopStore((state) => state.snapshot.busy);
  const runtimeStatus = useDesktopStore((state) => state.snapshot.status);
  const openingSession = useDesktopStore((state) => state.openingSession);
  // executions 只以**派生原始值**的形式进入 App（execution-select.ts）：工具
  // output 逐帧增长时数组每帧都是新引用，订阅整数组会让 App 以 ~20 fps 重建
  // 侧栏/顶栏/预览壳——而这两个 id 在 output 增长期间不变，选择器因此命中早退。
  // 需要整数组的少数回调（打开最新变更、编辑器冲突合并）在回调体内现取。
  const lastReviewId = useDesktopStore((state) => lastReviewExecutionId(state.snapshot.executions));
  const lastChangedExecutionId = useDesktopStore((state) => lastCompletedChangedExecutionId(state.snapshot.executions));
  // 派生布尔选择器：返回原始值，Object.is 比较，仅状态真正翻转时重渲染。
  // 主题根属性（data-ui-*）反映焦点格（分屏下即激活会话）的状态。
  const isGenerating = useDesktopStore((state) => Boolean(state.snapshot.busy && state.snapshot.turnTiming && state.snapshot.turnTiming.completedAt === undefined));
  const liveAiPhase = useDesktopStore((state) => deriveLiveAiPhase(state.snapshot));
  const hasTeamRunning = useDesktopStore((state) => (state.snapshot.team?.running ?? 0) > 0);
  const isChatEmpty = useDesktopStore((state) => !state.snapshot.workspace || (state.snapshot.messages.length === 0 && !(state.snapshot.busy && state.snapshot.turnTiming && state.snapshot.turnTiming.completedAt === undefined)));
  // 分屏布局：tree 为递归二叉分割树，focusedPane 是焦点格（= 激活会话）。
  // 权限/提问按格子集合过滤（焦点格优先），store 的数组跨会话累积，直接取
  // [0] 会把后台会话待决的弹窗冒到别的格子视图里；单窗口退化为 [激活会话]，
  // 与旧的“按当前激活会话过滤”行为一致。
  const [splitState, setSplitState] = useState(readStoredSplitState);
  const splitTree = splitState.tree;
  const focusedPaneId = splitState.focusedPane;
  const [maximizedPaneId, setMaximizedPaneId] = useState<string>();
  const paneIdsKey = splitTree ? leafIds(splitTree).join("\0") : "";
  const paneIds = useMemo(() => (paneIdsKey ? paneIdsKey.split("\0") : EMPTY_PANE_IDS), [paneIdsKey]);
  const paneIdSet = useMemo(() => new Set(paneIds), [paneIds]);
  const activeMaximizedId = maximizedPaneId && paneIdSet.has(maximizedPaneId) ? maximizedPaneId : undefined;
  const paneFocusOrder = useMemo(() => {
    const active = focusedPaneId ?? activeSessionId;
    return [active, ...paneIds.filter((id) => id !== active)].filter((id): id is string => Boolean(id));
  }, [paneIds, focusedPaneId, activeSessionId]);
  const permission = panePermissionRequest(permissions, paneFocusOrder);
  const question = paneQuestionRequest(questions, paneFocusOrder);
  const settings = useDesktopStore((state) => state.settings);
  const [personalDrawerOpen, setPersonalDrawerOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("pidesktop.personalDrawerOpen") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("pidesktop.personalDrawerOpen", personalDrawerOpen ? "1" : "0");
    } catch {
      /* ignore storage quota errors */
    }
  }, [personalDrawerOpen]);
  const [personalPastMainOpen, setPersonalPastMainOpen] = useState(false);
  /** 后台无感模式正在运行的浏览器会话（主进程推送，支持一键拉到侧边栏围观/人工接管）。 */
  const [backgroundBrowserSessions, setBackgroundBrowserSessions] = useState<BrowserBackgroundSessionInfo[]>([]);
  const backgroundBrowserSessionsRef = useRef(backgroundBrowserSessions);
  backgroundBrowserSessionsRef.current = backgroundBrowserSessions;
  const personalSettings = settings.personal;
  const personalModeActive = personalSettings?.enabled === true;
  const personalDisplayName = useMemo(
    () => resolvePersonalDisplayName(settings.agents, personalSettings),
    [settings.agents, personalSettings]
  );
  const personalAvatar = useMemo(
    () => resolvePersonalAvatar(settings.agents, personalSettings),
    [settings.agents, personalSettings]
  );
  const personalTagline = useMemo(
    () => resolvePersonalTagline(settings.agents, personalSettings),
    [settings.agents, personalSettings]
  );
  const personalPrimaryChannel = personalModeActive ? resolvePersonalPrimaryChannel(settings.im, personalSettings) : undefined;
  /** 个人总控是否启用对外通道（缺省开；显式关闭时顶栏显示「通道已关闭」并提供重新开启入口）。 */
  const personalChannelOn = personalChannelEnabled(personalSettings);
  const personalPrimaryStatus = personalPrimaryChannel
    ? imStatus?.channels.find((item) => item.channelId === personalPrimaryChannel.id)
    : undefined;
  const personalStatus = useDesktopStore((state) => state.personalStatus);
  const automationTranscripts = useDesktopStore((state) => state.automationTranscripts);
  const automationTranscriptErrors = useDesktopStore((state) => state.automationTranscriptErrors);
  const personalDrawerModel = useMemo(
    () => classifyPersonalDrawerState({
      queue: automationQueue,
      runs: automationRuns,
      permissions,
      personalStatus,
      imSettings: settings.im,
      imStatus,
      personal: personalSettings
    }),
    [automationQueue, automationRuns, permissions, personalStatus, settings.im, imStatus, personalSettings]
  );
  const personalPendingApprovalCount = personalDrawerModel.approvals.length;
  const activeSessionSummary = useMemo(
    () => sessionSummaries.find((item) => item.id === activeSessionId),
    [sessionSummaries, activeSessionId]
  );
  const viewingActiveQueueTask = useMemo(
    () => (activeSessionId ? automationQueue.active.find((item) => item.sessionId === activeSessionId) : undefined),
    [automationQueue.active, activeSessionId]
  );
  const viewingRecentRun = useMemo(
    () => (activeSessionId ? automationRuns.find((run) => run.sessionId === activeSessionId) : undefined),
    [automationRuns, activeSessionId]
  );
  const viewingWorkerRunNav = useMemo(() => {
    const taskId = viewingActiveQueueTask?.taskId
      ?? viewingRecentRun?.taskId
      ?? (activeSessionSummary?.origin?.kind === "automation" ? activeSessionSummary.origin.taskId : undefined);
    const task = taskId ? automation.find((item) => item.id === taskId) : undefined;
    if (!taskId || !viewingRecentRun) return { task, olderRun: undefined, newerRun: undefined };
    const taskRuns = automationRuns.filter((run) => run.taskId === taskId && run.status !== "skipped" && Boolean(run.sessionId));
    const idx = taskRuns.findIndex((run) => run.id === viewingRecentRun.id);
    return {
      task,
      newerRun: idx > 0 ? taskRuns[idx - 1] : undefined,
      olderRun: idx >= 0 && idx + 1 < taskRuns.length ? taskRuns[idx + 1] : undefined
    };
  }, [viewingActiveQueueTask, viewingRecentRun, activeSessionSummary, automation, automationRuns]);
  const isViewingPersonalMain = useMemo(() => isViewingPersonalMainSession({
    personalModeActive,
    activeAgentId,
    activeSessionFile,
    activeSessionSummary,
    mainSessionPath: personalSettings?.mainSessionPath,
    hasActiveQueueTask: Boolean(viewingActiveQueueTask),
    hasRecentRun: Boolean(viewingRecentRun)
  }), [personalModeActive, viewingActiveQueueTask, viewingRecentRun, activeSessionSummary, activeAgentId, personalSettings?.mainSessionPath, activeSessionFile]);
  const galleryApps = useDesktopStore((state) => state.galleryApps);
  // 后台服务看板的数据（主进程推送；进程不随页面/主窗口关闭而停）。
  const galleryServices = useDesktopStore((state) => state.galleryServices);
  const [messageActionError, setMessageActionError] = useState<string>();
  const setActionError = useCallback((message?: string): void => {
    setMessageActionError(message);
  }, []);
  /** 打开单文件回滚确认框：产物行自带该文件的 toolCallIds，无产物不弹。 */
  const openRollbackConfirm = useCallback((file: ReplyChangedFile, sessionId: string | undefined): void => {
    if (!sessionId || file.toolCallIds.length === 0) return;
    setRollbackTarget({ file, sessionId });
  }, []);
  // 主格 onRollback 的稳定身份：内联箭头每次渲染都是新函数，会击穿
  // ConversationPane 的 memo（流式期间 App 因 permissions/status 等低频
  // 订阅仍会重渲染）。经 ref 读最新激活会话 id，回调身份恒定。
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const mainPaneRollback = useCallback((file: ReplyChangedFile): void => {
    openRollbackConfirm(file, activeSessionIdRef.current);
  }, [openRollbackConfirm]);
  const [sidebarTab, setSidebarTab] = useState<"agents" | "topics">("topics");
  // 自动化运行会话默认不进话题列表；开关状态存 localStorage（用户偏好）。
  const [showAutomationSessions, setShowAutomationSessions] = useState<boolean>(() => {
    try { return window.localStorage.getItem("pidesktop.show-automation-sessions") === "1"; } catch { return false; }
  });
  const [sidebarQuery, setSidebarQuery] = useState("");
  const [personalSidebarQuery, setPersonalSidebarQuery] = useState("");
  const personalSearchRef = useRef<HTMLInputElement>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // 命令面板检索模式下用户输入的查询（CommandPalette 推上来；离开模式/关面板推空串）。
  const [paletteSessionQuery, setPaletteSessionQuery] = useState("");
  // 启动时所有工作区分组默认折叠（空表 = 无展开项）；用户展开后保持到退出。
  const [expandedWorkspaceGroups, setExpandedWorkspaceGroups] = useState<Record<string, boolean>>({});
  // 已展开过的分组保留挂载（折叠动画需要子节点），但**从未展开**的分组不渲染
  // 会话行：几百条历史会话的按钮/事件处理器不必在启动时全部进 DOM。
  const [mountedWorkspaceGroups, setMountedWorkspaceGroups] = useState<Record<string, boolean>>({});
  // 会话全文检索：标题过滤即时生效，内容检索防抖 300ms；不足 2 字不搜（单字命中噪声太大）。
  // requestId 与查询同帧写入，晚到的旧结果由 store 丢弃。
  const activeSidebarSearchQuery = personalModeActive ? personalSidebarQuery : sidebarQuery;
  useEffect(() => {
    const query = activeSidebarSearchQuery.trim();
    if ((!personalModeActive && sidebarTab !== "topics") || query.length < 2) {
      if (useDesktopStore.getState().sessionSearch.query) {
        useDesktopStore.setState({ sessionSearch: { query: "", loading: false, hits: [] } });
      }
      return;
    }
    const timer = window.setTimeout(() => {
      const requestId = `search-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      useDesktopStore.setState({ sessionSearch: { requestId, query, loading: true, hits: [] } });
      void window.piDesktop.send({ type: "session.search", requestId, query, showAutomation: showAutomationSessions }).catch((cause: unknown) => {
        useDesktopStore.setState((state) => state.sessionSearch.requestId === requestId
          ? { sessionSearch: { ...state.sessionSearch, loading: false, error: cause instanceof Error ? cause.message : "搜索失败" } }
          : state);
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [activeSidebarSearchQuery, personalModeActive, sidebarTab, showAutomationSessions]);

  // 注意：不在 activeAgentId 变化时清空检索结果——跨助手打开会话也会改变
  // snapshot.agentId，无条件清空会误伤正在进行的搜索。只在用户主动点助手行 /
  // 命令面板切换助手时清（见对应 onClick）。

  // 命令面板的会话检索：与侧栏同理（300ms 防抖 + ≥2 字 + requestId 防旧结果），
  // 但状态落在 store 的独立切片 paletteSearch，侧栏那份不受影响。
  // 查询一变先清空命中并置 loading：面板里看得见上一查的命中比空白更危险——
  // 用户可能对一条与当前关键字无关的结果按回车。
  useEffect(() => {
    const query = paletteSessionQuery.trim();
    const current = useDesktopStore.getState().paletteSearch;
    if (query.length < 2) {
      if (current.query || current.hits.length > 0) useDesktopStore.setState({ paletteSearch: { query: "", loading: false, hits: [] } });
      return;
    }
    if (current.query !== query) useDesktopStore.setState({ paletteSearch: { query, loading: true, hits: [] } });
    const timer = window.setTimeout(() => {
      const requestId = `palette-search-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      useDesktopStore.setState((state) => state.paletteSearch.query === query
        ? { paletteSearch: { ...state.paletteSearch, requestId, loading: true, hits: [] } }
        : state);
      void window.piDesktop.send({ type: "session.search", requestId, query, showAutomation: showAutomationSessions }).catch((cause: unknown) => {
        useDesktopStore.setState((state) => state.paletteSearch.requestId === requestId
          ? { paletteSearch: { ...state.paletteSearch, loading: false, error: cause instanceof Error ? cause.message : "搜索失败" } }
          : state);
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [paletteSessionQuery, showAutomationSessions]);

  // 全局快捷键（主进程 push）与窗口内 Ctrl/Cmd+K：两者都只是「打开」信号。
  // 其余窗口内快捷键（Ctrl+N / Ctrl+Shift+B / Ctrl+,）统一在下面的「命令与快捷键」
  // 段里分发——那里能拿到全部弹层状态，用来做「有对话框时不误触」的守卫。
  useEffect(() => {
    if (paletteOpenTick > 0) setPaletteOpen(true);
  }, [paletteOpenTick]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const onboardingCheckedRef = useRef(false);
  useEffect(() => {
    if (!ready || onboardingCheckedRef.current) return;
    onboardingCheckedRef.current = true;
    const liveSettings = useDesktopStore.getState().settings;
    if (shouldShowFirstRunOnboarding({ firstRun, settings: liveSettings, completed: readOnboardingCompleted() })) {
      setOnboardingOpen(true);
    }
  }, [ready, firstRun]);
  // SettingsDialog 把自己那条带基线回滚的 closeSettings 交上来（见组件里的 registerClose）。
  // Ctrl+, 收起与「打开工作台 / 记忆 / 上下文中心」都会关设置，必须走它；直接
  // setSettingsOpen(false) 会让外观草稿留在 store 里继续生效，且下次打开时被当成新基线。
  const closeSettingsDialogRef = useRef<(() => void) | undefined>(undefined);
  const registerSettingsClose = useCallback((close: (() => void) | undefined): void => {
    closeSettingsDialogRef.current = close;
  }, []);
  /** 关设置统一出口：优先走 SettingsDialog 那条带基线回滚的 closeSettings。 */
  const dismissSettings = useCallback((): void => {
    if (closeSettingsDialogRef.current) closeSettingsDialogRef.current();
    else { setSettingsOpen(false); setSettingsInitialTab(undefined); }
  }, []);
  // 图形档位只探测一次（惰性初始化）：软件渲染与否在进程生命周期内不变，而每次 App
  // 重渲染都建一个 WebGL 上下文是没必要的开销。诊断钩子见 lib/graphics-tier.ts。
  const [softwareRendering] = useState(() => isSoftwareRenderer(readWebglRenderer()));
  const blurEnabled = resolveBlurEnabled(settings.appearance.blur, softwareRendering);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab | undefined>(undefined);
  function openSettingsOn(tab: SettingsTab): void { openSettings(tab); }
  function savePersonalSettings(next: PersonalModeSettings): void {
    if (next.enabled) {
      setPreviewOpened(false);
      setAutomationCenterOpen(false);
      setMemoryCenterOpen(false);
      setContextCenterOpen(false);
    }
    void window.piDesktop.send({ type: "personal.save", settings: next }).catch((cause: unknown) => {
      setMessageActionError(cause instanceof Error ? cause.message : "切换 Personal Agent 模式失败");
    });
  }
  function focusPersonalMain(): void {
    void window.piDesktop.send({ type: "personal.focusMain" }).catch((cause: unknown) => {
      setMessageActionError(cause instanceof Error ? cause.message : "返回个人总控主线失败");
    });
  }
  function createNewPersonalSession(): void {
    setAutomationCenterOpen(false);
    setSidebarFlyoutOpen(false);
    setSessionView("active");
    void window.piDesktop.send({ type: "personal.newSession", kind: "side" }).catch((cause: unknown) => {
      setMessageActionError(cause instanceof Error ? cause.message : "新建临时支线会话失败");
    });
  }
  function startNewPersonalMainSession(): void {
    setAutomationCenterOpen(false);
    setSidebarFlyoutOpen(false);
    setSessionView("active");
    void window.piDesktop.send({ type: "personal.newSession", kind: "main" }).catch((cause: unknown) => {
      setMessageActionError(cause instanceof Error ? cause.message : "开启全新主线会话失败");
    });
  }
  function openPersonalQueueTask(item: AutomationActiveRun | AutomationQueuedRun): void {
    void window.piDesktop.send({
      type: "automation.session.open",
      taskId: item.taskId,
      ...(item.sessionId ? { sessionId: item.sessionId } : {}),
      agentId: item.agentId
    }).catch((cause: unknown) => {
      setMessageActionError(cause instanceof Error ? cause.message : "切换至后台任务对话失败");
    });
  }
  function openPersonalRunInPlace(runId: string): void {
    void window.piDesktop.send({ type: "automation.run.open", runId }).catch((cause: unknown) => {
      setMessageActionError(cause instanceof Error ? cause.message : "打开后台任务对话失败");
    });
  }
  function openRunInWorkbench(runId: string): void {
    void window.piDesktop.send({ type: "automation.run.open", runId })
      .then(() => savePersonalSettings({ ...(personalSettings ?? { enabled: false }), enabled: false }))
      .catch((cause: unknown) => {
        setMessageActionError(cause instanceof Error ? cause.message : "打开后台任务会话失败");
      });
  }
  function toggleAutomationSessions(): void {
    setShowAutomationSessions((current) => {
      const next = !current;
      try { window.localStorage.setItem("pidesktop.show-automation-sessions", next ? "1" : "0"); } catch { /* 本地偏好存不下不影响功能 */ }
      return next;
    });
    setSelectedSessionPaths({});
  }
  const [previewOpened, setPreviewOpened] = useState(false);
  // 统一全页任务工作台（替代旧右侧抽屉）：与预览、记忆中心、上下文中心互斥。
  const [automationCenterOpen, setAutomationCenterOpen] = useState(false);
  const [automationCenterTab, setAutomationCenterTab] = useState<AutomationCenterTab>("overview");
  const [automationCenterTaskId, setAutomationCenterTaskId] = useState<string | undefined>(undefined);
  const [automationCenterSelection, setAutomationCenterSelection] = useState<{ selection: UnifiedInboxSelection; at: number } | undefined>(undefined);
  const [automationCenterHighlight, setAutomationCenterHighlight] = useState<AutomationRunsHighlight>();
  const [engDigestBannerDismissed, setEngDigestBannerDismissed] = useState(false);
  const [memoryCenterOpen, setMemoryCenterOpen] = useState(false);
  const [memoryCenterEntryId, setMemoryCenterEntryId] = useState<string | undefined>(undefined);
  const [contextCenterOpen, setContextCenterOpen] = useState(false);
  /** 打开设置（侧栏按钮 / 顶栏按钮 / Ctrl+, / 命令面板都由它落地）。 */
  function openSettings(tab?: SettingsTab): void {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  }
  const [preview, setPreview] = useState<PreviewState>();
  const [previewAddMenuOpen, setPreviewAddMenuOpen] = useState(false);
  // 顶栏「作品」下拉的展开态：它的面板从顶栏向下伸进右侧预览区，而内置浏览器是
  // 原生 WebContentsView（永远浮在 DOM 之上），必须把状态抬到这里才能挂起原生视图。
  const [galleryMenuOpen, setGalleryMenuOpen] = useState(false);
  const previewRef = useRef<PreviewState | undefined>(preview);
  previewRef.current = preview;
  // 事件回调里读最新面板开合状态（与 previewRef 同款模式）。
  const previewOpenedRef = useRef(previewOpened);
  previewOpenedRef.current = previewOpened;
  const markAutomationAttentionSeen = useCallback((): void => {
    const now = Date.now();
    useDesktopStore.setState({ automationSeenAttentionAt: now });
    try { window.localStorage.setItem("pidesktop.automation-seen-attention-at", String(now)); } catch { /* 忽略本地存储失败 */ }
  }, []);
  const openAutomationCenter = useCallback((options?: { tab?: AutomationCenterTab; taskId?: string; highlight?: AutomationRunsHighlight; selection?: UnifiedInboxSelection } | string): void => {
    const normalized = typeof options === "string"
      ? (AUTOMATION_CENTER_TABS.has(options) ? { tab: options as AutomationCenterTab } : { taskId: options, tab: "tasks" as AutomationCenterTab })
      : options;
    setAutomationCenterTab(normalized?.tab ?? (normalized?.taskId ? "tasks" : normalized?.highlight ? "runs" : "overview"));
    setAutomationCenterTaskId(normalized?.taskId);
    setAutomationCenterSelection(normalized?.selection ? { selection: normalized.selection, at: Date.now() } : undefined);
    setAutomationCenterHighlight(normalized?.highlight);
    setAutomationCenterOpen(true);
    setMemoryCenterOpen(false);
    setContextCenterOpen(false);
    dismissSettings();
    setPreviewOpened(false);
    setPreviewAddMenuOpen(false);
    markAutomationAttentionSeen();
  }, [markAutomationAttentionSeen, dismissSettings]);
  function closeAutomationCenter(): void {
    setAutomationCenterOpen(false);
  }
  /** 记忆中心：全幅原子记忆管理台，与任务工作台/上下文中心/预览/设置互斥。 */
  const openMemoryCenter = useCallback((entryId?: string): void => {
    setMemoryCenterEntryId(entryId);
    setMemoryCenterOpen(true);
    setAutomationCenterOpen(false);
    setContextCenterOpen(false);
    dismissSettings();
    setPreviewOpened(false);
    setPreviewAddMenuOpen(false);
  }, [dismissSettings]);
  function closeMemoryCenter(): void {
    setMemoryCenterOpen(false);
    setMemoryCenterEntryId(undefined);
  }
  /** 上下文中心：只读的会话成分页，与记忆/工作台/预览互斥（都占 work-area 覆盖层）。 */
  const openContextCenter = useCallback((): void => {
    setContextCenterOpen(true);
    setMemoryCenterOpen(false);
    setAutomationCenterOpen(false);
    dismissSettings();
    setPreviewOpened(false);
    setPreviewAddMenuOpen(false);
  }, [dismissSettings]);
  const personalNewSession = useCallback((): void => {
    void window.piDesktop.send({ type: "personal.newSession", kind: "main" });
  }, []);
  function closeContextCenter(): void {
    setContextCenterOpen(false);
  }
  const [previewEditorStates, setPreviewEditorStates] = useState<Record<string, PreviewEditorState>>({});
  const [sidebarView, setSidebarView] = useState<"topics" | "files">("topics");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarFlyoutOpen, setSidebarFlyoutOpen] = useState(false);
  const sidebarSearchRef = useRef<HTMLInputElement>(null);
  const [browsingWorkspace, setBrowsingWorkspace] = useState("");
  const [browsingGroupId, setBrowsingGroupId] = useState<string | undefined>();
  const [groupModalState, setGroupModalState] = useState<{ group?: WorkspaceGroup; initialWorkspaces?: string[] } | null>(null);
  const [collapsedGroupSections, setCollapsedGroupSections] = useState<Record<string, boolean>>({});
  const [treeRefreshSignal, setTreeRefreshSignal] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [renameSession, setRenameSession] = useState<{ path: string; title: string } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  // 话题视图：全部 / 已归档（软归档只在列表层隐藏，会话文件原地不动）。
  const [sessionView, setSessionView] = useState<SessionView>("active");
  // 多选模式：批量归档 / 恢复 / 删除（归档区清理出口）。
  const [sessionMultiSelect, setSessionMultiSelect] = useState(false);
  const [selectedSessionPaths, setSelectedSessionPaths] = useState<SessionSelection>({});
  const [deleteSession, setDeleteSession] = useState<{ paths: string[]; title: string; mode: "single" | "bulk" } | null>(null);
  const [deleteWorkspace, setDeleteWorkspace] = useState<{ workspace: string; name: string; paths: string[]; runningCount: number } | null>(null);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  // —— checkpoint 回滚：单文件确认对话框目标 + 完成后的 toast ——
  const [rollbackTarget, setRollbackTarget] = useState<{ file: ReplyChangedFile; sessionId: string } | null>(null);
  const [checkpointToast, setCheckpointToast] = useState<string>();
  // —— 自动化运行异常 toast（失败/中止才弹；成功与投递静默，结果在运行记录里）——
  const [automationToast, setAutomationToast] = useState<{ message: string; runId?: string }>();
  const lastAutomationRunAtRef = useRef(0);
  useEffect(() => {
    if (!automationRun || automationRun.at === lastAutomationRunAtRef.current) return;
    lastAutomationRunAtRef.current = automationRun.at;
    // 运行中不弹 toast（运行记录面板顶部有运行中条目）；成功/投递也静默
    // （2026-11-03 用户要求「自动化结果不弹窗」），文案口径见 automationRunToastMessage。
    const message = automationRunToastMessage(automationRun);
    if (!message) return;
    setAutomationToast({ message, runId: automationRun.runId });
  }, [automationRun]);
  // 聊天里的 automation_create 卡片「打开」：直达全页任务工作台（任务与排期）。
  useEffect(() => {
    if (!automationOpenSignal) return;
    openAutomationCenter({ tab: "tasks" });
    useDesktopStore.setState({ automationOpenSignal: undefined });
  }, [automationOpenSignal, openAutomationCenter]);
  // 「查看结果」直达：打开任务工作台运行记录页并高亮该条。
  function viewAutomationRun(runId: string): void {
    setAutomationToast(undefined);
    openAutomationCenter({ tab: "runs", highlight: { runId, at: Date.now() } });
  }
  // —— 子代理完整记录（只读弹窗目标）；App 层开关，DelegationTranscript 挂在这里 ——
  const [transcriptTarget, setTranscriptTarget] = useState<DelegationProgress>();
  const lastCheckpointAtRef = useRef(0);
  useEffect(() => {
    if (!checkpointResult || checkpointResult.at === lastCheckpointAtRef.current) return;
    lastCheckpointAtRef.current = checkpointResult.at;
    setCheckpointToast(checkpointResult.message ?? "回滚完成");
    // 回滚改了盘上文件：文件树重新拉取（预览重开时自然读到新内容）。
    setTreeRefreshSignal((value) => value + 1);
  }, [checkpointResult]);
  // —— 界面动效：模态/面板的退出动画窗口（useExitPresence 延迟卸载 + styles.css
  // 退场动画；时长与 styles.css「界面动效基建」注释的对照表一致）——
  const settingsPresence = useExitPresence(settingsOpen, 160);
  const onboardingPresence = useExitPresence(onboardingOpen, 160);
  const updateInstallPresence = useExitPresence(updateInstallDialogOpen, 160);
  const automationCenterPresence = useExitPresence(automationCenterOpen, 180);
  const memoryCenterPresence = useExitPresence(memoryCenterOpen, 160);
  const contextCenterPresence = useExitPresence(contextCenterOpen, 160);
  const permissionPresence = useExitPresenceValue(permission, 130);
  const transcriptPresence = useExitPresenceValue(transcriptTarget, 160);
  const renamePresence = useExitPresenceValue(renameSession, 160);
  const deletePresence = useExitPresenceValue(deleteSession, 160);
  const rollbackPresence = useExitPresenceValue(rollbackTarget, 160);
  const deleteWorkspacePresence = useExitPresenceValue(deleteWorkspace, 160);
  const flyoutPresence = useExitPresence(sidebarFlyoutOpen, 160);
  // 预览面板：rendered 驱动 work-area 布局 class/分割条，退场期间布局不塌缩；
  // 退场时挂起 native 浏览器视图（browserSuspended），淡出的始终是 DOM 层。
  const previewPresence = useExitPresence(previewOpened, 180);
  // 全屏 DOM 弹层（气泡图片放大、Mermaid 放大图、对话框）打开时要挂起 native
  // 浏览器视图：它是原生 WebContentsView，浮在所有 DOM 之上，不挂起就会把弹层
  // 盖掉。深层组件内部开的弹层通过 lib/overlay-layers.ts 的计数登记上来。
  const overlayLayerOpen = useOverlayLayersOpen();
  // 会话级确认框虽然已收进聊天区（in-chat），但预览面板**全屏**时原生视图铺满整个窗口，
  // 收窄边界也躲不开——所以照旧登记进弹层计数，由 browserSuspended 兜底。
  useOverlayLayer(renamePresence.rendered || deletePresence.rendered || rollbackPresence.rendered || deleteWorkspacePresence.rendered || transcriptPresence.rendered);
  const previewVisible = previewPresence.rendered;
  const [previewSplit, setPreviewSplit] = useState(readStoredPreviewSplit);
  const [previewDragging, setPreviewDragging] = useState(false);
  // 原生内置浏览器（WebContentsView）永远浮在 DOM 之上，z-index 对它无效：凡是会
  // 盖到预览面板的 DOM 浮层/拖拽都必须临时挂起它。深层弹层（图片放大、Mermaid、
  // 右键菜单、各类对话框）经 overlayLayerOpen 汇总；顶栏作品下拉、命令面板、
  // 折叠侧边栏的飞出面板是 App 自己持有的浮层，直接在这里列出。
  const browserSuspended = previewDragging || settingsOpen || Boolean(permission) || Boolean(messageActionError) || previewAddMenuOpen || galleryMenuOpen || workspaceMenuOpen || paletteOpen || flyoutPresence.rendered || previewPresence.exiting || overlayLayerOpen;
  // 预览面板全屏（覆盖整个窗口）：面板关闭或标签清空即退出，不留残留状态。
  const [previewFullscreen, setPreviewFullscreen] = useState(false);
  useEffect(() => {
    if (!previewOpened || !preview || preview.tabs.length === 0) setPreviewFullscreen(false);
  }, [previewOpened, preview]);
  const previewDragPointerRef = useRef<number | undefined>(undefined);
  const workAreaRef = useRef<HTMLDivElement>(null);
  // 会话级确认框（删除话题 / 重命名 / 回滚 / 删除工作区全部会话）的遮罩只在会话区居中：
  // 遮挡者是预览面板里的原生 WebContentsView，让弹窗不与面板重叠即可避开；
  // 面板全屏时边界收窄也躲不开，仍由 browserSuspended 兜底。
  useChatOverlayRegion(workAreaRef);
  // —— 电脑控制模式：会话级开关，决定 computer_* 是否进本会话的活动工具集 ——
  //
  // 状态源是会话快照（不是本地 state），开关跟着会话落盘与恢复；且**默认关闭**——
  // 五个 computer_* 定义实测 ≈580 tokens/请求的前缀成本，绝大多数会话（写代码/查资料/整理文档）
  // 不会操作桌面窗口，不该替它付这份钱。全局总闸（设置页「通用」）关掉即任何会话都不注入。
  const computerMode = useDesktopStore((state) => state.snapshot.computerMode === true);
  const computerPreviews = useDesktopStore((state) => state.computerPreviews);
  const activeComputerPreviews = useMemo(() => {
    if (!activeSessionId) return [];
    return Object.values(computerPreviews)
      .filter((frame) => frame.sessionId === activeSessionId)
      .sort((a, b) => a.hwnd - b.hwnd);
  }, [computerPreviews, activeSessionId]);
  const teamMode = useDesktopStore((state) => state.snapshot.teamMode === true);
  // 作品发布结果 toast（gallery.notice）：成功也提示（用户需要知道发到哪了），
  // 缩略图降级/失败走 warn 文案。
  const galleryNotice = useDesktopStore((state) => state.galleryNotice);
  const [galleryToast, setGalleryToast] = useState<string>();
  /**
   * 「继续开发」跨工作区时的切换提示：切换本身有工作区名变化，但用户是在作品墙
   * 上点的，不说明一句就不知道话题已经被换掉了（且草稿已写好）。
   */
  const [galleryDevToast, setGalleryDevToast] = useState<string>();
  /** 每次继续开发拥有独立 id 与取消句柄；新操作取消旧等待，避免旧回执写进新话题。 */
  const pendingGalleryInjectRef = useRef<{ id: string; controller: AbortController; replace?: string } | undefined>(undefined);
  useEffect(() => () => pendingGalleryInjectRef.current?.controller.abort(), []);
  const lastGalleryNoticeAtRef = useRef(0);
  useEffect(() => {
    if (!galleryNotice || galleryNotice.at === lastGalleryNoticeAtRef.current) return;
    lastGalleryNoticeAtRef.current = galleryNotice.at;
    setGalleryToast(galleryNotice.message);
    setTreeRefreshSignal((value) => value + 1);
  }, [galleryNotice]);
  const hookNotice = useDesktopStore((state) => state.hookNotice);
  const [hookToast, setHookToast] = useState<string>();
  const lastHookNoticeAtRef = useRef(0);
  useEffect(() => {
    if (!hookNotice || hookNotice.at === lastHookNoticeAtRef.current) return;
    lastHookNoticeAtRef.current = hookNotice.at;
    setHookToast(hookNotice.message);
  }, [hookNotice]);
  // —— 分屏支撑：会话草稿（格子 remount 恢复）与 composer 主动写入桥 ——
  const draftsRef = useRef(new Map<string, string>());
  const draftStore = useMemo<PaneDraftStore>(() => ({
    load: (sessionId) => draftsRef.current.get(sessionId),
    save: (sessionId, text) => {
      if (text) draftsRef.current.set(sessionId, text);
      else draftsRef.current.delete(sessionId);
    }
  }), []);
  const composerBridge = useRef(new Map<string, PaneComposerApi>());
  const registerComposerApi = useCallback((api: PaneComposerApi | undefined, sessionId: string | undefined): void => {
    if (sessionId === undefined) return;
    if (api) composerBridge.current.set(sessionId, api);
    else composerBridge.current.delete(sessionId);
  }, []);
  // 已 watch 的格子集合（effect 维护）；session.new 在分屏中替换某格时记录待替换格。
  const watchedPaneIdsRef = useRef(new Set<string>());
  // 当前处于 hidden 模式（最大化中被隐藏、主进程停推）的格子集合。
  const hiddenPaneIdsRef = useRef(new Set<string>());
  const pendingPaneReplaceRef = useRef<string | undefined>(undefined);
  // 按会话维护右侧「批注篮」（Diff 行级批注 / 划词批注 / 浏览器元素与网页选区批注）。
  const reviewSessionKey = focusedPaneId ?? activeSessionId ?? "__global__";
  const [reviewAnnotationsBySession, setReviewAnnotationsBySession] = useState<Record<string, ReviewAnnotation[]>>({});
  const reviewAnnotationsRef = useRef(reviewAnnotationsBySession);
  reviewAnnotationsRef.current = reviewAnnotationsBySession;
  const reviewSeqRef = useRef(1);
  const [reviewUndo, setReviewUndo] = useState<{ sessionKey: string; items: ReviewAnnotation[]; message: string } | undefined>(undefined);
  const reviewUndoTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (reviewUndoTimerRef.current !== undefined) window.clearTimeout(reviewUndoTimerRef.current);
  }, []);
  const currentReviewAnnotations = reviewAnnotationsBySession[reviewSessionKey] ?? EMPTY_REVIEW_ANNOTATIONS;
  const currentReviewUndoMessage = reviewUndo && reviewUndo.sessionKey === reviewSessionKey ? reviewUndo.message : undefined;
  const scheduleReviewUndo = useCallback((sessionKey: string, items: ReviewAnnotation[], message: string): void => {
    if (reviewUndoTimerRef.current !== undefined) window.clearTimeout(reviewUndoTimerRef.current);
    setReviewUndo({ sessionKey, items, message });
    reviewUndoTimerRef.current = window.setTimeout(() => {
      reviewUndoTimerRef.current = undefined;
      setReviewUndo((current) => current?.sessionKey === sessionKey ? undefined : current);
    }, 6000);
  }, []);
  const dismissReviewUndo = useCallback((): void => {
    if (reviewUndoTimerRef.current !== undefined) {
      window.clearTimeout(reviewUndoTimerRef.current);
      reviewUndoTimerRef.current = undefined;
    }
    setReviewUndo(undefined);
  }, []);
  const addReviewAnnotation = useCallback((input: ReviewAnnotationInput): void => {
    const id = `rv-${Date.now().toString(36)}-${reviewSeqRef.current++}`;
    const entry: ReviewAnnotation = { ...input, id, createdAt: Date.now() };
    setReviewAnnotationsBySession((current) => ({
      ...current,
      [reviewSessionKey]: [...(current[reviewSessionKey] ?? []), entry]
    }));
    setReviewUndo((current) => current?.sessionKey === reviewSessionKey ? undefined : current);
  }, [reviewSessionKey]);
  const updateReviewAnnotation = useCallback((id: string, note: string): void => {
    const trimmed = note.trim();
    if (!trimmed) return;
    setReviewAnnotationsBySession((current) => {
      const list = current[reviewSessionKey];
      if (!list?.length) return current;
      return {
        ...current,
        [reviewSessionKey]: list.map((item) => item.id === id ? { ...item, note: trimmed } : item)
      };
    });
  }, [reviewSessionKey]);
  const deleteReviewAnnotation = useCallback((id: string): void => {
    setReviewAnnotationsBySession((current) => {
      const list = current[reviewSessionKey];
      if (!list?.length) return current;
      return {
        ...current,
        [reviewSessionKey]: list.filter((item) => item.id !== id)
      };
    });
  }, [reviewSessionKey]);
  const clearReviewAnnotations = useCallback((): void => {
    const existing = reviewAnnotationsRef.current[reviewSessionKey];
    if (!existing?.length) return;
    const snapshot = existing.slice();
    setReviewAnnotationsBySession((current) => ({ ...current, [reviewSessionKey]: [] }));
    scheduleReviewUndo(reviewSessionKey, snapshot, `已清空 ${snapshot.length} 条批注`);
  }, [reviewSessionKey, scheduleReviewUndo]);
  const undoReviewAnnotations = useCallback((): void => {
    if (!reviewUndo) return;
    const { sessionKey, items } = reviewUndo;
    dismissReviewUndo();
    setReviewAnnotationsBySession((current) => {
      const currentList = current[sessionKey] ?? [];
      const existingIds = new Set(currentList.map((item) => item.id));
      const restored = items.filter((item) => !existingIds.has(item.id));
      return {
        ...current,
        [sessionKey]: [...restored, ...currentList]
      };
    });
  }, [dismissReviewUndo, reviewUndo]);
  const sendReviewAnnotations = useCallback(async (): Promise<void> => {
    const items = reviewAnnotationsRef.current[reviewSessionKey] ?? [];
    const prompt = compileReviewAnnotationsPrompt(items);
    if (!prompt) return;
    const targetId = focusedPaneId ?? activeSessionId;
    if (!targetId) throw new Error("请先创建或打开一个会话");
    await sendPreviewSelectionToSession(window.piDesktop, targetId, prompt);
    const snapshot = items.slice();
    const sentIds = new Set(snapshot.map((item) => item.id));
    setReviewAnnotationsBySession((current) => ({
      ...current,
      [reviewSessionKey]: (current[reviewSessionKey] ?? []).filter((item) => !sentIds.has(item.id))
    }));
    scheduleReviewUndo(reviewSessionKey, snapshot, `已发送 ${snapshot.length} 条批注并清空批注篮`);
  }, [activeSessionId, focusedPaneId, reviewSessionKey, scheduleReviewUndo]);
  const insertReviewAnnotations = useCallback((): void => {
    const items = reviewAnnotationsRef.current[reviewSessionKey] ?? [];
    const prompt = compileReviewAnnotationsPrompt(items);
    if (!prompt) return;
    const targetId = focusedPaneId ?? activeSessionId;
    if (!targetId) return;
    composerBridge.current.get(targetId)?.insertText(prompt);
    const snapshot = items.slice();
    const sentIds = new Set(snapshot.map((item) => item.id));
    setReviewAnnotationsBySession((current) => ({
      ...current,
      [reviewSessionKey]: (current[reviewSessionKey] ?? []).filter((item) => !sentIds.has(item.id))
    }));
    scheduleReviewUndo(reviewSessionKey, snapshot, `已填入 ${snapshot.length} 条批注到输入框`);
  }, [activeSessionId, focusedPaneId, reviewSessionKey, scheduleReviewUndo]);
  // 浏览器元素选择：action === "basket" 加入批注篮，否则保持写入焦点格输入框。
  const sendPickedElement = useCallback((pick: BrowserElementPick, note: string): void => {
    if (pick.action === "basket") {
      const description = formatPickedElementDescription(pick);
      addReviewAnnotation({
        kind: "browser-element",
        tabId: pick.tabId,
        source: pick.url,
        anchor: formatBrowserAnchor(pick.url, pick.element.path ?? description),
        ...(pick.element.path ? { selector: pick.element.path } : {}),
        elementDescription: description,
        ...(pick.element.text ? { excerpt: pick.element.text } : {}),
        note: note.trim() || "请检查并优化此元素"
      });
      return;
    }
    const block = composePickMessage(pick, note);
    const targetId = focusedPaneId ?? activeSessionId;
    if (!targetId) return;
    composerBridge.current.get(targetId)?.insertText(block);
  }, [activeSessionId, addReviewAnnotation, focusedPaneId]);
  // 设置页「新建 Skill / 用创建器优化」：关闭设置后直接把指定 Skill chip 与提示词写入焦点格输入框。
  const invokeSkillInComposer = useCallback((skillName: string, prompt?: string): void => {
    const targetId = focusedPaneId ?? activeSessionId;
    if (!targetId) return;
    composerBridge.current.get(targetId)?.selectSkill(skillName, prompt);
  }, [focusedPaneId, activeSessionId]);
  // 独立发送选区消息，不动现有草稿、附件和编辑态；utility 按实际忙闲处理。
  const sendPreviewSelection = useCallback(async (selection: PreviewSelection, feedback: string): Promise<void> => {
    const message = composePreviewSelectionMessage(selection, feedback);
    if (!message) throw new Error("请选择文本并填写修改意见");
    const targetId = focusedPaneId ?? activeSessionId;
    if (!targetId) throw new Error("请先创建或打开一个会话");
    await sendPreviewSelectionToSession(window.piDesktop, targetId, message);
  }, [focusedPaneId, activeSessionId]);
  // —— 作品（Gallery）：运行分流 / 继续开发 / 发布 ——
  //
  // 运行一律走内置浏览器 + 本地静态服务（单文件多文件、console/网络/相对资源
  // 全可用）；绝不用沙箱 iframe——它永不同时给 allow-scripts 与 allow-same-origin，
  // 窗口内的作品会静默丢 localStorage / 相对路径 fetch。
  //
  // **服务型作品的进程一律是主进程的后台进程**（2026-11-12 用户提出「服务不该占标签页，
  // 而我可能会关掉页面」后改的）：点「运行」不再开终端标签，而是让主进程 spawn 启动命令，
  // 就绪判定也在主进程里完成；进程活到用户在看板上点停止、或应用退出为止。两种服务形态的
  // 差别只在「就绪后要不要顺手开页面」（GalleryRunMode：page / background）。
  //
  // 标签页打开走 openPreviewTarget（定义在本块之后，且需要稳定身份给 memo 用），
  // 所以用 ref 间接引用：runGalleryApp 只在事件回调里运行，那时 ref 必已就位。
  const openPreviewTargetRef = useRef<(target: PreviewTarget, id?: string) => void>(() => {});
  // 连点运行不能跨越探活/开窗时序，避免重复打开或让旧关闭事件干扰新服务。
  const galleryRunsRef = useRef(new Set<string>());
  const [startingGalleryIds, setStartingGalleryIds] = useState<ReadonlySet<string>>(() => new Set());
  const setGalleryStarting = useCallback((appId: string, starting: boolean): void => {
    setStartingGalleryIds((current) => {
      if (starting === current.has(appId)) return current;
      const next = new Set(current);
      if (starting) next.add(appId);
      else next.delete(appId);
      return next;
    });
  }, []);

  /** 开浏览器标签并记一次运行（网页作品、服务型作品与看板的「打开页面」共用这条尾巴）。 */
  const openGalleryBrowserTab = useCallback(async (app: Pick<GalleryApp, "id" | "title">, url: string): Promise<void> => {
    // 每次「运行」都重开标签页：旧标签可能已被用户改过地址或处于错误页，
    // 重开才能保证「运行」= 进到作品的初始页。
    const existing = previewRef.current?.tabs.find((tab) => tab.target.type === "browser" && tab.target.galleryId === app.id);
    if (existing) void window.piDesktop.browserPreview({ type: "close", tabId: existing.id });
    const tabId = `gallery-tab-${crypto.randomUUID()}`;
    // 先把 tab-meta 写进主进程（initialUrl 由 BrowserPreview 消费一次），
    // 再开标签——避免标签挂载早于元信息到达而错过首次导航。
    await window.piDesktop.browserPreview({ type: "tab-meta", tabId, initialUrl: url, galleryId: app.id });
    openPreviewTargetRef.current({ type: "browser", id: tabId, title: app.title, galleryId: app.id }, tabId);
    // 记录一次运行（lastRunAt + 重排）只是成功路径的事：打不开页面就不算跑过。
    // 作品已被删除时这条命令会失败——那是无害的（没有卡片可刷新）。
    void window.piDesktop.send({ type: "gallery.run", id: app.id }).catch(() => undefined);
  }, []);

  /**
   * 把一个作品的启动命令交给主进程的后台进程管理器，并等它就绪。
   *
   * 服务型作品与「带本地服务的面板」共用同一条时序（2026-11-12 起两者都不再开终端标签）：
   * 主进程 spawn → 探活 → 返回记录或可读的失败原因。就绪预算、进程退出判定、日志尾部
   * 都在主进程那一侧（`gallery-service-runner.ts`），渲染端只管开场与收尾。
   */
  const startGalleryService = useCallback(async (
    app: GalleryApp,
    plan: { directory: string; command: string; url?: string; ownerPanelId?: string }
  ): Promise<{ ok: true; service?: GalleryServiceRecord; external: boolean; reused: boolean; panelRunToken?: number } | { ok: false; message: string }> => {
    const request = {
      appId: app.id,
      title: app.title,
      command: plan.command,
      cwd: plan.directory,
      appDir: isManagedGalleryApp(app) ? app.workspace : plan.directory,
      ...(plan.url ? { url: plan.url } : {}),
      ...(plan.ownerPanelId ? { ownerPanelId: plan.ownerPanelId } : {})
    };
    const result = await window.piDesktop.galleryServiceStart(request);
    if (!result.ok) return { ok: false, message: result.message };
    return { ok: true, external: result.external, reused: result.reused, ...(result.record ? { service: result.record } : {}), ...(result.panelRunToken !== undefined ? { panelRunToken: result.panelRunToken } : {}) };
  }, []);

  // —— 面板作品默认启动方式（window 形态缺省停靠右侧；pet/drawer 保持浮窗）——
  const panelLaunchModeRef = useRef<"dock" | "window">("dock");
  const [workspacePins, setWorkspacePins] = useState<Record<string, string[]>>({});
  const workspacePinsRef = useRef<Record<string, string[]>>({});
  workspacePinsRef.current = workspacePins;
  const dockablePanelApps = useMemo(
    () => galleryApps.filter((app) => app.kind === "panel" && panelMode(app.panel) === "window"),
    [galleryApps]
  );
  const pinnedPanelAppIdSet = useMemo(() => {
    if (!activeWorkspace) return new Set<string>();
    const ids = workspacePins[workspaceKey(activeWorkspace)] ?? [];
    return new Set(ids);
  }, [activeWorkspace, workspacePins]);
  const activeWorkspacePinnedApps = useMemo(() => {
    if (!activeWorkspace) return [] as GalleryApp[];
    const ids = workspacePins[workspaceKey(activeWorkspace)] ?? [];
    const byId = new Map(dockablePanelApps.map((app) => [app.id, app]));
    return ids.map((id) => byId.get(id)).filter((app): app is GalleryApp => Boolean(app));
  }, [activeWorkspace, dockablePanelApps, workspacePins]);
  const openGalleryPanel = useCallback(async (
    app: GalleryApp,
    absolutePath: string,
    options: GalleryPanelOptions,
    runToken?: number
  ): Promise<boolean> => {
    // 窗口型面板（mode="window"）默认停靠右侧预览栏；pet / drawer 或显式独立窗口走浮窗。
    const shouldDock = panelMode(options) === "window" && panelLaunchModeRef.current === "dock";
    try {
      const result = shouldDock
        ? await window.piDesktop.galleryDockPanel({
            id: app.id,
            title: app.title,
            workspace: app.workspace,
            filePath: absolutePath,
            reload: true,
            ...(runToken !== undefined ? { runToken } : {})
          })
        : await window.piDesktop.galleryOpenPanel({
            id: app.id,
            title: app.title,
            workspace: app.workspace,
            filePath: absolutePath,
            panel: options,
            reload: true,
            ...(runToken !== undefined ? { runToken } : {})
          });
      if (!result.ok) {
        if (result.stale) {
          setGalleryToast(`「${app.title}」这一轮运行已作废（面板已关闭或又开了一轮），需要重开请再点一次运行。`);
          return false;
        }
        setGalleryToast(undefined);
        setMessageActionError(result.message ?? `打不开「${app.title}」的面板窗口`);
        return false;
      }
      if (shouldDock) {
        openPreviewTargetRef.current({
          type: "panel-app",
          appId: app.id,
          title: app.title,
          workspace: app.workspace,
          entry: app.entry
        }, `panel-app:${app.id}`);
      }
      // 与网页作品同一条尾巴：面板真的开出来了才记一次运行。
      void window.piDesktop.send({ type: "gallery.run", id: app.id }).catch(() => undefined);
      return true;
    } catch (error) {
      setGalleryToast(undefined);
      setMessageActionError(`打不开「${app.title}」的面板窗口：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }, []);

  // —— 作品墙「运行中的服务」看板的动作 ——
  // 看板是这些后台进程唯一的可见入口：打开页面 / 停止 / 重启都从这里走。
  // 进程的增删本身由主进程推 gallery.services 全量刷新，这里不维护本地镜像。
  const openGalleryServicePage = useCallback((service: GalleryServiceRecord): void => {
    if (!service.url) return;
    const app = galleryApps.find((item) => item.id === service.appId);
    void openGalleryBrowserTab(app ?? { id: service.appId, title: service.title }, service.url);
  }, [galleryApps, openGalleryBrowserTab]);

  const stopGalleryService = useCallback(async (service: GalleryServiceRecord): Promise<void> => {
    try {
      if (!(await window.piDesktop.galleryServiceStop(service.id))) {
        setMessageActionError(`「${service.title}」的服务已不存在或无法停止，请刷新作品墙后重试。`);
      }
    } catch (error) {
      setMessageActionError(`停止「${service.title}」失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, []);

  const stopAllGalleryServices = useCallback(async (): Promise<void> => {
    const live = galleryServices.filter(galleryServiceLive);
    if (live.length === 0) return;
    await Promise.all(live.map((service) => window.piDesktop.galleryServiceStop(service.id).catch(() => false)));
  }, [galleryServices]);

  const restartGalleryService = useCallback(async (service: GalleryServiceRecord): Promise<void> => {
    try {
      const result = await window.piDesktop.galleryServiceRestart(service.id);
      if (!result.ok) setMessageActionError(result.message);
    } catch (error) {
      setMessageActionError(`重启「${service.title}」失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, []);

  /**
   * 运行失败的统一收尾：先撤掉「正在启动…」横幅，再报错。
   *
   * 两个都要管：横幅是常驻的（不会自己消失），不撤掉就会和错误提示同时挂在屏幕上，
   * 用户看到的是「正在启动」+「启动失败」两句互相矛盾的话。
   */
  const galleryRunFailed = useCallback((message: string): void => {
    setGalleryToast(undefined);
    setMessageActionError(message);
  }, []);

  const runGalleryApp = useCallback(async (app: GalleryApp): Promise<void> => {
    if (galleryRunsRef.current.has(app.id)) {
      setGalleryToast(`「${app.title}」正在启动或打开，请稍候。`);
      return;
    }
    galleryRunsRef.current.add(app.id);
    setGalleryStarting(app.id, true);
    try {
      // 带命令的服务一律交主进程协调复用与外部探活；渲染端抢先探活会绕过停止闸门。
      const reachable = app.url && !app.command ? (await window.piDesktop.galleryAwaitService({ url: app.url })).ok : false;
      const plan = galleryRunPlan(app, reachable);
      if (plan.action === "open-panel") {
        if (await openGalleryPanel(app, plan.absolutePath, plan.options)) {
          setGalleryToast(`「${app.title}」面板已打开或重新加载当前页面；没有配置平台托管的本地服务。`);
        }
        return;
      }
      if (plan.action === "open-file") {
        await openGalleryBrowserTab(app, await window.piDesktop.galleryFileUrl(plan.absolutePath, app.workspace));
        return;
      }
      if (plan.action === "start-panel-service") {
        // 面板 + 本地服务（如 Git 管理器）：面板页没有 preload 也跑不了外部命令，
        // 数据只能由本地服务提供。先把服务起在后台、就绪再开窗——窗口打开时数据源
        // 已经就绪（服务已可达时根本走不到这一支）。
        //
        // 先给一句「正在启动…」：就绪预算最多 30 秒，不发任何反馈的话，这段时间里
        // 界面看上去就是「点了没反应」。
        setGalleryToast(`「${app.title}」正在后台启动本地服务…（最多等 ${GALLERY_SERVICE_WAIT_SECONDS} 秒，就绪后自动打开面板）`);
        const started = await startGalleryService(app, {
          directory: plan.directory,
          command: plan.command,
          url: plan.url,
          ownerPanelId: app.id
        });
        if (!started.ok) {
          galleryRunFailed(started.message);
          return;
        }
        if (await openGalleryPanel(app, plan.absolutePath, plan.options, started.panelRunToken)) {
          const ownership = started.external
            ? "地址已可达，复用外部服务；平台不会在关窗时停止它。"
            : "服务已由平台托管，关闭面板后会异步停止。";
          setGalleryToast(`「${app.title}」面板已打开或重新加载当前页面。${ownership}`);
        }
        return;
      }
      if (plan.action === "open-browser") {
        await openGalleryBrowserTab(app, plan.url);
        setGalleryToast(`「${app.title}」地址已可达，复用外部服务；平台不会停止它。`);
        return;
      }
      if (plan.action === "service-up") {
        // 没有命令且地址已可达：这是外部服务，不出现在平台进程看板，也不会被平台停止。
        void window.piDesktop.send({ type: "gallery.run", id: app.id }).catch(() => undefined);
        setGalleryToast(`「${app.title}」的地址已可达${plan.url ? `（${plan.url}）` : ""}，复用外部服务；平台不会停止它。`);
        return;
      }
      if (plan.action === "start-service") {
        // 运行 = 让主进程在后台起进程：不占标签页，关掉页面也不会停。
        // 同 start-panel-service：就绪最长 30 秒，先给一句反馈再等。
        setGalleryToast(plan.openPage
          ? `「${app.title}」正在后台启动服务…（最多等 ${GALLERY_SERVICE_WAIT_SECONDS} 秒，就绪后自动打开页面）`
          : `「${app.title}」正在后台启动服务…（最多等 ${GALLERY_SERVICE_WAIT_SECONDS} 秒）`);
        const started = await startGalleryService(app, {
          directory: plan.directory,
          command: plan.command,
          ...(plan.url ? { url: plan.url } : {})
        });
        if (!started.ok) {
          galleryRunFailed(started.message);
          return;
        }
        if (plan.openPage && app.url) {
          // 打开页面会顺手记一次运行（lastRunAt + 重排）。
          await openGalleryBrowserTab(app, app.url);
          if (started.external) setGalleryToast(`「${app.title}」地址已可达，复用外部服务；平台不会停止它。`);
          else setGalleryToast(undefined); // 页面已经开出来了，那句「正在启动…」不能留着
          return;
        }
        // 没有页面可开（纯后台服务 / 没登记地址）：区分平台托管与外部服务。
        void window.piDesktop.send({ type: "gallery.run", id: app.id }).catch(() => undefined);
        setGalleryToast(started.external
          ? `「${app.title}」地址已可达，复用外部服务；平台不会停止它。`
          : `「${app.title}」的服务已由平台托管：可在作品墙「运行中的服务」查看日志、停止或重启。`);
        return;
      }
      if (plan.action === "manual") {
        galleryRunFailed(plan.message ?? (app.url
          ? `「${app.title}」的服务没在运行（${app.url} 连不上），作品里也没登记启动命令：点「继续开发」让 AI 补上，或自己起好服务再点运行。`
          : "该作品是服务型，但还没登记启动命令或服务地址；先在作品上点「继续开发」让 AI 补全。"));
        return;
      }
    } catch (error) {
      galleryRunFailed(error instanceof Error ? error.message : "运行作品失败");
    } finally {
      galleryRunsRef.current.delete(app.id);
      setGalleryStarting(app.id, false);
    }
  }, [openGalleryBrowserTab, startGalleryService, openGalleryPanel, galleryRunFailed, setGalleryStarting]);

  /**
   * 「继续开发」：把作品上下文写进 composer。
   *
   * 与作品同工作区 → 直接写当前会话：用户本来就在那棵目录树里，不必换话题。
   * 跨工作区 → 在作品所在工作区**新建一个干净话题**再注入（2026-10-28 与用户
   * 对齐）：作品清单全局跨工作区，而会话只看得到自己的 workspace，直接在当前
   * 会话注入既拿不到那棵目录树、写入也会落到别的工作区。工作区失效（目录被删/
   * 改名）时明确报出完整路径，绝不静默降级成一次注定失败的注入。
   */
  const developGalleryApp = useCallback((app: GalleryApp): void => {
    const galleryContext = buildGalleryDevContext(app);
    const text = galleryContext.contextBlock;
    const targetId = focusedPaneId ?? activeSessionId;
    const sameWorkspace = Boolean(activeWorkspace) && workspaceKey(activeWorkspace!) === workspaceKey(app.workspace);
    const previous = pendingGalleryInjectRef.current;
    previous?.controller.abort();
    if (previous?.replace && pendingPaneReplaceRef.current === previous.replace) pendingPaneReplaceRef.current = undefined;
    const id = crypto.randomUUID();
    const controller = new AbortController();
    pendingGalleryInjectRef.current = { id, controller };
    void (async () => {
      let replace: string | undefined;
      try {
        let sessionId = sameWorkspace ? targetId : undefined;
        const needsNewSession = !sessionId;
        if (needsNewSession) {
          if (!(await window.piDesktop.workspaceDirectoryExists(app.workspace))) {
            throw new Error(`登记的工作区已失效：${app.workspace}\n目录不存在或已被移动。把它移回原位，或在该工作区重新登记这个作品。`);
          }
          if (controller.signal.aborted) return;
          if (splitTree) {
            replace = focusedPaneId ?? activeSessionId;
            if (replace) {
              pendingPaneReplaceRef.current = replace;
              if (pendingGalleryInjectRef.current?.id === id) pendingGalleryInjectRef.current.replace = replace;
            }
          }
          sessionId = await requestGallerySession({
            workspace: app.workspace,
            agentId: pickTopicAgentId(settings, activeAgentId),
            requestId: id,
            signal: controller.signal,
            timeoutMs: GALLERY_DEV_INJECT_TIMEOUT_MS,
            send: (command) => window.piDesktop.send(command),
            subscribe: (listener) => window.piDesktop.onRuntimeMessage(listener)
          });
        }
        if (!sessionId || controller.signal.aborted) return;
        await insertGalleryDevelopmentText({
          sessionId,
          text,
          galleryContext,
          signal: controller.signal,
          timeoutMs: GALLERY_DEV_INJECT_TIMEOUT_MS,
          retryMs: GALLERY_DEV_INJECT_RETRY_MS,
          getComposer: (target) => composerBridge.current.get(target),
          // 新会话必须确实激活在作品工作区；用户切走时不能把文字写到别处。
          ...(needsNewSession ? { isReady: (target: string) => {
            const snapshot = useDesktopStore.getState().snapshot;
            return snapshot.sessionId === target && Boolean(snapshot.workspace) && workspaceKey(snapshot.workspace!) === workspaceKey(app.workspace);
          } } : {})
        });
        if (needsNewSession) setGalleryDevToast(`已在「${workspaceLabel(app.workspace)}」新建话题，接着改「${app.title}」`);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (replace && pendingPaneReplaceRef.current === replace) pendingPaneReplaceRef.current = undefined;
        setMessageActionError(`「${app.title}」继续开发失败：${error instanceof Error ? error.message : String(error)}（作品工作区：${app.workspace}）`);
      } finally {
        if (pendingGalleryInjectRef.current?.id === id) {
          if (replace && pendingPaneReplaceRef.current === replace) pendingPaneReplaceRef.current = undefined;
          pendingGalleryInjectRef.current = undefined;
        }
      }
    })();
  }, [focusedPaneId, activeSessionId, activeWorkspace, splitTree, settings, activeAgentId]);

  /**
   * 从「分享/发布到作品市场」弹窗一键把本机路径便携化问题交给 AI 自动修复并直接提交：
   * 同工作区直接派发给当前会话，跨工作区则在作品工作区新建干净话题后自动提交，用户无需复制粘贴。
   */
  const fixGalleryPortabilityWithAi = useCallback((app: GalleryApp, prompt: string): void => {
    setGalleryShareApp(undefined);
    setGalleryWallOpen(false);
    const targetId = focusedPaneId ?? activeSessionId;
    const sameWorkspace = Boolean(activeWorkspace) && workspaceKey(activeWorkspace!) === workspaceKey(app.workspace);
    void (async () => {
      try {
        let sessionId = sameWorkspace ? targetId : undefined;
        if (!sessionId) {
          if (!(await window.piDesktop.workspaceDirectoryExists(app.workspace))) {
            throw new Error(`登记的工作区已失效：${app.workspace}\n目录不存在或已被移动。`);
          }
          const controller = new AbortController();
          sessionId = await requestGallerySession({
            workspace: app.workspace,
            agentId: pickTopicAgentId(settings, activeAgentId),
            requestId: crypto.randomUUID(),
            signal: controller.signal,
            timeoutMs: GALLERY_DEV_INJECT_TIMEOUT_MS,
            send: (command) => window.piDesktop.send(command),
            subscribe: (listener) => window.piDesktop.onRuntimeMessage(listener)
          });
        }
        if (!sessionId) throw new Error("没有可用的目标会话");
        await sendPreviewSelectionToSession(window.piDesktop, sessionId, prompt);
        setGalleryToast(`已将「${app.title}」的便携路径问题交给 AI 自动修复，完成后重新上架即可。`);
      } catch (error) {
        setMessageActionError(`派发 AI 修复失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }, [focusedPaneId, activeSessionId, activeWorkspace, settings, activeAgentId]);

  const runGalleryAppFloating = useCallback(async (app: GalleryApp): Promise<void> => {
    panelLaunchModeRef.current = "window";
    try {
      await runGalleryApp(app);
    } finally {
      panelLaunchModeRef.current = "dock";
    }
  }, [runGalleryApp]);

  const dockWorkspacePinnedApps = useCallback((apps: GalleryApp[]): void => {
    const existingIds = new Set(
      (previewRef.current?.tabs ?? [])
        .filter((tab): tab is PreviewTab & { target: { type: "panel-app"; appId: string; title: string; workspace: string; entry: string } } => tab.target.type === "panel-app")
        .map((tab) => tab.target.appId)
    );
    for (const app of apps) {
      if (existingIds.has(app.id)) continue;
      void runGalleryApp(app);
    }
  }, [runGalleryApp]);

  const togglePinPanelApp = useCallback((appId: string): void => {
    if (!activeWorkspace) return;
    const key = workspaceKey(activeWorkspace);
    const currentPinned = (workspacePinsRef.current[key] ?? []).includes(appId);
    const targetApp = galleryApps.find((item) => item.id === appId);
    void window.piDesktop.galleryWorkspacePinsSet({
      workspace: activeWorkspace,
      appId,
      pinned: !currentPinned
    }).then((next) => {
      setWorkspacePins(next);
      setGalleryToast(
        !currentPinned
          ? `已将「${targetApp?.title ?? appId}」钉选到当前工作区，切回时自动带出`
          : `已取消「${targetApp?.title ?? appId}」在当前工作区的钉选`
      );
    }).catch((error: unknown) => {
      setMessageActionError(`更新项目钉选失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, [activeWorkspace, galleryApps]);

  const reloadPanelApp = useCallback((appId: string): void => {
    void window.piDesktop.galleryDockReload(appId);
    const title = galleryApps.find((item) => item.id === appId)?.title ?? appId;
    setGalleryToast(`已重新加载「${title}」（localStorage 与本地桥接服务保持运行）`);
  }, [galleryApps]);

  const undockPanelApp = useCallback((appId: string): void => {
    const app = galleryApps.find((item) => item.id === appId);
    if (!app) return;
    // 只从右侧预览标签摘除，不调 galleryDockClose：由主进程 galleryUndockPanel 无损保留挂载与桥接服务。
    setPreview((current) => {
      if (!current) return undefined;
      const tabId = `panel-app:${appId}`;
      const remaining = current.tabs.filter((tab) => tab.id !== tabId);
      if (remaining.length === 0) return undefined;
      return {
        tabs: remaining,
        activeTabId: nextActivePreviewTabId(current.tabs, remaining.map((tab) => tab.id), current.activeTabId) ?? remaining[0]!.id
      };
    });
    void window.piDesktop.galleryUndockPanel({
      id: app.id,
      title: app.title,
      workspace: app.workspace,
      filePath: galleryAbsolutePath(app.workspace, app.entry),
      panel: app.panel
    }).then((res) => {
      if (!res.ok) setMessageActionError(res.message ?? `弹出「${app.title}」失败`);
      else setGalleryToast(`「${app.title}」已弹出独立窗口（存储与本地服务无损共享）`);
    }).catch((error: unknown) => {
      setMessageActionError(`弹出「${app.title}」失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, [galleryApps]);

  const createMicroAppForWorkspace = useCallback((): void => {
    const targetId = focusedPaneId ?? activeSessionId;
    if (!targetId) {
      setMessageActionError("请先创建或打开一个会话");
      return;
    }
    const api = composerBridge.current.get(targetId);
    if (!api) {
      setMessageActionError("当前会话输入框尚未就绪");
      return;
    }
    api.selectSkill("gallery-app-builder", "请为当前项目设计并开发一个可停靠在右侧预览栏的项目专属微应用（建议先了解本项目结构后和我确认需求）：");
  }, [focusedPaneId, activeSessionId]);

  useEffect(() => {
    void window.piDesktop.galleryWorkspacePinsGet()
      .then((pins) => setWorkspacePins(pins))
      .catch(() => undefined);
  }, []);

  const prevWorkspaceRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = prevWorkspaceRef.current;
    prevWorkspaceRef.current = activeWorkspace;
    if (!activeWorkspace || prev === activeWorkspace) return;
    if (!previewOpened) return;
    const prevKey = prev ? workspaceKey(prev) : undefined;
    const prevPins = new Set(prevKey ? (workspacePinsRef.current[prevKey] ?? []) : []);
    const nextPins = new Set(workspacePinsRef.current[workspaceKey(activeWorkspace)] ?? []);
    const closingIds: string[] = [];
    for (const tab of previewRef.current?.tabs ?? []) {
      if (tab.target.type === "panel-app" && prevPins.has(tab.target.appId) && !nextPins.has(tab.target.appId)) {
        closingIds.push(tab.id);
        void window.piDesktop.galleryDockClose(tab.target.appId);
      }
    }
    if (closingIds.length > 0) {
      const closingSet = new Set(closingIds);
      setPreview((current) => {
        if (!current) return undefined;
        const remaining = current.tabs.filter((tab) => !closingSet.has(tab.id));
        if (remaining.length === 0) return undefined;
        return {
          tabs: remaining,
          activeTabId: nextActivePreviewTabId(current.tabs, remaining.map((tab) => tab.id), current.activeTabId) ?? remaining[0]!.id
        };
      });
    }
    if (activeWorkspacePinnedApps.length > 0) {
      dockWorkspacePinnedApps(activeWorkspacePinnedApps);
    }
  }, [activeWorkspace, previewOpened, activeWorkspacePinnedApps, dockWorkspacePinnedApps]);

  // —— 面板作品向主会话派发内容（session.send / composer.insert 能力）——
  const dispatchFromPanelRef = useRef<(payload: { appId: string; title: string; workspace: string; request: import("../../shared/panel").PanelSessionDispatchRequest }) => void>(() => {});
  dispatchFromPanelRef.current = ({ appId, title, workspace: panelWorkspace, request }) => {
    void (async () => {
      try {
        let sessionId = focusedPaneId ?? activeSessionId;
        const needNew = request.newSession === true || !sessionId;
        if (needNew) {
          const targetWorkspace = panelWorkspace || activeWorkspace;
          if (!targetWorkspace) throw new Error("请先打开一个工作区");
          if (!(await window.piDesktop.workspaceDirectoryExists(targetWorkspace))) {
            throw new Error(`工作区目录不存在：${targetWorkspace}`);
          }
          const controller = new AbortController();
          sessionId = await requestGallerySession({
            workspace: targetWorkspace,
            agentId: pickTopicAgentId(settings, activeAgentId),
            requestId: crypto.randomUUID(),
            signal: controller.signal,
            timeoutMs: GALLERY_DEV_INJECT_TIMEOUT_MS,
            send: (command) => window.piDesktop.send(command),
            subscribe: (listener) => window.piDesktop.onRuntimeMessage(listener)
          });
        }
        if (!sessionId) throw new Error("没有可用的目标会话");
        if (request.mode === "send") {
          const sendText = request.capsule
            ? composePanelContextSubmission([{
                id: `pcap-${Date.now()}`,
                appId,
                appTitle: request.capsule.source || title,
                title: request.capsule.title,
                ...(request.capsule.badge ? { badge: request.capsule.badge } : {}),
                ...(request.capsule.summary ? { summary: request.capsule.summary } : {}),
                ...(request.capsule.workspace || panelWorkspace ? { workspace: request.capsule.workspace || panelWorkspace } : {}),
                text: request.text
              }])
            : request.text;
          await sendPreviewSelectionToSession(window.piDesktop, sessionId, sendText);
          setGalleryToast(`已收到面板「${title}」派发的任务并提交到会话`);
        } else {
          const firstLine = request.text.split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? "";
          const fallbackTitle = firstLine.slice(0, 28) || `${title} 上下文`;
          const controller = new AbortController();
          await insertGalleryDevelopmentText({
            sessionId,
            text: request.text,
            panelCapsule: {
              appId,
              appTitle: request.capsule?.source || title,
              title: request.capsule?.title || fallbackTitle,
              ...(request.capsule?.badge ? { badge: request.capsule.badge } : {}),
              ...(request.capsule?.summary ? { summary: request.capsule.summary } : {}),
              ...(request.capsule?.workspace || panelWorkspace ? { workspace: request.capsule?.workspace || panelWorkspace } : {}),
              text: request.text
            },
            signal: controller.signal,
            timeoutMs: GALLERY_DEV_INJECT_TIMEOUT_MS,
            retryMs: GALLERY_DEV_INJECT_RETRY_MS,
            getComposer: (target) => composerBridge.current.get(target)
          });
          setGalleryToast(`微应用「${title}」已挂载上下文胶囊到输入框`);
        }
      } catch (error) {
        setMessageActionError(`接收面板「${title}」内容失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  };
  useEffect(() => window.piDesktop.onRuntimeMessage((message) => {
    if (message.type === "panel.session.dispatch") dispatchFromPanelRef.current(message);
  }), []);

  /** 「打开所在文件夹」：文件作品选中入口文件、目录作品进入目录（与文件树右键同语义）。 */
  const revealGalleryApp = useCallback(async (app: GalleryApp): Promise<void> => {
    try {
      if (!(await window.piDesktop.workspaceDirectoryExists(app.workspace))) {
        setMessageActionError(`「${app.title}」登记的工作区已失效：${app.workspace}\n目录不存在或已被移动。`);
        return;
      }
      await window.piDesktop.revealInExplorer(app.workspace, app.entry === "." ? undefined : app.entry);
    } catch (error) {
      setMessageActionError(`打不开「${app.title}」所在文件夹：${error instanceof Error ? error.message : String(error)}（${app.workspace}）`);
    }
  }, []);
  const publishGalleryDraft = useCallback(async (draft: GalleryDraft): Promise<void> => {
    await window.piDesktop.send({ type: "gallery.publish", draft });
  }, []);
  const updateGalleryApp = useCallback(async (app: GalleryApp, patch: Partial<GalleryApp>, cover?: string): Promise<void> => {
    await window.piDesktop.send({ type: "gallery.update", id: app.id, patch, ...(cover ? { cover } : {}) }).catch((error) => {
      setMessageActionError(error instanceof Error ? error.message : "更新作品失败");
    });
  }, []);
  const togglePinGalleryApp = useCallback((app: GalleryApp): void => {
    if (app.order !== undefined) {
      void updateGalleryApp(app, { order: undefined });
      return;
    }
    const pinnedOrders = galleryApps.map((item) => item.order).filter((value): value is number => value !== undefined);
    const nextOrder = pinnedOrders.length > 0 ? Math.min(...pinnedOrders) - 1 : 0;
    void updateGalleryApp(app, { order: nextOrder });
  }, [galleryApps, updateGalleryApp]);
  const removeGalleryAppConfirmed = useCallback(async (app: GalleryApp, options: { stopServices: boolean }): Promise<void> => {
    if (options.stopServices) {
      const live = galleryServices.filter((service) => service.appId === app.id && galleryServiceLive(service));
      await Promise.all(live.map((service) => window.piDesktop.galleryServiceStop(service.id).catch(() => false)));
    }
    await window.piDesktop.send({ type: "gallery.remove", id: app.id }).catch((error) => {
      setMessageActionError(error instanceof Error ? error.message : "移除作品失败");
    });
  }, [galleryServices]);
  /** 「登记新作品」对话框的开合（顶栏下拉 / 作品墙 / 空态三处入口共用）。 */
  const [galleryDraftOpen, setGalleryDraftOpen] = useState(false);
  /** 登记对话框的预填（文件树/预览面板发起时带上入口路径、名称与所属工作区）。 */
  const [galleryDraftInitial, setGalleryDraftInitial] = useState<{ path?: string; title?: string; kind?: GalleryKind; workspace?: string } | undefined>(undefined);
  const openGalleryDraft = useCallback((initial?: { path?: string; title?: string; kind?: GalleryKind; workspace?: string }): void => {
    setGalleryDraftInitial(initial);
    setGalleryDraftOpen(true);
  }, []);
  /** 作品墙弹窗：有会话历史时空态不再出现，作品墙必须另外可达（顶栏下拉「打开作品墙」）。 */
  const [galleryWallOpen, setGalleryWallOpen] = useState(false);
  /** 「作品数据…」对话框的目标作品（面板数据在 Chromium profile 内，只能从作品墙看/清）。 */
  const [galleryDataApp, setGalleryDataApp] = useState<GalleryApp>();
  /** 「编辑作品」对话框的目标作品（走 gallery.update，支持跨工作区编辑）。 */
  const [galleryEditingApp, setGalleryEditingApp] = useState<GalleryApp>();
  /** 「移除作品」二次确认目标（防误点垃圾桶清空面板数据）。 */
  const [galleryRemovingApp, setGalleryRemovingApp] = useState<GalleryApp>();
  /** 「分享作品」导出 `.catapp` 对话框的目标作品。 */
  const [galleryShareApp, setGalleryShareApp] = useState<GalleryApp>();
  /** 「导入作品」安全确认对话框目标（支持本地 .catapp 与作品市场下载包）。 */
  const [galleryImportTarget, setGalleryImportTarget] = useState<{
    packagePath?: string;
    initialInspect?: import("../../shared/protocol").GalleryImportInspectResult;
    source: "imported" | "market";
    marketBaseUrl?: string;
  }>();
  const importGalleryPackage = useCallback(async (packagePath?: string): Promise<void> => {
    if (packagePath) {
      setGalleryImportTarget({ packagePath, source: "imported" });
      return;
    }
    const picker = window.piDesktop.galleryChooseImportPackage;
    if (!picker) {
      setMessageActionError("当前环境不支持导入 .catapp 作品包");
      return;
    }
    try {
      const chosen = await picker();
      if (chosen.canceled || !chosen.filePath) return;
      setGalleryImportTarget({ packagePath: chosen.filePath, source: "imported" });
    } catch (error) {
      setMessageActionError(error instanceof Error ? error.message : "选择作品包失败");
    }
  }, []);
  const forkGalleryApp = useCallback(async (app: GalleryApp): Promise<void> => {
    const picker = window.piDesktop.galleryChooseForkDirectory;
    if (!picker) {
      setMessageActionError("当前环境不支持派生作品");
      return;
    }
    try {
      const chosen = await picker();
      if (chosen.canceled || !chosen.dirPath) return;
      await window.piDesktop.send({
        type: "gallery.fork",
        requestId: `gallery-fork-${Date.now()}`,
        appId: app.id,
        targetParentDir: chosen.dirPath
      });
    } catch (error) {
      setMessageActionError(error instanceof Error ? error.message : "派生作品失败");
    }
  }, []);
  const openMarketPreparedInstall = useCallback((inspect: import("../../shared/protocol").GalleryImportInspectResult, marketBaseUrl: string): void => {
    setGalleryImportTarget({ initialInspect: inspect, source: "market", marketBaseUrl });
  }, []);
  /** 空态作品墙（landing）：与弹窗共用同一份渲染，只是容器不同。 */
  const developPanelApp = useCallback((appId: string): void => {
    const app = galleryApps.find((item) => item.id === appId);
    if (app) developGalleryApp(app);
  }, [galleryApps, developGalleryApp]);

  const renderGalleryLanding = useCallback((): ReactNode => (
    <GalleryWall
      apps={galleryApps}
      workspace={activeWorkspace}
      services={galleryServices}
      startingAppIds={startingGalleryIds}
      pinnedAppIds={pinnedPanelAppIdSet}
      onRun={(app) => void runGalleryApp(app)}
      onRunFloating={(app) => void runGalleryAppFloating(app)}
      onDevelop={developGalleryApp}
      onPublish={openGalleryDraft}
      onRemove={setGalleryRemovingApp}
      onReveal={(app) => void revealGalleryApp(app)}
      onData={setGalleryDataApp}
      onEdit={setGalleryEditingApp}
      onTogglePin={togglePinGalleryApp}
      onShare={setGalleryShareApp}
      onImportPackage={(path) => void importGalleryPackage(path)}
      onFork={(app) => void forkGalleryApp(app)}
      onMarketPreparedInstall={openMarketPreparedInstall}
      onOpenServicePage={openGalleryServicePage}
      onStopService={(service) => void stopGalleryService(service)}
      onRestartService={(service) => void restartGalleryService(service)}
      onStopAllServices={() => void stopAllGalleryServices()}
    />
  ), [galleryApps, galleryServices, startingGalleryIds, pinnedPanelAppIdSet, activeWorkspace, runGalleryApp, runGalleryAppFloating, developGalleryApp, revealGalleryApp, openGalleryDraft, togglePinGalleryApp, importGalleryPackage, forkGalleryApp, openMarketPreparedInstall, openGalleryServicePage, stopGalleryService, restartGalleryService, stopAllGalleryServices]);
  /**
   * 空态首页是否注入作品墙（通用设置 →「界面」的开关，缺省展示）。
   *
   * 为什么在 App 层判：作品的清单与运行/发布动作都在这里，「空态渲染什么」
   * 也一直由 App 注入（ConversationPane 只负责「没有注入就退回默认空态」）。
   * 关掉只影响空白首页那面墙——顶栏下拉的「打开作品墙」入口照旧。
   */
  const landingGallery = showGalleryWallLanding(settings.appearance) ? renderGalleryLanding : undefined;
  // 文件树「添加到聊天」：附件注入焦点格附件条，随下一条消息一起发给模型。
  // 侧栏文件树能浏览**任意工作区**，所以这里不比较归属——统一交给该格的附件导入管线：
  // 来源工作区与本格相同就直接引用相对路径，不同则由主进程复制进本格的
  // `.pidesktop/attachments/`（体积/存在性校验也在主进程一次做完）。
  const addFileToChat = useCallback(async (relativePath: string, workspace: string): Promise<void> => {
    const targetId = focusedPaneId ?? activeSessionId;
    if (!targetId) { setMessageActionError("请先创建或打开一个会话"); return; }
    const api = composerBridge.current.get(targetId);
    if (!api) { setMessageActionError("请先创建或打开一个会话"); return; }
    api.addWorkspaceFiles([{ workspace, relativePath }]);
  }, [focusedPaneId, activeSessionId]);
  // 浏览器标签页状态回流：用页面标题/加载态更新预览标签的元数据。
  const handleBrowserStateChange = useCallback((tabId: string, state: import("../../shared/protocol").BrowserPreviewState): void => {
    setPreview((current) => current ? {
      ...current,
      tabs: current.tabs.map((tab) => tab.id === tabId && tab.target.type === "browser" && (tab.target.title !== state.title || tab.target.loading !== state.loading)
        ? { ...tab, target: { ...tab.target, title: state.title || tab.target.title, loading: state.loading } }
        : tab)
    } : current);
  }, []);
  const visibleAgents = useMemo(() => settings.agents.filter((agent) => !agent.archived && `${agent.name} ${agent.description}`.toLowerCase().includes(sidebarQuery.trim().toLowerCase())), [settings.agents, sidebarQuery]);
  const agentNames = useMemo<Record<string, string>>(() => Object.fromEntries(settings.agents.map((agent) => [agent.id, agent.archived ? `${agent.name}（已归档）` : agent.name])), [settings.agents]);
  // 总控切回工程模式的瞬间，主进程先推送 personal.settings(enabled=false)，utility 随后才切走
  // personal-home 主线；在此交接窗口内屏蔽总控会话的 workspace，防止 personal-home 闪进侧栏或顶栏。
  const activeSessionIsPersonal = useMemo(() => {
    if (activeSessionSummary && isPersonalSessionSummary(activeSessionSummary, personalSettings?.mainSessionPath)) return true;
    if (activeAgentId?.toLowerCase() === PERSONAL_BUILTIN_AGENT_ID) return true;
    if (personalSettings?.mainSessionPath && activeSessionFile) {
      return activeSessionFile.trim().replace(/\\/gu, "/").toLowerCase()
        === personalSettings.mainSessionPath.trim().replace(/\\/gu, "/").toLowerCase();
    }
    return false;
  }, [activeSessionSummary, activeAgentId, activeSessionFile, personalSettings?.mainSessionPath]);
  const workbenchActiveWorkspace = activeSessionIsPersonal ? undefined : activeWorkspace;
  const workbenchSessions = useMemo(
    () => sessionSummaries.filter((session) => !isPersonalSessionSummary(session, personalSettings?.mainSessionPath)),
    [sessionSummaries, personalSettings?.mainSessionPath]
  );
  // tab 计数与顶栏菜单都必须基于**全量**工作区，不能被 sidebarQuery / 归档视图过滤后的
  // sessionGroups 影响；空工作区来自 recents，当前工作区再做一次兜底。
  const workspacePaths = useMemo(() => {
    const paths = new Map<string, string>();
    const groupHomes = new Set<string>();
    for (const group of workspaceGroups) {
      if (group.homeWorkspace) groupHomes.add(normalizeWorkspaceGroupPathKey(group.homeWorkspace));
    }
    const add = (path: string | undefined): void => {
      const trimmed = path?.trim();
      if (!trimmed) return;
      if (groupHomes.has(normalizeWorkspaceGroupPathKey(trimmed))) return;
      paths.set(workspaceKey(trimmed), trimmed);
    };
    for (const group of workspaceGroups) {
      for (const member of group.workspaces) add(member);
    }
    for (const recent of recentWorkspaces) add(recent.path);
    // 隐藏的自动化运行会话不应把只跑过自动化的工作区顶进计数/分组；
    // 用户打开开关后它们照常参与。
    for (const session of sessionSummaries) {
      if (!showAutomationSessions && isAutomationSessionSummary(session)) continue;
      if (isPersonalSessionSummary(session, personalSettings?.mainSessionPath)) continue;
      add(session.workspace);
    }
    add(workbenchActiveWorkspace);
    return [...paths.values()];
  }, [workspaceGroups, recentWorkspaces, sessionSummaries, workbenchActiveWorkspace, showAutomationSessions, personalSettings?.mainSessionPath]);
  const workspaceCount = workspacePaths.length;
  const sessionsByWorkspaceKey = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const session of sessionSummaries) {
      if (isPersonalSessionSummary(session, personalSettings?.mainSessionPath)) continue;
      const key = workspaceKey(session.workspace.trim() || "未知工作区");
      const list = map.get(key) ?? [];
      list.push(session);
      map.set(key, list);
    }
    return map;
  }, [sessionSummaries, personalSettings?.mainSessionPath]);
  const sessionViewOptions = useMemo(
    () => ({ showAutomation: showAutomationSessions, mainSessionPath: personalSettings?.mainSessionPath }),
    [showAutomationSessions, personalSettings?.mainSessionPath]
  );
  const visibleSessions = useMemo(() => sessionsForView(sessionSummaries, sessionView, sessionViewOptions), [sessionSummaries, sessionView, sessionViewOptions]);
  // Personal 模式独立会话列表（与工作台工作区/助手列表彻底隔离）。
  const personalActiveSessions = useMemo(
    () => personalSessionsForView(sessionSummaries, "active", { mainSessionPath: personalSettings?.mainSessionPath }),
    [sessionSummaries, personalSettings?.mainSessionPath]
  );
  const personalVisibleSessions = useMemo(
    () => personalSessionsForView(sessionSummaries, sessionView, { query: personalSidebarQuery, mainSessionPath: personalSettings?.mainSessionPath }),
    [sessionSummaries, sessionView, personalSidebarQuery, personalSettings?.mainSessionPath]
  );
  const personalPartitionedSessions = useMemo(() => {
    const main: SessionSummary[] = [];
    const side: SessionSummary[] = [];
    const pastMain: SessionSummary[] = [];
    for (const item of personalVisibleSessions) {
      const role = classifyPersonalSessionRole(item, personalSettings?.mainSessionPath);
      if (role === "main") main.push(item);
      else if (role === "side") side.push(item);
      else pastMain.push(item);
    }
    return { main, side, pastMain };
  }, [personalVisibleSessions, personalSettings?.mainSessionPath]);
  const activePersonalSessionRole = useMemo(() => {
    if (!personalModeActive || !isViewingPersonalMain || !personalSettings?.mainSessionPath) return "main" as const;
    const currentPath = activeSessionSummary?.path ?? activeSessionFile;
    if (!currentPath) return "main" as const;
    return classifyPersonalSessionRole(
      { path: currentPath, origin: activeSessionSummary?.origin },
      personalSettings.mainSessionPath
    );
  }, [personalModeActive, isViewingPersonalMain, personalSettings?.mainSessionPath, activeSessionSummary, activeSessionFile]);
  const openPersonalDirectSideChat = useCallback((agentId: string): void => {
    setAutomationCenterOpen(false);
    setSidebarFlyoutOpen(false);
    setSessionView("active");
    void window.piDesktop.send({ type: "personal.newSession", kind: "side", directAgentId: agentId }).catch((cause: unknown) => {
      setMessageActionError(cause instanceof Error ? cause.message : "开启专职助手支线失败");
    });
  }, []);
  const openPersonalDirectRun = useCallback((runId?: string, taskId?: string): void => {
    if (runId) {
      void window.piDesktop.send({ type: "automation.run.open", runId }).catch((cause: unknown) => {
        setMessageActionError(cause instanceof Error ? cause.message : "打开后台对话失败");
      });
      return;
    }
    if (taskId) {
      void window.piDesktop.send({ type: "automation.session.open", taskId }).catch((cause: unknown) => {
        setMessageActionError(cause instanceof Error ? cause.message : "打开后台对话失败");
      });
    }
  }, []);
  const [personalSshHosts, setPersonalSshHosts] = useState<Array<{ id: string; name: string; host: string; port: number; username: string; groupName?: string }>>([]);
  useEffect(() => {
    if (!personalModeActive || settings.ssh?.enabled === false) {
      setPersonalSshHosts([]);
      return;
    }
    let cancelled = false;
    const loadSsh = async (): Promise<void> => {
      try {
        const res = await window.piDesktop.ssh?.({ type: "hosts" });
        if (cancelled || !res || res.kind !== "hosts") return;
        const groupNameById = new Map(res.groups.map((g) => [g.id, g.name]));
        setPersonalSshHosts(res.hosts.map((h) => ({
          id: h.id,
          name: h.name,
          host: h.host,
          port: h.port,
          username: h.username,
          ...(h.groupId && groupNameById.get(h.groupId) ? { groupName: groupNameById.get(h.groupId) } : {})
        })));
      } catch {
        if (!cancelled) setPersonalSshHosts([]);
      }
    };
    void loadSsh();
    const off = window.piDesktop.onSshHostsChanged?.(() => { void loadSsh(); });
    return () => {
      cancelled = true;
      off?.();
    };
  }, [personalModeActive, settings.ssh?.enabled]);

  const personalMentionContext = useMemo(() => {
    if (!personalModeActive || !isViewingPersonalMain) return undefined;
    const knownWorkspaces: Array<{ name: string; aliases?: readonly string[]; workspace: string }> = [];
    const seenKnown = new Set<string>();
    const addKnown = (ws: string | undefined, name?: string, aliases?: readonly string[]): void => {
      const clean = ws?.trim();
      if (!clean) return;
      const key = clean.replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
      if (seenKnown.has(key)) return;
      seenKnown.add(key);
      const label = name?.trim() || clean.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) || clean;
      knownWorkspaces.push({ name: label, ...(aliases?.length ? { aliases } : {}), workspace: clean });
    };
    for (const group of workspaceGroups) {
      const groupTarget = group.homeWorkspace?.trim() || (group.workspaces.length === 1 ? group.workspaces[0] : undefined);
      if (groupTarget) addKnown(groupTarget, group.name, group.aliases);
      for (const member of group.workspaces) addKnown(member);
    }
    for (const recent of recentWorkspaces) {
      if (!recent.missing) addKnown(recent.path);
    }
    for (const wsPath of Object.values(settings.agentWorkspaces ?? {})) {
      addKnown(wsPath);
    }
    return {
      agents: settings.agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        description: agent.description,
        avatar: agent.avatar,
        archived: agent.archived,
        boundWorkspace: settings.agentWorkspaces?.[agent.id]
      })),
      routes: (personalSettings?.routes ?? []).map((route) => ({
        id: route.id,
        name: route.name,
        aliases: route.aliases,
        workspace: route.workspace,
        agentId: route.agentId
      })),
      rules: automation
        .filter((task) => task.kind !== "dispatch")
        .map((task) => ({
          id: task.id,
          name: task.name,
          agentId: task.agentId,
          workspace: task.workspace,
          enabled: task.enabled
        })),
      ...(personalSshHosts.length > 0 ? { sshHosts: personalSshHosts } : {}),
      homeWorkspace: personalSettings?.homeWorkspace,
      agentWorkspaces: settings.agentWorkspaces,
      knownWorkspaces,
      allowedAgentIds: personalSettings?.allowedAgentIds,
      personalAgentId: personalSettings?.agentId || PERSONAL_BUILTIN_AGENT_ID,
      onOpenDirectSideChat: openPersonalDirectSideChat,
      onOpenDirectRun: openPersonalDirectRun
    };
  }, [
    personalModeActive,
    isViewingPersonalMain,
    settings.agents,
    settings.agentWorkspaces,
    personalSettings?.homeWorkspace,
    personalSettings?.routes,
    personalSettings?.allowedAgentIds,
    personalSettings?.agentId,
    personalSshHosts,
    workspaceGroups,
    recentWorkspaces,
    automation,
    openPersonalDirectSideChat,
    openPersonalDirectRun
  ]);
  const personalArchivedCount = useMemo(
    () => personalArchivedSessionCount(sessionSummaries, personalSettings?.mainSessionPath),
    [sessionSummaries, personalSettings?.mainSessionPath]
  );
  const personalRunningCount = useMemo(
    () => personalActiveSessions.filter((item) => item.runStatus === "running").length,
    [personalActiveSessions]
  );
  const personalSessionPathKeys = useMemo(
    () => new Set(
      sessionSummaries
        .filter((item) => isPersonalSessionSummary(item, personalSettings?.mainSessionPath))
        .map((item) => item.path.trim().replace(/\\/gu, "/").toLowerCase())
    ),
    [sessionSummaries, personalSettings?.mainSessionPath]
  );
  const workbenchSearchHits = useMemo(
    () => sessionSearch.hits.filter((hit) => !personalSessionPathKeys.has(hit.path.trim().replace(/\\/gu, "/").toLowerCase())),
    [sessionSearch.hits, personalSessionPathKeys]
  );
  const personalSearchHits = useMemo(
    () => sessionSearch.hits.filter((hit) => personalSessionPathKeys.has(hit.path.trim().replace(/\\/gu, "/").toLowerCase())),
    [sessionSearch.hits, personalSessionPathKeys]
  );
  const personalSearchAgentNames = useMemo<Record<string, string>>(
    () => ({ ...agentNames, [PERSONAL_BUILTIN_AGENT_ID]: personalDisplayName }),
    [agentNames, personalDisplayName]
  );
  // 「运行中」分区（跨工作区）：默认露出正在后台运行的自动化/派发任务（带 ⚡ 标），
  // 让主页一眼看见谁在干活、点一下就能围观或接管；下方工作区话题列表与「已完成」仍默认隐藏历史流水。
  const runningSessions = useMemo(
    () => collectRunningSessions(sessionsForView(sessionSummaries, "active", { showAutomation: true }))
      .filter((item) => !isPersonalSessionSummary(item, personalSettings?.mainSessionPath)),
    [sessionSummaries, personalSettings?.mainSessionPath]
  );
  const listedRunningSessions = useMemo(() => collectRunningSessions(runningSessions, sidebarQuery, agentNames), [runningSessions, sidebarQuery, agentNames]);
  const automationRunningCount = useMemo(() => {
    if (automationQueue.active.length > 0) return automationQueue.active.length;
    return automationRun?.status === "running" ? 1 : 0;
  }, [automationQueue.active.length, automationRun?.status]);
  const dismissedInboxKeys = useDesktopStore((state) => state.dismissedInboxKeys);
  const teamBlockerCount = useDesktopStore(countTeamBlockersFromState);
  const calendarDueTodayCount = useMemo(
    () => countDueTodayCalendarTodos(calendarTodos, formatDateKey(Date.now())),
    [calendarTodos]
  );
  const handleHandoffCalendarTodo = useCallback((todo: import("../../shared/protocol").CalendarTodo): void => {
    closeAutomationCenter();
    const lines = [
      `请帮我处理这项待办：${todo.title}`,
      ...(todo.dueDate ? [`计划日期：${todo.dueDate}${todo.dueTime ? ` ${todo.dueTime}` : ""}`] : []),
      ...(todo.workspace ? [`工作区：${todo.workspace}`] : []),
      ...(todo.agentId ? [`建议助手：${settings.agents.find((agent) => agent.id === todo.agentId)?.name ?? todo.agentId}`] : []),
      ...(todo.note ? ["", todo.note] : [])
    ];
    const prompt = lines.join("\n");
    const targetId = focusedPaneId ?? activeSessionId;
    if (targetId) composerBridge.current.get(targetId)?.insertText(prompt);
  }, [activeSessionId, closeAutomationCenter, focusedPaneId, settings.agents]);
  const automationAttentionCount = useMemo(() => {
    if (automationCenterOpen) return 0;
    const { attentionCount } = partitionWorkbenchRuns(automationRuns, automation);
    const dismissed = dismissedInboxKeys.length > 0 ? new Set(dismissedInboxKeys) : undefined;
    const failedSessionCount = sessionSummaries.filter((session) => (
      !isAutomationSessionSummary(session)
      && session.runStatus === "failed"
      && (!dismissed || !dismissed.has(sessionNoticeKey(session)))
    )).length;
    return countUnifiedInboxAttention({
      permissionCount: permissions.length,
      questionCount: questions.length,
      teamBlockerCount,
      automationAttentionCount: attentionCount,
      failedSessionCount
    });
  }, [automationRuns, automation, permissions.length, questions.length, teamBlockerCount, sessionSummaries, dismissedInboxKeys, automationCenterOpen]);
  // 「已完成」分区（跨工作区，2026-11-13）：最近 5 个回合已结束的会话。与「运行中」
  // 同一套两段式计算（先摊平、列表那份再按搜索词过滤）。已在眼前的会话（激活会话 +
  // 分屏格子）不重复占位：分区只负责把「别处刚做完的」找回来，切走后它会自动回来。
  const onScreenSessionIds = useMemo(() => new Set<string>([...(activeSessionId ? [activeSessionId] : []), ...paneIds]), [activeSessionId, paneIds]);
  const recentCompletedSessions = useMemo(
    () => collectRecentCompletedSessions(sessionsForView(sessionSummaries, "active", sessionViewOptions), { excludeSessionIds: onScreenSessionIds }),
    [sessionSummaries, sessionViewOptions, onScreenSessionIds]
  );
  const listedRecentCompletedSessions = useMemo(
    () => collectRecentCompletedSessions(recentCompletedSessions, { query: sidebarQuery, agentNames, excludeSessionIds: onScreenSessionIds }),
    [recentCompletedSessions, sidebarQuery, agentNames, onScreenSessionIds]
  );
  const sessionGroups = useMemo(() => groupSessionsByWorkspace(visibleSessions, sidebarQuery, recentWorkspaces, workbenchActiveWorkspace, agentNames), [visibleSessions, recentWorkspaces, workbenchActiveWorkspace, sidebarQuery, agentNames]);
  const sidebarWorkspaceLayout = useMemo(
    () => organizeWorkspaceGroupsForSidebar(sessionGroups, workspaceGroups, visibleSessions, sidebarQuery, recentWorkspaces, agentNames),
    [sessionGroups, workspaceGroups, visibleSessions, sidebarQuery, recentWorkspaces, agentNames]
  );
  const labelForSessionWorkspace = useCallback((ws: string): string => {
    const homeGroup = findGroupByHomeWorkspace(workspaceGroups, ws);
    if (homeGroup) return `分组 · ${homeGroup.name}`;
    return workspaceDisplayLabel(ws, workspacePaths);
  }, [workspaceGroups, workspacePaths]);
  const archivedCount = useMemo(() => archivedSessionCount(sessionSummaries, sessionViewOptions), [sessionSummaries, sessionViewOptions]);
  const automationSessionCount = useMemo(() => sessionSummaries.filter(isAutomationSessionSummary).length, [sessionSummaries]);
  // 选择集按当前视图过滤：会话被删/刷新后可能残留陈旧键，操作时必须只拿「还在列表里」的那些。
  const selectedPaths = useMemo(() => selectedPathsInView(selectedSessionPaths, sessionSummaries, sessionView, sessionViewOptions), [selectedSessionPaths, sessionSummaries, sessionView, sessionViewOptions]);
  const themeLayers = useMemo(() => collectThemeLayers(settings.appearance.customCss), [settings.appearance.customCss]);
  const themeVideoRevision = useMemo(
    () => `${resolveActiveThemeAssetScope(settings.appearance)}\0${settings.appearance.themePreset}\0${settings.appearance.customCss}`,
    [settings.appearance.customCss, settings.appearance.customThemes, settings.appearance.customCssThemeId, settings.appearance.themePreset]
  );
  const activePreviewTab = preview?.tabs.find((tab) => tab.id === preview.activeTabId);

  // Race-safe subscription: if the component unmounts before initialize()
  // resolves (e.g. React.StrictMode's mount-unmount-mount in dev), the cleanup
  // runs with unsubscribe still pending. The cancelled flag makes the late
  // resolution tear down the listener immediately instead of leaking it.
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void initialize().then((fn) => {
      if (cancelled) fn?.();
      else unsubscribe = fn;
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [initialize]);

  useEffect(() => {
    document.title = "ChatAnyTime";
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    return window.piDesktop.onWindowState?.(({ visible }) => {
      if (visible) root.removeAttribute("data-ui-window-hidden");
      else root.setAttribute("data-ui-window-hidden", "");
    });
  }, []);

  // 冷会话解析中的 spinner 兜底：失败/超时不能让侧栏一直转。
  useEffect(() => {
    if (!openingSession) return;
    const at = openingSession.at;
    const timer = window.setTimeout(() => {
      if (useDesktopStore.getState().openingSession?.at === at) useDesktopStore.setState({ openingSession: undefined });
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [openingSession]);


  useEffect(() => {
    try { window.localStorage.setItem("pidesktop.preview-split", String(previewSplit)); } catch { /* storage may be unavailable in browser demo */ }
  }, [previewSplit]);

  useEffect(() => {
    if (preview) return;
    previewDragPointerRef.current = undefined;
    setPreviewDragging(false);
  }, [preview]);

  useEffect(() => {
    if (!preview) return;
    // 会话切换不收回右侧边栏：只清理会话级标签（artifact/diff），面板保持
    // 展开；跨会话标签（browser/terminal/file）全部保留。浏览器视图由
    // BrowserPreview 组件在失活时隐藏、激活时恢复，无需销毁——销毁只发生在
    // 用户显式关标签或关闭预览面板时（closePreviewTab/closePreview）。
    // 终端/SSH 标签同理「关标签才销毁」：切工作区（含跨工作区切换会话连带的全局
    // 镜像切换）不再回收终端——旧实现在此 kill 无 cwd 的终端标签，用户报
    // 「切个会话终端全没了」（2026-10-07）；旧终端的 cwd 停在旧目录由用户自见自理
    // （终端可见 cwd，新开终端总是当前工作区）。
    const keepTabs = preview.tabs.filter((tab) => tab.target.type !== "artifact" && tab.target.type !== "diff");
    if (keepTabs.length > 0) {
      const activeStillThere = keepTabs.some((tab) => tab.id === preview.activeTabId);
      setPreview({ tabs: keepTabs, activeTabId: activeStillThere ? preview.activeTabId : keepTabs[0]!.id });
    } else {
      setPreview(undefined);
    }
  }, [activeSessionId]);


  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (): void => {
      root.dataset.theme = settings.appearance.theme;
      root.dataset.themeEffective = settings.appearance.theme === "dark" || (settings.appearance.theme === "system" && media.matches) ? "dark" : "light";
    };
    update();
    media.addEventListener("change", update);
    return () => {
      media.removeEventListener("change", update);
      delete root.dataset.themeEffective;
    };
  }, [settings.appearance.theme]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.themePreset = settings.appearance.themePreset;
    root.dataset.themeCustom = "true";
    if (customCssHasWallpaper(settings.appearance.customCss)) root.dataset.themeWallpaper = "true";
    else delete root.dataset.themeWallpaper;
    const styleId = "pi-desktop-custom-theme";
    let style = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement("style");
      style.id = styleId;
      document.head.appendChild(style);
    }
    // 资产已落磁盘（<agentDir>/pidesktop-themes/<scope>/）：相对 url() 改写成
    // pidesktop-file://theme/<scope>/<relative> 交给浏览器自己取，不再走 base64。
    const customCss = resolveThemeAssetUrls(settings.appearance.customCss, resolveActiveThemeAssetScope(settings.appearance));
    style.textContent = `${themePresetCss(settings.appearance.themePreset)}\n${scopeCustomThemeCss(customCss)}\n${wallpaperOpacityCss(settings.appearance.wallpaperOpacity, ":root[data-theme-custom]")}\n${bubbleOpacityCss(settings.appearance.bubbleOpacity, ":root[data-theme-custom]")}\n${panelOpacityCss(settings.appearance.panelOpacity, ":root[data-theme-custom]")}\n${chatStyleOverrideCss(settings.appearance.tune?.chatStyle, ":root[data-theme-custom]")}`;
    return () => {
      style?.remove();
      delete root.dataset.themePreset;
      delete root.dataset.themeCustom;
      delete root.dataset.themeWallpaper;
    };
  }, [settings.appearance.themePreset, settings.appearance.wallpaperOpacity, settings.appearance.bubbleOpacity, settings.appearance.panelOpacity, settings.appearance.customCss, settings.appearance.customCssThemeId, settings.appearance.customThemes, settings.appearance.tune?.chatStyle]);

  // 上报界面主题快照给运行时（utility 读不到 DOM、也不知道 OS 深浅）：Div 气泡的配色
  // 由模型自己写，模型看不到界面，得靠这行事实避免「浅色底写浅字」这类静默失真。
  // 放在上面两个主题 effect 之后——同一组件内 effect 按声明顺序执行，这里读到的才是
  // 刚写入的主题 `<style>` 生效后的计算样式。按 JSON 去重（主题不变时零命令）。
  const uiThemeKeyRef = useRef("");
  const titleBarOverlayKeyRef = useRef("");
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const push = (): void => {
      const context = readUiThemeContext(settings.appearance);
      // 同步 Windows 一体化标题栏控制按钮配色（跟随深浅模式与主题底色，避免在深色或浅色下看不清）。
      if (window.piDesktop.platform === "win32" && typeof window.piDesktop.setTitleBarOverlay === "function") {
        const computed = getComputedStyle(document.documentElement);
        const isDark = context.mode === "dark";
        const hasWallpaper = context.wallpaper;
        const color = hasWallpaper
          ? "#00000000"
          : cssColorToHex(computed.getPropertyValue("--surface-muted") || computed.getPropertyValue("--surface"), isDark ? "#09090b" : "#f4f4f5");
        const symbolColor = cssColorToHex(computed.getPropertyValue("--text"), isDark ? "#f4f4f6" : "#18181b");
        const overlayKey = `${color}|${symbolColor}`;
        if (overlayKey !== titleBarOverlayKeyRef.current) {
          titleBarOverlayKeyRef.current = overlayKey;
          void window.piDesktop.setTitleBarOverlay({ color, symbolColor, height: 46 }).catch(() => undefined);
        }
      }
      const key = JSON.stringify(context);
      if (key === uiThemeKeyRef.current) return;
      uiThemeKeyRef.current = key;
      window.piDesktop.send({ type: "ui.themeContext", context });
    };
    push();
    media.addEventListener("change", push);
    return () => media.removeEventListener("change", push);
  }, [settings.appearance.theme, settings.appearance.customCss, settings.appearance.customThemes, settings.appearance.themePreset]);

  useEffect(() => {
    const root = document.documentElement;
    const platform = window.piDesktop.platform;
    const chrome = platform === "win32" ? "win-overlay" : platform === "darwin" ? "mac-inset" : "native";
    root.dataset.windowChrome = chrome;
    return () => {
      delete root.dataset.windowChrome;
    };
  }, []);

  const [settledAiPhase, setSettledAiPhase] = useState<"settled-ok" | "settled-error" | undefined>(undefined);
  const prevAiPhaseRef = useRef<{ sessionId?: string; phase: LiveAiPhase }>({ sessionId: activeSessionId, phase: liveAiPhase });
  useEffect(() => {
    const prev = prevAiPhaseRef.current;
    prevAiPhaseRef.current = { sessionId: activeSessionId, phase: liveAiPhase };
    if (activeSessionId !== prev.sessionId || liveAiPhase !== "idle") {
      setSettledAiPhase(undefined);
      return;
    }
    if (prev.phase === "idle") {
      return;
    }
    const storeState = useDesktopStore.getState();
    const lastMessage = storeState.snapshot.messages[storeState.snapshot.messages.length - 1];
    const pulse = resolveSettledAiPhase({
      error: storeState.error,
      sessionRunStatus: activeSessionSummary?.runStatus,
      lastMessageAborted: lastMessage?.role === "assistant" ? lastMessage.aborted : undefined,
      completedAt: storeState.snapshot.turnTiming?.completedAt
    });
    if (!pulse) {
      setSettledAiPhase(undefined);
      return;
    }
    setSettledAiPhase(pulse);
    const timer = window.setTimeout(() => setSettledAiPhase(undefined), AI_PHASE_SETTLE_PULSE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only fire pulse on liveAiPhase transition within same session
  }, [liveAiPhase, activeSessionId]);
  const aiPhase: AiPhase = liveAiPhase === "idle" ? (settledAiPhase ?? "idle") : liveAiPhase;
  const bgActivity = useMemo(
    () => deriveBgActivity({
      activeSessionId,
      sessions: sessionSummaries,
      permissionsCount: permissions.length,
      questionsCount: questions.length,
      personalPendingApprovalCount,
      automationActiveCount: automationQueue.active.length,
      automationQueuedCount: automationQueue.queued.length,
      automationRunning: automationRun?.status === "running",
      teamRunning: hasTeamRunning
    }),
    [activeSessionId, sessionSummaries, permissions.length, questions.length, personalPendingApprovalCount, automationQueue.active.length, automationQueue.queued.length, automationRun?.status, hasTeamRunning]
  );

  const resolvedPreviewTab = activePreviewTab ?? preview?.tabs[0];
  const activePreviewKind = resolvePreviewKind(resolvedPreviewTab?.target);
  const hasPreviewTabs = Boolean(preview && preview.tabs.length > 0);
  const personalDrawerVisible = personalModeActive && personalDrawerOpen && !previewOpened;

  // Project UI state onto the document root so custom themes can react to
  // settings/preview/chat state without observing the DOM. Attribute presence
  // means true; these names are part of the stable theme-hook contract.
  // 分屏语义：generating/chat-empty/attachments 反映焦点格（= 激活会话）；
  // permission/question 是“任一格有待决”的聚合。
  useEffect(() => {
    const root = document.documentElement;
    const effectiveChatStyle = resolveEffectiveChatStyle(settings.appearance);
    const states: readonly [string, boolean][] = [
      ["data-ui-settings-open", settingsOpen],
      ["data-ui-workspace-open", Boolean(activeWorkspace)],
      ["data-ui-chat-empty", isChatEmpty],
      ["data-ui-generating", isGenerating],
      ["data-ui-preview-open", previewOpened],
      ["data-ui-preview-fullscreen", previewFullscreen],
      ["data-ui-permission-pending", Boolean(permission)],
      ["data-ui-question-pending", Boolean(question)],
      ["data-ui-split-open", paneIds.length > 1],
      ["data-ui-personal-mode", personalModeActive],
      ["data-ui-personal-drawer-open", personalDrawerVisible],
      // 多选模式（批量归档 / 恢复 / 删除）——主题可据此收起行内图标、改操作条样式。
      ["data-ui-session-multiselect", sessionMultiSelect]
    ];
    const valueStates: readonly [string, string | undefined][] = [
      // 归档是话题视图的子模式：取值多一个 archived，主题可用
      // html[data-ui-sidebar-view="archived"] 单独定制归档屏。
      ["data-ui-sidebar-view", sidebarView === "topics" && sessionView === "archived" ? "archived" : sidebarView],
      ["data-ui-preview-kind", previewOpened ? activePreviewKind : undefined],
      ["data-ui-density", settings.appearance.tune?.density],
      ["data-ui-radius", settings.appearance.tune?.radius],
      ["data-ui-chat-style", effectiveChatStyle],
      // 界面动效总开关：关闭时 styles.css 关停块停用全部过渡/动画，
      // Presence 同步立即卸载（不保留退场窗口）。
      ["data-ui-motion", settings.appearance.motion === false ? "off" : undefined],
      // 毛玻璃降级：软件渲染（虚拟机 / RDP / WARP / SwiftShader）下 backdrop-filter
      // 每帧重算整屏模糊，实测把带壁纸主题的设置页滚动从 12fps 拉到 57fps。
      // auto 由检测决定，on/off 是用户强制；data-ui-render 只声明事实，供主题/诊断读。
      ["data-ui-blur", blurEnabled ? undefined : "off"],
      ["data-ui-render", softwareRendering ? "software" : undefined],
      ["data-ui-ai-phase", aiPhase],
      ["data-ui-bg-activity", bgActivity]
    ];
    for (const [name, active] of states) {
      if (active) root.setAttribute(name, "");
      else root.removeAttribute(name);
    }
    for (const [name, value] of valueStates) {
      if (value) root.setAttribute(name, value);
      else root.removeAttribute(name);
    }
    return () => {
      for (const [name] of states) root.removeAttribute(name);
      for (const [name] of valueStates) root.removeAttribute(name);
    };
  }, [settingsOpen, activeWorkspace, isChatEmpty, isGenerating, aiPhase, bgActivity, previewOpened, previewFullscreen, activePreviewKind, permission, question, paneIds.length, sidebarView, settings.appearance.tune, settings.appearance.motion, settings.appearance.themePreset, settings.appearance.customCss, blurEnabled, softwareRendering, personalModeActive, personalDrawerVisible, sessionMultiSelect, sessionView]);

  // 公开布局量 --layout-preview-width：独立于上面的 data-ui-* 投影，拖拽分屏时只更新该变量。
  useEffect(() => {
    const root = document.documentElement;
    if (!previewOpened) {
      root.style.removeProperty("--layout-preview-width");
      return;
    }
    if (previewFullscreen) {
      root.style.setProperty("--layout-preview-width", "100vw");
      return;
    }
    const sidebarVar = sidebarCollapsed
      ? "var(--layout-sidebar-collapsed-width, 48px)"
      : "var(--layout-sidebar-width, 260px)";
    if (hasPreviewTabs) {
      const previewRatio = Math.max(0, Math.min(1, (100 - previewSplit) / 100));
      root.style.setProperty("--layout-preview-width", `calc((100vw - ${sidebarVar}) * ${previewRatio.toFixed(4)} - 7px)`);
    } else {
      root.style.setProperty("--layout-preview-width", `max(320px, calc((100vw - ${sidebarVar}) * 0.3))`);
    }
    return () => {
      root.style.removeProperty("--layout-preview-width");
    };
  }, [previewOpened, previewFullscreen, hasPreviewTabs, previewSplit, sidebarCollapsed]);

  async function openWorkspace(): Promise<void> {
    const path = await window.piDesktop.chooseWorkspace();
    if (path) await window.piDesktop.send({ type: "workspace.open", path });
  }

  /**
   * 新建话题：分屏中替换 paneSessionId 指定的格子（缺省焦点格）。新会话 id
   * 要等主进程激活后才知道，先记 pending，activeSessionId 变化时落位。
   */
  async function createNewSession(workspace?: string, paneSessionId?: string): Promise<void> {
    setAutomationCenterOpen(false);
    try {
      if (splitTree) {
        const target = paneSessionId ?? focusedPaneId ?? activeSessionId;
        if (target) pendingPaneReplaceRef.current = target;
      }
      // 新话题沿用当前激活会话的助手；激活会话属于归档助手时不能作为目标，
      // 回落到未归档默认助手（与运行时 session.new 的守卫一致）。判定与作品
      // 「继续开发」共用 pickTopicAgentId，防止两处漂移。
      const targetAgentId = pickTopicAgentId(settings, activeAgentId);
      await window.piDesktop.send({ type: "session.new", ...(workspace ? { workspace } : {}), agentId: targetAgentId });
      // 分组默认折叠，新建后展开目标工作区，让新话题立即可见。
      const key = workspaceKey(workspace ?? activeWorkspace ?? "");
      if (key) {
        setMountedWorkspaceGroups((current) => current[key] ? current : { ...current, [key]: true });
        setExpandedWorkspaceGroups((current) => ({ ...current, [key]: true }));
      }
    } catch (error) {
      setMessageActionError(error instanceof Error ? error.message : "新建话题失败");
    }
  }

  /** 归档 / 取消归档若干会话（批量与单条同一命令；单条时 paths 长度为 1）。 */
  async function setSessionsArchived(paths: string[], archived: boolean): Promise<void> {
    if (paths.length === 0) return;
    try {
      await window.piDesktop.send({ type: "session.archive", paths, archived });
    } catch (error) {
      setMessageActionError(error instanceof Error ? error.message : archived ? "归档会话失败" : "取消归档失败");
    }
  }

  /** 多选操作条的「归档 / 恢复」：动作方向由当前视图决定，完成后退出多选。 */
  async function archiveSelectedSessions(): Promise<void> {
    await setSessionsArchived(selectedPaths, sessionView !== "archived");
    setSessionMultiSelect(false);
    setSelectedSessionPaths({});
  }

  /**
   * 分屏入口的保护登记（2026-11-18 P0 会话冷开优化）。
   *
   * 分屏格子的恢复必须排在主进程的「请求合并」之先：新格先发出 session.watch，
   * 主进程才知道这一格不能被后来的一次普通点击淘汰（否则快速点击会把正在加载
   * 的格子当成无用请求跳过，格子永久空白）。已登记的格子不重发——重复 watch
   * 会让主进程补推一帧全量水合，白白多一份快照。
   */
  function protectSplitPane(sessionId: string): void {
    const registered = watchedPaneIdsRef.current;
    if (registered.has(sessionId)) return;
    registered.add(sessionId);
    void window.piDesktop.send({ type: "session.watch", sessionId, watch: true }).catch(() => {
      registered.delete(sessionId);
    });
  }

  async function openSession(path: string, sessionWorkspace: string, sessionId?: string, agentId?: string): Promise<void> {
    setAutomationCenterOpen(false);
    try {
      // 分屏中：已在格子里的会话只聚焦；不在的替换焦点格（草稿/焦点随之迁移）。
      if (splitTree && sessionId) {
        if (leafIds(splitTree).includes(sessionId)) {
          focusPane(sessionId);
          return;
        }
        const target = focusedPaneId ?? activeSessionId;
        if (target && sessionId) {
          // 新格要先受保护再打开（见 protectSplitPane）：这次打开若被后来的点击
          // 淘汰，格子就没有会话可显示了。
          protectSplitPane(sessionId);
          setSplitState((current) => current.tree ? { tree: replaceLeaf(current.tree, target, { kind: "leaf", sessionId }), focusedPane: sessionId } : current);
        }
      }
      // 打开归档会话 = 「我要用回它了」：先取消归档让它回到正常列表，再打开。
      // 这一条覆盖所有经 openSession 的入口（侧栏行、归档行右键「打开」、分屏打开）。
      if (sessionSummaries.some((item) => item.path === path && item.archived)) {
        await window.piDesktop.send({ type: "session.archive", paths: [path], archived: false });
      }
      await window.piDesktop.send({ type: "session.open", path, workspace: sessionWorkspace, ...(agentId ? { agentId } : {}) });
    } catch (error) {
      useDesktopStore.setState((state) => state.openingSession && sameSessionPath(state.openingSession.path, path) ? { openingSession: undefined } : state);
      setMessageActionError(error instanceof Error ? error.message : "打开话题失败");
    }
  }

  /** 点击检索命中：先挂定位目标再打开会话（冷开时目标要等消息到达才消费）。 */
  function openSearchHit(hit: SessionSearchHit): void {
    useDesktopStore.setState({ pendingReveal: { sessionId: hit.sessionId, timestamp: hit.timestamp, role: hit.role, nonce: Date.now(), createdAt: Date.now() } });
    if (hit.sessionId === activeSessionIdRef.current) return;
    void openSession(hit.path, hit.workspace, hit.sessionId, hit.agentId);
  }

  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;
  const savePersonalSettingsRef = useRef(savePersonalSettings);
  savePersonalSettingsRef.current = savePersonalSettings;

  const openWorkspaceFromDigest = useCallback((workspace: string, latestSession?: SessionSummary): void => {
    setAutomationCenterOpen(false);
    const exitPersonalIfNeeded = (): void => {
      if (personalModeActive) savePersonalSettingsRef.current({ ...(personalSettings ?? { enabled: false }), enabled: false });
    };
    if (latestSession) {
      void openSessionRef.current(latestSession.path, latestSession.workspace, latestSession.id, latestSession.agentId)
        .then(exitPersonalIfNeeded);
      return;
    }
    void window.piDesktop.send({ type: "workspace.open", path: workspace })
      .then(exitPersonalIfNeeded)
      .catch((error: unknown) => {
        setMessageActionError(error instanceof Error ? error.message : "打开工作区失败");
      });
  }, [personalModeActive, personalSettings]);

  const renderPersonalDigestHome = useCallback((): ReactNode => (
    <TodayDigestView
      variant="personal"
      permissions={permissions}
      onOpenInbox={(selection) => openAutomationCenter({ tab: "overview", ...(selection ? { selection } : {}) })}
      onOpenCalendar={() => openAutomationCenter({ tab: "calendar" })}
      onHandoffTodo={handleHandoffCalendarTodo}
      onOpenWorkspace={openWorkspaceFromDigest}
    />
  ), [permissions, openAutomationCenter, handleHandoffCalendarTodo, openWorkspaceFromDigest]);

  const engineeringEmptyTopBanner = useMemo<ReactNode>(() => {
    if (engDigestBannerDismissed) return undefined;
    if (automationAttentionCount <= 0 && calendarDueTodayCount <= 0) return undefined;
    const parts: string[] = [];
    if (automationAttentionCount > 0) parts.push(`${automationAttentionCount} 项待拍板`);
    if (calendarDueTodayCount > 0) parts.push(`${calendarDueTodayCount} 条到期 Todo`);
    return (
      <div className="eng-digest-banner" role="status" aria-label="今日待办与待拍板提醒">
        <span className="eng-digest-banner-text">
          <Sun size={12} aria-hidden="true" />
          <strong>今日：</strong>
          <span>{parts.join(" · ")}</span>
        </span>
        <div className="eng-digest-banner-actions">
          <button
            type="button"
            className="eng-digest-banner-btn primary"
            onClick={() => openAutomationCenter({ tab: "today" })}
          >
            进入驾驶舱 →
          </button>
          <button
            type="button"
            className="eng-digest-banner-btn"
            onClick={() => openAutomationCenter({ tab: "calendar" })}
          >
            看日历
          </button>
          <button
            type="button"
            className="eng-digest-banner-close"
            aria-label="隐藏今日提示条"
            title="本次会话内隐藏"
            onClick={() => setEngDigestBannerDismissed(true)}
          >
            <X size={12} />
          </button>
        </div>
      </div>
    );
  }, [engDigestBannerDismissed, automationAttentionCount, calendarDueTodayCount, openAutomationCenter]);

  // —— 分屏：焦点 / 增删格 / 最大化 ——

  /** 聚焦某格 = 激活该会话（live 快路径），全局镜像（topbar/任务面板）随焦点切换。 */
  function focusPane(sessionId: string): void {
    if (sessionId === focusedPaneId && sessionId === activeSessionId) return;
    setSplitState((current) => ({ tree: current.tree, focusedPane: sessionId }));
    setMaximizedPaneId((current) => (current !== undefined && current !== sessionId ? undefined : current));
    if (sessionId === activeSessionId) return;
    const item = sessionSummaries.find((summary) => summary.id === sessionId);
    if (item) {
      void window.piDesktop.send({ type: "session.open", path: item.path, workspace: item.workspace, agentId: item.agentId }).catch((error) => {
        setMessageActionError(error instanceof Error ? error.message : "切换分屏失败");
      });
    }
  }

  /** 侧栏右键「分屏」：自动把新会话插入到最接近方形的格子（方向由算法决定），新格成为焦点并被激活。 */
  function addSplitPane(item: SessionSummary): void {
    if (!activeSessionId) return;
    if (splitTree && leafIds(splitTree).includes(item.id)) {
      focusPane(item.id);
      return;
    }
    if (splitTree && countLeaves(splitTree) >= MAX_SPLIT_PANES) return;
    // 自动均衡：不再固定「从焦点格链式分裂」，而是选最接近方形的格子落位、方向自动。
    // watch 必须先于 open 到达主进程（见 protectSplitPane）。
    protectSplitPane(item.id);
    setSplitState((current) => ({ tree: balancedAddPane(current.tree, activeSessionId, item.id), focusedPane: item.id }));
    void window.piDesktop.send({ type: "session.open", path: item.path, workspace: item.workspace, agentId: item.agentId }).catch((error) => {
      setMessageActionError(error instanceof Error ? error.message : "分屏打开会话失败");
    });
  }

  /** 关闭一格：剪叶塌缩；只剩一格退出分屏（该会话保持运行，回到单窗口视图）。
   *  关闭的是焦点格时激活接替格（首叶），否则激活会话仍指向刚被移出屏幕的
   *  那个会话，全局镜像（topbar/任务面板/权限过滤）会跟着一个看不见的会话走。 */
  function removeSplitPane(sessionId: string): void {
    if (!splitTree) return;
    let successor: string | undefined;
    setSplitState((current) => {
      if (!current.tree) return current;
      const collapsed = removePane(current.tree, sessionId);
      // 单叶 = 退出分屏：树置 null，渲染条件回到单窗口分支。
      const next = collapsed?.kind === "leaf" ? null : collapsed;
      const focusedGone = current.focusedPane === sessionId;
      if (focusedGone && next) successor = firstLeafId(next);
      const focusedPane = focusedGone ? (next ? firstLeafId(next) : activeSessionId) : current.focusedPane;
      return { tree: next, focusedPane };
    });
    setMaximizedPaneId((current) => (current === sessionId ? undefined : current));
    if (successor !== undefined) focusPane(successor);
  }

  function toggleMaximizePane(sessionId: string): void {
    setMaximizedPaneId((current) => (current === sessionId ? undefined : sessionId));
  }

  function toggleSplitDirection(): void {
    setSplitState((current) => {
      if (!current.tree || current.tree.kind === "leaf") return current;
      return { ...current, tree: toggleRootDirection(current.tree) };
    });
    setMaximizedPaneId(undefined);
  }

  function swapSplitPanes(): void {
    setSplitState((current) => {
      if (!current.tree || current.tree.kind === "leaf") return current;
      return { ...current, tree: swapRootChildren(current.tree) };
    });
  }

  function exitSplitView(): void {
    const keepId = focusedPaneId ?? activeSessionId ?? paneIds[0];
    setMaximizedPaneId(undefined);
    setSplitState({ tree: null, focusedPane: undefined });
    if (keepId && keepId !== activeSessionId) {
      const target = sessionSummaries.find((item) => item.id === keepId);
      if (target) {
        void window.piDesktop.send({ type: "session.open", path: target.path, workspace: target.workspace, agentId: target.agentId }).catch((error) => {
          setMessageActionError(error instanceof Error ? error.message : "退出分屏失败");
        });
      }
    }
  }

  function selectMaximizedTab(targetId: string): void {
    setMaximizedPaneId(targetId);
    focusPane(targetId);
  }

  // —— 分屏格子回调的稳定身份 ——
  // 上面四个分屏函数每次渲染都重建；直接内联进格子 props 会让 memo 化的
  // ConversationPane 在布局树任何变化（拖分隔条每帧）时全体重渲染。这里持有
  // 最新函数版本的 ref + 按 sessionId 缓存的回调（闭包只捕获 leafSessionId，
  // 行为经 ref 永远取到当次渲染的函数），格子 props 身份跨渲染恒定。
  const paneActionsRef = useRef({ focusPane, removeSplitPane, toggleMaximizePane, createNewSession, openRollbackConfirm });
  paneActionsRef.current = { focusPane, removeSplitPane, toggleMaximizePane, createNewSession, openRollbackConfirm };
  const paneCallbacksRef = useRef(new Map<string, { onFocus(): void; onClose(): void; onToggleMaximize(): void; onNewSession(): Promise<void>; onRollback(file: ReplyChangedFile): void }>());
  const getPaneCallbacks = useCallback((leafSessionId: string) => {
    let callbacks = paneCallbacksRef.current.get(leafSessionId);
    if (!callbacks) {
      callbacks = {
        onFocus: () => paneActionsRef.current.focusPane(leafSessionId),
        onClose: () => paneActionsRef.current.removeSplitPane(leafSessionId),
        onToggleMaximize: () => paneActionsRef.current.toggleMaximizePane(leafSessionId),
        onNewSession: () => paneActionsRef.current.createNewSession(undefined, leafSessionId),
        onRollback: (file) => paneActionsRef.current.openRollbackConfirm(file, leafSessionId)
      };
      paneCallbacksRef.current.set(leafSessionId, callbacks);
    }
    return callbacks;
  }, []);
  /** 单窗口 /new：与格子回调同模式走 ref，保持稳定身份。 */
  const defaultNewSession = useCallback((): Promise<void> => paneActionsRef.current.createNewSession(), []);

  // —— 分屏 effects ——

  /** 格子集合/可见性变化时同步 session.watch：非激活格子注册推送（主进程豁免
   *  驱逐、不设终端圆点、streaming 走 session.state 通道）；移出的格子注销并清
   *  缓存。最大化时其余格子转 hidden 模式（保留 watch 与驱逐豁免，只停推送），
   *  恢复可见时主进程补推水合帧。登记簿只收“真正发送过 watch 的 id”：格子首次
   *  成为焦点（激活）时被跳过、后来失焦的，会在本 effect 随 activeSessionId
   *  变化重跑时补发——主进程幂等接受并立即回推一帧全量水合。 */
  useEffect(() => {
    if (!ready) return;
    const registered = watchedPaneIdsRef.current;
    const hiddenRegistered = hiddenPaneIdsRef.current;
    const panes = new Set(paneIds);
    const activeId = activeSessionId;
    const visible = maximizedPaneId !== undefined && panes.has(maximizedPaneId)
      ? new Set([maximizedPaneId])
      : panes;
    // 可见性切换：visible → hidden 停推，hidden → visible 恢复（主进程补水合帧）。
    // 激活会话走 state 通道，不参与 hidden（即便瞬时不可见）。
    for (const id of panes) {
      const wantHidden = !visible.has(id) && id !== activeId;
      if (wantHidden === hiddenRegistered.has(id)) continue;
      if (wantHidden) {
        hiddenRegistered.add(id);
        void window.piDesktop.send({ type: "session.watch", sessionId: id, watch: true, hidden: true }).catch(() => {
          hiddenRegistered.delete(id);
        });
      } else {
        hiddenRegistered.delete(id);
        if (id !== activeId) {
          void window.piDesktop.send({ type: "session.watch", sessionId: id, watch: true }).catch(() => undefined);
        }
      }
    }
    for (const id of visible) {
      if (id === activeId || registered.has(id)) continue;
      registered.add(id);
      void window.piDesktop.send({ type: "session.watch", sessionId: id, watch: true }).catch(() => {
        registered.delete(id);
      });
    }
    const removed: string[] = [];
    for (const id of registered) {
      if (panes.has(id)) continue;
      removed.push(id);
      void window.piDesktop.send({ type: "session.watch", sessionId: id, watch: false }).catch(() => undefined);
    }
    for (const id of removed) {
      registered.delete(id);
      hiddenRegistered.delete(id);
    }
    if (removed.length > 0) {
      dropPaneStates(removed);
      // 回调缓存随格子一并释放（Map 不随会话消失自动清理）。
      for (const id of removed) paneCallbacksRef.current.delete(id);
    }
    // 单窗口（无格子）下 state 通道每次切会话都会写 parkedPanels 留档，而这些
    // 条目永远不会被读取——按当前格子集合修剪，防止内存无界增长。
    pruneParkedPanels(panes);
  }, [paneIds, activeSessionId, ready, maximizedPaneId]);

  /** 分屏布局持久化（localStorage，重启恢复；失效格子由修剪 effect 清理）。
   *  尾随防抖：拖动分隔条时布局树每个 pointermove 帧都在变，同步写盘既卡主线程
   *  又磨损存储；停留 400ms 后落一次最终值。 */
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        if (splitTree && focusedPaneId) window.localStorage.setItem("pidesktop.split-layout", JSON.stringify({ tree: splitTree, focusedPane: focusedPaneId }));
        else window.localStorage.removeItem("pidesktop.split-layout");
      } catch { /* storage 可能不可用 */ }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [splitTree, focusedPaneId]);

  /** 会话消失（删除/工作区移除）时修剪格子；焦点格被剪则回退到首个叶子。 */
  useEffect(() => {
    if (!splitTree || sessionSummaries.length === 0) return;
    const valid = new Set(sessionSummaries.map((item) => item.id));
    if (activeSessionId) valid.add(activeSessionId);
    setSplitState((current) => {
      if (!current.tree) return current;
      const { tree, removed } = pruneToIds(current.tree, valid);
      if (removed.length === 0) return current;
      const focusedGone = current.focusedPane !== undefined && removed.includes(current.focusedPane);
      const focusedPane = focusedGone ? (tree ? firstLeafId(tree) : activeSessionId) : current.focusedPane;
      return { tree, focusedPane };
    });
  }, [sessionSummaries, activeSessionId, splitTree]);

  /**
   * 激活会话落位（按“激活 id 迁移”触发，树变化不触发）：维持「焦点格 =
   * 激活会话」不变量。三条路径——
   * ① 激活会话在格子集合里：聚焦跟随（focusPane / 侧栏打开 / 启动恢复的常规落位）；
   * ② 激活的会话在格子外且 pending 指定了目标格（/new 来自非焦点格）：替换该格；
   * ③ 其余格子外激活（session.new 默认、workspace.open、删除会话后的补空白等
   *   外部路径）：替换焦点格——否则激活会话不在任何格子里，分屏视图与全局
   *   镜像（topbar/任务面板/权限过滤）会指向一个看不见的会话。
   */
  const previousActiveIdRef = useRef<string | undefined>(activeSessionId);
  useEffect(() => {
    const activeId = activeSessionId;
    if (previousActiveIdRef.current === activeId) return;
    previousActiveIdRef.current = activeId;
    if (!splitTree || !activeId) return;
    if (paneIds.includes(activeId)) {
      setSplitState((current) => current.focusedPane === activeId ? current : { tree: current.tree, focusedPane: activeId });
      return;
    }
    const pending = pendingPaneReplaceRef.current;
    pendingPaneReplaceRef.current = undefined;
    const target = pending !== undefined && paneIds.includes(pending)
      ? pending
      : focusedPaneId ?? (splitTree ? firstLeafId(splitTree) : undefined);
    if (!target) return;
    setSplitState((current) => current.tree
      ? { tree: replaceLeaf(current.tree, target, { kind: "leaf", sessionId: activeId }), focusedPane: activeId }
      : current);
  }, [activeSessionId, splitTree, paneIds, focusedPaneId]);

  // 跨助手分屏保留：切助手只改变默认助手/激活会话，不再清空分屏与草稿。

  /** 启动恢复分屏：会话列表就绪后先打开焦点格（用户注视的画面最先出现，不排
   *  在 N-1 个背景会话构建之后），再逐个以 activate:false 打开背景格（创建
   *  record 但不激活，全局镜像保持焦点格）。背景格的 session.watch 已由 watch
   *  effect 先行发出（主进程 pendingWatchSessions 排队，创建即补水合帧）。 */
  const splitRestoreDoneRef = useRef(false);
  useEffect(() => {
    if (splitRestoreDoneRef.current || !ready || !splitTree || sessionSummaries.length === 0) return;
    splitRestoreDoneRef.current = true;
    const focused = focusedPaneId && paneIds.includes(focusedPaneId) ? focusedPaneId : paneIds[0];
    const background = paneIds.filter((id) => id !== focused);
    // 焦点格同样是分屏格子：先登记保护再打开，避免它被紧接着的一次点击淘汰。
    if (focused) protectSplitPane(focused);
    void (async () => {
      const focusedItem = sessionSummaries.find((summary) => summary.id === focused);
      if (focusedItem) {
        try {
          await window.piDesktop.send({ type: "session.open", path: focusedItem.path, workspace: focusedItem.workspace, agentId: focusedItem.agentId });
        } catch {
          /* 焦点格失败不阻断背景格恢复 */
        }
      }
      for (const id of background) {
        const item = sessionSummaries.find((summary) => summary.id === id);
        if (!item) continue;
        try {
          await window.piDesktop.send({ type: "session.open", path: item.path, workspace: item.workspace, agentId: item.agentId, activate: false });
        } catch {
          /* 单格失败不阻断其余格子 */
        }
      }
    })();
  }, [ready, splitTree, paneIds, focusedPaneId, sessionSummaries]);

  /** 最大化目标格子被剪/退出分屏时清除最大化态。 */
  useEffect(() => {
    if (maximizedPaneId && (!splitTree || !leafIds(splitTree).includes(maximizedPaneId))) setMaximizedPaneId(undefined);
  }, [splitTree, maximizedPaneId]);

  /** 渲染端重载（Ctrl+R/崩溃恢复）后恢复主进程存活的浏览器标签：React 状态全丢
   *  但主进程标签还在（hideAllViews 只藏视图不关标签）。不自动开面板——用户重载
   *  前可能故意关了它；AI 下次 navigate 的 when-hidden reveal 会自动展开兕底。 */
  const browserTabsRestoreDoneRef = useRef(false);
  useEffect(() => {
    if (browserTabsRestoreDoneRef.current || !ready) return;
    browserTabsRestoreDoneRef.current = true;
    const ids = useDesktopStore.getState().restoredBrowserTabs;
    if (ids.length === 0) return;
    setPreview((current) => {
      const known = current?.tabs ?? [];
      const missing = ids.filter((id) => !known.some((tab) => tab.id === id));
      if (missing.length === 0) return current;
      const tabs = [...known, ...missing.map((id) => ({ id, target: { type: "browser", id } as const }))];
      return { tabs, activeTabId: current?.activeTabId ?? tabs[0]!.id };
    });
  }, [ready]);

  function updatePreviewSplitFromPointer(clientX: number, clientY: number): void {
    const bounds = workAreaRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    const stacked = window.matchMedia("(max-width: 760px)").matches;
    const value = stacked
      ? ((clientY - bounds.top) / bounds.height) * 100
      : ((clientX - bounds.left) / bounds.width) * 100;
    setPreviewSplit(Math.round(clampPreviewSplit(value) * 10) / 10);
  }

  function startPreviewResize(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    previewDragPointerRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    setPreviewDragging(true);
    updatePreviewSplitFromPointer(event.clientX, event.clientY);
  }

  function movePreviewResize(event: ReactPointerEvent<HTMLDivElement>): void {
    if (previewDragPointerRef.current !== event.pointerId) return;
    updatePreviewSplitFromPointer(event.clientX, event.clientY);
  }

  function endPreviewResize(event: ReactPointerEvent<HTMLDivElement>): void {
    if (previewDragPointerRef.current !== event.pointerId) return;
    updatePreviewSplitFromPointer(event.clientX, event.clientY);
    previewDragPointerRef.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setPreviewDragging(false);
  }

  function cancelPreviewResize(event: ReactPointerEvent<HTMLDivElement>): void {
    if (previewDragPointerRef.current !== event.pointerId) return;
    previewDragPointerRef.current = undefined;
    setPreviewDragging(false);
  }

  function resizePreviewWithKeyboard(event: React.KeyboardEvent<HTMLDivElement>): void {
    const next = previewSplitFromKey(event.key, previewSplit);
    if (next === undefined) return;
    event.preventDefault();
    setPreviewSplit(next);
  }

  // 预览面板开合：只走 setState 函数式更新，不读渲染作用域，可安全 useCallback
  // 稳定身份——下游 openArtifactPreview/openFilePreview/openPlanPreview 等
  // memo 化回调全部依赖它，不稳定会级联击穿 ConversationPane 的 memo。
  const openPreviewTarget = useCallback((target: PreviewTarget, id: string = previewTargetKey(target)): void => {
    setAutomationCenterOpen(false);
    setPreviewOpened(true);
    setPreview((current) => {
      if (current?.tabs.some((tab) => tab.id === id)) return { ...current, activeTabId: id };
      const tab: PreviewTab = { id, target };
      return current ? { tabs: [...current.tabs, tab], activeTabId: id } : { tabs: [tab], activeTabId: id };
    });
  }, []);

  const updatePreviewTarget = useCallback((id: string, target: PreviewTarget): void => {
    setPreview((current) => (current ? { ...current, tabs: current.tabs.map((tab) => (tab.id === id ? { ...tab, target } : tab)) } : current));
  }, []);

  function selectPreviewTab(id: string): void {
    setPreview((current) => (current ? { ...current, activeTabId: id } : current));
  }

  const sendBrowserTabToBackground = useCallback((id: string): void => {
    // 后台自动化归属的标签：只从预览标签栏摘除，不发 close（BrowserPreview 卸载发送
    // visible:false 后，主进程会把 WebContentsView 无缝迁回隐藏宿主继续跑）。
    setPreview((current) => {
      if (!current) return undefined;
      const index = current.tabs.findIndex((tab) => tab.id === id);
      if (index < 0) return current;
      const tabs = current.tabs.filter((tab) => tab.id !== id);
      if (tabs.length === 0) {
        setPreviewOpened(false);
        return undefined;
      }
      const activeTabId = current.activeTabId === id ? tabs[Math.min(index, tabs.length - 1)]!.id : current.activeTabId;
      return { tabs, activeTabId };
    });
  }, []);

  const openBackgroundBrowserTab = useCallback((tabId: string): void => {
    const bgEntry = backgroundBrowserSessionsRef.current.find((entry) => entry.tabId === tabId);
    if (bgEntry?.handoffReason) {
      // 后台任务等待扫码/人工接管：直接弹出或聚焦独立 1280×800 浏览器窗口，不遮盖主窗口与总控界面。
      void window.piDesktop.browserPreview({ type: "popout", tabId, open: true });
      return;
    }
    openPreviewTarget({ type: "browser", id: tabId }, tabId);
  }, [openPreviewTarget]);

  const closeBackgroundBrowserTab = useCallback((id: string): void => {
    // 人工显式点击「关闭浏览器」：直接销毁后台 WebContentsView，主进程 handleTabClosed
    // 会同步取消该标签上未完成的自动化操作并清掉顶栏后台浏览器徽标。
    void window.piDesktop.browserPreview({ type: "close", tabId: id });
    setPreview((current) => {
      if (!current) return undefined;
      const remaining = current.tabs.filter((tab) => tab.id !== id);
      if (remaining.length === current.tabs.length) return current;
      if (remaining.length === 0) {
        setPreviewOpened(false);
        return undefined;
      }
      return {
        tabs: remaining,
        activeTabId: nextActivePreviewTabId(current.tabs, remaining.map((tab) => tab.id), current.activeTabId) ?? remaining[0]!.id
      };
    });
    setPreviewEditorStates((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    delete editorSyncedExecutionsRef.current[id];
  }, []);

  /**
   * 批量关闭预览标签（标签右键菜单 / 标签条末端的「标签操作」）。
   * 生命周期口径与单标签关闭完全一致：浏览器标签销毁原生视图、终端标签杀 PTY、
   * SSH 终端杀连接；归属活跃后台自动化会话的浏览器标签只摘除，让主进程把
   * webContents 迁回后台宿主继续跑。一次 setState 收口，避免逐个关闭的中间态。
   */
  function closePreviewTabs(ids: string[]): void {
    if (ids.length === 0) return;
    const closing = new Set(ids);
    const closingTabs = (previewRef.current?.tabs ?? []).filter((tab) => closing.has(tab.id));
    if (closingTabs.length === 0) return;
    let detachedBackgroundBrowser = false;
    // Real removal of a browser tab must destroy its native view; mere tab
    // switching only hides it (see BrowserPreview unmount behavior). Terminal
    // tabs are the same: closing kills the PTY, switching keeps it alive.
    for (const tab of closingTabs) {
      if (tab.target.type === "browser") {
        if (backgroundBrowserSessionsRef.current.some((entry) => entry.tabId === tab.id)) {
          detachedBackgroundBrowser = true;
          continue;
        }
        void window.piDesktop.browserPreview({ type: "close", tabId: tab.id });
      } else if (tab.target.type === "terminal") {
        void window.piDesktop.terminal({ type: "kill", terminalId: tab.id });
      } else if (tab.target.type === "ssh-terminal") {
        void window.piDesktop.ssh({ type: "kill", terminalId: tab.target.terminalId });
      } else if (tab.target.type === "panel-app") {
        void window.piDesktop.galleryDockClose(tab.target.appId);
      }
    }
    setPreview((current) => {
      if (!current) return undefined;
      const remaining = current.tabs.filter((tab) => !closing.has(tab.id));
      if (remaining.length === current.tabs.length) return current;
      if (remaining.length === 0) {
        if (personalModeActive || detachedBackgroundBrowser) setPreviewOpened(false);
        return undefined;
      }
      return {
        tabs: remaining,
        // 关掉别的标签不能把用户从当前内容上踢走；当前标签本身被关掉时优先接右侧邻居。
        activeTabId: nextActivePreviewTabId(current.tabs, remaining.map((tab) => tab.id), current.activeTabId) ?? remaining[0]!.id
      };
    });
    // 编辑器快照与 AI 同步标记按 tab 生命周期回收：关掉的 tab 不应永久占着
    // 一份 markdown 全文 + 冲突状态（长会话里会不断累积）。
    setPreviewEditorStates((current) => {
      if (!ids.some((id) => id in current)) return current;
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    });
    for (const id of ids) delete editorSyncedExecutionsRef.current[id];
  }

  function closePreviewTab(id: string): void {
    closePreviewTabs([id]);
  }

  const openArtifactPreview = useCallback((artifact: Artifact): void => {
    openPreviewTarget({ type: "artifact", artifact });
  }, []);

  /** 在右侧预览侧边栏打开子代理完整记录（原生复用侧栏宽度、多 Tab、全屏与主题/壁纸毛玻璃）。 */
  const openDelegationPreview = useCallback((delegation: DelegationProgress): void => {
    openPreviewTarget({ type: "delegation", delegation });
  }, []);

  function openBrowserPreview(): void {
    openPreviewTarget({ type: "browser", id: `browser-${crypto.randomUUID()}` });
  }

  /** 切到某个已有的预览标签（不新建、不重建 native 视图；面板收起时一并拉开）。 */
  function revealPreviewTab(id: string): void {
    setAutomationCenterOpen(false);
    setPreviewOpened(true);
    setPreview((current) => (current ? { ...current, activeTabId: id } : current));
  }

  /**
   * 找一个可复用的预览标签：优先当前激活的那个，否则最后一个。
   * 终端只认用户自己的（作品启动命令开的标签带 galleryId，那是服务窗口，不是命令行）。
   */
  function findReusablePreviewTab(kind: "browser" | "terminal"): string | undefined {
    const tabs = previewRef.current?.tabs ?? [];
    const activeId = previewRef.current?.activeTabId;
    let fallback: string | undefined;
    for (const tab of tabs) {
      if (kind === "browser" && tab.target.type !== "browser") continue;
      if (kind === "terminal" && (tab.target.type !== "terminal" || tab.target.galleryId)) continue;
      if (tab.id === activeId) return tab.id;
      fallback = tab.id;
    }
    return fallback;
  }

  /**
   * 「打开浏览器」命令 / Ctrl+Shift+B：已有浏览器标签就切过去，没有才新建。
   * 新建的标签带一次性 focusAddress 令牌，面板挂上后聚焦地址栏——按完就能直接输网址。
   */
  function openBrowserTab(): void {
    const existing = findReusablePreviewTab("browser");
    if (existing) {
      revealPreviewTab(existing);
      return;
    }
    openPreviewTarget({ type: "browser", id: `browser-${crypto.randomUUID()}`, focusAddress: Date.now() });
  }

  /** 「打开终端」：同浏览器——已有本地终端就切过去，不抢先挤出一堆 PTY。 */
  function openTerminalTab(): void {
    const existing = findReusablePreviewTab("terminal");
    if (existing) {
      revealPreviewTab(existing);
      return;
    }
    openTerminalPreview();
  }

  /** 打开计划全文预览（内存 markdown，不落盘），供审查面板「查看完整」跳转。 */
  const openPlanPreview = useCallback((detail: string): void => {
    openPreviewTarget({ type: "plan", title: detailTitle(detail), content: detail });
  }, [openPreviewTarget]);

  /** 记忆面板点击原子记忆卡片：直接打开记忆中心并定位该条目。 */
  const openMemoryTopic = useCallback((entry: MemoryEntry): void => {
    openMemoryCenter(entry.id);
  }, [openMemoryCenter]);

  function openTerminalPreview(): void {
    openPreviewTarget({ type: "terminal" }, `terminal-${crypto.randomUUID()}`);
  }

  // 把后定义的 openPreviewTarget 回填给 runGalleryApp（作品开标签靠它）；
  // 在每次提交后同步一次，事件回调触发时必为最新实现。
  useEffect(() => {
    openPreviewTargetRef.current = openPreviewTarget;
  });

  /** 侧边栏 SSH 入口：打开主机管理 tab（固定 id 复用同一 tab，不叠加）。 */
  function openSshPanel(): void {
    openPreviewTarget({ type: "ssh" }, "ssh");
  }

  /** 打开独立 SSH 批量控制台标签（复用固定 id "ssh-batch"，同时更新聚焦目标与视图模式）。 */
  const openSshBatchWorkbench = useCallback((options?: {
    batchId?: string;
    hostId?: string;
    hostIds?: string[];
    viewMode?: "grouped" | "waterfall" | "detail";
    fullscreen?: boolean;
  }): void => {
    const target: PreviewTarget = {
      type: "ssh-batch",
      ...(options?.batchId ? { batchId: options.batchId } : {}),
      ...(options?.hostId ? { hostId: options.hostId } : {}),
      ...(options?.hostIds && options.hostIds.length > 0 ? { initialHostIds: options.hostIds } : {}),
      ...(options?.viewMode ? { viewMode: options.viewMode } : {}),
      focusToken: Date.now()
    };
    openPreviewTarget(target, "ssh-batch");
    updatePreviewTarget("ssh-batch", target);
    if (options?.fullscreen !== undefined) setPreviewFullscreen(options.fullscreen);
  }, [openPreviewTarget, updatePreviewTarget]);

  /** 批量控制台「发给 AI 分析 / 汇总差异」：退出全屏回到分屏并把精简提示填进焦点输入框。 */
  const sendSshBatchToChat = useCallback((prompt: string): void => {
    setPreviewFullscreen(false);
    const targetId = focusedPaneId ?? activeSessionId;
    if (!targetId) return;
    composerBridge.current.get(targetId)?.insertText(prompt);
  }, [focusedPaneId, activeSessionId]);

  // 点击桌面通知等外部入口聚焦会话：收起全屏/弹窗遮罩，并在分屏模式下将焦点或焦点格切到目标会话。
  useEffect(() => {
    if (!sessionFocusSignal) return;
    const targetId = sessionFocusSignal.sessionId;
    dismissSettings();
    setAutomationCenterOpen(false);
    setMemoryCenterOpen(false);
    setContextCenterOpen(false);
    setGalleryWallOpen(false);
    setPaletteOpen(false);
    setSidebarFlyoutOpen(false);
    setPreviewFullscreen(false);
    if (splitTree) {
      const leaves = leafIds(splitTree);
      if (leaves.includes(targetId)) {
        setSplitState((current) => (current.tree ? { tree: current.tree, focusedPane: targetId } : current));
      } else {
        const replaceTarget = focusedPaneId && leaves.includes(focusedPaneId) ? focusedPaneId : leaves[0];
        if (replaceTarget) {
          protectSplitPane(targetId);
          setSplitState((current) => (
            current.tree
              ? { tree: replaceLeaf(current.tree, replaceTarget, { kind: "leaf", sessionId: targetId }), focusedPane: targetId }
              : current
          ));
        }
      }
      setMaximizedPaneId((current) => (current !== undefined && current !== targetId ? undefined : current));
    }
    useDesktopStore.setState({ sessionFocusSignal: undefined });
  }, [sessionFocusSignal, dismissSettings, splitTree, focusedPaneId]);

  // 聊天里的 ssh_batch 卡片「在右侧打开 / 全页差异对比」：直达独立批量控制台标签。
  useEffect(() => {
    if (!sshBatchOpenSignal) return;
    openSshBatchWorkbench({
      batchId: sshBatchOpenSignal.batchId,
      hostId: sshBatchOpenSignal.hostId,
      hostIds: sshBatchOpenSignal.hostIds,
      viewMode: sshBatchOpenSignal.viewMode,
      fullscreen: sshBatchOpenSignal.fullscreen
    });
    useDesktopStore.setState({ sshBatchOpenSignal: undefined });
  }, [sshBatchOpenSignal, openSshBatchWorkbench]);

  // 聊天卡片「交给 AI 排查」：退出全屏并把精简诊断提示填进焦点输入框。
  useEffect(() => {
    if (!sshBatchPromptSignal) return;
    sendSshBatchToChat(sshBatchPromptSignal.prompt);
    useDesktopStore.setState({ sshBatchPromptSignal: undefined });
  }, [sshBatchPromptSignal, sendSshBatchToChat]);

  /** 主机面板点「连接」：新开一个远程终端 tab（连接由 SshTerminalPanel 发起）。 */
  function openSshTerminalHost(host: SshHostSummary, initialPath?: string): void {
    const terminalId = `ssh-${crypto.randomUUID()}`;
    openPreviewTarget({ type: "ssh-terminal", terminalId, hostId: host.id, hostName: host.name, initialPath }, terminalId);
  }

  async function openManualFilePreview(): Promise<void> {
    try {
      const file = await window.piDesktop.choosePreviewFile();
      if (!file) return;
      openPreviewTarget({ type: "file", file, workspace: file.workspace });
    } catch (error) {
      setMessageActionError(error instanceof Error ? error.message : "无法打开预览文件");
    }
  }

  const openFilePreview = useCallback(async (relativePath: string, workspace?: string): Promise<void> => {
    const id = workspace ? `${workspace}::${relativePath}` : relativePath;
    setPreviewOpened(true);
    if (previewRef.current?.tabs.some((tab) => tab.id === id)) {
      setPreview((current) => (current ? { ...current, activeTabId: id } : current));
      return;
    }
    const title = relativePath.split("/").at(-1) ?? relativePath;
    openPreviewTarget({ type: "loading", title, path: relativePath }, id);
    try {
      const file = await window.piDesktop.readWorkspaceFile(relativePath, workspace);
      // 记下文件所属工作区：编辑后必须写回该工作区，而不是当前会话工作区。
      updatePreviewTarget(id, { type: "file", file, workspace: file.workspace ?? workspace });
    } catch (error) {
      updatePreviewTarget(id, { type: "error", title, path: relativePath, message: error instanceof Error ? error.message : "读取文件失败" });
    }
  }, []);

  const openDiffPreview = useCallback((execution: ToolExecution): void => {
    if (!execution.patch) return;
    const path = execution.changedFile?.relativePath;
    openPreviewTarget({ type: "diff", title: path?.split("/").at(-1) ?? `${toolLabel(execution.name)}变更`, path, patch: execution.patch });
  }, []);

  /** 跨工作区原地查看文件 Git Diff（供总控模式回执胶囊 / 抽屉 / 工作台审阅代码改动）。 */
  const openRunFileDiff = useCallback(async (workspace: string, relativePath: string): Promise<void> => {
    const id = `diff::${workspace}::${relativePath}`;
    const title = relativePath.split(/[\\/]/u).at(-1) ?? relativePath;
    setPreviewOpened(true);
    if (previewRef.current?.tabs.some((tab) => tab.id === id)) {
      setPreview((current) => (current ? { ...current, activeTabId: id } : current));
      return;
    }
    openPreviewTarget({ type: "loading", title: `${title} · 变更`, path: relativePath }, id);
    try {
      const result = await window.piDesktop.readWorkspaceFileDiff?.(workspace, relativePath);
      if (result?.patch?.trim()) {
        updatePreviewTarget(id, { type: "diff", title: `${title} · 变更`, path: relativePath, patch: result.patch });
      } else {
        updatePreviewTarget(id, { type: "error", title: `${title} · 变更`, path: relativePath, message: "该文件暂无文本 Diff（可能是二进制文件或无变更差异），请点击文件名直接预览。" });
      }
    } catch (error) {
      updatePreviewTarget(id, { type: "error", title: `${title} · 变更`, path: relativePath, message: error instanceof Error ? error.message : "读取文件变更失败" });
    }
  }, []);

  /** 在内置浏览器标签页打开后台任务显式声明的预览链接。 */
  const openDeliverableUrl = useCallback(async (url: string): Promise<void> => {
    const clean = url.trim();
    if (!/^https?:\/\//iu.test(clean)) return;
    const tabId = `deliverable-url-${crypto.randomUUID()}`;
    const title = clean.replace(/^https?:\/\//iu, "");
    try {
      await window.piDesktop.browserPreview({ type: "tab-meta", tabId, initialUrl: clean });
    } catch {
      // 演示环境或浏览器未初始化时降级直接打开空标签
    }
    openPreviewTarget({ type: "browser", id: tabId, title }, tabId);
  }, []);

  /** 待补齐转写正文的后台任务报告预览标签（key = runId）。 */
  const pendingRunReportsRef = useRef<Map<string, AutomationRunRecord>>(new Map());

  const openRunReportPreview = useCallback((run: AutomationRunRecord): void => {
    const id = `report::${run.id}`;
    const wsName = run.workspace ? (run.workspace.split(/[\\/]/u).filter(Boolean).at(-1) ?? run.workspace) : undefined;
    const subtitle = [run.agentName, wsName ? `工作区：${wsName}` : "", run.worktreeBranch ? `分支：${run.worktreeBranch}` : ""].filter(Boolean).join(" · ");
    setPreviewOpened(true);
    const cached = useDesktopStore.getState().automationTranscripts[run.id];
    const cachedMarkdown = extractRunFinalReportMarkdown(cached?.messages);
    if (cachedMarkdown) {
      pendingRunReportsRef.current.delete(run.id);
      openPreviewTarget({ type: "report", title: `${run.taskName} · 报告`, subtitle, content: cachedMarkdown, workspace: run.workspace, runId: run.id }, id);
      return;
    }
    if (run.sessionId) {
      pendingRunReportsRef.current.set(run.id, run);
      if (run.preview?.trim()) {
        openPreviewTarget({ type: "report", title: `${run.taskName} · 报告`, subtitle, content: `${run.preview.trim()}\n\n> 正在载入完整输出…`, workspace: run.workspace, runId: run.id }, id);
      } else {
        openPreviewTarget({ type: "loading", title: `${run.taskName} · 报告`, path: subtitle || run.taskName }, id);
      }
      void window.piDesktop.send({ type: "automation.run.transcript", runId: run.id }).catch(() => undefined);
      return;
    }
    if (run.preview?.trim()) {
      openPreviewTarget({ type: "report", title: `${run.taskName} · 报告`, subtitle, content: run.preview.trim(), workspace: run.workspace, runId: run.id }, id);
    } else {
      openPreviewTarget({ type: "error", title: `${run.taskName} · 报告`, path: run.taskName, message: "该任务暂无可展示的输出内容。" }, id);
    }
  }, []);

  useEffect(() => {
    if (pendingRunReportsRef.current.size === 0) return;
    for (const [runId, run] of [...pendingRunReportsRef.current.entries()]) {
      const id = `report::${runId}`;
      const wsName = run.workspace ? (run.workspace.split(/[\\/]/u).filter(Boolean).at(-1) ?? run.workspace) : undefined;
      const subtitle = [run.agentName, wsName ? `工作区：${wsName}` : "", run.worktreeBranch ? `分支：${run.worktreeBranch}` : ""].filter(Boolean).join(" · ");
      const transcript = automationTranscripts[runId];
      if (transcript) {
        pendingRunReportsRef.current.delete(runId);
        const markdown = extractRunFinalReportMarkdown(transcript.messages) ?? run.preview?.trim() ?? run.error?.trim();
        if (markdown) {
          updatePreviewTarget(id, { type: "report", title: `${run.taskName} · 报告`, subtitle, content: markdown, workspace: run.workspace, runId });
        } else {
          updatePreviewTarget(id, { type: "error", title: `${run.taskName} · 报告`, path: run.taskName, message: "该任务未产出文本报告内容。" });
        }
        continue;
      }
      const err = automationTranscriptErrors[runId];
      if (err) {
        pendingRunReportsRef.current.delete(runId);
        if (run.preview?.trim()) {
          updatePreviewTarget(id, { type: "report", title: `${run.taskName} · 报告`, subtitle, content: run.preview.trim(), workspace: run.workspace, runId });
        } else {
          updatePreviewTarget(id, { type: "error", title: `${run.taskName} · 报告`, path: run.taskName, message: err });
        }
      }
    }
  }, [automationTranscripts, automationTranscriptErrors]);

  const openLatestReview = useCallback((): void => {
    const executions = useDesktopStore.getState().snapshot.executions;
    for (let index = executions.length - 1; index >= 0; index -= 1) {
      const execution = executions[index];
      if (!execution?.patch) continue;
      openDiffPreview(execution);
      return;
    }
  }, [openDiffPreview]);

  const splitTreeRef = useRef(splitTree);
  splitTreeRef.current = splitTree;
  const sessionSummariesRef = useRef(sessionSummaries);
  sessionSummariesRef.current = sessionSummaries;

  const canSplitFork = !personalModeActive && (!splitTree || paneIds.length < MAX_SPLIT_PANES);

  const handleForkMessage = useCallback((input: {
    sourceSessionId: string;
    message: ChatMessage;
    turnIndex: number;
    delivery: "split" | "switch";
  }): void => {
    const requestId = `fork-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const plainText = input.message.blocks
      .filter((block): block is Extract<ChatMessage["blocks"][number], { type: "text" }> => block.type === "text")
      .map((block) => block.text)
      .join("")
      .trim();
    const currentTree = splitTreeRef.current;
    const wantSplit = input.delivery === "split" && !personalModeActive && (!currentTree || countLeaves(currentTree) < MAX_SPLIT_PANES);
    void (async () => {
      try {
        const result = await requestSessionFork({
          sessionId: input.sourceSessionId,
          targetRole: input.message.role === "user" ? "user" : "assistant",
          ...(input.message.timestamp !== undefined ? { timestamp: input.message.timestamp } : {}),
          ...(plainText ? { text: plainText } : {}),
          ...(input.message.invocations?.length ? { invocations: input.message.invocations } : {}),
          turnIndex: input.turnIndex,
          activate: !wantSplit,
          requestId,
          send: (command) => window.piDesktop.send(command),
          subscribe: (listener) => window.piDesktop.onRuntimeMessage(listener)
        });
        const wsKey = workspaceKey(result.workspace);
        if (wsKey) {
          setMountedWorkspaceGroups((current) => current[wsKey] ? current : { ...current, [wsKey]: true });
          setExpandedWorkspaceGroups((current) => ({ ...current, [wsKey]: true }));
        }
        if (wantSplit) {
          protectSplitPane(result.sessionId);
          setSplitState((current) => ({
            tree: balancedAddPane(current.tree, input.sourceSessionId, result.sessionId),
            focusedPane: result.sessionId
          }));
          setMaximizedPaneId(undefined);
          await window.piDesktop.send({
            type: "session.open",
            path: result.path,
            workspace: result.workspace,
            agentId: result.agentId
          });
        } else {
          if (splitTreeRef.current) {
            protectSplitPane(result.sessionId);
            setSplitState((current) => current.tree
              ? { tree: replaceLeaf(current.tree, input.sourceSessionId, { kind: "leaf", sessionId: result.sessionId }), focusedPane: result.sessionId }
              : current);
          }
          if (personalModeActive) {
            savePersonalSettingsRef.current({ ...(personalSettings ?? { enabled: false }), enabled: false });
          }
        }
        if (input.message.role === "user") {
          void waitAndPrefillForkMessage({
            sessionId: result.sessionId,
            message: input.message,
            getComposer: (id) => composerBridge.current.get(id)
          });
        }
      } catch (error) {
        setMessageActionError(error instanceof Error ? error.message : "分叉会话失败");
      }
    })();
  }, [personalModeActive, personalSettings]);

  const handleOpenForkParent = useCallback((fork: SessionForkInfo, delivery: "switch" | "split"): void => {
    const parentKey = fork.parentSessionPath.trim().replaceAll("\\", "/").toLowerCase();
    const matched = sessionSummariesRef.current.find((item) => (
      item.id === fork.parentSessionId || item.path.trim().replaceAll("\\", "/").toLowerCase() === parentKey
    ));
    const target: SessionSummary = matched ?? {
      id: fork.parentSessionId,
      path: fork.parentSessionPath,
      workspace: activeWorkspace ?? "",
      agentId: activeAgentId,
      title: fork.parentTitle ?? "母会话",
      modifiedAt: fork.forkedAt,
      messageCount: 0
    };
    if (delivery === "split" && !personalModeActive) {
      addSplitPane(target);
      return;
    }
    void openSessionRef.current(target.path, target.workspace, target.id, target.agentId);
  }, [activeAgentId, activeWorkspace, personalModeActive]);

  const handleOpenForkChild = useCallback((child: SessionSummary, delivery: "split" | "switch"): void => {
    if (delivery === "split" && !personalModeActive) {
      addSplitPane(child);
      return;
    }
    void openSessionRef.current(child.path, child.workspace, child.id, child.agentId);
  }, [personalModeActive]);

  /** 分屏格子的渲染器：脱离 sessionSummaries 与 splitTree 依赖，拖分隔条/列表刷新时零连带重渲染。 */
  const renderSplitLeaf = useCallback((leafSessionId: string): ReactNode => {
    const { onFocus, onClose, onToggleMaximize, onNewSession, onRollback } = getPaneCallbacks(leafSessionId);
    return (
      <div className="split-pane" key={leafSessionId} data-pane-active={leafSessionId === focusedPaneId || undefined}>
        <ConversationPane
          sessionId={leafSessionId}
          compact
          focused={leafSessionId === focusedPaneId}
          maximized={leafSessionId === activeMaximizedId}
          showDock={leafSessionId === focusedPaneId}
          onFocus={onFocus}
          onClose={onClose}
          onToggleMaximize={onToggleMaximize}
          onNewSession={onNewSession}
          registerComposerApi={registerComposerApi}
          draftStore={draftStore}
          onOpenArtifact={openArtifactPreview}
          onOpenFile={openFilePreview}
          onOpenDiff={openDiffPreview}
          onOpenPlanDetail={openPlanPreview}
          onOpenMemoryTopic={openMemoryTopic}
          onOpenAutomationWorkbench={openAutomationCenter}
          onOpenMemoryCenter={openMemoryCenter}
          onOpenContextCenter={openContextCenter}
          onOpenTranscript={openDelegationPreview}
          onActionError={setActionError}
          onRollback={onRollback}
          onForkMessage={handleForkMessage}
          canSplitFork={canSplitFork}
          splitPaneIds={paneIdSet}
          onOpenForkParent={handleOpenForkParent}
          onOpenForkChild={handleOpenForkChild}
        />
      </div>
    );
  }, [paneIdSet, focusedPaneId, activeMaximizedId, openArtifactPreview, openFilePreview, openDiffPreview, openPlanPreview, openMemoryTopic, openContextCenter, registerComposerApi, draftStore, setActionError, getPaneCallbacks, handleForkMessage, canSplitFork, handleOpenForkParent, handleOpenForkChild]);

  /** 分隔条拖动：按 split 节点路径更新比例（夹取在 SplitDivider 内完成）。 */
  const handleSplitRatioChange = useCallback((path: readonly number[], ratio: number): void => {
    setSplitState((current) => current.tree ? { ...current, tree: updateRatio(current.tree, path, ratio) } : current);
  }, []);

  // —— Markdown 编辑器状态与 AI 变更智能合并 ——
  const previewEditorStatesRef = useRef(previewEditorStates);
  previewEditorStatesRef.current = previewEditorStates;
  const editorSyncedExecutionsRef = useRef<Record<string, string>>({});
  // 预览标签默认预览态（markdown 文件与记忆主题一致：点开先读，工具栏铅笔进入编辑）。
  const defaultEditorState = (): PreviewEditorState => ({ editing: false, dirty: false, externalConflict: false });
  function getEditorState(tabId: string): PreviewEditorState {
    return previewEditorStates[tabId] ?? defaultEditorState();
  }
  function patchEditorState(tabId: string, patch: Partial<PreviewEditorState>): void {
    setPreviewEditorStates((prev) => ({ ...prev, [tabId]: { ...(prev[tabId] ?? defaultEditorState()), ...patch } }));
  }
  // —— Markdown 编辑器保存管线（乐观快照 + 右上角状态指示器） ——
  // 每次输入即时同步 tab 快照：切 tab/切预览立即显示最新内容，不会短暂回退成旧内容。
  function handleActiveEditorContentChange(tabId: string, content: string): void {
    const tab = previewRef.current?.tabs.find((t) => t.id === tabId);
    if (tab?.target.type !== "file" || tab.target.file.content === content) return;
    updatePreviewTarget(tabId, { type: "file", file: { ...tab.target.file, content }, workspace: tab.target.workspace });
  }
  // 落盘成功后同步快照（内容已乐观同步过，这里补上精确字节数）。
  function handleActiveEditorSaved(tabId: string, content: string): void {
    const tab = previewRef.current?.tabs.find((t) => t.id === tabId);
    if (tab?.target.type !== "file") return;
    updatePreviewTarget(tabId, { type: "file", file: { ...tab.target.file, content, size: new Blob([content]).size }, workspace: tab.target.workspace });
  }
  // 保存状态 → 右上角指示器；“已保存”2.5s 后自动收起，期间重新输入则不收起。
  function handleActiveEditorStatusChange(tabId: string, status: EditorSaveStatus): void {
    patchEditorState(tabId, { saveStatus: status });
    if (status !== "saved") return;
    window.setTimeout(() => {
      setPreviewEditorStates((prev) => {
        const current = prev[tabId];
        if (!current || current.saveStatus !== "saved") return prev;
        return { ...prev, [tabId]: { ...current, saveStatus: "idle" } };
      });
    }, 2500);
  }
  async function reloadEditorFromDisk(tabId: string, relativePath: string): Promise<void> {
    try {
      const tab = previewRef.current?.tabs.find((t) => t.id === tabId);
      const fileWorkspace = tab?.target.type === "file" ? tab.target.workspace : undefined;
      const file = await window.piDesktop.readWorkspaceFile(relativePath, fileWorkspace ?? activeWorkspace);
      updatePreviewTarget(tabId, { type: "file", file, workspace: fileWorkspace ?? file.workspace });
      setPreviewEditorStates((prev) => {
        const prior = prev[tabId] ?? defaultEditorState();
        return { ...prev, [tabId]: { ...prior, remoteReload: { content: file.content ?? "", nonce: (prior.remoteReload?.nonce ?? 0) + 1 }, externalConflict: false, dirty: false } };
      });
    } catch {
      /* 读取失败则保留当前编辑器内容 */
    }
  }
  function handleEditorResolveConflict(tabId: string, choice: "keep-local" | "load-remote"): void {
    const tab = previewRef.current?.tabs.find((t) => t.id === tabId);
    const relativePath = tab?.target.type === "file" ? tab.target.file.relativePath : undefined;
    const executions = useDesktopStore.getState().snapshot.executions;
    const exec = relativePath
      ? [...executions].reverse().find((e) => e.status === "completed" && e.changedFile && e.changedFile.relativePath.toLowerCase() === relativePath.toLowerCase())
      : undefined;
    if (tab && exec) editorSyncedExecutionsRef.current[tab.id] = exec.id;
    if (choice === "load-remote" && relativePath) {
      void reloadEditorFromDisk(tabId, relativePath);
    } else {
      setPreviewEditorStates((prev) => ({ ...prev, [tabId]: { ...(prev[tabId] ?? defaultEditorState()), externalConflict: false } }));
    }
  }
  // 当 edit/write 工具改动了正在预览的 markdown / drawio 文件：本地无未保存改动→自动刷新；
  // 有未保存改动→置冲突提示，等用户在编辑器内选择保留本地或加载 AI 版本。
  // 当本会话新增写入了 .drawio 文件且尚未在侧边栏打开：自动展开右侧预览面板实现实时渲染。
  const autoOpenedDrawioExecutionsRef = useRef<Set<string>>(new Set());
  const autoDrawioSessionRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const executions = useDesktopStore.getState().snapshot.executions;
    // 切换会话或首次挂载：把历史已完成执行记为已处理，避免把旧会话里的 .drawio 弹出来。
    if (autoDrawioSessionRef.current !== activeSessionId) {
      autoDrawioSessionRef.current = activeSessionId;
      autoOpenedDrawioExecutionsRef.current = new Set(
        executions.filter((e) => e.status === "completed").map((e) => e.id)
      );
      return;
    }
    if (!lastChangedExecutionId) return;
    const latestExec = [...executions].reverse().find((e) => e.id === lastChangedExecutionId && e.status === "completed" && e.changedFile);
    if (!latestExec?.changedFile) return;
    const rel = latestExec.changedFile.relativePath;
    const lowerRel = rel.toLowerCase();
    const isDrawio = lowerRel.endsWith(".drawio") || lowerRel.endsWith(".drawio.xml");
    if (isDrawio && !autoOpenedDrawioExecutionsRef.current.has(latestExec.id)) {
      autoOpenedDrawioExecutionsRef.current.add(latestExec.id);
      const alreadyOpen = previewRef.current?.tabs.some(
        (tab) => tab.target.type === "file" && tab.target.file.relativePath.toLowerCase() === lowerRel
      );
      if (!alreadyOpen) {
        void openFilePreview(rel, activeWorkspace);
      }
    }
  }, [lastChangedExecutionId, activeSessionId, activeWorkspace, openFilePreview]);

  useEffect(() => {
    if (!preview) return;
    const executions = useDesktopStore.getState().snapshot.executions;
    for (const tab of preview.tabs) {
      if (tab.target.type !== "file" || (tab.target.file.kind !== "markdown" && tab.target.file.kind !== "drawio")) continue;
      const relativePath = tab.target.file.relativePath.toLowerCase();
      const exec = [...executions].reverse().find((e) => e.status === "completed" && e.changedFile && e.changedFile.relativePath.toLowerCase() === relativePath);
      if (!exec || editorSyncedExecutionsRef.current[tab.id] === exec.id) continue;
      const state = previewEditorStatesRef.current[tab.id] ?? defaultEditorState();
      if (state.dirty) {
        if (!state.externalConflict) patchEditorState(tab.id, { externalConflict: true });
      } else {
        editorSyncedExecutionsRef.current[tab.id] = exec.id;
        void reloadEditorFromDisk(tab.id, tab.target.file.relativePath);
      }
    }
    // 依赖「有新完成的文件改动」这一派生原始值（而不是 executions 数组）：
    // output 逐帧增长不再重跑 effect，真正新增改动时才跑（preview 变化仍需同步）。
  }, [lastChangedExecutionId, preview]);

  // AI 浏览器自动化与预览面板同步：created 把新标签加进面板并激活；
  // automation-started 按 reveal 档位展开面板并切到 AI 正在操作的标签；closed
  // 移除面板标签（native view 已在主进程销毁）。用户手动开/关标签触发同一事件，
  // openPreviewTarget 的去重逻辑保证幂等。reveal 语义（见 lib/browser-reveal）：
  //   - force（bind/switch/截图）：无条件展开+激活；
  //   - when-hidden（navigate，缺省同档）：仅面板未开或标签不在面板时展开——修复
  //     「面板被关/渲染端重载后 AI 持续操作浏览器但面板永远不再自动打开」的缺口，
  //     同时不打扰正在看其他标签的用户（不拉回）。
  useEffect(() => window.piDesktop.onBrowserTabsChanged((event) => {
    if (event.action === "background-sessions") {
      setBackgroundBrowserSessions(event.sessions);
      return;
    }
    if (event.action === "created") {
      // 后台无感浏览器标签创建时不自动弹出侧边预览，避免多助手并行抢屏。
      if (event.background) return;
      openPreviewTarget({ type: "browser", id: event.tabId }, event.tabId);
      return;
    }
    if (event.action === "automation-started") {
      const conditional = event.reveal !== "force";
      if (!conditional || shouldRevealBrowserTab(previewOpenedRef.current, previewRef.current?.tabs.map((tab) => tab.id), event.tabId)) {
        openPreviewTarget({ type: "browser", id: event.tabId }, event.tabId);
      }
      return;
    }
    setPreview((current) => {
      if (!current) return undefined;
      const tabs = current.tabs.filter((tab) => tab.id !== event.tabId);
      if (tabs.length === 0) return undefined;
      const activeTabId = current.activeTabId === event.tabId ? tabs[0]!.id : current.activeTabId;
      return { tabs, activeTabId };
    });
  }), []);

  // AI 发起的 SSH 连接：主进程推 reveal，渲染端自动开/激活对应终端 tab
  //（同 id 重连会重放 scrollback——与人工切回 tab 同一条路径）。命令回显
  // 对用户可见是需求核心，所以 AI 连接必须揭示面板。
  useEffect(() => window.piDesktop.onSshReveal((event) => {
    openPreviewTarget({ type: "ssh-terminal", terminalId: event.terminalId, hostId: event.hostId, hostName: event.hostName }, event.terminalId);
  }), []);

  /**
   * 会话行的右键菜单：工作区分组里的行与顶部「运行中」分区共用同一份，
   * 免得两处菜单口径漂移（分屏/置顶/归档三个动作都靠当前状态判断）。
   */
  function sessionContextItems(item: SessionSummary): ContextMenuItem[] {
    if (sessionView === "archived") {
      return [
        { label: "打开（自动恢复）", onClick: () => void openSession(item.path, item.workspace, item.id, item.agentId) },
        { label: "取消归档", onClick: () => void setSessionsArchived([item.path], false) },
        { label: "删除会话", danger: true, onClick: () => setDeleteSession({ paths: [item.path], title: item.title, mode: "single" }) }
      ];
    }
    const inPane = splitTree ? leafIds(splitTree).includes(item.id) : false;
    const splitDisabled = !activeSessionId || (splitTree ? countLeaves(splitTree) >= MAX_SPLIT_PANES : false);
    return [
      { label: "重命名", onClick: () => { setRenameSession({ path: item.path, title: item.title }); setRenameValue(item.title); } },
      { label: item.pinned ? "取消置顶" : "置顶", onClick: () => { void window.piDesktop.send({ type: "session.pin", path: item.path, pinned: !item.pinned }); } },
      { label: "归档", onClick: () => void setSessionsArchived([item.path], true) },
      { label: inPane ? "已分屏，切换到该格" : "分屏", disabled: !inPane && splitDisabled, onClick: () => addSplitPane(item) },
      ...(item.fork ? [{ label: "与母会话分屏对照", disabled: splitDisabled, onClick: () => handleOpenForkParent(item.fork!, "split") }] : []),
      { label: "删除会话", danger: true, onClick: () => setDeleteSession({ paths: [item.path], title: item.title, mode: "single" }) }
    ];
  }

  /** Personal 模式独立会话行的右键菜单（无分屏项，其余与工作台一致）。 */
  function personalSessionContextItems(item: SessionSummary): ContextMenuItem[] {
    if (sessionView === "archived") {
      return [
        { label: "打开（自动恢复）", onClick: () => void openSession(item.path, item.workspace, item.id, item.agentId) },
        { label: "取消归档", onClick: () => void setSessionsArchived([item.path], false) },
        { label: "删除会话", danger: true, onClick: () => setDeleteSession({ paths: [item.path], title: item.title, mode: "single" }) }
      ];
    }
    return [
      { label: "重命名", onClick: () => { setRenameSession({ path: item.path, title: item.title }); setRenameValue(item.title); } },
      { label: item.pinned ? "取消置顶" : "置顶", onClick: () => { void window.piDesktop.send({ type: "session.pin", path: item.path, pinned: !item.pinned }); } },
      { label: "归档", onClick: () => void setSessionsArchived([item.path], true) },
      { label: "删除会话", danger: true, onClick: () => setDeleteSession({ paths: [item.path], title: item.title, mode: "single" }) }
    ];
  }

  const todayCockpitOpen = automationCenterOpen && automationCenterTab === "today";
  const workbenchInboxOpen = automationCenterOpen && automationCenterTab !== "calendar" && automationCenterTab !== "today";
  const todayBadgeCount = automationAttentionCount + calendarDueTodayCount;
  const todayEntryTitle = (() => {
    const parts: string[] = [];
    if (automationAttentionCount > 0) parts.push(`${automationAttentionCount} 项待拍板`);
    if (calendarDueTodayCount > 0) parts.push(`${calendarDueTodayCount} 条今日到期 Todo`);
    return parts.length > 0
      ? `今日驾驶舱（${parts.join(" · ")} · ${APP_SHORTCUT_LABELS.today}）`
      : `今日驾驶舱（${APP_SHORTCUT_LABELS.today}）`;
  })();

  const personalSidebarInner = (
    <>
      <button
        type="button"
        className={`sidebar-today-entry${todayCockpitOpen ? " active" : ""}`}
        data-control="today-open"
        title={todayEntryTitle}
        aria-label="今日驾驶舱"
        aria-pressed={todayCockpitOpen}
        onClick={() => { setSidebarFlyoutOpen(false); todayCockpitOpen ? closeAutomationCenter() : openAutomationCenter({ tab: "today" }); }}
      >
        <Sun size={15} className="sidebar-today-icon" aria-hidden="true" />
        <span className="sidebar-today-label">今日驾驶舱</span>
        {todayBadgeCount > 0 ? <em className={`sidebar-today-badge${automationAttentionCount > 0 ? " attention" : ""}`}>{todayBadgeCount}</em> : null}
      </button>
      <label className="sidebar-search" data-part="sidebar-search">
        <Search size={14} />
        <input
          ref={personalSearchRef}
          value={personalSidebarQuery}
          placeholder="搜索个人总控会话"
          aria-label="搜索个人总控会话"
          onChange={(event) => setPersonalSidebarQuery(event.target.value)}
        />
      </label>
      <div className="sidebar-section-label session-view-bar">
        <div className="session-view-switch">
          <button
            type="button"
            className={sessionView === "active" ? "active" : ""}
            aria-pressed={sessionView === "active"}
            onClick={() => { setSessionView("active"); setPersonalSidebarQuery(""); setSelectedSessionPaths({}); }}
          >
            全部{personalActiveSessions.length > 0 ? <em>{personalActiveSessions.length}</em> : null}
          </button>
          <button
            type="button"
            className={sessionView === "archived" ? "active" : ""}
            aria-pressed={sessionView === "archived"}
            title={`已归档 ${personalArchivedCount} 个个人总控会话`}
            onClick={() => { setSessionView("archived"); setPersonalSidebarQuery(""); setSelectedSessionPaths({}); }}
          >
            已归档{personalArchivedCount > 0 ? <em>{personalArchivedCount}</em> : null}
          </button>
        </div>
        {sessionView === "archived" && personalArchivedCount > 0 ? (
          <button
            type="button"
            className="session-view-action danger"
            title="清空归档（删除全部已归档的个人总控会话）"
            aria-label="清空归档"
            onClick={() => setDeleteSession({ paths: personalVisibleSessions.map((item) => item.path), title: `全部 ${personalArchivedCount} 个已归档会话`, mode: "bulk" })}
          >
            <Trash2 size={13} />
          </button>
        ) : null}
      </div>
      <nav className="session-list personal-session-list" aria-label="个人总控会话列表">
        <SessionSearchResults
          query={sessionSearch.query}
          hits={personalSearchHits}
          loading={sessionSearch.loading}
          error={sessionSearch.error}
          scanned={sessionSearch.scanned}
          agentNames={personalSearchAgentNames}
          onOpen={(hit) => { setSidebarFlyoutOpen(false); openSearchHit(hit); }}
        />
        {personalVisibleSessions.length === 0 ? (
          sessionSearch.loading || personalSearchHits.length > 0 ? null : (
            <div className="session-list-empty">
              {sessionView === "archived"
                ? "暂无归档会话"
                : personalSidebarQuery.trim()
                  ? "暂无匹配会话"
                  : "暂无会话，点击下方新建"}
            </div>
          )
        ) : (() => {
          const renderPersonalSessionRow = (item: SessionSummary, roleOverride?: "main" | "side" | "past-main") => {
            const rowActive = item.id === activeSessionId;
            const role = roleOverride ?? classifyPersonalSessionRole(item, personalSettings?.mainSessionPath);
            const isMainBound = role === "main";
            const directAgentId = item.origin?.kind === "personal" ? item.origin.directAgentId : undefined;
            const directAgentName = directAgentId ? agentNames[directAgentId] : undefined;
            const dateText = formatSessionListTime(item.modifiedAt);
            const fullDateText = formatFullDateTime(item.modifiedAt);
            return (
              <button
                key={item.path}
                type="button"
                className={rowActive ? "active" : ""}
                data-row-kind="session"
                data-row-active={rowActive || undefined}
                title={isMainBound ? `${item.title}（当前共享主线）` : role === "side" ? `${item.title}（临时支线）` : `${item.title}（过往主线）`}
                onClick={() => {
                  setSidebarFlyoutOpen(false);
                  void openSession(item.path, item.workspace, item.id, item.agentId);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setContextMenu({ x: event.clientX, y: event.clientY, items: personalSessionContextItems(item) });
                }}
              >
                {openingSession && sameSessionPath(openingSession.path, item.path)
                  ? <LoaderCircle size={14} className="spinning" />
                  : item.runStatus === "running"
                    ? <i className="session-status-dot running" aria-hidden />
                    : role === "side"
                      ? <GitBranch size={14} />
                      : <MessageCircle size={14} />}
                <span>
                  <span className="session-item-heading">
                    <strong>{item.title}</strong>
                    {isMainBound ? <span className="personal-main-badge" title="当前共享主线（桌面与外部单一 Bot 共用）">主线</span> : null}
                    {!isMainBound && directAgentName ? <span className="personal-side-badge" title={`与专职助手「${directAgentName}」的专属支线`}>@{directAgentName}</span> : null}
                  </span>
                  <small title={fullDateText || undefined}>{item.messageCount > 0 ? `${dateText} · ${item.messageCount} 条` : dateText}</small>
                </span>
                {(item.runStatus && item.runStatus !== "running") || item.pinned || item.archived ? (
                  <div className="session-item-meta">
                    {item.runStatus && item.runStatus !== "running" ? (
                      <i className={`session-status-dot ${item.runStatus}`} title={sessionRunStatusLabels[item.runStatus]} aria-label={sessionRunStatusLabels[item.runStatus]!} />
                    ) : null}
                    {item.pinned ? <Pin size={11} className="session-pin-indicator" /> : null}
                    {item.archived ? <Archive size={11} className="session-archive-indicator" /> : null}
                  </div>
                ) : null}
              </button>
            );
          };

          if (sessionView !== "active" || personalSidebarQuery.trim()) {
            return personalVisibleSessions.map((item) => renderPersonalSessionRow(item));
          }

          const { main, side, pastMain } = personalPartitionedSessions;
          const pastExpanded = personalPastMainOpen || pastMain.some((item) => item.id === activeSessionId);
          return (
            <>
              <div className="personal-session-section">
                <div className="personal-session-section-head">
                  <span>当前主线</span>
                  <button
                    type="button"
                    className="personal-section-action"
                    title="开启一条全新的共享主线（相当于 /new，桌面与手机同步切换）"
                    onClick={startNewPersonalMainSession}
                  >
                    <RefreshCw size={11} />
                    <span>/new</span>
                  </button>
                </div>
                {main.length > 0 ? main.map((item) => renderPersonalSessionRow(item, "main")) : (
                  <div className="personal-session-section-empty">发送消息或点 /new 建立主线</div>
                )}
              </div>
              {side.length > 0 && (
                <div className="personal-session-section">
                  <div className="personal-session-section-head">
                    <span>临时支线 ({side.length})</span>
                  </div>
                  {side.map((item) => renderPersonalSessionRow(item, "side"))}
                </div>
              )}
              {pastMain.length > 0 && (
                <div className="personal-session-section">
                  <button
                    type="button"
                    className="personal-session-section-toggle"
                    aria-expanded={pastExpanded}
                    onClick={() => setPersonalPastMainOpen((prev) => !prev)}
                  >
                    {pastExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <History size={11} />
                    <span>过往主线 ({pastMain.length})</span>
                  </button>
                  {pastExpanded && pastMain.map((item) => renderPersonalSessionRow(item, "past-main"))}
                </div>
              )}
            </>
          );
        })()}
      </nav>
      <button
        className="new-session-button"
        data-control="new-session"
        type="button"
        title={`新建独立临时支线对话（不影响当前主线与手机同步 · ${APP_SHORTCUT_LABELS["new-session"]}）`}
        onClick={createNewPersonalSession}
      >
        <MessageSquarePlus size={16} />
        新建支线对话
      </button>
      <button
        className={`automation-nav-button${workbenchInboxOpen ? " active" : ""}`}
        data-control="automation-open"
        type="button"
        title={automationRunningCount > 0 ? `任务工作台（${automationRunningCount} 个运行中）` : "任务工作台（派发与定时调度）"}
        aria-label="任务工作台"
        aria-pressed={workbenchInboxOpen}
        onClick={() => { setSidebarFlyoutOpen(false); workbenchInboxOpen ? closeAutomationCenter() : openAutomationCenter("overview"); }}
      >
        <Zap size={15} />
        <span>任务工作台</span>
        {automationRunningCount > 0 ? <em className="automation-nav-badge running">{automationRunningCount}</em> : automationAttentionCount > 0 ? <em className="automation-nav-badge attention">{automationAttentionCount}</em> : null}
      </button>
      <button
        className={`automation-nav-button${automationCenterOpen && automationCenterTab === "calendar" ? " active" : ""}`}
        data-control="calendar-open"
        type="button"
        title={calendarDueTodayCount > 0 ? `日历与个人待办（今日到期 ${calendarDueTodayCount} 条）` : "日历与个人待办"}
        aria-label="日历与个人待办"
        aria-pressed={automationCenterOpen && automationCenterTab === "calendar"}
        onClick={() => { setSidebarFlyoutOpen(false); automationCenterOpen && automationCenterTab === "calendar" ? closeAutomationCenter() : openAutomationCenter("calendar"); }}
      >
        <CalendarDays size={15} />
        <span>日历待办</span>
        {calendarDueTodayCount > 0 ? <em className="automation-nav-badge attention">{calendarDueTodayCount}</em> : null}
      </button>
      <div className="sidebar-footer">
        <button type="button" data-control="settings" onClick={() => { setSidebarFlyoutOpen(false); openSettings(); }}>
          <Settings size={16} />
          设置
        </button>
        <span className={`runtime-indicator${runtimeBusy ? " busy" : ""}`}><i />{runtimeStatus}</span>
      </div>
    </>
  );

  const openGroupNewSession = useCallback(async (groupId: string): Promise<void> => {
    try {
      await window.piDesktop.send({ type: "workspace.group.newSession", groupId });
      setSidebarFlyoutOpen(false);
    } catch (error) {
      setMessageActionError(error instanceof Error ? error.message : "新建分组会话失败");
    }
  }, []);

  const assignWorkspaceGroup = useCallback(async (wsPath: string, targetGroupId: string | undefined): Promise<void> => {
    try {
      await window.piDesktop.send({ type: "workspace.group.assign", workspace: wsPath, ...(targetGroupId ? { groupId: targetGroupId } : {}) });
    } catch (error) {
      setMessageActionError(error instanceof Error ? error.message : "更新工作区分组失败");
    }
  }, []);

  const activeBrowsingGroup = browsingGroupId
    ? workspaceGroups.find((g) => g.id === browsingGroupId)
    : findGroupForWorkspace(workspaceGroups, browsingWorkspace)?.group;

  const renderSessionRow = (item: SessionSummary, depth: 0 | 1 | 2): ReactNode => {
    const inPane = splitTree ? leafIds(splitTree).includes(item.id) : false;
    const rowActive = item.id === activeSessionId || inPane;
    const rowSelected = sessionMultiSelect && Boolean(selectedSessionPaths[item.path]);
    const agentName = agentNames[item.agentId] ?? "已归档助手";
    const forkTitle = item.fork
      ? `（分支自「${item.fork.parentTitle || "母会话"}」${item.fork.fromTurnIndex ? ` · 第 ${item.fork.fromTurnIndex} 轮` : ""}）`
      : "";
    const rowClass = `${rowActive ? "active" : ""}${rowSelected ? " selected" : ""}${depth > 0 ? " session-item-branch" : ""}${depth >= 2 ? " session-item-branch-deep" : ""}`.trim();
    return <button
      className={rowClass}
      type="button"
      key={item.path}
      title={sessionMultiSelect ? (rowSelected ? `取消选择：${item.title}` : `选择：${item.title}`) : `${item.title} · ${agentName}${forkTitle}`}
      data-row-kind="session"
      data-row-active={rowActive || undefined}
      onClick={() => {
        if (sessionMultiSelect) { setSelectedSessionPaths((current) => toggleSessionSelection(current, item.path)); return; }
        void openSession(item.path, item.workspace, item.id, item.agentId);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        setContextMenu({ x: event.clientX, y: event.clientY, items: sessionContextItems(item) });
      }}
    >
      {openingSession && sameSessionPath(openingSession.path, item.path) ? <LoaderCircle size={14} className="spinning" /> : sessionMultiSelect ? (rowSelected ? <CheckCircle2 size={14} /> : <Circle size={14} />) : item.fork ? <GitBranch size={14} className="session-branch-icon" /> : <MessageCircle size={14} />}
      <span>
        <span className="session-item-heading"><strong>{item.title}</strong><span className="session-agent-badge" title={`助手：${agentName}`}>{agentName}</span></span>
        <small title={formatFullDateTime(item.modifiedAt) || undefined}>{formatSessionListTime(item.modifiedAt)}</small>
      </span>
      {(() => { const automationOrigin = isAutomationSessionSummary(item); if (!(item.runStatus || item.pinned || item.archived || automationSessionIds.has(item.id) || automationOrigin)) return null; return <div className="session-item-meta">{item.runStatus && <i className={`session-status-dot ${item.runStatus}`} title={sessionRunStatusLabels[item.runStatus]} aria-label={sessionRunStatusLabels[item.runStatus]!} />}{automationOrigin && <span className="session-automation-origin" title="自动化运行会话" aria-label="自动化运行会话"><Zap size={11} /></span>}{automationSessionIds.has(item.id) && <span className="session-automation-indicator" title="有定时任务" aria-label="有定时任务"><Clock size={11} /></span>}{item.pinned && <Pin size={11} className="session-pin-indicator" />}{item.archived && <Archive size={11} className="session-archive-indicator" />}</div>; })()}
    </button>;
  };

  const renderWorkspaceGroupRow = (group: SessionWorkspaceGroup, ownerGroup?: WorkspaceGroup): ReactNode => {
    const collapsed = expandedWorkspaceGroups[group.key] !== true;
    const workspaceName = workspaceDisplayLabel(group.workspace, workspacePaths);
    const groupMissing = group.missing === true || group.sessions.some((item) => item.workspaceMissing === true);
    const allGroupSessions = sessionsByWorkspaceKey.get(group.key) ?? [];
    const groupActive = activeWorkspace !== undefined && workspaceKey(group.workspace) === workspaceKey(activeWorkspace);
    const groupAssignItems: ContextMenuItem[] = [
      ...(ownerGroup
        ? [{ label: `移出分组「${ownerGroup.name}」`, onClick: () => void assignWorkspaceGroup(group.workspace, undefined) }]
        : []),
      ...workspaceGroups
        .filter((candidate) => candidate.id !== ownerGroup?.id)
        .map((candidate) => ({
          label: `移入分组「${candidate.name}」`,
          onClick: () => void assignWorkspaceGroup(group.workspace, candidate.id)
        })),
      { label: "新建分组并移入…", onClick: () => setGroupModalState({ initialWorkspaces: [group.workspace] }) }
    ];
    return (
      <section className={`session-workspace-group${ownerGroup ? " in-group" : ""}`} key={group.key}>
        <div className="session-workspace-heading" data-row-kind="workspace" data-row-active={groupActive || undefined} data-row-expanded={!collapsed || undefined} title={group.workspace} onContextMenu={(event) => { event.preventDefault(); setContextMenu({ x: event.clientX, y: event.clientY, items: [
          { label: "打开文件目录", onClick: () => { setBrowsingGroupId(ownerGroup?.id); setBrowsingWorkspace(group.workspace); setTreeRefreshSignal(0); setSidebarView("files"); } },
          ...groupAssignItems,
          { label: "从列表移除", onClick: () => { void window.piDesktop.send({ type: "workspace.forget", path: group.workspace }).catch((error: unknown) => setMessageActionError(error instanceof Error ? error.message : "移除工作区失败")); } },
          ...(allGroupSessions.length > 0 ? [{ label: "删除此工作区全部会话…", danger: true, onClick: () => setDeleteWorkspace({ workspace: group.workspace, name: workspaceName, paths: allGroupSessions.map((item) => item.path), runningCount: allGroupSessions.filter((item) => item.runStatus === "running").length }) }] : [])
        ] }); }}>
          <button
            className="session-workspace-toggle"
            type="button"
            title={group.workspace}
            aria-expanded={!collapsed}
            onClick={() => {
              if (collapsed) setMountedWorkspaceGroups((current) => current[group.key] ? current : { ...current, [group.key]: true });
              setExpandedWorkspaceGroups((current) => ({ ...current, [group.key]: collapsed }));
            }}
          >
            <Folder size={15} />
            <span><strong>{workspaceName}</strong></span>
            {groupMissing ? <span className="session-workspace-missing" title={`目录不存在：${group.workspace}`}>目录不存在</span> : null}
            {hasRunningSession(group.sessions) ? <i className="session-status-dot running session-workspace-running" title="本工作区有话题正在运行" aria-label="本工作区有话题正在运行" /> : null}
            <em>{group.sessions.length}</em>
            <ChevronDown size={14} className={collapsed ? "collapsed" : ""} />
          </button>
          <button
            className="session-workspace-files-button"
            type="button"
            title={`查看 ${workspaceName} 文件`}
            aria-label={`查看 ${workspaceName} 文件`}
            onClick={() => { setBrowsingGroupId(ownerGroup?.id); setBrowsingWorkspace(group.workspace); setTreeRefreshSignal(0); setSidebarView("files"); }}
          >
            <FolderTree size={14} />
          </button>
          {sessionView === "active" ? <button
            className="session-workspace-new-button"
            type="button"
            title={groupMissing ? `目录不存在，无法在 ${workspaceName} 中新建话题` : `在 ${workspaceName} 中新建话题`}
            aria-label={groupMissing ? `目录不存在，无法在 ${workspaceName} 中新建话题` : `在 ${workspaceName} 中新建话题`}
            disabled={groupMissing}
            onClick={() => void createNewSession(group.workspace)}
          >
            <SquarePen size={14} />
          </button> : null}
        </div>
        <div className={`session-workspace-items${collapsed ? " collapsed" : ""}`}>
          <div className="session-workspace-items-inner">
          {group.sessions.length === 0
            ? <div className="session-workspace-empty">{groupMissing ? "工作区目录不存在" : sessionView === "archived" ? "本工作区暂无归档话题" : "暂无话题，点击右上角新建"}</div>
            : !mountedWorkspaceGroups[group.key] && collapsed
              ? null
              : orderWorkspaceSessionsTree(group.sessions).map(({ session: item, depth }) => renderSessionRow(item, depth))}
          </div>
        </div>
      </section>
    );
  };

  const sidebarInner = (
    <>
      {sidebarView === "files" ? (
        <>
          <div className="workspace-tree-header">
            <button type="button" className="workspace-tree-back" onClick={() => { setSidebarView("topics"); setBrowsingGroupId(undefined); }}><ChevronLeft size={14} />返回</button>
            <span title={browsingWorkspace}>
              {activeBrowsingGroup && findGroupByHomeWorkspace(workspaceGroups, browsingWorkspace)?.id === activeBrowsingGroup.id
                ? `${activeBrowsingGroup.name} · 分组目录`
                : (browsingWorkspace ? (browsingWorkspace.split(/[\\/]/u).at(-1) ?? browsingWorkspace) : "工作区文件")}
            </span>
            <button type="button" className="workspace-tree-refresh" title="刷新文件列表" aria-label="刷新文件列表" onClick={() => setTreeRefreshSignal((signal) => signal + 1)}><RefreshCw size={13} /></button>
          </div>
          {activeBrowsingGroup && (activeBrowsingGroup.workspaces.length > 0 || activeBrowsingGroup.homeWorkspace) ? (
            <div className="workspace-tree-group-switcher">
              <Layers size={13} aria-hidden="true" />
              <select
                aria-label={`切换「${activeBrowsingGroup.name}」组内工作区`}
                value={browsingWorkspace}
                onChange={(event) => { setBrowsingWorkspace(event.target.value); setTreeRefreshSignal((signal) => signal + 1); }}
              >
                {activeBrowsingGroup.workspaces.map((memberPath) => (
                  <option key={memberPath} value={memberPath}>
                    {workspaceDisplayLabel(memberPath, workspacePaths)}
                  </option>
                ))}
                {activeBrowsingGroup.homeWorkspace ? (
                  <option value={activeBrowsingGroup.homeWorkspace}>
                    分组主目录（{activeBrowsingGroup.name}）
                  </option>
                ) : null}
              </select>
            </div>
          ) : null}
          {browsingWorkspace
            ? <WorkspaceTree key={browsingWorkspace} workspace={browsingWorkspace} onOpenFile={(relativePath) => openFilePreview(relativePath, browsingWorkspace)} onAddToChat={(relativePath) => void addFileToChat(relativePath, browsingWorkspace)} onPublish={(relativePath, name, kind) => openGalleryDraft({ path: relativePath, title: name, kind: kind === "directory" ? "server" : "file" })} onError={(message) => setMessageActionError(message)} refreshSignal={treeRefreshSignal} />
            : <div className="session-list-empty">请从话题列表选择工作区</div>}
        </>
      ) : (
        <>
          <button
            type="button"
            className={`sidebar-today-entry${todayCockpitOpen ? " active" : ""}`}
            data-control="today-open"
            title={todayEntryTitle}
            aria-label="今日驾驶舱"
            aria-pressed={todayCockpitOpen}
            onClick={() => { setSidebarFlyoutOpen(false); todayCockpitOpen ? closeAutomationCenter() : openAutomationCenter({ tab: "today" }); }}
          >
            <Sun size={15} className="sidebar-today-icon" aria-hidden="true" />
            <span className="sidebar-today-label">今日驾驶舱</span>
            {todayBadgeCount > 0 ? <em className={`sidebar-today-badge${automationAttentionCount > 0 ? " attention" : ""}`}>{todayBadgeCount}</em> : null}
          </button>
          <div className="sidebar-tabs" data-part="sidebar-tabs" role="tablist" aria-label="侧栏视图">
            <button type="button" role="tab" data-control="sidebar-tab-agents" aria-selected={sidebarTab === "agents"} className={sidebarTab === "agents" ? "active" : ""} onClick={() => { setSidebarTab("agents"); setSidebarQuery(""); }}><Users size={14} />助手<span>{settings.agents.filter((agent) => !agent.archived).length}</span></button>
            <button type="button" role="tab" data-control="sidebar-tab-topics" aria-selected={sidebarTab === "topics"} className={sidebarTab === "topics" ? "active" : ""} onClick={() => { setSidebarTab("topics"); setSidebarQuery(""); }}><Folder size={14} />工作区<span>{workspaceCount}</span></button>
          </div>
          <label className="sidebar-search" data-part="sidebar-search"><Search size={14} /><input ref={sidebarSearchRef} value={sidebarQuery} placeholder={sidebarTab === "agents" ? "搜索助手" : "搜索工作区或话题"} aria-label={sidebarTab === "agents" ? "搜索助手" : "搜索工作区或话题"} onChange={(event) => setSidebarQuery(event.target.value)} /></label>
          {sidebarTab === "agents" ? (
            <div className="sidebar-section-label">角色</div>
          ) : sessionMultiSelect ? (
            // 多选操作条：替掉 label 那一行（不新增行高，列表不跳）。
            <div className="session-selection-bar">
              <span className="session-selection-count" title={`已选 ${selectedPaths.length} 个会话`}>已选 {selectedPaths.length}</span>
              <div className="session-selection-actions">
                <button type="button" className="session-selection-action" disabled={selectedPaths.length === 0} title={sessionView === "archived" ? "恢复选中会话" : "归档选中会话"} aria-label={sessionView === "archived" ? "恢复选中会话" : "归档选中会话"} onClick={() => void archiveSelectedSessions()}>
                  {sessionView === "archived" ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                </button>
                <button type="button" className="session-selection-action danger" disabled={selectedPaths.length === 0} title="删除选中会话" aria-label="删除选中会话" onClick={() => setDeleteSession({ paths: selectedPaths, title: `${selectedPaths.length} 个会话`, mode: "bulk" })}>
                  <Trash2 size={13} />
                </button>
                <button type="button" className="session-selection-action" title="全选当前列表" aria-label="全选" onClick={() => setSelectedSessionPaths(selectSessionPaths(sessionGroups.flatMap((group) => group.sessions.map((item) => item.path))))}><ListChecks size={13} /></button>
                <button type="button" className="session-selection-action" title="退出多选" aria-label="退出多选" onClick={() => { setSessionMultiSelect(false); setSelectedSessionPaths({}); }}><X size={13} /></button>
              </div>
            </div>
          ) : (
            <div className="sidebar-section-label session-view-bar">
              <div className="session-view-switch">
                <button type="button" className={sessionView === "active" ? "active" : ""} aria-pressed={sessionView === "active"} onClick={() => { setSessionView("active"); setSidebarQuery(""); setSelectedSessionPaths({}); }}>全部</button>
                <button type="button" className={sessionView === "archived" ? "active" : ""} aria-pressed={sessionView === "archived"} title={`已归档 ${archivedCount} 个会话`} onClick={() => { setSessionView("archived"); setSidebarQuery(""); setSelectedSessionPaths({}); }}>已归档{archivedCount > 0 ? <em>{archivedCount}</em> : null}</button>
              </div>
              {sessionView === "active" ? <button type="button" className="session-view-action" title="新建工作区分组（聚合多个微服务工程共享记忆、资源与读写边界）" aria-label="新建工作区分组" onClick={() => setGroupModalState({})}><FolderPlus size={13} /></button> : null}
              <button type="button" className="session-view-action" title="多选：批量归档 / 恢复 / 删除" aria-label="多选" onClick={() => setSessionMultiSelect(true)}><ListChecks size={13} /></button>
              {sessionView === "archived" && archivedCount > 0
                ? <button type="button" className="session-view-action danger" title="清空归档（删除全部已归档会话）" aria-label="清空归档" onClick={() => setDeleteSession({ paths: visibleSessions.map((item) => item.path), title: `全部 ${archivedCount} 个已归档会话`, mode: "bulk" })}><Trash2 size={13} /></button>
                : null}
            </div>
          )}
          {sidebarTab === "agents" ? <nav className="agent-list" aria-label="助手列表">
            {visibleAgents.map((agent) => <button className={agent.id === activeAgentId ? "active" : ""} type="button" key={agent.id} data-row-kind="agent" data-row-active={agent.id === activeAgentId || undefined} onClick={() => {
              // 只发命令、等 snapshot.agentId 回推（不再本地乐观写 currentAgentId）。
              // 主动切助手时清空检索结果，避免旧助手命中留在新助手上方。
              if (agent.id !== activeAgentId) useDesktopStore.setState({ sessionSearch: { query: "", loading: false, hits: [] } });
              void window.piDesktop.send({ type: "agent.select", agentId: agent.id });
            }}><AgentAvatar name={agent.name} avatar={agent.avatar} className="agent-list-icon" /><span><strong>{agent.name}</strong><small>{agent.description || "未填写说明"}</small></span></button>)}
          </nav> : <nav className="session-list" aria-label="话题列表">
            <SessionSearchResults
              query={sessionSearch.query}
              hits={workbenchSearchHits}
              loading={sessionSearch.loading}
              error={sessionSearch.error}
              scanned={sessionSearch.scanned}
              agentNames={agentNames}
              onOpen={openSearchHit}
            />
            {/* 运行中（跨工作区）：分组默认折叠，别的工作区里正在跑的会话在分组里根本
                看不见，切过去得先翻分组。这里摊平成一条清单放在所有分组之上，点一下就
                切过去；同一会话在所属分组里照旧保留（两处点的是同一条记录）。 */}
            {sessionView === "active" && listedRunningSessions.length > 0 ? (
              <section className="session-running-group" aria-label={`运行中的话题 ${listedRunningSessions.length} 个`}>
                <div className="session-running-heading">
                  <i className="session-status-dot running" aria-hidden />
                  <strong>运行中</strong>
                  <em>{listedRunningSessions.length}</em>
                </div>
                <div className="session-running-items">
                  {listedRunningSessions.map((item) => {
                    const inPane = splitTree ? leafIds(splitTree).includes(item.id) : false;
                    const rowActive = item.id === activeSessionId || inPane;
                    const rowSelected = sessionMultiSelect && Boolean(selectedSessionPaths[item.path]);
                    const agentName = agentNames[item.agentId] ?? "已归档助手";
                    const where = labelForSessionWorkspace(item.workspace);
                    return <button
                      className={`${rowActive ? "active" : ""}${rowSelected ? " selected" : ""}`}
                      type="button"
                      key={item.path}
                      data-row-kind="session"
                      data-row-active={rowActive || undefined}
                      title={sessionMultiSelect ? (rowSelected ? `取消选择：${item.title}` : `选择：${item.title}`) : `${item.title} · ${where} · ${agentName}`}
                      aria-label={`切换到运行中的话题：${item.title}（${where}）`}
                      onClick={() => {
                        if (sessionMultiSelect) { setSelectedSessionPaths((current) => toggleSessionSelection(current, item.path)); return; }
                        void openSession(item.path, item.workspace, item.id, item.agentId);
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setContextMenu({ x: event.clientX, y: event.clientY, items: sessionContextItems(item) });
                      }}
                    >
                      {openingSession && sameSessionPath(openingSession.path, item.path) ? <LoaderCircle size={14} className="spinning" /> : <i className="session-status-dot running" aria-hidden />}
                      <span>
                        <span className="session-item-heading">{isAutomationSessionSummary(item) && <span className="session-automation-origin" title="后台自动化/派发任务"><Zap size={11} /></span>}<strong>{item.title}</strong></span>
                        {/* 第二行只放**工作区**：这是用户要选的那一条信息（助手名在 title 里），
                            挤上「· 默认助手」会把工作区名截掉一半，那正是这个分区存在的意义。 */}
                        <small className="session-running-where" title={`${where} · ${agentName}`}>{where}</small>
                      </span>
                    </button>;
                  })}
                </div>
              </section>
            ) : null}
            {/* 「已完成」分区（跨工作区，2026-11-13）：回合已结束后**保留**在顶部，不必
                切回原工作区翻分组才找得到。默认展开（无折叠状态）；激活会话与分屏格子
                已在眼前，由数据层排除（见 collectRecentCompletedSessions）。 */}
            {sessionView === "active" && listedRecentCompletedSessions.length > 0 ? (
              <section className="session-recent-group" aria-label={`已完成的话题 ${listedRecentCompletedSessions.length} 个`}>
                <div className="session-recent-heading">
                  <CheckCircle2 size={11} className="session-recent-icon" aria-hidden />
                  <strong>已完成</strong>
                  <em>{listedRecentCompletedSessions.length}</em>
                </div>
                <div className="session-recent-items">
                  {listedRecentCompletedSessions.map((item) => {
                    const rowSelected = sessionMultiSelect && Boolean(selectedSessionPaths[item.path]);
                    const agentName = agentNames[item.agentId] ?? "已归档助手";
                    const where = labelForSessionWorkspace(item.workspace);
                    // 结局影响状态点颜色（成功绿 / 失败红 / 中止灰）；记录缺失时按成功渲染。
                    const outcome = item.completedOutcome ?? "completed";
                    const outcomeLabel = sessionRunStatusLabels[outcome];
                    const completedLabel = item.completedAt
                      ? new Date(item.completedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
                      : "";
                    return <button
                      className={rowSelected ? "selected" : ""}
                      type="button"
                      key={item.path}
                      data-row-kind="session"
                      title={sessionMultiSelect ? (rowSelected ? `取消选择：${item.title}` : `选择：${item.title}`) : `${item.title} · ${where} · ${agentName}${completedLabel ? ` · 完成于 ${completedLabel}` : ""}`}
                      aria-label={`切换到已完成的话题：${item.title}（${where}，${outcomeLabel}）`}
                      onClick={() => {
                        if (sessionMultiSelect) { setSelectedSessionPaths((current) => toggleSessionSelection(current, item.path)); return; }
                        void openSession(item.path, item.workspace, item.id, item.agentId);
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setContextMenu({ x: event.clientX, y: event.clientY, items: sessionContextItems(item) });
                      }}
                    >
                      <i className={`session-status-dot ${outcome}`} title={outcomeLabel} aria-hidden />
                      <span>
                        <span className="session-item-heading"><strong>{item.title}</strong></span>
                        {/* 与「运行中」同口径：第二行只放工作区（助手名与完成时间在 title 里）。 */}
                        <small className="session-running-where" title={`${where} · ${agentName}`}>{where}</small>
                      </span>
                    </button>;
                  })}
                </div>
              </section>
            ) : null}
            {sidebarWorkspaceLayout.groupedSections.length === 0 && sidebarWorkspaceLayout.ungroupedWorkspaces.length === 0
              ? (sessionSearch.loading || sessionSearch.hits.length > 0 ? null : <div className="session-list-empty">{sessionView === "archived" ? "暂无归档话题" : "暂无匹配话题"}</div>)
              : <>
                {sidebarWorkspaceLayout.groupedSections.map((section) => {
                  const { group } = section;
                  const collapsed = collapsedGroupSections[group.id] === true;
                  const isHomeActive = Boolean(
                    activeWorkspace && group.homeWorkspace && normalizeWorkspaceGroupPathKey(activeWorkspace) === normalizeWorkspaceGroupPathKey(group.homeWorkspace)
                  );
                  return (
                    <section className="workspace-group-section" key={group.id}>
                      <div
                        className={`workspace-group-section-head${isHomeActive ? " active" : ""}`}
                        title={group.note ? `${group.name}：${group.note}` : `${group.name}（${group.workspaces.length} 个工作区）`}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          setContextMenu({
                            x: event.clientX,
                            y: event.clientY,
                            items: [
                              { label: `新建「${group.name}」分组级会话`, onClick: () => void openGroupNewSession(group.id) },
                              {
                                label: "查看组内文件",
                                onClick: () => {
                                  const firstTarget = group.workspaces[0] ?? group.homeWorkspace;
                                  if (!firstTarget) return;
                                  setBrowsingGroupId(group.id);
                                  setBrowsingWorkspace(firstTarget);
                                  setTreeRefreshSignal(0);
                                  setSidebarView("files");
                                }
                              },
                              { label: "编辑分组与成员…", onClick: () => setGroupModalState({ group }) },
                              {
                                label: "解散分组…",
                                danger: true,
                                onClick: () => setGroupModalState({ group })
                              }
                            ]
                          });
                        }}
                      >
                        <button
                          type="button"
                          className="workspace-group-section-toggle"
                          aria-expanded={!collapsed}
                          onClick={() => setCollapsedGroupSections((current) => ({ ...current, [group.id]: !collapsed }))}
                        >
                          <Layers size={14} className="workspace-group-section-icon" />
                          <span className="workspace-group-section-name"><strong>{group.name}</strong></span>
                          {section.hasRunning ? <i className="session-status-dot running session-workspace-running" title="本分组有话题正在运行" aria-label="本分组有话题正在运行" /> : null}
                          <em title={`${group.workspaces.length} 个成员工作区，${section.totalSessions} 个话题`}>{group.workspaces.length}仓</em>
                          <ChevronDown size={13} className={collapsed ? "collapsed" : ""} />
                        </button>
                        <button
                          type="button"
                          className="session-workspace-files-button"
                          title={`查看「${group.name}」组内文件`}
                          aria-label={`查看「${group.name}」组内文件`}
                          disabled={group.workspaces.length === 0 && !group.homeWorkspace}
                          onClick={() => {
                            const firstTarget = group.workspaces[0] ?? group.homeWorkspace;
                            if (!firstTarget) return;
                            setBrowsingGroupId(group.id);
                            setBrowsingWorkspace(firstTarget);
                            setTreeRefreshSignal(0);
                            setSidebarView("files");
                          }}
                        >
                          <FolderTree size={13} />
                        </button>
                        {sessionView === "active" ? (
                          <button
                            type="button"
                            className="session-workspace-new-button"
                            title={`在「${group.name}」新建分组级会话（读写覆盖全组 ${group.workspaces.length} 个工作区）`}
                            aria-label={`在「${group.name}」新建分组级会话`}
                            onClick={() => void openGroupNewSession(group.id)}
                          >
                            <SquarePen size={13} />
                          </button>
                        ) : null}
                      </div>
                      {!collapsed ? (
                        <div className="workspace-group-section-body">
                          {section.groupHomeSessions.length > 0 ? (
                            <div className="workspace-group-home-sessions">
                              <div className="workspace-group-home-label">
                                <Layers size={11} aria-hidden="true" />
                                <span>分组会话</span>
                                <em>{section.groupHomeSessions.length}</em>
                              </div>
                              {orderWorkspaceSessionsTree(section.groupHomeSessions).map(({ session: item, depth }) => renderSessionRow(item, depth))}
                            </div>
                          ) : null}
                          {section.memberWorkspaces.map((memberGroup) => renderWorkspaceGroupRow(memberGroup, group))}
                          {section.memberWorkspaces.length === 0 && section.groupHomeSessions.length === 0 ? (
                            <div className="session-workspace-empty">暂无成员工作区，右键分组头添加或新建分组会话</div>
                          ) : null}
                        </div>
                      ) : null}
                    </section>
                  );
                })}
                {sidebarWorkspaceLayout.ungroupedWorkspaces.map((group) => renderWorkspaceGroupRow(group))}
              </>}
          </nav>}
        </>
      )}
      {automationSessionCount > 0 && (
        <button
          className={`session-automation-bucket${showAutomationSessions ? " active" : ""}`}
          data-control="automation-sessions-toggle"
          type="button"
          aria-pressed={showAutomationSessions}
          title={showAutomationSessions ? "隐藏自动化运行产生的会话" : "显示自动化运行产生的会话（默认隐藏）"}
          onClick={toggleAutomationSessions}
        >
          <Zap size={13} />
          <span>自动化会话</span>
          <em>{automationSessionCount}</em>
          <small>{showAutomationSessions ? "已显示" : "已隐藏"}</small>
        </button>
      )}
      <button className="new-session-button" data-control="new-session" type="button" title={`在当前工作区新建话题（${APP_SHORTCUT_LABELS["new-session"]}）`} disabled={!activeWorkspace} onClick={() => void createNewSession()}><MessageSquarePlus size={16} />新建话题</button>
      <div className="sidebar-nav-dock" data-part="sidebar-dock" role="toolbar" aria-label="快捷入口">
        <button className={`sidebar-nav-dock-item${workbenchInboxOpen ? " active" : ""}`} data-control="automation-open" type="button" title={automationRunningCount > 0 ? `任务工作台（${automationRunningCount} 个运行中）` : automationAttentionCount > 0 ? `任务工作台（${automationAttentionCount} 条需关注）` : "任务工作台（派发与定时调度）"} aria-label="任务工作台" aria-pressed={workbenchInboxOpen} onClick={() => workbenchInboxOpen ? closeAutomationCenter() : openAutomationCenter("overview")}><Zap size={16} />{automationRunningCount > 0 ? <em className="sidebar-nav-dock-badge running">{automationRunningCount}</em> : automationAttentionCount > 0 ? <em className="sidebar-nav-dock-badge attention">{automationAttentionCount}</em> : null}</button>
        <button className={`sidebar-nav-dock-item${automationCenterOpen && automationCenterTab === "calendar" ? " active" : ""}`} data-control="calendar-open" type="button" title={calendarDueTodayCount > 0 ? `日历与个人待办（今日到期 ${calendarDueTodayCount} 条）` : "日历与个人待办"} aria-label="日历与个人待办" aria-pressed={automationCenterOpen && automationCenterTab === "calendar"} onClick={() => automationCenterOpen && automationCenterTab === "calendar" ? closeAutomationCenter() : openAutomationCenter("calendar")}><CalendarDays size={16} />{calendarDueTodayCount > 0 ? <em className="sidebar-nav-dock-badge attention">{calendarDueTodayCount}</em> : null}</button>
        <button className={`sidebar-nav-dock-item${memoryCenterOpen ? " active" : ""}`} data-control="memory-center-open-nav" type="button" title="记忆中心" aria-label="记忆中心" aria-pressed={memoryCenterOpen} onClick={() => memoryCenterOpen ? closeMemoryCenter() : openMemoryCenter()}><Brain size={16} /></button>
        <button className={`sidebar-nav-dock-item${contextCenterOpen ? " active" : ""}`} data-control="context-center-open-nav" type="button" title="上下文中心（查看系统提示词、工具声明与会话成分）" aria-label="上下文中心" aria-pressed={contextCenterOpen} onClick={() => contextCenterOpen ? closeContextCenter() : openContextCenter()}><Layers size={16} /></button>
        <button className="sidebar-nav-dock-item" data-control="ssh-open" type="button" title="SSH 远程终端" aria-label="SSH 远程终端" onClick={() => openSshPanel()}><Server size={16} /></button>
      </div>
      {appUpdateBadgeVersion && (appUpdateActive || dismissedUpdateVersion !== appUpdateBadgeVersion) && (
        <div
          className={`sidebar-update-pill${appUpdateActive ? " is-progress" : ""}${appUpdateStatus === "error" ? " is-error" : ""}`}
          role="status"
        >
          <div className="sidebar-update-pill-row">
            <button
              type="button"
              className="sidebar-update-pill-main"
              onClick={() => {
                if (appUpdateReady || appUpdateStatus === "installing") {
                  setUpdateInstallDialogOpen(true);
                  return;
                }
                if (appUpdateStatus === "downloading" || appUpdateStatus === "verifying") {
                  openSettings("updates");
                  return;
                }
                pendingAutoOpenInstallRef.current = true;
                setDismissedUpdateVersion("");
                void window.piDesktop.send({
                  type: "intranet-update.app.download",
                  requestId: `sidebar-appdl-${Date.now()}`
                });
              }}
            >
              {appUpdateActive ? <LoaderCircle size={13} className="spinning" /> : <Download size={13} />}
              <span>
                {appUpdateStatus === "downloading"
                  ? `更新 v${appUpdateBadgeVersion} · ${appUpdatePercent}%`
                  : appUpdateStatus === "verifying"
                    ? `校验安装包 v${appUpdateBadgeVersion}…`
                    : appUpdateStatus === "installing"
                      ? `正在安装 v${appUpdateBadgeVersion}…`
                      : appUpdateReady
                        ? `v${appUpdateBadgeVersion} 已就绪 · 点击安装`
                        : appUpdateStatus === "error"
                          ? `更新失败 · 点击重试 v${appUpdateBadgeVersion}`
                          : `发现新版本 v${appUpdateBadgeVersion} · 更新`}
              </span>
            </button>
            {appUpdateStatus === "downloading" ? (
              <button
                type="button"
                className="sidebar-update-pill-close"
                aria-label="暂停下载更新"
                title="暂停下载更新"
                onClick={() => {
                  pendingAutoOpenInstallRef.current = false;
                  void window.piDesktop.send({ type: "intranet-update.app.cancel" });
                }}
              >
                <X size={12} />
              </button>
            ) : !appUpdateActive ? (
              <button
                type="button"
                className="sidebar-update-pill-close"
                aria-label="忽略此次更新提示"
                onClick={() => setDismissedUpdateVersion(appUpdateBadgeVersion)}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
          {(appUpdateStatus === "downloading" || appUpdateStatus === "verifying") && (
            <div
              className={`sidebar-update-progress-track${appUpdateStatus === "verifying" ? " is-verifying" : ""}`}
              role="progressbar"
              aria-valuenow={appUpdatePercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="更新下载进度"
            >
              <div className="sidebar-update-progress-fill" style={{ width: `${appUpdatePercent}%` }} />
            </div>
          )}
        </div>
      )}
      <div className="sidebar-footer">
        <button type="button" data-control="settings" onClick={() => openSettings()}>
          <Settings size={16} />设置{appUpdateBadgeVersion && <i className="sidebar-settings-update-dot" aria-hidden="true" />}
        </button>
        <span className={`runtime-indicator${runtimeBusy ? " busy" : ""}`}><i />{runtimeStatus}</span>
      </div>
    </>
  );

  // —— 命令面板动作 ——
  // 在这里集中构造（闭包里拿得到 App 的全部状态与命令），而不是散在每个按钮上。
  // 动作的 run 自己负责错误提示；面板只负责关闭与执行。
  function saveAccessMode(mode: AccessMode): void {
    const next = { ...settings, accessMode: mode };
    useDesktopStore.setState({ settings: next });
    void window.piDesktop.send({
      type: "settings.save",
      // 设置弹窗开着时，外观页的草稿（改到一半的主题/滑块）不能跟着这次无关保存写进磁盘：
      // 只提交「已落盘外观」（弹窗关闭时 = store 本身）。否则点「取消」只回滚内存，磁盘已是草稿，
      // 重启后「取消掉的改动又回来了」（2026-12-05 修）。
      settings: { model: next.model, thinkingLevel: next.thinkingLevel, accessMode: next.accessMode, appearance: committedAppearance() ?? next.appearance, browser: next.browser, computer: next.computer, ssh: next.ssh, jev: next.jev, defaultWorkspace: next.defaultWorkspace, shortcuts: next.shortcuts, compaction: next.compaction, pastedTextFold: next.pastedTextFold }
    }).catch((error: unknown) => {
      useDesktopStore.setState({ settings });
      setMessageActionError(error instanceof Error ? error.message : "访问模式切换失败");
    });
  }

  function saveTheme(theme: "system" | "light" | "dark"): void {
    // 设置弹窗开着时只改「已落盘外观」的明暗模式：弹窗里的外观草稿不能被一次面板切换
    // 悄悄落盘（点「取消」就回滚不掉了），也不该因为改了别的而丢掉。
    const base = committedAppearance() ?? settings.appearance;
    const nextAppearance = { ...base, theme };
    useDesktopStore.setState({ settings: { ...settings, appearance: nextAppearance } });
    void window.piDesktop.send({ type: "appearance.save", appearance: nextAppearance }).then(() => {
      updateAppearanceCommit(nextAppearance);
    }).catch((error: unknown) => {
      useDesktopStore.setState({ settings });
      setMessageActionError(error instanceof Error ? error.message : "主题切换失败");
    });
  }

  async function completeOnboarding(options: {
    appearance: import("../../shared/protocol").AppearanceSettings;
    defaultWorkspace: string | undefined;
    openModelsSettings: boolean;
  }): Promise<void> {
    const live = useDesktopStore.getState().settings;
    const next = {
      ...live,
      appearance: options.appearance,
      defaultWorkspace: options.defaultWorkspace
    };
    await window.piDesktop.send({ type: "appearance.save", appearance: next.appearance });
    updateAppearanceCommit(next.appearance);
    if (options.defaultWorkspace !== live.defaultWorkspace) {
      await window.piDesktop.send({
        type: "settings.save",
        settings: { model: next.model, thinkingLevel: next.thinkingLevel, accessMode: next.accessMode, appearance: next.appearance, browser: next.browser, computer: next.computer, ssh: next.ssh, jev: next.jev, defaultWorkspace: next.defaultWorkspace, shortcuts: next.shortcuts, compaction: next.compaction, pastedTextFold: next.pastedTextFold }
      });
      if (options.defaultWorkspace) {
        void window.piDesktop.send({ type: "workspace.open", path: options.defaultWorkspace });
      }
    }
    useDesktopStore.setState({ settings: next });
    setOnboardingOpen(false);
    if (options.openModelsSettings) openSettings("models");
  }

  // —— 窗口内快捷键：Ctrl+K 面板 / Ctrl+N 新建话题 / Ctrl+Shift+B 浏览器 / Ctrl+, 设置 ——
  // 监听只挂一次（否则流式帧每帧重绑），动作与弹层守卫用 ref 在渲染期刷新。
  // 有对话框/全屏预览时直接动作一律不触发：用户在权限卡、提问面板或作品墙里按 Ctrl+N，
  // 不该在背后开一个话题。设置是开关语义，戴着设置窗再按 Ctrl+, 应该把它收起。
  const shortcutBlockedRef = useRef(false);
  shortcutBlockedRef.current = Boolean(permission) || Boolean(question) || galleryWallOpen || Boolean(galleryDraftOpen) || Boolean(galleryDataApp) || Boolean(galleryEditingApp) || Boolean(galleryRemovingApp) || previewFullscreen || onboardingPresence.rendered || updateInstallPresence.rendered || renamePresence.rendered || deletePresence.rendered || rollbackPresence.rendered || deleteWorkspacePresence.rendered || transcriptPresence.rendered;
  const settingsOpenRef = useRef(false);
  settingsOpenRef.current = settingsOpen;
  const shortcutActionsRef = useRef({ newSession: (): void => undefined, today: (): void => undefined, browser: (): void => undefined, openSettings: (): void => undefined });
  shortcutActionsRef.current = {
    newSession: () => {
      if (personalModeActive) { createNewPersonalSession(); return; }
      if (!activeWorkspace) { setMessageActionError("先打开一个工作区，再新建话题"); return; }
      void createNewSession();
    },
    today: () => {
      if (todayCockpitOpen) closeAutomationCenter();
      else openAutomationCenter({ tab: "today" });
    },
    browser: () => openBrowserTab(),
    openSettings: () => openSettings()
  };
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const command = matchAppShortcut(event);
      if (!command || event.repeat || shortcutBlockedRef.current) return;
      if (command === "settings") {
        event.preventDefault();
        setPaletteOpen(false);
        if (settingsOpenRef.current) dismissSettings();
        else shortcutActionsRef.current.openSettings();
        return;
      }
      if (command === "palette") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (settingsOpenRef.current) return;
      event.preventDefault();
      setPaletteOpen(false);
      if (command === "new-session") shortcutActionsRef.current.newSession();
      else if (command === "today") shortcutActionsRef.current.today();
      else if (command === "browser") shortcutActionsRef.current.browser();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const paletteTargetSession = focusedPaneId ?? activeSessionId;
  const runPaletteCommand = (command: RuntimeCommand): void => {
    void window.piDesktop.send(command).catch((error: unknown) => setMessageActionError(error instanceof Error ? error.message : "操作失败"));
  };
  const browserTabCount = (preview?.tabs ?? []).filter((tab) => tab.target.type === "browser").length;
  const terminalTabCount = (preview?.tabs ?? []).filter((tab) => tab.target.type === "terminal" && !tab.target.galleryId).length;
  const enabledAutomationCount = automation.filter((task) => task.enabled).length;
  const paletteActions: PaletteAction[] = [];

  // —— 默认视图：只放「没有更短路径」的真入口（搜索/新建/打开浏览器·终端·文件·SSH/作品墙/自动化/设置）——
  // 模型切换不再进面板（聊天框里一步就能换）；其余低频或与常驻控件重复的动作标 searchOnly。
  paletteActions.push(
    { id: "session.new", title: personalModeActive ? "新建个人总控会话" : "新建话题", group: "会话", keywords: "new chat session 新建会话", hint: personalModeActive ? personalDisplayName : (activeWorkspace ? compactPath(activeWorkspace) : "先打开工作区"), shortcut: APP_SHORTCUT_LABELS["new-session"], icon: MessageSquarePlus, disabled: !personalModeActive && !activeWorkspace, run: () => { if (personalModeActive) createNewPersonalSession(); else void createNewSession(); } },
    { id: "session.search", title: "搜索会话内容", group: "会话", keywords: "search find message 全文 聊天记录", hint: "标题与正文", icon: Search, enterSearch: true },
    { id: "view.browser", title: "打开浏览器", group: "打开", keywords: "browser web 网页 内置浏览器", hint: browserTabCount > 0 ? "切换到已打开的标签" : "新建标签", shortcut: APP_SHORTCUT_LABELS.browser, icon: Globe2, run: () => openBrowserTab() },
    { id: "view.terminal", title: "打开终端", group: "打开", keywords: "terminal shell 终端 命令行", hint: terminalTabCount > 0 ? "切换到已打开的终端" : "新建本机终端", icon: SquareTerminal, run: () => openTerminalTab() },
    { id: "view.file", title: "打开文件…", group: "打开", keywords: "open file 文件 打开文件", hint: "从磁盘选择", icon: FileText, disabled: !activeWorkspace, run: () => { void openManualFilePreview(); } },
    { id: "workspace.open", title: "打开工作区…", group: "打开", keywords: "open folder workspace 文件夹", icon: FolderOpen, run: () => { void openWorkspace(); } },
    { id: "view.ssh", title: "打开 SSH 远程终端", group: "打开", keywords: "ssh remote terminal 远程 服务器", icon: Server, run: () => openSshPanel() },
    { id: "view.ssh.batch", title: "打开 SSH 批量控制台", group: "打开", keywords: "ssh batch multi host 批量 控制台 巡检", icon: Server, run: () => openSshBatchWorkbench() },
    { id: "view.files", title: "浏览工作区文件", group: "视图", keywords: "files tree 文件树 侧边栏", hint: activeWorkspace ? compactPath(activeWorkspace) : undefined, icon: FolderTree, disabled: !activeWorkspace, run: () => { setSidebarCollapsed(false); setSidebarView("files"); setBrowsingWorkspace(activeWorkspace ?? ""); setTreeRefreshSignal(0); } },
    { id: "view.gallery", title: "打开作品墙", group: "视图", keywords: "gallery 作品 应用", hint: galleryApps.length > 0 ? `${String(galleryApps.length)} 个作品` : undefined, icon: LayoutGrid, run: () => setGalleryWallOpen(true) },
    { id: "view.today", title: "打开今日驾驶舱", group: "视图", keywords: "today digest cockpit 今日 驾驶舱 早报 总览", hint: automationAttentionCount > 0 || calendarDueTodayCount > 0 ? `${String(automationAttentionCount)} 待拍板 · ${String(calendarDueTodayCount)} 到期` : "每日总览", shortcut: APP_SHORTCUT_LABELS.today, icon: Sun, run: () => openAutomationCenter({ tab: "today" }) },
    { id: "view.calendar", title: "打开日历与个人待办", group: "视图", keywords: "calendar todo 日历 待办 排期", hint: calendarDueTodayCount > 0 ? `今日到期 ${String(calendarDueTodayCount)} 条` : "日程与 Todo", icon: CalendarDays, run: () => openAutomationCenter({ tab: "calendar" }) },
    { id: "view.automation", title: "打开任务工作台（派发与定时）", group: "视图", keywords: "automation schedule workbench 定时 任务 工作台 派发", hint: automationRunningCount > 0 ? `${String(automationRunningCount)} 运行中` : enabledAutomationCount > 0 ? `${String(enabledAutomationCount)} 个启用` : "任务工作台", icon: Zap, run: () => openAutomationCenter() },
    { id: "view.memory", title: "打开记忆中心", group: "视图", keywords: "memory 记忆 卡片 索引 长期记忆", hint: "卡片墙 + 模型索引", icon: Brain, run: () => openMemoryCenter() },
    { id: "view.context", title: "查看会话上下文", group: "视图", keywords: "context 上下文 提示词 工具 schema token 成分 系统提示词", hint: "系统提示词与工具声明", searchOnly: true, icon: Layers, run: () => openContextCenter() },
    { id: "settings.open", title: "打开设置", group: "设置", keywords: "settings preference 偏好 配置", shortcut: APP_SHORTCUT_LABELS.settings, icon: Settings, run: () => openSettings() }
  );

  if (isGenerating) {
    paletteActions.push(
      { id: "session.stop", title: "停止当前生成", group: "会话", keywords: "stop abort 停止 中止 取消", hint: "立即中止本回合", icon: CircleStop, disabled: !paletteTargetSession, run: () => runPaletteCommand({ type: "session.abort", sessionId: paletteTargetSession }) }
    );
  }

  // —— 搜索才出现的动作：有常驻控件或低频，但不删功能 ——
  for (const recent of recentWorkspaces) {
    const current = activeWorkspace !== undefined && workspaceKey(recent.path) === workspaceKey(activeWorkspace);
    paletteActions.push({
      id: `workspace.recent.${workspaceKey(recent.path)}`,
      title: `切换到最近工作区：${workspaceDisplayLabel(recent.path, workspacePaths)}`,
      group: "工作区",
      keywords: `workspace ${recent.path}`,
      hint: recent.missing ? "目录不存在" : current ? "当前" : compactPath(recent.path),
      searchOnly: true,
      disabled: current || recent.missing === true,
      run: () => runPaletteCommand({ type: "workspace.open", path: recent.path })
    });
  }

  for (const agent of settings.agents.filter((item) => !item.archived)) {
    const current = agent.id === activeAgentId;
    paletteActions.push({
      id: `agent.select.${agent.id}`,
      title: `切换助手：${agent.name}`,
      group: "助手",
      keywords: `agent 助手 ${agent.name}`,
      hint: current ? "当前" : agent.description || undefined,
      searchOnly: true,
      disabled: current,
      run: () => {
        useDesktopStore.setState({ sessionSearch: { query: "", loading: false, hits: [] } });
        runPaletteCommand({ type: "agent.select", agentId: agent.id });
      }
    });
  }

  const accessModes: { value: AccessMode; label: string; hint: string }[] = [
    { value: "read-only", label: "只读", hint: "拒绝写入与命令" },
    { value: "ask", label: "询问", hint: "每次风险操作确认" },
    { value: "workspace", label: "工作区", hint: "工作区内自动放行" },
    { value: "full", label: "完全", hint: "全部自动放行" }
  ];
  for (const mode of accessModes) {
    const current = settings.accessMode === mode.value;
    paletteActions.push({
      id: `access.${mode.value}`,
      title: `访问模式：${mode.label}`,
      group: "权限",
      keywords: `access permission ${mode.value}`,
      hint: current ? "当前" : mode.hint,
      searchOnly: true,
      disabled: current,
      run: () => saveAccessMode(mode.value)
    });
  }

  paletteActions.push(
    { id: "mode.computer", title: computerMode ? "关闭电脑控制" : "开启电脑控制", group: "模式", keywords: "computer 桌面 控制", searchOnly: true, disabled: !paletteTargetSession, run: () => runPaletteCommand({ type: "session.computerMode", enabled: !computerMode, sessionId: paletteTargetSession }) },
    { id: "mode.team", title: teamMode ? "关闭团队模式" : "开启团队模式", group: "模式", keywords: "team 团队 成员 协作", searchOnly: true, disabled: !paletteTargetSession, run: () => runPaletteCommand({ type: "session.teamMode", enabled: !teamMode, sessionId: paletteTargetSession }) },
    { id: "mode.plan", title: planMode ? "退出计划模式" : "进入计划模式", group: "模式", keywords: "plan 计划", searchOnly: true, disabled: !paletteTargetSession, run: () => runPaletteCommand({ type: "session.planMode", enabled: !planMode, sessionId: paletteTargetSession }) },
    { id: "view.preview", title: previewOpened ? "关闭预览面板" : "打开预览面板", group: "视图", keywords: "preview 预览 侧栏", searchOnly: true, run: () => setPreviewOpened(!previewOpened) },
    { id: "view.sidebar", title: sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏", group: "视图", keywords: "sidebar 侧栏", searchOnly: true, run: () => setSidebarCollapsed(!sidebarCollapsed) }
  );

  const themeOptions: { value: "system" | "light" | "dark"; label: string }[] = [
    { value: "system", label: "跟随系统" },
    { value: "light", label: "浅色" },
    { value: "dark", label: "深色" }
  ];
  for (const option of themeOptions) {
    const current = settings.appearance.theme === option.value;
    paletteActions.push({
      id: `theme.${option.value}`,
      title: `主题：${option.label}`,
      group: "主题",
      keywords: `theme appearance ${option.value}`,
      hint: current ? "当前" : undefined,
      searchOnly: true,
      disabled: current,
      run: () => saveTheme(option.value)
    });
  }

  for (const app of galleryApps) {
    paletteActions.push({
      id: `gallery.run.${app.id}`,
      title: `运行作品：${app.title}`,
      group: "作品墙",
      keywords: `gallery 作品 ${GALLERY_KIND_LABELS[app.kind]} ${app.title} ${app.description ?? ""} ${(app.tags ?? []).join(" ")} ${app.entry}`,
      hint: `${GALLERY_KIND_LABELS[app.kind]} · ${workspaceLabel(app.workspace)}`,
      searchOnly: true,
      icon: LayoutGrid,
      run: () => void runGalleryApp(app)
    });
  }

  for (const entry of SETTINGS_NAV_ITEMS) {
    paletteActions.push({
      id: `settings.${entry.tab}`,
      title: `打开设置：${entry.label}`,
      group: "设置",
      keywords: `settings ${entry.tab} ${entry.keywords.join(" ")}`,
      searchOnly: true,
      run: () => openSettingsOn(entry.tab)
    });
  }

  if (!ready) return <div className="app-loading"><BrandMark size={38} /><LoaderCircle className="spinning" size={22} /></div>;

  return (
    <div className={`desktop-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}${personalModeActive ? " personal-mode-shell" : ""}`}>
      {themeLayers.map(({ kind, name }) => kind === "video" ? (
        <ThemeVideoLayer key={`${kind}-${name}`} name={name} revision={themeVideoRevision} pauseWhenSettingsOpen />
      ) : (
        <div key={`${kind}-${name}`} className="theme-layer" data-theme-layer={name} data-layer-kind={kind} style={{ background: `var(--pi-${kind}-${name}, none)` }} />
      ))}
      {personalModeActive ? (
        sidebarCollapsed ? (
          <div className="sidebar-rail personal-rail" data-pane="sidebar" data-ui-sidebar-collapsed>
            <button
              type="button"
              className="rail-brand personal-rail-brand"
              data-control="sidebar-expand"
              title="展开个人总控会话列表"
              aria-label="展开个人总控会话列表"
              onClick={() => { if (sidebarFlyoutOpen) { setSidebarFlyoutOpen(false); } else { setSidebarCollapsed(false); } }}
            >
              <span className="rail-brand-mark"><Bot size={18} /></span>
              <PanelLeftOpen className="rail-brand-expand" size={17} />
            </button>
            <div className="sidebar-rail-items">
              <button
                type="button"
                className="rail-new-session"
                data-control="new-session"
                title={`新建个人总控会话（${APP_SHORTCUT_LABELS["new-session"]}）`}
                aria-label="新建个人总控会话"
                onClick={createNewPersonalSession}
              >
                <MessageSquarePlus size={18} />
              </button>
              <button
                type="button"
                className={`rail-icon${todayCockpitOpen ? " active" : ""}`}
                data-control="today-open"
                title={todayEntryTitle}
                aria-label="今日驾驶舱"
                aria-pressed={todayCockpitOpen}
                onClick={() => todayCockpitOpen ? closeAutomationCenter() : openAutomationCenter({ tab: "today" })}
              >
                <Sun size={18} />
                {todayBadgeCount > 0 ? <span className={`rail-running-badge${automationAttentionCount > 0 ? " attention" : ""}`}>{todayBadgeCount}</span> : null}
              </button>
              <button
                type="button"
                className={`rail-icon${sidebarFlyoutOpen ? " active" : ""}`}
                data-control="rail-topics"
                title={personalRunningCount > 0 ? `个人总控会话列表（${personalRunningCount} 个运行中）` : "个人总控会话列表"}
                aria-label="个人总控会话列表"
                onClick={() => setSidebarFlyoutOpen((open) => !open)}
              >
                <MessageCircle size={18} />
                {personalRunningCount > 0 ? <span className="rail-running-badge">{personalRunningCount}</span> : null}
              </button>
              <button
                type="button"
                className="rail-icon"
                data-control="rail-search"
                title="搜索个人总控会话"
                aria-label="搜索个人总控会话"
                onClick={() => { setSidebarFlyoutOpen(true); window.setTimeout(() => personalSearchRef.current?.focus(), 30); }}
              >
                <Search size={18} />
              </button>
              <button
                type="button"
                className={`rail-icon${workbenchInboxOpen ? " active" : ""}`}
                data-control="automation-open"
                title={automationRunningCount > 0 ? `任务工作台（${automationRunningCount} 个运行中）` : "任务工作台"}
                aria-label="任务工作台"
                onClick={() => workbenchInboxOpen ? closeAutomationCenter() : openAutomationCenter("overview")}
              >
                <Zap size={18} />
                {automationRunningCount > 0 ? <span className="rail-running-badge">{automationRunningCount}</span> : null}
              </button>
              <button
                type="button"
                className="rail-icon"
                title="个人总控配置（名称、人设、模型与单一 Bot）"
                aria-label="个人总控配置"
                onClick={() => openSettingsOn("personal")}
              >
                <SlidersHorizontal size={18} />
              </button>
              <button
                type="button"
                className="rail-icon"
                title="消息通道（单一外部 Bot 配置）"
                aria-label="消息通道"
                onClick={() => openSettingsOn("im")}
              >
                <Radio size={18} />
              </button>
              <button
                type="button"
                className="rail-icon"
                data-control="settings"
                title="设置"
                aria-label="设置"
                onClick={() => openSettings()}
              >
                <Settings size={18} />
              </button>
            </div>
            {flyoutPresence.rendered && (
              <ExitWrap exiting={flyoutPresence.exiting}>
                <aside className="sidebar sidebar-flyout personal-sidebar" data-pane="sidebar">
                  <div className="brand-row personal-brand-row">
                    <AgentAvatar name={personalDisplayName} avatar={personalAvatar} className="personal-sidebar-avatar" />
                    <div><strong>{personalDisplayName}</strong><span>Personal</span></div>
                  </div>
                  {personalSidebarInner}
                </aside>
              </ExitWrap>
            )}
          </div>
        ) : (
          <aside className="sidebar personal-sidebar" data-pane="sidebar">
            <div className="brand-row personal-brand-row">
              <AgentAvatar name={personalDisplayName} avatar={personalAvatar} className="personal-sidebar-avatar" />
              <div><strong>{personalDisplayName}</strong><span>Personal</span></div>
              <button
                type="button"
                className="brand-collapse-button"
                data-control="sidebar-collapse"
                title="折叠侧边栏"
                aria-label="折叠侧边栏"
                onClick={() => setSidebarCollapsed(true)}
              >
                <PanelLeftClose size={16} />
              </button>
            </div>
            {personalSidebarInner}
          </aside>
        )
      ) : sidebarCollapsed ? (
        <div className="sidebar-rail" data-pane="sidebar" data-ui-sidebar-collapsed>
          <button type="button" className="rail-brand" data-control="sidebar-expand" title="展开侧边栏" aria-label="展开侧边栏" onClick={() => { if (sidebarFlyoutOpen) { setSidebarFlyoutOpen(false); } else { setSidebarCollapsed(false); } }}><span className="rail-brand-mark"><BrandMark size={20} /></span><PanelLeftOpen className="rail-brand-expand" size={18} /></button>
          <div className="sidebar-rail-items">
            <button type="button" className="rail-new-session" data-control="new-session" title={`在当前工作区新建话题（${APP_SHORTCUT_LABELS["new-session"]}）`} aria-label="在当前工作区新建话题" disabled={!activeWorkspace} onClick={() => void createNewSession()}><Plus size={18} /></button>
            <button type="button" className={`rail-icon${todayCockpitOpen ? " active" : ""}`} data-control="today-open" title={todayEntryTitle} aria-label="今日驾驶舱" aria-pressed={todayCockpitOpen} onClick={() => todayCockpitOpen ? closeAutomationCenter() : openAutomationCenter({ tab: "today" })}><Sun size={18} />{todayBadgeCount > 0 ? <span className={`rail-running-badge${automationAttentionCount > 0 ? " attention" : ""}`}>{todayBadgeCount}</span> : null}</button>
            <button type="button" className={`rail-icon${workbenchInboxOpen ? " active" : ""}`} data-control="automation-open" title={automationRunningCount > 0 ? `任务工作台（${automationRunningCount} 个运行中）` : automationAttentionCount > 0 ? `任务工作台（${automationAttentionCount} 条需关注）` : "任务工作台"} aria-label="任务工作台" onClick={() => workbenchInboxOpen ? closeAutomationCenter() : openAutomationCenter("overview")}><Zap size={18} />{automationRunningCount > 0 ? <span className="rail-running-badge">{automationRunningCount}</span> : automationAttentionCount > 0 ? <span className="rail-running-badge attention">{automationAttentionCount}</span> : null}</button>
            <button type="button" className={`rail-icon${contextCenterOpen ? " active" : ""}`} data-control="context-center-open-nav" title="上下文中心" aria-label="上下文中心" onClick={() => contextCenterOpen ? closeContextCenter() : openContextCenter()}><Layers size={18} /></button>
            <button type="button" className="rail-icon" data-control="ssh-open" title="SSH 远程终端" aria-label="SSH 远程终端" onClick={() => openSshPanel()}><Server size={18} /></button>
            <button type="button" className="rail-icon" data-control="rail-topics" title={runningSessions.length > 0 ? `话题列表（${runningSessions.length} 个运行中）` : "话题列表"} aria-label={runningSessions.length > 0 ? `话题列表，${runningSessions.length} 个运行中` : "话题列表"} onClick={() => { setSidebarView("topics"); setSidebarTab("topics"); setSidebarFlyoutOpen(true); }}><MessageCircle size={18} />{runningSessions.length > 0 ? <span className="rail-running-badge">{runningSessions.length}</span> : null}</button>
            <button type="button" className="rail-icon" data-control="rail-search" title="搜索" aria-label="搜索" onClick={() => { setSidebarView("topics"); setSidebarFlyoutOpen(true); window.setTimeout(() => sidebarSearchRef.current?.focus(), 30); }}><Search size={18} /></button>
            <button type="button" className="rail-icon" data-control="rail-agents" title="助手" aria-label="助手" onClick={() => { setSidebarView("topics"); setSidebarTab("agents"); setSidebarFlyoutOpen(true); }}><Users size={18} /></button>
          </div>
          {flyoutPresence.rendered && (
            <ExitWrap exiting={flyoutPresence.exiting}>
              <aside className="sidebar sidebar-flyout" data-pane="sidebar">
                <div className="brand-row"><BrandMark size={29} /><div><strong>ChatAnyTime</strong><span>桌面端</span></div></div>
                {sidebarInner}
              </aside>
            </ExitWrap>
          )}
        </div>
      ) : (
        <aside className="sidebar" data-pane="sidebar">
          <div className="brand-row">
            <BrandMark size={26} />
            <div><strong>ChatAnyTime</strong><span>桌面端</span></div>
            <button type="button" className="brand-collapse-button" data-control="sidebar-collapse" title="折叠侧边栏" aria-label="折叠侧边栏" onClick={() => setSidebarCollapsed(true)}><PanelLeftClose size={16} /></button>
          </div>
          {sidebarInner}
        </aside>
      )}


      <main className="workspace-main" data-pane="workspace">
        <header className={`topbar${personalModeActive ? " is-personal" : ""}`} data-pane="topbar">
          {personalModeActive ? (
            <>
              <div className="project-title personal-topbar-title">
                <AgentAvatar name={personalDisplayName} avatar={personalAvatar} className="personal-topbar-avatar" />
                <span>
                  <strong>{personalDisplayName}</strong>
                  <small>{personalTagline}</small>
                </span>
                <button
                  type="button"
                  className={`personal-bot-pill${personalChannelOn && settings.im?.enabled && personalPrimaryStatus?.state === "connected" ? " is-online" : ""}`}
                  title={personalChannelOn
                    ? "点击配置单一对外 IM Bot 通道"
                    : "个人总控的对外通道已关闭（仅桌面端运行）· 点击到总控配置重新开启"}
                  onClick={() => openSettingsOn(personalChannelOn ? "im" : "personal")}
                >
                  <span className="personal-bot-pill-dot" />
                  <span>
                    {!personalChannelOn
                      ? "通道已关闭 · 仅桌面端运行"
                      : personalPrimaryChannel
                        ? settings.im?.enabled
                          ? (personalPrimaryStatus?.state === "connected"
                              ? `对外单一 Bot：${personalPrimaryStatus.botName || personalPrimaryChannel.label || (personalPrimaryChannel.kind === "feishu" ? "飞书" : personalPrimaryChannel.id)}`
                              : `${personalPrimaryChannel.label || (personalPrimaryChannel.kind === "feishu" ? "飞书" : personalPrimaryChannel.id)} · ${personalPrimaryStatus?.state === "connecting" ? "连接中" : "未连上"}`)
                          : "外部 IM 总开关未开"
                        : "配置外部单一 Bot（可选）"}
                  </span>
                </button>
              </div>
              <div className="runtime-controls">
                <button
                  type="button"
                  className="topbar-command-pill compact-command-pill"
                  data-control="command-palette-open"
                  title={`命令面板与会话检索（${APP_SHORTCUT_LABELS.palette}）`}
                  aria-label="打开命令面板"
                  onClick={() => setPaletteOpen(true)}
                >
                  <Search size={13} />
                  <kbd>{APP_SHORTCUT_LABELS.palette}</kbd>
                </button>
                <PersonalTopbarActions
                  galleryCount={galleryApps.length}
                  galleryRunningServices={galleryServices.filter(galleryServiceLive).length}
                  onOpenGalleryWall={() => setGalleryWallOpen(true)}
                  previewOpened={previewOpened}
                  previewTabCount={preview?.tabs.length ?? 0}
                  backgroundBrowserCount={backgroundBrowserSessions.length}
                  onTogglePreview={() => {
                    if (previewOpened) {
                      setPreviewOpened(false);
                    } else {
                      setAutomationCenterOpen(false);
                      if ((!preview || preview.tabs.length === 0) && backgroundBrowserSessions.length > 0) {
                        openBackgroundBrowserTab(backgroundBrowserSessions[0]!.tabId);
                      } else {
                        setPreviewOpened(true);
                      }
                    }
                  }}
                  drawerOpen={personalDrawerOpen}
                  drawerAttentionCount={personalDrawerModel.needsMeCount > 0 ? personalDrawerModel.needsMeCount : automationQueue.active.length}
                  drawerAttentionWarning={personalDrawerModel.needsMeCount > 0 || personalDrawerModel.healthIssues.length > 0}
                  onToggleDrawer={() => {
                    if (previewOpened) {
                      setPreviewOpened(false);
                      setPersonalDrawerOpen(true);
                    } else {
                      setPersonalDrawerOpen((open) => !open);
                    }
                  }}
                />
                <span className="topbar-sep" aria-hidden="true" />
                <WorkspaceModeSwitch
                  personalMode
                  onChange={(next) => {
                    if (!next) savePersonalSettings({ ...(personalSettings ?? { enabled: true }), enabled: false });
                  }}
                />
              </div>
            </>
          ) : (
            <>
              <div className="topbar-left">
                <WorkspaceMenu
                  activeWorkspace={workbenchActiveWorkspace}
                  subtitle={activeAgentName}
                  recentWorkspaces={recentWorkspaces}
                  workspaceGroups={workspaceGroups}
                  sessions={workbenchSessions}
                  onOpen={(path) => void window.piDesktop.send({ type: "workspace.open", path }).catch((error: unknown) => setMessageActionError(error instanceof Error ? error.message : "打开工作区失败"))}
                  onOpenGroupSession={(groupId) => void openGroupNewSession(groupId)}
                  onManageGroups={() => setGroupModalState({})}
                  onChoose={() => void openWorkspace()}
                  onMenuOpenChange={setWorkspaceMenuOpen}
                />
                {gitBranch && (
                  <span className="git-branch-badge" data-part="git-branch" title={`当前 Git 分支：${gitBranch}`}>
                    <GitBranch size={12} />
                    <span>{gitBranch}</span>
                  </span>
                )}
              </div>
              <div className="topbar-center">
                <button
                  type="button"
                  className="topbar-command-pill"
                  data-control="command-palette-open"
                  title={`命令面板与会话全文检索（${APP_SHORTCUT_LABELS.palette}）`}
                  aria-label="打开命令面板"
                  onClick={() => setPaletteOpen(true)}
                >
                  <Search size={13} />
                  <span>搜索命令、话题…</span>
                  <kbd>{APP_SHORTCUT_LABELS.palette}</kbd>
                </button>
              </div>
              <div className="runtime-controls">
                {splitTree && paneIds.length > 0 && (
                  <>
                    <div className="split-topbar-capsule" role="group" aria-label="分屏控制">
                      <button
                        type="button"
                        className="split-topbar-btn"
                        title={splitTree.kind === "split" && splitTree.direction === "row" ? "切换为上下分屏" : "切换为左右分屏"}
                        onClick={toggleSplitDirection}
                      >
                        {splitTree.kind === "split" && splitTree.direction === "row" ? <Rows2 size={13} /> : <Columns2 size={13} />}
                        <span>{splitTree.kind === "split" && splitTree.direction === "row" ? "上下" : "左右"}</span>
                      </button>
                      <button
                        type="button"
                        className="split-topbar-btn"
                        title="互换两侧窗格位置"
                        onClick={swapSplitPanes}
                      >
                        <ArrowLeftRight size={13} />
                        <span>互换</span>
                      </button>
                      <button
                        type="button"
                        className="split-topbar-btn is-muted"
                        title="保留当前聚焦会话并退出分屏"
                        onClick={exitSplitView}
                      >
                        <X size={13} />
                        <span>退出分屏</span>
                      </button>
                    </div>
                    <span className="topbar-sep" aria-hidden="true" />
                  </>
                )}
                <WorkspaceModeSwitch
                  personalMode={false}
                  onChange={(next) => {
                    if (next) savePersonalSettings({ ...(personalSettings ?? { enabled: false }), enabled: true });
                  }}
                />
                <span className="topbar-sep" aria-hidden="true" />
                <GalleryMenu apps={galleryApps} runningServices={galleryServices.filter(galleryServiceLive).length} pinnedAppIds={pinnedPanelAppIdSet} onRun={(app) => void runGalleryApp(app)} onRunFloating={(app) => void runGalleryAppFloating(app)} onDevelop={developGalleryApp} onOpenWall={() => setGalleryWallOpen(true)} onPublish={() => openGalleryDraft()} onMenuOpenChange={setGalleryMenuOpen} />
                <span className="topbar-sep" aria-hidden="true" />
                <button className={`icon-button preview-panel-toggle${previewOpened ? " active" : ""}`} data-control="preview-toggle" type="button" aria-label={previewOpened ? "关闭预览" : "打开预览"} aria-pressed={previewOpened} title={previewOpened ? "关闭预览" : (activeWorkspacePinnedApps.length > 0 ? `打开预览（本项目已钉选 ${activeWorkspacePinnedApps.length} 个微应用：${activeWorkspacePinnedApps.map((a) => a.title).join("、")}）` : "打开预览")} onClick={() => {
                  if (previewOpened) {
                    setPreviewOpened(false);
                  } else {
                    setAutomationCenterOpen(false);
                    setPreviewOpened(true);
                    if (activeWorkspacePinnedApps.length > 0) dockWorkspacePinnedApps(activeWorkspacePinnedApps);
                  }
                }}>{previewOpened ? <PanelRightClose size={16} /> : <Eye size={16} />}{!previewOpened && activeWorkspacePinnedApps.length > 0 && <span className="preview-pinned-badge" aria-hidden="true">{activeWorkspacePinnedApps.length}</span>}</button>
              </div>
            </>
          )}
        </header>

          <div
            ref={workAreaRef}
            data-pane="work-area"
            className={`work-area${personalModeActive ? " personal-mode-work-area" : ` ${workAreaPreviewClasses({ open: previewOpened, tabs: Boolean(preview && preview.tabs.length > 0) })}`}${automationCenterPresence.rendered ? " automation-center-open" : ""}${memoryCenterPresence.rendered ? " memory-center-open" : ""}${contextCenterPresence.rendered ? " context-center-open" : ""}${previewDragging ? " is-preview-dragging" : ""}`}
            style={previewVisible ? { "--preview-split": `${previewSplit}%` } as CSSProperties : undefined}
          >
          {personalModeActive ? (
            <div className={`personal-mode-layout${previewVisible ? " preview-open" : personalDrawerOpen ? " drawer-open" : ""}`}>
              <div className="personal-chat-stage">
                {isViewingPersonalMain && activePersonalSessionRole === "main" && !isChatEmpty && (
                  <PersonalDigestStrip
                    permissions={permissions}
                    onOpenInbox={(selection) => openAutomationCenter({ tab: "overview", ...(selection ? { selection } : {}) })}
                    onOpenCalendar={() => openAutomationCenter({ tab: "calendar" })}
                    onOpenToday={() => openAutomationCenter({ tab: "today" })}
                  />
                )}
                {isViewingPersonalMain && (personalStatus?.activeBatches?.length ?? 0) > 0 && (() => {
                  const batches = personalStatus!.activeBatches!;
                  const total = batches.reduce((acc, b) => acc + b.total, 0);
                  const completed = batches.reduce((acc, b) => acc + b.completed, 0);
                  const succeeded = batches.reduce((acc, b) => acc + b.succeeded, 0);
                  const failed = batches.reduce((acc, b) => acc + b.failed, 0);
                  const running = batches.reduce((acc, b) => acc + b.running, 0);
                  const queued = batches.reduce((acc, b) => acc + b.queued, 0);
                  const pendingReportCount = batches.reduce((acc, b) => acc + b.pendingReportCount, 0);
                  const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
                  const metaParts = [
                    succeeded > 0 ? `成功 ${succeeded}` : "",
                    failed > 0 ? `失败 ${failed}` : "",
                    running > 0 ? `运行中 ${running}` : "",
                    queued > 0 ? `排队 ${queued}` : ""
                  ].filter(Boolean);
                  return (
                    <div className="personal-batch-banner" data-pane="personal-batch-banner" role="region" aria-label="多任务并行批次进度">
                      <div className="personal-batch-banner-info">
                        <span className="personal-worker-pill tone-running">
                          并行汇聚 {completed}/{total}
                        </span>
                        <span className="personal-batch-progress-track" aria-hidden="true">
                          <span className="personal-batch-progress-fill" style={{ width: `${pct}%` }} />
                        </span>
                        <span className="personal-worker-meta">
                          {metaParts.join(" · ") || "等待执行"}{pendingReportCount > 0 ? ` · ${pendingReportCount} 项待汇总` : ""}
                        </span>
                      </div>
                      <div className="personal-worker-banner-actions">
                        <button
                          type="button"
                          className="automation-origin-btn"
                          title="展开右侧任务流抽屉查看每个子会话实时进度"
                          onClick={() => setPersonalDrawerOpen(true)}
                        >
                          <span>查看任务流</span>
                        </button>
                        {pendingReportCount > 0 && (
                          <button
                            type="button"
                            className="automation-origin-btn primary"
                            title="立即把已完成的任务汇聚回报给总控（不中断仍在运行的任务）"
                            onClick={() => void window.piDesktop.send({ type: "personal.callbacks.flush" })}
                          >
                            <span>立即汇总 ({pendingReportCount})</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}
                {isViewingPersonalMain && activePersonalSessionRole !== "main" && (
                  <div className={`personal-worker-banner ${activePersonalSessionRole === "side" ? "is-side" : "is-history"}`} role="status" aria-label={activePersonalSessionRole === "side" ? "临时支线提示" : "过往主线提示"}>
                    <div className="personal-worker-banner-info">
                      <button type="button" className="personal-worker-back-btn" onClick={focusPersonalMain} title={`回到「${personalDisplayName}」当前主线`}>
                        <ChevronLeft size={14} />
                        <span>回到当前主线</span>
                      </button>
                      <span className="personal-worker-sep" aria-hidden="true" />
                      <span className="personal-worker-pill tone-muted">
                        {activePersonalSessionRole === "side" ? "临时支线" : "过往主线"}
                      </span>
                      <span className="personal-worker-meta">
                        {activePersonalSessionRole === "side"
                          ? "独立讨论不影响手机主线同步"
                          : "正在查阅历史记录 · 手机同步仍锁定当前主线"}
                      </span>
                    </div>
                  </div>
                )}
                {!isViewingPersonalMain && (() => {
                  const isRunning = Boolean(viewingActiveQueueTask) || runtimeBusy;
                  const workerBgBrowser = activeSessionId
                    ? backgroundBrowserSessions.find((entry) => entry.sessionKey === activeSessionId)
                    : undefined;
                  const runDurationSec = viewingRecentRun ? Math.max(0, Math.round(viewingRecentRun.durationMs / 1000)) : undefined;
                  const runDurationText = runDurationSec !== undefined
                    ? (runDurationSec < 60 ? `${runDurationSec}s` : `${Math.floor(runDurationSec / 60)}m${runDurationSec % 60 > 0 ? `${runDurationSec % 60}s` : ""}`)
                    : undefined;
                  const statusTone = isRunning
                    ? "running"
                    : viewingRecentRun?.status === "delivered"
                      ? "ok"
                      : (viewingRecentRun?.status ?? "muted");
                  const statusText = isRunning
                    ? "实时运行中"
                    : viewingRecentRun
                      ? `${viewingRecentRun.status === "ok" ? "成功" : viewingRecentRun.status === "delivered" ? "已投递" : viewingRecentRun.status === "aborted" ? "已中止" : "失败"}${runDurationText ? ` · ${runDurationText}` : ""}`
                      : "后台任务";
                  const stopTarget = viewingActiveQueueTask
                    ? { id: viewingActiveQueueTask.taskId, agentId: viewingActiveQueueTask.agentId }
                    : viewingWorkerRunNav.task
                      ? { id: viewingWorkerRunNav.task.id, agentId: viewingWorkerRunNav.task.agentId }
                      : undefined;
                  return (
                    <div className="personal-worker-banner" data-pane="personal-worker-banner" role="region" aria-label="后台任务对话栏">
                      <div className="personal-worker-banner-info">
                        <button type="button" className="personal-worker-back-btn" onClick={focusPersonalMain} title={`返回「${personalDisplayName}」主线对话`}>
                          <ChevronLeft size={14} />
                          <span>返回总控</span>
                        </button>
                        <span className="personal-worker-sep" aria-hidden="true" />
                        <span className={`personal-worker-pill tone-${statusTone}`}>
                          {statusText}
                        </span>
                        <strong title={viewingActiveQueueTask?.taskName ?? viewingRecentRun?.taskName ?? activeSessionSummary?.title ?? "后台助手对话"}>
                          {viewingActiveQueueTask?.taskName ?? viewingRecentRun?.taskName ?? activeSessionSummary?.title ?? "后台助手对话"}
                        </strong>
                        <span className="personal-worker-meta">
                          {activeAgentName}{activeWorkspace ? ` · ${activeWorkspace.split(/[\\/]/u).filter(Boolean).at(-1) ?? activeWorkspace}` : ""}
                        </span>
                      </div>
                      <div className="personal-worker-banner-actions">
                        {workerBgBrowser && (
                          <button
                            type="button"
                            className={`automation-origin-btn${workerBgBrowser.foreground && previewOpened ? "" : " primary"}`}
                            title={workerBgBrowser.foreground && previewOpened ? "放回后台静默继续执行" : "一键拉到侧边栏围观或人工接管"}
                            onClick={() => {
                              if (workerBgBrowser.foreground && previewOpened) {
                                sendBrowserTabToBackground(workerBgBrowser.tabId);
                              } else {
                                openBackgroundBrowserTab(workerBgBrowser.tabId);
                              }
                            }}
                          >
                            <Globe2 size={12} />
                            <span>{workerBgBrowser.foreground && previewOpened ? "放回后台" : "查看浏览器"}</span>
                          </button>
                        )}
                        {(viewingWorkerRunNav.olderRun || viewingWorkerRunNav.newerRun) && (
                          <span className="automation-origin-nav">
                            <button
                              type="button"
                              disabled={!viewingWorkerRunNav.olderRun}
                              title="查看上一次运行"
                              aria-label="查看上一次运行"
                              onClick={() => { if (viewingWorkerRunNav.olderRun) openPersonalRunInPlace(viewingWorkerRunNav.olderRun.id); }}
                            ><ChevronLeft size={13} /></button>
                            <button
                              type="button"
                              disabled={!viewingWorkerRunNav.newerRun}
                              title="查看下一次运行"
                              aria-label="查看下一次运行"
                              onClick={() => { if (viewingWorkerRunNav.newerRun) openPersonalRunInPlace(viewingWorkerRunNav.newerRun.id); }}
                            ><ChevronRight size={13} /></button>
                          </span>
                        )}
                        {isRunning && stopTarget && (
                          <button
                            type="button"
                            className="automation-origin-btn danger"
                            title="停止该后台任务"
                            onClick={() => void window.piDesktop.send({ type: "automation.stop", id: stopTarget.id, agentId: stopTarget.agentId })}
                          >
                            <Square size={11} />
                            <span>停止</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          title="切回完整工作台并接管当前后台会话"
                          onClick={() => savePersonalSettings({ ...(personalSettings ?? { enabled: true }), enabled: false })}
                        >
                          <LayoutGrid size={13} />
                          <span>工作台接管</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}
                <ConversationPane
                  sessionId={activeSessionId}
                  showDock
                  hideAutomationOriginBanner={!isViewingPersonalMain}
                  focused
                  onNewSession={personalNewSession}
                  registerComposerApi={registerComposerApi}
                  draftStore={draftStore}
                  onOpenArtifact={openArtifactPreview}
                  onOpenFile={openFilePreview}
                  onOpenDiff={openDiffPreview}
                  onOpenFileDiff={openRunFileDiff}
                  onOpenRunReport={openRunReportPreview}
                  onOpenDeliverableUrl={openDeliverableUrl}
                  onOpenPlanDetail={openPlanPreview}
                  onOpenMemoryTopic={openMemoryTopic}
                  onOpenMemoryCenter={openMemoryCenter}
                  onOpenContextCenter={openContextCenter}
                  onOpenAutomationWorkbench={openAutomationCenter}
                  onOpenTranscript={openDelegationPreview}
                  onActionError={setActionError}
                  onRollback={mainPaneRollback}
                  onForkMessage={handleForkMessage}
                  canSplitFork={false}
                  onOpenForkParent={handleOpenForkParent}
                  onOpenForkChild={handleOpenForkChild}
                  renderPersonalHome={isViewingPersonalMain ? renderPersonalDigestHome : undefined}
                  personalMentionContext={personalMentionContext}
                />
              </div>
              {previewVisible ? (
                <>
                  <PreviewDivider split={previewSplit} dragging={previewDragging} onStart={startPreviewResize} onMove={movePreviewResize} onEnd={endPreviewResize} onCancel={cancelPreviewResize} onKeyDown={resizePreviewWithKeyboard} onReset={() => setPreviewSplit(50)} />
                  <ExitWrap exiting={previewPresence.exiting}>
                    {preview && preview.tabs.length > 0 ? (
                      <ArtifactPreview tabs={preview.tabs} activeTabId={preview.activeTabId} browserSuspended={browserSuspended} fullscreen={previewFullscreen} onFullscreenChange={setPreviewFullscreen} onSelectTab={selectPreviewTab} onCloseTab={closePreviewTab} onCloseTabs={closePreviewTabs} onOpenArtifact={openArtifactPreview} onAddBrowser={openBrowserPreview} onAddTerminal={openTerminalPreview} onAddSsh={openSshPanel} onSshConnect={openSshTerminalHost} onOpenSshBatch={openSshBatchWorkbench} onSendSshBatchToChat={sendSshBatchToChat} onWidgetAction={sendSshBatchToChat} onAddFile={() => void openManualFilePreview()} onAddReview={openLatestReview} onAddMenuOpenChange={setPreviewAddMenuOpen} reviewAvailable={Boolean(lastReviewId)} workspace={activeWorkspace} activeEditorState={activePreviewTab && activePreviewTab.target.type === "file" && (activePreviewTab.target.file.kind === "markdown" || activePreviewTab.target.file.kind === "drawio") ? getEditorState(activePreviewTab.id) : undefined} onActiveEditorChange={(patch) => { if (activePreviewTab) patchEditorState(activePreviewTab.id, patch); }} onActiveEditorContentChange={handleActiveEditorContentChange} onActiveEditorSaved={handleActiveEditorSaved} onActiveEditorStatusChange={handleActiveEditorStatusChange} onActiveEditorSaveError={(message) => setMessageActionError(`保存 ${activePreviewTab?.target.type === "file" ? activePreviewTab.target.file.name : "Markdown"} 失败：${message}`)} onActiveEditorResolveConflict={(choice) => { if (activePreviewTab) handleEditorResolveConflict(activePreviewTab.id, choice); }} onToggleEditing={() => { if (activePreviewTab) patchEditorState(activePreviewTab.id, { editing: !getEditorState(activePreviewTab.id).editing }); }} onBrowserStateChange={handleBrowserStateChange} onBrowserPickSend={sendPickedElement} onBrowserSendToBackground={sendBrowserTabToBackground} onBrowserForceClose={closeBackgroundBrowserTab} onSelectionSubmit={sendPreviewSelection} reviewAnnotations={currentReviewAnnotations} reviewUndoMessage={currentReviewUndoMessage} onAddReviewAnnotation={addReviewAnnotation} onUpdateReviewAnnotation={updateReviewAnnotation} onDeleteReviewAnnotation={deleteReviewAnnotation} onClearReviewAnnotations={clearReviewAnnotations} onUndoReviewAnnotations={undoReviewAnnotations} onDismissReviewUndo={dismissReviewUndo} onSendReviewAnnotations={sendReviewAnnotations} onInsertReviewAnnotations={insertReviewAnnotations} onPublishFile={(relativePath, name, fileWorkspace) => openGalleryDraft({ path: relativePath, title: name, kind: "file", ...(fileWorkspace ? { workspace: fileWorkspace } : {}) })} onBackToDrawer={() => { setPreviewOpened(false); setPersonalDrawerOpen(true); }} backToDrawerLabel="任务流" backToDrawerBadge={personalDrawerModel.needsMeCount > 0 ? personalDrawerModel.needsMeCount : automationQueue.active.length} dockableApps={dockablePanelApps} pinnedPanelAppIds={pinnedPanelAppIdSet} onDockPanelApp={(app) => void runGalleryApp(app)} onTogglePinPanelApp={togglePinPanelApp} onReloadPanelApp={reloadPanelApp} onUndockPanelApp={undockPanelApp} onDevelopPanelApp={developPanelApp} onCreateMicroApp={createMicroAppForWorkspace} />
                    ) : (
                      <ArtifactPreview key="personal-empty-state" tabs={[]} activeTabId="" onSelectTab={selectPreviewTab} onCloseTab={closePreviewTab} onCloseTabs={closePreviewTabs} onOpenArtifact={openArtifactPreview} onAddBrowser={openBrowserPreview} onAddTerminal={openTerminalPreview} onAddSsh={openSshPanel} onOpenSshBatch={openSshBatchWorkbench} onAddFile={() => void openManualFilePreview()} onBrowserPickSend={sendPickedElement} onBrowserSendToBackground={sendBrowserTabToBackground} onBrowserForceClose={closeBackgroundBrowserTab} onSelectionSubmit={sendPreviewSelection} reviewAnnotations={currentReviewAnnotations} reviewUndoMessage={currentReviewUndoMessage} onAddReviewAnnotation={addReviewAnnotation} onUpdateReviewAnnotation={updateReviewAnnotation} onDeleteReviewAnnotation={deleteReviewAnnotation} onClearReviewAnnotations={clearReviewAnnotations} onUndoReviewAnnotations={undoReviewAnnotations} onDismissReviewUndo={dismissReviewUndo} onSendReviewAnnotations={sendReviewAnnotations} onInsertReviewAnnotations={insertReviewAnnotations} />
                    )}
                  </ExitWrap>
                </>
              ) : personalDrawerOpen && (
                <PersonalModeDrawer
                  activeSessionId={activeSessionId}
                  queue={automationQueue}
                  runs={automationRuns}
                  permissions={permissions}
                  personalStatus={personalStatus}
                  imSettings={settings.im}
                  imStatus={imStatus}
                  personal={personalSettings}
                  backgroundBrowsers={backgroundBrowserSessions}
                  onOpenBackgroundBrowser={openBackgroundBrowserTab}
                  onOpenImSettings={() => openSettingsOn("im")}
                  onOpenActiveTask={openPersonalQueueTask}
                  onOpenQueuedTask={openPersonalQueueTask}
                  onOpenRun={openPersonalRunInPlace}
                  onOpenRunInWorkbench={openRunInWorkbench}
                  onOpenFile={openFilePreview}
                  onOpenFileDiff={openRunFileDiff}
                  onOpenRunReport={openRunReportPreview}
                  onOpenDeliverableUrl={openDeliverableUrl}
                  onClose={() => setPersonalDrawerOpen(false)}
                />
              )}
            </div>
          ) : (<>
          {/* 会话槽位：单窗口 = 一个 ConversationPane；分屏 = 布局树递归渲染，
              最大化时只渲染目标格（树保留，还原即恢复）。预览面板/终端是全局
              标签页，与会话槽位并存于 work-area 网格。 */}
          {splitTree && paneIds.length > 0 ? (
            <div className={`split-view${activeMaximizedId ? " maximized" : ""}`}>
              {activeMaximizedId && (
                <div className="split-tab-strip" role="tablist" aria-label="分屏会话切换">
                  <div className="split-tab-list">
                    {paneIds.map((id) => {
                      const summary = sessionSummaries.find((item) => item.id === id);
                      const isActive = id === activeMaximizedId;
                      const label = summary?.title ?? "会话";
                      return (
                        <div
                          key={id}
                          role="tab"
                          tabIndex={0}
                          aria-selected={isActive}
                          className={`split-tab-item${isActive ? " active" : ""}`}
                          title={label}
                          onClick={() => selectMaximizedTab(id)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              selectMaximizedTab(id);
                            }
                          }}
                        >
                          {summary?.runStatus ? (
                            <i className={`session-status-dot ${summary.runStatus}`} aria-hidden="true" />
                          ) : (
                            <span className="split-tab-dot" aria-hidden="true" />
                          )}
                          {summary?.fork && <GitBranch size={11} className="split-tab-branch-icon" aria-hidden="true" />}
                          <span className="split-tab-title">{label}</span>
                          <button
                            type="button"
                            className="split-tab-close"
                            title="关闭此分屏格"
                            aria-label={`关闭 ${label}`}
                            onClick={(event) => { event.stopPropagation(); removeSplitPane(id); }}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  <div className="split-tab-actions">
                    <button
                      type="button"
                      data-control="pane-maximize"
                      className="split-tab-action-btn primary"
                      title="恢复并排分屏"
                      aria-label="恢复并排分屏"
                      onClick={() => setMaximizedPaneId(undefined)}
                    >
                      <Minimize2 size={12} />
                      <span>恢复并排</span>
                    </button>
                    <button
                      type="button"
                      className="split-tab-action-btn"
                      title="保留当前聚焦会话并退出分屏"
                      onClick={exitSplitView}
                    >
                      <span>退出分屏</span>
                    </button>
                  </div>
                </div>
              )}
              <SplitLayout
                node={splitTree}
                renderLeaf={renderSplitLeaf}
                onRatioChange={handleSplitRatioChange}
                maximizedPaneId={activeMaximizedId}
              />
            </div>
          ) : (
            <ConversationPane
              sessionId={activeSessionId}
              showDock
              focused
              onNewSession={defaultNewSession}
              registerComposerApi={registerComposerApi}
              draftStore={draftStore}
              onOpenArtifact={openArtifactPreview}
              onOpenFile={openFilePreview}
              onOpenDiff={openDiffPreview}
              onOpenFileDiff={openRunFileDiff}
              onOpenRunReport={openRunReportPreview}
              onOpenDeliverableUrl={openDeliverableUrl}
              onOpenPlanDetail={openPlanPreview}
              onOpenMemoryTopic={openMemoryTopic}
              onOpenAutomationWorkbench={openAutomationCenter}
              onOpenTranscript={openDelegationPreview}
              onActionError={setActionError}
              onRollback={mainPaneRollback}
              onForkMessage={handleForkMessage}
              canSplitFork={canSplitFork}
              isSplitWithParent={false}
              onOpenForkParent={handleOpenForkParent}
              onOpenForkChild={handleOpenForkChild}
              emptyTopBanner={engineeringEmptyTopBanner}
              renderLanding={landingGallery}
            />
          )}

          {previewVisible && preview && <PreviewDivider split={previewSplit} dragging={previewDragging} onStart={startPreviewResize} onMove={movePreviewResize} onEnd={endPreviewResize} onCancel={cancelPreviewResize} onKeyDown={resizePreviewWithKeyboard} onReset={() => setPreviewSplit(50)} />}

          {previewVisible && <ExitWrap exiting={previewPresence.exiting}>{preview && preview.tabs.length > 0 ? (
            <ArtifactPreview tabs={preview.tabs} activeTabId={preview.activeTabId} browserSuspended={browserSuspended} fullscreen={previewFullscreen} onFullscreenChange={setPreviewFullscreen} onSelectTab={selectPreviewTab} onCloseTab={closePreviewTab} onCloseTabs={closePreviewTabs} onOpenArtifact={openArtifactPreview} onAddBrowser={openBrowserPreview} onAddTerminal={openTerminalPreview} onAddSsh={openSshPanel} onSshConnect={openSshTerminalHost} onOpenSshBatch={openSshBatchWorkbench} onSendSshBatchToChat={sendSshBatchToChat} onWidgetAction={sendSshBatchToChat} onAddFile={() => void openManualFilePreview()} onAddReview={openLatestReview} onAddMenuOpenChange={setPreviewAddMenuOpen} reviewAvailable={Boolean(lastReviewId)} workspace={activeWorkspace} activeEditorState={activePreviewTab && activePreviewTab.target.type === "file" && (activePreviewTab.target.file.kind === "markdown" || activePreviewTab.target.file.kind === "drawio") ? getEditorState(activePreviewTab.id) : undefined} onActiveEditorChange={(patch) => { if (activePreviewTab) patchEditorState(activePreviewTab.id, patch); }} onActiveEditorContentChange={handleActiveEditorContentChange} onActiveEditorSaved={handleActiveEditorSaved} onActiveEditorStatusChange={handleActiveEditorStatusChange} onActiveEditorSaveError={(message) => setMessageActionError(`保存 ${activePreviewTab?.target.type === "file" ? activePreviewTab.target.file.name : "Markdown"} 失败：${message}`)} onActiveEditorResolveConflict={(choice) => { if (activePreviewTab) handleEditorResolveConflict(activePreviewTab.id, choice); }} onToggleEditing={() => { if (activePreviewTab) patchEditorState(activePreviewTab.id, { editing: !getEditorState(activePreviewTab.id).editing }); }} onBrowserStateChange={handleBrowserStateChange} onBrowserPickSend={sendPickedElement} onBrowserSendToBackground={sendBrowserTabToBackground} onBrowserForceClose={closeBackgroundBrowserTab} onSelectionSubmit={sendPreviewSelection} reviewAnnotations={currentReviewAnnotations} reviewUndoMessage={currentReviewUndoMessage} onAddReviewAnnotation={addReviewAnnotation} onUpdateReviewAnnotation={updateReviewAnnotation} onDeleteReviewAnnotation={deleteReviewAnnotation} onClearReviewAnnotations={clearReviewAnnotations} onUndoReviewAnnotations={undoReviewAnnotations} onDismissReviewUndo={dismissReviewUndo} onSendReviewAnnotations={sendReviewAnnotations} onInsertReviewAnnotations={insertReviewAnnotations} onPublishFile={(relativePath, name) => openGalleryDraft({ path: relativePath, title: name, kind: "file" })} dockableApps={dockablePanelApps} pinnedPanelAppIds={pinnedPanelAppIdSet} onDockPanelApp={(app) => void runGalleryApp(app)} onTogglePinPanelApp={togglePinPanelApp} onReloadPanelApp={reloadPanelApp} onUndockPanelApp={undockPanelApp} onDevelopPanelApp={developPanelApp} onCreateMicroApp={createMicroAppForWorkspace} />
          ) : (
            <ArtifactPreview key="empty-state" tabs={[]} activeTabId="" onSelectTab={selectPreviewTab} onCloseTab={closePreviewTab} onCloseTabs={closePreviewTabs} onOpenArtifact={openArtifactPreview} onAddBrowser={openBrowserPreview} onAddTerminal={openTerminalPreview} onAddSsh={openSshPanel} onSshConnect={openSshTerminalHost} onOpenSshBatch={openSshBatchWorkbench} onAddFile={() => void openManualFilePreview()} onBrowserPickSend={sendPickedElement} onSelectionSubmit={sendPreviewSelection} reviewAnnotations={currentReviewAnnotations} reviewUndoMessage={currentReviewUndoMessage} onAddReviewAnnotation={addReviewAnnotation} onUpdateReviewAnnotation={updateReviewAnnotation} onDeleteReviewAnnotation={deleteReviewAnnotation} onClearReviewAnnotations={clearReviewAnnotations} onUndoReviewAnnotations={undoReviewAnnotations} onDismissReviewUndo={dismissReviewUndo} onSendReviewAnnotations={sendReviewAnnotations} onInsertReviewAnnotations={insertReviewAnnotations} />
          )}</ExitWrap>}
          </>)}
          {automationCenterPresence.rendered && (
            <ExitWrap exiting={automationCenterPresence.exiting}>
              <AutomationCenter
                models={models}
                providers={providers}
                settings={settings}
                workspacePath={activeWorkspace}
                activeAgentId={activeAgentId}
                permissions={permissions}
                backgroundBrowsers={backgroundBrowserSessions}
                onOpenBackgroundBrowser={openBackgroundBrowserTab}
                initialTab={automationCenterTab}
                initialTaskId={automationCenterTaskId}
                initialSelection={automationCenterSelection}
                highlight={automationCenterHighlight}
                onClose={closeAutomationCenter}
                onOpenSession={closeAutomationCenter}
                onOpenArtifact={(artifact) => { closeAutomationCenter(); openArtifactPreview(artifact); }}
                onOpenFile={(relativePath, ws) => { closeAutomationCenter(); void openFilePreview(relativePath, ws); }}
                onOpenFileDiff={(ws, relativePath) => { closeAutomationCenter(); void openRunFileDiff(ws, relativePath); }}
                onHandoffTodo={handleHandoffCalendarTodo}
                onOpenWorkspace={openWorkspaceFromDigest}
                onTabChange={setAutomationCenterTab}
              />
            </ExitWrap>
          )}
          {memoryCenterPresence.rendered && (
            <ExitWrap exiting={memoryCenterPresence.exiting}>
              <MemoryCenter
                onClose={closeMemoryCenter}
                initialEntryId={memoryCenterEntryId}
              />
            </ExitWrap>
          )}
          {contextCenterPresence.rendered && (
            <ExitWrap exiting={contextCenterPresence.exiting}>
              <ContextCenter onClose={closeContextCenter} />
            </ExitWrap>
          )}
        </div>
      </main>

      {updateInstallPresence.rendered && appUpdateState && (
        <ExitWrap exiting={updateInstallPresence.exiting}>
          <UpdateInstallDialog
            appState={appUpdateState}
            currentVersion={appUpdateState.currentVersion || appVersion || "dev"}
            onInstall={() => {
              void window.piDesktop.send({ type: "intranet-update.app.install", silent: true });
            }}
            onRetryDownload={() => {
              pendingAutoOpenInstallRef.current = true;
              setUpdateInstallDialogOpen(false);
              void window.piDesktop.send({
                type: "intranet-update.app.download",
                requestId: `sidebar-appdl-${Date.now()}`
              });
            }}
            onLater={() => setUpdateInstallDialogOpen(false)}
            onOpenDetails={() => {
              setUpdateInstallDialogOpen(false);
              openSettings("updates");
            }}
          />
        </ExitWrap>
      )}
      {onboardingPresence.rendered && (
        <ExitWrap exiting={onboardingPresence.exiting}>
          <FirstRunOnboarding
            appVersion={appVersion}
            settings={settings}
            onComplete={completeOnboarding}
            onSkip={() => setOnboardingOpen(false)}
          />
        </ExitWrap>
      )}
      {settingsPresence.rendered && <ExitWrap exiting={settingsPresence.exiting}><SettingsDialog settings={settings} models={models} providers={providers} resources={resources} workspaceOpen={Boolean(activeWorkspace)} workspacePath={activeWorkspace} initialTab={settingsInitialTab} jevKeyConfigured={jevKeyConfigured} registerClose={registerSettingsClose} onClose={() => { setSettingsOpen(false); setSettingsInitialTab(undefined); }} onCreateInSession={() => void createNewSession()} onInvokeSkill={invokeSkillInComposer} onOpenWorkbench={() => openAutomationCenter()} onOpenMemoryCenter={() => openMemoryCenter()} /></ExitWrap>}
      {permissionPresence.rendered && (() => { const permission = permissionPresence.value; return permission ? <ExitWrap exiting={permissionPresence.exiting}><PermissionDialog request={permission} sessionTitle={sessionSummaries.find((item) => item.id === permission.principal.sessionId)?.title} /></ExitWrap> : null; })()}
      <ComputerPreviewFloat
        frames={activeComputerPreviews}
        busy={runtimeBusy}
        onDismiss={(sessionId, hwnd) => void window.piDesktop.send({ type: "computer.preview.dismiss", sessionId, hwnd })}
        onFocus={(hwnd) => void window.piDesktop.send({ type: "computer.preview.focus", hwnd })}
        onAbort={(sessionId) => void window.piDesktop.send({ type: "session.abort", sessionId })}
      />
      {transcriptPresence.rendered && (() => { const transcriptTarget = transcriptPresence.value; return transcriptTarget ? <ExitWrap exiting={transcriptPresence.exiting}><DelegationTranscript delegation={transcriptTarget} onClose={() => setTranscriptTarget(undefined)} onOpenArtifact={openArtifactPreview} /></ExitWrap> : null; })()}
      {galleryWallOpen && (
        <GalleryWallDialog
          apps={galleryApps}
          workspace={activeWorkspace}
          services={galleryServices}
          startingAppIds={startingGalleryIds}
          pinnedAppIds={pinnedPanelAppIdSet}
          onRun={(app) => {
            // 纯后台服务不打开页面：留在弹窗里方便直接盯「运行中的服务」看板的启动进度与日志。
            if (!(app.kind === "server" && galleryRunMode(app) === "background")) setGalleryWallOpen(false);
            void runGalleryApp(app);
          }}
          onRunFloating={(app) => {
            setGalleryWallOpen(false);
            void runGalleryAppFloating(app);
          }}
          onDevelop={(app) => { setGalleryWallOpen(false); developGalleryApp(app); }}
          onRemove={setGalleryRemovingApp}
          onReveal={(app) => void revealGalleryApp(app)}
          onData={(app) => { setGalleryWallOpen(false); setGalleryDataApp(app); }}
          onEdit={(app) => setGalleryEditingApp(app)}
          onTogglePin={togglePinGalleryApp}
          onShare={setGalleryShareApp}
          onImportPackage={(path) => void importGalleryPackage(path)}
          onFork={(app) => void forkGalleryApp(app)}
          onMarketPreparedInstall={openMarketPreparedInstall}
          onPublish={() => { setGalleryWallOpen(false); openGalleryDraft(); }}
          onOpenServicePage={openGalleryServicePage}
          onStopService={(service) => void stopGalleryService(service)}
          onRestartService={(service) => void restartGalleryService(service)}
          onStopAllServices={() => void stopAllGalleryServices()}
          onClose={() => setGalleryWallOpen(false)}
        />
      )}
      {galleryShareApp && (
        <GalleryShareDialog
          app={galleryShareApp}
          onAskAiFix={fixGalleryPortabilityWithAi}
          onClose={() => setGalleryShareApp(undefined)}
        />
      )}
      {galleryImportTarget && (
        <GalleryImportDialog
          packagePath={galleryImportTarget.packagePath}
          initialInspect={galleryImportTarget.initialInspect}
          source={galleryImportTarget.source}
          marketBaseUrl={galleryImportTarget.marketBaseUrl}
          onClose={() => setGalleryImportTarget(undefined)}
        />
      )}
      {galleryDataApp && <GalleryDataDialog app={galleryDataApp} onClose={() => setGalleryDataApp(undefined)} />}
      {galleryEditingApp && (
        <GalleryEditDialog
          app={galleryEditingApp}
          models={models}
          onSubmit={(patch, cover) => { void updateGalleryApp(galleryEditingApp, patch, cover); }}
          onClose={() => setGalleryEditingApp(undefined)}
        />
      )}
      {galleryRemovingApp && (
        <GalleryRemoveDialog
          app={galleryRemovingApp}
          liveServicesCount={galleryServices.filter((service) => service.appId === galleryRemovingApp.id && galleryServiceLive(service)).length}
          onConfirm={(options) => { void removeGalleryAppConfirmed(galleryRemovingApp, options); }}
          onClose={() => setGalleryRemovingApp(undefined)}
        />
      )}
      {galleryDraftOpen && (
        <GalleryPublishDialog
          initial={galleryDraftInitial}
          workspace={galleryDraftInitial?.workspace ?? activeWorkspace}
          models={models}
          onSubmit={(draft) => { void publishGalleryDraft(draft).catch((error) => setMessageActionError(error instanceof Error ? error.message : "发布失败")); }}
          onClose={() => { setGalleryDraftOpen(false); setGalleryDraftInitial(undefined); }}
        />
      )}
      <CommandPalette
        open={paletteOpen}
        actions={paletteActions}
        onClose={() => setPaletteOpen(false)}
        sessionSearch={paletteSearch}
        agents={settings.agents}
        onSearchQueryChange={setPaletteSessionQuery}
        onOpenHit={openSearchHit}
      />
      {contextMenu && <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextMenu.items} onClose={() => setContextMenu(null)} />}
      {renamePresence.rendered && (() => { const renameSession = renamePresence.value; if (!renameSession) return null; return (
        <ExitWrap exiting={renamePresence.exiting}>
        <div className="modal-backdrop permission-backdrop in-chat" onClick={() => setRenameSession(null)}>
          <div className="permission-dialog extension-ui-dialog" role="dialog" aria-modal="true" aria-label="重命名会话" onClick={(event) => event.stopPropagation()}>
            <header><div className="risk-icon command"><Pencil size={20} /></div><div><h2>重命名会话</h2></div></header>
            <form onSubmit={(event) => { event.preventDefault(); const title = renameValue.trim(); if (title) { void window.piDesktop.send({ type: "session.rename", path: renameSession.path, title }); setRenameSession(null); } }}>
              <div className="field"><label>会话名称</label><input value={renameValue} placeholder="输入会话名称" autoFocus onChange={(event) => setRenameValue(event.target.value)} /></div>
              <footer><button className="secondary-button" type="button" onClick={() => setRenameSession(null)}>取消</button><button className="primary-button" type="submit" disabled={!renameValue.trim()}>确定</button></footer>
            </form>
          </div>
        </div>
        </ExitWrap>
      ); })()}
      {deletePresence.rendered && (() => { const pending = deletePresence.value; if (!pending) return null; const bulk = pending.mode === "bulk"; return (
        <ExitWrap exiting={deletePresence.exiting}>
        <div className="modal-backdrop permission-backdrop in-chat" onClick={() => setDeleteSession(null)}>
          <div className="permission-dialog" role="alertdialog" aria-modal="true" aria-label="删除会话" onClick={(event) => event.stopPropagation()}>
            <header><div className="risk-icon outside-workspace"><Trash2 size={20} /></div><div><h2>{bulk ? `删除 ${pending.paths.length} 个会话？` : `删除会话「${pending.title}」？`}</h2><p>{bulk ? "将永久删除这些会话及其关联的任务清单、计划与快照，此操作不可恢复。" : "将永久删除该会话及其关联的任务清单，此操作不可恢复。"}</p></div></header>
            <footer><button className="secondary-button" type="button" onClick={() => setDeleteSession(null)}>取消</button><button className="danger-button" type="button" onClick={() => {
              // 单条删除保持原命令与文案；批量走 deleteMany，只触发一次列表刷新。
              const only = pending.paths[0];
              void (bulk || !only ? window.piDesktop.send({ type: "session.deleteMany", paths: pending.paths }) : window.piDesktop.send({ type: "session.delete", path: only }));
              setDeleteSession(null);
              setSelectedSessionPaths({});
              setSessionMultiSelect(false);
            }}>删除</button></footer>
          </div>
        </div>
        </ExitWrap>
      ); })()}
      {rollbackPresence.rendered && (() => { const rollbackTarget = rollbackPresence.value; if (!rollbackTarget) return null; return (
        <ExitWrap exiting={rollbackPresence.exiting}>
        <div className="modal-backdrop permission-backdrop in-chat" onClick={() => setRollbackTarget(null)}>
          <div className="permission-dialog" role="alertdialog" aria-modal="true" aria-label="回滚文件" onClick={(event) => event.stopPropagation()}>
            <header><div className="risk-icon write"><History size={20} /></div><div><h2>回滚文件「{rollbackTarget.file.relativePath.split("/").at(-1)}」？</h2><p>{rollbackTarget.file.workspace ? `${rollbackTarget.file.workspace.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1)}/${rollbackTarget.file.relativePath}` : rollbackTarget.file.relativePath}</p><p>该文件将恢复到本次改动前的状态；若它是本次新建的文件则会被删除，当前内容会被覆盖。</p></div></header>
            <footer>
              <button className="secondary-button" type="button" onClick={() => setRollbackTarget(null)}>取消</button>
              <button
                className="primary-button"
                type="button"
                onClick={() => {
                  void window.piDesktop.send({
                    type: "checkpoint.rollback",
                    sessionId: rollbackTarget.sessionId,
                    targets: [{
                      relativePath: rollbackTarget.file.relativePath,
                      ...(rollbackTarget.file.workspace ? { workspace: rollbackTarget.file.workspace } : {}),
                      toolCallIds: rollbackTarget.file.toolCallIds
                    }]
                  });
                  setRollbackTarget(null);
                }}
              >回滚</button>
            </footer>
          </div>
        </div>
        </ExitWrap>
      ); })()}
      {groupModalState ? (
        <WorkspaceGroupModal
          group={groupModalState.group}
          initialWorkspaces={groupModalState.initialWorkspaces}
          allGroups={workspaceGroups}
          knownWorkspaces={workspacePaths}
          agents={settings.agents}
          onClose={() => setGroupModalState(null)}
        />
      ) : null}
      {checkpointToast && (
        <div className="error-toast checkpoint-toast" data-surface="toast"><History size={18} /><span>{checkpointToast}</span><button className="icon-button" type="button" title="关闭提示" aria-label="关闭提示" onClick={() => setCheckpointToast(undefined)}><X size={16} /></button></div>
      )}
      {galleryToast && (
        <div className="error-toast checkpoint-toast" data-surface="toast"><LayoutGrid size={18} /><span>{galleryToast}</span><button className="icon-button" type="button" title="关闭提示" aria-label="关闭提示" onClick={() => setGalleryToast(undefined)}><X size={16} /></button></div>
      )}
      {galleryDevToast && (
        <div className="error-toast checkpoint-toast" data-surface="toast"><FolderOpen size={18} /><span>{galleryDevToast}</span><button className="icon-button" type="button" title="关闭提示" aria-label="关闭提示" onClick={() => setGalleryDevToast(undefined)}><X size={16} /></button></div>
      )}
      {hookToast && (
        <div className="error-toast checkpoint-toast" data-surface="toast"><AlertCircle size={18} /><span>{hookToast}</span><button className="icon-button" type="button" title="关闭提示" aria-label="关闭提示" onClick={() => setHookToast(undefined)}><X size={16} /></button></div>
      )}
      {automationToast && (
        <div className={`error-toast checkpoint-toast${automationToast.runId ? " with-action" : ""}`} data-surface="toast"><Zap size={18} /><span>{automationToast.message}</span>{automationToast.runId && <button className="toast-action" type="button" title="打开运行记录" aria-label="查看运行结果" onClick={() => viewAutomationRun(automationToast.runId!)}>查看结果</button>}<button className="icon-button" type="button" title="关闭提示" aria-label="关闭提示" onClick={() => setAutomationToast(undefined)}><X size={16} /></button></div>
      )}
      {deleteWorkspacePresence.rendered && (() => { const pending = deleteWorkspacePresence.value; if (!pending) return null; return (
        <ExitWrap exiting={deleteWorkspacePresence.exiting}>
        <div className="modal-backdrop permission-backdrop in-chat" onClick={() => setDeleteWorkspace(null)}>
          <div className="permission-dialog" role="alertdialog" aria-modal="true" aria-label="删除工作区全部会话" onClick={(event) => event.stopPropagation()}>
            <header><div className="risk-icon outside-workspace"><Trash2 size={20} /></div><div><h2>删除工作区「{pending.name}」的全部会话？</h2><p>{`将永久删除该工作区下的 ${pending.paths.length} 个会话${pending.runningCount > 0 ? `（其中 ${pending.runningCount} 个正在运行）` : ""}，此操作不可恢复。工作区目录本身不会删除。`}</p><p title={pending.workspace}>{pending.workspace}</p></div></header>
            <footer><button className="secondary-button" type="button" onClick={() => setDeleteWorkspace(null)}>取消</button><button className="danger-button" type="button" onClick={() => {
              // 使用全量 sessionSummaries 统计出的完整路径列表；失败由运行时 log toast 呈现，前端不伪装成功。
              void window.piDesktop.send({ type: "session.deleteMany", paths: pending.paths }).catch((error: unknown) => setMessageActionError(error instanceof Error ? error.message : "删除工作区会话失败"));
              setDeleteWorkspace(null);
            }}>删除</button></footer>
          </div>
        </div>
        </ExitWrap>
      ); })()}
      {error && <div className="error-toast" data-surface="toast"><AlertCircle size={18} /><span>{error}</span><button className="icon-button" type="button" title="关闭提示" aria-label="关闭提示" onClick={clearError}><X size={16} /></button></div>}
      {messageActionError && <div className="error-toast" data-surface="toast"><AlertCircle size={18} /><span>{messageActionError}</span><button className="icon-button" type="button" title="关闭提示" aria-label="关闭提示" onClick={() => setMessageActionError(undefined)}><X size={16} /></button></div>}
    </div>
  );
}
