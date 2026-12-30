// Permission cluster extracted from pi-runtime.ts: the app-owned inline
// extension that gates risky tool calls through the PermissionBroker, plus the
// shared request helper used by both the extension (root agent) and the
// subagent delegation context. State is read through getters so the live
// session/workspace/agent values are always current.

import type { AgentSession, ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type {
  AccessMode,
  AgentProfile,
  ComputerAppGrant,
  ComputerAppGrantDecision,
  ComputerAppSubject,
  ExecutionPrincipal,
  PermissionDecision
} from "../shared/protocol.js";
import { toolLabel } from "../shared/locale.js";
import {
  computerAppPermissionScope,
  computerAppTarget,
  isPermissionDenied,
  permissionActionWithCap,
  toolRisk,
  type ComputerAppTargetSpec
} from "./permissions.js";
import type { PermissionBroker, PermissionSettleCause, PermissionSettlement } from "./permission-broker.js";

export function summarizeArgs(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "bash" || toolName === "powershell") return String(args.command ?? "执行命令");
  if (toolName === "browser_navigate") return `导航到 ${String(args.url ?? "")}`;
  if (toolName === "browser_eval") return `执行 JavaScript（${String(args.mode ?? "read")}）：${String(args.expression ?? "").slice(0, 80)}`;
  if (toolName === "browser_tabs") return `关闭浏览器标签页 ${String(args.tabId ?? "")}`;
  if (toolName === "browser_jev_run") return `Jev 连续操作当前标签页：${String(args.goal ?? "").slice(0, 100)}${args.maxSteps ? `（最多 ${String(args.maxSteps)} 步）` : ""}`;
  if (toolName === "ssh_exec") return `SSH 执行：${String(args.command ?? "").slice(0, 120)}`;
  if (toolName === "ssh_connect") return `SSH 连接主机 ${String(args.host ?? "")}`;
  if (toolName === "ssh_write") return `SSH 写入输入（${String(args.data ?? "").length} 字符）`;
  if (toolName === "ssh_close") return "断开 SSH 连接";
  // 上传/下载的权限卡文案要能让人一眼看出「传什么、从哪到哪」——文件路径是
  // 唯一能让人判断该不该放行的信息。
  if (toolName === "ssh_upload") return `SSH 上传文件：${String(args.localPath ?? "").slice(0, 80)} → ${String(args.remoteDir ?? "").slice(0, 80)}`;
  if (toolName === "ssh_download") return `SSH 下载文件：${String(args.remotePath ?? "").slice(0, 120)} → 本地下载目录`;
  if (toolName === "ssh_batch") {
    const action = String(args.action ?? "");
    if (action === "cancel") return `取消 SSH 批量执行：${String(args.batchId ?? "")}`;
    const hostCount = Array.isArray(args.hosts) ? args.hosts.length : 0;
    const groupCount = Array.isArray(args.groups) ? args.groups.length : 0;
    const target = [hostCount > 0 ? `${hostCount} 台主机` : "", groupCount > 0 ? `${groupCount} 个分组` : ""].filter(Boolean).join(" + ") || "多台主机";
    return `SSH 批量执行（${target}）：${String(args.command ?? "").slice(0, 100)}`;
  }
  if (toolName === "ssh_manage") {
    const action = String(args.action ?? "");
    if (action === "trust_fingerprint") return `信任主机指纹：${String(args.host ?? "")}${args.fingerprint ? `（${String(args.fingerprint)}）` : ""}`;
    if (action === "host_save") return `保存 SSH 主机：${String(args.name ?? "")}（${String(args.username ?? "")}@${String(args.address ?? "")}）${args.target ? ` — 更新既有主机 ${String(args.target)}` : ""}`;
    if (action === "host_delete") return `删除 SSH 主机：${String(args.host ?? "")}`;
    if (action === "host_import") return `批量导入 SSH 主机：${Array.isArray(args.hosts) ? args.hosts.length : 0} 条（分组不存在会自动创建）`;
    if (action === "group_save") return `保存 SSH 分组：${String(args.name ?? "")}${args.target ? ` — 重命名既有分组 ${String(args.target)}` : ""}`;
    if (action === "group_delete") return `删除 SSH 分组：${String(args.group ?? "")}（组内主机回落未分组）`;
    return `SSH 配置管理：${action}`;
  }
  if (toolName === "gallery_publish") return `发布作品「${String(args.title ?? "")}」：${String(args.path ?? "")}（${String(args.kind ?? "file")}）`;
  if (toolName === "computer_apps") {
    return `启动桌面应用：${String(args.app ?? args.query ?? "")}`;
  }
  if (toolName === "computer_act") {
    const win = String(args.window ?? "");
    const steps = Array.isArray(args.steps) ? (args.steps as Record<string, unknown>[]) : undefined;
    const isSys = args.systemInput === true || Boolean(steps?.some((s) => s.systemInput === true));
    const levelTag = isSys ? "[前台键鼠 L1]" : "[后台 L4]";
    if (steps && steps.length > 0) {
      const names = steps.slice(0, 4).map((s) => String(s.action ?? "act")).join(" → ");
      const more = steps.length > 4 ? ` 等 ${steps.length} 步` : "";
      return `${levelTag} 在窗口「${win}」执行批量动作：${names}${more}`;
    }
    const act = String(args.action ?? "act");
    const target = args.ref ? ` ${String(args.ref)}` : (args.x !== undefined && args.y !== undefined ? ` (${String(args.x)}, ${String(args.y)})` : "");
    const extra = args.text ? `：「${String(args.text).slice(0, 50)}」` : (args.key ? ` ${String(args.key)}` : "");
    return `${levelTag} 在窗口「${win}」执行 ${act}${target}${extra}`;
  }
  if (toolName === "computer_window") {
    const act = String(args.action ?? "show");
    return `窗口管理（${act}）：${String(args.window ?? "")}`;
  }
  if (toolName === "computer_observe") {
    const win = String(args.window ?? "");
    const parts = [args.screenshot ? "截屏" : "", args.ocr === "always" ? "OCR" : "", args.tree !== false ? "控件树" : ""].filter(Boolean);
    return `后台观察窗口「${win}」${parts.length ? `（${parts.join(" + ")}）` : ""}`;
  }
  if (toolName === "computer_wait") {
    const win = String(args.window ?? "");
    const q = args.query ? `中的「${String(args.query).slice(0, 40)}」` : "";
    return `等待窗口「${win}」${q}`;
  }
  const path = args.path ?? args.file_path ?? args.filePath;
  if (path) return `${toolLabel(toolName)}：${String(path)}`;
  return toolLabel(toolName);
}

/** 桌面控制应用级持久化授权依赖：解析窗口/应用身份 + 读写持久化授权库。 */
export interface ComputerAppConsentDeps {
  resolveApp: (target: ComputerAppTargetSpec) => Promise<ComputerAppSubject | undefined>;
  getGrant: (appId: string) => ComputerAppGrant | undefined;
  saveGrant: (app: ComputerAppSubject, decision: ComputerAppGrantDecision) => void;
}

export interface PermissionGateDeps {
  broker: PermissionBroker;
  workspace: () => string | undefined;
  /** 可选同组扩展工作区集合（归属分组时含同组所有成员工作区与分组主目录，均视为工作区内）。 */
  allowedWorkspaces?: () => readonly string[] | undefined;
  accessMode: () => AccessMode;
  session: () => AgentSession | undefined;
  agent: () => AgentProfile | undefined;
  /**
   * 本次确认的自动拒绝超时（毫秒）。只有 IM 会话会返回数值（缺省 10 分钟）：
   * 手机端没人及时点按钮时，工具不能永久挂住整个回合。普通前台会话不设超时。
   */
  permissionTimeoutMs?: () => number | undefined;
  /** Personal Agent 后台派发任务的权限转发元信息（缺省 = 普通会话）。 */
  dispatch?: () => ExecutionPrincipal["dispatch"];
  /** 桌面应用级持久化授权门依赖（未注入时回落传统工具级风险门）。 */
  computerAppAccess?: ComputerAppConsentDeps;
  /** Personal 三键审批习得规则门依赖（仅在 Personal 后台派发会话生效，严守访问模式天花板）。 */
  personalRules?: {
    match: (input: {
      workspace: string | undefined;
      toolName: string;
      risk: import("../shared/protocol.js").PermissionRisk;
      args: Record<string, unknown>;
      ceilingMode: AccessMode;
      accessModeCap?: AccessMode;
    }) => boolean;
    learn: (input: {
      workspace: string;
      toolName: string;
      risk: import("../shared/protocol.js").PermissionRisk;
      args: Record<string, unknown>;
    }) => void;
  };
}

/** 单次请求的附加身份与上限（团队成员用）：不进 deps，因为它们按成员而异。 */
export interface PermissionRequestExtra {
  /** 附加到 principal.team：Lead 会话 id + 不可复用的成员 id + 成员名。 */
  team?: NonNullable<ExecutionPrincipal["team"]>;
  /** 成员可选权限上限；与 owner 当前模式逐次取严，旧成员（缺省）继承原会话访问策略。 */
  accessModeCap?: AccessMode;
  /** 覆盖 deps.permissionTimeoutMs 的超时。 */
  timeoutMs?: number;
  /** 待决卡已发出（参数是本次权限请求 id，收场时按它精确摘除）。 */
  onPending?: (id: string) => void;
  /** 收场时恰好回调一次（deny 的来源：用户拒绝 / 模式拦截 / 超时 / 取消 分别可辨）。 */
  onSettled?: (settlement: PermissionSettlement) => void;
}

export async function requestPermission(
  deps: PermissionGateDeps,
  toolName: string,
  args: Record<string, unknown>,
  toolCallId: string,
  principalKind: "root-agent" | "subagent" = "root-agent",
  extra?: PermissionRequestExtra
): Promise<PermissionDecision> {
  const sessionId = deps.session()?.sessionId ?? "session-pending";
  const timeoutMs = extra?.timeoutMs ?? (deps.permissionTimeoutMs ? deps.permissionTimeoutMs() : undefined);
  const dispatch = deps.dispatch?.();
  const principal: ExecutionPrincipal = {
    kind: principalKind,
    sessionId,
    ...(principalKind === "subagent" ? { parentSessionId: sessionId } : {}),
    agentId: deps.agent()?.id,
    toolCallId,
    ...(extra?.team ? { team: extra.team } : {}),
    ...(dispatch ? { dispatch } : {})
  };

  // —— 桌面控制应用级持久化授权门 ——
  const appTarget = deps.computerAppAccess ? computerAppTarget(toolName, args) : undefined;
  if (appTarget && deps.computerAppAccess) {
    const modeAction = permissionActionWithCap(deps.accessMode(), extra?.accessModeCap, toolName, "desktop");
    // 写入型桌面动作在 read-only 下硬拦（不探测窗口、不弹授权卡）
    if (appTarget.mutating && modeAction === "deny") {
      extra?.onSettled?.({ id: "", decision: "deny", cause: "mode" });
      return "deny";
    }
    const app = await deps.computerAppAccess.resolveApp(appTarget).catch(() => undefined);
    if (app) {
      const saved = deps.computerAppAccess.getGrant(app.appId);
      // 永久禁止在所有模式（含 full）均硬拦截，作为应用黑名单底线
      if (saved?.decision === "deny") {
        extra?.onSettled?.({ id: "", decision: "deny-always", cause: "app-deny" });
        return "deny-always";
      }
      // 永久允许：直接放行（read-only 下的写入型动作已在上文硬拦）
      if (saved?.decision === "allow") {
        extra?.onSettled?.({ id: "", decision: "allow-always", cause: "grant" });
        return "allow-always";
      }
      // full 模式（如无人值守后台任务）对未列入禁止清单的应用自动放行
      if (modeAction === "allow") {
        extra?.onSettled?.({ id: "", decision: "allow-once", cause: "mode" });
        return "allow-once";
      }
      const decision = await deps.broker.request({
        accessMode: deps.accessMode(),
        ...(extra?.accessModeCap ? { accessModeCap: extra.accessModeCap } : {}),
        toolName,
        summary: summarizeArgs(toolName, args),
        args,
        risk: "desktop",
        principal,
        desktopApp: app,
        scopeOverride: computerAppPermissionScope(app.appId),
        actionOverride: "ask",
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(extra?.onPending ? { onPending: extra.onPending } : {}),
        ...(extra?.onSettled ? { onSettled: extra.onSettled } : {})
      });
      if (app.persistable && (decision === "allow-always" || decision === "deny-always")) {
        deps.computerAppAccess.saveGrant(app, decision === "allow-always" ? "allow" : "deny");
      }
      return decision;
    }
    // 目标窗口未找到时：只读观察直接放行给工具返回标准 WINDOW_NOT_FOUND，避免为不存在的窗口弹授权卡
    if (!appTarget.mutating) return "allow-once";
  }

  const risk = toolRisk(deps.workspace(), toolName, args, deps.allowedWorkspaces?.());
  if (!risk) return "allow-once";
  const currentWorkspace = deps.workspace();
  const currentAccessMode = deps.accessMode();
  if (dispatch && deps.personalRules?.match({
    workspace: currentWorkspace,
    toolName,
    risk,
    args,
    ceilingMode: currentAccessMode,
    ...(extra?.accessModeCap ? { accessModeCap: extra.accessModeCap } : {})
  })) {
    extra?.onSettled?.({ id: "", decision: "allow-always", cause: "grant" });
    return "allow-always";
  }
  const decision = await deps.broker.request({
    accessMode: currentAccessMode,
    ...(extra?.accessModeCap ? { accessModeCap: extra.accessModeCap } : {}),
    toolName,
    summary: summarizeArgs(toolName, args),
    args,
    risk,
    principal,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(extra?.onPending ? { onPending: extra.onPending } : {}),
    ...(extra?.onSettled ? { onSettled: extra.onSettled } : {})
  });
  if (dispatch && decision === "allow-always" && currentWorkspace) {
    deps.personalRules?.learn({ workspace: currentWorkspace, toolName, risk, args });
  }
  return decision;
}

/**
 * 按真实收场原因生成给模型的拒绝说明，避免把 `read-only` 自动拦截或无人审批超时
 * 谎报成「用户点击了拒绝」，误导后台助手反复让用户重新点授权卡。
 */
export function formatPermissionDenyReason(
  cause: PermissionSettleCause | undefined,
  accessMode: AccessMode,
  toolName: string
): string {
  if (cause === "app-deny") {
    return `用户已在桌面应用授权中永久禁止 AI 访问该应用（可在「设置 → 通用 → 电脑控制」中解除限制）。本次 ${toolName} 已拦截，请勿尝试通过脚本或命令行绕过。`;
  }
  if (cause === "mode") {
    return `当前会话处于受限权限模式（${accessMode}），系统已直接拦截 ${toolName}（未向用户弹出授权卡）。如需执行此操作，需要以更高权限重新派发或切换会话访问模式。`;
  }
  if (cause === "timeout") {
    return `权限确认卡片等待超时（用户未在超时窗口内响应，并非主动拒绝），本次 ${toolName} 已自动取消。`;
  }
  if (cause === "cancel") {
    return `本次 ${toolName} 的权限确认因会话中止或状态重置而取消（并非用户点击拒绝）。`;
  }
  return "用户已在 CA 中拒绝此操作";
}

/**
 * The permission gate extension. `onApiBound` receives the ExtensionAPI at
 * bind time — pi-runtime uses the captured handle to hot-reload MCP tools via
 * registerTool() without recreating the session.
 */
export function createPermissionExtension(deps: PermissionGateDeps, onApiBound: (api: ExtensionAPI) => void): InlineExtension {
  return {
    name: "chat-anytime-permissions",
    hidden: true,
    factory(pi) {
      onApiBound(pi);
      pi.on("tool_call", async (event) => {
        const args = event.input as Record<string, unknown>;
        const risk = toolRisk(deps.workspace(), event.toolName, args, deps.allowedWorkspaces?.());
        const hasAppGate = Boolean(deps.computerAppAccess && computerAppTarget(event.toolName, args));
        if (!risk && !hasAppGate) return undefined;
        let settled: PermissionSettlement | undefined;
        const decision = await requestPermission(deps, event.toolName, args, event.toolCallId, "root-agent", {
          onSettled: (settlement) => { settled = settlement; }
        });
        if (isPermissionDenied(decision)) {
          return { block: true, reason: formatPermissionDenyReason(settled?.cause, deps.accessMode(), event.toolName) };
        }
        return undefined;
      });
    }
  };
}
