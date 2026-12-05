import { Download, RotateCcw, Save, Trash2 } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import type {
  AppearanceBlurMode,
  AppearanceSettings as AppearanceSettingsValue,
  CustomThemeDefinition,
  DesktopSettings,
  InterfaceTuning,
  ThemeMode
} from "../../shared/protocol";
import { RichContent } from "./components/RichContent";
import { AgentAvatar } from "./components/AgentAvatar";
import { activeThemeScope, resolveThemeAssetUrls } from "../../shared/theme-assets";
import type { ThemeImportOutcome } from "../../shared/theme-assets";
import { BUILTIN_THEMES, bubbleOpacityCss, chatStyleOverrideCss, collectThemeLayers, panelOpacityCss, scopeCustomThemeCssForPreview, themePreviewCss, themeWallpaperOpacity, wallpaperOpacityCss } from "./lib/theme-presets";
import { customCssHasWallpaper, resolveEffectiveChatStyle } from "./lib/theme-runtime";
import { useDesktopStore } from "./store";

/**
 * 外观页（设置页「外观」tab，2026-09-23 从 App.tsx 抽出并重排）。
 *
 * 原实现塞在 App.tsx 里：`<form className="appearance-settings">` 内一段
 * `appearance-grid`（左内容 / 右预览）+ 页尾的自定义 CSS 与主题库，全部字段共用
 * `.settings-dialog label` 的 `margin: 15px 18px` 与一串自带 18px 外边距的旧类
 * （.theme-color-settings / .custom-css-heading / .custom-theme-library…），保存钮
 * 在滚动内容尾部；预览列宽是 `minmax(230px, 34%)`，在 920px 弹窗里实际只有
 * 约 230px 宽（深浅两栏各 115px）。
 *
 * 本轮按分区卡片体系重排：
 * ① 左列四张卡片：主题与预设 / 界面微调 / 透明度 / 自定义 CSS（含主题库）；
 * ② 右列预览改为 sticky 常驻并加宽——弹窗在本页也走 settings-wide（1080px），
 *    预览列 `minmax(340px, 46%)`，预览体高度 390→460（用户要求「预览稍微大一点」）；
 * ③ 「取消 / 保存外观设置」固定在弹窗底部，滚动收进 `.appearance-page-body`；
 * ④ 新增主题钩子 `data-pane="appearance-settings"` 与 data-control
 *    "appearance-import-css" / "appearance-import-theme" / "appearance-clear-css"
 *    / "appearance-save-theme" / "appearance-save"。
 *
 * 数据流与旧实现一致：即时生效的字段仍直接写 store（取消对话框由父级
 * initialSettingsRef 回滚），提交仍是 `appearance.save` 整包发 settings.appearance。
 * 壁纸判定（customCssHasWallpaper）抽到 lib/theme-runtime.ts，App 外壳与本页同源引用。
 *
 * 2026-09-26 主题资产落磁盘：导入不再由渲染端读目录/读文件——`themeImport(kind)`
 * 让主进程弹对话框、读盘、把 CSS 引用的资产写进 `<agentDir>/pidesktop-themes/current/`，
 * 本页只拿 CSS 文本与统计（资产落盘数/未命中的引用）；`themePromote(id)` 在「保存当前
 * 主题」时把草稿槽归到该主题 id 下。资产全程不过渲染端、不过 IPC。
 *
 * 刻意移除：本页原先重复的「展示思考过程」开关（通用页「界面」卡已声明归属）。
 */

interface AppearanceSettingsProps {
  settings: DesktopSettings;
  /** 「保存外观设置」提交后回调：父级刷新回滚基线并关闭弹窗。 */
  onSaved(nextSettings: DesktopSettings): void;
  /** 「取消」：父级回滚到打开时的设置快照并关闭弹窗。 */
  onCancel(): void;
}

export function AppearanceSettings({ settings, onSaved, onCancel }: AppearanceSettingsProps): ReactNode {
  const [opacityMode, setOpacityMode] = useState<ThemeMode>(() => {
    const { theme } = settings.appearance;
    if (theme === "light") return "light";
    if (theme === "dark") return "dark";
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const [themeImportError, setThemeImportError] = useState<string>();
  const [themeImportNote, setThemeImportNote] = useState<string>();
  const [themeImporting, setThemeImporting] = useState(false);
  const [appearanceSaveError, setAppearanceSaveError] = useState<string>();
  const [appearanceSaving, setAppearanceSaving] = useState(false);
  const initialCustomTheme = settings.appearance.customThemes.find((theme) => theme.css === settings.appearance.customCss);
  const [customThemeName, setCustomThemeName] = useState(initialCustomTheme?.name ?? "");
  const [editingCustomThemeId, setEditingCustomThemeId] = useState<string | undefined>(
    initialCustomTheme?.id ?? settings.appearance.customCssThemeId
  );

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

  /**
   * 导入主题（目录 / 单个 CSS）：**全部文件工作在主进程**——它弹选择对话框、读盘、
   * 按 CSS 里的安全相对引用把资产写进草稿槽 `<agentDir>/pidesktop-themes/current/`，
   * 渲染端只拿到 CSS 文本与统计（导入不再由渲染端读盘：资产全程不过渲染端、不过 IPC）。
   */
  async function importTheme(kind: "dir" | "css"): Promise<void> {
    setThemeImportError(undefined);
    setThemeImportNote(undefined);
    setThemeImporting(true);
    try {
      const result = await window.piDesktop.themeImport(kind);
      if (!result.ok) {
        if (!result.canceled) setThemeImportError(result.message ?? "主题导入失败");
        return;
      }
      setCustomThemeName(result.name ?? "");
      setEditingCustomThemeId(undefined);
      // 新导入的是独立草稿（资产在草稿槽 current/），与库里任何主题无关。
      updateAppearance({ customCss: result.css ?? "", customCssThemeId: undefined });
      setThemeImportNote(importSummary(result));
    } catch (error) {
      setThemeImportError(error instanceof Error ? error.message : "主题导入失败");
    } finally {
      setThemeImporting(false);
    }
  }

  function saveCustomTheme(): void {
    const css = settings.appearance.customCss;
    if (!css.trim()) return;
    const currentThemes = settings.appearance.customThemes;
    const existingIndex = editingCustomThemeId ? currentThemes.findIndex((theme) => theme.id === editingCustomThemeId) : -1;
    const existing = existingIndex >= 0 ? currentThemes[existingIndex] : undefined;
    const nextTheme: CustomThemeDefinition = {
      id: existing?.id ?? createCustomThemeId(),
      name: customThemeName.trim() || existing?.name || `自定义主题 ${currentThemes.length + 1}`,
      css
    };
    const nextThemes = existingIndex >= 0
      ? currentThemes.map((theme, index) => index === existingIndex ? nextTheme : theme)
      : [...currentThemes, nextTheme];
    setEditingCustomThemeId(nextTheme.id);
    setCustomThemeName(nextTheme.name);
    updateAppearance({ customThemes: nextThemes, customCssThemeId: nextTheme.id });
    setThemeImportNote(undefined);
    // 活动资产从草稿槽 current/ 归到 <id>/ **立刻做**：作用域已随 customCssThemeId 变成
    // 主题 id，等到「保存外观设置」才归位的话，这中间壁纸会 404。
    void window.piDesktop.themePromote(nextTheme.id).catch(() => undefined);
  }

  function applyCustomTheme(theme: CustomThemeDefinition): void {
    setEditingCustomThemeId(theme.id);
    setCustomThemeName(theme.name);
    setThemeImportNote(undefined);
    updateAppearance({ customCss: theme.css, customCssThemeId: theme.id });
  }

  function deleteCustomTheme(theme: CustomThemeDefinition): void {
    const nextThemes = settings.appearance.customThemes.filter((item) => item.id !== theme.id);
    // 只有「当前生效的 CSS 就是这条主题」才连带清空编辑器（那是用户正在看的东西）。
    // 「正在编辑它但 CSS 已改过」不能清：用户在文本域里写了半天，删的是库条目，不是草稿
    // （2026-12-05 修：原先 isActive 把 editingCustomThemeId 也算上，一删就把编辑器清空）。
    const isLive = settings.appearance.customCss === theme.css;
    setEditingCustomThemeId(isLive ? undefined : editingCustomThemeId);
    if (isLive) {
      setCustomThemeName("");
      updateAppearance({ customCss: "", customCssThemeId: undefined, customThemes: nextThemes });
      return;
    }
    // 资产作用域跟着编辑来源走：来源被删了就落回「按 CSS 文本等值判定」。
    const originDropped = settings.appearance.customCssThemeId === theme.id;
    updateAppearance({ customThemes: nextThemes, ...(originDropped ? { customCssThemeId: undefined } : {}) });
  }

  function exportCustomCss(): void {
    const css = settings.appearance.customCss;
    if (!css.trim()) return;
    const fileName = `${(customThemeName.trim() || "chatanytime-theme").replace(/[<>:"/\\|?*\x00-\x1F]/gu, "-").slice(0, 80)}.css`;
    const url = URL.createObjectURL(new Blob([css], { type: "text/css;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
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
    } catch (error) {
      setAppearanceSaveError(error instanceof Error ? error.message : "保存外观设置失败");
    } finally {
      setAppearanceSaving(false);
    }
  }

  return (
    <form className="appearance-page" data-pane="appearance-settings" onSubmit={onSubmit}>
      <header className="appearance-page-head">
        <span className="appearance-page-title">
          <strong>外观与主题</strong>
          <small>选择明暗模式、微调密度与圆角、调整透明度或加载自定义 CSS，右侧实时预览</small>
        </span>
      </header>
      <div className="appearance-page-body">
        <div className="appearance-columns">
          <div className="appearance-column">
            <section className="appearance-card" aria-label="默认主题">
              <div className="appearance-card-head"><strong>默认主题</strong><small>内置默认浅色与默认黑色双主题，可跟随系统自动切换；自定义 CSS 可叠加或覆盖</small></div>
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
              </div>
            </section>

            <section className="appearance-card" aria-label="自定义 CSS">
              <div className="appearance-card-head">
                <strong>自定义 CSS</strong>
                <small>原样应用（只做旧变量别名映射与模式选择器重定作用域）</small>
                <span className="appearance-card-actions">
                  <button className="secondary-button compact-button" type="button" data-control="appearance-import-css" disabled={themeImporting} onClick={() => void importTheme("css")}>导入 CSS</button>
                  <button className="secondary-button compact-button" type="button" data-control="appearance-import-theme" disabled={themeImporting} onClick={() => void importTheme("dir")}>导入主题目录</button>
                  <button className="secondary-button compact-button" type="button" data-control="appearance-clear-css" onClick={() => { setEditingCustomThemeId(undefined); setCustomThemeName(""); setThemeImportError(undefined); setThemeImportNote(undefined); updateAppearance({ customCss: "", customCssThemeId: undefined }); }}>清空</button>
                </span>
              </div>
              <div className="appearance-card-body">
                <label className="custom-css-field"><textarea value={settings.appearance.customCss} spellCheck={false} rows={10} placeholder={":root[data-theme-effective=\"dark\"] {\n  --accent: #8b5cf6;\n}"} aria-label="自定义 CSS" onChange={(event) => updateAppearance({ customCss: event.target.value })} /></label>
                {themeImportError && <p className="form-error appearance-import-error">{themeImportError}</p>}
                {themeImportNote && <p className="appearance-hint appearance-import-note">{themeImportNote}</p>}
                {appearanceSaveError && <p className="form-error appearance-import-error" role="alert">{appearanceSaveError}</p>}
                <CustomThemeLibrary customCss={settings.appearance.customCss} customThemes={settings.appearance.customThemes} customThemeName={customThemeName} editingCustomThemeId={editingCustomThemeId} onNameChange={setCustomThemeName} onSave={saveCustomTheme} onExport={exportCustomCss} onApply={applyCustomTheme} onDelete={deleteCustomTheme} />
              </div>
            </section>
          </div>

          <aside className="appearance-preview"><ThemePreview appearance={settings.appearance} /></aside>
        </div>
      </div>

      <footer className="appearance-page-footer">
        <button type="button" className="secondary-button" onClick={onCancel}>取消</button>
        <button className="primary-button" type="submit" data-control="appearance-save" disabled={appearanceSaving}>{appearanceSaving ? "保存中…" : "保存外观设置"}</button>
      </footer>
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
 * 主题预览（从 App.tsx 平移，仅本页使用）：深浅两栏共用同一份富内容。
 *
 * 2026-12-05 改造：原先每栏只有「1 个用户气泡 + 裸 Markdown」，于是四项外观能力在预览里
 * **完全看不出来**——对话阅读形态（规则挂在 assistant 气泡上）、气泡透明度（同上）、面板
 * 透明度（挂在侧栏 / 输入框上）、主题装饰层（`--pi-layer-*` / `--pi-overlay-*`）。现在每栏
 * 是一套迷你外壳：迷你侧栏 + assistant 气泡（真实 `.message-assistant` / `data-role` /
 * `data-part` 结构）+ 输入框骨架 + 装饰层，并把**生效**的阅读形态写进 `data-ui-chat-style`
 * （与 App 写 `<html>` 的口径同源），让「右侧实时预览」名副其实。
 */
function ThemePreview({ appearance }: { appearance: AppearanceSettingsValue }): ReactNode {
  const previewCss = useMemo(() => {
    // 阅读形态覆盖：显式选择原样注入（与 App 同一口径）；「跟随主题」时真实界面走
    // `html[data-ui-chat-style="editorial"]` 的全局规则，而预览栏不是 <html>，那组规则够不着，
    // 所以这里按**生效**形态补一条 editorial 覆盖，否则「跟随主题 + 内置主题」在预览里仍显示卡片。
    const chatStyle = appearance.tune?.chatStyle ?? (resolveEffectiveChatStyle(appearance) === "editorial" ? "editorial" : undefined);
    return `${themePreviewCss(appearance.themePreset)}
${scopeCustomThemeCssForPreview(resolveThemeAssetUrls(appearance.customCss, activeThemeScope(appearance)))}
${wallpaperOpacityCss(appearance.wallpaperOpacity, ".theme-preview-scope[data-theme-custom]")}
${bubbleOpacityCss(appearance.bubbleOpacity, ".theme-preview-scope[data-theme-custom]")}
${panelOpacityCss(appearance.panelOpacity, ".theme-preview-scope[data-theme-custom]")}
${chatStyleOverrideCss(chatStyle, ".theme-preview-scope[data-theme-custom]")}`;
  }, [appearance.themePreset, appearance.customCss, appearance.customThemes, appearance.customCssThemeId, appearance.wallpaperOpacity, appearance.bubbleOpacity, appearance.panelOpacity, appearance.tune?.chatStyle]);
  const layers = useMemo(() => collectThemeLayers(appearance.customCss), [appearance.customCss]);
  const hasWallpaper = customCssHasWallpaper(appearance.customCss);
  const chatStyle = resolveEffectiveChatStyle(appearance);
  const panes = [
    { id: "dark", label: "深色", effective: "dark" },
    { id: "light", label: "浅色", effective: "light" }
  ] as const;
  return (
    <div className="theme-preview" aria-label="主题预览">
      <style>{previewCss}</style>
      <div className="theme-preview-header"><span className="theme-preview-dot" /><strong>Pi Desktop</strong><small>深浅模式实时预览</small></div>
      <div className="theme-preview-modes">
        {panes.map((pane) => (
          <section className="theme-preview-pane theme-preview-scope" data-theme={pane.effective} data-theme-effective={pane.effective} data-theme-preset={appearance.themePreset} data-theme-custom="true" data-theme-wallpaper={hasWallpaper ? "true" : undefined} data-ui-chat-style={chatStyle} key={pane.id}>
            {layers.map(({ kind, name }) => (
              <div key={`${kind}:${name}`} className="theme-preview-layer" data-theme-layer={name} data-layer-kind={kind} style={{ background: `var(--pi-${kind}-${name}, none)` }} />
            ))}
            <header className="theme-preview-pane-header"><strong>{pane.label}模式</strong><small>富内容输出</small></header>
            <div className="theme-preview-shell">
              <aside className="theme-preview-sidebar" aria-hidden="true"><i /><i /><i /></aside>
              <div className="theme-preview-main">
                <div className="theme-preview-body">
                  <div className="theme-preview-user-bubble">用户消息：主题色也会实时更新</div>
                  <article className="message message-assistant" data-role="assistant">
                    <AgentAvatar name="Pi" className="message-avatar pi-avatar" part="avatar" />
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

interface CustomThemeLibraryProps {
  customCss: string;
  customThemes: CustomThemeDefinition[];
  customThemeName: string;
  editingCustomThemeId?: string;
  onNameChange(name: string): void;
  onSave(): void;
  onExport(): void;
  onApply(theme: CustomThemeDefinition): void;
  onDelete(theme: CustomThemeDefinition): void;
}

/** 自定义主题库（从 App.tsx 平移，仅本页使用）。 */
function CustomThemeLibrary({ customCss, customThemes, customThemeName, editingCustomThemeId, onNameChange, onSave, onExport, onApply, onDelete }: CustomThemeLibraryProps): ReactNode {
  return (
    <div className="custom-theme-library">
      <div className="custom-theme-library-heading">
        <label className="custom-theme-name-field">当前 CSS 主题名称<input value={customThemeName} placeholder="例如：午夜玻璃" onChange={(event) => onNameChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (customCss.trim()) onSave(); } }} /></label>
        <div className="custom-theme-library-actions"><button className="secondary-button compact-button" type="button" data-control="appearance-save-theme" disabled={!customCss.trim()} onClick={onSave}><Save size={13} />保存当前主题</button><button className="secondary-button compact-button" type="button" title="只导出 CSS 文本；图片/字体资产不包含（主题资产已落盘到 agentDir，可自行复制该目录）" disabled={!customCss.trim()} onClick={onExport}><Download size={13} />导出 CSS</button></div>
      </div>
      {customThemes.length > 0 ? (
        <div className="custom-theme-list">
          {customThemes.map((theme) => (
            <div className={`custom-theme-item${editingCustomThemeId === theme.id ? " active" : ""}`} key={theme.id}>
              <button className="custom-theme-select" type="button" onClick={() => onApply(theme)}>
                <span className="custom-theme-swatch" aria-hidden="true" />
                <span><strong>{theme.name}</strong><small>{theme.css.trim().split("\n")[0]?.slice(0, 56) || "空 CSS"}</small></span>
              </button>
              <button className="icon-button custom-theme-delete" type="button" title={`删除主题 ${theme.name}`} aria-label={`删除主题 ${theme.name}`} onClick={() => onDelete(theme)}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      ) : <p className="custom-theme-empty">保存后的 CSS 主题会出现在这里，可随时点击切换并实时预览。</p>}
    </div>
  );
}

function createCustomThemeId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return `custom-${globalThis.crypto.randomUUID()}`;
  return `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 导入结果的一句话摘要（资产落盘统计 + 未命中的引用 + 下一步提示）。 */
function importSummary(result: ThemeImportOutcome): string {
  const parts: string[] = [];
  parts.push(result.assetCount ? `已落盘 ${result.assetCount} 个资产（${formatBytes(result.bytes ?? 0)}）` : "主题未引用资产文件");
  if (result.missing?.length) parts.push(`有 ${result.missing.length} 个引用没找到：${result.missing.slice(0, 3).join("、")}`);
  if (result.skipped?.length) parts.push(`已跳过不支持的格式：${result.skipped.slice(0, 3).join("、")}`);
  parts.push("点「保存当前主题」收进主题库");
  return parts.join("；");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
