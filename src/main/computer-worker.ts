// Persistent Python worker client for computer-use tools (utility process).
//
// Keeps one lazy-started `cu_worker.py` child process per skill directory so
// repeated computer_* calls pay <5ms IPC instead of ~150ms+ Python/pywin32/PIL
// (or ~900ms RapidOCR) cold starts, and preserves the in-memory `@cN` control
// reference table across calls.
//
// Lifecycle guarantees:
// - Lazy start on first request; never spawned when computer tools are unused.
// - Requests execute serially (desktop mouse/keyboard is inherently single-seat).
// - Idle timeout (default 5 min, unref'd timer) cleanly shuts down the worker.
// - Timeout or crash kills the broken child and fails cleanly; the next call
//   transparently respawns a fresh worker.
// - Process exit hook ensures no orphan Python worker survives app quit.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const CU_WORKER_READY_MARKER = "__CU_READY__";
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 10_000;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;

export interface ComputerWorkerOutcome {
  ok: boolean;
  error?: string;
  notes: string[];
  data?: Record<string, unknown>;
}

export type ComputerWorkerCaller = (
  scriptDir: string,
  op: string,
  args: Record<string, unknown>
) => Promise<ComputerWorkerOutcome>;

interface PendingRequest {
  id: number;
  resolve: (outcome: ComputerWorkerOutcome) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

class PythonWorkerInstance {
  private proc: ChildProcessWithoutNullStreams | undefined;
  private startPromise: Promise<void> | undefined;
  private stdoutBuf = "";
  private stderrTail: string[] = [];
  private nextId = 1;
  private pending: PendingRequest | undefined;
  private queue: Promise<void> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(
    private readonly command: string[],
    private readonly workerPath: string,
    private readonly idleTimeoutMs: number = DEFAULT_IDLE_TIMEOUT_MS
  ) {}

  async call(op: string, args: Record<string, unknown>, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<ComputerWorkerOutcome> {
    if (this.disposed) throw new Error("computer worker has been disposed");
    const run = async (): Promise<ComputerWorkerOutcome> => {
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

  private ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return this.startPromise ?? Promise.resolve();
    }
    this.startPromise = this.spawnProcess();
    return this.startPromise;
  }

  private spawnProcess(): Promise<void> {
    return new Promise((resolveReady, rejectReady) => {
      this.stdoutBuf = "";
      this.stderrTail = [];
      let ready = false;
      const child = spawn(
        this.command[0]!,
        [...this.command.slice(1), "-X", "utf8", "-u", this.workerPath],
        {
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" }
        }
      );
      this.proc = child;
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");

      const startupTimer = setTimeout(() => {
        if (ready) return;
        this.killProcess("computer worker 启动超时");
        rejectReady(new Error("电脑控制常驻进程启动超时"));
      }, DEFAULT_STARTUP_TIMEOUT_MS);
      if (typeof startupTimer.unref === "function") startupTimer.unref();

      const finishReady = (): void => {
        if (ready) return;
        ready = true;
        clearTimeout(startupTimer);
        resolveReady();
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
          if (!ready && line.startsWith(CU_WORKER_READY_MARKER)) {
            finishReady();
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
        const msg = tail || `电脑控制常驻进程意外退出（code=${String(code)}, signal=${String(signal)}）`;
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
    const notes = Array.isArray(parsed.notes) ? (parsed.notes as string[]) : [];
    const data = (parsed.data && typeof parsed.data === "object") ? (parsed.data as Record<string, unknown>) : undefined;
    req.resolve({
      ok: parsed.ok === true,
      error: typeof parsed.error === "string" ? parsed.error : undefined,
      notes,
      data
    });
  }

  private sendRequest(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<ComputerWorkerOutcome> {
    const child = this.proc;
    if (!child || child.killed || child.exitCode !== null) {
      return Promise.reject(new Error("电脑控制常驻进程未运行"));
    }
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (this.pending?.id !== id) return;
        this.pending = undefined;
        this.killProcess(`操作 ${op} 超时（>${timeoutMs}ms）`);
        rejectPromise(new Error(`电脑控制操作 ${op} 超时（>${Math.round(timeoutMs / 1000)}s），已重置后台进程`));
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
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    const pid = child.pid;
    if (process.platform === "win32" && pid && pid > 0) {
      // Windows 下 py.exe 启动器会派生真实的 python.exe 子进程，必须整棵进程树清理。
      try {
        const killer = spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
        killer.on("error", () => undefined);
        killer.unref?.();
      } catch {
        // fallback below
      }
    }
    if (!child.killed && child.exitCode === null) {
      try {
        child.kill(process.platform === "win32" ? undefined : "SIGKILL");
      } catch {
        // ignore
      }
    }
  }

  private gracefulClose(): void {
    this.clearIdleTimer();
    const child = this.proc;
    this.proc = undefined;
    this.startPromise = undefined;
    if (!child || child.killed || child.exitCode !== null) {
      return;
    }
    try {
      child.stdin.write(`${JSON.stringify({ id: 0, op: "shutdown", args: {} })}\n`);
      child.stdin.end();
    } catch {
      this.terminateChild(child);
      this.failPending(new Error("idle shutdown"));
      return;
    }
    const force = setTimeout(() => {
      if (child.exitCode === null && !child.killed) {
        this.terminateChild(child);
      }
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
    this.killProcess("computer worker disposed");
  }
}

const workerPool = new Map<string, PythonWorkerInstance>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const worker of workerPool.values()) {
      worker.dispose();
    }
    workerPool.clear();
  });
}

/** Check if a skill directory ships the persistent `cu_worker.py` entrypoint. */
export function hasPersistentWorkerScript(scriptDir: string): boolean {
  return existsSync(join(scriptDir, "cu_worker.py"));
}

/** Execute one operation through the pooled persistent worker for `scriptDir`. */
export async function callPersistentComputerWorker(
  command: string[],
  scriptDir: string,
  op: string,
  args: Record<string, unknown>,
  options: { timeoutMs?: number; idleTimeoutMs?: number } = {}
): Promise<ComputerWorkerOutcome> {
  installExitHook();
  const workerPath = join(scriptDir, "cu_worker.py");
  const key = `${command.join("\0")}\0${workerPath}`;
  let worker = workerPool.get(key);
  if (!worker) {
    worker = new PythonWorkerInstance(command, workerPath, options.idleTimeoutMs);
    workerPool.set(key, worker);
  }
  return worker.call(op, args, options.timeoutMs);
}

/** Dispose all pooled persistent Python workers (called on shutdown / tests). */
export function disposeComputerWorkers(): void {
  for (const worker of workerPool.values()) {
    worker.dispose();
  }
  workerPool.clear();
}
