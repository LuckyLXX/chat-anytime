import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { DRAWIO_PROTOCOL_HOST, PREVIEW_FILE_SCHEME } from "../shared/protocol.js";
import { DRAWIO_BRIDGE_POST_CONFIG_JS } from "./drawio-bridge-script.js";

const DRAWIO_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".map": "application/json; charset=utf-8"
};

/** 判断请求 URL 是否指向内置 draw.io 离线静态资源路由（pidesktop-file://drawio/...）。 */
export function isDrawioAssetUrl(input: string): boolean {
  try {
    const url = new URL(input);
    return url.protocol === `${PREVIEW_FILE_SCHEME}:` && url.hostname === DRAWIO_PROTOCOL_HOST;
  } catch {
    return false;
  }
}

/**
 * 解析 `pidesktop-file://drawio/<relative>` 中的相对文件路径。
 * - 空路径或 `/` 映射到 `index.html`；
 * - 拒绝路径穿越（`..`）、反斜杠、空字节与非法百分号编码，返回 undefined。
 */
export function parseDrawioAssetPath(input: string): string | undefined {
  try {
    // 在 new URL() 规范化抹掉 `..` / `%2e%2e` 之前，先从原始输入截取 path 段做穿越检查。
    const schemePrefix = `${PREVIEW_FILE_SCHEME}://${DRAWIO_PROTOCOL_HOST}`;
    if (input.toLowerCase().startsWith(schemePrefix)) {
      const rest = input.slice(schemePrefix.length);
      const rawPath = rest.split(/[?#]/u)[0] ?? "";
      if (/(?:^|\/)(?:\.\.?|%2e%2e)(?:\/|$)|%2f%2e%2e|%5c|\\|%00|\0/iu.test(rawPath)) {
        return undefined;
      }
    }
    const url = new URL(input);
    if (url.protocol !== `${PREVIEW_FILE_SCHEME}:` || url.hostname !== DRAWIO_PROTOCOL_HOST) return undefined;
    const rawPathname = url.pathname;
    if (/(?:%2e%2e|%2f%2e%2e|%5c|\\|\0)/iu.test(rawPathname)) return undefined;
    const rawSegments = rawPathname.split("/").filter(Boolean);
    if (rawSegments.length === 0) return "index.html";
    const decoded: string[] = [];
    for (const seg of rawSegments) {
      const part = decodeURIComponent(seg);
      if (!part || part === "." || part === ".." || part.includes("/") || part.includes("\\") || part.includes("\0")) {
        return undefined;
      }
      decoded.push(part);
    }
    return decoded.join("/");
  } catch {
    return undefined;
  }
}

export function drawioAssetMimeType(filePath: string): string {
  return DRAWIO_MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function isWithinRoot(rootReal: string, candidateReal: string): boolean {
  if (candidateReal === rootReal) return true;
  const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
  return candidateReal.startsWith(prefix);
}

/**
 * 为 `pidesktop-file://drawio/...` 提供离线静态资源流式响应。
 * 所有路径经过解析校验与 realpath 边界检查，不暴露 drawio 目录之外的任何文件。
 */
export async function serveDrawioAsset(request: Request, drawioDir: string | undefined): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  if (!drawioDir) {
    return new Response("未找到本地 draw.io 离线资源（请先运行 npm run prepare:drawio）", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
  const relativePath = parseDrawioAssetPath(request.url);
  if (!relativePath) {
    return new Response("draw.io 资源路径非法", { status: 403 });
  }
  try {
    const rootReal = await realpath(resolve(drawioDir));
    // js/PostConfig.js 由主进程动态注入 PiDesktop 桥接脚本，免去重打 draw.war 即可支持
    // 原地切明暗、原地 ReplaceDiagram 撤销栈、智能 fit、变更高亮与选区回传。
    if (relativePath === "js/PostConfig.js") {
      const body = Buffer.from(DRAWIO_BRIDGE_POST_CONFIG_JS, "utf8");
      const headers = {
        "Content-Type": "application/javascript; charset=utf-8",
        "Content-Length": String(body.length),
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*"
      };
      return method === "HEAD"
        ? new Response(null, { status: 200, headers })
        : new Response(body, { status: 200, headers });
    }
    const candidate = resolve(rootReal, ...relativePath.split("/"));
    if (!isWithinRoot(rootReal, candidate)) {
      return new Response("draw.io 资源路径越界", { status: 403 });
    }
    const candidateReal = await realpath(candidate);
    if (!isWithinRoot(rootReal, candidateReal)) {
      return new Response("draw.io 资源路径越界", { status: 403 });
    }
    const info = await stat(candidateReal);
    if (!info.isFile()) {
      return new Response("draw.io 资源不存在", { status: 404 });
    }
    const headers = {
      "Content-Type": drawioAssetMimeType(candidateReal),
      "Content-Length": String(info.size),
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*"
    };
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    const body = Readable.toWeb(createReadStream(candidateReal)) as unknown as BodyInit;
    return new Response(body, { status: 200, headers });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return new Response("draw.io 资源不存在", { status: 404 });
    }
    return new Response("读取 draw.io 资源失败", { status: 500 });
  }
}
