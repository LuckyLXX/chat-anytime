/**
 * MCP 状态板刷新（向活跃会话注入 `/mcp`）的准入与节流。
 *
 * 背景（2026-11-27「一条命令不停从飞书重复进来」的根因）：
 * `refreshMcpCatalog()` 靠向活跃会话 `session.prompt("/mcp")`，让 Pi 的 MCP 扩展把
 * 状态板经 notify 推回来。Pi 的 `prompt()` 只对**注册了该扩展命令**的会话把 `/mcp`
 * 当命令消费（零模型调用、不写 JSONL）；没装 MCP 扩展的会话会把它当**普通用户消息**
 * ——写进会话 JSONL 并跑一个完整模型回合。
 *
 * personal 主线的 `extensionFactories` 明确跳过 MCP 两层（`options.personalMode ? [] :
 * [...]`，见 pi-runtime 的 createSession），而它同时挂着 im 标记（回合镜像到飞书）。
 * 于是每刷新一次，用户在飞书就多看到一条 `/mcp` 回显 + 一张答案卡。现场实测：一条
 * personal 主线里 8 条用户消息是 `/mcp`（2026-11-27 07:27:35～07:52:29），用户明确
 * 表示自己从未发过这条命令。
 *
 * 三道闸：
 * 1. 目标会话没有 `/mcp` 命令（没装 MCP 扩展层）⇒ 绝不注入（本地按配置重建摘要即可，
 *    面板语义够用）；
 * 2. 会话被 IM 绑定 ⇒ 不注入（注入的回合会被镜像到手机，被当成「又来一条命令」）；
 * 3. 同一会话 60s 内只放行一次（7 处调用点会互相叠加：会话创建 2.5s/9s 双定时器、
 *    切会话、MCP 配置 watcher、MCP 增删改、MCP 登录）。
 */

/** 同一会话两次注入之间的最小间隔。 */
export const MCP_STATUS_REFRESH_THROTTLE_MS = 60_000;

/** 节流表容量上限（会话数多时按插入顺序淘汰，绝不让它无限长）。 */
export const MCP_STATUS_REFRESH_MAX_KEYS = 64;

export interface McpStatusPromptGate {
  /**
   * 目标会话是否装了 MCP 扩展层（= 存在 `/mcp` 扩展命令）。
   * 判据用会话自己的桥接控制柄（`record.mcpBridgeControl`）：桥接与 Pi 内置 MCP
   * 扩展**同一个数组里装配**（见 pi-runtime 的 extensionFactories），后者才是
   * `/mcp` 命令的注册方；控制柄不存在 ⇒ 本会话没有该命令。
   */
  commandsAvailable: boolean;
  /** 会话是否被 IM 通道绑定（注入内容会镜像到手机）。 */
  imBound: boolean;
  /** 会话是否正在跑回合（忙时 prompt 会拒绝或排队，等下一轮再刷）。 */
  busy: boolean;
}

/**
 * 是否允许向该会话注入 `/mcp` 刷新状态板。
 * 任一闸不满足就返回 false——调用方退回「按配置重建摘要 + 重推目录」。
 */
export function shouldInjectMcpStatusPrompt(gate: McpStatusPromptGate): boolean {
  if (!gate.commandsAvailable) return false;
  if (gate.imBound) return false;
  if (gate.busy) return false;
  return true;
}

/** 按会话键的滑动窗口节流（只记账，不做 I/O）。 */
export class McpStatusRefreshThrottle {
  private readonly lastAt = new Map<string, number>();

  constructor(
    private readonly windowMs: number = MCP_STATUS_REFRESH_THROTTLE_MS,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** 窗口内首次调用返回 true 并记账；窗口内的重复调用返回 false。 */
  take(key: string): boolean {
    const at = this.now();
    // 每次都顺手清过期项：n 上限 64、清理是 O(n)，代价可忽略，而 size() 才反映
    // 「窗口内活跃的会话数」（否则过期键会一直占着名额）。
    for (const [candidate, seenAt] of this.lastAt) {
      if (at - seenAt >= this.windowMs) this.lastAt.delete(candidate);
    }
    if (this.lastAt.has(key)) return false;
    this.lastAt.set(key, at);
    while (this.lastAt.size > MCP_STATUS_REFRESH_MAX_KEYS) {
      const oldest = this.lastAt.keys().next();
      if (oldest.done) break;
      this.lastAt.delete(oldest.value);
    }
    return true;
  }

  clear(key?: string): void {
    if (key === undefined) this.lastAt.clear();
    else this.lastAt.delete(key);
  }

  size(): number {
    return this.lastAt.size;
  }
}
