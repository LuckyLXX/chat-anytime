import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanWorkspaceRecentArtifacts, WorkspaceArtifactTracker } from "./workspace-artifact-tracker.js";
import { collectProducedArtifacts } from "./workspace-preview.js";

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pidesktop-tracker-"));
  tempDirs.push(dir);
  return dir;
}

async function waitForMatches(
  fn: () => Promise<string[]>,
  expected: readonly string[],
  timeoutMs = 1_500
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  let last: string[] = [];
  while (Date.now() < deadline) {
    last = await fn();
    if (expected.every((item) => last.includes(item))) return last;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  return last;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

describe("WorkspaceArtifactTracker", () => {
  it("captures silently created images, PDFs, Office docs, and diagrams while ignoring code/temp/build dirs", async () => {
    const workspace = await makeWorkspace();
    const tracker = new WorkspaceArtifactTracker({ defaultSettleMs: 0 });
    tracker.start(workspace);
    const startedAt = Date.now();

    try {
      await mkdir(join(workspace, "outputs", "icons"), { recursive: true });
      await mkdir(join(workspace, "node_modules", "pkg"), { recursive: true });
      await mkdir(join(workspace, "dist"), { recursive: true });
      await mkdir(join(workspace, ".pidesktop", "screenshots"), { recursive: true });

      // 真实交付资产（无 stdout 路径、无 -o 参数）
      await writeFile(join(workspace, "outputs", "chart.png"), "png", "utf8");
      await writeFile(join(workspace, "outputs", "报告.pdf"), "pdf", "utf8");
      await writeFile(join(workspace, "outputs", "icons", "01.svg"), "<svg/>", "utf8");
      await writeFile(join(workspace, "outputs", "arch.drawio.xml"), "<mxfile/>", "utf8");
      // 模拟 md_to_pdf.py：先写临时文件再 rename 到中文 PDF
      await writeFile(join(workspace, "outputs", "tmp_render.pdf"), "pdf", "utf8");
      await rename(join(workspace, "outputs", "tmp_render.pdf"), join(workspace, "outputs", "演讲稿.pdf"));

      // 噪声文件：代码、临时、Office 锁文件、构建目录、内部截图目录
      await writeFile(join(workspace, "outputs", "script.py"), "print(1)", "utf8");
      await writeFile(join(workspace, "outputs", "scratch.tmp"), "tmp", "utf8");
      await writeFile(join(workspace, "outputs", "~$report.docx"), "lock", "utf8");
      await writeFile(join(workspace, "node_modules", "pkg", "logo.png"), "png", "utf8");
      await writeFile(join(workspace, "dist", "bundle.png"), "png", "utf8");
      await writeFile(join(workspace, ".pidesktop", "screenshots", "browser-1.png"), "png", "utf8");

      const expected = ["outputs/chart.png", "outputs/报告.pdf", "outputs/icons/01.svg", "outputs/arch.drawio.xml", "outputs/演讲稿.pdf"];
      const observed = await waitForMatches(
        async () => (await tracker.collectSince(startedAt, { workspace, settleMs: 0 })).map((item) => item.relativePath),
        expected
      );
      for (const path of expected) expect(observed).toContain(path);
      expect(observed).not.toContain("outputs/script.py");
      expect(observed).not.toContain("outputs/scratch.tmp");
      expect(observed).not.toContain("outputs/~$report.docx");
      expect(observed).not.toContain("node_modules/pkg/logo.png");
      expect(observed).not.toContain("dist/bundle.png");
      expect(observed).not.toContain(".pidesktop/screenshots/browser-1.png");

      // 交给 collectProducedArtifacts 校验后，已被 rename 消失的 tmp_render.pdf 不会混入结果。
      const watchedCandidates = await tracker.collectSince(startedAt, { workspace, settleMs: 0 });
      const collected = await collectProducedArtifacts(workspace, "bash", { command: "python make_assets.py" }, "Done!", startedAt, { watchedCandidates });
      const collectedPaths = collected.map((item) => item.relativePath);
      for (const path of expected) expect(collectedPaths).toContain(path);
      expect(collectedPaths).not.toContain("outputs/tmp_render.pdf");
    } finally {
      tracker.stop();
    }
  });

  it("excludes files written by explicit write/edit tool calls from passive watcher attribution", async () => {
    const workspace = await makeWorkspace();
    const tracker = new WorkspaceArtifactTracker({ defaultSettleMs: 0 });
    tracker.start(workspace);
    const startedAt = Date.now();

    try {
      await mkdir(join(workspace, "docs"), { recursive: true });
      tracker.recordExplicitWrite("docs/notes.md", startedAt);
      await writeFile(join(workspace, "docs", "notes.md"), "# manual", "utf8");
      await writeFile(join(workspace, "docs", "chart.png"), "png", "utf8");

      const observed = await waitForMatches(
        async () => (await tracker.collectSince(startedAt, { workspace, settleMs: 0 })).map((item) => item.relativePath),
        ["docs/chart.png"]
      );
      expect(observed).toContain("docs/chart.png");
      expect(observed).not.toContain("docs/notes.md");
    } finally {
      tracker.stop();
    }
  });

  it("falls back to bounded shallow scan when watcher is not running", async () => {
    const workspace = await makeWorkspace();
    await mkdir(join(workspace, "reports"), { recursive: true });
    await mkdir(join(workspace, "dist"), { recursive: true });
    await writeFile(join(workspace, "reports", "fresh.pdf"), "pdf", "utf8");
    await writeFile(join(workspace, "reports", "stale.pdf"), "pdf", "utf8");
    await writeFile(join(workspace, "dist", "ignored.png"), "png", "utf8");
    const old = new Date(Date.now() - 60_000);
    await utimes(join(workspace, "reports", "stale.pdf"), old, old);

    const startedAt = Date.now() - 10_000;
    const found = await scanWorkspaceRecentArtifacts(workspace, startedAt);
    expect(found.map((item) => item.relativePath)).toEqual(["reports/fresh.pdf"]);
  });
});
