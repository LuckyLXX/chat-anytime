import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectPromptAttachments, importExternalAttachment, MAX_ATTACHMENT_BYTES, workspaceRelativeAttachment } from "./attachments.js";

describe("attachment path validation", () => {
  it("returns stable workspace-relative paths", () => {
    expect(workspaceRelativeAttachment("C:/work/demo", "C:/work/demo/src/index.ts")).toBe("src/index.ts");
  });

  it("rejects paths outside the workspace", () => {
    expect(() => workspaceRelativeAttachment("C:/work/demo", "C:/work/other/file.ts")).toThrow();
  });

  it("rejects the workspace directory itself", () => {
    expect(() => workspaceRelativeAttachment("C:/work/demo", "C:/work/demo")).toThrow();
  });

  it("normalizes nested separators", () => {
    expect(workspaceRelativeAttachment("C:/work/demo", "C:/work/demo/src\\main.ts")).toBe("src/main.ts");
  });

  it("imports an external file into a stable workspace-relative location", async () => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-attachments-"));
    const workspace = join(root, "workspace");
    const external = join(root, "outside file.txt");
    await mkdir(workspace);
    await writeFile(external, "external attachment", "utf8");

    const first = await importExternalAttachment(workspace, external);
    const second = await importExternalAttachment(workspace, external);

    expect(first).toBe(second);
    expect(first).toMatch(/^\.pidesktop\/attachments\/[a-f0-9]{16}-outside file\.txt$/u);
    expect(await readFile(join(workspace, ...first.split("/")), "utf8")).toBe("external attachment");
  });

  it("rejects a symlinked attachment import directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-attachments-link-"));
    const workspace = join(root, "workspace");
    const externalDirectory = join(root, "external");
    const external = join(root, "outside.txt");
    await mkdir(workspace);
    await mkdir(externalDirectory);
    await writeFile(external, "external attachment", "utf8");
    await symlink(externalDirectory, join(workspace, ".pidesktop"), "junction");

    await expect(importExternalAttachment(workspace, external)).rejects.toThrow("附件导入目录必须是工作区内的普通目录");
  });

  it("rejects a symlinked attachment import target", async () => {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-attachment-target-link-"));
    const workspace = join(root, "workspace");
    const importDirectory = join(workspace, ".pidesktop", "attachments");
    const external = join(root, "outside.txt");
    const linkedFile = join(root, "linked.txt");
    const content = "external attachment";
    const contentHash = createHash("sha256").update(content).digest("hex").slice(0, 16);
    await mkdir(importDirectory, { recursive: true });
    await writeFile(external, content, "utf8");
    await writeFile(linkedFile, content, "utf8");
    await symlink(linkedFile, join(importDirectory, `${contentHash}-outside.txt`), "file");

    await expect(importExternalAttachment(workspace, external)).rejects.toThrow("附件导入目标不是普通文件");
  });
});

describe("collectPromptAttachments（附件不挑来源）", () => {
  async function setup(): Promise<{ root: string; workspace: string; otherWorkspace: string }> {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-attach-import-"));
    const workspace = join(root, "workspace");
    const otherWorkspace = join(root, "other-workspace");
    await mkdir(workspace);
    await mkdir(otherWorkspace);
    return { root, workspace, otherWorkspace };
  }

  it("工作区外文件也能带进来：复制进目标工作区的 .pidesktop/attachments", async () => {
    const { root, workspace } = await setup();
    const external = join(root, "desktop.txt");
    await writeFile(external, "from desktop", "utf8");

    const outcome = await collectPromptAttachments({ workspace, paths: [external] });

    expect(outcome.errors).toEqual([]);
    const attachment = outcome.attachments[0];
    if (attachment?.kind !== "file") throw new Error("应为文件附件");
    expect(attachment.name).toBe("desktop.txt");
    expect(attachment.relativePath).toMatch(/^\.pidesktop\/attachments\/[a-f0-9]{16}-desktop\.txt$/u);
    expect(await readFile(join(workspace, ...attachment.relativePath.split("/")), "utf8")).toBe("from desktop");
  });

  it("工作区内文件直接引用相对路径，不复制", async () => {
    const { workspace } = await setup();
    await mkdir(join(workspace, "src"));
    await writeFile(join(workspace, "src", "main.ts"), "export {}", "utf8");

    const outcome = await collectPromptAttachments({ workspace, paths: [join(workspace, "src", "main.ts")] });

    expect(outcome.errors).toEqual([]);
    expect(outcome.attachments[0]).toMatchObject({ kind: "file", relativePath: "src/main.ts" });
  });

  it("跨工作区的文件树附件：按目标会话工作区复制，来源工作区只用来定位", async () => {
    const { workspace, otherWorkspace } = await setup();
    await writeFile(join(otherWorkspace, "notes.md"), "# 别的工作区", "utf8");

    const outcome = await collectPromptAttachments({ workspace, workspaceFiles: [{ workspace: otherWorkspace, relativePath: "notes.md" }] });

    expect(outcome.errors).toEqual([]);
    const attachment = outcome.attachments[0];
    if (attachment?.kind !== "file") throw new Error("应为文件附件");
    expect(attachment.relativePath).toMatch(/^\.pidesktop\/attachments\/[a-f0-9]{16}-notes\.md$/u);
    expect(await readFile(join(workspace, ...attachment.relativePath.split("/")), "utf8")).toBe("# 别的工作区");
  });

  it("一个坏文件不拖垮整批：成功项照常返回，失败原因按条聚合", async () => {
    const { root, workspace } = await setup();
    const good = join(root, "good.txt");
    await writeFile(good, "ok", "utf8");

    const outcome = await collectPromptAttachments({ workspace, paths: [good, join(root, "missing.txt")] });

    expect(outcome.attachments).toHaveLength(1);
    expect(outcome.errors).toHaveLength(1);
    expect(outcome.errors[0]).toContain("missing.txt");
  });

  it("超过 20 MB 的附件不入库", async () => {
    const { root, workspace } = await setup();
    const big = join(root, "big.bin");
    await writeFile(big, "", "utf8");
    await truncate(big, MAX_ATTACHMENT_BYTES + 1);

    const outcome = await collectPromptAttachments({ workspace, paths: [big] });

    expect(outcome.attachments).toEqual([]);
    expect(outcome.errors[0]).toContain("20 MB");
  });

  it("图片即使在工作区外也内联为 base64（模型侧要 data）", async () => {
    const { root, workspace } = await setup();
    const image = join(root, "shot.PNG");
    await writeFile(image, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const outcome = await collectPromptAttachments({ workspace, paths: [image] });

    expect(outcome.errors).toEqual([]);
    expect(outcome.attachments[0]).toMatchObject({ kind: "image", name: "shot.PNG", mimeType: "image/png" });
    expect((outcome.attachments[0] as { data: string }).data.length).toBeGreaterThan(0);
  });

  it("没有工作区时图片仍可加，项目文件给出明确提示", async () => {
    const { root } = await setup();
    const image = join(root, "paste.png");
    const text = join(root, "note.md");
    await writeFile(image, Buffer.from([1, 2, 3]));
    await writeFile(text, "hello", "utf8");

    const outcome = await collectPromptAttachments({ paths: [image, text] });

    expect(outcome.attachments).toHaveLength(1);
    expect(outcome.attachments[0]?.kind).toBe("image");
    expect(outcome.errors[0]).toContain("请先打开工作区");
  });

  it("工作区相对文件拒绝越界路径", async () => {
    const { workspace } = await setup();

    const outcome = await collectPromptAttachments({ workspace, workspaceFiles: [{ workspace, relativePath: "../escape.txt" }] });

    expect(outcome.attachments).toEqual([]);
    expect(outcome.errors[0]).toContain("附件路径无效");
  });
});
