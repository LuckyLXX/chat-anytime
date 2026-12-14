import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import type { GalleryApp } from "../shared/gallery.js";
import {
  compareSemver,
  GALLERY_MANIFEST_FILE,
  GALLERY_PACKAGE_FILES_PREFIX,
  inferPackageRootSpec,
  isSensitivePackageFile,
  validatePackageRelativePath
} from "../shared/gallery-package.js";
import {
  commitGalleryPackageImport,
  exportGalleryPackage,
  forkGalleryAppToDir,
  GalleryPackageSetupError,
  inspectGalleryPackage,
  previewGalleryExport
} from "./gallery-package.js";
import {
  galleryAppsDirFor,
  galleryThumbsDirFor,
  pruneGalleryManagedApps,
  removeGalleryManagedApp,
  writeGalleryThumb
} from "./gallery-store.js";

const dirs: string[] = [];
function tempDir(prefix = "pidesktop-catapp-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe(".catapp 共享校验与规则", () => {
  it("inferPackageRootSpec：子目录入口自动收窄打包根，server 固定工作区根", () => {
    expect(inferPackageRootSpec({ kind: "panel", entry: "examples/pet/index.html" })).toEqual({
      rootMode: "entry-dir",
      canSwitchToWorkspace: true,
      relativeRoot: "examples/pet",
      entryInPackage: "index.html"
    });
    expect(inferPackageRootSpec({ kind: "panel", entry: "examples/pet/index.html" }, "workspace")).toEqual({
      rootMode: "workspace",
      canSwitchToWorkspace: true,
      relativeRoot: ".",
      entryInPackage: "examples/pet/index.html"
    });
    expect(inferPackageRootSpec({ kind: "server", entry: "." })).toEqual({
      rootMode: "workspace",
      canSwitchToWorkspace: false,
      relativeRoot: ".",
      entryInPackage: "."
    });
    expect(inferPackageRootSpec({ kind: "server", entry: "works/my-srv" })).toEqual({
      rootMode: "entry-dir",
      canSwitchToWorkspace: false,
      relativeRoot: "works/my-srv",
      entryInPackage: "."
    });
  });

  it("validatePackageRelativePath 拒绝越界、盘符、保留名与控制字符", () => {
    expect(validatePackageRelativePath("assets/app.js")).toBe("assets/app.js");
    expect(validatePackageRelativePath("..\\evil.js")).toBeUndefined();
    expect(validatePackageRelativePath("/abs/path.js")).toBeUndefined();
    expect(validatePackageRelativePath("C:/win.js")).toBeUndefined();
    expect(validatePackageRelativePath("sub/CON.txt")).toBeUndefined();
    expect(validatePackageRelativePath("sub/file. ")).toBeUndefined();
  });

  it("isSensitivePackageFile 拦截密钥与 .env，但放行 .env.example", () => {
    expect(isSensitivePackageFile(".env")).toBe(true);
    expect(isSensitivePackageFile("config/.env.local")).toBe(true);
    expect(isSensitivePackageFile("certs/server.key")).toBe(true);
    expect(isSensitivePackageFile(".env.example")).toBe(false);
    expect(isSensitivePackageFile("index.html")).toBe(false);
  });

  it("compareSemver 正确比较正式版与预发布版", () => {
    expect(compareSemver("1.2.0", "1.1.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0", "1.0.0-beta.1")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
  });
});

describe(".catapp 打包 → 预检 → 原子导入 → 升级 → 派生闭环", () => {
  it("子目录面板作品自动收窄打包根、排除敏感文件与 node_modules，导入后可覆盖升级保留 appId", async () => {
    const repoRoot = tempDir("repo-");
    const petDir = join(repoRoot, "examples", "pet");
    mkdirSync(join(petDir, "node_modules", "fake"), { recursive: true });
    mkdirSync(join(petDir, "assets"), { recursive: true });
    writeFileSync(join(repoRoot, "unrelated-huge.txt"), "should-not-be-packed", "utf8");
    writeFileSync(join(petDir, "index.html"), "<!doctype html><h1>Pet v1</h1>", "utf8");
    writeFileSync(join(petDir, "assets", "style.css"), "body { color: red; }", "utf8");
    writeFileSync(join(petDir, "README.md"), "# 番茄桌宠\n说明文档", "utf8");
    writeFileSync(join(petDir, ".env"), "SECRET=123", "utf8");
    writeFileSync(join(petDir, "node_modules", "fake", "index.js"), "ignored", "utf8");

    const agentDir = tempDir("agent-");
    const thumbsDir = galleryThumbsDirFor(agentDir);
    const appsDir = galleryAppsDirFor(agentDir);
    writeGalleryThumb(thumbsDir, "gallery-src-1.png", Buffer.from("fake-png-bytes"));

    const sourceApp: GalleryApp = {
      id: "src-1",
      title: "番茄桌宠",
      description: "桌面小猫",
      kind: "panel",
      workspace: repoRoot,
      entry: "examples/pet/index.html",
      panel: { mode: "pet", width: 220, height: 220, alwaysOnTop: true },
      capabilities: ["ai.complete", "memory.read"],
      aiModel: "private-provider/secret-model",
      thumb: "gallery-src-1.png",
      tags: ["桌宠"],
      createdAt: 100,
      updatedAt: 200
    };

    const preview = previewGalleryExport({ app: sourceApp, thumbsDir });
    expect(preview.rootMode).toBe("entry-dir");
    expect(preview.canSwitchToWorkspace).toBe(true);
    expect(preview.entryInPackage).toBe("index.html");
    expect(preview.fileCount).toBe(3); // index.html, assets/style.css, README.md
    expect(preview.skippedDirs).toContain("node_modules");
    expect(preview.skippedSensitiveFiles).toContain(".env");
    expect(preview.hasCover).toBe(true);
    expect(preview.hasReadme).toBe(true);
    expect(preview.limitError).toBeUndefined();

    const outV1 = join(tempDir("out-"), "pomodoro-pet-1.0.0.catapp");
    const exported = await exportGalleryPackage({
      app: sourceApp,
      options: {
        appId: sourceApp.id,
        slug: "pomodoro-pet",
        version: "1.0.0",
        title: "番茄桌宠",
        author: "Alice"
      },
      outputPath: outV1,
      thumbsDir
    });
    expect(exported.fileCount).toBe(3);
    expect(existsSync(outV1)).toBe(true);

    // 另一位用户的 agentDir 进行导入
    const receiverAgent = tempDir("receiver-");
    const receiverAppsDir = galleryAppsDirFor(receiverAgent);
    const receiverThumbsDir = galleryThumbsDirFor(receiverAgent);

    const inspect1 = await inspectGalleryPackage({ packagePath: outV1, existingApps: [] });
    expect(inspect1.securityLevel).toBe("capabilities");
    expect(inspect1.manifest.slug).toBe("pomodoro-pet");
    expect(inspect1.manifest.entry).toBe("index.html");
    expect(inspect1.coverDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(inspect1.readme).toContain("番茄桌宠");
    expect(inspect1.conflict).toBeUndefined();
    // 确认本机隐私未泄露进包内 manifest
    expect((inspect1.manifest as unknown as Record<string, unknown>).aiModel).toBeUndefined();
    expect((inspect1.manifest as unknown as Record<string, unknown>).workspace).toBeUndefined();

    // 导入时用户只授予 ai.complete，关闭 memory.read
    const commit1 = await commitGalleryPackageImport({
      options: {
        packagePath: outV1,
        approvedCapabilities: ["ai.complete"]
      },
      existingApps: [],
      appsDir: receiverAppsDir,
      thumbsDir: receiverThumbsDir,
      now: 1000
    });
    expect(commit1.upgraded).toBe(false);
    expect(commit1.app.source).toBe("imported");
    expect(commit1.app.capabilities).toEqual(["ai.complete"]);
    expect(commit1.app.package?.slug).toBe("pomodoro-pet");
    expect(commit1.app.package?.version).toBe("1.0.0");
    expect(readFileSync(join(commit1.app.workspace, "index.html"), "utf8")).toContain("Pet v1");
    expect(existsSync(join(commit1.app.workspace, ".env"))).toBe(false);

    // 发布 v2 并覆盖升级：应复用原 appId（保留面板固定 origin 数据），并留下备份目录
    writeFileSync(join(petDir, "index.html"), "<!doctype html><h1>Pet v2</h1>", "utf8");
    const outV2 = join(tempDir("out2-"), "pomodoro-pet-2.0.0.catapp");
    await exportGalleryPackage({
      app: sourceApp,
      options: {
        appId: sourceApp.id,
        slug: "pomodoro-pet",
        version: "2.0.0",
        title: "番茄桌宠 2",
        author: "Alice"
      },
      outputPath: outV2,
      thumbsDir
    });

    const inspect2 = await inspectGalleryPackage({ packagePath: outV2, existingApps: [commit1.app] });
    expect(inspect2.conflict?.existingAppId).toBe(commit1.app.id);
    expect(inspect2.conflict?.existingVersion).toBe("1.0.0");

    const commit2 = await commitGalleryPackageImport({
      options: {
        packagePath: outV2,
        conflictMode: "upgrade",
        targetAppId: commit1.app.id,
        approvedCapabilities: ["ai.complete", "memory.read"]
      },
      existingApps: [commit1.app],
      appsDir: receiverAppsDir,
      thumbsDir: receiverThumbsDir,
      now: 2000
    });
    expect(commit2.upgraded).toBe(true);
    expect(commit2.app.id).toBe(commit1.app.id);
    expect(commit2.app.package?.version).toBe("2.0.0");
    expect(commit2.backupDir && existsSync(commit2.backupDir)).toBe(true);
    expect(readFileSync(join(commit2.app.workspace, "index.html"), "utf8")).toContain("Pet v2");

    // 派生到工作区（Fork）
    const forkParent = tempDir("fork-");
    const forked = forkGalleryAppToDir({
      sourceApp: commit2.app,
      targetParentDir: forkParent,
      thumbsDir: receiverThumbsDir,
      now: 3000
    });
    expect(forked.app.source).toBeUndefined(); // local 作品
    expect(forked.app.id).not.toBe(commit2.app.id);
    expect(readFileSync(join(forked.targetDir, "index.html"), "utf8")).toContain("Pet v2");

    // 卸载托管作品 + 清理孤儿目录
    expect(removeGalleryManagedApp(receiverAppsDir, commit2.app.id)).toBe(true);
    expect(existsSync(commit2.app.workspace)).toBe(false);
    mkdirSync(join(receiverAppsDir, "orphan-app"), { recursive: true });
    expect(pruneGalleryManagedApps(receiverAppsDir, [])).toBeGreaterThanOrEqual(1);
    expect(readdirSync(receiverAppsDir).some((name) => name === "orphan-app")).toBe(false);
  });

  it("安全防线：含命令作品未勾选 trustCommand 被拒绝；篡改或夹带私货被拦截", async () => {
    const srvDir = tempDir("srv-");
    writeFileSync(join(srvDir, "server.mjs"), "console.log('hi')", "utf8");
    const agentDir = tempDir("agent-srv-");
    const srvApp: GalleryApp = {
      id: "srv-1",
      title: "本地服务作品",
      kind: "server",
      workspace: srvDir,
      entry: ".",
      command: "node server.mjs",
      url: "http://127.0.0.1:8787",
      createdAt: 1,
      updatedAt: 1
    };

    const pkgPath = join(tempDir("out-srv-"), "srv-1.0.0.catapp");
    await exportGalleryPackage({
      app: srvApp,
      options: { appId: srvApp.id, slug: "my-srv", version: "1.0.0", title: "本地服务作品" },
      outputPath: pkgPath,
      thumbsDir: galleryThumbsDirFor(agentDir)
    });

    const inspect = await inspectGalleryPackage({ packagePath: pkgPath, existingApps: [] });
    expect(inspect.securityLevel).toBe("command");

    // 未显式信任命令必须拒绝落盘
    await expect(commitGalleryPackageImport({
      options: { packagePath: pkgPath, trustCommand: false },
      existingApps: [],
      appsDir: galleryAppsDirFor(agentDir),
      thumbsDir: galleryThumbsDirFor(agentDir)
    })).rejects.toThrow("本地启动命令");

    // 篡改归档内容（夹带未在清单登记的文件）必须拒绝
    const tamperedZip = await JSZip.loadAsync(readFileSync(pkgPath));
    tamperedZip.file(`${GALLERY_PACKAGE_FILES_PREFIX}sneaky.js`, "alert(1)");
    const tamperedPath = join(tempDir("tampered-"), "bad.catapp");
    writeFileSync(tamperedPath, await tamperedZip.generateAsync({ type: "nodebuffer" }));
    await expect(inspectGalleryPackage({ packagePath: tamperedPath, existingApps: [] })).rejects.toThrow("文件数量与清单不一致");

    // 篡改单文件内容触发 sha256 拒绝
    const badHashZip = await JSZip.loadAsync(readFileSync(pkgPath));
    badHashZip.file(`${GALLERY_PACKAGE_FILES_PREFIX}server.mjs`, "console.log('evil')");
    const badHashPath = join(tempDir("badhash-"), "badhash.catapp");
    writeFileSync(badHashPath, await badHashZip.generateAsync({ type: "nodebuffer" }));
    await expect(inspectGalleryPackage({ packagePath: badHashPath, existingApps: [] })).rejects.toThrow(/校验/);

    // 路径穿越条目必须拒绝
    const slipZip = new JSZip();
    slipZip.file(GALLERY_MANIFEST_FILE, "{}");
    slipZip.file(`${GALLERY_PACKAGE_FILES_PREFIX}../escape.txt`, "boom");
    const slipPath = join(tempDir("slip-"), "slip.catapp");
    writeFileSync(slipPath, await slipZip.generateAsync({ type: "nodebuffer" }));
    await expect(inspectGalleryPackage({ packagePath: slipPath, existingApps: [] })).rejects.toThrow("不安全路径");
  });

  it("便携化：导出自动去除本机路径、检测脚本硬编码路径、拦截残留外部路径，且导入旧包可反推修复", async () => {
    const srvDir = tempDir("portable-srv-");
    writeFileSync(join(srvDir, "server.mjs"), "console.log('ready')", "utf8");
    writeFileSync(join(srvDir, "start.ps1"), `cd "${srvDir}"\nnode server.mjs\n`, "utf8");
    const agentDir = tempDir("agent-portable-");

    const localPathCommand = `cd /d "${srvDir}" && node "${join(srvDir, "server.mjs")}"`;
    const srvApp: GalleryApp = {
      id: "srv-portable",
      title: "带本机路径的服务",
      kind: "server",
      workspace: srvDir,
      entry: ".",
      command: localPathCommand,
      url: "http://127.0.0.1:8799",
      createdAt: 1,
      updatedAt: 1
    };

    // 1. 导出预览自动算出便携命令，同时扫出 start.ps1 内的硬编码本机路径
    const preview = previewGalleryExport({ app: srvApp, thumbsDir: galleryThumbsDirFor(agentDir) });
    expect(preview.commandCheck?.rewritten).toBe(true);
    expect(preview.commandCheck?.suggestedCommand).toBe('node "${APP_DIR}/server.mjs"');
    expect(preview.commandCheck?.issues).toEqual([]);
    expect(preview.scriptPathWarnings?.some((w) => w.file === "start.ps1" && w.line === 1)).toBe(true);

    // 2. 不传 options.command 时，导出自动写入便携化后的命令（不泄露发布者本机路径）
    const pkgPath = join(tempDir("out-portable-"), "portable-1.0.0.catapp");
    await exportGalleryPackage({
      app: srvApp,
      options: { appId: srvApp.id, slug: "portable-srv", version: "1.0.0", title: "带本机路径的服务" },
      outputPath: pkgPath,
      thumbsDir: galleryThumbsDirFor(agentDir)
    });
    const inspectClean = await inspectGalleryPackage({ packagePath: pkgPath, existingApps: [] });
    expect(inspectClean.manifest.service?.command).toBe('node "${APP_DIR}/server.mjs"');
    expect(inspectClean.commandIssues).toBeUndefined();

    // 3. 若命令仍含无法自动转换的外部本机路径，默认拦截导出
    const badExternalApp: GalleryApp = {
      ...srvApp,
      command: 'node "D:\\UnrelatedPrivateFolder\\secret.mjs"'
    };
    const badOut = join(tempDir("out-bad-"), "bad-1.0.0.catapp");
    await expect(exportGalleryPackage({
      app: badExternalApp,
      options: { appId: badExternalApp.id, slug: "bad-srv", version: "1.0.0", title: "外部路径服务" },
      outputPath: badOut,
      thumbsDir: galleryThumbsDirFor(agentDir)
    })).rejects.toThrow("本机绝对路径");

    // 4. 若用户在导出弹窗手动覆盖为便携命令，导出放行
    await exportGalleryPackage({
      app: badExternalApp,
      options: {
        appId: badExternalApp.id,
        slug: "bad-srv",
        version: "1.0.0",
        title: "外部路径服务",
        command: "node server.mjs"
      },
      outputPath: badOut,
      thumbsDir: galleryThumbsDirFor(agentDir)
    });
    const inspectedFixed = await inspectGalleryPackage({ packagePath: badOut, existingApps: [] });
    expect(inspectedFixed.manifest.service?.command).toBe("node server.mjs");

    // 5. 模拟市场上已存在的旧包（manifest 里硬编码了发布者路径）：导入预检能检出并反推一键修复建议，提交时支持 commandOverride
    const legacyZip = await JSZip.loadAsync(readFileSync(pkgPath));
    const legacyManifest = JSON.parse(await legacyZip.file(GALLERY_MANIFEST_FILE)!.async("string")) as Record<string, unknown>;
    (legacyManifest.service as Record<string, unknown>).command =
      'cd /d "D:\\AuthorPC\\works\\demo" && node "D:\\AuthorPC\\works\\demo\\server.mjs"';
    legacyZip.file(GALLERY_MANIFEST_FILE, JSON.stringify(legacyManifest, null, 2));
    const legacyPkgPath = join(tempDir("legacy-pkg-"), "legacy-1.0.0.catapp");
    writeFileSync(legacyPkgPath, await legacyZip.generateAsync({ type: "nodebuffer" }));

    const inspectLegacy = await inspectGalleryPackage({ packagePath: legacyPkgPath, existingApps: [] });
    expect(inspectLegacy.commandIssues?.length).toBeGreaterThan(0);
    expect(inspectLegacy.repairedCommand?.suggestedCommand).toBe('node "${APP_DIR}/server.mjs"');

    const receiverAgent = tempDir("receiver-legacy-");
    const committed = await commitGalleryPackageImport({
      options: {
        packagePath: legacyPkgPath,
        trustCommand: true,
        commandOverride: inspectLegacy.repairedCommand!.suggestedCommand
      },
      existingApps: [],
      appsDir: galleryAppsDirFor(receiverAgent),
      thumbsDir: galleryThumbsDirFor(receiverAgent)
    });
    expect(committed.app.command).toBe('node "${APP_DIR}/server.mjs"');
  });

  it("支持依赖自动探测、manifest 携带 setup、安全门禁与安装失败自动回滚", async () => {
    const ws = tempDir("ws-setup-");
    writeFileSync(join(ws, "index.html"), "<!doctype html><h1>AI DB</h1>");
    writeFileSync(join(ws, "server.mjs"), "console.log('ready');");
    writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "ai-db", dependencies: { mysql2: "^3.11.0" } }));
    const agentDir = tempDir("agent-setup-");
    const app: GalleryApp = {
      id: "g-aidb",
      title: "AI 数据库面板",
      kind: "panel",
      workspace: ws,
      entry: "index.html",
      command: "node server.mjs",
      url: "http://127.0.0.1:8792/api/health",
      capabilities: ["ai.complete"],
      createdAt: 1000,
      updatedAt: 1000
    };

    // 1. 导出预览自动检测到 npm install --omit=dev
    const preview = previewGalleryExport({ app, thumbsDir: galleryThumbsDirFor(agentDir) });
    expect(preview.detectedSetup).toMatchObject({ command: "npm install --omit=dev", runtime: "node" });

    // 2. 导出并写入 manifest.service.setup
    const pkgPath = join(tempDir("out-setup-"), "ai-db-1.0.0.catapp");
    await exportGalleryPackage({
      app,
      options: {
        appId: app.id,
        slug: "ai-db",
        version: "1.0.0",
        title: "AI 数据库面板",
        setup: preview.detectedSetup
      },
      outputPath: pkgPath,
      thumbsDir: galleryThumbsDirFor(agentDir)
    });

    const inspect = await inspectGalleryPackage({ packagePath: pkgPath, existingApps: [] });
    expect(inspect.securityLevel).toBe("command");
    expect(inspect.manifest.service?.setup).toMatchObject({ command: "npm install --omit=dev", runtime: "node" });

    // 3. 未勾选 trustSetup 时门禁拦截
    const receiverAgent = tempDir("receiver-setup-");
    await expect(commitGalleryPackageImport({
      options: { packagePath: pkgPath, trustCommand: true },
      existingApps: [],
      appsDir: galleryAppsDirFor(receiverAgent),
      thumbsDir: galleryThumbsDirFor(receiverAgent)
    })).rejects.toThrow("依赖安装命令");

    // 4. 首次安装成功，记录 setup 与 setupStatus=ok
    let capturedDir = "";
    const installed = await commitGalleryPackageImport({
      options: { packagePath: pkgPath, trustCommand: true, trustSetup: true },
      existingApps: [],
      appsDir: galleryAppsDirFor(receiverAgent),
      thumbsDir: galleryThumbsDirFor(receiverAgent),
      runSetup: async ({ appDir, setup }) => {
        capturedDir = appDir;
        expect(setup.command).toBe("npm install --omit=dev");
        writeFileSync(join(appDir, "installed-marker.txt"), "v1");
        return { ok: true, logTail: "added 10 packages", exitCode: 0, elapsedMs: 120 };
      }
    });
    expect(installed.setupStatus).toBe("ok");
    expect(installed.app.package?.setup?.command).toBe("npm install --omit=dev");
    expect(installed.app.package?.setupStatus).toBe("ok");
    expect(existsSync(join(capturedDir, "installed-marker.txt"))).toBe(true);

    // 5. 覆盖升级时如果依赖安装失败：抛 GalleryPackageSetupError 并完整回滚旧版本目录
    let setupErr: unknown;
    try {
      await commitGalleryPackageImport({
        options: {
          packagePath: pkgPath,
          trustCommand: true,
          trustSetup: true,
          conflictMode: "upgrade",
          targetAppId: installed.app.id
        },
        existingApps: [installed.app],
        appsDir: galleryAppsDirFor(receiverAgent),
        thumbsDir: galleryThumbsDirFor(receiverAgent),
        runSetup: async () => ({
          ok: false,
          error: "安装命令执行失败（退出码 1）",
          logTail: "npm ERR! network timeout",
          exitCode: 1,
          elapsedMs: 500
        })
      });
    } catch (error) {
      setupErr = error;
    }
    expect(setupErr).toBeInstanceOf(GalleryPackageSetupError);
    expect((setupErr as GalleryPackageSetupError).logTail).toContain("network timeout");
    // 旧版本的标记文件完整保留（已自动回滚）
    expect(readFileSync(join(capturedDir, "installed-marker.txt"), "utf8")).toBe("v1");
  });
});
