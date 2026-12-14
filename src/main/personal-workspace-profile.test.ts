import { closeSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearWorkspaceProfileCache,
  probeWorkspaceProfile,
  renderCompactWorkspaceProfile,
  renderWorkspaceProfile
} from "./personal-workspace-profile.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pidesktop-profile-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearWorkspaceProfileCache();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("personal-workspace-profile", () => {
  it("detects Node / Electron+React+monorepo / Python / Rust / Go / Java / HarmonyOS / .NET stacks and leads", () => {
    // 1) Plain Node
    const nodeDir = makeTempDir();
    writeFileSync(join(nodeDir, "package.json"), JSON.stringify({ name: "cli-tool", description: "命令行构建辅助工具" }), "utf8");
    const nodeProfile = probeWorkspaceProfile(nodeDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(nodeProfile.kind).toBe("code");
    expect(nodeProfile.stack).toEqual(["Node"]);
    expect(nodeProfile.lead).toBe("命令行构建辅助工具");

    // 2) Electron + React + monorepo
    const electronDir = makeTempDir();
    writeFileSync(
      join(electronDir, "package.json"),
      JSON.stringify({
        name: "desktop-app",
        description: "多智能体桌面客户端",
        workspaces: ["packages/*"],
        dependencies: { react: "^19.0.0" },
        devDependencies: { electron: "^35.0.0", vite: "^6.0.0" }
      }),
      "utf8"
    );
    const electronProfile = probeWorkspaceProfile(electronDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(electronProfile.kind).toBe("code");
    expect(electronProfile.stack).toEqual(["Electron", "React", "monorepo"]);
    expect(renderWorkspaceProfile(electronProfile)).toContain("Electron+React·monorepo｜多智能体桌面客户端");

    // 3) Python
    const pyDir = makeTempDir();
    writeFileSync(
      join(pyDir, "pyproject.toml"),
      `[project]\nname = "risk-engine"\ndescription = "实时风控特征评分服务"\n`,
      "utf8"
    );
    const pyProfile = probeWorkspaceProfile(pyDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(pyProfile.kind).toBe("code");
    expect(pyProfile.stack).toEqual(["Python"]);
    expect(pyProfile.lead).toBe("实时风控特征评分服务");

    // 4) Rust
    const rustDir = makeTempDir();
    writeFileSync(
      join(rustDir, "Cargo.toml"),
      `[package]\nname = "fast-grep"\nversion = "0.1.0"\ndescription = "高性能日志检索核心"\n`,
      "utf8"
    );
    const rustProfile = probeWorkspaceProfile(rustDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(rustProfile.kind).toBe("code");
    expect(rustProfile.stack).toEqual(["Rust"]);
    expect(rustProfile.lead).toBe("高性能日志检索核心");

    // 5) Go (+ README fallback lead)
    const goDir = makeTempDir();
    writeFileSync(join(goDir, "go.mod"), "module example.com/gateway\n\ngo 1.23\n", "utf8");
    writeFileSync(
      join(goDir, "README.md"),
      "# Gateway\n\n[![CI](https://example.com/badge.svg)](https://example.com)\n\n高并发 API 网关与流量转发服务。\n",
      "utf8"
    );
    const goProfile = probeWorkspaceProfile(goDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(goProfile.kind).toBe("code");
    expect(goProfile.stack).toEqual(["Go"]);
    expect(goProfile.lead).toBe("高并发 API 网关与流量转发服务。");

    // 6) Java/Kotlin
    const javaDir = makeTempDir();
    writeFileSync(
      join(javaDir, "pom.xml"),
      `<project><artifactId>pay-core</artifactId><description>核心清结算交易微服务</description></project>`,
      "utf8"
    );
    const javaProfile = probeWorkspaceProfile(javaDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(javaProfile.kind).toBe("code");
    expect(javaProfile.stack).toEqual(["Java/Kotlin"]);
    expect(javaProfile.lead).toBe("核心清结算交易微服务");

    // 7) HarmonyOS
    const hmDir = makeTempDir();
    writeFileSync(
      join(hmDir, "oh-package.json5"),
      `{\n  "name": "bank-entry",\n  "description": "鸿蒙原生客户端主入口模块"\n}\n`,
      "utf8"
    );
    const hmProfile = probeWorkspaceProfile(hmDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(hmProfile.kind).toBe("code");
    expect(hmProfile.stack).toEqual(["HarmonyOS"]);
    expect(hmProfile.lead).toBe("鸿蒙原生客户端主入口模块");

    // 8) .NET
    const dotnetDir = makeTempDir();
    writeFileSync(join(dotnetDir, "Ledger.sln"), "Microsoft Visual Studio Solution File\n", "utf8");
    const dotnetProfile = probeWorkspaceProfile(dotnetDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(dotnetProfile.kind).toBe("code");
    expect(dotnetProfile.stack).toEqual([".NET"]);
  });

  it("prioritizes AGENTS.md lead over package.json and extracts hard constraint rule", () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "app", description: "package里的通用描述" }),
      "utf8"
    );
    writeFileSync(
      join(dir, "AGENTS.md"),
      [
        "# 仓库规范",
        "",
        "> 本仓库是个人多智能体桌面总控客户端，基于 Pi 运行时构建。",
        "",
        "## 纪律",
        "- 代码风格遵循 ESLint。",
        "- 交付前必须保证 npm test 与 npm run build 全绿。"
      ].join("\n"),
      "utf8"
    );

    const profile = probeWorkspaceProfile(dir, {
      bypassCache: true,
      peekMemoryTitles: () => ["浏览器自动化", "SSH 连接"]
    });
    expect(profile.lead).toContain("个人多智能体桌面总控客户端");
    expect(profile.lead).not.toContain("package里的通用描述");
    expect(profile.rule).toContain("交付前必须保证 npm test");
    expect(profile.memoryTitles).toEqual(["浏览器自动化", "SSH 连接"]);

    const rendered = renderWorkspaceProfile(profile)!;
    expect(rendered).toContain("Node｜");
    expect(rendered).toContain("约束:交付前必须保证");
    expect(rendered).toContain("记忆:浏览器自动化/SSH 连接");
    expect(rendered.length).toBeLessThanOrEqual(200);
  });

  it("classifies manifest-less directories by file extensions (docs vs assets vs unknown)", () => {
    const docsDir = makeTempDir();
    mkdirSync(join(docsDir, "notes"));
    writeFileSync(join(docsDir, "README.md"), "# 架构知识库\n\n沉淀各系统技术方案与评审纪要。\n", "utf8");
    writeFileSync(join(docsDir, "notes", "design.md"), "# Design", "utf8");
    writeFileSync(join(docsDir, "notes", "spec.txt"), "Spec", "utf8");
    const docsProfile = probeWorkspaceProfile(docsDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(docsProfile.kind).toBe("docs");
    expect(docsProfile.stack).toEqual(["文档库"]);
    expect(docsProfile.lead).toContain("沉淀各系统技术方案");

    const assetsDir = makeTempDir();
    mkdirSync(join(assetsDir, "icons"));
    writeFileSync(join(assetsDir, "banner.png"), "png", "utf8");
    writeFileSync(join(assetsDir, "flow.drawio"), "<mxfile/>", "utf8");
    writeFileSync(join(assetsDir, "icons", "logo.svg"), "<svg/>", "utf8");
    const assetsProfile = probeWorkspaceProfile(assetsDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(assetsProfile.kind).toBe("assets");
    expect(assetsProfile.stack).toEqual(["素材库"]);

    const unknownDir = makeTempDir();
    writeFileSync(join(unknownDir, "data.bin"), "123", "utf8");
    const unknownProfile = probeWorkspaceProfile(unknownDir, { bypassCache: true, peekMemoryTitles: () => [] });
    expect(unknownProfile.kind).toBe("unknown");
    expect(unknownProfile.stack).toEqual([]);
  });

  it("uses fingerprint + TTL cache: skips content reads after TTL when unchanged, re-probes on mtime change", () => {
    const dir = makeTempDir();
    const pkgPath = join(dir, "package.json");
    writeFileSync(pkgPath, JSON.stringify({ name: "demo", description: "初版描述" }), "utf8");

    const readSpy = vi.fn((filePath: string, maxBytes: number): string | undefined => {
      let fd: number | undefined;
      try {
        fd = openSync(filePath, "r");
        const buf = Buffer.alloc(maxBytes);
        const bytes = readSync(fd, buf, 0, maxBytes, 0);
        return bytes > 0 ? buf.toString("utf8", 0, bytes) : undefined;
      } catch {
        return undefined;
      } finally {
        if (fd !== undefined) {
          try { closeSync(fd); } catch { /* ignore */ }
        }
      }
    });

    const t0 = 1_700_000_000_000;
    const p1 = probeWorkspaceProfile(dir, { now: t0, ttlMs: 1_000, fs: { readPrefixUtf8: readSpy }, peekMemoryTitles: () => [] });
    expect(p1.lead).toBe("初版描述");
    const initialReads = readSpy.mock.calls.length;
    expect(initialReads).toBeGreaterThan(0);

    // Within TTL: zero reads
    const p2 = probeWorkspaceProfile(dir, { now: t0 + 500, ttlMs: 1_000, fs: { readPrefixUtf8: readSpy }, peekMemoryTitles: () => [] });
    expect(p2.lead).toBe("初版描述");
    expect(readSpy.mock.calls.length).toBe(initialReads);

    // Past TTL, unchanged file: stat matches fingerprint -> zero content reads!
    const p3 = probeWorkspaceProfile(dir, { now: t0 + 2_000, ttlMs: 1_000, fs: { readPrefixUtf8: readSpy }, peekMemoryTitles: () => [] });
    expect(p3.lead).toBe("初版描述");
    expect(readSpy.mock.calls.length).toBe(initialReads);

    // Modify file content + advance mtime -> past TTL re-reads content!
    writeFileSync(pkgPath, JSON.stringify({ name: "demo", description: "更新后的项目描述" }), "utf8");
    const futureSec = Math.floor(Date.now() / 1000) + 10;
    utimesSync(pkgPath, futureSec, futureSec);
    const p4 = probeWorkspaceProfile(dir, { now: t0 + 4_000, ttlMs: 1_000, fs: { readPrefixUtf8: readSpy }, peekMemoryTitles: () => [] });
    expect(p4.lead).toBe("更新后的项目描述");
    expect(readSpy.mock.calls.length).toBeGreaterThan(initialReads);
  });

  it("enforces render length <= 200 chars and probes 30 workspaces quickly", () => {
    const rendered = renderWorkspaceProfile({
      stack: ["Electron", "React", "monorepo"],
      kind: "code",
      lead: "这是一个非常非常长的项目介绍句子用来测试超过限制后的截断行为是否严格遵守两百字上限要求继续补充更多内容",
      rule: "交付前必须执行完整的单元测试集成测试以及构建检查绝不允许跳过任何门禁项",
      memoryTitles: ["记忆主题一很长很长很长", "记忆主题二很长很长很长", "记忆主题三很长很长很长"]
    });
    expect(rendered).toBeDefined();
    expect(rendered!.length).toBeLessThanOrEqual(200);

    const compact = renderCompactWorkspaceProfile({
      stack: ["Electron", "React", "monorepo"],
      kind: "code",
      lead: "这是一个非常非常长的项目介绍句子用来测试精简视图渲染长度",
      memoryTitles: ["记忆一"]
    });
    expect(compact).toBeDefined();
    expect(compact!.length).toBeLessThanOrEqual(42);
    expect(compact).not.toContain("记忆一");

    // 30 workspaces cold probe performance sanity check
    const dirs: string[] = [];
    for (let i = 0; i < 30; i += 1) {
      const d = makeTempDir(`pidesktop-perf-${i}-`);
      writeFileSync(join(d, "package.json"), JSON.stringify({ name: `svc-${i}`, description: `服务 ${i}` }), "utf8");
      dirs.push(d);
    }
    const start = performance.now();
    for (const d of dirs) {
      probeWorkspaceProfile(d, { bypassCache: true, peekMemoryTitles: () => [] });
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(1_500);
  });
});
