import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrateSettings, normalizeOpacityOverrides } from "./settings.js";

/**
 * `AppearanceSettings` 的**字段镜像契约**（2026-12-05）。
 *
 * 为什么需要它：`settings.save` 的四处镜像（protocol 的 `Pick` / 渲染端载荷 / 主进程
 * `updateSettings` / utility `pi-runtime`）由 `settings-save-contract.test.ts` 钉住，但它把
 * `appearance` 当**一个整体键**——外观内部多一个字段、少读一行，它一概看不见。
 *
 * 后果是静默且不可恢复的：`migrateSettings` 是**唯一**读入口，漏读一个字段 = 磁盘上有、
 * 内存里没有；而 `persistSettings` 会把整份内存副本写回，于是下一次任何无关写入
 * （新建话题 / 切角色 / 保存通用设置）就把它从 `settings.json` 一并抹掉，全程零报错。
 * 2026-12-05 之前 `bubbleOpacity` / `panelOpacity` 就是这样丢的：滑块能用、能存，重启即回
 * 默认值，随后被彻底删除。
 *
 * 这里钉两件事：
 *  ① 运行时：一份带齐所有字段的原始配置过 `migrateSettings`，输出必须**逐键**都在；
 *  ② 源码级：protocol 里 `AppearanceSettings` 的每一个键都必须在 `settings.ts` 里被
 *     `appearanceSource.<key>` 显式读到（防止有人加字段只改类型不改读回）。
 *
 * 行尾：本地 LF / CI 检出 CRLF，读入即归一化（同 settings-save-contract 的做法）。
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string): string => readFileSync(join(here, relative), "utf8").replace(/\r\n?/gu, "\n");

const protocolSource = read("../shared/protocol.ts");
const settingsSource = read("settings.ts");

/** 取出 `export interface AppearanceSettings { … }` 的键集合（可选与必填一视同仁）。 */
function appearanceKeys(): string[] {
  const start = protocolSource.indexOf("export interface AppearanceSettings {");
  expect(start, "protocol.ts 里找不到 AppearanceSettings（改名了？此测试需要同步更新）").toBeGreaterThan(-1);
  const body = protocolSource.slice(start, protocolSource.indexOf("\n}", start));
  // 去掉块注释与行尾注释，只留 `name:` / `name?:` 形式的属性声明。
  const withoutComments = body.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
  return [...withoutComments.matchAll(/^\s{2}([A-Za-z0-9_]+)\??:/gmu)].map((match) => match[1]!);
}

/** 每个键各给一个能通过归一化的代表值（可选字段也必须给，否则「没读回」与「没给」分不清）。 */
const FULL_APPEARANCE: Record<string, unknown> = {
  theme: "dark",
  themePreset: "default",
  customCss: ":root { --chat-bg-image: url(bg.png); }",
  customCssAssets: { "bg.png": "data:image/png;base64,AAAA" },
  customThemes: [{ id: "custom-a", name: "A", css: ":root { --accent: red; }" }],
  customCssThemeId: "custom-a",
  tune: { density: "compact", radius: "round", chatStyle: "bubble" },
  wallpaperOpacity: { dark: 0.5 },
  bubbleOpacity: { dark: 0.6 },
  panelOpacity: { light: 0.7 },
  motion: false,
  blur: "on",
  showThinking: false,
  showGalleryWall: false
};

describe("AppearanceSettings 字段镜像契约", () => {
  const keys = appearanceKeys();

  it("解析出非空键集合，且含历史受害者（守卫测试本身的解析）", () => {
    expect(keys.length).toBeGreaterThan(8);
    for (const key of ["wallpaperOpacity", "bubbleOpacity", "panelOpacity", "blur", "tune"]) {
      expect(keys, `protocol 的 AppearanceSettings 里没有 ${key}（改字段名了？）`).toContain(key);
    }
  });

  it("带齐所有字段的原始配置过 migrateSettings 后逐键都还在（漏一个 = 下次写入即抹掉）", () => {
    const result = migrateSettings({ appearance: FULL_APPEARANCE }).settings.appearance as unknown as Record<string, unknown>;
    const missing = keys.filter((key) => !(key in result));
    expect(missing, `migrateSettings 漏读了：${missing.join(", ")}`).toEqual([]);
    // 值也必须原样穿过（不是碰巧存在一个空壳键）。
    expect(result.theme).toBe("dark");
    expect(result.customCss).toBe(FULL_APPEARANCE.customCss);
    expect(result.customThemes).toEqual(FULL_APPEARANCE.customThemes);
    expect(result.customCssThemeId).toBe("custom-a");
    expect(result.tune).toEqual({ density: "compact", radius: "round", chatStyle: "bubble" });
    expect(result.wallpaperOpacity).toEqual({ dark: 0.5 });
    expect(result.bubbleOpacity).toEqual({ dark: 0.6 });
    expect(result.panelOpacity).toEqual({ light: 0.7 });
    expect(result.blur).toBe("on");
    expect(result.motion).toBe(false);
    expect(result.showThinking).toBe(false);
    expect(result.showGalleryWall).toBe(false);
  });

  it("protocol 里每个键都在 settings.ts 里被 appearanceSource.<key> 显式读到", () => {
    const missing = keys.filter((key) => !new RegExp(`appearanceSource\\.${key}\\b`, "u").test(settingsSource));
    expect(missing, `settings.ts 没有读 appearanceSource.${missing.join(" / appearanceSource.")}`).toEqual([]);
  });
});

describe("透明度覆盖的读回口径", () => {
  it("保留有限数字并钳到 0–1，其余丢弃", () => {
    expect(normalizeOpacityOverrides({ light: 0.24, dark: 0.32 })).toEqual({ light: 0.24, dark: 0.32 });
    expect(normalizeOpacityOverrides({ light: 1.9, dark: -0.3 })).toEqual({ light: 1, dark: 0 });
    expect(normalizeOpacityOverrides({ dark: "0.5" })).toEqual({ dark: 0.5 });
    // 0 是合法值（背景透明度可以拖到 0），不能被当成「没设置」丢掉。
    expect(normalizeOpacityOverrides({ light: 0 })).toEqual({ light: 0 });
  });

  it("脏值 / 空对象 / 非对象一律不写字段", () => {
    expect(normalizeOpacityOverrides({ light: Number.NaN, dark: "abc" })).toBeUndefined();
    expect(normalizeOpacityOverrides({})).toBeUndefined();
    expect(normalizeOpacityOverrides(undefined)).toBeUndefined();
    expect(normalizeOpacityOverrides(null)).toBeUndefined();
    expect(normalizeOpacityOverrides("0.5")).toBeUndefined();
    expect(normalizeOpacityOverrides([])).toBeUndefined();
    // 只有非法键时不产生空对象（磁盘上保持干净）。
    expect("bubbleOpacity" in migrateSettings({ appearance: { theme: "dark", bubbleOpacity: { x: 1 } } }).settings.appearance).toBe(false);
  });

  it("气泡 / 面板透明度重启后可读回（回归：曾整段漏读）", () => {
    const roundTrip = migrateSettings({
      appearance: { theme: "dark", bubbleOpacity: { dark: 0.55 }, panelOpacity: { dark: 0.66 } }
    }).settings.appearance;
    expect(roundTrip.bubbleOpacity).toEqual({ dark: 0.55 });
    expect(roundTrip.panelOpacity).toEqual({ dark: 0.66 });
  });
});
