import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore } from "./memory-store.js";
import {
  assessLibraryForL2,
  backupMemoryDatabase,
  memoryOrganizeHistoryPath,
  organizeMemoryLibrary,
  parseAndValidateL2Actions,
  readMemoryOrganizeState,
  undoMemoryOrganizeBatch,
  writeMemoryOrganizeState,
  type MemoryOrganizeLibraryTarget,
  type PersistedMemoryOrganizeState
} from "./memory-auto-organizer.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("memory-auto-organizer", () => {
  it("skips L2 completely for clean libraries (zero LLM token cost) and triggers on dirty signals", () => {
    const dir = makeTempDir("pidesktop-org-clean-");
    const store = createMemoryStore({
      dbPath: join(dir, "memory.db"),
      library: "project",
      workspace: dir
    });
    try {
      store.save({
        kind: "decision",
        title: "状态同步采用增量快照",
        body: "所有窗口共享同一基线缓存以降低 IPC 序列化体积。",
        rejected: "每次全量深拷贝导致渲染掉帧。",
        evidence: "2026-10-12 架构评审确认",
        anchors: ["src/shared/session-baseline-cache.ts"]
      });
      const target: MemoryOrganizeLibraryTarget = {
        id: `project:${dir}`,
        name: "测试项目",
        library: "project",
        workspace: dir,
        store,
        indexBudget: 1400,
        anchorExists: () => true
      };
      const nowMs = Date.UTC(2026, 11, 1);
      const clean = assessLibraryForL2(target, { lastL2At: nowMs - 48 * 3_600_000 }, { nowMs });
      expect(clean.shouldRunL2).toBe(false);

      // 新增一条代码实现细节噪音后，应立即触发脏信号（超出冷却期）
      store.save({
        kind: "fact",
        title: "本轮新增文件清单与模块结构",
        body: "修改了以下文件：src/main/a.ts、src/main/b.ts、src/main/c.ts、src/main/d.ts，内部通过 foo() 调用了 bar()。",
        evidence: "改动总结",
        force: true
      });
      const dirty = assessLibraryForL2(target, { lastL2At: nowMs - 48 * 3_600_000 }, { nowMs });
      expect(dirty.shouldRunL2).toBe(true);
      expect(dirty.reasons.some((r) => r.includes("代码实现细节"))).toBe(true);

      // 冷却期内即使脏也不重复触发（除非 forceLlm）
      const cooled = assessLibraryForL2(target, { lastL2At: nowMs - 2 * 3_600_000 }, { nowMs, cooldownHours: 24 });
      expect(cooled.shouldRunL2).toBe(false);
      const forced = assessLibraryForL2(target, { lastL2At: nowMs - 2 * 3_600_000 }, { nowMs, cooldownHours: 24, forceLlm: true });
      expect(forced.shouldRunL2).toBe(true);
    } finally {
      store.close();
    }
  });

  it("rotates memory.db backups keeping only the latest 5 snapshots", () => {
    const dir = makeTempDir("pidesktop-org-backup-");
    const dbPath = join(dir, "memory.db");
    const backupRoot = join(dir, "backups");
    const store = createMemoryStore({ dbPath, library: "agent", agentId: "dev" });
    try {
      store.save({ kind: "preference", title: "中文回复", body: "默认使用简洁中文", evidence: "用户原话" });
      for (let i = 0; i < 7; i += 1) {
        const dest = backupMemoryDatabase(dbPath, backupRoot, "agent:dev", Date.UTC(2026, 11, 1, 0, i), 5);
        expect(dest && existsSync(join(dest, "memory.db"))).toBe(true);
      }
      const kept = readdirSync(join(backupRoot, "agent_dev"));
      expect(kept).toHaveLength(5);
    } finally {
      store.close();
    }
  });

  it("runs L1 dedupe + L2 semantic cleanup (code details, supersede merge, update) with backup and 100% lossless undo", async () => {
    const dir = makeTempDir("pidesktop-org-full-");
    const dbPath = join(dir, "memory.db");
    const backupRoot = join(dir, "backups");
    const store = createMemoryStore({ dbPath, library: "project", workspace: dir });
    try {
      const eDup1 = store.save({
        kind: "pitfall",
        title: "Windows spawn 禁止正斜杠路径",
        body: "在 Windows 下用 cmd.exe 启动脚本时，传正斜杠路径会导致参数被当成开关解析失败。",
        evidence: "2026-09-10 实测报错",
        force: true
      });
      const eDup2 = store.save({
        kind: "pitfall",
        title: "Windows spawn 禁止正斜杠路径",
        body: "在 Windows 下用 cmd.exe 启动脚本时，传正斜杠路径会导致参数被当成开关解析失败。",
        evidence: "2026-09-11 重复记录",
        force: true
      });
      const eCodeNoise = store.save({
        kind: "fact",
        title: "本次改动涉及的文件清单",
        body: "修改了以下文件：src/main/a.ts、src/main/b.ts、src/main/c.ts、src/main/d.ts。",
        evidence: "改动总结",
        force: true
      });
      const eOverlapA = store.save({
        kind: "decision",
        title: "飞书重连采用无限长退避",
        body: "网络抖动连败 5 次后转 60-180s 长退避，永不永久停摆。",
        rejected: "固定 5 次后停摆会导致休眠唤醒彻底失联。",
        evidence: "2026-12-30 评审",
        force: true
      });
      const eOverlapB = store.save({
        kind: "decision",
        title: "飞书 WebSocket 认证错误立即停止重连",
        body: "401/403 认证凭据无效时必须立即停止重连并提示重填密钥。",
        evidence: "2026-12-30 评审",
        force: true
      });
      const eTrim = store.save({
        kind: "fact",
        title: "会话索引体积实测",
        body: "实测 941.8 MB 原始 JSONL 抽正文后仅 4.84 MB；另外在 session-text-index.ts 里定义了 parseSessionTextLine 与 readDocsFrom 函数。",
        evidence: "本机实测",
        force: true
      });
      expect(eDup1.saved && eDup2.saved && eCodeNoise.saved && eOverlapA.saved && eOverlapB.saved && eTrim.saved).toBe(true);
      if (!eDup1.saved || !eDup2.saved || !eCodeNoise.saved || !eOverlapA.saved || !eOverlapB.saved || !eTrim.saved) return;

      const llmCaller = vi.fn(async () => ({
        modelLabel: "openai/gpt-4o-mini",
        rawText: "```json\n" + JSON.stringify({
          actions: [
            { type: "archive", id: eCodeNoise.entry.id, reason: "代码文件清单可直接看 git 与源码" },
            {
              type: "supersede",
              oldIds: [eOverlapA.entry.id, eOverlapB.entry.id],
              entry: {
                kind: "decision",
                title: "飞书重连区分网络长退避与认证致命停机",
                body: "网络抖动连败 5 次后转 60–180s 长退避持续保活；401/403 认证失败立即停机提示重填密钥。",
                rejected: "网络抖动 5 次即永久停摆会导致休眠唤醒彻底失联。",
                evidence: "2026-12-30 评审合并"
              },
              reason: "两条飞书重连决策高度互补，合并为一条原子决策"
            },
            {
              type: "update",
              id: eTrim.entry.id,
              patch: { body: "实测 941.8 MB 原始 JSONL 抽正文后仅 4.84 MB（图片与工具输出占 99%）。" },
              reason: "剔除可直接查源码的函数名复述，保留实测体积数值"
            }
          ]
        }) + "\n```"
      }));

      const target: MemoryOrganizeLibraryTarget = {
        id: `project:${dir}`,
        name: "PiDesktop",
        library: "project",
        workspace: dir,
        store,
        indexBudget: 1400,
        anchorExists: () => true
      };

      const nowMs = Date.UTC(2026, 11, 31, 10, 0);
      const { result } = await organizeMemoryLibrary({
        target,
        source: "idle",
        llmEnabled: true,
        llmCaller,
        backupRootDir: backupRoot,
        now: () => nowMs
      });

      expect(llmCaller).toHaveBeenCalledTimes(1);
      expect(result.changed).toBe(true);
      expect(result.tier).toBe("l1+l2");
      expect(result.batch).toBeDefined();
      expect(result.batch!.backupPath && existsSync(join(result.batch!.backupPath, "memory.db"))).toBe(true);
      expect(result.batch!.archivedCount).toBe(3); // 1 L1 dup + 1 code noise + 1 extra merged oldId
      expect(result.batch!.supersededCount).toBe(1);
      expect(result.batch!.updatedCount).toBe(1);
      expect(result.batch!.model).toBe("openai/gpt-4o-mini");

      // 验证库内生效状态
      expect(store.get(eCodeNoise.entry.id)?.status).toBe("archived");
      expect(store.get(eOverlapA.entry.id)?.status).toBe("superseded");
      expect(store.get(eOverlapB.entry.id)?.status).toBe("archived");
      expect(store.get(eTrim.entry.id)?.body).not.toContain("parseSessionTextLine");
      expect(store.get(eTrim.entry.id)?.body).toContain("941.8 MB");
      const createdId = result.batch!.createdIds[0]!;
      expect(store.get(createdId)?.status).toBe("active");

      // 持久化并执行 100% 无损撤销
      const historyPath = memoryOrganizeHistoryPath(dir);
      const state: PersistedMemoryOrganizeState = {
        version: 1,
        lastRunAt: nowMs,
        cursors: {},
        batches: [result.batch!]
      };
      writeMemoryOrganizeState(historyPath, state);
      const reloaded = readMemoryOrganizeState(historyPath);
      const undone = undoMemoryOrganizeBatch(reloaded, result.batch!.id, () => store, nowMs + 60_000);
      expect(undone.ok).toBe(true);
      expect(undone.removedCreatedCount).toBe(1);
      expect(undone.restoredCount).toBe(5);

      // 所有原始条目完全恢复（含 supersededBy 清空），新建合并条已归档
      expect(store.get(createdId)?.status).toBe("archived");
      expect(store.get(eCodeNoise.entry.id)?.status).toBe("active");
      expect(store.get(eOverlapA.entry.id)?.status).toBe("active");
      expect(store.get(eOverlapA.entry.id)?.supersededBy).toBeUndefined();
      expect(store.get(eOverlapB.entry.id)?.status).toBe("active");
      expect(store.get(eTrim.entry.id)?.body).toContain("parseSessionTextLine");
    } finally {
      store.close();
    }
  });

  it("applies anti-wipe circuit breaker and survives malformed L2 JSON without touching the store", () => {
    const dir = makeTempDir("pidesktop-org-guard-");
    const store = createMemoryStore({ dbPath: join(dir, "memory.db"), library: "agent", agentId: "dev" });
    try {
      const ids: string[] = [];
      for (let i = 0; i < 8; i += 1) {
        const out = store.save({
          kind: "preference",
          title: `用户偏好条目 ${i}`,
          body: `用户明确要求规则 ${i} 的细节说明。`,
          evidence: `用户原话 #${i}`,
          force: true
        });
        if (out.saved) ids.push(out.entry.id);
      }
      const active = store.list({ status: "active" });
      const emptyHealth = {
        total: active.length,
        active: active.length,
        pinned: 0,
        archived: 0,
        superseded: 0,
        chars: 100,
        byKind: { preference: 8, decision: 0, pitfall: 0, fact: 0, workflow: 0 },
        indexChars: 100,
        indexBudget: 600,
        issues: [],
        duplicates: [],
        checkedAt: Date.now()
      };

      // 畸形 JSON 绝不抛错且零动作
      expect(parseAndValidateL2Actions("这不是 JSON", active, emptyHealth)).toEqual([]);

      // 模型幻觉试图归档全部 8 条未标疑偏好 → 熔断上限限制为 ceil(8 * 0.5) = 4 条
      const wipePayload = JSON.stringify({
        actions: ids.map((id) => ({ type: "archive", id, reason: "全删" }))
      });
      const guarded = parseAndValidateL2Actions(wipePayload, active, emptyHealth);
      expect(guarded.length).toBe(4);
    } finally {
      store.close();
    }
  });
});
