// Persistent native Windows desktop-helper client (utility process).
//
// Keeps one lazy-started `desktop-helper.exe` (.NET Framework 4.8 single binary,
// zero Python dependency) per executable path over stdio NDJSON so repeated
// computer_* calls pay <5ms IPC, preserve UIA CacheRequest snapshots / `@cN`
// handles / `showDiff` event watchers / Raw Input human-idle monitors / Held
// Input trackers across calls, and cleanly release held keys/buttons on abort
// or shutdown.

import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DESKTOP_HELPER_READY_MARKER = "__DESKTOP_READY__";
const DEFAULT_REQUEST_TIMEOUT_MS = 35_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 10_000;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;

export interface DesktopHelperOutcome {
  ok: boolean;
  error?: string;
  code?: string;
  data?: Record<string, unknown>;
}

export interface DesktopHelperCapabilities {
  ok: boolean;
  pid?: number;
  engine?: string;
  dpiMode?: string;
  wgcSupported?: boolean;
  ocrLanguages?: string[];
  rawInputMonitor?: boolean;
  sessionLocked?: boolean;
}

export type DesktopHelperCaller = (
  op: string,
  args: Record<string, unknown>,
  options?: { timeoutMs?: number }
) => Promise<DesktopHelperOutcome>;

interface PendingRequest {
  id: number;
  resolve: (outcome: DesktopHelperOutcome) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

class NativeHelperInstance {
  private proc: ChildProcessWithoutNullStreams | undefined;
  private startPromise: Promise<DesktopHelperCapabilities> | undefined;
  private stdoutBuf = "";
  private stderrTail: string[] = [];
  private nextId = 1;
  private pending: PendingRequest | undefined;
  private queue: Promise<void> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(
    private readonly exePath: string,
    private readonly idleTimeoutMs: number = DEFAULT_IDLE_TIMEOUT_MS
  ) {}

  async call(op: string, args: Record<string, unknown>, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<DesktopHelperOutcome> {
    if (this.disposed) throw new Error("desktop helper has been disposed");
    const run = async (): Promise<DesktopHelperOutcome> => {
      this.clearIdleTimer();
      await this.ensureStarted();
      try {
        return await this.sendRequest(op, args, timeoutMs);
      } finally {
        this.scheduleIdleShutdown();
      }
    };
    const resultPromise = this.queue.then(run, run);
    this.queue = resultPromise.then(() => undefined, () => undefined);
    return resultPromise;
  }

  /** Best-effort release of any held keys/mouse buttons when a session aborts or resets. */
  async releaseInputs(): Promise<void> {
    if (this.disposed || !this.proc || this.proc.killed || this.proc.exitCode !== null) return;
    try {
      await this.call("release_inputs", {}, 3000);
    } catch {
      // If the helper is wedged or timed out, killing it triggers its OS/process cleanup.
    }
  }

  /** Best-effort return of foreground focus to the user window borrowed during L1 systemInput. */
  async restoreFocus(): Promise<void> {
    if (this.disposed || !this.proc || this.proc.killed || this.proc.exitCode !== null) return;
    try {
      await this.call("restore_focus", {}, 2500);
    } catch {
      // Best-effort only; never block turn settlement.
    }
  }

  private ensureStarted(): Promise<DesktopHelperCapabilities> {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null && this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.spawnProcess();
    return this.startPromise;
  }

  private spawnProcess(): Promise<DesktopHelperCapabilities> {
    return new Promise((resolveReady, rejectReady) => {
      this.stdoutBuf = "";
      this.stderrTail = [];
      let ready = false;
      const child = spawn(this.exePath, [], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"]
      });
      this.proc = child;
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");

      const startupTimer = setTimeout(() => {
        if (ready) return;
        this.killProcess("原生桌面控制进程启动超时");
        rejectReady(new Error("原生桌面控制进程启动超时"));
      }, DEFAULT_STARTUP_TIMEOUT_MS);
      if (typeof startupTimer.unref === "function") startupTimer.unref();

      const finishReady = (caps: DesktopHelperCapabilities): void => {
        if (ready) return;
        ready = true;
        clearTimeout(startupTimer);
        resolveReady(caps);
      };

      child.stderr.on("data", (chunk: string) => {
        for (const line of chunk.split(/\r?\n/u)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          this.stderrTail.push(trimmed);
          if (this.stderrTail.length > 10) this.stderrTail.shift();
        }
      });

      child.stdout.on("data", (chunk: string) => {
        this.stdoutBuf += chunk;
        let idx = this.stdoutBuf.indexOf("\n");
        while (idx !== -1) {
          const line = this.stdoutBuf.slice(0, idx).trim();
          this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
          idx = this.stdoutBuf.indexOf("\n");
          if (!line) continue;
          if (!ready && line.startsWith(DESKTOP_HELPER_READY_MARKER)) {
            let caps: DesktopHelperCapabilities = { ok: true };
            try {
              caps = JSON.parse(line.slice(DESKTOP_HELPER_READY_MARKER.length)) as DesktopHelperCapabilities;
            } catch {
              // keep minimal ready caps
            }
            finishReady(caps);
            continue;
          }
          if (ready) this.handleResponseLine(line);
        }
      });

      child.once("error", (err) => {
        clearTimeout(startupTimer);
        const detail = err instanceof Error ? err.message : String(err);
        if (!ready) rejectReady(new Error(detail));
        this.failPending(new Error(detail));
        if (this.proc === child) {
          this.proc = undefined;
          this.startPromise = undefined;
        }
      });

      child.once("exit", (code, signal) => {
        clearTimeout(startupTimer);
        const tail = this.stderrTail.slice(-3).join(" | ");
        const msg = tail || `原生桌面控制进程意外退出（code=${String(code)}, signal=${String(signal)}）`;
        if (!ready) rejectReady(new Error(msg));
        this.failPending(new Error(msg));
        if (this.proc === child) {
          this.proc = undefined;
          this.startPromise = undefined;
        }
      });
    });
  }

  private handleResponseLine(line: string): void {
    const req = this.pending;
    if (!req) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (parsed.id !== req.id) return;
    clearTimeout(req.timer);
    this.pending = undefined;
    const data = parsed.data && typeof parsed.data === "object"
      ? (parsed.data as Record<string, unknown>)
      : undefined;
    req.resolve({
      ok: parsed.ok === true,
      error: typeof parsed.error === "string" ? parsed.error : undefined,
      code: typeof parsed.code === "string" ? parsed.code : (typeof data?.code === "string" ? String(data.code) : undefined),
      data
    });
  }

  private sendRequest(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<DesktopHelperOutcome> {
    const child = this.proc;
    if (!child || child.killed || child.exitCode !== null) {
      return Promise.reject(new Error("原生桌面控制进程未运行"));
    }
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (this.pending?.id !== id) return;
        this.pending = undefined;
        this.killProcess(`操作 ${op} 超时（>${timeoutMs}ms）`);
        rejectPromise(new Error(`桌面控制操作 ${op} 超时（>${Math.round(timeoutMs / 1000)}s），已重置原生控制进程`));
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      this.pending = { id, resolve: resolvePromise, reject: rejectPromise, timer };
      const payload = `${JSON.stringify({ id, op, args })}\n`;
      child.stdin.write(payload, "utf8", (err) => {
        if (err && this.pending?.id === id) {
          clearTimeout(timer);
          this.pending = undefined;
          this.killProcess(err.message);
          rejectPromise(err);
        }
      });
    });
  }

  private failPending(error: Error): void {
    const req = this.pending;
    if (!req) return;
    clearTimeout(req.timer);
    this.pending = undefined;
    req.reject(error);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private scheduleIdleShutdown(): void {
    this.clearIdleTimer();
    if (this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.gracefulClose();
    }, this.idleTimeoutMs);
    if (typeof this.idleTimer.unref === "function") this.idleTimer.unref();
  }

  private terminateChild(child: ChildProcessWithoutNullStreams): void {
    try { child.stdin.end(); } catch { /* ignore */ }
    const pid = child.pid;
    if (process.platform === "win32" && pid && pid > 0) {
      try {
        const killer = spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
        killer.on("error", () => undefined);
        killer.unref?.();
      } catch { /* fallback */ }
    }
    if (!child.killed && child.exitCode === null) {
      try { child.kill(process.platform === "win32" ? undefined : "SIGKILL"); } catch { /* ignore */ }
    }
  }

  private gracefulClose(): void {
    this.clearIdleTimer();
    const child = this.proc;
    this.proc = undefined;
    this.startPromise = undefined;
    if (!child || child.killed || child.exitCode !== null) return;
    try {
      child.stdin.write(`${JSON.stringify({ id: 0, op: "shutdown", args: {} })}\n`);
      child.stdin.end();
    } catch {
      this.terminateChild(child);
      this.failPending(new Error("idle shutdown"));
      return;
    }
    const force = setTimeout(() => {
      if (child.exitCode === null && !child.killed) this.terminateChild(child);
    }, 1000);
    if (typeof force.unref === "function") force.unref();
  }

  private killProcess(reason: string): void {
    this.clearIdleTimer();
    const child = this.proc;
    this.proc = undefined;
    this.startPromise = undefined;
    if (child) this.terminateChild(child);
    this.failPending(new Error(reason));
  }

  dispose(): void {
    this.disposed = true;
    this.killProcess("desktop helper disposed");
  }
}

const helperPool = new Map<string, NativeHelperInstance>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const worker of helperPool.values()) worker.dispose();
    helperPool.clear();
  });
}

/**
 * Locate the bundled native `desktop-helper.exe`.
 * Checks explicit dir -> Electron `process.resourcesPath/tools` -> repo `resources/tools`.
 */
export function locateDesktopHelperExe(explicitToolsDir?: string): string | undefined {
  const candidates: string[] = [];
  if (explicitToolsDir) candidates.push(join(explicitToolsDir, "desktop-helper.exe"));
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resPath) candidates.push(join(resPath, "tools", "desktop-helper.exe"));
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    candidates.push(resolve(here, "..", "..", "resources", "tools", "desktop-helper.exe"));
    candidates.push(resolve(here, "..", "..", "..", "resources", "tools", "desktop-helper.exe"));
  } catch {
    // ignore
  }
  candidates.push(resolve(process.cwd(), "resources", "tools", "desktop-helper.exe"));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** Execute one operation against the pooled persistent native desktop helper. */
export async function callDesktopHelper(
  exePath: string,
  op: string,
  args: Record<string, unknown>,
  options: { timeoutMs?: number; idleTimeoutMs?: number } = {}
): Promise<DesktopHelperOutcome> {
  installExitHook();
  let instance = helperPool.get(exePath);
  if (!instance) {
    instance = new NativeHelperInstance(exePath, options.idleTimeoutMs);
    helperPool.set(exePath, instance);
  }
  return instance.call(op, args, options.timeoutMs);
}

/** Probe native desktop helper capabilities (one-shot CLI `--capabilities`, used by environment check). */
export function probeDesktopHelper(exePath: string, timeoutMs = 4000): Promise<DesktopHelperCapabilities | undefined> {
  return new Promise((resolvePromise) => {
    execFile(exePath, ["--capabilities"], { timeout: timeoutMs, windowsHide: true, encoding: "utf8" }, (err, stdout) => {
      if (err) {
        resolvePromise(undefined);
        return;
      }
      try {
        const parsed = JSON.parse(String(stdout ?? "").trim()) as DesktopHelperCapabilities;
        resolvePromise(parsed && parsed.ok ? parsed : undefined);
      } catch {
        resolvePromise(undefined);
      }
    });
  });
}

/** Release any held keys/mouse buttons across all active desktop helper instances. */
export async function releaseComputerInputs(): Promise<void> {
  await Promise.all([...helperPool.values()].map((instance) => instance.releaseInputs()));
}

/** Return foreground focus to the window (e.g. PiDesktop) temporarily borrowed by L1 systemInput. */
export async function restoreComputerForeground(): Promise<void> {
  await Promise.all([...helperPool.values()].map((instance) => instance.restoreFocus()));
}

/** Dispose all pooled native desktop helper processes (called on shutdown / tests). */
export function disposeComputerWorkers(): void {
  for (const worker of helperPool.values()) worker.dispose();
  helperPool.clear();
}
