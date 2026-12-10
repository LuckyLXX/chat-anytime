/**
 * utility 侧的 Antigravity CLI 进程桥：把 main 的受监管进程包装成
 * 「可写 / 可停 / 可收事件」的句柄（与 `codex-process-client.ts` 同构）。
 */

import { randomUUID } from "node:crypto";
import type { AntigravityProcessEvent, AntigravityProcessStartOptions, RuntimeCommand, RuntimeMessage } from "../shared/protocol.js";

/** 等 main 受理启动的上限。 */
export const ANTIGRAVITY_PROCESS_START_TIMEOUT_MS = 20_000;

export interface AntigravityProcessHandle {
  readonly handle: string;
  readonly pid?: number;
  write(data: string): void;
  stop(reason?: string): void;
  onEvent(listener: (event: AntigravityProcessEvent) => void): () => void;
  readonly closed: boolean;
}

export interface AntigravityProcessBridgeOptions {
  post(message: RuntimeMessage): void;
  startTimeoutMs?: number;
  newHandleId?(): string;
}

interface PendingStart {
  handle: string;
  resolve(pid: number | undefined): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface LiveHandle {
  handle: string;
  pid?: number;
  listeners: Set<(event: AntigravityProcessEvent) => void>;
  stopping: boolean;
  settled: boolean;
  buffer: AntigravityProcessEvent[];
  cleanupTimer?: ReturnType<typeof setTimeout>;
}

/** 一个 utility 实例内的 Antigravity 进程句柄表。 */
export class AntigravityProcessBridge {
  private readonly handles = new Map<string, LiveHandle>();
  private readonly pendingStarts = new Map<string, PendingStart>();
  private readonly startTimeoutMs: number;
  private readonly post: (message: RuntimeMessage) => void;
  private readonly newHandleId: () => string;
  private disposed = false;

  constructor(options: AntigravityProcessBridgeOptions) {
    this.post = options.post;
    this.startTimeoutMs = options.startTimeoutMs ?? ANTIGRAVITY_PROCESS_START_TIMEOUT_MS;
    this.newHandleId = options.newHandleId ?? (() => `agy-${randomUUID()}`);
  }

  start(options: AntigravityProcessStartOptions): Promise<AntigravityProcessHandle> {
    if (this.disposed) return Promise.reject(new Error("Antigravity 进程桥已关闭（运行时正在退出）"));
    const handle = this.newHandleId();
    const requestId = `agy-start-${handle}`;
    // 先登记句柄再发 start：避免极早到达的 stdout/stderr/exit 在 start-result 前被静默丢弃。
    const live: LiveHandle = { handle, listeners: new Set(), stopping: false, settled: false, buffer: [] };
    this.handles.set(handle, live);
    const dropLive = (): void => {
      if (live.cleanupTimer) {
        clearTimeout(live.cleanupTimer);
        live.cleanupTimer = undefined;
      }
      this.handles.delete(handle);
    };
    return new Promise<AntigravityProcessHandle>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingStarts.delete(requestId);
        dropLive();
        this.post({ type: "antigravity.process.stop", handle, reason: "启动超时" });
        reject(new Error(`Antigravity 进程启动超时（${Math.round(this.startTimeoutMs / 1000)} 秒未受理）`));
      }, this.startTimeoutMs);
      timer.unref?.();
      this.pendingStarts.set(requestId, {
        handle,
        timer,
        resolve: (pid) => {
          if (pid !== undefined) live.pid = pid;
          resolve({
            handle,
            get pid() { return live.pid; },
            write: (data: string) => this.write(handle, data),
            stop: (reason?: string) => this.stop(handle, reason),
            onEvent: (listener) => this.subscribe(handle, listener),
            get closed() { return live.settled; }
          });
        },
        reject: (error) => {
          dropLive();
          reject(error);
        }
      });
      try {
        this.post({ type: "antigravity.process.start", requestId, handle, options });
      } catch (error) {
        clearTimeout(timer);
        this.pendingStarts.delete(requestId);
        dropLive();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /**
   * 消费 main 回推的 Antigravity 进程内部消息；返回 true = 已消费（绝不排进串行命令队列）。
   */
  handleMessage(message: RuntimeCommand): boolean {
    if (message.type === "antigravity.process.start-result") {
      const pending = this.pendingStarts.get(message.requestId);
      if (!pending) return true;
      this.pendingStarts.delete(message.requestId);
      clearTimeout(pending.timer);
      if (message.ok) pending.resolve(message.pid);
      else pending.reject(new Error(message.error));
      return true;
    }
    if (message.type === "antigravity.process.event") {
      const live = this.handles.get(message.handle);
      if (!live) return true;
      const event = message.event;
      if (event.kind === "exit") {
        if (live.settled) return true;
        live.settled = true;
        if (live.cleanupTimer) {
          clearTimeout(live.cleanupTimer);
          live.cleanupTimer = undefined;
        }
        if (live.listeners.size === 0) {
          live.buffer.push(event);
          live.cleanupTimer = setTimeout(() => this.handles.delete(live.handle), 60_000);
          live.cleanupTimer.unref?.();
          return true;
        }
        for (const listener of [...live.listeners]) listener(event);
        live.listeners.clear();
        this.handles.delete(live.handle);
        return true;
      }
      if (live.stopping) return true;
      if (live.listeners.size === 0) {
        live.buffer.push(event);
        if (live.buffer.length > 64) live.buffer.shift();
        return true;
      }
      for (const listener of [...live.listeners]) listener(event);
      return true;
    }
    return false;
  }

  shutdown(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const pending of [...this.pendingStarts.values()]) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Antigravity 进程桥已关闭（运行时正在退出）"));
    }
    this.pendingStarts.clear();
    for (const live of [...this.handles.values()]) {
      if (live.cleanupTimer) clearTimeout(live.cleanupTimer);
      live.stopping = true;
      try {
        this.post({ type: "antigravity.process.stop", handle: live.handle, reason: "运行时退出" });
      } catch {
        // 通道已断：main 会按 utility 退出回收
      }
      live.settled = true;
      live.listeners.clear();
    }
    this.handles.clear();
  }

  private write(handle: string, data: string): void {
    const live = this.handles.get(handle);
    if (!live || live.stopping || live.settled || !data) return;
    this.post({ type: "antigravity.process.write", handle, data });
  }

  private stop(handle: string, reason?: string): void {
    const live = this.handles.get(handle);
    if (!live || live.stopping) return;
    live.stopping = true;
    if (!live.settled && !live.cleanupTimer) {
      live.cleanupTimer = setTimeout(() => {
        live.cleanupTimer = undefined;
        if (this.handles.get(handle) === live && !live.settled) {
          live.settled = true;
          live.listeners.clear();
          this.handles.delete(handle);
        }
      }, 60_000);
      live.cleanupTimer.unref?.();
    }
    this.post({ type: "antigravity.process.stop", handle, ...(reason ? { reason } : {}) });
  }

  private subscribe(handle: string, listener: (event: AntigravityProcessEvent) => void): () => void {
    const live = this.handles.get(handle);
    if (!live) return () => undefined;
    if (live.buffer.length > 0) {
      const pending = live.buffer.splice(0);
      for (const event of pending) listener(event);
    }
    if (live.settled) {
      if (live.cleanupTimer) {
        clearTimeout(live.cleanupTimer);
        live.cleanupTimer = undefined;
      }
      this.handles.delete(handle);
      return () => undefined;
    }
    live.listeners.add(listener);
    return () => live.listeners.delete(listener);
  }
}
