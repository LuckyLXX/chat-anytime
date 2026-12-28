import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
  ComputerAppGrant,
  ComputerAppGrantDecision,
  ComputerAppSubject
} from "../shared/protocol.js";

/**
 * 桌面控制应用级持久化授权库（落 `<agentDir>/computer-app-grants.json`，原子 tmp+rename）。
 *
 * 刻意不进 `settings.json`：
 * 1. 每条记录附带 48×48 PNG 图标 data URL，进 settings.json 会膨胀日常设置快照；
 * 2. 授权/撤销在审批卡与设置页即时生效，不应依赖底部「保存通用设置」或触发全量设置 diff。
 */

const MAX_ICON_DATA_URL_LENGTH = 32_768;
const MAX_GRANTS = 200;

interface ComputerAppGrantsFile {
  version: 1;
  grants: ComputerAppGrant[];
}

/**
 * 归一化 Windows 应用唯一键（小写；路径分隔符统一为 `\`）。
 * 同一程序无论是经 `C:/Windows/System32/notepad.exe` 还是 `C:\WINDOWS\system32\notepad.exe`
 * 匹配，都会落到同一把授权键。
 */
export function normalizeComputerAppId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const isWinPath = /^[a-zA-Z]:[/\\]/u.test(trimmed) || /^\\\\/u.test(trimmed);
  const unified = isWinPath ? trimmed.replaceAll("/", "\\") : trimmed;
  return unified.toLowerCase();
}

/** `pid:<n>` 为进程临时键，重启即失效，不允许写入持久化授权表。 */
export function isPersistableComputerAppId(raw: string): boolean {
  const normalized = normalizeComputerAppId(raw);
  return normalized.length > 0 && !normalized.startsWith("pid:");
}

export function sanitizeIconDataUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (!value.startsWith("data:image/png;base64,")) return undefined;
  if (value.length > MAX_ICON_DATA_URL_LENGTH) return undefined;
  return value;
}

function normalizeGrantEntry(raw: unknown): ComputerAppGrant | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const src = raw as Record<string, unknown>;
  const appId = typeof src.appId === "string" ? normalizeComputerAppId(src.appId) : "";
  if (!isPersistableComputerAppId(appId)) return undefined;
  const decision: ComputerAppGrantDecision | undefined =
    src.decision === "allow" || src.decision === "deny" ? src.decision : undefined;
  if (!decision) return undefined;
  const appName = typeof src.appName === "string" && src.appName.trim() ? src.appName.trim().slice(0, 120) : appId;
  const exePath = typeof src.exePath === "string" && src.exePath.trim() ? src.exePath.trim().slice(0, 512) : undefined;
  const iconDataUrl = sanitizeIconDataUrl(src.iconDataUrl);
  const updatedAt = typeof src.updatedAt === "number" && Number.isFinite(src.updatedAt) ? src.updatedAt : 0;
  return {
    appId,
    appName,
    ...(exePath ? { exePath } : {}),
    decision,
    ...(iconDataUrl ? { iconDataUrl } : {}),
    updatedAt
  };
}

export class ComputerAppGrantStore {
  private readonly grants = new Map<string, ComputerAppGrant>();

  constructor(private readonly filePath?: string) {
    if (filePath) this.loadFromDisk();
  }

  list(): ComputerAppGrant[] {
    return [...this.grants.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt || a.appName.localeCompare(b.appName))
      .map((entry) => ({ ...entry }));
  }

  get(appId: string): ComputerAppGrant | undefined {
    const key = normalizeComputerAppId(appId);
    if (!key) return undefined;
    const found = this.grants.get(key);
    return found ? { ...found } : undefined;
  }

  set(
    app: Pick<ComputerAppSubject, "appId" | "appName" | "exePath" | "iconDataUrl" | "persistable">,
    decision: ComputerAppGrantDecision,
    now = Date.now()
  ): ComputerAppGrant[] {
    if (!app.persistable || !isPersistableComputerAppId(app.appId)) {
      return this.list();
    }
    const key = normalizeComputerAppId(app.appId);
    const existing = this.grants.get(key);
    const entry: ComputerAppGrant = {
      appId: key,
      appName: (app.appName || "").trim().slice(0, 120) || existing?.appName || key,
      ...(app.exePath?.trim()
        ? { exePath: app.exePath.trim().slice(0, 512) }
        : existing?.exePath
          ? { exePath: existing.exePath }
          : {}),
      decision,
      ...(sanitizeIconDataUrl(app.iconDataUrl)
        ? { iconDataUrl: sanitizeIconDataUrl(app.iconDataUrl) }
        : existing?.iconDataUrl
          ? { iconDataUrl: existing.iconDataUrl }
          : {}),
      updatedAt: now
    };
    this.grants.set(key, entry);
    if (this.grants.size > MAX_GRANTS) {
      const oldest = [...this.grants.values()].sort((a, b) => a.updatedAt - b.updatedAt)[0];
      if (oldest) this.grants.delete(oldest.appId);
    }
    this.saveToDisk();
    return this.list();
  }

  revoke(appId: string): { changed: boolean; grants: ComputerAppGrant[] } {
    const key = normalizeComputerAppId(appId);
    const changed = key ? this.grants.delete(key) : false;
    if (changed) this.saveToDisk();
    return { changed, grants: this.list() };
  }

  clear(): { changed: boolean; grants: ComputerAppGrant[] } {
    const changed = this.grants.size > 0;
    if (changed) {
      this.grants.clear();
      this.saveToDisk();
    }
    return { changed, grants: [] };
  }

  private loadFromDisk(): void {
    if (!this.filePath) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as unknown;
      const items = raw && typeof raw === "object" && Array.isArray((raw as ComputerAppGrantsFile).grants)
        ? (raw as ComputerAppGrantsFile).grants
        : [];
      for (const item of items) {
        const entry = normalizeGrantEntry(item);
        if (entry) this.grants.set(entry.appId, entry);
      }
    } catch {
      // Missing or corrupted file starts empty; never crashes startup.
    }
  }

  private saveToDisk(): void {
    if (!this.filePath) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    const payload: ComputerAppGrantsFile = { version: 1, grants: this.list() };
    writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tempPath, this.filePath);
  }
}
