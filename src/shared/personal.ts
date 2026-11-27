import type {
  AccessMode,
  AgentProfile,
  ImChannelConfig,
  ImSettings,
  PersonalDispatchRoute,
  PersonalModeSettings,
  ThinkingLevel
} from "./protocol.js";
import { THINKING_LEVELS } from "./thinking-levels.js";

/**
 * Personal Agent 模式（单入口个人总控 + 后台多工作区助手分发）的共享纯逻辑。
 *
 * 这一层不碰 Node/Electron、不做 I/O：主进程（设置落盘、IM 单一 Bot 收敛）、
 * utility（主线会话与派发闭环）与渲染端（顶栏模式切换、配置页与抽屉）共用同一口径。
 */

/** 内置个人总控的固定虚拟角色 id（无需用户预先建助手也能一键切入 Personal Agent 模式）。 */
export const PERSONAL_BUILTIN_AGENT_ID = "personal-concierge";

/** 个人总控默认名称。 */
export const PERSONAL_DEFAULT_NAME = "个人总控";

/** 个人总控默认副标题 / 简介。 */
export const PERSONAL_DEFAULT_TAGLINE = "单一入口总控 · 后台分发专业助手至各工作区";

/** 个人总控默认主目录名（位于 `<agentDir>/personal-home`，与任何业务代码仓库解耦）。 */
export const PERSONAL_HOME_DIR_NAME = "personal-home";

/** 个人主线会话的默认标题。 */
export const PERSONAL_MAIN_SESSION_TITLE = "个人总控 · 主线";

/** Personal 模式下后台工作区任务的缺省访问权限：工作区内写文件自动放行，高风险命令/越界走审批回传单 Bot。 */
export const PERSONAL_DEFAULT_WORKER_ACCESS_MODE: AccessMode = "workspace";

const VALID_ACCESS_MODES: readonly AccessMode[] = ["read-only", "ask", "workspace", "full"];

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeModelRef(value: unknown): { provider: string; id: string } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const provider = trimmed(raw.provider);
  const id = trimmed(raw.id);
  return provider && id ? { provider, id } : undefined;
}

function normalizeAliases(value: unknown): string[] {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,，;；\n]+/u)
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of source) {
    const clean = trimmed(item);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= 20) break;
  }
  return result;
}

function normalizePersonalRoutes(value: unknown): PersonalDispatchRoute[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seenIds = new Set<string>();
  const routes: PersonalDispatchRoute[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const name = trimmed(raw.name);
    const workspace = trimmed(raw.workspace);
    if (!name || !workspace) continue;
    let id = trimmed(raw.id) ?? `route-${index + 1}`;
    while (seenIds.has(id)) id = `${id}-${routes.length + 1}`;
    seenIds.add(id);
    const aliases = normalizeAliases(raw.aliases);
    const agentId = trimmed(raw.agentId);
    const note = trimmed(raw.note);
    const accessMode = VALID_ACCESS_MODES.includes(raw.accessMode as AccessMode)
      ? (raw.accessMode as AccessMode)
      : undefined;
    routes.push({
      id,
      name,
      aliases,
      workspace,
      ...(agentId && agentId !== PERSONAL_BUILTIN_AGENT_ID ? { agentId } : {}),
      ...(note ? { note } : {}),
      ...(accessMode ? { accessMode } : {})
    });
    if (routes.length >= 64) break;
  }
  return routes.length > 0 ? routes : undefined;
}

function normalizeAllowedAgentIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    const clean = trimmed(item);
    if (!clean || clean === PERSONAL_BUILTIN_AGENT_ID || seen.has(clean)) continue;
    seen.add(clean);
    ids.push(clean);
  }
  return ids.length > 0 ? ids : undefined;
}

/** 规范化路径键（统一斜杠、去末尾多余斜杠、小写比较，用于跨平台匹配路由工作区）。 */
export function normalizePersonalWorkspaceKey(path: string): string {
  const unified = path.trim().replace(/\\/gu, "/").replace(/\/+$/u, "");
  return (unified || "/").toLowerCase();
}

/**
 * 归一化 `settings.personal`（主进程持久化、migrateSettings、utility 镜像与渲染端共用）。
 * 缺省未配置时返回 undefined（不往 settings.json 落空壳）；只要显式配置了任一有效字段或 enabled=true 即保留。
 */
export function normalizePersonalSettings(value: unknown): PersonalModeSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const enabled = raw.enabled === true;
  const name = trimmed(raw.name);
  const tagline = trimmed(raw.tagline);
  const systemPrompt = trimmed(raw.systemPrompt);
  const defaultModel = normalizeModelRef(raw.defaultModel);
  const defaultThinkingLevel = THINKING_LEVELS.includes(raw.defaultThinkingLevel as ThinkingLevel)
    ? (raw.defaultThinkingLevel as ThinkingLevel)
    : undefined;
  const agentId = trimmed(raw.agentId);
  const primaryChannelId = trimmed(raw.primaryChannelId);
  const workerAccessMode = VALID_ACCESS_MODES.includes(raw.workerAccessMode as AccessMode)
    ? (raw.workerAccessMode as AccessMode)
    : undefined;
  const routes = normalizePersonalRoutes(raw.routes);
  const allowedAgentIds = normalizeAllowedAgentIds(raw.allowedAgentIds);
  const mainSessionPath = trimmed(raw.mainSessionPath);
  if (
    !enabled
    && !name
    && !tagline
    && !systemPrompt
    && !defaultModel
    && !defaultThinkingLevel
    && !agentId
    && !primaryChannelId
    && !workerAccessMode
    && !routes
    && !allowedAgentIds
    && !mainSessionPath
  ) {
    return undefined;
  }
  return {
    enabled,
    ...(name ? { name } : {}),
    ...(tagline ? { tagline } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(defaultModel ? { defaultModel } : {}),
    ...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
    ...(agentId ? { agentId } : {}),
    ...(primaryChannelId ? { primaryChannelId } : {}),
    ...(workerAccessMode ? { workerAccessMode } : {}),
    ...(routes ? { routes } : {}),
    ...(allowedAgentIds ? { allowedAgentIds } : {}),
    ...(mainSessionPath ? { mainSessionPath } : {})
  };
}

/**
 * 按 Personal 配置过滤允许总控调度的专业助手：
 * - 始终排除已归档助手与内置虚拟总控 `personal-concierge`；
 * - 若配置了非空 `allowedAgentIds` 白名单，则只保留白名单内助手。
 */
export function filterPersonalDispatchAgents(
  agents: readonly AgentProfile[],
  personal?: PersonalModeSettings
): AgentProfile[] {
  const candidates = agents.filter((agent) => !agent.archived && agent.id !== PERSONAL_BUILTIN_AGENT_ID);
  const allow = personal?.allowedAgentIds;
  if (!allow || allow.length === 0) return candidates;
  const allowSet = new Set(allow);
  return candidates.filter((agent) => allowSet.has(agent.id));
}

/** 按工作区路径查找命中的显式项目路由（用于继承项目级专属权限覆盖）。 */
export function findPersonalRouteByWorkspace(
  routes: readonly PersonalDispatchRoute[] | undefined,
  workspace: string | undefined
): PersonalDispatchRoute | undefined {
  if (!routes || routes.length === 0 || !workspace?.trim()) return undefined;
  const targetKey = normalizePersonalWorkspaceKey(workspace);
  return routes.find((route) => normalizePersonalWorkspaceKey(route.workspace) === targetKey);
}

/** 解析个人总控对用户展示的名称（显式自定义名 > 绑定角色名 > 默认「个人总控」）。 */
export function resolvePersonalDisplayName(
  agents: readonly AgentProfile[] | undefined,
  personal?: PersonalModeSettings
): string {
  const customName = trimmed(personal?.name);
  if (customName) return customName;
  const agentId = trimmed(personal?.agentId);
  if (agentId && agentId !== PERSONAL_BUILTIN_AGENT_ID) {
    const matched = agents?.find((agent) => agent.id === agentId && !agent.archived);
    if (matched?.name?.trim()) return matched.name.trim();
  }
  return PERSONAL_DEFAULT_NAME;
}

/** 解析个人总控对用户展示的副标题/简介（显式自定义副标题 > 绑定角色简介 > 默认说明）。 */
export function resolvePersonalTagline(
  agents: readonly AgentProfile[] | undefined,
  personal?: PersonalModeSettings
): string {
  const customTagline = trimmed(personal?.tagline);
  if (customTagline) return customTagline;
  const agentId = trimmed(personal?.agentId);
  if (agentId && agentId !== PERSONAL_BUILTIN_AGENT_ID) {
    const matched = agents?.find((agent) => agent.id === agentId && !agent.archived);
    if (matched?.description?.trim()) return matched.description.trim();
  }
  return PERSONAL_DEFAULT_TAGLINE;
}

/** 读取 Personal 模式下后台工作区任务的生效访问权限（缺省 `"workspace"`）。 */
export function effectivePersonalWorkerAccessMode(personal?: PersonalModeSettings): AccessMode {
  return personal?.workerAccessMode && VALID_ACCESS_MODES.includes(personal.workerAccessMode)
    ? personal.workerAccessMode
    : PERSONAL_DEFAULT_WORKER_ACCESS_MODE;
}

/**
 * 解析 Personal 模式下唯一对外提供服务的 IM 主通道：
 * - Personal 模式未开启：返回 undefined（工作台模式，全部已启用通道各自按原配置运行）；
 * - 指定了 `primaryChannelId` 且该通道存在于 `im.channels`：以它为唯一对外 Bot；
 * - 未指定或指向已删除通道：优先选择第一条 `enabled` 的飞书通道 → 第一条 `enabled` 通道 → 第一条已配置通道；
 * - 无任何通道时返回 undefined。
 */
export function resolvePersonalPrimaryChannel(
  im: ImSettings | undefined,
  personal: PersonalModeSettings | undefined
): ImChannelConfig | undefined {
  if (!personal?.enabled) return undefined;
  const channels = im?.channels ?? [];
  if (channels.length === 0) return undefined;
  if (personal.primaryChannelId) {
    const exact = channels.find((channel) => channel.id === personal.primaryChannelId);
    if (exact) return exact;
  }
  return channels.find((channel) => channel.enabled && channel.kind === "feishu")
    ?? channels.find((channel) => channel.enabled)
    ?? channels[0];
}
