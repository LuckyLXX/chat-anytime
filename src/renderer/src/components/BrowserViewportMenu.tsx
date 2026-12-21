import { Check, Globe2, Laptop, Minus, Monitor, Plus, RotateCcw, Shrink, Smartphone, StretchHorizontal, Tablet } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BROWSER_VIEWPORT_PRESETS,
  browserViewportConfigsEqual,
  browserViewportPreset,
  MAX_MANUAL_ZOOM,
  MIN_MANUAL_ZOOM,
  shouldUseMobileUa,
  stepBrowserZoom,
  type BrowserViewportConfig,
  type BrowserViewportPresetId
} from "../../../shared/browser-viewport";

function ViewportGlyph({ preset, size = 15 }: { preset: BrowserViewportPresetId; size?: number }): ReactNode {
  if (preset === "desktop-compact") return <Laptop size={size} />;
  if (preset === "desktop") return <Monitor size={size} />;
  if (preset === "tablet") return <Tablet size={size} />;
  if (preset === "phone") return <Smartphone size={size} />;
  return <StretchHorizontal size={size} />;
}

function originHostLabel(origin: string | undefined): string | undefined {
  if (!origin) return undefined;
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/**
 * 侧边栏浏览器专属视口与设备仿真菜单：
 * - 5 档设备视口（自适应 / 标准桌面 1280 / 宽屏桌面 1440 / 平板 768 / 手机 390）；
 * - 适应窗口（自动缩小）与手动缩放阶梯（- / 100% / +）；
 * - 手机/平板模式下的移动版 User-Agent 开关；
 * - 按域名记忆状态与「恢复默认 / 设为默认」快捷操作。
 */
export function BrowserViewportMenu({
  config,
  defaultConfig,
  scale,
  siteOrigin,
  siteMatched,
  disabled,
  onChange,
  onResetSite,
  onSetAsDefault,
  onMenuOpenChange
}: {
  config: BrowserViewportConfig;
  defaultConfig: BrowserViewportConfig;
  /** 当前实际渲染缩放比（1 = 100%）。 */
  scale: number;
  /** 当前页面的规范化域名键（非 HTTP(S) 页面为 undefined）。 */
  siteOrigin?: string;
  /** 当前域名是否命中了专属记忆。 */
  siteMatched: boolean;
  disabled?: boolean;
  onChange(patch: Partial<BrowserViewportConfig>): void;
  onResetSite(): void;
  onSetAsDefault(): void;
  /** 菜单开合回调：浏览器预览借它从顶部让出空间，避免下拉菜单被原生视图遮挡。 */
  onMenuOpenChange?(open: boolean): void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  function toggle(next: boolean): void {
    setOpen(next);
    onMenuOpenChange?.(next);
  }

  useEffect(() => {
    if (!open) return;
    const closeOnPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) toggle(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        toggle(false);
      }
    };
    document.addEventListener("pointerdown", closeOnPointerDown);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointerDown);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [open]);

  const preset = browserViewportPreset(config.preset);
  const scalePercent = Math.round((Number.isFinite(scale) && scale > 0 ? scale : 1) * 100);
  const zoomed = scalePercent !== 100;
  const mobileUaEnabled = shouldUseMobileUa(config);
  const hostLabel = originHostLabel(siteOrigin);
  const differsFromDefault = !browserViewportConfigsEqual(config, defaultConfig);
  const triggerActive = config.preset !== "responsive" || !config.fit || zoomed || siteMatched;

  return (
    <div className="preview-device-menu" ref={rootRef}>
      <button
        type="button"
        className={triggerActive ? "active" : ""}
        title={siteMatched && hostLabel ? `设备视口与缩放（已为 ${hostLabel} 记住）` : "切换设备视口与缩放（自适应 / 桌面 / 平板 / 手机）"}
        aria-label="切换设备视口与缩放"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => toggle(!open)}
      >
        <ViewportGlyph preset={config.preset} />
        {preset.width > 0 && <span className="preview-device-width">{preset.width}</span>}
        {zoomed && <span className="preview-device-zoom">{scalePercent}%</span>}
      </button>
      {open && (
        <div className="preview-device-pop browser-viewport-pop" role="menu" aria-label="浏览器设备视口与缩放">
          {BROWSER_VIEWPORT_PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitemradio"
              aria-checked={config.preset === item.id}
              className={config.preset === item.id ? "active" : ""}
              onClick={() => { onChange({ preset: item.id }); toggle(false); }}
            >
              <ViewportGlyph preset={item.id} size={14} />
              <span>{item.label}</span>
              <kbd>{item.hint}</kbd>
              {config.preset === item.id && <Check size={13} />}
            </button>
          ))}
          <div className="preview-device-sep" role="separator" />
          <button
            type="button"
            role="menuitemradio"
            aria-checked={config.fit}
            className={config.fit ? "active" : ""}
            onClick={() => { onChange({ fit: true }); toggle(false); }}
          >
            <Shrink size={14} />
            <span>适应窗口</span>
            <kbd>超宽自动缩小</kbd>
            {config.fit && <Check size={13} />}
          </button>
          <div className="preview-zoom-bar" role="group" aria-label="手动缩放">
            <span className="preview-zoom-label">缩放</span>
            <button
              type="button"
              className="preview-zoom-step"
              title="缩小"
              aria-label="缩小"
              disabled={!config.fit && config.manualZoom <= MIN_MANUAL_ZOOM + 0.005}
              onClick={() => onChange({ fit: false, manualZoom: stepBrowserZoom(scale, "out") })}
            >
              <Minus size={12} />
            </button>
            <button
              type="button"
              className={`preview-zoom-reset${!config.fit && Math.abs(config.manualZoom - 1) < 0.005 ? " active" : ""}`}
              title="点击设为 100% 原始比例"
              onClick={() => onChange({ fit: false, manualZoom: 1 })}
            >
              {scalePercent}%
            </button>
            <button
              type="button"
              className="preview-zoom-step"
              title="放大"
              aria-label="放大"
              disabled={!config.fit && config.manualZoom >= MAX_MANUAL_ZOOM - 0.005}
              onClick={() => onChange({ fit: false, manualZoom: stepBrowserZoom(scale, "in") })}
            >
              <Plus size={12} />
            </button>
          </div>
          {preset.mobile && (
            <>
              <div className="preview-device-sep" role="separator" />
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={mobileUaEnabled}
                className={mobileUaEnabled ? "active" : ""}
                onClick={() => { onChange({ mobileUa: !mobileUaEnabled }); toggle(false); }}
              >
                <Globe2 size={14} />
                <span>移动版 UA</span>
                <kbd>{mobileUaEnabled ? "已启用" : "桌面 UA"}</kbd>
                {mobileUaEnabled && <Check size={13} />}
              </button>
            </>
          )}
          {(hostLabel || differsFromDefault) && (
            <>
              <div className="preview-device-sep" role="separator" />
              <div className="preview-site-bar">
                {hostLabel ? (
                  <span className="preview-site-host" title={siteOrigin}>
                    {siteMatched ? `已记住 ${hostLabel}` : hostLabel}
                  </span>
                ) : (
                  <span className="preview-site-host">当前视口</span>
                )}
                <div className="preview-site-actions">
                  {siteMatched && (
                    <button type="button" onClick={() => { onResetSite(); toggle(false); }}>
                      <RotateCcw size={11} />
                      <span>恢复默认</span>
                    </button>
                  )}
                  {differsFromDefault && (
                    <button type="button" onClick={() => { onSetAsDefault(); toggle(false); }}>
                      <span>设为默认</span>
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
