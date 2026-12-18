import { BarChart3, History, PowerOff, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { resourceScopeLabels, skillScopeLabel } from "../../../shared/locale";
import type { SkillSummary, SkillUsageEntry, SkillUsageStats } from "../../../shared/protocol";
import { formatDayLabel, formatLastUsed, todayLocalDate } from "../lib/usage-format";

interface SkillUsageBoardProps {
  stats?: SkillUsageStats;
  loading: boolean;
  days: number;
  agentId: string;
  agents: ReadonlyArray<{ id: string; name: string }>;
  controlsBusy: boolean;
  skills: readonly SkillSummary[];
  activeWorkspace?: string;
  onChangeDays(days: number): void;
  onChangeAgent(agentId: string): void;
  onRefresh(): void;
  onBackfill(): void;
  onClear(): void;
  onSelectSkill(skillId: string): void;
  onDisableSkill(skillId: string): void;
  onDeleteSkill(skillId: string): void;
  onOptimizeSkill?(skill: SkillSummary): void;
}

const DAY_WINDOWS: Array<{ value: number; label: string }> = [
  { value: 7, label: "近 7 天" },
  { value: 30, label: "近 30 天" },
  { value: 90, label: "近 90 天" },
  { value: 0, label: "全部" }
];

function formatChars(count: number): string {
  if (count <= 0) return "0 字";
  if (count >= 1000) return `${(count / 1000).toFixed(1)}K 字`;
  return `${count} 字`;
}

function windowLabel(days: number): string {
  return days > 0 ? `近 ${days} 天` : "全部历史";
}

function canDeleteSkillEntry(skill: SkillSummary | undefined): boolean {
  if (!skill?.filePath) return false;
  return skill.scope === "project" || (skill.scope === "global" && skill.source === "用户资源");
}

/**
 * Skill 调用统计与健康度总览看板（嵌入「设置 → Skill」右栏）。
 * 聚焦「高频排行 / 触发方式分布 / 沉睡待清理清单 / 前缀节省估算」，所有动作就地触发。
 */
export function SkillUsageBoard({
  stats,
  loading,
  days,
  agentId,
  agents,
  controlsBusy,
  skills,
  activeWorkspace,
  onChangeDays,
  onChangeAgent,
  onRefresh,
  onBackfill,
  onClear,
  onSelectSkill,
  onDisableSkill,
  onDeleteSkill,
  onOptimizeSkill
}: SkillUsageBoardProps): ReactNode {
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const skillById = new Map(skills.map((skill) => [skill.id, skill]));
  const today = todayLocalDate();

  const activeItems = (stats?.items ?? []).filter((item) => item.total > 0);
  const maxItemTotal = activeItems[0]?.total ?? 1;
  const dormantItems = (stats?.items ?? [])
    .filter((item) => item.installed && item.enabled && item.total === 0)
    .sort((left, right) => (right.prefixChars - left.prefixChars) || (left.allTimeTotal - right.allTimeTotal) || left.name.localeCompare(right.name));

  const interactiveTotal = (stats?.manualCalls ?? 0) + (stats?.autoCalls ?? 0);
  const autoRatio = interactiveTotal > 0 ? `${Math.round(((stats?.autoCalls ?? 0) / interactiveTotal) * 100)}%` : "—";
  const activeRatio = stats && stats.enabledSkillCount > 0
    ? `${Math.round((stats.activeSkillCount / stats.enabledSkillCount) * 100)}%`
    : "—";

  const recentDays = (stats?.byDay ?? []).slice(-14);
  const maxDayTotal = recentDays.reduce((max, day) => Math.max(max, day.total), 1);

  function renderRankingRow(item: SkillUsageEntry): ReactNode {
    const skill = item.skillId ? skillById.get(item.skillId) : undefined;
    const widthPct = Math.max(4, Math.round((item.total / maxItemTotal) * 100));
    const manualPct = item.total > 0 ? (item.manual / item.total) * 100 : 0;
    const autoPct = item.total > 0 ? (item.auto / item.total) * 100 : 0;
    const autoTaskPct = item.total > 0 ? (item.automation / item.total) * 100 : 0;
    const needsTriggerTune = item.installed && item.enabled && !item.disableModelInvocation && item.manual >= 3 && item.auto === 0;

    return (
      <div className="skill-usage-rank-row" key={`${item.slug}:${item.installed ? "in" : "rm"}`}>
        <div className="skill-usage-rank-head">
          <span className="skill-usage-rank-name">
            {skill
              ? <button type="button" className="skill-usage-link" onClick={() => onSelectSkill(skill.id)}>{item.name}</button>
              : <strong>{item.name}</strong>}
            {item.installed && item.scope
              ? <em className="skill-usage-scope" title={skill?.workspacePath}>{skill ? skillScopeLabel(skill, activeWorkspace) : resourceScopeLabels[item.scope]}</em>
              : <em className="skill-usage-scope removed">已移除</em>}
            {needsTriggerTune && <span className="skill-usage-hint-pill">全为手动，可优化描述</span>}
          </span>
          <span className="skill-usage-rank-meta">
            <strong>{item.total} 次</strong>
            <small>{item.lastAt ? formatLastUsed(item.lastAt) : "从未"}</small>
            {needsTriggerTune && skill && onOptimizeSkill && (
              <button type="button" className="secondary-button compact-button" disabled={controlsBusy} onClick={() => onOptimizeSkill(skill)}>
                <Sparkles size={12} />优化
              </button>
            )}
          </span>
        </div>
        <div
          className="skill-usage-bar-track"
          title={`手动 ${item.manual} 次 · 自动 ${item.auto} 次 · 自动化 ${item.automation} 次（历史累计 ${item.allTimeTotal} 次）`}
        >
          <div className="skill-usage-bar-fill" style={{ width: `${widthPct}%` }}>
            {manualPct > 0 && <span className="seg-manual" style={{ width: `${manualPct}%` }} />}
            {autoPct > 0 && <span className="seg-auto" style={{ width: `${autoPct}%` }} />}
            {autoTaskPct > 0 && <span className="seg-automation" style={{ width: `${autoTaskPct}%` }} />}
          </div>
        </div>
        <div className="skill-usage-rank-sub">
          <span>手动 {item.manual}</span>
          <span>自动 {item.auto}</span>
          <span>自动化 {item.automation}</span>
          {item.allTimeTotal > item.total && <span>累计 {item.allTimeTotal}</span>}
        </div>
      </div>
    );
  }

  return (
    <div className="skill-usage-board">
      <div className="skill-usage-toolbar">
        <div className="skill-view-switch" role="group" aria-label="统计时间窗口">
          {DAY_WINDOWS.map((win) => (
            <button
              key={win.value}
              type="button"
              className={days === win.value ? "active" : ""}
              aria-pressed={days === win.value}
              disabled={loading}
              onClick={() => onChangeDays(win.value)}
            >
              {win.label}
            </button>
          ))}
        </div>
        <div className="skill-usage-toolbar-right">
          <select
            aria-label="按助手筛选 Skill 调用统计"
            value={agentId}
            disabled={loading}
            onChange={(event) => onChangeAgent(event.target.value)}
          >
            <option value="">全部助手</option>
            {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
          <button type="button" className="secondary-button compact-button" disabled={loading} onClick={onRefresh}>
            <RefreshCw size={12} className={loading ? "spinning" : undefined} />
            {loading ? "统计中…" : "刷新"}
          </button>
        </div>
      </div>

      {!stats && loading ? (
        <p className="skill-note">正在统计 Skill 调用记录（首次打开会自动回溯一次历史会话）…</p>
      ) : stats ? (
        <>
          <div className="skill-usage-kpis">
            <div className="skill-usage-kpi">
              <small>{windowLabel(stats.days)}总调用</small>
              <strong>{stats.totalCalls}</strong>
              <span>手动 {stats.manualCalls} · 自动 {stats.autoCalls} · 自动化 {stats.automationCalls}</span>
            </div>
            <div className="skill-usage-kpi">
              <small>活跃 Skill</small>
              <strong>{stats.activeSkillCount} / {stats.enabledSkillCount}</strong>
              <span>已启用利用率 {activeRatio}</span>
            </div>
            <div className="skill-usage-kpi">
              <small>沉睡待清理</small>
              <strong>{stats.dormantSkillCount} 个</strong>
              <span>常驻前缀约占 {formatChars(stats.dormantPrefixChars)}</span>
            </div>
            <div className="skill-usage-kpi">
              <small>自动触发占比</small>
              <strong>{autoRatio}</strong>
              <span>总常驻前缀 {formatChars(stats.totalPrefixChars)}</span>
            </div>
          </div>

          <section className="resource-card skill-card">
            <header className="resource-card-head">
              <span className="resource-card-title"><BarChart3 size={13} /><strong>高频排行</strong></span>
              <div className="skill-usage-legend">
                <span><i className="seg-manual" />手动</span>
                <span><i className="seg-auto" />自动</span>
                <span><i className="seg-automation" />自动化</span>
              </div>
            </header>
            <div className="skill-content-body">
              {activeItems.length === 0
                ? <p className="skill-note">{windowLabel(stats.days)}内还没有 Skill 调用记录。对话中通过 `/skill:` 或由模型自动读取 `SKILL.md` 后会实时累计。</p>
                : <div className="skill-usage-rank-list">{activeItems.map(renderRankingRow)}</div>}
            </div>
          </section>

          <section className="resource-card skill-card">
            <header className="resource-card-head">
              <span className="resource-card-title"><strong>沉睡与待清理清单</strong></span>
              <small>{dormantItems.length} 个已启用但在{windowLabel(stats.days)}内 0 次调用</small>
            </header>
            <div className="skill-content-body">
              {dormantItems.length === 0 ? (
                <p className="skill-note">当前所有已启用的 Skill 在{windowLabel(stats.days)}内都至少被调用过一次，状态非常健康。</p>
              ) : (
                <ul className="skill-usage-dormant-list">
                  {dormantItems.map((item) => {
                    const skill = item.skillId ? skillById.get(item.skillId) : undefined;
                    const deletable = canDeleteSkillEntry(skill);
                    return (
                      <li key={item.slug} className="skill-usage-dormant-row">
                        <div className="skill-usage-dormant-info">
                          <span className="skill-usage-rank-name">
                            {skill
                              ? <button type="button" className="skill-usage-link" onClick={() => onSelectSkill(skill.id)}>{item.name}</button>
                              : <strong>{item.name}</strong>}
                            {item.scope && <em className="skill-usage-scope" title={skill?.workspacePath}>{skill ? skillScopeLabel(skill, activeWorkspace) : resourceScopeLabels[item.scope]}</em>}
                            {item.disableModelInvocation && <em className="skill-usage-scope">仅手动</em>}
                          </span>
                          <small>
                            {item.prefixChars > 0 ? `常驻前缀约 ${formatChars(item.prefixChars)}` : "不占系统提示前缀"}
                            {" · "}
                            {item.allTimeTotal > 0 ? `历史累计 ${item.allTimeTotal} 次（最近 ${item.lastAt ? formatLastUsed(item.lastAt) : "未知"}）` : "从未调用"}
                          </small>
                        </div>
                        <div className="skill-usage-dormant-actions">
                          {skill && (
                            <button type="button" className="secondary-button compact-button" disabled={controlsBusy} onClick={() => onDisableSkill(skill.id)}>
                              <PowerOff size={12} />停用
                            </button>
                          )}
                          {skill && onOptimizeSkill && (
                            <button type="button" className="secondary-button compact-button" disabled={controlsBusy} onClick={() => onOptimizeSkill(skill)}>
                              <Sparkles size={12} />优化
                            </button>
                          )}
                          {skill && deletable && (
                            confirmDeleteId === skill.id ? (
                              <span className="skill-delete-confirm">
                                <button type="button" className="danger-button compact-button" disabled={controlsBusy} onClick={() => { setConfirmDeleteId(undefined); onDeleteSkill(skill.id); }}>
                                  <Trash2 size={12} />确认删除
                                </button>
                                <button type="button" className="secondary-button compact-button" disabled={controlsBusy} onClick={() => setConfirmDeleteId(undefined)}>取消</button>
                              </span>
                            ) : (
                              <button type="button" className="secondary-button compact-button skill-delete-trigger" disabled={controlsBusy} onClick={() => setConfirmDeleteId(skill.id)}>
                                <Trash2 size={12} />删除
                              </button>
                            )
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          {recentDays.length > 0 && (
            <section className="resource-card skill-card">
              <header className="resource-card-head">
                <span className="resource-card-title"><strong>近期调用趋势</strong></span>
                <small>最近 {recentDays.length} 个活跃日</small>
              </header>
              <div className="skill-content-body">
                <div className="skill-usage-days" aria-label="近期每日调用趋势">
                  {recentDays.map((day) => {
                    const heightPct = Math.max(8, Math.round((day.total / maxDayTotal) * 100));
                    return (
                      <div
                        key={day.date}
                        className="skill-usage-day-col"
                        title={`${formatDayLabel(day.date, today)}：共 ${day.total} 次（手动 ${day.manual} / 自动 ${day.auto} / 自动化 ${day.automation}）`}
                      >
                        <div className="skill-usage-day-bar-wrap">
                          <span className="skill-usage-day-bar" style={{ height: `${heightPct}%` }} />
                        </div>
                        <small>{day.date.slice(5)}</small>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          <footer className="skill-usage-footer">
            <span className="skill-note">
              累计记录 {stats.eventCount} 条
              {stats.backfillScannedFiles !== undefined
                ? ` · 本次回溯扫描 ${stats.backfillScannedFiles} 个会话，导入 ${stats.backfillImported ?? 0} 条`
                : stats.backfilled
                  ? " · 已自动回溯历史会话"
                  : ""}
            </span>
            <div className="skill-actions">
              <button type="button" className="secondary-button compact-button" disabled={loading || controlsBusy} onClick={onBackfill}>
                <History size={12} />回溯历史会话
              </button>
              {confirmClear ? (
                <span className="skill-delete-confirm">
                  <button type="button" className="danger-button compact-button" disabled={loading || controlsBusy} onClick={() => { setConfirmClear(false); onClear(); }}>
                    确认清空
                  </button>
                  <button type="button" className="secondary-button compact-button" disabled={loading || controlsBusy} onClick={() => setConfirmClear(false)}>取消</button>
                </span>
              ) : (
                <button type="button" className="secondary-button compact-button" disabled={loading || controlsBusy || stats.eventCount === 0} onClick={() => setConfirmClear(true)}>
                  清空统计
                </button>
              )}
            </div>
          </footer>
        </>
      ) : null}
    </div>
  );
}
