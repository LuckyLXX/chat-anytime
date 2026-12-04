import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildMarketApiUrl,
  marketDetail,
  marketDownloadPackage,
  marketList,
  marketPing,
  type MarketFetch
} from "./gallery-market-client.js";
import { isStaticMarketUrl, normalizeGalleryMarketBaseUrl } from "../shared/gallery-market.js";

function jsonResp(payload: unknown, status = 200) {
  return {
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    arrayBuffer: async () => Buffer.from(JSON.stringify(payload)).buffer
  };
}

function bytesResp(buf: Buffer, headers?: Record<string, string>, status = 200) {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return {
    status,
    headers: {
      get: (name: string) => headers?.[name.toLowerCase()] ?? null
    },
    json: async () => { throw new Error("not json"); },
    text: async () => buf.toString("utf8"),
    arrayBuffer: async () => copy.buffer
  };
}

describe("作品市场地址与模式识别", () => {
  it("支持内网/外网 REST 地址与静态 .json 索引，拒绝非法协议或查询串", () => {
    expect(normalizeGalleryMarketBaseUrl("http://works.corp.local:8080/")).toBe("http://works.corp.local:8080");
    expect(normalizeGalleryMarketBaseUrl("https://cdn.example.com/works/index.json")).toBe("https://cdn.example.com/works/index.json");
    expect(isStaticMarketUrl("https://cdn.example.com/works/index.json")).toBe(true);
    expect(isStaticMarketUrl("http://works.corp.local:8080")).toBe(false);
    expect(() => normalizeGalleryMarketBaseUrl("ftp://bad.host")).toThrow();
    expect(() => normalizeGalleryMarketBaseUrl("https://host/works?a=1")).toThrow();
    expect(buildMarketApiUrl("http://corp.local/hub/", "/api/v1/works", { keyword: "pet", page: 1 }))
      .toBe("http://corp.local/hub/api/v1/works?keyword=pet&page=1");
  });
});

describe("作品市场 REST API 模式", () => {
  it("ping / list / detail / download（含 X-Content-SHA256 校验）", async () => {
    const pkgBytes = Buffer.from("fake-catapp-archive-bytes");
    const pkgHash = createHash("sha256").update(pkgBytes).digest("hex");

    const fetcher: MarketFetch = async (url) => {
      if (url.endsWith("/api/v1/works/ping")) {
        return jsonResp({ ok: true, data: { name: "团队作品市场", version: "1.0.0", workCount: 12, supportsUpload: true } });
      }
      if (url.includes("/api/v1/works?")) {
        return jsonResp({
          ok: true,
          data: {
            total: 1,
            name: "团队作品市场",
            items: [{
              slug: "pomodoro-pet",
              title: "番茄桌宠",
              kind: "panel",
              version: "1.2.0",
              author: "Alice",
              tags: ["桌宠"],
              capabilities: ["ai.complete"],
              coverUrl: "/covers/pet.png",
              downloads: 42
            }]
          }
        });
      }
      if (url.includes("/api/v1/works/pomodoro-pet/download")) {
        return bytesResp(pkgBytes, { "x-content-sha256": pkgHash });
      }
      if (url.includes("/api/v1/works/pomodoro-pet")) {
        return jsonResp({
          ok: true,
          data: {
            work: {
              slug: "pomodoro-pet",
              title: "番茄桌宠",
              kind: "panel",
              version: "1.2.0"
            },
            readme: "# 番茄桌宠",
            versions: [{ version: "1.2.0", changelog: "新增静音" }]
          }
        });
      }
      return jsonResp({ ok: false, error: { message: "not found" } }, 404);
    };

    const ping = await marketPing("http://works.corp.local:8080", fetcher);
    expect(ping.mode).toBe("api");
    expect(ping.name).toBe("团队作品市场");
    expect(ping.workCount).toBe(12);

    const list = await marketList("http://works.corp.local:8080", { sortBy: "updated_at", order: "desc", page: 1, pageSize: 20 }, fetcher);
    expect(list.total).toBe(1);
    expect(list.works[0]?.coverUrl).toBe("http://works.corp.local:8080/covers/pet.png");
    expect(list.works[0]?.capabilities).toEqual(["ai.complete"]);

    const detail = await marketDetail("http://works.corp.local:8080", "pomodoro-pet", undefined, fetcher);
    expect(detail.readme).toContain("番茄桌宠");
    expect(detail.versions[0]?.version).toBe("1.2.0");

    const downloaded = await marketDownloadPackage("http://works.corp.local:8080", "pomodoro-pet", "1.2.0", fetcher);
    expect(downloaded.sha256).toBe(pkgHash);
    expect(downloaded.bytes.equals(pkgBytes)).toBe(true);
  });

  it("下载响应头 X-Content-SHA256 不匹配时立刻拒绝", async () => {
    const fetcher: MarketFetch = async () => bytesResp(Buffer.from("corrupted"), {
      "x-content-sha256": "0".repeat(64)
    });
    await expect(marketDownloadPackage("http://works.corp.local:8080", "bad-pkg", undefined, fetcher))
      .rejects.toThrow("sha256");
  });
});

describe("作品市场静态 JSON 索引模式（零后端 MVP）", () => {
  it("本地筛选（仅纯前端/关键字/排序）+ 相对地址下载", async () => {
    const pkgBytes = Buffer.from("static-catapp-bytes");
    const pkgHash = createHash("sha256").update(pkgBytes).digest("hex");
    const indexUrl = "https://intranet.corp/gallery/index.json";

    const fetcher: MarketFetch = async (url) => {
      if (url === indexUrl) {
        return jsonResp({
          name: "静态内网市场",
          works: [
            {
              slug: "pure-calc",
              title: "极简计算器",
              kind: "panel",
              version: "1.0.0",
              tags: ["工具"],
              downloads: 10,
              downloadUrl: "./pkgs/pure-calc-1.0.0.catapp",
              sha256: pkgHash
            },
            {
              slug: "local-proxy",
              title: "本地反代服务",
              kind: "server",
              version: "0.5.0",
              hasCommand: true,
              downloads: 99,
              downloadUrl: "./pkgs/local-proxy-0.5.0.catapp"
            }
          ]
        });
      }
      if (url === "https://intranet.corp/gallery/pkgs/pure-calc-1.0.0.catapp") {
        return bytesResp(pkgBytes);
      }
      return jsonResp({}, 404);
    };

    const ping = await marketPing(indexUrl, fetcher);
    expect(ping.mode).toBe("static");
    expect(ping.workCount).toBe(2);

    const pureOnly = await marketList(indexUrl, { pureFrontend: true, sortBy: "downloads", order: "desc", page: 1, pageSize: 20 }, fetcher);
    expect(pureOnly.total).toBe(1);
    expect(pureOnly.works[0]?.slug).toBe("pure-calc");

    const downloaded = await marketDownloadPackage(indexUrl, "pure-calc", "1.0.0", fetcher);
    expect(downloaded.sha256).toBe(pkgHash);
  });
});
