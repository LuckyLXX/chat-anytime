import { LayoutGrid, Plus, Search } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import {
  MEMORY_BODY_MAX_CHARS,
  MEMORY_EVIDENCE_MAX_CHARS,
  MEMORY_TITLE_MAX_CHARS,
  type MemoryEntry,
  type MemoryKind,
  type MemoryLibrary
} from "../../shared/memory";
import {
  MEMORY_KIND_LABEL,
  MEMORY_KINDS,
  compareMemoryEntries,
  formatMemoryChars,
  parseMemoryListInput,
  type MemoryKindFilter
} from "./lib/memory-format";
import { MemoryCard } from "./components/MemoryCard";
import { findGroupForWorkspace } from "../../shared/workspace-groups";
import { useDesktopStore } from "./store";

export { formatMemoryChars } from "./lib/memory-format";

interface QuickDraft {
  kind: MemoryKind;
  title: string;
  body: string;
  evidence: string;
  rejected: string;
  anchors: string;
  keywords: string;
  pinned: boolean;
  library: MemoryLibrary;
}

function createEmptyDraft(defaultLibrary: MemoryLibrary): QuickDraft {
  return {
    kind: "decision",
    title: "",
    body: "",
    evidence: "用户手动记录",
    rejected: "",
    anchors: "",
    keywords: "",
    pinned: false,
    library: defaultLibrary
  };
}

/**
 * 记忆页内容（由 PanelDock 的 tab 承载，v5 原子记忆版）。
 * 保留主题钩子：`data-pane="memory-panel"` / `data-control="memory-layer-filter"` / `data-control="memory-center-open"`。
 */
export function MemoryPanelContent({ onSelectEntry, onOpenCenter }: {
  onSelectEntry(entry: MemoryEntry): void;
  onOpenCenter?: () => void;
}): ReactNode {
  const memory = useDesktopStore((state) => state.memory);
  const workspace = useDesktopStore((state) => state.snapshot.workspace);
  const workspaceGroups = useDesktopStore((state) => state.snapshot.workspaceGroups);
  const activeAgentId = useDesktopStore((state) => state.snapshot.agentId);
  const settings = useDesktopStore((state) => state.settings);
  const memoryEnabled = settings.memory?.enabled !== false;
  const activeGroupMatch = useMemo(() => findGroupForWorkspace(workspaceGroups, workspace), [workspaceGroups, workspace]);
  const defaultLibrary: MemoryLibrary = activeGroupMatch?.isGroupHome ? "group" : workspace ? "project" : "agent";

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<QuickDraft>(() => createEmptyDraft(defaultLibrary));
  const [filter, setFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<MemoryKindFilter>("all");
  const [showArchived, setShowArchived] = useState(false);

  async function run(command: Parameters<typeof window.piDesktop.send>[0]): Promise<boolean> {
    setBusy(true);
    setError(undefined);
    try {
      await window.piDesktop.send(command);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "记忆操作失败");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function toggleEnabled(): void {
    const next = !memoryEnabled;
    useDesktopStore.setState({ settings: { ...settings, memory: { enabled: next } } });
    void run({ type: "memory.save", memory: { enabled: next } });
  }

  function togglePin(entry: MemoryEntry): void {
    void run({
      type: "memory.update",
      id: entry.id,
      pinned: !entry.pinned,
      library: entry.library,
      ...(entry.workspace ? { workspace: entry.workspace } : {}),
      ...(entry.groupId ? { groupId: entry.groupId } : {}),
      ...(entry.agentId ? { agentId: entry.agentId } : {})
    });
  }

  function toggleArchive(entry: MemoryEntry): void {
    void run({
      type: "memory.update",
      id: entry.id,
      status: entry.status === "archived" ? "active" : "archived",
      library: entry.library,
      ...(entry.workspace ? { workspace: entry.workspace } : {}),
      ...(entry.groupId ? { groupId: entry.groupId } : {}),
      ...(entry.agentId ? { agentId: entry.agentId } : {})
    });
  }

  async function removeEntry(entry: MemoryEntry): Promise<void> {
    const done = await run({
      type: "memory.delete",
      id: entry.id,
      permanent: true,
      library: entry.library,
      ...(entry.workspace ? { workspace: entry.workspace } : {}),
      ...(entry.groupId ? { groupId: entry.groupId } : {}),
      ...(entry.agentId ? { agentId: entry.agentId } : {})
    });
    if (done) setConfirmDeleteId(undefined);
  }

  async function createEntry(): Promise<void> {
    const done = await run({
      type: "memory.create",
      kind: draft.kind,
      title: draft.title,
      body: draft.body,
      evidence: draft.evidence,
      ...(draft.rejected.trim() ? { rejected: draft.rejected } : {}),
      ...(draft.anchors.trim() ? { anchors: parseMemoryListInput(draft.anchors) } : {}),
      ...(draft.keywords.trim() ? { keywords: parseMemoryListInput(draft.keywords) } : {}),
      pinned: draft.pinned,
      library: draft.library,
      ...(draft.library === "project" && workspace && !activeGroupMatch?.isGroupHome ? { workspace } : {}),
      ...(draft.library === "group" && activeGroupMatch ? { groupId: activeGroupMatch.group.id } : {})
    });
    if (done) {
      setCreating(false);
      setDraft(createEmptyDraft(defaultLibrary));
    }
  }

  const needle = filter.trim().toLowerCase();
  const activeCount = useMemo(() => memory.filter((item) => item.status === "active").length, [memory]);
  const totalChars = useMemo(() => memory.filter((item) => item.status === "active").reduce((sum, item) => sum + item.title.length + item.body.length, 0), [memory]);

  const entries = useMemo(() => {
    const matched = memory.filter((entry) => {
      if (!showArchived && entry.status !== "active") return false;
      if (kindFilter !== "all" && entry.kind !== kindFilter) return false;
      if (!needle) return true;
      return entry.title.toLowerCase().includes(needle)
        || entry.body.toLowerCase().includes(needle)
        || entry.id.toLowerCase().includes(needle)
        || entry.keywords.some((item) => item.toLowerCase().includes(needle))
        || entry.anchors.some((item) => item.toLowerCase().includes(needle));
    });
    return [...matched].sort(compareMemoryEntries);
  }, [memory, showArchived, kindFilter, needle]);

  const countsByKind = useMemo(() => {
    const counts: Record<MemoryKind, number> = { preference: 0, decision: 0, pitfall: 0, fact: 0, workflow: 0 };
    for (const item of memory) {
      if (!showArchived && item.status !== "active") continue;
      counts[item.kind] += 1;
    }
    return counts;
  }, [memory, showArchived]);

  return (
    <div className="memory-panel" data-pane="memory-panel">
      <div className="memory-panel-toolbar">
        <small>{activeCount} 条活跃 · {formatMemoryChars(totalChars)} · {settings.agents.find((agent) => agent.id === activeAgentId)?.name ?? "当前助手"}</small>
        <label className="memory-panel-enabled" title="停用后不注入索引快照、memory_* 工具拒绝执行；面板编辑仍可用">
          <input type="checkbox" checked={memoryEnabled} onChange={toggleEnabled} />
          <span>启用</span>
        </label>
      </div>
      <div className="memory-panel-filter">
        <Search size={12} />
        <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="筛选标题、正文、锚点或 ID…" aria-label="筛选记忆条目" />
        {needle && <span className="memory-panel-match">{entries.length} / {memory.length}</span>}
      </div>
      <div className="memory-panel-layers" role="group" aria-label="按类型筛选">
        <button type="button" className={kindFilter === "all" ? "active" : ""} data-control="memory-layer-filter" onClick={() => setKindFilter("all")}>全部</button>
        {MEMORY_KINDS.map((kind) => (
          <button key={kind} type="button" className={kindFilter === kind ? "active" : ""} data-control="memory-layer-filter" onClick={() => setKindFilter(kind)}>
            {MEMORY_KIND_LABEL[kind]} {countsByKind[kind]}
          </button>
        ))}
        <button type="button" className={showArchived ? "active" : ""} onClick={() => setShowArchived(!showArchived)} title="显示已归档与被取代的历史记忆">含归档</button>
      </div>
      {!memoryEnabled && <p className="memory-panel-notice">记忆已停用：不注入索引，memory_* 工具将拒绝执行。此处的人工编辑仍会保存，重新启用后生效。</p>}
      {error && <p className="task-panel-error">{error}</p>}
      <div className="memory-panel-list">
        {memory.length === 0 && !creating && (
          <p className="task-panel-empty">暂无长期记忆。对话中说“记住 …”由助手按门禁写入，或点下方“新建记忆”手动添加。</p>
        )}
        {memory.length > 0 && entries.length === 0 && !creating && (
          <p className="task-panel-empty">没有匹配当前筛选的记忆条目。</p>
        )}
        {entries.map((entry) => (
          <MemoryCard
            key={`${entry.library}:${entry.id}`}
            entry={entry}
            onSelect={onSelectEntry}
            onTogglePin={togglePin}
            onToggleArchive={toggleArchive}
            onDelete={(item) => setConfirmDeleteId(confirmDeleteId === item.id ? undefined : item.id)}
          />
        ))}
        {confirmDeleteId && (() => {
          const target = memory.find((item) => item.id === confirmDeleteId);
          if (!target) return null;
          return (
            <div className="memory-panel-confirm" role="alert">
              <span>永久删除「{target.title}」？不可恢复。</span>
              <button type="button" className="danger" disabled={busy} onClick={() => void removeEntry(target)}>确认删除</button>
              <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(undefined)}>取消</button>
            </div>
          );
        })()}
        {creating && (
          <section className="memory-topic-editor creating">
            <h4>新建原子记忆</h4>
            <label>
              <span>类型</span>
              <select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as MemoryKind })}>
                {MEMORY_KINDS.map((kind) => <option key={kind} value={kind}>{MEMORY_KIND_LABEL[kind]}</option>)}
              </select>
            </label>
            <label>
              <span>一句话结论（≤{MEMORY_TITLE_MAX_CHARS} 字）</span>
              <input value={draft.title} maxLength={MEMORY_TITLE_MAX_CHARS} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="如：模型下拉统一复用 ModelSelect" />
            </label>
            <label>
              <span>核心细节（≤{MEMORY_BODY_MAX_CHARS} 字，当前 {draft.body.length}）</span>
              <textarea value={draft.body} rows={4} onChange={(event) => setDraft({ ...draft, body: event.target.value })} placeholder="只写读代码看不出来的边界、数值或口径" />
            </label>
            <label>
              <span>来源依据（必填，≤{MEMORY_EVIDENCE_MAX_CHARS} 字）</span>
              <input value={draft.evidence} maxLength={MEMORY_EVIDENCE_MAX_CHARS} onChange={(event) => setDraft({ ...draft, evidence: event.target.value })} placeholder="如：用户 2026-11-29 明确确认 / 真机实测" />
            </label>
            <label>
              <span>关联代码锚点（可选，逗号分隔）</span>
              <input value={draft.anchors} onChange={(event) => setDraft({ ...draft, anchors: event.target.value })} placeholder="如：src/main/memory-store.ts" />
            </label>
            <div className="memory-panel-check-row">
              <label className="memory-panel-check">
                <input type="checkbox" checked={draft.pinned} onChange={(event) => setDraft({ ...draft, pinned: event.target.checked })} />
                <span>置顶常驻</span>
              </label>
              {activeGroupMatch ? (
                <label className="memory-panel-check">
                  <span>写入库</span>
                  <select value={draft.library} onChange={(event) => setDraft({ ...draft, library: event.target.value as MemoryLibrary })}>
                    {!activeGroupMatch.isGroupHome && <option value="project">本项目库（单工作区）</option>}
                    <option value="group">分组库（{activeGroupMatch.group.name} · 全组共享）</option>
                    <option value="agent">助手库（个人偏好）</option>
                  </select>
                </label>
              ) : workspace ? (
                <label className="memory-panel-check">
                  <input
                    type="checkbox"
                    checked={draft.library === "project"}
                    onChange={(event) => setDraft({ ...draft, library: event.target.checked ? "project" : "agent" })}
                  />
                  <span>写入项目库（跨助手共享）</span>
                </label>
              ) : null}
            </div>
            <div className="memory-topic-editor-actions">
              <button className="memory-panel-primary" type="button" disabled={busy || !draft.title.trim() || !draft.body.trim() || !draft.evidence.trim()} onClick={() => void createEntry()}>保存</button>
              <button type="button" disabled={busy} onClick={() => { setCreating(false); setDraft(createEmptyDraft(defaultLibrary)); }}>取消</button>
            </div>
          </section>
        )}
      </div>
      <footer className="memory-panel-footer">
        <button className="memory-panel-new" type="button" disabled={busy} onClick={() => { setCreating(!creating); setDraft(createEmptyDraft(defaultLibrary)); setConfirmDeleteId(undefined); }}>
          <Plus size={12} />
          <span>新建记忆</span>
        </button>
        {onOpenCenter && (
          <button className="memory-panel-center" type="button" data-control="memory-center-open" title="打开记忆中心（SQLite 原子记忆管理）" onClick={onOpenCenter}>
            <LayoutGrid size={12} />
            <span>记忆中心</span>
          </button>
        )}
      </footer>
    </div>
  );
}
