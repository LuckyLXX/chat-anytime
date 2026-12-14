import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expandGalleryServiceCommand } from "../shared/gallery-command.js";
import {
  GALLERY_SETUP_DEFAULT_TIMEOUT_SEC,
  GALLERY_SETUP_MAX_TIMEOUT_SEC,
  GALLERY_SETUP_MIN_TIMEOUT_SEC,
  type GalleryPackageProgressStage,
  type GalleryWorkSetup
} from "../shared/gallery-package.js";
import { stripAnsi } from "./ansi.js";
import {
  buildGalleryVenvEnv,
  createShellLauncher,
  killProcessTree,
  resolveGalleryVenvPaths,
  type GalleryServiceLauncher,
  type GalleryServiceProcessHandle,
  type GalleryVenvPaths
} from "./gallery-service-runner.js";
export { buildGalleryVenvEnv, resolveGalleryVenvPaths, type GalleryVenvPaths };

/** 依赖安装日志环形缓冲上限（字符）与实时推送尾部上限。 */
export const GALLERY_SETUP_LOG_BUFFER_CHARS = 64_000;
export const GALLERY_SETUP_LOG_TAIL_CHARS = 6_000;
const DEFAULT_PROGRESS_THROTTLE_MS = 250;

export interface GallerySetupProgressUpdate {
  stage: GalleryPackageProgressStage;
  message: string;
  logTail: string;
  elapsedMs: number;
}

export interface GallerySetupRunOutcome {
  ok: boolean;
  error?: string;
  logTail: string;
  exitCode?: number | null;
  elapsedMs: number;
  cancelled?: boolean;
  timedOut?: boolean;
  venvDir?: string;
}

export interface GallerySetupRunnerDeps {
  launch?: GalleryServiceLauncher;
  killTree?(pid: number): void;
  now?(): number;
  platform?: NodeJS.Platform;
  baseEnv?: NodeJS.ProcessEnv;
  exists?(path: string): boolean;
  progressThrottleMs?: number;
}

function tail(text: string, limit: number): string {
  return text.length > limit ? text.slice(text.length - limit) : text;
}

function cleanLogTail(buffer: string, limit = GALLERY_SETUP_LOG_TAIL_CHARS): string {
  return tail(stripAnsi(buffer), limit);
}

/**
 * 自动探测作品目录的依赖安装配置（导出 `.catapp` 预览用）：
 * - 含非空 `dependencies` 的 `package.json` → `npm install --omit=dev`（node）；
 * - 含有效依赖项的 `requirements.txt` → `pip install -r requirements.txt`（python + 独立 `.venv`）；
 * - 含 `pyproject.toml` → `pip install .`（python + 独立 `.venv`）。
 */
export function detectPackageSetup(packageRoot: string): GalleryWorkSetup | undefined {
  const pkgJsonPath = join(packageRoot, "package.json");
  if (existsSync(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
        dependencies?: Record<string, unknown>;
        optionalDependencies?: Record<string, unknown>;
      };
      const depCount = parsed.dependencies && typeof parsed.dependencies === "object" ? Object.keys(parsed.dependencies).length : 0;
      const optCount = parsed.optionalDependencies && typeof parsed.optionalDependencies === "object" ? Object.keys(parsed.optionalDependencies).length : 0;
      if (depCount > 0 || optCount > 0) {
        return {
          command: "npm install --omit=dev",
          runtime: "node",
          timeoutSec: GALLERY_SETUP_DEFAULT_TIMEOUT_SEC
        };
      }
    } catch {
      // package.json 非法时忽略
    }
  }

  const reqPath = join(packageRoot, "requirements.txt");
  if (existsSync(reqPath)) {
    try {
      const lines = readFileSync(reqPath, "utf8")
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => Boolean(line) && !line.startsWith("#"));
      if (lines.length > 0) {
        return {
          command: "pip install -r requirements.txt",
          runtime: "python",
          useVenv: true,
          timeoutSec: GALLERY_SETUP_DEFAULT_TIMEOUT_SEC
        };
      }
    } catch {
      // 忽略读失败
    }
  }

  if (existsSync(join(packageRoot, "pyproject.toml"))) {
    return {
      command: "pip install .",
      runtime: "python",
      useVenv: true,
      timeoutSec: GALLERY_SETUP_DEFAULT_TIMEOUT_SEC
    };
  }

  return undefined;
}

interface ActiveRun {
  cancel(): void;
}

/**
 * `.catapp` 安装期依赖执行器（负责 `npm install` / `pip install` 与 Python 独立 `.venv` 创建）。
 *
 * 复用 `createShellLauncher` 的 Windows GBK/UTF-8 混合解码与 `killProcessTree` 进程树回收，
 * 支持实时日志节流回调、单次超时保护与按 `requestId` 中途取消。
 */
export class GallerySetupRunner {
  private readonly launch: GalleryServiceLauncher;
  private readonly killTree: (pid: number) => void;
  private readonly now: () => number;
  private readonly platform: NodeJS.Platform;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly exists: (path: string) => boolean;
  private readonly progressThrottleMs: number;
  private readonly active = new Map<string, ActiveRun>();
  private disposed = false;

  constructor(deps: GallerySetupRunnerDeps = {}) {
    this.platform = deps.platform ?? process.platform;
    this.baseEnv = deps.baseEnv ?? process.env;
    this.launch = deps.launch ?? createShellLauncher({ platform: this.platform, env: this.baseEnv });
    this.killTree = deps.killTree ?? ((pid) => killProcessTree(pid, this.platform));
    this.now = deps.now ?? (() => Date.now());
    this.exists = deps.exists ?? existsSync;
    this.progressThrottleMs = deps.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
  }

  /** 中途取消指定安装任务（立即结束整棵子进程树）。 */
  cancel(requestId: string): boolean {
    const entry = this.active.get(requestId);
    if (!entry) return false;
    entry.cancel();
    return true;
  }

  /** 应用退出时回收全部正在执行的依赖安装进程树。 */
  dispose(): void {
    this.disposed = true;
    for (const entry of [...this.active.values()]) {
      entry.cancel();
    }
    this.active.clear();
  }

  /** 顺序执行依赖安装（若为 Python 且启用 `.venv`，先创建虚拟环境再在其中执行安装命令）。 */
  async run(input: {
    requestId: string;
    appDir: string;
    setup: GalleryWorkSetup;
    onProgress?(update: GallerySetupProgressUpdate): void;
  }): Promise<GallerySetupRunOutcome> {
    if (this.disposed) {
      return { ok: false, error: "应用正在退出，已中止依赖安装", logTail: "", elapsedMs: 0, cancelled: true };
    }
    const startedAt = this.now();
    const timeoutSec = Math.min(
      GALLERY_SETUP_MAX_TIMEOUT_SEC,
      Math.max(GALLERY_SETUP_MIN_TIMEOUT_SEC, Math.round(input.setup.timeoutSec ?? GALLERY_SETUP_DEFAULT_TIMEOUT_SEC))
    );
    const deadlineAt = startedAt + timeoutSec * 1000;
    const appDir = resolve(input.appDir);
    let buffer = "";
    let cancelled = false;
    let timedOut = false;
    let currentHandle: GalleryServiceProcessHandle | undefined;
    let lastEmitAt = 0;

    const appendLog = (chunk: string): void => {
      if (!chunk) return;
      buffer += chunk;
      if (buffer.length > GALLERY_SETUP_LOG_BUFFER_CHARS) {
        buffer = buffer.slice(buffer.length - GALLERY_SETUP_LOG_BUFFER_CHARS);
      }
    };

    const emitProgress = (stage: GalleryPackageProgressStage, message: string, force = false): void => {
      if (!input.onProgress) return;
      const now = this.now();
      if (!force && this.progressThrottleMs > 0 && now - lastEmitAt < this.progressThrottleMs) return;
      lastEmitAt = now;
      input.onProgress({
        stage,
        message,
        logTail: cleanLogTail(buffer),
        elapsedMs: Math.max(0, now - startedAt)
      });
    };

    const killCurrent = (): void => {
      const handle = currentHandle;
      if (!handle) return;
      if (handle.pid) {
        try {
          this.killTree(handle.pid);
        } catch {
          // 进程树终止失败时回落单进程 kill
        }
      }
      try {
        handle.kill();
      } catch {
        // ignore
      }
    };

    const cancelRun = (): void => {
      if (cancelled) return;
      cancelled = true;
      killCurrent();
    };

    this.active.set(input.requestId, { cancel: cancelRun });

    const runStep = (
      command: string,
      stage: GalleryPackageProgressStage,
      stageMessage: string,
      extraEnv: Record<string, string>
    ): Promise<{ ok: boolean; exitCode?: number | null; error?: string }> => {
      return new Promise((resolveStep) => {
        if (cancelled) {
          resolveStep({ ok: false, error: "已取消依赖安装" });
          return;
        }
        const remainingMs = deadlineAt - this.now();
        if (remainingMs <= 0) {
          timedOut = true;
          resolveStep({ ok: false, error: `依赖安装超时（超过 ${timeoutSec} 秒）` });
          return;
        }
        appendLog(`$ ${command}\n`);
        emitProgress(stage, stageMessage, true);
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (res: { ok: boolean; exitCode?: number | null; error?: string }): void => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          currentHandle = undefined;
          resolveStep(res);
        };
        let handle: GalleryServiceProcessHandle;
        try {
          handle = this.launch(command, appDir, extraEnv);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          appendLog(`[启动失败] ${msg}\n`);
          finish({ ok: false, error: `无法启动安装命令：${msg}` });
          return;
        }
        currentHandle = handle;
        timer = setTimeout(() => {
          timedOut = true;
          appendLog(`\n[超时] 依赖安装超过 ${timeoutSec} 秒，正在终止进程…\n`);
          killCurrent();
          finish({ ok: false, error: `依赖安装超时（超过 ${timeoutSec} 秒）` });
        }, remainingMs);
        timer.unref?.();

        handle.onData((chunk) => {
          appendLog(chunk);
          emitProgress(stage, stageMessage, false);
        });
        handle.onExit((info) => {
          if (cancelled) {
            finish({ ok: false, exitCode: info.exitCode, error: "用户已取消依赖安装" });
            return;
          }
          if (timedOut) {
            finish({ ok: false, exitCode: info.exitCode, error: `依赖安装超时（超过 ${timeoutSec} 秒）` });
            return;
          }
          if (info.error) {
            appendLog(`[进程错误] ${info.error}\n`);
            finish({ ok: false, exitCode: info.exitCode, error: `安装命令启动失败：${info.error}` });
            return;
          }
          if (info.exitCode === 0) {
            finish({ ok: true, exitCode: 0 });
            return;
          }
          finish({
            ok: false,
            exitCode: info.exitCode,
            error: `安装命令执行失败（退出码 ${info.exitCode ?? "未知"}）`
          });
        });
      });
    };

    try {
      const baseExtraEnv: Record<string, string> = {
        PIDESKTOP_APP_DIR: appDir,
        PIDESKTOP_SERVICE_CWD: appDir
      };
      const useVenv = input.setup.runtime === "python" && input.setup.useVenv !== false;
      const venvPaths = resolveGalleryVenvPaths(appDir, this.platform);

      if (useVenv && !this.exists(venvPaths.binDir)) {
        const venvCmd = this.platform === "win32"
          ? "python -m venv .venv"
          : "python3 -m venv .venv || python -m venv .venv";
        const venvRes = await runStep(venvCmd, "creating-venv", "正在创建独立 Python 虚拟环境（.venv）…", baseExtraEnv);
        if (!venvRes.ok) {
          const error = cancelled
            ? "已取消依赖安装"
            : timedOut
              ? venvRes.error ?? `创建 Python 虚拟环境超时（超过 ${timeoutSec} 秒）`
              : `创建 Python 虚拟环境失败（请确认本机已安装 Python 3 并已加入 PATH）：${venvRes.error ?? "未知错误"}`;
          emitProgress("failed", error, true);
          return {
            ok: false,
            error,
            logTail: cleanLogTail(buffer),
            exitCode: venvRes.exitCode,
            elapsedMs: Math.max(0, this.now() - startedAt),
            ...(cancelled ? { cancelled: true } : {}),
            ...(timedOut ? { timedOut: true } : {})
          };
        }
      }

      const venvEnv = useVenv
        ? buildGalleryVenvEnv(appDir, this.baseEnv, this.platform, this.exists)
        : {};
      const expandedCommand = expandGalleryServiceCommand(input.setup.command, {
        appDir,
        cwd: appDir,
        platform: this.platform
      });
      const installRes = await runStep(
        expandedCommand,
        "installing",
        `正在安装依赖：${input.setup.command}`,
        { ...baseExtraEnv, ...venvEnv }
      );
      if (!installRes.ok) {
        const error = cancelled
          ? "已取消依赖安装"
          : timedOut
            ? installRes.error ?? `依赖安装超时（超过 ${timeoutSec} 秒）`
            : `${installRes.error ?? "依赖安装失败"}（命令：${input.setup.command}）`;
        emitProgress("failed", error, true);
        return {
          ok: false,
          error,
          logTail: cleanLogTail(buffer),
          exitCode: installRes.exitCode,
          elapsedMs: Math.max(0, this.now() - startedAt),
          ...(cancelled ? { cancelled: true } : {}),
          ...(timedOut ? { timedOut: true } : {})
        };
      }

      emitProgress("done", "依赖安装完成", true);
      return {
        ok: true,
        logTail: cleanLogTail(buffer),
        exitCode: 0,
        elapsedMs: Math.max(0, this.now() - startedAt),
        ...(useVenv ? { venvDir: venvPaths.venvDir } : {})
      };
    } finally {
      this.active.delete(input.requestId);
    }
  }
}
