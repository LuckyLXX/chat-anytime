import { describe, expect, it } from "vitest";
import {
  HIGHLIGHT_PAD,
  OVERLAY_MARGIN,
  OVERLAY_SIZE,
  buildOverlayHtml,
  computeHighlightBounds,
  computeOverlayPlacement,
  escapeOverlayText,
  sameOverlayBounds
} from "./computer-overlay.js";

describe("escapeOverlayText", () => {
  it("escapes window-title metacharacters for safe HTML embedding", () => {
    expect(escapeOverlayText('微信 <bob> & "friends"')).toBe("微信 &lt;bob&gt; &amp; &quot;friends&quot;");
    expect(escapeOverlayText("'</script>'")).toBe("&#39;&lt;/script&gt;&#39;");
    expect(escapeOverlayText("普通标题")).toBe("普通标题");
  });

  it("double-escaping is not applied (idempotent characters survive once)", () => {
    expect(escapeOverlayText("&amp;")).toBe("&amp;amp;");
  });
});

describe("computeOverlayPlacement", () => {
  it("places the banner inside the bottom-right of the work area", () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
    const placement = computeOverlayPlacement(workArea);
    expect(placement).toEqual({
      x: 1920 - OVERLAY_SIZE.width - OVERLAY_MARGIN,
      y: 1040 - OVERLAY_SIZE.height - OVERLAY_MARGIN,
      width: OVERLAY_SIZE.width,
      height: OVERLAY_SIZE.height
    });
    expect(placement.x).toBeGreaterThanOrEqual(workArea.x);
    expect(placement.y + placement.height).toBeLessThanOrEqual(workArea.y + workArea.height);
  });

  it("respects non-origin work areas (multi-monitor taskbar offsets)", () => {
    const placement = computeOverlayPlacement({ x: 100, y: 50, width: 1280, height: 700 });
    expect(placement.x).toBe(100 + 1280 - OVERLAY_SIZE.width - OVERLAY_MARGIN);
    expect(placement.y).toBe(50 + 700 - OVERLAY_SIZE.height - OVERLAY_MARGIN);
  });
});

describe("computeHighlightBounds", () => {
  it("pads window rect evenly for the outer glow border and clamps tiny dimensions", () => {
    expect(computeHighlightBounds({ x: 200, y: 100, width: 800, height: 600 })).toEqual({
      x: 200 - HIGHLIGHT_PAD,
      y: 100 - HIGHLIGHT_PAD,
      width: 800 + HIGHLIGHT_PAD * 2,
      height: 600 + HIGHLIGHT_PAD * 2
    });
    expect(computeHighlightBounds({ x: 10, y: 10, width: 20, height: 20 })).toMatchObject({
      width: 80,
      height: 60
    });
    expect(sameOverlayBounds({ x: 1, y: 2, width: 100, height: 80 }, { x: 1, y: 2, width: 100, height: 80 })).toBe(true);
    expect(sameOverlayBounds({ x: 1, y: 2, width: 100, height: 80 }, { x: 2, y: 2, width: 100, height: 80 })).toBe(false);
    expect(sameOverlayBounds(undefined, { x: 1, y: 2, width: 100, height: 80 })).toBe(false);
  });
});

describe("buildOverlayHtml", () => {
  it("produces a self-contained document with banner, highlight border, and click ripple", () => {
    const html = buildOverlayHtml();
    expect(html).toContain(`id="t"`);
    expect(html).toContain(`id="pt"`);
    expect(html).toContain(`id="ripple"`);
    expect(html).toContain(".bar");
    expect(html).toContain(".border");
    expect(html).not.toContain("undefined");
    // the html is loaded via a data: URL — no remote resources
    expect(html).not.toMatch(/src\s*=|href\s*=/u);
  });
});
