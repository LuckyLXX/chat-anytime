import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, type ClipboardEvent, type KeyboardEvent, type MouseEvent } from "react";
import { fileVisualKind } from "./FileTypeIcon";
import {
  composerChipLabel,
  composerChipTooltip,
  createComposerChipId,
  detectInlineTriggerAtText,
  formatComposerChipToken,
  normalizeComposerSegments,
  type ComposerChip,
  type ComposerSegment
} from "../lib/composer-inline";

export interface ActiveInlineToken {
  kind: "mention" | "slash";
  query: string;
  /** 唯一标识本次触发（供 Escape 记忆已关闭用）。 */
  tokenKey: string;
  /** 光标是否恰好在 token 末尾（用于目录 → 键钻取判定）。 */
  caretAtEnd: boolean;
}

export interface AttachmentChipVisual {
  thumbnailSrc?: string;
  note?: string;
  tooltip?: string;
}

export interface ComposerInlineEditorHandle {
  focus(placeCaretAtEnd?: boolean): void;
  getSegments(): ComposerSegment[];
  setSegments(segments: readonly ComposerSegment[], focusEnd?: boolean): void;
  appendTextBlock(text: string, separator?: string, focusEnd?: boolean): void;
  insertChipsAtCaret(chips: readonly ComposerChip[], focus?: boolean): void;
  updateAttachmentChip(attachmentId: string, patch: { name?: string; badge?: string; tooltip?: string }): boolean;
  replaceAttachmentChipWithText(attachmentId: string, text: string): boolean;
  removeAttachmentChip(attachmentId: string): boolean;
  replaceActiveTokenWithChip(kind: "mention" | "slash", chip: ComposerChip): boolean;
  replaceActiveTokenWithText(kind: "mention" | "slash", replacement: string): boolean;
  getElement(): HTMLDivElement | null;
}

interface ActiveDomAnchor {
  kind: "mention" | "slash";
  query: string;
  tokenKey: string;
  startNode: Text;
  startOffset: number;
  endNode: Text;
  endOffset: number;
}

interface ComposerInlineEditorProps {
  initialSegments?: readonly ComposerSegment[];
  placeholder: string;
  disabled?: boolean;
  readOnly?: boolean;
  title?: string;
  ariaLabel?: string;
  onSegmentsChange(segments: ComposerSegment[]): void;
  onActiveTokenChange(token: ActiveInlineToken | undefined): void;
  onKeyDown?(event: KeyboardEvent<HTMLDivElement>): void;
  onPaste?(event: ClipboardEvent<HTMLDivElement>): void;
  onChipClick?(chip: ComposerChip, chipId: string): void;
  resolveAttachmentVisual?(attachmentId: string): AttachmentChipVisual | undefined;
  onSubmitRequest(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ZERO_WIDTH_SPACE = /\u200B/gu;

function createSvg(doc: Document, size: number, paths: string[], className?: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);
  for (const d of paths) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function createChipIconElement(doc: Document, chip: ComposerChip, visual?: AttachmentChipVisual): HTMLElement {
  const wrap = doc.createElement("span");
  wrap.setAttribute("aria-hidden", "true");
  if (chip.kind === "skill") {
    wrap.className = "composer-inline-chip-icon";
    wrap.appendChild(createSvg(doc, 12, [
      "M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"
    ]));
    return wrap;
  }
  if (chip.kind === "command") {
    wrap.className = "composer-inline-chip-icon";
    wrap.appendChild(createSvg(doc, 12, [
      "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"
    ]));
    return wrap;
  }
  if (chip.kind === "attachment") {
    if (chip.attachmentKind === "image") {
      wrap.className = "composer-inline-chip-icon composer-inline-chip-thumb-wrap";
      if (visual?.thumbnailSrc) {
        const img = doc.createElement("img");
        img.className = "composer-inline-chip-thumb";
        img.src = visual.thumbnailSrc;
        img.alt = "";
        wrap.appendChild(img);
      } else {
        wrap.appendChild(createSvg(doc, 13, [
          "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5Z",
          "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"
        ]));
      }
      return wrap;
    }
    if (chip.attachmentKind === "text") {
      wrap.className = "composer-inline-chip-icon is-pasted-text-icon";
      wrap.appendChild(createSvg(doc, 13, [
        "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
        "M14 2v4a2 2 0 0 0 2 2h4",
        "M10 9H8",
        "M16 13H8",
        "M16 17H8"
      ]));
      return wrap;
    }
    const visualKind = fileVisualKind(chip.relativePath || chip.name);
    wrap.className = `composer-inline-chip-icon file-type-glyph file-type-${visualKind}`;
    wrap.appendChild(createSvg(doc, 13, [
      "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
      "M14 2v4a2 2 0 0 0 2 2h4"
    ]));
    return wrap;
  }
  if (chip.entryKind === "directory") {
    wrap.className = "composer-inline-chip-icon";
    wrap.appendChild(createSvg(doc, 13, [
      "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
    ], "mention-folder-icon"));
    return wrap;
  }
  const visualKind = fileVisualKind(chip.relativePath);
  wrap.className = `composer-inline-chip-icon file-type-glyph file-type-${visualKind}`;
  wrap.appendChild(createSvg(doc, 13, [
    "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
    "M14 2v4a2 2 0 0 0 2 2h4"
  ]));
  return wrap;
}

function createChipElement(
  doc: Document,
  chip: ComposerChip,
  id: string,
  resolveAttachmentVisual?: (attachmentId: string) => AttachmentChipVisual | undefined
): HTMLSpanElement {
  const el = doc.createElement("span");
  const isFolder = chip.kind === "mention" && chip.entryKind === "directory";
  const visual = chip.kind === "attachment" ? resolveAttachmentVisual?.(chip.attachmentId) : undefined;
  const attachmentClasses = chip.kind === "attachment"
    ? ` attachment-chip is-attachment-${chip.attachmentKind}${chip.attachmentKind === "image" ? " is-image" : ""}`
    : "";
  el.className = `composer-skill-chip composer-inline-chip is-${chip.kind}${isFolder ? " is-folder" : ""}${attachmentClasses}`;
  el.contentEditable = "false";
  el.dataset.composerChip = "true";
  el.dataset.chipId = id;
  el.dataset.chipKind = chip.kind;
  el.dataset.chipName = chip.name;
  if (chip.kind === "mention") {
    el.dataset.chipPath = chip.relativePath;
    el.dataset.chipEntryKind = chip.entryKind;
  } else if (chip.kind === "attachment") {
    el.dataset.attachmentId = chip.attachmentId;
    el.dataset.attachmentKind = chip.attachmentKind;
    if (chip.relativePath) el.dataset.chipPath = chip.relativePath;
    if (chip.badge) el.dataset.chipBadge = chip.badge;
  }
  el.title = visual?.tooltip || composerChipTooltip(chip);

  el.appendChild(createChipIconElement(doc, chip, visual));

  const label = doc.createElement("strong");
  label.textContent = composerChipLabel(chip);
  el.appendChild(label);

  if (chip.kind === "attachment" && chip.badge) {
    const badge = doc.createElement("small");
    badge.className = "composer-inline-chip-badge";
    badge.textContent = chip.badge;
    el.appendChild(badge);
  }

  if (chip.kind === "attachment" && visual?.note) {
    const note = doc.createElement("small");
    note.className = "attachment-chip-note";
    note.textContent = visual.note;
    el.appendChild(note);
  }

  const removeBtn = doc.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = chip.kind === "attachment"
    ? "composer-inline-chip-remove attachment-chip-remove"
    : "composer-inline-chip-remove";
  removeBtn.dataset.chipRemove = "true";
  removeBtn.tabIndex = -1;
  removeBtn.title = chip.kind === "mention"
    ? "移除引用"
    : chip.kind === "skill"
      ? "取消 Skill"
      : chip.kind === "attachment"
        ? "移除附件"
        : "取消命令";
  removeBtn.setAttribute(
    "aria-label",
    chip.kind === "mention"
      ? `移除引用 ${chip.relativePath}`
      : chip.kind === "skill"
        ? `取消 Skill ${chip.name}`
        : chip.kind === "attachment"
          ? `移除 ${chip.name}`
          : `取消命令 ${chip.name}`
  );
  removeBtn.appendChild(createSvg(doc, 11, ["M18 6 6 18", "m6 6 12 12"]));
  el.appendChild(removeBtn);

  return el;
}

function readChipFromElement(el: HTMLElement): { id: string; chip: ComposerChip } | undefined {
  const kind = el.dataset.chipKind;
  const id = el.dataset.chipId || createComposerChipId();
  const name = el.dataset.chipName ?? "";
  if (kind === "skill" && name) return { id, chip: { kind: "skill", name } };
  if (kind === "command" && name) return { id, chip: { kind: "command", name } };
  if (kind === "mention") {
    const relativePath = el.dataset.chipPath ?? "";
    const entryKind = el.dataset.chipEntryKind === "directory" ? "directory" : "file";
    if (!relativePath) return undefined;
    return { id, chip: { kind: "mention", relativePath, name: name || relativePath, entryKind } };
  }
  if (kind === "attachment") {
    const attachmentId = el.dataset.attachmentId ?? "";
    const rawKind = el.dataset.attachmentKind;
    const attachmentKind = rawKind === "text" || rawKind === "image" || rawKind === "file" ? rawKind : undefined;
    if (!attachmentId || !attachmentKind) return undefined;
    const relativePath = el.dataset.chipPath || undefined;
    const badge = el.dataset.chipBadge || undefined;
    return {
      id,
      chip: {
        kind: "attachment",
        attachmentId,
        attachmentKind,
        name: name || relativePath || "附件",
        ...(relativePath ? { relativePath } : {}),
        ...(badge ? { badge } : {})
      }
    };
  }
  return undefined;
}

function isChipElement(node: Node | null | undefined): node is HTMLElement {
  return Boolean(node && node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).dataset.composerChip === "true");
}

function isSentinelBr(node: Node | null | undefined): node is HTMLBRElement {
  return Boolean(node && node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR" && (node as HTMLElement).dataset.composerSentinel === "true");
}

function isBlockElement(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const tag = (node as HTMLElement).tagName;
  return tag === "DIV" || tag === "P" || tag === "LI";
}

function collectSegmentsFromNodes(container: Node, out: ComposerSegment[]): void {
  const children = Array.from(container.childNodes);
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!;
    if (child.nodeType === Node.TEXT_NODE) {
      const text = (child.nodeValue ?? "").replace(ZERO_WIDTH_SPACE, "");
      if (text) out.push({ type: "text", text });
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    if (isChipElement(child)) {
      const parsed = readChipFromElement(child);
      if (parsed) out.push({ type: "chip", id: parsed.id, chip: parsed.chip });
      continue;
    }
    const el = child as HTMLElement;
    if (el.tagName === "BR") {
      if (isSentinelBr(el)) continue;
      // Chromium 在完全删空 contenteditable 后常遗留唯一尾随 <br>：忽略它，避免被当成换行。
      const isOnlyEmptyBr = container.nodeType === Node.ELEMENT_NODE
        && children.length === 1
        && out.length === 0;
      if (!isOnlyEmptyBr) out.push({ type: "text", text: "\n" });
      continue;
    }
    if (isBlockElement(el)) {
      if (out.length > 0) {
        const last = out[out.length - 1];
        if (!(last?.type === "text" && last.text.endsWith("\n"))) {
          out.push({ type: "text", text: "\n" });
        }
      }
      collectSegmentsFromNodes(el, out);
      continue;
    }
    collectSegmentsFromNodes(el, out);
  }
}

export function readSegmentsFromEditor(container: Node): ComposerSegment[] {
  const out: ComposerSegment[] = [];
  collectSegmentsFromNodes(container, out);
  return normalizeComposerSegments(out);
}

function appendTextWithLineBreaks(doc: Document, target: Node, text: string): Node | undefined {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  let lastInserted: Node | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    if (index > 0) {
      const br = doc.createElement("br");
      target.appendChild(br);
      lastInserted = br;
    }
    const line = lines[index]!;
    if (line) {
      const textNode = doc.createTextNode(line);
      target.appendChild(textNode);
      lastInserted = textNode;
    }
  }
  return lastInserted;
}

function cleanupStaleSentinels(editor: HTMLElement): void {
  const sentinels = editor.querySelectorAll<HTMLBRElement>('br[data-composer-sentinel="true"]');
  for (const sentinel of sentinels) {
    const prev = sentinel.previousSibling;
    const next = sentinel.nextSibling;
    const keep = next === null && prev !== null && prev.nodeType === Node.ELEMENT_NODE && (prev as HTMLElement).tagName === "BR" && !isSentinelBr(prev);
    if (!keep) sentinel.remove();
  }
}

function writeSegmentsToEditor(
  editor: HTMLElement,
  segments: readonly ComposerSegment[],
  resolveAttachmentVisual?: (attachmentId: string) => AttachmentChipVisual | undefined
): void {
  const doc = editor.ownerDocument;
  editor.textContent = "";
  const normalized = normalizeComposerSegments(segments);
  let endsWithNewline = false;
  for (const segment of normalized) {
    if (segment.type === "text") {
      appendTextWithLineBreaks(doc, editor, segment.text);
      endsWithNewline = segment.text.endsWith("\n");
    } else {
      editor.appendChild(createChipElement(doc, segment.chip, segment.id, resolveAttachmentVisual));
      endsWithNewline = false;
    }
  }
  if (endsWithNewline) {
    const sentinel = doc.createElement("br");
    sentinel.dataset.composerSentinel = "true";
    editor.appendChild(sentinel);
  }
}

function placeCaretAtEndOfEditor(editor: HTMLElement): void {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  const range = doc.createRange();
  const last = editor.lastChild;
  if (last && isSentinelBr(last)) {
    range.setStartBefore(last);
  } else if (last && last.nodeType === Node.TEXT_NODE) {
    range.setStart(last, (last.nodeValue ?? "").length);
  } else {
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function placeCaretAfterNode(editor: HTMLElement, node: Node): void {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  const range = doc.createRange();
  const next = node.nextSibling;
  if (next && next.nodeType === Node.TEXT_NODE) {
    range.setStart(next, 0);
  } else if (isChipElement(node)) {
    const emptyText = doc.createTextNode("");
    node.parentNode?.insertBefore(emptyText, next);
    range.setStart(emptyText, 0);
  } else {
    range.setStartAfter(node);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function placeCaretBeforeNode(editor: HTMLElement, node: Node): void {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;
  const range = doc.createRange();
  const prev = node.previousSibling;
  if (prev && prev.nodeType === Node.TEXT_NODE) {
    range.setStart(prev, (prev.nodeValue ?? "").length);
  } else {
    range.setStartBefore(node);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function previousMeaningfulSibling(node: Node | null): Node | null {
  let cursor = node?.previousSibling ?? null;
  while (cursor && cursor.nodeType === Node.TEXT_NODE && (cursor.nodeValue ?? "").length === 0) {
    cursor = cursor.previousSibling;
  }
  return cursor;
}

function nextMeaningfulSibling(node: Node | null): Node | null {
  let cursor = node?.nextSibling ?? null;
  while (cursor && cursor.nodeType === Node.TEXT_NODE && (cursor.nodeValue ?? "").length === 0) {
    cursor = cursor.nextSibling;
  }
  return cursor;
}

function findAdjacentChipForDelete(editor: HTMLElement, direction: "backward" | "forward"): HTMLElement | undefined {
  const selection = editor.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  if (!range.collapsed || !editor.contains(range.startContainer)) return undefined;

  const { startContainer, startOffset } = range;
  if (startContainer.nodeType === Node.TEXT_NODE) {
    const text = startContainer.nodeValue ?? "";
    if (direction === "backward" && startOffset === 0) {
      const prev = previousMeaningfulSibling(startContainer);
      return isChipElement(prev) ? prev : undefined;
    }
    if (direction === "forward" && startOffset === text.length) {
      const next = nextMeaningfulSibling(startContainer);
      return isChipElement(next) ? next : undefined;
    }
    return undefined;
  }

  if (startContainer.nodeType === Node.ELEMENT_NODE) {
    const el = startContainer as HTMLElement;
    if (direction === "backward") {
      let idx = startOffset - 1;
      while (idx >= 0) {
        const candidate = el.childNodes[idx];
        if (candidate && candidate.nodeType === Node.TEXT_NODE && (candidate.nodeValue ?? "").length === 0) {
          idx -= 1;
          continue;
        }
        return isChipElement(candidate) ? candidate : undefined;
      }
      return undefined;
    }
    let idx = startOffset;
    while (idx < el.childNodes.length) {
      const candidate = el.childNodes[idx];
      if (candidate && candidate.nodeType === Node.TEXT_NODE && (candidate.nodeValue ?? "").length === 0) {
        idx += 1;
        continue;
      }
      return isChipElement(candidate) ? candidate : undefined;
    }
  }
  return undefined;
}

interface TextSlice {
  node: Text;
  nodeStart: number;
  nodeEnd: number;
  runStart: number;
  runEnd: number;
}

function resolveActiveAnchor(
  editor: HTMLElement,
  fallbackToEnd: boolean
): { token: ActiveInlineToken; anchor: ActiveDomAnchor } | undefined {
  const selection = editor.ownerDocument.getSelection();
  let startContainer: Node | null = null;
  let startOffset = 0;

  if (selection && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    if (range.collapsed && editor.contains(range.startContainer)) {
      startContainer = range.startContainer;
      startOffset = range.startOffset;
    }
  }

  // happy-dom 单测直接改 textContent 并 dispatch input 时可能没有 Range：回退到末尾文本节点。
  if (!startContainer && fallbackToEnd) {
    let last: Node | null = editor.lastChild;
    while (last && isSentinelBr(last)) last = last.previousSibling;
    if (last && last.nodeType === Node.TEXT_NODE) {
      startContainer = last;
      startOffset = (last.nodeValue ?? "").length;
    } else {
      startContainer = editor;
      startOffset = editor.childNodes.length;
    }
  }

  if (!startContainer) return undefined;

  // 若光标落在芯片内部，不触发补全。
  const containingElement = startContainer.nodeType === Node.ELEMENT_NODE
    ? (startContainer as HTMLElement)
    : startContainer.parentElement;
  if (containingElement?.closest('[data-composer-chip="true"]')) return undefined;

  const collected: Array<{ node: Text; endInNode: number }> = [];
  let cursor: Node | null = null;
  let caretAtEndOfTextRun = true;

  if (startContainer.nodeType === Node.TEXT_NODE) {
    const textNode = startContainer as Text;
    const textValue = textNode.nodeValue ?? "";
    const afterCaret = textValue.slice(startOffset);
    if (afterCaret.length > 0 && !/^\s/u.test(afterCaret)) {
      caretAtEndOfTextRun = false;
    }
    collected.push({ node: textNode, endInNode: startOffset });
    cursor = textNode.previousSibling;
  } else if (startContainer.nodeType === Node.ELEMENT_NODE) {
    const containerEl = startContainer as HTMLElement;
    const nextNode = containerEl.childNodes[startOffset];
    if (nextNode && nextNode.nodeType === Node.TEXT_NODE && (nextNode.nodeValue ?? "").length > 0 && !/^\s/u.test(nextNode.nodeValue ?? "")) {
      caretAtEndOfTextRun = false;
    }
    cursor = startOffset > 0 ? containerEl.childNodes[startOffset - 1] ?? null : null;
  }

  while (cursor) {
    if (cursor.nodeType === Node.TEXT_NODE) {
      const textNode = cursor as Text;
      collected.push({ node: textNode, endInNode: (textNode.nodeValue ?? "").length });
      cursor = cursor.previousSibling;
      continue;
    }
    // 遇到芯片 / <br> / 块级元素即停止：触发器不跨芯片或换行。
    break;
  }

  if (collected.length === 0) return undefined;
  collected.reverse();

  let runText = "";
  const slices: TextSlice[] = [];
  for (const part of collected) {
    const piece = (part.node.nodeValue ?? "").slice(0, part.endInNode);
    const runStart = runText.length;
    runText += piece;
    slices.push({
      node: part.node,
      nodeStart: 0,
      nodeEnd: part.endInNode,
      runStart,
      runEnd: runText.length
    });
  }

  const trigger = detectInlineTriggerAtText(runText);
  if (!trigger) return undefined;

  const locate = (offset: number): { node: Text; offset: number } | undefined => {
    for (let index = 0; index < slices.length; index += 1) {
      const slice = slices[index]!;
      const isLast = index === slices.length - 1;
      if (offset < slice.runEnd || (isLast && offset <= slice.runEnd)) {
        return { node: slice.node, offset: slice.nodeStart + (offset - slice.runStart) };
      }
    }
    return undefined;
  };

  const startPos = locate(trigger.startOffset);
  const endPos = locate(trigger.endOffset);
  if (!startPos || !endPos) return undefined;

  // 计算当前位置前面有多少芯片/换行作为稳定 key 前缀，避免不同位置同词冲突。
  let boundaryCount = 0;
  let walker: Node | null = slices[0]!.node.previousSibling;
  while (walker) {
    if (isChipElement(walker) || (walker.nodeType === Node.ELEMENT_NODE && (walker as HTMLElement).tagName === "BR")) {
      boundaryCount += 1;
    }
    walker = walker.previousSibling;
  }
  const tokenKey = `${trigger.kind}:${boundaryCount}:${trigger.startOffset}:${trigger.query}`;

  return {
    token: {
      kind: trigger.kind,
      query: trigger.query,
      tokenKey,
      caretAtEnd: caretAtEndOfTextRun
    },
    anchor: {
      kind: trigger.kind,
      query: trigger.query,
      tokenKey,
      startNode: startPos.node,
      startOffset: startPos.offset,
      endNode: endPos.node,
      endOffset: endPos.offset
    }
  };
}

export const ComposerInlineEditor = forwardRef<ComposerInlineEditorHandle, ComposerInlineEditorProps>(
  function ComposerInlineEditor(
    {
      initialSegments,
      placeholder,
      disabled = false,
      readOnly = false,
      title,
      ariaLabel = "消息输入框",
      onSegmentsChange,
      onActiveTokenChange,
      onKeyDown,
      onPaste,
      onChipClick,
      resolveAttachmentVisual,
      onSubmitRequest
    },
    ref
  ) {
    const editorRef = useRef<HTMLDivElement>(null);
    const segmentsRef = useRef<ComposerSegment[]>(normalizeComposerSegments(initialSegments ?? []));
    const activeAnchorRef = useRef<ActiveDomAnchor | undefined>(undefined);
    const isComposingRef = useRef(false);
    const resolveAttachmentVisualRef = useRef(resolveAttachmentVisual);
    resolveAttachmentVisualRef.current = resolveAttachmentVisual;
    const onChipClickRef = useRef(onChipClick);
    onChipClickRef.current = onChipClick;
    const editable = !disabled && !readOnly;

    const syncFromDom = useCallback((fallbackToEnd: boolean): void => {
      const editor = editorRef.current;
      if (!editor) return;
      cleanupStaleSentinels(editor);
      const nextSegments = readSegmentsFromEditor(editor);
      // Chromium 清空后会留单个空 <br>：顺手清干净，让 placeholder 正常展示。
      if (nextSegments.length === 0 && editor.childNodes.length > 0) {
        editor.textContent = "";
      }
      editor.dataset.empty = nextSegments.length === 0 ? "true" : "false";
      segmentsRef.current = nextSegments;
      onSegmentsChange(nextSegments);

      if (!editable) {
        activeAnchorRef.current = undefined;
        onActiveTokenChange(undefined);
        return;
      }
      const resolved = resolveActiveAnchor(editor, fallbackToEnd);
      activeAnchorRef.current = resolved?.anchor;
      onActiveTokenChange(resolved?.token);
    }, [editable, onActiveTokenChange, onSegmentsChange]);

    const syncActiveTokenOnly = useCallback((): void => {
      const editor = editorRef.current;
      if (!editor || !editable || isComposingRef.current) return;
      const resolved = resolveActiveAnchor(editor, false);
      activeAnchorRef.current = resolved?.anchor;
      onActiveTokenChange(resolved?.token);
    }, [editable, onActiveTokenChange]);

    // 首次挂载写入初始草稿（不由 React children 控制 DOM，避免与 contenteditable/IME 冲突）。
    useEffect(() => {
      const editor = editorRef.current;
      if (!editor) return;
      writeSegmentsToEditor(editor, segmentsRef.current, resolveAttachmentVisualRef.current);
      editor.dataset.empty = segmentsRef.current.length === 0 ? "true" : "false";
    }, []);

    // 切换模型（如多模态 ↔ 非多模态视觉兜底）或工作区变更时，就地刷新既有附件胶囊的提示徽标与 tooltip，不动光标。
    useEffect(() => {
      const editor = editorRef.current;
      if (!editor || !resolveAttachmentVisual) return;
      const chipEls = editor.querySelectorAll<HTMLElement>('[data-composer-chip="true"][data-chip-kind="attachment"]');
      for (const chipEl of chipEls) {
        const attachmentId = chipEl.dataset.attachmentId;
        if (!attachmentId) continue;
        const visual = resolveAttachmentVisual(attachmentId);
        if (!visual) continue;
        if (visual.tooltip) chipEl.title = visual.tooltip;
        const existingNote = chipEl.querySelector<HTMLElement>(".attachment-chip-note");
        if (visual.note) {
          if (existingNote) {
            existingNote.textContent = visual.note;
          } else {
            const note = editor.ownerDocument.createElement("small");
            note.className = "attachment-chip-note";
            note.textContent = visual.note;
            const removeBtn = chipEl.querySelector('[data-chip-remove="true"]');
            chipEl.insertBefore(note, removeBtn);
          }
        } else if (existingNote) {
          existingNote.remove();
        }
      }
    }, [resolveAttachmentVisual]);

    // 监听文档 selectionchange：点击/方向键移动光标时刷新活跃 @ / 触发器。
    useEffect(() => {
      const onSelectionChange = (): void => {
        const editor = editorRef.current;
        if (!editor || !editable || isComposingRef.current) return;
        const selection = editor.ownerDocument.getSelection();
        if (!selection || selection.rangeCount === 0) return;
        if (!editor.contains(selection.getRangeAt(0).startContainer)) return;
        syncActiveTokenOnly();
      };
      document.addEventListener("selectionchange", onSelectionChange);
      return () => document.removeEventListener("selectionchange", onSelectionChange);
    }, [editable, syncActiveTokenOnly]);

    useImperativeHandle(ref, () => ({
      focus: (placeCaretAtEnd = false) => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.focus();
        if (placeCaretAtEnd) placeCaretAtEndOfEditor(editor);
      },
      getSegments: () => segmentsRef.current,
      setSegments: (segments, focusEnd = false) => {
        const editor = editorRef.current;
        const normalized = normalizeComposerSegments(segments);
        segmentsRef.current = normalized;
        if (editor) {
          writeSegmentsToEditor(editor, normalized, resolveAttachmentVisualRef.current);
          editor.dataset.empty = normalized.length === 0 ? "true" : "false";
          if (focusEnd) {
            editor.focus();
            placeCaretAtEndOfEditor(editor);
          }
        }
        activeAnchorRef.current = undefined;
        onSegmentsChange(normalized);
        onActiveTokenChange(undefined);
      },
      appendTextBlock: (text, separator = "\n", focusEnd = false) => {
        const current = segmentsRef.current;
        const hasExisting = current.some((item) => item.type === "chip" || item.text.trim().length > 0);
        const next: ComposerSegment[] = hasExisting
          ? [...current, { type: "text", text: `${separator}${text}` }]
          : [{ type: "text", text }];
        const editor = editorRef.current;
        const normalized = normalizeComposerSegments(next);
        segmentsRef.current = normalized;
        if (editor) {
          writeSegmentsToEditor(editor, normalized, resolveAttachmentVisualRef.current);
          editor.dataset.empty = normalized.length === 0 ? "true" : "false";
          if (focusEnd) {
            editor.focus();
            placeCaretAtEndOfEditor(editor);
          }
        }
        activeAnchorRef.current = undefined;
        onSegmentsChange(normalized);
        onActiveTokenChange(undefined);
      },
      insertChipsAtCaret: (chips, focus = true) => {
        if (chips.length === 0) return;
        const editor = editorRef.current;
        if (!editor) return;
        const doc = editor.ownerDocument;
        const selection = doc.getSelection();
        let range: Range;
        if (selection && selection.rangeCount > 0 && editor.contains(selection.getRangeAt(0).startContainer)) {
          range = selection.getRangeAt(0);
          range.deleteContents();
        } else {
          range = doc.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
        }
        let lastChipEl: HTMLSpanElement | undefined;
        for (const chip of chips) {
          const chipEl = createChipElement(doc, chip, createComposerChipId(), resolveAttachmentVisualRef.current);
          range.insertNode(chipEl);
          range.setStartAfter(chipEl);
          range.collapse(true);
          lastChipEl = chipEl;
        }
        if (focus) editor.focus();
        if (lastChipEl) placeCaretAfterNode(editor, lastChipEl);
        syncFromDom(false);
      },
      updateAttachmentChip: (attachmentId, patch) => {
        const editor = editorRef.current;
        if (!editor) return false;
        const chipEls = Array.from(editor.querySelectorAll<HTMLElement>('[data-composer-chip="true"][data-chip-kind="attachment"]'))
          .filter((el) => el.dataset.attachmentId === attachmentId);
        if (chipEls.length === 0) return false;
        for (const chipEl of chipEls) {
          if (patch.name !== undefined) {
            chipEl.dataset.chipName = patch.name;
            const strong = chipEl.querySelector("strong");
            if (strong) strong.textContent = patch.name;
            const removeBtn = chipEl.querySelector<HTMLButtonElement>('[data-chip-remove="true"]');
            if (removeBtn) removeBtn.setAttribute("aria-label", `移除 ${patch.name}`);
          }
          if (patch.badge !== undefined) {
            if (patch.badge) {
              chipEl.dataset.chipBadge = patch.badge;
              let badgeEl = chipEl.querySelector<HTMLElement>(".composer-inline-chip-badge");
              if (!badgeEl) {
                badgeEl = editor.ownerDocument.createElement("small");
                badgeEl.className = "composer-inline-chip-badge";
                const removeBtn = chipEl.querySelector('[data-chip-remove="true"]');
                chipEl.insertBefore(badgeEl, removeBtn);
              }
              badgeEl.textContent = patch.badge;
            } else {
              delete chipEl.dataset.chipBadge;
              chipEl.querySelector(".composer-inline-chip-badge")?.remove();
            }
          }
          if (patch.tooltip !== undefined) {
            chipEl.title = patch.tooltip;
          } else {
            const parsed = readChipFromElement(chipEl);
            if (parsed) chipEl.title = composerChipTooltip(parsed.chip);
          }
        }
        syncFromDom(false);
        return true;
      },
      replaceAttachmentChipWithText: (attachmentId, text) => {
        const editor = editorRef.current;
        if (!editor) return false;
        const chipEl = Array.from(editor.querySelectorAll<HTMLElement>('[data-composer-chip="true"][data-chip-kind="attachment"]'))
          .find((el) => el.dataset.attachmentId === attachmentId);
        if (!chipEl) return false;
        const doc = editor.ownerDocument;
        const fragment = doc.createDocumentFragment();
        const lastInserted = appendTextWithLineBreaks(doc, fragment, text);
        chipEl.replaceWith(fragment);
        editor.focus();
        const selection = doc.getSelection();
        if (lastInserted && selection) {
          const caret = doc.createRange();
          if (lastInserted.nodeType === Node.TEXT_NODE) {
            caret.setStart(lastInserted, (lastInserted.nodeValue ?? "").length);
          } else {
            caret.setStartAfter(lastInserted);
          }
          caret.collapse(true);
          selection.removeAllRanges();
          selection.addRange(caret);
        }
        syncFromDom(false);
        return true;
      },
      removeAttachmentChip: (attachmentId) => {
        const editor = editorRef.current;
        if (!editor) return false;
        const chipEls = Array.from(editor.querySelectorAll<HTMLElement>('[data-composer-chip="true"][data-chip-kind="attachment"]'))
          .filter((el) => el.dataset.attachmentId === attachmentId);
        if (chipEls.length === 0) return false;
        for (const chipEl of chipEls) chipEl.remove();
        syncFromDom(false);
        return true;
      },
      replaceActiveTokenWithChip: (kind, chip) => {
        const editor = editorRef.current;
        const anchor = activeAnchorRef.current;
        if (!editor || !anchor || anchor.kind !== kind) return false;
        if (!anchor.startNode.isConnected || !anchor.endNode.isConnected) return false;
        const doc = editor.ownerDocument;
        const range = doc.createRange();
        try {
          range.setStart(anchor.startNode, anchor.startOffset);
          range.setEnd(anchor.endNode, anchor.endOffset);
        } catch {
          return false;
        }
        const expectedPrefix = kind === "mention" ? "@" : "/";
        if (!range.toString().startsWith(expectedPrefix)) return false;

        range.deleteContents();
        const chipEl = createChipElement(doc, chip, createComposerChipId(), resolveAttachmentVisualRef.current);
        range.insertNode(chipEl);
        editor.focus();
        placeCaretAfterNode(editor, chipEl);
        syncFromDom(false);
        return true;
      },
      replaceActiveTokenWithText: (kind, replacement) => {
        const editor = editorRef.current;
        const anchor = activeAnchorRef.current;
        if (!editor || !anchor || anchor.kind !== kind) return false;
        if (!anchor.startNode.isConnected || !anchor.endNode.isConnected) return false;
        const doc = editor.ownerDocument;
        const range = doc.createRange();
        try {
          range.setStart(anchor.startNode, anchor.startOffset);
          range.setEnd(anchor.endNode, anchor.endOffset);
        } catch {
          return false;
        }
        const expectedPrefix = kind === "mention" ? "@" : "/";
        if (!range.toString().startsWith(expectedPrefix)) return false;

        range.deleteContents();
        if (replacement) {
          const inserted = doc.createTextNode(replacement);
          range.insertNode(inserted);
          const selection = doc.getSelection();
          if (selection) {
            const caret = doc.createRange();
            caret.setStart(inserted, replacement.length);
            caret.collapse(true);
            selection.removeAllRanges();
            selection.addRange(caret);
          }
        } else {
          const selection = doc.getSelection();
          if (selection) {
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
          }
        }
        editor.focus();
        syncFromDom(true);
        return true;
      },
      getElement: () => editorRef.current
    }), [onActiveTokenChange, onSegmentsChange, syncFromDom]);

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
      onKeyDown?.(event);
      if (event.defaultPrevented) return;
      if (event.nativeEvent?.isComposing || isComposingRef.current) return;
      if (!editable) return;

      const editor = editorRef.current;
      if (!editor) return;

      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        onSubmitRequest();
        return;
      }

      if (event.key === "Enter" && event.shiftKey) {
        event.preventDefault();
        const doc = editor.ownerDocument;
        const selection = doc.getSelection();
        if (!selection || selection.rangeCount === 0) return;
        const range = selection.getRangeAt(0);
        if (!editor.contains(range.startContainer)) return;
        range.deleteContents();
        const br = doc.createElement("br");
        range.insertNode(br);
        const afterBr = nextMeaningfulSibling(br);
        if (!afterBr) {
          const sentinel = doc.createElement("br");
          sentinel.dataset.composerSentinel = "true";
          br.parentNode?.insertBefore(sentinel, br.nextSibling);
        }
        const caret = doc.createRange();
        caret.setStartAfter(br);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
        syncFromDom(false);
        return;
      }

      if (event.key === "Backspace" || event.key === "Delete") {
        const chip = findAdjacentChipForDelete(editor, event.key === "Backspace" ? "backward" : "forward");
        if (chip) {
          event.preventDefault();
          const prev = chip.previousSibling;
          const next = chip.nextSibling;
          chip.remove();
          const doc = editor.ownerDocument;
          const selection = doc.getSelection();
          if (selection) {
            const caret = doc.createRange();
            if (prev && prev.nodeType === Node.TEXT_NODE) {
              caret.setStart(prev, (prev.nodeValue ?? "").length);
            } else if (next && next.nodeType === Node.TEXT_NODE) {
              caret.setStart(next, 0);
            } else if (prev) {
              caret.setStartAfter(prev);
            } else if (next) {
              caret.setStartBefore(next);
            } else {
              caret.selectNodeContents(editor);
              caret.collapse(false);
            }
            caret.collapse(true);
            selection.removeAllRanges();
            selection.addRange(caret);
          }
          syncFromDom(false);
        }
      }
    };

    const handlePaste = (event: ClipboardEvent<HTMLDivElement>): void => {
      onPaste?.(event);
      if (event.defaultPrevented || !editable) return;
      const editor = editorRef.current;
      if (!editor) return;
      const plain = event.clipboardData?.getData("text/plain") ?? "";
      if (!plain) return;
      event.preventDefault();
      const doc = editor.ownerDocument;
      const selection = doc.getSelection();
      let range: Range;
      if (selection && selection.rangeCount > 0 && editor.contains(selection.getRangeAt(0).startContainer)) {
        range = selection.getRangeAt(0);
        range.deleteContents();
      } else {
        range = doc.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
      }
      const fragment = doc.createDocumentFragment();
      const lastInserted = appendTextWithLineBreaks(doc, fragment, plain);
      range.insertNode(fragment);
      if (lastInserted && selection) {
        const caret = doc.createRange();
        if (lastInserted.nodeType === Node.TEXT_NODE) {
          caret.setStart(lastInserted, (lastInserted.nodeValue ?? "").length);
        } else {
          caret.setStartAfter(lastInserted);
        }
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
      }
      syncFromDom(false);
    };

    const handleCopy = (event: ClipboardEvent<HTMLDivElement>): void => {
      const editor = editorRef.current;
      if (!editor) return;
      const selection = editor.ownerDocument.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (!editor.contains(range.commonAncestorContainer)) return;
      const fragment = range.cloneContents();
      if (!fragment.querySelector('[data-composer-chip="true"]')) return;
      event.preventDefault();
      const selectedSegments = readSegmentsFromEditor(fragment);
      const copied = selectedSegments
        .map((segment) => (segment.type === "text" ? segment.text : formatComposerChipToken(segment.chip)))
        .join("");
      event.clipboardData?.setData("text/plain", copied);
    };

    const handleMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-chip-remove="true"]')) {
        // 阻止点击 × 时丢失编辑焦点或破坏选区
        event.preventDefault();
      }
    };

    const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
      const editor = editorRef.current;
      if (!editor || !editable) return;
      const target = event.target as HTMLElement | null;
      const removeBtn = target?.closest<HTMLElement>('[data-chip-remove="true"]');
      if (removeBtn) {
        event.preventDefault();
        event.stopPropagation();
        const chipEl = removeBtn.closest<HTMLElement>('[data-composer-chip="true"]');
        if (chipEl && editor.contains(chipEl)) {
          const prev = chipEl.previousSibling;
          const next = chipEl.nextSibling;
          chipEl.remove();
          editor.focus();
          const doc = editor.ownerDocument;
          const selection = doc.getSelection();
          if (selection) {
            const caret = doc.createRange();
            if (prev && prev.nodeType === Node.TEXT_NODE) {
              caret.setStart(prev, (prev.nodeValue ?? "").length);
            } else if (next && next.nodeType === Node.TEXT_NODE) {
              caret.setStart(next, 0);
            } else if (prev) {
              caret.setStartAfter(prev);
            } else if (next) {
              caret.setStartBefore(next);
            } else {
              caret.selectNodeContents(editor);
              caret.collapse(false);
            }
            caret.collapse(true);
            selection.removeAllRanges();
            selection.addRange(caret);
          }
          syncFromDom(false);
        }
        return;
      }

      const chipEl = target?.closest<HTMLElement>('[data-composer-chip="true"]');
      if (chipEl && editor.contains(chipEl)) {
        if (chipEl.dataset.chipKind === "attachment") {
          const parsed = readChipFromElement(chipEl);
          if (parsed && onChipClickRef.current) {
            event.preventDefault();
            onChipClickRef.current(parsed.chip, parsed.id);
            return;
          }
        }
        const rect = chipEl.getBoundingClientRect();
        editor.focus();
        if (event.clientX < rect.left + rect.width / 2) {
          placeCaretBeforeNode(editor, chipEl);
        } else {
          placeCaretAfterNode(editor, chipEl);
        }
        syncActiveTokenOnly();
        return;
      }

      syncActiveTokenOnly();
    };

    return (
      <div
        ref={editorRef}
        className="composer-editor"
        data-composer-input="true"
        data-empty={segmentsRef.current.length === 0 ? "true" : "false"}
        data-placeholder={placeholder}
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        aria-disabled={disabled || undefined}
        aria-readonly={readOnly || undefined}
        title={title}
        tabIndex={disabled ? -1 : 0}
        contentEditable={editable}
        suppressContentEditableWarning
        spellCheck={false}
        onInput={() => {
          if (isComposingRef.current) return;
          syncFromDom(true);
        }}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
          syncFromDom(false);
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={() => syncActiveTokenOnly()}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onPaste={handlePaste}
        onCopy={handleCopy}
      />
    );
  }
);
