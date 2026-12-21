import { access, mkdir, mkdtemp, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { artifactCandidatesFromBashCommand, artifactCandidatesFromOutput, changedWorkspaceFile, changedWorkspaceFiles, collectProducedArtifacts, createWorkspaceDirectory, createWorkspaceFile, deleteWorkspaceEntry, existingWorkspaceFiles, filterExistingWorkspacePaths, isArtifactProducingTool, isNonArtifactShellCommand, listWorkspaceDirectory, parseByteRange, previewFileMimeType, previewFileResponse, pruneExecutionMissingFiles, readWorkspaceFilePreview, renameWorkspaceEntry, resolveWorkspaceEntry, searchWorkspaceFiles, statWorkspaceFile, workspaceDirectoryExists, writeWorkspaceFile } from "./workspace-preview.js";
import { IMAGE_PREVIEW_LIMIT_BYTES } from "../shared/protocol.js";

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

describe("workspace file search (@ 提及)", () => {
  it("indexes files and directories while skipping ignored entries", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-search-"));
    await mkdir(join(workspace, "src", "lib"), { recursive: true });
    await mkdir(join(workspace, "node_modules", "some-pkg"), { recursive: true });
    await writeFile(join(workspace, "src", "app.ts"), "", "utf8");
    await writeFile(join(workspace, "src", "lib", "util.ts"), "", "utf8");
    await writeFile(join(workspace, "node_modules", "some-pkg", "index.js"), "", "utf8");

    const empty = await searchWorkspaceFiles(workspace, "");
    const paths = empty.entries.map((entry) => entry.relativePath);
    expect(paths).toContain("src");
    expect(paths).toContain("src/app.ts");
    expect(paths.some((path) => path.startsWith("node_modules"))).toBe(false);
  });

  it("ranks basename matches before path matches with shorter paths first", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-rank-"));
    await mkdir(join(workspace, "src", "components"), { recursive: true });
    await mkdir(join(workspace, "docs"), { recursive: true });
    await writeFile(join(workspace, "src", "app.ts"), "", "utf8");
    await writeFile(join(workspace, "src", "components", "app.tsx"), "", "utf8");
    await writeFile(join(workspace, "docs", "app-notes.md"), "", "utf8");
    await writeFile(join(workspace, "app.ts.bak"), "", "utf8");

    // basename 前缀命中同分时路径短者优先（同长则字典序）；docs/src 目录本身不匹配 “app” 不入榜。
    const result = await searchWorkspaceFiles(workspace, "app");
    expect(result.entries.map((entry) => entry.relativePath)).toEqual([
      "app.ts.bak",
      "src/app.ts",
      "docs/app-notes.md",
      "src/components/app.tsx"
    ]);
    // 目录命中返回目录条目，可直接拼 @src/ 继续钻取子级
    const directory = await searchWorkspaceFiles(workspace, "sr");
    expect(directory.entries[0]).toMatchObject({ relativePath: "src", kind: "directory" });
    const scoped = await searchWorkspaceFiles(workspace, "src/");
    expect(scoped.entries.map((entry) => entry.relativePath)).toEqual(["src/app.ts", "src/components", "src/components/app.tsx"]);
  });

  it("refreshes cached results after workspace mutations", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-cache-"));
    await writeFile(join(workspace, "README.md"), "", "utf8");
    await expect(searchWorkspaceFiles(workspace, "todo")).resolves.toEqual({ entries: [] });

    await writeWorkspaceFile(workspace, "todo.txt", "x");
    await expect(searchWorkspaceFiles(workspace, "todo")).resolves.toEqual({ entries: [{ name: "todo.txt", relativePath: "todo.txt", kind: "file" }] });

    await deleteWorkspaceEntry(workspace, "todo.txt");
    await expect(searchWorkspaceFiles(workspace, "todo")).resolves.toEqual({ entries: [] });
  });

  it("normalizes query separators and caps the result size", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-limit-"));
    for (let index = 0; index < 6; index += 1) await writeFile(join(workspace, `item-${index}.txt`), "", "utf8");
    const windowsPath = await searchWorkspaceFiles(workspace, "\\item-");
    expect(windowsPath.entries).toHaveLength(6);
    const limited = await searchWorkspaceFiles(workspace, "item-", 2);
    expect(limited.entries).toHaveLength(2);
  });

  it("rejects blank workspaces", async () => {
    await expect(searchWorkspaceFiles("", "x")).rejects.toThrow("工作区");
  });
});

describe("workspace file preview", () => {
  it("serves PDF and raster images over the preview protocol", () => {
    expect(previewFileMimeType("D:/work/plan.pdf")).toBe("application/pdf");
    expect(previewFileMimeType("D:/work/fox.PNG")).toBe("image/png");
    expect(previewFileMimeType("D:/work/fox.jpeg")).toBe("image/jpeg");
    expect(previewFileMimeType("D:/work/fox.webp")).toBe("image/webp");
    expect(previewFileMimeType("D:/work/fox.gif")).toBe("image/gif");
    expect(previewFileMimeType("D:/work/fox.avif")).toBe("image/avif");
    expect(previewFileMimeType("D:/work/fox.bmp")).toBe("image/bmp");
    // SVG 可携带脚本，不进协议（文本预览/artifact 分支照旧）。
    expect(previewFileMimeType("D:/work/icon.svg")).toBeUndefined();
    expect(previewFileMimeType("D:/work/notes.md")).toBeUndefined();
    expect(previewFileMimeType("D:/work/noext")).toBeUndefined();
  });
  it("serves Chromium-decodable audio/video for <video> / <audio> playback", () => {
    expect(previewFileMimeType("D:/work/clip.mp4")).toBe("video/mp4");
    expect(previewFileMimeType("D:/work/clip.M4V")).toBe("video/mp4");
    expect(previewFileMimeType("D:/work/clip.webm")).toBe("video/webm");
    expect(previewFileMimeType("D:/work/clip.ogv")).toBe("video/ogg");
    expect(previewFileMimeType("D:/work/voice.mp3")).toBe("audio/mpeg");
    expect(previewFileMimeType("D:/work/voice.m4a")).toBe("audio/mp4");
    expect(previewFileMimeType("D:/work/voice.wav")).toBe("audio/wav");
    expect(previewFileMimeType("D:/work/voice.flac")).toBe("audio/flac");
    // Chromium 解不了的容器继续 415：明确失败好过静默黑屏/永远转圈。
    expect(previewFileMimeType("D:/work/clip.mkv")).toBeUndefined();
    expect(previewFileMimeType("D:/work/clip.mov")).toBeUndefined();
  });
  it("parses single byte ranges and flags unsatisfiable ones", () => {
    expect(parseByteRange(undefined, 100)).toBe("ignore");
    expect(parseByteRange("", 100)).toBe("ignore");
    expect(parseByteRange("items=0-1", 100)).toBe("ignore");
    // 多段按 RFC 7233 允许的「忽略 Range 回整份」处理。
    expect(parseByteRange("bytes=0-1,5-9", 100)).toBe("ignore");
    expect(parseByteRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=10-19", 100)).toEqual({ start: 10, end: 19 });
    expect(parseByteRange("bytes=90-200", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-20", 100)).toEqual({ start: 80, end: 99 });
    expect(parseByteRange("bytes=-200", 100)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=100-", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=19-10", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-0", 100)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-", 0)).toBe("unsatisfiable");
  });
  it("answers 206 partial content so <video> can seek", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pidesktop-range-"));
    const file = join(dir, "clip.mp4");
    await writeFile(file, "0123456789", "utf8");

    const full = previewFileResponse({ filePath: file, size: 10, mimeType: "video/mp4" });
    expect(full.status).toBe(200);
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("content-length")).toBe("10");
    await expect(full.text()).resolves.toBe("0123456789");

    const partial = previewFileResponse({ filePath: file, size: 10, mimeType: "video/mp4", rangeHeader: "bytes=2-5" });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(partial.headers.get("content-length")).toBe("4");
    await expect(partial.text()).resolves.toBe("2345");

    const tail = previewFileResponse({ filePath: file, size: 10, mimeType: "video/mp4", rangeHeader: "bytes=7-" });
    expect(tail.status).toBe(206);
    await expect(tail.text()).resolves.toBe("789");

    const head = previewFileResponse({ filePath: file, size: 10, mimeType: "video/mp4", method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("10");
    await expect(head.text()).resolves.toBe("");

    const unsatisfiable = previewFileResponse({ filePath: file, size: 10, mimeType: "video/mp4", rangeHeader: "bytes=10-" });
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get("content-range")).toBe("bytes */10");
  });
  it("classifies Markdown and common code without exposing absolute paths", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-preview-"));
    await mkdir(join(workspace, "src"));
    await writeFile(join(workspace, "README.md"), "# Preview\n", "utf8");
    await writeFile(join(workspace, "src", "app.ts"), "export const ready = true;\n", "utf8");

    await expect(readWorkspaceFilePreview(workspace, "README.md")).resolves.toMatchObject({ kind: "markdown", relativePath: "README.md", content: "# Preview\n", workspace });
    await expect(readWorkspaceFilePreview(workspace, "src/app.ts")).resolves.toMatchObject({ kind: "code", language: "typescript", relativePath: "src/app.ts", workspace });

    await writeFile(join(workspace, ".env.local"), "API_URL=https://example.com\n", "utf8");
    await writeFile(join(workspace, "Dockerfile.dev"), "FROM node:22-alpine\n", "utf8");
    await writeFile(join(workspace, "nginx.conf"), "server { listen 80; }\n", "utf8");
    await writeFile(join(workspace, "changes.patch"), "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n", "utf8");
    await writeFile(join(workspace, "mod.mts"), "export const ok = true;\n", "utf8");
    await writeFile(join(workspace, "req.http"), "GET https://example.com HTTP/1.1\n", "utf8");

    await expect(readWorkspaceFilePreview(workspace, ".env.local")).resolves.toMatchObject({ kind: "code", language: "properties" });
    await expect(readWorkspaceFilePreview(workspace, "Dockerfile.dev")).resolves.toMatchObject({ kind: "code", language: "dockerfile" });
    await expect(readWorkspaceFilePreview(workspace, "nginx.conf")).resolves.toMatchObject({ kind: "code", language: "nginx" });
    await expect(readWorkspaceFilePreview(workspace, "changes.patch")).resolves.toMatchObject({ kind: "code", language: "diff" });
    await expect(readWorkspaceFilePreview(workspace, "mod.mts")).resolves.toMatchObject({ kind: "code", language: "typescript" });
    await expect(readWorkspaceFilePreview(workspace, "req.http")).resolves.toMatchObject({ kind: "code", language: "http" });
  });

  it("previews raster images as inline base64 data and marks oversized ones as binary", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-image-"));
    await writeFile(join(workspace, "tiny.png"), TINY_PNG);
    await writeFile(join(workspace, "icon.ico"), Buffer.from([0, 0, 1, 0]));
    const oversized = Buffer.alloc(IMAGE_PREVIEW_LIMIT_BYTES + 1, 0);
    await writeFile(join(workspace, "huge.png"), oversized);

    const tiny = await readWorkspaceFilePreview(workspace, "tiny.png");
    expect(tiny).toMatchObject({ kind: "image", mimeType: "image/png", relativePath: "tiny.png", size: TINY_PNG.length });
    expect(tiny.data).toBe(TINY_PNG.toString("base64"));

    await expect(readWorkspaceFilePreview(workspace, "icon.ico")).resolves.toMatchObject({ kind: "image", mimeType: "image/x-icon" });

    const huge = await readWorkspaceFilePreview(workspace, "huge.png");
    expect(huge).toMatchObject({ kind: "binary", mimeType: "image/png", size: oversized.length });
    expect(huge.data).toBeUndefined();
  });

  it("classifies PDF as a streamed preview kind without reading content", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-pdf-"));
    const pdfBytes = Buffer.from("%PDF-1.7\n%%EOF\n");
    await writeFile(join(workspace, "manual.pdf"), pdfBytes);

    const preview = await readWorkspaceFilePreview(workspace, "manual.pdf");
    expect(preview).toMatchObject({ kind: "pdf", relativePath: "manual.pdf", name: "manual.pdf", size: pdfBytes.length, workspace });
    expect(preview.content).toBeUndefined();
    expect(preview.data).toBeUndefined();
  });

  it("classifies Office documents and CSV/TSV with officeFormat and exposes streamable MIME types", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-office-"));
    const docxBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]);
    await writeFile(join(workspace, "report.docx"), docxBytes);
    await writeFile(join(workspace, "sheet.xlsx"), docxBytes);
    await writeFile(join(workspace, "slides.pptx"), docxBytes);
    await writeFile(join(workspace, "data.csv"), "a,b\n1,2\n", "utf8");

    const docx = await readWorkspaceFilePreview(workspace, "report.docx");
    expect(docx).toMatchObject({ kind: "office", officeFormat: "docx", relativePath: "report.docx" });
    expect(docx.content).toBeUndefined();
    expect(await readWorkspaceFilePreview(workspace, "sheet.xlsx")).toMatchObject({ kind: "office", officeFormat: "xlsx" });
    expect(await readWorkspaceFilePreview(workspace, "slides.pptx")).toMatchObject({ kind: "office", officeFormat: "pptx" });
    expect(await readWorkspaceFilePreview(workspace, "data.csv")).toMatchObject({ kind: "office", officeFormat: "csv", content: "a,b\n1,2\n" });

    expect(previewFileMimeType("report.docx")).toContain("wordprocessingml");
    expect(previewFileMimeType("sheet.xlsx")).toContain("spreadsheetml");
    expect(previewFileMimeType("slides.pptx")).toContain("presentationml");
    expect(previewFileMimeType("data.csv")).toContain("text/csv");
  });

  it("rejects traversal, absolute paths, directories and symlinks outside the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-preview-boundary-"));
    const workspace = join(root, "workspace");
    const outside = join(root, "outside.md");
    await mkdir(workspace);
    await writeFile(outside, "private", "utf8");
    await symlink(outside, join(workspace, "linked.md"), "file");

    await expect(readWorkspaceFilePreview(workspace, "../outside.md")).rejects.toThrow("当前工作区");
    await expect(readWorkspaceFilePreview(workspace, outside)).rejects.toThrow("当前工作区");
    await expect(readWorkspaceFilePreview(workspace, ".")).rejects.toThrow();
    await expect(readWorkspaceFilePreview(workspace, "linked.md")).rejects.toThrow("当前工作区");
  });

  it("normalizes changed write/edit tool paths and ignores other or outside-workspace tools", () => {
    expect(changedWorkspaceFile("C:/work/demo", "edit", { path: "src/app.ts" })).toEqual({ relativePath: "src/app.ts" });
    expect(changedWorkspaceFile("C:/work/demo", "write", { file_path: "C:/work/demo/README.md" })).toEqual({ relativePath: "README.md" });
    expect(changedWorkspaceFile("C:/work/demo", "read", { path: "src/app.ts" })).toBeUndefined();
    expect(changedWorkspaceFile("C:/work/demo", "write", { path: "../outside.txt" })).toBeUndefined();
  });

  it("exposes the changed file as an array and only treats read-only tools as artifact producers", () => {
    expect(changedWorkspaceFiles("C:/work/demo", "edit", { path: "src/app.ts" })).toEqual([{ relativePath: "src/app.ts" }]);
    expect(changedWorkspaceFiles("C:/work/demo", "read", { path: "src/app.ts" })).toBeUndefined();
    expect(isArtifactProducingTool("bash")).toBe(true);
    expect(isArtifactProducingTool("mcp_fal_generate")).toBe(true);
    expect(isArtifactProducingTool("write")).toBe(false);
    expect(isArtifactProducingTool("read")).toBe(false);
    expect(isArtifactProducingTool("grep")).toBe(false);
    expect(isArtifactProducingTool("ls")).toBe(false);
    expect(isArtifactProducingTool("memory_read")).toBe(false);
    expect(isArtifactProducingTool("memory_write")).toBe(false);
    expect(isArtifactProducingTool("todo_write")).toBe(false);
    expect(isArtifactProducingTool("browser_snapshot")).toBe(false);
    expect(isArtifactProducingTool("browser_eval")).toBe(false);
    expect(isArtifactProducingTool("ask_question")).toBe(false);
    expect(isArtifactProducingTool("recognize_images")).toBe(false);
  });

  it("extracts artifact paths from tool output text regardless of save wording", () => {
    const workspace = "C:/work/demo";
    const output = [
      "[OK] C:/work/demo/outputs/报告.pdf — 3 page(s)",
      "outputs/fox.png",
      "Saved: ./assets/海报.webp",
      "json: { path: \"docs/报告.md\" }",
      "ignored: node_modules/pkg/icon.png",
      "outside: ../other/gone.jpg",
      "non-artifact: bundle.exe"
    ].join("\n");
    expect(artifactCandidatesFromOutput(workspace, output)).toEqual([
      "outputs/报告.pdf",
      "outputs/fox.png",
      "assets/海报.webp",
      "docs/报告.md"
    ]);
    expect(artifactCandidatesFromOutput(workspace, "")).toEqual([]);
    expect(artifactCandidatesFromOutput(undefined, "fox.png")).toEqual([]);
  });

  it("extracts explicit output paths from bash commands", () => {
    const workspace = "C:/work/demo";
    expect(artifactCandidatesFromBashCommand(workspace, "python ~/.agents/skills/rolldek-image/rolldek_image.py generate 雪狐 -o outputs/fox.png")).toEqual(["outputs/fox.png"]);
    expect(artifactCandidatesFromBashCommand(workspace, "node gen.mjs --output gen/cover.webp && npm test")).toEqual(["gen/cover.webp"]);
    expect(artifactCandidatesFromBashCommand(workspace, "curl -s https://x.com/a.png -o assets/logo.png")).toEqual(["assets/logo.png"]);
    expect(artifactCandidatesFromBashCommand(workspace, "cat src/main.ts > docs/out.md && git add docs/out.md")).toEqual(["docs/out.md"]);
    expect(artifactCandidatesFromBashCommand(workspace, "convert a.png b.png && mv b.png outputs/final.png")).toEqual(["b.png", "outputs/final.png"]);
    expect(artifactCandidatesFromBashCommand(workspace, "ls *.txt")).toEqual([]);
    expect(artifactCandidatesFromBashCommand(undefined, "touch a.txt")).toEqual([]);
  });

  it("extracts explicit output paths from powershell commands", () => {
    const workspace = "C:/work/demo";
    // > / >> 重定向与 Out-File/Set-Content 等 cmdlet 的显式目标。
    expect(artifactCandidatesFromBashCommand(workspace, "Get-ChildItem > docs/listing.txt")).toEqual(["docs/listing.txt"]);
    expect(artifactCandidatesFromBashCommand(workspace, "Get-Date >> logs/today.txt")).toEqual(["logs/today.txt"]);
    expect(artifactCandidatesFromBashCommand(workspace, "Get-Process | Out-File -FilePath reports/procs.txt")).toEqual(["reports/procs.txt"]);
    expect(artifactCandidatesFromBashCommand(workspace, "Set-Content notes/status.txt ok")).toEqual(["notes/status.txt"]);
    expect(artifactCandidatesFromBashCommand(workspace, "Get-Location")).toEqual([]);
  });

  it("keeps only artifact candidates that actually exist as files inside the workspace", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-artifact-"));
    await mkdir(join(workspace, "outputs"));
    await writeFile(join(workspace, "outputs", "fox.png"), "png", "utf8");
    await writeFile(join(workspace, "image.png"), "png", "utf8");

    await expect(existingWorkspaceFiles(workspace, ["outputs/fox.png", "image.png", "missing.png"])).resolves.toEqual([
      { relativePath: "outputs/fox.png" },
      { relativePath: "image.png" }
    ]);
    await expect(existingWorkspaceFiles(workspace, ["missing.png"])).resolves.toEqual([]);
    await expect(existingWorkspaceFiles(undefined, ["image.png"])).resolves.toEqual([]);
  });

  it("drops mentioned-but-not-written files through the mtime gate, keeps command-explicit paths", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-artifact-mtime-"));
    await mkdir(join(workspace, "outputs"));
    await writeFile(join(workspace, "outputs", "fresh.png"), "png", "utf8");
    await writeFile(join(workspace, "outputs", "stale.png"), "png", "utf8");
    const old = new Date(Date.now() - 60_000);
    await utimes(join(workspace, "outputs", "stale.png"), old, old);
    const startedAt = Date.now() - 30_000;

    await expect(existingWorkspaceFiles(workspace, ["outputs/fresh.png", "outputs/stale.png"], { minModifiedAt: startedAt }))
      .resolves.toEqual([{ relativePath: "outputs/fresh.png" }]);
    // 命令显式写出的路径不走 mtime 门槛：cp -p/mv 保留旧 mtime 的目标也算产物。
    await expect(existingWorkspaceFiles(workspace, ["outputs/stale.png"])).resolves.toEqual([{ relativePath: "outputs/stale.png" }]);
  });

  it("collects produced artifacts per tool call: explicit command paths pass, output mentions need fresh mtime", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-artifact-collect-"));
    await mkdir(join(workspace, "outputs"));
    await writeFile(join(workspace, "outputs", "gen.png"), "png", "utf8");
    await writeFile(join(workspace, "outputs", "old.png"), "png", "utf8");
    const old = new Date(Date.now() - 60_000);
    await utimes(join(workspace, "outputs", "old.png"), old, old);
    const startedAt = Date.now() - 30_000;

    // rolldek-image 非 verbose 风格：输出只有裸路径，没有保存指示词。
    await expect(collectProducedArtifacts(workspace, "bash", { command: "python gen.py -o outputs/gen.png" }, "outputs/gen.png\noutputs/old.png\n", startedAt))
      .resolves.toEqual([{ relativePath: "outputs/gen.png" }]);
    // cat 旧文件的场景：输出提及但不曾写出，mtime 门槛剔除。
    await expect(collectProducedArtifacts(workspace, "bash", { command: "cat outputs/old.png" }, "outputs/old.png\n", startedAt))
      .resolves.toEqual([]);
    // 纯读类工具不参与产物识别。
    await expect(collectProducedArtifacts(workspace, "read", { path: "outputs/gen.png" }, "outputs/gen.png\n", startedAt))
      .resolves.toEqual([]);
    await expect(collectProducedArtifacts(undefined, "bash", { command: "python gen.py" }, "", startedAt))
      .resolves.toEqual([]);
  });

  it("extracts quoted, spaced, parenthesized, cd-relative, Copy-Item, and out-dir command targets", () => {
    const workspace = "C:/My Projects/demo";
    expect(artifactCandidatesFromBashCommand(
      workspace,
      'python md_to_pdf.py --input "docs/演讲稿.md" --output "outputs/季度 报告 (最终).pdf" --pages 2'
    )).toEqual(["outputs/季度 报告 (最终).pdf"]);
    expect(artifactCandidatesFromBashCommand(
      workspace,
      'python gen.py --output="outputs/海报.png"'
    )).toEqual(["outputs/海报.png"]);
    expect(artifactCandidatesFromBashCommand(
      workspace,
      'echo "hello world" > "notes/my note.md"'
    )).toEqual(["notes/my note.md"]);
    expect(artifactCandidatesFromBashCommand(
      workspace,
      'cp -f "raw/a.png" "outputs/"'
    )).toEqual(["outputs/a.png"]);
    expect(artifactCandidatesFromBashCommand(
      workspace,
      'Copy-Item -Path "raw/a.png" -Destination "outputs/hero.png"'
    )).toEqual(["outputs/hero.png"]);
    expect(artifactCandidatesFromBashCommand(
      workspace,
      'Get-Process | Out-File -Encoding utf8 -FilePath "reports/procs list.txt"'
    )).toEqual(["reports/procs list.txt"]);
    expect(artifactCandidatesFromBashCommand(
      workspace,
      'cd reports && python gen.py -o "q4 summary.pdf"'
    )).toEqual(["reports/q4 summary.pdf"]);
    // 显式写到 out/ 目录的目标文件放行（不同于 npm run build 的被动输出）
    expect(artifactCandidatesFromBashCommand(
      workspace,
      'python gen.py -o out/poster.png'
    )).toEqual(["out/poster.png"]);
  });

  it("parses ANSI colored, JSON-escaped, file:// URI, delimited, spaced, and long-tail tool outputs", () => {
    const workspace = "C:/My Work/demo";
    const lines = [
      ...Array.from({ length: 50 }, (_, i) => `reading old_${i}.png`),
      "\x1b[32moutputs/colored.pdf\x1b[0m",
      '{"path": "C:\\\\My Work\\\\demo\\\\outputs\\\\\\u62a5\\u544a.pdf"}',
      "file:///C:/My%20Work/demo/outputs/Q1%20Report.pdf",
      "saved:outputs/a.png,outputs/b.drawio.xml",
      "output=outputs/c.webm →outputs/d.7z",
      "Saved to: C:/My Work/demo/outputs/Q1 Chart (v2).png — 120KB",
      "out/renderer/index.html 1.24 kB"
    ];
    const candidates = artifactCandidatesFromOutput(workspace, lines.join("\n"));
    expect(candidates).toContain("outputs/colored.pdf");
    expect(candidates).toContain("outputs/报告.pdf");
    expect(candidates).toContain("outputs/Q1 Report.pdf");
    expect(candidates).toContain("outputs/a.png");
    expect(candidates).toContain("outputs/b.drawio.xml");
    expect(candidates).toContain("outputs/c.webm");
    expect(candidates).toContain("outputs/d.7z");
    expect(candidates).toContain("outputs/Q1 Chart (v2).png");
    // 构建日志打印的 out/renderer/index.html 仍被拦截，不误报为交付产物
    expect(candidates).not.toContain("out/renderer/index.html");
  });

  it("collects powershell, inline script, directory-batch, and watched artifacts while skipping git/pkg sync commands", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-artifact-v2-"));
    await mkdir(join(workspace, "outputs", "icons"), { recursive: true });
    await mkdir(join(workspace, "out", "pack"), { recursive: true });
    await writeFile(join(workspace, "outputs", "ps-report.pdf"), "pdf", "utf8");
    await writeFile(join(workspace, "outputs", "inline-chart.png"), "png", "utf8");
    for (let i = 1; i <= 16; i += 1) {
      await writeFile(join(workspace, "outputs", "icons", `icon_${i}.png`), "png", "utf8");
    }
    await writeFile(join(workspace, "out", "pack", "sheet.png"), "png", "utf8");
    const startedAt = Date.now() - 2_000;

    // 1) PowerShell 工具命令显式输出（含引号）
    await expect(collectProducedArtifacts(
      workspace,
      "powershell",
      { command: 'python md_to_pdf.py --output "outputs/ps-report.pdf"' },
      "OK",
      startedAt
    )).resolves.toEqual([{ relativePath: "outputs/ps-report.pdf" }]);

    // 2) 内联 python -c 静默写图（无 -o、无 stdout）
    await expect(collectProducedArtifacts(
      workspace,
      "bash",
      { command: "python -c \"plt.savefig('outputs/inline-chart.png')\"" },
      "",
      startedAt
    )).resolves.toEqual([{ relativePath: "outputs/inline-chart.png" }]);

    // 3) 位置参数/目录输出批量生成 16 个图标（不再被 12 条上限截断）
    const icons = await collectProducedArtifacts(
      workspace,
      "bash",
      { command: "python slice_icons.py raw.png outputs/icons --grid 4" },
      "Sliced 16 icons.",
      startedAt
    );
    expect(icons).toHaveLength(16);

    // 4) 显式 --outdir out/pack 放行该目录下的产物
    const outPack = await collectProducedArtifacts(
      workspace,
      "bash",
      { command: "python export.py --outdir out/pack" },
      "done",
      startedAt
    );
    expect(outPack).toEqual([{ relativePath: "out/pack/sheet.png" }]);

    // 5) 非产物同步命令（git pull / npm install）拒绝被动监听产物；普通脚本放行
    expect(isNonArtifactShellCommand("bash", { command: "git pull origin main" })).toBe(true);
    expect(isNonArtifactShellCommand("powershell", { command: "npm install" })).toBe(true);
    expect(isNonArtifactShellCommand("bash", { command: "git pull && python gen.py" })).toBe(false);

    await expect(collectProducedArtifacts(
      workspace,
      "bash",
      { command: "git pull origin main" },
      "Updating..",
      startedAt,
      { watchedCandidates: [{ relativePath: "outputs/inline-chart.png", eventType: "change" }] }
    )).resolves.toEqual([]);

    await expect(collectProducedArtifacts(
      workspace,
      "bash",
      { command: "python silent_build.py" },
      "",
      startedAt,
      { watchedCandidates: [{ relativePath: "outputs/inline-chart.png", eventType: "change" }] }
    )).resolves.toEqual([{ relativePath: "outputs/inline-chart.png" }]);
  });

  it("writes a new markdown file (creating parent dirs) and overwrites existing files inside the workspace", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-write-"));
    await writeFile(join(workspace, "doc.md"), "old", "utf8");
    const created = await writeWorkspaceFile(workspace, "notes/hello.md", "# Hello\n");
    expect(created).toMatchObject({ saved: true, relativePath: "notes/hello.md" });
    expect(created.size).toBe(Buffer.byteLength("# Hello\n", "utf8"));
    await expect(readWorkspaceFilePreview(workspace, "notes/hello.md")).resolves.toMatchObject({ kind: "markdown", content: "# Hello\n" });
    await writeWorkspaceFile(workspace, "doc.md", "new content");
    await expect(readWorkspaceFilePreview(workspace, "doc.md")).resolves.toMatchObject({ content: "new content" });
  });

  it("rejects writes that traverse, use absolute paths, or target symlinks outside the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-write-boundary-"));
    const workspace = join(root, "workspace");
    const outside = join(root, "outside.txt");
    await mkdir(workspace);
    await writeFile(outside, "private", "utf8");
    await symlink(outside, join(workspace, "linked.md"), "file");

    await expect(writeWorkspaceFile(workspace, "../outside.txt", "x")).rejects.toThrow("当前工作区");
    await expect(writeWorkspaceFile(workspace, outside, "x")).rejects.toThrow("当前工作区");
    await expect(writeWorkspaceFile(workspace, "linked.md", "x")).rejects.toThrow("当前工作区");
  });

  it("lists a workspace directory without leaking ignored folders, sorting dirs first", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-list-"));
    await mkdir(join(workspace, "src"));
    await mkdir(join(workspace, "node_modules"));
    await mkdir(join(workspace, ".git"));
    await writeFile(join(workspace, "README.md"), "", "utf8");
    await writeFile(join(workspace, "src", "app.ts"), "", "utf8");

    const root = await listWorkspaceDirectory(workspace);
    expect(root.relativePath).toBe("");
    const rootNames = root.entries.map((entry) => entry.name);
    expect(rootNames).toContain("src");
    expect(rootNames).toContain("README.md");
    expect(rootNames).not.toContain("node_modules");
    expect(rootNames).not.toContain(".git");
    expect(root.entries.at(0)?.kind).toBe("directory");

    const src = await listWorkspaceDirectory(workspace, "src");
    expect(src.relativePath).toBe("src");
    expect(src.entries).toEqual([{ name: "app.ts", relativePath: "src/app.ts", kind: "file" }]);
  });

  it("rejects directory listings that traverse or sit outside the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-list-boundary-"));
    const workspace = join(root, "workspace");
    await mkdir(workspace);

    await expect(listWorkspaceDirectory(workspace, "../outside")).rejects.toThrow("当前工作区");
    await expect(listWorkspaceDirectory(workspace, join(root, "outside"))).rejects.toThrow("当前工作区");
  });

  it("creates files and directories (with parent dirs) and refuses name collisions", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-create-"));
    await expect(createWorkspaceFile(workspace, "notes.md")).resolves.toEqual({ relativePath: "notes.md" });
    await expect(createWorkspaceFile(workspace, "src/app.ts")).resolves.toEqual({ relativePath: "src/app.ts" });
    await expect(createWorkspaceDirectory(workspace, "assets")).resolves.toEqual({ relativePath: "assets" });
    await expect(createWorkspaceDirectory(workspace, "docs/guides")).resolves.toEqual({ relativePath: "docs/guides" });

    await expect(createWorkspaceFile(workspace, "notes.md")).rejects.toThrow("已存在");
    await expect(createWorkspaceDirectory(workspace, "assets")).rejects.toThrow("已存在");

    const listing = await listWorkspaceDirectory(workspace);
    expect(listing.entries.map((entry) => entry.name)).toEqual(expect.arrayContaining(["notes.md", "src", "assets", "docs"]));
    await expect(readWorkspaceFilePreview(workspace, "src/app.ts")).resolves.toMatchObject({ kind: "code", content: "" });
  });

  it("rejects creating entries outside the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-create-boundary-"));
    const workspace = join(root, "workspace");
    const outside = join(root, "outside.txt");
    await mkdir(workspace);
    await writeFile(outside, "private", "utf8");
    await symlink(outside, join(workspace, "linked.md"), "file");

    await expect(createWorkspaceFile(workspace, "../evil.txt")).rejects.toThrow("当前工作区");
    await expect(createWorkspaceFile(workspace, join(root, "evil.txt"))).rejects.toThrow("当前工作区");
    await expect(createWorkspaceDirectory(workspace, "../evil-dir")).rejects.toThrow("当前工作区");
    await expect(createWorkspaceFile(workspace, "linked.md")).rejects.toThrow("当前工作区");
    await expect(createWorkspaceFile(workspace, "linked.md/new.md")).rejects.toThrow("当前工作区");
  });

  it("renames entries inside the workspace with collision and name guards", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-rename-"));
    await writeFile(join(workspace, "a.txt"), "old", "utf8");
    await mkdir(join(workspace, "docs"));
    await writeFile(join(workspace, "docs", "readme.md"), "# doc", "utf8");
    await writeFile(join(workspace, "b.txt"), "keep", "utf8");

    await expect(renameWorkspaceEntry(workspace, "a.txt", "b.txt")).rejects.toThrow("已存在");
    await expect(renameWorkspaceEntry(workspace, "a.txt", "../evil.txt")).rejects.toThrow("名称无效");
    await expect(renameWorkspaceEntry(workspace, "a.txt", "nested/name.txt")).rejects.toThrow("名称无效");
    await expect(renameWorkspaceEntry(workspace, "a.txt", "  ")).rejects.toThrow("名称无效");
    await expect(renameWorkspaceEntry(workspace, "missing.txt", "x.txt")).rejects.toThrow("不存在");
    await expect(renameWorkspaceEntry(workspace, "a.txt", "renamed.txt")).resolves.toEqual({ relativePath: "renamed.txt" });
    await expect(renameWorkspaceEntry(workspace, "docs/readme.md", "guide.md")).resolves.toEqual({ relativePath: "docs/guide.md" });
    await expect(readWorkspaceFilePreview(workspace, "renamed.txt")).resolves.toMatchObject({ content: "old" });
    await expect(listWorkspaceDirectory(workspace, "docs")).resolves.toMatchObject({ entries: [{ name: "guide.md", relativePath: "docs/guide.md", kind: "file" }] });
  });

  it("deletes files and whole directories and refuses outside-workspace targets", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-delete-"));
    await writeFile(join(workspace, "a.txt"), "x", "utf8");
    await mkdir(join(workspace, "docs"));
    await writeFile(join(workspace, "docs", "readme.md"), "# doc", "utf8");

    await expect(deleteWorkspaceEntry(workspace, "a.txt")).resolves.toEqual({ relativePath: "a.txt" });
    await expect(readWorkspaceFilePreview(workspace, "a.txt")).rejects.toThrow();
    await expect(deleteWorkspaceEntry(workspace, "docs")).resolves.toEqual({ relativePath: "docs" });
    await expect(deleteWorkspaceEntry(workspace, "docs")).rejects.toThrow("不存在");
    await expect(deleteWorkspaceEntry(workspace, ".")).rejects.toThrow("当前工作区");
    await expect(deleteWorkspaceEntry(workspace, "../x")).rejects.toThrow("当前工作区");
  });

  it("refuses renaming or deleting symlinks that escape the workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-mutate-boundary-"));
    const workspace = join(root, "workspace");
    const outside = join(root, "outside.txt");
    await mkdir(workspace);
    await writeFile(outside, "private", "utf8");
    await symlink(outside, join(workspace, "linked.md"), "file");

    await expect(deleteWorkspaceEntry(workspace, "linked.md")).rejects.toThrow("当前工作区");
    await expect(renameWorkspaceEntry(workspace, "linked.md", "renamed.md")).rejects.toThrow("当前工作区");
  });

  it("browses and previews through directory links while keeping the write boundary", async (context) => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-dirlink-"));
    const workspace = join(root, "workspace");
    const externalRepo = join(root, "external-repo");
    await mkdir(workspace);
    await mkdir(join(externalRepo, "skill"), { recursive: true });
    await writeFile(join(externalRepo, "skill", "SKILL.md"), "# Linked\n", "utf8");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    try {
      await symlink(externalRepo, join(workspace, "repo-link"), linkType);
    } catch {
      context.skip(); // 环境不允许创建目录链接
      return;
    }

    // 目录链接在树里按目录展示，可展开，其中文件可预览
    const rootListing = await listWorkspaceDirectory(workspace);
    expect(rootListing.entries.find((entry) => entry.name === "repo-link")).toMatchObject({ kind: "directory" });
    const inside = await listWorkspaceDirectory(workspace, "repo-link/skill");
    expect(inside.entries).toEqual([{ name: "SKILL.md", relativePath: "repo-link/skill/SKILL.md", kind: "file" }]);
    await expect(readWorkspaceFilePreview(workspace, "repo-link/skill/SKILL.md")).resolves.toMatchObject({ kind: "markdown", relativePath: "repo-link/skill/SKILL.md", content: "# Linked\n" });

    // 写入边界保持：不允许通过链接在工作区外创建/保存
    await expect(writeWorkspaceFile(workspace, "repo-link/skill/new.md", "x")).rejects.toThrow("当前工作区");
    await expect(createWorkspaceFile(workspace, "repo-link/skill/other.md")).rejects.toThrow("当前工作区");

    // 链接节点本身可重命名/删除，且不影响外部目标
    await expect(renameWorkspaceEntry(workspace, "repo-link", "repo-link-2")).resolves.toEqual({ relativePath: "repo-link-2" });
    await expect(deleteWorkspaceEntry(workspace, "repo-link-2")).resolves.toEqual({ relativePath: "repo-link-2" });
    await expect(access(join(externalRepo, "skill", "SKILL.md"))).resolves.toBeUndefined();
  });
});

describe("workspace entry reveal & stat（文件树右键）", () => {
  it("resolveWorkspaceEntry 区分文件/目录并拒绝逃逸与不存在的条目", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-reveal-"));
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src", "app.ts"), "export {}", "utf8");

    // 根目录：空路径/缺省 → 目录
    await expect(resolveWorkspaceEntry(workspace, "")).resolves.toMatchObject({ kind: "directory" });
    await expect(resolveWorkspaceEntry(workspace)).resolves.toMatchObject({ absolutePath: resolve(workspace), kind: "directory" });
    // 文件 → showItemInFolder 选中；目录 → openPath 进入
    await expect(resolveWorkspaceEntry(workspace, "src/app.ts")).resolves.toMatchObject({ kind: "file" });
    await expect(resolveWorkspaceEntry(workspace, "src")).resolves.toMatchObject({ kind: "directory" });
    // 逃逸路径与不存在路径拒绝
    await expect(resolveWorkspaceEntry(workspace, "../outside.txt")).rejects.toThrow("当前工作区");
    await expect(resolveWorkspaceEntry(workspace, "src/missing.ts")).rejects.toThrow("不存在");
    // 工作区本身不存在
    await expect(resolveWorkspaceEntry(join(workspace, "no-such-dir"))).rejects.toThrow("不存在");
  });

  it("statWorkspaceFile 返回名称/相对路径/体积，非普通文件与越界路径拒绝", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-stat-"));
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src", "app.ts"), "export const value = 1;\n", "utf8");

    await expect(statWorkspaceFile(workspace, "src/app.ts")).resolves.toEqual({ name: "app.ts", relativePath: "src/app.ts", size: 24 });
    // Windows 反斜杠路径与冗余前缀归一化
    await expect(statWorkspaceFile(workspace, ".\\src\\app.ts")).resolves.toMatchObject({ relativePath: "src/app.ts" });
    await expect(statWorkspaceFile(workspace, "src")).rejects.toThrow("普通文件");
    await expect(statWorkspaceFile(workspace, "../escape.md")).rejects.toThrow("当前工作区");
    await expect(statWorkspaceFile(workspace, "src/gone.ts")).rejects.toThrow("不存在");
  });

  it("workspaceDirectoryExists：只认真实存在的目录（作品继续开发切工作区前的预检）", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-ws-exists-"));
    await writeFile(join(workspace, "app.ts"), "export {}", "utf8");

    await expect(workspaceDirectoryExists(workspace)).resolves.toBe(true);
    // 文件不是工作区；不存在的路径（作品登记后被删除/改名）必须为 false 而不是抛错
    await expect(workspaceDirectoryExists(join(workspace, "app.ts"))).resolves.toBe(false);
    await expect(workspaceDirectoryExists(join(workspace, "no-such-dir"))).resolves.toBe(false);
    await expect(workspaceDirectoryExists("")).resolves.toBe(false);
  });
});

describe("交付产物存在性复核（过滤回合内已删除临时文件）", () => {
  it("filterExistingWorkspacePaths 只保留工作区内仍存在的普通文件，并容错缺失工作区", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-deliverables-"));
    await mkdir(join(workspace, "src"), { recursive: true });
    await mkdir(join(workspace, "tmp-tab-probe"), { recursive: true });
    await writeFile(join(workspace, "src", "real.ts"), "export const ok = true;\n", "utf8");
    // 模拟 tmp-tab-probe 目录下文件已删除，仅留空目录或整体缺失
    const existing = await filterExistingWorkspacePaths(workspace, [
      "src/real.ts",
      "tmp-tab-probe/index.html",
      "tmp-tab-probe",
      "../escape.ts",
      "src/real.ts"
    ]);
    expect(existing).toBeDefined();
    expect([...existing!]).toEqual(["src/real.ts"]);
    // 工作区目录本身不可用时返回 undefined，避免离线盘误清全部交付产物
    await expect(filterExistingWorkspacePaths(join(workspace, "no-such-root"), ["src/real.ts"])).resolves.toBeUndefined();
    await expect(filterExistingWorkspacePaths(undefined, ["src/real.ts"])).resolves.toBeUndefined();
  });

  it("pruneExecutionMissingFiles 精准剔除缺失路径，无缺失时保持原对象引用且不误伤未检查的新产物", () => {
    const base = {
      id: "call-1",
      name: "write",
      args: { path: "tmp-tab-probe/index.html" },
      status: "completed" as const,
      startedAt: 1,
      completedAt: 2,
      output: "ok",
      changedFile: { relativePath: "tmp-tab-probe/index.html" },
      changedFiles: [{ relativePath: "tmp-tab-probe/index.html" }]
    };
    // 无缺失路径时原样返回同一引用，避免触发无效增量补丁
    expect(pruneExecutionMissingFiles(base, new Set())).toBe(base);
    expect(pruneExecutionMissingFiles(base, new Set(["other/deleted.ts"]))).toBe(base);

    // 命中缺失路径时清空 changedFile / changedFiles，同时保留工具原始 args/output
    const prunedSingle = pruneExecutionMissingFiles(base, new Set(["tmp-tab-probe/index.html"]));
    expect(prunedSingle).not.toBe(base);
    expect(prunedSingle.changedFile).toBeUndefined();
    expect(prunedSingle.changedFiles).toBeUndefined();
    expect(prunedSingle.args).toEqual(base.args);
    expect(prunedSingle.output).toBe("ok");

    // 多产物执行只裁掉已删除的项，保留存续项与并发回填新加入但不在 missing 集合里的路径
    const multi = {
      ...base,
      id: "call-2",
      name: "delegate_agent",
      changedFile: undefined,
      changedFiles: [
        { relativePath: "tmp-tab-probe/v2.html" },
        { relativePath: "src/real.ts" },
        { relativePath: "outputs/concurrent-backfill.png" }
      ]
    };
    const prunedMulti = pruneExecutionMissingFiles(multi, new Set(["tmp-tab-probe/v2.html"]));
    expect(prunedMulti.changedFiles).toEqual([
      { relativePath: "src/real.ts" },
      { relativePath: "outputs/concurrent-backfill.png" }
    ]);
  });
});
