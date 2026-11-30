import type { RuntimeCommand } from "../shared/protocol.js";

/**
 * 协调桌面分屏 (`session.watch`) 与远程移动端 (`session.subscribe`) 的订阅引用计数。
 *
 * 解决两个真源冲突：
 * 1. `pi-runtime.ts` 的 `renderedSessions` / `hiddenPaneSessions` 是扁平 Set，桌面与手机
 *    同时看同一会话时，一方发 `watch: false` 或 `hidden: true` 会把另一方推送直接掐断；
 * 2. 桌面切换激活会话或最大化格时，若有手机在看，必须保留 watch 且抑制 `hidden: true`。
 */
export class RemoteWatchCoordinator {
  private readonly desktopWatched = new Set<string>();
  private readonly desktopHidden = new Set<string>();
  private readonly remoteWatched = new Map<string, Set<string>>();

  private isRemoteActive(sessionId: string): boolean {
    const clients = this.remoteWatched.get(sessionId);
    return Boolean(clients && clients.size > 0);
  }

  private effectiveState(sessionId: string): { watched: boolean; hidden: boolean } {
    const remote = this.isRemoteActive(sessionId);
    const desktop = this.desktopWatched.has(sessionId);
    const watched = remote || desktop;
    // 只要有任何远程客户端正在观看该会话，绝不下发 hidden: true
    const hidden = watched && !remote && desktop && this.desktopHidden.has(sessionId);
    return { watched, hidden };
  }

  private diffEmit(
    sessionId: string,
    before: { watched: boolean; hidden: boolean },
    after: { watched: boolean; hidden: boolean }
  ): RuntimeCommand[] {
    if (!after.watched) {
      if (!before.watched) return [];
      return [{ type: "session.watch", sessionId, watch: false }];
    }
    if (!before.watched || before.hidden !== after.hidden) {
      return [{
        type: "session.watch",
        sessionId,
        watch: true,
        ...(after.hidden ? { hidden: true } : {})
      }];
    }
    return [];
  }

  /** 处理桌面渲染端发来的 session.watch 命令，返回真正需要下发给 utility 的命令列表。 */
  setDesktopWatch(sessionId: string, watch: boolean, hidden?: boolean): RuntimeCommand[] {
    const before = this.effectiveState(sessionId);
    if (!watch) {
      this.desktopWatched.delete(sessionId);
      this.desktopHidden.delete(sessionId);
    } else {
      this.desktopWatched.add(sessionId);
      if (hidden) this.desktopHidden.add(sessionId);
      else this.desktopHidden.delete(sessionId);
    }
    const after = this.effectiveState(sessionId);
    return this.diffEmit(sessionId, before, after);
  }

  /** 手机端订阅某个会话。返回需要下发给 utility 的命令。 */
  subscribeRemote(clientId: string, sessionId: string): RuntimeCommand[] {
    const before = this.effectiveState(sessionId);
    let set = this.remoteWatched.get(sessionId);
    if (!set) {
      set = new Set<string>();
      this.remoteWatched.set(sessionId, set);
    }
    set.add(clientId);
    const after = this.effectiveState(sessionId);
    return this.diffEmit(sessionId, before, after);
  }

  /** 手机端取消订阅某个会话。 */
  unsubscribeRemote(clientId: string, sessionId: string): RuntimeCommand[] {
    const before = this.effectiveState(sessionId);
    const set = this.remoteWatched.get(sessionId);
    if (set) {
      set.delete(clientId);
      if (set.size === 0) this.remoteWatched.delete(sessionId);
    }
    const after = this.effectiveState(sessionId);
    return this.diffEmit(sessionId, before, after);
  }

  /** 手机端断线时清理该客户端的所有订阅。 */
  releaseClient(clientId: string): RuntimeCommand[] {
    const out: RuntimeCommand[] = [];
    for (const sessionId of [...this.remoteWatched.keys()]) {
      out.push(...this.unsubscribeRemote(clientId, sessionId));
    }
    return out;
  }

  /** 返回当前被任何远程客户端订阅的会话 ID 列表。 */
  listRemoteWatchedSessionIds(): string[] {
    return [...this.remoteWatched.keys()];
  }

  /** 返回订阅某会话的远程客户端 ID 列表。 */
  clientsWatching(sessionId: string): string[] {
    return [...(this.remoteWatched.get(sessionId) ?? [])];
  }
}
