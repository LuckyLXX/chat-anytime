// Computer-use capability cluster (utility process): the computer_* customTools
// Pi sessions use to control other desktop windows (enumerate / screenshot /
// click / type / press / inspect / mouse).
//
// Execution transport:
// - Production uses a lazy-started persistent Python worker (`cu_worker.py`)
//   over stdio NDJSON (<5ms per call instead of ~150ms+ cold start, keeping
//   UIA COM, RapidOCR ONNX, and the per-window `@cN` control ref table hot).
// - When a custom `spawnPython` is injected (tests) or an overridden skill dir
//   lacks `cu_worker.py`, falls back transparently to one-shot `-c` scripts.
//
// Permission model (permissions.ts): computer_click / computer_type /
// computer_press / computer_mouse carry risk "desktop" — denied in read-only,
// confirmed in ask, auto-allowed in workspace/full. computer_windows /
// computer_inspect / computer_screenshot are read-only and ungated.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  callPersistentComputerWorker,
  disposeComputerWorkers,
  hasPersistentWorkerScript,
  type ComputerWorkerCaller
} from "./computer-worker.js";

export { disposeComputerWorkers };

/** Marker prefix of the JSON result line printed by one-shot Python scripts. */
export const CU_RESULT_MARKER = "__CU__";

/**
 * Diagnostic line prefixes ljqCtrl prints on stdout that must be surfaced to
 * the model verbatim (on-screen truth the structured result cannot express).
 */
const NOTE_PREFIXES = ["[Click check]", "[TIPS]", "[Activate]", "[GrabWindow]", "[Guard]"] as const;

const CU_SPAWN_TIMEOUT_MS = 30_000;
const CU_SPAWN_MAX_BUFFER = 16 * 1024 * 1024;
/** Align with request-image-budget.ts IMAGE_DOWNSAMPLE_MIN_BYTES (base64 length). */
const REQUEST_IMAGE_B64_LIMIT_BYTES = 1.5 * 1024 * 1024;

export interface PythonSpawnResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export type PythonSpawn = (command: string[], script: string) => Promise<PythonSpawnResult>;

export interface ComputerToolDeps {
  /** The record's workspace (screenshot persistence). */
  workspace: () => string | undefined;
  /** Master switch, read live per call (settings.computer?.enabled !== false). */
  enabled: () => boolean;
  /** Directory containing ljqCtrl.py (the computer-use skill dir); undefined = asset missing. */
  locateScriptDir: () => string | undefined;
  /** Persist a captured screenshot to the workspace's default dir; returns a workspace-relative path. */
  saveScreenshot?: (data: string, mimeType: "image/png" | "image/jpeg") => Promise<string>;
  /** Show the screen overlay "AI 正在操作 XX" before interacting with a window (fire-and-forget). */
  notify?: (text: string) => void;
  /** One-shot Python runner (injectable for tests). When set, bypasses the persistent worker. */
  spawnPython?: PythonSpawn;
  /** Persistent worker caller (injectable for tests). */
  callWorker?: ComputerWorkerCaller;
}

/**
 * Locate the computer-use skill dir containing ljqCtrl.py. Precedence:
 * project → user global → bundled app skills → ~/.agents/skills.
 */
export function locateLjqCtrlDir(agentDir: string | undefined, workspace: string | undefined, bundledDir?: string): string | undefined {
  const candidates = [
    ...(workspace ? [join(resolve(workspace), ".pidesktop-skills", "computer-use")] : []),
    ...(agentDir ? [join(agentDir, "pidesktop-skills", "computer-use")] : []),
    ...(bundledDir ? [join(bundledDir, "computer-use")] : []),
    join(homedir(), ".agents", "skills", "computer-use")
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "ljqCtrl.py"))) return dir;
  }
  return undefined;
}

const DISABLED_TEXT = "电脑控制已在设置中停用（settings.computer.enabled），请在设置中开启后再试。";

/**
 * 电脑控制工具的激活判据（前缀缓存纪律）：会话开关与全局总闸同时开启才注入。
 */
export function shouldActivateComputerTools(input: { sessionEnabled: boolean; globalEnabled: boolean }): boolean {
  return input.sessionEnabled && input.globalEnabled;
}

// ---------------------------------------------------------------- python transport

async function defaultSpawnPython(command: string[], script: string): Promise<PythonSpawnResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      command[0]!,
      [...command.slice(1), "-X", "utf8", "-c", script],
      { timeout: CU_SPAWN_TIMEOUT_MS, maxBuffer: CU_SPAWN_MAX_BUFFER, windowsHide: true, encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } },
      (error, stdout, stderr) => {
        if (error && typeof stdout !== "string") rejectPromise(new Error(error.message));
        else resolvePromise({ stdout: stdout ?? "", stderr: stderr ?? "", code: error ? ((error as NodeJS.ErrnoException & { code?: number }).code ?? null) : 0 });
      }
    );
  });
}

interface PythonDetector {
  (): Promise<string[] | undefined>;
}

let detectedPython: string[] | undefined;
let bundledComputerPythonPath: string | undefined;

export function resetComputerPythonDetector(): void {
  detectedPython = undefined;
}

/** 设置（或清空）运行时扩展包提供的 Python 路径；变更时自动重置探测缓存与常驻 Worker。 */
export function setBundledComputerPython(executablePath: string | undefined): void {
  const next = executablePath?.trim() || undefined;
  if (bundledComputerPythonPath === next) return;
  bundledComputerPythonPath = next;
  detectedPython = undefined;
  disposeComputerWorkers();
}

function createPythonDetector(spawn: PythonSpawn): PythonDetector {
  return async () => {
    if (detectedPython) return detectedPython;
    const bundled = bundledComputerPythonPath && existsSync(bundledComputerPythonPath) ? bundledComputerPythonPath : undefined;
    const baseCommands: string[][] = [["python"], ["py", "-3"]];
    const allCommands = bundled ? [...baseCommands, [bundled]] : baseCommands;

    // 当存在运行时扩展包提供的 Python 时，优先挑选真正装了 pywin32 + Pillow 的解释器
    // （避免命中本机一个「有 python 但没装依赖」的裸环境导致电脑控制报错）。
    if (bundled) {
      for (const command of allCommands) {
        try {
          const result = await spawn(command, "import win32gui, PIL; print('cu-ok')");
          if (/cu-ok/.test(result.stdout) && !/__CU__/.test(result.stdout)) {
            detectedPython = command;
            return command;
          }
        } catch {
          // try next launcher
        }
      }
    }

    for (const command of allCommands) {
      try {
        const result = await spawn(command, "print('cu-ok')");
        if (/cu-ok/.test(result.stdout) && !/__CU__/.test(result.stdout)) {
          detectedPython = command;
          return command;
        }
      } catch {
        // try next launcher
      }
    }
    return undefined;
  };
}

/** Build a one-shot Python script for fallback execution / smoke tests. */
export function buildComputerScript(scriptDir: string, operation: string, args: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(args), "utf8").toString("base64");
  return [
    "import sys, json, base64",
    `sys.path.insert(0, ${JSON.stringify(scriptDir)})`,
    "import ljqCtrl",
    `ARGS = json.loads(base64.b64decode(${JSON.stringify(payload)}))`,
    "def out(p):",
    `    print(${JSON.stringify(CU_RESULT_MARKER)} + json.dumps(p, ensure_ascii=False))`,
    "def resolve_info(w):",
    "    s = str(w)",
    "    if s.isdigit():",
    "        h = int(s)",
    "        if not ljqCtrl.win32gui.IsWindow(h):",
    "            raise RuntimeError('invalid hwnd: %d' % h)",
    "        return h, []",
    "    m = ljqCtrl.FindWindowMatches(s)",
    "    if not m:",
    "        raise RuntimeError('window not found: %r' % s)",
    "    return m[0]['hwnd'], m",
    "def matches_payload(m):",
    "    return {'window_matches': len(m), 'window_candidates': [{'hwnd': x['hwnd'], 'title': x['title']} for x in m[:4]]}",
    "try:",
    operation.split("\n").map((line) => (line ? `    ${line}` : "")).join("\n"),
    "except Exception as e:",
    "    out({'ok': False, 'error': type(e).__name__ + ': ' + str(e)})",
    ""
  ].join("\n");
}

export const OP_WINDOWS = [
  "rows = ljqCtrl.ListWindows()",
  "fg = ljqCtrl.Foreground()['hwnd']",
  "q = str(ARGS.get('query') or '').lower()",
  "items = []",
  "for r in rows:",
  "    if q and q not in r['title'].lower() and q not in r['class'].lower():",
  "        continue",
  "    rect = r['rect']",
  "    try:",
  "        cw, ch = ljqCtrl.ClientSize(r['hwnd'])",
  "    except Exception:",
  "        cw, ch = 0, 0",
  "    items.append({'hwnd': r['hwnd'], 'title': r['title'], 'class': r['class'], 'w': rect[2] - rect[0], 'h': rect[3] - rect[1], 'client_w': cw, 'client_h': ch, 'minimized': ljqCtrl.IsMinimized(r['hwnd']), 'pid': ljqCtrl.WindowPid(r['hwnd']), 'foreground': r['hwnd'] == fg})",
  "    if len(items) >= 60:",
  "        break",
  "out({'ok': True, 'windows': items, 'total': len(rows)})"
].join("\n");

export const OP_SCREENSHOT = [
  "hwnd, matches = resolve_info(ARGS['window'])",
  "full_img = ljqCtrl.GrabWindowBest(hwnd)",
  "client_w, client_h = full_img.size",
  "info = getattr(full_img, 'info', {}) or {}",
  "mode = str(info.get('cu_mode') or 'foreground')",
  "restored = bool(info.get('cu_restored'))",
  "fg_ok = bool(info.get('cu_fg_ok', True))",
  "fg_title = str(info.get('cu_fg_title') or '')",
  "ox_reg, oy_reg, reg_w, reg_h = 0, 0, client_w, client_h",
  "img = full_img",
  "reg = ARGS.get('region')",
  "if isinstance(reg, list) and len(reg) == 4:",
  "    rx, ry, rw, rh = [int(round(float(v))) for v in reg]",
  "    ox_reg = max(0, min(client_w - 1, rx))",
  "    oy_reg = max(0, min(client_h - 1, ry))",
  "    reg_w = max(1, min(client_w - ox_reg, rw))",
  "    reg_h = max(1, min(client_h - oy_reg, rh))",
  "    img = full_img.crop((ox_reg, oy_reg, ox_reg + reg_w, oy_reg + reg_h))",
  "raw_max_w = ARGS.get('maxWidth')",
  "max_w = (0 if reg else 1600) if raw_max_w is None else int(raw_max_w)",
  "if 200 <= max_w < max(img.size):",
  "    ratio = max_w / float(max(img.size))",
  "    img = img.resize((max(1, int(round(img.size[0] * ratio))), max(1, int(round(img.size[1] * ratio)))), getattr(ljqCtrl.Image, 'LANCZOS', 1))",
  "scale_x = img.size[0] / float(reg_w) if reg_w else 1.0",
  "scale_y = img.size[1] / float(reg_h) if reg_h else 1.0",
  "import io",
  "buf = io.BytesIO()",
  "fmt = str(ARGS.get('format') or 'jpeg').lower()",
  "if fmt == 'png':",
  "    img.save(buf, format='PNG', compress_level=1)",
  "    mime_type = 'image/png'",
  "else:",
  "    q = max(40, min(95, int(ARGS.get('quality') or 85)))",
  "    (img if img.mode == 'RGB' else img.convert('RGB')).save(buf, format='JPEG', quality=q)",
  "    mime_type = 'image/jpeg'",
  "raw_bytes = buf.getvalue()",
  "b64 = base64.b64encode(raw_bytes).decode('ascii')",
  "ox, oy = ljqCtrl.ClientOrigin(hwnd)",
  "out({**{'ok': True, 'hwnd': hwnd, 'width': img.size[0], 'height': img.size[1], 'client_width': client_w, 'client_height': client_h, 'offset': [ox_reg, oy_reg], 'region_size': [reg_w, reg_h], 'scale': round(scale_x, 6), 'scale_x': round(scale_x, 6), 'scale_y': round(scale_y, 6), 'mime_type': mime_type, 'image_bytes': len(raw_bytes), 'png_bytes': len(raw_bytes), 'b64_bytes': len(b64), 'origin': [ox, oy], 'title': ljqCtrl.win32gui.GetWindowText(hwnd), 'mode': mode, 'restored': restored, 'fg_ok': fg_ok, 'fg_title': fg_title, 'image_b64': b64, 'png_b64': b64}, **matches_payload(matches)})"
].join("\n");

export const OP_CLICK = [
  "hwnd, matches = resolve_info(ARGS['window'])",
  "ljqCtrl.Activate(hwnd)",
  "ox, oy = ljqCtrl.ClientOrigin(hwnd)",
  "x, y = ox + int(ARGS['x']), oy + int(ARGS['y'])",
  "title = ljqCtrl.win32gui.GetWindowText(hwnd)",
  "raw_btn = str(ARGS.get('button') or 'left').lower()",
  "is_double = raw_btn == 'double'",
  "btn = 'left' if is_double else raw_btn",
  "report = ljqCtrl.Click(x, y, hwnd=hwnd, double=is_double, button=btn, modifiers=ARGS.get('modifiers') or None)",
  "report['title'] = title",
  "report['hwnd'] = hwnd",
  "report['client'] = [int(ARGS['x']), int(ARGS['y'])]",
  "report['client_size'] = list(ljqCtrl.ClientSize(hwnd))",
  "report.update(matches_payload(matches))",
  "out(report)"
].join("\n");

export const OP_TYPE = [
  "hwnd, matches = resolve_info(ARGS['window']) if ARGS.get('window') is not None else (None, [])",
  "if hwnd and ARGS.get('x') is not None and ARGS.get('y') is not None:",
  "    ljqCtrl.Activate(hwnd)",
  "    ox, oy = ljqCtrl.ClientOrigin(hwnd)",
  "    c = ljqCtrl.Click(ox + int(ARGS['x']), oy + int(ARGS['y']), hwnd=hwnd, fast_check=True)",
  "    if not c.get('ok'):",
  "        out({**c, 'hwnd': hwnd, **matches_payload(matches)})",
  "        raise SystemExit(0)",
  "refused = ljqCtrl.ForegroundGuard(hwnd, '输入') if hwnd else None",
  "if refused:",
  "    out({**refused, 'hwnd': hwnd, **matches_payload(matches)})",
  "else:",
  "    import time as _t",
  "    if ARGS.get('clear'):",
  "        ljqCtrl.Press('ctrl+a'); _t.sleep(0.02); ljqCtrl.Press('backspace'); _t.sleep(0.02)",
  "    res = ljqCtrl.type_text(ARGS['text'], method=str(ARGS.get('method') or 'auto'), restore_clipboard=True, hwnd=hwnd)",
  "    if ARGS.get('pressAfter'):",
  "        _t.sleep(0.03); ljqCtrl.Press(str(ARGS['pressAfter']))",
  "    bak = ljqCtrl.TryGetClipboardText() if False else None",
  "    out({**{'ok': True, 'typed': res['typed'], 'method': res['method'], 'clipboard_restored': res['clipboard_restored'], 'cleared': bool(ARGS.get('clear')), 'pressed_after': ARGS.get('pressAfter'), 'hwnd': hwnd, 'fg_title': ljqCtrl.Foreground()['title'], 'title': ljqCtrl.safe_title(hwnd) if hwnd else ljqCtrl.Foreground()['title']}, **matches_payload(matches)})"
].join("\n");

export const OP_PRESS = [
  "hwnd, matches = resolve_info(ARGS['window']) if ARGS.get('window') is not None else (None, [])",
  "refused = ljqCtrl.ForegroundGuard(hwnd, '发送按键') if hwnd else None",
  "if refused:",
  "    out({**refused, 'hwnd': hwnd, **matches_payload(matches)})",
  "else:",
  "    ljqCtrl.Press(ARGS['key'])",
  "    out({**{'ok': True, 'key': ARGS['key'], 'hwnd': hwnd, 'fg_title': ljqCtrl.Foreground()['title'], 'title': ljqCtrl.safe_title(hwnd) if hwnd else ljqCtrl.Foreground()['title']}, **matches_payload(matches)})"
].join("\n");

export const OP_INSPECT = [
  "import cu_worker",
  "out(cu_worker.op_inspect(ARGS))"
].join("\n");

export const OP_MOUSE = [
  "import cu_worker",
  "out(cu_worker.op_mouse(ARGS))"
].join("\n");

const OP_SCRIPTS: Record<string, string> = {
  windows: OP_WINDOWS,
  screenshot: OP_SCREENSHOT,
  click: OP_CLICK,
  type: OP_TYPE,
  press: OP_PRESS,
  inspect: OP_INSPECT,
  mouse: OP_MOUSE
};

export interface ComputerOperationOutcome {
  ok: boolean;
  error?: string;
  notes: string[];
  data?: Record<string, unknown>;
}

/**
 * Parse one-shot process output: `__CU__<json>` line is the result; runtime
 * diagnostics (`[Click check]`/`[Activate]`/`[GrabWindow]`/`[Guard]`/`[TIPS]`)
 * are collected verbatim as notes.
 */
export function parseComputerOutput(stdout: string, stderr: string): ComputerOperationOutcome {
  const notes: string[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (NOTE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
      notes.push(trimmed);
      continue;
    }
    if (trimmed.startsWith(CU_RESULT_MARKER)) {
      try {
        const parsed = JSON.parse(trimmed.slice(CU_RESULT_MARKER.length)) as Record<string, unknown>;
        return {
          ok: parsed.ok === true,
          error: typeof parsed.error === "string" ? parsed.error : undefined,
          notes,
          data: parsed
        };
      } catch {
        // fall through to no-marker error
      }
    }
  }
  const errTail = (stderr || stdout).split(/\r?\n/u).filter(Boolean).slice(-3).join(" | ");
  return { ok: false, error: errTail || "电脑控制脚本没有返回结果", notes };
}

/** Turn low-level failures into actionable guidance (missing python / deps / script). */
export function describeComputerSpawnFailure(error: unknown, scriptDirMissing: boolean): string {
  if (scriptDirMissing) {
    return "电脑控制脚本未找到：需要 computer-use skill 资产（ljqCtrl.py）。内置资产缺失请重装应用，或把 computer-use 目录放到全局技能目录 ~/.pi/agent/pidesktop-skills/ 或项目 .pidesktop-skills/。";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/ModuleNotFoundError: No module named '(win32\w+|PIL\w*)'/.test(message)) {
    return "缺少 Python 依赖：请先执行 pip install pywin32 pillow 后重试。";
  }
  if (/ModuleNotFoundError: No module named 'ljqCtrl'/.test(message)) {
    return "无法导入 ljqCtrl 模块：skill 资产目录不完整（缺 ljqCtrl.py）。";
  }
  if (/没有找到|not found|ENOENT|无法找到/i.test(message)) {
    return "未找到可用的 Python：请安装 Python 3.10+ 并确保 python 或 py 命令可用。";
  }
  return `电脑控制执行失败：${message}`;
}

interface ComputerExecuteContext {
  deps: ComputerToolDeps;
  spawn: PythonSpawn;
  detect: PythonDetector;
}

async function runComputerOperation(
  context: ComputerExecuteContext,
  opName: string,
  args: Record<string, unknown>,
  options: { interactive?: boolean } = {}
): Promise<ComputerOperationOutcome> {
  if (!context.deps.enabled()) throw new Error(DISABLED_TEXT);
  // 屏幕提示条：只在真正产生交互（click/type/press/mouse）时展示；
  // 后台只读观察（windows/inspect/screenshot）不打扰用户。
  if (options.interactive && context.deps.notify && args.window !== undefined && args.window !== null && String(args.window).trim()) {
    context.deps.notify(`AI 正在操作「${String(args.window)}」`);
  }
  const scriptDir = context.deps.locateScriptDir();
  if (!scriptDir) throw new Error(describeComputerSpawnFailure(undefined, true));

  const formatOutcome = (outcome: ComputerOperationOutcome): ComputerOperationOutcome => {
    if (!outcome.ok && outcome.error && /window not found|invalid hwnd/.test(outcome.error)) {
      return { ...outcome, error: `窗口未找到（${outcome.error}）。先调用 computer_windows 查看窗口列表并核对标题。` };
    }
    return outcome;
  };

  // 1) 测试显式注入 callWorker
  if (context.deps.callWorker) {
    try {
      return formatOutcome(await context.deps.callWorker(scriptDir, opName, args));
    } catch (error) {
      throw new Error(describeComputerSpawnFailure(error, false));
    }
  }

  const command = await context.detect();
  if (!command) throw new Error(describeComputerSpawnFailure(new Error("python not found"), false));

  // 2) 生产主通路：常驻 Python Worker（<5ms/次，保持 UIA/RapidOCR/@cN 热态）
  if (!context.deps.spawnPython && hasPersistentWorkerScript(scriptDir)) {
    try {
      return formatOutcome(await callPersistentComputerWorker(command, scriptDir, opName, args));
    } catch (error) {
      throw new Error(describeComputerSpawnFailure(error, false));
    }
  }

  // 3) 回退/单测通路：一次性 `-c` 脚本
  const opScript = OP_SCRIPTS[opName];
  if (!opScript) throw new Error(`未知操作: ${opName}`);
  try {
    const result = await context.spawn(command, buildComputerScript(scriptDir, opScript, args));
    return formatOutcome(parseComputerOutput(result.stdout, result.stderr));
  } catch (error) {
    throw new Error(describeComputerSpawnFailure(error, false));
  }
}

// ---------------------------------------------------------------- coordinate & formatting helpers

const WINDOW_PARAM = Type.Union([Type.String(), Type.Number()], { description: "标题子串或 hwnd" });

const WINDOWS_TOOL_TEXT = "枚举可见顶层窗口（hwnd/标题/客户区尺寸/最小化/前台）。只读。";
const INSPECT_TOOL_TEXT = "探测窗口控件树（UIA 优先，不足自动 OCR），返回 @cN 与客户区坐标。只读。";
const SCREENSHOT_TOOL_TEXT = "后台截窗口客户区（默认 JPEG/长边1600）。支持 region 局部放大与 annotate 叠加 @cN；click 直接用图坐标。只读。";
const CLICK_TOOL_TEXT = "点击控件（优先 ref=@cN 走 UIA）或截图坐标 x/y；支持 left/double/right/middle 与修饰键，带命中守卫。";
const TYPE_TOOL_TEXT = "向窗口输入文本（短单行用 Unicode 不动剪贴板；多行/长文用粘贴）。可先 ref/x,y 聚焦、clear 清空、pressAfter 收尾。";
const PRESS_TOOL_TEXT = "发送组合键（ctrl+s/enter/down/ctrl++/win+r 等），带前台守卫。";
const MOUSE_TOOL_TEXT = "滚轮滚动（scroll）、悬停（hover）或拖拽（drag），带命中守卫。";

export interface ScreenshotState {
  hwnd?: number;
  scale: number;
  scaleX?: number;
  scaleY?: number;
  clientW: number;
  clientH: number;
  offsetX?: number;
  offsetY?: number;
  regionW?: number;
  regionH?: number;
}

/**
 * 截图坐标 → 客户区物理坐标。
 * 兼容旧签名 `mapScreenshotPoint(x, y, scale)` 与新签名 `mapScreenshotPoint(x, y, state)`（支持分轴缩放 + 局部 region 偏移）。
 */
export function mapScreenshotPoint(
  x: number,
  y: number,
  scaleOrState: number | ScreenshotState | undefined
): { x: number; y: number } {
  if (typeof scaleOrState === "number" || scaleOrState === undefined) {
    const safe = typeof scaleOrState === "number" && Number.isFinite(scaleOrState) && scaleOrState > 0 ? scaleOrState : 1;
    return safe === 1 ? { x: Math.round(x), y: Math.round(y) } : { x: Math.round(x / safe), y: Math.round(y / safe) };
  }
  const ox = typeof scaleOrState.offsetX === "number" && Number.isFinite(scaleOrState.offsetX) ? scaleOrState.offsetX : 0;
  const oy = typeof scaleOrState.offsetY === "number" && Number.isFinite(scaleOrState.offsetY) ? scaleOrState.offsetY : 0;
  const rawX = scaleOrState.scaleX ?? scaleOrState.scale;
  const rawY = scaleOrState.scaleY ?? scaleOrState.scale;
  const safeX = typeof rawX === "number" && Number.isFinite(rawX) && rawX > 0 ? rawX : 1;
  const safeY = typeof rawY === "number" && Number.isFinite(rawY) && rawY > 0 ? rawY : 1;
  return {
    x: ox + (safeX === 1 ? Math.round(x) : Math.round(x / safeX)),
    y: oy + (safeY === 1 ? Math.round(y) : Math.round(y / safeY))
  };
}

export function describeWindowAmbiguity(data: Record<string, unknown>): string {
  const matches = typeof data.window_matches === "number" ? data.window_matches : 0;
  if (matches <= 1) return "";
  const candidates = Array.isArray(data.window_candidates) ? (data.window_candidates as Record<string, unknown>[]) : [];
  const list = candidates.map((item) => `hwnd=${String(item.hwnd)}「${String(item.title)}」`).join("、");
  return `⚠️ 窗口标题匹配到 ${matches} 个候选（${list}），本次用的是最上层的 hwnd=${String(data.hwnd ?? "?")}；如果不是目标窗口，请把 window 改成 hwnd 再试。`;
}

interface ClickReportView {
  window: string;
  x?: unknown;
  y?: unknown;
  ref?: unknown;
  control?: unknown;
  mode?: unknown;
  pattern?: unknown;
  button?: unknown;
  double?: boolean;
  screen?: unknown;
  title?: unknown;
  hitOk?: boolean;
  hitTitle?: unknown;
  hitSameApp?: boolean;
  inClient?: boolean;
  fgOk?: boolean;
  fgTitle?: unknown;
  fgSameApp?: boolean;
  clientChanged?: boolean;
  clientDiffRatio?: unknown;
  clientChangeSource?: unknown;
  roiChanged?: boolean;
  focusChanged?: boolean;
  verdict?: unknown;
  advice?: unknown;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
  clientX?: unknown;
  clientY?: unknown;
}

function verdictIcon(ok: boolean | undefined): string {
  return ok === false ? "⚠️" : ok === true ? "✓" : "?";
}

export function describeClickReport(report: ClickReportView): string {
  const title = String(report.title ?? report.window ?? "");
  if (report.mode === "uia_pattern") {
    const refLabel = report.ref ? `${String(report.ref)} ` : "";
    const ctrlLabel = report.control ? `「${String(report.control)}」` : "";
    const lines = [`已通过 UIA ${String(report.pattern ?? "Invoke")} 触发「${title}」${refLabel}${ctrlLabel}（免坐标直达）。`];
    if (typeof report.advice === "string" && report.advice) lines.push(`- 结论：${report.advice}`);
    return lines.join("\n");
  }
  const btn = String(report.button ?? "left").toLowerCase();
  const action = report.double ? "已双击" : btn === "right" ? "已右键点击" : btn === "middle" ? "已中键点击" : "已点击";
  const client = `${String(report.x ?? "?")}, ${String(report.y ?? "?")}`;
  const screen = Array.isArray(report.screen) ? (report.screen as number[]).join(", ") : "?";
  const mapped = (typeof report.scale === "number" && report.scale !== 1) || (typeof report.offsetX === "number" && report.offsetX !== 0) || (typeof report.offsetY === "number" && report.offsetY !== 0);
  const point = report.ref
    ? `控件 ${String(report.ref)}${report.control ? `「${String(report.control)}」` : ""} → 客户区 (${String(report.clientX ?? "?")}, ${String(report.clientY ?? "?")})`
    : mapped
      ? `截图坐标 (${client}) × ${String(report.scale ?? 1)}${report.offsetX || report.offsetY ? ` + (${String(report.offsetX ?? 0)}, ${String(report.offsetY ?? 0)})` : ""} → 客户区 (${String(report.clientX ?? "?")}, ${String(report.clientY ?? "?")})`
      : `客户区 (${client})`;
  const lines = [`${action}「${title}」${point} → 屏幕 (${screen})。`];
  const hit = report.hitOk === false
    ? `⚠️ 该坐标上的顶层窗口是「${String(report.hitTitle ?? "?")}」，不是目标窗口`
    : report.hitSameApp
      ? `${verdictIcon(true)} 命中同应用弹出层「${String(report.hitTitle ?? "")}」`
      : `${verdictIcon(true)} 命中目标窗口`;
  lines.push(`- 命中：${hit}`);
  const change = report.clientChanged === undefined
    ? "未测"
    : report.clientChanged
      ? `有（客户区变化 ${report.clientDiffRatio === undefined ? "?" : String(report.clientDiffRatio)}${report.clientChangeSource === "printwindow" ? "，后台渲染对比确认" : ""}）`
      : `无（客户区变化 ${report.clientDiffRatio === undefined ? "0" : String(report.clientDiffRatio)}）`;
  const roi = report.roiChanged === undefined ? "未测" : report.roiChanged ? "有" : "无";
  const focusNote = report.focusChanged ? "；焦点/光标已切换" : "";
  lines.push(`- 变化：客户区 ${change}；光标局部 ${roi}${focusNote}`);
  lines.push(report.fgOk === false
    ? `- 前台：⚠️ 焦点在「${String(report.fgTitle ?? "?")}」（不是目标窗口）——后续电脑键盘会落到它那里，需要键盘时先 Activate`
    : report.fgSameApp
      ? `- 前台：${verdictIcon(true)} 同应用子窗口「${String(report.fgTitle ?? title)}」`
      : `- 前台：${verdictIcon(true)}「${String(report.fgTitle ?? title)}」`);
  if (typeof report.advice === "string" && report.advice) lines.push(`- 结论：${report.advice}`);
  return lines.join("\n");
}

function formatInspectItems(items: Record<string, unknown>[], limit = 80): string {
  const shown = items.slice(0, limit);
  const lines = shown.map((it) => {
    const ref = String(it.ref ?? "?");
    const role = String(it.role ?? "Item");
    const name = String(it.name ?? "").replace(/\s+/gu, " ").trim();
    const val = it.value ? ` val=${JSON.stringify(String(it.value).slice(0, 40))}` : "";
    const disabled = it.enabled === false ? " [禁用]" : "";
    const center = Array.isArray(it.center) ? `(${String(it.center[0])}, ${String(it.center[1])})` : "";
    const rect = Array.isArray(it.rect) ? `[${(it.rect as number[]).join(",")}]` : "";
    return `${ref} [${role}] ${name ? JSON.stringify(name) : "(无名)"}${val}${disabled} 中心${center} 框${rect}`;
  });
  if (items.length > limit) lines.push(`... 还有 ${items.length - limit} 项（可传 query 过滤）`);
  return lines.join("\n");
}

export function buildComputerTools(deps: ComputerToolDeps): ToolDefinition[] {
  const spawn = deps.spawnPython ?? defaultSpawnPython;
  const detect = createPythonDetector(spawn);
  const context: ComputerExecuteContext = { deps, spawn, detect };

  // 按 hwnd 与窗口名别名双键记忆最近一张截图（彻底修复切用 hwnd / 标题变动后缩放比例丢失）
  const screenshotStates = new Map<string, ScreenshotState>();
  const stateKey = (window: unknown): string => String(window ?? "").trim().toLowerCase();

  const rememberScreenshot = (requestedWindow: unknown, data: Record<string, unknown>): ScreenshotState => {
    const width = Number(data.width ?? 0);
    const height = Number(data.height ?? 0);
    const clientW = typeof data.client_width === "number" ? data.client_width : width;
    const clientH = typeof data.client_height === "number" ? data.client_height : height;
    const offset = Array.isArray(data.offset) ? (data.offset as number[]) : [0, 0];
    const regionSize = Array.isArray(data.region_size) ? (data.region_size as number[]) : [clientW, clientH];
    const scale = typeof data.scale === "number" ? data.scale : 1;
    const scaleX = typeof data.scale_x === "number" ? data.scale_x : scale;
    const scaleY = typeof data.scale_y === "number" ? data.scale_y : scale;
    const hwnd = typeof data.hwnd === "number" ? data.hwnd : undefined;
    const state: ScreenshotState = {
      hwnd,
      scale,
      scaleX,
      scaleY,
      clientW,
      clientH,
      offsetX: Number(offset[0] ?? 0),
      offsetY: Number(offset[1] ?? 0),
      regionW: Number(regionSize[0] ?? clientW),
      regionH: Number(regionSize[1] ?? clientH)
    };
    const reqKey = stateKey(requestedWindow);
    if (reqKey) screenshotStates.set(reqKey, state);
    if (hwnd !== undefined) screenshotStates.set(String(hwnd), state);
    const titleKey = stateKey(data.title);
    if (titleKey) screenshotStates.set(titleKey, state);
    return state;
  };

  const lookupScreenshotState = (windowArg: unknown): ScreenshotState | undefined => {
    const key = stateKey(windowArg);
    if (!key) return undefined;
    return screenshotStates.get(key);
  };

  const formatScreenshotAttachment = async (
    requestedWindow: unknown,
    shot: Record<string, unknown>,
    maxWidthRequested?: unknown
  ): Promise<{ text: string; imagePart?: { type: "image"; data: string; mimeType: "image/png" | "image/jpeg" }; details: Record<string, unknown> }> => {
    const width = shot.width;
    const height = shot.height;
    const origin = Array.isArray(shot.origin) ? (shot.origin as number[]).join(", ") : "?";
    const title = String(shot.title ?? "");
    const fgOk = shot.fg_ok !== false;
    const fgTitle = String(shot.fg_title ?? "");
    const mode = String(shot.mode ?? "foreground");
    const restored = shot.restored === true;
    const mimeType: "image/png" | "image/jpeg" = shot.mime_type === "image/jpeg" ? "image/jpeg" : "image/png";
    const imgB64 = typeof shot.image_b64 === "string"
      ? (shot.image_b64 as string)
      : typeof shot.png_b64 === "string"
        ? (shot.png_b64 as string)
        : "";
    const rawBytes = typeof shot.image_bytes === "number" ? shot.image_bytes : typeof shot.png_bytes === "number" ? shot.png_bytes : 0;
    const b64Bytes = typeof shot.b64_bytes === "number" && shot.b64_bytes > 0
      ? shot.b64_bytes
      : imgB64.length > 0
        ? imgB64.length
        : Math.ceil((rawBytes * 4) / 3);

    const state = rememberScreenshot(requestedWindow, shot);
    let savedPath: string | undefined;
    if (imgB64 && deps.saveScreenshot && deps.workspace()) {
      try {
        savedPath = await deps.saveScreenshot(imgB64, mimeType);
      } catch {
        // persistence is best-effort
      }
    }

    const how = mode === "background" ? "后台渲染截图，未抢占前台" : "前台截图，已激活窗口";
    const restoreNote = restored ? "窗口原本最小化，已恢复显示。" : "";
    const regionNote = (state.offsetX || state.offsetY || state.regionW !== state.clientW || state.regionH !== state.clientH)
      ? `局部区域 [${state.offsetX ?? 0}, ${state.offsetY ?? 0}, ${state.regionW ?? state.clientW}, ${state.regionH ?? state.clientH}]（客户区 ${state.clientW}×${state.clientH}），`
      : "";
    const scaleNote = state.scale !== 1
      ? `已按长边 ${String(maxWidthRequested ?? Math.max(Number(width ?? 0), Number(height ?? 0)))} 缩放到 ${String(width)}×${String(height)}（${String(state.scale)}×，客户区 ${String(state.clientW)}×${String(state.clientH)}）：computer_click 仍直接传这张图上的坐标，工具会自动换算。`
      : "";
    const oversizeNote = b64Bytes > REQUEST_IMAGE_B64_LIMIT_BYTES
      ? `⚠️ 这张图 base64 约 ${String(Math.round((b64Bytes / 1024 / 1024) * 10) / 10)} MB，超过请求层单图预算（1.5MB），上游会再压一次——点击坐标会偏。请改用 format="jpeg" 或 maxWidth=1600 重新截图。`
      : "";
    const fgWarning = fgOk
      ? ""
      : `⚠️ 截图时前台是「${fgTitle}」不是目标窗口「${title}」——前台截图拿到的是**别的窗口的画面**。先重新 computer_screenshot 确认，不要基于这张图算坐标。`;
    const annotatedItems = Array.isArray(shot.annotated_items) ? (shot.annotated_items as Record<string, unknown>[]) : undefined;
    const annotateNote = annotatedItems
      ? annotatedItems.length > 0
        ? `\n已叠加 @cN 编号框（来源 ${String(shot.annotate_source ?? "auto")}，共 ${annotatedItems.length} 个），可直接用 computer_click { window, ref: "@cN" }：\n${formatInspectItems(annotatedItems, 50)}`
        : "\n（未能自动检出可标注控件，请直接用截图坐标点击或改用 computer_inspect）"
      : "";
    const ambiguity = describeWindowAmbiguity(shot);
    const text = `${fgWarning ? `${fgWarning}\n` : ""}${oversizeNote ? `${oversizeNote}\n` : ""}已截取窗口「${title}」（${regionNote}${String(width)}×${String(height)}，${mimeType === "image/jpeg" ? "JPEG" : "PNG"}，${how}）。${restoreNote}${scaleNote}点击坐标就用这张截图的坐标系：computer_click { window, x, y }。${savedPath ? `截图已保存到 ${savedPath}；` : ""}当前模型不支持图片输入时可调用 recognize_images 工具${savedPath ? "识别该文件" : "识别截图"}。客户区屏幕原点：(${origin})。${annotateNote}${ambiguity ? `\n${ambiguity}` : ""}`;
    return {
      text,
      imagePart: imgB64 ? { type: "image" as const, data: imgB64, mimeType } : undefined,
      details: { width, height, scale: state.scale, mimeType, ...(savedPath ? { savedPath } : {}) }
    };
  };

  const attachAfterScreenshot = async (
    requestedWindow: unknown,
    data: Record<string, unknown>,
    baseText: string,
    baseDetails: Record<string, unknown> = {}
  ) => {
    const afterShot = data.after_screenshot;
    if (afterShot && typeof afterShot === "object") {
      const formatted = await formatScreenshotAttachment(requestedWindow, afterShot as Record<string, unknown>);
      return {
        content: [
          { type: "text" as const, text: `${baseText}\n\n[操作后截图]\n${formatted.text}` },
          ...(formatted.imagePart ? [formatted.imagePart] : [])
        ],
        details: { ...baseDetails, ...formatted.details }
      };
    }
    const errNote = typeof data.after_screenshot_error === "string" ? `\n（操作后截图失败：${data.after_screenshot_error}）` : "";
    return { content: [{ type: "text" as const, text: `${baseText}${errNote}` }], details: baseDetails };
  };

  const windows = defineTool({
    name: "computer_windows",
    label: "枚举桌面窗口",
    description: WINDOWS_TOOL_TEXT,
    promptSnippet: "computer_windows: 枚举本机可见桌面窗口与 hwnd",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: "标题/类名过滤" }))
    }),
    async execute(_id, params) {
      const outcome = await runComputerOperation(context, "windows", { query: params?.query });
      if (!outcome.ok) throw new Error(outcome.error);
      const windowsList = Array.isArray(outcome.data?.windows) ? (outcome.data!.windows as Record<string, unknown>[]) : [];
      const lines = windowsList.map((item) => {
        const fg = item.foreground ? " · 前台" : "";
        const pid = item.pid === undefined ? "" : ` · pid ${String(item.pid)}`;
        const minimized = item.minimized === true;
        const size = minimized
          ? `已最小化 · 窗口 ${String(item.w)}×${String(item.h)}`
          : `客户区 ${String(item.client_w)}×${String(item.client_h)} · 窗口 ${String(item.w)}×${String(item.h)}`;
        return `hwnd=${String(item.hwnd)} [${String(item.class)}] ${String(item.title).slice(0, 48)} (${size})${fg}${pid}`;
      });
      const total = typeof outcome.data?.total === "number" ? String(outcome.data.total) : "?";
      const hint = "\n下一步：原生/办公应用优先 computer_inspect 拿 @cN 免坐标操作；视觉画面用 computer_screenshot。";
      return { content: [{ type: "text" as const, text: `可见窗口 ${total} 个（列出 ${lines.length} 个）：\n${lines.join("\n")}${hint}` }], details: {} };
    }
  });

  const screenshot = defineTool({
    name: "computer_screenshot",
    label: "窗口截图",
    description: SCREENSHOT_TOOL_TEXT,
    promptSnippet: "computer_screenshot: 后台截取窗口画面（支持局部放大与 @cN 标注）",
    parameters: Type.Object({
      window: WINDOW_PARAM,
      maxWidth: Type.Optional(Type.Number({ minimum: 0, maximum: 4096, description: "长边上限（默认1600，0=原图）" })),
      format: Type.Optional(Type.Union([Type.Literal("jpeg"), Type.Literal("png")], { description: "jpeg（默认）/png" })),
      region: Type.Optional(Type.Array(Type.Number(), { minItems: 4, maxItems: 4, description: "局部裁剪 [x,y,w,h]" })),
      annotate: Type.Optional(Type.Boolean({ description: "叠加 @cN 标注" }))
    }),
    async execute(_id, params) {
      const outcome = await runComputerOperation(context, "screenshot", {
        window: params?.window,
        maxWidth: params?.maxWidth,
        format: params?.format,
        region: params?.region,
        annotate: params?.annotate
      });
      if (!outcome.ok) throw new Error(outcome.error);
      const formatted = await formatScreenshotAttachment(params?.window, outcome.data ?? {}, params?.maxWidth);
      return {
        content: [
          { type: "text" as const, text: formatted.text },
          ...(formatted.imagePart ? [formatted.imagePart] : [])
        ],
        details: formatted.details
      };
    }
  });

  const click = defineTool({
    name: "computer_click",
    label: "桌面点击",
    description: CLICK_TOOL_TEXT,
    promptSnippet: "computer_click: 按 @cN 引用或截图坐标点击窗口控件",
    parameters: Type.Object({
      window: WINDOW_PARAM,
      ref: Type.Optional(Type.String({ description: "@cN 控件引用" })),
      x: Type.Optional(Type.Number({ description: "截图 X" })),
      y: Type.Optional(Type.Number({ description: "截图 Y" })),
      button: Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("double"), Type.Literal("right"), Type.Literal("middle")], { description: "默认 left" })),
      modifiers: Type.Optional(Type.Array(Type.String(), { description: "修饰键如 ['ctrl']" })),
      screenshotAfter: Type.Optional(Type.Boolean({ description: "操作后附截图" }))
    }),
    async execute(_id, params) {
      const hasRef = typeof params?.ref === "string" && params.ref.trim().length > 0;
      const state = lookupScreenshotState(params?.window);
      let point: { x: number; y: number } | undefined;
      if (!hasRef) {
        if (typeof params?.x !== "number" || typeof params?.y !== "number") {
          throw new Error("computer_click 需要传 ref（如 @c3）或坐标 (x, y)");
        }
        point = mapScreenshotPoint(params.x, params.y, state);
      }
      const outcome = await runComputerOperation(context, "click", {
        window: params?.window,
        ...(hasRef ? { ref: params?.ref } : { x: point!.x, y: point!.y }),
        button: params?.button,
        modifiers: params?.modifiers,
        screenshotAfter: params?.screenshotAfter
      }, { interactive: true });

      const mappingText = hasRef
        ? `控件 ${String(params?.ref)}`
        : state && (state.scale !== 1 || state.offsetX || state.offsetY)
          ? `截图 (${String(params?.x)}, ${String(params?.y)}) × ${String(state.scale)} → 客户区 (${point!.x}, ${point!.y})`
          : `客户区 (${point!.x}, ${point!.y})`;

      if (outcome.data?.verdict === "refused_hit") {
        const notes = outcome.notes.length ? `\n\n诊断输出：\n${outcome.notes.join("\n")}` : "";
        const screen = Array.isArray(outcome.data?.screen) ? (outcome.data!.screen as number[]).join(", ") : "?";
        const mapping = `坐标映射：${mappingText} → 屏幕 (${screen})。\n`;
        throw new Error(`${mapping}${outcome.error ?? "点击已被安全守卫拦下"}${notes}`);
      }
      if (!outcome.ok) throw new Error(outcome.error);
      const data = outcome.data ?? {};
      const notes = outcome.notes.length ? `\n\n诊断输出：\n${outcome.notes.join("\n")}` : "";
      const verdict = String(data.verdict ?? "");
      const tail = verdict === "changed" && !params?.screenshotAfter
        ? "\n关键动作建议再用 computer_screenshot 确认效果。"
        : "";
      const size = Array.isArray(data.client_size) ? (data.client_size as unknown[]).map(Number) : undefined;
      const sizeNote = !hasRef && state && size && size.length === 2 && (state.clientW !== size[0] || state.clientH !== size[1])
        ? `⚠️ 窗口自上次截图后尺寸变了（${state.clientW}×${state.clientH} → ${String(size[0])}×${String(size[1])}）：坐标可能已偏移，建议重新截图再点。`
        : "";
      const ambiguity = describeWindowAmbiguity(data);
      const clientCoord = Array.isArray(data.client) ? (data.client as number[]) : undefined;
      const text = `${
        describeClickReport({
          window: String(params?.window ?? ""),
          x: params?.x,
          y: params?.y,
          ref: data.ref ?? params?.ref,
          control: data.control,
          mode: data.mode,
          pattern: data.pattern,
          button: params?.button,
          double: params?.button === "double",
          screen: data.screen,
          title: data.title,
          hitOk: data.hit_ok as boolean | undefined,
          hitTitle: data.hit_title,
          hitSameApp: data.hit_same_app as boolean | undefined,
          inClient: data.in_client as boolean | undefined,
          fgOk: data.fg_ok as boolean | undefined,
          fgTitle: data.fg_title_after,
          fgSameApp: data.fg_same_app as boolean | undefined,
          clientChanged: data.client_changed as boolean | undefined,
          clientDiffRatio: data.client_diff_ratio,
          clientChangeSource: data.client_change_source,
          roiChanged: data.roi_changed as boolean | undefined,
          focusChanged: data.focus_changed as boolean | undefined,
          verdict: data.verdict,
          advice: data.advice,
          scale: hasRef ? 1 : state?.scale,
          offsetX: hasRef ? 0 : state?.offsetX,
          offsetY: hasRef ? 0 : state?.offsetY,
          clientX: point?.x ?? clientCoord?.[0],
          clientY: point?.y ?? clientCoord?.[1]
        })
      }${tail}${sizeNote ? `\n${sizeNote}` : ""}${ambiguity ? `\n${ambiguity}` : ""}${notes}`;
      return attachAfterScreenshot(params?.window, data, text);
    }
  });

  const type = defineTool({
    name: "computer_type",
    label: "桌面输入文本",
    description: TYPE_TOOL_TEXT,
    promptSnippet: "computer_type: 向窗口输入框填入文本（可先聚焦/清空/自动回车）",
    parameters: Type.Object({
      text: Type.String({ description: "输入文本" }),
      window: Type.Optional(WINDOW_PARAM),
      ref: Type.Optional(Type.String({ description: "先聚焦 @cN" })),
      x: Type.Optional(Type.Number({ description: "先点截图 X" })),
      y: Type.Optional(Type.Number({ description: "先点截图 Y" })),
      clear: Type.Optional(Type.Boolean({ description: "先 Ctrl+A 清空" })),
      pressAfter: Type.Optional(Type.String({ description: "收尾键如 enter" })),
      method: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("unicode"), Type.Literal("paste")], { description: "auto/unicode/paste" })),
      screenshotAfter: Type.Optional(Type.Boolean({ description: "操作后附截图" }))
    }),
    async execute(_id, params) {
      const hasRef = typeof params?.ref === "string" && params.ref.trim().length > 0;
      const hasXY = typeof params?.x === "number" && typeof params?.y === "number";
      const state = hasXY ? lookupScreenshotState(params?.window) : undefined;
      const mapped = hasXY ? mapScreenshotPoint(params!.x!, params!.y!, state) : undefined;
      const outcome = await runComputerOperation(context, "type", {
        text: params?.text,
        window: params?.window,
        ...(hasRef ? { ref: params?.ref } : {}),
        ...(mapped ? { x: mapped.x, y: mapped.y } : {}),
        clear: params?.clear,
        pressAfter: params?.pressAfter,
        method: params?.method,
        screenshotAfter: params?.screenshotAfter
      }, { interactive: true });

      if (outcome.data?.verdict === "refused_hit") {
        const notes = outcome.notes.length ? `\n\n诊断输出：\n${outcome.notes.join("\n")}` : "";
        throw new Error(`${String(outcome.error ?? "聚焦点击被命中守卫拦下")}${notes}`);
      }
      if (outcome.data?.verdict === "refused_foreground") {
        const notes = outcome.notes.length ? `\n\n诊断输出：\n${outcome.notes.join("\n")}` : "";
        throw new Error(`${String(outcome.error ?? outcome.data?.advice ?? "目标窗口没能切到前台，已拒绝输入")}${notes}`);
      }
      if (!outcome.ok) throw new Error(outcome.error);
      const data = outcome.data ?? {};
      const target = String(data.fg_title ?? "");
      const methodLabel = data.method === "unicode"
        ? "（Unicode 直输，未动剪贴板）"
        : data.clipboard_restored === false
          ? "（剪贴板原本不是文本，未恢复）"
          : "（剪贴板已恢复）";
      const extras = [
        data.clicked ? "已先聚焦输入框" : "",
        data.cleared ? "已清空原内容" : "",
        data.pressed_after ? `并发送 ${String(data.pressed_after)}` : ""
      ].filter(Boolean).join("、");
      const ambiguity = describeWindowAmbiguity(data);
      const text = `已向${target ? `「${target}」` : "当前前台窗口"}输入 ${String(data.typed ?? String(params?.text ?? "").length)} 个字符${methodLabel}${extras ? `；${extras}` : ""}。${params?.screenshotAfter ? "" : "验证：截图确认文本已进入输入框。"}${ambiguity ? `\n${ambiguity}` : ""}`;
      return attachAfterScreenshot(params?.window, data, text);
    }
  });

  const press = defineTool({
    name: "computer_press",
    label: "桌面按键",
    description: PRESS_TOOL_TEXT,
    promptSnippet: "computer_press: 向窗口发送快捷键或方向/功能键",
    parameters: Type.Object({
      key: Type.String({ description: "组合键如 ctrl+s/enter/down" }),
      window: Type.Optional(WINDOW_PARAM),
      screenshotAfter: Type.Optional(Type.Boolean({ description: "操作后附截图" }))
    }),
    async execute(_id, params) {
      const outcome = await runComputerOperation(context, "press", {
        key: params?.key,
        window: params?.window,
        screenshotAfter: params?.screenshotAfter
      }, { interactive: true });
      if (outcome.data?.verdict === "refused_foreground") {
        const notes = outcome.notes.length ? `\n\n诊断输出：\n${outcome.notes.join("\n")}` : "";
        throw new Error(`${String(outcome.error ?? outcome.data?.advice ?? "目标窗口没能切到前台，已拒绝发送按键")}${notes}`);
      }
      if (!outcome.ok) throw new Error(outcome.error);
      const data = outcome.data ?? {};
      const target = String(data.fg_title ?? "");
      const ambiguity = describeWindowAmbiguity(data);
      const text = `已发送按键 ${String(params?.key)}${target ? `（前台「${target}」）` : ""}。${params?.screenshotAfter ? "" : "验证：截图确认按键效果（弹窗/保存/导航等）。"}${ambiguity ? `\n${ambiguity}` : ""}`;
      return attachAfterScreenshot(params?.window, data, text);
    }
  });

  const inspect = defineTool({
    name: "computer_inspect",
    label: "探测窗口控件",
    description: INSPECT_TOOL_TEXT,
    promptSnippet: "computer_inspect: 探测窗口 UIA/OCR 控件树并分配 @cN 引用",
    parameters: Type.Object({
      window: WINDOW_PARAM,
      mode: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("uia"), Type.Literal("ocr")], { description: "auto（默认）/uia/ocr" })),
      query: Type.Optional(Type.String({ description: "名称/类型过滤" })),
      interactiveOnly: Type.Optional(Type.Boolean({ description: "默认 true" }))
    }),
    async execute(_id, params) {
      const outcome = await runComputerOperation(context, "inspect", {
        window: params?.window,
        mode: params?.mode,
        query: params?.query,
        interactiveOnly: params?.interactiveOnly
      });
      if (!outcome.ok) throw new Error(outcome.error);
      const data = outcome.data ?? {};
      const title = String(data.title ?? "");
      const source = String(data.source ?? "none");
      const items = Array.isArray(data.items) ? (data.items as Record<string, unknown>[]) : [];
      const warnings = [
        typeof data.uia_error === "string" && data.uia_error ? `UIA: ${data.uia_error}` : "",
        typeof data.ocr_error === "string" && data.ocr_error ? `OCR: ${data.ocr_error}` : ""
      ].filter(Boolean);
      const ambiguity = describeWindowAmbiguity(data);
      const body = items.length > 0
        ? formatInspectItems(items, 80)
        : `未探测到可交互控件${warnings.length ? `（${warnings.join("；")}）` : ""}。建议改用 computer_screenshot 视觉定位。`;
      const hint = items.length > 0
        ? "\n下一步：直接传 ref（如 computer_click { window, ref: \"@c1\" } 或 computer_type { window, ref: \"@c2\", text: \"...\" }）免估坐标操作。"
        : "";
      const text = `窗口「${title}」(hwnd=${String(data.hwnd ?? "?")}) 控件探测完成（来源：${source}，共 ${items.length} 项）：\n${body}${hint}${ambiguity ? `\n${ambiguity}` : ""}`;
      return { content: [{ type: "text" as const, text }], details: { source, count: items.length, hwnd: data.hwnd } };
    }
  });

  const mouse = defineTool({
    name: "computer_mouse",
    label: "桌面滚轮/悬停/拖拽",
    description: MOUSE_TOOL_TEXT,
    promptSnippet: "computer_mouse: 在窗口内滚轮滚动、悬停展开或拖拽",
    parameters: Type.Object({
      window: WINDOW_PARAM,
      action: Type.Union([Type.Literal("scroll"), Type.Literal("hover"), Type.Literal("drag")]),
      direction: Type.Optional(Type.Union([Type.Literal("up"), Type.Literal("down"), Type.Literal("left"), Type.Literal("right")], { description: "scroll 方向" })),
      amount: Type.Optional(Type.Number({ minimum: 1, maximum: 30, description: "滚轮格数（默认3）" })),
      ref: Type.Optional(Type.String({ description: "起点 @cN" })),
      x: Type.Optional(Type.Number({ description: "起点 X" })),
      y: Type.Optional(Type.Number({ description: "起点 Y" })),
      toRef: Type.Optional(Type.String({ description: "drag 终点 @cN" })),
      toX: Type.Optional(Type.Number({ description: "drag 终点 X" })),
      toY: Type.Optional(Type.Number({ description: "drag 终点 Y" })),
      screenshotAfter: Type.Optional(Type.Boolean({ description: "操作后附截图" }))
    }),
    async execute(_id, params) {
      const state = lookupScreenshotState(params?.window);
      const startPt = (typeof params?.x === "number" && typeof params?.y === "number")
        ? mapScreenshotPoint(params.x, params.y, state)
        : undefined;
      const endPt = (typeof params?.toX === "number" && typeof params?.toY === "number")
        ? mapScreenshotPoint(params.toX, params.toY, state)
        : undefined;
      const outcome = await runComputerOperation(context, "mouse", {
        window: params?.window,
        action: params?.action,
        direction: params?.direction,
        amount: params?.amount,
        ref: params?.ref,
        ...(startPt ? { x: startPt.x, y: startPt.y } : {}),
        toRef: params?.toRef,
        ...(endPt ? { toX: endPt.x, toY: endPt.y } : {}),
        screenshotAfter: params?.screenshotAfter
      }, { interactive: true });

      if (outcome.data?.verdict === "refused_hit") {
        const notes = outcome.notes.length ? `\n\n诊断输出：\n${outcome.notes.join("\n")}` : "";
        throw new Error(`${String(outcome.error ?? "鼠标操作被命中守卫拦下")}${notes}`);
      }
      if (!outcome.ok) throw new Error(outcome.error);
      const data = outcome.data ?? {};
      const title = String(data.title ?? params?.window ?? "");
      const action = String(data.action ?? params?.action ?? "scroll");
      const summary = action === "scroll"
        ? `已在「${title}」向 ${String(data.direction ?? params?.direction ?? "down")} 滚动 ${String(data.amount ?? params?.amount ?? 3)} 格。`
        : action === "drag"
          ? `已在「${title}」拖拽完成。`
          : `已悬停在「${title}」目标位置。`;
      const ambiguity = describeWindowAmbiguity(data);
      return attachAfterScreenshot(params?.window, data, `${summary}${ambiguity ? `\n${ambiguity}` : ""}`);
    }
  });

  // 保持前 5 项顺序与历史一致，新增 inspect/mouse 追加在末尾
  return [windows, screenshot, click, type, press, inspect, mouse];
}
