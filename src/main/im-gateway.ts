import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import {
  createImApprovalCode,
  IM_DEFAULT_APPROVAL_TIMEOUT_MS,
  IM_MAX_ANSWER_CHARS,
  imGroupSessionKey,
  imSessionKey,
  parseImSessionKey,
  splitByBytes,
  splitMarkdown
} from "../shared/im.js";
import { personalChannelEnabled, resolvePersonalDisplayName, resolvePersonalPrimaryChannel } from "../shared/personal.js";
import type {
  AccessMode,
  DesktopSettings,
  ImChannelConfig,
  ImChannelKind,
  ImChannelStatus,
  ImStatus,
  PermissionDecision,
  PermissionRequest,
  PromptAttachment,
  RuntimeCommand,
  RuntimeMessage
} from "../shared/protocol.js";
import { IM_MAX_MEDIA_BYTES, ImFeishuApi, type ImApiResult } from "./im-feishu-api.js";
import {
  buildImAnswerCard,
  buildImApprovalCard,
  buildImObserveCard,
  buildImQuestionCard,
  buildImTextCard,
  normalizeFeishuEvent,
  parseImInteractiveCardAction,
  parseImCommand,
  type ImInboundMessage
} from "./im-feishu-channel.js";
import { ImWsClient, type ImWsCardAck, type ImWsHandshakeConfig, type ImWsState, type ImWsStatusDetail } from "./im-feishu-ws.js";
import { createCustomChannelTransport } from "./im-custom-channel.js";
import { toImMarkdown } from "./im-outbound.js";
import { imStorePath, ImStore } from "./im-store.js";

/**
 * IM 通道网关（2026-11-12，飞书长连接 P1）——主进程侧的全部业务逻辑。
 *
 * 职责链：通道连接（im-feishu-ws）→ 事件归一化（im-feishu-channel）→ **本文件**：
 * 去重 → 白名单 → 指令 → 会话绑定（`im.session.ensure`）→ 投递（`im.prompt`）
 * → 回合事件（`im.turn` / `im.delta`）→ 出站卡片 / 审批 → 状态推送。
 *
 * 为什么在主进程：凭据（safeStorage）、设置、生命周期、IPC 都在这里，通道 QPS
 * 很低。**不选独立网关进程**：两个进程同时写同一会话 JSONL 有损坏风险。
 *
 * 全部外部依赖可注入（api / ws / 时钟 / 定时器 / 审批码），单元测试零网络、零
 * Electron；本模块不直接读磁盘设置以外的任何全局状态。
 */

/** 进度更新节流：≥1.5s 一次、最多 20 次（官方只给了「单条消息 5 QPS」，这里是保守上限）。 */
export const IM_PROGRESS_MIN_INTERVAL_MS = 1_500;
export const IM_PROGRESS_MAX_PATCHES = 20;
/** 同一 open_id 的「未授权」提示最多 10 分钟一次（防刷屏）。 */
export const IM_UNAUTHORIZED_NOTICE_INTERVAL_MS = 10 * 60 * 1000;
/** 本会话最多排队几条（与运行时侧上限一致）。 */
export const IM_MAX_QUEUED_MESSAGES = 3;
/** 飞书连发合包防抖窗口（1.5 秒，最长 4.5 秒封顶）：连续多句合并为一条 prompt，避免重复回执与串台。 */
export const IM_DEFAULT_COLLECT_DEBOUNCE_MS = 1_500;
export const IM_MAX_COLLECT_WINDOW_MS = 4_500;
/** 等 `im.session.ready` 的超时（运行时初始化 + 冷开大会话最坏情况）。 */
export const IM_ENSURE_TIMEOUT_MS = 120_000;
/** 单张卡片正文的字节预算：飞书上限 30KB，扣掉 JSON 包装（宽屏/标题/markdown 标签）的余量。 */
export const IM_CARD_TEXT_BYTES = 28 * 1024;
/** 会话标题上限：label（≤60）+ 分隔 + peerId（≤120）可能很长，标题只服务列表可读性，截断即可。 */
export const IM_SESSION_TITLE_MAX = 80;

/**
 * IM 会话标题：`<通道名> · <对方标识>`。
 *
 * - 通道名取配置里的 `label`（自定义通道由用户自己起名，如「内网工单」），缺省回落 kind 的中文名；
 * - 飞书的 openId 是平台长串（`ou_…`，前 8 位足够区分）⇒ 截断；自定义通道的 peerId 由脚本给出、
 *   通常是账号/工号 ⇒ 原样保留（截断会把「zhangsan」切成半截）。
 *
 * 注意：标题只在**新建**会话时生效，通道改名不会重写已有话题（用户可自行改名或发 `/new`）。
 */
export function imSessionTitle(config: ImChannelConfig, openId: string): string {
  const label = config.label?.trim() || (config.kind === "feishu" ? "飞书" : "自定义通道");
  const peer = config.kind === "feishu" ? openId.slice(0, 8) : openId;
  return `${label} · ${peer}`.slice(0, IM_SESSION_TITLE_MAX);
}

/**
 * 入站放行判定（白名单 / 放行所有人）。
 *
 * 安全默认是 deny-first：白名单为空 = 不服务任何消息；非空则必须命中。
 * `allowAny`（只有自定义通道有）是用户显式吞下的例外：鉴权已经在上游脚本里做了，
 * 这里不再按 peerId 限制——但去重 / 指令 / 会话绑定照旧，且**每个 peerId 仍是一条
 * 独立话题**（会话键 `custom:<channelId>:p2p:<peerId>`，绑定落盘长期不变）。
 */
export type ImAllowDecision = "allow" | "empty-allowlist" | "not-listed";

export function decideInboundAllow(config: Pick<ImChannelConfig, "kind" | "allowFrom" | "allowAny">, openId: string): ImAllowDecision {
  if (config.kind === "custom" && config.allowAny === true) return "allow";
  if (config.allowFrom.length === 0) return "empty-allowlist";
  return config.allowFrom.includes(openId) ? "allow" : "not-listed";
}

export interface ImApiLike {
  tenantToken(): Promise<ImApiResult<string>>;
  botInfo(): Promise<ImApiResult<{ name: string; openId?: string }>>;
  sendText(chatId: string, text: string): Promise<ImApiResult<{ messageId: string }>>;
  sendCard(chatId: string, card: unknown): Promise<ImApiResult<{ messageId: string }>>;
  patchCard(messageId: string, card: unknown, sentAt?: number): Promise<ImApiResult<{ messageId: string }>>;
  downloadMessageResource?(messageId: string, fileKey: string, type: "image" | "file", maxBytes?: number): Promise<ImApiResult<{ buffer: Buffer; contentType?: string }>>;
  uploadImage?(buffer: Buffer, fileName?: string): Promise<ImApiResult<{ imageKey: string }>>;
  uploadFile?(buffer: Buffer, fileName: string, fileType?: string): Promise<ImApiResult<{ fileKey: string }>>;
  sendImage?(chatId: string, imageKey: string): Promise<ImApiResult<{ messageId: string }>>;
  sendFile?(chatId: string, fileKey: string): Promise<ImApiResult<{ messageId: string }>>;
  addReaction?(messageId: string, emojiType: string): Promise<ImApiResult<{ reactionId: string }>>;
  deleteReaction?(messageId: string, reactionId: string): Promise<ImApiResult<Record<string, never>>>;
}

export interface ImWsHandlers {
  onEvent: (body: unknown) => void;
  onCardAction: (body: unknown) => Promise<ImWsCardAck | undefined>;
  onStatus: (state: ImWsState, detail?: ImWsStatusDetail) => void;
  onLog: (level: "info" | "warn", message: string) => void;
  /** 每解出一帧回调一次（诊断用：区分「链路通」与「有事件」）。 */
  onInbound: () => void;
}

export interface ImWsLike {
  start(): Promise<void>;
  dispose(): void;
  connected?(): boolean;
  /** 自定义通道实际监听的地址（飞书缺省）；状态里会带上。 */
  endpoint?(): string | undefined;
  /** 系统休眠时优雅断开并暂停重连，防止休眠期间打满失败次数。 */
  suspendForSleep?(): void;
  /** 系统唤醒或手动重连：清零退避计数并立刻建连。 */
  reconnectNow?(reason?: string): void;
}

export interface ImGatewayDeps {
  /** userData 目录（`pidesktop-im.json` 落在这里）。 */
  userDataDir: string;
  /** 可选飞书入站图/文件下载目录（缺省落 `<userDataDir>/im-inbox`；支持动态回调以跟随个人主目录 Home）。 */
  inboxDir?: string | (() => string);
  getSettings: () => DesktopSettings | undefined;
  /** 取通道密钥（credentials.json 解密后的明文；缺省表示未保存）。带 kind 才能区分 `im.feishu.<id>` 与 `im.custom.<id>`。 */
  getSecret: (channel: { id: string; kind: ImChannelKind }) => string | undefined;
  /** main → utility（im.session.ensure / im.prompt / im.abort / permission.resolve）。 */
  sendCommand: (command: RuntimeCommand) => void;
  /** main → 渲染端推送（im.status / im.test-result）。 */
  push: (message: RuntimeMessage) => void;
  log?: (level: "info" | "warn", message: string) => void;
  now?: () => number;
  createApi?: (config: ImChannelConfig, secret: string) => ImApiLike;
  createWs?: (config: ImChannelConfig, secret: string, handlers: ImWsHandlers) => ImWsLike;
  makeApprovalCode?: () => string;
  schedule?: (fn: () => void, ms: number) => number;
  cancel?: (handle: number) => void;
  /** 可选连发合包防抖毫秒数（生产环境为 1500ms；缺省 0 即时投递，保持既有测试确定性）。 */
  collectDebounceMs?: number;
}

interface ImApprovalState {
  code: string;
  requestId: string;
  channelId: string;
  chatId: string;
  openId: string;
  conversationKey: string;
  expiresAt: number;
  decisionRequested: boolean;
  timer?: number;
  messageId?: string;
  sentAt?: number;
}

interface ImPendingPrompt {
  text: string;
  attachments?: PromptAttachment[];
}

interface ImPendingQuestionCard {
  taskId: string;
  runId?: string;
  options: string[];
  channelId: string;
  openId: string;
  messageId?: string;
  sentAt?: number;
}

interface ImPendingProposalCard {
  proposalId: string;
  name: string;
  channelId: string;
  openId: string;
  messageId?: string;
  sentAt?: number;
}

const OUTBOUND_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const OUTBOUND_DOC_EXTS = new Set([".md", ".pdf", ".xlsx", ".csv", ".txt", ".docx", ".pptx", ".json"]);
const MAX_OUTBOUND_ATTACHMENTS_PER_RUN = 3;
const MAX_INLINE_IMAGE_PROMPT_BYTES = 5 * 1024 * 1024;

/** 净化入站附件文件名（严格 basename + 去路径穿越与非法字符），防止目录逃逸。 */
export function sanitizeImInboxFileName(rawName: string | undefined, fallbackExt: string): string {
  const unified = (rawName ?? "").replaceAll("\\", "/").trim();
  const base = basename(unified).replace(/[\x00-\x1f<>:"/\\|?*]+/gu, "_").replace(/^\.+/u, "").trim();
  const safe = base && base !== "." && base !== ".." ? base.slice(0, 80) : `attachment${fallbackExt}`;
  return extname(safe) ? safe : `${safe}${fallbackExt}`;
}

function inferImageMimeAndExt(contentType?: string): { mimeType: string; ext: string } {
  const ct = (contentType ?? "").toLowerCase();
  if (ct.includes("jpeg") || ct.includes("jpg")) return { mimeType: "image/jpeg", ext: ".jpg" };
  if (ct.includes("webp")) return { mimeType: "image/webp", ext: ".webp" };
  if (ct.includes("gif")) return { mimeType: "image/gif", ext: ".gif" };
  return { mimeType: "image/png", ext: ".png" };
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface ImStatusCard {
  messageId: string;
  sentAt: number;
  patches: number;
  lastPatchAt: number;
}

interface ImConversation {
  key: string;
  channelId: string;
  openId: string;
  chatId: string;
  sessionId?: string;
  sessionPath?: string;
  model?: string;
  busy: boolean;
  queued: number;
  /** 等待 `im.session.ready` 期间到达的消息（按顺序补发，支持附带图片）。 */
  pending: ImPendingPrompt[];
  /** 连发合包定时器与起始时间戳（1.5s 防抖，最多 4.5s 强制冲刷）。 */
  collectTimer?: number;
  collectStartedAt?: number;
  /** 入站 Emoji Reaction（收到挂 EYES，完成后换 DONE）。 */
  activeReaction?: { messageId: string; reactionId?: string };
  ensureRequestId?: string;
  ensureTimer?: number;
  statusCard?: ImStatusCard;
  /** 最近一次 delta 的全量文本（回合结束时用它兜底）。 */
  lastDelta?: string;
  approvalCode?: string;
  /** Personal 主通道收到 /new 后标记：下一条消息强制滚动全新主线，不复用旧 mainSessionPath。 */
  pendingFreshMain?: boolean;
  /** P2.3: 飞书群聊话题隔离标志（为 true 时强制 read-only，绝不接入 Owner 个人主线与私人记忆）。 */
  isGroup?: boolean;
}

interface ChannelRuntime {
  config: ImChannelConfig;
  secret: string;
  api: ImApiLike;
  ws: ImWsLike;
  status: ImChannelStatus;
  /** 飞书机器人自身 open_id（供群聊 @ 精确匹配）。 */
  botOpenId?: string;
}

/**
 * 通道诊断（「发了消息没反应」时唯一的判断依据，随 im.status 一起推给面板）：
 * 帧到了没有 → 事件到了没有 → 被什么过滤了 → 出站报了什么错。四层分开记，
 * 才能真正分清「平台没投递」与「我们没处理」。
 */
interface ChannelDiag {
  lastFrameAt?: number;
  lastEventAt?: number;
  lastEventSummary?: string;
  lastIgnored?: string;
  lastError?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ImGateway {
  private readonly channels = new Map<string, ChannelRuntime>();
  private readonly conversations = new Map<string, ImConversation>();
  private readonly approvals = new Map<string, ImApprovalState>();
  private readonly pendingQuestions = new Map<string, ImPendingQuestionCard>();
  private readonly pendingProposals = new Map<string, ImPendingProposalCard>();
  private readonly sessionIndex = new Map<string, string>();
  private readonly unauthorizedNotices = new Map<string, number>();
  private readonly diagnostics = new Map<string, ChannelDiag>();
  private diagEmitTimer: number | undefined;
  private readonly store: ImStore;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => number;
  private readonly cancel: (handle: number) => void;
  private readonly collectDebounceMs: number;
  private disposed = false;

  constructor(private readonly deps: ImGatewayDeps) {
    this.store = new ImStore(
      imStorePath(deps.userDataDir),
      (message) => this.log("warn", message),
      () => this.now()
    );
    this.now = deps.now ?? (() => Date.now());
    this.schedule = deps.schedule ?? ((fn, ms) => {
      const handle = setTimeout(fn, ms);
      (handle as unknown as { unref?: () => void }).unref?.();
      return handle as unknown as number;
    });
    this.cancel = deps.cancel ?? ((handle) => clearTimeout(handle as unknown as number));
    this.collectDebounceMs = Math.max(0, Math.round(deps.collectDebounceMs ?? 0));
  }

  // —— 生命周期 ——

  /** 按当前设置启动/重建全部通道连接（幂等：先回收旧连接）。 */
  start(): void {
    this.disposed = false;
    // 只回收连接与 socket：会话绑定/待发消息/待审批要跨「保存设置触发的重建」存活，
    // 否则用户在手机上正等着答案时去改一下白名单，这一轮的回复就没人送了。
    this.resetChannels();
    this.hydratePersistedApprovals();
    const settings = this.deps.getSettings();
    const im = settings?.im;
    if (!im || !im.enabled) {
      // 总闸关闭：不建连接，但把每个已配置通道标成 disabled，面板据此显示「未启用」。
      for (const channel of im?.channels ?? []) {
        this.channels.set(channel.id, {
          config: channel,
          secret: "",
          api: this.apiFor(channel, ""),
          ws: this.noopWs(),
          status: { channelId: channel.id, state: "disabled", message: "IM 通道总开关未开启", updatedAt: this.now() }
        });
      }
      this.emitStatus();
      return;
    }
    const personalActive = settings?.personal?.enabled === true;
    const personalChannelOn = personalChannelEnabled(settings?.personal);
    const personalMultiChannel = personalActive && settings?.personal?.multiChannelEnabled === true;
    const personalPrimary = resolvePersonalPrimaryChannel(im, settings?.personal);
    for (const channel of im.channels) {
      const secret = this.deps.getSecret({ id: channel.id, kind: channel.kind })?.trim() ?? "";
      const base = { channelId: channel.id, updatedAt: this.now() } as const;
      if (personalActive && !personalChannelOn) {
        // 用户显式关闭了个人总控的对外通道（settings.personal.channelEnabled = false）：
        // 全部通道安全挂起——不建连接、不删配置、不打日志（这是用户的选择，不是异常）；
        // 重新开启或切回工作台时 start() 会按原配置恢复。
        this.channels.set(channel.id, {
          config: channel,
          secret,
          api: this.apiFor(channel, secret),
          ws: this.noopWs(),
          status: { ...base, state: "disabled", personalRole: "suspended", message: "个人总控已关闭对外通道（重新开启或切回工作台后自动恢复）" }
        });
        continue;
      }
      if (personalActive && !personalMultiChannel && personalPrimary && channel.id !== personalPrimary.id) {
        // Personal 模式单一 Bot 收敛（默认行为）：非主通道安全挂起（不建连接、不删配置），切回工作台或开启多 IM 并行即恢复。
        this.channels.set(channel.id, {
          config: channel,
          secret,
          api: this.apiFor(channel, secret),
          ws: this.noopWs(),
          status: { ...base, state: "disabled", personalRole: "suspended", message: "Personal 模式已收敛为单一对外 Bot（切回工作台或开启多通道并行后恢复）" }
        });
        continue;
      }
      const primaryRole = personalActive && personalPrimary?.id === channel.id
        ? { personalRole: "primary" as const }
        : personalActive && personalMultiChannel
          ? { personalRole: "secondary" as const }
          : {};
      if (!channel.enabled) {
        this.channels.set(channel.id, { config: channel, secret, api: this.apiFor(channel, secret), ws: this.noopWs(), status: { ...base, ...primaryRole, state: "disabled", message: "该通道未启用" } });
        continue;
      }
      if (channel.kind === "feishu" && !channel.appId.trim()) {
        this.channels.set(channel.id, { config: channel, secret, api: this.apiFor(channel, secret), ws: this.noopWs(), status: { ...base, ...primaryRole, state: "disabled", message: "未填写 App ID" } });
        continue;
      }
      if (!secret) {
        this.channels.set(channel.id, { config: channel, secret: "", api: this.apiFor(channel, ""), ws: this.noopWs(), status: { ...base, ...primaryRole, state: "disabled", message: channel.kind === "feishu" ? "未保存 App Secret" : "未设置接入 Token" } });
        continue;
      }
      if (channel.allowFrom.length === 0 && channel.kind === "custom" && channel.allowAny === true) {
        this.log("info", `通道「${channel.id}」已放行所有 peerId（鉴权由上游脚本负责，每个 peerId 一条独立话题）`);
        if (channel.host === "0.0.0.0") {
          this.log("warn", `通道「${channel.id}」监听 0.0.0.0 且放行所有人：内网任意机器都能驱动 AI（消耗 token、读写工作区），建议监听地址改回 127.0.0.1`);
        }
      } else if (channel.allowFrom.length === 0 && channel.allowAny !== true) {
        this.log("warn", `通道「${channel.id}」白名单为空：任何消息都不会被服务（请在设置页填写白名单，或对自定义通道勾选「放行所有 peerId」）`);
      }
      const transport = this.createTransport(channel, secret);
      this.channels.set(channel.id, { config: channel, secret, api: transport.api, ws: transport.ws, status: { ...base, ...primaryRole, state: "connecting" } });
      void transport.ws.start().catch((error) => {
        this.setChannelStatus(channel.id, "error", `连接失败：${errorText(error)}`);
      });
    }
    this.emitStatus();
  }

  /** 当前品牌名：Personal 模式读用户自定义总控名（如「黄土豆大管家」），其余场景沿用 `"CA"`。 */
  private brandTitle(): string {
    const settings = this.deps.getSettings();
    if (settings?.personal?.enabled) {
      return resolvePersonalDisplayName(settings.agents ?? [], settings.personal);
    }
    return "CA";
  }

  /** 系统进入休眠：优雅暂停所有活跃长连接，避免睡眠期空耗或残留僵尸连接。 */
  onPowerSuspend(): void {
    if (this.disposed) return;
    for (const channel of this.channels.values()) {
      if (!channel.config.enabled || channel.status.personalRole === "suspended") continue;
      channel.ws.suspendForSleep?.();
    }
  }

  /** 系统从休眠唤醒：立即重置退避并重连所有活跃长连接（可从 error / stopped 态直接自愈）。 */
  onPowerResume(): void {
    if (this.disposed) return;
    for (const channel of this.channels.values()) {
      if (!channel.config.enabled || channel.status.personalRole === "suspended") continue;
      if (channel.ws.reconnectNow) {
        channel.ws.reconnectNow("power-resume");
      } else if (channel.status.state === "error") {
        void channel.ws.start();
      }
    }
  }

  /** 设置保存后重启全部连接（先关旧 socket 再起新的）。 */
  restart(): void {
    this.start();
  }

  dispose(): void {
    this.disposed = true;
    if (this.diagEmitTimer !== undefined) {
      this.cancel(this.diagEmitTimer);
      this.diagEmitTimer = undefined;
    }
    for (const approval of this.approvals.values()) {
      if (approval.timer !== undefined) this.cancel(approval.timer);
    }
    this.approvals.clear();
    for (const conversation of this.conversations.values()) {
      if (conversation.ensureTimer !== undefined) this.cancel(conversation.ensureTimer);
      if (conversation.collectTimer !== undefined) this.cancel(conversation.collectTimer);
    }
    this.disposeChannels();
  }

  /** 当前状态快照（bootstrap 与 im.status 推送同源）。 */
  status(): ImStatus {
    const settings = this.deps.getSettings();
    return {
      enabled: settings?.im?.enabled === true,
      channels: [...this.channels.values()].map((channel) => ({ ...channel.status, ...this.diagnostics.get(channel.config.id) }))
    };
  }

  // —— 通道诊断 ——

  private diag(channelId: string): ChannelDiag {
    const existing = this.diagnostics.get(channelId);
    if (existing) return existing;
    const created: ChannelDiag = {};
    this.diagnostics.set(channelId, created);
    return created;
  }

  /** 诊断变化合并 1s 再推（心跳 pong 每 90s 一帧，但别让每帧都走一次 IPC）。 */
  private scheduleDiagEmit(): void {
    if (this.diagEmitTimer !== undefined) return;
    this.diagEmitTimer = this.schedule(() => {
      this.diagEmitTimer = undefined;
      this.emitStatus();
    }, 1_000);
  }

  private noteFrame(channelId: string): void {
    this.diag(channelId).lastFrameAt = this.now();
    this.scheduleDiagEmit();
  }

  private noteEvent(channelId: string, summary: string): void {
    const diag = this.diag(channelId);
    diag.lastEventAt = this.now();
    diag.lastEventSummary = summary;
    this.scheduleDiagEmit();
  }

  private noteIgnored(channelId: string, reason: string): void {
    const diag = this.diag(channelId);
    diag.lastIgnored = reason;
    diag.lastEventAt = this.now();
    this.scheduleDiagEmit();
  }

  private noteError(channelId: string, message: string): void {
    this.diag(channelId).lastError = message;
    this.scheduleDiagEmit();
  }

  /**
   * 测试连接：取 token + bot info（草稿值优先，缺省回落已保存配置）。
   * 返回给渲染端的结果走 `im.test-result` 推送（与 skill-store 同款 fire-and-forget）。
   */
  async testChannel(input: { requestId: string; channelId: string; appId?: string; appSecret?: string; domain?: string }): Promise<void> {
    const channel = this.deps.getSettings()?.im?.channels.find((candidate) => candidate.id === input.channelId);
    const base = { requestId: input.requestId } as const;
    // 自定义通道的「测试」= 服务在本机跑起来没有（它不需要任何外部平台）。
    if (channel?.kind === "custom") {
      const token = (input.appSecret?.trim() || this.deps.getSecret({ id: channel.id, kind: "custom" }) || "").trim();
      if (!token) {
        this.deps.push({ type: "im.test-result", ...base, ok: false, message: "请先填写并保存接入 Token" });
        return;
      }
      const runtime = this.channels.get(channel.id);
      const endpoint = runtime?.ws.endpoint?.();
      const connected = runtime?.ws.connected?.() === true && Boolean(endpoint);
      this.deps.push({
        type: "im.test-result",
        ...base,
        ok: connected,
        ...(endpoint ? { botName: endpoint } : {}),
        message: connected ? `服务已监听 ${endpoint}` : "Token 已保存，但服务没在运行（通道未启用，或端口被占用启动失败）"
      });
      return;
    }
    const appId = (input.appId ?? channel?.appId ?? "").trim();
    const domain = (input.domain ?? channel?.domain)?.trim() || undefined;
    const secret = (input.appSecret?.trim() || this.deps.getSecret({ id: input.channelId, kind: "feishu" }) || "").trim();
    if (!appId) {
      this.deps.push({ type: "im.test-result", ...base, ok: false, message: "请先填写 App ID" });
      return;
    }
    if (!secret) {
      this.deps.push({ type: "im.test-result", ...base, ok: false, message: "请先填写并保存 App Secret" });
      return;
    }
    const startedAt = this.now();
    try {
      const api = this.deps.createApi?.({ id: input.channelId, kind: "feishu", enabled: true, appId, allowFrom: [], accessMode: "workspace", ...(domain ? { domain } : {}) }, secret)
        ?? new ImFeishuApi({ appId, appSecret: secret, ...(domain ? { domain } : {}) });
      const token = await api.tenantToken();
      if (!token.ok) {
        this.deps.push({ type: "im.test-result", ...base, ok: false, message: token.message });
        return;
      }
      const bot = await api.botInfo();
      if (!bot.ok) {
        this.deps.push({ type: "im.test-result", ...base, ok: false, message: bot.message });
        return;
      }
      this.deps.push({ type: "im.test-result", ...base, ok: true, botName: bot.data.name, message: `已连接机器人「${bot.data.name}」`, latencyMs: this.now() - startedAt });
    } catch (error) {
      this.deps.push({ type: "im.test-result", ...base, ok: false, message: errorText(error) });
    }
  }

  // —— 运行时消息 ——

  /**
   * 消费 utility 的内部 IM 事件。返回 true 表示「这是内部协议，不要转发渲染端」。
   * 权限请求也喂进来（可能需要在飞书出审批卡），但仍要转发渲染端——
   * 桌面与手机双通道，先到先得（broker 幂等）。
   */
  handleRuntimeMessage(message: RuntimeMessage): boolean {
    switch (message.type) {
      case "im.session.ready":
        this.handleSessionReady(message);
        return true;
      case "im.turn":
        void this.handleTurn(message);
        return true;
      case "im.delta":
        this.handleDelta(message);
        return true;
      case "im.proactive":
        void this.handleProactive(message);
        return true;
      case "im.question":
        void this.handleQuestionCard(message);
        return true;
      case "im.proposal":
        void this.handleProposalCard(message);
        return true;
      case "permission":
        this.handlePermission(message.request);
        return false;
      case "permission.dismiss":
        this.handlePermissionDismiss(message.id);
        return false;
      default:
        return false;
    }
  }

  private handleSessionReady(message: Extract<RuntimeMessage, { type: "im.session.ready" }>): void {
    const conversation = this.conversationByRequestId(message.requestId);
    if (!conversation) return;
    if (conversation.ensureTimer !== undefined) {
      this.cancel(conversation.ensureTimer);
      conversation.ensureTimer = undefined;
    }
    conversation.ensureRequestId = undefined;
    if (message.error || !message.sessionId) {
      const reason = message.error ?? "运行时没有返回会话 id";
      this.log("warn", `IM 会话准备失败（${message.sessionKey}）：${reason}`);
      conversation.pending = [];
      conversation.pendingFreshMain = false;
      // 已经发出去的「处理中」回执不能一直转圈：清掉引用，答案会以新卡片/text 送达。
      conversation.statusCard = undefined;
      void this.replyText(conversation, `无法打开会话：${reason}`);
      return;
    }
    conversation.pendingFreshMain = false;
    conversation.sessionId = message.sessionId;
    if (message.sessionPath) conversation.sessionPath = message.sessionPath;
    if (message.model) conversation.model = message.model;
    this.sessionIndex.set(message.sessionId, conversation.key);
    if (conversation.sessionPath) {
      this.store.bind(conversation.key, {
        sessionPath: conversation.sessionPath,
        chatId: conversation.chatId,
        openId: conversation.openId
      });
    }
    const pending = conversation.pending.splice(0, conversation.pending.length);
    for (const entry of pending) this.dispatchPrompt(conversation, entry);
  }

  private async handleTurn(message: Extract<RuntimeMessage, { type: "im.turn" }>): Promise<void> {
    const conversation = this.conversationBySessionId(message.sessionId);
    if (!conversation) return;
    const channel = this.channels.get(conversation.channelId);
    if (!channel) return;
    if (message.phase === "queued") {
      conversation.queued += 1;
      await this.replyText(conversation, `已排队（第 ${conversation.queued} 条），当前回合结束后处理。发送 /stop 可中止当前任务。`);
      return;
    }
    if (message.phase === "start") {
      conversation.busy = true;
      conversation.queued = 0;
      conversation.lastDelta = undefined;
      return;
    }
    if (message.phase !== "end") return;
    conversation.busy = false;
    conversation.queued = 0;
    // 出站前压平 Div 气泡：飞书卡片是受限 markdown，不渲染 HTML（见 im-outbound.ts）。
    const text = toImMarkdown((message.text ?? "").trim() || (conversation.lastDelta ?? "").trim());
    if (message.status === "aborted") {
      await this.finishConversation(conversation, channel, "已停止当前回复。", "neutral");
      return;
    }
    if (message.status === "error" || message.error) {
      const reason = (message.error ?? "").trim() || "未知错误";
      await this.finishConversation(conversation, channel, `执行失败：${reason}`, "error");
      return;
    }
    if (!text) {
      await this.finishConversation(conversation, channel, "（模型没有返回文本内容，请在桌面端查看会话详情）", "neutral");
      return;
    }
    await this.finishConversation(conversation, channel, text, "answer");
  }

  private handleDelta(message: Extract<RuntimeMessage, { type: "im.delta" }>): void {
    const conversation = this.conversationBySessionId(message.sessionId);
    if (!conversation) return;
    const channel = this.channels.get(conversation.channelId);
    const card = conversation.statusCard;
    if (!channel || !card) return;
    conversation.lastDelta = toImMarkdown(message.text);
    if (card.patches >= IM_PROGRESS_MAX_PATCHES) return;
    if (this.now() - card.lastPatchAt < IM_PROGRESS_MIN_INTERVAL_MS) return;
    // 先记账再发请求：并发 delta 不会把节流打穿。
    card.patches += 1;
    card.lastPatchAt = this.now();
    const chunk = answerChunks(conversation.lastDelta)[0] ?? conversation.lastDelta;
    void channel.api.patchCard(card.messageId, buildImAnswerCard(chunk, { title: `${this.brandTitle()} · 处理中`, template: "blue" }), card.sentAt)
      .then((result) => {
        if (!result.ok) this.log("info", `进度卡片更新失败（${result.message}），最终答案会改发新卡片`);
      })
      .catch(() => undefined);
  }

  // —— 权限审批 ——

  /** 权限请求 → 飞书审批卡。处理 IM 会话自身及 Personal 后台派发任务的权限转发。 */
  private handlePermission(request: PermissionRequest): void {
    const sessionId = request.principal.kind === "subagent"
      ? (request.principal.parentSessionId ?? request.principal.sessionId)
      : request.principal.sessionId;
    const dispatch = request.principal.dispatch;
    const conversation = this.conversationBySessionId(sessionId)
      ?? (dispatch?.imSessionKey ? this.conversations.get(dispatch.imSessionKey) : undefined)
      ?? (dispatch?.replySessionId ? this.conversationBySessionId(dispatch.replySessionId) : undefined)
      ?? (dispatch ? this.findPersonalPrimaryConversation() : undefined);
    if (!conversation) return;
    const channel = this.channels.get(conversation.channelId);
    if (!channel) return;
    const code = (this.deps.makeApprovalCode ?? defaultApprovalCode)();
    const timeoutMs = this.approvalTimeoutFor(channel.config);
    const expiresAt = this.now() + timeoutMs;
    const approval: ImApprovalState = {
      code,
      requestId: request.id,
      channelId: conversation.channelId,
      chatId: conversation.chatId,
      openId: conversation.openId,
      conversationKey: conversation.key,
      expiresAt,
      decisionRequested: false
    };
    this.registerApprovalState(approval, conversation, channel);
    this.store.putApproval({
      code: approval.code,
      requestId: approval.requestId,
      channelId: approval.channelId,
      chatId: approval.chatId,
      openId: approval.openId,
      conversationKey: approval.conversationKey,
      expiresAt: approval.expiresAt
    });
    const summaryWithSource = dispatch
      ? `[${dispatch.agentName} @ ${basename(dispatch.workspace) || dispatch.workspace} · ${dispatch.taskName}] ${request.summary}`
      : request.summary;
    const allowAlways = Boolean(dispatch || this.deps.getSettings()?.personal?.enabled);
    const card = buildImApprovalCard({
      code,
      toolName: request.toolName,
      summary: summaryWithSource,
      risk: request.risk,
      timeoutMs,
      title: `${this.brandTitle()} · 需要你确认`,
      ...(allowAlways ? { allowAlways: true } : {})
    });
    void channel.api.sendCard(conversation.chatId, card)
      .then((result) => {
        if (result.ok) {
          approval.messageId = result.data.messageId;
          approval.sentAt = this.now();
          if (this.approvals.has(code)) {
            this.store.putApproval({
              code: approval.code,
              requestId: approval.requestId,
              channelId: approval.channelId,
              chatId: approval.chatId,
              openId: approval.openId,
              conversationKey: approval.conversationKey,
              expiresAt: approval.expiresAt,
              messageId: approval.messageId,
              sentAt: approval.sentAt
            });
          }
          return;
        }
        this.log("warn", `审批卡片发送失败（${result.message}），改发文本审批`);
        return channel.api.sendText(conversation.chatId, `需要确认：${request.toolName} — ${summaryWithSource}\n发送 ${`/allow ${code}`} 允许一次，或 /deny ${code} 拒绝。`);
      })
      .catch((error) => {
        this.log("warn", `审批卡片发送异常：${errorText(error)}`);
      });
  }

  /** 启动时恢复持久化表中尚未超时的审批状态（重启后仍能安全校验归属与超时收尾）。 */
  private hydratePersistedApprovals(): void {
    const persisted = this.store.listApprovals();
    for (const item of persisted) {
      if (this.approvals.has(item.code)) continue;
      let conversation = this.conversations.get(item.conversationKey);
      if (!conversation) {
        const binding = this.store.binding(item.conversationKey);
        conversation = {
          key: item.conversationKey,
          channelId: item.channelId,
          openId: item.openId,
          chatId: item.chatId,
          ...(binding ? { sessionPath: binding.sessionPath } : {}),
          busy: false,
          queued: 0,
          pending: []
        };
        this.conversations.set(item.conversationKey, conversation);
      }
      const approval: ImApprovalState = {
        ...item,
        decisionRequested: false
      };
      this.registerApprovalState(approval, conversation);
    }
  }

  private registerApprovalState(approval: ImApprovalState, conversation: ImConversation, channel?: ChannelRuntime): void {
    this.approvals.set(approval.code, approval);
    conversation.approvalCode = approval.code;
    const remainingMs = Math.max(1, approval.expiresAt - this.now());
    approval.timer = this.schedule(() => {
      const current = this.approvals.get(approval.code);
      if (!current || current.decisionRequested) return;
      this.approvals.delete(approval.code);
      this.store.deleteApproval(approval.code);
      if (conversation.approvalCode === approval.code) conversation.approvalCode = undefined;
      void this.replyText(conversation, `审批超时，已自动拒绝（${approval.code}）。下次请及时处理，或在桌面端操作。`);
      const activeChannel = channel ?? this.channels.get(approval.channelId);
      if (activeChannel && current.messageId) void this.patchApprovalCard(activeChannel, current, "⌛ 审批超时，已自动拒绝");
    }, remainingMs);
  }

  /** 后台 `human_question` 候选项交互拍板卡。 */
  private async handleQuestionCard(message: Extract<RuntimeMessage, { type: "im.question" }>): Promise<void> {
    if (this.disposed || message.options.length === 0) return;
    const conversation = (message.sessionKey ? this.conversations.get(message.sessionKey) : undefined)
      ?? (message.sessionId ? this.conversationBySessionId(message.sessionId) : undefined)
      ?? this.findPersonalPrimaryConversation();
    if (!conversation) return;
    const channel = this.channels.get(conversation.channelId);
    if (!channel || !channel.config.enabled) return;
    const wsName = basename(message.workspace) || message.workspace;
    const card = buildImQuestionCard({
      taskId: message.taskId,
      ...(message.runId ? { runId: message.runId } : {}),
      taskName: message.taskName,
      agentName: message.agentName,
      workspaceName: wsName,
      question: message.question,
      options: message.options,
      title: `${this.brandTitle()} · 请你拍板`
    });
    const entry: ImPendingQuestionCard = {
      taskId: message.taskId,
      ...(message.runId ? { runId: message.runId } : {}),
      options: message.options.slice(0, 4),
      channelId: conversation.channelId,
      openId: conversation.openId
    };
    this.pendingQuestions.set(message.taskId, entry);
    if (this.pendingQuestions.size > 50) {
      const oldest = this.pendingQuestions.keys().next().value;
      if (oldest) this.pendingQuestions.delete(oldest);
    }
    const result = await channel.api.sendCard(conversation.chatId, card).catch(() => ({ ok: false as const, message: "发送异常" }));
    if (result.ok) {
      entry.messageId = result.data.messageId;
      entry.sentAt = this.now();
    }
  }

  /** 观察模式 `observe` 拟派单建议交互卡。 */
  private async handleProposalCard(message: Extract<RuntimeMessage, { type: "im.proposal" }>): Promise<void> {
    if (this.disposed) return;
    const conversation = this.findPersonalPrimaryConversation();
    if (!conversation) return;
    const channel = this.channels.get(conversation.channelId);
    if (!channel || !channel.config.enabled) return;
    const proposal = message.proposal;
    const wsName = basename(proposal.workspace) || proposal.workspace;
    const card = buildImObserveCard({
      proposalId: proposal.id,
      name: proposal.name,
      agentName: proposal.agentName ?? proposal.agentId,
      workspaceName: wsName,
      reason: proposal.reason,
      title: `${this.brandTitle()} · 派单建议`
    });
    const entry: ImPendingProposalCard = {
      proposalId: proposal.id,
      name: proposal.name,
      channelId: conversation.channelId,
      openId: conversation.openId
    };
    this.pendingProposals.set(proposal.id, entry);
    if (this.pendingProposals.size > 50) {
      const oldest = this.pendingProposals.keys().next().value;
      if (oldest) this.pendingProposals.delete(oldest);
    }
    const result = await channel.api.sendCard(conversation.chatId, card).catch(() => ({ ok: false as const, message: "发送异常" }));
    if (result.ok) {
      entry.messageId = result.data.messageId;
      entry.sentAt = this.now();
    }
  }

  /** 将可读产物文件/图片直传飞书聊天窗（白名单后缀、单文件 ≤20MB、单次最多 3 个）。 */
  private async sendProactiveAttachments(
    channel: ChannelRuntime,
    conversation: ImConversation,
    attachments?: ReadonlyArray<{ path: string; name?: string }>
  ): Promise<void> {
    if (!attachments || attachments.length === 0) return;
    let sentCount = 0;
    for (const item of attachments) {
      if (sentCount >= MAX_OUTBOUND_ATTACHMENTS_PER_RUN) break;
      const targetPath = item.path?.trim();
      if (!targetPath) continue;
      let stat;
      try {
        stat = statSync(targetPath);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size <= 0 || stat.size > IM_MAX_MEDIA_BYTES) continue;
      const fileName = item.name?.trim() || basename(targetPath);
      const ext = extname(fileName).toLowerCase();
      if (OUTBOUND_IMAGE_EXTS.has(ext) && channel.api.uploadImage && channel.api.sendImage) {
        try {
          const buffer = readFileSync(targetPath);
          const up = await channel.api.uploadImage(buffer, fileName);
          if (up.ok) {
            const sent = await channel.api.sendImage(conversation.chatId, up.data.imageKey);
            if (sent.ok) sentCount += 1;
          }
        } catch {
          /* 单个附件失败不中断后续附件 */
        }
      } else if (OUTBOUND_DOC_EXTS.has(ext) && channel.api.uploadFile && channel.api.sendFile) {
        try {
          const buffer = readFileSync(targetPath);
          const up = await channel.api.uploadFile(buffer, fileName);
          if (up.ok) {
            const sent = await channel.api.sendFile(conversation.chatId, up.data.fileKey);
            if (sent.ok) sentCount += 1;
          }
        } catch {
          /* 单个附件失败不中断后续附件 */
        }
      }
    }
  }

  /** Personal 后台任务结算后的主动推送（不依赖当前是否正在等待回复；带瞬时失败退避重试，防飞书限流丢通知）。 */
  private async handleProactive(
    message: Extract<RuntimeMessage, { type: "im.proactive" }>,
    attempt = 1
  ): Promise<void> {
    if (this.disposed) return;
    const conversation = (message.sessionKey ? this.conversations.get(message.sessionKey) : undefined)
      ?? (message.sessionId ? this.conversationBySessionId(message.sessionId) : undefined)
      ?? this.findPersonalPrimaryConversation();
    if (!conversation) return;
    const channel = this.channels.get(conversation.channelId);
    if (!channel || !channel.config.enabled) return;
    const text = toImMarkdown(message.text.trim());
    if (!text) return;
    const template = message.tone === "error" ? "red" : message.tone === "neutral" ? "grey" : "green";
    const card = buildImAnswerCard(answerChunks(text)[0] ?? text, { title: message.title || `${this.brandTitle()} · 任务回报`, template });
    const sent = await this.sendCardSafe(channel, conversation, card);
    if (sent) {
      await this.sendProactiveAttachments(channel, conversation, message.attachments);
      return;
    }
    const fallbackText = `${message.title ? `【${message.title}】\n` : ""}${text}`;
    const textResult = await channel.api.sendText(conversation.chatId, fallbackText).catch(() => ({ ok: false as const, message: "发送异常" }));
    if (textResult.ok) {
      await this.sendProactiveAttachments(channel, conversation, message.attachments);
      return;
    }
    if (attempt < 3 && !this.disposed) {
      const delayMs = 5_000 * 3 ** (attempt - 1);
      this.log("warn", `Personal 主动推送失败（第 ${attempt} 次），${Math.round(delayMs / 1000)}s 后重试：${textResult.message}`);
      const handle = this.schedule(() => {
        if (!this.disposed) void this.handleProactive(message, attempt + 1);
      }, delayMs);
      void handle;
    } else {
      this.log("warn", `Personal 主动推送多次失败已放弃：${textResult.message}`);
    }
  }

  /** 解析 Personal 模式唯一主通道上最近活跃的对话（内存优先，冷启回退持久化绑定表）。 */
  private findPersonalPrimaryConversation(): ImConversation | undefined {
    const settings = this.deps.getSettings();
    const primary = resolvePersonalPrimaryChannel(settings?.im, settings?.personal);
    if (!primary) return undefined;
    for (const candidate of this.conversations.values()) {
      if (candidate.channelId === primary.id) return candidate;
    }
    const prefix = `${primary.kind}:${primary.id}:p2p:`;
    const persisted = Object.entries(this.store.snapshot().bindings)
      .filter(([key]) => key.startsWith(prefix))
      .sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt)[0];
    if (!persisted) return undefined;
    const [key, binding] = persisted;
    const hydrated: ImConversation = {
      key,
      channelId: primary.id,
      openId: binding.openId,
      chatId: binding.chatId,
      sessionPath: binding.sessionPath,
      busy: false,
      queued: 0,
      pending: []
    };
    this.conversations.set(key, hydrated);
    return hydrated;
  }

  /** 桌面端先处理了：清掉飞书侧的待审（卡片保留原文，不再响应点击）。 */
  private handlePermissionDismiss(requestId: string): void {
    for (const [code, approval] of this.approvals) {
      if (approval.requestId !== requestId) continue;
      this.approvals.delete(code);
      this.store.deleteApproval(code);
      if (approval.timer !== undefined) this.cancel(approval.timer);
      const conversation = this.conversations.get(approval.conversationKey);
      if (conversation?.approvalCode === code) conversation.approvalCode = undefined;
      const channel = this.channels.get(conversation?.channelId ?? "");
      if (channel && approval.messageId) {
        const decision = "已在桌面端处理";
        void this.patchApprovalCard(channel, approval, `✅ ${decision}`);
      }
      return;
    }
  }

  private resolveApproval(
    code: string,
    decision: PermissionDecision,
    actor?: { openId?: string; conversationKey?: string }
  ): "ok" | "not-found" | "forbidden" {
    const approval = this.approvals.get(code);
    if (!approval) return "not-found";
    // 安全归属校验：仅允许发起审批的同一授权用户与同一会话批复，防跨用户/跨会话误批。
    if (actor?.openId && actor.openId !== approval.openId) return "forbidden";
    if (actor?.conversationKey && actor.conversationKey !== approval.conversationKey) return "forbidden";
    this.approvals.delete(code);
    this.store.deleteApproval(code);
    approval.decisionRequested = true;
    if (approval.timer !== undefined) this.cancel(approval.timer);
    const conversation = this.conversations.get(approval.conversationKey);
    if (conversation?.approvalCode === code) conversation.approvalCode = undefined;
    this.sendCommand({ type: "permission.resolve", id: approval.requestId, decision }, conversation);
    const channel = conversation ? this.channels.get(conversation.channelId) : undefined;
    if (channel && approval.messageId) {
      const label = decision === "deny" || decision === "deny-always"
        ? (decision === "deny-always" ? "🚫 已永久禁止此应用" : "❌ 已拒绝")
        : decision === "allow-always"
          ? "✅ 已在本工作区始终允许同类操作"
          : decision === "allow-session"
            ? "✅ 本会话已信任"
            : "✅ 已允许一次";
      void this.patchApprovalCard(channel, approval, label);
    }
    return "ok";
  }

  private async patchApprovalCard(channel: ChannelRuntime, approval: ImApprovalState, text: string): Promise<void> {
    if (!approval.messageId) return;
    try {
      await channel.api.patchCard(
        approval.messageId,
        buildImAnswerCard(text, { title: `${this.brandTitle()} · 审批结果`, template: "green" }),
        approval.sentAt
      );
    } catch {
      /* 卡片更新失败不影响审批结论本身 */
    }
  }

  // —— 入站 ——

  private async handleInbound(channelId: string, message: ImInboundMessage): Promise<void> {
    const channel = this.channels.get(channelId);
    // 通道被停用/删除后，旧 socket 的残留事件不能继续执行指令。
    if (!channel || this.disposed || !channel.config.enabled) return;
    const channelKey = `${channel.config.kind}:${channelId}`;
    if (this.store.hasSeen(channelKey, message.messageId)) return;
    this.store.markSeen(channelKey, message.messageId);

    const isGroup = message.chatType === "group";
    if (isGroup) {
      // P2.3 飞书群聊纵深防线（拒绝优先、静默丢弃、绝不向未授权公群刷屏）：
      if (channel.config.kind !== "feishu" || channel.config.groupEnabled !== true) {
        this.noteIgnored(channelId, "飞书群聊开关未启用，已静默忽略");
        return;
      }
      const allowGroups = channel.config.allowGroups ?? [];
      if (allowGroups.length === 0 || !allowGroups.includes(message.chatId)) {
        this.noteIgnored(channelId, `群聊 ${message.chatId} 不在授权群白名单内，已静默忽略`);
        this.log("warn", `拒绝未授权飞书群聊 chatId=${message.chatId}（通道 ${channelId}）`);
        return;
      }
      if (message.mentionedBot !== true) {
        this.noteIgnored(channelId, "群聊消息未 @ 机器人，已静默忽略");
        return;
      }
    } else {
      const decision = decideInboundAllow(channel.config, message.openId);
      if (decision !== "allow") {
        const idLabel = channel.config.kind === "feishu" ? "open_id" : "peerId";
        const prefix = decision === "empty-allowlist"
          ? `未配置授权名单，机器人不会执行任何指令。请把下面这行 ${idLabel} 填进设置 → 消息通道的白名单：`
          : `你不在授权名单里，机器人不会执行任何指令。请把下面这行 ${idLabel} 交给管理员加入白名单：`;
        await this.notifyUnauthorized(channel, message, prefix);
        this.log("warn", decision === "empty-allowlist"
          ? `收到消息但白名单为空（${idLabel}=${message.openId}）`
          : `拒绝未授权 ${idLabel}=${message.openId}（通道 ${channelId}）`);
        return;
      }
    }

    const conversation = this.conversationFor(channel.config, message);
    this.store.touch(conversation.key);

    // P1.5: 飞书私聊图片 / 文件安全下载至 <inboxDir>/<YYYY-MM-DD>/<safeName>
    let promptText = message.text;
    let promptAttachments: PromptAttachment[] | undefined;
    if (message.attachment) {
      const downloaded = await this.downloadInboundAttachment(channel, message);
      if (!downloaded.ok) {
        await this.replyText(conversation, `接收飞书${message.attachment.kind === "image" ? "图片" : "文件"}失败：${downloaded.message}`);
        return;
      }
      promptText = downloaded.promptText;
      promptAttachments = downloaded.attachments;
    }

    const command = message.attachment ? ({ kind: "text", text: promptText } as const) : parseImCommand(promptText);
    switch (command.kind) {
      case "allow":
      case "deny": {
        const decision: PermissionDecision = command.kind === "allow" ? "allow-once" : "deny";
        const outcome = this.resolveApproval(command.code, decision, {
          openId: message.openId,
          conversationKey: conversation.key
        });
        if (outcome === "forbidden") {
          await this.replyText(conversation, `无权批复审批码 ${command.code}（该审批不属于当前会话/账号）。`);
        } else if (outcome === "not-found") {
          await this.replyText(conversation, `没有待处理的审批码 ${command.code}（可能已处理或已超时）。`);
        }
        return;
      }
      case "stop": {
        if (conversation.collectTimer !== undefined) {
          this.cancel(conversation.collectTimer);
          conversation.collectTimer = undefined;
          conversation.collectStartedAt = undefined;
          conversation.pending = [];
        }
        if (!conversation.sessionId) {
          await this.replyText(conversation, "当前还没有进行中的会话。");
          return;
        }
        this.sendCommand({ type: "im.abort", sessionId: conversation.sessionId }, conversation);
        await this.replyText(conversation, "已请求停止当前生成。");
        return;
      }
      case "steer": {
        if (conversation.busy && conversation.sessionId) {
          this.sendCommand({ type: "im.steer", sessionId: conversation.sessionId, text: command.text }, conversation);
          await this.replyText(conversation, "已热插话并注入当前正在运行的回复。");
          return;
        }
        break;
      }
      case "new": {
        const currentSettings = this.deps.getSettings();
        const isPersonalPrimary = !conversation.isGroup
          && currentSettings?.personal?.enabled === true
          && resolvePersonalPrimaryChannel(currentSettings.im, currentSettings.personal)?.id === channel.config.id;
        this.resetConversation(conversation);
        if (isPersonalPrimary) {
          conversation.pendingFreshMain = true;
          await this.replyText(conversation, `已开启新主线话题。下一条消息会创建全新的 ${this.brandTitle()} 主线，桌面端与手机将同步切换。`);
        } else {
          await this.replyText(conversation, `已开启新话题。下一条消息会建一个新的 ${this.brandTitle()} 会话。`);
        }
        return;
      }
      case "status": {
        await this.replyText(conversation, this.describeStatus(conversation));
        return;
      }
      case "help": {
        await this.replyText(conversation, [
          "可用指令：",
          "/new 开启新话题（解绑当前会话）",
          "/steer <内容> 运行中热插话（不打断当前回复）",
          "/stop 停止当前生成",
          "/status 查看会话状态",
          "/allow <code> · /deny <code> 批复工具调用",
          "其余消息都会作为任务发给当前会话。"
        ].join("\n"));
        return;
      }
      case "text":
        break;
    }

    const effectiveText = command.text;
    if (!effectiveText.trim()) {
      await this.replyText(conversation, "（空消息已忽略）");
      return;
    }
    // 忙时排队：网关先做一次粗粒度封顶，运行时侧还有一道 3 条的硬上限。
    if (conversation.busy && conversation.queued >= IM_MAX_QUEUED_MESSAGES) {
      await this.replyText(conversation, `上一条还在处理（已排队 ${conversation.queued} 条），请稍后再发，或发送 /stop 中止。`);
      return;
    }
    // 飞书入站挂 EYES Reaction（尽力而为，不阻塞对话流）
    void this.markInboundReaction(channel, conversation, message.messageId);

    // 飞书连发合包：防抖窗口内若已有未冲刷条目，直接合并文本与附件后重置定时器（上限 4.5s）
    if (
      this.collectDebounceMs > 0
      && !conversation.busy
      && !conversation.ensureRequestId
      && conversation.collectTimer !== undefined
      && conversation.pending.length > 0
    ) {
      const target = conversation.pending[conversation.pending.length - 1]!;
      target.text = `${target.text}\n${effectiveText}`;
      if (promptAttachments?.length) {
        target.attachments = [...(target.attachments ?? []), ...promptAttachments];
      }
      this.cancel(conversation.collectTimer);
      conversation.collectTimer = undefined;
      if (this.now() - (conversation.collectStartedAt ?? this.now()) >= IM_MAX_COLLECT_WINDOW_MS) {
        await this.flushCollectedInbound(conversation, channel);
      } else {
        conversation.collectTimer = this.schedule(() => {
          conversation.collectTimer = undefined;
          void this.flushCollectedInbound(conversation, channel);
        }, this.collectDebounceMs);
      }
      return;
    }

    // 投递必须等 `im.session.ready`：先入待发队列，再确保会话存在（已在飞就复用
    // 那一次，ready 到了统一按顺序补发）。
    // 待发队列也封顶：ensure 窗口（默认 120s）里 `busy` 还是 false，不封顶的话
    // 上游重发能把几十条一起塞进来，ready 那一刻集中爆破成几十个回合。
    if (conversation.pending.length >= IM_MAX_QUEUED_MESSAGES) {
      await this.replyText(
        conversation,
        `还排着 ${conversation.pending.length} 条在等会话就绪，这一条未受理。请稍后重发，或发送 /stop 中止。`
      );
      return;
    }
    conversation.pending.push({ text: effectiveText, ...(promptAttachments?.length ? { attachments: promptAttachments } : {}) });
    if (this.collectDebounceMs > 0 && !conversation.busy && !conversation.ensureRequestId) {
      conversation.collectStartedAt = this.now();
      conversation.collectTimer = this.schedule(() => {
        conversation.collectTimer = undefined;
        void this.flushCollectedInbound(conversation, channel);
      }, this.collectDebounceMs);
      return;
    }
    await this.flushCollectedInbound(conversation, channel);
  }

  /** 冲刷已收集的入站消息：发送单条「处理中」回执并触发 ensureSession。 */
  private async flushCollectedInbound(conversation: ImConversation, channel: ChannelRuntime): Promise<void> {
    if (this.disposed) return;
    conversation.collectStartedAt = undefined;
    if (conversation.pending.length === 0) return;
    if (channel.config.ack !== false && !conversation.statusCard) {
      const sent = await channel.api.sendCard(conversation.chatId, buildImAnswerCard("已收到，正在处理…", { title: `${this.brandTitle()} · 处理中`, template: "blue" }));
      if (sent.ok) {
        conversation.statusCard = { messageId: sent.data.messageId, sentAt: this.now(), patches: 0, lastPatchAt: this.now() };
      } else {
        this.log("warn", `回执卡片发送失败（${sent.message}），继续处理`);
      }
    }
    if (conversation.ensureRequestId) return;
    await this.ensureSession(conversation, channel.config);
  }

  /** 尽力为飞书入站消息挂 EYES 表情，提示「已收到并开始处理」。 */
  private async markInboundReaction(channel: ChannelRuntime, conversation: ImConversation, messageId: string): Promise<void> {
    if (!channel.api.addReaction || !messageId) return;
    try {
      const result = await channel.api.addReaction(messageId, "EYES");
      if (result.ok) {
        conversation.activeReaction = { messageId, ...(result.data.reactionId ? { reactionId: result.data.reactionId } : {}) };
      }
    } catch {
      /* Reaction 属轻量视觉提示，失败绝不阻断消息主链路 */
    }
  }

  /** 回合结束时清理 EYES 并在成功交付时挂 DONE 表情。 */
  private completeInboundReaction(channel: ChannelRuntime, conversation: ImConversation, succeeded: boolean): void {
    const reaction = conversation.activeReaction;
    conversation.activeReaction = undefined;
    if (!reaction) return;
    void (async () => {
      try {
        if (reaction.reactionId && channel.api.deleteReaction) {
          await channel.api.deleteReaction(reaction.messageId, reaction.reactionId);
        }
        if (succeeded && channel.api.addReaction) {
          await channel.api.addReaction(reaction.messageId, "DONE");
        }
      } catch {
        /* 忽略 Reaction 收尾失败 */
      }
    })();
  }

  /** 安全下载飞书私聊图片或文件到 `<inboxDir>/<YYYY-MM-DD>/<ts>-<safeName>`（带 20MB 熔断与路径穿越防御）。 */
  private async downloadInboundAttachment(
    channel: ChannelRuntime,
    message: ImInboundMessage
  ): Promise<{ ok: true; promptText: string; attachments?: PromptAttachment[] } | { ok: false; message: string }> {
    const att = message.attachment!;
    if (!channel.api.downloadMessageResource) {
      return { ok: false, message: "当前通道未启用资源下载接口" };
    }
    const res = await channel.api.downloadMessageResource(message.messageId, att.key, att.kind, IM_MAX_MEDIA_BYTES);
    if (!res.ok) return { ok: false, message: res.message };
    const { buffer, contentType } = res.data;
    const imgMeta = att.kind === "image" ? inferImageMimeAndExt(contentType) : undefined;
    const safeName = sanitizeImInboxFileName(att.fileName, imgMeta?.ext ?? ".bin");
    const dateFolder = new Date(this.now()).toISOString().slice(0, 10);
    const configuredInbox = typeof this.deps.inboxDir === "function" ? this.deps.inboxDir() : this.deps.inboxDir;
    const inboxRoot = resolve(configuredInbox?.trim() || join(this.deps.userDataDir, "im-inbox"));
    const targetDir = join(inboxRoot, dateFolder);
    const finalName = `${this.now()}-${safeName}`;
    const savedPath = resolve(targetDir, finalName);
    if (!savedPath.toLowerCase().startsWith(inboxRoot.toLowerCase())) {
      return { ok: false, message: "非法附件路径已拦截" };
    }
    try {
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(savedPath, buffer);
    } catch (error) {
      return { ok: false, message: `保存本地失败：${errorText(error)}` };
    }
    if (att.kind === "image") {
      const mimeType = imgMeta?.mimeType ?? "image/png";
      const inlineAttachments: PromptAttachment[] | undefined = buffer.byteLength <= MAX_INLINE_IMAGE_PROMPT_BYTES
        ? [{ kind: "image", name: safeName, mimeType, size: buffer.byteLength, data: buffer.toString("base64") }]
        : undefined;
      return {
        ok: true,
        promptText: `用户通过飞书发来一张图片（${safeName}，${formatByteSize(buffer.byteLength)}，已保存至 ${savedPath}）。请结合图片内容理解并回复。`,
        ...(inlineAttachments ? { attachments: inlineAttachments } : {})
      };
    }
    return {
      ok: true,
      promptText: `[飞书文件附件已接收]\n文件名：${safeName}\n本地路径：${savedPath}\n大小：${formatByteSize(buffer.byteLength)}\n\n请确认已收到该文件，并根据内容摘要或等待用户指示进一步处理。`
    };
  }

  /** 确保会话存在（每轮都问一次：运行时可能已经把空闲会话回收了）。 */
  private async ensureSession(conversation: ImConversation, config: ImChannelConfig): Promise<void> {
    const requestId = `im-ensure-${++this.ensureSequence}`;
    conversation.ensureRequestId = requestId;
    this.ensureRequests.set(requestId, conversation.key);
    conversation.ensureTimer = this.schedule(() => {
      const pending = this.conversations.get(conversation.key);
      if (!pending || pending.ensureRequestId !== requestId) return;
      pending.ensureRequestId = undefined;
      pending.ensureTimer = undefined;
      this.ensureRequests.delete(requestId);
      pending.sessionId = undefined;
      // 超时必须清待发队列：留着的话下一条消息 ready 时会把这条旧命令一起补发
      // （用户看到的是「我没发过的命令又跑了一遍」）。ready 的错误分支同理。
      pending.pending = [];
      void this.replyText(pending, "运行时没有响应（会话可能正在初始化），请稍后重发。");
    }, IM_ENSURE_TIMEOUT_MS);
    const settings = this.deps.getSettings();
    // P2.3 安全红线：群聊会话绝对独立，绝不绑定 Owner 个人主线，且强制硬降权为 read-only！
    const isPersonalPrimary = !conversation.isGroup
      && settings?.personal?.enabled === true
      && resolvePersonalPrimaryChannel(settings.im, settings.personal)?.id === config.id;
    const freshMain = isPersonalPrimary && conversation.pendingFreshMain === true;
    const sessionPath = freshMain
      ? undefined
      : isPersonalPrimary && settings?.personal?.mainSessionPath
        ? settings.personal.mainSessionPath
        : conversation.sessionPath;
    const effectiveAccessMode: AccessMode = conversation.isGroup ? "read-only" : config.accessMode;
    const title = conversation.isGroup
      ? `${config.label?.trim() || "飞书"} · 群聊 ${conversation.chatId.slice(0, 8)}`.slice(0, IM_SESSION_TITLE_MAX)
      : imSessionTitle(config, conversation.openId);
    this.sendCommand({
      type: "im.session.ensure",
      requestId,
      sessionKey: conversation.key,
      title,
      ...(sessionPath ? { sessionPath } : {}),
      ...(config.workspace ? { workspace: config.workspace } : {}),
      ...(config.agentId ? { agentId: config.agentId } : {}),
      accessMode: effectiveAccessMode,
      ...(config.approvalTimeoutMs !== undefined ? { approvalTimeoutMs: config.approvalTimeoutMs } : {}),
      ...(isPersonalPrimary ? { personalPrimary: true } : {}),
      ...(freshMain ? { freshMain: true } : {})
    }, conversation);
    // 真正投递在 im.session.ready 里做（确保 sessionId 新鲜）。
  }

  private dispatchPrompt(conversation: ImConversation, entry: ImPendingPrompt): void {
    if (!conversation.sessionId) return;
    this.sendCommand(
      {
        type: "im.prompt",
        sessionId: conversation.sessionId,
        text: entry.text,
        ...(entry.attachments?.length ? { attachments: entry.attachments } : {})
      },
      conversation
    );
  }

  // —— 卡片回调 ——

  private async handleCardAction(channelId: string, body: unknown): Promise<ImWsCardAck | undefined> {
    const action = parseImInteractiveCardAction(body);
    if (!action) return undefined;
    const channel = this.channels.get(channelId);
    if (action.openId && channel && decideInboundAllow(channel.config, action.openId) !== "allow") {
      return { toast: { type: "error", content: "你不在授权名单里" } };
    }
    if (action.kind === "perm") {
      const outcome = this.resolveApproval(action.code, action.decision, {
        ...(action.openId ? { openId: action.openId } : {})
      });
      if (outcome === "forbidden") {
        return { toast: { type: "error", content: "该审批不属于你的账号，无法操作" } };
      }
      if (outcome === "not-found") {
        return { toast: { type: "info", content: "这个审批已处理或已超时" } };
      }
      const denied = action.decision === "deny" || action.decision === "deny-always";
      return {
        toast: {
          type: denied ? "info" : "success",
          content: denied
            ? "已拒绝"
            : action.decision === "allow-always"
              ? "已放行并记住本工作区同类规则"
              : "已放行"
        }
      };
    }
    if (action.kind === "question") {
      const pending = this.pendingQuestions.get(action.taskId);
      if (!pending) {
        return { toast: { type: "info", content: "该拍板项已处理或已过期" } };
      }
      if (action.openId && action.openId !== pending.openId) {
        return { toast: { type: "error", content: "该拍板项不属于你的账号" } };
      }
      const chosen = pending.options[action.optionIndex];
      if (!chosen) {
        return { toast: { type: "error", content: "无效选项" } };
      }
      this.pendingQuestions.delete(action.taskId);
      this.deps.sendCommand({
        type: "personal.question.answer",
        taskId: action.taskId,
        ...(action.runId || pending.runId ? { runId: action.runId ?? pending.runId } : {}),
        answer: chosen
      });
      if (channel && pending.messageId) {
        void channel.api.patchCard(
          pending.messageId,
          buildImAnswerCard(`✅ 已拍板：**${chosen}**`, { title: `${this.brandTitle()} · 拍板结果`, template: "green" }),
          pending.sentAt
        ).catch(() => undefined);
      }
      return { toast: { type: "success", content: `已拍板：${chosen}` } };
    }
    // kind === "observe"
    const pendingProposal = this.pendingProposals.get(action.proposalId);
    if (!pendingProposal) {
      return { toast: { type: "info", content: "该建议已处理或已过期" } };
    }
    if (action.openId && action.openId !== pendingProposal.openId) {
      return { toast: { type: "error", content: "该建议不属于你的账号" } };
    }
    this.pendingProposals.delete(action.proposalId);
    this.deps.sendCommand({
      type: "personal.proposal.resolve",
      id: action.proposalId,
      action: action.action
    });
    if (channel && pendingProposal.messageId) {
      const label = action.action === "approve" ? `✅ 已批准执行「${pendingProposal.name}」` : `已忽略「${pendingProposal.name}」`;
      void channel.api.patchCard(
        pendingProposal.messageId,
        buildImAnswerCard(label, { title: `${this.brandTitle()} · 建议处理`, template: action.action === "approve" ? "green" : "grey" }),
        pendingProposal.sentAt
      ).catch(() => undefined);
    }
    return { toast: { type: action.action === "approve" ? "success" : "info", content: action.action === "approve" ? "已批准执行" : "已忽略" } };
  }

  // —— 出站 ——

  private async finishConversation(conversation: ImConversation, channel: ChannelRuntime, text: string, kind: "answer" | "error" | "neutral"): Promise<void> {
    const card = conversation.statusCard;
    conversation.statusCard = undefined;
    conversation.lastDelta = undefined;
    this.completeInboundReaction(channel, conversation, kind === "answer");
    if (kind === "error") {
      // 失败优先发文本（卡片更新失败也不能让用户看不到原因）：先把状态卡改成
      // 同内容（避免一直显示「处理中」），再补一条纯文本，保证一定送达。
      if (card) await this.tryPatch(channel, card, text, `${this.brandTitle()} · 执行失败`, "red");
      await this.replyText(conversation, text);
      return;
    }
    const chunks = answerChunks(text);
    const first = chunks[0] ?? text;
    const title = this.brandTitle();
    let delivered = false;
    if (card) {
      const result = await this.tryPatch(channel, card, first, title, kind === "neutral" ? "grey" : "blue");
      delivered = result;
    }
    if (!delivered) {
      const sent = await this.sendCardSafe(channel, conversation, buildImAnswerCard(first, { title, ...(kind === "neutral" ? { template: "grey" } : {}) }));
      if (!sent) {
        // 卡片彻底发不出去：退到纯文本（截断到单条消息可读长度）。
        await this.replyText(conversation, first.slice(0, 8_000));
      }
    }
    for (let index = 1; index < chunks.length; index += 1) {
      const sent = await this.sendCardSafe(channel, conversation, buildImAnswerCard(chunks[index]!, { title: `${title}（${index + 1}/${chunks.length}）` }));
      if (!sent) {
        await this.replyText(conversation, chunks[index]!.slice(0, 8_000));
      }
    }
  }

  private async tryPatch(channel: ChannelRuntime, card: ImStatusCard, text: string, title: string, template: string): Promise<boolean> {
    try {
      const result = await channel.api.patchCard(card.messageId, buildImAnswerCard(text, { title, template }), card.sentAt);
      if (result.ok) return true;
      this.log("info", `卡片更新失败（${result.message}），改发新卡片`);
      return false;
    } catch (error) {
      this.log("warn", `卡片更新异常：${errorText(error)}`);
      return false;
    }
  }

  private async sendCardSafe(channel: ChannelRuntime, conversation: ImConversation, card: unknown): Promise<boolean> {
    try {
      const result = await channel.api.sendCard(conversation.chatId, card);
      if (result.ok) return true;
      this.log("warn", `发送卡片失败：${result.message}`);
      this.noteError(conversation.channelId, result.message);
      return false;
    } catch (error) {
      this.log("warn", `发送卡片异常：${errorText(error)}`);
      return false;
    }
  }

  private async replyText(conversation: ImConversation, text: string): Promise<void> {
    const channel = this.channels.get(conversation.channelId);
    if (!channel) return;
    try {
      const result = await channel.api.sendText(conversation.chatId, text);
      if (!result.ok) {
        this.log("warn", `发送文本失败：${result.message}`);
        this.noteError(conversation.channelId, result.message);
      }
    } catch (error) {
      this.log("warn", `发送文本异常：${errorText(error)}`);
    }
  }

  private async notifyUnauthorized(channel: ChannelRuntime, message: ImInboundMessage, prefix: string): Promise<void> {
    const last = this.unauthorizedNotices.get(message.openId) ?? 0;
    if (this.now() - last < IM_UNAUTHORIZED_NOTICE_INTERVAL_MS) return;
    this.unauthorizedNotices.set(message.openId, this.now());
    const label = channel.config.kind === "feishu" ? "open_id" : "peerId";
    try {
      const result = await channel.api.sendText(message.chatId, `${prefix}\n${label}: ${message.openId}`);
      if (!result.ok) {
        this.log("warn", `发送授权提示失败：${result.message}`);
        this.noteError(channel.config.id, result.message);
      }
    } catch (error) {
      this.log("warn", `发送授权提示异常：${errorText(error)}`);
    }
  }

  // —— 内部工具 ——

  private readonly ensureRequests = new Map<string, string>();
  private ensureSequence = 0;

  private conversationFor(config: ImChannelConfig, message: ImInboundMessage): ImConversation {
    const isGroup = message.chatType === "group";
    const key = isGroup
      ? imGroupSessionKey({ kind: config.kind, channelId: config.id, chatId: message.chatId, threadId: message.threadId || message.messageId })
      : imSessionKey({ kind: config.kind, channelId: config.id, peerId: message.openId });
    const existing = this.conversations.get(key);
    if (existing) {
      existing.chatId = message.chatId;
      return existing;
    }
    const binding = this.store.binding(key);
    const conversation: ImConversation = {
      key,
      channelId: config.id,
      openId: message.openId,
      chatId: message.chatId,
      ...(binding ? { sessionPath: binding.sessionPath } : {}),
      ...(isGroup ? { isGroup: true } : {}),
      busy: false,
      queued: 0,
      pending: []
    };
    this.conversations.set(key, conversation);
    return conversation;
  }

  private resetConversation(conversation: ImConversation): void {
    this.store.unbind(conversation.key);
    if (conversation.sessionId) this.sessionIndex.delete(conversation.sessionId);
    conversation.sessionId = undefined;
    conversation.sessionPath = undefined;
    conversation.model = undefined;
    conversation.busy = false;
    conversation.queued = 0;
    conversation.pending = [];
    conversation.statusCard = undefined;
    conversation.lastDelta = undefined;
    conversation.activeReaction = undefined;
    if (conversation.collectTimer !== undefined) {
      this.cancel(conversation.collectTimer);
      conversation.collectTimer = undefined;
    }
    conversation.collectStartedAt = undefined;
    if (conversation.ensureTimer !== undefined) {
      this.cancel(conversation.ensureTimer);
      conversation.ensureTimer = undefined;
    }
    if (conversation.ensureRequestId) {
      this.ensureRequests.delete(conversation.ensureRequestId);
      conversation.ensureRequestId = undefined;
    }
  }

  private describeStatus(conversation: ImConversation): string {
    const lines = [
      `会话键：${conversation.key}`,
      conversation.sessionPath ? `会话文件：${conversation.sessionPath}` : "会话文件：尚未创建（下一条消息会新建）",
      conversation.model ? `模型：${conversation.model}` : "模型：与桌面端当前选择一致",
      `状态：${conversation.busy ? "正在执行" : "空闲"}${conversation.queued > 0 ? `（排队 ${conversation.queued} 条）` : ""}`
    ];
    if (conversation.approvalCode) lines.push(`待审批码：${conversation.approvalCode}`);
    return lines.join("\n");
  }

  private conversationBySessionId(sessionId: string): ImConversation | undefined {
    const key = this.sessionIndex.get(sessionId);
    if (key) return this.conversations.get(key);
    for (const conversation of this.conversations.values()) {
      if (conversation.sessionId === sessionId) return conversation;
    }
    return undefined;
  }

  private conversationByRequestId(requestId: string): ImConversation | undefined {
    const key = this.ensureRequests.get(requestId);
    if (!key) return undefined;
    this.ensureRequests.delete(requestId);
    return this.conversations.get(key);
  }

  private approvalTimeoutFor(config: ImChannelConfig): number {
    const value = config.approvalTimeoutMs;
    return typeof value === "number" && Number.isFinite(value) && value >= 30_000 ? value : IM_DEFAULT_APPROVAL_TIMEOUT_MS;
  }

  private sendCommand(command: RuntimeCommand, conversation?: ImConversation): void {
    try {
      this.deps.sendCommand(command);
    } catch (error) {
      const reason = errorText(error);
      this.log("warn", `IM 命令下发失败：${reason}`);
      if (conversation) {
        // 运行时不可用（重启中/退出）：明确告诉手机端，不让消息静默丢失。
        void this.replyText(conversation, `${this.brandTitle()} 运行时当前不可用（${reason}），消息未送达。`);
      }
    }
  }

  private setChannelStatus(channelId: string, state: ImChannelStatus["state"], message?: string, botName?: string): void {
    const channel = this.channels.get(channelId);
    if (!channel) return;
    channel.status = {
      channelId,
      state,
      updatedAt: this.now(),
      ...(channel.status.personalRole ? { personalRole: channel.status.personalRole } : {}),
      ...(message ? { message } : {}),
      ...(botName ? { botName } : {})
    };
    this.emitStatus();
  }

  private emitStatus(): void {
    this.deps.push({ type: "im.status", status: this.status() });
  }

  /**
   * 通道适配器工厂：官方通道（飞书）走长连接 + 开放平台 API，自定义通道走本机 HTTP。
   * 两者对网关只暴露同一套 `ImApiLike` + `ImWsLike`——这就是「加平台不改网关」的那一层。
   */
  private createTransport(config: ImChannelConfig, secret: string): { api: ImApiLike; ws: ImWsLike } {
    if (config.kind === "custom") {
      const transport = createCustomChannelTransport({
        config,
        token: secret,
        onMessage: (message) => this.deliverInbound(config.id, message),
        onIgnored: (reason) => this.noteIgnored(config.id, reason),
        onStatus: (state, message) => {
          if (state === "stopped") {
            this.log("info", `通道 ${config.id} 已停止`);
            return;
          }
          this.applyWsStatus(config.id, state, state === "error" ? { message: message ?? "自定义通道未启动" } : undefined);
        },
        onLog: (level, message) => this.log(level, `[${config.id}] ${message}`),
        now: this.now
      });
      return { api: transport.api, ws: transport.ws };
    }
    return { api: this.apiFor(config, secret), ws: this.createWs(config, secret) };
  }

  private apiFor(config: ImChannelConfig, secret: string): ImApiLike {
    return this.deps.createApi?.(config, secret) ?? new ImFeishuApi({
      appId: config.appId,
      appSecret: secret,
      ...(config.domain ? { domain: config.domain } : {})
    });
  }

  private createWs(config: ImChannelConfig, secret: string): ImWsLike {
    const handlers: ImWsHandlers = {
      onEvent: (body) => {
        const runtime = this.channels.get(config.id);
        const normalized = normalizeFeishuEvent(body, {
          allowGroup: config.groupEnabled === true,
          ...(runtime?.botOpenId ? { botOpenId: runtime.botOpenId } : {})
        });
        if (normalized.kind === "ignore") {
          this.log("info", `忽略飞书事件：${normalized.reason}`);
          this.noteIgnored(config.id, normalized.reason);
          return;
        }
        this.deliverInbound(config.id, normalized.message);
      },
      onCardAction: (body) => this.handleCardAction(config.id, body),
      onStatus: (state, detail) => this.applyWsStatus(config.id, state, detail),
      onLog: (level, message) => this.log(level, `[${config.id}] ${message}`),
      onInbound: () => this.noteFrame(config.id)
    };
    if (this.deps.createWs) return this.deps.createWs(config, secret, handlers);
    const handshakeConfig: ImWsHandshakeConfig = { appId: config.appId, appSecret: secret, ...(config.domain ? { domain: config.domain } : {}) };
    return new ImWsClient({
      config: handshakeConfig,
      onEvent: handlers.onEvent,
      onCardAction: handlers.onCardAction,
      onStatus: handlers.onStatus,
      onLog: handlers.onLog,
      onInbound: handlers.onInbound
    });
  }

  /**
   * 归一化事件进入网关的唯一入口（飞书事件与自定义通道共用）：先记诊断，再走
   * 去重 → 白名单 → 指令 → 会话绑定。两条传输路径的差异只到调用本函数为止。
   */
  private deliverInbound(channelId: string, message: ImInboundMessage): void {
    this.noteEvent(channelId, `${message.chatType} · ${message.openId.slice(0, 24)} · ${message.text.slice(0, 40)}`);
    // 必须自带 catch：dispatchEvent 的 try 只盖住同步段，异步拒绝会变成主进程的
    // unhandledRejection（一条消息处理出错就把整个通道的诊断信息埋了）。
    void this.handleInbound(channelId, message).catch((error) => {
      this.noteError(channelId, `处理入站消息失败：${errorText(error)}`);
      this.log("warn", `处理入站消息失败（channel=${channelId}, messageId=${message.messageId}）：${errorText(error)}`);
    });
  }

  private applyWsStatus(channelId: string, state: ImWsState, detail?: ImWsStatusDetail): void {
    if (this.disposed) return;
    if (state === "connected") {
      this.setChannelStatus(channelId, "connected");
      const channel = this.channels.get(channelId);
      if (!channel) return;
      // 自定义通道：把实际监听地址（含随机端口）写回状态，设置页要显示它给脚本用。
      const endpoint = channel.ws.endpoint?.();
      if (endpoint || channel.status.endpoint) {
        channel.status = { ...channel.status, state: "connected", updatedAt: this.now(), ...(endpoint ? { endpoint } : {}) };
        if (!endpoint) delete channel.status.endpoint;
        this.emitStatus();
      }
      // 连上后读一次机器人名与 openId（面板徽标 + 群聊精确 @ 匹配用）；失败不影响连接本身。
      if ((!channel.status.botName || !channel.botOpenId) && channel.config.kind === "feishu") {
        void channel.api.botInfo().then((bot) => {
          if (bot.ok) {
            if (bot.data.openId) channel.botOpenId = bot.data.openId;
            this.setChannelStatus(channelId, "connected", undefined, bot.data.name);
          }
        }).catch(() => undefined);
      }
      return;
    }
    if (state === "connecting") {
      this.setChannelStatus(channelId, "connecting");
      return;
    }
    if (state === "error") {
      this.setChannelStatus(channelId, "error", detail?.message ?? "连接失败");
      return;
    }
    // stopped：主动 dispose 时不广播（重启中），只记一笔。
    this.log("info", `通道 ${channelId} 已停止`);
  }

  /** 只回收通道连接（start/restart 用；会话状态保留）。 */
  private resetChannels(): void {
    for (const channel of this.channels.values()) {
      try {
        channel.ws.dispose();
      } catch {
        /* 已断开的连接再 dispose 一次不致命 */
      }
    }
    this.channels.clear();
  }

  /** 全量回收（dispose 用）：连接 + 会话 + 待审批。 */
  private disposeChannels(): void {
    this.resetChannels();
    for (const conversation of this.conversations.values()) {
      if (conversation.ensureTimer !== undefined) this.cancel(conversation.ensureTimer);
      if (conversation.collectTimer !== undefined) this.cancel(conversation.collectTimer);
    }
    this.conversations.clear();
    this.sessionIndex.clear();
    this.ensureRequests.clear();
    for (const approval of this.approvals.values()) {
      if (approval.timer !== undefined) this.cancel(approval.timer);
    }
    this.approvals.clear();
  }

  private noopWs(): ImWsLike {
    return { start: async () => undefined, dispose: () => undefined, connected: () => false };
  }

  private log(level: "info" | "warn", message: string): void {
    this.deps.log?.(level, message);
  }
}

/**
 * 答案切片：先按 markdown 边界（≤20K 字符），再按卡片字节预算（CJK/emoji 下
 * 20K 字符可能是 60KB，飞书要的是字节上限）。
 */
function answerChunks(text: string): string[] {
  return splitMarkdown(text, IM_MAX_ANSWER_CHARS).flatMap((chunk) => splitByBytes(chunk, IM_CARD_TEXT_BYTES));
}

function defaultApprovalCode(): string {
  return createImApprovalCode(() => randomBytes(1)[0] ?? 0);
}

/** 供 pi-runtime 侧解析会话键（导出以免两处各写一份正则）。 */
export function parseImBindingKey(key: string): { channelId: string; peerId: string } | undefined {
  return parseImSessionKey(key);
}
