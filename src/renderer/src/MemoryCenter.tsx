import {
  Activity,
  Archive,
  ArchiveRestore,
  Brain,
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Save,
  Search,
  Tag,
  Trash2,
  X
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  MEMORY_BODY_MAX_CHARS,
  MEMORY_EVIDENCE_MAX_CHARS,
  MEMORY_REJECTED_MAX_CHARS,
  MEMORY_TITLE_MAX_CHARS
} from "../../shared/memory";
import type {
  MemoryEntry,
  MemoryKind,
  MemoryLibrary,
  MemoryOverviewLibrary,
  MemoryStatus
} from "../../shared/protocol";
import { MemoryCard } from "./components/MemoryCard";
import { MemoryHealthPane } from "./components/MemoryHealthPane";
import {
  MEMORY_KIND_LABEL,
  MEMORY_KINDS,
  compareMemoryEntries,
  formatMemoryChars,
  formatMemoryDate,
  parseMemoryListInput,
  type MemoryKindFilter,
  type MemoryStatusFilter
} from "./lib/memory-format";
import { useDesktopStore } from "./store";

type CenterView = "library" | "health";
type DetailTab = "entry" | "index";

interface EntryDraft {
  id?: string;
  libraryId: string;
  kind: MemoryKind;
  title: string;
  body: string;
  rejected: string;
  evidence: string;
  anchors: string;
  keywords: string;
  pinned: boolean;
  status: MemoryStatus;
}

function draftFromEntry(entry: MemoryEntry, libraryId: string): EntryDraft {
  return {
    id: entry.id,
    libraryId,
    kind: entry.kind,
    title: entry.title,
    body: entry.body,
    rejected: entry.rejected ?? "",
    evidence: entry.evidence,
    anchors: entry.anchors.join(", "),
    keywords: entry.keywords.join(", "),
    pinned: entry.pinned,
    status: entry.status
  };
}

function emptyDraftFor(libraryId: string): EntryDraft {
  return {
    libraryId,
    kind: "decision",
    title: "",
    body: "",
    rejected: "",
    evidence: "",
    anchors: "",
    keywords: "",
    pinned: false,
    status: "active"
  };
}

/**
 * 记忆中心（v5 SQLite 原子记忆管理台）：
 * - 左侧：清爽宽敞的筛选栏与分库记忆卡片流（阅读字号与留白）；
 * - 右侧：默认进入「阅读视图」（清晰分段展示正文/被否决方案/依据/代码锚点），
 *   点击「编辑」或「新建」切换至结构化表单，兼顾舒适阅读与精准维护。
 */
export function MemoryCenter({ onClose, initialEntryId }: {
  onClose(): void;
  initialEntryId?: string;
}): ReactNode {
  const overview = useDesktopStore((state) => state.memoryOverview);
  const exported = useDesktopStore((state) => state.memoryExport);
  const snapshotAgentId = useDesktopStore((state) => state.snapshot.agentId);
  const memoryEnabled = useDesktopStore((state) => state.settings.memory?.enabled !== false);

  const [query, setQuery] = useState("");
  const [libraryFilter, setLibraryFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<MemoryKindFilter>("all");
  const [statusFilter, setStatusFilter] = useState<MemoryStatusFilter>("active");
  const [selected, setSelected] = useState<{ libraryId: string; entryId: string }>();
  const [centerView, setCenterView] = useState<CenterView>("library");
  const [detailTab, setDetailTab] = useState<DetailTab>("entry");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<EntryDraft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedExport, setCopiedExport] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const libraries = overview?.libraries ?? [];

  function requestOverview(): void {
    void window.piDesktop.send({ type: "memory.overview" });
    void window.piDesktop.send({ type: "memory.organize.status" });
  }

  useEffect(() => {
    requestOverview();
  }, []);

  // 从面板点击进入时自动定位；首次打开无选中时默认聚焦第一条活跃记忆方便直接阅读。
  useEffect(() => {
    if (libraries.length === 0) return;
    if (initialEntryId) {
      for (const lib of libraries) {
        const found = lib.entries.find((item) => item.id === initialEntryId);
        if (found) {
          setSelected({ libraryId: lib.id, entryId: found.id });
          setEditing(false);
          if (found.status !== "active") setStatusFilter("all");
          setDetailTab("entry");
          return;
        }
      }
    }
    if (!selected && !editing) {
      for (const lib of libraries) {
        const first = [...lib.entries].sort(compareMemoryEntries).find((item) => item.status === "active") ?? lib.entries[0];
        if (first) {
          setSelected({ libraryId: lib.id, entryId: first.id });
          return;
        }
      }
    }
  }, [initialEntryId, libraries]);

  const focusLibrary: MemoryOverviewLibrary | undefined = useMemo(() => {
    if (selected) return libraries.find((lib) => lib.id === selected.libraryId) ?? libraries[0];
    if (libraryFilter !== "all") return libraries.find((lib) => lib.id === libraryFilter) ?? libraries[0];
    return libraries[0];
  }, [libraries, selected, libraryFilter]);

  const selectedEntry: MemoryEntry | undefined = useMemo(() => {
    if (!selected) return undefined;
    return libraries.find((lib) => lib.id === selected.libraryId)?.entries.find((item) => item.id === selected.entryId);
  }, [libraries, selected]);

  useEffect(() => {
    setCopiedId(false);
    setConfirmDelete(false);
    setError(undefined);
  }, [selected?.libraryId, selected?.entryId]);

  const totals = useMemo(() => {
    let active = 0;
    let pinned = 0;
    let archived = 0;
    let chars = 0;
    for (const lib of libraries) {
      for (const entry of lib.entries) {
        if (entry.status === "active") {
          active += 1;
          if (entry.pinned) pinned += 1;
          chars += entry.title.length + entry.body.length;
        } else {
          archived += 1;
        }
      }
    }
    return { active, pinned, archived, chars };
  }, [libraries]);

  const needle = query.trim().toLowerCase();
  const visibleLibraries = useMemo(() => {
    const filteredLibs = libraryFilter === "all" ? libraries : libraries.filter((lib) => lib.id === libraryFilter);
    return filteredLibs.map((lib) => {
      const entries = lib.entries
        .filter((entry) => {
          if (statusFilter === "active" && entry.status !== "active") return false;
          if (statusFilter === "pinned" && (entry.status !== "active" || !entry.pinned)) return false;
          if (statusFilter === "archived" && entry.status === "active") return false;
          if (kindFilter !== "all" && entry.kind !== kindFilter) return false;
          if (!needle) return true;
          return entry.title.toLowerCase().includes(needle)
            || entry.body.toLowerCase().includes(needle)
            || entry.id.toLowerCase().includes(needle)
            || entry.evidence.toLowerCase().includes(needle)
            || entry.keywords.some((item) => item.toLowerCase().includes(needle))
            || entry.anchors.some((item) => item.toLowerCase().includes(needle));
        })
        .sort(compareMemoryEntries);
      return { lib, entries };
    });
  }, [libraries, libraryFilter, statusFilter, kindFilter, needle]);

  function libraryTarget(lib: MemoryOverviewLibrary): { library: MemoryLibrary; agentId?: string; workspace?: string; groupId?: string } {
    return {
      library: lib.library,
      ...(lib.agentId ? { agentId: lib.agentId } : {}),
      ...(lib.workspace ? { workspace: lib.workspace } : {}),
      ...(lib.groupId ? { groupId: lib.groupId } : {})
    };
  }

  async function send(command: Parameters<typeof window.piDesktop.send>[0]): Promise<boolean> {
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

  function startEditSelected(): void {
    if (!selectedEntry || !selected) return;
    setDraft(draftFromEntry(selectedEntry, selected.libraryId));
    setEditing(true);
    setSaved(false);
    setError(undefined);
  }

  function startNewEntry(lib?: MemoryOverviewLibrary): void {
    const target = lib ?? focusLibrary ?? libraries[0];
    if (!target) return;
    setSelected(undefined);
    setDraft(emptyDraftFor(target.id));
    setEditing(true);
    setCenterView("library");
    setDetailTab("entry");
    setError(undefined);
    setSaved(false);
  }

  function cancelEdit(): void {
    setEditing(false);
    setDraft(undefined);
    setError(undefined);
  }

  async function saveDraft(): Promise<void> {
    if (!draft) return;
    const lib = libraries.find((item) => item.id === draft.libraryId) ?? focusLibrary;
    if (!lib) return;
    const target = libraryTarget(lib);
    const done = draft.id
      ? await send({
          type: "memory.update",
          id: draft.id,
          kind: draft.kind,
          title: draft.title,
          body: draft.body,
          evidence: draft.evidence,
          rejected: draft.rejected,
          anchors: parseMemoryListInput(draft.anchors),
          keywords: parseMemoryListInput(draft.keywords),
          pinned: draft.pinned,
          status: draft.status,
          ...target
        })
      : await send({
          type: "memory.create",
          kind: draft.kind,
          title: draft.title,
          body: draft.body,
          evidence: draft.evidence,
          ...(draft.rejected.trim() ? { rejected: draft.rejected } : {}),
          ...(draft.anchors.trim() ? { anchors: parseMemoryListInput(draft.anchors) } : {}),
          ...(draft.keywords.trim() ? { keywords: parseMemoryListInput(draft.keywords) } : {}),
          pinned: draft.pinned,
          ...target
        });
    if (done) {
      setSaved(true);
      setEditing(false);
      setDraft(undefined);
      requestOverview();
    }
  }

  async function togglePinSelected(): Promise<void> {
    if (!selectedEntry || !focusLibrary || selectedEntry.status !== "active") return;
    const done = await send({
      type: "memory.update",
      id: selectedEntry.id,
      pinned: !selectedEntry.pinned,
      ...libraryTarget(focusLibrary)
    });
    if (done) requestOverview();
  }

  async function toggleArchiveSelected(): Promise<void> {
    if (!selectedEntry || !focusLibrary) return;
    const next: MemoryStatus = selectedEntry.status === "archived" ? "active" : "archived";
    const done = await send({
      type: "memory.update",
      id: selectedEntry.id,
      status: next,
      ...libraryTarget(focusLibrary)
    });
    if (done) requestOverview();
  }

  async function removeSelected(): Promise<void> {
    if (!selectedEntry || !focusLibrary) return;
    const done = await send({
      type: "memory.delete",
      id: selectedEntry.id,
      permanent: true,
      ...libraryTarget(focusLibrary)
    });
    if (done) {
      setSelected(undefined);
      setEditing(false);
      setDraft(undefined);
      setConfirmDelete(false);
      requestOverview();
    }
  }

  function exportLibrary(lib: MemoryOverviewLibrary): void {
    setCopiedExport(false);
    setDetailTab("index");
    void send({ type: "memory.export", ...libraryTarget(lib) });
  }

  async function copyText(text: string, onOk: () => void): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      onOk();
    } catch {
      setError("复制失败，请手动选中文本复制");
    }
  }

  const warningBadgeFor = (lib: MemoryOverviewLibrary, entryId: string): string | undefined => {
    const issue = lib.health.issues.find((item) => item.entryId === entryId);
    if (!issue) return undefined;
    if (issue.kind === "missing-anchor") return "锚点失效";
    if (issue.kind === "code-detail-suspect") return "代码细节";
    if (issue.kind === "duplicate") return "疑似重复";
    if (issue.kind === "unused") return "未命中";
    return undefined;
  };

  const totalHealthIssues = useMemo(
    () => libraries.reduce((sum, lib) => sum + lib.health.issues.length, 0),
    [libraries]
  );
  const hasHealthWarnings = useMemo(
    () => libraries.some((lib) => lib.health.issues.some((issue) => issue.severity === "warn")),
    [libraries]
  );

  const focusIndex = focusLibrary?.index;

  return (
    <div className="memory-center" data-pane="memory-center">
      <header className="memory-center-head">
        <div className="memory-center-heading">
          <span className="memory-center-icon"><Brain size={18} /></span>
          <div className="memory-center-title-group">
            <div className="memory-center-title-row">
              <h2>记忆中心</h2>
              <span className="memory-center-stat-pill">{totals.active} 条活跃</span>
              {totals.pinned > 0 && <span className="memory-center-stat-pill accent">{totals.pinned} 常驻</span>}
              <span className="memory-center-stat-pill muted">{formatMemoryChars(totals.chars)}</span>
            </div>
            <p>
              {libraries.length} 个 SQLite 记忆库
              {focusLibrary && focusIndex ? ` · ${focusLibrary.name} 索引 ${focusIndex.characters.toLocaleString("en-US")} / ${focusIndex.budget.toLocaleString("en-US")} 字` : ""}
            </p>
          </div>
        </div>
        <div className="memory-center-view-tabs" role="tablist" aria-label="记忆中心一级视图">
          <button
            type="button"
            role="tab"
            aria-selected={centerView === "library"}
            className={centerView === "library" ? "active" : ""}
            onClick={() => setCenterView("library")}
          >
            <Brain size={13} />
            <span>记忆库</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={centerView === "health"}
            className={centerView === "health" ? "active" : ""}
            onClick={() => { setCenterView("health"); requestOverview(); }}
          >
            <Activity size={13} />
            <span>健康与自动整理</span>
            {totalHealthIssues > 0 && (
              <em className={`memory-center-tab-badge${hasHealthWarnings ? " warn" : ""}`}>{totalHealthIssues}</em>
            )}
          </button>
        </div>
        <div className="memory-center-head-actions">
          {!memoryEnabled && <span className="memory-center-disabled">记忆已停用</span>}
          <button type="button" className="memory-center-new-btn" data-control="memory-center-new" onClick={() => startNewEntry()} title="新建原子记忆">
            <Plus size={14} />
            <span>新建记忆</span>
          </button>
          <button type="button" className="memory-center-icon-btn" data-control="memory-center-refresh" title="刷新全部记忆库" aria-label="刷新全部记忆库" onClick={requestOverview}>
            <RefreshCw size={14} />
          </button>
          <button type="button" className="memory-center-icon-btn" data-control="memory-center-close" title="关闭记忆中心" aria-label="关闭记忆中心" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </header>

      {centerView === "health" ? (
        <MemoryHealthPane
          libraries={libraries}
          initialLibraryId={focusLibrary?.id}
          onRefresh={requestOverview}
          onSelect={(entry, targetLibId) => {
            const libId = targetLibId ?? focusLibrary?.id;
            if (libId) setSelected({ libraryId: libId, entryId: entry.id });
            if (entry.status !== "active") setStatusFilter("all");
            setEditing(false);
            setDraft(undefined);
            setDetailTab("entry");
            setCenterView("library");
          }}
          onArchive={(entry, lib) => {
            const targetLib = lib ?? focusLibrary;
            if (!targetLib) return;
            void send({ type: "memory.update", id: entry.id, status: "archived", ...libraryTarget(targetLib) }).then(requestOverview);
          }}
        />
      ) : (
      <div className="memory-center-body">
        <section className="memory-center-list">
          <div className="memory-center-toolbar">
            <label className="memory-center-search">
              <Search size={14} />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索结论、正文、依据或代码锚点…" aria-label="筛选记忆" />
              {query && (
                <button type="button" className="memory-center-search-clear" aria-label="清空搜索" onClick={() => setQuery("")}>
                  <X size={12} />
                </button>
              )}
            </label>
            <select className="memory-center-select" value={libraryFilter} onChange={(event) => { setLibraryFilter(event.target.value); setSelected(undefined); setEditing(false); }} aria-label="按记忆库筛选">
              <option value="all">全部库（{libraries.length}）</option>
              {libraries.map((lib) => (
                <option key={lib.id} value={lib.id}>
                  {lib.name}（{lib.entries.filter((item) => item.status === "active").length}）{lib.agentId === snapshotAgentId ? " · 当前" : ""}
                </option>
              ))}
            </select>
            <select className="memory-center-select compact" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as MemoryStatusFilter)} aria-label="按状态筛选">
              <option value="active">仅活跃</option>
              <option value="pinned">仅常驻</option>
              <option value="archived">归档/取代</option>
              <option value="all">全部状态</option>
            </select>
          </div>

          <div className="memory-center-filter-bar">
            <div className="memory-center-tabs" role="group" aria-label="按类型筛选">
              <button type="button" className={kindFilter === "all" ? "active" : ""} onClick={() => setKindFilter("all")}>全部</button>
              {MEMORY_KINDS.map((kind) => (
                <button key={kind} type="button" className={kindFilter === kind ? "active" : ""} onClick={() => setKindFilter(kind)}>{MEMORY_KIND_LABEL[kind]}</button>
              ))}
            </div>
            <span className="memory-center-result-count">
              共 {visibleLibraries.reduce((sum, item) => sum + item.entries.length, 0)} 条
            </span>
          </div>

          <div className="mg">
            {visibleLibraries.length === 0 ? (
              <p className="memory-center-empty">暂无记忆库。打开工作区或与助手对话后将自动建立 SQLite 记忆库。</p>
            ) : (
              visibleLibraries.map(({ lib, entries }) => {
                const activeLen = lib.entries.filter((item) => item.status === "active").length;
                const budgetRatio = Math.min(100, Math.round((lib.index.characters / Math.max(1, lib.index.budget)) * 100));
                return (
                  <section key={lib.id} className="mg-agent" data-memory-agent={lib.id}>
                    <header className="mg-agent-head">
                      <div className="mg-agent-title">
                        <strong>{lib.name}</strong>
                        <span className="mg-chip">{lib.library === "project" ? "项目库" : "助手库"}</span>
                        {lib.agentId === snapshotAgentId && <span className="mg-chip current">当前助手</span>}
                      </div>
                      <div className="mg-agent-meta">
                        <span>{activeLen} 条活跃</span>
                        <span className="mg-budget-pill" title={`冻结索引 ${lib.index.characters} / ${lib.index.budget} 字`}>
                          <span className="mg-budget-track"><span style={{ width: `${budgetRatio}%` }} /></span>
                          {budgetRatio}%
                        </span>
                        <button type="button" className="mg-export-btn" onClick={() => exportLibrary(lib)} title="导出为可读 Markdown">
                          <Download size={12} />
                          <span>导出</span>
                        </button>
                      </div>
                    </header>
                    {entries.length === 0 ? (
                      <p className="mg-empty">当前筛选条件下没有条目。</p>
                    ) : (
                      <div className="mg-lane-nodes">
                        {entries.map((entry) => (
                          <MemoryCard
                            key={entry.id}
                            entry={entry}
                            comfortable
                            active={!editing && selected?.libraryId === lib.id && selected.entryId === entry.id}
                            warningBadge={warningBadgeFor(lib, entry.id)}
                            onSelect={(item) => {
                              setSelected({ libraryId: lib.id, entryId: item.id });
                              setEditing(false);
                              setDraft(undefined);
                              setSaved(false);
                              setDetailTab("entry");
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                );
              })
            )}
          </div>
        </section>

        <aside className="memory-center-detail">
          <div className="memory-center-detail-tabs" role="tablist" aria-label="记忆详情视图">
            <button type="button" role="tab" aria-selected={detailTab === "entry"} className={detailTab === "entry" ? "active" : ""} onClick={() => setDetailTab("entry")}><FileText size={13} />条目详情</button>
            <button type="button" role="tab" aria-selected={detailTab === "index"} className={detailTab === "index" ? "active" : ""} onClick={() => { setDetailTab("index"); requestOverview(); }}><Brain size={13} />模型索引</button>
          </div>

          {detailTab === "index" ? (
            <div className="memory-center-index">
              <p className="memory-center-index-note">
                {focusLibrary
                  ? `「${focusLibrary.name}」在新会话创建时注入的冻结索引快照（常驻核心 + 高频活跃 ID）。改动在下个会话生效，不破坏当前会话前缀缓存。`
                  : "还没有可展示的记忆库。"}
              </p>
              <div className="memory-center-index-meta">
                <span>{focusIndex ? `${focusIndex.characters.toLocaleString("en-US")} / ${focusIndex.budget.toLocaleString("en-US")} 字${focusIndex.omitted > 0 ? ` · 另有 ${focusIndex.omitted} 条走检索` : ""}` : "尚未加载"}</span>
                <button type="button" onClick={requestOverview} disabled={busy}><RefreshCw size={12} />刷新</button>
              </div>
              <pre className="memory-center-index-pre">{focusIndex?.markdown || "（暂无活跃条目）"}</pre>
              {exported && (
                <div className="memory-center-export-box">
                  <div className="memory-center-index-meta">
                    <span>Markdown 导出：{exported.libraryName}</span>
                    <button type="button" onClick={() => void copyText(exported.markdown, () => setCopiedExport(true))}>
                      <Copy size={12} />{copiedExport ? "已复制" : "复制"}
                    </button>
                  </div>
                  <pre className="memory-center-index-pre">{exported.markdown}</pre>
                </div>
              )}
            </div>
          ) : editing && draft ? (
            <div className="memory-center-meta">
              <div className="memory-center-detail-title">
                <h3>{draft.id ? "编辑记忆" : "新建原子记忆"}</h3>
                <span className={`memory-kind-chip ${draft.kind}`}>{MEMORY_KIND_LABEL[draft.kind]}</span>
              </div>

              {!draft.id && libraries.length > 1 && (
                <label className="memory-center-field">
                  <span>写入目标库</span>
                  <select value={draft.libraryId} onChange={(event) => setDraft({ ...draft, libraryId: event.target.value })}>
                    {libraries.map((lib) => <option key={lib.id} value={lib.id}>{lib.name}</option>)}
                  </select>
                </label>
              )}

              <div className="memory-center-field-row">
                <label className="memory-center-field">
                  <span>类型</span>
                  <select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as MemoryKind })}>
                    {MEMORY_KINDS.map((kind) => <option key={kind} value={kind}>{MEMORY_KIND_LABEL[kind]}</option>)}
                  </select>
                </label>
                <label className="memory-panel-check memory-center-pin-toggle">
                  <input type="checkbox" checked={draft.pinned} disabled={draft.status !== "active"} onChange={(event) => setDraft({ ...draft, pinned: event.target.checked })} />
                  <span><Pin size={12} /> 常驻核心</span>
                </label>
              </div>

              <label className="memory-center-field">
                <span>一句话结论 <em>{draft.title.length} / {MEMORY_TITLE_MAX_CHARS}</em></span>
                <input value={draft.title} maxLength={MEMORY_TITLE_MAX_CHARS} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="同时作为模型冻结索引行" />
              </label>

              <label className="memory-center-field">
                <span>核心细节 <em>{draft.body.length} / {MEMORY_BODY_MAX_CHARS}</em></span>
                <textarea value={draft.body} rows={7} onChange={(event) => setDraft({ ...draft, body: event.target.value })} placeholder="只保留读代码看不出的数值、边界与做法" />
              </label>

              <label className="memory-center-field">
                <span>被否决方案及原因（可选） <em>{draft.rejected.length} / {MEMORY_REJECTED_MAX_CHARS}</em></span>
                <textarea value={draft.rejected} rows={2} maxLength={MEMORY_REJECTED_MAX_CHARS} onChange={(event) => setDraft({ ...draft, rejected: event.target.value })} placeholder="如：否决居中大弹窗（用户认为太显眼）" />
              </label>

              <label className="memory-center-field">
                <span>来源依据（必填） <em>{draft.evidence.length} / {MEMORY_EVIDENCE_MAX_CHARS}</em></span>
                <textarea value={draft.evidence} rows={2} maxLength={MEMORY_EVIDENCE_MAX_CHARS} onChange={(event) => setDraft({ ...draft, evidence: event.target.value })} placeholder="用户原话+日期 / 实测命令 / 报错原文" />
              </label>

              <label className="memory-center-field">
                <span>代码锚点（逗号分隔，自动检测代码失效）</span>
                <input value={draft.anchors} onChange={(event) => setDraft({ ...draft, anchors: event.target.value })} placeholder="如：src/main/ssh.ts, src/shared/memory.ts" />
              </label>

              <label className="memory-center-field">
                <span>检索关键词（逗号分隔，≤5 个）</span>
                <input value={draft.keywords} onChange={(event) => setDraft({ ...draft, keywords: event.target.value })} placeholder="反直觉别名或检索词" />
              </label>

              {error && <p className="memory-center-error">{error}</p>}

              <div className="memory-center-actions">
                <button type="button" className="primary" data-control="memory-center-save" disabled={busy || !draft.title.trim() || !draft.body.trim() || !draft.evidence.trim()} onClick={() => void saveDraft()}>
                  <Save size={13} />保存更改
                </button>
                <button type="button" disabled={busy} onClick={cancelEdit}>取消</button>
              </div>
            </div>
          ) : !selectedEntry ? (
            <div className="memory-center-empty">
              <p>左侧选择一条记忆阅读详情，或点击右上角「新建记忆」添加原子记忆。</p>
            </div>
          ) : (
            <div className="memory-center-meta memory-center-reader">
              <div className="memory-reader-badges">
                <span className={`memory-kind-chip ${selectedEntry.kind}`}>{MEMORY_KIND_LABEL[selectedEntry.kind]}</span>
                {selectedEntry.pinned && <span className="memory-reader-pill pin"><Pin size={11} />常驻核心</span>}
                {selectedEntry.status === "archived" && <span className="memory-reader-pill muted">已归档</span>}
                {selectedEntry.status === "superseded" && <span className="memory-reader-pill muted">已被 {selectedEntry.supersededBy ?? "新条"} 取代</span>}
                <button
                  type="button"
                  className="memory-reader-id-btn"
                  title="点击复制记忆 ID"
                  onClick={() => void copyText(selectedEntry.id, () => setCopiedId(true))}
                >
                  {copiedId ? <Check size={11} /> : <Copy size={11} />}
                  <span>{selectedEntry.id}</span>
                </button>
              </div>

              <h3 className="memory-reader-title">{selectedEntry.title}</h3>

              <div className="memory-reader-submeta">
                <span>{focusLibrary?.name ?? (selectedEntry.library === "project" ? "项目库" : "助手库")}</span>
                <span>·</span>
                <span>命中 {selectedEntry.useCount} 次</span>
                <span>·</span>
                <span>更新于 {formatMemoryDate(selectedEntry.updatedAt)}</span>
                <span>·</span>
                <span>{selectedEntry.body.length} 字</span>
              </div>

              <section className="memory-reader-section">
                <h4>核心内容</h4>
                <div className="memory-reader-body">{selectedEntry.body}</div>
              </section>

              {selectedEntry.rejected && (
                <section className="memory-reader-section rejected">
                  <h4>被否决方案与原因</h4>
                  <p>{selectedEntry.rejected}</p>
                </section>
              )}

              <section className="memory-reader-section evidence">
                <h4>来源依据</h4>
                <p>{selectedEntry.evidence}</p>
              </section>

              {selectedEntry.anchors.length > 0 && (
                <section className="memory-reader-section">
                  <h4>关联代码锚点</h4>
                  <div className="memory-reader-chips">
                    {selectedEntry.anchors.map((anchor) => (
                      <code key={anchor} className="memory-reader-anchor"><FileCode2 size={11} />{anchor}</code>
                    ))}
                  </div>
                </section>
              )}

              {selectedEntry.keywords.length > 0 && (
                <section className="memory-reader-section">
                  <h4>检索关键词</h4>
                  <div className="memory-reader-chips">
                    {selectedEntry.keywords.map((kw) => (
                      <span key={kw} className="memory-reader-keyword"><Tag size={10} />{kw}</span>
                    ))}
                  </div>
                </section>
              )}

              {error && <p className="memory-center-error">{error}</p>}
              {saved && !busy && <p className="memory-center-saved"><Check size={13} />已保存（新会话生效）</p>}

              <div className="memory-center-actions memory-reader-actions">
                <button type="button" className="primary" data-control="memory-center-edit" disabled={busy} onClick={startEditSelected}>
                  <Pencil size={13} />编辑
                </button>
                {selectedEntry.status === "active" && (
                  <button type="button" disabled={busy} onClick={() => void togglePinSelected()}>
                    <Pin size={13} />{selectedEntry.pinned ? "取消常驻" : "置顶常驻"}
                  </button>
                )}
                {selectedEntry.status !== "superseded" && (
                  <button type="button" data-control="memory-center-archive" disabled={busy} onClick={() => void toggleArchiveSelected()}>
                    {selectedEntry.status === "archived" ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                    {selectedEntry.status === "archived" ? "恢复" : "归档"}
                  </button>
                )}
                {confirmDelete ? (
                  <>
                    <button type="button" className="danger" disabled={busy} onClick={() => void removeSelected()}><Trash2 size={13} />确认删除</button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>取消</button>
                  </>
                ) : (
                  <button type="button" className="danger ghost" data-control="memory-center-delete" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={13} />删除</button>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>
      )}
    </div>
  );
}
