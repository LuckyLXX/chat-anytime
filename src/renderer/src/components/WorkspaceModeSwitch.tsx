import { Bot, LayoutGrid } from "lucide-react";
import type { ReactNode } from "react";

export interface WorkspaceModeSwitchProps {
  /** true = Personal 总控模式，false = 工程工作台模式。 */
  personalMode: boolean;
  onChange(nextPersonal: boolean): void;
}

/**
 * 顶栏「工程 | 总控」双段直切胶囊：两种顶层工作模式共用同一视觉位，一键互切。
 */
export function WorkspaceModeSwitch({ personalMode, onChange }: WorkspaceModeSwitchProps): ReactNode {
  return (
    <div className="topbar-mode-switch" data-part="mode-switch" role="group" aria-label="切换工作模式">
      <button
        type="button"
        className={`topbar-mode-segment${!personalMode ? " active" : ""}`}
        data-control="mode-engineering"
        aria-pressed={!personalMode}
        title="工程工作台模式：多工作区、多助手与完整研发工具"
        onClick={() => { if (personalMode) onChange(false); }}
      >
        <LayoutGrid size={13} />
        <span>工程</span>
      </button>
      <button
        type="button"
        className={`topbar-mode-segment${personalMode ? " active" : ""}`}
        data-control="mode-personal"
        aria-pressed={personalMode}
        title="Personal 总控模式：单一入口统筹各工作区与后台任务"
        onClick={() => { if (!personalMode) onChange(true); }}
      >
        <Bot size={13} />
        <span>总控</span>
      </button>
    </div>
  );
}
