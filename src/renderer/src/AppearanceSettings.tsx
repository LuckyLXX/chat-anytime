import { Check, Palette, RotateCcw } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import type {
  AppearanceBlurMode,
  AppearanceSettings as AppearanceSettingsValue,
  DesktopSettings,
  InterfaceTuning,
  ThemeMode
} from "../../shared/protocol";
import { resolveThemeAssetUrls } from "../../shared/theme-assets";
import { AgentAvatar } from "./components/AgentAvatar";
import { RichContent } from "./components/RichContent";
import { ThemeVideoLayer } from "./components/ThemeVideoLayer";
import { ThemeStoreDialog } from "./components/ThemeStoreDialog";
import { BUILTIN_THEMES, bubbleOpacityCss, chatStyleOverrideCss, collectThemeLayers, panelOpacityCss, scopeCustomThemeCssForPreview, themePreviewCss, themeWallpaperOpacity, wallpaperOpacityCss } from "./lib/theme-presets";
import { customCssHasWallpaper, resolveEffectiveChatStyle } from "./lib/theme-runtime";
import { STORE_BUILTIN_THEMES, buildThemeStoreItems, extractThemePalette, resolveActiveStoreTheme, resolveActiveThemeAssetScope } from "./lib/theme-store";
import { useDesktopStore } from "./store";
import { useSavedHint } from "./lib/saved-hint";

/**
 * 外观页（设置页「外观」tab）。
 *
 * 分区结构：
 * ① 左列四张卡片：默认主题 / 主题商店入口 / 界面微调 / 透明度；
 * ② 右列 sticky 实时预览（`.appearance-preview`）；
 * ③ 自定义主题与 CSS 管理独立收拢到「主题商店」弹窗（`ThemeStoreDialog.tsx`），
 *    在商店里可按卡片浏览内置与自定义主题、查看背景配色标注、实时切换并点击「应用」落盘；
 * ④ 「取消 / 保存外观设置」固定在底部，提交走 `appearance.save`。
 */

interface AppearanceSettingsProps {
  settings: DesktopSettings;
  /** 「保存外观设置」提交后回调：父级刷新回滚基线，弹窗保持打开（2026-12-15 起保存不自动关闭）。 */
  onSaved(nextSettings: DesktopSettings): void;
  /** 主题商店「应用」落盘后回调：推进已提交外观基线，但不关闭设置弹窗。 */
  onThemeApplied?(nextSettings: DesktopSettings): void;
  /** 「取消」：父级回滚到打开时的设置快照并关闭弹窗。 */
  onCancel(): void;
}

export function AppearanceSettings({ settings, onSaved, onThemeApplied, onCancel }: AppearanceSettingsProps): ReactNode {
  const [opacityMode, setOpacityMode] = useState<ThemeMode>(() => {
    const { theme } = settings.appearance;
    if (theme === "light") return "light";
    if (theme === "dark") return "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const [themeStoreOpen, setThemeStoreOpen] = useState(false);
  const [appearanceSaveError, setAppearanceSaveError] = useState<string>();
  const [appearanceSaving, setAppearanceSaving] = useState(false);
  // 底部「已保存」原地提示：保存不再关闭弹窗，这里负责给一句确认。
  const { saved: appearanceSaved, markSaved: markAppearanceSaved, clearSaved: clearAppearanceSaved } = useSavedHint();

  const appearance = settings.appearance;
  const effectiveThemeMode: ThemeMode = appearance.theme === "light"
    ? "light"
    : appearance.theme === "dark"
      ? "dark"
      : (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const wallpaperOpacityOverride = appearance.wallpaperOpacity?.[opacityMode];
  const wallpaperOpacity = wallpaperOpacityOverride ?? themeWallpaperOpacity(appearance.customCss, opacityMode) ?? 0;
  const wallpaperOpacityPercent = Math.round(wallpaperOpacity * 100);
  const bubbleOpacityOverride = appearance.bubbleOpacity?.[opacityMode];
  const bubbleOpacity = bubbleOpacityOverride ?? DEFAULT_BUBBLE_OPACITY;
  const bubbleOpacityPercent = Math.round(bubbleOpacity * 100);
  const panelOpacityOverride = appearance.panelOpacity?.[opacityMode];
  const panelOpacity = panelOpacityOverride ?? DEFAULT_PANEL_OPACITY;
  const panelOpacityPercent = Math.round(panelOpacity * 100);

  const storeItems = useMemo(() => buildThemeStoreItems(appearance.customThemes), [appearance.customThemes]);
  const activeStoreMatch = useMemo(() => resolveActiveStoreTheme(appearance, effectiveThemeMode, storeItems), [appearance, effectiveThemeMode, storeItems]);
  const activeStorePalette = useMemo(
    () => extractThemePalette(
      appearance.customCss,
      effectiveThemeMode,
      activeStoreMatch?.item.assetScope ?? resolveActiveThemeAssetScope(appearance)
    ),
    [appearance, effectiveThemeMode, activeStoreMatch]
  );

  /** 即时生效的草稿写入（细节同旧实现：整包替换 appearance，取消由父级快照回滚）。 */
  function updateAppearance(patch: Partial<AppearanceSettingsValue>): void {
    useDesktopStore.setState({ settings: { ...settings, appearance: { ...settings.appearance, ...patch } } });
  }

  /** 更新运行时界面微调（密度/圆角/对话阅读形态）。同一次调用只更新显式传入的字段：
   *  传非空值=设为该档、传空串=清除该字段回跟随主题；未传（undefined）的字段保留现状，
   *  避免「设密度顺手清掉圆角、反之亦然」。全字段清空才置 tune=undefined。 */
  function updateTune(patch: { density?: InterfaceTuning["density"] | ""; radius?: InterfaceTuning["radius"] | ""; chatStyle?: InterfaceTuning["chatStyle"] | "" }): void {
    const current = { ...(settings.appearance.tune ?? {}) } as InterfaceTuning;
    if (patch.density !== undefined) {
      if (patch.density) current.density = patch.density;
      else delete current.density;
    }
    if (patch.radius !== undefined) {
      if (patch.radius) current.radius = patch.radius;
      else delete current.radius;
    }
    if (patch.chatStyle !== undefined) {
      if (patch.chatStyle) current.chatStyle = patch.chatStyle;
      else delete current.chatStyle;
    }
    updateAppearance({ tune: Object.keys(current).length > 0 ? current : undefined });
  }

  function updateWallpaperOpacity(value: number): void {
    const wallpaperOpacity = { ...settings.appearance.wallpaperOpacity, [opacityMode]: Math.min(1, Math.max(0, value)) };
    updateAppearance({ wallpaperOpacity });
  }

  function resetWallpaperOpacity(): void {
    const current = settings.appearance.wallpaperOpacity;
    if (typeof current?.[opacityMode] !== "number") return;
    const wallpaperOpacity = structuredClone(current);
    delete wallpaperOpacity[opacityMode];
    updateAppearance(Object.keys(wallpaperOpacity).length > 0 ? { wallpaperOpacity } : { wallpaperOpacity: undefined });
  }

  function updateBubbleOpacity(value: number): void {
    const bubbleOpacity = { ...settings.appearance.bubbleOpacity, [opacityMode]: Math.min(1, Math.max(0, value)) };
    updateAppearance({ bubbleOpacity });
  }

  function resetBubbleOpacity(): void {
    const current = settings.appearance.bubbleOpacity;
    if (typeof current?.[opacityMode] !== "number") return;
    const bubbleOpacity = structuredClone(current);
    delete bubbleOpacity[opacityMode];
    updateAppearance(Object.keys(bubbleOpacity).length > 0 ? { bubbleOpacity } : { bubbleOpacity: undefined });
  }

  function updatePanelOpacity(value: number): void {
    const panelOpacity = { ...settings.appearance.panelOpacity, [opacityMode]: Math.min(1, Math.max(0, value)) };
    updateAppearance({ panelOpacity });
  }

  function resetPanelOpacity(): void {
    const current = settings.appearance.panelOpacity;
    if (typeof current?.[opacityMode] !== "number") return;
    const panelOpacity = structuredClone(current);
    delete panelOpacity[opacityMode];
    updateAppearance(Object.keys(panelOpacity).length > 0 ? { panelOpacity } : { panelOpacity: undefined });
  }

  async function onSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (appearanceSaving) return;
    const nextSettings = structuredClone(settings);
    setAppearanceSaving(true);
    setAppearanceSaveError(undefined);
    try {
      // 等主进程真的落盘才关弹窗：原先 void send + 立即 onSaved，磁盘写失败时用户只看到
      // 「保存成功、重启就没了」（2026-12-05 修）。
      await window.piDesktop.send({ type: "appearance.save", appearance: nextSettings.appearance });
      onSaved(nextSettings);
      markAppearanceSaved();
    } catch (error) {
      clearAppearanceSaved();
      setAppearanceSaveError(error instanceof Error ? error.message : "保存外观设置失败");
    } finally {
      setAppearanceSaving(false);
    }
  }

  const activeThemeLabel = activeStoreMatch
    ? `${activeStoreMatch.item.name}${activeStoreMatch.modified ? "（已修改）" : ""}`
    : "未保存的自定义主题";
  const activeThemeBadge = activeStoreMatch
    ? (activeStoreMatch.item.source === "builtin" ? activeStoreMatch.item.tags[0] ?? "内置" : "自定义")
    : "草稿";

  return (
    <form className="appearance-page" data-pane="appearance-settings" onSubmit={onSubmit} onChange={clearAppearanceSaved}>
      <header className="appearance-page-head">
        <span className="appearance-page-title">
          <strong>外观与主题</strong>
          <small>选择明暗模式、从主题商店一键切换主题，或微调密度、圆角与透明度，右侧实时预览</small>
        </span>
      </header>
      <div className="appearance-page-body">
        <div className="appearance-columns">
          <div className="appearance-column">
            <section className="appearance-card" aria-label="默认主题">
              <div className="appearance-card-head"><strong>默认主题</strong><small>内置默认浅色与默认黑色双主题，可跟随系统自动切换；可在主题商店中叠加或切换其它主题</small></div>
              <div className="appearance-card-body">
                <div className="appearance-field">
                  <span>外观模式</span>
                  <SegmentedControl
                    ariaLabel="外观模式"
                    value={appearance.theme}
                    options={[
                      { value: "system", label: "跟随系统" },
                      { value: "light", label: "默认浅色" },
                      { value: "dark", label: "默认黑色" }
                    ]}
                    onChange={(next) => {
                      useDesktopStore.setState({ settings: { ...settings, appearance: { ...settings.appearance, theme: next, themePreset: "default" } } });
                      setOpacityMode(next === "light" ? "light" : next === "dark" ? "dark" : (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
                    }}
                  />
                </div>
                <div className="appearance-preset-field">
                  <span className="appearance-field-label">内置双主题</span>
                  <div className="builtin-theme-grid">
                    {BUILTIN_THEMES.map((item) => {
                      const active = effectiveThemeMode === item.mode;
                      return (
                        <button
                          type="button"
                          key={item.mode}
                          className={`builtin-theme-card${active ? " active" : ""}`}
                          aria-pressed={active}
                          onClick={() => {
                            useDesktopStore.setState({
                              settings: {
                                ...settings,
                                appearance: { ...settings.appearance, theme: item.mode, themePreset: "default" }
                              }
                            });
                            setOpacityMode(item.mode);
                          }}
                        >
                          <div className="builtin-theme-mini" style={{ backgroundColor: item.preview.shell, borderColor: item.preview.border }} aria-hidden="true">
                            <div className="builtin-theme-mini-side">
                              <i style={{ backgroundColor: item.preview.accent }} />
                              <i style={{ backgroundColor: item.preview.muted, opacity: 0.4 }} />
                              <i style={{ backgroundColor: item.preview.muted, opacity: 0.25 }} />
                            </div>
                            <div className="builtin-theme-mini-main" style={{ backgroundColor: item.preview.surface, borderColor: item.preview.border }}>
                              <span className="builtin-theme-mini-bubble" style={{ backgroundColor: item.preview.bubble }} />
                              <span className="builtin-theme-mini-line" style={{ backgroundColor: item.preview.text }} />
                              <span className="builtin-theme-mini-dot" style={{ backgroundColor: item.preview.accent }} />
                            </div>
                          </div>
                          <div className="builtin-theme-meta">
                            <div className="builtin-theme-title">
                              <strong>
                                {item.name}
                                {active && (
                                  <span className="builtin-theme-badge">
                                    {appearance.theme === "system" ? "跟随系统" : "当前"}
                                  </span>
                                )}
                              </strong>
                              <small>{item.description}</small>
                            </div>
                            <span className="theme-swatches">{item.swatches.map((color) => <i key={color} style={{ backgroundColor: color }} />)}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            <section className="appearance-card" aria-label="主题商店">
              <div className="appearance-card-head">
                <strong>主题商店</strong>
                <small>浏览内置主题与自定义主题，预览背景配色并一键应用</small>
              </div>
              <div className="appearance-card-body">
                <div className="theme-store-entry">
                  <div className="theme-store-entry-info">
                    <div className="theme-store-entry-title">
                      <strong>{activeThemeLabel}</strong>
                      <span className="builtin-theme-badge">{activeThemeBadge}</span>
                    </div>
                    <small>
                      已内置 {STORE_BUILTIN_THEMES.length} 套主题 · 我的主题 {appearance.customThemes.length} 套
                    </small>
                    <div className="theme-store-entry-bubbles" aria-label="当前主题气泡配色">
                      <span
                        className="theme-store-entry-bubble user"
                        style={{
                          backgroundColor: activeStorePalette.userBubble,
                          borderColor: activeStorePalette.userBubbleBorder,
                          color: activeStorePalette.textOnUserBubble
                        }}
                      >
                        用户气泡
                      </span>
                      <span
                        className="theme-store-entry-bubble ai"
                        style={{
                          backgroundColor: activeStorePalette.aiBubble,
                          borderColor: activeStorePalette.aiBubbleBorder,
                          color: activeStorePalette.text
                        }}
                      >
                        <i style={{ backgroundColor: activeStorePalette.accent }} aria-hidden="true" />
                        AI 气泡
                      </span>
                    </div>
                  </div>
                  <div className="theme-store-entry-actions">
                    <button
                      type="button"
                      className="primary-button compact-button"
                      data-control="appearance-open-theme-store"
                      onClick={() => setThemeStoreOpen(true)}
                    >
                      <Palette size={14} />打开主题商店
                    </button>
                    {appearance.customCss.trim().length > 0 && (
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        onClick={() => updateAppearance({ customCss: "", customCssThemeId: undefined })}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>

            <section className="appearance-card" aria-label="界面微调">
              <div className="appearance-card-head"><strong>界面微调</strong><small>不改主题，微调阅读形态、密度与圆角，切换后实时生效；默认跟随主题</small></div>
              <div className="appearance-card-body">
                <div className="appearance-field">
                  <span>对话阅读形态</span>
                  <SegmentedControl
                    ariaLabel="对话阅读形态"
                    control="appearance-chat-style"
                    value={settings.appearance.tune?.chatStyle ?? ""}
                    options={[
                      { value: "", label: "跟随主题" },
                      { value: "editorial", label: "无框文档流" },
                      { value: "bubble", label: "卡片气泡" }
                    ]}
                    onChange={(chatStyle) => updateTune({ chatStyle })}
                  />
                </div>
                <div className="appearance-field-row">
                  <div className="appearance-field">
                    <span>界面密度</span>
                    <SegmentedControl
                      ariaLabel="界面密度"
                      value={settings.appearance.tune?.density ?? ""}
                      options={[
                        { value: "", label: "默认" },
                        { value: "compact", label: "紧凑" },
                        { value: "comfortable", label: "舒适" },
                        { value: "relaxed", label: "宽松" }
                      ]}
                      onChange={(density) => updateTune({ density })}
                    />
                  </div>
                  <div className="appearance-field">
                    <span>圆角</span>
                    <SegmentedControl
                      ariaLabel="圆角"
                      value={settings.appearance.tune?.radius ?? ""}
                      options={[
                        { value: "", label: "默认" },
                        { value: "square", label: "方角" },
                        { value: "small", label: "小圆" },
                        { value: "medium", label: "中圆" },
                        { value: "round", label: "圆润" }
                      ]}
                      onChange={(radius) => updateTune({ radius })}
                    />
                  </div>
                </div>
                <label className="appearance-field"><span>模糊特效</span><select data-control="appearance-blur" value={settings.appearance.blur ?? "auto"} onChange={(event) => updateAppearance({ blur: event.target.value as AppearanceBlurMode })}><option value="auto">自动（无 GPU 加速时关闭）</option><option value="on">始终开启</option><option value="off">始终关闭</option></select></label>
                <p className="appearance-hint">模糊特效即面板背后的毛玻璃（backdrop-filter）。虚拟机、远程桌面等没有硬件加速的环境下它会让滚动明显掉帧（实测设置页 60fps → 12fps），「自动」会在检测到软件渲染时关闭。</p>
                <label className="checkbox-setting appearance-motion-switch"><input type="checkbox" checked={settings.appearance.motion !== false} onChange={(event) => setAppearanceMotion(event.target.checked)} />界面动效（关闭后过渡与弹出动画全部停用；系统「减弱动态效果」开启时也会自动停用）</label>
              </div>
            </section>

            <section className="appearance-card" aria-label="透明度">
              <div className="appearance-card-head">
                <strong>透明度</strong>
                <small>背景透明度覆盖主题声明的壁纸不透明度；气泡默认 80%、面板默认 100%，建议不低于 60% 保证文字可读</small>
                <span className="appearance-card-actions">
                  <div className="theme-color-mode-switch" role="tablist" aria-label="透明度模式">
                    <button type="button" className={opacityMode === "light" ? "active" : ""} role="tab" aria-selected={opacityMode === "light"} onClick={() => setOpacityMode("light")}>浅色</button>
                    <button type="button" className={opacityMode === "dark" ? "active" : ""} role="tab" aria-selected={opacityMode === "dark"} onClick={() => setOpacityMode("dark")}>深色</button>
                  </div>
                </span>
              </div>
              <div className="appearance-card-body appearance-opacity-body">
                <div className="theme-opacity-row"><label htmlFor="theme-wallpaper-opacity">背景透明度</label><input id="theme-wallpaper-opacity" type="range" min="0" max="100" step="1" value={wallpaperOpacityPercent} aria-valuetext={`${wallpaperOpacityPercent}%`} onChange={(event) => updateWallpaperOpacity(Number(event.target.value) / 100)} /><output>{wallpaperOpacityPercent}%</output><button className="icon-button theme-color-reset" type="button" disabled={wallpaperOpacityOverride === undefined} title="恢复主题默认透明度" aria-label="恢复主题默认透明度" onClick={resetWallpaperOpacity}><RotateCcw size={14} /></button></div>
                <div className="theme-opacity-row"><label htmlFor="theme-bubble-opacity">气泡透明度</label><input id="theme-bubble-opacity" type="range" min="40" max="100" step="1" value={bubbleOpacityPercent} aria-valuetext={`${bubbleOpacityPercent}%`} onChange={(event) => updateBubbleOpacity(Number(event.target.value) / 100)} /><output>{bubbleOpacityPercent}%</output><button className="icon-button theme-color-reset" type="button" disabled={bubbleOpacityOverride === undefined} title="恢复默认气泡透明度（80%）" aria-label="恢复默认气泡透明度" onClick={resetBubbleOpacity}><RotateCcw size={14} /></button></div>
                <div className="theme-opacity-row"><label htmlFor="theme-panel-opacity">面板透明度</label><input id="theme-panel-opacity" type="range" min="40" max="100" step="1" value={panelOpacityPercent} aria-valuetext={`${panelOpacityPercent}%`} onChange={(event) => updatePanelOpacity(Number(event.target.value) / 100)} /><output>{panelOpacityPercent}%</output><button className="icon-button theme-color-reset" type="button" disabled={panelOpacityOverride === undefined} title="恢复默认面板透明度（100%）" aria-label="恢复默认面板透明度" onClick={resetPanelOpacity}><RotateCcw size={14} /></button></div>
                <p className="appearance-hint">颜色完全由主题 CSS 决定，主题未设置壁纸时背景透明度不生效。</p>
                {appearanceSaveError && <p className="form-error appearance-import-error" role="alert">{appearanceSaveError}</p>}
              </div>
            </section>
          </div>

          <aside className="appearance-preview"><ThemePreview appearance={settings.appearance} /></aside>
        </div>
      </div>

      <footer className="appearance-page-footer">
        {appearanceSaved && <span className="settings-saved-hint" data-role="saved-hint"><Check size={13} aria-hidden="true" />已保存</span>}
        <button type="button" className="secondary-button" onClick={onCancel}>取消</button>
        <button className="primary-button" type="submit" data-control="appearance-save" disabled={appearanceSaving}>{appearanceSaving ? "保存中…" : "保存外观设置"}</button>
      </footer>

      <ThemeStoreDialog
        open={themeStoreOpen}
        settings={settings}
        effectiveMode={effectiveThemeMode}
        onApplied={(nextSettings) => onThemeApplied?.(nextSettings)}
        onClose={() => setThemeStoreOpen(false)}
      />
    </form>
  );
}

/** 界面动效开关（语义与旧实现一致：只在 appearance 上写 motion）。 */
function setAppearanceMotion(enabled: boolean): void {
  const live = useDesktopStore.getState().settings;
  useDesktopStore.setState({ settings: { ...live, appearance: { ...live.appearance, motion: enabled } } });
}

interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

function SegmentedControl<T extends string>({
  ariaLabel,
  control,
  value,
  options,
  onChange
}: {
  ariaLabel: string;
  control?: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange(value: T): void;
}): ReactNode {
  return (
    <div className="ui-segmented" role="radiogroup" aria-label={ariaLabel} {...(control ? { "data-control": control } : {})}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value || "__default__"}
            type="button"
            role="radio"
            aria-checked={active}
            className={`ui-segmented-btn${active ? " active" : ""}`}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

const DEFAULT_BUBBLE_OPACITY = 0.8;
// Panel translucency keeps the theme's own --panel-bg by default (100%).
const DEFAULT_PANEL_OPACITY = 1;

/**
 * 预览正文（模块级常量）：内容恒定，RichContent 的 memo 才能命中——原先它每次渲染都新建
 * 字符串，连同每次渲染新建的 onOpenArtifact 回调一起让 memo 失效，拖一下透明度滑块
 * 两栏预览就全量重渲染（2026-12-05 修）。
 */
const PREVIEW_CONTENT = `**实时主题预览**

Markdown、表格、代码、公式和图表会共用当前主题变量。

| 输出 | 状态 |
| --- | --- |
| 代码高亮 | 跟随主题 |
| HTML 片段 | 已清洗 |

\`\`\`ts
const theme = "live";
\`\`\`

$$E = mc^2$$

\`\`\`mermaid
flowchart LR
  Theme[主题] --> Preview[实时预览]
  Preview --> Output[消息输出]
\`\`\`

<assistant_html><div><strong>HTML 片段</strong><p>安全清洗后仍保留布局和交互样式。</p></div></assistant_html>`;

/** 预览里点开 Artifact 没有意义；稳定引用（同样是为了让 memo 生效）。 */
function previewOpenArtifact(): void {
  /* 预览不打开 Artifact */
}

/**
 * 主题预览（深浅两栏共用同一份富内容）。
 */
function ThemePreview({ appearance }: { appearance: AppearanceSettingsValue }): ReactNode {
  const previewCss = useMemo(() => {
    const chatStyle = appearance.tune?.chatStyle ?? (resolveEffectiveChatStyle(appearance) === "editorial" ? "editorial" : undefined);
    return `${themePreviewCss(appearance.themePreset)}
${scopeCustomThemeCssForPreview(resolveThemeAssetUrls(appearance.customCss, resolveActiveThemeAssetScope(appearance)))}
${wallpaperOpacityCss(appearance.wallpaperOpacity, ".theme-preview-scope[data-theme-custom]")}
${bubbleOpacityCss(appearance.bubbleOpacity, ".theme-preview-scope[data-theme-custom]")}
${panelOpacityCss(appearance.panelOpacity, ".theme-preview-scope[data-theme-custom]")}
${chatStyleOverrideCss(chatStyle, ".theme-preview-scope[data-theme-custom]")}`;
  }, [appearance.themePreset, appearance.customCss, appearance.customThemes, appearance.customCssThemeId, appearance.wallpaperOpacity, appearance.bubbleOpacity, appearance.panelOpacity, appearance.tune?.chatStyle]);
  const layers = useMemo(() => collectThemeLayers(appearance.customCss), [appearance.customCss]);
  const videoRevision = useMemo(
    () => `${resolveActiveThemeAssetScope(appearance)}\0${appearance.themePreset}\0${appearance.customCss}`,
    [appearance.customCss, appearance.customThemes, appearance.customCssThemeId, appearance.themePreset]
  );
  const hasWallpaper = customCssHasWallpaper(appearance.customCss);
  const chatStyle = resolveEffectiveChatStyle(appearance);
  const panes = [
    { id: "dark", label: "深色", effective: "dark" },
    { id: "light", label: "浅色", effective: "light" }
  ] as const;
  return (
    <div className="theme-preview" aria-label="主题预览">
      <style>{previewCss}</style>
      <div className="theme-preview-header"><span className="theme-preview-dot" /><strong>CA</strong><small>深浅模式实时预览</small></div>
      <div className="theme-preview-modes">
        {panes.map((pane) => (
          <section className="theme-preview-pane theme-preview-scope" data-theme={pane.effective} data-theme-effective={pane.effective} data-theme-preset={appearance.themePreset} data-theme-custom="true" data-theme-wallpaper={hasWallpaper ? "true" : undefined} data-ui-chat-style={chatStyle} key={pane.id}>
            {layers.map(({ kind, name }) => kind === "video" ? (
              <ThemeVideoLayer key={`${kind}:${name}`} name={name} revision={videoRevision} className="theme-preview-layer theme-preview-video" pauseWhenOffscreen />
            ) : (
              <div key={`${kind}:${name}`} className="theme-preview-layer" data-theme-layer={name} data-layer-kind={kind} style={{ background: `var(--pi-${kind}-${name}, none)` }} />
            ))}
            <header className="theme-preview-pane-header"><strong>{pane.label}模式</strong><small>富内容输出</small></header>
            <div className="theme-preview-shell">
              <aside className="theme-preview-sidebar" aria-hidden="true"><i /><i /><i /></aside>
              <div className="theme-preview-main">
                <div className="theme-preview-body">
                  <div className="theme-preview-user-bubble">用户消息：主题色也会实时更新</div>
                  <article className="message message-assistant" data-role="assistant">
                    <AgentAvatar name="CA" className="message-avatar pi-avatar" part="avatar" />
                    <div className="message-body message-bubble" data-part="bubble">
                      <div className="assistant-share-content"><RichContent streaming={false} artifactPrefix={`theme-preview-${pane.id}`} onOpenArtifact={previewOpenArtifact}>{PREVIEW_CONTENT}</RichContent></div>
                    </div>
                  </article>
                </div>
                <div className="theme-preview-composer" aria-hidden="true"><span /><i /></div>
              </div>
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
