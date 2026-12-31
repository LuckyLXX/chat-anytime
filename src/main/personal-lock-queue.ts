import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { writeJsonAtomic } from "./settings-store.js";

/**
 * 锁屏待解锁队列（P3.3 `deferredUntilUnlock`）：
 *
 * 当本机处于锁屏状态（`powerMonitor` `lock-screen`），而远程 IM / 定时任务 / 后台助手
 * 尝试调用桌面 GUI 工具（`computer_*`）时，与其硬撞 UAC/黑屏报错，不如把待恢复项
 * 原子持久化到 `<agentDir>/pidesktop-personal/deferred-unlock.json`。
 *
 * 一旦用户解锁电脑（`unlock-screen`），运行时自动取出未过期条目，主动通知用户或恢复执行。
 */

export const PERSONAL_LOCK_QUEUE_MAX_ITEMS = 20;
export const PERSONAL_LOCK_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

export interface DeferredUnlockTask {
  id: string;
  sessionId: string;
  agentId?: string;
  workspace?: string;
  toolName: string;
  reason: string;
  imSessionKey?: string;
  createdAt: number;
}

interface PersistedLockQueue {
  version: 1;
  items: DeferredUnlockTask[];
}

export function personalLockQueuePath(agentDir: string): string {
  return join(agentDir, "pidesktop-personal", "deferred-unlock.json");
}

function normalizeTask(raw: unknown): DeferredUnlockTask | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : undefined;
  const sessionId = typeof obj.sessionId === "string" && obj.sessionId.trim() ? obj.sessionId.trim() : undefined;
  const toolName = typeof obj.toolName === "string" && obj.toolName.trim() ? obj.toolName.trim() : undefined;
  const reason = typeof obj.reason === "string" && obj.reason.trim() ? obj.reason.trim() : undefined;
  const createdAt = typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : undefined;
  if (!id || !sessionId || !toolName || !reason || createdAt === undefined) return undefined;
  return {
    id,
    sessionId,
    ...(typeof obj.agentId === "string" && obj.agentId.trim() ? { agentId: obj.agentId.trim() } : {}),
    ...(typeof obj.workspace === "string" && obj.workspace.trim() ? { workspace: obj.workspace.trim() } : {}),
    toolName,
    reason,
    ...(typeof obj.imSessionKey === "string" && obj.imSessionKey.trim() ? { imSessionKey: obj.imSessionKey.trim() } : {}),
    createdAt
  };
}

export class PersonalLockQueueStore {
  private items: DeferredUnlockTask[] | undefined;

  constructor(
    private readonly filePath?: string,
    private readonly now: () => number = () => Date.now()
  ) {}

  private load(): DeferredUnlockTask[] {
    if (this.items) return this.items;
    const loaded: DeferredUnlockTask[] = [];
    if (this.filePath) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PersistedLockQueue>;
        const rawList = Array.isArray(parsed?.items) ? parsed.items : [];
        const cutoff = this.now() - PERSONAL_LOCK_QUEUE_TTL_MS;
        for (const raw of rawList) {
          const item = normalizeTask(raw);
          if (item && item.createdAt >= cutoff) loaded.push(item);
        }
      } catch {
        /* 首次或损坏文件按空队列起步 */
      }
    }
    this.items = loaded.slice(-PERSONAL_LOCK_QUEUE_MAX_ITEMS);
    return this.items;
  }

  private persist(): void {
    if (!this.filePath || !this.items) return;
    try {
      writeJsonAtomic(this.filePath, { version: 1, items: this.items } satisfies PersistedLockQueue);
    } catch {
      /* 写盘失败不中断主流程 */
    }
  }

  private pruneExpired(): DeferredUnlockTask[] {
    const list = this.load();
    const cutoff = this.now() - PERSONAL_LOCK_QUEUE_TTL_MS;
    const kept = list.filter((item) => item.createdAt >= cutoff);
    if (kept.length !== list.length) {
      this.items = kept;
      this.persist();
    }
    return this.items!;
  }

  list(): DeferredUnlockTask[] {
    return [...this.pruneExpired()];
  }

  /**
   * 按 sessionId 去重入队（同一锁屏会话内连续尝试多次桌面操作只保留最新一条）。
   */
  enqueue(input: Omit<DeferredUnlockTask, "id" | "createdAt"> & { createdAt?: number }): {
    created: boolean;
    item: DeferredUnlockTask;
    count: number;
  } {
    const list = this.pruneExpired();
    const createdAt = input.createdAt ?? this.now();
    const existingIdx = list.findIndex((item) => item.sessionId === input.sessionId);
    if (existingIdx >= 0) {
      const updated: DeferredUnlockTask = {
        ...list[existingIdx]!,
        ...input,
        createdAt
      };
      list.splice(existingIdx, 1);
      list.push(updated);
      this.persist();
      return { created: false, item: updated, count: list.length };
    }
    const item: DeferredUnlockTask = {
      id: `unlock-${randomUUID().slice(0, 8)}`,
      ...input,
      createdAt
    };
    list.push(item);
    if (list.length > PERSONAL_LOCK_QUEUE_MAX_ITEMS) {
      list.splice(0, list.length - PERSONAL_LOCK_QUEUE_MAX_ITEMS);
    }
    this.persist();
    return { created: true, item, count: list.length };
  }

  /** 解锁时原子取出全部未过期挂起项并清空队列。 */
  drain(): DeferredUnlockTask[] {
    const valid = this.pruneExpired();
    if (valid.length === 0) return [];
    const drained = [...valid];
    this.items = [];
    this.persist();
    return drained;
  }

  clear(): void {
    this.items = [];
    this.persist();
  }
}
