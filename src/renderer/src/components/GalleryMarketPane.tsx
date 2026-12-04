import {
  AlertTriangle,
  AppWindow,
  Check,
  CheckCircle2,
  Download,
  Globe,
  LayoutGrid,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Store,
  Terminal,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  GALLERY_CAPABILITY_LABELS,
  GALLERY_KIND_LABELS,
  isManagedGalleryApp,
  type GalleryApp,
  type GalleryKind
} from "../../../shared/gallery";
import { compareSemver, type GalleryImportInspectResult } from "../../../shared/gallery-package";
import type { GalleryMarketQuery, GalleryMarketSort, GalleryMarketWork } from "../../../shared/gallery-market";
import { useDesktopStore } from "../store";
import { useOverlayLayer } from "../lib/overlay-layers";

function nextReqId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatBytes(bytes?: number): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes)) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function MarketCover({ work }: { work: GalleryMarketWork }): ReactNode {
  const [failed, setFailed] = useState(false);
  if (work.coverUrl && !failed) {
    return <img src={work.coverUrl} alt="" onError={() => setFailed(true)} />;
  }
  return (
    <span className="gallery-card-placeholder">
      {work.kind === "server" ? <Server size={22} /> : work.kind === "panel" ? <AppWindow size={22} /> : <LayoutGrid size={22} />}
    </span>
  );
}

/** 市场详情弹窗：查看完整说明、版本历史、权限声明，一键发起下载预检。 */
function MarketDetailModal({
  work,
  installedApp,
  preparing,
  onInstall,
  onClose
}: {
  work: GalleryMarketWork;
  installedApp?: GalleryApp;
  preparing: boolean;
  onInstall(slug: string, version?: string): void;
  onClose(): void;
}): ReactNode {
  const detail = useDesktopStore((state) => state.galleryMarket.detailWork);
  const detailLoading = useDesktopStore((state) => state.galleryMarket.detailLoading);
  const detailError = useDesktopStore((state) => state.galleryMarket.detailError);
  const [selectedVersion, setSelectedVersion] = useState<string>(work.version);
  useOverlayLayer(true);

  const active = detail && detail.slug === work.slug ? detail : undefined;
  const versions = active?.versions ?? [{ version: work.version }];
  const hasUpdate = Boolean(installedApp?.package?.version && compareSemver(selectedVersion, installedApp.package.version) > 0);

  return (
    <div className="modal-backdrop permission-backdrop" onClick={onClose}>
      <div className="gallery-package-dialog gallery-market-detail-dialog" role="dialog" aria-modal="true" aria-label={`作品详情：${work.title}`} onClick={(event) => event.stopPropagation()}>
        <header className="gallery-package-dialog-head">
          <div className="gallery-package-head-title">
            <Store size={17} />
            <h2>{work.title}</h2>
            <span className="gallery-package-pill">v{selectedVersion}</span>
          </div>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭详情" onClick={onClose}><X size={16} /></button>
        </header>

        <div className="gallery-package-body">
          <div className="gallery-import-hero">
            <div className="gallery-import-cover"><MarketCover work={work} /></div>
            <div className="gallery-import-meta">
              <div className="gallery-import-title-row">
                <strong>{work.title}</strong>
                <span className="gallery-package-pill">{GALLERY_KIND_LABELS[work.kind]}</span>
                {work.hasCommand ? (
                  <span className="gallery-package-pill is-warn"><Terminal size={11} />含本地命令</span>
                ) : work.capabilities.length > 0 ? (
                  <span className="gallery-package-pill is-cap"><Sparkles size={11} />含底座能力</span>
                ) : (
                  <span className="gallery-package-pill is-safe"><ShieldCheck size={11} />纯前端</span>
                )}
              </div>
              <div className="gallery-import-sub">
                <code>{work.slug}</code>
                {work.author && <> · 作者：{work.author}</>}
                {work.downloads > 0 && <> · {work.downloads} 次下载</>}
                {formatBytes(work.packageBytes) && <> · {formatBytes(work.packageBytes)}</>}
              </div>
              {work.description && <p className="gallery-import-desc">{work.description}</p>}
              {work.tags.length > 0 && (
                <div className="gallery-card-tags">
                  {work.tags.map((tag) => <span key={tag} className="gallery-card-tag">#{tag}</span>)}
                </div>
              )}
            </div>
          </div>

          {work.capabilities.length > 0 && (
            <div className="gallery-package-hint">
              申请的面板底座能力：{work.capabilities.map((cap) => GALLERY_CAPABILITY_LABELS[cap]).join("、")}（安装前可逐项确认）
            </div>
          )}
          {work.hasCommand && (
            <div className="gallery-package-warn-inline">
              <ShieldAlert size={13} />该作品包含本地启动命令，下载后将展示完整命令并需你显式确认信任后才可安装。
            </div>
          )}

          {versions.length > 1 && (
            <div className="field">
              <label htmlFor="market-detail-version">选择安装版本</label>
              <select id="market-detail-version" value={selectedVersion} onChange={(e) => setSelectedVersion(e.target.value)}>
                {versions.map((ver) => (
                  <option key={ver.version} value={ver.version}>
                    v{ver.version}{ver.changelog ? ` — ${ver.changelog.slice(0, 60)}` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          {detailLoading ? (
            <div className="gallery-package-loading"><Loader2 size={14} className="spinning" />正在加载作品详情与说明…</div>
          ) : detailError ? (
            <div className="gallery-package-error"><AlertTriangle size={14} />{detailError}</div>
          ) : active?.readme ? (
            <pre className="gallery-readme-pre">{active.readme}</pre>
          ) : (
            <p className="gallery-package-hint">作者未附带额外 README 说明。</p>
          )}
        </div>

        <footer className="gallery-package-footer">
          <button type="button" className="secondary-button" onClick={onClose}>关闭</button>
          <button
            type="button"
            className="primary-button"
            disabled={preparing}
            onClick={() => onInstall(work.slug, selectedVersion)}
          >
            {preparing
              ? <><Loader2 size={13} className="spinning" />正在下载并校验…</>
              : hasUpdate
                ? <><Download size={13} />更新到 v{selectedVersion}</>
                : installedApp
                  ? <><Download size={13} />重新安装 v{selectedVersion}</>
                  : <><Download size={13} />安装作品</>}
          </button>
        </footer>
      </div>
    </div>
  );
}

/**
 * 作品墙「作品市场」Tab 主体（支持内网 / 外网自定义市场地址，REST 服务与静态 index.json 均兼容）。
 */
export function GalleryMarketPane({
  installedApps,
  onPreparedInstall
}: {
  installedApps: readonly GalleryApp[];
  onPreparedInstall(inspect: GalleryImportInspectResult, marketBaseUrl: string): void;
}): ReactNode {
  const source = useDesktopStore((state) => state.galleryMarketSource);
  const market = useDesktopStore((state) => state.galleryMarket);

  const [editingSource, setEditingSource] = useState(!source.config);
  const [urlInput, setUrlInput] = useState(source.config?.baseUrl ?? "");
  const [nameInput, setNameInput] = useState(source.config?.name ?? "");
  const [showProtocolHelp, setShowProtocolHelp] = useState(false);

  const [keyword, setKeyword] = useState("");
  const [kindFilter, setKindFilter] = useState<GalleryKind | "all">("all");
  const [pureFrontend, setPureFrontend] = useState(false);
  const [sortBy, setSortBy] = useState<GalleryMarketSort>("updated_at");
  const [refreshTick, setRefreshTick] = useState(0);
  const [activeDetailWork, setActiveDetailWork] = useState<GalleryMarketWork>();

  const consumedPrepareRef = useRef<string>("");

  useEffect(() => {
    if (source.config) {
      setUrlInput(source.config.baseUrl);
      setNameInput(source.config.name ?? "");
      setEditingSource(false);
    } else {
      setEditingSource(true);
    }
  }, [source.config]);

  // 已配置市场地址时自动拉列表（搜索防抖 220ms）
  useEffect(() => {
    if (!source.config || editingSource) return;
    const timer = setTimeout(() => {
      const reqId = nextReqId("gallery-market-list");
      const query: GalleryMarketQuery = {
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
        kind: kindFilter,
        ...(pureFrontend ? { pureFrontend: true } : {}),
        sortBy,
        order: sortBy === "name" ? "asc" : "desc",
        page: 1,
        pageSize: 48
      };
      useDesktopStore.setState((state) => ({
        galleryMarket: { ...state.galleryMarket, listLoading: true, listRequestId: reqId, listError: undefined }
      }));
      void window.piDesktop.send({ type: "gallery-market.list", requestId: reqId, query }).catch((error) => {
        useDesktopStore.setState((state) => ({
          galleryMarket: { ...state.galleryMarket, listLoading: false, listError: error instanceof Error ? error.message : String(error) }
        }));
      });
    }, keyword.trim() ? 220 : 0);
    return () => clearTimeout(timer);
  }, [source.config, editingSource, keyword, kindFilter, pureFrontend, sortBy, refreshTick]);

  // 下载并安全预检完成后，交由外层统一弹出导入安全确认弹窗（只消费一次）
  useEffect(() => {
    const prepared = market.preparedInstall;
    if (!prepared || prepared.requestId === consumedPrepareRef.current) return;
    consumedPrepareRef.current = prepared.requestId;
    setActiveDetailWork(undefined);
    onPreparedInstall(prepared.inspect, prepared.marketBaseUrl);
  }, [market.preparedInstall, onPreparedInstall]);

  const installedBySlug = useMemo(() => {
    const map = new Map<string, GalleryApp>();
    const currentMarket = source.config?.baseUrl.replace(/\/+$/u, "").toLowerCase();
    for (const app of installedApps) {
      if (!isManagedGalleryApp(app) || !app.package?.slug) continue;
      const slugKey = app.package.slug.toLowerCase();
      const existing = map.get(slugKey);
      const matchesCurrent = app.source === "market" && currentMarket && app.package.marketBaseUrl?.replace(/\/+$/u, "").toLowerCase() === currentMarket;
      if (!existing || matchesCurrent) map.set(slugKey, app);
    }
    return map;
  }, [installedApps, source.config]);

  const handleSaveSource = (event: FormEvent): void => {
    event.preventDefault();
    const reqId = nextReqId("gallery-market-save");
    useDesktopStore.setState((state) => ({
      galleryMarketSource: { ...state.galleryMarketSource, saving: true, error: undefined }
    }));
    void window.piDesktop.send({
      type: "gallery-market.source.save",
      requestId: reqId,
      baseUrl: urlInput.trim(),
      ...(nameInput.trim() ? { name: nameInput.trim() } : {})
    });
  };

  const handleTestSource = (): void => {
    const reqId = nextReqId("gallery-market-test");
    useDesktopStore.setState((state) => ({
      galleryMarketSource: { ...state.galleryMarketSource, saving: true, error: undefined }
    }));
    void window.piDesktop.send({
      type: "gallery-market.source.test",
      requestId: reqId,
      baseUrl: urlInput.trim()
    });
  };

  const handleClearSource = (): void => {
    const reqId = nextReqId("gallery-market-clear");
    useDesktopStore.setState((state) => ({
      galleryMarketSource: { ...state.galleryMarketSource, saving: true, error: undefined }
    }));
    void window.piDesktop.send({ type: "gallery-market.source.clear", requestId: reqId });
    setUrlInput("");
    setNameInput("");
  };

  const openDetail = useCallback((work: GalleryMarketWork): void => {
    setActiveDetailWork(work);
    const reqId = nextReqId("gallery-market-detail");
    useDesktopStore.setState((state) => ({
      galleryMarket: { ...state.galleryMarket, detailLoading: true, detailRequestId: reqId, detailError: undefined, detailWork: undefined }
    }));
    void window.piDesktop.send({ type: "gallery-market.detail", requestId: reqId, slug: work.slug, version: work.version });
  }, []);

  const triggerInstall = useCallback((slug: string, version?: string): void => {
    const reqId = nextReqId("gallery-market-install");
    useDesktopStore.setState((state) => ({
      galleryMarket: { ...state.galleryMarket, preparingSlug: slug, prepareRequestId: reqId, prepareError: undefined }
    }));
    void window.piDesktop.send({
      type: "gallery-market.prepare-install",
      requestId: reqId,
      slug,
      ...(version ? { version } : {})
    });
  }, []);

  if (!source.config || editingSource) {
    return (
      <div className="gallery-market-setup">
        <div className="gallery-market-setup-card">
          <div className="gallery-market-setup-head">
            <Globe size={20} />
            <div>
              <h3>连接自定义作品市场</h3>
              <p>支持团队内网或外网自建的作品市场地址，也支持直接填写静态 <code>index.json</code> 索引地址（零后端即刻可用）。</p>
            </div>
          </div>

          <form className="gallery-market-form" onSubmit={handleSaveSource}>
            <div className="field">
              <label htmlFor="gallery-market-url">市场地址（http:// 或 https://）</label>
              <input
                id="gallery-market-url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="例如 http://works.corp.local:8080 或 https://example.com/works/index.json"
                autoFocus
              />
            </div>
            <div className="field">
              <label htmlFor="gallery-market-name">显示名称（可选）</label>
              <input
                id="gallery-market-name"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="例如 团队作品市场"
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
                保存并进入市场
              </button>
              {source.config && (
                <>
                  <button type="button" className="secondary-button" onClick={() => setEditingSource(false)}>取消</button>
                  <button type="button" className="danger-button" onClick={handleClearSource}>断开市场</button>
                </>
              )}
            </div>
          </form>

          <div className="gallery-market-help">
            <button type="button" className="secondary-button compact-button" onClick={() => setShowProtocolHelp((v) => !v)}>
              {showProtocolHelp ? "收起对接协议说明" : "查看市场服务端 / 静态索引对接说明"}
            </button>
            {showProtocolHelp && (
              <div className="gallery-market-help-body">
                <p><strong>方式 A（REST 服务）</strong>：实现以下接口即可对接：</p>
                <ul>
                  <li><code>GET /api/v1/works/ping</code> — 连通性与市场信息</li>
                  <li><code>GET /api/v1/works</code> — 列表/搜索（<code>keyword</code>、<code>kind</code>、<code>pureFrontend</code>、<code>sortBy</code>、<code>page</code>）</li>
                  <li><code>GET /api/v1/works/&#123;slug&#125;</code> — 详情、版本与 README</li>
                  <li><code>GET /api/v1/works/&#123;slug&#125;/download?version=</code> — 下载 <code>.catapp</code> 包（可选 <code>X-Content-SHA256</code> 头）</li>
                </ul>
                <p><strong>方式 B（零后端静态托管）</strong>：直接填以 <code>.json</code> 结尾的索引地址，如 <code>&#123; "name": "团队市场", "works": [&#123; "slug": "demo", "title": "示例", "kind": "panel", "version": "1.0.0", "downloadUrl": "./demo-1.0.0.catapp" &#125;] &#125;</code>。</p>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const displayName = source.config.name || market.marketName || "作品市场";

  return (
    <div className="gallery-market-pane">
      <div className="gallery-market-banner">
        <div className="gallery-market-banner-info">
          <Store size={15} />
          <strong>{displayName}</strong>
          <code className="gallery-market-url-badge" title={source.config.baseUrl}>{source.config.baseUrl}</code>
          {market.listTotal > 0 && <span className="gallery-market-count">共 {market.listTotal} 个作品</span>}
        </div>
        <div className="gallery-market-banner-actions">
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
            placeholder="搜索市场作品名、作者、标签…"
            aria-label="搜索市场作品"
            onChange={(e) => setKeyword(e.target.value)}
          />
          {keyword && (
            <button type="button" className="gallery-search-clear" title="清空搜索" aria-label="清空搜索" onClick={() => setKeyword("")}>
              <X size={12} />
            </button>
          )}
        </div>
        <div className="gallery-filters" role="group" aria-label="按类型筛选市场作品">
          {([
            ["all", "全部"],
            ["file", "网页"],
            ["panel", "面板"],
            ["server", "服务"]
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`gallery-filter-pill${kindFilter === value ? " is-active" : ""}`}
              onClick={() => setKindFilter(value)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={`gallery-filter-pill${pureFrontend ? " is-active" : ""}`}
            title="只看无本地启动命令的纯前端作品"
            onClick={() => setPureFrontend((v) => !v)}
          >
            <ShieldCheck size={11} />仅纯前端
          </button>
        </div>
        <select
          className="gallery-sort"
          aria-label="市场作品排序"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as GalleryMarketSort)}
        >
          <option value="updated_at">最近更新</option>
          <option value="downloads">下载最多</option>
          <option value="name">按名称</option>
        </select>
      </div>

      {market.prepareError && (
        <div className="gallery-package-error"><AlertTriangle size={14} />下载或校验失败：{market.prepareError}</div>
      )}

      {market.listLoading && market.listWorks.length === 0 ? (
        <div className="gallery-wall-filter-empty">
          <Loader2 size={18} className="spinning" />
          <span>正在加载作品市场…</span>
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
      ) : market.listWorks.length === 0 ? (
        <div className="gallery-wall-filter-empty">
          <span>当前筛选条件下没有找到市场作品</span>
          {(keyword || kindFilter !== "all" || pureFrontend) && (
            <button type="button" className="secondary-button" onClick={() => { setKeyword(""); setKindFilter("all"); setPureFrontend(false); }}>重置筛选</button>
          )}
        </div>
      ) : (
        <div className="gallery-wall-grid">
          {market.listWorks.map((work) => {
            const installed = installedBySlug.get(work.slug.toLowerCase());
            const installedVer = installed?.package?.version;
            const hasUpdate = Boolean(installedVer && compareSemver(work.version, installedVer) > 0);
            const preparing = market.preparingSlug === work.slug;
            return (
              <div key={work.slug} className="gallery-card gallery-market-card">
                <button type="button" className="gallery-card-thumb" title={`查看「${work.title}」详情`} onClick={() => openDetail(work)}>
                  <MarketCover work={work} />
                  {installed && (
                    <span className={`gallery-card-source-badge${hasUpdate ? " is-update" : " is-installed"}`}>
                      {hasUpdate ? `可更新 v${work.version}` : `已安装 v${installedVer ?? work.version}`}
                    </span>
                  )}
                  <span className="gallery-card-badge">{GALLERY_KIND_LABELS[work.kind]}</span>
                </button>
                <div className="gallery-card-body">
                  <div className="gallery-card-title-row">
                    <button type="button" className="gallery-market-title-link" title={work.title} onClick={() => openDetail(work)}>
                      <strong className="gallery-card-title">{work.title}</strong>
                    </button>
                    <span className="gallery-market-ver">v{work.version}</span>
                  </div>
                  {work.description && <p className="gallery-card-desc">{work.description}</p>}
                  <div className="gallery-market-meta-line">
                    {work.author && <span>作者：{work.author}</span>}
                    {work.downloads > 0 && <span>{work.downloads} 次下载</span>}
                    {formatBytes(work.packageBytes) && <span>{formatBytes(work.packageBytes)}</span>}
                  </div>
                  {work.tags.length > 0 && (
                    <div className="gallery-card-tags">
                      {work.tags.slice(0, 4).map((tag) => (
                        <button key={tag} type="button" className="gallery-card-tag" onClick={() => setKeyword(tag)}>#{tag}</button>
                      ))}
                    </div>
                  )}
                  <div className="gallery-market-security-row">
                    {work.hasCommand ? (
                      <span className="gallery-card-service"><Terminal size={11} />含本地命令</span>
                    ) : work.capabilities.length > 0 ? (
                      <span className="gallery-card-cap"><Sparkles size={10} />底座能力 · {work.capabilities.map((c) => GALLERY_CAPABILITY_LABELS[c]).join(" / ")}</span>
                    ) : (
                      <span className="gallery-market-safe-tag"><ShieldCheck size={11} />纯前端 · 开箱即用</span>
                    )}
                  </div>
                  <div className="gallery-card-actions">
                    <button
                      type="button"
                      className={hasUpdate || !installed ? "primary-button" : "secondary-button"}
                      disabled={Boolean(market.preparingSlug)}
                      onClick={() => triggerInstall(work.slug, work.version)}
                    >
                      {preparing
                        ? <><Loader2 size={13} className="spinning" />校验中…</>
                        : hasUpdate
                          ? <><Download size={13} />更新</>
                          : installed
                            ? <><Check size={13} />已安装 · 重装</>
                            : <><Download size={13} />安装</>}
                    </button>
                    <button type="button" onClick={() => openDetail(work)}>详情</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {activeDetailWork && (
        <MarketDetailModal
          work={activeDetailWork}
          installedApp={installedBySlug.get(activeDetailWork.slug.toLowerCase())}
          preparing={market.preparingSlug === activeDetailWork.slug}
          onInstall={triggerInstall}
          onClose={() => setActiveDetailWork(undefined)}
        />
      )}
    </div>
  );
}
