import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 作品墙表单字段（.field）样式契约（源码断言型测试，2026-12-04）。
 *
 * 背景：用户报「作品墙页面 UI 没适配」。根因是**裸 `.field` 在作品墙作用域没有任何规则**——
 * 全库只有 `.extension-ui-dialog form .field` 与 `.ssh-host-form .field` 两种带前缀写法，
 * 于是「作品市场连接卡」与「分享/导入作品包弹窗」里的标签落回 16px 正文、输入框/下拉/文本域
 * 全部是浏览器原生外观（直角、深灰描边、暗色下白底），跟同屏的卡片、按钮完全不是一套皮。
 *
 * 为什么不写成渲染测试：happy-dom 不加载外部样式表、也不做真实层叠计算，量不出「标签 16px→11px」
 * 「输入框原生→32px 带圆角」这种回归。真实效果 2026-12-04 已用真实 styles.css + 应用同款 DOM
 * 在 Chromium 里深/浅两套主题目视验收过。这里只钉规则还在，防未来重构时静默删掉——与
 * personal-settings-style.test.ts / agent-settings-style.test.ts 同一路数。
 *
 * 读入统一把 CRLF 归一为 LF（无 .gitattributes，Windows 检出可能是 CRLF，跨行断言会红）。
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../renderer/src/styles.css"), "utf8").replace(/\r\n?/gu, "\n");

/** 取包含指定片段的那条规则（从片段起点到本块收尾的 `}`）。 */
function ruleAround(needle: string): string {
  const start = css.indexOf(needle);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  if (open < 0 || close < 0) return "";
  return css.slice(start, close + 1);
}

describe("作品墙表单字段（.field）样式契约", () => {
  it("两个作用域的 .field 必须是带前缀的 grid 字段行（11px 次级标签、零外边距）", () => {
    const block = ruleAround(".gallery-market-form .field, .gallery-package-dialog .field {");
    expect(block, "styles.css 里必须存在作品墙作用域的 .field 规则").not.toBe("");
    expect(block).toContain("display: grid");
    expect(block).toContain("gap: 5px");
    expect(block).toContain("margin: 0");
    expect(block).toContain("font-size: 11px");
    // 标签不能吃浏览器默认的 16px 正文字号。
    const label = ruleAround(".gallery-market-form .field > label, .gallery-package-dialog .field > label {");
    expect(label, "字段标签必须有显式字号").toContain("font-size: 11px");
  });

  it("输入框/下拉/文本域走全站表单基准（32px、border-strong、6px 圆角、surface-input 底）", () => {
    const block = ruleAround(".gallery-market-form .field input:not([type=\"checkbox\"]):not([type=\"radio\"]), .gallery-market-form .field select");
    expect(block, "字段控件规则必须存在").not.toBe("");
    expect(block).toContain("height: 32px");
    expect(block).toContain("border: 1px solid var(--border-strong)");
    expect(block).toContain("border-radius: 6px");
    expect(block).toContain("background: var(--surface-input)");
    expect(block).toContain("font-size: 12px");
    // 勾选框/单选框不能被输入框外观拉成大方块（与 .settings-dialog input 的历史坑同源）。
    expect(block).toContain(":not([type=\"checkbox\"]):not([type=\"radio\"])");
  });

  it("聚焦描边走主题色，占位符走 text-muted（不是浏览器默认灰）", () => {
    expect(ruleAround(".gallery-market-form .field input:not([type=\"checkbox\"]):not([type=\"radio\"]):focus")).toContain("border-color: var(--accent)");
    expect(ruleAround(".gallery-market-form .field ::placeholder, .gallery-package-dialog .field ::placeholder {")).toContain("color: var(--text-muted)");
  });

  it("文本域保留可拖拽高度，行内 code 带底色，帮助按钮不被 grid 拉成通栏", () => {
    const textarea = ruleAround(".gallery-market-form .field textarea, .gallery-package-dialog .field textarea {");
    expect(textarea).toContain("resize: vertical");
    const code = ruleAround(".gallery-market-setup-card :not(pre) > code, .gallery-package-dialog :not(pre) > code {");
    expect(code, "行内 code 必须有底色（pre 内代码块除外）").toContain("background: var(--code-surface)");
    expect(ruleAround(".gallery-market-help > button {")).toContain("justify-self: start");
  });
});
