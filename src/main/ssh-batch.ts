import { createHash, randomUUID } from "node:crypto";

import {
  SSH_BATCH_GLOBAL_CONCURRENCY,
  SSH_BATCH_KEEP_BATCHES,
  SSH_BATCH_MAX_HOSTS,
  SSH_BATCH_MAX_TIMEOUT_MS,
  SSH_BATCH_OUTPUT_LIMIT_CHARS,
  batchOutputPreview,
  batchTotals,
  clampBatchConcurrency,
  clampBatchTimeout,
  detectDangerousCommands,
  validateBatchCommand,
  type SshBatchCommand,
  type SshBatchCommandResult,
  type SshBatchDetail,
  type SshBatchFailure,
  type SshBatchHostRow,
  type SshBatchHostStatus,
  type SshBatchSource,
  type SshBatchSummary
} from "../shared/ssh-batch.js";
import { sshEndpointKey } from "../shared/ssh-triage.js";
import type { SshBackgroundCommandOptions, SshBackgroundCommandResult } from "./ssh-connections.js";
import type { SshHostStore } from "./ssh-host-store.js";

/**
 * SSH 批量执行（batch exec）主进程实现：批次调度 + 后台短连接 + 结果有界化。
 *
 * 关键取舍（对应需求 A/B/D）：
 *
 * 1. **不开终端标签、不占交互连接上限**：每台主机走注入的 `exec`（真实实现 =
 *    `SshConnectionManager.runBackgroundCommand`：临时 `Client → exec → 关闭`，
 *    没有 PTY shell，也不进 `SSH_MAX_CONNECTIONS` 的那张 Map）。主机再多也只是排队。
 * 2. **并发有界**：每批自己的 `concurrency`（1–10，缺省 4）+ 全局总闸
 *    `SSH_BATCH_GLOBAL_CONCURRENCY`（多批并存时的上限）；其余排队，取消即不再启动。
 * 3. **失败隔离**：每台独立 `Promise`、独立超时（1–600 秒）、独立输出截尾
 *    （stdout/stderr 各自 16KB 尾部）。一台连不上不影响其它台，退出码非 0 只标
 *    `failed`（连接是好的），采集层失败才标 `error` 并给 `failure` 层因。
 * 4. **有界内存**：批次只留在进程内、按 `SSH_BATCH_KEEP_BATCHES` 裁剪（活动批次不裁）；
 *    列表/进度帧只带行摘要，输出正文要 `detail(batchId, hostId)` 单独取。
 * 5. **危险命令二次确认**：`detectDangerousCommands` 命中且请求没带
 *    `confirmDangerous: true` 时**直接拒绝**（把主机数与前几台主机名列进错误文案）。
 *    渲染端据此弹确认框，AI 侧必须自己问过用户再传这个标志——不靠模型记性。
 * 6. **排队期间改主机不会误连**：创建批次时快照 `username@host:port`，真正连之前再比
 *    一次；不一致就不连（与 triage 同口径）。
 *
 * 纯逻辑 + 注入 exec / hostStore / 时钟，可单测（见 ssh-batch.test.ts）。
 */

/** 采集通道注入签名（真实实现 = SshConnectionManager.runBackgroundCommand）。 */
export type SshBatchExec = (hostId: string, command: string, options?: SshBackgroundCommandOptions) => Promise<SshBackgroundCommandResult>;

export interface SshBatchManagerDeps {
  hostStore: Pick<SshHostStore, "get" | "list" | "listGroups">;
  exec: SshBatchExec;
  now?: () => number;
  /** 进度帧（每台状态变化时一次；调用方负责节流与推送）。 */
  onProgress?: (batch: SshBatchSummary) => void;
  /** 全局同时运行的主机数（缺省 SSH_BATCH_GLOBAL_CONCURRENCY）。 */
  globalConcurrency?: number;
  /**
   * 是否允许对「未记录指纹」的主机建连（= settings.ssh.autoTrustFingerprint，实时读）。
   * 缺省不注入 = 始终 fail closed（与后台排障同口径）。
   */
  allowUnknownFingerprint?: () => boolean;
}

/** 批次里的一台主机：行摘要 + 有界输出正文（正文只经 detail 出去）。 */
interface BatchHost extends SshBatchHostRow {
  stdout: string;
  stderr: string;
}

interface BatchRecord {
  id: string;
  title: string;
  command: string;
  source: SshBatchSource;
  status: "running" | "finished" | "cancelled";
  createdAt: number;
  endedAt?: number;
  concurrency: number;
  timeoutMs: number;
  hosts: BatchHost[];
  /** 批次级取消：一个信号喂给所有在途 exec（`runBackgroundCommand` 据此立刻收尾）。 */
  controller: AbortController;
  /** 等批次收尾的（AI 的 batch-status 轮询用一个 wait 语义，不靠 sleep 轮询）。 */
  waiters: Array<(summary: SshBatchSummary) => void>;
}

/** 同时允许存在的活动批次数（再多也没意义：全局并发已经是 10 条连接）。 */
const MAX_RUNNING_BATCHES = 3;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function uniqueIds(values: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values ?? []) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/** 非零退出码的一行人读说明：带上 stderr 首行，状态栏里就能看出「为什么失败」。 */
function exitFailureText(exitCode: number | null, stderr: string, stdout: string): string {
  const source = stderr.trim() || stdout.trim();
  const firstLine = source.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
  const head = `退出码 ${exitCode ?? "未知"}`;
  return firstLine ? `${head} · ${firstLine.slice(0, 200)}` : head;
}

/** 短输出指纹（12 位 hex）：只用于同批主机结果去重归类，不作密码学用途。 */
function computeOutputHash(status: SshBatchHostStatus, exitCode: number | null, stdout: string, stderr: string, error?: string): string {
  const normalizedStdout = stdout.replace(/\r\n/g, "\n").trim();
  const normalizedStderr = stderr.replace(/\r\n/g, "\n").trim();
  const normalizedError = (error ?? "").trim();
  return createHash("sha256")
    .update(`${status}\0${exitCode ?? ""}\0${normalizedStdout}\0${normalizedStderr}\0${normalizedError}`)
    .digest("hex")
    .slice(0, 12);
}

function rowCopy(host: BatchHost): SshBatchHostRow {
  const row: SshBatchHostRow = {
    hostId: host.hostId,
    hostName: host.hostName,
    endpoint: host.endpoint,
    status: host.status,
    exitCode: host.exitCode,
    stdoutChars: host.stdoutChars,
    stderrChars: host.stderrChars
  };
  if (host.durationMs !== undefined) row.durationMs = host.durationMs;
  if (host.error !== undefined) row.error = host.error;
  if (host.failure !== undefined) row.failure = host.failure;
  if (host.truncated) row.truncated = true;
  if (host.preview !== undefined) row.preview = host.preview;
  if (host.outputHash !== undefined) row.outputHash = host.outputHash;
  if (host.startedAt !== undefined) row.startedAt = host.startedAt;
  if (host.endedAt !== undefined) row.endedAt = host.endedAt;
  return row;
}

function summaryOf(batch: BatchRecord): SshBatchSummary {
  const hosts = batch.hosts.map(rowCopy);
  return {
    id: batch.id,
    title: batch.title,
    command: batch.command,
    source: batch.source,
    status: batch.status,
    createdAt: batch.createdAt,
    ...(batch.endedAt !== undefined ? { endedAt: batch.endedAt } : {}),
    concurrency: batch.concurrency,
    timeoutMs: batch.timeoutMs,
    hosts,
    totals: batchTotals(hosts)
  };
}

export interface SshBatchStartInput {
  hostIds?: string[];
  groupIds?: string[];
  command: string;
  timeoutMs?: number;
  concurrency?: number;
  title?: string;
  confirmDangerous?: boolean;
  source?: SshBatchSource;
}

export class SshBatchManager {
  /** 新→旧（list() 直接返回这个顺序）。 */
  private batches: BatchRecord[] = [];
  private readonly now: () => number;
  private readonly globalConcurrency: number;
  private disposed = false;

  constructor(private readonly deps: SshBatchManagerDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.globalConcurrency = Math.max(1, Math.round(deps.globalConcurrency ?? SSH_BATCH_GLOBAL_CONCURRENCY));
  }

  /** 渲染端命令入口（`ssh:command` 里 `ssh.batch.*` 分派到这里）。 */
  handle(command: SshBatchCommand): SshBatchCommandResult {
    switch (command.type) {
      case "ssh.batch.start":
        return { kind: "ssh-batch", batch: this.start(command) };
      case "ssh.batch.list":
        return { kind: "ssh-batches", batches: this.batches.map(summaryOf) };
      case "ssh.batch.detail":
        return { kind: "ssh-batch-detail", detail: this.detail(command.batchId, command.hostId) };
      case "ssh.batch.cancel":
        return { kind: "ssh-batch", batch: summaryOf(this.cancel(command.batchId)) };
      case "ssh.batch.clear":
        this.clear(command.batchId);
        return { kind: "ssh-batch-cleared" };
      default:
        throw new Error(`不支持的批量执行命令：${(command as { type?: string }).type ?? "?"}`);
    }
  }

  /**
   * 建立批次（立即返回摘要，调度在下一个 tick 开始）。渲染端与 AI 共用这一条路径，
   * 所以校验、危险命令门禁、上限全在这里，调用方绕不过去。
   */
  start(input: SshBatchStartInput): SshBatchSummary {
    if (this.disposed) throw new Error("批量执行管理器已停止（应用正在退出）");
    const problem = validateBatchCommand(input.command);
    if (problem) throw new Error(problem);
    const command = String(input.command);
    const targets = this.resolveTargets(input);
    const timeframe = (): string => new Date(this.now()).toLocaleString("zh-CN", { hour12: false });
    const dangerous = detectDangerousCommands(command);
    if (dangerous.length > 0 && input.confirmDangerous !== true) {
      const names = targets.slice(0, 3).map((host) => host.name).join("、");
      const rest = targets.length > 3 ? ` 等 ${targets.length} 台` : "";
      throw new Error(
        `该命令被判定为危险操作（${dangerous.join("；")}），批量执行前必须二次确认：将在 ${targets.length} 台主机（${names}${rest}）上执行，确认后带 confirmDangerous: true 重试。`
      );
    }
    if (this.batches.filter((batch) => batch.status === "running").length >= MAX_RUNNING_BATCHES) {
      throw new Error(`同时最多 ${MAX_RUNNING_BATCHES} 个批量执行批次在跑，请等待当前批次结束或先取消`);
    }
    const createdAt = this.now();
    const title = (input.title ?? "").trim().slice(0, 80) || `${timeframe()} · ${targets.length} 台主机`;
    const batch: BatchRecord = {
      id: `ssh-batch-${createdAt.toString(36)}-${randomUUID().slice(0, 6)}`,
      title,
      command,
      source: input.source === "ai" ? "ai" : "manual",
      status: "running",
      createdAt,
      concurrency: clampBatchConcurrency(input.concurrency),
      timeoutMs: clampBatchTimeout(input.timeoutMs),
      controller: new AbortController(),
      waiters: [],
      hosts: targets.map((host) => ({
        hostId: host.id,
        hostName: host.name,
        endpoint: sshEndpointKey(host),
        status: "queued" as const,
        exitCode: null,
        stdoutChars: 0,
        stderrChars: 0,
        stdout: "",
        stderr: ""
      }))
    };
    this.batches.unshift(batch);
    this.prune();
    this.notify(batch);
    // 立即返回批次 id：调度在下一个 tick 开始（后台任务不阻塞 IPC 应答）。
    queueMicrotask(() => this.pump());
    return summaryOf(batch);
  }

  /** 最近批次（新→旧）。 */
  list(): SshBatchSummary[] {
    return this.batches.map(summaryOf);
  }

  /** 批次详情；`hostId` 给定时带回该台的输出正文。 */
  detail(batchId: string, hostId?: string): SshBatchDetail {
    const batch = this.requireBatch(batchId);
    const host = typeof hostId === "string" && hostId.trim() ? batch.hosts.find((item) => item.hostId === hostId.trim()) : undefined;
    if (!host) return { summary: summaryOf(batch) };
    return { summary: summaryOf(batch), hostId: host.hostId, stdout: host.stdout, stderr: host.stderr };
  }

  /** 取消：排队项转未执行、在途项立即中断（已收到的输出保留）。 */
  cancel(batchId: string): BatchRecord {
    const batch = this.requireBatch(batchId);
    if (batch.status !== "running") return batch;
    const endedAt = this.now();
    batch.status = "cancelled";
    batch.endedAt = endedAt;
    for (const host of batch.hosts) {
      if (host.status === "queued") {
        host.status = "not-run";
        host.error = "批次已取消，未执行";
        host.endedAt = endedAt;
      } else if (host.status === "running") {
        host.error = "已取消（在途中断）";
      }
    }
    batch.controller.abort();
    this.notify(batch);
    // 在途的 exec 会异步收尾（signal 一到就 finish）；这里不强制改它们的终态，
    // 免得把「已经跑完、退出码已收到」的那台错标成取消。
    if (!batch.hosts.some((host) => host.status === "running")) this.maybeFinish(batch);
    return batch;
  }

  /** 从内存里删掉一个批次（状态栏的「关闭」）；活动批次必须先取消。 */
  clear(batchId: string): void {
    const batch = this.requireBatch(batchId);
    if (batch.status === "running") throw new Error("批次正在执行，请先取消再关闭");
    this.batches = this.batches.filter((item) => item.id !== batch.id);
  }

  /**
   * 等批次收尾（AI 的 batch-status 用）。`waitMs <= 0` 或批次已结束就立刻返回当前摘要。
   * 不用 sleep 轮询：批次定稿时一次性唤醒所有等待者。
   */
  async awaitBatch(batchId: string, waitMs: number): Promise<SshBatchSummary | undefined> {
    const batch = this.batches.find((item) => item.id === batchId);
    if (!batch) return undefined;
    if (batch.status !== "running" || waitMs <= 0) return summaryOf(batch);
    return await new Promise<SshBatchSummary>((resolve) => {
      const settle = (summary: SshBatchSummary): void => {
        clearTimeout(timer);
        const index = batch.waiters.indexOf(settle);
        if (index >= 0) batch.waiters.splice(index, 1);
        resolve(summary);
      };
      const timer = setTimeout(() => settle(summaryOf(batch)), Math.min(600_000, Math.max(0, Math.round(waitMs))));
      batch.waiters.push(settle);
    });
  }

  /** 应用退出：停掉在途命令（已收到的输出随进程消失——批量结果刻意不落盘）。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const batch of this.batches) {
      try {
        batch.controller.abort();
      } catch {
        // 幂等
      }
      for (const waiter of batch.waiters.splice(0)) waiter(summaryOf(batch));
    }
    this.batches = [];
  }

  // ——— 内部 ———

  private requireBatch(batchId: string): BatchRecord {
    const batch = this.batches.find((item) => item.id === batchId);
    if (!batch) throw new Error("批量执行批次不存在（可能已被关闭或应用重启）");
    return batch;
  }

  /**
   * 目标主机解析：`hostIds` 与 `groupIds` 取并集（去重）。主机/分组都用 id 说话——
   * 名称解析留给渲染端与工具层（它们面向用户/模型，主进程面向确定身份）。
   */
  private resolveTargets(input: SshBatchStartInput): Array<{ id: string; name: string; host: string; port: number; username: string }> {
    const hostIds = uniqueIds(input.hostIds);
    const groupIds = uniqueIds(input.groupIds);
    const groups = this.deps.hostStore.listGroups();
    const unknownGroups = groupIds.filter((id) => !groups.some((group) => group.id === id));
    if (unknownGroups.length > 0) throw new Error(`分组不存在或已删除：${unknownGroups.join("、")}`);
    if (hostIds.length === 0 && groupIds.length === 0) throw new Error("请至少选择一台主机或一个分组");
    const chosen = new Set(hostIds);
    if (groupIds.length > 0) {
      const byGroup = new Set(groupIds);
      for (const host of this.deps.hostStore.list()) {
        if (host.groupId && byGroup.has(host.groupId)) chosen.add(host.id);
      }
    }
    if (chosen.size === 0) throw new Error("选中的分组里没有主机");
    if (chosen.size > SSH_BATCH_MAX_HOSTS) {
      throw new Error(`单批最多 ${SSH_BATCH_MAX_HOSTS} 台主机，本次选了 ${chosen.size} 台，请分批执行`);
    }
    const missing: string[] = [];
    const targets: Array<{ id: string; name: string; host: string; port: number; username: string }> = [];
    for (const id of chosen) {
      const stored = this.deps.hostStore.get(id);
      if (!stored) {
        missing.push(id);
        continue;
      }
      targets.push({ id: stored.id, name: stored.name, host: stored.host, port: stored.port, username: stored.username });
    }
    if (missing.length > 0) throw new Error(`主机不存在或已删除：${missing.join("、")}`);
    // 保持用户在主机列表里看到的顺序（库里 list() 的顺序），而不是 id 的插入顺序。
    const order = new Map(this.deps.hostStore.list().map((host, index) => [host.id, index]));
    targets.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0));
    return targets;
  }

  /** 调度：全局至多 globalConcurrency 台在跑，每批再受自己的 concurrency 限制。 */
  private pump(): void {
    if (this.disposed) return;
    while (this.runningHostCount() < this.globalConcurrency) {
      const slot = this.nextSlot();
      if (!slot) return;
      void this.runHost(slot.batch, slot.index);
    }
  }

  private runningHostCount(): number {
    let count = 0;
    for (const batch of this.batches) {
      for (const host of batch.hosts) if (host.status === "running") count += 1;
    }
    return count;
  }

  private nextSlot(): { batch: BatchRecord; index: number } | undefined {
    // 旧批次优先（先建先跑），避免后建的小批次把长批次饿死。
    const batches = [...this.batches].sort((left, right) => left.createdAt - right.createdAt);
    for (const batch of batches) {
      if (batch.status !== "running") continue;
      if (batch.hosts.filter((host) => host.status === "running").length >= batch.concurrency) continue;
      const index = batch.hosts.findIndex((host) => host.status === "queued");
      if (index >= 0) return { batch, index };
    }
    return undefined;
  }

  private async runHost(batch: BatchRecord, index: number): Promise<void> {
    const host = batch.hosts[index]!;
    // 先置 running 再异步起跑：同一个 tick 里不会被 pump 再选中。
    host.status = "running";
    host.startedAt = this.now();
    this.notify(batch);
    const started = Date.now();
    try {
      const current = this.deps.hostStore.get(host.hostId);
      if (!current) {
        this.finishHost(host, "error", { failure: "host-missing", error: "主机已删除，本次未连接" });
      } else if (sshEndpointKey(current) !== host.endpoint) {
        this.finishHost(host, "error", {
          failure: "endpoint-changed",
          error: `主机端点已变更（当前 ${sshEndpointKey(current)}，创建批次时 ${host.endpoint}），本次未连接`
        });
      } else if (batch.controller.signal.aborted) {
        this.finishHost(host, "not-run", { error: "批次已取消，未执行" });
      } else {
        const allowUnknownFingerprint = this.deps.allowUnknownFingerprint?.() === true;
        const result = await this.deps.exec(host.hostId, batch.command, {
          timeoutMs: batch.timeoutMs,
          // 批量执行允许到 600 秒（用户显式发起、显式调参）；排障默认值不受影响。
          timeoutCapMs: SSH_BATCH_MAX_TIMEOUT_MS,
          maxOutputChars: SSH_BATCH_OUTPUT_LIMIT_CHARS,
          signal: batch.controller.signal,
          ...(allowUnknownFingerprint ? { allowUnknownFingerprint: true } : {})
        });
        this.applyResult(host, result);
      }
    } catch (error) {
      // 采集层抛异常（不该发生，但注入实现可能抛）：当作一台失败，绝不连累其它台。
      this.finishHost(host, batch.controller.signal.aborted ? "canceled" : "error", {
        failure: batch.controller.signal.aborted ? "stopped" : "unknown",
        error: `执行异常：${messageOf(error)}`
      });
    } finally {
      host.durationMs = Date.now() - started;
      host.endedAt = host.endedAt ?? this.now();
      if (this.disposed) return;
      this.maybeFinish(batch);
      this.notify(batch);
      this.pump();
    }
  }

  /** exec 结果 → 行终态（成功/非零退出/采集层失败三种语义严格分开）。 */
  private applyResult(host: BatchHost, result: SshBackgroundCommandResult): void {
    host.stdout = result.stdout;
    host.stderr = result.stderr;
    host.stdoutChars = result.stdout.length;
    host.stderrChars = result.stderr.length;
    if (result.truncated) host.truncated = true;
    host.exitCode = result.exitCode;
    if (result.ok) {
      if (result.exitCode === 0) {
        host.status = "success";
        delete host.error;
        delete host.failure;
        const preview = batchOutputPreview(result.stdout, result.stderr);
        if (preview) host.preview = preview;
        else delete host.preview;
        host.outputHash = computeOutputHash("success", result.exitCode, result.stdout, result.stderr);
        return;
      }
      host.status = "failed";
      host.error = exitFailureText(result.exitCode, result.stderr, result.stdout);
      delete host.failure;
      const preview = batchOutputPreview(result.stdout, result.stderr, host.error);
      if (preview) host.preview = preview;
      else delete host.preview;
      host.outputHash = computeOutputHash("failed", result.exitCode, result.stdout, result.stderr, host.error);
      return;
    }
    if (result.failure === "stopped") {
      this.finishHost(host, "canceled", { failure: "stopped", error: host.error?.trim() ? host.error : "已取消（在途中断）" });
      return;
    }
    this.finishHost(host, "error", { failure: result.failure, error: result.message });
  }

  private finishHost(host: BatchHost, status: SshBatchHostStatus, detail: { failure?: SshBatchFailure; error?: string }): void {
    host.status = status;
    if (detail.failure) host.failure = detail.failure;
    else delete host.failure;
    if (detail.error) host.error = detail.error;
    else delete host.error;
    const preview = batchOutputPreview(host.stdout, host.stderr, host.error);
    if (preview) host.preview = preview;
    else delete host.preview;
    host.outputHash = computeOutputHash(status, host.exitCode, host.stdout, host.stderr, host.error);
  }

  /** 全部主机都有终态就定稿（被取消的批次保持 cancelled，不会被改成 finished）。 */
  private maybeFinish(batch: BatchRecord): void {
    if (batch.hosts.some((host) => host.status === "queued" || host.status === "running")) return;
    if (batch.status === "running") batch.status = "finished";
    batch.endedAt = batch.endedAt ?? this.now();
    const summary = summaryOf(batch);
    for (const waiter of batch.waiters.splice(0)) waiter(summary);
    this.prune();
  }

  /** 保留上限裁剪：活动批次不裁，只从最旧的已结束批次开始丢。 */
  private prune(): void {
    if (this.batches.length <= SSH_BATCH_KEEP_BATCHES) return;
    const keep: BatchRecord[] = [];
    let removable = this.batches.length - SSH_BATCH_KEEP_BATCHES;
    // 从最旧（数组尾部）开始删已结束的批次。
    for (let index = this.batches.length - 1; index >= 0; index -= 1) {
      const batch = this.batches[index]!;
      if (removable > 0 && batch.status !== "running") {
        removable -= 1;
        continue;
      }
      keep.unshift(batch);
    }
    this.batches = keep;
  }

  private notify(batch: BatchRecord): void {
    if (this.disposed) return;
    try {
      this.deps.onProgress?.(summaryOf(batch));
    } catch {
      // 推送失败不影响执行
    }
  }
}

/** 装配入口（与 triage 的 createSshTriageManager 同风格）。 */
export function createSshBatchManager(deps: SshBatchManagerDeps): SshBatchManager {
  return new SshBatchManager(deps);
}
