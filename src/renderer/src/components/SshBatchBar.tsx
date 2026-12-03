import { CheckCircle2, ChevronDown, ChevronRight, Copy, LoaderCircle, RotateCw, Square, Terminal, X, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  SSH_BATCH_HOST_STATUS_LABELS,
  SSH_BATCH_STATUS_LABELS,
  describeBatchHostRow,
  detectDangerousCommands,
  type SshBatchHostRow,
  type SshBatchSummary
} from "../../../shared/ssh-batch";

/**
 * SSH 批量执行状态栏（挂在 SSH 面板底部的 sticky 小条，**不开终端标签**）。
 *
 * 数据来源三条，各管一段：
 * 1. `ssh { type: "ssh.batch.list" }`：挂载/重开面板时的基准（批次存在主进程内存里，
 *    所以关掉再打开面板仍能看到上一批结果——这是「不开 tab 也要能回看」的前提）；
 * 2. `onSshBatchProgress`：执行期间的**增量推送**（每台状态变化一帧，只带行摘要），
 *    状态栏因此不需要短轮询；
 * 3. `ssh { type: "ssh.batch.detail", hostId }`：**按需**拉某一台的 stdout/stderr
 *    （列表帧里没有输出正文，几十台的输出不可能随进度帧乱推）。
 *
 * 「耗时」用本地 500ms 计时器重排（运行中才开）：进度帧不是时钟，靠它算秒数会在
 * 静默的主机上停住。
 */

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

function commandHead(command: string): string {
  const first = command.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  return first.length > 120 ? `${first.slice(0, 120)}…` : first;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface SshBatchBarProps {
  /** 变化时重新拉一次批次列表（面板里刚发起的批次用；AI 触发的走进度事件）。 */
  refreshSignal?: number;
  /** 打开该主机对应的 SSH 终端（成功/失败后想接着手工排查时的就近入口）。 */
  onOpenHost?: (hostId: string, hostName: string) => void;
}

export function SshBatchBar({ refreshSignal = 0, onOpenHost }: SshBatchBarProps): ReactNode {
  const [batches, setBatches] = useState<SshBatchSummary[]>();
  const [activeId, setActiveId] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const [openHostId, setOpenHostId] = useState("");
  const [outputs, setOutputs] = useState<Record<string, { stdout: string; stderr: string }>>({});
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [onlyProblems, setOnlyProblems] = useState(false);
  // 只为让「耗时」在运行中继续跳（事件不是时钟）；值为渲染次数，不参与计算。
  const [, setTicker] = useState(0);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const result = await window.piDesktop.ssh({ type: "ssh.batch.list" });
      if (result.kind === "ssh-batches") {
        setBatches(result.batches);
        setNotice("");
      }
    } catch (error) {
      setNotice(`读取批量执行状态失败：${errorMessageOf(error)}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshSignal]);

  // 增量进度：按 id 覆盖同一批次的旧帧（列表顺序按创建时间倒序，进度帧不会把旧批次顶到最前）。
  useEffect(() => {
    const unsubscribe = window.piDesktop.onSshBatchProgress?.((batch) => {
      setBatches((current) => {
        const rest = (current ?? []).filter((item) => item.id !== batch.id);
        return [batch, ...rest].sort((left, right) => right.createdAt - left.createdAt);
      });
      setActiveId((current) => current || batch.id);
    });
    return () => unsubscribe?.();
  }, []);

  const batch = useMemo(() => batches?.find((item) => item.id === activeId) ?? batches?.[0], [batches, activeId]);
  const running = batch?.status === "running";

  // 运行中才开 500ms 计时器：批次结束后「耗时」定稿，不必继续重排。
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setTicker((value) => value + 1), 500);
    return () => clearInterval(timer);
  }, [running]);

  const openRow = batch?.hosts.find((row) => row.hostId === openHostId);
  const openStatus = openRow?.status;
  // 展开的那台每次状态变化都重拉一次：运行中能看到输出越长越多，结束后拿到完整尾部。
  useEffect(() => {
    if (!batch || !openHostId) return;
    let live = true;
    void window.piDesktop.ssh({ type: "ssh.batch.detail", batchId: batch.id, hostId: openHostId }).then((result) => {
      if (!live || result.kind !== "ssh-batch-detail" || !result.detail.hostId) return;
      const { stdout = "", stderr = "" } = result.detail;
      setOutputs((current) => ({ ...current, [result.detail.hostId!]: { stdout, stderr } }));
    }, () => {
      // 取不到输出不打断状态栏：行摘要仍然可用，用户可再点一次展开重试。
    });
    return () => {
      live = false;
    };
  }, [batch?.id, openHostId, openStatus]);

  if (!batch) return null;
  const totals = batch.totals;
  const elapsedMs = (batch.endedAt ?? Date.now()) - batch.createdAt;
  const percent = totals.total === 0 ? 0 : Math.round((totals.done / totals.total) * 100);
  const problemRows = batch.hosts.filter((row) => row.status === "failed" || row.status === "error");
  const visibleRows = onlyProblems && problemRows.length > 0 ? problemRows : batch.hosts;

  const copySummary = (): void => {
    const lines = [
      `批量执行 ${batch.title} · ${SSH_BATCH_STATUS_LABELS[batch.status]}（成功 ${totals.success} / 失败 ${totals.failed} / 出错 ${totals.error} / 共 ${totals.total}）`,
      `命令：${batch.command}`,
      ...batch.hosts.map((row) => `- ${row.hostName}（${row.endpoint}）· ${SSH_BATCH_HOST_STATUS_LABELS[row.status]}${row.exitCode !== null ? ` · 退出码 ${row.exitCode}` : ""} · ${describeBatchHostRow(row)}`)
    ];
    void navigator.clipboard?.writeText(lines.join("\n")).then(() => setNotice("已复制整批执行摘要"), () => setNotice("无法访问剪贴板"));
  };

  const retryFailedHosts = async (): Promise<void> => {
    if (busy || running || problemRows.length === 0) return;
    const dangerous = detectDangerousCommands(batch.command);
    if (dangerous.length > 0) {
      const ok = window.confirm(`重试的命令属于危险操作（${dangerous.join("；")}），确认在 ${problemRows.length} 台失败主机上再次执行？`);
      if (!ok) return;
    }
    setBusy(true);
    try {
      const result = await window.piDesktop.ssh({
        type: "ssh.batch.start",
        hostIds: problemRows.map((row) => row.hostId),
        command: batch.command,
        timeoutMs: batch.timeoutMs,
        concurrency: batch.concurrency,
        title: `重试失败（${problemRows.length} 台）`,
        ...(dangerous.length > 0 ? { confirmDangerous: true } : {})
      });
      if (result.kind === "ssh-batch") {
        setActiveId(result.batch.id);
        setOpenHostId("");
        setOnlyProblems(false);
        setNotice(`已对 ${problemRows.length} 台失败主机发起重试`);
        await refresh();
      }
    } catch (error) {
      setNotice(`重试失败：${errorMessageOf(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const copyHost = (row: SshBatchHostRow): void => {
    const output = outputs[row.hostId];
    const text = [
      `批量执行 ${batch.title}`,
      `${row.hostName}（${row.endpoint}）· ${SSH_BATCH_HOST_STATUS_LABELS[row.status]}${row.exitCode !== null ? ` · 退出码 ${row.exitCode}` : ""}${row.durationMs !== undefined ? ` · ${formatDuration(row.durationMs)}` : ""}`,
      row.status === "success" ? "" : describeBatchHostRow(row),
      output?.stdout ? `--- stdout ---\n${output.stdout}` : "",
      output?.stderr ? `--- stderr ---\n${output.stderr}` : ""
    ].filter(Boolean).join("\n");
    void navigator.clipboard?.writeText(text).then(() => setNotice(`已复制 ${row.hostName} 的输出`), () => setNotice("无法访问剪贴板，可手动选中输出复制"));
  };

  const cancelBatch = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await window.piDesktop.ssh({ type: "ssh.batch.cancel", batchId: batch.id });
      await refresh();
    } catch (error) {
      setNotice(`取消失败：${errorMessageOf(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const clearBatch = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await window.piDesktop.ssh({ type: "ssh.batch.clear", batchId: batch.id });
      setOutputs({});
      setOpenHostId("");
      setActiveId("");
      await refresh();
    } catch (error) {
      setNotice(`关闭失败：${errorMessageOf(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={`ssh-batch-bar${running ? " running" : ""}${batch.status === "cancelled" ? " cancelled" : ""}`}
      data-pane="ssh"
      role="status"
      aria-label="SSH 批量执行"
    >
      <div className="ssh-batch-summary">
        <button
          type="button"
          className="ssh-batch-toggle"
          aria-expanded={!collapsed}
          title={collapsed ? "展开批次详情" : "收起批次详情"}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          {running ? <LoaderCircle className="spinning" size={14} /> : batch.status === "finished" ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
          <strong>批量执行</strong>
          <span className="ssh-batch-state">{SSH_BATCH_STATUS_LABELS[batch.status]}</span>
          <span className="ssh-batch-progress">
            {totals.done}/{totals.total} · 成功 {totals.success} · 失败 {totals.failed}
            {totals.error > 0 ? ` · 出错 ${totals.error}` : ""}
            {totals.canceled > 0 ? ` · 取消 ${totals.canceled}` : ""}
            {totals.notRun > 0 ? ` · 未执行 ${totals.notRun}` : ""}
            {" · "}
            {formatDuration(elapsedMs)}
          </span>
        </button>
        <div className="ssh-batch-actions">
          {batches && batches.length > 1 && (
            <select
              className="ssh-batch-pick"
              aria-label="切换批次"
              value={batch.id}
              onChange={(event) => {
                setActiveId(event.target.value);
                setOpenHostId("");
                setNotice("");
              }}
            >
              {batches.map((item) => (
                <option key={item.id} value={item.id}>
                  {SSH_BATCH_STATUS_LABELS[item.status]} · {item.totals.done}/{item.totals.total} · {item.title}
                </option>
              ))}
            </select>
          )}
          {running && (
            <button type="button" className="ghost-button danger" disabled={busy} onClick={() => void cancelBatch()} title="停止未开始的主机并中断在途命令">
              <Square size={12} />取消
            </button>
          )}
          <button type="button" className="ghost-button ghost-icon" disabled={busy} onClick={() => void refresh()} title="刷新批次状态" aria-label="刷新批次状态">
            <LoaderCircle size={12} className={busy ? "spinning" : undefined} />
          </button>
          <button type="button" className="ghost-button ghost-icon" disabled={busy || running} onClick={() => void clearBatch()} title={running ? "批次执行中，先取消再关闭" : "关闭并清除这一批结果"} aria-label="关闭批次">
            <X size={12} />
          </button>
        </div>
      </div>
      <div className="ssh-batch-meter" aria-hidden="true">
        <span style={{ width: `${percent}%` }} />
      </div>
      {!collapsed && (
        <>
          <div className="ssh-batch-command-row">
            <p className="ssh-batch-command" title={batch.command}>
              命令：<code>{commandHead(batch.command)}</code>
            </p>
            <div className="ssh-batch-subactions">
              {problemRows.length > 0 && (
                <button
                  type="button"
                  className={`ghost-button${onlyProblems ? " active" : ""}`}
                  aria-pressed={onlyProblems}
                  onClick={() => setOnlyProblems((value) => !value)}
                >
                  {onlyProblems ? `显示全部（${batch.hosts.length}）` : `仅看异常（${problemRows.length}）`}
                </button>
              )}
              {!running && problemRows.length > 0 && (
                <button type="button" className="ghost-button" disabled={busy} onClick={() => void retryFailedHosts()}>
                  <RotateCw size={12} />重试失败（{problemRows.length}）
                </button>
              )}
              <button type="button" className="ghost-button" onClick={copySummary}>
                <Copy size={12} />复制汇总
              </button>
            </div>
          </div>
          <ul className="ssh-batch-hosts">
            {visibleRows.map((row) => (
              <li key={row.hostId} className={`ssh-batch-host ${row.status}`}>
                <button
                  type="button"
                  className="ssh-batch-host-main"
                  aria-expanded={openHostId === row.hostId}
                  onClick={() => setOpenHostId((current) => (current === row.hostId ? "" : row.hostId))}
                >
                  <span className={`ssh-batch-dot ${row.status}`} aria-hidden="true" />
                  <strong>{row.hostName}</strong>
                  <span className="ssh-batch-host-state">{SSH_BATCH_HOST_STATUS_LABELS[row.status]}</span>
                  <span className="ssh-batch-host-meta">
                    {row.exitCode !== null && row.status !== "error" ? `退出码 ${row.exitCode} · ` : ""}
                    {row.durationMs !== undefined ? formatDuration(row.durationMs) : ""}
                  </span>
                  <span className="ssh-batch-host-reason">{row.status === "success" ? row.endpoint : describeBatchHostRow(row)}</span>
                </button>
                {openHostId === row.hostId && (
                  <div className="ssh-batch-output">
                    <div className="ssh-batch-output-actions">
                      <small>{row.stdoutChars} 字符 stdout · {row.stderrChars} 字符 stderr{row.truncated ? " · 已截尾" : ""}</small>
                      <button type="button" className="ghost-button" onClick={() => copyHost(row)}><Copy size={12} />复制该台输出</button>
                      {onOpenHost && (
                        <button type="button" className="ghost-button" onClick={() => onOpenHost(row.hostId, row.hostName)}><Terminal size={12} />打开终端</button>
                      )}
                    </div>
                    <pre tabIndex={0} aria-label={`${row.hostName} 的标准输出`}>{outputs[row.hostId]?.stdout || (row.status === "running" ? "正在执行…" : "（无输出）")}</pre>
                    {outputs[row.hostId]?.stderr ? <pre className="ssh-batch-stderr" tabIndex={0} aria-label={`${row.hostName} 的错误输出`}>{outputs[row.hostId]?.stderr}</pre> : null}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {notice && <p role="status" className="ssh-batch-notice">{notice}</p>}
    </section>
  );
}
