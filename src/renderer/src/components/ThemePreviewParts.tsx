import type { ReactNode } from "react";
import type { ThemeMode } from "../../../shared/protocol";
import type { ThemeMarketModePalette, ThemeMarketTheme } from "../../../shared/theme-market";
import type { ThemePreviewPalette } from "../lib/theme-store";

/**
 * 主题商店卡片共用视觉片段（本地主题与在线主题 100% 复用同一套壁纸格与气泡配色条，保证 UI 完全统一）。
 */

/** 将在线主题接口下发的色板快照转换为与本地 `extractThemePalette` 完全一致的预览结构。 */
export function marketThemeModePalette(theme: ThemeMarketTheme, mode: ThemeMode): ThemePreviewPalette {
  const fallbackLight: ThemeMarketModePalette = {
    surface: "#ffffff",
    sidebar: "#f4f4f5",
    border: "#e4e4e7",
    text: "#18181b",
    textMuted: "#63636e",
    accent: "#2563eb",
    accentSoft: "#eff6ff",
    userBubble: "#f1f3f5",
    userBubbleBorder: "#e2e6ea",
    textOnUserBubble: "#18181b",
    aiBubble: "#ffffff",
    aiBubbleBorder: "#e4e4e7"
  };
  const fallbackDark: ThemeMarketModePalette = {
    surface: "#111114",
    sidebar: "#09090b",
    border: "#23232a",
    text: "#f4f4f6",
    textMuted: "#8e8e9a",
    accent: "#3b82f6",
    accentSoft: "#17253d",
    userBubble: "#1e1f26",
    userBubbleBorder: "#2e303a",
    textOnUserBubble: "#ffffff",
    aiBubble: "#111114",
    aiBubbleBorder: "#23232a"
  };
  const src = theme.palette?.[mode] ?? (mode === "dark" ? fallbackDark : fallbackLight);
  const wpUrl = mode === "light" ? theme.lightWallpaperUrl : theme.darkWallpaperUrl;
  return {
    surface: src.surface,
    sidebar: src.sidebar,
    raised: src.surface,
    border: src.border,
    text: src.text,
    textMuted: src.textMuted,
    accent: src.accent,
    accentSoft: src.accentSoft,
    userBubble: src.userBubble,
    userBubbleBorder: src.userBubbleBorder,
    textOnUserBubble: src.textOnUserBubble,
    aiBubble: src.aiBubble,
    aiBubbleBorder: src.aiBubbleBorder,
    hasWallpaper: Boolean(wpUrl || theme.hasWallpaper),
    ...(wpUrl ? { wallpaperImage: `url("${wpUrl}")` } : {}),
    wallpaperOpacity: wpUrl ? 0.28 : 0,
    annotations: []
  };
}

/** 卡片上方的单幅壁纸（或纯色主题底色）展示格。 */
export function WallpaperShot({ mode, palette }: { mode: ThemeMode; palette: ThemePreviewPalette }): ReactNode {
  const label = mode === "light" ? "浅色" : "深色";
  return (
    <div
      className="theme-store-wallpaper-shot"
      data-wallpaper-mode={mode}
      style={{
        backgroundColor: palette.surface,
        backgroundImage: palette.wallpaperImage
          ? palette.wallpaperImage
          : `linear-gradient(135deg, ${palette.sidebar} 0%, ${palette.surface} 58%, ${palette.accentSoft} 100%)`
      }}
    >
      <span className="theme-store-wallpaper-label">{label}</span>
    </div>
  );
}

/** 壁纸正下方的消息气泡配色展示（用户气泡 + AI 气泡）。 */
export function BubblePreviewStrip({ mode, palette }: { mode: ThemeMode; palette: ThemePreviewPalette }): ReactNode {
  return (
    <div
      className="theme-store-bubble-strip"
      data-bubble-mode={mode}
      style={{
        backgroundColor: palette.surface,
        borderColor: palette.border
      }}
      aria-hidden="true"
    >
      <div
        className="theme-store-bubble-user"
        style={{
          backgroundColor: palette.userBubble,
          borderColor: palette.userBubbleBorder
        }}
      >
        <i style={{ backgroundColor: palette.textOnUserBubble, opacity: 0.78 }} />
      </div>
      <div className="theme-store-bubble-ai-row">
        <span className="theme-store-bubble-avatar" style={{ backgroundColor: palette.accent }} />
        <div
          className="theme-store-bubble-ai"
          style={{
            backgroundColor: palette.aiBubble,
            borderColor: palette.aiBubbleBorder
          }}
        >
          <i style={{ backgroundColor: palette.text, opacity: 0.8 }} />
          <i style={{ backgroundColor: palette.textMuted, opacity: 0.65 }} />
        </div>
      </div>
    </div>
  );
}
