import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildGalleryVenvEnv,
  detectPackageSetup,
  GallerySetupRunner,
  resolveGalleryVenvPaths
} from "./gallery-setup-runner.js";
import type { GalleryServiceLauncher, GalleryServiceProcessHandle } from "./gallery-service-runner.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function createFakeProcess(pid: number) {
  let dataListener: ((chunk: string) => void) | undefined;
  let exitListener: ((info: { exitCode?: number | null; error?: string }) => void) | undefined;
  let killed = false;
  const handle: GalleryServiceProcessHandle = {
    pid,
    onData(listener) {
      dataListener = listener;
    },
    onExit(listener) {
      exitListener = listener;
    },
    kill() {
      killed = true;
    }
  };
  return {
    handle,
    emitData: (chunk: string) => dataListener?.(chunk),
    emitExit: (info: { exitCode?: number | null; error?: string }) => exitListener?.(info),
    isKilled: () => killed
  };
}

describe("detectPackageSetup", () => {
  it("检测含非空 dependencies 的 package.json，忽略零依赖项目", () => {
    const zeroDepDir = makeTempDir("setup-node-zero-");
    writeFileSync(join(zeroDepDir, "package.json"), JSON.stringify({ name: "zero", version: "1.0.0" }));
    expect(detectPackageSetup(zeroDepDir)).toBeUndefined();

    const withDepDir = makeTempDir("setup-node-deps-");
    writeFileSync(join(withDepDir, "package.json"), JSON.stringify({ name: "db-tool", dependencies: { mysql2: "^3.0.0" } }));
    expect(detectPackageSetup(withDepDir)).toMatchObject({
      command: "npm install --omit=dev",
      runtime: "node"
    });
  });

  it("检测 requirements.txt 与 pyproject.toml 并默认开启 Python .venv", () => {
    const reqDir = makeTempDir("setup-py-req-");
    writeFileSync(join(reqDir, "requirements.txt"), "# comment\nfastapi>=0.110\nuvicorn\n");
    expect(detectPackageSetup(reqDir)).toMatchObject({
      command: "pip install -r requirements.txt",
      runtime: "python",
      useVenv: true
    });

    const pyprojectDir = makeTempDir("setup-py-proj-");
    writeFileSync(join(pyprojectDir, "pyproject.toml"), "[project]\nname = 'demo'\n");
    expect(detectPackageSetup(pyprojectDir)).toMatchObject({
      command: "pip install .",
      runtime: "python",
      useVenv: true
    });
  });
});

describe("buildGalleryVenvEnv", () => {
  it("仅当 .venv 目录存在时前置 PATH（Windows 兼容 Path 大小写）并注入 VIRTUAL_ENV", () => {
    const appDir = join("D:", "apps", "g-demo");
    expect(buildGalleryVenvEnv(appDir, { Path: "C:\\Windows" }, "win32", () => false)).toEqual({});

    const paths = resolveGalleryVenvPaths(appDir, "win32");
    const winEnv = buildGalleryVenvEnv(appDir, { Path: "C:\\Windows" }, "win32", (p) => p === paths.binDir);
    expect(winEnv.Path).toBe(`${paths.binDir};C:\\Windows`);
    expect(winEnv.VIRTUAL_ENV).toBe(paths.venvDir);
    expect(winEnv.PIDESKTOP_VENV_PYTHON).toBe(paths.pythonExe);

    const posixPaths = resolveGalleryVenvPaths("/opt/apps/g-demo", "linux");
    const posixEnv = buildGalleryVenvEnv("/opt/apps/g-demo", { PATH: "/usr/bin" }, "linux", (p) => p === posixPaths.binDir);
    expect(posixEnv.PATH).toBe(`${posixPaths.binDir}:/usr/bin`);
    expect(posixEnv.VIRTUAL_ENV).toBe(posixPaths.venvDir);
  });
});

describe("GallerySetupRunner", () => {
  it("Python 启用 .venv 时先创建虚拟环境，再带着 .venv PATH 执行 pip install", async () => {
    const launched: Array<{ command: string; cwd: string; env?: Record<string, string> }> = [];
    let venvCreated = false;
    const appDir = join("D:", "apps", "py-db");
    const venvPaths = resolveGalleryVenvPaths(appDir, "win32");
    const launch: GalleryServiceLauncher = (command, cwd, extraEnv) => {
      launched.push({ command, cwd, env: extraEnv });
      const proc = createFakeProcess(100 + launched.length);
      queueMicrotask(() => {
        if (command.includes("venv")) {
          venvCreated = true;
          proc.emitData("created venv\n");
        } else {
          proc.emitData("Successfully installed psycopg\n");
        }
        proc.emitExit({ exitCode: 0 });
      });
      return proc.handle;
    };

    const runner = new GallerySetupRunner({
      launch,
      platform: "win32",
      baseEnv: { Path: "C:\\Python312" },
      exists: (p) => venvCreated && p === venvPaths.binDir,
      progressThrottleMs: 0
    });
    const stages: string[] = [];
    const outcome = await runner.run({
      requestId: "req-1",
      appDir,
      setup: { command: "pip install -r requirements.txt", runtime: "python", useVenv: true },
      onProgress: (u) => stages.push(u.stage)
    });

    expect(outcome.ok).toBe(true);
    expect(launched).toHaveLength(2);
    expect(launched[0]!.command).toBe("python -m venv .venv");
    expect(launched[1]!.command).toBe("pip install -r requirements.txt");
    expect(launched[1]!.env?.VIRTUAL_ENV).toBe(venvPaths.venvDir);
    expect(launched[1]!.env?.Path?.startsWith(`${venvPaths.binDir};`)).toBe(true);
    expect(stages).toContain("creating-venv");
    expect(stages).toContain("installing");
    expect(stages.at(-1)).toBe("done");
  });

  it("安装命令非 0 退出时返回失败信息与日志尾部，支持中途取消并回收进程树", async () => {
    const killedPids: number[] = [];
    const procFail = createFakeProcess(201);
    const runnerFail = new GallerySetupRunner({
      launch: () => {
        queueMicrotask(() => {
          procFail.emitData("npm ERR! 404 Not Found\n");
          procFail.emitExit({ exitCode: 1 });
        });
        return procFail.handle;
      },
      killTree: (pid) => killedPids.push(pid),
      progressThrottleMs: 0
    });
    const failRes = await runnerFail.run({
      requestId: "req-fail",
      appDir: "D:\\apps\\node-fail",
      setup: { command: "npm install --omit=dev", runtime: "node" }
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain("退出码 1");
    expect(failRes.logTail).toContain("404 Not Found");

    // 取消测试
    const procCancel = createFakeProcess(301);
    const runnerCancel = new GallerySetupRunner({
      launch: () => procCancel.handle,
      killTree: (pid) => killedPids.push(pid),
      progressThrottleMs: 0
    });
    const pending = runnerCancel.run({
      requestId: "req-cancel",
      appDir: "D:\\apps\\node-cancel",
      setup: { command: "npm install", runtime: "node" }
    });
    expect(runnerCancel.cancel("req-cancel")).toBe(true);
    procCancel.emitExit({ exitCode: 1 });
    const cancelRes = await pending;
    expect(cancelRes.ok).toBe(false);
    expect(cancelRes.cancelled).toBe(true);
    expect(killedPids).toContain(301);
  });
});
