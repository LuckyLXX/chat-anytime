import { Check, Folder, FolderPlus, Layers, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { AccessMode, AgentProfile, WorkspaceGroup, WorkspaceGroupDraft } from "../../../shared/protocol";
import { PERSONAL_BUILTIN_AGENT_ID } from "../../../shared/personal";
import { normalizeWorkspaceGroupPathKey } from "../../../shared/workspace-groups";
import { useOverlayLayer } from "../lib/overlay-layers";
import { workspaceDisplayLabel } from "../lib/session-groups";

export interface WorkspaceGroupModalProps {
  /** 传 group 为编辑已有分组；省略为新建分组。 */
  group?: WorkspaceGroup;
  /** 新建分组时可选预选的工作区路径（例如从某工作区右键「新建分组并移入」）。 */
  initialWorkspaces?: string[];
  allGroups: readonly WorkspaceGroup[];
  knownWorkspaces: readonly string[];
  agents: readonly AgentProfile[];
  onClose(): void;
}

const ACCESS_MODE_OPTIONS: ReadonlyArray<{ value: "" | AccessMode; label: string }> = [
  { value: "", label: "继承总控默认权限上限" },
  { value: "read-only", label: "只读（read-only）" },
  { value: "ask", label: "每次询问（ask）" },
  { value: "workspace", label: "工作区（workspace）" },
  { value: "full", label: "完全访问（full）" }
];

export function WorkspaceGroupModal({
  group,
  initialWorkspaces,
  allGroups,
  knownWorkspaces,
  agents,
  onClose
}: WorkspaceGroupModalProps): ReactNode {
  // 全屏弹层登记：确保内置浏览器原生 WebContentsView 退避，不遮挡弹窗。
  useOverlayLayer(true);

  const [name, setName] = useState(group?.name ?? "");
  const [aliasesText, setAliasesText] = useState((group?.aliases ?? []).join(", "));
  const [note, setNote] = useState(group?.note ?? "");
  const [selectedWorkspaces, setSelectedWorkspaces] = useState<string[]>(() => {
    const seed = group ? group.workspaces : (initialWorkspaces ?? []);
    return [...seed];
  });
  const [defaultAgentId, setDefaultAgentId] = useState(group?.defaultAgentId ?? "");
  const [accessMode, setAccessMode] = useState<"" | AccessMode>(group?.accessMode ?? "");
  const [worktreeIsolation, setWorktreeIsolation] = useState(group?.worktreeIsolation === true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !busy) {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onClose]);

  const ownerByPathKey = useMemo(() => {
    const map = new Map<string, WorkspaceGroup>();
    for (const item of allGroups) {
      if (item.id === group?.id) continue;
      for (const ws of item.workspaces) {
        map.set(normalizeWorkspaceGroupPathKey(ws), item);
      }
    }
    return map;
  }, [allGroups, group?.id]);

  const candidateWorkspaces = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const add = (raw: string): void => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const key = normalizeWorkspaceGroupPathKey(trimmed);
      if (seen.has(key)) return;
      seen.add(key);
      list.push(trimmed);
    };
    for (const ws of selectedWorkspaces) add(ws);
    for (const ws of knownWorkspaces) add(ws);
    return list;
  }, [selectedWorkspaces, knownWorkspaces]);

  const selectedKeys = useMemo(
    () => new Set(selectedWorkspaces.map((ws) => normalizeWorkspaceGroupPathKey(ws))),
    [selectedWorkspaces]
  );

  const availableAgents = useMemo(
    () => agents.filter((agent) => !agent.archived && agent.id !== PERSONAL_BUILTIN_AGENT_ID),
    [agents]
  );

  function toggleWorkspace(path: string): void {
    const key = normalizeWorkspaceGroupPathKey(path);
    setSelectedWorkspaces((current) =>
      current.some((ws) => normalizeWorkspaceGroupPathKey(ws) === key)
        ? current.filter((ws) => normalizeWorkspaceGroupPathKey(ws) !== key)
        : [...current, path]
    );
  }

  async function addFolder(): Promise<void> {
    try {
      const picked = await window.piDesktop.chooseWorkspace();
      if (!picked?.trim()) return;
      const key = normalizeWorkspaceGroupPathKey(picked);
      setSelectedWorkspaces((current) =>
        current.some((ws) => normalizeWorkspaceGroupPathKey(ws) === key) ? current : [...current, picked]
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "选择目录失败");
    }
  }

  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError("请填写分组名称");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const draft: WorkspaceGroupDraft = {
        ...(group ? { id: group.id } : {}),
        name: cleanName,
        aliases: aliasesText,
        ...(note.trim() ? { note: note.trim() } : {}),
        workspaces: selectedWorkspaces,
        ...(defaultAgentId ? { defaultAgentId } : {}),
        ...(accessMode ? { accessMode } : {}),
        ...(worktreeIsolation ? { worktreeIsolation: true } : {})
      };
      await window.piDesktop.send({ type: "workspace.group.save", group: draft });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存工作区分组失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(): Promise<void> {
    if (!group) return;
    setBusy(true);
    setError(undefined);
    try {
      await window.piDesktop.send({ type: "workspace.group.delete", groupId: group.id });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "解散分组失败");
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modal-backdrop workspace-group-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div
        className="workspace-group-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={group ? `编辑分组：${group.name}` : "新建工作区分组"}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="workspace-group-dialog-head">
          <div className="workspace-group-dialog-title">
            <Layers size={18} />
            <div>
              <h2>{group ? `编辑分组「${group.name}」` : "新建工作区分组"}</h2>
              <p>同组工作区共享分组记忆、Skills / 命令 / 子智能体 / 钩子 / MCP 与工作区读写边界，支持新建分组级会话与总控按组派发。</p>
            </div>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" disabled={busy} onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <form className="workspace-group-form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="workspace-group-form-body">
            <div className="workspace-group-row-2">
              <label className="workspace-group-field">
                <span>分组名称 *</span>
                <input
                  value={name}
                  placeholder="例如：A 系统 / 核心交易"
                  maxLength={64}
                  autoFocus
                  disabled={busy}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="workspace-group-field">
                <span>别名与关键词（总控识别用）</span>
                <input
                  value={aliasesText}
                  placeholder="逗号分隔，例如：A系统, sys-a, 交易链路"
                  disabled={busy}
                  onChange={(event) => setAliasesText(event.target.value)}
                />
              </label>
            </div>

            <label className="workspace-group-field">
              <span>系统架构说明与公共约定</span>
              <textarea
                rows={2}
                value={note}
                placeholder="例如：微服务均基于 Spring Boot 3，网关统一校验 X-Tenant-Id，改订单接口需同步检查 gateway 与 bff-web"
                disabled={busy}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>

            <div className="workspace-group-field">
              <div className="workspace-group-members-head">
                <span>成员工作区（已选 {selectedWorkspaces.length} 个）</span>
                <button type="button" className="secondary-button compact-button" disabled={busy} onClick={() => void addFolder()}>
                  <FolderPlus size={13} />选择文件夹添加
                </button>
              </div>
              <div className="workspace-group-members-list">
                {candidateWorkspaces.length === 0 ? (
                  <p className="workspace-group-members-empty">暂无可选工作区，点击右上角「选择文件夹添加」拉入微服务工程目录。</p>
                ) : (
                  candidateWorkspaces.map((ws) => {
                    const key = normalizeWorkspaceGroupPathKey(ws);
                    const checked = selectedKeys.has(key);
                    const otherOwner = ownerByPathKey.get(key);
                    const label = workspaceDisplayLabel(ws, candidateWorkspaces);
                    return (
                      <label
                        key={key}
                        className={`workspace-group-member-item${checked ? " checked" : ""}`}
                        title={ws}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          onChange={() => toggleWorkspace(ws)}
                        />
                        <span className="workspace-group-member-check" aria-hidden="true">
                          {checked ? <Check size={12} /> : null}
                        </span>
                        <Folder size={14} className="workspace-group-member-icon" />
                        <span className="workspace-group-member-copy">
                          <strong>{label}</strong>
                          <small>{ws}</small>
                        </span>
                        {otherOwner ? (
                          <em className="workspace-group-member-owner" title={`当前属于「${otherOwner.name}」，勾选保存后将自动迁入本组`}>
                            {checked ? `将从「${otherOwner.name}」迁入` : `属于「${otherOwner.name}」`}
                          </em>
                        ) : null}
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            <fieldset className="workspace-group-dispatch-box">
              <legend>个人总控派发默认策略（可选，单仓路由优先覆盖）</legend>
              <div className="workspace-group-row-2">
                <label className="workspace-group-field">
                  <span>默认执行助手</span>
                  <select value={defaultAgentId} disabled={busy} onChange={(event) => setDefaultAgentId(event.target.value)}>
                    <option value="">由总控按能力自动匹配</option>
                    {availableAgents.map((agent) => (
                      <option key={agent.id} value={agent.id}>{agent.name}</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-group-field">
                  <span>后台派发权限上限</span>
                  <select value={accessMode} disabled={busy} onChange={(event) => setAccessMode(event.target.value as "" | AccessMode)}>
                    {ACCESS_MODE_OPTIONS.map((opt) => (
                      <option key={opt.value || "inherit"} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="workspace-group-checkbox">
                <input
                  type="checkbox"
                  checked={worktreeIsolation}
                  disabled={busy}
                  onChange={(event) => setWorktreeIsolation(event.target.checked)}
                />
                <span>同仓库并行写任务默认启用 Git Worktree 隔离</span>
              </label>
            </fieldset>

            {error ? <p className="form-error">{error}</p> : null}

            {group && confirmDelete ? (
              <div className="workspace-group-delete-confirm" role="alert">
                <span>确认解散分组「{group.name}」？本地代码目录、各单仓会话与单仓记忆均保留不受影响。</span>
                <div>
                  <button type="button" className="secondary-button compact-button" disabled={busy} onClick={() => setConfirmDelete(false)}>取消</button>
                  <button type="button" className="danger-button compact-button" disabled={busy} onClick={() => void handleDelete()}>确认解散</button>
                </div>
              </div>
            ) : null}
          </div>

          <footer className="workspace-group-dialog-foot">
            <div>
              {group && !confirmDelete ? (
                <button
                  type="button"
                  className="secondary-button danger-text-button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={14} />解散分组
                </button>
              ) : null}
            </div>
            <div className="workspace-group-foot-actions">
              <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>取消</button>
              <button type="submit" className="primary-button" disabled={busy || !name.trim()}>
                {busy ? "保存中…" : group ? "保存分组" : "创建分组"}
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>,
    document.body
  );
}
