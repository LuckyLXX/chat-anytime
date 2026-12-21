import { afterEach, describe, expect, it, vi } from "vitest";

// 内建工具工厂以可控假件替换：包装逻辑（信号桥接 / 错误改写 / kill 定位）
// 是被测对象，真实 shell 执行链不在单元测试范围。
const harness = vi.hoisted(() => {
  interface FakeResult {
    content: Array<{ type: "text"; text: string }>;
  }
  type Behavior = (toolCallId: string, signal: AbortSignal | undefined, params: unknown) => Promise<FakeResult>;
  const behaviors = new Map<string, Behavior>();
  const calls: Array<{ name: string; toolCallId: string; params: unknown; signal: AbortSignal | undefined }> = [];
  const factoryCalls: Array<{ name: string; cwd: string; options: unknown }> = [];
  function fakeDefinition(name: string, cwd: string, options: unknown) {
    factoryCalls.push({ name, cwd, options });
    return {
      name,
      label: name,
      description: `${name} fake description`,
      parameters: { type: "object" },
      execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined): Promise<FakeResult> {
        calls.push({ name, toolCallId, params, signal });
        const behavior = behaviors.get(name);
        if (!behavior) return Promise.resolve({ content: [{ type: "text", text: "ok" }] });
        return behavior(toolCallId, signal, params);
      }
    };
  }
  return { behaviors, calls, factoryCalls, fakeDefinition };
});

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createBashToolDefinition: (cwd: string, options?: unknown) => harness.fakeDefinition("bash", cwd, options),
  createPowerShellToolDefinition: (cwd: string) => harness.fakeDefinition("powershell", cwd, undefined)
}));

import {
  appendWindowsBashErrorHint,
  buildKillableShellTools,
  DEFAULT_SHELL_TIMEOUT_SEC,
  findWindowsBashHazard,
  USER_KILL_NOTICE,
  WINDOWS_BASH_ROOT_SCAN_BLOCK_PREFIX
} from "./runtime-shell-kill.js";

afterEach(() => {
  harness.behaviors.clear();
  harness.calls.length = 0;
  harness.factoryCalls.length = 0;
});

/** 等待信号中止后按内建工具的 aborted 路径抛错（前缀输出 + 状态行）。 */
function abortThenThrow(message: string) {
  return (_toolCallId: string, signal: AbortSignal | undefined): Promise<never> => new Promise((_, reject) => {
    if (signal?.aborted) {
      reject(new Error(message));
      return;
    }
    signal?.addEventListener("abort", () => reject(new Error(message)), { once: true });
  });
}

describe("buildKillableShellTools", () => {
  it("生成与内建同名的 bash/powershell 定义并透传工厂选项", () => {
    const tools = buildKillableShellTools({ cwd: "/workspace", commandPrefix: "prefix", shellPath: "/bin/bash" });
    expect(tools.tools.map((tool) => tool.name)).toEqual(["bash", "powershell"]);
    expect(tools.tools.map((tool) => tool.description)).toEqual(["bash fake description", "powershell fake description"]);
    expect(harness.factoryCalls).toEqual([
      { name: "bash", cwd: "/workspace", options: { commandPrefix: "prefix", shellPath: "/bin/bash" } },
      { name: "powershell", cwd: "/workspace", options: undefined }
    ]);
  });

  it("未被终止时直通内建工具的结果，kill 未命中的 id 返回 false", async () => {
    const tools = buildKillableShellTools({ cwd: "/workspace" });
    const result = await tools.tools[0]!.execute("call-1", {}, undefined, undefined, undefined as never);
    expect(result).toEqual({ content: [{ type: "text", text: "ok" }] });
    expect(tools.kill("call-1")).toBe(false);
    expect(tools.kill("never-started")).toBe(false);
  });

  it("用户终止：内层信号中止，Command aborted 状态行改写为终止说明", async () => {
    harness.behaviors.set("bash", abortThenThrow("partial output\n\nCommand aborted"));
    const tools = buildKillableShellTools({ cwd: "/workspace" });
    const outer = new AbortController();
    const pending = tools.tools[0]!.execute("call-1", {}, outer.signal, undefined, undefined as never);
    expect(tools.kill("call-1")).toBe(true);
    const error = await pending.then(() => { throw new Error("应当失败"); }, (cause: unknown) => cause as Error);
    expect(error.message).toContain("partial output");
    expect(error.message).toContain(USER_KILL_NOTICE);
    expect(error.message).not.toContain("Command aborted");
    expect(outer.signal.aborted).toBe(false);
  });

  it("整回合适别中止：错误原样透传，不改写为终止说明", async () => {
    harness.behaviors.set("bash", abortThenThrow("out\n\nCommand aborted"));
    const tools = buildKillableShellTools({ cwd: "/workspace" });
    const outer = new AbortController();
    const pending = tools.tools[0]!.execute("call-1", {}, outer.signal, undefined, undefined as never);
    outer.abort();
    const error = await pending.then(() => { throw new Error("应当失败"); }, (cause: unknown) => cause as Error);
    expect(error.message).toBe("out\n\nCommand aborted");
    expect(tools.kill("call-1")).toBe(false);
  });

  it("调用结束后注销 kill 句柄，重复终止无效", async () => {
    let release: (result: { content: Array<{ type: "text"; text: string }> }) => void = () => undefined;
    harness.behaviors.set("powershell", () => new Promise((resolve) => { release = resolve; }));
    const tools = buildKillableShellTools({ cwd: "/workspace" });
    const pending = tools.tools[1]!.execute("call-1", {}, undefined, undefined, undefined as never);
    expect(tools.kill("call-1")).toBe(true);
    release({ content: [{ type: "text", text: "late" }] });
    await pending;
    expect(tools.kill("call-1")).toBe(false);
  });

  it("未传 timeout 时补默认安全超时，显式传 timeout 时原样透传", async () => {
    const tools = buildKillableShellTools({ cwd: "/workspace", platform: "win32" });
    await tools.tools[0]!.execute("call-bash-default", { command: "echo hi" }, undefined, undefined, undefined as never);
    await tools.tools[0]!.execute("call-bash-custom", { command: "echo hi", timeout: 45 }, undefined, undefined, undefined as never);
    await tools.tools[1]!.execute("call-ps-default", { command: "Write-Host hi" }, undefined, undefined, undefined as never);
    await tools.tools[1]!.execute("call-ps-custom", { command: "Write-Host hi", timeout: 900 }, undefined, undefined, undefined as never);
    expect(harness.calls.map((c) => ({ id: c.toolCallId, params: c.params }))).toEqual([
      { id: "call-bash-default", params: { command: "echo hi", timeout: DEFAULT_SHELL_TIMEOUT_SEC } },
      { id: "call-bash-custom", params: { command: "echo hi", timeout: 45 } },
      { id: "call-ps-default", params: { command: "Write-Host hi", timeout: DEFAULT_SHELL_TIMEOUT_SEC } },
      { id: "call-ps-custom", params: { command: "Write-Host hi", timeout: 900 } }
    ]);
  });

  it("Windows 下拦截高危 Git Bash 根遍历命令且不启动底层进程，非 Windows 不拦截", async () => {
    const winTools = buildKillableShellTools({ cwd: "/workspace", platform: "win32" });
    const incidentCmd = 'cd "D:/Utools插件/PiDesktop"; ls -la .pidesktop/screenshots/ | grep -i "20261204" | head; echo "---"; find / -maxdepth 6 -name "browser-20261204-1622*" 2>/dev/null | head';
    await expect(
      winTools.tools[0]!.execute("call-hazard", { command: incidentCmd }, undefined, undefined, undefined as never)
    ).rejects.toThrow(WINDOWS_BASH_ROOT_SCAN_BLOCK_PREFIX);
    expect(harness.calls).toHaveLength(0);

    const linuxTools = buildKillableShellTools({ cwd: "/workspace", platform: "linux" });
    await linuxTools.tools[0]!.execute("call-linux", { command: "find / -maxdepth 3 -name foo" }, undefined, undefined, undefined as never);
    expect(harness.calls).toHaveLength(1);
  });
});

describe("findWindowsBashHazard", () => {
  it.each([
    'cd "D:/Utools插件/PiDesktop"; ls -la .pidesktop/screenshots/ | grep -i "20261204" | head; echo "---"; find / -maxdepth 6 -name "browser-20261204-1622*" 2>/dev/null | head',
    "find / -name '*.png'",
    'find "/" -maxdepth 4 -name foo',
    "find -L / -name foo",
    "timeout 10 find / -name foo",
    "env LC_ALL=C find / -name foo",
    "bash -c 'find / -name foo'",
    'echo "$(find / -name foo)"',
    "find /proc/registry -maxdepth 3",
    "find /proc/registry64 -name foo",
    "find /proc -name foo",
    "ls -R /proc/registry",
    "grep -r foo /proc/registry32",
    "rg foo /proc/registry",
    "fd browser /",
    "fd browser /proc/registry"
  ])("拦截高危命令：%s", (command) => {
    expect(findWindowsBashHazard(command)).toBeTruthy();
  });

  it.each([
    "find / -path /proc -prune -o -name '*.png' -print",
    "find / -xdev -name foo",
    "find / -maxdepth 1",
    'find . -maxdepth 6 -name "browser-*"',
    'find /d/Utools插件/PiDesktop -name "*.png"',
    'find "$TEMP" -maxdepth 4 -name "browser-*"',
    'echo "avoid find / and /proc/registry"',
    'grep -rn "/proc/registry" src/',
    'rg "find /" src/',
    'git commit -m "block find / and /proc/registry"',
    "echo '$(find / -name foo)'",
    "fd browser / -E /proc",
    "fd browser / -d 1"
  ])("放行安全命令：%s", (command) => {
    expect(findWindowsBashHazard(command)).toBeUndefined();
  });

  it("appends targeted hints for /tmp mismatch, cd /d, and bash-expanded powershell vars", () => {
    const tmpHint = appendWindowsBashErrorHint(
      "gh issue list > /tmp/issues.json && python -c \"open('/tmp/issues.json')\"",
      "Error: ENOENT: no such file or directory, open 'D:\\tmp\\issues.json'"
    );
    expect(tmpHint).toContain(".pidesktop/tmp/");

    const cdHint = appendWindowsBashErrorHint(
      "cd /d D:\\work && ls",
      "/usr/bin/bash: line 1: cd: too many arguments"
    );
    expect(cdHint).toContain("不支持 CMD 的 /d");

    const psHint = appendWindowsBashErrorHint(
      "powershell -Command \"$p = 1; if ($p) { 'ok' }\"",
      "ParserError: if ()"
    );
    expect(psHint).toContain("提前把 PowerShell 的 $变量 展开为空");

    expect(appendWindowsBashErrorHint("npm test", "AssertionError: 1 !== 2")).toBe("AssertionError: 1 !== 2");
  });
});
