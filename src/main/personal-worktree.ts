import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { AutomationGitTarget } from "../shared/protocol.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;
const GIT_FETCH_TIMEOUT_MS = 45_000;
const VALID_REMOTE_NAME = /^[A-Za-z0-9._-]{1,64}$/u;
const VALID_COMMIT_SHA = /^[0-9a-fA-F]{7,64}$/u;
const VALID_GIT_REF = /^(?!-)[A-Za-z0-9._/@{}-]{1,200}$/u;

/**
 * 为启用 `worktreeIsolation` 或携带 `gitTarget`（如代码仓库 Webhook Review）的后台派发任务准备独立的 Git Worktree 目录：
 * - 普通隔离写任务：落盘 `<agentDir>/pidesktop-worktrees/<repoName>-<shortId>`，分支名 `pidesktop/<shortId>`；
 * - 远端目标快照任务（`gitTarget`）：先在源仓库静默 `git fetch` 拉取目标提交（绝不触碰主工作区分支与未提交修改），
 *   再用 `git worktree add --detach` 检出目标 SHA 的只读快照；
 * - 容错降级：目标目录不是 Git 仓库、无提交历史或拉取/创建失败时，温和回落到原工作区并给出原因。
 */

export interface PrepareWorktreeResult {
  workspace: string;
  worktreePath?: string;
  worktreeBranch?: string;
  /** 是否为只读分离头快照（任务结算后可自动清理）。 */
  detached?: boolean;
  /** 本次是否执行了远端 fetch 并成功定位目标提交。 */
  fetchedTargetSha?: string;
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

async function runGit(cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 1_024 * 1_024
  });
  return stdout.trim();
}

async function hasCommitLocally(repoRoot: string, sha: string): Promise<boolean> {
  try {
    await runGit(repoRoot, ["cat-file", "-e", `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

async function ensureTargetCommitFetched(repoRoot: string, target: AutomationGitTarget): Promise<{ ok: boolean; reason?: string }> {
  const targetSha = target.targetSha.trim();
  if (!VALID_COMMIT_SHA.test(targetSha)) {
    return { ok: false, reason: `目标 commit SHA 格式不合法：${targetSha}` };
  }
  if (await hasCommitLocally(repoRoot, targetSha)) {
    return { ok: true };
  }
  const remote = target.remote?.trim() || "origin";
  if (!VALID_REMOTE_NAME.test(remote)) {
    return { ok: false, reason: `Git remote 名称不合法：${remote}` };
  }
  const ref = target.ref?.trim();
  const attempts: string[][] = [];
  if (ref && VALID_GIT_REF.test(ref)) {
    attempts.push(["fetch", "--no-tags", remote, ref]);
  }
  attempts.push(["fetch", "--no-tags", remote, targetSha]);
  attempts.push(["fetch", "--no-tags", remote]);

  let lastErr = "";
  for (const args of attempts) {
    try {
      await runGit(repoRoot, args, GIT_FETCH_TIMEOUT_MS);
      if (await hasCommitLocally(repoRoot, targetSha)) {
        return { ok: true };
      }
    } catch (error) {
      lastErr = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    ok: false,
    reason: `未能从 ${remote} 拉取提交 ${targetSha.slice(0, 10)}${lastErr ? `（${lastErr.slice(0, 120)}）` : ""}`
  };
}

export async function preparePersonalWorktree(options: {
  agentDir: string;
  workspace: string;
  taskId: string;
  existingWorktreePath?: string;
  existingWorktreeBranch?: string;
  gitTarget?: AutomationGitTarget;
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

  const shortId = sanitizeSegment(options.taskId.replace(/^rework:/u, "").slice(0, 12));
  const repoSlug = sanitizeSegment(basename(repoRoot));
  const worktreesRoot = join(options.agentDir, "pidesktop-worktrees");
  mkdirSync(worktreesRoot, { recursive: true });
  const worktreePath = resolve(join(worktreesRoot, `${repoSlug}-${shortId}`));

  // 模式 A：携带远端 gitTarget（典型场景：Webhook 触发的 Code Review）→ 静默 fetch + 分离头只读快照
  if (options.gitTarget?.targetSha?.trim()) {
    const targetSha = options.gitTarget.targetSha.trim();
    const fetched = await ensureTargetCommitFetched(repoRoot, options.gitTarget);
    if (!fetched.ok) {
      return { workspace: sourceWorkspace, fallbackReason: `${fetched.reason}，回落原工作区执行` };
    }
    if (existsSync(worktreePath)) {
      return { workspace: worktreePath, worktreePath, detached: true, fetchedTargetSha: targetSha };
    }
    try {
      await runGit(repoRoot, ["worktree", "add", "--detach", worktreePath, targetSha]);
      return { workspace: worktreePath, worktreePath, detached: true, fetchedTargetSha: targetSha };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { workspace: sourceWorkspace, fallbackReason: `创建远端快照 Worktree 失败（${reason.slice(0, 120)}），回落原工作区执行` };
    }
  }

  // 模式 B：常规写隔离 Worktree（从本地 HEAD 建专属分支）
  try {
    await runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    return { workspace: sourceWorkspace, fallbackReason: "仓库尚无初始提交（HEAD 不存在），回落原工作区执行" };
  }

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

/** 清理临时分离头 Worktree（温和容错，绝不因清理失败影响任务结算）。 */
export async function cleanupPersonalWorktree(sourceWorkspace: string, worktreePath: string): Promise<boolean> {
  if (!worktreePath || !existsSync(worktreePath)) return true;
  try {
    const repoRoot = resolve(await runGit(resolve(sourceWorkspace), ["rev-parse", "--show-toplevel"]));
    await runGit(repoRoot, ["worktree", "remove", "--force", resolve(worktreePath)]);
    return true;
  } catch {
    return false;
  }
}
