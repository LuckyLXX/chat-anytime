import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normalizePkgStoreBaseUrl, type PkgStoreItem, type PkgStoreListResponse } from "../shared/intranet-update.js";

/**
 * 内网 PkgStore (`app.py`) HTTP 客户端（主进程专用，零外部依赖）。
 *
 * 对齐 PkgStore 接口规范：
 *  - `GET /healthz`           → 200 "ok"
 *  - `GET /api/list`          → 200 `{ ok, items[], count, total_size, categories[] }`
 *  - `GET /api/download/<id>` → 200 / 206（支持 Range 断点续传，1MB 分块）
 *
 * 所有下载均流式落盘到 `.part` 临时文件，完成后强制流式校验 SHA256 与文件大小，
 * 通过才原子 rename 到最终路径；校验失败立刻清理临时文件。
 */

const HEALTH_TIMEOUT_MS = 8_000;
const LIST_TIMEOUT_MS = 15_000;
const PROGRESS_THROTTLE_MS = 120;

export type FetchLike = typeof fetch;

export interface PkgStoreHealthResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface PkgStoreDownloadProgress {
  downloadedBytes: number;
  totalBytes: number;
}

export interface PkgStoreDownloadResult {
  filePath: string;
  size: number;
  sha256: string;
  resumed: boolean;
}

interface PartMeta {
  id: string;
  sha256: string;
  size: number;
}

/** 流式计算本地文件 SHA256（小写 64 位十六进制），避免大文件撑爆内存。 */
export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", rejectPromise);
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "AbortError") return "请求已取消或超时";
    return error.message;
  }
  return String(error);
}

function requireBaseUrl(raw: string): string {
  const normalized = normalizePkgStoreBaseUrl(raw);
  if (!normalized) {
    throw new Error("内网更新服务地址不合法：请填写 http:// 或 https:// 开头的地址（不要带查询参数）");
  }
  return normalized;
}

function normalizePkgStoreItem(raw: unknown): PkgStoreItem | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  if (!id || !name) return undefined;
  const size = typeof obj.size === "number" && Number.isFinite(obj.size) && obj.size >= 0 ? obj.size : 0;
  const sha256 = typeof obj.sha256 === "string" ? obj.sha256.trim().toLowerCase() : "";
  const category = typeof obj.category === "string" ? obj.category.trim() : "";
  const app = typeof obj.app === "string" ? obj.app.trim() : "";
  const version = typeof obj.version === "string" ? obj.version.trim() : "";
  const note = typeof obj.note === "string" ? obj.note.trim() : "";
  const uploader = typeof obj.uploader === "string" && obj.uploader.trim() ? obj.uploader.trim() : undefined;
  const uploaded_at = typeof obj.uploaded_at === "string" && obj.uploaded_at.trim() ? obj.uploaded_at.trim() : undefined;
  return {
    id,
    name,
    size,
    sha256,
    category,
    app,
    version,
    note,
    ...(uploader ? { uploader } : {}),
    ...(uploaded_at ? { uploaded_at } : {})
  };
}

/** `GET /healthz` 连通性探针。 */
export async function checkPkgStoreHealth(
  baseUrlRaw: string,
  options: { fetchImpl?: FetchLike; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<PkgStoreHealthResult> {
  const start = Date.now();
  let baseUrl: string;
  try {
    baseUrl = requireBaseUrl(baseUrlRaw);
  } catch (error) {
    return { ok: false, latencyMs: 0, error: errorMessage(error) };
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? HEALTH_TIMEOUT_MS);
  const onExternalAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  try {
    const res = await fetchFn(`${baseUrl}/healthz`, { method: "GET", signal: controller.signal, cache: "no-store" });
    const text = (await res.text()).trim();
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return { ok: false, latencyMs, error: `服务返回 HTTP ${res.status}${text ? `：${text.slice(0, 120)}` : ""}` };
    }
    if (text.toLowerCase() !== "ok") {
      return { ok: false, latencyMs, error: `健康检查响应异常（期望 "ok"，实际 "${text.slice(0, 60)}"）` };
    }
    return { ok: true, latencyMs };
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - start, error: `无法连接 PkgStore：${errorMessage(error)}` };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}

/** `GET /api/list` 拉取全部安装包元数据。 */
export async function fetchPkgStoreList(
  baseUrlRaw: string,
  options: { fetchImpl?: FetchLike; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<PkgStoreListResponse> {
  const baseUrl = requireBaseUrl(baseUrlRaw);
  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? LIST_TIMEOUT_MS);
  const onExternalAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  try {
    const res = await fetchFn(`${baseUrl}/api/list`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store"
    });
    const rawText = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error(`PkgStore 返回非 JSON 响应（HTTP ${res.status}）`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("PkgStore /api/list 响应结构无效");
    }
    const obj = parsed as Record<string, unknown>;
    if (!res.ok || obj.ok === false) {
      const serverErr = typeof obj.error === "string" && obj.error.trim() ? obj.error.trim() : `HTTP ${res.status}`;
      throw new Error(`查询安装包列表失败：${serverErr}`);
    }
    const items = Array.isArray(obj.items)
      ? obj.items.map(normalizePkgStoreItem).filter((item): item is PkgStoreItem => item !== undefined)
      : [];
    const categories = Array.isArray(obj.categories)
      ? obj.categories.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      : [];
    return {
      ok: true,
      items,
      count: typeof obj.count === "number" ? obj.count : items.length,
      total_size: typeof obj.total_size === "number" ? obj.total_size : items.reduce((sum, item) => sum + item.size, 0),
      categories
    };
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}

function readPartMeta(metaPath: string): PartMeta | undefined {
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as Partial<PartMeta>;
    if (typeof parsed.id === "string" && typeof parsed.sha256 === "string" && typeof parsed.size === "number") {
      return { id: parsed.id, sha256: parsed.sha256, size: parsed.size };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function parseContentRangeStart(header: string | null): number | undefined {
  if (!header) return undefined;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/iu.exec(header.trim());
  if (!match) return undefined;
  const start = Number.parseInt(match[1]!, 10);
  return Number.isFinite(start) ? start : undefined;
}

/**
 * 流式下载 `GET /api/download/<id>`，自动支持 Range 断点续传 + 完后 SHA256/大小校验 + 原子落盘。
 */
export async function downloadPkgStoreFile(options: {
  baseUrl: string;
  item: Pick<PkgStoreItem, "id" | "name" | "size" | "sha256">;
  destPath: string;
  signal?: AbortSignal;
  onProgress?: (progress: PkgStoreDownloadProgress) => void;
  fetchImpl?: FetchLike;
}): Promise<PkgStoreDownloadResult> {
  const baseUrl = requireBaseUrl(options.baseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const { item, destPath, signal, onProgress } = options;

  mkdirSync(dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;
  const metaPath = `${destPath}.part.meta.json`;

  // 若最终目标已经存在且 SHA256 一致，直接秒过复用（断点 / 重复点击零浪费）。
  if (existsSync(destPath) && item.sha256) {
    try {
      const existingStat = statSync(destPath);
      if (item.size === 0 || existingStat.size === item.size) {
        const existingHash = await computeFileSha256(destPath);
        if (existingHash === item.sha256.toLowerCase()) {
          onProgress?.({ downloadedBytes: existingStat.size, totalBytes: existingStat.size });
          return { filePath: destPath, size: existingStat.size, sha256: existingHash, resumed: true };
        }
      }
    } catch {
      // 无法校验就重新下载
    }
  }

  let resumeOffset = 0;
  if (existsSync(partPath)) {
    const meta = readPartMeta(metaPath);
    if (meta && meta.id === item.id && meta.sha256 === item.sha256.toLowerCase() && meta.size === item.size) {
      const partSize = statSync(partPath).size;
      if (partSize > 0 && (item.size === 0 || partSize < item.size)) {
        resumeOffset = partSize;
      } else if (item.size > 0 && partSize >= item.size) {
        // 已下完但上次未及 rename，先核对哈希
        const existingHash = await computeFileSha256(partPath);
        if (item.sha256 && existingHash === item.sha256.toLowerCase()) {
          rmSync(metaPath, { force: true });
          rmSync(destPath, { force: true });
          renameSync(partPath, destPath);
          onProgress?.({ downloadedBytes: partSize, totalBytes: partSize });
          return { filePath: destPath, size: partSize, sha256: existingHash, resumed: true };
        }
        rmSync(partPath, { force: true });
        rmSync(metaPath, { force: true });
      }
    } else {
      rmSync(partPath, { force: true });
      rmSync(metaPath, { force: true });
    }
  }

  const downloadUrl = `${baseUrl}/api/download/${encodeURIComponent(item.id)}`;
  const doRequest = async (offset: number): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (offset > 0) headers.Range = `bytes=${offset}-`;
    return fetchFn(downloadUrl, { method: "GET", headers, signal, cache: "no-store" });
  };

  let res = await doRequest(resumeOffset);
  let appendMode = false;

  if (res.status === 416 && resumeOffset > 0) {
    // 断点范围越界：清掉旧 .part，从 0 重下一次
    rmSync(partPath, { force: true });
    rmSync(metaPath, { force: true });
    resumeOffset = 0;
    res = await doRequest(0);
  }

  if (res.status === 404) {
    throw new Error(`服务端找不到安装包（id=${item.id}），可能已被移除`);
  }
  if (res.status === 410) {
    throw new Error(`安装包索引存在但服务端物理文件丢失（id=${item.id}）`);
  }
  if (res.status === 206) {
    const rangeStart = parseContentRangeStart(res.headers.get("content-range"));
    if (rangeStart === resumeOffset && resumeOffset > 0) {
      appendMode = true;
    } else {
      // 服务端返回了非预期偏移：稳妥起见从头重下
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      rmSync(partPath, { force: true });
      rmSync(metaPath, { force: true });
      resumeOffset = 0;
      res = await doRequest(0);
    }
  }

  if (!res.ok && res.status !== 206) {
    throw new Error(`下载安装包失败（HTTP ${res.status}）`);
  }
  if (!res.body) {
    throw new Error("下载响应体为空");
  }

  const contentLength = Number.parseInt(res.headers.get("content-length") ?? "", 10);
  const totalBytes = item.size > 0
    ? item.size
    : Number.isFinite(contentLength) && contentLength > 0
      ? (appendMode ? resumeOffset + contentLength : contentLength)
      : 0;

  writeFileSync(
    metaPath,
    JSON.stringify({ id: item.id, sha256: item.sha256.toLowerCase(), size: item.size } satisfies PartMeta),
    "utf8"
  );

  let downloadedBytes = appendMode ? resumeOffset : 0;
  let lastProgressAt = 0;
  const emitProgress = (force = false): void => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
    lastProgressAt = now;
    onProgress({ downloadedBytes, totalBytes });
  };
  emitProgress(true);

  const fileStream = createWriteStream(partPath, { flags: appendMode ? "a" : "w" });
  const reader = res.body.getReader();

  try {
    while (true) {
      if (signal?.aborted) {
        const abortErr = new Error("下载已取消");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const okToContinue = fileStream.write(value);
        if (!okToContinue) {
          await new Promise<void>((resolveDrain, rejectDrain) => {
            const onDrain = (): void => { fileStream.off("error", onErr); resolveDrain(); };
            const onErr = (err: Error): void => { fileStream.off("drain", onDrain); rejectDrain(err); };
            fileStream.once("drain", onDrain);
            fileStream.once("error", onErr);
          });
        }
        downloadedBytes += value.byteLength;
        emitProgress(false);
      }
    }
    await new Promise<void>((resolveEnd, rejectEnd) => {
      fileStream.once("error", rejectEnd);
      fileStream.end(() => resolveEnd());
    });
    emitProgress(true);
  } catch (error) {
    fileStream.destroy();
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    // 仅非取消类的损坏错误才删除断点文件；用户主动取消保留 .part 以便续传。
    if (!(error instanceof Error && error.name === "AbortError")) {
      rmSync(partPath, { force: true });
      rmSync(metaPath, { force: true });
    }
    throw error;
  }

  // 完整性校验（大小 + SHA256）
  const finalSize = statSync(partPath).size;
  if (item.size > 0 && finalSize !== item.size) {
    rmSync(partPath, { force: true });
    rmSync(metaPath, { force: true });
    throw new Error(`下载文件大小不匹配（期望 ${item.size} 字节，实际 ${finalSize} 字节）`);
  }
  const actualSha256 = await computeFileSha256(partPath);
  const expectedSha256 = item.sha256.trim().toLowerCase();
  if (expectedSha256 && actualSha256 !== expectedSha256) {
    rmSync(partPath, { force: true });
    rmSync(metaPath, { force: true });
    throw new Error(`SHA256 校验失败（期望 ${expectedSha256.slice(0, 12)}…，实际 ${actualSha256.slice(0, 12)}…）`);
  }

  rmSync(metaPath, { force: true });
  rmSync(destPath, { force: true });
  renameSync(partPath, destPath);
  return { filePath: destPath, size: finalSize, sha256: actualSha256, resumed: appendMode };
}
