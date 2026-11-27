import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AutomationDeliverableFile } from "../shared/protocol.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 4_000;
const MAX_DELIVERABLE_FILES = 20;

export interface WorkspaceGitSnapshot {
  /** 运行前 HEAD commit（若新产生了提交，也可识别本次提交里改动的文件）。 */
  head?: string;
  /** 文件相对路径 → 状态+大小+mtime 指纹，用于区分「运行前就脏的文件」与「本次真正改过的文件」。 */
  entries: Map<string, string>;
}

async function runGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", args, {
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

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
    return trimmed.slice(1, -1).replace(/\\"/gu, "\"").replace(/\\\\/gu, "\\");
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

/**
 * 任务结束后对比运行前快照，提取本次运行实际产生/修改/提交的交付文件清单（最多 20 条）。
 * 只归因「本次变化或新提交」的文件，避免把用户原本未提交的脏文件算到后台任务头上。
 */
export async function diffWorkspaceDeliverables(
  workspace: string,
  before: WorkspaceGitSnapshot | undefined
): Promise<AutomationDeliverableFile[]> {
  if (!before) return [];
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
        if (!filePath) continue;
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
    const fingerprint = fileFingerprint(workspace, filePath, info.code);
    if (before.entries.get(filePath) === fingerprint) continue;
    const stat = workingNumstat.get(filePath);
    deliverables.set(filePath, {
      path: filePath,
      status: info.status,
      ...(stat ? { added: stat.added, removed: stat.removed } : {})
    });
  }

  return [...deliverables.values()].slice(0, MAX_DELIVERABLE_FILES);
}
