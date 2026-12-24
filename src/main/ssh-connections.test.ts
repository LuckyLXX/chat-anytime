import { mkdtempSync, readdirSync, readFileSync as readFileSyncNode, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SshAutomationRequest, SshAutomationResult, SshCommandResult, SshEventData, SshRevealEvent } from "../shared/protocol.js";
import { createSshHostStore, type SshHostCrypto } from "./ssh-host-store.js";
import { createSshKnownHostsStore, type SshKnownHostsStore } from "./ssh-known-hosts.js";
import {
  HOST_IMPORT_LIMIT,
  SSH_KEEPALIVE_COUNT_MAX,
  SSH_KEEPALIVE_INTERVAL_MS,
  SshConnectionManager,
  appendScrollback,
  clampDimension,
  createMarkerEchoFilter,
  fingerprintOfHostKey,
  markerPrintfCommand,
  stripAnsi,
  type SshClientLike,
  type SshConnectOptionsLike,
  type SshShellStreamLike
} from "./ssh-connections.js";
import type { SshSftpLike } from "./ssh-sftp.js";

// —— fakes ——

type Listener = (...args: never[]) => void;

class FakeShellStream implements SshShellStreamLike {
  written: string[] = [];
  closed = 0;
  /** setWindow 的入参记录（顺序本身是被断言的对象，见「按 ssh2 口径下发 resize」）。 */
  windows: Array<[number, number, number, number]> = [];
  private readonly dataListeners: Listener[] = [];
  private readonly closeListeners: Listener[] = [];

  write(data: string): void {
    this.written.push(data);
  }

  setWindow(rows: number, cols: number, height: number, width: number): void {
    this.windows.push([rows, cols, height, width]);
  }

  end(): void {}

  close(): void {
    this.closed += 1;
    for (const listener of [...this.closeListeners]) listener();
  }

  on(event: string, listener: Listener): this {
    if (event === "data") this.dataListeners.push(listener);
    if (event === "close") this.closeListeners.push(listener);
    return this;
  }

  /** 模拟远端输出（utf8 字符串）。 */
  emit(data: string): void {
    for (const listener of [...this.dataListeners]) listener(data as never);
  }
}

class FakeClient implements SshClientLike {
  connectOptions: SshConnectOptionsLike | undefined;
  ended = 0;
  /** setNoDelay 的入参记录（TCP_NODELAY 回归断言用）。 */
  noDelay: boolean[] = [];
  /** exec 通道收到的命令（连接测试用）。 */
  execs: string[] = [];
  execError: Error | undefined;
  shellStream: FakeShellStream | undefined;
  shellOptions: { term: string; cols: number; rows: number } | undefined;
  shellError: Error | undefined;
  sftpError: Error | undefined;
  /** 提前建好（而非在 sftp() 里懒建）：测试需要在连接前就预置远端目录/文件。 */
  sftpChannel: FakeSftp | undefined = new FakeSftp();
  /** 握手时呈现的 hostkey（模拟服务器换 key）。 */
  hostKey: Buffer = TEST_HOST_KEY;
  private readonly listeners = new Map<string, Listener[]>();

  sftp(callback: (error: Error | undefined, sftp: never) => void): void {
    if (this.sftpError) {
      queueMicrotask(() => callback(this.sftpError, undefined as never));
      return;
    }
    this.sftpChannel ??= new FakeSftp();
    const channel = this.sftpChannel;
    queueMicrotask(() => callback(undefined, channel as never));
  }
  connect(options: SshConnectOptionsLike): void {
    this.connectOptions = options;
    // 模拟真实 ssh2：connect() 只异步发起，hostVerifier 在握手阶段（下一微任务）
    // 才被调用；false → error 事件（首版 bug 正是误以为它同步执行）。
    const verifier = options.hostVerifier;
    if (verifier) {
      queueMicrotask(() => {
        if (!verifier(this.hostKey)) this.emit("error", new Error("Handshake verification failed"));
      });
    }
  }

  end(): void {
    this.ended += 1;
  }

  setNoDelay(noDelay: boolean): void {
    this.noDelay.push(noDelay);
  }

  /**
   * 连接测试的 exec 通道。
   *
   * **形状照真机 ssh2，不照「理想化的假通道」**：`Channel` 是 Node 的 Readable，关闭走
   * `_shutdownChannel` 的 `channel.once('end', doClose)`，而 'end' 只在可读端被读过之后
   * 才触发。所以这里只有在调用方挂了 `data` 监听（排水）时才 emit('data') → emit('close')；
   * 不排水就什么都不发（真机表现：等到测试超时）。初版 fake 是「下一微任务直接 emit('close')」
   * ，恰好把「没排水就永远等不到 close」这个致命前提绕开了（2026-11-02 用户报障的根因），
   * 真实网络层的回归网见 ssh-host-test-e2e.test.ts。
   */
  exec(command: string, callback: (error: Error | undefined, stream: never) => void): void {
    this.execs.push(command);
    if (this.execError) {
      queueMicrotask(() => callback(this.execError, undefined as never));
      return;
    }
    const listeners = new Map<string, Listener[]>();
    const stream = {
      on(event: string, listener: Listener) {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
        return this;
      }
    };
    const emit = (event: string, argument: never): void => {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(argument);
    };
    queueMicrotask(() => {
      callback(undefined, stream as never);
      queueMicrotask(() => {
        // 没有被消费 → 真实 ssh2 永远不会走到 close（测试会落到 20s 超时，这正是真机症状）。
        if ((listeners.get("data") ?? []).length === 0) return;
        emit("data", "ok\n" as never);
        emit("close", 0 as never);
      });
    });
  }

  on(event: string, listener: Listener): this {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return this;
  }

  shell(options: { term: string; cols: number; rows: number }, callback: (error: Error | undefined, stream: SshShellStreamLike) => void): void {
    this.shellOptions = options;
    if (this.shellError) {
      queueMicrotask(() => callback(this.shellError, undefined as never));
      return;
    }
    this.shellStream = new FakeShellStream();
    queueMicrotask(() => callback(undefined, this.shellStream!));
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...(args as never[]));
  }

  /** 触发 ready（握手通过后）。 */
  emitReady(): void {
    this.emit("ready");
  }
}

const TEST_HOST_KEY = Buffer.from("test-host-key-bytes");

class FakeSftp implements SshSftpLike {
  entries: Array<{ filename: string; attrs: { size: number; mtime: number; mode: number; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean } }> = [];
  /** 供下载用例预置的远端文件（路径 → 字节）。 */
  files = new Map<string, Buffer>();
  readdirError: Error | undefined;
  home = "/root";
  ended = 0;
  mkdirCalls: string[] = [];
  renameCalls: Array<{ from: string; to: string }> = [];
  unlinkCalls: string[] = [];
  openCalls: string[] = [];

  readdir(_path: string, callback: (error: Error | undefined, list: never) => void): void {
    if (this.readdirError) callback(this.readdirError, undefined as never);
    else callback(undefined, this.entries as never);
  }

  stat(path: string, callback: (error: Error | undefined, stats: never) => void): void {
    const bytes = this.files.get(path);
    if (!bytes) {
      callback(Object.assign(new Error("No such file"), { code: 2 }), undefined as never);
      return;
    }
    callback(undefined, { size: bytes.length, mtime: 0, mode: 0, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false } as never);
  }

  realpath(_path: string, callback: (error: Error | undefined, resolved: string | undefined) => void): void {
    callback(undefined, this.home);
  }

  unlink(path: string, callback: (error: Error | undefined) => void): void {
    this.unlinkCalls.push(path);
    this.files.delete(path);
    callback(undefined);
  }

  mkdir(path: string, callback: (error: Error | undefined) => void): void {
    this.mkdirCalls.push(path);
    callback(undefined);
  }

  rmdir(_path: string, callback: (error: Error | undefined) => void): void {
    callback(undefined);
  }

  rename(from: string, to: string, callback: (error: Error | undefined) => void): void {
    this.renameCalls.push({ from, to });
    if (this.files.has(from)) {
      this.files.set(to, this.files.get(from)!);
      this.files.delete(from);
    }
    callback(undefined);
  }

  createReadStream(path: string): never {
    const bytes = this.files.get(path);
    if (!bytes) throw Object.assign(new Error("No such file"), { code: 2 });
    // 真实返回可读流（下载用例需要它真的跑完）。
    return Readable.from([bytes]) as never;
  }

  private readonly handlePaths = new Map<number, string>();
  private nextHandle = 1;

  open(path: string, flags: string, callback: (error: Error | undefined, handle: Buffer | undefined) => void): void {
    this.openCalls.push(path);
    if (flags.includes("w")) this.files.set(path, Buffer.alloc(0));
    const id = this.nextHandle++;
    this.handlePaths.set(id, path);
    const handle = Buffer.allocUnsafe(4);
    handle.writeUInt32BE(id, 0);
    callback(undefined, handle);
  }

  write(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, callback: (error: Error | undefined) => void): void {
    const path = this.handlePaths.get(handle.readUInt32BE(0));
    if (path) {
      const existing = this.files.get(path) ?? Buffer.alloc(0);
      const next = Buffer.alloc(Math.max(existing.length, position + length));
      existing.copy(next);
      buffer.copy(next, position, offset, offset + length);
      this.files.set(path, next);
    }
    callback(undefined);
  }

  close(_handle: Buffer, callback: (error: Error | undefined) => void): void {
    callback(undefined);
  }

  end(): void {
    this.ended += 1;
  }
}

interface Harness {
  manager: SshConnectionManager;
  published: SshEventData[];
  reveals: SshRevealEvent[];
  clients: FakeClient[];
  knownHosts: SshKnownHostsStore;
  knownHostsPath: string;
  /** AI 改动主机/分组后的失效通知次数（面板刷新链路靠它）。 */
  hostChanges: number[];
  /** 待触发的 10ms 批量 flush 队列（manualFlush 模式）。 */
  timerQueue: Array<() => void>;
  /** 待触发的低延迟 flush 队列（manualFlush 模式）。 */
  immediateQueue: Array<() => void>;
  /** 预置下一台 client 的握手 hostkey（模拟服务器换 key）。 */
  setNextHostKey(key: Buffer): void;
  waitFor<T>(promise: Promise<T>): Promise<T>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const testDirs: string[] = [];
afterEach(() => {
  for (const dir of testDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createHarness(options: { seedHost?: boolean; autoTrust?: boolean; aiPassword?: boolean; manualFlush?: boolean } = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-ssh-conn-"));
  testDirs.push(dir);
  const published: SshEventData[] = [];
  const reveals: SshRevealEvent[] = [];
  const clients: FakeClient[] = [];
  const hostChanges: number[] = [];
  const timerQueue: Array<() => void> = [];
  const immediateQueue: Array<() => void> = [];
  const crypto: SshHostCrypto = {
    encrypt: (plain) => ({ secret: `enc:${Buffer.from(plain).toString("base64")}`, insecure: false }),
    decrypt: (secret) => (secret.startsWith("enc:") ? Buffer.from(secret.slice(4), "base64").toString("utf8") : ""),
    isAvailable: () => true
  };
  const hostStore = createSshHostStore({ filePath: join(dir, "hosts.json"), crypto });
  if (options.seedHost !== false) hostStore.save({ name: "prod", host: "10.0.0.8", username: "root", port: 2222 }, "pw");
  const knownHostsPath = join(dir, "known.json");
  const knownHosts = createSshKnownHostsStore(knownHostsPath);
  const control = { nextHostKey: undefined as Buffer | undefined };
  const manager = new SshConnectionManager({
    createClient: () => {
      const client = new FakeClient();
      if (control.nextHostKey) {
        client.hostKey = control.nextHostKey;
        control.nextHostKey = undefined;
      }
      clients.push(client);
      return client;
    },
    hostStore,
    knownHosts,
    // 首连自动信任开关按需注入（缺省关闭）：与设置项同一条判据路径。
    ...(options.autoTrust ? { autoTrustFingerprint: () => true } : {}),
    // AI 输密码开关同理（缺省关闭）：主进程的第二道门禁。
    ...(options.aiPassword ? { allowAiPassword: () => true } : {}),
    notifyHostsChanged: () => { hostChanges.push(Date.now()); },
    publish: (terminalId, event) => published.push(event),
    reveal: (event) => reveals.push(event),
    // manualFlush：把两条 flush 通道都换成手动队列，用来断言「走的是哪一条」。
    ...(options.manualFlush
      ? {
          scheduleFlush: (callback: () => void) => {
            timerQueue.push(callback);
            return () => {
              const index = timerQueue.indexOf(callback);
              if (index >= 0) timerQueue.splice(index, 1);
            };
          },
          scheduleImmediateFlush: (callback: () => void) => {
            immediateQueue.push(callback);
            return () => {
              const index = immediateQueue.indexOf(callback);
              if (index >= 0) immediateQueue.splice(index, 1);
            };
          }
        }
      : {
          scheduleFlush: (callback) => {
            const timer = setTimeout(callback, 0);
            return () => clearTimeout(timer);
          }
        })
  });
  return {
    manager,
    published,
    reveals,
    clients,
    knownHosts,
    knownHostsPath,
    hostChanges,
    timerQueue,
    immediateQueue,
    setNextHostKey: (key: Buffer) => { control.nextHostKey = key; },
    waitFor: async <T,>(promise: Promise<T>) => promise
  };
}

const FINGERPRINT = fingerprintOfHostKey(TEST_HOST_KEY);

/** 模拟远端对一条 AI 命令的完整回显（字面 printf 回显 + 输出 + 真实 marker）。 */
function emitCommandOutcome(stream: FakeShellStream, echo: string, output: string, exitCode: number, seq: number): void {
  const printfLiteral = markerPrintfCommand(seq);
  // 回显里 \033 是字面文本（反斜杠），marker 输出里是真实 ESC 字节。
  stream.emit(`$ ${echo}\r\n${output}$ ${printfLiteral}\r\n${output}\x1b]633;pi-ssh;${seq};${exitCode}\x07$ `);
}

describe("ssh-connections pure helpers", () => {
  it("filters the marker printf echo out of the display stream (across chunks)", () => {
    const filter = createMarkerEchoFilter();
    const echo = markerPrintfCommand(7);
    // 同一块内完整过滤
    expect(filter(`[root@host ~]# uptime\r\n 21:07 up 3 days\r\n[root@host ~]# ${echo}\r\n`)).toBe("[root@host ~]# uptime\r\n 21:07 up 3 days\r\n[root@host ~]# ");
    // 跨块分裂（前缀被截断）也要过滤干净
    const halves = [`[root@host ~]# prin`, `tf '\\033]633;p`, `i-ssh;8;%s\\007' "$?"\r\n`];
    const joined = halves.map((part) => filter(part)).join("");
    expect(joined).toBe("[root@host ~]# ");
    // 真实 ESC marker（printf 的输出）不被误伤
    const realMarker = "\x1b]633;pi-ssh;9;0\x07";
    expect(filter(`out\r\n${realMarker}$ `)).toContain(realMarker);
    // 普通文本无损耗
    expect(filter("plain output with printf inside\n")).toBe("plain output with printf inside\n");
    // 尾部暂扣的前缀会在下一块补完整后一并剔除
    const tailFilter = createMarkerEchoFilter();
    expect(tailFilter("cmd\r\nprintf '\\033]633;pi-ss")).toBe("cmd\r\n");
    expect(tailFilter("h;10;%s\\007' \"$?\"\r\nnext\n")).toBe("next\n");
  });

  it("filters the readline-wrapped echo (real-machine fixture: CRLF + repeated boundary char)", () => {
    // 真机实测（阿里云主机，PTY 58 列、提示符 34 字符）：远端 readline 在换行处
    // 插入 CRLF **并重复边界字符**，回显因此不是单行——整行正则跨不过这个 CRLF，
    // 这正是上个版本「修了但还能看到」的根因。样本由 markerPrintfCommand 构造，
    // 保证测试与真实回显永不漂移。
    const seq = 12;
    const echo = markerPrintfCommand(seq);
    const wrapped = `${echo.slice(0, 26)}\r\n${echo[25]}${echo.slice(26)}`;
    expect(wrapped).toContain("\r\n");
    const prompt = "[root@iZmj7dkkjlbospsnrovsgeZ ~]# ";
    const filter = createMarkerEchoFilter();
    // 只剩提示符，没有探针残留，也不留空行
    expect(filter(`${prompt}${wrapped}\r\n`)).toBe(prompt);
    // 折行点落在任意位置（含数字段中间）都要能过滤；真实折行只在显示宽度
    // 边界发生，这里全覆盖更严：状态机必须对任意切分鲁棒。
    for (let cut = 1; cut < echo.length; cut += 1) {
      const broken = `${echo.slice(0, cut)}\r\n${echo[cut - 1]}${echo.slice(cut)}`;
      const out = createMarkerEchoFilter()(`${prompt}${broken}\r\n`);
      expect(out).toBe(prompt);
    }
    // 跨 chunk 的折行回显同样过滤干净
    const chunked = createMarkerEchoFilter();
    const pieces = [`${prompt}pri`, `ntf '\\033]633;pi-ssh;12\r`, `\n1`, `2;%s\\007' "$?"\r\n`];
    expect(pieces.map((part) => chunked(part)).join("")).toBe(prompt);
    // 折行回显之后紧跟的正常输出不能受损
    const withOutput = createMarkerEchoFilter()(`${prompt}${wrapped}\r\nsome output\r\n`);
    expect(withOutput).toBe(`${prompt}some output\r\n`);
  });

  it("cleans the verbatim real-machine capture (folded echo + real marker output)", () => {
    // 以下字符串是从真机 ssh_exec 回执里逐字抄下来的（阿里云主机，PTY 58 列）：
    // 回显在 `pi-ssh;4` 后折行、下一行重复边界字符 `4`，探针的**输出**（真 ESC）
    // 则不折行。这条 fixture 是上个版本失效现场的重演，必须永久驻留。
    const captured =
      "[root@iZmj7dkkjlbospsnrovsgeZ ~]# echo XYZ123\r\n" +
      "XYZ123\r\n" +
      "[root@iZmj7dkkjlbospsnrovsgeZ ~]# printf '\\033]633;pi-ssh;4" +
      "\r\n" +
      "4;%s\\007' \"$?\"\r\n" +
      "$ \x1b]633;pi-ssh;4;0\x07$ ";
    const expected =
      "[root@iZmj7dkkjlbospsnrovsgeZ ~]# echo XYZ123\r\nXYZ123\r\n[root@iZmj7dkkjlbospsnrovsgeZ ~]# " +
      "$ \x1b]633;pi-ssh;4;0\x07$ ";
    expect(createMarkerEchoFilter()(captured)).toBe(expected);
    // 任意切块（含逐字符）都必须得到同一结果——跨 chunk 安全性。
    const filter = createMarkerEchoFilter();
    let charwise = "";
    for (const c of captured) charwise += filter(c);
    expect(charwise).toBe(expected);
    const random = createMarkerEchoFilter();
    let split = "";
    for (let i = 0; i < captured.length; ) {
      const take = 1 + ((i * 7) % 9);
      split += random(captured.slice(i, i + take));
      i += take;
    }
    expect(split).toBe(expected);
  });

  it("never swallows real output that only looks like a marker echo prefix", () => {
    const filter = createMarkerEchoFilter();
    // 用户自己敲 / 输出里的普通 printf 文本：失配后原样吐回，不丢字符
    const literal = "printf '%s\\n' hello";
    expect(filter(`$ ${literal}\r\nhello\n`)).toBe(`$ ${literal}\r\nhello\n`);
    // 与回显前缀同形但后续不同的文本
    const lookalike = "printf '\\033]633;pi-ssh;not-a-number;%s\\007' \"$?\"\r\n";
    expect(filter(lookalike)).toBe(lookalike);
    // 被截断的候选前缀必须原样保留（暂扣后失配吐回）
    const dangling = createMarkerEchoFilter();
    expect(dangling("tail printf '\\033]633;pi-")).toBe("tail ");
    expect(dangling("xyz\n")).toBe("printf '\\033]633;pi-xyz\n");
  });

  it("clamps dimensions and trims scrollback", () => {
    expect(clampDimension(Number.NaN, 80)).toBe(80);
    expect(clampDimension(999, 24)).toBe(500);
    expect(clampDimension(0, 24)).toBe(2);
    const trimmed = appendScrollback("x".repeat(199_000), "y".repeat(5000));
    expect(trimmed.length).toBeLessThanOrEqual(200 * 1024);
    expect(trimmed.endsWith("y")).toBe(true);
  });

  it("strips ANSI but keeps literal \\033 text (marker anti-spoofing)", () => {
    const text = "\x1b[32mok\x1b[0m done printf '\\033]633;pi-ssh;1;%s\\007'";
    const stripped = stripAnsi(text);
    expect(stripped).toContain("ok");
    expect(stripped).not.toContain("\x1b");
    // 字面反斜杠形式保留：命令回显不会被误判为 marker。
    expect(stripped).toContain("\\033]633;pi-ssh;1");
  });

  it("computes OpenSSH-style fingerprints", () => {
    expect(FINGERPRINT).toMatch(/^SHA256:[A-Za-z0-9+/]+$/);
    expect(FINGERPRINT.endsWith("=")).toBe(false);
  });
});

describe("SshConnectionManager.connect (renderer channel)", () => {
  it("rejects unknown hosts", () => {
    const harness = createHarness();
    expect(() => harness.manager.handle({ type: "connect", terminalId: "t1", hostId: "missing", cols: 80, rows: 24 })).toThrow("主机不存在");
    const badStore = createHarness({ seedHost: false });
    expect(() => badStore.manager.handle({ type: "connect", terminalId: "t1", hostId: "whatever", cols: 80, rows: 24 })).toThrow("主机不存在");
  });

  // 本轮的入口用例：主机没有密码**不是失败**，而是推事件让界面弹密码卡，用户输入后
  // 拿同一 terminalId 重发 connect 继续连接（此前是直接抛「请先在 SSH 面板补录密码」）。
  it("asks the renderer for a password instead of failing, then connects with it", async () => {
    const harness = createHarness({ seedHost: false });
    const saved = harness.manager.handle({ type: "host.save", host: { name: "staging", host: "10.0.0.9", username: "deploy", port: 2222 } });
    const hostId = saved.kind === "host-saved" ? saved.host.id : "";
    expect(harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24 })).toEqual({ kind: "connect" });
    await sleep(2);
    // 没密码就不该发起握手（白白去撞一次认证失败）
    expect(harness.clients).toHaveLength(0);
    const prompts = harness.published.filter((event) => event.type === "password-required");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ terminalId: "t1", hostName: "staging", host: "10.0.0.9", port: 2222, username: "deploy", reason: "missing" });

    harness.published.length = 0;
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true, password: "s3cret", rememberPassword: true });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    expect(harness.published).toContainEqual({ type: "status", terminalId: "t1", status: "connected" });
    // 勾了「记住密码」：加密落库（hasPassword 翻转）+ 推主机变更让面板刷新
    const hosts = harness.manager.handle({ type: "hosts" });
    expect(hosts.kind === "hosts" ? hosts.hosts[0]!.hasPassword : false).toBe(true);
    expect(harness.hostChanges.length).toBe(1);
    // 密码单向：事件与主机摘要里都不能出现明文
    expect(JSON.stringify([...harness.published, hosts])).not.toContain("s3cret");
  });

  it("keeps a non-remembered password in memory for this run only", async () => {
    const harness = createHarness({ seedHost: false });
    const saved = harness.manager.handle({ type: "host.save", host: { name: "staging", host: "10.0.0.9", username: "deploy" } });
    const hostId = saved.kind === "host-saved" ? saved.host.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true, password: "onetrip" });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    const hosts = harness.manager.handle({ type: "hosts" });
    // 没勾记住 = 不落库（不静默改写用户配置）
    expect(hosts.kind === "hosts" ? hosts.hosts[0]!.hasPassword : true).toBe(false);
    expect(harness.hostChanges).toHaveLength(0);

    // 关掉再重连：本次运行内不再追问
    harness.manager.handle({ type: "kill", terminalId: "t1" });
    harness.published.length = 0;
    harness.manager.handle({ type: "connect", terminalId: "t2", hostId, cols: 80, rows: 24 });
    await sleep(2);
    expect(harness.published.filter((event) => event.type === "password-required")).toHaveLength(0);
    expect(harness.clients).toHaveLength(2);
  });

  // 密码写错时 ssh2 给「All configured authentication methods failed」：这里必须重回
  // 「要密码」而不是把界面钉在失败页，并且丢掉内存里的错密码（否则下次不勾也会拿它重试）。
  it("re-asks for the password when authentication is rejected", async () => {
    const harness = createHarness({ seedHost: false });
    const saved = harness.manager.handle({ type: "host.save", host: { name: "staging", host: "10.0.0.9", username: "deploy" } });
    const hostId = saved.kind === "host-saved" ? saved.host.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true, password: "wrong" });
    await sleep(2);
    harness.clients[0]!.emit("error", new Error("All configured authentication methods failed"));
    await sleep(5);
    const prompts = harness.published.filter((event) => event.type === "password-required");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ terminalId: "t1", reason: "auth-failed", host: "10.0.0.9" });
    expect((prompts[0] as { detail?: string }).detail).toContain("authentication");
    expect(harness.published.filter((event) => event.type === "error")).toHaveLength(0);
    expect(harness.published.some((event) => event.type === "status" && event.status === "closed")).toBe(false);

    harness.published.length = 0;
    harness.manager.handle({ type: "connect", terminalId: "t2", hostId, cols: 80, rows: 24 });
    await sleep(2);
    const again = harness.published.filter((event) => event.type === "password-required");
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ reason: "missing" });
  });

  it("pushes the fingerprint as an event for an untrusted first connection (TOFU probe)", async () => {
    const harness = createHarness();
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    // ssh2 的 hostVerifier 在异步握手中才执行：connect() 返回时指纹未知，指纹
    // 必须作为事件推送（首版 bug：随返回值带回 → 渲染端永远「正在连接」）。
    const result = harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24 });
    expect(result).toEqual({ kind: "connect" });
    await sleep(5);
    const fingerprints = harness.published.filter((event) => event.type === "fingerprint");
    expect(fingerprints).toHaveLength(1);
    expect((fingerprints[0] as { fingerprint: string }).fingerprint).toBe(FINGERPRINT);
    // 探测连接的握手失败是预期路径：不 publish error。
    expect(harness.published.filter((event) => event.type === "error")).toHaveLength(0);
  });

  it("completes the connection after trustFingerprint and persists the fingerprint", async () => {
    const harness = createHarness();
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 100, rows: 30, trustFingerprint: true });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    expect(harness.published).toContainEqual({ type: "status", terminalId: "t1", status: "connected" });
    // 指纹已记录：第二次连接（新 terminalId）不再探测。
    const second = harness.manager.handle({ type: "connect", terminalId: "t2", hostId, cols: 80, rows: 24 });
    expect(second).toEqual({ kind: "connect" });
    await sleep(2);
    expect(harness.clients[1]!.connectOptions?.hostVerifier?.(TEST_HOST_KEY)).toBe(true);
    expect(harness.clients[1]!.connectOptions?.hostVerifier?.(Buffer.from("other"))).toBe(false);
  });

  it("rejects a changed fingerprint with an explicit error", async () => {
    const harness = createHarness();
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true });
    await sleep(2);    harness.clients[0]!.emitReady();
    await sleep(5);
    // 服务器换了 hostkey：第二台 client 呈现不同指纹，握手被拒。
    harness.setNextHostKey(Buffer.from("attacker-key"));
    harness.manager.handle({ type: "connect", terminalId: "t2", hostId, cols: 80, rows: 24 });
    await sleep(5);
    const errors = harness.published.filter((event) => event.type === "error");
    expect(errors).toHaveLength(1);
    expect((errors[0] as { message: string }).message).toContain("指纹");
  });

  it("replays scrollback on reconnect with the same terminalId and forwards input/resize", async () => {
    const harness = createHarness();
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    harness.clients[0]!.shellStream!.emit("welcome banner\r\n");
    await sleep(10);
    harness.published.length = 0;
    // 同 id 重连：重放 scrollback + status。
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24 });
    await sleep(5);
    expect(harness.published.some((event) => event.type === "data" && event.data.includes("welcome banner"))).toBe(true);
    harness.manager.handle({ type: "input", terminalId: "t1", data: "ls\r" });
    expect(harness.clients[0]!.shellStream!.written.at(-1)).toBe("ls\r");
    harness.manager.handle({ type: "resize", terminalId: "t1", cols: 120, rows: 40 });
    harness.manager.handle({ type: "kill", terminalId: "t1" });
    expect(harness.clients[0]!.ended).toBeGreaterThan(0);
  });

  // 2026-10-03 用户报「SSH 终端拖宽后输出不跟随、右侧留白」的根因回归网：ssh2 的
  // 签名是 (rows, cols, height, width)，写成 cols 在前会让远端 PTY 的列数 = 本地行数
  // （拖宽面板时远端仍按旧列数排版）。这条用例断言的是**顺序本身**，换回旧顺序即红。
  it("按 ssh2 口径下发 resize（rows 在前）", async () => {
    const harness = createHarness();
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    harness.manager.handle({ type: "resize", terminalId: "t1", cols: 132, rows: 37 });
    expect(harness.clients[0]!.shellStream!.windows).toEqual([[37, 132, 480, 640]]);
    // 相同尺寸不重复下发 SIGWINCH
    harness.manager.handle({ type: "resize", terminalId: "t1", cols: 132, rows: 37 });
    expect(harness.clients[0]!.shellStream!.windows).toEqual([[37, 132, 480, 640]]);
  });

  it("reuses an existing connection with updated panel dimensions and preserves resize during handshake", async () => {
    const harness = createHarness();
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";

    // 握手期间收到 resize：ready 后直接用最新尺寸打开 shell，不再丢弃 resize。
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true });
    harness.manager.handle({ type: "resize", terminalId: "t1", cols: 140, rows: 42 });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    expect(harness.clients[0]!.shellOptions).toEqual({ term: "xterm-256color", cols: 140, rows: 42 });

    // 复用已有连接（典型场景：AI 以 80x24 建连后界面以 128x36 打开标签）时立即同步 PTY 尺寸。
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 128, rows: 36 });
    expect(harness.clients[0]!.shellStream!.windows).toEqual([[36, 128, 480, 640]]);
  });

  // 首连自动信任（settings.ssh.autoTrustFingerprint）：同一道 hostVerifier 判断，
  // 人工面板与 AI 一视同仁——不再弹确认卡，但仍然只信任「首次」：指纹变化照拒。
  it("skips the confirmation card when autoTrustFingerprint is on", async () => {
    const harness = createHarness({ autoTrust: true });
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24 });
    await sleep(5);
    expect(harness.published.filter((event) => event.type === "fingerprint")).toHaveLength(0);
    harness.clients[0]!.emitReady();
    await sleep(5);
    expect(harness.published).toContainEqual({ type: "status", terminalId: "t1", status: "connected" });
    // 指纹已落库：新连接直接通过；但服务器换 key 后仍然拒绝（防中间人不受开关影响）。
    harness.setNextHostKey(Buffer.from("attacker-key"));
    harness.manager.handle({ type: "connect", terminalId: "t2", hostId, cols: 80, rows: 24 });
    await sleep(5);
    expect(harness.clients[1]!.connectOptions?.hostVerifier?.(TEST_HOST_KEY)).toBe(true);
    const errors = harness.published.filter((event) => event.type === "error");
    expect(errors).toHaveLength(1);
    expect((errors[0] as { message: string }).message).toContain("指纹");
  });

  // ——— 输入回显延迟（2026-11-02 用户报「手工输入文字卡顿、延迟高」）———
  // 两个硬事实：
  // ① ssh2 不会自己开 TCP_NODELAY，不设置就由 Nagle 决定「小包何时发」；
  // ② `setTimeout(10)` 在 Windows 上的实际触发间隔是定时器粒度 15.6ms，而它固定
  //    挂在每次按键回显前面。低延迟 flush 通道把交互块（≤2KB）改成 setImmediate。

  async function connectedHarness(options: { manualFlush?: boolean } = {}): Promise<{ harness: Harness; stream: FakeShellStream }> {
    const harness = createHarness({ manualFlush: options.manualFlush === true });
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    harness.published.length = 0;
    return { harness, stream: harness.clients[0]!.shellStream! };
  }

  const dataEvents = (harness: Harness): string[] =>
    harness.published.filter((event): event is Extract<SshEventData, { type: "data" }> => event.type === "data").map((event) => event.data);

  it("opens TCP_NODELAY when connecting (Nagle would batch keystrokes behind an unacked small packet)", async () => {
    const { harness } = await connectedHarness();
    // 不设置时真机表现：跨洋 RTT 链路上连续输入被整成「一包一等 RTT」，回显成串迟滞。
    expect(harness.clients[0]!.noDelay).toEqual([true]);
  });

  it("sets the 15s x 3 keepalive so idle NAT/firewall paths do not silently drop the link", async () => {
    const { harness } = await connectedHarness();
    expect(harness.clients[0]!.connectOptions?.keepaliveInterval).toBe(SSH_KEEPALIVE_INTERVAL_MS);
    expect(harness.clients[0]!.connectOptions?.keepaliveCountMax).toBe(SSH_KEEPALIVE_COUNT_MAX);
    expect(SSH_KEEPALIVE_INTERVAL_MS).toBe(15_000);
    expect(SSH_KEEPALIVE_COUNT_MAX).toBe(3);
  });

  it("tests a live host in place: one exec round trip, no extra connection", async () => {
    const { harness, stream } = await connectedHarness();
    stream.emit("prompt$ ");
    const hostId = (harness.manager.handle({ type: "hosts" }) as { hosts: Array<{ id: string }> }).hosts[0]!.id;
    const result = await harness.manager.testHost(hostId);
    expect(result.ok).toBe(true);
    // 已有连接不重连：同一个 client 上开一条 exec 通道（不打扰用户的 shell）。
    expect(harness.clients).toHaveLength(1);
    expect(harness.clients[0]!.execs).toEqual(["echo ok"]);
    expect(result.roundTripMs).toBeGreaterThanOrEqual(0);
    expect(result.connectMs).toBeUndefined();
  });

  it("tests an offline host with a temporary connection and closes it afterwards", async () => {
    const harness = createHarness({ autoTrust: true });
    const hostId = (harness.manager.handle({ type: "hosts" }) as { hosts: Array<{ id: string }> }).hosts[0]!.id;
    const pending = harness.manager.testHost(hostId);
    await sleep(5);
    const client = harness.clients[0]!;
    // 临时连接也必须带同一条连接参数（keepalive / NODELAY 不能只在终端那条路径上生效）。
    expect(client.connectOptions?.keepaliveInterval).toBe(SSH_KEEPALIVE_INTERVAL_MS);
    expect(client.noDelay).toEqual([true]);
    client.emitReady();
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.connectMs).toBeGreaterThanOrEqual(0);
    expect(result.roundTripMs).toBeGreaterThanOrEqual(0);
    expect(client.execs).toEqual(["echo ok"]);
    expect(client.ended).toBeGreaterThan(0);
  });

  it("routes host.test through the async entry (the sync switch must not throw)", async () => {
    const harness = createHarness({ autoTrust: true });
    const hostId = (harness.manager.handle({ type: "hosts" }) as { hosts: Array<{ id: string }> }).hosts[0]!.id;
    const pending = harness.manager.handleAsync({ type: "host.test", hostId }) as Promise<SshCommandResult>;
    await sleep(5);
    harness.clients[0]!.emitReady();
    const result = await pending;
    expect(result).toMatchObject({ kind: "host-tested", result: { hostId, ok: true } });
  });

  it("reports a missing password instead of failing mysteriously on the test button", async () => {
    const harness = createHarness();
    const saved = harness.manager.handle({ type: "host.save", host: { name: "nopass", host: "10.0.0.9", username: "root" } });
    const hostId = saved.kind === "host-saved" ? saved.host.id : "";
    const result = await harness.manager.testHost(hostId);
    expect(result.ok).toBe(false);
    expect(result.needsPassword).toBe(true);
    // 没有凭据就不该偷偷建连。
    expect(harness.clients).toHaveLength(0);
  });

  it("refuses to test an untrusted host and says how to trust the fingerprint", async () => {
    const harness = createHarness();
    const hostId = (harness.manager.handle({ type: "hosts" }) as { hosts: Array<{ id: string }> }).hosts[0]!.id;
    const result = await harness.manager.testHost(hostId);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("指纹");
  });

  it("flushes interactive chunks on the low-latency channel instead of the 10ms batch timer", async () => {
    const { harness, stream } = await connectedHarness({ manualFlush: true });
    stream.emit("l");
    // 还没发：两条通道里只有 immediate 在排队（打字回显不该等批量定时器）。
    expect(dataEvents(harness)).toEqual([]);
    expect(harness.timerQueue).toHaveLength(0);
    expect(harness.immediateQueue).toHaveLength(1);
    harness.immediateQueue.shift()!();
    expect(dataEvents(harness)).toEqual(["l"]);
  });

  it("throttles bursts of small chunks: only one low-latency flush per 8ms window", async () => {
    const { harness, stream } = await connectedHarness({ manualFlush: true });
    stream.emit("a");
    harness.immediateQueue.shift()!();
    harness.published.length = 0;
    // 同一毫秒内的第二块：立即 flush 已经用掉额度，回落 10ms 批量（防 IPC 风暴）。
    stream.emit("b");
    expect(harness.immediateQueue).toHaveLength(0);
    expect(harness.timerQueue).toHaveLength(1);
    harness.timerQueue.shift()!();
    expect(dataEvents(harness)).toEqual(["b"]);
  });

  it("still merges chunks that arrive in the same tick into one publish", async () => {
    const { harness, stream } = await connectedHarness({ manualFlush: true });
    stream.emit("ab");
    stream.emit("cd");
    expect(harness.immediateQueue).toHaveLength(1);
    harness.immediateQueue.shift()!();
    expect(dataEvents(harness)).toEqual(["abcd"]);
  });

  it("publishes oversized chunks immediately and never queues them", async () => {
    const { harness, stream } = await connectedHarness({ manualFlush: true });
    stream.emit("x".repeat(64 * 1024));
    expect(dataEvents(harness)).toHaveLength(1);
    expect(harness.immediateQueue).toHaveLength(0);
    expect(harness.timerQueue).toHaveLength(0);
  });
});

describe("SshConnectionManager.handleAutomation (AI channel)", () => {
  async function connectHarness(): Promise<{ harness: Harness; hostId: string; ai: (request: SshAutomationRequest) => Promise<SshAutomationResult> }> {
    const harness = createHarness();
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    // 人工先信任指纹（TOFU）。
    harness.manager.handle({ type: "connect", terminalId: "human", hostId, cols: 80, rows: 24, trustFingerprint: true });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    const ai = (request: SshAutomationRequest) => harness.manager.handleAutomation("session-1", request);
    return { harness, hostId, ai };
  }

  it("connects, binds the session, and reveals the terminal", async () => {
    const { harness, ai } = await connectHarness();
    const result = await ai({ op: "connect", host: "prod" });
    expect(result.ok).toBe(true);
    if (!result.ok || result.data.kind !== "connect") throw new Error("unexpected");
    expect(result.data.connection.hostName).toBe("prod");
    // 只 reveal 一次（等待前那一次）：成功后的二次 reveal 会让用户的面板平白跳一下。
    expect(harness.reveals).toHaveLength(1);
    expect(harness.reveals[0]!.hostName).toBe("prod");
  });

  it("refuses first-ever connections that need fingerprint confirmation", async () => {
    const harness = createHarness();
    const result = await harness.manager.handleAutomation("session-x", { op: "connect", host: "prod" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unexpected");
    // 失败回执必须自包含：指纹 + 下一步动作（AI 据此自助信任，不再求人开面板）。
    expect(result.error).toContain("需要确认服务器指纹");
    expect(result.error).toContain(FINGERPRINT);
    expect(result.error).toContain("ssh_manage");
    expect(result.error).toContain("trust_fingerprint");
    // 终端被 reveal（确认卡也得有地方显示）；AI 仍拿到自带指纹的失败回执，不卡死。
    expect(harness.reveals).toHaveLength(1);
  });

  it("executes a command through the shell stream and parses the exit code", async () => {
    const { harness, ai } = await connectHarness();
    await ai({ op: "connect", host: "prod" });
    const stream = harness.clients[0]!.shellStream!;
    const execPromise = ai({ op: "exec", command: "uptime", timeoutMs: 5000 });
    // 命令写入 shell 流（回显前提——用户窗口能看到）。
    const written = stream.written.at(-1)!;
    expect(written.startsWith("uptime\n")).toBe(true);
    expect(written).toContain("printf '\\033]633;pi-ssh;");
    // 远端回显：命令行 + 输出 + marker（seq=1）。
    emitCommandOutcome(stream, "uptime", " 21:07  load average: 0.1\n", 0, 1);
    const result = await execPromise;
    expect(result.ok).toBe(true);
    if (!result.ok || result.data.kind !== "exec") throw new Error("unexpected");
    expect(result.data.exitCode).toBe(0);
    expect(result.data.timedOut).toBeUndefined();
    expect(result.data.output).toContain("load average");
    // 字面 printf 回显保留（无 ANSI），真实 marker 被剥掉。
    expect(result.data.output).not.toContain("\x1b");
  });

  it("does not swallow marker printf history echoes during interactive terminal usage (Up arrow)", async () => {
    const { harness, ai } = await connectHarness();
    await ai({ op: "connect", host: "prod" });
    const stream = harness.clients[0]!.shellStream!;
    const execPromise = ai({ op: "exec", command: "uptime", timeoutMs: 5000 });
    emitCommandOutcome(stream, "uptime", "ok\n", 0, 1);
    await execPromise;
    await sleep(10);

    // AI 命令结束后进入交互态：用户按上键翻历史若翻出 printf 探针，必须原样显示，绝不吞字打乱 readline 光标。
    harness.published.length = 0;
    const historyRecall = markerPrintfCommand(1);
    stream.emit(historyRecall);
    await sleep(10);
    const dataText = harness.published
      .filter((event) => event.type === "data")
      .map((event) => (event.type === "data" ? event.data : ""))
      .join("");
    expect(dataText).toBe(historyRecall);
  });

  it("times out without killing the connection and reports partial output", async () => {
    const { harness, ai } = await connectHarness();
    await ai({ op: "connect", host: "prod" });
    const stream = harness.clients[0]!.shellStream!;
    const execPromise = ai({ op: "exec", command: "sleep 30", timeoutMs: 1000 });
    stream.emit("$ sleep 30\r\nstill running...\r\n");
    const result = await execPromise;
    expect(result.ok).toBe(true);
    if (!result.ok || result.data.kind !== "exec") throw new Error("unexpected");
    expect(result.data.timedOut).toBe(true);
    expect(result.data.exitCode).toBeNull();
    expect(result.data.output).toContain("still running");
    // 连接仍在：write 可用。
    const writeResult = await ai({ op: "write", data: "\x03" });
    expect(writeResult.ok).toBe(true);
    expect(stream.written.at(-1)).toBe("\x03");
  });

  it("reads scrollback tails and closes connections", async () => {
    const { harness, ai } = await connectHarness();
    await ai({ op: "connect", host: "prod" });
    const stream = harness.clients[0]!.shellStream!;
    stream.emit("\x1b[31mERROR\x1b[0m disk full\r\n");
    const read = await ai({ op: "read", tailChars: 1000 });
    expect(read.ok).toBe(true);
    if (!read.ok || read.data.kind !== "read") throw new Error("unexpected");
    expect(read.data.text).toContain("disk full");
    expect(read.data.text).not.toContain("\x1b");
    const closed = await ai({ op: "close" });
    expect(closed.ok).toBe(true);
    if (!closed.ok || closed.data.kind !== "close") throw new Error("unexpected");
    expect(closed.data.closed).toBe(true);
    const afterClose = await ai({ op: "read" });
    expect(afterClose.ok).toBe(false);
  });

  it("lists hosts and matching connections", async () => {
    const { ai } = await connectHarness();
    await ai({ op: "connect", host: "prod" });
    const hosts = await ai({ op: "hosts" });
    expect(hosts.ok).toBe(true);
    if (!hosts.ok || hosts.data.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.data.hosts).toHaveLength(1);
    expect(hosts.data.groups).toEqual([]);
    expect(hosts.data.connections).toHaveLength(1);
    expect(hosts.data.connections[0]!.hostName).toBe("prod");
  });

  it("lets the AI trust a probed fingerprint and connect afterwards", async () => {
    const harness = createHarness();
    const failed = await harness.manager.handleAutomation("session-1", { op: "connect", host: "prod" });
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error("unexpected");
    expect(failed.error).toContain(FINGERPRINT);
    // 信任：不传指纹 —— 主进程用本次握手探测到的那份写库（AI 不必手抄密码串）。
    const trusted = await harness.manager.handleAutomation("session-1", { op: "trust-host", host: "prod" });
    expect(trusted.ok).toBe(true);
    if (!trusted.ok || trusted.data.kind !== "trust-host") throw new Error("unexpected");
    expect(trusted.data.fingerprint).toBe(FINGERPRINT);
    expect(trusted.data.alreadyTrusted).toBe(false);
    // 重连（新 terminalId）直接通过，不再走探测。
    const retry = harness.manager.handleAutomation("session-1", { op: "connect", host: "prod" });
    await sleep(5);
    harness.clients.at(-1)!.emitReady();
    const result = await retry;
    expect(result.ok).toBe(true);
    if (!result.ok || result.data.kind !== "connect") throw new Error("unexpected");
    expect(result.data.connection.hostName).toBe("prod");
  });

  it("reports the fingerprint as already trusted on a repeat trust call", async () => {
    const harness = createHarness();
    await harness.manager.handleAutomation("session-1", { op: "connect", host: "prod" });
    await harness.manager.handleAutomation("session-1", { op: "trust-host", host: "prod" });
    const again = await harness.manager.handleAutomation("session-1", { op: "trust-host", host: "prod" });
    expect(again.ok).toBe(true);
    if (!again.ok || again.data.kind !== "trust-host") throw new Error("unexpected");
    expect(again.data.alreadyTrusted).toBe(true);
    expect(again.data.fingerprint).toBe(FINGERPRINT);
  });

  it("refuses a trust request whose fingerprint does not match the handshake", async () => {
    const harness = createHarness();
    await harness.manager.handleAutomation("session-1", { op: "connect", host: "prod" });
    const result = await harness.manager.handleAutomation("session-1", { op: "trust-host", host: "prod", fingerprint: "SHA256:wrong" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unexpected");
    expect(result.error).toContain("不一致");
    // 未写库：重连仍会被探测拦下。
    const retry = await harness.manager.handleAutomation("session-1", { op: "connect", host: "prod" });
    expect(retry.ok).toBe(false);
  });

  it("refuses trust when nothing was probed and nothing is recorded", async () => {
    const harness = createHarness();
    const result = await harness.manager.handleAutomation("session-1", { op: "trust-host", host: "prod" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unexpected");
    expect(result.error).toContain("没有待确认的指纹记录");
  });

  // AI 路径的核心行为：无密码主机不会立即报错，而是开终端弹密码卡并**等同一次
  // ssh_connect 请求**等用户输入；用户填完，请求继续完成；取消/超时则如实报错。
  it("waits on the password card and finishes the same ssh_connect request", async () => {
    const harness = createHarness({ seedHost: false });
    const created = await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "staging", host: "10.0.0.9", username: "deploy", port: 2222 } });
    expect(created.ok).toBe(true);
    if (!created.ok || created.data.kind !== "host-saved") throw new Error("unexpected");
    expect(created.data.host.hasPassword).toBe(false);
    const hostId = created.data.host.id;

    const pending = harness.manager.handleAutomation("session-1", { op: "connect", host: "staging" });
    await sleep(10);
    const prompts = harness.published.filter((event) => event.type === "password-required");
    expect(prompts).toHaveLength(1);
    const terminalId = (prompts[0] as { terminalId: string }).terminalId;
    // 密码卡必须有地方显示（AI 不 reveal，用户就看不到输入框，这个请求只能等到超时）
    expect(harness.reveals.map((event) => event.terminalId)).toEqual([terminalId]);
    // 也没真发起握手
    expect(harness.clients).toHaveLength(0);

    // 模型或用户界面重复触发：复用同一张卡，不堆 tab
    const duplicate = harness.manager.handleAutomation("session-1", { op: "connect", host: "staging" });
    await sleep(10);
    expect(new Set(harness.published.filter((event) => event.type === "password-required").map((event) => event.terminalId)).size).toBe(1);

    // 用户在卡上提交：同一条请求继续（渲染端的 connect 带密码重发同 id）
    harness.manager.handle({ type: "connect", terminalId, hostId, cols: 80, rows: 24, trustFingerprint: true, password: "s3cret" });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(20);
    const result = await pending;
    expect(result.ok).toBe(true);
    if (!result.ok || result.data.kind !== "connect") throw new Error("unexpected");
    expect(result.data.connection.terminalId).toBe(terminalId);
    // 重复那次也没报错（同一张卡两个等待者都得到结果，或至少不抛指人的错）
    await expect(duplicate).resolves.toMatchObject({ ok: true });
    // 没勾记住密码：不落库
    const hosts = harness.manager.handle({ type: "hosts" });
    expect(hosts.kind === "hosts" ? hosts.hosts[0]!.hasPassword : true).toBe(false);

    const deleted = await harness.manager.handleAutomation("session-1", { op: "host-delete", host: "staging" });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok || deleted.data.kind !== "host-deleted") throw new Error("unexpected");
    expect(deleted.data.hostName).toBe("staging");
    const after = await harness.manager.handleAutomation("session-1", { op: "hosts" });
    if (!after.ok || after.data.kind !== "hosts") throw new Error("unexpected");
    expect(after.data.hosts).toHaveLength(0);
  });

  // AI 带密码 = 替用户在密码卡输入（settings.ssh.allowAiPassword）：不弹卡直接握手。
  it("connects with an AI-supplied password without opening the password card", async () => {
    const harness = createHarness({ seedHost: false, autoTrust: true, aiPassword: true });
    await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "staging", host: "10.0.0.9", username: "deploy", port: 2222 } });
    const pending = harness.manager.handleAutomation("session-1", { op: "connect", host: "staging", password: "s3cret" });
    await sleep(5);
    expect(harness.published.filter((event) => event.type === "password-required")).toHaveLength(0);
    expect(harness.clients).toHaveLength(1);
    expect(harness.clients[0]!.connectOptions?.password).toBe("s3cret");
    harness.clients[0]!.emitReady();
    await expect(pending).resolves.toMatchObject({ ok: true });
    // 没要求记住：不落库
    const hosts = harness.manager.handle({ type: "hosts" });
    expect(hosts.kind === "hosts" ? hosts.hosts[0]!.hasPassword : true).toBe(false);
    harness.manager.disposeAll();
  });

  // 主进程的第二道门禁：utility 的设置快照可能滞后，或将来出现新调用方。
  it("refuses an AI-supplied password when the switch is off", async () => {
    const harness = createHarness({ seedHost: false });
    await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "staging", host: "10.0.0.9", username: "deploy" } });
    const result = await harness.manager.handleAutomation("session-1", { op: "connect", host: "staging", password: "s3cret" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unexpected");
    expect(result.error).toContain("allowAiPassword");
    expect(harness.clients).toHaveLength(0);
    harness.manager.disposeAll();
  });

  // 密码被拒：AI 的请求必须**快速失败**（能去告诉用户密码不对），而不是默默等满
  // 90 秒输入预算；同时密码卡要留着，用户可以手动改。
  it("fails fast when the AI password is rejected, keeping the card open for the user", async () => {
    const harness = createHarness({ seedHost: false, autoTrust: true, aiPassword: true });
    await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "staging", host: "10.0.0.9", username: "deploy" } });
    const startedAt = Date.now();
    const pending = harness.manager.handleAutomation("session-1", { op: "connect", host: "staging", password: "wrong" });
    await sleep(5);
    harness.clients[0]!.emit("error", new Error("All configured authentication methods failed"));
    const result = await pending;
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unexpected");
    expect(result.error).toContain("AI 提供的密码被服务器拒绝");
    expect(result.error).toContain("密码卡");
    const prompt = harness.published.find((event) => event.type === "password-required") as { terminalId: string } | undefined;
    expect(prompt).toBeDefined();
    // 卡片还活着（能被用户提交），没被这次失败一并 kill 掉
    expect(harness.manager.handle({ type: "kill", terminalId: prompt!.terminalId }).kind).toBe("void");
    harness.manager.disposeAll();
  });

  it("stores the AI password after the handshake when it asks to remember", async () => {
    const harness = createHarness({ seedHost: false, autoTrust: true, aiPassword: true });
    await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "staging", host: "10.0.0.9", username: "deploy" } });
    const changesBefore = harness.hostChanges.length;
    const pending = harness.manager.handleAutomation("session-1", { op: "connect", host: "staging", password: "s3cret", rememberPassword: true });
    await sleep(5);
    harness.clients[0]!.emitReady();
    await expect(pending).resolves.toMatchObject({ ok: true });
    const hosts = harness.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.hosts[0]!.hasPassword).toBe(true);
    // 落库只发生在握手成功之后，且只发一次面板失效信号
    expect(harness.hostChanges).toHaveLength(changesBefore + 1);
    harness.manager.disposeAll();
  });

  // 卡片已挂着、AI 这会儿才把密码拿来：当作一次卡片提交（复用同一终端，不堆标签）。
  it("submits an AI password into an already pending password card", async () => {
    const harness = createHarness({ seedHost: false, autoTrust: true, aiPassword: true });
    await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "staging", host: "10.0.0.9", username: "deploy" } });
    const waiting = harness.manager.handleAutomation("session-1", { op: "connect", host: "staging" });
    await sleep(10);
    const prompt = harness.published.find((event) => event.type === "password-required") as { terminalId: string } | undefined;
    expect(prompt).toBeDefined();
    const withPassword = harness.manager.handleAutomation("session-1", { op: "connect", host: "staging", password: "s3cret" });
    await sleep(5);
    expect(harness.clients).toHaveLength(1);
    expect(harness.clients[0]!.connectOptions?.password).toBe("s3cret");
    harness.clients[0]!.emitReady();
    await expect(withPassword).resolves.toMatchObject({ ok: true });
    // 原来那个「等卡」请求也跟着完成：同一终端、同一条连接
    await expect(waiting).resolves.toMatchObject({ ok: true });
    harness.manager.disposeAll();
  });

  it("ends a waiting ssh_connect when the user cancels the password card", async () => {
    const harness = createHarness({ seedHost: false });
    await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "staging", host: "10.0.0.9", username: "deploy" } });
    const pending = harness.manager.handleAutomation("session-1", { op: "connect", host: "staging" });
    await sleep(10);
    const prompt = harness.published.find((event) => event.type === "password-required") as { terminalId: string };
    // 渲染端的「取消」按钮发 kill：等待中的请求必须立刻结束，而不是干等到超时
    harness.manager.handle({ type: "kill", terminalId: prompt.terminalId });
    const result = await pending;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unexpected");
    expect(result.error).toContain("连接已取消");
    expect(harness.published.some((event) => event.type === "status" && event.status === "closed")).toBe(true);
  });

  it("edits an existing host by name and keeps its stored password", async () => {
    const harness = createHarness();
    const edited = await harness.manager.handleAutomation("session-1", { op: "host-save", target: "prod", draft: { name: "prod-2", host: "10.0.0.8", username: "root", port: 2222 } });
    expect(edited.ok).toBe(true);
    if (!edited.ok || edited.data.kind !== "host-saved") throw new Error("unexpected");
    expect(edited.data.host.name).toBe("prod-2");
    // 工具从不写密码：编辑只改名，原密码保留。
    expect(edited.data.host.hasPassword).toBe(true);
  });

  it("creates a missing group on host-save and reuses it case-insensitively", async () => {
    const harness = createHarness({ seedHost: false });
    const created = await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "a", host: "1.2.3.4", username: "root", groupName: "Prod" } });
    expect(created.ok).toBe(true);
    if (!created.ok || created.data.kind !== "host-saved") throw new Error("unexpected");
    expect(created.data.host.groupId).toBeTruthy();
    const hosts = harness.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.groups.map((group) => group.name)).toEqual(["Prod"]);
    // 大小写不同也归到同一个组：不再长出 `prod` / `Prod` 两个近似组。
    const reused = await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "b", host: "1.2.3.5", username: "root", groupName: "prod" } });
    if (!reused.ok || reused.data.kind !== "host-saved") throw new Error("unexpected");
    expect(reused.data.host.groupId).toBe(created.data.host.groupId);
    const after = harness.manager.handle({ type: "hosts" });
    if (after.kind !== "hosts") throw new Error("unexpected");
    expect(after.groups).toHaveLength(1);
  });

  // ——— 批量导入（2026-10-14）：按名称 upsert + 自动建组 + 逐条失败隔离 ———

  it("imports a batch, creates the missing groups, and is idempotent on re-import", async () => {
    const harness = createHarness({ seedHost: false });
    const batch = [
      { name: "web-1", host: "10.0.0.1", username: "root", groupName: "生产环境" },
      { name: "web-2", host: "10.0.0.2", username: "deploy", groupName: "生产环境" },
      { name: "db-1", host: "10.0.0.3", username: "root", groupName: "数据库" }
    ];
    const first = await harness.manager.handleAutomation("session-1", { op: "host-import", hosts: batch });
    expect(first.ok).toBe(true);
    if (!first.ok || first.data.kind !== "host-imported") throw new Error("unexpected");
    expect(first.data).toMatchObject({ total: 3, created: 3, updated: 0, groupsCreated: ["生产环境", "数据库"], failed: [] });
    const after = harness.manager.handle({ type: "hosts" });
    if (after.kind !== "hosts") throw new Error("unexpected");
    expect(after.groups.map((group) => group.name)).toEqual(["生产环境", "数据库"]);
    // 每台主机都真的落在自己的组里（两台同组共享 groupId）。
    const groupIdOf = (name: string): string | undefined => after.hosts.find((host) => host.name === name)?.groupId;
    expect(groupIdOf("web-1")).toBeTruthy();
    expect(groupIdOf("web-1")).toBe(groupIdOf("web-2"));
    expect(groupIdOf("db-1")).toBeTruthy();
    expect(groupIdOf("db-1")).not.toBe(groupIdOf("web-1"));
    expect(harness.hostChanges).toHaveLength(1);

    // 同一批再导一次：全部算更新，主机与分组都不翻倍。
    const second = await harness.manager.handleAutomation("session-1", { op: "host-import", hosts: batch });
    if (!second.ok || second.data.kind !== "host-imported") throw new Error("unexpected");
    expect(second.data).toMatchObject({ total: 3, created: 0, updated: 3, groupsCreated: [], failed: [] });
    const final = harness.manager.handle({ type: "hosts" });
    if (final.kind !== "hosts") throw new Error("unexpected");
    expect(final.hosts).toHaveLength(3);
    expect(final.groups).toHaveLength(2);
    expect(harness.hostChanges).toHaveLength(2);
  });

  it("updates an existing host on import and keeps its stored password", async () => {
    const harness = createHarness(); // seedHost: prod（带密码）
    const result = await harness.manager.handleAutomation("session-1", { op: "host-import", hosts: [{ name: "prod", host: "10.0.0.9", username: "ops", port: 2200, groupName: "生产环境" }] });
    if (!result.ok || result.data.kind !== "host-imported") throw new Error("unexpected");
    expect(result.data).toMatchObject({ created: 0, updated: 1, groupsCreated: ["生产环境"] });
    const hosts = harness.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.hosts).toHaveLength(1);
    expect(hosts.hosts[0]).toMatchObject({ name: "prod", host: "10.0.0.9", username: "ops", port: 2200, hasPassword: true });
    expect(hosts.hosts[0]!.groupId).toBeTruthy();
  });

  it("imports the good rows and reports the bad ones without aborting the batch", async () => {
    const harness = createHarness({ seedHost: false });
    const result = await harness.manager.handleAutomation("session-1", {
      op: "host-import",
      hosts: [
        { name: "ok-1", host: "10.0.0.1", username: "root" },
        { name: "bad-space", host: "10.0.0 2", username: "root" },
        { name: "", host: "10.0.0.4", username: "root" }
      ]
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.data.kind !== "host-imported") throw new Error("unexpected");
    expect(result.data.created).toBe(1);
    expect(result.data.failed.map((item) => item.index)).toEqual([1, 2]);
    expect(result.data.failed[0]!.error).toContain("空格");
    expect(result.data.failed[1]!.name).toBe("#3");
    const hosts = harness.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.hosts.map((host) => host.name)).toEqual(["ok-1"]);
  });

  it("refuses an oversized import without writing anything", async () => {
    const harness = createHarness({ seedHost: false });
    const hosts = Array.from({ length: HOST_IMPORT_LIMIT + 1 }, (_, index) => ({ name: `h${index}`, host: "10.0.0.1", username: "root" }));
    const result = await harness.manager.handleAutomation("session-1", { op: "host-import", hosts });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unexpected");
    expect(result.error).toContain(String(HOST_IMPORT_LIMIT));
    const after = harness.manager.handle({ type: "hosts" });
    if (after.kind !== "hosts") throw new Error("unexpected");
    expect(after.hosts).toHaveLength(0);
    expect(harness.hostChanges).toHaveLength(0);
  });

  it("leaves a host ungrouped without a groupName and preserves its existing group on re-import", async () => {
    const harness = createHarness({ seedHost: false });
    const bare = await harness.manager.handleAutomation("session-1", { op: "host-import", hosts: [{ name: "loose", host: "10.0.0.1", username: "root" }] });
    if (!bare.ok || bare.data.kind !== "host-imported") throw new Error("unexpected");
    expect(bare.data.groupsCreated).toEqual([]);
    let hosts = harness.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.hosts[0]!.groupId).toBeUndefined();
    // 先手动归组（面板路径），再用不带 groupName 的一行导入——分组必须原样保留。
    await harness.manager.handleAutomation("session-1", { op: "host-save", target: "loose", draft: { name: "loose", host: "10.0.0.1", username: "root", groupName: "生产环境" } });
    await harness.manager.handleAutomation("session-1", { op: "host-import", hosts: [{ name: "loose", host: "10.0.0.1", username: "root" }] });
    hosts = harness.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.hosts[0]!.groupId).toBeTruthy();
  });

  it("creates, renames and deletes groups through the AI channel", async () => {
    const harness = createHarness({ seedHost: false });
    const created = await harness.manager.handleAutomation("session-1", { op: "group-save", group: { name: "生产环境" } });
    expect(created.ok).toBe(true);
    if (!created.ok || created.data.kind !== "group-saved") throw new Error("unexpected");
    expect(created.data.created).toBe(true);
    const groupId = created.data.group.id;
    // store 只做精确重名校验，这一道（不区分大小写）在 manager 里。
    const duplicate = await harness.manager.handleAutomation("session-1", { op: "group-save", group: { name: "生产环境" } });
    expect(duplicate.ok).toBe(false);
    if (duplicate.ok) throw new Error("unexpected");
    expect(duplicate.error).toContain("同名分组");
    const renamed = await harness.manager.handleAutomation("session-1", { op: "group-save", group: { name: "prod" }, target: "生产环境" });
    if (!renamed.ok || renamed.data.kind !== "group-saved") throw new Error("unexpected");
    expect(renamed.data).toMatchObject({ created: false });
    expect(renamed.data.group.id).toBe(groupId);
    expect(renamed.data.group.name).toBe("prod");
    // 归一台主机后删组：主机回落未分组，主机本身与分组计数都对。
    await harness.manager.handleAutomation("session-1", { op: "host-save", draft: { name: "a", host: "1.2.3.4", username: "root", groupName: "prod" } });
    const deleted = await harness.manager.handleAutomation("session-1", { op: "group-delete", group: "prod" });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok || deleted.data.kind !== "group-deleted") throw new Error("unexpected");
    expect(deleted.data).toMatchObject({ groupName: "prod", movedHosts: 1 });
    const hosts = harness.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.groups).toHaveLength(0);
    expect(hosts.hosts[0]!.groupId).toBeUndefined();
    const missing = await harness.manager.handleAutomation("session-1", { op: "group-delete", group: "prod" });
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("unexpected");
    expect(missing.error).toContain("未找到分组");
  });

  it("manages groups through the renderer channel", async () => {
    const harness = createHarness();
    const saved = harness.manager.handle({ type: "group.save", group: { name: "生产环境" } });
    expect(saved.kind).toBe("group-saved");
    const groupId = saved.kind === "group-saved" ? saved.group.id : "";
    // 主机归组 + hosts 结果带分组。
    const hostsResult = harness.manager.handle({ type: "hosts" });
    const hostId = hostsResult.kind === "hosts" ? hostsResult.hosts[0]!.id : "";
    harness.manager.handle({ type: "host.save", host: { id: hostId, name: "prod", host: "10.0.0.8", username: "root", port: 2222, groupId } });
    const after = harness.manager.handle({ type: "hosts" });
    expect(after.kind === "hosts" && after.groups.map((group) => group.name)).toEqual(["生产环境"]);
    expect(after.kind === "hosts" && after.hosts[0]!.groupId).toBe(groupId);
    // 重命名 + 删除（组内主机回落未分组，不删主机）。
    harness.manager.handle({ type: "group.save", group: { id: groupId, name: "prod-env" } });
    harness.manager.handle({ type: "group.delete", groupId });
    const final = harness.manager.handle({ type: "hosts" });
    expect(final.kind === "hosts" && final.groups).toEqual([]);
    expect(final.kind === "hosts" && final.hosts).toHaveLength(1);
    expect(final.kind === "hosts" && final.hosts[0]!.groupId).toBeUndefined();
    expect(() => harness.manager.handle({ type: "group.delete", groupId })).toThrow("分组不存在");
  });
});

describe("ssh-connections SFTP command dispatch", () => {
  /** 连上一条连接（SFTP 通道需连接就绪后才可懒开）。 */
  async function connected(): Promise<Harness> {
    const harness = createHarness();
    const hosts = harness.manager.handle({ type: "hosts" });
    const hostId = hosts.kind === "hosts" ? hosts.hosts[0]!.id : "";
    harness.manager.handle({ type: "connect", terminalId: "t1", hostId, cols: 80, rows: 24, trustFingerprint: true });
    await sleep(2);
    harness.clients[0]!.emitReady();
    await sleep(5);
    return harness;
  }

  it("lists a remote directory through the lazy SFTP channel", async () => {
    const harness = await connected();
    harness.clients[0]!.sftpChannel!.entries = [
      { filename: "b.txt", attrs: { size: 10, mtime: 1_700_000_000, mode: 0, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false } },
      { filename: "sub", attrs: { size: 0, mtime: 1_700_000_000, mode: 0, isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false } }
    ];

    const result = await harness.manager.handleAsync({ type: "sftp.list", terminalId: "t1" });
    expect(result?.kind).toBe("sftp-listing");
    const listing = result as Extract<SshCommandResult, { kind: "sftp-listing" }>;
    // 目录优先 + 名称排序（与远端列表展示同口径）
    expect(listing.entries.map((entry) => entry.name)).toEqual(["sub", "b.txt"]);
    expect(listing.path).toBe("/root");
  });

  it("refuses a download without a workspace instead of writing somewhere implicit", async () => {
    const harness = await connected();
    await expect(
      harness.manager.handleAsync({ type: "sftp.download", terminalId: "t1", transferId: "x", remotePaths: ["/root/a.txt"], workspace: "  " })
    ).rejects.toThrow("工作区");
  });

  it("derives the local drop directory itself and actually reaches the transfer layer", async () => {
    // 防回归：初版渲染端**根本没传** localDir → 下载 100% 报「请先选择工作区」。
    // 现在渲染端传 workspace，目录由主进程推导；这里断言请求真的走到了服务层
    // （若目录推导缺失，会在到达 createReadStream 之前就抛错）。
    const harness = await connected();
    const channel = harness.clients[0]!.sftpChannel!;
    channel.files.set("/root/a.txt", Buffer.from("payload"));
    let readStreams = 0;
    const original = channel.createReadStream.bind(channel);
    channel.createReadStream = ((path: string) => { readStreams += 1; return original(path); }) as never;

    const dir = mkdtempSync(join(tmpdir(), "pidesktop-ssh-dl-"));
    testDirs.push(dir);
    // 工作区指向临时目录，落盘应在 <ws>/.pidesktop/downloads/
    const result = await harness.manager.handleAsync({
      type: "sftp.download", terminalId: "t1", transferId: "d1", remotePaths: ["/root/a.txt"], workspace: dir
    });
    expect(result?.kind).toBe("void");
    expect(readStreams).toBe(1);

    const files = readdirSync(join(dir, ".pidesktop", "downloads"));
    expect(files).toEqual(["a.txt"]);
    expect(readFileSyncNode(join(dir, ".pidesktop", "downloads", "a.txt"), "utf8")).toBe("payload");
  });

  it("gives a clear error for SFTP commands on an unknown terminal", async () => {
    const harness = createHarness();
    await expect(harness.manager.handleAsync({ type: "sftp.list", terminalId: "nope" })).rejects.toThrow("未就绪或已断开");
  });

  it("closes the SFTP channel when the connection is killed", async () => {
    const harness = await connected();
    await harness.manager.handleAsync({ type: "sftp.list", terminalId: "t1" });
    expect(harness.clients[0]!.sftpChannel!.ended).toBe(0);
    harness.manager.handle({ type: "kill", terminalId: "t1" });
    expect(harness.clients[0]!.sftpChannel!.ended).toBe(1);
  });

  it("dispatches sftp.mkdir, sftp.create-file, sftp.rename, and sftp.delete", async () => {
    const harness = await connected();
    const channel = harness.clients[0]!.sftpChannel!;
    await harness.manager.handleAsync({ type: "sftp.mkdir", terminalId: "t1", path: "/root/logs" });
    expect(channel.mkdirCalls).toEqual(["/root/logs"]);

    await harness.manager.handleAsync({ type: "sftp.create-file", terminalId: "t1", path: "/root/notes.txt" });
    expect(channel.openCalls).toEqual(["/root/notes.txt"]);

    await harness.manager.handleAsync({ type: "sftp.rename", terminalId: "t1", from: "/root/notes.txt", to: "/root/readme.txt" });
    expect(channel.renameCalls).toEqual([{ from: "/root/notes.txt", to: "/root/readme.txt" }]);

    await harness.manager.handleAsync({ type: "sftp.delete", terminalId: "t1", paths: ["/root/readme.txt"] });
    expect(channel.unlinkCalls).toEqual(["/root/readme.txt"]);
  });

  it("dispatches sftp.read-text and sftp.write-text including conflict detection", async () => {
    const harness = await connected();
    const channel = harness.clients[0]!.sftpChannel!;
    channel.files.set("/root/nginx.conf", Buffer.from("server {\n  listen 80;\n}\n", "utf8"));

    const loaded = await harness.manager.handleAsync({ type: "sftp.read-text", terminalId: "t1", path: "/root/nginx.conf" });
    expect(loaded).toMatchObject({
      kind: "sftp-text",
      path: "/root/nginx.conf",
      content: "server {\n  listen 80;\n}\n",
      eol: "lf"
    });

    const saved = await harness.manager.handleAsync({
      type: "sftp.write-text",
      terminalId: "t1",
      path: "/root/nginx.conf",
      content: "server {\n  listen 443;\n}\n",
      eol: "lf",
      expectedMtimeMs: loaded && loaded.kind === "sftp-text" ? loaded.mtimeMs : 0,
      expectedSize: loaded && loaded.kind === "sftp-text" ? loaded.size : 0
    });
    expect(saved).toMatchObject({ kind: "sftp-text-saved", path: "/root/nginx.conf" });
    expect(channel.files.get("/root/nginx.conf")!.toString("utf8")).toBe("server {\n  listen 443;\n}\n");

    channel.files.set("/root/nginx.conf", Buffer.from("external-change", "utf8"));
    const conflict = await harness.manager.handleAsync({
      type: "sftp.write-text",
      terminalId: "t1",
      path: "/root/nginx.conf",
      content: "mine",
      expectedSize: saved && saved.kind === "sftp-text-saved" ? saved.size : 0
    });
    expect(conflict).toMatchObject({ kind: "sftp-text-conflict", path: "/root/nginx.conf", remoteSize: 15 });
  });
});


describe("SSH password wait lifecycle", () => {
  it("replays a rejected stored-password prompt and completes the original AI request", async () => {
    const h = createHarness({ autoTrust: true });
    const promise = h.manager.handleAutomation("ai", { op: "connect", host: "prod" });
    await sleep(2);
    const terminalId = h.reveals[0]!.terminalId;
    h.clients[0]!.emit("error", new Error("All configured authentication methods failed"));
    // 重挂载仍重放询问（不能再次用那个已被拒的落库密码认证）。
    h.manager.handle({ type: "connect", terminalId, hostId: h.reveals[0]!.hostId, cols: 80, rows: 24 });
    expect(h.clients).toHaveLength(1);
    expect(h.published.at(-1)).toMatchObject({ type: "password-required", reason: "auth-failed" });
    h.manager.handle({ type: "connect", terminalId, hostId: h.reveals[0]!.hostId, cols: 80, rows: 24, password: "corrected", rememberPassword: true });
    await sleep(2);
    h.clients[1]!.emitReady();
    await expect(promise).resolves.toMatchObject({ ok: true });
    expect(h.hostChanges).toHaveLength(1);
    h.manager.disposeAll();
  });

  it("never persists a remembered password rejected by the server", async () => {
    const h = createHarness({ seedHost: false, autoTrust: true });
    const result = h.manager.handle({ type: "host.save", host: { name: "a", host: "1.2.3.4", username: "root" } });
    if (result.kind !== "host-saved") throw new Error("unexpected");
    h.manager.handle({ type: "connect", terminalId: "t", hostId: result.host.id, cols: 80, rows: 24, password: "wrong", rememberPassword: true });
    expect(h.hostChanges).toHaveLength(0);
    await sleep(2);
    h.clients[0]!.emit("error", new Error("All configured authentication methods failed"));
    const hosts = h.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    expect(hosts.hosts[0]!.hasPassword).toBe(false);
    expect(h.hostChanges).toHaveLength(0);
    h.manager.disposeAll();
  });

  it("discards temporary credentials when a host's account changes", async () => {
    const h = createHarness({ seedHost: false, autoTrust: true });
    const draft = { name: "a", host: "1.2.3.4", username: "root" };
    const result = h.manager.handle({ type: "host.save", host: draft });
    if (result.kind !== "host-saved") throw new Error("unexpected");
    const hostId = result.host.id;
    h.manager.handle({ type: "connect", terminalId: "t", hostId, cols: 80, rows: 24, password: "temporary" });
    await sleep(2);
    h.clients[0]!.emitReady();
    await sleep(2);
    h.manager.kill("t");
    h.manager.handle({ type: "host.save", host: { ...draft, id: hostId, username: "deploy" } });
    h.manager.handle({ type: "connect", terminalId: "next", hostId, cols: 80, rows: 24 });
    expect(h.clients).toHaveLength(1);
    expect(h.published.at(-1)).toMatchObject({ type: "password-required", username: "deploy" });
    h.manager.disposeAll();
  });

  it("bounds password waiting below the utility watchdog and removes the pending prompt", async () => {
    vi.useFakeTimers();
    const h = createHarness({ seedHost: false });
    try {
      h.manager.handle({ type: "host.save", host: { name: "a", host: "1.2.3.4", username: "root" } });
      const promise = h.manager.handleAutomation("ai", { op: "connect", host: "a" });
      await vi.advanceTimersByTimeAsync(90_100);
      const result = await promise;
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining("等待输入 SSH 密码超时") });
      expect(vi.getTimerCount()).toBe(0);
      expect(h.published.at(-1)).toMatchObject({ type: "status", status: "closed" });
    } finally {
      h.manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it("resets a stored host fingerprint and surfaces real connection errors to AI", async () => {
    const h = createHarness({ autoTrust: true });
    const hosts = h.manager.handle({ type: "hosts" });
    if (hosts.kind !== "hosts") throw new Error("unexpected");
    const hostId = hosts.hosts[0]!.id;
    h.knownHosts.put("10.0.0.8", 2222, "SHA256:stale");
    const reset = h.manager.handle({ type: "host.reset-fingerprint", hostId });
    expect(reset).toEqual({ kind: "fingerprint-reset", removed: true });
    expect(h.knownHosts.get("10.0.0.8", 2222)).toBeUndefined();

    // 非密码/TOFU 失败（如 ECONNREFUSED）保留真实报错文本给 AI。
    const pending = h.manager.handleAutomation("ai", { op: "connect", host: "prod" });
    await sleep(2);
    h.clients[0]!.emit("error", new Error("connect ECONNREFUSED 10.0.0.8:2222"));
    const result = await pending;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unexpected");
    expect(result.error).toContain("ECONNREFUSED");
    h.manager.disposeAll();
  });

  it("connects with privateKey and agent auth without prompting for a password", async () => {
    const h = createHarness({ seedHost: false, autoTrust: true });
    const keyFile = join(h.knownHostsPath, "..", "id_test");
    writeFileSync(keyFile, "-----BEGIN OPENSSH PRIVATE KEY-----\nfake-key\n-----END OPENSSH PRIVATE KEY-----\n", "utf8");
    const keySaved = h.manager.handle({ type: "host.save", host: { name: "key-node", host: "10.0.0.20", username: "ubuntu", authType: "privateKey", privateKeyPath: keyFile } });
    if (keySaved.kind !== "host-saved") throw new Error("unexpected");
    h.manager.handle({ type: "connect", terminalId: "t-key", hostId: keySaved.host.id, cols: 80, rows: 24 });
    expect(h.clients).toHaveLength(1);
    expect(h.clients[0]!.connectOptions?.privateKey).toBeInstanceOf(Buffer);
    expect(h.published.some((event) => event.type === "password-required")).toBe(false);

    const prevSock = process.env.SSH_AUTH_SOCK;
    process.env.SSH_AUTH_SOCK = "/tmp/test-agent.sock";
    try {
      const agentSaved = h.manager.handle({ type: "host.save", host: { name: "agent-node", host: "10.0.0.21", username: "ubuntu", authType: "agent" } });
      if (agentSaved.kind !== "host-saved") throw new Error("unexpected");
      h.manager.handle({ type: "connect", terminalId: "t-agent", hostId: agentSaved.host.id, cols: 80, rows: 24 });
      expect(h.clients).toHaveLength(2);
      expect(h.clients[1]!.connectOptions?.agent).toBe("/tmp/test-agent.sock");
    } finally {
      if (prevSock === undefined) delete process.env.SSH_AUTH_SOCK;
      else process.env.SSH_AUTH_SOCK = prevSock;
      h.manager.disposeAll();
    }
  });
});
