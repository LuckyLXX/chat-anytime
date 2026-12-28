import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentToolResult, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  defineTool,
  type AgentSession,
  type AgentSessionEvent,
  type InlineExtension,
  type ModelRuntime,
  type ToolDefinition
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AccessMode, AgentProfile, CompactionSettings, DelegationProgress, DelegationRole, DelegationStep, PermissionDecision, SubagentDefinition, ThinkingLevel } from "../shared/protocol.js";
import { createCheckpointExtension, snapshotTargetsFor, type CheckpointExtensionDeps } from "./runtime-checkpoint.js";
import { summarizeArgs } from "./runtime-permissions.js";
import { withCacheWarmingOff } from "./runtime-settings.js";
import { buildKillableShellTools } from "./runtime-shell-kill.js";
import { WorkspaceArtifactTracker } from "./workspace-artifact-tracker.js";
import { collectProducedArtifacts, isArtifactProducingTool, isNonArtifactShellCommand } from "./workspace-preview.js";

/**
 * Self-built subagent delegation. Replaces the old `pi-subagents` CLI shim that
 * intercepted the official Pi subagent extension. Here a `delegate_agent`
 * customTool creates a real child AgentSession in the same utility process,
 * runs it headlessly to completion, and returns the final assistant text. Only
 * one level of delegation is allowed: child sessions are created without the
 * delegate tool, so they cannot spawn grandchildren.
 *
 * 自定义子智能体是唯一的委派对象（2026-09-15 收敛）：`subagent` 必填且必须命中
 * 定义，未命中直接报错并列出可用名称。此前 `subagent` 可选、role 枚举同时是一条
 * 独立执行路径，AI 因此自由发明子代理——历史 36 次调用里 19 次（53%）没传
 * subagent，且最近 6 次全部如此，用户定义好的 code-reviewer/explorer 反而闲置。
 * role 现在只是展示用标签（DelegationProgress.role），不再影响子会话行为。
 */

export interface SubagentContext {
  modelRuntime: ModelRuntime;
  workspace: string;
  agentDir: string;
  agent: AgentProfile;
  thinkingLevel: ThinkingLevel;
  accessMode: AccessMode;
  model: { provider: string; id: string };
  /**
   * 双作用域合并后的自定义子智能体定义的读取器（delegate_agent 按名称引用）。
   * 必须用 getter 而不是数组快照：refreshSubagents() 换的是模块级数组引用，
   * 旧会话若捕获了旧数组，设置页新增/删除定义后就再也引用不到（2026-09-15 修）。
   */
  getSubagentCatalog?: () => SubagentDefinition[];
  /** 模型是否仍被勾选（用户在各服务商取消勾选后不应再被委派使用；缺省视为可用）。 */
  isModelEnabled?: (providerId: string, modelId: string) => boolean;
  /** 将目录 Model 交给子代理前的变换钩子（主进程用来套 token-limit 覆盖）。 */
  transformModel?: (model: Model<Api>) => Model<Api>;
  /** 动态读取应用层上下文自动压缩策略（缺省沿用 Pi 原生配置）。 */
  getCompactionSettings?: () => CompactionSettings | undefined;
  parentSessionId?: string;
  /** Route risky tool calls from the child through the same permission broker. */
  requestPermission(toolName: string, args: Record<string, unknown>, toolCallId: string): Promise<PermissionDecision>;
  /**
   * 为子代理构建浏览器自动化工具（定义 browserTools=true 时挂载）。由主进程侧
   * 接线：sessionKey 用父会话 id（权限弹卡与浏览器横幅归父会话），工作区/截图/
   * 上传目录与父会话同源。缺省（测试/演示）视为浏览器能力不可用。
   */
  buildBrowserTools?: () => ToolDefinition[];
  /**
   * 外部 Codex CLI（app-server）单次委派执行器：当命中的子智能体定义绑定了
   * `backend: "codex"` 或调用方显式传 `backend: "codex"` 时走此路径。
   */
  runCodexDelegation?: (input: {
    goal: string;
    role: DelegationRole;
    subagentDef: SubagentDefinition;
    modelOverride?: string;
    signal?: AbortSignal;
    onUpdate?: AgentToolUpdateCallback<unknown>;
  }) => Promise<AgentToolResult<unknown>>;
  /**
   * 外部 Antigravity CLI（`agy acp`）单次委派执行器：当命中的子智能体定义绑定了
   * `backend: "antigravity"` 或调用方显式传 `backend: "antigravity"` 时走此路径。
   */
  runAntigravityDelegation?: (input: {
    goal: string;
    role: DelegationRole;
    subagentDef: SubagentDefinition;
    modelOverride?: string;
    signal?: AbortSignal;
    onUpdate?: AgentToolUpdateCallback<unknown>;
  }) => Promise<AgentToolResult<unknown>>;
  /**
   * 父会话的 Checkpoint 快照依赖（缺省不挂）：子代理执行 write/edit/显式输出 bash 前
   * 快照进父会话的 checkpoints/<parentSessionId>.jsonl，toolCallId 记为父会话的
   * delegate_agent 调用 id，让父回复里的单文件一键回滚能直接撤销子代理改动。
   */
  checkpoint?: Omit<CheckpointExtensionDeps, "toolCallIdOverride" | "onSnapshot">;
  /** True when this context itself is a delegation child (blocks nesting). */
  isDelegationChild: boolean;
}

const DELEGATION_TIMEOUT_MS = 30 * 60 * 1000;

/** steps 上限：超出丢最老并在头部合成占位步骤（体积纪律，防快照过大）。 */
const MAX_DELEGATION_STEPS = 200;
/** label 长度上限（summarizeArgs 输出的命令行可能很长）。 */
const MAX_STEP_LABEL_CHARS = 120;
/** 被丢弃步骤的占位 toolCallId（不会与真实工具调用冲突）。 */
const DROPPED_PLACEHOLDER_ID = "__dropped__";

function truncatedLabel(label: string): string {
  return label.length > MAX_STEP_LABEL_CHARS ? `${label.slice(0, MAX_STEP_LABEL_CHARS - 1)}…` : label;
}

function durationText(from: number, to: number): string {
  const ms = Math.max(0, to - from);
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

/**
 * 子代理执行进度追踪：子会话的工具调用事件 → DelegationStep 列表 + 累计日志行。
 * 只存 label 不存 args/output（体积纪律），上限 200 步，超出丢最老并合成占位；
 * 结束/中止时把仍 running 的步骤封口为 error。snapshot() 供 onUpdate 转发与最终
 * toolResult details 复用（两者形状一致，渲染端同一套渲染逻辑）。
 */
export class DelegationTracker {
  private readonly steps: DelegationStep[] = [];
  private readonly stepById = new Map<string, DelegationStep>();
  private droppedCount = 0;

  constructor(private readonly base: Omit<DelegationProgress, "steps">) {}

  onToolStart(toolCallId: string, tool: string, rawLabel: string, startedAt: number): void {
    const step: DelegationStep = { toolCallId, tool, label: truncatedLabel(rawLabel), status: "running", startedAt };
    this.steps.push(step);
    this.stepById.set(toolCallId, step);
    this.trim();
  }

  onToolEnd(toolCallId: string, isError: boolean): void {
    const step = this.stepById.get(toolCallId);
    if (!step) return; // 已被 200 步截断丢弃
    step.status = isError ? "error" : "completed";
    step.completedAt = Date.now();
  }

  /** 结束/中止兜底：把仍 running 的步骤封口为 error。 */
  seal(): void {
    const now = Date.now();
    for (const step of this.steps) {
      if (step.status === "running") {
        step.status = "error";
        step.completedAt = now;
      }
    }
  }

  /** onUpdate 的 details 载荷：完整 DelegationProgress（含执行上下文）。 */
  snapshot(): DelegationProgress {
    return { ...this.base, steps: [...this.steps] };
  }

  /** UI 兜底文本：每步一行（● 运行中 / ✓ 完成 / ✗ 出错）。 */
  logText(): string {
    if (this.steps.length === 0) return "● 子代理正在启动…";
    return this.steps.map((step) => {
      if (step.status === "running") return `● ${step.label}`;
      const duration = step.completedAt !== undefined ? ` · ${durationText(step.startedAt, step.completedAt)}` : "";
      return `${step.status === "error" ? "✗" : "✓"} ${step.label}${duration}`;
    }).join("\n");
  }

  /** 超出上限时丢最老的真实步骤，占位保留并更新省略计数；总量恒 ≤ MAX（含占位）。 */
  private trim(): void {
    while (this.steps.length > MAX_DELEGATION_STEPS) {
      const first = this.steps.shift();
      if (!first) break;
      if (first.toolCallId !== DROPPED_PLACEHOLDER_ID) {
        this.droppedCount++;
        this.stepById.delete(first.toolCallId);
      }
    }
    if (this.droppedCount === 0) return;
    if (this.steps[0]?.toolCallId === DROPPED_PLACEHOLDER_ID) {
      this.steps[0]!.label = `（已省略 ${this.droppedCount} 个早期步骤）`;
      return;
    }
    // 头部没有占位：放入占位会超容量时先丢最老的真实步骤（首次触发会多丢一个）。
    if (this.steps.length >= MAX_DELEGATION_STEPS) {
      const first = this.steps.shift();
      if (first) {
        this.droppedCount++;
        this.stepById.delete(first.toolCallId);
      }
    }
    this.steps.unshift({
      toolCallId: DROPPED_PLACEHOLDER_ID,
      tool: "…",
      label: `（已省略 ${this.droppedCount} 个早期步骤）`,
      status: "completed",
      startedAt: this.steps[0]?.startedAt ?? Date.now()
    });
  }
}

export function assistantText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const content = (message as AssistantMessage).content;
  if (!Array.isArray(content)) return "";
  return content.filter((block): block is { type: "text"; text: string } => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}

/**
 * 子会话/团队成员的权限扩展：把子会话的工具调用落到父会话同一道权限门上。
 * 团队复用时传入自己的拒绝文案，避免权限卡把成员说成「子代理」。
 */
export function createChildPermissionExtension(
  requestPermission: SubagentContext["requestPermission"],
  denyReason = "用户已在 CA 中拒绝该子代理操作"
): InlineExtension {
  return {
    name: "chat-anytime-subagent-permissions",
    hidden: true,
    factory(pi) {
      pi.on("tool_call", async (event) => {
        const args = (event.input ?? {}) as Record<string, unknown>;
        const decision = await requestPermission(event.toolName, args, event.toolCallId);
        if (decision === "deny" || decision === "deny-always") return { block: true, reason: denyReason };
        return undefined;
      });
    }
  };
}

function childToolResultText(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const text = content
    .filter((part): part is { type: "text"; text: string } => Boolean(part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string"))
    .map((part) => part.text)
    .join("\n");
  return text || undefined;
}

function childChangedFilesFromResult(result: unknown): string[] {
  if (!result || typeof result !== "object") return [];
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== "object") return [];
  const raw = (details as { changedFiles?: unknown }).changedFiles;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => (item && typeof item === "object" && typeof (item as { relativePath?: unknown }).relativePath === "string"
      ? (item as { relativePath: string }).relativePath.trim()
      : ""))
    .filter(Boolean);
}

function runChildToCompletion(
  child: AgentSession,
  goal: string,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback<unknown> | undefined,
  tracker: DelegationTracker,
  workspace: string,
  onChangedFile?: (relativePath: string) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let lastText = "";
    const pendingTools = new Map<string, { args: Record<string, unknown>; startedAt: number; targets: string[] }>();
    const artifactProbes = new Set<Promise<void>>();
    const artifactTracker = onChangedFile && workspace ? new WorkspaceArtifactTracker() : undefined;
    artifactTracker?.start(workspace);
    // 每次 tracker 变更后转发一次：content=累计日志行（UI 兜底文本），details=结构化进度。
    const emit = (): void => {
      if (!onUpdate || settled) return;
      onUpdate({
        content: [{ type: "text", text: tracker.logText() }],
        details: { delegation: tracker.snapshot() }
      });
    };
    let unsubscribe: (() => void) | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      tracker.seal();
      emit();
      finish(() => { void child.abort(); reject(new Error("子代理被中止")); }, true);
    };
    const finish = (action: () => void, immediateStop = false): void => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      unsubscribe?.();
      if (immediateStop || artifactProbes.size === 0) {
        artifactTracker?.stop();
        action();
        return;
      }
      void Promise.allSettled([...artifactProbes]).finally(() => {
        artifactTracker?.stop();
        action();
      });
    };
    // 事件白名单（其余事件忽略，控制推送频率）：工具 start/end 驱动步骤列表，
    // message_end 只取最终文本，agent_end/agent_settled 封口并结算。
    unsubscribe = child.subscribe((event: AgentSessionEvent) => {
      switch (event.type) {
        case "tool_execution_start": {
          const args = (event.args ?? {}) as Record<string, unknown>;
          const startedAt = Date.now();
          tracker.onToolStart(event.toolCallId, event.toolName, summarizeArgs(event.toolName, args), startedAt);
          if (onChangedFile && workspace) {
            const targets = snapshotTargetsFor(workspace, event.toolName, args).map((item) => item.relativePath);
            if (event.toolName === "write" || event.toolName === "edit") {
              for (const rel of targets) artifactTracker?.recordExplicitWrite(rel, startedAt);
            }
            pendingTools.set(event.toolCallId, { args, startedAt, targets });
          }
          emit();
          break;
        }
        case "tool_execution_end": {
          const isError = Boolean(event.isError);
          tracker.onToolEnd(event.toolCallId, isError);
          const pending = pendingTools.get(event.toolCallId);
          pendingTools.delete(event.toolCallId);
          if (!isError && onChangedFile && workspace) {
            if (pending) {
              for (const relativePath of pending.targets) onChangedFile(relativePath);
            }
            for (const relativePath of childChangedFilesFromResult(event.result)) {
              onChangedFile(relativePath);
            }
            if (isArtifactProducingTool(event.toolName)) {
              const args = pending?.args ?? {};
              const startedAt = pending?.startedAt ?? Date.now();
              const output = childToolResultText(event.result);
              const probe = (async () => {
                const watchedCandidates = artifactTracker && !isNonArtifactShellCommand(event.toolName, args)
                  ? await artifactTracker.collectSince(startedAt, { workspace })
                  : undefined;
                const artifacts = await collectProducedArtifacts(workspace, event.toolName, args, output, startedAt, { watchedCandidates });
                for (const item of artifacts) onChangedFile(item.relativePath);
              })().catch(() => undefined).finally(() => {
                artifactProbes.delete(probe);
              });
              artifactProbes.add(probe);
            }
          }
          emit();
          break;
        }
        case "message_end":
          if (event.message.role === "assistant") {
            lastText = assistantText(event.message) || lastText;
          }
          break;
        case "agent_end":
          if (!event.willRetry) {
            tracker.seal();
            emit();
            finish(() => resolve(lastText));
          }
          break;
        case "agent_settled":
          tracker.seal();
          emit();
          finish(() => resolve(lastText));
          break;
      }
    });
    timeout = setTimeout(() => {
      tracker.seal();
      emit();
      finish(() => { void child.abort(); reject(new Error("子代理执行超时（30 分钟）")); }, true);
    }, DELEGATION_TIMEOUT_MS);
    timeout.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    void child.prompt(goal).catch((error) => {
      tracker.seal();
      emit();
      finish(() => reject(error instanceof Error ? error : new Error(String(error))), true);
    });
  });
}

const SAFE_DELEGATION_SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/u;

/**
 * 在当前助手的 delegations/ 顶层目录下按 sessionId 查找可续接的子代理 JSONL。
 * 只认安全字符 id、不递归进入 teams/，杜绝路径穿越与跨会话误开。
 */
export function findDelegationSessionFile(delegationsDir: string, sessionId: string): string | undefined {
  const trimmed = sessionId.trim();
  if (!trimmed || !SAFE_DELEGATION_SESSION_ID.test(trimmed)) return undefined;
  if (!existsSync(delegationsDir)) return undefined;
  let entries: string[];
  try {
    entries = readdirSync(delegationsDir);
  } catch {
    return undefined;
  }
  const exact = `${trimmed}.jsonl`;
  const suffix = `_${trimmed}.jsonl`;
  const direct = entries.find((name) => name === exact || name.endsWith(suffix));
  if (direct) return join(delegationsDir, direct);
  // 兜底：若文件名格式与 sessionId 不同，按首行 session header 的 id 匹配。
  for (const name of entries) {
    if (!name.toLowerCase().endsWith(".jsonl")) continue;
    const candidate = join(delegationsDir, name);
    try {
      const firstLine = readFileSync(candidate, "utf8").split("\n", 1)[0]?.trim();
      if (!firstLine) continue;
      const header = JSON.parse(firstLine) as { type?: unknown; id?: unknown };
      if (header.type === "session" && header.id === trimmed) return candidate;
    } catch {
      // 跳过不可读或损坏文件
    }
  }
  return undefined;
}

/**
 * 未提供 / 未命中 subagent 时的中文报错：把可用名称直接摆出来，避免模型再次
 * 凭空发明一个子代理。纯函数，供 runDelegation 使用并独立单测。
 */
export function buildSubagentReferenceError(key: string, catalog: SubagentDefinition[] | undefined): string {
  const available = catalog && catalog.length > 0
    ? `当前可用子智能体：${catalog.map((entry) => `${entry.name}（${entry.id}）`).join("、")}。`
    : "当前没有可用的子智能体，请先在「设置 → 资源 → 子智能体」中定义，或不要委派。";
  return key
    ? `没有名为「${key}」的子智能体，委派已拒绝。${available}`
    : `delegate_agent 必须指定 subagent（自定义子智能体的名称或 id）。${available}`;
}

/**
 * 子代理空产出时的报错。旧行为是把 `(子代理未返回文本)` 当正常结果返回，于是
 * 「模型空响应」被渲染成一次成功的委派（实测 4 次，全部是同一模型的空响应）；
 * 现在改为明确失败，并带上完整记录路径便于追查。纯函数，独立单测。
 */
export function buildEmptyDelegationOutputError(subagentName: string, stepCount: number, childSessionFile: string): string {
  const detail = stepCount === 0
    ? "子代理没有返回任何文本，也没有执行任何工具调用（通常是子代理模型返回了空响应）。"
    : `子代理执行了 ${stepCount} 个步骤，但没有返回任何文本。`;
  return `${detail}子智能体：${subagentName}；完整记录：${childSessionFile}`;
}

async function runDelegation(ctx: SubagentContext, parentToolCallId: string, params: { goal?: unknown; role?: unknown; modelId?: unknown; subagent?: unknown; backend?: unknown; resumeSessionId?: unknown }, signal: AbortSignal | undefined, onUpdate: AgentToolUpdateCallback<unknown> | undefined): Promise<AgentToolResult<unknown>> {
  if (ctx.isDelegationChild) throw new Error("子代理不能再创建子代理（仅支持一层委派）");
  const goal = String(params.goal ?? "").trim();
  if (!goal) throw new Error("delegate_agent 需要 goal 参数");
  const role = (typeof params.role === "string" ? params.role : "custom") as DelegationRole;
  const modelIdRaw = typeof params.modelId === "string" ? params.modelId.trim() : "";
  const subagentRaw = typeof params.subagent === "string" ? params.subagent.trim() : "";
  const resumeSessionId = typeof params.resumeSessionId === "string" ? params.resumeSessionId.trim() : "";
  const backendParam = params.backend === "codex" || params.backend === "antigravity" || params.backend === "pi" ? params.backend : undefined;
  // 唯一执行路径：必须命中自定义子智能体定义（按 id 或名称），否则直接拒绝并列出
  // 可用名称（旧行为是静默降级成 role 通用提示词，见文件头注释）。
  const catalog = ctx.getSubagentCatalog?.();
  const subagentDef = resolveSubagentDefinition(catalog, subagentRaw);
  if (!subagentDef) throw new Error(buildSubagentReferenceError(subagentRaw, catalog));
  // 外部 CLI 路由：调用方显式传 backend，或定义本身绑定了 codex / antigravity 时走对应适配器。
  const effectiveBackend = backendParam
    ?? (subagentDef.backend === "codex" ? "codex" : subagentDef.backend === "antigravity" ? "antigravity" : "pi");
  if (effectiveBackend === "codex") {
    if (resumeSessionId) {
      throw new Error("Codex CLI 单次委派暂不支持 resumeSessionId；如需多轮续聊请开启团队模式并调用 team_spawn(backend=\"codex\")");
    }
    if (!ctx.runCodexDelegation) {
      throw new Error("Codex CLI 接入不可用：请先在「设置 → 子智能体 → Codex CLI」中启用并配置");
    }
    const defModel = subagentDef.model?.provider === "codex" ? subagentDef.model.id : undefined;
    const explicitModel = modelIdRaw
      ? (modelIdRaw.startsWith("codex/") ? modelIdRaw.slice("codex/".length) : modelIdRaw)
      : undefined;
    const modelOverride = explicitModel || defModel;
    return await ctx.runCodexDelegation({
      goal,
      role,
      subagentDef,
      ...(modelOverride ? { modelOverride } : {}),
      ...(signal ? { signal } : {}),
      ...(onUpdate ? { onUpdate } : {})
    });
  }
  if (effectiveBackend === "antigravity") {
    if (resumeSessionId) {
      throw new Error("Antigravity CLI 单次委派暂不支持 resumeSessionId；如需多轮续聊请开启团队模式并调用 team_spawn(backend=\"antigravity\")");
    }
    if (!ctx.runAntigravityDelegation) {
      throw new Error("Antigravity CLI 接入不可用：请先在「设置 → 子智能体 → Antigravity CLI」中启用并配置");
    }
    const defModel = subagentDef.model?.provider === "antigravity" ? subagentDef.model.id : undefined;
    const explicitModel = modelIdRaw
      ? (modelIdRaw.startsWith("antigravity/") ? modelIdRaw.slice("antigravity/".length) : modelIdRaw)
      : undefined;
    const modelOverride = explicitModel || defModel;
    return await ctx.runAntigravityDelegation({
      goal,
      role,
      subagentDef,
      ...(modelOverride ? { modelOverride } : {}),
      ...(signal ? { signal } : {}),
      ...(onUpdate ? { onUpdate } : {})
    });
  }
  const requestedTarget = subagentDef.model ?? (modelIdRaw ? parseModelId(modelIdRaw, ctx.model) : ctx.model);
  // 显式指定的模型已被取消勾选时回退主会话模型（2026-09-02 审查：与设置页模型
  // 下拉同口径——被移除的模型不应再被委派使用；主会话模型通常不可能被移除）。
  const modelTarget = resolveDelegationModelTarget(requestedTarget, ctx.model, ctx.isModelEnabled);
  const childModel = ctx.modelRuntime.getModel(modelTarget.provider, modelTarget.id);
  if (!childModel || !delegationModelEnabled(modelTarget, ctx.isModelEnabled)) {
    throw new Error(`子代理模型不可用：${modelTarget.provider}/${modelTarget.id}`);
  }
  const resolvedChildModel = ctx.transformModel ? ctx.transformModel(childModel) : childModel;
  // 子代理系统提示 = 定义自己的 systemPrompt（+可选 AGENTS.md）+ 一行身份说明；
  // role 不参与提示词构造（它只是展示标签）。
  const childSystemPrompt = [subagentDef.systemPrompt, subagentDef.injectAgentsMd ? "请阅读并遵循当前工作区的 AGENTS.md。" : null].filter(Boolean).join("\n\n");
  const childInstruction = [`你是被主会话委派的子代理“${subagentDef.name}”。${subagentDef.description}`.trim()];

  const delegationsDir = join(ctx.agentDir, "chatanytime-sessions", ctx.agent.id, "delegations");
  let sessionManager: SessionManager;
  if (resumeSessionId) {
    const existingFile = findDelegationSessionFile(delegationsDir, resumeSessionId);
    if (!existingFile) {
      throw new Error(`找不到可续接的子代理会话「${resumeSessionId}」（可能已被删除或不属于当前助手）；请省略 resumeSessionId 发起新委派。`);
    }
    sessionManager = SessionManager.open(existingFile, delegationsDir);
  } else {
    sessionManager = SessionManager.create(ctx.workspace, delegationsDir);
  }
  const settingsManager = withCacheWarmingOff(SettingsManager.create(ctx.workspace, ctx.agentDir), {
    compaction: ctx.getCompactionSettings
  });
  const changedFilesMap = new Map<string, { relativePath: string }>();
  const recordChangedFile = (relativePath: string): void => {
    changedFilesMap.set(relativePath.toLowerCase(), { relativePath });
  };
  const extensions: InlineExtension[] = [
    createChildPermissionExtension(ctx.requestPermission),
    ...(ctx.checkpoint
      ? [createCheckpointExtension({
        ...ctx.checkpoint,
        toolCallIdOverride: () => parentToolCallId
      })]
      : [])
  ];
  const resourceLoader = new DefaultResourceLoader({
    cwd: ctx.workspace,
    agentDir: ctx.agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: extensions,
    systemPromptOverride: (base) => [base, childSystemPrompt, ...childInstruction].filter(Boolean).join("\n\n")
  });
  await resourceLoader.reload();
  // 浏览器能力（定义声明 + 主进程接线都存在时才挂）：与主会话共享同一浏览器实例、
  // 串行锁与总闸（enabled 闭包每次 execute 实读），导航等 browse 风险操作经
  // createChildPermissionExtension 走父会话同一道权限门。
  const childBrowserTools = childBrowserToolsFor(subagentDef, ctx.buildBrowserTools);
  // 子会话复用同一套 shell 包装：获得 Windows Git Bash `/proc/registry` 护栏与缺省超时，
  // 仅覆写注册表定义，不改变 setActiveToolsByName 的激活集。
  const childShellTools = buildKillableShellTools({
    cwd: ctx.workspace,
    commandPrefix: settingsManager.getShellCommandPrefix() ?? undefined,
    shellPath: settingsManager.getShellPath() ?? undefined
  }).tools;
  const childCustomTools = [...childShellTools, ...childBrowserTools];
  // 思考等级：定义里设了就用自己的（`off` 是显式档位，不是「未设」），否则继承主会话
  // 当前档位。子模型不支持的档位由 createAgentSession 按 Pi 口径自动钳制（读的是
  // 已经过 transformModel 的模型对象，所以用户在设置页声明的思考等级映射同样生效）。
  const requestedThinking = subagentDef.thinkingLevel ?? ctx.thinkingLevel;
  const { session: child } = await createAgentSession({
    cwd: ctx.workspace,
    modelRuntime: ctx.modelRuntime,
    model: resolvedChildModel,
    thinkingLevel: requestedThinking,
    sessionManager,
    settingsManager,
    resourceLoader,
    customTools: childCustomTools
  });

  try {
    const enabledBuiltinTools = subagentDef.tools !== "inherit"
      ? Object.entries(subagentDef.tools).filter(([, enabled]) => enabled).map(([name]) => name)
      : Object.entries(ctx.agent.tools ?? {}).filter(([, enabled]) => enabled).map(([name]) => name);
    // 激活集 = 原生工具 + 浏览器工具名（browser 族与主会话同策略：定义开启即整族
    // 常驻激活，总闸在 execute 内实时兜底；注册≠激活，两者必须同时成立）。
    await child.bindExtensions({ onError: () => { /* logged via permission broker path */ } });
    child.setActiveToolsByName([...enabledBuiltinTools, ...childBrowserTools.map((tool) => tool.name)]);
    const tracker = new DelegationTracker({
      childSessionId: child.sessionId,
      childSessionFile: child.sessionManager.getSessionFile() ?? child.sessionId,
      subagentName: subagentDef.name,
      ...(subagentDef.color ? { subagentColor: subagentDef.color } : {}),
      role,
      model: modelTarget,
      // 取子会话自己的档位（= 钳制后的实际生效值），而不是请求值——面板上要能看出
      // 「设了最高但子模型只到 high」这类降级。
      thinkingLevel: child.thinkingLevel
    });
    const result = await runChildToCompletion(child, goal, signal, onUpdate, tracker, ctx.workspace, recordChangedFile);
    const progress = tracker.snapshot();
    // 空产出不再伪装成成功结果（旧行为返回 `(子代理未返回文本)` 占位文本）。
    if (!result.trim()) {
      throw new Error(buildEmptyDelegationOutputError(subagentDef.name, progress.steps.length, progress.childSessionFile));
    }
    const changedFiles = [...changedFilesMap.values()];
    return {
      content: [{ type: "text", text: `${result}\n\n[subagent_session: ${progress.childSessionId}]` }],
      details: {
        goal,
        ...progress,
        ...(changedFiles.length > 0 ? { changedFiles } : {})
      }
    };
  } finally {
    child.dispose();
  }
}

export function parseModelId(modelId: string, fallback: { provider: string; id: string }): { provider: string; id: string } {
  const slash = modelId.indexOf("/");
  return slash > 0 ? { provider: modelId.slice(0, slash), id: modelId.slice(slash + 1) } : fallback;
}

/** 委派模型是否可用：无校验器（主进程未挂目录）时一律视为可用。 */
export function delegationModelEnabled(target: { provider: string; id: string }, isModelEnabled: ((providerId: string, modelId: string) => boolean) | undefined): boolean {
  return !isModelEnabled || isModelEnabled(target.provider, target.id);
}

/**
 * 子代理模型目标解析：显式指定（子智能体定义 / modelId 参数）且未被取消勾选时
 * 用之，否则回退主会话模型（与设置页模型下拉同口径）。纯函数，供 runDelegation
 * 使用并独立单测。
 */
export function resolveDelegationModelTarget(
  requested: { provider: string; id: string },
  fallback: { provider: string; id: string },
  isModelEnabled: ((providerId: string, modelId: string) => boolean) | undefined
): { provider: string; id: string } {
  return delegationModelEnabled(requested, isModelEnabled) ? requested : fallback;
}

/** 按 id（优先）或名称匹配自定义子智能体定义；未命中返回 undefined。 */
export function resolveSubagentDefinition(catalog: SubagentDefinition[] | undefined, key: string): SubagentDefinition | undefined {
  if (!catalog || !key) return undefined;
  return catalog.find((entry) => entry.id === key) ?? catalog.find((entry) => entry.name === key);
}

/**
 * 子代理 customTools 的决策（纯函数，独立单测）：定义声明 browserTools 且主进程
 * 提供了构建器时返回浏览器工具族，否则空数组（行为与现状完全一致）。
 */
export function childBrowserToolsFor(
  definition: Pick<SubagentDefinition, "browserTools">,
  builder: (() => ToolDefinition[]) | undefined
): ToolDefinition[] {
  return definition.browserTools === true && builder ? builder() : [];
}

/**
 * 构建“可用子智能体清单”注入主会话系统提示。文案是硬约束而不是建议：清单是委派的
 * 唯一对象，subagent 必填、只能填这里的名称或 id（旧文案「需要时按名称传给」实测挡
 * 不住模型自由发挥）。catalog 为空返回 undefined（不注入，也不注册工具）。
 */
export function buildSubagentPromptBlock(catalog: SubagentDefinition[] | undefined): string | undefined {
  if (!catalog || catalog.length === 0) return undefined;
  const lines = catalog.map((entry) => {
    const modeTag = entry.tools !== "inherit" && !entry.tools.write && !entry.tools.edit ? "只读" : "可写";
    const runtimeTag = entry.backend === "codex"
      ? (entry.model?.provider === "codex" ? `Codex CLI · ${entry.model.id}` : "Codex CLI")
      : entry.backend === "antigravity"
        ? (entry.model?.provider === "antigravity" ? `Antigravity CLI · ${entry.model.id}` : "Antigravity CLI")
        : entry.model
          ? `模型: ${entry.model.id}`
          : undefined;
    const tags = [modeTag, runtimeTag].filter(Boolean).join(" · ");
    return `- ${entry.name}${entry.color ? ` （${entry.color}）` : ""} [${tags}] — ${entry.description || "自定义子智能体"}`;
  });
  return [
    "以下自定义子智能体是 delegate_agent 的唯一委派对象（同时可供团队模式 team_spawn 选用）：subagent 参数必填，且只能填下面清单里的名称或 id，名字对不上会被直接拒绝。没有合适的子智能体时不要委派，也不要自己发明名称或改用 role。",
    "（role 只是展示用标签，不构成一条独立的委派路径；小任务返工修复时可传上次返回的 subagent_session 给 resumeSessionId 续接原上下文。）",
    ...lines
  ].join("\n");
}

/** Build the subagent customTools for a session. Empty when nesting is blocked. */
export function createSubagentTools(ctx: SubagentContext): ToolDefinition[] {
  if (ctx.isDelegationChild) return [];
  return [
    defineTool({
      name: "delegate_agent",
      label: "委派子代理",
      description: "把一个独立子任务委派给子代理执行并等待结果返回。subagent 必填，取值为系统提示「可用子智能体」清单里的名称或 id，未命中会被拒绝。子代理在同一工作区内运行，不能再创建子代理。小任务返工修复时可传 resumeSessionId 续接原会话上下文。",
      promptSnippet: "delegate_agent: 委派独立子任务给子代理并等待结果（支持 resumeSessionId 续聊）",
      parameters: Type.Object({
        goal: Type.String({ description: "子代理要完成的具体目标，应足够独立、可单独完成" }),
        role: Type.Optional(Type.Union([
          Type.Literal("explore"),
          Type.Literal("research"),
          Type.Literal("implement"),
          Type.Literal("review"),
          Type.Literal("custom")
        ], { description: "可选展示标签，仅用于委派节点上的文字，不影响子代理行为" })),
        modelId: Type.Optional(Type.String({ description: "可选，provider/id 形式的模型；缺省沿用子智能体定义或当前会话模型" })),
        subagent: Type.String({ description: "必填：可用子智能体的名称或 id（见系统提示的「可用子智能体」清单）" }),
        resumeSessionId: Type.Optional(Type.String({ description: "可选：续接之前 delegate_agent 返回的 subagent_session id，在同一子代理上下文中继续修复或追问（仅 Pi 后端）" })),
        backend: Type.Optional(Type.Union([
          Type.Literal("pi"),
          Type.Literal("codex"),
          Type.Literal("antigravity")
        ], { description: "可选：运行后端（缺省按子智能体定义，默认 pi；支持 codex 或 antigravity 外部 CLI）" }))
      }),
      execute: async (toolCallId, params, signal, onUpdate) => runDelegation(ctx, toolCallId, (params ?? {}) as { goal?: unknown; role?: unknown; modelId?: unknown; subagent?: unknown; backend?: unknown; resumeSessionId?: unknown }, signal, onUpdate)
    })
  ];
}
