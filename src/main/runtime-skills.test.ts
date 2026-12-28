import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SkillSummary } from "../shared/protocol.js";
import { BUNDLED_SKILL_SOURCE, GLOBAL_SKILL_SOURCE, PROJECT_SKILL_SOURCE, SHARED_SKILL_SOURCE, buildSkillsSystemPromptBlock, discoverSkills, parseSkillFrontmatter, toSkillSummaries } from "./skill-catalog.js";
import { activeSkillsFor, buildRuntimeSkillBody, buildRuntimeSkillPrompt, collectAllKnownSkills, detectSkillMutationScope, findActiveComputerSkill, resolveSkillsForWorkspace, skillPathsFor } from "./runtime-skills.js";
import { parseSkillPrompt } from "./skill-prompt.js";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";

const agentDir = join(tmpdir(), "pi-desktop-agent");
const workspace = join(tmpdir(), "pi-desktop-ws");
const bundledDir = join(tmpdir(), "pi-desktop-bundled");

describe("skillPathsFor", () => {
  it("orders sources lowest precedence first with bundled in the middle", () => {
    const paths = skillPathsFor(workspace, agentDir, bundledDir);
    expect(paths.dirs.map((source) => source.source)).toEqual(["共享目录", "随应用分发", "用户资源", "当前项目"]);
    expect(paths.dirs.map((source) => source.scope)).toEqual(["global", "bundled", "global", "project"]);
    expect(paths.dirs[0]!.dir).toBe(join(homedir(), ".agents", "skills"));
    expect(paths.dirs[1]!.dir).toBe(bundledDir);
    expect(paths.dirs[2]!.dir).toBe(join(agentDir, "pidesktop-skills"));
    expect(paths.dirs[3]!.dir).toBe(resolve(workspace, ".pidesktop-skills"));
    expect(paths.statePath).toBe(join(agentDir, "pidesktop-skill-state.json"));
  });

  it("skips the bundled slot when the app has no bundled skills dir", () => {
    const paths = skillPathsFor(workspace, agentDir);
    expect(paths.dirs).toHaveLength(3);
    expect(paths.dirs.some((source) => source.scope === "bundled")).toBe(false);
  });

  it("keeps the user global dir as the last global source without a workspace", () => {
    // 回归：旧实现无工作区时把 projectDir 顶成 globalDir，全局 skill 被标成「当前项目」。
    const paths = skillPathsFor(undefined, agentDir, bundledDir);
    expect(paths.dirs.map((source) => source.scope)).toEqual(["global", "bundled", "global"]);
    expect(paths.dirs.some((source) => source.scope === "project")).toBe(false);
  });
});

describe("bundled skill assets (repo contract)", () => {
  const repoRoot = resolve(__dirname, "../..");
  const skillsRoot = join(repoRoot, "resources", "skills");
  const bundledSlugs = ["automation", "chatanytime-config", "chatanytime-skill-creator", "computer-use", "drawio", "gallery-app-builder", "gallery-publish", "generative-ui", "humanize-report", "memory-organize", "pidesktop-theme-creator", "web-tasks"];

  it("ships the bundled skill dirs with their runtime assets", () => {
    // 这些路径是发行契约：electron-builder 的 extraResources 把 resources/skills
    // 原样发成 <安装目录>/resources/skills，运行时（skill 扫描 + locateLjqCtrlDir）
    // 与文档都按它定位。改名/搬家必须同步改 main 侧与 SKILL.md。
    for (const slug of bundledSlugs) {
      expect(existsSync(join(skillsRoot, slug, "SKILL.md")), `${slug}/SKILL.md 缺失`).toBe(true);
    }
    // 电脑控制已迁移到零 Python 依赖的原生 C# .NET 4.8 Helper（native/desktop-helper/*.cs -> resources/tools/desktop-helper.exe）
    expect(existsSync(join(repoRoot, "native", "desktop-helper", "Program.cs")), "native/desktop-helper/Program.cs 缺失").toBe(true);
    expect(existsSync(join(repoRoot, "scripts", "build-desktop-helper.mjs")), "scripts/build-desktop-helper.mjs 缺失").toBe(true);
    // 主题创建 skill 的校验器是它的可用性前提（SKILL.md 工作流第 4 步），
    // 跟 ljqCtrl.py 同理：skill 与它依赖的脚本必须同源同包。
    for (const asset of [
      "scripts/check_theme.py",
      "scripts/preview_theme.py",
      "scripts/prepare_theme_assets.py",
      "references/variables.md",
      "references/recipes.md",
      "references/style-archetypes.md",
      "assets/theme-template.css"
    ]) {
      expect(existsSync(join(skillsRoot, "pidesktop-theme-creator", asset)), `pidesktop-theme-creator/${asset} 缺失`).toBe(true);
    }
    expect(existsSync(join(skillsRoot, "generative-ui", "assets", "tailwindcss-browser.js")), "generative-ui/assets/tailwindcss-browser.js 缺失").toBe(true);
    expect(existsSync(join(skillsRoot, "gallery-app-builder", "references", "panel-microapp-template.html")), "gallery-app-builder/references/panel-microapp-template.html 缺失").toBe(true);
    expect(existsSync(join(skillsRoot, "drawio", "scripts", "validate_drawio.mjs")), "drawio/scripts/validate_drawio.mjs 缺失").toBe(true);
    for (const asset of [
      "scripts/check_skill.py",
      "scripts/aggregate_benchmark.py",
      "eval-viewer/generate_review.py",
      "eval-viewer/viewer.html",
      "references/chatanytime-conventions.md",
      "references/schemas.md",
      "assets/skill-template.md",
      "assets/eval_review.html",
      "agents/grader.md",
      "agents/comparator.md",
      "agents/analyzer.md",
      "LICENSE.txt"
    ]) {
      expect(existsSync(join(skillsRoot, "chatanytime-skill-creator", asset)), `chatanytime-skill-creator/${asset} 缺失`).toBe(true);
    }
    // `test/` 下不是 Skill 资产而是自检脚本，不能带第二个 SKILL.md（否则 skill 扫描会多发现一个）
    expect(existsSync(join(skillsRoot, "computer-use", "test", "SKILL.md"))).toBe(false);
  });

  it("keeps bytecode out of the shipped tree (extraResources filter contract)", () => {
    // 安装目录的 resources/skills 是**只读随包分发**的资产：Python 一 import 就会在
    // 旁边生成 __pycache__，所以 package.json 的 extraResources 必须显式过滤掉它，
    // 否则每次打包都会把开发机生成的字节码带进去（历史事故）。这条测试锁住过滤器，
    // 而不是锁住磁盘上有没有 __pycache__（那取决于本机跑没跑过 python）。
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      build: { extraResources: { from: string; filter: string[] }[] };
    };
    const entry = pkg.build.extraResources.find((item) => item.from === "resources/skills");
    expect(entry, "extraResources 里缺 resources/skills 条目").toBeTruthy();
    expect(entry!.filter).toContain("!**/__pycache__/**");
    expect(entry!.filter).toContain("!**/*.pyc");
  });

  it("parses frontmatter of every bundled skill", async () => {
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(skillsRoot, { withFileTypes: true });
    // 只把「含 SKILL.md 的目录」当 skill：computer-use/test 是自检脚本目录，
    // 没有 SKILL.md 也不算 skill（skill 扫描自身就是这么判定的）。
    const slugs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((slug) => existsSync(join(skillsRoot, slug, "SKILL.md")));
    expect(slugs.sort()).toEqual(bundledSlugs);
    for (const slug of slugs) {
      const parsed = parseSkillFrontmatter(readFileSync(join(skillsRoot, slug, "SKILL.md"), "utf8"));
      expect(parsed.name, `${slug} 缺 name`).toBeTruthy();
      expect(parsed.description, `${slug} 缺 description`).toBeTruthy();
    }
  });

  it("discovers the real bundled dir as bundled scope through the source pipeline", async () => {
    const skills = discoverSkills([{ dir: skillsRoot, ...BUNDLED_SKILL_SOURCE }]);
    const bySlug = new Map(skills.map((skill) => [skill.slug, skill]));
    expect([...bySlug.keys()].sort()).toEqual(bundledSlugs);
    expect(bySlug.get("computer-use")?.scope).toBe("bundled");
    expect(bySlug.get("computer-use")?.source).toBe("随应用分发");
    expect(bySlug.get("automation")?.name).toBe("自动化任务");
    expect(bySlug.get("web-tasks")?.name).toBe("网页任务");
    expect(bySlug.get("computer-use")?.name).toBe("电脑控制");
    expect(bySlug.get("chatanytime-config")?.name).toBe("ChatAnyTime 配置");
    expect(bySlug.get("chatanytime-skill-creator")?.name).toBe("ChatAnyTime 技能创建器");
    expect(bySlug.get("gallery-app-builder")?.name).toBe("作品开发");
    expect(bySlug.get("gallery-publish")?.name).toBe("作品发布");
    expect(bySlug.get("drawio")?.name).toBe("draw.io 流程图与架构图");
    expect(bySlug.get("pidesktop-theme-creator")?.name).toBe("pidesktop-theme-creator");
  });

  it("merges empty bundled/global/project dirs without noise", async () => {
    const empty = await mkdtemp(join(tmpdir(), "pi-desktop-empty-"));
    try {
      await mkdir(join(empty, "global"), { recursive: true });
      await writeFile(join(empty, "probe.txt"), "not a skill", "utf8");
      const skills = discoverSkills([
        { dir: join(empty, "global"), ...GLOBAL_SKILL_SOURCE },
        { dir: join(empty, "missing"), ...PROJECT_SKILL_SOURCE },
        { dir: join(empty, "shared"), ...SHARED_SKILL_SOURCE }
      ]);
      expect(skills).toEqual([]);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});

describe("buildRuntimeSkillBody / buildRuntimeSkillPrompt", () => {
  it("steers model to call read tool when hasReadTool is true", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-desktop-skill-read-"));
    try {
      const skillDir = join(dir, "demo-skill");
      await mkdir(skillDir, { recursive: true });
      const filePath = join(skillDir, "SKILL.md");
      await writeFile(filePath, "---\nname: 演示技能\ndescription: 测试\n---\n步骤 1：做 A。", "utf8");
      const discovered = discoverSkills([{ dir, ...GLOBAL_SKILL_SOURCE }]);

      const resolved = buildRuntimeSkillBody(discovered, "演示技能", "帮我执行一下", true);
      expect(resolved.body).toContain(`首先调用 read 工具读取 Skill 文件：${filePath}`);
      expect(resolved.body).not.toContain("<skill_content");
      expect(resolved.body).toContain("帮我执行一下");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("inlines SKILL.md cleanly when hasReadTool is false (Personal Master / read-disabled agents) while keeping display marker clean", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-desktop-skill-inline-"));
    try {
      const skillDir = join(dir, "weekly-report");
      await mkdir(skillDir, { recursive: true });
      const filePath = join(skillDir, "SKILL.md");
      await writeFile(filePath, "---\nname: 周报助手\ndescription: 生成周报\n---\n# 周报模板\n- 本周进展\n- 下周计划", "utf8");
      const discovered = discoverSkills([{ dir, ...GLOBAL_SKILL_SOURCE }]);

      const prompt = buildRuntimeSkillPrompt(discovered, "weekly-report", "整理本周成果", false);
      expect(prompt).toContain("<skill_content");
      expect(prompt).toContain("# 周报模板");
      expect(prompt).toContain('skillName="weekly-report"');
      expect(prompt).toContain("整理本周成果");

      // 聊天气泡展示层只解析 marker，不把 SKILL.md 原文漏给用户界面。
      const display = parseSkillPrompt(prompt);
      expect(display).toEqual({ name: "周报助手", instructions: "整理本周成果" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error if the discovered SKILL.md was removed before inlining", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-desktop-skill-missing-"));
    try {
      const skillDir = join(dir, "vanished");
      await mkdir(skillDir, { recursive: true });
      const filePath = join(skillDir, "SKILL.md");
      await writeFile(filePath, "---\nname: 消失技能\ndescription: 测试\n---\n正文", "utf8");
      const discovered = discoverSkills([{ dir, ...GLOBAL_SKILL_SOURCE }]);
      await rm(filePath, { force: true });

      expect(() => buildRuntimeSkillBody(discovered, "vanished", undefined, false)).toThrow("读取 Skill「消失技能」失败");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("detectSkillMutationScope", () => {
  it("识别 write/edit 落盘到全局或项目 Skill 目录的操作", () => {
    expect(detectSkillMutationScope("write", { path: join(agentDir, "pidesktop-skills", "my-skill", "SKILL.md") }, workspace, agentDir)).toBe("global");
    expect(detectSkillMutationScope("edit", { path: ".pidesktop-skills/my-skill/SKILL.md" }, workspace, agentDir)).toBe("project");
    expect(detectSkillMutationScope("write", { path: join(workspace, ".pidesktop-skills", "my-skill", "scripts", "run.py") }, workspace, agentDir)).toBe("project");
    expect(detectSkillMutationScope("write", { path: join(workspace, "README.md") }, workspace, agentDir)).toBeUndefined();
    expect(detectSkillMutationScope("read", { path: ".pidesktop-skills/my-skill/SKILL.md" }, workspace, agentDir)).toBeUndefined();
  });
});

function makeSummary(id: string, name: string, scope: SkillSummary["scope"], workspacePath?: string): SkillSummary {
  return {
    id,
    slug: name,
    name,
    description: `${name} 说明`,
    source: scope === "project" ? "当前项目" : "用户资源",
    scope,
    ...(workspacePath ? { workspacePath } : {}),
    defaultEnabled: true,
    enabled: true,
    toggleable: true,
    disableModelInvocation: false
  };
}

describe("resolveSkillsForWorkspace", () => {
  it("优先按助手绑定工作区加载项目级 Skill，复用缓存并在异常时回落到总控主目录", () => {
    const homeDir = join(tmpdir(), "pi-personal-home");
    const repoA = join(tmpdir(), "pi-repo-a");
    const brokenRepo = join(tmpdir(), "pi-repo-broken");
    const homeSkill = makeSummary("skill:global", "全局技能", "global");
    const repoASkill = makeSummary("skill:ca-release", "CA 发版", "project");

    const loader = vi.fn((dir: string): readonly SkillSummary[] => {
      if (resolve(dir) === resolve(homeDir)) return [homeSkill];
      if (resolve(dir) === resolve(repoA)) return [homeSkill, repoASkill];
      throw new Error("boom");
    });
    const cache = new Map<string, readonly SkillSummary[]>();

    // 未绑定目录 → 用 homeDir
    expect(resolveSkillsForWorkspace(undefined, homeDir, loader, cache)).toEqual([homeSkill]);
    // 绑定到 repoA → 看见 repoA 的项目级 Skill
    expect(resolveSkillsForWorkspace(repoA, homeDir, loader, cache)).toEqual([homeSkill, repoASkill]);
    // 同目录再次查询命中缓存，不重复加载
    expect(resolveSkillsForWorkspace(repoA, homeDir, loader, cache)).toEqual([homeSkill, repoASkill]);
    expect(loader).toHaveBeenCalledTimes(2);
    // 绑定目录加载失败 → 安全回落到 homeDir 基线
    expect(resolveSkillsForWorkspace(brokenRepo, homeDir, loader, cache)).toEqual([homeSkill]);
  });
});

describe("collectAllKnownSkills", () => {
  it("汇总当前工作区技能与其它已知工作区的项目级 Skill，去重并标记 workspacePath", () => {
    const activeWs = join(tmpdir(), "pi-ws-home");
    const repoPi = join(tmpdir(), "pi-ws-pidesktop");
    const emptyWs = join(tmpdir(), "pi-ws-empty");
    const globalSkill = makeSummary("skill:global", "全局技能", "global");
    const activeProj = makeSummary("skill:home-proj", "主目录项目技能", "project");
    const piRelease = makeSummary("skill:ca-release", "CA 发版", "project");
    const piIssue = makeSummary("skill:issue-watch", "GitHub Issue 值守", "project");

    const loader = vi.fn((ws: string): readonly SkillSummary[] => {
      if (resolve(ws) === resolve(repoPi)) return [globalSkill, piRelease, piIssue];
      return [];
    });
    const hasDir = vi.fn((ws: string) => resolve(ws) === resolve(repoPi));

    const all = collectAllKnownSkills(
      [globalSkill, activeProj],
      activeWs,
      [activeWs, repoPi, repoPi, emptyWs, undefined],
      loader,
      hasDir
    );

    // 不扫描没有 .pidesktop-skills 的目录，也不重复扫描已见目录
    expect(loader).toHaveBeenCalledTimes(1);
    expect(all.map((s) => s.id)).toEqual(["skill:global", "skill:home-proj", "skill:ca-release", "skill:issue-watch"]);
    expect(all.find((s) => s.id === "skill:home-proj")?.workspacePath).toBe(resolve(activeWs));
    expect(all.find((s) => s.id === "skill:ca-release")?.workspacePath).toBe(resolve(repoPi));
    expect(all.find((s) => s.id === "skill:issue-watch")?.workspacePath).toBe(resolve(repoPi));
  });
});

describe("computer-use skill linkage (activeSkillsFor / findActiveComputerSkill)", () => {
  const webSkill: SkillSummary = { ...makeSummary("skill:web", "网页任务", "global"), slug: "web-tasks", filePath: "/skills/web-tasks/SKILL.md" };
  const cuSkill: SkillSummary = { ...makeSummary("skill:cu", "电脑控制", "global"), slug: "computer-use", filePath: "/skills/computer-use/SKILL.md" };

  it("omits computer-use from static prompt skills when includeComputerSkill is false while preserving it for linkage lookup", () => {
    const staticList = activeSkillsFor([webSkill, cuSkill], undefined, { includeComputerSkill: false });
    expect(staticList.map((s) => s.slug)).toEqual(["web-tasks"]);
    expect(findActiveComputerSkill([webSkill, cuSkill], undefined)?.filePath).toBe("/skills/computer-use/SKILL.md");
  });

  it("respects global disable and per-agent skillOverrides when resolving the linked computer-use skill", () => {
    expect(findActiveComputerSkill([{ ...cuSkill, enabled: false }], undefined)).toBeUndefined();
    expect(findActiveComputerSkill([cuSkill], { skillOverrides: { "skill:cu": false } } as never)).toBeUndefined();
  });
});
