import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rename as renameLocal, stat, unlink, type FileHandle } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import { DOWNLOAD_DIR_SEGMENTS, sanitizeDownloadName } from "./browser-downloads.js";
import type { SshEventData, SshRemoteEntry } from "../shared/protocol.js";

/**
 * SSH SFTP 文件传输（人工 + AI 共用同一实现）。
 *
 * 设计要点（对应实施计划）：
 * - **懒开通道**：SFTP 通道在首次文件操作时打开，随连接销毁——不用文件功能的
 *   用户零额外开销。
 * - **自建并发流水线**（既不用 ssh2 的 fastPut/fastGet，也不 pipe 它的远端
 *   WriteStream）：上传走 OPEN/WRITE/CLOSE 三个原语、8 个 WRITE 同时在途，
 *   既精确按字节计进度、可中断、可清理，又能打满链路。详见 pipeUpload 的注释
 *   —— ssh2 的远端 WriteStream 从不发 finish，是旧实现「每次都超时」的根因。
 * - **句柄就绪前不读本地流**：FS 读流几乎立刻有数据，而 OPEN 要等一个 RTT；读了却
 *   无处可写就是静默丢块（远端文件变短却报成功，2026-10-09 修）。
 * - **超时是空闲口径**：一段时间内没有任何字节被确认才算卡住；到点先 `stat` 远端，
 *   字节数与预期一致就判成功并保留文件（最后一个确认丢失时不该删掉一份好文件）。
 * - **半成品约定**：下载先写 `<name>.part` 再 rename，失败/取消 unlink；上传失败
 *   尽力 unlink 远端半成品（远端清理失败只并入错误文案，不掩盖原始错误）。
 * - **冲突策略**：下载到本地绝不覆盖（本地同名递增序号：photo.png → photo-1.png）；
 *   上传到远端默认覆盖同名文件（仅当显式传 `overwrite: false` 时递增序号，同名目录直接拒绝）。
 *   远端返回的文件名是不可信输入，一律经 sanitizeDownloadName 清洗 + 只取 basename。
 * - **单连接同时一个传输**：避免服务器 open-handle 压力与进度互相打架。协议层
 *   本身按 reqid 多路复用（SFTP.js:2847+）是并发安全的，这是产品选择而非技术限制。
 *
 * 纯逻辑 + 注入 sftp 视图（ssh-connections.ts 的 SshClientLike 同模式），可单测。
 */

/** 单次传输总时长兜底上限（24 小时，严格小于 Node setTimeout 2^31-1 ms 上限）。
 *  流式分块读写内存有界（≤512KB），不对单文件体积设硬上限；真正卡住靠空闲超时及时中止。 */
const SFTP_HARD_TOTAL_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/** 进度推送节流（对齐终端 flush 的 10ms 量级，避免刷爆 IPC）。 */
const PROGRESS_INTERVAL_MS = 100;

/** 单块大小。ssh2 在 OpenSSH 下的单包上限约 254KB；64KB 与 fastPut 默认一致。 */
const UPLOAD_CHUNK_BYTES = 64 * 1024;

/**
 * 上传流水线的在途 WRITE 请求数。串行单包 64KB 的吞吐是 `64KB / RTT`——实测
 * 海外节点 RTT 127ms 时只有约 180–290 KB/s，而本机上行有 620–740 KB/s，瓶颈
 * 全在等往返。ssh2 的 fastPut 默认 64 并发（lib/protocol/SFTP.js:2186），这里取
 * 其八分之一：足够压到链路带宽，又不会让弱服务器在前台会话上吃紧。
 */
const UPLOAD_CONCURRENCY = 8;

/**
 * 下载流水线的单块大小与并发度：OpenSSH sftp-server 单次 READ 上限常为 32KB，
 * 16 × 32KB = 512KB 在途窗口（与上传 8 × 64KB 对等），避免高 RTT 链路被串行读流锁死。
 */
const DOWNLOAD_CHUNK_BYTES = 32 * 1024;
const DOWNLOAD_CONCURRENCY = 16;

/** 传输默认/最大等待（与 ssh_exec 同量级，但传输普遍更久，故单独放宽）。
 *
 * 口径是**空闲超时**（「多久没有字节进展」），不是总时长：旧实现把它当总时长预算，导致
 * 「进度正常但链路慢」的大文件到点就被判死（连半成品一起删）。默认 60 秒——正常链路
 * 几毫秒就有一个确认，一分钟没有任何字节被确认就是真卡住了（用户 2026-10-09 报的现象：
 * 最后一个确认没回来，一直干等到 300 秒才报超时）。 */
export const SFTP_DEFAULT_TIMEOUT_MS = 60_000;
/** 空闲预算的可调区间（秒级），也是任何单次传输的**总时长上限**基准。 */
export const SFTP_MAX_TIMEOUT_MS = 1_800_000;
/** 空闲/总时长到点后核对远端文件大小的短看门狗：核对本身不能再挂住。 */
const STALL_VERIFY_TIMEOUT_MS = 15_000;
/** SFTP 元数据操作（realpath / readdir / stat）超时上限：远端挂起时不能无限卡住连接。 */
const SFTP_META_TIMEOUT_MS = 30_000;
/** 下载收尾等待远端 CLOSE 确认的超时上限：防止远端静默丢失 CLOSE 回复把 active 锁死。 */
const SFTP_CLOSE_TIMEOUT_MS = 15_000;
/** 在线文本编辑体积上限（2 MB）：防止误开大日志卡死渲染进程或耗尽内存。 */
export const SFTP_EDIT_MAX_BYTES = 2 * 1024 * 1024;

/** 空闲预算收敛：下限 1 秒（单测要能跑到），上限 SFTP_MAX_TIMEOUT_MS。 */
function resolveIdleTimeout(timeoutMs?: number): number {
  return Math.min(SFTP_MAX_TIMEOUT_MS, Math.max(1_000, Math.round(timeoutMs ?? SFTP_DEFAULT_TIMEOUT_MS)));
}

/** 总时长兜底：小文件沿用 SFTP_MAX_TIMEOUT_MS，大文件按 64KB/s 最低速率给足余量（封顶 24 小时），
 *  避免正常传输多 GB 文件时被 30 分钟固定上限误杀。 */
function resolveTotalTimeout(total: number, idleMs: number): number {
  const sizeBudgetMs = Number.isFinite(total) && total > 0 ? Math.ceil(total / (64 * 1024)) * 1_000 : 0;
  return Math.min(SFTP_HARD_TOTAL_TIMEOUT_MS, Math.max(SFTP_MAX_TIMEOUT_MS, idleMs, sizeBudgetMs));
}

/**
 * 传输进度计时器：**空闲超时** + 总时长上限（兜底，防「一直在慢慢爬」无限期占住调用）。
 *
 * 每次有字节进展（派出 WRITE / 收到 WRITE 确认）就重置空闲计时器：只要还在动就一直放行，
 * 真正一动不动超过 idleMs 才算卡住。旧实现只有一个总时长计时器，于是两种误判同时存在：
 * 正常但慢的传输被总时长判死（并删掉半成品），而真卡死也要干等到总时长才报。
 */
function createProgressTimers(options: { idleMs: number; totalMs: number; onIdle(): void; onTotal(): void }): { touch(): void; stop(): void } {
  let idleTimer = setTimeout(options.onIdle, options.idleMs);
  idleTimer.unref?.();
  const totalTimer = setTimeout(options.onTotal, options.totalMs);
  totalTimer.unref?.();
  return {
    touch(): void {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(options.onIdle, options.idleMs);
      idleTimer.unref?.();
    },
    stop(): void {
      clearTimeout(idleTimer);
      clearTimeout(totalTimer);
    }
  };
}

/** SFTP 通道的最小结构视图（index.ts 注入真实实现，测试注入 fake）。 */
export interface SshSftpLike {
  readdir(path: string, callback: (error: Error | undefined, list: SshRemoteStatsEntry[] | undefined) => void): void;
  stat(path: string, callback: (error: Error | undefined, stats: SshRemoteStats | undefined) => void): void;
  /** 不跟随符号链接取元信息（删除目录时区分符号链接与真目录）。可选：缺省回退 stat。 */
  lstat?(path: string, callback: (error: Error | undefined, stats: SshRemoteStats | undefined) => void): void;
  realpath(path: string, callback: (error: Error | undefined, resolved: string | undefined) => void): void;
  unlink(path: string, callback: (error: Error | undefined) => void): void;
  /** 新建目录（右键菜单「新建文件夹」）。 */
  mkdir?(path: string, callback: (error: Error | undefined) => void): void;
  /** 删除空目录（递归删除末尾步骤）。 */
  rmdir?(path: string, callback: (error: Error | undefined) => void): void;
  /** 重命名或移动远端条目。 */
  rename?(srcPath: string, destPath: string, callback: (error: Error | undefined) => void): void;
  /** 远端读流（下载回退路径：当服务端大小未知或 fake 未实现 read 时使用）。调用方负责 destroy。 */
  createReadStream(path: string): NodeJS.ReadableStream;
  /**
   * 打开远端文件句柄（上传/下载并发流水线用）。flags 为 SFTP 标志串（`r` 读、`w` 截断+创建+写）。
   * 不用 ssh2 的远端 WriteStream：它从不发 finish（见 pipeUpload）。
   */
  open(path: string, flags: string, callback: (error: Error | undefined, handle: Buffer | undefined) => void): void;
  /**
   * 从**绝对偏移** position 读取到 buffer[offset, offset+length)（下载并发流水线用）。
   * 可选：真实 ssh2 SFTPWrapper 均实现；单测 fake 仅实现 createReadStream 时自动回退到流式下载。
   */
  read?(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, callback: (error: Error | undefined, bytesRead: number, buffer: Buffer, position: number) => void): void;
  /**
   * 在**绝对偏移** position 写入 buffer[offset, offset+length)（上传流水线用）。
   * 协议按 reqid 多路复用，同一句柄上的并发调用是安全的——流水线正是靠它提速。
   */
  write(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, callback: (error: Error | undefined) => void): void;
  /** 关闭句柄（上传流水线：等它回调后数据才算落盘，才能报 done）。 */
  close(handle: Buffer, callback: (error: Error | undefined) => void): void;
  end(): void;
}

export interface SshRemoteStats {
  size: number;
  mtime: number;
  mode: number;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

/** readdir 返回的条目（ssh2 的 FileEntryWithStats 形状）。 */
export interface SshRemoteStatsEntry {
  filename: string;
  attrs: SshRemoteStats;
}

export interface SshSftpDeps {
  sftp: SshSftpLike;
  terminalId: string;
  publish(event: SshEventData): void;
  /** Test seam：节流调度（缺省 setTimeout）。 */
  schedule?(callback: () => void): () => void;
  /** Test seam：元数据操作（realpath/readdir/stat）超时上限。 */
  metaTimeoutMs?: number;
  /** Test seam：下载 CLOSE 确认等待超时上限。 */
  closeTimeoutMs?: number;
}

// ——— 纯函数（无 IO，测试主战场） ———

/** POSIX 风格拼接：远端路径分隔符恒为 `/`，绝不引入 node:path 的 Windows 语义。 */
export function remoteJoin(dir: string, name: string): string {
  const base = dir.replace(/\/+$/u, "");
  if (!base) return `/${name}`;
  return `${base}/${name}`;
}

/** 上一级目录；根目录返回自身（面包屑「上一级」在根处禁用）。 */
export function remoteParent(dir: string): string {
  const trimmed = dir.replace(/\/+$/u, "");
  if (!trimmed || trimmed === "/") return "/";
  const index = trimmed.lastIndexOf("/");
  if (index < 0) return "/";
  return index === 0 ? "/" : trimmed.slice(0, index);
}

/** 远端条目类型判定：目录优先（符号链接若指向目录仍按目录展示，便于进入）。 */
export function remoteEntryKind(stats: SshRemoteStats): SshRemoteEntry["kind"] {
  if (stats.isDirectory()) return "directory";
  if (stats.isFile()) return "file";
  if (stats.isSymbolicLink()) return "link";
  return "other";
}

/** 目录优先、同类按名排序（对齐工作区文件树既有口径，localeCompare 稳定可预测）。 */
export function sortRemoteEntries(entries: SshRemoteEntry[]): SshRemoteEntry[] {
  return [...entries].sort((a, b) => {
    const aDir = a.kind === "directory";
    const bDir = b.kind === "directory";
    if (aDir !== bDir) return aDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** 人类可读大小；目录显示 `-`（目录的 size 在 SFTP 里无意义）。 */
export function formatRemoteSize(size: number, kind: SshRemoteEntry["kind"]): string {
  if (kind === "directory") return "-";
  if (!Number.isFinite(size) || size < 0) return "-";
  if (size < 1024) return `${size} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = size / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unitIndex]}`;
}

/** 人类可读修改时间（本地时区 `YYYY-MM-DD HH:mm`）；未知返回空串。 */
export function formatRemoteTime(mtimeSeconds: number): string {
  // SFTP 的 mtime 是 Unix 秒（SFTP.js:2615 readUInt32BE），不是毫秒。
  if (!Number.isFinite(mtimeSeconds) || mtimeSeconds <= 0) return "";
  const date = new Date(mtimeSeconds * 1000);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** POSIX 风格路径规整：展开 `~`、解析相对路径、消解 `.` 与 `..`、折叠重复 `/` 与末尾 `/`。 */
export function normalizeRemotePath(raw: string, home?: string, cwd?: string): string {
  const trimmed = raw.trim().replace(/\\/gu, "/");
  const normalizedHome = home && home.trim() ? home.trim().replace(/\/+$/u, "") || "/" : undefined;
  let expanded: string;
  if (!trimmed) {
    expanded = normalizedHome ?? "/";
  } else if (trimmed === "~") {
    expanded = normalizedHome ?? "/";
  } else if (trimmed.startsWith("~/")) {
    const base = normalizedHome === "/" ? "" : (normalizedHome ?? "");
    expanded = `${base}${trimmed.slice(1)}`;
  } else if (trimmed.startsWith("/")) {
    expanded = trimmed;
  } else {
    const base = (cwd?.trim() || normalizedHome || "/").replace(/\/+$/u, "");
    expanded = `${base}/${trimmed}`;
  }
  const stack: string[] = [];
  for (const part of expanded.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.length === 0 ? "/" : `/${stack.join("/")}`;
}

/** 格式化 POSIX 权限位（如 `drwxr-xr-x`）；mode 无效时返回 undefined。 */
export function formatRemoteMode(mode: number | undefined, kind: SshRemoteEntry["kind"]): string | undefined {
  if (typeof mode !== "number" || !Number.isFinite(mode) || mode <= 0) return undefined;
  const lead = kind === "directory" ? "d" : kind === "link" ? "l" : kind === "file" ? "-" : "?";
  const perm = mode & 0o7777;
  const rwx = [
    perm & 0o400 ? "r" : "-",
    perm & 0o200 ? "w" : "-",
    perm & 0o4000 ? (perm & 0o100 ? "s" : "S") : (perm & 0o100 ? "x" : "-"),
    perm & 0o040 ? "r" : "-",
    perm & 0o020 ? "w" : "-",
    perm & 0o2000 ? (perm & 0o010 ? "s" : "S") : (perm & 0o010 ? "x" : "-"),
    perm & 0o004 ? "r" : "-",
    perm & 0o002 ? "w" : "-",
    perm & 0o1000 ? (perm & 0o001 ? "t" : "T") : (perm & 0o001 ? "x" : "-")
  ].join("");
  return `${lead}${rwx}`;
}

/** 把远端 readdir 结果映射为可渲染条目（排序 + 格式化一次完成）。 */
export function toRemoteEntries(list: SshRemoteStatsEntry[]): SshRemoteEntry[] {
  return sortRemoteEntries(
    list.map((item) => {
      const kind = remoteEntryKind(item.attrs);
      const size = kind === "directory" ? 0 : item.attrs.size;
      const permissions = formatRemoteMode(item.attrs.mode, kind);
      return {
        name: item.filename,
        kind,
        size,
        sizeText: formatRemoteSize(item.attrs.size, kind),
        mtimeText: formatRemoteTime(item.attrs.mtime),
        mtimeMs: Number.isFinite(item.attrs.mtime) && item.attrs.mtime > 0 ? item.attrs.mtime * 1000 : 0,
        ...(permissions ? { permissions } : {})
      };
    })
  );
}

/**
 * 同名递增：`photo.png` → `photo-1.png` → `photo-2.png`…。`taken` 为已占用的名字
 * 集合（调用方逐次累积）。与 browser-save-image.ts 的落盘冲突策略同口径。
 */
export function nextAvailableName(filename: string, taken: Set<string>): string {
  if (!taken.has(filename)) return filename;
  const dot = filename.lastIndexOf(".");
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  const extension = dot > 0 ? filename.slice(dot) : "";
  for (let attempt = 1; ; attempt += 1) {
    const candidate = `${base}-${attempt}${extension}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** 远端文件名只取 basename 并清洗（防 `../../x` 逃出目标目录）。 */
export function safeRemoteName(raw: string): string {
  return sanitizeDownloadName(basename(raw.replace(/\\/gu, "/")));
}

/**
 * 粗筛二进制文件（扫描前 8KB）：含 NUL 字节或控制字符占比异常高即判定为二进制，
 * 避免在线文本编辑器打开压缩包/可执行文件/图片并在保存时损坏原文件。
 */
export function detectBinaryBuffer(buffer: Buffer): boolean {
  const sampleLen = Math.min(buffer.byteLength, 8192);
  if (sampleLen === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const byte = buffer[i]!;
    if (byte === 0) return true;
    // 允许常见空白控制符：\t(9) \n(10) \v(11) \f(12) \r(13) 以及 ESC(27)
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 11 && byte !== 12 && byte !== 13 && byte !== 27) {
      suspicious += 1;
    }
  }
  return suspicious / sampleLen > 0.1;
}

/** 识别文本原有行尾格式：CRLF 数量多于裸 LF 时判为 crlf，其余一律 lf（Linux 默认）。 */
export function detectTextEol(text: string): "lf" | "crlf" {
  let crlf = 0;
  let lfOnly = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      if (i > 0 && text.charCodeAt(i - 1) === 13) crlf += 1;
      else lfOnly += 1;
    }
  }
  return crlf > 0 && crlf >= lfOnly ? "crlf" : "lf";
}

/** 按指定行尾格式规整文本（编辑态内部统一使用 `\n`，写回前按选定行尾还原）。 */
export function applyTextEol(text: string, eol: "lf" | "crlf"): string {
  const normalized = text.replace(/\r\n?/gu, "\n");
  return eol === "crlf" ? normalized.replace(/\n/gu, "\r\n") : normalized;
}

export interface SftpReadTextOutcome {
  path: string;
  content: string;
  size: number;
  mtimeMs: number;
  permissions?: string;
  eol: "lf" | "crlf";
}

export type SftpWriteTextOutcome =
  | { status: "saved"; path: string; size: number; mtimeMs: number; permissions?: string }
  | { status: "conflict"; path: string; remoteSize: number; remoteMtimeMs: number };

// ——— 传输服务 ———

export interface SftpUploadRequest {
  localPath: string;
  remoteDir: string;
  remoteName?: string;
  /** 远端存在同名文件时是否覆盖。默认 true（直接覆盖）；显式传 false 时递增序号改名。 */
  overwrite?: boolean;
  timeoutMs?: number;
}

export interface SftpDownloadRequest {
  remotePath: string;
  /** 本地目录（绝对路径）。缺省=调用方按工作区解析，服务层不猜。 */
  localDir: string;
  timeoutMs?: number;
}

export interface SftpTransferOutcome {
  name: string;
  bytes: number;
  /** 上传=远端最终路径；下载=本地绝对路径。 */
  path: string;
  /** 降级完成时的说明（目前只在上传「按远端大小核对」路径出现，供回执如实交代）。 */
  note?: string;
}

interface ActiveTransfer {
  transferId: string;
  cancel(): void;
}

export class SshSftpTransferService {
  private sftp: SshSftpLike;
  private active: ActiveTransfer | undefined;
  /** beginTransfer 之后、真实中断器注册之前收到的取消请求（注册时兑现，见 beginTransfer）。 */
  private pendingCancelId: string | undefined;
  private disposed = false;
  private readonly metaTimeoutMs: number;
  private readonly closeTimeoutMs: number;

  constructor(private readonly deps: SshSftpDeps) {
    this.sftp = deps.sftp;
    this.metaTimeoutMs = Math.max(50, deps.metaTimeoutMs ?? SFTP_META_TIMEOUT_MS);
    this.closeTimeoutMs = Math.max(50, deps.closeTimeoutMs ?? SFTP_CLOSE_TIMEOUT_MS);
  }

  /** 远端 home（面包屑「主目录」）。失败或超时返回 undefined，由调用方退化到 `/`。 */
  home(): Promise<string | undefined> {
    return new Promise((resolveHome) => {
      let settled = false;
      const done = (value: string | undefined): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveHome(value);
      };
      const timer = setTimeout(() => done(undefined), this.metaTimeoutMs);
      timer.unref?.();
      try {
        this.sftp.realpath(".", (error, resolved) => {
          done(error || !resolved ? undefined : resolved);
        });
      } catch {
        done(undefined);
      }
    });
  }

  /** 列目录。path 缺省=远端 home（解析不出时退回 `/`），支持 `~` 与 `..` 规整。 */
  async list(path?: string): Promise<{ path: string; home?: string; entries: SshRemoteEntry[] }> {
    this.assertUsable();
    const home = await this.home();
    const target = path?.trim() ? normalizeRemotePath(path, home) : (home ? normalizeRemotePath(home) : "/");
    const list = await this.readDirRaw(target);
    return { path: target, ...(home ? { home } : {}), entries: toRemoteEntries(list) };
  }

  /** 在远端新建目录。 */
  async mkdir(path: string): Promise<string> {
    this.assertUsable();
    const home = await this.home();
    const target = normalizeRemotePath(path, home);
    if (target === "/") throw new Error("不能以根目录作为新建目录路径");
    const fn = this.sftp.mkdir;
    if (typeof fn !== "function") throw new Error("当前 SFTP 通道不支持新建文件夹");
    await this.runMetaOp(`新建目录超时：${target}`, (done) => {
      fn.call(this.sftp, target, (error) => {
        if (error) done(new Error(describeSftpError(error, `新建目录失败：${target}`)));
        else done(undefined);
      });
    });
    return target;
  }

  /** 在远端新建空白文件（独占创建，若同名已存在则明确报错，绝不覆盖）。 */
  async createFile(path: string): Promise<string> {
    this.assertUsable();
    const home = await this.home();
    const target = normalizeRemotePath(path, home);
    if (target === "/") throw new Error("无效的文件路径");
    if (await this.remoteExists(target)) {
      throw new Error(`远端已存在同名文件或目录：${target}`);
    }
    const handle = await this.runMetaOp<Buffer>(`新建文件超时：${target}`, (done) => {
      this.sftp.open(target, "wx", (error, opened) => {
        if (error || !opened) done(new Error(error ? describeSftpError(error, `新建文件失败：${target}`) : `无法创建文件：${target}`));
        else done(undefined, opened);
      });
    });
    await this.runMetaOp(`关闭新建文件句柄超时：${target}`, (done) => {
      this.sftp.close(handle, (error) => {
        if (error) done(new Error(describeSftpError(error, `新建文件收尾失败：${target}`)));
        else done(undefined);
      });
    });
    return target;
  }

  /** 远端文件或目录重命名/移动（目标已存在时拒绝覆盖）。 */
  async rename(from: string, to: string): Promise<{ from: string; to: string }> {
    this.assertUsable();
    const home = await this.home();
    const src = normalizeRemotePath(from, home);
    const dst = normalizeRemotePath(to, home);
    if (src === "/" || dst === "/") throw new Error("不允许重命名根目录");
    if (src === dst) return { from: src, to: dst };
    const fn = this.sftp.rename;
    if (typeof fn !== "function") throw new Error("当前 SFTP 通道不支持重命名");
    if (await this.remoteExists(dst)) {
      throw new Error(`目标名称已存在：${dst}`);
    }
    await this.runMetaOp(`重命名超时：${src}`, (done) => {
      fn.call(this.sftp, src, dst, (error) => {
        if (error) done(new Error(describeSftpError(error, `重命名失败：${src} → ${dst}`)));
        else done(undefined);
      });
    });
    return { from: src, to: dst };
  }

  /** 删除远端文件或目录（目录递归删除；符号链接仅删链接本身；硬拒绝删除 `/`）。 */
  async remove(paths: string[]): Promise<void> {
    this.assertUsable();
    const home = await this.home();
    const targets = [...new Set(paths.map((item) => normalizeRemotePath(item, home)))];
    if (targets.length === 0) throw new Error("请至少指定一个要删除的远端路径");
    for (const target of targets) {
      if (target === "/") throw new Error("禁止删除根目录 `/`");
    }
    for (const target of targets) {
      await this.removeEntry(target, 0);
    }
  }

  /** 读取远端文本文件（在线编辑用）：带体积上限、二进制拦截与行尾格式检测。 */
  async readTextFile(remotePath: string): Promise<SftpReadTextOutcome> {
    this.assertUsable();
    const home = await this.home();
    const target = normalizeRemotePath(remotePath, home);
    if (target === "/") throw new Error("不能编辑根目录 `/`");
    const stats = await this.remoteStats(target, true);
    if (!stats) throw new Error(`远端文件不存在或无法访问：${target}`);
    if (stats.isDirectory()) throw new Error(`不能编辑文件夹：${target}`);
    if (stats.size > SFTP_EDIT_MAX_BYTES) {
      throw new Error(`文件过大（${formatRemoteSize(stats.size, "file")}），超过在线编辑上限（2 MB），请下载到本地或在终端中查看`);
    }
    const buffer = await this.readRemoteBytes(target, SFTP_EDIT_MAX_BYTES);
    if (detectBinaryBuffer(buffer)) {
      throw new Error("检测到二进制文件，已阻止文本编辑以避免损坏文件，请改为下载到本地");
    }
    const rawText = buffer.toString("utf8");
    const eol = detectTextEol(rawText);
    const content = rawText.replace(/\r\n/gu, "\n");
    const permissions = formatRemoteMode(stats.mode, remoteEntryKind(stats));
    const mtimeMs = Number.isFinite(stats.mtime) && stats.mtime > 0 ? stats.mtime * 1000 : 0;
    return {
      path: target,
      content,
      size: buffer.byteLength,
      mtimeMs,
      ...(permissions ? { permissions } : {}),
      eol
    };
  }

  /**
   * 原位写回远端文本文件（保留 Linux 原权限位与符号链接指向）。
   * 若提供 expectedMtimeMs / expectedSize 且未 force，写前先核对远端元信息，发现外部改动时返回 conflict。
   */
  async writeTextFile(
    remotePath: string,
    content: string,
    options: { eol?: "lf" | "crlf"; expectedMtimeMs?: number; expectedSize?: number; force?: boolean } = {}
  ): Promise<SftpWriteTextOutcome> {
    this.assertUsable();
    const home = await this.home();
    const target = normalizeRemotePath(remotePath, home);
    if (target === "/") throw new Error("不允许写入根目录 `/`");
    const finalText = options.eol ? applyTextEol(content, options.eol) : content;
    const payload = Buffer.from(finalText, "utf8");
    if (payload.byteLength > SFTP_EDIT_MAX_BYTES) {
      throw new Error(`保存内容过大（${formatRemoteSize(payload.byteLength, "file")}），超过在线编辑上限（2 MB）`);
    }
    const current = await this.remoteStats(target, true);
    if (current?.isDirectory()) {
      throw new Error(`远端目标是文件夹，无法写入：${target}`);
    }
    if (!options.force && current && (options.expectedMtimeMs !== undefined || options.expectedSize !== undefined)) {
      const remoteMtimeMs = Number.isFinite(current.mtime) && current.mtime > 0 ? current.mtime * 1000 : 0;
      const mtimeChanged = options.expectedMtimeMs !== undefined && remoteMtimeMs !== options.expectedMtimeMs;
      const sizeChanged = options.expectedSize !== undefined && current.size !== options.expectedSize;
      if (mtimeChanged || sizeChanged) {
        return { status: "conflict", path: target, remoteSize: current.size, remoteMtimeMs };
      }
    }
    await this.writeRemoteBytes(target, payload);
    const after = await this.remoteStats(target, true);
    const permissions = after ? formatRemoteMode(after.mode, remoteEntryKind(after)) : undefined;
    const mtimeMs = after && Number.isFinite(after.mtime) && after.mtime > 0 ? after.mtime * 1000 : Date.now();
    return {
      status: "saved",
      path: target,
      size: after ? after.size : payload.byteLength,
      mtimeMs,
      ...(permissions ? { permissions } : {})
    };
  }

  /**
   * 上传单个本地文件到远端目录。默认覆盖远端同名普通文件（同名目标为目录时报错拒绝）；
   * 显式传入 `overwrite: false` 时同名递增序号改名。返回远端最终路径。
   */
  async upload(transferId: string, request: SftpUploadRequest): Promise<SftpTransferOutcome> {
    this.assertUsable();
    this.beginTransfer(transferId, "upload");

    try {
      let size: number;
      try {
        const info = await stat(request.localPath);
        if (!info.isFile()) throw new Error(`只能上传普通文件：${request.localPath}`);
        size = info.size;
      } catch (error) {
        throw error instanceof Error && error.message.startsWith("只能上传") ? error : new Error(`无法读取本地文件：${request.localPath}`);
      }

      const name = request.remoteName?.trim() ? safeRemoteName(request.remoteName) : safeRemoteName(basename(request.localPath));
      const dir = request.remoteDir.replace(/\/+$/u, "") || "/";
      const overwrite = request.overwrite !== false;
      let finalName = name;
      let existedBefore = false;
      if (overwrite) {
        const targetPath = remoteJoin(dir, name);
        const existing = await this.remoteStats(targetPath, true);
        if (existing?.isDirectory()) {
          throw new Error(`远端已存在同名文件夹，无法覆盖：${targetPath}`);
        }
        existedBefore = existing !== undefined;
      } else {
        const taken = await this.remoteNames(dir);
        finalName = nextAvailableName(name, taken);
      }
      const remotePath = remoteJoin(dir, finalName);

      const result = await this.pipeUpload(transferId, "upload", finalName, {
        localPath: request.localPath,
        total: size,
        timeoutMs: request.timeoutMs,
        remotePath,
        // 覆盖已有文件时，若 open 失败（如只读权限不足）或传输中断，绝不能盲目 unlink 原文件。
        onCleanup: () => {
          if (!existedBefore) this.removeRemote(remotePath);
        }
      });
      this.publishState(transferId, "upload", finalName, result.bytes, size, "done");
      return {
        name: finalName,
        bytes: result.bytes,
        path: remotePath,
        // 降级完成（最后一个确认未回、已按远端大小核对）必须如实交代，不能当作正常路径。
        ...(result.recoveredBySizeCheck
          ? { note: "远端字节数已核对一致，但最后一个传输确认未收到（链路/服务端未回 STATUS）——按成功处理，远端文件保留。" }
          : {})
      };
    } finally {
      this.finish();
    }
  }

  /**
   * 下载远端文件到本地目录。先写 `<name>.part` 再 rename；失败/取消清理半成品，
   * 绝不留下看着像完整文件的残片。
   */
  async download(transferId: string, request: SftpDownloadRequest): Promise<SftpTransferOutcome> {
    this.assertUsable();
    this.beginTransfer(transferId, "download");

    try {
      const dir = resolve(request.localDir);
      const rawName = request.remotePath.split("/").pop() ?? "";
      const name = safeRemoteName(rawName) || "download";
      const total = await this.remoteSize(request.remotePath);

      await mkdir(dir, { recursive: true });
      // 用 `wx` 独占创建 `.part` 占位：同名冲突时递增，避免覆盖也避免竞态。
      const { finalName, partPath } = await reserveLocalPart(dir, name);
      const finalPath = join(dir, finalName);
      try {
        // 大小已知且底层支持 SFTP READ 原语 → 走并发流水线（与上传 512KB 窗口对等）；
        // 大小未知（特殊虚拟文件/stat 失败）或旧 fake 未实现 read → 回退到流式 pipe。
        const bytes = typeof this.sftp.read === "function" && total !== undefined
          ? await this.pipeDownload(transferId, finalName, {
              remotePath: request.remotePath,
              partPath,
              total,
              timeoutMs: request.timeoutMs,
              onCleanup: () => this.removeLocal(partPath)
            })
          : await this.pipeTransfer(transferId, "download", finalName, {
              total,
              timeoutMs: request.timeoutMs,
              createRemoteRead: () => this.sftp.createReadStream(request.remotePath),
              createLocalWrite: () => createWriteStream(partPath),
              onCleanup: () => this.removeLocal(partPath)
            });
        // 先确保最终名仍未被占用（保留期间可能被外部创建），再改名——绝不覆盖。
        if (await pathExists(finalPath)) {
          throw new Error(`本地文件已存在：${finalName}（不会覆盖已有文件）`);
        }
        await renameLocal(partPath, finalPath);
        this.publishState(transferId, "download", finalName, bytes, total ?? bytes, "done", {
          relativePath: [...DOWNLOAD_DIR_SEGMENTS, finalName].join("/")
        });
        return { name: finalName, bytes, path: finalPath };
      } catch (error) {
        await this.removeLocal(partPath);
        throw error;
      }
    } finally {
      this.finish();
    }
  }

  /** 当前在途传输的 id（无则 undefined）。多文件传输时是子 id（`base#index`）。 */
  activeTransferId(): string | undefined {
    return this.active?.transferId;
  }

  /** 取消在途传输（幂等）。半成品清理由 pipeTransfer 的失败路径负责。 */
  cancel(transferId: string): boolean {
    if (!this.active || this.active.transferId !== transferId) return false;
    this.active.cancel();
    return true;
  }

  /** 连接销毁：取消在途传输并关掉 SFTP 通道。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active?.cancel();
    try {
      this.sftp.end();
    } catch {
      // 已销毁的通道再 end 属幂等路径
    }
  }

  // ——— 内部 ———

  private assertUsable(): void {
    if (this.disposed) throw new Error("SSH 连接已关闭，无法传输文件");
  }

  private beginTransfer(transferId: string, direction: "upload" | "download"): void {
    if (this.active) {
      throw new Error("该连接已有文件传输在进行中，请等待完成或先取消（同一连接同时只允许一个传输）");
    }
    // 真实中断器由 pipeUpload / pipeTransfer 在初始化完成后才注册；在那之前先记下取消请求，
    // 注册时立即兑现——否则「刚发起就点取消」会拿到 true 却什么都没发生（传输照跑）。
    this.active = {
      transferId,
      cancel: () => {
        this.pendingCancelId = transferId;
      }
    };
    // direction 只用于 assertUsable 之后的语义校验，当前无额外分支。
    void direction;
  }

  private finish(): void {
    this.active = undefined;
    this.pendingCancelId = undefined;
  }

  private runMetaOp<T = void>(timeoutMessage: string, invoke: (done: (error: Error | undefined, value?: T) => void) => void): Promise<T> {
    return new Promise<T>((resolveOp, rejectOp) => {
      let settled = false;
      const finish = (error: Error | undefined, value?: T): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) rejectOp(error);
        else resolveOp(value as T);
      };
      const timer = setTimeout(() => {
        finish(new Error(`${timeoutMessage}（${Math.round(this.metaTimeoutMs / 1000)} 秒未响应）`));
      }, this.metaTimeoutMs);
      timer.unref?.();
      try {
        invoke(finish);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private readDirRaw(target: string): Promise<SshRemoteStatsEntry[]> {
    return this.runMetaOp<SshRemoteStatsEntry[]>(`读取目录超时：${target}`, (done) => {
      this.sftp.readdir(target, (error, entries) => {
        if (error) done(new Error(describeSftpError(error, `读取目录失败：${target}`)));
        else done(undefined, entries ?? []);
      });
    });
  }

  private remoteStats(remotePath: string, followLinks: boolean): Promise<SshRemoteStats | undefined> {
    return new Promise((resolveStats) => {
      let settled = false;
      const finish = (value: SshRemoteStats | undefined): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveStats(value);
      };
      const timer = setTimeout(() => finish(undefined), this.metaTimeoutMs);
      timer.unref?.();
      const statFn = !followLinks && typeof this.sftp.lstat === "function" ? this.sftp.lstat : this.sftp.stat;
      try {
        statFn.call(this.sftp, remotePath, (error, stats) => {
          finish(error || !stats ? undefined : stats);
        });
      } catch {
        finish(undefined);
      }
    });
  }

  private async remoteExists(remotePath: string): Promise<boolean> {
    return (await this.remoteStats(remotePath, false)) !== undefined;
  }

  /** 读取远端小文件到内存缓冲（在线编辑专用，带体积上限与超时保护）。 */
  private async readRemoteBytes(target: string, maxBytes: number): Promise<Buffer> {
    const sftpRead = this.sftp.read;
    if (typeof sftpRead === "function") {
      const handle = await this.runMetaOp<Buffer>(`打开远端文件超时：${target}`, (done) => {
        this.sftp.open(target, "r", (error, opened) => {
          if (error || !opened) done(new Error(error ? describeSftpError(error, `读取远端文件失败：${target}`) : `无法打开远端文件：${target}`));
          else done(undefined, opened);
        });
      });
      const chunks: Buffer[] = [];
      let offset = 0;
      try {
        while (true) {
          const buf = Buffer.allocUnsafe(DOWNLOAD_CHUNK_BYTES);
          const bytesRead = await this.runMetaOp<number>(`读取远端文件超时：${target}`, (done) => {
            sftpRead.call(this.sftp, handle, buf, 0, buf.length, offset, (error, readCount) => {
              if (error) done(new Error(describeSftpError(error, `读取远端文件失败：${target}`)));
              else done(undefined, readCount ?? 0);
            });
          });
          if (bytesRead <= 0) break;
          offset += bytesRead;
          if (offset > maxBytes) {
            throw new Error(`文件过大，超过在线编辑上限（${formatRemoteSize(maxBytes, "file")}），请下载到本地或在终端中查看`);
          }
          chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
        }
      } finally {
        try {
          await this.runMetaOp(`关闭远端文件句柄超时：${target}`, (done) => {
            this.sftp.close(handle, () => done(undefined));
          });
        } catch {
          // 关闭失败不掩盖读取结果或原始错误
        }
      }
      return Buffer.concat(chunks, offset);
    }

    return new Promise<Buffer>((resolveBytes, rejectBytes) => {
      let settled = false;
      const chunks: Buffer[] = [];
      let total = 0;
      let stream: NodeJS.ReadableStream;
      const finish = (error: Error | undefined, value?: Buffer): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          try { (stream as { destroy?: () => void })?.destroy?.(); } catch { /* 幂等 */ }
          rejectBytes(error);
        } else {
          resolveBytes(value!);
        }
      };
      const timer = setTimeout(() => {
        finish(new Error(`读取远端文件超时：${target}（${Math.round(this.metaTimeoutMs / 1000)} 秒未响应）`));
      }, this.metaTimeoutMs);
      timer.unref?.();
      try {
        stream = this.sftp.createReadStream(target);
      } catch (error) {
        finish(error instanceof Error ? new Error(describeSftpError(error, `读取远端文件失败：${target}`)) : new Error(String(error)));
        return;
      }
      stream.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
        total += buf.byteLength;
        if (total > maxBytes) {
          finish(new Error(`文件过大，超过在线编辑上限（${formatRemoteSize(maxBytes, "file")}），请下载到本地或在终端中查看`));
          return;
        }
        chunks.push(buf);
      });
      stream.on("error", (error: Error) => {
        finish(new Error(describeSftpError(error, `读取远端文件失败：${target}`)));
      });
      stream.on("end", () => {
        finish(undefined, Buffer.concat(chunks, total));
      });
    });
  }

  /** 原位覆盖写入远端小文件（在线编辑保存专用，使用 OPEN("w") 保留原权限位与软链接指向）。 */
  private async writeRemoteBytes(target: string, payload: Buffer): Promise<void> {
    const formatWriteError = (error: Error, prefix: string): Error => {
      const code = (error as { code?: unknown }).code;
      const base = describeSftpError(error, prefix);
      if (code === 3 || /permission denied/iu.test(error.message)) {
        return new Error(`${base}（权限不足，可在终端使用 sudo 编辑）`);
      }
      return new Error(base);
    };
    const handle = await this.runMetaOp<Buffer>(`打开远端文件写入超时：${target}`, (done) => {
      this.sftp.open(target, "w", (error, opened) => {
        if (error || !opened) done(error ? formatWriteError(error, `保存远端文件失败：${target}`) : new Error(`无法写入远端文件：${target}`));
        else done(undefined, opened);
      });
    });
    let closed = false;
    try {
      for (let offset = 0; offset < payload.byteLength; offset += UPLOAD_CHUNK_BYTES) {
        const length = Math.min(UPLOAD_CHUNK_BYTES, payload.byteLength - offset);
        await this.runMetaOp(`写入远端文件超时：${target}`, (done) => {
          this.sftp.write(handle, payload, offset, length, offset, (error) => {
            if (error) done(formatWriteError(error, `保存远端文件失败：${target}`));
            else done(undefined);
          });
        });
      }
      await this.runMetaOp(`关闭远端文件句柄超时：${target}`, (done) => {
        this.sftp.close(handle, (error) => {
          closed = true;
          if (error) done(formatWriteError(error, `保存远端文件收尾失败：${target}`));
          else done(undefined);
        });
      });
    } catch (error) {
      if (!closed) {
        try { this.sftp.close(handle, () => {}); } catch { /* 幂等 */ }
      }
      throw error;
    }
  }

  private async removeEntry(target: string, depth: number): Promise<void> {
    if (depth > 64) throw new Error(`目录层级过深，已中止删除：${target}`);
    const stats = await this.remoteStats(target, false);
    if (!stats) {
      throw new Error(`远端路径不存在或无法访问：${target}`);
    }
    const isRealDir = stats.isDirectory() && !stats.isSymbolicLink();
    if (!isRealDir) {
      await this.runMetaOp(`删除文件超时：${target}`, (done) => {
        this.sftp.unlink(target, (error) => {
          if (error) done(new Error(describeSftpError(error, `删除失败：${target}`)));
          else done(undefined);
        });
      });
      return;
    }
    const children = await this.readDirRaw(target);
    for (const child of children) {
      if (child.filename === "." || child.filename === "..") continue;
      await this.removeEntry(remoteJoin(target, child.filename), depth + 1);
    }
    const rmdirFn = this.sftp.rmdir;
    if (typeof rmdirFn !== "function") throw new Error("当前 SFTP 通道不支持删除目录");
    await this.runMetaOp(`删除目录超时：${target}`, (done) => {
      rmdirFn.call(this.sftp, target, (error) => {
        if (error) done(new Error(describeSftpError(error, `删除目录失败：${target}`)));
        else done(undefined);
      });
    });
  }

  private async remoteNames(dir: string): Promise<Set<string>> {
    return new Promise((resolveNames) => {
      let settled = false;
      const done = (names: Set<string>): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveNames(names);
      };
      const timer = setTimeout(() => done(new Set()), this.metaTimeoutMs);
      timer.unref?.();
      try {
        this.sftp.readdir(dir, (error, entries) => {
          // 目录不可读（新建目录/无权限）不该阻断上传：空集合 → 直接用原名。
          done(new Set(error ? [] : (entries ?? []).map((entry) => entry.filename)));
        });
      } catch {
        done(new Set());
      }
    });
  }

  /**
   * 远端文件大小。默认带 `metaTimeoutMs` 上限，核对路径可传更短看门狗：
   * stat 自己挂住时绝不永久占住连接。
   */
  private remoteSize(remotePath: string, timeoutMs = this.metaTimeoutMs): Promise<number | undefined> {
    return new Promise((resolveSize) => {
      let settled = false;
      const finish = (value: number | undefined): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveSize(value);
      };
      const timer = setTimeout(() => finish(undefined), timeoutMs);
      timer.unref?.();
      try {
        this.sftp.stat(remotePath, (error, stats) => {
          finish(error || !stats ? undefined : stats.size);
        });
      } catch {
        finish(undefined);
      }
    });
  }

  private removeRemote(remotePath: string): void {
    this.sftp.unlink(remotePath, () => {
      // 远端清理失败不改变原始失败原因：只做尽力而为。
    });
  }

  private async removeLocal(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch {
      // 半成品不存在/已被清理：幂等
    }
  }

  private publishState(
    transferId: string,
    direction: "upload" | "download",
    name: string,
    transferred: number,
    total: number,
    state: "running" | "done" | "error" | "cancelled",
    extra: { error?: string; relativePath?: string } = {}
  ): void {
    this.deps.publish({
      type: "transfer",
      terminalId: this.deps.terminalId,
      transferId,
      direction,
      name,
      state,
      transferred,
      total,
      ...extra
    });
  }

  /**
   * 上传：自建并发流水线（OPEN → 并发 WRITE → CLOSE）。
   *
   * **为什么不用 `sftp.createWriteStream(remotePath)` + `read.pipe(write)`**（旧实现）：
   * `pipeTransfer` 只在 `write.on("finish")` 里 resolve，而 ssh2 的远端 WriteStream
   * **永远不会发 finish**——它的 `_final()` 先 `destroy()` 再回调 cb，于是 finish 永不
   * 触发；真正发出来的是 close（`closeStream()` 在无错时 `stream.emit('close')`，
   * 见 SFTP.js:3833–3860 一带）。旧注释正好判断反了（写的是「emitClose=false 所以不发
   * close」——不发的是 finish）。后果是**每次上传都只能等超时**，然后走清理把**其实
   * 已经传完**的远端文件 unlink 掉：用户看到的就是「卡很久，最后报超时，远端什么都没有」。
   *
   * 同时把串行改流水线：旧实现一包一等，吞吐 ≈ `64KB / RTT`（实测海外 RTT 127ms 时约
   * 180–290 KB/s，而本机上行有 620–740 KB/s，时间都花在等往返上）。这里维持
   * `UPLOAD_CONCURRENCY` 个 WRITE 同时在途。SFTP 按 reqid 多路复用，同一句柄并发写是
   * 协议允许的——ssh2 自己的 fastXfer（fastPut）就是这么干的。
   *
   * 完成判据用 **CLOSE 的回调**：服务端确认句柄关闭后数据才算落盘，此时报 done 才不会说谎。
   *
   * 另一条硬约束（2026-10-09 修）：**OPEN 回调到达之前不读本地流**。读流几乎立刻
   * 出数据，而 OPEN 要等一个 RTT；旧实现在这段窗口里照读并把块丢掉，RTT 越大丢得
   * 越多（真机实测 100ms RTT 下整文件丢光、报「上传成功 0 字节」）。
   *
   * 超时口径（2026-10-09 用户报「上传完了就是不结束，像没有结束标识」）：空闲超时 +
   * **到点先核对远端文件大小**。最后一个确认（WRITE/CLOSE 的 STATUS）没回来时，远端
   * 文件往往已经完整；旧实现到点就 unlink，把一份好文件删掉。
   */
  private pipeUpload(
    transferId: string,
    direction: "upload",
    name: string,
    options: { localPath: string; total: number; timeoutMs?: number; remotePath: string; onCleanup(): void }
  ): Promise<{ bytes: number; recoveredBySizeCheck: boolean }> {
    return new Promise<{ bytes: number; recoveredBySizeCheck: boolean }>((resolveDone, rejectDone) => {
      const total = options.total;
      const idleMs = resolveIdleTimeout(options.timeoutMs);
      const totalMs = resolveTotalTimeout(total, idleMs);

      // 本地读流按「一块」为单位产出。不用 pipe：我们要的是「在途 WRITE 达配额就停」
      // 的反压语义，交给流自己 pipe 会把数据无节制地灌进内存排队。
      const source = createReadStream(options.localPath, { highWaterMark: UPLOAD_CHUNK_BYTES });

      let handle: Buffer | undefined;
      let offset = 0;
      let inflight = 0;
      let transferred = 0;
      /** 已从本地读出的字节数。不变量：收尾时必须 === transferred（见 closeWhenDrained）。 */
      let consumed = 0;
      let settled = false;
      let cancelled = false;
      let lastPublishedAt = 0;
      let sourceEnded = false;

      const teardown = (): void => {
        timers.stop();
        source.destroy();
        // 成功路径由 closeWhenDrained 关句柄；失败/取消路径在这里补一刀，避免句柄泄漏。
        if (handle) {
          const closing = handle;
          handle = undefined;
          try { this.sftp.close(closing, () => { /* 失败路径的关闭结果无关紧要 */ }); } catch { /* 幂等 */ }
        }
      };

      const fail = (error: Error, state: "error" | "cancelled"): void => {
        if (settled) return;
        settled = true;
        teardown();
        options.onCleanup();
        this.publishState(transferId, direction, name, transferred, total, state, { error: error.message });
        rejectDone(error);
      };

      /**
       * 空闲/总时长到点：**先核对远端文件大小再决定生死**。
       *
       * 用户 2026-10-09 报的现象（小文件，面板与 AI 均复现）：进度走完、远端文件其实完整，
       * 但「就是不结束，像没有结束标识」——最后一个确认（CLOSE 或 WRITE 的 STATUS）
       * 没回来。旧实现到点直接 unlink，把一份好文件删掉。现在：远端字节数与预期一致
       * ⇒ 判成功（保留文件，回执里如实注明降级完成）；不一致 ⇒ 才是真失败，照旧清理。
       */
      const resolveStall = (reason: "idle" | "total"): void => {
        if (settled) return;
        const label = reason === "idle"
          ? `传输超时（${Math.round(idleMs / 1000)} 秒内没有任何字节被确认）`
          : `传输超过总时长上限（${Math.round(totalMs / 1000)} 秒）`;
        void this.remoteSize(options.remotePath, STALL_VERIFY_TIMEOUT_MS).then((remoteBytes) => {
          if (settled) return;
          if (remoteBytes !== undefined && remoteBytes === total) {
            settled = true;
            teardown(); // 顺便尽力关掉远端句柄（不等它的确认）
            resolveDone({ bytes: total, recoveredBySizeCheck: true });
            return;
          }
          fail(new Error(`${label}，已中止并清理未完成的文件`), "error");
        });
      };

      const timers = createProgressTimers({
        idleMs,
        totalMs,
        onIdle: () => resolveStall("idle"),
        onTotal: () => resolveStall("total")
      });

      // 注册真实中断器，供 cancel() 调用；并兑现注册之前收到的取消请求。
      if (this.active && this.active.transferId === transferId) {
        this.active.cancel = () => {
          if (settled) return;
          cancelled = true;
          fail(new Error("传输已取消"), "cancelled");
        };
        if (this.pendingCancelId === transferId) this.active.cancel();
      }

      source.on("error", (error: Error) => fail(error, cancelled ? "cancelled" : "error"));

      const publishProgress = (): void => {
        const now = Date.now();
        if (now - lastPublishedAt >= PROGRESS_INTERVAL_MS) {
          lastPublishedAt = now;
          this.publishState(transferId, direction, name, transferred, total, "running");
        }
      };

      /** 所有块写清、本地也读完 → CLOSE，等它的回调才算成功。 */
      const closeWhenDrained = (): void => {
        if (settled || !handle) return;
        // 收尾不变量：**从本地读出的每一个字节都必须已经派给远端**。
        // 旧实现让 pump 在 OPEN 回调之前就能读流，读到的块因 handle 未就绪被
        // `dispatch` 直接 return 丢掉（既不写也不计字节，offset 不前进）——
        // 真机实测（OpenSSH + 100ms RTT）**整个文件被丢光**却报「上传成功 0 字节」，
        // 本机回环也会随机丢 1–2 块并把文件静默截短。这里把它变成一声明确的失败
        // （远端半成品照常清理），任何「读了没写」的路径都不可能再伪装成成功。
        if (consumed !== transferred) {
          fail(new Error(`上传中止：本地已读 ${consumed} 字节，只有 ${transferred} 字节写出到远端（远端文件已清理）`), "error");
          return;
        }
        const closing = handle;
        handle = undefined;
        this.sftp.close(closing, (error) => {
          if (settled) return;
          if (error) {
            fail(error, cancelled ? "cancelled" : "error");
            return;
          }
          settled = true;
          timers.stop();
          resolveDone({ bytes: transferred, recoveredBySizeCheck: false });
        });
      };

      /** 一块写完后：补派下一块（维持配额），或收尾。 */
      const onWriteDone = (error: Error | undefined): void => {
        inflight -= 1;
        if (error) {
          fail(error, cancelled ? "cancelled" : "error");
          return;
        }
        if (settled) return;
        timers.touch(); // 收到确认＝有进展
        if (sourceEnded && inflight === 0) {
          closeWhenDrained();
          return;
        }
        pump();
      };

      /**
       * 派一块：截取当前偏移处的字节，占用一个在途名额。
       * 句柄由调用方**传入**而不是就地读 `handle`——没有句柄就没有写入口，
       * 那种「读到了却写不了」的状态在 pump 里就被挡住了，这里不存在丢弃分支。
       */
      const dispatch = (chunk: Buffer, activeHandle: Buffer): void => {
        const position = offset;
        offset += chunk.length;
        inflight += 1;
        transferred += chunk.length;
        timers.touch(); // 派出字节＝有进展
        publishProgress();
        this.sftp.write(activeHandle, chunk, 0, chunk.length, position, (error) => {
          onWriteDone(error ?? undefined);
        });
      };

      /**
       * 在配额内尽量多派块。用显式 read() 而不是 data 事件：暂停/恢复的时机由我们
       * 自己掌握（在途数达配额就停手），不必和流内部缓冲抢节奏。
       *
       * **句柄未就绪时一个字节都不读**：SFTP 的 OPEN 要等一个 RTT，而本地读流
       * 几乎立刻就有数据（'readable' 先于 open 回调到达）。旧实现照样读，读到的块
       * 无处可写被丢掉——磁盘越快、RTT 越大丢得越多（实测 RTT 100ms 时整文件丢光）。
       * 停手后读流只会缓冲到 highWaterMark 就自然反压，不会把文件灌进内存。
       */
      const pump = (): void => {
        if (settled || !handle) return;
        const activeHandle = handle;
        while (!sourceEnded && inflight < UPLOAD_CONCURRENCY) {
          const chunk = source.read() as Buffer | null;
          if (chunk === null) break; // 暂无数据，等 readable 事件再试
          consumed += chunk.length;
          dispatch(chunk, activeHandle);
        }
        // 本地读完 + 在途清空：可能是空文件，也可能是最后一块刚好写完。
        if (!settled && sourceEnded && inflight === 0) closeWhenDrained();
      };

      source.on("readable", () => pump());
      source.on("end", () => {
        sourceEnded = true;
        pump();
      });

      this.sftp.open(options.remotePath, "w", (error, openedHandle) => {
        if (settled) {
          if (openedHandle) {
            try { this.sftp.close(openedHandle, () => { /* 幂等 */ }); } catch { /* 幂等 */ }
          }
          return;
        }
        if (error || !openedHandle) {
          fail(error ?? new Error(`无法在远端创建文件：${options.remotePath}`), cancelled ? "cancelled" : "error");
          return;
        }
        handle = openedHandle;
        timers.touch();
        // pump 在句柄就绪前不读流，所以 open 之前攒下的数据（以及空文件）都停在
        // 这里：显式补一轮，否则会等一个永不到来的 readable。
        pump();
      });
    });
  }

  /**
   * 下载：自建并发流水线（OPEN → 并发 READ + 本地按偏移 pwrite → CLOSE）。
   *
   * 高 RTT 链路上 `createReadStream().pipe()` 受限于单流窗口，吞吐远低于上传流水线。
   * 这里以 16 × 32KB 并发读并在本地 `.part` 句柄上按绝对偏移直接写入，内存有界（≤512KB），
   * 支持短读续读、空闲超时与 Windows 句柄关闭后再删 `.part`。
   */
  private pipeDownload(
    transferId: string,
    name: string,
    options: { remotePath: string; partPath: string; total: number; timeoutMs?: number; onCleanup(): Promise<void> }
  ): Promise<number> {
    const sftpRead = this.sftp.read!;
    return new Promise<number>((resolveDone, rejectDone) => {
      const total = options.total;
      const idleMs = resolveIdleTimeout(options.timeoutMs);
      const totalMs = resolveTotalTimeout(total, idleMs);

      let remoteHandle: Buffer | undefined;
      let localHandle: FileHandle | undefined;
      let localClosePromise: Promise<void> | undefined;
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      let finalizing = false;
      let nextOffset = 0;
      let inflight = 0;
      let transferred = 0;
      let eof = false;
      let settled = false;
      let cancelled = false;
      let lastPublishedAt = 0;

      const clearCloseTimer = (): void => {
        if (closeTimer !== undefined) {
          clearTimeout(closeTimer);
          closeTimer = undefined;
        }
      };

      const closeLocalOnce = (): Promise<void> => {
        if (localClosePromise) return localClosePromise;
        const closingLocal = localHandle;
        localHandle = undefined;
        if (!closingLocal) return Promise.resolve();
        localClosePromise = closingLocal.close();
        return localClosePromise;
      };

      const closeHandles = async (): Promise<void> => {
        timers.stop();
        clearCloseTimer();
        if (remoteHandle) {
          const closing = remoteHandle;
          remoteHandle = undefined;
          try { this.sftp.close(closing, () => { /* 幂等 */ }); } catch { /* 幂等 */ }
        }
        try { await closeLocalOnce(); } catch { /* 幂等 */ }
      };

      const fail = (error: Error, state: "error" | "cancelled"): void => {
        if (settled) return;
        settled = true;
        // Windows 上必须等本地 FileHandle 关闭完成后再 unlink .part，否则会 EBUSY 残留。
        void closeHandles().finally(() => {
          void options.onCleanup().finally(() => {
            this.publishState(transferId, "download", name, transferred, total, state, { error: error.message });
            rejectDone(error);
          });
        });
      };

      const timers = createProgressTimers({
        idleMs,
        totalMs,
        onIdle: () => fail(new Error(`传输超时（${Math.round(idleMs / 1000)} 秒内没有任何数据到达），已中止并清理未完成的文件`), "error"),
        onTotal: () => fail(new Error(`传输超过总时长上限（${Math.round(totalMs / 1000)} 秒），已中止并清理未完成的文件`), "error")
      });

      if (this.active && this.active.transferId === transferId) {
        this.active.cancel = () => {
          if (settled) return;
          cancelled = true;
          fail(new Error("传输已取消"), "cancelled");
        };
        if (this.pendingCancelId === transferId) this.active.cancel();
      }

      const publishProgress = (): void => {
        const now = Date.now();
        if (now - lastPublishedAt >= PROGRESS_INTERVAL_MS) {
          lastPublishedAt = now;
          this.publishState(transferId, "download", name, transferred, total, "running");
        }
      };

      const finishIfDrained = (): void => {
        if (settled || finalizing || inflight > 0) return;
        if (!eof && nextOffset < total) return;
        finalizing = true;
        const closingRemote = remoteHandle;
        remoteHandle = undefined;
        timers.stop();
        const finalize = (): void => {
          if (settled) return;
          settled = true;
          clearCloseTimer();
          resolveDone(transferred);
        };
        const closeLocalAndDone = (): void => {
          void closeLocalOnce().then(finalize, (error: unknown) => {
            fail(error instanceof Error ? error : new Error(String(error)), cancelled ? "cancelled" : "error");
          });
        };
        if (!closingRemote) {
          closeLocalAndDone();
          return;
        }
        // 等远端 CLOSE 确认期间必须有看门狗且保留 localHandle：
        // 若远端报错、取消或永不回 CLOSE，fail() 仍能先关本地句柄再 unlink .part，绝不锁死 active。
        closeTimer = setTimeout(() => {
          fail(new Error(`关闭远端文件句柄超时（${Math.round(this.closeTimeoutMs / 1000)} 秒未响应），已中止并清理未完成的文件`), "error");
        }, this.closeTimeoutMs);
        closeTimer.unref?.();
        this.sftp.close(closingRemote, (error) => {
          clearCloseTimer();
          if (settled) return;
          if (error) {
            fail(error, cancelled ? "cancelled" : "error");
            return;
          }
          closeLocalAndDone();
        });
      };

      /** 读取指定区间 `[pos, pos + len)`，若服务端单次返回短读则在同一槽位内续读完该区间。 */
      const readRange = (activeRemote: Buffer, activeLocal: FileHandle, pos: number, len: number): void => {
        if (settled) return;
        const buffer = Buffer.allocUnsafe(len);
        sftpRead(activeRemote, buffer, 0, len, pos, (error, bytesRead) => {
          if (settled) return;
          if (error) {
            inflight -= 1;
            fail(error, cancelled ? "cancelled" : "error");
            return;
          }
          if (!bytesRead || bytesRead <= 0) {
            eof = true;
            inflight -= 1;
            finishIfDrained();
            return;
          }
          timers.touch();
          void activeLocal.write(buffer, 0, bytesRead, pos).then(() => {
            if (settled) return;
            transferred += bytesRead;
            timers.touch();
            publishProgress();
            if (bytesRead < len && !eof) {
              readRange(activeRemote, activeLocal, pos + bytesRead, len - bytesRead);
              return;
            }
            inflight -= 1;
            pump();
          }, (writeError: unknown) => {
            inflight -= 1;
            fail(writeError instanceof Error ? writeError : new Error(String(writeError)), cancelled ? "cancelled" : "error");
          });
        });
      };

      const pump = (): void => {
        if (settled || !remoteHandle || !localHandle) return;
        const activeRemote = remoteHandle;
        const activeLocal = localHandle;
        while (!eof && nextOffset < total && inflight < DOWNLOAD_CONCURRENCY) {
          const pos = nextOffset;
          const len = Math.min(DOWNLOAD_CHUNK_BYTES, total - pos);
          nextOffset += len;
          inflight += 1;
          readRange(activeRemote, activeLocal, pos, len);
        }
        finishIfDrained();
      };

      // 先打开本地占位文件句柄，再 OPEN 远端文件并起泵。
      void open(options.partPath, "r+").then((openedLocal) => {
        if (settled) {
          void openedLocal.close().catch(() => {});
          return;
        }
        localHandle = openedLocal;
        this.sftp.open(options.remotePath, "r", (error, openedRemote) => {
          if (settled) {
            if (openedRemote) {
              try { this.sftp.close(openedRemote, () => {}); } catch { /* 幂等 */ }
            }
            return;
          }
          if (error || !openedRemote) {
            fail(error ?? new Error(`无法读取远端文件：${options.remotePath}`), cancelled ? "cancelled" : "error");
            return;
          }
          remoteHandle = openedRemote;
          timers.touch();
          pump();
        });
      }, (error: unknown) => {
        fail(error instanceof Error ? error : new Error(String(error)), cancelled ? "cancelled" : "error");
      });
    });
  }

  /**
   * 核心 pipe：读流 → 写流，按字节计进度（节流推送），支持取消/超时。
   * **仅用于下载**（远端读 → 本地 fs 写）：下载方向的写流是 Node 的 fs.WriteStream，
   * 它会正常发 finish，因此这里的完成判据成立。上传方向见 pipeUpload。
   */
  private pipeTransfer(
    transferId: string,
    direction: "upload" | "download",
    name: string,
    options: {
      total?: number;
      timeoutMs?: number;
      createLocalRead?: () => NodeJS.ReadableStream;
      createRemoteRead?: () => NodeJS.ReadableStream;
      createLocalWrite?: () => NodeJS.WritableStream;
      createRemoteWrite?: () => NodeJS.WritableStream;
      onCleanup(): void;
    }
  ): Promise<number> {
    return new Promise<number>((resolveDone, rejectDone) => {
      const total = options.total ?? 0;
      const idleMs = resolveIdleTimeout(options.timeoutMs);
      const totalMs = resolveTotalTimeout(total, idleMs);

      let read: NodeJS.ReadableStream;
      let write: NodeJS.WritableStream;
      let transferred = 0;
      let settled = false;
      let cancelled = false;
      let lastPublishedAt = 0;

      const teardown = (): void => {
        timers.stop();
        read?.unpipe?.(write);
        // NodeJS 的流类型声明未暴露 destroy（它在实现上存在：fs 流与 ssh2 流都有）。
        const destroy = (stream: unknown): void => {
          const candidate = stream as { destroy?: () => void };
          try { candidate.destroy?.(); } catch { /* 已销毁属幂等路径 */ }
        };
        destroy(read);
        destroy(write);
      };

      const fail = (error: Error, state: "error" | "cancelled"): void => {
        if (settled) return;
        settled = true;
        teardown();
        options.onCleanup();
        this.publishState(transferId, direction, name, transferred, total, state, { error: error.message });
        rejectDone(error);
      };

      // 不在这里 publish done：终态由调用方在**半成品改名成功后**发布
      //（下载要带 relativePath，且改名失败时不能误报 done）。
      const succeed = (): void => {
        if (settled) return;
        settled = true;
        timers.stop();
        resolveDone(transferred);
      };

      const timers = createProgressTimers({
        idleMs,
        totalMs,
        onIdle: () => fail(new Error(`传输超时（${Math.round(idleMs / 1000)} 秒内没有任何数据到达），已中止并清理未完成的文件`), "error"),
        onTotal: () => fail(new Error(`传输超过总时长上限（${Math.round(totalMs / 1000)} 秒），已中止并清理未完成的文件`), "error")
      });

      try {
        read = (options.createLocalRead ?? options.createRemoteRead)!();
        write = (options.createLocalWrite ?? options.createRemoteWrite)!();
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)), "error");
        return;
      }

      // 注册真实中断器，供 cancel() 调用；并兑现注册之前收到的取消请求。
      if (this.active && this.active.transferId === transferId) {
        this.active.cancel = () => {
          if (settled) return;
          cancelled = true;
          fail(new Error("传输已取消"), "cancelled");
        };
        if (this.pendingCancelId === transferId) this.active.cancel();
      }

      read.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        timers.touch(); // 有数据到达＝有进展
        transferred += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(String(chunk));
        const now = Date.now();
        if (now - lastPublishedAt >= PROGRESS_INTERVAL_MS) {
          lastPublishedAt = now;
          this.publishState(transferId, direction, name, transferred, total, "running");
        }
      });
      read.on("error", (error: Error) => fail(error, cancelled ? "cancelled" : "error"));
      write.on("error", (error: Error) => fail(error, cancelled ? "cancelled" : "error"));

      // 完成信号：**下载方向**看本地 fs 写流的 finish（标准 WritableStream 语义，可靠）。
      // 上传不走这里（见 pipeUpload）：ssh2 的远端 WriteStream 永不发 finish，且它的
      // close 也不发（`emitClose = false`，lib/protocol/SFTP.js:3846）。这里的超时是
      // 空闲口径（无数据到达才计时），不再用总时长卡正常但慢的下载。
      write.on("finish", () => succeed());

      read.pipe(write);
    });
  }
}

/**
 * 在本地目录里为 `<name>` 争取一个不冲突的 `.part` 占位名。
 * 用 `wx` 独占创建，冲突（或并发竞态）则递增序号重试。
 */
async function reserveLocalPart(dir: string, name: string): Promise<{ finalName: string; partPath: string }> {
  const taken = new Set<string>();
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const candidate = nextAvailableName(name, taken);
    // 最终名已被占用 ⇒ 换下一个序号（否则后面的 rename 会覆盖它）。
    if (await pathExists(join(dir, candidate))) {
      taken.add(candidate);
      continue;
    }
    const partPath = join(dir, `.${candidate}.part`);
    try {
      const handle = await open(partPath, "wx");
      await handle.close();
      return { finalName: candidate, partPath };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      taken.add(candidate);
    }
  }
  throw new Error(`无法为 ${name} 找到可用的本地文件名（同名文件过多）`);
}

/** 存在性判据（fs.stat，出错一律当不存在）。 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** 把 ssh2 的 SFTP 错误转成可行动文案（原始 message 保留在末尾便于排查）。 */
export function describeSftpError(error: Error, prefix: string): string {
  // ssh2 把 SFTP 状态码作为 error.code 抛出（数字），Node 的 fs 错误则是字符串码
  //（ENOENT 等）——两者都要容纳，故按 unknown 取值后再收敛。
  const raw = (error as { code?: unknown }).code;
  const hint =
    raw === 2 ? "（路径不存在）"
    : raw === 3 ? "（权限不足）"
    : raw === 4 ? "（服务器拒绝该操作）"
    : raw === 8 ? "（服务器不支持该操作——可能未启用 SFTP）"
    : "";
  return `${prefix}${hint}：${error.message}`;
}
