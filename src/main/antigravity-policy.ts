/**
 * Antigravity CLI（`agy acp`）的**权限与沙箱策略**（纯函数，无 Node/Electron 依赖）。
 *
 * 与 `codex-policy.ts` 保持同一条严口径：
 * 1. 启动参数固定开启 `--sandbox`（限制终端沙箱）与 `--include-default-customizations=false`
 *    （关闭内置默认插件/扩展），**绝不**传入 `--dangerously-skip-permissions`。
 * 2. 逐轮权限裁决：`read-only` 上限恒只读；Lead/父会话 `read-only` 恒只读；`ask` 模式下
 *    工作区可写必须先过一轮 PiDesktop 权限卡确认（一张卡只覆盖一轮）；`workspace`/`full` 直接放行。
 * 3. ACP 模式固定 `"default"`：确保所有文件修改与终端命令都通过 `session/request_permission`
 *    回调到 PiDesktop 守门——只读回合拒绝一切写/执行/未知操作；可写回合校验路径不越界出
 *    当前工作区（越界即拒）。任何非权限类的未知服务端请求一律回 JSON-RPC 错误（绝不 fail open）。
 */

import { isAbsolute, relative, resolve } from "node:path";
import type { AccessMode } from "../shared/protocol.js";
import type { AntigravityCliSettings } from "../shared/antigravity.js";
import {
  readAcpPermissionRequest,
  type AcpServerRequest,
  type AcpServerRequestDecision
} from "./antigravity-acp.js";

/** 启动 `agy acp` 的加固参数（固定顺序、绝不放行危险免审批开关）。 */
export function buildAntigravityAcpArgs(): string[] {
  return [
    "acp",
    "--stdio",
    "--sandbox",
    "--include-default-customizations=false"
  ];
}

export type AntigravityTurnAccess = "read-only" | "workspace-write";

export interface AntigravityTurnPolicy {
  cwd: string;
  access: AntigravityTurnAccess;
  /** 固定 `"default"`：让所有敏感工具调用都经 `session/request_permission` 回 PiDesktop 裁决。 */
  modeId: "default";
}

export interface AntigravityTurnPolicyRequest {
  /** 设置/成员冻结的访问上限（只读 / 当前工作区可写）。 */
  access: AntigravityCliSettings["access"];
  /** 父会话 / Lead 会话**当前**访问模式（每轮实时读，不缓存）。 */
  leadMode: AccessMode;
  /** 当前工作区绝对路径。 */
  workspace: string;
}

export interface AntigravityTurnPolicyResolution {
  access: AntigravityTurnAccess;
  policy: AntigravityTurnPolicy;
  /** `ask` 模式下工作区可写必须先拿一次本轮确认；没拿到就不许起回合。 */
  requiresRoundApproval: boolean;
  note?: string;
}

/**
 * 逐轮策略裁决（纯函数，与 Codex CLI 逐条对齐）：
 * - 设置上限为 `read-only` → 永远只读；
 * - 会话模式为 `read-only` → 即使设置允许可写也只读；
 * - 会话模式为 `ask` → 工作区可写，但本轮必须先拿 PiDesktop 权限卡确认；
 * - 会话模式为 `workspace` / `full` → 工作区可写（仍受工作区路径校验 + `--sandbox` 约束）。
 */
export function resolveAntigravityTurnPolicy(input: AntigravityTurnPolicyRequest): AntigravityTurnPolicyResolution {
  const readOnly = (note?: string): AntigravityTurnPolicyResolution => ({
    access: "read-only",
    policy: { cwd: input.workspace, access: "read-only", modeId: "default" },
    requiresRoundApproval: false,
    ...(note ? { note } : {})
  });
  if (input.access !== "workspace-write") return readOnly();
  if (input.leadMode === "read-only") return readOnly("当前会话是只读模式：Antigravity CLI 本轮只能只读执行");
  return {
    access: "workspace-write",
    policy: { cwd: input.workspace, access: "workspace-write", modeId: "default" },
    requiresRoundApproval: input.leadMode === "ask"
  };
}

/** 最终闸门：确认将要下发的策略与预期上限及工作区一致。 */
export function assertAntigravityTurnPolicy(
  policy: AntigravityTurnPolicy,
  expected: { access: AntigravityTurnAccess; workspace: string }
): void {
  if (policy.modeId !== "default") {
    throw new Error(`Antigravity 回合模式必须固定为 default（实际 ${policy.modeId}）：不允许绕过 PiDesktop 权限门`);
  }
  if (policy.cwd !== expected.workspace) {
    throw new Error(`Antigravity 回合的 cwd 必须是当前工作区（期望 ${expected.workspace}，实际 ${policy.cwd}）`);
  }
  if (policy.access !== expected.access) {
    throw new Error(`Antigravity 回合访问级别与裁决不符（期望 ${expected.access}，实际 ${policy.access}）`);
  }
}

/** 明确属于纯只读类的 ACP toolCall kind。 */
const READ_ONLY_KINDS = new Set(["read", "search", "think"]);
/** 明确具有写/执行副作用的工具名关键词（即使 kind 缺失或标注偏差也要拦下）。 */
const MUTATING_TOOL_PATTERN = /(?:write|edit|delete|remove|move|rename|replace|patch|create|mkdir|run_command|command|shell|bash|powershell|terminal|exec|install|mcp)/iu;
/** 常见携带文件路径的参数键名。 */
const PATH_ARG_KEYS = ["path", "Path", "file_path", "filePath", "TargetFile", "DirectoryPath", "SearchPath", "AbsolutePath", "cwd", "Cwd", "dest", "destination", "target"];

function normalizePathForBoundary(path: string, platform: NodeJS.Platform): string {
  const resolved = resolve(path);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 判断绝对路径是否落在 workspace 内（含 workspace 自身）。相对路径交由子进程 cwd 约束。 */
export function isPathInsideWorkspace(candidatePath: string, workspace: string, platform: NodeJS.Platform = process.platform): boolean {
  const trimmed = candidatePath.trim();
  if (!trimmed) return true;
  if (!isAbsolute(trimmed)) return true;
  const base = normalizePathForBoundary(workspace, platform);
  const target = normalizePathForBoundary(trimmed, platform);
  const rel = relative(base, target);
  if (!rel) return true;
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  return true;
}

/** 从 toolCall 中抽出所有能看到的文件/目录路径（locations + args/rawInput 常见路径键）。 */
export function extractToolCallPaths(toolCall: { locations?: string[]; args?: Record<string, unknown>; rawInput?: Record<string, unknown> }): string[] {
  const found = new Set<string>();
  for (const loc of toolCall.locations ?? []) {
    if (loc.trim()) found.add(loc.trim());
  }
  for (const bag of [toolCall.args, toolCall.rawInput]) {
    if (!bag) continue;
    for (const key of PATH_ARG_KEYS) {
      const value = bag[key];
      if (typeof value === "string" && value.trim()) found.add(value.trim());
    }
  }
  return [...found];
}

function pickOptionId(options: ReadonlyArray<{ optionId: string; kind?: string }>, preferredKinds: readonly string[]): string | undefined {
  for (const kind of preferredKinds) {
    const match = options.find((opt) => opt.kind === kind);
    if (match) return match.optionId;
  }
  return undefined;
}

function rejectPermission(options: ReadonlyArray<{ optionId: string; kind?: string }>): AcpServerRequestDecision {
  const rejectId = pickOptionId(options, ["reject_once", "reject_always"]);
  if (rejectId) {
    return { kind: "result", result: { outcome: { outcome: "selected", optionId: rejectId } } };
  }
  return { kind: "result", result: { outcome: { outcome: "cancelled" } } };
}

function allowPermission(options: ReadonlyArray<{ optionId: string; kind?: string }>): AcpServerRequestDecision {
  const allowId = pickOptionId(options, ["allow_once"]);
  if (!allowId) {
    // 找不到单次放行选项就不放行（绝不选 allow_always 把权限永久放大）。
    return rejectPermission(options);
  }
  return { kind: "result", result: { outcome: { outcome: "selected", optionId: allowId } } };
}

/**
 * 裁决 Antigravity ACP 的服务端请求（绝不悬挂、绝不 fail open）：
 * - 非 `session/request_permission` → JSON-RPC `-32000` 错误；
 * - 越界路径（绝对路径指向 workspace 之外）→ 一律拒绝；
 * - `read-only` 回合 → 只放行明确的只读类（`read`/`search`/`think` 且工具名无写/执行特征），其余一律拒绝；
 * - `workspace-write` 回合（已过本轮确认或 Lead `workspace`/`full`）→ 未越界时放行 `allow_once`。
 */
export function decideAntigravityServerRequest(
  request: AcpServerRequest,
  context: { access: AntigravityTurnAccess; workspace: string; platform?: NodeJS.Platform }
): AcpServerRequestDecision {
  if (request.method !== "session/request_permission") {
    return {
      kind: "error",
      code: -32000,
      message: `PiDesktop 不承接 Antigravity ACP 服务端请求 ${request.method}：已明确拒绝（不会以默认权限放行）`
    };
  }
  const parsed = readAcpPermissionRequest(request.params);
  if (!parsed) {
    return { kind: "result", result: { outcome: { outcome: "cancelled" } } };
  }
  const paths = extractToolCallPaths(parsed.toolCall);
  for (const candidate of paths) {
    if (!isPathInsideWorkspace(candidate, context.workspace, context.platform)) {
      return rejectPermission(parsed.options);
    }
  }
  if (context.access === "read-only") {
    const kind = (parsed.toolCall.kind ?? "").toLowerCase();
    const name = parsed.toolCall.name ?? "";
    const isExplicitReadOnly = READ_ONLY_KINDS.has(kind) && !MUTATING_TOOL_PATTERN.test(name);
    return isExplicitReadOnly ? allowPermission(parsed.options) : rejectPermission(parsed.options);
  }
  return allowPermission(parsed.options);
}
