import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { access, open, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import type { SshEventData } from "../shared/protocol.js";
import {
  SFTP_EDIT_MAX_BYTES,
  SshSftpTransferService,
  applyTextEol,
  detectBinaryBuffer,
  detectTextEol,
  formatRemoteMode,
  formatRemoteSize,
  formatRemoteTime,
  nextAvailableName,
  normalizeRemotePath,
  remoteEntryKind,
  remoteJoin,
  remoteParent,
  safeRemoteName,
  sortRemoteEntries,
  toRemoteEntries,
  type SshRemoteStats,
  type SshRemoteStatsEntry,
  type SshSftpLike
} from "./ssh-sftp.js";

// —— 纯函数 ——

function fakeStats(overrides: Partial<SshRemoteStats> = {}): SshRemoteStats {
  return {
    size: 0,
    mtime: 0,
    mode: 0o644,
    isDirectory: () => false,
    isFile: () => true,
    isSymbolicLink: () => false,
    ...overrides
  };
}

describe("ssh-sftp pure helpers", () => {
  it("joins remote paths with POSIX separators regardless of host OS", () => {
    expect(remoteJoin("/root", "a.txt")).toBe("/root/a.txt");
    expect(remoteJoin("/root/", "a.txt")).toBe("/root/a.txt");
    expect(remoteJoin("/", "a.txt")).toBe("/a.txt");
    expect(remoteJoin("", "a.txt")).toBe("/a.txt");
  });

  it("walks up one level but stays at the root", () => {
    expect(remoteParent("/root/dir")).toBe("/root");
    expect(remoteParent("/root")).toBe("/");
    expect(remoteParent("/root/")).toBe("/");
    expect(remoteParent("/")).toBe("/");
  });

  it("classifies entries with directories taking precedence for links", () => {
    expect(remoteEntryKind(fakeStats({ isDirectory: () => true, isFile: () => false }))).toBe("directory");
    expect(remoteEntryKind(fakeStats())).toBe("file");
    expect(remoteEntryKind(fakeStats({ isFile: () => false, isSymbolicLink: () => true }))).toBe("link");
    expect(remoteEntryKind(fakeStats({ isFile: () => false }))).toBe("other");
  });

  it("sorts directories first then by name", () => {
    const entries = [
      { name: "b.txt", kind: "file" as const, size: 1, sizeText: "1 B", mtimeText: "", mtimeMs: 0 },
      { name: "zdir", kind: "directory" as const, size: 0, sizeText: "-", mtimeText: "", mtimeMs: 0 },
      { name: "adir", kind: "directory" as const, size: 0, sizeText: "-", mtimeText: "", mtimeMs: 0 },
      { name: "a.txt", kind: "file" as const, size: 1, sizeText: "1 B", mtimeText: "", mtimeMs: 0 }
    ];
    expect(sortRemoteEntries(entries).map((entry) => entry.name)).toEqual(["adir", "zdir", "a.txt", "b.txt"]);
  });

  it("formats sizes readably and hides directory sizes", () => {
    expect(formatRemoteSize(0, "file")).toBe("0 B");
    expect(formatRemoteSize(512, "file")).toBe("512 B");
    expect(formatRemoteSize(2048, "file")).toBe("2.0 KB");
    expect(formatRemoteSize(5 * 1024 * 1024, "file")).toBe("5.0 MB");
    expect(formatRemoteSize(12 * 1024 * 1024 * 1024, "file")).toBe("12 GB");
    expect(formatRemoteSize(4096, "directory")).toBe("-");
  });

  it("treats SFTP mtime as Unix seconds and blanks unknown values", () => {
    // 关键口径：SFTP 的 mtime 是**秒**（ssh2 的 readUInt32BE），不是毫秒——
    // 当成毫秒会得到 1970 年的时间，是这类实现最常见的错。
    expect(formatRemoteTime(0)).toBe("");
    expect(formatRemoteTime(Number.NaN)).toBe("");
    const text = formatRemoteTime(1_700_000_000);
    expect(text).toMatch(/^2023-1[01]-\d{2} \d{2}:\d{2}$/u);
  });

  it("increments colliding names without touching the extension", () => {
    expect(nextAvailableName("a.txt", new Set())).toBe("a.txt");
    expect(nextAvailableName("a.txt", new Set(["a.txt"]))).toBe("a-1.txt");
    expect(nextAvailableName("a.txt", new Set(["a.txt", "a-1.txt"]))).toBe("a-2.txt");
    expect(nextAvailableName("noext", new Set(["noext"]))).toBe("noext-1");
  });

  it("strips directory components from remote-supplied names", () => {
    expect(safeRemoteName("passwd")).toBe("passwd");
    expect(safeRemoteName("../../etc/passwd")).toBe("passwd");
    expect(safeRemoteName("a\\b\\c.txt")).toBe("c.txt");
    // Windows 保留名被转义，不会写成设备
    expect(safeRemoteName("CON")).not.toBe("CON");
  });

  it("maps readdir results into sorted, formatted entries", () => {
    const list: SshRemoteStatsEntry[] = [
      { filename: "b.txt", attrs: fakeStats({ size: 2048, mtime: 1_700_000_000 }) },
      { filename: "dir", attrs: fakeStats({ size: 0, mode: 0o755, isDirectory: () => true, isFile: () => false }) }
    ];
    const entries = toRemoteEntries(list);
    expect(entries.map((entry) => entry.name)).toEqual(["dir", "b.txt"]);
    expect(entries[0]!.permissions).toBe("drwxr-xr-x");
    expect(entries[1]!.permissions).toBe("-rw-r--r--");
    expect(entries[1]!.sizeText).toBe("2.0 KB");
    expect(entries[1]!.mtimeMs).toBe(1_700_000_000_000);
  });

  it("normalizes remote POSIX paths with tilde, dots, and duplicate slashes", () => {
    expect(normalizeRemotePath("~", "/home/pi")).toBe("/home/pi");
    expect(normalizeRemotePath("~/app/../logs/", "/home/pi")).toBe("/home/pi/logs");
    expect(normalizeRemotePath("///var//log/.", "/home/pi")).toBe("/var/log");
    expect(normalizeRemotePath("sub/dir", "/home/pi", "/opt/work")).toBe("/opt/work/sub/dir");
    expect(normalizeRemotePath("/", "/home/pi")).toBe("/");
  });

  it("formats POSIX mode bits cleanly", () => {
    expect(formatRemoteMode(0o755, "directory")).toBe("drwxr-xr-x");
    expect(formatRemoteMode(0o644, "file")).toBe("-rw-r--r--");
    expect(formatRemoteMode(0o777, "link")).toBe("lrwxrwxrwx");
    expect(formatRemoteMode(0, "file")).toBeUndefined();
  });

  it("detects binary buffers and text EOL conventions accurately", () => {
    expect(detectBinaryBuffer(Buffer.from("hello\nworld\t123\r\n", "utf8"))).toBe(false);
    expect(detectBinaryBuffer(Buffer.from("中文配置=true\n", "utf8"))).toBe(false);
    expect(detectBinaryBuffer(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x02]))).toBe(true);
    expect(detectTextEol("a\nb\nc\n")).toBe("lf");
    expect(detectTextEol("a\r\nb\r\nc\r\n")).toBe("crlf");
    expect(detectTextEol("")).toBe("lf");
    expect(applyTextEol("a\r\nb\nc", "lf")).toBe("a\nb\nc");
    expect(applyTextEol("a\nb\nc", "crlf")).toBe("a\r\nb\r\nc");
  });
});

// —— 传输服务（真实 fs 流 + fake SFTP 通道）——

type Listener = (...args: never[]) => void;

class FakeSftp implements SshSftpLike {
  read?: SshSftpLike["read"];
  files = new Map<string, Buffer>();
  dirs = new Set<string>(["/"]);
  /** 模拟符号链接（路径 → 目标），lstat 时报 isSymbolicLink()=true 且 isDirectory()=false。 */
  links = new Map<string, string>();
  home = "/root";
  readdirCalls: string[] = [];
  unlinked: string[] = [];
  rmdirs: string[] = [];
  mkdirs: string[] = [];
  renames: Array<{ from: string; to: string }> = [];
  readStreamFactory: ((path: string) => NodeJS.ReadableStream) | undefined;
  ended = 0;
  sftpError: Error | undefined;

  // ——— 上传流水线的观测点 ———
  /** 每次 write 的 (position, length)：用来断言「不重叠、偏移正确、字节数对得上」。 */
  writes: Array<{ position: number; length: number }> = [];
  /** 观测到的最大并发在途数（>1 才说明流水线真的生效）。 */
  maxInflight = 0;
  openCalls: string[] = [];
  closeCalls = 0;
  /** Test seam：单次 write 的“网络往返”延迟，用来观察并发度。 */
  writeDelayMs = 0;
  /** Test seam：注入 write 错误。 */
  writeError: Error | undefined;
  /** Test seam：close 时报错（验证「close 失败不能报 done」）。 */
  closeError: Error | undefined;
  /** Test seam：open 时报错。 */
  openError: Error | undefined;
  /** Test seam：OPEN 的确认延迟（模拟真实链路的 RTT，暴露「句柄就绪前读流」的丢块）。 */
  openDelayMs = 0;
  /** Test seam：WRITE 永不回调（模拟「确认丢失」，真机就是靠它卡到超时）。 */
  writeNoResponse = false;
  /** Test seam：服务端做完了 CLOSE（数据落盘）但 STATUS 没回客户端。 */
  closeNoResponse = false;

  readdir(path: string, callback: (error: Error | undefined, list: SshRemoteStatsEntry[] | undefined) => void): void {
    this.readdirCalls.push(path);
    const entries: SshRemoteStatsEntry[] = [];
    for (const [filePath, bytes] of this.files) {
      if (remoteParent(filePath) === path) entries.push({ filename: filePath.split("/").pop()!, attrs: fakeStats({ size: bytes.length }) });
    }
    for (const dir of this.dirs) {
      if (dir !== path && remoteParent(dir) === path) entries.push({ filename: dir.split("/").pop()!, attrs: fakeStats({ isDirectory: () => true, isFile: () => false }) });
    }
    for (const linkPath of this.links.keys()) {
      if (remoteParent(linkPath) === path) entries.push({ filename: linkPath.split("/").pop()!, attrs: fakeStats({ isFile: () => false, isSymbolicLink: () => true }) });
    }
    callback(undefined, entries);
  }

  stat(path: string, callback: (error: Error | undefined, stats: SshRemoteStats | undefined) => void): void {
    const bytes = this.files.get(path);
    if (bytes) {
      callback(undefined, fakeStats({ size: bytes.length }));
      return;
    }
    if (this.dirs.has(path)) {
      callback(undefined, fakeStats({ isDirectory: () => true, isFile: () => false }));
      return;
    }
    const target = this.links.get(path);
    if (target) {
      this.stat(target, callback);
      return;
    }
    callback(Object.assign(new Error("No such file"), { code: 2 }), undefined);
  }

  lstat(path: string, callback: (error: Error | undefined, stats: SshRemoteStats | undefined) => void): void {
    if (this.links.has(path)) {
      callback(undefined, fakeStats({ isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true }));
      return;
    }
    this.stat(path, callback);
  }

  realpath(_path: string, callback: (error: Error | undefined, resolved: string | undefined) => void): void {
    callback(this.sftpError, this.sftpError ? undefined : this.home);
  }

  unlink(path: string, callback: (error: Error | undefined) => void): void {
    this.unlinked.push(path);
    this.files.delete(path);
    this.links.delete(path);
    callback(undefined);
  }

  mkdir(path: string, callback: (error: Error | undefined) => void): void {
    if (this.dirs.has(path) || this.files.has(path)) {
      callback(Object.assign(new Error("File exists"), { code: 4 }));
      return;
    }
    this.mkdirs.push(path);
    this.dirs.add(path);
    callback(undefined);
  }

  rmdir(path: string, callback: (error: Error | undefined) => void): void {
    if (!this.dirs.has(path)) {
      callback(Object.assign(new Error("No such file"), { code: 2 }));
      return;
    }
    this.rmdirs.push(path);
    this.dirs.delete(path);
    callback(undefined);
  }

  rename(srcPath: string, destPath: string, callback: (error: Error | undefined) => void): void {
    this.renames.push({ from: srcPath, to: destPath });
    if (this.files.has(srcPath)) {
      this.files.set(destPath, this.files.get(srcPath)!);
      this.files.delete(srcPath);
      callback(undefined);
      return;
    }
    if (this.dirs.has(srcPath)) {
      this.dirs.add(destPath);
      this.dirs.delete(srcPath);
      callback(undefined);
      return;
    }
    callback(Object.assign(new Error("No such file"), { code: 2 }));
  }

  createReadStream(path: string): NodeJS.ReadableStream {
    if (this.readStreamFactory) return this.readStreamFactory(path);
    const bytes = this.files.get(path);
    if (!bytes) throw Object.assign(new Error("No such file"), { code: 2 });
    return Readable.from([bytes]);
  }

  // ——— 上传流水线三原语 ———
  // 契约与真实 SFTP 一致：数据在 close 回调之后才算落盘（这样「提前报 done」会被测出来）。

  private readonly openHandles = new Set<number>();
  private readonly closedHandles = new Set<number>();
  private readonly pending = new Map<number, Buffer[]>();
  private readonly handlePaths = new Map<number, string>();
  private nextHandle = 1;
  private inflight = 0;

  open(path: string, _flags: string, callback: (error: Error | undefined, handle: Buffer | undefined) => void): void {
    this.openCalls.push(path);
    if (this.openError) {
      callback(this.openError, undefined);
      return;
    }
    const id = this.nextHandle++;
    this.openHandles.add(id);
    this.handlePaths.set(id, path);
    this.pending.set(id, []);
    const handle = Buffer.allocUnsafe(4);
    handle.writeUInt32BE(id, 0);
    if (this.openDelayMs > 0) setTimeout(() => callback(undefined, handle), this.openDelayMs);
    else callback(undefined, handle);
  }

  write(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, callback: (error: Error | undefined) => void): void {
    const id = handle.readUInt32BE(0);
    if (!this.openHandles.has(id) || this.closedHandles.has(id)) {
      callback(new Error(`句柄已关闭（id=${id}）`));
      return;
    }
    this.inflight += 1;
    this.maxInflight = Math.max(this.maxInflight, this.inflight);
    this.writes.push({ position, length });
    const slice = Buffer.from(buffer.subarray(offset, offset + length));
    const done = (): void => {
      this.inflight -= 1;
      if (this.writeError) {
        callback(this.writeError);
        return;
      }
      this.pending.get(id)?.push(slice);
      callback(undefined);
    };
    if (this.writeNoResponse) return; // 字节已发出，服务端的确认永远不回来
    if (this.writeDelayMs > 0) setTimeout(done, this.writeDelayMs);
    else done();
  }

  close(handle: Buffer, callback: (error: Error | undefined) => void): void {
    const id = handle.readUInt32BE(0);
    if (!this.openHandles.has(id)) {
      callback(new Error(`未知句柄（id=${id}）`));
      return;
    }
    this.closeCalls += 1;
    if (this.closeError) {
      callback(this.closeError);
      return;
    }
    this.closedHandles.add(id);
    this.openHandles.delete(id);
    this.files.set(this.handlePaths.get(id)!, Buffer.concat(this.pending.get(id) ?? []));
    // 服务端侧真的关完了句柄（数据落盘），只是 STATUS 没回到客户端。
    if (this.closeNoResponse) return;
    callback(undefined);
  }

  end(): void {
    this.ended += 1;
  }
}

interface Harness {
  service: SshSftpTransferService;
  sftp: FakeSftp;
  published: SshEventData[];
  dir: string;
}

const testDirs: string[] = [];
afterEach(() => {
  for (const dir of testDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createHarness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-sftp-"));
  testDirs.push(dir);
  const sftp = new FakeSftp();
  const published: SshEventData[] = [];
  const service = new SshSftpTransferService({
    sftp,
    terminalId: "ssh-test",
    publish: (event) => published.push(event)
  });
  return { service, sftp, published, dir };
}

function transferStates(published: SshEventData[]): string[] {
  return published.filter((event): event is Extract<SshEventData, { type: "transfer" }> => event.type === "transfer").map((event) => event.state);
}

describe("SshSftpTransferService", () => {
  it("lists a directory with home resolution", async () => {
    const { service, sftp } = createHarness();
    sftp.files.set("/root/a.txt", Buffer.from("hello"));
    const listing = await service.list();
    expect(listing.path).toBe("/root");
    expect(listing.home).toBe("/root");
    expect(listing.entries.map((entry) => entry.name)).toEqual(["a.txt"]);
  });

  it("uploads a local file and reports progress then done", async () => {
    const { service, sftp, published, dir } = createHarness();
    const localPath = join(dir, "payload.txt");
    writeFileSync(localPath, "upload-me");
    sftp.dirs.add("/root");

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root" });
    expect(outcome.name).toBe("payload.txt");
    expect(outcome.path).toBe("/root/payload.txt");
    expect(outcome.bytes).toBe(9);
    expect(sftp.files.get("/root/payload.txt")!.toString()).toBe("upload-me");
    expect(transferStates(published).at(-1)).toBe("done");
    expect(published.at(-1)).toMatchObject({ direction: "upload", state: "done", transferred: 9 } as never);
  });

  it("overwrites an existing remote file by default", async () => {
    const { service, sftp, dir } = createHarness();
    const localPath = join(dir, "a.txt");
    writeFileSync(localPath, "new");
    sftp.dirs.add("/root");
    sftp.files.set("/root/a.txt", Buffer.from("original"));

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root" });
    expect(outcome.name).toBe("a.txt");
    expect(outcome.path).toBe("/root/a.txt");
    expect(sftp.files.get("/root/a.txt")!.toString()).toBe("new");
    expect(sftp.files.has("/root/a-1.txt")).toBe(false);
  });

  it("increments the remote name when overwrite is explicitly disabled", async () => {
    const { service, sftp, dir } = createHarness();
    const localPath = join(dir, "a.txt");
    writeFileSync(localPath, "new");
    sftp.dirs.add("/root");
    sftp.files.set("/root/a.txt", Buffer.from("original"));

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root", overwrite: false });
    expect(outcome.name).toBe("a-1.txt");
    expect(sftp.files.get("/root/a.txt")!.toString()).toBe("original");
    expect(sftp.files.get("/root/a-1.txt")!.toString()).toBe("new");
  });

  it("refuses to overwrite an existing remote directory with the same name", async () => {
    const { service, sftp, dir } = createHarness();
    const localPath = join(dir, "app");
    writeFileSync(localPath, "payload");
    sftp.dirs.add("/root");
    sftp.dirs.add("/root/app");

    await expect(service.upload("t1", { localPath, remoteDir: "/root" })).rejects.toThrow("远端已存在同名文件夹");
    expect(sftp.openCalls).toEqual([]);
  });

  it("does not unlink an existing remote file if overwrite open fails", async () => {
    const { service, sftp, dir } = createHarness();
    const localPath = join(dir, "readonly.conf");
    writeFileSync(localPath, "updated");
    sftp.dirs.add("/root");
    sftp.files.set("/root/readonly.conf", Buffer.from("keep-me"));
    sftp.openError = new Error("Permission denied");

    await expect(service.upload("t1", { localPath, remoteDir: "/root" })).rejects.toThrow("Permission denied");
    expect(sftp.unlinked).toEqual([]);
    expect(sftp.files.get("/root/readonly.conf")!.toString()).toBe("keep-me");
  });

  it("reads and writes remote text files with EOL preservation, binary/size guard, and conflict detection", async () => {
    const { service, sftp } = createHarness();
    sftp.dirs.add("/root");
    sftp.dirs.add("/root/sub");
    sftp.files.set("/root/app.env", Buffer.from("PORT=8080\r\nDEBUG=true\r\n", "utf8"));
    sftp.files.set("/root/bin.dat", Buffer.from([0x00, 0x01, 0x02, 0x03]));

    // 读取 CRLF 文件并归一化编辑内容，同时记录原始 eol=crlf
    const loaded = await service.readTextFile("~/app.env");
    expect(loaded.path).toBe("/root/app.env");
    expect(loaded.eol).toBe("crlf");
    expect(loaded.content).toBe("PORT=8080\nDEBUG=true\n");
    expect(loaded.permissions).toBe("-rw-r--r--");

    // 拦截二进制文件与目录
    await expect(service.readTextFile("/root/bin.dat")).rejects.toThrow("二进制文件");
    await expect(service.readTextFile("/root/sub")).rejects.toThrow("不能编辑文件夹");

    // 拦截超过 2 MB 的大文件
    sftp.files.set("/root/huge.log", Buffer.alloc(SFTP_EDIT_MAX_BYTES + 1, 65));
    await expect(service.readTextFile("/root/huge.log")).rejects.toThrow("超过在线编辑上限");

    // 正常保存并按指定 eol 写回
    const saved = await service.writeTextFile("/root/app.env", "PORT=9090\nDEBUG=false\n", {
      eol: "lf",
      expectedMtimeMs: loaded.mtimeMs,
      expectedSize: loaded.size
    });
    expect(saved.status).toBe("saved");
    expect(sftp.files.get("/root/app.env")!.toString("utf8")).toBe("PORT=9090\nDEBUG=false\n");

    // 远端被外部改写后，未 force 保存应返回 conflict；传 force: true 才覆盖
    sftp.files.set("/root/app.env", Buffer.from("PORT=9999\nEXTERNAL=1\n", "utf8"));
    const conflict = await service.writeTextFile("/root/app.env", "PORT=7070\n", {
      eol: "lf",
      expectedMtimeMs: saved.status === "saved" ? saved.mtimeMs : 0,
      expectedSize: saved.status === "saved" ? saved.size : 0
    });
    expect(conflict.status).toBe("conflict");
    expect(sftp.files.get("/root/app.env")!.toString("utf8")).toBe("PORT=9999\nEXTERNAL=1\n");

    const forced = await service.writeTextFile("/root/app.env", "PORT=7070\n", {
      eol: "lf",
      expectedSize: 1,
      force: true
    });
    expect(forced.status).toBe("saved");
    expect(sftp.files.get("/root/app.env")!.toString("utf8")).toBe("PORT=7070\n");

    // 权限不足时给出 sudo 提示
    sftp.openError = Object.assign(new Error("Permission denied"), { code: 3 });
    await expect(service.writeTextFile("/root/app.env", "x")).rejects.toThrow("sudo");
  });

  // ——— 上传流水线（2026-09-21 修复「上传每次都超时」后补的契约）———

  it("completes an upload by CLOSE, never waiting for a write-stream finish", async () => {
    // 回归根因：旧实现把完成判据压在 ssh2 远端 WriteStream 的 finish 上，而它永不发
    // finish（_final 先 destroy 再回调）——于是每次都只能等超时、并把已传完的远端文件
    // unlink 掉。现在完成判据是 CLOSE 的回调，且**不碰 createWriteStream**。
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "payload.bin");
    writeFileSync(localPath, "upload-me");
    sftp.dirs.add("/root");

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root" });

    expect(outcome.bytes).toBe(9);
    expect(sftp.openCalls).toEqual(["/root/payload.bin"]);
    expect(sftp.closeCalls).toBe(1);
    expect(sftp.unlinked).toEqual([]);
    expect(transferStates(published).at(-1)).toBe("done");
  });

  it("keeps several WRITEs in flight instead of one round trip per chunk", async () => {
    // 旧实现是「一包一等」，吞吐 ≈ 64KB / RTT（实测海外 127ms → 约 200KB/s）。
    // 这里给每次 write 加 20ms 延迟，断言确实同时有多个在途。
    const { service, sftp, dir } = createHarness();
    const localPath = join(dir, "big.bin");
    writeFileSync(localPath, Buffer.alloc(32 * 64 * 1024, 7)); // 32 块
    sftp.dirs.add("/root");
    sftp.writeDelayMs = 20;

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root" });

    expect(outcome.bytes).toBe(32 * 64 * 1024);
    expect(sftp.maxInflight).toBeGreaterThan(1);
    expect(sftp.files.get("/root/big.bin")!.length).toBe(32 * 64 * 1024);
  });

  it("writes each chunk once, at the right offset, without overlap", async () => {
    const { service, sftp, dir } = createHarness();
    const total = 5 * 64 * 1024;
    const localPath = join(dir, "seq.bin");
    writeFileSync(localPath, Buffer.alloc(total, 3));
    sftp.dirs.add("/root");
    sftp.writeDelayMs = 1; // 打乱完成顺序，暴露偏移错位

    await service.upload("t1", { localPath, remoteDir: "/root" });

    const writes = [...sftp.writes].sort((a, b) => a.position - b.position);
    let cursor = 0;
    for (const w of writes) {
      // 每块必须紧接上一块，既不留空洞也不重叠
      expect(w.position).toBe(cursor);
      cursor += w.length;
    }
    expect(cursor).toBe(total);
  });

  it("uploads an empty file (no WRITE, still completes)", async () => {
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "empty.bin");
    writeFileSync(localPath, "");
    sftp.dirs.add("/root");

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root" });

    expect(outcome.bytes).toBe(0);
    expect(sftp.writes).toEqual([]);
    expect(sftp.closeCalls).toBe(1);
    expect(transferStates(published).at(-1)).toBe("done");
  });

  it("uploads a file that is exactly one chunk", async () => {
    const { service, sftp, dir } = createHarness();
    const localPath = join(dir, "one.bin");
    writeFileSync(localPath, Buffer.alloc(64 * 1024, 9));
    sftp.dirs.add("/root");

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root" });

    expect(outcome.bytes).toBe(64 * 1024);
    expect(sftp.writes).toHaveLength(1);
    expect(sftp.files.get("/root/one.bin")!.length).toBe(64 * 1024);
  });

  it("does not report done when CLOSE itself fails", async () => {
    // 数据落盘以 close 回调为准：close 报错时必须走 error + 清理，不能算成功。
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "x.bin");
    writeFileSync(localPath, "data");
    sftp.dirs.add("/root");
    sftp.closeError = new Error("关闭句柄失败");

    await expect(service.upload("t1", { localPath, remoteDir: "/root" })).rejects.toThrow("关闭句柄失败");
    expect(transferStates(published).at(-1)).toBe("error");
    expect(sftp.unlinked).toContain("/root/x.bin");
  });

  it("surfaces an open failure and cleans up", async () => {
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "x.bin");
    writeFileSync(localPath, "data");
    sftp.dirs.add("/root");
    sftp.openError = new Error("远端目录不存在");

    await expect(service.upload("t1", { localPath, remoteDir: "/root" })).rejects.toThrow("远端目录不存在");
    expect(transferStates(published).at(-1)).toBe("error");
    expect(sftp.writes).toEqual([]);
  });

  it("cancels an in-flight upload and cleans both sides", async () => {
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "big.bin");
    writeFileSync(localPath, Buffer.alloc(64 * 64 * 1024, 5));
    sftp.dirs.add("/root");
    sftp.writeDelayMs = 30; // 让传输停在半路，留出 cancel 窗口

    const pending = service.upload("t1", { localPath, remoteDir: "/root" });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(service.cancel("t1")).toBe(true);
    await expect(pending).rejects.toThrow("已取消");

    expect(transferStates(published).at(-1)).toBe("cancelled");
    expect(sftp.unlinked).toContain("/root/big.bin");
  });

  it("cleans the remote half-file when no byte is ever confirmed", async () => {
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "slow.bin");
    writeFileSync(localPath, Buffer.alloc(4 * 64 * 1024, 2));
    sftp.dirs.add("/root");
    sftp.writeNoResponse = true; // 服务端从不确认：字节在途但一动不动

    await expect(service.upload("t1", { localPath, remoteDir: "/root", timeoutMs: 1_000 })).rejects.toThrow("传输超时");
    expect(transferStates(published).at(-1)).toBe("error");
    expect(sftp.unlinked).toContain("/root/slow.bin");
  });

  it("passes a slow-but-progressing upload no matter how long it takes", async () => {
    // 旧口径是「总时长预算」：每包 90ms 的链路上 8MB 文件会跑到 1.4s 而被 1 秒预算判死。
    // 新口径是空闲超时——每 11ms 左右就有一个确认，只要还在动就不该被叫停。
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "slow-but-alive.bin");
    writeFileSync(localPath, Buffer.alloc(128 * 64 * 1024, 2));
    sftp.dirs.add("/root");
    sftp.writeDelayMs = 90;

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root", timeoutMs: 1_000 });

    expect(outcome.bytes).toBe(128 * 64 * 1024);
    expect(sftp.files.get("/root/slow-but-alive.bin")!.length).toBe(128 * 64 * 1024);
    expect(transferStates(published).at(-1)).toBe("done");
  }, 20_000);

  it("keeps a complete remote file when the final CLOSE confirmation never arrives", async () => {
    // 用户 2026-10-09 报的现象：小文件、进度走完、远端文件其实完整，但「就是不结束，
    // 像没有结束标识」——最后一个确认没回来；旧实现等满超时后把这份好文件 unlink 掉。
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "done.bin");
    writeFileSync(localPath, "complete-payload");
    sftp.dirs.add("/root");
    sftp.closeNoResponse = true;

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root", timeoutMs: 1_000 });

    expect(outcome.bytes).toBe(16);
    expect(outcome.note).toContain("已核对一致");
    expect(sftp.files.get("/root/done.bin")!.toString()).toBe("complete-payload");
    expect(sftp.unlinked).toEqual([]);
    expect(transferStates(published).at(-1)).toBe("done");
  }, 20_000);

  it("still fails and cleans up when the stall left a genuinely incomplete file", async () => {
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "partial.bin");
    writeFileSync(localPath, Buffer.alloc(4 * 64 * 1024, 6));
    sftp.dirs.add("/root");
    sftp.writeNoResponse = true;

    await expect(service.upload("t1", { localPath, remoteDir: "/root", timeoutMs: 1_000 })).rejects.toThrow("没有任何字节被确认");
    expect(transferStates(published).at(-1)).toBe("error");
    expect(sftp.unlinked).toContain("/root/partial.bin");
  }, 20_000);

  it("does not drop local bytes while the remote handle is still opening", async () => {
    // 回归根因（2026-10-09）：OPEN 要等一个 RTT，本地读流几乎立刻就有数据；旧实现
    // 在这段窗口里照读，读到的块因句柄未就绪被丢掉，远端文件静默变短却报成功。
    const { service, sftp, dir } = createHarness();
    const payload = Buffer.alloc(3 * 64 * 1024 + 1234, 5);
    const localPath = join(dir, "rr.bin");
    writeFileSync(localPath, payload);
    sftp.dirs.add("/root");
    sftp.openDelayMs = 40; // 句柄确认远晚于本地第一块数据

    const outcome = await service.upload("t1", { localPath, remoteDir: "/root" });

    expect(outcome.bytes).toBe(payload.length);
    expect(sftp.files.get("/root/rr.bin")!.length).toBe(payload.length);
    expect(sftp.files.get("/root/rr.bin")!.equals(payload)).toBe(true);
  }, 20_000);

  it("downloads into a .part then renames, leaving no partial file", async () => {
    const { service, sftp, dir } = createHarness();
    sftp.files.set("/root/data.bin", Buffer.from("remote-bytes"));

    const outcome = await service.download("t1", { remotePath: "/root/data.bin", localDir: dir });
    expect(outcome.name).toBe("data.bin");
    expect(readFileSync(outcome.path, "utf8")).toBe("remote-bytes");
    // 半成品必须已被改名，目录里只剩最终文件
    const names = await readdir(dir);
    expect(names).toEqual(["data.bin"]);
  });

  it("never overwrites an existing local file when downloading", async () => {
    const { service, sftp, dir } = createHarness();
    sftp.files.set("/root/data.bin", Buffer.from("fresh"));
    writeFileSync(join(dir, "data.bin"), "existing");

    const outcome = await service.download("t1", { remotePath: "/root/data.bin", localDir: dir });
    expect(outcome.name).toBe("data-1.bin");
    expect(readFileSync(join(dir, "data.bin"), "utf8")).toBe("existing");
    expect(readFileSync(outcome.path, "utf8")).toBe("fresh");
  });

  it("allows uploading and downloading files larger than 500MB without a hard size cap", async () => {
    const { service, sftp, dir } = createHarness();
    const over500Mb = 500 * 1024 * 1024 + 1024;
    const localPath = join(dir, "huge.bin");
    // 稀疏文件：只改逻辑大小，不真的写入 500MB。
    const handle = await open(localPath, "w");
    await handle.truncate(over500Mb);
    await handle.close();
    expect((await stat(localPath)).size).toBeGreaterThan(500 * 1024 * 1024);

    // 拦截在 open 处：只要走到 SFTP open，就证明不再在 stat 阶段被 500MB 上限拒绝。
    sftp.openError = new Error("reached-sftp-open");
    await expect(service.upload("t-big-up", { localPath, remoteDir: "/root" })).rejects.toThrow("reached-sftp-open");
    expect(sftp.openCalls).toEqual(["/root/huge.bin"]);

    // 远端 2GB 文件下载同样不被 500MB 上限拒绝（能到达 open 阶段）。
    sftp.stat = (_path, cb) => cb(undefined, fakeStats({ size: 2 * 1024 * 1024 * 1024 }));
    sftp.read = () => {};
    await expect(service.download("t-big-down", { remotePath: "/root/iso.img", localDir: dir })).rejects.toThrow("reached-sftp-open");
  });

  it("supports mkdir, createFile (exclusive), rename, recursive remove, and protects root & symlink targets", async () => {
    const { service, sftp } = createHarness();
    sftp.dirs.add("/root");
    // ~ 展开列出目录
    sftp.dirs.add("/root/sub");
    const listed = await service.list("~/sub");
    expect(listed.path).toBe("/root/sub");

    // mkdir
    await service.mkdir("~/newdir");
    expect(sftp.dirs.has("/root/newdir")).toBe(true);

    // createFile（独占，已存在时拒绝覆盖）
    await service.createFile("/root/newdir/empty.txt");
    expect(sftp.files.has("/root/newdir/empty.txt")).toBe(true);
    await expect(service.createFile("/root/newdir/empty.txt")).rejects.toThrow("已存在");

    // rename（目标冲突时拒绝覆盖）
    await service.rename("/root/newdir/empty.txt", "/root/newdir/renamed.txt");
    expect(sftp.files.has("/root/newdir/renamed.txt")).toBe(true);
    expect(sftp.files.has("/root/newdir/empty.txt")).toBe(false);

    // 符号链接指向真实目录：删除链接时只 unlink 链接本身，绝不清空目标目录
    sftp.dirs.add("/root/keep");
    sftp.files.set("/root/keep/important.txt", Buffer.from("keep"));
    sftp.links.set("/root/newdir/link-to-keep", "/root/keep");

    // 递归删除目录（含子文件与符号链接）
    await service.remove(["/root/newdir"]);
    expect(sftp.dirs.has("/root/newdir")).toBe(false);
    expect(sftp.files.has("/root/newdir/renamed.txt")).toBe(false);
    expect(sftp.links.has("/root/newdir/link-to-keep")).toBe(false);
    expect(sftp.files.has("/root/keep/important.txt")).toBe(true);

    // 硬拒绝删除根目录
    await expect(service.remove(["/"])).rejects.toThrow("禁止删除根目录");
  });

  it("cleans up the remote half-file when an upload errors", async () => {
    const { service, sftp, dir, published } = createHarness();
    const localPath = join(dir, "x.txt");
    writeFileSync(localPath, "data");
    sftp.dirs.add("/root");
    sftp.writeError = new Error("远端写入失败");

    await expect(service.upload("t1", { localPath, remoteDir: "/root" })).rejects.toThrow("远端写入失败");
    expect(sftp.unlinked).toContain("/root/x.txt");
    expect(transferStates(published).at(-1)).toBe("error");
  });

  it("cleans up the local .part and reports cancelled on cancel", async () => {
    const { service, sftp, dir, published } = createHarness();
    sftp.files.set("/root/big.bin", Buffer.from("x".repeat(4096)));

    // 一个只抽不吐的远端读流：让传输停在半路以便取消
    let readStream: PassThrough | undefined;
    sftp.readStreamFactory = () => {
      readStream = new PassThrough();
      return readStream;
    };
    const pending = service.download("t1", { remotePath: "/root/big.bin", localDir: dir });
    await new Promise((resolve) => setTimeout(resolve, 10));
    readStream?.write(Buffer.from("partial"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(service.cancel("t1")).toBe(true);
    await expect(pending).rejects.toThrow("已取消");

    expect(transferStates(published).at(-1)).toBe("cancelled");
    // .part 与最终文件都不该存在
    const names = await readdir(dir);
    expect(names).toEqual([]);
  });

  it("cleans up the local .part on timeout", async () => {
    const { service, sftp, dir, published } = createHarness();
    sftp.files.set("/root/slow.bin", Buffer.from("x".repeat(4096)));
    sftp.readStreamFactory = () => new PassThrough();

    await expect(service.download("t1", { remotePath: "/root/slow.bin", localDir: dir, timeoutMs: 30 })).rejects.toThrow("传输超时");
    expect(transferStates(published).at(-1)).toBe("error");
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses a second concurrent transfer on the same connection", async () => {
    const { service, sftp, dir } = createHarness();
    sftp.files.set("/root/a.bin", Buffer.from("x"));
    sftp.readStreamFactory = () => new PassThrough();
    const first = service.download("t1", { remotePath: "/root/a.bin", localDir: dir });
    await new Promise((resolve) => setTimeout(resolve, 5));

    await expect(service.download("t2", { remotePath: "/root/a.bin", localDir: dir })).rejects.toThrow("已有文件传输在进行中");
    service.cancel("t1");
    await expect(first).rejects.toThrow("已取消");
  });

  it("honours a cancel that lands before the interruptor is registered", async () => {
    // 回归：取消若落在 download 初始化（remoteSize → mkdir → reserveLocalPart）走完之前，
    // 早先的占位 cancel 是个空函数，请求被静默丢弃 → promise 永久 pending（过去靠 5ms 睡眠赌过去）。
    const { service, sftp, dir } = createHarness();
    sftp.files.set("/root/a.bin", Buffer.from("x"));
    sftp.readStreamFactory = () => new PassThrough();
    const first = service.download("t1", { remotePath: "/root/a.bin", localDir: dir });

    expect(service.cancel("t1")).toBe(true);
    await expect(first).rejects.toThrow("已取消");
  });

  it("honours a cancel that lands before the upload interruptor is registered", async () => {
    const { service, sftp, dir } = createHarness();
    const local = join(dir, "src.bin");
    writeFileSync(local, "x");
    sftp.writeDelayMs = 0;
    const first = service.upload("t1", { localPath: local, remoteDir: "/root" });

    expect(service.cancel("t1")).toBe(true);
    await expect(first).rejects.toThrow("已取消");
  });

  it("splits multi-file transfers into per-file sub ids", async () => {
    const { service, sftp, dir, published } = createHarness();
    sftp.files.set("/root/one.txt", Buffer.from("1"));
    sftp.files.set("/root/two.txt", Buffer.from("2"));

    // 直接驱动服务层多文件语义：两次独立下载（渲染端/管理器负责编号）
    await service.download("base", { remotePath: "/root/one.txt", localDir: dir });
    await service.download("base", { remotePath: "/root/two.txt", localDir: dir });
    const names = (await readdir(dir)).sort();
    expect(names).toEqual(["one.txt", "two.txt"]);
    expect(transferStates(published).filter((state) => state === "done")).toHaveLength(2);
  });

  it("stops accepting transfers after dispose and closes the channel", async () => {
    const { service, sftp, dir } = createHarness();
    sftp.files.set("/root/a.txt", Buffer.from("x"));
    service.dispose();
    await expect(service.list()).rejects.toThrow("连接已关闭");
    await expect(service.download("t1", { remotePath: "/root/a.txt", localDir: dir })).rejects.toThrow("连接已关闭");
    expect(sftp.ended).toBe(1);
  });

  it("surfaces a clear error when the local source is missing", async () => {
    const { service, dir } = createHarness();
    await expect(service.upload("t1", { localPath: join(dir, "nope.txt"), remoteDir: "/root" })).rejects.toThrow("无法读取本地文件");
  });

  it("keeps the original error out of the cleanup path", async () => {
    const { service, sftp, dir } = createHarness();
    const localPath = join(dir, "x.txt");
    writeFileSync(localPath, "data");
    sftp.dirs.add("/root");
    sftp.writeError = new Error("原始错误");
    // 远端 unlink 也失败：不得让清理错误掩盖原始错误
    sftp.unlink = (_path: string, callback: (error: Error | undefined) => void) => callback(new Error("清理也失败了"));

    await expect(service.upload("t1", { localPath, remoteDir: "/root" })).rejects.toThrow("原始错误");
  });
});

describe("SshSftpTransferService file access sanity", () => {
  it("writes the downloaded file to a readable path", async () => {
    const { service, sftp, dir } = createHarness();
    sftp.files.set("/root/ok.txt", Buffer.from("fine"));
    const outcome = await service.download("t1", { remotePath: "/root/ok.txt", localDir: join(dir, "nested") });
    await expect(access(outcome.path)).resolves.toBeUndefined();
  });

  it("uses concurrent OPEN/READ/CLOSE pipeline with short reads and out-of-order replies", async () => {
    const { service, sftp, dir } = createHarness();
    const payload = Buffer.alloc(100_000, 0);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31) & 0xff;
    sftp.files.set("/root/multi.bin", payload);

    let peakInflight = 0;
    let currentInflight = 0;
    // 模拟支持并发 READ、每次最多吐 12KB 短读、且乱序延迟返回的远端 SFTP 服务。
    sftp.open = (path, _flags, callback) => {
      if (!sftp.files.has(path)) {
        callback(new Error("ENOENT"), undefined);
        return;
      }
      setTimeout(() => callback(undefined, Buffer.from(path)), 2);
    };
    sftp.read = (handle, buffer, offset, length, position, callback) => {
      const content = sftp.files.get(handle.toString("utf8"));
      if (!content) {
        callback(new Error("EBADF"), 0, buffer, position);
        return;
      }
      currentInflight += 1;
      peakInflight = Math.max(peakInflight, currentInflight);
      const delay = (position / 1024) % 2 === 0 ? 8 : 2;
      setTimeout(() => {
        currentInflight -= 1;
        if (position >= content.length) {
          callback(undefined, 0, buffer, position);
          return;
        }
        const chunkLen = Math.min(length, 12_000, content.length - position);
        content.copy(buffer, offset, position, position + chunkLen);
        callback(undefined, chunkLen, buffer, position);
      }, delay);
    };
    sftp.close = (_handle, callback) => setTimeout(() => callback(undefined), 1);

    const outcome = await service.download("t-conc", { remotePath: "/root/multi.bin", localDir: dir });
    expect(outcome.bytes).toBe(payload.length);
    expect(peakInflight).toBeGreaterThan(1);
    expect(readFileSync(outcome.path).equals(payload)).toBe(true);
  });

  it("times out a hung remote CLOSE on download, closes local handle, cleans .part, and releases active slot", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pidesktop-sftp-close-"));
    testDirs.push(dir);
    const sftp = new FakeSftp();
    const content = Buffer.from("hello-close-timeout");
    sftp.files.set("/root/hang.bin", content);
    sftp.open = (path, _flags, callback) => callback(undefined, Buffer.from(path));
    sftp.read = (_handle, buffer, offset, length, position, callback) => {
      if (position >= content.length) {
        callback(undefined, 0, buffer, position);
        return;
      }
      const len = Math.min(length, content.length - position);
      content.copy(buffer, offset, position, position + len);
      callback(undefined, len, buffer, position);
    };
    sftp.close = () => { /* 模拟远端永久不回 CLOSE */ };

    const service = new SshSftpTransferService({
      sftp,
      terminalId: "term-close",
      publish: () => undefined,
      metaTimeoutMs: 80,
      closeTimeoutMs: 80
    });
    await expect(service.download("t-close-hang", { remotePath: "/root/hang.bin", localDir: dir }))
      .rejects.toThrow(/关闭远端文件句柄超时/u);
    expect(service.activeTransferId()).toBeUndefined();
    expect(await readdir(dir)).toEqual([]);
  });

  it("times out a hung remote readdir during list()", async () => {
    const sftp = new FakeSftp();
    sftp.readdir = () => { /* 永不回调 */ };
    const service = new SshSftpTransferService({
      sftp,
      terminalId: "term-meta",
      publish: () => undefined,
      metaTimeoutMs: 60
    });
    await expect(service.list("/root")).rejects.toThrow(/读取目录超时/u);
  });
});
