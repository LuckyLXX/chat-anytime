import { describe, expect, it } from "vitest";
import { settingsAfterDialogClose } from "./lib/settings-rollback";
import type { DesktopSettings } from "../../shared/protocol";

describe("settingsAfterDialogClose ↔ remote", () => {
  it("preserves live.remote when settings dialog cancels", () => {
    const base = {
      version: 2,
      thinkingLevel: "medium",
      accessMode: "workspace",
      providers: [],
      agents: [],
      currentAgentId: "default",
      appearance: { theme: "dark", themePreset: "default", customCss: "", customThemes: [], motion: true, showThinking: true, showGalleryWall: true }
    } as unknown as DesktopSettings;
    const live: DesktopSettings = {
      ...base,
      remote: {
        enabled: true,
        lanPort: 18765,
        deviceId: "pc-live",
        e2ee: true
      }
    };
    const restored = settingsAfterDialogClose(base, live);
    expect(restored.remote).toEqual(live.remote);
  });
});
