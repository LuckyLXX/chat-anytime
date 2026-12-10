import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentMemoryDbPathFor,
  createMemoryStore,
  listStoredMemoryAgentIds,
  peekProjectMemoryTitles,
  searchAcrossMemoryStores,
  workspaceMemoryDbPathFor
} from "./memory-store.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-mem-v5-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("MemoryStore v5 (node:sqlite + FTS5)", () => {
  it("stays lazy on read without creating empty db files", () => {
    const dir = makeTempDir();
    const dbPath = join(dir, ".pidesktop", "memory.db");
    const store = createMemoryStore({ dbPath, library: "project", workspace: dir });
    expect(store.list()).toEqual([]);
    expect(store.search({ query: "ssh" })).toEqual([]);
    expect(store.snapshotMarkdown(1400)).toBe("");
    expect(existsSync(dbPath)).toBe(false);
    store.close();
  });

  it("enforces schema gate (evidence required, body <= 800 chars, pinned <= 10)", () => {
    const dir = makeTempDir();
    const store = createMemoryStore({ dbPath: join(dir, "memory.db"), library: "project" });

    expect(() => store.save({ kind: "fact", title: "缺依据", body: "细节", evidence: "" })).toThrow(/evidence/);
    expect(() => store.save({ kind: "fact", title: "超长正文", body: "a".repeat(801), evidence: "实测" })).toThrow(/800/);

    for (let i = 0; i < 10; i += 1) {
      const res = store.save({
        kind: "decision",
        title: `常驻规则编号 ${i + 1}`,
        body: `规则内容 ${i + 1}`,
        evidence: "用户确认",
        pinned: true,
        force: true
      });
      expect(res.saved).toBe(true);
    }
    expect(() => store.save({
      kind: "decision",
      title: "第 11 条置顶",
      body: "不应通过",
      evidence: "用户确认",
      pinned: true,
      force: true
    })).toThrow(/上限/);

    store.close();
  });

  it("blocks duplicate creation and supports atomic supersedes chain", () => {
    const dir = makeTempDir();
    const store = createMemoryStore({ dbPath: join(dir, "memory.db"), library: "project" });

    const first = store.save({
      kind: "decision",
      title: "模型下拉统一复用 ModelSelect 组件",
      body: "所有模型选择器必须复用共享组件 ModelSelect.tsx。",
      evidence: "用户 2026-08-31 要求",
      keywords: ["ModelSelect", "下拉"],
      pinned: true
    });
    expect(first.saved).toBe(true);
    if (!first.saved) throw new Error("expected saved");

    // 写前查重拦截
    const dup = store.save({
      kind: "decision",
      title: "模型下拉统一复用 ModelSelect",
      body: "不要手写平铺 select。",
      evidence: "重复写入测试",
      keywords: ["ModelSelect", "下拉"]
    });
    expect(dup.saved).toBe(false);
    if (!dup.saved) {
      expect(dup.duplicates[0]?.id).toBe(first.entry.id);
    }

    // 显式取代旧条目
    const replaced = store.save({
      kind: "decision",
      title: "模型下拉统一复用 ModelSelect v2 组件",
      body: "支持按供应商分组并隐藏未配置模型。",
      rejected: "各自页面手写 <select>",
      evidence: "用户 2026-11-20 更新",
      supersedes: first.entry.id,
      pinned: true
    });
    expect(replaced.saved).toBe(true);
    if (replaced.saved) {
      expect(replaced.superseded?.status).toBe("superseded");
      expect(replaced.superseded?.supersededBy).toBe(replaced.entry.id);
      expect(replaced.superseded?.pinned).toBe(false);
    }

    const active = store.list({ status: "active" });
    expect(active).toHaveLength(1);
    expect(active[0]?.title).toContain("v2");
    store.close();
  });

  it("supports FTS5 Chinese bigram + English + anchor search, usage counting, and cross-store fusion", () => {
    const dir = makeTempDir();
    const projectStore = createMemoryStore({ dbPath: workspaceMemoryDbPathFor(dir), library: "project", workspace: dir });
    const agentDb = agentMemoryDbPathFor(dir);
    const agentStore = createMemoryStore({ dbPath: agentDb, library: "agent", agentId: "coder" });

    const p1 = projectStore.save({
      kind: "pitfall",
      title: "SSH 必须开启 TCP_NODELAY 避免输入延迟",
      body: "ssh2 连接建立后必须显式调用 client.setNoDelay(true)，否则 Nagle 算法会把连续输入拖慢到每包等 RTT。",
      evidence: "真实 ssh2 server 延迟探针 p50 15.8ms -> 0.8ms",
      anchors: ["src/main/ssh.ts"],
      keywords: ["Nagle", "回显延迟"]
    });
    expect(p1.saved).toBe(true);

    // 填充 5 条无关项目记忆验证双库融合不会被低分挤出
    for (let i = 0; i < 5; i += 1) {
      projectStore.save({
        kind: "fact",
        title: `无关项目记录 ${i}`,
        body: `这里提到了一个偏好词 ${i}`,
        evidence: "测试数据",
        force: true
      });
    }

    const a1 = agentStore.save({
      kind: "preference",
      title: "工具调用气泡全程默认折叠",
      body: "运行中和结束后都保持折叠，完全交给用户手动开合，程序绝不干预。",
      rejected: "运行中自动展开、结束自动收拢",
      evidence: "用户 2026-08-26 明确拍板",
      keywords: ["气泡折叠", "UI偏好"],
      pinned: true
    });
    expect(a1.saved).toBe(true);
    if (!a1.saved || !p1.saved) throw new Error("expected saved");

    // 中文词 + 代码锚点检索
    const sshHits = projectStore.search({ query: "回显延迟", anchor: "ssh.ts" });
    expect(sshHits).toHaveLength(1);
    expect(sshHits[0]?.entry.id).toBe(p1.entry.id);

    // 双库融合：精准命中助手库时不应被项目库淹没
    const merged = searchAcrossMemoryStores([projectStore, agentStore], { query: "气泡折叠", limit: 3 });
    expect(merged[0]?.entry.id).toBe(a1.entry.id);
    expect(merged[0]?.entry.library).toBe("agent");

    // touch 自增使用次数
    const touched = projectStore.get(p1.entry.id, { touch: true });
    expect(touched?.useCount).toBe(1);
    expect(touched?.lastUsedAt).toBeTypeOf("number");

    // 冻结快照与导出
    const snap = projectStore.snapshotDetailed(1400);
    expect(snap.markdown).toContain(p1.entry.id);
    expect(projectStore.exportMarkdown()).toContain("SSH 必须开启 TCP_NODELAY");

    // 辅助只读工具函数
    expect(listStoredMemoryAgentIds(agentDb)).toEqual(["coder"]);
    expect(peekProjectMemoryTitles(dir, 2).length).toBeGreaterThan(0);

    // 软归档与永久删除
    const archived = projectStore.forget(p1.entry.id, { reason: "已失效" });
    expect(archived.found).toBe(true);
    expect(archived.entry?.status).toBe("archived");
    expect(projectStore.search({ query: "回显延迟" })).toHaveLength(0);
    expect(projectStore.search({ query: "回显延迟", includeArchived: true })).toHaveLength(1);

    const removed = projectStore.forget(p1.entry.id, { permanent: true });
    expect(removed.found).toBe(true);
    expect(projectStore.get(p1.entry.id)).toBeUndefined();

    projectStore.close();
    agentStore.close();
  });

  it("shares a single SQLite connection per dbPath with refcounted close and exposes countActive()", () => {
    const dir = makeTempDir();
    const sharedDbPath = join(dir, "agent-shared.db");
    const storeA = createMemoryStore({ dbPath: sharedDbPath, library: "agent", agentId: "agent-a" });
    const storeB = createMemoryStore({ dbPath: sharedDbPath, library: "agent", agentId: "agent-b" });

    expect(storeA.countActive()).toBe(0);
    const s1 = storeA.save({ kind: "preference", title: "角色A偏好", body: "回复简洁", evidence: "用户要求" });
    const s2 = storeB.save({ kind: "preference", title: "角色B偏好", body: "保留日志", evidence: "用户要求" });
    expect(s1.saved).toBe(true);
    expect(s2.saved).toBe(true);
    expect(storeA.countActive()).toBe(1);
    expect(storeB.countActive()).toBe(1);

    // 关闭 storeA 后，共享同一 DB 的 storeB 仍可正常读写
    storeA.close();
    expect(storeB.countActive()).toBe(1);
    expect(storeB.list({ status: "active" })).toHaveLength(1);
    storeB.close();
  });
});
