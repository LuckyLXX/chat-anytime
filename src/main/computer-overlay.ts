// Co-driving desktop overlay:
// 1) When target window bounds are known, draws a transparent click-through glowing border
//    around the target window + a sleek bottom-center status pill + an animated click ripple
//    at the action coordinate (cobalt blue for L4 background mode, amber for L1 system input).
// 2) When only text is provided (e.g. before bounds are resolved), falls back to a compact
//    bottom-right status banner on the primary work area.
//
// Uses `setContentProtection(true)` (Win10 2004+ WDA_EXCLUDEFROMCAPTURE) so the overlay is
// visible to the user but completely invisible to WGC / PrintWindow / screen capture.

import { BrowserWindow, screen } from "electron";

export interface OverlayPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayShowPayload {
  text: string;
  bounds?: OverlayPlacement;
  point?: { x: number; y: number };
  mode?: "background" | "system";
}

/** Compact fallback banner size. */
export const OVERLAY_SIZE = { width: 300, height: 44 } as const;
export const OVERLAY_MARGIN = 16;
/** Padding around highlighted window bounds for outer border glow. */
export const HIGHLIGHT_PAD = 4;
/** Auto-hide delay; a follow-up operation within the window renews it. */
export const OVERLAY_AUTO_HIDE_MS = 3200;

/** Compute the fallback placement at the bottom-right of a work area. */
export function computeOverlayPlacement(workArea: { x: number; y: number; width: number; height: number }): OverlayPlacement {
  return {
    x: workArea.x + workArea.width - OVERLAY_SIZE.width - OVERLAY_MARGIN,
    y: workArea.y + workArea.height - OVERLAY_SIZE.height - OVERLAY_MARGIN,
    width: OVERLAY_SIZE.width,
    height: OVERLAY_SIZE.height
  };
}

/** Expand a DIP window rect slightly so the glowing border frames the window cleanly. */
export function computeHighlightBounds(rect: OverlayPlacement): OverlayPlacement {
  return {
    x: Math.round(rect.x) - HIGHLIGHT_PAD,
    y: Math.round(rect.y) - HIGHLIGHT_PAD,
    width: Math.max(80, Math.round(rect.width) + HIGHLIGHT_PAD * 2),
    height: Math.max(60, Math.round(rect.height) + HIGHLIGHT_PAD * 2)
  };
}

/** Escape arbitrary text (window titles) for safe embedding in the overlay HTML. */
export function escapeOverlayText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

/** Build the self-contained overlay document supporting both compact banner and window highlight modes. */
export function buildOverlayHtml(): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 100%; height: 100%; background: transparent; overflow: hidden; }
  body[data-layout="banner"] .frame { display: none; }
  body[data-layout="highlight"] .bar { display: none; }

  .bar {
    height: 100%; display: flex; align-items: center; gap: 9px;
    padding: 0 14px; border-radius: 10px;
    background: rgba(15, 23, 42, 0.90); color: #f8fafc;
    font: 500 13px/1.2 "Segoe UI", "Microsoft YaHei", sans-serif;
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
    white-space: nowrap; overflow: hidden;
    border: 1px solid rgba(59, 130, 246, 0.45);
  }
  .bar[data-mode="system"] { border-color: rgba(245, 158, 11, 0.65); }

  .frame {
    position: relative; width: 100%; height: 100%; padding: 4px;
  }
  .border {
    width: 100%; height: 100%; border-radius: 10px;
    border: 2.5px solid #3b82f6;
    box-shadow: inset 0 0 12px rgba(59, 130, 246, 0.32), 0 0 10px rgba(59, 130, 246, 0.42);
    transition: border-color 180ms ease, box-shadow 180ms ease;
  }
  .frame[data-mode="system"] .border {
    border-color: #f59e0b;
    box-shadow: inset 0 0 12px rgba(245, 158, 11, 0.30), 0 0 10px rgba(245, 158, 11, 0.45);
  }
  .pill {
    position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%);
    max-width: calc(100% - 28px);
    display: inline-flex; align-items: center; gap: 8px;
    padding: 6px 13px; border-radius: 999px;
    background: rgba(15, 23, 42, 0.90); color: #f8fafc;
    border: 1px solid rgba(59, 130, 246, 0.55);
    font: 500 12.5px/1.2 "Segoe UI", "Microsoft YaHei", sans-serif;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.36);
    white-space: nowrap; overflow: hidden;
  }
  .frame[data-mode="system"] .pill { border-color: rgba(245, 158, 11, 0.7); }

  .dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: #60a5fa; animation: pulse 1.1s ease-in-out infinite; }
  [data-mode="system"] .dot { background: #fbbf24; }
  .text { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; }

  .ripple {
    position: absolute; width: 28px; height: 28px; margin-left: -14px; margin-top: -14px;
    border-radius: 50%; border: 2.5px solid #3b82f6;
    background: rgba(59, 130, 246, 0.22);
    display: none; pointer-events: none;
  }
  .frame[data-mode="system"] .ripple { border-color: #f59e0b; background: rgba(245, 158, 11, 0.22); }
  .ripple.active { display: block; animation: ring 580ms cubic-bezier(0.16, 1, 0.3, 1) forwards; }

  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
  @keyframes ring {
    0% { transform: scale(0.45); opacity: 1; }
    100% { transform: scale(1.85); opacity: 0; }
  }
</style>
</head>
<body data-layout="banner">
  <div class="bar" id="bar" data-mode="background"><span class="dot"></span><span class="text" id="t"></span></div>
  <div class="frame" id="frame" data-mode="background">
    <div class="border"></div>
    <div class="pill"><span class="dot"></span><span class="text" id="pt"></span></div>
    <div class="ripple" id="ripple"></div>
  </div>
</body>
</html>`;
}

export function sameOverlayBounds(a: OverlayPlacement | undefined, b: OverlayPlacement): boolean {
  return Boolean(a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

/**
 * Owns the lazily-created click-through overlay window.
 * Supports both compact fallback banner (`show("...")`) and target-window highlight border
 * with animated pointer ripple (`show({ text, bounds, point, mode })`).
 */
export class ComputerOverlayController {
  private win: BrowserWindow | undefined;
  private hideTimer: NodeJS.Timeout | undefined;
  private lastBounds: OverlayPlacement | undefined;

  constructor(private readonly autoHideMs: number = OVERLAY_AUTO_HIDE_MS) {}

  show(input: string | OverlayShowPayload): void {
    const payload: OverlayShowPayload = typeof input === "string" ? { text: input } : input;
    const label = String(payload.text ?? "").trim().slice(0, 120);
    if (!label && !payload.bounds) return;
    const mode = payload.mode === "system" ? "system" : "background";

    try {
      const hasHighlight = Boolean(payload.bounds && payload.bounds.width >= 80 && payload.bounds.height >= 60);
      let targetRect: OverlayPlacement;
      let localPoint: { x: number; y: number } | undefined;

      if (hasHighlight && payload.bounds) {
        const dipRect = typeof screen.screenToDipRect === "function"
          ? screen.screenToDipRect(null, payload.bounds)
          : payload.bounds;
        targetRect = computeHighlightBounds(dipRect);
        if (payload.point) {
          const dipPt = typeof screen.screenToDipPoint === "function"
            ? screen.screenToDipPoint(payload.point)
            : payload.point;
          const rx = Math.round(dipPt.x - targetRect.x);
          const ry = Math.round(dipPt.y - targetRect.y);
          if (rx >= 0 && ry >= 0 && rx <= targetRect.width && ry <= targetRect.height) {
            localPoint = { x: rx, y: ry };
          }
        }
      } else {
        targetRect = computeOverlayPlacement(screen.getPrimaryDisplay().workArea);
      }

      if (!this.win || this.win.isDestroyed()) {
        this.win = new BrowserWindow({
          ...targetRect,
          frame: false,
          transparent: true,
          resizable: false,
          movable: false,
          focusable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          show: false,
          hasShadow: false,
          webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true }
        });
        this.win.setIgnoreMouseEvents(true, { forward: false });
        this.win.setAlwaysOnTop(true, "screen-saver");
        // Win10 2004+ WDA_EXCLUDEFROMCAPTURE: visible to human, invisible to WGC/PrintWindow/ScreenCapture
        this.win.setContentProtection(true);
        this.win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildOverlayHtml())}`);
      }

      const win = this.win;
      if (!sameOverlayBounds(this.lastBounds, targetRect)) {
        win.setBounds(targetRect);
        this.lastBounds = targetRect;
      }
      const layout = hasHighlight ? "highlight" : "banner";
      const script = `(function(){
        document.body.dataset.layout = ${JSON.stringify(layout)};
        var bar = document.getElementById('bar');
        var frame = document.getElementById('frame');
        if (bar) bar.dataset.mode = ${JSON.stringify(mode)};
        if (frame) frame.dataset.mode = ${JSON.stringify(mode)};
        var t = document.getElementById('t');
        var pt = document.getElementById('pt');
        if (t) t.textContent = ${JSON.stringify(label)};
        if (pt) pt.textContent = ${JSON.stringify(label)};
        var r = document.getElementById('ripple');
        if (r) {
          r.classList.remove('active');
          ${localPoint ? `r.style.left = '${localPoint.x}px'; r.style.top = '${localPoint.y}px'; void r.offsetWidth; r.classList.add('active');` : ""}
        }
      })();`;

      const apply = (): void => {
        win.webContents.executeJavaScript(script).catch(() => undefined);
        if (!win.isVisible()) win.showInactive();
      };
      if (win.webContents.isLoadingMainFrame()) {
        win.webContents.once("did-finish-load", apply);
      } else {
        apply();
      }

      if (this.hideTimer) clearTimeout(this.hideTimer);
      this.hideTimer = setTimeout(() => {
        this.lastBounds = undefined;
        if (this.win && !this.win.isDestroyed()) this.win.hide();
      }, this.autoHideMs);
      if (typeof this.hideTimer.unref === "function") this.hideTimer.unref();
    } catch {
      // overlay is purely visual; never let it break a tool call
    }
  }

  hide(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.lastBounds = undefined;
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.win.hide();
  }

  dispose(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.lastBounds = undefined;
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = undefined;
  }
}
