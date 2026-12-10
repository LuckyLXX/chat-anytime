/**
 * 作品市场 HTTP 服务路由与请求处理器（Node 原生 http，零重依赖，支持路径前缀与 CORS）。
 *
 * 导出 `createMarketServer(options)` 既可供 `server.mjs` 独立部署运行，
 * 也可在单元测试中直接监听 `127.0.0.1:0` 做真实端到端 HTTP 联调测试。
 */

import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { DEFAULT_MAX_PACKAGE_BYTES, verifyCatappBuffer } from "./package-verify.mjs";
import { MarketStore } from "./store.mjs";
import { renderMarketWebHtml } from "./web-ui.mjs";

const SERVER_VERSION = "1.0.0";

function normalizeBasePath(raw) {
  const value = String(raw ?? "").trim();
  if (!value || value === "/") return "";
  const withLead = value.startsWith("/") ? value : `/${value}`;
  return withLead.replace(/\/+$/u, "");
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Market-Token, X-Changelog"
  });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } });
}

function constantTimeTokenMatch(provided, expected) {
  if (!expected) return true;
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractToken(req) {
  const auth = String(req.headers.authorization ?? "").trim();
  if (/^bearer\s+/iu.test(auth)) return auth.replace(/^bearer\s+/iu, "").trim();
  const headerToken = String(req.headers["x-market-token"] ?? "").trim();
  return headerToken || "";
}

/** 读取请求体原始字节，实时拦截超出 maxBytes 的大请求。 */
function readBodyBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error(`请求体超过体积上限（${(maxBytes / (1024 * 1024)).toFixed(0)} MB）`);
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/**
 * 极简 multipart/form-data 解析器（支持 Web 网页表单与 `curl -F file=@xxx.catapp` 上传）。
 */
function parseMultipartUpload(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^\s;]+))/iu.exec(contentType);
  if (!match) throw Object.assign(new Error("multipart/form-data 缺少 boundary"), { status: 400 });
  const boundary = `--${match[1] || match[2]}`;
  const boundaryBuf = Buffer.from(boundary, "utf8");
  const headerSep = Buffer.from("\r\n\r\n", "utf8");

  let fileBuffer;
  let changelog;
  let overwrite = false;

  let cursor = body.indexOf(boundaryBuf);
  while (cursor !== -1) {
    cursor += boundaryBuf.length;
    if (body[cursor] === 45 && body[cursor + 1] === 45) break; // "--" 结束标记
    if (body[cursor] === 13 && body[cursor + 1] === 10) cursor += 2;

    const nextBoundary = body.indexOf(boundaryBuf, cursor);
    if (nextBoundary === -1) break;
    let partEnd = nextBoundary;
    if (partEnd >= 2 && body[partEnd - 2] === 13 && body[partEnd - 1] === 10) partEnd -= 2;

    const headerEnd = body.indexOf(headerSep, cursor);
    if (headerEnd !== -1 && headerEnd < partEnd) {
      const headerText = body.subarray(cursor, headerEnd).toString("utf8");
      const content = body.subarray(headerEnd + 4, partEnd);
      const nameMatch = /name="([^"]+)"/iu.exec(headerText);
      const hasFilename = /filename="[^"]*"/iu.test(headerText);
      const fieldName = nameMatch?.[1] ?? "";
      if (hasFilename || fieldName === "file" || fieldName === "package") {
        fileBuffer = Buffer.from(content);
      } else if (fieldName === "changelog") {
        changelog = content.toString("utf8").trim();
      } else if (fieldName === "overwrite") {
        overwrite = content.toString("utf8").trim().toLowerCase() === "true";
      }
    }
    cursor = nextBoundary;
  }

  if (!fileBuffer || fileBuffer.length === 0) {
    throw Object.assign(new Error("未找到上传的 .catapp 文件字段（file）"), { status: 400 });
  }
  return { fileBuffer, changelog, overwrite };
}

export function createMarketServer(options = {}) {
  const dataDir = options.dataDir ?? "./data";
  const marketName = String(options.marketName ?? "ChatAnyTime 作品市场").trim() || "ChatAnyTime 作品市场";
  const uploadToken = String(options.uploadToken ?? "").trim();
  const maxPackageBytes = Math.max(1024 * 1024, Number(options.maxPackageBytes) || DEFAULT_MAX_PACKAGE_BYTES);
  const basePath = normalizeBasePath(options.basePath);
  const store = new MarketStore(dataDir);

  const handler = async (req, res) => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Market-Token, X-Changelog"
        });
        res.end();
        return;
      }

      const parsedUrl = new URL(req.url ?? "/", `http://${req.headers.host || "localhost"}`);
      let pathname = parsedUrl.pathname;
      if (basePath) {
        if (pathname === basePath) pathname = "/";
        else if (pathname.startsWith(`${basePath}/`)) pathname = pathname.slice(basePath.length);
        else {
          sendError(res, 404, "NOT_FOUND", "路径不存在");
          return;
        }
      }

      // 1. 内置 Web 门户页（GET /）
      if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        const html = renderMarketWebHtml({
          marketName,
          requiresToken: Boolean(uploadToken),
          maxPackageMb: Math.round(maxPackageBytes / (1024 * 1024)),
          basePath
        });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(html);
        return;
      }

      // 2. 连通检查（GET /api/v1/works/ping）
      if (method === "GET" && pathname === "/api/v1/works/ping") {
        sendJson(res, 200, {
          ok: true,
          data: {
            name: marketName,
            version: SERVER_VERSION,
            workCount: store.count(),
            maxPackageBytes,
            supportsUpload: true,
            requiresToken: Boolean(uploadToken)
          }
        });
        return;
      }

      // 3. 列表查询（GET /api/v1/works）
      if (method === "GET" && pathname === "/api/v1/works") {
        const q = parsedUrl.searchParams;
        const { total, items } = store.list({
          keyword: q.get("keyword") ?? "",
          kind: q.get("kind") ?? "all",
          tag: q.get("tag") ?? "",
          pureFrontend: q.get("pureFrontend") === "true",
          sortBy: q.get("sortBy") ?? "updated_at",
          order: q.get("order") ?? "desc",
          page: q.get("page") ?? "1",
          pageSize: q.get("pageSize") ?? "24"
        });
        sendJson(res, 200, { ok: true, data: { name: marketName, total, items } });
        return;
      }

      // 4. 上架/发新版（POST /api/v1/works）
      if (method === "POST" && pathname === "/api/v1/works") {
        if (!constantTimeTokenMatch(extractToken(req), uploadToken)) {
          sendError(res, 401, "UNAUTHORIZED", "上传口令（Token）缺失或不正确");
          return;
        }
        const contentType = String(req.headers["content-type"] ?? "");
        const maxReqBytes = maxPackageBytes + 2 * 1024 * 1024; // 给 multipart 头部留余量
        const rawBody = await readBodyBuffer(req, maxReqBytes);

        let fileBuffer;
        let changelog = parsedUrl.searchParams.get("changelog") ?? String(req.headers["x-changelog"] ?? "").trim();
        let overwrite = parsedUrl.searchParams.get("overwrite") === "true";

        if (/multipart\/form-data/iu.test(contentType)) {
          const parsed = parseMultipartUpload(rawBody, contentType);
          fileBuffer = parsed.fileBuffer;
          if (parsed.changelog) changelog = parsed.changelog;
          if (parsed.overwrite) overwrite = true;
        } else {
          fileBuffer = rawBody;
        }

        const verified = await verifyCatappBuffer(fileBuffer, maxPackageBytes);
        const outcome = store.publish({ verified, archiveBuffer: fileBuffer, changelog, overwrite });
        sendJson(res, outcome.replaced ? 200 : 201, {
          ok: true,
          data: {
            slug: outcome.slug,
            version: outcome.version,
            replaced: outcome.replaced,
            work: outcome.work
          }
        });
        return;
      }

      // 5. 单作品相关路由：/api/v1/works/:slug[/(cover|download)]
      const workMatch = /^\/api\/v1\/works\/([^/]+)(?:\/(cover|download))?$/u.exec(pathname);
      if (workMatch) {
        const slug = decodeURIComponent(workMatch[1]);
        const sub = workMatch[2];

        if (method === "GET" && sub === "cover") {
          const cover = store.readCover(slug);
          if (!cover) {
            sendError(res, 404, "NOT_FOUND", "该作品没有封面图");
            return;
          }
          res.writeHead(200, {
            "Content-Type": cover.mime,
            "Content-Length": cover.data.length,
            "Cache-Control": "public, max-age=3600",
            "Access-Control-Allow-Origin": "*"
          });
          res.end(cover.data);
          return;
        }

        if (method === "GET" && sub === "download") {
          const version = parsedUrl.searchParams.get("version") || undefined;
          const pkg = store.openPackageDownload(slug, version);
          if (!pkg) {
            sendError(res, 404, "NOT_FOUND", "找不到指定的作品或版本");
            return;
          }
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Length": pkg.size,
            "Content-Disposition": `attachment; filename="${pkg.slug}-${pkg.version}.catapp"`,
            "X-Content-SHA256": pkg.sha256,
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "X-Content-SHA256, Content-Disposition"
          });
          const stream = createReadStream(pkg.filePath);
          res.once("close", () => {
            if (!stream.destroyed) stream.destroy();
          });
          stream.once("error", () => {
            if (!res.writableEnded) res.destroy();
          });
          stream.pipe(res);
          return;
        }

        if (method === "GET" && !sub) {
          const version = parsedUrl.searchParams.get("version") || undefined;
          const detail = store.getDetail(slug, version);
          if (!detail) {
            sendError(res, 404, "NOT_FOUND", `找不到作品「${slug}」`);
            return;
          }
          sendJson(res, 200, { ok: true, data: detail });
          return;
        }

        if (method === "DELETE" && !sub) {
          if (!constantTimeTokenMatch(extractToken(req), uploadToken)) {
            sendError(res, 401, "UNAUTHORIZED", "管理口令（Token）缺失或不正确");
            return;
          }
          const version = parsedUrl.searchParams.get("version") || undefined;
          const removed = store.remove(slug, version);
          if (!removed.removed) {
            sendError(res, 404, "NOT_FOUND", `找不到作品或版本：${slug}`);
            return;
          }
          sendJson(res, 200, { ok: true, data: removed });
          return;
        }
      }

      sendError(res, 404, "NOT_FOUND", `未知接口：${method} ${pathname}`);
    } catch (error) {
      const status = typeof error?.status === "number" ? error.status : 400;
      const message = error instanceof Error ? error.message : String(error);
      sendError(res, status, status === 409 ? "CONFLICT" : status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST", message);
    }
  };

  const server = createServer((req, res) => {
    void handler(req, res);
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  server.on("close", () => store.flush());

  return { server, store, handler };
}
