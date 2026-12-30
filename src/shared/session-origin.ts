import type { AutomationRunRecord, SessionForkInfo, SessionOrigin, SessionSummary } from "./protocol.js";
import { PERSONAL_BUILTIN_AGENT_ID } from "./personal.js";

/**
 * 会话来源标记的共享口径（2026-11-02 自动化任务面板 P0；2026-11-12 扩到 IM）。
 *
 * 为什么单独成模块：主进程（摘要缓存、搜索、最近会话）与渲染端（列表过滤）
 * 必须用同一套判定，避免「列表里藏了、搜索里还出来」这类口径漂移。本模块
 * 不依赖 Node/Electron，也不依赖 cron，便于两侧共用。
 */

/**
 * Pi custom entry 的类型名：写入会话 JSONL，不参与 LLM 上下文。
 * 字段名里的 automation 是历史包袱（首版只有自动化一种来源）——现在镜像了
 * 自动化与 IM 两种 kind，新代码请用 {@link SESSION_ORIGIN_CUSTOM_TYPE}。
 */
export const SESSION_ORIGIN_CUSTOM_TYPE = "pidesktop.session.origin";

/** Pi custom entry 类型名：记录节点分叉的溯源信息（不参与 LLM 上下文）。 */
export const SESSION_FORK_CUSTOM_TYPE = "pidesktop.session.fork";

/** @deprecated 旧名（保留以免改动既有调用点）；新代码用 SESSION_ORIGIN_CUSTOM_TYPE。 */
export const AUTOMATION_SESSION_ORIGIN_CUSTOM_TYPE = SESSION_ORIGIN_CUSTOM_TYPE;

/** 旧数据兜底：2026-11-02 之前创建的自动化会话只有这个标题前缀，没有 origin。 */
export const LEGACY_AUTOMATION_SESSION_TITLE_PREFIX = "自动化 · ";

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * 净化一条 custom entry 的 data。
 *
 * - `kind: "automation"` 要求 taskId 非空；
 * - `kind: "im"` 要求 channelId / sessionKey / peerId 都非空；
 * - 其他/坏数据一律返回 undefined（摘要缓存据此忽略，不让坏记录把整个会话
 *   列表带崩）。
 */
export function normalizeSessionOrigin(value: unknown): SessionOrigin | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === "personal") {
    const role = record.role === "main" || record.role === "side" ? record.role : undefined;
    const directAgentId = nonEmptyString(record.directAgentId);
    return {
      kind: "personal",
      ...(role ? { role } : {}),
      ...(directAgentId ? { directAgentId } : {})
    };
  }
  if (record.kind === "im") {
    const channelId = nonEmptyString(record.channelId);
    const sessionKey = nonEmptyString(record.sessionKey);
    const peerId = nonEmptyString(record.peerId);
    if (!channelId || !sessionKey || !peerId) return undefined;
    const displayName = nonEmptyString(record.displayName);
    return { kind: "im", channelId, sessionKey, peerId, ...(displayName ? { displayName } : {}) };
  }
  if (record.kind !== "automation") return undefined;
  const taskId = nonEmptyString(record.taskId);
  if (!taskId) return undefined;
  const taskName = nonEmptyString(record.taskName);
  const runId = nonEmptyString(record.runId);
  return {
    kind: "automation",
    taskId,
    ...(taskName ? { taskName } : {}),
    ...(runId ? { runId } : {})
  };
}

/** 净化一条 custom entry 的分叉溯源 data；坏数据返回 undefined，不影响会话列表。 */
export function normalizeSessionForkInfo(value: unknown): SessionForkInfo | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const parentSessionId = nonEmptyString(record.parentSessionId);
  const parentSessionPath = nonEmptyString(record.parentSessionPath);
  const mode = record.mode;
  const forkedAt = record.forkedAt;
  if (!parentSessionId || !parentSessionPath) return undefined;
  if (mode !== "after-assistant" && mode !== "before-user") return undefined;
  if (typeof forkedAt !== "number" || !Number.isFinite(forkedAt)) return undefined;
  const parentTitle = nonEmptyString(record.parentTitle);
  const fromTurnIndex = typeof record.fromTurnIndex === "number" && Number.isInteger(record.fromTurnIndex) && record.fromTurnIndex >= 1
    ? record.fromTurnIndex
    : undefined;
  return {
    parentSessionId,
    parentSessionPath,
    ...(parentTitle ? { parentTitle } : {}),
    ...(fromTurnIndex !== undefined ? { fromTurnIndex } : {}),
    mode,
    forkedAt
  };
}

/**
 * 是否为自动化运行会话。
 *
 * 新会话看 `origin`；升级前的旧会话没有 custom entry，只能用标题前缀兜底。
 * 兜底只用于「列表/搜索隔离」，不写回任何存储，也不会把用户手工改名后的
 * 旧会话强行隐藏（宁可漏藏，不错误隐藏用户会话）。
 *
 * IM 会话**不**在过滤范围内：它是用户自己的对话（只是入口在飞书上），
 * 话题列表默认可见，用户可自行改名。
 */
export function isAutomationSessionSummary(session: Pick<SessionSummary, "origin" | "title">): boolean {
  if (session.origin?.kind === "automation") return true;
  return session.title.startsWith(LEGACY_AUTOMATION_SESSION_TITLE_PREFIX);
}

/** 是否为 IM 通道会话（标题可辨认、绑定表可回查；不参与任何隐藏口径）。 */
export function isImSessionSummary(session: Pick<SessionSummary, "origin">): boolean {
  return session.origin?.kind === "im";
}

function normalizeSessionPathKey(path: string): string {
  return path.trim().replace(/\\/gu, "/").toLowerCase();
}

/**
 * 是否为 Personal Agent 单入口总控会话。
 *
 * 判定顺序：持久 origin 标记 → 内置虚拟总控角色 id → 当前配置的 mainSessionPath 兜底。
 * 工作台列表与 Personal 模式独立列表共用此口径，保证两套会话列表彻底隔离、零漂移。
 */
export function isPersonalSessionSummary(
  session: Pick<SessionSummary, "origin"> & { agentId?: string; path?: string },
  mainSessionPath?: string
): boolean {
  if (session.origin?.kind === "personal") return true;
  if (session.agentId?.toLowerCase() === PERSONAL_BUILTIN_AGENT_ID) return true;
  if (mainSessionPath && session.path) {
    return normalizeSessionPathKey(session.path) === normalizeSessionPathKey(mainSessionPath);
  }
  return false;
}

/** Personal 侧栏分区角色：当前共享主线 / 临时支线 / 过往主线。 */
export type PersonalSessionRole = "main" | "side" | "past-main";

export function classifyPersonalSessionRole(
  session: Pick<SessionSummary, "origin" | "path">,
  mainSessionPath?: string
): PersonalSessionRole {
  const saved = mainSessionPath?.trim();
  if (saved && session.path && normalizeSessionPathKey(session.path) === normalizeSessionPathKey(saved)) {
    return "main";
  }
  if (session.origin?.kind === "personal" && session.origin.role === "side") {
    return "side";
  }
  return "past-main";
}

/**
 * 是否为独立后台运行的自动化记录（排除「投递进既有会话」的定时提醒记录）。
 * `deliveryMode: "session"` / `status: "delivered"` 仅表示把提醒投递回原对话，
 * 不代表目标会话本身起源于后台自动化任务。
 */
export function isBackgroundAutomationRun(
  run: Pick<AutomationRunRecord, "deliveryMode" | "status">
): boolean {
  return run.deliveryMode !== "session" && run.status !== "delivered";
}

/**
 * 判定 Personal 模式下主区当前是否正处于总控自身会话（而非钻进后台助手/工程会话查看）。
 *
 * 必须先判定会话本身的 Personal 归属，再看是否命中 `automationRuns` / 队列：
 * 总控模式下在总控会话内创建的会话绑定定时提醒（`deliveryMode: "session"`）触发后，
 * `automationRuns` 里会出现 `sessionId === 当前总控会话` 的投递记录；不能因此把总控会话
 * 误判成后台助手会话而弹出「返回总控」横幅。
 */
export function isViewingPersonalMainSession(input: {
  personalModeActive: boolean;
  activeAgentId?: string;
  activeSessionFile?: string;
  activeSessionSummary?: Pick<SessionSummary, "origin" | "agentId" | "path">;
  mainSessionPath?: string;
  hasActiveQueueTask?: boolean;
  hasRecentRun?: boolean;
}): boolean {
  if (!input.personalModeActive) return true;
  if (input.activeSessionSummary && isPersonalSessionSummary(input.activeSessionSummary, input.mainSessionPath)) {
    return true;
  }
  if (input.activeAgentId?.toLowerCase() === PERSONAL_BUILTIN_AGENT_ID) return true;
  const saved = input.mainSessionPath?.trim();
  const current = input.activeSessionFile?.trim();
  if (saved && current && normalizeSessionPathKey(saved) === normalizeSessionPathKey(current)) {
    return true;
  }
  if (input.hasActiveQueueTask || input.hasRecentRun) return false;
  if (saved && current) return false;
  return !input.activeSessionSummary || input.activeSessionSummary.origin?.kind !== "automation";
}
