import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  atomicPromoteDownloads,
  bumpVersionFiles,
  compareSemver,
  parseLatestYml,
  verifyArtifactSha512
} from "../../scripts/ca-release.mjs";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ca-release-script-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function seedVersionRepo(root: string, ver: string): void {
  mkdirSync(join(root, "resources", "gallery", "chatanytime-docs"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "chat-anytime", version: ver }, null, 2));
  writeFileSync(
    join(root, "package-lock.json"),
    [
      "{",
      '  "name": "chat-anytime",',
      `  "version": "${ver}",`,
      '  "lockfileVersion": 3,',
      '  "packages": {',
      '    "": {',
      '      "name": "chat-anytime",',
      `      "version": "${ver}",`,
      '      "dependencies": { "foo": "1.0.0" }',
      "    }",
      "  }",
      "}"
    ].join("\n")
  );
  writeFileSync(join(root, "resources", "gallery", "chatanytime-docs", "cover.svg"), `<text>DOCS · v${ver}</text>`);
  writeFileSync(
    join(root, "resources", "gallery", "chatanytime-docs", "docs-data.js"),
    `/* 手册（v${ver}，21 篇） */\nwindow.DOCS = {\n  version: "${ver}",\n  html: '<span class="hero-eyebrow">工作台 · v${ver} 官方使用手册</span><span>v${ver}</span>'\n};`
  );
  writeFileSync(
    join(root, "resources", "gallery", "chatanytime-docs", "index.html"),
    `<span class="version-pill" title="ver">v${ver}</span><footer>对应桌面端 v${ver}</footer>`
  );
  writeFileSync(
    join(root, "resources", "gallery", "manifest.json"),
    JSON.stringify({ apps: [{ description: `文档（v${ver}）：说明` }] })
  );
}

describe("scripts/ca-release.mjs", () => {
  it("compares semver and bumps all 6 version files atomically", () => {
    expect(compareSemver("3.6.2", "3.6.1")).toBeGreaterThan(0);
    expect(compareSemver("3.6.1", "3.6.1")).toBe(0);

    const root = makeTempDir();
    seedVersionRepo(root, "3.6.1");

    expect(() => bumpVersionFiles(root, "3.6.1")).toThrow(/严格大于/);
    const result = bumpVersionFiles(root, "3.6.2");
    expect(result.oldVersion).toBe("3.6.1");
    expect(result.files).toHaveLength(6);

    expect(readFileSync(join(root, "package.json"), "utf8")).toContain('"version": "3.6.2"');
    expect(readFileSync(join(root, "package-lock.json"), "utf8").match(/"version": "3\.6\.2"/g)).toHaveLength(2);
    expect(readFileSync(join(root, "resources", "gallery", "chatanytime-docs", "cover.svg"), "utf8")).toContain("DOCS · v3.6.2");
    const docsData = readFileSync(join(root, "resources", "gallery", "chatanytime-docs", "docs-data.js"), "utf8");
    expect(docsData).not.toContain("3.6.1");
    expect(docsData.match(/3\.6\.2/g)).toHaveLength(4);
    expect(readFileSync(join(root, "resources", "gallery", "chatanytime-docs", "index.html"), "utf8").match(/3\.6\.2/g)).toHaveLength(2);
    expect(readFileSync(join(root, "resources", "gallery", "manifest.json"), "utf8")).toContain("（v3.6.2）：");
  });

  it("refuses to write partial files when an anchor is missing", () => {
    const root = makeTempDir();
    seedVersionRepo(root, "3.6.1");
    writeFileSync(join(root, "resources", "gallery", "manifest.json"), '{"apps":[]}');

    expect(() => bumpVersionFiles(root, "3.6.2")).toThrow(/锚点命中数不符/);
    expect(readFileSync(join(root, "package.json"), "utf8")).toContain('"version": "3.6.1"');
  });

  it("parses latest.yml, verifies SHA-512, and promotes/cleans .new artifacts atomically", async () => {
    const downloads = makeTempDir();
    const payload = Buffer.from("fake-installer-binary-payload-v3.6.2");
    const sha512 = createHash("sha512").update(payload).digest("base64");
    const yml = `version: 3.6.2\nfiles:\n  - url: ChatAnyTime.Setup.3.6.2.exe\n    sha512: ${sha512}\n    size: ${payload.byteLength}\n`;

    const meta = parseLatestYml(yml);
    expect(meta).toEqual({ version: "3.6.2", size: payload.byteLength, sha512 });

    // 校验通过：原子替换为正式文件
    writeFileSync(join(downloads, "latest-3.6.2.yml.new"), yml);
    writeFileSync(join(downloads, "ChatAnyTime.Setup.3.6.2.exe.new"), payload);
    const ok = await atomicPromoteDownloads(downloads, "3.6.2");
    expect(ok.size).toBe(payload.byteLength);
    expect(existsSync(join(downloads, "ChatAnyTime.Setup.3.6.2.exe"))).toBe(true);
    expect(existsSync(join(downloads, "ChatAnyTime.Setup.3.6.2.exe.new"))).toBe(false);

    // 校验失败：删除 .new 且保留原有好包
    const goodBytes = Buffer.from("existing-good-package");
    writeFileSync(join(downloads, "ChatAnyTime.Setup.3.6.2.exe"), goodBytes);
    writeFileSync(join(downloads, "latest-3.6.2.yml.new"), yml);
    writeFileSync(join(downloads, "ChatAnyTime.Setup.3.6.2.exe.new"), Buffer.from("corrupted"));
    await expect(atomicPromoteDownloads(downloads, "3.6.2")).rejects.toThrow(/校验失败/);
    expect(existsSync(join(downloads, "ChatAnyTime.Setup.3.6.2.exe.new"))).toBe(false);
    expect(existsSync(join(downloads, "latest-3.6.2.yml.new"))).toBe(false);
    expect(readFileSync(join(downloads, "ChatAnyTime.Setup.3.6.2.exe"))).toEqual(goodBytes);

    const check = await verifyArtifactSha512(join(downloads, "ChatAnyTime.Setup.3.6.2.exe"), goodBytes.byteLength, "wrong");
    expect(check.ok).toBe(false);
  });
});
