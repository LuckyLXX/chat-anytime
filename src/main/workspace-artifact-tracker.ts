import { realpathSync, watch, type FSWatcher } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  ARTIFACT_MTIME_SLACK_MS,
  isPassiveWatchArtifactPath,
  safeRelativePath,
  type WatchedArtifactCandidate
} from "./workspace-preview.js";

interface WatchedEvent {
  relativePath: string;
  observedAt: number;
  eventType: string;
}

const MAX_TRACKED_EVENTS = 512;
const EVENT_TIME_SLACK_MS = 50;
const DEFAULT_SETTLE_MS = 100;
const FALLBACK_MAX_DEPTH = 3;
const FALLBACK_MAX_ENTRIES = 2_000;
const FALLBACK_MAX_RESULTS = 32;

const FALLBACK_IGNORED_DIRS = new Set([
  "node_modules", ".git", ".svn", ".hg", ".next", ".nuxt", ".cache", ".turbo",
  ".vite", ".parcel-cache", "__pycache__", ".pytest_cache", ".mypy_cache",
  ".ruff_cache", ".venv", "venv", ".tox", ".gradle",
  "dist", "out", "build", "coverage", "target", ".pidesktop",
  "playwright-report", "test-results", ".idea", ".vscode"
]);

/**
 * 实时工作区交付产物追踪器（无 Electron 依赖，纯 Node fs 实现）：
 *
 * 在回合运行期间（`agent_start` / `tool_execution_start` → `agent_settled` / `dispose`）
 * 挂载单份工作区级递归 `fs.watch`，捕获脚本/MCP/子代理静默写盘且未打印路径的图片、PDF、
 * Office 文档、压缩包、音视频等交付资产；空闲态立即关闭句柄（Windows 下不锁目录）。
 *
 * 降级与防误报：
 * - 非资产扩展名、构建/依赖/缓存/内部 `.pidesktop` 目录与临时文件在回调入口 O(1) 丢弃；
 * - 若平台不支持递归 `fs.watch` 或触发 `ENOSPC`，自动回落到浅层有界目录扫描；
 * - 显式 `write`/`edit` 工具修改的文件登记为排除项，避免并发或紧邻的 `bash` 重复认领。
 */
export class WorkspaceArtifactTracker {
  private workspace?: string;
  private rootReal?: string;
  private watcher?: FSWatcher;
  private watchActive = false;
  private events = new Map<string, WatchedEvent>();
  private explicitWrites = new Map<string, number>();
  private pendingResolvers = new Set<() => void>();
  private readonly defaultSettleMs: number;

  constructor(options?: { defaultSettleMs?: number }) {
    this.defaultSettleMs = options?.defaultSettleMs ?? DEFAULT_SETTLE_MS;
  }

  /** 当前是否已成功挂载递归监听（供测试与降级路径观测）。 */
  get isWatching(): boolean {
    return this.watchActive;
  }

  /** 启动或复用指定工作区的递归监听；空闲前请调用 `stop()` 释放目录句柄。 */
  start(workspace: string | undefined): void {
    if (!workspace?.trim()) return;
    const resolved = resolve(workspace);
    if (this.workspace === resolved && this.watcher) return;
    this.stop();
    this.workspace = resolved;
    let realRoot = resolved;
    try {
      realRoot = realpathSync(resolved);
    } catch {
      realRoot = resolved;
    }
    this.rootReal = realRoot;
    this.events.clear();
    this.explicitWrites.clear();

    try {
      const watcher = watch(realRoot, { recursive: true, persistent: false }, (eventType, rawFilename) => {
        if (!rawFilename) return;
        const normalized = String(rawFilename).replaceAll("\\", "/").replace(/^\.\//u, "");
        if (!normalized || normalized.startsWith("/") || normalized.split("/").includes("..")) return;
        if (!isPassiveWatchArtifactPath(normalized)) return;
        const key = normalized.toLowerCase();
        const now = Date.now();
        // 删除旧键再插入，维持 Map 迭代顺序近似最新时间，便于超限时淘汰最早条目。
        if (this.events.has(key)) this.events.delete(key);
        this.events.set(key, {
          relativePath: normalized,
          observedAt: now,
          eventType: String(eventType || "change")
        });
        if (this.events.size > MAX_TRACKED_EVENTS) {
          const oldestKey = this.events.keys().next().value;
          if (oldestKey !== undefined) this.events.delete(oldestKey);
        }
      });
      watcher.on("error", () => {
        this.watchActive = false;
        this.closeWatcherOnly();
      });
      this.watcher = watcher;
      this.watchActive = true;
    } catch {
      this.watcher = undefined;
      this.watchActive = false;
    }
  }

  /** 登记显式 `write`/`edit` 工具落盘路径，防止紧邻或并发的产出型工具重复归因。 */
  recordExplicitWrite(relativePath: string | undefined, at = Date.now()): void {
    if (!relativePath) return;
    const key = relativePath.replaceAll("\\", "/").toLowerCase();
    this.explicitWrites.set(key, at);
    if (this.explicitWrites.size > 256) {
      const oldestKey = this.explicitWrites.keys().next().value;
      if (oldestKey !== undefined) this.explicitWrites.delete(oldestKey);
    }
  }

  /**
   * 收集某次产出型工具执行窗口（`startedAt` 之后）内捕获到的工作区资产候选。
   * 等待一小段沉降窗口（默认 100ms）让操作系统内核刷新尾帧事件；监听不可用时回落浅层扫描。
   */
  async collectSince(
    startedAt: number,
    options?: { workspace?: string; settleMs?: number; excludePaths?: ReadonlySet<string> }
  ): Promise<WatchedArtifactCandidate[]> {
    const targetWorkspace = options?.workspace ? resolve(options.workspace) : this.workspace;
    if (!targetWorkspace) return [];
    const settleMs = options?.settleMs ?? this.defaultSettleMs;
    if (this.watchActive && settleMs > 0) {
      await this.waitSettle(settleMs);
    }
    const minObservedAt = startedAt - EVENT_TIME_SLACK_MS;
    const results: WatchedArtifactCandidate[] = [];
    const seen = new Set<string>();

    if (this.watchActive && this.workspace === targetWorkspace) {
      for (const [key, event] of this.events.entries()) {
        if (event.observedAt < minObservedAt) continue;
        if (options?.excludePaths?.has(key)) continue;
        const explicitAt = this.explicitWrites.get(key);
        if (explicitAt !== undefined && Math.abs(event.observedAt - explicitAt) <= 1_000) continue;
        seen.add(key);
        results.push({ relativePath: event.relativePath, eventType: event.eventType });
      }
      return results;
    }

    // 监听未激活（例如 Linux inotify 耗尽或网络盘）：回落浅层有界目录扫描。
    const scanned = await scanWorkspaceRecentArtifacts(targetWorkspace, startedAt - ARTIFACT_MTIME_SLACK_MS);
    for (const item of scanned) {
      const key = item.relativePath.toLowerCase();
      if (seen.has(key) || options?.excludePaths?.has(key)) continue;
      const explicitAt = this.explicitWrites.get(key);
      if (explicitAt !== undefined && explicitAt >= minObservedAt) continue;
      seen.add(key);
      results.push(item);
    }
    return results;
  }

  /** 停止监听并释放句柄与缓存（回合结束或会话销毁时调用）。 */
  stop(): void {
    this.closeWatcherOnly();
    this.watchActive = false;
    this.workspace = undefined;
    this.rootReal = undefined;
    this.events.clear();
    this.explicitWrites.clear();
    for (const resolvePending of this.pendingResolvers) resolvePending();
    this.pendingResolvers.clear();
  }

  private closeWatcherOnly(): void {
    if (!this.watcher) return;
    try {
      this.watcher.close();
    } catch {
      // best-effort
    }
    this.watcher = undefined;
  }

  private waitSettle(ms: number): Promise<void> {
    return new Promise((resolveDone) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.pendingResolvers.delete(finish);
        resolveDone();
      };
      const timer = setTimeout(finish, ms);
      (timer as unknown as { unref?: () => void }).unref?.();
      this.pendingResolvers.add(finish);
    });
  }
}

/** 递归监听不可用时的有界浅层兜底扫描（最多 3 层 / 2000 条目，跳过构建与缓存目录）。 */
export async function scanWorkspaceRecentArtifacts(
  workspace: string,
  minModifiedAt: number,
  maxResults = FALLBACK_MAX_RESULTS
): Promise<WatchedArtifactCandidate[]> {
  const rootReal = await realpath(resolve(workspace)).catch(() => undefined);
  if (!rootReal) return [];
  const found: WatchedArtifactCandidate[] = [];
  const seen = new Set<string>();
  const queue: Array<{ rel: string; depth: number }> = [{ rel: "", depth: 0 }];
  let inspected = 0;

  while (queue.length > 0 && found.length < maxResults && inspected < FALLBACK_MAX_ENTRIES) {
    const { rel, depth } = queue.shift()!;
    const dirAbs = rel ? resolve(rootReal, ...rel.split("/")) : rootReal;
    const dirents = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    for (const dirent of dirents) {
      if (found.length >= maxResults || inspected >= FALLBACK_MAX_ENTRIES) break;
      inspected += 1;
      if (!dirent.name || dirent.name.startsWith(".") || FALLBACK_IGNORED_DIRS.has(dirent.name)) continue;
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        if (depth < FALLBACK_MAX_DEPTH) queue.push({ rel: childRel, depth: depth + 1 });
        continue;
      }
      if (!dirent.isFile()) continue;
      if (!isPassiveWatchArtifactPath(childRel)) continue;
      const key = childRel.toLowerCase();
      if (seen.has(key)) continue;
      const candidate = resolve(rootReal, ...childRel.split("/"));
      const info = await stat(candidate).catch(() => undefined);
      if (!info?.isFile() || info.mtimeMs < minModifiedAt) continue;
      const real = await realpath(candidate).catch(() => candidate);
      if (real !== rootReal && !safeRelativePath(rootReal, real)) continue;
      seen.add(key);
      found.push({ relativePath: childRel, eventType: "change" });
    }
  }
  return found;
}
