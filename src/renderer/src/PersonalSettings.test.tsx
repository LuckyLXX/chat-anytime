// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DesktopSettings, ImChannelConfig, PersonalModeSettings } from "../../shared/protocol";
import { PersonalSettings } from "./PersonalSettings";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const FEISHU: ImChannelConfig = {
  id: "feishu",
  kind: "feishu",
  enabled: true,
  label: "主飞书",
  appId: "cli_main",
  allowFrom: ["ou_owner"],
  accessMode: "workspace"
};

let container: HTMLDivElement;
let root: Root;
const sent: Array<Record<string, unknown>> = [];

function makeSettings(personal: PersonalModeSettings, channels: ImChannelConfig[] = [FEISHU]): DesktopSettings {
  return {
    version: 2,
    thinkingLevel: "medium",
    accessMode: "workspace",
    providers: [],
    agents: [],
    currentAgentId: "default",
    appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], motion: true, showThinking: true, showGalleryWall: true },
    im: { enabled: true, channels },
    personal
  };
}

function render(settings: DesktopSettings): void {
  act(() => {
    root.render(
      <PersonalSettings
        settings={settings}
        models={[]}
        providers={[]}
        onOpenImSettings={() => undefined}
      />
    );
  });
}

function controlByLabel(name: string): HTMLSelectElement | HTMLInputElement | undefined {
  return Array.from(container.querySelectorAll<HTMLSelectElement | HTMLInputElement>("select, input")).find(
    (element) => element.closest("label")?.textContent?.includes(name)
  );
}

function buttonByText(text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes(text));
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found;
}

function switchTab(label: string): void {
  const tab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    .find((btn) => btn.textContent?.includes(label));
  if (!tab) throw new Error(`找不到分段标签：${label}`);
  act(() => tab.click());
}

function saveButton(): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(".personal-settings-bar-actions .primary-button");
  if (!found) throw new Error("找不到保存按钮");
  return found;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  sent.length = 0;
  (window as unknown as { piDesktop: { send: (command: unknown) => Promise<void>; chooseWorkspace: () => Promise<string | undefined> } }).piDesktop = {
    send: (command) => {
      sent.push(command as Record<string, unknown>);
      return Promise.resolve();
    },
    chooseWorkspace: async () => undefined
  };
  useDesktopStore.setState({
    imStatus: undefined,
    personalIntel: undefined,
    personalRules: undefined,
    snapshot: { ...useDesktopStore.getState().snapshot, recentWorkspaces: [] }
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useDesktopStore.setState({
    imStatus: undefined,
    personalIntel: undefined,
    personalRules: undefined,
    snapshot: { ...useDesktopStore.getState().snapshot, recentWorkspaces: [] }
  });
});

describe("PersonalSettings · 4 分段轻量布局与设置闭环", () => {
  it("关闭外部通道时显示「通道已关闭」，主通道下拉禁用但保留上次值", () => {
    render(makeSettings({ enabled: true, channelEnabled: false, primaryChannelId: "feishu", workerAccessMode: "workspace" }));

    expect(container.textContent).toContain("通道已关闭");
    expect(container.textContent).toContain("仅桌面端运行");
    expect(container.textContent).not.toContain("未配置 IM 通道");

    const select = controlByLabel("主入口通道") as HTMLSelectElement | undefined;
    expect(select).toBeDefined();
    expect(select!.disabled).toBe(true);
    expect(select!.value).toBe("feishu");

    const toggle = container.querySelector<HTMLInputElement>(".personal-channel-switch input");
    expect(toggle?.checked).toBe(false);
    expect(container.querySelector(".personal-settings-error")).toBeNull();
  });

  it("关闭通道后无 IM 通道也能直接保存，并把 channelEnabled=false 落盘", async () => {
    render(makeSettings({ enabled: true, channelEnabled: false }, []));

    expect(container.querySelector(".personal-settings-error")).toBeNull();
    await act(async () => {
      buttonByText("保存配置").click();
    });

    const saved = sent.find((command) => command.type === "personal.save");
    expect(saved).toBeDefined();
    const settings = (saved as { settings: PersonalModeSettings }).settings;
    expect(settings.channelEnabled).toBe(false);
    expect(settings.enabled).toBe(true);
    expect(settings.primaryChannelId).toBeUndefined();
  });

  it("切换外部通道开关并保存：关闭保留上次主通道，重开省略 channelEnabled", async () => {
    render(makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" }));

    const toggle = container.querySelector<HTMLInputElement>(".personal-channel-switch input")!;
    expect(toggle.checked).toBe(true);
    act(() => toggle.click());
    expect(container.textContent).toContain("通道已关闭");
    expect((controlByLabel("主入口通道") as HTMLSelectElement).disabled).toBe(true);

    await act(async () => {
      saveButton().click();
    });
    const closedSave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(closedSave.settings.channelEnabled).toBe(false);
    expect(closedSave.settings.primaryChannelId).toBe("feishu");

    act(() => toggle.click());
    expect(container.textContent).toContain("已启用对外通道");
    await act(async () => {
      saveButton().click();
    });
    const reopenedSave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(reopenedSave.settings.channelEnabled).toBeUndefined();
    expect(reopenedSave.settings.primaryChannelId).toBe("feishu");
  });

  it("「节律与汇报」分段：可切换多任务回报策略与播报间隔，且默认全关低打扰主动提醒", async () => {
    render(makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" }));
    switchTab("节律与汇报");

    const callbackSelect = container.querySelector<HTMLSelectElement>('select[aria-label="多任务后台回报方式"]')!;
    expect(callbackSelect.value).toBe("digest");
    const intervalSelect = container.querySelector<HTMLSelectElement>('select[aria-label="阶段播报间隔"]')!;
    expect(intervalSelect.value).toBe("180");

    act(() => {
      intervalSelect.value = "300";
      intervalSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      saveButton().click();
    });
    const digestSave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(digestSave.settings.callbackPolicy).toBeUndefined();
    expect(digestSave.settings.callbackDigestIntervalSeconds).toBe(300);

    act(() => {
      callbackSelect.value = "batch-only";
      callbackSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector('select[aria-label="阶段播报间隔"]')).toBeNull();
    await act(async () => {
      saveButton().click();
    });
    const batchOnlySave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(batchOnlySave.settings.callbackPolicy).toBe("batch-only");
    expect(batchOnlySave.settings.callbackDigestIntervalSeconds).toBeUndefined();

    // 低打扰提醒默认全关，勾选后一并落盘
    const morningToggle = controlByLabel("每日早间简报") as HTMLInputElement;
    const todoToggle = controlByLabel("个人待办到期提前提醒") as HTMLInputElement;
    const quietToggle = controlByLabel("免打扰时段 Quiet Hours") as HTMLInputElement;
    expect(morningToggle.checked).toBe(false);
    expect(todoToggle.checked).toBe(false);
    expect(quietToggle.checked).toBe(false);

    act(() => {
      morningToggle.click();
      todoToggle.click();
      quietToggle.click();
    });
    await act(async () => {
      saveButton().click();
    });
    const rhythmSave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(rhythmSave.settings.proactiveRhythm).toEqual({
      morningBriefingEnabled: true,
      morningBriefingTime: "09:00",
      todoReminderEnabled: true,
      todoReminderLeadMinutes: 15,
      quietHoursEnabled: true,
      quietHoursStart: "22:30",
      quietHoursEnd: "08:00"
    });
  });

  it("「助手与项目」分段：挂载路由默认单行折叠，已学习派单偏好支持固定为路由与重置", async () => {
    const settings = makeSettings({
      enabled: true,
      primaryChannelId: "feishu",
      workerAccessMode: "workspace",
      routes: [{ id: "r1", name: "CA", aliases: ["插件"], workspace: "D:/Projects/ca", agentId: "coder" }]
    });
    settings.agents = [
      {
        id: "coder",
        name: "代码助手",
        description: "负责代码",
        systemPrompt: "",
        defaultThinkingLevel: "medium",
        divMode: "off",
        tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
      }
    ];
    useDesktopStore.setState({
      personalIntel: [
        {
          workspace: "D:/Projects/pay-svc",
          name: "pay-svc",
          exists: true,
          summary: "Node｜支付微服务",
          topAgents: [
            { id: "coder", name: "代码助手", uses: 12, rate: 0.92 },
            { id: "qa", name: "测试助手", uses: 2, warn: "handback" }
          ],
          notes: ["「前端页面不在此仓」"],
          activity: 14
        }
      ]
    });
    render(settings);
    switchTab("助手与项目");

    // 已有路由默认收起为单行摘要，不展开完整表单
    expect(container.querySelector(".personal-route-summary")?.textContent).toContain("CA");
    expect(container.querySelector(".personal-route-details")).toBeNull();
    // 点击摘要可展开编辑
    act(() => container.querySelector<HTMLButtonElement>(".personal-route-summary-main")!.click());
    expect(container.querySelector(".personal-route-details")).not.toBeNull();

    // 已学习的派单偏好默认折叠 -> 展开拉取 -> 固定为路由 -> 重置
    expect(sent.some((cmd) => cmd.type === "personal.intel.get")).toBe(false);
    const toggleBtn = container.querySelector<HTMLButtonElement>(".personal-intel-toggle")!;
    await act(async () => {
      toggleBtn.click();
    });
    expect(sent).toContainEqual({ type: "personal.intel.get" });
    expect(container.textContent).toContain("代码助手 · 12次 · 成功92%");

    act(() => buttonByText("固定为项目路由").click());
    await act(async () => {
      saveButton().click();
    });
    const saved = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(saved.settings.routes).toHaveLength(2);
    expect(saved.settings.routes![1]).toMatchObject({
      name: "pay-svc",
      workspace: "D:/Projects/pay-svc",
      agentId: "coder"
    });

    await act(async () => {
      buttonByText("重置学习数据").click();
    });
    expect(sent).toContainEqual({ type: "personal.intel.reset" });
  });

  it("「基础」分段：开机托盘自启、多通道并行与一键设置个人主目录 Home 均可跨分段保持草稿并保存", async () => {
    useDesktopStore.setState({
      snapshot: {
        ...useDesktopStore.getState().snapshot,
        recentWorkspaces: [{ path: "D:/Work/日常工作区", openedAt: 1 }]
      }
    });
    render(makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" }));

    const autoStart = controlByLabel("开机静默启动到托盘") as HTMLInputElement;
    const multi = controlByLabel("多 IM 通道并行在线") as HTMLInputElement;
    expect(autoStart.checked).toBe(false);
    expect(multi.checked).toBe(false);
    act(() => {
      autoStart.click();
      multi.click();
    });

    const quickHome = Array.from(container.querySelectorAll<HTMLButtonElement>(".personal-route-quick-chip"))
      .find((btn) => btn.textContent?.includes("日常工作区"))!;
    act(() => quickHome.click());
    expect(container.querySelector<HTMLInputElement>('input[aria-label="个人日常主目录"]')?.value).toBe("D:/Work/日常工作区");

    // 切到别的分段再保存，草稿不丢失
    switchTab("安全与权限");
    await act(async () => {
      saveButton().click();
    });
    const saved = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(saved.settings.autoStartHidden).toBe(true);
    expect(saved.settings.multiChannelEnabled).toBe(true);
    expect(saved.settings.homeWorkspace).toBe("D:/Work/日常工作区");
  });

  it("「安全与权限」分段：切入即自动拉取已习得放行规则并直接展示撤销入口", async () => {
    useDesktopStore.setState({
      personalRules: [
        {
          id: "prule-1",
          workspaceKey: "d:/projects/pay-svc",
          workspaceLabel: "pay-svc",
          toolName: "bash",
          commandPrefix: "npm test",
          risk: "command",
          createdAt: 1000
        }
      ]
    });
    render(makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" }));
    expect(sent.some((cmd) => cmd.type === "personal.rules.get")).toBe(false);

    await act(async () => {
      switchTab("安全与权限");
      await Promise.resolve();
    });
    expect(sent).toContainEqual({ type: "personal.rules.get" });
    expect(container.textContent).toContain("pay-svc");
    expect(container.textContent).toContain("bash · npm test");

    const revokeBtn = Array.from(container.querySelectorAll<HTMLButtonElement>(".personal-intel-list button"))
      .find((btn) => btn.textContent?.trim() === "撤销")!;
    await act(async () => {
      revokeBtn.click();
    });
    expect(sent).toContainEqual({ type: "personal.rules.revoke", id: "prule-1" });
  });

  it("「安全与权限」深度自治项展示实时生效态、可读目录、可测试按钮与执行回执", async () => {
    useDesktopStore.setState({
      personalAutonomy: {
        quickReadActive: true,
        quickReadRoots: ["D:/Work/日常工作区"],
        lastFlush: { at: 1_700_000_000_000, savedCount: 1, candidateCount: 1, titles: ["周报用要点列表"], source: "manual" },
        lastDream: { at: 1_700_000_000_000, scanned: 12, archivedCount: 2, source: "manual" },
        canUndoDream: true,
        undoableCount: 2,
        lastActionNotice: { at: 1_700_000_000_000, ok: true, text: "扫描 12 条活跃记忆，已可逆归档 2 条高度重复项" }
      }
    });
    render(makeSettings({
      enabled: true,
      primaryChannelId: "feishu",
      workerAccessMode: "workspace",
      autonomy: {
        preCompactionFlushEnabled: true,
        idleMemoryDreamEnabled: true,
        foregroundQuickReadEnabled: true
      }
    }));

    await act(async () => {
      switchTab("安全与权限");
      await Promise.resolve();
    });

    expect(sent).toContainEqual({ type: "personal.autonomy.get" });
    expect(container.textContent).toContain("工具已激活");
    expect(container.textContent).toContain("D:/Work/日常工作区");
    expect(container.textContent).toContain("扫描 12 条活跃记忆，已可逆归档 2 条高度重复项");
    expect(container.textContent).toContain("撤销上次归档（2）");

    await act(async () => {
      buttonByText("立即从当前主线刷盘").click();
      buttonByText("立即扫描去重").click();
      buttonByText("撤销上次归档（2）").click();
    });
    expect(sent).toContainEqual({ type: "personal.flush.run" });
    expect(sent).toContainEqual({ type: "personal.dream.run" });
    expect(sent).toContainEqual({ type: "personal.dream.undo" });
  });
});
