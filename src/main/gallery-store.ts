import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative as relativePath, resolve, sep } from "node:path";
import { galleryEntryFromAbsolute, isManagedGalleryApp, normalizeGalleryApp, normalizeGalleryEntry, trimGalleryApps, type GalleryApp } from "../shared/gallery.js";

/**
 * 作品清单的持久化：`<agentDir>/pidesktop-gallery/gallery.json`（原子 tmp+rename），
 * 缩略图同目录下的 `thumbs/`，平台托管作品（导入 / 市场安装）落同目录下的 `apps/<appId>/`。
 *
 * 为什么是 agentDir 而不是 settings.json（`settings.ts` 的教训：`persistSettings`
 * 整体重写内存副本，任何「磁盘上有、内存里没有」的字段会在下一次任何设置写入时
 * 被静默删除），也不是工作区目录（清单是**全局跨工作区**的，换工作区不能失效）。
 *
 * 纯函数 + 调用方传绝对路径（照 recent-workspaces.ts 的形状），因此可独立单测。
 */

/** 清单上限与 shared 层一致（超出淘汰最旧并清理其缩略图）。 */
const FILE_NAME = "gallery.json";
const THUMBS_DIR = "thumbs";
const APPS_DIR = "apps";
const MARKET_CACHE_DIR = ".market-cache";

export function galleryDirFor(agentDir: string): string {
  return join(agentDir, "pidesktop-gallery");
}

/**
 * 主进程侧的 agentDir 解析：utility 进程用 SDK 的 getAgentDir()，而 main 不能
 * 引 SDK；两者必须指向同一目录，否则「发布的缩略图主进程读不到」。口径照
 * runtime-skills.ts / runtime-computer.ts 的 `homedir()/.pi/agent` 先例。
 *（本机未设 `<APP>_CODING_AGENT_DIR` 环境变量，utilityProcess.fork 也不传 env。）
 */
export function resolveGalleryAgentDir(home = homedir()): string {
  const envDir = process.env.PI_CODING_AGENT_DIR;
  if (envDir && envDir.trim()) return envDir.trim();
  return join(home, ".pi", "agent");
}

export function galleryPathFor(agentDir: string): string {
  return join(galleryDirFor(agentDir), FILE_NAME);
}

export function galleryThumbsDirFor(agentDir: string): string {
  return join(galleryDirFor(agentDir), THUMBS_DIR);
}

/** 平台托管作品根目录（`<agentDir>/pidesktop-gallery/apps`）。 */
export function galleryAppsDirFor(agentDir: string): string {
  return join(galleryDirFor(agentDir), APPS_DIR);
}

/** 市场下载的 `.catapp` 临时预检缓存目录。 */
export function galleryMarketCacheDirFor(agentDir: string): string {
  return join(galleryDirFor(agentDir), MARKET_CACHE_DIR);
}

/** 单个托管作品目录（严格校验 appId 防止路径穿越）。 */
export function galleryManagedAppDirFor(appsDir: string, appId: string): string | undefined {
  if (!isSafeManagedAppId(appId)) return undefined;
  return join(appsDir, appId);
}

export function isSafeManagedAppId(id: string): boolean {
  return Boolean(id) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(id) && id !== "." && id !== ".." && !id.includes("/") && !id.includes("\\");
}

interface GalleryFile {
  apps: GalleryApp[];
}

/** 读：坏 JSON / 缺文件一律回空表，坏条目逐条丢弃。 */
export function loadGallery(filePath: string): GalleryApp[] {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { apps?: unknown }).apps)) {
      return trimGalleryApps((parsed as { apps: unknown[] }).apps.map(normalizeGalleryApp).filter((app): app is GalleryApp => Boolean(app))).list;
    }
  } catch {
    // missing/corrupt file → start empty
  }
  return [];
}

/**
 * 读盘并修复「缺 id」的历史条目后立刻回写。
 *
 * 为什么需要：首版发布路径写的是 `id: ""`（生成 id 的兜底只写在读路径），而读路径
 * 对空 id 只能**每次重新随机生成**一个 → 磁盘上的条目 id 永远为空、每次读盘都在变，
 * 而 update/remove/run 全按 id 寻址。发布侧已修（`upsertGalleryApp` 现在自己生成），
 * 这里负责把**已经落盘**的坏条目一次性修好，让 id 真正稳定下来。
 */
export function loadGalleryRepairingIds(filePath: string): GalleryApp[] {
  const apps = loadGallery(filePath);
  if (apps.length === 0) return apps;
  let missing: boolean;
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as { apps?: unknown };
    missing = Array.isArray(raw.apps) && raw.apps.some((entry) => {
      const id = (entry as { id?: unknown } | null)?.id;
      return typeof id !== "string" || !id.trim();
    });
  } catch {
    return apps; // 读不回来就不动它（loadGallery 已回空表，写入反而会抹掉文件）
  }
  if (missing) writeGallery(filePath, apps);
  return apps;
}

export function writeGallery(filePath: string, apps: readonly GalleryApp[]): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const file: GalleryFile = { apps: [...apps] };
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}

/**
 * 写回并淘汰超限条目：被淘汰项的缩略图与托管目录一并删除（否则磁盘只增不减）。
 * 返回写盘后的清单。
 */
export function persistGallery(filePath: string, apps: readonly GalleryApp[], thumbsDir?: string, appsDir?: string): GalleryApp[] {
  const { list, dropped } = trimGalleryApps(apps);
  writeGallery(filePath, list);
  for (const app of dropped) {
    if (thumbsDir) removeGalleryThumb(thumbsDir, app.thumb);
    if (appsDir && isManagedGalleryApp(app)) removeGalleryManagedApp(appsDir, app.id);
  }
  return list;
}

/** 删除平台托管作品的本地目录（严格限定在 appsDir/<appId> 内，绝不触碰用户工作区）。 */
export function removeGalleryManagedApp(appsDir: string, appId: string): boolean {
  const target = galleryManagedAppDirFor(appsDir, appId);
  if (!target) return false;
  try {
    rmSync(target, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** 清理孤儿托管目录与残留临时目录（清单里已不存在的目录及 `.tmp-*` 残留）。 */
export function pruneGalleryManagedApps(appsDir: string, apps: readonly GalleryApp[]): number {
  let removed = 0;
  let entries: string[];
  try {
    entries = readdirSync(appsDir);
  } catch {
    return 0;
  }
  const keep = new Set(apps.filter((app) => isManagedGalleryApp(app)).map((app) => app.id));
  for (const name of entries) {
    if (keep.has(name)) continue;
    // 跳过显式 .bak- 备份目录以外的孤儿目录（以及残留 .tmp- 目录）
    if (name.includes(".bak-")) continue;
    try {
      rmSync(join(appsDir, name), { recursive: true, force: true });
      removed += 1;
    } catch {
      // 清理失败不影响主流程
    }
  }
  return removed;
}

/** 缩略图写盘（调用方已拿到 PNG 字节）：返回文件名（存进条目的 thumb 字段）。 */
export function writeGalleryThumb(thumbsDir: string, fileName: string, data: Buffer): void {
  mkdirSync(thumbsDir, { recursive: true });
  writeFileSync(join(thumbsDir, fileName), data);
}

/** 读缩略图字节；文件缺失返回 undefined（卡片降级为类型徽标，不是错误）。 */
export function readGalleryThumb(thumbsDir: string, fileName: string): Buffer | undefined {
  // 只允许目录内的纯文件名：条目来自可手改的 json，防 `..` 越界读。
  if (!isSafeThumbName(fileName)) return undefined;
  try {
    return readFileSync(join(thumbsDir, fileName));
  } catch {
    return undefined;
  }
}

export function removeGalleryThumb(thumbsDir: string, fileName: string | undefined): void {
  if (!fileName || !isSafeThumbName(fileName)) return;
  try {
    rmSync(join(thumbsDir, fileName), { force: true });
  } catch {
    // 删除失败不影响清单一致性（残留文件在下次同名写入时覆盖）
  }
}

/** 清理孤儿缩略图：清单里已不存在的 `gallery-*.png`（手工删条目、外部工具改过 json 的兜底）。 */
export function pruneGalleryThumbs(thumbsDir: string, apps: readonly GalleryApp[]): number {
  let removed = 0;
  let entries: string[];
  try {
    entries = readdirSync(thumbsDir);
  } catch {
    return 0;
  }
  const keep = new Set(apps.map((app) => app.thumb).filter((name): name is string => Boolean(name)));
  for (const name of entries) {
    if (!/^gallery-.*\.(?:png|jpe?g|webp|svg)$/iu.test(name) || keep.has(name)) continue;
    removeGalleryThumb(thumbsDir, name);
    removed += 1;
  }
  return removed;
}

/** 目录内的纯文件名（拒绝路径分隔符与 `..`）。 */
export function isSafeThumbName(name: string): boolean {
  return Boolean(name) && !name.includes("/") && !name.includes("\\") && name !== "." && name !== "..";
}

/** 词法边界：target 是否落在 root 之内（大小写口径同 shared 的入口换算）。 */
function lexicalWithin(root: string, target: string): boolean {
  const relation = relativePath(resolve(root), resolve(target));
  if (!relation) return true;
  return relation !== ".." && !relation.startsWith(`..${sep}`) && !isAbsolute(relation);
}

/**
 * 真实路径越界检查（2026-11-16）：词法判定（`path.relative` / resolve）只能防
 * `../` 这类写法，防不住软链接 / 目录联接（junction）——工作区里的一个链接可以
 * 把落点指到外面去，而 `link/../x` 在 OS 上是「先跳出再回跳」，词法折叠却会算成
 * 工作区内的 `x`。
 *
 * 所以这里**逐段**用 realpath 落盘：每一段都解析成真实路径，`..` 作用在真实目录上
 * （与 OS 一致）。返回：
 * - true：真实落点仍在工作区内（不存在的尾部按词法拼，再与真实根比较）；
 * - false：真实落点跑到工作区外；
 * - undefined：工作区根取不到真实路径（调用方必须 fail-closed，不能当合法）。
 */
export async function realPathInsideWorkspace(root: string, rawPath: string): Promise<boolean | undefined> {
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return undefined;
  }
  const relative = isAbsolute(rawPath)
    ? galleryEntryFromAbsolute(root, rawPath)
    : normalizeGalleryEntry(rawPath);
  if (relative === undefined) return false;
  let current = realRoot;
  let missing = false;
  for (const segment of relative.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      current = dirname(current);
    } else if (missing) {
      current = join(current, segment);
    } else {
      const next = join(current, segment);
      try {
        current = await realpath(next);
      } catch {
        // 不存在的尾部：剩下的段已经无法再是链接，按词法拼到底（最后的归属判定仍走真实根）。
        missing = true;
        current = next;
      }
    }
    if (galleryEntryFromAbsolute(realRoot, current) === undefined) return false;
  }
  return galleryEntryFromAbsolute(realRoot, current) !== undefined;
}

/**
 * 发布前的路径边界断言（词法 + 真实路径，fail-closed）：越界直接报错，调用方
 * 据此中止发布（不产生任何条目变化）。`what` 进错误文案（「作品路径」 /「封面图片」）。
 */
export async function assertGalleryPathInside(root: string, rawPath: string, what: string): Promise<void> {
  const absolute = isAbsolute(rawPath) ? resolve(rawPath) : resolve(root, rawPath);
  if (!lexicalWithin(root, absolute)) throw new Error(`${what}必须位于当前工作区内：${rawPath}`);
  const real = await realPathInsideWorkspace(root, rawPath);
  if (real === undefined) throw new Error(`无法确认${what}的真实路径（${rawPath}）：为免发布到工作区外，已中止`);
  if (!real) throw new Error(`${what}通过链接指向工作区外（${rawPath}）：为免发布到工作区外，已中止`);
}
