import { describe, expect, it } from "vitest";
import { BUILTIN_THEMES, THEME_PRESETS, bubbleOpacityCss, chatStyleOverrideCss, collectThemeLayers, panelOpacityCss, scopeCustomThemeCss, scopeCustomThemeCssForPreview, themePresetCss, themePreviewCss, themeWallpaperOpacity, wallpaperOpacityCss } from "./theme-presets";

describe("theme presets", () => {
  it("keeps only the unified default preset backed by built-in light and dark themes", () => {
    expect(THEME_PRESETS.map((preset) => preset.id)).toEqual(["default"]);
    expect(BUILTIN_THEMES.map((theme) => theme.mode)).toEqual(["light", "dark"]);
    expect(themePresetCss("default")).toBe("");
  });

  it("lets custom root rules override preset selectors", () => {
    expect(scopeCustomThemeCss(':root[data-theme-effective="dark"] { --accent: red; }'))
      .toBe(':root[data-theme-custom][data-theme-effective="dark"] { --accent: red; }');
  });

  it("emits independent light and dark variables for nested previews", () => {
    const css = themePreviewCss("default");
    expect(css).toContain('.theme-preview-scope[data-theme-effective="light"]');
    expect(css).toContain('.theme-preview-scope[data-theme-effective="dark"]');
    expect(css).toContain("--surface: #ffffff;");
    expect(css).toContain("--surface-muted: #f4f4f5;");
    expect(css).toContain("--accent: #2563eb;");
    expect(css).toContain("--surface: #111114;");
    expect(css).toContain("--surface-muted: #09090b;");
    expect(css).toContain("--accent: #3b82f6;");
  });

  it("includes explicit foreground and status tokens for dark surfaces", () => {
    const css = themePreviewCss("default");
    expect(css).toContain("--text-on-user-bubble: #ffffff;");
    expect(css).toContain("--inline-code-text: var(--accent-hover);");
    expect(css).toContain("--danger-soft: #3b1522;");
    expect(css).toContain("--diff-remove-text: #fda4af;");
  });

  it("reads generic and mode-specific wallpaper opacity values", () => {
    const css = `:root { --chat-bg-opacity: 24%; }
:root[data-theme-effective="light"] { --chat-bg-opacity: 0.18; }
:root[data-theme-effective="dark"] { --chat-bg-opacity: 0.16 !important; }`;

    expect(themeWallpaperOpacity(css, "light")).toBe(0.18);
    expect(themeWallpaperOpacity(css, "dark")).toBe(0.16);
    expect(themeWallpaperOpacity(":root { --chat-bg-opacity: 24%; }", "light")).toBe(0.24);
  });

  it("clamps wallpaper opacity overrides before emitting CSS", () => {
    const css = wallpaperOpacityCss({ light: 1.5, dark: -0.2 }, ".preview");

    expect(css).toContain('.preview[data-theme-wallpaper="true"][data-theme-effective="light"] {\n  --chat-bg-opacity: 1 !important;\n}');
    expect(css).toContain('.preview[data-theme-wallpaper="true"][data-theme-effective="dark"] {\n  --chat-bg-opacity: 0 !important;\n}');
  });

  it("lets explicit opacity overrides win over important theme declarations", () => {
    expect(wallpaperOpacityCss({ dark: 0.42 }, ".preview"))
      .toBe('.preview[data-theme-wallpaper="true"][data-theme-effective="dark"] {\n  --chat-bg-opacity: 0.42 !important;\n}');
  });

  it("emits nothing without a stored slider preference", () => {
    expect(wallpaperOpacityCss(undefined, ".preview")).toBe("");
    expect(wallpaperOpacityCss({ light: Number.NaN }, ".preview")).toBe("");
  });

  it("emits bubble-alpha per mode with rounded integer percentages", () => {
    const css = bubbleOpacityCss({ light: 0.8, dark: 0.65 }, ".preview");

    expect(css).toContain('.preview[data-theme-wallpaper="true"][data-theme-effective="light"] {\n  --bubble-alpha: 80% !important;\n}');
    expect(css).toContain('.preview[data-theme-wallpaper="true"][data-theme-effective="dark"] {\n  --bubble-alpha: 65% !important;\n}');
  });

  it("clamps and drops invalid bubble-opacity values", () => {
    expect(bubbleOpacityCss({ light: 1.9, dark: -0.3 }, ".preview"))
      .toBe('.preview[data-theme-wallpaper="true"][data-theme-effective="light"] {\n  --bubble-alpha: 100% !important;\n}\n.preview[data-theme-wallpaper="true"][data-theme-effective="dark"] {\n  --bubble-alpha: 0% !important;\n}');
    expect(bubbleOpacityCss(undefined, ".preview")).toBe("");
    expect(bubbleOpacityCss({ dark: Number.NaN }, ".preview")).toBe("");
  });

  it("emits panel-alpha per mode with rounded integer percentages", () => {
    const css = panelOpacityCss({ light: 0.75, dark: 1 }, ".preview");

    expect(css).toContain('.preview[data-theme-wallpaper="true"][data-theme-effective="light"] {\n  --panel-alpha: 75% !important;\n}');
    expect(css).toContain('.preview[data-theme-wallpaper="true"][data-theme-effective="dark"] {\n  --panel-alpha: 100% !important;\n}');
  });

  it("clamps and drops invalid panel-opacity values", () => {
    expect(panelOpacityCss({ light: 1.9, dark: -0.3 }, ".preview"))
      .toBe('.preview[data-theme-wallpaper="true"][data-theme-effective="light"] {\n  --panel-alpha: 100% !important;\n}\n.preview[data-theme-wallpaper="true"][data-theme-effective="dark"] {\n  --panel-alpha: 0% !important;\n}');
    expect(panelOpacityCss(undefined, ".preview")).toBe("");
    expect(panelOpacityCss({ light: Number.NaN }, ".preview")).toBe("");
  });

  it("emits explicit chatStyle overrides and leaves theme untouched when following theme", () => {
    expect(chatStyleOverrideCss(undefined, ":root[data-theme-custom]")).toBe("");

    const editorial = chatStyleOverrideCss("editorial", ":root[data-theme-custom]");
    expect(editorial).toContain(':root[data-theme-custom][data-theme-effective][data-ui-chat-style="editorial"] .message-assistant[data-role="assistant"] > .message-body[data-part="bubble"]');
    expect(editorial).toContain("background: transparent;");
    expect(editorial).toContain("::before");
    expect(editorial).toContain("display: none;");

    const bubble = chatStyleOverrideCss("bubble", ":root[data-theme-custom]");
    expect(bubble).toContain(':root[data-theme-custom][data-theme-effective][data-ui-chat-style="bubble"] .message-assistant[data-role="assistant"]:not(.pending-response) > .message-body[data-part="bubble"]');
    expect(bubble).toContain("color-mix(in srgb, var(--ai-bubble) var(--bubble-alpha, 80%), transparent)");
    expect(bubble).toContain(".html-bubble:only-child");
  });

  it("redirects ChatAnyTime mode selectors into a preview scope", () => {
    expect(scopeCustomThemeCssForPreview("html.theme-light { --accent: red; } :root { --surface: blue; }"))
      .toBe('.theme-preview-scope[data-theme-custom][data-theme-effective="light"] { --accent: red; } .theme-preview-scope[data-theme-custom][data-theme-effective] { --surface: blue; }');
  });

  it("maps common ChatAnyTime variables into the desktop token names", () => {
    expect(scopeCustomThemeCss(':root { --bg-primary: #111; --accent-primary: #f0a; color: var(--text-primary); }'))
      .toBe(':root[data-theme-custom][data-theme-effective] { --surface: #111; --accent: #f0a; color: var(--text); }');
  });

  it("keeps ChatAnyTime semantic bubble variables and maps success colors", () => {
    const css = scopeCustomThemeCss(":root { --accent-success: #12b981; --ai-bubble: #101827; --tool-bubble-bg: #18243a; }");
    expect(css).toContain("--success: #12b981");
    expect(css).toContain("--ai-bubble: #101827");
    expect(css).toContain("--tool-bubble-bg: #18243a");
  });

  it("keeps ChatAnyTime wallpaper variables and scopes bubble styles", () => {
    const css = scopeCustomThemeCss("html.has-wallpaper .message-bubble { --chat-bg-image: url(wallpaper-dark.png); }");
    expect(css).toContain(':root[data-theme-custom][data-theme-wallpaper="true"]');
    expect(css).toContain(':root[data-theme-custom] .message-bubble');
    expect(css).toContain("--chat-bg-image: url(wallpaper-dark.png)");
  });

  it("collects decoration layer declarations with natural name ordering", () => {
    const css = `:root {
  --pi-layer-backdrop: url(palace.webp) center / cover no-repeat;
  --pi-layer-mascot-10: url(m10.webp) bottom right / 220px no-repeat;
  --pi-layer-mascot-2: url(m2.webp) bottom right / 200px no-repeat;
  --pi-video-portrait: url(loop.webm);
  --pi-overlay-frame: url(frame.webp) top / 600px repeat-x;
}
:root[data-theme-effective="dark"] { --pi-layer-backdrop: url(palace-dark.webp) center / cover no-repeat; }
.x { background: var(--pi-layer-backdrop); }`;

    expect(collectThemeLayers(css)).toEqual([
      { kind: "video", name: "portrait" },
      { kind: "layer", name: "backdrop" },
      { kind: "layer", name: "mascot-2" },
      { kind: "layer", name: "mascot-10" },
      { kind: "overlay", name: "frame" }
    ]);
  });

  it("collects no layers from ordinary theme CSS", () => {
    expect(collectThemeLayers(":root { --accent: red; } .x { background: var(--pi-layer-none-here); }")).toEqual([]);
    expect(collectThemeLayers("")).toEqual([]);
    expect(collectThemeLayers(":root { --pi-videotape: url(a.webm); --pi-video-: url(b.webm); }")).toEqual([]);
  });
});
