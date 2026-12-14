import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrateSettings, normalizeGalleryMarket } from "./settings.js";

/**
 * `.catapp` 作品包与自定义作品市场接线回归网（源码级断言 + 归约单测）。
 *
 * 钉住四处易漏的跨进程链路：
 * ① `settings.galleryMarket` 必须经过 `normalizeGalleryMarket` 且被 `migrateSettings` 读回；
 * ② 主进程拦截 `gallery-market.source.save/clear`、转发前注入 `baseUrl`、删作品前关窗停服；
 * ③ utility 实现 `gallery.export.*` / `gallery.import.*` / `gallery.fork` / `gallery-market.*` 且删托管作品同步清理托管目录；
 * ④ 渲染端 store 切片与 demo-api 降级齐全。
 */
const read = (relative: string): string => readFileSync(join(__dirname, relative), "utf8").replace(/\r\n/gu, "\n");

const protocol = read("../shared/protocol.ts");
const mainIndex = read("index.ts");
const settingsSource = read("settings.ts");
const preload = read("../preload/index.ts");
const runtime = read("pi-runtime.ts");
const store = read("../renderer/src/store.ts");
const demoApi = read("../renderer/src/demo-api.ts");
const galleryWall = read("../renderer/src/components/GalleryWall.tsx");
const appSource = read("../renderer/src/App.tsx");

describe("settings.galleryMarket 持久化与迁移", () => {
  it("migrateSettings 必须读回 galleryMarket（漏读会被任意设置写入抹掉）", () => {
    expect(normalizeGalleryMarket({ baseUrl: "http://works.corp.local:8080/", name: "团队市场" })).toEqual({
      baseUrl: "http://works.corp.local:8080",
      name: "团队市场"
    });
    expect(normalizeGalleryMarket({ baseUrl: "https://host/works/index.json" })).toEqual({
      baseUrl: "https://host/works/index.json"
    });
    expect(normalizeGalleryMarket({ baseUrl: "https://host/works?bad=1" })).toBeUndefined();
    const migrated = migrateSettings({ galleryMarket: { baseUrl: "http://works.corp.local:8080/" } });
    expect(migrated.settings.galleryMarket).toEqual({ baseUrl: "http://works.corp.local:8080" });
    expect(migrateSettings({}).settings.galleryMarket).toBeUndefined();
  });
});

describe("跨进程接线契约", () => {
  it("shared 协议声明了 galleryMarket、作品包命令与市场命令", () => {
    expect(protocol).toContain("galleryMarket?: GalleryMarketSettings");
    expect(protocol).toContain('type: "gallery.export.preview"');
    expect(protocol).toContain('type: "gallery.export"');
    expect(protocol).toContain('type: "gallery.import.inspect"');
    expect(protocol).toContain('type: "gallery.import.commit"');
    expect(protocol).toContain('type: "gallery.import.cancel"');
    expect(protocol).toContain('type: "gallery.setup.run"');
    expect(protocol).toContain('type: "gallery.fork"');
    expect(protocol).toContain('type: "gallery.package-progress"');
    expect(protocol).toContain('type: "gallery.package-result"');
    expect(protocol).toContain('type: "gallery-market-result"');
  });

  it("主进程处理市场地址落盘、注入 baseUrl、提供对话框 IPC 并在删作品前关窗停服", () => {
    expect(settingsSource).toContain("galleryMarket: normalizeGalleryMarket(source.galleryMarket)");
    expect(mainIndex).toContain("function handleGalleryMarketCommand(");
    expect(mainIndex).toContain("function enrichGalleryMarketCommand(");
    expect(mainIndex).toContain("if (handleGalleryMarketCommand(command)) return;");
    expect(mainIndex).toContain("enrichGalleryMarketCommand(command)");
    expect(mainIndex).toContain('ipcMain.handle("gallery:choose-export-path"');
    expect(mainIndex).toContain('ipcMain.handle("gallery:choose-import-package"');
    expect(mainIndex).toContain('ipcMain.handle("gallery:choose-fork-directory"');
    expect(mainIndex).toContain('if (command.type === "gallery.remove")');
    expect(preload).toContain('ipcRenderer.invoke("gallery:choose-export-path"');
    expect(preload).toContain('ipcRenderer.invoke("gallery:choose-import-package"');
    expect(preload).toContain('ipcRenderer.invoke("gallery:choose-fork-directory"');
  });

  it("utility 实现 .catapp 全链路、托管目录清理与作品市场四条命令", () => {
    expect(runtime).toContain('case "gallery.export.preview":');
    expect(runtime).toContain('case "gallery.export":');
    expect(runtime).toContain('case "gallery.import.inspect":');
    expect(runtime).toContain('case "gallery.import.commit":');
    expect(runtime).toContain('case "gallery.setup.run":');
    expect(runtime).toContain('event.data.type === "gallery.import.cancel"');
    expect(runtime).toContain('case "gallery.fork":');
    expect(runtime).toContain('case "gallery-market.source.test":');
    expect(runtime).toContain('case "gallery-market.list":');
    expect(runtime).toContain('case "gallery-market.detail":');
    expect(runtime).toContain('case "gallery-market.prepare-install":');
    expect(runtime).toContain('case "gallery-market.publish":');
    expect(runtime).toContain("removeGalleryManagedApp(galleryAppsPath(), removed.id)");
    expect(runtime).toContain("pruneGalleryManagedApps(galleryAppsPath(), galleryApps)");
  });

  it("渲染端作品墙双 Tab、分享/导入弹窗与 demo 降级接线齐全", () => {
    expect(store).toContain("galleryMarket: GalleryMarketState");
    expect(store).toContain("galleryMarketSource: GalleryMarketSourceState");
    expect(store).toContain('case "gallery.package-progress":');
    expect(store).toContain('case "gallery.package-result":');
    expect(store).toContain('case "gallery-market-result":');
    expect(galleryWall).toContain("作品市场");
    expect(galleryWall).toContain("<GalleryMarketPane");
    expect(appSource).toContain("<GalleryShareDialog");
    expect(appSource).toContain("<GalleryImportDialog");
    expect(demoApi).toContain('case "gallery.export":');
    expect(demoApi).toContain('case "gallery-market.list":');
    expect(demoApi).toContain('case "gallery-market.publish":');
  });
});
