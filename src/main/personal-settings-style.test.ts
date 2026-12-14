import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 个人总控页复选框样式契约（源码断言型测试，2026-12-01）。
 *
 * 背景：用户反馈路由卡「启用 Git Worktree 并行隔离」的勾选框是浏览器原生方块（深色主题下
 * 发土黄），完全没跟主题走。根因是**特异性**而不是缺少规则：
 *   - .settings-dialog label (0,1,1) 压过 .personal-route-worktree-toggle 裸类 (0,1,0)，
 *     行被打回 grid + 15px/18px 外边距（方块独占一行、文字掉下一行）；
 *   - .settings-dialog input (0,1,1) 本意是输入框，却连 checkbox 一起命中，勾选框被拉成
 *     38px 高、满宽、带输入框边框与底色的大方块。
 *
 * 为什么不写成渲染测试：happy-dom 不加载外部样式表、也不做真实层叠计算，量不出 38px→14px
 * 这种回归。真实效果 2026-12-01 已用应用同款 DOM + 真实 styles.css 在 Chromium 里实测过
 * 深色/浅色两套主题（方框与文字首行光学居中，误差 < 0.3px）。这里只钉「页面前缀与自绘规则
 * 还在」，防未来重构时静默删掉——与 agent-settings-style.test.ts 同一路数。
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../renderer/src/styles.css"), "utf8");

/** 取包含指定片段的那条规则（从片段起点到本块收尾的 `}`）。 */
function ruleAround(needle: string): string {
  const start = css.indexOf(needle);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  if (open < 0 || close < 0) return "";
  return css.slice(start, close + 1);
}

describe("个人总控页复选框样式契约", () => {
  it("勾选行必须带 .personal-settings 前缀并保持 flex 行内布局", () => {
    const block = ruleAround(".personal-settings .personal-route-worktree-toggle {");
    expect(block, "styles.css 里必须存在 .personal-settings .personal-route-worktree-toggle 规则").not.toBe("");
    // 裸类 (0,1,0) 会被 .settings-dialog label 的 grid 打回，必须是带前缀的 flex 规则
    expect(block).toContain("display: flex");
    expect(block).toContain("align-items: flex-start");
    expect(block).toContain("margin: 6px 0 0");
  });

  it("复选框自绘 14px，不再吃 .settings-dialog input 的 38px / 满宽 / 输入框外观", () => {
    const block = ruleAround('.personal-settings .personal-route-worktree-toggle input[type="checkbox"]');
    expect(block, "复选框规则必须存在且带页面前缀").not.toBe("");
    expect(block).toContain("appearance: none");
    expect(block).toContain("width: 14px");
    expect(block).toContain("height: 14px");
    expect(block).toContain("flex: 0 0 auto");
    expect(block).toContain("border: 1px solid var(--border-strong)");
    expect(block).toContain("background: var(--surface-input)");
  });

  it("选中态用主题色实心，勾色取 --surface（跟随 accent 明度自动取反）", () => {
    const checked = ruleAround('.personal-settings .personal-route-worktree-toggle input[type="checkbox"]:checked');
    expect(checked).toContain("background: var(--accent)");
    expect(checked).toContain("border-color: var(--accent)");
    const mark = ruleAround('.personal-settings .personal-route-worktree-toggle input[type="checkbox"]:checked::after');
    expect(mark).toContain("border-right-color: var(--surface)");
  });

  it("同页「对外单一 Bot 入口」的通道开关共用同一套自绘规则", () => {
    expect(css).toContain('.personal-settings .personal-channel-switch input[type="checkbox"]');
    const label = ruleAround(".personal-settings .personal-channel-switch {");
    expect(label, "通道开关行也必须是带前缀的 flex 规则（否则勾选框掉到文字上方）").toContain("display: flex");
  });

  it("已学习的派单偏好折叠区选择器均带 .personal-settings 页面前缀", () => {
    const toggle = ruleAround(".personal-settings .personal-intel-toggle {");
    expect(toggle).toContain("display: flex");
    expect(css).toContain(".personal-settings .personal-intel-list {");
    expect(css).toContain(".personal-settings .personal-intel-agent-pill.is-warn {");
  });
});
