import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSshKnownHostsStore } from "./ssh-known-hosts.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-known-hosts-"));
  dirs.push(dir);
  return join(dir, "known-hosts.json");
}

describe("createSshKnownHostsStore", () => {
  it("persists trusted fingerprints across store reloads", () => {
    const file = tempFile();
    const first = createSshKnownHostsStore(file);
    first.put("Example.COM", 2222, "SHA256:abc123");
    first.put("10.0.0.8", 22, "SHA256:def456");

    // 模拟应用重启后的冷读（新实例，不走内存 cache）。
    const reloaded = createSshKnownHostsStore(file);
    expect(reloaded.get("example.com", 2222)).toBe("SHA256:abc123");
    expect(reloaded.get("10.0.0.8", 22)).toBe("SHA256:def456");
    expect(reloaded.list()).toEqual({
      "example.com:2222": "SHA256:abc123",
      "10.0.0.8:22": "SHA256:def456"
    });
  });

  it("removes a known host and persists the deletion", () => {
    const file = tempFile();
    const store = createSshKnownHostsStore(file);
    store.put("10.0.0.8", 22, "SHA256:old");
    expect(store.remove("10.0.0.8", 22)).toBe(true);
    expect(store.remove("10.0.0.8", 22)).toBe(false);

    const reloaded = createSshKnownHostsStore(file);
    expect(reloaded.get("10.0.0.8", 22)).toBeUndefined();
  });

  it("remains backward compatible with flat key-value files", () => {
    const file = tempFile();
    writeFileSync(file, JSON.stringify({ "10.0.0.9:22": "SHA256:legacy" }), "utf8");
    const store = createSshKnownHostsStore(file);
    expect(store.get("10.0.0.9", 22)).toBe("SHA256:legacy");
  });

  it("treats malformed files as an empty store without throwing", () => {
    const file = tempFile();
    writeFileSync(file, "{not-valid-json", "utf8");
    const store = createSshKnownHostsStore(file);
    expect(store.get("10.0.0.1", 22)).toBeUndefined();
    store.put("10.0.0.1", 22, "SHA256:fresh");
    expect(createSshKnownHostsStore(file).get("10.0.0.1", 22)).toBe("SHA256:fresh");
  });
});
