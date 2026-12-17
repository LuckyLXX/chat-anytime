// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopSettings } from "../../../shared/protocol";
import { overlayLayersOpen } from "../lib/overlay-layers";
import { TUKA_WORKSHOP_STORE_THEME_ID, STORE_BUILTIN_THEMES } from "../lib/theme-store";
import { useDesktopStore } from "../store";
import {
  FirstRunOnboarding,
  ONBOARDING_COMPLETED_STORAGE_KEY,
  readOnboardingCompleted,
  shouldShowFirstRunOnboarding
} from "./FirstRunOnboarding";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createFreshSettings(): DesktopSettings {
  const base = structuredClone(useDesktopStore.getState().settings);
  return {
    ...base,
    defaultWorkspace: undefined,
    providers: [],
    appearance: {
      ...base.appearance,
      theme: "system",
      themePreset: "default",
      customCss: "",
      customCssThemeId: undefined,
      customThemes: []
    }
  };
}

let container: HTMLDivElement;
let root: Root;
let chooseWorkspaceMock: ReturnType<typeof vi.fn>;

function Harness({
  onComplete,
  onSkip
}: {
  onComplete: Parameters<typeof FirstRunOnboarding>[0]["onComplete"];
  onSkip: () => void;
}) {
  const settings = useDesktopStore((state) => state.settings);
  return (
    <FirstRunOnboarding
      appVersion="3.5.0"
      settings={settings}
      onComplete={onComplete}
      onSkip={onSkip}
    />
  );
}

beforeEach(() => {
  window.localStorage.clear();
  useDesktopStore.setState({ settings: createFreshSettings() });
  chooseWorkspaceMock = vi.fn().mockResolvedValue("D:\\ChatAnyTimeWork");
  (window as unknown as { piDesktop: Record<string, unknown> }).piDesktop = {
    chooseWorkspace: chooseWorkspaceMock
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  window.localStorage.clear();
});

describe("shouldShowFirstRunOnboarding 判定规则", () => {
  it("仅在全新安装且未完成、无存量配置时返回 true", () => {
    const fresh = createFreshSettings();
    expect(shouldShowFirstRunOnboarding({ firstRun: true, settings: fresh, completed: false })).toBe(true);
    expect(shouldShowFirstRunOnboarding({ firstRun: false, settings: fresh, completed: false })).toBe(false);
    expect(shouldShowFirstRunOnboarding({ firstRun: true, settings: fresh, completed: true })).toBe(false);
    expect(shouldShowFirstRunOnboarding({
      firstRun: true,
      settings: { ...fresh, defaultWorkspace: "D:\\Legacy" },
      completed: false
    })).toBe(false);
    expect(shouldShowFirstRunOnboarding({
      firstRun: true,
      settings: {
        ...fresh,
        providers: [{ id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", models: [], keyConfigured: true }]
      },
      completed: false
    })).toBe(false);
  });
});

describe("FirstRunOnboarding 交互与弹层挂起", () => {
  it("挂载时登记原生视图遮罩、实时预览主题，点击「稍后设置」回滚外观并记已完成", () => {
    const onComplete = vi.fn();
    const onSkip = vi.fn();

    act(() => {
      root.render(<Harness onComplete={onComplete} onSkip={onSkip} />);
    });

    expect(overlayLayersOpen()).toBe(true);
    expect(container.textContent).toContain("欢迎使用 ChatAnyTime");
    expect(container.textContent).toContain("v3.5.0");

    const tukaBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("图卡工坊"));
    expect(tukaBtn).toBeDefined();
    act(() => {
      tukaBtn!.click();
    });

    const tukaTheme = STORE_BUILTIN_THEMES.find((item) => item.id === TUKA_WORKSHOP_STORE_THEME_ID)!;
    expect(useDesktopStore.getState().settings.appearance.customCss).toBe(tukaTheme.css);

    const skipBtn = container.querySelector<HTMLButtonElement>(".onboarding-skip");
    expect(skipBtn).not.toBeNull();
    act(() => {
      skipBtn!.click();
    });

    expect(useDesktopStore.getState().settings.appearance.customCss).toBe("");
    expect(useDesktopStore.getState().settings.appearance.theme).toBe("system");
    expect(readOnboardingCompleted()).toBe(true);
    expect(window.localStorage.getItem(ONBOARDING_COMPLETED_STORAGE_KEY)).toBe("1");
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
    expect(overlayLayersOpen()).toBe(false);
  });

  it("选择 D 盘默认工作区与深色主题后，点「先去配置模型 / API Key」提交并请求打开模型页", async () => {
    const onComplete = vi.fn().mockResolvedValue(undefined);
    const onSkip = vi.fn();

    act(() => {
      root.render(<Harness onComplete={onComplete} onSkip={onSkip} />);
    });

    const darkModeBtn = [...container.querySelectorAll<HTMLButtonElement>(".onboarding-mode-btn")].find(
      (btn) => btn.textContent?.includes("深色")
    );
    expect(darkModeBtn).toBeDefined();
    act(() => {
      darkModeBtn!.click();
    });

    const pickDirBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("选择文件夹"));
    expect(pickDirBtn).toBeDefined();
    await act(async () => {
      pickDirBtn!.click();
      await Promise.resolve();
    });
    expect(chooseWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".onboarding-workspace-path")?.textContent).toBe("D:\\ChatAnyTimeWork");

    const modelsBtn = container.querySelector<HTMLButtonElement>(".onboarding-models-btn");
    expect(modelsBtn).not.toBeNull();
    await act(async () => {
      modelsBtn!.click();
      await Promise.resolve();
    });

    expect(onComplete).toHaveBeenCalledTimes(1);
    const payload = onComplete.mock.calls[0]![0];
    expect(payload.appearance.theme).toBe("dark");
    expect(payload.defaultWorkspace).toBe("D:\\ChatAnyTimeWork");
    expect(payload.openModelsSettings).toBe(true);
    expect(readOnboardingCompleted()).toBe(true);
  });

  it("点「开始使用」提交当前配置且不跳转模型设置", async () => {
    const onComplete = vi.fn().mockResolvedValue(undefined);

    act(() => {
      root.render(<Harness onComplete={onComplete} onSkip={() => undefined} />);
    });

    const startBtn = container.querySelector<HTMLButtonElement>(".onboarding-start-btn");
    expect(startBtn).not.toBeNull();
    await act(async () => {
      startBtn!.click();
      await Promise.resolve();
    });

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0]![0].openModelsSettings).toBe(false);
    expect(onComplete.mock.calls[0]![0].defaultWorkspace).toBeUndefined();
    expect(readOnboardingCompleted()).toBe(true);
  });
});
