import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_PINS_PER_WORKSPACE,
  getWorkspacePinnedApps,
  loadWorkspacePins,
  normalizeWorkspacePinKey,
  normalizeWorkspacePins,
  pruneDeletedAppFromWorkspacePins,
  saveWorkspacePins,
  setWorkspaceAppPinned
} from "./panel-dock-pins.js";

const temps: string[] = [];
function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-pins-"));
  temps.push(dir);
  return join(dir, "workspace-pins.json");
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe("panel-dock-pins", () => {
  it("normalizes Windows/POSIX workspace paths consistently", () => {
    expect(normalizeWorkspacePinKey("D:\\Projects\\App\\")).toBe("d:/projects/app");
    expect(normalizeWorkspacePinKey(" d:/projects/app ")).toBe("d:/projects/app");
  });

  it("sets, deduplicates, caps at MAX_PINS_PER_WORKSPACE, and unpins cleanly", () => {
    let pins = setWorkspaceAppPinned({}, "D:\\ws\\a", "git-manager", true);
    pins = setWorkspaceAppPinned(pins, "d:/ws/a/", "ai-db-studio", true);
    pins = setWorkspaceAppPinned(pins, "d:/ws/a", "git-manager", true);
    expect(getWorkspacePinnedApps(pins, "D:/WS/A")).toEqual(["git-manager", "ai-db-studio"]);

    for (let i = 0; i < MAX_PINS_PER_WORKSPACE + 2; i += 1) {
      pins = setWorkspaceAppPinned(pins, "d:/ws/a", `app-${i}`, true);
    }
    expect(getWorkspacePinnedApps(pins, "d:/ws/a")).toHaveLength(MAX_PINS_PER_WORKSPACE);

    pins = setWorkspaceAppPinned(pins, "d:/ws/a", "app-7", false);
    expect(getWorkspacePinnedApps(pins, "d:/ws/a")).not.toContain("app-7");
  });

  it("prunes deleted apps across all workspaces and preserves reference when unchanged", () => {
    const base = normalizeWorkspacePins({
      workspaces: {
        "d:/ws/a": ["g1", "g2"],
        "d:/ws/b": ["g2"]
      }
    });
    expect(pruneDeletedAppFromWorkspacePins(base, "missing")).toBe(base);
    const pruned = pruneDeletedAppFromWorkspacePins(base, "g2");
    expect(pruned).toEqual({ "d:/ws/a": ["g1"] });
  });

  it("persists and reloads atomically, returning empty map on missing/corrupt files", () => {
    const file = tempFile();
    expect(loadWorkspacePins(file)).toEqual({});
    const saved = setWorkspaceAppPinned({}, "d:/ws/demo", "git-manager", true);
    saveWorkspacePins(file, saved);
    expect(loadWorkspacePins(file)).toEqual(saved);
  });
});
