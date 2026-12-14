/**
 * 面板作品的 AI 底座与主会话派发桥（main 进程纯逻辑模块，可独立单测）。
 *
 * 职责与安全护栏：
 * 1. **能力门禁（Capability Gate）**：只有显式授权了对应能力（`ai.complete` / `session.send`）
 *    的作品才能调用对应端点，否则直接回 403（附带引导去作品墙「编辑」开启的文案）。
 * 2. **防烧 Token 护栏**：按 `appId` 维度限制并发数（默认 2）与滑窗调用频率（默认 20 次/分钟），
 *    挡住写坏的 `useEffect` 死循环；会话派发同样做频率保护（默认 10 次/分钟）。
 * 3. **取消与收尾**：面板关闭、应用退出、或前端 `AbortController` 取消时，立即发
 *    `panel.ai.cancel` 通知 utility 中止上游模型请求，不留悬挂 Promise。
 * 4. **密钥永不出进程**：真实 API Key 始终留在 utility 的 `ModelRuntime` 中，面板只拿推理结果。
 */

import { randomUUID } from "node:crypto";
import type { GalleryCapability } from "../shared/gallery.js";
import type { ThinkingLevel } from "../shared/protocol.js";
import {
  PANEL_PUSH_MAX_BYTES,
  PANEL_PUSH_MAX_CHANNELS,
  type PanelAiModelsResponse,
  type PanelAiRequest,
  type PanelAiStreamEvent,
  type PanelMemoryRequest,
  type PanelPushRecord,
  type PanelPushSnapshot,
  type PanelSessionDispatchRequest
} from "../shared/panel.js";

export const PANEL_AI_MAX_CONCURRENT_PER_APP = 2;
export const PANEL_AI_RATE_LIMIT_PER_MIN = 20;
export const PANEL_AI_TIMEOUT_MS = 120_000;
export const PANEL_SESSION_RATE_LIMIT_PER_MIN = 10;
export const PANEL_MEMORY_READ_RATE_LIMIT_PER_MIN = 30;
export const PANEL_MEMORY_WRITE_RATE_LIMIT_PER_MIN = 10;
export const PANEL_MEMORY_TIMEOUT_MS = 15_000;
const RATE_WINDOW_MS = 60_000;

export class PanelBridgeError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryAfterSec?: number
  ) {
    super(message);
    this.name = "PanelBridgeError";
  }
}

export interface PanelAiBridgeDeps {
  hasCapability: (appId: string, capability: GalleryCapability) => boolean;
  sendRequest: (input: { requestId: string; appId: string; request: PanelAiRequest }) => void;
  sendCancel: (requestId: string) => void;
  listModels?: (appId: string) => PanelAiModelsResponse;
  resolveDefaults?: (appId: string) => { model?: string; thinkingLevel?: ThinkingLevel };
  sendMemoryRequest?: (input: { requestId: string; appId: string; workspace: string; request: PanelMemoryRequest }) => void;
  dispatchSession?: (appId: string, request: PanelSessionDispatchRequest) => boolean;
  now?: () => number;
  maxConcurrentPerApp?: number;
  maxRequestsPerMinute?: number;
  maxSessionPerMinute?: number;
  maxMemoryReadPerMinute?: number;
  maxMemoryWritePerMinute?: number;
  timeoutMs?: number;
  memoryTimeoutMs?: number;
}

interface PendingMemoryCall {
  requestId: string;
  appId: string;
  resolve: (response: Response) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupSignal: () => void;
}

interface PendingAiCall {
  requestId: string;
  appId: string;
  onEvent: (event: PanelAiStreamEvent) => void;
  onClose: () => void;
  timer: ReturnType<typeof setTimeout>;
  aborted: boolean;
}

/** 简单的内存滑窗频控器（按 appId 隔离）。 */
function checkSlidingWindow(buckets: Map<string, number[]>, appId: string, limit: number, now: number): number | undefined {
  const cutoff = now - RATE_WINDOW_MS;
  const recent = (buckets.get(appId) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= limit) {
    buckets.set(appId, recent);
    const oldest = recent[0]!;
    return Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
  }
  recent.push(now);
  buckets.set(appId, recent);
  return undefined;
}

export class PanelAiBridge {
  private readonly pending = new Map<string, PendingAiCall>();
  private readonly pendingMemory = new Map<string, PendingMemoryCall>();
  private readonly aiTimestamps = new Map<string, number[]>();
  private readonly sessionTimestamps = new Map<string, number[]>();
  private readonly memoryReadTimestamps = new Map<string, number[]>();
  private readonly memoryWriteTimestamps = new Map<string, number[]>();
  private readonly now: () => number;
  private readonly maxConcurrentPerApp: number;
  private readonly maxRequestsPerMinute: number;
  private readonly maxSessionPerMinute: number;
  private readonly maxMemoryReadPerMinute: number;
  private readonly maxMemoryWritePerMinute: number;
  private readonly timeoutMs: number;
  private readonly memoryTimeoutMs: number;
  private disposed = false;

  constructor(private readonly deps: PanelAiBridgeDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.maxConcurrentPerApp = deps.maxConcurrentPerApp ?? PANEL_AI_MAX_CONCURRENT_PER_APP;
    this.maxRequestsPerMinute = deps.maxRequestsPerMinute ?? PANEL_AI_RATE_LIMIT_PER_MIN;
    this.maxSessionPerMinute = deps.maxSessionPerMinute ?? PANEL_SESSION_RATE_LIMIT_PER_MIN;
    this.maxMemoryReadPerMinute = deps.maxMemoryReadPerMinute ?? PANEL_MEMORY_READ_RATE_LIMIT_PER_MIN;
    this.maxMemoryWritePerMinute = deps.maxMemoryWritePerMinute ?? PANEL_MEMORY_WRITE_RATE_LIMIT_PER_MIN;
    this.timeoutMs = deps.timeoutMs ?? PANEL_AI_TIMEOUT_MS;
    this.memoryTimeoutMs = deps.memoryTimeoutMs ?? PANEL_MEMORY_TIMEOUT_MS;
  }

  /** 当前某作品正在进行的 AI 请求数（测试与可观测用）。 */
  activeCountForApp(appId: string): number {
    let count = 0;
    for (const item of this.pending.values()) {
      if (item.appId === appId) count += 1;
    }
    return count;
  }

  /** 读取本机已配可用模型与思考等级列表（GET ./__pidesktop_ai.json，需 ai.complete 授权，零 Key 暴露）。 */
  handleAiModels(appId: string): Response {
    if (this.disposed) {
      throw new PanelBridgeError(503, "应用正在退出，AI 服务已停止");
    }
    if (!this.deps.hasCapability(appId, "ai.complete")) {
      throw new PanelBridgeError(403, "该作品未授权「AI 对话推理」（ai.complete）：请在作品墙点击卡片右上角「编辑」开启后再试");
    }
    const payload: PanelAiModelsResponse = this.deps.listModels?.(appId) ?? {
      ok: true,
      defaultThinkingLevel: "medium",
      models: []
    };
    return new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
    });
  }

  /**
   * 发起一次 AI 推理（支持非流式 JSON 与 SSE 流式）。
   * 返回直接可交给 Electron custom protocol 的 `Response`。
   */
  async handleAiRequest(appId: string, request: PanelAiRequest, signal?: AbortSignal): Promise<Response> {
    if (this.disposed) {
      throw new PanelBridgeError(503, "应用正在退出，AI 服务已停止");
    }
    if (!this.deps.hasCapability(appId, "ai.complete")) {
      throw new PanelBridgeError(403, "该作品未授权「AI 对话推理」（ai.complete）：请在作品墙点击卡片右上角「编辑」开启后再试");
    }
    if (this.activeCountForApp(appId) >= this.maxConcurrentPerApp) {
      throw new PanelBridgeError(429, `并发请求过多（单作品上限 ${this.maxConcurrentPerApp} 路），请等待当前推理完成`, 2);
    }
    const retryAfter = checkSlidingWindow(this.aiTimestamps, appId, this.maxRequestsPerMinute, this.now());
    if (retryAfter !== undefined) {
      throw new PanelBridgeError(429, `调用过于频繁（单作品每分钟上限 ${this.maxRequestsPerMinute} 次），请在 ${retryAfter} 秒后重试`, retryAfter);
    }
    if (signal?.aborted) {
      throw new PanelBridgeError(499, "请求已取消");
    }

    // 面板本次未显式指定 model / thinkingLevel 时，回落到作品级默认配置（若用户在编辑框里绑定过）。
    const defaults = this.deps.resolveDefaults?.(appId);
    const effectiveRequest: PanelAiRequest = {
      ...request,
      ...(!request.model && defaults?.model ? { model: defaults.model } : {}),
      ...(!request.thinkingLevel && defaults?.thinkingLevel ? { thinkingLevel: defaults.thinkingLevel } : {})
    };

    const requestId = `pai-${randomUUID().slice(0, 12)}`;
    if (effectiveRequest.stream) {
      return this.createSseResponse(requestId, appId, effectiveRequest, signal);
    }
    return this.createJsonResponse(requestId, appId, effectiveRequest, signal);
  }

  /** 处理向主会话派发请求（需要 `session.send` 授权 + 频控）。 */
  handleSessionDispatch(appId: string, request: PanelSessionDispatchRequest): Response {
    if (this.disposed) {
      throw new PanelBridgeError(503, "应用正在退出，无法派发到主会话");
    }
    if (!this.deps.hasCapability(appId, "session.send")) {
      throw new PanelBridgeError(403, "该作品未授权「向主会话派发」（session.send）：请在作品墙点击卡片右上角「编辑」开启后再试");
    }
    const retryAfter = checkSlidingWindow(this.sessionTimestamps, appId, this.maxSessionPerMinute, this.now());
    if (retryAfter !== undefined) {
      throw new PanelBridgeError(429, `会话派发过于频繁（每分钟上限 ${this.maxSessionPerMinute} 次），请在 ${retryAfter} 秒后重试`, retryAfter);
    }
    if (!this.deps.dispatchSession?.(appId, request)) {
      throw new PanelBridgeError(503, "主界面当前不可用，无法派发到主会话");
    }
    return new Response(JSON.stringify({ ok: true, mode: request.mode }), {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
    });
  }

  /** 处理长期记忆读写桥接请求（search/get 需 memory.read，save 需 memory.write）。 */
  async handleMemoryRequest(appId: string, workspace: string, request: PanelMemoryRequest, signal?: AbortSignal): Promise<Response> {
    if (this.disposed) {
      throw new PanelBridgeError(503, "应用正在退出，记忆服务已停止");
    }
    const isWrite = request.action === "save";
    const required: GalleryCapability = isWrite ? "memory.write" : "memory.read";
    if (!this.deps.hasCapability(appId, required)) {
      const label = isWrite ? "「写入长期记忆」（memory.write）" : "「读取长期记忆」（memory.read）";
      throw new PanelBridgeError(403, `该作品未授权${label}：请在作品墙点击卡片右上角「编辑」开启后再试`);
    }
    if (!this.deps.sendMemoryRequest) {
      throw new PanelBridgeError(503, "长期记忆桥接当前不可用");
    }
    const retryAfter = checkSlidingWindow(
      isWrite ? this.memoryWriteTimestamps : this.memoryReadTimestamps,
      appId,
      isWrite ? this.maxMemoryWritePerMinute : this.maxMemoryReadPerMinute,
      this.now()
    );
    if (retryAfter !== undefined) {
      throw new PanelBridgeError(429, `记忆操作过于频繁，请在 ${retryAfter} 秒后重试`, retryAfter);
    }
    if (signal?.aborted) {
      throw new PanelBridgeError(499, "请求已取消");
    }
    const requestId = `pmem-${randomUUID().slice(0, 12)}`;
    return new Promise<Response>((resolve) => {
      let settled = false;
      const done = (response: Response): void => {
        if (settled) return;
        settled = true;
        const item = this.pendingMemory.get(requestId);
        if (item) {
          clearTimeout(item.timer);
          item.cleanupSignal();
          this.pendingMemory.delete(requestId);
        }
        resolve(response);
      };
      const onAbort = (): void => {
        done(new Response(JSON.stringify({ ok: false, error: "请求已取消" }), {
          status: 499,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
        }));
      };
      const timer = setTimeout(() => {
        done(new Response(JSON.stringify({ ok: false, error: "记忆查询超时" }), {
          status: 504,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
        }));
      }, this.memoryTimeoutMs);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      this.pendingMemory.set(requestId, {
        requestId,
        appId,
        resolve: done,
        timer,
        cleanupSignal: () => signal?.removeEventListener("abort", onAbort)
      });
      try {
        this.deps.sendMemoryRequest!({ requestId, appId, workspace, request });
      } catch (error) {
        done(new Response(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }), {
          status: 502,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
        }));
      }
    });
  }

  /** 接收 utility 回传的长期记忆查询/保存结果。 */
  handleMemoryResult(input: { requestId: string; ok: true; data: unknown } | { requestId: string; ok: false; error: string }): void {
    const entry = this.pendingMemory.get(input.requestId);
    if (!entry) return;
    if (input.ok) {
      entry.resolve(new Response(JSON.stringify({ ok: true, data: input.data }), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
      }));
      return;
    }
    entry.resolve(new Response(JSON.stringify({ ok: false, error: input.error }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
    }));
  }

  /** 接收 utility 回传的 AI 事件。 */
  handleEvent(input: { requestId: string; event: PanelAiStreamEvent }): void {
    const entry = this.pending.get(input.requestId);
    if (!entry) return;
    entry.onEvent(input.event);
    if (input.event.type === "done" || input.event.type === "error") {
      this.finish(input.requestId);
    }
  }

  /** 面板关闭或作品移除时中止该作品所有在途 AI 与记忆请求。 */
  cancelApp(appId: string): void {
    for (const [requestId, entry] of [...this.pending.entries()]) {
      if (entry.appId !== appId) continue;
      this.abortEntry(requestId, "面板已关闭，AI 请求已中止");
    }
    for (const [, mem] of [...this.pendingMemory.entries()]) {
      if (mem.appId !== appId) continue;
      mem.resolve(new Response(JSON.stringify({ ok: false, error: "面板已关闭" }), {
        status: 499,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
      }));
    }
  }

  /** utility 意外退出时让所有在途请求快速失败。 */
  failAll(reason: string): void {
    for (const [requestId, entry] of [...this.pending.entries()]) {
      entry.onEvent({ type: "error", message: reason });
      this.finish(requestId);
    }
    for (const [, mem] of [...this.pendingMemory.entries()]) {
      mem.resolve(new Response(JSON.stringify({ ok: false, error: reason }), {
        status: 502,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
      }));
    }
  }

  /** 应用退出清理。 */
  dispose(): void {
    this.disposed = true;
    for (const requestId of [...this.pending.keys()]) {
      this.abortEntry(requestId, "应用正在退出");
    }
    for (const [, mem] of [...this.pendingMemory.entries()]) {
      mem.resolve(new Response(JSON.stringify({ ok: false, error: "应用正在退出" }), {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
      }));
    }
  }

  private finish(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    entry.onClose();
  }

  private abortEntry(requestId: string, reason: string): void {
    const entry = this.pending.get(requestId);
    if (!entry || entry.aborted) return;
    entry.aborted = true;
    try {
      this.deps.sendCancel(requestId);
    } catch {
      // 取消发送失败不阻断本地收尾
    }
    entry.onEvent({ type: "error", message: reason });
    this.finish(requestId);
  }

  private register(
    requestId: string,
    appId: string,
    request: PanelAiRequest,
    signal: AbortSignal | undefined,
    onEvent: (event: PanelAiStreamEvent) => void,
    onClose: () => void
  ): void {
    const onAbort = (): void => {
      this.abortEntry(requestId, "请求已取消");
    };
    const cleanupSignal = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => {
      this.abortEntry(requestId, `AI 推理超时（超过 ${Math.round(this.timeoutMs / 1000)} 秒）`);
    }, this.timeoutMs);
    this.pending.set(requestId, {
      requestId,
      appId,
      onEvent,
      onClose: () => {
        cleanupSignal();
        onClose();
      },
      timer,
      aborted: false
    });
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    try {
      this.deps.sendRequest({ requestId, appId, request });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.pending.get(requestId)?.onEvent({ type: "error", message: `无法发送 AI 请求：${message}` });
      this.finish(requestId);
    }
  }

  private createJsonResponse(requestId: string, appId: string, request: PanelAiRequest, signal?: AbortSignal): Promise<Response> {
    return new Promise<Response>((resolve) => {
      let settled = false;
      const done = (response: Response): void => {
        if (settled) return;
        settled = true;
        resolve(response);
      };
      this.register(
        requestId,
        appId,
        request,
        signal,
        (event) => {
          if (event.type === "done") {
            done(new Response(JSON.stringify({
              ok: true,
              text: event.text,
              model: event.model,
              ...(event.thinkingLevel ? { thinkingLevel: event.thinkingLevel } : {}),
              ...(event.stopReason ? { stopReason: event.stopReason } : {}),
              ...(event.toolCalls && event.toolCalls.length > 0 ? { toolCalls: event.toolCalls } : {}),
              ...(event.thinking ? { thinking: event.thinking } : {}),
              ...(event.thinkingSignature ? { thinkingSignature: event.thinkingSignature } : {}),
              ...(event.usage ? { usage: event.usage } : {})
            }), {
              headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
            }));
          } else if (event.type === "error") {
            done(new Response(JSON.stringify({ ok: false, error: event.message }), {
              status: 502,
              headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
            }));
          }
        },
        () => {
          done(new Response(JSON.stringify({ ok: false, error: "AI 推理提前结束" }), {
            status: 502,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
          }));
        }
      );
    });
  }

  private createSseResponse(requestId: string, appId: string, request: PanelAiRequest, signal?: AbortSignal): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let closed = false;
        const safeClose = (): void => {
          if (closed) return;
          closed = true;
          try { controller.close(); } catch { /* stream already closed */ }
        };
        const safeEnqueue = (event: PanelAiStreamEvent): void => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            closed = true;
          }
        };
        this.register(requestId, appId, request, signal, safeEnqueue, safeClose);
      },
      cancel: () => {
        this.abortEntry(requestId, "客户端断开连接");
      }
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }
}

/**
 * AI → 面板双向状态推送存储（main 进程纯内存，按 appId + channel 隔离）。
 *
 * 主对话 AI 调用 `gallery_panel_push` 后，这里保存最新快照并立刻向对应面板的
 * SSE 事件流广播 `event: push`；即使面板稍后才打开，也能通过 `GET ./__pidesktop_push.json`
 * 读到最近推来的结构化数据。
 */
export class PanelPushStore {
  private readonly byApp = new Map<string, { seq: number; latest?: PanelPushRecord; channels: Map<string, PanelPushRecord> }>();
  private readonly listeners = new Map<string, Set<(record: PanelPushRecord) => void>>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  push(appId: string, input: { channel?: string; data: unknown; summary?: string }): PanelPushRecord {
    const channel = (input.channel?.trim() || "default").slice(0, 64);
    const serialized = JSON.stringify(input.data ?? null);
    if (serialized === undefined) throw new Error("推送数据必须可序列化为 JSON");
    if (Buffer.byteLength(serialized, "utf8") > PANEL_PUSH_MAX_BYTES) {
      throw new Error(`推送数据过大（上限 ${Math.round(PANEL_PUSH_MAX_BYTES / 1024)} KB）`);
    }
    const bucket = this.byApp.get(appId) ?? { seq: 0, channels: new Map<string, PanelPushRecord>() };
    bucket.seq += 1;
    const record: PanelPushRecord = {
      channel,
      data: JSON.parse(serialized) as unknown,
      ...(input.summary?.trim() ? { summary: input.summary.trim().slice(0, 240) } : {}),
      pushedAt: this.now(),
      seq: bucket.seq
    };
    if (bucket.channels.has(channel)) bucket.channels.delete(channel);
    bucket.channels.set(channel, record);
    while (bucket.channels.size > PANEL_PUSH_MAX_CHANNELS) {
      const oldest = bucket.channels.keys().next().value;
      if (!oldest) break;
      bucket.channels.delete(oldest);
    }
    bucket.latest = record;
    this.byApp.set(appId, bucket);
    const group = this.listeners.get(appId);
    if (group) {
      for (const listener of group) {
        try { listener(record); } catch { /* ignore subscriber error */ }
      }
    }
    return record;
  }

  snapshot(appId: string): PanelPushSnapshot {
    const bucket = this.byApp.get(appId);
    const channels: Record<string, PanelPushRecord> = {};
    if (bucket) {
      for (const [key, value] of bucket.channels) channels[key] = value;
    }
    return {
      appId,
      ...(bucket?.latest ? { latest: bucket.latest } : {}),
      channels
    };
  }

  subscribe(appId: string, listener: (record: PanelPushRecord) => void): () => void {
    const group = this.listeners.get(appId) ?? new Set<(record: PanelPushRecord) => void>();
    group.add(listener);
    this.listeners.set(appId, group);
    return () => {
      group.delete(listener);
      if (group.size === 0) this.listeners.delete(appId);
    };
  }

  clear(appId: string): void {
    this.byApp.delete(appId);
  }

  dispose(): void {
    this.byApp.clear();
    this.listeners.clear();
  }
}
