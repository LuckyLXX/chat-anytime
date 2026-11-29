/**
 * 主题运行时共用件（2026-09-23 从 App.tsx 抽出，App 与外观页共用）。
 *
 * `customCssHasWallpaper` 同时被应用外壳（App.tsx 把主题 CSS/壁纸属性写进 `<html>`）
 * 和外观页的实时预览（ThemePreview）消费，放在组件里会形成 App ↔ 外观页的循环依赖，
 * 所以落到 lib 层。
 *
 * 2026-09-26：资产不再经渲染端转换（旧 `themeAssetsForAppearance` /
 * `useThemeAssetUrls` / data URL → blob 的链路已删）。主题引用的相对 `url()` 由
 * `resolveThemeAssetUrls`（`src/shared/theme-assets.ts`）直接改写成
 * `pidesktop-file://theme/<scope>/<relative>`，浏览器自己读盘、解码、缓存。
 *
 * 2026-10-03：新增 `readUiThemeContext`——渲染端是「当前界面长什么样」的唯一事实
 * 来源（OS 深浅由 `matchMedia` 解、自定义主题改了哪些 token 只有计算样式知道），
 * 这份快照经 `ui.themeContext` 命令推给 utility，用于给 Div 气泡提示词补一行主题信息。
 */

import type { AppearanceSettings, UiThemeContext, UiThemePalette } from "../../../shared/protocol.js";

/**
 * 自定义 CSS 是否声明了壁纸（决定 html[data-theme-wallpaper] 与预览的壁纸层）。
 *
 * `\s*` 必须包含在否定预查里面：包在外面的话，`--chat-bg-image: none`（冒号后有空格）
 * 会因 `\s*` 回退成空匹配而误判成壁纸（2026-10-03 修，同时护住上报给模型的那一行）。
 */
export function customCssHasWallpaper(css: string): boolean {
  return /--chat-bg-image\s*:(?!\s*none\b)/iu.test(css);
}

/**
 * 上报给模型的调色板（键 → 主题变量名）。与 `div-prompt.ts` 的
 * `UI_THEME_PALETTE_ORDER` 是同一份键表（那边决定提示词里的书写顺序），改这里要同步。
 */
const UI_THEME_TOKENS: ReadonlyArray<readonly [keyof UiThemePalette, string]> = [
  ["surface", "--surface"],
  ["surfaceRaised", "--surface-raised"],
  ["text", "--text"],
  ["textMuted", "--text-muted"],
  ["border", "--border"],
  ["accent", "--accent"],
  ["accentSoft", "--accent-soft"]
];

/**
 * 当前对话阅读形态（与 App 外壳写入 `data-ui-chat-style` 同源）：
 * - 用户在「外观 → 界面微调」显式选了 `editorial` / `bubble` 时优先遵从；
 * - 缺省（跟随主题）时，内置默认主题（浅色/黑色）走去线无框的 `editorial` 阅读流；
 *   壁纸主题或自定义 CSS 自动保留 `bubble` 卡片以确保可读性。
 */
export function resolveEffectiveChatStyle(
  appearance: Pick<AppearanceSettings, "themePreset" | "customCss" | "tune">
): "editorial" | "bubble" {
  const explicit = appearance.tune?.chatStyle;
  if (explicit === "editorial" || explicit === "bubble") return explicit;
  if (customCssHasWallpaper(appearance.customCss) || appearance.customCss.trim().length > 0) {
    return "bubble";
  }
  return "editorial";
}

function clampByte(n: number): number {
  return Math.min(255, Math.max(0, Math.round(n)));
}

function toHexByte(n: number): string {
  return clampByte(n).toString(16).padStart(2, "0");
}

/**
 * 把浏览器计算样式返回的 `#rgb` / `#rrggbb` / `#rrggbbaa` / `rgb(...)` 归一成
 * Windows `titleBarOverlay` 接受的 `#rrggbb`（带 alpha 时仅在完全透明时保留 `#00000000`）。
 */
export function cssColorToHex(value: string, fallback: string): string {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const hexMatch = /^#([\da-f]+)$/iu.exec(trimmed);
  if (hexMatch) {
    const digits = hexMatch[1]!;
    if (digits.length === 3) return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`.toLowerCase();
    if (digits.length === 6) return `#${digits.toLowerCase()}`;
    if (digits.length === 8) return digits.endsWith("00") ? "#00000000" : `#${digits.slice(0, 6).toLowerCase()}`;
    return fallback;
  }
  const rgbMatch = /^rgba?\(([^)]+)\)$/iu.exec(trimmed);
  if (rgbMatch) {
    const parts = rgbMatch[1]!.split(/[\s,/]+/u).filter(Boolean);
    if (parts.length >= 3) {
      const r = Number(parts[0]);
      const g = Number(parts[1]);
      const b = Number(parts[2]);
      const a = parts.length >= 4 ? Number(parts[3]) : 1;
      if ([r, g, b].every((v) => Number.isFinite(v))) {
        if (Number.isFinite(a) && a <= 0) return "#00000000";
        return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
      }
    }
  }
  return fallback;
}

/**
 * 当前界面主题快照：明暗模式（按 `appearance.theme` + 系统 `prefers-color-scheme`
 * 解析，与 App 外壳写 `data-theme-effective` 的口径一致）、聊天区是否有壁纸
 * （与 `data-theme-wallpaper` 同一判据）、主题色板（从计算样式读实际值——自定义主题
 * 能改任意 token，读声明值会失真）。读不到的 token 不入表（不编造）。
 */
export function readUiThemeContext(appearance: Pick<AppearanceSettings, "theme" | "customCss">): UiThemeContext {
  const wantsDark = appearance.theme === "dark"
    || (appearance.theme === "system" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const wallpaper = customCssHasWallpaper(appearance.customCss);
  const palette: Partial<UiThemePalette> = {};
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    const computed = getComputedStyle(document.documentElement);
    for (const [key, token] of UI_THEME_TOKENS) {
      const value = computed.getPropertyValue(token).trim();
      if (value) palette[key] = value;
    }
  }
  return { mode: wantsDark ? "dark" : "light", wallpaper, palette };
}
