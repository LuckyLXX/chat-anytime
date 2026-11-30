import { Eye, Globe2, Images, LayoutGrid, ListChecks, PanelRightClose, SlidersHorizontal } from "lucide-react";
import { Fragment, type ReactNode } from "react";

/**
 * 「总控」（Personal 单入口总控）顶栏的动作组 —— 这张表是顶栏入口的**唯一注册点**。
 *
 * 为什么要有这张表（2026-11-30 用户反馈「总控页面里出现两个『总控配置』」）：
 * 这些入口原来是 App.tsx 里手写的五段 JSX，同一个动作（打开「个人总控」设置）在
 * 顶栏按钮、侧栏收起态图标、任务流抽屉页脚各画了一遍；抽屉默认是打开的
 * （`personalDrawerOpen` 初值 true），于是同一个动作在总控页面里同屏出现两次。
 * 现在顶栏只认这张表：id 与 `data-control` 都必须唯一（`personal-topbar.test.tsx`
 * 钉住），其它界面要复用某个入口就调同一个回调，不再各画一个按钮。
 *
 * 文案口径：`label` 是按钮上看得见的字，`title` 是悬停说明；两者都要能独立被搜索到，
 * 所以不要把「作品墙」之类的主名词只写进 title。
 */

export interface PersonalTopbarAction {
  /** 稳定 id：同一个动作只允许出现一次（顶栏动作表 + 抽屉页脚共用同一份判据）。 */
  id: string;
  /** 按钮文案（可见）。 */
  label: string;
  /** 悬停说明。 */
  title: string;
  icon: ReactNode;
  /**
   * 主题契约钩子（`data-control`）。公开钩子见 AGENTS.md §10；同一组里
   * 只允许一个动作占用某个名字，重复即视为重复渲染。
   */
  control?: string;
  /** 开关态动作才给：渲染 `aria-pressed` 与 `.active`。普通动作留 undefined。 */
  active?: boolean;
  /** 徽标数字（0 / undefined 不渲染）。 */
  badge?: number;
  badgeTone?: "warning";
  /** 这一项前面插一根 `topbar-sep`（顶栏分组线）。 */
  separatorBefore?: boolean;
  run(): void;
}

export interface PersonalTopbarActionsInput {
  /** 作品墙上登记了多少个作品（0 时不显示徽标）。 */
  galleryCount: number;
  /** 后台运行中的作品服务数（只进悬停说明）。 */
  galleryRunningServices?: number;
  onOpenPersonalSettings(): void;
  /** 打开作品墙（与命令面板 `view.gallery`、顶栏下拉的 `gallery-open-wall` 同一动作）。 */
  onOpenGalleryWall(): void;
  previewOpened: boolean;
  /** 预览面板里的标签数（浏览器/文件/Diff/记忆/终端）。 */
  previewTabCount: number;
  /** 后台静默跑着的助手浏览器数。 */
  backgroundBrowserCount: number;
  onTogglePreview(): void;
  drawerOpen: boolean;
  /** 任务流需要关注的数量（运行中 + 待验收）。 */
  drawerAttentionCount: number;
  /** 其中有待用户处理的（渲染成警告色徽标）。 */
  drawerAttentionWarning: boolean;
  onToggleDrawer(): void;
  onExitToWorkbench(): void;
}

/** 预览按钮的悬停说明：三种状态各有各的口径（面板开着 / 有后台浏览器 / 普通）。 */
function previewActionTitle(input: PersonalTopbarActionsInput): string {
  if (input.previewOpened) return "收起右侧预览面板（后台浏览器自动退回隐藏宿主继续跑）";
  if (input.backgroundBrowserCount > 0) return `展开预览面板（当前有 ${input.backgroundBrowserCount} 个后台助手浏览器运行中）`;
  return "展开预览面板（浏览器 / 文件 / Diff / 记忆）";
}

/** 预览按钮的徽标数：优先显后台浏览器（那是用户看不到但确实在跑的东西）。 */
function previewBadge(input: PersonalTopbarActionsInput): number | undefined {
  if (input.backgroundBrowserCount > 0) return input.backgroundBrowserCount;
  return input.previewTabCount > 0 ? input.previewTabCount : undefined;
}

/** 作品墙按钮的悬停说明。 */
function galleryActionTitle(input: PersonalTopbarActionsInput): string {
  const parts = [input.galleryCount > 0 ? `作品墙（${input.galleryCount} 个作品，可运行/继续开发/发布）` : "作品墙：AI 做出来的成果都在这里，可运行、可继续开发"];
  if ((input.galleryRunningServices ?? 0) > 0) parts.push(`${input.galleryRunningServices} 个服务在后台运行`);
  return parts.join(" · ");
}

/**
 * 构造顶栏动作表（纯函数，单测只断言这张表，不碰 App 的巨型状态）。
 * 顺序即视觉顺序：配置 → 作品 → 预览 → 任务流 ┊ 工作台。
 */
export function buildPersonalTopbarActions(input: PersonalTopbarActionsInput): PersonalTopbarAction[] {
  const drawerActive = input.drawerOpen && !input.previewOpened;
  return [
    {
      id: "personal-settings",
      label: "总控配置",
      title: "配置个人总控名称、人设、默认模型与后台权限",
      icon: <SlidersHorizontal size={14} />,
      run: input.onOpenPersonalSettings
    },
    {
      id: "gallery-wall",
      label: "作品墙",
      title: galleryActionTitle(input),
      icon: <Images size={14} />,
      control: "gallery-open-wall",
      badge: input.galleryCount > 0 ? input.galleryCount : undefined,
      run: input.onOpenGalleryWall
    },
    {
      id: "preview-panel",
      label: input.backgroundBrowserCount > 0 ? "浏览器" : "预览",
      title: previewActionTitle(input),
      icon: input.previewOpened ? <PanelRightClose size={15} /> : input.backgroundBrowserCount > 0 ? <Globe2 size={15} /> : <Eye size={15} />,
      active: input.previewOpened,
      badge: previewBadge(input),
      run: input.onTogglePreview
    },
    {
      id: "task-drawer",
      label: "任务流",
      title: drawerActive ? "收起后台任务流抽屉" : "展开后台任务流抽屉",
      icon: <ListChecks size={15} />,
      active: drawerActive,
      badge: input.drawerAttentionCount > 0 ? input.drawerAttentionCount : undefined,
      badgeTone: input.drawerAttentionWarning ? "warning" : undefined,
      run: input.onToggleDrawer
    },
    {
      id: "exit-personal",
      label: "工作台",
      title: "切回完整多工作区与多助手工作台（不丢失当前主线与后台任务）",
      icon: <LayoutGrid size={14} />,
      separatorBefore: true,
      run: input.onExitToWorkbench
    }
  ];
}

/**
 * 总控顶栏动作组。渲染只有这一处，结构钩子：
 * - 每个动作一个 `button.personal-topbar-btn`（主题契约里的既有类名，别改）
 * - `data-control` 只在动作表声明了才渲染（`gallery-open-wall` 等公开钩子）
 */
export function PersonalTopbarActions(props: PersonalTopbarActionsInput): ReactNode {
  const actions = buildPersonalTopbarActions(props);
  return (
    <>
      {actions.map((action) => (
        <Fragment key={action.id}>
          {action.separatorBefore ? <span className="topbar-sep" aria-hidden="true" /> : null}
          <button
            type="button"
            className={`personal-topbar-btn${action.active ? " active" : ""}`}
            data-control={action.control}
            aria-pressed={action.active}
            title={action.title}
            onClick={action.run}
          >
            {action.icon}
            <span>{action.label}</span>
            {action.badge !== undefined ? (
              <span className={`personal-topbar-count${action.badgeTone === "warning" ? " is-warning" : ""}`}>{action.badge}</span>
            ) : null}
          </button>
        </Fragment>
      ))}
    </>
  );
}
