import { describe, expect, it } from "vitest";

import { detectDangerousCommands, groupBatchHostRows, SSH_BATCH_MAX_HOSTS } from "../shared/ssh-batch.js";
import type { SshBackgroundCommandOptions, SshBackgroundCommandResult } from "./ssh-connections.js";
import { SshBatchManager } from "./ssh-batch.js";
import type { SshHostStore } from "./ssh-host-store.js";

/**
 * 批量执行管理器的单测（不需要 ssh2 / Electron）。
 *
 * 覆盖需求里点名要验的五条：并发度控制、失败隔离、取消、超时、输出截尾，外加
 * 危险命令二次确认与主机身份快照。exec 全部注入假实现——真通路（ssh2 短连接）
 * 由已有的 runBackgroundCommand 测试与 e2e 覆盖。
 */

interface HostRow {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  groupId?: string;
}

interface Call {
  hostId: string;
  command: string;
  options: SshBackgroundCommandOptions;
  settle(result: SshBackgroundCommandResult): void;
  fail(error: unknown): void;
}

function okResult(exitCode = 0, stdout = "ok", extra: { truncated?: boolean; stderr?: string } = {}): SshBackgroundCommandResult {
  return { ok: true, stdout, stderr: "", exitCode, ...extra };
}

/** 可控 exec：每次调用挂起，由测试决定何时、以什么结果收尾（并发/取消一定要可控）。 */
function controllableExec(hosts: HostRow[]) {
  const calls: Call[] = [];
  const state = { inFlight: 0, maxInFlight: 0 };
  const exec = (hostId: string, command: string, options: SshBackgroundCommandOptions = {}): Promise<SshBackgroundCommandResult> => {
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    void hosts;
    return new Promise<SshBackgroundCommandResult>((resolve, reject) => {
      const settle = (result: SshBackgroundCommandResult): void => {
        state.inFlight -= 1;
        remove(options.signal);
        resolve(result);
      };
      const fail = (error: unknown): void => {
        state.inFlight -= 1;
        remove(options.signal);
        reject(error);
      };
      // 真实的 runBackgroundCommand 在 signal 触发时立刻收尾：假实现照做，
      // 否则「取消在途命令」这条路径在测试里永远走不到。
      const onAbort = (): void => settle({ ok: false, failure: "stopped", message: "已停止", stdout: "", stderr: "", exitCode: null });
      const remove = (signal: AbortSignal | undefined): void => {
        signal?.removeEventListener?.("abort", onAbort);
      };
      options.signal?.addEventListener?.("abort", onAbort, { once: true });
      calls.push({ hostId, command, options, settle, fail });
    });
  };
  return { calls, state, exec };
}

function stored(host: HostRow) {
  return { ...host, secret: "" };
}

function managerFor(hosts: HostRow[], exec: ReturnType<typeof controllableExec>["exec"], globalConcurrency?: number) {
  const store: Pick<SshHostStore, "get" | "list" | "listGroups"> = {
    get: (id: string) => {
      const hit = hosts.find((host) => host.id === id);
      return hit ? stored(hit) : undefined;
    },
    list: () => hosts.map((host) => ({ ...host, hasPassword: true })),
    listGroups: () => [{ id: "g1", name: "生产" }, { id: "g2", name: "测试" }]
  };
  const progress: string[] = [];
  const manager = new SshBatchManager({
    hostStore: store,
    exec,
    ...(globalConcurrency !== undefined ? { globalConcurrency } : {}),
    onProgress: (batch) => progress.push(`${batch.id}:${batch.totals.done}/${batch.totals.total}`)
  });
  return { manager, progress };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function hosts(count: number): HostRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `h${index + 1}`,
    name: `主机${index + 1}`,
    host: `10.0.0.${index + 1}`,
    port: 22,
    username: "root",
    ...(index < 2 ? { groupId: "g1" } : {})
  }));
}

function callOf(calls: Call[], hostId: string): Call {
  const call = calls.find((item) => item.hostId === hostId);
  if (!call) throw new Error(`没有 ${hostId} 的调用`);
  return call;
}

describe("SshBatchManager", () => {
  it("按并发度调度，超出的排队（不一次性全连）", async () => {
    const rows = hosts(5);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    manager.start({ hostIds: rows.map((host) => host.id), command: "uptime", concurrency: 2 });
    await tick();

    expect(fake.calls).toHaveLength(2);
    expect(fake.state.maxInFlight).toBe(2);

    // 收一台补一台：始终不超过并发度。
    callOf(fake.calls, "h1").settle(okResult());
    await tick();
    expect(fake.calls).toHaveLength(3);
    expect(fake.state.maxInFlight).toBe(2);

    for (const call of fake.calls.slice(1)) call.settle(okResult());
    await tick();
    // 补跑完的继续补，直到全部 5 台都下发过。
    for (const call of fake.calls) {
      if (call.hostId === "h1") continue;
      call.settle(okResult());
    }
    await tick();
    for (const call of fake.calls) call.settle(okResult());
    await tick();
    expect(new Set(fake.calls.map((call) => call.hostId)).size).toBe(5);
  });

  it("多批并存时受全局并发总闸约束", async () => {
    const rows = hosts(6);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec, 3);
    manager.start({ hostIds: rows.slice(0, 3).map((host) => host.id), command: "uptime", concurrency: 3 });
    manager.start({ hostIds: rows.slice(3).map((host) => host.id), command: "uptime", concurrency: 3 });
    await tick();
    expect(fake.calls).toHaveLength(3);
    expect(fake.state.maxInFlight).toBe(3);
  });

  it("失败隔离：一台异常不影响其它台，退出码语义与采集层失败分开", async () => {
    const rows = hosts(3);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    const batch = manager.start({ hostIds: rows.map((host) => host.id), command: "uptime", concurrency: 3 });
    await tick();

    callOf(fake.calls, "h1").settle(okResult(0, "up"));
    callOf(fake.calls, "h2").settle(okResult(2, "", { stderr: "no such file\nmore" }));
    callOf(fake.calls, "h3").fail(new Error("注入异常"));
    await tick();

    const summary = manager.list()[0]!;
    expect(summary.id).toBe(batch.id);
    expect(summary.status).toBe("finished");
    expect(summary.hosts.map((host) => host.status)).toEqual(["success", "failed", "error"]);
    expect(summary.hosts[1]!.exitCode).toBe(2);
    expect(summary.hosts[1]!.error).toContain("退出码 2");
    expect(summary.hosts[1]!.error).toContain("no such file");
    expect(summary.hosts[2]!.error).toContain("注入异常");
    expect(summary.totals).toMatchObject({ total: 3, success: 1, failed: 1, error: 1, done: 3 });
  });

  it("取消：排队项转未执行、在途项中断，且不再启动新的主机", async () => {
    const rows = hosts(4);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    const batch = manager.start({ hostIds: rows.map((host) => host.id), command: "sleep 30", concurrency: 2 });
    await tick();
    expect(fake.calls).toHaveLength(2);

    const cancelled = manager.cancel(batch.id);
    expect(cancelled.status).toBe("cancelled");
    await tick();

    // 在途两台被 abort → exec 以 stopped 收尾 → 标「已取消」；排队两台标「未执行」。
    const summary = manager.list()[0]!;
    expect(summary.hosts.map((host) => host.status)).toEqual(["canceled", "canceled", "not-run", "not-run"]);
    expect(summary.hosts[2]!.error).toContain("未执行");
    expect(fake.calls).toHaveLength(2);
    expect(summary.status).toBe("cancelled");
  });

  it("超时：映射成 error + failure=timeout，已收到的部分输出保留", async () => {
    const rows = hosts(1);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    manager.start({ hostIds: ["h1"], command: "sleep 999", timeoutMs: 1_500, concurrency: 1 });
    await tick();

    callOf(fake.calls, "h1").settle({ ok: false, failure: "timeout", message: "采集命令超时（2 秒内没有完成）", stdout: "半截输出", stderr: "", exitCode: null });
    await tick();

    const row = manager.list()[0]!.hosts[0]!;
    expect(row.status).toBe("error");
    expect(row.failure).toBe("timeout");
    expect(row.error).toContain("超时");
    // 超时预算原样下发给 exec（含放宽到 600 秒的上限，triage 的 120 秒默认不受影响）。
    expect(fake.calls[0]!.options.timeoutMs).toBe(1_500);
    expect(fake.calls[0]!.options.timeoutCapMs).toBe(600_000);

    const detail = manager.detail(manager.list()[0]!.id, "h1");
    expect(detail.stdout).toBe("半截输出");
  });

  it("输出截尾：exec 报 truncated 时行上带 truncated，列表帧只带 ≤120 字首行预览而不带完整正文", async () => {
    const rows = hosts(1);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    manager.start({ hostIds: ["h1"], command: "cat big.log" });
    await tick();
    const longStdout = `首行摘要\n${"x".repeat(200)}尾部片段`;
    callOf(fake.calls, "h1").settle(okResult(0, longStdout, { truncated: true, stderr: "warn" }));
    await tick();

    const row = manager.list()[0]!.hosts[0]!;
    expect(row.truncated).toBe(true);
    expect(row.stdoutChars).toBe(longStdout.length);
    expect(row.stderrChars).toBe("warn".length);
    expect(row.preview).toBe("首行摘要");
    // 列表帧不带完整输出正文（有界），正文只经 detail 取。
    expect(JSON.stringify(manager.list()[0])).not.toContain("尾部片段");
    expect(manager.detail(manager.list()[0]!.id, "h1").stdout).toBe(longStdout);
  });

  it("危险命令：未确认时拒绝，并在错误里列出主机数与主机名；确认后才执行", async () => {
    const rows = hosts(3);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);

    expect(() => manager.start({ hostIds: rows.map((host) => host.id), command: "sudo rm -rf /" })).toThrow(/危险操作/);
    expect(() => manager.start({ hostIds: rows.map((host) => host.id), command: "sudo rm -rf /" })).toThrow(/3 台主机/);
    expect(() => manager.start({ hostIds: rows.map((host) => host.id), command: "sudo rm -rf /" })).toThrow(/主机1、主机2、主机3/);
    expect(manager.list()).toHaveLength(0);

    manager.start({ hostIds: rows.map((host) => host.id), command: "sudo rm -rf /", confirmDangerous: true });
    await tick();
    expect(fake.calls).toHaveLength(3);
  });

  it("主机校验：空选择/未知主机/超上限都拒绝，分组展开成快照", async () => {
    const rows = hosts(3);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);

    expect(() => manager.start({ command: "uptime" })).toThrow(/至少选择一台主机/);
    expect(() => manager.start({ hostIds: ["nope"], command: "uptime" })).toThrow(/主机不存在/);
    expect(() => manager.start({ groupIds: ["nope"], command: "uptime" })).toThrow(/分组不存在/);
    expect(() => manager.start({ groupIds: ["g2"], command: "uptime" })).toThrow(/分组里没有主机/);
    expect(() => manager.start({ hostIds: Array.from({ length: SSH_BATCH_MAX_HOSTS + 1 }, (_, index) => `h${index}`), command: "uptime" })).toThrow(/单批最多/);

    // 分组 g1 里有 h1/h2（并发 1：先只下发第一台）。
    const batch = manager.start({ groupIds: ["g1"], command: "uptime", concurrency: 1 });
    expect(batch.hosts.map((host) => host.hostName)).toEqual(["主机1", "主机2"]);
    await tick();
    expect(fake.calls.map((call) => call.hostId)).toEqual(["h1"]);
    callOf(fake.calls, "h1").settle(okResult());
    await tick();
    expect(fake.calls.map((call) => call.hostId).sort()).toEqual(["h1", "h2"]);
  });

  it("排队期间主机端点被改：不连新地址，如实报端点已变更", async () => {
    const rows = hosts(2);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    manager.start({ hostIds: ["h1", "h2"], command: "uptime", concurrency: 1 });
    await tick();
    // 第一台在跑，第二台还在排队时改掉它的地址。
    rows[1] = { ...rows[1]!, host: "10.9.9.9" };
    callOf(fake.calls, "h1").settle(okResult());
    await tick();

    const row = manager.list()[0]!.hosts.find((host) => host.hostId === "h2")!;
    expect(row.status).toBe("error");
    expect(row.failure).toBe("endpoint-changed");
    expect(fake.calls.some((call) => call.hostId === "h2")).toBe(false);
  });

  it("clear 只允许删已结束的批次", async () => {
    const rows = hosts(1);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    const batch = manager.start({ hostIds: ["h1"], command: "uptime" });
    await tick();
    expect(() => manager.clear(batch.id)).toThrow(/先取消/);
    callOf(fake.calls, "h1").settle(okResult());
    await tick();
    manager.clear(batch.id);
    expect(manager.list()).toHaveLength(0);
    expect(() => manager.detail(batch.id)).toThrow(/不存在/);
  });

  it("awaitBatch 在批次收尾时被唤醒（不靠轮询）", async () => {
    const rows = hosts(1);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    const batch = manager.start({ hostIds: ["h1"], command: "uptime" });
    const waited = manager.awaitBatch(batch.id, 5_000);
    await tick();
    callOf(fake.calls, "h1").settle(okResult(0, "done"));
    const summary = await waited;
    expect(summary?.status).toBe("finished");
    expect(summary?.hosts[0]?.status).toBe("success");
  });

  it("批次保留上限按最旧已结束批次裁剪", async () => {
    const rows = hosts(1);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    const ids: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const batch = manager.start({ hostIds: ["h1"], command: `echo ${index}` });
      ids.push(batch.id);
      await tick();
      const call = fake.calls[fake.calls.length - 1]!;
      call.settle(okResult());
      await tick();
    }
    const kept = manager.list();
    expect(kept.length).toBeLessThanOrEqual(10);
    // 最新的那条一定还在。
    expect(kept[0]!.id).toBe(ids[ids.length - 1]);
  });

  it("自动信任指纹开关透传给 exec（缺省不传）", async () => {
    const rows = hosts(1);
    const fake = controllableExec(rows);
    const store: Pick<SshHostStore, "get" | "list" | "listGroups"> = {
      get: (id: string) => (id === "h1" ? stored(rows[0]!) : undefined),
      list: () => rows.map((host) => ({ ...host, hasPassword: true })),
      listGroups: () => []
    };
    let allow = false;
    const manager = new SshBatchManager({ hostStore: store, exec: fake.exec, allowUnknownFingerprint: () => allow });
    manager.start({ hostIds: ["h1"], command: "uptime" });
    await tick();
    expect(fake.calls[0]!.options.allowUnknownFingerprint).toBeUndefined();
    callOf(fake.calls, "h1").settle(okResult());
    await tick();

    allow = true;
    manager.start({ hostIds: ["h1"], command: "uptime" });
    await tick();
    expect(fake.calls[1]!.options.allowUnknownFingerprint).toBe(true);
    callOf(fake.calls, "h1").settle(okResult());
  });
});

describe("detectDangerousCommands", () => {
  it("命中会伤系统的命令", () => {
    expect(detectDangerousCommands("rm -rf /")).toHaveLength(1);
    expect(detectDangerousCommands("sudo rm -rf /*")).toHaveLength(1);
    expect(detectDangerousCommands("rm -rf /usr")).toHaveLength(1);
    expect(detectDangerousCommands("cd /tmp && rm -rf ~/")).toHaveLength(1);
    expect(detectDangerousCommands("mkfs.ext4 /dev/sda1")).toHaveLength(1);
    expect(detectDangerousCommands("dd if=/dev/zero of=/dev/sda bs=1M")).toHaveLength(1);
    expect(detectDangerousCommands("shutdown -h now")).toHaveLength(1);
    expect(detectDangerousCommands("reboot")).toHaveLength(1);
    expect(detectDangerousCommands("systemctl restart nginx")).toHaveLength(1);
    expect(detectDangerousCommands("systemctl stop firewalld")).toHaveLength(1);
    expect(detectDangerousCommands("killall5")).toHaveLength(1);
    expect(detectDangerousCommands("init 0")).toHaveLength(1);
    // 绝对路径、带参包装与 sh/bash -c 子命令绕过防护
    expect(detectDangerousCommands("/bin/rm -rf /")).toHaveLength(1);
    expect(detectDangerousCommands("sudo -u root rm -rf /etc")).toHaveLength(1);
    expect(detectDangerousCommands('bash -c "rm -rf /"')).toHaveLength(1);
    expect(detectDangerousCommands("sudo -n -u root sh -c 'reboot'")).toHaveLength(1);
  });

  it("不误伤普通运维命令", () => {
    expect(detectDangerousCommands("uptime && df -h /")).toEqual([]);
    expect(detectDangerousCommands("rm -rf ./dist")).toEqual([]);
    expect(detectDangerousCommands("rm -rf /var/log/nginx/*")).toEqual([]);
    expect(detectDangerousCommands("rm -f /tmp/report.txt")).toEqual([]);
    expect(detectDangerousCommands("systemctl status nginx")).toEqual([]);
    expect(detectDangerousCommands("systemctl restart nginx.service --dry-run")).not.toEqual([]); // 仍是重启（dry-run 只是附注）
    expect(detectDangerousCommands("journalctl -p err -n 50")).toEqual([]);
    expect(detectDangerousCommands("docker compose up -d")).toEqual([]);
  });
});

describe("SshBatch metadata & output diff grouping", () => {
  it("记录 source（manual/ai）、单行 preview 与短指纹 outputHash，并按指纹自动归类", async () => {
    const rows = hosts(3);
    const fake = controllableExec(rows);
    const { manager } = managerFor(rows, fake.exec);
    const manualBatch = manager.start({ hostIds: ["h1"], command: "uptime" });
    expect(manualBatch.source).toBe("manual");
    await tick();
    callOf(fake.calls, "h1").settle(okResult(0, "up 10 days\nsecond line"));
    await tick();

    const aiBatch = manager.start({ hostIds: ["h1", "h2", "h3"], command: "nginx -v", source: "ai" });
    expect(aiBatch.source).toBe("ai");
    await tick();
    fake.calls.filter((call) => call.command === "nginx -v").forEach((call) => {
      if (call.hostId === "h3") {
        call.settle(okResult(3, "inactive", { stderr: "nginx dead" }));
      } else {
        call.settle(okResult(0, "nginx/1.26.2\nactive"));
      }
    });
    await tick();

    const settled = manager.detail(aiBatch.id).summary;
    const h1 = settled.hosts.find((row) => row.hostId === "h1")!;
    const h2 = settled.hosts.find((row) => row.hostId === "h2")!;
    const h3 = settled.hosts.find((row) => row.hostId === "h3")!;
    expect(h1.preview).toBe("nginx/1.26.2");
    expect(h1.outputHash).toBeDefined();
    expect(h1.outputHash).toBe(h2.outputHash);
    expect(h3.outputHash).not.toBe(h1.outputHash);

    const groups = groupBatchHostRows(settled.hosts);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.isProblem).toBe(true);
    expect(groups[0]!.rows.map((row) => row.hostId)).toEqual(["h3"]);
    expect(groups[1]!.isProblem).toBe(false);
    expect(groups[1]!.rows.map((row) => row.hostId)).toEqual(["h1", "h2"]);
  });
});
