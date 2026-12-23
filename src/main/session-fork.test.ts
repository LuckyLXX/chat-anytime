import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeSessionForkInfo, SESSION_FORK_CUSTOM_TYPE, SESSION_ORIGIN_CUSTOM_TYPE } from "../shared/session-origin.js";
import { buildForkedSessionFile, buildForkedTitle, resolveForkLeafEntryId, writeForkedSessionFile } from "./session-fork.js";
import { summarizeEntries } from "./session-summary-cache.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-fork-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("session-fork", () => {
  it("builds clean fork titles without stacking branch suffixes", () => {
    expect(buildForkedTitle("重构登录鉴权", 2)).toBe("重构登录鉴权 · 第 2 轮分支");
    expect(buildForkedTitle("重构登录鉴权 · 第 2 轮分支", 3)).toBe("重构登录鉴权 · 第 3 轮分支");
    expect(buildForkedTitle("重构登录鉴权 · 分支")).toBe("重构登录鉴权 · 分支");
    expect(buildForkedTitle(undefined, 1)).toBe("会话 · 第 1 轮分支");
    const longTitle = "请写一个完整的独立 HTML 仪表盘文件 outputs/service-dashboard.html（适合在右侧预览面板打开，不要内嵌到聊天里）" + "a".repeat(120);
    const shortened = buildForkedTitle(longTitle, 2);
    expect(shortened).toContain("… · 第 2 轮分支");
    expect(shortened.length).toBeLessThan(36);
  });

  it("validates fork metadata strictly", () => {
    expect(normalizeSessionForkInfo({
      parentSessionId: "p1",
      parentSessionPath: "D:/s/p1.jsonl",
      parentTitle: "母会话",
      fromTurnIndex: 2,
      mode: "after-assistant",
      forkedAt: 123456
    })).toEqual({
      parentSessionId: "p1",
      parentSessionPath: "D:/s/p1.jsonl",
      parentTitle: "母会话",
      fromTurnIndex: 2,
      mode: "after-assistant",
      forkedAt: 123456
    });
    expect(normalizeSessionForkInfo({ parentSessionId: "", parentSessionPath: "a", mode: "after-assistant", forkedAt: 1 })).toBeUndefined();
    expect(normalizeSessionForkInfo({ parentSessionId: "p1", parentSessionPath: "a", mode: "invalid", forkedAt: 1 })).toBeUndefined();
    expect(normalizeSessionForkInfo(null)).toBeUndefined();
  });

  it("resolves leaf entry IDs for before-user and after-assistant (including multi-segment turns)", () => {
    const entries: SessionEntry[] = [
      { type: "model_change", id: "m1", parentId: null, timestamp: "2026-12-23T01:00:00.000Z", provider: "anthropic", modelId: "claude" },
      { type: "message", id: "u1", parentId: "m1", timestamp: "2026-12-23T01:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "第一问" }], timestamp: 1001 } },
      { type: "message", id: "a1a", parentId: "u1", timestamp: "2026-12-23T01:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "先查一下" }], api: "messages", provider: "anthropic", model: "claude", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: 1002 } },
      { type: "message", id: "tr1", parentId: "a1a", timestamp: "2026-12-23T01:00:03.000Z", message: { role: "toolResult", toolCallId: "tc1", toolName: "read", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1003 } },
      { type: "message", id: "a1b", parentId: "tr1", timestamp: "2026-12-23T01:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "结论" }], api: "messages", provider: "anthropic", model: "claude", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 1004 } },
      { type: "custom", id: "art1", parentId: "a1b", timestamp: "2026-12-23T01:00:04.500Z", customType: "pidesktop.artifacts", data: { items: [] } },
      { type: "message", id: "u2", parentId: "art1", timestamp: "2026-12-23T01:00:05.000Z", message: { role: "user", content: [{ type: "text", text: "第二问" }], timestamp: 1005 } }
    ];

    expect(resolveForkLeafEntryId(entries, { targetRole: "user", timestamp: 1001 })).toBe("m1");
    expect(resolveForkLeafEntryId(entries, { targetRole: "user", timestamp: 1005 })).toBe("art1");
    expect(resolveForkLeafEntryId(entries, { targetRole: "assistant", timestamp: 1002 })).toBe("art1");

    const noPrefixEntries: SessionEntry[] = [
      { type: "message", id: "u0", parentId: null, timestamp: "2026-12-23T01:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "首问" }], timestamp: 2001 } }
    ];
    expect(resolveForkLeafEntryId(noPrefixEntries, { targetRole: "user", timestamp: 2001 })).toBeNull();
  });

  it("writes a non-destructive branched JSONL that strips origin, re-links compaction/labels, and opens via SessionManager.open", () => {
    const dir = makeTempDir();
    const parentPath = join(dir, "2026-12-23T01-00-00-000Z_parent-1.jsonl");
    const entries: SessionEntry[] = [
      { type: "model_change", id: "m1", parentId: null, timestamp: "2026-12-23T01:00:00.000Z", provider: "anthropic", modelId: "claude" },
      { type: "custom", id: "org1", parentId: "m1", timestamp: "2026-12-23T01:00:00.100Z", customType: SESSION_ORIGIN_CUSTOM_TYPE, data: { kind: "automation", taskId: "t1", taskName: "巡检" } },
      { type: "session_info", id: "si1", parentId: "org1", timestamp: "2026-12-23T01:00:00.200Z", name: "母会话" },
      { type: "message", id: "u1", parentId: "si1", timestamp: "2026-12-23T01:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "设计登录态" }], timestamp: 1001 } },
      { type: "label", id: "lbl1", parentId: "u1", timestamp: "2026-12-23T01:00:01.100Z", targetId: "u1", label: "关键问题" },
      { type: "compaction", id: "cmp1", parentId: "lbl1", timestamp: "2026-12-23T01:00:01.200Z", summary: "已压缩", firstKeptEntryId: "lbl1", tokensBefore: 500 },
      { type: "message", id: "a1", parentId: "cmp1", timestamp: "2026-12-23T01:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "方案A" }], api: "messages", provider: "anthropic", model: "claude", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 1002 } },
      { type: "message", id: "u2", parentId: "a1", timestamp: "2026-12-23T01:00:03.000Z", message: { role: "user", content: [{ type: "text", text: "后续追问" }], timestamp: 1003 } }
    ];

    const built = buildForkedSessionFile({
      entries,
      branch: entries,
      leafId: "a1",
      sourceSessionId: "parent-1",
      sourceSessionPath: parentPath,
      sourceCwd: dir,
      parentTitle: "母会话",
      fromTurnIndex: 1,
      mode: "after-assistant",
      now: 1_700_000_000_000
    });

    const forkPath = writeForkedSessionFile(dir, built);
    const lines = readFileSync(forkPath, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ type: "session", id: built.sessionId, cwd: dir, parentSession: parentPath });

    // 旧 origin 已被剥离，新 fork 元数据已写入
    const opened = SessionManager.open(forkPath, dir, dir);
    const openedEntries = opened.getEntries();
    expect(openedEntries.some((entry) => entry.type === "custom" && entry.customType === SESSION_ORIGIN_CUSTOM_TYPE)).toBe(false);
    expect(openedEntries.some((entry) => entry.type === "custom" && entry.customType === SESSION_FORK_CUSTOM_TYPE)).toBe(true);
    expect(openedEntries.some((entry) => entry.type === "message" && (entry.message as { timestamp?: number }).timestamp === 1003)).toBe(false);
    expect(opened.getSessionName()).toBe("母会话 · 第 1 轮分支");

    // compaction.firstKeptEntryId 从已剔除的 lbl1 重链到下一个保留节点 cmp1
    const compaction = openedEntries.find((entry) => entry.type === "compaction");
    expect(compaction && compaction.type === "compaction" ? compaction.firstKeptEntryId : undefined).toBe("cmp1");

    // 保留的 label 在末尾重建
    expect(opened.getLabel("u1")).toBe("关键问题");

    // 摘要投影可还原 fork 元信息且 origin 为空
    const summary = summarizeEntries(openedEntries, { timestamp: String(lines[0]!.timestamp) });
    expect(summary.origin).toBeUndefined();
    expect(summary.name).toBe("母会话 · 第 1 轮分支");
    expect(summary.fork).toEqual({
      parentSessionId: "parent-1",
      parentSessionPath: parentPath,
      parentTitle: "母会话",
      fromTurnIndex: 1,
      mode: "after-assistant",
      forkedAt: 1_700_000_000_000
    });
  });
});
