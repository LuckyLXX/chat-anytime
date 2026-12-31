// Native Windows computer-use capability cluster (utility process).
//
// Powered by the zero-dependency C# .NET Framework 4.8 `desktop-helper.exe`:
// - UIA CacheRequest fast semantic tree + `showDiff` live event subscription + 14 Pattern actions
// - Windows Graphics Capture (WGC) GPU background screenshots (+ PrintWindow fallback)
// - Windows built-in WinRT `Windows.Media.Ocr` offline Chinese+English OCR + Set-of-Mark badges
// - Four-level disruption model (L4 background Pattern/PostMessage -> L3 Show -> L2 Activate -> L1 SendInput)
// - Raw Input human-first yielding (Input Gap) + 30s external window activity monitor + Held Input cleanup
// - Unified 0..999 normalized coordinates + WINDOW_CHANGED safety guard
//
// 5 compact, high-semantic tools (prefix-cache friendly, session-gated):
//   computer_apps / computer_observe / computer_act / computer_window / computer_wait

import { defineTool, type InlineExtension, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ComputerAppSubject } from "../shared/protocol.js";
import { isPersistableComputerAppId, normalizeComputerAppId, sanitizeIconDataUrl } from "./computer-app-grants.js";
import { ComputerCodeRunner } from "./computer-code-runner.js";
import { locateVisualTargetCascade, type ComputerGroundingDeps } from "./computer-grounding.js";
import type { ComputerAppTargetSpec } from "./permissions.js";
import {
  callDesktopHelper,
  disposeComputerWorkers,
  locateDesktopHelperExe,
  releaseComputerInputs,
  restoreComputerForeground,
  type DesktopHelperCaller,
  type DesktopHelperOutcome
} from "./computer-worker.js";

export { ComputerCodeRunner, disposeComputerWorkers, locateDesktopHelperExe, releaseComputerInputs, restoreComputerForeground };

const REQUEST_IMAGE_B64_LIMIT_BYTES = 1.5 * 1024 * 1024;
const DISABLED_TEXT = "电脑控制已在设置中停用（settings.computer.enabled），请在设置中开启后再试。";

export interface ComputerOverlaySignal {
  kind: "show" | "hide";
  text?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  point?: { x: number; y: number };
  mode?: "background" | "system";
}

export interface ComputerWindowActivitySignal {
  hwnd: number;
  title?: string;
  appName?: string;
  mode: "background" | "system";
  actionLabel?: string;
  point?: [number, number];
}

export interface ComputerToolDeps {
  /** Session workspace (used for best-effort screenshot persistence). */
  workspace: () => string | undefined;
  /** Master switch, read live per call (settings.computer?.enabled !== false). */
  enabled: () => boolean;
  /** Locate the native `desktop-helper.exe` binary. */
  locateHelperExe?: () => string | undefined;
  /** Persist a captured screenshot to the workspace's default dir; returns a relative path. */
  saveScreenshot?: (data: string, mimeType: "image/png" | "image/jpeg") => Promise<string>;
  /** Notify main-process co-driving overlay (window border + click ripple + status pill). */
  notify?: (signal: ComputerOverlaySignal) => void;
  /** Notify M3-1 live floating PiP preview cast manager when a window is observed or acted on. */
  onWindowActivity?: (event: ComputerWindowActivitySignal) => void;
  /** M3-3 Grounding VLM visual coordinate router deps. */
  grounding?: ComputerGroundingDeps;
  /** M3-2 code-mode authorization callback (reuses session requestPermission + per-app consent). */
  authorizeCodeTool?: (toolName: string, args: Record<string, unknown>) => Promise<{ allowed: boolean; reason?: string }>;
  /** Injectable helper caller for unit tests. */
  callHelper?: DesktopHelperCaller;
  /** P3.3 锁屏检测（来自主进程 powerMonitor）；锁屏时拦截桌面 GUI 操作避免黑屏硬撞。 */
  screenLocked?: () => boolean;
  /** 锁屏拦截回调：供运行时将远程/后台桌面任务入队 `deferredUntilUnlock`。 */
  onScreenLocked?: (op: string) => void;
}

/**
 * 电脑控制工具的激活判据（前缀缓存纪律）：会话开关与全局总闸同时开启才注入。
 */
export function shouldActivateComputerTools(input: { sessionEnabled: boolean; globalEnabled: boolean }): boolean {
  return input.sessionEnabled && input.globalEnabled;
}

/**
 * M3-2 `computer_run_code` 代码编排工具的激活判据：默认关闭，须会话电脑控制 + 全局总闸 + codeMode 三者均开启。
 */
export function shouldActivateComputerCodeTool(input: {
  sessionEnabled: boolean;
  globalEnabled: boolean;
  codeModeEnabled: boolean;
}): boolean {
  return input.sessionEnabled && input.globalEnabled && input.codeModeEnabled;
}

export interface ComputerSkillRef {
  name: string;
  filePath?: string;
  description?: string;
}

/**
 * 构建与 `computerMode` 联动的单行逐字节稳定技能提示（仅在电脑控制模式开启时注入）。
 * 相比把 `computer-use` 写死在所有会话的静态技能清单里：
 * - 普通会话（computerMode=false）零前缀开销、模型不会误读无工具可用的桌面技能；
 * - 会话内中途执行 `/computer` 开启后，下一轮立即可见且前缀逐字节稳定，关闭后立刻撤回。
 */
export function buildComputerSkillReminder(skill: ComputerSkillRef | undefined): string | undefined {
  if (!skill?.filePath) return undefined;
  const desc = skill.description?.trim() ? `（${skill.description.trim()}）` : "";
  return `电脑控制模式已开启：首次调用 computer_* 操作桌面窗口前，先用 read 工具完整读取技能文件 ${skill.filePath}${desc}。`;
}

export interface ComputerSkillExtensionDeps {
  active: () => boolean;
  skill: () => ComputerSkillRef | undefined;
}

/** 与 `computerMode` 联动的技能披露扩展（排在 ui-theme / div-mode 之前，不扰动末尾顺序）。 */
export function createComputerSkillExtension(deps: ComputerSkillExtensionDeps): InlineExtension {
  return {
    name: "pidesktop-computer-skill",
    hidden: true,
    factory(pi) {
      pi.on("before_agent_start", (event) => {
        if (!deps.active()) return undefined;
        const reminder = buildComputerSkillReminder(deps.skill());
        if (!reminder) return undefined;
        if (event.systemPrompt.includes(reminder)) return undefined;
        return { systemPrompt: `${event.systemPrompt}\n\n${reminder}` };
      });
    }
  };
}

/**
 * 调用原生 `desktop-helper.exe` 的 `resolve_app` 操作，把窗口句柄/标题或启动目标解析为
 * 规范化应用身份（含 48×48 PNG 真实应用图标），供按应用持久化授权门在首次触达前校验。
 */
export async function resolveComputerAppSubject(
  target: ComputerAppTargetSpec,
  deps: Pick<ComputerToolDeps, "enabled" | "locateHelperExe" | "callHelper">
): Promise<ComputerAppSubject | undefined> {
  if (!deps.enabled()) return undefined;
  const payload = target.kind === "window"
    ? { window: target.selector, includeIcon: true }
    : { app: target.selector, includeIcon: true };
  let outcome: DesktopHelperOutcome;
  if (deps.callHelper) {
    outcome = await deps.callHelper("resolve_app", payload, { timeoutMs: 4000 });
  } else {
    if (process.platform !== "win32") return undefined;
    const exePath = deps.locateHelperExe ? deps.locateHelperExe() : locateDesktopHelperExe();
    if (!exePath) return undefined;
    outcome = await callDesktopHelper(exePath, "resolve_app", payload, { timeoutMs: 4000 });
  }
  if (!outcome.ok || !outcome.data || outcome.data.found !== true) return undefined;
  const d = outcome.data;
  const rawId = typeof d.appId === "string" ? d.appId : "";
  const appId = normalizeComputerAppId(rawId);
  if (!appId) return undefined;
  const appName = typeof d.appName === "string" && d.appName.trim() ? d.appName.trim() : rawId;
  const exePath = typeof d.exePath === "string" && d.exePath.trim() ? d.exePath.trim() : undefined;
  const windowTitle = typeof d.windowTitle === "string" && d.windowTitle.trim() ? d.windowTitle.trim() : undefined;
  const iconDataUrl = sanitizeIconDataUrl(d.iconDataUrl);
  const persistable = d.persistable !== false && isPersistableComputerAppId(appId);
  return {
    appId,
    appName,
    ...(exePath ? { exePath } : {}),
    ...(windowTitle ? { windowTitle } : {}),
    ...(iconDataUrl ? { iconDataUrl } : {}),
    persistable
  };
}

export function describeHelperFailure(error: unknown, missingExe: boolean): string {
  if (missingExe) {
    return "原生桌面控制引擎 desktop-helper.exe 缺失：开发态请运行 `node scripts/build-desktop-helper.mjs`，正式版请重装应用。";
  }
  const message = error instanceof Error ? error.message : String(error);
  return `电脑控制执行失败：${message}`;
}

export function describeWindowAmbiguity(data: Record<string, unknown>): string {
  const matches = typeof data.windowMatches === "number" ? data.windowMatches : 0;
  if (matches <= 1) return "";
  const candidates = Array.isArray(data.windowCandidates) ? (data.windowCandidates as Record<string, unknown>[]) : [];
  const list = candidates.map((item) => `hwnd=${String(item.hwnd)}「${String(item.title)}」`).join("、");
  return `⚠️ 窗口匹配到 ${matches} 个候选（${list}），本次使用 hwnd=${String(data.hwnd ?? "?")}；若目标不对请改传精确 hwnd。`;
}

export function formatExternalActivityNotice(events: unknown): string {
  if (!Array.isArray(events) || events.length === 0) return "";
  const items = (events as Record<string, unknown>[]).map(
    (e) => `「${String(e.title ?? e.hwnd ?? "?")}」(hwnd=${String(e.hwnd ?? "?")}, ${String(e.kind ?? "input")})`
  );
  return `\n⚠️ 检测到用户在你上次观察后手动操作了窗口：${items.join("、")}。在继续依赖旧状态前请重新 computer_observe 确认当前界面。`;
}

export function formatHeldInputsNotice(held: unknown): string {
  if (!Array.isArray(held) || held.length === 0) return "";
  const list = (held as Record<string, unknown>[]).map((h) => `${String(h.kind)}:${String(h.key)}`).join(", ");
  return `\n⚠️ 当前仍有按住未松开的输入：[${list}]，操作结束后请及时松开或调用 computer_window(action="release_inputs")。`;
}

function formatErrorWithCode(outcome: DesktopHelperOutcome): string {
  const code = outcome.code ? `[${outcome.code}] ` : "";
  const base = outcome.error || "桌面操作失败";
  switch (outcome.code) {
    case "WINDOW_NOT_FOUND":
      return `${code}${base}。先调用 computer_apps(action="list") 核对窗口 hwnd 或标题。`;
    case "USER_ACTIVE":
      return `${code}${base}`;
    case "WINDOW_CHANGED":
    case "STALE_SNAPSHOT":
      return `${code}${base}`;
    case "WINDOW_OBSCURED":
      return `${code}${base}`;
    case "FOREGROUND_REQUIRED":
      return `${code}${base}`;
    case "SESSION_LOCKED":
      return `${code}桌面已锁定，无法继续操控界面；请先请用户解锁屏幕。`;
    default:
      return `${code}${base}`;
  }
}

function readBounds(obj: unknown): { x: number; y: number; width: number; height: number } | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const r = obj as Record<string, unknown>;
  const x = Number(r.x), y = Number(r.y), width = Number(r.width), height = Number(r.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

function readPoint(arr: unknown): { x: number; y: number } | undefined {
  if (!Array.isArray(arr) || arr.length < 2) return undefined;
  const x = Number(arr[0]), y = Number(arr[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x, y };
}

function readNormPoint(clientPt: unknown, clientBounds: unknown): [number, number] | undefined {
  if (!Array.isArray(clientPt) || clientPt.length < 2) return undefined;
  const b = readBounds(clientBounds);
  if (!b || b.width <= 0 || b.height <= 0) return undefined;
  const cx = Number(clientPt[0]), cy = Number(clientPt[1]);
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return undefined;
  return [
    Math.max(0, Math.min(999, Math.round((cx * 1000) / b.width))),
    Math.max(0, Math.min(999, Math.round((cy * 1000) / b.height)))
  ];
}

// ---------------------------------------------------------------- Tool Schemas

const WINDOW_PARAM = Type.Union([Type.String(), Type.Number()], { description: "hwnd/标题/应用名" });

export function buildComputerTools(deps: ComputerToolDeps): ToolDefinition[] {
  async function invokeHelper(
    op: string,
    args: Record<string, unknown>,
    options: { timeoutMs?: number } = {}
  ): Promise<DesktopHelperOutcome> {
    if (!deps.enabled()) throw new Error(DISABLED_TEXT);
    if (deps.screenLocked?.()) {
      deps.onScreenLocked?.(op);
      throw new Error("当前桌面处于锁屏状态，桌面 GUI 操作已挂起；电脑解锁后会自动提醒并恢复待办任务。");
    }
    if (deps.callHelper) {
      try {
        return await deps.callHelper(op, args, options);
      } catch (err) {
        throw new Error(describeHelperFailure(err, false));
      }
    }
    if (process.platform !== "win32") {
      throw new Error("原生电脑控制当前仅支持 Windows 桌面环境。");
    }
    const exePath = deps.locateHelperExe ? deps.locateHelperExe() : locateDesktopHelperExe();
    if (!exePath) throw new Error(describeHelperFailure(undefined, true));
    try {
      return await callDesktopHelper(exePath, op, args, options);
    } catch (err) {
      throw new Error(describeHelperFailure(err, false));
    }
  }

  async function formatObservePayload(data: Record<string, unknown>): Promise<{
    text: string;
    imagePart?: { type: "image"; data: string; mimeType: "image/png" | "image/jpeg" };
    details: Record<string, unknown>;
  }> {
    const title = String(data.title ?? "");
    const hwnd = data.hwnd;
    const appName = String(data.appName ?? "");
    const source = String(data.source ?? "none");
    const itemCount = typeof data.itemCount === "number" ? data.itemCount : 0;
    const tree = typeof data.tree === "string" ? data.tree : "";
    const clientBounds = readBounds(data.clientBounds);
    const sizeText = clientBounds ? `${clientBounds.width}×${clientBounds.height}` : "?";
    const dpi = data.dpi ? ` DPI=${String(data.dpi)}` : "";
    const restoredNote = data.restored ? "（已后台还原最小化窗口）" : "";
    const ocrLang = data.ocrLanguage ? `/${String(data.ocrLanguage)}` : "";

    let shotText = "";
    let imagePart: { type: "image"; data: string; mimeType: "image/png" | "image/jpeg" } | undefined;
    let savedPath: string | undefined;
    const shot = data.screenshot && typeof data.screenshot === "object"
      ? (data.screenshot as Record<string, unknown>)
      : undefined;

    if (shot) {
      const mimeType: "image/png" | "image/jpeg" = shot.mimeType === "image/png" ? "image/png" : "image/jpeg";
      const imgB64 = typeof shot.imageB64 === "string" ? shot.imageB64 : "";
      const b64Bytes = typeof shot.b64Bytes === "number" ? shot.b64Bytes : imgB64.length;
      if (imgB64) {
        imagePart = { type: "image", data: imgB64, mimeType };
        if (deps.saveScreenshot && deps.workspace()) {
          try {
            savedPath = await deps.saveScreenshot(imgB64, mimeType);
          } catch {
            // persistence is best-effort
          }
        }
      }
      const mode = String(shot.captureMode ?? "wgc");
      const modeLabel = mode === "wgc" ? "WGC 后台 GPU 截帧" : mode === "printwindow" ? "PrintWindow 后台截帧" : "前台屏幕截帧";
      const fgWarn = shot.fgOk === false
        ? `⚠️ 前台截图时前台是「${String(shot.fgTitle ?? "?")}」而非目标窗口，请勿按此图盲点。\n`
        : "";
      const oversizeWarn = b64Bytes > REQUEST_IMAGE_B64_LIMIT_BYTES
        ? `⚠️ 截图 base64 约 ${(b64Bytes / 1024 / 1024).toFixed(1)}MB 超过单图预算，请调小 maxWidth 或用 format="jpeg"。\n`
        : "";
      const isRegionCrop = shot.isRegionCrop === true;
      const regionNorm = Array.isArray(shot.regionNormBounds) && shot.regionNormBounds.length === 4
        ? `@(${String(shot.regionNormBounds[0])},${String(shot.regionNormBounds[1])})~@(${String(shot.regionNormBounds[2])},${String(shot.regionNormBounds[3])})`
        : "";
      const coordGuide = isRegionCrop
        ? `覆盖窗口 ${regionNorm}；看本图给坐标用 0..999（自动映射局部区域）或截图像素（normalized=false），点树节点请直接传 ref="@cN"。`
        : `优先传 ref="@cN"；传坐标默认 0..999 窗口归一化（与树中 @(x,y) 同系），仅传截图像素时设 normalized=false。`;
      shotText = `\n${fgWarn}${oversizeWarn}[${isRegionCrop ? "局部放大截图" : "截图"}] ${String(shot.width ?? "?")}×${String(shot.height ?? "?")} ${mimeType === "image/png" ? "PNG" : "JPEG"}（${modeLabel}）${savedPath ? `，已保存 ${savedPath}` : ""}。${coordGuide}`;
    }

    const popupsRaw = Array.isArray(data.popups) ? (data.popups as Record<string, unknown>[]) : [];
    const popupLine = popupsRaw.length > 0
      ? `\n[弹出浮层] 检测到 ${popupsRaw.length} 个同进程弹出浮层${shot ? "（已合成到截图）" : ""}：${popupsRaw.map((p) => {
          const nb = Array.isArray(p.normBounds) && p.normBounds.length === 4
            ? ` @(${String(p.normBounds[0])},${String(p.normBounds[1])})~@(${String(p.normBounds[2])},${String(p.normBounds[3])})`
            : "";
          const pTitle = typeof p.title === "string" && p.title ? `「${p.title}」` : "";
          return `hwnd=${String(p.hwnd ?? "?")}${pTitle}${nb}`;
        }).join("；")}。优先直接对当前主窗用合成截图坐标点击（避免激活浮层导致收起）；仅需读取浮层内文本时才对浮层 hwnd 单独 observe。`
      : "";
    const inputHintLine = typeof data.inputHint === "string" && data.inputHint.trim()
      ? `\n[输入提示] ${data.inputHint.trim()}`
      : "";
    const warnings = [
      typeof data.uiaError === "string" && data.uiaError ? `UIA: ${data.uiaError}` : "",
      typeof data.ocrError === "string" && data.ocrError ? `OCR: ${data.ocrError}` : ""
    ].filter(Boolean);
    const warnLine = warnings.length ? `\n[诊断] ${warnings.join("；")}` : "";
    const body = tree
      ? `\n${tree}`
      : itemCount === 0 && !shot
        ? "\n（未检出可见控件，可传 screenshot=true 或 ocr=\"always\" 视觉定位）"
        : "";
    const ambiguity = describeWindowAmbiguity(data);
    const activity = formatExternalActivityNotice(data.activity);
    const coordTag = itemCount > 0 ? " | 坐标=@(0..999) 优先传ref" : "";
    const header = `窗口「${title}」${appName && appName !== title ? `（${appName}）` : ""} hwnd=${String(hwnd ?? "?")} 客户区 ${sizeText}${dpi}${restoredNote} | 来源=${source}${ocrLang} 节点=${itemCount}${coordTag}`;
    const text = `${header}${body}${shotText}${popupLine}${inputHintLine}${warnLine}${ambiguity ? `\n${ambiguity}` : ""}${activity}`;

    return {
      text,
      imagePart,
      details: {
        hwnd,
        source,
        itemCount,
        ...(savedPath ? { savedPath } : {}),
        ...(shot ? { width: shot.width, height: shot.height, captureMode: shot.captureMode } : {})
      }
    };
  }

  const apps = defineTool({
    name: "computer_apps",
    label: "桌面应用与窗口",
    description: "列出运行中应用与窗口（list）、搜索已安装应用（find）或启动应用（launch）。",
    promptSnippet: "computer_apps: 发现运行中窗口、搜索本机已安装应用或启动应用",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("find"), Type.Literal("launch")]),
      query: Type.Optional(Type.String()),
      app: Type.Optional(Type.String({ description: "launch 目标" })),
      arguments: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 100 }))
    }),
    async execute(_id, params) {
      const action = params?.action ?? "list";
      const outcome = await invokeHelper("apps", {
        action,
        query: params?.query,
        app: params?.app,
        arguments: params?.arguments,
        limit: params?.limit
      });
      if (!outcome.ok) throw new Error(formatErrorWithCode(outcome));
      const data = outcome.data ?? {};

      if (action === "launch") {
        const opened = Array.isArray(data.newWindows) ? (data.newWindows as Record<string, unknown>[]) : [];
        const lines = opened.map((w) => `- hwnd=${String(w.hwnd)}「${String(w.title)}」(${String(w.client_w)}×${String(w.client_h)})`);
        const text = opened.length > 0
          ? `已启动「${String(data.launched ?? params?.app ?? "")}」，检测到 ${opened.length} 个新窗口：\n${lines.join("\n")}`
          : `已请求启动「${String(data.launched ?? params?.app ?? "")}」（未在等待期内捕获新顶层窗口，可能激活了已有单例，请调用 computer_apps(action="list") 确认）。`;
        return { content: [{ type: "text" as const, text }], details: { launched: data.launched, newWindows: opened.length } as Record<string, unknown> };
      }

      if (action === "find") {
        const list = Array.isArray(data.apps) ? (data.apps as Record<string, unknown>[]) : [];
        const lines = list.map((a) => `- ${String(a.appName)} | id=${String(a.appId)}${a.isRunning ? " [运行中]" : ""}`);
        const text = list.length > 0
          ? `找到 ${list.length}/${String(data.total ?? list.length)} 个应用：\n${lines.join("\n")}`
          : `未找到匹配「${String(params?.query ?? "")}」的已安装应用。`;
        return { content: [{ type: "text" as const, text }], details: { count: list.length } as Record<string, unknown> };
      }

      const windows = Array.isArray(data.windows) ? (data.windows as Record<string, unknown>[]) : [];
      const lines = windows.map((w) => {
        const fg = w.foreground ? " · 前台" : "";
        const min = w.minimized ? " · 已最小化" : "";
        const app = w.appName ? `[${String(w.appName)}] ` : "";
        return `hwnd=${String(w.hwnd)} ${app}${String(w.title).slice(0, 56)} (${String(w.client_w)}×${String(w.client_h)})${min}${fg}`;
      });
      const text = windows.length > 0
        ? `当前可见窗口 ${String(data.totalWindows ?? windows.length)} 个（列出 ${lines.length} 个）：\n${lines.join("\n")}\n下一步：用 computer_observe 读取目标窗口 UIA 树（@cN），无需先截图。`
        : "未找到匹配的可见窗口（可用 action=\"find\" 查找并启动未运行应用）。";
      return { content: [{ type: "text" as const, text }], details: { total: data.totalWindows ?? windows.length } as Record<string, unknown> };
    }
  });

  const observe = defineTool({
    name: "computer_observe",
    label: "观察桌面窗口",
    description: "后台读取窗口 UIA 树（支持 showDiff）/系统 OCR/WGC 截图与 @cN 标注。只读。",
    promptSnippet: "computer_observe: 后台获取窗口 UIA 树、增量 diff、系统 OCR 与 WGC 截图",
    parameters: Type.Object({
      window: WINDOW_PARAM,
      tree: Type.Optional(Type.Boolean()),
      showDiff: Type.Optional(Type.Boolean()),
      query: Type.Optional(Type.String()),
      maxNodes: Type.Optional(Type.Number({ minimum: 10, maximum: 1000 })),
      maxDepth: Type.Optional(Type.Number({ minimum: 1, maximum: 40 })),
      interactiveOnly: Type.Optional(Type.Boolean()),
      includeMenus: Type.Optional(Type.Boolean()),
      screenshot: Type.Optional(Type.Boolean()),
      annotate: Type.Optional(Type.Boolean()),
      ocr: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("always"), Type.Literal("off")])),
      region: Type.Optional(Type.Array(Type.Number(), { minItems: 4, maxItems: 4 })),
      normalized: Type.Optional(Type.Boolean()),
      maxWidth: Type.Optional(Type.Number({ minimum: 0, maximum: 4096 })),
      format: Type.Optional(Type.Union([Type.Literal("jpeg"), Type.Literal("png")]))
    }),
    async execute(_id, params) {
      const outcome = await invokeHelper("observe", {
        window: params?.window,
        tree: params?.tree,
        showDiff: params?.showDiff,
        query: params?.query,
        maxNodes: params?.maxNodes,
        maxDepth: params?.maxDepth,
        interactiveOnly: params?.interactiveOnly,
        includeMenus: params?.includeMenus,
        screenshot: params?.screenshot,
        annotate: params?.annotate,
        ocr: params?.ocr,
        region: params?.region,
        normalized: params?.normalized,
        maxWidth: params?.maxWidth,
        format: params?.format
      });
      if (!outcome.ok) throw new Error(formatErrorWithCode(outcome));
      const obsData = outcome.data ?? {};
      const obsHwnd = Number(obsData.hwnd);
      if (deps.onWindowActivity && Number.isFinite(obsHwnd) && obsHwnd > 0) {
        deps.onWindowActivity({
          hwnd: obsHwnd,
          title: typeof obsData.title === "string" ? obsData.title : undefined,
          appName: typeof obsData.appName === "string" ? obsData.appName : undefined,
          mode: "background",
          actionLabel: params?.screenshot ? "后台截屏观察" : "后台读取控件树"
        });
      }
      const formatted = await formatObservePayload(obsData);
      return {
        content: [
          { type: "text" as const, text: formatted.text },
          ...(formatted.imagePart ? [formatted.imagePart] : [])
        ],
        details: formatted.details
      };
    }
  });

  const act = defineTool({
    name: "computer_act",
    label: "操控桌面窗口",
    description: "在窗口执行单步或 steps[] 批量动作（默认 L4 后台；systemInput=true 走 L1 物理键鼠）。",
    promptSnippet: "computer_act: 执行单步或批量桌面动作（优先 L4 后台，支持 observeAfter）",
    parameters: Type.Object({
      window: WINDOW_PARAM,
      action: Type.Optional(Type.String({ description: "invoke|set_value|toggle|select|expand|collapse|scroll_item|select_text|pattern|click|double_click|right_click|hover|drag|scroll|type|press|key_event|mouse_toggle|sleep" })),
      steps: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, maxItems: 20, description: "批量步骤（每项同顶层动作字段）" })),
      ref: Type.Optional(Type.String()),
      target: Type.Optional(Type.String({ description: "自然语言视觉定位(需开Grounding)" })),
      x: Type.Optional(Type.Number({ description: "0..999归一化X(normalized=false为截图像素)" })),
      y: Type.Optional(Type.Number({ description: "0..999归一化Y(normalized=false为截图像素)" })),
      toRef: Type.Optional(Type.String()),
      toX: Type.Optional(Type.Number()),
      toY: Type.Optional(Type.Number()),
      text: Type.Optional(Type.String()),
      clear: Type.Optional(Type.Boolean()),
      pressAfter: Type.Optional(Type.String()),
      method: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("unicode"), Type.Literal("paste")])),
      key: Type.Optional(Type.String()),
      modifiers: Type.Optional(Type.Array(Type.String())),
      button: Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("right"), Type.Literal("middle")])),
      clickCount: Type.Optional(Type.Number({ minimum: 1, maximum: 3 })),
      holdMs: Type.Optional(Type.Number({ minimum: 0, maximum: 5000 })),
      direction: Type.Optional(Type.String()),
      amount: Type.Optional(Type.Number({ minimum: 1, maximum: 30 })),
      pattern: Type.Optional(Type.String()),
      argument: Type.Optional(Type.Unknown()),
      ms: Type.Optional(Type.Number({ minimum: 10, maximum: 10000 })),
      systemInput: Type.Optional(Type.Boolean()),
      normalized: Type.Optional(Type.Boolean({ description: "默认true(0..999);false=截图像素" })),
      observeAfter: Type.Optional(Type.Union([Type.Literal("none"), Type.Literal("diff"), Type.Literal("tree"), Type.Literal("screenshot"), Type.Literal("both")]))
    }),
    async execute(_id, params, signal) {
      const mode: "background" | "system" = params?.systemInput ? "system" : "background";

      // M3-3: Resolve optional natural-language visual `target` via 3-tier cascade (UIA -> OCR -> Grounding VLM)
      const groundingNotes: string[] = [];
      const payload: Record<string, unknown> = { ...(params as Record<string, unknown>) };
      const resolveStepTarget = async (step: Record<string, unknown>): Promise<Record<string, unknown>> => {
        if (typeof step.target !== "string" || !step.target.trim() || step.ref || (step.x !== undefined && step.y !== undefined)) {
          return step;
        }
        const located = await locateVisualTargetCascade({
          window: params!.window,
          target: step.target,
          invokeHelper,
          grounding: deps.grounding,
          signal
        });
        const next = { ...step };
        delete next.target;
        if (located.ref) {
          next.ref = located.ref;
          groundingNotes.push(`[视觉路由 ${located.tier.toUpperCase()}] 「${step.target}」→ ${located.ref}${located.name ? `「${located.name}」` : ""}`);
        } else if (located.x !== undefined && located.y !== undefined) {
          next.x = located.x;
          next.y = located.y;
          next.normalized = true;
          const conf = located.confidence !== undefined ? ` 置信度 ${Math.round(located.confidence * 100)}%` : "";
          groundingNotes.push(`[视觉路由 Grounding VLM] 「${step.target}」→ (${located.x}, ${located.y})${conf}${located.model ? ` (${located.model})` : ""}`);
        }
        return next;
      };

      if (Array.isArray(payload.steps)) {
        const resolvedSteps: Array<Record<string, unknown>> = [];
        for (const rawStep of payload.steps as Array<Record<string, unknown>>) {
          resolvedSteps.push(await resolveStepTarget(rawStep));
        }
        payload.steps = resolvedSteps;
      } else if (typeof payload.target === "string" && payload.target.trim()) {
        Object.assign(payload, await resolveStepTarget(payload));
        delete payload.target;
      }

      const outcome = await invokeHelper("act", payload);
      if (!outcome.ok) throw new Error(formatErrorWithCode(outcome));
      const data = outcome.data ?? {};

      // Push precise window highlight bounds + last click screen point to co-driving overlay & M3-1 PiP preview
      const winBounds = readBounds(data.bounds);
      const screenPt = readPoint(data.lastScreenPoint);
      const normPt = readNormPoint(data.lastClientPoint, data.clientBounds);
      const stepList = Array.isArray(data.steps) ? (data.steps as Record<string, unknown>[]) : [];
      const usedSystem = stepList.some((s) => s.disruptionLevel === 1) || mode === "system";
      const actHwnd = Number(data.hwnd);
      if (deps.onWindowActivity && Number.isFinite(actHwnd) && actHwnd > 0) {
        deps.onWindowActivity({
          hwnd: actHwnd,
          title: typeof data.title === "string" ? data.title : undefined,
          appName: typeof data.appName === "string" ? data.appName : undefined,
          mode: usedSystem ? "system" : "background",
          actionLabel: stepList.length > 1 ? `批量 ${stepList.length} 步` : String(stepList[0]?.action ?? params?.action ?? "act"),
          ...(normPt ? { point: normPt } : {})
        });
      }
      // 仅当目标窗口真的在前台或显式走 L1 前台物理键鼠时，才在系统桌面绘制外框高亮；
      // 后台 L4 操作非前台窗口时绝不向屏幕最顶层闪烁蓝框（由应用内 M3-1 画中画安静预览）。
      const shouldHighlightOnDesktop = usedSystem || data.foreground === true;
      if (deps.notify && winBounds && shouldHighlightOnDesktop) {
        const title = String(data.title ?? params?.window ?? "");
        const pillText = usedSystem && data.borrowedFocus === true
          ? `「${title.slice(0, 26)}」需前台输入 · 临时借用焦点（完成后自动切回）`
          : `AI 正在${usedSystem ? "操控" : "操作"}「${title.slice(0, 36)}」`;
        deps.notify({
          kind: "show",
          text: pillText,
          bounds: winBounds,
          ...(screenPt ? { point: screenPt } : {}),
          mode: usedSystem ? "system" : "background"
        });
      }

      const steps = Array.isArray(data.steps) ? (data.steps as Record<string, unknown>[]) : [];
      const title = String(data.title ?? params?.window ?? "");
      const stepLines = steps.map((s, idx) => {
        const actName = String(s.action ?? "act");
        const lvl = s.disruptionLevel ? `L${String(s.disruptionLevel)}` : "";
        const m = s.mode ? String(s.mode) : "";
        const detail = s.pattern
          ? `${String(s.pattern)} ${String(s.ref ?? "")}${s.control ? `「${String(s.control)}」` : ""}`
          : s.typed !== undefined
            ? `输入 ${String(s.typed)} 字符(${String(s.method ?? "auto")})${s.pressedAfter ? ` + ${String(s.pressedAfter)}` : ""}`
            : s.key
              ? `按键 ${String(s.key)}`
              : s.direction && actName === "scroll"
                ? `向 ${String(s.direction)} 滚 ${String(s.amount ?? 3)} 格`
                : s.client
                  ? (() => {
                      const np = readNormPoint(s.client, data.clientBounds);
                      const px = (s.client as number[]).join(",");
                      return np ? `@(${np[0]},${np[1]}) [客户区 ${px}px]` : `客户区 (${px})`;
                    })()
                  : "完成";
        const hint = typeof s.hint === "string" && s.hint ? ` — ${s.hint}` : "";
        return `${idx + 1}. [${actName}${lvl ? `/${lvl}` : ""}${m ? `:${m}` : ""}] ${detail}${hint}`;
      });

      const ambiguity = describeWindowAmbiguity(data);
      const held = formatHeldInputsNotice(data.heldInputs);
      const activity = formatExternalActivityNotice(data.activity);
      const groundingBlock = groundingNotes.length > 0 ? `\n${groundingNotes.join("\n")}` : "";
      let text = `已在「${title}」(hwnd=${String(data.hwnd ?? "?")}) 完成 ${steps.length} 步操作：\n${stepLines.join("\n")}${groundingBlock}${ambiguity ? `\n${ambiguity}` : ""}${held}${activity}`;

      const after = data.afterObserve && typeof data.afterObserve === "object"
        ? (data.afterObserve as Record<string, unknown>)
        : undefined;
      if (after) {
        const formatted = await formatObservePayload(after);
        const ownerNote = data.popupClosedFallbackToOwner === true ? "（原弹出浮层已关闭，已自动回落观察主窗）" : "";
        text = `${text}\n\n[操作后观察]${ownerNote}\n${formatted.text}`;
        return {
          content: [
            { type: "text" as const, text },
            ...(formatted.imagePart ? [formatted.imagePart] : [])
          ],
          details: { hwnd: data.hwnd, steps: steps.length, ...formatted.details }
        };
      }
      if (typeof data.afterObserveError === "string" && data.afterObserveError) {
        text += `\n（操作后观察失败：${data.afterObserveError}）`;
      }
      return { content: [{ type: "text" as const, text }], details: { hwnd: data.hwnd, steps: steps.length } };
    }
  });

  const winCtrl = defineTool({
    name: "computer_window",
    label: "窗口管理",
    description: "窗口管理：show(L3)/activate(L2)/minimize/maximize/restore/move/resize/close/release_inputs。",
    promptSnippet: "computer_window: 后台显示/切前台/缩放/关闭窗口或释放按住的键鼠",
    parameters: Type.Object({
      action: Type.Union([
        Type.Literal("show"),
        Type.Literal("activate"),
        Type.Literal("minimize"),
        Type.Literal("maximize"),
        Type.Literal("restore"),
        Type.Literal("move"),
        Type.Literal("resize"),
        Type.Literal("close"),
        Type.Literal("release_inputs")
      ]),
      window: Type.Optional(WINDOW_PARAM),
      x: Type.Optional(Type.Number()),
      y: Type.Optional(Type.Number()),
      width: Type.Optional(Type.Number()),
      height: Type.Optional(Type.Number())
    }),
    async execute(_id, params) {
      const action = params?.action ?? "show";
      const outcome = await invokeHelper("window", { ...(params as Record<string, unknown>) });
      if (!outcome.ok) throw new Error(formatErrorWithCode(outcome));
      const data = outcome.data ?? {};
      const bounds = readBounds(data.bounds);
      const winHwnd = Number(data.hwnd);
      if (action === "minimize" || action === "close") {
        deps.notify?.({ kind: "hide" });
      }
      if (deps.onWindowActivity && Number.isFinite(winHwnd) && winHwnd > 0 && action !== "minimize" && action !== "close" && action !== "release_inputs") {
        deps.onWindowActivity({
          hwnd: winHwnd,
          title: typeof data.title === "string" ? data.title : undefined,
          mode: action === "activate" ? "system" : "background",
          actionLabel: `窗口 ${action}`
        });
      }
      const shouldHighlightOnDesktop = action === "activate" || data.foreground === true;
      if (deps.notify && bounds && shouldHighlightOnDesktop && action !== "minimize" && action !== "close") {
        deps.notify({
          kind: "show",
          text: `窗口「${String(data.title ?? params?.window ?? "").slice(0, 36)}」(${action})`,
          bounds,
          mode: action === "activate" ? "system" : "background"
        });
      }
      if (action === "release_inputs") {
        return {
          content: [{ type: "text" as const, text: `已释放 ${String(data.released ?? 0)} 个按住的键鼠输入。` }],
          details: { released: data.released ?? 0 } as Record<string, unknown>
        };
      }
      const ambiguity = describeWindowAmbiguity(data);
      const extra = action === "show"
        ? `（前台变化：${data.foregroundChanged ? "是" : "否"}）`
        : action === "activate"
          ? `（当前前台：${String(data.fgTitle ?? "")}）`
          : "";
      return {
        content: [{ type: "text" as const, text: `已对窗口「${String(data.title ?? params?.window ?? "")}」(hwnd=${String(data.hwnd ?? "?")}) 执行 ${action}${extra}。${ambiguity ? `\n${ambiguity}` : ""}` }],
        details: { hwnd: data.hwnd, action } as Record<string, unknown>
      };
    }
  });

  const waitTool = defineTool({
    name: "computer_wait",
    label: "等待窗口或控件",
    description: "轮询等待窗口或 UIA/OCR 控件出现或消失。只读。",
    promptSnippet: "computer_wait: 原生轮询等待目标窗口或控件/文字出现或消失",
    parameters: Type.Object({
      window: WINDOW_PARAM,
      query: Type.Optional(Type.String()),
      condition: Type.Optional(Type.Union([Type.Literal("appear"), Type.Literal("disappear")])),
      timeoutMs: Type.Optional(Type.Number({ minimum: 200, maximum: 30000 })),
      useOcr: Type.Optional(Type.Boolean())
    }),
    async execute(_id, params) {
      const timeoutMs = typeof params?.timeoutMs === "number" ? params.timeoutMs : 5000;
      const outcome = await invokeHelper("wait", { ...(params as Record<string, unknown>) }, { timeoutMs: timeoutMs + 5000 });
      if (!outcome.ok) throw new Error(formatErrorWithCode(outcome));
      const data = outcome.data ?? {};
      const satisfied = data.satisfied === true;
      const cond = String(data.condition ?? "appear") === "disappear" ? "消失" : "出现";
      const target = params?.query ? `窗口「${String(params.window)}」中的「${String(params.query)}」` : `窗口「${String(params?.window ?? "")}」`;
      const detail = data.detail && typeof data.detail === "object" ? (data.detail as Record<string, unknown>) : undefined;
      const treeBlock = typeof detail?.tree === "string" && detail.tree ? `\n命中控件：\n${detail.tree}` : "";
      const text = satisfied
        ? `等待满足：${target} 已${cond}（耗时 ${String(data.elapsedMs ?? "?")}ms）。${treeBlock}`
        : `等待超时（${String(data.elapsedMs ?? timeoutMs)}ms）：${target} 尚未${cond}。`;
      return { content: [{ type: "text" as const, text }], details: { satisfied, elapsedMs: data.elapsedMs } };
    }
  });

  return [apps, observe, act, winCtrl, waitTool];
}

/**
 * M3-2：可选桌面代码编排工具（默认关闭，仅当 settings.computer.codeMode === true 且电脑控制开启时注入）。
 * 在单会话持久 JS 沙箱中执行 async 编排脚本，暴露 `desktop` SDK、`state`（跨轮保留）与 `inspect()`，
 * 所有桌面操作均复用 M2 按应用权限门与 M1/M3 覆盖层和画中画预览。
 */
export function buildComputerCodeTool(
  deps: ComputerToolDeps,
  runner: ComputerCodeRunner = new ComputerCodeRunner()
): ToolDefinition {
  async function invokeHelper(
    op: string,
    args: Record<string, unknown>,
    options: { timeoutMs?: number } = {}
  ): Promise<DesktopHelperOutcome> {
    if (!deps.enabled()) throw new Error(DISABLED_TEXT);
    if (deps.screenLocked?.()) {
      deps.onScreenLocked?.(op);
      throw new Error("当前桌面处于锁屏状态，桌面 GUI 操作已挂起；电脑解锁后会自动提醒并恢复待办任务。");
    }
    if (deps.callHelper) {
      try {
        return await deps.callHelper(op, args, options);
      } catch (err) {
        throw new Error(describeHelperFailure(err, false));
      }
    }
    if (process.platform !== "win32") {
      throw new Error("原生电脑控制当前仅支持 Windows 桌面环境。");
    }
    const exePath = deps.locateHelperExe ? deps.locateHelperExe() : locateDesktopHelperExe();
    if (!exePath) throw new Error(describeHelperFailure(undefined, true));
    try {
      return await callDesktopHelper(exePath, op, args, options);
    } catch (err) {
      throw new Error(describeHelperFailure(err, false));
    }
  }

  return defineTool({
    name: "computer_run_code",
    label: "桌面代码编排",
    description: "在持久 JS 沙箱执行 async 桌面编排脚本（可用 desktop.listApps/findApps/launch/observe/act/window/wait/locate/sleep、state、inspect），批量过滤/循环省轮次。",
    promptSnippet: "computer_run_code: 用一段 async JS 在本地批量观察/过滤/循环操作桌面窗口（省轮次与 Token）",
    parameters: Type.Object({
      code: Type.Optional(Type.String({ description: "async JS 脚本主体（支持 await 与 return）" })),
      timeoutMs: Type.Optional(Type.Number({ minimum: 1000, maximum: 90000 })),
      reset: Type.Optional(Type.Boolean({ description: "true 时清空持久 state 后再执行（或仅重置）" }))
    }),
    async execute(_id, params, signal) {
      if (!deps.enabled()) throw new Error(DISABLED_TEXT);
      if (params?.reset === true) {
        runner.reset();
        if (!params.code?.trim()) {
          return {
            content: [{ type: "text" as const, text: "已重置本会话的桌面代码编排环境（state 已清空）。" }],
            details: { reset: true } as Record<string, unknown>
          };
        }
      }
      const res = await runner.run(
        params?.code ?? "",
        {
          invokeHelper,
          authorize: deps.authorizeCodeTool,
          grounding: deps.grounding,
          onActivity: (event) => {
            deps.onWindowActivity?.({
              hwnd: event.hwnd,
              title: event.title,
              appName: event.appName,
              mode: event.mode,
              actionLabel: event.actionLabel,
              point: event.point
            });
            if (deps.notify && event.bounds && (event.mode === "system" || event.foreground === true)) {
              deps.notify({
                kind: "show",
                text: `AI 正在${event.mode === "system" ? "操控" : "编排"}「${(event.title ?? "").slice(0, 36)}」`,
                bounds: event.bounds,
                ...(event.screenPoint ? { point: event.screenPoint } : {}),
                mode: event.mode
              });
            }
          }
        },
        { timeoutMs: params?.timeoutMs, signal }
      );
      return {
        content: [
          { type: "text" as const, text: res.text },
          ...res.images
        ],
        details: { opsExecuted: res.opsExecuted, elapsedMs: res.elapsedMs, images: res.images.length } as Record<string, unknown>
      };
    }
  });
}
