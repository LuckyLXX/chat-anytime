import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SKILL_CONTENT_MAX_CHARS, SKILL_FILE_PREVIEW_MAX_CHARS, SKILL_FILES_MAX, deleteLocalSkill, forkSkillToGlobal, inspectSkill, inspectSkillFile, listSkillFiles } from "./skill-inspect.js";

/**
 * Skill 详情读取（设置页右栏）的回归网：
 * ① SKILL.md 正文原样返回，正文截断是显式的（contentTruncated）；
 * ② 附件清单跳过缓存/依赖/隐藏目录（内置 skill 目录里确实有 __pycache__ / .git），
 *    SKILL.md 自己不算附件，子目录路径统一 `/` 分隔；
 * ③ 失败路径不抛异常，统一回 error（渲染端只处理一种形态）。
 */

const temporaryDirectories: string[] = [];

afterEach(async () => {
  // Windows 上递归删除偶发 ENOTEMPTY（异步删完目录项还没落地），重试几次再放弃。
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  );
});

async function makeDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pi-desktop-skill-inspect-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content, "utf8");
}

describe("inspectSkill", () => {
  it("读取 SKILL.md 正文并列出附件（跳过 SKILL.md / 缓存目录 / 隐藏项）", async () => {
    const root = await makeDir();
    const skillDir = join(root, "demo");
    const skillFile = join(skillDir, "SKILL.md");
    await write(skillFile, "---\nname: demo\ndescription: 演示\n---\n\n# Demo\n");
    await write(join(skillDir, "references", "variables.md"), "变量清单");
    await write(join(skillDir, "scripts", "check.py"), "print('ok')");
    await write(join(skillDir, "__pycache__", "check.cpython-313.pyc"), "binary");
    await write(join(skillDir, "node_modules", "dep", "index.js"), "module.exports = 1");
    await write(join(skillDir, ".git", "config"), "[core]");
    await write(join(skillDir, ".DS_Store"), "junk");

    const detail = inspectSkill({ id: "skill:demo", filePath: skillFile });

    expect(detail.error).toBeUndefined();
    expect(detail.content).toContain("# Demo");
    expect(detail.contentTruncated).toBeUndefined();
    expect(detail.files.map((file) => file.path)).toEqual(["references/variables.md", "scripts/check.py"]);
    expect(detail.files.every((file) => file.size > 0)).toBe(true);
    expect(detail.filePath).toBe(skillFile);
  });

  it("正文超限时截断并标记（不静默丢内容）", async () => {
    const root = await makeDir();
    const skillFile = join(root, "big", "SKILL.md");
    await write(skillFile, "x".repeat(SKILL_CONTENT_MAX_CHARS + 500));

    const detail = inspectSkill({ id: "skill:big", filePath: skillFile });

    expect(detail.content.length).toBe(SKILL_CONTENT_MAX_CHARS);
    expect(detail.contentTruncated).toBe(true);
  });

  it("附件数量超上限时截断并标记", async () => {
    const root = await makeDir();
    const skillDir = join(root, "many");
    const skillFile = join(skillDir, "SKILL.md");
    await write(skillFile, "body");
    // 并行写：200+ 个文件串行写在全量并发跑时会被拖过 5s 默认超时（本机实测）。
    await Promise.all(
      Array.from({ length: SKILL_FILES_MAX + 5 }, (_, index) =>
        write(join(skillDir, "files", `f-${String(index).padStart(3, "0")}.txt`), "x")
      )
    );

    const detail = inspectSkill({ id: "skill:many", filePath: skillFile });

    expect(detail.files.length).toBe(SKILL_FILES_MAX);
    expect(detail.filesTruncated).toBe(true);
  });

  it("SKILL.md 读不到时回 error，而不是抛异常", async () => {
    const root = await makeDir();
    const detail = inspectSkill({ id: "skill:gone", filePath: join(root, "missing", "SKILL.md") });
    expect(detail.content).toBe("");
    expect(detail.files).toEqual([]);
    expect(detail.error).toContain("读取 SKILL.md 失败");
  });

  it("没有 filePath 时直接给出明确原因", () => {
    const detail = inspectSkill({ id: "skill:none" });
    expect(detail.error).toBe("该 Skill 没有记录 SKILL.md 路径，无法读取内容");
    expect(detail.id).toBe("skill:none");
  });
});

describe("listSkillFiles", () => {
  it("目录不可读时返回空清单（不抛异常）", () => {
    expect(listSkillFiles(join(tmpdir(), "definitely-not-a-directory-xyz"))).toEqual({ files: [], truncated: false });
  });
});

describe("inspectSkillFile / forkSkillToGlobal / deleteLocalSkill", () => {
  it("按需预览文本附件、识别二进制并拒绝目录穿越", async () => {
    const root = await makeDir();
    const skillDir = join(root, "demo");
    const skillFile = join(skillDir, "SKILL.md");
    await write(skillFile, "---\nname: demo\ndescription: ok\n---\n");
    await write(join(skillDir, "scripts", "run.py"), "print('你好')\n");
    await write(join(skillDir, "references", "big.txt"), "a".repeat(SKILL_FILE_PREVIEW_MAX_CHARS + 50));
    await writeFile(join(skillDir, "icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    await write(join(root, "secret.txt"), "outside");

    const ok = inspectSkillFile({ id: "skill:demo", filePath: skillFile }, "scripts/run.py");
    expect(ok).toEqual({ id: "skill:demo", path: "scripts/run.py", content: "print('你好')\n" });

    const big = inspectSkillFile({ id: "skill:demo", filePath: skillFile }, "references/big.txt");
    expect(big.truncated).toBe(true);
    expect(big.content.length).toBe(SKILL_FILE_PREVIEW_MAX_CHARS);

    const bin = inspectSkillFile({ id: "skill:demo", filePath: skillFile }, "icon.png");
    expect(bin.binary).toBe(true);

    const escape = inspectSkillFile({ id: "skill:demo", filePath: skillFile }, "../secret.txt");
    expect(escape.error).toContain("不合法");
  });

  it("forkSkillToGlobal 原子复制内置 Skill 并跳过 __pycache__，同名已存在时拒绝覆盖", async () => {
    const root = await makeDir();
    const bundledSkill = join(root, "bundled", "my-tool");
    const globalRoot = join(root, "global");
    await write(join(bundledSkill, "SKILL.md"), "---\nname: my-tool\ndescription: x\n---\n");
    await write(join(bundledSkill, "scripts", "a.py"), "pass");
    await write(join(bundledSkill, "__pycache__", "a.pyc"), "bin");

    const forked = forkSkillToGlobal({ slug: "my-tool", filePath: join(bundledSkill, "SKILL.md"), scope: "bundled", source: "随应用分发" }, globalRoot);
    expect(existsSync(join(forked.targetDir, "SKILL.md"))).toBe(true);
    expect(existsSync(join(forked.targetDir, "scripts", "a.py"))).toBe(true);
    expect(existsSync(join(forked.targetDir, "__pycache__"))).toBe(false);

    expect(() => forkSkillToGlobal({ slug: "my-tool", filePath: join(bundledSkill, "SKILL.md"), scope: "bundled", source: "随应用分发" }, globalRoot)).toThrow("已存在同名 Skill");
  });

  it("deleteLocalSkill 仅允许删除用户全局与项目 Skill，拒绝内置与共享目录", async () => {
    const root = await makeDir();
    const globalRoot = join(root, "global");
    const projectRoot = join(root, "project");
    const userSkillFile = join(globalRoot, "draft", "SKILL.md");
    await write(userSkillFile, "body");

    expect(() => deleteLocalSkill({ slug: "b", filePath: userSkillFile, scope: "bundled", source: "随应用分发" }, { globalDir: globalRoot, projectDir: projectRoot })).toThrow("内置 Skill");
    expect(() => deleteLocalSkill({ slug: "s", filePath: userSkillFile, scope: "global", source: "共享目录" }, { globalDir: globalRoot, projectDir: projectRoot })).toThrow("共享目录");

    const deleted = deleteLocalSkill({ slug: "draft", filePath: userSkillFile, scope: "global", source: "用户资源" }, { globalDir: globalRoot, projectDir: projectRoot });
    expect(deleted.scope).toBe("global");
    expect(existsSync(join(globalRoot, "draft"))).toBe(false);
  });
});
