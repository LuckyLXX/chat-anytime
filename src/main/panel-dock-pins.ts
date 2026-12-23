import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { galleryDirFor } from "./gallery-store.js";

/**
 * 按工作区记忆的「钉选项目微应用（panel）」映射持久化：
 * `<agentDir>/pidesktop-gallery/workspace-pins.json`
 *
 * 刻意不进 settings.json：
 * 1. settings.json 受四处镜像与全字段迁移契约约束；
 * 2. 钉选映射属于作品墙子域（与 gallery.json / pidesktop-panels.json 同级）。
 */

export const WORKSPACE_PINS_FILE = "workspace-pins.json";
export const MAX_PINS_PER_WORKSPACE = 6;

export type WorkspacePinsMap = Record<string, string[]>;

interface WorkspacePinsFile {
  version: 1;
  workspaces: WorkspacePinsMap;
}

/** 归一化工作区路径为稳定键（大小写与斜杠不敏感，与渲染端 workspaceKey 同口径）。 */
export function normalizeWorkspacePinKey(workspace: string): string {
  return workspace.trim().replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
}

export function workspacePinsPathFor(agentDir: string): string {
  return join(galleryDirFor(agentDir), WORKSPACE_PINS_FILE);
}

/** 归一化整张钉选映射：去重、丢空值、限制每工作区最多 MAX_PINS_PER_WORKSPACE 个。 */
export function normalizeWorkspacePins(raw: unknown): WorkspacePinsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const source = record.workspaces && typeof record.workspaces === "object" && !Array.isArray(record.workspaces)
    ? (record.workspaces as Record<string, unknown>)
    : record;
  const out: WorkspacePinsMap = {};
  for (const [rawKey, rawIds] of Object.entries(source)) {
    const key = normalizeWorkspacePinKey(rawKey);
    if (!key || !Array.isArray(rawIds)) continue;
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of rawIds) {
      if (typeof item !== "string") continue;
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= MAX_PINS_PER_WORKSPACE) break;
    }
    if (ids.length > 0) out[key] = ids;
  }
  return out;
}

export function getWorkspacePinnedApps(map: WorkspacePinsMap, workspace: string): string[] {
  const key = normalizeWorkspacePinKey(workspace);
  if (!key) return [];
  return [...(map[key] ?? [])];
}

/** 新增或取消某个工作区上的钉选微应用（返回新对象，不原地突变）。 */
export function setWorkspaceAppPinned(
  map: WorkspacePinsMap,
  workspace: string,
  appId: string,
  pinned: boolean
): WorkspacePinsMap {
  const key = normalizeWorkspacePinKey(workspace);
  const id = appId.trim();
  if (!key || !id) return map;
  const current = map[key] ?? [];
  const next = { ...map };
  if (pinned) {
    const deduped = [id, ...current.filter((item) => item !== id)].slice(0, MAX_PINS_PER_WORKSPACE);
    next[key] = deduped;
  } else {
    const filtered = current.filter((item) => item !== id);
    if (filtered.length > 0) next[key] = filtered;
    else delete next[key];
  }
  return next;
}

/** 从所有工作区的钉选映射中清理已删除的作品 id（无变化时返回原引用）。 */
export function pruneDeletedAppFromWorkspacePins(map: WorkspacePinsMap, appId: string): WorkspacePinsMap {
  const id = appId.trim();
  if (!id) return map;
  let changed = false;
  const next: WorkspacePinsMap = {};
  for (const [key, ids] of Object.entries(map)) {
    const filtered = ids.filter((item) => item !== id);
    if (filtered.length !== ids.length) changed = true;
    if (filtered.length > 0) next[key] = filtered;
  }
  return changed ? next : map;
}

export function loadWorkspacePins(filePath: string): WorkspacePinsMap {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return normalizeWorkspacePins(parsed);
  } catch {
    return {};
  }
}

export function saveWorkspacePins(filePath: string, map: WorkspacePinsMap): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const payload: WorkspacePinsFile = { version: 1, workspaces: normalizeWorkspacePins(map) };
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}
