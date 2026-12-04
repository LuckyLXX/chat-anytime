import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { normalizeGalleryEntry, normalizeGalleryPanelOptions, sortGalleryApps, type GalleryApp, type GalleryKind } from "../shared/gallery.js";
import { isPanelEntryFile } from "../shared/panel.js";

/**
 * 随包内置作品加载器（`resources/gallery/` → `<安装目录>/gallery/`）：
 *
 * 与内置 Skill / Subagent 同口径：
 * - 显式清单驱动（`manifest.json`），绝不扫目录自动登记；
 * - 运行时只读合并进作品清单，**永不写入**用户的 `<agentDir>/pidesktop-gallery/gallery.json`，
 *   升级软件后内置文档与封面自动同步、绝不留死路径或陈旧副本；
 * - 封面引用走 `builtin:<相对路径>`，由主进程 `gallery:thumb` 经严格边界校验直读，
 *   无需离屏截图，启动零延迟、100% 离线可用。
 */

export const BUNDLED_GALLERY_MANIFEST = "manifest.json";
export const BUNDLED_GALLERY_THUMB_PREFIX = "builtin:";

const ALLOWED_THUMB_MIME: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp"
};

const BUNDLED_KINDS: readonly GalleryKind[] = ["file", "panel"];

function trimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

/** 校验 target 严格落在 root 之下（拒绝 `..` 与跨盘符/根越界）。 */
function isPathInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  if (!rel) return true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isSafeRelativeSubpath(value: string): boolean {
  if (!value || value.includes("\0") || value.includes("\\") || isAbsolute(value)) return false;
  const segments = value.split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/**
 * 从随包目录加载内置作品清单：目录或 manifest 缺失 / 损坏时静默回空表（不影响启动）。
 * 单条非法或入口文件缺失的记录会被跳过，不影响其余内置作品。
 */
export function loadBundledGalleryApps(bundledDir: string | undefined): GalleryApp[] {
  if (!bundledDir) return [];
  const root = resolve(bundledDir);
  const manifestPath = join(root, BUNDLED_GALLERY_MANIFEST);
  if (!existsSync(manifestPath)) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  } catch {
    return [];
  }
  const rawApps = parsed && typeof parsed === "object" && Array.isArray((parsed as { apps?: unknown }).apps)
    ? (parsed as { apps: unknown[] }).apps
    : [];

  const seenIds = new Set<string>();
  const apps: GalleryApp[] = [];

  for (const item of rawApps) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const rawId = trimmed(record.id);
    const title = trimmed(record.title);
    const kind = (trimmed(record.kind) ?? "file") as GalleryKind;
    const dir = trimmed(record.dir);
    const entry = trimmed(record.entry);
    if (!rawId || !title || !dir || !entry || !BUNDLED_KINDS.includes(kind)) continue;
    if (!/^[a-zA-Z0-9_-]{1,64}$/u.test(rawId)) continue;
    const id = rawId.startsWith("builtin-") ? rawId : `builtin-${rawId}`;
    if (seenIds.has(id)) continue;
    if (!isSafeRelativeSubpath(dir) || !isSafeRelativeSubpath(entry)) continue;
    if (kind === "panel" && !isPanelEntryFile(entry)) continue;

    const appWorkspace = resolve(root, dir);
    const entryPath = resolve(appWorkspace, entry);
    if (!isPathInside(root, appWorkspace) || !isPathInside(appWorkspace, entryPath)) continue;
    try {
      if (!statSync(entryPath).isFile()) continue;
    } catch {
      continue;
    }

    const app: GalleryApp = {
      id,
      title,
      kind,
      workspace: appWorkspace,
      entry: normalizeGalleryEntry(entry),
      createdAt: 0,
      updatedAt: 0,
      builtin: true
    };

    const description = trimmed(record.description);
    if (description) app.description = description;

    if (kind === "panel") {
      const panel = normalizeGalleryPanelOptions(record.panel);
      if (panel) app.panel = panel;
    }

    if (Array.isArray(record.tags)) {
      const tags = record.tags.map((tag) => trimmed(tag)).filter((tag): tag is string => Boolean(tag));
      if (tags.length > 0) app.tags = tags.slice(0, 8);
    }

    const rawThumb = trimmed(record.thumb);
    if (rawThumb && isSafeRelativeSubpath(rawThumb)) {
      const ext = extname(rawThumb).toLowerCase();
      if (ALLOWED_THUMB_MIME[ext]) {
        const thumbPath = resolve(appWorkspace, rawThumb);
        if (isPathInside(appWorkspace, thumbPath)) {
          try {
            if (statSync(thumbPath).isFile()) {
              app.thumb = `${BUNDLED_GALLERY_THUMB_PREFIX}${dir}/${rawThumb}`;
              app.coverSource = "custom";
            }
          } catch {
            // 封面缺失不阻断内置作品展示，卡片自然降级为类型图标。
          }
        }
      }
    }

    seenIds.add(id);
    apps.push(app);
  }

  return apps;
}

/**
 * 读取随包内置封面（`builtin:<相对路径>`），严格校验路径边界与扩展名白名单。
 */
export function readBundledGalleryThumb(bundledDir: string | undefined, thumbRef: string): { data: Buffer; mime: string } | undefined {
  if (!bundledDir || !thumbRef.startsWith(BUNDLED_GALLERY_THUMB_PREFIX)) return undefined;
  const rel = thumbRef.slice(BUNDLED_GALLERY_THUMB_PREFIX.length);
  if (!isSafeRelativeSubpath(rel)) return undefined;
  const mime = ALLOWED_THUMB_MIME[extname(rel).toLowerCase()];
  if (!mime) return undefined;
  const root = resolve(bundledDir);
  const fullPath = resolve(root, rel);
  if (!isPathInside(root, fullPath)) return undefined;
  try {
    if (!statSync(fullPath).isFile()) return undefined;
    return { data: readFileSync(fullPath), mime };
  } catch {
    return undefined;
  }
}

/**
 * 合并用户作品与内置作品（只读投影，不修改输入数组）：
 * 用户作品按原有规则排序在前，内置作品默认排在用户作品之后（除非被用户最近运行/按名称排序）。
 */
export function mergeBundledGalleryApps(userApps: readonly GalleryApp[], bundledApps: readonly GalleryApp[]): GalleryApp[] {
  if (bundledApps.length === 0) return sortGalleryApps(userApps);
  const userIds = new Set(userApps.map((app) => app.id));
  const extras = bundledApps.filter((app) => !userIds.has(app.id));
  return sortGalleryApps([...userApps, ...extras]);
}
