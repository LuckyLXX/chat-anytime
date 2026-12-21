import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  Eye,
  Globe,
  Loader2,
  Palette,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Store,
  Upload,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { CustomThemeDefinition, ThemeMode } from "../../../shared/protocol";
import { compareSemver } from "../../../shared/gallery-package";
import {
  deriveThemeMarketUrlFromGallery,
  type CustomThemeMarketMeta,
  type ThemeMarketModeFilter,
  type ThemeMarketQuery,
  type ThemeMarketSort,
  type ThemeMarketTheme,
  type ThemeMarketThemeDetail
} from "../../../shared/theme-market";
import { useDesktopStore } from "../store";
import { BubblePreviewStrip, WallpaperShot, marketThemeModePalette } from "./ThemePreviewParts";
import { ThemeMarketPublishDialog } from "./ThemeMarketPublishDialog";

function nextReqId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatBytes(bytes?: number): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes)) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 在线主题详情弹窗：大尺寸双模式预览、版本选择、README 说明，一键实时预览或下载安装。 */
function ThemeMarketDetailModal({
  theme,
  installedTheme,
  previewing,
  installing,
  onPreview,
  onInstall,
  onClose
}: {
  theme: ThemeMarketTheme;
  installedTheme?: CustomThemeDefinition;
  previewing: boolean;
  installing: boolean;
  onPreview(theme: ThemeMarketTheme, version?: string): void;
  onInstall(slug: string, version?: string): void;
  onClose(): void;
}): ReactNode {
  const detail = useDesktopStore((state) => state.themeMarket.detailTheme);
  const detailLoading = useDesktopStore((state) => state.themeMarket.detailLoading);
  const detailError = useDesktopStore((state) => state.themeMarket.detailError);
  const [selectedVersion, setSelectedVersion] = useState<string>(theme.version);

  const active = detail && detail.slug === theme.slug ? detail : undefined;
  const versions = active?.versions ?? [{ version: theme.version }];
  const installedVer = installedTheme?.market?.version;
  const hasUpdate = Boolean(installedVer && compareSemver(selectedVersion, installedVer) > 0);
  const modes: readonly ThemeMode[] = theme.modes.length === 1 ? [theme.modes[0]!] : ["light", "dark"];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop theme-market-modal-backdrop"
      onMouseDown={(event) => {
        event.stopPropagation();
        onClose();
      }}
    >
      <div
        className="gallery-package-dialog gallery-market-detail-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`主题详情：${theme.name}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="gallery-package-dialog-head">
          <div className="gallery-package-head-title">
            <Palette size={17} />
            <h2>{theme.name}</h2>
            <span className="gallery-package-pill">v{selectedVersion}</span>
            {theme.hasWallpaper && <span className="gallery-package-pill is-cap"><Sparkles size={11} />含壁纸</span>}
          </div>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭主题详情" onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <div className="gallery-package-body">
          <div className="theme-market-detail-preview">
            <div className={`theme-store-wallpapers${modes.length === 1 ? " single" : ""}`}>
              {modes.map((mode) => (
                <WallpaperShot key={mode} mode={mode} palette={marketThemeModePalette(theme, mode)} />
              ))}
            </div>
            <div className={`theme-store-bubbles${modes.length === 1 ? " single" : ""}`}>
              {modes.map((mode) => (
                <BubblePreviewStrip key={mode} mode={mode} palette={marketThemeModePalette(theme, mode)} />
              ))}
            </div>
          </div>

          <div className="gallery-import-meta">
            <div className="gallery-import-sub">
              <code>{theme.slug}</code>
              {theme.author && <> · 作者：{theme.author}</>}
              {theme.downloads > 0 && <> · {theme.downloads} 次下载</>}
              {formatBytes(theme.packageBytes) && <> · {formatBytes(theme.packageBytes)}</>}
              {theme.assetCount > 0 && <> · {theme.assetCount} 个资产</>}
            </div>
            {theme.description && <p className="gallery-import-desc">{theme.description}</p>}
            {theme.tags.length > 0 && (
              <div className="gallery-card-tags">
                {theme.tags.map((tag) => <span key={tag} className="gallery-card-tag">#{tag}</span>)}
              </div>
            )}
          </div>

          {versions.length > 1 && (
            <div className="field">
              <label htmlFor="theme-market-detail-version">选择版本</label>
              <select
                id="theme-market-detail-version"
                value={selectedVersion}
                onChange={(e) => setSelectedVersion(e.target.value)}
              >
                {versions.map((ver) => (
                  <option key={ver.version} value={ver.version}>
                    v{ver.version}{ver.changelog ? ` — ${ver.changelog.slice(0, 60)}` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          {detailLoading ? (
            <div className="gallery-package-loading"><Loader2 size={14} className="spinning" />正在加载主题详情与说明…</div>
          ) : detailError ? (
            <div className="gallery-package-error"><AlertTriangle size={14} />{detailError}</div>
          ) : active?.readme ? (
            <pre className="gallery-readme-pre">{active.readme}</pre>
          ) : (
            <p className="gallery-package-hint">作者未附带额外 README 说明。点击下方「实时预览」可不安装直接预览整窗效果。</p>
          )}
        </div>

        <footer className="gallery-package-footer">
          <button type="button" className="secondary-button" onClick={onClose}>关闭</button>
          <button
            type="button"
            className="secondary-button"
            disabled={previewing}
            onClick={() => onPreview(theme, selectedVersion)}
          >
            {previewing ? <><Loader2 size={13} className="spinning" />加载预览…</> : <><Eye size={13} />实时预览</>}
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={installing}
            onClick={() => onInstall(theme.slug, selectedVersion)}
          >
            {installing
              ? <><Loader2 size={13} className="spinning" />正在下载安装…</>
              : hasUpdate
                ? <><Download size={13} />更新到 v{selectedVersion}</>
                : installedTheme
                  ? <><Download size={13} />重新安装 v{selectedVersion}</>
                  : <><Download size={13} />安装主题</>}
          </button>
        </footer>
      </div>
    </div>
  );
}

export interface ThemeMarketPaneProps {
  /** 本地自定义主题（用于标记「已安装 / 可更新」，以及在「上传主题」弹窗中选择本地主题发布）。 */
  customThemes: readonly CustomThemeDefinition[];
  /** 当前正在实时预览的在线主题 slug（用于卡片高亮）。 */
  previewingSlug?: string;
  /** 正在拉取在线预览 CSS 的 slug。 */
  loadingPreviewSlug?: string;
  /** 触发整窗实时预览：收到详情（含完整 CSS 与资产地址）后由外层 ThemeStoreDialog 注入预览。 */
  onPreviewTheme(theme: ThemeMarketTheme, version?: string): void;
  /** 触发下载安装（由外层处理结果入库与状态同步）。 */
  onInstallTheme(slug: string, version?: string): void;
  /** 本地主题发布成功后同步元数据。 */
  onPublished?(info: { slug: string; version: string; themeId?: string; market?: CustomThemeMarketMeta }): void;
}

/**
 * 主题商店「在线商店」面板（嵌在 `ThemeStoreDialog` 内，与作品市场 UI 体系完全统一）。
 */
export function ThemeMarketPane({
  customThemes,
  previewingSlug,
  loadingPreviewSlug,
  onPreviewTheme,
  onInstallTheme,
  onPublished
}: ThemeMarketPaneProps): ReactNode {
  const source = useDesktopStore((state) => state.themeMarketSource);
  const gallerySource = useDesktopStore((state) => state.galleryMarketSource);
  const market = useDesktopStore((state) => state.themeMarket);

  const suggestedFromGallery = useMemo(
    () => deriveThemeMarketUrlFromGallery(gallerySource.config?.baseUrl),
    [gallerySource.config?.baseUrl]
  );

  const [editingSource, setEditingSource] = useState(!source.config);
  const [urlInput, setUrlInput] = useState(source.config?.baseUrl ?? suggestedFromGallery ?? "");
  const [nameInput, setNameInput] = useState(source.config?.name ?? "");
  const [showProtocolHelp, setShowProtocolHelp] = useState(false);

  const [keyword, setKeyword] = useState("");
  const [modeFilter, setModeFilter] = useState<ThemeMarketModeFilter>("all");
  const [hasWallpaperOnly, setHasWallpaperOnly] = useState(false);
  const [sortBy, setSortBy] = useState<ThemeMarketSort>("updated_at");
  const [refreshTick, setRefreshTick] = useState(0);

  const [activeDetailTheme, setActiveDetailTheme] = useState<ThemeMarketTheme>();
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);

  const prevConfigRef = useRef(source.config);
  useEffect(() => {
    if (source.config) {
      setUrlInput(source.config.baseUrl);
      setNameInput(source.config.name ?? "");
      // 保存成功会换一个新的 config 对象：按对象身份判断，同名/同地址再次保存也能退出连接表单
      if (!prevConfigRef.current || prevConfigRef.current !== source.config) {
        setEditingSource(false);
      }
    } else {
      setEditingSource(true);
      if (suggestedFromGallery && !urlInput) setUrlInput(suggestedFromGallery);
    }
    prevConfigRef.current = source.config;
  }, [source.config, suggestedFromGallery]);

  // 已配置商店地址时自动拉列表（搜索防抖 220ms）
  useEffect(() => {
    if (!source.config || editingSource) return;
    const timer = setTimeout(() => {
      const reqId = nextReqId("theme-market-list");
      const query: ThemeMarketQuery = {
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
        mode: modeFilter,
        ...(hasWallpaperOnly ? { hasWallpaper: true } : {}),
        sortBy,
        order: sortBy === "name" ? "asc" : "desc",
        page: 1,
        pageSize: 48
      };
      useDesktopStore.setState((state) => ({
        themeMarket: { ...state.themeMarket, listLoading: true, listRequestId: reqId, listError: undefined }
      }));
      void window.piDesktop.send({ type: "theme-market.list", requestId: reqId, query }).catch((error) => {
        useDesktopStore.setState((state) => ({
          themeMarket: { ...state.themeMarket, listLoading: false, listError: error instanceof Error ? error.message : String(error) }
        }));
      });
    }, keyword.trim() ? 220 : 0);
    return () => clearTimeout(timer);
  }, [source.config, editingSource, keyword, modeFilter, hasWallpaperOnly, sortBy, refreshTick]);

  const installedBySlug = useMemo(() => {
    const map = new Map<string, CustomThemeDefinition>();
    for (const theme of customThemes) {
      if (theme.market?.slug) map.set(theme.market.slug.toLowerCase(), theme);
    }
    return map;
  }, [customThemes]);

  const handleSaveSource = (event: FormEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    const reqId = nextReqId("theme-market-save");
    useDesktopStore.setState((state) => ({
      themeMarketSource: { ...state.themeMarketSource, saving: true, error: undefined }
    }));
    void window.piDesktop.send({
      type: "theme-market.source.save",
      requestId: reqId,
      baseUrl: urlInput.trim(),
      ...(nameInput.trim() ? { name: nameInput.trim() } : {})
    });
  };

  const handleQuickConnectGallery = (): void => {
    if (!suggestedFromGallery) return;
    setUrlInput(suggestedFromGallery);
    const reqId = nextReqId("theme-market-save");
    useDesktopStore.setState((state) => ({
      themeMarketSource: { ...state.themeMarketSource, saving: true, error: undefined }
    }));
    void window.piDesktop.send({
      type: "theme-market.source.save",
      requestId: reqId,
      baseUrl: suggestedFromGallery
    });
  };

  const handleTestSource = (): void => {
    const reqId = nextReqId("theme-market-test");
    useDesktopStore.setState((state) => ({
      themeMarketSource: { ...state.themeMarketSource, saving: true, error: undefined }
    }));
    void window.piDesktop.send({
      type: "theme-market.source.test",
      requestId: reqId,
      baseUrl: urlInput.trim()
    });
  };

  const handleClearSource = (): void => {
    const reqId = nextReqId("theme-market-clear");
    useDesktopStore.setState((state) => ({
      themeMarketSource: { ...state.themeMarketSource, saving: true, error: undefined }
    }));
    void window.piDesktop.send({ type: "theme-market.source.clear", requestId: reqId });
    setUrlInput("");
    setNameInput("");
  };

  const openDetail = useCallback((theme: ThemeMarketTheme): void => {
    setActiveDetailTheme(theme);
    const reqId = nextReqId("theme-market-detail");
    useDesktopStore.setState((state) => ({
      themeMarket: { ...state.themeMarket, detailLoading: true, detailRequestId: reqId, detailError: undefined, detailTheme: undefined }
    }));
    void window.piDesktop.send({ type: "theme-market.detail", requestId: reqId, slug: theme.slug, version: theme.version });
  }, []);

  if (!source.config || editingSource) {
    return (
      <div className="gallery-market-setup">
        <div className="gallery-market-setup-card">
          <div className="gallery-market-setup-head">
            <Globe size={20} />
            <div>
              <h3>连接在线主题商店</h3>
              <p>
                与作品市场共用同一服务端，使用 <code>/themes</code> 地址区分（例如 <code>http://works.corp.local:8788/themes</code>），也支持静态 <code>index.json</code> 索引。
              </p>
            </div>
          </div>

          {suggestedFromGallery && !source.config && (
            <div className="theme-market-quick-banner">
              <span>检测到已配置作品市场服务，可直接接入同服务主题商店 <code>{suggestedFromGallery}</code></span>
              <button
                type="button"
                className="primary-button compact-button"
                disabled={source.saving}
                onClick={handleQuickConnectGallery}
              >
                一键接入
              </button>
            </div>
          )}

          <form className="gallery-market-form" onSubmit={handleSaveSource}>
            <div className="field">
              <label htmlFor="theme-market-url">主题商店地址（http:// 或 https://）</label>
              <input
                id="theme-market-url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="例如 http://works.corp.local:8788/themes 或 https://example.com/themes/index.json"
                autoFocus
              />
            </div>
            <div className="field">
              <label htmlFor="theme-market-name">显示名称（可选）</label>
              <input
                id="theme-market-name"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="例如 团队主题商店"
              />
            </div>

            {source.error && <div className="gallery-package-error"><AlertTriangle size={14} />{source.error}</div>}
            {source.test && (
              <div className={source.test.ok ? "gallery-package-success" : "gallery-package-error"}>
                {source.test.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                <span>{source.test.message}</span>
              </div>
            )}

            <div className="gallery-market-form-actions">
              <button type="button" className="secondary-button" disabled={source.saving || !urlInput.trim()} onClick={handleTestSource}>
                {source.saving ? <Loader2 size={13} className="spinning" /> : <RefreshCw size={13} />}测试连接
              </button>
              <button type="submit" className="primary-button" disabled={source.saving || !urlInput.trim()}>
                保存并进入商店
              </button>
              {source.config && (
                <>
                  <button type="button" className="secondary-button" onClick={() => setEditingSource(false)}>取消</button>
                  <button type="button" className="danger-button" onClick={handleClearSource}>断开商店</button>
                </>
              )}
            </div>
          </form>

          <div className="gallery-market-help">
            <button type="button" className="secondary-button compact-button" onClick={() => setShowProtocolHelp((v) => !v)}>
              {showProtocolHelp ? "收起接口协议说明" : "查看主题商店服务端接口说明"}
            </button>
            {showProtocolHelp && (
              <div className="gallery-market-help-body">
                <p><strong>共用作品市场服务端</strong>（<code>services/gallery-market-server</code>）：同一进程用 URL 区分：</p>
                <ul>
                  <li><code>GET /themes</code> — 主题商店 Web 门户（作品市场仍在 <code>/</code>）</li>
                  <li><code>GET /api/v1/themes/ping</code> — 连通性与主题数量</li>
                  <li><code>GET /api/v1/themes</code> — 列表与筛选（返回深浅壁纸地址与气泡色板）</li>
                  <li><code>GET /api/v1/themes/&#123;slug&#125;</code> — 主题详情、完整 CSS 与资产基地址（用于整窗实时预览）</li>
                  <li><code>GET /api/v1/themes/&#123;slug&#125;/assets/*</code> — 主题壁纸/图标/字体直出</li>
                  <li><code>GET /api/v1/themes/&#123;slug&#125;/download</code> — 下载 <code>.cattheme</code> 包（含 <code>X-Content-SHA256</code>）</li>
                  <li><code>POST /api/v1/themes</code> — 上传 <code>.cattheme</code> 或原始主题目录 <code>.zip</code></li>
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const displayName = source.config.name || market.storeName || "在线主题商店";

  return (
    <div className="gallery-market-pane theme-market-pane">
      <div className="gallery-market-banner">
        <div className="gallery-market-banner-info">
          <Store size={15} />
          <strong>{displayName}</strong>
          <code className="gallery-market-url-badge" title={source.config.baseUrl}>{source.config.baseUrl}</code>
          {market.listTotal > 0 && <span className="gallery-market-count">共 {market.listTotal} 套主题</span>}
        </div>
        <div className="gallery-market-banner-actions">
          <button type="button" className="primary-button compact-button" onClick={() => setUploadDialogOpen(true)}>
            <Upload size={12} />上传主题
          </button>
          <button type="button" className="secondary-button compact-button" disabled={market.listLoading} onClick={() => setRefreshTick((v) => v + 1)}>
            <RefreshCw size={12} className={market.listLoading ? "spinning" : ""} />刷新
          </button>
          <button type="button" className="secondary-button compact-button" onClick={() => setEditingSource(true)}>
            <Settings2 size={12} />切换地址
          </button>
        </div>
      </div>

      <div className="gallery-wall-toolbar">
        <div className="gallery-search">
          <Search size={13} />
          <input
            type="search"
            value={keyword}
            placeholder="搜索主题名称、作者、标签…"
            aria-label="搜索在线主题"
            onChange={(e) => setKeyword(e.target.value)}
          />
          {keyword && (
            <button type="button" className="gallery-search-clear" title="清空搜索" aria-label="清空搜索" onClick={() => setKeyword("")}>
              <X size={12} />
            </button>
          )}
        </div>
        <div className="gallery-filters" role="group" aria-label="按明暗模式筛选主题">
          {([
            ["all", "全部"],
            ["dual", "双模式"],
            ["light", "浅色"],
            ["dark", "深色"]
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`gallery-filter-pill${modeFilter === value ? " is-active" : ""}`}
              onClick={() => setModeFilter(value)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={`gallery-filter-pill${hasWallpaperOnly ? " is-active" : ""}`}
            onClick={() => setHasWallpaperOnly((v) => !v)}
          >
            <Sparkles size={11} />含壁纸
          </button>
        </div>
        <select
          className="gallery-sort"
          aria-label="在线主题排序"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as ThemeMarketSort)}
        >
          <option value="updated_at">最近更新</option>
          <option value="downloads">下载最多</option>
          <option value="name">按名称</option>
        </select>
      </div>

      {market.installError && (
        <div className="gallery-package-error"><AlertTriangle size={14} />安装失败：{market.installError}</div>
      )}

      {market.listLoading && market.listThemes.length === 0 ? (
        <div className="gallery-wall-filter-empty">
          <Loader2 size={18} className="spinning" />
          <span>正在加载在线主题商店…</span>
        </div>
      ) : market.listError ? (
        <div className="gallery-wall-filter-empty">
          <AlertTriangle size={18} />
          <span>{market.listError}</span>
          <div className="gallery-market-form-actions">
            <button type="button" className="secondary-button" onClick={() => setRefreshTick((v) => v + 1)}>重试</button>
            <button type="button" className="secondary-button" onClick={() => setEditingSource(true)}>修改地址</button>
          </div>
        </div>
      ) : market.listThemes.length === 0 ? (
        <div className="theme-store-empty">
          <Sparkles size={24} aria-hidden="true" />
          <strong>{keyword || modeFilter !== "all" || hasWallpaperOnly ? "没有符合筛选条件的主题" : "主题商店还没有上架主题"}</strong>
          <p>
            {keyword || modeFilter !== "all" || hasWallpaperOnly
              ? "尝试放宽搜索词或模式筛选条件。"
              : "点击右上角「上传主题」即可把本地主题或 .cattheme 压缩包发布到主题商店。"}
          </p>
          <div className="theme-store-empty-actions">
            {(keyword || modeFilter !== "all" || hasWallpaperOnly) ? (
              <button
                type="button"
                className="secondary-button compact-button"
                onClick={() => { setKeyword(""); setModeFilter("all"); setHasWallpaperOnly(false); }}
              >
                重置筛选
              </button>
            ) : (
              <button type="button" className="primary-button compact-button" onClick={() => setUploadDialogOpen(true)}>
                <Upload size={13} />上传第一个主题
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="theme-store-grid" role="list" aria-label="在线主题列表">
          {market.listThemes.map((theme) => {
            const installed = installedBySlug.get(theme.slug.toLowerCase());
            const installedVer = installed?.market?.version;
            const hasUpdate = Boolean(installedVer && compareSemver(theme.version, installedVer) > 0);
            const isPreviewing = previewingSlug === theme.slug;
            const isLoadingPreview = loadingPreviewSlug === theme.slug;
            const isInstalling = market.installingSlug === theme.slug;
            const modes: readonly ThemeMode[] = theme.modes.length === 1 ? [theme.modes[0]!] : ["light", "dark"];

            return (
              <article
                key={theme.slug}
                role="listitem"
                className={`theme-store-card theme-market-card${isPreviewing ? " selected" : ""}`}
                data-theme-market-slug={theme.slug}
              >
                <button
                  type="button"
                  className="theme-store-card-trigger"
                  aria-pressed={isPreviewing}
                  title={`点击实时预览「${theme.name}」`}
                  onClick={() => onPreviewTheme(theme, theme.version)}
                >
                  <div className={`theme-store-wallpapers${modes.length === 1 ? " single" : ""}`}>
                    {modes.map((mode) => (
                      <WallpaperShot key={mode} mode={mode} palette={marketThemeModePalette(theme, mode)} />
                    ))}
                    <div className="theme-store-card-status">
                      {isPreviewing ? (
                        <span className="theme-store-badge active"><Eye size={10} />在线预览中</span>
                      ) : installed ? (
                        <span className={`theme-store-badge ${hasUpdate ? "active" : "applied"}`}>
                          <Check size={10} />{hasUpdate ? `可更新 v${theme.version}` : `已安装 v${installedVer ?? theme.version}`}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className={`theme-store-bubbles${modes.length === 1 ? " single" : ""}`} aria-label={`${theme.name} 气泡配色预览`}>
                    {modes.map((mode) => (
                      <BubblePreviewStrip key={mode} mode={mode} palette={marketThemeModePalette(theme, mode)} />
                    ))}
                  </div>

                  <div className="theme-store-card-info theme-market-card-info">
                    <div className="theme-store-card-title-row">
                      <strong>{theme.name}</strong>
                      <span className="theme-store-mode-pill">v{theme.version}</span>
                    </div>
                    <small>{theme.description || theme.slug}</small>
                    <div className="gallery-market-meta-line">
                      {theme.author && <span>作者：{theme.author}</span>}
                      {theme.downloads > 0 && <span>{theme.downloads} 次下载</span>}
                      {formatBytes(theme.packageBytes) && <span>{formatBytes(theme.packageBytes)}</span>}
                    </div>
                    {theme.tags.length > 0 && (
                      <div className="gallery-card-tags">
                        {theme.tags.slice(0, 4).map((tag) => (
                          <span key={tag} className="gallery-card-tag">#{tag}</span>
                        ))}
                      </div>
                    )}
                  </div>
                </button>

                <div className="theme-market-card-footer">
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    disabled={isLoadingPreview}
                    onClick={() => onPreviewTheme(theme, theme.version)}
                  >
                    {isLoadingPreview
                      ? <><Loader2 size={12} className="spinning" />加载中…</>
                      : <><Eye size={12} />{isPreviewing ? "预览中" : "预览"}</>}
                  </button>
                  <button
                    type="button"
                    className={`${hasUpdate || !installed ? "primary-button" : "secondary-button"} compact-button`}
                    disabled={Boolean(market.installingSlug)}
                    onClick={() => onInstallTheme(theme.slug, theme.version)}
                  >
                    {isInstalling
                      ? <><Loader2 size={12} className="spinning" />安装中…</>
                      : hasUpdate
                        ? <><Download size={12} />更新</>
                        : installed
                          ? <><Check size={12} />重装</>
                          : <><Download size={12} />安装</>}
                  </button>
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    onClick={() => openDetail(theme)}
                  >
                    详情
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {activeDetailTheme && (
        <ThemeMarketDetailModal
          theme={activeDetailTheme}
          installedTheme={installedBySlug.get(activeDetailTheme.slug.toLowerCase())}
          previewing={loadingPreviewSlug === activeDetailTheme.slug}
          installing={market.installingSlug === activeDetailTheme.slug}
          onPreview={(t, ver) => {
            onPreviewTheme(t, ver);
            setActiveDetailTheme(undefined);
          }}
          onInstall={(slug, ver) => {
            onInstallTheme(slug, ver);
          }}
          onClose={() => setActiveDetailTheme(undefined)}
        />
      )}

      {uploadDialogOpen && (
        <ThemeMarketPublishDialog
          customThemes={customThemes}
          onPublished={(info) => {
            onPublished?.(info);
            setRefreshTick((v) => v + 1);
          }}
          onConfigureStore={() => setEditingSource(true)}
          onClose={() => setUploadDialogOpen(false)}
        />
      )}
    </div>
  );
}
