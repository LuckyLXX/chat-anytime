import { Check, FileCode2, FolderInput, Palette, Sparkles, Store, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  AppearanceSettings as AppearanceSettingsValue,
  CustomThemeDefinition,
  DesktopSettings,
  ThemeMode
} from "../../../shared/protocol";
import type { ThemeImportOutcome } from "../../../shared/theme-assets";
import {
  rewriteThemeCssAssetUrlsToHttp,
  type CustomThemeMarketMeta,
  type ThemeMarketTheme,
  type ThemeMarketThemeDetail
} from "../../../shared/theme-market";
import { useOverlayLayer } from "../lib/overlay-layers";
import {
  STORE_BUILTIN_THEMES,
  buildThemeStoreItems,
  extractThemePalette,
  resolveActiveStoreTheme,
  type ThemePreviewPalette,
  type ThemeStoreItem
} from "../lib/theme-store";
import { useDesktopStore } from "../store";
import { ThemeMarketPane } from "./ThemeMarketPane";
import { ThemeMarketPublishDialog } from "./ThemeMarketPublishDialog";
import { BubblePreviewStrip, WallpaperShot, marketThemeModePalette } from "./ThemePreviewParts";

/**
 * 主题商店弹窗（2026-12-06；扩展在线商店：浏览/实时预览/安装/上传与本地主题发布）。
 *
 * 布局与交互：
 * 1. 每张主题卡片上方并排展示浅色 / 深色两张壁纸预览（纯色单模式内置主题展示对应单幅底色）；
 * 2. 壁纸正下方直接展示对应的消息气泡配色预览（用户气泡 + AI 气泡），不额外堆叠色值文字；
 * 3. 点击本地卡片即刻切换整窗样式，点击在线商店卡片可免安装实时预览整窗样式；
 * 4. 顶部提供「导入 CSS」「导入主题目录」，本地自定义主题卡片支持一键发布到在线主题商店。
 */

export interface ThemeStoreDialogProps {
  open: boolean;
  settings: DesktopSettings;
  /** 当前界面生效的明暗模式。 */
  effectiveMode: ThemeMode;
  /** 「应用」成功落盘后通知父级推进已提交外观基线。 */
  onApplied(nextSettings: DesktopSettings): void;
  /** 关闭商店（取消回滚或应用完成后）。 */
  onClose(): void;
}

type StoreTab = "all" | "builtin" | "custom" | "market";

function nextReqId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ThemeStoreDialog({
  open,
  settings,
  effectiveMode,
  onApplied,
  onClose
}: ThemeStoreDialogProps): ReactNode {
  useOverlayLayer(open);

  const [entryAppearance, setEntryAppearance] = useState<AppearanceSettingsValue | undefined>(undefined);
  const entryAppearanceRef = useRef<AppearanceSettingsValue | undefined>(undefined);
  const [activeTab, setActiveTab] = useState<StoreTab>("all");
  const [themeImportError, setThemeImportError] = useState<string>();
  const [themeImportNote, setThemeImportNote] = useState<string>();
  const [themeImporting, setThemeImporting] = useState(false);
  const [applyError, setApplyError] = useState<string>();
  const [applying, setApplying] = useState(false);

  // 在线主题实时预览 & 本地主题发布状态
  const [onlinePreview, setOnlinePreview] = useState<{ theme: ThemeMarketTheme; version: string } | undefined>();
  const [loadingPreviewSlug, setLoadingPreviewSlug] = useState<string | undefined>();
  const [publishTarget, setPublishTarget] = useState<CustomThemeDefinition | undefined>();
  const previewDetailCacheRef = useRef<Map<string, ThemeMarketThemeDetail>>(new Map());
  const pendingPreviewRef = useRef<{ requestId: string; theme: ThemeMarketTheme; version: string } | undefined>(undefined);
  const pendingInstallRef = useRef<{ requestId: string; applyAfterInstall: boolean } | undefined>(undefined);
  const consumedInstallRef = useRef<string>("");

  const marketDetailTheme = useDesktopStore((state) => state.themeMarket.detailTheme);
  const marketDetailError = useDesktopStore((state) => state.themeMarket.detailError);
  const marketDetailReqId = useDesktopStore((state) => state.themeMarket.detailRequestId);
  const marketInstallEvent = useDesktopStore((state) => state.themeMarket.installEvent);
  const marketInstallingSlug = useDesktopStore((state) => state.themeMarket.installingSlug);

  // 打开商店时冻结入口外观快照（取消时精准回滚）；关闭时清理临时提示。
  useEffect(() => {
    if (open) {
      const snapshot = structuredClone(useDesktopStore.getState().settings.appearance);
      entryAppearanceRef.current = snapshot;
      setEntryAppearance(snapshot);
      setThemeImportError(undefined);
      setThemeImportNote(undefined);
      setApplyError(undefined);
      setOnlinePreview(undefined);
      setLoadingPreviewSlug(undefined);
      setPublishTarget(undefined);
      pendingPreviewRef.current = undefined;
      setActiveTab("all");
    } else {
      entryAppearanceRef.current = undefined;
      setEntryAppearance(undefined);
      setOnlinePreview(undefined);
      setPublishTarget(undefined);
    }
  }, [open]);

  const cancelAndCloseRef = useRef<() => void>(() => undefined);

  function cancelAndClose(): void {
    if (applying) return;
    const entry = entryAppearanceRef.current;
    if (entry) {
      const live = useDesktopStore.getState().settings;
      useDesktopStore.setState({ settings: { ...live, appearance: structuredClone(entry) } });
    }
    onClose();
  }
  cancelAndCloseRef.current = cancelAndClose;

  // Esc 只关闭主题商店并回滚预览，不穿透关闭底层的设置弹窗；若子弹窗（详情/发布）打开则让子弹窗先处理。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (document.querySelector(".theme-market-modal-backdrop")) return;
      event.preventDefault();
      event.stopPropagation();
      cancelAndCloseRef.current();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  // 接收在线预览详情回执并立即注入整窗实时预览
  useEffect(() => {
    const pending = pendingPreviewRef.current;
    if (!pending || marketDetailReqId !== pending.requestId) return;
    if (marketDetailError) {
      pendingPreviewRef.current = undefined;
      setLoadingPreviewSlug(undefined);
      setThemeImportError(`在线预览失败：${marketDetailError}`);
      return;
    }
    if (!marketDetailTheme || marketDetailTheme.slug !== pending.theme.slug) return;
    pendingPreviewRef.current = undefined;
    setLoadingPreviewSlug(undefined);
    const cacheKey = `${pending.theme.slug}@${pending.version}`;
    previewDetailCacheRef.current.set(cacheKey, marketDetailTheme);
    const previewCss = rewriteThemeCssAssetUrlsToHttp(
      marketDetailTheme.css,
      marketDetailTheme.assetBaseUrl,
      marketDetailTheme.version
    );
    const live = useDesktopStore.getState().settings;
    useDesktopStore.setState({
      settings: {
        ...live,
        appearance: {
          ...live.appearance,
          customCss: previewCss,
          customCssThemeId: undefined
        }
      }
    });
    setOnlinePreview({ theme: pending.theme, version: pending.version });
    setThemeImportError(undefined);
    setApplyError(undefined);
  }, [marketDetailTheme, marketDetailError, marketDetailReqId]);

  // 接收在线主题安装结果：同步入口快照与本地预览，并按需直接应用关闭。
  // 安装是异步下载，用户可能在途中关掉弹窗：pendingInstallRef 不随开关清空、回执也不因 open=false 丢弃
  //（渲染端 settings 的 customThemes 合入由 store 归约统一完成，与弹窗开关无关）。
  useEffect(() => {
    const event = marketInstallEvent;
    if (!event || event.requestId === consumedInstallRef.current) return;
    const pending = pendingInstallRef.current;
    if (!pending || pending.requestId !== event.requestId) return;
    consumedInstallRef.current = event.requestId;
    pendingInstallRef.current = undefined;

    if (!event.ok) {
      if (open) {
        setApplying(false);
        setApplyError(event.error);
      }
      return;
    }
    if (!open) return;

    const { outcome } = event;
    const nextEntry: CustomThemeDefinition = {
      id: outcome.themeId,
      name: outcome.name,
      css: outcome.css,
      market: outcome.market
    };
    const upsertTheme = (list: CustomThemeDefinition[]): CustomThemeDefinition[] => (
      list.some((item) => item.id === outcome.themeId)
        ? list.map((item) => (item.id === outcome.themeId ? nextEntry : item))
        : [...list, nextEntry]
    );

    // 同步入口快照中的 customThemes，保证即便后续点「取消」也不会把刚安装的主题回滚丢掉
    if (entryAppearanceRef.current) {
      const updatedEntry: AppearanceSettingsValue = {
        ...entryAppearanceRef.current,
        customThemes: upsertTheme(entryAppearanceRef.current.customThemes),
        ...(pending.applyAfterInstall ? { customCss: outcome.css, customCssThemeId: outcome.themeId } : {})
      };
      entryAppearanceRef.current = updatedEntry;
      setEntryAppearance(updatedEntry);
    }

    const live = useDesktopStore.getState().settings;
    const nextAppearance: AppearanceSettingsValue = {
      ...live.appearance,
      customThemes: upsertTheme(live.appearance.customThemes),
      customCss: outcome.css,
      customCssThemeId: outcome.themeId
    };
    const nextSettings: DesktopSettings = { ...live, appearance: nextAppearance };
    useDesktopStore.setState({ settings: nextSettings });

    setOnlinePreview(undefined);
    setThemeImportError(undefined);
    setApplyError(undefined);

    if (pending.applyAfterInstall) {
      setApplying(false);
      onApplied(nextSettings);
      onClose();
    } else {
      setThemeImportNote(
        `${outcome.updatedExisting ? "已更新" : "已安装"}「${outcome.name}」v${outcome.version}（${outcome.assetCount} 个资产 · ${formatBytes(outcome.bytes)}），已切换预览，点击右下角「应用」保存生效`
      );
    }
  }, [open, marketInstallEvent, onApplied, onClose]);

  const appearance = settings.appearance;
  const liveEffectiveMode: ThemeMode = appearance.theme === "light"
    ? "light"
    : appearance.theme === "dark"
      ? "dark"
      : effectiveMode;
  const allItems = useMemo(() => buildThemeStoreItems(appearance.customThemes), [appearance.customThemes]);
  const activeMatch = useMemo(
    () => resolveActiveStoreTheme(appearance, liveEffectiveMode, allItems),
    [appearance, liveEffectiveMode, allItems]
  );
  const entryEffectiveMode: ThemeMode = entryAppearance?.theme === "light"
    ? "light"
    : entryAppearance?.theme === "dark"
      ? "dark"
      : effectiveMode;
  const entryMatch = useMemo(
    () => (entryAppearance ? resolveActiveStoreTheme(entryAppearance, entryEffectiveMode, allItems) : undefined),
    [entryAppearance, entryEffectiveMode, allItems]
  );

  const visibleItems = useMemo(() => {
    if (activeTab === "builtin") return allItems.filter((item) => item.source === "builtin");
    if (activeTab === "custom") return allItems.filter((item) => item.source === "custom");
    return allItems;
  }, [activeTab, allItems]);

  const palettesById = useMemo(() => {
    const map = new Map<string, { light: ThemePreviewPalette; dark: ThemePreviewPalette }>();
    for (const item of allItems) {
      map.set(item.id, {
        light: extractThemePalette(item.css, "light", item.assetScope),
        dark: extractThemePalette(item.css, "dark", item.assetScope)
      });
    }
    return map;
  }, [allItems]);

  const isDirty = useMemo(() => {
    if (!entryAppearance) return false;
    return JSON.stringify(entryAppearance) !== JSON.stringify(appearance);
  }, [entryAppearance, appearance]);

  const handlePreviewOnlineTheme = useCallback((theme: ThemeMarketTheme, version?: string): void => {
    const ver = version || theme.version;
    const cacheKey = `${theme.slug}@${ver}`;
    const cached = previewDetailCacheRef.current.get(cacheKey);
    if (cached) {
      const previewCss = rewriteThemeCssAssetUrlsToHttp(cached.css, cached.assetBaseUrl, cached.version);
      const live = useDesktopStore.getState().settings;
      useDesktopStore.setState({
        settings: {
          ...live,
          appearance: { ...live.appearance, customCss: previewCss, customCssThemeId: undefined }
        }
      });
      setOnlinePreview({ theme, version: ver });
      setThemeImportError(undefined);
      setApplyError(undefined);
      return;
    }
    const reqId = nextReqId("theme-market-preview");
    pendingPreviewRef.current = { requestId: reqId, theme, version: ver };
    setLoadingPreviewSlug(theme.slug);
    setThemeImportError(undefined);
    useDesktopStore.setState((state) => ({
      themeMarket: { ...state.themeMarket, detailLoading: true, detailRequestId: reqId, detailError: undefined }
    }));
    void window.piDesktop.send({ type: "theme-market.detail", requestId: reqId, slug: theme.slug, version: ver }).catch((error) => {
      if (pendingPreviewRef.current?.requestId !== reqId) return;
      pendingPreviewRef.current = undefined;
      setLoadingPreviewSlug(undefined);
      setThemeImportError(`在线预览失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, []);

  const handleInstallOnlineTheme = useCallback((slug: string, version?: string, applyAfterInstall = false): void => {
    const reqId = nextReqId("theme-market-install");
    pendingInstallRef.current = { requestId: reqId, applyAfterInstall };
    if (applyAfterInstall) setApplying(true);
    setApplyError(undefined);
    setThemeImportError(undefined);
    useDesktopStore.setState((state) => ({
      themeMarket: { ...state.themeMarket, installingSlug: slug, installRequestId: reqId, installError: undefined }
    }));
    void window.piDesktop.send({
      type: "theme-market.install",
      requestId: reqId,
      slug,
      ...(version ? { version } : {}),
      ...(applyAfterInstall ? { applyImmediately: true } : {})
    }).catch((error) => {
      if (pendingInstallRef.current?.requestId !== reqId) return;
      pendingInstallRef.current = undefined;
      setApplying(false);
      setApplyError(error instanceof Error ? error.message : String(error));
    });
  }, []);

  const handlePublishedSync = useCallback((info: { slug: string; version: string; themeId?: string; market?: CustomThemeMarketMeta }): void => {
    if (!info.themeId || !info.market) return;
    const patchThemes = (list: CustomThemeDefinition[]): CustomThemeDefinition[] =>
      list.map((item) => (item.id === info.themeId ? { ...item, market: info.market } : item));
    const live = useDesktopStore.getState().settings;
    useDesktopStore.setState({
      settings: {
        ...live,
        appearance: { ...live.appearance, customThemes: patchThemes(live.appearance.customThemes) }
      }
    });
    if (entryAppearanceRef.current) {
      const nextEntry = {
        ...entryAppearanceRef.current,
        customThemes: patchThemes(entryAppearanceRef.current.customThemes)
      };
      entryAppearanceRef.current = nextEntry;
      setEntryAppearance(nextEntry);
    }
  }, []);

  if (!open) return null;

  function updateAppearance(patch: Partial<AppearanceSettingsValue>): void {
    const live = useDesktopStore.getState().settings;
    useDesktopStore.setState({ settings: { ...live, appearance: { ...live.appearance, ...patch } } });
  }

  /** 点击卡片：立即切换整窗主题样式，供实时预览。 */
  function selectStoreTheme(item: ThemeStoreItem): void {
    setApplyError(undefined);
    setThemeImportNote(undefined);
    setOnlinePreview(undefined);
    if (item.source === "custom" && item.customTheme) {
      applyCustomTheme(item.customTheme);
      return;
    }
    updateAppearance({
      ...(item.fixedMode ? { theme: item.fixedMode, themePreset: "default" } : {}),
      customCss: item.css,
      customCssThemeId: undefined
    });
  }

  function applyCustomTheme(theme: CustomThemeDefinition): void {
    setThemeImportNote(undefined);
    setOnlinePreview(undefined);
    updateAppearance({ customCss: theme.css, customCssThemeId: theme.id });
  }

  /**
   * 一键导入主题（目录或 CSS）：主进程落盘资产到草稿槽后，直接生成主题条目加入「我的主题」
   * 并立刻归位资产目录（themePromote），让新导入的主题卡片马上显示完整壁纸与气泡预览。
   */
  async function importTheme(kind: "dir" | "css"): Promise<void> {
    setThemeImportError(undefined);
    setThemeImportNote(undefined);
    setApplyError(undefined);
    setOnlinePreview(undefined);
    setThemeImporting(true);
    try {
      const result = await window.piDesktop.themeImport(kind);
      if (!result.ok) {
        if (!result.canceled) setThemeImportError(result.message ?? "主题导入失败");
        return;
      }
      const css = result.css ?? "";
      const liveAppearance = useDesktopStore.getState().settings.appearance;
      const currentThemes = liveAppearance.customThemes;
      const nextTheme: CustomThemeDefinition = {
        id: createCustomThemeId(),
        name: result.name?.trim() || `自定义主题 ${currentThemes.length + 1}`,
        css
      };
      const nextThemes = [...currentThemes, nextTheme];
      // 立刻归位资产到 <id>/，确保商店卡片与主窗口都能立即加载壁纸，不产生中间态 404。
      await window.piDesktop.themePromote(nextTheme.id).catch(() => undefined);
      updateAppearance({ customThemes: nextThemes, customCss: nextTheme.css, customCssThemeId: nextTheme.id });
      setThemeImportNote(importSummary(nextTheme.name, result));
      if (activeTab === "builtin" || activeTab === "market") setActiveTab("all");
    } catch (error) {
      setThemeImportError(error instanceof Error ? error.message : "主题导入失败");
    } finally {
      setThemeImporting(false);
    }
  }

  function deleteCustomTheme(theme: CustomThemeDefinition): void {
    const nextThemes = settings.appearance.customThemes.filter((item) => item.id !== theme.id);
    // 只有「当前生效的 CSS 就是这条主题」才连带恢复默认。
    const isLive = settings.appearance.customCss === theme.css;
    if (isLive) {
      updateAppearance({ customCss: "", customCssThemeId: undefined, customThemes: nextThemes });
      return;
    }
    const originDropped = settings.appearance.customCssThemeId === theme.id;
    updateAppearance({ customThemes: nextThemes, ...(originDropped ? { customCssThemeId: undefined } : {}) });
  }

  async function applyAndSave(): Promise<void> {
    if (applying) return;
    if (onlinePreview) {
      handleInstallOnlineTheme(onlinePreview.theme.slug, onlinePreview.version, true);
      return;
    }
    const nextSettings = structuredClone(useDesktopStore.getState().settings);
    setApplying(true);
    setApplyError(undefined);
    try {
      await window.piDesktop.send({ type: "appearance.save", appearance: nextSettings.appearance });
      const committed = structuredClone(nextSettings.appearance);
      entryAppearanceRef.current = committed;
      setEntryAppearance(committed);
      onApplied(nextSettings);
      onClose();
    } catch (error) {
      setApplyError(error instanceof Error ? error.message : "应用主题失败");
    } finally {
      setApplying(false);
    }
  }

  const activeName = onlinePreview
    ? `${onlinePreview.theme.name} v${onlinePreview.version}（在线预览）`
    : activeMatch
      ? `${activeMatch.item.name}${activeMatch.modified ? "（已修改）" : ""}`
      : "未保存的自定义主题";
  const activePalettePair = activeMatch ? palettesById.get(activeMatch.item.id) : undefined;
  const activeFooterPalette = onlinePreview
    ? marketThemeModePalette(onlinePreview.theme, liveEffectiveMode)
    : activePalettePair
      ? activePalettePair[activeMatch?.item.fixedMode ?? liveEffectiveMode]
      : extractThemePalette(appearance.customCss, liveEffectiveMode);

  const customCount = appearance.customThemes.length;
  const builtinCount = STORE_BUILTIN_THEMES.length;

  return createPortal(
    <div
      className="modal-backdrop theme-store-backdrop"
      role="presentation"
      onSubmit={(event) => event.stopPropagation()}
      onMouseDown={(event) => {
        event.stopPropagation();
        cancelAndClose();
      }}
    >
      <section
        className="theme-store-dialog"
        data-pane="theme-store"
        role="dialog"
        aria-modal="true"
        aria-label="主题商店"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="theme-store-header">
          <div className="theme-store-title-group">
            <span className="theme-store-icon" aria-hidden="true"><Palette size={18} /></span>
            <div>
              <h2>主题商店</h2>
              <p>展示每个主题的浅色 / 深色壁纸与气泡配色，点击卡片即时预览，满意后点击「应用」保存</p>
            </div>
          </div>
          <div className="theme-store-header-actions">
            <button
              className="secondary-button compact-button"
              type="button"
              data-control="appearance-import-css"
              disabled={themeImporting}
              onClick={() => void importTheme("css")}
            >
              <FileCode2 size={13} />导入 CSS
            </button>
            <button
              className="secondary-button compact-button"
              type="button"
              data-control="appearance-import-theme"
              disabled={themeImporting}
              onClick={() => void importTheme("dir")}
            >
              <FolderInput size={13} />导入主题目录
            </button>
            <button
              className="icon-button"
              type="button"
              title="关闭主题商店"
              aria-label="关闭主题商店"
              onClick={cancelAndClose}
            >
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="theme-store-toolbar">
          <div className="theme-store-tabs" role="tablist" aria-label="主题分类">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "all"}
              className={`theme-store-tab${activeTab === "all" ? " active" : ""}`}
              onClick={() => setActiveTab("all")}
            >
              全部主题 <span>{allItems.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "builtin"}
              className={`theme-store-tab${activeTab === "builtin" ? " active" : ""}`}
              onClick={() => setActiveTab("builtin")}
            >
              内置主题 <span>{builtinCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "custom"}
              className={`theme-store-tab${activeTab === "custom" ? " active" : ""}`}
              onClick={() => setActiveTab("custom")}
            >
              我的主题 <span>{customCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "market"}
              className={`theme-store-tab${activeTab === "market" ? " active" : ""}`}
              onClick={() => setActiveTab("market")}
            >
              <Store size={12} />在线商店
            </button>
          </div>
        </div>

        <div className="theme-store-body">
          {themeImportError && <p className="form-error theme-store-banner">{themeImportError}</p>}
          {themeImportNote && <p className="theme-store-note theme-store-banner">{themeImportNote}</p>}

          {activeTab === "market" ? (
            <ThemeMarketPane
              customThemes={appearance.customThemes}
              previewingSlug={onlinePreview?.theme.slug}
              loadingPreviewSlug={loadingPreviewSlug}
              onPreviewTheme={handlePreviewOnlineTheme}
              onInstallTheme={(slug, ver) => handleInstallOnlineTheme(slug, ver, false)}
              onPublished={handlePublishedSync}
            />
          ) : visibleItems.length === 0 ? (
            <div className="theme-store-empty">
              <Sparkles size={24} aria-hidden="true" />
              <strong>还没有导入的主题</strong>
              <p>点击右上角「导入主题目录」或「导入 CSS」，也可以切到「在线商店」预览并安装团队主题。</p>
              <div className="theme-store-empty-actions">
                <button className="secondary-button compact-button" type="button" disabled={themeImporting} onClick={() => void importTheme("dir")}>
                  <FolderInput size={13} />导入主题目录
                </button>
                <button className="secondary-button compact-button" type="button" disabled={themeImporting} onClick={() => void importTheme("css")}>
                  <FileCode2 size={13} />导入 CSS
                </button>
                <button className="primary-button compact-button" type="button" onClick={() => setActiveTab("market")}>
                  <Store size={13} />逛在线商店
                </button>
              </div>
            </div>
          ) : (
            <div className="theme-store-grid" role="list" aria-label="可用主题列表">
              {visibleItems.map((item) => {
                const pair = palettesById.get(item.id)!;
                const isSelected = !onlinePreview && activeMatch?.item.id === item.id;
                const isAppliedEntry = entryMatch?.item.id === item.id;
                const modes: readonly ThemeMode[] = item.fixedMode ? [item.fixedMode] : ["light", "dark"];
                return (
                  <article
                    key={item.id}
                    role="listitem"
                    className={`theme-store-card${isSelected ? " selected" : ""}`}
                    data-theme-item={item.id}
                    data-theme-source={item.source}
                  >
                    <button
                      type="button"
                      className="theme-store-card-trigger"
                      aria-pressed={isSelected}
                      onClick={() => selectStoreTheme(item)}
                    >
                      <div className={`theme-store-wallpapers${modes.length === 1 ? " single" : ""}`}>
                        {modes.map((mode) => (
                          <WallpaperShot
                            key={mode}
                            mode={mode}
                            palette={pair[mode]}
                          />
                        ))}
                        <div className="theme-store-card-status">
                          {isSelected ? (
                            <span className="theme-store-badge active">
                              <Check size={10} />{isAppliedEntry && !isDirty ? "使用中" : "当前预览"}
                            </span>
                          ) : isAppliedEntry ? (
                            <span className="theme-store-badge applied">当前已保存</span>
                          ) : null}
                        </div>
                      </div>

                      <div className={`theme-store-bubbles${modes.length === 1 ? " single" : ""}`} aria-label={`${item.name} 气泡配色预览`}>
                        {modes.map((mode) => (
                          <BubblePreviewStrip
                            key={mode}
                            mode={mode}
                            palette={pair[mode]}
                          />
                        ))}
                      </div>

                      <div className="theme-store-card-info">
                        <div className="theme-store-card-title-row">
                          <strong>{item.name}</strong>
                          <span className="theme-store-mode-pill">
                            {item.source === "builtin"
                              ? "内置"
                              : item.customTheme?.market
                                ? `商店 v${item.customTheme.market.version}`
                                : "自定义"}
                          </span>
                        </div>
                        <small>{item.description}</small>
                      </div>
                    </button>

                    {item.source === "custom" && item.customTheme && (
                      <div className="theme-store-card-actions">
                        <button
                          type="button"
                          className="icon-button custom-theme-publish"
                          title={`发布主题「${item.name}」到主题商店`}
                          aria-label={`发布主题 ${item.name} 到主题商店`}
                          onClick={() => setPublishTarget(item.customTheme)}
                        >
                          <Upload size={13} />
                        </button>
                        <button
                          type="button"
                          className="icon-button custom-theme-delete"
                          title={`删除主题 ${item.name}`}
                          aria-label={`删除主题 ${item.name}`}
                          onClick={() => deleteCustomTheme(item.customTheme!)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <footer className="theme-store-footer">
          <div className="theme-store-selection-summary">
            <div className="theme-store-footer-bubbles" aria-hidden="true">
              <span
                className="theme-store-footer-bubble user"
                style={{
                  backgroundColor: activeFooterPalette.userBubble,
                  borderColor: activeFooterPalette.userBubbleBorder
                }}
              />
              <span
                className="theme-store-footer-bubble ai"
                style={{
                  backgroundColor: activeFooterPalette.aiBubble,
                  borderColor: activeFooterPalette.aiBubbleBorder
                }}
              />
            </div>
            <div className="theme-store-selection-copy">
              <strong>当前选择：{activeName}</strong>
              <small>
                {onlinePreview
                  ? "正在实时预览在线主题，点击右侧「安装并应用」自动下载并保存生效"
                  : isDirty
                    ? "样式已实时预览，点击右侧「应用」保存生效"
                    : "与已保存的主题一致"}
              </small>
            </div>
          </div>
          {applyError && <p className="form-error theme-store-apply-error" role="alert">{applyError}</p>}
          <div className="theme-store-footer-actions">
            <button type="button" className="secondary-button" disabled={applying} onClick={cancelAndClose}>取消</button>
            <button
              type="button"
              className="primary-button"
              data-control="theme-store-apply"
              disabled={applying || Boolean(marketInstallingSlug)}
              onClick={() => void applyAndSave()}
            >
              {applying
                ? (onlinePreview ? "安装中…" : "应用中…")
                : onlinePreview
                  ? "安装并应用"
                  : "应用"}
            </button>
          </div>
        </footer>
      </section>

      {publishTarget && (
        <ThemeMarketPublishDialog
          initialLocalTheme={publishTarget}
          customThemes={appearance.customThemes}
          onPublished={(info) => {
            handlePublishedSync(info);
            setThemeImportNote(`已将本地主题「${publishTarget.name}」发布到主题商店（${info.slug} v${info.version}）`);
          }}
          onConfigureStore={() => setActiveTab("market")}
          onClose={() => setPublishTarget(undefined)}
        />
      )}
    </div>,
    document.body
  );
}

function createCustomThemeId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return `custom-${globalThis.crypto.randomUUID()}`;
  return `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 导入结果的一句话摘要（已自动收进「我的主题」，提示点击「应用」落盘）。 */
function importSummary(themeName: string, result: ThemeImportOutcome): string {
  const parts: string[] = [`已导入「${themeName}」`];
  if (result.assetCount) parts.push(`已落盘 ${result.assetCount} 个资产（${formatBytes(result.bytes ?? 0)}）`);
  if (result.missing?.length) parts.push(`有 ${result.missing.length} 个引用没找到：${result.missing.slice(0, 3).join("、")}`);
  if (result.skipped?.length) parts.push(`已跳过不支持的格式：${result.skipped.slice(0, 3).join("、")}`);
  parts.push("点击右下角「应用」即可保存生效");
  return parts.join("；");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
