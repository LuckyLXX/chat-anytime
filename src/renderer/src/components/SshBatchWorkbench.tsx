import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  Layers,
  LayoutGrid,
  List,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  TriangleAlert,
  X,
  XCircle
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SshGroupSummary, SshHostSummary } from "../../../shared/protocol";
import {
  SSH_BATCH_DEFAULT_CONCURRENCY,
  SSH_BATCH_DEFAULT_TIMEOUT_MS,
  SSH_BATCH_HOST_STATUS_LABELS,
  SSH_BATCH_MAX_CONCURRENCY,
  SSH_BATCH_MAX_HOSTS,
  SSH_BATCH_SOURCE_LABELS,
  SSH_BATCH_STATUS_LABELS,
  describeBatchHostRow,
  detectDangerousCommands,
  groupBatchHostRows,
  sortBatchHostRows,
  type SshBatchHostRow,
  type SshBatchHostStatus,
  type SshBatchOutputGroup,
  type SshBatchSummary
} from "../../../shared/ssh-batch";
import { BatchElapsed, formatBatchDuration } from "./SshBatchBar";

/**
 * SSH 批量执行控制台 / 全页三栏工作台（独立预览标签 `{ type: "ssh-batch" }`）。
 *
 * 设计要点：
 * - **人机同源**：与 AI 的 `ssh_batch` 工具共用主进程 `SshBatchManager`，AI 发起的批次
 *   实时推送并带 `AI` 标，手动发起的批次留在控制台内不污染对话流；
 * - **默认「差异归类」视图**：直接消费主进程计算的 `outputHash` 做 O(N) 归并，100 台
 *   归成 3 组时只按需拉 3 次 `ssh.batch.detail`，避免 100×16KB 刷爆 IPC；
 * - **分屏 ⇄ 全页一体**：不卸载重建状态；分屏态紧凑单栏与聊天并排，全屏态展开为
 *   「主机树 | 命令与批次 | 宽屏结果对比」三栏工作台；
 * - **性能隔离**：运行耗时读秒由 `<BatchElapsed>` 叶子组件独立计时，瀑布视图分页+限额
 *   自动拉取详情，不制造三层嵌套滚动。
 */

export type SshBatchViewMode = "grouped" | "waterfall" | "detail";
type StatusFilter = "all" | "problem" | "success" | "running";

interface CachedOutput {
  stdout: string;
  stderr: string;
  status: SshBatchHostStatus;
}

interface PendingDangerConfirm {
  hostIds: string[];
  command: string;
  hits: string[];
  title?: string;
}

const GROUP_AUTO_FETCH_CAP = 12;
const WATERFALL_PAGE_SIZE = 20;
const WATERFALL_AUTO_FETCH_CAP = 8;

const COMMAND_PRESETS: ReadonlyArray<{ label: string; command: string }> = [
  { label: "磁盘与负载", command: "df -h / && uptime" },
  { label: "内存 Top5", command: "free -m && ps aux --sort=-%mem | head -n 6" },
  { label: "监听端口", command: "ss -tlnp | head -n 25" },
  { label: "近 15m 报错日志", command: "journalctl -p err --since '15 min ago' --no-pager | tail -n 20" }
];

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatClock(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

function commandHead(command: string, limit = 100): string {
  const first = command.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  return first.length > limit ? `${first.slice(0, limit)}…` : first;
}

function clipText(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit)}\n…（已截断，共 ${trimmed.length} 字符）`;
}

function combinedOutputText(row: SshBatchHostRow, output: CachedOutput | undefined): string {
  if (!output) return "";
  const parts: string[] = [];
  if (output.stdout.trim()) parts.push(output.stdout.trimEnd());
  if (output.stderr.trim()) parts.push(output.stdout.trim() ? `[stderr]\n${output.stderr.trimEnd()}` : output.stderr.trimEnd());
  if (parts.length > 0) return parts.join("\n");
  return row.error?.trim() || "";
}

function buildDiffSummaryPrompt(
  batch: SshBatchSummary,
  groups: readonly SshBatchOutputGroup[],
  outputs: Readonly<Record<string, CachedOutput>>
): string {
  const totals = batch.totals;
  const lines = [
    `请帮我分析这批 SSH 批量执行的差异与异常，给出排查结论与处理优先级：`,
    `- 命令：\`${batch.command}\``,
    `- 概况：共 ${totals.total} 台（成功 ${totals.success} / 失败 ${totals.failed} / 出错 ${totals.error}），已归类为 ${groups.length} 组不同输出`
  ];
  for (const [index, group] of groups.slice(0, 8).entries()) {
    const names = group.rows.slice(0, 6).map((row) => row.hostName).join("、");
    const extra = group.rows.length > 6 ? ` 等 ${group.rows.length} 台` : "";
    const sample = group.rows[0]!;
    const cached = outputs[`${batch.id}:${group.sampleHostId}`];
    const body = combinedOutputText(sample, cached) || group.preview;
    lines.push(
      "",
      `### 组 ${index + 1} · ${SSH_BATCH_HOST_STATUS_LABELS[group.status]}（${group.rows.length} 台：${names}${extra}）`,
      "```text",
      clipText(body || "（无输出）", 600),
      "```"
    );
  }
  if (groups.length > 8) {
    lines.push("", `（其余 ${groups.length - 8} 组已省略）`);
  }
  return lines.join("\n");
}

function buildHostDiagnosePrompt(
  batch: SshBatchSummary,
  rows: readonly SshBatchHostRow[],
  sampleOutput: CachedOutput | undefined
): string {
  const sample = rows[0]!;
  const names = rows.slice(0, 6).map((row) => `${row.hostName}(${row.endpoint})`).join("、");
  const extra = rows.length > 6 ? ` 等 ${rows.length} 台` : "";
  const body = combinedOutputText(sample, sampleOutput) || sample.preview || describeBatchHostRow(sample);
  return [
    `请帮我排查以下 SSH 批量执行${rows.length > 1 ? `中 ${rows.length} 台报错一致的主机` : "异常主机"}：`,
    `- 目标：${names}${extra}`,
    `- 命令：\`${batch.command}\``,
    `- 状态：${SSH_BATCH_HOST_STATUS_LABELS[sample.status]}${sample.exitCode !== null ? `（退出码 ${sample.exitCode}）` : ""}`,
    "```text",
    clipText(body || "（无输出）", 1200),
    "```",
    "请分析可能原因并给出下一步只读验证或修复建议。"
  ].join("\n");
}

export interface SshBatchWorkbenchProps {
  /** 外部聚焦的批次 id（聊天卡片或主机页胶囊跳转时传入）。 */
  focusBatchId?: string;
  /** 外部聚焦的主机 id（聊天卡片点某台异常跳转时定位到该机）。 */
  focusHostId?: string;
  /** 从 SSH 主机页带入的已选主机列表。 */
  initialHostIds?: string[];
  /** 外部指定打开时的视图模式（缺省 "grouped"，默认展示差异归类）。 */
  initialViewMode?: SshBatchViewMode;
  /** 每次外部跳转递变此令牌，确保复用同一个标签时也能重新定位。 */
  focusToken?: number;
  /** 是否处于全屏三栏大屏模式（与 ArtifactPreview 的 fullscreen 绑定）。 */
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  /** 打开单台主机的交互 SSH 终端标签页。 */
  onOpenHost?: (host: SshHostSummary) => void;
  /** 把结构化异常/差异上下文送入当前对话（调用方负责退出全屏并填进输入框）。 */
  onSendToChat?: (prompt: string) => void;
}

export function SshBatchWorkbench({
  focusBatchId,
  focusHostId,
  initialHostIds,
  initialViewMode,
  focusToken = 0,
  fullscreen = false,
  onToggleFullscreen,
  onOpenHost,
  onSendToChat
}: SshBatchWorkbenchProps): ReactNode {
  const [hosts, setHosts] = useState<SshHostSummary[]>([]);
  const [groups, setGroups] = useState<SshGroupSummary[]>([]);
  const [batches, setBatches] = useState<SshBatchSummary[]>([]);
  const [activeBatchId, setActiveBatchId] = useState(focusBatchId ?? "");
  const [viewMode, setViewMode] = useState<SshBatchViewMode>(initialViewMode ?? "grouped");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchText, setSearchText] = useState("");
  const [selectedHostId, setSelectedHostId] = useState(focusHostId ?? "");
  const [targetHostIds, setTargetHostIds] = useState<string[]>(() => initialHostIds ?? []);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [treeSearch, setTreeSearch] = useState("");
  const [collapsedTreeGroups, setCollapsedTreeGroups] = useState<Set<string>>(() => new Set());
  const [command, setCommand] = useState("");
  const [timeoutSeconds, setTimeoutSeconds] = useState(() => String(Math.round(SSH_BATCH_DEFAULT_TIMEOUT_MS / 1000)));
  const [concurrency, setConcurrency] = useState(() => String(SSH_BATCH_DEFAULT_CONCURRENCY));
  const [paramsOpen, setParamsOpen] = useState(false);
  const [helperOpen, setHelperOpen] = useState(false);
  const [commandExpanded, setCommandExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [dangerConfirm, setDangerConfirm] = useState<PendingDangerConfirm>();
  const [outputs, setOutputs] = useState<Record<string, CachedOutput>>({});
  const [loadingKeys, setLoadingKeys] = useState<Record<string, boolean>>({});
  const [waterfallLimit, setWaterfallLimit] = useState(WATERFALL_PAGE_SIZE);

  const seenBatchIdsRef = useRef<Set<string>>(new Set());
  const inFlightRef = useRef<Set<string>>(new Set());
  const outputsRef = useRef<Record<string, CachedOutput>>({});
  outputsRef.current = outputs;

  // 1. 拉取主机与分组清单（与 AI ssh_manage 变更保持同步）
  const refreshHosts = useCallback(async (): Promise<void> => {
    try {
      const result = await window.piDesktop.ssh({ type: "hosts" });
      if (result.kind === "hosts") {
        setHosts(result.hosts);
        setGroups(result.groups);
      }
    } catch {
      // 主机清单暂不可用时不影响回看已有批次结果
    }
  }, []);

  // 2. 拉取批次列表
  const refreshBatches = useCallback(async (): Promise<void> => {
    try {
      const result = await window.piDesktop.ssh({ type: "ssh.batch.list" });
      if (result.kind === "ssh-batches") {
        setBatches(result.batches);
        for (const item of result.batches) seenBatchIdsRef.current.add(item.id);
      }
    } catch (error) {
      setNotice(`读取批量列表失败：${errorMessageOf(error)}`);
    }
  }, []);

  useEffect(() => {
    void refreshHosts();
    void refreshBatches();
  }, [refreshHosts, refreshBatches]);

  useEffect(() => window.piDesktop.onSshHostsChanged?.(() => { void refreshHosts(); }), [refreshHosts]);

  // 增量进度帧：新批次（手动或 AI 发起）自动切过去
  useEffect(() => {
    const unsubscribe = window.piDesktop.onSshBatchProgress?.((incoming) => {
      const isNew = !seenBatchIdsRef.current.has(incoming.id);
      seenBatchIdsRef.current.add(incoming.id);
      setBatches((current) => {
        const rest = current.filter((item) => item.id !== incoming.id);
        return [incoming, ...rest].sort((left, right) => right.createdAt - left.createdAt);
      });
      if (isNew) {
        setActiveBatchId(incoming.id);
        setStatusFilter("all");
        setWaterfallLimit(WATERFALL_PAGE_SIZE);
      } else {
        setActiveBatchId((current) => current || incoming.id);
      }
    });
    return () => unsubscribe?.();
  }, []);

  // 响应外部跳转（聊天卡片点「右侧查看」「看输出」「全页差异对比」，或主机页带入已选主机）
  useEffect(() => {
    if (focusBatchId) {
      setActiveBatchId(focusBatchId);
      setStatusFilter("all");
    }
    if (focusHostId) {
      setSelectedHostId(focusHostId);
    }
    if (initialViewMode) {
      setViewMode(initialViewMode);
    }
    if (initialHostIds && initialHostIds.length > 0) {
      setTargetHostIds(initialHostIds);
    }
  }, [focusBatchId, focusHostId, initialViewMode, initialHostIds, focusToken]);

  // 目标主机裁剪掉已删除的主机
  useEffect(() => {
    if (hosts.length === 0) return;
    const valid = new Set(hosts.map((host) => host.id));
    setTargetHostIds((current) => {
      const filtered = current.filter((id) => valid.has(id));
      return filtered.length === current.length ? current : filtered;
    });
  }, [hosts]);

  const batch = useMemo(
    () => batches.find((item) => item.id === activeBatchId) ?? batches[0],
    [batches, activeBatchId]
  );

  // 若还没手动选过目标主机、且当前有批次，提供顺手的「未选时默认空 + 一键沿用」；
  // 但首次挂载带了 initialHostIds 则保留。
  const hostById = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts]);
  const selectedTargetHosts = useMemo(
    () => targetHostIds.map((id) => hostById.get(id)).filter((item): item is SshHostSummary => Boolean(item)),
    [targetHostIds, hostById]
  );

  // 排序（异常置顶）+ 状态筛选 + 搜索
  const filteredRows = useMemo(() => {
    if (!batch) return [];
    const ordered = sortBatchHostRows(batch.hosts);
    const query = searchText.trim().toLowerCase();
    return ordered.filter((row) => {
      if (statusFilter === "problem" && row.status !== "failed" && row.status !== "error") return false;
      if (statusFilter === "success" && row.status !== "success") return false;
      if (statusFilter === "running" && row.status !== "running" && row.status !== "queued") return false;
      if (!query) return true;
      const hay = `${row.hostName} ${row.endpoint} ${row.preview ?? ""} ${row.error ?? ""}`.toLowerCase();
      return hay.includes(query);
    });
  }, [batch, statusFilter, searchText]);

  const outputGroups = useMemo(() => groupBatchHostRows(filteredRows), [filteredRows]);

  const activeDetailRow = useMemo(() => {
    if (filteredRows.length === 0) return undefined;
    return filteredRows.find((row) => row.hostId === selectedHostId) ?? filteredRows[0];
  }, [filteredRows, selectedHostId]);

  // 按需拉取单台输出（去重 + 带状态版本，终态只拉一次）
  const ensureDetail = useCallback((batchId: string, hostId: string, status: SshBatchHostStatus): void => {
    if (status === "queued" || status === "not-run") return;
    const cacheKey = `${batchId}:${hostId}`;
    const existing = outputsRef.current[cacheKey];
    const isTerminal = status !== "running";
    if (existing && (existing.status === status || (isTerminal && existing.status !== "running"))) return;
    const inflightKey = `${cacheKey}:${status}`;
    if (inFlightRef.current.has(inflightKey)) return;
    inFlightRef.current.add(inflightKey);
    setLoadingKeys((current) => ({ ...current, [cacheKey]: true }));
    void window.piDesktop.ssh({ type: "ssh.batch.detail", batchId, hostId }).then(
      (result) => {
        inFlightRef.current.delete(inflightKey);
        if (result.kind === "ssh-batch-detail" && result.detail.hostId) {
          setOutputs((current) => {
            const next = { ...current };
            delete next[cacheKey];
            next[cacheKey] = {
              stdout: result.detail.stdout ?? "",
              stderr: result.detail.stderr ?? "",
              status
            };
            const keys = Object.keys(next);
            for (const oldKey of keys.slice(0, Math.max(0, keys.length - 64))) {
              delete next[oldKey];
            }
            return next;
          });
        }
        setLoadingKeys((current) => {
          if (!current[cacheKey]) return current;
          const next = { ...current };
          delete next[cacheKey];
          return next;
        });
      },
      () => {
        inFlightRef.current.delete(inflightKey);
        setLoadingKeys((current) => {
          if (!current[cacheKey]) return current;
          const next = { ...current };
          delete next[cacheKey];
          return next;
        });
      }
    );
  }, []);

  // 根据当前视图做「有界按需拉取」：
  // - grouped：只拉每组 1 台样本（最多前 12 组）→ 100 台 3 组仅 3 次 IPC
  // - detail：只拉当前选中的 1 台
  // - waterfall：自动拉前 8 台，其余展示 preview + 点击按需加载
  useEffect(() => {
    if (!batch) return;
    if (viewMode === "grouped") {
      for (const group of outputGroups.slice(0, GROUP_AUTO_FETCH_CAP)) {
        const sample = group.rows[0];
        if (sample) ensureDetail(batch.id, sample.hostId, sample.status);
      }
      return;
    }
    if (viewMode === "detail" && activeDetailRow) {
      ensureDetail(batch.id, activeDetailRow.hostId, activeDetailRow.status);
      return;
    }
    if (viewMode === "waterfall") {
      for (const row of filteredRows.slice(0, WATERFALL_AUTO_FETCH_CAP)) {
        ensureDetail(batch.id, row.hostId, row.status);
      }
    }
  }, [batch, viewMode, outputGroups, activeDetailRow, filteredRows, ensureDetail]);

  // 主机树分桶
  const hostBuckets = useMemo(() => {
    const groupIds = new Set(groups.map((group) => group.id));
    const list: Array<{ key: string; label: string; hosts: SshHostSummary[] }> = groups.map((group) => ({
      key: group.id,
      label: group.name,
      hosts: hosts.filter((host) => host.groupId === group.id)
    }));
    const ungrouped = hosts.filter((host) => !host.groupId || !groupIds.has(host.groupId));
    if (ungrouped.length > 0 || list.length === 0) {
      list.push({ key: "__ungrouped__", label: list.length > 0 ? "未分组" : "全部主机", hosts: ungrouped });
    }
    const q = treeSearch.trim().toLowerCase();
    if (!q) return list;
    return list
      .map((bucket) => {
        if (bucket.label.toLowerCase().includes(q)) return bucket;
        return {
          ...bucket,
          hosts: bucket.hosts.filter((host) =>
            [host.name, host.host, host.username, String(host.port)].some((field) => field.toLowerCase().includes(q))
          )
        };
      })
      .filter((bucket) => bucket.hosts.length > 0);
  }, [hosts, groups, treeSearch]);

  const toggleTargetHost = (hostId: string): void => {
    setTargetHostIds((current) => (current.includes(hostId) ? current.filter((id) => id !== hostId) : [...current, hostId]));
    setFormError("");
  };

  const toggleTargetGroup = (members: readonly SshHostSummary[]): void => {
    const memberIds = members.map((host) => host.id);
    if (memberIds.length === 0) return;
    setTargetHostIds((current) => {
      const set = new Set(current);
      const allSelected = memberIds.every((id) => set.has(id));
      for (const id of memberIds) {
        if (allSelected) set.delete(id);
        else set.add(id);
      }
      return [...set];
    });
    setFormError("");
  };

  const executeBatch = async (
    hostIds: string[],
    cmd: string,
    confirmDangerous: boolean,
    title?: string
  ): Promise<void> => {
    setSubmitting(true);
    setFormError("");
    try {
      const parsedTimeout = Math.round(Number.parseFloat(timeoutSeconds) * 1000) || SSH_BATCH_DEFAULT_TIMEOUT_MS;
      const parsedConcurrency = Math.round(Number.parseFloat(concurrency)) || SSH_BATCH_DEFAULT_CONCURRENCY;
      const result = await window.piDesktop.ssh({
        type: "ssh.batch.start",
        hostIds,
        command: cmd,
        timeoutMs: parsedTimeout,
        concurrency: parsedConcurrency,
        ...(title ? { title } : {}),
        ...(confirmDangerous ? { confirmDangerous: true } : {})
      });
      if (result.kind !== "ssh-batch") throw new Error("主进程没有返回批次摘要");
      seenBatchIdsRef.current.add(result.batch.id);
      setBatches((current) => [result.batch, ...current.filter((item) => item.id !== result.batch.id)]);
      setActiveBatchId(result.batch.id);
      setStatusFilter("all");
      setWaterfallLimit(WATERFALL_PAGE_SIZE);
      setDangerConfirm(undefined);
      setPickerOpen(false);
      // 刻意保留 targetHostIds，方便运维在同一批主机上连续跑多条命令！
      setNotice(`已启动批次（${result.batch.totals.total} 台 · 并发 ${result.batch.concurrency}）`);
    } catch (error) {
      setFormError(errorMessageOf(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitCommand = async (): Promise<void> => {
    if (submitting) return;
    const trimmed = command.trim();
    if (!trimmed) {
      setFormError("请填写要执行的命令");
      return;
    }
    if (targetHostIds.length === 0) {
      setFormError("请至少选择一台目标主机");
      setPickerOpen(true);
      return;
    }
    if (targetHostIds.length > SSH_BATCH_MAX_HOSTS) {
      setFormError(`单批最多 ${SSH_BATCH_MAX_HOSTS} 台主机，当前已选 ${targetHostIds.length} 台`);
      return;
    }
    const hits = detectDangerousCommands(command);
    if (hits.length > 0) {
      setDangerConfirm({ hostIds: [...targetHostIds], command, hits });
      return;
    }
    await executeBatch(targetHostIds, command, false);
  };

  const handleRetryFailed = async (): Promise<void> => {
    if (!batch || busy || batch.status === "running") return;
    const problemIds = batch.hosts.filter((row) => row.status === "failed" || row.status === "error").map((row) => row.hostId);
    if (problemIds.length === 0) return;
    const hits = detectDangerousCommands(batch.command);
    if (hits.length > 0) {
      setDangerConfirm({
        hostIds: problemIds,
        command: batch.command,
        hits,
        title: `重试异常（${problemIds.length} 台）`
      });
      return;
    }
    await executeBatch(problemIds, batch.command, false, `重试异常（${problemIds.length} 台）`);
  };

  const handleCancelBatch = async (): Promise<void> => {
    if (!batch || busy || batch.status !== "running") return;
    setBusy(true);
    try {
      await window.piDesktop.ssh({ type: "ssh.batch.cancel", batchId: batch.id });
      await refreshBatches();
    } catch (error) {
      setNotice(`取消失败：${errorMessageOf(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleClearBatch = async (batchId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await window.piDesktop.ssh({ type: "ssh.batch.clear", batchId });
      setOutputs((current) => {
        const prefix = `${batchId}:`;
        let changed = false;
        const next: typeof current = {};
        for (const [k, v] of Object.entries(current)) {
          if (k.startsWith(prefix)) changed = true;
          else next[k] = v;
        }
        return changed ? next : current;
      });
      if (activeBatchId === batchId) setActiveBatchId("");
      await refreshBatches();
    } catch (error) {
      setNotice(`删除批次失败：${errorMessageOf(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const copySummary = (): void => {
    if (!batch) return;
    const totals = batch.totals;
    const lines = [
      `批量执行 ${batch.title} · ${SSH_BATCH_STATUS_LABELS[batch.status]}（成功 ${totals.success} / 失败 ${totals.failed} / 出错 ${totals.error} / 共 ${totals.total}）`,
      `命令：${batch.command}`,
      ...batch.hosts.map((row) => `- ${row.hostName}（${row.endpoint}）· ${SSH_BATCH_HOST_STATUS_LABELS[row.status]}${row.exitCode !== null ? ` · 退出码 ${row.exitCode}` : ""} · ${describeBatchHostRow(row)}`)
    ];
    void navigator.clipboard?.writeText(lines.join("\n")).then(
      () => setNotice("已复制整批执行汇总"),
      () => setNotice("无法访问剪贴板")
    );
  };

  const copyHostOutput = (row: SshBatchHostRow): void => {
    if (!batch) return;
    const cached = outputs[`${batch.id}:${row.hostId}`];
    const text = [
      `批量执行 ${batch.title}`,
      `${row.hostName}（${row.endpoint}）· ${SSH_BATCH_HOST_STATUS_LABELS[row.status]}${row.exitCode !== null ? ` · 退出码 ${row.exitCode}` : ""}${row.durationMs !== undefined ? ` · ${formatBatchDuration(row.durationMs)}` : ""}`,
      cached?.stdout ? `--- stdout ---\n${cached.stdout}` : "",
      cached?.stderr ? `--- stderr ---\n${cached.stderr}` : "",
      !cached?.stdout && !cached?.stderr ? describeBatchHostRow(row) : ""
    ].filter(Boolean).join("\n");
    void navigator.clipboard?.writeText(text).then(
      () => setNotice(`已复制 ${row.hostName} 的输出`),
      () => setNotice("无法访问剪贴板")
    );
  };

  const openHostTerminal = (hostId: string): void => {
    const found = hostById.get(hostId);
    if (!found) {
      setNotice("该主机已被删除，无法打开终端");
      return;
    }
    onOpenHost?.(found);
  };

  const adoptBatchHosts = (): void => {
    if (!batch) return;
    const validIds = batch.hosts.map((row) => row.hostId).filter((id) => hostById.has(id));
    if (validIds.length === 0) {
      setNotice("该批次的主机已不在当前主机库中");
      return;
    }
    setTargetHostIds(validIds);
    setCommand(batch.command);
    setNotice(`已载入该批次的 ${validIds.length} 台主机与命令`);
  };

  const askAiForCommand = (): void => {
    if (!onSendToChat) return;
    const names = selectedTargetHosts.slice(0, 6).map((host) => host.name).join("、");
    const targetDesc = selectedTargetHosts.length > 0
      ? `${selectedTargetHosts.length} 台主机（${names}${selectedTargetHosts.length > 6 ? " 等" : ""}）`
      : "多台 Linux 主机";
    onSendToChat(`请帮我写一条适合在 ${targetDesc} 上通过 ssh_batch 并行执行的只读排查命令，目标需求是：`);
  };

  const running = batch?.status === "running";
  const totals = batch?.totals;
  const problemCount = (totals?.failed ?? 0) + (totals?.error ?? 0);
  const runningCount = (totals?.running ?? 0) + (totals?.queued ?? 0);

  // ——— 子渲染块：危险命令二次确认卡片（手动执行与重试异常共用）———
  const renderDangerConfirm = (): ReactNode => {
    if (!dangerConfirm) return null;
    const names = dangerConfirm.hostIds
      .slice(0, 3)
      .map((id) => hostById.get(id)?.name ?? id)
      .join("、");
    return (
      <div className="ssh-batch-confirm ssh-wb-confirm" role="alertdialog" aria-label="危险命令确认">
        <div className="ssh-batch-confirm-head">
          <TriangleAlert size={15} />
          <strong>该命令被判定为危险操作，请确认</strong>
        </div>
        <ul>{dangerConfirm.hits.map((hit) => <li key={hit}>{hit}</li>)}</ul>
        <p>
          将在 <strong>{dangerConfirm.hostIds.length}</strong> 台主机上执行：{names}
          {dangerConfirm.hostIds.length > 3 ? ` 等 ${dangerConfirm.hostIds.length} 台` : ""}
        </p>
        <pre>{dangerConfirm.command}</pre>
        <div className="ssh-form-actions">
          <button
            type="button"
            className="primary-button danger"
            disabled={submitting}
            onClick={() => void executeBatch(dangerConfirm.hostIds, dangerConfirm.command, true, dangerConfirm.title)}
          >
            确认执行
          </button>
          <button type="button" className="ghost-button" onClick={() => setDangerConfirm(undefined)}>再想想</button>
        </div>
      </div>
    );
  };

  // ——— 子渲染块：AI/常用命令快捷抽屉 ———
  const renderCommandHelper = (): ReactNode => {
    if (!helperOpen) return null;
    return (
      <div className="ssh-wb-helper">
        <div className="ssh-wb-helper-head">
          <span><Sparkles size={12} />快捷命令模板 / AI 生成（仅填进输入框，确认后再执行）</span>
          <button type="button" className="ghost-button ghost-icon" onClick={() => setHelperOpen(false)} aria-label="收起快捷命令">
            <X size={12} />
          </button>
        </div>
        <div className="ssh-wb-helper-chips">
          {COMMAND_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="ghost-button"
              title={preset.command}
              onClick={() => {
                setCommand(preset.command);
                setFormError("");
                setHelperOpen(false);
              }}
            >
              {preset.label}
            </button>
          ))}
          {onSendToChat && (
            <button type="button" className="ghost-button ssh-wb-ai-btn" onClick={askAiForCommand}>
              <Sparkles size={12} />在对话里让 AI 写命令
            </button>
          )}
        </div>
      </div>
    );
  };

  // ——— 子渲染块：进度条 + 筛选 + 视图切换 + 结果主体 ———
  const renderResultWorkspace = (): ReactNode => {
    if (!batch || !totals) {
      return (
        <div className="ssh-wb-empty">
          <Layers size={28} />
          <strong>还没有批量执行记录</strong>
          <p>在上方选择目标主机并输入命令，或在左侧让 AI 调用 <code>ssh_batch</code> 发起多机巡检；这里会实时按输出差异归类展示。</p>
        </div>
      );
    }

    const okPct = totals.total === 0 ? 0 : Math.round((totals.success / totals.total) * 100);
    const problemPct = totals.total === 0 ? 0 : Math.round((problemCount / totals.total) * 100);
    const runningPct = totals.total === 0 ? 0 : Math.round((totals.running / totals.total) * 100);
    const source = batch.source ?? "manual";
    const isMultiline = batch.command.includes("\n") || batch.command.length > 96;

    return (
      <div className="ssh-wb-results-inner">
        {/* 当前批次概况条 */}
        <div className="ssh-wb-batch-meta">
          <div className="ssh-wb-batch-meta-top">
            <div className="ssh-wb-batch-title">
              <span className={`ssh-batch-source-badge ${source}`}>{SSH_BATCH_SOURCE_LABELS[source]}</span>
              <span className={`ssh-wb-status-pill ${batch.status}`}>
                {running ? <LoaderCircle size={11} className="spinning" /> : batch.status === "finished" ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
                {SSH_BATCH_STATUS_LABELS[batch.status]}
              </span>
              <strong title={batch.title}>{batch.title}</strong>
            </div>
            <div className="ssh-wb-batch-meta-actions">
              {!running && problemCount > 0 && (
                <button type="button" className="ghost-button danger" disabled={submitting || busy} onClick={() => void handleRetryFailed()}>
                  <RotateCw size={12} />重试异常（{problemCount}）
                </button>
              )}
              {running && (
                <button type="button" className="ghost-button danger" disabled={busy} onClick={() => void handleCancelBatch()}>
                  <Square size={11} />取消
                </button>
              )}
              <button type="button" className="ghost-button" onClick={adoptBatchHosts} title="将该批次的主机与命令载入上方输入框">
                沿用主机
              </button>
              <button type="button" className="ghost-button" onClick={copySummary}>
                <Copy size={12} />复制汇总
              </button>
              {!running && (
                <button type="button" className="ghost-button ghost-icon" disabled={busy} onClick={() => void handleClearBatch(batch.id)} title="删除该批次记录" aria-label="删除批次">
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="ssh-wb-cmd-preview">
            <code className={commandExpanded ? "expanded" : undefined} title={batch.command}>
              $ {commandExpanded ? batch.command : commandHead(batch.command, 110)}
            </code>
            {isMultiline && (
              <button type="button" className="ssh-wb-cmd-toggle" onClick={() => setCommandExpanded((value) => !value)}>
                {commandExpanded ? "收起" : "展开全文"}
              </button>
            )}
          </div>

          {/* 分段进度条（绿成功 / 红异常 / 蓝执行中） */}
          <div className="ssh-wb-meter-wrap">
            <div className="ssh-wb-meter" aria-hidden="true">
              {okPct > 0 && <span className="seg-ok" style={{ width: `${okPct}%` }} />}
              {problemPct > 0 && <span className="seg-problem" style={{ width: `${problemPct}%` }} />}
              {runningPct > 0 && <span className="seg-running" style={{ width: `${runningPct}%` }} />}
            </div>
            <div className="ssh-wb-meter-stats">
              <span>
                {totals.done}/{totals.total} · <em className="ok">成功 {totals.success}</em>
                {problemCount > 0 ? <> · <em className="problem">异常 {problemCount}</em></> : null}
                {totals.canceled > 0 ? ` · 取消 ${totals.canceled}` : ""}
                {totals.notRun > 0 ? ` · 未执行 ${totals.notRun}` : ""}
              </span>
              <span>
                并发 {batch.concurrency} · <BatchElapsed createdAt={batch.createdAt} endedAt={batch.endedAt} running={running} />
              </span>
            </div>
          </div>

          {/* 状态筛选 + 搜索 + 三视图切换 */}
          <div className="ssh-wb-toolbar-row">
            <div className="ssh-wb-filter-pills" role="group" aria-label="按状态筛选主机">
              <button type="button" className={`ssh-wb-pill${statusFilter === "all" ? " active" : ""}`} onClick={() => setStatusFilter("all")}>
                全部 {totals.total}
              </button>
              <button type="button" className={`ssh-wb-pill problem${statusFilter === "problem" ? " active" : ""}`} onClick={() => setStatusFilter("problem")}>
                异常 {problemCount}
              </button>
              <button type="button" className={`ssh-wb-pill ok${statusFilter === "success" ? " active" : ""}`} onClick={() => setStatusFilter("success")}>
                成功 {totals.success}
              </button>
              {runningCount > 0 && (
                <button type="button" className={`ssh-wb-pill running${statusFilter === "running" ? " active" : ""}`} onClick={() => setStatusFilter("running")}>
                  进行中 {runningCount}
                </button>
              )}
            </div>

            <div className="ssh-wb-right-controls">
              <label className="ssh-wb-search">
                <Search size={12} />
                <input
                  type="text"
                  value={searchText}
                  aria-label="搜索主机或输出摘要"
                  placeholder="搜主机 / 摘要…"
                  onChange={(event) => setSearchText(event.target.value)}
                />
                {searchText && (
                  <button type="button" className="ssh-wb-search-clear" onClick={() => setSearchText("")} aria-label="清除搜索">
                    <X size={11} />
                  </button>
                )}
              </label>
              <div className="ssh-wb-view-switch" role="group" aria-label="结果视图切换">
                <button
                  type="button"
                  aria-pressed={viewMode === "grouped"}
                  className={viewMode === "grouped" ? "active" : undefined}
                  onClick={() => setViewMode("grouped")}
                  title="相同输出自动合并归类，快速发现异常与差异"
                >
                  <Layers size={12} />差异归类
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "waterfall"}
                  className={viewMode === "waterfall" ? "active" : undefined}
                  onClick={() => setViewMode("waterfall")}
                  title="多台主机卡片同屏展开对比"
                >
                  <LayoutGrid size={12} />瀑布对比
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "detail"}
                  className={viewMode === "detail" ? "active" : undefined}
                  onClick={() => setViewMode("detail")}
                  title="左侧主机列表 + 右侧完整 stdout/stderr"
                >
                  <List size={12} />单机详情
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 结果内容区（无嵌套 220px 限高陷阱，占满剩余高度） */}
        {filteredRows.length === 0 ? (
          <div className="ssh-wb-empty-filter">当前筛选条件下没有匹配的主机。</div>
        ) : viewMode === "grouped" ? (
          <div className="ssh-wb-grouped-list">
            <div className="ssh-wb-grouped-summary">
              <span>
                {filteredRows.length} 台主机已按输出指纹归并为 <strong>{outputGroups.length} 组</strong>
                {outputGroups.length < filteredRows.length ? "（输出一致已自动折叠，异常置顶）" : ""}
              </span>
              {onSendToChat && (
                <button
                  type="button"
                  className="ghost-button ssh-wb-ai-btn"
                  onClick={() => onSendToChat(buildDiffSummaryPrompt(batch, outputGroups, outputs))}
                >
                  <Sparkles size={12} />让 AI 汇总差异
                </button>
              )}
            </div>
            {outputGroups.map((group) => {
              const sample = group.rows[0]!;
              const cacheKey = `${batch.id}:${group.sampleHostId}`;
              const cached = outputs[cacheKey];
              const loading = Boolean(loadingKeys[cacheKey]) && !cached;
              const body = combinedOutputText(sample, cached);
              return (
                <article key={group.key} className={`ssh-wb-group-card${group.isProblem ? " is-problem" : ""}`}>
                  <header className="ssh-wb-group-card-head">
                    <div className="ssh-wb-group-card-hosts">
                      <span className={`ssh-wb-group-badge ${group.status}`}>
                        <span className={`ssh-batch-dot ${group.status}`} aria-hidden="true" />
                        {SSH_BATCH_HOST_STATUS_LABELS[group.status]} · {group.rows.length} 台
                        {group.rows.length > 1 && group.status !== "running" && group.status !== "queued" ? "一致" : ""}
                      </span>
                      {group.rows.map((row) => (
                        <button
                          key={row.hostId}
                          type="button"
                          className="ssh-wb-host-chip"
                          title={`查看 ${row.hostName}（${row.endpoint}）的单机完整输出`}
                          onClick={() => {
                            setSelectedHostId(row.hostId);
                            setViewMode("detail");
                          }}
                        >
                          {row.hostName}
                        </button>
                      ))}
                    </div>
                    <div className="ssh-wb-group-card-actions">
                      {!cached && !loading && sample.status !== "queued" && sample.status !== "not-run" && (
                        <button
                          type="button"
                          className="ghost-button"
                          onClick={() => ensureDetail(batch.id, sample.hostId, sample.status)}
                        >
                          加载输出
                        </button>
                      )}
                      {group.isProblem && onSendToChat && (
                        <button
                          type="button"
                          className="ghost-button danger"
                          onClick={() => onSendToChat(buildHostDiagnosePrompt(batch, group.rows, cached))}
                        >
                          <Sparkles size={12} />交给 AI 排查
                        </button>
                      )}
                      {group.rows.length === 1 && onOpenHost && (
                        <button type="button" className="ghost-button" onClick={() => openHostTerminal(sample.hostId)}>
                          <Terminal size={12} />终端
                        </button>
                      )}
                      <button type="button" className="ghost-button ghost-icon" title="复制该组样本输出" aria-label="复制输出" onClick={() => copyHostOutput(sample)}>
                        <Copy size={12} />
                      </button>
                    </div>
                  </header>
                  <pre className={`ssh-wb-pre${group.isProblem ? " is-problem" : ""}`} tabIndex={0}>
                    {loading ? "正在读取代表输出…" : (body || group.preview || (sample.status === "running" ? "正在执行…" : "（无输出）"))}
                  </pre>
                </article>
              );
            })}
          </div>
        ) : viewMode === "waterfall" ? (
          <div className="ssh-wb-waterfall-wrap">
            <div className={`ssh-wb-waterfall${fullscreen ? " wide" : ""}`}>
              {filteredRows.slice(0, waterfallLimit).map((row) => {
                const cacheKey = `${batch.id}:${row.hostId}`;
                const cached = outputs[cacheKey];
                const loading = Boolean(loadingKeys[cacheKey]) && !cached;
                const isProblem = row.status === "failed" || row.status === "error";
                const body = combinedOutputText(row, cached);
                return (
                  <article key={row.hostId} className={`ssh-wb-card${isProblem ? " is-problem" : ""}`}>
                    <header className="ssh-wb-card-head">
                      <div className="ssh-wb-card-title">
                        <span className={`ssh-batch-dot ${row.status}`} aria-hidden="true" />
                        <strong title={row.endpoint}>{row.hostName}</strong>
                        <span className={`ssh-wb-mini-state ${row.status}`}>{SSH_BATCH_HOST_STATUS_LABELS[row.status]}</span>
                      </div>
                      <div className="ssh-wb-card-actions">
                        {row.durationMs !== undefined && <small>{formatBatchDuration(row.durationMs)}</small>}
                        {isProblem && onSendToChat && (
                          <button type="button" className="ghost-button danger" onClick={() => onSendToChat(buildHostDiagnosePrompt(batch, [row], cached))}>
                            <Sparkles size={11} />AI查
                          </button>
                        )}
                        <button
                          type="button"
                          className="ghost-button"
                          onClick={() => {
                            setSelectedHostId(row.hostId);
                            setViewMode("detail");
                          }}
                        >
                          详情
                        </button>
                        {onOpenHost && (
                          <button type="button" className="ghost-button ghost-icon" title="打开终端" aria-label={`打开 ${row.hostName} 终端`} onClick={() => openHostTerminal(row.hostId)}>
                            <Terminal size={12} />
                          </button>
                        )}
                      </div>
                    </header>
                    <pre className={`ssh-wb-pre compact${isProblem ? " is-problem" : ""}`} tabIndex={0}>
                      {loading ? "正在读取输出…" : (body || row.preview || describeBatchHostRow(row))}
                    </pre>
                    {!cached && !loading && row.status !== "queued" && row.status !== "not-run" && (row.stdoutChars > 0 || row.stderrChars > 0) && (
                      <button
                        type="button"
                        className="ssh-wb-card-load"
                        onClick={() => ensureDetail(batch.id, row.hostId, row.status)}
                      >
                        展开完整输出（{row.stdoutChars + row.stderrChars} 字符）
                      </button>
                    )}
                  </article>
                );
              })}
            </div>
            {filteredRows.length > waterfallLimit && (
              <div className="ssh-wb-load-more">
                <button type="button" className="ghost-button" onClick={() => setWaterfallLimit((limit) => limit + WATERFALL_PAGE_SIZE)}>
                  加载更多主机（剩余 {filteredRows.length - waterfallLimit} 台）
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="ssh-wb-detail-split">
            <ul className="ssh-wb-detail-list">
              {filteredRows.map((row) => {
                const selected = activeDetailRow?.hostId === row.hostId;
                const isProblem = row.status === "failed" || row.status === "error";
                return (
                  <li key={row.hostId}>
                    <button
                      type="button"
                      className={`ssh-wb-detail-row${selected ? " active" : ""}${isProblem ? " is-problem" : ""}`}
                      aria-pressed={selected}
                      onClick={() => setSelectedHostId(row.hostId)}
                    >
                      <span className={`ssh-batch-dot ${row.status}`} aria-hidden="true" />
                      <strong>{row.hostName}</strong>
                      <span className={`ssh-wb-mini-state ${row.status}`}>{SSH_BATCH_HOST_STATUS_LABELS[row.status]}</span>
                      <span className="ssh-wb-detail-row-dur">{row.durationMs !== undefined ? formatBatchDuration(row.durationMs) : ""}</span>
                      <span className="ssh-wb-detail-row-preview" title={row.preview || describeBatchHostRow(row)}>
                        {row.preview || describeBatchHostRow(row)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="ssh-wb-detail-pane">
              {activeDetailRow ? (() => {
                const cacheKey = `${batch.id}:${activeDetailRow.hostId}`;
                const cached = outputs[cacheKey];
                const loading = Boolean(loadingKeys[cacheKey]) && !cached;
                return (
                  <>
                    <header className="ssh-wb-detail-head">
                      <div className="ssh-wb-detail-host">
                        <div className="ssh-wb-detail-host-line">
                          <span className={`ssh-batch-dot ${activeDetailRow.status}`} aria-hidden="true" />
                          <strong>{activeDetailRow.hostName}</strong>
                          <span className={`ssh-wb-mini-state ${activeDetailRow.status}`}>
                            {SSH_BATCH_HOST_STATUS_LABELS[activeDetailRow.status]}
                            {activeDetailRow.exitCode !== null && activeDetailRow.status !== "error" ? ` · 退出码 ${activeDetailRow.exitCode}` : ""}
                          </span>
                        </div>
                        <small>
                          {activeDetailRow.endpoint}
                          {activeDetailRow.durationMs !== undefined ? ` · ${formatBatchDuration(activeDetailRow.durationMs)}` : ""}
                          {` · ${activeDetailRow.stdoutChars} 字符 stdout / ${activeDetailRow.stderrChars} 字符 stderr`}
                          {activeDetailRow.truncated ? " · 已截尾" : ""}
                        </small>
                      </div>
                      <div className="ssh-wb-detail-actions">
                        {onSendToChat && (
                          <button
                            type="button"
                            className="ghost-button ssh-wb-ai-btn"
                            onClick={() => onSendToChat(buildHostDiagnosePrompt(batch, [activeDetailRow], cached))}
                          >
                            <Sparkles size={12} />发给 AI 分析
                          </button>
                        )}
                        <button type="button" className="ghost-button" onClick={() => copyHostOutput(activeDetailRow)}>
                          <Copy size={12} />复制
                        </button>
                        {onOpenHost && (
                          <button type="button" className="ghost-button" onClick={() => openHostTerminal(activeDetailRow.hostId)}>
                            <Terminal size={12} />打开终端
                          </button>
                        )}
                      </div>
                    </header>
                    <div className="ssh-wb-detail-body">
                      {activeDetailRow.error && (
                        <div className="ssh-wb-error-banner">{activeDetailRow.error}</div>
                      )}
                      <div className="ssh-wb-output-section">
                        <span>stdout</span>
                        <pre className="ssh-wb-pre full" tabIndex={0} aria-label={`${activeDetailRow.hostName} 的标准输出`}>
                          {loading ? "正在读取输出…" : (cached?.stdout || (activeDetailRow.status === "running" ? "正在执行…" : "（无标准输出）"))}
                        </pre>
                      </div>
                      {cached?.stderr ? (
                        <div className="ssh-wb-output-section">
                          <span className="stderr-label">stderr</span>
                          <pre className="ssh-wb-pre full is-problem" tabIndex={0} aria-label={`${activeDetailRow.hostName} 的错误输出`}>
                            {cached.stderr}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                  </>
                );
              })() : null}
            </div>
          </div>
        )}
      </div>
    );
  };

  // ——— 主机分组树（全页三栏左栏 & 分屏选机弹层共用）———
  const renderHostTree = (): ReactNode => (
    <div className="ssh-wb-tree-body">
      <div className="ssh-wb-tree-head">
        <strong>目标主机</strong>
        <span className="ssh-wb-tree-count">已选 {targetHostIds.length}/{hosts.length}</span>
      </div>
      <div className="ssh-wb-tree-controls">
        <label className="ssh-wb-search">
          <Search size={12} />
          <input
            type="text"
            value={treeSearch}
            placeholder="过滤主机 / 分组…"
            aria-label="过滤目标主机"
            onChange={(event) => setTreeSearch(event.target.value)}
          />
        </label>
        {targetHostIds.length > 0 && (
          <button type="button" className="ghost-button" onClick={() => setTargetHostIds([])}>清空</button>
        )}
      </div>
      {hosts.length === 0 ? (
        <p className="ssh-wb-muted">暂无 SSH 主机，请先在「SSH 主机」页新建主机。</p>
      ) : (
        <div className="ssh-wb-tree-groups">
          {hostBuckets.map((bucket) => {
            const selectedCount = bucket.hosts.filter((host) => targetHostIds.includes(host.id)).length;
            const allSelected = bucket.hosts.length > 0 && selectedCount === bucket.hosts.length;
            const someSelected = selectedCount > 0 && !allSelected;
            const collapsed = !treeSearch.trim() && collapsedTreeGroups.has(bucket.key);
            return (
              <div key={bucket.key} className="ssh-wb-tree-group">
                <div className="ssh-wb-tree-group-head">
                  <input
                    type="checkbox"
                    className="ssh-group-select"
                    aria-label={`全选分组 ${bucket.label}`}
                    checked={allSelected}
                    ref={(el) => { if (el) el.indeterminate = someSelected; }}
                    onChange={() => toggleTargetGroup(bucket.hosts)}
                  />
                  <button
                    type="button"
                    className="ssh-wb-tree-group-toggle"
                    onClick={() => setCollapsedTreeGroups((current) => {
                      const next = new Set(current);
                      if (next.has(bucket.key)) next.delete(bucket.key);
                      else next.add(bucket.key);
                      return next;
                    })}
                  >
                    {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    <Folder size={12} />
                    <span>{bucket.label}</span>
                    <small>{selectedCount}/{bucket.hosts.length}</small>
                  </button>
                </div>
                {!collapsed && (
                  <ul className="ssh-wb-tree-hosts">
                    {bucket.hosts.map((host) => (
                      <li key={host.id}>
                        <label className={targetHostIds.includes(host.id) ? "selected" : undefined}>
                          <input
                            type="checkbox"
                            className="ssh-host-select"
                            checked={targetHostIds.includes(host.id)}
                            onChange={() => toggleTargetHost(host.id)}
                          />
                          <span className="ssh-wb-tree-host-name">{host.name}</span>
                          <small>{host.host}</small>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  // ——— 全屏三栏大屏布局 ———
  if (fullscreen) {
    return (
      <div className="ssh-batch-workbench is-fullscreen" data-pane="ssh-batch">
        <header className="ssh-wb-top">
          <div className="ssh-wb-top-title">
            <strong>SSH 批量工作台</strong>
            <span className="ssh-wb-mode-tag">全页三栏 · AI 与手动批次同源</span>
          </div>
          <div className="ssh-wb-top-actions">
            {batch && onSendToChat && (
              <button
                type="button"
                className="ghost-button ssh-wb-ai-btn"
                onClick={() => onSendToChat(buildDiffSummaryPrompt(batch, outputGroups, outputs))}
              >
                <Sparkles size={13} />把异常/差异带回 AI 分析
              </button>
            )}
            <button type="button" className="ghost-button ghost-icon" onClick={() => void refreshBatches()} title="刷新批次列表" aria-label="刷新批次列表">
              <RefreshCw size={13} />
            </button>
            {onToggleFullscreen && (
              <button type="button" className="primary-button" onClick={onToggleFullscreen}>
                <Minimize2 size={13} />还原分屏
              </button>
            )}
          </div>
        </header>

        {notice && (
          <div className="ssh-wb-notice" role="status">
            <span>{notice}</span>
            <button type="button" className="ghost-button ghost-icon" onClick={() => setNotice("")} aria-label="关闭提示"><X size={12} /></button>
          </div>
        )}

        <div className="ssh-wb-three-col">
          <aside className="ssh-wb-col-tree">{renderHostTree()}</aside>

          <section className="ssh-wb-col-compose">
            <form className="ssh-wb-compose-form" onSubmit={(event) => { event.preventDefault(); void handleSubmitCommand(); }}>
              <div className="ssh-wb-compose-head">
                <strong>命令编排</strong>
                <button type="button" className="ghost-button ssh-wb-ai-btn" onClick={() => setHelperOpen((value) => !value)}>
                  <Sparkles size={12} />AI / 常用命令
                </button>
              </div>
              {renderCommandHelper()}
              <textarea
                rows={4}
                value={command}
                placeholder="输入要并行执行的命令（Ctrl+Enter 快速执行）&#10;例：df -h / && uptime"
                onChange={(event) => { setCommand(event.target.value); setFormError(""); }}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                    event.preventDefault();
                    void handleSubmitCommand();
                  }
                }}
              />
              <div className="ssh-wb-params-row">
                <label>
                  <span>超时(秒)</span>
                  <input value={timeoutSeconds} inputMode="numeric" onChange={(event) => setTimeoutSeconds(event.target.value)} />
                </label>
                <label>
                  <span>并发(≤{SSH_BATCH_MAX_CONCURRENCY})</span>
                  <input value={concurrency} inputMode="numeric" onChange={(event) => setConcurrency(event.target.value)} />
                </label>
              </div>
              {formError && <div className="ssh-form-error" role="alert">{formError}</div>}
              <button type="submit" className="primary-button ssh-wb-run-btn" disabled={submitting}>
                {submitting ? <LoaderCircle size={13} className="spinning" /> : <Play size={13} />}
                开始执行（{targetHostIds.length} 台）
              </button>
            </form>
            {renderDangerConfirm()}

            <div className="ssh-wb-history">
              <div className="ssh-wb-history-head">
                <strong>全部批次</strong>
                <small>{batches.length} 条</small>
              </div>
              {batches.length === 0 ? (
                <p className="ssh-wb-muted">暂无执行批次</p>
              ) : (
                <ul className="ssh-wb-history-list">
                  {batches.map((item) => {
                    const src = item.source ?? "manual";
                    const probs = item.totals.failed + item.totals.error;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          className={`ssh-wb-history-item${batch?.id === item.id ? " active" : ""}`}
                          onClick={() => {
                            setActiveBatchId(item.id);
                            setStatusFilter("all");
                            setWaterfallLimit(WATERFALL_PAGE_SIZE);
                          }}
                        >
                          <div className="ssh-wb-history-item-top">
                            <span className={`ssh-batch-source-badge ${src}`}>{SSH_BATCH_SOURCE_LABELS[src]}</span>
                            <span className="ssh-wb-history-time">{formatClock(item.createdAt)}</span>
                            <span className={`ssh-wb-history-ratio${probs > 0 ? " problem" : " ok"}`}>
                              {item.totals.success}/{item.totals.total}
                            </span>
                          </div>
                          <code className="ssh-wb-history-cmd">{commandHead(item.command, 60)}</code>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          <section className="ssh-wb-col-results">{renderResultWorkspace()}</section>
        </div>
      </div>
    );
  }

  // ——— 默认分屏模式（右侧独立控制台 Tab，与左侧聊天区并排）———
  return (
    <div className="ssh-batch-workbench is-split" data-pane="ssh-batch">
      <div className="ssh-wb-split-header">
        {/* 目标主机胶囊条 + 展开全页入口 */}
        <div className="ssh-wb-targets-row">
          <div className="ssh-wb-target-chips">
            <span className="ssh-wb-targets-label">目标（{selectedTargetHosts.length}）</span>
            {selectedTargetHosts.slice(0, 4).map((host) => (
              <span key={host.id} className="ssh-wb-target-chip">
                {host.name}
                <button type="button" onClick={() => toggleTargetHost(host.id)} aria-label={`移除 ${host.name}`}>
                  <X size={10} />
                </button>
              </span>
            ))}
            {selectedTargetHosts.length > 4 && (
              <span className="ssh-wb-target-more">+{selectedTargetHosts.length - 4} 台</span>
            )}
            <button type="button" className="ghost-button ssh-wb-pick-btn" onClick={() => setPickerOpen((value) => !value)}>
              {pickerOpen ? "收起选机" : "+ 选分组/主机"}
            </button>
          </div>
          <div className="ssh-wb-split-top-actions">
            <button type="button" className="ghost-button ghost-icon" onClick={() => void refreshBatches()} title="刷新批次状态" aria-label="刷新批次状态">
              <RefreshCw size={12} />
            </button>
            {onToggleFullscreen && (
              <button type="button" className="ghost-button ssh-wb-expand-btn" onClick={onToggleFullscreen} title="展开为全页三栏宽屏工作台">
                <Maximize2 size={12} />展开全页
              </button>
            )}
          </div>
        </div>

        {pickerOpen && <div className="ssh-wb-split-picker">{renderHostTree()}</div>}

        {/* 连续命令输入条（支持直接敲回车连发，执行后不清空目标主机） */}
        <form className="ssh-wb-inline-compose" onSubmit={(event) => { event.preventDefault(); void handleSubmitCommand(); }}>
          <div className="ssh-wb-cmd-input-wrap">
            <span className="ssh-wb-prompt-mark" aria-hidden="true">$</span>
            <input
              type="text"
              value={command}
              aria-label="批量执行命令"
              placeholder="输入命令并行执行（不污染对话，执行后保留已选主机）"
              onChange={(event) => { setCommand(event.target.value); setFormError(""); }}
            />
            <button type="button" className="ssh-wb-inline-ai" onClick={() => setHelperOpen((value) => !value)} title="常用模板 / AI 写命令">
              <Sparkles size={12} />AI写命令
            </button>
          </div>
          <button
            type="button"
            className={`ghost-button ghost-icon${paramsOpen ? " active" : ""}`}
            title="设置单台超时与并发数"
            aria-label="设置超时与并发"
            onClick={() => setParamsOpen((value) => !value)}
          >
            <SlidersHorizontal size={13} />
          </button>
          <button type="submit" className="primary-button" disabled={submitting}>
            {submitting ? <LoaderCircle size={13} className="spinning" /> : <Play size={13} />}执行
          </button>
        </form>

        {paramsOpen && (
          <div className="ssh-wb-params-row compact">
            <label>
              <span>单台超时(秒)</span>
              <input value={timeoutSeconds} inputMode="numeric" onChange={(event) => setTimeoutSeconds(event.target.value)} />
            </label>
            <label>
              <span>并发(≤{SSH_BATCH_MAX_CONCURRENCY})</span>
              <input value={concurrency} inputMode="numeric" onChange={(event) => setConcurrency(event.target.value)} />
            </label>
          </div>
        )}

        {renderCommandHelper()}
        {formError && <div className="ssh-form-error" role="alert">{formError}</div>}
        {renderDangerConfirm()}

        {/* 历史批次快捷切换条（标注 AI / 手动） */}
        {batches.length > 0 && (
          <div className="ssh-wb-batch-strip" aria-label="最近批次">
            <span className="ssh-wb-strip-label">批次：</span>
            {batches.slice(0, 5).map((item) => {
              const src = item.source ?? "manual";
              const probs = item.totals.failed + item.totals.error;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`ssh-wb-batch-chip${batch?.id === item.id ? " active" : ""}`}
                  title={`${item.title}\n$ ${item.command}`}
                  onClick={() => {
                    setActiveBatchId(item.id);
                    setStatusFilter("all");
                    setWaterfallLimit(WATERFALL_PAGE_SIZE);
                  }}
                >
                  <span className={`ssh-batch-source-badge ${src}`}>{SSH_BATCH_SOURCE_LABELS[src]}</span>
                  <span>{formatClock(item.createdAt)}</span>
                  <em className={probs > 0 ? "problem" : "ok"}>{item.totals.success}/{item.totals.total}</em>
                </button>
              );
            })}
          </div>
        )}

        {notice && (
          <div className="ssh-wb-notice" role="status">
            <span>{notice}</span>
            <button type="button" className="ghost-button ghost-icon" onClick={() => setNotice("")} aria-label="关闭提示"><X size={12} /></button>
          </div>
        )}
      </div>

      <div className="ssh-wb-split-body">{renderResultWorkspace()}</div>
    </div>
  );
}
