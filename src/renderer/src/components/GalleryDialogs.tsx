import { Database, FolderOpen, LayoutGrid, Loader2, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { detectHardcodedLocalPaths } from "../../../shared/gallery-command";
import {
  GALLERY_CAPABILITIES,
  GALLERY_CAPABILITY_DESCRIPTIONS,
  GALLERY_CAPABILITY_LABELS,
  GALLERY_KIND_LABELS,
  GALLERY_PANEL_MODE_LABELS,
  PANEL_MAX_HEIGHT,
  PANEL_MAX_WIDTH,
  PANEL_MIN_HEIGHT,
  PANEL_MIN_WIDTH,
  PANEL_MODES,
  galleryPanelServicePairError,
  galleryRunMode,
  isManagedGalleryApp,
  panelEffectiveAlwaysOnTop,
  panelMode as resolvePanelMode,
  type GalleryApp,
  type GalleryCapability,
  type GalleryDataUsage,
  type GalleryDraft,
  type GalleryKind,
  type GalleryPanelEdge,
  type GalleryPanelMode,
  type GalleryPanelOptions,
  type GalleryServiceRecord
} from "../../../shared/gallery";
import type { GalleryImportInspectResult, ModelOption, ThinkingLevel } from "../../../shared/protocol";
import { THINKING_LEVELS, supportedThinkingLevels } from "../../../shared/thinking-levels";
import { GalleryWall } from "./GalleryWall";
import { useOverlayLayer } from "../lib/overlay-layers";

const THINKING_LABELS: Record<ThinkingLevel, string> = {
  off: "关闭",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "很高",
  max: "最高"
};

/** 把逗号/顿号分隔的标签串归一化为去重数组（上限 8 个，与 shared 读侧一致）。 */
function parseTagInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，、\n]/u)) {
    const tag = part.trim().replace(/^#+/u, "");
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * 作品墙弹窗 + 「登记新作品」对话框。
 *
 * 为什么需要弹窗版本：空态 landing 只在「有工作区 + 无消息 + 非生成中」出现，
 * 聊过一句就再也回不去 —— 如果作品墙只挂在那里，历史作品实际不可达。弹窗让
 * 顶栏下拉的「打开作品墙」在任何时刻都能打开同一份内容（同一个 GalleryWall）。
 */

export function GalleryWallDialog({ apps, workspace, services, startingAppIds, pinnedAppIds, onRun, onRunFloating, onDevelop, onRemove, onReveal, onData, onEdit, onTogglePin, onShare, onImportPackage, onFork, onMarketPreparedInstall, onPublish, onOpenServicePage, onStopService, onRestartService, onStopAllServices, onClose }: {
  apps: GalleryApp[];
  workspace?: string;
  /** 后台服务看板（与空态作品墙共用同一个 GalleryWall）。 */
  services: GalleryServiceRecord[];
  startingAppIds?: ReadonlySet<string>;
  pinnedAppIds?: ReadonlySet<string>;
  onRun(app: GalleryApp): void;
  onRunFloating?(app: GalleryApp): void;
  onDevelop(app: GalleryApp): void;
  onRemove(app: GalleryApp): void;
  onReveal(app: GalleryApp): void;
  onData(app: GalleryApp): void;
  onEdit?(app: GalleryApp): void;
  onTogglePin?(app: GalleryApp): void;
  onShare?(app: GalleryApp): void;
  onImportPackage?(packagePath?: string): void;
  onFork?(app: GalleryApp): void;
  onMarketPreparedInstall?(inspect: GalleryImportInspectResult, marketBaseUrl: string): void;
  onPublish(): void;
  onOpenServicePage(service: GalleryServiceRecord): void;
  onStopService(service: GalleryServiceRecord): void;
  onRestartService(service: GalleryServiceRecord): void;
  onStopAllServices?(): void;
  onClose(): void;
}): ReactNode {
  // 全屏弹层登记：预览面板里的内置浏览器是原生 WebContentsView，永远浮在 DOM 之上。
  useOverlayLayer(true);
  return (
    <div className="modal-backdrop gallery-wall-backdrop" onClick={onClose}>
      <div className="gallery-wall-dialog" role="dialog" aria-modal="true" aria-label="作品墙" onClick={(event) => event.stopPropagation()}>
        <header className="gallery-wall-dialog-head">
          <LayoutGrid size={17} />
          <h2>作品墙</h2>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭作品墙" onClick={onClose}><X size={16} /></button>
        </header>
        <div className="gallery-wall-dialog-body">
          <GalleryWall
            apps={apps}
            workspace={workspace}
            embedded
            services={services}
            startingAppIds={startingAppIds}
            pinnedAppIds={pinnedAppIds}
            onRun={onRun}
            onRunFloating={onRunFloating}
            onDevelop={onDevelop}
            onPublish={onPublish}
            onRemove={onRemove}
            onReveal={onReveal}
            onData={onData}
            onEdit={onEdit}
            onTogglePin={onTogglePin}
            onShare={onShare}
            onImportPackage={onImportPackage}
            onFork={onFork}
            onMarketPreparedInstall={onMarketPreparedInstall}
            onOpenServicePage={onOpenServicePage}
            onStopService={onStopService}
            onRestartService={onRestartService}
            onStopAllServices={onStopAllServices}
          />
        </div>
      </div>
    </div>
  );
}

/** 字节数展示：作品数据的量级从 KB 到 GB，统一一位小数就够读。 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/**
 * 「作品数据」对话框（仅面板作品）：数据在哪、占多少、怎么清。
 *
 * 为什么需要它：面板数据落在 Chromium profile 的固定 origin
 * `pidesktop-file://w-<作品>` 里（自 2026-10-10 面板改由自定义协议承载后），
 * 用户看不见也摸不到——没有这个面板，他们只能看着作品目录却找不到数据。
 * 量测由主进程做（复用在开的面板窗口，否则开临时隐藏窗口），量不到就如实说，
 * 不把「未知」画成一个 0。
 */
export function GalleryDataDialog({ app, onClose }: { app: GalleryApp; onClose(): void }): ReactNode {
  const [usage, setUsage] = useState<GalleryDataUsage>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [round, setRound] = useState(0);
  useOverlayLayer(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    void window.piDesktop.galleryDataMeasure(app.id)
      .then((result) => {
        if (cancelled) return;
        setLoading(false);
        if (result.ok) setUsage(result.usage);
        else setError(result.message);
      })
      .catch((reason) => {
        if (cancelled) return;
        setLoading(false);
        setError(reason instanceof Error ? reason.message : "量测失败");
      });
    return () => { cancelled = true; };
  }, [app.id, round]);

  const clear = useCallback((): void => {
    setClearing(true);
    setNotice(undefined);
    void window.piDesktop.galleryDataClear(app.id)
      .then((result) => {
        setClearing(false);
        setConfirming(false);
        if (!result.ok) {
          setNotice(result.message);
          return;
        }
        setNotice("已清空。面板窗口（若开着）已重载。");
        setRound((value) => value + 1);
      })
      .catch((reason) => {
        setClearing(false);
        setNotice(reason instanceof Error ? reason.message : "清空失败");
      });
  }, [app.id]);

  return (
    <div className="modal-backdrop permission-backdrop" onClick={onClose}>
      <div className="gallery-data-dialog" role="dialog" aria-modal="true" aria-label={`${app.title} 的数据`} onClick={(event) => event.stopPropagation()}>
        <header>
          <Database size={17} />
          <h2>作品数据</h2>
          <span className="gallery-data-title" title={app.title}>{app.title}</span>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭作品数据" onClick={onClose}><X size={16} /></button>
        </header>
        <div className="gallery-data-body">
          <p className="gallery-data-hint">
            面板作品的数据存在自己的固定 origin 里（<code>{usage?.origin ?? `pidesktop-file://w-${app.id}`}</code>）：
            没有端口、跨启动不丢、与其他作品互不干扰。它不在工作区目录里，因此只能在这里查看与清理。
          </p>
          {loading && <p className="gallery-data-status"><Loader2 size={14} className="spinning" /> 正在量测…</p>}
          {!loading && error && <p className="gallery-data-status">量测失败：{error}</p>}
          {!loading && usage && (
            <>
              <div className="gallery-data-grid">
                <div><span>localStorage</span><strong>{formatBytes(usage.localStorageBytes)}</strong><em>{usage.keys.length} 项键值</em></div>
                <div><span>IndexedDB / 缓存</span><strong>{usage.storageBytes === undefined ? "—" : formatBytes(usage.storageBytes)}</strong><em>Chromium 估算</em></div>
                <div><span>配额上限</span><strong>{usage.quotaBytes === undefined ? "—" : formatBytes(usage.quotaBytes)}</strong><em>{usage.persisted ? "已持久化" : "由浏览器调度"}</em></div>
              </div>
              {usage.keys.length > 0 && (
                <ul className="gallery-data-keys">
                  {usage.keys.map((entry) => (
                    <li key={entry.key}><code title={entry.key}>{entry.key}</code><span>{formatBytes(entry.bytes)}</span></li>
                  ))}
                </ul>
              )}
              {usage.databaseNames && usage.databaseNames.length > 0 && (
                <p className="gallery-data-db">IndexedDB 库：{usage.databaseNames.join("、")}</p>
              )}
            </>
          )}
          {notice && <p className="gallery-data-notice">{notice}</p>}
        </div>
        <footer>
          <button type="button" className="secondary-button" onClick={() => setRound((value) => value + 1)} disabled={loading || clearing}><RefreshCw size={13} />刷新</button>
          <span className="gallery-data-spacer" />
          {confirming
            ? <>
                <span className="gallery-data-warn">清空后无法恢复，确定？</span>
                <button type="button" className="secondary-button" onClick={() => setConfirming(false)} disabled={clearing}>取消</button>
                <button type="button" className="danger-button" data-control="gallery-data-clear" onClick={clear} disabled={clearing}>{clearing ? "清空中…" : "确认清空"}</button>
              </>
            : <button type="button" className="danger-button" data-control="gallery-data-clear" onClick={() => setConfirming(true)} disabled={loading || clearing}>清空数据</button>}
        </footer>
      </div>
    </div>
  );
}

export function GalleryPublishDialog({ initial, workspace, models, onSubmit, onClose }: {
  /** 预填（从文件树/预览/产物行发起时带上入口路径）。 */
  initial?: { path?: string; title?: string; kind?: GalleryKind };
  workspace?: string;
  /** 本机已配模型目录（勾选 ai.complete 后用于绑定作品级默认模型与思考等级）。 */
  models?: readonly ModelOption[];
  onSubmit(draft: GalleryDraft): void;
  onClose(): void;
}): ReactNode {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [kind, setKind] = useState<GalleryKind>(initial?.kind ?? "file");
  const [path, setPath] = useState(initial?.path ?? "");
  // 入口（entry）：只有 path 填的是**目录**时才需要——最终入口 = path/entry；
  // path 本身就是入口文件时留空。术语与工具参数、skill 一致（2026-11-16 整改）。
  const [entry, setEntry] = useState("");
  const [command, setCommand] = useState("");
  const [url, setUrl] = useState("");
  // 纯后台服务（runMode="background"）：反代 / API / 给别的程序用的进程——没有页面可开。
  const [backgroundOnly, setBackgroundOnly] = useState(false);
  const [description, setDescription] = useState("");
  const [tagsText, setTagsText] = useState("");
  // 封面：留空 = 自动（入口截图 / 服务页截图 / 占位）；填了就用工作区里的这张图。
  const [cover, setCover] = useState("");
  const [coverPreview, setCoverPreview] = useState<{ data?: string; error?: string } | undefined>(undefined);
  const [pickError, setPickError] = useState<string>();
  // 面板窗口的形态/贴边/初始尺寸/置顶。空串 = 用缺省（420×560、不置顶），不强制用户填。
  const [panelMode, setPanelMode] = useState<GalleryPanelMode>("window");
  const [panelEdge, setPanelEdge] = useState<GalleryPanelEdge>("right");
  const [panelWidth, setPanelWidth] = useState("");
  const [panelHeight, setPanelHeight] = useState("");
  const [panelOnTop, setPanelOnTop] = useState(false);
  const [capabilities, setCapabilities] = useState<GalleryCapability[]>([]);
  const [aiModel, setAiModel] = useState("");
  const [aiThinkingLevel, setAiThinkingLevel] = useState<ThinkingLevel | "">("");
  // 全屏弹层登记：预览面板里的内置浏览器是原生 WebContentsView，永远浮在 DOM 之上。
  useOverlayLayer(true);

  const availableModels = (models ?? []).filter((item) => item.configured && item.enabled !== false && item.providerEnabled !== false);
  const selectedModelMeta = availableModels.find((item) => `${item.provider}/${item.id}` === aiModel);
  const thinkingChoices: readonly ThinkingLevel[] = selectedModelMeta
    ? supportedThinkingLevels(selectedModelMeta.thinkingLevelMap, selectedModelMeta.reasoning)
    : THINKING_LEVELS;

  const toggleCapability = (cap: GalleryCapability): void => {
    setCapabilities((current) => (current.includes(cap) ? current.filter((item) => item !== cap) : [...current, cap]));
  };

  const pickRelativePath = async (mode: "file" | "directory" | "image", onPicked: (value: string) => void): Promise<void> => {
    if (!workspace) return;
    setPickError(undefined);
    try {
      const result = await window.piDesktop.galleryPickPath({ workspace, mode });
      if (!result.ok) {
        setPickError(result.message);
        return;
      }
      if (!result.canceled && result.relativePath !== undefined) onPicked(result.relativePath);
    } catch (error) {
      setPickError(error instanceof Error ? error.message : "选择路径失败");
    }
  };

  // 封面预览：输入停 300ms 后读工作区图片（与文件树添加附件同一条只读通道）。
  // 读失败只提示、不拦提交——发布时主进程还会再校验一次。
  useEffect(() => {
    const relativePath = cover.trim();
    if (!relativePath || !workspace) {
      setCoverPreview(undefined);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void window.piDesktop.readWorkspaceFile(relativePath, workspace)
        .then((file) => {
          if (cancelled) return;
          setCoverPreview(file.kind === "image" && file.data ? { data: file.data } : { error: "不是可预览的图片" });
        })
        .catch((reason: unknown) => {
          if (cancelled) return;
          setCoverPreview({ error: reason instanceof Error ? reason.message : "读不到这张图片" });
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cover, workspace]);

  /**
   * 面板本地服务的成对校验（2026-11-16 整改）。
   *
   * 之前这里是两个「可选」输入框 + 一句「两个都填才会自动起服务」：只填一个时
   * 配置**静默失效**（只有 command 不会执行、只有 url 不会被托管），用户看不出
   * 任何异常。平台靠 command 起进程、靠 url 探活，缺一个就无法判断服务起没起来，
   * 所以这里把它当成真错误：可见报错 + 挡住提交。
   *
   * 文案用 shared 的 galleryPanelServicePairError：工具（gallery_publish 校验）
   * 与登记对话框必须说同一句话，否则模型转述的原因和用户看到的对不上。
   */
  const panelServicePairError = kind === "panel" ? galleryPanelServicePairError(command, url) : undefined;
  const commandLocalPathIssues = kind !== "file" ? detectHardcodedLocalPaths(command) : [];
  const blocked = !title.trim() || !path.trim() || Boolean(panelServicePairError);

  function submit(event: FormEvent): void {
    event.preventDefault();
    // 校验同按住禁用按钮：键盘回车提交也走这里，不能只靠按钮 disabled。
    if (blocked) return;
    const draft: GalleryDraft = { title: title.trim(), kind, path: path.trim() };
    // server 不接受 entry（path 必须是项目目录）：只有 file / panel 才带上。
    if (kind !== "server" && entry.trim()) draft.entry = entry.trim();
    // command / url 只属于 server 与 panel；从别的类型切过来时残留的输入不带出去
    // （file 型带上它们是脏数据，面板两项已被上面的成对校验保证一致）。
    if (kind !== "file" && command.trim()) draft.command = command.trim();
    if (kind !== "file" && url.trim()) draft.url = url.trim();
    if (kind === "server" && backgroundOnly) draft.runMode = "background";
    if (description.trim()) draft.description = description.trim();
    const tags = parseTagInput(tagsText);
    if (tags.length > 0) draft.tags = tags;
    if (cover.trim()) draft.cover = cover.trim();
    if (kind === "panel") {
      const panel: GalleryPanelOptions = {};
      const width = Number.parseInt(panelWidth, 10);
      const height = Number.parseInt(panelHeight, 10);
      if (Number.isFinite(width) && width > 0) panel.width = width;
      if (Number.isFinite(height) && height > 0) panel.height = height;
      // 桌宠/抽屉显式写置顶布尔（生效缺省：桌宠置顶、抽屉不置顶）；普通窗口保持
      // 旧语义（不勾就不写字段，走平台缺省的不置顶）。
      if (panelMode !== "window") panel.alwaysOnTop = panelOnTop;
      else if (panelOnTop) panel.alwaysOnTop = true;
      if (panelMode !== "window") panel.mode = panelMode;
      if (panelMode === "drawer") panel.edge = panelEdge;
      if (Object.keys(panel).length > 0) draft.panel = panel;
      if (capabilities.length > 0) draft.capabilities = capabilities;
      if (capabilities.includes("ai.complete")) {
        if (aiModel.trim()) draft.aiModel = aiModel.trim();
        if (aiThinkingLevel) draft.aiThinkingLevel = aiThinkingLevel;
      }
    }
    onSubmit(draft);
    onClose();
  }

  return (
    <div className="modal-backdrop permission-backdrop" onClick={onClose}>
      <form className="gallery-publish-dialog" role="dialog" aria-modal="true" aria-label="登记新作品" onClick={(event) => event.stopPropagation()} onSubmit={submit}>
        <header>
          <LayoutGrid size={17} />
          <h2>登记新作品</h2>
        </header>
        <div className="gallery-publish-body">
          <label>作品名<input value={title} placeholder="如：收纳整理 App 原型" autoFocus onChange={(event) => setTitle(event.target.value)} /></label>
          <label>类型
            <select value={kind} onChange={(event) => setKind(event.target.value as GalleryKind)}>
              <option value="file">网页（入口文件，单文件 HTML 等）</option>
              <option value="server">服务（项目目录 + 启动命令）</option>
              <option value="panel">面板（入口网页开成独立小窗口，主界面关了也在）</option>
            </select>
          </label>
          <label>{kind === "server" ? "项目目录（path）" : kind === "panel" ? "入口网页（path）" : "入口文件（path）"}
            <div className="gallery-input-row">
              <input value={path} placeholder={workspace ? `工作区相对路径，如 ${kind === "server" ? "apps/demo" : kind === "panel" ? "panels/status/index.html" : "designs/exports/demo.html"}；填目录时在下面补入口` : "工作区相对路径"} onChange={(event) => setPath(event.target.value)} />
              {workspace && (
                <button
                  type="button"
                  className="secondary-button gallery-pick-btn"
                  title={kind === "server" ? "从工作区选择项目目录" : "从工作区选择入口文件"}
                  onClick={() => void pickRelativePath(kind === "server" ? "directory" : "file", setPath)}
                >
                  <FolderOpen size={13} />选择
                </button>
              )}
            </div>
          </label>
          {/* 入口文件（entry）与 path 的关系（2026-11-16 统一术语）：path 填目录时
              在这里补目录内的入口文件，最终入口 = path/entry；path 本身就是入口文件
              时留空。清单只保存最终入口这一条，没有两段式二义。server 不用 entry。 */}
          {kind !== "server" && (
            <label>入口（entry，可选）
              <input value={entry} placeholder="如：index.html（上面填的是目录时才填，最终入口 = path/entry）" onChange={(event) => setEntry(event.target.value)} />
            </label>
          )}
          {kind === "panel" && (
            <div className="gallery-panel-options">
              <label>形态
                <select value={panelMode} onChange={(event) => {
                  const next = event.target.value as GalleryPanelMode;
                  setPanelMode(next);
                  // 桌宠缺省置顶（不置顶的桌宠会被普通窗口吞没），选中即预勾上。
                  if (next === "pet") setPanelOnTop(true);
                }}>
                  {PANEL_MODES.map((mode) => <option key={mode} value={mode}>{GALLERY_PANEL_MODE_LABELS[mode]}（{mode === "window" ? "默认停靠右侧预览栏，可随时弹出独立窗口" : mode === "pet" ? "透明无边框，页面自绘形状可拖动" : "贴屏幕边缘，窄条点击展开"}）</option>)}
                </select>
              </label>
              {panelMode === "drawer" && (
                <label>贴边
                  <select value={panelEdge} onChange={(event) => setPanelEdge(event.target.value as GalleryPanelEdge)}>
                    <option value="right">右缘</option>
                    <option value="left">左缘</option>
                    <option value="top">顶缘</option>
                    <option value="bottom">底缘</option>
                  </select>
                </label>
              )}
              <label>窗口宽（可选）<input type="number" min={PANEL_MIN_WIDTH} max={PANEL_MAX_WIDTH} value={panelWidth} placeholder="420" onChange={(event) => setPanelWidth(event.target.value)} /></label>
              <label>窗口高（可选）<input type="number" min={PANEL_MIN_HEIGHT} max={PANEL_MAX_HEIGHT} value={panelHeight} placeholder="560" onChange={(event) => setPanelHeight(event.target.value)} /></label>
              <label className="gallery-panel-ontop"><input type="checkbox" checked={panelOnTop} onChange={(event) => setPanelOnTop(event.target.checked)} /> 窗口置顶{panelMode === "pet" ? "（桌宠建议置顶）" : ""}</label>
            </div>
          )}
          {kind === "server" && (
            <>
              <label>启动命令（可选）<input value={command} placeholder="如：npm run dev 或 node &quot;${APP_DIR}/server.mjs&quot;（勿写本机绝对路径）" onChange={(event) => setCommand(event.target.value)} /></label>
              {commandLocalPathIssues.length > 0 && (
                <span className="gallery-dialog-hint">
                  提示：命令包含本机绝对路径（<code>{commandLocalPathIssues[0]!.path}</code>），发布到作品市场时他人机器路径可能不匹配；建议改用相对路径或 <code>{"${APP_DIR}"}</code> 占位符。
                </span>
              )}
              <label>服务地址（可选）<input value={url} placeholder="如：http://localhost:5173" onChange={(event) => setUrl(event.target.value)} /></label>
              <label className="gallery-panel-ontop">
                <input type="checkbox" checked={backgroundOnly} onChange={(event) => setBackgroundOnly(event.target.checked)} /> 纯后台服务（不打开页面）
              </label>
              <span className="gallery-dialog-hint">
                服务的进程总是跑在后台（不占标签页，关掉页面也不会停）；作品墙顶部的「运行中的服务」可以看日志、停止、重启。
                命令必须自己就是长期运行的那个服务进程：<code>start</code> / <code>pythonw</code> / <code>cmd /c start</code> 这类把服务甩到别的进程树的启动器会让平台提前失去所有权，就绪前退出直接算启动失败。
                地址此刻已经可达时不另起进程、也不接管。反代 / API / 给别的程序用的服务勾上「纯后台」，运行时就只起进程、不弹页面。
              </span>
            </>
          )}
          {/* 面板也能带一个本地服务（2026-10-11）：面板页没有 preload 也跑不了外部命令，
              需要本地数据源（跑 git / 读数据库 / 访问本机文件）的面板就靠它。
              两个字段自 2026-11-16 起是**成对**关系：只填一项时当场报错并挡住提交，
              因为平台靠 command 起进程、靠 url 探活，缺一个就不能判断服务是否起来。 */}
          {kind === "panel" && (
            <>
              <span className="gallery-dialog-hint">本地服务（可选，下面两项成对填写；都不填 = 面板不依赖平台托管的服务）</span>
              <label>① 启动命令<input value={command} placeholder="如：node bridge.mjs（建议用相对路径或 ${APP_DIR}，在入口所在目录执行）" onChange={(event) => setCommand(event.target.value)} /></label>
              {commandLocalPathIssues.length > 0 && (
                <span className="gallery-dialog-hint">
                  提示：命令包含本机绝对路径（<code>{commandLocalPathIssues[0]!.path}</code>），发布到市场时建议改用相对路径或 <code>{"${APP_DIR}"}</code>。
                </span>
              )}
              <label>② 探活地址（不是面板页面地址）<input value={url} placeholder="如：http://127.0.0.1:8791/api/health（平台只连它判断就绪）" onChange={(event) => setUrl(event.target.value)} /></label>
              {/* 报错复用现成的红字样式（.gallery-cover-error），不新增 CSS/主题钩子；
                  role="alert" 让读屏软件在字段变化时把这句话念出来。 */}
              {panelServicePairError
                ? <p className="gallery-cover-error" role="alert">{panelServicePairError}</p>
                : <span className="gallery-dialog-hint">
                    {command.trim() && url.trim()
                      ? "点「运行」会先探活：地址已可达就复用它（外部服务，平台不启动、关窗也不会停它）；不可达才在入口所在目录起这个服务、探活通过再开窗。关闭面板时只停止平台自己启动的这个服务；探活地址只用于连端口判断就绪，不会被当作页面打开。"
                      : "面板直接打开入口网页；需要本地数据源（跑 git / 读数据库 / 访问本机文件）时把上面两项都填上。"}
                  </span>}
              <div className="gallery-cap-group">
                <span className="gallery-dialog-hint">平台底座能力授权（可选，默认关闭；开启后面板可零 Key 调用平台 AI 或派发主会话）</span>
                {GALLERY_CAPABILITIES.map((cap) => (
                  <label key={cap} className="gallery-cap-option">
                    <input type="checkbox" checked={capabilities.includes(cap)} onChange={() => toggleCapability(cap)} />
                    <span>
                      <strong>{GALLERY_CAPABILITY_LABELS[cap]}</strong>
                      <small>{GALLERY_CAPABILITY_DESCRIPTIONS[cap]}</small>
                    </span>
                  </label>
                ))}
                {capabilities.includes("ai.complete") && (
                  <div className="gallery-ai-defaults">
                    <label>默认模型（可选）
                      <select value={aiModel} onChange={(event) => setAiModel(event.target.value)}>
                        <option value="">跟随当前主会话默认</option>
                        {availableModels.map((item) => {
                          const ref = `${item.provider}/${item.id}`;
                          return <option key={ref} value={ref}>{item.name}（{item.provider}）</option>;
                        })}
                      </select>
                    </label>
                    <label>默认思考等级（可选）
                      <select value={aiThinkingLevel} onChange={(event) => setAiThinkingLevel(event.target.value as ThinkingLevel | "")}>
                        <option value="">跟随主会话默认</option>
                        {thinkingChoices.map((level) => <option key={level} value={level}>{THINKING_LABELS[level]}（{level}）</option>)}
                      </select>
                    </label>
                  </div>
                )}
              </div>
            </>
          )}
          <label>封面图片（可选）
            <div className="gallery-input-row">
              <input value={cover} placeholder="工作区相对路径，如 outputs/cover.png；留空自动截图/生成占位" onChange={(event) => setCover(event.target.value)} />
              {workspace && (
                <button type="button" className="secondary-button gallery-pick-btn" title="从工作区选择封面图片" onClick={() => void pickRelativePath("image", setCover)}>
                  <FolderOpen size={13} />选择
                </button>
              )}
            </div>
          </label>
          {pickError && <p className="gallery-cover-error" role="alert">{pickError}</p>}
          {cover.trim() && (
            <div className="gallery-cover-field">
              {coverPreview?.data
                ? <img className="gallery-cover-preview" src={coverPreview.data} alt="封面预览" />
                : <span className="gallery-cover-preview gallery-cover-empty" aria-hidden="true" />}
              {coverPreview?.error
                ? <span className="gallery-cover-error">{coverPreview.error}</span>
                : <span className="gallery-dialog-hint">留空时自动截入口页；server 型在服务跑着时截服务页，仍拿不到画面会生成占位封面。</span>}
            </div>
          )}
          <label>说明（可选）<input value={description} placeholder="一句话说明这个作品是什么" onChange={(event) => setDescription(event.target.value)} /></label>
          <label>标签（可选）<input value={tagsText} placeholder="逗号分隔，如：效率, 监控, AI（最多 8 个）" onChange={(event) => setTagsText(event.target.value)} /></label>
        </div>
        <footer>
          <button className="secondary-button" type="button" onClick={onClose}>取消</button>
          <button className="primary-button" type="submit" disabled={blocked}>发布</button>
        </footer>
      </form>
    </div>
  );
}

/**
 * 编辑既有作品信息（走 gallery.update，支持跨工作区编辑，不改作品 ID / 类型 / 固定 origin）。
 */
export function GalleryEditDialog({ app, models, onSubmit, onClose }: {
  app: GalleryApp;
  models?: readonly ModelOption[];
  onSubmit(patch: Partial<GalleryApp>, cover?: string): void;
  onClose(): void;
}): ReactNode {
  const [title, setTitle] = useState(app.title);
  const [description, setDescription] = useState(app.description ?? "");
  const [tagsText, setTagsText] = useState((app.tags ?? []).join(", "));
  const [command, setCommand] = useState(app.command ?? "");
  const [url, setUrl] = useState(app.url ?? "");
  const [backgroundOnly, setBackgroundOnly] = useState(app.kind === "server" && galleryRunMode(app) === "background");
  const [cover, setCover] = useState("");
  const [coverPreview, setCoverPreview] = useState<{ data?: string; error?: string } | undefined>(undefined);
  const [pickError, setPickError] = useState<string>();
  const [panelMode, setPanelMode] = useState<GalleryPanelMode>(resolvePanelMode(app.panel));
  const [panelEdge, setPanelEdge] = useState<GalleryPanelEdge>(app.panel?.edge ?? "right");
  const [panelWidth, setPanelWidth] = useState(app.panel?.width ? String(app.panel.width) : "");
  const [panelHeight, setPanelHeight] = useState(app.panel?.height ? String(app.panel.height) : "");
  const [panelOnTop, setPanelOnTop] = useState(panelEffectiveAlwaysOnTop(app.panel));
  const [capabilities, setCapabilities] = useState<GalleryCapability[]>(app.capabilities ?? []);
  const [aiModel, setAiModel] = useState(app.aiModel ?? "");
  const [aiThinkingLevel, setAiThinkingLevel] = useState<ThinkingLevel | "">(app.aiThinkingLevel ?? "");
  useOverlayLayer(true);

  const availableModels = (models ?? []).filter((item) => item.configured && item.enabled !== false && item.providerEnabled !== false);
  const selectedModelMeta = availableModels.find((item) => `${item.provider}/${item.id}` === aiModel);
  const thinkingChoices: readonly ThinkingLevel[] = selectedModelMeta
    ? supportedThinkingLevels(selectedModelMeta.thinkingLevelMap, selectedModelMeta.reasoning)
    : THINKING_LEVELS;

  const toggleCapability = (cap: GalleryCapability): void => {
    setCapabilities((current) => (current.includes(cap) ? current.filter((item) => item !== cap) : [...current, cap]));
  };

  useEffect(() => {
    const relativePath = cover.trim();
    if (!relativePath) {
      setCoverPreview(undefined);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void window.piDesktop.readWorkspaceFile(relativePath, app.workspace)
        .then((file) => {
          if (cancelled) return;
          setCoverPreview(file.kind === "image" && file.data ? { data: file.data } : { error: "不是可预览的图片" });
        })
        .catch((reason: unknown) => {
          if (cancelled) return;
          setCoverPreview({ error: reason instanceof Error ? reason.message : "读不到这张图片" });
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cover, app.workspace]);

  const pickCover = async (): Promise<void> => {
    setPickError(undefined);
    try {
      const result = await window.piDesktop.galleryPickPath({ workspace: app.workspace, mode: "image" });
      if (!result.ok) {
        setPickError(result.message);
        return;
      }
      if (!result.canceled && result.relativePath !== undefined) setCover(result.relativePath);
    } catch (error) {
      setPickError(error instanceof Error ? error.message : "选择封面失败");
    }
  };

  const panelServicePairError = app.kind === "panel" ? galleryPanelServicePairError(command, url) : undefined;
  const editCommandLocalPathIssues = app.kind !== "file" ? detectHardcodedLocalPaths(command) : [];
  const blocked = !title.trim() || Boolean(panelServicePairError);

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (blocked) return;
    const tags = parseTagInput(tagsText);
    const patch: Partial<GalleryApp> = {
      title: title.trim(),
      description: description.trim() || undefined,
      tags: tags.length > 0 ? tags : undefined
    };
    if (app.kind === "server") {
      patch.command = command.trim() || undefined;
      patch.url = url.trim() || undefined;
      patch.runMode = backgroundOnly ? "background" : undefined;
    } else if (app.kind === "panel") {
      patch.command = command.trim() || undefined;
      patch.url = url.trim() || undefined;
      const panel: GalleryPanelOptions = {};
      const width = Number.parseInt(panelWidth, 10);
      const height = Number.parseInt(panelHeight, 10);
      if (Number.isFinite(width) && width > 0) panel.width = width;
      if (Number.isFinite(height) && height > 0) panel.height = height;
      if (panelMode !== "window") panel.alwaysOnTop = panelOnTop;
      else if (panelOnTop) panel.alwaysOnTop = true;
      if (panelMode !== "window") panel.mode = panelMode;
      if (panelMode === "drawer") panel.edge = panelEdge;
      patch.panel = Object.keys(panel).length > 0 ? panel : undefined;
      patch.capabilities = capabilities.length > 0 ? capabilities : undefined;
      patch.aiModel = capabilities.includes("ai.complete") && aiModel.trim() ? aiModel.trim() : undefined;
      patch.aiThinkingLevel = capabilities.includes("ai.complete") && aiThinkingLevel ? aiThinkingLevel : undefined;
    }
    onSubmit(patch, cover.trim() || undefined);
    onClose();
  }

  return (
    <div className="modal-backdrop permission-backdrop" onClick={onClose}>
      <form className="gallery-publish-dialog" role="dialog" aria-modal="true" aria-label={`编辑作品「${app.title}」`} onClick={(event) => event.stopPropagation()} onSubmit={submit}>
        <header>
          <Pencil size={16} />
          <h2>编辑作品</h2>
          <span className="gallery-data-title">{GALLERY_KIND_LABELS[app.kind]} · {app.entry === "." ? "工作区根目录" : app.entry}</span>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭编辑作品" onClick={onClose}><X size={16} /></button>
        </header>
        <div className="gallery-publish-body">
          <label>作品名<input value={title} autoFocus onChange={(event) => setTitle(event.target.value)} /></label>
          <label>说明（可选）<input value={description} placeholder="一句话说明这个作品是什么" onChange={(event) => setDescription(event.target.value)} /></label>
          <label>标签（可选）<input value={tagsText} placeholder="逗号分隔，如：效率, 监控, AI（最多 8 个）" onChange={(event) => setTagsText(event.target.value)} /></label>
          {app.kind === "panel" && (
            <div className="gallery-panel-options">
              <label>形态
                <select value={panelMode} onChange={(event) => {
                  const next = event.target.value as GalleryPanelMode;
                  setPanelMode(next);
                  if (next === "pet") setPanelOnTop(true);
                }}>
                  {PANEL_MODES.map((mode) => <option key={mode} value={mode}>{GALLERY_PANEL_MODE_LABELS[mode]}</option>)}
                </select>
              </label>
              {panelMode === "drawer" && (
                <label>贴边
                  <select value={panelEdge} onChange={(event) => setPanelEdge(event.target.value as GalleryPanelEdge)}>
                    <option value="right">右缘</option>
                    <option value="left">左缘</option>
                    <option value="top">顶缘</option>
                    <option value="bottom">底缘</option>
                  </select>
                </label>
              )}
              <label>窗口宽（可选）<input type="number" min={PANEL_MIN_WIDTH} max={PANEL_MAX_WIDTH} value={panelWidth} placeholder="420" onChange={(event) => setPanelWidth(event.target.value)} /></label>
              <label>窗口高（可选）<input type="number" min={PANEL_MIN_HEIGHT} max={PANEL_MAX_HEIGHT} value={panelHeight} placeholder="560" onChange={(event) => setPanelHeight(event.target.value)} /></label>
              <label className="gallery-panel-ontop"><input type="checkbox" checked={panelOnTop} onChange={(event) => setPanelOnTop(event.target.checked)} /> 窗口置顶</label>
            </div>
          )}
          {app.kind === "server" && (
            <>
              <label>启动命令（可选）<input value={command} placeholder="如：npm run dev 或 node &quot;${APP_DIR}/server.mjs&quot;" onChange={(event) => setCommand(event.target.value)} /></label>
              {editCommandLocalPathIssues.length > 0 && (
                <span className="gallery-dialog-hint">
                  提示：命令包含本机绝对路径（<code>{editCommandLocalPathIssues[0]!.path}</code>），分享/发布到市场时建议改用相对路径或 <code>{"${APP_DIR}"}</code>。
                </span>
              )}
              <label>服务地址（可选）<input value={url} placeholder="如：http://localhost:5173" onChange={(event) => setUrl(event.target.value)} /></label>
              <label className="gallery-panel-ontop">
                <input type="checkbox" checked={backgroundOnly} onChange={(event) => setBackgroundOnly(event.target.checked)} /> 纯后台服务（不打开页面）
              </label>
            </>
          )}
          {app.kind === "panel" && (
            <>
              <span className="gallery-dialog-hint">本地服务（可选，两项成对填写；清空两项 = 不依赖平台托管服务）</span>
              <label>① 启动命令<input value={command} placeholder="如：node bridge.mjs 或 node &quot;${APP_DIR}/bridge.mjs&quot;" onChange={(event) => setCommand(event.target.value)} /></label>
              {editCommandLocalPathIssues.length > 0 && (
                <span className="gallery-dialog-hint">
                  提示：命令包含本机绝对路径（<code>{editCommandLocalPathIssues[0]!.path}</code>），分享/发布到市场时建议改用相对路径或 <code>{"${APP_DIR}"}</code>。
                </span>
              )}
              <label>② 探活地址（不是面板页面地址）<input value={url} placeholder="如：http://127.0.0.1:8791/api/health" onChange={(event) => setUrl(event.target.value)} /></label>
              {panelServicePairError && <p className="gallery-cover-error" role="alert">{panelServicePairError}</p>}
              <div className="gallery-cap-group">
                <span className="gallery-dialog-hint">平台底座能力授权（按作品独立开关，即时生效）</span>
                {GALLERY_CAPABILITIES.map((cap) => (
                  <label key={cap} className="gallery-cap-option">
                    <input type="checkbox" checked={capabilities.includes(cap)} onChange={() => toggleCapability(cap)} />
                    <span>
                      <strong>{GALLERY_CAPABILITY_LABELS[cap]}</strong>
                      <small>{GALLERY_CAPABILITY_DESCRIPTIONS[cap]}</small>
                    </span>
                  </label>
                ))}
                {capabilities.includes("ai.complete") && (
                  <div className="gallery-ai-defaults">
                    <label>默认模型（可选）
                      <select value={aiModel} onChange={(event) => setAiModel(event.target.value)}>
                        <option value="">跟随当前主会话默认</option>
                        {aiModel && !availableModels.some((item) => `${item.provider}/${item.id}` === aiModel) && (
                          <option value={aiModel}>{aiModel}（已保存）</option>
                        )}
                        {availableModels.map((item) => {
                          const ref = `${item.provider}/${item.id}`;
                          return <option key={ref} value={ref}>{item.name}（{item.provider}）</option>;
                        })}
                      </select>
                    </label>
                    <label>默认思考等级（可选）
                      <select value={aiThinkingLevel} onChange={(event) => setAiThinkingLevel(event.target.value as ThinkingLevel | "")}>
                        <option value="">跟随主会话默认</option>
                        {thinkingChoices.map((level) => <option key={level} value={level}>{THINKING_LABELS[level]}（{level}）</option>)}
                      </select>
                    </label>
                  </div>
                )}
              </div>
            </>
          )}
          <label>更换封面图片（可选，留空沿用当前封面）
            <div className="gallery-input-row">
              <input value={cover} placeholder="工作区相对路径，如 outputs/cover.png" onChange={(event) => setCover(event.target.value)} />
              <button type="button" className="secondary-button gallery-pick-btn" title="从作品工作区选择封面图片" onClick={() => void pickCover()}>
                <FolderOpen size={13} />选择
              </button>
            </div>
          </label>
          {pickError && <p className="gallery-cover-error" role="alert">{pickError}</p>}
          {cover.trim() && (
            <div className="gallery-cover-field">
              {coverPreview?.data
                ? <img className="gallery-cover-preview" src={coverPreview.data} alt="封面预览" />
                : <span className="gallery-cover-preview gallery-cover-empty" aria-hidden="true" />}
              {coverPreview?.error && <span className="gallery-cover-error">{coverPreview.error}</span>}
            </div>
          )}
        </div>
        <footer>
          <button className="secondary-button" type="button" onClick={onClose}>取消</button>
          <button className="primary-button" type="submit" disabled={blocked}>保存</button>
        </footer>
      </form>
    </div>
  );
}

/**
 * 移除作品确认对话框：防止误点垃圾桶直接删卡或清空面板持久化存储。
 */
export function GalleryRemoveDialog({ app, liveServicesCount, onConfirm, onClose }: {
  app: GalleryApp;
  liveServicesCount: number;
  onConfirm(options: { stopServices: boolean }): void;
  onClose(): void;
}): ReactNode {
  const [stopServices, setStopServices] = useState(true);
  useOverlayLayer(true);

  return (
    <div className="modal-backdrop permission-backdrop" onClick={onClose}>
      <div className="gallery-remove-dialog" role="alertdialog" aria-modal="true" aria-label={`移除作品「${app.title}」`} onClick={(event) => event.stopPropagation()}>
        <header>
          <Trash2 size={17} />
          <h2>从作品墙移除「{app.title}」？</h2>
        </header>
        <div className="gallery-remove-body">
          {isManagedGalleryApp(app) ? (
            <p className="gallery-data-hint">
              将卸载该{app.source === "market" ? "作品市场" : "已导入"}作品，并<strong>删除平台托管目录中的文件</strong>（不会影响你的任何其他工作区）。
            </p>
          ) : (
            <p className="gallery-data-hint">
              只会从作品墙移除这张卡片，工作区里的源代码文件<strong>不会被删除</strong>。
            </p>
          )}
          {app.kind === "panel" && (
            <p className="gallery-remove-warn">
              注意：面板作品移除后会关闭已打开的面板窗口，并永久清空其隔离存储（<code>localStorage</code> / <code>IndexedDB</code>）。
            </p>
          )}
          {liveServicesCount > 0 && (
            <label className="gallery-panel-ontop">
              <input type="checkbox" checked={stopServices} onChange={(event) => setStopServices(event.target.checked)} />
              同时停止该作品正在运行的后台服务（{liveServicesCount} 个）
            </label>
          )}
        </div>
        <footer>
          <button className="secondary-button" type="button" onClick={onClose}>取消</button>
          <button className="danger-button" type="button" onClick={() => { onConfirm({ stopServices: liveServicesCount > 0 && stopServices }); onClose(); }}>确认移除</button>
        </footer>
      </div>
    </div>
  );
}
