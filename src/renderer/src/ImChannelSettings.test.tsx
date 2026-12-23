// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopSettings, ImChannelConfig, RuntimeCommand } from "../../shared/protocol";
import { ImChannelSettings, parseAllowFromInput } from "./ImChannelSettings";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * 设置页「消息通道」的回归网。
 *
 * 钉住四类静默失效：保存载荷里混进明文 secret（会写进 settings.json）、白名单
 * 逗号/换行没解析（保存成一条垃圾 open_id）、测试连接命令没带草稿值（用户改了
 * App ID 却测的是旧配置）、状态徽标不跟 imStatus（连上了仍显示未连接）。
 */

/** 最小可用设置（只填本页会读的字段；其它字段用类型占位）。 */
function baseSettings(): DesktopSettings {
  return {
    version: 2,
    thinkingLevel: "medium",
    accessMode: "ask",
    providers: [],
    agents: [],
    currentAgentId: "default",
    appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], motion: true, showThinking: true, showGalleryWall: true }
  };
}

const FEISHU: ImChannelConfig = {
  id: "feishu",
  kind: "feishu",
  enabled: true,
  appId: "cli_saved",
  appSecretConfigured: true,
  allowFrom: ["ou_owner"],
  accessMode: "workspace",
  approvalTimeoutMs: 600_000
};

let container: HTMLDivElement;
let root: Root;
let sent: RuntimeCommand[];

function seed(overrides: { im?: DesktopSettings["im"]; imStatus?: unknown; imTest?: unknown; agents?: DesktopSettings["agents"] } = {}): void {
  const settings: DesktopSettings = {
    ...baseSettings(),
    agents: overrides.agents ?? [],
    ...(overrides.im !== undefined ? { im: overrides.im } : {})
  };
  useDesktopStore.setState({
    settings,
    imStatus: overrides.imStatus as never,
    imTest: overrides.imTest as never,
    snapshot: { ...useDesktopStore.getState().snapshot, workspace: "D:/ws" }
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  sent = [];
  vi.stubGlobal("piDesktop", {
    send: async (command: RuntimeCommand) => { sent.push(command); }
  });
  seed({ im: { enabled: true, channels: [FEISHU] } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(): void {
  act(() => root.render(<ImChannelSettings />));
}

function input(control: string): HTMLInputElement {
  const element = container.querySelector(`[data-control="${control}"]`);
  if (!element) throw new Error(`找不到控件 ${control}`);
  return element as HTMLInputElement;
}

/** 模拟主进程回执（im.save-result）：面板只认这条来显示「已保存」。 */
function ackSave(result: { ok: boolean; channel?: ImChannelConfig; enabled?: boolean; error?: string } = { ok: true }): void {
  const save = [...sent].reverse().find((command) => command.type === "im.channel.save");
  if (!save || save.type !== "im.channel.save") throw new Error("还没有发出 im.channel.save");
  act(() => {
    useDesktopStore.getState().handleRuntimeMessage({
      type: "im.save-result",
      requestId: save.requestId,
      ok: result.ok,
      ...(result.channel ? { channel: result.channel } : {}),
      ...(result.enabled !== undefined ? { enabled: result.enabled } : {}),
      ...(result.error ? { error: result.error } : {})
    });
  });
}

function change(element: HTMLElement, value: string): void {
  act(() => {
    const descriptor = Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value");
    descriptor?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("parseAllowFromInput", () => {
  it("splits on commas/newlines/semicolons, trims and de-duplicates", () => {
    expect(parseAllowFromInput("ou_a, ou_b\nou_c；ou_a\n\n ou_d ")).toEqual(["ou_a", "ou_b", "ou_c", "ou_d"]);
    expect(parseAllowFromInput("   ")).toEqual([]);
  });
});

describe("ImChannelSettings", () => {
  it("renders the saved channel into the form and exposes the theme hooks", () => {
    render();
    expect(container.querySelector('[data-pane="im-channel-settings"]')).toBeTruthy();
    expect(input("im-feishu-appid").value).toBe("cli_saved");
    expect(input("im-channel-enable").checked).toBe(true);
    expect(input("im-feishu-enabled").checked).toBe(true);
    expect((container.querySelector('[data-control="im-feishu-allowfrom"]') as HTMLTextAreaElement).value).toContain("ou_owner");
    expect((container.querySelector('[data-control="im-feishu-access"]') as HTMLSelectElement).value).toBe("workspace");
  });

  it("saves the channel without the plaintext secret and parses the allowlist", () => {
    render();
    change(container.querySelector('[data-control="im-feishu-allowfrom"]') as HTMLTextAreaElement, "ou_a\nou_b, ou_a");
    change(input("im-feishu-secret"), "s3cret");
    act(() => input("im-feishu-save").click());
    const save = sent.find((command) => command.type === "im.channel.save");
    expect(save).toBeTruthy();
    if (save?.type !== "im.channel.save") throw new Error("not a save command");
    expect(save.appSecret).toBe("s3cret");
    expect(save.enabled).toBe(true);
    expect(save.channel.allowFrom).toEqual(["ou_a", "ou_b"]);
    expect(save.channel).not.toHaveProperty("appSecret");
    expect(save.channel.appSecretConfigured).toBe(true);
    expect(save.channel.id).toBe("feishu");
    expect(save.channel.kind).toBe("feishu");
    // 保存后输入框清空（明文不在渲染端驻留）。
    expect(input("im-feishu-secret").value).toBe("");

    // 回执之前不能出现「已保存」（旧实现靠 300ms 计时器假装成功）。
    expect(container.querySelector(".im-channel-saved")).toBeNull();
    ackSave({ ok: true, channel: { ...save.channel, appSecretConfigured: true }, enabled: true });
    expect(container.querySelector(".im-channel-saved")).toBeTruthy();
    // 认证状态由回执里的权威配置回填：密钥输入框的占位提示恢复「已保存」。
    expect((container.querySelector('[data-control="im-feishu-secret"]') as HTMLInputElement).placeholder).toContain("已保存");
    expect(container.querySelector(".im-channel-save-error")).toBeNull();
  });

  it("shows the main process error instead of claiming success", () => {
    render();
    act(() => input("im-feishu-save").click());
    ackSave({ ok: false, error: "系统加密存储不可用，App Secret 未保存（重启后需要重新填写）" });
    expect(container.querySelector(".im-channel-saved")).toBeNull();
    expect(container.querySelector(".im-channel-save-error")?.textContent).toContain("App Secret 未保存");
  });

  it("asks for the current status on mount (badge may be stale after a renderer reload)", () => {
    render();
    expect(sent.some((command) => command.type === "im.status")).toBe(true);
  });

  it("warns when the saved allowlist is empty (the bot would refuse every message)", () => {
    seed({ im: { enabled: true, channels: [{ ...FEISHU, allowFrom: [] }] } });
    render();
    expect(container.querySelector(".im-channel-warning")?.textContent).toContain("白名单还空着");
  });

  it("sends the master switch state with the save", () => {
    render();
    act(() => input("im-channel-enable").click());
    act(() => input("im-feishu-save").click());
    const save = sent.find((command) => command.type === "im.channel.save");
    expect(save?.type === "im.channel.save" && save.enabled).toBe(false);
    ackSave({ ok: true, channel: FEISHU, enabled: false });
  });

  it("回复助手：只列未归档助手，选中的 agentId 随保存落盘（已保存的必须原样带回去）", () => {
    const agents = [
      { id: "default", name: "默认助手" },
      { id: "amber", name: "专治疑难杂症" },
      { id: "old", name: "已归档助手", archived: true }
    ] as unknown as DesktopSettings["agents"];
    seed({ im: { enabled: true, channels: [{ ...FEISHU, agentId: "amber" }] }, agents });
    render();
    const agent = container.querySelector('[data-control="im-feishu-agent"]') as HTMLSelectElement;
    expect(agent.value).toBe("amber");
    expect([...agent.options].map((option) => option.textContent)).toEqual(["跟随当前助手（缺省）", "默认助手", "专治疑难杂症"]);

    act(() => input("im-feishu-save").click());
    const kept = sent.find((command) => command.type === "im.channel.save");
    expect(kept?.type === "im.channel.save" && kept.channel.agentId).toBe("amber");
    ackSave({ ok: true, channel: { ...FEISHU, agentId: "amber" }, enabled: true });

    act(() => {
      agent.value = "default";
      agent.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => input("im-feishu-save").click());
    const changed = [...sent].reverse().find((command) => command.type === "im.channel.save");
    expect(changed?.type === "im.channel.save" && changed.channel.agentId).toBe("default");
  });

  it("tests the connection with the draft App ID (not the stale saved one)", () => {
    render();
    change(input("im-feishu-appid"), "cli_draft");
    act(() => input("im-feishu-test").click());
    const test = sent.find((command) => command.type === "im.channel.test");
    expect(test?.type === "im.channel.test" && test.appId).toBe("cli_draft");
    expect(test?.type === "im.channel.test" && test.channelId).toBe("feishu");
  });

  it("shows the live status badge (connected + bot name) and the last test result", () => {
    seed({
      im: { enabled: true, channels: [FEISHU] },
      imStatus: { enabled: true, channels: [{ channelId: "feishu", state: "connected", botName: "值班机器人", updatedAt: 1 }] },
      imTest: { requestId: "r1", ok: true, message: "已连接机器人「值班机器人」", latencyMs: 42, at: 1 }
    });
    render();
    const badge = container.querySelector(".im-channel-badge");
    expect(badge?.textContent).toContain("已连接");
    expect(badge?.textContent).toContain("值班机器人");
    expect(container.querySelector(".im-channel-test-ok")?.textContent).toContain("42ms");
  });

  it("surfaces a connection error and the exact platform message", () => {
    seed({
      im: { enabled: true, channels: [FEISHU] },
      imStatus: { enabled: true, channels: [{ channelId: "feishu", state: "error", message: "握手失败（code 10003）", updatedAt: 1 }] }
    });
    render();
    expect(container.querySelector(".im-channel-badge-error")?.textContent).toContain("连接失败");
    expect(container.querySelector(".im-channel-status-error")?.textContent).toContain("code 10003");
  });

  it("shows 未启用 when the master switch is off (regardless of channel state)", () => {
    seed({ im: { enabled: false, channels: [{ ...FEISHU, enabled: true }] }, imStatus: { enabled: false, channels: [{ channelId: "feishu", state: "connected", updatedAt: 1 }] } });
    render();
    expect(container.querySelector(".im-channel-badge")?.textContent).toContain("未启用");
  });

  it("renders the channel diagnostics and explains a connected-but-silent channel", () => {
    const now = Date.now();
    seed({
      im: { enabled: true, channels: [FEISHU] },
      imStatus: {
        enabled: true,
        channels: [{
          channelId: "feishu",
          state: "connected",
          botName: "值班机器人",
          updatedAt: now,
          lastFrameAt: now - 5_000
        }]
      }
    });
    render();
    const diag = container.querySelector(".im-channel-diag");
    expect(diag?.textContent).toContain("最近入站帧");
    expect(diag?.textContent).toContain("最近消息事件");
    expect(diag?.textContent).toContain("从未");
    // 「连上了但从没收到事件」必须给出可执行的下一步（事件订阅/权限/发版）。
    expect(diag?.textContent).toContain("从未收到任何消息事件");
    expect(diag?.textContent).toContain("im.message.receive_v1");
    expect(diag?.textContent).toContain("长连接");
  });

  it("shows the last event, the last ignore reason and the last send error", () => {
    const now = Date.now();
    seed({
      im: { enabled: true, channels: [FEISHU] },
      imStatus: {
        enabled: true,
        channels: [{
          channelId: "feishu",
          state: "connected",
          updatedAt: now,
          lastFrameAt: now - 1_000,
          lastEventAt: now - 30_000,
          lastEventSummary: "p2p · ou_owner · 帮我跑测试",
          lastIgnored: "本批只处理私聊（收到 chat_type=group）",
          lastError: "Bot 未开启接收消息权限（im:message:send_as_bot）"
        }]
      }
    });
    render();
    const diag = container.querySelector(".im-channel-diag")?.textContent ?? "";
    expect(diag).toContain("帮我跑测试");
    expect(diag).toContain("本批只处理私聊");
    expect(diag).toContain("send_as_bot");
    // 有事件时不再显示「从未收到」的排查提示。
    expect(diag).not.toContain("从未收到任何消息事件");
  });

  it("starts from an empty draft when nothing is configured", () => {
    seed({ im: undefined });
    render();
    expect(input("im-channel-enable").checked).toBe(false);
    expect(input("im-feishu-enabled").checked).toBe(false);
    expect(input("im-feishu-appid").value).toBe("");
    expect((container.querySelector('[data-control="im-feishu-access"]') as HTMLSelectElement).value).toBe("workspace");
    expect(container.querySelector(".im-channel-badge")?.textContent).toContain("未启用");
  });

  it("ConnectionsSettings renders 3-in-1 status cards and drills into ImChannelSettings", () => {
    seed({
      im: { enabled: true, channels: [FEISHU] },
      imStatus: { enabled: true, channels: [{ channelId: "feishu", state: "connected", botName: "值班机器人", updatedAt: 1 }] }
    });
    let detail: "im" | "webhooks" | "remote" | undefined;
    const draw = (): void => {
      act(() => root.render(<ConnectionsSettings detail={detail} onSelectDetail={(next) => { detail = next; draw(); }} />));
    };
    draw();
    const cards = [...container.querySelectorAll<HTMLButtonElement>(".connections-card")];
    expect(cards).toHaveLength(3);
    expect(container.textContent).toContain("1 / 3 类连接已启用");
    expect(container.textContent).toContain("1 路在线");

    act(() => cards[0]!.click());
    expect(detail).toBe("im");
    expect(container.querySelector('[data-pane="im-channel-settings"]')).not.toBeNull();

    const backBtn = [...container.querySelectorAll<HTMLButtonElement>(".connections-drill-bar button")][0]!;
    act(() => backBtn.click());
    expect(detail).toBeUndefined();
    expect(container.querySelectorAll(".connections-card")).toHaveLength(3);
  });
});
