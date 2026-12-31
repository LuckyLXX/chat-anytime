import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryStore, type MemoryStore } from "./memory-store.js";
import {
  extractPreCompactionMemoryCandidates,
  flushPreCompactionMemories,
  personalAutonomyStatePath,
  personalDreamUndoPath,
  readDreamUndoSummary,
  readPersonalAutonomyState,
  runIdleMemoryDream,
  undoLastMemoryDream,
  writePersonalAutonomyState
} from "./personal-autonomy.js";

const tempDirs: string[] = [];
const openStores: MemoryStore[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-autonomy-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (openStores.length > 0) openStores.pop()!.close();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("personal-autonomy (P3.4)", () => {
  it("extracts explicit durable preferences from user messages and ignores system callbacks", () => {
    const candidates = extractPreCompactionMemoryCandidates([
      { role: "user", content: "[后台任务批量回报] 全部完成" },
      { role: "user", content: "今天天气不错" },
      { role: "user", content: "以后写周报统一用精简要点列表，不要写长段落" },
      { role: "assistant", content: "好的，已记住" },
      { role: "user", content: [{ type: "text", text: "记住：发布前必须先跑全量单元测试和构建" }] }
    ]);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]!.body).toContain("发布前必须先跑全量单元测试");
    expect(candidates[1]!.body).toContain("以后写周报统一用精简要点列表");
  });

  it("flushes pre-compaction preferences into MemoryStore with built-in dedupe", () => {
    const dir = makeDir();
    const store = createMemoryStore({ dbPath: join(dir, "memory.db"), library: "agent", agentId: "personal-concierge" });
    openStores.push(store);

    const msgs = [{ role: "user", content: "以后所有周报统一用三段式清单输出" }];
    const first = flushPreCompactionMemories(store, msgs);
    expect(first.savedCount).toBe(1);
    expect(first.candidateCount).toBe(1);

    // 重复压缩同一句不会反复写入重复记忆，但准确汇报 candidateCount
    const second = flushPreCompactionMemories(store, msgs);
    expect(second.savedCount).toBe(0);
    expect(second.candidateCount).toBe(1);
    expect(store.list({ status: "active" })).toHaveLength(1);

    // 持久化最近一次执行记录与撤销摘要
    const stateFile = personalAutonomyStatePath(dir);
    writePersonalAutonomyState(stateFile, {
      lastFlush: { at: 1234, savedCount: 1, candidateCount: 1, titles: first.titles, source: "manual" }
    });
    expect(readPersonalAutonomyState(stateFile).lastFlush?.savedCount).toBe(1);
  });

  it("deduplicates near-identical non-pinned memories in idle Dream and supports lossless undo", () => {
    const dir = makeDir();
    const store = createMemoryStore({ dbPath: join(dir, "memory.db"), library: "agent", agentId: "personal-concierge" });
    openStores.push(store);

    const keepRes = store.save({
      kind: "preference",
      title: "周报统一使用三段式结构",
      body: "每周五输出周报统一使用三段式结构：本周完成、下周计划、风险阻塞。",
      evidence: "用户交代",
      createdAt: 1000,
      updatedAt: 2000
    });
    expect(keepRes.saved).toBe(true);
    // force 制造一条高度相似冗余条目
    const dupRes = store.save({
      kind: "preference",
      title: "周报统一使用三段式结构（重复）",
      body: "每周五输出周报统一使用三段式结构：本周完成、下周计划、风险阻塞",
      evidence: "自动记录",
      force: true,
      createdAt: 1000,
      updatedAt: 1500
    });
    expect(dupRes.saved).toBe(true);
    // 另建一组置顶记忆：即使存在同内容条目，置顶条目本身绝不被归档
    const pinnedRes = store.save({
      kind: "workflow",
      title: "提交前必须先通过单元测试与构建",
      body: "每次代码修复提交前必须运行全量单元测试与生产构建确保全绿。",
      evidence: "人工置顶",
      pinned: true,
      createdAt: 1000,
      updatedAt: 1200
    });
    expect(pinnedRes.saved).toBe(true);
    const pinnedDup = store.save({
      kind: "workflow",
      title: "提交前必须先通过单元测试与构建（副本）",
      body: "每次代码修复提交前必须运行全量单元测试与生产构建确保全绿",
      evidence: "自动记录",
      force: true,
      createdAt: 1000,
      updatedAt: 1500
    });
    expect(pinnedDup.saved).toBe(true);

    const undoPath = personalDreamUndoPath(dir);
    const dream = runIdleMemoryDream(store, undoPath, () => 5000);
    expect(dream.scanned).toBe(4);
    expect(dream.archivedCount).toBe(2);
    expect(readDreamUndoSummary(undoPath)).toMatchObject({ canUndo: true, count: 2, runAt: 5000 });
    const remaining = store.list({ status: "active" });
    expect(remaining).toHaveLength(2);
    expect(remaining.some((entry) => entry.pinned)).toBe(true);

    // 一键撤销：完整恢复被归档的 2 条冗余记忆
    const undone = undoLastMemoryDream(store, undoPath);
    expect(undone.restoredCount).toBe(2);
    expect(readDreamUndoSummary(undoPath)).toMatchObject({ canUndo: false, count: 0 });
    expect(store.list({ status: "active" })).toHaveLength(4);

    // 重复撤销安全幂等
    expect(undoLastMemoryDream(store, undoPath).restoredCount).toBe(0);
  });
});
