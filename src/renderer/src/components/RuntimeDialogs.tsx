import { Monitor, TerminalSquare } from "lucide-react";
import type { ReactNode } from "react";
import type { ExecutionPrincipal, PermissionDecision, PermissionRequest } from "../../../shared/protocol.js";
import { toolLabel } from "../../../shared/locale.js";
import { useDesktopStore } from "../store.js";

function permissionPrincipalLabel(kind: ExecutionPrincipal["kind"]): string {
  switch (kind) {
    case "root-agent": return "主会话";
    case "subagent": return "子代理";
  }
}

interface PermissionDialogProps {
  request: PermissionRequest;
  /** 分屏/多会话并发时标注来源会话标题（渲染端从会话列表解析）。 */
  sessionTitle?: string;
}

export function PermissionDialog({ request, sessionTitle }: PermissionDialogProps): ReactNode {
  const team = request.principal.team;
  const dispatch = request.principal.dispatch;
  const desktopApp = request.desktopApp;
  const dispatchWorkspace = dispatch?.workspace.split(/[\\/]/u).filter(Boolean).at(-1);
  const principalLabel = dispatch
    ? `后台助手「${dispatch.agentName}」· ${dispatch.taskName}${dispatchWorkspace ? `（${dispatchWorkspace}）` : ""}`
    : team
      ? `团队成员「${team.memberName}」`
      : permissionPrincipalLabel(request.principal.kind);
  const contextLabel = [principalLabel, dispatch ? undefined : sessionTitle, request.summary].filter(Boolean).join(" · ");

  async function resolve(decision: PermissionDecision): Promise<void> {
    await window.piDesktop.send({ type: "permission.resolve", id: request.id, decision });
    useDesktopStore.getState().handleRuntimeMessage({ type: "permission.dismiss", id: request.id });
  }

  return (
    <div className="modal-backdrop permission-backdrop">
      <div className={`permission-dialog${desktopApp ? " permission-dialog-desktop-app" : ""}`} data-pane="permission-dialog" role="alertdialog" aria-modal="true" aria-label="工具权限确认">
        <header>
          <div className={`risk-icon ${request.risk}${desktopApp?.iconDataUrl ? " has-app-icon" : ""}`}>
            {desktopApp?.iconDataUrl ? (
              <img className="permission-app-icon" src={desktopApp.iconDataUrl} alt="" width={32} height={32} />
            ) : desktopApp ? (
              <Monitor size={20} />
            ) : (
              <TerminalSquare size={20} />
            )}
          </div>
          <div className="permission-header-copy">
            <h2>{desktopApp ? `允许访问「${desktopApp.appName}」？` : `允许${toolLabel(request.toolName)}？`}</h2>
            <p>{contextLabel}</p>
          </div>
        </header>
        {desktopApp && (
          <div className="permission-app-meta">
            <div className="permission-app-meta-row">
              <span className="permission-app-meta-label">目标应用</span>
              <code className="permission-app-meta-path" title={desktopApp.exePath || desktopApp.appId}>
                {desktopApp.exePath || desktopApp.appId}
              </code>
            </div>
            {desktopApp.windowTitle && desktopApp.windowTitle !== desktopApp.appName && (
              <div className="permission-app-meta-row">
                <span className="permission-app-meta-label">当前窗口</span>
                <span className="permission-app-meta-title">{desktopApp.windowTitle}</span>
              </div>
            )}
            {desktopApp.persistable && (
              <p className="permission-app-meta-hint">
                选择「始终允许」或「始终禁止」会记住此应用，可随时在「设置 → 通用 → 电脑控制」中撤销。
              </p>
            )}
          </div>
        )}
        <pre>{JSON.stringify(request.args, null, 2)}</pre>
        {desktopApp?.persistable ? (
          <footer className="permission-desktop-footer">
            <button
              className="ghost-button danger compact-button permission-deny-always"
              type="button"
              title="永久禁止 AI 访问此应用（可在设置中恢复）"
              onClick={() => void resolve("deny-always")}
            >
              始终禁止
            </button>
            <div className="permission-desktop-footer-actions">
              <button className="danger-button compact-button" type="button" onClick={() => void resolve("deny")}>拒绝</button>
              <button className="secondary-button compact-button" type="button" onClick={() => void resolve("allow-once")}>仅一次</button>
              <button className="secondary-button compact-button" type="button" onClick={() => void resolve("allow-session")}>
                {team ? "本会话允许" : "本会话"}
              </button>
              <button className="primary-button compact-button" type="button" onClick={() => void resolve("allow-always")}>始终允许</button>
            </div>
          </footer>
        ) : (
          <footer>
            <button className="danger-button" type="button" onClick={() => void resolve("deny")}>拒绝</button>
            <button className="secondary-button" type="button" onClick={() => void resolve("allow-once")}>仅允许一次</button>
            <button className="primary-button" type="button" onClick={() => void resolve("allow-session")}>
              {desktopApp ? "本会话允许此应用" : team ? "本会话内允许该成员" : "本次会话允许"}
            </button>
          </footer>
        )}
      </div>
    </div>
  );
}
