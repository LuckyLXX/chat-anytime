import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import {
  Bell,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderOpen,
  ImagePlus,
  Layers,
  MessageSquarePlus,
  Pencil,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Route,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users
} from "lucide-react";
import type {
  AccessMode,
  DesktopSettings,
  DivBubbleMode,
  ImChannelConfig,
  ModelOption,
  PersonalAutonomySettings,
  PersonalCallbackPolicy,
  PersonalDispatchIntelAgent,
  PersonalDispatchIntelWorkspace,
  PersonalDispatchRoute,
  PersonalModeSettings,
  PersonalProactiveMode,
  PersonalProactiveRhythmSettings,
  ProviderOption,
  ThinkingLevel,
  WorkspaceGroup
} from "../../shared/protocol";
import {
  effectivePersonalCallbackPolicy,
  effectivePersonalDigestIntervalSeconds,
  effectivePersonalProactiveMode,
  effectivePersonalWorkerAccessMode,
  normalizePersonalWorkspaceKey,
  personalChannelEnabled,
  PERSONAL_BUILTIN_AGENT_ID,
  PERSONAL_DEFAULT_DIGEST_INTERVAL_SECONDS,
  PERSONAL_DEFAULT_NAME,
  PERSONAL_DEFAULT_TAGLINE,
  resolvePersonalAvatar,
  resolvePersonalDisplayName,
  resolvePersonalPrimaryChannel,
  resolvePersonalTagline
} from "../../shared/personal";
import { thinkingLevelLabels } from "../../shared/locale";
import { THINKING_LEVELS } from "../../shared/thinking-levels";
import { AgentAvatar, readAvatarFileAsDataUrl } from "./components/AgentAvatar";
import { ModelSelect } from "./components/ModelSelect";
import { selectableCatalogModels } from "./lib/model-list";
import { useDesktopStore } from "./store";

type PersonalSettingsSection = "basics" | "roster" | "rhythm" | "safety";

interface PersonalSettingsProps {
  settings: DesktopSettings;
  models: ModelOption[];
  providers: ProviderOption[];
  onOpenImSettings(): void;
  onOpenWebhookSettings?(): void;
  onOpenMemoryCenter?(): void;
}

const EMPTY_GROUPS: WorkspaceGroup[] = [];

function PersonalWorkspaceGroupsSummary({ agents }: { agents: DesktopSettings["agents"] }): ReactNode {
  const workspaceGroups = useDesktopStore((state) => state.snapshot.workspaceGroups ?? EMPTY_GROUPS);
  if (workspaceGroups.length === 0) return null;
  const agentNameById = new Map(agents.map((item) => [item.id, item.name]));
  return (
    <div className="personal-groups-summary">
      <div className="personal-groups-summary-head">
        <strong><Layers size={14} />工作区分组（已自动接入）</strong>
        <small>{workspaceGroups.length} 组 · 在工程侧栏管理</small>
      </div>
      <div className="personal-groups-summary-list">
        {workspaceGroups.map((group) => {
          const defaultAgent = group.defaultAgentId
            ? (agentNameById.get(group.defaultAgentId) ?? group.defaultAgentId)
            : "自动匹配";
          return (
            <div className="personal-groups-summary-card" key={group.id}>
              <div className="personal-groups-summary-card-head">
                <strong>{group.name}</strong>
                <em>{group.workspaces.length} 个目录</em>
                {group.aliases.length > 0 ? <em>别名：{group.aliases.join(" / ")}</em> : null}
                <em>助手：{defaultAgent}</em>
                {group.accessMode ? <em>上限：{group.accessMode}</em> : null}
                {group.worktreeIsolation ? <em>Worktree</em> : null}
              </div>
              {group.note ? <small>{group.note}</small> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface PersonalRouteDraft {
  id: string;
  name: string;
  aliasesText: string;
  workspace: string;
  agentId: string;
  note: string;
  accessMode: string;
  worktreeIsolation: boolean;
}

interface PersonalDraft {
  name: string;
  avatar: string;
  tagline: string;
  agentId: string;
  systemPrompt: string;
  defaultModel: string;
  defaultThinkingLevel: string;
  divMode: string;
  primaryChannelId: string;
  channelEnabled: boolean;
  multiChannelEnabled: boolean;
  autoStartHidden: boolean;
  morningBriefingEnabled: boolean;
  morningBriefingTime: string;
  todoReminderEnabled: boolean;
  todoReminderLeadMinutes: number;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  preCompactionFlushEnabled: boolean;
  idleMemoryDreamEnabled: boolean;
  foregroundQuickReadEnabled: boolean;
  workerAccessMode: AccessMode;
  proactiveMode: PersonalProactiveMode;
  callbackPolicy: PersonalCallbackPolicy;
  callbackDigestIntervalSeconds: number;
  homeWorkspace: string;
  routes: PersonalRouteDraft[];
  allowedAgentIds: string[];
}

const DIV_MODE_OPTIONS: Array<{ value: DivBubbleMode; label: string }> = [
  { value: "off", label: "关闭（纯 Markdown）" },
  { value: "auto", label: "智能判断" },
  { value: "always", label: "始终开启" }
];

const WORKER_ACCESS_OPTIONS: Array<{ value: AccessMode; label: string; desc: string }> = [
  { value: "workspace", label: "工作区读写 + 审批回传（推荐）", desc: "目标目录内编辑放行，命令/越界/SSH/浏览器走审批" },
  { value: "ask", label: "每次询问", desc: "所有写文件与命令均需桌面或飞书确认" },
  { value: "full", label: "完全访问（无人值守）", desc: "后台全自动执行，适合高度信任的仓库与定时任务" },
  { value: "read-only", label: "只读模式", desc: "仅允许检索、分析与汇报，禁止写文件或副作用命令" }
];

const PROACTIVE_MODE_OPTIONS: Array<{ value: PersonalProactiveMode; label: string; desc: string }> = [
  { value: "auto", label: "自动执行（auto）", desc: "定时巡检与主动任务到点直接执行" },
  { value: "observe", label: "影子演练（observe · 推荐）", desc: "先生成「拟派单建议卡」，你一键批准后再执行" },
  { value: "off", label: "关闭主动触发（off）", desc: "仅响应你的显式对话与 @直呼，跳过主动巡检" }
];

const CALLBACK_POLICY_OPTIONS: Array<{ value: PersonalCallbackPolicy; label: string; desc: string }> = [
  { value: "digest", label: "阶段播报 + 全部完成汇总（推荐）", desc: "多任务并行按间隔简短播报，全部完成后统一汇总" },
  { value: "batch-only", label: "仅全部完成后统一汇总", desc: "并行期间保持主线安静，完成后一次汇报" },
  { value: "immediate", label: "逐条即时汇报", desc: "每完成一个任务立即回报主线" }
];

const DIGEST_INTERVAL_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 60, label: "每 1 分钟" },
  { value: 120, label: "每 2 分钟" },
  { value: 180, label: "每 3 分钟（默认）" },
  { value: 300, label: "每 5 分钟" },
  { value: 600, label: "每 10 分钟" }
];

const TODO_LEAD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 5, label: "提前 5 分钟" },
  { value: 10, label: "提前 10 分钟" },
  { value: 15, label: "提前 15 分钟" },
  { value: 30, label: "提前 30 分钟" },
  { value: 60, label: "提前 1 小时" }
];

function channelLabel(channel: ImChannelConfig): string {
  if (channel.label?.trim()) return channel.label.trim();
  return channel.kind === "feishu" ? "飞书" : channel.id;
}

function workspaceBasename(path: string): string {
  const parts = path.trim().split(/[\\/]/u).filter(Boolean);
  return parts.at(-1) ?? path;
}

function parseAliasesText(text: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of text.split(/[,，;；\n]+/u)) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

function routesToDraft(routes?: PersonalDispatchRoute[]): PersonalRouteDraft[] {
  return (routes ?? []).map((route) => ({
    id: route.id,
    name: route.name,
    aliasesText: route.aliases.join(", "),
    workspace: route.workspace,
    agentId: route.agentId ?? "",
    note: route.note ?? "",
    accessMode: route.accessMode ?? "",
    worktreeIsolation: route.worktreeIsolation === true
  }));
}

function draftToRoutes(routes: PersonalRouteDraft[]): PersonalDispatchRoute[] {
  const list: PersonalDispatchRoute[] = [];
  for (const item of routes) {
    const name = item.name.trim();
    const workspace = item.workspace.trim();
    if (!name || !workspace) continue;
    list.push({
      id: item.id,
      name,
      aliases: parseAliasesText(item.aliasesText),
      workspace,
      ...(item.agentId.trim() ? { agentId: item.agentId.trim() } : {}),
      ...(item.note.trim() ? { note: item.note.trim() } : {}),
      ...(item.accessMode ? { accessMode: item.accessMode as AccessMode } : {}),
      ...(item.worktreeIsolation ? { worktreeIsolation: true } : {})
    });
  }
  return list;
}

function draftFromSettings(personal?: PersonalModeSettings): PersonalDraft {
  return {
    name: personal?.name ?? "",
    avatar: personal?.avatar ?? "",
    tagline: personal?.tagline ?? "",
    agentId: personal?.agentId && personal.agentId !== PERSONAL_BUILTIN_AGENT_ID ? personal.agentId : "",
    systemPrompt: personal?.systemPrompt ?? "",
    defaultModel: personal?.defaultModel ? `${personal.defaultModel.provider}/${personal.defaultModel.id}` : "",
    defaultThinkingLevel: personal?.defaultThinkingLevel ?? "",
    divMode: personal?.divMode ?? "",
    primaryChannelId: personal?.primaryChannelId ?? "",
    channelEnabled: personalChannelEnabled(personal),
    multiChannelEnabled: personal?.multiChannelEnabled === true,
    autoStartHidden: personal?.autoStartHidden === true,
    morningBriefingEnabled: personal?.proactiveRhythm?.morningBriefingEnabled === true,
    morningBriefingTime: personal?.proactiveRhythm?.morningBriefingTime ?? "09:00",
    todoReminderEnabled: personal?.proactiveRhythm?.todoReminderEnabled === true,
    todoReminderLeadMinutes: personal?.proactiveRhythm?.todoReminderLeadMinutes ?? 15,
    quietHoursEnabled: personal?.proactiveRhythm?.quietHoursEnabled === true,
    quietHoursStart: personal?.proactiveRhythm?.quietHoursStart ?? "22:30",
    quietHoursEnd: personal?.proactiveRhythm?.quietHoursEnd ?? "08:00",
    preCompactionFlushEnabled: personal?.autonomy?.preCompactionFlushEnabled === true,
    idleMemoryDreamEnabled: personal?.autonomy?.idleMemoryDreamEnabled === true,
    foregroundQuickReadEnabled: personal?.autonomy?.foregroundQuickReadEnabled === true,
    workerAccessMode: effectivePersonalWorkerAccessMode(personal),
    proactiveMode: effectivePersonalProactiveMode(personal),
    callbackPolicy: effectivePersonalCallbackPolicy(personal),
    callbackDigestIntervalSeconds: effectivePersonalDigestIntervalSeconds(personal),
    homeWorkspace: personal?.homeWorkspace ?? "",
    routes: routesToDraft(personal?.routes),
    allowedAgentIds: [...(personal?.allowedAgentIds ?? [])]
  };
}

function parseModelValue(value: string): { provider: string; id: string } | undefined {
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash >= trimmed.length - 1) return undefined;
  return { provider: trimmed.slice(0, slash), id: trimmed.slice(slash + 1) };
}

export function PersonalSettings({
  settings,
  models,
  providers,
  onOpenImSettings,
  onOpenWebhookSettings,
  onOpenMemoryCenter
}: PersonalSettingsProps): ReactNode {
  const imStatus = useDesktopStore((state) => state.imStatus);
  const recentWorkspaces = useDesktopStore((state) => state.snapshot.recentWorkspaces);
  const personalIntel = useDesktopStore((state) => state.personalIntel);
  const personalRules = useDesktopStore((state) => state.personalRules);
  const personalAutonomy = useDesktopStore((state) => state.personalAutonomy);
  const personal = settings.personal;
  const personalEnabled = personal?.enabled === true;

  const [section, setSection] = useState<PersonalSettingsSection>("basics");
  const [draft, setDraft] = useState<PersonalDraft>(() => draftFromSettings(personal));
  const [expandedRouteIds, setExpandedRouteIds] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [resettingThread, setResettingThread] = useState(false);
  const [intelExpanded, setIntelExpanded] = useState(false);
  const [autonomyExpanded, setAutonomyExpanded] = useState(() => Boolean(
    personal?.autonomy?.preCompactionFlushEnabled
    || personal?.autonomy?.idleMemoryDreamEnabled
    || personal?.autonomy?.foregroundQuickReadEnabled
  ));
  const [intelLoading, setIntelLoading] = useState(false);
  const [intelResetting, setIntelResetting] = useState(false);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [pinnedNotice, setPinnedNotice] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const routesSectionRef = useRef<HTMLDivElement>(null);

  async function handleAvatarChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(undefined);
    try {
      const dataUrl = await readAvatarFileAsDataUrl(file);
      setDraft((cur) => ({ ...cur, avatar: dataUrl }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "上传总控头像失败");
    }
  }

  const syncKey = JSON.stringify({
    name: personal?.name ?? "",
    avatar: personal?.avatar ?? "",
    tagline: personal?.tagline ?? "",
    agentId: personal?.agentId ?? "",
    systemPrompt: personal?.systemPrompt ?? "",
    defaultModel: personal?.defaultModel ?? null,
    defaultThinkingLevel: personal?.defaultThinkingLevel ?? "",
    divMode: personal?.divMode ?? "",
    primaryChannelId: personal?.primaryChannelId ?? "",
    channelEnabled: personalChannelEnabled(personal),
    multiChannelEnabled: personal?.multiChannelEnabled === true,
    autoStartHidden: personal?.autoStartHidden === true,
    proactiveRhythm: personal?.proactiveRhythm ?? null,
    autonomy: personal?.autonomy ?? null,
    workerAccessMode: personal?.workerAccessMode ?? "",
    proactiveMode: effectivePersonalProactiveMode(personal),
    callbackPolicy: effectivePersonalCallbackPolicy(personal),
    callbackDigestIntervalSeconds: effectivePersonalDigestIntervalSeconds(personal),
    homeWorkspace: personal?.homeWorkspace ?? "",
    routes: personal?.routes ?? [],
    allowedAgentIds: personal?.allowedAgentIds ?? []
  });
  useEffect(() => {
    setDraft(draftFromSettings(personal));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey]);

  // 切入「安全与权限」分段时自动加载已习得的放行规则与深度自治状态，免去额外展开点击。
  useEffect(() => {
    if (section !== "safety") return;
    void requestPermissionRules();
    void window.piDesktop.send({ type: "personal.autonomy.get" }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  const configuredModels = useMemo(
    () => selectableCatalogModels(models).filter((model) => model.configured),
    [models]
  );
  const selectableAgents = useMemo(
    () => settings.agents.filter((agent) => !agent.archived && agent.id !== PERSONAL_BUILTIN_AGENT_ID),
    [settings.agents]
  );
  const agentNameById = useMemo(
    () => new Map(selectableAgents.map((agent) => [agent.id, agent.name])),
    [selectableAgents]
  );
  const imChannels = settings.im?.channels ?? [];
  const imMasterEnabled = settings.im?.enabled === true;

  const routedWorkspaceKeys = useMemo(
    () => new Set(draft.routes.filter((r) => r.workspace.trim()).map((r) => normalizePersonalWorkspaceKey(r.workspace))),
    [draft.routes]
  );
  const unroutedRecentWorkspaces = useMemo(
    () => recentWorkspaces.filter((item) => !item.missing && !routedWorkspaceKeys.has(normalizePersonalWorkspaceKey(item.path))).slice(0, 6),
    [recentWorkspaces, routedWorkspaceKeys]
  );

  const previewSettings: PersonalModeSettings = useMemo(() => {
    const parsedModel = parseModelValue(draft.defaultModel);
    const normalizedRoutes = draftToRoutes(draft.routes);
    const proactiveRhythm: PersonalProactiveRhythmSettings | undefined = (
      draft.morningBriefingEnabled || draft.todoReminderEnabled || draft.quietHoursEnabled
    )
      ? {
          ...(draft.morningBriefingEnabled ? { morningBriefingEnabled: true, morningBriefingTime: draft.morningBriefingTime || "09:00" } : {}),
          ...(draft.todoReminderEnabled ? { todoReminderEnabled: true, todoReminderLeadMinutes: draft.todoReminderLeadMinutes } : {}),
          ...(draft.quietHoursEnabled ? { quietHoursEnabled: true, quietHoursStart: draft.quietHoursStart || "22:30", quietHoursEnd: draft.quietHoursEnd || "08:00" } : {})
        }
      : undefined;
    const autonomy: PersonalAutonomySettings | undefined = (
      draft.preCompactionFlushEnabled || draft.idleMemoryDreamEnabled || draft.foregroundQuickReadEnabled
    )
      ? {
          ...(draft.preCompactionFlushEnabled ? { preCompactionFlushEnabled: true } : {}),
          ...(draft.idleMemoryDreamEnabled ? { idleMemoryDreamEnabled: true } : {}),
          ...(draft.foregroundQuickReadEnabled ? { foregroundQuickReadEnabled: true } : {})
        }
      : undefined;
    return {
      enabled: true,
      ...(draft.name.trim() ? { name: draft.name.trim() } : {}),
      ...(draft.avatar.trim() ? { avatar: draft.avatar.trim() } : {}),
      ...(draft.tagline.trim() ? { tagline: draft.tagline.trim() } : {}),
      ...(draft.systemPrompt.trim() ? { systemPrompt: draft.systemPrompt.trim() } : {}),
      ...(parsedModel ? { defaultModel: parsedModel } : {}),
      ...(draft.defaultThinkingLevel ? { defaultThinkingLevel: draft.defaultThinkingLevel as ThinkingLevel } : {}),
      ...(draft.divMode ? { divMode: draft.divMode as DivBubbleMode } : {}),
      ...(draft.agentId.trim() ? { agentId: draft.agentId.trim() } : {}),
      ...(draft.primaryChannelId.trim() ? { primaryChannelId: draft.primaryChannelId.trim() } : {}),
      ...(draft.channelEnabled ? {} : { channelEnabled: false }),
      ...(draft.multiChannelEnabled ? { multiChannelEnabled: true } : {}),
      ...(draft.autoStartHidden ? { autoStartHidden: true } : {}),
      ...(proactiveRhythm ? { proactiveRhythm } : {}),
      ...(autonomy ? { autonomy } : {}),
      workerAccessMode: draft.workerAccessMode,
      ...(draft.proactiveMode !== "auto" ? { proactiveMode: draft.proactiveMode } : {}),
      ...(draft.callbackPolicy !== "digest" ? { callbackPolicy: draft.callbackPolicy } : {}),
      ...(draft.callbackPolicy === "digest" && draft.callbackDigestIntervalSeconds !== PERSONAL_DEFAULT_DIGEST_INTERVAL_SECONDS
        ? { callbackDigestIntervalSeconds: draft.callbackDigestIntervalSeconds }
        : {}),
      ...(draft.homeWorkspace.trim() ? { homeWorkspace: draft.homeWorkspace.trim() } : {}),
      ...(normalizedRoutes.length > 0 ? { routes: normalizedRoutes } : {}),
      ...(draft.allowedAgentIds.length > 0 ? { allowedAgentIds: draft.allowedAgentIds } : {}),
      ...(personal?.mainSessionPath ? { mainSessionPath: personal.mainSessionPath } : {})
    };
  }, [draft, personal?.mainSessionPath]);

  const previewDisplayName = resolvePersonalDisplayName(settings.agents, previewSettings);
  const previewAvatar = resolvePersonalAvatar(settings.agents, previewSettings);
  const previewTagline = resolvePersonalTagline(settings.agents, previewSettings);
  const previewPrimaryChannel = resolvePersonalPrimaryChannel(settings.im, previewSettings);
  const previewPrimaryStatus = previewPrimaryChannel
    ? imStatus?.channels.find((item) => item.channelId === previewPrimaryChannel.id)
    : undefined;
  const suspendedChannels = previewPrimaryChannel
    ? imChannels.filter((channel) => channel.id !== previewPrimaryChannel.id && channel.enabled)
    : [];
  const hasActiveRhythm = draft.morningBriefingEnabled || draft.todoReminderEnabled || draft.quietHoursEnabled;

  function addRoute(preset?: { name: string; workspace: string; agentId?: string }): void {
    const id = `route-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setDraft((cur) => ({
      ...cur,
      routes: [
        ...cur.routes,
        {
          id,
          name: preset?.name ?? "",
          aliasesText: "",
          workspace: preset?.workspace ?? "",
          agentId: preset?.agentId ?? "",
          note: "",
          accessMode: "",
          worktreeIsolation: false
        }
      ]
    }));
    // 新增空项或快捷添加项默认展开，方便确认别名与助手。
    setExpandedRouteIds((cur) => new Set([...cur, id]));
  }

  function toggleRouteExpanded(routeId: string): void {
    setExpandedRouteIds((cur) => {
      const next = new Set(cur);
      if (next.has(routeId)) next.delete(routeId);
      else next.add(routeId);
      return next;
    });
  }

  async function requestIntel(): Promise<void> {
    setIntelLoading(true);
    try {
      await window.piDesktop.send({ type: "personal.intel.get" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取派单偏好失败");
    } finally {
      setIntelLoading(false);
    }
  }

  function toggleIntelSection(): void {
    const next = !intelExpanded;
    setIntelExpanded(next);
    if (next) void requestIntel();
  }

  async function requestPermissionRules(): Promise<void> {
    setRulesLoading(true);
    try {
      await window.piDesktop.send({ type: "personal.rules.get" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取放行规则失败");
    } finally {
      setRulesLoading(false);
    }
  }

  async function revokePermissionRule(id: string): Promise<void> {
    setError(undefined);
    try {
      await window.piDesktop.send({ type: "personal.rules.revoke", id });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "撤销放行规则失败");
    }
  }

  async function clearPermissionRules(): Promise<void> {
    setError(undefined);
    try {
      await window.piDesktop.send({ type: "personal.rules.clear" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "清空放行规则失败");
    }
  }

  async function resetIntel(): Promise<void> {
    setError(undefined);
    setIntelResetting(true);
    try {
      await window.piDesktop.send({ type: "personal.intel.reset" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "重置学习数据失败");
    } finally {
      setIntelResetting(false);
    }
  }

  function pinIntelWorkspaceAsRoute(item: PersonalDispatchIntelWorkspace): void {
    const wsKey = normalizePersonalWorkspaceKey(item.workspace);
    if (routedWorkspaceKeys.has(wsKey)) return;
    const topAgent = item.topAgents[0];
    const validAgentId = topAgent && selectableAgents.some((agent) => agent.id === topAgent.id)
      ? topAgent.id
      : undefined;
    addRoute({
      name: item.name,
      workspace: item.workspace,
      ...(validAgentId ? { agentId: validAgentId } : {})
    });
    setPinnedNotice(`已将「${item.name}」预填到上方挂载项目，请确认后点击「保存配置」。`);
    routesSectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }

  function formatIntelAgentBadge(agent: PersonalDispatchIntelAgent): string {
    const usesText = `${Math.max(1, Math.round(agent.uses))}次`;
    if (agent.warn === "handback") return `${agent.name} · ${usesText} · ⚠近期退单`;
    if (agent.rate !== undefined) return `${agent.name} · ${usesText} · 成功${Math.round(agent.rate * 100)}%`;
    return `${agent.name} · ${usesText} · ${agent.hint === "workbench" ? "工作台常用" : "样本少"}`;
  }

  function updateRoute(routeId: string, patch: Partial<PersonalRouteDraft>): void {
    setDraft((cur) => ({
      ...cur,
      routes: cur.routes.map((route) => (route.id === routeId ? { ...route, ...patch } : route))
    }));
  }

  function removeRoute(routeId: string): void {
    setDraft((cur) => ({
      ...cur,
      routes: cur.routes.filter((route) => route.id !== routeId)
    }));
    setExpandedRouteIds((cur) => {
      if (!cur.has(routeId)) return cur;
      const next = new Set(cur);
      next.delete(routeId);
      return next;
    });
  }

  async function pickHomeWorkspace(): Promise<void> {
    const picked = await window.piDesktop.chooseWorkspace();
    if (!picked) return;
    setDraft((cur) => ({ ...cur, homeWorkspace: picked }));
  }

  async function pickRouteWorkspace(routeId: string): Promise<void> {
    const picked = await window.piDesktop.chooseWorkspace();
    if (!picked) return;
    setDraft((cur) => ({
      ...cur,
      routes: cur.routes.map((route) => (route.id === routeId
        ? { ...route, workspace: picked, name: route.name.trim() ? route.name : workspaceBasename(picked) }
        : route))
    }));
  }

  function toggleAllowedAgent(agentId: string): void {
    setDraft((cur) => {
      const exists = cur.allowedAgentIds.includes(agentId);
      const next = exists
        ? cur.allowedAgentIds.filter((id) => id !== agentId)
        : [...cur.allowedAgentIds, agentId];
      return { ...cur, allowedAgentIds: next };
    });
  }

  async function persist(nextEnabled: boolean): Promise<void> {
    setError(undefined);
    const incompleteRoute = draft.routes.find((route) => {
      const hasAny = Boolean(route.name.trim() || route.workspace.trim() || route.aliasesText.trim() || route.note.trim());
      return hasAny && (!route.name.trim() || !route.workspace.trim());
    });
    if (incompleteRoute) {
      setSection("roster");
      setExpandedRouteIds((cur) => new Set([...cur, incompleteRoute.id]));
      setError("挂载项目的每一条都必须同时填写「项目名称」与「目标工作区路径」（或删除空行）。");
      return;
    }
    setSaving(true);
    try {
      const next: PersonalModeSettings = {
        ...previewSettings,
        enabled: nextEnabled
      };
      await window.piDesktop.send({ type: "personal.save", settings: next });
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2400);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存个人总控配置失败");
    } finally {
      setSaving(false);
    }
  }

  async function startFreshMainSession(): Promise<void> {
    setError(undefined);
    setResettingThread(true);
    try {
      await window.piDesktop.send({ type: "personal.newSession", kind: "main" });
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2400);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "开启新主线会话失败");
    } finally {
      setResettingThread(false);
    }
  }

  const isDirty = useMemo(() => {
    const baseline = draftFromSettings(personal);
    return JSON.stringify(draft) !== JSON.stringify(baseline);
  }, [draft, personal]);

  const activeProactiveDesc = PROACTIVE_MODE_OPTIONS.find((opt) => opt.value === draft.proactiveMode)?.desc ?? "";
  const activeCallbackDesc = CALLBACK_POLICY_OPTIONS.find((opt) => opt.value === draft.callbackPolicy)?.desc ?? "";

  return (
    <div className="personal-settings" data-pane="personal-settings">
      <header className="personal-settings-bar">
        <div className="personal-settings-hero">
          <AgentAvatar name={previewDisplayName} avatar={previewAvatar} className="personal-settings-avatar" />
          <div className="personal-settings-hero-copy">
            <strong>
              <span>{previewDisplayName}</span>
              <em className={`personal-settings-state${personalEnabled ? " is-on" : ""}`}>
                {personalEnabled ? "总控运行中" : "工作台模式"}
              </em>
              {isDirty && <em className="personal-settings-dirty">未保存</em>}
            </strong>
            <small>{previewTagline}</small>
          </div>
        </div>
        <div className="personal-settings-bar-actions">
          <button
            type="button"
            className="secondary-button compact-button"
            disabled={saving}
            onClick={() => void persist(!personalEnabled)}
          >
            {personalEnabled ? "切回工作台" : "保存并启用总控"}
          </button>
          <button
            type="button"
            className="primary-button compact-button"
            disabled={saving}
            onClick={() => void persist(personalEnabled)}
          >
            {savedNotice ? <Check size={13} /> : <Save size={13} />}
            <span>{saving ? "保存中…" : savedNotice ? "已保存" : "保存配置"}</span>
          </button>
        </div>
      </header>

      <div className="personal-settings-tabs-bar">
        <div className="settings-subtabs" role="tablist" aria-label="个人总控设置分段">
          <button
            type="button"
            role="tab"
            aria-selected={section === "basics"}
            className={`settings-subtab${section === "basics" ? " active" : ""}`}
            onClick={() => setSection("basics")}
          >
            <span>基础</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === "roster"}
            className={`settings-subtab${section === "roster" ? " active" : ""}`}
            onClick={() => setSection("roster")}
          >
            <span>助手与项目</span>
            {draft.routes.length > 0 && <em className="settings-subtab-count">{draft.routes.length}</em>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === "rhythm"}
            className={`settings-subtab${section === "rhythm" ? " active" : ""}`}
            onClick={() => setSection("rhythm")}
          >
            <span>节律与汇报</span>
            {hasActiveRhythm && <span className="settings-subtab-dot online" aria-hidden="true" />}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === "safety"}
            className={`settings-subtab${section === "safety" ? " active" : ""}`}
            onClick={() => setSection("safety")}
          >
            <span>安全与权限</span>
            {(personalRules?.length ?? 0) > 0 && <em className="settings-subtab-count">{personalRules!.length}</em>}
          </button>
        </div>
      </div>

      <div className="personal-settings-body">
        {error && (
          <div className="personal-settings-error" role="alert">
            {error}
          </div>
        )}

        {section === "basics" && (
          <>
            <section className="agent-card" aria-label="身份与模型">
              <div className="agent-card-head">
                <strong>Bot 形象与模型</strong>
                <small>定义主线大管家的名称、模型与人设</small>
              </div>
              <div className="agent-card-body">
                <div className="agent-avatar-picker">
                  <AgentAvatar name={previewDisplayName} avatar={previewAvatar} className="personal-settings-avatar" />
                  <div className="agent-avatar-picker-meta">
                    <div className="agent-avatar-picker-actions">
                      <input ref={avatarInputRef} type="file" accept="image/*" hidden onChange={(event) => void handleAvatarChange(event)} />
                      <button type="button" className="secondary-button compact-button" onClick={() => avatarInputRef.current?.click()}><ImagePlus size={13} />{draft.avatar ? "更换头像" : "上传头像"}</button>
                      {draft.avatar && (
                        <button type="button" className="secondary-button compact-button" onClick={() => setDraft((cur) => ({ ...cur, avatar: "" }))}><RotateCcw size={13} />恢复默认</button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="agent-field-row">
                  <label className="agent-field">
                    <span>总控名称</span>
                    <input
                      value={draft.name}
                      maxLength={40}
                      placeholder={`例如：${PERSONAL_DEFAULT_NAME}、贾维斯`}
                      onChange={(event) => setDraft((cur) => ({ ...cur, name: event.target.value }))}
                    />
                  </label>
                  <label className="agent-field">
                    <span>副标题 / 简介</span>
                    <input
                      value={draft.tagline}
                      maxLength={80}
                      placeholder={PERSONAL_DEFAULT_TAGLINE}
                      onChange={(event) => setDraft((cur) => ({ ...cur, tagline: event.target.value }))}
                    />
                  </label>
                </div>

                <div className="agent-field-row three">
                  <label className="agent-field">
                    <span>总控默认模型</span>
                    <ModelSelect
                      models={configuredModels}
                      providers={providers}
                      value={draft.defaultModel}
                      placeholder="跟随全局默认模型"
                      onChange={(value) => setDraft((cur) => ({ ...cur, defaultModel: value }))}
                    />
                  </label>
                  <label className="agent-field">
                    <span>默认思考等级</span>
                    <select
                      value={draft.defaultThinkingLevel}
                      onChange={(event) => setDraft((cur) => ({ ...cur, defaultThinkingLevel: event.target.value }))}
                    >
                      <option value="">默认（中等）</option>
                      {THINKING_LEVELS.map((level) => (
                        <option key={level} value={level}>{thinkingLevelLabels[level]}</option>
                      ))}
                    </select>
                  </label>
                  <label className="agent-field">
                    <span>Div 气泡模式</span>
                    <select
                      value={draft.divMode}
                      onChange={(event) => setDraft((cur) => ({ ...cur, divMode: event.target.value }))}
                    >
                      <option value="">默认（关闭）</option>
                      {DIV_MODE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="agent-field">
                  <span>补充人设与汇报偏好（可选）</span>
                  <textarea
                    rows={3}
                    value={draft.systemPrompt}
                    placeholder="例如：称呼我为老板；汇报先给结论再列改动清单…"
                    onChange={(event) => setDraft((cur) => ({ ...cur, systemPrompt: event.target.value }))}
                  />
                </label>

                <details className="personal-advanced-fold">
                  <summary>高级：自定义角色底座{draft.agentId ? `（当前：${agentNameById.get(draft.agentId) ?? draft.agentId}）` : "（默认内置轻量总控）"}</summary>
                  <label className="agent-field">
                    <span>总控角色底座</span>
                    <select
                      value={draft.agentId}
                      onChange={(event) => setDraft((cur) => ({ ...cur, agentId: event.target.value }))}
                    >
                      <option value="">内置「个人总控」（推荐 · 轻前缀缓存）</option>
                      {selectableAgents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          复用角色：{agent.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </details>
              </div>
            </section>

            <section className="agent-card" aria-label="个人主目录与主线">
              <div className="agent-card-head">
                <strong>个人主目录（Home）与主线</strong>
                <small>日常杂事与飞书附件默认落入 Home，业务代码在「助手与项目」按需挂载</small>
                <span className="agent-card-actions">
                  {onOpenMemoryCenter && (
                    <button type="button" className="secondary-button compact-button" onClick={onOpenMemoryCenter}>
                      <Brain size={13} />
                      <span>记忆中心</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    disabled={resettingThread || !personalEnabled}
                    title={personalEnabled ? "开启一条干净的个人总控主线（旧主线仍保留在历史中）" : "需先启用个人总控模式"}
                    onClick={() => void startFreshMainSession()}
                  >
                    <MessageSquarePlus size={13} />
                    <span>{resettingThread ? "新建中…" : "开启新主线"}</span>
                  </button>
                </span>
              </div>
              <div className="agent-card-body">
                <label className="agent-field personal-route-ws-field">
                  <span>个人日常主目录（Home）</span>
                  <div className="personal-route-ws-input">
                    <input
                      aria-label="个人日常主目录"
                      value={draft.homeWorkspace}
                      placeholder="留空沿用内置目录；推荐选「日常工作区」"
                      onChange={(event) => setDraft((cur) => ({ ...cur, homeWorkspace: event.target.value }))}
                    />
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      title="浏览文件夹作为个人主目录 Home"
                      onClick={() => void pickHomeWorkspace()}
                    >
                      <FolderOpen size={13} />
                      <span>选择</span>
                    </button>
                    {draft.homeWorkspace.trim() && (
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        onClick={() => setDraft((cur) => ({ ...cur, homeWorkspace: "" }))}
                      >
                        <span>清空</span>
                      </button>
                    )}
                  </div>
                </label>
                {recentWorkspaces.filter((item) => !item.missing).length > 0 && !draft.homeWorkspace.trim() && (
                  <div className="personal-route-quick">
                    <span>一键设为 Home：</span>
                    {recentWorkspaces.filter((item) => !item.missing).slice(0, 5).map((ws) => (
                      <button
                        key={ws.path}
                        type="button"
                        className="personal-route-quick-chip"
                        title={ws.path}
                        onClick={() => setDraft((cur) => ({ ...cur, homeWorkspace: ws.path }))}
                      >
                        <FolderOpen size={11} />
                        <span>{workspaceBasename(ws.path)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section className="agent-card" aria-label="外部通道与常驻">
              <div className="agent-card-head">
                <strong>外部通道（飞书 / 自定义 Bot）</strong>
                <small>关闭时仅桌面端运行，原有通道配置不丢失</small>
                <span className="agent-card-actions">
                  {onOpenWebhookSettings && (
                    <button type="button" className="secondary-button compact-button" onClick={onOpenWebhookSettings}>
                      <span>Webhook</span>
                    </button>
                  )}
                  <button type="button" className="secondary-button compact-button" onClick={onOpenImSettings}>
                    <Radio size={13} />
                    <span>管理通道</span>
                  </button>
                </span>
              </div>
              <div className="agent-card-body">
                <label className="personal-channel-switch">
                  <input
                    type="checkbox"
                    checked={draft.channelEnabled}
                    onChange={(event) => setDraft((cur) => ({ ...cur, channelEnabled: event.target.checked }))}
                  />
                  <span>
                    <strong>{draft.channelEnabled ? "已启用对外通道（手机 / 飞书对话）" : "通道已关闭 · 仅桌面端运行"}</strong>
                    <small>{draft.channelEnabled ? "桌面与外部主 Bot 实时共享同一条个人主线" : "不建立 IM 连接；重新开启后自动恢复原主通道"}</small>
                  </span>
                </label>

                <div className="agent-field-row">
                  <label className="agent-field">
                    <span>主入口通道</span>
                    <select
                      value={draft.primaryChannelId}
                      disabled={!draft.channelEnabled}
                      onChange={(event) => setDraft((cur) => ({ ...cur, primaryChannelId: event.target.value }))}
                    >
                      <option value="">自动选取（飞书优先）</option>
                      {imChannels.map((channel) => (
                        <option key={channel.id} value={channel.id}>
                          {channelLabel(channel)}（{channel.kind === "feishu" ? "飞书" : "自定义"}{channel.enabled ? "" : " · 未启用"}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className={`personal-settings-im-preview${draft.channelEnabled ? "" : " is-off"}`}>
                    <span className={`personal-bot-dot${draft.channelEnabled && imMasterEnabled && previewPrimaryStatus?.state === "connected" ? " online" : ""}`} />
                    <div className="personal-settings-im-copy">
                      <strong>
                        {!draft.channelEnabled
                          ? "通道已关闭 · 仅桌面端运行"
                          : previewPrimaryChannel
                            ? `${channelLabel(previewPrimaryChannel)}${previewPrimaryStatus?.botName ? ` · ${previewPrimaryStatus.botName}` : ""}`
                            : "未配置 IM 通道（可选）"}
                      </strong>
                      <small>
                        {!draft.channelEnabled
                          ? "需要手机对话时勾选上方开关即可"
                          : previewPrimaryChannel
                            ? !imMasterEnabled
                              ? "IM 总开关关闭，请在「管理通道」开启"
                              : suspendedChannels.length > 0 && !draft.multiChannelEnabled
                                ? `其余 ${suspendedChannels.length} 条通道已自动挂起`
                                : "已与桌面个人主线同步"
                            : "点击右上角「管理通道」可随时接入飞书"}
                      </small>
                    </div>
                  </div>
                </div>

                <label className="personal-channel-switch">
                  <input
                    type="checkbox"
                    checked={draft.autoStartHidden}
                    onChange={(event) => setDraft((cur) => ({ ...cur, autoStartHidden: event.target.checked }))}
                  />
                  <span>
                    <strong>开机静默启动到托盘（Always-On 常驻）</strong>
                    <small>登录系统时在托盘拉起 Bot 不弹窗口，配合休眠唤醒自愈</small>
                  </span>
                </label>

                <label className="personal-channel-switch">
                  <input
                    type="checkbox"
                    disabled={!draft.channelEnabled}
                    checked={draft.multiChannelEnabled}
                    onChange={(event) => setDraft((cur) => ({ ...cur, multiChannelEnabled: event.target.checked }))}
                  />
                  <span>
                    <strong>多 IM 通道并行在线（默认关闭）</strong>
                    <small>开启后其余已启用通道不挂起，按来源通道原路回发</small>
                  </span>
                </label>
              </div>
            </section>
          </>
        )}

        {section === "roster" && (
          <>
            <section className="agent-card" aria-label="专职助手与挂载项目">
              <div className="agent-card-head">
                <strong>可调度与 @直呼的专职助手</strong>
                <small>
                  {draft.allowedAgentIds.length === 0
                    ? `不限（全部 ${selectableAgents.length} 个未归档助手）`
                    : `已限定 ${draft.allowedAgentIds.length} / ${selectableAgents.length} 个助手`}
                </small>
                {draft.allowedAgentIds.length > 0 && (
                  <span className="agent-card-actions">
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      onClick={() => setDraft((cur) => ({ ...cur, allowedAgentIds: [] }))}
                    >
                      恢复全部
                    </button>
                  </span>
                )}
              </div>
              <div className="agent-card-body">
                {selectableAgents.length === 0 ? (
                  <p className="agent-hint">暂无可用专业助手，请先在「Agent 角色」中创建。</p>
                ) : (
                  <div className="personal-scope-chips" role="group" aria-label="可调度助手白名单">
                    {selectableAgents.map((agent) => {
                      const selected = draft.allowedAgentIds.includes(agent.id);
                      const unrestricted = draft.allowedAgentIds.length === 0;
                      return (
                        <button
                          key={agent.id}
                          type="button"
                          aria-pressed={selected}
                          title={agent.description || agent.id}
                          className={`personal-scope-chip${selected ? " is-selected" : unrestricted ? " is-implicit" : ""}`}
                          onClick={() => toggleAllowedAgent(agent.id)}
                        >
                          {selected && <Check size={11} />}
                          <span>{agent.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>

            <section className="agent-card" aria-label="按需挂载项目" ref={routesSectionRef}>
              <div className="agent-card-head">
                <strong><Route size={13} /> 按需挂载业务项目（Mounts）</strong>
                <small>日常事务走 Home，具体业务代码仓按需挂载（命中别名或目录名即路由）</small>
                <span className="agent-card-actions">
                  <button type="button" className="secondary-button compact-button" onClick={() => addRoute()}>
                    <Plus size={12} />
                    <span>新增项目</span>
                  </button>
                </span>
              </div>
              <div className="agent-card-body">
                {unroutedRecentWorkspaces.length > 0 && (
                  <div className="personal-route-quick">
                    <span>快捷挂载：</span>
                    {unroutedRecentWorkspaces.map((ws) => (
                      <button
                        key={ws.path}
                        type="button"
                        className="personal-route-quick-chip"
                        title={ws.path}
                        onClick={() => addRoute({ name: workspaceBasename(ws.path), workspace: ws.path })}
                      >
                        <Plus size={11} />
                        <span>{workspaceBasename(ws.path)}</span>
                      </button>
                    ))}
                  </div>
                )}

                {draft.routes.length === 0 ? (
                  <div className="personal-route-empty">
                    尚未挂载业务项目。日常问答直接走个人主目录 Home；有需要频繁改代码的仓库，点右上角「新增项目」挂载即可。
                  </div>
                ) : (
                  <div className="personal-route-list">
                    {draft.routes.map((route) => {
                      const isExpanded = expandedRouteIds.has(route.id) || !route.name.trim() || !route.workspace.trim();
                      const boundAgentName = route.agentId ? (agentNameById.get(route.agentId) ?? route.agentId) : "自动匹配";
                      return (
                        <div key={route.id} className={`personal-route-card${isExpanded ? " is-expanded" : " is-compact"}`}>
                          <div className="personal-route-summary">
                            <button
                              type="button"
                              className="personal-route-summary-main"
                              aria-expanded={isExpanded}
                              onClick={() => toggleRouteExpanded(route.id)}
                            >
                              {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                              <strong>{route.name.trim() || "未命名项目"}</strong>
                              {route.aliasesText.trim() && (
                                <em className="personal-route-summary-chip">{route.aliasesText.trim()}</em>
                              )}
                              <span className="personal-route-summary-path" title={route.workspace}>
                                {route.workspace.trim() ? workspaceBasename(route.workspace) : "未选目录"}
                              </span>
                              <span className="personal-route-summary-meta">· {boundAgentName}</span>
                              {route.worktreeIsolation && <em className="personal-route-summary-chip">Worktree</em>}
                            </button>
                            <div className="personal-route-summary-actions">
                              <button
                                type="button"
                                className="icon-button compact-icon"
                                title={isExpanded ? "收起" : "编辑"}
                                aria-label={isExpanded ? `收起 ${route.name || route.id}` : `编辑 ${route.name || route.id}`}
                                onClick={() => toggleRouteExpanded(route.id)}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon-button compact-icon personal-route-delete"
                                title="移除此项目"
                                aria-label={`删除路由 ${route.name || route.id}`}
                                onClick={() => removeRoute(route.id)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="personal-route-details">
                              <div className="personal-route-row-top">
                                <label className="agent-field">
                                  <span>项目名称</span>
                                  <input
                                    value={route.name}
                                    placeholder="如 CA"
                                    onChange={(event) => updateRoute(route.id, { name: event.target.value })}
                                  />
                                </label>
                                <label className="agent-field">
                                  <span>别名（逗号分隔）</span>
                                  <input
                                    value={route.aliasesText}
                                    placeholder="如 桌面端, 插件"
                                    onChange={(event) => updateRoute(route.id, { aliasesText: event.target.value })}
                                  />
                                </label>
                              </div>

                              <div className="personal-route-row-mid">
                                <label className="agent-field personal-route-ws-field">
                                  <span>目标工作区路径</span>
                                  <div className="personal-route-ws-input">
                                    <input
                                      value={route.workspace}
                                      placeholder="选择或输入目录路径"
                                      onChange={(event) => updateRoute(route.id, { workspace: event.target.value })}
                                    />
                                    <button
                                      type="button"
                                      className="secondary-button compact-button"
                                      onClick={() => void pickRouteWorkspace(route.id)}
                                    >
                                      <FolderOpen size={13} />
                                      <span>选择</span>
                                    </button>
                                  </div>
                                </label>
                                <label className="agent-field">
                                  <span>默认派发助手</span>
                                  <select
                                    value={route.agentId}
                                    onChange={(event) => updateRoute(route.id, { agentId: event.target.value })}
                                  >
                                    <option value="">自动匹配</option>
                                    {selectableAgents.map((agent) => (
                                      <option key={agent.id} value={agent.id}>{agent.name}</option>
                                    ))}
                                  </select>
                                </label>
                              </div>

                              <div className="personal-route-row-bot">
                                <label className="agent-field">
                                  <span>备注（可选）</span>
                                  <input
                                    value={route.note}
                                    placeholder="如 改完需跑 npm run build"
                                    onChange={(event) => updateRoute(route.id, { note: event.target.value })}
                                  />
                                </label>
                                <label className="agent-field">
                                  <span>专属权限上限</span>
                                  <select
                                    value={route.accessMode}
                                    onChange={(event) => updateRoute(route.id, { accessMode: event.target.value })}
                                  >
                                    <option value="">继承总控默认</option>
                                    <option value="workspace">工作区读写 + 审批</option>
                                    <option value="ask">每次询问</option>
                                    <option value="full">完全访问</option>
                                    <option value="read-only">只读模式</option>
                                  </select>
                                </label>
                              </div>

                              <label className="personal-route-worktree-toggle">
                                <input
                                  type="checkbox"
                                  checked={route.worktreeIsolation}
                                  onChange={(event) => updateRoute(route.id, { worktreeIsolation: event.target.checked })}
                                />
                                <span>启用 Git Worktree 并行隔离</span>
                              </label>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <PersonalWorkspaceGroupsSummary agents={settings.agents} />
              </div>
            </section>

            <section className="agent-card personal-intel-card" aria-label="已学习的派单偏好">
              <div className="agent-card-head personal-intel-head">
                <button
                  type="button"
                  className="personal-intel-toggle"
                  aria-expanded={intelExpanded}
                  onClick={toggleIntelSection}
                >
                  {intelExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span className="personal-intel-toggle-copy">
                    <strong>已学习的派单偏好</strong>
                    <small>仅用于辅助排序，可一键固定为挂载项目或重置</small>
                  </span>
                </button>
                {intelExpanded && (
                  <span className="agent-card-actions">
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      disabled={intelLoading}
                      onClick={() => void requestIntel()}
                    >
                      <RefreshCw size={12} />
                      <span>刷新</span>
                    </button>
                    <button
                      type="button"
                      className="secondary-button compact-button personal-intel-reset-btn"
                      disabled={intelResetting}
                      onClick={() => void resetIntel()}
                    >
                      <RotateCcw size={12} />
                      <span>{intelResetting ? "重置中…" : "重置学习数据"}</span>
                    </button>
                  </span>
                )}
              </div>
              {intelExpanded && (
                <div className="agent-card-body personal-intel-body">
                  {pinnedNotice && (
                    <p className="personal-intel-notice" role="status">
                      {pinnedNotice}
                    </p>
                  )}
                  {personalIntel === undefined ? (
                    <div className="personal-intel-empty">正在读取派单偏好…</div>
                  ) : personalIntel.length === 0 ? (
                    <div className="personal-intel-empty">暂无学习记录。</div>
                  ) : (
                    <div className="personal-intel-list">
                      {personalIntel.map((item) => {
                        const alreadyRouted = routedWorkspaceKeys.has(normalizePersonalWorkspaceKey(item.workspace));
                        return (
                          <div key={item.workspace} className="personal-intel-item">
                            <div className="personal-intel-item-head">
                              <div className="personal-intel-item-title">
                                <strong>{item.name}</strong>
                                <code title={item.workspace}>{item.workspace}</code>
                              </div>
                              <button
                                type="button"
                                className="secondary-button compact-button personal-intel-pin-btn"
                                disabled={alreadyRouted}
                                onClick={() => pinIntelWorkspaceAsRoute(item)}
                              >
                                <Pin size={12} />
                                <span>{alreadyRouted ? "已挂载" : "固定为项目路由"}</span>
                              </button>
                            </div>
                            {item.summary && <p className="personal-intel-summary">{item.summary}</p>}
                            {item.topAgents.length > 0 && (
                              <div className="personal-intel-agents">
                                <span className="personal-intel-label">常用：</span>
                                {item.topAgents.map((agent) => (
                                  <span
                                    key={agent.id}
                                    className={`personal-intel-agent-pill${agent.warn === "handback" ? " is-warn" : ""}`}
                                  >
                                    {formatIntelAgentBadge(agent)}
                                  </span>
                                ))}
                              </div>
                            )}
                            {item.notes && item.notes.length > 0 && (
                              <p className="personal-intel-notes">
                                <span className="personal-intel-label">避坑：</span>
                                {item.notes.join("；")}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>
          </>
        )}

        {section === "rhythm" && (
          <>
            <section className="agent-card" aria-label="低打扰主动提醒">
              <div className="agent-card-head">
                <strong><Bell size={13} /> 低打扰主动提醒</strong>
                <small>全项默认关闭；零 Token 探针，无待办或无新变化时彻底静默</small>
              </div>
              <div className="agent-card-body">
                <div className="personal-rhythm-row">
                  <label className="personal-rhythm-switch">
                    <input
                      type="checkbox"
                      checked={draft.morningBriefingEnabled}
                      onChange={(event) => setDraft((cur) => ({ ...cur, morningBriefingEnabled: event.target.checked }))}
                    />
                    <span>
                      <strong>每日早间简报</strong>
                      <small>汇总需拍板、今日到期日历待办与昨夜日报并推一次飞书</small>
                    </span>
                  </label>
                  {draft.morningBriefingEnabled && (
                    <input
                      type="time"
                      className="personal-rhythm-control"
                      aria-label="早间简报时刻"
                      value={draft.morningBriefingTime}
                      onChange={(event) => setDraft((cur) => ({ ...cur, morningBriefingTime: event.target.value }))}
                    />
                  )}
                </div>

                <div className="personal-rhythm-row">
                  <label className="personal-rhythm-switch">
                    <input
                      type="checkbox"
                      checked={draft.todoReminderEnabled}
                      onChange={(event) => setDraft((cur) => ({ ...cur, todoReminderEnabled: event.target.checked }))}
                    />
                    <span>
                      <strong>个人待办到期提前提醒</strong>
                      <small>临近日历待办设定时刻时推桌面与飞书（每条仅提醒一次）</small>
                    </span>
                  </label>
                  {draft.todoReminderEnabled && (
                    <select
                      className="personal-rhythm-control"
                      aria-label="待办提前提醒时间"
                      value={String(draft.todoReminderLeadMinutes)}
                      onChange={(event) => {
                        const parsed = Number(event.target.value);
                        if (Number.isFinite(parsed) && parsed > 0) {
                          setDraft((cur) => ({ ...cur, todoReminderLeadMinutes: parsed }));
                        }
                      }}
                    >
                      {TODO_LEAD_OPTIONS.map((opt) => (
                        <option key={opt.value} value={String(opt.value)}>{opt.label}</option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="personal-rhythm-row">
                  <label className="personal-rhythm-switch">
                    <input
                      type="checkbox"
                      checked={draft.quietHoursEnabled}
                      onChange={(event) => setDraft((cur) => ({ ...cur, quietHoursEnabled: event.target.checked }))}
                    />
                    <span>
                      <strong>免打扰时段 Quiet Hours</strong>
                      <small>免打扰时段内暂停主动简报与非紧急提醒（支持跨午夜）</small>
                    </span>
                  </label>
                  {draft.quietHoursEnabled && (
                    <div className="personal-rhythm-time-range">
                      <input
                        type="time"
                        className="personal-rhythm-control"
                        aria-label="免打扰开始"
                        value={draft.quietHoursStart}
                        onChange={(event) => setDraft((cur) => ({ ...cur, quietHoursStart: event.target.value }))}
                      />
                      <span>至</span>
                      <input
                        type="time"
                        className="personal-rhythm-control"
                        aria-label="免打扰结束"
                        value={draft.quietHoursEnd}
                        onChange={(event) => setDraft((cur) => ({ ...cur, quietHoursEnd: event.target.value }))}
                      />
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section className="agent-card" aria-label="巡检与多任务回报">
              <div className="agent-card-head">
                <strong><Sparkles size={13} /> 主动巡检与后台回报策略</strong>
                <small>控制定时巡检是否先征询确认，以及多任务并行时的回报频率</small>
              </div>
              <div className="agent-card-body">
                <div className="agent-field-row">
                  <label className="agent-field">
                    <span>主动巡检与派单策略</span>
                    <select
                      aria-label="主动巡检与派单策略"
                      value={draft.proactiveMode}
                      onChange={(event) => setDraft((cur) => ({ ...cur, proactiveMode: event.target.value as PersonalProactiveMode }))}
                    >
                      {PROACTIVE_MODE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                    <small className="agent-hint">{activeProactiveDesc}</small>
                  </label>

                  <label className="agent-field">
                    <span>多任务后台回报方式</span>
                    <select
                      aria-label="多任务后台回报方式"
                      value={draft.callbackPolicy}
                      onChange={(event) => setDraft((cur) => ({ ...cur, callbackPolicy: event.target.value as PersonalCallbackPolicy }))}
                    >
                      {CALLBACK_POLICY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                    <small className="agent-hint">{activeCallbackDesc}</small>
                  </label>
                </div>

                {draft.callbackPolicy === "digest" && (
                  <label className="agent-field personal-digest-interval-field">
                    <span className="personal-digest-interval-label">
                      <Clock size={12} />
                      <span>长尾任务阶段播报间隔</span>
                    </span>
                    <select
                      aria-label="阶段播报间隔"
                      value={String(draft.callbackDigestIntervalSeconds)}
                      onChange={(event) => {
                        const parsed = Number(event.target.value);
                        if (Number.isFinite(parsed) && parsed > 0) {
                          setDraft((cur) => ({ ...cur, callbackDigestIntervalSeconds: parsed }));
                        }
                      }}
                    >
                      {!DIGEST_INTERVAL_OPTIONS.some((opt) => opt.value === draft.callbackDigestIntervalSeconds) && (
                        <option value={String(draft.callbackDigestIntervalSeconds)}>
                          每 {draft.callbackDigestIntervalSeconds} 秒
                        </option>
                      )}
                      {DIGEST_INTERVAL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={String(opt.value)}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </section>
          </>
        )}

        {section === "safety" && (
          <>
            <section className="agent-card" aria-label="安全上限与后台权限">
              <div className="agent-card-head">
                <strong>后台默认权限上限</strong>
                <small>总控派单与 @助手 直呼只可在此上限内降权，绝不越权</small>
              </div>
              <div className="agent-card-body">
                <div className="personal-access-grid" role="radiogroup" aria-label="后台助手默认访问权限">
                  {WORKER_ACCESS_OPTIONS.map((option) => {
                    const selected = draft.workerAccessMode === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`personal-access-option${selected ? " is-selected" : ""}`}
                        onClick={() => setDraft((cur) => ({ ...cur, workerAccessMode: option.value }))}
                      >
                        <span className="personal-access-option-head">
                          <ShieldCheck size={14} />
                          <strong>{option.label}</strong>
                        </span>
                        <small>{option.desc}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            <section className="agent-card" aria-label="已习得的放行规则">
              <div className="agent-card-head">
                <strong>已习得的放行规则</strong>
                <small>在飞书或收件箱点「本工作区同类始终允许」沉淀的规则，可随时撤销</small>
                <span className="agent-card-actions">
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    disabled={rulesLoading}
                    onClick={() => void requestPermissionRules()}
                  >
                    <RefreshCw size={12} />
                    <span>刷新</span>
                  </button>
                  {(personalRules?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      onClick={() => void clearPermissionRules()}
                    >
                      <RotateCcw size={12} />
                      <span>全部清空</span>
                    </button>
                  )}
                </span>
              </div>
              <div className="agent-card-body personal-intel-body">
                {personalRules === undefined ? (
                  <div className="personal-intel-empty">正在读取放行规则…</div>
                ) : personalRules.length === 0 ? (
                  <div className="personal-intel-empty">
                    暂无已习得的放行规则。在审批卡片点击「本工作区同类始终允许」后，规则会显示在这里。
                  </div>
                ) : (
                  <div className="personal-intel-list">
                    {personalRules.map((rule) => (
                      <div key={rule.id} className="personal-intel-item">
                        <div className="personal-intel-item-head">
                          <div className="personal-intel-item-title">
                            <strong>{rule.workspaceLabel}</strong>
                            <code>
                              {rule.toolName}
                              {rule.commandPrefix ? ` · ${rule.commandPrefix}` : ""}
                            </code>
                          </div>
                          <button
                            type="button"
                            className="secondary-button compact-button"
                            onClick={() => void revokePermissionRule(rule.id)}
                          >
                            <span>撤销</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section className="agent-card" aria-label="深度自治实验项">
              <details
                className="personal-advanced-fold"
                open={autonomyExpanded}
                onToggle={(event) => setAutonomyExpanded(event.currentTarget.open)}
              >
                <summary className="agent-card-head" style={{ cursor: "pointer" }}>
                  <strong><Sparkles size={13} /> 深度自治实验项（默认全关）</strong>
                  <small>
                    {[
                      draft.preCompactionFlushEnabled,
                      draft.idleMemoryDreamEnabled,
                      draft.foregroundQuickReadEnabled
                    ].filter(Boolean).length > 0
                      ? `已勾选 ${[draft.preCompactionFlushEnabled, draft.idleMemoryDreamEnabled, draft.foregroundQuickReadEnabled].filter(Boolean).length} 项 · 修改后请点右上角「保存配置」`
                      : "关闭时零定时器、零工具注入、零前缀 Token 开销"}
                  </small>
                </summary>
                <div className="agent-card-body">
                  {personalAutonomy?.lastActionNotice && (
                    <div
                      className={`personal-autonomy-notice${personalAutonomy.lastActionNotice.ok ? " is-ok" : " is-warn"}`}
                      role="status"
                    >
                      <span>{personalAutonomy.lastActionNotice.text}</span>
                      <small>{new Date(personalAutonomy.lastActionNotice.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</small>
                    </div>
                  )}

                  <div className="personal-autonomy-item">
                    <div className="personal-autonomy-head">
                      <label className="personal-rhythm-switch">
                        <input
                          type="checkbox"
                          checked={draft.preCompactionFlushEnabled}
                          onChange={(event) => setDraft((cur) => ({ ...cur, preCompactionFlushEnabled: event.target.checked }))}
                        />
                        <span>
                          <strong>压缩前记忆刷盘</strong>
                          <small>上下文压缩（/compact 或自动压缩）前，确定性提炼你以「记住 / 以后 / 默认 / 不要再…」交代的长期偏好存入个人记忆（零额外模型调用）</small>
                        </span>
                      </label>
                      <span className={`personal-autonomy-pill${personal?.autonomy?.preCompactionFlushEnabled ? " is-on" : draft.preCompactionFlushEnabled ? " is-pending" : ""}`}>
                        {personal?.autonomy?.preCompactionFlushEnabled ? "已生效" : draft.preCompactionFlushEnabled ? "待保存生效" : "未开启"}
                      </span>
                    </div>
                    <div className="personal-autonomy-meta">
                      <small>
                        {personalAutonomy?.lastFlush
                          ? `上次刷盘（${new Date(personalAutonomy.lastFlush.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}）：保存 ${personalAutonomy.lastFlush.savedCount} 条 / 识别 ${personalAutonomy.lastFlush.candidateCount} 条${personalAutonomy.lastFlush.titles.length > 0 ? `（${personalAutonomy.lastFlush.titles.join(" / ")}）` : ""}`
                          : "尚未触发过；下次压缩时会在聊天区压缩回执中显示保存条数，也可立刻点击右侧按钮试跑"}
                      </small>
                      <div className="personal-autonomy-actions">
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          onClick={() => void window.piDesktop.send({ type: "personal.flush.run" })}
                        >
                          <span>立即从当前主线刷盘</span>
                        </button>
                        {onOpenMemoryCenter && (
                          <button
                            type="button"
                            className="secondary-button compact-button"
                            onClick={onOpenMemoryCenter}
                          >
                            <span>查看记忆</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="personal-autonomy-item">
                    <div className="personal-autonomy-head">
                      <label className="personal-rhythm-switch">
                        <input
                          type="checkbox"
                          checked={draft.idleMemoryDreamEnabled}
                          onChange={(event) => setDraft((cur) => ({ ...cur, idleMemoryDreamEnabled: event.target.checked }))}
                        />
                        <span>
                          <strong>空闲期记忆去重整理（可逆）</strong>
                          <small>每日空闲时自动扫描个人记忆库，将高度重复的非置顶条目做软归档，随时可一键无损撤销</small>
                        </span>
                      </label>
                      <span className={`personal-autonomy-pill${personal?.autonomy?.idleMemoryDreamEnabled ? " is-on" : draft.idleMemoryDreamEnabled ? " is-pending" : ""}`}>
                        {personal?.autonomy?.idleMemoryDreamEnabled ? "已生效" : draft.idleMemoryDreamEnabled ? "待保存生效" : "未开启"}
                      </span>
                    </div>
                    <div className="personal-autonomy-meta">
                      <small>
                        {personalAutonomy?.lastDream
                          ? `上次整理（${new Date(personalAutonomy.lastDream.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}）：扫描 ${personalAutonomy.lastDream.scanned} 条，归档 ${personalAutonomy.lastDream.archivedCount} 条`
                          : "尚未运行过；可直接点击右侧「立即扫描去重」查看扫描与归档结果"}
                      </small>
                      <div className="personal-autonomy-actions">
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          onClick={() => void window.piDesktop.send({ type: "personal.dream.run" })}
                        >
                          <span>立即扫描去重</span>
                        </button>
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          disabled={!personalAutonomy?.canUndoDream}
                          onClick={() => void window.piDesktop.send({ type: "personal.dream.undo" })}
                        >
                          <span>
                            {personalAutonomy?.canUndoDream
                              ? `撤销上次归档（${personalAutonomy.undoableCount}）`
                              : "暂无可撤销项"}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="personal-autonomy-item">
                    <div className="personal-autonomy-head">
                      <label className="personal-rhythm-switch">
                        <input
                          type="checkbox"
                          checked={draft.foregroundQuickReadEnabled}
                          onChange={(event) => setDraft((cur) => ({ ...cur, foregroundQuickReadEnabled: event.target.checked }))}
                        />
                        <span>
                          <strong>前台总控只读速览 Home / 收件箱</strong>
                          <small>开启并保存后，为主线大管家激活 `personal_quick_read` 只读工具，可直接速览个人主目录与收件箱文本（严禁修改与越界；关闭时零前缀开销）</small>
                        </span>
                      </label>
                      <span className={`personal-autonomy-pill${personalAutonomy?.quickReadActive ? " is-on" : draft.foregroundQuickReadEnabled ? " is-pending" : ""}`}>
                        {personalAutonomy?.quickReadActive ? "工具已激活" : draft.foregroundQuickReadEnabled ? "待保存生效" : "未开启"}
                      </span>
                    </div>
                    <div className="personal-autonomy-meta">
                      <small>
                        {personalAutonomy?.quickReadRoots && personalAutonomy.quickReadRoots.length > 0
                          ? `当前可读范围：${personalAutonomy.quickReadRoots.join(" · ")}（实测：回主线直接问「看看主目录里有哪些文件」即可触发）`
                          : "提示：请先在「基础」页签设置个人日常主目录（Home），开启保存后大管家即可直接速览其中文件"}
                      </small>
                    </div>
                  </div>
                </div>
              </details>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
