import { normalizeAvatarDataUrl } from "./avatar.js";
import type {
  AccessMode,
  AgentProfile,
  DivBubbleMode,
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
const VALID_DIV_MODES: readonly DivBubbleMode[] = ["off", "auto", "always"];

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
  const avatar = normalizeAvatarDataUrl(raw.avatar);
  const tagline = trimmed(raw.tagline);
  const systemPrompt = trimmed(raw.systemPrompt);
  const defaultModel = normalizeModelRef(raw.defaultModel);
  const defaultThinkingLevel = THINKING_LEVELS.includes(raw.defaultThinkingLevel as ThinkingLevel)
    ? (raw.defaultThinkingLevel as ThinkingLevel)
    : undefined;
  const divMode = VALID_DIV_MODES.includes(raw.divMode as DivBubbleMode)
    ? (raw.divMode as DivBubbleMode)
    : undefined;
  const agentId = trimmed(raw.agentId);
  const primaryChannelId = trimmed(raw.primaryChannelId);
  // 通道开关：只记显式的 false（缺省 = 启用，旧配置行为不变）。
  const channelEnabled = raw.channelEnabled === false ? false : undefined;
  const workerAccessMode = VALID_ACCESS_MODES.includes(raw.workerAccessMode as AccessMode)
    ? (raw.workerAccessMode as AccessMode)
    : undefined;
  const routes = normalizePersonalRoutes(raw.routes);
  const allowedAgentIds = normalizeAllowedAgentIds(raw.allowedAgentIds);
  const mainSessionPath = trimmed(raw.mainSessionPath);
  if (
    !enabled
    && !name
    && !avatar
    && !tagline
    && !systemPrompt
    && !defaultModel
    && !defaultThinkingLevel
    && !divMode
    && !agentId
    && !primaryChannelId
    && channelEnabled !== false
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
    ...(avatar ? { avatar } : {}),
    ...(tagline ? { tagline } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(defaultModel ? { defaultModel } : {}),
    ...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
    ...(divMode ? { divMode } : {}),
    ...(agentId ? { agentId } : {}),
    ...(primaryChannelId ? { primaryChannelId } : {}),
    ...(channelEnabled === false ? { channelEnabled: false } : {}),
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

/** 解析个人总控对用户展示的头像（显式自定义头像 > 绑定角色头像 > undefined）。 */
export function resolvePersonalAvatar(
  agents: readonly AgentProfile[] | undefined,
  personal?: PersonalModeSettings
): string | undefined {
  const customAvatar = normalizeAvatarDataUrl(personal?.avatar);
  if (customAvatar) return customAvatar;
  const agentId = trimmed(personal?.agentId);
  if (agentId && agentId !== PERSONAL_BUILTIN_AGENT_ID) {
    const matched = agents?.find((agent) => agent.id === agentId && !agent.archived);
    const boundAvatar = normalizeAvatarDataUrl(matched?.avatar);
    if (boundAvatar) return boundAvatar;
  }
  return undefined;
}

/** 注入 Personal 主线会话的后台任务回执前缀（由 main/runtime-personal.ts 生成）。 */
export const PERSONAL_TASK_CALLBACK_PREFIX = "[后台任务回报]";

const CALLBACK_TRAILING_INSTRUCTION = "请向用户简洁汇报这次后台任务的结论与关键产物";

export interface ParsedPersonalTaskCallback {
  taskName: string;
  status: "ok" | "error" | "aborted";
  statusLabel: string;
  round?: number;
  runId?: string;
  taskId?: string;
  agentName?: string;
  workspaceName?: string;
  workspacePath?: string;
  durationSeconds?: number;
  durationText?: string;
  changedFileCount?: number;
  changedFiles?: string[];
  changedFilesTruncated?: boolean;
  error?: string;
  preview?: string;
}

/**
 * 纯 JS UTF-8 解码旧历史里遗留的 git 八进制转义串（例如 `\351\200\232`），
 * 让修复 core.quotePath 之前已经落盘的历史会话回执也能正常显示中文路径。
 */
export function decodeGitOctalEscapes(text: string): string {
  if (!text.includes("\\")) return text;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  return text.replace(/(?:\\[0-7]{3})+/gu, (seq) => {
    const bytes = new Uint8Array(seq.length / 4);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Number.parseInt(seq.slice(i * 4 + 1, i * 4 + 4), 8);
    }
    return decoder.decode(bytes);
  });
}

/** 将回执里的秒数格式化为更紧凑易读的耗时标签（如 `12s` / `16m05s` / `1h02m`）。 */
export function formatCallbackDurationSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return `${safe}s`;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  return `${minutes}m${String(secs).padStart(2, "0")}s`;
}

/**
 * 解析 Personal 主线会话里注入的 `[后台任务回报]` 文本，供聊天 UI 渲染为轻量折叠胶囊、
 * 缩略导航展示简洁标题，同时兼容历史会话 JSONL。非回执消息返回 undefined。
 */
export function parsePersonalTaskCallbackText(text: string): ParsedPersonalTaskCallback | undefined {
  const trimmedText = text.trimStart();
  if (!trimmedText.startsWith(PERSONAL_TASK_CALLBACK_PREFIX)) return undefined;
  const lines = trimmedText.split(/\r?\n/u);
  const headerRest = (lines[0] ?? "").slice(PERSONAL_TASK_CALLBACK_PREFIX.length).trim();
  if (!headerRest) return undefined;

  let taskName = headerRest;
  let status: "ok" | "error" | "aborted" = "ok";
  let statusLabel = "已完成";
  let round: number | undefined;

  const headerMatch = headerRest.match(/^(.*?)\s*[（(](已完成|已中止|执行失败)(?:\s*·\s*第\s*(\d+)\s*轮)?[）)]\s*$/u);
  if (headerMatch) {
    taskName = (headerMatch[1] ?? "").trim() || headerRest;
    statusLabel = headerMatch[2] ?? "已完成";
    status = statusLabel === "执行失败" ? "error" : statusLabel === "已中止" ? "aborted" : "ok";
    if (headerMatch[3]) {
      const parsedRound = Number(headerMatch[3]);
      if (Number.isFinite(parsedRound) && parsedRound > 1) round = parsedRound;
    }
  }

  let runId: string | undefined;
  let taskId: string | undefined;
  let agentName: string | undefined;
  let workspaceName: string | undefined;
  let workspacePath: string | undefined;
  let durationSeconds: number | undefined;
  let durationText: string | undefined;
  let changedFileCount: number | undefined;
  let changedFiles: string[] | undefined;
  let changedFilesTruncated: boolean | undefined;
  let error: string | undefined;
  const previewLines: string[] = [];
  let inPreview = false;

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const cleanLine = line.trim();
    if (cleanLine.startsWith(CALLBACK_TRAILING_INSTRUCTION)) break;

    if (!inPreview && i === 1 && cleanLine.includes("runId:")) {
      for (const part of cleanLine.split("|")) {
        const segment = part.trim();
        if (segment.startsWith("runId:")) runId = segment.slice("runId:".length).trim() || undefined;
        else if (segment.startsWith("taskId:")) taskId = segment.slice("taskId:".length).trim() || undefined;
        else if (segment.startsWith("助手:") || segment.startsWith("助手：")) agentName = segment.slice(3).trim() || undefined;
        else if (segment.startsWith("工作区:") || segment.startsWith("工作区：")) {
          const rawWs = segment.slice(4).trim();
          const wsMatch = rawWs.match(/^(.*?)\s*\((.+)\)$/u);
          if (wsMatch) {
            workspaceName = wsMatch[1]?.trim() || undefined;
            workspacePath = wsMatch[2]?.trim() || undefined;
          } else if (rawWs) {
            workspaceName = rawWs;
          }
        } else if (segment.startsWith("耗时:") || segment.startsWith("耗时：")) {
          const rawDur = segment.slice(3).trim();
          const secMatch = rawDur.match(/^(\d+)s$/u);
          if (secMatch) {
            durationSeconds = Number(secMatch[1]);
            durationText = formatCallbackDurationSeconds(durationSeconds);
          } else if (rawDur) {
            durationText = rawDur;
          }
        }
      }
      continue;
    }

    if (!inPreview) {
      const filesMatch = cleanLine.match(/^改动文件[（(](\d+)[）)][：:]\s*(.*)$/u);
      if (filesMatch) {
        changedFileCount = Number(filesMatch[1]);
        let rest = decodeGitOctalEscapes((filesMatch[2] ?? "").trim());
        if (rest.endsWith("…") || rest.endsWith("...")) {
          changedFilesTruncated = true;
          rest = rest.replace(/(?:…|\.{3})$/u, "").trim();
        }
        const items = rest.split(/,\s*/u).map((item) => item.trim()).filter(Boolean);
        if (items.length > 0) changedFiles = items;
        continue;
      }

      if (cleanLine.startsWith("失败原因：") || cleanLine.startsWith("失败原因:")) {
        error = cleanLine.slice(5).trim() || undefined;
        continue;
      }

      if (cleanLine.startsWith("输出摘要：") || cleanLine.startsWith("输出摘要:")) {
        inPreview = true;
        const firstPreview = decodeGitOctalEscapes(cleanLine.slice(5).trim());
        if (firstPreview) previewLines.push(firstPreview);
        continue;
      }
    } else {
      previewLines.push(decodeGitOctalEscapes(line));
    }
  }

  const preview = previewLines.join("\n").trim() || undefined;
  return {
    taskName,
    status,
    statusLabel,
    ...(round ? { round } : {}),
    ...(runId ? { runId } : {}),
    ...(taskId ? { taskId } : {}),
    ...(agentName ? { agentName } : {}),
    ...(workspaceName ? { workspaceName } : {}),
    ...(workspacePath ? { workspacePath } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(durationText ? { durationText } : {}),
    ...(changedFileCount !== undefined ? { changedFileCount } : {}),
    ...(changedFiles ? { changedFiles } : {}),
    ...(changedFilesTruncated ? { changedFilesTruncated } : {}),
    ...(error ? { error } : {}),
    ...(preview ? { preview } : {})
  };
}

/** 个人总控是否启用「对外单一 IM 通道」（缺省 true；只有显式 `channelEnabled: false` 才关闭）。 */
export function personalChannelEnabled(personal?: PersonalModeSettings): boolean {
  return personal?.channelEnabled !== false;
}

/**
 * 解析 Personal 模式下唯一对外提供服务的 IM 主通道：
 * - Personal 模式未开启：返回 undefined（工作台模式，全部已启用通道各自按原配置运行）；
 * - 显式关闭通道（`channelEnabled: false`）：返回 undefined（个人总控仅桌面端运行，不接管任何通道）；
 * - 指定了 `primaryChannelId` 且该通道存在于 `im.channels`：以它为唯一对外 Bot；
 * - 未指定或指向已删除通道：优先选择第一条 `enabled` 的飞书通道 → 第一条 `enabled` 通道 → 第一条已配置通道；
 * - 无任何通道时返回 undefined。
 */
export function resolvePersonalPrimaryChannel(
  im: ImSettings | undefined,
  personal: PersonalModeSettings | undefined
): ImChannelConfig | undefined {
  if (!personal?.enabled) return undefined;
  if (!personalChannelEnabled(personal)) return undefined;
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
