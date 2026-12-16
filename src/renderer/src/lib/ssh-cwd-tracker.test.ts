import { describe, expect, it } from "vitest";
import { createSshCwdTracker, quotePosixShellArg, resolveRemotePath } from "./ssh-cwd-tracker";

describe("resolveRemotePath & quotePosixShellArg", () => {
  it("normalizes absolute, home-relative, and relative POSIX paths", () => {
    expect(resolveRemotePath("/var/log/../etc/")).toBe("/var/etc");
    expect(resolveRemotePath("///opt//app/.")).toBe("/opt/app");
    expect(resolveRemotePath("~", undefined, "/home/pi")).toBe("/home/pi");
    expect(resolveRemotePath("~/app/../docs", undefined, "/home/pi")).toBe("/home/pi/docs");
    expect(resolveRemotePath("sub/dir", "/var/www")).toBe("/var/www/sub/dir");
    expect(resolveRemotePath("../nginx", "/var/log/app")).toBe("/var/log/nginx");
    expect(resolveRemotePath("logs", "~/app")).toBe("~/app/logs");
    expect(resolveRemotePath("..", "~/app")).toBe("~");
  });

  it("quotes POSIX shell arguments safely without over-quoting plain paths", () => {
    expect(quotePosixShellArg("/var/log/nginx")).toBe("/var/log/nginx");
    expect(quotePosixShellArg("/home/pi/my app")).toBe("'/home/pi/my app'");
    expect(quotePosixShellArg("/tmp/it's$here")).toBe("'/tmp/it'\\''s$here'");
  });
});

describe("createSshCwdTracker", () => {
  it("detects pwd output with force=true even if already at the same path", () => {
    const tracker = createSshCwdTracker();
    expect(tracker.feed("ubuntu@vm:/var/log$ ")).toEqual({ path: "/var/log", source: "prompt", force: false });
    // 同目录下再次敲 pwd：虽然终端路径未变，仍返回 force=true 以便把手动切走的 SFTP 拉回
    expect(tracker.feed("pwd\r\n/var/log\r\nubuntu@vm:/var/log$ ")).toEqual({
      path: "/var/log",
      source: "pwd",
      force: true
    });
  });

  it("handles pwd with flags, chained commands, backspace edits, and chunk splitting", () => {
    const tracker = createSshCwdTracker();
    expect(tracker.feed("root@box:~# pwx\b \bd -P\r\n")).toBeUndefined();
    expect(tracker.feed("/opt/service/current\r\nroot@box:~# ")).toEqual({
      path: "/opt/service/current",
      source: "pwd",
      force: true
    });

    expect(tracker.feed("cd /etc/nginx && pwd\r\n/etc/nginx\r\nroot@box:/etc/nginx# ")).toEqual({
      path: "/etc/nginx",
      source: "pwd",
      force: true
    });
  });

  it("tracks prompt path changes for Ubuntu/macOS/bracketed prompts and ignores basename-only CentOS prompts", () => {
    const tracker = createSshCwdTracker();
    expect(tracker.feed("ubuntu@vm:~/projects$ ")).toEqual({ path: "~/projects", source: "prompt", force: false });
    // 同一提示符重复回车不重复触发
    expect(tracker.feed("\r\nubuntu@vm:~/projects$ ")).toBeUndefined();
    // 目录切换
    expect(tracker.feed("cd /etc\r\nubuntu@vm:/etc$ ")).toEqual({ path: "/etc", source: "prompt", force: false });
    // CentOS 基名提示符不误判为根目录下的相对名
    const centos = createSshCwdTracker();
    expect(centos.feed("[root@iZbp1 nginx]# ")).toBeUndefined();
    expect(centos.feed("\r\n[root@iZbp1 /var/log]# ")).toEqual({ path: "/var/log", source: "prompt", force: false });
  });

  it("tracks simple cd commands on CentOS basename prompts and ignores failed cd", () => {
    const tracker = createSshCwdTracker();
    expect(tracker.feed("[root@vm ~]# ")).toEqual({ path: "~", source: "prompt", force: false });
    expect(tracker.feed("cd /var/log/nginx\r\n[root@vm nginx]# ")).toEqual({
      path: "/var/log/nginx",
      source: "cd",
      force: false
    });
    expect(tracker.feed("cd ..\r\n[root@vm log]# ")).toEqual({
      path: "/var/log",
      source: "cd",
      force: false
    });
    // 失败的 cd 有报错输出：必须忽略，保持原路径
    expect(tracker.feed("cd /nope\r\n-bash: cd: /nope: No such file or directory\r\n[root@vm log]# ")).toBeUndefined();
    expect(tracker.current()).toBe("/var/log");
  });

  it("extracts OSC 7 (URL-encoded) and OSC 9;9 sequences even across chunks", () => {
    const tracker = createSshCwdTracker();
    expect(tracker.feed("\x1b]7;file://myhost/opt/my%20")).toBeUndefined();
    expect(tracker.feed("project\x07user@vm$ ")).toEqual({
      path: "/opt/my project",
      source: "osc",
      force: false
    });
    expect(tracker.feed("\x1b]9;9;/srv/data\x1b\\")).toEqual({
      path: "/srv/data",
      source: "osc",
      force: false
    });
  });

  it("does not false-trigger on ls / echo / cat outputs starting with slash", () => {
    const tracker = createSshCwdTracker();
    tracker.feed("root@vm:/home/pi# ");
    expect(tracker.feed("echo /etc/passwd\r\n/etc/passwd\r\nroot@vm:/home/pi# ")).toBeUndefined();
    expect(tracker.feed("cat /var/log/a.log\r\n/some/path/in/log\r\nroot@vm:/home/pi# ")).toBeUndefined();
    expect(tracker.current()).toBe("/home/pi");
  });
});
