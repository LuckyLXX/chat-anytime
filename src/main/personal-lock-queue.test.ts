import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PERSONAL_LOCK_QUEUE_MAX_ITEMS,
  PERSONAL_LOCK_QUEUE_TTL_MS,
  PersonalLockQueueStore
} from "./personal-lock-queue.js";

const tempDirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-lock-queue-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("PersonalLockQueueStore (P3.3)", () => {
  it("persists deferred tasks across restarts, deduplicates by sessionId, and drains atomically", () => {
    const dir = makeDir();
    const file = join(dir, "deferred-unlock.json");
    let clock = 1_700_000_000_000;

    const store1 = new PersonalLockQueueStore(file, () => clock);
    const first = store1.enqueue({
      sessionId: "sess-1",
      agentId: "ops",
      workspace: "D:/work/app",
      toolName: "computer_observe",
      reason: "锁屏挂起：截图检查弹窗",
      imSessionKey: "feishu:bot1:ou_1"
    });
    expect(first.created).toBe(true);
    expect(first.count).toBe(1);

    // 同一会话重复触发不重复堆叠，而是更新最新工具名
    clock += 5_000;
    const second = store1.enqueue({
      sessionId: "sess-1",
      agentId: "ops",
      workspace: "D:/work/app",
      toolName: "computer_act",
      reason: "锁屏挂起：点击确认",
      imSessionKey: "feishu:bot1:ou_1"
    });
    expect(second.created).toBe(false);
    expect(second.count).toBe(1);
    expect(second.item.toolName).toBe("computer_act");

    // 模拟重启重新加载并解锁 drain
    const store2 = new PersonalLockQueueStore(file, () => clock + 10_000);
    expect(store2.list()).toHaveLength(1);
    const drained = store2.drain();
    expect(drained).toHaveLength(1);
    expect(drained[0]).toMatchObject({ sessionId: "sess-1", toolName: "computer_act", imSessionKey: "feishu:bot1:ou_1" });
    expect(store2.list()).toHaveLength(0);

    // 再次加载确认已落盘清空
    const store3 = new PersonalLockQueueStore(file, () => clock + 20_000);
    expect(store3.list()).toHaveLength(0);
  });

  it("prunes expired items beyond 24h TTL and caps queue size", () => {
    const dir = makeDir();
    const file = join(dir, "deferred-unlock.json");
    let clock = 1_700_000_000_000;
    const store = new PersonalLockQueueStore(file, () => clock);

    for (let i = 0; i < PERSONAL_LOCK_QUEUE_MAX_ITEMS + 4; i += 1) {
      store.enqueue({
        sessionId: `sess-${i}`,
        toolName: "computer_observe",
        reason: `task-${i}`
      });
    }
    expect(store.list()).toHaveLength(PERSONAL_LOCK_QUEUE_MAX_ITEMS);
    expect(store.list()[0]!.sessionId).toBe("sess-4");

    clock += PERSONAL_LOCK_QUEUE_TTL_MS + 1_000;
    expect(store.drain()).toHaveLength(0);
  });
});
