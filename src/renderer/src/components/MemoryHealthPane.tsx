import { Activity, Archive, ArrowUpRight, History, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type {
  MemoryEntry,
  MemoryHealth,
  MemoryHealthIssue,
  MemoryLibrary,
  MemoryOverviewLibrary,
  MemorySettings
} from "../../../shared/protocol";
import { formatMemoryChars } from "../lib/memory-format";
import { selectableCatalogModels } from "../lib/model-list";
import { useDesktopStore } from "../store";
import { ModelSelect } from "./ModelSelect";

const KIND_LABEL: Record<string, string> = {
  "index-pressure": "索引预算",
  "pinned-pressure": "置顶上限",
  "missing-anchor": "锚点失效",
  "code-detail-suspect": "代码细节",
  unused: "长期未用",
  duplicate: "疑似重复"
};

const ACTION_LABEL: Record<string, string> = {
  archive: "归档",
  supersede: "合并取代",
  update: "精炼",
  unpin: "取消置顶"
};

function formatBatchSummary(batch: { archivedCount: number; supersededCount: number; updatedCount: number; unpinnedCount: number }): string {
  const parts: string[] = [];
  if (batch.archivedCount > 0) parts.push(`归档 ${batch.archivedCount}`);
  if (batch.supersededCount > 0) parts.push(`合并 ${batch.supersededCount}`);
  if (batch.updatedCount > 0) parts.push(`精炼 ${batch.updatedCount}`);
  if (batch.unpinnedCount > 0) parts.push(`取消置顶 ${batch.unpinnedCount}`);
  return parts.join(" · ") || "已整理";
}

function formatShortTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function targetFromLibrary(lib: MemoryOverviewLibrary): { library: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string } {
  return {
    library: lib.library,
    ...(lib.agentId ? { agentId: lib.agentId } : {}),
    ...(lib.workspace ? { workspace: lib.workspace } : {}),
    ...(lib.groupId ? { groupId: lib.groupId } : {})
  };
}

interface ScopedIssue {
  issue: MemoryHealthIssue;
  lib: MemoryOverviewLibrary;
  entry?: MemoryEntry;
}

/**
 * 记忆中心独立一级视图「健康与自动整理」：
 * - 左栏：内置无感自动整理总控（开关、历史对话检索开关、ModelSelect 整理模型、立即整理与批次撤销审计）；
 * - 右栏：全库/分库健康体检面板（完全独立于左侧记忆条目选择，点击问题卡片可直接跳回记忆库定位）。
 */
export function MemoryHealthPane({
  libraries,
  initialLibraryId,
  health,
  entries,
  libraryName,
  libraryTarget,
  onRefresh,
  onSelect,
  onArchive
}: {
  libraries?: MemoryOverviewLibrary[];
  initialLibraryId?: string;
  /** 单库回退模式（向下兼容）。 */
  health?: MemoryHealth;
  entries?: MemoryEntry[];
  libraryName?: string;
  libraryTarget?: { library: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string };
  onRefresh(): void;
  onSelect(entry: MemoryEntry, libraryId?: string): void;
  onArchive(entry: MemoryEntry, lib?: MemoryOverviewLibrary): void;
}): ReactNode {
  const currentMemory = useDesktopStore((state) => state.memory);
  const memorySettings = useDesktopStore((state) => state.settings.memory);
  const models = useDesktopStore((state) => state.models);
  const providers = useDesktopStore((state) => state.providers);
  const organizeStatus = useDesktopStore((state) => state.memoryOrganizeStatus);

  const [scopeId, setScopeId] = useState<string>(() => initialLibraryId ?? "all");

  const configuredModels = useMemo(
    () => selectableCatalogModels(models).filter((model) => model.configured),
    [models]
  );

  const memoryEnabled = memorySettings?.enabled !== false;
  const autoOrganizeEnabled = memorySettings?.autoOrganize?.enabled !== false;
  const historySearchEnabled = memorySettings?.historySearchEnabled !== false;
  const selectedModelValue = memorySettings?.autoOrganize?.model
    ? `${memorySettings.autoOrganize.model.provider}/${memorySettings.autoOrganize.model.id}`
    : "";

  // 全库视图（主模式）：按问题数降序排好库标签；如果选中的库不存在则回退到 "all"。
  const allLibraries = useMemo(() => {
    if (!libraries) return [];
    return [...libraries].sort((a, b) => b.health.issues.length - a.health.issues.length || b.health.active - a.health.active);
  }, [libraries]);

  const effectiveScopeId = useMemo(() => {
    if (!libraries) return "single";
    if (scopeId === "all") return "all";
    return libraries.some((lib) => lib.id === scopeId) ? scopeId : "all";
  }, [libraries, scopeId]);

  const activeLibrary = useMemo(
    () => (effectiveScopeId !== "all" && effectiveScopeId !== "single" ? libraries?.find((lib) => lib.id === effectiveScopeId) : undefined),
    [libraries, effectiveScopeId]
  );

  const visibleLibraries = useMemo(() => {
    if (!libraries) return [];
    return activeLibrary ? [activeLibrary] : allLibraries;
  }, [libraries, activeLibrary, allLibraries]);

  const aggregateTotals = useMemo(() => {
    if (!libraries) {
      return health
        ? { active: health.active, total: health.total, pinned: health.pinned, archived: health.archived, superseded: health.superseded, chars: health.chars }
        : undefined;
    }
    return visibleLibraries.reduce(
      (acc, lib) => ({
        active: acc.active + lib.health.active,
        total: acc.total + lib.health.total,
        pinned: acc.pinned + lib.health.pinned,
        archived: acc.archived + lib.health.archived,
        superseded: acc.superseded + lib.health.superseded,
        chars: acc.chars + lib.health.chars
      }),
      { active: 0, total: 0, pinned: 0, archived: 0, superseded: 0, chars: 0 }
    );
  }, [libraries, visibleLibraries, health]);

  const scopedIssues = useMemo<ScopedIssue[]>(() => {
    if (!libraries) return [];
    const items: ScopedIssue[] = [];
    for (const lib of visibleLibraries) {
      for (const issue of lib.health.issues) {
        const entry = issue.entryId ? lib.entries.find((item) => item.id === issue.entryId) : undefined;
        items.push({ issue, lib, entry });
      }
    }
    items.sort((a, b) => (a.issue.severity === b.issue.severity ? 0 : a.issue.severity === "warn" ? -1 : 1));
    return items.slice(0, 80);
  }, [libraries, visibleLibraries]);

  const fallbackIssues = !libraries ? (health?.issues ?? []).slice(0, 50) : [];
  const fallbackList = entries ?? currentMemory;
  const totalIssueCount = libraries ? scopedIssues.length : fallbackIssues.length;
  const warnCount = libraries
    ? scopedIssues.filter((item) => item.issue.severity === "warn").length
    : fallbackIssues.filter((issue) => issue.severity === "warn").length;

  function saveMemorySettings(patch: Partial<MemorySettings>): void {
    const next: MemorySettings = {
      enabled: memoryEnabled,
      historySearchEnabled,
      autoOrganize: {
        enabled: autoOrganizeEnabled,
        ...(memorySettings?.autoOrganize?.llmEnabled !== undefined ? { llmEnabled: memorySettings.autoOrganize.llmEnabled } : {}),
        ...(memorySettings?.autoOrganize?.model ? { model: memorySettings.autoOrganize.model } : {}),
        ...(memorySettings?.autoOrganize?.cooldownHours !== undefined ? { cooldownHours: memorySettings.autoOrganize.cooldownHours } : {})
      },
      ...patch
    };
    useDesktopStore.setState((state) => ({
      settings: { ...state.settings, memory: next }
    }));
    void window.piDesktop.send({ type: "memory.save", memory: next });
  }

  function runOrganize(scope: "current" | "all"): void {
    const target = activeLibrary ? targetFromLibrary(activeLibrary) : libraryTarget;
    if (scope === "current" && target) {
      void window.piDesktop.send({ type: "memory.organize.run", ...target, forceLlm: true });
    } else {
      void window.piDesktop.send({ type: "memory.organize.run", forceLlm: true });
    }
  }

  const recentBatches = organizeStatus?.recentBatches.slice(0, 8) ?? [];
  const currentTargetName = activeLibrary?.name ?? libraryName;
  const hasCurrentTarget = Boolean(activeLibrary || libraryTarget);

  return (
    <div className="memory-health-workspace">
      <section className="memory-health-governance" aria-label="自动记忆整理与历史对话检索">
        <div className="memory-organize-card">
          <div className="memory-organize-card-head">
            <span><Sparkles size={14} />内置自动记忆治理</span>
            <span className="memory-organize-pill">{autoOrganizeEnabled ? "无感运行中" : "已暂停"}</span>
          </div>
          <div className="memory-organize-toggles">
            <label className="memory-organize-toggle">
              <input
                type="checkbox"
                checked={autoOrganizeEnabled}
                disabled={!memoryEnabled}
                onChange={(event) => saveMemorySettings({
                  autoOrganize: {
                    ...(memorySettings?.autoOrganize ?? {}),
                    enabled: event.target.checked
                  }
                })}
              />
              <span>空闲自动整理全部记忆库（清理代码实现细节与重复，只留决策/踩坑经验；写前自动备份且仅软归档）</span>
            </label>
            <label className="memory-organize-toggle">
              <input
                type="checkbox"
                checked={historySearchEnabled}
                disabled={!memoryEnabled}
                onChange={(event) => saveMemorySettings({ historySearchEnabled: event.target.checked })}
              />
              <span>允许 AI 自主检索历史对话（助手支持跨工作区与跨分组，个人总控支持全局查全员）</span>
            </label>
          </div>
          {autoOrganizeEnabled && (configuredModels.length > 0 || Boolean(selectedModelValue)) && (
            <div className="memory-organize-model-row">
              <span>语义整理模型</span>
              <div className="memory-organize-model-picker">
                <ModelSelect
                  models={configuredModels}
                  providers={providers}
                  value={selectedModelValue}
                  placeholder="跟随当前默认模型"
                  emptyMessage="暂无已配置模型"
                  disabled={!memoryEnabled}
                  onChange={(value) => {
                    const slash = value.indexOf("/");
                    const model = value && slash > 0
                      ? { provider: value.slice(0, slash), id: value.slice(slash + 1) }
                      : undefined;
                    saveMemorySettings({
                      autoOrganize: {
                        ...(memorySettings?.autoOrganize ?? {}),
                        enabled: autoOrganizeEnabled,
                        model
                      }
                    });
                  }}
                />
                {selectedModelValue && (
                  <button
                    type="button"
                    className="memory-organize-model-reset"
                    disabled={!memoryEnabled}
                    onClick={() => saveMemorySettings({
                      autoOrganize: {
                        ...(memorySettings?.autoOrganize ?? {}),
                        enabled: autoOrganizeEnabled,
                        model: undefined
                      }
                    })}
                  >
                    恢复默认
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="memory-organize-actions">
            <button
              type="button"
              className="primary"
              disabled={!memoryEnabled || organizeStatus?.running === true}
              title={currentTargetName ? `立即整理「${currentTargetName}」` : "立即整理全部记忆库"}
              onClick={() => runOrganize(hasCurrentTarget ? "current" : "all")}
            >
              <Sparkles size={12} />
              <span>
                {organizeStatus?.running
                  ? `正在整理${organizeStatus.runningLibraryName ? ` ${organizeStatus.runningLibraryName}` : ""}…`
                  : hasCurrentTarget ? "立即整理当前库" : "立即整理全部库"}
              </span>
            </button>
            {hasCurrentTarget && (
              <button
                type="button"
                disabled={!memoryEnabled || organizeStatus?.running === true}
                onClick={() => runOrganize("all")}
              >
                <span>整理全部库</span>
              </button>
            )}
          </div>
          {organizeStatus?.lastNotice && (
            <p className={`memory-organize-notice ${organizeStatus.lastNotice.ok ? "ok" : "error"}`}>
              {organizeStatus.lastNotice.text}
            </p>
          )}
        </div>

        <div className="memory-organize-card">
          <div className="memory-organize-card-head">
            <span><History size={14} />最近整理记录（可一键撤销）</span>
            <span className="memory-organize-count">{recentBatches.length} 批</span>
          </div>
          {recentBatches.length === 0 ? (
            <p className="memory-center-index-note">
              尚无后台整理记录。空闲检测到重复、失效锚点或代码实现细节噪音时会自动执行，并在写库前备份 SQLite。
            </p>
          ) : (
            <ul className="memory-organize-batches">
              {recentBatches.map((batch) => (
                <li key={batch.id} className={`memory-organize-batch-item${batch.undoneAt ? " is-undone" : ""}`}>
                  <div className="memory-organize-batch-head">
                    <strong>{batch.libraryName}</strong>
                    <span>{formatShortTime(batch.at)} · {batch.tier.toUpperCase()}</span>
                  </div>
                  <div className="memory-organize-batch-meta">
                    <span>{formatBatchSummary(batch)}{batch.undoneAt ? "（已撤销）" : ""}</span>
                    {!batch.undoneAt && (
                      <button
                        type="button"
                        disabled={organizeStatus?.running === true}
                        onClick={() => void window.piDesktop.send({ type: "memory.organize.undo", batchId: batch.id })}
                      >
                        <RotateCcw size={11} />撤销
                      </button>
                    )}
                  </div>
                  {batch.actions.length > 0 && (
                    <details className="memory-organize-batch-details">
                      <summary>查看 {batch.actions.length} 条变更明细</summary>
                      <ul>
                        {batch.actions.slice(0, 12).map((act, idx) => (
                          <li key={`${batch.id}-${act.entryId}-${idx}`}>
                            <b>[{ACTION_LABEL[act.action] ?? act.action}]</b> {act.title} — {act.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="memory-health-diagnostics" aria-label="记忆库健康体检">
        <div className="memory-center-health-head">
          <span>
            <Activity size={14} />
            {totalIssueCount === 0
              ? "记忆库健康，无需处理"
              : `${totalIssueCount} 条体检建议${warnCount > 0 ? `（警告 ${warnCount}）` : ""}`}
          </span>
          <button type="button" onClick={onRefresh}><RefreshCw size={12} />刷新体检</button>
        </div>

        {libraries && libraries.length > 0 && (
          <div className="memory-health-scope-bar" role="group" aria-label="按记忆库筛选体检">
            <button
              type="button"
              className={effectiveScopeId === "all" ? "active" : ""}
              onClick={() => setScopeId("all")}
            >
              全部库（{allLibraries.reduce((sum, lib) => sum + lib.health.issues.length, 0)}）
            </button>
            {allLibraries.map((lib) => (
              <button
                key={lib.id}
                type="button"
                className={effectiveScopeId === lib.id ? "active" : ""}
                onClick={() => setScopeId(lib.id)}
              >
                <span>{lib.name}</span>
                {lib.health.issues.length > 0 && <em>{lib.health.issues.length}</em>}
              </button>
            ))}
          </div>
        )}

        <p className="memory-center-index-note">
          自动整理与手动归档均在下个会话生效（当前会话冻结索引不变，绝不破坏前缀缓存）。
        </p>

        {aggregateTotals && (
          <div className="memory-center-health-totals">
            <span>活跃 {aggregateTotals.active} / 总 {aggregateTotals.total} 条</span>
            <span>常驻 {aggregateTotals.pinned} · 归档 {aggregateTotals.archived} · 已取代 {aggregateTotals.superseded}</span>
            <span>{formatMemoryChars(aggregateTotals.chars)}</span>
            {activeLibrary && (
              <span>
                索引 {activeLibrary.health.indexChars.toLocaleString("en-US")} / {activeLibrary.health.indexBudget.toLocaleString("en-US")} 字
              </span>
            )}
            {!libraries && health && (
              <span>
                索引 {health.indexChars.toLocaleString("en-US")} / {health.indexBudget.toLocaleString("en-US")} 字
              </span>
            )}
          </div>
        )}

        {totalIssueCount === 0 ? (
          <p className="memory-center-empty">未检测到失效代码锚点、代码细节噪音、重复条目或预算压力。</p>
        ) : libraries ? (
          <ul className="memory-center-health-list">
            {scopedIssues.map(({ issue, lib, entry }, index) => (
              <li key={`${lib.id}-${issue.kind}-${issue.entryId ?? "index"}-${index}`} className={`memory-health-item ${issue.severity}`}>
                <div className="memory-health-head">
                  <span className="memory-health-kind">{KIND_LABEL[issue.kind] ?? issue.kind}</span>
                  {effectiveScopeId === "all" && <span className="memory-health-lib-tag">{lib.name}</span>}
                  <strong>{issue.title ?? "预算检查"}</strong>
                </div>
                <p>{issue.message}</p>
                <p className="memory-health-suggestion">{issue.suggestion}</p>
                {entry && (
                  <div className="memory-health-actions">
                    <button type="button" onClick={() => onSelect(entry, lib.id)}>
                      <ArrowUpRight size={11} />前往查看
                    </button>
                    {entry.status === "active" && (
                      <button type="button" onClick={() => onArchive(entry, lib)}>
                        <Archive size={11} />归档
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <ul className="memory-center-health-list">
            {fallbackIssues.map((issue, index) => {
              const entry = issue.entryId ? fallbackList.find((item) => item.id === issue.entryId) : undefined;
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
                      <button type="button" onClick={() => onSelect(entry)}>前往查看</button>
                      {entry.status === "active" && <button type="button" onClick={() => onArchive(entry)}><Archive size={11} />归档</button>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <p className="memory-health-footnote">
          检查口径：工作区代码锚点缺失、疑似代码实现细节/文件清单、60 天 0 命中非置顶条目、标题/关键词相似度 ≥52%、索引 &gt;90% 或置顶满额。
        </p>
      </section>
    </div>
  );
}
