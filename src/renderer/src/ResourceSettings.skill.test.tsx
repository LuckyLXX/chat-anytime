// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResourceCatalog, RuntimeCommand, SkillDetail, SkillSummary } from "../../shared/protocol";
import { SkillSettings } from "./ResourceSettings";
import { SkillsCenterSettings } from "./SkillsCenterSettings";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Skill 页回归网（2026-11-24 重排）：
 * ① 左栏标题不再带 `/skill:` 前缀，徽标是作用域（停用项才显示「停用」）；
 * ② 选中条目时发 `skill.inspect`，详情按 `skill-detail` 归位后渲染 SKILL.md 与附件清单；
 * ③ 预览视图吃掉 frontmatter、源码视图保留原文；
 * ④ 标题条上的启用开关仍然发 skill.toggle（命令载荷不变）。
 */

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useDesktopStore.setState({ skillDetails: {}, skillFilePreviews: {}, skillUsage: undefined, skillUsageLoading: false });
  vi.unstubAllGlobals();
});

const SKILLS: SkillSummary[] = [
  {
    id: "skill:computer",
    name: "电脑控制",
    description: "操作桌面上的其他应用窗口",
    source: "随应用分发",
    scope: "bundled",
    filePath: "C:/skills/computer-use/SKILL.md",
    defaultEnabled: true,
    enabled: true,
    toggleable: true,
    disableModelInvocation: false
  },
  {
    id: "skill:notes",
    name: "project-notes",
    description: "整理项目文档",
    source: "当前项目",
    scope: "project",
    filePath: "C:/work/.pidesktop-skills/project-notes/SKILL.md",
    defaultEnabled: true,
    enabled: false,
    toggleable: true,
    disableModelInvocation: true
  }
];

const DETAIL: SkillDetail = {
  id: "skill:computer",
  filePath: "C:/skills/computer-use/SKILL.md",
  content: "---\nname: 电脑控制\ndescription: 操作桌面上的其他应用窗口\n---\n\n# 电脑控制\n\n先枚举窗口，再截图。\n",
  files: [
    { path: "references/notes.md", size: 120 },
    { path: "scripts/run.py", size: 2048 }
  ]
};

async function render(skills: SkillSummary[] = SKILLS): Promise<ReturnType<typeof vi.fn>> {
  const send = vi.fn(async (_command: RuntimeCommand) => undefined);
  // matchMedia 必须给：SKILL.md 预览走 RichContent，主题 token 读取会问系统深浅色偏好。
  vi.stubGlobal("window", { ...globalThis.window, matchMedia: vi.fn().mockReturnValue({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), piDesktop: { send } });
  const resources = { mcpServers: [], skills, commands: [], diagnostics: [] } as unknown as ResourceCatalog;
  await act(async () => {
    root.render(<SkillSettings resources={resources} />);
  });
  return send;
}

describe("Skill 页", () => {
  it("左栏不带 /skill: 前缀，徽标显示作用域与停用态", async () => {
    await render();
    const rail = [...container.querySelectorAll(".resource-split-rail-item")];
    expect(rail).toHaveLength(2);
    expect(rail[0]?.querySelector("strong")?.textContent).toBe("电脑控制");
    expect(rail[0]?.querySelector(".resource-split-rail-badge")?.textContent).toBe("内置");
    expect(rail[1]?.querySelector(".resource-split-rail-badge")?.textContent).toBe("停用");
    expect(rail[1]?.className).toContain("is-muted");
    // 整页左栏里不应再出现 /skill: 前缀（调用名只出现在右栏概览）
    expect(rail.map((item) => item.textContent ?? "").join(" ")).not.toContain("/skill:");
  });

  it("选中条目时按需读取，回执到达后渲染 SKILL.md 与附件清单", async () => {
    const send = await render();
    expect(send).toHaveBeenCalledWith({ type: "skill.inspect", id: "skill:computer" });

    await act(async () => {
      useDesktopStore.setState({ skillDetails: { [DETAIL.id]: DETAIL } });
    });

    // 标题条 = Skill 名称；概览里保留调用名
    expect(container.querySelector(".resource-split-detail-title strong")?.textContent).toBe("电脑控制");
    expect(container.querySelector(".skill-meta")?.textContent).toContain("/skill:电脑控制");

    // 预览吃掉了 frontmatter，正文照常渲染
    const preview = container.querySelector(".skill-content-body .rich-content");
    expect(preview?.textContent).toContain("先枚举窗口，再截图。");
    expect(preview?.textContent).not.toContain("description: 操作桌面上的其他应用窗口");

    // 附件清单：相对路径 + 大小
    const files = [...container.querySelectorAll(".skill-file-list li")];
    expect(files.map((item) => item.querySelector("code")?.textContent)).toEqual(["references/notes.md", "scripts/run.py"]);
    expect(files[1]?.querySelector("em")?.textContent).toBe("2.0 KB");
    expect(container.querySelector(".skill-files-card .resource-card-head small")?.textContent).toContain("2 个文件");
  });

  it("切到源码保留原文（含 frontmatter）", async () => {
    await render();
    await act(async () => {
      useDesktopStore.setState({ skillDetails: { [DETAIL.id]: DETAIL } });
    });

    const sourceButton = [...container.querySelectorAll(".skill-view-switch button")].find((button) => button.textContent === "源码");
    expect(sourceButton).toBeTruthy();
    await act(async () => {
      sourceButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const source = container.querySelector(".skill-source");
    expect(source?.textContent).toContain("---\nname: 电脑控制");
    expect(container.querySelector(".skill-content-body .rich-content")).toBeNull();
  });

  it("标题条上的开关仍然发 skill.toggle", async () => {
    const send = await render();
    const toggle = container.querySelector(".resource-switch input") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await act(async () => {
      toggle.click();
    });
    expect(send).toHaveBeenCalledWith({ type: "skill.toggle", id: "skill:computer", enabled: false });
  });

  it("读取失败时在内容卡里给出原因，不留静默空态", async () => {
    await render();
    await act(async () => {
      useDesktopStore.setState({
        skillDetails: { [DETAIL.id]: { id: DETAIL.id, filePath: "", content: "", files: [], error: "读取 SKILL.md 失败：ENOENT" } }
      });
    });
    expect(container.querySelector(".skill-error")?.textContent).toContain("读取 SKILL.md 失败");
  });

  it("点击「重载资源」清掉详情缓存，选中效应会重新读取", async () => {
    const send = await render();
    await act(async () => {
      useDesktopStore.setState({ skillDetails: { [DETAIL.id]: DETAIL } });
    });
    send.mockClear();

    const reload = container.querySelector('[data-control="resource-reload"]') as HTMLButtonElement;
    await act(async () => {
      reload.click();
    });

    expect(send).toHaveBeenCalledWith({ type: "resources.reload" });
    expect(useDesktopStore.getState().skillDetails).toEqual({});
    expect(send).toHaveBeenCalledWith({ type: "skill.inspect", id: "skill:computer" });
  });

  it("支持附件点击预览、质量提示展示、打开目录与复制自定义内置 Skill", async () => {
    const skillsWithDiagnostics: SkillSummary[] = [
      {
        ...SKILLS[0]!,
        slug: "computer-use",
        warnings: ["description 偏长（520 字）"],
        overrides: ["共享目录"]
      },
      { ...SKILLS[1]!, slug: "project-notes" }
    ];
    const send = await render(skillsWithDiagnostics);
    await act(async () => {
      useDesktopStore.setState({ skillDetails: { [DETAIL.id]: DETAIL } });
    });

    expect(container.querySelector(".skill-warnings")?.textContent).toContain("description 偏长");
    expect(container.querySelector(".skill-override-note")?.textContent).toContain("共享目录");

    // 点击附件行发 skill.inspect-file 并展示回推内容
    const fileButtons = [...container.querySelectorAll<HTMLButtonElement>(".skill-file-row")];
    await act(async () => {
      fileButtons[1]!.click();
    });
    expect(send).toHaveBeenCalledWith({ type: "skill.inspect-file", id: "skill:computer", path: "scripts/run.py" });

    await act(async () => {
      useDesktopStore.setState({
        skillFilePreviews: {
          "skill:computer:scripts/run.py": { id: "skill:computer", path: "scripts/run.py", content: "print('hello')\n" }
        }
      });
    });
    expect(container.querySelector(".skill-file-preview-body")?.textContent).toContain("print('hello')");

    // 打开目录与复制到全局自定义
    const revealBtn = [...container.querySelectorAll<HTMLButtonElement>(".skill-actions button")].find((b) => b.textContent?.includes("打开目录"))!;
    const forkBtn = [...container.querySelectorAll<HTMLButtonElement>(".skill-actions button")].find((b) => b.textContent?.includes("复制到全局自定义"))!;
    await act(async () => {
      revealBtn.click();
      forkBtn.click();
    });
    expect(send).toHaveBeenCalledWith({ type: "skill.reveal", id: "skill:computer" });
    expect(send).toHaveBeenCalledWith({ type: "skill.fork", id: "skill:computer" });
  });

  it("项目 Skill 支持二次确认删除，内置 Skill 不展示删除按钮", async () => {
    const send = await render();
    expect([...container.querySelectorAll(".skill-actions button")].some((b) => b.textContent?.includes("删除"))).toBe(false);

    // 切到项目 Skill
    const railItems = [...container.querySelectorAll<HTMLButtonElement>(".resource-split-rail-item")];
    await act(async () => {
      railItems[1]!.click();
    });
    const deleteTrigger = [...container.querySelectorAll<HTMLButtonElement>(".skill-actions button")].find((b) => b.textContent?.includes("删除"))!;
    await act(async () => {
      deleteTrigger.click();
    });
    const confirmBtn = [...container.querySelectorAll<HTMLButtonElement>(".skill-delete-confirm button")].find((b) => b.textContent?.includes("确认删除"))!;
    await act(async () => {
      confirmBtn.click();
    });
    expect(send).toHaveBeenCalledWith({ type: "skill.delete", id: "skill:notes" });
  });

  it("置顶「调用统计与健康度」可切到看板，展示高频/沉睡清单并支持左栏按热度排序与筛选", async () => {
    const skills: SkillSummary[] = [
      { ...SKILLS[0]!, slug: "computer-use", enabled: true },
      { ...SKILLS[1]!, slug: "project-notes", enabled: true, disableModelInvocation: false }
    ];
    const send = await render(skills);
    expect(send).toHaveBeenCalledWith({ type: "skill.usage.request", days: 30 });

    await act(async () => {
      useDesktopStore.setState({
        skillUsageLoading: false,
        skillUsage: {
          days: 30,
          totalCalls: 12,
          manualCalls: 4,
          autoCalls: 7,
          automationCalls: 1,
          enabledSkillCount: 2,
          activeSkillCount: 1,
          dormantSkillCount: 1,
          dormantPrefixChars: 128,
          totalPrefixChars: 280,
          items: [
            { slug: "computer-use", name: "电脑控制", skillId: "skill:computer", scope: "bundled", source: "随应用分发", installed: true, enabled: true, disableModelInvocation: false, prefixChars: 152, total: 12, manual: 4, auto: 7, automation: 1, allTimeTotal: 15, lastAt: Date.now() - 3600_000 },
            { slug: "project-notes", name: "project-notes", skillId: "skill:notes", scope: "project", source: "当前项目", installed: true, enabled: true, disableModelInvocation: false, prefixChars: 128, total: 0, manual: 0, auto: 0, automation: 0, allTimeTotal: 0 }
          ],
          byDay: [{ date: "2026-12-03", total: 12, manual: 4, auto: 7, automation: 1 }],
          eventCount: 15,
          backfilled: true,
          generatedAt: Date.now()
        }
      });
    });

    // 单条详情内嵌统计条
    expect(container.querySelector(".skill-usage-strip")?.textContent).toContain("近 30 天 12 次");

    // 点击左栏置顶总览按钮切换至统计看板
    const navBtn = container.querySelector<HTMLButtonElement>(".skill-usage-nav-item")!;
    await act(async () => {
      navBtn.click();
    });
    expect(container.querySelector(".skill-usage-board")).not.toBeNull();
    expect(container.querySelector(".skill-usage-kpis")?.textContent).toContain("12");
    expect(container.querySelector(".skill-usage-dormant-list")?.textContent).toContain("project-notes");

    // 在沉睡清单里直接点「停用」发 skill.toggle
    const disableBtn = [...container.querySelectorAll<HTMLButtonElement>(".skill-usage-dormant-actions button")].find((b) => b.textContent?.includes("停用"))!;
    await act(async () => {
      disableBtn.click();
    });
    expect(send).toHaveBeenCalledWith({ type: "skill.toggle", id: "skill:notes", enabled: false });

    // 左栏筛选「沉睡(0次)」只留 project-notes
    const filterSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Skill 活跃筛选"]')!;
    await act(async () => {
      filterSelect.value = "dormant";
      filterSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const railNames = [...container.querySelectorAll(".resource-split-rail-item strong")].map((el) => el.textContent);
    expect(railNames).toEqual(["project-notes"]);
  });

  it("优先展示 resources.allSkills 并为跨工作区项目 Skill 标注来源项目名", async () => {
    const send = vi.fn(async (_command: RuntimeCommand) => undefined);
    vi.stubGlobal("window", { ...globalThis.window, matchMedia: vi.fn().mockReturnValue({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), piDesktop: { send } });
    useDesktopStore.setState((state) => ({ snapshot: { ...state.snapshot, workspace: "C:/Users/demo/.pi/personal" } }));
    const remoteProjectSkill: SkillSummary = {
      id: "skill:ca-release",
      slug: "ca-release",
      name: "CA 发版",
      description: "ChatAnyTime 标准发版流程",
      source: "当前项目",
      scope: "project",
      workspacePath: "D:/Utools插件/PiDesktop",
      filePath: "D:/Utools插件/PiDesktop/.pidesktop-skills/ca-release/SKILL.md",
      defaultEnabled: true,
      enabled: true,
      toggleable: true,
      disableModelInvocation: false
    };
    const resources = {
      mcpServers: [],
      skills: [SKILLS[0]!],
      allSkills: [SKILLS[0]!, remoteProjectSkill],
      commands: [],
      diagnostics: []
    } as unknown as ResourceCatalog;

    await act(async () => {
      root.render(<SkillSettings resources={resources} />);
    });

    const rail = [...container.querySelectorAll<HTMLButtonElement>(".resource-split-rail-item")];
    expect(rail).toHaveLength(2);
    expect(rail[1]?.querySelector("strong")?.textContent).toBe("CA 发版");
    expect(rail[1]?.querySelector(".resource-split-rail-badge")?.textContent).toBe("项目 · PiDesktop");

    await act(async () => {
      rail[1]?.click();
    });
    expect(send).toHaveBeenCalledWith({ type: "skill.inspect", id: "skill:ca-release" });
    expect(container.querySelector(".skill-meta")?.textContent).toContain("项目 · PiDesktop");
  });

  it("SkillsCenterSettings 支持方案 B 四分段：隐藏左栏重复统计入口，健康度全宽展示且点击 Skill 跳回详情", async () => {
    const send = vi.fn(async () => undefined);
    (window as unknown as { piDesktop: { send: typeof send } }).piDesktop = { send };
    const resources = {
      mcpServers: [],
      skills: SKILLS,
      allSkills: SKILLS,
      commands: [],
      diagnostics: []
    } as unknown as ResourceCatalog;

    let currentSegment: "installed" | "health" | "public" | "intranet" = "installed";
    const rerender = async (next: typeof currentSegment): Promise<void> => {
      currentSegment = next;
      await act(async () => {
        root.render(<SkillsCenterSettings resources={resources} segment={currentSegment} onSegmentChange={(seg) => void rerender(seg)} />);
      });
    };

    useDesktopStore.setState({
      skillUsageLoading: false,
      skillUsage: {
        days: 30,
        totalCalls: 5,
        manualCalls: 2,
        autoCalls: 3,
        automationCalls: 0,
        enabledSkillCount: 2,
        activeSkillCount: 1,
        dormantSkillCount: 1,
        dormantPrefixChars: 120,
        totalPrefixChars: 240,
        eventCount: 5,
        backfilled: false,
        generatedAt: Date.now(),
        byDay: [],
        items: [
          {
            slug: "computer-use",
            name: "电脑控制",
            skillId: "skill:computer",
            installed: true,
            enabled: true,
            disableModelInvocation: false,
            scope: "bundled",
            prefixChars: 120,
            total: 5,
            allTimeTotal: 5,
            manual: 2,
            auto: 3,
            automation: 0,
            lastAt: Date.now()
          }
        ]
      }
    });

    await rerender("installed");
    const tabs = [...container.querySelectorAll<HTMLButtonElement>(".settings-subtab")];
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      expect.stringContaining("已安装"),
      expect.stringContaining("统计与健康度"),
      "公开商店",
      "内网商店"
    ]);
    // 方案 B 下左栏不再重复渲染「调用统计与健康度」按钮
    expect(container.querySelector(".skill-usage-nav-item")).toBeNull();

    await act(async () => { tabs[1]!.click(); });
    expect(currentSegment).toBe("health");
    expect(container.querySelector(".skill-health-full-page")).not.toBeNull();

    const skillLink = container.querySelector<HTMLButtonElement>(".skill-usage-link")!;
    await act(async () => { skillLink.click(); });
    expect(currentSegment).toBe("installed");
    expect(container.querySelector(".resource-split-layout")).not.toBeNull();
  });
});
