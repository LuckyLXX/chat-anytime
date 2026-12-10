import type { AppearanceSettings, CustomThemeDefinition, ThemeMode } from "../../../shared/protocol";
import { activeThemeScope, resolveThemeAssetUrls } from "../../../shared/theme-assets";
import { TUKA_WORKSHOP_THEME_CSS } from "../../../shared/tuka-workshop-theme";
import { customCssHasWallpaper } from "./theme-runtime";
import { themeWallpaperOpacity } from "./theme-presets";

/**
 * 主题商店注册表与配色解析（2026-12-06）。
 *
 * 设计原则：
 * 1. 内置主题（`STORE_BUILTIN_THEMES`）当前只收拢应用原生的「默认浅色」与「默认黑色」
 *    两套内置主题，同时保留声明式扩展结构——后续要内置新主题时，只需往数组中追加条目
 *    （可为单模式 `fixedMode` 或双模式纯 CSS），即可自动获得预览框、背景配色标注与切换能力。
 * 2. 配色提取器（`extractThemePalette`）对内置主题与用户自定义主题（含带壁纸主题）一视同仁：
 *    从 CSS 规则中按深浅模式解析 `--surface` / `--surface-sidebar` / `--user-bubble` / `--accent`
 *    等核心变量，并递归展开 `var(...)` 与壁纸协议地址，供商店卡片预览框与配色标注条直接渲染。
 */

export interface StoreBuiltinTheme {
  id: string;
  name: string;
  description: string;
  tags: readonly string[];
  /** 若指定（如默认浅色 / 默认黑色），点击切换时会同步设置明暗模式，预览框也固定按该模式展示。 */
  fixedMode?: ThemeMode;
  /** 随包只读资产作用域（如 `builtin-tuka-workshop`，对应 `resources/themes/tuka-workshop/`）。 */
  assetScope?: string;
  /** 升级兼容兜底：即使旧版本落盘的 CSS 文本有细微更新，也能据此找回内置资产作用域。 */
  cssNamePrefix?: string;
  css: string;
}

export interface ThemeStoreItem {
  id: string;
  name: string;
  description: string;
  source: "builtin" | "custom";
  tags: readonly string[];
  fixedMode?: ThemeMode;
  css: string;
  assetScope?: string;
  customTheme?: CustomThemeDefinition;
}

export interface ThemeColorAnnotation {
  key: "surface" | "sidebar" | "userBubble" | "accent";
  label: string;
  color: string;
  badge: string;
}

export interface ThemePreviewPalette {
  surface: string;
  sidebar: string;
  raised: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  userBubble: string;
  userBubbleBorder: string;
  textOnUserBubble: string;
  aiBubble: string;
  aiBubbleBorder: string;
  hasWallpaper: boolean;
  wallpaperImage?: string;
  wallpaperOpacity: number;
  annotations: readonly ThemeColorAnnotation[];
}

export const DEFAULT_LIGHT_STORE_THEME_ID = "builtin:default-light";
export const DEFAULT_DARK_STORE_THEME_ID = "builtin:default-dark";
export const TUKA_WORKSHOP_STORE_THEME_ID = "builtin:tuka-workshop";
export const TUKA_WORKSHOP_ASSET_SCOPE = "builtin-tuka-workshop";

export const STORE_BUILTIN_THEMES: readonly StoreBuiltinTheme[] = [
  {
    id: DEFAULT_LIGHT_STORE_THEME_ID,
    name: "默认浅色",
    description: "素白浮岛 · 清晰克制",
    tags: ["内置", "浅色"],
    fixedMode: "light",
    css: ""
  },
  {
    id: DEFAULT_DARK_STORE_THEME_ID,
    name: "默认黑色",
    description: "曜石深黑 · 沉浸护眼",
    tags: ["内置", "深色"],
    fixedMode: "dark",
    css: ""
  },
  {
    id: TUKA_WORKSHOP_STORE_THEME_ID,
    name: "图卡工坊",
    description: "官方虚拟形象「图卡」明暗双模式 · 多图层立绘与边角装饰",
    tags: ["内置", "官方", "双模式", "壁纸"],
    assetScope: TUKA_WORKSHOP_ASSET_SCOPE,
    cssNamePrefix: "/* Theme Name: 图卡工坊",
    css: TUKA_WORKSHOP_THEME_CSS
  }
];

const DEFAULT_LIGHT_VARS: Record<string, string> = {
  "--surface": "#ffffff",
  "--surface-muted": "#f4f4f5",
  "--surface-raised": "#f7f7f8",
  "--surface-conversation": "var(--surface)",
  "--surface-sidebar": "var(--surface-muted)",
  "--border": "#e4e4e7",
  "--text": "#18181b",
  "--text-muted": "#63636e",
  "--accent": "#2563eb",
  "--accent-soft": "#eff6ff",
  "--user-bubble": "#f1f3f5",
  "--user-bubble-border": "#e2e6ea",
  "--text-on-user-bubble": "#18181b",
  "--ai-bubble": "var(--surface)",
  "--border-assistant": "var(--border)",
  "--chat-bg-image": "none",
  "--chat-bg-opacity": "0"
};

const DEFAULT_DARK_VARS: Record<string, string> = {
  "--surface": "#111114",
  "--surface-muted": "#09090b",
  "--surface-raised": "#19191e",
  "--surface-conversation": "var(--surface)",
  "--surface-sidebar": "var(--surface-muted)",
  "--border": "#23232a",
  "--text": "#f4f4f6",
  "--text-muted": "#8e8e9a",
  "--accent": "#3b82f6",
  "--accent-soft": "#17253d",
  "--user-bubble": "#1e1f26",
  "--user-bubble-border": "#2e303a",
  "--text-on-user-bubble": "#ffffff",
  "--ai-bubble": "var(--surface)",
  "--border-assistant": "var(--border)",
  "--chat-bg-image": "none",
  "--chat-bg-opacity": "0"
};

const LEGACY_VAR_ALIASES: readonly [RegExp, string][] = [
  [/--bg-primary(?![-\w])/gu, "--surface"],
  [/--bg-secondary(?![-\w])/gu, "--surface-muted"],
  [/--bg-tertiary(?![-\w])/gu, "--surface-raised"],
  [/--bg-card(?![-\w])/gu, "--surface-raised"],
  [/--text-primary(?![-\w])/gu, "--text"],
  [/--text-secondary(?![-\w])/gu, "--text-muted"],
  [/--border-color(?![-\w])/gu, "--border"],
  [/--accent-primary(?![-\w])/gu, "--accent"]
];

function normalizeAliases(css: string): string {
  return LEGACY_VAR_ALIASES.reduce((acc, [pattern, replacement]) => acc.replace(pattern, replacement), css);
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, "");
}

function parseDeclarations(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+)/gu)) {
    const name = match[1]?.trim();
    const rawValue = match[2]?.replace(/\s*!important\s*$/iu, "").trim();
    if (name && rawValue) vars[name] = rawValue;
  }
  return vars;
}

function classifyRootSelector(selector: string): "generic" | "light" | "dark" | "ignore" {
  const normalized = selector.trim();
  if (!normalized || normalized.startsWith("@")) return "ignore";
  if (!/(?::root|\bhtml\b|\.theme-(?:light|dark))/iu.test(normalized)) return "ignore";
  const parts = normalized.split(",").map((part) => part.trim()).filter(Boolean);
  let sawGeneric = false;
  let sawLight = false;
  let sawDark = false;
  for (const part of parts) {
    if (/\s+(?![+>~])/u.test(part.replace(/\[[^\]]*\]/gu, ""))) continue;
    if (/\[data-ui-/iu.test(part)) continue;
    const isDark = /(?:data-theme-effective|data-theme)[^,\]]*=\s*["']?dark\b|\.theme-dark|html:not\(\.theme-light\)/iu.test(part);
    const isLight = /(?:data-theme-effective|data-theme)[^,\]]*=\s*["']?light\b|\.theme-light/iu.test(part);
    if (isDark && !isLight) sawDark = true;
    else if (isLight && !isDark) sawLight = true;
    else if (/(?::root|\bhtml\b)/iu.test(part)) sawGeneric = true;
  }
  if (sawDark && !sawLight) return "dark";
  if (sawLight && !sawDark) return "light";
  if (sawGeneric) return "generic";
  return "ignore";
}

function resolveVar(name: string, vars: Record<string, string>, depth = 0): string | undefined {
  if (depth > 6) return undefined;
  const raw = vars[name];
  if (!raw) return undefined;
  const varPattern = /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/gu;
  if (!raw.includes("var(")) return raw.trim();
  return raw.replace(varPattern, (_full, ref: string, fallback?: string) => {
    const resolved = resolveVar(ref, vars, depth + 1);
    if (resolved) return resolved;
    return fallback ? fallback.trim() : "";
  }).trim();
}

function toHexByte(value: number): string {
  return Math.min(255, Math.max(0, Math.round(value))).toString(16).padStart(2, "0");
}

/** 将常见 CSS 颜色值格式化为紧凑可读的色值标注（如 #111114 或 #09161D 86%）。 */
export function formatColorBadge(color: string): string {
  const trimmed = color.trim();
  const hexMatch = /^#([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/iu.exec(trimmed);
  if (hexMatch) {
    const digits = hexMatch[1]!;
    if (digits.length === 3) {
      return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`.toUpperCase();
    }
    return `#${digits.slice(0, 6)}`.toUpperCase();
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/iu.exec(trimmed);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if ([r, g, b].every(Number.isFinite)) {
      const hex = `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`.toUpperCase();
      const alphaRaw = rgbMatch[4];
      if (!alphaRaw) return hex;
      const alpha = alphaRaw.endsWith("%") ? Number(alphaRaw.slice(0, -1)) : Math.round(Number(alphaRaw) * 100);
      if (Number.isFinite(alpha) && alpha < 99) return `${hex} ${Math.round(alpha)}%`;
      return hex;
    }
  }
  return trimmed.length > 18 ? `${trimmed.slice(0, 17)}…` : trimmed;
}

/**
 * 解析任意主题 CSS 在指定明暗模式下的核心配色与壁纸信息。
 * 支持内置主题、用户导入主题及带壁纸/旧变量别名的自定义 CSS。
 */
export function extractThemePalette(css: string, mode: ThemeMode, assetScope?: string): ThemePreviewPalette {
  const base = mode === "dark" ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS;
  const genericVars: Record<string, string> = {};
  const modeVars: Record<string, string> = {};

  if (css.trim()) {
    const cleaned = stripCssComments(normalizeAliases(css));
    for (const match of cleaned.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      const selector = match[1] ?? "";
      const declarations = match[2] ?? "";
      const bucket = classifyRootSelector(selector);
      if (bucket === "ignore") continue;
      const parsed = parseDeclarations(declarations);
      if (bucket === "generic") Object.assign(genericVars, parsed);
      else if (bucket === mode) Object.assign(modeVars, parsed);
    }
  }

  const merged: Record<string, string> = { ...base, ...genericVars, ...modeVars };
  const pick = (...tokens: string[]): string => {
    for (const token of tokens) {
      const value = resolveVar(token, merged);
      if (value && value !== "none" && value !== "transparent") return value;
    }
    return base[tokens[tokens.length - 1]!] ?? "#888888";
  };

  const surface = pick("--surface-conversation", "--surface");
  const sidebar = pick("--surface-sidebar", "--surface-muted", "--surface");
  const raised = pick("--surface-raised", "--surface");
  const border = pick("--border");
  const text = pick("--text");
  const textMuted = pick("--text-muted");
  const accent = pick("--accent");
  const accentSoft = pick("--accent-soft");
  const userBubble = pick("--user-bubble", "--surface-raised");
  const userBubbleBorder = pick("--user-bubble-border", "--border");
  const textOnUserBubble = pick("--text-on-user-bubble", "--text");
  const aiBubble = pick("--ai-bubble", "--surface");
  const aiBubbleBorder = pick("--border-assistant", "--border");

  const hasWallpaper = customCssHasWallpaper(css);
  const rawBgImage = resolveVar("--chat-bg-image", merged);
  const wallpaperImage = hasWallpaper && rawBgImage && rawBgImage !== "none"
    ? (assetScope ? resolveThemeAssetUrls(rawBgImage, assetScope) : rawBgImage)
    : undefined;
  const wallpaperOpacity = hasWallpaper ? (themeWallpaperOpacity(css, mode) ?? 0.25) : 0;

  const annotations: ThemeColorAnnotation[] = [
    { key: "surface", label: "主背景", color: surface, badge: formatColorBadge(surface) },
    { key: "sidebar", label: "侧栏", color: sidebar, badge: formatColorBadge(sidebar) },
    { key: "userBubble", label: "气泡", color: userBubble, badge: formatColorBadge(userBubble) },
    { key: "accent", label: "强调色", color: accent, badge: formatColorBadge(accent) }
  ];

  return {
    surface,
    sidebar,
    raised,
    border,
    text,
    textMuted,
    accent,
    accentSoft,
    userBubble,
    userBubbleBorder,
    textOnUserBubble,
    aiBubble,
    aiBubbleBorder,
    hasWallpaper,
    ...(wallpaperImage ? { wallpaperImage } : {}),
    wallpaperOpacity,
    annotations
  };
}

/** 从自定义 CSS 顶部注释抽取简短说明，作为主题商店卡片副标题。 */
export function describeCustomThemeCss(css: string): string {
  const hasWallpaper = customCssHasWallpaper(css);
  const commentBlocks = [...css.matchAll(/\/\*([\s\S]*?)\*\//gu)].map((match) => match[1] ?? "");
  for (const block of commentBlocks) {
    const lines = block
      .split(/\r?\n/u)
      .map((line) => line.replace(/^\s*\*?\s*/u, "").trim())
      .filter((line) => line && !/^(?:Theme Name|主题|theme type)\s*[:：]/iu.test(line));
    if (lines[0]) {
      return lines[0].length > 48 ? `${lines[0].slice(0, 47)}…` : lines[0];
    }
  }
  return hasWallpaper ? "含壁纸的自定义主题" : "自定义 CSS 配色主题";
}

/** 构造主题商店展示清单（内置主题 + 用户自定义主题）。 */
export function buildThemeStoreItems(customThemes: readonly CustomThemeDefinition[]): ThemeStoreItem[] {
  const builtins: ThemeStoreItem[] = STORE_BUILTIN_THEMES.map((theme) => ({
    id: theme.id,
    name: theme.name,
    description: theme.description,
    source: "builtin",
    tags: theme.tags,
    ...(theme.fixedMode ? { fixedMode: theme.fixedMode } : {}),
    ...(theme.assetScope ? { assetScope: theme.assetScope } : {}),
    css: theme.css
  }));
  const customs: ThemeStoreItem[] = customThemes.map((theme) => ({
    id: theme.id,
    name: theme.name,
    description: describeCustomThemeCss(theme.css),
    source: "custom",
    tags: customCssHasWallpaper(theme.css) ? ["自定义", "壁纸"] : ["自定义"],
    css: theme.css,
    assetScope: theme.id,
    customTheme: theme
  }));
  return [...builtins, ...customs];
}

export interface ActiveStoreThemeMatch {
  item: ThemeStoreItem;
  /** 用户在自定义主题基础上改动了 CSS 但尚未重新保存。 */
  modified: boolean;
}

/** 根据当前 `appearance` 与生效明暗模式定位正在使用的商店主题（未命中则返回 undefined = 未保存草稿）。 */
export function resolveActiveStoreTheme(
  appearance: Pick<AppearanceSettings, "theme" | "customCss" | "customThemes" | "customCssThemeId">,
  effectiveMode: ThemeMode,
  items: readonly ThemeStoreItem[] = buildThemeStoreItems(appearance.customThemes)
): ActiveStoreThemeMatch | undefined {
  if (appearance.customCssThemeId) {
    const byOrigin = items.find((item) => item.source === "custom" && item.id === appearance.customCssThemeId);
    if (byOrigin) return { item: byOrigin, modified: byOrigin.css !== appearance.customCss };
  }
  if (!appearance.customCss.trim()) {
    const mode = appearance.theme === "light" ? "light" : appearance.theme === "dark" ? "dark" : effectiveMode;
    const defaultId = mode === "dark" ? DEFAULT_DARK_STORE_THEME_ID : DEFAULT_LIGHT_STORE_THEME_ID;
    const fallback = items.find((item) => item.id === defaultId);
    return fallback ? { item: fallback, modified: false } : undefined;
  }
  const byCustomCss = items.find((item) => item.source === "custom" && item.css === appearance.customCss);
  if (byCustomCss) return { item: byCustomCss, modified: false };
  const byBuiltinCss = items.find((item) => item.source === "builtin" && item.css.trim().length > 0 && item.css === appearance.customCss);
  if (byBuiltinCss) return { item: byBuiltinCss, modified: false };
  const trimmedCss = appearance.customCss.trimStart();
  const byBuiltinHeader = STORE_BUILTIN_THEMES.find(
    (theme) => theme.cssNamePrefix && trimmedCss.startsWith(theme.cssNamePrefix)
  );
  if (byBuiltinHeader) {
    const matched = items.find((item) => item.id === byBuiltinHeader.id);
    if (matched) return { item: matched, modified: matched.css !== appearance.customCss };
  }
  return undefined;
}

/**
 * 渲染端统一解析当前主题资产作用域：
 * - 自定义主题（含编辑来源 id）沿用 `activeThemeScope`；
 * - 命中带随包资产的内置主题（如「图卡工坊」`builtin-tuka-workshop`）时返回该内置作用域，
 *   确保主窗口与外观预览都能经 `pidesktop-file://theme/builtin-<slug>/...` 直读随包资产。
 */
export function resolveActiveThemeAssetScope(
  appearance: Pick<AppearanceSettings, "customCss" | "customThemes" | "customCssThemeId">
): string {
  if (appearance.customCssThemeId && appearance.customThemes.some((theme) => theme.id === appearance.customCssThemeId)) {
    return appearance.customCssThemeId;
  }
  if (appearance.customThemes.some((theme) => theme.css === appearance.customCss)) {
    return activeThemeScope(appearance);
  }
  if (appearance.customCss.trim().length > 0) {
    const trimmed = appearance.customCss.trimStart();
    const builtin = STORE_BUILTIN_THEMES.find(
      (theme) =>
        theme.assetScope
        && (theme.css === appearance.customCss || (theme.cssNamePrefix && trimmed.startsWith(theme.cssNamePrefix)))
    );
    if (builtin?.assetScope) return builtin.assetScope;
  }
  return activeThemeScope(appearance);
}
