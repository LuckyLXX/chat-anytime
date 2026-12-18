/**
 * 主题商店磁盘存储层（与作品市场共用同一数据目录下的 `themes/` 子树，原子 tmp+rename 写盘，零数据库依赖）。
 *
 * 目录结构：
 * <dataDir>/themes/
 * ├── index.json                           # 全部主题元数据、预览色板、版本历史与下载计数
 * ├── packages/<slug>/<version>.cattheme   # 标准 .cattheme 包原始字节
 * ├── css/<slug>/<version>.css             # 对应版本 CSS 文本（用于详情与实时在线预览）
 * └── assets/<slug>/<relativePath>         # 最新版本解出的资产文件（供 HTTP 预览直出）
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { compareSemver, normalizeSlug, normalizeVersion } from "./package-verify.mjs";
import { normalizeThemeAssetPath, THEME_ASSET_MIME } from "./theme-verify.mjs";

export class ThemeStore {
  constructor(dataDir) {
    this.rootDir = join(dataDir, "themes");
    this.indexPath = join(this.rootDir, "index.json");
    this.packagesDir = join(this.rootDir, "packages");
    this.cssDir = join(this.rootDir, "css");
    this.assetsDir = join(this.rootDir, "assets");
    mkdirSync(this.packagesDir, { recursive: true });
    mkdirSync(this.cssDir, { recursive: true });
    mkdirSync(this.assetsDir, { recursive: true });
    this.db = this.#load();
  }

  #load() {
    if (!existsSync(this.indexPath)) return { schemaVersion: 1, themes: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.themes && typeof parsed.themes === "object") {
        return { schemaVersion: 1, themes: parsed.themes };
      }
    } catch {
      // 索引损坏时回退空表
    }
    return { schemaVersion: 1, themes: {} };
  }

  #save() {
    mkdirSync(dirname(this.indexPath), { recursive: true });
    const tmp = `${this.indexPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.db, null, 2)}\n`, "utf8");
    renameSync(tmp, this.indexPath);
  }

  #scheduleSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = undefined;
      try { this.#save(); } catch { /* ignore */ }
    }, 1_000);
    this._saveTimer.unref?.();
  }

  flush() {
    if (!this._saveTimer) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = undefined;
    this.#save();
  }

  count() {
    return Object.keys(this.db.themes).length;
  }

  /** 只读自有属性：slug 允许 `constructor` / `toString` 等标识符，直接下标会命中 Object.prototype。 */
  #themeEntry(slug) {
    if (!slug || !Object.prototype.hasOwnProperty.call(this.db.themes, slug)) return undefined;
    return this.db.themes[slug];
  }

  /** 按关键词、模式（all/dual/light/dark）、壁纸、标签、排序与分页检索主题。 */
  list(query = {}) {
    const keyword = String(query.keyword ?? "").trim().toLowerCase();
    const mode = String(query.mode ?? "").trim().toLowerCase();
    const hasWallpaper = query.hasWallpaper === true || query.hasWallpaper === "true";
    const tag = String(query.tag ?? "").trim().toLowerCase();
    const sortBy = ["updated_at", "downloads", "name"].includes(query.sortBy) ? query.sortBy : "updated_at";
    const order = query.order === "asc" ? 1 : -1;
    const page = Math.max(1, Math.floor(Number(query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(query.pageSize) || 24)));

    let items = Object.values(this.db.themes).filter((theme) => {
      const modes = Array.isArray(theme.modes) ? theme.modes : ["light", "dark"];
      if (mode === "dual" && !(modes.includes("light") && modes.includes("dark"))) return false;
      if (mode === "light" && !modes.includes("light")) return false;
      if (mode === "dark" && !modes.includes("dark")) return false;
      if (hasWallpaper && !theme.hasWallpaper) return false;
      if (tag && !(theme.tags ?? []).some((item) => item.toLowerCase() === tag)) return false;
      if (keyword) {
        const hay = [theme.name, theme.slug, theme.description ?? "", theme.author ?? "", ...(theme.tags ?? [])].join(" ").toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });

    items = items.sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name, "zh-CN") * order;
      if (sortBy === "downloads") return ((a.downloads ?? 0) - (b.downloads ?? 0)) * order;
      return ((a.updatedAt ?? 0) - (b.updatedAt ?? 0)) * order;
    });

    const total = items.length;
    const start = (page - 1) * pageSize;
    return {
      total,
      items: items.slice(start, start + pageSize).map((theme) => this.#toSummary(theme))
    };
  }

  /** 查询单个主题详情（含完整 CSS 与资产基地址，用于实时预览与详情弹窗）。 */
  getDetail(rawSlug, requestedVersion) {
    const slug = normalizeSlug(rawSlug);
    if (!slug) return undefined;
    const theme = this.#themeEntry(slug);
    if (!theme) return undefined;
    const versions = [...(theme.versions ?? [])].sort((a, b) => compareSemver(b.version, a.version));
    const activeVersion = requestedVersion ? versions.find((v) => v.version === requestedVersion) : versions[0];
    if (requestedVersion && !activeVersion) return undefined;

    const verName = activeVersion?.version ?? theme.version;
    const cssPath = join(this.cssDir, slug, `${verName}.css`);
    const css = existsSync(cssPath) ? readFileSync(cssPath, "utf8") : "";

    return {
      theme: {
        ...this.#toSummary(theme),
        version: verName,
        sha256: activeVersion?.sha256 ?? theme.sha256,
        packageBytes: activeVersion?.packageBytes ?? theme.packageBytes,
        minAppVersion: theme.minAppVersion
      },
      css,
      assetBaseUrl: `./api/v1/themes/${encodeURIComponent(slug)}/assets`,
      assets: theme.assetList ?? [],
      readme: activeVersion?.readme ?? theme.readme,
      versions: versions.map((v) => ({
        version: v.version,
        ...(v.changelog ? { changelog: v.changelog } : {}),
        sha256: v.sha256,
        packageBytes: v.packageBytes,
        createdAt: v.createdAt
      }))
    };
  }

  /** 读取主题单个资产文件（防路径穿越，供 HTTP 预览直出壁纸/图标/字体/视频）。 */
  readAsset(rawSlug, rawRelPath) {
    const slug = normalizeSlug(rawSlug);
    const rel = normalizeThemeAssetPath(rawRelPath);
    if (!slug || !rel) return undefined;
    const theme = this.#themeEntry(slug);
    if (!theme) return undefined;
    const ext = extname(rel).toLowerCase();
    const mime = THEME_ASSET_MIME[ext];
    if (!mime) return undefined;
    const scopeRoot = resolve(this.assetsDir, slug);
    const filePath = resolve(scopeRoot, ...rel.split("/"));
    if (!filePath.startsWith(scopeRoot)) return undefined;
    if (!existsSync(filePath)) return undefined;
    try {
      const info = statSync(filePath);
      if (!info.isFile()) return undefined;
      return { filePath, size: info.size, mime };
    } catch {
      return undefined;
    }
  }

  /** 打开 `.cattheme` 包供流式下载并累加下载计数。 */
  openPackageDownload(rawSlug, rawVersion) {
    const slug = normalizeSlug(rawSlug);
    if (!slug) return undefined;
    const theme = this.#themeEntry(slug);
    if (!theme) return undefined;
    const targetVersion = rawVersion ? normalizeVersion(rawVersion) : theme.version;
    if (!targetVersion) return undefined;
    const verMeta = (theme.versions ?? []).find((v) => v.version === targetVersion);
    if (!verMeta) return undefined;
    const filePath = join(this.packagesDir, slug, `${targetVersion}.cattheme`);
    if (!existsSync(filePath)) return undefined;
    let size = 0;
    try {
      size = statSync(filePath).size;
    } catch {
      return undefined;
    }
    theme.downloads = (theme.downloads ?? 0) + 1;
    this.#scheduleSave();
    return {
      slug,
      version: targetVersion,
      sha256: verMeta.sha256,
      filePath,
      size
    };
  }

  /** 上架新主题或发新版（默认拒绝覆盖已有同版本，overwrite=true 允许覆盖）。 */
  publish({ verified, changelog, overwrite = false }) {
    const { manifest, css, assets, readme, canonicalBuffer, packageSha256, packageBytes } = verified;
    const slug = manifest.slug;
    const version = manifest.version;
    const now = Date.now();

    const existing = this.#themeEntry(slug);
    const existingVersions = existing ? [...(existing.versions ?? [])] : [];
    const existingVerIdx = existingVersions.findIndex((item) => item.version === version);
    if (existingVerIdx >= 0 && !overwrite) {
      const err = new Error(`主题「${slug}」的 v${version} 已存在，请递增版本号后发布，或勾选允许覆盖同版本`);
      err.status = 409;
      throw err;
    }

    // 1. 原子落盘 .cattheme 包体与对应版本 CSS
    const slugPkgDir = join(this.packagesDir, slug);
    mkdirSync(slugPkgDir, { recursive: true });
    const pkgPath = join(slugPkgDir, `${version}.cattheme`);
    const tmpPkg = `${pkgPath}.${process.pid}.${now}.tmp`;
    writeFileSync(tmpPkg, canonicalBuffer);
    renameSync(tmpPkg, pkgPath);

    const slugCssDir = join(this.cssDir, slug);
    mkdirSync(slugCssDir, { recursive: true });
    const cssPath = join(slugCssDir, `${version}.css`);
    const tmpCss = `${cssPath}.${process.pid}.${now}.tmp`;
    writeFileSync(tmpCss, css, "utf8");
    renameSync(tmpCss, cssPath);

    // 2. 更新版本表并按 semver 降序排定最新版
    const verEntry = {
      version,
      ...(changelog?.trim() ? { changelog: changelog.trim().slice(0, 1000) } : {}),
      sha256: packageSha256,
      packageBytes,
      ...(readme ? { readme } : {}),
      createdAt: now
    };
    if (existingVerIdx >= 0) existingVersions[existingVerIdx] = verEntry;
    else existingVersions.push(verEntry);
    existingVersions.sort((a, b) => compareSemver(b.version, a.version));
    const isLatest = existingVersions[0].version === version;

    // 3. 若本次为最新版，刷新资产预览目录（先清再写，保证无残留旧资产）
    let assetList = existing?.assetList ?? [];
    if (isLatest) {
      const slugAssetDir = join(this.assetsDir, slug);
      try { rmSync(slugAssetDir, { recursive: true, force: true }); } catch { /* ignore */ }
      assetList = [];
      for (const [rel, buf] of assets.entries()) {
        const target = join(slugAssetDir, ...rel.split("/"));
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, buf);
        assetList.push(rel);
      }
      assetList.sort();
    }

    const latestVer = existingVersions[0];
    this.db.themes[slug] = {
      slug,
      name: isLatest ? manifest.name : (existing?.name ?? manifest.name),
      description: isLatest ? manifest.description : (existing?.description ?? manifest.description),
      author: isLatest ? manifest.author : (existing?.author ?? manifest.author),
      tags: isLatest ? manifest.tags : (existing?.tags ?? manifest.tags),
      modes: isLatest ? manifest.modes : (existing?.modes ?? manifest.modes),
      hasWallpaper: isLatest ? manifest.hasWallpaper : (existing?.hasWallpaper ?? manifest.hasWallpaper),
      hasVideo: isLatest ? manifest.hasVideo : (existing?.hasVideo ?? manifest.hasVideo),
      lightWallpaper: isLatest ? manifest.lightWallpaper : (existing?.lightWallpaper ?? manifest.lightWallpaper),
      darkWallpaper: isLatest ? manifest.darkWallpaper : (existing?.darkWallpaper ?? manifest.darkWallpaper),
      palette: isLatest ? manifest.palette : (existing?.palette ?? manifest.palette),
      assetCount: isLatest ? assets.size : (existing?.assetCount ?? assets.size),
      assetList,
      minAppVersion: isLatest ? manifest.minAppVersion : (existing?.minAppVersion ?? manifest.minAppVersion),
      version: latestVer.version,
      sha256: latestVer.sha256,
      packageBytes: latestVer.packageBytes,
      readme: isLatest ? (readme ?? existing?.readme) : (existing?.readme ?? readme),
      downloads: existing?.downloads ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      versions: existingVersions
    };

    this.#save();
    return {
      slug,
      version,
      replaced: existingVerIdx >= 0,
      theme: this.#toSummary(this.db.themes[slug])
    };
  }

  /** 下架整个主题或删除指定版本。 */
  remove(rawSlug, rawVersion) {
    const slug = normalizeSlug(rawSlug);
    if (!slug) return { removed: false };
    const theme = this.#themeEntry(slug);
    if (!theme) return { removed: false };

    if (rawVersion) {
      const ver = normalizeVersion(rawVersion);
      if (!ver) return { removed: false };
      const nextVersions = (theme.versions ?? []).filter((item) => item.version !== ver);
      if (nextVersions.length === (theme.versions ?? []).length) return { removed: false };
      try { rmSync(join(this.packagesDir, slug, `${ver}.cattheme`), { force: true }); } catch { /* ignore */ }
      try { rmSync(join(this.cssDir, slug, `${ver}.css`), { force: true }); } catch { /* ignore */ }
      if (nextVersions.length === 0) {
        return this.remove(slug);
      }
      nextVersions.sort((a, b) => compareSemver(b.version, a.version));
      theme.versions = nextVersions;
      theme.version = nextVersions[0].version;
      theme.sha256 = nextVersions[0].sha256;
      theme.packageBytes = nextVersions[0].packageBytes;
      theme.updatedAt = Date.now();
      this.#save();
      return { removed: true, slug, version: ver };
    }

    delete this.db.themes[slug];
    try { rmSync(join(this.packagesDir, slug), { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(join(this.cssDir, slug), { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(join(this.assetsDir, slug), { recursive: true, force: true }); } catch { /* ignore */ }
    this.#save();
    return { removed: true, slug };
  }

  #assetUrl(slug, relPath, stamp) {
    if (!relPath) return undefined;
    const encodedPath = relPath.split("/").map((seg) => encodeURIComponent(seg)).join("/");
    return `./api/v1/themes/${encodeURIComponent(slug)}/assets/${encodedPath}?v=${stamp}`;
  }

  #toSummary(theme) {
    const stamp = theme.updatedAt ?? 1;
    const lightWallpaperUrl = this.#assetUrl(theme.slug, theme.lightWallpaper, stamp);
    const darkWallpaperUrl = this.#assetUrl(theme.slug, theme.darkWallpaper, stamp);
    return {
      slug: theme.slug,
      name: theme.name,
      ...(theme.description ? { description: theme.description } : {}),
      version: theme.version,
      ...(theme.author ? { author: theme.author } : {}),
      tags: theme.tags ?? [],
      modes: theme.modes ?? ["light", "dark"],
      hasWallpaper: theme.hasWallpaper === true,
      hasVideo: theme.hasVideo === true,
      ...(lightWallpaperUrl ? { lightWallpaperUrl } : {}),
      ...(darkWallpaperUrl ? { darkWallpaperUrl } : {}),
      ...(theme.palette ? { palette: theme.palette } : {}),
      assetCount: theme.assetCount ?? 0,
      downloads: theme.downloads ?? 0,
      packageBytes: theme.packageBytes,
      sha256: theme.sha256,
      createdAt: theme.createdAt,
      updatedAt: theme.updatedAt
    };
  }
}
