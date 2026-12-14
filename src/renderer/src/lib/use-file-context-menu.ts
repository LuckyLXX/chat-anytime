import { AppWindow, Copy, ExternalLink, Eye, FolderOpen } from "lucide-react";
import { createElement, useCallback, useRef, useState } from "react";
import type { FileApplicationInfo } from "../../../shared/protocol";
import type { ContextMenuItem } from "../components/ContextMenu";

/** 渲染端按扩展名缓存已探测到的系统关联应用（如 .docx → [WPS, Word]）。 */
const fileAppsCache = new Map<string, FileApplicationInfo[]>();

const INITIAL_QUERY_WAIT_MS = 280;

function extensionKey(relativePath: string): string {
  const base = relativePath.split(/[\\/]/u).at(-1)?.toLowerCase() ?? "";
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot) : "";
}

export function joinWorkspaceAbsolutePath(workspace: string, relativePath: string): string {
  const separator = workspace.includes("\\") ? "\\" : "/";
  const root = workspace.replace(/[\\/]+$/u, "");
  if (!relativePath) return root;
  const rel = relativePath.replace(/^[/\\]+/u, "").replaceAll("/", separator);
  return `${root}${separator}${rel}`;
}

export function clearFileAppsCacheForTest(): void {
  fileAppsCache.clear();
}

export interface BuildFileMenuOptions {
  workspace: string;
  relativePath: string;
  apps?: FileApplicationInfo[];
  loadingApps?: boolean;
  onOpenPreview?(): void;
  onOpenDefault(): void;
  onOpenWithApp(app: FileApplicationInfo): void;
  onRevealInExplorer(): void;
  onCopyText(text: string): void;
  /** 插在最前面（如预览标签的「关闭其他 / 关闭左侧 / 关闭右侧」）：标签右键菜单
   *  按标准习惯先给标签操作、再给文件操作。 */
  leadingItems?: ContextMenuItem[];
  /** 插在「打开预览」之后、「外部打开」之前（如文件树的「添加到聊天」）。 */
  extraTopItems?: ContextMenuItem[];
  /** 插在最底部分隔线之后（如交付产物的「查看变更 / 回滚」，或文件树的重命名/删除）。 */
  extraBottomItems?: ContextMenuItem[];
}

/** 构造统一的文件右键菜单（交付产物行、文件树文件行、预览标签共用）。 */
export function buildFileOpenMenuItems({
  workspace,
  relativePath,
  apps,
  loadingApps = false,
  onOpenPreview,
  onOpenDefault,
  onOpenWithApp,
  onRevealInExplorer,
  onCopyText,
  leadingItems,
  extraTopItems,
  extraBottomItems
}: BuildFileMenuOptions): ContextMenuItem[] {
  const defaultApp = apps?.find((app) => app.isDefault) ?? apps?.[0];
  const openWithChildren: ContextMenuItem[] = apps && apps.length > 0
    ? [
        ...apps.map((app) => ({
          key: `app:${app.id}`,
          label: app.name,
          icon: app.icon ?? createElement(AppWindow, { size: 14 }),
          badge: app.isDefault ? "默认" : undefined,
          onClick: () => onOpenWithApp(app)
        })),
        { key: "app-divider", divider: true },
        {
          key: "app-reveal",
          label: "在资源管理器中显示",
          icon: createElement(FolderOpen, { size: 14 }),
          onClick: onRevealInExplorer
        }
      ]
    : loadingApps
      ? [{ key: "apps-loading", label: "正在检测已安装应用…", disabled: true }]
      : [];

  const items: ContextMenuItem[] = [];
  if (leadingItems && leadingItems.length > 0) {
    items.push(...leadingItems);
  }
  if (onOpenPreview) {
    items.push({ key: "preview", label: "打开预览", icon: createElement(Eye, { size: 14 }), onClick: onOpenPreview });
  }
  if (extraTopItems && extraTopItems.length > 0) {
    items.push(...extraTopItems);
  }
  items.push({
    key: "open-default",
    label: defaultApp ? `用 ${defaultApp.name} 打开` : "用系统默认应用打开",
    icon: defaultApp?.icon ?? createElement(ExternalLink, { size: 14 }),
    onClick: onOpenDefault
  });
  if (openWithChildren.length > 0) {
    items.push({
      key: "open-with",
      label: "打开方式",
      icon: createElement(AppWindow, { size: 14 }),
      children: openWithChildren
    });
  }
  items.push({ key: "sep-location", divider: true });
  items.push({
    key: "reveal",
    label: "在资源管理器中显示",
    icon: createElement(FolderOpen, { size: 14 }),
    onClick: onRevealInExplorer
  });
  items.push({
    key: "copy-rel",
    label: "复制相对路径",
    icon: createElement(Copy, { size: 14 }),
    onClick: () => onCopyText(relativePath)
  });
  items.push({
    key: "copy-abs",
    label: "复制绝对路径",
    icon: createElement(Copy, { size: 14 }),
    onClick: () => onCopyText(joinWorkspaceAbsolutePath(workspace, relativePath))
  });
  if (extraBottomItems && extraBottomItems.length > 0) {
    items.push({ key: "sep-extra", divider: true });
    items.push(...extraBottomItems);
  }
  return items;
}

export interface FileMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

export interface OpenFileMenuRequest {
  x: number;
  y: number;
  workspace: string;
  relativePath: string;
  onOpenPreview?(): void;
  onError?(message: string): void;
  /** 插在整个菜单最前面（标签操作优先于文件操作）。 */
  leadingItems?: ContextMenuItem[];
  extraTopItems?: ContextMenuItem[];
  extraBottomItems?: ContextMenuItem[];
}

/**
 * 统一的文件右键菜单 Hook：
 * - 命中扩展名缓存时 0ms 瞬开完整「打开方式」列表；
 * - 首次遇到新扩展名时最多等 280ms，超时先弹菜单，后台返回后原地热更新子菜单。
 */
export function useFileContextMenu(): {
  fileMenu: FileMenuState | null;
  closeFileMenu(): void;
  openFileMenu(request: OpenFileMenuRequest): void;
} {
  const [fileMenu, setFileMenu] = useState<FileMenuState | null>(null);
  const tokenRef = useRef(0);

  const closeFileMenu = useCallback((): void => {
    tokenRef.current += 1;
    setFileMenu(null);
  }, []);

  const openFileMenu = useCallback((request: OpenFileMenuRequest): void => {
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    const { x, y, workspace, relativePath, onOpenPreview, onError, leadingItems, extraTopItems, extraBottomItems } = request;
    const reportError = (error: unknown, fallback: string): void => {
      onError?.(error instanceof Error ? error.message : fallback);
    };
    const build = (apps?: FileApplicationInfo[], loadingApps = false): ContextMenuItem[] =>
      buildFileOpenMenuItems({
        workspace,
        relativePath,
        apps,
        loadingApps,
        onOpenPreview,
        onOpenDefault: () => {
          const openDefault = window.piDesktop.openWorkspaceFileDefault;
          if (openDefault) {
            void openDefault(workspace, relativePath).catch((error) => reportError(error, "打开文件失败"));
          } else {
            void window.piDesktop.revealInExplorer(workspace, relativePath).catch((error) => reportError(error, "打开失败"));
          }
        },
        onOpenWithApp: (app) => {
          const openWith = window.piDesktop.openWorkspaceFileWithApp;
          if (openWith) {
            void openWith(workspace, relativePath, app.id).catch((error) => reportError(error, `使用 ${app.name} 打开失败`));
          } else {
            void window.piDesktop.openWorkspaceFileDefault?.(workspace, relativePath).catch((error) => reportError(error, "打开文件失败"));
          }
        },
        onRevealInExplorer: () => {
          void window.piDesktop.revealInExplorer(workspace, relativePath).catch((error) => reportError(error, "打开资源管理器失败"));
        },
        onCopyText: (text) => {
          void navigator.clipboard?.writeText(text).catch((error) => reportError(error, "复制失败"));
        },
        leadingItems,
        extraTopItems,
        extraBottomItems
      });

    const ext = extensionKey(relativePath);
    const listApps = window.piDesktop.listFileApplications;
    if (!ext || !listApps) {
      setFileMenu({ x, y, items: build(undefined, false) });
      return;
    }

    const cached = fileAppsCache.get(ext);
    if (cached !== undefined) {
      setFileMenu({ x, y, items: build(cached, false) });
      return;
    }

    let settled = false;
    const fallbackTimer = window.setTimeout(() => {
      if (settled || tokenRef.current !== token) return;
      setFileMenu({ x, y, items: build(undefined, true) });
    }, INITIAL_QUERY_WAIT_MS);

    void listApps(workspace, relativePath)
      .then((apps) => {
        settled = true;
        window.clearTimeout(fallbackTimer);
        fileAppsCache.set(ext, apps);
        if (tokenRef.current !== token) return;
        setFileMenu({ x, y, items: build(apps, false) });
      })
      .catch(() => {
        settled = true;
        window.clearTimeout(fallbackTimer);
        if (tokenRef.current !== token) return;
        setFileMenu({ x, y, items: build([], false) });
      });
  }, []);

  return { fileMenu, closeFileMenu, openFileMenu };
}
