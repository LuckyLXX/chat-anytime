import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 跨模块架构、进程边界、安全与打包不变量回归网。
 *
 * 将原本写在 AGENTS.md §1–§9 与 §11 中的可机械校验规则转化为确定性测试，
 * 避免依赖智能体通读冗长文档才能守住红线。
 */
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../..");
const read = (rel: string): string => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n?/gu, "\n");

function walkSourceFiles(relDir: string, exts = /\.(?:ts|tsx)$/u): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (exts.test(entry.name) && !entry.name.includes(".test.")) out.push(full);
    }
  };
  visit(join(repoRoot, relDir));
  return out;
}

function extractImports(source: string): string[] {
  const stripped = stripComments(source);
  return [
    ...[...stripped.matchAll(/\bfrom\s+["']([^"']+)["']/gu)].map((m) => m[1]!),
    ...[...stripped.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu)].map((m) => m[1]!)
  ];
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
}

describe("§1 分层与进程边界（导入图守卫）", () => {
  it("渲染端禁止导入 src/main、electron 或 @earendil-works/*", () => {
    const violations: string[] = [];
    for (const file of walkSourceFiles("src/renderer/src")) {
      for (const imp of extractImports(readFileSync(file, "utf8"))) {
        if (/(?:^|\/)main\//u.test(imp) || imp === "electron" || imp.startsWith("@earendil-works/")) {
          violations.push(`${relative(repoRoot, file)} -> ${imp}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("shared 层禁止反向依赖 main、renderer 或 electron", () => {
    const violations: string[] = [];
    for (const file of walkSourceFiles("src/shared")) {
      for (const imp of extractImports(readFileSync(file, "utf8"))) {
        if (/(?:^|\/)(?:main|renderer)\//u.test(imp) || imp === "electron") {
          violations.push(`${relative(repoRoot, file)} -> ${imp}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("主进程 index.ts 绝不直接运行 Pi SDK 或导入 pi-runtime", () => {
    const imps = extractImports(read("src/main/index.ts"));
    const forbidden = imps.filter((imp) => imp.startsWith("@earendil-works/") || imp.includes("pi-runtime"));
    expect(forbidden).toEqual([]);
  });

  it("能力簇构建器 src/main/runtime-*.ts 保持纯构建器边界，不反向依赖 pi-runtime / index / electron", () => {
    const violations: string[] = [];
    for (const file of walkSourceFiles("src/main")) {
      const rel = relative(repoRoot, file).replace(/\\/gu, "/");
      if (!/^src\/main\/runtime-[^/]+\.ts$/u.test(rel)) continue;
      for (const imp of extractImports(readFileSync(file, "utf8"))) {
        if (imp.includes("pi-runtime") || imp === "./index.js" || imp === "./index" || imp === "electron") {
          violations.push(`${rel} -> ${imp}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("pi-runtime 禁用第三方 Pi 扩展（noExtensions: true）", () => {
    const runtime = stripComments(read("src/main/pi-runtime.ts"));
    expect(runtime).toContain("noExtensions: true");
  });
});

describe("§2–§3 持久化、回合终态与快照基线", () => {
  it("主进程设置落盘走分层脏标记 settings-store.ts", () => {
    const index = read("src/main/index.ts");
    expect(index).toContain('from "./settings-store.js"');
    expect(index).toContain("persistSettings().schedule(diffSettings(");
  });

  it("pi-runtime 只能在 setTerminalRunStatus 内部向会话记录写终态 completedAt / runStatus", () => {
    const runtime = read("src/main/pi-runtime.ts");
    const fnStart = runtime.indexOf("function setTerminalRunStatus(");
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = runtime.indexOf("\n}\n", fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const outside = stripComments(runtime.slice(0, fnStart) + "\n" + runtime.slice(fnEnd));
    const badCompleted = [...outside.matchAll(/\brecord\.completedAt\s*=/gu)];
    const badStatus = [...outside.matchAll(/\brecord\.runStatus\s*=\s*"(?:completed|failed|aborted)"/gu)];
    expect(badCompleted).toHaveLength(0);
    expect(badStatus).toHaveLength(0);
  });

  it("三进程快照基线缓存统一复用 src/shared/session-baseline-cache", () => {
    expect(read("src/main/snapshot-emit.ts")).toContain("../shared/session-baseline-cache");
    expect(read("src/main/snapshot-baselines.ts")).toContain("../shared/session-baseline-cache");
    expect(read("src/renderer/src/store.ts")).toContain("../../shared/session-baseline-cache");
  });
});

describe("§4–§8 工具接口、代码高亮、安全与单 Composer 不变量", () => {
  it("所有注册到 Pi 的工具名均符合 OpenAI 兼容端点正则 ^[a-zA-Z0-9_-]+$", () => {
    const bad: string[] = [];
    for (const file of walkSourceFiles("src/main")) {
      const txt = stripComments(readFileSync(file, "utf8"));
      if (!/(?:ToolDefinition|customTools|execute\()/u.test(txt)) continue;
      for (const m of txt.matchAll(/\bname:\s*"([^"]+)"/gu)) {
        const name = m[1]!;
        // 仅检查类标识符形态的工具定义名（排除中文显示名或空格文案）
        if (/^[a-z][a-z0-9_.:-]+$/u.test(name) && !/^[a-zA-Z0-9_-]+$/u.test(name)) {
          bad.push(`${relative(repoRoot, file)}: ${name}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("渲染端禁止调用 highlightAuto（零误判优先）", () => {
    const hits: string[] = [];
    for (const file of walkSourceFiles("src/renderer/src")) {
      const code = stripComments(readFileSync(file, "utf8"));
      if (/\bhighlightAuto\s*\(/u.test(code)) hits.push(relative(repoRoot, file));
    }
    expect(hits).toEqual([]);
  });

  it("单 Composer 约束：全渲染端只有 ConversationPane.tsx 渲染 data-pane=\"composer\"", () => {
    const owners: string[] = [];
    for (const file of walkSourceFiles("src/renderer/src")) {
      if (readFileSync(file, "utf8").includes('data-pane="composer"')) {
        owners.push(relative(repoRoot, file).replace(/\\/gu, "/"));
      }
    }
    expect(owners).toEqual(["src/renderer/src/ConversationPane.tsx"]);
  });

  it("Electron BrowserWindow 保持 contextIsolation/sandbox 且绝不硬编码 webSecurity: false", () => {
    const index = stripComments(read("src/main/index.ts"));
    expect(index).not.toMatch(/webSecurity\s*:\s*false/u);
    expect(index).not.toMatch(/nodeIntegration\s*:\s*true/u);
    expect(index).not.toMatch(/contextIsolation\s*:\s*false/u);
  });

  it("Pi cacheWarming 强制关闭（SettingsManager.create 必经 withCacheWarmingOff）", () => {
    const runtime = stripComments(read("src/main/pi-runtime.ts"));
    expect(runtime).toContain("withCacheWarmingOff(SettingsManager.create(");
  });

  it("运行时与主进程统一接入系统代理 fetch（自动跟随 Clash/OS 系统代理）", () => {
    const runtime = stripComments(read("src/main/pi-runtime.ts"));
    expect(runtime).toContain("installSystemProxyFetch()");

    const mainIndex = stripComments(read("src/main/index.ts"));
    const readyIdx = mainIndex.indexOf("app.whenReady().then(");
    const installIdx = mainIndex.indexOf("installSystemProxyFetch()");
    expect(readyIdx).toBeGreaterThan(-1);
    expect(installIdx).toBeGreaterThan(readyIdx);
  });

  it("MCP 销毁顺序：每次 session.dispose() 前必先 unregisterAll()，且桥接默认禁 codemode", () => {
    const runtime = stripComments(read("src/main/pi-runtime.ts"));
    const unregisterIdx = runtime.indexOf("record.mcpBridgeControl?.unregisterAll();");
    const disposeIdx = runtime.indexOf("record.session.dispose();");
    expect(unregisterIdx).toBeGreaterThan(-1);
    expect(disposeIdx).toBeGreaterThan(unregisterIdx);

    const bridge = stripComments(read("src/main/mcp-bridge.ts"));
    expect(bridge).toContain("autoEnableCodemode: false");
    expect(bridge).toContain("errors: []");
  });

  it("SSH 客户端显式开启 TCP_NODELAY（setNoDelay(true)），shellKill 绝不升级为 session.abort", () => {
    expect(stripComments(read("src/main/ssh-connections.ts"))).toContain("setNoDelay?.(true)");
    const shellKill = stripComments(read("src/main/runtime-shell-kill.ts"));
    expect(shellKill).toContain("controller.abort()");
    expect(shellKill).not.toContain("session.abort");
  });

  it("Webhook 入站串行入队、静默分诊与主线隔离、并把运行时结果回写投递记录", () => {
    const runtime = stripComments(read("src/main/pi-runtime.ts"));
    expect(runtime).toContain("await handleIncomingWebhookEvent(command.rule, command.event)");
    expect(runtime).not.toContain("void handleIncomingWebhookEvent(");
    expect(runtime).toContain("isPersonalMainCandidate(");
    expect(runtime).toContain("record.session.isCompacting");
    expect(runtime).toContain("pumpPendingWebhookDispatches()");
    expect(runtime).toContain('"webhook.delivery.outcome"');

    const mainIndex = stripComments(read("src/main/index.ts"));
    expect(mainIndex).toContain('message.type === "webhook.delivery.outcome"');
    expect(mainIndex).toContain("webhookGateway?.updateDeliveryOutcome(");
  });

  it("钩子桌面通知点击保活并经 session.focus / session.focused 跳回目标会话，且总控后台任务链路抑制重复通知", () => {
    const mainIndex = stripComments(read("src/main/index.ts"));
    expect(mainIndex).toContain("activeHookNotifications.add(notification)");
    expect(mainIndex).toContain('type: "session.focus"');

    const runtime = stripComments(read("src/main/pi-runtime.ts"));
    expect(runtime).toContain('case "session.focus":');
    expect(runtime).toContain('type: "session.focused"');
    expect(runtime).toContain("suppressNotify:");
    expect(runtime).toContain("hookNotifySuppressedReason");
    expect(runtime).toContain("personalDispatchedInTurn");

    const store = stripComments(read("src/renderer/src/store.ts"));
    expect(store).toContain('case "session.focused":');
    expect(store).toContain("sessionFocusSignal");

    const app = stripComments(read("src/renderer/src/App.tsx"));
    expect(app).toContain("sessionFocusSignal");
  });
});

describe("§9 & §11 版本同步与内置 Skill 三处一致性", () => {
  it("@earendil-works/* 依赖与 overrides 同版本锁步，并与 package-lock.json 一致", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies: Record<string, string>;
      overrides?: Record<string, string>;
    };
    const lock = JSON.parse(read("package-lock.json")) as {
      packages: Record<string, { version?: string }>;
    };

    const declared = new Map<string, string>();
    for (const [name, version] of Object.entries({ ...pkg.dependencies, ...(pkg.overrides ?? {}) })) {
      if (name.startsWith("@earendil-works/")) declared.set(name, version);
    }
    expect(declared.size).toBeGreaterThanOrEqual(4);
    const uniqueDeclared = new Set(declared.values());
    expect([...uniqueDeclared], `@earendil-works/* 声明版本不一致：${JSON.stringify([...declared])}`).toHaveLength(1);
    const expectedVersion = [...uniqueDeclared][0]!;

    const mismatchedLock: string[] = [];
    for (const [pkgPath, meta] of Object.entries(lock.packages)) {
      const m = /node_modules\/(@earendil-works\/[^/]+)$/u.exec(pkgPath);
      if (!m) continue;
      if (meta.version !== expectedVersion) mismatchedLock.push(`${pkgPath}=${meta.version} (expected ${expectedVersion})`);
    }
    expect(mismatchedLock).toEqual([]);
  });

  it("内置 Skill 目录、runtime-skills.test.ts bundledSlugs 与 verify-package.cjs REQUIRED_SKILLS 三处同步", () => {
    const skillsDir = join(repoRoot, "resources/skills");
    const diskSlugs = readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(skillsDir, d.name, "SKILL.md")))
      .map((d) => d.name)
      .sort();

    const runtimeSkillsTest = read("src/main/runtime-skills.test.ts");
    const slugsMatch = /const bundledSlugs = \[([^\]]+)\]/u.exec(runtimeSkillsTest);
    expect(slugsMatch).not.toBeNull();
    const testSlugs = [...slugsMatch![1]!.matchAll(/"([a-z0-9-]+)"/gu)].map((m) => m[1]!).sort();

    const verifyPkg = read(".github/scripts/verify-package.cjs");
    const reqMatch = /const REQUIRED_SKILLS = \[([^\]]+)\]/u.exec(verifyPkg);
    expect(reqMatch).not.toBeNull();
    const verifySlugs = [...new Set([...reqMatch![1]!.matchAll(/'([a-z0-9-]+)\/SKILL\.md'/gu)].map((m) => m[1]!))].sort();

    expect(testSlugs).toEqual(diskSlugs);
    expect(verifySlugs).toEqual(diskSlugs);
  });

  it("NSIS 一键快装配置合法（oneClick: true 不得与 allowToChangeInstallationDirectory 同开）", () => {
    const pkg = JSON.parse(read("package.json")) as {
      build?: { nsis?: { oneClick?: boolean; allowToChangeInstallationDirectory?: boolean; runAfterFinish?: boolean } };
    };
    const nsis = pkg.build?.nsis;
    expect(nsis?.oneClick).toBe(true);
    expect(nsis?.allowToChangeInstallationDirectory).not.toBe(true);
    expect(nsis?.runAfterFinish).not.toBe(false);
  });

  it("AGENTS.md 保持精简上限（<= 4 KB），防止再次膨胀为文档坟场", () => {
    const bytes = Buffer.byteLength(read("AGENTS.md"), "utf8");
    expect(bytes, `AGENTS.md 当前 ${bytes} 字节，超出 4096 字节精简预算`).toBeLessThanOrEqual(4096);
  });
});
