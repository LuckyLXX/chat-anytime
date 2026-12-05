import { afterEach, describe, expect, it } from "vitest";
import type { AppearanceSettings } from "../../../shared/protocol.js";
import {
  appearanceCommitOpen,
  closeAppearanceCommit,
  committedAppearance,
  openAppearanceCommit,
  updateAppearanceCommit
} from "./appearance-commit.js";

/**
 * 「已落盘外观」持有者的口径（2026-12-05）。
 *
 * 钉住的是那条真实故障链：设置弹窗开着时外观页改了主题（草稿），随后命令面板切了
 * 一次访问模式 → `settings.save` 载荷里的整包 appearance 把草稿一起写进磁盘 → 点
 * 「取消」只回滚内存 → 重启后「取消掉的改动又回来了」。弹窗打开期间，弹窗外的保存
 * 只能看到这里持有的「已落盘外观」。
 */

function appearance(patch: Partial<AppearanceSettings> = {}): AppearanceSettings {
  return {
    theme: "system",
    themePreset: "default",
    customCss: "",
    customThemes: [],
    showThinking: true,
    showGalleryWall: true,
    ...patch
  };
}

afterEach(() => {
  closeAppearanceCommit();
});

describe("appearance-commit", () => {
  it("弹窗关闭时不持有任何状态（store 就是磁盘）", () => {
    expect(appearanceCommitOpen()).toBe(false);
    expect(committedAppearance()).toBeUndefined();
  });

  it("弹窗打开期间持有的是打开那一刻的副本（与 store 后续草稿互不影响）", () => {
    const onDisk = appearance({ theme: "light" });
    openAppearanceCommit(onDisk);
    onDisk.theme = "dark";
    expect(appearanceCommitOpen()).toBe(true);
    expect(committedAppearance()?.theme).toBe("light");
  });

  it("返回的是副本：外部改动不会污染持有者", () => {
    openAppearanceCommit(appearance({ customCss: ":root { --accent: red; }" }));
    const snapshot = committedAppearance()!;
    snapshot.customCss = "被改坏了";
    expect(committedAppearance()?.customCss).toBe(":root { --accent: red; }");
  });

  it("外观真落盘后推进持有者（保存外观设置 / 通用页整包保存 / 命令面板切主题）", () => {
    openAppearanceCommit(appearance({ theme: "light" }));
    updateAppearanceCommit(appearance({ theme: "dark" }));
    expect(committedAppearance()?.theme).toBe("dark");
  });

  it("弹窗关闭后 update 不 resurrect（仍是 undefined）", () => {
    updateAppearanceCommit(appearance({ theme: "dark" }));
    expect(appearanceCommitOpen()).toBe(false);
    expect(committedAppearance()).toBeUndefined();
  });

  it("重新打开时以当时的 store 重新建基线（旧持有者不残留）", () => {
    openAppearanceCommit(appearance({ theme: "light" }));
    updateAppearanceCommit(appearance({ theme: "dark" }));
    closeAppearanceCommit();
    openAppearanceCommit(appearance({ theme: "system", customCss: "x" }));
    expect(committedAppearance()).toEqual(appearance({ theme: "system", customCss: "x" }));
  });
});
