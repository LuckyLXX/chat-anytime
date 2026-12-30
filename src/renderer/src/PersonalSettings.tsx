import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import {
  Bell,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderOpen,
  ImagePlus,
  Layers,
  MessageSquarePlus,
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
        <strong><Layers size={14} />工作区分组（已自动接入总控路由）</strong>
        <small>{workspaceGroups.length} 组 · 在侧栏工作区栏管理</small>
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
                <em>{group.workspaces.length} 个工作区</em>
                {group.aliases.length > 0 ? <em>别名：{group.aliases.join(" / ")}</em> : null}
                <em>默认助手：{defaultAgent}</em>
                {group.accessMode ? <em>上限：{group.accessMode}</em> : null}
                {group.worktreeIsolation ? <em>Worktree隔离</em> : null}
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
  /** 是否启用对外单一 IM 通道（缺省 true；false = 仅桌面端运行）。 */
  channelEnabled: boolean;
  /** 是否允许多条已启用 IM 通道并行在线（默认 false）。 */
  multiChannelEnabled: boolean;
  /** 是否开机静默启动到托盘（默认 false）。 */
  autoStartHidden: boolean;
  /** 低打扰主动节律（全项默认 OFF）。 */
  morningBriefingEnabled: boolean;
  morningBriefingTime: string;
  todoReminderEnabled: boolean;
  todoReminderLeadMinutes: number;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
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
  { value: "auto", label: "智能判断（按场景使用）" },
  { value: "always", label: "始终开启（全部回复使用）" }
];

const WORKER_ACCESS_OPTIONS: Array<{ value: AccessMode; label: string; desc: string }> = [
  { value: "workspace", label: "工作区访问 + 审批回传（推荐）", desc: "工作区内编辑文件自动放行；命令、越界路径与浏览器/SSH 回传总控单一 Bot 审批（总控派单只可降权不可提权）" },
  { value: "ask", label: "每次询问", desc: "所有写操作与命令均挂起并回传至桌面端与外部单一 Bot 先到先得审批" },
  { value: "full", label: "完全访问（无人值守）", desc: "后台助手在目标工作区全自动执行，适合高度信任的仓库与定时/夜间派单" },
  { value: "read-only", label: "只读模式", desc: "仅允许调研、检索、分析与汇报，禁止改写工作区文件或执行副作用命令" }
];

const PROACTIVE_MODE_OPTIONS: Array<{ value: PersonalProactiveMode; label: string; desc: string }> = [
  { value: "auto", label: "自动执行（auto）", desc: "绑定总控的定时巡检与主动派单按计划直接入队执行" },
  { value: "observe", label: "影子演练（observe · 推荐）", desc: "触发时不立即执行，先在任务流抽屉生成「拟派单建议卡」，由你一键批准后再执行" },
  { value: "off", label: "关闭主动触发（off）", desc: "仅响应你主动发出的显式指令，跳过定时巡检与主动派单" }
];

const CALLBACK_POLICY_OPTIONS: Array<{ value: PersonalCallbackPolicy; label: string; desc: string }> = [
  { value: "digest", label: "阶段播报 + 全部完成汇总（推荐）", desc: "多任务并行期间实时刷新进度条，按间隔简短播报进展，全部完成后统一输出汇总；待拍板与退单实时直通" },
  { value: "batch-only", label: "仅全部完成后统一汇总", desc: "多任务并行期间保持主线安静，等全部任务结束后再一次汇报（可随时点进度条「立即汇总」）" },
  { value: "immediate", label: "逐条即时汇报", desc: "每完成一个任务立即回报主线；若总控正忙则自动合并，避免排队连环刷屏" }
];

const DIGEST_INTERVAL_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 60, label: "每 1 分钟（高频跟进）" },
  { value: 120, label: "每 2 分钟" },
  { value: 180, label: "每 3 分钟（默认）" },
  { value: 300, label: "每 5 分钟" },
  { value: 600, label: "每 10 分钟（更安静）" }
];

const TODO_LEAD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 5, label: "提前 5 分钟" },
  { value: 10, label: "提前 10 分钟" },
  { value: 15, label: "提前 15 分钟（默认）" },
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
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [rulesLoading, setRulesLoading] = useState(false);
  const personal = settings.personal;
  const personalEnabled = personal?.enabled === true;

  const [draft, setDraft] = useState<PersonalDraft>(() => draftFromSettings(personal));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [resettingThread, setResettingThread] = useState(false);
  const [intelExpanded, setIntelExpanded] = useState(false);
  const [intelLoading, setIntelLoading] = useState(false);
  const [intelResetting, setIntelResetting] = useState(false);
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

  // 当主进程回推最新的 settings.personal 时刷新表单（例如在顶栏切换模式后）。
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

  const configuredModels = useMemo(
    () => selectableCatalogModels(models).filter((model) => model.configured),
    [models]
  );
  const selectableAgents = useMemo(
    () => settings.agents.filter((agent) => !agent.archived && agent.id !== PERSONAL_BUILTIN_AGENT_ID),
    [settings.agents]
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
      // 关闭态才落字段；开启态不写（缺省即启用，旧配置行为不变）。
      ...(draft.channelEnabled ? {} : { channelEnabled: false }),
      ...(draft.multiChannelEnabled ? { multiChannelEnabled: true } : {}),
      ...(draft.autoStartHidden ? { autoStartHidden: true } : {}),
      ...(proactiveRhythm ? { proactiveRhythm } : {}),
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

  function toggleRulesSection(): void {
    const next = !rulesExpanded;
    setRulesExpanded(next);
    if (next) void requestPermissionRules();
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
    setPinnedNotice(`已将「${item.name}」预填到上方项目路由表，请确认后点击右上角「保存配置」。`);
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
      setError("项目路由表的每一条都必须同时填写「项目名称」与「目标工作区路径」（或删除空行）。");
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

  return (
    <div className="personal-settings" data-pane="personal-settings">
      <header className="personal-settings-bar">
        <div className="personal-settings-hero">
          <AgentAvatar name={previewDisplayName} avatar={previewAvatar} className="personal-settings-avatar" />
          <div className="personal-settings-hero-copy">
            <strong>
              <span>{previewDisplayName}</span>
              <em className={`personal-settings-state${personalEnabled ? " is-on" : ""}`}>
                {personalEnabled ? "总控模式运行中" : "工作台模式"}
              </em>
              {isDirty && <em className="personal-settings-dirty">未保存修改</em>}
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

      <div className="personal-settings-body">
        {error && (
          <div className="personal-settings-error" role="alert">
            {error}
          </div>
        )}

        <section className="agent-card" aria-label="身份与人设">
          <div className="agent-card-head">
            <strong>身份与人设</strong>
            <small>定义个人总控的名称、定位与对话风格（独立于后台各专业助手）</small>
            <em className="agent-card-count">{draft.systemPrompt.length} 字</em>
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
                <small>显示在总控聊天气泡与顶栏；未设置时继承绑定角色头像或显示名称首字</small>
              </div>
            </div>
            <div className="agent-field-row">
              <label className="agent-field">
                <span>总控名称</span>
                <input
                  value={draft.name}
                  maxLength={40}
                  placeholder={`例如：${PERSONAL_DEFAULT_NAME}、贾维斯、小助手`}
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

            <label className="agent-field">
              <span>总控角色底座</span>
              <select
                value={draft.agentId}
                onChange={(event) => setDraft((cur) => ({ ...cur, agentId: event.target.value }))}
              >
                <option value="">内置「个人总控」（推荐 · 轻工具前缀、只做路由/派发/记忆）</option>
                {selectableAgents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    复用角色：{agent.name}{agent.description ? ` — ${agent.description}` : ""}
                  </option>
                ))}
              </select>
            </label>

            <label className="agent-field">
              <span>补充人设与派单偏好（可选）</span>
              <textarea
                rows={4}
                value={draft.systemPrompt}
                placeholder="例如：称呼我为老板；日常汇报先给结论再列变更清单；代码改动必须附测试结果…"
                onChange={(event) => setDraft((cur) => ({ ...cur, systemPrompt: event.target.value }))}
              />
            </label>
            <p className="agent-hint">
              补充指令会追加到总控系统提示词末尾，不影响内置三档派单协议；保存后若主线空闲将立即生效（对话历史完整保留）。
            </p>
            <div className="agent-field-row three">
              <label className="agent-field">
                <span>Div 气泡模式</span>
                <select
                  value={draft.divMode}
                  onChange={(event) => setDraft((cur) => ({ ...cur, divMode: event.target.value }))}
                >
                  <option value="">默认（关闭 / 继承底座）</option>
                  {DIV_MODE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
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
                  <option value="">默认（中等 / 继承底座）</option>
                  {THINKING_LEVELS.map((level) => (
                    <option key={level} value={level}>{thinkingLevelLabels[level]}</option>
                  ))}
                </select>
              </label>
            </div>
            <p className="agent-hint">
              以上模型与回复格式仅作用于个人总控主线；外部 IM 回合始终自动关闭 Div 气泡以保护卡片渲染。
            </p>
          </div>
        </section>

        <section className="agent-card" aria-label="记忆与个人主线">
          <div className="agent-card-head">
            <strong>个人主目录（Home）、记忆与主线</strong>
            <small>1 个个人日常主目录（Home）+ 按需挂载业务项目；总控专属记忆与主线在桌面和外部主 Bot 实时共享</small>
            {onOpenMemoryCenter && (
              <span className="agent-card-actions">
                <button type="button" className="secondary-button compact-button" onClick={onOpenMemoryCenter}>
                  <Brain size={13} />
                  <span>打开记忆中心</span>
                </button>
              </span>
            )}
          </div>
          <div className="agent-card-body">
            <label className="agent-field personal-route-ws-field">
              <span>个人日常主目录（Home · 推荐设为你的日常工作区）</span>
              <div className="personal-route-ws-input">
                <input
                  aria-label="个人日常主目录"
                  value={draft.homeWorkspace}
                  placeholder="留空则沿用内置目录；推荐选择常用日常文件夹（如 日常工作区）"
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
                    title="清空个人主目录设置"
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
            <p className="agent-hint">
              日常问答、文档/日报整理与飞书收到的图/文件（<code>inbox/</code>）均默认落入个人主目录 Home；<code>@助手</code> 未指定业务项目时也优先走 Home，不再误入工程页上次打开的仓库。
            </p>
            <p className="agent-hint">
              总控记录的记忆归档于个人专属库；标记为「置顶」的个人核心偏好（最多 400 字冻结快照）会在总控派发后台任务时自动带给专职助手，不影响工程工作台原生会话的前缀缓存。
            </p>
            <div className="personal-settings-thread-row">
              <div className="personal-settings-thread-info">
                <Sparkles size={14} />
                <div>
                  <strong>个人主线会话</strong>
                  <small>
                    {personal?.mainSessionPath
                      ? draft.channelEnabled
                        ? "已持久化主线：桌面端与外部主 Bot 实时共享同一条对话；临时支线与查阅历史不会改写主线绑定。"
                        : "已持久化主线：当前仅桌面端使用；重新开启对外通道后外部 Bot 会直接接上这条主线。"
                      : "进入个人总控模式后将自动创建并持久化主线对话。"}
                  </small>
                </div>
              </div>
              <button
                type="button"
                className="secondary-button compact-button"
                disabled={resettingThread || !personalEnabled}
                title={personalEnabled ? "开启一条干净的个人总控主线（旧主线仍保存在历史文件中）" : "需先启用个人总控模式"}
                onClick={() => void startFreshMainSession()}
              >
                <MessageSquarePlus size={13} />
                <span>{resettingThread ? "新建中…" : "开启新主线"}</span>
              </button>
            </div>
          </div>
        </section>

        <section className="agent-card" aria-label="通道常驻与多入口">
          <div className="agent-card-head">
            <strong>通道常驻与多入口</strong>
            <small>管理外部 IM Bot、开机托盘常驻、多通道并行与 Webhook 触发器（也可整体关闭，仅桌面端运行）</small>
            <span className="agent-card-actions">
              {onOpenWebhookSettings && (
                <button type="button" className="secondary-button compact-button" onClick={onOpenWebhookSettings}>
                  <span>配置 Webhook 触发器</span>
                </button>
              )}
              <button type="button" className="secondary-button compact-button" onClick={onOpenImSettings}>
                <Radio size={13} />
                <span>管理消息通道</span>
              </button>
            </span>
          </div>
          <div className="agent-card-body">
            {/* 开关在最上面：关掉后不再要求选主通道，也不会因此报错。 */}
            <label className="personal-channel-switch">
              <input
                type="checkbox"
                checked={draft.channelEnabled}
                onChange={(event) => setDraft((cur) => ({ ...cur, channelEnabled: event.target.checked }))}
              />
              <span>
                <strong>{draft.channelEnabled ? "已启用对外通道（手机 / 飞书对话）" : "通道已关闭 · 个人总控仅在桌面端运行"}</strong>
                <small>关闭后不建立任何 IM 连接，也不要求配置通道；「消息通道」里的原有配置原样保留，重新开启后仍沿用上次选择的主通道。</small>
              </span>
            </label>

            <label className="personal-channel-switch">
              <input
                type="checkbox"
                checked={draft.autoStartHidden}
                onChange={(event) => setDraft((cur) => ({ ...cur, autoStartHidden: event.target.checked }))}
              />
              <span>
                <strong>开机静默启动到托盘（Always-On 常驻）</strong>
                <small>默认关闭；开启后系统登录时自动在托盘常驻拉起 Bot（不抢焦点弹主窗口），配合休眠唤醒自愈保持手机随时可达。</small>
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
                <small>默认关闭（仅保留主入口 Bot，其余通道自动挂起）；开启后所有已启用通道可并行在线，按来源通道原路回发不串台。</small>
              </span>
            </label>

            <label className="agent-field">
              <span>主入口通道</span>
              <select
                value={draft.primaryChannelId}
                disabled={!draft.channelEnabled}
                onChange={(event) => setDraft((cur) => ({ ...cur, primaryChannelId: event.target.value }))}
              >
                <option value="">自动选取已启用的主通道（飞书优先）</option>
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
                      : "尚未配置外部 IM 通道（可选）"}
                </strong>
                <small>
                  {!draft.channelEnabled
                    ? "总控页面（顶栏、作品墙、后台任务派发）不受影响；重新勾选上方开关后再保存，即恢复对外 Bot。"
                    : previewPrimaryChannel
                      ? !imMasterEnabled
                        ? "IM 总开关当前关闭，个人总控仅在桌面端运行；如需手机/飞书对话请在「消息通道」打开总开关。"
                        : suspendedChannels.length > 0 && !draft.multiChannelEnabled
                          ? `启用总控模式时，其余 ${suspendedChannels.length} 条已启用通道（${suspendedChannels.map(channelLabel).join("、")}）将自动挂起，切回工作台或开启多通道并行后恢复。`
                          : draft.multiChannelEnabled && suspendedChannels.length > 0
                            ? `多通道并行已开启：主入口共享个人主线，其余 ${suspendedChannels.length} 条通道同时保持在线并原路回发。`
                            : "该通道已与桌面个人总控共享同一条主线会话。"
                      : "当前仅桌面端运行（不是错误项）。需要手机/飞书对话时，点击右上角「管理消息通道」接入飞书或自定义 Bot。"}
                </small>
              </div>
            </div>
          </div>
        </section>

        <section className="agent-card" aria-label="主动节律与免打扰">
          <div className="agent-card-head">
            <strong>主动节律与免打扰</strong>
            <small>所有主动提醒默认关闭；仅在存在待办、待拍板或简报变化时零 Token 轻提醒，绝不空打扰</small>
          </div>
          <div className="agent-card-body">
            <label className="personal-rhythm-switch">
              <input
                type="checkbox"
                checked={draft.morningBriefingEnabled}
                onChange={(event) => setDraft((cur) => ({ ...cur, morningBriefingEnabled: event.target.checked }))}
              />
              <span>
                <strong>每日早间简报（默认关闭 · 零 Token 纯代码探针）</strong>
                <small>在设定时刻后 2 小时窗口内，汇总需拍板、今日到期日历待办与昨夜日报并推一次飞书；全部清空时彻底静默。</small>
              </span>
            </label>
            {draft.morningBriefingEnabled && (
              <div className="personal-rhythm-inline">
                <label className="agent-field">
                  <span>早间简报时刻</span>
                  <input
                    type="time"
                    aria-label="早间简报时刻"
                    value={draft.morningBriefingTime}
                    onChange={(event) => setDraft((cur) => ({ ...cur, morningBriefingTime: event.target.value }))}
                  />
                </label>
              </div>
            )}

            <label className="personal-rhythm-switch">
              <input
                type="checkbox"
                checked={draft.todoReminderEnabled}
                onChange={(event) => setDraft((cur) => ({ ...cur, todoReminderEnabled: event.target.checked }))}
              />
              <span>
                <strong>个人待办到期提前提醒（默认关闭）</strong>
                <small>扫描日历待办中已设定具体时刻的未完成事项，临近到期时推桌面与飞书（每条待办按指纹去重仅提醒一次）。</small>
              </span>
            </label>
            {draft.todoReminderEnabled && (
              <div className="personal-rhythm-inline">
                <label className="agent-field">
                  <span>提前提醒时间</span>
                  <select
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
                </label>
              </div>
            )}

            <label className="personal-rhythm-switch">
              <input
                type="checkbox"
                checked={draft.quietHoursEnabled}
                onChange={(event) => setDraft((cur) => ({ ...cur, quietHoursEnabled: event.target.checked }))}
              />
              <span>
                <strong>免打扰时段 Quiet Hours（默认关闭）</strong>
                <small>开启后在免打扰时段内暂停主动简报与非紧急提醒（支持跨午夜，例如 22:30 至次日 08:00）。</small>
              </span>
            </label>
            {draft.quietHoursEnabled && (
              <div className="personal-rhythm-inline">
                <label className="agent-field">
                  <span>免打扰开始</span>
                  <input
                    type="time"
                    aria-label="免打扰开始"
                    value={draft.quietHoursStart}
                    onChange={(event) => setDraft((cur) => ({ ...cur, quietHoursStart: event.target.value }))}
                  />
                </label>
                <label className="agent-field">
                  <span>免打扰结束</span>
                  <input
                    type="time"
                    aria-label="免打扰结束"
                    value={draft.quietHoursEnd}
                    onChange={(event) => setDraft((cur) => ({ ...cur, quietHoursEnd: event.target.value }))}
                  />
                </label>
              </div>
            )}

            <div className="personal-proactive-block">
              <div className="personal-scope-head">
                <span className="personal-scope-title">
                  <Bell size={13} />
                  <span>主动巡检与派单策略（Observe → Auto）</span>
                </span>
              </div>
              <div className="personal-proactive-grid" role="radiogroup" aria-label="主动巡检与派单策略">
                {PROACTIVE_MODE_OPTIONS.map((option) => {
                  const selected = draft.proactiveMode === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`personal-access-option${selected ? " is-selected" : ""}`}
                      onClick={() => setDraft((cur) => ({ ...cur, proactiveMode: option.value }))}
                    >
                      <span className="personal-access-option-head">
                        <strong>{option.label}</strong>
                      </span>
                      <small>{option.desc}</small>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="personal-proactive-block" data-section="personal-callback-policy">
              <div className="personal-scope-head">
                <span className="personal-scope-title">
                  <Layers size={13} />
                  <span>多任务后台回报方式（防刷屏汇总）</span>
                </span>
                <small>单任务始终完成后即时回报；待拍板与退单重路由始终实时直通</small>
              </div>
              <div className="personal-proactive-grid" role="radiogroup" aria-label="多任务后台回报方式">
                {CALLBACK_POLICY_OPTIONS.map((option) => {
                  const selected = draft.callbackPolicy === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`personal-access-option${selected ? " is-selected" : ""}`}
                      onClick={() => setDraft((cur) => ({ ...cur, callbackPolicy: option.value }))}
                    >
                      <span className="personal-access-option-head">
                        <strong>{option.label}</strong>
                      </span>
                      <small>{option.desc}</small>
                    </button>
                  );
                })}
              </div>
              {draft.callbackPolicy === "digest" && (
                <div className="personal-digest-interval-row">
                  <label className="agent-field personal-digest-interval-field">
                    <span className="personal-digest-interval-label">
                      <Clock size={12} />
                      <span>长尾任务阶段播报间隔（仅本阶段有新完成项时触发）</span>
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
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="agent-card" aria-label="专职助手花名册与项目路由">
          <div className="agent-card-head">
            <strong>专职助手 @直呼花名册与按需挂载项目（Mounts）</strong>
            <small>管理可调度与可 @直呼的专职助手，以及按需挂载的业务项目路由（日常杂事走 Home，业务代码走 Mounts，按需加载不占前缀缓存）</small>
            <span className="agent-card-actions">
              <button type="button" className="secondary-button compact-button" onClick={() => addRoute()}>
                <Plus size={12} />
                <span>新增路由</span>
              </button>
            </span>
          </div>
          <div className="agent-card-body">
            {/* 可调度助手范围 */}
            <div className="personal-scope-block">
              <div className="personal-scope-head">
                <span className="personal-scope-title">
                  <Users size={13} />
                  <span>可调度专业助手范围（主线与飞书均支持 @助手 直呼）</span>
                  <em>
                    {draft.allowedAgentIds.length === 0
                      ? `不限（全部 ${selectableAgents.length} 个未归档助手）`
                      : `已限定 ${draft.allowedAgentIds.length} / ${selectableAgents.length} 个助手`}
                  </em>
                </span>
                {draft.allowedAgentIds.length > 0 && (
                  <button
                    type="button"
                    className="personal-scope-reset"
                    onClick={() => setDraft((cur) => ({ ...cur, allowedAgentIds: [] }))}
                  >
                    恢复全部可调度
                  </button>
                )}
              </div>
              {selectableAgents.length === 0 ? (
                <p className="agent-hint">暂无可用专业助手，请先在「Agent 角色」中创建或启用助手。</p>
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
              <p className="agent-hint">
                未勾选任何助手时表示全部允许；勾选后，总控的 `roster_list` 与 `task_dispatch` 均只允许调度白名单内的助手。
              </p>
            </div>

            {/* 工作区分组概览（自动接入总控 roster_list 与派单默认策略） */}
            <PersonalWorkspaceGroupsSummary agents={settings.agents} />

            {/* 显式项目路由表 */}
            <div className="personal-routes-block" ref={routesSectionRef}>
              <div className="personal-scope-head">
                <span className="personal-scope-title">
                  <Route size={13} />
                  <span>项目路由表</span>
                  <em>{draft.routes.length} 条</em>
                </span>
              </div>

              {unroutedRecentWorkspaces.length > 0 && (
                <div className="personal-route-quick">
                  <span>从最近工作区快捷添加：</span>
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
                  还没有配置项目路由。添加后，说出项目简称或别名（如「把插件的登录修一下」），总控就能直接路由到准确工作区与默认助手，减少反复追问。
                </div>
              ) : (
                <div className="personal-route-list">
                  {draft.routes.map((route) => (
                    <div key={route.id} className="personal-route-card">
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
                          <span>别名 / 关键词（逗号分隔）</span>
                          <input
                            value={route.aliasesText}
                            placeholder="如 桌面端, 插件, ca"
                            onChange={(event) => updateRoute(route.id, { aliasesText: event.target.value })}
                          />
                        </label>
                        <button
                          type="button"
                          className="icon-button compact-icon personal-route-delete"
                          title="删除此路由"
                          aria-label={`删除路由 ${route.name || route.id}`}
                          onClick={() => removeRoute(route.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="personal-route-row-mid">
                        <label className="agent-field personal-route-ws-field">
                          <span>目标工作区路径</span>
                          <div className="personal-route-ws-input">
                            <input
                              value={route.workspace}
                              placeholder="选择或输入工作区绝对路径"
                              onChange={(event) => updateRoute(route.id, { workspace: event.target.value })}
                            />
                            <button
                              type="button"
                              className="secondary-button compact-button"
                              title="浏览文件夹"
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
                            <option value="">由总控按能力自动匹配</option>
                            {selectableAgents.map((agent) => (
                              <option key={agent.id} value={agent.id}>{agent.name}</option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="personal-route-row-bot">
                        <label className="agent-field">
                          <span>项目简介 / 派单备注（可选）</span>
                          <input
                            value={route.note}
                            placeholder="如 Electron 桌面客户端，改完需跑 npm run build"
                            onChange={(event) => updateRoute(route.id, { note: event.target.value })}
                          />
                        </label>
                        <label className="agent-field">
                          <span>专属权限上限</span>
                          <select
                            value={route.accessMode}
                            onChange={(event) => updateRoute(route.id, { accessMode: event.target.value })}
                          >
                            <option value="">继承总控默认权限</option>
                            <option value="workspace">工作区访问 + 审批回传</option>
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
                        <span>启用 Git Worktree 并行隔离（同仓库多个写任务可在独立目录与临时分支并行执行）</span>
                      </label>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="agent-card" aria-label="安全上限与后台权限">
          <div className="agent-card-head">
            <strong>安全上限与后台权限</strong>
            <small>总控派单与直呼专职助手均严格遵守此权限天花板（只可降权，绝不越权）</small>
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
                <small>仅用于 roster_list 辅助排序，不自动改写项目路由表或权限；可随时重置</small>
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
                <div className="personal-intel-empty">
                  暂无学习记录。随着日常工作台对话与后台派单验收累积，系统会自动按时间衰减整理各工作区的常用助手与避坑提示。
                </div>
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
                            title={alreadyRouted ? "该工作区已在上方项目路由表中" : "预填项目名称、路径与常用 Top1 助手到路由表（保存后生效）"}
                            onClick={() => pinIntelWorkspaceAsRoute(item)}
                          >
                            <Pin size={12} />
                            <span>{alreadyRouted ? "已在路由表" : "固定为项目路由"}</span>
                          </button>
                        </div>
                        {item.summary && (
                          <p className="personal-intel-summary">{item.summary}</p>
                        )}
                        {item.topAgents.length > 0 && (
                          <div className="personal-intel-agents">
                            <span className="personal-intel-label">常用助手：</span>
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

        <section className="agent-card personal-intel-card" aria-label="已习得的放行规则">
          <div className="agent-card-head personal-intel-head">
            <button
              type="button"
              className="personal-intel-toggle personal-rules-toggle"
              aria-expanded={rulesExpanded}
              onClick={toggleRulesSection}
            >
              {rulesExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span className="personal-intel-toggle-copy">
                <strong>已习得的放行规则</strong>
                <small>在飞书或桌面点「本工作区同类始终允许」沉淀的规则，严格受工作区权限上限约束，可随时撤销</small>
              </span>
            </button>
            {rulesExpanded && (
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
            )}
          </div>
          {rulesExpanded && (
            <div className="agent-card-body personal-intel-body">
              {personalRules === undefined ? (
                <div className="personal-intel-empty">正在读取放行规则…</div>
              ) : personalRules.length === 0 ? (
                <div className="personal-intel-empty">
                  暂无已习得的放行规则。当你在审批卡片点击「本工作区同类始终允许」后，对应的工作区与工具/命令前缀会出现在这里。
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
          )}
        </section>
      </div>
    </div>
  );
}
