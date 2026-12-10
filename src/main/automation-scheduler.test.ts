import { describe, expect, it } from "vitest";
import { createAutomationScheduler } from "./automation-scheduler.js";
import type { AutomationTask } from "../shared/protocol.js";

function makeTask(id: string, cron: string, enabled = true): AutomationTask {
  return {
    id,
    name: `任务 ${id}`,
    schedule: { kind: "cron", cron },
    prompt: "跑一次",
    agentId: "default",
    accessMode: "full",
    enabled,
    createdAt: 0
  };
}

// 2026-09-15 09:30 本地时刻，`30 9 * * *` 恒命中。
const MATCH_DATE = new Date(2026, 8, 15, 9, 30);

describe("automation scheduler", () => {
  it("fires runTask for an enabled matching task once", () => {
    const calls: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "30 9 * * *")],
      runTask: async (task) => {
        calls.push(task.id);
      }
    });
    scheduler.tick(MATCH_DATE);
    expect(calls).toEqual(["a"]);
  });

  it("skips disabled tasks and non-matching crons", () => {
    const calls: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [
        makeTask("off", "30 9 * * *", false),
        makeTask("late", "0 10 * * *")
      ],
      runTask: async (task) => {
        calls.push(task.id);
      }
    });
    scheduler.tick(MATCH_DATE);
    expect(calls).toEqual([]);
  });

  it("does not fire twice within the same minute", () => {
    const calls: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "30 9 * * *")],
      runTask: async (task) => {
        calls.push(task.id);
      }
    });
    scheduler.tick(MATCH_DATE);
    scheduler.tick(MATCH_DATE);
    expect(calls).toEqual(["a"]);
  });

  it("processes multiple matching tasks serially (queue order preserved)", async () => {
    const order: string[] = [];
    const gate: Array<() => void> = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "30 9 * * *"), makeTask("b", "30 9 * * *")],
      runTask: (task) =>
        new Promise<void>((resolve) => {
          order.push(`start:${task.id}`);
          gate.push(resolve);
        })
    });
    scheduler.tick(MATCH_DATE);
    // a 先入队并开始；b 也在本分钟命中，追加到队列。
    expect(order).toEqual(["start:a"]);
    expect(scheduler.draining()).toBe(true);
    // 放行 a → drain 继续到 b。
    gate.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(["start:a", "start:b"]);
    gate.shift()!();
    await Promise.resolve();
    expect(scheduler.draining()).toBe(false);
  });

  it("does not re-enqueue a task that is already queued across minutes", async () => {
    const calls: string[] = [];
    const gates: Array<() => void> = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "30 9 * * *")],
      runTask: (task) => new Promise<void>((resolve) => { calls.push(task.id); gates.push(resolve); })
    });
    scheduler.tick(new Date(2026, 8, 15, 9, 30));
    expect(calls).toEqual(["a"]);
    // 下一分钟（minuteKey 不同）任务仍在其队列/执行中：不应重复入队（防 `* * * * *` 跨分钟积压）。
    scheduler.tick(new Date(2026, 8, 15, 9, 31));
    expect(calls).toEqual(["a"]);
    gates.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["a"]);
  });

  it("refresh clears the minute guard allowing a later minute to refire", async () => {
    let calls = 0;
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "30 9 * * *")],
      runTask: async () => {
        calls += 1;
      }
    });
    scheduler.tick(MATCH_DATE);
    scheduler.tick(MATCH_DATE);
    expect(calls).toBe(1);
    scheduler.refresh();
    scheduler.tick(MATCH_DATE);
    // 让上一个 drain 微任务恢复并取出队列里新入队的任务。
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(2);
  });
});

/**
 * skipped 回调（2026-09-13 C1）：调度器保持零存储依赖，只把「本轮本该运行但没运行」
 * 的事实与原因回调出去，落盘/去重交给消费者。
 */
describe("automation scheduler skip reporting", () => {
  /**
   * 队列去重的时序（实测，容易想错）：`drain()` 会把任务**移出队列**再 await
   * runTask，所以一次「卡住的运行」在下一分钟会先被重新入队一次（这是有意的
   * cron 语义——又到期了，等队列空下来就跑），**再下一分钟**才发现队列里已有
   * 同名任务并跳过。所以跳过从第二个重触发分钟开始出现。
   */
  it("reports a skip once a re-triggered task is still waiting in the queue", () => {
    const skips: Array<{ id: string; reason: string }> = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "* * * * *")],
      runTask: () => new Promise<void>(() => {}),
      onSkip: (task, reason) => skips.push({ id: task.id, reason })
    });
    const minute = (offset: number) => new Date(MATCH_DATE.getTime() + offset * 60_000);
    scheduler.tick(minute(0)); // 入队 + 开始执行（卡住不返回）
    scheduler.tick(minute(1)); // 又到期 → 重新入队（队列里已有等待实例）
    expect(skips).toEqual([]);
    scheduler.tick(minute(2)); // 队列里仍有等待实例 → 跳过
    expect(skips).toHaveLength(1);
    expect(skips[0]!.id).toBe("a");
    expect(skips[0]!.reason).toContain("上一轮尚未结束");
  });

  it("reports at most one queue skip per minute even when ticked repeatedly", () => {
    const skips: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "* * * * *")],
      runTask: () => new Promise<void>(() => {}),
      onSkip: (task) => skips.push(task.id)
    });
    // 每分钟 tick 两次：跳过分支一旦命中即写 lastFiredMinute，同分钟不再重复回调。
    for (let offset = 0; offset <= 4; offset++) {
      const at = new Date(MATCH_DATE.getTime() + offset * 60_000);
      scheduler.tick(at);
      scheduler.tick(at);
    }
    // offset 0/1 是入队路径，offset 2/3/4 每分钟一条跳过。
    expect(skips).toEqual(["a", "a", "a"]);
  });

  it("never reports a skip on the normal firing path", () => {
    const skips: string[] = [];
    const runs: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "30 9 * * *")],
      runTask: async (task) => { runs.push(task.id); },
      onSkip: (task) => skips.push(task.id)
    });
    scheduler.tick(MATCH_DATE);
    expect(runs).toEqual(["a"]);
    expect(skips).toEqual([]);
  });

  it("reports today's missed slot at startup when nothing ran", () => {
    const skips: Array<{ id: string; reason: string; at: number }> = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "0 9 * * *")],
      runTask: async () => {},
      onSkip: (task, reason, at) => skips.push({ id: task.id, reason, at }),
      hasRunSince: () => false
    });
    // 09:00 已过、now=10:00，且没有任何运行记录 → 报一次「今日已错过」。
    scheduler.reportMissed(new Date(2026, 8, 15, 10, 0));
    expect(skips).toHaveLength(1);
    expect(skips[0]!.reason).toContain("今日已错过");
    expect(new Date(skips[0]!.at).getHours()).toBe(9);
  });

  it("stays silent when a run already happened at that slot", () => {
    const skips: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "0 9 * * *")],
      runTask: async () => {},
      onSkip: (task) => skips.push(task.id),
      hasRunSince: () => true
    });
    scheduler.reportMissed(new Date(2026, 8, 15, 10, 0));
    expect(skips).toEqual([]);
  });

  it("does not report a slot that just passed (grace window)", () => {
    const skips: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("a", "0 * * * *")],
      runTask: async () => {},
      onSkip: (task) => skips.push(task.id),
      hasRunSince: () => false
    });
    // 10:00:30 时「10:00 命中」刚过去 30 秒：正常触发可能正在进行，不该报错过。
    scheduler.reportMissed(new Date(2026, 8, 15, 10, 0, 30));
    expect(skips).toEqual([]);
  });

  it("ignores disabled tasks and honors the task timezone", () => {
    const skips: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [
        makeTask("off", "0 9 * * *", false),
        { ...makeTask("tz", "0 9 * * *"), schedule: { kind: "cron", cron: "0 9 * * *", timezone: "Asia/Tokyo" } }
      ],
      runTask: async () => {},
      onSkip: (task) => skips.push(task.id),
      hasRunSince: () => false
    });
    scheduler.reportMissed(new Date(2026, 8, 15, 23, 0));
    expect(skips).toEqual(["tz"]);
  });
});

/**
 * 一次性任务（after/at）：到点触发一次、跨 tick 不重复、改期重新触发；
 * 启动时 start() 立即补投已到期任务；reportMissed 不能把一次性任务报成「今日错过」。
 */
describe("automation scheduler one-shot", () => {
  function oneShot(id: string, scheduledAt: number, overrides: Partial<AutomationTask> = {}): AutomationTask {
    return {
      id,
      name: `一次性 ${id}`,
      schedule: { kind: "at", scheduledAt },
      prompt: "检查一次",
      agentId: "default",
      accessMode: "full",
      enabled: true,
      createdAt: 0,
      ...overrides
    };
  }

  it("fires a due one-shot once and never before its scheduledAt", () => {
    const calls: string[] = [];
    const target = new Date(2026, 9, 21, 15, 30).getTime();
    const scheduler = createAutomationScheduler({
      getTasks: () => [oneShot("a", target)],
      runTask: async (task) => { calls.push(task.id); }
    });
    scheduler.tick(new Date(2026, 9, 21, 15, 29));
    expect(calls).toEqual([]);
    scheduler.tick(new Date(2026, 9, 21, 15, 30));
    expect(calls).toEqual(["a"]);
    // 下一分钟仍 enabled：不应重复入队（scheduledAt 键防重）。
    scheduler.tick(new Date(2026, 9, 21, 15, 31));
    expect(calls).toEqual(["a"]);
  });

  it("fires again when the task is rescheduled to a new scheduledAt", async () => {
    const calls: string[] = [];
    const target = new Date(2026, 9, 21, 15, 30).getTime();
    let current = oneShot("a", target);
    const scheduler = createAutomationScheduler({
      getTasks: () => [current],
      runTask: async (task) => { calls.push(task.id); }
    });
    scheduler.tick(new Date(2026, 9, 21, 15, 30));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["a"]);
    current = oneShot("a", target + 60_000);
    scheduler.refresh();
    scheduler.tick(new Date(2026, 9, 21, 15, 31));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["a", "a"]);
  });

  it("ignores completed and disabled one-shots", () => {
    const target = new Date(2026, 9, 21, 15, 30).getTime();
    const calls: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [
        oneShot("done", target, { completedAt: target }),
        oneShot("off", target, { enabled: false })
      ],
      runTask: async (task) => { calls.push(task.id); }
    });
    scheduler.tick(new Date(2026, 9, 21, 16, 0));
    expect(calls).toEqual([]);
  });

  it("start() immediately catches up an overdue one-shot", async () => {
    const calls: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [oneShot("overdue", Date.now() - 60_000)],
      runTask: async (task) => { calls.push(task.id); }
    });
    scheduler.start();
    scheduler.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["overdue"]);
  });

  it("never reports a one-shot as a missed cron occurrence", () => {
    const skips: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [oneShot("a", Date.now() - 3_600_000)],
      runTask: async () => {},
      onSkip: (task) => skips.push(task.id),
      hasRunSince: () => false
    });
    scheduler.reportMissed(new Date());
    expect(skips).toEqual([]);
  });
});

describe("automation scheduler concurrency, workspace lock, dispatch and catchup", () => {
  function wsTask(id: string, workspace: string, overrides: Partial<AutomationTask> = {}): AutomationTask {
    return {
      ...makeTask(id, "30 9 * * *"),
      workspace,
      ...overrides
    };
  }

  it("runs tasks across different workspaces concurrently up to maxConcurrent while serializing the same workspace", async () => {
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const scheduler = createAutomationScheduler({
      getTasks: () => [
        wsTask("a1", "D:\\repo-a"),
        wsTask("a2", "D:\\repo-a"),
        wsTask("b1", "D:\\repo-b"),
        wsTask("c1", "D:\\repo-c")
      ],
      getMaxConcurrent: () => 2,
      runTask: (task) => new Promise<void>((resolve) => {
        started.push(task.id);
        gates.set(task.id, resolve);
      })
    });

    scheduler.tick(MATCH_DATE);
    // a2 shares repo-a with a1 so scheduler skips over a2 and runs b1 concurrently!
    expect(started).toEqual(["a1", "b1"]);
    const snap1 = scheduler.snapshot();
    expect(snap1.active.map((item) => item.task.id)).toEqual(["a1", "b1"]);
    expect(snap1.queued.map((item) => ({ id: item.task.id, reason: item.waitingFor }))).toEqual([
      { id: "a2", reason: "同工作区执行中" },
      { id: "c1", reason: "等待并发槽位" }
    ]);

    // Finish a1 → both a2 (same workspace now free) and c1 eligible; FIFO picks a2 next.
    gates.get("a1")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["a1", "b1", "a2"]);

    // Finish b1 → c1 starts.
    gates.get("b1")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["a1", "b1", "a2", "c1"]);

    gates.get("a2")!();
    gates.get("c1")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(scheduler.draining()).toBe(false);
  });

  it("supports explicit enqueue for dispatch and cancelQueued before execution starts", async () => {
    const started: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const scheduler = createAutomationScheduler({
      getTasks: () => [],
      getMaxConcurrent: () => 1,
      runTask: (task) => new Promise<void>((resolve) => {
        started.push(task.id);
        if (task.id === "d1") releaseFirst = resolve;
        else resolve();
      })
    });

    expect(scheduler.enqueue(wsTask("d1", "D:\\repo-a"), "dispatch")).toEqual({ accepted: true });
    expect(scheduler.enqueue(wsTask("d2", "D:\\repo-b"), "dispatch")).toEqual({ accepted: true });
    expect(scheduler.enqueue(wsTask("d2", "D:\\repo-b"), "dispatch").accepted).toBe(false);
    expect(started).toEqual(["d1"]);
    expect(scheduler.cancelQueued("d2")).toBe(true);
    expect(scheduler.cancelQueued("d2")).toBe(false);

    releaseFirst!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["d1"]);
    expect(scheduler.draining()).toBe(false);
  });

  it("catches up a missed cron task within 4h when misfirePolicy is catchup, otherwise skips", async () => {
    const caughtUp: string[] = [];
    const skipped: string[] = [];
    const started: string[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => [
        wsTask("recent-catchup", "D:\\repo-a", { schedule: { kind: "cron", cron: "0 9 * * *" }, misfirePolicy: "catchup" }),
        wsTask("stale-catchup", "D:\\repo-b", { schedule: { kind: "cron", cron: "0 3 * * *" }, misfirePolicy: "catchup" }),
        wsTask("default-skip", "D:\\repo-c", { schedule: { kind: "cron", cron: "0 9 * * *" } })
      ],
      getMaxConcurrent: () => 2,
      runTask: async (task) => { started.push(task.id); },
      onCatchup: (task) => caughtUp.push(task.id),
      onSkip: (task) => skipped.push(task.id),
      hasRunSince: () => false
    });

    // At 10:30, 09:00 is 1.5h ago (within 4h catchup), 03:00 is 7.5h ago (too old -> skip).
    scheduler.reportMissed(new Date(2026, 8, 15, 10, 30));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(caughtUp).toEqual(["recent-catchup"]);
    expect(started).toEqual(["recent-catchup"]);
    expect(skipped).toEqual(["stale-catchup", "default-skip"]);
  });

  it("appends extra instructions to a queued task prompt before it starts running", async () => {
    let releaseFirst: (() => void) | undefined;
    const prompts: Record<string, string> = {};
    const scheduler = createAutomationScheduler({
      getTasks: () => [],
      getMaxConcurrent: () => 2,
      runTask: async (task) => {
        prompts[task.id] = task.prompt;
        if (task.id === "d1") {
          await new Promise<void>((resolve) => { releaseFirst = resolve; });
        }
      }
    });

    scheduler.enqueue(wsTask("d1", "D:\\repo-a", { prompt: "任务一" }), "dispatch");
    scheduler.enqueue(wsTask("d2", "D:\\repo-a", { prompt: "任务二" }), "dispatch");
    const updated = scheduler.appendQueuedPrompt("d2", "顺便补一份单测");
    expect(updated?.prompt).toContain("任务二");
    expect(updated?.prompt).toContain("顺便补一份单测");
    expect(scheduler.appendQueuedPrompt("d1", "已在运行不应命中队列")).toBeUndefined();

    releaseFirst!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(prompts.d2).toContain("顺便补一份单测");
  });

  it("allows concurrent read-only tasks on the same workspace while serializing write tasks, and isolates worktree tasks", async () => {
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const scheduler = createAutomationScheduler({
      getTasks: () => [],
      getMaxConcurrent: () => 3,
      runTask: (task) => new Promise<void>((resolve) => {
        started.push(task.id);
        gates.set(task.id, resolve);
      })
    });

    scheduler.enqueue(wsTask("r1", "D:\\repo-a", { accessMode: "read-only" }), "dispatch");
    scheduler.enqueue(wsTask("r2", "D:\\repo-a", { accessMode: "read-only" }), "dispatch");
    scheduler.enqueue(wsTask("w1", "D:\\repo-a", { accessMode: "workspace" }), "dispatch");
    // 两路只读同工作区可共享并行，写任务 w1 需等待只读释放。
    expect(started).toEqual(["r1", "r2"]);

    gates.get("r1")!();
    gates.get("r2")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["r1", "r2", "w1"]);

    // 启用 worktreeIsolation 的写任务不与同仓库普通写任务冲突，可并行启动。
    scheduler.enqueue(wsTask("wt1", "D:\\repo-a", { accessMode: "workspace", worktreeIsolation: true }), "dispatch");
    expect(started).toEqual(["r1", "r2", "w1", "wt1"]);

    gates.get("w1")!();
    gates.get("wt1")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(scheduler.draining()).toBe(false);
  });

  it("gives high-priority user followups a +1 interactive slot and respects global pause/resume", async () => {
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const scheduler = createAutomationScheduler({
      getTasks: () => [],
      getMaxConcurrent: () => 1,
      runTask: (task) => new Promise<void>((resolve) => {
        started.push(task.id);
        gates.set(task.id, resolve);
      })
    });

    scheduler.enqueue(wsTask("bg-1", "D:\\repo-a"), "dispatch");
    scheduler.enqueue(wsTask("bg-2", "D:\\repo-b"), "dispatch");
    expect(started).toEqual(["bg-1"]);

    // 高优先级追问在 maxConcurrent=1 满载时可动用 +1 交互槽位立即启动！
    scheduler.enqueue(wsTask("rework-1", "D:\\repo-c"), "manual", { priority: "high" });
    expect(started).toEqual(["bg-1", "rework-1"]);

    // 暂停调度：已运行的不中断，新入队与排队中的暂不启动。
    scheduler.setPaused(true);
    expect(scheduler.snapshot().paused).toBe(true);
    expect(scheduler.snapshot().queued[0]?.waitingFor).toBe("调度已暂停");
    gates.get("bg-1")!();
    gates.get("rework-1")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["bg-1", "rework-1"]);

    // 恢复调度后立刻拉起排队任务。
    scheduler.setPaused(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["bg-1", "rework-1", "bg-2"]);
    gates.get("bg-2")!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(scheduler.draining()).toBe(false);
  });

  it("wakes one-shot tasks promptly via dedicated timer instead of waiting 60s poll", async () => {
    const calls: string[] = [];
    let tasks: AutomationTask[] = [];
    const scheduler = createAutomationScheduler({
      getTasks: () => tasks,
      runTask: async (task) => { calls.push(task.id); }
    });
    scheduler.start();
    try {
      tasks = [{
        id: "soon-1",
        name: "短延时提醒",
        schedule: { kind: "after", afterSeconds: 1, scheduledAt: Date.now() + 60 },
        prompt: "检查进度",
        agentId: "default",
        sessionId: "sess-1",
        accessMode: "full",
        enabled: true,
        createdAt: Date.now()
      }];
      scheduler.refresh();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(calls).toEqual(["soon-1"]);
    } finally {
      scheduler.stop();
    }
  });

  it("delivers session-bound reminders even when background dispatch is paused or at concurrency limit", async () => {
    const started: string[] = [];
    let releaseBg: (() => void) | undefined;
    const scheduler = createAutomationScheduler({
      getTasks: () => [],
      getMaxConcurrent: () => 1,
      runTask: (task) => new Promise<void>((resolve) => {
        started.push(task.id);
        if (task.id === "bg-1") releaseBg = resolve;
        else resolve();
      })
    });

    scheduler.enqueue(wsTask("bg-1", "D:\\repo-a"), "dispatch");
    scheduler.setPaused(true);
    scheduler.enqueue(wsTask("bg-2", "D:\\repo-b"), "dispatch");
    const reminder: AutomationTask = {
      id: "rem-1",
      name: "5 分钟后提醒",
      schedule: { kind: "after", afterSeconds: 300, scheduledAt: Date.now() },
      prompt: "检查后台任务",
      agentId: "default",
      sessionId: "sess-owner",
      accessMode: "full",
      enabled: true,
      createdAt: Date.now()
    };
    scheduler.enqueue(reminder, "cron");
    expect(started).toEqual(["bg-1", "rem-1"]);
    expect(scheduler.snapshot().queued.map((item) => item.task.id)).toEqual(["bg-2"]);

    releaseBg!();
    scheduler.setPaused(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(["bg-1", "rem-1", "bg-2"]);
  });

  it("never emits skip on non-matching minutes for a queued daily/weekly cron task", () => {
    const skips: string[] = [];
    const daily = makeTask("daily-930", "30 9 * * *");
    const scheduler = createAutomationScheduler({
      getTasks: () => [daily],
      runTask: () => new Promise<void>(() => {}),
      onSkip: (task) => skips.push(task.id)
    });
    scheduler.setPaused(true);
    scheduler.enqueue(daily, "cron");
    // 09:31 / 09:32 / 09:33 均不匹配 `30 9 * * *`，不应每分钟刷 onSkip
    scheduler.tick(new Date(2026, 8, 15, 9, 31));
    scheduler.tick(new Date(2026, 8, 15, 9, 32));
    scheduler.tick(new Date(2026, 8, 15, 9, 33));
    expect(skips).toEqual([]);
    // 真正再次到达 09:30（次日）且仍在排队时才报一次 skip
    scheduler.tick(new Date(2026, 8, 16, 9, 30));
    expect(skips).toEqual(["daily-930"]);
  });

  it("refresh({ preserveMinuteGuard: true }) prevents same-minute duplicate cron firing", async () => {
    let calls = 0;
    const now = new Date();
    const cron = `${now.getMinutes()} ${now.getHours()} * * *`;
    const scheduler = createAutomationScheduler({
      getTasks: () => [makeTask("fast", cron)],
      runTask: async () => { calls += 1; }
    });
    scheduler.tick(now);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(1);
    scheduler.refresh({ preserveMinuteGuard: true });
    scheduler.tick(now);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(1);
  });

  it("stop() prevents queued tasks from launching when an in-flight task finishes", async () => {
    const started: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const scheduler = createAutomationScheduler({
      getTasks: () => [],
      getMaxConcurrent: () => 1,
      runTask: (task) => new Promise<void>((resolve) => {
        started.push(task.id);
        if (task.id === "t1") releaseFirst = resolve;
        else resolve();
      })
    });
    scheduler.enqueue(wsTask("t1", "D:\\repo-a"), "manual");
    scheduler.enqueue(wsTask("t2", "D:\\repo-b"), "manual");
    expect(started).toEqual(["t1"]);
    scheduler.stop();
    releaseFirst!();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual(["t1"]);
  });
});
