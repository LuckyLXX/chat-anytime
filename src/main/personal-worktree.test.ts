import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { cleanupPersonalWorktree, preparePersonalWorktree } from "./personal-worktree.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore Windows handle race */
    }
  }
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

  it("fetches remote commit into detached read-only worktree without touching dirty main workspace, and cleans up", { timeout: 20_000 }, async () => {
    const agentDir = makeDir("pidesktop-wt-agent-");
    const bareDir = makeDir("pidesktop-wt-bare-");
    const devADir = makeDir("pidesktop-wt-deva-");
    const devBDir = makeDir("pidesktop-wt-devb-");

    execFileSync("git", ["init", "--bare"], { cwd: bareDir, stdio: "ignore" });

    // devA 初始化并推送 v1
    execFileSync("git", ["init"], { cwd: devADir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "a@example.com"], { cwd: devADir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "DevA"], { cwd: devADir, stdio: "ignore" });
    writeFileSync(join(devADir, "app.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["add", "app.ts"], { cwd: devADir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "v1"], { cwd: devADir, stdio: "ignore" });
    execFileSync("git", ["remote", "add", "origin", bareDir], { cwd: devADir, stdio: "ignore" });
    const defaultBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: devADir, encoding: "utf8" }).trim();
    execFileSync("git", ["push", "-u", "origin", defaultBranch], { cwd: devADir, stdio: "ignore" });

    // devB（模拟本机工作区）克隆 v1，并在本地留有未提交脏修改
    execFileSync("git", ["clone", bareDir, devBDir], { stdio: "ignore" });
    writeFileSync(join(devBDir, "app.ts"), "export const v = 999; // local dirty\n", "utf8");

    // devA 推送新提交 v2（devB 本地尚未 fetch）
    writeFileSync(join(devADir, "app.ts"), "export const v = 2;\n", "utf8");
    execFileSync("git", ["add", "app.ts"], { cwd: devADir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "v2"], { cwd: devADir, stdio: "ignore" });
    execFileSync("git", ["push", "origin", defaultBranch], { cwd: devADir, stdio: "ignore" });
    const v2Sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: devADir, encoding: "utf8" }).trim();

    // 在 devB 上准备远端快照 worktree
    const prepared = await preparePersonalWorktree({
      agentDir,
      workspace: devBDir,
      taskId: "webhook-review-1",
      gitTarget: { remote: "origin", ref: `refs/heads/${defaultBranch}`, targetSha: v2Sha, cleanupOnFinish: true }
    });

    expect(prepared.worktreePath).toBeDefined();
    expect(prepared.detached).toBe(true);
    expect(prepared.fetchedTargetSha).toBe(v2Sha);
    // 独立快照里看到的是远端最新的 v2
    expect(readFileSync(join(prepared.worktreePath!, "app.ts"), "utf8")).toContain("v = 2");
    // 主工作区的未提交脏修改丝毫未动
    expect(readFileSync(join(devBDir, "app.ts"), "utf8")).toContain("local dirty");

    // 结算清理
    expect(await cleanupPersonalWorktree(devBDir, prepared.worktreePath!)).toBe(true);
    expect(existsSync(prepared.worktreePath!)).toBe(false);
  });
});
