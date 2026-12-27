import {
  MEMORY_KIND_LABEL,
  MEMORY_KINDS,
  type MemoryEntry,
  type MemoryKind
} from "../../../shared/memory";

export { MEMORY_KIND_LABEL, MEMORY_KINDS };

export type MemoryKindFilter = "all" | MemoryKind;
export type MemoryStatusFilter = "active" | "pinned" | "archived" | "all";

/** 体积展示：128 字 / 12.3k 字。 */
export function formatMemoryChars(chars: number): string {
  if (chars >= 1000) {
    const kilo = chars / 1000;
    return `${kilo >= 100 ? Math.round(kilo) : kilo.toFixed(1).replace(/\.0$/u, "")}k 字`;
  }
  return `${chars} 字`;
}

export function formatMemoryDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  return new Date(timestamp).toISOString().slice(0, 10);
}

export function memoryKindLabel(kind: MemoryKind): string {
  return MEMORY_KIND_LABEL[kind] ?? kind;
}

/** 排序：活跃在前（置顶优先 → 命中次数 → 更新时间），已取代/已归档沉底。 */
export function compareMemoryEntries(left: MemoryEntry, right: MemoryEntry): number {
  const statusRank = (status: MemoryEntry["status"]): number => (status === "active" ? 0 : status === "superseded" ? 1 : 2);
  return statusRank(left.status) - statusRank(right.status)
    || Number(right.pinned) - Number(left.pinned)
    || right.useCount - left.useCount
    || right.updatedAt - left.updatedAt
    || left.title.localeCompare(right.title, "zh");
}

/** 逗号/分号/换行分隔列表解析（关键词与代码锚点共用）。 */
export function parseMemoryListInput(value: string): string[] {
  return value
    .split(/[,，;；\n]/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function memoryLibraryLabel(entry: Pick<MemoryEntry, "library" | "workspace" | "groupName">): string {
  if (entry.library === "group") {
    return entry.groupName?.trim() ? `分组 · ${entry.groupName.trim()}` : "分组库";
  }
  if (entry.library === "project") {
    if (!entry.workspace) return "项目库";
    const normalized = entry.workspace.replaceAll("\\", "/").replace(/\/+$/u, "");
    const slash = normalized.lastIndexOf("/");
    return `项目 · ${slash >= 0 ? normalized.slice(slash + 1) : normalized}`;
  }
  return "助手库";
}
