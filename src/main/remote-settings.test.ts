import { describe, expect, it } from "vitest";
import { defaultSettings, migrateSettings } from "./settings.js";
import { normalizeRemoteSettings } from "../shared/remote.js";
import type { RemoteBridgeSettings } from "../shared/protocol.js";

describe("normalizeRemoteSettings", () => {
  it("clamps lanPort and strips invalid relayUrl", () => {
    const out = normalizeRemoteSettings({
      enabled: true,
      lanPort: 80,
      relayUrl: "https://not-ws.example.com",
      deviceId: "pc-01",
      e2ee: true
    });
    expect(out).toEqual({
      enabled: true,
      lanPort: 1024,
      deviceId: "pc-01",
      e2ee: true
    });
  });

  it("returns undefined when deviceId is missing", () => {
    expect(normalizeRemoteSettings({ enabled: true })).toBeUndefined();
  });
});

describe("migrateSettings ↔ settings.remote", () => {
  it("preserves remote settings across migrateSettings roundtrip", () => {
    const remote: RemoteBridgeSettings = {
      enabled: true,
      lanPort: 18765,
      relayUrl: "wss://relay.catmobile.dev/ws",
      deviceId: "pc-workstation",
      desktopName: "Workstation",
      e2ee: true,
      tokenConfigured: true
    };
    const input = { ...defaultSettings(), remote };
    const { settings } = migrateSettings(input);
    expect(settings.remote).toEqual(remote);
  });
});
