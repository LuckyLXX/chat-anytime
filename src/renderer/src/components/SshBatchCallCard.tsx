import { ArrowUpRight, CheckCircle2, Layers, LoaderCircle, Maximize2, Sparkles, XCircle } from "lucide-react";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  SSH_BATCH_HOST_STATUS_LABELS,
  SSH_BATCH_STATUS_LABELS,
  describeBatchHostRow,
  groupBatchHostRows,
  sortBatchHostRows,
  type SshBatchSummary
} from "../../../shared/ssh-batch";
import { useDesktopStore } from "../store";
import { BatchElapsed } from "./SshBatchBar";

/**
 * 聊天流内嵌的 `ssh_batch` 轻量交互卡片（严格 `memo` 隔离 + 单批次独立订阅）。
 *
 * 设计口径：
 * - **性能隔离**：只在卡片自身订阅 `onSshBatchProgress` 且只响应本批次的帧，绝不牵连
 *   `ConversationPane` 或其它聊天气泡重绘；耗时读秒交给 `<BatchElapsed>` 叶子组件。
 * - **不撑爆气泡**：默认只露出异常主机（或 0 异常时的 1 行差异归类摘要），完整长输出
 *   通过「右侧控制台 ↗ / 全页差异对比」无缝切去独立控制台查看。
 * - **重开会话降级**：批量结果刻意不落盘（随进程消失）；若回看历史会话且内存批次已无，
 *   自动回落到从工具回执文本解析的静态摘要，不会空白或报错。
 */

const BATCH_ID_PATTERN = /批次\s+(ssh-batch-[a-z0-9-]+)/i;

export interface ParsedSshBatchCall {
  action: "run" | "status" | "cancel";
  command?: string;
  batchId?: string;
  targetCountHint?: number;
}

export function parseSshBatchToolArgs(raw: unknown): ParsedSshBatchCall | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const args = raw as Record<string, unknown>;
  const action = args.action;
  if (action !== "run" && action !== "status" && action !== "cancel") return undefined;
  // status 查单台主机详情时无需再叠一张整批卡片，避免重复刷屏。
  if (action === "status" && typeof args.host === "string" && args.host.trim()) return undefined;
  const command = typeof args.command === "string" && args.command.trim() ? args.command.trim() : undefined;
  const batchId = typeof args.batchId === "string" && args.batchId.trim() ? args.batchId.trim() : undefined;
  const hosts = Array.isArray(args.hosts) ? args.hosts.filter((item) => typeof item === "string" && item.trim()) : [];
  const groups = Array.isArray(args.groups) ? args.groups.filter((item) => typeof item === "string" && item.trim()) : [];
  const targetCountHint = hosts.length > 0 && groups.length === 0 ? hosts.length : undefined;
  return { action, command, batchId, targetCountHint };
}

export function extractBatchIdFromOutput(output: string | undefined): string | undefined {
  if (!output) return undefined;
  return output.match(BATCH_ID_PATTERN)?.[1];
}

function commandHead(command: string): string {
  const first = command.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  return first.length > 96 ? `${first.slice(0, 96)}…` : first;
}

interface ParsedReceiptFallback {
  statusLabel: string;
  total: number;
  success: number;
  failed: number;
  error: number;
  command?: string;
  problemLines: string[];
}

function parseReceiptFallback(output: string | undefined): ParsedReceiptFallback | undefined {
  if (!output) return undefined;
  const headMatch = output.match(/批次\s+ssh-batch-[a-z0-9-]+\s*·\s*([^·\n]+)\s*·\s*共\s*(\d+)\s*台（([^）]+)）/i);
  if (!headMatch) return undefined;
  const statusLabel = headMatch[1]!.trim();
  const total = Number.parseInt(headMatch[2]!, 10) || 0;
  const counts = headMatch[3]!;
  const pickCount = (label: string): number => Number.parseInt(counts.match(new RegExp(`${label}\\s*(\\d+)`))?.[1] ?? "0", 10) || 0;
  const cmdMatch = output.match(/^命令：(.+)$/m);
  const problemLines = output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("- ") && (line.includes("· 失败") || line.includes("· 出错")))
    .map((line) => line.slice(2).trim());
  return {
    statusLabel,
    total,
    success: pickCount("成功"),
    failed: pickCount("失败"),
    error: pickCount("出错"),
    command: cmdMatch?.[1]?.trim(),
    problemLines
  };
}

export interface SshBatchCallCardProps {
  call: ParsedSshBatchCall;
  executionStatus?: string;
  executionOutput?: string;
}

export const SshBatchCallCard = memo(function SshBatchCallCard({
  call,
  executionStatus,
  executionOutput
}: SshBatchCallCardProps): ReactNode {
  const outputBatchId = useMemo(() => extractBatchIdFromOutput(executionOutput), [executionOutput]);
  const initialBatchId = outputBatchId ?? call.batchId;
  const [liveBatch, setLiveBatch] = useState<SshBatchSummary | undefined>();
  const [expanded, setExpanded] = useState(false);

  const resolvedBatchId = liveBatch?.id ?? initialBatchId;

  // 有明确 batchId 时按需拉一次内存快照（若应用已重启、批次已清除则静默回落到回执解析）。
  useEffect(() => {
    if (!initialBatchId) return;
    let live = true;
    void window.piDesktop.ssh?.({ type: "ssh.batch.detail", batchId: initialBatchId }).then((result) => {
      if (live && result?.kind === "ssh-batch-detail") {
        setLiveBatch(result.detail.summary);
      }
    }, () => {
      // 历史批次可能已随进程退出清除，回落到静态回执摘要即可。
    });
    return () => {
      live = false;
    };
  }, [initialBatchId]);

  // 单批次隔离订阅进度帧：
  // - 已有 resolvedBatchId：只认这一批；
  // - action="run" 尚未返回 batchId 且正在运行：自动捕获最新匹配的 AI 批次，实现首帧实时跳进度。
  useEffect(() => {
    const isRunningRun = call.action === "run" && !resolvedBatchId && (executionStatus === "running" || executionStatus === undefined);
    if (!resolvedBatchId && !isRunningRun) return;
    const unsubscribe = window.piDesktop.onSshBatchProgress?.((incoming) => {
      if (resolvedBatchId) {
        if (incoming.id === resolvedBatchId) setLiveBatch(incoming);
        return;
      }
      if (incoming.source === "ai" && call.command && incoming.command.trim() === call.command.trim()) {
        setLiveBatch(incoming);
      }
    });
    return () => unsubscribe?.();
  }, [resolvedBatchId, call.action, call.command, executionStatus]);

  const fallback = useMemo(() => (liveBatch ? undefined : parseReceiptFallback(executionOutput)), [liveBatch, executionOutput]);
  const openWorkbench = (options?: { hostId?: string; viewMode?: "grouped" | "waterfall" | "detail"; fullscreen?: boolean }): void => {
    useDesktopStore.setState({
      sshBatchOpenSignal: {
        ...(resolvedBatchId ? { batchId: resolvedBatchId } : {}),
        ...(options?.hostId ? { hostId: options.hostId } : {}),
        viewMode: options?.viewMode ?? "grouped",
        ...(options?.fullscreen ? { fullscreen: true } : {}),
        at: Date.now()
      }
    });
  };

  // 1) 内存里有活批次：渲染完整实时交互卡片
  if (liveBatch) {
    const totals = liveBatch.totals;
    const running = liveBatch.status === "running";
    const problemRows = sortBatchHostRows(liveBatch.hosts).filter((row) => row.status === "failed" || row.status === "error");
    const groups = groupBatchHostRows(liveBatch.hosts);
    const orderedRows = sortBatchHostRows(liveBatch.hosts);
    const visibleRows = expanded ? orderedRows : problemRows.slice(0, 5);
    const okPct = totals.total === 0 ? 0 : Math.round((totals.success / totals.total) * 100);
    const problemPct = totals.total === 0 ? 0 : Math.round(((totals.failed + totals.error) / totals.total) * 100);
    const runningPct = totals.total === 0 ? 0 : Math.round((totals.running / totals.total) * 100);

    const askAiDiagnose = (): void => {
      const lines = [
        `请分析刚才批量执行（\`${liveBatch.command}\`）中 ${problemRows.length} 台异常主机的原因，并给出排查与修复建议：`,
        ...problemRows.slice(0, 8).map((row) => `- ${row.hostName}（${row.endpoint}）· ${SSH_BATCH_HOST_STATUS_LABELS[row.status]}${row.exitCode !== null ? `（退出码 ${row.exitCode}）` : ""}：${row.preview || describeBatchHostRow(row)}`)
      ];
      useDesktopStore.setState({ sshBatchPromptSignal: { prompt: lines.join("\n"), at: Date.now() } });
    };

    return (
      <div className={`ssh-batch-call-card${running ? " running" : ""}${problemRows.length > 0 ? " has-problem" : ""}`} data-ssh-batch-card="true">
        <div className="ssh-batch-call-head">
          <div className="ssh-batch-call-title">
            <span className="ssh-batch-call-tag"><Layers size={11} />ssh_batch</span>
            <span className={`ssh-batch-call-pill ${running ? "running" : problemRows.length > 0 ? "problem" : "ok"}`}>
              {running ? <LoaderCircle size={11} className="spinning" /> : problemRows.length > 0 ? <XCircle size={11} /> : <CheckCircle2 size={11} />}
              {running ? "执行中" : problemRows.length > 0 ? `${problemRows.length} 台异常` : SSH_BATCH_STATUS_LABELS[liveBatch.status]}
            </span>
            <span className="ssh-batch-call-elapsed">
              <BatchElapsed createdAt={liveBatch.createdAt} endedAt={liveBatch.endedAt} running={running} />
            </span>
          </div>
          <button type="button" className="ssh-batch-call-open" onClick={() => openWorkbench({ viewMode: "grouped" })}>
            右侧控制台<ArrowUpRight size={12} />
          </button>
        </div>

        <code className="ssh-batch-call-cmd" title={liveBatch.command}>$ {commandHead(liveBatch.command)}</code>

        <div className="ssh-wb-meter-wrap compact">
          <div className="ssh-wb-meter" aria-hidden="true">
            {okPct > 0 && <span className="seg-ok" style={{ width: `${okPct}%` }} />}
            {problemPct > 0 && <span className="seg-problem" style={{ width: `${problemPct}%` }} />}
            {runningPct > 0 && <span className="seg-running" style={{ width: `${runningPct}%` }} />}
          </div>
          <div className="ssh-wb-meter-stats">
            <span>
              {totals.done}/{totals.total} · <em className="ok">成功 {totals.success}</em>
              {problemRows.length > 0 ? <> · <em className="problem">异常 {problemRows.length}</em></> : null}
            </span>
            <span>差异归类 {groups.length} 组</span>
          </div>
        </div>

        {visibleRows.length > 0 ? (
          <div className="ssh-batch-call-hosts">
            {visibleRows.map((row) => (
              <button
                key={row.hostId}
                type="button"
                className={`ssh-batch-call-row ${row.status}`}
                onClick={() => openWorkbench({ hostId: row.hostId, viewMode: "detail" })}
                title="点击在右侧批量控制台查看该台完整输出"
              >
                <span className={`ssh-batch-dot ${row.status}`} aria-hidden="true" />
                <strong>{row.hostName}</strong>
                <span className="ssh-batch-call-row-preview">{row.preview || describeBatchHostRow(row)}</span>
                <span className="ssh-batch-call-row-jump">看输出 →</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="ssh-batch-call-ok-summary">
            {running
              ? "正在并行执行，右侧控制台已同步实时进度…"
              : groups.length === 1
                ? `全部 ${totals.total} 台输出一致：${groups[0]!.preview}`
                : `${totals.total} 台全部成功，归类为 ${groups.length} 组输出，点右上角可展开对比。`}
          </div>
        )}

        <div className="ssh-batch-call-actions">
          {orderedRows.length > 0 && (
            <button type="button" className="ghost-button" onClick={() => setExpanded((value) => !value)}>
              {expanded ? "收起正常主机" : `展开全部 ${orderedRows.length} 台`}
            </button>
          )}
          {problemRows.length > 0 && (
            <button type="button" className="ghost-button danger" onClick={askAiDiagnose}>
              <Sparkles size={11} />让 AI 排查异常
            </button>
          )}
          <button type="button" className="ghost-button" onClick={() => openWorkbench({ viewMode: "grouped", fullscreen: true })}>
            <Maximize2 size={11} />全页差异对比
          </button>
        </div>
      </div>
    );
  }

  // 2) 仍在等待首帧 / 历史会话内存已清空：展示紧凑降级卡
  const running = executionStatus === "running" || executionStatus === undefined;
  const cmd = fallback?.command ?? call.command;
  const problemTotal = (fallback?.failed ?? 0) + (fallback?.error ?? 0);

  return (
    <div className={`ssh-batch-call-card${running ? " running" : ""}${problemTotal > 0 ? " has-problem" : ""}`} data-ssh-batch-card="true">
      <div className="ssh-batch-call-head">
        <div className="ssh-batch-call-title">
          <span className="ssh-batch-call-tag"><Layers size={11} />ssh_batch</span>
          <span className={`ssh-batch-call-pill ${running ? "running" : problemTotal > 0 ? "problem" : "ok"}`}>
            {running ? <LoaderCircle size={11} className="spinning" /> : problemTotal > 0 ? <XCircle size={11} /> : <CheckCircle2 size={11} />}
            {running ? "执行中…" : fallback ? `${fallback.statusLabel} · ${fallback.total} 台` : "批量执行"}
          </span>
        </div>
        <button type="button" className="ssh-batch-call-open" onClick={() => openWorkbench({ viewMode: "grouped" })}>
          批量控制台<ArrowUpRight size={12} />
        </button>
      </div>
      {cmd && <code className="ssh-batch-call-cmd" title={cmd}>$ {commandHead(cmd)}</code>}
      {fallback ? (
        <div className="ssh-batch-call-ok-summary">
          成功 {fallback.success} · 失败 {fallback.failed}{fallback.error > 0 ? ` · 出错 ${fallback.error}` : ""}
          {fallback.problemLines.length > 0 ? `（${fallback.problemLines.length} 台异常，详情可展开下方工具输出）` : ""}
        </div>
      ) : (
        <div className="ssh-batch-call-ok-summary">
          {running
            ? `正在发起${call.targetCountHint ? `（${call.targetCountHint} 台主机）` : ""}，进度将自动同步至右侧批量控制台…`
            : "批次结果仅保留在本次运行内存中，可展开下方回执查看摘要。"}
        </div>
      )}
    </div>
  );
});
