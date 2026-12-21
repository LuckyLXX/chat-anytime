// @vitest-environment happy-dom
import { act, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopSettings } from "../../../shared/protocol";
import { overlayLayersOpen } from "../lib/overlay-layers";
import {
  DEFAULT_DARK_STORE_THEME_ID,
  DEFAULT_LIGHT_STORE_THEME_ID,
  STORE_BUILTIN_THEMES,
  TUKA_WORKSHOP_STORE_THEME_ID
} from "../lib/theme-store";
import { applyThemeMarketMessage, useDesktopStore } from "../store";
import { ThemeStoreDialog } from "./ThemeStoreDialog";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createBaseSettings(): DesktopSettings {
  const base = structuredClone(useDesktopStore.getState().settings);
  return {
    ...base,
    appearance: {
      ...base.appearance,
      theme: "dark",
      themePreset: "default",
      customCss: "",
      customCssThemeId: undefined,
      customThemes: [
        {
          id: "custom-ocean",
          name: "深海雾蓝",
          css: `:root[data-theme-effective="light"] {
  --chat-bg-image: url("wallpaper-light.webp");
  --surface: #f2f8ff;
  --user-bubble: #dcebfa;
  --ai-bubble: #ffffff;
  --accent: #2563eb;
}
:root[data-theme-effective="dark"] {
  --chat-bg-image: url("wallpaper-dark.webp");
  --surface: #0c1926;
  --user-bubble: #132a40;
  --ai-bubble: #0f2133;
  --accent: #38bdf8;
}`
        }
      ]
    }
  };
}

let container: HTMLDivElement;
let root: Root;
let sendMock: ReturnType<typeof vi.fn>;
let importMock: ReturnType<typeof vi.fn>;
let promoteMock: ReturnType<typeof vi.fn>;

function Harness({ open, onApplied, onClose }: { open: boolean; onApplied(next: DesktopSettings): void; onClose(): void }) {
  const settings = useDesktopStore((state) => state.settings);
  return (
    <ThemeStoreDialog
      open={open}
      settings={settings}
      effectiveMode="dark"
      onApplied={onApplied}
      onClose={onClose}
    />
  );
}

beforeEach(() => {
  sendMock = vi.fn().mockResolvedValue(undefined);
  importMock = vi.fn();
  promoteMock = vi.fn().mockResolvedValue(undefined);
  (window as unknown as { piDesktop: Record<string, unknown> }).piDesktop = {
    send: sendMock,
    themeImport: importMock,
    themePromote: promoteMock
  };
  useDesktopStore.setState({ settings: createBaseSettings() });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ThemeStoreDialog", () => {
  it("shows light/dark wallpaper shots above bubble previews, without color-hex labels or custom CSS editor tab", () => {
    act(() => {
      root.render(<Harness open={true} onApplied={() => undefined} onClose={() => undefined} />);
    });

    const dialog = document.body.querySelector('[data-pane="theme-store"]');
    expect(dialog).not.toBeNull();
    expect(overlayLayersOpen()).toBe(true);

    // 没有冗余的自定义 CSS 编辑标签页和文本域
    expect(dialog!.textContent).not.toContain("自定义 CSS");
    expect(dialog!.querySelector("textarea")).toBeNull();

    expect(STORE_BUILTIN_THEMES).toHaveLength(3);
    const cards = dialog!.querySelectorAll(".theme-store-card");
    expect(cards.length).toBe(4);

    // 自定义主题展示浅色 + 深色两张壁纸，下方紧跟对应两个气泡配色预览条（不单独标色值文字）
    const customCard = dialog!.querySelector('[data-theme-item="custom-ocean"]')!;
    const wallpapers = customCard.querySelectorAll<HTMLElement>(".theme-store-wallpaper-shot");
    expect(wallpapers.length).toBe(2);
    expect(wallpapers[0]!.getAttribute("data-wallpaper-mode")).toBe("light");
    expect(wallpapers[0]!.style.backgroundImage).toContain("pidesktop-file://theme/custom-ocean/wallpaper-light.webp");
    expect(wallpapers[1]!.getAttribute("data-wallpaper-mode")).toBe("dark");
    expect(wallpapers[1]!.style.backgroundImage).toContain("pidesktop-file://theme/custom-ocean/wallpaper-dark.webp");

    const bubbleStrips = customCard.querySelectorAll(".theme-store-bubble-strip");
    expect(bubbleStrips.length).toBe(2);
    expect(customCard.querySelectorAll(".theme-store-bubble-user").length).toBe(2);
    expect(customCard.querySelectorAll(".theme-store-bubble-ai").length).toBe(2);
    expect(customCard.querySelector(".theme-store-color-chip")).toBeNull();
    expect(customCard.textContent).not.toContain("#0C1926");

    // 内置默认浅色与默认黑色分别展示各自模式背景与气泡
    const lightCard = dialog!.querySelector(`[data-theme-item="${DEFAULT_LIGHT_STORE_THEME_ID}"]`)!;
    expect(lightCard.querySelectorAll(".theme-store-wallpaper-shot").length).toBe(1);
    expect(lightCard.querySelectorAll(".theme-store-bubble-strip").length).toBe(1);

    const darkCard = dialog!.querySelector(`[data-theme-item="${DEFAULT_DARK_STORE_THEME_ID}"]`)!;
    expect(darkCard.querySelectorAll(".theme-store-wallpaper-shot").length).toBe(1);
    expect(darkCard.querySelectorAll(".theme-store-bubble-strip").length).toBe(1);

    // 内置官方主题「图卡工坊」同时展示浅色 / 深色随包壁纸预览
    const tukaCard = dialog!.querySelector(`[data-theme-item="${TUKA_WORKSHOP_STORE_THEME_ID}"]`)!;
    const tukaShots = tukaCard.querySelectorAll<HTMLElement>(".theme-store-wallpaper-shot");
    expect(tukaShots.length).toBe(2);
    expect(tukaShots[0]!.style.backgroundImage).toContain("pidesktop-file://theme/builtin-tuka-workshop/wallpaper-light.webp");
    expect(tukaShots[1]!.style.backgroundImage).toContain("pidesktop-file://theme/builtin-tuka-workshop/wallpaper-dark.webp");
  });

  it("imports a theme directly into My Themes, promotes assets, and switches live preview", async () => {
    importMock.mockResolvedValue({
      ok: true,
      name: "霜焰",
      css: `:root[data-theme-effective="light"] { --chat-bg-image: url("wallpaper-light.webp"); }
:root[data-theme-effective="dark"] { --chat-bg-image: url("wallpaper-dark.webp"); }`,
      assetCount: 2,
      bytes: 480000
    });

    act(() => {
      root.render(<Harness open={true} onApplied={() => undefined} onClose={() => undefined} />);
    });

    const importDirBtn = document.body.querySelector<HTMLButtonElement>('[data-control="appearance-import-theme"]');
    expect(importDirBtn).not.toBeNull();

    await act(async () => { importDirBtn!.click(); });

    expect(importMock).toHaveBeenCalledWith("dir");
    expect(promoteMock).toHaveBeenCalledTimes(1);
    const live = useDesktopStore.getState().settings.appearance;
    expect(live.customThemes).toHaveLength(2);
    expect(live.customThemes[1]!.name).toBe("霜焰");
    expect(live.customCssThemeId).toBe(live.customThemes[1]!.id);
    expect(document.body.querySelectorAll(".theme-store-card").length).toBe(5);
  });

  it("switches overall style immediately on card click and persists on Apply", async () => {
    const onApplied = vi.fn();
    const onClose = vi.fn();
    act(() => {
      root.render(<Harness open={true} onApplied={onApplied} onClose={onClose} />);
    });

    const lightButton = document.body.querySelector<HTMLButtonElement>(`[data-theme-item="${DEFAULT_LIGHT_STORE_THEME_ID}"] .theme-store-card-trigger`);
    act(() => { lightButton!.click(); });
    expect(useDesktopStore.getState().settings.appearance.theme).toBe("light");
    expect(useDesktopStore.getState().settings.appearance.customCss).toBe("");
    expect(sendMock).not.toHaveBeenCalled();

    const applyButton = document.body.querySelector<HTMLButtonElement>('[data-control="theme-store-apply"]');
    await act(async () => { applyButton!.click(); });

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "appearance.save",
      appearance: expect.objectContaining({ theme: "light", customCss: "" })
    }));
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("rolls back live preview changes when closed via Cancel or Escape", () => {
    const onClose = vi.fn();
    act(() => {
      root.render(<Harness open={true} onApplied={() => undefined} onClose={onClose} />);
    });

    const customButton = document.body.querySelector<HTMLButtonElement>('[data-theme-item="custom-ocean"] .theme-store-card-trigger');
    act(() => { customButton!.click(); });
    expect(useDesktopStore.getState().settings.appearance.customCssThemeId).toBe("custom-ocean");

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useDesktopStore.getState().settings.appearance.theme).toBe("dark");
    expect(useDesktopStore.getState().settings.appearance.customCss).toBe("");
    expect(useDesktopStore.getState().settings.appearance.customCssThemeId).toBeUndefined();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("supports Online Store tab: displays online themes, live previews with HTTP assets, and opens local theme publish dialog", () => {
    useDesktopStore.setState({
      settings: createBaseSettings(),
      themeMarketSource: {
        saving: false,
        config: { baseUrl: "http://market.local:8788/themes", name: "团队主题商店" }
      },
      themeMarket: {
        listLoading: false,
        listTotal: 1,
        storeName: "团队主题商店",
        detailLoading: false,
        listThemes: [
          {
            slug: "frost-ember",
            name: "霜焰",
            description: "雪雾冷蓝 / 余烬火光双模式主题",
            version: "1.0.0",
            author: "Bob",
            tags: ["双模式", "壁纸"],
            modes: ["light", "dark"],
            hasWallpaper: true,
            lightWallpaperUrl: "http://market.local:8788/themes/api/v1/themes/frost-ember/assets/wallpaper-light.webp",
            darkWallpaperUrl: "http://market.local:8788/themes/api/v1/themes/frost-ember/assets/wallpaper-dark.webp",
            assetCount: 2,
            downloads: 5
          }
        ]
      }
    });

    act(() => {
      root.render(<Harness open={true} onApplied={() => undefined} onClose={() => undefined} />);
    });

    // 本地自定义主题卡片提供「发布到主题商店」入口，点击弹出发布对话框并自动预填
    const publishBtn = document.body.querySelector<HTMLButtonElement>('[data-theme-item="custom-ocean"] .custom-theme-publish');
    expect(publishBtn).not.toBeNull();
    act(() => { publishBtn!.click(); });
    const pubDialog = document.body.querySelector(".theme-market-publish-dialog");
    expect(pubDialog).not.toBeNull();
    expect((pubDialog!.querySelector<HTMLInputElement>("#theme-pub-name"))!.value).toBe("深海雾蓝");

    // 按 Escape 只关发布弹窗，不关外层主题商店
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector(".theme-market-publish-dialog")).toBeNull();
    expect(document.body.querySelector('[data-pane="theme-store"]')).not.toBeNull();

    // 切换到「在线商店」标签页，展示统一风格的壁纸 + 气泡主题卡片
    const tabs = [...document.body.querySelectorAll<HTMLButtonElement>(".theme-store-tab")];
    const marketTab = tabs.find((tab) => tab.textContent?.includes("在线商店"));
    expect(marketTab).not.toBeNull();
    act(() => { marketTab!.click(); });

    const onlineCard = document.body.querySelector('[data-theme-market-slug="frost-ember"]');
    expect(onlineCard).not.toBeNull();
    expect(onlineCard!.querySelectorAll(".theme-store-wallpaper-shot").length).toBe(2);
    expect(onlineCard!.querySelectorAll(".theme-store-bubble-strip").length).toBe(2);
  });

  it("publishes a local theme without infinite re-render crash or bubbling submit to outer AppearanceSettings form", async () => {
    const outerSubmit = vi.fn((event: FormEvent) => event.preventDefault());
    useDesktopStore.setState({
      settings: createBaseSettings(),
      themeMarketSource: {
        saving: false,
        config: { baseUrl: "http://market.local:8788/themes", name: "团队主题商店" }
      }
    });

    act(() => {
      root.render(
        <form onSubmit={outerSubmit}>
          <Harness open={true} onApplied={() => undefined} onClose={() => undefined} />
        </form>
      );
    });

    const publishBtn = document.body.querySelector<HTMLButtonElement>('[data-theme-item="custom-ocean"] .custom-theme-publish');
    expect(publishBtn).not.toBeNull();
    act(() => { publishBtn!.click(); });

    const pubForm = document.body.querySelector<HTMLFormElement>(".theme-market-publish-dialog");
    expect(pubForm).not.toBeNull();
    const submitBtn = pubForm!.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(submitBtn).not.toBeNull();
    expect(submitBtn!.disabled).toBe(false);

    await act(async () => { submitBtn!.click(); });

    const publishCall = sendMock.mock.calls.find(([cmd]) => (cmd as { type?: string })?.type === "theme-market.publish-local");
    expect(publishCall).toBeDefined();
    const reqId = (publishCall![0] as { requestId: string }).requestId;

    // 主进程回推发布成功：必须只消费一次，不能因内联 onPublished 触发无限循环崩溃（黑屏）
    act(() => {
      useDesktopStore.setState((state) => applyThemeMarketMessage(state, {
        kind: "publish",
        requestId: reqId,
        ok: true,
        slug: "theme-ocean",
        version: "1.0.0",
        storeBaseUrl: "http://market.local:8788/themes",
        assetCount: 2,
        archiveBytes: 2048,
        themeId: "custom-ocean",
        market: {
          slug: "theme-ocean",
          version: "1.0.0",
          marketBaseUrl: "http://market.local:8788/themes",
          updatedAt: 1700000000000
        }
      }));
    });

    // 提交发布表单不能穿透 Portal 触发外层 AppearanceSettings 的 <form onSubmit>
    expect(outerSubmit).not.toHaveBeenCalled();

    const successEl = document.body.querySelector(".theme-market-publish-dialog .gallery-package-success");
    expect(successEl).not.toBeNull();
    expect(successEl!.textContent).toContain("theme-ocean");
    expect(useDesktopStore.getState().settings.appearance.customThemes[0]!.market?.version).toBe("1.0.0");
  });

  it("publishes from Online Store upload dialog without infinite loop or outer form submit", async () => {
    const outerSubmit = vi.fn((event: FormEvent) => event.preventDefault());
    useDesktopStore.setState({
      settings: createBaseSettings(),
      themeMarketSource: {
        saving: false,
        config: { baseUrl: "http://market.local:8788/themes", name: "团队主题商店" }
      }
    });

    act(() => {
      root.render(
        <form onSubmit={outerSubmit}>
          <Harness open={true} onApplied={() => undefined} onClose={() => undefined} />
        </form>
      );
    });

    const tabs = [...document.body.querySelectorAll<HTMLButtonElement>(".theme-store-tab")];
    const marketTab = tabs.find((tab) => tab.textContent?.includes("在线商店"));
    act(() => { marketTab!.click(); });

    const uploadBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("上传主题"));
    expect(uploadBtn).not.toBeNull();
    act(() => { uploadBtn!.click(); });

    const submitBtn = document.body.querySelector<HTMLButtonElement>('.theme-market-publish-dialog button[type="submit"]');
    expect(submitBtn).not.toBeNull();
    await act(async () => { submitBtn!.click(); });

    const publishCall = sendMock.mock.calls.find(([cmd]) => (cmd as { type?: string })?.type === "theme-market.publish-local");
    expect(publishCall).toBeDefined();
    const reqId = (publishCall![0] as { requestId: string }).requestId;

    act(() => {
      useDesktopStore.setState((state) => applyThemeMarketMessage(state, {
        kind: "publish",
        requestId: reqId,
        ok: true,
        slug: "theme-ocean",
        version: "1.0.0",
        storeBaseUrl: "http://market.local:8788/themes",
        assetCount: 2,
        archiveBytes: 2048,
        themeId: "custom-ocean",
        market: {
          slug: "theme-ocean",
          version: "1.0.0",
          marketBaseUrl: "http://market.local:8788/themes",
          updatedAt: 1700000000000
        }
      }));
    });

    expect(outerSubmit).not.toHaveBeenCalled();

    expect(document.body.querySelector(".theme-market-publish-dialog .gallery-package-success")).not.toBeNull();
  });
});
