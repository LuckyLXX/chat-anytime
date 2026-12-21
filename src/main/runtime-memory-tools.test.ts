import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store.js";
import {
  buildDualMemorySnapshotBlock,
  buildMemorySystemPromptBlock,
  buildMemoryTools
} from "./runtime-memory-tools.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-mem-tools-v5-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("runtime-memory-tools v5", () => {
  it("exposes exactly 4 concise tools and compact governance prompt", () => {
    const dir = makeTempDir();
    const store = createMemoryStore({ dbPath: join(dir, "agent.db"), library: "agent", agentId: "a1" });
    const tools = buildMemoryTools({ store, enabled: () => true });
    expect(tools.map((t) => t.name)).toEqual(["memory_save", "memory_search", "memory_get", "memory_forget"]);

    const prompt = buildMemorySystemPromptBlock();
    expect(prompt.startsWith("【长期记忆")).toBe(true);
    expect(prompt.length).toBeLessThan(400);

    const dual = buildDualMemorySnapshotBlock("[活跃索引]\n- [mem_1][决策] A", "[常驻核心]\n- [mem_2][偏好] B");
    expect(dual).toContain("本项目记忆");
    expect(dual).toContain("助手记忆");
    store.close();
  });

  it("runs full save -> dedupe -> search -> get -> forget workflow across dual stores", async () => {
    const dir = makeTempDir();
    const projectStore = createMemoryStore({ dbPath: join(dir, "project.db"), library: "project", workspace: dir });
    const agentStore = createMemoryStore({ dbPath: join(dir, "agent.db"), library: "agent", agentId: "coder" });
    let isEnabled = true;
    const tools = buildMemoryTools({ store: agentStore, workspaceStore: projectStore, enabled: () => isEnabled });
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const call = async (name: string, params: Record<string, unknown>) =>
      byName.get(name)!.execute("call-1", params as never, undefined as never, undefined as never, undefined as never);

    // 默认写项目库
    const r1 = await call("memory_save", {
      kind: "decision",
      title: "预览选区采用就地浮框与 Enter 直发",
      body: "选区旁放 AI 优化按钮与就地输入框，忙时普通排队。",
      rejected: "居中大对话框（用户认为太显眼）",
      evidence: "用户 2026-11-17 明确选择",
      anchors: ["src/renderer/src/components/PreviewSelectionPopover.tsx"]
    });
    const savedId = (r1.details as { id: string }).id;
    expect(savedId).toMatch(/^mem_/);
    expect((r1.content[0] as { text: string }).text).toContain("项目库");

    // agent_scoped 写助手库
    const r2 = await call("memory_save", {
      kind: "preference",
      title: "界面注重视觉美观与主题协调",
      body: "不满足于功能可用，需兼顾层次与主题变量一致。",
      evidence: "用户 2026-08-21 要求",
      agent_scoped: true,
      pinned: true
    });
    const agentEntryId = (r2.details as { id: string }).id;
    expect((r2.content[0] as { text: string }).text).toContain("助手库");

    // 写前查重拦截
    const dup = await call("memory_save", {
      kind: "decision",
      title: "预览选区采用就地浮框与 Enter 直发",
      body: "重复写入测试",
      evidence: "测试"
    });
    expect((dup.details as { saved: boolean }).saved).toBe(false);
    expect((dup.content[0] as { text: string }).text).toContain(savedId);

    // 检索命中
    const searchRes = await call("memory_search", { query: "预览选区" });
    expect((searchRes.content[0] as { text: string }).text).toContain(savedId);

    // 按 ID 批量读取并计数
    const getRes = await call("memory_get", { ids: [savedId, agentEntryId] });
    const getText = (getRes.content[0] as { text: string }).text;
    expect(getText).toContain("居中大对话框");
    expect(getText).toContain("PreviewSelectionPopover.tsx");
    expect(projectStore.get(savedId)?.useCount).toBe(1);

    // 软归档
    const forgetRes = await call("memory_forget", { id: savedId, reason: "测试归档" });
    expect((forgetRes.content[0] as { text: string }).text).toContain("已归档");
    expect(projectStore.get(savedId)?.status).toBe("archived");

    // 停用开关即时生效
    isEnabled = false;
    const disabledRes = await call("memory_search", { query: "视觉" });
    expect((disabledRes.details as { skipped: boolean }).skipped).toBe(true);

    projectStore.close();
    agentStore.close();
  });

  it("supports cross-workspace memory_search/memory_get and batch memory_forget(ids)", async () => {
    const dir = makeTempDir();
    const agentStore = createMemoryStore({ dbPath: join(dir, "agent.db"), library: "agent", agentId: "personal" });
    const otherWsStore = createMemoryStore({ dbPath: join(dir, "other.db"), library: "project", workspace: "D:/work/other" });

    try {
      const saved = otherWsStore.save({
        kind: "workflow",
        title: "发版默认下载到 .pidesktop/downloads",
        body: "下载校验后静默覆盖 D:/ChatAnyTime",
        evidence: "用户 2026-12-16 明确指出"
      });
      const otherId = saved.saved ? saved.entry.id : "";
      const agent1 = agentStore.save({ kind: "preference", title: "输出语言偏好简体中文", body: "回答使用中文", evidence: "用户要求" });
      const agent2 = agentStore.save({ kind: "pitfall", title: "Windows Bash 下禁止遍历根目录", body: "避免 HKEY 泄露卡死", evidence: "实测踩坑" });
      const id1 = agent1.saved ? agent1.entry.id : "";
      const id2 = agent2.saved ? agent2.entry.id : "";
      expect(id1).toBeTruthy();
      expect(id2).toBeTruthy();

      const tools = buildMemoryTools({
        store: agentStore,
        resolveWorkspaceStore: (ws) => (ws === "D:/work/other" ? otherWsStore : undefined),
        enabled: () => true
      });
      const call = async (name: string, params: Record<string, unknown>) => {
        const tool = tools.find((item) => item.name === name)!;
        return tool.execute("t", params, undefined, undefined, {} as never);
      };

      const crossSearch = await call("memory_search", { query: "静默覆盖", workspace: "D:/work/other", scope: "project" });
      expect((crossSearch.content[0] as { text: string }).text).toContain(otherId);

      const crossGet = await call("memory_get", { ids: [otherId], workspace: "D:/work/other" });
      expect((crossGet.content[0] as { text: string }).text).toContain("D:/ChatAnyTime");

      const batchForget = await call("memory_forget", { ids: [id1, id2, "mem_missing"], reason: "批量清理" });
      const batchText = (batchForget.content[0] as { text: string }).text;
      expect(batchText).toContain("已归档（可恢复） 2 条记忆");
      expect(batchText).toContain("mem_missing");
      expect(agentStore.get(id1)?.status).toBe("archived");
      expect(agentStore.get(id2)?.status).toBe("archived");
    } finally {
      agentStore.close();
      otherWsStore.close();
    }
  });
});
