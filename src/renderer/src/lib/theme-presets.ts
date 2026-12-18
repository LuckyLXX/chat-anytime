import type { ThemeMode, ThemePresetId, WallpaperOpacityOverrides, BubbleOpacityOverrides, PanelOpacityOverrides } from "../../../shared/protocol";

export interface ThemePresetDefinition {
  id: ThemePresetId;
  name: string;
  description: string;
  swatches: readonly [string, string, string];
  css: string;
}

export interface BuiltinThemeDefinition {
  mode: ThemeMode;
  name: string;
  description: string;
  swatches: readonly [string, string, string];
  preview: {
    shell: string;
    surface: string;
    border: string;
    text: string;
    muted: string;
    accent: string;
    bubble: string;
  };
}

type ThemeVars = Record<string, string>;

const chatAnytimeVariableAliases: readonly [RegExp, string][] = [
  [/--bg-primary(?![-\w])/gu, "--surface"],
  [/--bg-secondary(?![-\w])/gu, "--surface-muted"],
  [/--bg-tertiary(?![-\w])/gu, "--surface-raised"],
  [/--bg-card(?![-\w])/gu, "--surface-raised"],
  [/--bg-hover(?![-\w])/gu, "--surface-button-hover"],
  [/--text-primary(?![-\w])/gu, "--text"],
  [/--text-secondary(?![-\w])/gu, "--text-muted"],
  [/--border-color(?![-\w])/gu, "--border"],
  [/--border-light(?![-\w])/gu, "--border-strong"],
  [/--accent-primary(?![-\w])/gu, "--accent"],
  [/--accent-secondary(?![-\w])/gu, "--accent-hover"],
  [/--accent-success(?![-\w])/gu, "--success"],
  [/--accent-danger(?![-\w])/gu, "--danger"]
];

const lightBase: ThemeVars = {
  "--chat-bg-image": "none",
  "--chat-bg-opacity": "0",
  "--chat-bg-size": "cover",
  "--chat-bg-repeat": "no-repeat",
  "--chat-bg-position": "center",
  "--surface": "#ffffff",
  "--surface-muted": "#f4f4f5",
  "--surface-raised": "#f7f7f8",
  "--surface-conversation": "var(--surface)",
  "--surface-sidebar": "var(--surface-muted)",
  "--surface-sidebar-tabs": "var(--surface-raised)",
  "--surface-sidebar-hover": "#ebebee",
  "--surface-sidebar-active": "var(--accent-soft)",
  "--surface-sidebar-badge": "#ebebee",
  "--surface-input": "var(--surface)",
  "--surface-footer": "var(--surface-muted)",
  "--surface-detail": "var(--surface-muted)",
  "--surface-button-hover": "#ebebee",
  "--preview-surface": "var(--surface)",
  "--border": "#e4e4e7",
  "--border-strong": "#d1d1d6",
  "--border-message": "var(--border)",
  "--border-assistant": "var(--border)",
  "--blockquote-border": "var(--border-strong)",
  "--text": "#18181b",
  "--text-muted": "#63636e",
  "--text-sidebar-active": "var(--text)",
  "--text-on-accent": "#ffffff",
  "--on-accent": "var(--text-on-accent)",
  "--text-on-user-bubble": "#18181b",
  "--avatar-user-text": "#ffffff",
  "--avatar-assistant-text": "#ffffff",
  "--avatar-user": "var(--accent)",
  "--avatar-assistant": "var(--text)",
  "--link": "var(--blue)",
  "--accent": "#2563eb",
  "--accent-hover": "#1d4ed8",
  "--accent-soft": "#eff6ff",
  "--accent-text": "#1d4ed8",
  "--accent-border": "#bfdbfe",
  "--focus-ring": "rgb(37 99 235 / 24%)",
  "--selection-bg": "#dbeafe",
  "--selection-text": "#1e3a8a",
  "--success": "#059669",
  "--success-soft": "#ecfdf5",
  "--success-border": "#6ee7b7",
  "--completed-border": "#34d399",
  "--danger": "#dc2626",
  "--danger-soft": "#fef2f2",
  "--danger-border": "#fca5a5",
  "--danger-text": "#b91c1c",
  "--warning": "#d97706",
  "--warning-soft": "#fffbeb",
  "--blue": "#2563eb",
  "--user-bubble": "#f1f3f5",
  "--user-bubble-border": "#e2e6ea",
  "--ai-bubble": "var(--surface)",
  "--tool-bubble-bg": "var(--accent-soft)",
  "--tool-bubble-border": "var(--border)",
  "--code-surface": "#16181d",
  "--code-text": "#e6e8ee",
  "--inline-code-surface": "var(--accent-soft)",
  "--inline-code-text": "var(--accent-hover)",
  "--syntax-keyword": "#c4b5fd",
  "--syntax-string": "#6ee7b7",
  "--syntax-number": "#fbbf24",
  "--syntax-comment": "#94a3b8",
  "--syntax-title": "#93c5fd",
  "--syntax-meta": "#fb7185",
  "--blockquote-surface": "var(--accent-soft)",
  "--diff-add-text": "#166534",
  "--diff-remove-text": "#b91c1c",
  "--diff-hunk-text": "#1d4ed8",
  "--diff-meta-text": "#4338ca",
  "--user-action-border": "rgb(24 24 27 / 14%)",
  "--user-action-surface": "rgb(24 24 27 / 5%)",
  "--panel-bg": "rgb(255 255 255 / 92%)",
  "--shadow-sm": "0 1px 2px rgb(15 23 42 / 4%), 0 1px 1px rgb(15 23 42 / 3%)",
  "--shadow-md": "0 4px 16px rgb(15 23 42 / 6%), 0 1px 3px rgb(15 23 42 / 4%)",
  "--shadow-lg": "0 20px 56px rgb(15 23 42 / 14%), 0 4px 14px rgb(15 23 42 / 6%)",
  "--scrollbar-track": "var(--surface-muted)",
  "--scrollbar-thumb": "rgb(24 24 27 / 18%)",
  "--scrollbar-thumb-hover": "rgb(24 24 27 / 34%)",
  "--overlay": "rgb(24 24 27 / 42%)"
};

const darkBase: ThemeVars = {
  "--chat-bg-image": "none",
  "--chat-bg-opacity": "0",
  "--chat-bg-size": "cover",
  "--chat-bg-repeat": "no-repeat",
  "--chat-bg-position": "center",
  "--surface": "#111114",
  "--surface-muted": "#09090b",
  "--surface-raised": "#19191e",
  "--surface-conversation": "var(--surface)",
  "--surface-sidebar": "var(--surface-muted)",
  "--surface-sidebar-tabs": "var(--surface-raised)",
  "--surface-sidebar-hover": "#23232a",
  "--surface-sidebar-active": "var(--accent-soft)",
  "--surface-sidebar-badge": "#19191e",
  "--surface-input": "var(--surface)",
  "--surface-footer": "var(--surface-muted)",
  "--surface-detail": "var(--surface-muted)",
  "--surface-button-hover": "#23232a",
  "--preview-surface": "var(--surface)",
  "--border": "#23232a",
  "--border-strong": "#32323c",
  "--border-message": "var(--border)",
  "--border-assistant": "var(--border)",
  "--blockquote-border": "var(--border-strong)",
  "--text": "#f4f4f6",
  "--text-muted": "#8e8e9a",
  "--text-sidebar-active": "var(--text)",
  "--text-on-accent": "#ffffff",
  "--on-accent": "var(--text-on-accent)",
  "--text-on-user-bubble": "#ffffff",
  "--avatar-user-text": "#ffffff",
  "--avatar-assistant-text": "#111114",
  "--avatar-user": "var(--accent)",
  "--avatar-assistant": "var(--text)",
  "--link": "var(--blue)",
  "--accent": "#3b82f6",
  "--accent-hover": "#60a5fa",
  "--accent-soft": "#17253d",
  "--accent-text": "#93c5fd",
  "--accent-border": "#284577",
  "--focus-ring": "rgb(96 165 250 / 32%)",
  "--selection-bg": "#1d4ed8",
  "--selection-text": "#ffffff",
  "--success": "#34d399",
  "--success-soft": "#0f2e24",
  "--success-border": "#10b981",
  "--completed-border": "#34d399",
  "--danger": "#fb7185",
  "--danger-soft": "#3b1522",
  "--danger-border": "#e11d48",
  "--danger-text": "#fda4af",
  "--warning": "#fbbf24",
  "--warning-soft": "#36260b",
  "--blue": "#93c5fd",
  "--user-bubble": "#1e1f26",
  "--user-bubble-border": "#2e303a",
  "--ai-bubble": "var(--surface)",
  "--tool-bubble-bg": "var(--accent-soft)",
  "--tool-bubble-border": "var(--border)",
  "--code-surface": "#09090b",
  "--code-text": "#ececf0",
  "--inline-code-surface": "#1b2436",
  "--inline-code-text": "#93c5fd",
  "--syntax-keyword": "#c4b5fd",
  "--syntax-string": "#86efac",
  "--syntax-number": "#fbbf24",
  "--syntax-comment": "#71717a",
  "--syntax-title": "#93c5fd",
  "--syntax-meta": "#fb7185",
  "--blockquote-surface": "var(--accent-soft)",
  "--diff-add-text": "#86efac",
  "--diff-remove-text": "#fda4af",
  "--diff-hunk-text": "#93c5fd",
  "--diff-meta-text": "#c4b5fd",
  "--user-action-border": "rgb(255 255 255 / 20%)",
  "--user-action-surface": "rgb(255 255 255 / 8%)",
  "--panel-bg": "rgb(17 17 20 / 94%)",
  "--shadow-sm": "0 1px 2px rgb(0 0 0 / 40%)",
  "--shadow-md": "0 8px 28px rgb(0 0 0 / 48%)",
  "--shadow-lg": "0 24px 72px rgb(0 0 0 / 68%)",
  "--scrollbar-track": "var(--surface-muted)",
  "--scrollbar-thumb": "rgb(244 244 246 / 18%)",
  "--scrollbar-thumb-hover": "rgb(244 244 246 / 34%)",
  "--overlay": "rgb(0 0 0 / 64%)"
};

function declarations(vars: ThemeVars): string {
  return Object.entries(vars).map(([name, value]) => `  ${name}: ${value};`).join("\n");
}

export const BUILTIN_THEMES: readonly BuiltinThemeDefinition[] = [
  {
    mode: "light",
    name: "默认浅色",
    description: "素白浮岛 · 清晰克制",
    swatches: ["#f4f4f5", "#ffffff", "#2563eb"],
    preview: {
      shell: "#f4f4f5",
      surface: "#ffffff",
      border: "#e4e4e7",
      text: "#18181b",
      muted: "#63636e",
      accent: "#2563eb",
      bubble: "#f1f3f5"
    }
  },
  {
    mode: "dark",
    name: "默认黑色",
    description: "曜石深黑 · 沉浸护眼",
    swatches: ["#09090b", "#111114", "#3b82f6"],
    preview: {
      shell: "#09090b",
      surface: "#111114",
      border: "#23232a",
      text: "#f4f4f6",
      muted: "#8e8e9a",
      accent: "#3b82f6",
      bubble: "#1e1f26"
    }
  }
];

const presetDefinitions: ThemePresetDefinition[] = [
  { id: "default", name: "默认", description: "素白浅色与曜石黑双主题", swatches: ["#f4f4f5", "#ffffff", "#09090b"], css: "" }
];

export const THEME_PRESETS: readonly ThemePresetDefinition[] = presetDefinitions;

export function themePresetCss(id: ThemePresetId): string {
  return THEME_PRESETS.find((preset) => preset.id === id)?.css ?? "";
}

function clampWallpaperOpacity(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function parseWallpaperOpacity(value: string): number | undefined {
  const trimmed = value.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\s*!important\s*$/iu, "").trim();
  const parsed = trimmed.endsWith("%") ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed);
  return Number.isFinite(parsed) ? clampWallpaperOpacity(parsed) : undefined;
}

/** Read the effective wallpaper opacity from a user-authored CSS theme. */
export function themeWallpaperOpacity(css: string, mode: ThemeMode): number | undefined {
  let genericOpacity: number | undefined;
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const selector = match[1] ?? "";
    const declarations = match[2] ?? "";
    const value = /--chat-bg-opacity\s*:\s*([^;]+)/iu.exec(declarations)?.[1];
    const opacity = value === undefined ? undefined : parseWallpaperOpacity(value);
    if (opacity === undefined) continue;
    const isDark = /(?:data-theme-effective|data-theme)[^{}]*(?:=|:)\s*["']?dark\b|\.theme-dark|html:not\(\.theme-light\)/iu.test(selector);
    const isLight = /(?:data-theme-effective|data-theme)[^{}]*(?:=|:)\s*["']?light\b|\.theme-light/iu.test(selector);
    if ((mode === "dark" && isDark && !isLight) || (mode === "light" && isLight && !isDark)) return opacity;
    if (!isDark && !isLight) genericOpacity = opacity;
  }
  return genericOpacity;
}

/**
 * Emit the wallpaper-opacity slider preference for the main document or a
 * preview scope. Themes own every color token; this is the only renderer-side
 * override, injected after the custom CSS on a more specific selector so it can
 * beat the [data-theme-wallpaper="true"] rules produced by scoped themes.
 */
export function wallpaperOpacityCss(overrides: WallpaperOpacityOverrides | undefined, scopeSelector = ":root"): string {
  if (!overrides) return "";
  return (["light", "dark"] as const).flatMap((mode) => {
    const value = overrides[mode];
    if (typeof value !== "number" || !Number.isFinite(value)) return [];
    return [`${scopeSelector}[data-theme-wallpaper="true"][data-theme-effective="${mode}"] {\n  --chat-bg-opacity: ${String(Number(clampWallpaperOpacity(value).toFixed(4)))} !important;\n}`];
  }).join("\n");
}

/**
 * Emit the bubble-opacity slider preference for the main document or a
 * preview scope. Same mechanics as wallpaperOpacityCss: injected after the
 * custom CSS on a more specific selector so it beats the base stylesheet
 * defaults; the value is an integer percentage for the --bubble-alpha
 * variable that the wallpaper-mode bubble rules consume via
 * `var(--bubble-alpha, 80%)`.
 */
export function bubbleOpacityCss(overrides: BubbleOpacityOverrides | undefined, scopeSelector = ":root"): string {
  if (!overrides) return "";
  return (["light", "dark"] as const).flatMap((mode) => {
    const value = overrides[mode];
    if (typeof value !== "number" || !Number.isFinite(value)) return [];
    return [`${scopeSelector}[data-theme-wallpaper="true"][data-theme-effective="${mode}"] {
  --bubble-alpha: ${String(Math.round(clampWallpaperOpacity(value) * 100))}% !important;
}`];
  }).join("\n");
}

/**
 * Emit the panel-opacity slider preference for the main document or a preview
 * scope. Controls how much of the theme's --panel-bg survives the wallpaper
 * mode color-mix blend (sidebar / topbar / right-panel / composer / dialogs);
 * the injected integer percentage feeds --panel-alpha with a 100% fallback in
 * the base stylesheet, keeping the theme's own panel color untouched.
 */
export function panelOpacityCss(overrides: PanelOpacityOverrides | undefined, scopeSelector = ":root"): string {
  if (!overrides) return "";
  return (["light", "dark"] as const).flatMap((mode) => {
    const value = overrides[mode];
    if (typeof value !== "number" || !Number.isFinite(value)) return [];
    return [`${scopeSelector}[data-theme-wallpaper="true"][data-theme-effective="${mode}"] {
  --panel-alpha: ${String(Math.round(clampWallpaperOpacity(value) * 100))}% !important;
}`];
  }).join("\n");
}

/**
 * Emit explicit user override for `appearance.tune.chatStyle` ("editorial" /
 * "bubble"). When undefined ("跟随主题"), returns "" so the active theme keeps
 * its own native bubble styling untouched. Otherwise emits high-specificity
 * rules injected after `scopeCustomThemeCss` so explicit user choice overrides
 * custom wallpaper themes like Hoshishio cleanly while honoring `--bubble-alpha`
 * and preserving the single-Div-bubble anti-double-shell reset.
 */
export function chatStyleOverrideCss(
  chatStyle: "editorial" | "bubble" | undefined,
  scopeSelector = ":root"
): string {
  if (!chatStyle) return "";
  if (chatStyle === "editorial") {
    const bubble = `${scopeSelector}[data-theme-effective][data-ui-chat-style="editorial"] .message-assistant[data-role="assistant"] > .message-body[data-part="bubble"]`;
    return `${bubble} {
  padding: 2px 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
${bubble}::before,
${bubble}::after {
  display: none;
}`;
  }
  const bubble = `${scopeSelector}[data-theme-effective][data-ui-chat-style="bubble"] .message-assistant[data-role="assistant"]:not(.pending-response) > .message-body[data-part="bubble"]`;
  const wallpaperBubble = `${scopeSelector}[data-theme-effective][data-ui-chat-style="bubble"][data-theme-wallpaper="true"] .message-assistant[data-role="assistant"]:not(.pending-response) > .message-body[data-part="bubble"]`;
  const htmlOnlySuffix = `:has(> .assistant-share-content > .rich-content > .html-bubble:only-child):not(:has(> .assistant-share-content > .rich-content > .markdown-surface))`;
  return `${bubble} {
  padding: 14px 18px;
  border: 1px solid var(--border-assistant);
  border-radius: var(--radius-bubble-ai, 14px);
  background: var(--ai-bubble);
  box-shadow: var(--shadow-sm);
}
${wallpaperBubble} {
  background: color-mix(in srgb, var(--ai-bubble) var(--bubble-alpha, 80%), transparent);
}
${bubble}${htmlOnlySuffix},
${wallpaperBubble}${htmlOnlySuffix} {
  padding: 0;
  border-color: transparent;
  background: transparent;
  box-shadow: none;
}`;
}

function baseThemeCssForScope(scopeSelector: string): string {
  return `
${scopeSelector}[data-theme-effective="light"] {
${declarations(lightBase)}
}

${scopeSelector}[data-theme-effective="dark"] {
${declarations(darkBase)}
}
`;
}

/**
 * Build the same light/dark preset variables for a nested preview scope. The
 * main window uses :root selectors, while a preview must not mutate them.
 */
export function themePreviewCss(id: ThemePresetId, scopeSelector = ".theme-preview-scope"): string {
  return `${baseThemeCssForScope(scopeSelector)}\n${themePresetCss(id).replaceAll(":root", scopeSelector)}`;
}

function normalizeChatAnyTimeVariables(css: string): string {
  return chatAnytimeVariableAliases.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), css);
}

function scopeModeSelectors(css: string, rootSelector: string): string {
  const commonRootSelector = `${rootSelector}[data-theme-effective]`;
  return css
    .replace(/html\.has-wallpaper:not\(\.theme-light\)/gu, `${rootSelector}[data-theme-wallpaper="true"][data-theme-effective="dark"]`)
    .replace(/html\.has-wallpaper\.theme-light/gu, `${rootSelector}[data-theme-wallpaper="true"][data-theme-effective="light"]`)
    .replace(/html\.has-wallpaper/gu, `${rootSelector}[data-theme-wallpaper="true"]`)
    .replace(/html\.theme-light/gu, `${rootSelector}[data-theme-effective="light"]`)
    .replace(/html\.theme-dark/gu, `${rootSelector}[data-theme-effective="dark"]`)
    .replace(/html:not\(\.theme-light\)/gu, `${rootSelector}[data-theme-effective="dark"]`)
    .replace(/:root(?=\[(?!data-theme-custom\b))/gu, rootSelector)
    .replace(/:root(?!\[data-theme-custom\])/gu, commonRootSelector)
    .replace(/(?<![\w-])\.message-bubble(?![\w-])/gu, `${rootSelector} .message-bubble`);
}

/**
 * Give user-authored root rules one extra attribute of specificity so they can
 * override preset variables while keeping ordinary component selectors in the
 * same cascade as the app stylesheet.
 */
export function scopeCustomThemeCss(css: string, rootSelector = ":root[data-theme-custom]"): string {
  return scopeModeSelectors(normalizeChatAnyTimeVariables(String(css || "")), rootSelector);
}

/**
 * Adapt the selector names used by ChatAnyTime theme templates to a nested
 * preview pane. Variable declarations remain user-authored CSS; only the
 * document-level mode selectors need to be redirected.
 */
export function scopeCustomThemeCssForPreview(css: string, scopeSelector = ".theme-preview-scope[data-theme-custom]"): string {
  return scopeModeSelectors(normalizeChatAnyTimeVariables(String(css || "")), scopeSelector);
}

export interface ThemeLayerDeclaration {
  kind: "layer" | "overlay" | "video";
  name: string;
}

const themeLayerDeclarationPattern = /--pi-(layer|overlay|video)-([a-z0-9][a-z0-9-]*)(?![\w-])\s*:/gu;

/**
 * Find decoration-layer declarations in custom theme CSS. Only names are collected:
 * `--pi-layer-*` / `--pi-overlay-*` paint via `background: var(...)` on a div, while
 * `--pi-video-*` mounts a real `<video>` element (ThemeVideoLayer) that resolves its
 * `src` from the inherited computed value at mount / mode switch. Layered stacking:
 * wallpaper < video < layer < UI < overlay < dialogs. No JavaScript re-parsing is needed
 * on mode switches for the div layers; the video component only reads the cascaded
 * custom property so light/dark declarations keep working.
 */
export function collectThemeLayers(css: string): ThemeLayerDeclaration[] {
  const found = new Map<string, ThemeLayerDeclaration>();
  for (const match of String(css || "").matchAll(themeLayerDeclarationPattern)) {
    const kind: ThemeLayerDeclaration["kind"] =
      match[1] === "overlay" ? "overlay" : match[1] === "video" ? "video" : "layer";
    const name = match[2] ?? "";
    if (!name) continue;
    found.set(`${kind}:${name}`, { kind, name });
  }
  const rank = { video: 0, layer: 1, overlay: 2 } as const;
  return [...found.values()].sort((a, b) => rank[a.kind] === rank[b.kind]
    ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
    : rank[a.kind] - rank[b.kind]);
}
