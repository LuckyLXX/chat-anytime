import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { preparePersonalWorktree } from "./personal-worktree.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("personal-worktree", () => {
  it("falls back cleanly when workspace is not a git repository", async () => {
    const agentDir = makeDir("pidesktop-wt-agent-");
    const plainDir = makeDir("pidesktop-wt-plain-");
    const result = await preparePersonalWorktree({ agentDir, workspace: plainDir, taskId: "task-plain-1" });
    expect(result.worktreePath).toBeUndefined();
    expect(result.fallbackReason).toContain("不是 Git 仓库");
  });

  it("creates and reuses an isolated git worktree on a dedicated branch", async () => {
    const agentDir = makeDir("pidesktop-wt-agent-");
    const repoDir = makeDir("pidesktop-wt-repo-");
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" });
    writeFileSync(join(repoDir, "README.md"), "# hello\n", "utf8");
    execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });

    const first = await preparePersonalWorktree({ agentDir, workspace: repoDir, taskId: "task-abc123456" });
    expect(first.worktreePath).toBeDefined();
    expect(first.worktreeBranch).toMatch(/^pidesktop\//u);
    expect(existsSync(first.worktreePath!)).toBe(true);
    expect(existsSync(join(first.worktreePath!, "README.md"))).toBe(true);

    // 复用同一 worktree 路径（如追问续跑/重试）。
    const reused = await preparePersonalWorktree({
      agentDir,
      workspace: repoDir,
      taskId: "task-abc123456",
      existingWorktreePath: first.worktreePath,
      existingWorktreeBranch: first.worktreeBranch
    });
    expect(reused.worktreePath).toBe(first.worktreePath);
    expect(reused.worktreeBranch).toBe(first.worktreeBranch);

    // 清理 git worktree，避免 Windows 临时目录锁柄残留。
    try {
      execFileSync("git", ["worktree", "remove", "--force", first.worktreePath!], { cwd: repoDir, stdio: "ignore" });
    } catch {
      /* ignore */
    }
  });
});
