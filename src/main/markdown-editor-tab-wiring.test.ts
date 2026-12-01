import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 编辑器 Tab 键的组件接线契约（2026-12-02，见 lib/markdown-tab.ts 的模块注释）。
 *
 * 为什么单列一份：行为层在 `renderer/src/lib/markdown-tab.test.ts`（happy-dom 里钉
 * 判定与光标处理），但「Vditor 的 tab 选项」「keydown 挂在 host 的捕获阶段」「Esc
 * 逃生口」这三处只能从组件源码上看——它们任一处被删掉，用户看到的症状就回到「按
 * Tab 焦点跳走」或「Tab 插入正常但列表不缩进」，而单测不会红（同 markdown-editor-dark
 * 的源码断言先例：renderer 侧的 tsconfig 没有 node 类型，读文件只能放在 src/main）。
 */
const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "../renderer/src/components/MarkdownEditor.tsx"), "utf8").replace(/\r\n/gu, "\n");

describe("Markdown 编辑器 Tab 接线", () => {
  it("Vditor 用 tab 选项让正文/代码块插缩进，而不是把焦点交给浏览器", () => {
    // Vditor 的 fixTab / fixCodeBlock 都要求 options.tab 有值，否则直接放行。
    expect(source).toContain("tab: EDITOR_TAB_INDENT");
  });

  it("Tab 接管挂在 host 的捕获阶段，且在卸载时摘掉", () => {
    // 捕获阶段必须早于 Vditor 绑在编辑元素上的 keydown（列表缩进要先把光标归位再重放）。
    expect(source).toContain('el.addEventListener("keydown", onTabKeyDown, true)');
    expect(source).toContain('el.removeEventListener("keydown", onTabKeyDown, true)');
    expect(source).toContain('el.querySelector<HTMLElement>(".vditor-ir .vditor-reset")');
  });

  it("Esc 是键盘逃生口（Tab 被缩进占用后仍能离开编辑区）", () => {
    expect(source).toMatch(/esc: \(\) => \{\s*vditorRef\.current\?\.blur\(\);\s*\}/u);
  });
});
