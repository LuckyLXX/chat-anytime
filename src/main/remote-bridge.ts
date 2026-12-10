import { randomUUID, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import { basename } from "node:path";
import QRCode from "qrcode";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { applyRuntimeStatePatch, applySessionStatePatch } from "../shared/snapshot-patch.js";
import type {
  AutomationConfig,
  AutomationQueueState,
  AutomationRunRecord,
  AutomationTask,
  ChatMessage,
  DesktopSettings,
  ModelOption,
  PermissionRequest,
  QuestionRequest,
  RuntimeCommand,
  RuntimeMessage,
  RuntimeSnapshot,
  SessionPaneSnapshot,
  SessionSummary,
  SshCommand,
  SshCommandResult,
  SshEventData,
  TerminalCommand,
  TerminalEventData,
  ToolExecution,
  WorkspaceDirectoryListing,
  WorkspaceFilePreview,
  WorkspaceFileSearchResult
} from "../shared/protocol.js";
import type { RemoteBridgeStatus, RemoteClientInfo } from "../shared/remote.js";
import {
  decryptEnvelope,
  encodePairingUri,
  encryptEnvelope,
  isEncryptedEnvelope,
  type ClientAppFrame,
  type RelayFrame,
  type RemoteAutomationSnapshot,
  type RemoteBootstrap,
  type RemoteChatMessage,
  type RemoteEventName,
  type RemoteEventSchema,
  type RemoteFilePreview,
  type RemoteModelOption,
  type RemotePermissionRequest,
  type RemoteQuestionRequest,
  type RemoteRpcMethod,
  type RemoteRpcSchema,
  type RemoteSessionPatch,
  type RemoteSessionSnapshot,
  type RemoteSessionSummary,
  type RemoteSshEvent,
  type RemoteTerminalEvent,
  type RemoteToolExecution,
  type RemoteWorkspaceInfo,
  type ServerAppFrame
} from "../shared/remote-protocol.js";
import { RemoteWatchCoordinator } from "./remote-watch-coordinator.js";

export interface RemoteBridgeSecrets {
  token?: string;
  e2eeKey?: string;
  desktopSecret?: string;
  relayAccessKey?: string;
}

export interface RemoteBridgeSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
  ping?(): void;
  on(event: "open", cb: () => void): unknown;
  on(event: "message", cb: (data: RawData) => void): unknown;
  on(event: "close", cb: () => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  on(event: "ping" | "pong", cb: () => void): unknown;
}

export interface RemoteBridgeDeps {
  getSettings(): DesktopSettings;
  getSecrets(): RemoteBridgeSecrets;
  getDesktopMeta(): { name: string; platform: string; version: string };
  sendToRuntime(command: RuntimeCommand): void;
  pushToDesktop(message: RuntimeMessage): void;
  getLatestSnapshot(): RuntimeSnapshot | undefined;
  getLatestCatalog(): { models: ModelOption[] } | undefined;
  getPendingPermissions(): PermissionRequest[];
  getPendingQuestions(): QuestionRequest[];
  listWorkspaceDirectory(workspace: string, relativePath?: string): Promise<WorkspaceDirectoryListing>;
  searchWorkspaceFiles(workspace: string, query: string): Promise<WorkspaceFileSearchResult>;
  readWorkspaceFilePreview(workspace: string, relativePath: string): Promise<WorkspaceFilePreview>;
  handleTerminalCommand(command: TerminalCommand): void;
  handleSshCommand(command: SshCommand): SshCommandResult | Promise<SshCommandResult>;
  watchCoordinator: RemoteWatchCoordinator;
  getLanAddresses?: () => string[];
  createRelaySocket?: (url: string) => RemoteBridgeSocketLike;
  relayHeartbeatIntervalMs?: number;
  relayConnectTimeoutMs?: number;
  log?: (level: "info" | "warn", message: string) => void;
}

interface PeerTransport {
  id: string;
  channel: "lan" | "relay";
  sendRaw(text: string): void;
  close(code?: number, reason?: string): void;
}

interface AuthenticatedPeer {
  transportId: string;
  clientId: string;
  clientName: string;
  channel: "lan" | "relay";
  connectedAt: number;
  transport: PeerTransport;
  ptys: Set<string>;
  sshTabs: Set<string>;
}

interface PendingRpc<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function rawToString(raw: RawData): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  return raw.toString("utf8");
}

export function defaultLanAddresses(): string[] {
  const ifaces = networkInterfaces();
  const preferred: string[] = [];
  const fallback: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (entry.address.startsWith("169.254.")) continue;
      if (entry.address.startsWith("192.168.") || entry.address.startsWith("10.")) {
        preferred.push(entry.address);
      } else {
        fallback.push(entry.address);
      }
    }
  }
  return [...new Set([...preferred, ...fallback])];
}

function formatToolSummary(exec: ToolExecution): string | undefined {
  if (exec.changedFile?.relativePath) return exec.changedFile.relativePath;
  if (exec.changedFiles?.[0]?.relativePath) return exec.changedFiles[0].relativePath;
  if (exec.args && typeof exec.args === "object") {
    const args = exec.args as Record<string, unknown>;
    for (const key of ["command", "path", "relativePath", "query", "url"]) {
      const val = args[key];
      if (typeof val === "string" && val.trim()) return val.trim().slice(0, 120);
    }
  }
  return undefined;
}

function mapToolExecution(exec: ToolExecution): RemoteToolExecution {
  return {
    id: exec.id,
    name: exec.name,
    status: exec.status === "completed" ? "done" : exec.status,
    summary: formatToolSummary(exec),
    output: exec.output,
    patch: exec.patch,
    startedAt: exec.startedAt,
    endedAt: exec.completedAt,
    killable: exec.status === "running" && (exec.name === "bash" || exec.name === "powershell"),
    ...(exec.changedFiles ? { changedFiles: exec.changedFiles.map((f) => f.relativePath) } : {})
  };
}

function mapChatMessage(msg: ChatMessage): RemoteChatMessage {
  return {
    id: msg.id,
    ...(msg.uuid ? { uuid: msg.uuid } : {}),
    role: msg.role,
    timestamp: msg.timestamp,
    blocks: msg.blocks,
    ...(msg.attachments ? { attachments: msg.attachments } : {}),
    ...(msg.streaming !== undefined ? { streaming: msg.streaming } : {}),
    ...(msg.error ? { error: msg.error } : {}),
    ...(msg.aborted !== undefined ? { aborted: msg.aborted } : {})
  };
}

function mapSessionSnapshot(snap: RuntimeSnapshot | SessionPaneSnapshot, sessionIdOverride?: string): RemoteSessionSnapshot | undefined {
  const sid = sessionIdOverride ?? snap.sessionId;
  if (!sid) return undefined;
  return {
    revision: snap.revision ?? 0,
    sessionId: sid,
    ...(snap.sessionFile ? { sessionFile: snap.sessionFile } : {}),
    ...(snap.workspace ? { workspace: snap.workspace } : {}),
    ...(snap.agentId ? { agentId: snap.agentId } : {}),
    ...(snap.agentName ? { agentName: snap.agentName } : {}),
    ...(snap.readOnlyReason ? { readOnlyReason: snap.readOnlyReason } : {}),
    ...(snap.model ? { model: snap.model } : {}),
    thinkingLevel: snap.thinkingLevel,
    busy: snap.busy,
    status: snap.status,
    ...(snap.planMode !== undefined ? { planMode: snap.planMode } : {}),
    messages: snap.messages.map(mapChatMessage),
    executions: snap.executions.map(mapToolExecution),
    queuedMessages: snap.queuedMessages.map((q) => ({
      kind: q.kind,
      index: q.index,
      text: q.text,
      ...(q.imageCount !== undefined ? { imageCount: q.imageCount } : {})
    }))
  };
}

function mapPermission(req: PermissionRequest): RemotePermissionRequest {
  return {
    id: req.id,
    ...(req.principal?.sessionId ? { sessionId: req.principal.sessionId } : {}),
    toolName: req.toolName,
    summary: req.summary,
    args: req.args,
    risk: req.risk
  };
}

function mapQuestion(req: QuestionRequest): RemoteQuestionRequest {
  return {
    id: req.id,
    sessionId: req.sessionId,
    toolCallId: req.toolCallId,
    questions: req.questions
  };
}

function formatScheduleText(task: AutomationTask): string {
  const s = task.schedule;
  if (s.kind === "cron") return s.cron;
  if (s.kind === "after") return `延时 ${s.afterSeconds}s`;
  return new Date(s.scheduledAt).toLocaleString();
}

function renderQrSvg(text: string): string | undefined {
  try {
    const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
    const size = qr.modules.size;
    const data = qr.modules.data;
    const margin = 2;
    const viewSize = size + margin * 2;
    const parts: string[] = [];
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (data[r * size + c]) {
          parts.push(`<rect x="${c + margin}" y="${r + margin}" width="1" height="1"/>`);
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="184" height="184" shape-rendering="crispEdges"><rect width="${viewSize}" height="${viewSize}" fill="#ffffff"/><g fill="#18181b">${parts.join("")}</g></svg>`;
  } catch {
    return undefined;
  }
}

export class RemoteBridge {
  private readonly deps: RemoteBridgeDeps;

  private lanWss?: WebSocketServer;
  private lanListening = false;
  private lanBoundPort = 0;
  private lanError?: string;

  private relaySocket?: RemoteBridgeSocketLike;
  private relayState: "off" | "connecting" | "connected" | "error" = "off";
  private relayError?: string;
  private relayReconnectTimer?: ReturnType<typeof setTimeout>;
  private relayConnectTimer?: ReturnType<typeof setTimeout>;
  private relayHeartbeatTimer?: ReturnType<typeof setInterval>;
  private relayAlive = false;
  private relayBackoffMs = 1500;
  private relayAuthFailed = false;
  private disposed = false;

  private readonly transports = new Map<string, PeerTransport>();
  private readonly peers = new Map<string, AuthenticatedPeer>();
  private readonly socketByTransportId = new Map<string, WebSocket>();

  // 会话缓存：合并 active 通道与 session.state 通道（有界 LRU，仅在启用远程且存在订阅时按需维护）
  private static readonly SNAPSHOT_CACHE_LIMIT = 6;
  private activeSnapshot?: RuntimeSnapshot;
  private readonly paneSnapshots = new Map<string, SessionPaneSnapshot>();
  private readonly remoteSnapshots = new Map<string, RemoteSessionSnapshot>();
  private readonly lastSessionSummaryById = new Map<string, SessionSummary>();

  // 自动化缓存
  private automationTasks: AutomationTask[] = [];
  private automationRuns: AutomationRunRecord[] = [];
  private automationConfig: AutomationConfig = { maxConcurrent: 2, defaultTimeoutMinutes: 30 };
  private automationQueue: AutomationQueueState = { active: [], queued: [] };

  // 异步命令回调关联
  private readonly pendingSessionNew = new Map<string, PendingRpc<{ sessionId: string }>>();
  private readonly pendingSessionSearch = new Map<string, PendingRpc<RemoteRpcSchema["session.search"]["result"]>>();
  private readonly pendingTranscript = new Map<string, PendingRpc<{ messages: RemoteChatMessage[]; live?: boolean }>>();

  constructor(deps: RemoteBridgeDeps) {
    this.deps = deps;
  }

  start(): void {
    this.disposed = false;
    const settings = this.deps.getSettings().remote;
    if (!settings?.enabled) {
      this.stopAllTransports();
      this.pushStatus();
      return;
    }

    this.ensureLanServer(settings.lanPort);
    if (settings.relayUrl) {
      this.ensureRelayConnection(settings.relayUrl);
    } else {
      this.stopRelay();
    }
    this.pushStatus();
  }

  restart(): void {
    this.stopAllTransports();
    this.start();
  }

  dispose(): void {
    this.disposed = true;
    this.stopAllTransports();
    for (const p of this.pendingSessionNew.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("RemoteBridge 已关闭"));
    }
    this.pendingSessionNew.clear();
    for (const p of this.pendingSessionSearch.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("RemoteBridge 已关闭"));
    }
    this.pendingSessionSearch.clear();
    for (const p of this.pendingTranscript.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("RemoteBridge 已关闭"));
    }
    this.pendingTranscript.clear();
  }

  status(): RemoteBridgeStatus {
    const settings = this.deps.getSettings().remote;
    const secrets = this.deps.getSecrets();
    const enabled = settings?.enabled === true;
    const port = this.lanBoundPort || settings?.lanPort || 18765;
    const ips = (this.deps.getLanAddresses ?? defaultLanAddresses)();
    const lanUrls = this.lanListening ? ips.map((ip) => `ws://${ip}:${port}`) : [];

    let pairingUri: string | undefined;
    let pairingQrSvg: string | undefined;
    if (enabled && settings?.deviceId && secrets.token) {
      pairingUri = encodePairingUri({
        v: 1,
        deviceId: settings.deviceId,
        token: secrets.token,
        ...(lanUrls[0] ? { lanUrl: lanUrls[0] } : {}),
        ...(settings.relayUrl ? { relayUrl: settings.relayUrl } : {}),
        ...(settings.e2ee && secrets.e2eeKey ? { e2eeKey: secrets.e2eeKey } : {}),
        desktopName: settings.desktopName || this.deps.getDesktopMeta().name
      });
      pairingQrSvg = renderQrSvg(pairingUri);
    }

    const clients: RemoteClientInfo[] = [...this.peers.values()].map((p) => ({
      clientId: p.clientId,
      clientName: p.clientName,
      channel: p.channel,
      connectedAt: p.connectedAt
    }));

    return {
      enabled,
      lanListening: this.lanListening,
      lanUrls,
      ...(this.lanError ? { lanError: this.lanError } : {}),
      relayState: enabled && settings?.relayUrl ? this.relayState : "off",
      ...(this.relayError ? { relayError: this.relayError } : {}),
      clients,
      ...(pairingUri ? { pairingUri } : {}),
      ...(pairingQrSvg ? { pairingQrSvg } : {})
    };
  }

  private isRemoteActive(): boolean {
    return this.deps.getSettings().remote?.enabled === true || this.peers.size > 0 || this.transports.size > 0;
  }

  private setLru<T>(map: Map<string, T>, key: string, value: T, limit = RemoteBridge.SNAPSHOT_CACHE_LIMIT): void {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > limit) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  /** 由 main/index.ts 在收到 utility 消息时调用（不吞掉桌面端消息）。 */
  handleRuntimeMessage(message: RuntimeMessage): void {
    switch (message.type) {
      case "state":
        if (!this.isRemoteActive()) break;
        this.activeSnapshot = message.snapshot;
        this.indexSummaries(message.snapshot.sessions);
        this.syncActiveToWatchers(message.snapshot, true);
        if (this.peers.size > 0) {
          this.broadcast("sessions.updated", {
            sessions: this.buildSessionSummaries(message.snapshot.sessions),
            ...(message.snapshot.sessionId ? { activeSessionId: message.snapshot.sessionId } : {})
          });
        }
        break;
      case "state.recovery":
        if (!this.isRemoteActive()) break;
        this.activeSnapshot = message.snapshot;
        this.indexSummaries(message.snapshot.sessions);
        this.syncActiveToWatchers(message.snapshot, true);
        break;
      case "state.patch": {
        if (!this.isRemoteActive()) break;
        const baseActive = this.activeSnapshot ?? this.deps.getLatestSnapshot();
        if (baseActive) {
          const prevActiveId = baseActive.sessionId;
          const prevMessages = baseActive.messages;
          const prevExecs = baseActive.executions;
          const next = applyRuntimeStatePatch(baseActive, message);
          if (next) {
            this.activeSnapshot = next;
            if (next.sessions) this.indexSummaries(next.sessions);
            this.syncActivePatchToWatchers(prevActiveId, prevMessages, prevExecs, next, message);
          }
        }
        break;
      }
      case "state.resume.patch": {
        if (!this.isRemoteActive()) break;
        const baseActive = this.activeSnapshot ?? this.deps.getLatestSnapshot();
        if (baseActive && baseActive.sessionId === message.sessionId) {
          const prevActiveId = baseActive.sessionId;
          const prevMessages = baseActive.messages;
          const prevExecs = baseActive.executions;
          const next = applyRuntimeStatePatch(baseActive, message);
          if (next) {
            this.activeSnapshot = next;
            this.syncActivePatchToWatchers(prevActiveId, prevMessages, prevExecs, next, message);
          }
        }
        break;
      }
      case "session.state": {
        if (!this.isRemoteActive()) break;
        const sid = message.snapshot.sessionId;
        if (!sid) break;
        if (this.deps.watchCoordinator.clientsWatching(sid).length === 0) {
          this.paneSnapshots.delete(sid);
          this.remoteSnapshots.delete(sid);
          break;
        }
        this.setLru(this.paneSnapshots, sid, message.snapshot);
        const remote = mapSessionSnapshot(message.snapshot);
        if (remote) {
          this.setLru(this.remoteSnapshots, remote.sessionId, remote);
          this.broadcastToSessionWatchers(remote.sessionId, "session.snapshot", { snapshot: remote });
        }
        break;
      }
      case "session.state.patch": {
        if (!this.isRemoteActive()) break;
        const sid = message.snapshot.sessionId;
        if (sid) {
          if (this.deps.watchCoordinator.clientsWatching(sid).length === 0) {
            this.paneSnapshots.delete(sid);
            this.remoteSnapshots.delete(sid);
            break;
          }
          const prev = this.paneSnapshots.get(sid);
          if (prev) {
            const next = applySessionStatePatch(prev, message);
            if (next) {
              this.setLru(this.paneSnapshots, sid, next);
              const prevRemote = this.remoteSnapshots.get(sid);
              const nextRemote = mapSessionSnapshot(next);
              if (nextRemote) {
                this.setLru(this.remoteSnapshots, sid, nextRemote);
                if (prevRemote) {
                  this.broadcastToSessionWatchers(sid, "session.patch", {
                    sessionId: sid,
                    baseRevision: prevRemote.revision,
                    revision: nextRemote.revision,
                    snapshot: {
                      ...(nextRemote.model ? { model: nextRemote.model } : {}),
                      thinkingLevel: nextRemote.thinkingLevel,
                      busy: nextRemote.busy,
                      status: nextRemote.status,
                      planMode: nextRemote.planMode,
                      queuedMessages: nextRemote.queuedMessages
                    },
                    ...(message.messages ? {
                      messages: {
                        ...(message.messages.reset ? { reset: message.messages.reset.map(mapChatMessage) } : {}),
                        ...(message.messages.append ? { append: message.messages.append.map(mapChatMessage) } : {}),
                        ...(message.messages.truncateTo !== undefined ? { truncateTo: message.messages.truncateTo } : {}),
                        ...(message.messages.replaceFrom !== undefined ? { replaceFrom: message.messages.replaceFrom } : {}),
                        ...(message.messages.items ? { items: message.messages.items.map(mapChatMessage) } : {})
                      }
                    } : {}),
                    ...(message.executions ? {
                      executions: {
                        ...(message.executions.reset ? { reset: message.executions.reset.map(mapToolExecution) } : {}),
                        ...(message.executions.upsert ? { upsert: message.executions.upsert.map(mapToolExecution) } : {}),
                        ...(message.executions.remove ? { remove: message.executions.remove } : {})
                      }
                    } : {})
                  });
                } else {
                  this.broadcastToSessionWatchers(sid, "session.snapshot", { snapshot: nextRemote });
                }
              }
            }
          }
        }
        break;
      }
      case "sessions.live": {
        if (!this.isRemoteActive() || this.peers.size === 0) break;
        const latest = this.activeSnapshot ?? this.deps.getLatestSnapshot();
        if (latest?.sessions) {
          const liveMap = new Map(message.sessions.map((s) => [s.sessionId, s]));
          const merged = latest.sessions.map((s) => {
            const live = liveMap.get(s.id);
            return live ? { ...s, runStatus: live.runStatus } : s;
          });
          const summaries = this.buildSessionSummaries(merged).map((item) => {
            const live = liveMap.get(item.id);
            return live?.status ? { ...item, preview: live.status } : item;
          });
          this.broadcast("sessions.updated", {
            sessions: summaries,
            ...(latest.sessionId ? { activeSessionId: latest.sessionId } : {})
          });
        }
        break;
      }
      case "permission":
        this.broadcast("permission.added", { request: mapPermission(message.request) });
        break;
      case "permission.dismiss":
        this.broadcast("permission.dismissed", { id: message.id });
        break;
      case "question":
        this.broadcast("question.added", { request: mapQuestion(message.request) });
        break;
      case "question.dismiss":
        this.broadcast("question.dismissed", { id: message.id });
        break;
      case "automation":
        this.automationTasks = message.tasks;
        this.broadcast("automation.updated", this.buildAutomationSnapshot());
        break;
      case "automation-runs":
        this.automationRuns = message.runs;
        this.broadcast("automation.updated", this.buildAutomationSnapshot());
        break;
      case "automation-config":
        this.automationConfig = message.config;
        this.broadcast("automation.updated", this.buildAutomationSnapshot());
        break;
      case "automation-queue":
        this.automationQueue = message.queue;
        this.broadcast("automation.updated", this.buildAutomationSnapshot());
        break;
      case "automation-run":
        this.broadcast("automation.runEvent", {
          id: message.id,
          status: message.status,
          ...(message.taskName ? { taskName: message.taskName } : {}),
          ...(message.runId ? { runId: message.runId } : {}),
          ...(message.message ? { message: message.message } : {})
        });
        break;
      case "resources":
        this.automationTasks = message.resources.automation ?? this.automationTasks;
        this.automationRuns = message.resources.automationRuns ?? this.automationRuns;
        if (message.resources.automationConfig) this.automationConfig = message.resources.automationConfig;
        if (message.resources.automationQueue) this.automationQueue = message.resources.automationQueue;
        this.broadcast("automation.updated", this.buildAutomationSnapshot());
        break;
      case "session.new-result": {
        const p = this.pendingSessionNew.get(message.requestId);
        if (p) {
          clearTimeout(p.timer);
          this.pendingSessionNew.delete(message.requestId);
          if (message.ok) p.resolve({ sessionId: message.sessionId });
          else p.reject(new Error(message.error));
        }
        break;
      }
      case "session.search-result": {
        const p = this.pendingSessionSearch.get(message.requestId);
        if (p && message.done) {
          clearTimeout(p.timer);
          this.pendingSessionSearch.delete(message.requestId);
          if (message.error) p.reject(new Error(message.error));
          else {
            p.resolve({
              hits: message.hits.map((h) => ({
                sessionId: h.sessionId,
                path: h.path,
                title: h.title,
                workspace: h.workspace,
                agentId: h.agentId,
                modifiedAt: h.modifiedAt,
                timestamp: h.timestamp,
                role: h.role,
                snippet: h.snippet
              })),
              scanned: message.scanned,
              total: message.total
            });
          }
        }
        break;
      }
      case "automation.run.transcript-result": {
        const p = this.pendingTranscript.get(message.key);
        if (p) {
          clearTimeout(p.timer);
          this.pendingTranscript.delete(message.key);
          p.resolve({
            messages: message.messages.map(mapChatMessage),
            ...(message.live !== undefined ? { live: message.live } : {})
          });
        }
        break;
      }
      case "automation.run.transcript-error": {
        const p = this.pendingTranscript.get(message.key);
        if (p) {
          clearTimeout(p.timer);
          this.pendingTranscript.delete(message.key);
          p.reject(new Error(message.message));
        }
        break;
      }
      case "error":
        this.broadcast("error", { message: message.message });
        break;
      default:
        break;
    }
  }

  /** 将本地 PTY 终端事件定向转发给对应远程客户端。 */
  handleTerminalEvent(terminalId: string, event: TerminalEventData): void {
    const parsed = this.parseNamespacedTerminalId("remote-pty:", terminalId);
    if (!parsed) return;
    const peer = this.findPeerByClientId(parsed.clientId);
    if (!peer) return;
    const out: RemoteTerminalEvent = { ...event, terminalId: parsed.localId };
    this.sendAppFrame(peer.transport, {
      type: "event",
      event: "terminal.event",
      data: out
    });
  }

  /** 将 SSH 终端事件定向转发给对应远程客户端。 */
  handleSshEvent(terminalId: string, event: SshEventData): void {
    const parsed = this.parseNamespacedTerminalId("remote-ssh:", terminalId);
    if (!parsed) return;
    const peer = this.findPeerByClientId(parsed.clientId);
    if (!peer) return;
    if (
      event.type !== "data" &&
      event.type !== "status" &&
      event.type !== "error" &&
      event.type !== "fingerprint" &&
      event.type !== "password-required"
    ) {
      return;
    }
    const out: RemoteSshEvent = { ...event, terminalId: parsed.localId } as RemoteSshEvent;
    this.sendAppFrame(peer.transport, {
      type: "event",
      event: "ssh.event",
      data: out
    });
  }

  private parseNamespacedTerminalId(prefix: string, fullId: string): { clientId: string; localId: string } | undefined {
    if (!fullId.startsWith(prefix)) return undefined;
    const rest = fullId.slice(prefix.length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return undefined;
    return { clientId: rest.slice(0, sep), localId: rest.slice(sep + 1) };
  }

  private findPeerByClientId(clientId: string): AuthenticatedPeer | undefined {
    for (const peer of this.peers.values()) {
      if (peer.clientId === clientId) return peer;
    }
    return undefined;
  }

  private indexSummaries(sessions: SessionSummary[]): void {
    this.lastSessionSummaryById.clear();
    for (const s of sessions) {
      this.lastSessionSummaryById.set(s.id, s);
    }
  }

  private syncActiveToWatchers(snap: RuntimeSnapshot, forceSnapshot: boolean): void {
    if (!snap.sessionId) return;
    if (this.deps.watchCoordinator.clientsWatching(snap.sessionId).length === 0) {
      this.remoteSnapshots.delete(snap.sessionId);
      return;
    }
    const remote = mapSessionSnapshot(snap);
    if (!remote) return;
    this.setLru(this.remoteSnapshots, remote.sessionId, remote);
    if (forceSnapshot) {
      this.broadcastToSessionWatchers(remote.sessionId, "session.snapshot", { snapshot: remote });
    }
  }

  private syncActivePatchToWatchers(
    prevSessionId: string | undefined,
    _prevMessages: readonly ChatMessage[],
    _prevExecs: readonly ToolExecution[],
    next: RuntimeSnapshot,
    patch: Extract<RuntimeMessage, { type: "state.patch" | "state.resume.patch" }>
  ): void {
    const sid = next.sessionId;
    if (!sid) return;
    if (this.deps.watchCoordinator.clientsWatching(sid).length === 0) {
      this.remoteSnapshots.delete(sid);
      return;
    }
    const prevRemote = this.remoteSnapshots.get(sid);
    const nextRemote = mapSessionSnapshot(next);
    if (!nextRemote) return;
    this.setLru(this.remoteSnapshots, sid, nextRemote);

    if (!prevRemote || prevSessionId !== sid) {
      this.broadcastToSessionWatchers(sid, "session.snapshot", { snapshot: nextRemote });
      return;
    }

    const remotePatch: RemoteSessionPatch = {
      sessionId: sid,
      baseRevision: prevRemote.revision,
      revision: nextRemote.revision,
      snapshot: {
        ...(nextRemote.model ? { model: nextRemote.model } : {}),
        thinkingLevel: nextRemote.thinkingLevel,
        busy: nextRemote.busy,
        status: nextRemote.status,
        planMode: nextRemote.planMode,
        queuedMessages: nextRemote.queuedMessages
      },
      ...(patch.messages ? {
        messages: {
          ...(patch.messages.reset ? { reset: patch.messages.reset.map(mapChatMessage) } : {}),
          ...(patch.messages.append ? { append: patch.messages.append.map(mapChatMessage) } : {}),
          ...(patch.messages.truncateTo !== undefined ? { truncateTo: patch.messages.truncateTo } : {}),
          ...(patch.messages.replaceFrom !== undefined ? { replaceFrom: patch.messages.replaceFrom } : {}),
          ...(patch.messages.items ? { items: patch.messages.items.map(mapChatMessage) } : {})
        }
      } : {}),
      ...(patch.executions ? {
        executions: {
          ...(patch.executions.reset ? { reset: patch.executions.reset.map(mapToolExecution) } : {}),
          ...(patch.executions.upsert ? { upsert: patch.executions.upsert.map(mapToolExecution) } : {}),
          ...(patch.executions.remove ? { remove: patch.executions.remove } : {})
        }
      } : {})
    };
    this.broadcastToSessionWatchers(sid, "session.patch", remotePatch);
  }

  private ensureLanServer(port: number): void {
    if (this.lanWss && this.lanBoundPort === port && this.lanListening) return;
    this.stopLanServer();
    try {
      const wss = new WebSocketServer({ host: "0.0.0.0", port, maxPayload: 25 * 1024 * 1024 });
      this.lanWss = wss;
      wss.on("listening", () => {
        const addr = wss.address();
        this.lanBoundPort = typeof addr === "object" && addr ? addr.port : port;
        this.lanListening = true;
        this.lanError = undefined;
        this.pushStatus();
      });
      wss.on("error", (err) => {
        this.lanListening = false;
        this.lanError = err.message;
        this.deps.log?.("warn", `LAN WS 监听失败：${err.message}`);
        this.pushStatus();
      });
      wss.on("connection", (ws) => {
        const id = `lan:${randomUUID()}`;
        this.socketByTransportId.set(id, ws);
        const transport: PeerTransport = {
          id,
          channel: "lan",
          sendRaw: (text) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(text);
          },
          close: (code, reason) => {
            try {
              ws.close(code, reason);
            } catch {
              // ignore
            }
          }
        };
        this.transports.set(id, transport);
        ws.on("message", (raw) => {
          void this.onTransportMessage(transport, rawToString(raw)).catch((err) => {
            this.deps.log?.("warn", `处理 LAN 帧异常（${id}）：${err instanceof Error ? err.message : String(err)}`);
          });
        });
        ws.on("close", () => {
          this.socketByTransportId.delete(id);
          this.onTransportClosed(id);
        });
        ws.on("error", () => {
          // handled by close
        });
      });
    } catch (err) {
      this.lanListening = false;
      this.lanError = err instanceof Error ? err.message : String(err);
    }
  }

  private stopLanServer(): void {
    if (this.lanWss) {
      for (const [id, ws] of this.socketByTransportId.entries()) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        this.socketByTransportId.delete(id);
        this.onTransportClosed(id);
      }
      try {
        this.lanWss.close();
      } catch {
        // ignore
      }
      this.lanWss = undefined;
    }
    this.lanListening = false;
    this.lanBoundPort = 0;
  }

  private clearRelayActivityTimers(): void {
    if (this.relayConnectTimer) {
      clearTimeout(this.relayConnectTimer);
      this.relayConnectTimer = undefined;
    }
    if (this.relayHeartbeatTimer) {
      clearInterval(this.relayHeartbeatTimer);
      this.relayHeartbeatTimer = undefined;
    }
  }

  private startRelayHeartbeat(sock: RemoteBridgeSocketLike): void {
    if (this.relayHeartbeatTimer) {
      clearInterval(this.relayHeartbeatTimer);
      this.relayHeartbeatTimer = undefined;
    }
    const interval = this.deps.relayHeartbeatIntervalMs ?? 20_000;
    if (interval <= 0 || typeof sock.ping !== "function") return;
    this.relayAlive = true;
    this.relayHeartbeatTimer = setInterval(() => {
      if (this.relaySocket !== sock || sock.readyState !== WebSocket.OPEN) return;
      if (!this.relayAlive) {
        this.deps.log?.("warn", "Relay 连接心跳超时（疑似休眠/切网导致半开连接），主动重连");
        try {
          if (sock.terminate) sock.terminate();
          else sock.close(4000, "heartbeat_timeout");
        } catch {
          // ignore
        }
        return;
      }
      this.relayAlive = false;
      try {
        sock.ping?.();
      } catch {
        try {
          sock.terminate?.();
        } catch {
          // ignore
        }
      }
    }, interval);
  }

  private ensureRelayConnection(relayUrl: string): void {
    if (this.relaySocket && (this.relayState === "connecting" || this.relayState === "connected")) return;
    if (this.relayReconnectTimer) {
      clearTimeout(this.relayReconnectTimer);
      this.relayReconnectTimer = undefined;
    }
    this.clearRelayActivityTimers();

    const settings = this.deps.getSettings().remote;
    const secrets = this.deps.getSecrets();
    if (!settings?.deviceId || !secrets.desktopSecret) {
      this.relayState = "error";
      this.relayError = "缺少 deviceId 或 desktopSecret";
      return;
    }

    this.relayState = "connecting";
    this.relayError = undefined;
    this.relayAuthFailed = false;
    this.relayAlive = false;
    const sock: RemoteBridgeSocketLike = this.deps.createRelaySocket
      ? this.deps.createRelaySocket(relayUrl)
      : new WebSocket(relayUrl);
    this.relaySocket = sock;

    const connectTimeoutMs = this.deps.relayConnectTimeoutMs ?? 12_000;
    if (connectTimeoutMs > 0) {
      this.relayConnectTimer = setTimeout(() => {
        if (this.relaySocket !== sock || this.relayState !== "connecting") return;
        this.deps.log?.("warn", `连接 Relay 超时（${connectTimeoutMs}ms），断开并重试`);
        this.relayError = "中转注册超时";
        try {
          if (sock.terminate) sock.terminate();
          else sock.close(4000, "connect_timeout");
        } catch {
          // ignore
        }
      }, connectTimeoutMs);
    }

    sock.on("pong", () => {
      if (this.relaySocket === sock) this.relayAlive = true;
    });
    sock.on("ping", () => {
      if (this.relaySocket === sock) this.relayAlive = true;
    });

    sock.on("open", () => {
      if (this.relaySocket !== sock) return;
      this.relayAlive = true;
      const reg: RelayFrame = {
        type: "relay.register",
        deviceId: settings.deviceId,
        desktopSecret: secrets.desktopSecret!,
        desktopName: settings.desktopName || this.deps.getDesktopMeta().name,
        ...(secrets.relayAccessKey ? { accessKey: secrets.relayAccessKey } : {})
      };
      sock.send(JSON.stringify(reg));
    });

    sock.on("message", (raw) => {
      if (this.relaySocket !== sock) return;
      this.relayAlive = true;
      let frame: RelayFrame;
      try {
        frame = JSON.parse(rawToString(raw)) as RelayFrame;
      } catch {
        return;
      }
      if (!frame || typeof frame !== "object") return;
      if (frame.type === "relay.registered") {
        if (this.relayConnectTimer) {
          clearTimeout(this.relayConnectTimer);
          this.relayConnectTimer = undefined;
        }
        this.relayBackoffMs = 1500;
        this.relayAuthFailed = false;
        this.relayState = "connected";
        this.relayError = undefined;
        this.startRelayHeartbeat(sock);
        this.pushStatus();
        return;
      }
      if (frame.type === "relay.error") {
        this.relayError = frame.message;
        if (frame.code === "unauthorized" || frame.code === "secret_mismatch") {
          this.relayState = "error";
          this.relayAuthFailed = true;
        }
        this.pushStatus();
        return;
      }
      if (frame.type === "relay.peer-joined") {
        const tid = `relay:${frame.peerId}`;
        const transport: PeerTransport = {
          id: tid,
          channel: "relay",
          sendRaw: (text) => {
            if (this.relaySocket === sock && sock.readyState === WebSocket.OPEN) {
              sock.send(JSON.stringify({ type: "relay.forward", peerId: frame.peerId, payload: text } satisfies RelayFrame));
            }
          },
          close: () => {
            // relay 上该 peer 可能还占着名额：让 relay 代为断开，
            // 否则失效 peer 会一直累积到 maxPeersPerDesktop 上限。
            if (this.relaySocket === sock && sock.readyState === WebSocket.OPEN) {
              sock.send(JSON.stringify({ type: "relay.kick", peerId: frame.peerId } satisfies RelayFrame));
            }
          }
        };
        this.transports.set(tid, transport);
        // peer-joined 时鉴权尚未完成，peers 里还没有条目；但 pushStatus 能让
        // 界面与 relay 真实连接数保持一致，避免“已连接设备”数字只增不减。
        this.pushStatus();
        return;
      }
      if (frame.type === "relay.peer-left") {
        this.onTransportClosed(`relay:${frame.peerId}`);
        this.pushStatus();
        return;
      }
      if (frame.type === "relay.forward" && frame.peerId) {
        const transport = this.transports.get(`relay:${frame.peerId}`);
        if (transport) {
          void this.onTransportMessage(transport, frame.payload).catch((err) => {
            this.deps.log?.("warn", `处理 Relay 帧异常（${transport.id}）：${err instanceof Error ? err.message : String(err)}`);
          });
        }
      }
    });

    sock.on("error", (err) => {
      if (this.relaySocket !== sock) return;
      this.relayState = "error";
      this.relayError = err.message;
      this.pushStatus();
    });

    sock.on("close", () => {
      if (this.relaySocket !== sock) return;
      this.clearRelayActivityTimers();
      this.relaySocket = undefined;
      for (const tid of [...this.transports.keys()]) {
        if (tid.startsWith("relay:")) this.onTransportClosed(tid);
      }
      const cur = this.deps.getSettings().remote;
      if (!this.disposed && this.relayAuthFailed && cur?.enabled && cur.relayUrl) {
        // 永久鉴权错误（accessKey/desktopSecret 不匹配）：保持 error 状态并停止自动重连，
        // 避免每 1.5s 无限撞击中转服务并冲掉 UI 错误提示，待用户修改配置后由 start()/restart() 恢复。
        this.relayState = "error";
        this.pushStatus();
      } else if (!this.disposed && cur?.enabled && cur.relayUrl) {
        this.relayState = "connecting";
        this.pushStatus();
        const delay = this.relayBackoffMs;
        this.relayBackoffMs = Math.min(30_000, Math.round(this.relayBackoffMs * 1.8));
        this.relayReconnectTimer = setTimeout(() => {
          this.relayReconnectTimer = undefined;
          const latest = this.deps.getSettings().remote;
          if (!this.disposed && !this.relayAuthFailed && latest?.enabled && latest.relayUrl) {
            this.ensureRelayConnection(latest.relayUrl);
          }
        }, delay);
      } else {
        this.relayState = "off";
        this.pushStatus();
      }
    });
  }

  private stopRelay(): void {
    this.clearRelayActivityTimers();
    if (this.relayReconnectTimer) {
      clearTimeout(this.relayReconnectTimer);
      this.relayReconnectTimer = undefined;
    }
    if (this.relaySocket) {
      const sock = this.relaySocket;
      this.relaySocket = undefined;
      try {
        sock.close(1000, "disabled");
        sock.terminate?.();
      } catch {
        // ignore
      }
    }
    for (const tid of [...this.transports.keys()]) {
      if (tid.startsWith("relay:")) this.onTransportClosed(tid);
    }
    this.relayBackoffMs = 1500;
    this.relayAuthFailed = false;
    this.relayState = "off";
    this.relayError = undefined;
  }

  private stopAllTransports(): void {
    this.stopLanServer();
    this.stopRelay();
    this.activeSnapshot = undefined;
    this.paneSnapshots.clear();
    this.remoteSnapshots.clear();
    this.lastSessionSummaryById.clear();
  }

  private onTransportClosed(transportId: string): void {
    this.transports.delete(transportId);
    const peer = this.peers.get(transportId);
    if (!peer) return;
    this.peers.delete(transportId);
    for (const cmd of this.deps.watchCoordinator.releaseClient(peer.clientId)) {
      this.safeSendToRuntime(cmd);
    }
    for (const sid of [...this.remoteSnapshots.keys()]) {
      if (this.deps.watchCoordinator.clientsWatching(sid).length === 0) {
        this.remoteSnapshots.delete(sid);
        this.paneSnapshots.delete(sid);
      }
    }
    for (const ptyId of peer.ptys) {
      try {
        this.deps.handleTerminalCommand({ type: "kill", terminalId: ptyId });
      } catch {
        // ignore
      }
    }
    for (const sshId of peer.sshTabs) {
      try {
        void this.deps.handleSshCommand({ type: "kill", terminalId: sshId });
      } catch {
        // ignore
      }
    }
    this.pushStatus();
  }

  private async onTransportMessage(transport: PeerTransport, rawText: string): Promise<void> {
    const settings = this.deps.getSettings().remote;
    const secrets = this.deps.getSecrets();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }

    if (isEncryptedEnvelope(parsed)) {
      if (!secrets.e2eeKey) {
        this.deps.log?.("warn", `拒绝加密帧 ${transport.id}（channel=${transport.channel}）：桌面端未配置 E2EE 密钥`);
        this.sendPlainFrame(transport, { type: "auth.error", code: "e2ee_unavailable", message: "桌面端未配置 E2EE 密钥" });
        transport.close(4003, "e2ee_unavailable");
        return;
      }
      try {
        const plain = await decryptEnvelope(parsed, secrets.e2eeKey);
        parsed = JSON.parse(plain);
      } catch {
        this.deps.log?.("warn", `拒绝加密帧 ${transport.id}（channel=${transport.channel}）：端到端解密失败`);
        this.sendPlainFrame(transport, { type: "auth.error", code: "decrypt_failed", message: "端到端解密失败" });
        transport.close(4003, "decrypt_failed");
        return;
      }
    } else if (settings?.e2ee && secrets.e2eeKey) {
      // 如果开启了 E2EE，拒绝明文业务帧（auth.hello 也应加密发送）
      this.deps.log?.("warn", `拒绝明文帧 ${transport.id}（channel=${transport.channel}）：桌面端已开启 E2EE，手机端需重新配对`);
      this.sendPlainFrame(transport, { type: "auth.error", code: "e2ee_required", message: "此桌面端要求启用端到端加密" });
      transport.close(4003, "e2ee_required");
      return;
    }

    const frame = parsed as ClientAppFrame;
    if (!frame || typeof frame !== "object" || typeof frame.type !== "string") return;

    if (frame.type === "auth.hello") {
      if (frame.v !== 1) {
        await this.sendAppFrame(transport, { type: "auth.error", code: "version_mismatch", message: "协议版本不匹配" });
        transport.close(4000, "version_mismatch");
        return;
      }
      if (!settings?.enabled || !secrets.token || !safeEqual(frame.token ?? "", secrets.token)) {
        this.deps.log?.("warn", `拒绝鉴权 ${transport.id}（channel=${transport.channel}）：Token 无效或已刷新`);
        // 必须等待加密帧发送完成再 close/kick，否则 relay.kick 会抢在 auth.error 前到达导致手机收不到错误原因。
        await this.sendAppFrame(transport, { type: "auth.error", code: "unauthorized", message: "配对 Token 无效或已刷新" });
        transport.close(4001, "unauthorized");
        return;
      }
      if (settings.deviceId && frame.deviceId !== settings.deviceId) {
        await this.sendAppFrame(transport, { type: "auth.error", code: "device_mismatch", message: "设备 ID 不匹配" });
        transport.close(4002, "device_mismatch");
        return;
      }

      const peer: AuthenticatedPeer = {
        transportId: transport.id,
        clientId: frame.clientId || randomUUID(),
        clientName: frame.clientName || "Mobile",
        channel: transport.channel,
        connectedAt: Date.now(),
        transport,
        ptys: new Set(),
        sshTabs: new Set()
      };
      this.peers.set(transport.id, peer);
      try {
        const meta = this.deps.getDesktopMeta();
        const bootstrap = await this.buildBootstrap();
        await this.sendAppFrame(transport, {
          type: "auth.ok",
          v: 1,
          desktopName: settings.desktopName || meta.name,
          version: meta.version,
          e2ee: Boolean(settings.e2ee && secrets.e2eeKey),
          bootstrap
        });
        this.pushStatus();
      } catch (err) {
        this.peers.delete(transport.id);
        const msg = err instanceof Error ? err.message : String(err);
        this.deps.log?.("warn", `构建/发送 auth.ok 失败（${transport.id}）：${msg}`);
        this.sendPlainFrame(transport, { type: "auth.error", code: "bootstrap_failed", message: `桌面端初始化失败：${msg}` });
        transport.close(4000, "bootstrap_failed");
      }
      return;
    }

    const peer = this.peers.get(transport.id);
    if (!peer) {
      this.sendAppFrame(transport, { type: "auth.error", code: "unauthenticated", message: "请先完成握手鉴权" });
      return;
    }

    if (frame.type === "ping") {
      this.sendAppFrame(transport, { type: "pong", ts: frame.ts });
      return;
    }

    if (frame.type === "rpc.req") {
      try {
        const result = await this.dispatchRpc(peer, frame.method, frame.params);
        this.sendAppFrame(transport, { type: "rpc.res", reqId: frame.reqId, ok: true, result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.sendAppFrame(transport, { type: "rpc.res", reqId: frame.reqId, ok: false, error: msg });
      }
    }
  }

  private async buildBootstrap(): Promise<RemoteBootstrap> {
    const settings = this.deps.getSettings();
    const snap = this.activeSnapshot ?? this.deps.getLatestSnapshot();
    const meta = this.deps.getDesktopMeta();
    const catalog = this.deps.getLatestCatalog();
    const models: RemoteModelOption[] = (catalog?.models ?? [])
      .filter((m) => m.configured && m.enabled !== false && m.providerEnabled !== false)
      .map((m) => ({
        provider: m.provider,
        id: m.id,
        name: m.name,
        ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
        imageInput: m.imageInput
      }));

    let sshHosts: RemoteBootstrap["sshHosts"] = [];
    let sshGroups: RemoteBootstrap["sshGroups"] = [];
    let connectedSshHostIds: string[] = [];
    try {
      const sshRes = await this.deps.handleSshCommand({ type: "hosts" });
      if (sshRes && sshRes.kind === "hosts") {
        const connSet = new Set(sshRes.connectedHostIds);
        connectedSshHostIds = sshRes.connectedHostIds;
        sshGroups = sshRes.groups;
        sshHosts = sshRes.hosts.map((h) => ({
          id: h.id,
          name: h.name,
          host: h.host,
          port: h.port,
          username: h.username,
          ...(h.groupId ? { groupId: h.groupId } : {}),
          hasPassword: h.hasPassword,
          connected: connSet.has(h.id)
        }));
      }
    } catch {
      // SSH optional
    }

    return {
      desktopName: settings.remote?.desktopName || meta.name,
      platform: meta.platform,
      version: meta.version,
      ...(snap?.sessionId ? { activeSessionId: snap.sessionId } : {}),
      sessions: this.buildSessionSummaries(snap?.sessions ?? []),
      models,
      permissions: this.deps.getPendingPermissions().map(mapPermission),
      questions: this.deps.getPendingQuestions().map(mapQuestion),
      automation: this.buildAutomationSnapshot(),
      workspaces: this.buildWorkspaces(snap),
      sshHosts,
      sshGroups,
      connectedSshHostIds
    };
  }

  private buildSessionSummaries(sessions: SessionSummary[]): RemoteSessionSummary[] {
    const agentNames = new Map(this.deps.getSettings().agents.map((a) => [a.id, a.name]));
    return sessions.map((s) => ({
      id: s.id,
      path: s.path,
      workspace: s.workspace,
      agentId: s.agentId,
      agentName: agentNames.get(s.agentId),
      title: s.title,
      modifiedAt: s.modifiedAt,
      messageCount: s.messageCount,
      ...(s.pinned ? { pinned: true } : {}),
      ...(s.archived ? { archived: true } : {}),
      ...(s.runStatus ? { runStatus: s.runStatus } : {}),
      ...(s.completedAt ? { completedAt: s.completedAt } : {}),
      ...(s.completedOutcome ? { completedOutcome: s.completedOutcome } : {}),
      ...(s.origin?.kind === "automation" ? { isAutomation: true } : {})
    }));
  }

  private buildWorkspaces(snap?: RuntimeSnapshot): RemoteWorkspaceInfo[] {
    const seen = new Set<string>();
    const out: RemoteWorkspaceInfo[] = [];
    const add = (path: string | undefined, missing?: boolean) => {
      if (!path) return;
      const key = path.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ path, name: basename(path) || path, ...(missing ? { missing: true } : {}) });
    };
    add(snap?.workspace);
    for (const rw of snap?.recentWorkspaces ?? []) {
      add(rw.path, rw.missing);
    }
    return out;
  }

  private buildAutomationSnapshot(): RemoteAutomationSnapshot {
    return {
      tasks: this.automationTasks.map((t) => ({
        id: t.id,
        name: t.name,
        ...(t.kind ? { kind: t.kind } : {}),
        scheduleText: formatScheduleText(t),
        prompt: t.prompt,
        agentId: t.agentId,
        ...(t.workspace ? { workspace: t.workspace } : {}),
        enabled: t.enabled,
        ...(t.completedAt ? { completedAt: t.completedAt } : {}),
        ...(t.lastRun ? { lastRun: t.lastRun } : {})
      })),
      runs: this.automationRuns.slice(0, 60).map((r) => ({
        id: r.id,
        taskId: r.taskId,
        taskName: r.taskName,
        agentId: r.agentId,
        agentName: r.agentName,
        ...(r.sessionId ? { sessionId: r.sessionId } : {}),
        startedAt: r.startedAt,
        durationMs: r.durationMs,
        status: r.status,
        trigger: r.trigger,
        ...(r.workspace ? { workspace: r.workspace } : {}),
        ...(r.reviewState ? { reviewState: r.reviewState } : {}),
        ...(r.completionPolicy ? { completionPolicy: r.completionPolicy } : {}),
        ...(r.changedFiles ? { changedFileCount: r.changedFiles.length } : {}),
        ...(r.preview ? { preview: r.preview } : {}),
        ...(r.error ? { error: r.error } : {})
      })),
      queue: {
        active: this.automationQueue.active.map((a) => ({
          taskId: a.taskId,
          taskName: a.taskName,
          agentName: a.agentName,
          sessionId: a.sessionId ?? "",
          ...(a.workspace ? { workspace: a.workspace } : {}),
          startedAt: a.startedAt
        })),
        queued: this.automationQueue.queued.map((q) => ({
          taskId: q.taskId,
          taskName: q.taskName,
          agentName: q.agentName,
          ...(q.workspace ? { workspace: q.workspace } : {}),
          queuedAt: q.enqueuedAt
        }))
      },
      config: this.automationConfig
    };
  }

  private async dispatchRpc<M extends RemoteRpcMethod>(
    peer: AuthenticatedPeer,
    method: M,
    params: RemoteRpcSchema[M]["params"]
  ): Promise<RemoteRpcSchema[M]["result"]> {
    switch (method) {
      case "sessions.list": {
        const snap = this.activeSnapshot ?? this.deps.getLatestSnapshot();
        return {
          sessions: this.buildSessionSummaries(snap?.sessions ?? []),
          ...(snap?.sessionId ? { activeSessionId: snap.sessionId } : {})
        } as RemoteRpcSchema[M]["result"];
      }
      case "session.open": {
        const p = params as RemoteRpcSchema["session.open"]["params"];
        this.deps.sendToRuntime({
          type: "session.open",
          path: p.path,
          ...(p.workspace ? { workspace: p.workspace } : {}),
          ...(p.agentId ? { agentId: p.agentId } : {}),
          activate: false
        });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "session.new": {
        const p = params as RemoteRpcSchema["session.new"]["params"];
        const requestId = randomUUID();
        const result = await new Promise<{ sessionId: string }>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingSessionNew.delete(requestId);
            reject(new Error("新建会话超时"));
          }, 15_000);
          this.pendingSessionNew.set(requestId, { resolve, reject, timer });
          this.deps.sendToRuntime({
            type: "session.new",
            requestId,
            activate: false,
            ...(p.workspace ? { workspace: p.workspace } : {}),
            ...(p.agentId ? { agentId: p.agentId } : {})
          });
        });
        return result as RemoteRpcSchema[M]["result"];
      }
      case "session.subscribe": {
        const p = params as RemoteRpcSchema["session.subscribe"]["params"];
        const emitted = this.deps.watchCoordinator.subscribeRemote(peer.clientId, p.sessionId);
        for (const cmd of emitted) {
          this.deps.sendToRuntime(cmd);
        }
        // 如果该会话恰是当前桌面激活会话，直接返回激活快照；否则返回已缓存的 pane 快照（随后 session.state 到达会推全量）
        let snapshot = this.remoteSnapshots.get(p.sessionId);
        const activeFallback = this.activeSnapshot ?? this.deps.getLatestSnapshot();
        if (!snapshot && activeFallback?.sessionId === p.sessionId) {
          snapshot = mapSessionSnapshot(activeFallback);
          if (snapshot) this.setLru(this.remoteSnapshots, p.sessionId, snapshot);
        }
        if (!snapshot) {
          const paneFallback = this.paneSnapshots.get(p.sessionId);
          if (paneFallback) {
            snapshot = mapSessionSnapshot(paneFallback);
            if (snapshot) this.setLru(this.remoteSnapshots, p.sessionId, snapshot);
          }
        }
        if (!snapshot) {
          // 桌面分屏已处于 watch 状态时 watchCoordinator 不会重发 session.watch，补发一次以拉取当前快照
          if (emitted.length === 0) {
            this.deps.sendToRuntime({ type: "session.watch", sessionId: p.sessionId, watch: true });
          }
          const summary = this.lastSessionSummaryById.get(p.sessionId)
            ?? activeFallback?.sessions.find((s) => s.id === p.sessionId);
          if (summary) {
            this.deps.sendToRuntime({
              type: "session.open",
              path: summary.path,
              workspace: summary.workspace,
              agentId: summary.agentId,
              activate: false
            });
          }
        }
        return { ...(snapshot ? { snapshot } : {}) } as RemoteRpcSchema[M]["result"];
      }
      case "session.unsubscribe": {
        const p = params as RemoteRpcSchema["session.unsubscribe"]["params"];
        for (const cmd of this.deps.watchCoordinator.unsubscribeRemote(peer.clientId, p.sessionId)) {
          this.deps.sendToRuntime(cmd);
        }
        if (this.deps.watchCoordinator.clientsWatching(p.sessionId).length === 0) {
          this.paneSnapshots.delete(p.sessionId);
          this.remoteSnapshots.delete(p.sessionId);
        }
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "session.prompt": {
        const p = params as RemoteRpcSchema["session.prompt"]["params"];
        this.deps.sendToRuntime({
          type: "session.prompt",
          sessionId: p.sessionId,
          text: p.text,
          ...(p.attachments?.length ? { attachments: p.attachments } : {})
        });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "session.queue": {
        const p = params as RemoteRpcSchema["session.queue"]["params"];
        this.deps.sendToRuntime({
          type: "session.queue.add",
          sessionId: p.sessionId,
          text: p.text,
          ...(p.attachments?.length ? { attachments: p.attachments } : {})
        });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "session.abort": {
        const p = params as RemoteRpcSchema["session.abort"]["params"];
        this.deps.sendToRuntime({ type: "session.abort", sessionId: p.sessionId });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "session.killExecution": {
        const p = params as RemoteRpcSchema["session.killExecution"]["params"];
        this.deps.sendToRuntime({ type: "session.killExecution", sessionId: p.sessionId, executionId: p.executionId });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "session.setModel": {
        const p = params as RemoteRpcSchema["session.setModel"]["params"];
        this.deps.sendToRuntime({ type: "model.select", sessionId: p.sessionId, provider: p.provider, id: p.id });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "session.setThinking": {
        const p = params as RemoteRpcSchema["session.setThinking"]["params"];
        this.deps.sendToRuntime({ type: "thinking.select", sessionId: p.sessionId, level: p.level });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "session.search": {
        const p = params as RemoteRpcSchema["session.search"]["params"];
        const requestId = randomUUID();
        const res = await new Promise<RemoteRpcSchema["session.search"]["result"]>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingSessionSearch.delete(requestId);
            reject(new Error("会话检索超时"));
          }, 15_000);
          this.pendingSessionSearch.set(requestId, { resolve, reject, timer });
          this.deps.sendToRuntime({
            type: "session.search",
            requestId,
            query: p.query,
            ...(p.showAutomation !== undefined ? { showAutomation: p.showAutomation } : {})
          });
        });
        return res as RemoteRpcSchema[M]["result"];
      }
      case "permission.resolve": {
        const p = params as RemoteRpcSchema["permission.resolve"]["params"];
        this.deps.sendToRuntime({ type: "permission.resolve", id: p.id, decision: p.decision });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "question.resolve": {
        const p = params as RemoteRpcSchema["question.resolve"]["params"];
        this.deps.sendToRuntime({
          type: "question.resolve",
          id: p.id,
          ...(p.answers ? { answers: p.answers } : {}),
          ...(p.model ? { model: p.model } : {})
        });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "automation.list":
        return this.buildAutomationSnapshot() as RemoteRpcSchema[M]["result"];
      case "automation.toggle": {
        const p = params as RemoteRpcSchema["automation.toggle"]["params"];
        this.deps.sendToRuntime({ type: "automation.toggle", id: p.id, enabled: p.enabled, ...(p.agentId ? { agentId: p.agentId } : {}) });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "automation.run": {
        const p = params as RemoteRpcSchema["automation.run"]["params"];
        this.deps.sendToRuntime({ type: "automation.run", id: p.id, ...(p.agentId ? { agentId: p.agentId } : {}) });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "automation.dispatch": {
        const p = params as RemoteRpcSchema["automation.dispatch"]["params"];
        this.deps.sendToRuntime({
          type: "automation.dispatch",
          input: {
            name: p.name,
            prompt: p.prompt,
            workspace: p.workspace,
            ...(p.agentId ? { agentId: p.agentId } : {})
          }
        });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "automation.stop": {
        const p = params as RemoteRpcSchema["automation.stop"]["params"];
        this.deps.sendToRuntime({ type: "automation.stop", id: p.id, ...(p.agentId ? { agentId: p.agentId } : {}) });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "automation.run.review": {
        const p = params as RemoteRpcSchema["automation.run.review"]["params"];
        this.deps.sendToRuntime({ type: "automation.run.review", runId: p.runId, reviewState: p.reviewState });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "automation.run.reject": {
        const p = params as RemoteRpcSchema["automation.run.reject"]["params"];
        this.deps.sendToRuntime({ type: "automation.run.reject", runId: p.runId, feedback: p.feedback });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "automation.run.transcript": {
        const p = params as RemoteRpcSchema["automation.run.transcript"]["params"];
        const key = p.runId?.trim() || p.sessionId?.trim();
        if (!key) throw new Error("缺少 runId 或 sessionId");
        const res = await new Promise<{ messages: RemoteChatMessage[]; live?: boolean }>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pendingTranscript.delete(key);
            reject(new Error("拉取运行转写超时"));
          }, 15_000);
          this.pendingTranscript.set(key, { resolve, reject, timer });
          this.deps.sendToRuntime({
            type: "automation.run.transcript",
            ...(p.runId ? { runId: p.runId } : {}),
            ...(p.sessionId ? { sessionId: p.sessionId } : {}),
            ...(p.agentId ? { agentId: p.agentId } : {})
          });
        });
        return res as RemoteRpcSchema[M]["result"];
      }
      case "files.workspaces": {
        const snap = this.activeSnapshot ?? this.deps.getLatestSnapshot();
        return { workspaces: this.buildWorkspaces(snap) } as RemoteRpcSchema[M]["result"];
      }
      case "files.list": {
        const p = params as RemoteRpcSchema["files.list"]["params"];
        const listing = await this.deps.listWorkspaceDirectory(p.workspace, p.relativePath);
        return {
          workspace: p.workspace,
          relativePath: listing.relativePath,
          entries: listing.entries
        } as RemoteRpcSchema[M]["result"];
      }
      case "files.search": {
        const p = params as RemoteRpcSchema["files.search"]["params"];
        const res = await this.deps.searchWorkspaceFiles(p.workspace, p.query);
        return { entries: res.entries } as RemoteRpcSchema[M]["result"];
      }
      case "files.preview": {
        const p = params as RemoteRpcSchema["files.preview"]["params"];
        const prev = await this.deps.readWorkspaceFilePreview(p.workspace, p.relativePath);
        const out: RemoteFilePreview = {
          workspace: prev.workspace ?? p.workspace,
          relativePath: prev.relativePath,
          name: prev.name,
          kind: prev.kind === "office" ? (prev.content !== undefined ? "text" : "binary") : prev.kind === "drawio" ? "code" : prev.kind,
          size: prev.size,
          ...(prev.language ? { language: prev.language } : {}),
          ...(prev.mimeType ? { mimeType: prev.mimeType } : {}),
          ...(prev.content !== undefined ? { content: prev.content } : {}),
          ...(prev.data !== undefined ? { data: prev.data } : {}),
          ...(prev.truncated !== undefined ? { truncated: prev.truncated } : {})
        };
        return out as RemoteRpcSchema[M]["result"];
      }
      case "terminal.create": {
        const p = params as RemoteRpcSchema["terminal.create"]["params"];
        const fullId = `remote-pty:${peer.clientId}:${p.terminalId}`;
        peer.ptys.add(fullId);
        this.deps.handleTerminalCommand({
          type: "create",
          terminalId: fullId,
          ...(p.cwd ? { cwd: p.cwd } : {}),
          cols: p.cols,
          rows: p.rows,
          ...(p.shell ? { shell: p.shell } : {})
        });
        return { terminalId: p.terminalId } as RemoteRpcSchema[M]["result"];
      }
      case "terminal.input": {
        const p = params as RemoteRpcSchema["terminal.input"]["params"];
        const fullId = `remote-pty:${peer.clientId}:${p.terminalId}`;
        this.deps.handleTerminalCommand({ type: "input", terminalId: fullId, data: p.data });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "terminal.resize": {
        const p = params as RemoteRpcSchema["terminal.resize"]["params"];
        const fullId = `remote-pty:${peer.clientId}:${p.terminalId}`;
        this.deps.handleTerminalCommand({ type: "resize", terminalId: fullId, cols: p.cols, rows: p.rows });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "terminal.kill": {
        const p = params as RemoteRpcSchema["terminal.kill"]["params"];
        const fullId = `remote-pty:${peer.clientId}:${p.terminalId}`;
        peer.ptys.delete(fullId);
        this.deps.handleTerminalCommand({ type: "kill", terminalId: fullId });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "ssh.hosts": {
        const res = await this.deps.handleSshCommand({ type: "hosts" });
        if (!res || res.kind !== "hosts") {
          return { hosts: [], groups: [], connectedHostIds: [] } as RemoteRpcSchema[M]["result"];
        }
        const connSet = new Set(res.connectedHostIds);
        return {
          hosts: res.hosts.map((h) => ({
            id: h.id,
            name: h.name,
            host: h.host,
            port: h.port,
            username: h.username,
            ...(h.groupId ? { groupId: h.groupId } : {}),
            hasPassword: h.hasPassword,
            connected: connSet.has(h.id)
          })),
          groups: res.groups,
          connectedHostIds: res.connectedHostIds
        } as RemoteRpcSchema[M]["result"];
      }
      case "ssh.connect": {
        const p = params as RemoteRpcSchema["ssh.connect"]["params"];
        const fullId = `remote-ssh:${peer.clientId}:${p.terminalId}`;
        peer.sshTabs.add(fullId);
        await this.deps.handleSshCommand({
          type: "connect",
          terminalId: fullId,
          hostId: p.hostId,
          cols: p.cols,
          rows: p.rows,
          ...(p.trustFingerprint !== undefined ? { trustFingerprint: p.trustFingerprint } : {}),
          ...(p.password !== undefined ? { password: p.password } : {}),
          ...(p.rememberPassword !== undefined ? { rememberPassword: p.rememberPassword } : {})
        });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "ssh.input": {
        const p = params as RemoteRpcSchema["ssh.input"]["params"];
        const fullId = `remote-ssh:${peer.clientId}:${p.terminalId}`;
        await this.deps.handleSshCommand({ type: "input", terminalId: fullId, data: p.data });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "ssh.resize": {
        const p = params as RemoteRpcSchema["ssh.resize"]["params"];
        const fullId = `remote-ssh:${peer.clientId}:${p.terminalId}`;
        await this.deps.handleSshCommand({ type: "resize", terminalId: fullId, cols: p.cols, rows: p.rows });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      case "ssh.kill": {
        const p = params as RemoteRpcSchema["ssh.kill"]["params"];
        const fullId = `remote-ssh:${peer.clientId}:${p.terminalId}`;
        peer.sshTabs.delete(fullId);
        await this.deps.handleSshCommand({ type: "kill", terminalId: fullId });
        return { ok: true } as RemoteRpcSchema[M]["result"];
      }
      default:
        throw new Error(`不支持的远程方法：${String(method)}`);
    }
  }

  private safeSendToRuntime(cmd: RuntimeCommand): void {
    try {
      this.deps.sendToRuntime(cmd);
    } catch {
      // runtime may be unavailable during shutdown
    }
  }

  private broadcast<E extends RemoteEventName>(event: E, data: RemoteEventSchema[E]): void {
    const frame = { type: "event", event, data } as ServerAppFrame;
    for (const peer of this.peers.values()) {
      this.sendAppFrame(peer.transport, frame);
    }
  }

  private broadcastToSessionWatchers<E extends RemoteEventName>(
    sessionId: string,
    event: E,
    data: RemoteEventSchema[E]
  ): void {
    const watchers = new Set(this.deps.watchCoordinator.clientsWatching(sessionId));
    if (watchers.size === 0) return;
    const frame = { type: "event", event, data } as ServerAppFrame;
    for (const peer of this.peers.values()) {
      if (watchers.has(peer.clientId)) {
        this.sendAppFrame(peer.transport, frame);
      }
    }
  }

  private sendPlainFrame(transport: PeerTransport, frame: ServerAppFrame): void {
    transport.sendRaw(JSON.stringify(frame));
  }

  private async sendAppFrame(transport: PeerTransport, frame: ServerAppFrame): Promise<void> {
    const settings = this.deps.getSettings().remote;
    const secrets = this.deps.getSecrets();
    const json = JSON.stringify(frame);
    if (settings?.e2ee && secrets.e2eeKey) {
      try {
        const env = await encryptEnvelope(json, secrets.e2eeKey);
        transport.sendRaw(JSON.stringify(env));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.deps.log?.("warn", `加密发送帧失败（${frame.type}，${transport.id}）：${msg}`);
      }
      return;
    }
    transport.sendRaw(json);
  }

  private pushStatus(): void {
    this.deps.pushToDesktop({ type: "remote.status", status: this.status() });
  }
}
