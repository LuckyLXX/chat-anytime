// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopSettings, ModelOption, ProviderOption } from "../../shared/protocol";
import { PALETTE_HOTKEY } from "../../shared/shortcuts";
import { APP_SHORTCUT_LABELS } from "./lib/keyboard-shortcuts";
import { GeneralSettings } from "./GeneralSettings";
import { ComputerPreviewFloat } from "./components/ComputerPreviewFloat";
import { PermissionDialog } from "./components/RuntimeDialogs";
import { useDesktopStore } from "./store";

/**
 * 通用页（设置页「通用」tab）的结构钩子契约 + 关键行为回归网（2026-09-23）。
 *
 * 为什么需要：本轮把这一页从 App.tsx 抽出并重排（分区卡片 + 能力总闸开关行 +
 * Jev 折叠卡 + 固定 footer），新增主题契约钩子 `data-pane="general-settings"`
 * 与 `data-control="jev-test"`（既有，jev-activation.test.ts 从 App.tsx 里找它，
 * 抽组件后迁移）与 `data-control="capability-switch"`。这里钉住：
 * ① 五张分区卡片存在（重排的核心诉求）；
 * ② Jev 默认收起、点头部展开、展开后测试连接按钮可用且不被「未启用」禁用
 *   （jev-activation.test.ts 的口径：不启用也要能测）；
 * ③ 能力总闸开关切换写入 settings store；
 * ④ 保存提交走 settings.save 且传齐全部 Pick 键（三处镜像契约的渲染端一环，
 *   settings-save-contract.test.ts 靠 App.tsx 源码断言，这里补运行时断言）。
 */

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settings: DesktopSettings = {
  version: 2,
  model: { provider: "anthropic", id: "claude-sonnet-4-6" },
  thinkingLevel: "medium",
  accessMode: "ask",
  providers: [],
  agents: [],
  currentAgentId: "default",
  appearance: { theme: "system", themePreset: "default", customCss: "", customThemes: [], showThinking: true, showGalleryWall: true },
  browser: { enabled: true },
  ssh: { enabled: false },
  defaultWorkspace: "D:\\Projects\\demo"
};

const models: ModelOption[] = [
  { provider: "anthropic", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", input: ["text"], imageInput: false, configured: true },
  { provider: "anthropic", id: "claude-opus-4-6", name: "Claude Opus 4.6", input: ["text"], imageInput: true, configured: true }
];
const providers: ProviderOption[] = [{ id: "anthropic", name: "Anthropic", configured: true }];

interface Handlers {
  saved: DesktopSettings[];
  cancelled: number;
  committed: DesktopSettings[];
  sends: Array<Record<string, unknown>>;
}

/**
 * 与 App.tsx 同构：通用页的 settings 来自 store（`useDesktopStore`），
 * 所以草稿写入后组件会重渲染。夹具必须走同一条链，否则受控开关的
 * 回显停在初始化值上，测试会假红/假绿。
 */
function render(overrides: { settings?: DesktopSettings; jevKeyConfigured?: boolean } = {}): Handlers {
  const handlers: Handlers = { saved: [], cancelled: 0, committed: [], sends: [] };
  vi.stubGlobal("window", {
    ...globalThis.window,
    matchMedia: vi.fn().mockReturnValue({ matches: false }),
    piDesktop: {
      send: vi.fn(async (command: Record<string, unknown>) => { handlers.sends.push(command); }),
      chooseWorkspace: vi.fn(async () => "D:\\Projects\\other")
    }
  });
  useDesktopStore.setState({ settings: overrides.settings ?? structuredClone(settings), jevTestStatus: "idle", jevTestMessage: undefined });
  function Harness(): ReturnType<typeof GeneralSettings> {
    const live = useDesktopStore((state) => state.settings);
    return (
      <GeneralSettings
        settings={live}
        models={models}
        providers={providers}
        jevKeyConfigured={overrides.jevKeyConfigured ?? false}
        onSaved={(next) => handlers.saved.push(next)}
        onDraftCommitted={(next) => handlers.committed.push(next)}
        onCancel={() => { handlers.cancelled += 1; }}
      />
    );
  }
  act(() => { root.render(<Harness />); });
  return handlers;
}

describe("通用页结构契约", () => {
  it("带 data-pane=general-settings 钩子、分区快捷跳转与七张分区卡片", () => {
    render();
    const form = container.querySelector("[data-pane=\"general-settings\"]");
    expect(form).not.toBeNull();
    expect(container.querySelectorAll(".general-section-nav button")).toHaveLength(4);
    // 2026-11-30 重排：前半段 5 张卡片归底部「保存通用设置」统一提交，
    // 后半段 2 张可折叠扩展卡（视觉识别兜底 / Jev 快速决策）各自独立保存。
    expect([...container.querySelectorAll(".general-card")].map((card) => card.getAttribute("aria-label"))).toEqual([
      "对话与权限", "上下文自动压缩", "默认工作区", "界面", "快捷键", "能力总闸", "视觉识别（图片兜底）", "Jev 快速决策"
    ]);
  });

  it("视觉识别卡未启用时默认收起，勾选启用后自动展开", () => {
    render();
    const card = container.querySelector(".general-card[aria-label=\"视觉识别（图片兜底）\"]") as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.querySelector(".general-card-body")).toBeNull();
    expect(card.querySelector(".general-vision-toggle")?.getAttribute("aria-expanded")).toBe("false");
    act(() => { (card.querySelector(".general-vision-switch input") as HTMLInputElement).click(); });
    expect(card.querySelector(".general-card-body")).not.toBeNull();
    expect(card.querySelector(".general-vision-toggle")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("视觉识别卡读全局 settings.vision，并走独立的 vision.save", async () => {
    const withVision = structuredClone(settings);
    withVision.vision = { enabled: true, provider: "anthropic", model: "claude-opus-4-6" };
    const handlers = render({ settings: withVision });
    const card = container.querySelector(".general-card[aria-label=\"视觉识别（图片兜底）\"]") as HTMLElement;
    expect(card).not.toBeNull();
    expect((card.querySelector(".general-vision-switch input") as HTMLInputElement).checked).toBe(true);
    const select = card.querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("anthropic/claude-opus-4-6");
    // 提示词是可选字段：夹具未设 → 空串
    expect((card.querySelector("textarea") as HTMLTextAreaElement).value).toBe("");
    await act(async () => {
      (card.querySelector(".general-card-footer .primary-button") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    const sent = handlers.sends.find((command) => command.type === "vision.save") as { vision: Record<string, unknown> } | undefined;
    expect(sent).toBeDefined();
    expect(sent!.vision).toEqual({ enabled: true, provider: "anthropic", model: "claude-opus-4-6" });
    // 独立保存：不走 settings.save（那份 Pick 里没有 vision 键），并刷新父级回滚基线
    expect(handlers.sends.some((command) => command.type === "settings.save")).toBe(false);
    expect(handlers.committed).toHaveLength(1);
    expect(handlers.saved).toHaveLength(0);
  });

  it("固定 footer 带「保存通用设置」提交钮与取消钮", () => {
    render();
    expect(container.querySelector(".general-settings-footer button[type=\"submit\"]")?.textContent).toContain("保存通用设置");
    expect(container.querySelector(".general-settings-footer .secondary-button")?.textContent).toContain("取消");
  });

  it("四个能力总闸各是一行开关（图标 + 名称 + 可见说明），且缺省启用语义与运行时一致", () => {
    render();
    const rows = [...container.querySelectorAll(".general-switch-row")];
    // 3 个能力总闸（SSH 那行后面紧跟它的两个子开关）+「启用自动压缩」+「展示思考过程」+「空态展示作品墙」
    // +「粘贴长文本自动折叠」+「全局快捷键」共 10 行。
    expect(rows).toHaveLength(10);
    const capRows = rows.filter((row) => row.querySelector("[data-control=\"capability-switch\"]"));
    const caps = capRows.map((row) => ({
      control: row.querySelector("[data-control=\"capability-switch\"]")?.getAttribute("data-capability"),
      checked: (row.querySelector("input") as HTMLInputElement).checked,
      hint: row.querySelector("small")?.textContent
    }));
    expect(caps.map((cap) => cap.control)).toEqual(["browser", "ssh", "computer"]);
    // settings.ssh.enabled === false → 关；其余缺省/显式开。说明文字必须可见。
    expect(caps.map((cap) => cap.checked)).toEqual([true, false, true]);
    expect(caps.every((cap) => (cap.hint ?? "").length > 5)).toBe(true);
  });

  // 层级位置也得钉住：子开关曾排在四个总闸之后，坠在「设计模式」下面，缩进无主、
  // 看着像没对齐（2026-10-20 用户报的 ui bug）。它必须紧跟 SSH 总闸行，左右无其它行插入。
  it("SSH 子开关紧跟在 SSH 总闸行之后（折角连线才挂得住）", () => {
    render();
    const rows = [...container.querySelectorAll(".general-switch-row")];
    const sshIndex = rows.findIndex((row) => row.querySelector("[data-capability=\"ssh\"]") !== null);
    expect(sshIndex).toBeGreaterThanOrEqual(0);
    const next = rows[sshIndex + 1];
    expect(next?.querySelector("[data-control=\"ssh-auto-trust\"]"), "SSH 行的下一行不是子开关").not.toBeNull();
    expect(next?.className).toContain("general-subswitch");
    // 两个子开关连续排序（先指纹、后 AI 输密码），其余行都不带子开关类
    const subswitches = rows.filter((row) => row.className.includes("general-subswitch"));
    expect(subswitches).toHaveLength(2);
    expect(subswitches.map((row) => row.querySelector("[data-control]")?.getAttribute("data-control")))
      .toEqual(["ssh-auto-trust", "ssh-ai-password"]);
  });

  // 首连自动信任子开关：只改一个键。两条用例一起钉住「不抹总闸」与「不被总闸抹」
  // ——两侧都是「整对象覆盖」会出的事故（toggleCapability 曾经的写法）。
  it("SSH 子开关「首次连接自动信任指纹」缺省关，打开后写进 settings.ssh 且不动总闸", async () => {
    render();
    const input = container.querySelector("[data-control=\"ssh-auto-trust\"]") as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.checked).toBe(false);
    expect((input.closest(".general-switch-row")?.querySelector("small")?.textContent ?? "").length).toBeGreaterThan(5);
    await act(async () => { input.click(); });
    expect(useDesktopStore.getState().settings.ssh).toEqual({ enabled: false, autoTrustFingerprint: true });
  });

  // 「允许 AI 输入密码」：缺省关；只改自己的键，总闸与另一个子开关都不动。
  it("SSH 子开关「允许 AI 输入密码」缺省关，打开后只改 allowAiPassword", async () => {
    render({ settings: { ...structuredClone(settings), ssh: { enabled: true, autoTrustFingerprint: true } } });
    const row = container.querySelector("[data-control=\"ssh-ai-password\"]")?.closest(".general-switch-row") as HTMLElement;
    const input = row.querySelector("input") as HTMLInputElement;
    expect(input.checked).toBe(false);
    // 代价必须写在开关旁边（密码会留在会话记录里），否则等于默认开启的隐患
    expect(row.querySelector("small")?.textContent ?? "").toContain("会话记录");
    await act(async () => { input.click(); });
    expect(useDesktopStore.getState().settings.ssh).toEqual({ enabled: true, autoTrustFingerprint: true, allowAiPassword: true });
  });

  it("切换 SSH 总闸不会抹掉两个子开关", async () => {
    render({ settings: { ...structuredClone(settings), ssh: { enabled: false, autoTrustFingerprint: true, allowAiPassword: true } } });
    const master = container.querySelector("[data-capability=\"ssh\"]") as HTMLInputElement;
    await act(async () => { master.click(); });
    expect(useDesktopStore.getState().settings.ssh).toEqual({ enabled: true, autoTrustFingerprint: true, allowAiPassword: true });
  });

  it("「界面」卡的空态作品墙开关：缺省显示为开，关掉后写进 appearance 并随「保存通用设置」提交", async () => {
    const handlers = render();
    const card = container.querySelector(".general-card[aria-label=\"界面\"]") as HTMLElement;
    expect(card).not.toBeNull();
    const row = [...card.querySelectorAll(".general-switch-row")]
      .find((item) => (item.textContent ?? "").includes("空态展示作品墙")) as HTMLElement;
    expect(row, "「界面」卡里找不到空态作品墙开关行").toBeDefined();
    const input = row.querySelector("input") as HTMLInputElement;
    // 夹具显式带 true；这一行真正的口径由下一条用例（缺字段）核实。
    expect(input.checked).toBe(true);
    expect((row.querySelector("small")?.textContent ?? "").length).toBeGreaterThan(5);
    await act(async () => { input.click(); });
    expect(useDesktopStore.getState().settings.appearance.showGalleryWall).toBe(false);
    await act(async () => {
      (container.querySelector(".general-settings-footer button[type=\"submit\"]") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    const sent = handlers.sends.find((command) => command.type === "settings.save") as { settings: { appearance: { showGalleryWall: boolean } } } | undefined;
    // appearance 是整包提交：新字段不需要额外的 Pick/镜像（这正是把它放进
    // appearance 而不是新增顶层字段的理由），但必须以渲染端当前值为准。
    expect(sent?.settings.appearance.showGalleryWall).toBe(false);
  });

  it("老配置里没有这个字段时，开关按「缺省 = 展示」显示为开", () => {
    const legacy = structuredClone(settings);
    legacy.appearance.showGalleryWall = undefined as unknown as boolean;
    render({ settings: legacy });
    const card = container.querySelector(".general-card[aria-label=\"界面\"]") as HTMLElement;
    const row = [...card.querySelectorAll(".general-switch-row")]
      .find((item) => (item.textContent ?? "").includes("空态展示作品墙")) as HTMLElement;
    expect((row.querySelector("input") as HTMLInputElement).checked).toBe(true);
  });
});

describe("能力总闸交互", () => {
  it("切换开关写入 { key: { enabled } }（同键覆盖、互不影响）", () => {
    const handlers = render();
    const browserSwitch = container.querySelector("[data-capability=\"browser\"]") as HTMLInputElement;
    const sshSwitch = container.querySelector("[data-capability=\"ssh\"]") as HTMLInputElement;
    act(() => { browserSwitch.click(); });
    expect(browserSwitch.checked).toBe(false);
    act(() => { sshSwitch.click(); });
    expect(sshSwitch.checked).toBe(true);
    // 全局 store 里拿实时 settings 验证写入形状（与 App.tsx 同一数据源）
    const live = useDesktopStore.getState().settings;
    expect(live.browser).toEqual({ enabled: false });
    expect(live.ssh).toEqual({ enabled: true });
    // 总闸切换不单独发命令，随「保存通用设置」整包提交
    expect(handlers.sends.filter((command) => command.type === "settings.save")).toHaveLength(0);
  });

  it("「选择文件夹」走 chooseWorkspace 并写入 defaultWorkspace 草稿", async () => {
    render();
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".general-workspace-actions button")];
    await act(async () => { buttons[0]!.click(); await Promise.resolve(); });
    expect(useDesktopStore.getState().settings.defaultWorkspace).toBe("D:\\Projects\\other");
    // 「恢复默认」清掉草稿
    await act(async () => { buttons[1]!.click(); });
    expect(useDesktopStore.getState().settings.defaultWorkspace).toBeUndefined();
  });
});

describe("Jev 折叠卡", () => {
  it("默认收起（不渲染字段与测试连接钮），头部有实验性/状态徽标", () => {
    render();
    const card = container.querySelector(".general-card-jev")!;
    expect(card.querySelector(".general-card-body")).toBeNull();
    expect(card.querySelector(".general-jev-badge.experimental")?.textContent).toBe("实验性");
    expect(card.querySelector(".general-jev-toggle")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("点头部展开：五个配置字段出现，测试连接可用（不因未启用而禁用）", () => {
    render();
    act(() => { (container.querySelector(".general-jev-toggle") as HTMLButtonElement).click(); });
    const card = container.querySelector(".general-card-jev")!;
    expect(card.querySelectorAll(".general-field")).toHaveLength(5);
    const testButton = card.querySelector("[data-control=\"jev-test\"]") as HTMLButtonElement;
    expect(testButton).not.toBeNull();
    expect(testButton.disabled).toBe(false);
    expect((card.querySelector(".general-jev-switch input") as HTMLInputElement).checked).toBe(false);
  });

  it("保存 Jev 走独立的 jev.save（密钥与配置分开落位），不触发「保存通用设置」", async () => {
    const jevSettings = structuredClone(settings);
    jevSettings.jev = { enabled: true, baseUrl: "https://api.typesafe.ai/v1", model: "jev-latest", textProvider: "anthropic", textModel: "claude-sonnet-4-6", maxSteps: 30, autoPilot: true };
    const handlers = render({ settings: jevSettings });
    act(() => { (container.querySelector(".general-jev-toggle") as HTMLButtonElement).click(); });
    await act(async () => { (container.querySelector(".general-jev-footer .primary-button") as HTMLButtonElement).click(); await Promise.resolve(); });
    const sends = handlers.sends;
    expect(sends.some((command) => (command as { type: string }).type === "jev.save")).toBe(true);
    expect(sends.some((command) => (command as { type: string }).type === "settings.save")).toBe(false);
    // 已落盘 → 必须回调 onDraftCommitted 刷新父级回滚基线。否则此后「取消」
    // 会把 store 里的 jev 回滚成旧值，下次「保存通用设置」又把它写回主进程，
    // 静默抹掉刚保存的配置（2026-09-21 settings.jev 消失的同一类故障）。
    expect(handlers.committed).toHaveLength(1);
    expect(handlers.committed[0]!.jev).toEqual(jevSettings.jev);
    expect(handlers.saved).toHaveLength(0);
  });
});

describe("保存与取消", () => {
  it("提交传齐 settings.save 的全部 Pick 键并回调 onSaved", async () => {
    const handlers = render();
    await act(async () => {
      (container.querySelector(".general-settings-footer button[type=\"submit\"]") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    const payload = handlers.sends.find((command) => command.type === "settings.save") as { settings: Record<string, unknown> } | undefined;
    expect(payload).toBeDefined();
    expect(Object.keys(payload!.settings).sort()).toEqual([
      "accessMode", "appearance", "browser", "compaction", "computer", "defaultWorkspace", "jev", "model", "pastedTextFold", "shortcuts", "ssh", "thinkingLevel"
    ]);
    expect(handlers.saved).toHaveLength(1);
  });

  it("保存后留在当前页并亮「已保存」提示，继续编辑立即清掉（2026-12-15）", async () => {
    const handlers = render();
    expect(container.querySelector("[data-role=\"saved-hint\"]")).toBeNull();
    await act(async () => {
      (container.querySelector(".general-settings-footer button[type=\"submit\"]") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    // 弹窗不再由保存关闭：这里只要求 onSaved 被调到（父级负责刷新基线，不 onClose）。
    expect(handlers.saved).toHaveLength(1);
    expect(container.querySelector("[data-role=\"saved-hint\"]")?.textContent).toContain("已保存");

    // 继续改字段 → 上一次的「已保存」立刻清掉，不让人误以为新改动也存了。
    const select = [...container.querySelectorAll(".general-field")]
      .find((field) => (field.textContent ?? "").includes("默认思考等级"))
      ?.querySelector("select") as HTMLSelectElement;
    expect(select).toBeDefined();
    await act(async () => {
      select.value = "high";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector("[data-role=\"saved-hint\"]")).toBeNull();
  });

  it("全局快捷键开关写进 settings.shortcuts，并随「保存通用设置」提交", async () => {
    const handlers = render();
    const row = [...container.querySelectorAll(".general-switch-row")]
      .find((item) => (item.textContent ?? "").includes("全局快捷键")) as HTMLElement;
    expect(row, "「快捷键」卡里找不到全局快捷键开关行").toBeDefined();
    const input = row.querySelector("input") as HTMLInputElement;
    expect(input.checked).toBe(false);
    expect(row.querySelector("small")?.textContent).toContain("Ctrl+Shift+Space");

    await act(async () => { input.click(); });
    expect(useDesktopStore.getState().settings.shortcuts).toEqual({ paletteHotkey: PALETTE_HOTKEY });

    await act(async () => {
      (container.querySelector(".general-settings-footer button[type=\"submit\"]") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    const payload = handlers.sends.find((command) => command.type === "settings.save") as { settings: { shortcuts?: { paletteHotkey?: string } } } | undefined;
    expect(payload?.settings.shortcuts).toEqual({ paletteHotkey: PALETTE_HOTKEY });
  });

  it("「快捷键」卡列出全部窗口内动作，键位与命令面板徽章同源", () => {
    render();
    const card = container.querySelector(".general-card[aria-label=\"快捷键\"]") as HTMLElement;
    expect(card).not.toBeNull();
    const keys = [...card.querySelectorAll(".general-shortcut-key")].map((node) => node.textContent);
    expect(keys).toEqual([
      APP_SHORTCUT_LABELS.palette,
      APP_SHORTCUT_LABELS["new-session"],
      APP_SHORTCUT_LABELS.today,
      APP_SHORTCUT_LABELS.browser,
      APP_SHORTCUT_LABELS.settings
    ]);
    expect(card.textContent).toContain("新建话题");
    expect(card.textContent).toContain("今日驾驶舱");
    expect(card.textContent).toContain("打开浏览器");
  });

  it("取消回调 onCancel（父级负责回滚基线并关闭弹窗）", () => {
    const handlers = render();
    act(() => { (container.querySelector(".general-settings-footer .secondary-button") as HTMLButtonElement).click(); });
    expect(handlers.cancelled).toBe(1);
    expect(handlers.saved).toHaveLength(0);
  });

  it("「上下文自动压缩」卡：默认开启并跟随 Pi；切按占比触发可改阈值并随保存提交，关闭则隐藏阈值项", async () => {
    const handlers = render();
    const card = container.querySelector(".general-card[aria-label=\"上下文自动压缩\"]") as HTMLElement;
    expect(card).not.toBeNull();
    const toggle = card.querySelector("input[type=\"checkbox\"]") as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    const modeSelect = card.querySelector("select") as HTMLSelectElement;
    expect(modeSelect.value).toBe("auto");

    // 切到「按窗口占比触发」
    await act(async () => {
      modeSelect.value = "percent";
      modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(useDesktopStore.getState().settings.compaction).toEqual({
      enabled: true,
      mode: "percent",
      thresholdPercent: 80
    });
    expect(card.textContent).toContain("200k 窗口约在 160k");

    // 提交保存
    await act(async () => {
      (container.querySelector(".general-settings-footer button[type=\"submit\"]") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    const payload = handlers.sends.find((command) => command.type === "settings.save") as { settings: { compaction?: Record<string, unknown> } } | undefined;
    expect(payload?.settings.compaction).toEqual({ enabled: true, mode: "percent", thresholdPercent: 80 });

    // 关闭自动压缩 → 阈值表单收起，仍保留已选配置便于再打开
    await act(async () => { toggle.click(); });
    expect(card.querySelector("select")).toBeNull();
    expect(useDesktopStore.getState().settings.compaction).toEqual({ enabled: false, mode: "percent", thresholdPercent: 80 });
  });

  it("「界面」卡的粘贴长文本自动折叠开关与阈值可自定义并随「保存通用设置」提交", async () => {
    const handlers = render();
    const toggle = container.querySelector('input[aria-label="粘贴长文本自动折叠"]') as HTMLInputElement;
    const charsInput = container.querySelector('input[aria-label="折叠字数阈值"]') as HTMLInputElement;
    const linesInput = container.querySelector('input[aria-label="折叠行数阈值"]') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(charsInput.value).toBe("500");
    expect(linesInput.value).toBe("15");

    const setInputValue = (el: HTMLInputElement, value: string): void => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };

    await act(async () => {
      setInputValue(charsInput, "300");
      setInputValue(linesInput, "8");
    });
    expect(useDesktopStore.getState().settings.pastedTextFold).toEqual({
      enabled: true,
      charThreshold: 300,
      lineThreshold: 8
    });

    await act(async () => {
      (container.querySelector(".general-settings-footer button[type=\"submit\"]") as HTMLButtonElement).click();
      await Promise.resolve();
    });
    const payload = handlers.sends.find((command) => command.type === "settings.save") as { settings: { pastedTextFold?: Record<string, unknown> } } | undefined;
    expect(payload?.settings.pastedTextFold).toEqual({ enabled: true, charThreshold: 300, lineThreshold: 8 });

    // 关闭折叠开关 → 阈值输入框收起
    await act(async () => { toggle.click(); });
    expect(container.querySelector('input[aria-label="折叠字数阈值"]')).toBeNull();
    expect(useDesktopStore.getState().settings.pastedTextFold).toEqual({
      enabled: false,
      charThreshold: 300,
      lineThreshold: 8
    });
  });

  it("电脑控制「已记忆的桌面应用授权」子面板默认折叠、展开拉取、支持单项撤销与全部清除", async () => {
    useDesktopStore.setState({ computerAppGrants: undefined });
    const handlers = render();
    const toggleBtn = container.querySelector('[data-control="computer-app-grants-toggle"]') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
    expect(handlers.sends.some((cmd) => cmd.type === "computer.appGrants.get")).toBe(false);

    // 展开时按需拉取
    await act(async () => { toggleBtn.click(); });
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
    expect(handlers.sends).toContainEqual({ type: "computer.appGrants.get" });

    // 收到主进程推送后展示应用图标、策略徽章与撤销/全部清除按钮
    await act(async () => {
      useDesktopStore.getState().handleRuntimeMessage({
        type: "computer.appGrants",
        grants: [
          {
            appId: "c:\\windows\\system32\\notepad.exe",
            appName: "记事本",
            exePath: "C:\\Windows\\System32\\notepad.exe",
            decision: "allow",
            iconDataUrl: "data:image/png;base64,iVBORw0KGgo=",
            updatedAt: 200
          },
          {
            appId: "c:\\program files\\wechat\\wechat.exe",
            appName: "微信",
            exePath: "C:\\Program Files\\WeChat\\WeChat.exe",
            decision: "deny",
            updatedAt: 100
          }
        ]
      });
    });

    const rows = [...container.querySelectorAll(".general-app-grant-row")];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("记事本");
    expect(rows[0]!.textContent).toContain("始终允许");
    expect(rows[0]!.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(rows[1]!.textContent).toContain("微信");
    expect(rows[1]!.textContent).toContain("始终禁止");

    // 撤销单项
    await act(async () => {
      (rows[0]!.querySelector('[data-control="computer-app-grant-revoke"]') as HTMLButtonElement).click();
    });
    expect(handlers.sends).toContainEqual({
      type: "computer.appGrants.revoke",
      appId: "c:\\windows\\system32\\notepad.exe"
    });

    // 全部清除
    await act(async () => {
      (container.querySelector('[data-control="computer-app-grants-clear"]') as HTMLButtonElement).click();
    });
    expect(handlers.sends).toContainEqual({ type: "computer.appGrants.clear" });
  });

  it("PermissionDialog 收到 desktopApp 信息时展示应用图标并支持始终允许/始终禁止", async () => {
    const sends: unknown[] = [];
    (window as unknown as { piDesktop: { send: (cmd: unknown) => Promise<void> } }).piDesktop = {
      send: async (cmd) => { sends.push(cmd); }
    };
    const request = {
      id: "perm-app-1",
      toolName: "computer_observe",
      summary: "后台观察窗口「无标题 - 记事本」（控件树）",
      args: { window: "记事本" },
      risk: "desktop" as const,
      principal: { kind: "root-agent" as const, sessionId: "s1", toolCallId: "tc1" },
      desktopApp: {
        appId: "c:\\windows\\system32\\notepad.exe",
        appName: "记事本",
        exePath: "C:\\Windows\\System32\\notepad.exe",
        windowTitle: "无标题 - 记事本",
        iconDataUrl: "data:image/png;base64,iVBORw0KGgo=",
        persistable: true
      }
    };
    act(() => {
      root.render(<PermissionDialog request={request} sessionTitle="测试会话" />);
    });
    expect(container.querySelector("h2")?.textContent).toContain("记事本");
    expect(container.querySelector("img.permission-app-icon")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    const buttons = [...container.querySelectorAll("footer button")] as HTMLButtonElement[];
    const allowAlways = buttons.find((b) => b.textContent?.includes("始终允许"));
    const denyAlways = buttons.find((b) => b.textContent?.includes("始终禁止"));
    expect(allowAlways).toBeDefined();
    expect(denyAlways).toBeDefined();

    await act(async () => { allowAlways!.click(); });
    expect(sends).toContainEqual({ type: "permission.resolve", id: "perm-app-1", decision: "allow-always" });
  });

  it("电脑控制 M3 三项开关（画中画默认开 / 代码编排与 Grounding 默认关）正确写入 settings.computer", async () => {
    render();
    const livePreview = container.querySelector('[data-control="computer-live-preview"]') as HTMLInputElement;
    const codeMode = container.querySelector('[data-control="computer-code-mode"]') as HTMLInputElement;
    const groundingVlm = container.querySelector('[data-control="computer-grounding-vlm"]') as HTMLInputElement;
    expect(livePreview.checked).toBe(true);
    expect(codeMode.checked).toBe(false);
    expect(groundingVlm.checked).toBe(false);

    await act(async () => {
      livePreview.click();
      codeMode.click();
      groundingVlm.click();
    });
    expect(useDesktopStore.getState().settings.computer).toEqual({
      enabled: true,
      livePreview: false,
      codeMode: true,
      groundingVlm: true
    });
  });

  it("ComputerPreviewFloat 渲染后台窗口画中画预览、虚拟指针，并支持聚焦与关闭回调", async () => {
    const dismissed: Array<{ sessionId: string; hwnd: number }> = [];
    const focused: number[] = [];
    const aborted: string[] = [];
    act(() => {
      root.render(
        <ComputerPreviewFloat
          frames={[
            {
              sessionId: "s-pip",
              hwnd: 777,
              title: "Q4财务汇总.xlsx",
              appName: "Excel",
              mode: "background",
              actionLabel: "set_value",
              point: [420, 610],
              width: 540,
              height: 360,
              imageDataUrl: "data:image/jpeg;base64,AAAA",
              updatedAt: 1000
            }
          ]}
          busy={true}
          onDismiss={(sessionId, hwnd) => dismissed.push({ sessionId, hwnd })}
          onFocus={(hwnd) => focused.push(hwnd)}
          onAbort={(sessionId) => aborted.push(sessionId)}
        />
      );
    });

    const card = container.querySelector('[data-control="computer-preview-float"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain("Q4财务汇总.xlsx");
    expect(card.textContent).toContain("L4 后台预览");
    expect(card.querySelector(".computer-pip-cursor")).not.toBeNull();

    await act(async () => {
      (card.querySelector('[data-control="computer-preview-focus"]') as HTMLButtonElement).click();
      (card.querySelector('[data-control="computer-preview-close"]') as HTMLButtonElement).click();
    });
    expect(focused).toEqual([777]);
    expect(dismissed).toEqual([{ sessionId: "s-pip", hwnd: 777 }]);
    expect(aborted).toEqual([]);
  });
});
