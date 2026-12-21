import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AutomationDeliverableFile } from "../shared/protocol.js";
import { filterExistingWorkspacePaths, safeRelativePath } from "./workspace-preview.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 4_000;
const MAX_DELIVERABLE_FILES = 20;
const MAX_SYNTHETIC_DIFF_BYTES = 256 * 1024;

export interface WorkspaceGitSnapshot {
  /** 运行前 HEAD commit（若新产生了提交，也可识别本次提交里改动的文件）。 */
  head?: string;
  /** 文件相对路径 → 状态+大小+mtime 指纹，用于区分「运行前就脏的文件」与「本次真正改过的文件」。 */
  entries: Map<string, string>;
}

async function runGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    // 禁用 core.quotePath，让 git 直接输出 UTF-8 中文/非 ASCII 路径，
    // 避免 status/diff 把中文文件名编码成 \351\200\232 这类八进制转义串。
    const { stdout } = await execFileAsync("git", ["-c", "core.quotePath=false", ...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true
    });
    return stdout;
  } catch {
    return undefined;
  }
}

/** 解码 git C-style 引号路径（含八进制 UTF-8 字节序列，例如 `\351\200\232`）。 */
function decodeGitEscapedString(inner: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === "\\" && i + 1 < inner.length) {
      const oct = inner.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/u.test(oct)) {
        bytes.push(Number.parseInt(oct, 8));
        i += 3;
        continue;
      }
      const next = inner[i + 1]!;
      i += 1;
      if (next === "n") bytes.push(0x0a);
      else if (next === "r") bytes.push(0x0d);
      else if (next === "t") bytes.push(0x09);
      else if (next === "b") bytes.push(0x08);
      else if (next === "f") bytes.push(0x0c);
      else if (next === "v") bytes.push(0x0b);
      else if (next === "a") bytes.push(0x07);
      else bytes.push(...Buffer.from(next, "utf8"));
      continue;
    }
    bytes.push(...Buffer.from(ch, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
    return decodeGitEscapedString(trimmed.slice(1, -1));
  }
  return trimmed;
}

/** 解析 `git status --porcelain=v1 -uall` 输出为 `path -> { code, status }`。 */
export function parsePorcelainStatus(stdout: string): Map<string, { code: string; status: AutomationDeliverableFile["status"] }> {
  const result = new Map<string, { code: string; status: AutomationDeliverableFile["status"] }>();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    if (rawLine.length < 4) continue;
    const code = rawLine.slice(0, 2);
    let pathPart = rawLine.slice(3);
    let status: AutomationDeliverableFile["status"] = "modified";
    if (code === "??" || code.includes("A")) {
      status = "added";
    } else if (code.includes("D")) {
      status = "deleted";
    } else if (code.includes("R")) {
      status = "renamed";
      const arrow = pathPart.indexOf(" -> ");
      if (arrow >= 0) pathPart = pathPart.slice(arrow + 4);
    }
    const filePath = unquoteGitPath(pathPart);
    if (!filePath) continue;
    result.set(filePath, { code, status });
  }
  return result;
}

/** 解析 `git diff --numstat` 输出为 `path -> { added, removed }`。 */
export function parseNumstat(stdout: string): Map<string, { added: number; removed: number }> {
  const map = new Map<string, { added: number; removed: number }>();
  for (const line of stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? undefined : Number(parts[0]);
    const removed = parts[1] === "-" ? undefined : Number(parts[1]);
    const filePath = unquoteGitPath(parts.slice(2).join("\t"));
    if (!filePath) continue;
    if (added !== undefined && Number.isFinite(added) && removed !== undefined && Number.isFinite(removed)) {
      map.set(filePath, { added, removed });
    }
  }
  return map;
}

function fileFingerprint(workspace: string, relativePath: string, code: string): string {
  try {
    const stat = statSync(join(workspace, relativePath));
    return `${code}|${stat.size}|${Math.trunc(stat.mtimeMs)}`;
  } catch {
    return `${code}|missing`;
  }
}

/** 在后台任务启动前抓取工作区 git 快照；非 git 目录或 git 不可用时静默返回 undefined。 */
export async function snapshotWorkspaceGitState(workspace: string): Promise<WorkspaceGitSnapshot | undefined> {
  const porcelain = await runGit(workspace, ["status", "--porcelain=v1", "-uall"]);
  if (porcelain === undefined) return undefined;
  const headOut = await runGit(workspace, ["rev-parse", "HEAD"]);
  const head = headOut?.trim() || undefined;
  const entries = new Map<string, string>();
  for (const [path, info] of parsePorcelainStatus(porcelain)) {
    entries.set(path, fileFingerprint(workspace, path, info.code));
  }
  return { head, entries };
}

export interface DiffWorkspaceDeliverablesOptions {
  /**
   * 仅归因本次运行显式触碰/声明的工作区相对路径（共享工作区防并发污染）：
   * - 传入时（含空集合）：只从 Git 提交历史/工作树中为这些路径补充 status 与 +/- 行数，
   *   绝不把同一工作区里其他会话并发编辑或 `git commit` 的无关文件算到本任务头上；
   * - 省略时（例如独占 Worktree 隔离运行）：按整仓前后快照差分全量采集。
   */
  allowedPaths?: readonly string[] | ReadonlySet<string>;
}

/**
 * 任务结束后对比运行前快照，提取本次运行实际产生/修改/提交的交付文件清单（最多 20 条）。
 * - 独占工作区（未传 `allowedPaths`）：归因「本次变化或新提交」的全部文件，忽略运行前就脏且未动的旧文件；
 * - 共享工作区（传入 `allowedPaths`）：严格收敛到本次会话自身触碰/声明的路径集合，避免并发会话的修改或 commit 串单。
 */
export async function diffWorkspaceDeliverables(
  workspace: string,
  before: WorkspaceGitSnapshot | undefined,
  options?: DiffWorkspaceDeliverablesOptions
): Promise<AutomationDeliverableFile[]> {
  if (!before) return [];

  let allowedLower: Set<string> | undefined;
  if (options?.allowedPaths !== undefined) {
    allowedLower = new Set<string>();
    for (const rawPath of options.allowedPaths) {
      const rel = normalizeWorkspacePathCandidate(workspace, rawPath);
      if (rel) allowedLower.add(rel.toLowerCase());
    }
    // 共享工作区且本轮未触碰任何工作区内路径：直接返回空，避免白跑 git 子进程或误吞外部改动。
    if (allowedLower.size === 0) return [];
  }

  const isAllowed = (filePath: string): boolean => {
    if (!allowedLower) return true;
    const normalized = safeRelativePath(workspace, filePath) ?? filePath.replace(/\\/gu, "/");
    return allowedLower.has(normalized.toLowerCase());
  };

  const porcelain = await runGit(workspace, ["status", "--porcelain=v1", "-uall"]);
  if (porcelain === undefined) return [];
  const currentHead = (await runGit(workspace, ["rev-parse", "HEAD"]))?.trim() || undefined;

  const deliverables = new Map<string, AutomationDeliverableFile>();
  const workingNumstat = parseNumstat((await runGit(workspace, ["diff", "--numstat", "HEAD"])) ?? "");

  // 1. 若本次运行期间产生了新 commit，把 before.head..currentHead 的提交变更纳入交付物。
  if (before.head && currentHead && before.head !== currentHead) {
    const committedStatus = await runGit(workspace, ["diff", "--name-status", `${before.head}..${currentHead}`]);
    const committedNumstat = parseNumstat((await runGit(workspace, ["diff", "--numstat", `${before.head}..${currentHead}`])) ?? "");
    if (committedStatus) {
      for (const line of committedStatus.split(/\r?\n/u)) {
        if (!line.trim()) continue;
        const parts = line.split("\t");
        const code = parts[0] ?? "";
        const filePath = unquoteGitPath(parts[parts.length - 1] ?? "");
        if (!filePath || !isAllowed(filePath)) continue;
        const status: AutomationDeliverableFile["status"] = code.startsWith("A")
          ? "added"
          : code.startsWith("D")
            ? "deleted"
            : code.startsWith("R")
              ? "renamed"
              : "modified";
        const stat = committedNumstat.get(filePath);
        deliverables.set(filePath, {
          path: filePath,
          status,
          ...(stat ? { added: stat.added, removed: stat.removed } : {})
        });
      }
    }
  }

  // 2. 工作树里在本次运行期间新增或发生变化的未提交文件。
  for (const [filePath, info] of parsePorcelainStatus(porcelain)) {
    if (!isAllowed(filePath)) continue;
    const fingerprint = fileFingerprint(workspace, filePath, info.code);
    if (!allowedLower && before.entries.get(filePath) === fingerprint) continue;
    const stat = workingNumstat.get(filePath);
    deliverables.set(filePath, {
      path: filePath,
      status: info.status,
      ...(stat ? { added: stat.added, removed: stat.removed } : {})
    });
  }

  return [...deliverables.values()].slice(0, MAX_DELIVERABLE_FILES);
}

function isExternalDeliverableUrl(raw: string): boolean {
  return /^https?:\/\/\S+$/iu.test(raw.trim());
}

function normalizeWorkspacePathCandidate(workspace: string, raw: string): string | undefined {
  const clean = raw.trim().replace(/^["'`]+|["'`]+$/gu, "");
  if (!clean || isExternalDeliverableUrl(clean)) return undefined;
  return safeRelativePath(workspace, clean);
}

/**
 * 双源融合本次后台运行的全部交付物：
 * 1. Git 变更快照（保留新增/修改/删除状态与 +/- 行数统计）；
 * 2. 工具执行落盘产物（write/edit/delegate_agent 与 bash/MCP 生成的图/PDF/HTML/报告，
 *    覆盖非 Git 工作区与 .gitignore 忽略目录）；
 * 3. worker_report 显式声明的核心交付物（文件项标记 featured 并置顶，URL 单独返回）。
 * 同时复核磁盘存在性，剔除运行途中已删掉的临时文件（deleted 条目除外）。
 */
export async function mergeRunDeliverables(input: {
  workspace: string;
  gitDeliverables: readonly AutomationDeliverableFile[];
  executionPaths: readonly string[];
  declaredDeliverables?: readonly string[];
}): Promise<{ files: AutomationDeliverableFile[]; urls: string[] }> {
  const merged = new Map<string, AutomationDeliverableFile>();
  const urls: string[] = [];
  const seenUrls = new Set<string>();
  const featuredKeys = new Set<string>();

  for (const item of input.gitDeliverables) {
    const normalized = safeRelativePath(input.workspace, item.path) ?? item.path.replace(/\\/gu, "/");
    if (!normalized) continue;
    merged.set(normalized.toLowerCase(), { ...item, path: normalized });
  }

  for (const rawPath of input.executionPaths) {
    const rel = normalizeWorkspacePathCandidate(input.workspace, rawPath);
    if (!rel) continue;
    const key = rel.toLowerCase();
    if (!merged.has(key)) {
      merged.set(key, { path: rel, status: "added" });
    }
  }

  for (const rawDeclared of input.declaredDeliverables ?? []) {
    const clean = rawDeclared.trim();
    if (!clean) continue;
    if (isExternalDeliverableUrl(clean)) {
      const key = clean.toLowerCase();
      if (!seenUrls.has(key) && urls.length < 8) {
        seenUrls.add(key);
        urls.push(clean.slice(0, 300));
      }
      continue;
    }
    const rel = normalizeWorkspacePathCandidate(input.workspace, clean);
    if (!rel) continue;
    const key = rel.toLowerCase();
    featuredKeys.add(key);
    const existing = merged.get(key);
    if (existing) {
      merged.set(key, { ...existing, featured: true });
    } else {
      merged.set(key, { path: rel, status: "added", featured: true });
    }
  }

  const nonDeletedPaths = [...merged.values()]
    .filter((item) => item.status !== "deleted")
    .map((item) => item.path);
  const existingSet = nonDeletedPaths.length > 0
    ? await filterExistingWorkspacePaths(input.workspace, nonDeletedPaths)
    : new Set<string>();
  const existingLowerSet = existingSet
    ? new Set([...existingSet].map((item) => item.toLowerCase()))
    : undefined;

  const files: AutomationDeliverableFile[] = [];
  for (const item of merged.values()) {
    if (item.status !== "deleted" && existingLowerSet && !existingLowerSet.has(item.path.toLowerCase())) {
      continue;
    }
    const isFeatured = item.featured === true || featuredKeys.has(item.path.toLowerCase());
    files.push(isFeatured ? { ...item, featured: true } : item);
  }

  // 显式声明的核心交付物置顶，其余保持采集顺序。
  files.sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)));

  return {
    files: files.slice(0, MAX_DELIVERABLE_FILES),
    urls
  };
}

function buildAddedFileUnifiedDiff(relativePath: string, content: string): string {
  const normalized = content.replace(/\r\n/gu, "\n");
  const lines = normalized.length === 0 ? [] : normalized.split("\n");
  // 若末尾带换行，split 会多出最后一个空元素，去掉它以免多算一行空 diff。
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const body = lines.map((line) => `+${line}`).join("\n");
  return [
    `diff --git a/${relativePath} b/${relativePath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relativePath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    body
  ].join("\n");
}

/**
 * 读取工作区单个文件的 Unified Diff（供总控模式 / 工作台原地审阅代码改动）：
 * 1) 优先 `git diff HEAD -- <file>`（含工作区 + 暂存区变更，含已删除文件）；
 * 2) 若仓库尚无 HEAD，回退 `git diff -- <file>`；
 * 3) 若工作树干净但该文件是未跟踪新文件或非 Git 目录新文件，构造标准新增文件 unified diff（≤256KB 纯文本）；
 * 4) 若工作树干净且属于 Git 仓库已跟踪文件（任务期间已 commit），回退读取最近一次提交的 patch。
 */
export async function readWorkspaceFileGitDiff(workspace: string, requestedPath: string): Promise<string | undefined> {
  const rel = safeRelativePath(workspace, requestedPath);
  if (!rel) return undefined;

  const headDiff = await runGit(workspace, ["diff", "HEAD", "--", rel]);
  if (headDiff && headDiff.trim().length > 0) return headDiff;

  // 仅当 git diff HEAD 可执行（说明是有效 Git 仓库且存在 HEAD）时再进一步探测未跟踪/已提交状态；
  // 非 Git 目录直接跳过后续 git 子进程，避免在 Windows 上白跑多次进程启动开销。
  if (headDiff !== undefined) {
    const untracked = await runGit(workspace, ["ls-files", "--others", "--exclude-standard", "--", rel]);
    const isUntracked = Boolean(untracked && untracked.trim().length > 0);
    if (!isUntracked) {
      const committedDiff = await runGit(workspace, ["log", "-n", "1", "--format=", "-p", "--", rel]);
      if (committedDiff && committedDiff.trim().length > 0) return committedDiff;
    }
  }

  try {
    const absPath = join(workspace, rel);
    const stat = statSync(absPath);
    if (!stat.isFile() || stat.size > MAX_SYNTHETIC_DIFF_BYTES) return undefined;
    const buf = readFileSync(absPath);
    const probeLen = Math.min(buf.length, 8192);
    for (let i = 0; i < probeLen; i += 1) {
      if (buf[i] === 0) return undefined; // 二进制文件不生成文本 diff
    }
    return buildAddedFileUnifiedDiff(rel, buf.toString("utf8"));
  } catch {
    return undefined;
  }
}
