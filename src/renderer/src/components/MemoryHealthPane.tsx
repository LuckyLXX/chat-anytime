import { Activity, Archive, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import type { MemoryEntry, MemoryHealth } from "../../../shared/protocol";
import { formatMemoryChars } from "../lib/memory-format";
import { useDesktopStore } from "../store";

const KIND_LABEL: Record<string, string> = {
  "index-pressure": "索引预算",
  "pinned-pressure": "置顶上限",
  "missing-anchor": "锚点失效",
  unused: "长期未用",
  duplicate: "疑似重复"
};

/**
 * 记忆中心「健康」页（v5）：聚焦真正可行动的信号——
 * 代码锚点失效、60 天零命中、重复候选、索引/置顶压力。
 */
export function MemoryHealthPane({ health, entries, onRefresh, onSelect, onArchive }: {
  health: MemoryHealth | undefined;
  entries?: MemoryEntry[];
  onRefresh(): void;
  onSelect(entry: MemoryEntry): void;
  onArchive(entry: MemoryEntry): void;
}): ReactNode {
  const currentMemory = useDesktopStore((state) => state.memory);
  const list = entries ?? currentMemory;
  if (!health) {
    return (
      <div className="memory-center-health">
        <div className="memory-center-health-head"><span>正在检查记忆库…</span><button type="button" onClick={onRefresh}><RefreshCw size={12} />刷新</button></div>
      </div>
    );
  }
  const warns = health.issues.filter((issue) => issue.severity === "warn").length;
  const issues = health.issues.slice(0, 50);

  return (
    <div className="memory-center-health">
      <div className="memory-center-health-head">
        <span><Activity size={13} />{health.issues.length === 0 ? "记忆库健康，无需处理" : `${health.issues.length} 条建议（警告 ${warns}）`}</span>
        <button type="button" onClick={onRefresh}><RefreshCw size={12} />刷新</button>
      </div>
      <p className="memory-center-index-note">只给建议、不自动改写；改动在下个会话生效（当前会话冻结索引不变）。</p>
      <div className="memory-center-health-totals">
        <span>活跃 {health.active} / 总 {health.total} 条</span>
        <span>常驻 {health.pinned} · 归档 {health.archived} · 已取代 {health.superseded}</span>
        <span>{formatMemoryChars(health.chars)}</span>
        <span>索引 {health.indexChars.toLocaleString("en-US")} / {health.indexBudget.toLocaleString("en-US")} 字</span>
      </div>
      {issues.length === 0 ? (
        <p className="memory-center-empty">未检测到失效代码锚点、重复条目或预算压力。</p>
      ) : (
        <ul className="memory-center-health-list">
          {issues.map((issue, index) => {
            const entry = issue.entryId ? list.find((item) => item.id === issue.entryId) : undefined;
            return (
              <li key={`${issue.kind}-${issue.entryId ?? "index"}-${index}`} className={`memory-health-item ${issue.severity}`}>
                <div className="memory-health-head">
                  <span className="memory-health-kind">{KIND_LABEL[issue.kind] ?? issue.kind}</span>
                  <strong>{issue.title ?? "预算检查"}</strong>
                </div>
                <p>{issue.message}</p>
                <p className="memory-health-suggestion">{issue.suggestion}</p>
                {entry && (
                  <div className="memory-health-actions">
                    <button type="button" onClick={() => onSelect(entry)}>查看</button>
                    {entry.status === "active" && <button type="button" onClick={() => onArchive(entry)}><Archive size={11} />归档</button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {health.duplicates.length > 0 && (
        <p className="memory-health-footnote">
          重复组：{health.duplicates.map((group) => `${group.titles.join(" ↔ ")}（${Math.round(group.score * 100)}%）`).join("；")}
        </p>
      )}
      <p className="memory-health-footnote">检查口径：工作区代码锚点缺失、60 天 0 命中非置顶条目、标题/关键词相似度 ≥52%、索引 &gt;90% 或置顶满额。</p>
    </div>
  );
}
