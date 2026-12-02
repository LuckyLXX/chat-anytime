import { describe, expect, it, vi } from "vitest";
import { FileApplicationsService, parseWindowsApplicationsJson } from "./file-applications.js";

describe("parseWindowsApplicationsJson", () => {
  it("解析 JSON 数组、按 id 去重、校验 PNG icon 并将默认应用置顶", () => {
    const raw = JSON.stringify([
      { id: "C:\\Program Files\\Microsoft Office\\WINWORD.EXE", name: "Microsoft Word", icon: "data:image/png;base64,AAA", default: false },
      { id: "C:\\WPS\\wps.exe", name: "WPS 文字", icon: "data:image/png;base64,BBB", default: true },
      { id: "c:\\wps\\wps.exe", name: "WPS 重复项", icon: "data:image/png;base64,CCC", default: false },
      { id: "bad.exe", name: "非法图标", icon: "javascript:alert(1)", default: false },
      { id: "", name: "空 id 应忽略" }
    ]);
    const apps = parseWindowsApplicationsJson(raw);
    expect(apps).toEqual([
      { id: "C:\\WPS\\wps.exe", name: "WPS 文字", icon: "data:image/png;base64,BBB", isDefault: true },
      { id: "C:\\Program Files\\Microsoft Office\\WINWORD.EXE", name: "Microsoft Word", icon: "data:image/png;base64,AAA" },
      { id: "bad.exe", name: "非法图标" }
    ]);
  });

  it("单个对象与非法 JSON 均能安全处理", () => {
    expect(parseWindowsApplicationsJson(JSON.stringify({ id: "wps.exe", name: "WPS", default: true }))).toEqual([
      { id: "wps.exe", name: "WPS", isDefault: true }
    ]);
    expect(parseWindowsApplicationsJson("not-json")).toEqual([]);
    expect(parseWindowsApplicationsJson("")).toEqual([]);
  });
});

describe("FileApplicationsService", () => {
  it("按扩展名缓存且同扩展名并发请求单飞去重", async () => {
    const runner = vi.fn(async () =>
      JSON.stringify([{ id: "wps.exe", name: "WPS 文字", default: true }])
    );
    const service = new FileApplicationsService({ platform: "win32", runScript: runner });

    const [a, b] = await Promise.all([
      service.listApplications("D:\\work\\报告1.docx"),
      service.listApplications("D:\\work\\报告2.DOCX")
    ]);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(a).toEqual([{ id: "wps.exe", name: "WPS 文字", isDefault: true }]);
    expect(b).toEqual(a);

    // 命中缓存不再执行脚本
    const c = await service.listApplications("D:\\work\\报告3.docx");
    expect(runner).toHaveBeenCalledTimes(1);
    expect(c).toEqual(a);
  });

  it("非 Windows 平台优雅返回空列表，指定打开时明确报错", async () => {
    const runner = vi.fn(async () => "[]");
    const service = new FileApplicationsService({ platform: "darwin", runScript: runner });
    await expect(service.listApplications("/tmp/a.docx")).resolves.toEqual([]);
    expect(runner).not.toHaveBeenCalled();
    await expect(service.openWithApplication("/tmp/a.docx", "wps")).rejects.toThrow("暂不支持");
  });
});
