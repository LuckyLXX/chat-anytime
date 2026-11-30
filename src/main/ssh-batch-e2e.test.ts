import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, Server } from "ssh2";
import { expect, it, vi } from "vitest";
import { SshConnectionManager, fingerprintOfHostKey, type SshClientLike } from "./ssh-connections.js";
import { createSshHostStore } from "./ssh-host-store.js";
import { createSshKnownHostsStore } from "./ssh-known-hosts.js";
import { makeTestHostKey } from "./ssh-test-host-key.js";
import { createSshBatchManager } from "./ssh-batch.js";

/**
 * 批量执行的**真实通路** e2e：真 ssh2 Server + 真 Client。
 *
 * 单测里的 exec 是假的，钉不住三件事：① 每台主机确实是「临时 Client → exec → 关闭」
 * 且**不申请 PTY**（否则远端会分配终端、输出被包上控制序列）；② 并发度真的是同时在
 * 建的 exec 通道数；③ 未知指纹的放行开关走的确实是 hostVerifier 那条真实路径
 * （`allowUnknownFingerprint` 是本次新增的口子，默认仍是 fail closed）。
 */
it("runs the batch over real ssh2 sessions: no PTY, concurrency honored, per-host exit codes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-ssh-batch-e2e-"));
  const key = makeTestHostKey();
  let ptyCount = 0;
  /** 已下发的远端命令（顺序即调度顺序）。 */
  const commands: string[] = [];
  /** 服务端暂扣的 exec：测试用它决定「哪几台在跑」，并发度才可测。 */
  const pending: Array<() => void> = [];
  const clients = new Set<{ end(): void }>();
  const server = new Server({ hostKeys: [key.private] }, (client) => {
    clients.add(client);
    client.on("close", () => { clients.delete(client); });
    client.on("error", () => {});
    let username = "";
    client.on("authentication", (context) => {
      username = context.username;
      if (context.method === "password" && context.password === "test-only") context.accept();
      else context.reject();
    });
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("pty", (_ok, reject) => { ptyCount += 1; reject?.(); });
        session.on("exec", (ok, _reject, info) => {
          commands.push(info.command);
          const channel = ok();
          // 先挂起：发出「已下发」这个事实，由测试决定何时回包。
          pending.push(() => {
            if (username === "broken") {
              channel.stderr.write("boom: unit failed\n");
              channel.exit(3);
            } else {
              channel.write(`hello from ${username}\n`);
              channel.exit(0);
            }
            channel.end();
          });
        });
      });
    });
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const hostStore = createSshHostStore({
      filePath: join(dir, "hosts.json"),
      crypto: { encrypt: (plain) => ({ secret: `enc:${plain}`, insecure: false }), decrypt: (value) => value.slice(4), isAvailable: () => true }
    });
    const node1 = hostStore.save({ name: "node1", host: "127.0.0.1", port, username: "node1" }, "test-only");
    const node2 = hostStore.save({ name: "node2", host: "127.0.0.1", port, username: "node2" }, "test-only");
    const broken = hostStore.save({ name: "broken", host: "127.0.0.1", port, username: "broken" }, "test-only");
    const knownHosts = createSshKnownHostsStore(join(dir, "known.json"));
    knownHosts.put("127.0.0.1", port, fingerprintOfHostKey(key.public));
    const manager = new SshConnectionManager({ createClient: () => new Client() as unknown as SshClientLike, hostStore, knownHosts, publish: vi.fn(), reveal: vi.fn() });
    const batch = createSshBatchManager({ hostStore, exec: manager.runBackgroundCommand.bind(manager) });
    try {
      const started = batch.start({ hostIds: [node1.id, node2.id, broken.id], command: "uptime -p", concurrency: 2 });
      // 并发度 2：只下发两台，第三台必须排队（不会被一次性全连）。
      await vi.waitFor(() => expect(commands).toHaveLength(2), { timeout: 8_000 });
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(commands).toHaveLength(2);

      // 放掉在跑的两台 → 第三台补上。
      for (const release of pending.splice(0)) release();
      await vi.waitFor(() => expect(commands).toHaveLength(3), { timeout: 8_000 });
      for (const release of pending.splice(0)) release();

      const settled = await batch.awaitBatch(started.id, 15_000);
      expect(settled?.status).toBe("finished");
      expect(settled?.hosts.map((host) => host.status)).toEqual(["success", "success", "failed"]);
      expect(settled?.hosts.map((host) => host.exitCode)).toEqual([0, 0, 3]);
      // 失败那台的 stderr 是独立可读端，必须被排水并保留。
      const detail = batch.detail(started.id, broken.id);
      expect(detail.stdout).toBe("");
      expect(detail.stderr).toContain("boom: unit failed");
      expect(batch.detail(started.id, node1.id).stdout).toContain("hello from node1");
      // 命令原样送达；不开终端：一次 PTY 申请都不该出现。
      expect(commands.every((command) => command === "uptime -p")).toBe(true);
      expect(ptyCount).toBe(0);
    } finally {
      batch.dispose();
    }
  } finally {
    for (const client of clients) client.end();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 25_000);

it("keeps the fingerprint gate fail-closed by default and honors the auto-trust switch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-ssh-batch-fp-"));
  const key = makeTestHostKey();
  const clients = new Set<{ end(): void }>();
  const server = new Server({ hostKeys: [key.private] }, (client) => {
    clients.add(client);
    client.on("close", () => { clients.delete(client); });
    client.on("error", () => {});
    client.on("authentication", (context) => {
      if (context.method === "password" && context.password === "test-only") context.accept();
      else context.reject();
    });
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("exec", (ok) => {
          const channel = ok();
          channel.write("ok\n");
          channel.exit(0);
          channel.end();
        });
      });
    });
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const hostStore = createSshHostStore({
      filePath: join(dir, "hosts.json"),
      crypto: { encrypt: (plain) => ({ secret: `enc:${plain}`, insecure: false }), decrypt: (value) => value.slice(4), isAvailable: () => true }
    });
    const host = hostStore.save({ name: "fresh", host: "127.0.0.1", port, username: "fresh" }, "test-only");
    const knownHosts = createSshKnownHostsStore(join(dir, "known.json"));
    const manager = new SshConnectionManager({ createClient: () => new Client() as unknown as SshClientLike, hostStore, knownHosts, publish: vi.fn(), reveal: vi.fn() });

    // 默认（未开首连自动信任）：未知指纹一律拒绝，绝不偷偷写库。
    const strict = createSshBatchManager({ hostStore, exec: manager.runBackgroundCommand.bind(manager), allowUnknownFingerprint: () => false });
    try {
      const batch = strict.start({ hostIds: [host.id], command: "uptime -p" });
      const settled = await strict.awaitBatch(batch.id, 15_000);
      expect(settled?.hosts[0]).toMatchObject({ status: "error", failure: "fingerprint-unknown" });
      expect(knownHosts.get("127.0.0.1", port)).toBeUndefined();
    } finally {
      strict.dispose();
    }

    // 开了「首连自动信任」：与人工面板首连同口径，记录并继续。
    const trusting = createSshBatchManager({ hostStore, exec: manager.runBackgroundCommand.bind(manager), allowUnknownFingerprint: () => true });
    try {
      const batch = trusting.start({ hostIds: [host.id], command: "uptime -p" });
      const settled = await trusting.awaitBatch(batch.id, 15_000);
      expect(settled?.hosts[0]).toMatchObject({ status: "success", exitCode: 0 });
      expect(knownHosts.get("127.0.0.1", port)).toBe(fingerprintOfHostKey(key.public));
    } finally {
      trusting.dispose();
    }
  } finally {
    for (const client of clients) client.end();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 25_000);
