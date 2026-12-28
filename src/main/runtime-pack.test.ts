import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyRuntimeBridgeToEnv,
  buildBsdtarExcludePatterns,
  buildRuntimePackBridge,
  cleanupInactiveRuntimeVersions,
  findColocatedRuntimePackZip,
  installRuntimePackFromZip,
  parseTarSymlinkEntries,
  probeRuntimeEnvironment,
  removeManagedRuntimePack,
  resolveActiveRuntimePack,
  validateZipEntriesSafe
} from "./runtime-pack.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-runtime-pack-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeMockRuntimeTree(root: string, packVersion: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch): void {
  const gitCmd = join(root, "git", "cmd");
  const gitUsrBin = join(root, "git", "usr", "bin");
  const caDir = join(root, "git", "mingw64", "etc", "ssl", "certs");
  const pyDir = join(root, "python");
  const pyScripts = join(root, "python", "Scripts");
  const nodeDir = join(root, "node");
  for (const dir of [gitCmd, gitUsrBin, caDir, pyDir, pyScripts, nodeDir]) {
    mkdirSync(dir, { recursive: true });
  }
  const exeSuffix = platform === "win32" ? ".exe" : "";
  writeFileSync(join(gitCmd, `git${exeSuffix}`), "stub");
  writeFileSync(join(gitUsrBin, `bash${exeSuffix}`), "stub");
  writeFileSync(join(caDir, "ca-bundle.crt"), "ca");
  writeFileSync(join(pyDir, `python${exeSuffix}`), "stub");
  writeFileSync(join(nodeDir, `node${exeSuffix}`), "stub");
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      packVersion,
      platform,
      arch,
      components: {
        git: { version: "2.49.0", pathEntries: ["git/cmd", "git/usr/bin"], bash: `git/usr/bin/bash${exeSuffix}` },
        python: { version: "3.12.10", pathEntries: ["python", "python/Scripts"], executable: `python/python${exeSuffix}`, computerUseReady: true },
        node: { version: "22.19.0", pathEntries: ["node"], executable: `node/node${exeSuffix}` }
      }
    }),
    "utf8"
  );
}

describe("validateZipEntriesSafe", () => {
  it("放行安全相对路径并拦截路径穿越与绝对路径", () => {
    expect(validateZipEntriesSafe(["manifest.json", "git/cmd/git.exe", "python/python.exe"]).ok).toBe(true);
    expect(validateZipEntriesSafe(["../evil.exe"]).ok).toBe(false);
    expect(validateZipEntriesSafe(["git/../../evil.exe"]).ok).toBe(false);
    expect(validateZipEntriesSafe(["/etc/passwd"]).ok).toBe(false);
    expect(validateZipEntriesSafe(["C:\\Windows\\evil.dll"]).ok).toBe(false);
  });

  it("配对解析中文 Windows bsdtar -tf/-tvf 精准识别符号链接并生成根锚定排除规则", () => {
    const plain = [
      "manifest.json",
      "git/etc/mtab",
      "git/dev/fd",
      "git/dev/stdin",
      "git/dev/stdout",
      "git/dev/stderr",
      "git/bin/bash.exe"
    ].join("\r\n");
    // 模拟中文 Windows 控制台 GBK 月份导致的本地化/乱码日期列
    const verbose = [
      "-rw-r--r--  0 0      0          11 11\ufffd\ufffd 30  1979 manifest.json",
      "lrwxrwxrwx  0 0      0           0 11\ufffd\ufffd 30  1979 git/etc/mtab -> /proc/mounts",
      "lrwxrwxrwx  0 0      0           0 11\ufffd\ufffd 30  1979 git/dev/fd -> /proc/self/fd",
      "lrwxrwxrwx  0 0      0           0 11\ufffd\ufffd 30  1979 git/dev/stdin -> /proc/self/fd/0",
      "lrwxrwxrwx  0 0      0           0 11\ufffd\ufffd 30  1979 git/dev/stdout -> /proc/self/fd/1",
      "lrwxrwxrwx  0 0      0           0 11\ufffd\ufffd 30  1979 git/dev/stderr -> /proc/self/fd/2",
      "-rwxr-xr-x  0 0      0       45056 11\ufffd\ufffd 30  1979 git/bin/bash.exe"
    ].join("\r\n");

    const parsed = parseTarSymlinkEntries(plain, verbose);
    expect(parsed.entries).toHaveLength(7);
    expect(parsed.symlinks).toEqual([
      "git/etc/mtab",
      "git/dev/fd",
      "git/dev/stdin",
      "git/dev/stdout",
      "git/dev/stderr"
    ]);

    expect(buildBsdtarExcludePatterns(["./git/etc/mtab", "git/dev/[fd]*?"])).toEqual([
      "^./git/etc/mtab$",
      "^git/etc/mtab$",
      "^git/dev/[[]fd][*][?]$"
    ]);
  });
});

describe("installRuntimePackFromZip / resolve / bridge / cleanup", () => {
  it("安全安装扩展包、生成 current.json、追加 PATH 末尾、支持热切换与旧版回收", async () => {
    const dir = makeTempDir();
    const userDataDir = join(dir, "userData");
    const installRoot = join(dir, "runtime-root");
    const fakeZip1 = join(dir, "chatanytime-runtime-win-x64-1.0.0.zip");
    writeFileSync(fakeZip1, "zip-v1-bytes");
    const sha1 = createHash("sha256").update("zip-v1-bytes").digest("hex");

    const installed1 = await installRuntimePackFromZip({
      zipPath: fakeZip1,
      installRoot,
      expectedSha256: sha1,
      listZipEntries: async () => ["manifest.json", "git/cmd/git.exe", "python/python.exe", "node/node.exe"],
      extractZip: async (_src, dst) => writeMockRuntimeTree(dst, "1.0.0")
    });

    expect(installed1.manifest.packVersion).toBe("1.0.0");
    expect(existsSync(join(installRoot, "current.json"))).toBe(true);

    const resolved1 = resolveActiveRuntimePack({ userDataDir, customDir: installRoot, env: {} });
    expect(resolved1.sourceKind).toBe("managed");
    expect(resolved1.activeVersion).toBe("1.0.0");

    const bridge1 = buildRuntimePackBridge(resolved1);
    expect(bridge1.pathEntries.length).toBe(5);
    expect(bridge1.fallbackBashPath).toContain("bash");
    expect(bridge1.bundledPythonPath).toContain("python");
    expect(bridge1.extraEnv.GIT_SSL_CAINFO).toContain("ca-bundle.crt");

    // PATH 追加到末尾：用户系统路径始终在前面
    const env: NodeJS.ProcessEnv = { Path: `C:\\UserBin${delimiter}C:\\Windows\\System32` };
    const applied1 = applyRuntimeBridgeToEnv(env, bridge1, undefined, "win32");
    const parts1 = (env.Path ?? "").split(delimiter);
    expect(parts1[0]).toBe("C:\\UserBin");
    expect(parts1[1]).toBe("C:\\Windows\\System32");
    expect(parts1.slice(2)).toEqual(bridge1.pathEntries);
    expect(env.GIT_SSL_CAINFO).toBe(bridge1.extraEnv.GIT_SSL_CAINFO);

    // 升级到 1.1.0：不覆盖旧目录，热替换 PATH（剥离 1.0.0，换上 1.1.0）
    const fakeZip2 = join(dir, "chatanytime-runtime-win-x64-1.1.0.zip");
    writeFileSync(fakeZip2, "zip-v2-bytes");
    await installRuntimePackFromZip({
      zipPath: fakeZip2,
      installRoot,
      listZipEntries: async () => ["wrapper/manifest.json"],
      extractZip: async (_src, dst) => writeMockRuntimeTree(join(dst, "wrapper"), "1.1.0")
    });

    const resolved2 = resolveActiveRuntimePack({ userDataDir, customDir: installRoot, env: {} });
    expect(resolved2.activeVersion).toBe("1.1.0");
    const bridge2 = buildRuntimePackBridge(resolved2);
    applyRuntimeBridgeToEnv(env, bridge2, applied1, "win32");
    expect(env.Path).not.toContain(join(installRoot, "versions", "1.0.0"));
    expect(env.Path).toContain(join(installRoot, "versions", "1.1.0"));

    // 冷启动回收：清理旧版本 1.0.0，保留激活中的 1.1.0
    cleanupInactiveRuntimeVersions(installRoot);
    expect(existsSync(join(installRoot, "versions", "1.0.0"))).toBe(false);
    expect(existsSync(join(installRoot, "versions", "1.1.0"))).toBe(true);

    // 卸载清理
    removeManagedRuntimePack(installRoot);
    expect(resolveActiveRuntimePack({ userDataDir, customDir: installRoot, env: {} }).sourceKind).toBe("none");
  });

  it("拒绝含路径穿越或 SHA256 不匹配的扩展包且不留脏文件", async () => {
    const dir = makeTempDir();
    const installRoot = join(dir, "runtime-root");
    const zipPath = join(dir, "evil.zip");
    writeFileSync(zipPath, "evil");

    await expect(
      installRuntimePackFromZip({
        zipPath,
        installRoot,
        expectedSha256: "0".repeat(64)
      })
    ).rejects.toThrow(/SHA256/u);

    await expect(
      installRuntimePackFromZip({
        zipPath,
        installRoot,
        listZipEntries: async () => ["../../escape.exe"]
      })
    ).rejects.toThrow(/目录穿越/u);

    expect(existsSync(join(installRoot, "current.json"))).toBe(false);
  });

  it("支持环境变量覆盖与同目录扩展包自动发现", () => {
    const dir = makeTempDir();
    const envDir = join(dir, "env-runtime");
    writeMockRuntimeTree(envDir, "2.0.0");

    const resolved = resolveActiveRuntimePack({
      userDataDir: join(dir, "ud"),
      env: { CHATANYTIME_RUNTIME_DIR: envDir }
    });
    expect(resolved.sourceKind).toBe("env-override");
    expect(resolved.activeVersion).toBe("2.0.0");

    const exeDir = join(dir, "app");
    mkdirSync(exeDir, { recursive: true });
    writeFileSync(join(exeDir, "chatanytime-runtime-win-x64-1.0.0.zip"), "zip");
    expect(findColocatedRuntimePackZip(exeDir, "win32", "x64")).toBe(join(exeDir, "chatanytime-runtime-win-x64-1.0.0.zip"));
  });

  it("环境体检能准确区分系统已安装与扩展包提供", async () => {
    const dir = makeTempDir();
    const packDir = join(dir, "pack");
    writeMockRuntimeTree(packDir, "1.0.0", "win32", "x64");
    const sysGitDir = join(dir, "sys-git");
    mkdirSync(sysGitDir, { recursive: true });
    writeFileSync(join(sysGitDir, "git.exe"), "stub");

    const resolved = {
      sourceKind: "managed" as const,
      installRoot: dir,
      activeDir: packDir,
      activeVersion: "1.0.0",
      manifest: JSON.parse(readFileSync(join(packDir, "manifest.json"), "utf8"))
    };
    const bridge = buildRuntimePackBridge(resolved);
    const env: NodeJS.ProcessEnv = { Path: sysGitDir };
    applyRuntimeBridgeToEnv(env, bridge, undefined, "win32");

    const report = await probeRuntimeEnvironment({
      resolved,
      bridge,
      env,
      platform: "win32",
      arch: "x64",
      runCommand: async (file, args) => {
        if (args.includes("--version") && file.endsWith("git.exe")) return { ok: true, stdout: "git version 2.47.0", stderr: "" };
        if (args.includes("--version") && file.endsWith("bash.exe")) return { ok: true, stdout: "GNU bash 5.2", stderr: "" };
        if (args.includes("--version") && file.endsWith("python.exe")) return { ok: true, stdout: "Python 3.12.10", stderr: "" };
        if (args.includes("--capabilities") && file.endsWith("desktop-helper.exe")) {
          return { ok: true, stdout: JSON.stringify({ ok: true, wgcSupported: true, ocrLanguages: ["en-US", "zh-Hans-CN"] }), stderr: "" };
        }
        if (args.includes("-v")) return { ok: true, stdout: "v22.19.0", stderr: "" };
        return { ok: false, stdout: "", stderr: "" };
      }
    });

    expect(report.tools.git.source).toBe("system");
    expect(report.tools.bash.source).toBe("runtime-pack");
    expect(report.tools.python.source).toBe("runtime-pack");
    expect(report.tools.computerUseDeps.source).toBe("system");
    expect(report.tools.computerUseDeps.version).toContain("原生引擎");
    expect(report.tools.node.source).toBe("runtime-pack");
  });

  it("支持识别装在自定义目录的系统 Git 同级 bin/bash.exe（不漏报 Bash 缺失）", async () => {
    const dir = makeTempDir();
    const customGitCmd = join(dir, "CustomGit", "cmd");
    const customGitBin = join(dir, "CustomGit", "bin");
    mkdirSync(customGitCmd, { recursive: true });
    mkdirSync(customGitBin, { recursive: true });
    writeFileSync(join(customGitCmd, "git.exe"), "stub");
    writeFileSync(join(customGitBin, "bash.exe"), "stub");

    const report = await probeRuntimeEnvironment({
      resolved: { sourceKind: "none", installRoot: join(dir, "rt") },
      bridge: { pathEntries: [], extraEnv: {} },
      env: { Path: customGitCmd },
      platform: "win32",
      arch: "x64",
      runCommand: async (file, args) => {
        if (args.includes("--version") && file.endsWith("git.exe")) return { ok: true, stdout: "git version 2.49.0", stderr: "" };
        if (args.includes("--version") && file.endsWith("bash.exe")) return { ok: true, stdout: "GNU bash 5.2", stderr: "" };
        return { ok: false, stdout: "", stderr: "" };
      }
    });

    expect(report.tools.git.source).toBe("system");
    expect(report.tools.bash.source).toBe("system");
    expect(report.tools.bash.path).toBe(join(customGitBin, "bash.exe"));
  });

  it("支持按组件独立安装、合并激活、单独卸载与老版整包平滑升级单个组件", async () => {
    const dir = makeTempDir();
    const userDataDir = join(dir, "userData");
    const installRoot = join(dir, "runtime-root");
    const exeSuffix = process.platform === "win32" ? ".exe" : "";

    const writeSingleComp = (root: string, comp: "git" | "python" | "node", packVersion: string): void => {
      if (comp === "python") {
        mkdirSync(join(root, "python", "Scripts"), { recursive: true });
        writeFileSync(join(root, "python", `python${exeSuffix}`), "stub");
        writeFileSync(
          join(root, "manifest.json"),
          JSON.stringify({
            schemaVersion: 1,
            packVersion,
            platform: process.platform,
            arch: process.arch,
            components: {
              python: { version: "3.12.10", pathEntries: ["python", "python/Scripts"], executable: `python/python${exeSuffix}`, computerUseReady: true }
            }
          }),
          "utf8"
        );
      } else if (comp === "node") {
        mkdirSync(join(root, "node"), { recursive: true });
        writeFileSync(join(root, "node", `node${exeSuffix}`), "stub");
        writeFileSync(
          join(root, "manifest.json"),
          JSON.stringify({
            schemaVersion: 1,
            packVersion,
            platform: process.platform,
            arch: process.arch,
            components: {
              node: { version: "22.21.0", pathEntries: ["node"], executable: `node/node${exeSuffix}` }
            }
          }),
          "utf8"
        );
      }
    };

    // 1. 先单独安装 Python 子包
    const pyZip = join(dir, "chatanytime-runtime-python-win-x64-1.0.1.zip");
    writeFileSync(pyZip, "py-zip");
    const pyRes = await installRuntimePackFromZip({
      zipPath: pyZip,
      installRoot,
      listZipEntries: async () => ["manifest.json", "python/python.exe"],
      extractZip: async (_src, dst) => writeSingleComp(dst, "python", "1.0.1")
    });
    expect(pyRes.installedComponents).toEqual(["python"]);

    // 2. 再单独安装 Node 子包：不应覆盖已装的 Python
    const nodeZip = join(dir, "chatanytime-runtime-node-win-x64-1.0.2.zip");
    writeFileSync(nodeZip, "node-zip");
    const nodeRes = await installRuntimePackFromZip({
      zipPath: nodeZip,
      installRoot,
      listZipEntries: async () => ["manifest.json", "node/node.exe"],
      extractZip: async (_src, dst) => writeSingleComp(dst, "node", "1.0.2")
    });
    expect(nodeRes.installedComponents).toEqual(["node"]);

    const resolved = resolveActiveRuntimePack({ userDataDir, customDir: installRoot, env: {} });
    expect(resolved.sourceKind).toBe("managed");
    expect(Object.keys(resolved.components ?? {}).sort()).toEqual(["node", "python"]);
    expect(resolved.components?.python?.packVersion).toBe("1.0.1");
    expect(resolved.components?.node?.packVersion).toBe("1.0.2");

    const bridge = buildRuntimePackBridge(resolved);
    expect(bridge.bundledPythonPath).toContain(join(installRoot, "versions", "python-1.0.1"));
    expect(bridge.pathEntries.some((p) => p.includes(join("versions", "python-1.0.1")))).toBe(true);
    expect(bridge.pathEntries.some((p) => p.includes(join("versions", "node-1.0.2")))).toBe(true);
    expect(bridge.fallbackBashPath).toBeUndefined();

    // 冷启动回收应同时保留两个在用目录
    cleanupInactiveRuntimeVersions(installRoot);
    expect(existsSync(join(installRoot, "versions", "python-1.0.1"))).toBe(true);
    expect(existsSync(join(installRoot, "versions", "node-1.0.2"))).toBe(true);

    // 3. 单独移除 Node：Python 保持生效且目录仍在，Node 目录被清理
    removeManagedRuntimePack(installRoot, "node");
    const afterRemoveNode = resolveActiveRuntimePack({ userDataDir, customDir: installRoot, env: {} });
    expect(Object.keys(afterRemoveNode.components ?? {})).toEqual(["python"]);
    expect(existsSync(join(installRoot, "versions", "python-1.0.1"))).toBe(true);
    expect(existsSync(join(installRoot, "versions", "node-1.0.2"))).toBe(false);

    // 4. 再移除最后一个组件 Python：彻底清空 current.json
    removeManagedRuntimePack(installRoot, "python");
    expect(resolveActiveRuntimePack({ userDataDir, customDir: installRoot, env: {} }).sourceKind).toBe("none");
    expect(existsSync(join(installRoot, "current.json"))).toBe(false);
  });

  it("兼容旧版无 slots 的整包 current.json，单独升级 Python 时保留旧整包的 Git/Node 槽位", async () => {
    const dir = makeTempDir();
    const userDataDir = join(dir, "userData");
    const installRoot = join(dir, "runtime-root");
    const legacyDir = join(installRoot, "versions", "1.0.0");
    writeMockRuntimeTree(legacyDir, "1.0.0");
    writeFileSync(
      join(installRoot, "current.json"),
      JSON.stringify({ schemaVersion: 1, active: "1.0.0", packVersion: "1.0.0", installedAt: "2026-12-01T00:00:00Z" }),
      "utf8"
    );

    const exeSuffix = process.platform === "win32" ? ".exe" : "";
    const pyZip = join(dir, "chatanytime-runtime-python-win-x64-1.2.0.zip");
    writeFileSync(pyZip, "py-120");
    await installRuntimePackFromZip({
      zipPath: pyZip,
      installRoot,
      listZipEntries: async () => ["manifest.json", "python/python.exe"],
      extractZip: async (_src, dst) => {
        mkdirSync(join(dst, "python", "Scripts"), { recursive: true });
        writeFileSync(join(dst, "python", `python${exeSuffix}`), "stub");
        writeFileSync(
          join(dst, "manifest.json"),
          JSON.stringify({
            schemaVersion: 1,
            packVersion: "1.2.0",
            platform: process.platform,
            arch: process.arch,
            components: {
              python: { version: "3.12.11", pathEntries: ["python", "python/Scripts"], executable: `python/python${exeSuffix}`, computerUseReady: true }
            }
          }),
          "utf8"
        );
      }
    });

    const resolved = resolveActiveRuntimePack({ userDataDir, customDir: installRoot, env: {} });
    expect(resolved.components?.git?.packVersion).toBe("1.0.0");
    expect(resolved.components?.node?.packVersion).toBe("1.0.0");
    expect(resolved.components?.python?.packVersion).toBe("1.2.0");

    // 垃圾回收不得误删仍被 git/node 引用的 1.0.0 整包目录
    cleanupInactiveRuntimeVersions(installRoot);
    expect(existsSync(legacyDir)).toBe(true);
    expect(existsSync(join(installRoot, "versions", "python-1.2.0"))).toBe(true);
  });
});
