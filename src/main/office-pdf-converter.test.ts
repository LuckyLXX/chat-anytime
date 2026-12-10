import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { officePdfPreviewUrl, parseOfficePdfPreviewUrl } from "../shared/protocol.js";
import { OfficePdfConverter } from "./office-pdf-converter.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pidesktop-office-pdf-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("officePdfPreviewUrl / parseOfficePdfPreviewUrl", () => {
  it("往返合法 token 并拒绝目录穿越或非法 host", () => {
    const url = officePdfPreviewUrl("abcd1234efgh5678");
    expect(url).toBe("pidesktop-file://office-pdf/abcd1234efgh5678.pdf");
    expect(parseOfficePdfPreviewUrl(url)).toBe("abcd1234efgh5678");
    expect(parseOfficePdfPreviewUrl("pidesktop-file://preview/abcd1234.pdf")).toBeUndefined();
    expect(parseOfficePdfPreviewUrl("pidesktop-file://office-pdf/../secret.pdf")).toBeUndefined();
    expect(parseOfficePdfPreviewUrl("pidesktop-file://office-pdf/short.pdf")).toBeUndefined();
    expect(parseOfficePdfPreviewUrl("pidesktop-file://office-pdf/abcd1234efgh5678.txt")).toBeUndefined();
  });
});

describe("OfficePdfConverter", () => {
  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("不支持的扩展名与无可用引擎时返回结构化原因", async () => {
    const root = await makeTempDir();
    const cacheDir = join(root, "cache");
    const xlsx = join(root, "data.xlsx");
    await writeFile(xlsx, "dummy");

    const converter = new OfficePdfConverter({
      cacheDir,
      detectEngine: async () => undefined
    });
    expect(await converter.convertToPdf(xlsx)).toMatchObject({ ok: false, reason: "unsupported" });

    const docx = join(root, "report.docx");
    await writeFile(docx, "dummy");
    expect(await converter.convertToPdf(docx)).toMatchObject({ ok: false, reason: "no-engine" });
  });

  it("成功转换后签发受控 token、二次命中磁盘缓存、源文件修改后自动失效重转", async () => {
    const root = await makeTempDir();
    const cacheDir = join(root, "cache");
    const docx = join(root, "plan.docx");
    await writeFile(docx, "v1");

    const runConversion = vi.fn(async (_detected, _family, _input, outputPdfPath: string) => {
      await writeFile(outputPdfPath, "%PDF-1.7\n%mock pdf content\n");
    });

    const converter = new OfficePdfConverter({
      cacheDir,
      detectEngine: async () => ({ engine: "wps", target: "KWPS.Application" }),
      runConversion
    });

    const first = await converter.convertToPdf(docx);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.engine).toBe("wps");
    expect(first.cached).toBe(false);
    const token = parseOfficePdfPreviewUrl(first.url);
    expect(token).toBeTruthy();
    expect(converter.resolvePdfPath(token!)).toContain(".pdf");
    expect(runConversion).toHaveBeenCalledTimes(1);

    // 二次请求命中缓存，不重跑转换
    const second = await converter.convertToPdf(docx);
    expect(second).toMatchObject({ ok: true, url: first.url, engine: "wps", cached: true });
    expect(runConversion).toHaveBeenCalledTimes(1);

    // 修改源文件并推进 mtime，应失效并重新转换
    await writeFile(docx, "v2-updated-content");
    const nextTime = new Date(Date.now() + 5_000);
    await utimes(docx, nextTime, nextTime);
    const third = await converter.convertToPdf(docx);
    expect(third.ok).toBe(true);
    if (third.ok) expect(third.cached).toBe(false);
    expect(runConversion).toHaveBeenCalledTimes(2);
  });

  it("引擎未产出合法 PDF 文件头时返回 failed", async () => {
    const root = await makeTempDir();
    const docx = join(root, "broken.docx");
    await writeFile(docx, "v1");
    const converter = new OfficePdfConverter({
      cacheDir: join(root, "cache"),
      detectEngine: async () => ({ engine: "libreoffice", target: "soffice" }),
      runConversion: async (_d, _f, _i, out) => {
        await writeFile(out, "NOT-A-PDF");
      }
    });
    expect(await converter.convertToPdf(docx)).toMatchObject({ ok: false, reason: "failed" });
  });

  it("限制并发转换上限并在 dispose 时释放排队任务", async () => {
    const root = await makeTempDir();
    const files = await Promise.all([1, 2, 3, 4].map(async (index) => {
      const target = join(root, `doc-${index}.docx`);
      await writeFile(target, `content-${index}`);
      return target;
    }));

    let current = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const converter = new OfficePdfConverter({
      cacheDir: join(root, "cache"),
      maxConcurrency: 2,
      detectEngine: async () => ({ engine: "libreoffice", target: "soffice" }),
      runConversion: async (_d, _f, _i, out) => {
        current += 1;
        peak = Math.max(peak, current);
        await new Promise<void>((resolve) => { releases.push(resolve); });
        current -= 1;
        await writeFile(out, "%PDF-1.7\n%ok\n");
      }
    });

    const waitUntil = async (predicate: () => boolean, timeoutMs = 2_000): Promise<void> => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error("waitUntil timeout");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };

    const tasks = files.map((file) => converter.convertToPdf(file));
    await waitUntil(() => releases.length === 2);
    expect(peak).toBe(2);
    expect(releases).toHaveLength(2);

    // 放行前两个后，后两个按顺序补位，并发峰值仍不超过 2。
    releases.splice(0).forEach((fn) => fn());
    await waitUntil(() => releases.length === 2);
    expect(peak).toBe(2);
    releases.splice(0).forEach((fn) => fn());

    const results = await Promise.all(tasks);
    expect(results.every((item) => item.ok)).toBe(true);
    converter.dispose();
  });
});
