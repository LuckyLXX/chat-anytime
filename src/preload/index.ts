import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { AttachmentImportOutcome, AttachmentImportRequest, BrowserElementPick, BrowserTextSelection, BrowserPreviewCommand, BrowserPreviewState, BrowserTabsEvent, DesktopApi, GalleryPanelOptions, GalleryServiceStartRequest, RuntimeCommand, RuntimeMessage, SshBatchSummary, SshCommand, SshEventData, SshRevealEvent, TerminalCommand, TerminalEventData } from "../shared/protocol.js";

const api: DesktopApi = {
  platform: process.platform,
  setTitleBarOverlay: (options) => ipcRenderer.invoke("desktop:set-titlebar-overlay", options),
  bootstrap: () => ipcRenderer.invoke("desktop:bootstrap"),
  chooseWorkspace: () => ipcRenderer.invoke("desktop:choose-workspace"),
  chooseAttachments: (workspace?: string) => ipcRenderer.invoke("desktop:choose-attachments", workspace),
  importAttachments: (request: AttachmentImportRequest) => ipcRenderer.invoke("desktop:import-attachments", request) as Promise<AttachmentImportOutcome>,
  // 拖拽 / 剪贴板的 File 取真实磁盘路径（Electron 32 起 File.path 已移除，必须走 webUtils）。
  // 剪贴板位图（截图 / 复制图片）没有磁盘路径，返回空串。
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file) ?? "";
    } catch {
      return "";
    }
  },
  chooseSshUploadFiles: (workspace?: string) => ipcRenderer.invoke("desktop:choose-ssh-upload-files", workspace),
  readClipboardImage: () => ipcRenderer.invoke("desktop:read-clipboard-image"),
  choosePreviewFile: () => ipcRenderer.invoke("desktop:choose-preview-file"),
  readWorkspaceFile: (relativePath: string, workspace?: string) => ipcRenderer.invoke("desktop:read-workspace-file", relativePath, workspace),
  writeWorkspaceFile: (relativePath: string, content: string, workspace?: string) => ipcRenderer.invoke("desktop:write-workspace-file", relativePath, content, workspace),
  listWorkspaceDirectory: (workspace: string, relativePath?: string) => ipcRenderer.invoke("desktop:list-workspace-directory", workspace, relativePath),
  searchWorkspaceFiles: (workspace: string, query: string) => ipcRenderer.invoke("desktop:search-workspace-files", workspace, query),
  createWorkspaceFile: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:create-workspace-file", workspace, relativePath),
  createWorkspaceDirectory: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:create-workspace-directory", workspace, relativePath),
  deleteWorkspaceEntry: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:delete-workspace-entry", workspace, relativePath),
  renameWorkspaceEntry: (workspace: string, relativePath: string, newName: string) => ipcRenderer.invoke("desktop:rename-workspace-entry", workspace, relativePath, newName),
  revealInExplorer: (workspace: string, relativePath?: string) => ipcRenderer.invoke("desktop:reveal-in-explorer", workspace, relativePath),
  readWorkspaceFileBytes: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:read-workspace-file-bytes", workspace, relativePath),
  readWorkspaceFileDiff: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:read-workspace-file-diff", workspace, relativePath),
  openWorkspaceFileDefault: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:open-workspace-file-default", workspace, relativePath),
  listFileApplications: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:list-file-applications", workspace, relativePath),
  openWorkspaceFileWithApp: (workspace: string, relativePath: string, appId: string) => ipcRenderer.invoke("desktop:open-workspace-file-with-app", workspace, relativePath, appId),
  convertOfficeToPdf: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:convert-office-to-pdf", workspace, relativePath),
  workspaceDirectoryExists: (path: string) => ipcRenderer.invoke("desktop:workspace-directory-exists", path),
  statWorkspaceFile: (workspace: string, relativePath: string) => ipcRenderer.invoke("desktop:stat-workspace-file", workspace, relativePath),
  galleryFileUrl: (filePath: string, workspace?: string) => ipcRenderer.invoke("gallery:file-url", filePath, workspace),
  widgetRuntimeUrl: () => ipcRenderer.invoke("widget:runtime-url"),
  galleryThumb: (fileName: string) => ipcRenderer.invoke("gallery:thumb", fileName),
  galleryAwaitService: (input: { url: string; timeoutMs?: number }) => ipcRenderer.invoke("gallery:await-service", input),
  galleryServiceStart: (input: GalleryServiceStartRequest) => ipcRenderer.invoke("gallery:service-start", input),
  galleryServiceStop: (id: string) => ipcRenderer.invoke("gallery:service-stop", id),
  galleryServiceRestart: (id: string) => ipcRenderer.invoke("gallery:service-restart", id),
  galleryOpenPanel: (input: { id: string; title: string; workspace: string; filePath: string; panel?: GalleryPanelOptions; reload?: boolean; runToken?: number }) => ipcRenderer.invoke("gallery:open-panel", input),
  galleryDockPanel: (input: { id: string; title: string; workspace: string; filePath: string; reload?: boolean; runToken?: number }) => ipcRenderer.invoke("gallery:dock-panel", input),
  galleryDockLayout: (input) => ipcRenderer.invoke("gallery:dock-layout", input),
  galleryDockReload: (id: string) => ipcRenderer.invoke("gallery:dock-reload", id),
  galleryDockClose: (id: string) => ipcRenderer.invoke("gallery:dock-close", id),
  galleryUndockPanel: (input: { id: string; title: string; workspace: string; filePath: string; panel?: GalleryPanelOptions }) => ipcRenderer.invoke("gallery:undock-panel", input),
  galleryWorkspacePinsGet: () => ipcRenderer.invoke("gallery:workspace-pins-get"),
  galleryWorkspacePinsSet: (input) => ipcRenderer.invoke("gallery:workspace-pins-set", input),
  galleryDataMeasure: (appId: string) => ipcRenderer.invoke("gallery:data-measure", appId),
  galleryDataClear: (appId: string) => ipcRenderer.invoke("gallery:data-clear", appId),
  galleryPickPath: (input: { workspace: string; mode: "file" | "directory" | "image" }) => ipcRenderer.invoke("gallery:pick-path", input),
  galleryChooseExportPath: (suggestedFileName: string) => ipcRenderer.invoke("gallery:choose-export-path", suggestedFileName),
  galleryChooseImportPackage: () => ipcRenderer.invoke("gallery:choose-import-package"),
  galleryChooseForkDirectory: () => ipcRenderer.invoke("gallery:choose-fork-directory"),
  themeImport: (kind: "dir" | "css") => ipcRenderer.invoke("appearance:theme-import", kind),
  themePromote: (themeId: string) => ipcRenderer.invoke("appearance:theme-promote", themeId),
  themeChooseUpload: (kind: "file" | "dir") => ipcRenderer.invoke("appearance:theme-choose-upload", kind),
  browserPreview: (command: BrowserPreviewCommand) => ipcRenderer.invoke("browser-preview:command", command),
  browserAutomationCancel: (tabId: string) => ipcRenderer.invoke("browser-automation:cancel", tabId),
  browserAutomationControl: (tabId: string, action: "takeover" | "resume") => ipcRenderer.invoke("browser-automation:control", tabId, action),
  terminal: (command: TerminalCommand) => ipcRenderer.invoke("terminal:command", command),
  ssh: (command: SshCommand) => ipcRenderer.invoke("ssh:command", command),
  send: (command: RuntimeCommand) => ipcRenderer.invoke("runtime:send", command),
  onWindowState: (listener: (state: { focused: boolean; visible: boolean }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: { focused: boolean; visible: boolean }): void => listener(state);
    ipcRenderer.on("app:window-state", handler);
    return () => ipcRenderer.removeListener("app:window-state", handler);
  },
  onRuntimeMessage: (listener: (message: RuntimeMessage) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, message: RuntimeMessage): void => listener(message);
    ipcRenderer.on("runtime:message", handler);
    return () => ipcRenderer.removeListener("runtime:message", handler);
  },
  onBrowserPreviewState: (tabId?: string, listener?: (state: BrowserPreviewState) => void) => {
    const eventChannel = tabId === undefined ? "browser-preview:state" : `browser-preview:state:${tabId}`;
    const stateListener = listener ?? (() => {});
    const handler = (_event: Electron.IpcRendererEvent, state: BrowserPreviewState): void => stateListener(state);
    ipcRenderer.on(eventChannel, handler);
    return () => ipcRenderer.removeListener(eventChannel, handler);
  },
  onBrowserTabsChanged: (listener: (event: BrowserTabsEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, event: BrowserTabsEvent): void => listener(event);
    ipcRenderer.on("browser-preview:tabs", handler);
    return () => ipcRenderer.removeListener("browser-preview:tabs", handler);
  },
  onBrowserElementPicked: (listener: (pick: BrowserElementPick) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, pick: BrowserElementPick): void => listener(pick);
    ipcRenderer.on("browser-preview:pick", handler);
    return () => ipcRenderer.removeListener("browser-preview:pick", handler);
  },
  onBrowserTextSelected: (listener: (selection: BrowserTextSelection) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, selection: BrowserTextSelection): void => listener(selection);
    ipcRenderer.on("browser-preview:selection", handler);
    return () => ipcRenderer.removeListener("browser-preview:selection", handler);
  },
  onTerminalData: (terminalId: string, listener: (event: TerminalEventData) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, event: TerminalEventData): void => listener(event);
    const channel = `terminal:data:${terminalId}`;
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  onSshData: (terminalId: string, listener: (event: SshEventData) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, event: SshEventData): void => listener(event);
    const channel = `ssh:data:${terminalId}`;
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  onSshReveal: (listener: (event: SshRevealEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, event: SshRevealEvent): void => listener(event);
    ipcRenderer.on("ssh:reveal", handler);
    return () => ipcRenderer.removeListener("ssh:reveal", handler);
  },
  onSshHostsChanged: (listener: () => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("ssh:hosts-changed", handler);
    return () => ipcRenderer.removeListener("ssh:hosts-changed", handler);
  },
  onSshTriageChanged: (listener: () => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("ssh:triage-changed", handler);
    return () => ipcRenderer.removeListener("ssh:triage-changed", handler);
  },
  onSshBatchProgress: (listener: (batch: SshBatchSummary) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, batch: SshBatchSummary): void => listener(batch);
    ipcRenderer.on("ssh:batch-progress", handler);
    return () => ipcRenderer.removeListener("ssh:batch-progress", handler);
  }
};

contextBridge.exposeInMainWorld("piDesktop", api);