import { useEffect, useState, type ReactNode } from "react";
import { Brain, ListTodo, Terminal, X } from "lucide-react";
import type { MemoryEntry } from "../../shared/protocol";
import { ExitWrap, useExitPresence } from "./components/Presence";
import { useDesktopStore } from "./store";
import { MIN_RUNNING_AGE_MS, TaskPanelContent } from "./TaskPanel";
import { MemoryPanelContent } from "./MemoryPanel";

type PanelTab = "tasks" | "memory";

/**
 * 待办 + 长期记忆 面板坞（底部输入栏内联触发 + 向上弹层）：
 * - 两个独立触发按钮锚在输入栏底部左区（与「上下文」同级），彻底告别原右上角悬浮 FAB
 *   与自动化来源条、个人总控任务条、分屏头部、作品墙或正文的重叠；
 * - 点「待办」直接开待办页、点「记忆」直接开记忆页，再点当前激活按钮或按 Esc / × 收起；
 * - 两个内容页始终挂载（隐藏而非卸载），tab 切换不丢各自的展开/筛选状态；
 * - 主题钩子保持不变：`data-pane="task-panel"/"memory-panel"` 留在内容页根节点，
 *   `data-control="task-panel-toggle"` 与 `data-control="memory-toggle"` 留在对应按钮上。
 */
export function PanelDock({
  onOpenMemoryTopic,
  onOpenMemoryCenter,
  onBeforeOpen
}: {
  onOpenMemoryTopic(entry: MemoryEntry): void;
  onOpenMemoryCenter?: () => void;
  onBeforeOpen?: () => void;
}): ReactNode {
  const todos = useDesktopStore((state) => state.todos);
  const memory = useDesktopStore((state) => state.memory);
  const executions = useDesktopStore((state) => state.snapshot.executions);
  const backgroundProcesses = useDesktopStore((state) => state.snapshot.backgroundProcesses);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PanelTab>("tasks");
  // 关闭退场：open=false 后保留 160ms 渲染窗口播 dock-out（styles.css）。
  const presence = useExitPresence(open, 160);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const activeCount = todos.filter((todo) => todo.status !== "completed").length;
  const backgroundCount = executions.filter((execution) => execution.status === "running" && Date.now() - execution.startedAt >= MIN_RUNNING_AGE_MS).length + backgroundProcesses.length;

  function toggleTab(nextTab: PanelTab): void {
    if (open && tab === nextTab) {
      setOpen(false);
      return;
    }
    onBeforeOpen?.();
    setTab(nextTab);
    setOpen(true);
  }

  return (
    <div className="panel-dock-anchor">
      <button
        className={`panel-dock-trigger${open && tab === "tasks" ? " active" : ""}`}
        data-control="task-panel-toggle"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open && tab === "tasks"}
        title={`待办清单（${activeCount} 项未完成${backgroundCount > 0 ? `，${backgroundCount} 个终端运行中` : ""}）`}
        aria-label={`待办清单，${activeCount} 项未完成`}
        onClick={() => toggleTab("tasks")}
      >
        <ListTodo size={14} />
        <span>待办</span>
        {activeCount > 0 && <em className="panel-dock-count">{activeCount}</em>}
        {backgroundCount > 0 && <Terminal size={12} className="task-panel-fab-running" />}
      </button>
      <button
        className={`panel-dock-trigger${open && tab === "memory" ? " active" : ""}`}
        data-control="memory-toggle"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open && tab === "memory"}
        title={`长期记忆（${memory.filter((item) => item.status === "active").length} 条活跃）`}
        aria-label={`长期记忆，${memory.filter((item) => item.status === "active").length} 条活跃`}
        onClick={() => toggleTab("memory")}
      >
        <Brain size={14} />
        <span>记忆</span>
        {memory.length > 0 && <em className="panel-dock-count neutral">{memory.length}</em>}
      </button>

      {presence.rendered && (
        <ExitWrap exiting={presence.exiting}>
          <div className="panel-dock" data-composer-zone="popup" role="dialog" aria-label="待办与长期记忆面板">
            <header className="panel-dock-tabs">
              <button className={`panel-dock-tab${tab === "tasks" ? " active" : ""}`} type="button" role="tab" aria-selected={tab === "tasks"} title="待办清单与运行中的终端" onClick={() => setTab("tasks")}>
                <ListTodo size={13} />
                <span>待办</span>
                {activeCount > 0 && <em>{activeCount}</em>}
              </button>
              <button className={`panel-dock-tab${tab === "memory" ? " active" : ""}`} type="button" role="tab" aria-selected={tab === "memory"} title="长期记忆治理" onClick={() => setTab("memory")}>
                <Brain size={13} />
                <span>记忆</span>
                {memory.length > 0 && <em>{memory.length}</em>}
              </button>
              <button className="task-panel-close panel-dock-close" type="button" title="关闭面板" aria-label="关闭任务与记忆面板" onClick={() => setOpen(false)}><X size={14} /></button>
            </header>
            <div className="panel-dock-body">
              <div className="panel-dock-pane" hidden={tab !== "tasks"}>
                <TaskPanelContent />
              </div>
              <div className="panel-dock-pane" hidden={tab !== "memory"}>
                <MemoryPanelContent onSelectEntry={onOpenMemoryTopic} onOpenCenter={onOpenMemoryCenter} />
              </div>
            </div>
          </div>
        </ExitWrap>
      )}
    </div>
  );
}
