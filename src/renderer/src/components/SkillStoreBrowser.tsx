import { Download, RefreshCw, Search, ShieldAlert, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  RuntimeCommand,
  SkillStoreCategory,
  SkillStoreInstallSummary,
  SkillStoreSkill,
  SkillStoreSort,
  SkillStoreSource
} from "../../../shared/protocol";
import type { SkillStoreState } from "../store";

/**
 * 商店浏览/安装的共用面板（公开 SkillHub 与内网 LanSkills 共用一套 UI）。
 *
 * 两个来源只在三处不同：命令里的 `source`、排序选项（内网没有评分维度）、
 * 是否显示「热门 Top 50」与版本 Diff。其余（搜索/分类/分页/更新筛选/批量更新/
 * 详情抽屉/版本切换/安装确认/异源切换覆盖/卸载/错误内联）完全共用。
 *
 * 主题钩子沿用 `skill-store-*`（两页同名，靠 data-pane 区分作用域）；
 * 各页自己的头部控件（刷新/作用域/地址配置）用所属 tab 的钩子。
 */

const PAGE_SIZE = 20;

type BrowseFilterMode = "all" | "installed" | "updatable";

interface PendingInstallTarget {
  skill: SkillStoreSkill;
  version?: string;
  allowSourceSwitch?: boolean;
  /** 覆盖安装时是否强制保留 .bak 备份（本地已修改/手工目录后端也会自动保留）。 */
  keepBackup?: boolean;
}

/** 请求 id：列表/详情/安装并发时靠它认领结果（与公开商店同一套状态机）。 */
export function newStoreRequestId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function formatCount(value: number): string {
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)} 亿`;
  if (value >= 10_000) return `${(value / 10_000).toFixed(1)} 万`;
  return String(value);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function categoryLabel(categories: SkillStoreCategory[], key: string | undefined): string | undefined {
  if (!key) return undefined;
  return categories.find((item) => item.key === key)?.name ?? key;
}

function sourceLabel(source: SkillStoreSource): string {
  return source === "intranet" ? "内网 Skill 商店" : "公开 SkillHub";
}

export interface SkillStoreBrowserProps {
  source: SkillStoreSource;
  state: SkillStoreState;
  scope: "global" | "project";
  /** 该来源是否有「热门 Top 50」（内网商店没有）。 */
  showTop: boolean;
  sortOptions: { value: SkillStoreSort; label: string }[];
  defaultSort: SkillStoreSort;
  emptyHint: string;
  /** 外部触发刷新（头部刷新按钮 / 保存地址后）。值变化即重拉分类与列表（非首屏穿透缓存）。 */
  refreshTick: number;
  /** 把局部状态写回对应来源的状态切片（public → skillStore，intranet → intranetStore）。 */
  onPatch: (next: Partial<SkillStoreState>) => void;
}

export function SkillStoreBrowser({ source, state, scope, showTop, sortOptions, defaultSort, emptyHint, refreshTick, onPatch }: SkillStoreBrowserProps): ReactNode {
  const [keyword, setKeyword] = useState("");
  const [category, setCategory] = useState("");
  const [sortBy, setSortBy] = useState<SkillStoreSort>(defaultSort);
  const [page, setPage] = useState(1);
  const [filterMode, setFilterMode] = useState<BrowseFilterMode>("all");
  const [openSlug, setOpenSlug] = useState<string>();
  const [pendingInstall, setPendingInstall] = useState<PendingInstallTarget>();
  const [batchQueue, setBatchQueue] = useState<{ slug: string; scope: "global" | "project"; version?: string }[]>([]);
  const [batchTotal, setBatchTotal] = useState(0);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onPatchRef = useRef(onPatch);
  onPatchRef.current = onPatch;
  const patch = useCallback((next: Partial<SkillStoreState>) => onPatchRef.current(next), []);

  const fetchList = useCallback((next?: { keyword?: string; category?: string; sortBy?: SkillStoreSort; order?: "asc" | "desc"; page?: number; bypassCache?: boolean }) => {
    const requestId = newStoreRequestId();
    const query = {
      keyword: next?.keyword ?? keyword,
      category: next?.category ?? category,
      sortBy: next?.sortBy ?? sortBy,
      order: next?.order ?? "desc" as const,
      page: next?.page ?? page,
      pageSize: PAGE_SIZE
    };
    patch({ listRequestId: requestId, listLoading: true, listError: undefined, listQuery: query });
    void window.piDesktop.send({ type: "skill-store.list", requestId, source, query, ...(next?.bypassCache ? { bypassCache: true } : {}) });
  }, [category, keyword, page, patch, sortBy, source]);

  const fetchCategories = useCallback((bypassCache = false) => {
    patch({ categoriesLoading: true });
    void window.piDesktop.send({ type: "skill-store.categories", requestId: newStoreRequestId(), source, ...(bypassCache ? { bypassCache: true } : {}) });
  }, [patch, source]);

  const checkUpdates = useCallback(() => {
    const requestId = newStoreRequestId();
    patch({ updatesChecking: true, updatesError: undefined });
    void window.piDesktop.send({ type: "skill-store.check-updates", requestId, source });
  }, [patch, source]);

  // 首屏 / 外部刷新：手动点刷新（refreshTick > 0）穿透 30 秒缓存，同时拉分类、列表并触发一次更新检查。
  useEffect(() => {
    const bypassCache = refreshTick > 0;
    fetchCategories(bypassCache);
    fetchList({ page: 1, bypassCache });
    if (bypassCache) checkUpdates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  // 关键词 300ms 防抖（每次输入都打商店既慢又浪费配额）。
  function onKeywordChange(value: string): void {
    setKeyword(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setPage(1);
      fetchList({ keyword: value, page: 1 });
    }, 300);
  }

  useEffect(() => () => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
  }, []);

  // 成功安装/卸载提示自动消失（普通成功 5 秒，含备份路径或延迟刷新提示 8 秒）；错误提示保留待用户处理。
  useEffect(() => {
    const notice = state.lastInstall;
    if (!notice || !notice.ok) return;
    const delayMs = notice.message.includes("备份") || notice.message.includes("下次重建会话") ? 8_000 : 5_000;
    const timer = setTimeout(() => {
      onPatchRef.current({ lastInstall: undefined });
    }, delayMs);
    return () => clearTimeout(timer);
  }, [state.lastInstall]);

  // 切换设置 tab 或关闭弹窗再回来时，不残留上次的旧提示框（仅在组件卸载时清理）。
  useEffect(() => () => {
    onPatchRef.current({ lastInstall: undefined });
  }, []);

  const openDetail = useCallback((skill: SkillStoreSkill) => {
    const requestId = newStoreRequestId();
    setOpenSlug(skill.slug);
    setPendingInstall(undefined);
    patch({ detailRequestId: requestId, detailLoading: true, detail: undefined, detailVersions: [], detailFiles: [], detailTotalBytes: 0, detailReadme: undefined, detailError: undefined, detailDiff: undefined, detailDiffError: undefined, detailDiffLoading: false });
    void window.piDesktop.send({ type: "skill-store.detail", requestId, source, slug: skill.slug, bypassCache: refreshTick > 0 });
  }, [patch, refreshTick, source]);

  const requestDiff = useCallback((slug: string, fromVersion?: string, toVersion?: string) => {
    const requestId = newStoreRequestId();
    patch({ detailDiffRequestId: requestId, detailDiffLoading: true, detailDiffError: undefined });
    void window.piDesktop.send({ type: "skill-store.diff", requestId, source, slug, ...(fromVersion ? { fromVersion } : {}), ...(toVersion ? { toVersion } : {}) });
  }, [patch, source]);

  const sendInstall = useCallback((skill: SkillStoreSkill, confirmReplace: boolean, options?: { version?: string; allowSourceSwitch?: boolean; keepBackup?: boolean }) => {
    const requestId = newStoreRequestId();
    patch({ installing: { requestId, slug: skill.slug }, lastInstall: undefined });
    void window.piDesktop.send({ type: "skill-store.install", requestId, source, slug: skill.slug, scope, ...(options?.version ? { version: options.version } : {}), ...(confirmReplace ? { confirmReplace: true } : {}), ...(options?.allowSourceSwitch ? { allowSourceSwitch: true } : {}), ...(options?.keepBackup ? { keepBackup: true } : {}) });
  }, [patch, scope, source]);

  // 批量更新队列推进：上一条安装终结（state.installing 变 undefined）后自动发下一条。
  useEffect(() => {
    if (batchQueue.length === 0 || state.installing) return;
    const [next, ...rest] = batchQueue;
    if (!next) return;
    setBatchQueue(rest);
    const requestId = newStoreRequestId();
    patch({ installing: { requestId, slug: next.slug }, lastInstall: undefined });
    void window.piDesktop.send({
      type: "skill-store.install",
      requestId,
      source,
      slug: next.slug,
      scope: next.scope,
      ...(next.version ? { version: next.version } : {}),
      confirmReplace: true
    });
  }, [batchQueue, patch, source, state.installing]);

  useEffect(() => {
    if (batchTotal > 0 && batchQueue.length === 0 && !state.installing) {
      setBatchTotal(0);
    }
  }, [batchQueue.length, batchTotal, state.installing]);

  const sameSourceInstalls = useMemo(
    () => state.installs.filter((record) => record.sourceId === source),
    [source, state.installs]
  );

  const scopeInstalls = useMemo(
    () => sameSourceInstalls.filter((record) => record.scope === scope),
    [sameSourceInstalls, scope]
  );

  const updatesMap = state.updates ?? {};

  // 计算同源所有可更新的已安装技能（结合当前列表与批量更新检查结果）。
  const updatableInstalls = useMemo(() => {
    const latestBySlug = new Map<string, string>();
    for (const skill of state.listSkills) {
      if (skill.version) latestBySlug.set(skill.slug, skill.version);
    }
    for (const [slug, item] of Object.entries(updatesMap)) {
      if (item.exists && item.version) latestBySlug.set(slug, item.version);
    }
    return scopeInstalls
      .map((record) => {
        const latestVersion = latestBySlug.get(record.slug);
        if (!latestVersion || latestVersion === record.version) return undefined;
        return { record, latestVersion };
      })
      .filter((item): item is { record: SkillStoreInstallSummary; latestVersion: string } => item !== undefined);
  }, [scopeInstalls, state.listSkills, updatesMap]);

  const updatableSlugSet = useMemo(() => new Set(updatableInstalls.map((item) => item.record.slug)), [updatableInstalls]);
  const installedSlugSet = useMemo(() => new Set(scopeInstalls.map((record) => record.slug)), [scopeInstalls]);

  const visibleListSkills = useMemo(() => {
    if (filterMode === "installed") return state.listSkills.filter((skill) => installedSlugSet.has(skill.slug));
    if (filterMode === "updatable") {
      return state.listSkills.filter((skill) => {
        const installed = scopeInstalls.find((record) => record.slug === skill.slug);
        if (!installed) return false;
        const latest = updatesMap[skill.slug]?.version ?? skill.version;
        return Boolean(latest && installed.version !== latest);
      });
    }
    return state.listSkills;
  }, [filterMode, installedSlugSet, scopeInstalls, state.listSkills, updatesMap]);

  const context = useMemo(() => ({
    categories: state.categories,
    installs: sameSourceInstalls
  }), [sameSourceInstalls, state.categories]);

  // 同名技能可能被另一个来源装过：徽标不算它，但详情里要提示，并允许显式「切换来源并覆盖」。
  const otherSourceInstall = useCallback((slug: string): SkillStoreInstallSummary | undefined => (
    state.installs.find((record) => record.slug === slug && record.scope === scope && record.sourceId !== source)
  ), [scope, source, state.installs]);

  const detailInstall = state.detail ? state.installs.find((record) => record.slug === state.detail?.slug && record.scope === scope && record.sourceId === source) : undefined;
  const otherInstallOfDetail = state.detail ? otherSourceInstall(state.detail.slug) : undefined;
  const detailLatestVersion = state.detail?.latestVersion?.version ?? state.detail?.version;
  const detailHasUpdate = Boolean(detailInstall && detailLatestVersion && detailInstall.version !== detailLatestVersion);
  const pageCount = Math.max(1, Math.ceil(state.listTotal / PAGE_SIZE));

  function startBatchUpdateAll(): void {
    if (updatableInstalls.length === 0 || state.installing) return;
    const dirtyNames = updatableInstalls.filter((item) => item.record.locallyModified).map((item) => item.record.slug);
    const tip = dirtyNames.length > 0
      ? `\n\n注意：检测到 ${dirtyNames.join("、")} 存在本地修改，更新时将自动保留 .bak 备份目录。`
      : "";
    if (!window.confirm(`批量更新当前作用域下的 ${updatableInstalls.length} 个技能到最新版本？${tip}`)) return;
    const queue = updatableInstalls.map((item) => ({ slug: item.record.slug, scope: item.record.scope, version: item.latestVersion }));
    setBatchTotal(queue.length);
    setBatchQueue(queue);
  }

  const installActionLabel = (targetVersion?: string): string => {
    if (otherInstallOfDetail) return "切换来源并覆盖";
    if (!detailInstall) return targetVersion ? `安装 v${targetVersion}` : "安装";
    if (targetVersion && targetVersion !== detailInstall.version) return `切换到 v${targetVersion}`;
    if (detailHasUpdate && detailLatestVersion) return `升级到 v${detailLatestVersion}`;
    return "重装当前版本";
  };

  return (
    <>
      <p className="skill-store-notice">
        <ShieldAlert size={13} />
        <span>技能包来自{source === "intranet" ? "内网商店" : "第三方"}，安装<strong>只落盘不执行</strong>；包内脚本由模型后续按需读取。安装前请查看文件清单与 SKILL.md 预览，自行判断安全性。</span>
      </p>

      <section className="resource-card" aria-label="浏览与搜索">
        <div className="resource-card-head">
          <span className="resource-card-title"><Search size={14} /><strong>浏览</strong></span>
          <small>{source === "intranet" ? "搜索走内网商店接口；分类字典由服务端聚合" : "搜索走 SkillHub 公开接口；分类字典运行时拉取"}</small>
          <span className="resource-card-actions">
            <small className="resource-card-count">{state.listLoading ? "加载中…" : `${state.listTotal} 个结果`}</small>
          </span>
        </div>
        <div className="resource-card-body">
          <div className="skill-store-browse">
            <label className="skill-store-search">
              <Search size={13} />
              <input
                aria-label="搜索技能"
                data-control="skill-store-search"
                placeholder="搜索技能名或关键词"
                value={keyword}
                onChange={(event) => onKeywordChange(event.target.value)}
              />
            </label>
            <label>
              <span>分类</span>
              <select
                aria-label="分类筛选"
                data-control="skill-store-category"
                value={category}
                disabled={state.categoriesLoading}
                onChange={(event) => { setCategory(event.target.value); setPage(1); fetchList({ category: event.target.value, page: 1 }); }}
              >
                <option value="">全部分类</option>
                {state.categories.map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}
              </select>
            </label>
            <label>
              <span>排序</span>
              <select
                aria-label="排序方式"
                data-control="skill-store-sort"
                value={sortBy}
                onChange={(event) => { const next = event.target.value as SkillStoreSort; setSortBy(next); setPage(1); fetchList({ sortBy: next, page: 1 }); }}
              >
                {sortOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            {showTop && (
              <button
                className="secondary-button compact-button"
                type="button"
                data-control="skill-store-top"
                onClick={() => {
                  patch({ topLoading: true, topError: undefined });
                  void window.piDesktop.send({ type: "skill-store.top", requestId: newStoreRequestId(), source });
                }}
              >热门 Top 50</button>
            )}
          </div>
          {(scopeInstalls.length > 0 || sameSourceInstalls.length > 0 || filterMode !== "all") && (
            <div className="skill-store-filter-bar">
              <button type="button" className={`skill-store-filter-pill${filterMode === "all" ? " active" : ""}`} onClick={() => setFilterMode("all")}>全部</button>
              <button type="button" className={`skill-store-filter-pill${filterMode === "installed" ? " active" : ""}`} onClick={() => setFilterMode("installed")}>已安装 ({scopeInstalls.length})</button>
              <button type="button" className={`skill-store-filter-pill${filterMode === "updatable" ? " active" : ""}`} onClick={() => setFilterMode("updatable")}>有更新 ({updatableInstalls.length})</button>
              <span className="skill-store-filter-spacer" />
              <button
                className="secondary-button compact-button"
                type="button"
                disabled={state.updatesChecking || Boolean(state.installing)}
                onClick={checkUpdates}
              ><RefreshCw size={12} className={state.updatesChecking ? "spinning" : undefined} />{state.updatesChecking ? "检查中…" : "检查更新"}</button>
              {updatableInstalls.length > 0 && (
                <button
                  className="primary-button compact-button"
                  type="button"
                  disabled={Boolean(state.installing)}
                  onClick={startBatchUpdateAll}
                ><Download size={12} />{batchTotal > 0 ? `正在批量更新 (${batchTotal - batchQueue.length}/${batchTotal})…` : `一键更新全部 (${updatableInstalls.length})`}</button>
              )}
            </div>
          )}
          {state.updatesError && <p className="form-error skill-store-error">更新检查：{state.updatesError}</p>}
          {state.listError && <p className="form-error skill-store-error">{state.listError}</p>}
          {state.topError && <p className="form-error skill-store-error">热门榜：{state.topError}</p>}
          <div className="skill-store-pager" data-control="skill-store-page">
            <button className="secondary-button compact-button" type="button" disabled={page <= 1 || state.listLoading} onClick={() => { const next = page - 1; setPage(next); fetchList({ page: next }); }}>上一页</button>
            <small>第 {page} / {pageCount} 页</small>
            <button className="secondary-button compact-button" type="button" disabled={page >= pageCount || state.listLoading} onClick={() => { const next = page + 1; setPage(next); fetchList({ page: next }); }}>下一页</button>
          </div>
        </div>
      </section>

      {showTop && state.topSkills.length > 0 && <section className="resource-card" aria-label="热门 Top 50">
        <div className="resource-card-head">
          <span className="resource-card-title"><Download size={14} /><strong>热门 Top 50</strong></span>
          <small>{state.topLoading ? "加载中…" : "按下载量排序"}</small>
        </div>
        <div className="resource-card-body">
          <div className="skill-store-grid">
            {state.topSkills.map((skill) => <SkillCard key={`top-${skill.slug}`} skill={skill} scope={scope} installs={context.installs} categories={context.categories} updatable={updatableSlugSet.has(skill.slug)} onOpen={openDetail} />)}
          </div>
        </div>
      </section>}

      <section className="resource-card" aria-label="技能列表">
        <div className="resource-card-head">
          <span className="resource-card-title"><Search size={14} /><strong>{state.listLoading ? "正在加载…" : filterMode === "updatable" ? "可更新技能" : filterMode === "installed" ? "已安装技能" : "搜索结果"}</strong></span>
          <small>{sourceLabel(source)}</small>
        </div>
        <div className="resource-card-body">
          {!state.listLoading && visibleListSkills.length === 0 && !state.listError
            ? <p className="resource-empty">{filterMode === "updatable" ? "当前作用域下所有已安装技能都是最新版本。" : filterMode === "installed" ? "当前页没有已安装的技能。" : emptyHint}</p>
            : (
              <div className="skill-store-grid">
                {visibleListSkills.map((skill) => <SkillCard key={skill.slug} skill={skill} scope={scope} installs={context.installs} categories={context.categories} updatable={updatableSlugSet.has(skill.slug)} onOpen={openDetail} />)}
              </div>
            )}
        </div>
      </section>

      {state.lastInstall && (
        <div className={`skill-store-result skill-store-result-banner${state.lastInstall.ok ? " ok" : " error"}`} role="status">
          <span className="skill-store-result-copy">
            {state.lastInstall.ok ? "✓" : "✕"} {state.lastInstall.ok ? state.lastInstall.message : `${state.lastInstall.slug ? `${state.lastInstall.slug}：` : ""}${state.lastInstall.message}`}
            {state.lastInstall.installDir && <em> · {state.lastInstall.installDir}</em>}
            {!state.lastInstall.ok && state.lastInstall.kind === "install" && state.lastInstall.message.includes("手工放置或非本商店安装") && state.detail && state.detail.slug === state.lastInstall.slug && (
              <>
                {" "}
                <button
                  type="button"
                  className="skill-store-inline-btn"
                  onClick={() => setPendingInstall({ skill: state.detail!, keepBackup: true })}
                >确认覆盖（自动备份原目录）</button>
              </>
            )}
          </span>
          <button
            type="button"
            className="icon-button skill-store-result-close"
            aria-label="关闭提示"
            title="关闭提示"
            onClick={() => patch({ lastInstall: undefined })}
          ><X size={13} /></button>
        </div>
      )}

      {openSlug && (
        <div className="skill-store-detail" role="dialog" aria-label="技能详情">
          <header className="skill-store-detail-head">
            <strong>{state.detail?.name ?? openSlug}</strong>
            <button className="icon-button" type="button" data-control="skill-store-close-detail" aria-label="关闭详情" onClick={() => { setOpenSlug(undefined); setPendingInstall(undefined); patch({ detail: undefined, detailReadme: undefined, detailError: undefined, detailDiff: undefined, detailDiffError: undefined }); }}><X size={14} /></button>
          </header>
          <div className="skill-store-detail-body">
            {state.detailLoading && <p className="resource-empty">正在读取详情…</p>}
            {state.detailError && <p className="form-error skill-store-error">{state.detailError}</p>}
            {state.detail && (
              <>
                <p className="skill-store-detail-summary">{state.detail.descriptionZh ?? state.detail.description}</p>
                <dl className="skill-store-facts">
                  <dt>来源</dt><dd>{state.detail.publisherName ?? state.detail.author ?? state.detail.ownerName ?? sourceLabel(source)}{state.detail.canonicalName ? ` · ${state.detail.canonicalName}` : ""}</dd>
                  <dt>版本</dt><dd>{detailLatestVersion ?? "—"}{state.detail.latestVersion?.changelog ? ` · ${state.detail.latestVersion.changelog}` : state.detail.latestChangelog ? ` · ${state.detail.latestChangelog}` : ""}</dd>
                  <dt>文件</dt><dd>{state.detailFiles.length} 个 · {formatBytes(state.detailTotalBytes)}{state.detailFiles.some((file) => file.size > 1024 * 1024) ? " · 含超过 1MB 的大文件，面板不支持安装" : ""}</dd>
                  <dt>分类</dt><dd>{categoryLabel(context.categories, state.detail.category) ?? "—"}</dd>
                  <dt>风险</dt><dd>{state.detail.requiresApiKey ? "需要 API Key（安装后另配密钥）" : "无额外 API Key 要求"}{state.detail.securityStatusText ? ` · ${state.detail.securityStatusText}` : ""}</dd>
                  <dt>安装态</dt><dd>{detailInstall ? `已安装（v${detailInstall.version}，${detailInstall.scope === "project" ? "当前项目" : "用户全局"}）${detailHasUpdate ? " · 有更新" : ""}${detailInstall.locallyModified ? " · 检测到本地修改" : ""}` : "未安装"}</dd>
                </dl>
                {detailInstall?.locallyModified && (
                  <p className="skill-store-warn-note">检测到当前本地目录相对安装版本已有修改；覆盖升级时将自动把旧目录保留为 <code>{state.detail.slug}.bak-&lt;时间戳&gt;</code>，避免本地改动丢失。</p>
                )}
                {otherInstallOfDetail && (
                  <div className="skill-store-result error skill-store-source-switch">
                    <span>同名目录已由「{sourceLabel(otherInstallOfDetail.sourceId ?? "public")}」安装（v{otherInstallOfDetail.version}）。</span>
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      disabled={Boolean(state.installing)}
                      onClick={() => setPendingInstall({ skill: state.detail!, allowSourceSwitch: true, keepBackup: true })}
                    >切换来源并覆盖</button>
                  </div>
                )}
                {source === "intranet" && detailHasUpdate && detailInstall && detailLatestVersion && (
                  <div>
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      disabled={state.detailDiffLoading}
                      onClick={() => requestDiff(state.detail!.slug, detailInstall.version, detailLatestVersion)}
                    >{state.detailDiffLoading ? "正在对比变更…" : `查看 v${detailInstall.version} → v${detailLatestVersion} 文件差异`}</button>
                  </div>
                )}
                {state.detailDiffError && <p className="form-error skill-store-error">{state.detailDiffError}</p>}
                {state.detailDiff && state.detailDiff.slug === state.detail.slug && (
                  <div className="skill-store-diff-box">
                    <div className="skill-store-diff-head">
                      <strong>差异：v{state.detailDiff.fromVersion} → v{state.detailDiff.toVersion}</strong>
                      <small>+{state.detailDiff.added} 新增 · ~{state.detailDiff.modified} 修改 · -{state.detailDiff.removed} 删除 · {state.detailDiff.unchanged} 未变</small>
                    </div>
                    {state.detailDiff.files.length === 0 ? (
                      <small>两个版本的文件内容完全一致。</small>
                    ) : (
                      <ul className="skill-store-diff-list">
                        {state.detailDiff.files.slice(0, 40).map((file) => (
                          <li key={`${file.status}:${file.path}`}>
                            <span className={`skill-store-diff-tag ${file.status}`}>{file.status === "added" ? "新增" : file.status === "removed" ? "删除" : "修改"}</span>
                            <code>{file.path}</code>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
                {state.detailVersions.length > 1 && (
                  <details className="skill-store-versions">
                    <summary>历史版本（{state.detailVersions.length}）</summary>
                    <ul>
                      {state.detailVersions.slice(0, 12).map((ver, index) => (
                        <li key={ver.version} className="skill-store-version-row">
                          <span className="skill-store-version-copy">
                            <strong>v{ver.version}</strong>
                            {detailInstall?.version === ver.version ? "（当前已装）" : ""}
                            {ver.changelog ? ` · ${ver.changelog}` : ""}
                          </span>
                          {source === "intranet" && index < state.detailVersions.length - 1 && (
                            <button
                              type="button"
                              className="skill-store-inline-btn"
                              disabled={state.detailDiffLoading}
                              onClick={() => requestDiff(state.detail!.slug, state.detailVersions[index + 1]?.version, ver.version)}
                            >看差异</button>
                          )}
                          {detailInstall?.version !== ver.version && (
                            <button
                              type="button"
                              className="skill-store-inline-btn"
                              disabled={Boolean(state.installing)}
                              onClick={() => setPendingInstall({ skill: state.detail!, version: ver.version })}
                            >装此版本</button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <details className="skill-store-files">
                  <summary>文件清单（{state.detailFiles.length}）</summary>
                  <ul>
                    {state.detailFiles.slice(0, 80).map((file) => <li key={file.path}><code>{file.path}</code><span>{formatBytes(file.size)}</span></li>)}
                  </ul>
                  {state.detailFiles.length > 80 && <small>仅显示前 80 个文件…</small>}
                </details>
                {state.detailReadme && (
                  <details className="skill-store-readme">
                    <summary>SKILL.md 预览</summary>
                    <pre>{state.detailReadme.slice(0, 6000)}</pre>
                  </details>
                )}
                {pendingInstall ? (
                  <div className="skill-store-confirm" role="group" aria-label="安装确认">
                    <p><strong>{pendingInstall.allowSourceSwitch ? `确认切换来源并覆盖 ${pendingInstall.skill.name}` : `确认${installActionLabel(pendingInstall.version)} ${pendingInstall.skill.name}`}</strong></p>
                    <ul>
                      <li>来源：{state.detail.publisherName ?? state.detail.author ?? state.detail.ownerName ?? sourceLabel(source)}{state.detail.canonicalName ? `（${state.detail.canonicalName}）` : ""}</li>
                      <li>版本：{detailInstall ? `v${detailInstall.version} → v${pendingInstall.version ?? detailLatestVersion ?? "—"}` : `v${pendingInstall.version ?? detailLatestVersion ?? "—"}`}</li>
                      <li>文件：{state.detailFiles.length} 个 · 合计 {formatBytes(state.detailTotalBytes)}</li>
                      <li>作用域：{scope === "project" ? "仅当前项目 .pidesktop-skills/" : "用户全局 pidesktop-skills/"}</li>
                      {(detailInstall?.locallyModified || pendingInstall.keepBackup || pendingInstall.allowSourceSwitch) && (
                        <li>备份：将保留旧目录为 <code>{state.detail.slug}.bak-&lt;时间戳&gt;</code></li>
                      )}
                      <li>风险：{state.detail.requiresApiKey ? "需要 API Key" : "无需 API Key"}；安装只落盘，不执行包内代码</li>
                    </ul>
                    <div className="skill-store-confirm-actions">
                      <button className="secondary-button compact-button" type="button" onClick={() => setPendingInstall(undefined)}>取消</button>
                      <button
                        className="primary-button compact-button"
                        type="button"
                        data-control="skill-store-confirm-install"
                        disabled={Boolean(state.installing)}
                        onClick={() => {
                          sendInstall(pendingInstall.skill, Boolean(detailInstall || pendingInstall.allowSourceSwitch || pendingInstall.keepBackup), {
                            ...(pendingInstall.version ? { version: pendingInstall.version } : {}),
                            ...(pendingInstall.allowSourceSwitch ? { allowSourceSwitch: true } : {}),
                            ...(pendingInstall.keepBackup ? { keepBackup: true } : {})
                          });
                          setPendingInstall(undefined);
                        }}
                      >{state.installing ? "安装中…" : pendingInstall.allowSourceSwitch ? "确认切换并覆盖" : detailInstall ? (detailHasUpdate && !pendingInstall.version ? "确认升级" : "确认覆盖") : "确认安装"}</button>
                    </div>
                  </div>
                ) : (
                  <div className="skill-store-detail-actions">
                    <button
                      className="primary-button compact-button"
                      type="button"
                      data-control="skill-store-install"
                      disabled={Boolean(state.installing)}
                      onClick={() => setPendingInstall({ skill: state.detail!, ...(otherInstallOfDetail ? { allowSourceSwitch: true, keepBackup: true } : {}) })}
                    ><Download size={13} />{state.installing ? `正在安装 ${state.installing.slug}…` : installActionLabel()}</button>
                    {detailInstall && (
                      <button
                        className="secondary-button compact-button skill-store-uninstall"
                        type="button"
                        data-control="skill-store-uninstall"
                        disabled={Boolean(state.installing)}
                        onClick={() => {
                          if (!window.confirm(`卸载 ${detailInstall.slug}（${detailInstall.scope === "project" ? "当前项目" : "用户全局"}）？只删除本商店安装的目录，其他同名技能不受影响。`)) return;
                          const requestId = newStoreRequestId();
                          patch({ installing: { requestId, slug: detailInstall.slug }, lastInstall: undefined });
                          void window.piDesktop.send({ type: "skill-store.uninstall", requestId, source, slug: detailInstall.slug, scope: detailInstall.scope } satisfies RuntimeCommand);
                        }}
                      ><Trash2 size={13} />卸载</button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** 技能卡片（网格单元）；按当前选中的 scope 精确匹配安装态与更新态。 */
function SkillCard({
  skill,
  scope,
  installs,
  categories,
  updatable,
  onOpen
}: {
  skill: SkillStoreSkill;
  scope: "global" | "project";
  installs: SkillStoreInstallSummary[];
  categories: SkillStoreCategory[];
  updatable: boolean;
  onOpen: (skill: SkillStoreSkill) => void;
}): ReactNode {
  const installedInScope = installs.find((record) => record.slug === skill.slug && record.scope === scope);
  const installedElsewhere = !installedInScope ? installs.find((record) => record.slug === skill.slug) : undefined;
  const hasUpdate = Boolean(installedInScope && (updatable || (skill.version && installedInScope.version !== skill.version)));
  return (
    <button type="button" className="skill-store-card" data-control="skill-store-open" data-skill-slug={skill.slug} onClick={() => onOpen(skill)}>
      <span className="skill-store-card-icon">
        {skill.iconUrl ? <img src={skill.iconUrl} alt="" loading="lazy" onError={(event) => { (event.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} /> : <span className="skill-store-card-icon-fallback">{skill.name.slice(0, 1)}</span>}
      </span>
      <span className="skill-store-card-main">
        <span className="skill-store-card-title">
          <strong>{skill.pinned ? "★ " : ""}{skill.name}</strong>
          {installedInScope && <em className={`skill-store-badge${hasUpdate ? " update" : ""}`}>{hasUpdate ? "有更新" : "已安装"}</em>}
          {!installedInScope && installedElsewhere && <em className="skill-store-badge">{installedElsewhere.scope === "project" ? "项目已装" : "全局已装"}</em>}
          {installedInScope?.locallyModified && <em className="skill-store-badge risk">本地已改</em>}
          {skill.requiresApiKey && <em className="skill-store-badge risk">需要 API Key</em>}
          {skill.pricingType === "paid" && <em className="skill-store-badge risk">付费</em>}
        </span>
        <span className="skill-store-card-desc">{skill.descriptionZh ?? skill.description ?? "无描述"}</span>
        <span className="skill-store-card-meta">
          {skill.author ?? skill.ownerName ? `${skill.author ?? skill.ownerName} · ` : ""}{skill.category ? `${categoryLabel(categories, skill.category)} · ` : ""}{skill.version ? `v${skill.version} · ` : ""}{skill.downloads > 0 ? `下载 ${formatCount(skill.downloads)} · ` : ""}{skill.stars > 0 ? `收藏 ${formatCount(skill.stars)}` : ""}
        </span>
      </span>
    </button>
  );
}
