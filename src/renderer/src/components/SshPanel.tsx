import { Activity, ChevronDown, ChevronRight, Folder, Layers, LoaderCircle, Pencil, Play, Plus, Search, Server, Trash2, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { SshAuthType, SshGroupSummary, SshHostSummary } from "../../../shared/protocol";
import { SSH_BATCH_DEFAULT_CONCURRENCY, SSH_BATCH_DEFAULT_TIMEOUT_MS, SSH_BATCH_MAX_CONCURRENCY, SSH_BATCH_MAX_HOSTS, detectDangerousCommands } from "../../../shared/ssh-batch";
import { sshEndpointKey } from "../../../shared/ssh-triage";
import { SshBatchBar } from "./SshBatchBar";
import { SshTriageCard, type SshTriageSummarySeed } from "./SshTriageCard";
import { SshTriagePanel } from "./SshTriagePanel";

/**
 * SSH 主机管理（预览面板的一种 tab，data-pane="ssh"）：分组化主机清单——
 * 分组可新建/重命名/删除（删除只把组内主机回落「未分组」，不动主机与密码）；
 * 主机条目归属分组（编辑表单可改归属），未分组主机归入固定尾节。密码只存
 * 主进程，编辑「留空 = 保留原密码」；credentialInsecure（safeStorage 不可用
 * 的明文降级）置顶警告。连接动作经 onConnect 回调交给 App 开终端 tab。
 *
 * 分组**默认折叠**、用户展开过的分组记在 localStorage（issue #4：主机多了每次
 * 都要在长列表里找）；面板内搜索纯前端过滤主机名 / IP / 端口 / 用户名 / 分组名，
 * 命中分组名时整组露出，搜索期间强制全展开。
 */
type HostDraftState =
  | { mode: "idle" }
  | { mode: "editing"; source?: SshHostSummary; name: string; address: string; port: string; username: string; authType: SshAuthType; privateKeyPath: string; password: string; groupId: string; error?: string; saving: boolean };

type GroupDraftState =
  | { mode: "idle" }
  | { mode: "editing"; id?: string; name: string; error?: string; saving: boolean };

/**
 * 一台主机的「测试」结果。`ok` 的 `roundTripMs` 是一次 `echo ok` 的往返（已有连接
 * 时不重连，直接在当前连接上量），`connectMs` 只在临时新建连接时才有。
 */
type HostTestState =
  | { phase: "testing" }
  | { phase: "ok"; roundTripMs: number; connectMs?: number }
  | { phase: "error"; error: string };

const EMPTY_HOST_DRAFT: Omit<Extract<HostDraftState, { mode: "editing" }>, "mode"> = { name: "", address: "", port: "22", username: "root", authType: "password", privateKeyPath: "", password: "", groupId: "", saving: false };

/** 未分组的 bucket 键（真实分组用其 id）。 */
const UNGROUPED_KEY = "__ungrouped__";

/**
 * 展开态记忆：分组**默认折叠**（主机多了每次都要在长列表里找，issue #4），
 * 只把用户手动展开过的分组键存在本地，面板重开/切 tab 卸载都能恢复。
 * 存「展开」而不是「折叠」：没有记录 = 全部折叠，正好是新的默认行为。
 */
const EXPANDED_GROUPS_STORAGE_KEY = "pidesktop.sshExpandedGroups";

function readExpandedGroups(): Set<string> {
  try {
    const raw = window.localStorage?.getItem(EXPANDED_GROUPS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : []);
  } catch {
    // 记录坏了或 localStorage 不可用（隐私模式/受限环境）：退回「全部折叠」，不影响功能。
    return new Set();
  }
}

function writeExpandedGroups(keys: Set<string>): void {
  try {
    window.localStorage?.setItem(EXPANDED_GROUPS_STORAGE_KEY, JSON.stringify([...keys]));
  } catch {
    // 存不下只影响记忆，不影响本次会话的折叠交互。
  }
}

export function SshPanel({ onConnect, onOpenBatch }: { onConnect(host: SshHostSummary, initialPath?: string): void; onOpenBatch?(options?: { batchId?: string; hostIds?: string[]; fullscreen?: boolean }): void }): ReactNode {
  const [section, setSection] = useState<"hosts" | "tasks" | "card">("hosts");
  const [cardHostId, setCardHostId] = useState("");
  const [summarySeed, setSummarySeed] = useState<SshTriageSummarySeed>();
  const [hosts, setHosts] = useState<SshHostSummary[] | undefined>(undefined);
  const [groups, setGroups] = useState<SshGroupSummary[]>([]);
  const [connectedIds, setConnectedIds] = useState<string[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => readExpandedGroups());
  const [searchText, setSearchText] = useState("");
  const [draft, setDraft] = useState<HostDraftState>({ mode: "idle" });
  const [groupDraft, setGroupDraft] = useState<GroupDraftState>({ mode: "idle" });
  const [listError, setListError] = useState<string | undefined>(undefined);
  const [tests, setTests] = useState<Record<string, HostTestState>>({});
  // ——— 批量执行（后台跑，不开终端标签，见 shared/ssh-batch.ts）———
  /** 多选的主机 id（分组表头可整组勾选）。 */
  const [selectedHostIds, setSelectedHostIds] = useState<Set<string>>(() => new Set());
  /** 批量执行表单（命令 / 超时 / 并发）；undefined = 未打开。 */
  const [batchDraft, setBatchDraft] = useState<{ command: string; timeoutSeconds: string; concurrency: string; error?: string; submitting: boolean }>();
  /** 危险命令二次确认（列出命中项 + 目标主机数与前几台主机名）。 */
  const [batchConfirm, setBatchConfirm] = useState<{ hostIds: string[]; hits: string[]; command: string }>();
  /** 状态栏的刷新信号（本面板刚发起/取消过批次时 +1）。 */
  const [batchRefresh, setBatchRefresh] = useState(0);
  const [batchNotice, setBatchNotice] = useState("");

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const result = await window.piDesktop.ssh({ type: "hosts" });
      if (result.kind === "hosts") {
        setHosts(result.hosts);
        setGroups(result.groups);
        setConnectedIds(result.connectedHostIds);
      }
      setListError(undefined);
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
      setHosts([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // AI 在后台改了主机/分组（ssh_host_import / ssh_group_*）：主进程推失效信号，
  // 面板重新拉一次。面板自己的增删改各自 await refresh()，不走这条，不会重复请求。
  useEffect(() => window.piDesktop.onSshHostsChanged(() => { void refresh(); }), [refresh]);

  const beginCreateHost = (groupId = ""): void => setDraft({ mode: "editing", ...EMPTY_HOST_DRAFT, groupId });
  const beginEditHost = (host: SshHostSummary): void => setDraft({ mode: "editing", source: host, name: host.name, address: host.host, port: String(host.port), username: host.username, authType: host.authType ?? "password", privateKeyPath: host.privateKeyPath ?? "", password: "", groupId: host.groupId ?? "", saving: false });

  const saveHostDraft = async (): Promise<void> => {
    if (draft.mode !== "editing") return;
    const portValue = Number.parseInt(draft.port.trim() || "22", 10);
    setDraft({ ...draft, saving: true, error: undefined });
    try {
      const result = await window.piDesktop.ssh({
        type: "host.save",
        host: {
          ...(draft.source ? { id: draft.source.id } : {}),
          name: draft.name,
          host: draft.address,
          port: Number.isFinite(portValue) ? portValue : 22,
          username: draft.username,
          ...(draft.authType !== "password" ? { authType: draft.authType } : draft.source?.authType ? { authType: "password" } : {}),
          ...(draft.authType === "privateKey" ? { privateKeyPath: draft.privateKeyPath } : {}),
          // 空串 = 显式移出分组（undefined 会保留原值，仅新建时等价未分组）。
          ...(draft.groupId ? { groupId: draft.groupId } : draft.source ? { groupId: "" } : {})
        },
        ...(draft.authType !== "agent" && draft.password.length > 0 ? { password: draft.password } : {})
      });
      if (result.kind === "host-saved") {
        setDraft({ mode: "idle" });
        await refresh();
      }
    } catch (error) {
      setDraft({ ...draft, saving: false, error: error instanceof Error ? error.message : String(error) });
    }
  };

  const saveGroupDraft = async (): Promise<void> => {
    if (groupDraft.mode !== "editing") return;
    setGroupDraft({ ...groupDraft, saving: true, error: undefined });
    try {
      const result = await window.piDesktop.ssh({
        type: "group.save",
        group: { ...(groupDraft.id ? { id: groupDraft.id } : {}), name: groupDraft.name }
      });
      if (result.kind === "group-saved") {
        setGroupDraft({ mode: "idle" });
        await refresh();
      }
    } catch (error) {
      setGroupDraft({ ...groupDraft, saving: false, error: error instanceof Error ? error.message : String(error) });
    }
  };

  /**
   * 测试连接并测一次往返。结果只留在面板上（不落盘、不打扰终端）：已连接的主机
   * 走现有连接的一条 exec 通道，未连接的临时建连后立刻断开。
   */
  const testHost = async (host: SshHostSummary): Promise<void> => {
    setTests((current) => ({ ...current, [host.id]: { phase: "testing" } }));
    const settle = (state: HostTestState): void => {
      setTests((current) => ({ ...current, [host.id]: state }));
    };
    try {
      const result = await window.piDesktop.ssh({ type: "host.test", hostId: host.id });
      // 非 host-tested 只可能来自桩/旧主进程：当作失败呈现，不静默留一个「测速中」。
      if (result.kind !== "host-tested") {
        settle({ phase: "error", error: "主进程没有返回测试结果" });
        return;
      }
      const tested = result.result;
      settle(
        tested.ok
          ? { phase: "ok", roundTripMs: tested.roundTripMs ?? 0, ...(tested.connectMs === undefined ? {} : { connectMs: tested.connectMs }) }
          : { phase: "error", error: tested.error ?? "测试失败" }
      );
    } catch (error) {
      settle({ phase: "error", error: error instanceof Error ? error.message : String(error) });
    }
  };

  const removeHost = async (host: SshHostSummary): Promise<void> => {
    if (!window.confirm(`删除主机「${host.name}」（${host.username}@${host.host}）？已保存的密码将一并清除。`)) return;
    try {
      await window.piDesktop.ssh({ type: "host.delete", hostId: host.id });
      await refresh();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error));
    }
  };

  const removeGroup = async (group: SshGroupSummary, memberCount: number): Promise<void> => {
    const suffix = memberCount > 0 ? `组内 ${memberCount} 台主机将移入「未分组」，不会被删除。` : "分组内没有主机。";
    if (!window.confirm(`删除分组「${group.name}」？${suffix}`)) return;
    try {
      await window.piDesktop.ssh({ type: "group.delete", groupId: group.id });
      await refresh();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error));
    }
  };

  const selectedHosts = useMemo(() => (hosts ?? []).filter((host) => selectedHostIds.has(host.id)), [hosts, selectedHostIds]);

  const toggleHostSelected = (hostId: string): void => {
    setSelectedHostIds((current) => {
      const next = new Set(current);
      if (next.has(hostId)) next.delete(hostId);
      else next.add(hostId);
      return next;
    });
  };

  /** 整组勾选/取消（分组表头的复选框）；搜索过滤时只作用于当前可见的成员。 */
  const toggleGroupSelected = (members: SshHostSummary[]): void => {
    setSelectedHostIds((current) => {
      const next = new Set(current);
      const all = members.length > 0 && members.every((host) => next.has(host.id));
      for (const host of members) {
        if (all) next.delete(host.id);
        else next.add(host.id);
      }
      return next;
    });
  };

  const beginBatch = (): void => {
    if (selectedHosts.length === 0) return;
    if (onOpenBatch) {
      onOpenBatch({ hostIds: selectedHosts.map((host) => host.id) });
      return;
    }
    setBatchNotice("");
    setBatchDraft({
      command: "",
      timeoutSeconds: String(Math.round(SSH_BATCH_DEFAULT_TIMEOUT_MS / 1000)),
      concurrency: String(SSH_BATCH_DEFAULT_CONCURRENCY),
      submitting: false
    });
  };

  /** 真正发起批次（危险命令已确认、或本来就不危险时走这里）。 */
  const startBatch = async (hostIds: string[], command: string, timeoutSeconds: string, concurrency: string, confirmDangerous: boolean): Promise<void> => {
    setBatchDraft((current) => (current ? { ...current, submitting: true, error: undefined } : current));
    try {
      const result = await window.piDesktop.ssh({
        type: "ssh.batch.start",
        hostIds,
        command,
        timeoutMs: Math.round(Number.parseFloat(timeoutSeconds) * 1000) || SSH_BATCH_DEFAULT_TIMEOUT_MS,
        concurrency: Math.round(Number.parseFloat(concurrency)) || SSH_BATCH_DEFAULT_CONCURRENCY,
        ...(confirmDangerous ? { confirmDangerous: true } : {})
      });
      if (result.kind !== "ssh-batch") throw new Error("主进程没有返回批次号");
      setBatchDraft(undefined);
      setBatchConfirm(undefined);
      setBatchNotice(`已开始批量执行（${result.batch.totals.total} 台 · 并发 ${result.batch.concurrency}）：结果在下方状态栏，逐台可展开看输出。`);
      setBatchRefresh((value) => value + 1);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setBatchDraft((current) => ({ ...(current ?? { command, timeoutSeconds, concurrency, submitting: false }), submitting: false, error: message }));
    }
  };

  /** 表单提交：危险命令先弹二次确认（列出命中项与目标主机），否则直接开始。 */
  const submitBatch = async (): Promise<void> => {
    if (!batchDraft || batchDraft.submitting) return;
    const command = batchDraft.command;
    if (!command.trim()) {
      setBatchDraft({ ...batchDraft, error: "请填写要执行的命令" });
      return;
    }
    const hostIds = selectedHosts.map((host) => host.id);
    if (hostIds.length === 0) {
      setBatchDraft({ ...batchDraft, error: "请至少选择一台主机" });
      return;
    }
    if (hostIds.length > SSH_BATCH_MAX_HOSTS) {
      setBatchDraft({ ...batchDraft, error: `单批最多 ${SSH_BATCH_MAX_HOSTS} 台主机，本次选了 ${hostIds.length} 台，请分批执行` });
      return;
    }
    const hits = detectDangerousCommands(command);
    if (hits.length > 0) {
      setBatchConfirm({ hostIds, hits, command });
      return;
    }
    await startBatch(hostIds, command, batchDraft.timeoutSeconds, batchDraft.concurrency, false);
  };

  // 展开态落盘（副作用放 effect 里，不塞进 state updater）。
  useEffect(() => {
    writeExpandedGroups(expandedGroups);
  }, [expandedGroups]);

  const toggleGroup = (key: string): void => {
    setExpandedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const cardHost = hosts?.find((host) => host.id === cardHostId);
  const openCard = (host: SshHostSummary, seed?: SshTriageSummarySeed): void => {
    setCardHostId(host.id);
    setSummarySeed(seed);
    setSection("card");
  };
  const insecure = hosts?.some((host) => host.credentialInsecure) ?? false;
  const hostDraftOpen = draft.mode === "editing";
  const groupNameOf = (id: string): string | undefined => groups.find((group) => group.id === id)?.name;
  const renderHostRow = (host: SshHostSummary): ReactNode => {
    const connected = connectedIds.includes(host.id);
    const test = tests[host.id];
    const testLabel = test === undefined
      ? undefined
      : test.phase === "testing"
        ? "测速中…"
        : test.phase === "ok"
          ? `往返 ${test.roundTripMs}ms`
          : "测试失败";
    return (
      <li key={host.id} className={`ssh-host-row${selectedHostIds.has(host.id) ? " selected" : ""}`}>
        <input
          type="checkbox"
          className="ssh-host-select"
          aria-label={`选择 ${host.name}（批量执行）`}
          checked={selectedHostIds.has(host.id)}
          onChange={() => toggleHostSelected(host.id)}
        />
        <span className={`ssh-host-dot ${connected ? "connected" : ""}`} title={connected ? "已连接" : "未连接"} />
        <div className="ssh-host-meta">
          <strong>{host.name}</strong>
          <span title={test?.phase === "ok" && test.connectMs !== undefined ? `建连（TCP + 密钥交换 + 认证）${test.connectMs}ms` : undefined}>
            {host.username}@{host.host}:{host.port}
            {host.authType === "privateKey" ? " · 私钥" : host.authType === "agent" ? " · SSH Agent" : host.hasPassword ? "" : " · 未存密码"}
            {testLabel !== undefined && <span className={`ssh-host-test ${test?.phase ?? ""}`}> · {testLabel}</span>}
          </span>
          {test?.phase === "error" && <span className="ssh-host-test-error" title={test.error}>{test.error}</span>}
        </div>
        <div className="ssh-host-actions">
          <button type="button" className="primary-button" data-control="ssh-host-connect" onClick={() => onConnect(host)}>连接</button>
          <button
            type="button"
            className="ghost-button ghost-icon"
            data-control="ssh-host-test"
            title="测试连接并测一次往返延迟"
            aria-label={`测试 ${host.name}`}
            disabled={test?.phase === "testing"}
            onClick={() => void testHost(host)}
          >
            {test?.phase === "testing" ? <LoaderCircle className="spinning" size={14} /> : <Activity size={14} />}
          </button>
          <button type="button" className="ghost-button ghost-icon" title="排查卡片" aria-label={`查看 ${host.name} 的排查卡片`} onClick={() => openCard(host)}><Folder size={14} /></button>
          <button type="button" className="ghost-button ghost-icon" title="编辑" aria-label={`编辑 ${host.name}`} onClick={() => beginEditHost(host)}><Pencil size={14} /></button>
          <button type="button" className="ghost-button ghost-icon danger" data-control="ssh-host-delete" title="删除" aria-label={`删除 ${host.name}`} onClick={() => void removeHost(host)}><Trash2 size={14} /></button>
        </div>
      </li>
    );
  };

  // 主机按分桶渲染：声明的分组（各自可折叠）→ 未分组尾节。
  const buckets: Array<{ key: string; label: string; hosts: SshHostSummary[]; group?: SshGroupSummary }> = [];
  for (const group of groups) {
    const members = hosts?.filter((host) => host.groupId === group.id) ?? [];
    buckets.push({ key: group.id, label: group.name, hosts: members, group });
  }
  const ungrouped = hosts?.filter((host) => !host.groupId || !groupNameOf(host.groupId)) ?? [];
  if (ungrouped.length > 0 || groups.length === 0) {
    buckets.push({ key: UNGROUPED_KEY, label: groups.length > 0 ? "未分组" : "主机", hosts: ungrouped });
  }

  // 搜索（issue #4）：主机名 / IP(地址) / 端口 / 用户名 / 分组名都能命中。
  // 命中**分组名**时整组都要露出来（用户是按环境找的，不是按单台主机）；
  // 纯前端过滤，不重拉清单、不动主进程。
  const searchQuery = searchText.trim().toLowerCase();
  const searching = searchQuery.length > 0;
  const filterBucketHosts = (bucket: { label: string; hosts: SshHostSummary[]; group?: SshGroupSummary }): SshHostSummary[] => {
    if (!searching) return bucket.hosts;
    if (bucket.group !== undefined && bucket.label.toLowerCase().includes(searchQuery)) return bucket.hosts;
    return bucket.hosts.filter((host) => [host.name, host.host, host.username, String(host.port), bucket.label]
      .some((field) => field.toLowerCase().includes(searchQuery)));
  };
  const shownBuckets = buckets
    .map((bucket) => ({ bucket, hosts: filterBucketHosts(bucket) }))
    .filter((entry) => !searching || entry.hosts.length > 0);
  /**
   * 是否展开：搜索时必须全展开（否则命中的主机藏在折叠分组里，等于搜不到）；
   * 记过展开的分组保持展开；其余折叠。只有一个「主机」桶（还没建分组）时默认
   * 展开——那里收起来等于把全部主机藏掉，不是这个 issue 想解决的问题。
   */
  const isBucketExpanded = (bucket: { key: string; group?: SshGroupSummary }): boolean => {
    if (searching) return true;
    if (expandedGroups.has(bucket.key)) return true;
    return bucket.group === undefined && groups.length === 0;
  };
  // 一台主机都没有时才给「还没有 SSH 主机」的引导；搜索无结果走另一条提示。
  const showWelcome = buckets.length === 0 || buckets.every((bucket) => bucket.hosts.length === 0 && bucket.group !== undefined);

  return (
    <div className="preview-scroll ssh-panel" data-pane="ssh">
      <div className="ssh-panel-head">
        <h2><Server size={16} /> SSH 主机</h2>
        <div className="ssh-panel-head-actions">
          <button type="button" className="ghost-button" data-control="ssh-group-create" onClick={() => setGroupDraft({ mode: "editing", name: "", saving: false })} disabled={groupDraft.mode === "editing"}>
            <Plus size={14} />新建分组
          </button>
          <button type="button" className="primary-button" data-control="ssh-host-create" onClick={() => beginCreateHost()} disabled={hostDraftOpen}>
            <Plus size={14} />新建主机
          </button>
        </div>
      </div>
      <nav className="ssh-triage-actions" aria-label="SSH 工作台">
        <button type="button" className="ghost-button" aria-pressed={section === "hosts"} onClick={() => setSection("hosts")}>主机</button>
        <button type="button" className="ghost-button" aria-pressed={section === "tasks"} onClick={() => setSection("tasks")}>任务</button>
        {cardHost && <button type="button" className="ghost-button" aria-pressed={section === "card"} onClick={() => setSection("card")}>主机卡片</button>}
        {onOpenBatch && (
          <button
            type="button"
            className="ghost-button ssh-panel-batch-entry"
            onClick={() => onOpenBatch(selectedHosts.length > 0 ? { hostIds: selectedHosts.map((host) => host.id) } : undefined)}
            title="打开独立 SSH 批量控制台标签（支持多机差异归类与全页三栏）"
          >
            <Layers size={13} />批量控制台{selectedHosts.length > 0 ? `（${selectedHosts.length}）` : ""}
          </button>
        )}
      </nav>
      {section === "tasks" && <SshTriagePanel hosts={hosts ?? []} groups={groups} onConnect={onConnect} onSummary={openCard} />}
      {section === "card" && (cardHost
        ? <SshTriageCard key={`${cardHost.id}:${sshEndpointKey(cardHost)}`} host={cardHost} seed={summarySeed} onOpenDirectory={(path) => onConnect(cardHost, path)} />
        : <p className="ssh-triage-muted">该主机已删除</p>)}
      <div hidden={section !== "hosts"}>
      {insecure && (
        <div className="ssh-insecure-warning">
          <TriangleAlert size={14} />
          <span>当前环境不支持凭据加密（safeStorage 不可用），已保存的密码以明文降级存储在本地，请注意文件访问安全。</span>
        </div>
      )}
      {listError && <div className="ssh-list-error">{listError}</div>}
      {/* 搜索框放在警告/错误之后、列表之前：警告该置顶，过滤器紧贴它要过滤的列表。 */}
      {(hosts === undefined || hosts.length > 0) && (
        <label className="sidebar-search">
          <Search size={14} />
          <input
            type="text"
            aria-label="搜索 SSH 主机"
            placeholder="搜索主机名 / IP / 端口 / 用户名 / 分组"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") setSearchText(""); }}
          />
        </label>
      )}
      {(selectedHosts.length > 0 || batchDraft !== undefined) && (
        <div className="ssh-batch-toolbar">
          <span>
            已选 <strong>{selectedHosts.length}</strong> 台
            {selectedHosts.length > 0
              ? `：${selectedHosts.slice(0, 3).map((host) => host.name).join("、")}${selectedHosts.length > 3 ? ` 等 ${selectedHosts.length} 台` : ""}`
              : ""}
          </span>
          <div className="ssh-batch-toolbar-actions">
            {/* 刻意不复用 data-control="ssh-host-connect"：那是「连接这一台」的主题钩子，
                批量执行是另一个动作；新增公开钩子要同步五处镜像，等真有人要定主题再加。 */}
            <button type="button" className="primary-button" disabled={selectedHosts.length === 0 || batchDraft !== undefined} onClick={beginBatch}>
              <Play size={14} />批量执行
            </button>
            <button type="button" className="ghost-button" disabled={selectedHosts.length === 0} onClick={() => setSelectedHostIds(new Set())}>清除选择</button>
          </div>
        </div>
      )}
      {batchNotice && <p role="status" className="ssh-batch-notice">{batchNotice}</p>}
      {batchDraft && (
        <form className="ssh-host-form ssh-batch-form" onSubmit={(event) => { event.preventDefault(); void submitBatch(); }}>
          <div className="ssh-form-title">批量执行 · {selectedHosts.length} 台主机</div>
          <label className="field">
            <span>命令（每台执行同一份）</span>
            <textarea
              rows={3}
              value={batchDraft.command}
              placeholder="例：uptime && df -h /"
              onChange={(event) => setBatchDraft({ ...batchDraft, command: event.target.value, error: undefined })}
              autoFocus
            />
          </label>
          <div className="ssh-form-row">
            <label className="field">
              <span>单台超时（秒）</span>
              <input value={batchDraft.timeoutSeconds} inputMode="numeric" onChange={(event) => setBatchDraft({ ...batchDraft, timeoutSeconds: event.target.value })} />
            </label>
            <label className="field">
              <span>并发台数</span>
              <input value={batchDraft.concurrency} inputMode="numeric" onChange={(event) => setBatchDraft({ ...batchDraft, concurrency: event.target.value })} />
            </label>
          </div>
          <p className="ssh-batch-hint">
            后台执行：不开终端标签，每台一条临时 SSH 连接（单批最多 {SSH_BATCH_MAX_HOSTS} 台 · 并发 ≤{SSH_BATCH_MAX_CONCURRENCY}）。
            结果只保留在本次运行的内存里，逐台输出可在状态栏展开。
          </p>
          {batchDraft.error && <div className="ssh-form-error" role="alert">{batchDraft.error}</div>}
          <div className="ssh-form-actions">
            <button type="submit" className="primary-button" disabled={batchDraft.submitting}>
              {batchDraft.submitting ? <LoaderCircle className="spinning" size={14} /> : <Play size={14} />}
              开始执行
            </button>
            <button type="button" className="ghost-button" disabled={batchDraft.submitting} onClick={() => setBatchDraft(undefined)}><X size={14} />取消</button>
          </div>
        </form>
      )}
      {batchConfirm && (
        <div className="ssh-batch-confirm" role="alertdialog" aria-label="危险命令确认">
          <div className="ssh-batch-confirm-head"><TriangleAlert size={16} /><strong>该命令被判定为危险操作，请确认</strong></div>
          <ul>{batchConfirm.hits.map((hit) => <li key={hit}>{hit}</li>)}</ul>
          <p>
            将在 <strong>{batchConfirm.hostIds.length}</strong> 台主机上执行：
            {batchConfirm.hostIds.slice(0, 3).map((id) => hosts?.find((host) => host.id === id)?.name ?? id).join("、")}
            {batchConfirm.hostIds.length > 3 ? ` 等 ${batchConfirm.hostIds.length} 台` : ""}
          </p>
          <pre>{batchConfirm.command}</pre>
          <div className="ssh-form-actions">
            <button
              type="button"
              className="primary-button danger"
              onClick={() => void startBatch(
                batchConfirm.hostIds,
                batchConfirm.command,
                batchDraft?.timeoutSeconds ?? String(Math.round(SSH_BATCH_DEFAULT_TIMEOUT_MS / 1000)),
                batchDraft?.concurrency ?? String(SSH_BATCH_DEFAULT_CONCURRENCY),
                true
              )}
            >确认执行</button>
            <button type="button" className="ghost-button" onClick={() => setBatchConfirm(undefined)}>再想想</button>
          </div>
        </div>
      )}
      {groupDraft.mode === "editing" && (
        <form className="ssh-host-form ssh-group-form" onSubmit={(event) => { event.preventDefault(); void saveGroupDraft(); }}>
          <div className="ssh-form-title">{groupDraft.id ? `重命名分组：${groupNameOf(groupDraft.id) ?? ""}` : "新建分组"}</div>
          <label className="field">
            <span>分组名称</span>
            <input value={groupDraft.name} onChange={(event) => setGroupDraft({ ...groupDraft, name: event.target.value })} placeholder="例如：生产环境" autoFocus />
          </label>
          {groupDraft.error && <div className="ssh-form-error">{groupDraft.error}</div>}
          <div className="ssh-form-actions">
            <button type="submit" className="primary-button" data-control="ssh-group-save" disabled={groupDraft.saving}>
              {groupDraft.saving ? <LoaderCircle className="spinning" size={14} /> : null}
              保存
            </button>
            <button type="button" className="ghost-button" onClick={() => setGroupDraft({ mode: "idle" })}><X size={14} />取消</button>
          </div>
        </form>
      )}
      {hostDraftOpen && draft.mode === "editing" && (
        <form className="ssh-host-form" onSubmit={(event) => { event.preventDefault(); void saveHostDraft(); }}>
          <div className="ssh-form-title">{draft.source ? `编辑主机：${draft.source.name}` : "新建主机"}</div>
          <label className="field">
            <span>名称</span>
            <input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="例如：生产服务器" autoFocus />
          </label>
          <label className="field">
            <span>主机地址</span>
            <input value={draft.address} onChange={(event) => setDraft({ ...draft, address: event.target.value })} placeholder="IP 或域名" />
          </label>
          <div className="ssh-form-row">
            <label className="field">
              <span>端口</span>
              <input value={draft.port} onChange={(event) => setDraft({ ...draft, port: event.target.value })} inputMode="numeric" />
            </label>
            <label className="field">
              <span>用户名</span>
              <input value={draft.username} onChange={(event) => setDraft({ ...draft, username: event.target.value })} />
            </label>
          </div>
          <div className="ssh-form-row">
            <label className="field">
              <span>分组</span>
              <select value={draft.groupId} onChange={(event) => setDraft({ ...draft, groupId: event.target.value })}>
                <option value="">未分组</option>
                {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>
            </label>
            <label className="field">
              <span>认证方式</span>
              <select value={draft.authType} onChange={(event) => setDraft({ ...draft, authType: event.target.value as SshAuthType })}>
                <option value="password">密码</option>
                <option value="privateKey">私钥文件</option>
                <option value="agent">SSH Agent</option>
              </select>
            </label>
          </div>
          {draft.authType === "privateKey" && (
            <label className="field">
              <span>私钥路径</span>
              <input value={draft.privateKeyPath} onChange={(event) => setDraft({ ...draft, privateKeyPath: event.target.value })} placeholder="例如：~/.ssh/id_ed25519" />
            </label>
          )}
          {draft.authType !== "agent" && (
            <label className="field">
              <span>{draft.authType === "privateKey" ? "私钥口令（可选）" : "密码"}</span>
              <input
                type="password"
                value={draft.password}
                onChange={(event) => setDraft({ ...draft, password: event.target.value })}
                placeholder={
                  draft.authType === "privateKey"
                    ? (draft.source?.hasPassword ? "已保存口令（留空 = 不修改）" : "无口令私钥可留空")
                    : (draft.source?.hasPassword ? "已保存（留空 = 不修改）" : "SSH 登录密码")
                }
              />
            </label>
          )}
          {draft.error && <div className="ssh-form-error">{draft.error}</div>}
          <div className="ssh-form-actions">
            <button type="submit" className="primary-button" data-control="ssh-host-save" disabled={draft.saving}>
              {draft.saving ? <LoaderCircle className="spinning" size={14} /> : null}
              保存
            </button>
            <button type="button" className="ghost-button" onClick={() => setDraft({ mode: "idle" })}><X size={14} />取消</button>
          </div>
        </form>
      )}
      {hosts === undefined ? (
        <div className="ssh-panel-loading"><LoaderCircle className="spinning" size={16} /><span>正在读取主机配置…</span></div>
      ) : showWelcome ? (
        <div className="ssh-panel-empty">
          <Server size={28} />
          <p>还没有 SSH 主机。新建一台主机（地址 / 端口 / 用户名 / 密码），即可在预览面板里打开远程终端；AI 也能通过 ssh_* 工具操作同一终端。可用「新建分组」按环境归类管理。</p>
        </div>
      ) : shownBuckets.length === 0 ? (
        <div className="ssh-panel-empty">
          <Search size={28} />
          <p>没有匹配「{searchText.trim()}」的主机。试试主机名、IP、端口、用户名或分组名。</p>
        </div>
      ) : (
        <div className="ssh-group-list">
          {shownBuckets.map(({ bucket, hosts: visibleHosts }) => {
            const expanded = isBucketExpanded(bucket);
            return (
              <section key={bucket.key} className="ssh-group">
                <header className="ssh-group-head" onClick={searching ? undefined : () => toggleGroup(bucket.key)}>
                  {visibleHosts.length > 0 && (
                    <input
                      type="checkbox"
                      className="ssh-group-select"
                      aria-label={`全选分组 ${bucket.label}`}
                      checked={visibleHosts.every((host) => selectedHostIds.has(host.id))}
                      ref={(element) => {
                        // 部分选中画半勾（原生 indeterminate 只能命令式设）。
                        if (element) element.indeterminate = visibleHosts.some((host) => selectedHostIds.has(host.id)) && !visibleHosts.every((host) => selectedHostIds.has(host.id));
                      }}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => toggleGroupSelected(visibleHosts)}
                    />
                  )}
                  {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  {bucket.group ? <Folder size={14} /> : null}
                  <strong className="ssh-group-name">{bucket.label}</strong>
                  <span className="ssh-group-count">{searching ? `${visibleHosts.length}/${bucket.hosts.length}` : bucket.hosts.length}</span>
                  {bucket.group && (
                    <span className="ssh-group-actions" onClick={(event) => event.stopPropagation()}>
                      <button type="button" className="ghost-button ghost-icon" title="重命名分组" aria-label={`重命名分组 ${bucket.label}`} onClick={() => setGroupDraft({ mode: "editing", id: bucket.group!.id, name: bucket.group!.name, saving: false })}><Pencil size={14} /></button>
                      <button type="button" className="ghost-button ghost-icon danger" title="删除分组" aria-label={`删除分组 ${bucket.label}`} onClick={() => void removeGroup(bucket.group!, bucket.hosts.length)}><Trash2 size={14} /></button>
                    </span>
                  )}
                  {!bucket.group && (
                    <button type="button" className="ghost-button ghost-icon ssh-group-add" title="在未分组中新建主机" aria-label="新建主机" onClick={(event) => { event.stopPropagation(); beginCreateHost(); }}><Plus size={14} /></button>
                  )}
                </header>
                {expanded && (
                  <ul className="ssh-host-list">
                    {visibleHosts.map(renderHostRow)}
                    {bucket.hosts.length === 0 && <li className="ssh-group-empty">暂无主机，点击右上 + 新建</li>}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
      </div>
      {/* 批量执行状态栏：有独立控制台入口时退化为单行极简胶囊（不遮挡列表），
          否则保留完整状态栏。AI 触发的批次由 onSshBatchProgress 推进来。 */}
      <SshBatchBar
        refreshSignal={batchRefresh}
        compact={Boolean(onOpenBatch)}
        onOpenWorkbench={onOpenBatch ? (batchId) => onOpenBatch({ batchId }) : undefined}
        onOpenHost={(hostId) => {
          const host = hosts?.find((item) => item.id === hostId);
          if (host) onConnect(host);
        }}
      />
    </div>
  );
}
