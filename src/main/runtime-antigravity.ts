/**
 * Antigravity CLI（`agy`）的能力簇（显式输入的纯构建器）：
 * - 设置归一化、可执行文件探测（PATH + Windows `%LOCALAPPDATA%\agy\bin\agy.exe`）
 * - 连接测试（`--version` + `agy acp` 握手 + `session/new` + 立刻 `session/close`）
 * - 团队后端 `AntigravityTeamBackend`（供 `team_spawn backend:"antigravity"` 使用）
 * - 单次子智能体委派执行器 `runAntigravityDelegation`（供 `delegate_agent` 使用）
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentToolResult, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_ANTIGRAVITY_CLI_SETTINGS,
  normalizeAntigravityCliSettings,
  type AntigravityCliSettings,
  type AntigravityConnectionTestResult
} from "../shared/antigravity.js";
import type { AccessMode, AntigravityProcessStartOptions, DelegationRole, SubagentDefinition } from "../shared/protocol.js";
import { AntigravityAcpClient, readAcpSessionUpdate } from "./antigravity-acp.js";
import {
  assertAntigravityTurnPolicy,
  buildAntigravityAcpArgs,
  decideAntigravityServerRequest,
  resolveAntigravityTurnPolicy,
  type AntigravityPermissionDenial,
  type AntigravityTurnAccess
} from "./antigravity-policy.js";
import type { AntigravityProcessHandle } from "./antigravity-process-client.js";
import { validateAntigravityExecutable } from "./antigravity-process.js";
import { AntigravityTeamChild, type AntigravityConnection, type AntigravityTurnPolicyInput } from "./antigravity-team-child.js";
import { buildEmptyDelegationOutputError, DelegationTracker } from "./subagent.js";
import { summarizeArgs } from "./runtime-permissions.js";
import type {
  TeamAntigravityBackend,
  TeamAntigravityBackendAvailability,
  TeamAntigravityChildRequest,
  TeamChildCreated
} from "./team-runtime.js";
import {
  antigravitySessionBindingPath,
  readAntigravitySessionBinding,
  writeAntigravitySessionBinding
} from "./team-store.js";

export type AntigravityCliConfig = AntigravityCliSettings;
export const DEFAULT_ANTIGRAVITY_CLI_CONFIG: AntigravityCliConfig = DEFAULT_ANTIGRAVITY_CLI_SETTINGS;

export function normalizeAntigravityCliConfig(value: unknown): AntigravityCliConfig | undefined {
  return normalizeAntigravityCliSettings(value);
}

export function antigravityConfigUsable(config: AntigravityCliConfig | undefined): boolean {
  return Boolean(config?.enabled);
}

export interface AntigravityExecutableSearchDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  fileExists?: (path: string) => boolean;
  isFile?: (path: string) => boolean;
}

/**
 * 探测本机 `agy` 可执行文件：
 * 1. 先扫 PATH（Windows 认 `agy.exe`，POSIX 认 `agy`）；
 * 2. 再扫官方默认安装路径（Windows `%LOCALAPPDATA%\agy\bin\agy.exe`；POSIX `~/.local/bin/agy`、`/usr/local/bin/agy`）。
 */
export function detectAntigravityExecutable(deps: AntigravityExecutableSearchDeps = {}): string | undefined {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const exists = deps.fileExists ?? existsSync;
  const home = deps.homeDir ?? homedir();
  const pathValue = env.PATH ?? env.Path ?? "";
  const name = platform === "win32" ? "agy.exe" : "agy";
  const separator = platform === "win32" ? ";" : ":";
  for (const raw of pathValue.split(separator)) {
    const directory = raw.trim().replace(/^"(.*)"$/u, "$1");
    if (!directory) continue;
    const candidate = join(directory, name);
    try {
      if (exists(candidate)) return candidate;
    } catch {
      // 跳过无权限目录
    }
  }
  const fallbackCandidates = platform === "win32"
    ? [
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, "agy", "bin", "agy.exe")] : []),
      join(home, "AppData", "Local", "agy", "bin", "agy.exe")
    ]
    : [
      join(home, ".local", "bin", "agy"),
      "/usr/local/bin/agy",
      "/opt/homebrew/bin/agy"
    ];
  for (const candidate of fallbackCandidates) {
    try {
      if (exists(candidate)) return candidate;
    } catch {
      // 跳过
    }
  }
  return undefined;
}

export function resolveAntigravityExecutable(config: AntigravityCliConfig, deps: AntigravityExecutableSearchDeps = {}): string {
  const validateDeps = {
    ...(deps.platform ? { platform: deps.platform } : {}),
    ...(deps.fileExists ? { fileExists: deps.fileExists } : {}),
    ...(deps.isFile ? { isFile: deps.isFile } : {})
  };
  if (config.executable) {
    return validateAntigravityExecutable(config.executable, validateDeps);
  }
  const detected = detectAntigravityExecutable(deps);
  if (!detected) {
    throw new Error("找不到 Antigravity CLI（agy）：请先安装官方 agy CLI，或在设置里手动指定 agy 可执行文件");
  }
  return validateAntigravityExecutable(detected, validateDeps);
}

export type AntigravityProcessStarter = (options: AntigravityProcessStartOptions) => Promise<AntigravityProcessHandle>;

export interface AntigravityVersionProbe {
  ok: boolean;
  version?: string;
  error?: string;
}

/** `agy --version` → `1.5.17`。 */
export async function probeAntigravityVersion(
  startProcess: AntigravityProcessStarter,
  executable: string,
  cwd: string,
  timeoutMs = 15_000
): Promise<AntigravityVersionProbe> {
  let handle: AntigravityProcessHandle | undefined;
  try {
    handle = await startProcess({ executable, args: ["--version"], cwd });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const current = handle;
  let output = "";
  return await new Promise<AntigravityVersionProbe>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    const finish = (result: AntigravityVersionProbe): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      unsubscribe?.();
      current.stop("版本探测完成");
      resolve(result);
    };
    unsubscribe = current.onEvent((event) => {
      if (event.kind === "stdout" || event.kind === "stderr") {
        if (output.length < 2_000) output += event.text;
        return;
      }
      if (event.kind === "exit") {
        const line = output.split(/\r?\n/u).map((item) => item.trim()).find(Boolean) ?? "";
        if (event.code === 0 && line) finish({ ok: true, version: line.slice(0, 120) });
        else finish({ ok: false, error: event.error ?? `版本探测失败（退出码 ${event.code ?? "未知"}）` });
      }
    });
    if (settled) {
      unsubscribe();
      return;
    }
    timer = setTimeout(() => finish({ ok: false, error: "版本探测超时" }), timeoutMs);
    timer.unref?.();
  });
}

export type { AntigravityConnectionState, AntigravityConnectionTestResult } from "../shared/antigravity.js";

/**
 * 测试连接：解析可执行文件 → `--version` → 拉起 `agy acp --stdio --sandbox --include-default-customizations=false`
 * → `initialize` → `session/new`（验证本机登录有效并获取模型列表）→ 立刻 `session/close` → 回收进程。
 * **不发 prompt、不跑模型、不写配置。**
 */
export async function probeAntigravityConnection(input: {
  config: AntigravityCliConfig;
  startProcess: AntigravityProcessStarter;
  cwd: string;
  clientVersion?: string;
  platform?: NodeJS.Platform;
  searchDeps?: AntigravityExecutableSearchDeps;
}): Promise<AntigravityConnectionTestResult> {
  const { config, startProcess, cwd } = input;
  if (!config.enabled) {
    return {
      ok: false,
      state: "not-enabled",
      access: config.access,
      message: "Antigravity CLI 接入未启用：先在设置里勾选「启用 Antigravity CLI 接入」再测试连接"
    };
  }
  let executable: string;
  try {
    executable = resolveAntigravityExecutable(config, { ...input.searchDeps, ...(input.platform ? { platform: input.platform } : {}) });
  } catch (error) {
    return {
      ok: false,
      state: "missing-cli",
      access: config.access,
      message: error instanceof Error ? error.message : String(error)
    };
  }
  const versionProbe = await probeAntigravityVersion(startProcess, executable, cwd);
  let handle: AntigravityProcessHandle;
  try {
    handle = await startProcess({ executable, args: buildAntigravityAcpArgs(), cwd });
  } catch (error) {
    return {
      ok: false,
      state: "spawn-failed",
      access: config.access,
      executable,
      ...(versionProbe.version ? { version: versionProbe.version } : {}),
      message: `无法启动 Antigravity ACP：${error instanceof Error ? error.message : String(error)}`
    };
  }
  let closedReason = "";
  const client = new AntigravityAcpClient({
    write: (frame) => handle.write(frame),
    clientInfo: { name: "pidesktop", version: input.clientVersion ?? "1" },
    onClose: (reason) => {
      closedReason = reason;
      handle.stop(reason);
    }
  });
  handle.onEvent((event) => {
    if (event.kind === "stdout") client.pushStdout(event.text);
    else if (event.kind === "stderr") client.pushStderr(event.text);
    else client.handleExit({ code: event.code, ...(event.signal ? { signal: event.signal } : {}), ...(event.error ? { error: event.error } : {}) });
  });
  try {
    const handshake = await client.initialize();
    const version = handshake.agentVersion ?? versionProbe.version;
    const base = {
      access: config.access,
      executable,
      ...(version ? { version } : {})
    };
    let sessionInfo: Awaited<ReturnType<typeof client.newSession>>;
    try {
      sessionInfo = await client.newSession({ cwd });
    } catch (sessionError) {
      const text = sessionError instanceof Error ? sessionError.message : String(sessionError);
      const isAuth = /auth|login|unauthenticated|credential|sign in|token/iu.test(text);
      return {
        ok: false,
        state: isAuth ? "auth-failed" : "handshake-failed",
        ...base,
        message: isAuth
          ? `ACP 协议已连通（v${version ?? "未知"}），但本机 Antigravity CLI 尚未登录或凭据失效：请在终端运行 agy 或 agy acp --login 后重试`
          : `ACP 握手成功，但创建探测会话失败：${text}`
      };
    }
    await client.closeSession(sessionInfo.sessionId).catch(() => undefined);
    const modelNote = sessionInfo.currentModelId ? `，默认模型 ${sessionInfo.currentModelId}` : "";
    const countNote = sessionInfo.availableModels.length > 0 ? `（可用 ${sessionInfo.availableModels.length} 个模型）` : "";
    return {
      ok: true,
      state: "ok",
      ...base,
      ...(sessionInfo.currentModelId ? { currentModel: sessionInfo.currentModelId } : {}),
      ...(sessionInfo.availableModels.length > 0 ? { availableModels: sessionInfo.availableModels } : {}),
      message: `已连接 Antigravity CLI${version ? `（v${version}）` : ""}：协议 v${handshake.protocolVersion}${modelNote}${countNote}`
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const incompatible = message.includes("不支持 ACP") || message.includes("无法确认兼容性");
    return {
      ok: false,
      state: incompatible ? "incompatible" : "handshake-failed",
      access: config.access,
      executable,
      ...(versionProbe.version ? { version: versionProbe.version } : {}),
      message: incompatible ? message : `Antigravity ACP 握手失败：${message}${closedReason ? `（${closedReason}）` : ""}`
    };
  } finally {
    client.close("连接测试结束");
  }
}

export interface AntigravityRoundApprovalRequest {
  memberId: string;
  memberName: string;
  workspace: string;
  turn: "initial" | "message" | "delegation";
  summary: string;
}

export interface AntigravityTeamBackendOptions {
  readConfig(): AntigravityCliConfig | undefined;
  startProcess: AntigravityProcessStarter;
  availabilityTtlMs?: number;
  now?(): number;
  log?(level: "info" | "warn", message: string): void;
  leadAccessMode?(): AccessMode;
  requestRoundApproval?(input: AntigravityRoundApprovalRequest): Promise<boolean>;
  clientVersion?: string;
  searchDeps?: AntigravityExecutableSearchDeps;
}

interface AvailabilityCache {
  at: number;
  key: string;
  value: TeamAntigravityBackendAvailability;
}

/**
 * Antigravity CLI 团队后端：可用性投影 + 团队成员子会话工厂。
 */
export class AntigravityTeamBackend implements TeamAntigravityBackend {
  private readonly options: AntigravityTeamBackendOptions;
  private readonly availabilityTtlMs: number;
  private cache?: AvailabilityCache;
  private versionCache: { executable: string; version?: string } | undefined;

  constructor(options: AntigravityTeamBackendOptions) {
    this.options = options;
    this.availabilityTtlMs = options.availabilityTtlMs ?? 5_000;
  }

  availability(): TeamAntigravityBackendAvailability {
    const now = this.now();
    const config = this.options.readConfig();
    const key = JSON.stringify(config ?? null);
    if (this.cache && this.cache.key === key && now - this.cache.at < this.availabilityTtlMs) return this.cache.value;
    const value = this.computeAvailability(config);
    this.cache = { at: now, key, value };
    return value;
  }

  invalidate(): void {
    this.cache = undefined;
  }

  private computeAvailability(config: AntigravityCliConfig | undefined): TeamAntigravityBackendAvailability {
    const access = config?.access ?? "read-only";
    if (!config?.enabled) {
      return { available: false, access, reason: "Antigravity CLI 接入未启用（设置 → 子智能体 → Antigravity CLI）" };
    }
    let executable: string;
    try {
      executable = resolveAntigravityExecutable(config, this.options.searchDeps);
    } catch (error) {
      return { available: false, access, reason: error instanceof Error ? error.message : String(error) };
    }
    const version = this.versionCache?.executable === executable ? this.versionCache.version : undefined;
    return {
      available: true,
      access,
      executable,
      ...(config.model ? { model: config.model } : {}),
      ...(version ? { version } : {})
    };
  }

  async createChild(request: TeamAntigravityChildRequest): Promise<TeamChildCreated> {
    const agy = request.config.antigravity;
    if (!agy) throw new Error(`成员「${request.memberName}」缺少 Antigravity 编制信息（记录已损坏？）`);
    const current = this.options.readConfig();
    if (!current?.enabled) {
      throw new Error(`成员「${request.memberName}」是 Antigravity 成员，但设置里已关闭 Antigravity CLI 接入：重新启用后才能继续派活（会话绑定与转写保留）`);
    }
    const executable = validateAntigravityExecutable(agy.executable, {
      ...(this.options.searchDeps?.platform ? { platform: this.options.searchDeps.platform } : {}),
      ...(this.options.searchDeps?.fileExists ? { fileExists: this.options.searchDeps.fileExists } : {}),
      ...(this.options.searchDeps?.isFile ? { isFile: this.options.searchDeps.isFile } : {})
    });
    const bindingPath = antigravitySessionBindingPath(request.memberDir, request.memberId);
    const binding = readAntigravitySessionBinding(bindingPath, { memberId: request.memberId, workspace: request.workspace });
    const now = (): number => this.now();
    const clientVersion = this.options.clientVersion ?? "1";
    const acpArgs = buildAntigravityAcpArgs();
    let roundSeq = 0;

    const resolveTurnPolicy = async (input: AntigravityTurnPolicyInput) => {
      const config = this.options.readConfig();
      if (!config?.enabled) {
        throw new Error(`Antigravity CLI 接入已在设置里关闭：成员「${request.memberName}」不再启动新回合（会话绑定与转写保留）`);
      }
      const access: AntigravityTurnAccess = agy.sandbox === "workspace-write" && config.access === "workspace-write"
        ? "workspace-write"
        : "read-only";
      const resolution = resolveAntigravityTurnPolicy({
        access,
        leadMode: this.options.leadAccessMode?.() ?? "ask",
        workspace: request.workspace
      });
      const note = agy.sandbox === "workspace-write" && access === "read-only"
        ? "设置里的访问上限是「只读」，本轮按只读执行"
        : resolution.note;
      if (note) this.options.log?.("info", `成员「${request.memberName}」：${note}`);
      if (resolution.requiresRoundApproval) {
        roundSeq += 1;
        const requestApproval = this.options.requestRoundApproval;
        if (!requestApproval) {
          throw new Error(`Antigravity 成员「${request.memberName}」本轮没有获得工作区写入授权（没有审批通道）：未启动本回合`);
        }
        input.onAwaitingApproval?.();
        const approved = await requestApproval({
          memberId: request.memberId,
          memberName: request.memberName,
          workspace: request.workspace,
          turn: input.turn,
          summary: `Antigravity 成员「${request.memberName}」请求在 ${request.workspace} 内编辑文件并执行命令（仅本轮，第 ${roundSeq} 次）`
        });
        if (!approved) {
          throw new Error(`Antigravity 成员「${request.memberName}」本轮没有获得工作区写入授权（拒绝/超时/已停止）：未启动本回合`);
        }
      }
      return resolution.policy;
    };

    const child = new AntigravityTeamChild({
      memberId: request.memberId,
      memberName: request.memberName,
      workspace: request.workspace,
      manager: request.manager,
      sandbox: agy.sandbox,
      ...(agy.model ? { model: agy.model } : {}),
      ...(request.config.systemPrompt ? { systemPromptAppend: request.config.systemPrompt } : {}),
      ...(binding ? { sessionId: binding.sessionId } : {}),
      connect: async ({ onClosed, getActiveAccess }) => {
        request.signal?.throwIfAborted();
        const handle = await this.options.startProcess({ executable, args: acpArgs, cwd: request.workspace });
        const client = new AntigravityAcpClient({
          write: (frame) => handle.write(frame),
          clientInfo: { name: "pidesktop", version: clientVersion },
          onClose: (reason) => {
            handle.stop(reason);
            onClosed(reason);
          },
          onProtocolError: (message) => this.options.log?.("warn", message)
        }, (serverRequest) => decideAntigravityServerRequest(serverRequest, {
          access: getActiveAccess(),
          workspace: request.workspace,
          ...(this.options.searchDeps?.platform ? { platform: this.options.searchDeps.platform } : {}),
          onDeny: (denial) => this.options.log?.("warn", `Antigravity 成员「${request.memberName}」权限被拒：${denial.summary}`)
        }));
        handle.onEvent((event) => {
          if (event.kind === "stdout") client.pushStdout(event.text);
          else if (event.kind === "stderr") client.pushStderr(event.text);
          else client.handleExit({ code: event.code, ...(event.signal ? { signal: event.signal } : {}), ...(event.error ? { error: event.error } : {}) });
        });
        return { client, stop: (reason?: string) => handle.stop(reason) } satisfies AntigravityConnection;
      },
      onSessionId: (sessionId) => {
        try {
          writeAntigravitySessionBinding(bindingPath, {
            memberId: request.memberId,
            memberName: request.memberName,
            workspace: request.workspace,
            sessionId,
            cwd: request.workspace,
            sandbox: agy.sandbox,
            updatedAt: now()
          });
        } catch (error) {
          this.options.log?.("warn", `保存 Antigravity session 绑定失败：${error instanceof Error ? error.message : String(error)}`);
        }
      },
      resolveTurnPolicy,
      log: (level, message) => this.options.log?.(level, message)
    });
    if (binding) this.options.log?.("info", `成员「${request.memberName}」恢复 Antigravity 会话 ${binding.sessionId}`);
    if (this.versionCache?.executable !== executable) {
      const probe = await probeAntigravityVersion(this.options.startProcess, executable, request.workspace).catch(() => ({ ok: false } as AntigravityVersionProbe));
      this.versionCache = { executable, ...(probe.ok && probe.version ? { version: probe.version } : {}) };
      this.cache = undefined;
    }
    return {
      handle: child,
      sessionId: request.manager.getSessionId(),
      sessionFile: request.manager.getSessionFile() ?? "",
      dispose: () => child.dispose()
    };
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

export interface AntigravityDelegationInput {
  goal: string;
  role: DelegationRole;
  subagentDef: SubagentDefinition;
  workspace: string;
  agentDir: string;
  agentId: string;
  /** 可选覆盖模型 id（用户给 delegate_agent 传了 modelId 且不带 `/` 或带 `antigravity/` 时可用）。 */
  modelOverride?: string;
  signal?: AbortSignal;
  onUpdate?: AgentToolUpdateCallback<unknown>;
  readConfig(): AntigravityCliConfig | undefined;
  readAccessMode(): AccessMode;
  startProcess: AntigravityProcessStarter;
  requestRoundApproval?(summary: string): Promise<boolean>;
  clientVersion?: string;
  searchDeps?: AntigravityExecutableSearchDeps;
  /** 超时毫秒数（缺省 30 分钟）。 */
  timeoutMs?: number;
}

const DELEGATION_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * 单次子智能体委派（`delegate_agent`）走 Antigravity CLI（`agy acp`）执行。
 *
 * 与 Pi 子代理同口径：
 * - 使用同一套受监管进程桥 + 权限/沙箱门控（`--sandbox`、`resolveAntigravityTurnPolicy`、
 *   `decideAntigravityServerRequest`）；
 * - 将 `SubagentDefinition.systemPrompt`（+ 可选 `injectAgentsMd`）经 ACP
 *   `_meta.antigravity.systemPrompt.append` 注入；
 * - 步骤实时推送给 `DelegationTracker` 与 `onUpdate`；
 * - 转写写进 `delegations/<childSessionId>.jsonl`，点委派卡片「查看完整记录」无缝打开；
 * - 空产出直接报错，中止/超时均发 `session/cancel` 并回收整棵进程树。
 */
export async function runAntigravityDelegation(input: AntigravityDelegationInput): Promise<AgentToolResult<unknown>> {
  const config = input.readConfig();
  if (!config?.enabled) {
    throw new Error("Antigravity CLI 接入未启用：请先在「设置 → 子智能体 → Antigravity CLI」中启用后再委派");
  }
  const executable = resolveAntigravityExecutable(config, input.searchDeps);
  const readOnlySubagent = input.subagentDef.tools !== "inherit" && !input.subagentDef.tools.write && !input.subagentDef.tools.edit;
  const resolution = resolveAntigravityTurnPolicy({
    access: readOnlySubagent ? "read-only" : config.access,
    leadMode: input.readAccessMode(),
    workspace: input.workspace
  });
  if (resolution.requiresRoundApproval) {
    if (!input.requestRoundApproval) {
      throw new Error(`Antigravity 子智能体「${input.subagentDef.name}」未获得工作区写入授权（没有审批通道）`);
    }
    const approved = await input.requestRoundApproval(
      `Antigravity 子智能体「${input.subagentDef.name}」请求在 ${input.workspace} 内编辑文件并执行命令（仅本次委派）`
    );
    if (!approved) {
      throw new Error(`Antigravity 子智能体「${input.subagentDef.name}」未获得工作区写入授权（已拒绝或超时）`);
    }
  }
  assertAntigravityTurnPolicy(resolution.policy, { access: resolution.access, workspace: input.workspace });
  input.signal?.throwIfAborted();

  const delegationsDir = join(input.agentDir, "chatanytime-sessions", input.agentId, "delegations");
  const sessionManager = SessionManager.create(input.workspace, delegationsDir);
  const childSessionId = sessionManager.getSessionId();
  const childSessionFile = sessionManager.getSessionFile() ?? childSessionId;

  const systemPromptAppend = [
    input.subagentDef.systemPrompt,
    input.subagentDef.injectAgentsMd ? "请阅读并遵循当前工作区的 AGENTS.md。" : null,
    `你是被主会话委派的子代理“${input.subagentDef.name}”。${input.subagentDef.description}`.trim()
  ].filter(Boolean).join("\n\n");

  const requestedModel = input.modelOverride?.trim() || config.model?.trim() || undefined;
  const handle = await input.startProcess({
    executable,
    args: buildAntigravityAcpArgs(),
    cwd: input.workspace
  });
  let settled = false;
  let activeSessionId: string | undefined;
  let finalText = "";
  let totalTokens = 0;
  const deniedPermissions: AntigravityPermissionDenial[] = [];

  const client = new AntigravityAcpClient({
    write: (frame) => handle.write(frame),
    clientInfo: { name: "pidesktop", version: input.clientVersion ?? "1" },
    onClose: (reason) => { handle.stop(reason); }
  }, (serverRequest) => decideAntigravityServerRequest(serverRequest, {
    access: resolution.access,
    workspace: input.workspace,
    ...(input.searchDeps?.platform ? { platform: input.searchDeps.platform } : {}),
    onDeny: (denial) => { deniedPermissions.push(denial); }
  }));
  handle.onEvent((event) => {
    if (event.kind === "stdout") client.pushStdout(event.text);
    else if (event.kind === "stderr") client.pushStderr(event.text);
    else client.handleExit({ code: event.code, ...(event.signal ? { signal: event.signal } : {}), ...(event.error ? { error: event.error } : {}) });
  });

  const tracker = new DelegationTracker({
    childSessionId,
    childSessionFile,
    subagentName: input.subagentDef.name,
    ...(input.subagentDef.color ? { subagentColor: input.subagentDef.color } : {}),
    role: input.role,
    model: { provider: "antigravity", id: requestedModel ?? "default" },
    backend: "antigravity"
  });
  const emitUpdate = (): void => {
    if (!input.onUpdate || settled) return;
    input.onUpdate({
      content: [{ type: "text", text: tracker.logText() }],
      details: { delegation: tracker.snapshot() }
    });
  };
  const startedToolIds = new Set<string>();
  const unsubscribe = client.onNotification((method, params) => {
    if (method !== "session/update") return;
    const update = readAcpSessionUpdate(params);
    if (!update) return;
    if (update.sessionId && activeSessionId && update.sessionId !== activeSessionId) return;
    if (update.kind === "agent_message_chunk") {
      if (update.text) finalText += update.text;
      return;
    }
    if (update.kind === "usage_update" && update.used !== undefined) {
      totalTokens = update.used;
      return;
    }
    if (update.kind === "tool_call") {
      const tc = update.toolCall;
      if (!startedToolIds.has(tc.toolCallId)) {
        startedToolIds.add(tc.toolCallId);
        const toolName = tc.name?.trim() || tc.kind?.trim() || "tool";
        const label = tc.title?.trim() || summarizeArgs(toolName, tc.args ?? tc.rawInput ?? {});
        tracker.onToolStart(tc.toolCallId, toolName, label, Date.now());
        emitUpdate();
      }
      return;
    }
    if (update.kind === "tool_call_update") {
      const tc = update.toolCall;
      if (!startedToolIds.has(tc.toolCallId)) {
        startedToolIds.add(tc.toolCallId);
        const toolName = tc.name?.trim() || tc.kind?.trim() || "tool";
        const label = tc.title?.trim() || summarizeArgs(toolName, tc.args ?? tc.rawInput ?? {});
        tracker.onToolStart(tc.toolCallId, toolName, label, Date.now());
        emitUpdate();
      }
      if (tc.status === "completed" || tc.status === "failed") {
        tracker.onToolEnd(tc.toolCallId, tc.status === "failed");
        emitUpdate();
      }
    }
  });

  const onAbort = (): void => {
    if (activeSessionId) client.cancel(activeSessionId);
    client.close("子代理被中止");
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });
  const timeoutMs = input.timeoutMs ?? DELEGATION_TIMEOUT_MS;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    if (activeSessionId) client.cancel(activeSessionId);
    client.close(`子代理执行超时（${Math.round(timeoutMs / 60_000)} 分钟）`);
  }, timeoutMs);
  timeout.unref?.();

  let effectiveModel = requestedModel ?? "default";
  try {
    await client.initialize();
    const session = await client.newSession({ cwd: input.workspace, systemPromptAppend });
    activeSessionId = session.sessionId;
    effectiveModel = requestedModel ?? session.currentModelId ?? "default";
    await client.setMode(session.sessionId, "default");
    if (requestedModel) {
      await client.setConfigOption(session.sessionId, "model", requestedModel).catch(() => undefined);
    }
    emitUpdate();
    sessionManager.appendMessage({ role: "user", content: input.goal, timestamp: Date.now() } as never);
    const result = await client.prompt(session.sessionId, input.goal, { timeoutMs });
    if (result.usage?.totalTokens !== undefined) totalTokens = result.usage.totalTokens;
    if (input.signal?.aborted || result.stopReason === "cancelled") {
      throw new Error("子代理被中止");
    }
    tracker.seal();
    emitUpdate();
    const progress = tracker.snapshot();
    progress.model = { provider: "antigravity", id: effectiveModel };
    const trimmed = finalText.trim();
    const stderrTail = client.stderr.trim() || undefined;
    try {
      sessionManager.appendCustomEntry("pidesktop.antigravity.trace", {
        stopReason: result.stopReason,
        access: resolution.access,
        steps: progress.steps,
        deniedPermissions,
        ...(stderrTail ? { stderrTail } : {})
      });
    } catch {
      // 诊断轨迹写入失败不影响主流程
    }
    const emptyFailureMessage = !trimmed
      ? buildAntigravityEmptyOutputError({
        subagentName: input.subagentDef.name,
        stepCount: progress.steps.length,
        childSessionFile: progress.childSessionFile,
        workspace: input.workspace,
        deniedPermissions
      })
      : undefined;
    sessionManager.appendMessage({
      role: "assistant",
      content: trimmed
        ? [{ type: "text", text: trimmed }]
        : emptyFailureMessage
          ? [{ type: "text", text: emptyFailureMessage }]
          : [],
      api: "antigravity-acp",
      provider: "antigravity",
      model: effectiveModel,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
      },
      stopReason: trimmed ? "stop" : "error",
      ...(emptyFailureMessage ? { errorMessage: emptyFailureMessage } : {}),
      timestamp: Date.now()
    } as never);
    if (!trimmed) {
      throw new Error(emptyFailureMessage!);
    }
    return {
      content: [{ type: "text", text: trimmed }],
      details: { goal: input.goal, ...progress }
    };
  } catch (error) {
    tracker.seal();
    emitUpdate();
    if (timedOut) throw new Error("子代理执行超时（30 分钟）");
    if (input.signal?.aborted) throw new Error("子代理被中止");
    throw error;
  } finally {
    settled = true;
    clearTimeout(timeout);
    input.signal?.removeEventListener("abort", onAbort);
    unsubscribe();
    if (activeSessionId && !client.isClosed) {
      await client.closeSession(activeSessionId).catch(() => undefined);
    }
    client.close("委派结束");
    handle.stop("委派结束");
  }
}

/**
 * Antigravity CLI（`agy acp`）在收到权限拒绝（`deny`）后会直接以 `stopReason: "end_turn"` + 空正文结束整轮。
 * 当本轮确实发生过权限门拒绝时，把具体被拒的工具与路径直接拼进错误消息，避免只露出笼统的「空输出」。
 */
function buildAntigravityEmptyOutputError(input: {
  subagentName: string;
  stepCount: number;
  childSessionFile: string;
  workspace: string;
  deniedPermissions: readonly AntigravityPermissionDenial[];
}): string {
  if (input.deniedPermissions.length === 0) {
    return buildEmptyDelegationOutputError(input.subagentName, input.stepCount, input.childSessionFile);
  }
  const uniqueSummaries = [...new Set(input.deniedPermissions.map((item) => item.summary))];
  const summaryText = uniqueSummaries.slice(0, 3).join("；") + (uniqueSummaries.length > 3 ? ` 等 ${uniqueSummaries.length} 项` : "");
  const hasOutside = input.deniedPermissions.some((item) => item.reason === "outside-workspace");
  const hasReadOnly = input.deniedPermissions.some((item) => item.reason === "read-only");
  const hints: string[] = [];
  if (hasOutside) hints.push(`写入或执行操作仅限当前工作区（${input.workspace}）内`);
  if (hasReadOnly) hints.push("只读委派下请避免触发写文件或执行命令操作");
  const stepText = input.stepCount > 0 ? `执行了 ${input.stepCount} 个步骤后` : "";
  const hintSuffix = hints.length > 0 ? `；${hints.join("，")}` : "";
  return `Antigravity 子代理「${input.subagentName}」${stepText}因权限门拦截而提前结束（未返回文本）：${summaryText}。Antigravity CLI 在收到权限拒绝后会直接中止当前回合${hintSuffix}。完整记录：${input.childSessionFile}`;
}

export { antigravitySessionBindingPath };
