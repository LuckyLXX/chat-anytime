import { mkdtemp, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runVerifyCommand, truncateVerifyOutput, VERIFY_OUTPUT_CAP } from "./todo-verify.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pi-desktop-verify-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("runVerifyCommand", () => {
  it("runs in the workspace and captures stdout on success", { timeout: 30_000 }, async () => {
    const cwd = await makeDirectory();
    const result = await runVerifyCommand("node -e \"console.log('verify-ok')\"", { cwd });

    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.aborted).toBe(false);
    expect(result.output).toContain("verify-ok");
  });

  it("reports a non-zero exit with stderr and the exit code", { timeout: 30_000 }, async () => {
    const cwd = await makeDirectory();
    const result = await runVerifyCommand("node -e \"process.stderr.write('boom'); process.exit(3)\"", { cwd });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(3);
    expect(result.output).toContain("boom");
    expect(result.output.length).toBeGreaterThan(0);
  });

  it("kills the command when the timeout elapses", { timeout: 30_000 }, async () => {
    const cwd = await makeDirectory();
    const startedAt = Date.now();
    const result = await runVerifyCommand("node -e \"setTimeout(() => {}, 5000)\"", { cwd, timeoutMs: 300 });

    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(4_000);
  });

  it("kills the command when the abort signal fires", { timeout: 30_000 }, async () => {
    const cwd = await makeDirectory();
    const controller = new AbortController();
    const pending = runVerifyCommand("node -e \"setTimeout(() => {}, 5000)\"", { cwd, signal: controller.signal });

    setTimeout(() => controller.abort(), 150);
    const result = await pending;

    expect(result.ok).toBe(false);
    expect(result.aborted).toBe(true);
    expect(result.timedOut).toBe(false);
  });

  it("resolves immediately when the signal is already aborted", { timeout: 30_000 }, async () => {
    const cwd = await makeDirectory();
    const controller = new AbortController();
    controller.abort();
    const result = await runVerifyCommand("echo never", { cwd, signal: controller.signal });

    expect(result.ok).toBe(false);
    expect(result.aborted).toBe(true);
  });

  it("truncates output but keeps the tail", { timeout: 30_000 }, async () => {
    const cwd = await makeDirectory();
    const result = await runVerifyCommand("node -e \"process.stdout.write('x'.repeat(9000) + 'THE-END')\"", { cwd });

    expect(result.ok).toBe(true);
    expect(result.output).toContain("THE-END");
    expect(result.output).toContain("输出已截断");
    expect(result.output.length).toBeLessThan(VERIFY_OUTPUT_CAP + 100);
  });

  it("uses the requested working directory", { timeout: 30_000 }, async () => {
    const cwd = await makeDirectory();
    const result = await runVerifyCommand("node -e \"require('fs').writeFileSync('verify-cwd-probe.txt', '1')\"", { cwd });

    expect(result.ok).toBe(true);
    expect(existsSync(join(cwd, "verify-cwd-probe.txt"))).toBe(true);
  });

  it.runIf(process.platform === "win32")(
    "does not leave a nul file behind for cmd-style stderr redirection",
    { timeout: 30_000 },
    async () => {
      const cwd = await makeDirectory();
      // 先钉住「这条通路真的跑在 Git Bash 上」：沿用系统 shell 时 `2>nul` 本来就
      // 不会建文件，那样下面的断言会假绿。
      const posixOnly = await runVerifyCommand("test -d . && echo posix-ok", { cwd });
      expect(posixOnly.output).toContain("posix-ok");

      // 模型写 verify 时常带 cmd 方言：Git Bash 下 `2>nul` 会在工作区根部建 nul。
      // 验收命令与内建 bash 同源，必须同样归一化。
      const result = await runVerifyCommand("node -e \"process.exit(0)\" 2>nul", { cwd });

      expect(result.ok).toBe(true);
      // 直接 stat 'nul' 在 Windows 上可能命中 NUL 设备，看目录项才准。
      const entries = await readdir(cwd);
      expect(entries.map((entry) => entry.toLowerCase())).not.toContain("nul");
    }
  );

  it.runIf(process.platform === "win32")(
    "handles long multi-line commands via env transport without truncation",
    { timeout: 30_000 },
    async () => {
      const cwd = await makeDirectory();
      // Pi 1.8+ 在 Windows Git Bash 下改走 PI_BASH_COMMAND 环境变量传输，修复 >8KB
      // 与换行分隔无空格命令静默截断的问题；这里钉住 todo-verify 完整走通 env 路径。
      const payload = "a".repeat(9_000);
      const result = await runVerifyCommand(`X=${payload}\necho "len:\${#X}"`, { cwd });

      expect(result.ok).toBe(true);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("len:9000");
    }
  );

  it("fails cleanly for a missing or empty workspace", async () => {
    const missing = await runVerifyCommand("echo hi", { cwd: join(tmpdir(), "pi-desktop-missing-workspace") });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain("工作目录不存在");

    const empty = await runVerifyCommand("echo hi", { cwd: "   " });
    expect(empty.ok).toBe(false);
    expect(empty.output).toContain("没有工作区");
  });
});

describe("truncateVerifyOutput", () => {
  it("returns short output untouched and marks long output", () => {
    expect(truncateVerifyOutput("short")).toBe("short");
    const long = "a".repeat(VERIFY_OUTPUT_CAP + 50);
    const truncated = truncateVerifyOutput(long);
    expect(truncated).toContain("输出已截断");
    expect(truncated.endsWith("a".repeat(50))).toBe(true);
    expect(truncated.length).toBeLessThan(VERIFY_OUTPUT_CAP + 100);
  });
});
