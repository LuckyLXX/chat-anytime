// @vitest-environment happy-dom
import { act } from "react";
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
import { useDesktopStore } from "../store";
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
});
