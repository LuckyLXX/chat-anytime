import { describe, expect, it } from "vitest";
import {
  DEFAULT_DARK_STORE_THEME_ID,
  DEFAULT_LIGHT_STORE_THEME_ID,
  STORE_BUILTIN_THEMES,
  TUKA_WORKSHOP_ASSET_SCOPE,
  TUKA_WORKSHOP_STORE_THEME_ID,
  buildThemeStoreItems,
  extractThemePalette,
  formatColorBadge,
  resolveActiveStoreTheme,
  resolveActiveThemeAssetScope
} from "./theme-store";

describe("theme store registry & palette extractor", () => {
  it("contains default light/dark plus official built-in Tuka Workshop theme", () => {
    expect(STORE_BUILTIN_THEMES.map((theme) => theme.id)).toEqual([
      DEFAULT_LIGHT_STORE_THEME_ID,
      DEFAULT_DARK_STORE_THEME_ID,
      TUKA_WORKSHOP_STORE_THEME_ID
    ]);
    expect(STORE_BUILTIN_THEMES.map((theme) => theme.name)).toEqual(["默认浅色", "默认黑色", "图卡工坊"]);
    expect(STORE_BUILTIN_THEMES.map((theme) => theme.fixedMode)).toEqual(["light", "dark", undefined]);

    const light = extractThemePalette(STORE_BUILTIN_THEMES[0]!.css, "light");
    const dark = extractThemePalette(STORE_BUILTIN_THEMES[1]!.css, "dark");
    expect(light.annotations.map((a) => `${a.label}:${a.badge}`)).toEqual([
      "主背景:#FFFFFF",
      "侧栏:#F4F4F5",
      "气泡:#F1F3F5",
      "强调色:#2563EB"
    ]);
    expect(dark.annotations.map((a) => `${a.label}:${a.badge}`)).toEqual([
      "主背景:#111114",
      "侧栏:#09090B",
      "气泡:#1E1F26",
      "强调色:#3B82F6"
    ]);

    const tuka = STORE_BUILTIN_THEMES[2]!;
    expect(tuka.assetScope).toBe(TUKA_WORKSHOP_ASSET_SCOPE);
    const tukaLight = extractThemePalette(tuka.css, "light", tuka.assetScope);
    const tukaDark = extractThemePalette(tuka.css, "dark", tuka.assetScope);
    expect(tukaLight.hasWallpaper).toBe(true);
    expect(tukaLight.wallpaperImage).toContain("pidesktop-file://theme/builtin-tuka-workshop/wallpaper-light.webp");
    expect(tukaDark.hasWallpaper).toBe(true);
    expect(tukaDark.wallpaperImage).toContain("pidesktop-file://theme/builtin-tuka-workshop/wallpaper-dark.webp");
  });

  it("extracts light/dark variables, legacy aliases, and scoped wallpaper URLs", () => {
    const css = `/* Theme Name: Test Theme */
/* 一段简短的测试主题说明 */
:root { --bg-primary: #faf5ff; --accent-primary: #7c3aed; }
:root[data-theme-effective="dark"] {
  --surface: #140f1f;
  --surface-sidebar: #0c0814;
  --user-bubble: #231838;
  --accent: #a78bfa;
  --chat-bg-image: url("wallpaper-dark.webp");
  --chat-bg-opacity: 0.35;
}`;
    const light = extractThemePalette(css, "light", "custom-1");
    expect(light.surface).toBe("#faf5ff");
    expect(light.accent).toBe("#7c3aed");

    const dark = extractThemePalette(css, "dark", "custom-1");
    expect(dark.surface).toBe("#140f1f");
    expect(dark.sidebar).toBe("#0c0814");
    expect(dark.userBubble).toBe("#231838");
    expect(dark.accent).toBe("#a78bfa");
    expect(dark.hasWallpaper).toBe(true);
    expect(dark.wallpaperImage).toContain("pidesktop-file://theme/custom-1/wallpaper-dark.webp");
    expect(dark.wallpaperOpacity).toBe(0.35);
    expect(dark.annotations.map((a) => `${a.label}:${a.badge}`)).toEqual([
      "主背景:#140F1F",
      "侧栏:#0C0814",
      "气泡:#231838",
      "强调色:#A78BFA"
    ]);
  });

  it("parses complex multi-mode wallpaper themes cleanly without failing on comments or rgb() values", () => {
    const forestCss = `/* Theme Name: 森野假日 Forest Holiday */
/*
 * 森野假日 —— 两张等距视角插画壁纸拼成的明暗双模式主题。
 */
:root[data-theme-effective="dark"] {
  --chat-bg-image: url("wallpaper-dark.webp");
  --chat-bg-opacity: 0.42;
  --surface: #0d1f27;
  --surface-sidebar: rgb(9 22 29 / 86%);
  --user-bubble: #1b3844;
  --accent: #ff9c4a;
}`;
    const dark = extractThemePalette(forestCss, "dark", "forest-1");
    expect(dark.hasWallpaper).toBe(true);
    expect(dark.wallpaperImage).toContain("pidesktop-file://theme/forest-1/wallpaper-dark.webp");
    expect(dark.annotations.map((a) => `${a.label}:${a.badge}`)).toEqual([
      "主背景:#0D1F27",
      "侧栏:#09161D 86%",
      "气泡:#1B3844",
      "强调色:#FF9C4A"
    ]);
  });

  it("formats hex and rgb/rgba color badges cleanly", () => {
    expect(formatColorBadge("#abc")).toBe("#AABBCC");
    expect(formatColorBadge("#111114")).toBe("#111114");
    expect(formatColorBadge("rgb(17 17 20)")).toBe("#111114");
    expect(formatColorBadge("rgb(17 17 20 / 80%)")).toBe("#111114 80%");
    expect(formatColorBadge("rgba(37, 99, 235, 1)")).toBe("#2563EB");
  });

  it("resolves active store theme across light/dark default, custom, modified, and draft states", () => {
    const customThemes = [{ id: "custom-a", name: "我的紫", css: ':root { --accent: #9333ea; }' }];
    const items = buildThemeStoreItems(customThemes);

    expect(resolveActiveStoreTheme({ theme: "light", customCss: "", customThemes }, "light", items)?.item.id).toBe(DEFAULT_LIGHT_STORE_THEME_ID);
    expect(resolveActiveStoreTheme({ theme: "dark", customCss: "", customThemes }, "dark", items)?.item.id).toBe(DEFAULT_DARK_STORE_THEME_ID);
    expect(resolveActiveStoreTheme({ theme: "system", customCss: "", customThemes }, "dark", items)?.item.id).toBe(DEFAULT_DARK_STORE_THEME_ID);

    const exactCustom = resolveActiveStoreTheme({ theme: "dark", customCss: customThemes[0]!.css, customThemes, customCssThemeId: "custom-a" }, "dark", items);
    expect(exactCustom).toMatchObject({ item: { id: "custom-a" }, modified: false });

    const modifiedCustom = resolveActiveStoreTheme({ theme: "dark", customCss: `${customThemes[0]!.css}\n/* edited */`, customThemes, customCssThemeId: "custom-a" }, "dark", items);
    expect(modifiedCustom).toMatchObject({ item: { id: "custom-a" }, modified: true });

    expect(resolveActiveStoreTheme({ theme: "dark", customCss: ":root { --accent: orange; }", customThemes }, "dark", items)).toBeUndefined();

    const tukaCss = STORE_BUILTIN_THEMES.find((t) => t.id === TUKA_WORKSHOP_STORE_THEME_ID)!.css;
    expect(resolveActiveStoreTheme({ theme: "dark", customCss: tukaCss, customThemes }, "dark", items)).toMatchObject({
      item: { id: TUKA_WORKSHOP_STORE_THEME_ID, assetScope: TUKA_WORKSHOP_ASSET_SCOPE },
      modified: false
    });
    expect(resolveActiveThemeAssetScope({ customCss: tukaCss, customThemes })).toBe(TUKA_WORKSHOP_ASSET_SCOPE);
    expect(resolveActiveThemeAssetScope({ customCss: "/* Theme Name: 图卡工坊 legacy */\n:root {}", customThemes })).toBe(TUKA_WORKSHOP_ASSET_SCOPE);
    expect(resolveActiveThemeAssetScope({ customCss: customThemes[0]!.css, customThemes, customCssThemeId: "custom-a" })).toBe("custom-a");
  });
});
