import {
  AlertTriangle,
  AppWindow,
  CheckCircle2,
  Download,
  FileArchive,
  FolderOpen,
  LayoutGrid,
  Loader2,
  Package,
  Server,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Store,
  Terminal,
  UploadCloud,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  GALLERY_CAPABILITY_DESCRIPTIONS,
  GALLERY_CAPABILITY_LABELS,
  GALLERY_KIND_LABELS,
  GALLERY_PANEL_MODE_LABELS,
  isManagedGalleryApp,
  panelMode,
  type GalleryApp,
  type GalleryCapability,
  type GallerySetupRuntime
} from "../../../shared/gallery";
import { isStaticMarketUrl } from "../../../shared/gallery-market";
import {
  composeGalleryPortabilityFixMessage,
  detectHardcodedLocalPaths,
  GALLERY_APP_DIR_PLACEHOLDER
} from "../../../shared/gallery-command";
import {
  GALLERY_PACKAGE_EXT,
  normalizeWorkSlug,
  normalizeWorkVersion,
  PACKAGE_IGNORED_DIRS,
  suggestWorkSlug,
  type GalleryExportPreview,
  type GalleryExportResult,
  type GalleryExportRootMode,
  type GalleryImportConflictMode,
  type GalleryImportInspectResult
} from "../../../shared/gallery-package";
import { useDesktopStore } from "../store";
import { useOverlayLayer } from "../lib/overlay-layers";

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

function nextReqId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseListInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，、\n]/u)) {
    const item = part.trim().replace(/^#+/u, "");
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * 「分享作品」导出对话框：打包成标准 `.catapp` 作品包，自动剔除本机路径、依赖目录与敏感文件。
 */
export function GalleryShareDialog({
  app,
  onAskAiFix,
  onClose
}: {
  app: GalleryApp;
  onAskAiFix?(app: GalleryApp, prompt: string): void;
  onClose(): void;
}): ReactNode {
  const packageEvent = useDesktopStore((state) => state.galleryPackageEvent);
  const marketConfig = useDesktopStore((state) => state.galleryMarketSource.config);
  const marketPublishEvent = useDesktopStore((state) => state.galleryMarket.publishEvent);
  const [rootMode, setRootMode] = useState<GalleryExportRootMode>("entry-dir");
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState<string>();
  const [preview, setPreview] = useState<GalleryExportPreview>();
  const previewReqRef = useRef<string>("");

  const [slug, setSlug] = useState(() => app.package?.slug ?? suggestWorkSlug(app.title, app.id));
  const [version, setVersion] = useState(() => app.package?.version ?? "1.0.0");
  const [title, setTitle] = useState(app.title);
  const [author, setAuthor] = useState(app.package?.author ?? "");
  const [description, setDescription] = useState(app.description ?? "");
  const [tagsText, setTagsText] = useState((app.tags ?? []).join(", "));
  const [runtimeHintsText, setRuntimeHintsText] = useState("");
  const hintsTouchedRef = useRef(false);
  const [exportCommand, setExportCommand] = useState(app.command ?? "");
  const commandTouchedRef = useRef(false);
  const [enableSetup, setEnableSetup] = useState(() => Boolean(app.package?.setup?.command));
  const [setupRuntime, setSetupRuntime] = useState<GallerySetupRuntime>(() => app.package?.setup?.runtime ?? "node");
  const [setupCommand, setSetupCommand] = useState(() => app.package?.setup?.command ?? "");
  const [setupUseVenv, setSetupUseVenv] = useState(() => app.package?.setup?.useVenv !== false);
  const setupTouchedRef = useRef(false);
  const [allowLocalPaths, setAllowLocalPaths] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string>();
  const [exported, setExported] = useState<GalleryExportResult>();
  const exportReqRef = useRef<string>("");

  const [showMarketPublish, setShowMarketPublish] = useState(false);
  const [marketChangelog, setMarketChangelog] = useState("");
  const [marketToken, setMarketToken] = useState("");
  const [marketOverwrite, setMarketOverwrite] = useState(false);
  const [publishingMarket, setPublishingMarket] = useState(false);
  const [publishMarketError, setPublishMarketError] = useState<string>();
  const [publishedMarket, setPublishedMarket] = useState<{ slug: string; version: string; marketBaseUrl: string; replaced?: boolean; fileCount: number; archiveBytes: number }>();
  const publishReqRef = useRef<string>("");

  const canPublishToMarket = Boolean(marketConfig && !isStaticMarketUrl(marketConfig.baseUrl));
  const canAskAiFix = Boolean(onAskAiFix) && !app.builtin && !isManagedGalleryApp(app);

  useOverlayLayer(true);

  useEffect(() => {
    const reqId = nextReqId("gallery-export-preview");
    previewReqRef.current = reqId;
    setPreviewLoading(true);
    setPreviewError(undefined);
    void window.piDesktop.send({
      type: "gallery.export.preview",
      requestId: reqId,
      appId: app.id,
      rootMode
    }).catch((error) => {
      if (previewReqRef.current !== reqId) return;
      setPreviewLoading(false);
      setPreviewError(error instanceof Error ? error.message : String(error));
    });
  }, [app.id, rootMode]);

  useEffect(() => {
    if (!packageEvent) return;
    if (packageEvent.kind === "export-preview" && packageEvent.requestId === previewReqRef.current) {
      setPreviewLoading(false);
      if (packageEvent.ok) {
        setPreview(packageEvent.preview);
        setPreviewError(undefined);
        if (!hintsTouchedRef.current) {
          setRuntimeHintsText(packageEvent.preview.runtimeHints.join(", "));
        }
        if (!commandTouchedRef.current && packageEvent.preview.commandCheck) {
          setExportCommand(packageEvent.preview.commandCheck.suggestedCommand);
        }
        if (!setupTouchedRef.current && packageEvent.preview.detectedSetup) {
          setEnableSetup(true);
          setSetupCommand(packageEvent.preview.detectedSetup.command);
          setSetupRuntime(packageEvent.preview.detectedSetup.runtime ?? "custom");
          setSetupUseVenv(packageEvent.preview.detectedSetup.useVenv !== false);
        }
      } else {
        setPreview(undefined);
        setPreviewError(packageEvent.error);
      }
    } else if (packageEvent.kind === "export" && packageEvent.requestId === exportReqRef.current) {
      setExporting(false);
      if (packageEvent.ok) {
        setExported(packageEvent.outcome);
        setExportError(undefined);
      } else {
        setExportError(packageEvent.error);
      }
    }
  }, [packageEvent]);

  useEffect(() => {
    if (!marketPublishEvent || marketPublishEvent.requestId !== publishReqRef.current) return;
    setPublishingMarket(false);
    if (marketPublishEvent.ok) {
      setPublishedMarket({
        slug: marketPublishEvent.slug,
        version: marketPublishEvent.version,
        marketBaseUrl: marketPublishEvent.marketBaseUrl,
        replaced: marketPublishEvent.replaced,
        fileCount: marketPublishEvent.fileCount,
        archiveBytes: marketPublishEvent.archiveBytes
      });
      setPublishMarketError(undefined);
    } else {
      setPublishMarketError(marketPublishEvent.error);
    }
  }, [marketPublishEvent]);

  const slugValid = Boolean(normalizeWorkSlug(slug));
  const versionValid = Boolean(normalizeWorkVersion(version));
  const hasAppCommand = app.kind !== "file" && Boolean(app.command?.trim());
  const panelMissingCommand = app.kind === "panel" && Boolean(app.url?.trim()) && !exportCommand.trim();
  const liveCommandIssues = useMemo(
    () => (hasAppCommand
      ? detectHardcodedLocalPaths(exportCommand, {
          packageRoot: preview?.packageRoot,
          workspaceRoot: app.workspace,
          ignoredDirs: PACKAGE_IGNORED_DIRS
        })
      : []),
    [hasAppCommand, exportCommand, preview?.packageRoot, app.workspace]
  );
  const canConfigureSetup = app.kind === "server" || app.kind === "panel";
  const activeSetupCommand = canConfigureSetup && enableSetup ? setupCommand.trim() : "";
  const liveSetupIssues = useMemo(
    () => (activeSetupCommand
      ? detectHardcodedLocalPaths(activeSetupCommand, {
          packageRoot: preview?.packageRoot,
          workspaceRoot: app.workspace,
          ignoredDirs: PACKAGE_IGNORED_DIRS
        })
      : []),
    [activeSetupCommand, preview?.packageRoot, app.workspace]
  );
  const setupCommandEmpty = canConfigureSetup && enableSetup && !setupCommand.trim();
  const blockedByLocalPaths = (liveCommandIssues.length > 0 || liveSetupIssues.length > 0) && !allowLocalPaths;
  const canExport = !previewLoading && !exporting && !publishingMarket && Boolean(preview) && !preview?.limitError && !panelMissingCommand && !setupCommandEmpty && !blockedByLocalPaths && slugValid && versionValid && Boolean(title.trim());

  const handleAskAiFix = (rejectionError?: string): void => {
    if (!onAskAiFix || !canAskAiFix) return;
    const prompt = composeGalleryPortabilityFixMessage({
      app,
      ...(preview?.packageRoot ? { packageRoot: preview.packageRoot } : {}),
      ...(hasAppCommand ? { exportCommand } : {}),
      ...(liveCommandIssues.length > 0 ? { commandIssues: liveCommandIssues } : {}),
      ...(preview?.scriptPathWarnings && preview.scriptPathWarnings.length > 0 ? { scriptWarnings: preview.scriptPathWarnings } : {}),
      ...(rejectionError ? { rejectionError } : {})
    });
    onAskAiFix(app, prompt);
  };

  const buildExportOptions = () => ({
    appId: app.id,
    slug: normalizeWorkSlug(slug)!,
    version: normalizeWorkVersion(version)!,
    title: title.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    ...(author.trim() ? { author: author.trim() } : {}),
    tags: parseListInput(tagsText),
    runtimeHints: parseListInput(runtimeHintsText),
    rootMode: preview!.rootMode,
    ...(hasAppCommand ? { command: exportCommand.trim() } : {}),
    ...(canConfigureSetup
      ? {
          setup: enableSetup && setupCommand.trim()
            ? {
                command: setupCommand.trim(),
                runtime: setupRuntime,
                ...(setupRuntime === "python" ? { useVenv: setupUseVenv } : {})
              }
            : null
        }
      : {}),
    ...(allowLocalPaths ? { allowLocalPaths: true } : {})
  });

  const handlePublishToMarket = (): void => {
    if (!canExport || !preview || !canPublishToMarket) return;
    const reqId = nextReqId("gallery-market-publish");
    publishReqRef.current = reqId;
    setPublishingMarket(true);
    setPublishMarketError(undefined);
    setPublishedMarket(undefined);
    void window.piDesktop.send({
      type: "gallery-market.publish",
      requestId: reqId,
      options: buildExportOptions(),
      ...(marketChangelog.trim() ? { changelog: marketChangelog.trim() } : {}),
      ...(marketToken.trim() ? { token: marketToken.trim() } : {}),
      ...(marketOverwrite ? { overwrite: true } : {})
    }).catch((error) => {
      if (publishReqRef.current !== reqId) return;
      setPublishingMarket(false);
      setPublishMarketError(error instanceof Error ? error.message : String(error));
    });
  };

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!canExport || !preview) return;
    setExportError(undefined);
    const normalizedSlug = normalizeWorkSlug(slug)!;
    const normalizedVersion = normalizeWorkVersion(version)!;
    const suggestedName = `${normalizedSlug}-${normalizedVersion}${GALLERY_PACKAGE_EXT}`;
    const picker = window.piDesktop.galleryChooseExportPath;
    if (!picker) {
      setExportError("当前环境不支持导出作品包");
      return;
    }
    const chosen = await picker(suggestedName).catch((error) => {
      setExportError(error instanceof Error ? error.message : String(error));
      return undefined;
    });
    if (!chosen || chosen.canceled || !chosen.filePath) return;

    const reqId = nextReqId("gallery-export");
    exportReqRef.current = reqId;
    setExporting(true);
    setExported(undefined);
    void window.piDesktop.send({
      type: "gallery.export",
      requestId: reqId,
      outputPath: chosen.filePath,
      options: buildExportOptions()
    }).catch((error) => {
      if (exportReqRef.current !== reqId) return;
      setExporting(false);
      setExportError(error instanceof Error ? error.message : String(error));
    });
  };

  return (
    <div className="modal-backdrop permission-backdrop" onClick={onClose}>
      <div className="gallery-package-dialog" role="dialog" aria-modal="true" aria-label={`分享作品「${app.title}」`} onClick={(event) => event.stopPropagation()}>
        <header className="gallery-package-dialog-head">
          <div className="gallery-package-head-title">
            <Share2 size={17} />
            <h2>分享作品 · 导出 {GALLERY_PACKAGE_EXT}</h2>
          </div>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭分享弹窗" onClick={onClose}><X size={16} /></button>
        </header>

        <form className="gallery-package-form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="gallery-package-body">
            <div className="gallery-package-summary">
              <div className="gallery-package-summary-row">
                <span className="gallery-package-pill">{GALLERY_KIND_LABELS[app.kind]}</span>
                {preview?.hasCommand ? (
                  <span className="gallery-package-pill is-warn"><Terminal size={11} />含本地启动命令</span>
                ) : preview && preview.capabilities.length > 0 ? (
                  <span className="gallery-package-pill is-cap"><Sparkles size={11} />含平台底座能力</span>
                ) : (
                  <span className="gallery-package-pill is-safe"><ShieldCheck size={11} />纯前端 · 开箱即用</span>
                )}
                {preview?.hasCover && <span className="gallery-package-pill">已附带封面</span>}
                {preview?.hasReadme && <span className="gallery-package-pill">已附带 README</span>}
                {activeSetupCommand && <span className="gallery-package-pill is-warn"><Package size={11} />安装时自动装依赖</span>}
              </div>

              {previewLoading ? (
                <div className="gallery-package-loading"><Loader2 size={14} className="spinning" />正在扫描作品目录并检查敏感文件…</div>
              ) : previewError ? (
                <div className="gallery-package-error"><AlertTriangle size={14} />{previewError}</div>
              ) : preview ? (
                <div className="gallery-package-scan">
                  <div className="gallery-package-scan-line">
                    <FolderOpen size={13} />
                    <span>打包目录：<code>{preview.packageRoot}</code>（共 <strong>{preview.fileCount}</strong> 个文件，未压缩 <strong>{formatBytes(preview.totalBytes)}</strong>，入口 <code>{preview.entryInPackage}</code>）</span>
                  </div>
                  {preview.canSwitchToWorkspace && (
                    <div className="gallery-package-root-switch" role="radiogroup" aria-label="打包范围">
                      <label>
                        <input type="radio" name="rootMode" checked={preview.rootMode === "entry-dir"} onChange={() => setRootMode("entry-dir")} />
                        仅入口所在子目录（推荐，精简干净）
                      </label>
                      <label>
                        <input type="radio" name="rootMode" checked={preview.rootMode === "workspace"} onChange={() => setRootMode("workspace")} />
                        整个工作区目录（当跨目录引用公共文件时选此项）
                      </label>
                    </div>
                  )}
                  {preview.skippedDirs.length > 0 && (
                    <p className="gallery-package-hint">已自动排除目录：{preview.skippedDirs.slice(0, 6).join("、")}{preview.skippedDirs.length > 6 ? ` 等 ${preview.skippedDirs.length} 项` : ""}</p>
                  )}
                  {preview.skippedSensitiveFiles.length > 0 && (
                    <p className="gallery-package-warn-inline">
                      <ShieldAlert size={13} />为保护隐私，已自动跳过 {preview.skippedSensitiveFiles.length} 个敏感/环境文件：{preview.skippedSensitiveFiles.slice(0, 5).join("、")}
                    </p>
                  )}
                  {preview.scriptPathWarnings && preview.scriptPathWarnings.length > 0 && (
                    <div className="gallery-package-warn-inline gallery-script-path-warn">
                      <AlertTriangle size={13} />
                      <div style={{ display: "grid", gap: 6, flex: 1 }}>
                        <div>
                          <strong>检测到打包脚本内硬编码了本机路径</strong>（他人下载后运行可能失败，建议改为相对路径或读取环境变量 <code>PIDESKTOP_APP_DIR</code>）：
                          <ul className="gallery-command-issue-list">
                            {preview.scriptPathWarnings.slice(0, 5).map((item) => (
                              <li key={`${item.file}:${item.line}:${item.path}`}>
                                <code>{item.file}:{item.line}</code> → <code>{item.path}</code>
                              </li>
                            ))}
                            {preview.scriptPathWarnings.length > 5 && <li>等共 {preview.scriptPathWarnings.length} 处</li>}
                          </ul>
                        </div>
                        {canAskAiFix && (
                          <div>
                            <button type="button" className="secondary-button compact-button" onClick={() => handleAskAiFix()}>
                              <Sparkles size={12} />让 AI 自动修复脚本路径
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {preview.limitError && (
                    <div className="gallery-package-error"><AlertTriangle size={14} />{preview.limitError}</div>
                  )}
                </div>
              ) : null}
            </div>

            {hasAppCommand && (
              <div className="gallery-package-summary gallery-command-box">
                <div className="gallery-package-summary-row" style={{ justifyContent: "space-between" }}>
                  <span className="gallery-command-title"><Terminal size={12} />打包启动命令（便携校验）</span>
                  {preview?.commandCheck?.rewritten && exportCommand !== preview.commandCheck.suggestedCommand && (
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      onClick={() => {
                        commandTouchedRef.current = false;
                        setExportCommand(preview.commandCheck!.suggestedCommand);
                        setAllowLocalPaths(false);
                      }}
                    >
                      恢复自动便携命令
                    </button>
                  )}
                </div>
                {preview?.commandCheck?.rewritten && (
                  <div className="gallery-command-rewritten">
                    <CheckCircle2 size={13} />
                    <div>
                      <strong>已自动转换原命令中的本机路径</strong>（不影响本地原配置，仅作用于导出的作品包）：
                      <ul className="gallery-command-issue-list">
                        {preview.commandCheck.changes.map((item) => <li key={item}>{item}</li>)}
                      </ul>
                    </div>
                  </div>
                )}
                <div className="field">
                  <label htmlFor="gallery-share-command">
                    最终打包命令（支持相对路径与 <code>{GALLERY_APP_DIR_PLACEHOLDER}</code> 占位符，运行时自动展开为下载方目录）
                  </label>
                  <input
                    id="gallery-share-command"
                    className="gallery-command-input"
                    value={exportCommand}
                    onChange={(e) => {
                      commandTouchedRef.current = true;
                      setExportCommand(e.target.value);
                    }}
                    placeholder="如：node server.mjs 或 node &quot;${APP_DIR}/server.mjs&quot;"
                  />
                  {panelMissingCommand && <span className="field-error">面板作品已配置探活地址，启动命令不能为空</span>}
                </div>
                {liveCommandIssues.length > 0 && (
                  <div className="gallery-package-warn-inline gallery-script-path-warn">
                    <AlertTriangle size={13} />
                    <div style={{ display: "grid", gap: 6, flex: 1 }}>
                      <strong>启动命令仍包含本机绝对路径或被排除目录，他人下载后将无法直接运行：</strong>
                      <ul className="gallery-command-issue-list">
                        {liveCommandIssues.map((issue) => <li key={`${issue.reason}:${issue.path}`}>{issue.message}</li>)}
                      </ul>
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <label className="gallery-cap-check">
                          <input type="checkbox" checked={allowLocalPaths} onChange={(e) => setAllowLocalPaths(e.target.checked)} />
                          <span>我确认上述路径在目标用户机器上同样存在，仍按此命令导出</span>
                        </label>
                        {canAskAiFix && (
                          <button type="button" className="secondary-button compact-button" onClick={() => handleAskAiFix()}>
                            <Sparkles size={12} />让 AI 自动修复
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {canConfigureSetup && (
              <div className="gallery-package-summary gallery-command-box">
                <div className="gallery-package-summary-row" style={{ justifyContent: "space-between" }}>
                  <label className="gallery-cap-check" style={{ fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={enableSetup}
                      onChange={(e) => {
                        setupTouchedRef.current = true;
                        setEnableSetup(e.target.checked);
                        if (e.target.checked && !setupCommand.trim()) {
                          setSetupCommand(preview?.detectedSetup?.command ?? (setupRuntime === "python" ? "pip install -r requirements.txt" : "npm install --omit=dev"));
                        }
                      }}
                    />
                    <span>安装时自动安装依赖（npm / pip 等）</span>
                  </label>
                  {preview?.detectedSetup && (
                    <span className="gallery-package-pill">已自动检测到依赖文件</span>
                  )}
                </div>
                {enableSetup && (
                  <>
                    <div className="gallery-package-grid">
                      <div className="field">
                        <label htmlFor="gallery-share-setup-runtime">依赖运行时</label>
                        <select
                          id="gallery-share-setup-runtime"
                          value={setupRuntime}
                          onChange={(e) => {
                            const next = e.target.value as GallerySetupRuntime;
                            setupTouchedRef.current = true;
                            setSetupRuntime(next);
                            if (!setupCommand.trim() || setupCommand === "npm install --omit=dev" || setupCommand === "pip install -r requirements.txt") {
                              setSetupCommand(next === "python" ? "pip install -r requirements.txt" : next === "node" ? "npm install --omit=dev" : "");
                            }
                          }}
                        >
                          <option value="node">Node.js（npm / pnpm）</option>
                          <option value="python">Python（pip / 自动独立 .venv）</option>
                          <option value="custom">自定义命令</option>
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="gallery-share-setup-cmd">依赖安装命令</label>
                        <input
                          id="gallery-share-setup-cmd"
                          className="gallery-command-input"
                          value={setupCommand}
                          onChange={(e) => {
                            setupTouchedRef.current = true;
                            setSetupCommand(e.target.value);
                          }}
                          placeholder={setupRuntime === "python" ? "pip install -r requirements.txt" : "npm install --omit=dev"}
                        />
                        {setupCommandEmpty && <span className="field-error">已勾选自动安装依赖，请填写安装命令</span>}
                      </div>
                    </div>
                    {setupRuntime === "python" && (
                      <label className="gallery-cap-check">
                        <input
                          type="checkbox"
                          checked={setupUseVenv}
                          onChange={(e) => {
                            setupTouchedRef.current = true;
                            setSetupUseVenv(e.target.checked);
                          }}
                        />
                        <span>自动在作品目录创建并使用独立 <code>.venv</code> 虚拟环境（推荐，运行时自动注入 <code>PATH</code>）</span>
                      </label>
                    )}
                    {liveSetupIssues.length > 0 && (
                      <div className="gallery-package-warn-inline">
                        <AlertTriangle size={13} />
                        <span>依赖安装命令包含本机绝对路径或排除目录：{liveSetupIssues.map((item) => item.path).join("、")}</span>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="gallery-package-grid">
              <div className="field">
                <label htmlFor="gallery-share-slug">作品标识（slug，用于升级与市场匹配）</label>
                <input id="gallery-share-slug" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="如 pomodoro-pet" />
                {!slugValid && <span className="field-error">仅限小写字母/数字/连字符/下划线/点，以字母或数字开头</span>}
              </div>
              <div className="field">
                <label htmlFor="gallery-share-version">版本号（semver）</label>
                <input id="gallery-share-version" value={version} onChange={(e) => setVersion(e.target.value)} placeholder="1.0.0" />
                {!versionValid && <span className="field-error">需为 x.y.z 格式（如 1.0.0）</span>}
              </div>
              <div className="field">
                <label htmlFor="gallery-share-title">作品标题</label>
                <input id="gallery-share-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="作品名称" />
              </div>
              <div className="field">
                <label htmlFor="gallery-share-author">作者（可选）</label>
                <input id="gallery-share-author" value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="你的昵称或团队名" />
              </div>
            </div>

            <div className="field">
              <label htmlFor="gallery-share-desc">简介（可选）</label>
              <textarea id="gallery-share-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="一句话介绍这个作品的玩法或用途" />
            </div>

            <div className="gallery-package-grid">
              <div className="field">
                <label htmlFor="gallery-share-tags">标签（逗号分隔，最多 8 个）</label>
                <input id="gallery-share-tags" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="效率, 桌宠, 面板" />
              </div>
              {(app.kind === "server" || Boolean(app.command?.trim())) && (
                <div className="field">
                  <label htmlFor="gallery-share-hints">依赖运行环境提示（可选）</label>
                  <input
                    id="gallery-share-hints"
                    value={runtimeHintsText}
                    onChange={(e) => { hintsTouchedRef.current = true; setRuntimeHintsText(e.target.value); }}
                    placeholder="如 node>=20, python3"
                  />
                </div>
              )}
            </div>

            <p className="gallery-package-hint">
              导出时会自动剥离本机路径、模型绑定与个人面板数据；别人导入后将自动安装到平台托管目录，无需配置开发工作区。
            </p>

            {canPublishToMarket && marketConfig ? (
              <div className="gallery-package-summary">
                <div className="gallery-package-summary-row" style={{ justifyContent: "space-between" }}>
                  <span className="gallery-package-pill"><Store size={11} />目标市场：{marketConfig.name || marketConfig.baseUrl}</span>
                  <button type="button" className="secondary-button compact-button" onClick={() => setShowMarketPublish((v) => !v)}>
                    {showMarketPublish ? "收起上架选项" : "填写更新日志 / 口令"}
                  </button>
                </div>
                {showMarketPublish && (
                  <div className="gallery-package-grid">
                    <div className="field">
                      <label htmlFor="gallery-market-changelog">版本更新日志（可选）</label>
                      <input id="gallery-market-changelog" value={marketChangelog} onChange={(e) => setMarketChangelog(e.target.value)} placeholder="本次更新了什么" />
                    </div>
                    <div className="field">
                      <label htmlFor="gallery-market-token">上传口令 Token（若服务端已启用）</label>
                      <input id="gallery-market-token" type="password" value={marketToken} onChange={(e) => setMarketToken(e.target.value)} placeholder="仅本次上传使用，不落盘" />
                    </div>
                    <label className="gallery-cap-check" style={{ gridColumn: "1 / -1" }}>
                      <input type="checkbox" checked={marketOverwrite} onChange={(e) => setMarketOverwrite(e.target.checked)} />
                      <span>若市场上已存在相同版本号（v{version}），允许覆盖</span>
                    </label>
                  </div>
                )}
              </div>
            ) : (
              <p className="gallery-package-hint">
                提示：在「作品墙 → 作品市场」配置动态市场服务端地址后，可直接在此一键上架到作品市场。
              </p>
            )}

            {exportError && (
              <div className="gallery-package-error">
                <AlertTriangle size={14} />
                <div style={{ display: "grid", gap: 6, flex: 1 }}>
                  <span>{exportError}</span>
                  {canAskAiFix && /路径|命令|APP_DIR/u.test(exportError) && (
                    <div>
                      <button type="button" className="secondary-button compact-button" onClick={() => handleAskAiFix(exportError)}>
                        <Sparkles size={12} />直接交给 AI 自动修复
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
            {publishMarketError && (
              <div className="gallery-package-error">
                <AlertTriangle size={14} />
                <div style={{ display: "grid", gap: 6, flex: 1 }}>
                  <span>{publishMarketError}</span>
                  {canAskAiFix && /路径|命令|APP_DIR/u.test(publishMarketError) && (
                    <div>
                      <button type="button" className="secondary-button compact-button" onClick={() => handleAskAiFix(publishMarketError)}>
                        <Sparkles size={12} />直接交给 AI 自动修复
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
            {exported && (
              <div className="gallery-package-success">
                <CheckCircle2 size={15} />
                <div>
                  <strong>导出成功</strong>
                  <div className="gallery-package-success-meta">
                    <code>{exported.outputPath}</code> · {exported.fileCount} 个文件 · 归档 {formatBytes(exported.archiveBytes)}
                  </div>
                </div>
              </div>
            )}
            {publishedMarket && (
              <div className="gallery-package-success">
                <CheckCircle2 size={15} />
                <div>
                  <strong>{publishedMarket.replaced ? "已覆盖更新到作品市场" : "已成功上架到作品市场"}</strong>
                  <div className="gallery-package-success-meta">
                    <code>{publishedMarket.slug}</code> v{publishedMarket.version} → <code>{publishedMarket.marketBaseUrl}</code>（{publishedMarket.fileCount} 个文件，{formatBytes(publishedMarket.archiveBytes)}）
                  </div>
                </div>
              </div>
            )}
          </div>

          <footer className="gallery-package-footer">
            <button type="button" className="secondary-button" onClick={onClose}>{exported || publishedMarket ? "完成" : "取消"}</button>
            <button type="submit" className={canPublishToMarket ? "secondary-button" : "primary-button"} disabled={!canExport}>
              {exporting ? <><Loader2 size={13} className="spinning" />正在打包…</> : <><FileArchive size={13} />导出 {GALLERY_PACKAGE_EXT}</>}
            </button>
            {canPublishToMarket && (
              <button type="button" className="primary-button" disabled={!canExport} onClick={handlePublishToMarket}>
                {publishingMarket ? <><Loader2 size={13} className="spinning" />正在上架…</> : <><UploadCloud size={13} />发布到作品市场</>}
              </button>
            )}
          </footer>
        </form>
      </div>
    </div>
  );
}

export interface GalleryImportDialogProps {
  /** 本地导入：传入磁盘路径，弹窗自动发起只读安全预检。 */
  packagePath?: string;
  /** 市场安装：下载并预检完成的结果直接传入，跳过二次预检。 */
  initialInspect?: GalleryImportInspectResult;
  source: "imported" | "market";
  marketBaseUrl?: string;
  onImported?(app: GalleryApp): void;
  onClose(): void;
}

/**
 * 「导入作品」安全确认对话框（本地 `.catapp` 导入与作品市场安装共用同一套门禁）：
 * - 展示作品清单、封面、文件数、README 摘要；
 * - 面板底座能力允许用户逐项勾选授权；
 * - 含本地启动命令的作品强制展示完整命令并要求显式勾选信任；
 * - 同 slug 冲突时支持「覆盖升级（保留原 appId 与面板数据）」或「安装为新副本」。
 */
export function GalleryImportDialog({ packagePath, initialInspect, source, marketBaseUrl, onImported, onClose }: GalleryImportDialogProps): ReactNode {
  const packageEvent = useDesktopStore((state) => state.galleryPackageEvent);
  const packageProgress = useDesktopStore((state) => state.galleryPackageProgress);
  const [inspectLoading, setInspectLoading] = useState(!initialInspect);
  const [inspectError, setInspectError] = useState<string>();
  const [inspect, setInspect] = useState<GalleryImportInspectResult | undefined>(initialInspect);
  const inspectReqRef = useRef<string>("");

  const [approvedCaps, setApprovedCaps] = useState<GalleryCapability[]>(() => initialInspect?.manifest.capabilities ? [...initialInspect.manifest.capabilities] : []);
  const [trustCommand, setTrustCommand] = useState(false);
  const [commandOverride, setCommandOverride] = useState(() => initialInspect?.manifest.service?.command ?? "");
  const [trustSetup, setTrustSetup] = useState(false);
  const [skipSetup, setSkipSetup] = useState(false);
  const [setupCommandOverride, setSetupCommandOverride] = useState(() => initialInspect?.manifest.service?.setup?.command ?? "");
  const [conflictMode, setConflictMode] = useState<GalleryImportConflictMode>("upgrade");
  const [showReadme, setShowReadme] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [commitError, setCommitError] = useState<string>();
  const [commitSetupLog, setCommitSetupLog] = useState<string>();
  const commitReqRef = useRef<string>("");
  const logPreRef = useRef<HTMLPreElement | null>(null);

  useOverlayLayer(true);

  useEffect(() => {
    if (initialInspect) {
      setInspect(initialInspect);
      setInspectLoading(false);
      setApprovedCaps(initialInspect.manifest.capabilities ? [...initialInspect.manifest.capabilities] : []);
      setCommandOverride(initialInspect.manifest.service?.command ?? "");
      setSetupCommandOverride(initialInspect.manifest.service?.setup?.command ?? "");
      setTrustSetup(false);
      setSkipSetup(false);
      setConflictMode(initialInspect.conflict && initialInspect.conflict.existingKind !== initialInspect.manifest.kind ? "copy" : "upgrade");
      return;
    }
    if (!packagePath) return;
    const reqId = nextReqId("gallery-import-inspect");
    inspectReqRef.current = reqId;
    setInspectLoading(true);
    setInspectError(undefined);
    void window.piDesktop.send({
      type: "gallery.import.inspect",
      requestId: reqId,
      packagePath,
      ...(marketBaseUrl ? { marketBaseUrl } : {})
    }).catch((error) => {
      if (inspectReqRef.current !== reqId) return;
      setInspectLoading(false);
      setInspectError(error instanceof Error ? error.message : String(error));
    });
  }, [packagePath, initialInspect, marketBaseUrl]);

  useEffect(() => {
    if (!packageEvent) return;
    if (packageEvent.kind === "import-inspect" && packageEvent.requestId === inspectReqRef.current) {
      setInspectLoading(false);
      if (packageEvent.ok) {
        setInspect(packageEvent.inspect);
        setInspectError(undefined);
        setApprovedCaps(packageEvent.inspect.manifest.capabilities ? [...packageEvent.inspect.manifest.capabilities] : []);
        setCommandOverride(packageEvent.inspect.manifest.service?.command ?? "");
        setSetupCommandOverride(packageEvent.inspect.manifest.service?.setup?.command ?? "");
        setTrustSetup(false);
        setSkipSetup(false);
        setConflictMode(packageEvent.inspect.conflict && packageEvent.inspect.conflict.existingKind !== packageEvent.inspect.manifest.kind ? "copy" : "upgrade");
      } else {
        setInspect(undefined);
        setInspectError(packageEvent.error);
      }
    } else if (packageEvent.kind === "import-commit" && packageEvent.requestId === commitReqRef.current) {
      setCommitting(false);
      setCancelling(false);
      if (packageEvent.ok) {
        onImported?.(packageEvent.outcome.app);
        onClose();
      } else {
        setCommitError(packageEvent.error);
        setCommitSetupLog(packageEvent.setupLog);
      }
    }
  }, [packageEvent, onClose, onImported]);

  const activeProgress = committing && packageProgress && packageProgress.requestId === commitReqRef.current
    ? packageProgress
    : undefined;

  useEffect(() => {
    if (logPreRef.current) {
      logPreRef.current.scrollTop = logPreRef.current.scrollHeight;
    }
  }, [activeProgress?.logTail, commitSetupLog]);

  const manifest = inspect?.manifest;
  const hasCommand = Boolean(manifest?.service?.command?.trim());
  const declaredSetup = manifest?.service?.setup;
  const hasSetup = Boolean(declaredSetup?.command?.trim());
  const liveImportCommandIssues = useMemo(
    () => (hasCommand ? detectHardcodedLocalPaths(commandOverride, { ignoredDirs: PACKAGE_IGNORED_DIRS }) : []),
    [hasCommand, commandOverride]
  );
  const declaredCaps = manifest?.kind === "panel" ? (manifest.capabilities ?? []) : [];
  const kindMismatchConflict = Boolean(inspect?.conflict && manifest && inspect.conflict.existingKind !== manifest.kind);

  const canCommit = useMemo(() => {
    if (!inspect || !manifest || inspectLoading || committing) return false;
    if (hasCommand && (!trustCommand || !commandOverride.trim())) return false;
    if (hasSetup && !skipSetup && (!trustSetup || !setupCommandOverride.trim())) return false;
    if (kindMismatchConflict && conflictMode === "upgrade") return false;
    return true;
  }, [inspect, manifest, inspectLoading, committing, hasCommand, trustCommand, commandOverride, hasSetup, skipSetup, trustSetup, setupCommandOverride, kindMismatchConflict, conflictMode]);

  const toggleCap = (cap: GalleryCapability): void => {
    setApprovedCaps((prev) => (prev.includes(cap) ? prev.filter((item) => item !== cap) : [...prev, cap]));
  };

  const handleCancelInstall = (): void => {
    if (!committing || !commitReqRef.current) return;
    setCancelling(true);
    void window.piDesktop.send({
      type: "gallery.import.cancel",
      requestId: commitReqRef.current
    }).catch(() => undefined);
  };

  const handleConfirm = (): void => {
    if (!canCommit || !inspect) return;
    const reqId = nextReqId("gallery-import-commit");
    commitReqRef.current = reqId;
    setCommitting(true);
    setCancelling(false);
    setCommitError(undefined);
    setCommitSetupLog(undefined);
    void window.piDesktop.send({
      type: "gallery.import.commit",
      requestId: reqId,
      options: {
        packagePath: inspect.packagePath,
        ...(declaredCaps.length > 0 ? { approvedCapabilities: approvedCaps } : {}),
        ...(hasCommand ? { trustCommand } : {}),
        ...(hasCommand && commandOverride.trim() && commandOverride.trim() !== manifest?.service?.command?.trim()
          ? { commandOverride: commandOverride.trim() }
          : {}),
        ...(hasSetup
          ? skipSetup
            ? { skipSetup: true }
            : {
                trustSetup,
                ...(setupCommandOverride.trim() && setupCommandOverride.trim() !== declaredSetup?.command?.trim()
                  ? { setupCommandOverride: setupCommandOverride.trim() }
                  : {})
              }
          : {}),
        conflictMode,
        ...(conflictMode === "upgrade" && inspect.conflict ? { targetAppId: inspect.conflict.existingAppId } : {}),
        source,
        ...(source === "market" && marketBaseUrl ? { marketBaseUrl } : {})
      }
    }).catch((error) => {
      if (commitReqRef.current !== reqId) return;
      setCommitting(false);
      setCancelling(false);
      setCommitError(error instanceof Error ? error.message : String(error));
    });
  };

  return (
    <div className="modal-backdrop permission-backdrop" onClick={() => { if (!committing) onClose(); }}>
      <div className="gallery-package-dialog" role="dialog" aria-modal="true" aria-label={source === "market" ? "安装市场作品" : "导入作品包"} onClick={(event) => event.stopPropagation()}>
        <header className="gallery-package-dialog-head">
          <div className="gallery-package-head-title">
            {source === "market" ? <Download size={17} /> : <Package size={17} />}
            <h2>{source === "market" ? "安装作品市场作品" : `导入作品包（${GALLERY_PACKAGE_EXT}）`}</h2>
          </div>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭导入弹窗" disabled={committing} onClick={onClose}><X size={16} /></button>
        </header>

        <div className="gallery-package-body">
          {inspectLoading ? (
            <div className="gallery-package-loading"><Loader2 size={16} className="spinning" />正在解压校验作品包完整性与路径安全性…</div>
          ) : inspectError ? (
            <div className="gallery-package-error"><AlertTriangle size={16} />{inspectError}</div>
          ) : inspect && manifest ? (
            <>
              <div className="gallery-import-hero">
                <div className="gallery-import-cover">
                  {inspect.coverDataUrl
                    ? <img src={inspect.coverDataUrl} alt="" />
                    : <span>{manifest.kind === "server" ? <Server size={24} /> : manifest.kind === "panel" ? <AppWindow size={24} /> : <LayoutGrid size={24} />}</span>}
                </div>
                <div className="gallery-import-meta">
                  <div className="gallery-import-title-row">
                    <strong>{manifest.title}</strong>
                    <span className="gallery-package-pill">v{manifest.version}</span>
                    <span className="gallery-package-pill">
                      {manifest.kind === "panel" && panelMode(manifest.panel) !== "window"
                        ? `面板 · ${GALLERY_PANEL_MODE_LABELS[panelMode(manifest.panel)]}`
                        : GALLERY_KIND_LABELS[manifest.kind]}
                    </span>
                  </div>
                  <div className="gallery-import-sub">
                    <code>{manifest.slug}</code>
                    {manifest.author && <> · 作者：{manifest.author}</>}
                    {" · "}{inspect.fileCount} 个文件（{formatBytes(inspect.totalBytes)}）
                  </div>
                  {manifest.description && <p className="gallery-import-desc">{manifest.description}</p>}
                  {manifest.tags && manifest.tags.length > 0 && (
                    <div className="gallery-card-tags">
                      {manifest.tags.map((tag) => <span key={tag} className="gallery-card-tag">#{tag}</span>)}
                    </div>
                  )}
                </div>
              </div>

              {inspect.securityLevel === "safe" && (
                <div className="gallery-security-box is-safe">
                  <ShieldCheck size={16} />
                  <div>
                    <strong>纯前端作品 · 沙箱安全运行</strong>
                    <p>不包含本地启动命令，也不申请 AI 或记忆读写权限。安装到平台托管目录后即可直接运行。</p>
                  </div>
                </div>
              )}

              {declaredCaps.length > 0 && (
                <div className="gallery-security-box is-cap">
                  <Sparkles size={16} />
                  <div className="gallery-security-content">
                    <strong>该面板作品申请以下平台底座能力（可按需勾选授权）</strong>
                    <div className="gallery-cap-checks">
                      {declaredCaps.map((cap) => (
                        <label key={cap} className="gallery-cap-check">
                          <input type="checkbox" checked={approvedCaps.includes(cap)} onChange={() => toggleCap(cap)} />
                          <span>
                            <strong>{GALLERY_CAPABILITY_LABELS[cap]}</strong>（<code>{cap}</code>）— {GALLERY_CAPABILITY_DESCRIPTIONS[cap]}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {hasCommand && manifest.service && (
                <div className="gallery-security-box is-danger">
                  <ShieldAlert size={16} />
                  <div className="gallery-security-content">
                    <strong>高风险提示：该作品包含本机启动命令</strong>
                    <p>当你手动点击「运行」时，平台会在托管目录中执行以下本地命令（导入后不会自动运行）：</p>
                    {inspect.commandIssues && inspect.commandIssues.length > 0 ? (
                      <>
                        <div className="gallery-command-import-warn">
                          <AlertTriangle size={13} />
                          <div>
                            <strong>检测到包内启动命令包含发布者的本机绝对路径</strong>，在本机直接运行可能会失败。
                            {inspect.repairedCommand && (
                              <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                                <button
                                  type="button"
                                  className="secondary-button compact-button"
                                  onClick={() => setCommandOverride(inspect.repairedCommand!.suggestedCommand)}
                                >
                                  一键修复为便携命令
                                </button>
                                <span className="gallery-package-hint">
                                  推荐：<code>{inspect.repairedCommand.suggestedCommand}</code>
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="field">
                          <label htmlFor="gallery-import-command">导入后的启动命令（可手动调整，支持相对路径或 <code>{GALLERY_APP_DIR_PLACEHOLDER}</code>）</label>
                          <input
                            id="gallery-import-command"
                            className="gallery-command-input"
                            value={commandOverride}
                            onChange={(e) => setCommandOverride(e.target.value)}
                          />
                          {liveImportCommandIssues.length > 0 && (
                            <span className="field-error">
                              当前命令仍含本机绝对路径：{liveImportCommandIssues.map((item) => item.path).join("、")}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <pre className="gallery-command-preview"><code>{manifest.service.command}</code></pre>
                    )}
                    {manifest.service.url && <div className="gallery-package-hint">服务/探活地址：<code>{manifest.service.url}</code></div>}
                    {manifest.service.runtimeHints && manifest.service.runtimeHints.length > 0 && (
                      <div className="gallery-package-hint">运行环境要求：{manifest.service.runtimeHints.join("、")}</div>
                    )}
                    <label className="gallery-trust-check">
                      <input type="checkbox" checked={trustCommand} disabled={committing} onChange={(e) => setTrustCommand(e.target.checked)} />
                      <span>我已检查上述命令并信任该作品来源，确认允许导入</span>
                    </label>
                  </div>
                </div>
              )}

              {hasSetup && declaredSetup && (
                <div className="gallery-security-box is-danger">
                  <Package size={16} />
                  <div className="gallery-security-content">
                    <strong>安装期自动安装依赖{declaredSetup.runtime === "python" && declaredSetup.useVenv !== false ? "（自动隔离 .venv）" : ""}</strong>
                    <p>
                      导入解压后将自动在作品托管目录执行以下依赖安装命令（如安装失败将自动回滚并提示原因；可按需附加镜像源参数）：
                    </p>
                    <div className="field">
                      <label htmlFor="gallery-import-setup-cmd">依赖安装命令</label>
                      <input
                        id="gallery-import-setup-cmd"
                        className="gallery-command-input"
                        disabled={committing || skipSetup}
                        value={setupCommandOverride}
                        onChange={(e) => setSetupCommandOverride(e.target.value)}
                      />
                    </div>
                    {declaredSetup.runtime === "python" && declaredSetup.useVenv !== false && (
                      <div className="gallery-package-hint">
                        平台会先在作品托管目录自动创建独立 <code>.venv</code> 虚拟环境再执行安装，不污染全局 Python；运行作品时也会自动注入该虚拟环境。
                      </div>
                    )}
                    <label className="gallery-trust-check">
                      <input
                        type="checkbox"
                        checked={trustSetup}
                        disabled={committing || skipSetup}
                        onChange={(e) => setTrustSetup(e.target.checked)}
                      />
                      <span>我已检查上述依赖安装命令并信任该作品来源，确认安装时自动执行</span>
                    </label>
                    <label className="gallery-cap-check">
                      <input
                        type="checkbox"
                        checked={skipSetup}
                        disabled={committing}
                        onChange={(e) => setSkipSetup(e.target.checked)}
                      />
                      <span>暂不自动安装依赖，仅导入文件（稍后可在作品卡片手动安装）</span>
                    </label>
                  </div>
                </div>
              )}

              {inspect.conflict && (
                <div className="gallery-conflict-box">
                  <strong>检测到已安装同标识作品「{inspect.conflict.existingTitle}」{inspect.conflict.existingVersion ? `（v${inspect.conflict.existingVersion}）` : ""}</strong>
                  <div className="gallery-conflict-options">
                    <label className={kindMismatchConflict ? "is-disabled" : ""}>
                      <input
                        type="radio"
                        name="conflictMode"
                        disabled={kindMismatchConflict}
                        checked={conflictMode === "upgrade"}
                        onChange={() => setConflictMode("upgrade")}
                      />
                      <span>
                        <strong>覆盖升级（推荐）</strong>：沿用原作品 ID，保留面板已存的 <code>localStorage / IndexedDB</code> 数据（自动备份旧版本目录）
                        {kindMismatchConflict && <em>（类型不同，无法直接覆盖）</em>}
                      </span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="conflictMode"
                        checked={conflictMode === "copy"}
                        onChange={() => setConflictMode("copy")}
                      />
                      <span><strong>安装为新副本</strong>：分配独立目录与独立存储，与旧版共存</span>
                    </label>
                  </div>
                </div>
              )}

              {inspect.readme && (
                <div className="gallery-readme-toggle">
                  <button type="button" className="secondary-button compact-button" onClick={() => setShowReadme((v) => !v)}>
                    {showReadme ? "收起作品说明（README）" : "查看作品说明（README）"}
                  </button>
                  {showReadme && <pre className="gallery-readme-pre">{inspect.readme}</pre>}
                </div>
              )}

              {committing && (
                <div className="gallery-setup-progress-box">
                  <div className="gallery-setup-progress-head">
                    <span>
                      <Loader2 size={14} className="spinning" />
                      <strong>{activeProgress?.message || (hasSetup && !skipSetup ? "正在解压并安装依赖…" : "正在导入作品…")}</strong>
                    </span>
                    {activeProgress?.elapsedMs !== undefined && (
                      <span className="gallery-package-hint">{Math.max(1, Math.round(activeProgress.elapsedMs / 1000))}s</span>
                    )}
                  </div>
                  {activeProgress?.logTail && (
                    <pre ref={logPreRef} className="gallery-setup-log"><code>{activeProgress.logTail}</code></pre>
                  )}
                </div>
              )}

              {commitError && (
                <div className="gallery-package-error" style={{ flexDirection: "column" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                    <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                    <div>
                      <strong>{hasSetup && !skipSetup ? "依赖安装失败（已自动回滚，未损坏现有作品）" : "导入失败"}</strong>
                      <div>{commitError}</div>
                    </div>
                  </div>
                  {commitSetupLog && (
                    <pre ref={logPreRef} className="gallery-setup-log is-error"><code>{commitSetupLog}</code></pre>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>

        <footer className="gallery-package-footer">
          {committing ? (
            <button type="button" className="secondary-button" disabled={cancelling} onClick={handleCancelInstall}>
              {cancelling ? "正在取消…" : "取消安装"}
            </button>
          ) : (
            <button type="button" className="secondary-button" onClick={onClose}>取消</button>
          )}
          <button type="button" className="primary-button" disabled={!canCommit} onClick={handleConfirm}>
            {committing
              ? <><Loader2 size={13} className="spinning" />{hasSetup && !skipSetup ? "正在安装依赖…" : "正在安装…"}</>
              : commitError && hasSetup && !skipSetup
                ? <><Download size={13} />重试安装</>
                : inspect?.conflict && conflictMode === "upgrade"
                  ? <><Download size={13} />确认覆盖升级</>
                  : <><Download size={13} />确认导入到作品墙</>}
          </button>
        </footer>
      </div>
    </div>
  );
}

/**
 * 托管作品的「安装 / 重装依赖」轻量弹窗：展示实时安装日志、支持换镜像源重试与中途取消。
 */
export function GallerySetupDialog({
  app,
  onClose
}: {
  app: GalleryApp;
  onClose(): void;
}): ReactNode {
  const packageEvent = useDesktopStore((state) => state.galleryPackageEvent);
  const packageProgress = useDesktopStore((state) => state.galleryPackageProgress);
  const setup = app.package?.setup;
  const [command, setCommand] = useState(() => setup?.command ?? "");
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string>();
  const [logTail, setLogTail] = useState<string>();
  const [doneOk, setDoneOk] = useState(false);
  const reqRef = useRef<string>("");
  const logRef = useRef<HTMLPreElement | null>(null);

  useOverlayLayer(true);

  useEffect(() => {
    if (!packageEvent || packageEvent.kind !== "setup-run" || packageEvent.requestId !== reqRef.current) return;
    setRunning(false);
    setCancelling(false);
    if (packageEvent.ok) {
      setDoneOk(true);
      setError(undefined);
      if (packageEvent.outcome.logTail) setLogTail(packageEvent.outcome.logTail);
    } else {
      setDoneOk(false);
      setError(packageEvent.error);
      if (packageEvent.setupLog) setLogTail(packageEvent.setupLog);
    }
  }, [packageEvent]);

  const activeProgress = running && packageProgress && packageProgress.requestId === reqRef.current
    ? packageProgress
    : undefined;

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [activeProgress?.logTail, logTail]);

  const handleStart = (): void => {
    if (running || !command.trim()) return;
    const reqId = nextReqId("gallery-setup-run");
    reqRef.current = reqId;
    setRunning(true);
    setCancelling(false);
    setDoneOk(false);
    setError(undefined);
    setLogTail(undefined);
    void window.piDesktop.send({
      type: "gallery.setup.run",
      requestId: reqId,
      appId: app.id,
      ...(command.trim() !== setup?.command?.trim() ? { commandOverride: command.trim() } : {})
    }).catch((err) => {
      if (reqRef.current !== reqId) return;
      setRunning(false);
      setCancelling(false);
      setError(err instanceof Error ? err.message : String(err));
    });
  };

  const handleCancel = (): void => {
    if (!running || !reqRef.current) return;
    setCancelling(true);
    void window.piDesktop.send({
      type: "gallery.import.cancel",
      requestId: reqRef.current
    }).catch(() => undefined);
  };

  const displayLog = activeProgress?.logTail || logTail;

  return (
    <div className="modal-backdrop permission-backdrop" onClick={() => { if (!running) onClose(); }}>
      <div className="gallery-package-dialog" role="dialog" aria-modal="true" aria-label={`为「${app.title}」安装依赖`} onClick={(event) => event.stopPropagation()}>
        <header className="gallery-package-dialog-head">
          <div className="gallery-package-head-title">
            <Package size={17} />
            <h2>安装作品依赖 · {app.title}</h2>
          </div>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭依赖安装弹窗" disabled={running} onClick={onClose}><X size={16} /></button>
        </header>

        <div className="gallery-package-body">
          <p className="gallery-package-hint">
            执行目录：<code>{app.workspace}</code>
            {setup?.runtime === "python" && setup.useVenv !== false && "（Python 独立 .venv 虚拟环境）"}
          </p>
          <div className="field">
            <label htmlFor="gallery-setup-run-cmd">依赖安装命令（可临时修改，如附加国内镜像源）</label>
            <input
              id="gallery-setup-run-cmd"
              className="gallery-command-input"
              disabled={running}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          </div>
          {running && (
            <div className="gallery-setup-progress-box">
              <div className="gallery-setup-progress-head">
                <span><Loader2 size={14} className="spinning" /><strong>{activeProgress?.message || "正在安装依赖…"}</strong></span>
                {activeProgress?.elapsedMs !== undefined && (
                  <span className="gallery-package-hint">{Math.max(1, Math.round(activeProgress.elapsedMs / 1000))}s</span>
                )}
              </div>
              {displayLog && <pre ref={logRef} className="gallery-setup-log"><code>{displayLog}</code></pre>}
            </div>
          )}
          {!running && doneOk && (
            <div className="gallery-package-success" style={{ flexDirection: "column" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <CheckCircle2 size={15} /><strong>依赖安装成功，作品已就绪</strong>
              </div>
              {displayLog && <pre ref={logRef} className="gallery-setup-log"><code>{displayLog}</code></pre>}
            </div>
          )}
          {!running && error && (
            <div className="gallery-package-error" style={{ flexDirection: "column" }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong>依赖安装失败</strong>
                  <div>{error}</div>
                </div>
              </div>
              {displayLog && <pre ref={logRef} className="gallery-setup-log is-error"><code>{displayLog}</code></pre>}
            </div>
          )}
        </div>

        <footer className="gallery-package-footer">
          {running ? (
            <button type="button" className="secondary-button" disabled={cancelling} onClick={handleCancel}>
              {cancelling ? "正在取消…" : "取消安装"}
            </button>
          ) : (
            <button type="button" className="secondary-button" onClick={onClose}>{doneOk ? "完成" : "关闭"}</button>
          )}
          <button type="button" className="primary-button" disabled={running || !command.trim()} onClick={handleStart}>
            {running ? <><Loader2 size={13} className="spinning" />正在安装…</> : <><Download size={13} />{error || doneOk ? "重新安装依赖" : "开始安装依赖"}</>}
          </button>
        </footer>
      </div>
    </div>
  );
}
