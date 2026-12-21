import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diffWorkspaceDeliverables, mergeRunDeliverables, parseNumstat, parsePorcelainStatus, readWorkspaceFileGitDiff, snapshotWorkspaceGitState } from "./automation-deliverables.js";

describe("parsePorcelainStatus & parseNumstat", () => {
  it("parses added, modified, deleted, renamed entries cleanly", () => {
    const map = parsePorcelainStatus([
      "?? src/new.ts",
      " M src/existing.ts",
      " D src/old.ts",
      "R  src/a.ts -> src/b.ts"
    ].join("\n"));
    expect(map.get("src/new.ts")?.status).toBe("added");
    expect(map.get("src/existing.ts")?.status).toBe("modified");
    expect(map.get("src/old.ts")?.status).toBe("deleted");
    expect(map.get("src/b.ts")?.status).toBe("renamed");
  });

  it("decodes git octal-escaped UTF-8 paths in porcelain and numstat outputs", () => {
    // "docs/中文说明.md" in UTF-8 octal escapes
    const octal = String.raw`"docs/\344\270\255\346\226\207\350\257\264\346\230\216.md"`;
    const map = parsePorcelainStatus(`?? ${octal}\n`);
    expect(map.get("docs/中文说明.md")?.status).toBe("added");
    const stats = parseNumstat(`10\t2\t${octal}\n`);
    expect(stats.get("docs/中文说明.md")).toEqual({ added: 10, removed: 2 });
  });

  it("parses git numstat and ignores binary '-' rows", () => {
    const stats = parseNumstat([
      "12\t3\tsrc/existing.ts",
      "-\t-\tassets/logo.png",
      "40\t0\tsrc/new.ts"
    ].join("\n"));
    expect(stats.get("src/existing.ts")).toEqual({ added: 12, removed: 3 });
    expect(stats.get("assets/logo.png")).toBeUndefined();
    expect(stats.get("src/new.ts")).toEqual({ added: 40, removed: 0 });
  });
});

describe("snapshotWorkspaceGitState & diffWorkspaceDeliverables", () => {
  let repoDir: string;

  beforeEach(() => {
    repoDir = mkdtempSync(join(tmpdir(), "pi-deliverables-"));
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  it("returns undefined / empty cleanly for non-git directories", async () => {
    const snap = await snapshotWorkspaceGitState(repoDir);
    expect(snap).toBeUndefined();
    expect(await diffWorkspaceDeliverables(repoDir, snap)).toEqual([]);
  });

  it("attributes only files created or modified during the run (ignoring untouched pre-existing dirty files)", async () => {
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" });
    writeFileSync(join(repoDir, "tracked.txt"), "line1\nline2\n", "utf8");
    writeFileSync(join(repoDir, "pre-dirty.txt"), "initial\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });

    // Pre-existing dirty file BEFORE the run starts
    writeFileSync(join(repoDir, "pre-dirty.txt"), "already dirty before run\n", "utf8");

    const before = await snapshotWorkspaceGitState(repoDir);
    expect(before).toBeDefined();

    // Changes made DURING the run (including non-ASCII Chinese filename)
    writeFileSync(join(repoDir, "tracked.txt"), "line1\nline2-updated\nline3\n", "utf8");
    writeFileSync(join(repoDir, "created.md"), "# Report\n", "utf8");
    writeFileSync(join(repoDir, "中文报告.md"), "# 中文交付\n", "utf8");

    const deliverables = await diffWorkspaceDeliverables(repoDir, before);
    const paths = deliverables.map((item) => item.path);
    expect(paths).toContain("tracked.txt");
    expect(paths).toContain("created.md");
    expect(paths).toContain("中文报告.md");
    expect(paths).not.toContain("pre-dirty.txt");
    expect(deliverables.find((item) => item.path === "tracked.txt")).toMatchObject({ status: "modified", added: 2, removed: 1 });
    expect(deliverables.find((item) => item.path === "created.md")).toMatchObject({ status: "added" });
    expect(deliverables.find((item) => item.path === "中文报告.md")).toMatchObject({ status: "added" });

    // 验证单文件 Git Diff（已修改文件 & 未跟踪新文件）
    const modDiff = await readWorkspaceFileGitDiff(repoDir, "tracked.txt");
    expect(modDiff).toContain("+line2-updated");
    expect(modDiff).toContain("+line3");
    const newDiff = await readWorkspaceFileGitDiff(repoDir, "created.md");
    expect(newDiff).toContain("+++ b/created.md");
    expect(newDiff).toContain("+# Report");
  }, 15_000);

  it("ignores concurrent commits and unrelated edits in shared workspaces when allowedPaths is provided", async () => {
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" });
    writeFileSync(join(repoDir, "other-session.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(repoDir, "other-dirty.ts"), "export const b = 1;\n", "utf8");
    writeFileSync(join(repoDir, "own-task.ts"), "export const c = 1;\n", "utf8");
    writeFileSync(join(repoDir, "own-committed.ts"), "export const d = 1;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });

    const before = await snapshotWorkspaceGitState(repoDir);
    expect(before).toBeDefined();

    // 模拟另一个会话在定时任务运行期间提交了一批无关代码，并继续修改了工作区其他文件
    writeFileSync(join(repoDir, "other-session.ts"), "export const a = 2;\nexport const a2 = 3;\n", "utf8");
    writeFileSync(join(repoDir, "own-committed.ts"), "export const d = 2;\n", "utf8");
    execFileSync("git", ["add", "other-session.ts", "own-committed.ts"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "concurrent session commit"], { cwd: repoDir, stdio: "ignore" });
    writeFileSync(join(repoDir, "other-dirty.ts"), "export const b = 99;\n", "utf8");
    writeFileSync(join(repoDir, "own-task.ts"), "export const c = 2;\nexport const c2 = 3;\n", "utf8");

    // 场景 1：纯值守/巡检任务未触碰工作区内任何文件（含仅外部 URL 或工作区外状态文件）→ 返回空
    expect(await diffWorkspaceDeliverables(repoDir, before, { allowedPaths: [] })).toEqual([]);
    expect(await diffWorkspaceDeliverables(repoDir, before, {
      allowedPaths: ["https://github.com/org/repo/issues/1", join(tmpdir(), "outside-state.json")]
    })).toEqual([]);

    // 场景 2：共享工作区任务仅修改/提交了自己的文件 → 只归因这些文件并保留 Git 状态与 +/- 统计，排除并发会话文件
    const scoped = await diffWorkspaceDeliverables(repoDir, before, {
      allowedPaths: ["OWN-TASK.ts", "own-committed.ts", "https://example.com/report"]
    });
    expect(scoped.map((item) => item.path).sort()).toEqual(["own-committed.ts", "own-task.ts"]);
    expect(scoped.find((item) => item.path === "own-committed.ts")).toMatchObject({ status: "modified", added: 1, removed: 1 });
    expect(scoped.find((item) => item.path === "own-task.ts")).toMatchObject({ status: "modified", added: 2, removed: 1 });

    // 场景 3：独占 Worktree（不传 allowedPaths）仍全量捕获新提交与工作区变动
    const full = await diffWorkspaceDeliverables(repoDir, before);
    expect(full.map((item) => item.path).sort()).toEqual([
      "other-dirty.ts",
      "other-session.ts",
      "own-committed.ts",
      "own-task.ts"
    ]);
  }, 15_000);

  it("merges execution deliverables in non-git workspaces, prunes deleted temp files, and prioritizes featured deliverables", async () => {
    const nonGitDir = mkdtempSync(join(tmpdir(), "pi-nongit-deliverables-"));
    try {
      mkdirSync(join(nonGitDir, "outputs"), { recursive: true });
      writeFileSync(join(nonGitDir, "outputs", "report.md"), "# 调研结论\n- 要点 1\n", "utf8");
      writeFileSync(join(nonGitDir, "outputs", "chart.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      writeFileSync(join(nonGitDir, "notes.txt"), "draft\n", "utf8");

      const merged = await mergeRunDeliverables({
        workspace: nonGitDir,
        gitDeliverables: [],
        executionPaths: ["notes.txt", "outputs/chart.png", "outputs/deleted-temp.tmp"],
        declaredDeliverables: ["outputs/report.md", "http://localhost:5173/preview"]
      });

      expect(merged.urls).toEqual(["http://localhost:5173/preview"]);
      expect(merged.files.map((item) => item.path)).toEqual(["outputs/report.md", "notes.txt", "outputs/chart.png"]);
      expect(merged.files[0]).toMatchObject({ path: "outputs/report.md", featured: true, status: "added" });

      // 非 Git 目录文本文件支持构造新增 Unified Diff，二进制 PNG 返回 undefined
      const textDiff = await readWorkspaceFileGitDiff(nonGitDir, "outputs/report.md");
      expect(textDiff).toContain("+++ b/outputs/report.md");
      expect(textDiff).toContain("+# 调研结论");
      const binDiff = await readWorkspaceFileGitDiff(nonGitDir, "outputs/chart.png");
      expect(binDiff).toBeUndefined();

      // 含大写字母的路径（如 README.md / Q4_Report.PDF）不得被存在性复核误删
      writeFileSync(join(nonGitDir, "README.md"), "# Readme\n", "utf8");
      writeFileSync(join(nonGitDir, "outputs", "Q4_Report.PDF"), "pdf", "utf8");
      const upperMerged = await mergeRunDeliverables({
        workspace: nonGitDir,
        gitDeliverables: [{ path: "README.md", status: "modified" }],
        executionPaths: ["outputs/Q4_Report.PDF"]
      });
      expect(upperMerged.files.map((item) => item.path)).toEqual(["README.md", "outputs/Q4_Report.PDF"]);
    } finally {
      rmSync(nonGitDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }, 15_000);
});
