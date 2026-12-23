import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PersonalModeDrawer } from "./PersonalModeDrawer";
import { PersonalTopbarActions, buildPersonalTopbarActions, type PersonalTopbarActionsInput } from "./PersonalTopbarActions";
import { WorkspaceModeSwitch } from "./WorkspaceModeSwitch";

/**
 * 「总控」页面入口注册契约（2026-11-30 用户报「总控页面里出现两个『总控配置』，
 * 且『作品墙』按钮不见了」）。
 *
 * 根因不是渲染 bug，而是**同一个动作在多个界面各画了一个按钮**：
 *   - 顶栏按钮「总控配置」（App.tsx 手写的 JSX）
 *   - 任务流抽屉页脚「总控配置」（抽屉默认打开 ⇒ 同屏两个）
 * 而「作品墙」只在工作台模式的顶栏下拉里有，总控模式的顶栏从来没注册过。
 *
 * 现在顶栏只认一张动作表（`buildPersonalTopbarActions`），所以这里钉三件事：
 *   1) 表里 id / data-control 唯一，且「总控配置」「作品墙」各只有一条；
 *   2) 作品墙是真的可点按钮（`data-control="gallery-open-wall"`，点它调 onOpenGalleryWall）；
 *   3) 抽屉页脚不再重复「总控配置」—— 同屏第二个同名按钮必须消失。
 */

function input(overrides: Partial<PersonalTopbarActionsInput> = {}): PersonalTopbarActionsInput {
  return {
    galleryCount: 0,
    galleryRunningServices: 0,
    onOpenPersonalSettings: () => {},
    onOpenGalleryWall: () => {},
    previewOpened: false,
    previewTabCount: 0,
    backgroundBrowserCount: 0,
    onTogglePreview: () => {},
    drawerOpen: true,
    drawerAttentionCount: 0,
    drawerAttentionWarning: false,
    onToggleDrawer: () => {},
    ...overrides
  };
}

describe("总控顶栏动作表", () => {
  it("id 与 data-control 唯一：同一动作不会被注册两次（重复渲染的第一道闸）", () => {
    const actions = buildPersonalTopbarActions(input());
    const ids = actions.map((action) => action.id);
    expect(new Set(ids).size).toBe(ids.length);
    const controls = actions.map((action) => action.control).filter((control): control is string => Boolean(control));
    expect(new Set(controls).size).toBe(controls.length);
  });

  it("「总控配置」与「作品墙」各只有一条，顺序是 配置 → 作品 → 预览 → 任务流", () => {
    const actions = buildPersonalTopbarActions(input());
    expect(actions.map((action) => action.label)).toEqual(["总控配置", "作品墙", "预览", "任务流"]);
    expect(actions.filter((action) => action.label === "总控配置")).toHaveLength(1);
    expect(actions.filter((action) => action.label === "作品墙")).toHaveLength(1);
  });

  it("作品墙与总控配置各自接到自己的回调（不是同一段 handler 上下串味）", () => {
    const onOpenGalleryWall = vi.fn();
    const onOpenPersonalSettings = vi.fn();
    const actions = buildPersonalTopbarActions(input({ onOpenGalleryWall, onOpenPersonalSettings }));
    actions.find((action) => action.id === "gallery-wall")!.run();
    expect(onOpenGalleryWall).toHaveBeenCalledTimes(1);
    expect(onOpenPersonalSettings).not.toHaveBeenCalled();
    actions.find((action) => action.id === "personal-settings")!.run();
    expect(onOpenPersonalSettings).toHaveBeenCalledTimes(1);
  });

  it("作品数进徽标与悬停说明，0 个作品时不出徽标（不出现孤零零的 0）", () => {
    const withApps = buildPersonalTopbarActions(input({ galleryCount: 3, galleryRunningServices: 1 }));
    const gallery = withApps.find((action) => action.id === "gallery-wall")!;
    expect(gallery.badge).toBe(3);
    expect(gallery.title).toContain("3 个作品");
    expect(gallery.title).toContain("1 个服务在后台运行");
    expect(buildPersonalTopbarActions(input()).find((action) => action.id === "gallery-wall")!.badge).toBeUndefined();
  });

  it("开关态只给预览与任务流：预览开着时任务流不算激活，切到抽屉时才互斥高亮", () => {
    const previewOn = buildPersonalTopbarActions(input({ previewOpened: true, drawerOpen: true }));
    expect(previewOn.find((action) => action.id === "preview-panel")!.active).toBe(true);
    expect(previewOn.find((action) => action.id === "task-drawer")!.active).toBe(false);
    const drawerOn = buildPersonalTopbarActions(input({ previewOpened: false, drawerOpen: true }));
    expect(drawerOn.find((action) => action.id === "task-drawer")!.active).toBe(true);
    // 普通动作（配置 / 作品墙）没有开关态，不该带 aria-pressed
    for (const id of ["personal-settings", "gallery-wall"]) {
      expect(drawerOn.find((action) => action.id === id)!.active).toBeUndefined();
    }
  });
});

describe("总控顶栏渲染", () => {
  it("渲染出可点的「作品墙」按钮，并保留主题契约钩子 gallery-open-wall", () => {
    const markup = renderToStaticMarkup(<PersonalTopbarActions {...input({ galleryCount: 2 })} />);
    expect(markup).toContain("作品墙");
    expect(markup).toContain('data-control="gallery-open-wall"');
    // 可见文案只有一处（title 里也会出现「作品墙」字样，所以只看标签节点）
    expect(markup.match(/>作品墙</g)).toHaveLength(1);
    expect(markup).toContain("总控配置");
  });

  it("按钮数量与动作表一致（不会因为条件渲染多出/少掉一个）", () => {
    const markup = renderToStaticMarkup(<PersonalTopbarActions {...input()} />);
    expect(markup.match(/class="personal-topbar-btn/g)).toHaveLength(4);
    expect(markup.match(/总控配置/g)).toHaveLength(1);
    expect(markup).toContain('aria-pressed="true"'); // 抽屉默认打开 ⇒ 任务流是激活态
  });

  it("WorkspaceModeSwitch 渲染工程/总控直切胶囊并标示当前态", () => {
    const engMarkup = renderToStaticMarkup(<WorkspaceModeSwitch personalMode={false} onChange={() => {}} />);
    expect(engMarkup).toContain("工程");
    expect(engMarkup).toContain("总控");
    expect(engMarkup).toContain('aria-pressed="true"');
    const personalMarkup = renderToStaticMarkup(<WorkspaceModeSwitch personalMode onChange={() => {}} />);
    expect(personalMarkup).toContain("topbar-mode-segment active");
    expect(personalMarkup).toContain('aria-label="切换工作模式"');
  });
});

describe("任务流抽屉页脚（重复入口的现场）", () => {
  it("不再渲染「总控配置」，只留「通道设置」", () => {
    const markup = renderToStaticMarkup(
      <PersonalModeDrawer
        queue={{ active: [], queued: [] }}
        runs={[]}
        permissions={[]}
        onOpenImSettings={() => {}}
        onOpenActiveTask={() => {}}
        onOpenQueuedTask={() => {}}
        onOpenRun={() => {}}
        onOpenRunInWorkbench={() => {}}
        onClose={() => {}}
      />
    );
    expect(markup).toContain('data-pane="personal-drawer"');
    expect(markup).not.toContain("总控配置");
    expect(markup).toContain("通道设置");
  });
});
