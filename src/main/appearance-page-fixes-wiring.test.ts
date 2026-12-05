import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 外观页 bug 修复的接线契约（2026-12-05）。
 *
 * 外观页没有组件级测试（`AppearanceSettings.tsx` 依赖 store / IPC / matchMedia，渲染端
 * 单测成本高），而这批修的都是「一行写错就静默失效」的地方，所以用源码级断言钉住
 * ——与 theme-import-wiring / appearance-blur-wiring 同型。
 *
 * 每条都对应一个用户能复现的故障：
 *  ① 透明度复位对 0% 无效（真值判断把 0 当成「没设置」）；
 *  ② 编辑已存主题的 CSS → 资产作用域掉回草稿槽 → 壁纸 404（作用域改跟主题 id）；
 *  ③ 主题名输入框回车 = 隐式提交整页表单（保存并关掉整个设置弹窗）；
 *  ④ 删除「正在编辑」的主题连带清空文本域里的草稿 CSS；
 *  ⑤ 保存外观设置失败静默（弹窗已关、磁盘没写）。
 *
 * 行尾：本地 LF / CI 检出 CRLF，读入即归一化。
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string): string => readFileSync(join(here, relative), "utf8").replace(/\r\n?/gu, "\n");

const appearance = read("../renderer/src/AppearanceSettings.tsx");
const app = read("../renderer/src/App.tsx");
const store = read("../renderer/src/store.ts");
const general = read("../renderer/src/GeneralSettings.tsx");
const pane = read("../renderer/src/ConversationPane.tsx");
const protocol = read("../shared/protocol.ts");

describe("① 透明度复位：0% 也是合法覆盖值", () => {
  it("三个复位都用 typeof number 判空（不能写成真值判断）", () => {
    for (const key of ["wallpaperOpacity", "bubbleOpacity", "panelOpacity"]) {
      expect(
        appearance,
        `${key} 的复位仍然用真值判断（0% 时点了没反应）`
      ).toContain(`const current = settings.appearance.${key};\n    if (typeof current?.[opacityMode] !== "number") return;`);
    }
    expect(appearance).not.toMatch(/if \(!current\?\.\[opacityMode\]\) return;/u);
  });
});

describe("② 资产作用域跟编辑来源主题 id（改一个字符不再 404）", () => {
  it("协议层声明 customCssThemeId", () => {
    expect(protocol).toContain("customCssThemeId?: string;");
  });

  it("应用 / 保存 / 导入 / 清空 / 删除都维护 customCssThemeId", () => {
    expect(appearance).toContain("updateAppearance({ customCss: theme.css, customCssThemeId: theme.id })");
    expect(appearance).toContain("updateAppearance({ customThemes: nextThemes, customCssThemeId: nextTheme.id })");
    expect(appearance).toContain("updateAppearance({ customCss: result.css ?? \"\", customCssThemeId: undefined })");
    expect(appearance).toContain("updateAppearance({ customCss: \"\", customCssThemeId: undefined })");
    // 文本域只改 CSS，不动来源 id（改动后仍是「从该主题改出来的」）。
    expect(appearance).toContain("updateAppearance({ customCss: event.target.value })");
  });
});

describe("③ 主题名输入框的回车不再提交整页表单", () => {
  it("拦下 Enter 并改为保存当前主题", () => {
    expect(appearance).toMatch(/onKeyDown=\{\(event\) => \{ if \(event\.key === "Enter"\) \{ event\.preventDefault\(\); if \(customCss\.trim\(\)\) onSave\(\); \} \}\}/u);
  });
});

describe("④ 删除正在编辑的主题不连带清空草稿 CSS", () => {
  it("只按「当前生效 CSS 就是这条主题」判定 isLive", () => {
    expect(appearance).toContain("const isLive = settings.appearance.customCss === theme.css;");
    // 旧口径把 editingCustomThemeId 也算上，一删就清空编辑器。
    expect(appearance).not.toMatch(/const isActive = editingCustomThemeId === theme\.id/u);
  });
});

describe("⑤ 保存外观设置必须等主进程落盘", () => {
  it("await send 成功后才 onSaved，失败时留弹窗并提示", () => {
    expect(appearance).toContain("await window.piDesktop.send({ type: \"appearance.save\", appearance: nextSettings.appearance });");
    expect(appearance).toContain("setAppearanceSaveError(error instanceof Error ? error.message : \"保存外观设置失败\");");
    expect(appearance).toContain("{appearanceSaveError && <p className=\"form-error appearance-import-error\" role=\"alert\">{appearanceSaveError}</p>}");
    expect(appearance).toContain("disabled={appearanceSaving}");
    // 旧口径：void send + 立即 onSaved（磁盘写失败时用户只看到「保存成功、重启就没了」）。
    expect(appearance).not.toMatch(/void window\.piDesktop\.send\(\{ type: "appearance\.save", appearance: nextSettings\.appearance \}\);\n    onSaved\(nextSettings\);/u);
  });
});

describe("⑥ 弹窗打开期间的关闭与草稿隔离", () => {
  it("Ctrl+, 与其它关闭出口都走 SettingsDialog 的回滚 closeSettings", () => {
    // App 侧唯一出口是 dismissSettings（内部优先调弹窗注册的 close）。
    expect(app).toContain("const dismissSettings = useCallback((): void => {");
    expect(app).toContain("if (closeSettingsDialogRef.current) closeSettingsDialogRef.current();");
    expect(app).toContain("if (settingsOpenRef.current) dismissSettings();");
    // 代码行里只允许两处 setSettingsOpen(false)：dismissSettings 的兜底（弹窗已卸载）
    // 与 SettingsDialog 的 onClose 回调（由 closeSettings 触发）。其它出口必须走 dismissSettings。
    const codeLines = app.split("\n").filter((line) => line.includes("setSettingsOpen(false)") && !line.trim().startsWith("//") && !line.trim().startsWith("*"));
    expect(codeLines, "App 里仍有绕过回滚的 setSettingsOpen(false)").toHaveLength(2);
    expect(codeLines.some((line) => line.includes("onClose={() => {"))).toBe(true);
    expect(codeLines.some((line) => line.includes("else { setSettingsOpen(false);"))).toBe(true);
  });

  it("弹窗关闭时 appearance 回到已落盘那份", () => {
    expect(app).toContain("restored.appearance = structuredClone(committedAppearanceRef.current);");
  });

  it("弹窗外的 settings.save / appearance.save 只提交已落盘外观", () => {
    expect(app).toContain("appearance: committedAppearance() ?? next.appearance");
    expect(app).toContain("const base = committedAppearance() ?? settings.appearance;");
    expect(general).toContain("const committed = committedAppearance();");
    expect(pane).toContain("appearance: committedAppearance() ?? nextSettings.appearance");
  });

  it("主进程回推权威设置时不覆盖弹窗里的外观草稿", () => {
    expect(store).toContain("import { appearanceCommitOpen, committedAppearance } from \"./lib/appearance-commit\";");
    expect(store).toContain("set({ settings: appearanceCommitOpen() && committedAppearance() ? { ...message.settings, appearance: live.appearance } : message.settings });");
  });

  it("只有真的带着 appearance 落盘才推进已落盘外观", () => {
    expect(app).toContain("markSettingsSaved(nextSettings, { appearanceSaved: true })");
    expect(app).toContain("if (options.appearanceSaved === true) {");
  });
});

describe("⑦ 预览如实反映外观能力（2026-12-05 改造）", () => {
  const css = read("../renderer/src/styles.css");

  it("预览里有真实的 assistant 气泡壳（气泡透明度 / 阅读形态才看得到）", () => {
    expect(appearance).toContain('<article className="message message-assistant" data-role="assistant">');
    expect(appearance).toContain('<div className="message-body message-bubble" data-part="bubble">');
    expect(css).toContain(".theme-preview-body .message-assistant .message-body");
  });

  it("预览里有迷你侧栏与输入框骨架（面板透明度才看得到）", () => {
    expect(appearance).toContain('className="theme-preview-sidebar"');
    expect(appearance).toContain('className="theme-preview-composer"');
    expect(css).toContain("--panel-bg-sidebar, var(--surface-muted)");
    expect(css).toContain("--panel-bg-composer, var(--surface)");
  });

  it("预览渲染主题装饰层（--pi-layer-* / --pi-overlay-*）", () => {
    expect(appearance).toContain("collectThemeLayers(appearance.customCss)");
    expect(appearance).toContain('className="theme-preview-layer" data-theme-layer={name} data-layer-kind={kind}');
    expect(css).toContain('.theme-preview-pane > .theme-preview-layer[data-layer-kind="overlay"] { z-index: 3; }');
  });

  it("预览写进生效的阅读形态，并注入同一套 chatStyle 覆盖", () => {
    expect(appearance).toContain("const chatStyle = resolveEffectiveChatStyle(appearance);");
    expect(appearance).toContain("data-ui-chat-style={chatStyle}");
    expect(appearance).toContain('chatStyleOverrideCss(chatStyle, ".theme-preview-scope[data-theme-custom]")');
  });

  it("预览正文与回调稳定（RichContent 的 memo 生效，拖滑块不再全量重渲染）", () => {
    expect(appearance).toContain("const PREVIEW_CONTENT = `");
    expect(appearance).toContain("onOpenArtifact={previewOpenArtifact}");
    expect(appearance).not.toContain("onOpenArtifact={() => undefined}");
    expect(appearance).toContain("const previewCss = useMemo(");
    expect(appearance).toContain("const layers = useMemo(");
  });
});
