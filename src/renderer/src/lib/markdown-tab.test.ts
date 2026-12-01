// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { EDITOR_TAB_INDENT, handleEditorTabKeydown, planEditorTab } from "./markdown-tab";

/**
 * 编辑区 Tab 键行为（2026-12-02，用户报「右侧 Markdown 编辑器里按 Tab 焦点跳到全局
 * 按钮上，正文不缩进」）。
 *
 * 根因在 Vditor 侧，两条门都漏：`fixList` 只在「光标在列表项第零字符」或「有选区」
 * 时才缩进，光标停在列表项文字中间时直接放行；`fixTab`（正文）/`fixCodeBlock`（代码块）
 * 都要求 `options.tab` 有值，默认没有。于是 Tab 落到浏览器原生行为 = 移走焦点。
 *
 * 这里钉住的是我们补的那一层：焦点在编辑区内才接管、列表项整项缩进、正文按层反缩进、
 * 有选区时不删内容；焦点在编辑区外时一个字节都不拦（原生焦点可达性不受影响）。
 * 「重放 Tab 给 Vditor」这一步用假的 Vditor 监听验证（它收到事件时光标必须在 li 起点），
 * 真实缩进效果由 Vditor + Lute 负责，见 2026-12 迭代记录的手工验收记录。
 */

interface Fixture {
  host: HTMLDivElement;
  editor: HTMLElement;
  /** 假 Vditor：收到 keydown 时记录「光标是否在 li 起点」 */
  seen: { shiftKey: boolean; caretAtListStart: boolean; offsetInList: number }[];
}

function textOffsetOf(node: Node, offset: number, root: Node): number {
  if (node === root) {
    let sum = 0;
    for (let index = 0; index < offset && index < root.childNodes.length; index += 1) {
      sum += root.childNodes[index]!.textContent?.length ?? 0;
    }
    return sum;
  }
  let total = 0;
  const walker = document.createTreeWalker(root, 4 /* SHOW_TEXT */);
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (current === node) return total + offset;
    total += current.nodeValue?.length ?? 0;
  }
  return -1;
}

function caretOffsetIn(li: Element): number {
  const selection = document.getSelection()!;
  const range = selection.getRangeAt(0);
  return textOffsetOf(range.startContainer, range.startOffset, li);
}

/** 搭一个「host(捕获) → editor(目标) → 假 Vditor 监听」的三层结构，与组件接线一致。 */
function fixture(html: string): Fixture {
  const host = document.createElement("div");
  host.innerHTML = `<div class="vditor-ir"><pre class="vditor-reset" contenteditable="true">${html}</pre></div>`;
  document.body.replaceChildren(host);
  const editor = host.querySelector<HTMLElement>(".vditor-reset")!;
  const seen: Fixture["seen"] = [];
  editor.addEventListener("keydown", (event) => {
    const selection = document.getSelection()!;
    const range = selection.getRangeAt(0);
    const element = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : (range.startContainer as HTMLElement);
    const li = element?.closest("li") ?? null;
    seen.push({
      shiftKey: (event as KeyboardEvent).shiftKey,
      caretAtListStart: li !== null && caretOffsetIn(li) === 0,
      offsetInList: li ? caretOffsetIn(li) : -1,
    });
  });
  host.addEventListener("keydown", (event) => { handleEditorTabKeydown(event, editor); }, true);
  return { host, editor, seen };
}

function setCaret(node: Node, offset: number): void {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function pressTab(target: HTMLElement, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

const LIST_HTML = [
  '<ul data-marker="-" data-block="0">',
  '<li data-marker="-">一</li>',
  '<li data-marker="-">二</li>',
  '<li data-marker="-">三</li>',
  "</ul>",
  '<p data-block="0">正文段落</p>',
  '<div data-block="0" data-type="code-block"><code class="language-js">line one\nline two\n</code></div>'
].join("");

describe("planEditorTab 判定", () => {
  it("只有编辑区内的裸 Tab 才接管；其他键与组合键全放行", () => {
    const { editor } = fixture(LIST_HTML);
    const li = editor.querySelector("li")!;
    setCaret(li.firstChild!, 1);

    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Enter" }), editor)).toBe("ignore");
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true }), editor)).toBe("ignore");
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab", metaKey: true }), editor)).toBe("ignore");
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab", altKey: true }), editor)).toBe("ignore");
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab" }), null)).toBe("ignore");
  });

  it("焦点在编辑区外时不接管（原生焦点导航不受影响）", () => {
    const { editor } = fixture(LIST_HTML);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    // 选区仍留在旧位置，但目标元素在编辑区外：判定按选区走，故先清空选区
    document.getSelection()!.removeAllRanges();
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab" }), editor)).toBe("ignore");
  });

  it("列表项：Tab→整项缩进，Shift+Tab→反缩进（与光标在行内哪个位置无关）", () => {
    const { editor } = fixture(LIST_HTML);
    const li = editor.querySelector("li")!;
    setCaret(li.firstChild!, 1);
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab" }), editor)).toBe("list-indent");
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true }), editor)).toBe("list-outdent");
  });

  it("正文/代码块：Tab→插缩进，Shift+Tab→反缩进", () => {
    const { editor } = fixture(LIST_HTML);
    const paragraph = editor.querySelector("p")!;
    setCaret(paragraph.firstChild!, 1);
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab" }), editor)).toBe("text-indent");
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true }), editor)).toBe("text-outdent");
  });

  it("多选跨列表项交给 Vditor 原生处理，表格单元格与代码块语言标记一律不接管", () => {
    const { editor } = fixture(
      [
        '<ul data-marker="-" data-block="0"><li data-marker="-">甲</li><li data-marker="-">乙</li></ul>',
        '<table><tbody><tr><td>格</td><td>子</td></tr></tbody></table>',
        '<div data-block="0" data-type="code-block"><span data-type="code-block-info">js</span><code>a</code></div>'
      ].join("")
    );
    const items = editor.querySelectorAll("li");
    const range = document.createRange();
    range.setStart(items[0]!.firstChild!, 0);
    range.setEnd(items[1]!.firstChild!, 1);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab" }), editor)).toBe("ignore");

    setCaret(editor.querySelector("td")!.firstChild!, 0);
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab" }), editor)).toBe("ignore");

    setCaret(editor.querySelector('[data-type="code-block-info"]')!.firstChild!, 0);
    expect(planEditorTab(new KeyboardEvent("keydown", { key: "Tab" }), editor)).toBe("ignore");
  });
});

describe("列表项 Tab：归位光标 → 重放给 Vditor → 还原光标", () => {
  it("光标在列表项文字中间时，重放的事件里光标必须落在 li 起点（Vditor 的 isFirst 条件）", () => {
    const { editor, seen } = fixture(LIST_HTML);
    const items = editor.querySelectorAll("li");
    setCaret(items[2]!.firstChild!, 1);
    const event = pressTab(editor);

    expect(event.defaultPrevented).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.caretAtListStart).toBe(true);
    expect(seen[0]?.shiftKey).toBe(false);
    // 重放完成后光标回到按 Tab 之前的位置
    expect(caretOffsetIn(items[2]!)).toBe(1);
  });

  it("Shift+Tab 重放的是 shiftKey 版本（反缩进），光标同样还原", () => {
    const { editor, seen } = fixture(LIST_HTML);
    const items = editor.querySelectorAll("li");
    setCaret(items[1]!.firstChild!, 1);
    const event = pressTab(editor, true);

    expect(event.defaultPrevented).toBe(true);
    expect(seen[0]?.shiftKey).toBe(true);
    expect(caretOffsetIn(items[1]!)).toBe(1);
  });

  it("Vditor 改变了列表结构（li 被重建）后，光标按字符偏移落回新 li", () => {
    const { editor } = fixture(LIST_HTML);
    const items = editor.querySelectorAll("li");
    const target = items[2]!;
    // 假 Vditor：真正缩进时 li 会被搬进新的嵌套 <ul>（元素重建、文本不变），
    // 并且像 setRangeByWbr 那样把光标重新放回新 li 里。
    editor.addEventListener(
      "keydown",
      () => {
        const nested = document.createElement("ul");
        const moved = target.cloneNode(true) as HTMLElement;
        nested.appendChild(moved);
        target.parentElement?.insertBefore(nested, target);
        target.remove();
        setCaret(moved.firstChild!, 0);
      },
      false
    );
    setCaret(target.firstChild!, 1);
    pressTab(editor);

    const moved = editor.querySelectorAll("li")[2]!;
    expect(moved.textContent).toBe("三");
    expect(caretOffsetIn(moved)).toBe(1);
  });
});

describe("正文/代码块 Shift+Tab：退掉行首一层缩进", () => {
  it("删掉行首 tab，光标前移一位（内容其余部分不动）", () => {
    const { editor } = fixture('<p data-block="0">\t\t缩进行</p>');
    const text = editor.querySelector("p")!.firstChild!;
    setCaret(text, 2);
    const event = pressTab(editor, true);

    expect(event.defaultPrevented).toBe(true);
    expect(editor.querySelector("p")!.textContent).toBe("\t缩进行");
    expect(document.getSelection()!.anchorOffset).toBe(1);
  });

  it("行首四个空格算一层；光标停在缩进段里时落回行首", () => {
    const { editor } = fixture('<p data-block="0">    缩进行</p>');
    const text = editor.querySelector("p")!.firstChild!;
    setCaret(text, 2);
    pressTab(editor, true);

    expect(editor.querySelector("p")!.textContent).toBe("  缩进行");
    expect(document.getSelection()!.anchorOffset).toBe(0);
  });

  it("代码块里只退光标所在行的缩进，别的行不动", () => {
    const { editor } = fixture('<div data-block="0" data-type="code-block"><code>    one\n  two\n</code></div>');
    const code = editor.querySelector("code")!.firstChild!;
    setCaret(code, 13); // 第二行「  two」的末尾、换行之前
    pressTab(editor, true);

    expect(editor.querySelector("code")!.textContent).toBe("    one\ntwo\n");
  });

  it("行首没有缩进时什么都不改，但焦点留在编辑区（不 preventDefault 例外）", () => {
    const { editor } = fixture('<p data-block="0">无缩进正文</p>');
    const text = editor.querySelector("p")!.firstChild!;
    setCaret(text, 2);
    const event = pressTab(editor, true);

    expect(event.defaultPrevented).toBe(true);
    expect(editor.querySelector("p")!.textContent).toBe("无缩进正文");
    expect(document.getSelection()!.anchorOffset).toBe(2);
  });
});

describe("正文 Tab：交给 Vditor 插缩进，但有选区时不删内容", () => {
  it("非空选区只折叠到起点，不 preventDefault（插缩进由 Vditor 的 fixTab 完成）", () => {
    const { editor } = fixture('<p data-block="0">abcd</p>');
    const text = editor.querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 4);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const event = pressTab(editor);

    expect(event.defaultPrevented).toBe(false);
    // 选中文字没被替换掉（Vditor 的 fixTab 会 extractContents，必须先把选区折叠）
    expect(editor.querySelector("p")!.textContent).toBe("abcd");
    expect(selection.isCollapsed).toBe(true);
    expect(selection.anchorOffset).toBe(2);
  });

  it("缩进字符是 tab（与 Vditor 的 tab 选项一致）", () => {
    expect(EDITOR_TAB_INDENT).toBe("\t");
  });
});

