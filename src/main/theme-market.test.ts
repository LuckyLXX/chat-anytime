import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import type { CustomThemeDefinition } from "../shared/protocol.js";
import {
  deriveThemeMarketUrlFromGallery,
  isStaticThemeMarketUrl,
  normalizeThemeMarketBaseUrl,
  rewriteThemeCssAssetUrlsToHttp,
  suggestThemeSlug
} from "../shared/theme-market.js";
import { migrateSettings, normalizeThemeMarket } from "./settings.js";
import {
  installCatthemeBufferToDisk,
  packageDirectoryToCattheme,
  packageLocalThemeToCattheme,
  verifyCatthemeBuffer
} from "./theme-package.js";
import {
  themeMarketDetail,
  themeMarketDownloadPackage,
  themeMarketList,
  themeMarketPing,
  themeMarketUploadPackage
} from "./theme-market-client.js";
import type { MarketFetch } from "./gallery-market-client.js";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function jsonResp(payload: unknown, status = 200) {
  return {
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    arrayBuffer: async () => new ArrayBuffer(0)
  };
}

const SAMPLE_THEME_CSS = `/* Theme Name: 深海星潮
 * 柔蓝微光双模式壁纸主题
 */
:root[data-theme-effective="light"] {
  --chat-bg-image: url("wallpaper-light.webp");
  --surface: #f2f8ff;
  --user-bubble: #dcebfa;
  --accent: #2563eb;
}
:root[data-theme-effective="dark"] {
  --chat-bg-image: url("assets/wallpaper-dark.webp");
  --surface: #0c1926;
  --user-bubble: #132a40;
  --accent: #38bdf8;
}`;

describe("主题商店共享协议与设置迁移", () => {
  it("地址归一化、作品市场同服务推导与 CSS 预览 URL 改写", () => {
    expect(normalizeThemeMarketBaseUrl("http://market.local:8788/themes/")).toBe("http://market.local:8788/themes");
    expect(isStaticThemeMarketUrl("https://cdn.local/themes/index.json")).toBe(true);
    expect(isStaticThemeMarketUrl("http://market.local:8788/themes")).toBe(false);
    expect(() => normalizeThemeMarketBaseUrl("ftp://bad.local")).toThrow();
    expect(() => normalizeThemeMarketBaseUrl("http://bad.local/themes?x=1")).toThrow();

    expect(deriveThemeMarketUrlFromGallery("http://market.local:8788/")).toBe("http://market.local:8788/themes");
    expect(deriveThemeMarketUrlFromGallery("http://market.local:8788/sub")).toBe("http://market.local:8788/sub/themes");
    expect(deriveThemeMarketUrlFromGallery("https://cdn.local/works/index.json")).toBeUndefined();
    expect(suggestThemeSlug("Forest Holiday 2026")).toBe("forest-holiday-2026");

    const rewritten = rewriteThemeCssAssetUrlsToHttp(
      SAMPLE_THEME_CSS,
      "http://market.local:8788/api/v1/themes/deep-sea/assets",
      "1.0.0"
    );
    expect(rewritten).toContain('url("http://market.local:8788/api/v1/themes/deep-sea/assets/wallpaper-light.webp?v=1.0.0")');
    expect(rewritten).toContain('url("http://market.local:8788/api/v1/themes/deep-sea/assets/assets/wallpaper-dark.webp?v=1.0.0")');
  });

  it("migrateSettings 完整保留 themeMarket 与 customThemes[i].market", () => {
    expect(normalizeThemeMarket({ baseUrl: "http://host:8788/themes/", name: "团队主题商店" })).toEqual({
      baseUrl: "http://host:8788/themes",
      name: "团队主题商店"
    });
    const migrated = migrateSettings({
      themeMarket: { baseUrl: "http://host:8788/themes/", name: "团队主题" },
      appearance: {
        theme: "dark",
        customThemes: [
          {
            id: "custom-1",
            name: "深海星潮",
            css: SAMPLE_THEME_CSS,
            market: {
              slug: "Deep-Sea",
              version: "1.2.0",
              author: "Alice",
              tags: ["双模式", "壁纸"],
              marketBaseUrl: "http://host:8788/themes/"
            }
          }
        ]
      }
    });
    expect(migrated.settings.themeMarket).toEqual({ baseUrl: "http://host:8788/themes", name: "团队主题" });
    expect(migrated.settings.appearance.customThemes[0]?.market).toEqual({
      slug: "deep-sea",
      version: "1.2.0",
      author: "Alice",
      tags: ["双模式", "壁纸"],
      marketBaseUrl: "http://host:8788/themes"
    });
  });
});

describe(".cattheme 本地打包、强校验与落盘安装", () => {
  it("本地自定义主题打包 -> 验签 -> 安装到目标主题目录完整闭环", async () => {
    const srcThemesDir = tempDir("src-themes-");
    const themeId = "custom-local-1";
    mkdirSync(join(srcThemesDir, themeId, "assets"), { recursive: true });
    writeFileSync(join(srcThemesDir, themeId, "wallpaper-light.webp"), Buffer.from("light-webp-data"));
    writeFileSync(join(srcThemesDir, themeId, "assets", "wallpaper-dark.webp"), Buffer.from("dark-webp-data"));

    const localTheme: CustomThemeDefinition = { id: themeId, name: "深海星潮", css: SAMPLE_THEME_CSS };
    const packaged = await packageLocalThemeToCattheme({
      theme: localTheme,
      themesDir: srcThemesDir,
      meta: { slug: "deep-sea", version: "1.0.0", name: "深海星潮", author: "Alice", tags: ["双模式", "壁纸"] },
      readme: "# 深海星潮\n推荐壁纸透明度 30%。"
    });

    expect(packaged.assetCount).toBe(2);
    const verified = await verifyCatthemeBuffer(packaged.buffer);
    expect(verified.manifest.slug).toBe("deep-sea");
    expect(verified.manifest.modes).toEqual(["light", "dark"]);
    expect(verified.readme).toContain("推荐壁纸透明度");

    const dstThemesDir = tempDir("dst-themes-");
    const installed = await installCatthemeBufferToDisk({
      archiveBytes: packaged.buffer,
      themesDir: dstThemesDir,
      themeId: "custom-installed-1"
    });
    expect(installed.assetCount).toBe(2);
    expect(readFileSync(join(dstThemesDir, "custom-installed-1", "wallpaper-light.webp")).toString()).toBe("light-webp-data");
    expect(readFileSync(join(dstThemesDir, "custom-installed-1", "assets", "wallpaper-dark.webp")).toString()).toBe("dark-webp-data");
  });

  it("本地主题目录打包自动收集 CSS、引用资产与 README", async () => {
    const dir = tempDir("dir-theme-");
    mkdirSync(join(dir, "assets"), { recursive: true });
    writeFileSync(join(dir, "theme.css"), SAMPLE_THEME_CSS, "utf8");
    writeFileSync(join(dir, "wallpaper-light.webp"), Buffer.from("w-light"));
    writeFileSync(join(dir, "assets", "wallpaper-dark.webp"), Buffer.from("w-dark"));
    writeFileSync(join(dir, "README.md"), "# 目录主题说明", "utf8");

    const packaged = await packageDirectoryToCattheme({ dirPath: dir });
    expect(packaged.manifest.name).toBe("深海星潮");
    expect(packaged.assetCount).toBe(2);
    const verified = await verifyCatthemeBuffer(packaged.buffer);
    expect(verified.readme).toBe("# 目录主题说明");
  });

  it("拒绝 sha256 被篡改的主题包且不留残余文件", async () => {
    const dir = tempDir("tamper-theme-");
    writeFileSync(join(dir, "theme.css"), SAMPLE_THEME_CSS, "utf8");
    const packaged = await packageDirectoryToCattheme({ dirPath: dir });

    const tamperedZip = await JSZip.loadAsync(packaged.buffer);
    tamperedZip.file("files/theme.css", ":root { --accent: #ff0000; }");
    const badBytes = await tamperedZip.generateAsync({ type: "nodebuffer" });

    const dstThemesDir = tempDir("tamper-dst-");
    await expect(installCatthemeBufferToDisk({
      archiveBytes: badBytes,
      themesDir: dstThemesDir,
      themeId: "custom-bad"
    })).rejects.toThrow(/大小与清单不符|sha256/u);
    expect(existsSync(join(dstThemesDir, "custom-bad"))).toBe(false);
  });
});

describe("主题商店客户端（REST API & 静态索引）与 store 归约", () => {
  it("REST API 模式完整支持 ping / list / detail / download(sha256) / upload", async () => {
    const pkgBytes = Buffer.from("fake-cattheme-bytes");
    const pkgSha = createHash("sha256").update(pkgBytes).digest("hex");
    const calls: string[] = [];

    const mockFetch: MarketFetch = async (url, _signal, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/api/v1/themes/ping")) {
        return jsonResp({ ok: true, data: { name: "团队主题商店", version: "1.1.0", themeCount: 3, supportsUpload: true } });
      }
      if (url.includes("/api/v1/themes?")) {
        return jsonResp({
          ok: true,
          data: {
            name: "团队主题商店",
            total: 1,
            items: [{
              slug: "frost",
              name: "霜焰",
              version: "1.0.0",
              modes: ["light", "dark"],
              hasWallpaper: true,
              lightWallpaperUrl: "./api/v1/themes/frost/assets/wallpaper-light.webp",
              assetCount: 2,
              downloads: 9
            }]
          }
        });
      }
      if (url.includes("/api/v1/themes/frost/download")) {
        return {
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === "x-content-sha256" ? pkgSha : null) },
          json: async () => ({}),
          text: async () => "",
          arrayBuffer: async () => pkgBytes.buffer.slice(pkgBytes.byteOffset, pkgBytes.byteOffset + pkgBytes.byteLength)
        };
      }
      if (url.includes("/api/v1/themes/frost")) {
        return jsonResp({
          ok: true,
          data: {
            theme: { slug: "frost", name: "霜焰", version: "1.0.0", modes: ["light", "dark"], hasWallpaper: true, assetCount: 2, downloads: 9 },
            css: SAMPLE_THEME_CSS,
            assetBaseUrl: "./api/v1/themes/frost/assets",
            versions: [{ version: "1.0.0", sha256: pkgSha }]
          }
        });
      }
      if (init?.method === "POST" && url.includes("/api/v1/themes")) {
        return jsonResp({ ok: true, data: { slug: "frost", version: "1.0.1", replaced: false } }, 201);
      }
      return jsonResp({ ok: false, error: { message: "not found" } }, 404);
    };

    const ping = await themeMarketPing("http://market.local:8788/themes", mockFetch);
    expect(ping.mode).toBe("api");
    expect(ping.themeCount).toBe(3);

    const list = await themeMarketList("http://market.local:8788/themes", { sortBy: "updated_at", order: "desc", page: 1, pageSize: 24 }, mockFetch);
    expect(list.total).toBe(1);
    expect(list.themes[0]?.lightWallpaperUrl).toBe("http://market.local:8788/themes/api/v1/themes/frost/assets/wallpaper-light.webp");

    const detail = await themeMarketDetail("http://market.local:8788/themes", "frost", "1.0.0", mockFetch);
    expect(detail.css).toContain("--chat-bg-image");
    expect(detail.assetBaseUrl).toBe("http://market.local:8788/themes/api/v1/themes/frost/assets");

    const dl = await themeMarketDownloadPackage("http://market.local:8788/themes", "frost", "1.0.0", mockFetch);
    expect(dl.sha256).toBe(pkgSha);

    const up = await themeMarketUploadPackage("http://market.local:8788/themes", pkgBytes, { token: "tok" }, mockFetch);
    expect(up.slug).toBe("frost");
    expect(up.version).toBe("1.0.1");
    expect(calls.some((c) => c.startsWith("POST http://market.local:8788/themes/api/v1/themes"))).toBe(true);
  });
});
