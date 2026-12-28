import { createContext, Script, type Context as VmContext } from "node:vm";
import type { DesktopHelperOutcome } from "./computer-worker.js";
import {
  locateVisualTargetCascade,
  parseObserveItems,
  type CascadeLocateResult,
  type ComputerGroundingDeps
} from "./computer-grounding.js";

/**
 * M3-2 桌面代码编排执行器（`computer_run_code`，灵感来自 DeepSeek Harness `cua_run_code`）。
 *
 * 设计要点：
 * 1. 基于 Node 内置 `node:vm` 的每会话持久沙箱（零外部依赖、亚毫秒启动、`state` 跨轮保留变量）；
 * 2. 沙箱内绝不暴露 `require` / `process` / `fs` / `fetch` / `child_process`，仅暴露冻结的 `desktop` SDK、`state`、`inspect()` 与 `console`；
 * 3. **零权限旁路**：脚本内每一次 `desktop.observe/act/window/wait/launch/locate` 都经过与普通 `computer_*` 完全一致的
 *    `authorize(toolName, args)` 权限门（含 `read-only`、按应用首次授权卡与永久禁止黑名单）；
 * 4. **防失控与防上下文泛洪**：同步死循环硬超时（5s）、异步总超时（默认 30s，上限 90s）、单次上限 60 次桌面调用、
 *    `AbortSignal` 随时中止、回执文本上限 12 KB、最多 2 张 `inspect()` 截图。
 */

const MAX_OPS_PER_RUN = 60;
const SYNC_EXEC_TIMEOUT_MS = 5_000;
const DEFAULT_RUN_TIMEOUT_MS = 30_000;
const MAX_RUN_TIMEOUT_MS = 90_000;
const MAX_CONSOLE_LINES = 80;
const MAX_OUTPUT_CHARS = 12_000;
const MAX_INSPECT_IMAGES = 2;

export interface ComputerCodeActivityEvent {
  hwnd: number;
  title?: string;
  appName?: string;
  mode: "background" | "system";
  foreground?: boolean;
  actionLabel?: string;
  point?: [number, number];
  bounds?: { x: number; y: number; width: number; height: number };
  screenPoint?: { x: number; y: number };
}

export interface ComputerCodeRunnerDeps {
  /** 调用底层原生 `desktop-helper.exe`。 */
  invokeHelper: (op: string, args: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<DesktopHelperOutcome>;
  /**
   * 权限门校验：返回 `{ allowed: true }` 放行，否则返回 `{ allowed: false, reason }` 立即阻断脚本调用。
   * 必须接入与普通工具相同的 `requestPermission`（含 M2 按应用授权）。
   */
  authorize?: (toolName: string, args: Record<string, unknown>) => Promise<{ allowed: boolean; reason?: string }>;
  /** M3-3 Grounding VLM 依赖（供 `desktop.locate` 与 `act({ target })` 使用）。 */
  grounding?: ComputerGroundingDeps;
  /** 操作窗口时上报给共驾覆盖层与 M3-1 实时画中画预览。 */
  onActivity?: (event: ComputerCodeActivityEvent) => void;
}

export interface ComputerCodeRunResult {
  text: string;
  images: Array<{ type: "image"; data: string; mimeType: "image/png" | "image/jpeg" }>;
  opsExecuted: number;
  elapsedMs: number;
}

function readBounds(obj: unknown): { x: number; y: number; width: number; height: number } | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const r = obj as Record<string, unknown>;
  const x = Number(r.x), y = Number(r.y), width = Number(r.width), height = Number(r.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

function readScreenPoint(arr: unknown): { x: number; y: number } | undefined {
  if (!Array.isArray(arr) || arr.length < 2) return undefined;
  const x = Number(arr[0]), y = Number(arr[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  return { x, y };
}

function computeNormPoint(clientPt: unknown, clientBounds: unknown): [number, number] | undefined {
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

function formatValueForLog(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  try {
    return JSON.stringify(value, (key, v) => {
      if (key === "imageB64" && typeof v === "string") return `<base64 ${v.length} chars>`;
      return v;
    }, 2);
  } catch {
    return String(value);
  }
}

function extractInspectImage(value: unknown): { data: string; mimeType: "image/png" | "image/jpeg"; label?: string } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  const candidate = (obj.screenshot && typeof obj.screenshot === "object"
    ? obj.screenshot
    : obj) as Record<string, unknown>;
  if (typeof candidate.imageB64 === "string" && candidate.imageB64.length > 0) {
    const mimeType = candidate.mimeType === "image/png" ? "image/png" : "image/jpeg";
    const title = typeof obj.title === "string" ? obj.title : undefined;
    return { data: candidate.imageB64, mimeType, ...(title ? { label: title } : {}) };
  }
  return undefined;
}

export class ComputerCodeRunner {
  private readonly state: Record<string, unknown> = Object.create(null);
  private context: VmContext | undefined;

  reset(): void {
    for (const key of Object.keys(this.state)) {
      delete this.state[key];
    }
    this.context = undefined;
  }

  async run(
    code: string,
    deps: ComputerCodeRunnerDeps,
    options: { timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<ComputerCodeRunResult> {
    const trimmed = code.trim();
    if (!trimmed) {
      throw new Error("computer_run_code 缺少可执行脚本 code。");
    }

    const timeoutMs = Math.max(1_000, Math.min(MAX_RUN_TIMEOUT_MS, options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS));
    const startedAt = Date.now();
    let opsExecuted = 0;
    let aborted = false;
    const logs: string[] = [];
    const inspectedTexts: string[] = [];
    const inspectedImages: Array<{ type: "image"; data: string; mimeType: "image/png" | "image/jpeg" }> = [];

    const checkAlive = (): void => {
      if (aborted || options.signal?.aborted) {
        throw new Error("桌面代码执行已中止或超时。");
      }
    };

    const guardOp = async (toolName: string, args: Record<string, unknown>): Promise<void> => {
      checkAlive();
      opsExecuted += 1;
      if (opsExecuted > MAX_OPS_PER_RUN) {
        throw new Error(`单次 computer_run_code 最多执行 ${MAX_OPS_PER_RUN} 次桌面调用（已达上限），请拆分或缩小范围。`);
      }
      if (deps.authorize) {
        const verdict = await deps.authorize(toolName, args);
        if (!verdict.allowed) {
          throw new Error(verdict.reason || `操作 ${toolName} 未获权限许可`);
        }
      }
      checkAlive();
    };

    const pushLog = (prefix: string, parts: unknown[]): void => {
      if (logs.length >= MAX_CONSOLE_LINES) return;
      const line = parts.map((p) => (typeof p === "string" ? p : formatValueForLog(p))).join(" ");
      logs.push(`${prefix}${line.slice(0, 600)}`);
    };

    const desktopApi = Object.freeze({
      listApps: async (query?: string) => {
        await guardOp("computer_apps", { action: "list", ...(query ? { query } : {}) });
        const out = await deps.invokeHelper("apps", { action: "list", ...(query ? { query } : {}) });
        if (!out.ok) throw new Error(out.error || "列出窗口失败");
        return out.data ?? {};
      },

      findApps: async (query: string, limit = 30) => {
        await guardOp("computer_apps", { action: "find", query, limit });
        const out = await deps.invokeHelper("apps", { action: "find", query, limit });
        if (!out.ok) throw new Error(out.error || "搜索应用失败");
        return out.data ?? {};
      },

      launch: async (app: string, args?: string) => {
        await guardOp("computer_apps", { action: "launch", app, ...(args ? { arguments: args } : {}) });
        const out = await deps.invokeHelper("apps", { action: "launch", app, ...(args ? { arguments: args } : {}) });
        if (!out.ok) throw new Error(out.error || "启动应用失败");
        return out.data ?? {};
      },

      observe: async (window: string | number, opts: Record<string, unknown> = {}) => {
        const payload = { window, ...opts };
        await guardOp("computer_observe", payload);
        const out = await deps.invokeHelper("observe", payload);
        if (!out.ok) throw new Error(out.error || "观察窗口失败");
        const data = out.data ?? {};
        const tree = typeof data.tree === "string" ? data.tree : "";
        const hwnd = Number(data.hwnd);
        if (Number.isFinite(hwnd) && hwnd > 0) {
          deps.onActivity?.({
            hwnd,
            title: typeof data.title === "string" ? data.title : undefined,
            appName: typeof data.appName === "string" ? data.appName : undefined,
            mode: "background",
            actionLabel: "代码观察窗口"
          });
        }
        return {
          ...data,
          lines: tree ? tree.split(/\r?\n/u) : [],
          items: parseObserveItems(tree)
        };
      },

      locate: async (window: string | number, target: string): Promise<CascadeLocateResult> => {
        await guardOp("computer_observe", { window, query: target });
        return locateVisualTargetCascade({
          window,
          target,
          invokeHelper: deps.invokeHelper,
          grounding: deps.grounding,
          signal: options.signal
        });
      },

      act: async (
        window: string | number,
        stepOrSteps: Record<string, unknown> | Array<Record<string, unknown>>,
        opts: Record<string, unknown> = {}
      ) => {
        const rawSteps = Array.isArray(stepOrSteps) ? stepOrSteps : [stepOrSteps];
        if (rawSteps.length === 0) throw new Error("desktop.act 至少需要 1 个动作步骤。");

        // Resolve optional natural-language visual `target` fields via M3-3 cascade before helper execution
        const resolvedSteps: Array<Record<string, unknown>> = [];
        for (const step of rawSteps) {
          const copy = { ...step };
          if (typeof copy.target === "string" && copy.target.trim() && !copy.ref && copy.x === undefined && copy.y === undefined) {
            const located = await locateVisualTargetCascade({
              window,
              target: copy.target,
              invokeHelper: deps.invokeHelper,
              grounding: deps.grounding,
              signal: options.signal
            });
            delete copy.target;
            if (located.ref) {
              copy.ref = located.ref;
            } else if (located.x !== undefined && located.y !== undefined) {
              copy.x = located.x;
              copy.y = located.y;
              copy.normalized = true;
            }
          }
          resolvedSteps.push(copy);
        }

        const payload: Record<string, unknown> = resolvedSteps.length === 1 && !Array.isArray(stepOrSteps)
          ? { window, ...opts, ...resolvedSteps[0] }
          : { window, ...opts, steps: resolvedSteps };

        await guardOp("computer_act", payload);
        const out = await deps.invokeHelper("act", payload);
        if (!out.ok) throw new Error(out.error || "执行窗口动作失败");
        const data = out.data ?? {};
        const hwnd = Number(data.hwnd);
        if (Number.isFinite(hwnd) && hwnd > 0) {
          const stepList = Array.isArray(data.steps) ? (data.steps as Record<string, unknown>[]) : [];
          const usedSystem = stepList.some((s) => s.disruptionLevel === 1) || payload.systemInput === true;
          deps.onActivity?.({
            hwnd,
            title: typeof data.title === "string" ? data.title : undefined,
            appName: typeof data.appName === "string" ? data.appName : undefined,
            mode: usedSystem ? "system" : "background",
            foreground: data.foreground === true,
            actionLabel: `代码执行 ${stepList.length || 1} 步`,
            point: computeNormPoint(data.lastClientPoint, data.clientBounds),
            bounds: readBounds(data.bounds),
            screenPoint: readScreenPoint(data.lastScreenPoint)
          });
        }
        return data;
      },

      window: async (window: string | number | undefined, action: string, opts: Record<string, unknown> = {}) => {
        const payload: Record<string, unknown> = { action, ...(window !== undefined ? { window } : {}), ...opts };
        await guardOp("computer_window", payload);
        const out = await deps.invokeHelper("window", payload);
        if (!out.ok) throw new Error(out.error || "窗口管理失败");
        const data = out.data ?? {};
        const hwnd = Number(data.hwnd);
        if (Number.isFinite(hwnd) && hwnd > 0 && action !== "minimize" && action !== "close" && action !== "release_inputs") {
          deps.onActivity?.({
            hwnd,
            title: typeof data.title === "string" ? data.title : undefined,
            mode: action === "activate" ? "system" : "background",
            foreground: action === "activate" || data.foreground === true,
            actionLabel: `窗口 ${action}`,
            bounds: readBounds(data.bounds)
          });
        }
        return data;
      },

      wait: async (window: string | number, opts: Record<string, unknown> = {}) => {
        const payload = { window, ...opts };
        await guardOp("computer_wait", payload);
        const t = typeof opts.timeoutMs === "number" ? opts.timeoutMs : 5000;
        const out = await deps.invokeHelper("wait", payload, { timeoutMs: t + 5000 });
        if (!out.ok) throw new Error(out.error || "等待窗口超时或失败");
        return out.data ?? {};
      },

      sleep: async (ms: number) => {
        checkAlive();
        const clamped = Math.max(10, Math.min(10_000, Math.round(Number(ms) || 100)));
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            options.signal?.removeEventListener("abort", onAbort);
            resolve();
          }, clamped);
          const onAbort = (): void => {
            clearTimeout(timer);
            reject(new Error("桌面代码执行已中止。"));
          };
          options.signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    });

    const inspectFn = (value: unknown): void => {
      const img = extractInspectImage(value);
      if (img) {
        if (inspectedImages.length < MAX_INSPECT_IMAGES) {
          inspectedImages.push({ type: "image", data: img.data, mimeType: img.mimeType });
          inspectedTexts.push(`[inspect 截图${img.label ? ` · ${img.label}` : ""}]`);
        }
        return;
      }
      inspectedTexts.push(formatValueForLog(value).slice(0, 2000));
    };

    const consoleObj = Object.freeze({
      log: (...parts: unknown[]) => pushLog("", parts),
      info: (...parts: unknown[]) => pushLog("", parts),
      warn: (...parts: unknown[]) => pushLog("[warn] ", parts),
      error: (...parts: unknown[]) => pushLog("[error] ", parts)
    });

    if (!this.context) {
      this.context = createContext({
        state: this.state,
        desktop: desktopApi,
        inspect: inspectFn,
        console: consoleObj,
        JSON,
        Math,
        Date,
        RegExp,
        Map,
        Set,
        Array,
        Object,
        Number,
        String,
        Boolean,
        Promise,
        Error,
        TypeError,
        RangeError
      });
    } else {
      // Refresh per-call bindings while keeping `state` and user globals persistent across turns
      this.context.desktop = desktopApi;
      this.context.inspect = inspectFn;
      this.context.console = consoleObj;
    }

    const wrappedSource = `(async () => {\n${trimmed}\n})()`;
    const script = new Script(wrappedSource, { filename: "computer_run_code.js" });

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let onAbortExternal: (() => void) | undefined;
    try {
      const resultPromise = Promise.resolve(script.runInContext(this.context, { timeout: SYNC_EXEC_TIMEOUT_MS }));
      const returnValue = await Promise.race([
        resultPromise,
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            aborted = true;
            reject(new Error(`computer_run_code 执行超时（${Math.round(timeoutMs / 1000)}s）。`));
          }, timeoutMs);
          onAbortExternal = () => {
            aborted = true;
            reject(new Error("computer_run_code 已被用户中止。"));
          };
          options.signal?.addEventListener("abort", onAbortExternal, { once: true });
        })
      ]);

      const elapsedMs = Date.now() - startedAt;
      const sections: string[] = [
        `桌面代码执行完成（调用 ${opsExecuted} 次桌面操作，耗时 ${elapsedMs}ms）。`
      ];
      if (logs.length > 0) {
        sections.push(`[console]\n${logs.join("\n")}`);
      }
      if (inspectedTexts.length > 0) {
        sections.push(`[inspect]\n${inspectedTexts.join("\n")}`);
      }
      if (returnValue !== undefined) {
        sections.push(`[return]\n${formatValueForLog(returnValue)}`);
      }
      let text = sections.join("\n\n");
      if (text.length > MAX_OUTPUT_CHARS) {
        text = `${text.slice(0, MAX_OUTPUT_CHARS)}\n…（输出过长已截断，请在脚本内过滤或仅 return 关键摘要）`;
      }
      return {
        text,
        images: inspectedImages,
        opsExecuted,
        elapsedMs
      };
    } finally {
      aborted = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (onAbortExternal) options.signal?.removeEventListener("abort", onAbortExternal);
    }
  }
}
