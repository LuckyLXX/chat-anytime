// 「派发任务单」弹窗：支持一键套用常用任务模板、单/多工作区批量派发、选定执行助手（自动沿用其全部技能）、覆盖模型与团队模式。
// 取代原先工作台顶部像聊天框的自由输入条，让「主对话框（同步聊天）」与「任务工作台（异步工单交付）」边界分明。

import { Bot, Check, Compass, Folder, Plus, Send, Sparkles, Users, X, Zap } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { AutomationDispatchInput, DesktopSettings, ModelOption, PersonalDispatchRoute, ProviderOption } from "../../shared/protocol";
import { effectivePersonalWorkerAccessMode, findPersonalRouteByWorkspace } from "../../shared/personal";
import { selectableCatalogModels } from "./lib/model-list";
import { workspaceDisplayLabel, workspaceKey } from "./lib/session-groups";
import { ModelSelect } from "./components/ModelSelect";
import { useDesktopStore } from "./store";

export interface AutomationDispatchDialogProps {
  models: ModelOption[];
  providers: ProviderOption[];
  settings: DesktopSettings;
  workspacePath?: string;
  activeAgentId: string;
  onDispatch(inputs: AutomationDispatchInput[]): void;
  onCancel(): void;
}

interface DispatchPreset {
  id: string;
  title: string;
  desc: string;
  prompt: string;
  teamMode?: boolean;
}

const DISPATCH_PRESETS: DispatchPreset[] = [
  {
    id: "health-check",
    title: "仓库健康巡检",
    desc: "查未提交改动、类型检查与测试",
    prompt: "巡检当前工作区：检查 git status、未解决的明显问题，运行类型检查与核心测试，输出一份简明的健康报告与待办建议。"
  },
  {
    id: "code-review",
    title: "代码审查与回归",
    desc: "团队模式审查近期提交并补测试",
    prompt: "审查最近几次提交的改动风险，排查边界缺陷与性能退化，运行回归测试并汇总需要关注的问题。",
    teamMode: true
  },
  {
    id: "dep-audit",
    title: "依赖与风险扫描",
    desc: "盘点过时或高危依赖（只出报告）",
    prompt: "检查项目依赖清单中的安全告警与明显滞后版本，按风险高低分级整理升级建议（不直接改动锁文件）。"
  },
  {
    id: "weekly-summary",
    title: "近 7 天进展周报",
    desc: "按提交记录汇总进展与下周建议",
    prompt: "梳理最近 7 天的 git 提交记录与重要变更，输出结构化周报摘要（已完成 / 风险项 / 下一步建议）。"
  }
];

function deriveTitle(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/u)[0]?.trim() ?? "";
  const clean = firstLine.replace(/^[#*\-\s]+/u, "").trim();
  if (!clean) return "后台任务单";
  return clean.length > 26 ? `${clean.slice(0, 26)}…` : clean;
}

export function AutomationDispatchDialog({
  models,
  providers,
  settings,
  workspacePath,
  activeAgentId,
  onDispatch,
  onCancel
}: AutomationDispatchDialogProps): ReactNode {
  const recentWorkspaces = useDesktopStore((state) => state.snapshot.recentWorkspaces);
  const sessions = useDesktopStore((state) => state.snapshot.sessions);
  const availableAgents = useMemo(() => settings.agents.filter((agent) => !agent.archived), [settings.agents]);
  const configuredModels = useMemo(() => selectableCatalogModels(models).filter((model) => model.configured), [models]);
  const personalRoutes = useMemo(() => settings.personal?.routes ?? [], [settings.personal?.routes]);

  const [extraWorkspaces, setExtraWorkspaces] = useState<string[]>([]);

  const workspaceChoices = useMemo(() => {
    const map = new Map<string, string>();
    const add = (path: string | undefined): void => {
      const trimmed = path?.trim();
      if (!trimmed) return;
      const key = workspaceKey(trimmed);
      if (!map.has(key)) map.set(key, trimmed);
    };
    for (const route of personalRoutes) add(route.workspace);
    add(workspacePath);
    for (const item of extraWorkspaces) add(item);
    for (const item of recentWorkspaces) if (!item.missing) add(item.path);
    for (const item of sessions) if (!item.workspaceMissing) add(item.workspace);
    return [...map.values()];
  }, [personalRoutes, workspacePath, extraWorkspaces, recentWorkspaces, sessions]);

  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [activePresetId, setActivePresetId] = useState<string>();
  const [selectedWorkspaces, setSelectedWorkspaces] = useState<string[]>(() => {
    const initial = workspacePath?.trim() || workspaceChoices[0];
    return initial ? [initial] : [];
  });
  const [agentId, setAgentId] = useState(() =>
    availableAgents.some((agent) => agent.id === activeAgentId) ? activeAgentId : availableAgents[0]?.id ?? activeAgentId
  );
  const [modelValue, setModelValue] = useState("");
  const [teamMode, setTeamMode] = useState(false);
  const [error, setError] = useState<string>();

  const selectedAgent = settings.agents.find((agent) => agent.id === agentId);
  const fallbackModel = selectedAgent?.defaultModel ?? settings.model;

  function applyPreset(preset: DispatchPreset): void {
    setActivePresetId(preset.id);
    setTitle(preset.title);
    setPrompt(preset.prompt);
    setTeamMode(preset.teamMode === true);
    setError(undefined);
  }

  function toggleWorkspace(path: string): void {
    const key = workspaceKey(path);
    setSelectedWorkspaces((current) => {
      const exists = current.some((item) => workspaceKey(item) === key);
      if (exists) return current.filter((item) => workspaceKey(item) !== key);
      return [...current, path];
    });
    setError(undefined);
  }

  function applyPersonalRoute(route: PersonalDispatchRoute): void {
    const key = workspaceKey(route.workspace);
    const alreadySelected = selectedWorkspaces.some((item) => workspaceKey(item) === key);
    if (alreadySelected) {
      setSelectedWorkspaces((current) => current.filter((item) => workspaceKey(item) !== key));
    } else {
      setSelectedWorkspaces((current) => [...current, route.workspace]);
      if (route.agentId && availableAgents.some((agent) => agent.id === route.agentId)) {
        setAgentId(route.agentId);
      }
    }
    setError(undefined);
  }

  async function addWorkspace(): Promise<void> {
    try {
      const picked = await window.piDesktop.chooseWorkspace();
      if (!picked) return;
      const key = workspaceKey(picked);
      setExtraWorkspaces((current) => (current.some((item) => workspaceKey(item) === key) ? current : [picked, ...current]));
      setSelectedWorkspaces((current) => (current.some((item) => workspaceKey(item) === key) ? current : [...current, picked]));
      setError(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "选择工作区失败");
    }
  }

  function submit(): void {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      setError("请填写任务目标与交付要求");
      return;
    }
    if (selectedWorkspaces.length === 0) {
      setError("请至少选择一个目标工作区");
      return;
    }
    const model = modelValue
      ? (() => {
          const slash = modelValue.indexOf("/");
          return slash > 0 ? { provider: modelValue.slice(0, slash), id: modelValue.slice(slash + 1) } : undefined;
        })()
      : undefined;
    const baseName = title.trim() || deriveTitle(trimmedPrompt);
    const personalEnabled = settings.personal?.enabled === true;
    const defaultPersonalAccess = personalEnabled ? effectivePersonalWorkerAccessMode(settings.personal) : "full";
    const inputs: AutomationDispatchInput[] = selectedWorkspaces.map((workspace) => {
      const route = findPersonalRouteByWorkspace(personalRoutes, workspace);
      const effectiveAgentId = (selectedWorkspaces.length > 1 && route?.agentId && availableAgents.some((agent) => agent.id === route.agentId))
        ? route.agentId
        : agentId;
      return {
        name: baseName,
        prompt: trimmedPrompt,
        agentId: effectiveAgentId,
        workspace,
        ...(model ? { model } : {}),
        ...(teamMode ? { teamMode: true } : {}),
        accessMode: route?.accessMode ?? defaultPersonalAccess
      };
    });
    onDispatch(inputs);
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <section className="automation-dialog dispatch-dialog" data-pane="automation-dialog" role="dialog" aria-modal="true" aria-labelledby="dispatch-dialog-title" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <div>
            <Zap size={18} />
            <div>
              <h2 id="dispatch-dialog-title">派发后台任务单</h2>
              <p>异步交给后台助手执行，不同工作区自动并发、同工作区串行防冲突，完成后统一汇入工作台收件箱。</p>
            </div>
          </div>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭" onClick={onCancel}><X size={17} /></button>
        </header>

        <div className="automation-dialog-body">
          <div className="dispatch-presets-block">
            <span className="dispatch-section-label"><Sparkles size={11} />常用任务模板（可选，点击一键填入）</span>
            <div className="dispatch-presets-grid">
              {DISPATCH_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`dispatch-preset-card${activePresetId === preset.id ? " active" : ""}`}
                  onClick={() => applyPreset(preset)}
                >
                  <strong>{preset.title}{preset.teamMode ? <em>团队</em> : null}</strong>
                  <span>{preset.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <label>
            任务目标与交付要求
            <textarea
              value={prompt}
              rows={3}
              placeholder="描述希望后台助手完成什么工作、交付什么结果（例如：排查构建警告并跑通全部测试）。"
              onChange={(event) => { setPrompt(event.target.value); setActivePresetId(undefined); setError(undefined); }}
            />
          </label>

          <label>
            任务标题（可选，留空自动提炼）
            <input
              value={title}
              placeholder="例如：仓库健康巡检"
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          {personalRoutes.length > 0 && (
            <div className="dispatch-workspaces-block">
              <div className="dispatch-workspaces-head">
                <span className="dispatch-section-label"><Compass size={11} />Personal 项目路由（点选自动匹配助手与工作区权限）</span>
              </div>
              <div className="dispatch-workspace-chips">
                {personalRoutes.map((route) => {
                  const checked = selectedWorkspaces.some((item) => workspaceKey(item) === workspaceKey(route.workspace));
                  const routeAgent = route.agentId ? availableAgents.find((a) => a.id === route.agentId)?.name : undefined;
                  return (
                    <button
                      key={route.id}
                      type="button"
                      className={`dispatch-ws-chip route${checked ? " selected" : ""}`}
                      aria-pressed={checked}
                      title={`${route.name} → ${route.workspace}${routeAgent ? `（默认助手：${routeAgent}）` : ""}`}
                      onClick={() => applyPersonalRoute(route)}
                    >
                      <span className="dispatch-ws-check">{checked ? <Check size={10} /> : null}</span>
                      <span>{route.name}</span>
                      {routeAgent && <em>{routeAgent}</em>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="dispatch-workspaces-block">
            <div className="dispatch-workspaces-head">
              <span className="dispatch-section-label"><Folder size={11} />目标工作区（可多选，一键批量并发派发）</span>
              <span className="automation-hint">已选 {selectedWorkspaces.length} 个</span>
            </div>
            <div className="dispatch-workspace-chips">
              {workspaceChoices.map((path) => {
                const checked = selectedWorkspaces.some((item) => workspaceKey(item) === workspaceKey(path));
                return (
                  <button
                    key={workspaceKey(path)}
                    type="button"
                    className={`dispatch-ws-chip${checked ? " selected" : ""}`}
                    aria-pressed={checked}
                    title={path}
                    onClick={() => toggleWorkspace(path)}
                  >
                    <span className="dispatch-ws-check">{checked ? <Check size={10} /> : null}</span>
                    <span>{workspaceDisplayLabel(path, workspaceChoices)}</span>
                  </button>
                );
              })}
              <button type="button" className="dispatch-ws-add" onClick={() => void addWorkspace()}>
                <Plus size={11} />添加工作区
              </button>
            </div>
            {selectedWorkspaces.length > 1 && (
              <p className="automation-hint">将同时生成 {selectedWorkspaces.length} 张任务单并按全局并发上限自动调度，完成后分别在工作台收件箱汇总改动文件与结果。</p>
            )}
          </div>

          <div className="automation-field-grid">
            <label>
              执行助手
              <select aria-label="执行助手" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
                {availableAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
              </select>
            </label>
            <label>
              覆盖模型
              <ModelSelect
                models={configuredModels}
                providers={providers}
                value={modelValue}
                placeholder={fallbackModel ? `沿用助手默认（${fallbackModel.id}）` : "沿用默认模型"}
                onChange={setModelValue}
              />
            </label>
          </div>
          <p className="automation-hint"><Bot size={11} className="dispatch-inline-icon" />将自动沿用「{selectedAgent?.name ?? agentId}」已启用的全部技能与工具，默认完全访问并受全局超时保护。</p>

          <label className="automation-checkbox-row">
            <input type="checkbox" checked={teamMode} onChange={(event) => setTeamMode(event.target.checked)} />
            <span><Users size={13} />开启团队模式（后台 Lead 可拉起成员或外部 CLI 并行协作与审查）</span>
          </label>

          {error && <p className="automation-form-error">{error}</p>}
        </div>

        <footer>
          <button type="button" className="secondary-button" onClick={onCancel}>取消</button>
          <button
            type="button"
            className="primary-button dispatch-submit-btn"
            data-action="dispatch-submit"
            disabled={!prompt.trim() || selectedWorkspaces.length === 0}
            onClick={submit}
          >
            <Send size={12} />
            {selectedWorkspaces.length > 1 ? `批量派发到 ${selectedWorkspaces.length} 个工作区` : "立即派发任务单"}
          </button>
        </footer>
      </section>
    </div>
  );
}
