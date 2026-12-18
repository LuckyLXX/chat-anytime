import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import type { GalleryApp } from "../shared/gallery.js";
import {
  commitGalleryPackageImport,
  exportGalleryPackage,
  inspectGalleryPackage
} from "./gallery-package.js";
import {
  marketDetail,
  marketDownloadPackage,
  marketList,
  marketPing,
  marketUploadPackage
} from "./gallery-market-client.js";
import {
  themeMarketDetail,
  themeMarketDownloadPackage,
  themeMarketList,
  themeMarketPing,
  themeMarketUploadPackage
} from "./theme-market-client.js";
import { installCatthemeBufferToDisk, packageLocalThemeToCattheme } from "./theme-package.js";
import { rewriteThemeCssAssetUrlsToHttp } from "../shared/theme-market.js";
import { galleryAppsDirFor, galleryThumbsDirFor, writeGalleryThumb } from "./gallery-store.js";

// 直接导入独立服务端模块做真 HTTP 闭环验证
// @ts-expect-error 独立服务端为纯 ESM .mjs，无 .d.ts 声明
import { createMarketServer } from "../../services/gallery-market-server/src/app.mjs";

const tempDirs: string[] = [];
const activeServers: Array<{ close: (cb?: () => void) => void }> = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startTestMarket(opts: { uploadToken?: string; basePath?: string; marketName?: string } = {}) {
  const dataDir = tempDir("market-data-");
  const { server } = createMarketServer({
    dataDir,
    marketName: opts.marketName ?? "测试内网作品市场",
    uploadToken: opts.uploadToken ?? "",
    basePath: opts.basePath ?? ""
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  activeServers.push(server);
  const port = (server.address() as AddressInfo).port;
  const prefix = opts.basePath ? `/${opts.basePath.replace(/^\/+|\/+$/gu, "")}` : "";
  return { baseUrl: `http://127.0.0.1:${port}${prefix}`, dataDir, server };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("自托管作品市场服务端 ↔ 桌面端真实 HTTP 端到端闭环", () => {
  it("打包 → Token 鉴权上架 → 列表/详情/封面 → 下载校验 → 安全导入 → 升级 → 下架", async () => {
    const { baseUrl } = await startTestMarket({
      uploadToken: "secret-team-token",
      basePath: "/works",
      marketName: "研发部作品市场"
    });

    // 1. 内置 Web 页面可访问 + ping 返回正确元数据
    const webRes = await fetch(`${baseUrl}/`);
    expect(webRes.status).toBe(200);
    expect(await webRes.text()).toContain("研发部作品市场");

    const ping = await marketPing(baseUrl);
    expect(ping.mode).toBe("api");
    expect(ping.name).toBe("研发部作品市场");
    expect(ping.supportsUpload).toBe(true);
    expect(ping.requiresToken).toBe(true);
    expect(ping.workCount).toBe(0);

    // 2. 创作者在本地导出 v1.0.0 .catapp
    const authorWs = tempDir("author-ws-");
    writeFileSync(join(authorWs, "index.html"), "<!doctype html><h1>Pomodoro v1</h1>", "utf8");
    writeFileSync(join(authorWs, "README.md"), "# 番茄计时器\n轻量面板工具", "utf8");
    const authorAgent = tempDir("author-agent-");
    const authorThumbs = galleryThumbsDirFor(authorAgent);
    writeGalleryThumb(authorThumbs, "gallery-p1.png", Buffer.from("png-cover-v1"));

    const authorApp: GalleryApp = {
      id: "author-p1",
      title: "番茄计时器",
      description: "专注倒计时面板",
      kind: "panel",
      workspace: authorWs,
      entry: "index.html",
      panel: { mode: "window", width: 320, height: 240 },
      capabilities: ["ai.complete"],
      thumb: "gallery-p1.png",
      tags: ["效率", "面板"],
      createdAt: 1,
      updatedAt: 1
    };

    const pkgV1Path = join(tempDir("pkg-v1-"), "pomodoro-1.0.0.catapp");
    await exportGalleryPackage({
      app: authorApp,
      options: { appId: authorApp.id, slug: "pomodoro", version: "1.0.0", title: "番茄计时器", author: "Bob" },
      outputPath: pkgV1Path,
      thumbsDir: authorThumbs
    });
    const pkgV1Bytes = readFileSync(pkgV1Path);

    // 3. 未带 Token 上架必须被 401 拒绝
    await expect(marketUploadPackage(baseUrl, pkgV1Bytes)).rejects.toThrow("401");

    // 4. 带正确 Token 上架 v1.0.0 成功
    const up1 = await marketUploadPackage(baseUrl, pkgV1Bytes, {
      token: "secret-team-token",
      changelog: "首个版本发布"
    });
    expect(up1.slug).toBe("pomodoro");
    expect(up1.version).toBe("1.0.0");
    expect(up1.replaced).toBe(false);

    // 5. 同版本未勾 overwrite 必须被 409 拒绝；勾 overwrite 允许覆盖
    await expect(marketUploadPackage(baseUrl, pkgV1Bytes, { token: "secret-team-token" })).rejects.toThrow("409");
    const up1Overwrite = await marketUploadPackage(baseUrl, pkgV1Bytes, { token: "secret-team-token", overwrite: true });
    expect(up1Overwrite.replaced).toBe(true);

    // 6. 发布 v1.1.0，验证版本排序与列表/详情/封面读取
    writeFileSync(join(authorWs, "index.html"), "<!doctype html><h1>Pomodoro v1.1</h1>", "utf8");
    const pkgV2Path = join(tempDir("pkg-v2-"), "pomodoro-1.1.0.catapp");
    await exportGalleryPackage({
      app: authorApp,
      options: { appId: authorApp.id, slug: "pomodoro", version: "1.1.0", title: "番茄计时器", author: "Bob" },
      outputPath: pkgV2Path,
      thumbsDir: authorThumbs
    });
    await marketUploadPackage(baseUrl, readFileSync(pkgV2Path), {
      token: "secret-team-token",
      changelog: "支持自定义时长"
    });

    const listed = await marketList(baseUrl, { sortBy: "updated_at", order: "desc", page: 1, pageSize: 20, pureFrontend: true });
    expect(listed.total).toBe(1);
    expect(listed.works[0]?.version).toBe("1.1.0");
    expect(listed.works[0]?.coverUrl).toContain(`${baseUrl}/api/v1/works/pomodoro/cover`);

    const coverRes = await fetch(listed.works[0]!.coverUrl!);
    expect(coverRes.status).toBe(200);
    expect(coverRes.headers.get("content-type")).toBe("image/png");

    const detail = await marketDetail(baseUrl, "pomodoro");
    expect(detail.versions.map((v) => v.version)).toEqual(["1.1.0", "1.0.0"]);
    expect(detail.readme).toContain("番茄计时器");

    // 7. 另一位用户下载并走客户端完整安全预检 + 原子导入
    const downloaded = await marketDownloadPackage(baseUrl, "pomodoro", "1.1.0");
    const dlCachePath = join(tempDir("dl-cache-"), "pomodoro-1.1.0.catapp");
    writeFileSync(dlCachePath, downloaded.bytes);

    const receiverAgent = tempDir("receiver-agent-");
    const inspect = await inspectGalleryPackage({
      packagePath: dlCachePath,
      existingApps: [],
      marketBaseUrl: baseUrl
    });
    expect(inspect.manifest.version).toBe("1.1.0");
    expect(inspect.securityLevel).toBe("capabilities");

    const installed = await commitGalleryPackageImport({
      options: {
        packagePath: dlCachePath,
        approvedCapabilities: ["ai.complete"],
        source: "market",
        marketBaseUrl: baseUrl
      },
      existingApps: [],
      appsDir: galleryAppsDirFor(receiverAgent),
      thumbsDir: galleryThumbsDirFor(receiverAgent)
    });
    expect(installed.app.source).toBe("market");
    expect(installed.app.package?.marketBaseUrl).toBe(baseUrl);
    expect(readFileSync(join(installed.app.workspace, "index.html"), "utf8")).toContain("Pomodoro v1.1");

    // 下载计数已自增为 1
    const afterDl = await marketDetail(baseUrl, "pomodoro");
    expect(afterDl.downloads).toBe(1);

    // 8. 等长篡改包内容上传被服务端 sha256 校验严格拒绝
    const badZip = await JSZip.loadAsync(pkgV1Bytes);
    badZip.file("files/index.html", "<!doctype html><h1>Pomodoro XX</h1>");
    const badBytes = await badZip.generateAsync({ type: "nodebuffer" });
    await expect(marketUploadPackage(baseUrl, badBytes, { token: "secret-team-token", overwrite: true })).rejects.toThrow("sha256");

    // 9. DELETE 下架（需鉴权）
    const delFail = await fetch(`${baseUrl}/api/v1/works/pomodoro`, { method: "DELETE" });
    expect(delFail.status).toBe(401);
    const delOk = await fetch(`${baseUrl}/api/v1/works/pomodoro`, {
      method: "DELETE",
      headers: { Authorization: "Bearer secret-team-token" }
    });
    expect(delOk.status).toBe(200);
    const afterDel = await marketList(baseUrl, { sortBy: "updated_at", order: "desc", page: 1, pageSize: 20 });
    expect(afterDel.total).toBe(0);
    expect(existsSync(join(installed.app.workspace, "index.html"))).toBe(true); // 客户端已安装副本不受市场下架影响
  });

  it("Web 门户 multipart/form-data 表单上传正常工作", async () => {
    const { baseUrl } = await startTestMarket();
    const ws = tempDir("mp-ws-");
    writeFileSync(join(ws, "index.html"), "<h1>Web Upload</h1>", "utf8");
    const app: GalleryApp = {
      id: "mp-1",
      title: "表单上传作品",
      kind: "file",
      workspace: ws,
      entry: "index.html",
      createdAt: 1,
      updatedAt: 1
    };
    const out = join(tempDir("mp-out-"), "form-work-1.0.0.catapp");
    await exportGalleryPackage({
      app,
      options: { appId: app.id, slug: "form-work", version: "1.0.0", title: "表单上传作品" },
      outputPath: out,
      thumbsDir: tempDir("mp-thumbs-")
    });

    const fd = new FormData();
    fd.append("file", new Blob([new Uint8Array(readFileSync(out))], { type: "application/octet-stream" }), "form-work-1.0.0.catapp");
    fd.append("changelog", "通过 Web 表单上传");
    const res = await fetch(`${baseUrl}/api/v1/works`, { method: "POST", body: fd });
    expect(res.status).toBe(201);
    const body = await res.json() as { ok: boolean; data: { slug: string; version: string } };
    expect(body.ok).toBe(true);
    expect(body.data.slug).toBe("form-work");
  });

  it("服务端拒绝启动命令携带发布者本机绝对路径的包，放行 ${APP_DIR} 便携命令包", async () => {
    const { baseUrl } = await startTestMarket();
    const ws = tempDir("srv-mkt-ws-");
    writeFileSync(join(ws, "server.mjs"), "console.log('ok')", "utf8");
    const srvApp: GalleryApp = {
      id: "srv-mkt-1",
      title: "便携服务作品",
      kind: "server",
      workspace: ws,
      entry: ".",
      command: `cd /d "${ws}" && node "${join(ws, "server.mjs")}"`,
      url: "http://127.0.0.1:8788",
      createdAt: 1,
      updatedAt: 1
    };

    // 导出自动便携化为 ${APP_DIR}，服务端应放行上架
    const cleanOut = join(tempDir("srv-mkt-out-"), "portable-1.0.0.catapp");
    await exportGalleryPackage({
      app: srvApp,
      options: { appId: srvApp.id, slug: "portable-service", version: "1.0.0", title: "便携服务作品" },
      outputPath: cleanOut,
      thumbsDir: tempDir("srv-mkt-thumbs-")
    });
    const okUpload = await marketUploadPackage(baseUrl, readFileSync(cleanOut));
    expect(okUpload.slug).toBe("portable-service");

    // 伪造一个把发布者本机盘符硬编码进 service.command 的包：服务端必须拒绝
    const badZip = await JSZip.loadAsync(readFileSync(cleanOut));
    const manifest = JSON.parse(await badZip.file("pidesktop-work.json")!.async("string")) as Record<string, unknown>;
    (manifest.service as Record<string, unknown>).command = 'node "D:\\MyLocalPC\\works\\server.mjs"';
    badZip.file("pidesktop-work.json", JSON.stringify(manifest, null, 2));
    const badBytes = await badZip.generateAsync({ type: "nodebuffer" });
    await expect(marketUploadPackage(baseUrl, badBytes, { overwrite: true })).rejects.toThrow("本机绝对路径");
  });

  it("流式解压在超限时立即中止，拒绝压缩炸弹式作品包", async () => {
    // @ts-expect-error 纯 JS 独立服务端模块，无 d.ts
    const { verifyCatappBuffer } = await import("../../services/gallery-market-server/src/package-verify.mjs");
    const ws = tempDir("bomb-ws-");
    writeFileSync(join(ws, "index.html"), "A".repeat(64 * 1024), "utf8");
    const bombOut = join(tempDir("bomb-out-"), "zip-bomb-1.0.0.catapp");
    await exportGalleryPackage({
      app: { id: "bomb-1", title: "Zip Bomb", kind: "file", workspace: ws, entry: "index.html", createdAt: 1, updatedAt: 1 },
      options: { appId: "bomb-1", slug: "zip-bomb", version: "1.0.0", title: "Zip Bomb" },
      outputPath: bombOut,
      thumbsDir: tempDir("bomb-thumbs-")
    });
    const compressed = readFileSync(bombOut);
    expect(compressed.length).toBeLessThan(8 * 1024);
    // 给 verifyCatappBuffer 设 16KB 总上限：包体仅 ~1KB 可过压缩上限，但解压流在 16KB 处立即截停拒绝
    await expect(verifyCatappBuffer(compressed, 16 * 1024)).rejects.toThrow("超过上限");
  });

  it("共用同一服务端按 URL 区分主题商店（/themes 与 /api/v1/themes/*）：本地打包发布 → 预览资产直出 → 下载安装 → 原始 zip 上传 → 升级下架", async () => {
    const { baseUrl } = await startTestMarket({
      uploadToken: "theme-secret",
      marketName: "研发部作品市场"
    });
    const themeStoreUrl = `${baseUrl}/themes`;

    // 1. 同一服务端不同 URL 的 Web 门户均可访问且包含互相切换导航
    const worksWeb = await (await fetch(`${baseUrl}/`)).text();
    const themesWeb = await (await fetch(themeStoreUrl)).text();
    expect(worksWeb).toContain("研发部作品市场");
    expect(worksWeb).toContain("/themes");
    expect(themesWeb).toContain("研发部主题商店");
    expect(themesWeb).toContain("/api/v1/themes");

    // 2. 主题商店 ping 同时支持根地址与 /themes 子路径
    const pingSub = await themeMarketPing(themeStoreUrl);
    const pingRoot = await themeMarketPing(baseUrl);
    expect(pingSub.mode).toBe("api");
    expect(pingSub.themeCount).toBe(0);
    expect(pingSub.requiresToken).toBe(true);
    expect(pingRoot.name).toBe("研发部主题商店");

    // 3. 本地自定义主题打包（带浅色 / 深色壁纸资产）
    const authorThemesDir = tempDir("author-themes-");
    mkdirSync(join(authorThemesDir, "custom-aurora", "assets"), { recursive: true });
    const lightWpBytes = Buffer.from("light-aurora-webp");
    const darkWpBytes = Buffer.from("dark-aurora-webp");
    writeFileSync(join(authorThemesDir, "custom-aurora", "wallpaper-light.webp"), lightWpBytes);
    writeFileSync(join(authorThemesDir, "custom-aurora", "assets", "wallpaper-dark.webp"), darkWpBytes);
    const cssV1 = `/* Theme Name: 极光森林
 * 双模式壁纸主题
 */
:root[data-theme-effective="light"] {
  --chat-bg-image: url("wallpaper-light.webp");
  --surface: #f4faf7;
  --user-bubble: #dcfce7;
  --accent: #16a34a;
}
:root[data-theme-effective="dark"] {
  --chat-bg-image: url("assets/wallpaper-dark.webp");
  --surface: #071a14;
  --user-bubble: #0d2b22;
  --accent: #34d399;
}`;

    const pkgV1 = await packageLocalThemeToCattheme({
      theme: { id: "custom-aurora", name: "极光森林", css: cssV1 },
      themesDir: authorThemesDir,
      meta: { slug: "aurora-forest", version: "1.0.0", name: "极光森林", author: "Alice", tags: ["双模式", "壁纸"] },
      readme: "# 极光森林\n支持浅色与深色双壁纸。"
    });

    // 未带 Token 被 401 拒绝
    await expect(themeMarketUploadPackage(themeStoreUrl, pkgV1.buffer)).rejects.toThrow("401");

    // 带 Token 发布 v1.0.0 成功；重复同版本被 409 拒绝
    const up1 = await themeMarketUploadPackage(themeStoreUrl, pkgV1.buffer, { token: "theme-secret", changelog: "首发版本" });
    expect(up1.slug).toBe("aurora-forest");
    expect(up1.version).toBe("1.0.0");
    await expect(themeMarketUploadPackage(themeStoreUrl, pkgV1.buffer, { token: "theme-secret" })).rejects.toThrow("409");

    // 4. 列表查询返回壁纸 URL 与色板，且不影响作品市场计数
    const worksPingAfter = await marketPing(baseUrl);
    expect(worksPingAfter.workCount).toBe(0);
    const list = await themeMarketList(themeStoreUrl, { mode: "dual", hasWallpaper: true, sortBy: "updated_at", order: "desc", page: 1, pageSize: 24 });
    expect(list.total).toBe(1);
    const item = list.themes[0]!;
    expect(item.slug).toBe("aurora-forest");
    expect(item.hasWallpaper).toBe(true);
    expect(item.palette?.dark.accent).toBe("#34d399");
    expect(item.lightWallpaperUrl).toBeTruthy();
    expect(item.darkWallpaperUrl).toBeTruthy();

    // 5. 实时预览链路：详情返回 CSS + assetBaseUrl，且资产直出接口返回真实字节
    const detail = await themeMarketDetail(themeStoreUrl, "aurora-forest", "1.0.0");
    expect(detail.readme).toContain("极光森林");
    const previewCss = rewriteThemeCssAssetUrlsToHttp(detail.css, detail.assetBaseUrl, detail.version);
    expect(previewCss).toContain("/api/v1/themes/aurora-forest/assets/wallpaper-light.webp?v=1.0.0");

    const lightResp = await fetch(item.lightWallpaperUrl!);
    expect(lightResp.status).toBe(200);
    expect(lightResp.headers.get("content-type")).toBe("image/webp");
    expect(Buffer.from(await lightResp.arrayBuffer()).equals(lightWpBytes)).toBe(true);

    const darkResp = await fetch(item.darkWallpaperUrl!);
    expect(darkResp.status).toBe(200);
    expect(Buffer.from(await darkResp.arrayBuffer()).equals(darkWpBytes)).toBe(true);

    // 6. 下载 .cattheme（sha256 强校验）并安装到新机器的 themesDir
    const downloaded = await themeMarketDownloadPackage(themeStoreUrl, "aurora-forest", "1.0.0");
    const userThemesDir = tempDir("user-themes-");
    const installed = await installCatthemeBufferToDisk({
      archiveBytes: downloaded.bytes,
      themesDir: userThemesDir,
      themeId: "custom-installed-aurora"
    });
    expect(installed.manifest.slug).toBe("aurora-forest");
    expect(installed.assetCount).toBe(2);
    expect(readFileSync(join(userThemesDir, "custom-installed-aurora", "assets", "wallpaper-dark.webp")).equals(darkWpBytes)).toBe(true);

    // 7. Web 表单 multipart 上传原始主题目录 .zip（无 pidesktop-theme.json），服务端自动校验封装为标准 .cattheme
    const rawZip = new JSZip();
    rawZip.file("ocean/theme.css", '/* Theme Name: 晴海蓝 */\n:root { --surface: #f0f9ff; --accent: #0284c7; }');
    const rawZipBytes = await rawZip.generateAsync({ type: "nodebuffer" });
    const fd = new FormData();
    fd.append("file", new Blob([new Uint8Array(rawZipBytes)], { type: "application/zip" }), "ocean.zip");
    fd.append("author", "WebUser");
    const rawRes = await fetch(`${baseUrl}/api/v1/themes`, {
      method: "POST",
      headers: { Authorization: "Bearer theme-secret" },
      body: fd
    });
    expect(rawRes.status).toBe(201);
    const rawJson = await rawRes.json() as { ok: boolean; data: { slug: string; version: string } };
    expect(rawJson.ok).toBe(true);
    expect(rawJson.data.slug).toBe("ocean");

    // 8. 下架主题
    const delRes = await fetch(`${baseUrl}/api/v1/themes/ocean`, {
      method: "DELETE",
      headers: { Authorization: "Bearer theme-secret" }
    });
    expect(delRes.status).toBe(200);
    const listAfter = await themeMarketList(themeStoreUrl, { sortBy: "updated_at", order: "desc", page: 1, pageSize: 24 });
    expect(listAfter.total).toBe(1);
  });

  it("主题商店安全回归：恶意色板值白名单清洗、空字节资产不崩服务、原型链键名 404、后缀 Range 与安全响应头", async () => {
    const { baseUrl } = await startTestMarket({ uploadToken: "", marketName: "安全回归市场" });
    const themeStoreUrl = `${baseUrl}/themes`;

    // 1. 上传一个「色板里塞 HTML/表达式」的原始主题目录 zip：服务端必须把色板值洗成合法颜色
    const evilZip = new JSZip();
    evilZip.file("evil/theme.css", [
      "/* Theme Name: 安全回归 */",
      ":root {",
      '  --chat-bg-image: url("wallpaper.png");',
      '  --surface: "><img src=x onerror=alert(1)>;',
      "  --accent: expression(alert(1));",
      "  --text: #123456;",
      "}",
      ".extra { background-image: url(\"empty.png\"); }"
    ].join("\n"));
    evilZip.file("evil/wallpaper.png", Buffer.from("0123456789"));
    evilZip.file("evil/empty.png", Buffer.alloc(0));
    const evilZipBytes = await evilZip.generateAsync({ type: "nodebuffer" });
    const fd = new FormData();
    fd.append("file", new Blob([new Uint8Array(evilZipBytes)], { type: "application/zip" }), "evil.zip");
    fd.append("slug", "safe-regression");
    fd.append("version", "1.0.0");
    fd.append("name", "安全回归");
    const uploadRes = await fetch(`${baseUrl}/api/v1/themes`, { method: "POST", body: fd });
    expect(uploadRes.status).toBe(201);

    const detail = await themeMarketDetail(themeStoreUrl, "safe-regression", "1.0.0");
    const light = detail.palette!.light;
    expect(light.text).toBe("#123456");
    expect(light.surface).not.toContain("<");
    expect(light.surface).toMatch(/^#[0-9a-f]{3,8}$/iu);
    expect(light.accent).not.toContain("expression");
    expect(light.accent).toMatch(/^#[0-9a-f]{3,8}$/iu);
    expect(JSON.stringify(detail.palette)).not.toContain("<img");
    // Web 门户脚本不得再把色板值拼进 innerHTML（改走 DOM 属性赋值，防存储型 XSS）
    const portalHtml = await (await fetch(themeStoreUrl)).text();
    expect(portalHtml).not.toContain("side.innerHTML");
    expect(portalHtml).not.toContain("strip.innerHTML");

    // 2. 0 字节资产（manifest 合法且 sha256 匹配）直出不能把服务打崩，后续请求照常
    const emptyResp = await fetch(`${baseUrl}/api/v1/themes/safe-regression/assets/empty.png`);
    expect(emptyResp.status).toBe(200);
    expect(emptyResp.headers.get("content-length")).toBe("0");
    expect((await emptyResp.arrayBuffer()).byteLength).toBe(0);
    const pingAfter = await themeMarketPing(themeStoreUrl);
    expect(pingAfter.themeCount).toBe(1);

    // 3. 原型链上的继承键名不能当主题命中
    expect((await fetch(`${baseUrl}/api/v1/themes/constructor`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/v1/themes/constructor`, { method: "DELETE" })).status).toBe(404);

    // 4. 后缀式 Range（bytes=-3）与资产安全响应头
    const wifiResp = await fetch(`${baseUrl}/api/v1/themes/safe-regression/assets/wallpaper.png`, {
      headers: { Range: "bytes=-3" }
    });
    expect(wifiResp.status).toBe(206);
    expect(wifiResp.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(wifiResp.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await wifiResp.text()).toBe("789");
  });
});
