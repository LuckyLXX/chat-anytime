import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AccessMode } from "../shared/protocol.js";
import { PermissionBroker } from "./permission-broker.js";
import { pathLeavesWorkspace, permissionAction, permissionNeedsApproval, permissionScope, toolRisk } from "./permissions.js";
import { createPermissionExtension, formatPermissionDenyReason } from "./runtime-permissions.js";

describe("desktop tool permissions", () => {
  const workspace = "D:\\projects\\sample";

  it("allows read-only paths inside the selected workspace", () => {
    expect(pathLeavesWorkspace(workspace, "src/index.ts")).toBe(false);
    expect(toolRisk(workspace, "read", { path: "src/index.ts" })).toBeUndefined();
  });

  it("requires approval for paths outside the selected workspace", () => {
    expect(pathLeavesWorkspace(workspace, "..\\secrets.txt")).toBe(true);
    expect(toolRisk(workspace, "read", { path: "..\\secrets.txt" })).toBe("outside-workspace");
  });

  it("separates ordinary write approval from outside-workspace approval", () => {
    const writeScope = permissionScope("write", toolRisk(workspace, "write", { path: "src/new.ts" })!);
    const outsideScope = permissionScope("write", toolRisk(workspace, "write", { path: "..\\new.ts" })!);
    expect(writeScope).toBe("write:write");
    expect(outsideScope).toBe("write:outside-workspace");
    expect(writeScope).not.toBe(outsideScope);
  });

  it("requires approval for every command scope", () => {
    expect(toolRisk(workspace, "bash", { command: "npm test" })).toBe("command");
    expect(toolRisk(workspace, "powershell", { command: "Remove-Item -Recurse build" })).toBe("command");
  });

  it("keeps the default mode asking for every risky operation", () => {
    expect(permissionNeedsApproval("ask", "bash", "command")).toBe(true);
    expect(permissionNeedsApproval("ask", "write", "write")).toBe(true);
    expect(permissionNeedsApproval("ask", "read", "outside-workspace")).toBe(true);
  });

  it("automatically allows workspace file writes but still asks for commands and outside paths", () => {
    expect(permissionAction("workspace", "write", "write")).toBe("allow");
    expect(permissionAction("workspace", "bash", "command")).toBe("ask");
    expect(permissionAction("workspace", "read", "outside-workspace")).toBe("ask");
  });

  it("treats ssh_* as remote-irreversible: deny read-only, ask in workspace, allow in full", () => {
    // 云服务器命令无 checkpoint 可回滚，workspace 模式不自动放行；权限卡的
    // allow-session 是保留的自动放行路径。
    expect(toolRisk(undefined, "ssh_exec", { command: "rm -rf /tmp/x" })).toBe("ssh");
    // 批量执行：run/cancel 同轴（一次作用于多台，更值得确认）；status 是只读观察，与 ssh_read 同免门。
    expect(toolRisk(undefined, "ssh_batch", { action: "run", hosts: ["prod"], command: "uptime" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_batch", { action: "cancel", batchId: "batch-1" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_batch", { action: "status", batchId: "batch-1" })).toBeUndefined();
    expect(toolRisk(undefined, "ssh_connect", { host: "prod" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_write", { data: "y\n" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_close", {})).toBe("ssh");
    // 文件传输同轴：下载是把不可信远端字节落进本地盘，与 exec 同级待确认。
    expect(toolRisk(undefined, "ssh_upload", { localPath: "a.txt", remoteDir: "/root" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_download", { remotePath: "/var/log/app.log" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_hosts", {})).toBeUndefined();
    expect(toolRisk(undefined, "ssh_read", {})).toBeUndefined();
    // 配置与指纹管理收口在 ssh_manage：写入指纹库 / 增删改主机或分组均为真实副作用。
    expect(toolRisk(undefined, "ssh_manage", { action: "trust_fingerprint", host: "prod" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_manage", { action: "host_save", name: "prod", address: "10.0.0.8", username: "root" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_manage", { action: "host_delete", host: "prod" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_manage", { action: "host_import", hosts: [{ name: "a", address: "1.2.3.4", username: "root" }] })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_manage", { action: "group_save", name: "生产环境" })).toBe("ssh");
    expect(toolRisk(undefined, "ssh_manage", { action: "group_delete", group: "生产环境" })).toBe("ssh");
    expect(permissionAction("read-only", "ssh_manage", "ssh")).toBe("deny");
    expect(permissionAction("workspace", "ssh_manage", "ssh")).toBe("ask");
    expect(permissionAction("full", "ssh_manage", "ssh")).toBe("allow");
    expect(permissionAction("read-only", "ssh_batch", "ssh")).toBe("deny");
    expect(permissionAction("workspace", "ssh_batch", "ssh")).toBe("ask");
    expect(permissionAction("full", "ssh_batch", "ssh")).toBe("allow");
    expect(permissionAction("read-only", "ssh_exec", "ssh")).toBe("deny");
    expect(permissionAction("workspace", "ssh_exec", "ssh")).toBe("ask");
    expect(permissionAction("full", "ssh_exec", "ssh")).toBe("allow");
    expect(permissionNeedsApproval("workspace", "ssh_exec", "ssh")).toBe(true);
    expect(permissionAction("read-only", "ssh_upload", "ssh")).toBe("deny");
    expect(permissionAction("read-only", "ssh_download", "ssh")).toBe("deny");
    expect(permissionAction("workspace", "ssh_download", "ssh")).toBe("ask");
    expect(permissionAction("full", "ssh_upload", "ssh")).toBe("allow");
  });

  it("blocks mutating tools in read-only mode", () => {
    expect(permissionAction("read-only", "write", "write")).toBe("deny");
    expect(permissionAction("read-only", "edit", "write")).toBe("deny");
    expect(permissionAction("read-only", "bash", "command")).toBe("deny");
    expect(permissionAction("read-only", "read", "outside-workspace")).toBe("ask");
  });

  it("does not request approval in full access mode", () => {
    expect(permissionNeedsApproval("full", "bash", "command")).toBe(false);
    expect(permissionNeedsApproval("full", "write", "write")).toBe(false);
    expect(permissionNeedsApproval("full", "read", "outside-workspace")).toBe(false);
  });

  it("treats MCP calls as command-risk operations", () => {
    expect(toolRisk(workspace, "mcp", { tool: "search" })).toBe("command");
    expect(toolRisk(workspace, "server_docs_search", {})).toBe("command");
    expect(permissionAction("read-only", "mcp", "command")).toBe("deny");
    expect(permissionNeedsApproval("ask", "mcp", "command")).toBe(true);
  });

  it("gates gallery_publish as write-risk, and rejects entries outside the workspace", () => {
    // 发布写全局作品清单（agentDir）+ 可能渲缩略图：与 write 同轴。
    expect(toolRisk(workspace, "gallery_publish", { path: "designs/exports/a.html", kind: "file", title: "t" })).toBe("write");
    expect(permissionAction("workspace", "gallery_publish", "write")).toBe("allow");
    expect(permissionAction("read-only", "gallery_publish", "write")).toBe("deny");
    // path 是越界检查的字段名，因此发布工作区外的文件会被拦成 outside-workspace
    //（不是 write）——换字段名就丢掉这道门，故此处钉住。
    expect(toolRisk(workspace, "gallery_publish", { path: "D:/elsewhere/a.html", kind: "file", title: "t" })).toBe("outside-workspace");
  });

  it("gates browser navigation through the browse risk", () => {
    expect(toolRisk(workspace, "browser_navigate", { url: "https://example.com" })).toBe("browse");
    expect(toolRisk(workspace, "browser_snapshot", {})).toBeUndefined();
    expect(toolRisk(workspace, "browser_click", { ref: "@e1" })).toBeUndefined();
    expect(permissionAction("ask", "browser_navigate", "browse")).toBe("ask");
    expect(permissionAction("read-only", "browser_navigate", "browse")).toBe("deny");
    expect(permissionAction("full", "browser_navigate", "browse")).toBe("allow");
    // 工作区模式不覆盖网络动作：仍需询问。
    expect(permissionAction("workspace", "browser_navigate", "browse")).toBe("ask");
  });

  it("gates write-mode browser eval but lets read-mode eval through", () => {
    expect(toolRisk(workspace, "browser_eval", { expression: "document.title", mode: "read" })).toBeUndefined();
    expect(toolRisk(workspace, "browser_eval", { expression: "document.body.remove()", mode: "write" })).toBe("browse");
    expect(permissionAction("read-only", "browser_eval", "browse")).toBe("deny");
    expect(permissionNeedsApproval("ask", "browser_eval", "browse")).toBe(true);
  });

  it("leaves browser_save_image ungated, same as browser_screenshot", () => {
    // 两者都是「AI 把看到的内容落到 .pidesktop/ 下的观察产物」：写盘目标是自动化
    // 标签页的下载目录（网页自己触发的下载也不走权限门），不写用户工作区文件。
    // 这条钉住口径，防止日后被“加门”成相对 browser_screenshot 的不一致行为。
    expect(toolRisk(workspace, "browser_save_image", { selector: "img.hero" })).toBeUndefined();
    expect(toolRisk(workspace, "browser_save_image", { url: "https://example.com/a.png" })).toBeUndefined();
    expect(toolRisk(workspace, "browser_screenshot", { selector: "img.hero" })).toBeUndefined();
    expect(toolRisk(workspace, "browser_handoff", { reason: "请扫码登录" })).toBeUndefined();
  });

  it("reports accurate deny reasons by settle cause instead of blaming user rejection", async () => {
    expect(formatPermissionDenyReason("mode", "read-only", "ssh_connect")).toContain("read-only");
    expect(formatPermissionDenyReason("mode", "read-only", "ssh_connect")).toContain("未向用户弹出授权卡");
    expect(formatPermissionDenyReason("timeout", "workspace", "ssh_connect")).toContain("超时");
    expect(formatPermissionDenyReason("cancel", "workspace", "ssh_connect")).toContain("取消");
    expect(formatPermissionDenyReason("user", "workspace", "ssh_connect")).toBe("用户已在 CA 中拒绝此操作");

    const emitted: string[] = [];
    const broker = new PermissionBroker((req) => { emitted.push(req.id); });
    let currentMode: AccessMode = "read-only";
    let timeoutMs: number | undefined;
    let toolCallHandler: ((event: { toolName: string; input: Record<string, unknown>; toolCallId: string }) => Promise<unknown>) | undefined;
    const ext = createPermissionExtension(
      {
        broker,
        workspace: () => workspace,
        accessMode: () => currentMode,
        session: () => ({ sessionId: "sess-1" } as never),
        agent: () => undefined,
        permissionTimeoutMs: () => timeoutMs
      },
      () => undefined
    );
    const fakeApi = {
      on: (event: string, handler: typeof toolCallHandler) => {
        if (event === "tool_call") toolCallHandler = handler;
      }
    } as unknown as ExtensionAPI;
    if (typeof ext === "function") ext(fakeApi);
    else ext.factory(fakeApi);

    // read-only 模式直接按 mode 拦截：不发弹窗，且明确告知模型是受限模式拦截而非用户点击拒绝。
    const modeBlocked = await toolCallHandler!({ toolName: "ssh_connect", input: { host: "12.103.29.132" }, toolCallId: "tc-1" });
    expect(emitted).toEqual([]);
    expect(modeBlocked).toMatchObject({ block: true, reason: expect.stringContaining("read-only") });
    expect((modeBlocked as { reason: string }).reason).not.toContain("用户已在 CA 中拒绝");

    // workspace 模式下等待审批超时：明确告知超时而非用户点击拒绝。
    vi.useFakeTimers();
    try {
      currentMode = "workspace";
      timeoutMs = 5_000;
      const pending = toolCallHandler!({ toolName: "ssh_connect", input: { host: "12.103.29.132" }, toolCallId: "tc-2" });
      expect(emitted).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5_000);
      const timeoutBlocked = await pending;
      expect(timeoutBlocked).toMatchObject({ block: true, reason: expect.stringContaining("超时") });
      expect((timeoutBlocked as { reason: string }).reason).not.toContain("用户已在 CA 中拒绝");
    } finally {
      vi.useRealTimers();
    }

    // 用户真实点击拒绝：仍返回用户拒绝原因。
    timeoutMs = undefined;
    const userPending = toolCallHandler!({ toolName: "ssh_connect", input: { host: "12.103.29.132" }, toolCallId: "tc-3" });
    broker.resolve(emitted.at(-1)!, "deny");
    expect(await userPending).toEqual({ block: true, reason: "用户已在 CA 中拒绝此操作" });
  });

  it("treats all member workspaces in the same group as inside the workspace boundary across all access modes", () => {
    const orderSvc = "D:\\sys-a\\order-svc";
    const paySvc = "D:\\sys-a\\pay-svc";
    const groupHome = "C:\\agent\\pidesktop-groups\\grp_a\\workspace";
    const outsideOtherSystem = "D:\\sys-b\\billing-svc\\src\\index.ts";
    const boundary = [orderSvc, paySvc, groupHome];

    // 同组兄弟仓：读免风险、写归入 write（非 outside-workspace），分组级会话同理
    expect(pathLeavesWorkspace(orderSvc, `${paySvc}\\src\\dto.ts`, boundary)).toBe(false);
    expect(toolRisk(orderSvc, "read", { path: `${paySvc}\\src\\dto.ts` }, boundary)).toBeUndefined();
    expect(toolRisk(orderSvc, "write", { path: `${paySvc}\\src\\dto.ts` }, boundary)).toBe("write");
    expect(toolRisk(groupHome, "edit", { path: `${orderSvc}\\src\\app.ts` }, boundary)).toBe("write");
    expect(permissionAction("workspace", "write", toolRisk(orderSvc, "write", { path: `${paySvc}\\src\\dto.ts` }, boundary))).toBe("allow");
    expect(permissionAction("read-only", "write", toolRisk(groupHome, "write", { path: `${orderSvc}\\src\\app.ts` }, boundary))).toBe("deny");
    expect(permissionAction("read-only", "read", toolRisk(groupHome, "read", { path: `${paySvc}\\src\\dto.ts` }, boundary))).toBe("allow");
    expect(permissionAction("ask", "write", toolRisk(groupHome, "write", { path: `${orderSvc}\\src\\app.ts` }, boundary))).toBe("ask");

    // 组外其它系统目录依然触发 outside-workspace
    expect(pathLeavesWorkspace(orderSvc, outsideOtherSystem, boundary)).toBe(true);
    expect(toolRisk(orderSvc, "read", { path: outsideOtherSystem }, boundary)).toBe("outside-workspace");
    expect(toolRisk(groupHome, "write", { path: outsideOtherSystem }, boundary)).toBe("outside-workspace");
    expect(permissionAction("workspace", "read", toolRisk(groupHome, "read", { path: outsideOtherSystem }, boundary))).toBe("ask");
  });
});
