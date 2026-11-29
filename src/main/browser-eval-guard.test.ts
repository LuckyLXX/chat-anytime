import { describe, expect, it } from "vitest";
import {
  checkReadOnlyJs,
  chordCharKeySpec,
  parseImageDimensions,
  parseKeyChord,
  stripJsStringsAndComments
} from "./browser-eval-guard.js";

describe("browser-eval-guard: checkReadOnlyJs", () => {
  it("allows common pure DOM read queries that V8 throwOnSideEffect falsely rejects", () => {
    const safeExpressions = [
      `Array.from(document.querySelectorAll('.card')).map(el => ({ title: el.textContent.trim(), href: el.querySelector('a')?.href }))`,
      `(() => { const cs = getComputedStyle(document.body); return { bg: cs.backgroundColor, color: cs.color }; })()`,
      `document.querySelectorAll('table tr').length`,
      `JSON.stringify([...document.querySelectorAll('input')].filter(i => i.value !== '').map(i => i.name + '=' + i.value))`,
      `/* comment with click() and a = 1 */ document.title === "click()"`
    ];
    for (const expr of safeExpressions) {
      expect(checkReadOnlyJs(expr), expr).toEqual({ safe: true });
    }
  });

  it("rejects DOM mutations, assignments, network calls, and dynamic globals", () => {
    const unsafeExpressions = [
      `document.querySelector('button').click()`,
      `document.body.innerHTML = ''`,
      `document.title = 'hacked'`,
      `localStorage.setItem('k', 'v')`,
      `fetch('/api/delete', { method: 'POST' })`,
      `window['fetch']('/api')`,
      `(() => { let n = 0; n++; return n; })()`,
      `document.querySelector('.box').classList.add('active')`,
      `\`prefix \${document.body.remove()} suffix\``,
      `delete window.foo`
    ];
    for (const expr of unsafeExpressions) {
      const verdict = checkReadOnlyJs(expr);
      expect(verdict.safe, expr).toBe(false);
    }
  });

  it("strips string literals and comments while preserving template interpolations", () => {
    expect(stripJsStringsAndComments(`const s = "a = b; el.click()"; // remove()`)).not.toContain("click");
    expect(stripJsStringsAndComments("`hello ${el.click()} world`")).toContain("el.click()");
  });
});

describe("browser-eval-guard: parseImageDimensions", () => {
  it("reads exact width and height from a PNG IHDR header", () => {
    const png = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12, "ascii");
    png.writeUInt32BE(1280, 16);
    png.writeUInt32BE(800, 20);
    expect(parseImageDimensions(png)).toEqual({ width: 1280, height: 800 });
  });

  it("reads exact width and height from a JPEG SOF0 header", () => {
    // SOI + APP0 (length 16) + SOF0 (length 11, precision 8, height 720, width 1080)
    const app0 = Buffer.alloc(18);
    app0[0] = 0xff;
    app0[1] = 0xe0;
    app0.writeUInt16BE(16, 2);
    const sof0 = Buffer.alloc(13);
    sof0[0] = 0xff;
    sof0[1] = 0xc0;
    sof0.writeUInt16BE(11, 2);
    sof0[4] = 8;
    sof0.writeUInt16BE(720, 5);
    sof0.writeUInt16BE(1080, 7);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof0, Buffer.from([0xff, 0xd9])]);
    expect(parseImageDimensions(jpeg)).toEqual({ width: 1080, height: 720 });
  });

  it("returns undefined for non-image or truncated buffers", () => {
    expect(parseImageDimensions(Buffer.from("iVBORw0KGgo=", "base64"))).toBeUndefined();
    expect(parseImageDimensions(Buffer.from("hello world"))).toBeUndefined();
  });
});

describe("browser-eval-guard: parseKeyChord", () => {
  it("parses single keys without modifiers", () => {
    expect(parseKeyChord("Enter")).toEqual({ modifiers: 0, baseKey: "Enter" });
    expect(parseKeyChord("+")).toEqual({ modifiers: 0, baseKey: "+" });
  });

  it("parses modifier chords into CDP bitmasks (Alt=1, Ctrl=2, Meta=4, Shift=8)", () => {
    expect(parseKeyChord("Control+a")).toEqual({ modifiers: 2, baseKey: "a" });
    expect(parseKeyChord("Ctrl+Shift+K")).toEqual({ modifiers: 10, baseKey: "K" });
    expect(parseKeyChord("Meta+v")).toEqual({ modifiers: 4, baseKey: "v" });
    expect(parseKeyChord("Alt+ArrowLeft")).toEqual({ modifiers: 1, baseKey: "ArrowLeft" });
    expect(parseKeyChord("Shift+Enter")).toEqual({ modifiers: 8, baseKey: "Enter" });
  });

  it("maps alphanumeric keys for chords", () => {
    expect(chordCharKeySpec("a")).toEqual({ key: "a", code: "KeyA", vk: 65 });
    expect(chordCharKeySpec("K")).toEqual({ key: "k", code: "KeyK", vk: 75 });
    expect(chordCharKeySpec("5")).toEqual({ key: "5", code: "Digit5", vk: 53 });
    expect(chordCharKeySpec("Enter")).toBeUndefined();
  });
});
