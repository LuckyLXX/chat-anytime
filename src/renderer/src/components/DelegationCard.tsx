import {
  AlertCircle,
  Bot,
  Check,
  ChevronDown,
  CircleStop,
  FilePenLine,
  FileText,
  Globe,
  Layers,
  LoaderCircle,
  ScrollText,
  Search,
  Terminal,
  Wrench
} from "lucide-react";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import type { DelegationProgress, DelegationStep, MessageBlock, ToolExecution } from "../../../shared/protocol";
import { delegationRoleLabels, thinkingLevelLabels } from "../../../shared/locale";
import { formatDuration, type Artifact } from "../lib/content";
import { parseDelegateCallArgs, type DelegateCallPreview } from "../lib/tool-call-preview";
import { RichContent } from "./RichContent";

export interface DelegationCardItem {
  call: Extract<MessageBlock, { type: "tool-call" }>;
  execution: ToolExecution | undefined;
  delegation: DelegationProgress;
  streaming: boolean;
}

const MAX_VISIBLE_DELEGATION_STEPS = 6;
const MAX_RICH_OUTPUT_CHARS = 24_000;

/** 仅在运行中挂载的轻量计时器：每秒只重渲染这一个 span，历史/已完成卡片零定时器。 */
function LiveDuration({ startedAt, completedAt, running }: { startedAt?: number; completedAt?: number; running: boolean }): ReactNode {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || startedAt === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);
  if (startedAt === undefined) return null;
  return <>{formatDuration(startedAt, running ? now : completedAt)}</>;
}

function compactModelId(model?: { provider: string; id: string }): string | undefined {
  if (!model?.id) return undefined;
  const trimmed = model.id.trim();
  if (!trimmed || trimmed === "unknown") return undefined;
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function delegationActorName(delegation: DelegationProgress, preview?: DelegateCallPreview): string {
  return delegation.subagentName
    || preview?.subagent
    || delegationRoleLabels[delegation.role]
    || delegation.role;
}

function delegationMetaSummary(delegation: DelegationProgress): string {
  const parts: string[] = [];
  const model = compactModelId(delegation.model);
  if (model) parts.push(model);
  const backend = delegation.backend === "codex"
    ? "Codex"
    : delegation.backend === "antigravity"
      ? "Antigravity"
      : undefined;
  if (backend) parts.push(backend);
  if (delegation.thinkingLevel) parts.push(`思考 ${thinkingLevelLabels[delegation.thinkingLevel]}`);
  return parts.join(" · ");
}

function renderStepToolIcon(name: string): ReactNode {
  const lower = name.toLowerCase();
  if (lower.includes("bash") || lower.includes("shell") || lower.includes("exec") || lower.includes("ssh") || lower.includes("terminal")) {
    return <Terminal size={12} />;
  }
  if (lower.includes("edit") || lower.includes("patch") || lower.includes("write")) {
    return <FilePenLine size={12} />;
  }
  if (lower.includes("read") || lower.includes("file") || lower.includes("ls") || lower.includes("list")) {
    return <FileText size={12} />;
  }
  if (lower.includes("grep") || lower.includes("find") || lower.includes("search") || lower.includes("glob")) {
    return <Search size={12} />;
  }
  if (lower.includes("browser") || lower.includes("web") || lower.includes("http") || lower.includes("fetch")) {
    return <Globe size={12} />;
  }
  if (lower.includes("delegate") || lower.includes("agent") || lower.includes("team")) {
    return <Bot size={12} />;
  }
  return <Wrench size={12} />;
}

function resolveStatus(execution: ToolExecution | undefined, streaming: boolean): "running" | "completed" | "error" | "aborted" {
  if (execution?.status) return execution.status;
  return streaming ? "running" : "completed";
}

function statusGlyph(status: "running" | "completed" | "error" | "aborted", size = 13): ReactNode {
  if (status === "running") return <LoaderCircle size={size} className="spinning" />;
  if (status === "aborted") return <CircleStop size={size} />;
  if (status === "error") return <AlertCircle size={size} />;
  return <Check size={size} />;
}

function activeStepOf(steps: readonly DelegationStep[]): DelegationStep | undefined {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i]!.status === "running") return steps[i];
  }
  return steps[steps.length - 1];
}

/**
 * 卡片目标预览格式化：折叠多行换行、剥离零碎 Markdown 标题/粗体标记，
 * 避免原始长指令里的 `## 背景` / 换行把两行预览塞成杂乱代码感；完整原文保留在 title 与展开区。
 */
export function formatCardGoalPreview(raw: string | undefined): string {
  if (!raw) return "执行委派任务";
  const cleaned = raw
    .replace(/(?:^|\r?\n)\s{0,3}#{1,6}\s+/gu, " ")
    .replace(/[*_`~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned || "执行委派任务";
}

/**
 * 闭合态纯文本单行摘要：只做轻量的前段扫描，绝不启动 Markdown/高亮解析器，
 * 确保会话里有大量历史子代理卡片且未展开时渲染开销接近零。
 */
export function extractPlainOutputPreview(output: string | undefined, maxChars = 130): string {
  if (!output) return "";
  const head = output.slice(0, 600);
  const lines = head.split(/\r?\n/u);
  const parts: string[] = [];
  for (const raw of lines) {
    const cleaned = raw
      .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)/u, "")
      .replace(/[*_`~]/gu, "")
      .replace(/\s+/gu, " ")
      .trim();
    if (!cleaned || cleaned.startsWith("```") || cleaned.startsWith("---")) continue;
    parts.push(cleaned);
    if (parts.join(" ").length >= maxChars) break;
  }
  const joined = parts.join(" · ").trim();
  if (!joined) return "";
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}

/** 仅在用户主动展开时才挂载的详情主体（含步骤列表 + Markdown 汇报）。 */
function DelegationDetailBody({
  item,
  preview,
  onOpenArtifact,
  onHtmlAction,
  workspace
}: {
  item: DelegationCardItem;
  preview: DelegateCallPreview | undefined;
  onOpenArtifact(artifact: Artifact): void;
  onHtmlAction(text: string): void;
  workspace?: string;
}): ReactNode {
  const { delegation, execution, call, streaming } = item;
  const status = resolveStatus(execution, streaming);
  const steps = delegation.steps;
  const visibleSteps = steps.length > MAX_VISIBLE_DELEGATION_STEPS ? steps.slice(-MAX_VISIBLE_DELEGATION_STEPS) : steps;
  const omittedSteps = steps.length - visibleSteps.length;
  const fullGoal = preview?.fullGoal;
  const showFullGoal = Boolean(fullGoal && (fullGoal.length > 110 || fullGoal.includes("\n")));
  const output = execution?.output?.trim();
  const displayOutput = output && output.length > MAX_RICH_OUTPUT_CHARS
    ? `${output.slice(0, MAX_RICH_OUTPUT_CHARS)}\n\n…（汇报内容过长，完整原文请点击「完整记录」）`
    : output;

  return (
    <div className="delegation-card-detail">
      {showFullGoal && (
        <div className="delegation-detail-block">
          <div className="delegation-detail-label">任务目标</div>
          <p className="delegation-detail-goal-full">{fullGoal}</p>
        </div>
      )}

      {steps.length > 0 && (
        <div className="delegation-detail-block">
          <div className="delegation-detail-label">执行步骤（共 {steps.length} 步）</div>
          <ol className="delegation-steps">
            {omittedSteps > 0 && (
              <li className="delegation-step omitted">
                <span className="delegation-step-label">… 已省略 {omittedSteps} 个早期步骤，完整过程请看「完整记录」</span>
              </li>
            )}
            {visibleSteps.map((step) => (
              <li key={step.toolCallId} className={`delegation-step ${step.status}`}>
                <span className="delegation-step-icon">
                  {step.status === "running"
                    ? <LoaderCircle size={12} className="spinning" />
                    : step.status === "aborted"
                      ? <CircleStop size={12} />
                      : step.status === "error"
                        ? <AlertCircle size={12} />
                        : <Check size={12} />}
                </span>
                <span className="delegation-step-tool-icon" aria-hidden="true">{renderStepToolIcon(step.tool)}</span>
                <span className="delegation-step-label" title={step.label}>{step.label}</span>
                {step.completedAt !== undefined && (
                  <span className="delegation-step-duration">{formatDuration(step.startedAt, step.completedAt)}</span>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="delegation-detail-block">
        <div className="delegation-detail-label">{status === "error" ? "错误信息" : "子代理汇报"}</div>
        {displayOutput ? (
          status === "error" ? (
            <pre className="delegation-detail-error">{displayOutput}</pre>
          ) : (
            <div className="delegation-detail-report">
              <RichContent
                streaming={false}
                artifactPrefix={`delegation-report-${call.id}`}
                onOpenArtifact={onOpenArtifact}
                onHtmlAction={onHtmlAction}
                workspace={workspace}
              >
                {displayOutput}
              </RichContent>
            </div>
          )
        ) : (
          <span className="action-timeline-call-empty">{status === "running" ? "子代理正在执行中…" : "（无文本汇报）"}</span>
        )}
      </div>
    </div>
  );
}

/**
 * 方案 A：独立子代理任务卡（单个委派）。
 * - 身份/元信息与任务目标分两行清晰排布，不再挤成一行截断目标；
 * - 运行中底部常驻活态当前步，已完成展示单行纯文本摘要；
 * - 默认闭合且条件渲染详情区：未展开时不创建步骤列表与 Markdown 渲染树。
 */
export const DelegationMissionCard = memo(function DelegationMissionCard({
  item,
  onOpenTranscript,
  onOpenArtifact,
  onHtmlAction,
  workspace
}: {
  item: DelegationCardItem;
  onOpenTranscript?(delegation: DelegationProgress): void;
  onOpenArtifact(artifact: Artifact): void;
  onHtmlAction(text: string): void;
  workspace?: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const { call, execution, delegation, streaming } = item;
  const status = resolveStatus(execution, streaming);
  const running = status === "running";
  const args = execution?.args ?? call.arguments;
  const preview = useMemo(() => parseDelegateCallArgs(args), [args]);
  const actorName = delegationActorName(delegation, preview);
  const meta = useMemo(() => delegationMetaSummary(delegation), [delegation]);
  const rawGoalText = preview?.fullGoal || preview?.goal || "执行委派任务";
  const displayGoalText = useMemo(() => formatCardGoalPreview(rawGoalText), [rawGoalText]);
  const currentStep = activeStepOf(delegation.steps);
  const outputPreview = useMemo(
    () => (running ? "" : extractPlainOutputPreview(execution?.output)),
    [running, execution?.output]
  );

  return (
    <div
      className={`delegation-mission-card is-${status}`}
      data-delegation-card="single"
      data-color={delegation.subagentColor ?? "slate"}
    >
      <div className="delegation-card-head">
        <div className="delegation-card-identity">
          <span className="delegation-card-avatar" aria-hidden="true">
            <Bot size={13} />
          </span>
          <strong className="delegation-card-name" title={actorName}>{actorName}</strong>
          {meta && <span className="delegation-card-meta" title={meta}>{meta}</span>}
        </div>
        <div className="delegation-card-actions">
          <span className={`delegation-card-status is-${status}`}>
            {statusGlyph(status, 12)}
            <span>
              {running
                ? (delegation.steps.length > 0 ? `第 ${delegation.steps.length} 步` : "启动中")
                : status === "error"
                  ? "失败"
                  : status === "aborted"
                    ? "已中止"
                    : delegation.steps.length > 0
                      ? `${delegation.steps.length} 步`
                      : "已完成"}
            </span>
            {execution?.startedAt !== undefined && (
              <span className="delegation-card-elapsed">
                · <LiveDuration startedAt={execution.startedAt} completedAt={execution.completedAt} running={running} />
              </span>
            )}
          </span>
          <button
            type="button"
            className="delegation-card-transcript-btn"
            title="查看子代理完整记录（只读）"
            aria-label={`查看 ${actorName} 完整记录`}
            onClick={() => onOpenTranscript?.(delegation)}
          >
            <ScrollText size={12} />
            <span>完整记录</span>
          </button>
        </div>
      </div>

      <div className="delegation-card-goal" title={rawGoalText}>
        {displayGoalText}
      </div>

      <button
        type="button"
        className={`delegation-card-pulse${open ? " is-open" : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {running ? (
          <>
            <span className="delegation-pulse-dot" aria-hidden="true" />
            <span className="delegation-pulse-prefix">正在执行</span>
            <span className="delegation-pulse-text is-mono">
              {currentStep ? currentStep.label : "等待子代理首个动作…"}
            </span>
          </>
        ) : (
          <span className="delegation-pulse-text">
            {outputPreview
              || (status === "error"
                ? "执行失败，展开查看错误信息"
                : status === "aborted"
                  ? "已中止，展开查看已完成步骤"
                  : delegation.steps.length > 0
                    ? `共执行 ${delegation.steps.length} 步，点击展开查看详情`
                    : "点击展开查看详情")}
          </span>
        )}
        <span className="delegation-pulse-toggle">
          <span>{open ? "收起" : "详情"}</span>
          <ChevronDown size={12} className="delegation-pulse-chevron" />
        </span>
      </button>

      {open && (
        <DelegationDetailBody
          item={item}
          preview={preview}
          onOpenArtifact={onOpenArtifact}
          onHtmlAction={onHtmlAction}
          workspace={workspace}
        />
      )}
    </div>
  );
});

/**
 * 方案 B：并发编组总览卡（同回合连续 ≥2 个委派自动聚合）。
 * - 顶部总览完成度进度条 + 成员数 + 总步数；
 * - 内部紧凑网格平铺每个子代理状态；
 * - 默认不展开任何成员详情，点击某张子卡才原地懒加载渲染它的步骤与 Markdown 汇报。
 */
export const DelegationParallelDeck = memo(function DelegationParallelDeck({
  items,
  onOpenTranscript,
  onOpenArtifact,
  onHtmlAction,
  workspace
}: {
  items: readonly DelegationCardItem[];
  onOpenTranscript?(delegation: DelegationProgress): void;
  onOpenArtifact(artifact: Artifact): void;
  onHtmlAction(text: string): void;
  workspace?: string;
}): ReactNode {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);

  const summary = useMemo(() => {
    let completed = 0;
    let running = 0;
    let failed = 0;
    let totalSteps = 0;
    for (const item of items) {
      const st = resolveStatus(item.execution, item.streaming);
      if (st === "completed") completed += 1;
      else if (st === "running") running += 1;
      else if (st === "error") failed += 1;
      totalSteps += item.delegation.steps.length;
    }
    return { completed, running, failed, totalSteps };
  }, [items]);

  const selectedItem = selectedId ? items.find((item) => item.call.id === selectedId) : undefined;
  const selectedPreview = useMemo(
    () => (selectedItem ? parseDelegateCallArgs(selectedItem.execution?.args ?? selectedItem.call.arguments) : undefined),
    [selectedItem]
  );

  return (
    <div className="delegation-parallel-deck" data-delegation-card="group">
      <div className="delegation-deck-head">
        <div className="delegation-deck-head-row">
          <span className="delegation-deck-title">
            {summary.running > 0 ? <LoaderCircle size={13} className="spinning is-running" /> : <Layers size={13} />}
            <strong>并行委派 · {items.length} 个子代理</strong>
            <span className="delegation-deck-pill">
              {summary.completed}/{items.length} 完成
              {summary.running > 0 ? ` · ${summary.running} 运行中` : ""}
              {summary.failed > 0 ? ` · ${summary.failed} 失败` : ""}
            </span>
          </span>
          <span className="delegation-deck-steps">共 {summary.totalSteps} 步</span>
        </div>
        <div className="delegation-deck-progress" aria-hidden="true">
          {items.map((item) => {
            const st = resolveStatus(item.execution, item.streaming);
            return <span key={item.call.id} className={`delegation-deck-seg is-${st}`} />;
          })}
        </div>
      </div>

      <div className="delegation-deck-grid">
        {items.map((item) => {
          const st = resolveStatus(item.execution, item.streaming);
          const running = st === "running";
          const args = item.execution?.args ?? item.call.arguments;
          const preview = parseDelegateCallArgs(args);
          const actorName = delegationActorName(item.delegation, preview);
          const rawGoalText = preview?.fullGoal || preview?.goal || "执行委派任务";
          const displayGoalText = formatCardGoalPreview(rawGoalText);
          const activeStep = activeStepOf(item.delegation.steps);
          const selected = selectedId === item.call.id;
          return (
            <div
              key={item.call.id}
              className={`delegation-deck-tile is-${st}${selected ? " is-selected" : ""}`}
              data-color={item.delegation.subagentColor ?? "slate"}
            >
              <div className="delegation-deck-tile-top">
                <button
                  type="button"
                  className="delegation-deck-tile-select"
                  aria-expanded={selected}
                  onClick={() => setSelectedId((curr) => (curr === item.call.id ? undefined : item.call.id))}
                >
                  <span className="delegation-deck-tile-actor">
                    <span className="delegation-dot" aria-hidden="true" />
                    <strong title={actorName}>{actorName}</strong>
                  </span>
                  <span className={`delegation-deck-tile-state is-${st}`}>{statusGlyph(st, 12)}</span>
                </button>
                <button
                  type="button"
                  className="delegation-deck-tile-log"
                  title={`查看 ${actorName} 完整记录`}
                  aria-label={`查看 ${actorName} 完整记录`}
                  onClick={() => onOpenTranscript?.(item.delegation)}
                >
                  <ScrollText size={12} />
                </button>
              </div>
              <button
                type="button"
                className="delegation-deck-tile-body"
                onClick={() => setSelectedId((curr) => (curr === item.call.id ? undefined : item.call.id))}
              >
                <div className="delegation-deck-tile-goal" title={rawGoalText}>{displayGoalText}</div>
                <div className="delegation-deck-tile-foot">
                  <span className="delegation-deck-tile-step">
                    {running
                      ? (activeStep ? activeStep.label : "启动中…")
                      : `${item.delegation.steps.length} 步`}
                  </span>
                  {item.execution?.startedAt !== undefined && (
                    <span className="delegation-deck-tile-time">
                      <LiveDuration startedAt={item.execution.startedAt} completedAt={item.execution.completedAt} running={running} />
                    </span>
                  )}
                </div>
              </button>
            </div>
          );
        })}
      </div>

      {selectedItem && (
        <div className="delegation-deck-drawer" data-color={selectedItem.delegation.subagentColor ?? "slate"}>
          <div className="delegation-deck-drawer-head">
            <span className="delegation-deck-drawer-actor">
              <span className="delegation-dot" aria-hidden="true" />
              <strong>{delegationActorName(selectedItem.delegation, selectedPreview)}</strong>
              {delegationMetaSummary(selectedItem.delegation) && (
                <span className="delegation-card-meta">{delegationMetaSummary(selectedItem.delegation)}</span>
              )}
            </span>
            <div className="delegation-deck-drawer-actions">
              <button
                type="button"
                className="delegation-card-transcript-btn"
                onClick={() => onOpenTranscript?.(selectedItem.delegation)}
              >
                <ScrollText size={12} />
                <span>完整记录</span>
              </button>
              <button
                type="button"
                className="delegation-deck-drawer-close"
                onClick={() => setSelectedId(undefined)}
              >
                收起
              </button>
            </div>
          </div>
          <DelegationDetailBody
            item={selectedItem}
            preview={selectedPreview}
            onOpenArtifact={onOpenArtifact}
            onHtmlAction={onHtmlAction}
            workspace={workspace}
          />
        </div>
      )}
    </div>
  );
});
