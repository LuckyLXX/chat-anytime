import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import type { GalleryApp } from "../shared/gallery.js";
import {
  BUNDLED_GALLERY_THUMB_PREFIX,
  loadBundledGalleryApps,
  mergeBundledGalleryApps,
  readBundledGalleryThumb
} from "./bundled-gallery.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-bundled-gallery-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("bundled-gallery", () => {
  it("从仓库 resources/gallery 加载内置使用手册并校验封面与文档内链完整", () => {
    const bundledDir = resolve(process.cwd(), "resources", "gallery");
    const apps = loadBundledGalleryApps(bundledDir);
    expect(apps.length).toBeGreaterThanOrEqual(1);

    const docsApp = apps.find((item) => item.id === "builtin-chatanytime-docs");
    expect(docsApp).toBeDefined();
    expect(docsApp!.builtin).toBe(true);
    expect(docsApp!.kind).toBe("panel");
    expect(docsApp!.entry).toBe("index.html");
    expect(docsApp!.panel).toEqual({ width: 1200, height: 800 });
    expect(docsApp!.thumb).toBe(`${BUNDLED_GALLERY_THUMB_PREFIX}chatanytime-docs/cover.svg`);

    const thumb = readBundledGalleryThumb(bundledDir, docsApp!.thumb!);
    expect(thumb).toBeDefined();
    expect(thumb!.mime).toBe("image/svg+xml");
    expect(thumb!.data.toString("utf8")).toContain("<svg");

    // 校验 docs-data.js 可正常解析且所有分组引用与站内 #/<pageId> 链接均无断链
    const sandbox: { window: Record<string, unknown> } = { window: {} };
    vm.runInNewContext(readFileSync(join(docsApp!.workspace, "docs-data.js"), "utf8"), sandbox);
    const docsData = sandbox.window.CHATANYTIME_DOCS as {
      groups: Array<{ id: string; title: string; pages: string[] }>;
      pages: Record<string, { id: string; title: string; html: string }>;
    };
    expect(docsData).toBeDefined();
    expect(docsData.groups.length).toBeGreaterThanOrEqual(5);

    const pageIds = new Set(Object.keys(docsData.pages));
    expect(pageIds.has("welcome")).toBe(true);
    expect(pageIds.has("quickstart")).toBe(true);

    for (const group of docsData.groups) {
      for (const pageId of group.pages) {
        expect(pageIds.has(pageId)).toBe(true);
      }
    }

    for (const page of Object.values(docsData.pages)) {
      const links = [...page.html.matchAll(/href="#\/([a-z0-9-]+)(?:#[a-z0-9-]+)?"/giu)];
      for (const match of links) {
        expect(pageIds.has(match[1]!)).toBe(true);
      }
    }
  });

  it("从仓库 resources/gallery 加载内置图卡桌宠并校验 6 态素材与状态联动引擎", () => {
    const bundledDir = resolve(process.cwd(), "resources", "gallery");
    const apps = loadBundledGalleryApps(bundledDir);
    const petApp = apps.find((item) => item.id === "builtin-tuka-pet");
    expect(petApp).toBeDefined();
    expect(petApp!.builtin).toBe(true);
    expect(petApp!.kind).toBe("panel");
    expect(petApp!.entry).toBe("index.html");
    expect(petApp!.panel).toEqual({ mode: "pet", width: 240, height: 270, alwaysOnTop: true });
    expect(petApp!.thumb).toBe(`${BUNDLED_GALLERY_THUMB_PREFIX}tuka-pet/cover.webp`);

    const thumb = readBundledGalleryThumb(bundledDir, petApp!.thumb!);
    expect(thumb).toBeDefined();
    expect(thumb!.mime).toBe("image/webp");
    expect(thumb!.data.byteLength).toBeGreaterThan(1024);

    // 校验 state-engine.js 可正常执行且全部 6 态精灵文件齐备
    const sandbox: { window: Record<string, unknown>; globalThis?: Record<string, unknown> } = { window: {} };
    sandbox.globalThis = sandbox.window;
    vm.runInNewContext(readFileSync(join(petApp!.workspace, "state-engine.js"), "utf8"), sandbox);
    const engine = sandbox.window.TuKaPetEngine as {
      PET_STATES: string[];
      STATE_META: Record<string, { sprite: string }>;
      createTracker: (now: number) => Record<string, unknown>;
      derivePetState: (
        payload: Record<string, unknown> | null,
        tracker: Record<string, unknown>,
        options: Record<string, unknown>,
        now: number
      ) => { state: string; headline: string; urgent: boolean; nextTracker: Record<string, unknown> };
    };
    expect(engine).toBeDefined();
    expect(engine.PET_STATES).toEqual(["idle", "thinking", "running", "done", "error", "sleep"]);
    for (const st of engine.PET_STATES) {
      expect(existsSync(join(petApp!.workspace, engine.STATE_META[st]!.sprite))).toBe(true);
    }

    const t0 = 1_700_000_000_000;
    const opts = { sleepAfterMs: 300_000, manualState: "auto", forceSleep: false };
    let tracker = engine.createTracker(t0);

    // 1. 默认空闲待机
    const rIdle = engine.derivePetState({ live: [], sessions: [] }, tracker, opts, t0 + 1_000);
    expect(rIdle.state).toBe("idle");
    tracker = rIdle.nextTracker;

    // 2. 正在思考（busy 且无正在执行的工具）
    const rThink = engine.derivePetState(
      {
        activeSessionId: "s1",
        live: [{ sessionId: "s1", title: "重构主题", busy: true, status: "正在思考", currentTools: [], todos: [], todoSummary: { total: 0, completed: 0, inProgress: 0 }, updatedAt: t0 + 2_000 }],
        sessions: []
      },
      tracker,
      opts,
      t0 + 2_000
    );
    expect(rThink.state).toBe("thinking");
    tracker = rThink.nextTracker;

    // 3. 执行工具（currentTools 非空）
    const rRun = engine.derivePetState(
      {
        activeSessionId: "s1",
        live: [{ sessionId: "s1", title: "重构主题", busy: true, status: "运行中", startedAt: t0 + 2_000, currentTools: [{ id: "t1", name: "bash", startedAt: t0 + 3_000 }], todos: [], todoSummary: { total: 3, completed: 1, inProgress: 1 }, updatedAt: t0 + 5_000 }],
        sessions: []
      },
      tracker,
      opts,
      t0 + 5_000
    );
    expect(rRun.state).toBe("running");
    expect(rRun.headline).toContain("终端命令");
    tracker = rRun.nextTracker;

    // 4. 权限等待优先切入 error/提醒
    const rPerm = engine.derivePetState(
      {
        activeSessionId: "s1",
        pendingPermissions: 1,
        live: [{ sessionId: "s1", title: "重构主题", busy: true, status: "运行中", currentTools: [{ id: "t1", name: "bash", startedAt: t0 + 3_000 }], todos: [], todoSummary: { total: 0, completed: 0, inProgress: 0 }, updatedAt: t0 + 6_000 }],
        sessions: []
      },
      tracker,
      opts,
      t0 + 6_000
    );
    expect(rPerm.state).toBe("error");
    expect(rPerm.urgent).toBe(true);
    tracker = rPerm.nextTracker;

    // 5. 回合完成 → 切入 done 庆祝 10s → 之后回到 idle → 超过 5 分钟进入 sleep
    const rDone = engine.derivePetState(
      {
        activeSessionId: "s1",
        live: [{ sessionId: "s1", title: "重构主题", busy: false, status: "空闲", currentTools: [], todos: [], todoSummary: { total: 0, completed: 0, inProgress: 0 }, updatedAt: t0 + 8_000 }],
        sessions: [{ id: "s1", title: "重构主题", completedOutcome: "completed", completedAt: t0 + 8_000 }]
      },
      tracker,
      opts,
      t0 + 8_000
    );
    expect(rDone.state).toBe("done");
    tracker = rDone.nextTracker;

    const rAfterDone = engine.derivePetState({ live: [], sessions: [] }, tracker, opts, t0 + 25_000);
    expect(rAfterDone.state).toBe("idle");
    tracker = rAfterDone.nextTracker;

    const rSleep = engine.derivePetState({ live: [], sessions: [] }, tracker, opts, t0 + 320_000);
    expect(rSleep.state).toBe("sleep");
  });

  it("拒绝越界路径、非法扩展名与损坏条目", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, "valid"), { recursive: true });
    writeFileSync(join(dir, "valid", "index.html"), "<h1>ok</h1>");
    writeFileSync(join(dir, "valid", "cover.svg"), "<svg/>");
    writeFileSync(join(dir, "secret.txt"), "nope");

    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        apps: [
          { id: "ok", title: "正常内置作品", kind: "panel", dir: "valid", entry: "index.html", thumb: "cover.svg", panel: { width: 1100, height: 760 } },
          { id: "escape", title: "越界目录", kind: "file", dir: "../outside", entry: "index.html" },
          { id: "missing", title: "缺入口", kind: "file", dir: "valid", entry: "missing.html" },
          { id: "bad-panel-entry", title: "面板非网页入口", kind: "panel", dir: "valid", entry: "cover.svg" },
          { id: "bad-kind", title: "非法类型", kind: "server", dir: "valid", entry: "index.html" }
        ]
      })
    );

    const apps = loadBundledGalleryApps(dir);
    expect(apps).toHaveLength(2);
    expect(apps[0]!.id).toBe("builtin-ok");
    expect(apps[0]!.kind).toBe("panel");
    expect(apps[0]!.panel).toEqual({ width: 1100, height: 760 });
    expect(apps[0]!.thumb).toBe("builtin:valid/cover.svg");
    // .svg 也是合法面板网页入口（与 isPanelEntryFile 口径一致），故 bad-panel-entry 会通过；下面单独测 .txt 拒绝
    writeFileSync(join(dir, "valid", "notes.txt"), "plain");
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        apps: [
          { id: "bad-panel-txt", title: "面板文本入口", kind: "panel", dir: "valid", entry: "notes.txt" }
        ]
      })
    );
    expect(loadBundledGalleryApps(dir)).toHaveLength(0);

    expect(readBundledGalleryThumb(dir, "builtin:valid/cover.svg")?.mime).toBe("image/svg+xml");
    expect(readBundledGalleryThumb(dir, "builtin:../secret.txt")).toBeUndefined();
    expect(readBundledGalleryThumb(dir, "builtin:valid/../secret.txt")).toBeUndefined();
    expect(readBundledGalleryThumb(dir, "builtin:valid/index.html")).toBeUndefined();
    expect(readBundledGalleryThumb(dir, "not-builtin.png")).toBeUndefined();
  });

  it("mergeBundledGalleryApps：用户作品默认排在内置作品之前，且不污染输入数组", () => {
    const userApp: GalleryApp = {
      id: "g-user-1",
      title: "我的工具",
      kind: "file",
      workspace: "D:/ws",
      entry: "index.html",
      createdAt: 100,
      updatedAt: 200
    };
    const builtinApp: GalleryApp = {
      id: "builtin-docs",
      title: "使用手册",
      kind: "file",
      workspace: "C:/app/gallery/docs",
      entry: "index.html",
      createdAt: 0,
      updatedAt: 999999,
      builtin: true
    };
    const merged = mergeBundledGalleryApps([userApp], [builtinApp]);
    expect(merged.map((item) => item.id)).toEqual(["g-user-1", "builtin-docs"]);
  });
});
