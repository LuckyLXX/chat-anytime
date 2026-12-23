import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 设置页保存不自动关闭弹窗（2026-12-15，用户反馈「CA 设置页点保存会直接关闭页面」）。
 *
 * 需求：通用 / 模型服务 / 外观三页点「保存」只落盘 + 刷新回滚基线，弹窗留在原地，
 * 关闭只由手动出口（右上 X / Ctrl+, / 取消）触发；保存成功后在当前页脚亮一句
 * 「已保存」给确认（弹窗不再自动关，没反馈用户会以为没生效）。
 *
 * 为什么用源码断言：SettingsDialog 在 App.tsx 里，渲染要整套 store/IPC 假件；
 * 这三处 onSaved 都是内联回调，改回 `onClose()` 的表现是「保存后弹窗突然消失」，
 * 这里把口径钉死，避免以后又被顺手加回去。
 *
 * 行尾：本地 LF / CI 检出 CRLF，读入即归一化。
 */
const read = (relative: string): string => readFileSync(join(__dirname, relative), "utf8").replace(/\r\n?/gu, "\n");

const app = read("../renderer/src/App.tsx");
const general = read("../renderer/src/GeneralSettings.tsx");
const appearance = read("../renderer/src/AppearanceSettings.tsx");
const model = read("../renderer/src/ModelSettings.tsx");
const css = read("../renderer/src/styles.css");

describe("设置页保存不自动关闭弹窗（2026-12-15）", () => {
  it("通用 / 模型 / 外观三页的 onSaved 只刷新回滚基线，不调用 onClose", () => {
    // 旧口径：markSettingsSaved(...); onClose(); 保存即关弹窗。
    expect(app).not.toMatch(/markSettingsSaved\([^\n]*\); onClose\(\);/u);
    expect(app).toContain("onSaved={(nextSettings) => { markSettingsSaved(nextSettings, { appearanceSaved: true }); }} onDraftCommitted={(nextSettings) => markSettingsSaved(nextSettings)} onCancel={closeSettings} /> : activeTab === \"models\" ?");
    expect(app).toContain("onSaved={(nextSettings) => { markSettingsSaved(nextSettings); }} onDraftCommitted={(nextSettings) => markSettingsSaved(nextSettings)} onCancel={closeSettings} /> : activeTab === \"agents\" ?");
    expect(app).toContain("onSaved={(nextSettings) => { markSettingsSaved(nextSettings, { appearanceSaved: true }); }} onThemeApplied=");
  });

  it("关闭仍只有手动出口：右上 X 走 closeSettings，弹窗关闭时回滚草稿", () => {
    expect(app).toContain("title=\"关闭设置\" aria-label=\"关闭设置\" onClick={closeSettings}");
    expect(app).toContain("restored.appearance = structuredClone(committedAppearanceRef.current);");
    expect(app).toContain("const dismissSettings = useCallback((): void => {");
  });

  it("三个保存页保存成功后原地亮「已保存」提示，自动熄灭交给 useSavedHint", () => {
    for (const source of [general, model, appearance]) {
      expect(source).toContain("import { useSavedHint } from \"./lib/saved-hint\";");
      expect(source).toContain("useSavedHint()");
      expect(source).toContain("data-role=\"saved-hint\"");
      expect(source).toContain("已保存");
    }
    // 保存成功前先清掉上一次提示（模型页 catch 里 clearSaved），避免失败时还挂着「已保存」。
    expect(model).toContain("clearSaved();");
    expect(css).toContain(".settings-dialog .settings-saved-hint {");
    expect(css).toContain("color: var(--success);");
  });
});
