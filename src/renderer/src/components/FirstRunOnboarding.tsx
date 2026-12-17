import { ArrowRight, Check, FolderOpen, KeyRound, Monitor, Moon, Palette, RotateCcw, Sun, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AppearanceSettings, DesktopSettings, ThemeMode } from "../../../shared/protocol";
import { useOverlayLayer } from "../lib/overlay-layers";
import {
  extractThemePalette,
  resolveActiveStoreTheme,
  STORE_BUILTIN_THEMES,
  type StoreBuiltinTheme
} from "../lib/theme-store";
import { useDesktopStore } from "../store";
import { BrandMark } from "./BrandMark";

export const ONBOARDING_COMPLETED_STORAGE_KEY = "pidesktop.onboarding-completed";

export function readOnboardingCompleted(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_COMPLETED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(): void {
  try {
    window.localStorage.setItem(ONBOARDING_COMPLETED_STORAGE_KEY, "1");
  } catch {
    /* 忽略受限环境下的本地存储失败 */
  }
}

export function shouldShowFirstRunOnboarding(input: {
  firstRun: boolean;
  settings: DesktopSettings;
  completed: boolean;
}): boolean {
  if (input.completed) return false;
  if (!input.firstRun) return false;
  if (input.settings.providers.some((provider) => provider.keyConfigured)) return false;
  if (input.settings.defaultWorkspace?.trim()) return false;
  return true;
}

function resolveEffectiveMode(mode: AppearanceSettings["theme"]): ThemeMode {
  if (mode === "light" || mode === "dark") return mode;
  try {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export interface FirstRunOnboardingProps {
  appVersion: string;
  settings: DesktopSettings;
  onComplete: (options: {
    appearance: AppearanceSettings;
    defaultWorkspace: string | undefined;
    openModelsSettings: boolean;
  }) => Promise<void> | void;
  onSkip: () => void;
}

const MODE_OPTIONS: readonly { value: AppearanceSettings["theme"]; label: string; icon: typeof Monitor }[] = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon }
];

export function FirstRunOnboarding({
  appVersion,
  settings,
  onComplete,
  onSkip
}: FirstRunOnboardingProps) {
  useOverlayLayer(true);

  const initialAppearanceRef = useRef<AppearanceSettings>(structuredClone(settings.appearance));
  const [workspaceDraft, setWorkspaceDraft] = useState<string | undefined>(settings.defaultWorkspace?.trim() || undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const appearance = settings.appearance;
  const effectiveMode = resolveEffectiveMode(appearance.theme);
  const activeStoreTheme = useMemo(
    () => resolveActiveStoreTheme(appearance, effectiveMode),
    [appearance, effectiveMode]
  );

  const palettes = useMemo(() => {
    const map = new Map<string, ReturnType<typeof extractThemePalette>>();
    for (const theme of STORE_BUILTIN_THEMES) {
      const mode = theme.fixedMode ?? effectiveMode;
      map.set(theme.id, extractThemePalette(theme.css, mode, theme.assetScope));
    }
    return map;
  }, [effectiveMode]);

  function updateAppearancePreview(patch: Partial<AppearanceSettings>): void {
    const live = useDesktopStore.getState().settings;
    useDesktopStore.setState({
      settings: {
        ...live,
        appearance: { ...live.appearance, ...patch }
      }
    });
  }

  function selectMode(mode: AppearanceSettings["theme"]): void {
    setError(undefined);
    updateAppearancePreview({ theme: mode, themePreset: "default" });
  }

  function selectBuiltinTheme(theme: StoreBuiltinTheme): void {
    setError(undefined);
    updateAppearancePreview({
      ...(theme.fixedMode ? { theme: theme.fixedMode, themePreset: "default" } : { themePreset: "default" }),
      customCss: theme.css,
      customCssThemeId: undefined
    });
  }

  async function pickWorkspace(): Promise<void> {
    setError(undefined);
    const chosen = await window.piDesktop.chooseWorkspace();
    if (chosen) setWorkspaceDraft(chosen);
  }

  function handleSkip(): void {
    if (saving) return;
    const live = useDesktopStore.getState().settings;
    useDesktopStore.setState({
      settings: {
        ...live,
        appearance: structuredClone(initialAppearanceRef.current)
      }
    });
    markOnboardingCompleted();
    onSkip();
  }

  async function finish(openModelsSettings: boolean): Promise<void> {
    if (saving) return;
    setSaving(true);
    setError(undefined);
    try {
      const latestAppearance = structuredClone(useDesktopStore.getState().settings.appearance);
      await onComplete({
        appearance: latestAppearance,
        defaultWorkspace: workspaceDraft?.trim() || undefined,
        openModelsSettings
      });
      markOnboardingCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存初始设置失败，请重试");
      setSaving(false);
    }
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape" || saving) return;
      event.preventDefault();
      event.stopPropagation();
      handleSkip();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [saving]);

  return (
    <div className="modal-backdrop onboarding-backdrop" role="presentation">
      <div
        className="onboarding-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="onboarding-header">
          <div className="onboarding-brand">
            <BrandMark size={42} />
            <div className="onboarding-brand-copy">
              <div className="onboarding-title-row">
                <h2 id="onboarding-title">欢迎使用 ChatAnyTime</h2>
                {appVersion && <span className="onboarding-version">v{appVersion}</span>}
              </div>
              <p>已完成安装，先挑一套顺眼的主题和默认工作区目录，马上进入工作台。</p>
            </div>
          </div>
          <button
            type="button"
            className="onboarding-skip"
            disabled={saving}
            onClick={handleSkip}
            aria-label="跳过首次引导"
          >
            <span>稍后设置</span>
            <X size={14} />
          </button>
        </header>

        <div className="onboarding-body">
          <section className="onboarding-section" aria-label="界面主题">
            <div className="onboarding-section-head">
              <div className="onboarding-section-title">
                <Palette size={15} />
                <strong>界面主题与明暗模式</strong>
                <small>点击即可实时预览整个窗口效果</small>
              </div>
              <div className="onboarding-mode-group" role="radiogroup" aria-label="外观明暗模式">
                {MODE_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  const active = appearance.theme === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`onboarding-mode-btn${active ? " active" : ""}`}
                      onClick={() => selectMode(option.value)}
                    >
                      <Icon size={13} />
                      <span>{option.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="onboarding-theme-grid">
              {STORE_BUILTIN_THEMES.map((theme) => {
                const palette = palettes.get(theme.id)!;
                const active = activeStoreTheme?.item.id === theme.id;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    className={`onboarding-theme-card${active ? " active" : ""}`}
                    aria-pressed={active}
                    onClick={() => selectBuiltinTheme(theme)}
                  >
                    <div
                      className="onboarding-theme-preview"
                      style={{
                        backgroundColor: palette.sidebar,
                        borderColor: palette.border
                      }}
                      aria-hidden="true"
                    >
                      <div className="onboarding-theme-preview-side">
                        <i style={{ backgroundColor: palette.accent }} />
                        <i style={{ backgroundColor: palette.textMuted, opacity: 0.4 }} />
                        <i style={{ backgroundColor: palette.textMuted, opacity: 0.25 }} />
                      </div>
                      <div
                        className="onboarding-theme-preview-main"
                        style={{
                          backgroundColor: palette.surface,
                          borderColor: palette.border,
                          ...(palette.hasWallpaper && palette.wallpaperImage
                            ? { backgroundImage: palette.wallpaperImage, backgroundSize: "cover", backgroundPosition: "center" }
                            : {})
                        }}
                      >
                        <span
                          className="onboarding-theme-preview-bubble"
                          style={{ backgroundColor: palette.userBubble, borderColor: palette.userBubbleBorder }}
                        />
                        <span className="onboarding-theme-preview-line" style={{ backgroundColor: palette.text }} />
                        <span className="onboarding-theme-preview-dot" style={{ backgroundColor: palette.accent }} />
                      </div>
                    </div>
                    <div className="onboarding-theme-meta">
                      <div className="onboarding-theme-name">
                        <strong>{theme.name}</strong>
                        {active && (
                          <span className="onboarding-theme-check" aria-hidden="true">
                            <Check size={12} />
                          </span>
                        )}
                      </div>
                      <small>{theme.description}</small>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="onboarding-section" aria-label="默认工作区目录">
            <div className="onboarding-section-head">
              <div className="onboarding-section-title">
                <FolderOpen size={15} />
                <strong>默认工作区目录</strong>
                <small>程序装在系统目录，数据与项目目录可放到 D 盘等任意位置</small>
              </div>
            </div>
            <div className="onboarding-workspace-row">
              <code
                className="onboarding-workspace-path"
                title={workspaceDraft ?? "未自定义（使用应用内置目录）"}
              >
                {workspaceDraft ?? "未自定义（使用应用内置目录）"}
              </code>
              <div className="onboarding-workspace-actions">
                <button
                  type="button"
                  className="secondary-button compact-button"
                  disabled={saving}
                  onClick={() => void pickWorkspace()}
                >
                  <FolderOpen size={13} />
                  选择文件夹
                </button>
                {workspaceDraft && (
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    disabled={saving}
                    onClick={() => setWorkspaceDraft(undefined)}
                  >
                    <RotateCcw size={13} />
                    恢复默认
                  </button>
                )}
              </div>
            </div>
          </section>
        </div>

        {error && (
          <div className="onboarding-error" role="alert">
            {error}
          </div>
        )}

        <footer className="onboarding-footer">
          <button
            type="button"
            className="secondary-button onboarding-models-btn"
            disabled={saving}
            onClick={() => void finish(true)}
          >
            <KeyRound size={14} />
            先去配置模型 / API Key
          </button>
          <button
            type="button"
            className="primary-button onboarding-start-btn"
            disabled={saving}
            onClick={() => void finish(false)}
          >
            {saving ? "正在保存…" : "开始使用"}
            <ArrowRight size={14} />
          </button>
        </footer>
      </div>
    </div>
  );
}
