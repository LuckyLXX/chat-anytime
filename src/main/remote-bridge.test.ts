import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import type { DesktopSettings, RuntimeCommand, RuntimeSnapshot } from "../shared/protocol.js";
import {
  decryptEnvelope,
  encryptEnvelope,
  generateE2eeKeyBase64Url,
  isEncryptedEnvelope,
  type ClientAppFrame,
  type RelayFrame,
  type ServerAppFrame
} from "../shared/remote-protocol.js";
import { RemoteBridge } from "./remote-bridge.js";
import { RemoteWatchCoordinator } from "./remote-watch-coordinator.js";
import { defaultSettings } from "./settings.js";

function nextAppFrame(ws: WebSocket, e2eeKey?: string): Promise<ServerAppFrame> {
  return new Promise((resolve, reject) => {
    const onMsg = async (raw: WebSocket.RawData) => {
      cleanup();
      try {
        let parsed = JSON.parse(raw.toString()) as unknown;
        if (isEncryptedEnvelope(parsed)) {
          if (!e2eeKey) throw new Error("unexpected encrypted frame");
          parsed = JSON.parse(await decryptEnvelope(parsed, e2eeKey));
        }
        resolve(parsed as ServerAppFrame);
      } catch (err) {
        reject(err);
      }
    };
    const onErr = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      ws.off("message", onMsg);
      ws.off("error", onErr);
    };
    ws.on("message", onMsg);
    ws.on("error", onErr);
  });
}

async function sendAppFrame(ws: WebSocket, frame: ClientAppFrame, e2eeKey?: string): Promise<void> {
  const json = JSON.stringify(frame);
  if (e2eeKey) {
    const env = await encryptEnvelope(json, e2eeKey);
    ws.send(JSON.stringify(env));
    return;
  }
  ws.send(json);
}

describe("RemoteBridge", () => {
  const bridges: RemoteBridge[] = [];

  afterEach(() => {
    while (bridges.length) bridges.pop()?.dispose();
  });

  it("handles E2EE LAN auth, bootstrap, active/watched session updates, RPCs, and terminal cleanup", async () => {
    const e2eeKey = generateE2eeKeyBase64Url();
    const sentCommands: RuntimeCommand[] = [];
    const termCommands: unknown[] = [];

    const activeSnap: RuntimeSnapshot = {
      revision: 10,
      workspace: "D:\\work\\repo",
      agentId: "default",
      agentName: "Pi 主助手",
      sessionId: "s-active",
      model: { provider: "anthropic", id: "claude-sonnet-4" },
      thinkingLevel: "high",
      busy: false,
      status: "就绪",
      queuedMessages: [],
      messages: [
        { id: "m1", role: "user", timestamp: 1, blocks: [{ type: "text", text: "hello" }] }
      ],
      executions: [],
      backgroundProcesses: [],
      sessions: [
        {
          id: "s-active",
          path: "D:\\sessions\\s-active.jsonl",
          workspace: "D:\\work\\repo",
          agentId: "default",
          title: "测试会话",
          modifiedAt: 100,
          messageCount: 1
        }
      ],
      recentWorkspaces: [{ path: "D:\\work\\repo", openedAt: 100 }]
    };

    const settings: DesktopSettings = {
      ...defaultSettings(),
      remote: {
        enabled: true,
        lanPort: 0,
        deviceId: "pc-test-1",
        desktopName: "TestPC",
        e2ee: true,
        tokenConfigured: true
      }
    };

    const bridge = new RemoteBridge({
      getSettings: () => settings,
      getSecrets: () => ({ token: "tok-secret-1", e2eeKey, desktopSecret: "dsec-1" }),
      getDesktopMeta: () => ({ name: "TestPC", platform: "win32", version: "2.1.0" }),
      sendToRuntime: (cmd) => sentCommands.push(cmd),
      pushToDesktop: () => {},
      getLatestSnapshot: () => activeSnap,
      getLatestCatalog: () => ({ models: [{ provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", configured: true, input: ["text", "image"], imageInput: true }] }),
      getPendingPermissions: () => [],
      getPendingQuestions: () => [],
      listWorkspaceDirectory: async (ws) => ({ relativePath: "", entries: [{ name: "README.md", relativePath: "README.md", kind: "file" }] }),
      searchWorkspaceFiles: async () => ({ entries: [] }),
      readWorkspaceFilePreview: async (ws, rel) => ({ workspace: ws, relativePath: rel, name: "README.md", kind: "markdown", size: 12, content: "# Hello" }),
      handleTerminalCommand: (cmd) => termCommands.push(cmd),
      handleSshCommand: async () => ({ kind: "hosts", hosts: [], groups: [], connectedHostIds: [] }),
      watchCoordinator: new RemoteWatchCoordinator(),
      getLanAddresses: () => ["127.0.0.1"]
    });
    bridges.push(bridge);
    bridge.start();

    // Wait for random port bind
    await vi.waitFor(() => expect(bridge.status().lanListening).toBe(true));
    const lanUrl = bridge.status().lanUrls[0]!;
    expect(bridge.status().pairingUri).toContain("catmobile://pair?");

    const ws = new WebSocket(lanUrl);
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));

    const authOkP = nextAppFrame(ws, e2eeKey);
    await sendAppFrame(ws, {
      type: "auth.hello",
      v: 1,
      deviceId: "pc-test-1",
      token: "tok-secret-1",
      clientId: "mobile-1",
      clientName: "Pixel 9"
    }, e2eeKey);

    const authOk = await authOkP;
    expect(authOk.type).toBe("auth.ok");
    if (authOk.type !== "auth.ok") throw new Error("auth failed");
    expect(authOk.e2ee).toBe(true);
    expect(authOk.bootstrap.desktopName).toBe("TestPC");
    expect(authOk.bootstrap.sessions[0]?.id).toBe("s-active");

    // Subscribe to active session -> gets mapped snapshot even when pi-runtime wouldn't emit session.state
    const subP = nextAppFrame(ws, e2eeKey);
    await sendAppFrame(ws, {
      type: "rpc.req",
      reqId: "r1",
      method: "session.subscribe",
      params: { sessionId: "s-active" }
    }, e2eeKey);
    const subRes = await subP;
    expect(subRes).toMatchObject({ type: "rpc.res", reqId: "r1", ok: true });
    if (subRes.type === "rpc.res" && subRes.ok) {
      const result = subRes.result as { snapshot?: { sessionId: string } };
      expect(result.snapshot?.sessionId).toBe("s-active");
    }

    // Active state.patch propagates as session.patch to subscribed mobile client
    const patchP = nextAppFrame(ws, e2eeKey);
    bridge.handleRuntimeMessage({
      type: "state.patch",
      snapshot: { sessionId: "s-active", revision: 11, busy: true, status: "正在工作" }
    });
    const patchEvent = await patchP;
    expect(patchEvent).toMatchObject({
      type: "event",
      event: "session.patch",
      data: { sessionId: "s-active", baseRevision: 10, revision: 11, snapshot: { busy: true } }
    });

    // Read-only file preview RPC
    const fileP = nextAppFrame(ws, e2eeKey);
    await sendAppFrame(ws, {
      type: "rpc.req",
      reqId: "r2",
      method: "files.preview",
      params: { workspace: "D:\\work\\repo", relativePath: "README.md" }
    }, e2eeKey);
    const fileRes = await fileP;
    expect(fileRes).toMatchObject({
      type: "rpc.res",
      reqId: "r2",
      ok: true,
      result: { name: "README.md", content: "# Hello" }
    });

    // Terminal create + event routing + disconnect cleanup
    const termCreateP = nextAppFrame(ws, e2eeKey);
    await sendAppFrame(ws, {
      type: "rpc.req",
      reqId: "r3",
      method: "terminal.create",
      params: { terminalId: "t1", cols: 80, rows: 24 }
    }, e2eeKey);
    expect(await termCreateP).toMatchObject({ type: "rpc.res", reqId: "r3", ok: true });
    expect(termCommands[0]).toMatchObject({ type: "create", terminalId: "remote-pty:mobile-1:t1" });

    const termEvtP = nextAppFrame(ws, e2eeKey);
    bridge.handleTerminalEvent("remote-pty:mobile-1:t1", { type: "data", terminalId: "remote-pty:mobile-1:t1", data: "hi\r\n" });
    expect(await termEvtP).toEqual({
      type: "event",
      event: "terminal.event",
      data: { type: "data", terminalId: "t1", data: "hi\r\n" }
    });

    // Close socket -> kills remote PTY and releases watch
    ws.close();
    await vi.waitFor(() => {
      expect(termCommands.some((c) => (c as { type: string; terminalId: string }).type === "kill" && (c as { terminalId: string }).terminalId === "remote-pty:mobile-1:t1")).toBe(true);
      expect(sentCommands.some((c) => c.type === "session.watch" && !c.watch && c.sessionId === "s-active")).toBe(true);
    });
  });

  it("pushes status on relay peer-joined/left and kicks a peer via relay.kick", async () => {
    // relay 通道的 peer 在 app 层鉴权前就建了 transport；若 peer-joined/left 不推状态，
    // 「已连接设备」会只增不减，而 transport.close() 原本是空实现，失效 peer 无法释放。
    const fakeRelay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => fakeRelay.once("listening", () => resolve()));
    const relayPort = (fakeRelay.address() as { port: number }).port;

    const relayFrames: RelayFrame[] = [];
    fakeRelay.on("connection", (sock) => {
      sock.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as RelayFrame;
        relayFrames.push(frame);
        if (frame.type === "relay.register") {
          sock.send(JSON.stringify({ type: "relay.registered", deviceId: frame.deviceId } satisfies RelayFrame));
        }
      });
    });

    const pushed: Array<{ clients: number }> = [];
    const settings: DesktopSettings = {
      ...defaultSettings(),
      remote: {
        enabled: true,
        lanPort: 0,
        deviceId: "pc-relay-1",
        desktopName: "RelayPC",
        e2ee: true,
        tokenConfigured: true,
        relayUrl: `ws://127.0.0.1:${relayPort}/ws`
      }
    };

    const bridge = new RemoteBridge({
      getSettings: () => settings,
      getSecrets: () => ({ token: "tok-relay-1", e2eeKey: generateE2eeKeyBase64Url(), desktopSecret: "dsec-relay-1" }),
      getDesktopMeta: () => ({ name: "RelayPC", platform: "win32", version: "2.1.0" }),
      sendToRuntime: () => {},
      pushToDesktop: (message) => {
        if (message.type === "remote.status") pushed.push({ clients: message.status.clients.length });
      },
      getLatestSnapshot: () => undefined,
      getLatestCatalog: () => ({ models: [] }),
      getPendingPermissions: () => [],
      getPendingQuestions: () => [],
      listWorkspaceDirectory: async () => ({ relativePath: "", entries: [] }),
      searchWorkspaceFiles: async () => ({ entries: [] }),
      readWorkspaceFilePreview: async (ws, rel) => ({ workspace: ws, relativePath: rel, name: rel, kind: "text", size: 0, content: "" }),
      handleTerminalCommand: () => {},
      handleSshCommand: async () => ({ kind: "hosts", hosts: [], groups: [], connectedHostIds: [] }),
      watchCoordinator: new RemoteWatchCoordinator(),
      getLanAddresses: () => ["127.0.0.1"]
    });
    bridges.push(bridge);
    bridge.start();

    await vi.waitFor(() => expect(relayFrames.some((f) => f.type === "relay.register")).toBe(true));
    await vi.waitFor(() => expect(bridge.status().relayState).toBe("connected"));

    const pushedBefore = pushed.length;
    // peer 尚未完成 app 层鉴权，但 peer-joined 必须立即推一次状态
    const serverSock = [...fakeRelay.clients][0]!;
    serverSock.send(JSON.stringify({ type: "relay.peer-joined", peerId: "p_1" } satisfies RelayFrame));
    await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(pushedBefore));

    // 鉴权失败时必须让 relay 释放该 peer 的名额，否则失效 peer 会累积到上限
    // （之前 transport.close() 在 relay 通道是空实现，relay 侧名额永远不会释放）。
    serverSock.send(
      JSON.stringify({
        type: "relay.forward",
        peerId: "p_1",
        payload: JSON.stringify({ type: "auth.hello", v: 1, deviceId: "pc-relay-1", token: "wrong-token", clientId: "m1", clientName: "Phone" })
      } satisfies RelayFrame)
    );
    await vi.waitFor(() => {
      expect(relayFrames.some((f) => f.type === "relay.kick" && f.peerId === "p_1")).toBe(true);
    });

    // peer-left 也要推状态，界面数字才能回落
    const pushedBeforeLeft = pushed.length;
    serverSock.send(JSON.stringify({ type: "relay.peer-left", peerId: "p_1" } satisfies RelayFrame));
    await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(pushedBeforeLeft));

    fakeRelay.close();
  });

  it("sends encrypted auth.error before relay.kick when E2EE auth fails with wrong token", async () => {
    const e2eeKey = generateE2eeKeyBase64Url();
    const fakeRelay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => fakeRelay.once("listening", () => resolve()));
    const relayPort = (fakeRelay.address() as { port: number }).port;

    const relayFrames: RelayFrame[] = [];
    fakeRelay.on("connection", (sock) => {
      sock.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as RelayFrame;
        relayFrames.push(frame);
        if (frame.type === "relay.register") {
          sock.send(JSON.stringify({ type: "relay.registered", deviceId: frame.deviceId } satisfies RelayFrame));
        }
      });
    });

    const settings: DesktopSettings = {
      ...defaultSettings(),
      remote: {
        enabled: true,
        lanPort: 0,
        deviceId: "pc-relay-race",
        desktopName: "RelayRacePC",
        e2ee: true,
        tokenConfigured: true,
        relayUrl: `ws://127.0.0.1:${relayPort}/ws`
      }
    };

    const bridge = new RemoteBridge({
      getSettings: () => settings,
      getSecrets: () => ({ token: "good-token", e2eeKey, desktopSecret: "dsec-race" }),
      getDesktopMeta: () => ({ name: "RelayRacePC", platform: "win32", version: "2.1.0" }),
      sendToRuntime: () => {},
      pushToDesktop: () => {},
      getLatestSnapshot: () => undefined,
      getLatestCatalog: () => ({ models: [] }),
      getPendingPermissions: () => [],
      getPendingQuestions: () => [],
      listWorkspaceDirectory: async () => ({ relativePath: "", entries: [] }),
      searchWorkspaceFiles: async () => ({ entries: [] }),
      readWorkspaceFilePreview: async (ws, rel) => ({ workspace: ws, relativePath: rel, name: rel, kind: "text", size: 0, content: "" }),
      handleTerminalCommand: () => {},
      handleSshCommand: async () => ({ kind: "hosts", hosts: [], groups: [], connectedHostIds: [] }),
      watchCoordinator: new RemoteWatchCoordinator(),
      getLanAddresses: () => ["127.0.0.1"],
      relayHeartbeatIntervalMs: 0
    });
    bridges.push(bridge);
    bridge.start();

    await vi.waitFor(() => expect(bridge.status().relayState).toBe("connected"));
    const serverSock = [...fakeRelay.clients][0]!;
    serverSock.send(JSON.stringify({ type: "relay.peer-joined", peerId: "p_race" } satisfies RelayFrame));

    const encryptedHello = await encryptEnvelope(
      JSON.stringify({ type: "auth.hello", v: 1, deviceId: "pc-relay-race", token: "bad-token", clientId: "m1", clientName: "Phone" } satisfies ClientAppFrame),
      e2eeKey
    );
    serverSock.send(
      JSON.stringify({
        type: "relay.forward",
        peerId: "p_race",
        payload: JSON.stringify(encryptedHello)
      } satisfies RelayFrame)
    );

    await vi.waitFor(() => {
      expect(relayFrames.some((f) => f.type === "relay.kick" && f.peerId === "p_race")).toBe(true);
    });

    const forwardIdx = relayFrames.findIndex((f) => f.type === "relay.forward" && f.peerId === "p_race");
    const kickIdx = relayFrames.findIndex((f) => f.type === "relay.kick" && f.peerId === "p_race");
    expect(forwardIdx).toBeGreaterThanOrEqual(0);
    expect(forwardIdx).toBeLessThan(kickIdx);

    const forwardFrame = relayFrames[forwardIdx]!;
    if (forwardFrame.type !== "relay.forward") throw new Error("expected forward");
    const parsedEnv = JSON.parse(forwardFrame.payload) as unknown;
    expect(isEncryptedEnvelope(parsedEnv)).toBe(true);
    if (!isEncryptedEnvelope(parsedEnv)) throw new Error("expected envelope");
    const plain = JSON.parse(await decryptEnvelope(parsedEnv, e2eeKey)) as ServerAppFrame;
    expect(plain).toMatchObject({ type: "auth.error", code: "unauthorized" });

    fakeRelay.close();
  });

  it("reconnects when relay registration hangs past relayConnectTimeoutMs", async () => {
    const fakeRelay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => fakeRelay.once("listening", () => resolve()));
    const relayPort = (fakeRelay.address() as { port: number }).port;

    let attempts = 0;
    fakeRelay.on("connection", (sock) => {
      attempts += 1;
      const attempt = attempts;
      sock.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as RelayFrame;
        // 第一次模拟中转挂起不回 relay.registered；第二次正常回复
        if (frame.type === "relay.register" && attempt >= 2) {
          sock.send(JSON.stringify({ type: "relay.registered", deviceId: frame.deviceId } satisfies RelayFrame));
        }
      });
    });

    const settings: DesktopSettings = {
      ...defaultSettings(),
      remote: {
        enabled: true,
        lanPort: 0,
        deviceId: "pc-relay-timeout",
        desktopName: "TimeoutPC",
        e2ee: false,
        tokenConfigured: true,
        relayUrl: `ws://127.0.0.1:${relayPort}/ws`
      }
    };

    const bridge = new RemoteBridge({
      getSettings: () => settings,
      getSecrets: () => ({ token: "tok", desktopSecret: "dsec" }),
      getDesktopMeta: () => ({ name: "TimeoutPC", platform: "win32", version: "2.1.0" }),
      sendToRuntime: () => {},
      pushToDesktop: () => {},
      getLatestSnapshot: () => undefined,
      getLatestCatalog: () => ({ models: [] }),
      getPendingPermissions: () => [],
      getPendingQuestions: () => [],
      listWorkspaceDirectory: async () => ({ relativePath: "", entries: [] }),
      searchWorkspaceFiles: async () => ({ entries: [] }),
      readWorkspaceFilePreview: async (ws, rel) => ({ workspace: ws, relativePath: rel, name: rel, kind: "text", size: 0, content: "" }),
      handleTerminalCommand: () => {},
      handleSshCommand: async () => ({ kind: "hosts", hosts: [], groups: [], connectedHostIds: [] }),
      watchCoordinator: new RemoteWatchCoordinator(),
      getLanAddresses: () => ["127.0.0.1"],
      relayConnectTimeoutMs: 150,
      relayHeartbeatIntervalMs: 0
    });
    bridges.push(bridge);
    bridge.start();

    await vi.waitFor(() => expect(bridge.status().relayState).toBe("connected"), { timeout: 5_000 });
    expect(attempts).toBeGreaterThanOrEqual(2);

    fakeRelay.close();
  });

  it("stops reconnecting and preserves error state when relay rejects registration with unauthorized/secret_mismatch", async () => {
    const fakeRelay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => fakeRelay.once("listening", () => resolve()));
    const relayPort = (fakeRelay.address() as { port: number }).port;

    let attempts = 0;
    fakeRelay.on("connection", (sock) => {
      attempts += 1;
      sock.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as RelayFrame;
        if (frame.type === "relay.register") {
          sock.send(JSON.stringify({ type: "relay.error", code: "unauthorized", message: "访问密钥错误" } satisfies RelayFrame));
          sock.close(4001, "unauthorized");
        }
      });
    });

    const settings: DesktopSettings = {
      ...defaultSettings(),
      remote: {
        enabled: true,
        lanPort: 0,
        deviceId: "pc-relay-auth-fail",
        desktopName: "AuthFailPC",
        e2ee: false,
        tokenConfigured: true,
        relayUrl: `ws://127.0.0.1:${relayPort}/ws`
      }
    };

    const bridge = new RemoteBridge({
      getSettings: () => settings,
      getSecrets: () => ({ token: "tok", desktopSecret: "dsec", relayAccessKey: "bad-key" }),
      getDesktopMeta: () => ({ name: "AuthFailPC", platform: "win32", version: "2.1.0" }),
      sendToRuntime: () => {},
      pushToDesktop: () => {},
      getLatestSnapshot: () => undefined,
      getLatestCatalog: () => ({ models: [] }),
      getPendingPermissions: () => [],
      getPendingQuestions: () => [],
      listWorkspaceDirectory: async () => ({ relativePath: "", entries: [] }),
      searchWorkspaceFiles: async () => ({ entries: [] }),
      readWorkspaceFilePreview: async (ws, rel) => ({ workspace: ws, relativePath: rel, name: rel, kind: "text", size: 0, content: "" }),
      handleTerminalCommand: () => {},
      handleSshCommand: async () => ({ kind: "hosts", hosts: [], groups: [], connectedHostIds: [] }),
      watchCoordinator: new RemoteWatchCoordinator(),
      getLanAddresses: () => ["127.0.0.1"],
      relayHeartbeatIntervalMs: 0
    });
    bridges.push(bridge);
    bridge.start();

    await vi.waitFor(() => expect(bridge.status().relayState).toBe("error"), { timeout: 3_000 });
    expect(bridge.status().relayError).toBe("访问密钥错误");
    // 等待超过原 1.5s 退避窗口：绝不再发起第二次重连，且错误状态不被 "connecting" 冲掉
    await new Promise((resolve) => setTimeout(resolve, 1_800));
    expect(attempts).toBe(1);
    expect(bridge.status().relayState).toBe("error");
    expect(bridge.status().relayError).toBe("访问密钥错误");

    fakeRelay.close();
  });

  it("skips snapshot caching when disabled and bounds watched remoteSnapshots with LRU", () => {
    const settings: DesktopSettings = {
      ...defaultSettings(),
      remote: { enabled: false, lanPort: 0, deviceId: "pc-off", desktopName: "OffPC", e2ee: false, tokenConfigured: false }
    };
    const watchCoordinator = new RemoteWatchCoordinator();
    const bridge = new RemoteBridge({
      getSettings: () => settings,
      getSecrets: () => ({}),
      getDesktopMeta: () => ({ name: "OffPC", platform: "win32", version: "2.1.0" }),
      sendToRuntime: () => {},
      pushToDesktop: () => {},
      getLatestSnapshot: () => undefined,
      getLatestCatalog: () => ({ models: [] }),
      getPendingPermissions: () => [],
      getPendingQuestions: () => [],
      listWorkspaceDirectory: async () => ({ relativePath: "", entries: [] }),
      searchWorkspaceFiles: async () => ({ entries: [] }),
      readWorkspaceFilePreview: async (ws, rel) => ({ workspace: ws, relativePath: rel, name: rel, kind: "text", size: 0, content: "" }),
      handleTerminalCommand: () => {},
      handleSshCommand: async () => ({ kind: "hosts", hosts: [], groups: [], connectedHostIds: [] }),
      watchCoordinator,
      getLanAddresses: () => ["127.0.0.1"]
    });
    bridges.push(bridge);

    const makeSnap = (id: string, revision: number): RuntimeSnapshot => ({
      revision,
      workspace: "D:\\work\\repo",
      agentId: "default",
      agentName: "Pi",
      sessionId: id,
      thinkingLevel: "off",
      busy: false,
      status: "就绪",
      queuedMessages: [],
      messages: [{ id: `m-${id}`, role: "user", timestamp: 1, blocks: [{ type: "text", text: "hi" }] }],
      executions: [],
      backgroundProcesses: [],
      sessions: [{ id, path: `D:\\s\\${id}.jsonl`, workspace: "D:\\work\\repo", agentId: "default", title: id, modifiedAt: 1, messageCount: 1 }],
      recentWorkspaces: []
    });

    // 关闭状态下：不缓存 activeSnapshot / remoteSnapshots / paneSnapshots
    bridge.handleRuntimeMessage({ type: "state", snapshot: makeSnap("s-off", 1) });
    const internal = bridge as unknown as {
      activeSnapshot?: RuntimeSnapshot;
      remoteSnapshots: Map<string, unknown>;
      paneSnapshots: Map<string, unknown>;
      lastSessionSummaryById: Map<string, unknown>;
    };
    expect(internal.activeSnapshot).toBeUndefined();
    expect(internal.remoteSnapshots.size).toBe(0);
    expect(internal.paneSnapshots.size).toBe(0);
    expect(internal.lastSessionSummaryById.size).toBe(0);

    // 启用但无人订阅该会话：不缓存 remoteSnapshots
    settings.remote!.enabled = true;
    bridge.handleRuntimeMessage({ type: "state", snapshot: makeSnap("s-unwatched", 2) });
    expect(internal.remoteSnapshots.size).toBe(0);

    // 订阅 8 个不同会话：remoteSnapshots 受 LRU 6 条上限约束
    for (let i = 1; i <= 8; i += 1) {
      const sid = `s-w-${i}`;
      watchCoordinator.subscribeRemote("mobile-1", sid);
      bridge.handleRuntimeMessage({ type: "state", snapshot: makeSnap(sid, 10 + i) });
    }
    expect(internal.remoteSnapshots.size).toBe(6);
    expect(internal.remoteSnapshots.has("s-w-1")).toBe(false);
    expect(internal.remoteSnapshots.has("s-w-8")).toBe(true);
  });
});
