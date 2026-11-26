/**
 * Antigravity CLI（`agy acp`）的 **ACP JSON-RPC 2.0 客户端**（utility 侧纯协议层）。
 *
 * 线上传输按本机 `agy.exe acp --stdio`（v1.5.17）真机实测核对：
 * - `initialize` → `{ protocolVersion, agentInfo, agentCapabilities, authMethods }`
 * - `session/new` → `{ sessionId, models, modes, configOptions }`（支持 `_meta.antigravity.systemPrompt.append`）
 * - `session/resume` → `{ sessionId, models, modes, configOptions }`
 * - `session/set_mode` → `{}`
 * - `session/set_config_option` → `{ configOptions? }`
 * - `session/prompt` → 期间推送 `session/update` 通知，结束返回 `{ stopReason, usage }`
 * - `session/cancel`（通知）→ 中断在途 prompt
 * - `session/close` → `{}`
 * - 服务端请求 `session/request_permission` → 客户端必须明确回 `{ outcome: { outcome: "selected", optionId } }`
 *   或 `{ outcome: { outcome: "cancelled" } }`，缺省一律拒绝（绝不悬挂、绝不 fail open）。
 */

/** 单帧 NDJSON 上限。 */
export const ACP_MAX_FRAME_CHARS = 8 * 1024 * 1024;
/** 默认 RPC 超时（非 prompt 请求）。 */
export const ACP_REQUEST_TIMEOUT_MS = 30_000;
/** 握手超时。 */
export const ACP_HANDSHAKE_TIMEOUT_MS = 20_000;
/** 单次回合 prompt 超时（30 分钟，与 delegate_agent 一致）。 */
export const ACP_PROMPT_TIMEOUT_MS = 30 * 60 * 1000;

export interface AcpClientInfo {
  name: string;
  version: string;
}

export interface AcpHandshake {
  protocolVersion: number;
  agentName: string;
  agentVersion?: string;
  supportsResume: boolean;
  supportsClose: boolean;
  supportsSystemPromptAppend: boolean;
}

export interface AcpSessionInfo {
  sessionId: string;
  currentModelId?: string;
  availableModels: string[];
  currentModeId?: string;
  availableModes: string[];
}

export interface AcpPromptUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface AcpPromptResult {
  stopReason: string;
  usage?: AcpPromptUsage;
}

export interface AcpToolCallUpdate {
  toolCallId: string;
  name?: string;
  title?: string;
  kind?: string;
  status?: string;
  args?: Record<string, unknown>;
  rawInput?: Record<string, unknown>;
  locations: string[];
}

export type AcpSessionUpdate =
  | { kind: "agent_message_chunk"; sessionId: string; text: string }
  | { kind: "agent_thought_chunk"; sessionId: string; text: string }
  | { kind: "tool_call"; sessionId: string; toolCall: AcpToolCallUpdate }
  | { kind: "tool_call_update"; sessionId: string; toolCall: AcpToolCallUpdate }
  | { kind: "usage_update"; sessionId: string; used?: number; size?: number }
  | { kind: "current_mode_update"; sessionId: string; modeId: string }
  | { kind: "other"; sessionId: string; sessionUpdate: string };

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

export interface AcpPermissionRequestParams {
  sessionId?: string;
  toolCall: AcpToolCallUpdate;
  options: AcpPermissionOption[];
}

export interface AcpServerRequest {
  id: string | number;
  method: string;
  params: unknown;
}

export type AcpServerRequestDecision =
  | { kind: "error"; code?: number; message: string }
  | { kind: "result"; result: unknown };

export type AcpRpcErrorKind = "timeout" | "closed" | "incompatible" | "rpc" | "frame";

export class AcpRpcError extends Error {
  constructor(
    readonly kind: AcpRpcErrorKind,
    message: string,
    readonly method?: string,
    readonly code?: number
  ) {
    super(message);
    this.name = "AcpRpcError";
  }
}

export interface AntigravityAcpClientOptions {
  write(frame: string): void;
  clientInfo?: AcpClientInfo;
  requestTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  maxFrameChars?: number;
  onClose?(reason: string): void;
  onProtocolError?(message: string): void;
  onStderr?(message: string): void;
}

interface PendingRequest {
  method: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface JsonRpcInbound {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 从 initialize 返回中提取协议与能力信息；缺核心字段视为不兼容。 */
export function readAcpHandshake(value: unknown): AcpHandshake | undefined {
  if (!isRecord(value)) return undefined;
  const protocolVersion = typeof value.protocolVersion === "number" ? value.protocolVersion : undefined;
  if (protocolVersion === undefined) return undefined;
  const agentInfo = isRecord(value.agentInfo) ? value.agentInfo : undefined;
  const agentName = typeof agentInfo?.name === "string" && agentInfo.name.trim()
    ? agentInfo.name.trim()
    : "Antigravity ACP";
  const agentVersion = typeof agentInfo?.version === "string" && agentInfo.version.trim()
    ? agentInfo.version.trim()
    : undefined;
  const caps = isRecord(value.agentCapabilities) ? value.agentCapabilities : undefined;
  const sessionCaps = isRecord(caps?.sessionCapabilities)
    ? caps.sessionCapabilities
    : isRecord(caps?.session_capabilities)
      ? caps.session_capabilities
      : undefined;
  const meta = isRecord(caps?._meta) ? caps._meta : undefined;
  const agyMeta = isRecord(meta?.antigravity) ? meta.antigravity : undefined;
  const spMeta = isRecord(agyMeta?.systemPrompt) ? agyMeta.systemPrompt : undefined;
  return {
    protocolVersion,
    agentName,
    ...(agentVersion ? { agentVersion } : {}),
    supportsResume: Boolean(sessionCaps?.resume !== undefined || caps?.loadSession === true),
    supportsClose: Boolean(sessionCaps?.close !== undefined),
    supportsSystemPromptAppend: spMeta?.append === true
  };
}

/** 从 session/new 或 session/resume 返回中提取会话元数据。 */
export function readAcpSessionInfo(value: unknown): AcpSessionInfo | undefined {
  if (!isRecord(value)) return undefined;
  const sessionId = typeof value.sessionId === "string" && value.sessionId.trim()
    ? value.sessionId.trim()
    : undefined;
  if (!sessionId) return undefined;
  const models = isRecord(value.models) ? value.models : undefined;
  const currentModelId = typeof models?.currentModelId === "string" ? models.currentModelId : undefined;
  const rawModels = Array.isArray(models?.availableModels) ? models.availableModels : [];
  const availableModels = rawModels
    .flatMap((entry) => isRecord(entry) && typeof entry.modelId === "string" ? [entry.modelId] : [])
    .slice(0, 64);
  const modes = isRecord(value.modes) ? value.modes : undefined;
  const currentModeId = typeof modes?.currentModeId === "string" ? modes.currentModeId : undefined;
  const rawModes = Array.isArray(modes?.availableModes) ? modes.availableModes : [];
  const availableModes = rawModes
    .flatMap((entry) => isRecord(entry) && typeof entry.id === "string" ? [entry.id] : []);
  return {
    sessionId,
    ...(currentModelId ? { currentModelId } : {}),
    availableModels,
    ...(currentModeId ? { currentModeId } : {}),
    availableModes
  };
}

function readContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (isRecord(content) && typeof content.text === "string") return content.text;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") return item;
        if (isRecord(item) && typeof item.text === "string") return item.text;
        if (isRecord(item) && isRecord(item.content) && typeof item.content.text === "string") return item.content.text;
        return "";
      })
      .join("");
  }
  return "";
}

function readLocations(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const paths: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) {
      paths.push(item.trim());
    } else if (isRecord(item) && typeof item.path === "string" && item.path.trim()) {
      paths.push(item.path.trim());
    }
    if (paths.length >= 32) break;
  }
  return paths;
}

export function readAcpToolCall(value: unknown): AcpToolCallUpdate | undefined {
  if (!isRecord(value)) return undefined;
  const toolCallId = typeof value.toolCallId === "string" && value.toolCallId.trim()
    ? value.toolCallId.trim()
    : undefined;
  if (!toolCallId) return undefined;
  return {
    toolCallId,
    ...(typeof value.name === "string" ? { name: value.name } : {}),
    ...(typeof value.title === "string" ? { title: value.title } : {}),
    ...(typeof value.kind === "string" ? { kind: value.kind } : {}),
    ...(typeof value.status === "string" ? { status: value.status } : {}),
    ...(isRecord(value.args) ? { args: value.args } : {}),
    ...(isRecord(value.rawInput) ? { rawInput: value.rawInput } : {}),
    locations: readLocations(value.locations)
  };
}

/** 解析 `session/update` 通知载荷。 */
export function readAcpSessionUpdate(params: unknown): AcpSessionUpdate | undefined {
  if (!isRecord(params)) return undefined;
  const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
  const update = isRecord(params.update) ? params.update : undefined;
  const kind = typeof update?.sessionUpdate === "string" ? update.sessionUpdate : undefined;
  if (!kind) return undefined;
  switch (kind) {
    case "agent_message_chunk":
      return { kind: "agent_message_chunk", sessionId, text: readContentText(update?.content) };
    case "agent_thought_chunk":
      return { kind: "agent_thought_chunk", sessionId, text: readContentText(update?.content) };
    case "tool_call": {
      const toolCall = readAcpToolCall(update);
      return toolCall ? { kind: "tool_call", sessionId, toolCall } : undefined;
    }
    case "tool_call_update": {
      const toolCall = readAcpToolCall(update);
      return toolCall ? { kind: "tool_call_update", sessionId, toolCall } : undefined;
    }
    case "usage_update":
      return {
        kind: "usage_update",
        sessionId,
        ...(typeof update?.used === "number" && Number.isFinite(update.used) ? { used: update.used } : {}),
        ...(typeof update?.size === "number" && Number.isFinite(update.size) ? { size: update.size } : {})
      };
    case "current_mode_update":
      return typeof update?.currentModeId === "string"
        ? { kind: "current_mode_update", sessionId, modeId: update.currentModeId }
        : undefined;
    default:
      return { kind: "other", sessionId, sessionUpdate: kind };
  }
}

/** 解析服务端 `session/request_permission` 请求载荷。 */
export function readAcpPermissionRequest(params: unknown): AcpPermissionRequestParams | undefined {
  if (!isRecord(params)) return undefined;
  const toolCall = readAcpToolCall(params.toolCall);
  if (!toolCall) return undefined;
  const rawOptions = Array.isArray(params.options) ? params.options : [];
  const options: AcpPermissionOption[] = [];
  for (const item of rawOptions) {
    if (!isRecord(item) || typeof item.optionId !== "string" || !item.optionId) continue;
    options.push({
      optionId: item.optionId,
      ...(typeof item.name === "string" ? { name: item.name } : {}),
      ...(typeof item.kind === "string" ? { kind: item.kind } : {})
    });
  }
  return {
    ...(typeof params.sessionId === "string" ? { sessionId: params.sessionId } : {}),
    toolCall,
    options
  };
}

/** 解析 `session/prompt` 返回结果。 */
export function readAcpPromptResult(value: unknown): AcpPromptResult {
  if (!isRecord(value)) return { stopReason: "end_turn" };
  const stopReason = typeof value.stopReason === "string" && value.stopReason ? value.stopReason : "end_turn";
  const rawUsage = isRecord(value.usage) ? value.usage : undefined;
  const usage: AcpPromptUsage | undefined = rawUsage
    ? {
      ...(typeof rawUsage.inputTokens === "number" ? { inputTokens: rawUsage.inputTokens } : {}),
      ...(typeof rawUsage.outputTokens === "number" ? { outputTokens: rawUsage.outputTokens } : {}),
      ...(typeof rawUsage.cachedReadTokens === "number" ? { cachedReadTokens: rawUsage.cachedReadTokens } : {}),
      ...(typeof rawUsage.cachedWriteTokens === "number" ? { cachedWriteTokens: rawUsage.cachedWriteTokens } : {}),
      ...(typeof rawUsage.thoughtTokens === "number" ? { thoughtTokens: rawUsage.thoughtTokens } : {}),
      ...(typeof rawUsage.totalTokens === "number" ? { totalTokens: rawUsage.totalTokens } : {})
    }
    : undefined;
  return { stopReason, ...(usage ? { usage } : {}) };
}

/**
 * 一条 Antigravity ACP 连接（每个团队成员或每次委派一条独立进程）。
 */
export class AntigravityAcpClient {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly notificationListeners = new Set<(method: string, params: unknown) => void>();
  private readonly requestHandler: (request: AcpServerRequest) => AcpServerRequestDecision | Promise<AcpServerRequestDecision>;
  private readonly protocolError: (message: string) => void;
  private readonly stderrListener: (message: string) => void;
  private readonly requestTimeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly maxFrameChars: number;
  private readonly maxBufferChars: number;
  private buffer = "";
  private discardingOversizedFrame = false;
  private seq = 0;
  private closed = false;
  private closeReason?: string;
  private handshakeStarted = false;
  private handshakeDone = false;
  private bufferedNotifications: Array<{ method: string; params: unknown }> = [];
  private stderrTail = "";

  constructor(
    private readonly options: AntigravityAcpClientOptions,
    requestHandler?: (request: AcpServerRequest) => AcpServerRequestDecision | Promise<AcpServerRequestDecision>
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? ACP_REQUEST_TIMEOUT_MS;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? ACP_HANDSHAKE_TIMEOUT_MS;
    this.maxFrameChars = options.maxFrameChars ?? ACP_MAX_FRAME_CHARS;
    this.maxBufferChars = this.maxFrameChars + 64 * 1024;
    this.protocolError = options.onProtocolError ?? (() => undefined);
    this.stderrListener = options.onStderr ?? (() => undefined);
    this.requestHandler = requestHandler ?? defaultAcpServerRequestDecision;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get stderr(): string {
    return this.stderrTail;
  }

  onNotification(listener: (method: string, params: unknown) => void): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  /** ACP 握手：`initialize`（协商 protocolVersion 与能力集）。 */
  async initialize(): Promise<AcpHandshake> {
    if (this.handshakeStarted) throw new AcpRpcError("incompatible", "Antigravity ACP 连接已握手，不能重复 initialize");
    this.handshakeStarted = true;
    const info = this.options.clientInfo ?? { name: "pidesktop", version: "1" };
    let result: unknown;
    try {
      result = await this.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: info.name, version: info.version }
        },
        { timeoutMs: this.handshakeTimeoutMs }
      );
    } catch (error) {
      if (error instanceof AcpRpcError && error.code === -32601) {
        throw new AcpRpcError("incompatible", "该 Antigravity CLI 版本不支持 ACP 协议（缺少 initialize）：请升级 agy CLI 后重试", "initialize", error.code);
      }
      throw error;
    }
    const handshake = readAcpHandshake(result);
    if (!handshake) {
      throw new AcpRpcError("incompatible", "Antigravity ACP 的 initialize 返回缺少 protocolVersion，无法确认兼容性", "initialize");
    }
    this.handshakeDone = true;
    for (const notification of this.bufferedNotifications.splice(0)) {
      this.dispatchNotification(notification.method, notification.params);
    }
    return handshake;
  }

  async newSession(input: { cwd: string; systemPromptAppend?: string }): Promise<AcpSessionInfo> {
    const params: Record<string, unknown> = {
      cwd: input.cwd,
      mcpServers: []
    };
    if (input.systemPromptAppend?.trim()) {
      params._meta = { antigravity: { systemPrompt: { append: input.systemPromptAppend.trim() } } };
    }
    const raw = await this.request("session/new", params, { timeoutMs: 60_000 });
    const info = readAcpSessionInfo(raw);
    if (!info) throw new AcpRpcError("incompatible", "Antigravity ACP 的 session/new 返回缺少 sessionId", "session/new");
    return info;
  }

  async resumeSession(input: { sessionId: string; cwd: string }): Promise<AcpSessionInfo> {
    const raw = await this.request("session/resume", {
      sessionId: input.sessionId,
      cwd: input.cwd,
      mcpServers: []
    }, { timeoutMs: 60_000 });
    const info = readAcpSessionInfo(raw);
    if (!info) throw new AcpRpcError("incompatible", "Antigravity ACP 的 session/resume 返回缺少 sessionId", "session/resume");
    return info;
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.request("session/set_mode", { sessionId, modeId });
  }

  async setConfigOption(sessionId: string, configId: string, value: string): Promise<void> {
    await this.request("session/set_config_option", { sessionId, configId, value });
  }

  async prompt(sessionId: string, text: string, options: { timeoutMs?: number } = {}): Promise<AcpPromptResult> {
    const raw = await this.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text }]
    }, { timeoutMs: options.timeoutMs ?? ACP_PROMPT_TIMEOUT_MS });
    return readAcpPromptResult(raw);
  }

  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.request("session/close", { sessionId }, { timeoutMs: 10_000 });
  }

  request<T = unknown>(method: string, params?: unknown, options: { timeoutMs?: number } = {}): Promise<T> {
    if (this.closed) {
      return Promise.reject(new AcpRpcError("closed", this.closeReason ?? "Antigravity ACP 连接已关闭", method));
    }
    this.seq += 1;
    const id = this.seq;
    const key = String(id);
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new AcpRpcError("timeout", `Antigravity ACP 请求超时（${method}，${Math.round(timeoutMs / 1000)} 秒无响应）`, method));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(key, {
        method,
        timer,
        resolve: (value) => resolve(value as T),
        reject
      });
      try {
        this.options.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(key);
        reject(new AcpRpcError("closed", `写入 Antigravity 进程失败：${errorText(error)}`, method));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    try {
      this.options.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) })}\n`);
    } catch (error) {
      this.protocolError(`写入 Antigravity 进程失败：${errorText(error)}`);
    }
  }

  pushStdout(text: string): void {
    if (this.closed || !text) return;
    if (this.discardingOversizedFrame) {
      const newline = text.indexOf("\n");
      if (newline < 0) return;
      this.discardingOversizedFrame = false;
      text = text.slice(newline + 1);
      if (!text) return;
    }
    this.buffer += text;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim()) {
        if (line.length > this.maxFrameChars) {
          this.protocolError(`Antigravity ACP 输出单帧超过 ${this.maxFrameChars} 字符上限，已丢弃该帧`);
        } else {
          this.dispatchLine(line);
        }
      }
      newline = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > this.maxBufferChars) {
      this.buffer = "";
      this.discardingOversizedFrame = true;
      this.protocolError(`Antigravity ACP 输出单帧超过 ${this.maxFrameChars} 字符上限，已丢弃该帧`);
    }
  }

  pushStderr(text: string): void {
    if (this.closed || !text) return;
    this.stderrTail = (this.stderrTail + text).slice(-4_000);
    this.stderrListener(text);
  }

  handleExit(info: { code: number | null; signal?: string; error?: string }): void {
    if (this.closed) return;
    const reason = info.error
      ? `Antigravity 进程异常退出：${info.error}`
      : `Antigravity 进程已退出（退出码 ${info.code ?? "未知"}）`;
    this.close(reason);
  }

  close(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = reason;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const request of pending) {
      clearTimeout(request.timer);
      request.reject(new AcpRpcError("closed", reason, request.method));
    }
    this.bufferedNotifications = [];
    this.options.onClose?.(reason);
  }

  private dispatchLine(line: string): void {
    let message: JsonRpcInbound;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) throw new Error("不是 JSON 对象");
      message = parsed as JsonRpcInbound;
    } catch (error) {
      this.protocolError(`Antigravity ACP 输出不是合法 JSON 帧：${errorText(error)}`);
      return;
    }
    if (message.id !== undefined && message.id !== null && message.method === undefined) {
      this.settleResponse(message);
      return;
    }
    if (message.id !== undefined && message.id !== null && typeof message.method === "string") {
      void this.handleServerRequest(message.id, message.method, message.params);
      return;
    }
    if (typeof message.method === "string") {
      if (this.handshakeStarted && !this.handshakeDone) {
        this.bufferedNotifications.push({ method: message.method, params: message.params });
        return;
      }
      this.dispatchNotification(message.method, message.params);
      return;
    }
    this.protocolError("Antigravity ACP 输出帧既不是响应也不是通知");
  }

  private settleResponse(message: JsonRpcInbound): void {
    const key = String(message.id);
    const pending = this.pending.get(key);
    if (!pending) {
      this.protocolError(`Antigravity ACP 返回了未知请求 id 的响应：${key}`);
      return;
    }
    this.pending.delete(key);
    clearTimeout(pending.timer);
    if (message.error) {
      const code = typeof message.error.code === "number" ? message.error.code : undefined;
      const detail = typeof message.error.message === "string" ? message.error.message : "未知错误";
      pending.reject(new AcpRpcError("rpc", `Antigravity ACP 请求失败（${pending.method}）：${detail}`, pending.method, code));
      return;
    }
    pending.resolve(message.result);
  }

  private async handleServerRequest(id: string | number, method: string, params: unknown): Promise<void> {
    let decision: AcpServerRequestDecision;
    try {
      decision = await this.requestHandler({ id, method, params });
    } catch (error) {
      decision = { kind: "error", message: `PiDesktop 拒绝该请求：${errorText(error)}` };
    }
    if (this.closed) return;
    const frame = decision.kind === "result"
      ? { jsonrpc: "2.0", id, result: decision.result }
      : { jsonrpc: "2.0", id, error: { code: decision.code ?? -32000, message: decision.message } };
    try {
      this.options.write(`${JSON.stringify(frame)}\n`);
    } catch (error) {
      this.protocolError(`回写 Antigravity 服务端请求失败：${errorText(error)}`);
    }
  }

  private dispatchNotification(method: string, params: unknown): void {
    for (const listener of [...this.notificationListeners]) {
      try {
        listener(method, params);
      } catch (error) {
        this.protocolError(`处理 Antigravity 通知失败（${method}）：${errorText(error)}`);
      }
    }
  }
}

/**
 * 默认的服务端请求处理：**一律拒绝**（绝不 fail open）。
 * 权限请求回 ACP 协议规定的 `cancelled`；其余未知方法回 JSON-RPC 错误。
 */
export function defaultAcpServerRequestDecision(request: AcpServerRequest): AcpServerRequestDecision {
  if (request.method === "session/request_permission") {
    return { kind: "result", result: { outcome: { outcome: "cancelled" } } };
  }
  return {
    kind: "error",
    code: -32000,
    message: `PiDesktop 不承接 Antigravity ACP 服务端请求 ${request.method}：已明确拒绝`
  };
}
