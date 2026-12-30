import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store.js";
import {
  buildDualMemorySnapshotBlock,
  buildMemorySystemPromptBlock,
  buildMemoryTools,
  buildMultiMemorySnapshotBlock,
  buildPersonalUserPrefsSnapshot,
  migrateLegacyPersonalHomeMemories,
  PERSONAL_USER_PREFS_MAX_CHARS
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

  it("supports group memory library (scope='group'), group-home default write, and cross-group search", async () => {
    const dir = makeTempDir();
    const projectStore = createMemoryStore({ dbPath: join(dir, "project.db"), library: "project", workspace: dir });
    const groupStore = createMemoryStore({ dbPath: join(dir, "group.db"), library: "group", groupId: "grp_a", groupName: "A 系统" });
    const agentStore = createMemoryStore({ dbPath: join(dir, "agent.db"), library: "agent", agentId: "coder" });
    try {
      // 1) 单仓成员会话：显式 scope="group" 写入分组库，三库联合检索与快照渲染
      const memberTools = buildMemoryTools({ store: agentStore, workspaceStore: projectStore, groupStore, enabled: () => true });
      const callMember = (name: string, params: Record<string, unknown>) =>
        memberTools.find((t) => t.name === name)!.execute("c", params as never, undefined as never, undefined as never, undefined as never);

      const savedGroup = await callMember("memory_save", {
        scope: "group",
        kind: "decision",
        title: "A 系统全链路透传 X-Tenant-Id",
        body: "网关与 10 个微服务必须透传 X-Tenant-Id 请求头。",
        evidence: "架构评审 2026-12-20",
        pinned: true
      });
      const groupMemId = (savedGroup.details as { id: string }).id;
      expect((savedGroup.content[0] as { text: string }).text).toContain("分组库·A 系统");
      expect(groupStore.get(groupMemId)?.groupId).toBe("grp_a");

      const searchGroup = await callMember("memory_search", { query: "X-Tenant-Id", scope: "group" });
      expect((searchGroup.content[0] as { text: string }).text).toContain(groupMemId);

      const multiSnap = buildMultiMemorySnapshotBlock({
        projectMarkdown: "[活跃索引]\n- [mem_p][事实] P",
        groupMarkdown: groupStore.snapshotMarkdown(800),
        groupName: "A 系统",
        agentMarkdown: "[常驻核心]\n- [mem_a][偏好] A"
      });
      expect(multiSnap).toContain("本分组记忆（A 系统 · 组内共享）");
      expect(multiSnap).toContain("X-Tenant-Id");

      // 2) 分组级会话（无 workspaceStore）：默认直接写入分组库
      const homeTools = buildMemoryTools({ store: agentStore, groupStore, enabled: () => true });
      const callHome = (name: string, params: Record<string, unknown>) =>
        homeTools.find((t) => t.name === name)!.execute("c2", params as never, undefined as never, undefined as never, undefined as never);
      const homeSaved = await callHome("memory_save", {
        kind: "workflow",
        title: "A 系统联调前先刷新 Nacos 配置",
        body: "所有微服务依赖同一套 Nacos 命名空间。",
        evidence: "运维规范"
      });
      expect((homeSaved.details as { library: string }).library).toBe("group");

      // 3) 总控跨分组检索 memory_search(group="A系统")
      const conciergeTools = buildMemoryTools({
        store: agentStore,
        resolveGroupStore: (q) => (q === "A系统" || q === "grp_a" ? groupStore : undefined),
        enabled: () => true
      });
      const crossGroupRes = await conciergeTools.find((t) => t.name === "memory_search")!
        .execute("c3", { query: "Nacos", group: "A系统", scope: "group" } as never, undefined as never, undefined as never, undefined as never);
      expect((crossGroupRes.content[0] as { text: string }).text).toContain("Nacos");
    } finally {
      projectStore.close();
      groupStore.close();
      agentStore.close();
    }
  });

  it("P1.2: Personal mode defaults memory_save to personal agent library, migrates legacy personal-home entries idempotently, and injects ≤400-char pinned user prefs only when provided", async () => {
    const dir = makeTempDir();
    const legacyHomeStore = createMemoryStore({ dbPath: join(dir, "legacy-home.db"), library: "project", workspace: join(dir, "personal-home") });
    const personalAgentStore = createMemoryStore({ dbPath: join(dir, "personal-agent.db"), library: "agent", agentId: "personal-concierge" });
    try {
      // 1) Personal 会话无 workspaceStore 时，memory_save 缺省直接落入个人助手库
      const personalTools = buildMemoryTools({ store: personalAgentStore, workspaceStore: undefined, enabled: () => true });
      const callPersonal = (name: string, params: Record<string, unknown>) =>
        personalTools.find((t) => t.name === name)!.execute("p1", params as never, undefined as never, undefined as never, undefined as never);
      const savedPref = await callPersonal("memory_save", {
        kind: "preference",
        title: "称呼我老李，结论放第一行",
        body: "回复先给结论再给细节，尽量简明。",
        evidence: "用户 2026-12-30 明确要求",
        pinned: true
      });
      expect((savedPref.details as { library: string }).library).toBe("agent");
      expect(personalAgentStore.countActive()).toBe(1);

      // 未置顶条目不应进入核心偏好快照
      await callPersonal("memory_save", {
        kind: "fact",
        title: "临时备忘不置顶",
        body: "仅总控自查，不透传后台助手。",
        evidence: "测试",
        pinned: false
      });

      // 2) 透传快照仅包含 active && pinned 条目，并严格受 400 字硬顶约束
      const prefs = buildPersonalUserPrefsSnapshot(personalAgentStore);
      expect(prefs).toBeDefined();
      expect(prefs).toContain("称呼我老李");
      expect(prefs).not.toContain("临时备忘不置顶");
      expect(prefs!.length).toBeLessThanOrEqual(PERSONAL_USER_PREFS_MAX_CHARS);

      // 空偏好库返回 undefined（零注入）
      const emptyStore = createMemoryStore({ dbPath: join(dir, "empty-agent.db"), library: "agent", agentId: "empty" });
      expect(buildPersonalUserPrefsSnapshot(emptyStore)).toBeUndefined();
      emptyStore.close();

      // 3) 非 Personal 工作台会话（userPrefsMarkdown 为空）与双库格式逐字节完全一致
      const baseDual = buildDualMemorySnapshotBlock("[活跃索引]\n- [mem_1][事实] P", "[常驻核心]\n- [mem_2][偏好] A");
      const unchanged = buildMultiMemorySnapshotBlock({
        projectMarkdown: "[活跃索引]\n- [mem_1][事实] P",
        agentMarkdown: "[常驻核心]\n- [mem_2][偏好] A"
      });
      expect(unchanged).toBe(baseDual);

      // 4) 传入 userPrefsMarkdown（Personal 派发后台会话）时正确拼入且截断在 400 字内
      const longPrefs = "偏好条目".repeat(200);
      const workerSnap = buildMultiMemorySnapshotBlock({
        projectMarkdown: "[活跃索引]\n- [mem_1][事实] P",
        agentMarkdown: "[常驻核心]\n- [mem_2][偏好] A",
        userPrefsMarkdown: longPrefs
      });
      expect(workerSnap).toContain("【用户核心偏好（来自个人总控，跨助手生效）】");
      const prefsSection = workerSnap!.split("【用户核心偏好（来自个人总控，跨助手生效）】\n")[1]!.split("\n详情用")[0]!;
      expect(prefsSection.length).toBeLessThanOrEqual(PERSONAL_USER_PREFS_MAX_CHARS);

      // 5) 历史 personal-home 项目库一次性平滑迁移（含幂等去重 & 跳过已归档）
      const leg1 = legacyHomeStore.save({
        kind: "preference",
        title: "周报使用飞书表格模板",
        body: "每周五下午整理周报。",
        evidence: "历史记录",
        pinned: true
      });
      const legArchived = legacyHomeStore.save({
        kind: "fact",
        title: "已过期旧记录",
        body: "不应迁移",
        evidence: "旧"
      });
      if (legArchived.saved) legacyHomeStore.forget(legArchived.entry.id);
      expect(leg1.saved).toBe(true);

      const first = migrateLegacyPersonalHomeMemories(legacyHomeStore, personalAgentStore);
      expect(first).toEqual({ migrated: 1, skipped: 0 });
      expect(personalAgentStore.list({ status: "active" }).some((e) => e.title === "周报使用飞书表格模板")).toBe(true);
      expect(personalAgentStore.list({ status: "active" }).some((e) => e.title === "已过期旧记录")).toBe(false);

      // 重复调用幂等跳过
      const second = migrateLegacyPersonalHomeMemories(legacyHomeStore, personalAgentStore);
      expect(second).toEqual({ migrated: 0, skipped: 1 });
    } finally {
      legacyHomeStore.close();
      personalAgentStore.close();
    }
  });
});
