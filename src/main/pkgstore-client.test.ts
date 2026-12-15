import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
