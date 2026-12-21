import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CALLBACK_FAILURES_BEFORE_ALERT,
  CALLBACK_MAX_ATTEMPTS,
  callbackRetryBackoffMs,
  createPersonalReliabilityStore,
  isTransientAutomationError,
  transientTaskBackoffMs
} from "./personal-reliability.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-personal-rel-"));
  dirs.push(dir);
  return dir;
}

describe("personal-reliability", () => {
  it("distinguishes transient network/provider errors from deterministic failures", () => {
    expect(isTransientAutomationError(new Error("HTTP 429 Too Many Requests"))).toBe(true);
    expect(isTransientAutomationError(new Error("fetch failed: ECONNRESET"))).toBe(true);
    expect(isTransientAutomationError(new Error("Provider overloaded, 503"))).toBe(true);
    expect(isTransientAutomationError(new Error("Connection error.: other side closed (UND_ERR_SOCKET)"))).toBe(true);
    expect(isTransientAutomationError(new Error("Request timed out.: Connect Timeout Error"))).toBe(true);
    expect(isTransientAutomationError(new Error("terminated"))).toBe(true);
    expect(isTransientAutomationError({ status: 502, message: "bad gateway" })).toBe(true);
    expect(isTransientAutomationError(new Error("目标工作区不存在"))).toBe(false);
    expect(isTransientAutomationError({ status: 400, message: "invalid schema" })).toBe(false);
    expect(callbackRetryBackoffMs(1)).toBe(5_000);
    expect(callbackRetryBackoffMs(2)).toBe(15_000);
    expect(callbackRetryBackoffMs(3)).toBe(45_000);
    expect(transientTaskBackoffMs(1)).toBe(5_000);
    expect(transientTaskBackoffMs(2)).toBe(15_000);
  });

  it("persists pause state, interrupted dispatches, rework contexts, outbox retries, and observe proposals across restarts", () => {
    const dir = makeAgentDir();
    const store1 = createPersonalReliabilityStore(dir);

    expect(store1.getStatus()).toEqual({ paused: false, failedCallbackCount: 0, observeProposals: [] });
    store1.setPaused(true);

    store1.markActiveDispatch({
      taskId: "t-1",
      taskName: "修登录",
      agentId: "coder",
      agentName: "代码助手",
      workspace: "D:/repo",
      startedAt: 1000
    });
    store1.updateActiveDispatchSession("t-1", "sess-1");

    store1.saveReworkContext({
      reworkTaskId: "rework:r1:2",
      sourceRunId: "r1",
      originalTaskId: "t-orig",
      sessionId: "sess-orig",
      feedback: "补单测",
      round: 2,
      createdAt: 2000
    });

    const cb1 = store1.enqueueCallback(
      { sessionId: "personal-main", source: "personal" },
      { runId: "run-1", taskId: "t-1", taskName: "修登录", agentName: "代码助手", workspace: "D:/repo", status: "ok", durationMs: 5000 },
      10_000
    );
    // 幂等去重：同 runId/status 不重复入队。
    const cbDup = store1.enqueueCallback(
      { sessionId: "personal-main", source: "personal" },
      { runId: "run-1", taskId: "t-1", taskName: "修登录", agentName: "代码助手", workspace: "D:/repo", status: "ok", durationMs: 5000 },
      10_001
    );
    expect(cbDup.id).toBe(cb1.id);

    const prop = store1.addObserveProposal({
      name: "每日依赖巡检",
      prompt: "检查过期依赖",
      workspace: "D:/repo",
      agentId: "coder",
      agentName: "代码助手",
      accessMode: "read-only",
      reason: "定时巡检触发",
      source: "cron",
      sourceTaskId: "cron-1"
    });

    // 模拟进程重启：重新加载磁盘持久化文件。
    const store2 = createPersonalReliabilityStore(dir);
    expect(store2.getStatus().paused).toBe(true);
    expect(store2.getStatus().observeProposals).toHaveLength(1);
    expect(store2.getObserveProposal(prop.id)?.name).toBe("每日依赖巡检");
    expect(store2.listReworkContexts()).toHaveLength(1);

    const interrupted = store2.drainInterruptedDispatches();
    expect(interrupted).toHaveLength(1);
    expect(interrupted[0]!.sessionId).toBe("sess-1");
    expect(store2.drainInterruptedDispatches()).toEqual([]);

    // 连续失败 3 次冒泡健康告警，5 次标记为 failed 并停止自动重试，人工 reset 后重新待投递。
    let now = 10_000;
    for (let i = 1; i <= CALLBACK_MAX_ATTEMPTS; i += 1) {
      const updated = store2.markCallbackFailed(cb1.id, `err-${i}`, now);
      expect(updated?.attempts).toBe(i);
      if (i < CALLBACK_FAILURES_BEFORE_ALERT) {
        expect(store2.getStatus().failedCallbackCount).toBe(0);
      } else {
        expect(store2.getStatus().failedCallbackCount).toBe(1);
      }
      now += 200_000;
    }
    expect(store2.dueCallbacks(now)).toEqual([]);
    expect(store2.resetFailedCallbacksForRetry(now)).toBe(1);
    expect(store2.dueCallbacks(now)).toHaveLength(1);
    expect(store2.markCallbackDelivered(cb1.id)).toBe(true);
    expect(store2.getStatus().failedCallbackCount).toBe(0);

    expect(store2.removeObserveProposal(prop.id)).toBe(true);
    expect(store2.getStatus().observeProposals).toEqual([]);
  });

  it("persists multi-task dispatch batches, pending payloads, summaries, and batch outbox across restart", () => {
    const dir = makeAgentDir();
    const store1 = createPersonalReliabilityStore(dir);
    const replyTo = { sessionId: "main-1", source: "personal" as const, batchId: "batch-10" };

    store1.registerBatchTask("batch-10", "t1", replyTo, 1_000);
    store1.registerBatchTask("batch-10", "t2", replyTo, 1_005);
    store1.registerBatchTask("batch-10", "t3", replyTo, 1_010);
    expect(store1.findBatchByTaskId("t2")?.batchId).toBe("batch-10");

    store1.recordBatchTaskOutcome("batch-10", "t1", {
      status: "ok",
      payload: { runId: "r1", taskId: "t1", taskName: "任务1", agentName: "A", workspace: "D:/a", status: "ok", durationMs: 3000 }
    }, 5_000);
    store1.recordBatchTaskOutcome("batch-10", "t2", {
      status: "error",
      payload: { runId: "r2", taskId: "t2", taskName: "任务2", agentName: "B", workspace: "D:/b", status: "error", durationMs: 4000, error: "boom" }
    }, 6_000);

    // 重启后批次进度和待汇报结果完整保留。
    const store2 = createPersonalReliabilityStore(dir);
    const summaries = store2.buildBatchSummaries({
      activeTaskIds: new Set(["t3"]),
      queuedTaskIds: new Set()
    });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      batchId: "batch-10",
      total: 3,
      completed: 2,
      succeeded: 1,
      failed: 1,
      running: 1,
      queued: 0,
      pendingReportCount: 2
    });

    // 阶段性取走待汇报项：批次保留，pendingPayloads 清空并记录 lastReportedAt。
    const mid = store2.takeBatchPending("batch-10", { now: 185_000 });
    expect(mid?.isFinal).toBe(false);
    expect(mid?.payloads).toHaveLength(2);
    expect(store2.getBatch("batch-10")?.pendingPayloads).toEqual([]);
    expect(store2.getBatch("batch-10")?.lastReportedAt).toBe(185_000);

    // 最后一个任务完成：takeBatchPending 自动清理批次。
    store2.recordBatchTaskOutcome("batch-10", "t3", {
      status: "ok",
      payload: { runId: "r3", taskId: "t3", taskName: "任务3", agentName: "C", workspace: "D:/c", status: "ok", durationMs: 8000 }
    }, 200_000);
    const fin = store2.takeBatchPending("batch-10", { now: 200_000 });
    expect(fin?.isFinal).toBe(true);
    expect(fin?.payloads).toHaveLength(1);
    expect(store2.getBatch("batch-10")).toBeUndefined();

    // 批量 Outbox 入队持久化与批量标记送达。
    const outbox = store2.enqueueBatchCallback(replyTo, {
      kind: "final",
      batchId: "batch-10",
      total: 3,
      completed: 3,
      succeeded: 2,
      failed: 1,
      aborted: 0,
      items: fin!.payloads
    }, 200_000);
    const store3 = createPersonalReliabilityStore(dir);
    expect(store3.dueCallbacks(200_000)).toHaveLength(1);
    expect(store3.dueCallbacks(200_000)[0]?.batch?.kind).toBe("final");
    expect(store3.markCallbacksDelivered([outbox.id])).toBe(1);
    expect(store3.dueCallbacks(200_000)).toEqual([]);
  });
});
