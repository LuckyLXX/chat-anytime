import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { drawioAssetMimeType, isDrawioAssetUrl, parseDrawioAssetPath, serveDrawioAsset } from "./drawio-protocol.js";

const tempDirs: string[] = [];

async function makeDrawioFixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pidesktop-drawio-proto-"));
  tempDirs.push(dir);
  await mkdir(join(dir, "js"), { recursive: true });
  await writeFile(join(dir, "index.html"), "<!doctype html><title>drawio</title>", "utf8");
  await writeFile(join(dir, "js", "app.min.js"), "console.log('ok');", "utf8");
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("drawio-protocol", () => {
  it("recognizes drawio host URLs and rejects other hosts", () => {
    expect(isDrawioAssetUrl("pidesktop-file://drawio/index.html?embed=1")).toBe(true);
    expect(isDrawioAssetUrl("pidesktop-file://drawio/js/app.min.js")).toBe(true);
    expect(isDrawioAssetUrl("pidesktop-file://theme/current/a.png")).toBe(false);
    expect(isDrawioAssetUrl("pidesktop-file://preview/D%3A%2Fws/a.drawio")).toBe(false);
    expect(isDrawioAssetUrl("https://embed.diagrams.net/")).toBe(false);
  });

  it("parses valid paths and rejects traversal attempts", () => {
    expect(parseDrawioAssetPath("pidesktop-file://drawio/")).toBe("index.html");
    expect(parseDrawioAssetPath("pidesktop-file://drawio/index.html?embed=1&dark=1")).toBe("index.html");
    expect(parseDrawioAssetPath("pidesktop-file://drawio/js/app.min.js")).toBe("js/app.min.js");
    expect(parseDrawioAssetPath("pidesktop-file://drawio/%2e%2e/secret.txt")).toBeUndefined();
    expect(parseDrawioAssetPath("pidesktop-file://drawio/js/%2e%2e%2f%2e%2e%2fsecret.txt")).toBeUndefined();
    expect(parseDrawioAssetPath("pidesktop-file://drawio/a%5cb.js")).toBeUndefined();
  });

  it("maps static MIME types accurately", () => {
    expect(drawioAssetMimeType("index.html")).toContain("text/html");
    expect(drawioAssetMimeType("app.min.js")).toContain("application/javascript");
    expect(drawioAssetMimeType("grapheditor.css")).toContain("text/css");
    expect(drawioAssetMimeType("icon.svg")).toBe("image/svg+xml");
    expect(drawioAssetMimeType("unknown.bin")).toBe("application/octet-stream");
  });

  it("serves static files, supports HEAD, and blocks missing/out-of-bounds assets", async () => {
    const dir = await makeDrawioFixture();

    const missingRoot = await serveDrawioAsset(new Request("pidesktop-file://drawio/index.html"), undefined);
    expect(missingRoot.status).toBe(503);

    const okRes = await serveDrawioAsset(new Request("pidesktop-file://drawio/index.html?embed=1"), dir);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toContain("text/html");
    expect(await okRes.text()).toContain("drawio");

    const headRes = await serveDrawioAsset(new Request("pidesktop-file://drawio/js/app.min.js", { method: "HEAD" }), dir);
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toContain("application/javascript");
    expect(await headRes.text()).toBe("");

    const notFound = await serveDrawioAsset(new Request("pidesktop-file://drawio/js/nope.js"), dir);
    expect(notFound.status).toBe(404);

    const traversal = await serveDrawioAsset(new Request("pidesktop-file://drawio/js/%2e%2e%2f%2e%2e%2fsecret.txt"), dir);
    expect(traversal.status).toBe(403);

    const backslashTraversal = await serveDrawioAsset(new Request("pidesktop-file://drawio/..%5csecret.txt"), dir);
    expect(backslashTraversal.status).toBe(403);

    const badMethod = await serveDrawioAsset(new Request("pidesktop-file://drawio/index.html", { method: "POST" }), dir);
    expect(badMethod.status).toBe(405);
  });

  it("dynamically serves syntactically valid PiDesktop bridge script as js/PostConfig.js", async () => {
    const dir = await makeDrawioFixture();
    const res = await serveDrawioAsset(new Request("pidesktop-file://drawio/js/PostConfig.js"), dir);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const script = await res.text();
    expect(script).toContain("__piDrawioBridgeInstalled");
    expect(script).toContain("pi:replaceDiagram");
    expect(() => new Function(script)).not.toThrow();

    const head = await serveDrawioAsset(new Request("pidesktop-file://drawio/js/PostConfig.js", { method: "HEAD" }), dir);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });
});
