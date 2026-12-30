// 设置页「自动化任务」tab（工作台收敛版）+ 共用任务表单弹窗 AutomationForm。
// 2026-11-26：任务列表与运行回放全部统一到全页「任务工作台（AutomationCenter）」，
// 设置页只保留全局运行策略（最大并发、默认超时）与直达工作台入口，不再维护重复列表。

import { ArrowUpRight, ChevronDown, Clock, Cpu, Gauge, ListChecks, MessageSquarePlus, ShieldCheck, SlidersHorizontal, Users, X, Zap } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { AccessMode, AutomationCompletionPolicy, AutomationSchedule, AutomationTask, DesktopSettings, ModelOption, ProviderOption } from "../../shared/protocol";
import { formatAutomationDelay } from "../../shared/automation";
import { skillScopeLabel } from "../../shared/locale";
import { buildCron, describeCron, DEFAULT_SCHEDULE_PARTS, pad2, SCHEDULE_PRESETS, WEEKDAY_OPTIONS, type SchedulePreset } from "./lib/automation-schedule";
import { selectableCatalogModels } from "./lib/model-list";
import { workspaceDisplayLabel, workspaceKey } from "./lib/session-groups";
import { ModelSelect } from "./components/ModelSelect";
import { useDesktopStore } from "./store";

type TimingKind = "cron" | "after" | "at";
type DelayUnit = "minute" | "hour";

const TIMING_OPTIONS: { value: TimingKind; label: string }[] = [
  { value: "cron", label: "周期任务（cron）" },
  { value: "after", label: "仅一次 · 延时" },
  { value: "at", label: "仅一次 · 指定时间" }
];

export interface AutomationSettingsProps {
  models: ModelOption[];
  providers: ProviderOption[];
  settings: DesktopSettings;
  workspaceConfigured: boolean;
  workspacePath?: string;
  activeAgentId?: string;
  /** @deprecated 保留签名兼容旧调用方。 */
  workspaceName?: string;
  /** 「去会话中创建」：由宿主先关设置页再新建会话。 */
  onCreateInSession: () => void;
  /** 关闭设置页并直达全页任务工作台。 */
  onOpenWorkbench?: () => void;
  /** @deprecated 保留签名兼容旧测试/调用方。 */
  onOpenRunSession?: () => void;
}

export interface AutomationFormProps {
  initial: AutomationTask | null;
  models: ModelOption[];
  providers: ProviderOption[];
  settings: DesktopSettings;
  workspacePath?: string;
  activeAgentId: string;
  onSubmit: (task: AutomationTask) => void;
  onCancel: () => void;
}

const ACCESS_MODES: { value: AccessMode; label: string }[] = [
  { value: "full", label: "完全访问（无人值守推荐）" },
  { value: "workspace", label: "工作区访问" },
  { value: "ask", label: "每次询问" },
  { value: "read-only", label: "只读" }
];

const COMPLETION_POLICIES: { value: "" | AutomationCompletionPolicy; label: string }[] = [
  { value: "", label: "自动判断（有改动待验收 · 日报仅留最新 · 维护静默）" },
  { value: "review", label: "进入「待验收改动」（适合代码修改/需核对产物）" },
  { value: "briefing", label: "进入「最新简报」（同规则仅保留最新一期未读）" },
  { value: "silent", label: "静默归档（成功不打扰，仅失败/超时提醒）" }
];

const TIMEOUT_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "继承全局默认" },
  { value: "10", label: "10 分钟" },
  { value: "15", label: "15 分钟" },
  { value: "30", label: "30 分钟" },
  { value: "60", label: "60 分钟" },
  { value: "120", label: "120 分钟" },
  { value: "0", label: "不限时" }
];

const GLOBAL_TIMEOUT_OPTIONS: { value: number; label: string }[] = [
  { value: 10, label: "10 分钟" },
  { value: 15, label: "15 分钟" },
  { value: 30, label: "30 分钟（推荐）" },
  { value: 60, label: "60 分钟" },
  { value: 120, label: "120 分钟" },
  { value: 0, label: "不限时" }
];

const CRON_HINT = "cron 为 5 字段（分 时 日 月 周）。例：0 9 * * 1-5 = 工作日每天 09:00；0 18 * * * = 每天 18:00；*/15 * * * * = 每 15 分钟。";

function numberOptions(from: number, to: number, suffix = ""): { value: number; label: string }[] {
  return Array.from({ length: to - from + 1 }, (_, index) => ({ value: from + index, label: `${pad2(from + index)}${suffix}` }));
}

function agentDefaultModel(settings: DesktopSettings, agentId: string): { provider: string; id: string } | undefined {
  const agent = settings.agents.find((item) => item.id === agentId);
  return agent?.defaultModel ?? settings.model;
}

function isCompleted(task: AutomationTask): boolean {
  return task.completedAt !== undefined;
}

interface WorkspaceChoice {
  path: string;
  kind: "current" | "initial" | "recent" | "session" | "picked";
  missing: boolean;
}

function workspaceOptionLabel(choice: WorkspaceChoice, allPaths: readonly string[]): string {
  const name = workspaceDisplayLabel(choice.path, allPaths);
  const base = choice.kind === "current" ? `当前 · ${name}` : choice.kind === "initial" ? `原工作区 · ${name}` : name;
  return choice.missing ? `${base}（不存在）` : base;
}

function toDatetimeLocal(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function delayParts(seconds: number): { value: number; unit: DelayUnit } {
  if (seconds >= 3_600 && seconds % 3_600 === 0) return { value: seconds / 3_600, unit: "hour" };
  return { value: Math.max(1, Math.round(seconds / 60)), unit: "minute" };
}

export function AutomationForm({ initial, models, providers, settings, workspacePath, activeAgentId, onSubmit, onCancel }: AutomationFormProps): ReactNode {
  const sessions = useDesktopStore((state) => state.snapshot.sessions);
  const activeSessionId = useDesktopStore((state) => state.snapshot.sessionId);
  const recentWorkspaces = useDesktopStore((state) => state.snapshot.recentWorkspaces);
  const resources = useDesktopStore((state) => state.resources);
  const availableAgents = useMemo(() => settings.agents.filter((agent) => !agent.archived), [settings.agents]);
  const defaultOwner = initial?.agentId
    ?? (availableAgents.some((agent) => agent.id === activeAgentId) ? activeAgentId : availableAgents[0]?.id ?? activeAgentId);

  const [ownerAgentId, setOwnerAgentId] = useState(defaultOwner);
  const [name, setName] = useState(initial?.name ?? "");
  const initialCron = initial?.schedule.kind === "cron" ? initial.schedule : undefined;
  const initialSchedule = useMemo(() => (initialCron ? describeCron(initialCron.cron) : DEFAULT_SCHEDULE_PARTS), [initialCron]);
  const [timing, setTiming] = useState<TimingKind>(initial?.schedule.kind ?? "cron");
  const [preset, setPreset] = useState<SchedulePreset>(initialSchedule.preset);
  const [minute, setMinute] = useState(initialSchedule.minute);
  const [hour, setHour] = useState(initialSchedule.hour);
  const [weekday, setWeekday] = useState(initialSchedule.weekday);
  const [monthDay, setMonthDay] = useState(initialSchedule.monthDay);
  const [customCron, setCustomCron] = useState(initialCron?.cron ?? "0 9 * * *");
  const [timezone, setTimezone] = useState(initialCron?.timezone ?? "");
  const initialDelay = initial?.schedule.kind === "after" ? delayParts(initial.schedule.afterSeconds) : { value: 5, unit: "minute" as DelayUnit };
  const [delayValue, setDelayValue] = useState(initialDelay.value);
  const [delayUnit, setDelayUnit] = useState<DelayUnit>(initialDelay.unit);
  const [atValue, setAtValue] = useState(initial?.schedule.kind === "at" ? toDatetimeLocal(initial.schedule.scheduledAt) : toDatetimeLocal(Date.now() + 3_600_000));
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [modelValue, setModelValue] = useState(initial?.model ? `${initial.model.provider}/${initial.model.id}` : "");
  const [workspace, setWorkspace] = useState(initial?.workspaceIssue ? "" : initial?.workspace ?? workspacePath ?? "");
  const [accessMode, setAccessMode] = useState<AccessMode>(initial?.accessMode ?? "full");
  const [target, setTarget] = useState<"background" | "session">(initial?.sessionId ? "session" : "background");
  const [sessionId, setSessionId] = useState(initial?.sessionId ?? "");
  const [skillName, setSkillName] = useState(initial?.skillName ?? "");
  const [subagentName, setSubagentName] = useState(initial?.subagentName ?? "");
  const [teamMode, setTeamMode] = useState(initial?.teamMode === true);
  const [sessionPolicy, setSessionPolicy] = useState<"new" | "daily">(initial?.sessionPolicy ?? "new");
  const [timeoutValue, setTimeoutValue] = useState(initial?.timeoutMinutes !== undefined ? String(initial.timeoutMinutes) : "");
  const [maxRetries, setMaxRetries] = useState(initial?.maxRetries ?? 0);
  const [misfirePolicy, setMisfirePolicy] = useState<"skip" | "catchup">(initial?.misfirePolicy ?? "skip");
  const [completionPolicy, setCompletionPolicy] = useState<"" | AutomationCompletionPolicy>(initial?.completionPolicy ?? "");
  const [silentWhenNoChange, setSilentWhenNoChange] = useState(initial?.silentWhenNoChange === true);
  const [reportToPersonal, setReportToPersonal] = useState(initial?.reportToPersonal === true);
  const [advancedOpen, setAdvancedOpen] = useState(() => Boolean(
    initial?.model
    || initial?.teamMode
    || initial?.sessionPolicy === "daily"
    || initial?.timeoutMinutes !== undefined
    || (initial?.maxRetries ?? 0) > 0
    || initial?.misfirePolicy === "catchup"
    || initial?.completionPolicy
    || initial?.silentWhenNoChange
    || initial?.reportToPersonal
    || (initial?.schedule.kind === "cron" && initial.schedule.timezone)
    || initial?.skillName
    || initial?.subagentName
  ));
  const [error, setError] = useState<string>();

  const defaultModel = agentDefaultModel(settings, ownerAgentId);
  const configuredModels = useMemo(() => selectableCatalogModels(models).filter((model) => model.configured), [models]);
  const resolvedCron = preset === "custom" ? customCron.trim() : buildCron({ preset, minute, hour, weekday, monthDay });
  const ownerName = settings.agents.find((item) => item.id === ownerAgentId)?.name ?? ownerAgentId;

  const advancedSummary = useMemo(() => {
    const tags: string[] = [];
    if (target === "background" && modelValue) {
      const slash = modelValue.indexOf("/");
      tags.push(slash > 0 ? modelValue.slice(slash + 1) : modelValue);
    }
    if (target === "background" && teamMode) tags.push("团队模式");
    if (target === "background" && sessionPolicy === "daily") tags.push("按日复用");
    if (target === "background" && timeoutValue !== "") tags.push(timeoutValue === "0" ? "不限时" : `${timeoutValue}m 超时`);
    if (target === "background" && maxRetries > 0) tags.push(`重试 ${maxRetries} 次`);
    if (target === "background" && completionPolicy === "silent") tags.push("静默归档");
    else if (target === "background" && completionPolicy === "briefing") tags.push("最新简报");
    else if (target === "background" && completionPolicy === "review") tags.push("需验收");
    if (target === "background" && silentWhenNoChange) tags.push("无变更静默");
    if (target === "background" && reportToPersonal) tags.push("汇报总控");
    if (timing === "cron" && misfirePolicy === "catchup") tags.push("4h 补跑");
    if (timing === "cron" && timezone.trim()) tags.push(timezone.trim());
    if (target === "background" && skillName) tags.push(`/skill:${skillName}`);
    if (target === "background" && subagentName) tags.push(`子代理:${subagentName}`);
    if (tags.length > 0) return tags.join(" · ");
    return target === "session" ? "跟随系统时区 · 错过跳过" : "默认模型 · 沿用助手技能 · 全局超时";
  }, [modelValue, target, teamMode, sessionPolicy, timeoutValue, maxRetries, completionPolicy, silentWhenNoChange, reportToPersonal, timing, misfirePolicy, timezone, skillName, subagentName]);

  const sessionChoices = useMemo(() => {
    const sorted = sessions
      .filter((session) => session.agentId === ownerAgentId)
      .sort((left, right) => {
        if (left.id === activeSessionId) return -1;
        if (right.id === activeSessionId) return 1;
        return right.modifiedAt - left.modifiedAt;
      });
    const choices = sorted.map((session) => ({ id: session.id, title: session.title, modifiedAt: session.modifiedAt, agentId: session.agentId }));
    if (initial?.sessionId && !choices.some((choice) => choice.id === initial.sessionId)) {
      const initialSession = sessions.find((session) => session.id === initial.sessionId);
      choices.unshift({
        id: initial.sessionId,
        title: initial.sessionTitle ?? initialSession?.title ?? initial.sessionId,
        modifiedAt: initial.createdAt,
        agentId: initialSession?.agentId ?? ownerAgentId
      });
    }
    return choices;
  }, [sessions, activeSessionId, initial, ownerAgentId]);

  const workspaceChoices = useMemo(() => {
    const byKey = new Map<string, WorkspaceChoice>();
    const add = (path: string | undefined, kind: WorkspaceChoice["kind"], missing = false): void => {
      const trimmed = path?.trim();
      if (!trimmed) return;
      const key = workspaceKey(trimmed);
      const existing = byKey.get(key);
      if (existing) {
        if (missing) existing.missing = true;
        return;
      }
      byKey.set(key, { path: trimmed, kind, missing });
    };
    add(workspacePath, "current");
    if (!initial?.workspaceIssue) add(initial?.workspace, "initial");
    for (const recent of recentWorkspaces) add(recent.path, "recent", recent.missing);
    for (const session of sessions) add(session.workspace, "session", session.workspaceMissing);
    add(workspace, "picked");
    return [...byKey.values()];
  }, [workspacePath, initial?.workspace, initial?.workspaceIssue, recentWorkspaces, sessions, workspace]);
  const workspaceChoicePaths = workspaceChoices.map((choice) => choice.path);
  const selectedWorkspace = workspaceChoices.find((choice) => workspaceKey(choice.path) === workspaceKey(workspace));

  async function browseWorkspace(): Promise<void> {
    try {
      const path = await window.piDesktop.chooseWorkspace();
      if (path) {
        setWorkspace(path);
        setError(undefined);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "选择工作区失败");
    }
  }

  const selectedSession = sessions.find((session) => session.id === sessionId);

  function submit(): void {
    if (!name.trim()) { setError("请填写任务名称"); return; }
    if (!prompt.trim()) { setError("请填写任务提示词"); return; }

    let schedule: AutomationSchedule;
    if (timing === "cron") {
      if (!resolvedCron) { setError("请填写 cron 调度表达式"); return; }
      if (resolvedCron.split(/\s+/u).length !== 5) { setError("cron 需要 5 个字段（分 时 日 月 周），如 0 9 * * 1-5"); return; }
      schedule = { kind: "cron", cron: resolvedCron, ...(timezone.trim() ? { timezone: timezone.trim() } : {}) };
    } else if (timing === "after") {
      const unitSeconds = delayUnit === "hour" ? 3_600 : 60;
      const afterSeconds = Math.round(delayValue * unitSeconds);
      if (!Number.isFinite(afterSeconds) || afterSeconds < 1) { setError("延时必须大于 0"); return; }
      schedule = { kind: "after", afterSeconds, scheduledAt: Date.now() + afterSeconds * 1_000 };
    } else {
      const scheduledAt = new Date(atValue).getTime();
      if (!Number.isFinite(scheduledAt)) { setError("请选择有效的执行时间"); return; }
      if (scheduledAt <= Date.now()) { setError("执行时间必须晚于当前时间"); return; }
      schedule = { kind: "at", scheduledAt };
    }

    if (target === "session" && !sessionId) { setError("请选择要关联的会话"); return; }
    if (target === "background" && !workspace.trim()) { setError(initial?.workspaceIssue ? "需重新选择工作区" : "请选择后台任务执行的工作区"); return; }

    const model = modelValue ? (() => { const slash = modelValue.indexOf("/"); return slash > 0 ? { provider: modelValue.slice(0, slash), id: modelValue.slice(slash + 1) } : undefined; })() : undefined;
    const keepInitialSession = target === "session" && !selectedSession && initial?.sessionId === sessionId;
    const sessionFields = target === "session"
      ? {
          sessionId,
          ...(selectedSession?.path || keepInitialSession ? { sessionPath: selectedSession?.path ?? initial?.sessionPath } : {}),
          ...(selectedSession?.title || keepInitialSession ? { sessionTitle: selectedSession?.title ?? initial?.sessionTitle } : {}),
          ...(selectedSession?.workspace || keepInitialSession ? { workspace: selectedSession?.workspace ?? initial?.workspace } : {})
        }
      : {};
    const enabled = initial && isCompleted(initial) ? true : (initial?.enabled ?? true);
    const parsedTimeout = timeoutValue === "" ? undefined : Number(timeoutValue);

    onSubmit({
      id: initial?.id ?? "",
      name: name.trim(),
      ...(initial?.kind ? { kind: initial.kind } : { kind: "schedule" }),
      schedule,
      prompt: prompt.trim(),
      agentId: ownerAgentId,
      ...sessionFields,
      ...(target === "background" ? { workspace: workspace.trim() || undefined } : {}),
      ...(target === "background" ? { model } : {}),
      accessMode,
      ...(target === "background" && skillName.trim() ? { skillName: skillName.trim() } : {}),
      ...(target === "background" && subagentName.trim() ? { subagentName: subagentName.trim() } : {}),
      ...(target === "background" && teamMode ? { teamMode: true } : {}),
      ...(target === "background" && sessionPolicy === "daily" ? { sessionPolicy: "daily" } : {}),
      ...(target === "background" && parsedTimeout !== undefined && Number.isFinite(parsedTimeout) ? { timeoutMinutes: parsedTimeout } : {}),
      ...(target === "background" && maxRetries > 0 ? { maxRetries } : {}),
      ...(timing === "cron" && misfirePolicy === "catchup" ? { misfirePolicy: "catchup" } : {}),
      ...(target === "background" && completionPolicy ? { completionPolicy } : {}),
      ...(target === "background" && silentWhenNoChange ? { silentWhenNoChange: true } : {}),
      ...(target === "background" && reportToPersonal ? { reportToPersonal: true } : {}),
      ...(initial?.replyTo ? { replyTo: initial.replyTo } : {}),
      enabled,
      createdAt: initial?.createdAt ?? Date.now(),
      ...(initial?.lastRun ? { lastRun: initial.lastRun } : {})
    });
  }

  const isEditing = Boolean(initial?.id);
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <section className="automation-dialog" data-pane="automation-dialog" role="dialog" aria-modal="true" aria-labelledby="automation-dialog-title" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <div><ListChecks size={18} /><div><h2 id="automation-dialog-title">{isEditing ? "编辑定时规则" : "新建定时规则"}</h2><p>到点自动交由所选助手执行，默认沿用该助手已启用的全部技能与工具。</p></div></div>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭" onClick={onCancel}><X size={17} /></button>
        </header>
        <div className="automation-dialog-body">
          {isEditing ? (
            <>
              <p className="automation-hint">归属助手：<strong className="automation-owner">{ownerName}</strong>（跨助手自动调度，不要求该助手当前处于激活状态）</p>
              <label>任务名称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如: 每日项目巡检" /></label>
            </>
          ) : (
            <div className="automation-field-grid">
              <label>任务名称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如: 每日项目巡检" /></label>
              <label>执行助手
                <select value={ownerAgentId} onChange={(event) => { setOwnerAgentId(event.target.value); setSessionId(""); }}>
                  {availableAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select>
              </label>
            </div>
          )}

          <div className="automation-field-grid">
            <label>触发方式<select value={timing} onChange={(event) => setTiming(event.target.value as TimingKind)}>{TIMING_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
            {timing === "cron" ? (
              <label>调度周期<select value={preset} onChange={(event) => setPreset(event.target.value as SchedulePreset)}>{SCHEDULE_PRESETS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
            ) : timing === "after" ? (
              <label>延时时长
                <div className="automation-time-pair">
                  <input type="number" min={1} value={delayValue} aria-label="延时数值" onChange={(event) => setDelayValue(Number(event.target.value))} />
                  <select value={delayUnit} aria-label="延时单位" onChange={(event) => setDelayUnit(event.target.value as DelayUnit)}><option value="minute">分钟</option><option value="hour">小时</option></select>
                </div>
              </label>
            ) : (
              <label>执行时间<input type="datetime-local" value={atValue} onChange={(event) => setAtValue(event.target.value)} /></label>
            )}
          </div>

          {timing === "cron" ? (
            preset === "custom" ? (
              <>
                <label>调度表达式（cron）<input value={customCron} onChange={(event) => setCustomCron(event.target.value)} placeholder="0 9 * * 1-5" /></label>
                <p className="automation-hint">{CRON_HINT}</p>
              </>
            ) : (
              <div className="automation-schedule-inline">
                {preset === "hourly" && <label>第几分钟<select value={minute} onChange={(event) => setMinute(Number(event.target.value))}>{numberOptions(0, 59, " 分").map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>}
                {preset === "weekly" && <label>周几<select value={weekday} onChange={(event) => setWeekday(Number(event.target.value))}>{WEEKDAY_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>}
                {preset === "monthly" && <label>每月几号<select value={monthDay} onChange={(event) => setMonthDay(Number(event.target.value))}>{numberOptions(1, 31, " 日").map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>}
                {preset !== "hourly" && (
                  <label>执行时间
                    <div className="automation-time-pair">
                      <select value={hour} onChange={(event) => setHour(Number(event.target.value))} aria-label="小时">{numberOptions(0, 23, " 时").map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
                      <select value={minute} onChange={(event) => setMinute(Number(event.target.value))} aria-label="分钟">{numberOptions(0, 59, " 分").map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
                    </div>
                  </label>
                )}
                <p className="automation-hint">cron：<code className="automation-cron-preview">{resolvedCron}</code>{preset === "monthly" ? "（无该日期的月份跳过）" : ""}</p>
              </div>
            )
          ) : timing === "after" ? (
            <p className="automation-hint">从保存时刻起算，只触发一次；约 {formatAutomationDelay(Math.max(1, Math.round(delayValue * (delayUnit === "hour" ? 3_600 : 60))))}后。</p>
          ) : (
            <p className="automation-hint">只触发一次；必须晚于当前时间。</p>
          )}

          <label>任务提示词<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} placeholder="描述任务触发时要让助手做什么、期望产出什么结果。" /></label>

          <div className="automation-field-grid">
            <label>执行位置<select value={target} onChange={(event) => setTarget(event.target.value as "background" | "session")}><option value="background">后台会话（独立执行）</option><option value="session">关联会话（到期投递消息）</option></select></label>
            {target === "session" ? (
              <label>关联会话<select value={sessionId} onChange={(event) => setSessionId(event.target.value)}><option value="">请选择会话</option>{sessionChoices.map((choice) => { const owner = choice.agentId !== ownerAgentId ? settings.agents.find((agent) => agent.id === choice.agentId)?.name ?? choice.agentId : undefined; return <option key={choice.id} value={choice.id}>{choice.title}{choice.id === activeSessionId ? "（当前）" : ""}{owner ? ` · ${owner}` : ""}</option>; })}</select></label>
            ) : (
              <div className="automation-workspace-field">
                <label>工作区<select data-control="automation-workspace" value={workspace} title={workspace || undefined} onChange={(event) => setWorkspace(event.target.value)}>
                  {workspace === "" ? <option value="">请选择工作区</option> : null}
                  {workspaceChoices.map((choice) => (
                    <option key={workspaceKey(choice.path)} value={choice.path} title={choice.path}>{workspaceOptionLabel(choice, workspaceChoicePaths)}</option>
                  ))}
                </select></label>
                <button type="button" className="secondary-button" data-control="automation-choose-workspace" title="浏览任意文件夹作为任务工作区" onClick={() => void browseWorkspace()}>浏览…</button>
              </div>
            )}
          </div>
          {target === "background" && <p className="automation-hint automation-workspace-path">{selectedWorkspace?.missing ? `目录不存在：${workspace}——任务到点会因工作区失效被暂停，请重新选择或浏览其他文件夹。` : workspace ? `路径：${workspace}` : "后台任务需要一个工作区目录；可从列表选，也可「浏览…」挑任意文件夹。"}</p>}
          {target === "background" && initial?.workspaceIssue && <p className="automation-form-error">需重新选择工作区：{initial.workspaceIssue}</p>}

          <div className="automation-permission-block">
            {target === "background" && (
              <label>访问权限
                <select value={accessMode} onChange={(event) => setAccessMode(event.target.value as AccessMode)}>
                  {ACCESS_MODES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </label>
            )}
            <p className="automation-hint">{target === "session" ? "到期后作为普通消息投递进关联会话（沿用原会话的模型、上下文与权限）。" : "无人值守建议保持「完全访问」，受限权限遇工具确认时会等待审批。"}</p>
          </div>

          {(target === "background" || timing === "cron") && (
          <div className={`automation-advanced${advancedOpen ? " open" : ""}`}>
            <button type="button" className="automation-advanced-toggle" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((value) => !value)}>
              <SlidersHorizontal size={12} />
              <strong>高级执行选项</strong>
              <span className="automation-advanced-summary">{advancedSummary}</span>
              <ChevronDown size={13} className={advancedOpen ? "open" : ""} />
            </button>
            {advancedOpen && (
              <div className="automation-advanced-body">
                {target === "background" && (
                  <label>覆盖模型
                    <ModelSelect models={configuredModels} providers={providers} value={modelValue} placeholder={defaultModel ? `沿用助手默认（${defaultModel.id}）` : "沿用默认模型"} onChange={setModelValue} />
                  </label>
                )}

                {target === "background" && (
                  <>
                    <div className="automation-field-grid">
                      <label>会话策略
                        <select value={sessionPolicy} onChange={(event) => setSessionPolicy(event.target.value as "new" | "daily")}>
                          <option value="new">每次新建会话（默认）</option>
                          <option value="daily">按日复用专属会话（减少碎片）</option>
                        </select>
                      </label>
                      <label>超时与重试
                        <div className="automation-time-pair">
                          <select value={timeoutValue} onChange={(event) => setTimeoutValue(event.target.value)} aria-label="单次超时">
                            {TIMEOUT_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                          </select>
                          <select value={maxRetries} onChange={(event) => setMaxRetries(Number(event.target.value))} aria-label="失败重试次数">
                            <option value={0}>不重试</option>
                            <option value={1}>失败重试 1 次</option>
                            <option value={2}>失败重试 2 次</option>
                            <option value={3}>失败重试 3 次</option>
                          </select>
                        </div>
                      </label>
                    </div>
                    <label>完成后收件箱策略
                      <select aria-label="完成后收件箱策略" value={completionPolicy} onChange={(event) => setCompletionPolicy(event.target.value as "" | AutomationCompletionPolicy)}>
                        {COMPLETION_POLICIES.map((item) => <option key={item.value || "auto"} value={item.value}>{item.label}</option>)}
                      </select>
                    </label>
                    <label className="automation-checkbox-row">
                      <input type="checkbox" checked={teamMode} onChange={(event) => setTeamMode(event.target.checked)} />
                      <span><Users size={13} />开启团队模式（后台 Lead 可拉起成员或外部 CLI 并行协作与审查）</span>
                    </label>
                    <label className="automation-checkbox-row">
                      <input type="checkbox" aria-label="无变更时静默归档" checked={silentWhenNoChange} onChange={(event) => setSilentWhenNoChange(event.target.checked)} />
                      <span>无增量变更时静默归档（不标未读、不唤醒总控；适用于值守/巡检）</span>
                    </label>
                    <label className="automation-checkbox-row">
                      <input type="checkbox" aria-label="汇报到 Personal 总控" checked={reportToPersonal} onChange={(event) => setReportToPersonal(event.target.checked)} />
                      <span>跑完自动向 Personal 总控主线（及唯一 IM Bot）汇报结论</span>
                    </label>
                  </>
                )}

                {timing === "cron" && (
                  <div className="automation-field-grid">
                    <label>时区<input value={timezone} onChange={(event) => setTimezone(event.target.value)} placeholder="跟随系统（留空）" /></label>
                    <label>错过触发时
                      <select value={misfirePolicy} onChange={(event) => setMisfirePolicy(event.target.value as "skip" | "catchup")}>
                        <option value="skip">记录跳过（默认）</option>
                        <option value="catchup">4 小时内开机自动补跑（推荐用于日报/值守）</option>
                      </select>
                    </label>
                  </div>
                )}

                {target === "background" && (
                  <div className="automation-advanced-sub">
                    <p className="automation-hint">技能归属于助手：执行时默认自动使用「{ownerName}」已启用的全部技能。仅需每次固定强制触发特定 /skill 或转交子智能体时才需指定：</p>
                    <div className="automation-field-grid">
                      <label>开场触发技能（可选）
                        <select value={skillName} onChange={(event) => setSkillName(event.target.value)}>
                          <option value="">自动（沿用助手已启用的技能）</option>
                          {(() => {
                            const availableSkills = resources.allSkills ?? resources.skills;
                            return (
                              <>
                                {skillName && !availableSkills.some((skill) => skill.name === skillName) && <option value={skillName}>{skillName}（已保存）</option>}
                                {availableSkills.map((skill) => (
                                  <option key={skill.id} value={skill.name}>
                                    {skill.scope === "project" ? `${skill.name}（${skillScopeLabel(skill, workspace)}）` : skill.name}
                                  </option>
                                ))}
                              </>
                            );
                          })()}
                        </select>
                      </label>
                      <label>委派子智能体（可选）
                        <select value={subagentName} onChange={(event) => setSubagentName(event.target.value)}>
                          <option value="">直接由执行助手处理</option>
                          {subagentName && !resources.subagents.some((sub) => sub.name === subagentName || sub.id === subagentName) && <option value={subagentName}>{subagentName}（已保存）</option>}
                          {resources.subagents.map((sub) => <option key={sub.id} value={sub.name}>{sub.name}</option>)}
                        </select>
                      </label>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          {error && <p className="automation-form-error">{error}</p>}
        </div>
        <footer><button type="button" className="secondary-button" onClick={onCancel}>取消</button><button type="button" className="primary-button" onClick={submit}>{initial ? "保存" : "创建"}</button></footer>
      </section>
    </div>
  );
}

/**
 * 设置页「自动化任务」tab：只保留全局运行策略（并发上限、默认超时）与工作台直达入口。
 * 任务管理、快速派发与运行转写预览已统一收拢到全页任务工作台（AutomationCenter）。
 */
export function AutomationSettings({ workspaceConfigured, onCreateInSession, onOpenWorkbench }: AutomationSettingsProps): ReactNode {
  const automation = useDesktopStore((state) => state.automation);
  const automationRuns = useDesktopStore((state) => state.automationRuns);
  const config = useDesktopStore((state) => state.automationConfig);
  const queue = useDesktopStore((state) => state.automationQueue);

  const enabledCount = useMemo(() => automation.filter((task) => task.enabled && !task.completedAt).length, [automation]);
  const todayRunCount = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return automationRuns.filter((run) => run.startedAt >= start.getTime() && run.status !== "skipped").length;
  }, [automationRuns]);

  function saveConfig(patch: Partial<typeof config>): void {
    const next = { ...config, ...patch };
    useDesktopStore.setState({ automationConfig: next });
    void window.piDesktop.send({ type: "automation.config.save", config: patch });
  }

  return (
    <div className="automation-settings" data-pane="automation-settings">
      <header className="automation-settings-head">
        <div>
          <h3><Zap size={15} className="automation-head-icon" />自动化与任务工作台</h3>
          <p>任务派发、定时排期与运行回放已统一至全页「任务工作台」；这里配置后台调度器的全局策略。</p>
        </div>
        <div className="automation-head-actions">
          <button type="button" className="secondary-button" disabled={!workspaceConfigured} onClick={onCreateInSession}>
            <MessageSquarePlus size={15} />去会话中创建
          </button>
          {onOpenWorkbench && (
            <button type="button" className="primary-button" onClick={onOpenWorkbench}>
              <Zap size={14} />打开任务工作台<ArrowUpRight size={14} />
            </button>
          )}
        </div>
      </header>

      <div className="automation-settings-body">
        <div className="automation-policy-overview">
          <div><span>任务规则 / 派发</span><strong>{automation.length}<em>条（{enabledCount} 启用）</em></strong></div>
          <div><span>当前活跃 / 排队</span><strong>{queue.active.length}<em>运行</em> · {queue.queued.length}<em>排队</em></strong></div>
          <div><span>今日已运行</span><strong>{todayRunCount}<em>次</em></strong></div>
        </div>

        <section className="automation-policy-card">
          <header className="automation-policy-card-head">
            <Gauge size={15} />
            <div>
              <h4>后台并发执行上限</h4>
              <p>不同工作区的任务可同时运行；同一工作区与同一任务自动互斥排队，避免并行改文件冲突。</p>
            </div>
          </header>
          <div className="automation-policy-segmented" role="radiogroup" aria-label="后台最大并发数">
            {[1, 2, 3, 4, 5].map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={config.maxConcurrent === value}
                className={config.maxConcurrent === value ? "active" : ""}
                onClick={() => saveConfig({ maxConcurrent: value })}
              >{value} 路{value === 2 ? "（推荐）" : ""}</button>
            ))}
          </div>
        </section>

        <section className="automation-policy-card">
          <header className="automation-policy-card-head">
            <Clock size={15} />
            <div>
              <h4>默认单次运行超时</h4>
              <p>无人值守任务超过上限将自动中止并释放并发槽位；可在单个任务内覆盖。</p>
            </div>
          </header>
          <select
            className="automation-policy-select"
            aria-label="默认单次运行超时"
            value={config.defaultTimeoutMinutes}
            onChange={(event) => saveConfig({ defaultTimeoutMinutes: Number(event.target.value) })}
          >
            {GLOBAL_TIMEOUT_OPTIONS.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </select>
        </section>

        <section className="automation-policy-card muted">
          <header className="automation-policy-card-head">
            <ShieldCheck size={15} />
            <div>
              <h4>主页可见性与通知口径</h4>
              <p>正在后台执行的任务会自动出现在侧栏顶部「运行中」（带 ⚡ 标），点击可随时围观或接管；历史流水统一收纳在工作台内就地回放，不占工作区话题列表。成功静默，仅失败或中止时提示。</p>
            </div>
          </header>
          <div className="automation-policy-chips">
            <span><Cpu size={12} />跨角色自动调度</span>
            <span><Users size={12} />支持后台团队模式</span>
            <span><Zap size={12} />按日复用专属会话</span>
          </div>
        </section>
      </div>
    </div>
  );
}
