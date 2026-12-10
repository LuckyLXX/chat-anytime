/**
 * 作品市场磁盘存储层（原子 tmp+rename 写 index.json，零数据库依赖，跨平台开箱即用）。
 *
 * 目录结构：
 * <dataDir>/
 * ├── index.json                         # 全部作品元数据、版本历史与下载计数
 * ├── packages/<slug>/<version>.catapp   # 作品包原始字节
 * └── covers/<slug><ext>                 # 提取的最新封面图
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { compareSemver, COVER_MIME, normalizeSlug, normalizeVersion } from "./package-verify.mjs";

export class MarketStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.indexPath = join(dataDir, "index.json");
    this.packagesDir = join(dataDir, "packages");
    this.coversDir = join(dataDir, "covers");
    mkdirSync(this.packagesDir, { recursive: true });
    mkdirSync(this.coversDir, { recursive: true });
    this.db = this.#load();
  }

  #load() {
    if (!existsSync(this.indexPath)) return { schemaVersion: 1, works: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.works && typeof parsed.works === "object") {
        return { schemaVersion: 1, works: parsed.works };
      }
    } catch {
      // 索引损坏时回退空表（包体文件仍安全留在 packages/）
    }
    return { schemaVersion: 1, works: {} };
  }

  #save() {
    mkdirSync(dirname(this.indexPath), { recursive: true });
    const tmp = `${this.indexPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.db, null, 2)}\n`, "utf8");
    renameSync(tmp, this.indexPath);
  }

  count() {
    return Object.keys(this.db.works).length;
  }

  /** 按条件搜索、筛选、排序与分页。 */
  list(query = {}) {
    const keyword = String(query.keyword ?? "").trim().toLowerCase();
    const kind = String(query.kind ?? "").trim();
    const tag = String(query.tag ?? "").trim().toLowerCase();
    const pureFrontend = query.pureFrontend === true || query.pureFrontend === "true";
    const sortBy = ["updated_at", "downloads", "name"].includes(query.sortBy) ? query.sortBy : "updated_at";
    const order = query.order === "asc" ? 1 : -1;
    const page = Math.max(1, Math.floor(Number(query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(query.pageSize) || 24)));

    let items = Object.values(this.db.works).filter((work) => {
      if (kind && kind !== "all" && work.kind !== kind) return false;
      if (pureFrontend && (work.kind === "server" || work.hasCommand)) return false;
      if (tag && !(work.tags ?? []).some((item) => item.toLowerCase() === tag)) return false;
      if (keyword) {
        const hay = [work.title, work.slug, work.description ?? "", work.author ?? "", ...(work.tags ?? [])].join(" ").toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });

    items = items.sort((a, b) => {
      if (sortBy === "name") return a.title.localeCompare(b.title, "zh-CN") * order;
      if (sortBy === "downloads") return ((a.downloads ?? 0) - (b.downloads ?? 0)) * order;
      return ((a.updatedAt ?? 0) - (b.updatedAt ?? 0)) * order;
    });

    const total = items.length;
    const start = (page - 1) * pageSize;
    return {
      total,
      items: items.slice(start, start + pageSize).map((work) => this.#toSummary(work))
    };
  }

  getDetail(rawSlug, requestedVersion) {
    const slug = normalizeSlug(rawSlug);
    if (!slug) return undefined;
    const work = this.db.works[slug];
    if (!work) return undefined;
    const versions = [...(work.versions ?? [])].sort((a, b) => compareSemver(b.version, a.version));
    const activeVersion = requestedVersion ? versions.find((v) => v.version === requestedVersion) : versions[0];
    if (requestedVersion && !activeVersion) return undefined;
    return {
      work: {
        ...this.#toSummary(work),
        version: activeVersion?.version ?? work.version,
        sha256: activeVersion?.sha256 ?? work.sha256,
        packageBytes: activeVersion?.packageBytes ?? work.packageBytes,
        minAppVersion: work.minAppVersion
      },
      readme: activeVersion?.readme ?? work.readme,
      versions: versions.map((v) => ({
        version: v.version,
        ...(v.changelog ? { changelog: v.changelog } : {}),
        sha256: v.sha256,
        packageBytes: v.packageBytes,
        createdAt: v.createdAt
      }))
    };
  }

  /** 读取封面图片字节与 MIME。 */
  readCover(rawSlug) {
    const slug = normalizeSlug(rawSlug);
    if (!slug) return undefined;
    const work = this.db.works[slug];
    if (!work?.coverExt) return undefined;
    const mime = COVER_MIME[work.coverExt];
    if (!mime) return undefined;
    const filePath = join(this.coversDir, `${slug}${work.coverExt}`);
    if (!existsSync(filePath)) return undefined;
    try {
      return { data: readFileSync(filePath), mime };
    } catch {
      return undefined;
    }
  }

  /** 打开 `.catapp` 包元数据供流式下载并累加下载计数（防抖写盘，避免每次下载阻塞事件循环）。 */
  openPackageDownload(rawSlug, rawVersion) {
    const slug = normalizeSlug(rawSlug);
    if (!slug) return undefined;
    const work = this.db.works[slug];
    if (!work) return undefined;
    const targetVersion = rawVersion ? normalizeVersion(rawVersion) : work.version;
    if (!targetVersion) return undefined;
    const verMeta = (work.versions ?? []).find((v) => v.version === targetVersion);
    if (!verMeta) return undefined;
    const filePath = join(this.packagesDir, slug, `${targetVersion}.catapp`);
    if (!existsSync(filePath)) return undefined;
    let size = 0;
    try {
      size = statSync(filePath).size;
    } catch {
      return undefined;
    }
    work.downloads = (work.downloads ?? 0) + 1;
    this.#scheduleSave();
    return {
      slug,
      version: targetVersion,
      sha256: verMeta.sha256,
      filePath,
      size
    };
  }

  #scheduleSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = undefined;
      try {
        this.#save();
      } catch {
        // ignore transient background flush error
      }
    }, 1_000);
    this._saveTimer.unref?.();
  }

  flush() {
    if (!this._saveTimer) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = undefined;
    this.#save();
  }

  /** 读取 `.catapp` 包字节并累加下载计数（兼容单测/同步调用方）。 */
  readPackage(rawSlug, rawVersion) {
    const meta = this.openPackageDownload(rawSlug, rawVersion);
    if (!meta) return undefined;
    const data = readFileSync(meta.filePath);
    return {
      slug: meta.slug,
      version: meta.version,
      sha256: meta.sha256,
      data
    };
  }

  /** 上架新作品或发布新版本（同版本默认拒绝覆盖，传 overwrite=true 可覆盖）。 */
  publish({ verified, archiveBuffer, changelog, overwrite = false }) {
    const { manifest, packageSha256, packageBytes, cover, readme } = verified;
    const slug = manifest.slug;
    const version = manifest.version;
    const now = Date.now();

    const existing = this.db.works[slug];
    const existingVersions = existing ? [...(existing.versions ?? [])] : [];
    const existingVerIdx = existingVersions.findIndex((item) => item.version === version);
    if (existingVerIdx >= 0 && !overwrite) {
      const err = new Error(`作品「${slug}」的 v${version} 已存在，请递增版本号后发布，或勾选允许覆盖同版本`);
      err.status = 409;
      throw err;
    }

    // 1. 原子落盘 .catapp 包
    const slugDir = join(this.packagesDir, slug);
    mkdirSync(slugDir, { recursive: true });
    const pkgPath = join(slugDir, `${version}.catapp`);
    const tmpPkg = `${pkgPath}.${process.pid}.${now}.tmp`;
    writeFileSync(tmpPkg, archiveBuffer);
    renameSync(tmpPkg, pkgPath);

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

    // 3. 若本次是最新版本且含封面，原子写封面
    let coverExt = existing?.coverExt;
    if (isLatest && cover) {
      if (coverExt && coverExt !== cover.ext) {
        try { rmSync(join(this.coversDir, `${slug}${coverExt}`), { force: true }); } catch { /* ignore */ }
      }
      const coverPath = join(this.coversDir, `${slug}${cover.ext}`);
      const tmpCover = `${coverPath}.${process.pid}.${now}.tmp`;
      writeFileSync(tmpCover, cover.data);
      renameSync(tmpCover, coverPath);
      coverExt = cover.ext;
    }

    const latestVer = existingVersions[0];
    this.db.works[slug] = {
      slug,
      title: isLatest ? manifest.title : (existing?.title ?? manifest.title),
      description: isLatest ? manifest.description : (existing?.description ?? manifest.description),
      author: isLatest ? manifest.author : (existing?.author ?? manifest.author),
      kind: isLatest ? manifest.kind : (existing?.kind ?? manifest.kind),
      tags: isLatest ? manifest.tags : (existing?.tags ?? manifest.tags),
      capabilities: isLatest ? manifest.capabilities : (existing?.capabilities ?? manifest.capabilities),
      hasCommand: isLatest ? manifest.hasCommand : (existing?.hasCommand ?? manifest.hasCommand),
      runtimeHints: isLatest ? manifest.runtimeHints : (existing?.runtimeHints ?? manifest.runtimeHints),
      minAppVersion: isLatest ? manifest.minAppVersion : (existing?.minAppVersion ?? manifest.minAppVersion),
      version: latestVer.version,
      sha256: latestVer.sha256,
      packageBytes: latestVer.packageBytes,
      readme: isLatest ? (readme ?? existing?.readme) : (existing?.readme ?? readme),
      ...(coverExt ? { coverExt } : {}),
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
      work: this.#toSummary(this.db.works[slug])
    };
  }

  /** 下架整个作品或删除指定版本。 */
  remove(rawSlug, rawVersion) {
    const slug = normalizeSlug(rawSlug);
    if (!slug) return { removed: false };
    const work = this.db.works[slug];
    if (!work) return { removed: false };

    if (rawVersion) {
      const ver = normalizeVersion(rawVersion);
      if (!ver) return { removed: false };
      const nextVersions = (work.versions ?? []).filter((item) => item.version !== ver);
      if (nextVersions.length === (work.versions ?? []).length) return { removed: false };
      try { rmSync(join(this.packagesDir, slug, `${ver}.catapp`), { force: true }); } catch { /* ignore */ }
      if (nextVersions.length === 0) {
        return this.remove(slug);
      }
      nextVersions.sort((a, b) => compareSemver(b.version, a.version));
      work.versions = nextVersions;
      work.version = nextVersions[0].version;
      work.sha256 = nextVersions[0].sha256;
      work.packageBytes = nextVersions[0].packageBytes;
      work.updatedAt = Date.now();
      this.#save();
      return { removed: true, slug, version: ver };
    }

    delete this.db.works[slug];
    try { rmSync(join(this.packagesDir, slug), { recursive: true, force: true }); } catch { /* ignore */ }
    if (work.coverExt) {
      try { rmSync(join(this.coversDir, `${slug}${work.coverExt}`), { force: true }); } catch { /* ignore */ }
    }
    this.#save();
    return { removed: true, slug };
  }

  #toSummary(work) {
    return {
      slug: work.slug,
      title: work.title,
      ...(work.description ? { description: work.description } : {}),
      kind: work.kind,
      version: work.version,
      ...(work.author ? { author: work.author } : {}),
      tags: work.tags ?? [],
      ...(work.coverExt ? { coverUrl: `./api/v1/works/${encodeURIComponent(work.slug)}/cover?v=${work.updatedAt}` } : {}),
      capabilities: work.capabilities ?? [],
      hasCommand: work.hasCommand === true,
      ...(work.runtimeHints?.length ? { runtimeHints: work.runtimeHints } : {}),
      downloads: work.downloads ?? 0,
      packageBytes: work.packageBytes,
      sha256: work.sha256,
      createdAt: work.createdAt,
      updatedAt: work.updatedAt
    };
  }
}
