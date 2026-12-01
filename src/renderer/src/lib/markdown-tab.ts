/**
 * Markdown 编辑区（Vditor IR 模式）的 Tab / Shift+Tab 行为（2026-12-02，用户报「Tab
 * 跳到全局按钮上，正文里不缩进」）。
 *
 * 为什么会漏给浏览器——两条独立的门：
 * 1. 列表：Vditor 的 `fixList` 只在「光标落在列表项第零/第一字符」或「有非空选区」
 *    时才把 Tab 当缩进（内部变量 `isFirst`），光标停在列表项文字中间时它直接放行：
 *    既不 `preventDefault` 也不再处理，于是浏览器按原生 Tab 把焦点移走。
 *    （实测 IR 模式 `<li>三</li>` 光标偏移 1 按 Tab：`event.defaultPrevented === false`、
 *    markdown 不变、焦点离开编辑区。）
 * 2. 正文/代码块：`fixTab`（正文）与 `fixCodeBlock`（代码块）都要求 `options.tab` 有值，
 *    而 Vditor 的默认选项里没有它 ⇒ 正文里的 Tab 同样漏给浏览器。
 *
 * 这里的解法分两半：
 * - 调用方把 Vditor 的 `tab` 选项设成 `EDITOR_TAB_INDENT`，正文/代码块/标题里的 Tab
 *   交给 Vditor 自己插缩进（它走完整的 afterRender 管线，光标、undo、input 回调都对，
 *   我们不去抢）。真·组合键（Ctrl/Alt/Meta）、表格单元格、代码块语言标记一律不接管。
 * - 列表项的 Tab/Shift+Tab 由本模块接管：把光标临时归位到 `li` 起点再**重放一次**
 *   同一个 Tab 给 Vditor（这正是它 `isFirst` 认得的位置），缩进/反缩进仍由
 *    Vditor + Lute 完成（`<ul>` 嵌套、列表 marker、有序列表编号都由它保证正确），
 *    随后按「li 内字符偏移」把光标还原回按 Tab 之前的位置。这样列表项在任意位置
 *    按 Tab 都是「整项缩进一层」，与 Typora/Obsidian 的手感一致。
 *
 * 边界（不破坏编辑区外的焦点可达性）：
 * - 焦点不在编辑区（工具栏、侧栏、对话框）⇒ 一律 `ignore`，原生 Tab 不受影响。
 * - 列表反缩进 / 正文反缩进自己做（Vditor 的 shift+tab 两条分支都是 TODO），
 *   `preventDefault` 后焦点仍留在编辑区；正文里没有行首缩进可退则按「无操作」处理。
 * - 有非空选区时正文 Tab 只把选区折叠到起点，不删内容（Vditor 的 `fixTab` 会把整段
 *   选区替换成一个 tab 字符，那是数据丢失）。
 * - 键盘逃生口在组件层：Esc 让编辑区失焦（见 MarkdownEditor 的 `esc` 选项）。
 */

/** Vditor 的 `tab` 选项值：正文/代码块里按 Tab 插入的缩进字符。 */
export const EDITOR_TAB_INDENT = "\t";

/** 正文缩进「一层」最多退掉的空格数（手敲空格的文档用它对齐一次缩进）。 */
const OUTDENT_SPACE_UNIT = 4;

/** 本模块重放给 Vditor 的事件：重放时要跳过自己的接管，否则会无限递归。 */
let replaying = false;

export type EditorTabAction = "ignore" | "list-indent" | "list-outdent" | "text-indent" | "text-outdent";

/**
 * 判断这次 Tab 该走哪条路（纯判定，不改 DOM）。`editor` 是 Vditor IR 的 contenteditable
 * 元素（`.vditor-ir .vditor-reset`），为 null 说明编辑器还没就绪。
 */
export function planEditorTab(event: KeyboardEvent, editor: HTMLElement | null): EditorTabAction {
  if (!editor || replaying) return "ignore";
  if (event.key !== "Tab" || event.isComposing) return "ignore";
  // Ctrl/Alt/Meta+Tab 是系统/应用级切换，绝不拦。
  if (event.ctrlKey || event.metaKey || event.altKey) return "ignore";
  const range = selectionInEditor(editor);
  // 焦点不在编辑区（工具栏按钮、侧栏、对话框）⇒ 原生 Tab 行为保持原样。
  if (!range) return "ignore";
  // 表格单元格：Vditor 自己用 Tab 跳下一格、Shift+Tab 跳上一格。
  if (closestByTag(range.startContainer, "TD") || closestByTag(range.startContainer, "TH")) return "ignore";
  // 代码块的语言标记：Vditor 自己用 Tab 把光标送进代码块正文。
  if (closestByAttribute(range.startContainer, "data-type", "code-block-info")) return "ignore";
  if (closestByTag(range.startContainer, "LI")) {
    // 跨行的多选：Vditor 自己会把选中的列表项整体缩进/反缩进（`range.toString() !== ""`
    // 那条分支），别抢——抢了就只能缩进光标所在的那一项。
    if (!range.collapsed) return "ignore";
    return event.shiftKey ? "list-outdent" : "list-indent";
  }
  return event.shiftKey ? "text-outdent" : "text-indent";
}

/**
 * 执行判定结果，返回实际动作（供调用方决定是否需要 `preventDefault`）。
 *
 * 只有 `text-indent` 需要放行给 Vditor（它插缩进并自己 `preventDefault`）；其余动作
 * 自己完成，调用方必须同时 `preventDefault` + `stopPropagation`——不拦传播的话
 * Vditor 会拿着已被归位到 `li` 起点的光标再缩进一次（双重缩进）。
 */
export function applyEditorTab(action: EditorTabAction, editor: HTMLElement): EditorTabAction {
  switch (action) {
    case "list-indent":
    case "list-outdent":
      replayListTab(editor, action === "list-outdent");
      return action;
    case "text-outdent":
      outdentTextAtCaret(editor);
      return action;
    case "text-indent":
      collapseSelection(editor);
      return action;
    default:
      return "ignore";
  }
}

/**
 * 编辑区 keydown 的完整入口：判定 + 执行 + 决定是否拦住浏览器默认行为。
 * `editor` 为 null（编辑器尚未就绪/不是 IR 模式）时直接返回 `"ignore"`。
 */
export function handleEditorTabKeydown(event: KeyboardEvent, editor: HTMLElement | null): EditorTabAction {
  const action = editor ? planEditorTab(event, editor) : "ignore";
  if (!editor || action === "ignore") return "ignore";
  if (action === "text-indent") {
    // 交给 Vditor 的 fixTab / fixCodeBlock：它们会插缩进并 preventDefault。
    applyEditorTab(action, editor);
    return action;
  }
  event.preventDefault();
  event.stopPropagation();
  applyEditorTab(action, editor);
  return action;
}

/**
 * 列表项缩进/反缩进：光标归位到 `li` 起点 → 重放 Tab 给 Vditor → 光标还原。
 *
 * 为什么不让 Vditor 自己处理（若光标本来就在第零字符）也无所谓重放：`isFirst` 分支
 * 的 `listIndent` / `listOutdent` 只依赖 `li` 与它的前后兄弟，与光标在同一行哪个位置
 * 无关；而它完成后的光标位置由 `<wbr>` 决定（`li` 起点），我们按字符偏移还原即可。
 */
function replayListTab(editor: HTMLElement, outdent: boolean): void {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const li = closestByTag(range.startContainer, "LI");
  if (!li || !editor.contains(li)) return;

  const offset = textOffsetWithin(li, range.startContainer, range.startOffset);
  const atStart = doc.createRange();
  atStart.setStart(li, 0);
  atStart.collapse(true);
  selection.removeAllRanges();
  selection.addRange(atStart);

  replaying = true;
  try {
    // 合成事件：Vditor 的 keydown 监听不看 isTrusted，重放一次就是「在列表行首按 Tab」。
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: outdent, bubbles: true, cancelable: true })
    );
  } finally {
    replaying = false;
  }
  restoreListCaret(editor, offset);
}

/** 缩进/反缩进后，把光标按「li 内字符偏移」放回去（`li` 元素可能已被 Lute 重建）。 */
function restoreListCaret(editor: HTMLElement, offset: number): void {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const li = closestByTag(selection.getRangeAt(0).startContainer, "LI");
  if (!li) return;
  setCaretByTextOffset(li, offset);
}

/**
 * 正文/代码块反缩进：退掉光标所在行行首的一层缩进（与 Tab 插缩进对称）。
 *
 * 与 Tab 不同，这里不要求光标贴在缩进后面——「光标在这一行的哪里」都应该去掉行首
 * 缩进（VS Code / Typora 同惯例），所以按块内字符偏移算出行首的缩进段再删：
 * - 一层 = 一个 tab 字符，或最多 `OUTDENT_SPACE_UNIT` 个空格；
 * - 行首没缩进时什么都不改（焦点仍留在编辑区）；
 * - 删完按「原光标偏移 − 删掉的长度」还原光标（光标正在缩进段里则落到行首）。
 */
function outdentTextAtCaret(editor: HTMLElement): void {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  // 有选区时不猜意图：保持选区、什么都不改（焦点仍留在编辑区）。
  if (!range.collapsed) return;
  // 光标容器可能是文本节点，也可能是块元素（Vditor 自己插完内容后会把光标存成
  // 「元素 + 子节点下标」，例如 `(code, 3)`），两种都要算。
  const anchorElement =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  const block = anchorElement?.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, code, pre");
  if (!block || !editor.contains(block)) return;

  const toCaret = doc.createRange();
  toCaret.setStart(block, 0);
  toCaret.setEnd(range.startContainer, range.startOffset);
  const before = toCaret.toString();
  const lineHead = before.slice(before.lastIndexOf("\n") + 1);
  const indent = /^[\t ]+/u.exec(lineHead)?.[0] ?? "";
  if (!indent) return;

  const unit = indent.startsWith("\t") ? 1 : Math.min(indent.length, OUTDENT_SPACE_UNIT);
  const lineStart = before.length - lineHead.length;
  const from = textPositionAt(block, lineStart);
  const to = textPositionAt(block, lineStart + unit);
  if (!from || !to) return;
  const remove = doc.createRange();
  remove.setStart(from.node, from.offset);
  remove.setEnd(to.node, to.offset);
  remove.deleteContents();
  // 光标原位置在行首之后则前移 unit，落在被删的缩进里则回到行首。
  setCaretByTextOffset(block, Math.max(lineStart, before.length - unit));
}

/** 非空选区折叠到起点：让 Vditor 的 fixTab 在光标处插缩进，而不是把选中文字替换掉。 */
function collapseSelection(editor: HTMLElement): void {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (range.collapsed) return;
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** 编辑区内的当前选区；焦点不在编辑区时返回 null。 */
function selectionInEditor(editor: HTMLElement): Range | null {
  const selection = editor.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (range.startContainer !== editor && !editor.contains(range.startContainer)) return null;
  return range;
}

/** 从 `node` 向上找标签名为 `tag` 的祖先（含自身）。 */
function closestByTag(node: Node, tag: string): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  return element?.closest<HTMLElement>(tag) ?? null;
}

/** 从 `node` 向上找带指定属性值的祖先（含自身）。 */
function closestByAttribute(node: Node, name: string, value: string): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  return element?.closest<HTMLElement>(`[${name}="${value}"]`) ?? null;
}

/** 光标在 `root` 文本内容里的字符偏移（跨文本节点累加；命中不了容器就退化为末尾）。 */
function textOffsetWithin(root: HTMLElement, container: Node, offset: number): number {
  if (container === root) {
    let sum = 0;
    for (let index = 0; index < offset && index < root.childNodes.length; index += 1) {
      sum += root.childNodes[index]!.textContent?.length ?? 0;
    }
    return sum;
  }
  let total = 0;
  const walker = textWalker(root);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node === container) return total + offset;
    total += node.nodeValue?.length ?? 0;
  }
  return total;
}

/** 把光标放到 `root` 文本内容的第 `offset` 个字符处（越界则贴到末尾）。 */
function setCaretByTextOffset(root: HTMLElement, offset: number): void {
  const doc = root.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  const position = textPositionAt(root, offset);
  const range = doc.createRange();
  if (position) {
    range.setStart(position.node, position.offset);
  } else {
    range.setStart(root, root.childNodes.length);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** `root` 文本内容第 `offset` 个字符对应的 DOM 位置；越界返回 null。 */
function textPositionAt(root: HTMLElement, offset: number): { node: Node; offset: number } | null {
  let seen = 0;
  const walker = textWalker(root);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (seen + length >= offset) return { node, offset: Math.max(0, Math.min(length, offset - seen)) };
    seen += length;
  }
  return null;
}

function textWalker(root: Node): TreeWalker {
  const doc = root.ownerDocument ?? document;
  const view = doc.defaultView;
  const showText = view?.NodeFilter?.SHOW_TEXT ?? 4;
  return doc.createTreeWalker(root, showText);
}
