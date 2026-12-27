import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, type Dirent } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import type { SkillDetail, SkillFileEntry, SkillFilePreview } from "../shared/protocol.js";

/**
 * Skill 详情读取（设置页「Skill」右侧详情用）。
 *
 * 目的很窄：把一个 Skill 的**文件内容**给用户看——SKILL.md 正文 + 目录里的附件
 * 清单。目录本身（ResourceCatalog.skills）是高频推送，不塞正文（26 个 Skill 的
 * SKILL.md 合计数百 KB，每次 emitResourceCatalog 都带上纯属浪费），所以这里做成
 * 一条按需命令 `skill.inspect` 的实现，由渲染端选中条目时发起。
 *
 * 三条边界（都会实际碰到）：
 * 1. **只认已知 Skill**：调用方必须先用目录里的 id 找到 filePath 再传进来，本模块
 *    不接受任意路径——否则就成了渲染端可读全盘的口子。
 * 2. **跳过噪声目录**：内置 skill 目录里常有 `__pycache__`、`.pyc`、`.git`、
 *    `node_modules`（computer-use/theme-creator 实测都有），列表里出现它们只会让
 *    「附件」变成垃圾场。
 * 3. **有上限**：正文按字符截断、附件按条数截断（并在详情里标记），避免一个
 *    巨型目录把设置页卡住；截断是显式的，不静默丢。
 */

/** SKILL.md 正文上限（字符）。当前最大的内置 SKILL.md ≈ 28KB，留足余量。 */
export const SKILL_CONTENT_MAX_CHARS = 240_000;
/** 附件条数上限（含子目录递归）。 */
export const SKILL_FILES_MAX = 200;
/** 附件递归深度上限（skill 目录算第 0 层）。 */
export const SKILL_FILE_MAX_DEPTH = 5;
/** 单个附件按需预览的字符上限（约 128 KB 文本，避免大脚本把设置页卡死）。 */
export const SKILL_FILE_PREVIEW_MAX_CHARS = 128_000;
/** 附件预览读盘硬上限（字节）：超过则不读取整文件，避免图片/大归档爆内存。 */
const SKILL_FILE_PREVIEW_MAX_READ_BYTES = 2 * 1024 * 1024;
/** 明确视为二进制的扩展名（直接回 binary=true，不强行解码成乱码）。 */
const BINARY_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".avif", ".pdf", ".zip", ".gz", ".tar", ".7z", ".rar", ".exe", ".dll", ".so", ".dylib", ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".wav", ".webm", ".xlsx", ".docx", ".pptx", ".pyc", ".db", ".sqlite"]);

/** 不当作附件展示的目录名（缓存/依赖/版本库/VCS 元数据）。 */
const SKIP_DIR_NAMES = new Set(["__pycache__", "node_modules", "bower_components", ".git", ".svn", ".hg", ".venv", "venv", "dist", "build", "coverage"]);
/** 不当作附件展示的文件名（系统垃圾文件）。 */
const SKIP_FILE_NAMES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

/** 读取结果 → 协议详情。失败也返回一条带 error 的详情（渲染端只需处理一种形态）。 */
export function inspectSkill(skill: { id: string; filePath?: string }): SkillDetail {
  const empty: SkillDetail = { id: skill.id, filePath: skill.filePath ?? "", content: "", files: [] };
  if (!skill.filePath) return { ...empty, error: "该 Skill 没有记录 SKILL.md 路径，无法读取内容" };

  let raw: string;
  try {
    raw = readFileSync(skill.filePath, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ...empty, error: `读取 SKILL.md 失败：${reason}` };
  }

  const truncated = raw.length > SKILL_CONTENT_MAX_CHARS;
  const content = truncated ? raw.slice(0, SKILL_CONTENT_MAX_CHARS) : raw;
  const walked = listSkillFiles(dirname(skill.filePath));
  return {
    ...empty,
    content,
    ...(truncated ? { contentTruncated: true } : {}),
    files: walked.files,
    ...(walked.truncated ? { filesTruncated: true } : {})
  };
}

interface WalkResult {
  files: SkillFileEntry[];
  truncated: boolean;
}

/** 递归列出 skill 目录里的附件（跳过 SKILL.md、隐藏项与噪声目录）。 */
export function listSkillFiles(dir: string): WalkResult {
  const files: SkillFileEntry[] = [];
  let truncated = false;

  const walk = (current: string, depth: number): void => {
    if (truncated || depth > SKILL_FILE_MAX_DEPTH) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      if (entry.name.startsWith(".") || SKIP_FILE_NAMES.has(entry.name)) continue;
      const fullPath = join(current, entry.name);
      // 符号链接一律跳过：skill 目录本身可能是链接（Windows junction），但内部再
      // 跟链接就有环与越界的风险，而附件清单不需要这个能力。
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(entry.name)) continue;
        walk(fullPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      // SKILL.md 是主体内容，不重复进附件清单。
      if (depth === 0 && entry.name.toLowerCase() === "skill.md") continue;
      if (files.length >= SKILL_FILES_MAX) {
        truncated = true;
        return;
      }
      files.push({ path: relativePosix(dir, fullPath), size: fileSize(fullPath) });
    }
  };

  walk(dir, 0);
  files.sort((left, right) => left.path.localeCompare(right.path));
  return { files, truncated };
}

function relativePosix(root: string, target: string): string {
  return target.slice(root.length + 1).split(sep).join("/");
}

/** 单文件大小；stat 失败给 0（列表照常展示，不因为一个文件消失而整页报错）。 */
function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function normalizedLowerPath(path: string): string {
  return resolve(path).replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
}

/** 校验附件相对路径（防穿越、防隐藏目录/噪声目录、防盘符/控制字符）。 */
function validateAttachmentRelativePath(raw: string): string | undefined {
  const normalized = raw.trim().replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || normalized.includes(":")) return undefined;
  if (/[\u0000-\u001f\u007f]/u.test(normalized)) return undefined;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || segment.startsWith("."))) return undefined;
  if (segments.some((segment) => SKIP_DIR_NAMES.has(segment) || SKIP_FILE_NAMES.has(segment))) return undefined;
  return normalized;
}

/**
 * 按需读取 Skill 目录内单个附件的文本内容（设置页点击附件行触发）。
 * 严守两条边界：相对路径校验 + realpath 目录 containment，不接受越界或符号链接逃逸；
 * 二进制文件直接标 binary=true，超大文本按上限截断并标 truncated=true。
 */
export function inspectSkillFile(skill: { id: string; filePath?: string }, rawRelativePath: string): SkillFilePreview {
  const base: SkillFilePreview = { id: skill.id, path: rawRelativePath, content: "" };
  if (!skill.filePath) return { ...base, error: "该 Skill 没有记录路径，无法读取附件" };
  const relative = validateAttachmentRelativePath(rawRelativePath);
  if (!relative) return { ...base, error: "附件路径不合法，拒绝读取" };
  const skillDir = dirname(skill.filePath);
  const target = resolve(skillDir, ...relative.split("/"));

  let realDir: string;
  let realTarget: string;
  try {
    realDir = realpathSync(skillDir);
    realTarget = realpathSync(target);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ...base, path: relative, error: `读取附件失败：${reason}` };
  }
  const dirLower = normalizedLowerPath(realDir);
  const targetLower = normalizedLowerPath(realTarget);
  if (!targetLower.startsWith(`${dirLower}/`)) {
    return { ...base, path: relative, error: "附件路径越出 Skill 目录范围，拒绝读取" };
  }

  let stat;
  try {
    stat = statSync(realTarget);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ...base, path: relative, error: `读取附件失败：${reason}` };
  }
  if (!stat.isFile()) return { ...base, path: relative, error: "目标不是普通文件" };
  if (BINARY_EXTENSIONS.has(extname(realTarget).toLowerCase())) {
    return { ...base, path: relative, binary: true };
  }
  if (stat.size > SKILL_FILE_PREVIEW_MAX_READ_BYTES) {
    return { ...base, path: relative, error: `附件体积过大（${(stat.size / 1024 / 1024).toFixed(1)} MB），请打开所在目录查看` };
  }

  let raw: Buffer;
  try {
    raw = readFileSync(realTarget);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ...base, path: relative, error: `读取附件失败：${reason}` };
  }
  const sampleLength = Math.min(raw.length, 8192);
  for (let index = 0; index < sampleLength; index += 1) {
    if (raw[index] === 0) return { ...base, path: relative, binary: true };
  }
  const decoded = raw.toString("utf8");
  const truncated = decoded.length > SKILL_FILE_PREVIEW_MAX_CHARS;
  return {
    ...base,
    path: relative,
    content: truncated ? decoded.slice(0, SKILL_FILE_PREVIEW_MAX_CHARS) : decoded,
    ...(truncated ? { truncated: true } : {})
  };
}

/** 递归复制 Skill 目录（跳过缓存/依赖/隐藏项/符号链接与 .pyc）。 */
function copySkillTree(sourceDir: string, targetDir: string, depth = 0): void {
  if (depth > SKILL_FILE_MAX_DEPTH + 2) return;
  mkdirSync(targetDir, { recursive: true });
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || SKIP_FILE_NAMES.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const from = join(sourceDir, entry.name);
    const to = join(targetDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      copySkillTree(from, to, depth + 1);
      continue;
    }
    if (!entry.isFile() || entry.name.toLowerCase().endsWith(".pyc")) continue;
    copyFileSync(from, to);
  }
}

/**
 * 将内置或共享 Skill 原子复制到用户全局目录 `<agentDir>/pidesktop-skills/<slug>` 以便安全自定义。
 * 写临时目录再 rename：中途失败不留半套目录；目标已存在时拒绝静默覆盖。
 */
export function forkSkillToGlobal(
  skill: { slug?: string; filePath?: string; scope: string; source: string },
  globalSkillsRoot: string
): { slug: string; targetDir: string } {
  if (!skill.filePath) throw new Error("该 Skill 没有磁盘路径，无法复制");
  if (skill.scope !== "bundled" && skill.source !== "共享目录") {
    throw new Error("只有内置或共享目录的 Skill 需要复制到用户全局目录自定义");
  }
  const sourceDir = dirname(skill.filePath);
  const slug = skill.slug?.trim() || basename(sourceDir);
  if (!slug || slug === "." || slug === ".." || /[\\/:*?"<>|]/u.test(slug)) {
    throw new Error(`无效的 Skill 目录名：${slug}`);
  }
  mkdirSync(globalSkillsRoot, { recursive: true });
  const targetDir = join(globalSkillsRoot, slug);
  if (existsSync(targetDir)) {
    throw new Error(`用户全局目录已存在同名 Skill「${slug}」，请直接编辑该目录或先删除后再复制`);
  }
  const tempDir = join(globalSkillsRoot, `.${slug}.fork-${process.pid}-${Date.now()}`);
  try {
    copySkillTree(sourceDir, tempDir);
    renameSync(tempDir, targetDir);
  } catch (error) {
    rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
  return { slug, targetDir };
}

/**
 * 删除用户自建的全局（`用户资源`）、分组（`当前分组`）或项目（`当前项目`）Skill 目录。
 * 严格拒绝内置资产与共享目录 `~/.agents/skills/`，并校验目录真实位于允许根的直接子级。
 */
export function deleteLocalSkill(
  skill: { slug?: string; filePath?: string; scope: string; source: string },
  allowedRoots: { globalDir: string; groupDir?: string; projectDir?: string }
): { slug: string; deletedDir: string; scope: "global" | "group" | "project" } {
  if (!skill.filePath) throw new Error("该 Skill 没有磁盘路径，无法删除");
  const isProject = skill.scope === "project";
  const isGroup = skill.scope === "group";
  const isUserGlobal = skill.scope === "global" && skill.source === "用户资源";
  if (!isProject && !isGroup && !isUserGlobal) {
    throw new Error(skill.scope === "bundled" ? "内置 Skill 随应用分发，不可删除（可停用开关或复制到全局覆盖）" : "共享目录（~/.agents/skills）中的 Skill 不在此处删除，请前往原目录管理");
  }
  const allowedRoot = isProject
    ? allowedRoots.projectDir
    : isGroup
      ? allowedRoots.groupDir
      : allowedRoots.globalDir;
  if (!allowedRoot) throw new Error("缺少对应的 Skill 根目录，无法删除");

  const skillDir = dirname(skill.filePath);
  const parentDir = dirname(skillDir);
  let realParent = parentDir;
  let realAllowedRoot = allowedRoot;
  try {
    realParent = realpathSync(parentDir);
    realAllowedRoot = realpathSync(allowedRoot);
  } catch {
    // 任一路径不可 realpath 时按归一化路径比对兜底
  }
  if (normalizedLowerPath(realParent) !== normalizedLowerPath(realAllowedRoot)) {
    throw new Error("目标 Skill 目录不在允许的技能根目录下，拒绝删除");
  }
  const slug = skill.slug?.trim() || basename(skillDir);
  rmSync(skillDir, { recursive: true, force: true });
  return { slug, deletedDir: skillDir, scope: isProject ? "project" : isGroup ? "group" : "global" };
}
