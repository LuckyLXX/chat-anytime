import { describe, expect, it } from "vitest";
import type { SshAutomationRequest, SshAutomationResult } from "../shared/protocol.js";
import { buildSshTools, dataFromLiteral, TRANSFER_OUTER_TIMEOUT_MS } from "./runtime-ssh.js";

function createHarness(options: { enabled?: boolean; allowPassword?: boolean; result?: SshAutomationResult } = {}) {
  const requests: Array<{ request: SshAutomationRequest; timeoutMs: number | undefined }> = [];
  const tools = buildSshTools({
    request: async (request, timeoutMs) => {
      requests.push({ request, timeoutMs });
      return options.result ?? { ok: true, data: { kind: "write", written: 1 } };
    },
    enabled: () => options.enabled !== false,
    // 缺省不注入 = 当作关闭（与真装配相反的方向，所以专门注入一个 true 的夹具）。
    ...(options.allowPassword === true ? { allowPassword: () => true } : {}),
    resolveUploadFile: (relativePath) => {
      if (relativePath.startsWith("/") || relativePath.includes("..")) throw new Error(`上传文件必须位于当前工作区内：${relativePath}`);
      return `/ws/${relativePath}`;
    },
    downloadDir: () => "/ws/.pidesktop/downloads",
    relativeDownloadPath: (absolutePath) => absolutePath.replace(/^\/ws\//u, "")
  });
  return { tools, requests };
}

function toolByName(tools: ReturnType<typeof buildSshTools>, name: string) {
  const tool = tools.find((item) => item.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
}

describe("buildSshTools", () => {
  it("exposes the ten slimmed ssh_* tools with stable names", () => {
    const { tools } = createHarness();
    expect(tools.map((tool) => tool.name)).toEqual([
      "ssh_hosts",
      "ssh_connect",
      "ssh_exec",
      "ssh_write",
      "ssh_read",
      "ssh_close",
      "ssh_upload",
      "ssh_download",
      "ssh_batch",
      "ssh_manage"
    ]);
  });

  it("honors the live master switch on every tool", async () => {
    const { tools } = createHarness({ enabled: false });
    const payloads: Record<string, unknown> = {
      ssh_hosts: {},
      ssh_connect: { host: "prod" },
      ssh_exec: { command: "uptime" },
      ssh_write: { data: "y" },
      ssh_read: {},
      ssh_close: {},
      ssh_upload: { localPath: "a.txt", remoteDir: "/root" },
      ssh_download: { remotePath: "/root/a.txt" },
      ssh_batch: { action: "status", batchId: "batch-1" },
      ssh_manage: { action: "host_delete", host: "prod" }
    };
    for (const tool of tools) {
      await expect(tool.execute("id", payloads[tool.name] as never, undefined, undefined, undefined as never)).rejects.toThrow("已在设置中停用");
    }
  });

  it("connects by host name and keeps the request unchanged when no password is given", async () => {
    const { tools, requests } = createHarness({ result: { ok: true, data: { kind: "connect", connection: { terminalId: "ssh-1", hostId: "h1", hostName: "prod", host: "10.0.0.8", username: "root" } } } });
    const tool = toolByName(tools, "ssh_connect");
    const result = await tool.execute("id", { host: " prod " }, undefined, undefined, undefined as never);
    // 没给密码：请求形状与历史一致（不多带空字段——主进程按 undefined 走密码卡路径）。
    expect(requests).toEqual([{ request: { op: "connect", host: "prod" }, timeoutMs: undefined }]);
    expect(JSON.stringify(result)).toContain("已连接 prod");
  });

  // AI 输密码的门禁：开关关闭（缺省）时**必须立刻报错并指向设置**，不能静默降级成
  // 「弹卡等用户」——那样模型会以为自己正在用给定密码连接，实际上只是干挂 90 秒。
  it("rejects an AI-supplied password while the switch is off, before any RPC", async () => {
    const { tools, requests } = createHarness();
    const tool = toolByName(tools, "ssh_connect");
    await expect(tool.execute("id", { host: "prod", password: "s3cret" }, undefined, undefined, undefined as never))
      .rejects.toThrow(/允许 AI 输入密码/u);
    expect(requests).toHaveLength(0);
  });

  it("forwards the password and remember flag once the switch is on, without echoing it", async () => {
    const { tools, requests } = createHarness({
      allowPassword: true,
      result: { ok: true, data: { kind: "connect", connection: { terminalId: "ssh-1", hostId: "h1", hostName: "prod", host: "10.0.0.8", username: "root" } } }
    });
    const tool = toolByName(tools, "ssh_connect");
    const result = await tool.execute("id", { host: "prod", password: "s3cret", rememberPassword: true }, undefined, undefined, undefined as never);
    expect(requests).toEqual([{ request: { op: "connect", host: "prod", password: "s3cret", rememberPassword: true }, timeoutMs: undefined }]);
    const text = JSON.stringify(result);
    // 回执不能把密码再写一遍（它已经在工具参数里了，再复述只是多一份泄漏面）。
    expect(text).not.toContain("s3cret");
    expect(text).toContain("记住密码");
  });

  it("refuses rememberPassword without a password", async () => {
    const { tools, requests } = createHarness({ allowPassword: true });
    const tool = toolByName(tools, "ssh_connect");
    await expect(tool.execute("id", { host: "prod", rememberPassword: true }, undefined, undefined, undefined as never))
      .rejects.toThrow("需要与 password 一起使用");
    expect(requests).toHaveLength(0);
  });

  it("rejects empty exec commands before any RPC", async () => {
    const { tools, requests } = createHarness();
    const tool = toolByName(tools, "ssh_exec");
    await expect(tool.execute("id", { command: "   " }, undefined, undefined, undefined as never)).rejects.toThrow("请提供要执行的命令");
    expect(requests).toHaveLength(0);
  });

  it("forwards exec with the timeout translated to milliseconds", async () => {
    const { tools, requests } = createHarness({
      result: { ok: true, data: { kind: "exec", output: "ok", exitCode: 0 } }
    });
    const tool = toolByName(tools, "ssh_exec");
    const result = await tool.execute("id", { command: "uptime", timeoutSeconds: 90 }, undefined, undefined, undefined as never);
    expect(requests).toEqual([{ request: { op: "exec", command: "uptime", timeoutMs: 90_000 }, timeoutMs: undefined }]);
    expect(JSON.stringify(result)).toContain("退出码：0");
  });

  it("rejects an out-of-workspace upload path without any RPC", async () => {
    const { tools, requests } = createHarness();
    const tool = toolByName(tools, "ssh_upload");
    await expect(tool.execute("id", { localPath: "/etc/passwd", remoteDir: "/root" }, undefined, undefined, undefined as never)).rejects.toThrow("工作区内");
    expect(requests).toHaveLength(0);
  });

  it("resolves the upload path and passes the idle budget through, with a generous outer watchdog", async () => {
    const { tools, requests } = createHarness({
      result: { ok: true, data: { kind: "upload", remotePath: "/root/app.zip", name: "app.zip", bytes: 42 } }
    });
    const tool = toolByName(tools, "ssh_upload");
    const result = await tool.execute("id", { localPath: "dist/app.zip", remoteDir: "/root", timeoutSeconds: 120 }, undefined, undefined, undefined as never);
    // timeoutMs 进请求（= 主进程的空闲预算）；外层看门狗固定宽于主进程自己的总时长上限，
    // 不能跟着工具参数缩（否则「进度正常但慢」的大文件会被外层先掐断）。
    expect(requests).toEqual([{
      request: { op: "upload", localPath: "/ws/dist/app.zip", remoteDir: "/root", timeoutMs: 120_000 },
      timeoutMs: TRANSFER_OUTER_TIMEOUT_MS
    }]);
    expect(JSON.stringify(result)).toContain("/root/app.zip");
  });

  it("tells the model when an upload was completed by the remote-size check", async () => {
    // 降级完成（最后一个确认没回来、按远端大小核对为完整）必须进回执，不能被当成正常路径。
    const { tools } = createHarness({
      result: { ok: true, data: { kind: "upload", remotePath: "/root/a.txt", name: "a.txt", bytes: 3, note: "已按远端文件大小核对为完整" } }
    });
    const tool = toolByName(tools, "ssh_upload");
    const result = await tool.execute("id", { localPath: "a.txt", remoteDir: "/root" }, undefined, undefined, undefined as never);
    expect(JSON.stringify(result)).toContain("已按远端文件大小核对为完整");
  });

  it("mentions the auto-rename when the remote name changed", async () => {
    const { tools } = createHarness({
      result: { ok: true, data: { kind: "upload", remotePath: "/root/a-1.txt", name: "a-1.txt", bytes: 3 } }
    });
    const tool = toolByName(tools, "ssh_upload");
    const result = await tool.execute("id", { localPath: "a.txt", remoteDir: "/root" }, undefined, undefined, undefined as never);
    expect(JSON.stringify(result)).toContain("自动改名");
  });

  it("reports the workspace-relative path after a download", async () => {
    const { tools, requests } = createHarness({
      result: { ok: true, data: { kind: "download", localPath: "/ws/.pidesktop/downloads/app.log", name: "app.log", bytes: 7 } }
    });
    const tool = toolByName(tools, "ssh_download");
    const result = await tool.execute("id", { remotePath: "/var/log/app.log" }, undefined, undefined, undefined as never);
    expect(requests).toEqual([{ request: { op: "download", remotePath: "/var/log/app.log", localDir: "/ws/.pidesktop/downloads" }, timeoutMs: TRANSFER_OUTER_TIMEOUT_MS }]);
    expect(JSON.stringify(result)).toContain(".pidesktop/downloads/app.log");
  });

  it("renders timed-out execs with guidance instead of a failure", async () => {
    const { tools } = createHarness({
      result: { ok: true, data: { kind: "exec", output: "partial", exitCode: null, timedOut: true } }
    });
    const tool = toolByName(tools, "ssh_exec");
    const result = await tool.execute("id", { command: "sleep 999" }, undefined, undefined, undefined as never);
    const text = JSON.stringify(result);
    expect(text).toContain("超时");
    expect(text).toContain("ssh_read");
  });

  it("surfaces RPC errors verbatim", async () => {
    const { tools } = createHarness({ result: { ok: false, error: "当前会话尚未建立 SSH 连接" } });
    const tool = toolByName(tools, "ssh_read");
    await expect(tool.execute("id", {}, undefined, undefined, undefined as never)).rejects.toThrow("尚未建立 SSH 连接");
  });

  it("interprets literal escapes for interactive write (Ctrl-C / newlines)", () => {
    expect(dataFromLiteral("\\x03")).toBe("\x03");
    expect(dataFromLiteral("y\\n")).toBe("y\n");
    expect(dataFromLiteral("a\\rb\\n")).toBe("a\rb\n");
    expect(dataFromLiteral("C:\\\\path")).toBe("C:\\path");
  });

  it("forwards a host save without a password and tells the model to ask for one", async () => {
    const { tools, requests } = createHarness({
      result: { ok: true, data: { kind: "host-saved", host: { id: "ssh-1", name: "staging", host: "10.0.0.9", port: 2222, username: "deploy", hasPassword: false } } }
    });
    const tool = toolByName(tools, "ssh_manage");
    const result = await tool.execute("id", { action: "host_save", name: "staging", address: "10.0.0.9", username: "deploy", port: 2222, groupName: "生产环境" }, undefined, undefined, undefined as never);
    expect(requests).toEqual([{
      request: { op: "host-save", draft: { name: "staging", host: "10.0.0.9", username: "deploy", port: 2222, groupName: "生产环境" } },
      timeoutMs: undefined
    }]);
    // 无密码是刻意的：回执必须直接告诉模型「密码输入框会自己弹出来，让用户输入」。
    expect(JSON.stringify(result)).toContain("密码输入框");
  });

  it("passes target through when editing a host, and validates required fields first", async () => {
    const { tools, requests } = createHarness({
      result: { ok: true, data: { kind: "host-saved", host: { id: "ssh-1", name: "prod-2", host: "10.0.0.8", port: 22, username: "root", hasPassword: true } } }
    });
    const tool = toolByName(tools, "ssh_manage");
    await expect(tool.execute("id", { action: "host_save", name: "  ", address: "10.0.0.8", username: "root" }, undefined, undefined, undefined as never)).rejects.toThrow("主机显示名");
    await expect(tool.execute("id", { action: "host_save", name: "prod", address: "", username: "root" }, undefined, undefined, undefined as never)).rejects.toThrow("主机地址");
    await expect(tool.execute("id", { action: "host_save", name: "prod", address: "10.0.0.8", username: " " }, undefined, undefined, undefined as never)).rejects.toThrow("登录用户名");
    expect(requests).toHaveLength(0);
    const result = await tool.execute("id", { action: "host_save", name: "prod-2", address: "10.0.0.8", username: "root", target: "prod" }, undefined, undefined, undefined as never);
    expect(requests[0]!.request).toEqual({ op: "host-save", draft: { name: "prod-2", host: "10.0.0.8", username: "root" }, target: "prod" });
    // 已有密码的主机不再重复提醒。
    expect(JSON.stringify(result)).not.toContain("密码输入框");
  });

  it("forwards fingerprint trust and renders both the first-time and idempotent receipts", async () => {
    const first = createHarness({
      result: { ok: true, data: { kind: "trust-host", hostName: "prod", host: "10.0.0.8", fingerprint: "SHA256:abc", alreadyTrusted: false } }
    });
    const tool = toolByName(first.tools, "ssh_manage");
    const result = await tool.execute("id", { action: "trust_fingerprint", host: "prod" }, undefined, undefined, undefined as never);
    expect(first.requests[0]!.request).toEqual({ op: "trust-host", host: "prod" });
    expect(JSON.stringify(result)).toContain("SHA256:abc");
    // 重复信任要能看出「本来就在库里」，否则模型会以为刚写了新指纹。
    const again = createHarness({
      result: { ok: true, data: { kind: "trust-host", hostName: "prod", host: "10.0.0.8", fingerprint: "SHA256:abc", alreadyTrusted: true } }
    });
    const againResult = await toolByName(again.tools, "ssh_manage").execute("id", { action: "trust_fingerprint", host: "prod", fingerprint: "SHA256:abc" }, undefined, undefined, undefined as never);
    expect(again.requests[0]!.request).toEqual({ op: "trust-host", host: "prod", fingerprint: "SHA256:abc" });
    expect(JSON.stringify(againResult)).toContain("已在信任列表");
  });

  it("rejects an empty host name before any RPC for trust and delete", async () => {
    const { tools, requests } = createHarness();
    const manage = toolByName(tools, "ssh_manage");
    await expect(manage.execute("id", { action: "trust_fingerprint", host: "  " }, undefined, undefined, undefined as never)).rejects.toThrow("主机名称");
    await expect(manage.execute("id", { action: "host_delete" }, undefined, undefined, undefined as never)).rejects.toThrow("主机名称");
    expect(requests).toHaveLength(0);
  });

  it("forwards host deletion and names the removed host in the receipt", async () => {
    const { tools, requests } = createHarness({
      result: { ok: true, data: { kind: "host-deleted", hostName: "prod" } }
    });
    const result = await toolByName(tools, "ssh_manage").execute("id", { action: "host_delete", host: "prod" }, undefined, undefined, undefined as never);
    expect(requests[0]!.request).toEqual({ op: "host-delete", host: "prod" });
    expect(JSON.stringify(result)).toContain("prod");
  });

  it("forwards a batch import and renders counts, per-row failures and the password reminder", async () => {
    const { tools, requests } = createHarness({
      result: {
        ok: true,
        data: { kind: "host-imported", total: 3, created: 2, updated: 1, groupsCreated: ["生产环境"], failed: [{ index: 2, name: "bad host", error: "主机地址不能包含空格" }] }
      }
    });
    const result = await toolByName(tools, "ssh_manage").execute("id", {
      action: "host_import",
      hosts: [
        { name: "web-1", address: "10.0.0.1", username: "root", port: 2222, groupName: "生产环境" },
        { name: "web-2", address: "10.0.0.2", username: "root" },
        { name: "bad host", address: "10.0.0 3", username: "root" }
      ]
    }, undefined, undefined, undefined as never);
    // address → host 的字段名映射在工具层完成；空白项被剔掉（无 groupName/port 就不传键）。
    expect(requests[0]!.request).toEqual({
      op: "host-import",
      hosts: [
        { name: "web-1", host: "10.0.0.1", username: "root", port: 2222, groupName: "生产环境" },
        { name: "web-2", host: "10.0.0.2", username: "root" },
        { name: "bad host", host: "10.0.0 3", username: "root" }
      ]
    });
    const text = JSON.stringify(result);
    expect(text).toContain("新建 2 台");
    expect(text).toContain("生产环境");
    expect(text).toContain("主机地址不能包含空格");
    expect(text).toContain("密码输入框");
  });

  it("does not loudly validate rows in the tool layer (bad rows are reported per-row by the main process)", async () => {
    const { tools, requests } = createHarness({
      result: { ok: true, data: { kind: "host-imported", total: 1, created: 0, updated: 0, groupsCreated: [], failed: [{ index: 0, name: "#1", error: "名称不能为空" }] } }
    });
    const result = await toolByName(tools, "ssh_manage").execute("id", { action: "host_import", hosts: [{ address: "1.2.3.4", username: "root" }] }, undefined, undefined, undefined as never);
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(result)).toContain("名称不能为空");
  });

  it("rejects an empty import list before any RPC", async () => {
    const { tools, requests } = createHarness();
    await expect(toolByName(tools, "ssh_manage").execute("id", { action: "host_import", hosts: [] }, undefined, undefined, undefined as never)).rejects.toThrow("至少一条");
    expect(requests).toHaveLength(0);
  });

  it("forwards group save / delete with their receipts", async () => {
    const saved = createHarness({
      result: { ok: true, data: { kind: "group-saved", group: { id: "grp-1", name: "生产环境" }, created: true } }
    });
    const saveTool = toolByName(saved.tools, "ssh_manage");
    const created = await saveTool.execute("id", { action: "group_save", name: "生产环境" }, undefined, undefined, undefined as never);
    expect(saved.requests[0]!.request).toEqual({ op: "group-save", group: { name: "生产环境" } });
    expect(JSON.stringify(created)).toContain("已新建分组");
    await saveTool.execute("id", { action: "group_save", name: "prod", target: "生产环境" }, undefined, undefined, undefined as never);
    expect(saved.requests[1]!.request).toEqual({ op: "group-save", group: { name: "prod" }, target: "生产环境" });
    // 空名不发 RPC。
    await expect(saveTool.execute("id", { action: "group_save", name: "  " }, undefined, undefined, undefined as never)).rejects.toThrow("分组名称");
    expect(saved.requests).toHaveLength(2);

    const deleted = createHarness({
      result: { ok: true, data: { kind: "group-deleted", groupName: "生产环境", movedHosts: 3 } }
    });
    const delTool = toolByName(deleted.tools, "ssh_manage");
    const text = JSON.stringify(await delTool.execute("id", { action: "group_delete", group: "生产环境" }, undefined, undefined, undefined as never));
    expect(deleted.requests[0]!.request).toEqual({ op: "group-delete", group: "生产环境" });
    expect(text).toContain("3 台主机已移入未分组");
    await expect(delTool.execute("id", { action: "group_delete" }, undefined, undefined, undefined as never)).rejects.toThrow("分组名称");
  });
});

describe("ssh_batch", () => {
  const hostsData = {
    ok: true as const,
    data: {
      kind: "hosts" as const,
      hosts: [
        { id: "h1", name: "生产一", host: "10.0.0.1", port: 22, username: "root", hasPassword: true },
        { id: "h2", name: "生产二", host: "10.0.0.2", port: 22, username: "root", hasPassword: true },
        { id: "h3", name: "测试一", host: "10.0.0.3", port: 22, username: "root", hasPassword: true, groupId: "g2" }
      ],
      groups: [{ id: "g1", name: "生产" }, { id: "g2", name: "测试" }],
      connections: []
    }
  };

  function batchHarness() {
    const requests: Array<{ request: Record<string, unknown>; timeoutMs: number | undefined }> = [];
    const tools = buildSshTools({
      request: async (request, timeoutMs) => {
        requests.push({ request: request as unknown as Record<string, unknown>, timeoutMs });
        const op = (request as { op: string }).op;
        if (op === "hosts") return hostsData;
        if (op === "batch-cancel") return { ok: true, data: { kind: "batch-cancel", batch: { ...batch, status: "cancelled" } } } as never;
        return { ok: true, data: { kind: "batch-exec", batch } } as never;
      },
      enabled: () => true
    });
    return { tools, requests };
  }

  const batch = {
    id: "batch-1",
    title: "12:00 · 2 台主机",
    command: "uptime",
    status: "finished" as const,
    createdAt: 1,
    endedAt: 2,
    concurrency: 4,
    timeoutMs: 60_000,
    hosts: [
      { hostId: "h1", hostName: "生产一", endpoint: "root@10.0.0.1:22", status: "success" as const, exitCode: 0, durationMs: 1200, stdoutChars: 30, stderrChars: 0 },
      { hostId: "h2", hostName: "生产二", endpoint: "root@10.0.0.2:22", status: "error" as const, exitCode: null, durationMs: 300, stdoutChars: 0, stderrChars: 0, failure: "auth-failed" as const, error: "密码认证被拒绝" }
    ],
    totals: { total: 2, queued: 0, running: 0, success: 1, failed: 0, error: 1, canceled: 0, notRun: 0, done: 2 }
  };

  it("把主机/分组名称解析成 id 后发起批次，回执逐台列出结果", async () => {
    const { tools, requests } = batchHarness();
    const tool = toolByName(tools, "ssh_batch");
    const result = await tool.execute("id", { action: "run", hosts: [" 生产一 "], groups: ["生产"], command: "uptime", timeoutSeconds: 30, concurrency: 2 }, undefined, undefined, undefined as never);
    const sent = requests[1]!.request;
    expect(sent).toMatchObject({ op: "batch-exec", hostIds: ["h1"], groupIds: ["g1"], command: "uptime", timeoutMs: 30_000, concurrency: 2, waitMs: 15_000 });
    // 危险命令标志只在显式确认时出现（缺省一带就是「永远已确认」）。
    expect(sent.confirmDangerous).toBeUndefined();
    const text = JSON.stringify(result);
    expect(text).toContain("batch-1");
    expect(text).toContain("生产一");
    expect(text).toContain("密码认证被拒绝");
    expect(text).toContain("ssh_batch");
  });

  it("未知主机/分组直接报错并列出候选（不下发批次 RPC）", async () => {
    const { tools, requests } = batchHarness();
    const tool = toolByName(tools, "ssh_batch");
    await expect(tool.execute("id", { action: "run", hosts: ["不存在"], command: "uptime" }, undefined, undefined, undefined as never)).rejects.toThrow(/未找到主机「不存在」/u);
    await expect(tool.execute("id", { action: "run", groups: ["不存在"], command: "uptime" }, undefined, undefined, undefined as never)).rejects.toThrow(/未找到分组/u);
    // 只有两次 hosts 查询，没有 batch-exec。
    expect(requests.map((item) => (item.request as { op: string }).op)).toEqual(["hosts", "hosts"]);
  });

  it("危险命令的确认标志原样透传（主进程据此放行）", async () => {
    const { tools, requests } = batchHarness();
    const tool = toolByName(tools, "ssh_batch");
    await tool.execute("id", { action: "run", hosts: ["生产一"], command: "systemctl restart nginx", confirmDangerous: true }, undefined, undefined, undefined as never);
    expect(requests[1]!.request).toMatchObject({ op: "batch-exec", confirmDangerous: true });
  });

  it("支持 cancel 动作取消运行中的批次", async () => {
    const { tools, requests } = batchHarness();
    const tool = toolByName(tools, "ssh_batch");
    const result = await tool.execute("id", { action: "cancel", batchId: "batch-1" }, undefined, undefined, undefined as never);
    expect(requests[0]!.request).toEqual({ op: "batch-cancel", batchId: "batch-1" });
    expect(JSON.stringify(result)).toContain("已取消批次 batch-1");
  });
});
