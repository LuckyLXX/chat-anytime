import { describe, expect, it } from "vitest";
import {
  createShellNormalizeExtension,
  normalizeShellCommand,
  rewriteNulRedirections
} from "./runtime-shell-normalize.js";

describe("rewriteNulRedirections", () => {
  it("rewrites bare nul redirection targets to the device path", () => {
    expect(rewriteNulRedirections("git log 2>nul", "/dev/null")).toBe("git log 2>/dev/null");
    expect(rewriteNulRedirections("dir >nul", "/dev/null")).toBe("dir >/dev/null");
    expect(rewriteNulRedirections("dir > nul", "/dev/null")).toBe("dir > /dev/null");
    expect(rewriteNulRedirections("dir 2>>nul", "/dev/null")).toBe("dir 2>>/dev/null");
    expect(rewriteNulRedirections("dir &>nul", "/dev/null")).toBe("dir &>/dev/null");
    expect(rewriteNulRedirections("dir 1>nul", "/dev/null")).toBe("dir 1>/dev/null");
  });

  it("is case-insensitive and keeps the tail of the command intact", () => {
    expect(rewriteNulRedirections("git log 2>NUL && echo ok", "/dev/null")).toBe("git log 2>/dev/null && echo ok");
    expect(rewriteNulRedirections("dir >nul 2>&1", "/dev/null")).toBe("dir >/dev/null 2>&1");
    expect(rewriteNulRedirections("( cd /d X 2>nul )", "/dev/null")).toBe("( cd /d X 2>/dev/null )");
  });

  it("leaves longer file names that merely start with nul alone", () => {
    expect(rewriteNulRedirections("cat >nul.txt", "/dev/null")).toBe("cat >nul.txt");
    expect(rewriteNulRedirections("cat >nul.log", "/dev/null")).toBe("cat >nul.log");
    expect(rewriteNulRedirections("cat >nulls", "/dev/null")).toBe("cat >nulls");
    expect(rewriteNulRedirections("cat >nul_backup", "/dev/null")).toBe("cat >nul_backup");
    expect(rewriteNulRedirections("cat >nul\\x.txt", "/dev/null")).toBe("cat >nul\\x.txt");
  });

  it("does not touch text inside quotes", () => {
    expect(rewriteNulRedirections('echo "2>nul"', "/dev/null")).toBe('echo "2>nul"');
    expect(rewriteNulRedirections("echo 'a > nul b'", "/dev/null")).toBe("echo 'a > nul b'");
    // 引号外照常改写。
    expect(rewriteNulRedirections('echo "ok" 2>nul', "/dev/null")).toBe('echo "ok" 2>/dev/null');
    // 引号未闭合时后续都算内容，宁可漏改也不改坏。
    expect(rewriteNulRedirections('echo "unclosed 2>nul', "/dev/null")).toBe('echo "unclosed 2>nul');
  });

  it("keeps already-correct redirections untouched", () => {
    expect(rewriteNulRedirections("git log 2>/dev/null", "/dev/null")).toBe("git log 2>/dev/null");
    expect(rewriteNulRedirections("git log 2>&1", "/dev/null")).toBe("git log 2>&1");
    expect(rewriteNulRedirections("git log", "/dev/null")).toBe("git log");
  });
});

describe("normalizeShellCommand", () => {
  it("uses /dev/null for bash on Windows", () => {
    expect(normalizeShellCommand("bash", "git status 2>nul", "win32")).toBe("git status 2>/dev/null");
  });

  it("uses $null for PowerShell on Windows", () => {
    expect(normalizeShellCommand("powershell", "Get-ChildItem 2>nul", "win32")).toBe("Get-ChildItem 2>$null");
    expect(normalizeShellCommand("powershell", "cmd >nul", "win32")).toBe("cmd >$null");
  });

  it("does nothing off Windows", () => {
    expect(normalizeShellCommand("bash", "git status 2>nul", "linux")).toBe("git status 2>nul");
    expect(normalizeShellCommand("bash", "git status 2>nul", "darwin")).toBe("git status 2>nul");
  });

  it("does nothing for tools that do not run a local shell", () => {
    // ssh_exec 跑在远端 Linux，write 写文件：都不是本机 Git Bash 的重定向。
    expect(normalizeShellCommand("ssh_exec", "systemctl status x 2>nul", "win32")).toBe("systemctl status x 2>nul");
    expect(normalizeShellCommand("write", "2>nul", "win32")).toBe("2>nul");
  });
});

interface FakePi {
  handlers: Map<string, ((event: unknown) => unknown)[]>;
  on(event: string, handler: (event: unknown) => unknown): void;
}

function bindExtension(platform: NodeJS.Platform): FakePi {
  const pi: FakePi = {
    handlers: new Map(),
    on(event, handler) {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
    }
  };
  const extension = createShellNormalizeExtension({ platform });
  (extension as unknown as { factory: (api: FakePi) => void }).factory(pi);
  return pi;
}

describe("createShellNormalizeExtension", () => {
  it("rewrites the command in place on the tool_call event", async () => {
    const pi = bindExtension("win32");
    const handler = pi.handlers.get("tool_call")?.[0];
    expect(handler).toBeTypeOf("function");

    const input: Record<string, unknown> = { command: "git log 2>nul" };
    const result = await handler?.({ toolName: "bash", toolCallId: "t1", input });

    // 不阻断执行：返回 undefined，靠改写 input 纠正。
    expect(result).toBeUndefined();
    expect(input.command).toBe("git log 2>/dev/null");
  });

  it("leaves other tools and non-Windows platforms alone", async () => {
    const winPi = bindExtension("win32");
    const winHandler = winPi.handlers.get("tool_call")?.[0];
    const sshInput: Record<string, unknown> = { command: "systemctl status x 2>nul" };
    await winHandler?.({ toolName: "ssh_exec", toolCallId: "t2", input: sshInput });
    expect(sshInput.command).toBe("systemctl status x 2>nul");

    const linuxPi = bindExtension("linux");
    const linuxHandler = linuxPi.handlers.get("tool_call")?.[0];
    const bashInput: Record<string, unknown> = { command: "git log 2>nul" };
    await linuxHandler?.({ toolName: "bash", toolCallId: "t3", input: bashInput });
    expect(bashInput.command).toBe("git log 2>nul");
  });

  it("ignores calls without a string command", () => {
    const pi = bindExtension("win32");
    const handler = pi.handlers.get("tool_call")?.[0];
    expect(() => handler?.({ toolName: "bash", toolCallId: "t4", input: undefined })).not.toThrow();
    expect(() => handler?.({ toolName: "bash", toolCallId: "t5", input: { command: 42 } })).not.toThrow();
  });
});
