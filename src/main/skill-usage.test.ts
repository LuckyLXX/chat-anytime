import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SkillSummary } from "../shared/protocol.js";
import { buildMultiInvocationPrompt, composeInvocationBody } from "./invocation-prompt.js";
import { buildSkillPrompt } from "./skill-prompt.js";
import {
  aggregateSkillUsage,
  appendSkillUsageEvent,
  backfillSkillUsageFromSessions,
  clearSkillUsageEvents,
  estimateSkillPrefixChars,
  readSkillUsageEvents,
  readSkillUsageMeta,
  resolveSkillFromFilePath,
  scanSessionContentForSkillUsage,
  skillUsagePaths,
  type SkillUsageEvent
} from "./skill-usage.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-desktop-skill-usage-"));
  tempDirs.push(dir);
  return dir;
}

const KNOWN_SKILLS = [
  { slug: "computer-use", name: "电脑控制", filePath: "C:/app/resources/skills/computer-use/SKILL.md", scope: "bundled" as const },
  { slug: "drawio", name: "draw.io 流程图与架构图", filePath: "C:/app/resources/skills/drawio/SKILL.md", scope: "bundled" as const },
  { slug: "chatanytime-skill-creator", name: "ChatAnyTime 技能创建器", filePath: "C:/app/resources/skills/chatanytime-skill-creator/SKILL.md", scope: "bundled" as const },
  { slug: "weekly-report", name: "周报助手", filePath: "C:/work/.pidesktop-skills/weekly-report/SKILL.md", scope: "project" as const }
];

describe("resolveSkillFromFilePath", () => {
  it("按精确路径或四档标准目录识别 SKILL.md，普通文件返回 undefined", () => {
    expect(resolveSkillFromFilePath("C:\\app\\resources\\skills\\drawio\\SKILL.md", undefined, KNOWN_SKILLS)?.slug).toBe("drawio");
    expect(resolveSkillFromFilePath(".pidesktop-skills/weekly-report/SKILL.md", "C:/work", KNOWN_SKILLS)?.slug).toBe("weekly-report");
    expect(resolveSkillFromFilePath("C:/Users/me/.pi/agent/pidesktop-skills/custom-one/SKILL.md", undefined, KNOWN_SKILLS)).toEqual({ slug: "custom-one", name: "custom-one" });
    expect(resolveSkillFromFilePath("C:/work/README.md", undefined, KNOWN_SKILLS)).toBeUndefined();
  });
});

describe("scanSessionContentForSkillUsage", () => {
  it("手动 /skill: 后紧跟 read SKILL.md 只计 1 次 manual，不双重计数", () => {
    const prompt = buildSkillPrompt("电脑控制", "帮我打开记事本", "使用 Skill「电脑控制」完成任务。\n\n首先调用 read 工具读取 Skill 文件：C:/app/resources/skills/computer-use/SKILL.md");
    const jsonl = [
      JSON.stringify({ type: "message", timestamp: "2026-12-01T10:00:00.000Z", message: { role: "user", content: prompt } }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-01T10:00:02.000Z",
        message: { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "C:/app/resources/skills/computer-use/SKILL.md" } }] }
      })
    ].join("\n");

    const events = scanSessionContentForSkillUsage(jsonl, "default", "sess-1", KNOWN_SKILLS);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ slug: "computer-use", trigger: "manual", agentId: "default", sessionId: "sess-1" });
  });

  it("模型自主 read SKILL.md 计 1 次 auto（同回合重复 read 去重）；同回合编辑 SKILL.md 不误计为调用", () => {
    const jsonl = [
      // Turn 1: 正常自动触发 drawio（读了两次只计一次）
      JSON.stringify({ type: "message", timestamp: "2026-12-01T11:00:00.000Z", message: { role: "user", content: "帮我画一张系统架构图" } }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-01T11:00:03.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "t1", name: "read", arguments: { path: "C:/app/resources/skills/drawio/SKILL.md" } },
            { type: "toolCall", id: "t2", name: "read", arguments: { path: "C:/app/resources/skills/drawio/SKILL.md" } }
          ]
        }
      }),
      // Turn 2: 读后编辑 weekly-report/SKILL.md，不应算自动调用
      JSON.stringify({ type: "message", timestamp: "2026-12-01T12:00:00.000Z", message: { role: "user", content: "改一下周报技能的格式" } }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-01T12:00:02.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "t3", name: "read", arguments: { path: "C:/work/.pidesktop-skills/weekly-report/SKILL.md" } },
            { type: "toolCall", id: "t4", name: "edit", arguments: { path: "C:/work/.pidesktop-skills/weekly-report/SKILL.md" } }
          ]
        }
      }),
      // Turn 3: 用 chatanytime-skill-creator 审查 drawio，只计 creator，不误计 drawio
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-01T13:00:00.000Z",
        message: {
          role: "user",
          content: buildMultiInvocationPrompt(
            [{ kind: "skill", name: "ChatAnyTime 技能创建器" }],
            "审查 drawio",
            composeInvocationBody([{ kind: "skill", name: "ChatAnyTime 技能创建器", body: "..." }], "审查 drawio")
          )
        }
      }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-01T13:00:02.000Z",
        message: { role: "assistant", content: [{ type: "toolCall", id: "t5", name: "read", arguments: { path: "C:/app/resources/skills/drawio/SKILL.md" } }] }
      })
    ].join("\n");

    const events = scanSessionContentForSkillUsage(jsonl, "default", "sess-2", KNOWN_SKILLS);
    expect(events.map((e) => `${e.slug}:${e.trigger}`)).toEqual(["drawio:auto", "chatanytime-skill-creator:manual"]);
  });
});

describe("backfillSkillUsageFromSessions & clearSkillUsageEvents", () => {
  it("跨助手扫描主会话目录、跳过 delegations 子代理目录，且重复回填幂等去重", async () => {
    const root = await makeTempDir();
    const sessionsRoot = join(root, "chatanytime-sessions");
    const wsHash = "0123456789abcdef0123";
    const mainDir = join(sessionsRoot, "default", wsHash);
    const subagentDir = join(sessionsRoot, "default", "delegations");
    await mkdir(mainDir, { recursive: true });
    await mkdir(subagentDir, { recursive: true });

    const autoLine = [
      JSON.stringify({ type: "message", timestamp: "2026-12-02T09:00:00.000Z", message: { role: "user", content: "画个图" } }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-02T09:00:02.000Z",
        message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "C:/app/resources/skills/drawio/SKILL.md" } }] }
      })
    ].join("\n");
    await writeFile(join(mainDir, "session-a.jsonl"), autoLine, "utf8");
    // 子代理目录里的读取不能污染主统计
    await writeFile(join(subagentDir, "child-eval.jsonl"), autoLine, "utf8");

    const { eventsPath, metaPath } = skillUsagePaths(root);
    const first = await backfillSkillUsageFromSessions(sessionsRoot, eventsPath, metaPath, KNOWN_SKILLS);
    expect(first).toEqual({ scannedFiles: 1, imported: 1 });
    expect(readSkillUsageEvents(eventsPath)).toHaveLength(1);
    expect(readSkillUsageMeta(metaPath).backfilledAt).toBeTypeOf("number");

    // 第二次重复回填应 0 新增
    const second = await backfillSkillUsageFromSessions(sessionsRoot, eventsPath, metaPath, KNOWN_SKILLS);
    expect(second).toEqual({ scannedFiles: 1, imported: 0 });
    expect(readSkillUsageEvents(eventsPath)).toHaveLength(1);

    // 清空日志后保留 backfilledAt，避免下次打开立刻自动复原
    clearSkillUsageEvents(eventsPath, metaPath);
    expect(readSkillUsageEvents(eventsPath)).toEqual([]);
    expect(readSkillUsageMeta(metaPath).backfilledAt).toBeTypeOf("number");
  });
});

describe("aggregateSkillUsage", () => {
  it("聚合窗口次数/累计次数/沉睡数/前缀字符数，并保留已移除 Skill 历史与助手筛选", async () => {
    const root = await makeTempDir();
    const { eventsPath } = skillUsagePaths(root);
    const now = Date.parse("2026-12-03T12:00:00.000Z");
    const dayMs = 24 * 60 * 60 * 1000;

    const seed: SkillUsageEvent[] = [
      { ts: now - 1 * dayMs, date: "2026-12-02", slug: "drawio", name: "draw.io 流程图与架构图", trigger: "auto", agentId: "default" },
      { ts: now - 2 * dayMs, date: "2026-12-01", slug: "drawio", name: "draw.io 流程图与架构图", trigger: "manual", agentId: "default" },
      { ts: now - 40 * dayMs, date: "2026-10-24", slug: "drawio", name: "draw.io 流程图与架构图", trigger: "automation", agentId: "default" },
      { ts: now - 3 * dayMs, date: "2026-11-30", slug: "removed-skill", name: "旧技能", trigger: "manual", agentId: "other" }
    ];
    for (const ev of seed) appendSkillUsageEvent(eventsPath, ev);

    const currentSkills: SkillSummary[] = [
      { id: "skill:drawio", slug: "drawio", name: "draw.io 流程图与架构图", description: "画架构图", source: "随应用分发", scope: "bundled", filePath: "C:/app/drawio/SKILL.md", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: false },
      { id: "skill:dormant", slug: "dormant-one", name: "沉睡技能", description: "一直没用过的技能说明", source: "用户资源", scope: "global", filePath: "C:/global/dormant-one/SKILL.md", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: false },
      { id: "skill:manual-only", slug: "manual-only", name: "仅手动技能", description: "不占前缀", source: "用户资源", scope: "global", filePath: "C:/global/manual-only/SKILL.md", defaultEnabled: true, enabled: true, toggleable: true, disableModelInvocation: true }
    ];

    const stats30 = aggregateSkillUsage(readSkillUsageEvents(eventsPath), currentSkills, { days: 30, now, backfilled: true });
    expect(stats30.totalCalls).toBe(3);
    expect(stats30.autoCalls).toBe(1);
    expect(stats30.manualCalls).toBe(2);
    expect(stats30.enabledSkillCount).toBe(3);
    expect(stats30.activeSkillCount).toBe(1);
    // manual-only 不占系统提示前缀，不算沉睡前缀负担
    expect(stats30.dormantSkillCount).toBe(1);
    expect(stats30.dormantPrefixChars).toBe(estimateSkillPrefixChars(currentSkills[1]!));

    const drawio = stats30.items.find((item) => item.slug === "drawio")!;
    expect(drawio.total).toBe(2);
    expect(drawio.allTimeTotal).toBe(3);
    const removed = stats30.items.find((item) => item.slug === "removed-skill")!;
    expect(removed.installed).toBe(false);
    expect(removed.total).toBe(1);

    // 按助手筛选
    const onlyDefault = aggregateSkillUsage(readSkillUsageEvents(eventsPath), currentSkills, { days: 30, agentId: "default", now, backfilled: true });
    expect(onlyDefault.totalCalls).toBe(2);
    expect(onlyDefault.items.find((item) => item.slug === "removed-skill")).toBeUndefined();
  });
});
