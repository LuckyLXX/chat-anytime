import { CheckCircle2, Download, FolderOpen, HardDriveDownload, PackageCheck, PlugZap, RefreshCw, RotateCcw, Server, Trash2, Upload, XCircle } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import {
  AUTO_CHECK_INTERVAL_OPTIONS,
  DEFAULT_APP_PKG_NAME,
  DEFAULT_AUTO_CHECK_INTERVAL_MINUTES,
  DEFAULT_RUNTIME_PKG_NAME,
  defaultRuntimeComponentAppName,
  formatByteSize,
  getMissingRuntimeComponents,
  normalizeCheckIntervalMinutes,
  RUNTIME_COMPONENT_IDS,
  RUNTIME_COMPONENT_LABELS,
  type RuntimeComponentId,
  type RuntimeToolProbe
} from "../../shared/intranet-update";
import { useDesktopStore } from "./store";

/**
 * 设置页「更新与环境」tab：
 *  1. 对接内网 PkgStore（GET /healthz、/api/list、/api/download/<id>）统一管理主程序与运行时扩展包更新；
 *  2. 展示当前电脑 Git / Bash / Python / 电脑控制依赖 / Node / npm 的实时环境体检；
 *  3. 支持从 PkgStore 一键下载安装或本地导入 `.zip` 离线运行时扩展包（热生效，不覆盖用户自带环境）。
 *
 * 主题钩子：`updates-settings` 与 `updates-*` 已登记于 `THEME_CONTRACT.internalNonContract`。
 */

let nextReqSeq = 1;
function newRequestId(prefix: string): string {
  nextReqSeq += 1;
  return `${prefix}-${Date.now()}-${nextReqSeq}`;
}

function sourceBadgeLabel(source: RuntimeToolProbe["source"]): string {
  if (source === "system") return "系统已安装";
  if (source === "runtime-pack") return "扩展包提供";
  return "未检测到";
}

function sourceKindLabel(kind: string): string {
  if (kind === "managed") return "用户扩展包";
  if (kind === "bundled") return "随包内置";
  if (kind === "env-override") return "环境变量指定";
  return "未安装";
}

function progressPercent(downloaded: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
}

export function UpdatesSettings(): ReactNode {
  const update = useDesktopStore((state) => state.intranetUpdate);
  const notice = useDesktopStore((state) => state.intranetUpdateNotice);
  const fallbackVersion = useDesktopStore((state) => state.appVersion);

  const config = update?.config;
  const [baseUrl, setBaseUrl] = useState(config?.baseUrl ?? "");
  const [autoCheck, setAutoCheck] = useState(config?.autoCheck !== false);
  const [checkIntervalMinutes, setCheckIntervalMinutes] = useState<number>(
    normalizeCheckIntervalMinutes(config?.checkIntervalMinutes) ?? DEFAULT_AUTO_CHECK_INTERVAL_MINUTES
  );
  const [appName, setAppName] = useState(config?.appName ?? "");
  const [runtimeAppName, setRuntimeAppName] = useState(config?.runtimeAppName ?? "");

  // 主进程推送配置变化时同步草稿
  useEffect(() => {
    setBaseUrl(config?.baseUrl ?? "");
    setAutoCheck(config?.autoCheck !== false);
    setCheckIntervalMinutes(
      normalizeCheckIntervalMinutes(config?.checkIntervalMinutes) ?? DEFAULT_AUTO_CHECK_INTERVAL_MINUTES
    );
    setAppName(config?.appName ?? "");
    setRuntimeAppName(config?.runtimeAppName ?? "");
  }, [config?.baseUrl, config?.autoCheck, config?.checkIntervalMinutes, config?.appName, config?.runtimeAppName]);

  // 每次进入该设置页时静默刷新一次环境体检，避免用户刚在系统装了 Git/Python 页面仍显旧态
  useEffect(() => {
    void window.piDesktop.send({ type: "intranet-update.runtime.probe", requestId: newRequestId("probe") });
  }, []);

  const currentVersion = update?.app.currentVersion || fallbackVersion || "dev";
  const checking = update?.checking === true;
  const appState = update?.app;
  const runtimeState = update?.runtime;
  const env = runtimeState?.env;

  function saveConfig(): void {
    void window.piDesktop.send({
      type: "intranet-update.config.save",
      requestId: newRequestId("cfg"),
      config: {
        baseUrl: baseUrl.trim() || undefined,
        autoCheck,
        checkIntervalMinutes,
        appName: appName.trim() || undefined,
        runtimeAppName: runtimeAppName.trim() || undefined
      }
    });
  }

  function clearConfig(): void {
    setBaseUrl("");
    setAppName("");
    setRuntimeAppName("");
    void window.piDesktop.send({ type: "intranet-update.config.clear", requestId: newRequestId("clear") });
  }

  function testConnection(): void {
    void window.piDesktop.send({
      type: "intranet-update.test",
      requestId: newRequestId("test"),
      baseUrl: baseUrl.trim() || undefined
    });
  }

  function checkNow(): void {
    void window.piDesktop.send({ type: "intranet-update.check", requestId: newRequestId("check"), silent: false });
  }

  function probeEnv(): void {
    void window.piDesktop.send({ type: "intranet-update.runtime.probe", requestId: newRequestId("probe") });
  }

  const componentGroups: Array<{
    id: RuntimeComponentId;
    title: string;
    rows: Array<{ key: string; label: string; desc: string; probe: RuntimeToolProbe | undefined }>;
  }> = [
    {
      id: "git",
      title: RUNTIME_COMPONENT_LABELS.git,
      rows: [
        { key: "git", label: "Git", desc: "Worktree 隔离、代码对比与版本控制", probe: env?.tools.git },
        { key: "bash", label: "Bash (POSIX)", desc: "AI 默认 bash 命令工具执行环境", probe: env?.tools.bash }
      ]
    },
    {
      id: "python",
      title: RUNTIME_COMPONENT_LABELS.python,
      rows: [
        { key: "python", label: "Python 3", desc: "脚本执行、主题/技能自检与作品墙 venv", probe: env?.tools.python },
        { key: "cu", label: "桌面控制引擎", desc: "原生 .NET 4.8（UIA + WGC + 系统 OCR，免 Python）", probe: env?.tools.computerUseDeps }
      ]
    },
    {
      id: "node",
      title: RUNTIME_COMPONENT_LABELS.node,
      rows: [
        { key: "node", label: "Node.js", desc: "JS/TS 脚本、draw.io 校验与本地 MCP", probe: env?.tools.node },
        { key: "npm", label: "npm / npx", desc: "Node 作品依赖安装与 stdio MCP", probe: env?.tools.npm }
      ]
    }
  ];

  const allToolRows = componentGroups.flatMap((group) => group.rows);
  const missingCount = allToolRows.filter((row) => row.probe?.source === "missing").length;
  const missingComponents = getMissingRuntimeComponents(env);
  const componentLatest = runtimeState?.componentLatest ?? {};
  const componentHasUpdate = runtimeState?.componentHasUpdate ?? {};
  const availableSplitComps = RUNTIME_COMPONENT_IDS.filter((id) => Boolean(componentLatest[id]));
  const hasSplitRemote = availableSplitComps.length > 0;

  const smartTargets = hasSplitRemote
    ? RUNTIME_COMPONENT_IDS.filter(
        (id) => Boolean(componentLatest[id]) && (missingComponents.includes(id) || componentHasUpdate[id] === true)
      )
    : [];
  const smartTargetBytes = smartTargets.reduce((sum, id) => sum + (componentLatest[id]?.size ?? 0), 0);

  const activeComponents = env?.activeComponents;
  const activeComponentIds = RUNTIME_COMPONENT_IDS.filter((id) => Boolean(activeComponents?.[id]));
  const hasAnyManaged = activeComponentIds.some((id) => activeComponents?.[id]?.sourceKind === "managed")
    || env?.sourceKind === "managed";

  const activeSummaryText = (() => {
    if (activeComponentIds.length > 0) {
      if (activeComponentIds.length === RUNTIME_COMPONENT_IDS.length && env?.activeVersion) {
        return `运行时扩展包 v${env.activeVersion}`;
      }
      const names = activeComponentIds.map((id) => `${id.toUpperCase()} v${activeComponents![id]!.packVersion}`);
      return `已装组件：${names.join(" · ")}`;
    }
    if (env?.activeVersion) return `运行时扩展包 v${env.activeVersion}`;
    return "未安装运行时扩展包";
  })();

  const appPercent = progressPercent(appState?.downloadedBytes ?? 0, appState?.totalBytes ?? 0);
  const runtimePercent = progressPercent(runtimeState?.downloadedBytes ?? 0, runtimeState?.totalBytes ?? 0);
  const runtimeBusy = runtimeState?.status === "downloading" || runtimeState?.status === "verifying" || runtimeState?.status === "extracting";

  function downloadRuntimeComponents(components?: RuntimeComponentId[]): void {
    void window.piDesktop.send({
      type: "intranet-update.runtime.download",
      requestId: newRequestId("rtdl"),
      ...(components && components.length > 0 ? { components } : {})
    });
  }

  function removeRuntimeComponent(component?: RuntimeComponentId): void {
    void window.piDesktop.send({
      type: "intranet-update.runtime.remove",
      requestId: newRequestId("rtrm"),
      ...(component ? { component } : {})
    });
  }

  return (
    <div className="resource-page updates-settings-page" data-pane="updates-settings">
      <header className="resource-page-head">
        <span className="resource-page-title">
          <strong>更新与运行环境</strong>
          <small>
            当前主程序 v{currentVersion} · {activeSummaryText}
          </small>
        </span>
        <span className="resource-page-actions">
          <button
            className="secondary-button compact-button"
            type="button"
            data-control="updates-check"
            disabled={checking || !config?.baseUrl}
            onClick={checkNow}
          >
            <RefreshCw size={13} className={checking ? "spinning" : undefined} />
            {checking ? "检查中…" : "检查更新"}
          </button>
          <button
            className="secondary-button compact-button"
            type="button"
            onClick={probeEnv}
          >
            <RotateCcw size={13} />重新检测环境
          </button>
        </span>
      </header>

      <div className="resource-page-body updates-settings-body">
        {notice && (
          <div className={`updates-notice ${notice.kind}`} role="status">
            {notice.kind === "error" ? <XCircle size={14} /> : <CheckCircle2 size={14} />}
            <span>{notice.message}</span>
          </div>
        )}

        {/* 1. 内网更新源配置（PkgStore） */}
        <section className="resource-card" aria-label="内网更新源">
          <div className="resource-card-head">
            <span className="resource-card-title"><Server size={14} /><strong>内网更新源（PkgStore）</strong></span>
            <small>
              {update?.connectionOk === true
                ? "已连通"
                : update?.connectionOk === false
                  ? "连接异常"
                  : config?.baseUrl
                    ? "已配置"
                    : "未配置（离线仍可手工导入扩展包）"}
            </small>
          </div>
          <div className="resource-card-body">
            <div className="intranet-store-form">
              <label>
                <span>PkgStore 服务地址</span>
                <input
                  aria-label="PkgStore 服务地址"
                  data-control="updates-url"
                  placeholder="http://10.x.x.x:9000"
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  onKeyDown={(event) => { if (event.key === "Enter") saveConfig(); }}
                />
              </label>
              <div className="updates-autocheck-row">
                <label className="checkbox-setting updates-inline-checkbox">
                  <input
                    type="checkbox"
                    checked={autoCheck}
                    onChange={(event) => setAutoCheck(event.target.checked)}
                  />
                  <span>启动后与后台定时静默检查主程序及扩展包更新</span>
                </label>
                <label className="updates-interval-field">
                  <span>检查频率</span>
                  <select
                    aria-label="定时检查频率"
                    disabled={!autoCheck}
                    value={checkIntervalMinutes}
                    onChange={(event) => setCheckIntervalMinutes(Number(event.target.value))}
                  >
                    {AUTO_CHECK_INTERVAL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <details className="intranet-store-help updates-advanced">
                <summary>高级选项（包名匹配与扩展包目录）</summary>
                <div className="updates-advanced-grid">
                  <label>
                    <span>主程序 app 名称（留空默认 {DEFAULT_APP_PKG_NAME}）</span>
                    <input
                      aria-label="主程序包名"
                      placeholder={DEFAULT_APP_PKG_NAME}
                      value={appName}
                      onChange={(event) => setAppName(event.target.value)}
                    />
                  </label>
                  <label>
                    <span>运行时扩展包 app 名称（留空默认 {DEFAULT_RUNTIME_PKG_NAME}）</span>
                    <input
                      aria-label="运行时扩展包名"
                      placeholder={DEFAULT_RUNTIME_PKG_NAME}
                      value={runtimeAppName}
                      onChange={(event) => setRuntimeAppName(event.target.value)}
                    />
                  </label>
                  <div className="updates-dir-row">
                    <span>扩展包存放目录：<code>{env?.installRoot || "默认目录"}</code></span>
                    <div className="updates-dir-actions">
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        onClick={() => void window.piDesktop.send({ type: "intranet-update.runtime.choose-dir", requestId: newRequestId("dir") })}
                      >
                        <FolderOpen size={13} />更改目录
                      </button>
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        onClick={() => void window.piDesktop.send({ type: "intranet-update.runtime.open-dir" })}
                      >
                        打开目录
                      </button>
                    </div>
                  </div>
                </div>
              </details>
              <div className="intranet-store-form-actions">
                <button
                  className="primary-button compact-button"
                  type="button"
                  data-control="updates-save"
                  disabled={checking}
                  onClick={saveConfig}
                >
                  保存并检查更新
                </button>
                <button
                  className="secondary-button compact-button"
                  type="button"
                  disabled={!baseUrl.trim() && !config?.baseUrl}
                  onClick={testConnection}
                >
                  <PlugZap size={13} />测试连接
                </button>
                {config?.baseUrl && (
                  <button className="secondary-button compact-button intranet-store-clear" type="button" onClick={clearConfig}>
                    清除地址
                  </button>
                )}
              </div>
              {update?.checkError && <p className="form-error">{update.checkError}</p>}
            </div>
          </div>
        </section>

        {/* 2. 主程序自动更新 */}
        <section className="resource-card" aria-label="主程序更新">
          <div className="resource-card-head">
            <span className="resource-card-title"><Download size={14} /><strong>主程序更新</strong></span>
            <small>当前运行 v{currentVersion}</small>
          </div>
          <div className="resource-card-body updates-card-stack">
            {appState?.latest ? (
              <div className="updates-release-box">
                <div className="updates-release-head">
                  <strong>
                    {appState.hasUpdate ? `发现新版本 v${appState.latest.version}` : `已是最新版本（远端 v${appState.latest.version}）`}
                  </strong>
                  <span className="updates-release-meta">
                    {formatByteSize(appState.latest.size)}
                    {appState.latest.sha256 ? ` · SHA256 ${appState.latest.sha256.slice(0, 10)}…` : ""}
                  </span>
                </div>
                {appState.latest.note && <p className="updates-release-note">{appState.latest.note}</p>}
              </div>
            ) : (
              <p className="small muted">
                {config?.baseUrl ? "尚未在 PkgStore 中匹配到主程序安装包（.exe），请点击「检查更新」或确认服务端已上传。" : "配置上方 PkgStore 内网服务地址后，即可自动检测并静默升级主程序。"}
              </p>
            )}

            {(appState?.status === "downloading" || appState?.status === "verifying") && (
              <div className="updates-progress-wrap">
                <div className="updates-progress-bar">
                  <div className="updates-progress-fill" style={{ width: `${appState.status === "verifying" ? 100 : appPercent}%` }} />
                </div>
                <span className="small muted">
                  {appState.status === "verifying"
                    ? "正在校验 SHA256 与安装包签名头…"
                    : `下载中 ${appPercent}%（${formatByteSize(appState.downloadedBytes)} / ${formatByteSize(appState.totalBytes)}）`}
                </span>
              </div>
            )}

            {appState?.error && <p className="form-error">{appState.error}</p>}

            <div className="updates-actions-row">
              {appState?.status === "downloading" ? (
                <button
                  type="button"
                  className="secondary-button compact-button"
                  onClick={() => void window.piDesktop.send({ type: "intranet-update.app.cancel" })}
                >
                  暂停下载
                </button>
              ) : appState?.status === "ready" ? (
                <>
                  <button
                    type="button"
                    className="primary-button compact-button"
                    data-control="updates-app-install"
                    onClick={() => void window.piDesktop.send({ type: "intranet-update.app.install", silent: true })}
                  >
                    <HardDriveDownload size={13} />立即重启并更新（v{appState.readyVersion}）
                  </button>
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    onClick={() => void window.piDesktop.send({ type: "intranet-update.app.install", silent: false })}
                  >
                    使用安装向导更新
                  </button>
                </>
              ) : appState?.hasUpdate && appState.latest ? (
                <button
                  type="button"
                  className="primary-button compact-button"
                  data-control="updates-app-download"
                  disabled={appState.status === "verifying" || appState.status === "installing"}
                  onClick={() => void window.piDesktop.send({ type: "intranet-update.app.download", requestId: newRequestId("appdl") })}
                >
                  <Download size={13} />下载新版本 v{appState.latest.version}
                </button>
              ) : null}
            </div>
          </div>
        </section>

        {/* 3. 内置运行环境扩展包 */}
        <section className="resource-card" aria-label="运行环境扩展包">
          <div className="resource-card-head">
            <span className="resource-card-title"><PackageCheck size={14} /><strong>离线运行环境（按组件按需安装）</strong></span>
            <small>
              {missingCount > 0
                ? `缺 ${missingCount} 项基础环境`
                : activeComponentIds.length > 0 || env?.activeVersion
                  ? `${sourceKindLabel(env?.sourceKind ?? "none")} · 环境完整`
                  : "本机环境完整"}
            </small>
          </div>
          <div className="resource-card-body updates-card-stack">
            <p className="small muted">
              运行环境按 <strong>Git + Bash</strong>、<strong>Python 3（含电脑控制依赖）</strong>、<strong>Node 22 LTS</strong> 拆分为独立组件，
              缺哪项只需单独安装哪一项。仅追加到 PATH 末尾作兜底，不会覆盖本机已安装的开发工具；主程序升级时无需重复下载。
            </p>

            {env?.colocatedZipPath && !env.activeVersion && (
              <div className="updates-colocated-banner">
                <span>检测到程序同目录存在扩展包：<code>{env.colocatedZipPath}</code></span>
                <button
                  type="button"
                  className="primary-button compact-button"
                  disabled={runtimeBusy}
                  onClick={() => void window.piDesktop.send({ type: "intranet-update.runtime.import-local", requestId: newRequestId("colocated"), filePath: env.colocatedZipPath })}
                >
                  一键导入
                </button>
              </div>
            )}

            <div className="updates-env-groups" aria-label="本机运行环境体检">
              {componentGroups.map((group) => {
                const groupMissing = group.rows.some((row) => (row.probe?.source ?? "missing") === "missing");
                const activeComp = activeComponents?.[group.id];
                const remotePkg = componentLatest[group.id];
                const hasCompUpgrade = componentHasUpdate[group.id] === true;
                const isGroupManaged = activeComp?.sourceKind === "managed";
                const isGroupBusy = runtimeBusy && (runtimeState?.activeTaskComponent === group.id || runtimeState?.activeTaskComponent === "all");

                return (
                  <div className="updates-env-group" key={group.id} data-runtime-group={group.id}>
                    <div className="updates-env-group-head">
                      <div className="updates-env-group-title">
                        <strong>{group.title}</strong>
                        <small>
                          {activeComp
                            ? `${sourceKindLabel(activeComp.sourceKind)} v${activeComp.packVersion}`
                            : groupMissing
                              ? "本机缺失，可按需单独安装"
                              : "本机系统已就绪"}
                        </small>
                      </div>
                      <div className="updates-env-group-actions">
                        {remotePkg && (groupMissing || hasCompUpgrade) && (
                          <button
                            type="button"
                            className="primary-button compact-button updates-env-comp-btn"
                            data-runtime-install={group.id}
                            disabled={runtimeBusy}
                            onClick={() => downloadRuntimeComponents([group.id])}
                          >
                            <Download size={12} />
                            {isGroupBusy
                              ? "安装中…"
                              : hasCompUpgrade
                                ? `升级 v${remotePkg.version}（${formatByteSize(remotePkg.size)}）`
                                : `单独安装（${formatByteSize(remotePkg.size)}）`}
                          </button>
                        )}
                        {isGroupManaged && (
                          <button
                            type="button"
                            className="secondary-button compact-button updates-env-comp-btn intranet-store-clear"
                            data-runtime-remove={group.id}
                            disabled={runtimeBusy}
                            onClick={() => removeRuntimeComponent(group.id)}
                          >
                            <Trash2 size={12} />移除
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="updates-env-grid" role="table" aria-label={`${group.title} 检测项`}>
                      {group.rows.map((row) => {
                        const source = row.probe?.source ?? "missing";
                        return (
                          <div className="updates-env-row" key={row.key} role="row" title={row.probe?.path || row.probe?.detail}>
                            <div className="updates-env-name" role="cell">
                              <strong>{row.label}</strong>
                              <small>{row.desc}</small>
                            </div>
                            <div className="updates-env-ver" role="cell">
                              {row.probe?.version || row.probe?.detail || "—"}
                            </div>
                            <div className="updates-env-badge-cell" role="cell">
                              <span className={`updates-source-badge ${source}`}>
                                {sourceBadgeLabel(source)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {runtimeBusy && (
              <div className="updates-progress-wrap">
                <div className="updates-progress-bar">
                  <div
                    className="updates-progress-fill"
                    style={{ width: `${runtimeState?.status === "downloading" ? runtimePercent : 100}%` }}
                  />
                </div>
                <span className="small muted">
                  {runtimeState?.status === "downloading"
                    ? `${runtimeState.progressText ?? "正在下载运行环境…"} ${runtimePercent}%（${formatByteSize(runtimeState.downloadedBytes)} / ${formatByteSize(runtimeState.totalBytes)}）`
                    : (runtimeState?.progressText ?? "正在校验并解压扩展包…")}
                </span>
              </div>
            )}

            {runtimeState?.error && <p className="form-error">{runtimeState.error}</p>}

            <div className="updates-actions-row">
              {runtimeState?.status === "downloading" ? (
                <button
                  type="button"
                  className="secondary-button compact-button"
                  onClick={() => void window.piDesktop.send({ type: "intranet-update.runtime.cancel" })}
                >
                  暂停下载
                </button>
              ) : (
                <>
                  {hasSplitRemote ? (
                    smartTargets.length > 0 ? (
                      <button
                        type="button"
                        className="primary-button compact-button"
                        data-control="updates-runtime-download"
                        disabled={runtimeBusy}
                        onClick={() => downloadRuntimeComponents(smartTargets)}
                      >
                        <Download size={13} />
                        {smartTargets.length === 1
                          ? `仅安装缺失/待更新项：${RUNTIME_COMPONENT_LABELS[smartTargets[0]!]}（${formatByteSize(smartTargetBytes)}）`
                          : `一键按需补齐（${smartTargets.length} 项 · ${formatByteSize(smartTargetBytes)}）`}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        data-control="updates-runtime-download"
                        disabled={runtimeBusy}
                        onClick={() => downloadRuntimeComponents(availableSplitComps)}
                      >
                        <Download size={13} />
                        重新安装全部子包（{availableSplitComps.length} 项）
                      </button>
                    )
                  ) : runtimeState?.latest ? (
                    <button
                      type="button"
                      className={runtimeState.hasUpdate || missingCount > 0 ? "primary-button compact-button" : "secondary-button compact-button"}
                      data-control="updates-runtime-download"
                      disabled={runtimeBusy}
                      onClick={() => downloadRuntimeComponents()}
                    >
                      <Download size={13} />
                      {env?.activeVersion
                        ? runtimeState.hasUpdate
                          ? `升级扩展包到 v${runtimeState.latest.version}（${formatByteSize(runtimeState.latest.size)}）`
                          : `重新下载 v${runtimeState.latest.version}`
                        : `从 PkgStore 下载完整包 v${runtimeState.latest.version}（${formatByteSize(runtimeState.latest.size)}）`}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    data-control="updates-runtime-import"
                    disabled={runtimeBusy}
                    onClick={() => void window.piDesktop.send({ type: "intranet-update.runtime.import-local", requestId: newRequestId("rtimp") })}
                  >
                    <Upload size={13} />导入本地包（单组件 / 整包 .zip）
                  </button>
                  {hasAnyManaged && (
                    <button
                      type="button"
                      className="secondary-button compact-button intranet-store-clear"
                      disabled={runtimeBusy}
                      onClick={() => removeRuntimeComponent()}
                    >
                      <Trash2 size={13} />移除全部扩展包
                    </button>
                  )}
                </>
              )}
            </div>

            <details className="intranet-store-help">
              <summary>管理员指南：如何向 PkgStore 发布新版本与拆分子包？</summary>
              <div>
                <p>将打包产物直接拖入 PkgStore 网页上传即可，客户端按 <code>app</code> 名与版本号自动匹配各独立子包（亦向后兼容传统整包）：</p>
                <pre>{`主程序安装包：app = ${DEFAULT_APP_PKG_NAME}，文件如 ChatAnyTime Setup 3.4.0.exe\nGit + Bash 子包：app = ${defaultRuntimeComponentAppName("git")}，文件如 chatanytime-runtime-git-win-x64-1.0.1.zip\nPython 3 子包：app = ${defaultRuntimeComponentAppName("python")}，文件如 chatanytime-runtime-python-win-x64-1.0.1.zip\nNode.js 子包：app = ${defaultRuntimeComponentAppName("node")}，文件如 chatanytime-runtime-node-win-x64-1.0.1.zip\n兼容三合一整包（可选）：app = ${DEFAULT_RUNTIME_PKG_NAME}，文件如 chatanytime-runtime-win-x64-1.0.1.zip`}</pre>
                <p>可在 GitHub Actions 触发 <code>release-runtime-pack.yml</code>（支持按 <code>components</code> 只构建单项），或本机执行 <code>node scripts/build-runtime-pack.mjs --upload=http://你的PkgStore地址</code> 一键拆分打包并分别上传（加 <code>--only=python</code> 只构建单项，加 <code>--with-full</code> 附带整包）。</p>
              </div>
            </details>
          </div>
        </section>
      </div>
    </div>
  );
}
