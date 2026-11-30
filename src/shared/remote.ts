export const DEFAULT_REMOTE_LAN_PORT = 18765;
export const MIN_REMOTE_LAN_PORT = 1024;
export const MAX_REMOTE_LAN_PORT = 65535;

export interface RemoteBridgeSettings {
  enabled: boolean;
  lanPort: number;
  relayUrl?: string;
  deviceId: string;
  desktopName?: string;
  e2ee: boolean;
  tokenConfigured?: boolean;
  relayAccessKeyConfigured?: boolean;
}

export interface RemoteClientInfo {
  clientId: string;
  clientName: string;
  channel: "lan" | "relay";
  connectedAt: number;
}

export interface RemoteBridgeStatus {
  enabled: boolean;
  lanListening: boolean;
  lanUrls: string[];
  lanError?: string;
  relayState: "off" | "connecting" | "connected" | "error";
  relayError?: string;
  clients: RemoteClientInfo[];
  pairingUri?: string;
  pairingQrSvg?: string;
}

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function normalizeRelayUrl(value: unknown): string | undefined {
  const raw = trimmed(value);
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function clampRemoteLanPort(value: unknown): number {
  const n = typeof value === "number"
    ? Math.round(value)
    : typeof value === "string" && value.trim()
      ? Math.round(Number(value))
      : Number.NaN;
  if (!Number.isFinite(n)) return DEFAULT_REMOTE_LAN_PORT;
  return Math.min(MAX_REMOTE_LAN_PORT, Math.max(MIN_REMOTE_LAN_PORT, n));
}

export function normalizeRemoteSettings(raw: unknown): RemoteBridgeSettings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const src = raw as Record<string, unknown>;
  const deviceId = trimmed(src.deviceId)?.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) ?? "";
  if (!deviceId) return undefined;
  const desktopName = trimmed(src.desktopName)?.slice(0, 64);
  const relayUrl = normalizeRelayUrl(src.relayUrl);
  return {
    enabled: src.enabled === true,
    lanPort: clampRemoteLanPort(src.lanPort),
    ...(relayUrl ? { relayUrl } : {}),
    deviceId,
    ...(desktopName ? { desktopName } : {}),
    e2ee: src.e2ee !== false,
    ...(src.tokenConfigured === true ? { tokenConfigured: true } : {}),
    ...(src.relayAccessKeyConfigured === true ? { relayAccessKeyConfigured: true } : {})
  };
}
