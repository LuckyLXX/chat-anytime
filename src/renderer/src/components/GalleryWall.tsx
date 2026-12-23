import { AppWindow, Cat, Database, ExternalLink, FolderOpen, FolderSearch, GitFork, Hammer, LayoutGrid, Loader2, Package, PackagePlus, PanelRight, Pencil, Pin, Play, Plus, Search, Server, Share2, Sparkles, Store, Tag, Trash2, Upload, X } from "lucide-react";
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react";
import { GALLERY_CAPABILITY_LABELS, GALLERY_KIND_LABELS, GALLERY_PANEL_MODE_LABELS, galleryPanelServiceRunError, galleryServiceLive, galleryServiceOwnership, isManagedGalleryApp, panelMode, workspaceLabel, type GalleryApp, type GalleryKind, type GalleryServiceRecord } from "../../../shared/gallery";
import type { GalleryImportInspectResult } from "../../../shared/gallery-package";
import { GalleryServiceBadge, GalleryServicesBoard } from "./GalleryServicesBoard";
import { GalleryMarketPane } from "./GalleryMarketPane";
import { GallerySetupDialog } from "./GalleryPackageDialogs";
import { workspaceKey } from "../lib/session-groups";

/**
 * 作品墙：空会话主区域里的作品卡片网格（landing 的替代内容）。
 *
 * 它是「AI 做完的东西」的可见形态：缩略图 + 标题 + 类型 + 入口路径 + 运行/继续开发。
 * 空清单时退回原「今天想开发什么？」文案 + 一句引导，保持既有空态语义。
 *
 * 顶部还有一块「运行中的服务」看板（2026-11-12）：服务型作品的进程跑在主进程后台，
 * 那之后它不占任何标签页，这里就是它唯一的出口（看日志 / 停止 / 重启 / 打开页面）。
 * 清单为空时看板也照常显示——作品被删掉之后那个进程还在跑，不能让它变成隐形进程。
 *
 * 缩略图在全局 agentDir（工作区外），所以经 galleryThumb IPC 拿 data URL；
 * 按文件名缓存，同一张图不会反复传输。
 */

interface GalleryWallProps {
  apps: GalleryApp[];
  /** 当前工作区（用于缩短展示路径与标记「不在当前工作区」）。 */
  workspace?: string;
  /**
   * 弹窗内渲染：隐藏自己的「作品墙」标题与计数（容器头部已经有），只留
   * 「登记新作品」动作，避免同屏出现两个同名标题。
   */
  embedded?: boolean;
  onRun(app: GalleryApp): void;
  /** 窗口型面板：以独立浮窗打开（不占用右侧预览栏）。 */
  onRunFloating?(app: GalleryApp): void;
  /** 当前工作区已钉选的微应用 id 集合。 */
  pinnedAppIds?: ReadonlySet<string>;
  onDevelop(app: GalleryApp): void;
  onPublish(): void;
  onRemove(app: GalleryApp): void;
  /** 在系统文件管理器中定位作品入口（文件选中 / 目录进入）。 */
  onReveal(app: GalleryApp): void;
  /** 「数据…」：面板作品的持久化数据在哪里、占多少、怎么清（仅 panel 显示入口）。 */
  onData(app: GalleryApp): void;
  /** 编辑作品信息（标题/说明/标签/封面/服务或面板配置）。 */
  onEdit?(app: GalleryApp): void;
  /** 置顶 / 取消置顶（更新 order）。 */
  onTogglePin?(app: GalleryApp): void;
  /** 分享导出 `.catapp` 作品包。 */
  onShare?(app: GalleryApp): void;
  /** 导入 `.catapp` 作品包（不传路径弹系统选择框，传路径直接预检，供拖拽导入复用）。 */
  onImportPackage?(packagePath?: string): void;
  /** 将托管或内置作品派生复制到用户指定工作区以便二次开发。 */
  onFork?(app: GalleryApp): void;
  /** 作品市场下载并完成安全预检后回调，弹出统一导入确认弹窗。 */
  onMarketPreparedInstall?(inspect: GalleryImportInspectResult, marketBaseUrl: string): void;
  /** 初始激活页签（默认 mine）。 */
  initialTab?: "mine" | "market";
  /** 正在启动中的作品 id 集合（给运行按钮展示加载态）。 */
  startingAppIds?: ReadonlySet<string>;
  /** 后台服务看板的数据与动作（进程在主进程里，这里是唯一可见入口）。 */
  services: GalleryServiceRecord[];
  onOpenServicePage(service: GalleryServiceRecord): void;
  onStopService(service: GalleryServiceRecord): void;
  onRestartService(service: GalleryServiceRecord): void;
  onStopAllServices?(): void;
}

const MAX_THUMB_CACHE = 120;
const thumbCache = new Map<string, string>();

function getCachedThumb(key: string): string | undefined {
  const hit = thumbCache.get(key);
  if (!hit) return undefined;
  // LRU 触碰：把命中的挪到尾部，避免常用封面被淘汰。
  thumbCache.delete(key);
  thumbCache.set(key, hit);
  return hit;
}

function setCachedThumb(key: string, value: string): void {
  if (thumbCache.has(key)) thumbCache.delete(key);
  thumbCache.set(key, value);
  while (thumbCache.size > MAX_THUMB_CACHE) {
    const oldest = thumbCache.keys().next().value;
    if (!oldest) break;
    thumbCache.delete(oldest);
  }
}

type GalleryKindFilter = "all" | GalleryKind | "running";
type GallerySortMode = "default" | "lastRun" | "updated" | "title";

function compact(entry: string): string {
  if (entry === ".") return "（工作区根目录）";
  const parts = entry.split("/");
  return parts.length <= 2 ? entry : `…/${parts.slice(-2).join("/")}`;
}

/** 缩略图异步拉取 + 进程内有界 LRU 缓存（文件名即缓存键，同图不重复传）。 */
function useThumb(app: GalleryApp): string | undefined {
  const [src, setSrc] = useState<string | undefined>(() => (app.thumb ? getCachedThumb(app.thumb) : undefined));
  useEffect(() => {
    if (!app.thumb) {
      setSrc(undefined);
      return;
    }
    const cached = getCachedThumb(app.thumb);
    if (cached) {
      setSrc(cached);
      return;
    }
    let cancelled = false;
    void window.piDesktop.galleryThumb(app.thumb)
      .then((data) => {
        if (cancelled || !data) return;
        setCachedThumb(app.thumb!, data);
        setSrc(data);
      })
      .catch(() => {
        // 缩略图缺失不是错误：卡片降级为类型图标。
      });
    return () => { cancelled = true; };
  }, [app.thumb]);
  return src;
}

/**
 * 面板本地服务的卡片标记（2026-11-16）。
 *
 * 口径要点：`command` + `url` 成对只说明「平台**可以**托管」——运行时**先探活**：
 * 地址已可达就是外部服务（可能是用户手工起的/上次留下的），平台不接管、关窗也不停；
 * 只有平台自己 spawn 的那个才随面板关窗停止。所以标记写「已配置」，不写「平台托管」。
 * 缺一项是**配置错误**：平台不猜你想怎么跑，运行会被阻止，必须重新发布补齐。
 *
 * 状态判定复用 shared 的 galleryServiceOwnership（唯一事实源，与运行分流同一套判据），
 * 缺项错误复用 galleryPanelServiceRunError（与「运行」时弹出的原因同一句话）——卡片、
 * 看板、发布回执、继续开发文本必须用同一组状态词（计划 4.6.7），否则「已运行」会同时
 * 表示 spawn 成功、端口就绪与外部复用三种不同的事实。
 */
function panelServiceTag(app: GalleryApp): { label: string; title: string } | undefined {
  if (app.kind !== "panel") return undefined;
  const ownership = galleryServiceOwnership(app);
  if (ownership === "none") return undefined;
  if (ownership === "misconfigured") {
    return {
      label: app.command?.trim() ? "本地服务缺探活地址" : "本地服务缺启动命令",
      title: `运行会被阻止：${galleryPanelServiceRunError(app)}`
    };
  }
  const command = app.command?.trim();
  const url = app.url?.trim();
  return {
    label: "本地服务 · 已配置",
    title: `本地服务已配置（command + url）：运行时会先探活 ${url}——已可达就复用它（外部服务：平台不启动、不接管，关窗也不会停）；不可达才在入口所在目录执行「${command}」由平台起服务，探活通过再开窗；关闭面板时只停止平台实际启动的那个进程。`
  };
}

function GalleryCard({ app, workspace, runningServices, starting, activeTag, onSelectTag, onRun, onRunFloating, pinnedAppIds, onDevelop, onReveal, onRemove, onData, onEdit, onTogglePin, onShare, onFork, onSetup }: {
  app: GalleryApp;
  runningServices: number;
  starting: boolean;
  activeTag?: string;
  onSelectTag(tag: string): void;
  onSetup?(app: GalleryApp): void;
} & Omit<GalleryWallProps, "apps" | "onPublish" | "onImportPackage" | "onMarketPreparedInstall" | "initialTab" | "services" | "onOpenServicePage" | "onStopService" | "onRestartService" | "onStopAllServices" | "startingAppIds">): ReactNode {
  const thumb = useThumb(app);
  const isBuiltin = app.builtin === true;
  const isManaged = isManagedGalleryApp(app);
  // 作品清单全局跨工作区：卡片必须自己说明「它在哪」，否则跨工作区的作品
  // 只能靠悬停看全路径（2026-10-28 用户「找不到源文件在哪个工作区」）。
  // 随包内置与平台托管作品不属于某个特定用户工作区，不标「不在当前工作区」。
  const elsewhere = !isBuiltin && !isManaged && Boolean(workspace) && workspaceKey(workspace!) !== workspaceKey(app.workspace);
  const pinned = !isBuiltin && app.order !== undefined;
  /** 本地服务标记：成对 = 已配置（运行时先探活）；缺一项 = 配置不完整（运行会被拦住）。 */
  const serviceTag = panelServiceTag(app);
  // 「运行」语义（2026-11-16）：panel 会 reload 到最新入口页（窗口已开着也重载后前置），
  // server 则先确保后台服务就绪——两种事实不同，标题里分开说，不共用「已运行」这个词。
  const runTitle = app.kind === "panel"
    ? `运行「${app.title}」（窗口已开着会重新加载最新页面）`
    : `运行「${app.title}」`;
  const tags = app.tags ?? [];
  const sourceBadgeText = isManaged
    ? `${app.source === "market" ? "市场" : "已导入"}${app.package?.version ? ` · v${app.package.version}` : ""}`
    : undefined;
  return (
    <div className={`gallery-card${pinned ? " is-pinned" : ""}${isBuiltin ? " is-builtin" : ""}${isManaged ? " is-managed" : ""}`} data-gallery-id={app.id}>
      <button type="button" className="gallery-card-thumb" data-control="gallery-run" title={runTitle} onClick={() => onRun(app)}>
        {thumb
          ? <img src={thumb} alt="" />
          : <span className="gallery-card-placeholder">{app.kind === "server" ? <Server size={22} /> : app.kind === "panel" ? (panelMode(app.panel) === "pet" ? <Cat size={22} /> : panelMode(app.panel) === "drawer" ? <PanelRight size={22} /> : <AppWindow size={22} />) : <LayoutGrid size={22} />}</span>}
        {pinned && <span className="gallery-card-pin-badge" title="已置顶"><Pin size={10} /></span>}
        {isBuiltin && <span className="gallery-card-builtin-badge" title="随 ChatAnyTime 内置分发">内置</span>}
        {sourceBadgeText && <span className="gallery-card-source-badge" title={app.source === "market" ? `来自作品市场（${app.package?.marketBaseUrl ?? ""}）` : "从 .catapp 作品包导入并由平台托管"}>{sourceBadgeText}</span>}
        <span className="gallery-card-badge">{app.kind === "panel" && panelMode(app.panel) !== "window" ? `面板 · ${GALLERY_PANEL_MODE_LABELS[panelMode(app.panel)]}` : GALLERY_KIND_LABELS[app.kind]}</span>
      </button>
      <div className="gallery-card-body">
        <div className="gallery-card-title-row">
          <strong className="gallery-card-title" title={app.title}>{app.title}</strong>
          {!isBuiltin && (
            <div className="gallery-card-head-tools">
              {onShare && (
                <button
                  type="button"
                  className="gallery-card-edit"
                  title={`分享「${app.title}」（导出 .catapp 作品包）`}
                  aria-label={`分享 ${app.title}`}
                  onClick={() => onShare(app)}
                >
                  <Share2 size={12} />
                </button>
              )}
              {onTogglePin && (
                <button
                  type="button"
                  className={`gallery-card-pin${pinned ? " is-active" : ""}`}
                  title={pinned ? "取消置顶" : "置顶作品"}
                  aria-label={pinned ? `取消置顶 ${app.title}` : `置顶 ${app.title}`}
                  onClick={() => onTogglePin(app)}
                >
                  <Pin size={12} />
                </button>
              )}
              {onEdit && (
                <button
                  type="button"
                  className="gallery-card-edit"
                  title={`编辑「${app.title}」的登记信息`}
                  aria-label={`编辑 ${app.title}`}
                  onClick={() => onEdit(app)}
                >
                  <Pencil size={12} />
                </button>
              )}
            </div>
          )}
        </div>
        {app.description && <p className="gallery-card-desc">{app.description}</p>}
        <span className="gallery-card-entry" title={isBuiltin ? `随包内置只读作品 · ${app.entry}` : isManaged ? `平台托管作品 · ${app.workspace}/${app.entry}` : `最终入口（工作区相对）：${app.entry} ｜ 完整路径：${app.workspace}/${app.entry}`}>
          <FolderOpen size={11} />
          <span
            className={`gallery-card-workspace${elsewhere ? " is-other" : ""}${isBuiltin ? " is-builtin" : ""}${isManaged ? " is-managed" : ""}`}
            title={isBuiltin ? "随 ChatAnyTime 安装包内置分发，随版本自动更新" : isManaged ? `平台托管目录：${app.workspace}` : elsewhere ? `作品在另一个工作区（当前：${workspace}）：${app.workspace}` : `工作区：${app.workspace}`}
          >
            {isBuiltin ? "随包内置" : isManaged ? (app.source === "market" ? "市场托管" : "已导入托管") : workspaceLabel(app.workspace)}
          </span>
          <span className="gallery-card-path">{compact(app.entry)}</span>
        </span>
        {tags.length > 0 && (
          <div className="gallery-card-tags">
            {tags.slice(0, 4).map((tag) => (
              <button
                key={tag}
                type="button"
                className={`gallery-card-tag${activeTag === tag ? " is-active" : ""}`}
                title={activeTag === tag ? `取消按标签「${tag}」筛选` : `按标签「${tag}」筛选`}
                onClick={() => onSelectTag(tag)}
              >
                #{tag}
              </button>
            ))}
            {tags.length > 4 && <span className="gallery-card-tag-more">+{tags.length - 4}</span>}
          </div>
        )}
        {/* 这个作品此刻有没有服务在后台跑（2026-11-12）：运行中的服务不再占标签页，
            卡片是用户执行「运行」的地方，所以它必须能回答「我点过之后现在什么状态」。 */}
        <GalleryServiceBadge count={runningServices} />
        {/* 带本地服务的面板（2026-10-11）：纯展示标记，刻意不带 data-control——
            它是说明，不是开关，不该进主题钩子契约。文案口径见 panelServiceTag。 */}
        {serviceTag && (
          <span className="gallery-card-service" title={serviceTag.title}>
            <Server size={11} />{serviceTag.label}
          </span>
        )}
        {app.kind === "panel" && app.capabilities && app.capabilities.length > 0 && (
          <span
            className="gallery-card-cap"
            title={`已授权平台底座能力：${app.capabilities.map((cap) => `${GALLERY_CAPABILITY_LABELS[cap]}（${cap}）`).join("、")}；可在编辑中随时开关`}
          >
            <Sparkles size={10} />底座能力 · {app.capabilities.map((cap) => GALLERY_CAPABILITY_LABELS[cap]).join(" / ")}
          </span>
        )}
        {isManaged && app.package?.setup?.command && (app.package.setupStatus === "failed" || app.package.setupStatus === "skipped") && (
          <span
            className={`gallery-card-setup-badge${app.package.setupStatus === "failed" ? " is-failed" : ""}`}
            title={app.package.setupStatus === "failed" ? (app.package.setupError || "上次依赖安装失败，点击「依赖」可查看日志并重试") : "导入时已跳过依赖安装，点击「依赖」可手动安装"}
          >
            <Package size={10} />{app.package.setupStatus === "failed" ? "依赖安装失败" : "尚未安装依赖"}
          </span>
        )}
        <div className="gallery-card-actions">
          <button type="button" className="primary-button" data-control="gallery-run" title={runTitle} disabled={starting} onClick={() => onRun(app)}>
            {starting ? <><Loader2 size={13} className="spinning" />启动中…</> : <><Play size={13} />{app.kind === "panel" ? "运行 / 重新加载" : "运行"}</>}
          </button>
          {app.kind === "panel" && panelMode(app.panel) === "window" && onRunFloating && (
            <button
              type="button"
              className="gallery-card-float"
              title={`以独立窗口运行「${app.title}」`}
              aria-label={`以独立窗口运行 ${app.title}`}
              onClick={() => onRunFloating(app)}
            >
              <ExternalLink size={13} />
            </button>
          )}
          {pinnedAppIds?.has(app.id) && (
            <span className="gallery-card-ws-pin-tag" title="已钉选到当前工作区"><Pin size={10} />已钉选</span>
          )}
          {!isBuiltin && !isManaged && (
            <button type="button" data-control="gallery-develop" onClick={() => onDevelop(app)}><Hammer size={13} />继续开发</button>
          )}
          {(isManaged || isBuiltin) && onFork && (
            <button type="button" title="复制到自定义工作目录转为本地作品，方便用 AI 二次开发" onClick={() => onFork(app)}><GitFork size={13} />派生</button>
          )}
          {isManaged && app.package?.setup?.command && onSetup && (
            <button type="button" title={`安装或重装作品依赖（${app.package.setup.command}）`} onClick={() => onSetup(app)}><Package size={13} />依赖</button>
          )}
          {/* 数据入口只给面板：file / server 作品的存储不在作品自己的 origin 上（每次运行都是另一个端口）。 */}
          {!isBuiltin && app.kind === "panel" && (
            <button type="button" className="gallery-card-data" data-control="gallery-data" title={`「${app.title}」的持久化数据`} onClick={() => onData(app)}><Database size={13} />数据…</button>
          )}
          <button type="button" className="gallery-card-reveal" data-control="gallery-reveal" title={`在资源管理器中打开「${app.title}」所在位置`} aria-label={`打开 ${app.title} 所在文件夹`} onClick={() => onReveal(app)}><FolderSearch size={13} /></button>
          {!isBuiltin && (
            <button type="button" className="gallery-card-remove" data-control="gallery-remove" title={isManaged ? "卸载该托管作品" : "从作品墙移除"} aria-label={`移除 ${app.title}`} onClick={() => onRemove(app)}><Trash2 size={13} /></button>
          )}
        </div>
      </div>
    </div>
  );
}

export function GalleryWall({ apps, workspace, embedded = false, services, startingAppIds, onRun, onRunFloating, pinnedAppIds, onDevelop, onPublish, onRemove, onReveal, onData, onEdit, onTogglePin, onShare, onImportPackage, onFork, onMarketPreparedInstall, initialTab = "mine", onOpenServicePage, onStopService, onRestartService, onStopAllServices }: GalleryWallProps): ReactNode {
  const [activeTab, setActiveTab] = useState<"mine" | "market">(initialTab);
  const [draggingPackage, setDraggingPackage] = useState(false);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<GalleryKindFilter>("all");
  const [currentWorkspaceOnly, setCurrentWorkspaceOnly] = useState(false);
  const [sortMode, setSortMode] = useState<GallerySortMode>("default");
  const [selectedTag, setSelectedTag] = useState<string>();
  const [setupTarget, setSetupTarget] = useState<GalleryApp>();

  const liveCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const service of services) {
      if (!galleryServiceLive(service)) continue;
      map.set(service.appId, (map.get(service.appId) ?? 0) + 1);
    }
    return map;
  }, [services]);

  const hasOtherWorkspaceApps = useMemo(() => {
    if (!workspace) return false;
    const currentKey = workspaceKey(workspace);
    return apps.some((app) => !app.builtin && !isManagedGalleryApp(app) && workspaceKey(app.workspace) !== currentKey);
  }, [apps, workspace]);

  const hasLiveApps = useMemo(() => apps.some((app) => (liveCounts.get(app.id) ?? 0) > 0), [apps, liveCounts]);

  const filteredApps = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const currentKey = workspace ? workspaceKey(workspace) : undefined;
    const matched = apps.filter((app) => {
      if (kindFilter === "running") {
        if ((liveCounts.get(app.id) ?? 0) <= 0) return false;
      } else if (kindFilter !== "all" && app.kind !== kindFilter) {
        return false;
      }
      if (currentWorkspaceOnly && currentKey && (app.builtin || isManagedGalleryApp(app) || workspaceKey(app.workspace) !== currentKey)) return false;
      if (selectedTag && !(app.tags ?? []).includes(selectedTag)) return false;
      if (!needle) return true;
      const haystack = [
        app.title,
        app.description ?? "",
        app.entry,
        app.package?.slug ?? "",
        app.package?.author ?? "",
        workspaceLabel(app.workspace),
        ...(app.tags ?? [])
      ].join(" ").toLowerCase();
      return haystack.includes(needle);
    });
    if (sortMode === "default") return matched;
    return [...matched].sort((left, right) => {
      // 置顶（order）在非标题排序下也保持靠前，除非用户显式按名称排。
      if (sortMode !== "title") {
        const leftPinned = left.order !== undefined;
        const rightPinned = right.order !== undefined;
        if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
        if (leftPinned && rightPinned && left.order !== right.order) return left.order! - right.order!;
      }
      if (sortMode === "lastRun") {
        const diff = (right.lastRunAt ?? 0) - (left.lastRunAt ?? 0);
        if (diff !== 0) return diff;
        return right.updatedAt - left.updatedAt;
      }
      if (sortMode === "updated") {
        if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;
        return left.id.localeCompare(right.id);
      }
      return left.title.localeCompare(right.title, "zh-CN");
    });
  }, [apps, query, kindFilter, currentWorkspaceOnly, selectedTag, sortMode, workspace, liveCounts]);

  const hasActiveFilters = Boolean(query.trim()) || kindFilter !== "all" || currentWorkspaceOnly || Boolean(selectedTag);
  const resetFilters = (): void => {
    setQuery("");
    setKindFilter("all");
    setCurrentWorkspaceOnly(false);
    setSelectedTag(undefined);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!onImportPackage || activeTab !== "mine") return;
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (!types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!draggingPackage) setDraggingPackage(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (!draggingPackage) return;
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDraggingPackage(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (!onImportPackage || activeTab !== "mine") return;
    setDraggingPackage(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    const candidate = files.find((file) => /\.(?:catapp|zip)$/iu.test(file.name));
    if (!candidate) return;
    event.preventDefault();
    const path = window.piDesktop?.getPathForFile?.(candidate);
    if (path) onImportPackage(path);
  };

  const showMarketTab = Boolean(onMarketPreparedInstall);
  const tabsBar = showMarketTab ? (
    <div className="gallery-wall-tabs" role="tablist" aria-label="作品墙视图切换">
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "mine"}
        className={`gallery-wall-tab${activeTab === "mine" ? " is-active" : ""}`}
        onClick={() => setActiveTab("mine")}
      >
        <LayoutGrid size={13} />我的作品
        <span className="gallery-wall-tab-count">{apps.length}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "market"}
        className={`gallery-wall-tab${activeTab === "market" ? " is-active" : ""}`}
        onClick={() => setActiveTab("market")}
      >
        <Store size={13} />作品市场
      </button>
    </div>
  ) : null;

  const board = (
    <GalleryServicesBoard
      services={services}
      onOpenPage={onOpenServicePage}
      onStop={onStopService}
      onRestart={onRestartService}
      onStopAll={onStopAllServices}
    />
  );
  if (apps.length === 0 && activeTab === "mine") {
    return (
      <div
        className={`empty-conversation gallery-wall-empty${draggingPackage ? " is-drop-active" : ""}`}
        data-pane="landing"
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div className="empty-icon"><Sparkles size={27} /></div>
        <h1>今天想开发什么？</h1>
        <span className="gallery-wall-hint">还没有作品。让 AI 做完一个东西后点「发布」，也可以直接导入别人分享的 <code>.catapp</code> 作品包或去作品市场安装。</span>
        <div className="gallery-empty-actions">
          <button type="button" className="gallery-wall-publish" data-control="gallery-publish" onClick={onPublish}><Plus size={14} />登记已有作品</button>
          {onImportPackage && (
            <button type="button" className="secondary-button" onClick={() => onImportPackage()}><PackagePlus size={14} />导入作品 (.catapp)</button>
          )}
          {showMarketTab && (
            <button type="button" className="secondary-button" onClick={() => setActiveTab("market")}><Store size={14} />逛作品市场</button>
          )}
        </div>
        {board}
      </div>
    );
  }
  const countText = hasActiveFilters
    ? `显示 ${filteredApps.length} / ${apps.length} 个作品 · 点击运行，或让 AI 接着改`
    : `${apps.length} 个作品 · 点击运行，或分享给别人导入`;
  return (
    <div
      className={`gallery-wall${embedded ? " gallery-wall-embedded" : " gallery-wall-landing"}${draggingPackage ? " is-drop-active" : ""}`}
      data-pane="gallery-wall"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {draggingPackage && (
        <div className="gallery-drop-overlay" aria-hidden="true">
          <Upload size={26} />
          <strong>松开鼠标导入 .catapp 作品包</strong>
        </div>
      )}
      {board}
      <header className="gallery-wall-head">
        <div className="gallery-wall-head-left">
          {!embedded && (
            <div>
              <h1>作品墙</h1>
              <span>{activeTab === "market" ? "从自定义作品市场浏览、安装或升级 .catapp 作品" : countText}</span>
            </div>
          )}
          {embedded && activeTab === "mine" && <span className="gallery-wall-count">{countText}</span>}
          {tabsBar}
        </div>
        {activeTab === "mine" && (
          <div className="gallery-wall-head-actions">
            {onImportPackage && (
              <button type="button" className="secondary-button" title="导入本地 .catapp 作品包（也可直接拖入作品墙）" onClick={() => onImportPackage()}>
                <PackagePlus size={14} />导入作品
              </button>
            )}
            <button type="button" className="gallery-wall-publish" data-control="gallery-publish" onClick={onPublish}><Plus size={14} />登记新作品</button>
          </div>
        )}
      </header>

      {activeTab === "market" && onMarketPreparedInstall ? (
        <GalleryMarketPane
          installedApps={apps}
          onPreparedInstall={(inspect, marketBaseUrl) => onMarketPreparedInstall(inspect, marketBaseUrl)}
        />
      ) : (
        <>
          <div className="gallery-wall-toolbar">
            <div className="gallery-search">
              <Search size={13} />
              <input
                type="search"
                value={query}
                placeholder="搜索作品名、说明、标签或路径…"
                aria-label="搜索作品"
                onChange={(event) => setQuery(event.target.value)}
              />
              {query && (
                <button type="button" className="gallery-search-clear" title="清空搜索" aria-label="清空搜索" onClick={() => setQuery("")}>
                  <X size={12} />
                </button>
              )}
            </div>
            <div className="gallery-filters" role="group" aria-label="按类型筛选作品">
              {([
                ["all", "全部"],
                ["file", "网页"],
                ["server", "服务"],
                ["panel", "面板"],
                ...(hasLiveApps ? [["running", "运行中"] as const] : [])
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
              {hasOtherWorkspaceApps && (
                <button
                  type="button"
                  className={`gallery-filter-pill${currentWorkspaceOnly ? " is-active" : ""}`}
                  title={currentWorkspaceOnly ? "显示全部工作区的作品" : "只看当前工作区的作品"}
                  onClick={() => setCurrentWorkspaceOnly((value) => !value)}
                >
                  仅当前工作区
                </button>
              )}
              {selectedTag && (
                <button
                  type="button"
                  className="gallery-filter-pill is-active"
                  title="点击清除标签筛选"
                  onClick={() => setSelectedTag(undefined)}
                >
                  <Tag size={10} />#{selectedTag} <X size={10} />
                </button>
              )}
            </div>
            <select
              className="gallery-sort"
              aria-label="作品排序"
              value={sortMode}
              onChange={(event) => setSortMode(event.target.value as GallerySortMode)}
            >
              <option value="default">默认排序</option>
              <option value="lastRun">最近运行</option>
              <option value="updated">最近更新</option>
              <option value="title">按名称</option>
            </select>
          </div>
          {filteredApps.length === 0 ? (
            <div className="gallery-wall-filter-empty">
              <span>没有符合筛选条件的作品</span>
              <button type="button" className="secondary-button" onClick={resetFilters}>重置筛选</button>
            </div>
          ) : (
            <div className="gallery-wall-grid">
              {filteredApps.map((app) => (
                <GalleryCard
                  key={app.id}
                  app={app}
                  workspace={workspace}
                  runningServices={liveCounts.get(app.id) ?? 0}
                  starting={startingAppIds?.has(app.id) === true}
                  activeTag={selectedTag}
                  onSelectTag={(tag) => setSelectedTag((current) => (current === tag ? undefined : tag))}
                  onRun={onRun}
                  onRunFloating={onRunFloating}
                  pinnedAppIds={pinnedAppIds}
                  onDevelop={onDevelop}
                  onReveal={onReveal}
                  onRemove={onRemove}
                  onData={onData}
                  onEdit={onEdit}
                  onTogglePin={onTogglePin}
                  onShare={onShare}
                  onFork={onFork}
                  onSetup={(target) => setSetupTarget(target)}
                />
              ))}
            </div>
          )}
        </>
      )}
      {setupTarget && (
        <GallerySetupDialog
          app={apps.find((item) => item.id === setupTarget.id) ?? setupTarget}
          onClose={() => setSetupTarget(undefined)}
        />
      )}
    </div>
  );
}
