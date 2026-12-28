import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BrowserWindow, screen, shell, WebContentsView, type Rectangle, type Session } from "electron";
import type { BrowserAiCursorEvent, BrowserDownloadNotice, BrowserDownloadPrefs, BrowserElementPick, BrowserHandoffState, BrowserTextSelection, BrowserPendingDownload, BrowserPreviewBounds, BrowserPreviewCommand, BrowserPreviewState, BrowserTabsEvent } from "../shared/protocol.js";
import { MAX_TAB_DOWNLOADS, sanitizeDownloadName } from "./browser-downloads.js";
import { moveDownloadedFile, uniqueDownloadName } from "./browser-manual-download.js";
import { NAVIGATE_BUDGET_MS, resolveNavigateOutcome, withNavigationBudget } from "./browser-navigate.js";
import {
  buildPopoutChromeHtml,
  computePopoutWindowSize,
  parsePopoutActionUrl,
  POPOUT_MIN_SIZE,
  popoutHeaderHeight
} from "./browser-popout-shell.js";
import { isSeedPhase } from "./browser-preview-seed.js";
import { parseBrowserTextSelection, parseElementPickMessage } from "./browser-preview-pick.js";
import { normalizeBrowserUrl } from "./browser-preview-url.js";
import { BrowserViewportManager } from "./browser-viewport.js";

const DEFAULT_TAB_ID = "default";

/** 后台无感浏览器标签的默认虚拟视口尺寸（隐藏宿主 Window 内并行渲染/CDP 截图使用）。 */
const BACKGROUND_VIEWPORT_BOUNDS: Rectangle = { x: 0, y: 0, width: 1280, height: 800 };

/** 未知标签矩形暂存的条数上限（见 `BrowserPreviewController.pendingBounds`）。 */
const PENDING_BOUNDS_LIMIT = 64;

/** 自动化操作返回前等待「本次触发的下载」落盘的上限。 */
export const DOWNLOAD_SETTLE_TIMEOUT_MS = 3_000;
/** 上述等待的轮询间隔。 */
export const DOWNLOAD_SETTLE_POLL_MS = 25;

/**
 * 人工下载的决策窗口：这段时间内用户可以选保存/另存为/取消，超时按默认目录保存。
 * 下载本身不受影响（路径在 will-download 里已同步定死），这里只是卡片的寿命。
 */
export const MANUAL_DOWNLOAD_TIMEOUT_MS = 60_000;

/**
 * 下载策略（按标签页判定）：
 * - `"cancel"`：不落盘（预览页的旧安全姿态；未绑定工作区且用户没开询问的兜底）；
 * - `{ dir }`：静默定向落盘（AI 自动化会话已绑定该标签页且 navigate 过工作区）；
 * - `{ dir, ask: true }`：人工下载——先同步落到 dir，同时弹决策卡片（保存/另存为/取消）。
 */
export type PreviewDownloadPolicy = "cancel" | { dir: string; ask?: boolean };

/**
 * 主进程注入的人工下载钩子：配置读写与两个系统对话框。
 * 拆成钩子是为了让纯 Electron 探针能注入假实现（见 .pidesktop/browser-probe/p8d）。
 */
export interface ManualDownloadHooks {
  prefs: () => BrowserDownloadPrefs;
  setPrefs: (patch: { dir?: string; ask?: boolean }) => BrowserDownloadPrefs;
  /** 系统「选择文件夹」（下载设置里的「更改保存位置」）。 */
  chooseDirectory: () => Promise<string | undefined>;
  /** 系统「另存为」（可改目录与文件名）。 */
  chooseSavePath: (defaultPath: string) => Promise<string | undefined>;
}

/** 等待用户决策的一次人工下载（主进程侧记录，含 DownloadItem 与定时器）。 */
interface PendingManualDownload {
  id: string;
  tabId: string;
  item: Electron.DownloadItem;
  filename: string;
  url: string;
  source: string;
  directory: string;
  filePath: string;
  downloaded: boolean;
  /** 超时自动保存的时刻（epoch ms），卡片上的倒计时用它。 */
  deadlineAt: number;
  /** 用户选了「另存为」后的目标路径；下载未完成时等 done 再搬。 */
  relocateTo?: string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 预置空白文档的等待上限。空白页是本地即时文档（实测几十毫秒），这个预算只用于
 * 极端情况兜底；超时后照旧发真实导航，不让内部准备阻塞用户操作。
 */
export const SEED_SETTLE_TIMEOUT_MS = 2_000;
/** 预置文档「彻底静下来」的轮询间隔。 */
export const SEED_POLL_MS = 20;

/**
 * 一次下载事件（预览控制器 → 自动化控制器）。
 *
 * `status`：cancelled=已取消；started=已定向落盘但尚未完成（done 事件未到）；
 * saved=已完成落盘；failed=保存中断。回执只渲染终态（started 只用于等 done）。
 */
export interface DownloadInfo {
  tabId: string;
  /** 页面给出的原始文件名；保存路径用的是清洗后的名字。 */
  filename: string;
  url: string;
  status: "cancelled" | "started" | "saved" | "failed";
  /** cancelled/failed 的原因：limit=超出每标签页上限；prepare-failed=目录/路径准备失败。 */
  reason?: "limit" | "prepare-failed";
  /** 触发了每标签页上限（此后本次导航内不再保存下载）。 */
  limitReached?: boolean;
  /** started/saved/failed 时的落盘绝对路径与目录。 */
  filePath?: string;
  directory?: string;
  /** saved 时的字节数。 */
  bytes?: number;
}

const emptyBrowserState = (): BrowserPreviewState => ({
  attached: false,
  url: "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false
});

/** 下载来源域名（用于卡片上的「来自 …」）；不可解析时为空串。 */
function downloadSourceHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** 主进程记录 → 渲染端视图（不带 DownloadItem 与定时器）。 */
function pendingDownloadView(record: PendingManualDownload): BrowserPendingDownload {
  const total = record.item.getTotalBytes();
  return {
    id: record.id,
    filename: record.filename,
    url: record.url,
    source: record.source,
    directory: record.directory,
    filePath: record.filePath,
    ...(Number.isFinite(total) && total > 0 ? { totalBytes: total } : {}),
    downloaded: record.downloaded,
    deadlineAt: record.deadlineAt
  };
}

function normalizedBounds(bounds: BrowserPreviewBounds): Rectangle {
  const values = [bounds.x, bounds.y, bounds.width, bounds.height];
  if (!values.every(Number.isFinite)) throw new Error("浏览器预览区域无效");
  return {
    x: Math.max(0, Math.round(bounds.x)),
    y: Math.max(0, Math.round(bounds.y)),
    width: Math.max(1, Math.round(bounds.width)),
    height: Math.max(1, Math.round(bounds.height))
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface BrowserTabView {
  /**
   * native 视图。**休眠的标签没有视图**（见 hibernateTab）：保留记录与地址，
   * 关掉 webContents 以回收渲染进程，下次激活时重建。所有访问点都必须容忍缺席。
   */
  view?: WebContentsView;
  /** 已休眠（无视图、地址已保留）。 */
  hibernated?: boolean;
  /**
   * 复活后**待恢复**的地址（AI attach 路径）。有意不在这里直接导航：AI 紧接着的
   * snapshot 可能落在半加载页面上，所以交给 `ensurePageReady`（页面类操作的前置等待）
   * 统一 await。
   */
  restoreUrl?: string;
  /** 最近一次活动时间（任何针对该标签的命令或自动化操作都会刷新），休眠策略的 LRU 依据。 */
  lastActiveAt: number;
  bounds?: Rectangle;
  visible: boolean;
  /** 归属后台自动化模式：渲染端隐藏/卸载时无缝迁回隐藏宿主继续跑与出帧。 */
  background?: boolean;
  /** native 视图当前挂载在主窗口、隐藏后台宿主还是独立 1280×800 弹窗中。 */
  hostedIn: "main" | "background" | "popout";
  /** 独立 1280×800 浏览器弹窗实例（仅 hostedIn === "popout" 时存在）。 */
  popoutWindow?: BrowserWindow;
  /** 弹窗关闭/收回时应归位到主窗口侧边栏还是后台离屏宿主。 */
  popoutReturnTo?: "main" | "background";
  /** 弹窗打开缘由：handoff=AI 请求扫码/人工接管自动弹出（交回后自动收回）；manual=用户主动弹出。 */
  popoutReason?: "handoff" | "manual";
  state: BrowserPreviewState;
  /**
   * 只装过「建标签时预置的空白文档」，尚未发生任何真实导航。为 true 时文档类事件
   * 不写进 state——否则这次内部准备会被当成一次真实导航（面板会显示 attached +
   * about:blank，并把空白页的视口尺寸当成页面内容宽去算缩放）。navigateTab 会把它
   * 置回 false，之后一切照旧。
   */
  seeded?: boolean;
  /**
   * 预置空白文档的完成承诺（resolve 时隔离已结束、它的事件都已派发干净）。
   * navigateTab 必须先等它：否则两次 `loadURL` 会在同一标签上互相抢占（真 Electron
   * 探针实测：被抢占的那次以 ERR_ABORTED 结束，且标签 `getURL()` 会短暂留在旧地址
   * 上），首个导航的回执就会报出上一个地址（about:blank）而显得「地址对不上」。
   */
  seed?: Promise<unknown>;
  /**
   * 渲染端声明的一次性导航意图（作品「运行」）。它不由主进程消费，而是推给
   * 渲染端由 BrowserPreview 在挂载/切回时消费一次（见该组件的 initialUrl effect）。
   */
  meta?: { initialUrl?: string; galleryId?: string };
  /** 本轮导航期间发生的渲染进程崩溃原因（避免随后 loadURL 的通用 ERR_FAILED 把真因覆盖掉）。 */
  lastCrashReason?: string;
}

export class BrowserPreviewController {
  private readonly tabs = new Map<string, BrowserTabView>();
  /** 单标签视口与设备仿真控制器（主进程单一真值源，跨标签隔离）。 */
  private readonly viewport = new BrowserViewportManager();
  /** 隐藏后台宿主窗口（按需懒建）：托放后台无感浏览器的 WebContentsView，供多助手并行渲染与 CDP 截图。 */
  private backgroundHost?: BrowserWindow;
  /** 最近一次被置为可见的标签页（用户切到该标签 / AI 首次操作自动绑定的前台标签）。 */
  private lastActivatedTabId = DEFAULT_TAB_ID;
  /** AI operations that just finished: short window where CDP click pick messages may still arrive. */
  private readonly automationEndedAt = new Map<string, number>();
  /** 最近展示过前台/弹窗 AI 虚拟光标的标签时间戳（用于截图前零开销判断是否需要同步隐身）。 */
  private readonly activeAiCursorAt = new Map<string, number>();
  private readonly downloadGuardSessions = new Set<Session>();
  /** 具名下载监听：供 dispose() 从全局单例 Session 上精确卸载，避免窗口重建后残留闭包泄露并误取消下载。 */
  private readonly onWillDownload = (event: Electron.Event, item: Electron.DownloadItem, webContents: Electron.WebContents): void => {
    this.handleDownload(event, item, webContents);
  };
  /** 每个标签页当前导航轮已保存的下载数（导航时重置，防恶意页面刷满磁盘）。 */
  private readonly downloadCounts = new Map<string, number>();
  /** 每个标签页「已定向落盘但 done 未到」的下载 id（操作返回前等它们收敛）。 */
  private readonly downloadStarts = new Map<string, Set<string>>();
  /** 正在写入的落盘绝对路径（小写规范化），防止毫秒级连续同名下载互相覆盖。 */
  private readonly activeDownloadPaths = new Set<string>();
  /** 等待用户决策的人工下载（id → 记录）；同一标签页可以排多个。 */
  private readonly pendingManual = new Map<string, PendingManualDownload>();
  /** 人工下载 id 序号（只用于拼 id，不参与任何业务判定）。 */
  private manualDownloadSeq = 0;
  /**
   * 渲染端已量出矩形、主进程还没有这条标签时的暂存（见 handle 的 `bounds` 分支）。
   * 渲染端首帧的顺序是「bounds → visible」，丢掉先到的 bounds 会让新标签永远空白；
   * 但反过来为它建视图，又会让「关标签 → 渲染端收尾的 visible:false」复活出一个
   * 没人管理的空 webContents（它还会挤占休眠名额、成为 AI 的绑定目标）。
   * 因此只存矩形，等渲染端**声明**该标签可见时再连视图一起建出来。
   */
  private readonly pendingBounds = new Map<string, Rectangle>();

  constructor(
    private readonly window: BrowserWindow,
    private readonly publish: (state: BrowserPreviewState, tabId: string) => void,
    /** 标签创建/关闭时的生命周期通知（渲染端同步预览面板用）。 */
    private readonly onTabLifecycle?: (event: BrowserTabsEvent) => void,
    /** 页面 preload 捕获的手动元素选择结果（转发给应用渲染端）。 */
    private readonly onPickResult?: (pick: BrowserElementPick) => void,
    /**
     * 下载策略（按标签页判定）：返回 "cancel" 取消并只报告（预览页默认的安全
     * 姿态）；返回 { dir } 则把下载定向到该目录（自动化会话已绑定该标签页且
     * navigate 过带工作区的目录时）；返回 { dir, ask: true } 则落盘之后还弹
     * 决策卡片（用户在预览面板里自己点的下载）。缺省返回 = cancel；未提供该钩子
     * 时全部取消（保持原行为，向后兼容）。
     */
    private readonly downloadPolicy?: (tabId: string) => PreviewDownloadPolicy | undefined,
    /** 下载事件回调（saved 表示是否真的落盘）。自动化控制器据此给模型回执。 */
    private readonly onDownload?: (info: DownloadInfo) => void,
    /** 人工下载的配置与对话框钩子；缺省时人工策略退化回 cancel（只报告、不落盘）。 */
    private readonly manualDownloads?: ManualDownloadHooks,
    /** 页面选区提交（主进程补上可信的 tabId 后转发）。 */
    private readonly onTextSelection?: (selection: BrowserTextSelection) => void,
    /** 独立弹窗顶栏发起的自动化接管控制（交回 AI / 接管 / 取消）。 */
    private readonly onPopoutAutomationAction?: (tabId: string, action: "resume" | "takeover" | "cancel") => void
  ) {}

  snapshot(tabId: string): BrowserPreviewState {
    return this.tabs.get(tabId)?.state ?? emptyBrowserState();
  }

  /** 现有标签页 id 列表（不新建）。 */
  tabIds(): string[] {
    return Array.from(this.tabs.keys());
  }

  /**
   * 仅返回应出现在主窗口预览面板中的标签页 id（排除静默托管在隐藏后台宿主的标签），
   * 供 bootstrap 恢复预览标签栏时使用，避免整页刷新后把后台任务标签意外弹到前台。
   */
  foregroundTabIds(): string[] {
    return [...this.tabs.entries()]
      .filter(([, wrapper]) => wrapper.hostedIn !== "background" && !(wrapper.hostedIn === "popout" && wrapper.background))
      .map(([tabId]) => tabId);
  }

  /** 标签页是否正静默托管在隐藏后台宿主中（独立视口 1280×800，可直接 CDP 出帧）。 */
  isTabBackgroundHosted(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    return Boolean(tab && tab.hostedIn === "background" && tab.view && !tab.view.webContents.isDestroyed());
  }

  /** 标签页是否已零刷新弹出到可见的独立 1280×800 窗口中（原生 1:1 渲染，可直接 CDP 出帧）。 */
  isTabPoppedOut(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    return Boolean(
      tab
      && tab.hostedIn === "popout"
      && tab.view
      && !tab.view.webContents.isDestroyed()
      && tab.popoutWindow
      && !tab.popoutWindow.isDestroyed()
      && !tab.popoutWindow.isMinimized?.()
    );
  }

  /** 标签页是否归属后台自动化模式（无论当前在后台宿主还是被用户临时拉到前台围观）。 */
  isTabBackgroundOwned(tabId: string): boolean {
    return this.tabs.get(tabId)?.background === true;
  }

  /** 供浏览器自动化复用标签页的 WebContents；不存在时返回 undefined。 */
  webContentsFor(tabId: string): Electron.WebContents | undefined {
    const contents = this.tabs.get(tabId)?.view?.webContents;
    return contents && !contents.isDestroyed() ? contents : undefined;
  }

  /**
   * 供浏览器自动化（CDP Input.dispatchMouseEvent）换算鼠标坐标：
   * 后台宿主与独立弹窗均原生 1:1 恒为 1；前台开启设备仿真缩放时返回仿真 scale。
   */
  inputScaleFor(tabId: string): number {
    if (this.isTabBackgroundHosted(tabId) || this.isTabPoppedOut(tabId)) return 1;
    return this.viewport.inputScaleFor(tabId);
  }

  /**
   * AI 自动化接管前台标签时自动升级为 1280 标准桌面画布（用户未显式定制该标签时生效），
   * 避免窄侧边栏把 PC 站压成 480px 移动端折叠布局。
   */
  ensureAutomationDesktop(tabId: string): boolean {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper || wrapper.hostedIn !== "main") return false;
    if (!this.viewport.ensureAutomationDesktop(tabId)) return false;
    this.layoutTab(tabId);
    return true;
  }

  /**
   * 等该标签页的预置空白文档落定（每标签页只付一次）。文档类 CDP 命令在一个没有文档
   * 的 renderer 上永不回包（见 createTab 注释），所以任何**要碰页面**的操作都应先过
   * 这一关；纯内存操作（列表/绑定/读标签地址）不应为页面健康买单——它们直接由主进程
   * 状态回答，能立即返回（2026-09-15 事故的直接教训）。
   */
  async ensurePageReady(tabId: string): Promise<void> {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper) return;
    if (wrapper.seed) {
      const seed = wrapper.seed;
      // 先清再等：与 downloadStarts / dialogWatch 同一纪律，已经付过的不重复付。
      wrapper.seed = undefined;
      await Promise.race([seed, sleep(SEED_SETTLE_TIMEOUT_MS + 500)]);
    }
    // 休眠标签被 AI 复活后的地址恢复在这里落地并 await：调用方（页面类操作）本来就
    // 要等这一关，恢复完它才继续，snapshot 不会读到 about:blank 或半加载页面。
    const restoreUrl = wrapper.restoreUrl;
    if (restoreUrl) {
      wrapper.restoreUrl = undefined;
      await this.navigateTab(tabId, restoreUrl).catch(() => undefined);
    }
  }

  /**
   * 标签页的 native 视图当前是否真的在渲染（主窗口可见+有矩形，或在隐藏后台宿主中挂载）。
   * 截图（Page.captureScreenshot fromSurface）只对在渲染的表面有产出；
   * 隐藏在主窗口下的视图不出帧，而隐藏后台宿主内的 WebContentsView（配合
   * backgroundThrottling:false 与关闭原生遮挡检测）可直接并行 CDP 出帧。
   */
  isTabRendered(tabId: string): boolean {
    if (this.isTabBackgroundHosted(tabId) || this.isTabPoppedOut(tabId)) return true;
    const tab = this.tabs.get(tabId);
    return Boolean(tab && tab.visible && tab.bounds);
  }

  /** 宿主窗口当前能否出帧：最小化/隐藏的窗口会被合成器暂停渲染。 */
  isWindowRenderable(): boolean {
    return !this.window.isDestroyed() && this.window.isVisible() && !this.window.isMinimized();
  }

  /** 取或创建标签页（自动化开新标签用；background=true 时挂进隐藏后台宿主，不主动抢屏）。 */
  ensureTab(tabId: string, options?: { background?: boolean }): BrowserTabView {
    const existed = this.tabs.has(tabId);
    const background = options?.background === true;
    const tab = existed ? this.tabs.get(tabId)! : this.createTab(tabId, { background });
    if (background && !tab.background) {
      tab.background = true;
      tab.state = { ...tab.state, backgroundOwned: true };
    }
    // AI 显式要这个标签（automation attach）时同样复活：它不能操作一个没有视图的标签。
    // 恢复导航挂起，由 ensurePageReady 统一 await（否则 snapshot 可能落在半加载页面上）。
    this.reviveTabIfHibernated(tabId, { navigate: false });
    if (!existed) {
      this.onTabLifecycle?.({ action: "created", tabId, url: "", ...(background ? { background: true } : {}) });
    }
    return tab;
  }

  /** 最近前台标签页 id（跳过静默托管在后台宿主的标签）；无前台标签时返回默认 id。 */
  foregroundTab(): string {
    const last = this.tabs.get(this.lastActivatedTabId);
    if (last && last.hostedIn !== "background" && !last.background) return this.lastActivatedTabId;
    for (const [id, wrapper] of this.tabs) {
      if (wrapper.hostedIn !== "background" && !wrapper.background) return id;
    }
    return DEFAULT_TAB_ID;
  }

  /** 标记/清除某标签页上的 AI 操作指示（渲染端横幅）。 */
  setAutomating(tabId: string, description: string | undefined): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const automating = description?.trim() || undefined;
    if (!automating && tab.state.automating) this.automationEndedAt.set(tabId, Date.now());
    if (tab.state.automating === automating) return;
    this.updateState(tabId, { automating });
    this.tryCommand(tabId, (contents) => contents.send("browser-preview:selection-automation", Boolean(automating)));
  }

  /** 标记/清除某标签页上的人工接管状态（三态权属横幅）。 */
  setHandoff(tabId: string, handoff: BrowserHandoffState | undefined): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const prev = tab.state.handoff;
    if (!prev && !handoff) return;
    if (prev && handoff && JSON.stringify(prev) === JSON.stringify(handoff)) return;
    if (handoff) this.emitAiCursor(tabId, { kind: "hide", immediate: true });
    this.updateState(tabId, { handoff });
  }

  /**
   * 向可见的前台/独立窗标签页发送 AI 虚拟光标事件（滑行/点击波纹/输入框微光/滚动指示）。
   * 后台离屏宿主或未渲染标签页直接返回 false，零 IPC 与 DOM 开销。
   */
  emitAiCursor(tabId: string, event: BrowserAiCursorEvent): boolean {
    if (event.kind === "hide") {
      this.activeAiCursorAt.delete(tabId);
      this.tryCommand(tabId, (contents) => contents.send("browser-preview:ai-cursor", event));
      return false;
    }
    if (this.isTabBackgroundHosted(tabId) || !this.isTabRendered(tabId)) return false;
    const contents = this.webContentsFor(tabId);
    if (!contents) return false;
    this.activeAiCursorAt.set(tabId, Date.now());
    contents.send("browser-preview:ai-cursor", event);
    return true;
  }

  /** 该标签页近期是否展示过前台虚拟光标（供截图前判断是否需要同步隐身防污染）。 */
  hasActiveAiCursor(tabId: string): boolean {
    const at = this.activeAiCursorAt.get(tabId);
    if (at === undefined) return false;
    if (Date.now() - at > 3_000) {
      this.activeAiCursorAt.delete(tabId);
      return false;
    }
    return !this.isTabBackgroundHosted(tabId);
  }

  /** Whether a pick-result is too close to an AI input dispatch to be trusted as a human pick. */
  private isRecentAutomationPick(tabId: string): boolean {
    const endedAt = this.automationEndedAt.get(tabId);
    return endedAt !== undefined && Date.now() - endedAt <= 250;
  }

  async handle(command: BrowserPreviewCommand): Promise<BrowserPreviewState> {
    const tabId = command.tabId ?? DEFAULT_TAB_ID;
    this.touchTab(tabId);
    /** 无法写进标签页状态（标签页还没建）时随返回值一起给渲染端。 */
    let extra: Partial<BrowserPreviewState> | undefined;
    switch (command.type) {
      case "bounds": {
        const existing = this.tabs.get(tabId);
        if (!existing) {
          // 未知标签只记矩形、不建视图：视图只能由「渲染端声明它在看这个标签」创建
          //（见下一分支），否则关标签后的收尾命令会让它复活成一个空 webContents。
          this.rememberPendingBounds(tabId, command.bounds);
          break;
        }
        existing.bounds = normalizedBounds(command.bounds);
        this.layoutTab(tabId);
        // 面板尺寸变化可能改变是否需要溢出缩放，延迟重测真实水平溢出。
        this.scheduleOverflowMeasure(tabId, 280);
        break;
      }
      case "visible": {
        // 渲染端撤销声明（面板收起、切到别的标签、组件卸载）时只改已有记录：为一个
        // 主进程不认识的 id 建视图，等于让「关标签 → 渲染端卸载发 visible:false」
        // 在窗口上留下一个没人管的 webContents。
        if (!command.visible && !this.tabs.has(tabId)) break;
        const wrapper = this.getOrCreate(tabId);
        const pending = this.pendingBounds.get(tabId);
        if (pending) {
          this.pendingBounds.delete(tabId);
          wrapper.bounds = pending;
        }
        wrapper.visible = command.visible;
        if (wrapper.hostedIn === "popout") {
          // 已弹出独立窗口时，主窗口侧边栏的折叠/切标签只记录期望可见态，不把页面从独立窗硬拽回来。
          break;
        }
        if (command.visible) {
          this.lastActivatedTabId = tabId;
          // 用户切回这个标签 = 重新激活：休眠的在这里复活（唯一的「该标签要显示」信号，
          // 因为预览面板只给当前激活标签挂载 BrowserPreview）。
          this.reviveTabIfHibernated(tabId, { navigate: true });
          // 后台无感标签被用户一键拉到前台围观/接管：零刷新无缝迁回主窗口！
          if (wrapper.hostedIn === "background" && wrapper.view) {
            this.mountViewInMain(tabId, wrapper);
          }
        } else if (wrapper.background && wrapper.view && wrapper.hostedIn === "main") {
          // 后台无感标签从前台预览隐藏/关闭：零刷新无缝迁回隐藏后台宿主继续跑！
          this.mountViewInBackground(tabId, wrapper);
        }
        this.layoutTab(tabId);
        break;
      }
      case "navigate":
        await this.navigateTab(tabId, command.url);
        break;
      case "back":
        this.tryCommand(tabId, (contents) => { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); });
        break;
      case "forward":
        this.tryCommand(tabId, (contents) => { if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); });
        break;
      case "reload":
        this.viewport.resetMeasurement(tabId);
        this.layoutTab(tabId);
        this.tryCommand(tabId, (contents) => contents.reload());
        break;
      case "stop":
        this.tryCommand(tabId, (contents) => contents.stop());
        break;
      case "open-external": {
        const state = this.tabs.get(tabId)?.state;
        if (state?.url) await shell.openExternal(normalizeBrowserUrl(state.url));
        break;
      }
      case "pick-mode":
        this.tryCommand(tabId, (contents) => {
          if (!contents.isDestroyed()) contents.send("browser-preview:pick-mode", command.enabled);
        });
        break;
      case "selection-reply":
        this.tryCommand(tabId, (contents) => {
          if (/^[\w-]{1,100}$/.test(command.requestId)) contents.send("browser-preview:selection-reply", { requestId: command.requestId, ok: command.ok === true, error: typeof command.error === "string" ? command.error.slice(0, 240) : undefined });
        });
        break;
      case "tab-meta": {
        // 读（不传任何字段）：只回现成的元信息，**绝不 getOrCreate、绝不推送**——
        // BrowserPreview 每次挂载都会读回一次，让它顺带建标签/推状态是纯粹的副作用。
        if (command.initialUrl === undefined && command.galleryId === undefined) {
          const existing = this.tabs.get(tabId);
          if (!existing) break;
          this.updateStateQuietly(tabId, { initialUrl: existing.meta?.initialUrl, galleryId: existing.meta?.galleryId });
          break;
        }
        const tab = this.getOrCreate(tabId);
        const next = { ...tab.meta };
        if (command.initialUrl !== undefined) next.initialUrl = command.initialUrl || undefined;
        if (command.galleryId !== undefined) next.galleryId = command.galleryId || undefined;
        tab.meta = next;
        // 显式 set 才推送（渲染端只消费一次 initialUrl）。每次 set 都重推一帧：
        // 重新发布时即使值恰好相同，也要让新挂载的面板看到它。
        this.updateState(tabId, { initialUrl: next.initialUrl, galleryId: next.galleryId });
        break;
      }
      case "close":
        this.disposeTab(tabId);
        break;
      case "zoom": {
        // 兼容旧协议：映射到视口控制器（走单标签设备仿真缩放，避免 setZoomFactor 跨标签污染）。
        this.viewport.setLegacyZoom(tabId, command.factor);
        if (this.tabs.has(tabId)) {
          this.layoutTab(tabId);
          this.scheduleOverflowMeasure(tabId, 200);
        }
        break;
      }
      case "viewport": {
        // 未知标签不建视图（同 bounds 纪律），只记下视口偏好，待 visible:true 建视图后自动应用。
        const { uaChanged, presetOrFitChanged } = this.viewport.setConfig(tabId, command.config);
        const existing = this.tabs.get(tabId);
        if (!existing) break;
        const uaApplied = this.layoutTab(tabId) || (
          !existing.bounds && existing.hostedIn === "main"
            ? this.viewport.syncUserAgentFor(tabId, existing.view?.webContents)
            : false
        );
        if ((uaChanged || uaApplied) && command.reloadOnUaChange !== false && this.hasNavigated(existing) && existing.hostedIn === "main") {
          this.viewport.resetMeasurement(tabId);
          this.viewport.invalidateEmulation(tabId);
          this.tryCommand(tabId, (contents) => contents.reload());
        } else if (presetOrFitChanged && existing.hostedIn === "main") {
          this.scheduleOverflowMeasure(tabId, 200);
        }
        break;
      }
      case "popout": {
        if (command.open) this.openPopout(tabId, { reason: "manual" });
        else this.closePopout(tabId);
        break;
      }
      case "download-prefs": {
        const prefs = this.manualDownloads?.prefs();
        if (prefs) {
          // 拿不到标签页时只回在返回值里（打开下载菜单时标签页一定已存在）。
          if (this.tabs.has(tabId)) this.updateState(tabId, { downloadPrefs: prefs });
          else extra = { downloadPrefs: prefs };
        }
        break;
      }
      case "download-prefs-set": {
        if (!this.manualDownloads) break;
        let dir = command.dir;
        if (command.chooseDir) {
          const chosen = await this.manualDownloads.chooseDirectory();
          // 用户在系统窗口里取消：什么都不改（不回退、不猜）。
          if (!chosen) break;
          dir = chosen;
        }
        const prefs = this.manualDownloads.setPrefs({
          ...(dir === undefined ? {} : { dir }),
          ...(command.ask === undefined ? {} : { ask: command.ask })
        });
        if (this.tabs.has(tabId)) this.updateState(tabId, { downloadPrefs: prefs });
        else extra = { downloadPrefs: prefs };
        break;
      }
      case "download-decision":
        await this.decideManualDownload(command.id, command.action);
        break;
    }
    return { ...this.snapshot(tabId), ...extra };
  }

  /**
   * 渲染端整体重载（dev 热更新的整页刷新、用户 Ctrl+R、渲染进程崩溃重建）后调用。
   *
   * 为什么必需：视图的上屏状态只有渲染端单方面推进（`visible:false` 是唯一的撤销
   * 通道），而整页重载时 React 不会跑任何 cleanup，那条 `visible=true` 会永久留着；
   * 新渲染端又**不认识**这些标签（bootstrap 不带标签清单，协议里也没有 list/hide-all），
   * 于是原生视图永远浮在窗口最上层、谁也关不掉，只能重启应用（2026-09-28 用户实测）。
   *
   * 这里统一把视图从窗口上摘下来，**保留标签记录与地址**：AI 的会话绑定、画廊的
   * 一次性导航、`lastActivatedTabId` 都还在，渲染端重新声明可见（含 AI 触发的
   * automation-started）时会走同一条 `visible:true` 通路点亮。
   */
  hideAllViews(): void {
    for (const [tabId, wrapper] of this.tabs) {
      wrapper.visible = false;
      if (wrapper.hostedIn === "popout") continue;
      if (wrapper.background && wrapper.view) {
        if (wrapper.hostedIn === "main") this.mountViewInBackground(tabId, wrapper);
      } else {
        wrapper.view?.setVisible(false);
      }
    }
  }

  dispose(): void {
    for (const tabId of Array.from(this.tabs.keys())) {
      this.disposeTab(tabId);
    }
    for (const guardedSession of this.downloadGuardSessions) {
      guardedSession.removeListener?.("will-download", this.onWillDownload);
    }
    this.downloadGuardSessions.clear();
    if (this.backgroundHost && !this.backgroundHost.isDestroyed()) {
      this.backgroundHost.destroy();
    }
    this.backgroundHost = undefined;
  }

  private ensureBackgroundHost(): BrowserWindow {
    if (this.backgroundHost && !this.backgroundHost.isDestroyed()) return this.backgroundHost;
    // 后台宿主必须在合成器里保持活跃表面：真机实测（Electron 43.2.0 / Windows）
    // 纯 `show: false` 窗口没有可见 frame sink，导致 CDP 视口截图与元素 clip 截图
    // 挂死超时；改用屏外零透明 `showInactive()` + 穿透鼠标事件 + 不进任务栏/不抢焦点，
    // 视口/整页/元素截图均可在 ~60-100ms 内稳定出帧，且对用户完全无感。
    const host = new BrowserWindow({
      show: false,
      x: -32_000,
      y: -32_000,
      width: BACKGROUND_VIEWPORT_BOUNDS.width,
      height: BACKGROUND_VIEWPORT_BOUNDS.height,
      useContentSize: true,
      frame: false,
      opacity: 0,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      webPreferences: { backgroundThrottling: false }
    });
    host.setIgnoreMouseEvents?.(true);
    host.showInactive?.();
    this.backgroundHost = host;
    return host;
  }

  private detachView(wrapper: BrowserTabView): void {
    const view = wrapper.view;
    if (!view) return;
    if (wrapper.hostedIn === "background") {
      if (this.backgroundHost && !this.backgroundHost.isDestroyed()) {
        try { this.backgroundHost.contentView.removeChildView(view); } catch { /* already detached */ }
      }
    } else if (wrapper.hostedIn === "popout") {
      if (wrapper.popoutWindow && !wrapper.popoutWindow.isDestroyed()) {
        try { wrapper.popoutWindow.contentView.removeChildView(view); } catch { /* already detached */ }
      }
    } else if (!this.window.isDestroyed()) {
      try { this.window.contentView.removeChildView(view); } catch { /* already detached */ }
    }
  }

  /**
   * 零刷新将标签页弹出到独立 1280×800 浏览器窗口（2B 方案）：
   * - 无论工作区模式还是总控模式，扫码/验证码/人工接管都不遮盖主窗口；
   * - 已弹出时仅恢复并聚焦现有窗口；
   * - 关闭或交回 AI 时无损迁回原宿主（主窗口侧边栏或后台离屏宿主）。
   */
  openPopout(tabId: string, options?: { reason?: "handoff" | "manual" }): boolean {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper) return false;
    this.reviveTabIfHibernated(tabId, { navigate: true });
    const view = wrapper.view;
    if (!view || view.webContents.isDestroyed()) return false;

    const reason = options?.reason ?? "manual";
    if (wrapper.hostedIn === "popout" && wrapper.popoutWindow && !wrapper.popoutWindow.isDestroyed()) {
      const win = wrapper.popoutWindow;
      if (win.isMinimized?.()) win.restore?.();
      win.show?.();
      win.focus?.();
      this.layoutPopoutView(tabId, wrapper);
      this.syncPopoutWindow(tabId, wrapper);
      return true;
    }

    const returnTo: "main" | "background" = wrapper.hostedIn === "background" || wrapper.background ? "background" : "main";
    const headerHeight = popoutHeaderHeight(wrapper.state);
    const workArea = (() => {
      try { return screen?.getPrimaryDisplay?.()?.workArea; } catch { return undefined; }
    })();
    const size = computePopoutWindowSize(workArea, headerHeight);

    const win = new BrowserWindow({
      width: size.width,
      height: size.height,
      minWidth: POPOUT_MIN_SIZE.width,
      minHeight: POPOUT_MIN_SIZE.height,
      useContentSize: true,
      title: wrapper.state.title ? `${wrapper.state.title} — PiDesktop 浏览器` : "PiDesktop 浏览器",
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true
      }
    });

    // 暂停窄侧边栏的缩放仿真并还原桌面 UA，使独立窗口以 1:1 原生 1280×800 清晰渲染。
    this.viewport.suspendForBackground(tabId, view.webContents);
    this.detachView(wrapper);
    wrapper.hostedIn = "popout";
    wrapper.popoutWindow = win;
    wrapper.popoutReturnTo = returnTo;
    wrapper.popoutReason = reason;
    win.contentView.addChildView(view);
    view.setVisible(true);

    const chromeContents = win.webContents;
    chromeContents?.setWindowOpenHandler?.(() => ({ action: "deny" }));
    chromeContents?.on?.("did-finish-load", () => {
      if (this.tabs.get(tabId)?.popoutWindow === win) {
        this.syncPopoutWindow(tabId, wrapper);
      }
    });
    chromeContents?.on?.("will-navigate", (event: { preventDefault?: () => void }, url: string) => {
      event?.preventDefault?.();
      if (this.tabs.get(tabId)?.popoutWindow === win) {
        this.handlePopoutChromeAction(tabId, url);
      }
    });
    win.on?.("resize", () => {
      if (this.tabs.get(tabId)?.popoutWindow === win) {
        this.layoutPopoutView(tabId, wrapper);
      }
    });
    // 关闭前先摘离 WebContentsView 并归位原宿主，确保关闭弹窗绝不销毁页面与登录态。
    win.on?.("close", () => {
      this.handlePopoutWindowClosing(tabId, win);
    });
    win.on?.("closed", () => {
      this.handlePopoutWindowClosing(tabId, win);
    });

    void win.loadURL?.(`data:text/html;charset=utf-8,${encodeURIComponent(buildPopoutChromeHtml())}`)?.catch?.(() => undefined);
    this.layoutPopoutView(tabId, wrapper);
    win.show?.();
    win.focus?.();
    this.updateState(tabId, {
      poppedOut: true,
      ...(wrapper.background ? { backgroundOwned: true, background: false } : {})
    });
    return true;
  }

  /**
   * 关闭独立弹窗并零刷新将页面迁回原宿主（主窗口侧边栏或后台离屏宿主）。
   * 传 `onlyIfReason: "handoff"` 时只收回因接管自动弹出的窗口，不打扰用户主动弹出的窗口。
   */
  closePopout(tabId: string, options?: { onlyIfReason?: "handoff" | "manual" }): boolean {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper || wrapper.hostedIn !== "popout") return false;
    if (options?.onlyIfReason && wrapper.popoutReason !== options.onlyIfReason) return false;
    const win = wrapper.popoutWindow;
    this.dockPopoutTab(tabId, wrapper, win);
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch { /* already destroyed */ }
    }
    return true;
  }

  private handlePopoutWindowClosing(tabId: string, win: BrowserWindow): void {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper || wrapper.popoutWindow !== win) return;
    this.dockPopoutTab(tabId, wrapper, win);
  }

  private dockPopoutTab(tabId: string, wrapper: BrowserTabView, win: BrowserWindow | undefined): void {
    const returnTo = wrapper.popoutReturnTo ?? (wrapper.background ? "background" : "main");
    if (win && !win.isDestroyed() && wrapper.view) {
      try { win.contentView.removeChildView(wrapper.view); } catch { /* already detached */ }
    }
    wrapper.popoutWindow = undefined;
    wrapper.popoutReturnTo = undefined;
    wrapper.popoutReason = undefined;
    // 先复位托管位点，再按归位目标挂载（避免 mountViewInMain/Background 再次从已关闭弹窗 detach）。
    wrapper.hostedIn = "main";
    if (!wrapper.view || wrapper.view.webContents.isDestroyed()) {
      this.updateState(tabId, { poppedOut: false });
      return;
    }
    if (returnTo === "background" && wrapper.background) {
      this.mountViewInBackground(tabId, wrapper);
      this.updateState(tabId, { poppedOut: false });
      return;
    }
    if (!this.window.isDestroyed()) {
      this.window.contentView.addChildView(wrapper.view);
      this.viewport.invalidateEmulation(tabId);
    }
    this.updateState(tabId, { poppedOut: false });
    this.layoutTab(tabId);
  }

  private layoutPopoutView(tabId: string, wrapper: BrowserTabView): void {
    const win = wrapper.popoutWindow;
    const view = wrapper.view;
    if (!win || win.isDestroyed() || !view || view.webContents.isDestroyed()) return;
    const headerHeight = popoutHeaderHeight(wrapper.state);
    const contentBounds = typeof win.getContentBounds === "function"
      ? win.getContentBounds()
      : { width: 1280, height: 800 + headerHeight };
    const width = Math.max(1, Math.round(contentBounds.width || 1280));
    const height = Math.max(1, Math.round((contentBounds.height || (800 + headerHeight)) - headerHeight));
    view.setBounds({ x: 0, y: headerHeight, width, height });
    view.setVisible(true);
    if (typeof win.setTitle === "function") {
      const title = wrapper.state.title ? `${wrapper.state.title} — PiDesktop 浏览器` : "PiDesktop 浏览器";
      win.setTitle(title);
    }
  }

  private syncPopoutWindow(tabId: string, wrapper: BrowserTabView): void {
    const win = wrapper.popoutWindow;
    if (!win || win.isDestroyed()) return;
    const contents = win.webContents;
    if (!contents || contents.isDestroyed?.()) return;
    const payload = {
      url: wrapper.state.url,
      title: wrapper.state.title,
      loading: wrapper.state.loading,
      canGoBack: wrapper.state.canGoBack,
      canGoForward: wrapper.state.canGoForward,
      automating: wrapper.state.automating,
      handoff: wrapper.state.handoff,
      returnTo: wrapper.popoutReturnTo ?? (wrapper.background ? "background" : "main")
    };
    contents.executeJavaScript?.(`window.__updatePopout?.(${JSON.stringify(payload)});`, false)?.catch?.(() => undefined);
    this.layoutPopoutView(tabId, wrapper);
  }

  private handlePopoutChromeAction(tabId: string, url: string): void {
    const action = parsePopoutActionUrl(url);
    if (!action) return;
    switch (action.kind) {
      case "dock":
        this.closePopout(tabId);
        break;
      case "resume":
      case "takeover":
      case "cancel":
        this.onPopoutAutomationAction?.(tabId, action.kind);
        break;
      case "back":
        this.tryCommand(tabId, (contents) => { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); });
        break;
      case "forward":
        this.tryCommand(tabId, (contents) => { if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); });
        break;
      case "reload":
        this.tryCommand(tabId, (contents) => contents.reload());
        break;
      case "stop":
        this.tryCommand(tabId, (contents) => contents.stop());
        break;
      case "open-external": {
        const currentUrl = this.tabs.get(tabId)?.state.url;
        if (currentUrl) void shell.openExternal(normalizeBrowserUrl(currentUrl)).catch(() => undefined);
        break;
      }
      case "navigate":
        void this.navigateTab(tabId, action.url).catch(() => undefined);
        break;
    }
  }

  private mountViewInBackground(tabId: string, wrapper: BrowserTabView): void {
    const view = wrapper.view;
    if (!view) return;
    this.emitAiCursor(tabId, { kind: "hide", immediate: true });
    this.viewport.suspendForBackground(tabId, view.webContents);
    if (wrapper.hostedIn !== "background") {
      this.detachView(wrapper);
      this.ensureBackgroundHost().contentView.addChildView(view);
      wrapper.hostedIn = "background";
    }
    view.setBounds(BACKGROUND_VIEWPORT_BOUNDS);
    view.setVisible(true);
    this.updateState(tabId, { backgroundOwned: true, background: true });
  }

  private releaseBackgroundHostIfIdle(): void {
    if (!this.backgroundHost) return;
    // 仍有后台归属标签（含暂时切到前台围观的）时保留宿主供无损放回；全部关闭后立即释放离屏合成窗口。
    for (const tab of this.tabs.values()) {
      if (tab.view && (tab.hostedIn === "background" || tab.background)) return;
    }
    if (!this.backgroundHost.isDestroyed()) {
      try { this.backgroundHost.destroy(); } catch { /* already destroyed */ }
    }
    this.backgroundHost = undefined;
  }

  private mountViewInMain(tabId: string, wrapper: BrowserTabView): void {
    const view = wrapper.view;
    if (!view || this.window.isDestroyed()) return;
    if (wrapper.hostedIn !== "main") {
      this.detachView(wrapper);
      this.window.contentView.addChildView(view);
      wrapper.hostedIn = "main";
      this.viewport.invalidateEmulation(tabId);
    }
    this.updateState(tabId, { ...(wrapper.background ? { backgroundOwned: true, background: false } : {}) });
  }

  /**
   * 解除某个标签页的后台自动化归属（例如后台任务已结束但用户正在前台围观该页面）：
   * 保留页面不打断查看，去掉「后台助手浏览器」标记使其成为普通可关闭标签，并在空闲时释放离屏宿主窗口。
   */
  clearBackgroundOwnership(tabId: string): void {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper || !wrapper.background) return;
    wrapper.background = false;
    if (wrapper.hostedIn === "popout") {
      wrapper.popoutReturnTo = "main";
      this.syncPopoutWindow(tabId, wrapper);
    } else if (wrapper.hostedIn === "background" && wrapper.view) {
      this.detachView(wrapper);
      wrapper.hostedIn = "main";
    }
    this.updateState(tabId, { backgroundOwned: false, background: false });
    this.releaseBackgroundHostIfIdle();
  }

  /**
   * 记下一条未知标签的矩形（见 `pendingBounds` 的注释）。上限是防脏 id 把 map 撑大；
   * 正常渲染端的标签数是个位数，撑到上限只会退化成「丢掉最旧的暂存值」。
   */
  private rememberPendingBounds(tabId: string, bounds: BrowserPreviewBounds): void {
    if (this.pendingBounds.size >= PENDING_BOUNDS_LIMIT && !this.pendingBounds.has(tabId)) {
      const oldest = this.pendingBounds.keys().next();
      if (!oldest.done) this.pendingBounds.delete(oldest.value);
    }
    this.pendingBounds.set(tabId, normalizedBounds(bounds));
  }

  private getOrCreate(tabId: string): BrowserTabView {
    let tab = this.tabs.get(tabId);
    if (tab) return tab;
    tab = this.createTab(tabId);
    return tab;
  }

  private createTab(tabId: string, options?: { background?: boolean }): BrowserTabView {
    const background = options?.background === true;
    // 默认**不可见**（前台标签的上屏判据是 `visible && bounds`）；后台无感标签则挂在
    // 隐藏后台宿主窗口内，独立 1280×800 视口并行渲染与 CDP 截图，不触碰主窗口画面。
    const wrapper: BrowserTabView = {
      visible: false,
      ...(background ? { background: true } : {}),
      hostedIn: background ? "background" : "main",
      state: {
        ...emptyBrowserState(),
        ...(background ? { backgroundOwned: true, background: true } : {})
      },
      lastActiveAt: Date.now()
    };
    this.tabs.set(tabId, wrapper);
    this.createViewFor(tabId, wrapper);
    return wrapper;
  }

  /**
   * 建（或重建）native 视图与全部事件接线。休眠标签被激活时走同一条路——视图与监听器
   * 必须一起重建，否则事件会挂在已销毁的 webContents 上。
   */
  private createViewFor(tabId: string, wrapper: BrowserTabView): void {
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        ...(wrapper.background ? { backgroundThrottling: false } : {}),
        partition: "persist:pidesktop-browser",
        // 手动元素选择桥：hover 高亮 + 点击捕获，结果经 ipc-message 回传。
        preload: join(__dirname, "../preload/browser-pick.cjs")
      }
    });
    view.setBackgroundColor("#ffffff");
    if (wrapper.hostedIn === "background") {
      this.ensureBackgroundHost().contentView.addChildView(view);
      view.setBounds(BACKGROUND_VIEWPORT_BOUNDS);
      view.setVisible(true);
    } else {
      this.window.contentView.addChildView(view);
    }

    wrapper.view = view;
    wrapper.hibernated = false;
    wrapper.seeded = true;

    const contents = view.webContents;
    this.viewport.onViewCreated(tabId, contents);
    if (wrapper.hostedIn === "background") {
      this.viewport.suspendForBackground(tabId, contents);
    }
    // 预置一个空文档（2026-09-16）：全新的 renderer 没有任何文档时，CDP 的
    // 文档类命令（Page.enable / Runtime.enable / Runtime.evaluate / DOM.enable /
    // DOM.getDocument / Accessibility.enable）**永不回包**（真 Electron 探针实测），
    // 于是「自动化刚建的标签页上的第一个操作」会挂到看门狗（真实事故：
    // browser_navigate 110 秒超时、面板一直显示空白页）。about:blank 会立刻建出
    // 文档，整个 CDP 面恢复正常（探针：seed 后上述命令全部毫秒级）。
    //
    // seeded 标记让这次内部准备不进 state：否则面板会把「初始空白」当成真实地址，
    // 这正是旧版地址栏伪造 http://localhost:3000 的同类错误。承诺存在 wrapper 上，
    // 供 navigateTab 在发真实导航前等它落定（避免两次导航互相抢占）。
    //
    // 等待口径是「隔离结束」而不是「loadURL resolve」：后者在 did-finish-load 时
    // 就返回，did-stop-loading 可能稍后才到——那一条晚到的事件会在真实导航开始后
    // 被当成真实事件，把加载中指示器提前抹掉。
    wrapper.seed = this.seedBlankDocument(contents);
    contents.on("dom-ready", () => {
      if (!contents.isDestroyed()) contents.send("browser-preview:selection-automation", Boolean(this.tabs.get(tabId)?.state.automating));
      // Electron 43 跨文档导航后会重置渲染器侧设备仿真，在 dom-ready 时重套保证不丢。
      const current = this.tabs.get(tabId);
      if (current && current.hostedIn === "main" && !this.isSeedPhase(tabId)) {
        this.viewport.invalidateEmulation(tabId);
        this.layoutTab(tabId);
      }
    });
    contents.on("ipc-message", (_event, channel, payload) => {
      if (channel !== "browser-preview:pick-result" && channel !== "browser-preview:selection-result") return;
      // CDP 合成输入也被 Chromium 标记为 trusted，仍由主进程作最终抑制。
      const blocked = Boolean(this.tabs.get(tabId)?.state.automating) || this.isRecentAutomationPick(tabId);
      if (channel === "browser-preview:selection-result") {
        const selection = parseBrowserTextSelection(payload, contents.getURL() || "");
        if (!selection) return;
        if (blocked) {
          contents.send("browser-preview:selection-reply", { requestId: selection.requestId, ok: false, error: "浏览器正在自动操作，请稍后重试" });
        } else {
          this.onTextSelection?.({ tabId, ...selection });
        }
        return;
      }
      if (blocked) return;
      const message = parseElementPickMessage(payload, contents.getURL() || "");
      if (message) this.onPickResult?.({ tabId, ...message });
    });
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    if (!this.downloadGuardSessions.has(contents.session)) {
      this.downloadGuardSessions.add(contents.session);
      contents.session.on("will-download", this.onWillDownload);
    }
    contents.setWindowOpenHandler(({ url }) => {
      void this.navigateTab(tabId, url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      try {
        normalizeBrowserUrl(url);
      } catch {
        event.preventDefault();
      }
    });
    contents.on("did-start-loading", () => { if (this.isSeedPhase(tabId)) return; this.updateState(tabId, { loading: true, error: undefined }); });
    contents.on("did-stop-loading", () => {
      if (this.isSeedPhase(tabId)) return;
      this.refreshState(tabId, { loading: false });
      this.scheduleOverflowMeasure(tabId, 250);
    });
    contents.on("did-navigate", (_event, url) => {
      if (this.isSeedPhase(tabId)) return;
      const current = this.tabs.get(tabId);
      if (current) current.lastCrashReason = undefined;
      this.viewport.resetMeasurement(tabId);
      this.viewport.invalidateEmulation(tabId);
      this.layoutTab(tabId);
      this.refreshState(tabId, { url, error: undefined });
    });
    contents.on("did-navigate-in-page", (_event, url) => {
      if (this.isSeedPhase(tabId)) return;
      this.viewport.resetMeasurement(tabId);
      this.layoutTab(tabId);
      this.refreshState(tabId, { url, error: undefined });
      this.scheduleOverflowMeasure(tabId, 250);
    });
    contents.on("page-title-updated", (event, title) => {
      event.preventDefault();
      if (this.isSeedPhase(tabId)) return;
      this.updateState(tabId, { title });
    });
    contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      this.refreshState(tabId, { loading: false, url: validatedURL, error: errorDescription });
    });
    contents.on("render-process-gone", (_event, details) => {
      const current = this.tabs.get(tabId);
      if (current) current.lastCrashReason = details.reason;
      this.updateState(tabId, { loading: false, error: `页面渲染进程已停止：${details.reason}` });
    });
    this.layoutTab(tabId);
  }

  /**
   * 预置空白文档并等到它彻底静下来（loadURL 落定 + 不再 loading）。
   * 失败/超时都不抛：预置只是为了让 CDP 的文档类命令能回包，目标导航不能被它拖住。
   */
  private async seedBlankDocument(contents: Electron.WebContents): Promise<void> {
    try {
      await contents.loadURL("about:blank");
    } catch {
      // 极罕发：即使本次 loadURL 失败，renderer 通常也已拿到文档；直接交给调用方继续。
      return;
    }
    const deadline = Date.now() + SEED_SETTLE_TIMEOUT_MS;
    while (!contents.isDestroyed() && contents.isLoading() && Date.now() < deadline) {
      await sleep(SEED_POLL_MS);
    }
  }

  /**
   * 该标签页是否仍处于「只有预置空白文档」的阶段（见 BrowserTabView.seeded）。
   * 只抑制空白页自身的加载事件；navigateTab 一开始就把 seeded 置 false，因此真实
   * 导航（包括用户在地址栏里输入触发的）事件一律不受影响。
   */
  private isSeedPhase(tabId: string): boolean {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper) return false;
    const contents = wrapper.view?.webContents;
    if (!contents || contents.isDestroyed()) return false;
    return isSeedPhase(wrapper.seeded, contents.getURL());
  }

  /** 反查某个 WebContents 属于哪个标签页（下载事件按标签页定策略）。 */
  private tabIdFor(contents: Electron.WebContents): string | undefined {
    for (const [tabId, tab] of this.tabs) {
      if (tab.view?.webContents === contents) return tabId;
    }
    return undefined;
  }

  /**
   * 下载守卫：按 session 只注册一次，按标签页决定策略。
   *
   * 实测结论（Electron 43，探针脚本见 docs/迭代记录/2026-09.md 的 2026-09-13 A3 条目）：
   * - `event.preventDefault()` 会让 `item.setSavePath()` **完全失效**（done 事件
   *   直接是 cancelled、不产生任何文件）——取消只能取消，保存只能保存；
   * - 不 preventDefault + setSavePath → done: completed，目录不存在时 Electron
   *   会递归自建；
   * - 第三个参数 webContents 非空且能定位到具体标签页，`item.getFilename()` 拿到的
   *   是 Chromium 反穿越后的名字（`../../../evil.csv` → `_.._.._evil.csv`）。
   */
  private handleDownload(event: Electron.Event, item: Electron.DownloadItem, webContents: Electron.WebContents): void {
    const tabId = webContents && !webContents.isDestroyed() ? this.tabIdFor(webContents) : undefined;
    const filename = item.getFilename();
    const url = item.getURL();
    const policy = tabId ? this.downloadPolicy?.(tabId) : undefined;
    // 预览页（用户自己浏览的标签）默认安全姿态：一个字节都不落盘；但自动化
    // 标签页上的取消必须回执，否则模型会把「点击成功」当成「文件已导出」。
    if (!tabId || !policy || policy === "cancel") {
      item.cancel();
      this.onDownload?.({ tabId: tabId ?? "", filename, url, status: "cancelled" });
      return;
    }
    const planned = (this.downloadCounts.get(tabId) ?? 0) + 1;
    this.downloadCounts.set(tabId, planned);
    if (planned > MAX_TAB_DOWNLOADS) {
      item.cancel();
      // 人工下载同样受每轮额度约束（防恶意页面弹满卡片）：超限直接取消并显式提示，
      // 否则用户看到的是「点了下载没反应」。
      if (policy.ask === true) this.pushNotice(tabId, `本轮下载已达上限（${MAX_TAB_DOWNLOADS} 个），已取消：${sanitizeDownloadName(filename)}`, "error");
      else this.onDownload?.({ tabId, filename, url, status: "cancelled", reason: "limit", limitReached: true });
      return;
    }
    if (policy.ask === true) {
      this.beginManualDownload(tabId, item, filename, url, policy.dir);
      return;
    }
    let safeName = "";
    let filePath = "";
    let pathKey = "";
    try {
      mkdirSync(policy.dir, { recursive: true });
      safeName = uniqueDownloadName(policy.dir, sanitizeDownloadName(filename), (candidate) =>
        existsSync(candidate) || this.activeDownloadPaths.has(candidate.toLowerCase())
      );
      filePath = join(policy.dir, safeName);
      pathKey = filePath.toLowerCase();
      this.activeDownloadPaths.add(pathKey);
      item.setSavePath(filePath);
    } catch {
      if (pathKey) this.activeDownloadPaths.delete(pathKey);
      item.cancel();
      this.onDownload?.({ tabId, filename: safeName || sanitizeDownloadName(filename), url, status: "failed", reason: "prepare-failed" });
      return;
    }
    // 先把「已定向落盘、终态未到」报出去：done 事件要等字节收完（实测 100ms~秒级），
    // 自动化操作会为它多等一拍，从而在回执里给出文件名与大小。
    this.onDownload?.({ tabId, filename: safeName, url, status: "started", filePath, directory: policy.dir });
    const downloadId = `${filePath}#${Date.now()}#${Math.random().toString(36).slice(2, 8)}`;
    const running = this.downloadStarts.get(tabId) ?? new Set<string>();
    running.add(downloadId);
    this.downloadStarts.set(tabId, running);
    item.on("done", (_event, state) => {
      this.activeDownloadPaths.delete(pathKey);
      const pending = this.downloadStarts.get(tabId);
      pending?.delete(downloadId);
      if (pending && pending.size === 0) this.downloadStarts.delete(tabId);
      const completed = state === "completed";
      this.onDownload?.({
        tabId,
        filename: safeName,
        url,
        status: completed ? "saved" : "failed",
        ...(completed ? { bytes: item.getReceivedBytes() } : {}),
        filePath,
        directory: policy.dir
      });
    });
  }

  /**
   * 人工下载：先在 `will-download` 里**同步**把路径定死，再弹决策卡片。
   *
   * 为什么不能「先挂起、等用户选完再定路径」（真机探针 p8b/p8c 实测，Electron 43）：
   * 不在 `will-download` 里 `setSavePath` 的下载**永不 finish**（字节全到、文件停在
   * `<downloads>/<uuid>.tmp`、state 一直 progressing）；下载启动后再改路径也不生效
   * （getSavePath() 返回新值，实际仍落在旧路径）。所以口径是：先按默认目录落盘，
   * 「另存为」= 事后搬移，「取消」= 中断/删文件。
   */
  private beginManualDownload(tabId: string, item: Electron.DownloadItem, filename: string, url: string, dir: string): void {
    let safeName = "";
    let filePath = "";
    try {
      mkdirSync(dir, { recursive: true });
      safeName = uniqueDownloadName(dir, sanitizeDownloadName(filename));
      filePath = join(dir, safeName);
      item.setSavePath(filePath);
    } catch {
      item.cancel();
      this.pushNotice(tabId, `无法保存到 ${dir}（目录不可写），已取消本次下载`, "error");
      return;
    }
    const id = `manual-${++this.manualDownloadSeq}-${Date.now().toString(36)}`;
    const record: PendingManualDownload = {
      id,
      tabId,
      item,
      filename: safeName,
      url,
      source: downloadSourceHost(url),
      directory: dir,
      filePath,
      downloaded: false,
      deadlineAt: Date.now() + MANUAL_DOWNLOAD_TIMEOUT_MS,
      timer: setTimeout(() => this.finishManualDownload(id, `已自动保存到 ${dir}`), MANUAL_DOWNLOAD_TIMEOUT_MS)
    };
    // 定时器不该拖住进程退出（应用退出时记录随窗口一起消失）。
    record.timer.unref?.();
    this.pendingManual.set(id, record);
    item.on("done", (_event, state) => { void this.completeManualDownload(id, state); });
    this.pushPendingDownloads(tabId);
  }

  /** 下载终态：更新「已下载完成」标记，或执行已排队的「另存为」搬移。 */
  private async completeManualDownload(id: string, state: string): Promise<void> {
    const record = this.pendingManual.get(id);
    // 记录已被清理（用户已选保存/取消、或标签页已关）：落位已定，无事可做。
    if (!record) return;
    if (state !== "completed") {
      this.clearPendingDownload(id);
      this.pushPendingDownloads(record.tabId, { text: `下载中断：${record.filename}`, tone: "error", at: Date.now() });
      return;
    }
    record.downloaded = true;
    if (!record.relocateTo) {
      // 仍在等用户决策：只让卡片从「正在下载」变成「已下载完成」。
      this.pushPendingDownloads(record.tabId);
      return;
    }
    const target = record.relocateTo;
    this.clearPendingDownload(id);
    const result = await moveDownloadedFile(record.filePath, target);
    this.pushPendingDownloads(record.tabId, result === "failed"
      ? { text: `另存为失败：${record.filename} 仍保留在 ${record.directory}`, tone: "error", at: Date.now() }
      : { text: `已另存为 ${target}`, tone: "info", at: Date.now() });
  }

  /** 用户/超时对某次人工下载作出决定后的收尾（清记录 + 清定时器 + 提示）。 */
  private finishManualDownload(id: string, text?: string, tone: "info" | "error" = "info"): void {
    const record = this.pendingManual.get(id);
    if (!record) return;
    this.clearPendingDownload(id);
    if (text) this.pushPendingDownloads(record.tabId, { text, tone, at: Date.now() });
  }

  private clearPendingDownload(id: string): void {
    const record = this.pendingManual.get(id);
    if (!record) return;
    clearTimeout(record.timer);
    this.pendingManual.delete(id);
  }

  /** 把某标签页当前的待决策下载列表与可选提示推给渲染端。 */
  private pushPendingDownloads(tabId: string, notice?: BrowserDownloadNotice): void {
    const pending = [...this.pendingManual.values()].filter((record) => record.tabId === tabId);
    this.updateState(tabId, {
      pendingDownloads: pending.length > 0 ? pending.map(pendingDownloadView) : undefined,
      ...(notice ? { downloadNotice: notice } : {})
    });
  }

  /** 一次性下载提示（目录不可写/超限/另存为结果…）。 */
  private pushNotice(tabId: string, text: string, tone: "info" | "error"): void {
    this.updateState(tabId, { downloadNotice: { text, tone, at: Date.now() } });
  }

  /** 决策卡片上的三个动作。 */
  private async decideManualDownload(id: string, action: "save" | "save-as" | "cancel"): Promise<void> {
    const record = this.pendingManual.get(id);
    if (!record) return;
    if (action === "cancel") {
      this.clearPendingDownload(id);
      try {
        if (!record.downloaded) record.item.cancel();
      } catch {
        // 已是终态：忽略
      }
      try {
        rmSync(record.filePath, { force: true });
      } catch {
        // 文件仍被占用：交给系统清理，不报给用户一个做不到的承诺
      }
      this.pushPendingDownloads(record.tabId, { text: `已取消下载：${record.filename}`, tone: "info", at: Date.now() });
      return;
    }
    if (action === "save") {
      this.finishManualDownload(id, record.downloaded ? `已保存到 ${record.directory}` : `正在保存到 ${record.directory}`);
      return;
    }
    // save-as：系统保存窗口（可改目录与文件名）。用户取消则卡片保持不变。
    const chosen = await this.manualDownloads?.chooseSavePath(record.filePath);
    if (!chosen) return;
    const current = this.pendingManual.get(id);
    if (!current) return;
    if (current.downloaded) {
      this.clearPendingDownload(id);
      const result = await moveDownloadedFile(current.filePath, chosen);
      this.pushPendingDownloads(current.tabId, result === "failed"
        ? { text: `另存为失败：${current.filename} 仍保留在 ${current.directory}`, tone: "error", at: Date.now() }
        : { text: `已另存为 ${chosen}`, tone: "info", at: Date.now() });
      return;
    }
    // 还在下载：记下目标，done 到达后再搬（路径必须在 will-download 里定死，
    // 这里改不了正在进行的下载目标）。
    current.relocateTo = chosen;
    this.pushPendingDownloads(current.tabId);
  }

  /**
   * 等到该标签页上没有「已落盘但终态未到」的下载（自动化操作返回前调用）。
   * 普通点击不触发下载 → 立即返回；导出类点击最多等一个下载完成的时间，
   * 换来回执里的文件名与大小。
   */
  async awaitDownloadsSettled(tabId: string): Promise<void> {
    const deadline = Date.now() + DOWNLOAD_SETTLE_TIMEOUT_MS;
    while ((this.downloadStarts.get(tabId)?.size ?? 0) > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, DOWNLOAD_SETTLE_POLL_MS));
    }
  }

  private async navigateTab(tabId: string, input: string): Promise<void> {
    // 新页面 = 新的下载额度（上限防的是单个恶意页面，不是整轮会话）。
    this.downloadCounts.delete(tabId);
    const url = normalizeBrowserUrl(input);
    const wrapper = this.getOrCreate(tabId);
    // 先等预置空白文档落定（通常 <100ms）——两次 loadURL 在同一标签上互相抢占会让
    // 本次导航被 abort，而回执仍会报出上一个地址（端到端探针实测：首次导航的回执
    // 曾报 about:blank）。等失败也照旧往下走，目标导航不因内部准备而失败。
    await this.ensurePageReady(tabId);
    // 真实导航开始：预置空白阶段结束，文档事件自此正常写进 state。
    wrapper.seeded = false;
    wrapper.lastCrashReason = undefined;
    // 新页面内容未知：先清掉旧溢出量测并同步 UA，等 did-stop-loading 后按需重测。
    this.viewport.resetMeasurement(tabId);
    this.viewport.invalidateEmulation(tabId);
    if (wrapper.hostedIn === "main") {
      this.viewport.syncUserAgentFor(tabId, wrapper.view?.webContents);
    }
    this.updateState(tabId, { attached: true, url, title: "", loading: true, error: undefined, contentWidth: undefined, contentHeight: undefined });
    // 从「新标签页」进入真实页面：把此前保持隐藏的 native 视图上屏。
    this.layoutTab(tabId);
    // 导航本身可能永不 settle（服务器不结束响应），也可能被上一次导航 abort 掉：
    // 都不该把「浏览器操作超时」或假 ERR_ABORTED 报给模型（见 browser-navigate.ts）。
    const contents = wrapper.view?.webContents;
    if (!contents || contents.isDestroyed()) throw new Error("该标签页当前不可用（已休眠或已关闭）");
    let timedOut = false;
    let error: string | undefined;
    try {
      await withNavigationBudget(contents.loadURL(url), () => { timedOut = true; });
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.message : "网页加载失败";
    }
    // 单一判定口径：只看 loadURL 的结果 + 标签此刻的真实 URL/加载态。
    const outcome = resolveNavigateOutcome({
      timedOut,
      error,
      targetUrl: url,
      currentUrl: contents.isDestroyed() ? "" : contents.getURL(),
      loading: !contents.isDestroyed() && contents.isLoading()
    });
    if (outcome === "failed") {
      const detail = error ?? "网页加载失败";
      const reportedError = wrapper.lastCrashReason
        ? `页面渲染进程已停止（${wrapper.lastCrashReason}）：${detail}`
        : detail;
      this.refreshState(tabId, { loading: false, url, error: reportedError });
      return;
    }
    // done / still-loading 都以真实状态收尾（still-loading 时 loading 保持 true，
    // 工具栏显示可点的「停止加载」按钮，用户能看到它真的还在加载）。
    this.refreshState(tabId, { loading: outcome === "still-loading" });
    // 超时放行时把 loadURL 的承诺留在后台：它稍后 settle（导航完成/被停）时
    // 只是没人听结果，绝不能泄成 unhandled rejection。
  }

  /** 调度防抖的真实水平溢出探测（仅在前台桌面/自适应适应窗口模式下触发）。 */
  private scheduleOverflowMeasure(tabId: string, delayMs: number): void {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper || wrapper.hostedIn !== "main" || !this.hasNavigated(wrapper)) return;
    this.viewport.scheduleOverflowMeasure(
      tabId,
      delayMs,
      () => {
        const current = this.tabs.get(tabId);
        if (!current || current.hostedIn !== "main" || !this.hasNavigated(current)) return undefined;
        return current.view?.webContents;
      },
      () => {
        this.layoutTab(tabId);
      }
    );
  }

  private disposeTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      this.publish(emptyBrowserState(), tabId);
      return;
    }
    this.viewport.disposeTab(tabId);
    this.tabs.delete(tabId);
    this.downloadCounts.delete(tabId);
    this.downloadStarts.delete(tabId);
    this.automationEndedAt.delete(tabId);
    this.activeAiCursorAt.delete(tabId);
    // 该标签页上待决策的人工下载：记录随标签页一起消失。已下载完的文件保留
    // （用户没点取消 = 不丢文件），仍在下的取消并清掉半成品。
    for (const [id, record] of [...this.pendingManual]) {
      if (record.tabId !== tabId) continue;
      this.clearPendingDownload(id);
      if (record.downloaded) continue;
      try {
        record.item.cancel();
      } catch {
        // 已终态：忽略
      }
      try {
        rmSync(record.filePath, { force: true });
      } catch {
        // 文件仍被占用：交给系统清理
      }
    }
    // 休眠标签没有视图（webContents 早已关闭），只清记录。
    const popoutWin = tab.popoutWindow;
    tab.popoutWindow = undefined;
    tab.popoutReturnTo = undefined;
    tab.popoutReason = undefined;
    const view = tab.view;
    if (view) {
      view.setVisible(false);
      if (popoutWin && !popoutWin.isDestroyed()) {
        try { popoutWin.contentView.removeChildView(view); } catch { /* already detached */ }
      } else {
        this.detachView(tab);
      }
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    if (popoutWin && !popoutWin.isDestroyed()) {
      try { popoutWin.destroy(); } catch { /* already destroyed */ }
    }
    this.releaseBackgroundHostIfIdle();
    this.publish(emptyBrowserState(), tabId);
    this.onTabLifecycle?.({ action: "closed", tabId });
  }

  /**
   * 休眠一个标签（T12a，见 tab-hibernation.ts 的动机与取舍）：拆掉 native 视图并关闭
   * webContents（渲染进程随之回收），**保留标签记录与地址**；下次激活时由
   * `reviveTabIfHibernated` 重建视图并重新加载该地址。
   *
   * 调用方（browser-automation 的闲置清扫）已经筛过「不是当前显示、没被 AI 绑定、
   * 满足空闲阈值」；这里再守三条不可休眠的硬约束：正在渲染、没有可恢复地址、
   * 该标签上还有待决策的人工下载（关掉 webContents 会把下载一起带走）。
   */
  hibernateTab(tabId: string): boolean {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper || wrapper.hibernated || !wrapper.view) return false;
    if (wrapper.hostedIn === "background") return false;
    if (wrapper.hostedIn === "popout") return false;
    if (wrapper.visible && wrapper.bounds) return false;
    const url = wrapper.state.url;
    if (!url || url === "about:blank") return false;
    for (const record of this.pendingManual.values()) {
      if (record.tabId === tabId) return false;
    }
    this.viewport.suspendForBackground(tabId, wrapper.view.webContents);
    const { view } = wrapper;
    view.setVisible(false);
    this.detachView(wrapper);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    wrapper.view = undefined;
    wrapper.hibernated = true;
    // 休眠 = 不再有人声明它可见：不复位这个标志，复活时 `createViewFor` 末尾的
    // layoutTab 会把视图直接点亮，而渲染端根本没说过「我在看它」（同族缺陷，
    // 见 createTab 的注释）。
    wrapper.visible = false;
    wrapper.seed = undefined;
    // 恢复时渲染端会重新下发 bounds（休眠期间布局可能已变）。
    wrapper.bounds = undefined;
    this.publish({ ...wrapper.state, attached: false, loading: false, automating: undefined }, tabId);
    return true;
  }

  /** 该标签是否已休眠（诊断/测试用）。 */
  isHibernated(tabId: string): boolean {
    return this.tabs.get(tabId)?.hibernated === true;
  }

  /** 供休眠策略使用的标签快照（`inUse` 由调用方按 AI 绑定情况补齐）。 */
  tabHibernationCandidates(now = Date.now()): Array<{ tabId: string; automation: boolean; hibernated: boolean; rendered: boolean; restorable: boolean; idleMs: number }> {
    return [...this.tabs].map(([tabId, wrapper]) => ({
      tabId,
      automation: tabId.startsWith("pi-browser-"),
      hibernated: wrapper.hibernated === true,
      rendered: this.isTabRendered(tabId),
      restorable: Boolean(wrapper.state.url) && wrapper.state.url !== "about:blank",
      idleMs: Math.max(0, now - wrapper.lastActiveAt)
    }));
  }

  /** 打活动时间戳（任何针对该标签的命令都算活动）。 */
  private touchTab(tabId: string): void {
    const wrapper = this.tabs.get(tabId);
    if (wrapper) wrapper.lastActiveAt = Date.now();
  }

  /**
   * 休眠标签被重新激活时重建视图并回到原地址。返回是否真的重建了。
   * 视图 + 事件接线必须一起重建（`createViewFor`），否则事件会挂在已销毁的
   * webContents 上；预置空白文档也一并重做，保证 CDP 文档类命令能吃上（见 createTab）。
   */
  private reviveTabIfHibernated(tabId: string, options: { navigate: boolean }): boolean {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper?.hibernated) return false;
    const url = wrapper.state.url;
    wrapper.hibernated = false;
    this.createViewFor(tabId, wrapper);
    if (url && url !== "about:blank") {
      if (options.navigate) void this.navigateTab(tabId, url).catch(() => undefined);
      else wrapper.restoreUrl = url;
    }
    return true;
  }

  private tryCommand(tabId: string, fn: (contents: Electron.WebContents) => void): void {
    const wrapper = this.tabs.get(tabId);
    const contents = wrapper?.view?.webContents;
    if (contents && !contents.isDestroyed()) fn(contents);
  }

  /**
   * 标签页是否已有真实页面地址（至少开始过一次导航）。
   *
   * 未导航的新标签页在 native 视图里只有预置的 about:blank（白底）：把它上屏会
   * 盖住渲染端的「新标签页」占位与主题底色，打开书签下拉菜单让位 360px 时更是
   * 整片下半屏白色空白（用户实测报告，见 2026-12-17 迭代记录）。所以无地址的
   * 标签页只建视图不出图，导航开始时由 navigateTab 调 layoutTab 上屏。
   */
  private hasNavigated(wrapper: BrowserTabView): boolean {
    return wrapper.state.url !== "";
  }

  private layoutTab(tabId: string): boolean {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper?.view) return false; // 休眠标签没有视图可布局
    if (wrapper.hostedIn === "background") {
      wrapper.view.setBounds(BACKGROUND_VIEWPORT_BOUNDS);
      wrapper.view.setVisible(true);
      return false;
    }
    if (wrapper.hostedIn === "popout") {
      this.layoutPopoutView(tabId, wrapper);
      return false;
    }
    let uaApplied = false;
    if (wrapper.bounds) {
      const applied = this.viewport.applyForeground(tabId, wrapper.view, wrapper.bounds, wrapper.state.viewport);
      uaApplied = applied.uaAppliedChange;
      if (applied.stateChanged) {
        this.updateState(tabId, { viewport: applied.state });
      }
    }
    wrapper.view.setVisible(wrapper.visible && Boolean(wrapper.bounds) && this.hasNavigated(wrapper));
    return uaApplied;
  }

  private refreshState(tabId: string, update: Partial<BrowserPreviewState> = {}): void {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper) return;
    const contents = wrapper.view?.webContents;
    this.updateState(tabId, {
      attached: Boolean(contents && !contents.isDestroyed()),
      url: contents?.getURL() || wrapper.state.url,
      title: contents?.getTitle() || wrapper.state.title,
      canGoBack: contents?.navigationHistory.canGoBack() ?? false,
      canGoForward: contents?.navigationHistory.canGoForward() ?? false,
      ...update
    });
  }

  private updateState(tabId: string, update: Partial<BrowserPreviewState>): void {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper) return;
    wrapper.state = { ...wrapper.state, ...update };
    if (wrapper.hostedIn === "popout") {
      this.syncPopoutWindow(tabId, wrapper);
    }
    this.publish(wrapper.state, tabId);
  }

  /**
   * 只改状态、不推送（tab-meta 读路径专用）：元信息镜像本身不是状态变化，
   * 没必要惊醒渲染端；下一次真实推送自然带上它。
   */
  private updateStateQuietly(tabId: string, update: Partial<BrowserPreviewState>): void {
    const wrapper = this.tabs.get(tabId);
    if (!wrapper) return;
    wrapper.state = { ...wrapper.state, ...update };
  }
}