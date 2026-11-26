import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 自动化任务「新建 / 编辑定时规则」弹窗的样式契约（2026-11-26）。
 *
 * 起因（用户报「自动化任务的编辑页面 UI 样式没有保持统一，边框这些」）：弹窗里只给表单控件写了
 * `width/margin`，输入框 / 下拉 / 文本域全部落回**浏览器原生外观**——直角、深灰描边、暗色模式下
 * 一块灰底，跟同屏的卡片、按钮以及全站弹窗（`.settings-dialog` 的 1px `--border-strong` + 6px 圆角 +
 * `--surface-input` 底）完全不是一套皮；弹窗外框还写成 `--border-strong` + 私有阴影，与其它弹窗的
 * `1px var(--border)` + `var(--shadow-lg)` 也不一致。
 *
 * 这里钉住四件事，改动它们必须重新想一遍视觉口径：
 * ① 外框与标准弹窗同口径；② 控件走全站控件基准（含 checkbox 豁免与聚焦描边）；
 * ③ 下拉与「浏览…」按钮等高；④ 不再出现未定义的 `--border-soft` 裸引用
 * （`var()` 无 fallback 指向未定义变量时整条声明在计算值阶段作废——执行参数行的分隔线就是这么没的）。
 * 为什么放 main 侧：styles.css 在渲染端目录，tsconfig.web 无 node 类型，渲染端测试读不了文件。
 */
const read = (relative: string): string => readFileSync(join(__dirname, relative), "utf8").replace(/\r\n/gu, "\n");

/** 取一条规则（选择器原样匹配到 `{` 起、到第一个 `}` 止）的声明体。 */
function ruleBody(css: string, selector: string): string | undefined {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "u").exec(css);
  return match?.[1];
}

describe("automation dialog style contract", () => {
  const css = read("../renderer/src/styles.css");

  it("弹窗外框与标准弹窗同口径（1px --border + --shadow-lg + 容器圆角 token）", () => {
    const body = ruleBody(css, ".automation-dialog");
    expect(body).toBeDefined();
    expect(body).toContain("border: 1px solid var(--border);");
    expect(body).toContain("box-shadow: var(--shadow-lg);");
    expect(body).toContain("border-radius: var(--ui-container-radius, 10px);");
    // 反例：别的弹窗都是 --border，只有它会显深一档
    expect(body).not.toContain("border: 1px solid var(--border-strong);");
    expect(body).not.toMatch(/box-shadow: 0 22px 52px/u);
  });

  it("表单控件走全站控件基准：主题描边 + 控件圆角 + surface-input 底 + 12px 字号", () => {
    const body = ruleBody(css, ".automation-dialog-body input:not([type=\"checkbox\"]),\n.automation-dialog-body select,\n.automation-dialog-body textarea");
    expect(body).toBeDefined();
    expect(body).toContain("border: 1px solid var(--border-strong);");
    expect(body).toContain("border-radius: var(--ui-control-radius, 6px);");
    expect(body).toContain("background: var(--surface-input);");
    expect(body).toContain("color: var(--text);");
    expect(body).toContain("font-size: 12px;");
    expect(body).toContain("height: 32px;");
    // checkbox 必须豁免：`.automation-checkbox-row input[type="checkbox"]` 是 14px 方框
    expect(css).not.toMatch(/\.automation-dialog-body input,\n/u);
  });

  it("聚焦态有主题描边（原生 outline 已被关掉，不能再无反馈）", () => {
    const body = ruleBody(css, ".automation-dialog-body input:not([type=\"checkbox\"]):focus,\n.automation-dialog-body select:focus,\n.automation-dialog-body textarea:focus");
    expect(body).toBeDefined();
    expect(body).toContain("border-color: var(--accent);");
    expect(ruleBody(css, ".automation-dialog-body input:not([type=\"checkbox\"]),\n.automation-dialog-body select,\n.automation-dialog-body textarea")).toContain("outline: 0;");
  });

  it("工作区行两列等高：下拉与「浏览…」都是 32px", () => {
    const button = ruleBody(css, ".automation-workspace-field > button");
    expect(button).toContain("height: 32px;");
    expect(button).toContain("min-height: 32px;");
  });

  it("不再出现未定义的 --border-soft 裸引用（无 fallback 时整条声明作废）", () => {
    expect(css).not.toMatch(/var\(\s*--border-soft\s*\)/u);
  });
});
