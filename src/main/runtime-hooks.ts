// 钩子运行时：第三个 app-owned inline extension（pidesktop-hooks），模式与
// runtime-permissions.ts（阻断型 tool_call）和 tool-audit.ts（观察型订阅）一致。
// 事件 handler 在触发时动态读取 rules() 缓存，因此规则增删改只需刷新缓存，
// 不需要重建会话。缓存纪律：钩子输出**绝不进入系统提示词或工具 schema**——上下文只
// 通过 stdin JSON 与 HOOK_* 环境变量交给命令；唯一的例外是命令钩子显式返回
// additionalContext 时把自由文本注入**对话尾部**（sendMessage，工具结果式补充），
// 前缀缓存零影响。通知经 hook-notify 推送由主进程显示。信任模型：命令是用户自写
// 配置，等同终端输入，不经 agent 权限门。

import { spawn } from "node:child_process";
import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { HookAction, HookRule, RuntimeMessage } from "../shared/protocol.js";
import { HOOK_TIMEOUT_DEFAULT_MS, HOOK_TIMEOUT_MAX_MS, type ConfiguredHook } from "./hooks-config.js";
import { isAbortedOutcome } from "./run-outcome.js";

/** 事件触发时交给钩子动作的上下文（命令经 stdin JSON / HOOK_* env 获取）。 */
export interface HookContext {
  event: string;
  sessionId: string;
  sessionTitle: string;
  agentName: string;
  workspace?: string;
  /** 仅工具事件。 */
  toolName?: string;
  /** 仅工具事件：tool_call 的 input / tool_execution_end 的 args / tool_result 的 input。 */
  toolInput?: unknown;
  /** 仅 tool_execution_end / tool_result；agent_end 时也用它标记整次回复是否失败。 */
  isError?: boolean;
  /** 仅 user_input：用户提交的文本（也是 deny 正则的匹配对象）。 */
  inputText?: string;
  /** 仅 user_input：输入来源 interactive / rpc / extension。 */
  source?: string;
  /** 仅 user_input：流式期间的投递方式 steer / followUp（空闲时缺省）。 */
  streamingBehavior?: string;
  /** 仅 session_before_compact（manual / threshold / overflow）与 session_end（销毁原因）。 */
  reason?: string;
  /** 仅 session_before_compact：溢出恢复时本次压缩后是否重试该轮。 */
  willRetry?: boolean;
  /** 工具执行、单轮调用或整次回复的耗时毫秒。 */
  durationMs?: number;
  /**
   * 仅 agent_end：整次回复被用户中止（点停止）。中止不是「完成」——
   * notify 动作在这种情况下不弹桌面通知；http / command 动作照常执行，
   * 靠这个标记区分「跑完了」与「被打断了」。
   */
  aborted?: boolean;
  /** 仅 turn_end / agent_end：该轮或整次回复的 token 用量与成本（模型/中转站未上报时缺省）；agent_end 时 isError 标记该次回复是否失败。 */
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: number;
  };
}

export interface HooksExtensionDeps {
  /** 双作用域合并后的规则缓存（pi-runtime 刷新，触发时读取）。 */
  rules: () => ConfiguredHook[];
  /** settings.hooks 总开关的实时读取。 */
  enabled: () => boolean;
  workspace: () => string | undefined;
  agentName: () => string;
  sessionId: () => string;
  sessionTitle: () => string;
  post: (message: RuntimeMessage) => void;
  /** 项目规则只有在当前工作区与规则内容指纹均获批准后才执行。 */
  trust: (entry: ConfiguredHook) => boolean;
  /** 分屏/激活可见性：通知动作据此携带 visible，主进程在“用户正盯着看”时免打扰。 */
  isSessionRendered?: (sessionId: string | undefined) => boolean;
  /**
   * 可选的通知抑制判定：返回非空原因时跳过本次 notify 桌面通知（不发 hook-notify，
   * 将原因记入 hook-run detail），不影响 http / command / block 动作。
   * 用于总控模式下抑制向总控汇报的后台任务、静默分诊会话或刚派单尚未收口轮次的重复通知。
   */
  suppressNotify?: (context: HookContext) => string | undefined;
}

export interface CommandRunResult {
  exitCode: number | undefined;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface HookActionOutcome {
  ok: boolean;
  /** 阻断型评估为拦截（tool_call / user_input / session_before_compact）。 */
  blocked?: boolean;
  reason?: string;
  /** 面板“测试”展示的输出摘要。 */
  detail: string;
  durationMs: number;
  /** command 动作 stdout 的 JSON 输出（非 JSON 时缺省）。 */
  output?: HookJsonOutput;
}

const OUTPUT_CAP = 8_192;
/** 注入对话尾部的单条文本上限（超过则截断并在 hook-run 里标注）。 */
const HOOK_CONTEXT_CAP = 4_096;

function truncateOutput(value: string): string {
  return value.length <= OUTPUT_CAP ? value : `${value.slice(0, OUTPUT_CAP)}…<截断>`;
}

/**
 * 命令钩子 stdout 的统一输出协议（全部字段可选，向后兼容既有的 block/reason）。
 * 非 JSON stdout 只当诊断文本，不算失败；事件不匹配的字段由 planHookEffects 如实报告。
 */
export interface HookJsonOutput {
  block?: boolean;
  /** 与 block 等价（兼容写法）。 */
  decision?: string;
  /** false 等价于 block（兼容写法）。 */
  continue?: boolean;
  reason?: string;
  /** 交给模型的补充说明：注入对话尾部（不进系统提示词、不进工具 schema）。 */
  additionalContext?: string;
  /** 仅 tool_call：改写工具入参（原地 merge 进 event.input）。 */
  updatedInput?: Record<string, unknown>;
  /** 仅 user_input：改写用户输入。 */
  userInput?: string;
  /** 仅 tool_result：追加到工具结果末尾的文本。 */
  toolResult?: string;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 解析命令钩子的 stdout JSON；非 JSON（或以非 `{` 开头）一律当作诊断文本。 */
export function parseHookJsonOutput(stdout: string): HookJsonOutput | undefined {
  const text = stdout.trim();
  if (!text.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isJsonRecord(parsed) ? parsed as HookJsonOutput : undefined;
  } catch {
    return undefined;
  }
}

/** 一条钩子输出在各事件下能生效的效果；不匹配的字段进 ignored，由调用方如实报告。 */
export interface HookEffects {
  applied: string[];
  ignored: string[];
  updatedInput?: Record<string, unknown>;
  userInput?: string;
  toolResult?: string;
  additionalContext?: string;
}

export function planHookEffects(event: HookRule["event"], output: HookJsonOutput | undefined, options: { observing?: boolean } = {}): HookEffects {
  const effects: HookEffects = { applied: [], ignored: [] };
  if (!output) return effects;
  const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value : undefined;

  // additionalContext 在任何事件都能注入对话尾部（session_end 例外，没有可用会话）。
  const additionalContext = text(output.additionalContext);
  if (additionalContext) effects.additionalContext = additionalContext;

  // 观察语义（发出即不管）拿不到返回值，因此改写的三类字段都来不及生效——如实归入 ignored。
  if (options.observing) {
    if (output.updatedInput !== undefined) effects.ignored.push("updatedInput");
    if (text(output.userInput) !== undefined) effects.ignored.push("userInput");
    if (text(output.toolResult) !== undefined) effects.ignored.push("toolResult");
    return effects;
  }

  if (output.updatedInput !== undefined) {
    if (event === "tool_call" && isJsonRecord(output.updatedInput)) effects.updatedInput = output.updatedInput;
    else effects.ignored.push("updatedInput");
  }
  const userInput = text(output.userInput);
  if (userInput !== undefined) {
    if (event === "user_input") effects.userInput = userInput;
    else effects.ignored.push("userInput");
  }
  const toolResult = text(output.toolResult);
  if (toolResult !== undefined) {
    if (event === "tool_result") effects.toolResult = toolResult;
    else effects.ignored.push("toolResult");
  }
  return effects;
}

/** 钩子匹配的目标文本：bash/powershell 用命令行，其余工具用参数 JSON（覆盖 path/file_path 等）。 */
export function hookMatchText(toolName: string, toolInput: unknown): string {
  if (toolName === "bash" || toolName === "powershell") {
    const command = (toolInput as { command?: unknown } | undefined)?.command;
    if (typeof command === "string") return command;
  }
  try {
    return JSON.stringify(toolInput ?? {}) ?? "";
  } catch {
    return "";
  }
}

/**
 * 工具名 matcher 语义（2026-09-28 行为变更，借鉴 ZCode）：
 * 只含字母/数字/下划线/竖线的 matcher（如 `bash|write|edit`）按**精确工具名集合**匹配——
 * 用户心智就是集合，旧版当正则会跟 `edit_file` 之类意外命中；
 * 含其它字符的仍按正则（`^ed.*`、`\\.ts$` 这类既有配置行为不变）。
 */
const EXACT_MATCHER_PATTERN = /^[A-Za-z0-9_|]+$/u;

export function toolMatcherMatches(matcher: string | undefined, toolName: string): boolean {
  if (!matcher) return true;
  if (EXACT_MATCHER_PATTERN.test(matcher)) return matcher.split("|").includes(toolName);
  try {
    return new RegExp(matcher, "u").test(toolName);
  } catch {
    return false;
  }
}

function baseContext(deps: HooksExtensionDeps, event: string): HookContext {
  return {
    event,
    sessionId: deps.sessionId(),
    sessionTitle: deps.sessionTitle(),
    agentName: deps.agentName(),
    workspace: deps.workspace()
  };
}

/**
 * 耗时的中文可读文案：{duration} 占位符用它。
 *
 * 口径（与聊天区「回答耗时」不同的取景——这里是给人读的）：
 * - < 1 秒：`450 毫秒`
 * - < 60 秒：`12.3 秒`（一位小数）
 * - ≥ 60 秒：`1 分 23 秒` / `2 分 05 秒`（秒补零到两位，读起来更像计时器）
 * - ≥ 1 小时：`1 小时 02 分`
 *
 * 纯函数、无 i18n 依赖（钩子文案全是用户自写，这里只提供一个中文默认值，
 * 用户不写 {duration} 就完全用不到）。
 */
export function formatHookDuration(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return "";
  const totalSeconds = durationMs / 1000;
  if (totalSeconds < 1) return `${Math.round(durationMs)} 毫秒`;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)} 秒`;
  const totalWholeSeconds = Math.round(totalSeconds);
  const hours = Math.floor(totalWholeSeconds / 3600);
  const minutes = Math.floor((totalWholeSeconds % 3600) / 60);
  const seconds = totalWholeSeconds % 60;
  if (hours > 0) return `${hours} 小时 ${String(minutes).padStart(2, "0")} 分`;
  return `${minutes} 分 ${String(seconds).padStart(2, "0")} 秒`;
}

/** notify 标题/正文里的 {sessionId} 等占位符替换。 */
function fillTemplate(text: string, context: HookContext): string {
  const replacements: Record<string, string> = {
    event: context.event,
    sessionId: context.sessionId,
    sessionTitle: context.sessionTitle,
    agentName: context.agentName,
    workspace: context.workspace ?? "",
    toolName: context.toolName ?? "",
    // {durationMs} = 原始毫秒整数（命令/HTTP 钩子按数字取用）；
    // {duration} = 同一时长的中文可读文案（通知正文用）；
    // {result} = 结局词（完成 / 失败 / 已中止）——一次只弹一条通知时用它区分结局。
    durationMs: context.durationMs !== undefined ? String(context.durationMs) : "",
    duration: formatHookDuration(context.durationMs),
    aborted: context.aborted ? "true" : "",
    isError: context.isError ? "true" : "",
    result: context.aborted ? "已中止" : context.isError ? "失败" : "完成"
  };
  return text.replace(/\{(\w+)\}/gu, (whole, key: string) => key in replacements ? replacements[key] ?? "" : whole);
}

function hookTimeoutMs(rule: HookRule): number {
  const value = rule.timeoutMs ?? HOOK_TIMEOUT_DEFAULT_MS;
  return Math.min(HOOK_TIMEOUT_MAX_MS, Math.max(1_000, value));
}

const HOOK_FORCE_CLOSE_GRACE_MS = 1_500;
const activeHookChildren = new Set<{ sessionId: string; terminate: () => void }>();

/** 强制回收指定会话（或全部）在途命令钩子子进程，避免会话销毁/应用退出时留下孤儿进程或挂起 Promise。 */
export function disposeHookProcesses(sessionId?: string): void {
  for (const item of [...activeHookChildren]) {
    if (sessionId && item.sessionId !== sessionId) continue;
    item.terminate();
  }
}

/**
 * 运行一条 command 动作：shell 语义（Windows 下 cmd /c），stdin 收完整上下文
 * JSON，附加 HOOK_* 环境变量；超时强杀（Windows 用 taskkill /T、POSIX 按进程组杀整棵进程树，
 * 并在短宽限后强制断开 stdio 结算，避免孙进程占住管道导致回合与 commandQueue 永久死锁）。
 * 永不 reject——失败信息进结果字段。
 */
export function runHookCommand(rule: HookRule, context: HookContext): Promise<CommandRunResult> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const command = rule.action.kind === "command" ? rule.action.command : "";
    const timeoutMs = hookTimeoutMs(rule);
    let stdoutText = "";
    let stderrText = "";
    let spawnError: string | undefined;
    let timedOut = false;
    let settled = false;
    let forceCloseTimer: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(command, {
      shell: true,
      detached: process.platform !== "win32",
      cwd: context.workspace || undefined,
      windowsHide: true,
      env: {
        ...process.env,
        HOOK_EVENT: context.event,
        HOOK_SESSION_ID: context.sessionId,
        HOOK_SESSION_TITLE: context.sessionTitle,
        HOOK_AGENT: context.agentName,
        HOOK_WORKSPACE: context.workspace ?? "",
        HOOK_TOOL: context.toolName ?? ""
      }
    });
    const killTree = (): void => {
      if (process.platform === "win32" && child.pid) {
        // shell:true 在 Windows 是 cmd 包装进程，kill() 只杀 cmd；taskkill /T 连子进程一起杀。
        try {
          const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
          killer.on("error", () => {
            try { child.kill("SIGKILL"); } catch { /* ignore */ }
          });
        } catch {
          try { child.kill("SIGKILL"); } catch { /* ignore */ }
        }
        return;
      }
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          // 进程组已退或不支持，退回直杀
        }
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    };
    const finish = (exitCode: number | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceCloseTimer) {
        clearTimeout(forceCloseTimer);
        forceCloseTimer = undefined;
      }
      activeHookChildren.delete(tracked);
      resolve({
        exitCode,
        stdout: truncateOutput(stdoutText),
        stderr: truncateOutput(spawnError ? `命令启动失败：${spawnError}${stderrText ? `\n${stderrText}` : ""}` : stderrText),
        timedOut,
        durationMs: Date.now() - startedAt
      });
    };
    const forceAbort = (asTimeout: boolean): void => {
      if (settled) return;
      if (asTimeout) timedOut = true;
      killTree();
      // 若孙进程继续占住继承的 stdout/stderr 管道，child 的 close 事件可能永不到达；
      // 设短宽限后强制断开 stdio 并结算 Promise，绝不永久死锁回合与全局 commandQueue。
      if (!forceCloseTimer) {
        forceCloseTimer = setTimeout(() => {
          forceCloseTimer = undefined;
          try { child.stdout?.destroy(); } catch { /* ignore */ }
          try { child.stderr?.destroy(); } catch { /* ignore */ }
          try { child.stdin?.destroy(); } catch { /* ignore */ }
          finish(undefined);
        }, HOOK_FORCE_CLOSE_GRACE_MS);
        forceCloseTimer.unref?.();
      }
    };
    const tracked = {
      sessionId: context.sessionId,
      terminate: () => forceAbort(false)
    };
    activeHookChildren.add(tracked);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutText.length < OUTPUT_CAP) stdoutText += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrText.length < OUTPUT_CAP) stderrText += chunk.toString("utf8");
    });
    const timer = setTimeout(() => forceAbort(true), timeoutMs);
    timer.unref?.();
    child.on("error", (error) => {
      spawnError = error.message;
      finish(undefined);
    });
    child.on("close", (exitCode) => finish(exitCode ?? undefined));
    try {
      child.stdin.on("error", () => undefined); // 命令不读 stdin（EPIPE）不算失败
      child.stdin.end(JSON.stringify(context, null, 2), "utf8");
    } catch {
      // stdin 写失败不影响命令本身
    }
  });
}

/** block 动作的纯评估：任一 deny 命中即拦截。text 是匹配对象（命令行 / 参数 JSON / 用户输入）。 */
export function evaluateBlockText(rule: HookRule, text: string, label: string): { blocked: boolean; reason?: string } {
  if (rule.action.kind !== "block") return { blocked: false };
  for (const pattern of rule.action.deny) {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, "u");
    } catch {
      continue;
    }
    if (regex.test(text)) return { blocked: true, reason: `钩子「${rule.name}」拦截了 ${label}：命中规则 ${pattern}` };
  }
  return { blocked: false };
}

/** block 动作在工具事件上的评估：匹配文本取命令行 / 参数 JSON。 */
export function evaluateBlockAction(rule: HookRule, toolName: string, toolInput: unknown): { blocked: boolean; reason?: string } {
  return evaluateBlockText(rule, hookMatchText(toolName, toolInput), toolName);
}

/**
 * 用 tool_call 的 block 规则评估一次「等价的工具调用」。
 *
 * 验收命令由 todo_write 内部执行，不是一次真的 bash 工具调用，用户配的 deny
 * 规则（`rm -rf` 之类）理应同样生效——否则「所有能起 shell 的路径都过同一道
 * 钩子」就有了一个后门。这里复用与扩展完全相同的 matcher / 项目信任 / 规则
 * 评估，只是不执行命令动作（那是观察/改写轴，验收命令没有可改写的参数）。
 */
export function evaluateToolCallBlock(
  deps: HooksExtensionDeps,
  toolName: string,
  toolInput: unknown
): { blocked: boolean; reason?: string } {
  if (!deps.enabled()) return { blocked: false };
  for (const entry of deps.rules()) {
    if (entry.rule.event !== "tool_call" || entry.rule.disabled === true) continue;
    if (!toolMatcherMatches(entry.rule.matcher, toolName)) continue;
    if (entry.scope === "project" && !deps.trust(entry)) continue;
    const verdict = evaluateBlockAction(entry.rule, toolName, toolInput);
    if (verdict.blocked) return verdict;
  }
  return { blocked: false };
}

/** 某个事件下 deny 正则的匹配文本：user_input 用输入文本，工具事件用命令行 / 参数 JSON。 */
export function hookMatchTextForEvent(event: HookRule["event"], context: HookContext): string {
  if (event === "user_input") return context.inputText ?? "";
  return hookMatchText(context.toolName ?? "", context.toolInput);
}

/** 阻断型 command 的判定：退出码 2，或 stdout 输出 block / decision:"block" / continue:false。 */
function blockingCommandVerdict(result: CommandRunResult): { blocked: boolean; reason?: string } {
  if (result.timedOut) return { blocked: false };
  const output = parseHookJsonOutput(result.stdout);
  const stderrLine = (result.stderr.trim().split(/\r?\n/u)[0] ?? "").trim();
  if (result.exitCode === 2) {
    const reason = (typeof output?.reason === "string" ? output.reason.trim() : "")
      || stderrLine
      || (output ? "" : (result.stdout.trim().split(/\r?\n/u)[0] ?? "").trim())
      || "阻断型钩子命令以退出码 2 结束";
    return { blocked: true, reason };
  }
  if (output && (output.block === true || output.decision === "block" || output.continue === false)) {
    return { blocked: true, reason: typeof output.reason === "string" && output.reason.trim() ? output.reason.trim() : "阻断型钩子命令请求拦截" };
  }
  return { blocked: false };
}

/** 执行单条钩子动作（block 除外——它只在 tool_call 路径做纯评估）。 */
export async function executeHookAction(rule: HookRule, context: HookContext, deps: Pick<HooksExtensionDeps, "post" | "isSessionRendered" | "suppressNotify">): Promise<HookActionOutcome> {
  const action = rule.action;
  if (action.kind === "notify") {
    // 中止（用户点停止）不弹通知：中止不是「完成」，弹「任务完成」是谎报。
    // http / command 动作不受影响——它们是数据通路，用户自己判断怎么处理。
    if (context.aborted === true) {
      return { ok: true, detail: "已中止，未发送通知", durationMs: 0 };
    }
    const suppressedReason = deps.suppressNotify?.(context);
    if (suppressedReason) {
      return { ok: true, detail: suppressedReason, durationMs: 0 };
    }
    const title = fillTemplate(action.title?.trim() || `CA：${context.event}`, context);
    const body = fillTemplate(action.body?.trim() || `${context.sessionTitle}${context.toolName ? ` · ${context.toolName}` : ""}`, context);
    // sessionId 让主进程能判断“这条通知是否关于用户正盯着看的会话”，聚焦时免打扰；
    // visible 进一步覆盖分屏：watched 格子里的会话同样算“正盯着看”。
    deps.post({ type: "hook-notify", title, body, sessionId: context.sessionId, visible: deps.isSessionRendered?.(context.sessionId) });
    return { ok: true, detail: `通知：${title}`, durationMs: 0 };
  }
  if (action.kind === "http") {
    const startedAt = Date.now();
    try {
      const response = await fetch(action.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(context),
        signal: AbortSignal.timeout(10_000)
      });
      await response.body?.cancel().catch(() => undefined);
      return { ok: response.ok, detail: `HTTP ${response.status} ${response.statusText}`.trim(), durationMs: Date.now() - startedAt };
    } catch (error) {
      return { ok: false, detail: `推送失败：${error instanceof Error ? error.message : String(error)}`, durationMs: Date.now() - startedAt };
    }
  }
  if (action.kind === "command") {
    const result = await runHookCommand(rule, context);
    const lines = [result.stdout, result.stderr].map((part) => part.trim()).filter(Boolean);
    const verdict = action.blocking === true && (context.event === "tool_call" || context.event === "user_input" || context.event === "session_before_compact") ? blockingCommandVerdict(result) : { blocked: false };
    const output = parseHookJsonOutput(result.stdout);
    return {
      ok: verdict.blocked || (!result.timedOut && result.exitCode === 0),
      blocked: verdict.blocked || undefined,
      reason: verdict.reason,
      detail: [
        result.timedOut ? `命令超时（${hookTimeoutMs(rule) / 1000}s）被终止` : `退出码 ${result.exitCode ?? "未知"}`,
        ...lines
      ].join("\n"),
      durationMs: result.durationMs,
      ...(output ? { output } : {})
    };
  }
  return { ok: false, detail: "未知动作类型", durationMs: 0 };
}

function warn(deps: HooksExtensionDeps, message: string): void {
  deps.post({ type: "log", level: "warn", message });
}

/** 阻断播报按事件说人话：吞输入、取消压缩与拦截工具调用是三种不同的用户可见结果。 */
function blockedNotice(event: HookRule["event"], reason: string | undefined): string {
  const what = event === "user_input" ? "已吞掉这次输入" : event === "session_before_compact" ? "已取消这次压缩" : "已拦截工具调用";
  return `${what}${reason ? `：${reason}` : ""}`;
}

type HookRunMessage = Extract<RuntimeMessage, { type: "hook-run" }>;
type HookRunReporter = (entry: ConfiguredHook, outcome: HookActionOutcome) => void;
/** 上报前的效果应用/注释钩子（各事件注入自己的语义）。 */
type HookOutcomeAnnotator = (entry: ConfiguredHook, outcome: HookActionOutcome) => HookActionOutcome;
const HOOK_RUN_THROTTLE_MS = 250;

function createHookRunReporter(deps: HooksExtensionDeps): HookRunReporter {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const pending = new Map<string, HookRunMessage>();
  const warnedBlocked = new Set<string>();

  function post(entry: ConfiguredHook, outcome: HookActionOutcome): void {
    const message: HookRunMessage = {
      type: "hook-run",
      name: entry.name,
      scope: entry.scope,
      event: entry.rule.event,
      ok: outcome.ok,
      ...(outcome.blocked ? { blocked: true } : {}),
      detail: outcome.detail,
      durationMs: outcome.durationMs,
      source: "trigger",
      at: Date.now()
    };
    const key = `${entry.scope}/${entry.name}`;

    if (outcome.blocked) {
      const timer = timers.get(key);
      if (timer) clearTimeout(timer);
      timers.delete(key);
      const queued = pending.get(key);
      if (queued) {
        pending.delete(key);
        deps.post(queued);
      }
      deps.post(message);
      if (!warnedBlocked.has(key)) {
        warnedBlocked.add(key);
        const notice = `钩子「${entry.name}」${blockedNotice(entry.rule.event, outcome.reason)}`;
        warn(deps, notice);
        deps.post({ type: "hook-notice", kind: "warn", message: notice });
      }
      return;
    }

    pending.set(key, message);
    const previousTimer = timers.get(key);
    if (previousTimer) clearTimeout(previousTimer);
    const timer = setTimeout(() => {
      if (timers.get(key) !== timer) return;
      timers.delete(key);
      const latest = pending.get(key);
      if (!latest) return;
      pending.delete(key);
      deps.post(latest);
    }, HOOK_RUN_THROTTLE_MS);
    timers.set(key, timer);
  }

  return post;
}

function rulesFor(deps: HooksExtensionDeps, event: HookRule["event"], toolName: string | undefined, warnedPending: Set<string>): ConfiguredHook[] {
  if (!deps.enabled()) return [];
  return deps.rules().filter(({ rule }) => rule.event === event && rule.disabled !== true)
    .filter((entry) => {
      if (entry.scope !== "project" || deps.trust(entry)) return true;
      const key = `${entry.scope}/${entry.name}`;
      if (!warnedPending.has(key)) {
        warnedPending.add(key);
        const message = `项目钩子「${entry.name}」尚未批准，本次未执行；请在 设置 → 钩子 里批准执行`;
        warn(deps, message);
        deps.post({ type: "hook-notice", kind: "warn", message });
      }
      return false;
    })
    .filter(({ rule }) => toolName === undefined || toolMatcherMatches(rule.matcher, toolName));
}

/**
 * 把效果备注拼进 hook-run 的 detail（面板可见：“已注入对话”/“已改写参数 …”）。
 * 没有备注时原样返回，不改写既有文案。
 */
function withEffectNotes(outcome: HookActionOutcome, notes: string[]): HookActionOutcome {
  return notes.length === 0 ? outcome : { ...outcome, detail: `${outcome.detail}\n${notes.join("；")}` };
}

/** 观察语义的单条执行：成功/失败都上报，失败额外 warn（返回的 promise 供需要串行的调用方 await）。 */
function runObservingHook(deps: HooksExtensionDeps, entry: ConfiguredHook, context: HookContext, report: HookRunReporter, annotate?: HookOutcomeAnnotator): Promise<void> {
  const startedAt = Date.now();
  return executeHookAction(entry.rule, context, deps).then((outcome) => {
    report(entry, annotate ? annotate(entry, outcome) : outcome);
  }, (error: unknown) => {
    const detail = `执行失败：${error instanceof Error ? error.message : String(error)}`;
    warn(deps, `钩子「${entry.name}」${detail}`);
    report(entry, { ok: false, detail, durationMs: Date.now() - startedAt });
  });
}

/** 观察型事件里的规则逐条处理：开了「等待完成」的命令串行 await，其余发出即不管。 */
async function runObservingHooks(deps: HooksExtensionDeps, event: "tool_execution_end" | "tool_result" | "agent_end" | "turn_end", context: HookContext, toolName: string | undefined, warnedPending: Set<string>, report: HookRunReporter, annotate?: HookOutcomeAnnotator): Promise<void> {
  for (const entry of rulesFor(deps, event, toolName, warnedPending)) {
    // runObservingHook 内部同时给成功与失败处理，因此即使不 await 也不会产生 unhandled rejection。
    const task = runObservingHook(deps, entry, context, report, annotate);
    if (hookWaits(entry.rule)) await task;
    else void task;
  }
}

/** 「等待完成」只对观察型事件的命令有意义（其余事件本来就等结果）。 */
function hookWaits(rule: HookRule): boolean {
  return rule.action.kind === "command" && rule.action.wait === true;
}

/**
 * 会话启动钩子被顺序 await（环境准备语义：会话打开即就绪），单条命令受自身
 * 超时约束；失败只记日志，不阻断会话创建。
 */
async function runSessionStartHooks(deps: HooksExtensionDeps, warnedPending: Set<string>, report: HookRunReporter): Promise<void> {
  for (const entry of rulesFor(deps, "session_start", undefined, warnedPending)) {
    let outcome: HookActionOutcome;
    try {
      outcome = await executeHookAction(entry.rule, baseContext(deps, "session_start"), deps);
    } catch (error) {
      const detail = `执行失败：${error instanceof Error ? error.message : String(error)}`;
      warn(deps, `钩子「${entry.name}」${detail}`);
      outcome = { ok: false, detail, durationMs: 0 };
    }
    report(entry, outcome);
  }
}

/**
 * 结果型事件（user_input / session_before_compact）：逐条顺序 await，阻断判定由调用方
 * 映射为事件的阻断语义（吞掉输入 / 取消压缩）。block 规则未命中时不记录——否则每次
 * 用户输入都会刷一条“未命中”（与 tool_call 路径同口径）。
 */
async function runResultHooks(
  deps: HooksExtensionDeps,
  event: "user_input" | "session_before_compact" | "tool_result",
  context: HookContext,
  toolName: string | undefined,
  warnedPending: Set<string>,
  report: HookRunReporter,
  blockLabel: string,
  annotate: HookOutcomeAnnotator
): Promise<HookActionOutcome | undefined> {
  for (const entry of rulesFor(deps, event, toolName, warnedPending)) {
    const startedAt = Date.now();
    let outcome: HookActionOutcome;
    if (entry.rule.action.kind === "block") {
      const verdict = evaluateBlockText(entry.rule, hookMatchTextForEvent(event, context), blockLabel);
      if (!verdict.blocked) continue;
      outcome = {
        ok: true,
        blocked: true,
        reason: verdict.reason,
        detail: verdict.reason ?? "命中拦截规则",
        durationMs: Date.now() - startedAt
      };
    } else {
      try {
        outcome = await executeHookAction(entry.rule, context, deps);
      } catch (error) {
        const detail = `执行失败：${error instanceof Error ? error.message : String(error)}`;
        warn(deps, `钩子「${entry.name}」${detail}`);
        outcome = { ok: false, detail, durationMs: Date.now() - startedAt };
      }
      // 阻断型命令失败（超时/崩溃）默认放行并记日志，与 tool_call 路径同口径。
      if (entry.rule.action.kind === "command" && entry.rule.action.blocking === true && !outcome.ok) {
        warn(deps, `阻断型钩子「${entry.name}」执行异常（${outcome.detail.split("\n", 1)[0]}），已放行`);
      }
    }
    const annotated = annotate(entry, outcome);
    report(entry, annotated);
    if (annotated.blocked) return annotated;
  }
  return undefined;
}

/**
 * session_end（app 自造事件）：会话运行时被销毁前调用，fire-and-forget。
 * park（切会话/切助手）不触发；退出应用与进程被杀不保证送达。
 */
export function fireSessionEndHooks(deps: HooksExtensionDeps, reason: string): void {
  void runSessionEndHooks(deps, reason);
}

/**
 * session_end 是 fire-and-forget：调用方（disposeRecord）不等它，因此「等待完成」
 * 只保证规则之间串行，**不阻塞会话销毁**（销毁后 ctx 过期，注入对话会被如实拒绝）。
 */
async function runSessionEndHooks(deps: HooksExtensionDeps, reason: string): Promise<void> {
  const report = createHookRunReporter(deps);
  const warnedPending = new Set<string>();
  const context: HookContext = { ...baseContext(deps, "session_end"), reason };
  for (const entry of rulesFor(deps, "session_end", undefined, warnedPending)) {
    const startedAt = Date.now();
    const task = executeHookAction(entry.rule, context, deps).then((outcome) => {
      const effects = planHookEffects("session_end", outcome.output);
      const notes: string[] = [];
      if (effects.ignored.length > 0) {
        warn(deps, `钩子「${entry.name}」输出了 ${effects.ignored.join(" / ")}，但 session_end 事件不支持这些字段，已忽略`);
        notes.push(`${effects.ignored.join(" / ")}：事件不支持，已忽略`);
      }
      if (effects.additionalContext) {
        // 会话已销毁：没有可用会话能把文本注入对话尾部，如实告知而不是静默丢弃。
        warn(deps, `钩子「${entry.name}」返回了 additionalContext，但会话已销毁，无法注入对话`);
        notes.push("additionalContext：会话已销毁，无法注入对话");
      }
      report(entry, withEffectNotes(outcome, notes));
    }, (error: unknown) => {
      const detail = `执行失败：${error instanceof Error ? error.message : String(error)}`;
      warn(deps, `钩子「${entry.name}」${detail}`);
      report(entry, { ok: false, detail, durationMs: Date.now() - startedAt });
    });
    if (hookWaits(entry.rule)) await task;
    else void task;
  }
}

/** 面板“测试”：用样例上下文真实执行一次动作（notify 会真的弹通知）。 */
export async function testHook(rule: HookRule, sample: string | undefined, deps: Pick<HooksExtensionDeps, "agentName" | "workspace" | "post">): Promise<HookActionOutcome> {
  const context: HookContext = {
    event: rule.event,
    sessionId: "test-session",
    sessionTitle: "钩子测试",
    agentName: deps.agentName(),
    workspace: deps.workspace(),
    ...(rule.event === "tool_call" || rule.event === "tool_execution_end" || rule.event === "tool_result"
      ? { toolName: rule.matcher ? `匹配 ${rule.matcher}` : "bash", toolInput: { command: sample ?? "git push --force" } }
      : {}),
    ...(rule.event === "user_input" ? { inputText: sample ?? "git push --force", source: "interactive" } : {}),
    ...(rule.event === "session_before_compact" ? { reason: "threshold", willRetry: false } : {}),
    ...(rule.event === "session_end" ? { reason: "dispose" } : {}),
    // 样例耗时：让 {duration} 占位符在面板「测试」时也能看出格式（不是 0 毫秒）。
    ...(rule.event === "turn_end" || rule.event === "agent_end" ? { durationMs: 83_000 } : {}),
    ...(rule.event === "turn_end" || rule.event === "agent_end" ? { usage: { input: 1200, output: 340, cacheRead: 9800, cacheWrite: 400, cost: 0.012 } } : {})
  };
  if (rule.action.kind === "block") {
    const verdict = evaluateBlockText(rule, hookMatchTextForEvent(rule.event, context), rule.event === "user_input" ? "用户输入" : context.toolName ?? "bash");
    return {
      ok: true,
      blocked: verdict.blocked || undefined,
      reason: verdict.reason,
      detail: verdict.blocked ? `样例命中拦截规则` : `样例未命中任何 deny 规则（放行）`,
      durationMs: 0
    };
  }
  return annotateTestOutcome(await executeHookAction(rule, context, deps));
}

/** 测试模式不应用效果（没有会话上下文）：把会被应用/忽略的字段如实标在 detail 里。 */
function annotateTestOutcome(outcome: HookActionOutcome): HookActionOutcome {
  const output = outcome.output;
  if (!output) return outcome;
  const names = [
    ...(output.updatedInput !== undefined ? ["updatedInput"] : []),
    ...(typeof output.userInput === "string" && output.userInput.trim() ? ["userInput"] : []),
    ...(typeof output.toolResult === "string" && output.toolResult.trim() ? ["toolResult"] : []),
    ...(typeof output.additionalContext === "string" && output.additionalContext.trim() ? ["additionalContext"] : [])
  ];
  if (names.length === 0) return outcome;
  return { ...outcome, detail: `${outcome.detail}\n测试模式：${names.join(" / ")} 只展示、不实际应用` };
}

/**
 * 整次回复的累计用量与结局累加器。
 *
 * **为什么不再用 agent_end 的 messages 数组求和**：agent_end 是 Pi 的**底层 run**
 * 边界——自动重试、溢出压缩恢复、排队的后续消息都会在它之后**再来一次** agent_end
 * （`docs/json.md`：「agent_end closes one low-level agent run. Automatic retry,
 * overflow recovery, compaction retry, steering, or follow-up work can still
 * continue.」）。所以每次 agent_end 只带**那一段**的消息：重试场景下累计用量会
 * 漏掉前几次尝试，而且通知会在重试刚开始时就弹（用户报「整个会话没完全结束就弹
 * 通知」的真因）。
 *
 * 口径改为：用量由 message_end 逐条累加、结局取**末条** assistant 消息；真正触发
 * 钩子的时机改成 agent_settled（Pi 在那里保证「不会再自动继续」：重试、压缩恢复、
 * 排队消息全部结束）。
 */
export interface RunUsageAccumulator {
  /** 累加一条 message_end 消息（只认 assistant）。 */
  add: (message: unknown) => void;
  /** 快照：累计 usage + 末条 assistant 消息的失败判定。 */
  snapshot: () => { usage?: HookContext["usage"]; isError: boolean };
  /** 清空（下一轮整次回复开始时调用）。 */
  reset: () => void;
}

export function createRunUsageAccumulator(): RunUsageAccumulator {
  let usage: HookContext["usage"] | undefined;
  let lastAssistant: { role?: string; stopReason?: string; errorMessage?: string } | undefined;
  return {
    add(message: unknown): void {
      const entry = message as { role?: string; stopReason?: string; errorMessage?: string; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } } } | undefined;
      if (!entry || entry.role !== "assistant") return;
      lastAssistant = { role: entry.role, stopReason: entry.stopReason, errorMessage: entry.errorMessage };
      const next = entry.usage;
      if (!next) return;
      usage = {
        input: (usage?.input ?? 0) + (next.input ?? 0),
        output: (usage?.output ?? 0) + (next.output ?? 0),
        cacheRead: (usage?.cacheRead ?? 0) + (next.cacheRead ?? 0),
        cacheWrite: (usage?.cacheWrite ?? 0) + (next.cacheWrite ?? 0),
        cost: (usage?.cost ?? 0) + (next.cost?.total ?? 0)
      };
    },
    snapshot() {
      // 末条 assistant 消息定结局：重试场景下（前一次失败、后一次成功）不应报失败。
      // 用户中止（stopReason=aborted）不是失败——与 pi-runtime 的 runStatus 同源
      // （run-outcome.ts）。
      const isError = Boolean(lastAssistant?.errorMessage) && !isAbortedOutcome(lastAssistant);
      return { ...(usage ? { usage } : {}), isError };
    },
    reset(): void {
      usage = undefined;
      lastAssistant = undefined;
    }
  };
}

/**
 * 钩子扩展本体。事件接线：
 * - tool_call：block 规则同步评估 + 阻断型命令顺序 await，返回 { block, reason }（与权限门同款语义，两道门叠加生效）；
 * - tool_execution_start/end：记录 args/起始时间，结束时 fire-and-forget（改完即格式化类钩子）；
 * - tool_result：工具结果生成后、进对话前逐条 await（与 tool_call 同款“等结果”）；
 *   返回 toolResult 时追加到结果文本尾部；
 * - user_input：用户输入提交前触发（含排队 steer/followUp），逐条 await；命中 block/
 *   阻断型命令时返回 handled——这次输入被吞掉（渲染端的乐观气泡会被下一次快照抹掉，
 *   用户靠 hook-notice 得知）；
 * - session_before_compact：上下文压缩前触发，阻断型命令返回 cancel 取消本次压缩；
 * - session_end：app 自造（见 fireSessionEndHooks），不在本工厂接线；
 * - turn_start/turn_end：记录轮次起点，结束时携带该轮 usage 触发钩子（注意：一次回复含多个小轮，会触发多次）；
 * - agent_start/agent_settled：整次回复（用户消息 → 全部工具轮次 → 最终答案）起点与终点；
 *   钩子的 agent_end 事件挂在 **agent_settled** 上（不是 agent_end——后者只是 Pi 的
 *   一个底层 run 边界，重试/压缩恢复/排队消息之后还会继续，2026-10-20 用户报
 *   「整个会话没完全结束就弹通知」）。settle 时携带整次累计 usage、总耗时与结局标记
 *   ——跑完通知/用量统计应挂这里；
 * - session_start：顺序 await（bindExtensions 会等待，会话打开即完成环境准备）。
 */
export function createHooksExtension(deps: HooksExtensionDeps): InlineExtension {
  return {
    name: "pidesktop-hooks",
    hidden: true,
    factory(pi: ExtensionAPI) {
      const warnedPending = new Set<string>();
      const reportHookRun = createHookRunReporter(deps);
      const toolStarts = new Map<string, { startedAt: number; args: unknown }>();
      let turnStartedAt: number | undefined;
      let runStartedAt: number | undefined;

      /**
       * 把钩子文本注入对话尾部：官方为“不能插在 tool call 与 tool result 之间”而设的
       * 通道，流式中入队、turn_end 后 flush，模型在同一回合的下一轮就能看到；
       * 落进会话历史但不碰系统提示词与工具 schema（前缀缓存零影响）。
       * `display: false` 使其只进入模型上下文、不在聊天时间线里渲染成独立气泡——否则
       * 中途插入的 extension 消息会把单次 AI 回复拦腰截断成两条气泡（钩子触发流水
       * 已有 hook-run 在设置页展示）。triggerTurn:false 明确“不另起回合”。
       */
      function injectHookContext(entry: ConfiguredHook, event: HookRule["event"], text: string): string {
        const truncated = text.length > HOOK_CONTEXT_CAP;
        try {
          pi.sendMessage({
            customType: "pidesktop-hook-context",
            content: truncated ? `${text.slice(0, HOOK_CONTEXT_CAP)}…<截断>` : text,
            display: false,
            details: { rule: entry.name, event }
          }, { triggerTurn: false });
          return truncated ? "已注入对话（已截断）" : "已注入对话";
        } catch (error) {
          warn(deps, `钩子「${entry.name}」注入对话失败：${error instanceof Error ? error.message : String(error)}`);
          return "注入对话失败";
        }
      }

      /**
       * 共用效果：additionalContext 注入对话尾部，事件不支持的字段如实警告（不静默）。
       * updatedInput / userInput / toolResult 由各事件 handler 自己取用并返回给 Pi。
       */
      function sharedEffects(entry: ConfiguredHook, event: HookRule["event"], outcome: HookActionOutcome, observing = false): { notes: string[]; effects: HookEffects } {
        const effects = planHookEffects(event, outcome.output, { observing });
        const notes: string[] = [];
        if (effects.ignored.length > 0) {
          warn(deps, `钩子「${entry.name}」输出了 ${effects.ignored.join(" / ")}，但 ${event} 事件不支持这些字段，已忽略`);
          notes.push(`${effects.ignored.join(" / ")}：事件不支持，已忽略`);
        }
        if (effects.additionalContext) notes.push(injectHookContext(entry, event, effects.additionalContext));
        return { notes, effects };
      }

      /** 观察型事件的上报前处理：只有 additionalContext 能生效，其余字段如实忽略。 */
      const annotateObserved: HookOutcomeAnnotator = (entry, outcome) => withEffectNotes(outcome, sharedEffects(entry, entry.rule.event, outcome, true).notes);

      // 会话启动钩子真等待：Pi 会 await session_start handler，而「环境准备」语义要求
      // 钩子跑完会话才算就绪（单条仍受自身超时约束；失败只记日志，不阻断会话创建）。
      pi.on("session_start", () => runSessionStartHooks(deps, warnedPending, reportHookRun));

      pi.on("tool_call", async (event) => {
        const toolName = event.toolName;
        const toolInput = event.input;
        for (const entry of rulesFor(deps, "tool_call", toolName, warnedPending)) {
          const { rule } = entry;
          const action: HookAction = rule.action;
          if (action.kind === "block") {
            const startedAt = Date.now();
            const verdict = evaluateBlockAction(rule, toolName, toolInput);
            if (verdict.blocked) {
              reportHookRun(entry, {
                ok: true,
                blocked: true,
                reason: verdict.reason,
                detail: verdict.reason ?? "命中拦截规则",
                durationMs: Date.now() - startedAt
              });
              return { block: true, reason: verdict.reason };
            }
            continue;
          }
          if (action.kind === "command" && action.blocking === true) {
            const context: HookContext = { ...baseContext(deps, "tool_call"), toolName, toolInput };
            const startedAt = Date.now();
            let outcome: HookActionOutcome;
            try {
              outcome = await executeHookAction(rule, context, deps);
            } catch (error) {
              const detail = `命令启动失败：${error instanceof Error ? error.message : String(error)}`;
              outcome = { ok: false, detail, durationMs: Date.now() - startedAt };
            }
            const { notes, effects } = sharedEffects(entry, "tool_call", outcome);
            // updatedInput 靠“原地改 event.input”生效（Pi 不重新校验改写后的参数）——必须在返回前应用。
            if (effects.updatedInput && isJsonRecord(toolInput)) {
              Object.assign(toolInput, effects.updatedInput);
              notes.push(`已改写参数 ${Object.keys(effects.updatedInput).join("、")}`);
            }
            reportHookRun(entry, withEffectNotes(outcome, notes));
            if (outcome.blocked) return { block: true, reason: outcome.reason };
            if (!outcome.ok) {
              // 非阻断语义的失败（超时/崩溃）默认放行并记日志，避免坏钩子卡死回合。
              warn(deps, `阻断型钩子「${rule.name}」执行异常（${outcome.detail.split("\n", 1)[0]}），已放行`);
            }
            continue;
          }
          // 其余动作（通知 / HTTP 推送 / 非阻断命令）在 tool_call 上是纯副作用：
          // 按观察语义执行（发出即不管），与其它观察型事件同口径；改写入参需要等结果，
          // 因此观察模式下 updatedInput 会被如实标注为“事件不支持”而不是静默丢掉。
          void runObservingHook(deps, entry, { ...baseContext(deps, "tool_call"), toolName, toolInput }, reportHookRun, annotateObserved);
        }
        return undefined;
      });

      /**
       * tool_result：工具结果生成后、进对话前，逐条顺序 await（与 tool_call 同款的“等结果”语义）。
       * 追加文本靠回传改写后的 content；details 原样回传（Pi 0.87 实测“漏传 = 保留原 details”，
       * 显式回传是为了扛住未来语义收紧）。
       */
      pi.on("tool_result", async (event) => {
        const context: HookContext = {
          ...baseContext(deps, "tool_result"),
          toolName: event.toolName,
          toolInput: event.input,
          isError: event.isError
        };
        const appended: string[] = [];
        await runResultHooks(deps, "tool_result", context, event.toolName, warnedPending, reportHookRun, "工具结果", (entry, outcome) => {
          const { notes, effects } = sharedEffects(entry, "tool_result", outcome);
          if (effects.toolResult) {
            appended.push(effects.toolResult);
            notes.push("已追加工具结果");
          }
          return withEffectNotes(outcome, notes);
        });
        if (appended.length === 0) return undefined;
        return {
          content: [...event.content, ...appended.map((text) => ({ type: "text" as const, text }))],
          details: event.details
        };
      });

      pi.on("input", async (event) => {
        const context: HookContext = {
          ...baseContext(deps, "user_input"),
          inputText: event.text,
          source: event.source,
          ...(event.streamingBehavior ? { streamingBehavior: event.streamingBehavior } : {})
        };
        let transformed: string | undefined;
        const blocked = await runResultHooks(deps, "user_input", context, undefined, warnedPending, reportHookRun, "用户输入", (entry, outcome) => {
          const { notes, effects } = sharedEffects(entry, "user_input", outcome);
          if (effects.userInput) {
            transformed = effects.userInput;
            notes.push("已改写用户输入");
          }
          return withEffectNotes(outcome, notes);
        });
        if (blocked) return { action: "handled" as const };
        return transformed !== undefined ? { action: "transform" as const, text: transformed } : undefined;
      });

      pi.on("session_before_compact", async (event) => {
        const context: HookContext = {
          ...baseContext(deps, "session_before_compact"),
          reason: event.reason,
          willRetry: event.willRetry
        };
        const blocked = await runResultHooks(deps, "session_before_compact", context, undefined, warnedPending, reportHookRun, "上下文压缩", (entry, outcome) => {
          const { notes } = sharedEffects(entry, "session_before_compact", outcome);
          return withEffectNotes(outcome, notes);
        });
        return blocked ? { cancel: true as const } : undefined;
      });

      pi.on("tool_execution_start", (event) => {
        if (toolStarts.size > 1_000) toolStarts.clear();
        toolStarts.set(event.toolCallId, { startedAt: Date.now(), args: event.args });
      });

      pi.on("tool_execution_end", async (event) => {
        const started = toolStarts.get(event.toolCallId);
        toolStarts.delete(event.toolCallId);
        const context: HookContext = {
          ...baseContext(deps, "tool_execution_end"),
          toolName: event.toolName,
          toolInput: started?.args,
          isError: event.isError,
          ...(started ? { durationMs: Date.now() - started.startedAt } : {})
        };
        await runObservingHooks(deps, "tool_execution_end", context, event.toolName, warnedPending, reportHookRun, annotateObserved);
      });

      pi.on("turn_start", (event) => {
        turnStartedAt = event.timestamp ?? Date.now();
      });

      pi.on("turn_end", async (event) => {
        const usageMessage = event.message as { usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } } } | undefined;
        const usage = usageMessage?.usage;
        const context: HookContext = {
          ...baseContext(deps, "turn_end"),
          ...(turnStartedAt !== undefined ? { durationMs: Date.now() - turnStartedAt } : {}),
          ...(usage ? { usage: { input: usage.input ?? 0, output: usage.output ?? 0, cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0, cost: usage.cost?.total ?? 0 } } : {})
        };
        turnStartedAt = undefined;
        await runObservingHooks(deps, "turn_end", context, undefined, warnedPending, reportHookRun, annotateObserved);
      });

      /**
       * 用量累加器：逐条 message_end 累加 assistant 的 usage，末条 assistant 定结局。
       * 累加而非「取 agent_end 的 messages」——见 createRunUsageAccumulator 的注释
       * （agent_end 是底层 run 边界，重试会把它劈成多段）。
       */
      const runUsage = createRunUsageAccumulator();

      pi.on("message_end", (event) => {
        runUsage.add(event.message);
      });

      pi.on("agent_start", () => {
        // **只在整次回复的开头重置**：Pi 的重试 / 压缩恢复 / 排队后续消息都会
        // 再次发 agent_start（agent.continue() → runAgentLoopContinue → agent_start），
        // 那时不能重置——否则耗时只算最后一段、累计用量丢掉前面的尝试。
        // 判据：agent_settled 已经把 runStartedAt 清空 ⇒ 下一个 agent_start 就是新回复。
        if (runStartedAt !== undefined) return;
        runStartedAt = Date.now();
        runUsage.reset();
      });

      /**
       * agent_end **不触发** agent_end 钩子——它只是 Pi 的一个底层 run 结束，
       * 自动重试 / 溢出压缩恢复 / 排队后续消息都会在它之后继续（Pi 1.4.0 官方口径：
       * 「agent_end closes one low-level agent run. Automatic retry, overflow recovery,
       * compaction retry, steering, or follow-up work can still continue.」）。
       * 在这里弹通知 = 重试刚开始就报「任务完成」（2026-10-20 用户报）。
       *
       * 真正触发点是 agent_settled：Pi 在那里保证「不会再自动继续」。
       */
      pi.on("agent_end", () => {
        // 故意不触发钩子；只保留计时起点不重置——重试/压缩恢复都发生在同一个
        // 「整次回复」里，耗时要从第一次 agent_start 算到 settle。
      });

      /**
       * agent_settled：整次回复真正结束（重试、压缩恢复、排队消息全部收尾）。
       * 钩子的 agent_end 事件挂在这里，语义仍是「整次回复结束」——
       * 用户在面板上选的仍是「回复结束（整次）」，只是底层触发点换成了 settle。
       */
      pi.on("agent_settled", async (event) => {
        const { usage, isError } = runUsage.snapshot();
        const aborted = event.aborted === true;
        const context: HookContext = {
          ...baseContext(deps, "agent_end"),
          ...(runStartedAt !== undefined ? { durationMs: Date.now() - runStartedAt } : {}),
          ...(usage ? { usage } : {}),
          isError,
          ...(aborted ? { aborted } : {})
        };
        runStartedAt = undefined;
        await runObservingHooks(deps, "agent_end", context, undefined, warnedPending, reportHookRun, annotateObserved);
      });
    }
  };
}
