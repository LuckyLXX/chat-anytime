/**
 * Antigravity CLI 成员的 `TeamChildSession` 适配器（ACP 协议 → 团队事件）。
 *
 * 与 `codex-team-child.ts` 同构：
 * 1. **绑定**：首次 `session/new`（可带 `_meta.antigravity.systemPrompt.append` 注入子智能体人设），
 *    冷恢复 `session/resume`（失效给出具体原因，绝不静默丢上下文）；sessionId 交调用方持久化。
 * 2. **逐轮策略**：每轮开始前调 `resolveTurnPolicy`（实时读设置 + Lead 访问模式 + `ask` 本轮确认），
 *    把生效访问级别注入当前回合的 `activeTurnAccess`（空窗期恒为 `read-only`），并确保 ACP 处于
 *    `"default"` 模式，所有写/执行操作都经 `session/request_permission` 回 PiDesktop 守门。
 * 3. **投影**：将 `session/update`（`tool_call` / `tool_call_update` / `agent_message_chunk` / `usage_update`）
 *    投影为团队运行时既有事件（`agent_start` / `tool_execution_*` / `message_end` / `agent_settled` /
 *    `pidesktop_run_failed`），团队看板、结算、产物提取、停止、等待全部复用既有语义。
 * 4. **转写**：用成员的 `SessionManager` 写兼容 user/assistant 条目，完整记录查看器零改动直读。
 */

import type { AgentSessionEvent, SessionManager } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  AntigravityAcpClient,
  readAcpSessionUpdate,
  type AcpHandshake,
  type AcpSessionInfo,
  type AcpToolCallUpdate
} from "./antigravity-acp.js";
import {
  assertAntigravityTurnPolicy,
  type AntigravityTurnAccess,
  type AntigravityTurnPolicy
} from "./antigravity-policy.js";
import type { TeamChildEvent, TeamChildListener, TeamChildRunFailedEvent, TeamChildSession } from "./team-runtime.js";

export interface AntigravityConnection {
  client: AntigravityAcpClient;
  stop(reason?: string): void;
}

export type AntigravityConnectionFactory = (
  hooks: { onClosed: (reason: string) => void; getActiveAccess: () => AntigravityTurnAccess }
) => Promise<AntigravityConnection> | AntigravityConnection;

export interface AntigravityTurnPolicyInput {
  turn: "initial" | "message";
  text: string;
  onAwaitingApproval?(): void;
}

export type AntigravityTurnPolicyResolver = (input: AntigravityTurnPolicyInput) => AntigravityTurnPolicy | Promise<AntigravityTurnPolicy>;

/** 停止时等 `session/prompt` 真实收口的预算；超时即回收进程树。 */
export const ANTIGRAVITY_INTERRUPT_CONFIRM_MS = 10_000;

export interface AntigravityTeamChildOptions {
  memberId: string;
  memberName: string;
  workspace: string;
  manager: SessionManager;
  connect: AntigravityConnectionFactory;
  sandbox: "read-only" | "workspace-write";
  model?: string;
  /** 可选系统提示词追加（来自子智能体定义）。 */
  systemPromptAppend?: string;
  /** 已存在的 ACP sessionId（冷恢复入口）。 */
  sessionId?: string;
  onSessionId?(sessionId: string): void;
  resolveTurnPolicy?: AntigravityTurnPolicyResolver;
  log?(level: "info" | "warn", message: string): void;
  interruptConfirmMs?: number;
}

interface TurnState {
  startedAt: number;
  text: string;
  tools: Map<string, { toolName: string; startedAt: number; kind?: string; locations: string[] }>;
  settled: boolean;
  abortRequested: boolean;
  announced: boolean;
}

interface RunWaiter {
  promise: Promise<void>;
  resolve(): void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assistantEvent(text: string, model: string): AgentSessionEvent {
  const message = {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "antigravity-acp",
    provider: "antigravity",
    model,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: "stop",
    timestamp: Date.now()
  };
  return { type: "message_end", message: message as unknown as AgentMessage };
}

/** 把 ACP 的 toolCall 投影为团队时间线步骤。 */
export function toolStepForAcpCall(toolCall: AcpToolCallUpdate): { toolName: string; args: Record<string, unknown> } {
  const name = toolCall.name?.trim() || toolCall.kind?.trim() || "tool";
  const args: Record<string, unknown> = { ...(toolCall.args ?? toolCall.rawInput ?? {}) };
  if (toolCall.title && !args.command && !args.path && !args.goal) {
    if (toolCall.kind === "execute") args.command = toolCall.title;
    else if (toolCall.locations[0]) args.path = toolCall.locations[0];
    else args.goal = toolCall.title;
  } else if (toolCall.locations[0] && !args.path) {
    args.path = toolCall.locations[0];
  }
  return { toolName: name, args };
}

function isWriteLikeKind(kind: string | undefined, toolName: string): boolean {
  const normalized = (kind ?? "").toLowerCase();
  if (normalized === "edit" || normalized === "write" || normalized === "delete" || normalized === "move") return true;
  return /^(?:write_file|edit_file|replace_file_content|multi_replace_file_content|write_to_file)$/iu.test(toolName);
}

export class AntigravityTeamChild implements TeamChildSession {
  private readonly listeners = new Set<TeamChildListener>();
  private readonly options: AntigravityTeamChildOptions;
  private connection?: AntigravityConnection;
  private client?: AntigravityAcpClient;
  private handshake?: AcpHandshake;
  private session?: AcpSessionInfo;
  private sessionConfirmed = false;
  /** 当前回合生效的访问级别：空窗期恒为 `read-only`，绝不泄漏到下一轮。 */
  private activeTurnAccess: AntigravityTurnAccess = "read-only";
  private turn?: TurnState;
  private turnWaiter?: RunWaiter;
  private queued: string[] = [];
  private closedByUs = false;
  private disposed = false;
  private lastError?: string;
  private toolCalls = 0;
  private totalTokens = 0;
  private contextWindow?: number;

  constructor(options: AntigravityTeamChildOptions) {
    this.options = options;
    if (options.sessionId) {
      this.session = { sessionId: options.sessionId, availableModels: [], availableModes: [] };
    }
  }

  get isStreaming(): boolean {
    return this.turn !== undefined && !this.turn.settled;
  }

  get sessionId(): string | undefined {
    return this.session?.sessionId;
  }

  get handshakeInfo(): AcpHandshake | undefined {
    return this.handshake;
  }

  subscribe(listener: TeamChildListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSessionStats(): { toolCalls: number; tokens: { total: number }; cost: number } {
    return { toolCalls: this.toolCalls, tokens: { total: this.totalTokens }, cost: 0 };
  }

  getContextUsage(): { percent: number | null } | undefined {
    if (!this.contextWindow || this.contextWindow <= 0) return { percent: null };
    return { percent: Math.min(100, Math.round((this.totalTokens / this.contextWindow) * 100)) };
  }

  async prompt(
    text: string,
    options?: { expandPromptTemplates?: boolean; preflightResult?: (disposition: "handled" | "queued" | "started") => void }
  ): Promise<void> {
    this.assertUsable();
    await this.dispatch(String(text ?? ""), "initial", {
      onStarted: () => options?.preflightResult?.("started"),
      onAwaitingApproval: () => options?.preflightResult?.("queued")
    });
  }

  sendCustomMessage(
    message: { customType: string; content: { type: "text"; text: string }[]; display: boolean; details?: unknown },
    options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" }
  ): Promise<void> {
    this.assertUsable();
    const text = (message.content ?? []).map((block) => (typeof block?.text === "string" ? block.text : "")).filter(Boolean).join("\n");
    if (!text.trim()) return Promise.reject(new Error("发给 Antigravity 成员的消息不能为空"));
    const triggerTurn = options?.triggerTurn !== false;
    if (!triggerTurn && !this.isStreaming) {
      this.queued.push(text);
      return Promise.resolve();
    }
    return this.dispatch(text, "message", {});
  }

  async abort(): Promise<void> {
    this.queued = [];
    const turn = this.turn;
    const client = this.client;
    if (!turn || turn.settled) return;
    turn.abortRequested = true;
    if (client && !client.isClosed && this.session?.sessionId) {
      try {
        client.cancel(this.session.sessionId);
      } catch (error) {
        this.options.log?.("warn", `Antigravity session/cancel 失败：${errorText(error)}`);
      }
    }
    const confirmed = await this.waitForTurn(this.options.interruptConfirmMs ?? ANTIGRAVITY_INTERRUPT_CONFIRM_MS);
    if (confirmed) return;
    this.stopProcess("停止未在预期时间内确认，已回收 Antigravity 进程树");
    this.finishTurn("interrupted", "停止未在预期时间内确认，已回收 Antigravity 进程树");
  }

  clearQueue(): void {
    this.queued = [];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queued = [];
    this.activeTurnAccess = "read-only";
    this.stopProcess("成员子会话已释放");
    this.listeners.clear();
    if (this.turn && !this.turn.settled) this.finishTurn("interrupted", "成员子会话已释放", { emit: false });
  }

  // ── 内部：连接 / 会话 ─────────────────────────────────────────────────

  private assertUsable(): void {
    if (this.disposed) throw new Error(`Antigravity 成员「${this.options.memberName}」的子会话已释放`);
  }

  private async ensureClient(): Promise<AntigravityAcpClient> {
    if (this.client && !this.client.isClosed) return this.client;
    this.stopProcess("重建 Antigravity 连接");
    let connection: AntigravityConnection;
    try {
      connection = await this.options.connect({
        onClosed: (reason) => this.handleConnectionClosed(reason),
        getActiveAccess: () => this.activeTurnAccess
      });
    } catch (error) {
      throw new Error(`无法启动 Antigravity 成员「${this.options.memberName}」的进程：${errorText(error)}`);
    }
    if (this.disposed) {
      try {
        connection.stop("成员子会话已释放");
      } catch {
        // best-effort
      }
      throw new Error(`Antigravity 成员「${this.options.memberName}」的子会话已释放`);
    }
    this.connection = connection;
    const client = connection.client;
    this.client = client;
    client.onNotification((method, params) => this.handleNotification(method, params));
    try {
      this.handshake = await client.initialize();
    } catch (error) {
      this.stopProcess("Antigravity ACP 握手失败");
      if (this.disposed) throw new Error(`Antigravity 成员「${this.options.memberName}」的子会话已释放`);
      throw new Error(`Antigravity ACP 握手失败（成员「${this.options.memberName}」）：${errorText(error)}`);
    }
    return client;
  }

  private async ensureSession(client: AntigravityAcpClient): Promise<AcpSessionInfo> {
    if (this.session?.sessionId && this.sessionConfirmed) return this.session;
    try {
      if (this.session?.sessionId) {
        const resumed = await client.resumeSession({ sessionId: this.session.sessionId, cwd: this.options.workspace });
        this.session = resumed;
        this.sessionConfirmed = true;
      } else {
        const created = await client.newSession({
          cwd: this.options.workspace,
          ...(this.options.systemPromptAppend ? { systemPromptAppend: this.options.systemPromptAppend } : {})
        });
        this.session = created;
        this.sessionConfirmed = true;
        this.options.onSessionId?.(created.sessionId);
      }
      // 固定切到 default 模式：所有文件编辑和命令执行都会经 session/request_permission 回 PiDesktop 裁决。
      await client.setMode(this.session.sessionId, "default");
      if (this.options.model?.trim()) {
        await client.setConfigOption(this.session.sessionId, "model", this.options.model.trim()).catch((error) => {
          this.options.log?.("warn", `设置 Antigravity 模型 ${this.options.model} 失败（沿用默认）：${errorText(error)}`);
        });
      }
      return this.session;
    } catch (error) {
      const reason = errorText(error);
      const message = this.session?.sessionId
        ? `Antigravity 会话恢复失败（成员「${this.options.memberName}」，session ${this.session.sessionId}）：${reason}。原转写已保留；可在设置里检查 agy CLI 与登录状态。`
        : `Antigravity 会话创建失败（成员「${this.options.memberName}」）：${reason}`;
      this.lastError = message;
      throw new Error(message);
    }
  }

  private async resolvePolicy(input: AntigravityTurnPolicyInput): Promise<AntigravityTurnPolicy> {
    if (this.options.resolveTurnPolicy) return await this.options.resolveTurnPolicy(input);
    return {
      cwd: this.options.workspace,
      access: this.options.sandbox,
      modeId: "default"
    };
  }

  private async dispatch(
    text: string,
    kind: "initial" | "message",
    hooks: { onStarted?(): void; onAwaitingApproval?(): void }
  ): Promise<void> {
    // 若当前已有在途回合，先排队等待回合结束后自动续发（ACP 单会话同时只跑一个 prompt）。
    if (this.turn && !this.turn.settled) {
      this.queued.push(text);
      hooks.onStarted?.();
      return this.awaitCurrentTurn();
    }
    const client = await this.ensureClient();
    this.assertUsable();
    const session = await this.ensureSession(client);
    this.assertUsable();
    const policy = await this.resolvePolicy({
      turn: kind,
      text,
      ...(hooks.onAwaitingApproval ? { onAwaitingApproval: hooks.onAwaitingApproval } : {})
    });
    this.assertUsable();
    if (policy.access === "workspace-write" && this.options.sandbox !== "workspace-write") {
      throw new Error(`Antigravity 成员的访问上限是「${this.options.sandbox}」：本轮不能以工作区写入执行`);
    }
    assertAntigravityTurnPolicy(policy, { access: policy.access, workspace: this.options.workspace });
    // 合并此前 triggerTurn:false 排队的提示文本。
    const combinedText = this.queued.length > 0 ? [...this.queued.splice(0), text].join("\n\n") : text;
    const state: TurnState = {
      startedAt: Date.now(),
      text: "",
      tools: new Map(),
      settled: false,
      abortRequested: false,
      announced: false
    };
    this.turn = state;
    this.activeTurnAccess = policy.access;
    this.appendUserTranscript(combinedText);
    this.announceTurn(state);
    hooks.onStarted?.();
    try {
      const result = await client.prompt(session.sessionId, combinedText);
      if (result.usage?.totalTokens !== undefined) {
        this.totalTokens = result.usage.totalTokens;
      }
      if (this.turn !== state || state.settled) return;
      const outcome = state.abortRequested || result.stopReason === "cancelled" ? "interrupted" : "completed";
      this.finishTurn(outcome);
    } catch (error) {
      if (this.turn === state && !state.settled) {
        const message = errorText(error);
        if (state.abortRequested) this.finishTurn("interrupted", message);
        else this.finishTurn("failed", message);
      }
      if (kind === "initial" && !state.announced) throw error;
    } finally {
      // 回合结束立即收紧权限，防止空窗期残留可写态。
      if (this.turn === undefined || this.turn === state) {
        this.activeTurnAccess = "read-only";
      }
      // 如果运行期间收到了 team_send 的排队消息，且当前未停止/未销毁，启动下一轮。
      if (!this.disposed && !state.abortRequested && this.queued.length > 0 && !this.turn) {
        const nextText = this.queued.splice(0).join("\n\n");
        void this.dispatch(nextText, "message", {}).catch((err) => {
          this.options.log?.("warn", `Antigravity 排队消息执行失败：${errorText(err)}`);
        });
      }
    }
  }

  private announceTurn(turn: TurnState): void {
    if (turn.announced || turn.settled || this.turn !== turn) return;
    turn.announced = true;
    this.emit({ type: "agent_start" });
  }

  private awaitCurrentTurn(): Promise<void> {
    if (!this.turn || this.turn.settled) return Promise.resolve();
    if (this.turnWaiter) return this.turnWaiter.promise;
    let resolve!: () => void;
    const promise = new Promise<void>((res) => { resolve = res; });
    this.turnWaiter = { promise, resolve };
    return promise;
  }

  private async waitForTurn(timeoutMs: number): Promise<boolean> {
    const waiter = this.turnWaiter;
    if (!waiter) return true;
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
      void waiter.promise.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  private finishTurn(outcome: "completed" | "interrupted" | "failed", error?: string, options: { emit?: boolean } = {}): void {
    const turn = this.turn;
    if (!turn || turn.settled) return;
    turn.settled = true;
    this.turn = undefined;
    this.activeTurnAccess = "read-only";
    // 封口尚未结束的工具步骤
    const now = Date.now();
    for (const [toolCallId, open] of turn.tools) {
      this.emit({
        type: "tool_execution_end",
        toolCallId,
        toolName: open.toolName,
        result: undefined,
        isError: true,
        durationMs: Math.max(0, now - open.startedAt)
      });
    }
    turn.tools.clear();
    const finalText = turn.text.trim();
    const modelLabel = this.options.model ?? this.session?.currentModelId ?? "antigravity";
    if (finalText) {
      if (options.emit !== false) this.emit(assistantEvent(finalText, modelLabel));
      this.appendAssistantTranscript(finalText, outcome === "failed" ? "error" : outcome === "interrupted" ? "aborted" : "stop", error);
    } else if (outcome === "failed" && error) {
      this.appendAssistantTranscript("", "error", error);
    }
    if (options.emit !== false) {
      if (outcome === "failed") {
        const event: TeamChildRunFailedEvent = { type: "pidesktop_run_failed", error: error ?? "Antigravity 回合失败" };
        this.emit(event);
      } else {
        this.emit({ type: "agent_settled", aborted: outcome === "interrupted" });
      }
    }
    const waiter = this.turnWaiter;
    this.turnWaiter = undefined;
    waiter?.resolve();
  }

  private handleConnectionClosed(reason: string): void {
    if (this.disposed || this.closedByUs) return;
    this.client = undefined;
    this.connection = undefined;
    this.sessionConfirmed = false;
    this.handshake = undefined;
    this.activeTurnAccess = "read-only";
    const turn = this.turn;
    if (!turn || turn.settled) {
      this.lastError = reason;
      return;
    }
    this.lastError = reason;
    if (turn.abortRequested) this.finishTurn("interrupted", reason);
    else this.finishTurn("failed", `Antigravity 进程已退出：${reason}`);
  }

  private stopProcess(reason: string): void {
    const connection = this.connection;
    const client = this.client;
    this.connection = undefined;
    this.client = undefined;
    this.sessionConfirmed = false;
    this.handshake = undefined;
    try {
      this.closedByUs = true;
      client?.close(reason);
    } catch {
      // best-effort
    } finally {
      this.closedByUs = false;
    }
    try {
      connection?.stop(reason);
    } catch {
      // best-effort
    }
  }

  private emit(event: TeamChildEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        (listener as (event: unknown) => void)(event);
      } catch (error) {
        this.options.log?.("warn", `团队事件监听器抛错：${errorText(error)}`);
      }
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (this.disposed || method !== "session/update") return;
    const update = readAcpSessionUpdate(params);
    if (!update) return;
    if (update.sessionId && this.session?.sessionId && update.sessionId !== this.session.sessionId) return;
    const turn = this.turn;
    if (!turn || turn.settled) return;
    switch (update.kind) {
      case "agent_message_chunk":
        if (update.text) turn.text += update.text;
        return;
      case "usage_update":
        if (update.used !== undefined) this.totalTokens = update.used;
        if (update.size !== undefined && update.size > 0) this.contextWindow = update.size;
        return;
      case "tool_call": {
        const step = toolStepForAcpCall(update.toolCall);
        if (!turn.tools.has(update.toolCall.toolCallId)) {
          this.toolCalls += 1;
          turn.tools.set(update.toolCall.toolCallId, {
            toolName: step.toolName,
            startedAt: Date.now(),
            ...(update.toolCall.kind ? { kind: update.toolCall.kind } : {}),
            locations: [...update.toolCall.locations]
          });
          this.emit({ type: "tool_execution_start", toolCallId: update.toolCall.toolCallId, toolName: step.toolName, args: step.args });
        }
        return;
      }
      case "tool_call_update": {
        const tc = update.toolCall;
        const step = toolStepForAcpCall(tc);
        let open = turn.tools.get(tc.toolCallId);
        if (!open) {
          this.toolCalls += 1;
          open = {
            toolName: step.toolName,
            startedAt: Date.now(),
            ...(tc.kind ? { kind: tc.kind } : {}),
            locations: [...tc.locations]
          };
          turn.tools.set(tc.toolCallId, open);
          this.emit({ type: "tool_execution_start", toolCallId: tc.toolCallId, toolName: step.toolName, args: step.args });
        } else if (tc.locations.length > 0) {
          for (const loc of tc.locations) {
            if (!open.locations.includes(loc)) open.locations.push(loc);
          }
        }
        if (tc.status === "completed" || tc.status === "failed") {
          turn.tools.delete(tc.toolCallId);
          const isError = tc.status === "failed";
          const writePaths = !isError && isWriteLikeKind(tc.kind ?? open.kind, open.toolName) ? open.locations : [];
          this.emit({
            type: "tool_execution_end",
            toolCallId: tc.toolCallId,
            toolName: open.toolName,
            result: writePaths.length > 0 ? { changedPaths: writePaths } : undefined,
            isError,
            durationMs: Math.max(0, Date.now() - open.startedAt)
          });
        }
        return;
      }
      default:
        return;
    }
  }

  private appendUserTranscript(text: string): void {
    try {
      this.options.manager.appendMessage({ role: "user", content: text, timestamp: Date.now() } as never);
    } catch (error) {
      this.options.log?.("warn", `写入 Antigravity 成员转写失败（user）：${errorText(error)}`);
    }
  }

  private appendAssistantTranscript(text: string, stopReason: "stop" | "aborted" | "error", error?: string): void {
    try {
      this.options.manager.appendMessage({
        role: "assistant",
        content: text ? [{ type: "text", text }] : [],
        api: "antigravity-acp",
        provider: "antigravity",
        model: this.options.model ?? this.session?.currentModelId ?? "antigravity",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: this.totalTokens,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        },
        stopReason,
        ...(error ? { errorMessage: error } : {}),
        timestamp: Date.now()
      } as never);
    } catch (writeError) {
      this.options.log?.("warn", `写入 Antigravity 成员转写失败（assistant）：${errorText(writeError)}`);
    }
  }
}
