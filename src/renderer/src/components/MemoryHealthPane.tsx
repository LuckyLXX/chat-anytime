import { Activity, Archive, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import type { MemoryEntry, MemoryHealth, MemoryLibrary, MemorySettings } from "../../../shared/protocol";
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

/**
 * 记忆中心「健康」页（v5）：内置无感自动整理控制 + 健康诊断（失效代码锚点、代码实现细节噪音、
 * 60 天零命中、重复候选与预算压力）。
 */
export function MemoryHealthPane({ health, entries, libraryName, libraryTarget, onRefresh, onSelect, onArchive }: {
  health: MemoryHealth | undefined;
  entries?: MemoryEntry[];
  libraryName?: string;
  libraryTarget?: { library: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string };
  onRefresh(): void;
  onSelect(entry: MemoryEntry): void;
  onArchive(entry: MemoryEntry): void;
}): ReactNode {
  const currentMemory = useDesktopStore((state) => state.memory);
  const memorySettings = useDesktopStore((state) => state.settings.memory);
  const models = useDesktopStore((state) => state.models);
  const providers = useDesktopStore((state) => state.providers);
  const organizeStatus = useDesktopStore((state) => state.memoryOrganizeStatus);

  const configuredModels = useMemo(
    () => selectableCatalogModels(models).filter((model) => model.configured),
    [models]
  );

  const list = entries ?? currentMemory;
  const memoryEnabled = memorySettings?.enabled !== false;
  const autoOrganizeEnabled = memorySettings?.autoOrganize?.enabled !== false;
  const historySearchEnabled = memorySettings?.historySearchEnabled !== false;
  const selectedModelValue = memorySettings?.autoOrganize?.model
    ? `${memorySettings.autoOrganize.model.provider}/${memorySettings.autoOrganize.model.id}`
    : "";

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
    if (scope === "current" && libraryTarget) {
      void window.piDesktop.send({ type: "memory.organize.run", ...libraryTarget, forceLlm: true });
    } else {
      void window.piDesktop.send({ type: "memory.organize.run", forceLlm: true });
    }
  }

  const recentBatches = organizeStatus?.recentBatches.slice(0, 5) ?? [];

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
      <section className="memory-organize-card" aria-label="自动记忆整理与历史对话检索">
        <div className="memory-organize-card-head">
          <span><Sparkles size={13} />内置自动记忆治理</span>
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
            title={libraryName ? `立即整理「${libraryName}」` : "立即整理"}
            onClick={() => runOrganize(libraryTarget ? "current" : "all")}
          >
            <Sparkles size={12} />
            <span>
              {organizeStatus?.running
                ? `正在整理${organizeStatus.runningLibraryName ? ` ${organizeStatus.runningLibraryName}` : ""}…`
                : libraryTarget ? "立即整理当前库" : "立即整理"}
            </span>
          </button>
          {libraryTarget && (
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
        {recentBatches.length > 0 && (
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
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="memory-center-health-head">
        <span><Activity size={13} />{health.issues.length === 0 ? "记忆库健康，无需处理" : `${health.issues.length} 条建议（警告 ${warns}）`}</span>
        <button type="button" onClick={onRefresh}><RefreshCw size={12} />刷新</button>
      </div>
      <p className="memory-center-index-note">自动整理与手动修改均在下个会话生效（当前会话冻结索引不变，绝不破坏前缀缓存）。</p>
      <div className="memory-center-health-totals">
        <span>活跃 {health.active} / 总 {health.total} 条</span>
        <span>常驻 {health.pinned} · 归档 {health.archived} · 已取代 {health.superseded}</span>
        <span>{formatMemoryChars(health.chars)}</span>
        <span>索引 {health.indexChars.toLocaleString("en-US")} / {health.indexBudget.toLocaleString("en-US")} 字</span>
      </div>
      {issues.length === 0 ? (
        <p className="memory-center-empty">未检测到失效代码锚点、代码细节噪音、重复条目或预算压力。</p>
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
      <p className="memory-health-footnote">检查口径：工作区代码锚点缺失、疑似代码实现细节/文件清单、60 天 0 命中非置顶条目、标题/关键词相似度 ≥52%、索引 &gt;90% 或置顶满额。</p>
    </div>
  );
}
