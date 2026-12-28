import { describe, expect, it } from "vitest";
import {
  browserOriginKey,
  computeBrowserViewportPlan,
  stepBrowserZoom
} from "../../../shared/browser-viewport";
import {
  clearSiteBrowserViewport,
  resolveBrowserViewportForUrl,
  saveDefaultBrowserViewport,
  saveSiteBrowserViewport,
  storedDefaultBrowserViewport
} from "./browser-viewport-prefs";
import { layoutDeviceFrame, previewDevicePreset } from "./preview-device";

describe("previewDevicePreset", () => {
  it("按 id 取预设，未知 id 回退自适应", () => {
    expect(previewDevicePreset("phone").width).toBe(390);
    expect(previewDevicePreset("desktop").width).toBe(1440);
    expect(previewDevicePreset("responsive").width).toBe(0);
    expect(previewDevicePreset("nope" as never).id).toBe("responsive");
  });
});

describe("layoutDeviceFrame", () => {
  it("自适应填满容器，scale=1", () => {
    const layout = layoutDeviceFrame({ width: 800, height: 600 }, "responsive", { fit: true, clampWidth: true });
    expect(layout).toMatchObject({ frameWidth: 800, frameHeight: 600, contentWidth: 800, contentHeight: 600, scale: 1, offsetX: 0, fitsWidth: true });
  });

  it("适应窗口：设备更宽时按宽比缩小，铺满容器宽，内容高放大", () => {
    const layout = layoutDeviceFrame({ width: 720, height: 500 }, "desktop", { fit: true, clampWidth: true });
    expect(layout.scale).toBeCloseTo(0.5);
    expect(layout.frameWidth).toBe(720);
    expect(layout.frameHeight).toBe(500);
    expect(layout.contentWidth).toBe(1440);
    expect(layout.contentHeight).toBe(1000);
    expect(layout.fitsWidth).toBe(true);
  });

  it("适应窗口：设备更窄时不放大，框在容器内水平居中", () => {
    const layout = layoutDeviceFrame({ width: 900, height: 700 }, "phone", { fit: true, clampWidth: true });
    expect(layout.scale).toBe(1);
    expect(layout.frameWidth).toBe(390);
    expect(layout.offsetX).toBe(255);
    expect(layout.fitsWidth).toBe(true);
  });

  it("原始尺寸 + clampWidth（浏览器）：超宽设备封顶容器宽并居中偏移为 0", () => {
    const layout = layoutDeviceFrame({ width: 800, height: 600 }, "desktop", { fit: false, clampWidth: true });
    expect(layout.scale).toBe(1);
    expect(layout.frameWidth).toBe(800);
    expect(layout.offsetX).toBe(0);
    expect(layout.fitsWidth).toBe(false);
  });

  it("原始尺寸 + 不 clamp（HTML）：保留设备宽交给容器滚动，偏移不越界", () => {
    const layout = layoutDeviceFrame({ width: 800, height: 600 }, "desktop", { fit: false, clampWidth: false });
    expect(layout.frameWidth).toBe(1440);
    expect(layout.offsetX).toBe(0);
    expect(layout.fitsWidth).toBe(false);

    const narrow = layoutDeviceFrame({ width: 900, height: 700 }, "phone", { fit: false, clampWidth: false });
    expect(narrow.frameWidth).toBe(390);
    expect(narrow.offsetX).toBe(255);
  });

  it("未测量容器（0 尺寸）回退到空布局", () => {
    const layout = layoutDeviceFrame({ width: 0, height: 0 }, "phone", { fit: true, clampWidth: true });
    expect(layout).toMatchObject({ frameWidth: 0, frameHeight: 0, scale: 1, offsetX: 0 });
  });

  it("适应窗口 + 自适应：实测内容更宽（多画板导出页）时按内容宽整体缩小", () => {
    const layout = layoutDeviceFrame({ width: 900, height: 800 }, "responsive", { fit: true, clampWidth: true, contentWidth: 2000 });
    expect(layout.scale).toBeCloseTo(0.45);
    expect(layout.frameWidth).toBe(900);
    expect(layout.contentWidth).toBe(2000);
    expect(layout.contentHeight).toBeCloseTo(800 / 0.45);
    expect(layout.fitsWidth).toBe(true);
  });

  it("适应窗口 + 设备预设：内容比预设更宽时进一步缩小到全部可见", () => {
    const layout = layoutDeviceFrame({ width: 900, height: 800 }, "desktop", { fit: true, clampWidth: true, contentWidth: 2000 });
    expect(layout.scale).toBeCloseTo(900 / 2000);
    expect(layout.contentWidth).toBe(2000);
    // 内容不超预设时量测值不影响布局（仍按预设缩放）
    const within = layoutDeviceFrame({ width: 720, height: 500 }, "desktop", { fit: true, clampWidth: true, contentWidth: 1200 });
    expect(within.scale).toBeCloseTo(0.5);
    expect(within.contentWidth).toBe(1440);
  });

  it("原始尺寸忽略实测内容宽（诚实展示溢出）", () => {
    const layout = layoutDeviceFrame({ width: 900, height: 800 }, "responsive", { fit: false, clampWidth: false, contentWidth: 2000 });
    expect(layout.scale).toBe(1);
    expect(layout.contentWidth).toBe(900);
  });

  it("实测内容不宽于容器时布局不变（scale=1）", () => {
    const layout = layoutDeviceFrame({ width: 900, height: 800 }, "responsive", { fit: true, clampWidth: true, contentWidth: 900 });
    expect(layout).toMatchObject({ frameWidth: 900, frameHeight: 800, contentWidth: 900, contentHeight: 800, scale: 1, offsetX: 0 });
  });
});

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => { map.delete(key); },
    setItem: (key: string, value: string) => { map.set(key, value); }
  };
}

describe("computeBrowserViewportPlan", () => {
  it("自适应默认 1:1 不启用仿真，无溢出时原生贴合容器", () => {
    const plan = computeBrowserViewportPlan({ width: 520, height: 700 }, { preset: "responsive", fit: true, manualZoom: 1 });
    expect(plan).toMatchObject({
      frameWidth: 520,
      frameHeight: 700,
      viewportWidth: 520,
      viewportHeight: 700,
      scale: 1,
      emulate: false,
      useMobileUa: false,
      inputScale: 1,
      letterboxed: false,
      overflowDetected: false
    });
  });

  it("自适应 + 真实水平溢出时启用桌面仿真缩小，铺满整高不留空黑区，且封顶 3840、下限 0.25", () => {
    const fit1200 = computeBrowserViewportPlan({ width: 480, height: 700 }, { preset: "responsive", fit: true, manualZoom: 1 }, 1200);
    expect(fit1200.emulate).toBe(true);
    expect(fit1200.scale).toBeCloseTo(0.4);
    expect(fit1200.viewportWidth).toBe(1200);
    expect(fit1200.viewportHeight).toBe(1750);
    expect(fit1200.frameHeight).toBe(700);
    expect(fit1200.letterboxed).toBe(false);
    expect(fit1200.inputScale).toBeCloseTo(0.4);
    expect(fit1200.overflowDetected).toBe(true);
    expect(fit1200.emulation?.screenPosition).toBe("desktop");

    // 极端超宽页面触底 MIN_FIT_SCALE=0.25，并保证 viewSize.width * scale <= frameWidth 不裁切
    const extreme = computeBrowserViewportPlan({ width: 400, height: 700 }, { preset: "responsive", fit: true, manualZoom: 1 }, 99999);
    expect(extreme.scale).toBe(0.25);
    expect(extreme.viewportWidth).toBe(1600);
    expect(extreme.viewportHeight).toBe(2800);
    expect(extreme.frameHeight).toBe(700);
    expect(Math.round(extreme.viewportWidth * extreme.scale)).toBeLessThanOrEqual(extreme.frameWidth);
    expect(Math.round(extreme.viewportHeight * extreme.scale)).toBeLessThanOrEqual(extreme.frameHeight);
  });

  it("标准桌面 1280 与宽屏桌面 1440：窄栏按宽等比缩小并 100% 铺满高度、宽栏居中原生展示", () => {
    const narrow = computeBrowserViewportPlan({ width: 512, height: 700 }, { preset: "desktop-compact", fit: true, manualZoom: 1 });
    expect(narrow.emulate).toBe(true);
    expect(narrow.scale).toBeCloseTo(0.4);
    expect(narrow.viewportWidth).toBe(1280);
    expect(narrow.viewportHeight).toBe(1750);
    expect(narrow.frameWidth).toBe(512);
    expect(narrow.frameHeight).toBe(700);
    expect(narrow.offsetX).toBe(0);
    expect(narrow.letterboxed).toBe(false);
    expect(narrow.emulation?.viewSize).toEqual({ width: 1280, height: 1750 });

    const medium = computeBrowserViewportPlan({ width: 980, height: 900 }, { preset: "desktop-compact", fit: true, manualZoom: 1 });
    expect(medium.scale).toBeCloseTo(980 / 1280);
    expect(medium.frameWidth).toBe(980);
    expect(medium.frameHeight).toBe(900);
    expect(medium.viewportWidth).toBe(1280);
    expect(medium.viewportHeight).toBe(Math.round(900 / (980 / 1280)));
    expect(medium.letterboxed).toBe(false);

    const wide = computeBrowserViewportPlan({ width: 1600, height: 900 }, { preset: "desktop-compact", fit: true, manualZoom: 1 });
    expect(wide.emulate).toBe(false);
    expect(wide.scale).toBe(1);
    expect(wide.frameWidth).toBe(1280);
    expect(wide.frameHeight).toBe(900);
    expect(wide.offsetX).toBe(160);
    expect(wide.letterboxed).toBe(true);
  });

  it("手机 390 与平板 768 启用 mobile 仿真；手机默认开移动 UA、平板默认关且可手动开", () => {
    const phone = computeBrowserViewportPlan({ width: 600, height: 800 }, { preset: "phone", fit: true, manualZoom: 1 });
    expect(phone.emulate).toBe(true);
    expect(phone.emulation?.screenPosition).toBe("mobile");
    expect(phone.emulation?.deviceScaleFactor).toBe(2);
    expect(phone.frameWidth).toBe(390);
    expect(phone.offsetX).toBe(105);
    expect(phone.letterboxed).toBe(true);
    expect(phone.useMobileUa).toBe(true);
    expect(phone.inputScale).toBe(1);

    const tabletNarrow = computeBrowserViewportPlan({ width: 480, height: 700 }, { preset: "tablet", fit: true, manualZoom: 1 });
    expect(tabletNarrow.emulate).toBe(true);
    expect(tabletNarrow.emulation?.screenPosition).toBe("mobile");
    expect(tabletNarrow.scale).toBeCloseTo(480 / 768);
    expect(tabletNarrow.inputScale).toBeCloseTo(480 / 768);
    expect(tabletNarrow.useMobileUa).toBe(false);

    const tabletMobileUa = computeBrowserViewportPlan({ width: 480, height: 700 }, { preset: "tablet", fit: true, manualZoom: 1, mobileUa: true });
    expect(tabletMobileUa.useMobileUa).toBe(true);
  });

  it("手动缩放模式：缩小兼顾字号清晰与原生横滚，放大支持单标签隔离", () => {
    // 500px 侧边栏里对 1280 桌面手动调 75% → 视口 667px（667*0.75=500），保留横向滚动绝不截断
    const manual75 = computeBrowserViewportPlan({ width: 500, height: 700 }, { preset: "desktop-compact", fit: false, manualZoom: 0.75 });
    expect(manual75.emulate).toBe(true);
    expect(manual75.scale).toBe(0.75);
    expect(manual75.frameWidth).toBe(500);
    expect(manual75.viewportWidth).toBe(667);
    expect(manual75.inputScale).toBe(0.75);

    const zoomIn125 = computeBrowserViewportPlan({ width: 500, height: 700 }, { preset: "responsive", fit: false, manualZoom: 1.25 });
    expect(zoomIn125.emulate).toBe(true);
    expect(zoomIn125.scale).toBe(1.25);
    expect(zoomIn125.viewportWidth).toBe(400);
    expect(zoomIn125.viewportHeight).toBe(560);

    // 100% 原始比例不启用多余仿真
    const actual100 = computeBrowserViewportPlan({ width: 500, height: 700 }, { preset: "desktop-compact", fit: false, manualZoom: 1 });
    expect(actual100.emulate).toBe(false);
    expect(actual100.scale).toBe(1);
    expect(actual100.viewportWidth).toBe(500);
  });

  it("stepBrowserZoom 与 browserOriginKey 正确处理阶梯与协议过滤", () => {
    expect(stepBrowserZoom(1, "out")).toBe(0.85);
    expect(stepBrowserZoom(1, "in")).toBe(1.15);
    expect(stepBrowserZoom(0.4, "in")).toBe(0.5);
    expect(stepBrowserZoom(0.35, "out")).toBe(0.35);

    expect(browserOriginKey("https://OA.Corp.com:8443/home?a=1")).toBe("https://oa.corp.com:8443");
    expect(browserOriginKey("http://127.0.0.1:3000/app")).toBe("http://127.0.0.1:3000");
    expect(browserOriginKey("about:blank")).toBeUndefined();
    expect(browserOriginKey("file:///C:/index.html")).toBeUndefined();
  });
});

describe("browser viewport preferences", () => {
  it("首次升级时兼容迁移旧 preview-device / preview-fit 存储键", () => {
    const storage = createMemoryStorage({
      "pidesktop.preview-device": "desktop",
      "pidesktop.preview-fit": "0"
    });
    expect(storedDefaultBrowserViewport(storage)).toEqual({
      preset: "desktop",
      fit: false,
      manualZoom: 1
    });
  });

  it("按域名记住专属视口，与全局默认一致时自动清理冗余覆盖", () => {
    const storage = createMemoryStorage();
    expect(resolveBrowserViewportForUrl("https://oa.example.com/inbox", storage)).toMatchObject({
      siteMatched: false,
      config: { preset: "responsive", fit: true, manualZoom: 1 }
    });

    // 为老 OA 记住「标准桌面 1280」
    expect(saveSiteBrowserViewport("https://oa.example.com/inbox", { preset: "desktop-compact", fit: true, manualZoom: 1 }, storage)).toBe(true);
    expect(resolveBrowserViewportForUrl("https://oa.example.com/settings", storage)).toMatchObject({
      siteMatched: true,
      origin: "https://oa.example.com",
      config: { preset: "desktop-compact", fit: true, manualZoom: 1 }
    });
    // 其他站点不受影响
    expect(resolveBrowserViewportForUrl("https://docs.example.com/", storage).siteMatched).toBe(false);

    // 改回与默认一致 → 自动删除该站点的冗余覆盖
    expect(saveSiteBrowserViewport("https://oa.example.com/inbox", { preset: "responsive", fit: true, manualZoom: 1 }, storage)).toBe(false);
    expect(resolveBrowserViewportForUrl("https://oa.example.com/inbox", storage).siteMatched).toBe(false);

    // 非 HTTP(S) 页面不写入域名记忆
    expect(saveSiteBrowserViewport("about:blank", { preset: "phone", fit: true, manualZoom: 1, mobileUa: true }, storage)).toBe(false);

    // 显式清空与全局默认持久化
    saveSiteBrowserViewport("https://m.example.com/", { preset: "phone", fit: true, manualZoom: 1, mobileUa: true }, storage);
    clearSiteBrowserViewport("https://m.example.com/a", storage);
    expect(resolveBrowserViewportForUrl("https://m.example.com/b", storage).siteMatched).toBe(false);

    saveDefaultBrowserViewport({ preset: "desktop-compact", fit: true, manualZoom: 1 }, storage);
    expect(storedDefaultBrowserViewport(storage)).toEqual({ preset: "desktop-compact", fit: true, manualZoom: 1 });
  });

  it("AI 自动化标签在无站点记忆时默认采用标准桌面 1280，有站点专属记忆时尊重站点记忆", () => {
    const storage = createMemoryStorage();
    expect(resolveBrowserViewportForUrl("https://erp.example.com/", storage, { automation: true })).toMatchObject({
      siteMatched: false,
      config: { preset: "desktop-compact", fit: true, manualZoom: 1 }
    });
    saveSiteBrowserViewport("https://m.example.com/", { preset: "phone", fit: true, manualZoom: 1, mobileUa: true }, storage);
    expect(resolveBrowserViewportForUrl("https://m.example.com/home", storage, { automation: true })).toMatchObject({
      siteMatched: true,
      config: { preset: "phone", fit: true, manualZoom: 1, mobileUa: true }
    });
  });
});
