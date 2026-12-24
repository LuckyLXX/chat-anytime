import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type {
  WebhookDeliveryRecord,
  WebhookGatewayConfig,
  WebhookGatewayStatus,
  WebhookHost,
  WebhookNormalizedEvent,
  WebhookRule
} from "../shared/protocol.js";
import {
  coalesceWebhookEvents,
  computeWebhookCoalesceKey,
  computeWebhookDedupeKey,
  evaluateWebhookFilter,
  isWebhookHeaderDedupeKey,
  normalizeWebhookConfig,
  normalizeWebhookPayload,
  normalizeWebhookRule,
  summarizeWebhookEvent,
  WEBHOOK_DEFAULT_HOST,
  WEBHOOK_DEFAULT_PORT,
  WEBHOOK_DELIVERY_LOG_LIMIT,
  WEBHOOK_FALLBACK_DEDUPE_WINDOW_MS,
  WEBHOOK_GITEE_TIMESTAMP_WINDOW_MS,
  WEBHOOK_HEADER_DEDUPE_WINDOW_MS,
  WEBHOOK_MAX_BODY_BYTES,
  WEBHOOK_SEEN_LIMIT
} from "../shared/webhook.js";
import { writeJsonAtomic } from "./settings-store.js";

/**
 * 主进程入站 Webhook 网关：
 * - 单端口 HTTP Server，按路径 `/webhooks/<ruleId>` 分发不同代码仓库/系统规则；
 * - 支持 Gitee（密码模式 + Timestamp+HMAC-SHA256 签名密钥模式）、GitHub/Gitea HMAC-SHA256、GitLab/Generic Token；
 * - 原始 JSON 落盘、幂等去重、同分支连续推送防抖合并、立即返回 202 Accepted；
 * - 支持投递历史查询、一键重放（redeliver）与本地模拟测试（simulate）。
 */

export interface WebhookPersistedStore {
  version: 1;
  config: WebhookGatewayConfig;
  seen: string[];
  /** 每个去重键最近一次命中的毫秒时间戳（用于无交付头退化指纹短窗口 TTL 与过期清理）。 */
  seenAt?: Record<string, number>;
  deliveries: WebhookDeliveryRecord[];
}

export interface WebhookGatewayDeps {
  userDataDir: string;
  getSecret: (ruleId: string) => string | undefined;
  saveSecret: (ruleId: string, secret: string) => boolean;
  deleteSecret: (ruleId: string) => void;
  onEvent: (rule: WebhookRule, event: WebhookNormalizedEvent) => void;
  onStatusChange?: (status: WebhookGatewayStatus) => void;
  onConfigChange?: (config: WebhookGatewayConfig) => void;
  onDeliveriesChange?: (items: WebhookDeliveryRecord[]) => void;
  onLog?: (level: "info" | "warn", message: string) => void;
  now?: () => number;
}

export interface WebhookAuthResult {
  ok: boolean;
  status?: number;
  error?: string;
}

function safeEqualText(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lower) continue;
    if (Array.isArray(value)) return (value[0] ?? "").trim();
    return (value ?? "").trim();
  }
  return "";
}

/** 校验入站 Webhook 鉴权/签名（常量时间比对 + 外网暴露强制 Secret 门禁）。 */
export function verifyWebhookAuth(input: {
  rule: WebhookRule;
  host: WebhookHost;
  secret?: string;
  headers: Record<string, string | string[] | undefined>;
  url: URL;
  rawBody: Buffer;
  now: number;
}): WebhookAuthResult {
  const { rule, host, secret, headers, url, rawBody, now } = input;
  const trimmedSecret = secret?.trim() ?? "";

  if (rule.authMode === "none") {
    if (host === "0.0.0.0") {
      return { ok: false, status: 403, error: "网关已对局域网开放（0.0.0.0），无鉴权规则已被安全策略拒绝，请配置签名密钥或 Token" };
    }
    return { ok: true };
  }

  if (!trimmedSecret) {
    return { ok: false, status: 403, error: `规则「${rule.name}」尚未配置密钥/Token，已拒绝请求` };
  }

  if (rule.authMode === "gitee-sign") {
    const timestamp = headerValue(headers, "x-gitee-timestamp");
    const token = headerValue(headers, "x-gitee-token");
    if (!timestamp) {
      return { ok: false, status: 401, error: "缺少 X-Gitee-Timestamp 请求头（若 Gitee 后台使用「密码」模式，请将规则鉴权切换为 Token/密码）" };
    }
    if (!token) {
      return { ok: false, status: 401, error: "缺少 X-Gitee-Token 签名头" };
    }
    const tsNum = Number(timestamp);
    // 兼容部分内网系统发送 10 位 Unix 秒级时间戳（标准 Gitee 为 13 位毫秒）
    const tsMs = tsNum > 0 && tsNum < 1e11 ? tsNum * 1000 : tsNum;
    const deltaMs = Math.abs(now - tsMs);
    if (!Number.isFinite(tsMs) || deltaMs > WEBHOOK_GITEE_TIMESTAMP_WINDOW_MS) {
      const deltaSec = Number.isFinite(deltaMs) ? Math.round(deltaMs / 1000) : -1;
      return {
        ok: false,
        status: 401,
        error: deltaSec >= 0
          ? `X-Gitee-Timestamp 超出有效时间窗口（±5 分钟，当前时钟偏差约 ${deltaSec} 秒，请核对本机与代码平台时钟）`
          : "X-Gitee-Timestamp 格式非法"
      };
    }
    const expected = createHmac("sha256", trimmedSecret)
      .update(`${timestamp}\n${trimmedSecret}`, "utf8")
      .digest("base64");
    let decodedToken = token;
    try {
      decodedToken = decodeURIComponent(token);
    } catch {
      decodedToken = token;
    }
    if (!safeEqualText(expected, token) && !safeEqualText(expected, decodedToken)) {
      return { ok: false, status: 401, error: "Gitee 签名校验失败（X-Gitee-Token 不匹配）" };
    }
    return { ok: true };
  }

  if (rule.authMode === "hmac-sha256") {
    const rawSig = headerValue(headers, "x-hub-signature-256")
      || headerValue(headers, "x-webhook-signature-256")
      || headerValue(headers, "x-gitea-signature");
    if (!rawSig) {
      return { ok: false, status: 401, error: "缺少 HMAC-SHA256 签名头（X-Hub-Signature-256）" };
    }
    const providedHex = rawSig.startsWith("sha256=") ? rawSig.slice("sha256=".length).trim() : rawSig.trim();
    const expectedHex = createHmac("sha256", trimmedSecret).update(rawBody).digest("hex");
    if (!safeEqualText(expectedHex.toLowerCase(), providedHex.toLowerCase())) {
      return { ok: false, status: 401, error: "HMAC-SHA256 签名校验失败" };
    }
    return { ok: true };
  }

  // authMode === "token"（兼容 Gitee 密码模式、GitLab X-Gitlab-Token、Authorization: Bearer、X-Webhook-Token、?token=）
  const authHeader = headerValue(headers, "authorization");
  const bearer = /^Bearer\s+(.+)$/iu.exec(authHeader)?.[1]?.trim() ?? "";
  const candidate = headerValue(headers, "x-gitee-token")
    || headerValue(headers, "x-gitlab-token")
    || headerValue(headers, "x-webhook-token")
    || bearer
    || (url.searchParams.get("token") ?? "").trim();
  if (!candidate) {
    return { ok: false, status: 401, error: "缺少访问 Token（支持 X-Gitee-Token / X-Gitlab-Token / Authorization: Bearer / ?token=）" };
  }
  if (!safeEqualText(trimmedSecret, candidate)) {
    return { ok: false, status: 401, error: "访问 Token / 密码校验失败" };
  }
  return { ok: true };
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store"
  });
  res.end(body);
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<{ ok: true; raw: Buffer } | { ok: false }> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) return { ok: false };
    chunks.push(buf);
  }
  return { ok: true, raw: Buffer.concat(chunks) };
}

function parseWebhookRequestBody(
  rawText: string,
  contentType: string
): { ok: true; body: unknown; normalizedJsonText: string } | { ok: false } {
  const trimmedText = rawText.trim();
  if (!trimmedText) return { ok: true, body: {}, normalizedJsonText: "{}" };
  const isFormUrlEncoded = contentType.toLowerCase().includes("application/x-www-form-urlencoded");
  if (!isFormUrlEncoded) {
    try {
      return { ok: true, body: JSON.parse(trimmedText), normalizedJsonText: rawText };
    } catch {
      // 部分旧版平台未正确声明 Content-Type 却按 payload=%7B...%7D 表单编码发送，做一次兼容兜底
    }
  }
  if (isFormUrlEncoded || trimmedText.startsWith("payload=")) {
    try {
      const params = new URLSearchParams(trimmedText);
      const payload = params.get("payload")?.trim();
      if (!payload) return { ok: false };
      return { ok: true, body: JSON.parse(payload), normalizedJsonText: payload };
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

const VIRTUAL_NIC_PATTERN = /\b(vethernet|wsl|hyper-v|docker|vmware|vmnet|virtualbox|vbox|loopback|tailscale|zerotier|utun|tun|tap|virbr|br-)\b/iu;

function collectLanIpv4Addresses(): string[] {
  const interfaces = networkInterfaces();
  const physical: string[] = [];
  const fallback: string[] = [];
  const seen = new Set<string>();
  for (const [name, entries] of Object.entries(interfaces)) {
    const isVirtualName = VIRTUAL_NIC_PATTERN.test(name);
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (seen.has(entry.address)) continue;
      seen.add(entry.address);
      const isLinkLocal = entry.address.startsWith("169.254.");
      if (isVirtualName || isLinkLocal) fallback.push(entry.address);
      else physical.push(entry.address);
    }
  }
  return [...physical, ...fallback];
}

function emptyStore(): WebhookPersistedStore {
  return {
    version: 1,
    config: {
      enabled: false,
      host: WEBHOOK_DEFAULT_HOST,
      port: WEBHOOK_DEFAULT_PORT,
      rules: []
    },
    seen: [],
    seenAt: {},
    deliveries: []
  };
}

interface PendingCoalesceBucket {
  ruleId: string;
  rule: WebhookRule;
  events: WebhookNormalizedEvent[];
  dedupeKeys: string[];
  timer: ReturnType<typeof setTimeout>;
}

export class WebhookGateway {
  private readonly storePath: string;
  private readonly deliveriesDir: string;
  private readonly now: () => number;
  private store: WebhookPersistedStore;
  private server: Server | undefined;
  private listening = false;
  private actualPort: number | undefined;
  private lastError: string | undefined;
  private updatedAt: number;
  private readonly pendingCoalesce = new Map<string, PendingCoalesceBucket>();
  private startChain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly deps: WebhookGatewayDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.storePath = join(deps.userDataDir, "pidesktop-webhooks.json");
    this.deliveriesDir = join(deps.userDataDir, "pidesktop-webhooks", "deliveries");
    this.updatedAt = this.now();
    this.store = this.loadStore();
  }

  private log(level: "info" | "warn", message: string): void {
    this.deps.onLog?.(level, message);
  }

  private loadStore(): WebhookPersistedStore {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.storePath, "utf8"));
    } catch {
      return emptyStore();
    }
    const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const config = normalizeWebhookConfig(obj.config);
    // 同步真实的 secretConfigured 状态，防止 credentials.json 变动导致 UI 假象。
    config.rules = config.rules.map((rule) => {
      const hasSecret = Boolean(this.deps.getSecret(rule.id)?.trim());
      const { secretConfigured: _drop, ...rest } = rule;
      return hasSecret ? { ...rest, secretConfigured: true } : rest;
    });
    const seen = Array.isArray(obj.seen)
      ? obj.seen.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(-WEBHOOK_SEEN_LIMIT)
      : [];
    const seenSet = new Set(seen);
    const seenAt: Record<string, number> = {};
    if (obj.seenAt && typeof obj.seenAt === "object" && !Array.isArray(obj.seenAt)) {
      for (const [k, v] of Object.entries(obj.seenAt as Record<string, unknown>)) {
        if (seenSet.has(k) && typeof v === "number" && Number.isFinite(v)) {
          seenAt[k] = v;
        }
      }
    }
    const deliveries = Array.isArray(obj.deliveries)
      ? (obj.deliveries as WebhookDeliveryRecord[]).slice(-WEBHOOK_DELIVERY_LOG_LIMIT)
      : [];
    return { version: 1, config, seen, seenAt, deliveries };
  }

  private persistStore(): void {
    try {
      writeJsonAtomic(this.storePath, this.store);
    } catch (error) {
      this.log("warn", `写入 Webhook 状态失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private savePayloadFile(deliveryId: string, rawText: string): string | undefined {
    try {
      mkdirSync(this.deliveriesDir, { recursive: true });
      const safeId = deliveryId.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 64);
      const filePath = join(this.deliveriesDir, `${safeId}.json`);
      writeFileSync(filePath, rawText, "utf8");
      this.prunePayloadFiles();
      return filePath;
    } catch (error) {
      this.log("warn", `落盘 Webhook 原始载荷失败：${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  private prunePayloadFiles(): void {
    try {
      const keep = new Set(this.store.deliveries.map((item) => item.payloadPath).filter(Boolean));
      const files = readdirSync(this.deliveriesDir);
      if (files.length <= WEBHOOK_DELIVERY_LOG_LIMIT + 10) return;
      for (const name of files) {
        const full = join(this.deliveriesDir, name);
        if (!keep.has(full)) {
          try {
            unlinkSync(full);
          } catch {
            // 忽略单文件清理失败
          }
        }
      }
    } catch {
      // 忽略目录遍历失败
    }
  }

  private recordDelivery(record: WebhookDeliveryRecord): void {
    this.store.deliveries.push(record);
    if (this.store.deliveries.length > WEBHOOK_DELIVERY_LOG_LIMIT) {
      this.store.deliveries = this.store.deliveries.slice(-WEBHOOK_DELIVERY_LOG_LIMIT);
    }
    this.persistStore();
    this.emitStatus();
    this.deps.onDeliveriesChange?.(this.deliveries());
  }

  private isRecentlySeen(key: string, nowMs: number): boolean {
    if (!this.store.seen.includes(key)) return false;
    const seenAt = this.store.seenAt?.[key];
    if (isWebhookHeaderDedupeKey(key)) {
      // 平台唯一交付头：无时间戳（旧版数据）或 24h 内均视为重复投递
      if (seenAt === undefined) return true;
      return nowMs - seenAt <= WEBHOOK_HEADER_DEDUPE_WINDOW_MS;
    }
    // 退化字段指纹（无交付头）：仅在短窗口（30 秒）内防重传，绝不永久锁死后续合法触发
    if (seenAt === undefined) return false;
    return nowMs - seenAt <= WEBHOOK_FALLBACK_DEDUPE_WINDOW_MS;
  }

  private markSeen(key: string, nowMs: number): void {
    const seenAtMap = (this.store.seenAt ??= {});
    const existingIdx = this.store.seen.indexOf(key);
    if (existingIdx >= 0) this.store.seen.splice(existingIdx, 1);
    this.store.seen.push(key);
    seenAtMap[key] = nowMs;

    // 顺手清理已过期的去重记录，避免无效键挤占上限
    const pruned: string[] = [];
    for (const item of this.store.seen) {
      const ts = seenAtMap[item];
      const windowMs = isWebhookHeaderDedupeKey(item)
        ? WEBHOOK_HEADER_DEDUPE_WINDOW_MS
        : WEBHOOK_FALLBACK_DEDUPE_WINDOW_MS;
      if (ts !== undefined && nowMs - ts > windowMs) {
        delete seenAtMap[item];
        continue;
      }
      pruned.push(item);
    }
    if (pruned.length > WEBHOOK_SEEN_LIMIT) {
      const dropped = pruned.splice(0, pruned.length - WEBHOOK_SEEN_LIMIT);
      for (const oldKey of dropped) delete seenAtMap[oldKey];
    }
    this.store.seen = pruned;
  }

  private unmarkSeen(keys: readonly string[]): void {
    if (keys.length === 0) return;
    const dropSet = new Set(keys);
    this.store.seen = this.store.seen.filter((item) => !dropSet.has(item));
    if (this.store.seenAt) {
      for (const key of keys) delete this.store.seenAt[key];
    }
  }

  /** 由运行时回写已接收投递的真实执行结果（避免下游失败或门禁跳过后界面仍显示绿色「已派发」）。 */
  updateDeliveryOutcome(deliveryIds: readonly string[], status: "accepted" | "filtered" | "error", reason?: string): void {
    if (deliveryIds.length === 0) return;
    const targetIds = new Set(deliveryIds);
    let changed = false;
    for (const record of this.store.deliveries) {
      if (!targetIds.has(record.id)) continue;
      record.status = status;
      if (reason !== undefined) {
        record.reason = reason || undefined;
      }
      changed = true;
    }
    if (!changed) return;
    this.persistStore();
    this.emitStatus();
    this.deps.onDeliveriesChange?.(this.deliveries());
  }

  config(): WebhookGatewayConfig {
    return JSON.parse(JSON.stringify(this.store.config)) as WebhookGatewayConfig;
  }

  deliveries(limit = 50): WebhookDeliveryRecord[] {
    const capped = Math.max(1, Math.min(WEBHOOK_DELIVERY_LOG_LIMIT, Math.round(limit)));
    return [...this.store.deliveries].slice(-capped).reverse();
  }

  status(): WebhookGatewayStatus {
    const cfg = this.store.config;
    const port = this.actualPort ?? cfg.port;
    const endpoint = this.listening ? `http://${cfg.host === "0.0.0.0" ? "127.0.0.1" : cfg.host}:${port}` : undefined;
    const lanEndpoints = this.listening && cfg.host === "0.0.0.0"
      ? collectLanIpv4Addresses().map((ip) => `http://${ip}:${port}`)
      : [];
    return {
      enabled: cfg.enabled,
      listening: this.listening,
      host: cfg.host,
      port,
      ...(endpoint ? { endpoint } : {}),
      lanEndpoints,
      ...(this.lastError ? { error: this.lastError } : {}),
      updatedAt: this.updatedAt,
      ruleCount: cfg.rules.length,
      activeRuleCount: cfg.rules.filter((rule) => rule.enabled).length,
      recentDeliveryCount: this.store.deliveries.length
    };
  }

  private emitStatus(): void {
    this.updatedAt = this.now();
    this.deps.onStatusChange?.(this.status());
  }

  private emitConfig(): void {
    this.deps.onConfigChange?.(this.config());
  }

  start(): Promise<void> {
    const task = this.startChain.then(() => this.startUnlocked(), () => this.startUnlocked());
    this.startChain = task.catch(() => undefined);
    return task;
  }

  private async startUnlocked(): Promise<void> {
    if (this.disposed) return;
    const cfg = this.store.config;
    if (!cfg.enabled) {
      await this.stopServer();
      this.lastError = undefined;
      this.emitStatus();
      return;
    }
    await this.stopServer();
    if (this.disposed) return;
    this.lastError = undefined;
    await new Promise<void>((resolve) => {
      const created = createServer((req, res) => {
        void this.handleHttpRequest(req, res).catch((error) => {
          this.log("warn", `Webhook 请求处理异常：${error instanceof Error ? error.message : String(error)}`);
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: "Webhook 服务内部错误" });
        });
      });
      created.on("error", (error: NodeJS.ErrnoException) => {
        this.server = undefined;
        this.listening = false;
        this.actualPort = undefined;
        this.lastError = error.code === "EADDRINUSE"
          ? `端口 ${cfg.port} 已被占用，请在 Webhook 设置中更换端口`
          : `监听失败：${error.message}`;
        this.log("warn", `Webhook 网关启动失败：${this.lastError}`);
        this.emitStatus();
        resolve();
      });
      created.listen(cfg.port, cfg.host, () => {
        this.server = created;
        this.listening = true;
        const addr = created.address();
        this.actualPort = typeof addr === "object" && addr ? addr.port : cfg.port;
        this.lastError = undefined;
        this.log("info", `Webhook 网关已启动：http://${cfg.host}:${this.actualPort}/webhooks/<ruleId>`);
        this.emitStatus();
        resolve();
      });
    });
  }

  private async stopServer(): Promise<void> {
    const existing = this.server;
    this.server = undefined;
    this.listening = false;
    this.actualPort = undefined;
    if (!existing) return;
    await new Promise<void>((resolve) => {
      existing.close(() => resolve());
      // 主动关闭内网反向代理或 Git 平台保持的空闲 keep-alive 连接，防止重绑端口阻塞
      existing.closeIdleConnections?.();
      existing.closeAllConnections?.();
    });
  }

  async saveGatewaySettings(input: { enabled: boolean; host: WebhookHost; port: number }): Promise<{ ok: boolean; error?: string }> {
    const nextConfig = normalizeWebhookConfig({
      ...this.store.config,
      enabled: input.enabled,
      host: input.host,
      port: input.port
    });
    this.store.config = nextConfig;
    this.persistStore();
    this.emitConfig();
    await this.start();
    if (this.lastError) return { ok: false, error: this.lastError };
    return { ok: true };
  }

  saveRule(rawRule: WebhookRule, secret?: string): { ok: boolean; rule?: WebhookRule; error?: string } {
    const normalized = normalizeWebhookRule(rawRule);
    if (!normalized) {
      return { ok: false, error: "规则 ID 不合法（仅限 1–48 位字母、数字、下划线或短横线）" };
    }
    let secretConfigured = Boolean(this.deps.getSecret(normalized.id)?.trim());
    let secretError: string | undefined;
    const trimmedSecret = secret?.trim();
    if (trimmedSecret) {
      if (this.deps.saveSecret(normalized.id, trimmedSecret)) {
        secretConfigured = true;
      } else {
        secretError = "系统加密存储不可用，Webhook 密钥未能保存";
      }
    }
    const { secretConfigured: _drop, ...rest } = normalized;
    const savedRule: WebhookRule = secretConfigured ? { ...rest, secretConfigured: true } : rest;
    const exists = this.store.config.rules.some((item) => item.id === savedRule.id);
    this.store.config.rules = exists
      ? this.store.config.rules.map((item) => (item.id === savedRule.id ? savedRule : item))
      : [...this.store.config.rules, savedRule];
    this.persistStore();
    this.emitConfig();
    this.emitStatus();
    if (secretError) return { ok: false, rule: savedRule, error: secretError };
    return { ok: true, rule: savedRule };
  }

  deleteRule(ruleId: string): { ok: boolean } {
    this.store.config.rules = this.store.config.rules.filter((item) => item.id !== ruleId);
    this.deps.deleteSecret(ruleId);
    // 清理该规则仍在防抖窗口中的待派发事件
    const cancelledDeliveryIds: string[] = [];
    for (const [key, bucket] of this.pendingCoalesce.entries()) {
      if (bucket.ruleId !== ruleId) continue;
      clearTimeout(bucket.timer);
      this.pendingCoalesce.delete(key);
      cancelledDeliveryIds.push(...bucket.events.flatMap((e) => e.deliveryIds ?? [e.deliveryId]));
    }
    if (cancelledDeliveryIds.length > 0) {
      this.updateDeliveryOutcome(cancelledDeliveryIds, "filtered", "防抖等待期间规则已删除");
    }
    this.persistStore();
    this.emitConfig();
    this.emitStatus();
    return { ok: true };
  }

  private dispatchWithCoalesce(rule: WebhookRule, event: WebhookNormalizedEvent, dedupeKey?: string): void {
    const coalesceKey = rule.debounceSeconds > 0 ? computeWebhookCoalesceKey(event) : undefined;
    if (!coalesceKey) {
      this.deps.onEvent(rule, event);
      return;
    }
    const existing = this.pendingCoalesce.get(coalesceKey);
    if (existing) {
      clearTimeout(existing.timer);
      existing.events.push(event);
      if (dedupeKey) existing.dedupeKeys.push(dedupeKey);
      existing.rule = rule;
      existing.timer = setTimeout(() => {
        this.flushCoalesceKey(coalesceKey);
      }, rule.debounceSeconds * 1000);
      existing.timer.unref?.();
      return;
    }
    const bucket: PendingCoalesceBucket = {
      ruleId: rule.id,
      rule,
      events: [event],
      dedupeKeys: dedupeKey ? [dedupeKey] : [],
      timer: setTimeout(() => {
        this.flushCoalesceKey(coalesceKey);
      }, rule.debounceSeconds * 1000)
    };
    bucket.timer.unref?.();
    this.pendingCoalesce.set(coalesceKey, bucket);
  }

  private flushCoalesceKey(key: string): void {
    const bucket = this.pendingCoalesce.get(key);
    if (!bucket) return;
    this.pendingCoalesce.delete(key);
    if (bucket.events.length === 0) return;
    const latestRule = this.store.config.rules.find((item) => item.id === bucket.ruleId);
    const allDeliveryIds = bucket.events.flatMap((item) => item.deliveryIds ?? [item.deliveryId]);
    if (!latestRule || !latestRule.enabled) {
      this.updateDeliveryOutcome(allDeliveryIds, "filtered", "防抖等待期间规则已停用或删除");
      return;
    }
    const merged = coalesceWebhookEvents(bucket.events);
    this.deps.onEvent(latestRule, merged);
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/webhooks/health") {
      sendJson(res, 200, {
        ok: true,
        listening: this.listening,
        activeRules: this.store.config.rules.filter((r) => r.enabled).length
      });
      return;
    }

    const match = /^\/webhooks\/([A-Za-z0-9_-]{1,48})\/?$/u.exec(url.pathname);
    if (req.method !== "POST" || !match) {
      sendJson(res, 404, { ok: false, error: "未知路径，请使用 POST /webhooks/<ruleId> 或 GET /webhooks/health" });
      return;
    }

    const ruleId = match[1]!;
    const rule = this.store.config.rules.find((item) => item.id === ruleId);
    if (!rule) {
      sendJson(res, 404, { ok: false, error: `未找到 Webhook 规则：${ruleId}` });
      return;
    }

    const bodyResult = await readRawBody(req, WEBHOOK_MAX_BODY_BYTES);
    if (!bodyResult.ok) {
      sendJson(res, 413, { ok: false, error: `请求体超过 ${WEBHOOK_MAX_BODY_BYTES} 字节上限` });
      return;
    }

    const receivedAt = this.now();
    const deliveryId = `wh-${receivedAt}-${randomUUID().slice(0, 8)}`;
    const auth = verifyWebhookAuth({
      rule,
      host: this.store.config.host,
      secret: this.deps.getSecret(rule.id),
      headers: req.headers,
      url,
      rawBody: bodyResult.raw,
      now: receivedAt
    });
    if (!auth.ok) {
      this.recordDelivery({
        id: deliveryId,
        ruleId: rule.id,
        ruleName: rule.name,
        provider: rule.provider,
        eventType: "generic",
        rawEvent: headerValue(req.headers, "x-gitee-event") || headerValue(req.headers, "x-github-event") || headerValue(req.headers, "x-gitlab-event") || "unknown",
        status: "rejected",
        reason: auth.error,
        httpStatus: auth.status ?? 401,
        receivedAt
      });
      sendJson(res, auth.status ?? 401, { ok: false, error: auth.error });
      return;
    }

    const rawText = bodyResult.raw.toString("utf8");
    const contentType = headerValue(req.headers, "content-type");
    const parsedResult = parseWebhookRequestBody(rawText, contentType);
    if (!parsedResult.ok) {
      this.recordDelivery({
        id: deliveryId,
        ruleId: rule.id,
        ruleName: rule.name,
        provider: rule.provider,
        eventType: "generic",
        rawEvent: "invalid-json",
        status: "error",
        reason: "请求体不是合法 JSON（也未解析到表单 payload JSON）",
        httpStatus: 400,
        receivedAt
      });
      sendJson(res, 400, { ok: false, error: "请求体不是合法 JSON" });
      return;
    }
    const parsedBody = parsedResult.body;

    const payloadPath = this.savePayloadFile(deliveryId, parsedResult.normalizedJsonText);
    const event = normalizeWebhookPayload({
      rule,
      deliveryId,
      headers: req.headers,
      body: parsedBody,
      receivedAt
    });
    if (payloadPath) event.payloadPath = payloadPath;

    const summary = summarizeWebhookEvent(event);

    if (event.eventType === "ping") {
      this.recordDelivery({
        id: deliveryId,
        ruleId: rule.id,
        ruleName: rule.name,
        provider: rule.provider,
        eventType: "ping",
        rawEvent: event.rawEvent,
        ...(event.repoFullName ? { repoFullName: event.repoFullName } : {}),
        status: "ping",
        reason: "测试连通性成功",
        httpStatus: 200,
        receivedAt,
        ...(payloadPath ? { payloadPath } : {}),
        summary
      });
      sendJson(res, 200, { ok: true, deliveryId, ping: true, message: "CA Webhook 连通测试成功" });
      return;
    }

    const dedupeKey = computeWebhookDedupeKey(rule.id, req.headers, event);
    if (this.isRecentlySeen(dedupeKey, receivedAt)) {
      this.recordDelivery({
        id: deliveryId,
        ruleId: rule.id,
        ruleName: rule.name,
        provider: rule.provider,
        eventType: event.eventType,
        rawEvent: event.rawEvent,
        ...(event.repoFullName ? { repoFullName: event.repoFullName } : {}),
        ...(event.branch ? { branch: event.branch } : {}),
        ...(event.sender ? { sender: event.sender } : {}),
        status: "duplicate",
        reason: "重复投递，已幂等跳过",
        httpStatus: 202,
        receivedAt,
        ...(payloadPath ? { payloadPath } : {}),
        summary
      });
      sendJson(res, 202, { ok: true, deliveryId, duplicate: true });
      return;
    }

    const filter = evaluateWebhookFilter(rule, event);
    if (!filter.allow) {
      this.recordDelivery({
        id: deliveryId,
        ruleId: rule.id,
        ruleName: rule.name,
        provider: rule.provider,
        eventType: event.eventType,
        rawEvent: event.rawEvent,
        ...(event.repoFullName ? { repoFullName: event.repoFullName } : {}),
        ...(event.branch ? { branch: event.branch } : {}),
        ...(event.sender ? { sender: event.sender } : {}),
        status: "filtered",
        reason: filter.reason,
        httpStatus: 202,
        receivedAt,
        ...(payloadPath ? { payloadPath } : {}),
        summary
      });
      sendJson(res, 202, { ok: true, deliveryId, filtered: true, reason: filter.reason });
      return;
    }

    this.markSeen(dedupeKey, receivedAt);
    const willDebounce = rule.debounceSeconds > 0 && Boolean(computeWebhookCoalesceKey(event));
    this.recordDelivery({
      id: deliveryId,
      ruleId: rule.id,
      ruleName: rule.name,
      provider: rule.provider,
      eventType: event.eventType,
      rawEvent: event.rawEvent,
      ...(event.repoFullName ? { repoFullName: event.repoFullName } : {}),
      ...(event.branch ? { branch: event.branch } : {}),
      ...(event.sender ? { sender: event.sender } : {}),
      status: "accepted",
      ...(willDebounce ? { reason: `已接收，防抖合并等待中（${rule.debounceSeconds}s）` } : {}),
      httpStatus: 202,
      receivedAt,
      ...(payloadPath ? { payloadPath } : {}),
      summary
    });

    this.dispatchWithCoalesce(rule, event, dedupeKey);
    sendJson(res, 202, { ok: true, deliveryId, accepted: true, summary });
  }

  /** 一键重放历史投递记录（绕过去重与防抖，便于本地调试总控分诊与审查提示词）。 */
  redeliver(deliveryId: string): { ok: boolean; message?: string; error?: string } {
    const existing = this.store.deliveries.find((item) => item.id === deliveryId);
    if (!existing) return { ok: false, error: `未找到投递记录：${deliveryId}` };
    const rule = this.store.config.rules.find((item) => item.id === existing.ruleId);
    if (!rule) return { ok: false, error: `关联规则「${existing.ruleId}」已被删除` };
    if (!existing.payloadPath || !existsSync(existing.payloadPath)) {
      return { ok: false, error: "原始载荷文件已清理，无法重放" };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(existing.payloadPath, "utf8"));
    } catch {
      return { ok: false, error: "原始载荷文件损坏，无法重放" };
    }
    const receivedAt = this.now();
    const replayId = `wh-replay-${receivedAt}-${randomUUID().slice(0, 6)}`;
    const headers: Record<string, string> = {};
    if (rule.provider === "gitee") headers["x-gitee-event"] = existing.rawEvent;
    else if (rule.provider === "github") headers["x-github-event"] = existing.rawEvent;
    else if (rule.provider === "gitlab") headers["x-gitlab-event"] = existing.rawEvent;
    const event = normalizeWebhookPayload({
      rule,
      deliveryId: replayId,
      headers,
      body: parsed,
      receivedAt
    });
    event.payloadPath = existing.payloadPath;
    const summary = `重放：${summarizeWebhookEvent(event)}`;
    this.recordDelivery({
      id: replayId,
      ruleId: rule.id,
      ruleName: rule.name,
      provider: rule.provider,
      eventType: event.eventType,
      rawEvent: event.rawEvent,
      ...(event.repoFullName ? { repoFullName: event.repoFullName } : {}),
      ...(event.branch ? { branch: event.branch } : {}),
      ...(event.sender ? { sender: event.sender } : {}),
      status: "accepted",
      reason: `手动重放自 ${deliveryId}`,
      httpStatus: 202,
      receivedAt,
      payloadPath: existing.payloadPath,
      summary
    });
    this.deps.onEvent(rule, event);
    return { ok: true, message: `已重放投递至总控/执行链路（${replayId}）` };
  }

  /** 发送一条本地模拟事件（无需配置外网/内网 Gitee 即可端到端验证总控接单与分诊）。 */
  simulate(ruleId: string, eventType: "push" | "merge_request" = "push"): { ok: boolean; message?: string; error?: string } {
    const rule = this.store.config.rules.find((item) => item.id === ruleId);
    if (!rule) return { ok: false, error: `未找到规则：${ruleId}` };
    const receivedAt = this.now();
    const simId = `wh-sim-${receivedAt}-${randomUUID().slice(0, 6)}`;
    const branch = rule.branches?.[0]?.replace(/\*/gu, "demo") || "main";
    const repoName = rule.repoFilter || rule.id;
    const body = eventType === "merge_request"
      ? {
          hook_name: "merge_request_hooks",
          action: "open",
          repository: { name: repoName, full_name: `demo/${repoName}` },
          sender: { name: "模拟开发者" },
          pull_request: {
            number: 101,
            title: "[模拟演练] 优化业务校验逻辑",
            body: "这是一条来自 CA 本地模拟器的 Gitee PR 测试事件，用于验证总控分析与派单链路。",
            source_branch: "feat/webhook-sim",
            target_branch: branch
          }
        }
      : {
          hook_name: "push_hooks",
          ref: `refs/heads/${branch}`,
          repository: { name: repoName, full_name: `demo/${repoName}` },
          pusher: { name: "模拟开发者" },
          commits: [
            {
              id: "sim0001",
              message: "[模拟演练] 提交代码变更用于验证总控 Review 派单",
              author: { name: "模拟开发者" },
              modified: ["src/index.ts"]
            }
          ]
        };
    const rawText = JSON.stringify(body, null, 2);
    const payloadPath = this.savePayloadFile(simId, rawText);
    const event = normalizeWebhookPayload({
      rule,
      deliveryId: simId,
      headers: {
        "x-gitee-event": eventType === "merge_request" ? "Merge Request Hook" : "Push Hook",
        "x-github-event": eventType === "merge_request" ? "pull_request" : "push",
        "x-gitlab-event": eventType === "merge_request" ? "Merge Request Hook" : "Push Hook"
      },
      body,
      receivedAt
    });
    if (payloadPath) event.payloadPath = payloadPath;
    const summary = `模拟：${summarizeWebhookEvent(event)}`;
    this.recordDelivery({
      id: simId,
      ruleId: rule.id,
      ruleName: rule.name,
      provider: rule.provider,
      eventType: event.eventType,
      rawEvent: event.rawEvent,
      ...(event.repoFullName ? { repoFullName: event.repoFullName } : {}),
      ...(event.branch ? { branch: event.branch } : {}),
      ...(event.sender ? { sender: event.sender } : {}),
      status: "accepted",
      reason: "本地模拟测试事件",
      httpStatus: 202,
      receivedAt,
      ...(payloadPath ? { payloadPath } : {}),
      summary
    });
    this.deps.onEvent(rule, event);
    return { ok: true, message: `已发送模拟 ${eventType} 事件（${simId}）` };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const droppedDeliveryIds: string[] = [];
    const droppedDedupeKeys: string[] = [];
    for (const bucket of this.pendingCoalesce.values()) {
      clearTimeout(bucket.timer);
      droppedDeliveryIds.push(...bucket.events.flatMap((e) => e.deliveryIds ?? [e.deliveryId]));
      droppedDedupeKeys.push(...bucket.dedupeKeys);
    }
    this.pendingCoalesce.clear();
    if (droppedDedupeKeys.length > 0) this.unmarkSeen(droppedDedupeKeys);
    if (droppedDeliveryIds.length > 0) {
      this.updateDeliveryOutcome(droppedDeliveryIds, "error", "防抖合并期间应用退出，事件未触发（可点击重放）");
    }
    await this.stopServer();
  }
}
