import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const runtime = readFileSync(join(__dirname, "pi-runtime.ts"), "utf8").replaceAll("\r\n", "\n");
const tools = readFileSync(join(__dirname, "runtime-memory-tools.ts"), "utf8").replaceAll("\r\n", "\n");

describe("v5 SQLite dual-library memory wiring", () => {
  it("uses agentMemoryStoreFor, workspaceMemoryStoreFor, and groupMemoryStoreFor in session creation", () => {
    expect(runtime).toContain("const recordMemoryStore = agentMemoryStoreFor(recordAgent.id);");
    expect(runtime).toContain("workspaceMemoryStoreFor(recordWorkspace)");
    expect(runtime).toContain("groupMemoryStoreFor(");
    expect(runtime).toContain("buildMultiMemorySnapshotBlock(");
  });

  it("passes both stores to buildMemoryTools and exposes v5 4-tool surface", () => {
    expect(runtime).toContain("store: recordMemoryStore,");
    expect(runtime).toContain("workspaceStore: recordWorkspaceMemoryStore,");
    expect(tools).toContain('name: "memory_save"');
    expect(tools).toContain('name: "memory_search"');
    expect(tools).toContain('name: "memory_get"');
    expect(tools).toContain('name: "memory_forget"');
    expect(tools).not.toContain('name: "memory_append"');
    expect(tools).not.toContain('name: "memory_layer"');
  });

  it("supports memory.export and anchorExists health checking in runtime", () => {
    expect(runtime).toContain('case "memory.export":');
    expect(runtime).toContain("anchorExists: anchorCheckerFor(");
  });
});
