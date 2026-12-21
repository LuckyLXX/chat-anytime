// Workspace static server (main process): lets the built-in browser preview
// local files. The preview only loads http/https (a file:// page would get a
// local-file origin inside Electron), so browser_navigate maps file:// paths
// onto a loopback-only static server rooted at the workspace. The URL carries
// a per-run random token segment so other local processes cannot probe
// workspace files by guessing the address.

import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PANEL_ACTION_MAX_BYTES, isPanelStatePath, parsePanelRequest, type PanelRequest } from "../shared/panel.js";
import { pathIsWithin, staticMimeType } from "./static-assets.js";

/**
 * 虚拟端点（面板作品读状态的地方）。
 *
 * 它不是一个真文件，而是被拦在 `stat` 之前的一段处理：请求路径的**最后一段**等于
 * `__pidesktop_state.json` 就命中。这样面板页面用相对路径 `fetch("./__pidesktop_state.json")`
 * 即可访问，无论页面位于挂载目录的哪一层——作者不需要知道端口与 token。
 * 它同样受 `/w/<token>/<挂载号>/` 前缀保护：不经 token 的请求连分支都进不来。
 */
export interface StaticServerEndpoint {
  /** GET 返回的状态（任意可 JSON 序列化的值）。 */
  state: () => unknown;
  /**
   * POST 请求处理：返回 true = 已执行并回 { ok: true }。
   *
   * `context.referer` 是发请求页面的 URL（面板页 fetch 相对路径时浏览器会带上）：
   * close / toggle / resize 这类「作用于发出窗口本身」的动作靠它定位是哪个窗口的页面在说话。
   */
  action: (panelRequest: PanelRequest, context: { referer?: string }) => boolean;
}



/**
 * Detect a local file target: file:// URLs, bare Windows absolute paths,
 * or (when `workspace` is provided) an existing file relative to `workspace`.
 */
export function detectLocalFilePath(value: string, workspace?: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return undefined;
    }
  }
  if (/^[a-zA-Z]:[\\/]/u.test(trimmed)) return trimmed;
  if (workspace?.trim()) {
    // 排除已有 URL scheme（http:/https:/data:/about: 等）及带端口主机/常见裸域名形式
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(trimmed)) return undefined;
    if (/^\/\//u.test(trimmed)) return undefined;
    const withoutQuery = trimmed.split(/[?#]/u, 1)[0] ?? trimmed;
    if (!withoutQuery) return undefined;
    const wsRoot = resolve(workspace.trim());
    const candidate = resolve(wsRoot, withoutQuery);
    if (!pathIsWithin(wsRoot, candidate)) return undefined;
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export class BrowserStaticServer {
  private server: Server | undefined;
  private port = 0;
  private token = "";
  /** mount index → absolute root directory. */
  private readonly roots = new Map<number, string>();
  /** lowercased root → mount index (stable within the app run). */
  private readonly rootIndex = new Map<string, number>();
  /** 白名单只读运行资产（如本地 Tailwind 浏览器运行时）：精确键名映射，永不拼接路径。 */
  private readonly immutableAssets = new Map<string, string>();
  private startError: string | undefined;
  private starting: Promise<void> | undefined;
  private disposed = false;
/**
 * 面板作品的虚拟端点；未注册时该路径回 404（不是抛错）。
 *
 * 注意：自 2026-10-10 起**面板窗口自己不跑这套静态服务了**（改走自定义协议，见
 * panel-protocol.ts）——这里保留实例只为内置浏览器预览：AI 写面板作品时要在浏览器里
 * 当场看到数据（setPanelStateEndpoint），以及 file 型作品 / browser_navigate 的本地文件预览。
 */
  private endpoint: StaticServerEndpoint | undefined;

  /** 注册/摘除虚拟端点（面板窗口与内置浏览器预览共用同一实现）。 */
  setEndpoint(endpoint: StaticServerEndpoint | undefined): void {
    this.endpoint = endpoint;
  }

  /**
   * HTTP URL serving `filePath`, mounting `preferredRoot` when the file lives
   * inside it (workspace), the file's own directory otherwise.
   */
  async urlForFile(filePath: string, preferredRoot?: string): Promise<string> {
    const file = resolve(filePath);
    const root =
      preferredRoot && pathIsWithin(preferredRoot, file) ? resolve(preferredRoot) : dirname(file);
    const index = this.mount(root);
    await this.ensureRunning();
    if (!this.server || !this.port) throw new Error(`本地静态预览服务不可用：${this.startError ?? "启动失败"}`);
    const rel = relative(root, file).split(sep).join("/");
    const encoded = rel.split("/").map(encodeURIComponent).join("/");
    return `http://127.0.0.1:${this.port}/w/${this.token}/${index}${encoded.startsWith("/") ? encoded : `/${encoded}`}`;
  }

  /**
   * 托管单个内置只读资产（例如离线 Tailwind 运行时），返回带强缓存与 CORS 头的
   * loopback URL。沙箱 iframe（null origin）经它加载可共享 Chromium 字节码缓存，
   * 避免把几百 KB 脚本重复内联进每个 srcDoc。
   */
  async urlForImmutableAsset(name: string, filePath: string): Promise<string> {
    const safeName = name.trim();
    if (!safeName || !/^[a-zA-Z0-9._-]+$/u.test(safeName)) {
      throw new Error(`无效的内置资产名：${name}`);
    }
    this.immutableAssets.set(safeName, resolve(filePath));
    await this.ensureRunning();
    if (!this.server || !this.port) throw new Error(`本地静态预览服务不可用：${this.startError ?? "启动失败"}`);
    return `http://127.0.0.1:${this.port}/a/${this.token}/${encodeURIComponent(safeName)}`;
  }

  /** 虚拟端点：GET 读状态、POST 跑白名单动作，其余方法 405。 */
  private async handleEndpoint(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const endpoint = this.endpoint;
    // 没注册端点时按「文件不存在」处理，不泄露这个地址意味着什么。
    if (!endpoint) {
      respond(response, 404, "本地预览地址无效");
      return;
    }
    if (request.method === "GET" || request.method === "HEAD") {
      const body = JSON.stringify(endpoint.state() ?? null);
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(request.method === "HEAD" ? undefined : body);
      return;
    }
    if (request.method !== "POST") {
      respond(response, 405, "该地址只接受 GET/POST");
      return;
    }
    const raw = await readBody(request, PANEL_ACTION_MAX_BYTES);
    let parsed: unknown;
    try {
      parsed = raw ? JSON.parse(raw) : undefined;
    } catch {
      parsed = undefined;
    }
    const panelRequest = parsePanelRequest(parsed);
    if (!panelRequest) {
      respond(response, 403, "不认识的动作");
      return;
    }
    const referer = request.headers.referer;
    if (!endpoint.action(panelRequest, { referer: typeof referer === "string" ? referer : undefined })) {
      respond(response, 403, "动作未被接受");
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    response.end(JSON.stringify({ ok: true, action: panelRequest.action }));
  }

  dispose(): void {
    this.disposed = true;
    const server = this.server;
    this.server = undefined;
    this.port = 0;
    this.startError = undefined;
    this.starting = undefined;
    this.roots.clear();
    this.rootIndex.clear();
    this.immutableAssets.clear();
    if (server) {
      server.close();
      server.closeAllConnections?.();
    }
  }

  private mount(root: string): number {
    const key = root.toLowerCase();
    const existing = this.rootIndex.get(key);
    if (existing !== undefined) return existing;
    const index = this.roots.size + 1;
    this.roots.set(index, root);
    this.rootIndex.set(key, index);
    return index;
  }

  private ensureRunning(): Promise<void> {
    if (this.server) return Promise.resolve();
    if (this.starting) return this.starting;
    this.disposed = false;
    this.startError = undefined;
    this.token = randomUUID().replace(/-/gu, "").slice(0, 16);
    const server = createServer((request, response) => {
      void this.handleRequest(request, response);
    });
    this.starting = new Promise<void>((resolveStart, rejectStart) => {
      server.once("error", (error) => {
        // Keep the instance replaceable: the next ensureRunning() starts fresh.
        if (this.server === server) this.server = undefined;
        this.startError = error.message;
        this.starting = undefined;
        server.close();
        rejectStart(error);
      });
      // Ephemeral port on the loopback interface only — never reachable from
      // other machines, and the URL path carries a per-run token anyway.
      server.listen(0, "127.0.0.1", () => {
        if (this.disposed) {
          server.close();
          server.closeAllConnections?.();
          this.starting = undefined;
          rejectStart(new Error("本地预览服务已关闭"));
          return;
        }
        const address = server.address();
        if (address && typeof address === "object") this.port = address.port;
        this.server = server;
        this.starting = undefined;
        resolveStart();
      });
    });
    return this.starting;
  }

  private async streamFile(
    request: IncomingMessage,
    response: ServerResponse,
    filePath: string,
    headers: Record<string, string | number>,
    notFoundMessage: string
  ): Promise<void> {
    const fileInfo = await stat(filePath).catch(() => undefined);
    if (!fileInfo || !fileInfo.isFile()) {
      respond(response, 404, notFoundMessage);
      return;
    }
    response.writeHead(200, { ...headers, "Content-Length": fileInfo.size });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    const stream = createReadStream(filePath);
    const cleanup = (): void => {
      if (!stream.destroyed) stream.destroy();
    };
    response.once("close", cleanup);
    stream.once("error", () => {
      if (!response.headersSent) respond(response, 500, "本地文件读取失败");
      else if (!response.writableEnded) response.destroy();
    });
    stream.pipe(response);
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const assetMatch = /^\/a\/([0-9a-f]{16})\/([^/]+)$/u.exec(url.pathname);
      if (assetMatch) {
        if (assetMatch[1] !== this.token) {
          respond(response, 404, "本地资产地址无效");
          return;
        }
        const assetName = decodeURIComponent(assetMatch[2] ?? "");
        const assetFile = this.immutableAssets.get(assetName);
        if (!assetFile) {
          respond(response, 404, "本地资产不存在");
          return;
        }
        const type = staticMimeType(assetFile) ?? "application/octet-stream";
        await this.streamFile(
          request,
          response,
          assetFile,
          {
            "Content-Type": type,
            "Cache-Control": "public, max-age=31536000, immutable",
            "Access-Control-Allow-Origin": "*",
            "X-Content-Type-Options": "nosniff"
          },
          "本地资产不可读"
        );
        return;
      }
      const match = /^\/w\/([0-9a-f]{16})\/(\d+)(\/.*)?$/u.exec(url.pathname);
      if (!match || match[1] !== this.token) {
        respond(response, 404, "本地预览地址无效");
        return;
      }
      const root = this.roots.get(Number(match[2]));
      if (!root) {
        respond(response, 404, "本地预览目录未挂载");
        return;
      }
      const rel = decodeURIComponent(match[3] ?? "/");
      if (isPanelStatePath(rel)) {
        await this.handleEndpoint(request, response);
        return;
      }
      const target = resolve(join(root, rel));
      if (!pathIsWithin(root, target)) {
        respond(response, 403, "路径越出预览目录");
        return;
      }
      const info = await stat(target).catch(() => undefined);
      if (!info) {
        respond(response, 404, `文件不存在：${rel}`);
        return;
      }
      const actual = info.isDirectory() ? join(target, "index.html") : target;
      // Symlinks must not escape the mount root.
      const real = await realpath(actual).catch(() => undefined);
      const realRoot = await realpath(root).catch(() => undefined);
      if (!real || !realRoot || !pathIsWithin(realRoot, real)) {
        respond(response, 403, "路径越出预览目录");
        return;
      }
      const type = staticMimeType(real) ?? "application/octet-stream";
      await this.streamFile(
        request,
        response,
        real,
        { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
        `文件不存在：${rel}`
      );
    } catch (error) {
      respond(response, 500, `本地预览失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function respond(response: ServerResponse, status: number, message: string): void {
  if (response.writableEnded) return;
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  response.end(message);
}

/** 读请求体，超过 limit 即放弃（返回空串，调用方会当成「没有动作」拒掉）。 */
async function readBody(request: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > limit) return "";
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
