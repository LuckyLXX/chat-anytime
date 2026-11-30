import {
  AlertCircle,
  Bot,
  ChevronRight,
  FilePenLine,
  FileText,
  Globe,
  LoaderCircle,
  ScrollText,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  X
} from "lucide-react";
import { memo, useEffect, useMemo, type ReactNode } from "react";
import type { ChatMessage, DelegationProgress, DelegationRole, MessageBlock } from "../../../shared/protocol";
import { delegationRoleLabels, thinkingLevelLabels, toolLabel } from "../../../shared/locale";
import { useDesktopStore } from "../store";
import { RichContent } from "./RichContent";
import { parseDelegateCallArgs } from "../lib/tool-call-preview";
import type { Artifact } from "../lib/content";

/**
 * 子代理完整记录查看（只读弹窗）：请求 subagent.transcript 把 delegations/*.jsonl
 * 转成 ChatMessage[]，以无气泡的纵向执行时间线展示（指令 / 阶段说明 / 合并后的工具活动流）。
 * 无 composer/无再生成；markdown 走 RichContent 同一渲染管线。
 */
export function DelegationTranscript({ delegation, onClose, onOpenArtifact, title, subtitle, kind = "subagent" }: {
  delegation: DelegationProgress;
  onClose(): void;
  onOpenArtifact(artifact: Artifact): void;
  /** 团队看板复用同一套时间线时的标题/副标题与读取范围。 */
  title?: string;
  subtitle?: string;
  kind?: "subagent" | "team";
}): ReactNode {
  const childSessionId = delegation.childSessionId;
  const transcript = useDesktopStore((state) => state.transcripts[childSessionId]);
  const transcriptError = useDesktopStore((state) => state.transcriptErrors[childSessionId]);

  useEffect(() => {
    // 打开即请求，且先清掉旧缓存（上次打开的结果/错误），保证本次总是从
    // 「正在读取」起步、不展示陈旧内容；结果按 childSessionId 对齐写入 store。
    useDesktopStore.setState((state) => {
      if (!state.transcripts[childSessionId] && !state.transcriptErrors[childSessionId]) return state;
      const transcripts = { ...state.transcripts };
      delete transcripts[childSessionId];
      const transcriptErrors = { ...state.transcriptErrors };
      delete transcriptErrors[childSessionId];
      return { transcripts, transcriptErrors };
    });
    void window.piDesktop.send({ type: "subagent.transcript", childSessionId, path: delegation.childSessionFile, ...(kind === "team" ? { kind: "team" as const } : {}) });
  }, [childSessionId, delegation.childSessionFile, kind]);

  const titleParts = [
    delegation.subagentName ? `自定义子智能体「${delegation.subagentName}」` : delegationRoleLabels[delegation.role] ?? delegation.role,
    delegation.model ? `${delegation.model.provider}/${delegation.model.id}` : undefined,
    delegation.thinkingLevel ? `思考 ${thinkingLevelLabels[delegation.thinkingLevel]}` : undefined
  ].filter(Boolean);

  return (
    <div className="modal-backdrop permission-backdrop" onClick={onClose}>
      <div className="delegation-transcript-dialog" data-pane="settings-dialog" role="dialog" aria-modal="true" aria-label="子代理完整记录" onClick={(event) => event.stopPropagation()}>
        <header>
          <div className={`risk-icon ${delegation.subagentColor ? "subagent" : "command"}`}><ScrollText size={20} /></div>
          <div className="delegation-transcript-head-copy">
            <h2>{title ?? "子代理完整记录"}</h2>
            <p>{subtitle ?? titleParts.join(" · ")}</p>
          </div>
          <button className="icon-button" type="button" title="关闭" aria-label="关闭" onClick={onClose}><X size={18} /></button>
        </header>
        <div className="delegation-transcript-body">
          {transcriptError
            ? <div className="delegation-transcript-placeholder"><AlertCircle size={18} /><span>{transcriptError}</span></div>
            : transcript === undefined
              ? <div className="delegation-transcript-placeholder"><LoaderCircle size={18} className="spinning" /><span>正在读取子代理记录…</span></div>
              : transcript.length === 0
                ? <div className="delegation-transcript-placeholder"><span>该子代理会话没有可展示的消息。</span></div>
                : <TranscriptTimeline messages={transcript} onOpenArtifact={onOpenArtifact} />}
        </div>
      </div>
    </div>
  );
}

type TraceActivityItem =
  | { kind: "tool"; key: string; name: string; label: string; summary: string; timestamp?: number }
  | { kind: "thinking"; key: string; text: string; preview: string; timestamp?: number };

type TraceTimelineEntry =
  | { kind: "prompt"; key: string; index: number; texts: string[]; preview: string; defaultOpen: boolean; timestamp?: number }
  | { kind: "note"; key: string; text: string; timestamp?: number }
  | { kind: "activity"; key: string; items: TraceActivityItem[]; startAt?: number; endAt?: number }
  | { kind: "extension"; key: string; texts: string[]; timestamp?: number };

/** 连续工具/思考操作超过该阈值时默认折叠成一行汇总，避免 100+ 步长任务刷屏。 */
const AUTO_FOLD_ACTIVITY_THRESHOLD = 6;

function formatTraceClock(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const pad = (v: number): string => String(v).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function singleLinePreview(text: string, max = 96): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

/**
 * 把原始 ChatMessage[] 归并成干净的纵向执行时间线：
 * - 不再给每条工具调用渲染机器人头像与聊天气泡；
 * - 连续的 assistant 工具调用与思考块收拢到同一组平铺活动行（超过 6 步默认折叠为单行汇总）；
 * - 较长的初始指令默认折叠为一行摘要，进入页面即可直接看到执行脉络。
 */
export function buildTraceEntries(messages: readonly ChatMessage[]): TraceTimelineEntry[] {
  const entries: TraceTimelineEntry[] = [];
  let promptIndex = 0;

  const pushActivity = (item: TraceActivityItem): void => {
    const prev = entries[entries.length - 1];
    if (prev && prev.kind === "activity") {
      prev.items.push(item);
      if (item.timestamp) prev.endAt = item.timestamp;
    } else {
      entries.push({
        kind: "activity",
        key: `act-${item.key}`,
        items: [item],
        startAt: item.timestamp,
        endAt: item.timestamp
      });
    }
  };

  for (const message of messages) {
    if (message.role === "user") {
      const texts = message.blocks
        .filter((block): block is Extract<MessageBlock, { type: "text" }> => block.type === "text" && block.text.trim().length > 0)
        .map((block) => block.text);
      if (texts.length === 0) continue;
      const joined = texts.join("\n").trim();
      const lineCount = joined.split(/\r?\n/u).length;
      const defaultOpen = joined.length <= 160 && lineCount <= 2;
      entries.push({
        kind: "prompt",
        key: `prompt-${message.id}`,
        index: promptIndex,
        texts,
        preview: singleLinePreview(joined, 110),
        defaultOpen,
        timestamp: message.timestamp
      });
      promptIndex += 1;
      continue;
    }

    if (message.role === "extension") {
      const texts = message.blocks
        .filter((block): block is Extract<MessageBlock, { type: "text" }> => block.type === "text" && block.text.trim().length > 0)
        .map((block) => block.text);
      if (texts.length === 0) continue;
      entries.push({
        kind: "extension",
        key: `ext-${message.id}`,
        texts,
        timestamp: message.timestamp
      });
      continue;
    }

    for (let blockIndex = 0; blockIndex < message.blocks.length; blockIndex += 1) {
      const block = message.blocks[blockIndex]!;
      const blockKey = `${message.id}-${blockIndex}`;
      if (block.type === "text") {
        if (!block.text.trim()) continue;
        entries.push({
          kind: "note",
          key: `note-${blockKey}`,
          text: block.text,
          timestamp: message.timestamp
        });
      } else if (block.type === "thinking") {
        if (!block.text.trim()) continue;
        pushActivity({
          kind: "thinking",
          key: blockKey,
          text: block.text,
          preview: singleLinePreview(block.text, 88),
          timestamp: message.timestamp
        });
      } else if (block.type === "tool-call") {
        pushActivity({
          kind: "tool",
          key: blockKey,
          name: block.name,
          label: toolLabel(block.name),
          summary: toolCallRowSummary(block.name, block.arguments),
          timestamp: message.timestamp
        });
      }
    }
  }

  return entries;
}

function summarizeActivityGroup(items: readonly TraceActivityItem[]): { headline: string; breakdown: string } {
  const counts = new Map<string, number>();
  let toolCount = 0;
  let thinkingCount = 0;
  for (const item of items) {
    if (item.kind === "tool") {
      toolCount += 1;
      counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
    } else {
      thinkingCount += 1;
    }
  }
  const headlineParts: string[] = [];
  if (toolCount > 0) headlineParts.push(`${toolCount} 次操作`);
  if (thinkingCount > 0) headlineParts.push(`${thinkingCount} 段思考`);
  const topBreakdown = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([label, count]) => `${label} ${count}`)
    .join(" · ");
  return {
    headline: headlineParts.join(" · ") || `${items.length} 步`,
    breakdown: topBreakdown
  };
}

function renderToolIcon(name: string): ReactNode {
  const lower = name.toLowerCase();
  if (lower.includes("bash") || lower.includes("shell") || lower.includes("exec") || lower.includes("ssh") || lower.includes("terminal")) {
    return <Terminal size={13} />;
  }
  if (lower.includes("edit") || lower.includes("patch") || lower.includes("write")) {
    return <FilePenLine size={13} />;
  }
  if (lower.includes("read") || lower.includes("file") || lower.includes("ls") || lower.includes("list")) {
    return <FileText size={13} />;
  }
  if (lower.includes("grep") || lower.includes("find") || lower.includes("search") || lower.includes("glob")) {
    return <Search size={13} />;
  }
  if (lower.includes("browser") || lower.includes("web") || lower.includes("http") || lower.includes("fetch")) {
    return <Globe size={13} />;
  }
  if (lower.includes("delegate") || lower.includes("agent") || lower.includes("team")) {
    return <Bot size={13} />;
  }
  return <Wrench size={13} />;
}

function ActivityRows({ items }: { items: readonly TraceActivityItem[] }): ReactNode {
  return (
    <div className="trace-activity-rows">
      {items.map((item) =>
        item.kind === "tool" ? (
          <div className="delegation-transcript-tool" key={item.key}>
            <span className="trace-tool-icon" aria-hidden="true">{renderToolIcon(item.name)}</span>
            <strong>{item.label}</strong>
            {item.summary ? <span title={item.summary}>{item.summary}</span> : null}
          </div>
        ) : (
          <details className="delegation-transcript-thinking" key={item.key}>
            <summary>
              <ChevronRight size={12} className="trace-chevron" />
              <Sparkles size={12} className="trace-thinking-icon" />
              <span className="trace-thinking-label">思考过程</span>
              {item.preview ? <em className="trace-thinking-preview">{item.preview}</em> : null}
            </summary>
            <pre>{item.text}</pre>
          </details>
        )
      )}
    </div>
  );
}

export const TranscriptTimeline = memo(function TranscriptTimeline({ messages, onOpenArtifact }: { messages: ChatMessage[]; onOpenArtifact(artifact: Artifact): void }): ReactNode {
  const entries = useMemo(() => buildTraceEntries(messages), [messages]);

  return (
    <div className="delegation-transcript-timeline">
      {entries.map((entry) => {
        if (entry.kind === "prompt") {
          const clock = formatTraceClock(entry.timestamp);
          return (
            <div className="trace-node prompt" key={entry.key}>
              <span className="trace-rail-dot muted" aria-hidden="true" />
              <details className="trace-prompt-card" open={entry.defaultOpen}>
                <summary className="trace-prompt-head">
                  <ChevronRight size={12} className="trace-chevron" />
                  <strong>{entry.index === 0 ? "任务指令" : "补充指令"}</strong>
                  {entry.preview ? <span className="trace-prompt-preview">{entry.preview}</span> : null}
                  {clock ? <time className="trace-clock">{clock}</time> : null}
                </summary>
                <div className="trace-prompt-body">
                  {entry.texts.map((text, idx) => (
                    <RichContent key={`${entry.key}-${idx}`} streaming={false} artifactPrefix={`delegation-${entry.key}-${idx}`} onOpenArtifact={onOpenArtifact}>
                      {text}
                    </RichContent>
                  ))}
                </div>
              </details>
            </div>
          );
        }

        if (entry.kind === "note") {
          const clock = formatTraceClock(entry.timestamp);
          return (
            <div className="trace-node note" key={entry.key}>
              <span className="trace-rail-dot primary" aria-hidden="true" />
              <div className="trace-note-content">
                {clock ? <time className="trace-clock trace-note-clock">{clock}</time> : null}
                <div className="trace-prose">
                  <RichContent streaming={false} artifactPrefix={`delegation-${entry.key}`} onOpenArtifact={onOpenArtifact}>
                    {entry.text}
                  </RichContent>
                </div>
              </div>
            </div>
          );
        }

        if (entry.kind === "extension") {
          const clock = formatTraceClock(entry.timestamp);
          return (
            <div className="trace-node extension" key={entry.key}>
              <span className="trace-rail-dot muted" aria-hidden="true" />
              <div className="trace-extension-line">
                {clock ? <time className="trace-clock">{clock}</time> : null}
                <div className="trace-prose muted">
                  {entry.texts.map((text, idx) => (
                    <RichContent key={`${entry.key}-${idx}`} streaming={false} artifactPrefix={`delegation-${entry.key}-${idx}`} onOpenArtifact={onOpenArtifact}>
                      {text}
                    </RichContent>
                  ))}
                </div>
              </div>
            </div>
          );
        }

        // 连续工具调用与思考块合并为一组平铺活动流
        const shouldFold = entry.items.length > AUTO_FOLD_ACTIVITY_THRESHOLD;
        const { headline, breakdown } = summarizeActivityGroup(entry.items);
        const startClock = formatTraceClock(entry.startAt);
        const endClock = formatTraceClock(entry.endAt);
        const timeRange = startClock && endClock && startClock !== endClock ? `${startClock} – ${endClock}` : startClock;

        return (
          <div className="trace-node activity" key={entry.key}>
            <span className="trace-rail-dot ring" aria-hidden="true" />
            {shouldFold ? (
              <details className="trace-activity-fold">
                <summary className="trace-activity-fold-head">
                  <ChevronRight size={12} className="trace-chevron" />
                  <strong>{headline}</strong>
                  {breakdown ? <span className="trace-activity-breakdown">{breakdown}</span> : null}
                  {timeRange ? <time className="trace-clock">{timeRange}</time> : null}
                </summary>
                <div className="trace-activity-fold-body">
                  <ActivityRows items={entry.items} />
                </div>
              </details>
            ) : (
              <div className="trace-activity-card">
                <ActivityRows items={entry.items} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

/** 工具调用行的紧凑摘要：delegate_agent 用 goal 首行，路径型工具用 path，命令型用命令文本。 */
function toolCallRowSummary(name: string, args: unknown): string {
  if (name === "delegate_agent") {
    const preview = parseDelegateCallArgs(args);
    if (preview) {
      const actor = preview.subagent ?? delegationRoleLabels[preview.role as DelegationRole] ?? preview.role;
      return `委派${actor}：${preview.goal}`;
    }
  }
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const pathVal = typeof record.path === "string"
    ? record.path
    : typeof record.file_path === "string"
      ? record.file_path
      : typeof record.filePath === "string"
        ? record.filePath
        : undefined;
  if (pathVal) return pathVal;
  const cmdVal = typeof record.command === "string"
    ? record.command
    : typeof record.cmd === "string"
      ? record.cmd
      : undefined;
  if (cmdVal) return cmdVal.length > 100 ? `${cmdVal.slice(0, 99)}…` : cmdVal;
  const queryVal = typeof record.pattern === "string"
    ? record.pattern
    : typeof record.query === "string"
      ? record.query
      : typeof record.url === "string"
        ? record.url
        : undefined;
  if (queryVal) return queryVal.length > 90 ? `${queryVal.slice(0, 89)}…` : queryVal;
  return "";
}
