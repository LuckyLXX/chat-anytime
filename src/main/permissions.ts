import { isAbsolute, relative, resolve } from "node:path";
import type { AccessMode, PermissionDecision, PermissionRequest } from "../shared/protocol.js";

export function toolPath(args: Record<string, unknown>): unknown {
  return args.path ?? args.file_path ?? args.filePath;
}

export function pathLeavesWorkspace(
  workspace: string | undefined,
  pathValue: unknown,
  allowedWorkspaces?: readonly string[]
): boolean {
  if (typeof pathValue !== "string" || !pathValue.trim()) return false;
  const roots: string[] = [];
  if (workspace?.trim()) roots.push(resolve(workspace));
  if (allowedWorkspaces) {
    for (const candidate of allowedWorkspaces) {
      if (candidate?.trim()) roots.push(resolve(candidate));
    }
  }
  if (roots.length === 0) return false;
  const target = isAbsolute(pathValue)
    ? resolve(pathValue)
    : (workspace?.trim() ? resolve(workspace, pathValue) : undefined);
  if (!target) return false;
  for (const root of roots) {
    const relation = relative(root, target);
    if (!relation.startsWith("..") && !isAbsolute(relation)) return false;
  }
  return true;
}

export function toolRisk(
  workspace: string | undefined,
  toolName: string,
  args: Record<string, unknown>,
  allowedWorkspaces?: readonly string[]
): PermissionRequest["risk"] | undefined {
  if (pathLeavesWorkspace(workspace, toolPath(args), allowedWorkspaces)) return "outside-workspace";
  if (toolName === "bash" || toolName === "powershell" || toolName === "mcp" || toolName.startsWith("mcp_") || toolName.startsWith("server_")) return "command";
  if (toolName === "edit" || toolName === "write") return "write";
  // 作品发布：把成果登记到全局作品清单（写 agentDir）并可能渲缩略图；与 write 同
  // 风险轴（workspace 模式自动放行，read-only 拒绝）。args.path 是入口路径，因此
  // 上面的 pathLeavesWorkspace 也能把「发布工作区外的文件」拦成 outside-workspace。
  if (toolName === "gallery_publish") return "write";
  // 浏览器自动化：导航与写入型 eval 过门；页面内操作（快照/点击/输入/滚动/
  // 截图/等待/读取）信任模型直接执行。
  // browser_save_image 与 browser_screenshot 同口径免门：都是「AI 把看到的
  // 内容落到 .pidesktop/ 下的观察产物」，不写用户工作区文件（写盘目标是自动化
  // 标签页的下载目录，与网页下载同一落点——网页下载本身也不走权限门）。
  // browser_handoff 同理免门：它主动暂停 AI 并把控制权交给人操作，本身就是人工确认节点。
  if (toolName === "browser_navigate") return "browse";
  // Jev 快速执行：一次调用会在当前标签页连续操作（可能提交表单、触发下载），
  // 远不止一次点击，所以与导航同轴走 browse——read-only 拒绝、ask 逐次确认、
  // workspace/full 放行。**本次确认就是用户对整段循环的授权边界**：循环内部不再
  // 逐次过门（否则每一步都要点一次确认，等于关掉这个能力）。
  if (toolName === "browser_jev_run") return "browse";
  if (toolName === "browser_eval") return args.mode === "write" ? "browse" : undefined;
  if (toolName === "browser_tabs") return args.action === "close" ? "browse" : undefined;
  // 电脑控制（原生 C# Helper）：
  // - 只读发现（computer_apps list|find / release_inputs）免门；
  // - 面向具体窗口的观察（computer_observe / computer_wait）不属写入风险（read-only 不硬拦截），
  //   但接入按应用持久化授权门（未授权应用首次触达弹一次应用授权卡，已永久允许免弹、永久禁止硬拦）；
  // - 产生桌面副作用（computer_act / computer_window / computer_apps launch）走 desktop 风险门：
  //   read-only 拒绝、ask / workspace 按应用授权确认（点「始终允许」后跨会话免弹）、full 自动放行（仍服从永久禁止）。
  if (toolName === "computer_act") return "desktop";
  if (toolName === "computer_window") return args.action === "release_inputs" ? undefined : "desktop";
  if (toolName === "computer_apps") return args.action === "launch" ? "desktop" : undefined;
  // SSH 远程操作：云服务器命令不可回滚（无 checkpoint），风险高于本地 bash。
  // read-only 拒绝；workspace 逐次确认（权限卡可选「本会话允许」）；full 放行。
  // 只读观察（ssh_hosts / ssh_read / ssh_batch action="status"）免门；
  // 写操作与远程执行（含 ssh_batch run/cancel 与 ssh_manage 全部管理动作）走 ssh 风险轴。
  if (toolName === "ssh_batch") return args.action === "status" ? undefined : "ssh";
  if (toolName === "ssh_connect" || toolName === "ssh_exec" || toolName === "ssh_write" || toolName === "ssh_close" || toolName === "ssh_upload" || toolName === "ssh_download" || toolName === "ssh_manage") return "ssh";
  return undefined;
}

export interface ComputerAppTargetSpec {
  kind: "window" | "app";
  selector: string | number;
  mutating: boolean;
}

/** 识别面向具体桌面应用的 computer_* 调用（供应用级持久化授权门解析目标应用身份）。 */
export function computerAppTarget(toolName: string, args: Record<string, unknown>): ComputerAppTargetSpec | undefined {
  if (toolName === "computer_act") {
    if (args.window !== undefined && args.window !== null && String(args.window).trim() !== "") {
      return { kind: "window", selector: args.window as string | number, mutating: true };
    }
    return undefined;
  }
  if (toolName === "computer_window") {
    if (args.action === "release_inputs") return undefined;
    if (args.window !== undefined && args.window !== null && String(args.window).trim() !== "") {
      return { kind: "window", selector: args.window as string | number, mutating: true };
    }
    return undefined;
  }
  if (toolName === "computer_apps") {
    if (args.action !== "launch") return undefined;
    const target = args.app ?? args.appId ?? args.query;
    if (typeof target === "string" && target.trim()) {
      return { kind: "app", selector: target.trim(), mutating: true };
    }
    return undefined;
  }
  if (toolName === "computer_observe" || toolName === "computer_wait") {
    if (args.window !== undefined && args.window !== null && String(args.window).trim() !== "") {
      return { kind: "window", selector: args.window as string | number, mutating: false };
    }
    return undefined;
  }
  return undefined;
}

export function computerAppPermissionScope(appId: string): string {
  const trimmed = appId.trim();
  const isWinPath = /^[a-zA-Z]:[/\\]/u.test(trimmed) || /^\\\\/u.test(trimmed);
  return `desktop-app:${(isWinPath ? trimmed.replaceAll("/", "\\") : trimmed).toLowerCase()}`;
}

export function isPermissionDenied(decision: PermissionDecision): boolean {
  return decision === "deny" || decision === "deny-always";
}

export function permissionScope(toolName: string, risk: PermissionRequest["risk"]): string {
  return `${toolName}:${risk}`;
}

export type PermissionAction = "allow" | "ask" | "deny";

export function permissionAction(mode: AccessMode, toolName: string, risk: PermissionRequest["risk"] | undefined): PermissionAction {
  if (mode === "full" || !risk) return "allow";
  if (mode === "read-only" && (risk === "command" || risk === "write" || risk === "browse" || risk === "desktop" || risk === "ssh")) return "deny";
  if (mode === "workspace" && risk === "write") return "allow";
  // desktop / ssh / command / browse / outside-workspace 在 workspace 模式下不静默放行
  // （桌面应用在工作区之外；首次点「始终允许此应用」后由应用级持久化授权库免弹放行）。
  return "ask";
}

/** 逐工具风险同时评估 owner 与节点限制；deny > ask > allow。 */
export function permissionActionWithCap(mode: AccessMode, cap: AccessMode | undefined, toolName: string, risk: PermissionRequest["risk"] | undefined): PermissionAction {
  const owner = permissionAction(mode, toolName, risk);
  if (!cap) return owner;
  const limited = permissionAction(cap, toolName, risk);
  if (owner === "deny" || limited === "deny") return "deny";
  if (owner === "ask" || limited === "ask") return "ask";
  return "allow";
}

export function permissionNeedsApproval(mode: AccessMode, toolName: string, risk: PermissionRequest["risk"] | undefined): boolean {
  return permissionAction(mode, toolName, risk) === "ask";
}
