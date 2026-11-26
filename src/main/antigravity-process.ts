/**
 * Antigravity CLI（`agy acp`）的**进程监管**（主进程侧）。
 *
 * 与 `codex-process.ts` 同构的三条硬约束：
 * 1. **只拉起本机 Antigravity CLI 可执行文件**：路径必须是绝对路径、basename 必须是 `agy`
 *    （Windows 允许 `agy.exe`，POSIX 允许无扩展名的 `agy`），参数只能是受白名单约束的
 *    `acp`（固定绝不放行 `--dangerously-skip-permissions`）或 `--version`。任务正文
 *    一律走 stdin 的 JSON-RPC NDJSON 帧，绝不拼进命令行。
 * 2. **只有 stdio**：三个管道（stdin/stdout/stderr），不经 shell，不监听端口。
 * 3. **按运行句柄隔离**：每次启动一个 handle，停止/退出后迟到的事件一律丢弃；
 *    每次 utility 重启都换一个 supervisor 实例，应用退出/utility 崩溃时回收整棵进程树。
 */

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { extname, isAbsolute } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AntigravityProcessEvent, AntigravityProcessStartOptions } from "../shared/protocol.js";
import { killProcessTree } from "./gallery-service-runner.js";

/** 同时在跑的 Antigravity CLI 进程上限（团队成员 + delegate_agent 共享）。 */
export const MAX_ANTIGRAVITY_PROCESSES = 8;
/** 单帧 stdin 上限（一次写入的 NDJSON 文本）。 */
export const ANTIGRAVITY_MAX_STDIN_FRAME_CHARS = 8 * 1024 * 1024;
/** stderr 只留尾部（诊断用，不参与协议）。 */
export const ANTIGRAVITY_STDERR_TAIL_CHARS = 8_000;
const HANDLE_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/u;
const MAX_ARG_CHARS = 4_096;
const MAX_ARGS = 16;

export interface AntigravityExecutableDeps {
  platform?: NodeJS.Platform;
  fileExists?: (path: string) => boolean;
  isFile?: (path: string) => boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultIsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** handle 必须是 utility 分配的短标识；不合规直接拒绝。 */
export function normalizeAntigravityProcessHandle(value: unknown): string {
  const handle = typeof value === "string" ? value.trim() : "";
  if (!handle || !HANDLE_PATTERN.test(handle)) throw new Error("Antigravity 进程句柄非法");
  return handle;
}

/** 允许传给 `agy acp` 的无值开关白名单（严禁 `--dangerously-skip-permissions`）。 */
const ALLOWED_ACP_FLAGS = new Set([
  "--stdio",
  "--sandbox",
  "--include-default-customizations=false",
  "--disable-telemetry"
]);

/**
 * 参数白名单：首项只能是 `acp` 或 `--version`。
 * 显式禁止 `--dangerously-skip-permissions` 与任何未审查的外部扩展参数。
 */
export function validateAntigravityArgs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("Antigravity 启动参数不能为空");
  if (value.length > MAX_ARGS) throw new Error("Antigravity 启动参数过多");
  const args: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new Error("Antigravity 启动参数必须是字符串");
    if (!item || item.length > MAX_ARG_CHARS || item.includes("\u0000")) throw new Error("Antigravity 启动参数非法");
    args.push(item);
  }
  const [head, ...rest] = args as [string, ...string[]];
  if (head === "--version") {
    if (rest.length > 0) throw new Error("Antigravity 版本探测只接受 `--version`");
    return args;
  }
  if (head !== "acp") throw new Error("只允许启动 Antigravity CLI 的 `acp` 服务（或 `--version` 探测）");
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index]!;
    if (flag === "--dangerously-skip-permissions") {
      throw new Error("严禁向 Antigravity CLI 传入 `--dangerously-skip-permissions`");
    }
    if (ALLOWED_ACP_FLAGS.has(flag)) continue;
    if (flag === "--include-default-customizations") {
      const next = rest[index + 1];
      if (next !== "false") throw new Error("`--include-default-customizations` 只允许设为 `false`");
      index += 1;
      continue;
    }
    if (flag === "--log-file") {
      const logPath = rest[index + 1];
      if (!logPath || !isAbsolute(logPath)) throw new Error("`--log-file` 必须提供绝对路径");
      index += 1;
      continue;
    }
    throw new Error(`不支持的 Antigravity 启动参数：${flag}`);
  }
  return args;
}

/**
 * 可执行文件校验：绝对路径 + basename 是 `agy` + 真实存在。
 * 官方 Windows 安装是原生二进制 `agy.exe`（位于 `%LOCALAPPDATA%\agy\bin\agy.exe`），
 * 不经过 cmd.exe 或 PowerShell shim。
 */
export function validateAntigravityExecutable(value: unknown, deps: AntigravityExecutableDeps = {}): string {
  const platform = deps.platform ?? process.platform;
  const isFile = deps.isFile ?? defaultIsFile;
  const exists = deps.fileExists ?? existsSync;
  const executable = typeof value === "string" ? value.trim() : "";
  if (!executable) throw new Error("Antigravity 可执行文件路径为空");
  if (executable.length > 4_096 || executable.includes("\u0000")) throw new Error("Antigravity 可执行文件路径非法");
  if (!isAbsolute(executable)) throw new Error(`Antigravity 可执行文件必须是绝对路径：${executable}`);
  const extension = extname(executable).toLowerCase();
  const stem = extension ? executable.slice(0, -extension.length) : executable;
  const base = stem.replace(/^.*[\\/]/u, "").toLowerCase();
  if (extension === ".ps1" || extension === ".cmd" || extension === ".bat") {
    throw new Error(`不支持脚本 shim（${extension}）：请选择原生 agy.exe 可执行文件`);
  }
  const allowedExtension = platform === "win32" ? [".exe"] : [""];
  if (!allowedExtension.includes(extension)) {
    throw new Error(
      platform === "win32"
        ? `只支持 Antigravity 本地可执行文件（agy.exe）：${executable}`
        : `只支持 Antigravity 本地可执行文件（无扩展名的 agy 入口）：${executable}`
    );
  }
  if (base !== "agy") throw new Error(`只支持 Antigravity 本地可执行文件（文件名必须是 agy）：${executable}`);
  if (!exists(executable) || !isFile(executable)) throw new Error(`找不到 Antigravity 可执行文件（或它不是普通文件）：${executable}`);
  if (platform !== "win32") {
    try {
      if ((statSync(executable).mode & 0o111) === 0) throw new Error(`Antigravity 入口没有执行权限（chmod +x）：${executable}`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Antigravity 入口没有执行权限")) throw error;
    }
  }
  return executable;
}

export interface AntigravityLaunchResolution {
  file: string;
  args: string[];
  env: Record<string, string>;
}

/** 构造无 shell 的 spawn 目标。 */
export function resolveAntigravityLaunch(executable: string, args: string[]): AntigravityLaunchResolution {
  return { file: executable, args, env: {} };
}

/** 子进程的最小形状（单测可注入 fake，不必真起进程）。 */
export interface AntigravityChildProcess {
  pid?: number;
  stdin: {
    write(data: string, callback?: (error?: Error | null) => void): boolean;
    on?(event: "error", listener: (error: Error) => void): unknown;
  } | null;
  stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  on(event: "spawn", listener: () => void): unknown;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface AntigravityProcessSupervisorOptions {
  onEvent(handle: string, event: AntigravityProcessEvent): void;
  platform?: NodeJS.Platform;
  maxProcesses?: number;
  stderrTailChars?: number;
  spawnProcess?: (launch: AntigravityLaunchResolution, cwd: string) => AntigravityChildProcess;
  killTree?: (pid: number) => void;
  validateExecutable?: (executable: unknown) => string;
}

interface ProcessEntry {
  handle: string;
  child: AntigravityChildProcess;
  pid?: number;
  stopping: boolean;
  settled: boolean;
  killOnSpawn: boolean;
}

/** 一个 utility 实例的 Antigravity CLI 进程监管表。 */
export class AntigravityProcessSupervisor {
  private readonly processes = new Map<string, ProcessEntry>();
  private readonly onEvent: (handle: string, event: AntigravityProcessEvent) => void;
  private readonly platform: NodeJS.Platform;
  private readonly maxProcesses: number;
  private readonly stderrTailChars: number;
  private readonly spawnProcess: (launch: AntigravityLaunchResolution, cwd: string) => AntigravityChildProcess;
  private readonly killTree: (pid: number) => void;
  private readonly validateExecutable: (executable: unknown) => string;
  private disposed = false;

  constructor(options: AntigravityProcessSupervisorOptions) {
    this.onEvent = options.onEvent;
    this.platform = options.platform ?? process.platform;
    this.maxProcesses = options.maxProcesses ?? MAX_ANTIGRAVITY_PROCESSES;
    this.stderrTailChars = options.stderrTailChars ?? ANTIGRAVITY_STDERR_TAIL_CHARS;
    this.spawnProcess = options.spawnProcess ?? ((launch, cwd) => spawn(launch.file, launch.args, {
      cwd,
      env: { ...process.env, ...launch.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: this.platform !== "win32"
    }) as unknown as AntigravityChildProcess);
    this.killTree = options.killTree ?? ((pid) => killProcessTree(pid, this.platform));
    this.validateExecutable = options.validateExecutable ?? ((executable) => validateAntigravityExecutable(executable, { platform: this.platform }));
  }

  size(): number {
    return this.processes.size;
  }

  async start(handle: string, options: unknown): Promise<{ pid?: number }> {
    if (this.disposed) throw new Error("Antigravity 进程监管已关闭（运行时正在退出）");
    const key = normalizeAntigravityProcessHandle(handle);
    if (this.processes.has(key)) throw new Error(`Antigravity 进程句柄重复：${key}`);
    if (this.processes.size >= this.maxProcesses) throw new Error(`同时运行的 Antigravity 进程已达上限 ${this.maxProcesses}`);
    const request = options as Partial<AntigravityProcessStartOptions> | undefined;
    const executable = this.validateExecutable(request?.executable);
    const args = validateAntigravityArgs(request?.args);
    const cwd = typeof request?.cwd === "string" ? request.cwd.trim() : "";
    if (!cwd || !isAbsolute(cwd) || cwd.includes("\u0000")) throw new Error(`Antigravity 工作目录必须是绝对路径：${cwd || "（空）"}`);
    const launch = resolveAntigravityLaunch(executable, args);
    let child: AntigravityChildProcess;
    try {
      child = this.spawnProcess(launch, cwd);
    } catch (error) {
      throw new Error(`Antigravity 进程启动失败：${errorText(error)}`);
    }
    const entry: ProcessEntry = { handle: key, child, pid: child.pid, stopping: false, settled: false, killOnSpawn: false };
    this.processes.set(key, entry);
    this.attach(entry);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => finish(undefined), 5_000);
      timer.unref?.();
      const finish = (error: Error | undefined): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      (child as unknown as { on(event: string, listener: (...args: unknown[]) => void): void }).on("spawn", () => finish(undefined));
      (child as unknown as { on(event: string, listener: (...args: unknown[]) => void): void }).on("error", (error: unknown) => finish(error instanceof Error ? error : new Error(String(error))));
      setImmediate(() => { if (entry.pid !== undefined) finish(undefined); });
    }).catch((error: unknown) => {
      this.settle(entry, { code: null, error: errorText(error) });
      throw new Error(`Antigravity 进程启动失败：${errorText(error)}`);
    });
    if (this.disposed) {
      this.terminate(entry);
      throw new Error("Antigravity 进程监管已关闭（运行时正在退出）");
    }
    return entry.pid === undefined ? {} : { pid: entry.pid };
  }

  write(handle: string, data: unknown): void {
    const entry = this.processes.get(normalizeAntigravityProcessHandle(handle));
    if (!entry || entry.stopping || entry.settled) return;
    const text = typeof data === "string" ? data : "";
    if (!text) return;
    if (text.length > ANTIGRAVITY_MAX_STDIN_FRAME_CHARS) {
      this.emit(entry, { kind: "stderr", text: `写入被拒绝：单帧超过 ${ANTIGRAVITY_MAX_STDIN_FRAME_CHARS} 字符` });
      return;
    }
    const stdin = entry.child.stdin;
    if (!stdin) return;
    try {
      stdin.write(text, (error?: Error | null) => {
        if (error) this.emit(entry, { kind: "stderr", text: `写入 Antigravity stdin 失败：${errorText(error)}` });
      });
    } catch (error) {
      this.emit(entry, { kind: "stderr", text: `写入 Antigravity stdin 失败：${errorText(error)}` });
    }
  }

  stop(handle: string, _reason?: string): void {
    const entry = this.processes.get(normalizeAntigravityProcessHandle(handle));
    if (!entry) return;
    entry.stopping = true;
    this.terminate(entry);
  }

  shutdown(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of [...this.processes.values()]) {
      entry.stopping = true;
      this.terminate(entry);
      entry.settled = true;
      this.processes.delete(entry.handle);
    }
  }

  private attach(entry: ProcessEntry): void {
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let stderrTail = "";
    try {
      entry.child.stdin?.on?.("error", (error) => {
        this.emit(entry, { kind: "stderr", text: `Antigravity stdin 出错：${errorText(error)}` });
      });
    } catch {
      // 测试替身可能没有 on
    }
    entry.child.stdout?.on("data", (chunk) => {
      const text = typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);
      if (text) this.emit(entry, { kind: "stdout", text });
    });
    entry.child.stderr?.on("data", (chunk) => {
      const text = typeof chunk === "string" ? chunk : stderrDecoder.write(chunk);
      if (!text) return;
      stderrTail = (stderrTail + text).slice(-this.stderrTailChars);
      this.emit(entry, { kind: "stderr", text });
    });
    entry.child.on("exit", (code, signal) => {
      const restOut = stdoutDecoder.end();
      if (restOut) this.emit(entry, { kind: "stdout", text: restOut });
      const restErr = stderrDecoder.end();
      if (restErr) stderrTail = (stderrTail + restErr).slice(-this.stderrTailChars);
      this.settle(entry, {
        code: typeof code === "number" ? code : null,
        ...(signal ? { signal } : {}),
        ...(entry.stopping ? {} : stderrTail ? { error: stderrTail.trim().slice(-600) } : {})
      });
    });
    entry.child.on("error", (error) => {
      this.settle(entry, { code: null, error: errorText(error) });
    });
    (entry.child as unknown as { on(event: string, listener: (...args: unknown[]) => void): void }).on("spawn", () => {
      if (entry.pid === undefined) entry.pid = entry.child.pid;
      if (entry.killOnSpawn) this.terminate(entry);
    });
  }

  private terminate(entry: ProcessEntry): void {
    const pid = entry.pid;
    if (pid === undefined) {
      entry.killOnSpawn = true;
      return;
    }
    try {
      this.killTree(pid);
    } catch {
      // 进程已退出
    }
  }

  private settle(entry: ProcessEntry, info: { code: number | null; signal?: string; error?: string }): void {
    if (entry.settled) return;
    entry.settled = true;
    if (this.processes.get(entry.handle) === entry) this.processes.delete(entry.handle);
    if (this.disposed) return;
    this.emit(entry, {
      kind: "exit",
      code: info.code,
      ...(info.signal ? { signal: info.signal } : {}),
      ...(info.error ? { error: info.error } : {})
    });
  }

  private emit(entry: ProcessEntry, event: AntigravityProcessEvent): void {
    if (this.disposed) return;
    try {
      this.onEvent(entry.handle, event);
    } catch {
      // 转发失败不影响进程监管本身
    }
  }
}
