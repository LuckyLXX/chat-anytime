/**
 * AUTO-GENERATED from Catmobile/packages/protocol/src/*
 * Do NOT edit manually here; run `npm run sync:protocol` in d:\Utools插件\Catmobile.
 */
// ── domain.ts ─────────────────────────────────────────────
export type RemoteThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type RemoteAccessMode = "read-only" | "ask" | "workspace" | "full";
export type RemoteSessionRunStatus = "running" | "completed" | "failed" | "aborted";

export interface RemoteModelOption {
  provider: string;
  id: string;
  name: string;
  reasoning?: boolean;
  imageInput?: boolean;
}

export interface RemoteSessionSummary {
  id: string;
  path: string;
  workspace: string;
  agentId: string;
  agentName?: string;
  title: string;
  modifiedAt: number;
  messageCount: number;
  pinned?: boolean;
  archived?: boolean;
  runStatus?: RemoteSessionRunStatus;
  completedAt?: number;
  completedOutcome?: "completed" | "failed" | "aborted";
  preview?: string;
  isAutomation?: boolean;
  pendingApprovals?: number;
}

export type RemoteMessageBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool-call"; id: string; name: string; arguments: unknown }
  | { type: "image"; mimeType: string; data: string };

export interface RemoteChatMessage {
  id: string;
  uuid?: string;
  role: "user" | "assistant" | "extension";
  timestamp: number;
  blocks: RemoteMessageBlock[];
  attachments?: Array<{ kind: "image" | "file" | "text"; name: string; relativePath?: string }>;
  streaming?: boolean;
  error?: string;
  aborted?: boolean;
}

export interface RemoteToolExecution {
  id: string;
  name: string;
  status: "running" | "done" | "error" | "aborted";
  summary?: string;
  output?: string;
  patch?: string;
  startedAt?: number;
  endedAt?: number;
  killable?: boolean;
  changedFiles?: string[];
}

export interface RemoteQueuedMessage {
  kind: "steering" | "followUp";
  index: number;
  text: string;
  imageCount?: number;
}

export interface RemoteSessionSnapshot {
  revision: number;
  sessionId: string;
  sessionFile?: string;
  workspace?: string;
  agentId?: string;
  agentName?: string;
  readOnlyReason?: string;
  model?: { provider: string; id: string };
  thinkingLevel: RemoteThinkingLevel;
  busy: boolean;
  status: string;
  planMode?: boolean;
  messages: RemoteChatMessage[];
  executions: RemoteToolExecution[];
  queuedMessages: RemoteQueuedMessage[];
}

export interface RemoteChatMessagesPatch {
  reset?: RemoteChatMessage[];
  append?: RemoteChatMessage[];
  truncateTo?: number;
  replaceFrom?: number;
  items?: RemoteChatMessage[];
}

export interface RemoteToolExecutionsPatch {
  reset?: RemoteToolExecution[];
  upsert?: RemoteToolExecution[];
  remove?: string[];
}

export interface RemoteSessionPatch {
  sessionId: string;
  baseRevision?: number;
  revision: number;
  snapshot: Partial<Omit<RemoteSessionSnapshot, "messages" | "executions" | "sessionId" | "revision">>;
  messages?: RemoteChatMessagesPatch;
  executions?: RemoteToolExecutionsPatch;
}

export interface RemoteImageAttachment {
  kind: "image";
  name: string;
  mimeType: string;
  size: number;
  data: string;
}

export interface RemotePermissionRequest {
  id: string;
  sessionId?: string;
  toolName: string;
  summary: string;
  args: unknown;
  risk: "write" | "command" | "outside-workspace" | "browse" | "desktop" | "ssh";
  createdAt?: number;
}

export type RemotePermissionDecision = "allow-once" | "allow-session" | "deny";

export interface RemoteQuestionItem {
  text: string;
  type: "text" | "single" | "multiple";
  options: string[];
  detail?: string;
  handoffOption?: string;
  feedbackOption?: string;
}

export interface RemoteQuestionRequest {
  id: string;
  sessionId: string;
  toolCallId: string;
  questions: RemoteQuestionItem[];
}

export interface RemoteAutomationTask {
  id: string;
  name: string;
  kind?: "schedule" | "dispatch";
  scheduleText: string;
  prompt: string;
  agentId: string;
  workspace?: string;
  enabled: boolean;
  completedAt?: number;
  lastRun?: {
    sessionId: string;
    startedAt: number;
    status: "ok" | "error" | "aborted" | "delivered";
    preview?: string;
    error?: string;
  };
}

export interface RemoteAutomationRunRecord {
  id: string;
  taskId: string;
  taskName: string;
  agentId: string;
  agentName: string;
  sessionId?: string;
  startedAt: number;
  durationMs: number;
  status: "ok" | "error" | "aborted" | "skipped" | "delivered";
  trigger: "cron" | "manual" | "dispatch";
  workspace?: string;
  reviewState?: "pending" | "approved" | "reworked";
  completionPolicy?: "review" | "briefing" | "silent";
  changedFileCount?: number;
  preview?: string;
  error?: string;
}

export interface RemoteAutomationQueueState {
  active: Array<{
    taskId: string;
    taskName: string;
    agentName: string;
    sessionId: string;
    workspace?: string;
    startedAt: number;
  }>;
  queued: Array<{
    taskId: string;
    taskName: string;
    agentName: string;
    workspace?: string;
    queuedAt: number;
  }>;
}

export interface RemoteAutomationConfig {
  maxConcurrent: number;
  defaultTimeoutMinutes: number;
}

export interface RemoteAutomationSnapshot {
  tasks: RemoteAutomationTask[];
  runs: RemoteAutomationRunRecord[];
  queue: RemoteAutomationQueueState;
  config: RemoteAutomationConfig;
}

export interface RemoteWorkspaceInfo {
  path: string;
  name: string;
  missing?: boolean;
}

export interface RemoteDirectoryEntry {
  name: string;
  relativePath: string;
  kind: "file" | "directory";
}

export interface RemoteDirectoryListing {
  workspace: string;
  relativePath: string;
  entries: RemoteDirectoryEntry[];
}

export interface RemoteFileSearchEntry {
  name: string;
  relativePath: string;
  kind: "file" | "directory";
}

export interface RemoteFilePreview {
  workspace: string;
  relativePath: string;
  name: string;
  kind: "markdown" | "code" | "html" | "svg" | "image" | "text" | "binary" | "pdf";
  size: number;
  language?: string;
  mimeType?: string;
  content?: string;
  data?: string;
  truncated?: boolean;
}

export type RemoteTerminalEvent =
  | { type: "data"; terminalId: string; data: string }
  | { type: "exit"; terminalId: string; exitCode?: number }
  | { type: "error"; terminalId: string; message: string };

export interface RemoteSshHostSummary {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  groupId?: string;
  hasPassword: boolean;
  connected?: boolean;
}

export interface RemoteSshGroupSummary {
  id: string;
  name: string;
}

export type RemoteSshEvent =
  | { type: "data"; terminalId: string; data: string }
  | { type: "status"; terminalId: string; status: "connecting" | "connected" | "closed"; detail?: string }
  | { type: "error"; terminalId: string; message: string }
  | { type: "fingerprint"; terminalId: string; fingerprint: string }
  | {
      type: "password-required";
      terminalId: string;
      hostId: string;
      hostName: string;
      host: string;
      port: number;
      username: string;
      reason: "missing" | "auth-failed";
      detail?: string;
    };

export interface RemoteSessionSearchHit {
  sessionId: string;
  path: string;
  title: string;
  workspace: string;
  agentId: string;
  modifiedAt: number;
  timestamp: number;
  role: "user" | "assistant";
  snippet: string;
}

export interface RemoteBootstrap {
  desktopName: string;
  platform: string;
  version: string;
  activeSessionId?: string;
  sessions: RemoteSessionSummary[];
  models: RemoteModelOption[];
  permissions: RemotePermissionRequest[];
  questions: RemoteQuestionRequest[];
  automation: RemoteAutomationSnapshot;
  workspaces: RemoteWorkspaceInfo[];
  sshHosts: RemoteSshHostSummary[];
  sshGroups: RemoteSshGroupSummary[];
  connectedSshHostIds: string[];
}

// ── frames.ts ─────────────────────────────────────────────
export const REMOTE_PROTOCOL_VERSION = 1 as const;

export interface EncryptedEnvelope {
  v: 1;
  enc: "aes-256-gcm";
  iv: string;
  ct: string;
}

export type RelayFrame =
  | { type: "relay.register"; deviceId: string; desktopSecret: string; desktopName?: string; accessKey?: string }
  | { type: "relay.registered"; deviceId: string }
  | { type: "relay.connect"; deviceId: string; clientId: string }
  | { type: "relay.ready"; deviceId: string; peerId: string }
  | { type: "relay.peer-joined"; peerId: string }
  | { type: "relay.peer-left"; peerId: string }
  | { type: "relay.forward"; peerId?: string; payload: string }
  | { type: "relay.kick"; peerId: string }
  | { type: "relay.error"; code: string; message: string };

export interface RemoteRpcSchema {
  "sessions.list": {
    params: Record<string, never> | undefined;
    result: { sessions: RemoteSessionSummary[]; activeSessionId?: string };
  };
  "session.open": {
    params: { path: string; workspace?: string; agentId?: string };
    result: { ok: true };
  };
  "session.new": {
    params: { workspace?: string; agentId?: string };
    result: { sessionId: string };
  };
  "session.subscribe": {
    params: { sessionId: string };
    result: { snapshot?: RemoteSessionSnapshot };
  };
  "session.unsubscribe": {
    params: { sessionId: string };
    result: { ok: true };
  };
  "session.prompt": {
    params: { sessionId: string; text: string; attachments?: RemoteImageAttachment[] };
    result: { ok: true };
  };
  "session.queue": {
    params: { sessionId: string; text: string; attachments?: RemoteImageAttachment[] };
    result: { ok: true };
  };
  "session.abort": {
    params: { sessionId: string };
    result: { ok: true };
  };
  "session.killExecution": {
    params: { sessionId: string; executionId: string };
    result: { ok: true };
  };
  "session.setModel": {
    params: { sessionId: string; provider: string; id: string };
    result: { ok: true };
  };
  "session.setThinking": {
    params: { sessionId: string; level: RemoteThinkingLevel };
    result: { ok: true };
  };
  "session.search": {
    params: { query: string; showAutomation?: boolean };
    result: { hits: RemoteSessionSearchHit[]; scanned: number; total: number };
  };
  "permission.resolve": {
    params: { id: string; decision: RemotePermissionDecision };
    result: { ok: true };
  };
  "question.resolve": {
    params: { id: string; answers?: string[]; model?: { provider: string; id: string } };
    result: { ok: true };
  };
  "automation.list": {
    params: Record<string, never> | undefined;
    result: RemoteAutomationSnapshot;
  };
  "automation.toggle": {
    params: { id: string; enabled: boolean; agentId?: string };
    result: { ok: true };
  };
  "automation.run": {
    params: { id: string; agentId?: string };
    result: { ok: true };
  };
  "automation.dispatch": {
    params: { name: string; prompt: string; workspace: string; agentId?: string };
    result: { ok: true };
  };
  "automation.stop": {
    params: { id: string; agentId?: string };
    result: { ok: true };
  };
  "automation.run.review": {
    params: { runId: string; reviewState: "approved" | "pending" };
    result: { ok: true };
  };
  "automation.run.reject": {
    params: { runId: string; feedback: string };
    result: { ok: true };
  };
  "automation.run.transcript": {
    params: { runId?: string; sessionId?: string; agentId?: string };
    result: { messages: RemoteChatMessage[]; live?: boolean };
  };
  "files.workspaces": {
    params: Record<string, never> | undefined;
    result: { workspaces: RemoteWorkspaceInfo[] };
  };
  "files.list": {
    params: { workspace: string; relativePath?: string };
    result: RemoteDirectoryListing;
  };
  "files.search": {
    params: { workspace: string; query: string };
    result: { entries: RemoteFileSearchEntry[] };
  };
  "files.preview": {
    params: { workspace: string; relativePath: string };
    result: RemoteFilePreview;
  };
  "terminal.create": {
    params: { terminalId: string; cwd?: string; cols: number; rows: number; shell?: string };
    result: { terminalId: string };
  };
  "terminal.input": {
    params: { terminalId: string; data: string };
    result: { ok: true };
  };
  "terminal.resize": {
    params: { terminalId: string; cols: number; rows: number };
    result: { ok: true };
  };
  "terminal.kill": {
    params: { terminalId: string };
    result: { ok: true };
  };
  "ssh.hosts": {
    params: Record<string, never> | undefined;
    result: { hosts: RemoteSshHostSummary[]; groups: RemoteSshGroupSummary[]; connectedHostIds: string[] };
  };
  "ssh.connect": {
    params: {
      terminalId: string;
      hostId: string;
      cols: number;
      rows: number;
      trustFingerprint?: boolean;
      password?: string;
      rememberPassword?: boolean;
    };
    result: { ok: true };
  };
  "ssh.input": {
    params: { terminalId: string; data: string };
    result: { ok: true };
  };
  "ssh.resize": {
    params: { terminalId: string; cols: number; rows: number };
    result: { ok: true };
  };
  "ssh.kill": {
    params: { terminalId: string };
    result: { ok: true };
  };
}

export type RemoteRpcMethod = keyof RemoteRpcSchema;

export interface RemoteEventSchema {
  "sessions.updated": { sessions: RemoteSessionSummary[]; activeSessionId?: string };
  "session.snapshot": { snapshot: RemoteSessionSnapshot };
  "session.patch": RemoteSessionPatch;
  "permission.added": { request: RemotePermissionRequest };
  "permission.dismissed": { id: string };
  "question.added": { request: RemoteQuestionRequest };
  "question.dismissed": { id: string };
  "automation.updated": RemoteAutomationSnapshot;
  "automation.runEvent": {
    id: string;
    status: "ok" | "error" | "aborted" | "delivered" | "running";
    taskName?: string;
    runId?: string;
    message?: string;
    run?: RemoteAutomationRunRecord;
  };
  "terminal.event": RemoteTerminalEvent;
  "ssh.event": RemoteSshEvent;
  "toast": { level: "info" | "warn" | "error"; message: string };
  "error": { message: string };
}

export type RemoteEventName = keyof RemoteEventSchema;

export type ClientAppFrame =
  | {
      type: "auth.hello";
      v: 1;
      deviceId: string;
      token: string;
      clientId: string;
      clientName: string;
    }
  | { type: "ping"; ts: number }
  | {
      [M in RemoteRpcMethod]: {
        type: "rpc.req";
        reqId: string;
        method: M;
        params: RemoteRpcSchema[M]["params"];
      };
    }[RemoteRpcMethod];

export type ServerAppFrame =
  | {
      type: "auth.ok";
      v: 1;
      desktopName: string;
      version: string;
      e2ee: boolean;
      bootstrap: RemoteBootstrap;
    }
  | { type: "auth.error"; code: string; message: string }
  | { type: "pong"; ts: number }
  | { type: "rpc.res"; reqId: string; ok: true; result: unknown }
  | { type: "rpc.res"; reqId: string; ok: false; error: string }
  | {
      [E in RemoteEventName]: {
        type: "event";
        event: E;
        data: RemoteEventSchema[E];
      };
    }[RemoteEventName];

// ── patch.ts ─────────────────────────────────────────────
export function applyRemoteMessagesPatch(
  previous: readonly RemoteChatMessage[],
  patch: RemoteChatMessagesPatch
): RemoteChatMessage[] | undefined {
  if (patch.reset) return patch.reset;
  if (patch.append) {
    return patch.append.length === 0 ? [...previous] : [...previous, ...patch.append];
  }
  if (patch.truncateTo !== undefined) {
    if (patch.truncateTo < 0 || patch.truncateTo > previous.length) return undefined;
    return patch.truncateTo === previous.length ? [...previous] : previous.slice(0, patch.truncateTo);
  }
  if (patch.replaceFrom !== undefined) {
    if (patch.replaceFrom < 0 || patch.replaceFrom > previous.length) return undefined;
    return [...previous.slice(0, patch.replaceFrom), ...(patch.items ?? [])];
  }
  return [...previous];
}

export function applyRemoteExecutionsPatch(
  previous: readonly RemoteToolExecution[],
  patch: RemoteToolExecutionsPatch
): RemoteToolExecution[] | undefined {
  if (patch.reset) return patch.reset;
  const next = [...previous];
  const indexById = new Map<string, number>();
  for (let i = 0; i < next.length; i += 1) {
    const item = next[i];
    if (item) indexById.set(item.id, i);
  }
  for (const item of patch.upsert ?? []) {
    const idx = indexById.get(item.id);
    if (idx === undefined) {
      indexById.set(item.id, next.length);
      next.push(item);
    } else {
      next[idx] = item;
    }
  }
  if (patch.remove && patch.remove.length > 0) {
    const removed = new Set(patch.remove);
    return next.filter((item) => !removed.has(item.id));
  }
  return next;
}

export function applyRemoteSessionPatch(
  previous: RemoteSessionSnapshot,
  patch: RemoteSessionPatch
): RemoteSessionSnapshot | undefined {
  if (previous.sessionId !== patch.sessionId) return undefined;
  if (patch.baseRevision !== undefined && previous.revision !== patch.baseRevision) return undefined;
  const messages = patch.messages
    ? applyRemoteMessagesPatch(previous.messages, patch.messages)
    : previous.messages;
  if (!messages) return undefined;
  const executions = patch.executions
    ? applyRemoteExecutionsPatch(previous.executions, patch.executions)
    : previous.executions;
  if (!executions) return undefined;
  return {
    ...previous,
    ...patch.snapshot,
    sessionId: previous.sessionId,
    revision: patch.revision,
    messages,
    executions
  };
}

// ── pairing.ts ─────────────────────────────────────────────
export interface RemotePairingPayload {
  v: 1;
  deviceId: string;
  token: string;
  lanUrl?: string;
  relayUrl?: string;
  e2eeKey?: string;
  desktopName?: string;
}

type NodeBufferStatic = {
  from(input: Uint8Array | string, encoding?: string): Uint8Array & { toString(encoding: string): string };
};

function nodeBuffer(): NodeBufferStatic | undefined {
  return (globalThis as { Buffer?: NodeBufferStatic }).Buffer;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const buf = nodeBuffer();
  const b64 = typeof btoa === "function"
    ? btoa(binary)
    : buf
      ? buf.from(bytes).toString("base64")
      : (() => { throw new Error("Base64 encoder unavailable"); })();
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(input: string): Uint8Array {
  const normalized = input.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  if (typeof atob === "function") {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const buf = nodeBuffer();
  if (!buf) throw new Error("Base64 decoder unavailable");
  return new Uint8Array(buf.from(padded, "base64"));
}

function isValidWsUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "ws:" || u.protocol === "wss:";
  } catch {
    return false;
  }
}

export function encodePairingUri(payload: RemotePairingPayload): string {
  const params = new URLSearchParams();
  params.set("v", "1");
  params.set("d", payload.deviceId.trim());
  params.set("t", payload.token.trim());
  if (payload.lanUrl?.trim()) params.set("l", payload.lanUrl.trim());
  if (payload.relayUrl?.trim()) params.set("r", payload.relayUrl.trim());
  if (payload.e2eeKey?.trim()) params.set("k", payload.e2eeKey.trim());
  if (payload.desktopName?.trim()) params.set("n", payload.desktopName.trim());
  return `catmobile://pair?${params.toString()}`;
}

export function parsePairingUri(raw: string): RemotePairingPayload {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("配对内容为空");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("配对二维码格式无效");
  }
  if (url.protocol !== "catmobile:" || (url.hostname !== "pair" && url.pathname !== "//pair" && url.pathname !== "/pair")) {
    throw new Error("非 Catmobile 配对二维码");
  }
  const p = url.searchParams;
  const version = p.get("v");
  if (version !== "1") {
    throw new Error(`不支持的配对协议版本：${version ?? "未知"}`);
  }
  const deviceId = p.get("d")?.trim() ?? "";
  const token = p.get("t")?.trim() ?? "";
  if (!deviceId || !token) {
    throw new Error("配对二维码缺少 deviceId 或 token");
  }
  const lanUrl = p.get("l")?.trim() || undefined;
  const relayUrl = p.get("r")?.trim() || undefined;
  if (lanUrl && !isValidWsUrl(lanUrl)) {
    throw new Error("配对二维码中的局域网地址无效");
  }
  if (relayUrl && !isValidWsUrl(relayUrl)) {
    throw new Error("配对二维码中的中转地址无效");
  }
  if (!lanUrl && !relayUrl) {
    throw new Error("配对二维码至少需要一个局域网或中转地址");
  }
  const e2eeKey = p.get("k")?.trim() || undefined;
  if (e2eeKey) {
    const bytes = fromBase64Url(e2eeKey);
    if (bytes.length !== 32) {
      throw new Error("端到端加密密钥长度无效");
    }
  }
  const desktopName = p.get("n")?.trim() || undefined;
  return {
    v: 1,
    deviceId,
    token,
    ...(lanUrl ? { lanUrl } : {}),
    ...(relayUrl ? { relayUrl } : {}),
    ...(e2eeKey ? { e2eeKey } : {}),
    ...(desktopName ? { desktopName } : {})
  };
}

// ── crypto.ts ─────────────────────────────────────────────
function getCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== "function") {
    throw new Error("当前运行环境不支持 WebCrypto AES-GCM");
  }
  return c;
}

export function isWebCryptoAvailable(): boolean {
  const c = globalThis.crypto;
  return Boolean(c && c.subtle && typeof c.getRandomValues === "function");
}

export function generateE2eeKeyBase64Url(): string {
  const bytes = new Uint8Array(32);
  getCrypto().getRandomValues(bytes);
  return toBase64Url(bytes);
}

async function importAesKey(keyBase64Url: string, usage: KeyUsage[]): Promise<CryptoKey> {
  const raw = fromBase64Url(keyBase64Url);
  if (raw.length !== 32) {
    throw new Error("AES-256-GCM 密钥必须为 32 字节");
  }
  const subtle = getCrypto().subtle;
  return subtle.importKey("raw", raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, { name: "AES-GCM" }, false, usage);
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.v === 1 && v.enc === "aes-256-gcm" && typeof v.iv === "string" && typeof v.ct === "string";
}

export async function encryptEnvelope(plaintext: string, keyBase64Url: string): Promise<EncryptedEnvelope> {
  const cryptoApi = getCrypto();
  const key = await importAesKey(keyBase64Url, ["encrypt"]);
  const iv = new Uint8Array(12);
  cryptoApi.getRandomValues(iv);
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await cryptoApi.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    encoded as BufferSource
  );
  return {
    v: 1,
    enc: "aes-256-gcm",
    iv: toBase64Url(iv),
    ct: toBase64Url(new Uint8Array(cipherBuffer))
  };
}

export async function decryptEnvelope(envelope: EncryptedEnvelope, keyBase64Url: string): Promise<string> {
  const cryptoApi = getCrypto();
  const key = await importAesKey(keyBase64Url, ["decrypt"]);
  const iv = fromBase64Url(envelope.iv);
  const ct = fromBase64Url(envelope.ct);
  const plainBuffer = await cryptoApi.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    ct as BufferSource
  );
  return new TextDecoder().decode(plainBuffer);
}
