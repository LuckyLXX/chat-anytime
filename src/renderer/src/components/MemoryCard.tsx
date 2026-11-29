import { Archive, ArchiveRestore, FileCode2, Pin, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import type { MemoryEntry } from "../../../shared/protocol";
import { formatMemoryDate, memoryKindLabel, memoryLibraryLabel } from "../lib/memory-format";

export interface MemoryCardProps {
  entry: MemoryEntry;
  active?: boolean;
  /** 记忆中心宽屏模式：隐藏机器 ID 与冗余归属词，留出更清爽的阅读排版。 */
  comfortable?: boolean;
  onSelect(entry: MemoryEntry): void;
  onTogglePin?(entry: MemoryEntry): void;
  onToggleArchive?(entry: MemoryEntry): void;
  onDelete?(entry: MemoryEntry): void;
  /** 可选徽标（如失效锚点/疑似重复）。 */
  warningBadge?: string;
}

/**
 * 原子记忆卡片（v5）：面板（紧凑）与记忆中心（舒适阅读）共用。
 * 保留主题钩子：`data-memory-card` / `.memory-card`。
 */
export function MemoryCard({ entry, active, comfortable, onSelect, onTogglePin, onToggleArchive, onDelete, warningBadge }: MemoryCardProps): ReactNode {
  const inactive = entry.status !== "active";
  const statusText = entry.status === "archived"
    ? "已归档"
    : entry.status === "superseded"
      ? "已取代"
      : undefined;

  return (
    <article
      className={`memory-card${comfortable ? " comfortable" : ""}${active ? " active" : ""}${inactive ? " archived" : ""}${entry.pinned ? " pinned" : ""}`}
      data-memory-card
      data-kind={entry.kind}
      data-entry-id={entry.id}
    >
      <button
        className="memory-card-main"
        type="button"
        title="查看该条记忆详情"
        onClick={() => onSelect(entry)}
      >
        <span className="memory-card-head">
          <span className={`memory-kind-chip ${entry.kind}`}>{memoryKindLabel(entry.kind)}</span>
          {entry.pinned && <Pin size={12} className="memory-card-pin-icon" aria-label="常驻核心" />}
          <strong>{entry.title}</strong>
          {statusText && <span className="memory-layer-chip archive">{statusText}</span>}
          {warningBadge && <span className="memory-card-large">{warningBadge}</span>}
        </span>
        <span className="memory-card-text">{entry.body}</span>
        <span className="memory-card-meta">
          {!comfortable && <span className="memory-card-id">{entry.id}</span>}
          {!comfortable && <span>{memoryLibraryLabel(entry)}</span>}
          {entry.anchors.length > 0 && (
            <span className="scope" title={entry.anchors.join("\n")}>
              <FileCode2 size={11} />
              {entry.anchors[0]}
              {entry.anchors.length > 1 ? ` +${entry.anchors.length - 1}` : ""}
            </span>
          )}
          <span>命中 {entry.useCount}</span>
          <span>{formatMemoryDate(entry.updatedAt)}</span>
        </span>
      </button>
      {(onTogglePin || onToggleArchive || onDelete) && (
        <div className="memory-card-actions">
          {onTogglePin && entry.status === "active" && (
            <button
              type="button"
              className={entry.pinned ? "active" : undefined}
              title={entry.pinned ? "取消常驻置顶" : "置顶为常驻核心"}
              aria-label={entry.pinned ? `取消置顶 ${entry.title}` : `置顶 ${entry.title}`}
              onClick={() => onTogglePin(entry)}
            >
              <Pin size={13} />
            </button>
          )}
          {onToggleArchive && entry.status !== "superseded" && (
            <button
              type="button"
              title={entry.status === "archived" ? "恢复为活跃记忆" : "软归档（不进索引，仍可检索）"}
              aria-label={entry.status === "archived" ? `恢复 ${entry.title}` : `归档 ${entry.title}`}
              onClick={() => onToggleArchive(entry)}
            >
              {entry.status === "archived" ? <ArchiveRestore size={13} /> : <Archive size={13} />}
            </button>
          )}
          {onDelete && (
            <button type="button" className="danger" title={`永久删除 ${entry.title}`} aria-label={`删除记忆 ${entry.title}`} onClick={() => onDelete(entry)}>
              <Trash2 size={13} />
            </button>
          )}
        </div>
      )}
    </article>
  );
}
