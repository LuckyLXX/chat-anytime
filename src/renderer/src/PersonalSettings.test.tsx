// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DesktopSettings, ImChannelConfig, PersonalModeSettings } from "../../shared/protocol";
import { PersonalSettings } from "./PersonalSettings";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 个人总控「对外单一 Bot 入口」的关闭态（2026-11-30 用户要求可关闭通道）：
 * 1) 关闭后页面显示「通道已关闭」，不出现「尚未配置外部 IM 通道」这种待办提示；
 * 2) 关闭后不触发必填校验（没有任何 IM 通道也能直接保存）；
 * 3) 保存时把 channelEnabled=false 落盘，且保留上次填写的主通道（重新启用恢复）；
 * 4) 重新勾选后保存不再带 channelEnabled 字段（缺省即启用，旧配置行为不变）。
 */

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

/** 按标签文案找表单控件（主入口通道那一组）。 */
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

/** 页头主按钮（文案会在「保存中… / 已保存 / 保存配置」之间切换，按类名定位）。 */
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

describe("PersonalSettings · 对外通道关闭态", () => {
  it("关闭时显示「通道已关闭」而不是空白/待配置，主通道下拉禁用但保留上次值", () => {
    render(makeSettings({ enabled: true, channelEnabled: false, primaryChannelId: "feishu", workerAccessMode: "workspace" }));

    expect(container.textContent).toContain("通道已关闭");
    expect(container.textContent).toContain("仅桌面端运行");
    expect(container.textContent).not.toContain("尚未配置外部 IM 通道");

    const select = controlByLabel("主入口通道") as HTMLSelectElement | undefined;
    expect(select).toBeDefined();
    expect(select!.disabled).toBe(true);
    expect(select!.value).toBe("feishu");

    const toggle = container.querySelector<HTMLInputElement>(".personal-channel-switch input");
    expect(toggle?.checked).toBe(false);
    expect(container.querySelector(".personal-settings-error")).toBeNull();
  });

  it("关闭后不触发必填校验：没有任何 IM 通道也能直接保存，并把关闭态落盘", async () => {
    render(makeSettings({ enabled: true, channelEnabled: false }, []));

    expect(container.querySelector(".personal-settings-error")).toBeNull();
    await act(async () => {
      buttonByText("保存配置").click();
    });

    expect(container.querySelector(".personal-settings-error")).toBeNull();    const saved = sent.find((command) => command.type === "personal.save");
    expect(saved).toBeDefined();
    const settings = (saved as { settings: PersonalModeSettings }).settings;
    expect(settings.channelEnabled).toBe(false);
    expect(settings.enabled).toBe(true);
    expect(settings.primaryChannelId).toBeUndefined();
  });

  it("取消勾选后保存：channelEnabled=false 且保留上次填写的主通道；重新勾选再保存则不带该字段", async () => {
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
    expect(closedSave.type).toBe("personal.save");
    expect(closedSave.settings.channelEnabled).toBe(false);
    // 关掉通道不清空上次选择：重新启用时原样恢复。
    expect(closedSave.settings.primaryChannelId).toBe("feishu");

    act(() => toggle.click());
    expect(container.textContent).toContain("已启用对外通道");
    expect((controlByLabel("主入口通道") as HTMLSelectElement).disabled).toBe(false);
    expect((controlByLabel("主入口通道") as HTMLSelectElement).value).toBe("feishu");

    await act(async () => {
      saveButton().click();
    });
    const reopenedSave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(reopenedSave.type).toBe("personal.save");
    expect(reopenedSave.settings.channelEnabled).toBeUndefined();
    expect(reopenedSave.settings.primaryChannelId).toBe("feishu");
  });

  it("多任务后台回报方式开关：默认阶段播报+汇总，可切仅全部完成/逐条即时并保存播报间隔", async () => {
    render(makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" }));

    const digestRadio = buttonByText("阶段播报 + 全部完成汇总（推荐）");
    expect(digestRadio.getAttribute("aria-checked")).toBe("true");
    const intervalSelect = container.querySelector<HTMLSelectElement>('select[aria-label="阶段播报间隔"]')!;
    expect(intervalSelect).not.toBeNull();
    expect(intervalSelect.value).toBe("180");

    // 调整播报间隔为 5 分钟（300s）并保存。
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

    // 切换到「仅全部完成后统一汇总」：隐藏间隔下拉，保存 callbackPolicy="batch-only"。
    act(() => buttonByText("仅全部完成后统一汇总").click());
    expect(container.querySelector('select[aria-label="阶段播报间隔"]')).toBeNull();
    await act(async () => {
      saveButton().click();
    });
    const batchOnlySave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(batchOnlySave.settings.callbackPolicy).toBe("batch-only");
    expect(batchOnlySave.settings.callbackDigestIntervalSeconds).toBeUndefined();

    // 切换到「逐条即时汇报」：保存 callbackPolicy="immediate"。
    act(() => buttonByText("逐条即时汇报").click());
    await act(async () => {
      saveButton().click();
    });
    const immediateSave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(immediateSave.settings.callbackPolicy).toBe("immediate");
  });

  it("已学习的派单偏好：默认折叠，展开拉取并支持固定为项目路由与重置学习数据", async () => {
    const settings = makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" });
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

    // 默认折叠：未发送 personal.intel.get，也不渲染列表项
    expect(sent.some((cmd) => cmd.type === "personal.intel.get")).toBe(false);
    expect(container.querySelector(".personal-intel-list")).toBeNull();

    // 点击展开 -> 发送 personal.intel.get 并展示只读列表
    const toggleBtn = container.querySelector<HTMLButtonElement>(".personal-intel-toggle")!;
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      toggleBtn.click();
    });
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
    expect(sent).toContainEqual({ type: "personal.intel.get" });
    expect(container.textContent).toContain("Node｜支付微服务");
    expect(container.textContent).toContain("代码助手 · 12次 · 成功92%");
    expect(container.textContent).toContain("测试助手 · 2次 · ⚠近期退单");
    expect(container.textContent).toContain("「前端页面不在此仓」");

    // 点击「固定为项目路由」-> 预填到项目路由表（含名称、路径与 Top1 助手），保存后走 personal.save
    const pinBtn = buttonByText("固定为项目路由");
    act(() => pinBtn.click());
    expect(container.textContent).toContain("已将「pay-svc」预填到上方项目路由表");
    await act(async () => {
      saveButton().click();
    });
    const saved = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(saved.type).toBe("personal.save");
    expect(saved.settings.routes).toHaveLength(1);
    expect(saved.settings.routes![0]).toMatchObject({
      name: "pay-svc",
      workspace: "D:/Projects/pay-svc",
      agentId: "coder"
    });

    // 点击「重置学习数据」-> 发送 personal.intel.reset
    await act(async () => {
      buttonByText("重置学习数据").click();
    });
    expect(sent).toContainEqual({ type: "personal.intel.reset" });
  });

  it("开机静默启动到托盘默认关闭，勾选后通过 personal.save 落盘 autoStartHidden=true", async () => {
    render(makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" }));
    const checkbox = controlByLabel("开机静默启动到托盘") as HTMLInputElement | undefined;
    expect(checkbox).toBeDefined();
    expect(checkbox!.checked).toBe(false);

    act(() => checkbox!.click());
    expect(checkbox!.checked).toBe(true);
    await act(async () => {
      saveButton().click();
    });
    const enabledSave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(enabledSave.type).toBe("personal.save");
    expect(enabledSave.settings.autoStartHidden).toBe(true);

    act(() => checkbox!.click());
    expect(checkbox!.checked).toBe(false);
    await act(async () => {
      saveButton().click();
    });
    const disabledSave = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(disabledSave.settings.autoStartHidden).toBeUndefined();
  });

  it("P1.5: 已习得的放行规则默认折叠，展开拉取并支持单条撤销与清空", async () => {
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

    const toggle = container.querySelector<HTMLButtonElement>(".personal-rules-toggle")!;
    await act(async () => {
      toggle.click();
    });
    expect(sent).toContainEqual({ type: "personal.rules.get" });
    expect(container.textContent).toContain("pay-svc");
    expect(container.textContent).toContain("bash · npm test");

    const revokeBtn = Array.from(container.querySelectorAll<HTMLButtonElement>(".personal-intel-list button"))
      .find((btn) => btn.textContent?.trim() === "撤销");
    expect(revokeBtn).toBeDefined();
    await act(async () => {
      revokeBtn!.click();
    });
    expect(sent).toContainEqual({ type: "personal.rules.revoke", id: "prule-1" });
  });

  it("P2.4: 主动节律与多通道并行默认关闭，勾选后随 personal.save 落盘", async () => {
    render(makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" }));

    const multiToggle = controlByLabel("多 IM 通道并行在线") as HTMLInputElement | undefined;
    const morningToggle = controlByLabel("每日早间简报") as HTMLInputElement | undefined;
    const todoToggle = controlByLabel("个人待办到期提前提醒") as HTMLInputElement | undefined;
    const quietToggle = controlByLabel("免打扰时段 Quiet Hours") as HTMLInputElement | undefined;
    expect(multiToggle?.checked).toBe(false);
    expect(morningToggle?.checked).toBe(false);
    expect(todoToggle?.checked).toBe(false);
    expect(quietToggle?.checked).toBe(false);

    act(() => {
      multiToggle!.click();
      morningToggle!.click();
      todoToggle!.click();
      quietToggle!.click();
    });
    await act(async () => {
      saveButton().click();
    });
    const saved = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(saved.type).toBe("personal.save");
    expect(saved.settings.multiChannelEnabled).toBe(true);
    expect(saved.settings.proactiveRhythm).toEqual({
      morningBriefingEnabled: true,
      morningBriefingTime: "09:00",
      todoReminderEnabled: true,
      todoReminderLeadMinutes: 15,
      quietHoursEnabled: true,
      quietHoursStart: "22:30",
      quietHoursEnd: "08:00"
    });
  });

  it("Home + Mounts: 支持将最近工作区一键设为个人主目录 Home 并随 personal.save 落盘", async () => {
    useDesktopStore.setState({
      snapshot: {
        ...useDesktopStore.getState().snapshot,
        recentWorkspaces: [{ path: "D:/Work/日常工作区", openedAt: 1 }]
      }
    });
    render(makeSettings({ enabled: true, primaryChannelId: "feishu", workerAccessMode: "workspace" }));

    const quickBtn = Array.from(container.querySelectorAll<HTMLButtonElement>(".personal-route-quick-chip"))
      .find((btn) => btn.textContent?.includes("日常工作区"));
    expect(quickBtn).toBeDefined();
    act(() => quickBtn!.click());

    const input = container.querySelector<HTMLInputElement>('input[aria-label="个人日常主目录"]');
    expect(input?.value).toBe("D:/Work/日常工作区");

    await act(async () => {
      saveButton().click();
    });
    const saved = sent.at(-1) as { type: string; settings: PersonalModeSettings };
    expect(saved.type).toBe("personal.save");
    expect(saved.settings.homeWorkspace).toBe("D:/Work/日常工作区");
  });
});
