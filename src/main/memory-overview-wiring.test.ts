import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const runtime = readFileSync(join(__dirname, "pi-runtime.ts"), "utf8").replaceAll("\r\n", "\n");
const center = readFileSync(join(__dirname, "..", "renderer", "src", "MemoryCenter.tsx"), "utf8").replaceAll("\r\n", "\n");

describe("memory overview wiring (v5)", () => {
  it("builds overview across group, project and agent SQLite libraries", () => {
    expect(runtime).toContain("function buildMemoryOverview(): MemoryOverview");
    expect(runtime).toContain("listStoredMemoryAgentIds(dbPath)");
    expect(runtime).toContain("return { libraries: [...groupRows, ...projectRows, ...agentRows], at: Date.now() };");
  });

  it("requests overview and wires create/update/delete/export commands in MemoryCenter", () => {
    expect(center).toContain('type: "memory.overview"');
    expect(center).toContain('type: "memory.create"');
    expect(center).toContain('type: "memory.update"');
    expect(center).toContain('type: "memory.delete"');
    expect(center).toContain('type: "memory.export"');
  });
});
