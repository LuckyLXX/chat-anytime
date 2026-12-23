import { relative, resolve } from "node:path";
import { WebContentsView, type BrowserWindow, type Rectangle } from "electron";
import { panelWorkUrl } from "../shared/protocol.js";
import type { PanelProtocolRoute } from "./panel-protocol.js";
import { validatePanelEntry } from "./panel-window.js";

/**
 * 可停靠面板视图控制器（main 进程）：
 * 把 `kind="panel"` 且 `mode="window"` 的作品以原生 `WebContentsView` 停靠在主窗口右侧预览栏。
 *
 * 与独立窗口版 `PanelWindowController` 共享同一个 `PanelProtocolRoute`：
 * - 顶级 origin 仍为 `pidesktop-file://w-<appId>`，与独立浮窗 100% 共享 `localStorage` / `IndexedDB`；
 * - 严格 `sandbox + contextIsolation + 无 preload + webSecurity: true`；
 * - 隐藏 / 切标签 / 弹层避让时仅从 `mainWindow.contentView` 摘除视图，不销毁页面、不丢状态；
 * - 弹出到独立浮窗时传 `keepMountAndService: true`，无损交接挂载与本地桥接服务。
 */

export interface PanelDockOpenRequest {
  id: string;
  title: string;
  workspace: string;
  filePath: string;
  reload?: boolean;
}

export type PanelDockOpenResult = { ok: true } | { ok: false; message: string };

export interface PanelDockDeps {
  route: PanelProtocolRoute;
  getHostWindow: () => BrowserWindow | undefined;
  openExternal: (url: string) => void;
  prepareClosed?: (appId: string) => (() => void) | undefined;
}

interface DockEntry {
  id: string;
  view: WebContentsView;
  attached: boolean;
}

function roundBounds(bounds: Rectangle): Rectangle {
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(0, Math.round(bounds.width)),
    height: Math.max(0, Math.round(bounds.height))
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class PanelDockController {
  private readonly entries = new Map<string, DockEntry>();
  private readonly openings = new Map<string, Promise<PanelDockOpenResult>>();

  constructor(private readonly deps: PanelDockDeps) {}

  async open(request: PanelDockOpenRequest): Promise<PanelDockOpenResult> {
    const pending = this.openings.get(request.id);
    if (pending) return pending;
    const task = this.openInner(request).finally(() => {
      this.openings.delete(request.id);
    });
    this.openings.set(request.id, task);
    return task;
  }

  private async openInner(request: PanelDockOpenRequest): Promise<PanelDockOpenResult> {
    const existing = this.entries.get(request.id);
    if (existing && !existing.view.webContents.isDestroyed()) {
      if (request.reload !== true) return { ok: true };
      const page = await this.preparePage(request);
      if (!page.ok) {
        return { ok: false, message: `${page.message}（停靠面板仍显示上一次加载的页面）` };
      }
      if (existing.view.webContents.isDestroyed()) {
        this.deps.route.unmount(request.id);
        return { ok: false, message: "停靠面板视图已销毁，无法重新加载" };
      }
      try {
        await existing.view.webContents.loadURL(page.url);
        return { ok: true };
      } catch (error) {
        this.destroyEntry(request.id, existing, false);
        return { ok: false, message: `停靠面板重新加载失败：${errorText(error)}` };
      }
    }

    const page = await this.preparePage(request);
    if (!page.ok) return page;

    let view: WebContentsView | undefined;
    try {
      view = new WebContentsView({
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true
        }
      });
      view.webContents.setWindowOpenHandler(({ url: target }) => {
        this.deps.openExternal(target);
        return { action: "deny" };
      });
      const entry: DockEntry = { id: request.id, view, attached: false };
      this.entries.set(request.id, entry);
      await view.webContents.loadURL(page.url);
      if (view.webContents.isDestroyed()) {
        this.destroyEntry(request.id, entry, false);
        return { ok: false, message: "停靠面板视图在加载完成前被关闭" };
      }
      return { ok: true };
    } catch (error) {
      if (view) {
        const current = this.entries.get(request.id);
        if (current?.view === view) this.destroyEntry(request.id, current, false);
        else {
          this.deps.route.unmount(request.id);
          if (!view.webContents.isDestroyed()) view.webContents.close();
        }
      } else {
        this.deps.route.unmount(request.id);
      }
      return { ok: false, message: `停靠面板加载失败：${errorText(error)}` };
    }
  }

  setLayout(id: string, input: { visible: boolean; bounds?: Rectangle }): void {
    const entry = this.entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    const host = this.deps.getHostWindow();
    if (!host || host.isDestroyed()) return;

    if (!input.visible || !input.bounds || input.bounds.width <= 4 || input.bounds.height <= 4) {
      this.detachEntry(entry, host);
      return;
    }

    // 同时只挂一个停靠微应用视图，防止多个 WebContentsView 叠盖。
    for (const other of this.entries.values()) {
      if (other.id !== id && other.attached) this.detachEntry(other, host);
    }

    if (!entry.attached) {
      try {
        host.contentView.addChildView(entry.view);
        entry.attached = true;
      } catch {
        return;
      }
    }
    try {
      entry.view.setBounds(roundBounds(input.bounds));
    } catch {
      // 窗口正在销毁或几何暂不可用时静默忽略
    }
  }

  hideAll(): void {
    const host = this.deps.getHostWindow();
    for (const entry of this.entries.values()) {
      if (entry.attached) this.detachEntry(entry, host);
    }
  }

  reload(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    entry.view.webContents.reload();
  }

  isOpen(id: string): boolean {
    const entry = this.entries.get(id);
    return Boolean(entry && !entry.view.webContents.isDestroyed());
  }

  isPanelWebContents(webContentsId: number): boolean {
    for (const entry of this.entries.values()) {
      if (!entry.view.webContents.isDestroyed() && entry.view.webContents.id === webContentsId) return true;
    }
    return false;
  }

  contentsFor(id: string): WebContentsView["webContents"] | undefined {
    const entry = this.entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return undefined;
    return entry.view.webContents;
  }

  close(id: string, options?: { keepMountAndService?: boolean }): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    const keep = options?.keepMountAndService === true;
    this.destroyEntry(id, entry, keep);
    if (!keep) {
      const cleanup = this.deps.prepareClosed?.(id);
      if (cleanup) {
        setImmediate(() => {
          try {
            cleanup();
          } catch {
            // 收尾异常不影响关闭流程
          }
        });
      }
    }
    return true;
  }

  dispose(): void {
    const ids = [...this.entries.keys()];
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (entry) this.destroyEntry(id, entry, true);
    }
  }

  private async preparePage(request: PanelDockOpenRequest): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
    const validation = await validatePanelEntry(request.workspace, request.filePath);
    if (!validation.ok) return validation;
    const host = this.deps.route.mount({ appId: request.id, workspace: request.workspace });
    const entryRelative = relative(resolve(request.workspace), resolve(validation.filePath));
    return { ok: true, url: panelWorkUrl(host, entryRelative) };
  }

  private detachEntry(entry: DockEntry, host: BrowserWindow | undefined): void {
    if (!entry.attached) return;
    entry.attached = false;
    if (!host || host.isDestroyed()) return;
    try {
      host.contentView.removeChildView(entry.view);
    } catch {
      // 视图可能已被宿主摘除
    }
  }

  private destroyEntry(id: string, entry: DockEntry, keepMount: boolean): void {
    if (this.entries.get(id) === entry) this.entries.delete(id);
    this.detachEntry(entry, this.deps.getHostWindow());
    if (!keepMount) this.deps.route.unmount(id);
    if (!entry.view.webContents.isDestroyed()) {
      try {
        entry.view.webContents.close();
      } catch {
        // ignore close errors on tearing down
      }
    }
  }
}
