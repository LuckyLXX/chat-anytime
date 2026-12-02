import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;

/**
 * 为启用 `worktreeIsolation` 的后台派发任务准备独立的 Git Worktree 目录：
 * - 让同一个 Git 仓库的多个写任务可以真正并行执行而不争抢工作区互斥锁；
 * - 落盘路径：`<agentDir>/pidesktop-worktrees/<repoName>-<shortId>`，分支名：`pidesktop/<shortId>`；
 * - 容错降级：目标目录不是 Git 仓库、无提交历史或 `git worktree add` 失败时，温和回落到原工作区并给出原因。
 */

export interface PrepareWorktreeResult {
  workspace: string;
  worktreePath?: string;
  worktreeBranch?: string;
  fallbackReason?: string;
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  return cleaned || "task";
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 1_024 * 1_024
  });
  return stdout.trim();
}

export async function preparePersonalWorktree(options: {
  agentDir: string;
  workspace: string;
  taskId: string;
  existingWorktreePath?: string;
  existingWorktreeBranch?: string;
}): Promise<PrepareWorktreeResult> {
  const sourceWorkspace = resolve(options.workspace);
  if (options.existingWorktreePath && existsSync(options.existingWorktreePath)) {
    return {
      workspace: resolve(options.existingWorktreePath),
      worktreePath: resolve(options.existingWorktreePath),
      ...(options.existingWorktreeBranch ? { worktreeBranch: options.existingWorktreeBranch } : {})
    };
  }

  let repoRoot: string;
  try {
    repoRoot = resolve(await runGit(sourceWorkspace, ["rev-parse", "--show-toplevel"]));
  } catch {
    return { workspace: sourceWorkspace, fallbackReason: "目标目录不是 Git 仓库，回落原工作区执行" };
  }

  try {
    await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    return { workspace: sourceWorkspace, fallbackReason: "仓库尚无初始提交（HEAD 不存在），回落原工作区执行" };
  }

  const shortId = sanitizeSegment(options.taskId.replace(/^rework:/u, "").slice(0, 12));
  const repoSlug = sanitizeSegment(basename(repoRoot));
  const worktreesRoot = join(options.agentDir, "pidesktop-worktrees");
  mkdirSync(worktreesRoot, { recursive: true });
  const worktreePath = resolve(join(worktreesRoot, `${repoSlug}-${shortId}`));
  const branchName = `pidesktop/${shortId}`;

  if (existsSync(worktreePath)) {
    return { workspace: worktreePath, worktreePath, worktreeBranch: branchName };
  }

  try {
    await runGit(repoRoot, ["worktree", "add", "-b", branchName, worktreePath, "HEAD"]);
    return { workspace: worktreePath, worktreePath, worktreeBranch: branchName };
  } catch (error) {
    // 分支已存在时尝试直接附着已有分支。
    try {
      await runGit(repoRoot, ["worktree", "add", worktreePath, branchName]);
      return { workspace: worktreePath, worktreePath, worktreeBranch: branchName };
    } catch {
      const reason = error instanceof Error ? error.message : String(error);
      return { workspace: sourceWorkspace, fallbackReason: `创建 Git Worktree 失败（${reason.slice(0, 120)}），回落原工作区执行` };
    }
  }
}
