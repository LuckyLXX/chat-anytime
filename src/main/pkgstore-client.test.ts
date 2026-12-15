import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkPkgStoreHealth,
  computeFileSha256,
  downloadPkgStoreFile,
  fetchPkgStoreList,
  type FetchLike
} from "./pkgstore-client.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-pkgstore-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

describe("pkgstore-client", () => {
  it("健康检查在 200 ok 时返回成功，其余状态返回可行动错误", async () => {
    const okFetch: FetchLike = async () => new Response("ok", { status: 200 });
    const res = await checkPkgStoreHealth("http://10.0.0.5:9000/", { fetchImpl: okFetch });
    expect(res.ok).toBe(true);

    const badFetch: FetchLike = async () => new Response("nope", { status: 503 });
    const bad = await checkPkgStoreHealth("http://10.0.0.5:9000", { fetchImpl: badFetch });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("503");

    const invalid = await checkPkgStoreHealth("not-a-url");
    expect(invalid.ok).toBe(false);
  });

  it("拉取 /api/list 并规范化安装包列表", async () => {
    const payload = {
      ok: true,
      count: 2,
      total_size: 300,
      categories: ["桌面客户端", "运行环境"],
      items: [
        {
          id: "pkg001",
          name: "ChatAnyTime Setup 3.4.0.exe",
          size: 100,
          sha256: "A".repeat(64),
          category: "桌面客户端",
          app: "ChatAnyTime",
          version: "3.4.0",
          note: "新增内网更新",
          uploaded_at: "2026-12-15T09:00:00Z"
        },
        { id: "", name: "invalid-without-id" }
      ]
    };
    const listFetch: FetchLike = async (url) => {
      expect(String(url)).toBe("http://10.0.0.5:9000/api/list");
      return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const res = await fetchPkgStoreList("http://10.0.0.5:9000/", { fetchImpl: listFetch });
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.sha256).toBe("a".repeat(64));
    expect(res.items[0]?.note).toBe("新增内网更新");
  });

  it("流式下载、校验 SHA256 并原子落盘；同时支持 Range 206 断点续传", async () => {
    const dir = makeTempDir();
    const content = Buffer.from("ChatAnyTime-Binary-Payload-0123456789ABCDEF");
    const hash = sha256Hex(content);
    const dest = join(dir, "app.exe");

    // 预置前 12 字节断点文件与匹配的 meta
    const offset = 12;
    writeFileSync(`${dest}.part`, content.subarray(0, offset));
    writeFileSync(
      `${dest}.part.meta.json`,
      JSON.stringify({ id: "dl01", sha256: hash, size: content.byteLength }),
      "utf8"
    );

    const seenRanges: (string | null)[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      const headers = new Headers(init?.headers);
      const range = headers.get("range");
      seenRanges.push(range);
      if (range === `bytes=${offset}-`) {
        const tail = content.subarray(offset);
        return new Response(tail, {
          status: 206,
          headers: {
            "Content-Range": `bytes ${offset}-${content.byteLength - 1}/${content.byteLength}`,
            "Content-Length": String(tail.byteLength)
          }
        });
      }
      return new Response(content, { status: 200, headers: { "Content-Length": String(content.byteLength) } });
    };

    const progressUpdates: number[] = [];
    const result = await downloadPkgStoreFile({
      baseUrl: "http://10.0.0.5:9000",
      item: { id: "dl01", name: "app.exe", size: content.byteLength, sha256: hash },
      destPath: dest,
      fetchImpl,
      onProgress: (p) => progressUpdates.push(p.downloadedBytes)
    });

    expect(seenRanges).toEqual([`bytes=${offset}-`]);
    expect(result.resumed).toBe(true);
    expect(result.sha256).toBe(hash);
    expect(readFileSync(dest)).toEqual(content);
    expect(existsSync(`${dest}.part`)).toBe(false);
    expect(existsSync(`${dest}.part.meta.json`)).toBe(false);
    expect(progressUpdates.at(-1)).toBe(content.byteLength);
    expect(await computeFileSha256(dest)).toBe(hash);
  });

  it("SHA256 校验不匹配时拒绝落盘并清理临时文件", async () => {
    const dir = makeTempDir();
    const content = Buffer.from("corrupted-bytes");
    const dest = join(dir, "bad.exe");
    const fetchImpl: FetchLike = async () => new Response(content, { status: 200 });

    await expect(
      downloadPkgStoreFile({
        baseUrl: "http://10.0.0.5:9000",
        item: { id: "bad1", name: "bad.exe", size: content.byteLength, sha256: "f".repeat(64) },
        destPath: dest,
        fetchImpl
      })
    ).rejects.toThrow(/SHA256/u);

    expect(existsSync(dest)).toBe(false);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it("服务端返回 404 / 410 时给出清晰中文错误", async () => {
    const dir = makeTempDir();
    const goneFetch: FetchLike = async () => new Response("gone", { status: 410 });
    await expect(
      downloadPkgStoreFile({
        baseUrl: "http://10.0.0.5:9000",
        item: { id: "missing", name: "a.zip", size: 10, sha256: "" },
        destPath: join(dir, "a.zip"),
        fetchImpl: goneFetch
      })
    ).rejects.toThrow(/物理文件丢失/u);
  });

  it("默认 node:http 通道兼容 HTTP/1.0 写完即断连服务端（支持 healthz / list / 全量下载 / 206 续传 / 暂停保留断点）", async () => {
    const dir = makeTempDir();
    // 构造 2 MB 负载以触发文件写入背压并覆盖多 chunk 传输
    const payload = Buffer.alloc(2 * 1024 * 1024);
    for (let i = 0; i < payload.length; i += 1024) {
      payload[i] = (i / 1024) & 0xff;
    }
    const payloadHash = sha256Hex(payload);
    let pauseDownloadMidway = false;
    const openSockets = new Set<net.Socket>();

    // 使用原始 TCP 模拟 Python 3.7 ThreadingHTTPServer（HTTP/1.0，写完即主动关闭连接）
    const server = net.createServer((socket) => {
      openSockets.add(socket);
      socket.on("close", () => openSockets.delete(socket));
      socket.on("error", () => {
        // 客户端主动取消时会重置连接，属预期行为
      });
      let reqBuf = "";
      socket.on("data", (chunk) => {
        reqBuf += chunk.toString("latin1");
        if (!reqBuf.includes("\r\n\r\n")) return;
        const [requestLine = "", ...headerLines] = reqBuf.split("\r\n");
        const [, reqPath = "/"] = requestLine.split(" ");
        const rangeLine = headerLines.find((line) => line.toLowerCase().startsWith("range:"));
        const rangeVal = rangeLine ? rangeLine.slice(rangeLine.indexOf(":") + 1).trim() : "";

        if (reqPath === "/healthz") {
          socket.end("HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\nok");
          return;
        }
        if (reqPath === "/api/list") {
          const body = JSON.stringify({
            ok: true,
            count: 1,
            total_size: payload.byteLength,
            categories: ["运行环境"],
            items: [
              {
                id: "rt01",
                name: "chatanytime-runtime-win-x64-1.0.1.zip",
                size: payload.byteLength,
                sha256: payloadHash,
                category: "运行环境",
                app: "ChatAnyTime-Runtime",
                version: "1.0.1",
                note: ""
              }
            ]
          });
          socket.end(
            `HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
          );
          return;
        }
        if (reqPath === "/api/download/rt01") {
          const rangeMatch = /^bytes=(\d+)-$/u.exec(rangeVal);
          const start = rangeMatch ? Number.parseInt(rangeMatch[1]!, 10) : 0;
          const slice = payload.subarray(start);
          if (rangeMatch) {
            socket.write(
              `HTTP/1.0 206 Partial Content\r\nContent-Range: bytes ${start}-${payload.byteLength - 1}/${payload.byteLength}\r\nContent-Length: ${slice.byteLength}\r\n\r\n`
            );
          } else {
            socket.write(`HTTP/1.0 200 OK\r\nContent-Length: ${slice.byteLength}\r\n\r\n`);
          }
          if (pauseDownloadMidway) {
            // 只发前 128 KB 后保持连接等待客户端主动取消
            socket.write(slice.subarray(0, 128 * 1024));
            return;
          }
          // 模拟 PkgStore 分块连续写入并立即 FIN 关连接
          const chunkSize = 256 * 1024;
          for (let off = 0; off < slice.byteLength; off += chunkSize) {
            socket.write(slice.subarray(off, Math.min(off + chunkSize, slice.byteLength)));
          }
          socket.end();
          return;
        }
        socket.end("HTTP/1.0 404 Not Found\r\nContent-Length: 0\r\n\r\n");
      });
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("failed to bind loopback test server");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const health = await checkPkgStoreHealth(baseUrl);
      expect(health.ok).toBe(true);

      const list = await fetchPkgStoreList(baseUrl);
      expect(list.items).toHaveLength(1);
      expect(list.items[0]?.id).toBe("rt01");

      // 1) 全量流式下载（不传 fetchImpl，真实走 node:http + pipeline）
      const dest1 = join(dir, "full.zip");
      const fullRes = await downloadPkgStoreFile({
        baseUrl,
        item: { id: "rt01", name: "full.zip", size: payload.byteLength, sha256: payloadHash },
        destPath: dest1
      });
      expect(fullRes.resumed).toBe(false);
      expect(fullRes.sha256).toBe(payloadHash);
      expect(readFileSync(dest1).equals(payload)).toBe(true);

      // 2) 收到部分字节落盘后主动取消 -> 抛出 AbortError 且保留 .part 断点文件；随后从断点 206 续传完成
      const dest2 = join(dir, "resumed.zip");
      pauseDownloadMidway = true;
      const resumeAbort = new AbortController();
      const pausedDownload = downloadPkgStoreFile({
        baseUrl,
        item: { id: "rt01", name: "resumed.zip", size: payload.byteLength, sha256: payloadHash },
        destPath: dest2,
        signal: resumeAbort.signal
      });
      // 先捕获拒绝以避免 abort 前的短暂未处理 rejection 警告
      const pausedResult = pausedDownload.then(
        () => undefined,
        (err: unknown) => err
      );
      await vi.waitFor(() => {
        expect(existsSync(`${dest2}.part`) && statSync(`${dest2}.part`).size > 0).toBe(true);
      });
      resumeAbort.abort();
      const abortErr = await pausedResult;
      expect(abortErr).toBeInstanceOf(Error);
      expect((abortErr as Error).name).toBe("AbortError");
      expect(existsSync(`${dest2}.part`)).toBe(true);
      expect(existsSync(`${dest2}.part.meta.json`)).toBe(true);

      pauseDownloadMidway = false;
      const resumed = await downloadPkgStoreFile({
        baseUrl,
        item: { id: "rt01", name: "resumed.zip", size: payload.byteLength, sha256: payloadHash },
        destPath: dest2
      });
      expect(resumed.resumed).toBe(true);
      expect(resumed.sha256).toBe(payloadHash);
      expect(readFileSync(dest2).equals(payload)).toBe(true);
    } finally {
      for (const s of openSockets) s.destroy();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});
