import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Package,
  Store,
  Upload,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { CustomThemeDefinition } from "../../../shared/protocol";
import {
  deriveThemeMarketUrlFromGallery,
  isStaticThemeMarketUrl,
  normalizeThemeSlug,
  normalizeThemeVersion,
  suggestThemeSlug,
  type CustomThemeMarketMeta
} from "../../../shared/theme-market";
import { describeCustomThemeCss, extractThemePalette } from "../lib/theme-store";
import { useDesktopStore } from "../store";
import { BubblePreviewStrip, WallpaperShot } from "./ThemePreviewParts";

function nextReqId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseTags(raw: string): string[] {
  return [...new Set(raw.split(/[,，]/u).map((item) => item.trim()).filter(Boolean))].slice(0, 8);
}

export interface ThemeMarketPublishDialogProps {
  /** 指定要发布的本地自定义主题；缺省时进入通用上传模式（可选本地主题或外部主题包/目录）。 */
  initialLocalTheme?: CustomThemeDefinition;
  /** 本地已保存的全部自定义主题列表（用于在通用上传模式下挑选发布）。 */
  customThemes: readonly CustomThemeDefinition[];
  /** 发布成功后回调（用于刷新在线商店列表、同步本地主题的 market 元数据）。 */
  onPublished?(info: { slug: string; version: string; themeId?: string; market?: CustomThemeMarketMeta }): void;
  /** 若尚未配置主题商店地址，允许一键跳去配置。 */
  onConfigureStore?(): void;
  onClose(): void;
}

type PublishMode = "local" | "package";

/**
 * 发布主题到主题商店弹窗（复用 `.gallery-package-dialog` 统一视觉体系）。
 *
 * 支持两种来源：
 * 1. 发布「我的主题」中的本地主题（自动连同 `<themesDir>/<id>/` 资产一起打成标准 `.cattheme` 并上传）；
 * 2. 上传本地 `.cattheme` / `.zip` 主题包或主题目录到主题商店。
 */
export function ThemeMarketPublishDialog({
  initialLocalTheme,
  customThemes,
  onPublished,
  onConfigureStore,
  onClose
}: ThemeMarketPublishDialogProps): ReactNode {
  const themeMarketSource = useDesktopStore((state) => state.themeMarketSource);
  const galleryMarketSource = useDesktopStore((state) => state.galleryMarketSource);
  const publishEvent = useDesktopStore((state) => state.themeMarket.publishEvent);

  const [mode, setMode] = useState<PublishMode>(() =>
    initialLocalTheme || customThemes.length > 0 ? "local" : "package"
  );
  const [selectedThemeId, setSelectedThemeId] = useState<string>(
    () => initialLocalTheme?.id ?? customThemes[0]?.id ?? ""
  );
  const activeLocalTheme = useMemo(
    () => customThemes.find((item) => item.id === selectedThemeId) ?? initialLocalTheme,
    [customThemes, selectedThemeId, initialLocalTheme]
  );

  const [sourceKind, setSourceKind] = useState<"file" | "dir">("file");
  const [sourcePath, setSourcePath] = useState("");

  const [name, setName] = useState(() => activeLocalTheme?.name ?? "");
  const [slug, setSlug] = useState(() =>
    activeLocalTheme?.market?.slug ?? (activeLocalTheme ? suggestThemeSlug(activeLocalTheme.name, activeLocalTheme.id) : "")
  );
  const [version, setVersion] = useState(() => activeLocalTheme?.market?.version ?? "1.0.0");
  const [author, setAuthor] = useState(() => activeLocalTheme?.market?.author ?? "");
  const [description, setDescription] = useState(() =>
    activeLocalTheme?.market?.description ?? (activeLocalTheme ? describeCustomThemeCss(activeLocalTheme.css) : "")
  );
  const [tagsText, setTagsText] = useState(() => (activeLocalTheme?.market?.tags ?? []).join(", "));
  const [changelog, setChangelog] = useState("");
  const [readme, setReadme] = useState("");
  const [token, setToken] = useState("");
  const [overwrite, setOverwrite] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [published, setPublished] = useState<{
    slug: string;
    version: string;
    storeBaseUrl: string;
    replaced?: boolean;
    assetCount: number;
    archiveBytes: number;
  }>();
  const reqRef = useRef<string>("");
  const consumedReqRef = useRef<string>("");
  const onPublishedRef = useRef(onPublished);
  onPublishedRef.current = onPublished;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 切换选中的本地主题时自动同步默认表单字段
  const prevThemeIdRef = useRef<string>(selectedThemeId);
  useEffect(() => {
    if (mode !== "local" || !activeLocalTheme || prevThemeIdRef.current === activeLocalTheme.id) return;
    prevThemeIdRef.current = activeLocalTheme.id;
    setName(activeLocalTheme.name);
    setSlug(activeLocalTheme.market?.slug ?? suggestThemeSlug(activeLocalTheme.name, activeLocalTheme.id));
    setVersion(activeLocalTheme.market?.version ?? "1.0.0");
    setAuthor(activeLocalTheme.market?.author ?? "");
    setDescription(activeLocalTheme.market?.description ?? describeCustomThemeCss(activeLocalTheme.css));
    setTagsText((activeLocalTheme.market?.tags ?? []).join(", "));
    setError(undefined);
    setPublished(undefined);
  }, [mode, activeLocalTheme]);

  // Esc 只关当前发布弹窗，不穿透关掉外层主题商店
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (!submitting) onCloseRef.current();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [submitting]);

  useEffect(() => {
    if (!publishEvent || publishEvent.requestId !== reqRef.current || publishEvent.requestId === consumedReqRef.current) return;
    consumedReqRef.current = publishEvent.requestId;
    setSubmitting(false);
    if (publishEvent.ok) {
      setPublished({
        slug: publishEvent.slug,
        version: publishEvent.version,
        storeBaseUrl: publishEvent.storeBaseUrl,
        replaced: publishEvent.replaced,
        assetCount: publishEvent.assetCount,
        archiveBytes: publishEvent.archiveBytes
      });
      setError(undefined);
      onPublishedRef.current?.({
        slug: publishEvent.slug,
        version: publishEvent.version,
        themeId: publishEvent.themeId,
        market: publishEvent.market
      });
    } else {
      setError(publishEvent.error);
    }
  }, [publishEvent]);

  const suggestedFromGallery = useMemo(
    () => deriveThemeMarketUrlFromGallery(galleryMarketSource.config?.baseUrl),
    [galleryMarketSource.config?.baseUrl]
  );
  const configuredStore = themeMarketSource.config;
  const effectiveBaseUrl = configuredStore?.baseUrl ?? suggestedFromGallery;
  const isStaticStore = Boolean(effectiveBaseUrl && isStaticThemeMarketUrl(effectiveBaseUrl));
  const canSubmitTarget = Boolean(effectiveBaseUrl && !isStaticStore);

  const localPreviewPair = useMemo(() => {
    if (mode !== "local" || !activeLocalTheme) return undefined;
    return {
      light: extractThemePalette(activeLocalTheme.css, "light", activeLocalTheme.id),
      dark: extractThemePalette(activeLocalTheme.css, "dark", activeLocalTheme.id)
    };
  }, [mode, activeLocalTheme]);

  const slugValid = mode === "local" ? Boolean(normalizeThemeSlug(slug)) : (!slug.trim() || Boolean(normalizeThemeSlug(slug)));
  const versionValid = mode === "local" ? Boolean(normalizeThemeVersion(version)) : (!version.trim() || Boolean(normalizeThemeVersion(version)));
  // 标准 .cattheme 包（带 pidesktop-theme.json）以包内清单为准，服务端不会应用表单里的元数据覆盖
  const isCanonicalPack = mode === "package" && sourceKind === "file" && /\.cattheme$/iu.test(sourcePath.trim());
  const metaOverrideLabel = isCanonicalPack ? "（以包内清单为准）" : mode === "package" ? "（可选覆盖）" : " *";
  const canSubmit = !submitting
    && canSubmitTarget
    && slugValid
    && versionValid
    && (mode === "local" ? Boolean(activeLocalTheme && name.trim()) : Boolean(sourcePath.trim()));

  async function pickSource(kind: "file" | "dir"): Promise<void> {
    setError(undefined);
    const picked = await window.piDesktop.themeChooseUpload?.(kind);
    if (!picked) return;
    setSourceKind(kind);
    setSourcePath(picked);
  }

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (!canSubmit || !effectiveBaseUrl) return;
    const reqId = nextReqId("theme-market-publish");
    reqRef.current = reqId;
    setSubmitting(true);
    setError(undefined);
    setPublished(undefined);

    // 若用户尚未保存主题商店地址但复用了同服务作品市场地址，顺便保存一份以便下次直接浏览
    if (!configuredStore && suggestedFromGallery) {
      void window.piDesktop.send({
        type: "theme-market.source.save",
        requestId: nextReqId("theme-market-autosave"),
        baseUrl: suggestedFromGallery
      }).catch(() => undefined);
    }

    if (mode === "local" && activeLocalTheme) {
      void window.piDesktop.send({
        type: "theme-market.publish-local",
        requestId: reqId,
        baseUrl: effectiveBaseUrl,
        themeId: activeLocalTheme.id,
        meta: {
          slug: normalizeThemeSlug(slug)!,
          version: normalizeThemeVersion(version)!,
          name: name.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(author.trim() ? { author: author.trim() } : {}),
          tags: parseTags(tagsText)
        },
        ...(readme.trim() ? { readme: readme.trim() } : {}),
        ...(changelog.trim() ? { changelog: changelog.trim() } : {}),
        ...(token.trim() ? { token: token.trim() } : {}),
        ...(overwrite ? { overwrite: true } : {})
      }).catch((err) => {
        if (reqRef.current !== reqId) return;
        setSubmitting(false);
        setError(err instanceof Error ? err.message : String(err));
      });
      return;
    }

    const partialMeta = isCanonicalPack ? {} : {
      ...(slug.trim() ? { slug: normalizeThemeSlug(slug) } : {}),
      ...(version.trim() ? { version: normalizeThemeVersion(version) } : {}),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(author.trim() ? { author: author.trim() } : {}),
      ...(tagsText.trim() ? { tags: parseTags(tagsText) } : {})
    };
    void window.piDesktop.send({
      type: "theme-market.upload-package",
      requestId: reqId,
      baseUrl: effectiveBaseUrl,
      sourcePath: sourcePath.trim(),
      sourceKind,
      ...(Object.keys(partialMeta).length > 0 ? { meta: partialMeta } : {}),
      ...(readme.trim() ? { readme: readme.trim() } : {}),
      ...(changelog.trim() ? { changelog: changelog.trim() } : {}),
      ...(token.trim() ? { token: token.trim() } : {}),
      ...(overwrite ? { overwrite: true } : {})
    }).catch((err) => {
      if (reqRef.current !== reqId) return;
      setSubmitting(false);
      setError(err instanceof Error ? err.message : String(err));
    });
  }

  return (
    <div
      className="modal-backdrop theme-market-modal-backdrop"
      onMouseDown={(event) => {
        event.stopPropagation();
        if (!submitting) onClose();
      }}
    >
      <form
        className="gallery-package-dialog theme-market-publish-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="发布主题到主题商店"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <header className="gallery-package-dialog-head">
          <div className="gallery-package-head-title">
            <Upload size={17} />
            <h2>{initialLocalTheme ? `发布主题：${initialLocalTheme.name}` : "上传 / 发布主题到主题商店"}</h2>
          </div>
          <button
            className="icon-button"
            type="button"
            title="关闭"
            aria-label="关闭发布弹窗"
            disabled={submitting}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        <div className="gallery-package-body">
          {/* 目标主题商店提示条 */}
          {canSubmitTarget ? (
            <div className="gallery-package-hint theme-market-target-bar">
              <Store size={13} />
              <span>
                发布目标：<strong>{configuredStore?.name || "主题商店"}</strong>{" "}
                <code>{effectiveBaseUrl}</code>
                {!configuredStore && suggestedFromGallery ? "（自动复用作品市场同服务）" : ""}
              </span>
            </div>
          ) : (
            <div className="gallery-package-error">
              <AlertTriangle size={14} />
              <span>
                {isStaticStore
                  ? "当前配置的是只读静态索引源（.json），不支持上传；请改接动态主题商店服务地址。"
                  : "尚未配置主题商店地址，请先连接主题商店服务后再发布。"}
              </span>
              {onConfigureStore && (
                <button type="button" className="secondary-button compact-button" onClick={() => { onClose(); onConfigureStore(); }}>
                  去配置
                </button>
              )}
            </div>
          )}

          {/* 来源切换：仅在未锁定单条本地主题时展示 */}
          {!initialLocalTheme && (
            <div className="theme-store-tabs" role="tablist" aria-label="发布来源">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "local"}
                className={`theme-store-tab${mode === "local" ? " active" : ""}`}
                onClick={() => { setMode("local"); setError(undefined); }}
              >
                发布我的本地主题 <span>{customThemes.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "package"}
                className={`theme-store-tab${mode === "package" ? " active" : ""}`}
                onClick={() => { setMode("package"); setError(undefined); }}
              >
                上传主题包 / 目录
              </button>
            </div>
          )}

          {mode === "local" ? (
            customThemes.length === 0 && !activeLocalTheme ? (
              <div className="gallery-package-hint">
                本地「我的主题」为空。你可以先导入主题，或切换到「上传主题包 / 目录」直接上传本地主题文件夹或 `.cattheme` / `.zip` 压缩包。
              </div>
            ) : (
              <>
                {!initialLocalTheme && customThemes.length > 1 && (
                  <div className="field">
                    <label htmlFor="theme-pub-select">选择本地主题</label>
                    <select
                      id="theme-pub-select"
                      value={selectedThemeId}
                      onChange={(e) => setSelectedThemeId(e.target.value)}
                    >
                      {customThemes.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}{item.market ? `（已发布 v${item.market.version}）` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {localPreviewPair && (
                  <div className="theme-market-mini-preview">
                    <div className="theme-store-wallpapers">
                      <WallpaperShot mode="light" palette={localPreviewPair.light} />
                      <WallpaperShot mode="dark" palette={localPreviewPair.dark} />
                    </div>
                    <div className="theme-store-bubbles">
                      <BubblePreviewStrip mode="light" palette={localPreviewPair.light} />
                      <BubblePreviewStrip mode="dark" palette={localPreviewPair.dark} />
                    </div>
                  </div>
                )}
              </>
            )
          ) : (
            <div className="theme-market-pick-box">
              <div className="theme-market-pick-actions">
                <button type="button" className="secondary-button compact-button" onClick={() => void pickSource("file")}>
                  <Package size={13} />选择 .cattheme / .zip 包
                </button>
                <button type="button" className="secondary-button compact-button" onClick={() => void pickSource("dir")}>
                  <FolderOpen size={13} />选择本地主题目录
                </button>
              </div>
              {sourcePath ? (
                <div className="theme-market-picked-path" title={sourcePath}>
                  <span className="gallery-package-pill">{sourceKind === "dir" ? "主题目录" : "主题包"}</span>
                  <code>{sourcePath}</code>
                </div>
              ) : (
                <p className="gallery-package-hint">
                  支持选择标准 `.cattheme`、包含 `theme.css` 与壁纸的 `.zip`，或直接选择一个本地主题文件夹（自动打包并生成 sha256 清单）。
                </p>
              )}
            </div>
          )}

          {/* 元数据表单（与作品包弹窗同款 2 列网格） */}
          <div className="theme-market-form-grid">
            <div className="field">
              <label htmlFor="theme-pub-name">主题名称{metaOverrideLabel}</label>
              <input
                id="theme-pub-name"
                value={name}
                disabled={isCanonicalPack}
                onChange={(e) => setName(e.target.value)}
                placeholder={mode === "package" ? "留空自动读取 Theme Name" : "例如 霜焰 · Frost Ember"}
              />
            </div>
            <div className="field">
              <label htmlFor="theme-pub-slug">主题标识（slug）{metaOverrideLabel}</label>
              <input
                id="theme-pub-slug"
                value={slug}
                disabled={isCanonicalPack}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="仅小写字母、数字、连字符，如 frost-ember"
              />
              {!slugValid && <small className="theme-market-field-err">仅允许小写字母、数字、点、下划线和连字符</small>}
            </div>
            <div className="field">
              <label htmlFor="theme-pub-version">版本号（x.y.z）{isCanonicalPack ? "（以包内清单为准）" : mode === "package" ? "（可选）" : " *"}</label>
              <input
                id="theme-pub-version"
                value={version}
                disabled={isCanonicalPack}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="1.0.0"
              />
              {!versionValid && <small className="theme-market-field-err">版本号需符合 SemVer 格式（如 1.0.0）</small>}
            </div>
            <div className="field">
              <label htmlFor="theme-pub-author">作者（可选）</label>
              <input
                id="theme-pub-author"
                value={author}
                disabled={isCanonicalPack}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="作者署名"
              />
            </div>
          </div>
          {isCanonicalPack && (
            <p className="gallery-package-hint">标准 `.cattheme` 包含 `pidesktop-theme.json` 清单，名称 / 标识 / 版本 / 作者 / 简介 / 标签以包内清单为准（更新日志、README 与口令照常生效）。</p>
          )}

          <div className="field">
            <label htmlFor="theme-pub-desc">简介（可选）</label>
            <input
              id="theme-pub-desc"
              value={description}
              disabled={isCanonicalPack}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="一句话介绍主题风格与壁纸特点"
            />
          </div>

          <div className="theme-market-form-grid">
            <div className="field">
              <label htmlFor="theme-pub-tags">标签（逗号分隔，可选）</label>
              <input
                id="theme-pub-tags"
                value={tagsText}
                disabled={isCanonicalPack}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="双模式, 壁纸, 磨砂"
              />
            </div>
            <div className="field">
              <label htmlFor="theme-pub-changelog">更新日志（可选）</label>
              <input
                id="theme-pub-changelog"
                value={changelog}
                onChange={(e) => setChangelog(e.target.value)}
                placeholder="本次版本新增或优化了什么"
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="theme-pub-readme">详细说明 README（可选）</label>
            <textarea
              id="theme-pub-readme"
              rows={2}
              value={readme}
              onChange={(e) => setReadme(e.target.value)}
              placeholder="补充推荐配色、壁纸透明度建议等说明"
            />
          </div>

          <div className="theme-market-form-grid">
            <div className="field">
              <label htmlFor="theme-pub-token">上传口令 Token（服务端未开启鉴权可留空）</label>
              <input
                id="theme-pub-token"
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="管理员配置的 UPLOAD_TOKEN"
              />
            </div>
            <label className="theme-market-checkbox">
              <input
                type="checkbox"
                checked={overwrite}
                onChange={(e) => setOverwrite(e.target.checked)}
              />
              <span>允许覆盖商店中已存在的相同版本号</span>
            </label>
          </div>

          {error && (
            <div className="gallery-package-error">
              <AlertTriangle size={14} />
              <span>{error}</span>
            </div>
          )}

          {published && (
            <div className="gallery-package-success">
              <CheckCircle2 size={14} />
              <span>
                {published.replaced ? "已覆盖更新" : "发布成功"}：<strong>{published.slug}</strong> v{published.version}
                （{published.assetCount} 个资产 · {formatBytes(published.archiveBytes)}）
              </span>
            </div>
          )}
        </div>

        <footer className="gallery-package-footer">
          <button type="button" className="secondary-button" disabled={submitting} onClick={onClose}>
            {published ? "完成" : "取消"}
          </button>
          <button type="submit" className="primary-button" disabled={!canSubmit}>
            {submitting
              ? <><Loader2 size={13} className="spinning" />正在打包上传…</>
              : <><Upload size={13} />{published ? "再次发布" : "打包并发布到商店"}</>}
          </button>
        </footer>
      </form>
    </div>
  );
}
