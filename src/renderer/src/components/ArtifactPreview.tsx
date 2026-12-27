import { AlertCircle, AppWindow, Bot, Check, ChevronDown, ChevronsLeft, ChevronsRight, ClipboardList, Code2, ExternalLink, Eye, File, FileCode2, FileDiff, FileText, Globe2, Hammer, Layers, LayoutGrid, ListChecks, ListTree, LoaderCircle, Maximize2, Minimize2, Pause, Pencil, Pin, PinOff, Play, Plus, RotateCw, Server, Sparkles, SquareX, Terminal, X, XCircle } from "lucide-react";
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import type { BrowserElementPick, BrowserPreviewState, BrowserTextSelection, DelegationProgress, WorkspaceFilePreview } from "../../../shared/protocol";
import { IMAGE_PREVIEW_LIMIT_BYTES, workspaceFilePreviewUrl } from "../../../shared/protocol";
import { delegationRoleLabels } from "../../../shared/locale";
import { artifactSandbox, buildArtifactPreviewSource, buildWidgetThemeCss, DYNAMIC_PREVIEW_ACTIONS, isDynamicArtifact, PREVIEW_SIZE_MESSAGE, previewBaseHrefFromFileUrl, WIDGET_ACTION_MESSAGE, WIDGET_THEME_MESSAGE, type Artifact, type DynamicPreviewAction, type WidgetThemeTokens } from "../lib/content";
import { getWidgetRuntimeUrl, useThemeTokens } from "../lib/widget-theme";
import { galleryAbsolutePath, type GalleryApp } from "../../../shared/gallery";
import { extractMarkdownHeadings, type MarkdownHeading } from "../lib/content-pipeline";
import { layoutDeviceFrame, storedPreviewDevice, storedPreviewFit, storePreviewDevice, storePreviewFit, type PreviewDeviceId } from "../lib/preview-device";
import { resolvePreviewKind } from "../lib/preview-kind";
import { previewTabCloseCounts, previewTabCloseIds, type PreviewTabCloseOperation } from "../lib/preview-tabs";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { FileTypeIcon } from "./FileTypeIcon";
import { MarkdownOutline } from "./MarkdownOutline";
import type { PreviewSelection } from "../lib/preview-selection";
import { PreviewSelectionPopover } from "./PreviewSelectionPopover";
import { ReviewAnnotationTray } from "./ReviewAnnotationTray";
import {
  formatBrowserAnchor,
  formatSelectionAnchor,
  type ReviewAnnotation,
  type ReviewAnnotationInput
} from "../lib/review-annotations";
import type { EditorSaveStatus } from "./MarkdownEditor";
import { CodeBlock, MarkdownPreviewContent } from "./RichContent";
import { PreviewDeviceMenu } from "./PreviewDeviceMenu";
import { DockedPanelView } from "./DockedPanelView";
import { useFileContextMenu } from "../lib/use-file-context-menu";

// Vditor 体积大且只在「编辑 markdown」时用到：拆出首包，打开编辑器时再加载。
const MarkdownEditor = lazy(() => import("./MarkdownEditor").then((module) => ({ default: module.MarkdownEditor })));
// 预览面板的重型子页按需加载：xterm/浏览器/SSH 只在对应标签第一次打开时进入，
// 不拖慢应用冷启动与首屏解析（ArtifactPreview 本身在空态也会挂载）。
const BrowserPreview = lazy(() => import("./BrowserPreview").then((module) => ({ default: module.BrowserPreview })));
const TerminalPanel = lazy(() => import("./TerminalPanel").then((module) => ({ default: module.TerminalPanel })));
const SshPanel = lazy(() => import("./SshPanel").then((module) => ({ default: module.SshPanel })));
const SshBatchWorkbench = lazy(() => import("./SshBatchWorkbench").then((module) => ({ default: module.SshBatchWorkbench })));
const SshTerminalPanel = lazy(() => import("./SshTerminalPanel").then((module) => ({ default: module.SshTerminalPanel })));
const DiffView = lazy(() => import("./DiffView").then((module) => ({ default: module.DiffView })));
const OfficePreview = lazy(() => import("./OfficePreview").then((module) => ({ default: module.OfficePreview })));
const DrawioPreview = lazy(() => import("./DrawioPreview").then((module) => ({ default: module.DrawioPreview })));
const DelegationTranscriptPane = lazy(() => import("./DelegationTranscript").then((module) => ({ default: module.DelegationTranscriptPane })));

function PreviewPaneFallback({ label }: { label: string }): ReactNode {
  return <div className="preview-empty-state"><LoaderCircle size={18} className="spinning" /><span>{label}</span></div>;
}

const ArtifactPreviewIframe = memo(function ArtifactPreviewIframe({
  artifact,
  assetBase,
  theme,
  tailwindUrl,
  frameRef,
  onLoad
}: {
  artifact: Artifact;
  assetBase: string | null | undefined;
  theme: WidgetThemeTokens;
  tailwindUrl?: string;
  frameRef: { current: HTMLIFrameElement | null };
  onLoad(event: SyntheticEvent<HTMLIFrameElement>): void;
}): ReactNode {
  const effectiveBase = assetBase ?? artifact.baseHref;
  const srcDoc = useMemo(
    () => buildArtifactPreviewSource(artifact, {
      ...(effectiveBase ? { baseHref: effectiveBase } : {}),
      theme,
      tailwindUrl
    }),
    [artifact, effectiveBase, tailwindUrl, theme]
  );
  return (
    <iframe
      ref={frameRef}
      title={artifact.title}
      sandbox={artifactSandbox(artifact)}
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      onLoad={onLoad}
    />
  );
});

export type PreviewTarget =
  | { type: "artifact"; artifact: Artifact }
  /** galleryId：该浏览器标签属于哪个作品（「运行」重开时据此找旧标签；关闭时清理）。
   *  focusAddress：一次性聚焦地址栏的令牌（命令面板/快捷键新建浏览器标签时带上，
   *  面板挂上后就能直接输网址；同一令牌只消费一次，切标签回来不再抢焦点）。 */
  | { type: "browser"; id?: string; title?: string; loading?: boolean; galleryId?: string; focusAddress?: number }
  /** cwd/initialCommand：服务型作品「运行」在那个作品目录里直接跑启动命令（title 用作标签名）。
   *  galleryId：该终端属于哪个作品（「运行」重开时据此回收旧的服务标签）。 */
  | { type: "terminal"; cwd?: string; initialCommand?: string; title?: string; galleryId?: string }
  | { type: "ssh" }
  | { type: "ssh-batch"; batchId?: string; hostId?: string; initialHostIds?: string[]; viewMode?: "grouped" | "waterfall" | "detail"; focusToken?: number }
  | { type: "ssh-terminal"; terminalId: string; hostId: string; hostName: string; initialPath?: string }
  | { type: "file"; file: WorkspaceFilePreview; workspace?: string }
  | { type: "diff"; title: string; path?: string; patch: string }
  | { type: "plan"; title: string; content: string }
  /** 后台任务完整交付报告（只读 Markdown + 内嵌 Mermaid/HTML 渲染，跨工作区解析资源）。 */
  | { type: "report"; title: string; subtitle?: string; content: string; workspace?: string; runId?: string }
  | { type: "delegation"; delegation: DelegationProgress; title?: string; subtitle?: string; kind?: "subagent" | "team" }
  /** 停靠在右侧预览栏的项目微应用（原生 WebContentsView，固定 pidesktop-file://w-<appId> origin）。 */
  | { type: "panel-app"; appId: string; title: string; workspace: string; entry: string }
  | { type: "loading"; title: string; path: string }
  | { type: "error"; title: string; path: string; message: string };

export interface PreviewTab {
  id: string;
  target: PreviewTarget;
}

/** 预览面板中某个 markdown 文件 tab 的编辑器状态（由顶层持有，驱动编辑/预览与 AI 同步）。 */
export interface PreviewEditorState {
  editing: boolean;
  dirty: boolean;
  externalConflict: boolean;
  remoteReload?: { content: string; nonce: number };
  /** 最近一次保存状态，用于右上角指示器（idle 不展示）。 */
  saveStatus?: EditorSaveStatus;
}

function fileArtifact(file: WorkspaceFilePreview): Artifact | undefined {
  if ((file.kind !== "html" && file.kind !== "svg") || !file.content || file.truncated) return undefined;
  return { id: `workspace-file-${file.relativePath}`, title: file.name, language: file.kind, content: file.content };
}

/**
 * Markdown 预览内容块（memo）。
 *
 * 抽成独立 memo 组件的目的：预览内容与 App 的其它状态（对话框、toast、权限弹窗）
 * 在同一渲染树，父级每次状态变化都会重渲染 ArtifactPreview；而 markdown 渲染本身
 * 是这里最贵的一步。props 只含内容与身份标识，handler 由 App 的 useCallback 保证
 * 引用稳定，内容不变时 React 直接跳过整棵子树 diff。
 *
 * 大纲（outline）也在这里：滚动容器与内容根的 ref 是本地 ref（不走 props，避免
 * 每次渲染重建对象导致 memo 失效），大纲栏与滚动 spy 共享同一对 ref。
 */
const MarkdownPreviewBlock = memo(function MarkdownPreviewBlock({ content, identity, artifactPrefix, onOpenArtifact, workspace, markdownPath, outlineOpen }: { content: string; identity: string; artifactPrefix: string; onOpenArtifact(artifact: Artifact): void; workspace?: string; markdownPath?: string; outlineOpen: boolean }): ReactNode {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // 大纲只依赖源文本，与滚动无关；空文档不算大纲，工具条按钮据此隐藏。
  const headings = useMemo(() => extractMarkdownHeadings(content), [content]);
  // 大文档的分块窗口化下，大纲里的标题可能还没挂载：由 MarkdownBlocks 提供
  // reveal(heading)，点击先挂载目标块再滚动（两帧后修正估算高度带来的偏差）。
  const revealRef = useRef<((heading: MarkdownHeading) => void) | null>(null);
  const registerReveal = useCallback((reveal: (heading: MarkdownHeading) => void): void => {
    revealRef.current = reveal;
  }, []);
  const jump = useCallback((heading: MarkdownHeading): boolean => {
    const reveal = revealRef.current;
    if (!reveal) return false;
    reveal(heading);
    return true;
  }, []);
  return (
    <div className={`preview-markdown-shell${outlineOpen ? " has-outline" : ""}`}>
      {outlineOpen && <MarkdownOutline headings={headings} scrollRef={scrollRef} contentRef={contentRef} measureKey={identity} onJump={jump} />}
      {/* 滚动容器不加 content-visibility：它在视口内永远“与用户相关”，子内容会全量
          布局（零收益），而非渲染态下反而把内容塌成占位——cv 加在内容块上（styles.css）。 */}
      <div className="preview-scroll preview-markdown" ref={scrollRef}>
        <div ref={contentRef}>
          <MarkdownPreviewContent content={content} headings={headings} artifactPrefix={artifactPrefix} onOpenArtifact={onOpenArtifact} workspace={workspace} markdownPath={markdownPath} onRegisterReveal={registerReveal} />
        </div>
      </div>
    </div>
  );
});

function targetArtifact(target: PreviewTarget): Artifact | undefined {
  if (target.type === "artifact") return target.artifact;
  return target.type === "file" ? fileArtifact(target.file) : undefined;
}

function targetMetadata(target: PreviewTarget): { title: string; path?: string; label: string } {
  if (target.type === "artifact") return { title: target.artifact.title, label: target.artifact.language.toUpperCase() };
  if (target.type === "browser") return { title: target.title || "内置浏览器", label: "WEB" };
  if (target.type === "terminal") return { title: target.title || "终端", label: "TERM" };
  if (target.type === "ssh") return { title: "SSH 主机", label: "SSH" };
  if (target.type === "ssh-batch") return { title: "批量控制台", label: "BATCH" };
  if (target.type === "ssh-terminal") return { title: target.hostName, label: "SSH" };
  if (target.type === "file") return { title: target.file.name, path: target.file.relativePath, label: target.file.kind === "code" ? (target.file.language ?? "CODE").toUpperCase() : target.file.kind.toUpperCase() };
  if (target.type === "plan") return { title: target.title, label: "PLAN" };
  if (target.type === "report") return { title: target.title, path: target.subtitle, label: "REPORT" };
  if (target.type === "delegation") {
    const actor = target.title ?? target.delegation.subagentName ?? delegationRoleLabels[target.delegation.role] ?? target.delegation.role;
    return { title: actor, label: "AGENT" };
  }
  if (target.type === "panel-app") return { title: target.title, path: target.entry, label: "APP" };
  if (target.type === "diff") return { title: target.title, path: target.path, label: "DIFF" };
  return { title: target.title, path: target.path, label: target.type === "loading" ? "LOADING" : "ERROR" };
}

function targetIcon(target: PreviewTarget): ReactNode {
  if (target.type === "diff") return <Code2 size={15} />;
  if (target.type === "browser") return <Globe2 size={15} />;
  if (target.type === "terminal") return <Terminal size={15} />;
  if (target.type === "ssh" || target.type === "ssh-terminal") return <Server size={15} />;
  if (target.type === "ssh-batch") return <Layers size={15} />;
  if (target.type === "plan") return <ClipboardList size={15} />;
  if (target.type === "report") return <FileText size={15} />;
  if (target.type === "delegation") return <Bot size={15} />;
  if (target.type === "panel-app") return <AppWindow size={15} />;
  if (target.type === "file") return <FileTypeIcon path={target.file.name} size={15} />;
  return <FileCode2 size={15} />;
}

function FilePreviewContent({ file, tabId, onOpenArtifact, workspace, editorState, outlineOpen, onEditorChange, onEditorContentChange, onEditorSaved, onEditorStatusChange, onEditorSaveError, onResolveConflict, onAskAi }: { file: WorkspaceFilePreview; tabId: string; onOpenArtifact(artifact: Artifact): void; workspace?: string; editorState?: PreviewEditorState; outlineOpen: boolean; onEditorChange?(patch: Partial<PreviewEditorState>): void; onEditorContentChange?(tabId: string, content: string): void; onEditorSaved?(tabId: string, content: string): void; onEditorStatusChange?(tabId: string, status: EditorSaveStatus): void; onEditorSaveError?(message: string): void; onResolveConflict?(choice: "keep-local" | "load-remote"): void; onAskAi?(prompt: string): void }): ReactNode {
  if (file.kind === "image" && file.data && file.mimeType) {
    return <div className="preview-image"><img src={`data:${file.mimeType};base64,${file.data}`} alt={file.name} /></div>;
  }
  if (file.kind === "image" && !file.data) {
    return <div className="preview-empty preview-error"><FileText size={28} /><strong>图片数据缺失，无法预览</strong><span>{file.name}</span></div>;
  }
  // 超出内联上限的图片在读取端归类为 binary（仍带 mimeType），单独给出明确提示。
  if (file.kind === "binary" && file.mimeType?.startsWith("image/")) {
    return <div className="preview-empty preview-error"><FileText size={28} /><strong>图片超过 {(IMAGE_PREVIEW_LIMIT_BYTES / 1024 / 1024).toFixed(0)} MB，无法预览</strong><span>{file.name}（{file.size.toLocaleString("zh-CN")} bytes）</span></div>;
  }
  if (file.kind === "markdown" && file.content !== undefined) {
    if (editorState?.editing && !file.truncated) {
      return (
        <div className="preview-markdown-editor">
          <Suspense fallback={<div className="preview-empty-state"><LoaderCircle size={18} className="spinning" /><span>正在载入编辑器…</span></div>}>
          <MarkdownEditor
            key={file.relativePath}
            tabId={tabId}
            relativePath={file.relativePath}
            initialContent={file.content}
            workspace={workspace}
            contentPersisted={editorState?.dirty !== true}
            externalConflict={editorState.externalConflict}
            remoteReload={editorState.remoteReload}
            onDirtyChange={(dirty) => onEditorChange?.({ dirty })}
            onContentChange={onEditorContentChange}
            onSaved={onEditorSaved}
            onStatusChange={onEditorStatusChange}
            onSaveError={onEditorSaveError}
            onResolveConflict={onResolveConflict}
          />
          </Suspense>
        </div>
      );
    }
    // 预览：markdownPath 让图片按「md 文件所在目录 → 工作区根」解析相对路径。
    return (
      <MarkdownPreviewBlock
        content={file.content}
        identity={file.relativePath}
        outlineOpen={outlineOpen}
        artifactPrefix={`preview-${file.relativePath}`}
        markdownPath={file.relativePath}
        onOpenArtifact={onOpenArtifact}
        workspace={file.workspace ?? workspace}
      />
    );
  }
  if (file.kind === "code" && file.content !== undefined) {
    return <div className="preview-scroll preview-code"><CodeBlock language={file.language ?? "text"} code={file.content} /></div>;
  }
  if ((file.kind === "html" || file.kind === "svg") && file.content !== undefined && file.truncated) {
    return <div className="preview-scroll preview-code"><CodeBlock language={file.kind} code={file.content} /></div>;
  }
  if (file.kind === "text" && file.content !== undefined) {
    return <div className="preview-scroll"><pre className="preview-plain-text">{file.content}</pre></div>;
  }
  if (file.kind === "pdf") {
    const root = file.workspace ?? workspace;
    if (!root) {
      return <div className="preview-empty preview-error"><FileText size={28} /><strong>PDF 预览需要有效工作区路径</strong><span>{file.name}</span></div>;
    }
    // 经自定义协议 pidesktop-file:// 流式读取，Chromium 内置 PDF 查看器渲染。
    const pdfUrl = workspaceFilePreviewUrl(root, file.relativePath);
    return <div className="preview-pdf"><iframe src={pdfUrl} title={file.name} /></div>;
  }
  if (file.kind === "office") {
    return (
      <Suspense fallback={<PreviewPaneFallback label="正在载入 Office 预览…" />}>
        <OfficePreview file={file} workspace={file.workspace ?? workspace} />
      </Suspense>
    );
  }
  if (file.kind === "drawio" && file.content !== undefined && !file.truncated) {
    return (
      <Suspense fallback={<PreviewPaneFallback label="正在载入 draw.io 画布…" />}>
        <DrawioPreview
          key={file.relativePath}
          tabId={tabId}
          relativePath={file.relativePath}
          name={file.name}
          initialContent={file.content}
          workspace={file.workspace ?? workspace}
          externalConflict={editorState?.externalConflict}
          remoteReload={editorState?.remoteReload}
          onDirtyChange={(dirty) => onEditorChange?.({ dirty })}
          onContentChange={onEditorContentChange}
          onSaved={onEditorSaved}
          onStatusChange={onEditorStatusChange}
          onSaveError={onEditorSaveError}
          onResolveConflict={onResolveConflict}
          onAskAi={onAskAi}
        />
      </Suspense>
    );
  }
  if (file.kind === "drawio" && file.content !== undefined && file.truncated) {
    return <div className="preview-scroll preview-code"><CodeBlock language="xml" code={file.content} /></div>;
  }
  return <div className="preview-empty"><FileText size={28} /><strong>此文件无法预览</strong><span>{file.size.toLocaleString("zh-CN")} bytes</span></div>;
}

export function ArtifactPreview({ tabs, activeTabId, browserSuspended, fullscreen, onFullscreenChange, onSelectTab, onCloseTab, onCloseTabs, onOpenArtifact, onAddBrowser, onAddTerminal, onAddSsh, onAddFile, onAddReview, onAddMenuOpenChange, reviewAvailable, workspace, activeEditorState, onActiveEditorChange, onActiveEditorContentChange, onActiveEditorSaved, onActiveEditorStatusChange, onActiveEditorSaveError, onActiveEditorResolveConflict, onToggleEditing, onBrowserStateChange, onBrowserPickSend, onBrowserSendToBackground, onBrowserForceClose, onSelectionSubmit, reviewAnnotations, reviewUndoMessage, onAddReviewAnnotation, onUpdateReviewAnnotation, onDeleteReviewAnnotation, onClearReviewAnnotations, onUndoReviewAnnotations, onDismissReviewUndo, onSendReviewAnnotations, onInsertReviewAnnotations, onSshConnect, onOpenSshBatch, onSendSshBatchToChat, onWidgetAction, onPublishFile, onBackToDrawer, backToDrawerLabel, backToDrawerBadge, dockableApps, pinnedPanelAppIds, onDockPanelApp, onTogglePinPanelApp, onReloadPanelApp, onUndockPanelApp, onDevelopPanelApp, onCreateMicroApp }: { tabs: PreviewTab[]; activeTabId: string; browserSuspended?: boolean; fullscreen?: boolean; onFullscreenChange?(next: boolean): void; onSelectTab(id: string): void; onCloseTab(id: string): void; /** 批量关闭（关闭其他/左侧/右侧/全部）：调用方一次收口原生资源，缺省逐项回落 onCloseTab。 */ onCloseTabs?(ids: string[]): void; onOpenArtifact(artifact: Artifact): void; onAddBrowser?(): void; onAddTerminal?(): void; onAddSsh?(): void; onAddFile?(): void; onAddReview?(): void; onAddMenuOpenChange?(open: boolean): void; reviewAvailable?: boolean; workspace?: string; activeEditorState?: PreviewEditorState; onActiveEditorChange?(patch: Partial<PreviewEditorState>): void; onActiveEditorContentChange?(tabId: string, content: string): void; onActiveEditorSaved?(tabId: string, content: string): void; onActiveEditorStatusChange?(tabId: string, status: EditorSaveStatus): void; onActiveEditorSaveError?(message: string): void; onActiveEditorResolveConflict?(choice: "keep-local" | "load-remote"): void; onToggleEditing?(): void; onBrowserStateChange?(tabId: string, state: BrowserPreviewState): void; onBrowserPickSend?(pick: BrowserElementPick, note: string): void; onBrowserSendToBackground?(tabId: string): void; onBrowserForceClose?(tabId: string): void; onSelectionSubmit?(selection: PreviewSelection, feedback: string): Promise<void>; reviewAnnotations?: readonly ReviewAnnotation[]; reviewUndoMessage?: string; onAddReviewAnnotation?(input: ReviewAnnotationInput): void; onUpdateReviewAnnotation?(id: string, note: string): void; onDeleteReviewAnnotation?(id: string): void; onClearReviewAnnotations?(): void; onUndoReviewAnnotations?(): void; onDismissReviewUndo?(): void; onSendReviewAnnotations?(): Promise<void>; onInsertReviewAnnotations?(): void; onSshConnect?(host: import("../../../shared/protocol").SshHostSummary, initialPath?: string): void; onOpenSshBatch?(options?: { batchId?: string; hostId?: string; hostIds?: string[]; viewMode?: "grouped" | "waterfall" | "detail"; fullscreen?: boolean }): void; onSendSshBatchToChat?(prompt: string): void; /** 右侧独立预览微件点击 data-send / piWidgetAction 按钮时回填对话。 */ onWidgetAction?(text: string): void; /** 「发布为作品」：当前打开的工作区 html/svg 文件（附带实际文件所属工作区，避免总控模式下误回落 personal-home）。 */ onPublishFile?(relativePath: string, name: string, fileWorkspace?: string): void; /** 总控模式下从预览面板一键切回任务流抽屉（保留所有预览标签页不销毁）。 */ onBackToDrawer?(): void; backToDrawerLabel?: string; backToDrawerBadge?: number; /** 可停靠的项目微应用（窗口型面板作品）。 */ dockableApps?: GalleryApp[]; pinnedPanelAppIds?: ReadonlySet<string>; onDockPanelApp?(app: GalleryApp): void; onTogglePinPanelApp?(appId: string): void; onReloadPanelApp?(appId: string): void; onUndockPanelApp?(appId: string): void; onDevelopPanelApp?(appId: string): void; onCreateMicroApp?(): void }): ReactNode {
  const [locateRequest, setLocateRequest] = useState<{ annotationId: string; token: number } | undefined>(undefined);
  const locateTokenRef = useRef(0);
  const handleLocateAnnotation = useCallback((annotation: ReviewAnnotation): void => {
    if (annotation.tabId && annotation.tabId !== activeTabId && tabs.some((tab) => tab.id === annotation.tabId)) {
      onSelectTab(annotation.tabId);
    }
    locateTokenRef.current += 1;
    setLocateRequest({ annotationId: annotation.id, token: locateTokenRef.current });
  }, [activeTabId, onSelectTab, tabs]);

  const active = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  if (!active) {
    return (
      <aside className="content-preview-panel" data-pane="preview" data-preview-kind="empty" aria-label="预览面板">
        <div className="preview-empty-state" data-preview-zone="empty">
          <div className="preview-empty-card" data-part="preview-empty-card">
            <strong>预览面板</strong>
            <em>点击以下项可打开对应的预览标签</em>
            <div className="preview-empty-state-list">
              <button type="button" className="preview-empty-state-item" data-control="preview-add-browser" title="新建浏览器预览" aria-label="新建浏览器预览" onClick={() => onAddBrowser?.()}>
                <span className="preview-empty-state-item-icon"><Globe2 size={17} /></span>
                <span className="preview-empty-state-item-name">浏览器</span>
              </button>
              <button type="button" className="preview-empty-state-item" data-control="preview-add-file" title="新建文件预览" aria-label="新建文件预览" onClick={() => onAddFile?.()}>
                <span className="preview-empty-state-item-icon"><File size={17} /></span>
                <span className="preview-empty-state-item-name">文件</span>
              </button>
              <button type="button" className="preview-empty-state-item" data-control="preview-add-terminal" title="新建终端" aria-label="新建终端" onClick={() => onAddTerminal?.()}>
                <span className="preview-empty-state-item-icon"><Terminal size={17} /></span>
                <span className="preview-empty-state-item-name">终端</span>
              </button>
              <button type="button" className="preview-empty-state-item" data-control="preview-add-ssh" title="SSH 远程终端" aria-label="SSH 远程终端" onClick={() => onAddSsh?.()}>
                <span className="preview-empty-state-item-icon"><Server size={17} /></span>
                <span className="preview-empty-state-item-name">SSH</span>
              </button>
            </div>
          </div>
        </div>
        {(reviewAnnotations?.length || reviewUndoMessage) ? (
          <ReviewAnnotationTray
            annotations={reviewAnnotations ?? []}
            undoMessage={reviewUndoMessage}
            onLocate={handleLocateAnnotation}
            onUpdate={onUpdateReviewAnnotation}
            onDelete={onDeleteReviewAnnotation}
            onClear={onClearReviewAnnotations}
            onUndo={onUndoReviewAnnotations}
            onDismissUndo={onDismissReviewUndo}
            onSendAll={onSendReviewAnnotations}
            onInsertAll={onInsertReviewAnnotations}
          />
        ) : null}
      </aside>
    );
  }
  const target = active.target;
  const artifact = targetArtifact(target);
  const dynamic = Boolean(artifact && isDynamicArtifact(artifact));
  const markdownEditable = !artifact && target.type === "file" && target.file.kind === "markdown" && target.file.content !== undefined && !target.file.truncated;
  const drawioEditable = !artifact && target.type === "file" && target.file.kind === "drawio" && target.file.content !== undefined && !target.file.truncated;
  const saveStatusVisible = markdownEditable || drawioEditable;
  const editing = activeEditorState?.editing !== false;
  const [paused, setPaused] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [sourceModes, setSourceModes] = useState<Record<string, boolean>>({});
  // 大纲栏按标签页记忆（默认关闭：窄面板下不抢内容宽度）。
  const [outlineModes, setOutlineModes] = useState<Record<string, boolean>>({});
  // 设备视口按标签页记忆（新标签继承上次全局选择）；iframe 树形稳定，
  // 切换设备只改尺寸/缩放不重挂载，动态预览的运行时状态不丢。
  const [deviceModes, setDeviceModes] = useState<Record<string, PreviewDeviceId>>({});
  const [deviceFits, setDeviceFits] = useState<Record<string, boolean>>({});
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>();
  // 沙箱 iframe 的实测内容宽度（适应窗口按它放宽视口并整体缩小——设计导出的
  // 多画板并排页远宽于任何预设，只按预设宽缩放仍会内部溢出）。
  const [contentSizes, setContentSizes] = useState<Record<string, { width: number; height: number }>>({});
  // 标签操作菜单（右键某个标签 / 标签条末端的 chevron）：source 决定 chevron 的
  // aria-expanded，右键菜单不应把 chevron 点亮。
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; items: ContextMenuItem[]; source: "tab" | "actions" } | null>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const selectionRootRef = useRef<HTMLDivElement>(null);
  const handleBrowserTextSelection = useCallback(async (selection: BrowserTextSelection): Promise<void> => {
    if (selection.mode === "basket" && onAddReviewAnnotation) {
      onAddReviewAnnotation({
        kind: "browser-selection",
        tabId: selection.tabId,
        source: selection.url,
        anchor: formatBrowserAnchor(selection.url),
        excerpt: selection.text,
        note: selection.note
      });
      return;
    }
    if (!onSelectionSubmit) throw new Error("当前没有可用的聊天会话");
    await onSelectionSubmit({ source: selection.url, text: selection.text }, selection.note);
  }, [onAddReviewAnnotation, onSelectionSubmit]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const fragmentTimersRef = useRef<number[]>([]);
  const themeTokens = useThemeTokens();
  // 首帧冻结进 srcDoc 的主题快照（按标签页缓存）：后续切主题走 postMessage 热同步，绝不重载右侧 iframe 丢状态。
  const tabInitialThemesRef = useRef<Record<string, WidgetThemeTokens>>({});
  if (!tabInitialThemesRef.current[activeTabId]) {
    tabInitialThemesRef.current[activeTabId] = themeTokens;
  }
  const initialTheme = tabInitialThemesRef.current[activeTabId]!;
  const [tailwindUrl, setTailwindUrl] = useState<string | undefined>(undefined);
  const [tailwindResolved, setTailwindResolved] = useState(() => typeof window === "undefined" || typeof window.piDesktop?.widgetRuntimeUrl !== "function");
  useEffect(() => {
    if (tailwindResolved) return;
    let active = true;
    void getWidgetRuntimeUrl().then((url) => {
      if (!active) return;
      setTailwindUrl(url);
      setTailwindResolved(true);
    });
    return () => { active = false; };
  }, [tailwindResolved]);
  const { fileMenu, closeFileMenu, openFileMenu } = useFileContextMenu();
  const closeTabMenu = useCallback((): void => setTabMenu(null), []);
  const tabIds = tabs.map((tab) => tab.id);

  /** 批量关闭统一出口：有 onCloseTabs 就一次交给上层回收原生资源，否则逐项回落单标签关闭。 */
  function closeManyTabs(ids: string[]): void {
    if (ids.length === 0) return;
    if (onCloseTabs) {
      onCloseTabs(ids);
      return;
    }
    for (const id of ids) onCloseTab(id);
  }

  /**
   * 「关闭 / 关闭其他 / 关闭左侧 / 关闭右侧 / 全部关闭」菜单项。
   * 数量同时用作置灰依据与右侧提示（「3 个」）——用户不必先点一次才发现没得关。
   * includeSelf=false 用于标签条末端按钮（单标签关闭已有叉号，不重复给）。
   */
  function buildTabCloseItems(referenceId: string, options?: { includeSelf?: boolean }): ContextMenuItem[] {
    const counts = previewTabCloseCounts(tabIds, referenceId);
    const batchItem = (operation: Exclude<PreviewTabCloseOperation, "self" | "all">, label: string, icon: ReactNode, count: number): ContextMenuItem => ({
      key: `tab-close-${operation}`,
      label,
      icon,
      hint: count > 0 ? `${count} 个` : undefined,
      disabled: count === 0,
      onClick: () => closeManyTabs(previewTabCloseIds(tabIds, referenceId, operation))
    });
    const items: ContextMenuItem[] = [];
    if (options?.includeSelf !== false) {
      items.push({
        key: "tab-close-self",
        label: "关闭",
        icon: <X size={14} />,
        disabled: counts.self === 0,
        onClick: () => closeManyTabs(previewTabCloseIds(tabIds, referenceId, "self"))
      });
    }
    items.push(
      batchItem("others", "关闭其他", <XCircle size={14} />, counts.others),
      batchItem("left", "关闭左侧", <ChevronsLeft size={14} />, counts.left),
      batchItem("right", "关闭右侧", <ChevronsRight size={14} />, counts.right),
      { key: "tab-close-sep", divider: true },
      {
        key: "tab-close-all",
        label: "全部关闭",
        icon: <SquareX size={14} />,
        hint: counts.all > 0 ? `${counts.all} 个` : undefined,
        onClick: () => closeManyTabs(previewTabCloseIds(tabIds, referenceId, "all"))
      }
    );
    return items;
  }

  /** 标签右键菜单：标准标签操作在前；文件类标签下面继续挂原有的文件操作菜单。 */
  function openTabContextMenu(event: ReactMouseEvent<HTMLDivElement>, tab: PreviewTab): void {
    event.preventDefault();
    event.stopPropagation();
    const items = buildTabCloseItems(tab.id);
    const tabFile = tab.target.type === "file" ? tab.target.file : undefined;
    const tabRoot = tab.target.type === "file" ? (tab.target.file.workspace ?? tab.target.workspace ?? workspace) : undefined;
    if (tabFile && tabRoot) {
      // 文件菜单要探测系统关联应用（异步），标签操作作为 leadingItems 一次带下去，
      // 菜单热更新时不会丢。
      openFileMenu({
        x: event.clientX,
        y: event.clientY,
        workspace: tabRoot,
        relativePath: tabFile.relativePath,
        leadingItems: [...items, { key: "tab-close-file-sep", divider: true }]
      });
      return;
    }
    setTabMenu({ x: event.clientX, y: event.clientY, items, source: "tab" });
  }

  /** 标签条末端的「标签操作」按钮：以当前激活标签为参考，只给批量操作。 */
  function openTabActionsMenu(event: ReactMouseEvent<HTMLButtonElement>): void {
    const rect = event.currentTarget.getBoundingClientRect();
    setTabMenu({ x: rect.left, y: rect.bottom + 4, items: buildTabCloseItems(activeTabId, { includeSelf: false }), source: "actions" });
  }

  /** 中键关闭（标准标签操作）：只认中键，其它键交给原有交互。 */
  function handleTabAuxClick(event: ReactMouseEvent<HTMLDivElement>, tab: PreviewTab): void {
    if (event.button !== 1) return;
    event.preventDefault();
    closeManyTabs([tab.id]);
  }

  const showSource = sourceModes[activeTabId] === true;
  const outlineOpen = outlineModes[activeTabId] === true;
  // 大纲按钮只对 markdown 类预览有意义（文件预览 / 计划 / 报告）。
  const outlineable = !showSource && !artifact && (target.type === "plan" || target.type === "report" || (target.type === "file" && target.file.kind === "markdown" && target.file.content !== undefined && !target.file.truncated));
  const sourceable = Boolean(artifact) || (target.type === "file" && (target.file.kind === "markdown" || target.file.kind === "office" || target.file.kind === "drawio") && target.file.content !== undefined) || target.type === "plan" || target.type === "report";
  const activeFileRoot = target.type === "file" ? (target.file.workspace ?? target.workspace ?? workspace) : undefined;
  const activeFileExternalOpenable = target.type === "file" && target.file.kind !== "office" && Boolean(activeFileRoot);
  const device = deviceModes[activeTabId] ?? storedPreviewDevice();
  const fit = deviceFits[activeTabId] ?? storedPreviewFit();
  const deviceable = Boolean(artifact);
  // 「发布为作品」：当前打开的是工作区里的 html/htm/svg 文件（或已渲染的 artifact）时出现；
  // 服务型项目不从预览面板发布（是目录，从文件树右键发起）。
  const publishablePath = !showSource && target.type === "file" && (target.file.kind === "html" || target.file.kind === "svg") ? target.file.relativePath : undefined;
  const publishable = Boolean(publishablePath);
  const title = target.type === "artifact" ? target.artifact.title : target.type === "file" ? target.file.name : "";
  const contentSize = contentSizes[activeTabId];

  // 工作区 html/svg 文件预览的「资源目录」：srcDoc 的沙箱 iframe 没有目录上下文
  // （base 只能是主窗口自己的 file:///…/renderer/index.html），页面里的相对图片/CSS/JS
  // 会全部 404。这里把文件所在目录映射成主进程的 loopback 静态服务地址，作为
  // <base href> 注入（见 lib/content 的 previewBaseHrefFromFileUrl）。
  const assetFile = !showSource && target.type === "file" && artifact && (target.file.kind === "html" || target.file.kind === "svg") && target.file.content !== undefined && !target.file.truncated ? target.file : undefined;
  const assetRoot = assetFile ? (assetFile.workspace ?? (target.type === "file" ? target.workspace : undefined) ?? workspace) : undefined;
  const assetKey = assetFile && assetRoot ? `${assetRoot}::${assetFile.relativePath}` : undefined;
  const [assetBases, setAssetBases] = useState<Record<string, string | null>>({});
  const assetBase = assetKey ? assetBases[assetKey] : null;
  // 等目录地址就绪再挂 iframe：先无 base 后带 base 会让整页（可能几百张图）白跑一趟。
  const assetBasePending = assetKey !== undefined && !(assetKey in assetBases);

  function changeDeviceMode(id: PreviewDeviceId): void {
    setDeviceModes((prev) => ({ ...prev, [activeTabId]: id }));
    storePreviewDevice(id);
  }

  function changeDeviceFit(next: boolean): void {
    setDeviceFits((prev) => ({ ...prev, [activeTabId]: next }));
    storePreviewFit(next);
  }

  function postPreviewAction(action: DynamicPreviewAction): void {
    frameRef.current?.contentWindow?.postMessage({ action }, "*");
  }

  useEffect(() => {
    setPaused(false);
  }, [activeTabId]);

  useEffect(() => {
    function close(event: KeyboardEvent): void {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : undefined;
      // Escape 属于输入控件/编辑器/侧栏时优先交给当前焦点上下文，不能因为
      // 预览存在就全局关闭标签页。
      if (target?.closest("input, textarea, [contenteditable=\"true\"], [contenteditable=\"plaintext-only\"], .composer, .sidebar, .sidebar-rail, .settings-dialog")) return;
      // 全屏时 Esc 只退全屏，不误关标签页。
      if (fullscreen) {
        event.stopPropagation();
        onFullscreenChange?.(false);
        return;
      }
      onCloseTab(activeTabId);
    }
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onCloseTab, activeTabId, fullscreen, onFullscreenChange]);

  // 量测设备舞台尺寸（工件 iframe 的可用空间），驱动设备框缩放换算。
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      setStageSize(undefined);
      return;
    }
    const measure = (): void => {
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      setStageSize((prev) => prev && prev.width === rect.width && prev.height === rect.height ? prev : { width: rect.width, height: rect.height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    measure();
    return () => observer.disconnect();
  }, [activeTabId, showSource, deviceable]);

  const stageLayout = useMemo(
    () => (deviceable && stageSize ? layoutDeviceFrame(stageSize, device, { fit, clampWidth: false, contentWidth: contentSize?.width }) : undefined),
    [deviceable, stageSize, device, fit, contentSize?.width]
  );
  const deviceActive = deviceable && device !== "responsive" && stageLayout !== undefined;
  const frameStyle: CSSProperties = deviceActive && stageLayout
    ? { width: stageLayout.contentWidth, height: stageLayout.contentHeight, marginLeft: stageLayout.offsetX, transform: stageLayout.scale < 1 ? `scale(${stageLayout.scale})` : undefined, transformOrigin: "0 0" }
    : { width: "100%", height: "100%" };

  useEffect(() => {
    if (!addMenuOpen) return;
    const closeOnPointerDown = (event: PointerEvent): void => {
      if (!addMenuRef.current?.contains(event.target as Node)) setAddMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setAddMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOnPointerDown);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointerDown);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [addMenuOpen]);

  // The "+" dropdown extends over the preview body, where the browser tab's
  // native WebContentsView floats above all DOM: report open state so the
  // owner can suspend the view, otherwise the menu is unclickable.
  useEffect(() => {
    onAddMenuOpenChange?.(addMenuOpen);
  }, [addMenuOpen, onAddMenuOpenChange]);

  useEffect(() => () => {
    if (dynamic) postPreviewAction(DYNAMIC_PREVIEW_ACTIONS.destroy);
  }, [dynamic]);

  // 实时同步宿主主题变更到右侧沙箱 iframe（触发 themechange 事件，Canvas/SVG 原地重绘不重载）。
  useEffect(() => {
    const win = frameRef.current?.contentWindow;
    if (!win || !artifact || showSource) return;
    try {
      win.postMessage({ type: WIDGET_THEME_MESSAGE, dark: themeTokens.dark, css: buildWidgetThemeCss(themeTokens) }, "*");
    } catch {
      // 忽略尚未就绪的 iframe。
    }
  }, [artifact, showSource, themeTokens, themeTokens.key]);

  // 完整 HTML 文档（allow-scripts）由注入脚本 postMessage 上报内容尺寸与受控动作；
  // 校验 event.source 防止页面伪造/串台。
  useEffect(() => {
    function onMessage(event: MessageEvent): void {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { type?: string; width?: unknown; height?: unknown; text?: unknown } | null;
      if (!data) return;
      if (data.type === PREVIEW_SIZE_MESSAGE) {
        const width = Number(data.width);
        const height = Number(data.height);
        if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height)) return;
        setContentSizes((prev) => {
          const cur = prev[activeTabId];
          return cur && Math.abs(cur.width - width) < 1 && Math.abs(cur.height - height) < 1 ? prev : { ...prev, [activeTabId]: { width, height } };
        });
        return;
      }
      if (data.type === WIDGET_ACTION_MESSAGE && typeof data.text === "string" && data.text.trim()) {
        (onWidgetAction ?? onSendSshBatchToChat)?.(data.text.trim().slice(0, 500));
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [activeTabId, onSendSshBatchToChat, onWidgetAction]);

  useEffect(() => () => {
    for (const timer of fragmentTimersRef.current) window.clearTimeout(timer);
    fragmentTimersRef.current = [];
  }, [activeTabId]);

  useEffect(() => {
    if (!assetKey || !assetFile || !assetRoot) return;
    if (assetKey in assetBases) return;
    let cancelled = false;
    void (async () => {
      let base: string | null = null;
      try {
        const fileUrl = await window.piDesktop.galleryFileUrl(galleryAbsolutePath(assetRoot, assetFile.relativePath), assetRoot);
        base = previewBaseHrefFromFileUrl(fileUrl) ?? null;
      } catch {
        // 静态服务不可用（演示环境等）：退回无 base 的旧行为，不挡住预览。
        base = null;
      }
      if (!cancelled) setAssetBases((prev) => ({ ...prev, [assetKey]: base }));
    })();
    return () => {
      cancelled = true;
    };
  }, [assetKey, assetFile, assetRoot, assetBases]);

  function recordContentSize(tabKey: string, width: number, height: number): void {
    setContentSizes((prev) => {
      const cur = prev[tabKey];
      return cur && Math.abs(cur.width - width) < 1 && Math.abs(cur.height - height) < 1 ? prev : { ...prev, [tabKey]: { width, height } };
    });
  }

  // 纯片段沙箱（allow-same-origin 无脚本）读不到注入脚本，父页面直接量测；
  // 完整文档的沙箱访问 contentDocument 会抛 SecurityError——静默放弃（走上报）。
  function measureFragmentSize(frame: HTMLIFrameElement, tabKey: string, retries: number): void {
    try {
      const doc = frame.contentDocument;
      const width = Math.max(doc?.documentElement?.scrollWidth ?? 0, doc?.body?.scrollWidth ?? 0);
      const height = Math.max(doc?.documentElement?.scrollHeight ?? 0, doc?.body?.scrollHeight ?? 0);
      if (width > 0) {
        recordContentSize(tabKey, width, height);
        return;
      }
    } catch {
      return;
    }
    if (retries > 0) fragmentTimersRef.current.push(window.setTimeout(() => measureFragmentSize(frame, tabKey, retries - 1), 400));
  }

  function handleLoad(event: SyntheticEvent<HTMLIFrameElement>): void {
    frameRef.current = event.currentTarget;
    if (paused) postPreviewAction(DYNAMIC_PREVIEW_ACTIONS.pause);
    try {
      event.currentTarget.contentWindow?.postMessage({ type: WIDGET_THEME_MESSAGE, dark: themeTokens.dark, css: buildWidgetThemeCss(themeTokens) }, "*");
    } catch {
      // ignore
    }
    measureFragmentSize(event.currentTarget, activeTabId, 3);
  }
  const handleLoadRef = useRef(handleLoad);
  handleLoadRef.current = handleLoad;
  const onIframeLoad = useCallback((event: SyntheticEvent<HTMLIFrameElement>): void => {
    handleLoadRef.current(event);
  }, []);

  const selectionSupported = (target.type === "artifact" && showSource)
    || (target.type === "file" && (["markdown", "code", "text", "html", "svg"].includes(target.file.kind) || (target.file.kind === "drawio" && showSource)))
    || target.type === "diff" || target.type === "plan" || target.type === "report";
  const selectionSource = targetMetadata(target).path ?? targetMetadata(target).title;

  const activePreviewKind = resolvePreviewKind(target);

  return (
    <aside className={`content-preview-panel${fullscreen ? " preview-fullscreen" : ""}`} data-pane="preview" data-preview-kind={activePreviewKind} aria-label={`${targetMetadata(target).title}预览`}>
      <div className="preview-tabs" data-preview-zone="tabs" role="tablist" aria-label="预览标签">
        {tabs.map((tab) => {
          const tabMeta = targetMetadata(tab.target);
          const tabKind = resolvePreviewKind(tab.target);
          const isActiveTab = tab.id === activeTabId;
          const tabReviewCount = reviewAnnotations ? reviewAnnotations.reduce((acc, item) => acc + (item.tabId === tab.id ? 1 : 0), 0) : 0;
          return (
            <div
              className={`preview-tab${isActiveTab ? " active" : ""}`}
              data-part="preview-tab"
              data-preview-kind={tabKind}
              {...(isActiveTab ? { "data-tab-active": "" } : {})}
              key={tab.id}
              role="presentation"
              onContextMenu={(event) => openTabContextMenu(event, tab)}
              onAuxClick={(event) => handleTabAuxClick(event, tab)}
              onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
            >
              <button type="button" className="preview-tab-main" role="tab" aria-selected={isActiveTab} title={tabMeta.path ?? tabMeta.title} onClick={() => onSelectTab(tab.id)}>
                {tab.target.type === "browser" && tab.target.loading ? <LoaderCircle className="spinning" size={15} /> : targetIcon(tab.target)}
                <span>{tabMeta.title}</span>
                {tab.target.type === "panel-app" && pinnedPanelAppIds?.has(tab.target.appId) && (
                  <Pin size={10} className="preview-tab-pin" aria-label="已钉选到此项目" />
                )}
                {tabReviewCount > 0 && <span className="preview-tab-review-badge" aria-label={`${tabReviewCount} 条批注`}>{tabReviewCount}</span>}
              </button>
              <button type="button" className="preview-tab-close" aria-label={`关闭 ${tabMeta.title}`} onClick={() => onCloseTab(tab.id)}><X size={12} /></button>
            </div>
          );
        })}
        <div className="preview-tab-add-shell" ref={addMenuRef}>
          <button type="button" className="preview-tab-add" aria-label="新建预览标签" aria-haspopup="menu" aria-expanded={addMenuOpen} title="新建预览标签" onClick={() => setAddMenuOpen((open) => !open)}><Plus size={14} /></button>
          {addMenuOpen && <div className="preview-open-menu" data-surface="popover" role="menu" aria-label="新建预览标签">
            <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); onAddReview?.(); }} disabled={!reviewAvailable}><FileDiff size={16} /><span>审阅</span></button>
            <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); onAddTerminal?.(); }}><Terminal size={16} /><span>终端</span></button>
            <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); onAddSsh?.(); }}><Server size={16} /><span>SSH</span></button>
            {onOpenSshBatch && <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); onOpenSshBatch(); }}><Layers size={16} /><span>批量 SSH</span></button>}
            <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); onAddBrowser?.(); }}><Globe2 size={16} /><span>浏览器</span></button>
            <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); onAddFile?.(); }}><File size={16} /><span>文件</span></button>
            {((dockableApps && dockableApps.length > 0 && onDockPanelApp) || onCreateMicroApp) && (
              <>
                <div className="preview-open-menu-sep" role="separator" />
                {dockableApps && onDockPanelApp && dockableApps.slice(0, 6).map((app) => (
                  <button type="button" role="menuitem" key={app.id} onClick={() => { setAddMenuOpen(false); onDockPanelApp(app); }}>
                    <AppWindow size={16} />
                    <span>{app.title}</span>
                    {pinnedPanelAppIds?.has(app.id) && <Pin size={11} className="preview-tab-pin" aria-label="已钉选" />}
                  </button>
                ))}
                {onCreateMicroApp && (
                  <button type="button" role="menuitem" className="preview-open-menu-create-app" onClick={() => { setAddMenuOpen(false); onCreateMicroApp(); }}>
                    <Sparkles size={16} />
                    <span>为本项目生成微应用</span>
                  </button>
                )}
              </>
            )}
          </div>}
        </div>
        {tabs.length > 1 && (
          <button
            type="button"
            className="preview-tab-more"
            aria-label="标签操作"
            aria-haspopup="menu"
            aria-expanded={tabMenu?.source === "actions"}
            title="标签操作：关闭其他 / 关闭左侧 / 关闭右侧 / 全部关闭"
            onClick={openTabActionsMenu}
          ><ChevronDown size={14} /></button>
        )}
        <div className="preview-tab-actions" data-preview-zone="actions">
          {saveStatusVisible && activeEditorState?.saveStatus && activeEditorState.saveStatus !== "idle" && (
            <span
              className={`editor-save-status ${activeEditorState.saveStatus}`}
              role="status"
              title={activeEditorState.saveStatus === "error" ? "保存失败，详见编辑器内的错误提示" : activeEditorState.saveStatus === "saved" ? "已保存到磁盘" : activeEditorState.saveStatus === "saving" ? "正在写入磁盘" : "有未保存的修改"}
            >
              {activeEditorState.saveStatus === "saving" ? <LoaderCircle size={12} className="spinning" /> : activeEditorState.saveStatus === "saved" ? <Check size={13} /> : activeEditorState.saveStatus === "error" ? <AlertCircle size={13} /> : <Pencil size={12} />}
              <span>{activeEditorState.saveStatus === "saving" ? "保存中…" : activeEditorState.saveStatus === "saved" ? "已保存" : activeEditorState.saveStatus === "error" ? "保存失败" : "未保存"}</span>
            </span>
          )}
          {target.type === "panel-app" && (
            <>
              {onTogglePinPanelApp && (
                <button
                  className={`icon-button${pinnedPanelAppIds?.has(target.appId) ? " active" : ""}`}
                  type="button"
                  title={pinnedPanelAppIds?.has(target.appId) ? "取消钉选到此项目" : "钉选到此项目（切回工作区自动带出）"}
                  aria-label={pinnedPanelAppIds?.has(target.appId) ? "取消钉选到此项目" : "钉选到此项目"}
                  aria-pressed={Boolean(pinnedPanelAppIds?.has(target.appId))}
                  onClick={() => onTogglePinPanelApp(target.appId)}
                >
                  {pinnedPanelAppIds?.has(target.appId) ? <PinOff size={15} /> : <Pin size={15} />}
                </button>
              )}
              {onReloadPanelApp && (
                <button
                  className="icon-button"
                  type="button"
                  title="重新加载微应用（保留 localStorage 与本地桥接服务）"
                  aria-label="重新加载微应用"
                  onClick={() => onReloadPanelApp(target.appId)}
                >
                  <RotateCw size={14} />
                </button>
              )}
              {onUndockPanelApp && (
                <button
                  className="icon-button"
                  type="button"
                  title="弹出独立窗口（保留存储与本地桥接服务）"
                  aria-label="弹出独立窗口"
                  onClick={() => onUndockPanelApp(target.appId)}
                >
                  <ExternalLink size={15} />
                </button>
              )}
              {onDevelopPanelApp && !dockableApps?.find((app) => app.id === target.appId)?.builtin && (
                <button
                  className="icon-button"
                  type="button"
                  title="继续开发此微应用"
                  aria-label="继续开发此微应用"
                  onClick={() => onDevelopPanelApp(target.appId)}
                >
                  <Hammer size={14} />
                </button>
              )}
            </>
          )}
          {markdownEditable && <button className="icon-button" type="button" title={editing ? "切换到预览" : "切换到编辑"} aria-label={editing ? "预览" : "编辑"} onClick={() => onToggleEditing?.()}>{editing ? <Eye size={15} /> : <Pencil size={15} />}</button>}
          {outlineable && <button className="icon-button" data-control="preview-outline-toggle" type="button" aria-pressed={outlineOpen} title={outlineOpen ? "隐藏大纲" : "显示文档大纲"} aria-label={outlineOpen ? "隐藏大纲" : "显示文档大纲"} onClick={() => setOutlineModes((prev) => ({ ...prev, [activeTabId]: !outlineOpen }))}><ListTree size={15} /></button>}
          {sourceable && <button className="icon-button" type="button" title={showSource ? "切换到预览" : "查看源代码"} aria-label={showSource ? "预览" : "源代码"} onClick={() => setSourceModes((prev) => ({ ...prev, [activeTabId]: !showSource }))}>{showSource ? <Eye size={15} /> : <Code2 size={15} />}</button>}
          {activeFileExternalOpenable && target.type === "file" && activeFileRoot && (
            <button
              className="icon-button"
              type="button"
              title="用系统默认应用打开（右键标签可选择具体应用）"
              aria-label="用系统默认应用打开"
              onClick={() => {
                if (window.piDesktop.openWorkspaceFileDefault) {
                  void window.piDesktop.openWorkspaceFileDefault(activeFileRoot, target.file.relativePath).catch(() => {
                    void window.piDesktop.revealInExplorer(activeFileRoot, target.file.relativePath).catch(() => undefined);
                  });
                } else {
                  void window.piDesktop.revealInExplorer(activeFileRoot, target.file.relativePath).catch(() => undefined);
                }
              }}
            >
              <ExternalLink size={15} />
            </button>
          )}
          {deviceable && !showSource && <PreviewDeviceMenu device={device} fit={fit} scalePercent={(stageLayout?.scale ?? 1) * 100} onDeviceChange={changeDeviceMode} onFitChange={changeDeviceFit} />}
          {publishable && <button className="icon-button" data-control="gallery-publish" type="button" title="发布为作品（登记到作品墙，可一键运行/继续开发）" aria-label="发布为作品" onClick={() => onPublishFile?.(publishablePath!, title, activeFileRoot)}><LayoutGrid size={15} /></button>}
          {dynamic && <button className="icon-button" type="button" aria-label={paused ? "继续动态预览" : "暂停动态预览"} title={paused ? "继续" : "暂停"} onClick={() => { postPreviewAction(paused ? DYNAMIC_PREVIEW_ACTIONS.resume : DYNAMIC_PREVIEW_ACTIONS.pause); setPaused((current) => !current); }}>{paused ? <Play size={15} /> : <Pause size={15} />}</button>}
          {onBackToDrawer && !fullscreen && (
            <button
              type="button"
              className="preview-back-drawer-btn"
              title="切回任务流与交付物抽屉（保留当前预览标签页）"
              onClick={onBackToDrawer}
            >
              <ListChecks size={13} />
              <span>{backToDrawerLabel ?? "任务流"}</span>
              {backToDrawerBadge && backToDrawerBadge > 0 ? <em>{backToDrawerBadge}</em> : null}
            </button>
          )}
          <button className="icon-button" type="button" title={fullscreen ? "退出全屏（Esc）" : "全屏预览（预览面板覆盖整个窗口，Esc 退出）"} aria-label={fullscreen ? "退出全屏" : "全屏预览"} onClick={() => onFullscreenChange?.(!fullscreen)}>{fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
          <button className="icon-button" type="button" title="关闭预览" aria-label="关闭预览" onClick={() => onCloseTab(activeTabId)}><X size={16} /></button>
        </div>
      </div>
      <div className="content-preview-body" data-preview-zone="body" ref={selectionRootRef}>
        {showSource && artifact && <div className="preview-scroll preview-code"><CodeBlock language={artifact.language} code={artifact.content} /></div>}
        {showSource && !artifact && target.type === "file" && target.file.content !== undefined && <div className="preview-scroll preview-code"><CodeBlock language={target.file.kind === "markdown" ? "markdown" : target.file.language ?? "text"} code={target.file.content} /></div>}
        {showSource && target.type === "plan" && <div className="preview-scroll preview-code"><CodeBlock language="markdown" code={target.content} /></div>}
        {showSource && target.type === "report" && <div className="preview-scroll preview-code"><CodeBlock language="markdown" code={target.content} /></div>}
        {!showSource && artifact && (
          <div className={`artifact-device-stage${deviceActive ? " device-mode" : ""}${deviceActive && !fit ? " device-overflow" : ""}`} ref={stageRef}>
            <div className="artifact-device-frame" style={frameStyle}>
              {assetBasePending || !tailwindResolved ? (
                <div className="preview-empty-state"><LoaderCircle size={18} className="spinning" /><span>正在准备预览资源…</span></div>
              ) : (
                <ArtifactPreviewIframe artifact={artifact} assetBase={assetBase} theme={initialTheme} tailwindUrl={tailwindUrl} frameRef={frameRef} onLoad={onIframeLoad} />
              )}
            </div>
          </div>
        )}
        {!showSource && target.type === "browser" && <Suspense fallback={<PreviewPaneFallback label="正在载入浏览器…" />}><BrowserPreview suspended={browserSuspended} tabId={activeTabId} focusAddress={target.focusAddress} onPickSend={onBrowserPickSend} onTextSelection={handleBrowserTextSelection} onStateChange={(state) => onBrowserStateChange?.(activeTabId, state)} onSendToBackground={onBrowserSendToBackground} onForceClose={onBrowserForceClose} /></Suspense>}
        {target.type === "panel-app" && <DockedPanelView appId={target.appId} title={target.title} suspended={browserSuspended} />}
        {target.type === "terminal" && <Suspense fallback={<PreviewPaneFallback label="正在载入终端…" />}><TerminalPanel terminalId={active.id} workspace={workspace} cwd={target.cwd} initialCommand={target.initialCommand} /></Suspense>}
        {target.type === "ssh" && <Suspense fallback={<PreviewPaneFallback label="正在载入 SSH…" />}><SshPanel onConnect={(host, initialPath) => onSshConnect?.(host, initialPath)} onOpenBatch={onOpenSshBatch} /></Suspense>}
        {target.type === "ssh-batch" && (
          <Suspense fallback={<PreviewPaneFallback label="正在载入批量控制台…" />}>
            <SshBatchWorkbench
              focusBatchId={target.batchId}
              focusHostId={target.hostId}
              initialHostIds={target.initialHostIds}
              initialViewMode={target.viewMode}
              focusToken={target.focusToken}
              fullscreen={fullscreen}
              onToggleFullscreen={onFullscreenChange ? () => onFullscreenChange(!fullscreen) : undefined}
              onOpenHost={(host) => onSshConnect?.(host)}
              onSendToChat={onSendSshBatchToChat}
            />
          </Suspense>
        )}
        {target.type === "ssh-terminal" && <Suspense fallback={<PreviewPaneFallback label="正在载入终端…" />}><SshTerminalPanel terminalId={target.terminalId} hostId={target.hostId} hostName={target.hostName} workspace={workspace} initialPath={target.initialPath} /></Suspense>}
        {!showSource && target.type === "plan" && <MarkdownPreviewBlock content={target.content} identity={`plan-${activeTabId}`} outlineOpen={outlineOpen} artifactPrefix={`plan-${activeTabId}`} onOpenArtifact={onOpenArtifact} workspace={workspace} />}
        {!showSource && target.type === "report" && (
          <div className="preview-report-shell">
            {target.subtitle && <div className="preview-report-meta">{target.subtitle}</div>}
            <MarkdownPreviewBlock content={target.content} identity={`report-${activeTabId}`} outlineOpen={outlineOpen} artifactPrefix={`report-${activeTabId}`} onOpenArtifact={onOpenArtifact} workspace={target.workspace ?? workspace} />
          </div>
        )}
        {target.type === "delegation" && (
          <Suspense fallback={<PreviewPaneFallback label="正在载入子代理记录…" />}>
            <DelegationTranscriptPane
              key={target.delegation.childSessionId}
              delegation={target.delegation}
              title={target.title}
              subtitle={target.subtitle}
              kind={target.kind}
              mode="sidebar"
              onOpenArtifact={onOpenArtifact}
            />
          </Suspense>
        )}
        {!showSource && !artifact && target.type === "file" && <FilePreviewContent file={target.file} tabId={activeTabId} onOpenArtifact={onOpenArtifact} workspace={target.workspace ?? workspace} editorState={activeEditorState} outlineOpen={outlineOpen} onEditorChange={onActiveEditorChange} onEditorContentChange={onActiveEditorContentChange} onEditorSaved={onActiveEditorSaved} onEditorStatusChange={onActiveEditorStatusChange} onEditorSaveError={onActiveEditorSaveError} onResolveConflict={onActiveEditorResolveConflict} onAskAi={onWidgetAction ?? onSendSshBatchToChat} />}
        {target.type === "diff" && (
          <div className="preview-scroll preview-diff">
            <Suspense fallback={<PreviewPaneFallback label="正在载入差异…" />}>
              <DiffView
                patch={target.patch}
                source={target.path ?? target.title}
                annotations={onAddReviewAnnotation ? (reviewAnnotations ?? []).filter((item) => item.kind === "diff" && (item.tabId === active.id || (!item.tabId && item.source === (target.path ?? target.title)))) : undefined}
                locateRequest={locateRequest}
                onAddAnnotation={onAddReviewAnnotation ? (input) => onAddReviewAnnotation({ ...input, tabId: active.id }) : undefined}
                onUpdateAnnotation={onUpdateReviewAnnotation}
                onDeleteAnnotation={onDeleteReviewAnnotation}
              />
            </Suspense>
          </div>
        )}
        {selectionSupported && onSelectionSubmit && (
          <PreviewSelectionPopover
            key={active.id}
            rootRef={selectionRootRef}
            source={selectionSource}
            enabled={selectionSupported}
            onSubmit={onSelectionSubmit}
            onAddToBasket={onAddReviewAnnotation ? (selection, feedback) => {
              onAddReviewAnnotation({
                kind: "selection",
                tabId: active.id,
                source: selection.source,
                anchor: formatSelectionAnchor(selection.source),
                excerpt: selection.text,
                note: feedback
              });
            } : undefined}
          />
        )}
        {target.type === "loading" && <div className="preview-empty"><LoaderCircle className="spinning" size={26} /><strong>正在读取文件</strong><span>{target.path}</span></div>}
        {target.type === "error" && <div className="preview-empty preview-error"><AlertCircle size={26} /><strong>无法打开预览</strong><span>{target.message}</span></div>}
      </div>
      {(reviewAnnotations?.length || reviewUndoMessage) ? (
        <ReviewAnnotationTray
          annotations={reviewAnnotations ?? []}
          undoMessage={reviewUndoMessage}
          onLocate={handleLocateAnnotation}
          onUpdate={onUpdateReviewAnnotation}
          onDelete={onDeleteReviewAnnotation}
          onClear={onClearReviewAnnotations}
          onUndo={onUndoReviewAnnotations}
          onDismissUndo={onDismissReviewUndo}
          onSendAll={onSendReviewAnnotations}
          onInsertAll={onInsertReviewAnnotations}
        />
      ) : null}
      {fileMenu && createPortal(<ContextMenu x={fileMenu.x} y={fileMenu.y} items={fileMenu.items} onClose={closeFileMenu} />, document.body)}
      {tabMenu && createPortal(<ContextMenu x={tabMenu.x} y={tabMenu.y} items={tabMenu.items} onClose={closeTabMenu} />, document.body)}
    </aside>
  );
}
