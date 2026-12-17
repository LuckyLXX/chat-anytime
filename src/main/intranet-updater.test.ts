import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  normalizeIntranetUpdateSettings,
  resolveAutoCheckIntervalMs,
  type IntranetUpdateSettings,
  type IntranetUpdateState,
  type RuntimePackRuntimeBridge
} from "../shared/intranet-update.js";
import {
  buildNsisUpgradeArgs,
  IntranetUpdaterController,
  type PendingAppInstallerLaunch
} from "./intranet-updater.js";
import type { FetchLike } from "./pkgstore-client.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-updater-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function writeFakeRuntimeTree(root: string, version: string): void {
  mkdirSync(join(root, "git", "cmd"), { recursive: true });
  mkdirSync(join(root, "git", "usr", "bin"), { recursive: true });
  mkdirSync(join(root, "python"), { recursive: true });
  mkdirSync(join(root, "node"), { recursive: true });
  writeFileSync(join(root, "git", "cmd", "git.exe"), "stub");
  writeFileSync(join(root, "git", "usr", "bin", "bash.exe"), "stub");
  writeFileSync(join(root, "python", "python.exe"), "stub");
  writeFileSync(join(root, "node", "node.exe"), "stub");
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      packVersion: version,
      platform: "win32",
      arch: "x64",
      components: {
        git: { version: "2.49.0", pathEntries: ["git/cmd", "git/usr/bin"], bash: "git/usr/bin/bash.exe" },
        python: { version: "3.12.10", pathEntries: ["python"], executable: "python/python.exe", computerUseReady: true },
        node: { version: "22.19.0", pathEntries: ["node"], executable: "node/node.exe" }
      }
    }),
    "utf8"
  );
}

describe("IntranetUpdaterController", () => {
  it("检查 PkgStore、下载校验主程序安装包并在安装时调度 NSIS 静默升级参数", async () => {
    const dir = makeTempDir();
    const exeBytes = Buffer.concat([Buffer.from("MZ"), Buffer.from("fake-nsis-payload-3.4.0")]);
    const exeSha = sha256(exeBytes);
    const rtBytes = Buffer.from("fake-runtime-zip-bytes");
    const rtSha = sha256(rtBytes);

    let config: IntranetUpdateSettings | undefined = { baseUrl: "http://10.0.0.9:9000", runtimeInstallDir: join(dir, "rt") };
    const pushed: IntranetUpdateState[] = [];
    const bridges: RuntimePackRuntimeBridge[] = [];
    const scheduled: PendingAppInstallerLaunch[] = [];
    const env: NodeJS.ProcessEnv = { Path: "C:\\Windows\\System32" };

    const fetchImpl: FetchLike = async (url) => {
      const target = String(url);
      if (target.endsWith("/api/list")) {
        return new Response(
          JSON.stringify({
            ok: true,
            count: 2,
            total_size: exeBytes.byteLength + rtBytes.byteLength,
            categories: ["客户端", "运行环境"],
            items: [
              {
                id: "app340",
                name: "ChatAnyTime Setup 3.4.0.exe",
                size: exeBytes.byteLength,
                sha256: exeSha,
                category: "客户端",
                app: "ChatAnyTime",
                version: "3.4.0",
                note: "内网更新与运行时包上线",
                uploaded_at: "2026-12-15T10:00:00Z"
              },
              {
                id: "rt100",
                name: "chatanytime-runtime-win-x64-1.0.0.zip",
                size: rtBytes.byteLength,
                sha256: rtSha,
                category: "运行环境",
                app: "ChatAnyTime-Runtime",
                version: "1.0.0",
                note: "MinGit + Python 3.12 + Node 22",
                uploaded_at: "2026-12-15T10:00:00Z"
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (target.endsWith("/api/download/app340")) {
        return new Response(exeBytes, { status: 200, headers: { "Content-Length": String(exeBytes.byteLength) } });
      }
      if (target.endsWith("/api/download/rt100")) {
        return new Response(rtBytes, { status: 200, headers: { "Content-Length": String(rtBytes.byteLength) } });
      }
      return new Response("not found", { status: 404 });
    };

    const controller = new IntranetUpdaterController({
      appVersion: "3.3.0",
      userDataDir: join(dir, "userData"),
      platform: "win32",
      arch: "x64",
      targetEnv: env,
      getConfig: () => config,
      saveConfig: (next) => { config = next; },
      pushState: (state) => { pushed.push(state); },
      onRuntimeBridgeChanged: (bridge) => { bridges.push(bridge); },
      scheduleInstallOnQuit: (plan) => { scheduled.push(plan); },
      fetchImpl,
      probeRunner: async () => ({ ok: false, stdout: "", stderr: "" }),
      listZipEntries: async () => ["manifest.json", "git/cmd/git.exe", "python/python.exe", "node/node.exe"],
      extractZip: async (_src, dst) => writeFakeRuntimeTree(dst, "1.0.0")
    });

    controller.activateOnStartup();
    await controller.checkForUpdates();

    const afterCheck = controller.getState();
    expect(afterCheck.app.hasUpdate).toBe(true);
    expect(afterCheck.app.latest?.version).toBe("3.4.0");
    expect(afterCheck.runtime.hasUpdate).toBe(true);
    expect(afterCheck.runtime.latest?.version).toBe("1.0.0");

    // 1. 下载并安装运行时扩展包：热更新 PATH + 通知 utility
    await controller.downloadAndInstallRuntimePack();
    expect(controller.getState().runtime.env.activeVersion).toBe("1.0.0");
    expect(controller.getState().runtime.hasUpdate).toBe(false);
    expect(bridges.length).toBeGreaterThanOrEqual(1);
    expect(bridges.at(-1)?.fallbackBashPath).toContain("bash.exe");
    expect(bridges.at(-1)?.bundledPythonPath).toContain("python.exe");
    expect(env.Path?.startsWith("C:\\Windows\\System32;")).toBe(true);

    // 2. 下载主程序安装包并调度静默升级
    await controller.downloadAppUpdate();
    const afterDl = controller.getState();
    expect(afterDl.app.status).toBe("ready");
    expect(afterDl.app.readyFilePath && existsSync(afterDl.app.readyFilePath)).toBe(true);

    await controller.installAppUpdate(true);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.args).toEqual(buildNsisUpgradeArgs(true));
    expect(scheduled[0]?.args).toEqual(["--updated", "/S", "--force-run"]);
    expect(scheduled[0]?.version).toBe("3.4.0");

    controller.dispose();
  });

  it("拦截非 PE 头的伪造安装包文件", async () => {
    const dir = makeTempDir();
    const badHtml = Buffer.from("<html>not an exe</html>");
    const badSha = sha256(badHtml);
    let config: IntranetUpdateSettings | undefined = { baseUrl: "http://10.0.0.9:9000" };

    const fetchImpl: FetchLike = async (url) => {
      if (String(url).endsWith("/api/list")) {
        return new Response(
          JSON.stringify({
            ok: true,
            items: [{ id: "bad", name: "ChatAnyTime Setup 3.4.0.exe", size: badHtml.byteLength, sha256: badSha, category: "", app: "ChatAnyTime", version: "3.4.0", note: "" }]
          }),
          { status: 200 }
        );
      }
      return new Response(badHtml, { status: 200 });
    };

    const controller = new IntranetUpdaterController({
      appVersion: "3.3.0",
      userDataDir: join(dir, "ud"),
      platform: "win32",
      arch: "x64",
      targetEnv: { Path: "" },
      getConfig: () => config,
      saveConfig: (next) => { config = next; },
      pushState: () => {},
      onRuntimeBridgeChanged: () => {},
      scheduleInstallOnQuit: () => {},
      fetchImpl,
      probeRunner: async () => ({ ok: false, stdout: "", stderr: "" })
    });

    await controller.checkForUpdates();
    await controller.downloadAppUpdate();
    expect(controller.getState().app.status).toBe("error");
    expect(controller.getState().app.error).toContain("PE 头");
    controller.dispose();
  });

  it("PkgStore 同版本覆盖重传（SHA256 变化）后再次检查更新会失效旧的 ready 态", async () => {
    const dir = makeTempDir();
    const v1 = Buffer.concat([Buffer.from("MZ"), Buffer.from("build-1")]);
    const v2 = Buffer.concat([Buffer.from("MZ"), Buffer.from("build-2-fixed")]);
    let currentBytes = v1;
    let config: IntranetUpdateSettings | undefined = { baseUrl: "http://12.103.29.132:9000" };

    const fetchImpl: FetchLike = async (url) => {
      if (String(url).endsWith("/api/list")) {
        return new Response(
          JSON.stringify({
            ok: true,
            items: [{
              id: "sameid123456",
              name: "ChatAnyTime Setup 3.4.0.exe",
              size: currentBytes.byteLength,
              sha256: sha256(currentBytes),
              category: "桌面客户端",
              app: "ChatAnyTime Setup",
              version: "3.4.0",
              note: "覆盖修复",
              uploaded_at: "2026-12-15 12:30:00"
            }]
          }),
          { status: 200 }
        );
      }
      return new Response(currentBytes, { status: 200, headers: { "Content-Length": String(currentBytes.byteLength) } });
    };

    const controller = new IntranetUpdaterController({
      appVersion: "3.3.0",
      userDataDir: join(dir, "ud"),
      platform: "win32",
      arch: "x64",
      targetEnv: { Path: "" },
      getConfig: () => config,
      saveConfig: (next) => { config = next; },
      pushState: () => {},
      onRuntimeBridgeChanged: () => {},
      scheduleInstallOnQuit: () => {},
      fetchImpl,
      probeRunner: async () => ({ ok: false, stdout: "", stderr: "" })
    });

    await controller.checkForUpdates();
    await controller.downloadAppUpdate();
    expect(controller.getState().app.status).toBe("ready");

    // 模拟 PkgStore 同名同版本覆盖（id 不变、sha256/size 变化）
    currentBytes = v2;
    await controller.checkForUpdates();
    expect(controller.getState().app.status).toBe("idle");
    expect(controller.getState().app.readyFilePath).toBeUndefined();
    controller.dispose();
  });

  it("PkgStore 提供拆分子包时，只缺 Python 则仅下载 Python 子包并支持按组件独立移除", async () => {
    const dir = makeTempDir();
    const sysBin = join(dir, "sys-bin");
    mkdirSync(sysBin, { recursive: true });
    writeFileSync(join(sysBin, "git.exe"), "stub");
    writeFileSync(join(sysBin, "bash.exe"), "stub");
    writeFileSync(join(sysBin, "node.exe"), "stub");
    writeFileSync(join(sysBin, "npm.cmd"), "stub");

    const gitBytes = Buffer.from("git-pack-bytes");
    const pyBytes = Buffer.from("py-pack-bytes");
    const nodeBytes = Buffer.from("node-pack-bytes");
    const downloadedUrls: string[] = [];
    let config: IntranetUpdateSettings | undefined = { baseUrl: "http://10.0.0.9:9000", runtimeInstallDir: join(dir, "rt") };
    const env: NodeJS.ProcessEnv = { Path: sysBin };

    const fetchImpl: FetchLike = async (url) => {
      const target = String(url);
      if (target.endsWith("/api/list")) {
        return new Response(
          JSON.stringify({
            ok: true,
            items: [
              { id: "git1", name: "chatanytime-runtime-git-win-x64-1.0.1.zip", size: gitBytes.byteLength, sha256: sha256(gitBytes), category: "运行环境", app: "ChatAnyTime-Runtime-Git", version: "1.0.1", note: "" },
              { id: "py1", name: "chatanytime-runtime-python-win-x64-1.0.1.zip", size: pyBytes.byteLength, sha256: sha256(pyBytes), category: "运行环境", app: "ChatAnyTime-Runtime-Python", version: "1.0.1", note: "" },
              { id: "node1", name: "chatanytime-runtime-node-win-x64-1.0.1.zip", size: nodeBytes.byteLength, sha256: sha256(nodeBytes), category: "运行环境", app: "ChatAnyTime-Runtime-Node", version: "1.0.1", note: "" }
            ]
          }),
          { status: 200 }
        );
      }
      downloadedUrls.push(target);
      if (target.endsWith("/api/download/py1")) {
        return new Response(pyBytes, { status: 200, headers: { "Content-Length": String(pyBytes.byteLength) } });
      }
      return new Response("unexpected", { status: 404 });
    };

    const pushedStates: IntranetUpdateState[] = [];
    let onNextPush: (() => void) | undefined;
    const waitForPush = (): Promise<void> => new Promise((resolve) => { onNextPush = resolve; });

    const controller = new IntranetUpdaterController({
      appVersion: "3.4.1",
      userDataDir: join(dir, "ud"),
      platform: "win32",
      arch: "x64",
      targetEnv: env,
      getConfig: () => config,
      saveConfig: (next) => { config = next; },
      pushState: (st) => {
        pushedStates.push(st);
        const cb = onNextPush;
        onNextPush = undefined;
        cb?.();
      },
      onRuntimeBridgeChanged: () => {},
      scheduleInstallOnQuit: () => {},
      fetchImpl,
      probeRunner: async (file, args) => {
        if (args.includes("--version") && file.endsWith("git.exe")) return { ok: true, stdout: "git version 2.49.0", stderr: "" };
        if (args.includes("--version") && file.endsWith("bash.exe")) return { ok: true, stdout: "GNU bash 5.2", stderr: "" };
        if (args.includes("-v")) return { ok: true, stdout: "v22.21.0", stderr: "" };
        if (args.includes("--version") && file.endsWith("python.exe")) return { ok: true, stdout: "Python 3.12.10", stderr: "" };
        if (args.includes("-c")) return { ok: true, stdout: JSON.stringify({ win32gui: true, PIL: true, uiautomation: true }), stderr: "" };
        return { ok: false, stdout: "", stderr: "" };
      },
      listZipEntries: async () => ["manifest.json", "python/python.exe"],
      extractZip: async (_src, dst) => {
        mkdirSync(join(dst, "python", "Scripts"), { recursive: true });
        writeFileSync(join(dst, "python", "python.exe"), "stub");
        writeFileSync(
          join(dst, "manifest.json"),
          JSON.stringify({
            schemaVersion: 1,
            packVersion: "1.0.1",
            platform: "win32",
            arch: "x64",
            components: {
              python: { version: "3.12.10", pathEntries: ["python", "python/Scripts"], executable: "python/python.exe", computerUseReady: true }
            }
          }),
          "utf8"
        );
      }
    });

    controller.activateOnStartup();
    await controller.probeEnvironment();
    await controller.checkForUpdates();

    const beforeDl = controller.getState();
    expect(beforeDl.runtime.componentLatest?.git?.id).toBe("git1");
    expect(beforeDl.runtime.componentLatest?.python?.id).toBe("py1");
    expect(beforeDl.runtime.componentLatest?.node?.id).toBe("node1");
    expect(beforeDl.runtime.env.tools.git.source).toBe("system");
    expect(beforeDl.runtime.env.tools.node.source).toBe("system");
    expect(beforeDl.runtime.env.tools.python.source).toBe("missing");

    // 触发默认一键补齐：只应下载 python 子包，绝不拉 git 和 node
    await controller.downloadAndInstallRuntimePack();
    expect(downloadedUrls).toEqual(["http://10.0.0.9:9000/api/download/py1"]);
    const afterDl = controller.getState();
    expect(afterDl.runtime.env.activeComponents?.python?.packVersion).toBe("1.0.1");
    expect(afterDl.runtime.env.activeComponents?.git).toBeUndefined();
    expect(afterDl.runtime.env.activeComponents?.node).toBeUndefined();
    expect(afterDl.runtime.env.tools.python.source).toBe("runtime-pack");

    // 按组件单独移除 python
    const removeDone = waitForPush();
    controller.handleCommand({ type: "intranet-update.runtime.remove", component: "python" });
    await removeDone;
    // probeEnvironment 与 removeRuntimePack 各推送一次，等待 python 回到 missing
    while (controller.getState().runtime.env.tools.python.source !== "missing") {
      await waitForPush();
    }
    expect(pushedStates.length).toBeGreaterThan(0);
    expect(controller.getState().runtime.env.activeComponents?.python).toBeUndefined();
    expect(controller.getState().runtime.env.tools.python.source).toBe("missing");

    controller.dispose();
  });

  it("支持后台定时自动检查更新，并在配置变更或 dispose 时热同步定时器", async () => {
    vi.useFakeTimers();
    try {
      expect(resolveAutoCheckIntervalMs({ baseUrl: "http://10.0.0.9:9000" })).toBe(240 * 60 * 1000);
      expect(resolveAutoCheckIntervalMs({ baseUrl: "http://10.0.0.9:9000", checkIntervalMinutes: 60 })).toBe(60 * 60 * 1000);
      expect(resolveAutoCheckIntervalMs({ baseUrl: "http://10.0.0.9:9000", checkIntervalMinutes: 0 })).toBeUndefined();
      expect(resolveAutoCheckIntervalMs({ baseUrl: "http://10.0.0.9:9000", autoCheck: false, checkIntervalMinutes: 30 })).toBeUndefined();
      expect(normalizeIntranetUpdateSettings({ baseUrl: "http://10.0.0.9:9000", checkIntervalMinutes: 5 })?.checkIntervalMinutes).toBe(15);
      expect(normalizeIntranetUpdateSettings({ baseUrl: "http://10.0.0.9:9000", checkIntervalMinutes: 240 })?.checkIntervalMinutes).toBeUndefined();

      const userDataDir = makeTempDir();
      let config: IntranetUpdateSettings | undefined = {
        baseUrl: "http://10.0.0.9:9000",
        autoCheck: true,
        checkIntervalMinutes: 30
      };
      let listCalls = 0;

      const fetchImpl: FetchLike = async (url) => {
        if (String(url).endsWith("/api/list")) {
          listCalls += 1;
          return new Response(JSON.stringify({ ok: true, items: [], count: 0, total_size: 0, categories: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        return new Response("not found", { status: 404 });
      };

      const controller = new IntranetUpdaterController({
        appVersion: "3.5.0",
        userDataDir,
        platform: "win32",
        arch: "x64",
        startupCheckDelayMs: 1_000,
        periodicCheckIntervalMsOverride: 5_000,
        getConfig: () => config,
        saveConfig: (next) => { config = next; },
        pushState: () => undefined,
        onRuntimeBridgeChanged: () => undefined,
        scheduleInstallOnQuit: () => undefined,
        fetchImpl,
        probeRunner: async () => ({ ok: false, stdout: "", stderr: "" })
      });

      controller.scheduleBackgroundTasks();

      // 启动后 1s 触发首次静默检查
      await vi.advanceTimersByTimeAsync(1_000);
      expect(listCalls).toBe(1);

      // 每 5s 触发一次后台定时巡检
      await vi.advanceTimersByTimeAsync(5_000);
      expect(listCalls).toBe(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(listCalls).toBe(3);

      // 热修改配置为「仅启动时检查（0）」：立即停掉后台定时器
      controller.handleCommand({
        type: "intranet-update.config.save",
        requestId: "cfg-0",
        config: { baseUrl: "http://10.0.0.9:9000", autoCheck: true, checkIntervalMinutes: 0 }
      });
      await vi.advanceTimersByTimeAsync(100);
      const afterSaveCalls = listCalls; // saveConfig 会立即触发一次检查
      await vi.advanceTimersByTimeAsync(15_000);
      expect(listCalls).toBe(afterSaveCalls);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
