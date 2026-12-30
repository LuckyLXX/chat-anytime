import { IM_MAX_CARD_BYTES, IM_DEFAULT_DOMAIN } from "../shared/im.js";

/**
 * 飞书 OpenAPI 的最小客户端（2026-11-12，IM 通道 P1）。
 *
 * 只做四件事：取 tenant_access_token（缓存 + 提前 30 分钟刷新）、发文本、发卡片、
 * 更新卡片，外加读一次机器人信息（设置页「测试连接」用）。`fetch` / `now` /
 * `sleep` 全部可注入，单元测试零网络。
 *
 * 三条硬约束（官方文档）：
 * - 同一 chat 发送 5 QPS ⇒ 按 chat_id 串行 + 最小间隔 200ms；
 * - 卡片体 ≤ 30KB ⇒ 发送前用 JSON 字符串字节数预校验（超长由调用方切片）；
 * - 更新卡片仅限 14 天内、且卡片必须 `config.update_multi: true`（由卡片构造保证）。
 *
 * 错误统一成 `{ ok: false, code?, message }`：调用方（网关）只需要人话原因，
 * 不能因为一次 400 抛异常把整条消息链断掉。
 */

export interface ImApiOk<T> {
  ok: true;
  data: T;
}

/** request() 的内部返回：多带一份完整信封（顶层字段不都在 data 里，如 `/bot/v3/info` 的 bot）。 */
type ImApiEnvelopeOk<T> = ImApiOk<T> & { envelope: Record<string, unknown> };

export interface ImApiError {
  ok: false;
  code?: number;
  message: string;
}

export type ImApiResult<T> = ImApiOk<T> | ImApiError;

export const IM_TOKEN_REFRESH_MARGIN_MS = 30 * 60 * 1000;
/** 同一 chat 的发送最小间隔（5 QPS）。 */
export const IM_SEND_MIN_INTERVAL_MS = 200;
/** 卡片更新仅限 14 天内的消息。 */
export const IM_CARD_UPDATE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** 单次 OpenAPI 请求超时上限，避免半开连接把串行发送链永久卡死。 */
export const IM_API_REQUEST_TIMEOUT_MS = 15_000;
/** HTTP 429 / 飞书限流码（99991400）的最大退避重试次数。 */
export const IM_MAX_RATE_LIMIT_RETRIES = 2;
const IM_RATE_LIMIT_MIN_DELAY_MS = 200;
const IM_RATE_LIMIT_MAX_DELAY_MS = 10_000;
const FEISHU_RATE_LIMIT_CODE = 99991400;
/** 飞书消息图片/文件收发硬上限（20 MB）：前置 Content-Length 校验 + 流式读取硬熔断。 */
export const IM_MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const MAX_LAST_SENT_KEYS = 512;

export interface ImFeishuApiOptions {
  appId: string;
  appSecret: string;
  /** 开放平台域名（缺省 open.feishu.cn；可传完整 https:// 前缀）。 */
  domain?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 测试可调；缺省 5 QPS。 */
  sendMinIntervalMs?: number;
}

/** 统一成 https://host（无尾斜杠）。 */
export function imApiBaseUrl(domain?: string): string {
  const raw = (domain ?? IM_DEFAULT_DOMAIN).trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return `https://${raw || IM_DEFAULT_DOMAIN}`;
}

function textBytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

interface TokenState {
  token: string;
  /** token 到期的绝对时间（毫秒）。 */
  expiresAt: number;
}

export class ImFeishuApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly sendMinIntervalMs: number;
  private tokenState: TokenState | undefined;
  private tokenInFlight: Promise<ImApiResult<string>> | undefined;
  /** 每个 chat（或 message）一条串行链 + 上次发送时间。 */
  private readonly sendChains = new Map<string, Promise<void>>();
  private readonly lastSentAt = new Map<string, number>();

  constructor(private readonly options: ImFeishuApiOptions) {
    this.baseUrl = imApiBaseUrl(options.domain);
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
    this.sendMinIntervalMs = options.sendMinIntervalMs ?? IM_SEND_MIN_INTERVAL_MS;
  }

  /** 当前缓存的 token（测试用；生产代码只走 tenantToken()）。 */
  cachedToken(): string | undefined {
    return this.tokenState?.token;
  }

  /** 取 token：剩余不足 30 分钟才换新；并发调用单飞。 */
  async tenantToken(): Promise<ImApiResult<string>> {
    const cached = this.tokenState;
    if (cached && this.now() < cached.expiresAt - IM_TOKEN_REFRESH_MARGIN_MS) {
      return { ok: true, data: cached.token };
    }
    if (this.tokenInFlight) return this.tokenInFlight;
    const task = this.fetchToken().finally(() => {
      this.tokenInFlight = undefined;
    });
    this.tokenInFlight = task;
    return task;
  }

  private async fetchToken(): Promise<ImApiResult<string>> {
    const result = await this.request<{ tenant_access_token?: unknown; expire?: unknown }>(
      "POST",
      "/open-apis/auth/v3/tenant_access_token/internal",
      { app_id: this.options.appId, app_secret: this.options.appSecret },
      { auth: false }
    );
    if (!result.ok) return result;
    // token 接口把两个字段放在**响应顶层**（不在 data 里）；两处都读，平台挪位置也不静默失败。
    const source = (result.envelope.tenant_access_token !== undefined ? result.envelope : result.data) as { tenant_access_token?: unknown; expire?: unknown };
    const token = typeof source.tenant_access_token === "string" ? source.tenant_access_token : "";
    if (!token) return { ok: false, message: "飞书没有返回 tenant_access_token（请检查 App ID / App Secret）" };
    const expireSeconds = typeof source.expire === "number" && Number.isFinite(source.expire) ? source.expire : 7200;
    this.tokenState = { token, expiresAt: this.now() + Math.max(60, expireSeconds) * 1000 };
    return { ok: true, data: token };
  }

  /**
   * 机器人信息（测试连接用；需要 token）。
   * 注意 `/bot/v3/info` 的机器人在**响应顶层** `bot`（不在 `data` 里）——两处都读，
   * 平台哪天把它挪进 `data` 也不会静默变成「未命名机器人」。
   */
  async botInfo(): Promise<ImApiResult<{ name: string; openId?: string }>> {
    const result = await this.request<{ bot?: { app_name?: unknown; open_id?: unknown } }>("GET", "/open-apis/bot/v3/info", undefined, { auth: true });
    if (!result.ok) return result;
    const bot = (result.envelope.bot ?? result.data.bot) as { app_name?: unknown; open_id?: unknown } | undefined;
    const name = bot && typeof bot.app_name === "string" && bot.app_name.trim() ? bot.app_name.trim() : "";
    const openId = bot && typeof bot.open_id === "string" ? bot.open_id : undefined;
    return { ok: true, data: { name: name || "（未命名机器人）", ...(openId ? { openId } : {}) } };
  }

  async sendText(chatId: string, text: string): Promise<ImApiResult<{ messageId: string }>> {
    return this.send(chatId, "text", JSON.stringify({ text }));
  }

  /** 发卡片：卡片 JSON 超过 30KB 直接拒绝（调用方应先切片，绝不发一条必然 400 的消息）。 */
  async sendCard(chatId: string, card: unknown): Promise<ImApiResult<{ messageId: string }>> {
    const content = JSON.stringify(card);
    if (textBytes(content) > IM_MAX_CARD_BYTES) {
      return { ok: false, message: `卡片体超过 ${Math.round(IM_MAX_CARD_BYTES / 1024)}KB（${textBytes(content)} 字节），需要先切片` };
    }
    return this.send(chatId, "interactive", content);
  }

  async sendImage(chatId: string, imageKey: string): Promise<ImApiResult<{ messageId: string }>> {
    return this.send(chatId, "image", JSON.stringify({ image_key: imageKey }));
  }

  async sendFile(chatId: string, fileKey: string): Promise<ImApiResult<{ messageId: string }>> {
    return this.send(chatId, "file", JSON.stringify({ file_key: fileKey }));
  }

  /** 为指定消息添加表情回复（如 EYES 表示已收到正在处理，DONE 表示已完成）。 */
  async addReaction(messageId: string, emojiType: string): Promise<ImApiResult<{ reactionId: string }>> {
    const emoji = emojiType.trim();
    if (!messageId.trim() || !emoji) return { ok: false, message: "缺少 messageId 或 emojiType" };
    const result = await this.request<{ reaction_id?: unknown }>(
      "POST",
      `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reactions`,
      { reaction_type: { emoji_type: emoji } },
      { auth: true }
    );
    if (!result.ok) return result;
    const reactionId = typeof result.data.reaction_id === "string" ? result.data.reaction_id : "";
    return { ok: true, data: { reactionId } };
  }

  /** 移除指定消息上之前添加的表情回复（尽力而为，不阻断主流程）。 */
  async deleteReaction(messageId: string, reactionId: string): Promise<ImApiResult<Record<string, never>>> {
    if (!messageId.trim() || !reactionId.trim()) return { ok: false, message: "缺少 messageId 或 reactionId" };
    const result = await this.request<Record<string, never>>(
      "DELETE",
      `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(reactionId)}`,
      undefined,
      { auth: true }
    );
    if (!result.ok) return result;
    return { ok: true, data: {} };
  }

  /** 下载消息资源（图片/文件），带 Content-Length 预检与流式字节硬上限熔断（默认 20MB）。 */
  async downloadMessageResource(
    messageId: string,
    fileKey: string,
    type: "image" | "file",
    maxBytes = IM_MAX_MEDIA_BYTES
  ): Promise<ImApiResult<{ buffer: Buffer; contentType?: string }>> {
    const token = await this.tenantToken();
    if (!token.ok) return token;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IM_API_REQUEST_TIMEOUT_MS);
    timer.unref?.();
    let response: Response;
    try {
      const path = `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${type}`;
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token.data}` },
        signal: controller.signal
      });
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, message: `下载资源超时（${Math.round(IM_API_REQUEST_TIMEOUT_MS / 1000)} 秒未响应）` };
      }
      return { ok: false, message: `下载资源网络错误：${error instanceof Error ? error.message : String(error)}` };
    } finally {
      clearTimeout(timer);
    }
    if (response.status >= 400) {
      return { ok: false, message: `下载资源失败（HTTP ${response.status}）` };
    }
    const contentLengthHeader = response.headers?.get?.("content-length");
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        return { ok: false, message: `附件体积超过上限（${Math.round(maxBytes / 1024 / 1024)}MB），已拒绝下载` };
      }
    }
    const contentType = response.headers?.get?.("content-type") ?? undefined;
    try {
      if (response.body && typeof (response.body as ReadableStream<Uint8Array>).getReader === "function") {
        const reader = (response.body as ReadableStream<Uint8Array>).getReader();
        const chunks: Buffer[] = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            try { await reader.cancel(); } catch { /* ignore */ }
            return { ok: false, message: `附件体积超过上限（${Math.round(maxBytes / 1024 / 1024)}MB），已中止下载` };
          }
          chunks.push(Buffer.from(value));
        }
        return { ok: true, data: { buffer: Buffer.concat(chunks, total), ...(contentType ? { contentType } : {}) } };
      }
      const arr = await response.arrayBuffer();
      if (arr.byteLength > maxBytes) {
        return { ok: false, message: `附件体积超过上限（${Math.round(maxBytes / 1024 / 1024)}MB），已拒绝下载` };
      }
      return { ok: true, data: { buffer: Buffer.from(arr), ...(contentType ? { contentType } : {}) } };
    } catch (error) {
      return { ok: false, message: `读取资源流失败：${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /** 上传图片至飞书获取 `image_key`（单张 ≤20MB）。 */
  async uploadImage(buffer: Buffer, fileName = "image.png"): Promise<ImApiResult<{ imageKey: string }>> {
    if (buffer.byteLength > IM_MAX_MEDIA_BYTES) {
      return { ok: false, message: `图片体积超过上限（${Math.round(IM_MAX_MEDIA_BYTES / 1024 / 1024)}MB）` };
    }
    const form = new FormData();
    form.append("image_type", "message");
    form.append("image", new Blob([new Uint8Array(buffer)]), fileName);
    const result = await this.requestMultipart<{ image_key?: unknown }>("/open-apis/im/v1/images", form);
    if (!result.ok) return result;
    const imageKey = typeof result.data.image_key === "string" ? result.data.image_key : "";
    if (!imageKey) return { ok: false, message: "飞书未返回 image_key" };
    return { ok: true, data: { imageKey } };
  }

  /** 上传文件至飞书获取 `file_key`（单文件 ≤20MB）。 */
  async uploadFile(buffer: Buffer, fileName: string, fileType?: string): Promise<ImApiResult<{ fileKey: string }>> {
    if (buffer.byteLength > IM_MAX_MEDIA_BYTES) {
      return { ok: false, message: `文件体积超过上限（${Math.round(IM_MAX_MEDIA_BYTES / 1024 / 1024)}MB）` };
    }
    const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
    const inferred = fileType
      ?? (ext === "pdf" ? "pdf" : ext === "doc" || ext === "docx" ? "doc" : ext === "xls" || ext === "xlsx" ? "xls" : ext === "ppt" || ext === "pptx" ? "ppt" : "stream");
    const form = new FormData();
    form.append("file_type", inferred);
    form.append("file_name", fileName);
    form.append("file", new Blob([new Uint8Array(buffer)]), fileName);
    const result = await this.requestMultipart<{ file_key?: unknown }>("/open-apis/im/v1/files", form);
    if (!result.ok) return result;
    const fileKey = typeof result.data.file_key === "string" ? result.data.file_key : "";
    if (!fileKey) return { ok: false, message: "飞书未返回 file_key" };
    return { ok: true, data: { fileKey } };
  }

  private async requestMultipart<T>(path: string, body: FormData): Promise<ImApiEnvelopeOk<T> | ImApiError> {
    const token = await this.tenantToken();
    if (!token.ok) return token;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IM_API_REQUEST_TIMEOUT_MS);
    timer.unref?.();
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token.data}` },
        body,
        signal: controller.signal
      });
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, message: `上传超时（${Math.round(IM_API_REQUEST_TIMEOUT_MS / 1000)} 秒未响应）` };
      }
      return { ok: false, message: `上传网络错误：${error instanceof Error ? error.message : String(error)}` };
    } finally {
      clearTimeout(timer);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, message: `飞书上传返回了非 JSON 响应（HTTP ${response.status}）` };
    }
    if (!payload || typeof payload !== "object") {
      return { ok: false, message: `飞书上传返回了意外响应（HTTP ${response.status}）` };
    }
    const record = payload as Record<string, unknown>;
    const code = typeof record.code === "number" ? record.code : Number.NaN;
    if (code !== 0) {
      const msg = typeof record.msg === "string" && record.msg ? record.msg : `上传失败（HTTP ${response.status}）`;
      return { ok: false, ...(Number.isFinite(code) ? { code } : {}), message: msg };
    }
    const data = (record.data && typeof record.data === "object" ? record.data : {}) as T;
    return { ok: true, data, envelope: record };
  }

  private async send(chatId: string, msgType: "text" | "interactive" | "image" | "file", content: string): Promise<ImApiResult<{ messageId: string }>> {
    await this.throttle(`chat:${chatId}`);
    const result = await this.request<{ message_id?: unknown }>(
      "POST",
      "/open-apis/im/v1/messages?receive_id_type=chat_id",
      { receive_id: chatId, msg_type: msgType, content },
      { auth: true }
    );
    if (!result.ok) return result;
    const messageId = typeof result.data.message_id === "string" ? result.data.message_id : "";
    if (!messageId) return { ok: false, message: "飞书没有返回 message_id（发送结果不可追踪）" };
    return { ok: true, data: { messageId } };
  }

  /**
   * 更新已有卡片。`sentAt`（本端记录的发送时间）用于 14 天窗口前置校验——
   * 拿不到时只跳过校验，仍由平台裁决。
   */
  async patchCard(messageId: string, card: unknown, sentAt?: number): Promise<ImApiResult<{ messageId: string }>> {
    if (sentAt !== undefined && this.now() - sentAt > IM_CARD_UPDATE_WINDOW_MS) {
      return { ok: false, message: "消息超过 14 天，飞书不再允许更新卡片" };
    }
    const content = JSON.stringify(card);
    if (textBytes(content) > IM_MAX_CARD_BYTES) {
      return { ok: false, message: `卡片体超过 ${Math.round(IM_MAX_CARD_BYTES / 1024)}KB（${textBytes(content)} 字节），需要先切片` };
    }
    await this.throttle(`message:${messageId}`);
    const result = await this.request<{ message_id?: unknown }>(
      "PATCH",
      `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
      { content },
      { auth: true }
    );
    if (!result.ok) return result;
    return { ok: true, data: { messageId: typeof result.data.message_id === "string" ? result.data.message_id : messageId } };
  }

  /** 串行 + 最小间隔（5 QPS）：同 key 的调用按到达顺序排队，相邻两次至少隔 200ms。 */
  private async throttle(key: string): Promise<void> {
    const previous = this.sendChains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => current);
    this.sendChains.set(key, tail);
    await previous;
    try {
      const last = this.lastSentAt.get(key);
      if (last !== undefined) {
        const wait = this.sendMinIntervalMs - (this.now() - last);
        if (wait > 0) await this.sleep(wait);
      }
      const sentAt = this.now();
      this.lastSentAt.delete(key);
      this.lastSentAt.set(key, sentAt);
      if (this.lastSentAt.size > MAX_LAST_SENT_KEYS) {
        const oldestKey = this.lastSentAt.keys().next().value;
        if (oldestKey !== undefined) this.lastSentAt.delete(oldestKey);
      }
    } finally {
      release();
      // 本链已无后续排队者时立即回收 Map 条目，避免 `message:${messageId}` 长期累积。
      if (this.sendChains.get(key) === tail) this.sendChains.delete(key);
    }
  }

  private parseRetryAfterMs(response: Response, attempt: number): number {
    const header = response.headers?.get?.("retry-after")?.trim();
    if (header) {
      const seconds = Number(header);
      if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(IM_RATE_LIMIT_MAX_DELAY_MS, Math.max(IM_RATE_LIMIT_MIN_DELAY_MS, Math.round(seconds * 1000)));
      }
      const targetDate = Date.parse(header);
      if (Number.isFinite(targetDate)) {
        const diff = targetDate - this.now();
        if (diff > 0) return Math.min(IM_RATE_LIMIT_MAX_DELAY_MS, Math.max(IM_RATE_LIMIT_MIN_DELAY_MS, Math.round(diff)));
      }
    }
    return Math.min(IM_RATE_LIMIT_MAX_DELAY_MS, 1_000 * 2 ** attempt);
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body: unknown,
    options: { auth: boolean }
  ): Promise<ImApiEnvelopeOk<T> | ImApiError> {
    for (let attempt = 0; attempt <= IM_MAX_RATE_LIMIT_RETRIES; attempt += 1) {
      const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8" };
      if (options.auth) {
        const token = await this.tenantToken();
        if (!token.ok) return token;
        headers.Authorization = `Bearer ${token.data}`;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), IM_API_REQUEST_TIMEOUT_MS);
      timer.unref?.();
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: controller.signal
        });
      } catch (error) {
        if (controller.signal.aborted) {
          return { ok: false, message: `请求超时（${Math.round(IM_API_REQUEST_TIMEOUT_MS / 1000)} 秒未响应）` };
        }
        return { ok: false, message: `网络错误：${error instanceof Error ? error.message : String(error)}` };
      } finally {
        clearTimeout(timer);
      }
      if (response.status === 429 && attempt < IM_MAX_RATE_LIMIT_RETRIES) {
        await this.sleep(this.parseRetryAfterMs(response, attempt));
        continue;
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        return { ok: false, message: `飞书返回了非 JSON 响应（HTTP ${response.status}）` };
      }
      if (!payload || typeof payload !== "object") {
        return { ok: false, message: `飞书返回了意外响应（HTTP ${response.status}）` };
      }
      const record = payload as Record<string, unknown>;
      const code = typeof record.code === "number" ? record.code : Number.NaN;
      if (!Number.isFinite(code)) {
        return { ok: false, message: `飞书响应缺少 code（HTTP ${response.status}）` };
      }
      if (code === FEISHU_RATE_LIMIT_CODE && attempt < IM_MAX_RATE_LIMIT_RETRIES) {
        await this.sleep(this.parseRetryAfterMs(response, attempt));
        continue;
      }
      if (code !== 0) {
        const message = typeof record.msg === "string" && record.msg ? record.msg : `飞书返回错误码 ${code}`;
        return { ok: false, code, message };
      }
      const data = record.data && typeof record.data === "object" ? record.data as T : ({} as T);
      return { ok: true, data, envelope: record };
    }
    return { ok: false, code: 429, message: "飞书接口触发限流，已达到最大重试次数" };
  }
}
