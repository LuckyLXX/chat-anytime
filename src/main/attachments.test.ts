import { createHash } from "node:crypto";
import { access, mkdtemp, mkdir, readFile, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectPromptAttachments, importExternalAttachment, importImageBuffer, MAX_ATTACHMENT_BYTES, mirrorPromptAttachmentsToWorkspace, preparePromptAttachments, workspaceRelativeAttachment } from "./attachments.js";
import { extractFileAttachmentsBlock, IMAGE_ATTACHMENTS_HEADER } from "../shared/user-message-display.js";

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

  it("工作区外图片内联 base64 的同时复制进 .pidesktop/attachments 并带相对路径", async () => {
    const { root, workspace } = await setup();
    const image = join(root, "shot.PNG");
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await writeFile(image, pngBytes);

    const outcome = await collectPromptAttachments({ workspace, paths: [image] });

    expect(outcome.errors).toEqual([]);
    const attachment = outcome.attachments[0];
    if (attachment?.kind !== "image") throw new Error("应为图片附件");
    expect(attachment).toMatchObject({ kind: "image", name: "shot.PNG", mimeType: "image/png" });
    expect(attachment.data).toBe(pngBytes.toString("base64"));
    expect(attachment.relativePath).toMatch(/^\.pidesktop\/attachments\/[a-f0-9]{16}-shot\.PNG$/u);
    expect(await readFile(join(workspace, ...attachment.relativePath!.split("/")))).toEqual(pngBytes);
  });

  it("工作区内图片直接保留原相对路径，不重复复制到 .pidesktop/attachments", async () => {
    const { workspace } = await setup();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await mkdir(join(workspace, "docs"));
    await writeFile(join(workspace, "docs", "diagram.png"), pngBytes);

    const outcome = await collectPromptAttachments({ workspace, paths: [join(workspace, "docs", "diagram.png")] });

    expect(outcome.errors).toEqual([]);
    expect(outcome.attachments[0]).toMatchObject({
      kind: "image",
      name: "diagram.png",
      mimeType: "image/png",
      relativePath: "docs/diagram.png",
      data: pngBytes.toString("base64")
    });
    await expect(access(join(workspace, ".pidesktop", "attachments"))).rejects.toThrow();
  });

  it("没有工作区时图片仍可加（不带 relativePath），项目文件给出明确提示", async () => {
    const { root } = await setup();
    const image = join(root, "paste.png");
    const text = join(root, "note.md");
    await writeFile(image, Buffer.from([1, 2, 3]));
    await writeFile(text, "hello", "utf8");

    const outcome = await collectPromptAttachments({ paths: [image, text] });

    expect(outcome.attachments).toHaveLength(1);
    expect(outcome.attachments[0]?.kind).toBe("image");
    expect(outcome.attachments[0]?.kind === "image" ? outcome.attachments[0].relativePath : undefined).toBeUndefined();
    expect(outcome.errors[0]).toContain("请先打开工作区");
  });

  it("工作区相对文件拒绝越界路径", async () => {
    const { workspace } = await setup();

    const outcome = await collectPromptAttachments({ workspace, workspaceFiles: [{ workspace, relativePath: "../escape.txt" }] });

    expect(outcome.attachments).toEqual([]);
    expect(outcome.errors[0]).toContain("附件路径无效");
  });
});

describe("preparePromptAttachments（图片路径透传与剪贴板落盘）", () => {
  async function setup(): Promise<{ root: string; workspace: string }> {
    const root = await mkdtemp(join(tmpdir(), "pidesktop-prepare-attach-"));
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    return { root, workspace };
  }

  it("剪贴板纯图片（无 relativePath）在发送时落盘到 .pidesktop/attachments 并将路径交给模型", async () => {
    const { workspace } = await setup();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const payload = await preparePromptAttachments(
      "把这张图替换到文档里",
      [{ kind: "image", name: "剪贴板图片", mimeType: "image/png", size: pngBytes.byteLength, data: pngBytes.toString("base64") }],
      workspace
    );

    expect(payload.images).toEqual([{ type: "image", data: pngBytes.toString("base64"), mimeType: "image/png" }]);
    expect(payload.text).toContain(IMAGE_ATTACHMENTS_HEADER);
    const parsed = extractFileAttachmentsBlock(payload.text);
    expect(parsed.text).toBe("把这张图替换到文档里");
    expect(parsed.attachments).toEqual([]);
    expect(parsed.imagePaths).toHaveLength(1);
    expect(parsed.imagePaths[0]).toMatch(/^\.pidesktop\/attachments\/[a-f0-9]{16}-剪贴板图片\.png$/u);
    expect(await readFile(join(workspace, ...parsed.imagePaths[0]!.split("/")))).toEqual(pngBytes);
  });

  it("工作区内图片直接透传原相对路径，不产生副本", async () => {
    const { workspace } = await setup();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);
    await mkdir(join(workspace, "assets"));
    await writeFile(join(workspace, "assets", "logo.png"), pngBytes);

    const payload = await preparePromptAttachments(
      "更新封面图",
      [{ kind: "image", name: "logo.png", mimeType: "image/png", size: pngBytes.byteLength, data: pngBytes.toString("base64"), relativePath: "assets/logo.png" }],
      workspace
    );

    const parsed = extractFileAttachmentsBlock(payload.text);
    expect(parsed.text).toBe("更新封面图");
    expect(parsed.imagePaths).toEqual(["assets/logo.png"]);
    await expect(access(join(workspace, ".pidesktop", "attachments"))).rejects.toThrow();
  });

  it("普通文件与图片混发时两类清单均保留且互不混淆", async () => {
    const { workspace } = await setup();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 5, 6]);
    await writeFile(join(workspace, "doc.md"), "# doc", "utf8");

    const payload = await preparePromptAttachments(
      "把图插入 doc.md",
      [
        { kind: "file", name: "doc.md", path: "doc.md", relativePath: "doc.md", size: 5 },
        { kind: "image", name: "paste.png", mimeType: "image/png", size: pngBytes.byteLength, data: pngBytes.toString("base64") }
      ],
      workspace
    );

    const parsed = extractFileAttachmentsBlock(payload.text);
    expect(parsed.text).toBe("把图插入 doc.md");
    expect(parsed.attachments).toEqual([{ kind: "file", name: "doc.md", relativePath: "doc.md" }]);
    expect(parsed.imagePaths).toHaveLength(1);
    expect(parsed.imagePaths[0]).toMatch(/^\.pidesktop\/attachments\/[a-f0-9]{16}-paste\.png$/u);
  });

  it("拒绝伪造的越界图片 relativePath", async () => {
    const { workspace } = await setup();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

    await expect(
      preparePromptAttachments(
        "看图",
        [{ kind: "image", name: "evil.png", mimeType: "image/png", size: pngBytes.byteLength, data: pngBytes.toString("base64"), relativePath: "../outside.png" }],
        workspace
      )
    ).rejects.toThrow("附件路径无效");
  });

  it("importImageBuffer 幂等落盘相同内容", async () => {
    const { workspace } = await setup();
    const data = Buffer.from([1, 2, 3, 4]);
    const first = await importImageBuffer(workspace, data, "截图", "image/webp");
    const second = await importImageBuffer(workspace, data, "截图", "image/webp");
    expect(first).toBe(second);
    expect(first).toMatch(/^\.pidesktop\/attachments\/[a-f0-9]{16}-截图\.webp$/u);
  });

  it("跨工作区派单自动镜像 .pidesktop/attachments 引用并拒绝越界路径", async () => {
    const { workspace: srcWs } = await setup();
    const { workspace: dstWs } = await setup();
    const attachDir = join(srcWs, ".pidesktop", "attachments");
    await mkdir(attachDir, { recursive: true });
    await writeFile(join(attachDir, "shot.png"), Buffer.from([1, 2, 3]));
    await writeFile(join(attachDir, "extra.png"), Buffer.from([4, 5, 6]));

    // 同工作区零拷贝
    const same = mirrorPromptAttachmentsToWorkspace("看 .pidesktop/attachments/shot.png", srcWs, srcWs);
    expect(same.copied).toEqual([]);

    // 跨工作区复制相对路径 + 改写绝对路径 + 拒绝 ../ 穿越 + 附加显式附件
    const absRef = join(srcWs, ".pidesktop", "attachments", "shot.png");
    const res = mirrorPromptAttachmentsToWorkspace(
      `查看 .pidesktop/attachments/shot.png 和 ${absRef} 以及 .pidesktop/attachments/../secret.txt`,
      srcWs,
      dstWs,
      [".pidesktop/attachments/extra.png", ".pidesktop/attachments/../evil.txt"]
    );
    expect(res.copied).toEqual([".pidesktop/attachments/shot.png", ".pidesktop/attachments/extra.png"]);
    expect(res.prompt).not.toContain(absRef);
    expect(res.prompt).toContain(".pidesktop/attachments/extra.png");
    expect(await readFile(join(dstWs, ".pidesktop", "attachments", "shot.png"))).toEqual(Buffer.from([1, 2, 3]));
    expect(await readFile(join(dstWs, ".pidesktop", "attachments", "extra.png"))).toEqual(Buffer.from([4, 5, 6]));
    await expect(access(join(dstWs, ".pidesktop", "secret.txt"))).rejects.toThrow();
  });

  it("粘贴文本附件：常规长度直出为尾部具名块，超长文本自动落盘走项目文件引用", async () => {
    const { workspace } = await setup();
    const shortContent = "第一行需求说明\n第二行补充细节";
    const inlinePayload = await preparePromptAttachments(
      "请总结 粘贴文本「需求说明」",
      [{ kind: "text", id: "pt-1", name: "需求说明", content: shortContent, size: Buffer.byteLength(shortContent, "utf8") }],
      workspace
    );
    expect(inlinePayload.text).toContain("【粘贴文本：需求说明】");
    expect(inlinePayload.text).toContain(shortContent);
    const parsedInline = extractFileAttachmentsBlock(inlinePayload.text);
    expect(parsedInline.text).toBe("请总结 粘贴文本「需求说明」");
    expect(parsedInline.pastedTexts).toEqual([
      { kind: "text", id: "pt-1", name: "需求说明", content: shortContent }
    ]);
    expect(parsedInline.attachments).toEqual([]);

    const hugeContent = "超长日志行\n".repeat(3000); // > 12000 字符
    const filePayload = await preparePromptAttachments(
      "帮我查 粘贴文本「超长日志」",
      [{ kind: "text", id: "pt-2", name: "超长日志", content: hugeContent, size: Buffer.byteLength(hugeContent, "utf8") }],
      workspace
    );
    const parsedHuge = extractFileAttachmentsBlock(filePayload.text);
    expect(parsedHuge.text).toBe("帮我查 粘贴文本「超长日志」");
    expect(parsedHuge.pastedTexts).toEqual([]);
    expect(parsedHuge.attachments).toHaveLength(1);
    expect(parsedHuge.attachments[0]!.relativePath).toMatch(/^\.pidesktop\/attachments\/[a-f0-9]{16}-超长日志\.txt$/u);
    expect(await readFile(join(workspace, parsedHuge.attachments[0]!.relativePath), "utf8")).toBe(hugeContent);
  });
});
