import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentProfile, AutomationRunRecord, SessionSummary } from "../shared/protocol.js";
import { PERSONAL_BUILTIN_AGENT_ID, normalizePersonalWorkspaceKey } from "../shared/personal.js";
import {
  classifyRun,
  computeDispatchIntelSnapshot,
  createPersonalDispatchIntelStore,
  DAY_MS,
  dispatchStatsPath,
  extractHotDir,
  isRunFinalForIntel,
  PAIR_CAPACITY_CAP
} from "./personal-dispatch-intel.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-intel-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const BASE_NOW = 1_750_000_000_000;

function makeAgent(id: string, name: string, archived = false): AgentProfile {
  return {
    id,
    name,
    description: `${name}简介`,
    systemPrompt: "",
    defaultThinkingLevel: "medium",
    divMode: "off",
    archived,
    tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
  };
}

function makeRun(overrides: Partial<AutomationRunRecord> = {}): AutomationRunRecord {
  return {
    id: overrides.id ?? `run-${Math.random().toString(36).slice(2, 8)}`,
    taskId: overrides.taskId ?? "task-1",
    taskName: overrides.taskName ?? "修复登录测试",
    agentId: overrides.agentId ?? "coder",
    agentName: overrides.agentName ?? "代码助手",
    sessionId: overrides.sessionId ?? "sess-1",
    startedAt: overrides.startedAt ?? (BASE_NOW - 10 * 60_000),
    durationMs: overrides.durationMs ?? 30_000,
    status: overrides.status ?? "ok",
    trigger: overrides.trigger ?? "dispatch",
    workspace: overrides.workspace ?? "D:/Projects/pay-svc",
    ...overrides
  };
}

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: overrides.id ?? `sess-${Math.random().toString(36).slice(2, 8)}`,
    path: overrides.path ?? "D:/sessions/s1.jsonl",
    workspace: overrides.workspace ?? "D:/Projects/pay-svc",
    agentId: overrides.agentId ?? "coder",
    title: overrides.title ?? "普通工作台对话",
    modifiedAt: overrides.modifiedAt ?? (BASE_NOW - 2 * DAY_MS),
    messageCount: overrides.messageCount ?? 6,
    ...overrides
  };
}

describe("personal-dispatch-intel · classifyRun", () => {
  it("excludes personal concierge, missing workspace, skipped, and delivered runs", () => {
    expect(classifyRun(makeRun({ agentId: PERSONAL_BUILTIN_AGENT_ID }))).toBeUndefined();
    expect(classifyRun(makeRun({ workspace: undefined }))).toBeUndefined();
    expect(classifyRun(makeRun({ status: "skipped", sessionId: undefined }))).toBeUndefined();
    expect(classifyRun(makeRun({ status: "delivered" }))).toBeUndefined();
  });

  it("covers all 11 decision rules plus cron weighting in strict priority order", () => {
    // 1) transient (interrupted / 429 / ECONNRESET)
    expect(classifyRun(makeRun({ interrupted: true, status: "error", error: "重启中断" }))).toEqual({
      kind: "transient", succ: 0, fail: 0, use: 0
    });
    expect(classifyRun(makeRun({ status: "error", error: "HTTP 429 Too Many Requests" }))).toEqual({
      kind: "transient", succ: 0, fail: 0, use: 0
    });

    // cron
    expect(classifyRun(makeRun({ trigger: "cron", status: "ok" }))).toEqual({
      kind: "cron", succ: 0, fail: 0, use: 0.3
    });

    // 2) perm_blocked
    const perm = classifyRun(makeRun({
      status: "ok",
      workerOutcome: "blocked",
      error: "无法运行单测：当前为 read-only 模式被拦截"
    }));
    expect(perm).toEqual({
      kind: "perm_blocked", succ: 0, fail: 0, use: 1, note: "此区任务需写/终端权限"
    });

    // 3) handback
    const longReason = "支付后端代码不在这个仓库里，请改派到 pay-svc 仓库处理，这里只有前端页面和静态资源文件配置说明";
    const hb = classifyRun(makeRun({
      status: "ok",
      workerOutcome: "handback",
      handbackReason: longReason
    }));
    expect(hb?.kind).toBe("handback");
    expect(hb?.succ).toBe(0);
    expect(hb?.fail).toBe(1.0);
    expect(hb?.use).toBe(1);
    expect(hb?.note?.length).toBeLessThanOrEqual(50);

    // 4) quick_cancel (< 60s, non-timedOut)
    expect(classifyRun(makeRun({ status: "aborted", durationMs: 12_000 }))).toEqual({
      kind: "quick_cancel", succ: 0, fail: 1.0, use: 1
    });

    // 5) reworked
    expect(classifyRun(makeRun({ status: "ok", reviewState: "reworked" }))).toEqual({
      kind: "reworked", succ: 0, fail: 0.7, use: 1
    });

    // 6) approved (manual review with reviewedAt)
    expect(classifyRun(makeRun({ status: "ok", reviewState: "approved", reviewedAt: BASE_NOW }))).toEqual({
      kind: "approved", succ: 1.0, fail: 0, use: 1
    });

    // 7) ok (auto-archived approved without reviewedAt, or ready)
    expect(classifyRun(makeRun({ status: "ok", reviewState: "approved" }))).toEqual({
      kind: "ok", succ: 0.8, fail: 0, use: 1
    });
    expect(classifyRun(makeRun({ status: "ok", workerOutcome: "ready" }))).toEqual({
      kind: "ok", succ: 0.8, fail: 0, use: 1
    });

    // 8) partial
    expect(classifyRun(makeRun({ status: "ok", workerOutcome: "partial" }))).toEqual({
      kind: "partial", succ: 0.4, fail: 0, use: 1
    });

    // 9) dropped
    expect(classifyRun(makeRun({ status: "ok", workerOutcome: "dropped" }))).toEqual({
      kind: "dropped", succ: 0, fail: 0, use: 1
    });

    // 10) soft_fail (non-perm blocked / timedOut / other error)
    expect(classifyRun(makeRun({ status: "ok", workerOutcome: "blocked", preview: "等待设计稿确认" }))).toEqual({
      kind: "soft_fail", succ: 0, fail: 0.5, use: 1
    });
    expect(classifyRun(makeRun({ status: "aborted", durationMs: 10_000, timedOut: true }))).toEqual({
      kind: "soft_fail", succ: 0, fail: 0.5, use: 1
    });
    expect(classifyRun(makeRun({ status: "error", error: "TypeScript 编译失败" }))).toEqual({
      kind: "soft_fail", succ: 0, fail: 0.5, use: 1
    });

    // 11) other aborted (>= 60s, non-timedOut)
    expect(classifyRun(makeRun({ status: "aborted", durationMs: 120_000 }))).toEqual({
      kind: "neutral", succ: 0, fail: 0, use: 1
    });
  });
});

describe("personal-dispatch-intel · aggregate & rank", () => {
  const agents = [
    makeAgent("coder", "代码助手"),
    makeAgent("ui", "界面助手"),
    makeAgent("qa", "测试助手"),
    makeAgent("archived-bot", "旧助手", true)
  ];

  it("regression: handback-only agent does not enter Top 3 while succeeding agent ranks first with pitfall note", () => {
    const ws = "D:/Projects/pay-svc";
    const runs = [
      makeRun({
        id: "r-wrong",
        agentId: "ui",
        agentName: "界面助手",
        workspace: ws,
        workerOutcome: "handback",
        handbackReason: "支付后端不在此仓，应由后端助手处理",
        startedAt: BASE_NOW - 1_000_000
      }),
      makeRun({
        id: "r-ok",
        agentId: "coder",
        agentName: "代码助手",
        workspace: ws,
        status: "ok",
        reviewState: "approved",
        reviewedAt: BASE_NOW - 500_000,
        startedAt: BASE_NOW - 600_000
      }),
      // Transient 429 error on coder must NOT hurt ranking
      makeRun({
        id: "r-429",
        agentId: "coder",
        agentName: "代码助手",
        workspace: ws,
        status: "error",
        error: "HTTP 429 Too Many Requests",
        startedAt: BASE_NOW - 300_000
      })
    ];

    const snap = computeDispatchIntelSnapshot({ runs, sessions: [], agents, now: BASE_NOW });
    const intel = snap.get(normalizePersonalWorkspaceKey(ws))!;
    expect(intel.topAgents.map((a) => a.id)).toEqual(["coder"]);
    expect(intel.topAgents.find((a) => a.id === "ui")).toBeUndefined();
    expect(intel.notes.some((n) => n.includes("支付后端不在此仓"))).toBe(true);
  });

  it("decays old successes: 3 recent successes outrank 10 successes from 60 days ago", () => {
    const ws = "D:/Projects/pay-svc";
    const runs: AutomationRunRecord[] = [];
    for (let i = 0; i < 10; i += 1) {
      runs.push(makeRun({
        id: `old-${i}`,
        agentId: "ui",
        agentName: "界面助手",
        workspace: ws,
        status: "ok",
        reviewState: "approved",
        reviewedAt: BASE_NOW - 60 * DAY_MS + i * 1_000,
        startedAt: BASE_NOW - 60 * DAY_MS + i * 1_000
      }));
    }
    for (let i = 0; i < 3; i += 1) {
      runs.push(makeRun({
        id: `new-${i}`,
        agentId: "coder",
        agentName: "代码助手",
        workspace: ws,
        status: "ok",
        reviewState: "approved",
        reviewedAt: BASE_NOW - 3 * DAY_MS + i * 1_000,
        startedAt: BASE_NOW - 3 * DAY_MS + i * 1_000
      }));
    }

    const snap = computeDispatchIntelSnapshot({ runs, sessions: [], agents, now: BASE_NOW });
    const intel = snap.get(normalizePersonalWorkspaceKey(ws))!;
    expect(intel.topAgents[0]?.id).toBe("coder");
    expect(intel.topAgents[1]?.id).toBe("ui");
  });

  it("trips circuit breaker on 2 consecutive handbacks within 24h (demotes score and sets warn)", () => {
    const ws = "D:/Projects/pay-svc";
    const runs: AutomationRunRecord[] = [
      // qa had 4 historical successes, then 2 consecutive handbacks today
      ...Array.from({ length: 4 }, (_, i) => makeRun({
        id: `qa-ok-${i}`,
        agentId: "qa",
        agentName: "测试助手",
        workspace: ws,
        status: "ok",
        reviewState: "approved",
        reviewedAt: BASE_NOW - (5 - i) * DAY_MS,
        startedAt: BASE_NOW - (5 - i) * DAY_MS
      })),
      makeRun({
        id: "qa-hb-1",
        agentId: "qa",
        agentName: "测试助手",
        workspace: ws,
        workerOutcome: "handback",
        handbackReason: "缺少环境配置",
        startedAt: BASE_NOW - 4 * 3_600_000
      }),
      makeRun({
        id: "qa-hb-2",
        agentId: "qa",
        agentName: "测试助手",
        workspace: ws,
        workerOutcome: "handback",
        handbackReason: "依赖服务不可达",
        startedAt: BASE_NOW - 2 * 3_600_000
      }),
      // coder has 2 normal successes -> should outrank demoted qa!
      makeRun({
        id: "coder-ok-1",
        agentId: "coder",
        agentName: "代码助手",
        workspace: ws,
        status: "ok",
        startedAt: BASE_NOW - 2 * DAY_MS
      }),
      makeRun({
        id: "coder-ok-2",
        agentId: "coder",
        agentName: "代码助手",
        workspace: ws,
        status: "ok",
        startedAt: BASE_NOW - 1 * DAY_MS
      })
    ];

    const snap = computeDispatchIntelSnapshot({ runs, sessions: [], agents, now: BASE_NOW });
    const intel = snap.get(normalizePersonalWorkspaceKey(ws))!;
    expect(intel.topAgents[0]?.id).toBe("coder");
    const qaEntry = intel.topAgents.find((a) => a.id === "qa");
    expect(qaEntry).toBeDefined();
    expect(qaEntry?.warn).toBe("handback");
  });

  it("filters allowList, archived, and deleted agents, and honors workbench session prior rules", () => {
    const ws = "D:/Projects/pay-svc";
    const runs = [
      makeRun({ id: "r1", agentId: "deleted-bot", workspace: ws }),
      makeRun({ id: "r2", agentId: "archived-bot", workspace: ws }),
      makeRun({ id: "r3", agentId: "ui", workspace: ws }),
      makeRun({ id: "r4", agentId: "coder", workspace: ws })
    ];
    const sessions = [
      // Excluded: messageCount < 4
      makeSession({ id: "s-short", agentId: "qa", workspace: ws, messageCount: 3 }),
      // Excluded: automation origin
      makeSession({ id: "s-bg", agentId: "qa", workspace: ws, messageCount: 10, origin: { kind: "automation", taskId: "t1", taskName: "定时" } }),
      // Excluded: workspaceMissing
      makeSession({ id: "s-miss", agentId: "qa", workspace: ws, messageCount: 10, workspaceMissing: true }),
      // Valid workbench prior for qa on another workspace
      makeSession({ id: "s-valid", agentId: "qa", workspace: "D:/Projects/docs", messageCount: 8 })
    ];

    const snap = computeDispatchIntelSnapshot({
      runs,
      sessions,
      agents,
      allowList: ["coder", "qa"],
      now: BASE_NOW
    });

    const payIntel = snap.get(normalizePersonalWorkspaceKey(ws))!;
    expect(payIntel.topAgents.map((a) => a.id)).toEqual(["coder"]);

    const docsIntel = snap.get(normalizePersonalWorkspaceKey("D:/Projects/docs"))!;
    expect(docsIntel.topAgents).toHaveLength(1);
    expect(docsIntel.topAgents[0]?.id).toBe("qa");
    expect(docsIntel.topAgents[0]?.rate).toBeUndefined();
    expect(docsIntel.topAgents[0]?.hint).toBe("workbench");
  });

  it("extracts hotDirs (dropping worktree '..' paths), recentTasks, and merges path casing/slashes", () => {
    expect(extractHotDir("D:/Projects/app", "src/main/pi-runtime.ts")).toBe("src/main");
    expect(extractHotDir("D:/Projects/app", "D:\\Projects\\app\\src\\renderer\\App.tsx")).toBe("src/renderer");
    expect(extractHotDir("D:/Projects/app", "D:\\Worktrees\\app-wt\\src\\foo.ts")).toBeUndefined();
    expect(extractHotDir("D:/Projects/app", "README.md")).toBeUndefined();
    expect(extractHotDir("D:/Projects/app", ".pidesktop/downloads/latest.yml")).toBeUndefined();
    expect(extractHotDir("D:/Projects/app", ".pidesktop/tmp/probe.js")).toBeUndefined();
    expect(extractHotDir("D:/Projects/app", "dist/main/index.js")).toBeUndefined();

    const runs = [
      makeRun({
        id: "r1",
        workspace: "D:\\Projects\\Pay-Svc\\",
        taskName: "修复结算对账精度问题",
        changedFiles: [
          { path: "src/main/ledger.ts", status: "modified" },
          { path: "src/main/ledger.test.ts", status: "added" },
          { path: "../other-repo/secret.ts", status: "modified" }
        ],
        startedAt: BASE_NOW - 2 * DAY_MS
      }),
      makeRun({
        id: "r2",
        workspace: "d:/projects/pay-svc",
        taskName: "补齐登录审计日志",
        changedFiles: [
          { path: "src/shared/audit.ts", status: "modified" }
        ],
        startedAt: BASE_NOW - 1 * DAY_MS
      })
    ];

    const snap = computeDispatchIntelSnapshot({ runs, sessions: [], agents, now: BASE_NOW });
    const intel = snap.get("d:/projects/pay-svc")!;
    expect(intel.hotDirs).toEqual(["src/main", "src/shared"]);
    expect(intel.recentTasks).toEqual(["补齐登录审计日志", "修复结算对账精度问题"]);
  });
});

describe("personal-dispatch-intel · Phase 2 persistence", () => {
  const agents = [makeAgent("coder", "代码助手"), makeAgent("ui", "界面助手")];

  it("ingests only finalized runs idempotently, clamps capacity <= 30, survives restart & >200 runs, and resets cleanly", () => {
    const agentDir = makeTempDir();
    const ws = "D:/Projects/pay-svc";

    const pendingRun = makeRun({
      id: "run-pending",
      agentId: "coder",
      workspace: ws,
      status: "ok",
      reviewState: "pending",
      startedAt: BASE_NOW - 10 * 60_000
    });
    const reworkedRun = makeRun({
      id: "run-reworked",
      agentId: "ui",
      workspace: ws,
      status: "ok",
      reviewState: "reworked",
      startedAt: BASE_NOW - 20 * 60_000
    });
    const oldOkRun = makeRun({
      id: "run-old-ok",
      agentId: "coder",
      workspace: ws,
      status: "ok",
      reviewState: "pending",
      startedAt: BASE_NOW - 26 * 3_600_000
    });

    expect(isRunFinalForIntel(pendingRun, BASE_NOW)).toBe(false);
    expect(isRunFinalForIntel(reworkedRun, BASE_NOW)).toBe(true);
    expect(isRunFinalForIntel(oldOkRun, BASE_NOW)).toBe(true);

    // Start store with empty initial runs -> file does not exist yet
    const store = createPersonalDispatchIntelStore(agentDir, [], { debounceMs: 0, now: BASE_NOW });
    expect(store.ingestFinal([pendingRun, reworkedRun, oldOkRun], BASE_NOW)).toBe(2);
    // Idempotent: calling again with same runs ingests 0
    expect(store.ingestFinal([pendingRun, reworkedRun, oldOkRun], BASE_NOW)).toBe(0);

    const state1 = store.getState();
    expect(state1.ingested).toContain("run-reworked");
    expect(state1.ingested).toContain("run-old-ok");
    expect(state1.ingested).not.toContain("run-pending");

    // Capacity guardrail: ingest 50 approved runs -> uses + succ + fail <= 30
    const manyRuns = Array.from({ length: 50 }, (_, i) => makeRun({
      id: `bulk-${i}`,
      agentId: "coder",
      workspace: ws,
      status: "ok",
      reviewState: "approved",
      reviewedAt: BASE_NOW + i * 1_000,
      startedAt: BASE_NOW + i * 1_000
    }));
    store.ingestFinal(manyRuns, BASE_NOW + 60_000);
    const pair = store.getState().pairs[normalizePersonalWorkspaceKey(ws)]!["coder"]!;
    expect(pair.uses + pair.succ + pair.fail).toBeLessThanOrEqual(PAIR_CAPACITY_CAP + 1e-6);

    // Simulate restart where automationRuns has rotated past MAX_RUNS (empty runs passed in)
    const reloaded = createPersonalDispatchIntelStore(agentDir, [], { debounceMs: 0, now: BASE_NOW + 120_000 });
    const reloadedSnap = reloaded.snapshot({ runs: [], sessions: [], agents, now: BASE_NOW + 120_000 });
    expect(reloadedSnap.get(normalizePersonalWorkspaceKey(ws))?.topAgents[0]?.id).toBe("coder");

    // Reset: clears learned dispatch stats, falls back to workbench session priors only (and stays clean after restart)
    reloaded.reset([pendingRun, oldOkRun], BASE_NOW + 180_000);
    const wbSession = makeSession({ agentId: "ui", workspace: ws, messageCount: 6, modifiedAt: BASE_NOW });
    const afterReset = reloaded.snapshot({ runs: [pendingRun, oldOkRun], sessions: [wbSession], agents, now: BASE_NOW + 180_000 });
    expect(afterReset.get(normalizePersonalWorkspaceKey(ws))?.topAgents.map((a) => a.id)).toEqual(["ui"]);

    const reloadedAfterReset = createPersonalDispatchIntelStore(agentDir, [pendingRun, oldOkRun], { debounceMs: 0, now: BASE_NOW + 200_000 });
    const persistedResetSnap = reloadedAfterReset.snapshot({ runs: [pendingRun, oldOkRun], sessions: [wbSession], agents, now: BASE_NOW + 200_000 });
    expect(persistedResetSnap.get(normalizePersonalWorkspaceKey(ws))?.topAgents.map((a) => a.id)).toEqual(["ui"]);
  });

  it("recovers from corrupted dispatch-stats.json by backing up to .bak and rebuilding from runs", () => {
    const agentDir = makeTempDir();
    const statsFile = dispatchStatsPath(agentDir);
    mkdirSync(join(agentDir, "pidesktop-personal"), { recursive: true });
    writeFileSync(statsFile, "{not-valid-json", "utf8");

    const ws = "D:/Projects/pay-svc";
    const seedRun = makeRun({
      id: "seed-1",
      agentId: "coder",
      workspace: ws,
      status: "ok",
      reviewState: "approved",
      reviewedAt: BASE_NOW - 10_000,
      startedAt: BASE_NOW - 20_000
    });

    const store = createPersonalDispatchIntelStore(agentDir, [seedRun], { debounceMs: 0, now: BASE_NOW });
    expect(existsSync(`${statsFile}.bak`)).toBe(true);
    expect(readFileSync(`${statsFile}.bak`, "utf8")).toBe("{not-valid-json");

    const snap = store.snapshot({ runs: [seedRun], sessions: [], agents, now: BASE_NOW });
    expect(snap.get(normalizePersonalWorkspaceKey(ws))?.topAgents[0]?.id).toBe("coder");
  });
});
