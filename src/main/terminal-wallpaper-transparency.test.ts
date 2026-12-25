import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 终端 / SSH 跟随「面板透明度」的接线契约（2026-12-04，用户报「外观里开了背景透明度，
 * 终端和 SSH 不生效」）。
 *
 * 现场根因有四层，缺一层就「代码写了但壁纸还是被挡死」：
 *  ① `.terminal-pane` / `.terminal-shell` / `.terminal-xterm` 自己的底色是不透明
 *     `--code-surface`，根本没进壁纸模式的半透明规则；
 *  ② xterm.css 把 `.xterm-viewport` 写死成 `background-color: #000`；
 *  ③ xterm.js 把 `theme.background` 以**内联** `style.backgroundColor` 写到
 *     `.xterm-scrollable-element`，普通规则压不过内联，必须 `!important`；
 *  ④ 终端夹在预览面板两层半透明底色中间，**三层 alpha 相乘**后终端实际不透明度会从
 *     60% 涨到 89%（Chromium 实测），所以祖先链必须先 `:has(.terminal-pane)` 清透。
 *
 * 另有一条**已实测的硬事实**（Chromium，2026-12-04）：`allowTransparency` 在 xterm 6.0.0
 * 的 bundle 里只出现在默认选项表，**没有任何消费点** —— 靠它开透明是无效的。所以本契约
 * 明确禁止再走「给 Terminal 传 allowTransparency」这条路，避免后人以为加个选项就够了。
 *
 * 为什么放在 main 侧：渲染端 tsconfig 没有 node 类型（不能 import node:fs），
 * 与 appearance-blur-wiring / preview-panel-transition-wiring 同一先例。
 */
describe("终端 / SSH 的壁纸模式透明度契约", () => {
  // 行尾归一化：CI（windows runner，core.autocrlf=true）会把源码检出成 CRLF。
  const read = (path: string): string => readFileSync(path, "utf8").replace(/\r\n?/gu, "\n");
  const styles = read(join(__dirname, "../renderer/src/styles.css"));
  // 注释里也写了这些选择器，断言前先剥掉，避免「注释里写了、代码里没有」也绿。
  const css = styles.replace(/\/\*[\s\S]*?\*\//gu, "");
  const xtermView = read(join(__dirname, "../renderer/src/components/XtermView.tsx"));

  /** 从选择器首项起取一条完整 CSS 块（按大括号配平）。 */
  function blockOf(header: string): string {
    const start = css.indexOf(header);
    if (start < 0) return "";
    let depth = 0;
    for (let index = css.indexOf("{", start); index >= 0 && index < css.length; index += 1) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") {
        depth -= 1;
        if (depth === 0) return css.slice(start, index + 1);
      }
    }
    return "";
  }

  const paneBlock = blockOf('[data-theme-wallpaper="true"] .terminal-pane');
  const innerBlock = blockOf('[data-theme-wallpaper="true"] .terminal-shell');

  it("终端外壳与 xterm 内部各层都在壁纸模式规则里", () => {
    expect(paneBlock).not.toBe("");
    expect(innerBlock).not.toBe("");
    // xterm 自带的两层不透明底色（viewport 写死 #000、scrollable 是内联 theme.background）
    expect(innerBlock).toContain('[data-theme-wallpaper="true"] .terminal-xterm');
    expect(innerBlock).toContain('[data-theme-wallpaper="true"] .terminal-xterm .xterm-viewport');
    expect(innerBlock).toContain('[data-theme-wallpaper="true"] .terminal-xterm .xterm-scrollable-element');
  });

  it("底色只由 .terminal-pane 一层承担，走 --terminal-bg 回落 --code-surface + --panel-alpha + 60% 下限", () => {
    // 用户拍板：终端底色不低于 60%（命令输出整屏文字，比侧栏更需要底色兜底）。
    expect(paneBlock).toMatch(/background:\s*color-mix\(in srgb, var\(--terminal-bg, var\(--code-surface\)\) max\(var\(--panel-alpha, 100%\), 60%\), transparent\)/u);
    // 内部层绝不能再带 alpha：七层嵌套全部上色会层层相乘（0.6^5 → 实测 99%，等于没做）。
    expect(innerBlock).toMatch(/background:\s*transparent\s*!important;/u);
    expect(innerBlock).not.toMatch(/color-mix/u);
  });

  it("祖先链先清透：否则预览面板两层半透明与终端底色相乘（实测 60% → 89%）", () => {
    const block = blockOf('[data-theme-wallpaper="true"] .content-preview-panel:has(.terminal-pane)');
    expect(block, "缺少祖先链清透规则").not.toBe("");
    expect(block).toContain('[data-theme-wallpaper="true"] .content-preview-body:has(.terminal-pane)');
    expect(block).toMatch(/background:\s*transparent;/u);
    // 清透必须限定在「当前 tab 就是终端」，否则会把 markdown / 图片预览的底色一起抽掉。
    expect(block).not.toMatch(/\.content-preview-body\s*\{/u);
  });

  it("内部层必须 !important：xterm.js 把 theme.background 写成内联样式，普通声明压不过", () => {
    expect(innerBlock).toMatch(/transparent\s*!important;/u);
  });

  it("SSH 次级条（操作条 / 文件抽屉 / 分隔条 / 文件面板 / 断线状态条）跟随面板透明度", () => {
    const block = blockOf('[data-theme-wallpaper="true"] .ssh-actions-bar');
    expect(block).not.toBe("");
    for (const selector of [".ssh-files-drawer", ".ssh-files-splitter", ".ssh-files", ".terminal-status-bar"]) {
      expect(block, `缺少 ${selector}`).toContain(`[data-theme-wallpaper="true"] ${selector}`);
    }
    expect(block).toMatch(/background:\s*color-mix\(in srgb, var\(--surface\) var\(--panel-alpha, 100%\), transparent\)/u);
  });

  it("连接中 / 指纹确认 / 密码卡的覆盖层底色跟随终端同一下限", () => {
    const block = blockOf('[data-theme-wallpaper="true"] .terminal-overlay');
    expect(block).toMatch(/background:\s*color-mix\(in srgb, var\(--terminal-bg, var\(--code-surface\)\) max\(var\(--panel-alpha, 100%\), 60%\), transparent\)/u);
  });

  it("不再依赖 xterm 的 allowTransparency（6.0.0 bundle 里无消费点，实测无效）", () => {
    expect(xtermView).not.toMatch(/allowTransparency/u);
  });
});
