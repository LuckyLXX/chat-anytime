import { describe, expect, it } from "vitest";
import type { MemoryEntry } from "./memory.js";
import { analyzeMemoryHealth } from "./memory-health.js";

function makeEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  const now = Date.UTC(2026, 10, 29);
  return {
    id: overrides.id ?? "mem_0001",
    scope: overrides.scope ?? "project",
    agentId: overrides.agentId ?? "",
    kind: overrides.kind ?? "fact",
    title: overrides.title ?? "测试记忆标题",
    body: overrides.body ?? "测试记忆正文细节。",
    evidence: overrides.evidence ?? "测试依据",
    anchors: overrides.anchors ?? [],
    keywords: overrides.keywords ?? [],
    pinned: overrides.pinned ?? false,
    status: overrides.status ?? "active",
    useCount: overrides.useCount ?? 1,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    library: overrides.library ?? "project",
    ...overrides
  };
}

describe("analyzeMemoryHealth (v5)", () => {
  const now = Date.UTC(2026, 10, 29);

  it("reports healthy library with zero issues", () => {
    const entries = [
      makeEntry({ id: "mem_1", kind: "decision", title: "SQLite 选用内置 node:sqlite", pinned: true, anchors: ["src/main/memory-store.ts"] }),
      makeEntry({ id: "mem_2", kind: "pitfall", title: "Windows spawn cmd.exe 禁止正斜杠", anchors: ["src/main/index.ts"] })
    ];
    const health = analyzeMemoryHealth(entries, {
      indexChars: 300,
      indexBudget: 1400,
      now,
      anchorExists: () => true
    });
    expect(health.active).toBe(2);
    expect(health.pinned).toBe(1);
    expect(health.issues).toHaveLength(0);
    expect(health.duplicates).toHaveLength(0);
  });

  it("detects missing code anchors as warn issues", () => {
    const entries = [
      makeEntry({ id: "mem_a", title: "旧分节器边界", anchors: ["src/main/memory-sections.ts"] })
    ];
    const health = analyzeMemoryHealth(entries, {
      indexChars: 120,
      indexBudget: 1400,
      now,
      anchorExists: (anchor) => anchor !== "src/main/memory-sections.ts"
    });
    expect(health.issues.some((issue) => issue.kind === "missing-anchor" && issue.severity === "warn" && issue.entryId === "mem_a")).toBe(true);
  });

  it("detects unused entries older than 60 days, duplicates, and budget pressure", () => {
    const oldTs = now - 75 * 86_400_000;
    const entries = [
      makeEntry({ id: "mem_old", title: "某个冷门历史参数", useCount: 0, createdAt: oldTs, updatedAt: oldTs }),
      makeEntry({ id: "mem_d1", title: "SSH 保持连接 keepalive 15 秒配置", keywords: ["ssh", "keepalive"] }),
      makeEntry({ id: "mem_d2", title: "SSH 连接保活 keepalive 15 秒", keywords: ["ssh", "keepalive"] })
    ];
    const health = analyzeMemoryHealth(entries, {
      indexChars: 1350,
      indexBudget: 1400,
      now
    });
    expect(health.issues.some((issue) => issue.kind === "index-pressure")).toBe(true);
    expect(health.issues.some((issue) => issue.kind === "unused" && issue.entryId === "mem_old")).toBe(true);
    expect(health.issues.some((issue) => issue.kind === "duplicate")).toBe(true);
    expect(health.duplicates).toHaveLength(1);
  });

  it("ignores archived and superseded entries in active health warnings", () => {
    const oldTs = now - 120 * 86_400_000;
    const entries = [
      makeEntry({ id: "mem_arch", status: "archived", useCount: 0, createdAt: oldTs, anchors: ["missing.ts"] }),
      makeEntry({ id: "mem_sup", status: "superseded", supersededBy: "mem_new", useCount: 0, createdAt: oldTs })
    ];
    const health = analyzeMemoryHealth(entries, {
      indexChars: 50,
      indexBudget: 1400,
      now,
      anchorExists: () => false
    });
    expect(health.active).toBe(0);
    expect(health.archived).toBe(1);
    expect(health.superseded).toBe(1);
    expect(health.issues).toHaveLength(0);
  });

  it("flags code implementation detail / file inventory noise while sparing preferences, workflows, and decisions with rejected alternatives", () => {
    const entries = [
      makeEntry({
        id: "mem_code_inv",
        kind: "fact",
        title: "设置页模块结构与文件清单",
        body: "修改了以下文件：src/main/a.ts、src/main/b.ts、src/renderer/src/c.tsx、src/shared/d.ts，内部通过 foo() 调用了 bar()。"
      }),
      makeEntry({
        id: "mem_changelog",
        kind: "fact",
        title: "本次改动记录",
        body: "本轮已完成按钮样式微调与日志补齐。"
      }),
      makeEntry({
        id: "mem_pref",
        kind: "preference",
        title: "代码风格偏好",
        body: "修改了以下文件这类报告一律用简洁中文，不要列文件清单。"
      }),
      makeEntry({
        id: "mem_decision",
        kind: "decision",
        title: "模块结构采用单仓多进程边界",
        body: "主进程与 utility 进程通过 IPC 通信，避免 Electron 绑定污染。",
        rejected: "同进程混跑会导致 Pi SDK 阻塞 UI 线程。"
      }),
      makeEntry({
        id: "mem_pitfall",
        kind: "pitfall",
        title: "Windows 路径大小写坑",
        body: "在 src/main/a.ts、src/main/b.ts、src/main/c.ts、src/main/d.ts 混用盘符大小写会导致缓存失配。"
      })
    ];
    const health = analyzeMemoryHealth(entries, { indexChars: 300, indexBudget: 1400, now });
    const suspects = health.issues.filter((issue) => issue.kind === "code-detail-suspect").map((issue) => issue.entryId);
    expect(suspects).toEqual(["mem_code_inv", "mem_changelog"]);
  });
});
