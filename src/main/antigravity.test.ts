import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeAntigravityCliSettings } from "../shared/antigravity.js";
import type { AntigravityProcessEvent, SubagentDefinition } from "../shared/protocol.js";
import { AntigravityAcpClient, defaultAcpServerRequestDecision } from "./antigravity-acp.js";
import {
  assertAntigravityTurnPolicy,
  buildAntigravityAcpArgs,
  decideAntigravityServerRequest,
  isPathInsideWorkspace,
  resolveAntigravityTurnPolicy
} from "./antigravity-policy.js";
import { AntigravityProcessBridge, type AntigravityProcessHandle } from "./antigravity-process-client.js";
import {
  AntigravityProcessSupervisor,
  validateAntigravityArgs,
  validateAntigravityExecutable,
  type AntigravityChildProcess
} from "./antigravity-process.js";
import { AntigravityTeamChild } from "./antigravity-team-child.js";
import {
  AntigravityTeamBackend,
  detectAntigravityExecutable,
  normalizeAntigravityCliConfig,
  probeAntigravityConnection,
  runAntigravityDelegation
} from "./runtime-antigravity.js";
import { defaultSettings, migrateSettings } from "./settings.js";
import { diffSettings } from "./settings-store.js";
import { normalizeSubagent } from "./subagents-store.js";
import {
  antigravitySessionBindingPath,
  backendOfMemberConfig,
  readAntigravitySessionBinding,
  writeAntigravitySessionBinding
} from "./team-store.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string): string => readFileSync(join(here, relative), "utf8").replace(/\r\n?/g, "\n");

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(label: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `pidesktop-agy-${label}-`));
  tempDirs.push(dir);
  return dir;
}

/** 构造可编排 JSON-RPC 帧的 faux 进程句柄，供探针与端到端单测使用。 */
function createFakeHandle(onWrite: (frame: Record<string, unknown>, emit: (event: AntigravityProcessEvent) => void) => void): {
  handle: AntigravityProcessHandle;
  emit: (event: AntigravityProcessEvent) => void;
  stopped: { value: boolean; reason?: string };
} {
  const listeners = new Set<(event: AntigravityProcessEvent) => void>();
  let closed = false;
  const stopped: { value: boolean; reason?: string } = { value: false };
  const emit = (event: AntigravityProcessEvent): void => {
    if (event.kind === "exit") closed = true;
    for (const listener of [...listeners]) listener(event);
  };
  let buf = "";
  const handle: AntigravityProcessHandle = {
    handle: "agy-fake",
    pid: 12345,
    get closed() { return closed; },
    write(data: string) {
      buf += data;
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) onWrite(JSON.parse(line) as Record<string, unknown>, emit);
        idx = buf.indexOf("\n");
      }
    },
    stop(reason?: string) {
      stopped.value = true;
      stopped.reason = reason;
      if (!closed) {
        closed = true;
        emit({ kind: "exit", code: 0 });
      }
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
  return { handle, emit, stopped };
}

describe("antigravity process validation & supervisor", () => {
  it("validates executables strictly (Windows agy.exe, POSIX agy; rejects shims and other binaries)", () => {
    const exists = () => true;
    const isFile = () => true;
    expect(validateAntigravityExecutable("C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe", { platform: "win32", fileExists: exists, isFile }))
      .toBe("C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe");
    expect(validateAntigravityExecutable("/usr/local/bin/agy", { platform: "linux", fileExists: exists, isFile }))
      .toBe("/usr/local/bin/agy");
    expect(() => validateAntigravityExecutable("agy.exe", { platform: "win32", fileExists: exists, isFile })).toThrow(/绝对路径/u);
    expect(() => validateAntigravityExecutable("C:\\tools\\agy.cmd", { platform: "win32", fileExists: exists, isFile })).toThrow(/不支持脚本 shim/u);
    expect(() => validateAntigravityExecutable("C:\\tools\\agy.ps1", { platform: "win32", fileExists: exists, isFile })).toThrow(/不支持脚本 shim/u);
    expect(() => validateAntigravityExecutable("C:\\tools\\cmd.exe", { platform: "win32", fileExists: exists, isFile })).toThrow(/文件名必须是 agy/u);
  });

  it("whitelists ACP args and explicitly forbids --dangerously-skip-permissions", () => {
    expect(validateAntigravityArgs(["--version"])).toEqual(["--version"]);
    expect(validateAntigravityArgs(buildAntigravityAcpArgs())).toEqual([
      "acp", "--stdio", "--sandbox", "--include-default-customizations=false"
    ]);
    expect(() => validateAntigravityArgs(["acp", "--dangerously-skip-permissions"])).toThrow(/严禁/u);
    expect(() => validateAntigravityArgs(["acp", "--include-default-customizations", "true"])).toThrow(/只允许设为 `false`/u);
    expect(() => validateAntigravityArgs(["--print", "hi"])).toThrow(/只允许启动/u);
  });

  it("supervises processes with handle isolation and shutdown tree reclaim", async () => {
    const events: Array<{ handle: string; event: AntigravityProcessEvent }> = [];
    const killed: number[] = [];
    const supervisor = new AntigravityProcessSupervisor({
      onEvent: (handle, event) => events.push({ handle, event }),
      validateExecutable: (exe) => String(exe),
      killTree: (pid) => killed.push(pid),
      spawnProcess: () => {
        const proc = new EventEmitter() as unknown as AntigravityChildProcess;
        proc.pid = 777;
        const out = new EventEmitter();
        const err = new EventEmitter();
        proc.stdout = out as unknown as AntigravityChildProcess["stdout"];
        proc.stderr = err as unknown as AntigravityChildProcess["stderr"];
        proc.stdin = { write: () => true };
        setImmediate(() => {
          out.emit("data", Buffer.from("hello\n"));
        });
        return proc;
      }
    });
    const started = await supervisor.start("h1", { executable: "C:\\agy.exe", args: buildAntigravityAcpArgs(), cwd: "C:\\ws" });
    expect(started.pid).toBe(777);
    expect(supervisor.size()).toBe(1);
    supervisor.stop("h1");
    expect(killed).toContain(777);
    supervisor.shutdown();
    expect(supervisor.size()).toBe(0);
  });
});

describe("antigravity ACP client & permission policy", () => {
  it("handles split chunks, buffers pre-handshake notifications, and denies unknown server requests", async () => {
    const written: string[] = [];
    const client = new AntigravityAcpClient({ write: (frame) => written.push(frame) });
    const notes: string[] = [];
    client.onNotification((method) => notes.push(method));
    const initPromise = client.initialize();
    // 通知先于 initialize 响应到达：先缓冲，握手完成后补发。
    client.pushStdout(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {} }) + "\n");
    expect(notes).toEqual([]);
    const resp = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.17" },
        agentCapabilities: { sessionCapabilities: { resume: {}, close: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } }
      }
    }) + "\n";
    client.pushStdout(resp.slice(0, 40));
    client.pushStdout(resp.slice(40));
    const handshake = await initPromise;
    expect(handshake.agentVersion).toBe("1.5.17");
    expect(handshake.supportsResume).toBe(true);
    expect(handshake.supportsSystemPromptAppend).toBe(true);
    expect(notes).toEqual(["session/update"]);
    // 未知服务端请求默认回 JSON-RPC error
    expect(defaultAcpServerRequestDecision({ id: "9", method: "unknown/op", params: {} })).toMatchObject({ kind: "error", code: -32000 });
    expect(defaultAcpServerRequestDecision({ id: "10", method: "session/request_permission", params: {} })).toEqual({
      kind: "result",
      result: { outcome: { outcome: "cancelled" } }
    });
  });

  it("enforces per-turn policy and workspace boundary on session/request_permission", () => {
    const ws = process.platform === "win32" ? "D:\\Workspace\\Proj" : "/ws/proj";
    // read-only 上限恒只读
    expect(resolveAntigravityTurnPolicy({ access: "read-only", leadMode: "full", workspace: ws }).access).toBe("read-only");
    // Lead 只读覆盖可写上限
    expect(resolveAntigravityTurnPolicy({ access: "workspace-write", leadMode: "read-only", workspace: ws }).access).toBe("read-only");
    // ask 模式下可写必须先拿本轮确认
    const askRes = resolveAntigravityTurnPolicy({ access: "workspace-write", leadMode: "ask", workspace: ws });
    expect(askRes.access).toBe("workspace-write");
    expect(askRes.requiresRoundApproval).toBe(true);
    expect(() => assertAntigravityTurnPolicy(askRes.policy, { access: "workspace-write", workspace: ws })).not.toThrow();

    const options = [
      { optionId: "allow", kind: "allow_once" },
      { optionId: "deny", kind: "reject_once" }
    ];
    const insidePath = join(ws, "src", "a.ts");
    const outsidePath = process.platform === "win32" ? "C:\\Windows\\System32\\drivers\\etc\\hosts" : "/etc/passwd";
    expect(isPathInsideWorkspace(insidePath, ws)).toBe(true);
    expect(isPathInsideWorkspace(outsidePath, ws)).toBe(false);

    // read-only 回合：放行工作区内外纯只读（read/search），拒绝 execute/edit
    expect(decideAntigravityServerRequest({
      id: "1",
      method: "session/request_permission",
      params: { toolCall: { toolCallId: "t1", name: "read_file", kind: "read", args: { Path: insidePath } }, options }
    }, { access: "read-only", workspace: ws })).toEqual({
      kind: "result",
      result: { outcome: { outcome: "selected", optionId: "allow" } }
    });
    expect(decideAntigravityServerRequest({
      id: "1b",
      method: "session/request_permission",
      params: { toolCall: { toolCallId: "t1b", name: "read_file", kind: "read", args: { Path: outsidePath } }, options }
    }, { access: "read-only", workspace: ws })).toEqual({
      kind: "result",
      result: { outcome: { outcome: "selected", optionId: "allow" } }
    });
    expect(decideAntigravityServerRequest({
      id: "2",
      method: "session/request_permission",
      params: { toolCall: { toolCallId: "t2", name: "run_command", kind: "execute", args: { CommandLine: "rm -rf ." } }, options }
    }, { access: "read-only", workspace: ws })).toEqual({
      kind: "result",
      result: { outcome: { outcome: "selected", optionId: "deny" } }
    });
    // workspace-write 回合：放行工作区内 edit 与工作区外只读，但严格拦截越界写入/命令
    expect(decideAntigravityServerRequest({
      id: "3",
      method: "session/request_permission",
      params: { toolCall: { toolCallId: "t3", name: "edit_file", kind: "edit", args: { Path: insidePath } }, options }
    }, { access: "workspace-write", workspace: ws })).toEqual({
      kind: "result",
      result: { outcome: { outcome: "selected", optionId: "allow" } }
    });
    expect(decideAntigravityServerRequest({
      id: "3b",
      method: "session/request_permission",
      params: { toolCall: { toolCallId: "t3b", name: "read_file", kind: "read", args: { Path: outsidePath } }, options }
    }, { access: "workspace-write", workspace: ws })).toEqual({
      kind: "result",
      result: { outcome: { outcome: "selected", optionId: "allow" } }
    });
    expect(decideAntigravityServerRequest({
      id: "4",
      method: "session/request_permission",
      params: { toolCall: { toolCallId: "t4", name: "edit_file", kind: "edit", args: { Path: outsidePath } }, options }
    }, { access: "workspace-write", workspace: ws })).toEqual({
      kind: "result",
      result: { outcome: { outcome: "selected", optionId: "deny" } }
    });
    expect(decideAntigravityServerRequest({
      id: "5",
      method: "session/request_permission",
      params: { toolCall: { toolCallId: "t5", name: "run_command", kind: "execute", args: { Cwd: outsidePath } }, options }
    }, { access: "workspace-write", workspace: ws })).toEqual({
      kind: "result",
      result: { outcome: { outcome: "selected", optionId: "deny" } }
    });
  });
});

describe("antigravity team child, probe, and single delegation", () => {
  it("runs a team member turn, projects tool steps/artifacts/settlement, and persists session binding", async () => {
    const dir = await makeTempDir("team-child");
    const manager = SessionManager.create(dir, dir);
    const savedIds: string[] = [];
    const seenMethods: string[] = [];
    const { handle } = createFakeHandle((req, emit) => {
      const method = String(req.method ?? "");
      seenMethods.push(method);
      if (method === "initialize") {
        emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.17" } } })}\n` });
      } else if (method === "session/new") {
        emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { sessionId: "sess-1", models: { currentModelId: "gemini-4-neon-high", availableModels: [] }, modes: { currentModeId: "default", availableModes: [] } } })}\n` });
      } else if (method === "session/set_mode") {
        emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} })}\n` });
      } else if (method === "session/prompt") {
        emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "tool_call", toolCallId: "tc-1", name: "edit_file", kind: "edit", title: "Edit src/app.ts", locations: [{ path: join(dir, "src/app.ts") }] } } })}\n` });
        emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed", kind: "edit", locations: [{ path: join(dir, "src/app.ts") }] } } })}\n` });
        emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "已完成修改" } } } })}\n` });
        emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { stopReason: "end_turn", usage: { totalTokens: 420 } } })}\n` });
      }
    });

    const child = new AntigravityTeamChild({
      memberId: "m-1",
      memberName: "agy-dev",
      workspace: dir,
      manager,
      sandbox: "workspace-write",
      systemPromptAppend: "Be concise.",
      onSessionId: (sid) => savedIds.push(sid),
      connect: ({ onClosed, getActiveAccess }) => {
        const client = new AntigravityAcpClient({
          write: (frame) => handle.write(frame),
          onClose: (reason) => { handle.stop(reason); onClosed(reason); }
        }, (serverReq) => decideAntigravityServerRequest(serverReq, { access: getActiveAccess(), workspace: dir }));
        handle.onEvent((event) => {
          if (event.kind === "stdout") client.pushStdout(event.text);
          else if (event.kind === "exit") client.handleExit({ code: event.code });
        });
        return { client, stop: (reason) => handle.stop(reason) };
      }
    });

    const events: string[] = [];
    let changedPaths: string[] = [];
    child.subscribe((event) => {
      events.push(event.type);
      if (event.type === "tool_execution_end" && event.result && typeof event.result === "object") {
        changedPaths = ((event.result as { changedPaths?: string[] }).changedPaths) ?? [];
      }
    });
    await child.prompt("改一下 src/app.ts");
    expect(savedIds).toEqual(["sess-1"]);
    expect(seenMethods).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt"]);
    expect(events).toEqual(["agent_start", "tool_execution_start", "tool_execution_end", "message_end", "agent_settled"]);
    expect(changedPaths).toEqual([join(dir, "src/app.ts")]);
    expect(child.getSessionStats().tokens.total).toBe(420);
    child.dispose();
  });

  it("runs single delegate_agent via Antigravity CLI with live step updates and transcript", async () => {
    const dir = await makeTempDir("delegation");
    const fakeExe = process.platform === "win32" ? "C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe" : "/usr/local/bin/agy";
    const subagentDef: SubagentDefinition = {
      id: "sub-agy",
      name: "agy-reviewer",
      description: "用 agy 审查",
      systemPrompt: "Review carefully.",
      tools: "inherit",
      scope: "global",
      backend: "antigravity"
    };
    const updates: number[] = [];
    const result = await runAntigravityDelegation({
      goal: "检查模块导出",
      role: "review",
      subagentDef,
      workspace: dir,
      agentDir: dir,
      agentId: "default",
      readConfig: () => ({ enabled: true, access: "read-only", executable: fakeExe }),
      readAccessMode: () => "ask",
      searchDeps: { fileExists: () => true, isFile: () => true },
      onUpdate: (update) => {
        const steps = (update.details as { delegation?: { steps?: unknown[] } })?.delegation?.steps ?? [];
        updates.push(steps.length);
      },
      startProcess: async () => createFakeHandle((req, emit) => {
        if (req.method === "initialize") {
          emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.17" } } })}\n` });
        } else if (req.method === "session/new") {
          emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { sessionId: "d-1", models: { currentModelId: "gemini-4-neon-high", availableModels: [] }, modes: { currentModeId: "default", availableModes: [] } } })}\n` });
        } else if (req.method === "session/set_mode" || req.method === "session/close") {
          emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} })}\n` });
        } else if (req.method === "session/prompt") {
          emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "d-1", update: { sessionUpdate: "tool_call", toolCallId: "t1", name: "read_file", kind: "read", title: "Read package.json" } } })}\n` });
          emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "d-1", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } } })}\n` });
          emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "d-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "审查通过，无问题。" } } } })}\n` });
          emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { stopReason: "end_turn" } })}\n` });
        }
      }).handle
    });
    expect(result.content[0]).toEqual({ type: "text", text: "审查通过，无问题。" });
    expect((result.details as { backend?: string }).backend).toBe("antigravity");
    expect(updates.length).toBeGreaterThanOrEqual(2);
  });

  it("reports denied permission details and writes trace when agy acp ends empty after workspace-outside denial", async () => {
    const dir = await makeTempDir("delegation-denied");
    const fakeExe = process.platform === "win32" ? "C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe" : "/usr/local/bin/agy";
    const outsidePath = process.platform === "win32" ? "D:\\_outside_probe\\CHANGELOG.md" : "/outside_probe/CHANGELOG.md";
    const subagentDef: SubagentDefinition = {
      id: "sub-agy",
      name: "general-purpose",
      description: "用 agy 复核",
      systemPrompt: "Review carefully.",
      tools: "inherit",
      scope: "global",
      backend: "antigravity"
    };
    let capturedError = "";
    try {
      await runAntigravityDelegation({
        goal: "读取工作区外文件",
        role: "research",
        subagentDef,
        workspace: dir,
        agentDir: dir,
        agentId: "default",
        readConfig: () => ({ enabled: true, access: "workspace-write", executable: fakeExe }),
        readAccessMode: () => "full",
        searchDeps: { fileExists: () => true, isFile: () => true },
        startProcess: async () => createFakeHandle((req, emit) => {
          if (req.method === "initialize") {
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.17" } } })}\n` });
          } else if (req.method === "session/new") {
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { sessionId: "d-deny", models: { currentModelId: "gemini-4-neon-high", availableModels: [] }, modes: { currentModeId: "default", availableModes: [] } } })}\n` });
          } else if (req.method === "session/set_mode" || req.method === "session/close") {
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} })}\n` });
          } else if (req.method === "session/prompt") {
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "d-deny", update: { sessionUpdate: "tool_call", toolCallId: "t1", name: "edit_file", kind: "edit", title: "Edit outside" } } })}\n` });
            // 服务端发起越界写入权限请求 → 收到客户端 deny 后立即空返 end_turn（复现真机 agy acp 行为）
            emit({
              kind: "stdout",
              text: `${JSON.stringify({
                jsonrpc: "2.0",
                id: "perm-1",
                method: "session/request_permission",
                params: {
                  sessionId: "d-deny",
                  toolCall: { toolCallId: "t1", name: "edit_file", kind: "edit", args: { Path: outsidePath } },
                  options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }]
                }
              })}\n`
            });
            // 暂存 prompt 请求 id，等客户端回写 perm-1 的 deny 后再收尾
            (globalThis as Record<string, unknown>).__agyPendingPromptId = req.id;
          } else if (req.id === "perm-1") {
            const promptId = (globalThis as Record<string, unknown>).__agyPendingPromptId;
            delete (globalThis as Record<string, unknown>).__agyPendingPromptId;
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "d-deny", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" } } })}\n` });
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn", usage: { totalTokens: 1000 } } })}\n` });
          }
        }).handle
      });
    } catch (error) {
      capturedError = error instanceof Error ? error.message : String(error);
    }
    expect(capturedError).toContain("权限门拦截");
    expect(capturedError).toContain("edit_file");
    expect(capturedError).toContain(outsidePath);
    expect(capturedError).toContain("执行了 1 个步骤后");
    // 验证委派记录 JSONL 已落盘结构化诊断轨迹（含 steps 与 deniedPermissions）与人类可读错误正文
    const fileMatch = capturedError.match(/完整记录：(.+)$/u);
    expect(fileMatch?.[1]).toBeTruthy();
    const raw = readFileSync(fileMatch![1]!, "utf8");
    expect(raw).toContain("pidesktop.antigravity.trace");
    expect(raw).toContain("outside-workspace");
    expect(raw).toContain("权限门拦截");
  });

  it("probes Antigravity connection without running any prompt", async () => {
    const fakeExe = process.platform === "win32" ? "C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe" : "/usr/local/bin/agy";
    const disabled = await probeAntigravityConnection({
      config: { enabled: false, access: "read-only" },
      startProcess: async () => { throw new Error("should not spawn"); },
      cwd: "/ws"
    });
    expect(disabled.state).toBe("not-enabled");

    const seen: string[] = [];
    const ok = await probeAntigravityConnection({
      config: { enabled: true, access: "read-only", executable: fakeExe },
      cwd: "/ws",
      searchDeps: { fileExists: () => true, isFile: () => true },
      startProcess: async (opts) => {
        if (opts.args[0] === "--version") {
          const fake = createFakeHandle(() => undefined);
          setImmediate(() => {
            fake.emit({ kind: "stdout", text: "1.5.17\n" });
            fake.emit({ kind: "exit", code: 0 });
          });
          return fake.handle;
        }
        return createFakeHandle((req, emit) => {
          seen.push(String(req.method));
          if (req.method === "initialize") {
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.17" } } })}\n` });
          } else if (req.method === "session/new") {
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { sessionId: "probe-1", models: { currentModelId: "gemini-4-neon-high", availableModels: [{ modelId: "gemini-4-neon-high" }] } } })}\n` });
          } else if (req.method === "session/close") {
            emit({ kind: "stdout", text: `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} })}\n` });
          }
        }).handle;
      }
    });
    expect(ok.ok).toBe(true);
    expect(ok.version).toBe("1.5.17");
    expect(ok.currentModel).toBe("gemini-4-neon-high");
    expect(seen).toEqual(["initialize", "session/new", "session/close"]);
  });

  it("detects default Windows %LOCALAPPDATA%\\agy\\bin\\agy.exe and persists session bindings atomically", async () => {
    const found = detectAntigravityExecutable({
      platform: "win32",
      env: { PATH: "", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
      homeDir: "C:\\Users\\alice",
      fileExists: (p) => p.replaceAll("\\", "/") === "C:/Users/alice/AppData/Local/agy/bin/agy.exe"
    });
    expect(found?.replaceAll("\\", "/")).toBe("C:/Users/alice/AppData/Local/agy/bin/agy.exe");

    const dir = await makeTempDir("binding");
    const path = antigravitySessionBindingPath(dir, "m-1");
    writeAntigravitySessionBinding(path, {
      memberId: "m-1",
      memberName: "agy-1",
      workspace: dir,
      sessionId: "sess-xyz",
      cwd: dir,
      sandbox: "read-only",
      updatedAt: 100
    });
    expect(readAntigravitySessionBinding(path, { memberId: "m-1", workspace: dir })?.sessionId).toBe("sess-xyz");
    expect(readAntigravitySessionBinding(path, { memberId: "m-1", workspace: "/other" })).toBeUndefined();
  });
});

describe("antigravity settings & wiring contract", () => {
  it("round-trips settings.antigravity, subagent.backend, and team backend metadata", () => {
    const saved = { enabled: true, access: "workspace-write", executable: "C:\\agy.exe", model: "gemini-4-neon-high" } as const;
    expect(normalizeAntigravityCliConfig(saved)).toEqual(normalizeAntigravityCliSettings(saved));
    const migrated = migrateSettings({ antigravity: saved }).settings;
    expect(migrated.antigravity).toEqual(saved);
    expect(Object.keys(defaultSettings())).toContain("antigravity");
    expect(diffSettings(defaultSettings(), { ...defaultSettings(), antigravity: saved })).toEqual({ small: true, assets: false });

    const sub = normalizeSubagent({ id: "s1", name: "a", systemPrompt: "p", tools: "inherit", scope: "global", backend: "antigravity" });
    expect(sub.backend).toBe("antigravity");
    const piSub = normalizeSubagent({ id: "s2", name: "b", systemPrompt: "p", tools: "inherit", scope: "global" });
    expect(piSub.backend).toBeUndefined();

    expect(backendOfMemberConfig({
      mode: "antigravity",
      systemPrompt: "",
      tools: [],
      thinkingLevel: "medium",
      browserTools: false,
      antigravity: { executable: "C:\\agy.exe", sandbox: "read-only" }
    })).toBe("antigravity");

    const backend = new AntigravityTeamBackend({
      readConfig: () => ({ enabled: false, access: "read-only" }),
      startProcess: async () => { throw new Error("unused"); }
    });
    expect(backend.availability().available).toBe(false);
    expect(new AntigravityProcessBridge({ post: () => undefined })).toBeDefined();
  });

  it("wires main, utility, renderer, demo-api, and badges consistently", () => {
    const protocolSource = read("../shared/protocol.ts");
    const indexSource = read("index.ts");
    const runtimeSource = read("pi-runtime.ts");
    const subagentSettingsSource = read("../renderer/src/SubagentSettings.tsx");
    const storeSource = read("../renderer/src/store.ts");
    const demoApiSource = read("../renderer/src/demo-api.ts");
    const boardPartsSource = read("../renderer/src/components/TeamBoardParts.tsx");
    const delegationCardSource = read("../renderer/src/components/DelegationCard.tsx");

    expect(protocolSource).toMatch(/type: "antigravity\.settings\.save"/u);
    expect(protocolSource).toMatch(/type: "antigravity\.connection\.test"/u);
    expect(protocolSource).toMatch(/type: "antigravity-test-result"/u);
    expect(indexSource).toMatch(/antigravitySupervisor = new AntigravityProcessSupervisor/u);
    expect(indexSource).toMatch(/case "antigravity\.settings\.save":/u);
    expect(indexSource.match(/antigravitySupervisor\?\.shutdown\(\);/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(runtimeSource).toMatch(/if \(antigravityBridge\.handleMessage\(event\.data\)\) return;/u);
    expect(runtimeSource).toMatch(/antigravity: new AntigravityTeamBackend/u);
    expect(runtimeSource).toMatch(/runAntigravityDelegation:/u);
    expect(subagentSettingsSource).toMatch(/data-antigravity-card/u);
    expect(subagentSettingsSource).toMatch(/data-control="subagent-backend"/u);
    expect(storeSource).toMatch(/case "antigravity-test-result": \{/u);
    expect(demoApiSource).toMatch(/case "antigravity\.connection\.test":/u);
    expect(boardPartsSource).toMatch(/member\.backend === "antigravity"/u);
    expect(delegationCardSource).toMatch(/delegation\.backend === "antigravity"/u);
  });
});
