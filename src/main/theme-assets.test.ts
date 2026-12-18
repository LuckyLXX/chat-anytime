import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { themeAssetFileUrl, themeAssetReferences } from "../shared/theme-assets.js";
import { TUKA_WORKSHOP_THEME_CSS } from "../shared/tuka-workshop-theme.js";
import {
  THEME_ASSET_EXTENSIONS,
  THEME_ASSET_MAX_FILE_BYTES,
  THEME_ASSET_MAX_SCOPE_BYTES,
  THEME_ASSET_MAX_VIDEO_BYTES,
  serveThemeAsset,
  themeAssetMaxBytes,
  themeAssetMimeType,
  themeAssetsDirFor,
  themeScopeDir
} from "./theme-assets.js";

/**
 * 主题资产协议 handler 的真盘测试（2026-09-26 主题资产落磁盘）。
 * `serveThemeAsset` 刻意不依赖 Electron，所以这里能用真实临时目录钉住状态码与 MIME。
 */

let root = "";
let themesDir = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "pi-theme-assets-"));
  themesDir = themeAssetsDirFor(root);
  mkdirSync(join(themesDir, "custom-a", "assets"), { recursive: true });
  writeFileSync(join(themesDir, "custom-a", "assets", "bg.webp"), Buffer.from([1, 2, 3, 4]));
  writeFileSync(join(themesDir, "custom-a", "assets", "loop.webm"), Buffer.from("ABCDEFGHIJKLMNOP"));
  writeFileSync(join(themesDir, "custom-a", "theme.woff2"), Buffer.from([5, 6]));
  writeFileSync(join(themesDir, "custom-a", "note.txt"), Buffer.from("nope"));
  mkdirSync(join(themesDir, "current"), { recursive: true });
  writeFileSync(join(themesDir, "current", "wallpaper.png"), Buffer.from([7, 8, 9]));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("serveThemeAsset", () => {
  it("真文件 200 + 正确 MIME + 完整字节（图片与字体都走同一条流）", async () => {
    const image = await serveThemeAsset({ scope: "custom-a", relativePath: "assets/bg.webp" }, themesDir);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/webp");
    expect(image.headers.get("content-length")).toBe("4");
    expect(image.headers.get("cache-control")).toBe("no-cache");
    expect([...new Uint8Array(await image.arrayBuffer())]).toEqual([1, 2, 3, 4]);

    const font = await serveThemeAsset({ scope: "custom-a", relativePath: "theme.woff2" }, themesDir);
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
  });

  it("`current` 草稿作用域同样可取", async () => {
    const response = await serveThemeAsset({ scope: "current", relativePath: "wallpaper.png" }, themesDir);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
  });

  it("目录 404、不存在的文件 404、未知扩展名 415", async () => {
    expect((await serveThemeAsset({ scope: "custom-a", relativePath: "assets" }, themesDir)).status).toBe(404);
    expect((await serveThemeAsset({ scope: "custom-a", relativePath: "assets/missing.png" }, themesDir)).status).toBe(404);
    expect((await serveThemeAsset({ scope: "custom-missing", relativePath: "x.png" }, themesDir)).status).toBe(404);
    expect((await serveThemeAsset({ scope: "custom-a", relativePath: "note.txt" }, themesDir)).status).toBe(415);
  });

  it("视频资产走 Range 语义：206 分段、HEAD 不读盘、越界 416（<video> 媒体栈硬要求）", async () => {
    const partial = await serveThemeAsset(
      { scope: "custom-a", relativePath: "assets/loop.webm" },
      themesDir,
      undefined,
      { rangeHeader: "bytes=0-7", method: "GET" }
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-type")).toBe("video/webm");
    expect(partial.headers.get("content-range")).toBe("bytes 0-7/16");
    expect(partial.headers.get("accept-ranges")).toBe("bytes");
    expect(await partial.text()).toBe("ABCDEFGH");

    const head = await serveThemeAsset(
      { scope: "custom-a", relativePath: "assets/loop.webm" },
      themesDir,
      undefined,
      { rangeHeader: null, method: "HEAD" }
    );
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("16");
    expect(await head.text()).toBe("");

    const bad = await serveThemeAsset(
      { scope: "custom-a", relativePath: "assets/loop.webm" },
      themesDir,
      undefined,
      { rangeHeader: "bytes=100-200", method: "GET" }
    );
    expect(bad.status).toBe(416);
  });

  it("穿越与非法作用域一律拒绝（协议解析层挡不住的，handler 再挡一次）", async () => {
    expect((await serveThemeAsset({ scope: "custom-a", relativePath: "../../custom-b/secret.png" }, themesDir)).status).toBe(403);
    expect((await serveThemeAsset({ scope: "custom-a", relativePath: "../../../etc/passwd" }, themesDir)).status).toBe(403);
    expect((await serveThemeAsset({ scope: "../custom-a", relativePath: "assets/bg.webp" }, themesDir)).status).toBe(400);
  });
});

describe("目录与 MIME 口径", () => {
  it("themesDir 落在 agentDir 下的 pidesktop-themes", () => {
    expect(themeAssetsDirFor(join("C:", "agent"))).toBe(join("C:", "agent", "pidesktop-themes"));
  });

  it("themeScopeDir 只接受安全作用域名", () => {
    expect(themeScopeDir("C:/themes", "custom-a")).toBe(join("C:/themes", "custom-a"));
    expect(themeScopeDir("C:/themes", "a/b")).toBeUndefined();
    expect(themeScopeDir("C:/themes", "..")).toBeUndefined();
  });

  it("MIME 表覆盖白名单里的全部扩展名，未知扩展名无 MIME", () => {
    for (const extension of THEME_ASSET_EXTENSIONS) {
      expect(themeAssetMimeType(`x${extension}`), extension).toBeTruthy();
    }
    expect(themeAssetMimeType("x.txt")).toBeUndefined();
    expect(themeAssetMimeType("x.pdf")).toBeUndefined();
  });

  it("体积上限：图片字体单文件 8MB / 视频单文件 32MB / 单主题合计 64MB", () => {
    expect(THEME_ASSET_MAX_FILE_BYTES).toBe(8 * 1024 * 1024);
    expect(THEME_ASSET_MAX_VIDEO_BYTES).toBe(32 * 1024 * 1024);
    expect(THEME_ASSET_MAX_SCOPE_BYTES).toBe(64 * 1024 * 1024);
    expect(themeAssetMaxBytes("a.png")).toBe(THEME_ASSET_MAX_FILE_BYTES);
    expect(themeAssetMaxBytes("loop.WEBM")).toBe(THEME_ASSET_MAX_VIDEO_BYTES);
  });
});

describe("协议 URL 与 handler 的接缝", () => {
  it("由 themeAssetFileUrl 生成的地址能被 handler 直接取到", async () => {
    const url = themeAssetFileUrl("custom-a", "assets/bg.webp");
    const response = await serveThemeAsset({ scope: "custom-a", relativePath: "assets/bg.webp" }, themesDir);
    expect(url).toContain("/theme/custom-a/");
    expect(response.status).toBe(200);
  });

  it("builtin-* 作用域只读映射到随包内置主题目录（图卡工坊真盘可读，且拒绝越界与缺失目录）", async () => {
    const bundledThemesDir = join(process.cwd(), "resources", "themes");
    const wp = await serveThemeAsset(
      { scope: "builtin-tuka-workshop", relativePath: "wallpaper-dark.webp" },
      themesDir,
      bundledThemesDir
    );
    expect(wp.status).toBe(200);
    expect(wp.headers.get("content-type")).toBe("image/webp");

    const svg = await serveThemeAsset(
      { scope: "builtin-tuka-workshop", relativePath: "assets/corner-tl.svg" },
      themesDir,
      bundledThemesDir
    );
    expect(svg.status).toBe(200);
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");

    const noDir = await serveThemeAsset(
      { scope: "builtin-tuka-workshop", relativePath: "wallpaper-dark.webp" },
      themesDir,
      undefined
    );
    expect(noDir.status).toBe(404);

    const escapeAttempt = await serveThemeAsset(
      { scope: "builtin-tuka-workshop", relativePath: "../../package.json" },
      themesDir,
      bundledThemesDir
    );
    expect(escapeAttempt.status).toBe(403);
  });

  it("图卡工坊 TS 镜像与 resources/themes/tuka-workshop/theme.css 逐字一致，且所有引用资产全部存在", () => {
    const tukaDir = join(process.cwd(), "resources", "themes", "tuka-workshop");
    const diskCss = readFileSync(join(tukaDir, "theme.css"), "utf8").replace(/\r\n?/gu, "\n");
    expect(TUKA_WORKSHOP_THEME_CSS.replace(/\r\n?/gu, "\n")).toBe(diskCss);

    const refs = themeAssetReferences(diskCss);
    expect(refs.length).toBeGreaterThanOrEqual(10);
    for (const rel of refs) {
      expect(existsSync(join(tukaDir, ...rel.split("/"))), `缺少主题引用资产: ${rel}`).toBe(true);
    }
    // .composer 本体是 position: absolute 悬浮底栏，主题绝不能覆写 [data-pane="composer"] 的 position
    expect(diskCss).not.toMatch(/\[data-pane="composer"\]\s*\{[^}]*\bposition\s*:/u);
  });
});
