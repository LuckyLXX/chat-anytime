import type { ComputerPreviewFrame } from "../shared/protocol.js";

/**
 * 后台窗口实时画中画预览控制器（M3-1，灵感来自 DeepSeek Harness app-cast）。
 *
 * 职责与约束：
 * - 仅在 `settings.computer.livePreview !== false` 时工作；
 * - 纯本地 WGC / PrintWindow 后台抓帧并推送至渲染端浮窗，**永不进模型上下文、零 Token、零前缀影响**；
 * - 按会话隔离，最多同时保留 `maxWindowsPerSession`（默认 3）个浮窗，超限时按 LRU 淘汰最久未操作的窗口；
 * - 用户点击关闭某窗口预览后，在该会话剩余生命周期内不再重复弹出；
 * - 回合结束（`onTurnEnd`）后启动 `turnEndTimeoutMs`（默认 10s）倒计时自动收起，闲置 `idleTimeoutMs`（默认 45s）自动停止轮询；
 * - 帧拉取串行去重（`inFlight` 守卫），防止阻塞 `desktop-helper.exe` 的正常操控指令。
 */

export interface PreviewCaptureResult {
  ok: boolean;
  closed?: boolean;
  minimized?: boolean;
  unavailable?: boolean;
  hwnd?: number;
  title?: string;
  appName?: string;
  width?: number;
  height?: number;
  mimeType?: string;
  imageB64?: string;
}

export type ComputerPreviewEmitMessage =
  | { type: "computer.preview"; kind: "frame"; frame: ComputerPreviewFrame }
  | { type: "computer.preview"; kind: "close"; sessionId: string; hwnd?: number };

export interface ComputerPreviewCastDeps {
  enabled: () => boolean;
  emit: (message: ComputerPreviewEmitMessage) => void;
  captureFrame: (hwnd: number) => Promise<PreviewCaptureResult | undefined>;
  focusWindow?: (hwnd: number) => Promise<void>;
  pollIntervalMs?: number;
  idleTimeoutMs?: number;
  turnEndTimeoutMs?: number;
  maxWindowsPerSession?: number;
}

export interface WindowActivityNote {
  sessionId: string;
  hwnd: number;
  title?: string;
  appName?: string;
  mode?: "background" | "system";
  actionLabel?: string;
  /** 0..999 归一化客户区坐标（用于虚拟指针与点击涟漪）。 */
  point?: [number, number];
}

interface ActivePreviewEntry {
  sessionId: string;
  hwnd: number;
  title: string;
  appName: string;
  mode: "background" | "system";
  actionLabel?: string;
  point?: [number, number];
  lastActiveAt: number;
  inFlight: boolean;
  pollTimer?: ReturnType<typeof setInterval>;
  idleTimer?: ReturnType<typeof setTimeout>;
  turnEndTimer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_POLL_MS = 550;
const DEFAULT_IDLE_MS = 45_000;
const DEFAULT_TURN_END_MS = 10_000;
const DEFAULT_MAX_WINDOWS = 3;

export class ComputerPreviewCastManager {
  private readonly entries = new Map<string, ActivePreviewEntry>();
  private readonly dismissed = new Map<string, Set<number>>();
  private readonly pollIntervalMs: number;
  private readonly idleTimeoutMs: number;
  private readonly turnEndTimeoutMs: number;
  private readonly maxWindowsPerSession: number;

  constructor(private readonly deps: ComputerPreviewCastDeps) {
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_MS;
    this.turnEndTimeoutMs = deps.turnEndTimeoutMs ?? DEFAULT_TURN_END_MS;
    this.maxWindowsPerSession = deps.maxWindowsPerSession ?? DEFAULT_MAX_WINDOWS;
  }

  private key(sessionId: string, hwnd: number): string {
    return `${sessionId}:${hwnd}`;
  }

  noteActivity(note: WindowActivityNote): void {
    if (!this.deps.enabled()) return;
    const hwnd = Number(note.hwnd);
    if (!Number.isFinite(hwnd) || hwnd <= 0 || !note.sessionId) return;
    if (this.dismissed.get(note.sessionId)?.has(hwnd)) return;

    const k = this.key(note.sessionId, hwnd);
    let entry = this.entries.get(k);
    const now = Date.now();
    if (!entry) {
      this.evictIfFull(note.sessionId);
      entry = {
        sessionId: note.sessionId,
        hwnd,
        title: note.title?.trim() || `窗口 ${hwnd}`,
        appName: note.appName?.trim() || note.title?.trim() || `窗口 ${hwnd}`,
        mode: note.mode ?? "background",
        ...(note.actionLabel ? { actionLabel: note.actionLabel } : {}),
        ...(note.point ? { point: note.point } : {}),
        lastActiveAt: now,
        inFlight: false
      };
      this.entries.set(k, entry);
      this.startPolling(entry);
    } else {
      if (note.title?.trim()) entry.title = note.title.trim();
      if (note.appName?.trim()) entry.appName = note.appName.trim();
      if (note.mode) entry.mode = note.mode;
      if (note.actionLabel !== undefined) entry.actionLabel = note.actionLabel;
      if (note.point) entry.point = note.point;
      entry.lastActiveAt = now;
    }

    if (entry.turnEndTimer) {
      clearTimeout(entry.turnEndTimer);
      entry.turnEndTimer = undefined;
    }
    this.armIdleTimer(entry);
    void this.pump(entry);
  }

  onTurnEnd(sessionId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.sessionId !== sessionId) continue;
      if (entry.turnEndTimer) clearTimeout(entry.turnEndTimer);
      entry.turnEndTimer = setTimeout(() => {
        this.removeEntry(entry, true);
      }, this.turnEndTimeoutMs);
      (entry.turnEndTimer as unknown as { unref?: () => void }).unref?.();
    }
  }

  dismiss(sessionId: string, hwnd: number): void {
    let set = this.dismissed.get(sessionId);
    if (!set) {
      set = new Set<number>();
      this.dismissed.set(sessionId, set);
    }
    set.add(hwnd);
    const entry = this.entries.get(this.key(sessionId, hwnd));
    if (entry) {
      this.removeEntry(entry, true);
    } else {
      this.deps.emit({ type: "computer.preview", kind: "close", sessionId, hwnd });
    }
  }

  closeSession(sessionId: string): void {
    this.dismissed.delete(sessionId);
    let hadAny = false;
    for (const entry of [...this.entries.values()]) {
      if (entry.sessionId !== sessionId) continue;
      this.removeEntry(entry, false);
      hadAny = true;
    }
    if (hadAny) {
      this.deps.emit({ type: "computer.preview", kind: "close", sessionId });
    }
  }

  async focus(hwnd: number): Promise<void> {
    if (!Number.isFinite(hwnd) || hwnd <= 0) return;
    await this.deps.focusWindow?.(hwnd);
  }

  stopAll(): void {
    const sessions = new Set<string>();
    for (const entry of [...this.entries.values()]) {
      sessions.add(entry.sessionId);
      this.removeEntry(entry, false);
    }
    this.dismissed.clear();
    for (const sessionId of sessions) {
      this.deps.emit({ type: "computer.preview", kind: "close", sessionId });
    }
  }

  activeCount(sessionId?: string): number {
    if (!sessionId) return this.entries.size;
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId) count += 1;
    }
    return count;
  }

  private evictIfFull(sessionId: string): void {
    const mine = [...this.entries.values()].filter((e) => e.sessionId === sessionId);
    if (mine.length < this.maxWindowsPerSession) return;
    mine.sort((a, b) => a.lastActiveAt - b.lastActiveAt);
    const oldest = mine[0];
    if (oldest) this.removeEntry(oldest, true);
  }

  private startPolling(entry: ActivePreviewEntry): void {
    if (entry.pollTimer) clearInterval(entry.pollTimer);
    entry.pollTimer = setInterval(() => {
      if (!this.deps.enabled()) {
        this.stopAll();
        return;
      }
      void this.pump(entry);
    }, this.pollIntervalMs);
    (entry.pollTimer as unknown as { unref?: () => void }).unref?.();
  }

  private armIdleTimer(entry: ActivePreviewEntry): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      this.removeEntry(entry, true);
    }, this.idleTimeoutMs);
    (entry.idleTimer as unknown as { unref?: () => void }).unref?.();
  }

  private removeEntry(entry: ActivePreviewEntry, notify: boolean): void {
    const k = this.key(entry.sessionId, entry.hwnd);
    if (!this.entries.delete(k)) return;
    if (entry.pollTimer) clearInterval(entry.pollTimer);
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    if (entry.turnEndTimer) clearTimeout(entry.turnEndTimer);
    entry.pollTimer = undefined;
    entry.idleTimer = undefined;
    entry.turnEndTimer = undefined;
    if (notify) {
      this.deps.emit({ type: "computer.preview", kind: "close", sessionId: entry.sessionId, hwnd: entry.hwnd });
    }
  }

  private async pump(entry: ActivePreviewEntry): Promise<void> {
    if (entry.inFlight) return;
    const k = this.key(entry.sessionId, entry.hwnd);
    if (!this.entries.has(k)) return;
    entry.inFlight = true;
    try {
      const res = await this.deps.captureFrame(entry.hwnd);
      if (!this.entries.has(k)) return;
      if (!res) return;
      if (res.closed) {
        this.removeEntry(entry, true);
        return;
      }
      if (res.minimized || res.unavailable || !res.imageB64) return;
      const mime = res.mimeType === "image/png" ? "image/png" : "image/jpeg";
      const frame: ComputerPreviewFrame = {
        sessionId: entry.sessionId,
        hwnd: entry.hwnd,
        title: res.title?.trim() || entry.title,
        appName: res.appName?.trim() || entry.appName,
        mode: entry.mode,
        ...(entry.actionLabel ? { actionLabel: entry.actionLabel } : {}),
        ...(entry.point ? { point: entry.point } : {}),
        width: typeof res.width === "number" && res.width > 0 ? res.width : 540,
        height: typeof res.height === "number" && res.height > 0 ? res.height : 340,
        imageDataUrl: `data:${mime};base64,${res.imageB64}`,
        updatedAt: Date.now()
      };
      this.deps.emit({ type: "computer.preview", kind: "frame", frame });
    } catch {
      // Transient capture failures are ignored; next tick retries cleanly.
    } finally {
      entry.inFlight = false;
    }
  }
}
