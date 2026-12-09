/**
 * SSH 批量执行（batch exec）的共享协议：类型、上限、危险命令识别与纯函数。
 *
 * 设计口径（对应 2026-12 需求「SSH 批量执行」）：
 * - **不开终端标签**：批量执行是后台短连接（每台一条 `Client → exec → 关闭`，见
 *   `SshConnectionManager.runBackgroundCommand`），与交互终端的 5 条连接上限完全无关，
 *   主机再多也不会占用用户的终端标签。执行进度只经状态栏呈现。
 * - **失败隔离**：一台连不上/超时/非零退出不影响其它台；每台独立超时与输出上限。
 * - **有界**：单批主机数、并发度、单台超时、每台 stdout/stderr 字符数、保留批次数
 *   都有硬上限（见下面的常量），主进程永不因一次批量请求做无界 IO / 无界内存。
 * - **危险命令二次确认**：识别结果在这里判（主进程与渲染端共用同一份规则，界面与
 *   服务端不会漂移）。渲染端据此弹确认框；主进程在 `confirmDangerous` 缺失时拒绝执行
 *   ——AI 侧同样过这道门（不能靠「模型记得先问用户」）。
 */

import { SSH_TRIAGE_FAILURE_LABELS, type SshTriageFailure } from "./ssh-triage.js";

/** 单批最多主机数（主机库可能很大：一次几百台既慢又把状态栏挤爆，请分批）。 */
export const SSH_BATCH_MAX_HOSTS = 100;
/** 单批缺省并发度（用户可调）。 */
export const SSH_BATCH_DEFAULT_CONCURRENCY = 4;
/** 单批并发度上限（同时最多这么多条临时 SSH 连接）。 */
export const SSH_BATCH_MAX_CONCURRENCY = 10;
/** 全局同时运行的主机数上限（多个批次并存时的总闸，防止用户连开三批把主机打满）。 */
export const SSH_BATCH_GLOBAL_CONCURRENCY = 10;
/** 单台命令的缺省超时。 */
export const SSH_BATCH_DEFAULT_TIMEOUT_MS = 60_000;
export const SSH_BATCH_MIN_TIMEOUT_MS = 1_000;
/** 单台命令的超时上限（交互式 ssh_exec 同口径，1–600 秒）。 */
export const SSH_BATCH_MAX_TIMEOUT_MS = 600_000;
/**
 * 每台 stdout / stderr **各自**的字符上限（只保留尾部）。
 *
 * 比交互式 exec 的 8KB 放宽一倍：批量场景没人能盯着看，回执与状态栏都只展示尾部，
 * 多留一点能一次看清 `systemctl status` 这类输出；再多就等于把几十台的长日志灌进
 * 主进程内存与 IPC，收益为负。
 */
export const SSH_BATCH_OUTPUT_LIMIT_CHARS = 16 * 1024;
/** 保留的批次数（新→旧；超出淘汰最旧的已结束批次，活动批次不裁）。 */
export const SSH_BATCH_KEEP_BATCHES = 10;
/** 单条命令文本长度上限（防止把整个脚本文件塞进 IPC / 回显 / 会话记录）。 */
export const SSH_BATCH_COMMAND_LIMIT_CHARS = 8_000;
/** 行摘要里的单行输出预览上限（控制在 ~120 字符，100 台整帧依然极小）。 */
export const SSH_BATCH_PREVIEW_LIMIT_CHARS = 120;

/** 批次发起来源：手动工作台或 AI `ssh_batch` 工具。 */
export type SshBatchSource = "manual" | "ai";
export const SSH_BATCH_SOURCE_LABELS: Record<SshBatchSource, string> = {
  manual: "手动",
  ai: "AI"
};

/** 单台主机在批次里的状态。 */
export type SshBatchHostStatus =
  | "queued"
  | "running"
  /** 命令执行完成且退出码为 0。 */
  | "success"
  /** 命令执行完成但退出码非 0（业务失败，连接是好的）。 */
  | "failed"
  /** 没跑起来 / 中途断了（连不上、认证/指纹、通道失败、超时）——`failure` 给层因。 */
  | "error"
  /** 用户取消了批次：在途的被中断，排队的未执行。 */
  | "canceled"
  /** 批次被取消/中断时还在排队，从未执行。 */
  | "not-run";

export const SSH_BATCH_HOST_STATUS_LABELS: Record<SshBatchHostStatus, string> = {
  queued: "排队中",
  running: "执行中",
  success: "成功",
  failed: "失败",
  error: "出错",
  canceled: "已取消",
  "not-run": "未执行"
};

/**
 * 采集层失败原因：直接复用 triage 的枚举（同一个 `runBackgroundCommand` 产出这些值，
 * 另造一套必然漂移）。
 */
export type SshBatchFailure = SshTriageFailure;
export const SSH_BATCH_FAILURE_LABELS: Record<SshBatchFailure, string> = SSH_TRIAGE_FAILURE_LABELS;

export type SshBatchStatus =
  /** 还有排队/执行中的主机。 */
  | "running"
  /** 全部主机都有了终态。 */
  | "finished"
  /** 用户取消（排队项未执行、在途项中断）。 */
  | "cancelled";

export const SSH_BATCH_STATUS_LABELS: Record<SshBatchStatus, string> = {
  running: "进行中",
  finished: "已结束",
  cancelled: "已取消"
};

/** 批次里的一台主机（**不含输出正文**：列表/进度帧必须保持有界）。 */
export interface SshBatchHostRow {
  hostId: string;
  hostName: string;
  /** 创建批次时的 `username@host:port` 快照（排队期间主机被编辑也不会连新地址）。 */
  endpoint: string;
  status: SshBatchHostStatus;
  exitCode: number | null;
  durationMs?: number;
  /** 人读的原因/失败说明。 */
  error?: string;
  /** 采集层失败原因（`status === "error"` 时必有）。 */
  failure?: SshBatchFailure;
  /** 输出字符数（即使被截断也如实给出本次收到的长度）。 */
  stdoutChars: number;
  stderrChars: number;
  /** 任一输出被截断（只保留尾部 SSH_BATCH_OUTPUT_LIMIT_CHARS）。 */
  truncated?: boolean;
  /** 单行输出预览（优先 stdout 首行非空内容，≤120 字；不带正文也能扫一眼结果）。 */
  preview?: string;
  /**
   * 主进程计算的短输出指纹（status + stdout/stderr/error）：
   * 渲染端据此在 O(N) 内完成「输出差异归类」，无需把 100 台的 16KB 正文全量拉过 IPC。
   */
  outputHash?: string;
  startedAt?: number;
  endedAt?: number;
}

/** 汇总计数（状态栏的「成功 n · 失败 m · 进行中 x/总数」就取这里）。 */
export interface SshBatchTotals {
  total: number;
  queued: number;
  running: number;
  success: number;
  failed: number;
  error: number;
  canceled: number;
  notRun: number;
  /** 已有终态的主机数（queued + running 之外）。 */
  done: number;
}

export function batchTotals(rows: readonly SshBatchHostRow[]): SshBatchTotals {
  const totals: SshBatchTotals = { total: rows.length, queued: 0, running: 0, success: 0, failed: 0, error: 0, canceled: 0, notRun: 0, done: 0 };
  for (const row of rows) {
    switch (row.status) {
      case "queued": totals.queued += 1; break;
      case "running": totals.running += 1; break;
      case "success": totals.success += 1; break;
      case "failed": totals.failed += 1; break;
      case "error": totals.error += 1; break;
      case "canceled": totals.canceled += 1; break;
      case "not-run": totals.notRun += 1; break;
    }
  }
  totals.done = totals.total - totals.queued - totals.running;
  return totals;
}

/** 批次摘要（列表项、进度帧、状态栏都用它；行里不含输出正文）。 */
export interface SshBatchSummary {
  id: string;
  /** 用户标题（缺省由主进程按时间与主机数生成）。 */
  title: string;
  /** 执行的命令全文（状态栏与回执都要显示「跑的是什么」）。 */
  command: string;
  /** 发起来源（manual / ai；历史兼容缺省按 manual 计）。 */
  source?: SshBatchSource;
  status: SshBatchStatus;
  createdAt: number;
  endedAt?: number;
  concurrency: number;
  timeoutMs: number;
  hosts: SshBatchHostRow[];
  totals: SshBatchTotals;
}

/** 批次详情：`hostId` 给定时额外带回该台的输出正文（其余台只有字符数）。 */
export interface SshBatchDetail {
  summary: SshBatchSummary;
  /** 本次带回输出的主机。 */
  hostId?: string;
  stdout?: string;
  stderr?: string;
}

/**
 * 渲染端 → 主进程的批量执行命令（走现有 `ssh:command` IPC，前缀 `ssh.batch.`）。
 *
 * `hostIds` 与 `groupIds` 可同时给（并集去重）：分组是主机库里的既有分组，
 * 组内主机在创建批次时被展开成快照，之后增删组内主机不影响本批。
 */
export type SshBatchCommand =
  /**
   * 建立批次并**立即返回**（后台调度）。`confirmDangerous`：命令被
   * `detectDangerousCommands` 判定为危险时必填 true（界面弹过确认框、AI 已问过用户），
   * 缺失即拒绝——这是「批量模式必须二次确认」的服务端那一半。
   */
  | {
      type: "ssh.batch.start";
      hostIds?: string[];
      groupIds?: string[];
      command: string;
      timeoutMs?: number;
      concurrency?: number;
      title?: string;
      confirmDangerous?: boolean;
    }
  /** 最近批次（新→旧，已按保留上限裁剪）。 */
  | { type: "ssh.batch.list" }
  /** 批次详情；`hostId` 给定时该台的 stdout/stderr 带正文。 */
  | { type: "ssh.batch.detail"; batchId: string; hostId?: string }
  /** 取消批次：排队项转未执行，在途项立即中断（已收到的输出保留）。 */
  | { type: "ssh.batch.cancel"; batchId: string }
  /** 关掉状态栏里的批次（从内存里删除；活动批次必须先取消）。 */
  | { type: "ssh.batch.clear"; batchId: string };

export type SshBatchCommandResult =
  | { kind: "ssh-batch"; batch: SshBatchSummary }
  | { kind: "ssh-batches"; batches: SshBatchSummary[] }
  | { kind: "ssh-batch-detail"; detail: SshBatchDetail }
  | { kind: "ssh-batch-cleared" };

/** 判定用的远端路径：命中即认为「删了会伤系统」。 */
const SYSTEM_PATHS = new Set([
  "/", "/*", "~", "~/", "~/*", "$HOME", "${HOME}", "*",
  "/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/opt", "/root", "/sbin", "/srv", "/sys", "/usr", "/var"
]);

const SYSTEM_PATH_PREFIXES = ["/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/opt", "/root", "/sbin", "/srv", "/sys", "/usr", "/var"];

/** 去掉引号与结尾斜杠后判断目标是否落在系统路径上（`/usr/*` 也算）。 */
function isSystemTarget(raw: string): boolean {
  const value = raw.trim().replace(/^['"]|['"]$/g, "").replace(/\/+$/, "");
  if (SYSTEM_PATHS.has(value) || SYSTEM_PATHS.has(`${value}/`)) return true;
  const wildcard = value.endsWith("/*") ? value.slice(0, -2) : undefined;
  if (wildcard !== undefined && SYSTEM_PATHS.has(wildcard)) return true;
  return SYSTEM_PATH_PREFIXES.some((prefix) => value === prefix);
}

/**
 * 拆出一条 shell 命令里的各段（换行 / `;` / `&&` / `||` / 管道）：危险判定按段做，
 * 这样 `cd /tmp && rm -rf /tmp/x` 不会因为前半段把后半段看成相对路径。
 */
function commandSegments(command: string): string[] {
  return command.split(/[\r\n;]+|&&|\|\||[|]/).map((segment) => segment.trim()).filter(Boolean);
}

/** 包装命令及其需要吞掉一个参数值的选项（例如 `sudo -u root`、`nice -n 10`）。 */
const COMMAND_WRAPPERS = new Set(["sudo", "doas", "env", "nice", "nohup", "time", "xargs", "command", "exec"]);
const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
  sudo: new Set(["-u", "--user", "-g", "--group", "-C", "-h", "-p", "-r", "-t", "-T", "-U", "-D", "-R"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
  nice: new Set(["-n", "--adjustment"]),
  xargs: new Set(["-I", "-L", "-n", "-P", "-d", "-E", "-s", "-a"])
};

/** 简单按 shell 引号规则拆词（保留引号剥离后的内容，支持单/双引号包裹的子命令）。 */
function splitShellTokens(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let escape = false;
  for (let index = 0; index < segment.length; index += 1) {
    const ch = segment[index]!;
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

/** 跳过 sudo/doas/env/nice/xargs 等前缀包装、它们的参数与环境变量赋值，返回真实命令名（取 basename）与参数。 */
function commandTokens(segment: string): { name: string; args: string[] } {
  const tokens = splitShellTokens(segment);
  let index = 0;
  while (index < tokens.length) {
    const base = tokens[index]!.split("/").pop() ?? tokens[index]!;
    if (COMMAND_WRAPPERS.has(base)) {
      index += 1;
      const valueFlags = WRAPPER_VALUE_FLAGS[base];
      while (index < tokens.length) {
        const flag = tokens[index]!;
        if (flag === "--") {
          index += 1;
          break;
        }
        if (!flag.startsWith("-") || flag === "-") break;
        index += 1;
        if (valueFlags?.has(flag) && index < tokens.length) index += 1;
      }
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index]!)) {
      index += 1;
      continue;
    }
    break;
  }
  const rawName = tokens[index] ?? "";
  return { name: rawName.split("/").pop() ?? rawName, args: tokens.slice(index + 1) };
}

/** `rm -r[f] 系统路径` 的识别（兼容 `/bin/rm`、`sudo -u root rm` 等包装；返回命中目标）。 */
function rmSystemTargets(name: string, args: string[]): string[] {
  if (name !== "rm") return [];
  let recursive = false;
  const targets: string[] = [];
  for (const token of args) {
    if (token === "--") continue;
    if (token.startsWith("--")) {
      if (token === "--recursive") recursive = true;
      continue;
    }
    if (token.startsWith("-") && token.length > 1) {
      if (/^-[a-zA-Z]*[rR]/.test(token)) recursive = true;
      continue;
    }
    targets.push(token);
  }
  if (!recursive) return [];
  return targets.filter(isSystemTarget);
}

/**
 * 批量执行的危险命令识别（规则只有一份：渲染端据此弹确认框，主进程据此拒绝
 * 未确认的批次）。
 *
 * 命中项指向「不可回滚 / 直接打断多机服务」的操作：删系统路径、格式化、裸写块设备、
 * 关机重启、停/重启/禁用系统服务、整机杀进程、根目录改权限；同时解包 `sudo -u ...`、
 * 绝对路径（如 `/bin/rm`）与 `sh/bash -c "..."` / `eval "..."` 子命令。
 */
export function detectDangerousCommands(command: string): string[] {
  const hits: string[] = [];
  const push = (label: string): void => {
    if (!hits.includes(label)) hits.push(label);
  };
  const inspect = (source: string, depth: number): void => {
    if (depth > 3) return;
    for (const segment of commandSegments(source)) {
      const { name, args } = commandTokens(segment);
      // 递归解包 `sh/bash/dash/zsh/ksh -c "..."` 与 `eval "..."`
      if (/^(sh|bash|dash|zsh|ksh|ash)$/.test(name)) {
        const cIndex = args.findIndex((arg) => /^-[a-zA-Z]*c$/.test(arg));
        if (cIndex >= 0 && args[cIndex + 1]) inspect(args[cIndex + 1]!, depth + 1);
      } else if (name === "eval" && args.length > 0) {
        inspect(args.join(" "), depth + 1);
      }
      const rmTargets = rmSystemTargets(name, args);
      if (rmTargets.length > 0) push(`递归删除系统路径（rm -rf ${rmTargets.join(" ")}）`);
      if (/^mkfs(\..+)?$/.test(name) || name === "mke2fs") push(`格式化文件系统（${name}）`);
      if (name === "dd" && args.some((arg) => /^of=\/dev\//.test(arg))) push("直接写入块设备（dd of=/dev/…）");
      if (/^(shutdown|reboot|halt|poweroff)$/.test(name)) push(`关机/重启（${name}）`);
      if (name === "killall5") push("杀死全部进程（killall5）");
      if (name === "init" && args.some((arg) => arg === "0" || arg === "6")) push("切换运行级别（init 0/6，等同关机/重启）");
      const action = args.find((arg) => !arg.startsWith("-"));
      if (name === "systemctl" && action && /^(stop|restart|try-restart|reload-or-restart|disable|mask|kill|poweroff|reboot|halt)$/.test(action)) {
        push(`操作系统服务（systemctl ${action}）`);
      }
      if (name === "service" && action && /^(stop|restart)$/.test(action)) push(`操作系统服务（service ${action}）`);
      if (name === "chmod" && args.some((arg) => /^-[a-zA-Z]*R$/.test(arg) || arg === "--recursive") && args.some((arg) => /^7{3,4}$/.test(arg)) && args.some((arg) => arg === "/")) {
        push("对根目录递归改权限（chmod -R 777 /）");
      }
    }
  };
  inspect(command, 0);
  return hits;
}

/** 命令文本归一化 + 字数校验（两端共用；返回错误文案或 undefined）。 */
export function validateBatchCommand(command: unknown): string | undefined {
  const text = typeof command === "string" ? command : "";
  if (!text.trim()) return "请提供要执行的命令";
  if (text.length > SSH_BATCH_COMMAND_LIMIT_CHARS) return `命令过长（上限 ${SSH_BATCH_COMMAND_LIMIT_CHARS} 字符），请改成脚本上传后再执行`;
  return undefined;
}

/** 并发度归一化（缺省 4，夹在 1–10）。 */
export function clampBatchConcurrency(value: unknown): number {
  const parsed = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : SSH_BATCH_DEFAULT_CONCURRENCY;
  return Math.min(SSH_BATCH_MAX_CONCURRENCY, Math.max(1, parsed));
}

/** 单台超时归一化（缺省 60 秒，夹在 1–600 秒）。 */
export function clampBatchTimeout(value: unknown): number {
  const parsed = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : SSH_BATCH_DEFAULT_TIMEOUT_MS;
  return Math.min(SSH_BATCH_MAX_TIMEOUT_MS, Math.max(SSH_BATCH_MIN_TIMEOUT_MS, parsed));
}

/** 状态栏一行的人读摘要（成功/失败/出错都要能一眼看懂原因）。 */
export function describeBatchHostRow(row: SshBatchHostRow): string {
  if (row.status === "success") return row.preview || `退出码 0${row.truncated ? " · 输出已截尾" : ""}`;
  if (row.status === "failed") return row.error?.trim() || `退出码 ${row.exitCode ?? "未知"}`;
  if (row.status === "error") return row.error?.trim() || (row.failure ? SSH_BATCH_FAILURE_LABELS[row.failure] : "执行失败");
  if (row.status === "canceled") return row.error?.trim() || "已取消（在途中断）";
  if (row.status === "not-run") return "批次已取消，未执行";
  if (row.status === "running") return "正在执行…";
  return "排队中";
}

/** 从 stdout/stderr/error 抽取一条干净的单行预览（≤SSH_BATCH_PREVIEW_LIMIT_CHARS 字符）。 */
export function batchOutputPreview(stdout: string, stderr: string, error?: string): string | undefined {
  const pickLine = (text: string): string =>
    text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  const raw = pickLine(stdout) || pickLine(stderr) || (error ? error.replace(/\s+/g, " ").trim() : "");
  if (!raw) return undefined;
  return raw.length > SSH_BATCH_PREVIEW_LIMIT_CHARS ? `${raw.slice(0, SSH_BATCH_PREVIEW_LIMIT_CHARS - 1)}…` : raw;
}

/** 异常优先排序权重：出错/失败置顶，执行中/排队次之，成功垫底。 */
export function batchHostSortRank(status: SshBatchHostStatus): number {
  switch (status) {
    case "error": return 0;
    case "failed": return 1;
    case "running": return 2;
    case "queued": return 3;
    case "canceled": return 4;
    case "not-run": return 5;
    case "success": return 6;
  }
}

/** 异常置顶的稳定排序（同状态维持原有主机库顺序）。 */
export function sortBatchHostRows(rows: readonly SshBatchHostRow[]): SshBatchHostRow[] {
  return [...rows].sort((left, right) => batchHostSortRank(left.status) - batchHostSortRank(right.status));
}

/** 按输出指纹归并后的主机组（渲染端「差异归类」视图直接消费）。 */
export interface SshBatchOutputGroup {
  key: string;
  status: SshBatchHostStatus;
  rows: SshBatchHostRow[];
  /** 用于按需拉取代表正文的样本主机 id。 */
  sampleHostId: string;
  preview: string;
  isProblem: boolean;
}

/**
 * 将主机行按 `status + outputHash` 归并为「输出一致组」，异常组自动排在最前。
 *
 * 性能口径：仅读摘要字段，不碰 16KB 正文——100 台主机也能在微秒级完成归类，
 * 渲染端只需按每组 1 次 `ssh.batch.detail(sampleHostId)` 按需加载代表输出。
 */
export function groupBatchHostRows(rows: readonly SshBatchHostRow[]): SshBatchOutputGroup[] {
  const ordered = sortBatchHostRows(rows);
  const groups = new Map<string, SshBatchOutputGroup>();
  for (const row of ordered) {
    const isTransient = row.status === "running" || row.status === "queued" || row.status === "not-run";
    const key = isTransient
      ? `${row.status}:transient`
      : row.outputHash
        ? `${row.status}:${row.outputHash}`
        : `${row.status}:${row.exitCode ?? ""}:${row.error ?? row.preview ?? ""}`;
    const existing = groups.get(key);
    if (existing) {
      existing.rows.push(row);
    } else {
      groups.set(key, {
        key,
        status: row.status,
        rows: [row],
        sampleHostId: row.hostId,
        preview: row.preview || describeBatchHostRow(row),
        isProblem: row.status === "failed" || row.status === "error"
      });
    }
  }
  return [...groups.values()];
}
