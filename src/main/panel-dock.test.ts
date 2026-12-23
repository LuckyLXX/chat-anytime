import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createdViews: Array<{
  options: Record<string, unknown>;
  bounds: unknown;
  loadedUrls: string[];
  reloadCount: number;
  closed: boolean;
  windowOpenHandler?: (details: { url: string }) => unknown;
  webContents: {
    id: number;
    loadURL: (url: string) => Promise<void>;
    reload: () => void;
    close: () => void;
    isDestroyed: () => boolean;
    setWindowOpenHandler: (fn: (details: { url: string }) => unknown) => void;
  };
  setBounds: (rect: unknown) => void;
}> = [];

let nextWcId = 100;
let failLoad = false;

vi.mock("electron", () => {
  class MockWebContentsView {
    options: Record<string, unknown>;
    bounds: unknown;
    loadedUrls: string[] = [];
    reloadCount = 0;
    closed = false;
    windowOpenHandler?: (details: { url: string }) => unknown;
    webContents: {
      id: number;
      loadURL: (url: string) => Promise<void>;
      reload: () => void;
      close: () => void;
      isDestroyed: () => boolean;
      setWindowOpenHandler: (fn: (details: { url: string }) => unknown) => void;
    };

    constructor(options: Record<string, unknown>) {
      this.options = options;
      const wcId = nextWcId++;
      this.webContents = {
        id: wcId,
        loadURL: async (url: string) => {
          if (failLoad) throw new Error("ERR_FAILED");
          this.loadedUrls.push(url);
        },
        reload: () => {
          this.reloadCount += 1;
        },
        close: () => {
          this.closed = true;
        },
        isDestroyed: () => this.closed,
        setWindowOpenHandler: (fn) => {
          this.windowOpenHandler = fn;
        }
      };
      createdViews.push(this);
    }

    setBounds(rect: unknown): void {
      this.bounds = rect;
    }
  }

  return { WebContentsView: MockWebContentsView };
});

import { PanelDockController } from "./panel-dock.js";
import type { PanelProtocolRoute } from "./panel-protocol.js";

const temps: string[] = [];
function makeWorkspace(): { workspace: string; filePath: string } {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-dock-"));
  temps.push(dir);
  mkdirSync(join(dir, "app"), { recursive: true });
  const filePath = join(dir, "app", "index.html");
  writeFileSync(filePath, "<h1>docked</h1>");
  return { workspace: dir, filePath };
}

beforeEach(() => {
  createdViews.length = 0;
  failLoad = false;
  nextWcId = 100;
});

afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

function createHarness() {
  const mounted = new Map<string, string>();
  const unmounted: string[] = [];
  const externalUrls: string[] = [];
  const children: unknown[] = [];
  const cleanedUp: string[] = [];
  const host = {
    isDestroyed: () => false,
    contentView: {
      addChildView: (view: unknown) => { children.push(view); },
      removeChildView: (view: unknown) => {
        const idx = children.indexOf(view);
        if (idx >= 0) children.splice(idx, 1);
      }
    }
  };
  const route = {
    mount: ({ appId, workspace }: { appId: string; workspace: string }) => {
      const h = `w-${appId}`;
      mounted.set(appId, workspace);
      return h;
    },
    unmount: (appId: string) => {
      unmounted.push(appId);
      mounted.delete(appId);
    }
  } as unknown as PanelProtocolRoute;

  const controller = new PanelDockController({
    route,
    getHostWindow: () => host as never,
    openExternal: (url) => externalUrls.push(url),
    prepareClosed: (appId) => () => cleanedUp.push(appId)
  });

  return { controller, mounted, unmounted, externalUrls, children, cleanedUp };
}

describe("PanelDockController", () => {
  it("opens docked WebContentsView with strict sandbox, no preload, and tracks webContentsId", async () => {
    const ws = makeWorkspace();
    const { controller, mounted, externalUrls } = createHarness();
    const res = await controller.open({ id: "git-manager", title: "Git 管理器", workspace: ws.workspace, filePath: ws.filePath });
    expect(res).toEqual({ ok: true });
    expect(mounted.has("git-manager")).toBe(true);
    expect(createdViews).toHaveLength(1);
    const view = createdViews[0]!;
    const prefs = view.options.webPreferences as Record<string, unknown>;
    expect(prefs).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true });
    expect(prefs.preload).toBeUndefined();
    expect(view.loadedUrls[0]).toContain("pidesktop-file://w-git-manager/");
    expect(controller.isPanelWebContents(view.webContents.id)).toBe(true);
    expect(controller.isOpen("git-manager")).toBe(true);

    // 外部链接交 openExternal 并拒绝弹窗
    expect(view.windowOpenHandler?.({ url: "https://example.com" })).toEqual({ action: "deny" });
    expect(externalUrls).toEqual(["https://example.com"]);
  });

  it("switches visibility without destroying view and keeps only one view attached", async () => {
    const ws = makeWorkspace();
    const { controller, children } = createHarness();
    await controller.open({ id: "a", title: "A", workspace: ws.workspace, filePath: ws.filePath });
    await controller.open({ id: "b", title: "B", workspace: ws.workspace, filePath: ws.filePath });

    controller.setLayout("a", { visible: true, bounds: { x: 10.4, y: 20.6, width: 400.2, height: 500.8 } });
    expect(children).toHaveLength(1);
    expect(createdViews[0]!.bounds).toEqual({ x: 10, y: 21, width: 400, height: 501 });

    controller.setLayout("b", { visible: true, bounds: { x: 0, y: 0, width: 320, height: 480 } });
    expect(children).toHaveLength(1);
    expect(children[0]).toBe(createdViews[1]);

    controller.setLayout("b", { visible: false });
    expect(children).toHaveLength(0);
    expect(controller.isOpen("a")).toBe(true);
    expect(controller.isOpen("b")).toBe(true);
  });

  it("reloads existing view with loadURL on reload:true and destroys on load failure", async () => {
    const ws = makeWorkspace();
    const { controller, unmounted } = createHarness();
    await controller.open({ id: "git", title: "Git", workspace: ws.workspace, filePath: ws.filePath });
    await controller.open({ id: "git", title: "Git", workspace: ws.workspace, filePath: ws.filePath, reload: false });
    expect(createdViews[0]!.loadedUrls).toHaveLength(1);

    await controller.open({ id: "git", title: "Git", workspace: ws.workspace, filePath: ws.filePath, reload: true });
    expect(createdViews[0]!.loadedUrls).toHaveLength(2);

    controller.reload("git");
    expect(createdViews[0]!.reloadCount).toBe(1);

    failLoad = true;
    const failed = await controller.open({ id: "broken", title: "Broken", workspace: ws.workspace, filePath: ws.filePath });
    expect(failed.ok).toBe(false);
    expect(unmounted).toContain("broken");
    expect(controller.isOpen("broken")).toBe(false);
  });

  it("close cleans up mount and runs deferred prepareClosed; undock keepMountAndService preserves both", async () => {
    const ws = makeWorkspace();
    const { controller, unmounted, cleanedUp } = createHarness();
    await controller.open({ id: "undock-me", title: "U", workspace: ws.workspace, filePath: ws.filePath });
    expect(controller.close("undock-me", { keepMountAndService: true })).toBe(true);
    await new Promise((r) => setImmediate(r));
    expect(unmounted).toEqual([]);
    expect(cleanedUp).toEqual([]);

    await controller.open({ id: "close-me", title: "C", workspace: ws.workspace, filePath: ws.filePath });
    expect(controller.close("close-me")).toBe(true);
    expect(unmounted).toEqual(["close-me"]);
    await new Promise((r) => setImmediate(r));
    expect(cleanedUp).toEqual(["close-me"]);
  });
});
