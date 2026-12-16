import { describe, expect, it } from "vitest";
import {
  compareVersions,
  detectRuntimeComponentTag,
  formatByteSize,
  getMissingRuntimeComponents,
  normalizeIntranetUpdateSettings,
  normalizePkgStoreBaseUrl,
  parseRuntimePackManifest,
  selectLatestAppRelease,
  selectLatestRuntimeComponentReleases,
  selectLatestRuntimeRelease,
  type PkgStoreItem
} from "./intranet-update.js";

function item(overrides: Partial<PkgStoreItem>): PkgStoreItem {
  return {
    id: "abc123def456",
    name: "ChatAnyTime Setup 3.4.0.exe",
    size: 120_000_000,
    sha256: "a".repeat(64),
    category: "桌面客户端",
    app: "ChatAnyTime",
    version: "3.4.0",
    note: "修复问题",
    uploaded_at: "2026-12-15T08:00:00Z",
    ...overrides
  };
}

describe("normalizePkgStoreBaseUrl / normalizeIntranetUpdateSettings", () => {
  it("规范化合法 http/https 地址并去掉尾斜杠，拒绝 query/hash 或非法协议", () => {
    expect(normalizePkgStoreBaseUrl("  http://10.1.2.3:9000///  ")).toBe("http://10.1.2.3:9000");
    expect(normalizePkgStoreBaseUrl("https://pkg.corp.local/store/")).toBe("https://pkg.corp.local/store");
    expect(normalizePkgStoreBaseUrl("ftp://10.1.2.3")).toBeUndefined();
    expect(normalizePkgStoreBaseUrl("http://10.1.2.3:9000?a=1")).toBeUndefined();
    expect(normalizePkgStoreBaseUrl("http://10.1.2.3:9000#hash")).toBeUndefined();
    expect(normalizePkgStoreBaseUrl("")).toBeUndefined();
  });

  it("保留合法字段并省略与默认值相同的 app 名称", () => {
    expect(normalizeIntranetUpdateSettings({})).toBeUndefined();
    expect(
      normalizeIntranetUpdateSettings({
        baseUrl: "http://10.0.0.1:9000/",
        autoCheck: false,
        appName: "ChatAnyTime",
        runtimeAppName: "Custom-Runtime",
        runtimeInstallDir: " D:\\Runtime "
      })
    ).toEqual({
      baseUrl: "http://10.0.0.1:9000",
      autoCheck: false,
      runtimeAppName: "Custom-Runtime",
      runtimeInstallDir: "D:\\Runtime"
    });
  });
});

describe("compareVersions", () => {
  it("按语义化版本正确排序，正式版高于预发布版", () => {
    expect(compareVersions("3.4.0", "3.3.9")).toBeGreaterThan(0);
    expect(compareVersions("v3.10.0", "3.2.0")).toBeGreaterThan(0);
    expect(compareVersions("3.4.0", "3.4.0-rc.1")).toBeGreaterThan(0);
    expect(compareVersions("3.4.0-beta.2", "3.4.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
  });
});

describe("PkgStore 条目筛选", () => {
  it("从混合列表中准确挑出主程序最高版本（排除运行时包与非当前平台）", () => {
    const items: PkgStoreItem[] = [
      item({ id: "old", name: "ChatAnyTime Setup 3.3.0.exe", version: "3.3.0" }),
      item({ id: "new", name: "ChatAnyTime Setup 3.4.1.exe", version: "3.4.1" }),
      item({ id: "mac", name: "ChatAnyTime-3.9.0-mac-arm64.dmg", version: "3.9.0" }),
      item({ id: "rt", name: "chatanytime-runtime-win-x64-9.0.0.zip", app: "ChatAnyTime-Runtime", version: "9.0.0" })
    ];
    expect(selectLatestAppRelease(items)?.id).toBe("new");
  });

  it("兼容 PkgStore 从文件名推断的 ChatAnyTime Setup 以及留空 version 时的文件名提取", () => {
    const items: PkgStoreItem[] = [
      item({ id: "inferred", app: "ChatAnyTime Setup", name: "ChatAnyTime Setup 3.5.0.exe", version: "" })
    ];
    const picked = selectLatestAppRelease(items);
    expect(picked?.id).toBe("inferred");
    expect(picked?.version).toBe("3.5.0");
  });

  it("从混合列表中准确区分三合一整包与 git / python / node 三个独立子包", () => {
    const items: PkgStoreItem[] = [
      item({ id: "app", name: "ChatAnyTime Setup 3.5.0.exe", app: "ChatAnyTime", version: "3.5.0" }),
      item({ id: "rt1", name: "chatanytime-runtime-win-x64-1.0.0.zip", app: "ChatAnyTime-Runtime", version: "1.0.0" }),
      item({ id: "rt2", name: "chatanytime-runtime-win-x64-1.2.0.zip", app: "ChatAnyTime-Runtime", version: "1.2.0" }),
      item({ id: "rtArm", name: "chatanytime-runtime-win-arm64-2.0.0.zip", app: "ChatAnyTime-Runtime", version: "2.0.0" }),
      item({ id: "git1", name: "chatanytime-runtime-git-win-x64-1.0.0.zip", app: "ChatAnyTime-Runtime-Git", version: "1.0.0" }),
      item({ id: "git2", name: "chatanytime-runtime-git-win-x64-1.3.0.zip", app: "ChatAnyTime-Runtime-Git", version: "1.3.0" }),
      item({ id: "py1", name: "chatanytime-runtime-python-win-x64-1.4.0.zip", app: "ChatAnyTime-Runtime-Python", version: "" }),
      item({ id: "node1", name: "chatanytime-runtime-node-win-x64-1.1.0.zip", app: "ChatAnyTime-Runtime-Node", version: "1.1.0" }),
      item({ id: "nodeArm", name: "chatanytime-runtime-node-win-arm64-9.0.0.zip", app: "ChatAnyTime-Runtime-Node", version: "9.0.0" })
    ];
    expect(selectLatestAppRelease(items, { platform: "win32", arch: "x64" })?.id).toBe("app");
    // 整包匹配不能误命中更高版本的单组件子包
    expect(selectLatestRuntimeRelease(items, { platform: "win32", arch: "x64" })?.id).toBe("rt2");

    const comps = selectLatestRuntimeComponentReleases(items, { platform: "win32", arch: "x64" });
    expect(comps.git?.id).toBe("git2");
    expect(comps.python?.id).toBe("py1");
    expect(comps.python?.version).toBe("1.4.0");
    expect(comps.node?.id).toBe("node1");
    expect(detectRuntimeComponentTag(items[1]!)).toBeUndefined();
    expect(detectRuntimeComponentTag(items[4]!)).toBe("git");
  });

  it("按体检状态精准识别缺失的运行环境组件", () => {
    expect(
      getMissingRuntimeComponents({
        tools: {
          git: { source: "system" },
          bash: { source: "system" },
          python: { source: "system" },
          computerUseDeps: { source: "missing" },
          node: { source: "system" },
          npm: { source: "system" }
        }
      })
    ).toEqual(["python"]);

    expect(
      getMissingRuntimeComponents({
        tools: {
          git: { source: "system" },
          bash: { source: "missing" },
          python: { source: "runtime-pack" },
          computerUseDeps: { source: "runtime-pack" },
          node: { source: "missing" },
          npm: { source: "missing" }
        }
      })
    ).toEqual(["git", "node"]);
  });
});

describe("parseRuntimePackManifest", () => {
  it("校验合法 manifest 并拒绝平台不匹配或无组件的清单", () => {
    const valid = parseRuntimePackManifest(
      {
        schemaVersion: 1,
        packVersion: "1.0.0",
        platform: "win32",
        arch: "x64",
        components: {
          git: { version: "2.49.0", pathEntries: ["git/cmd", "git/usr/bin"], bash: "git/usr/bin/bash.exe" },
          python: { version: "3.12.10", pathEntries: ["python"], executable: "python/python.exe", computerUseReady: true },
          node: { version: "22.19.0", pathEntries: ["node"], executable: "node/node.exe" }
        }
      },
      { platform: "win32", arch: "x64" }
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.manifest.components.python?.computerUseReady).toBe(true);
    }

    const wrongPlatform = parseRuntimePackManifest(
      { schemaVersion: 1, packVersion: "1.0.0", platform: "darwin", arch: "arm64", components: { node: { version: "22", pathEntries: ["node"] } } },
      { platform: "win32", arch: "x64" }
    );
    expect(wrongPlatform.ok).toBe(false);
  });
});

describe("formatByteSize", () => {
  it("按 B / KB / MB / GB 格式化", () => {
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(95 * 1024 * 1024)).toBe("95.0 MB");
  });
});
