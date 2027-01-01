import { createRequire } from "node:module";

export type FetchLike = typeof globalThis.fetch;

/** Electron `net.fetch` 支持的非标准选项扩展。 */
export type ElectronNetFetchInit = RequestInit & {
  bypassCustomProtocolHandlers?: boolean;
};

export type ElectronNetFetch = (
  input: Parameters<FetchLike>[0],
  init?: ElectronNetFetchInit
) => Promise<Response>;

export interface ElectronRuntimeLike {
  app?: { isReady?: () => boolean };
  net?: { fetch?: ElectronNetFetch };
}

export interface CreateSystemProxyFetchOptions {
  netFetch: ElectronNetFetch;
  fallbackFetch: FetchLike;
}

export interface InstallSystemProxyFetchOptions {
  /** 测试注入用：默认使用 `globalThis`。 */
  target?: { fetch?: FetchLike };
  /** 测试注入用：默认读取 `process.env`。 */
  env?: NodeJS.ProcessEnv;
  /** 测试注入用：默认检查 `Boolean(process.versions?.electron)`。 */
  isElectron?: boolean;
  /** 测试注入用：默认在 Electron 进程内通过 `createRequire` 懒加载 `electron`。 */
  loadElectron?: () => ElectronRuntimeLike | undefined;
}

export interface InstallSystemProxyFetchResult {
  installed: boolean;
  reason?: "already-installed" | "disabled" | "not-electron" | "app-not-ready" | "net-unavailable";
  restore: () => void;
}

const INSTALLED_MARKER = Symbol.for("pidesktop.systemProxyFetchInstalled");
const DISABLE_ENV_KEY = "PIDESKTOP_DISABLE_SYSTEM_PROXY";
const HTTP_SCHEME_RE = /^https?:\/\//iu;

const noop = (): void => {};

/** 从 `fetch(input, init)` 的首个参数提取 URL 字符串。 */
export function extractFetchUrl(input: Parameters<FetchLike>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (typeof input === "object" && input !== null && "url" in input && typeof input.url === "string") {
    return input.url;
  }
  return "";
}

/**
 * 判定本次 `fetch` 是否应走 Electron Chromium 网络栈（`net.fetch`）以自动跟随系统代理：
 * - 只拦截 `http:` / `https:`：Electron `net.fetch` 不支持 `data:` / `blob:`（实测抛
 *   `net::ERR_INVALID_ARGUMENT`），且 `file:` / 自定义协议应继续走原通道；
 * - 若调用方显式传入 Node/undici 的 `dispatcher`，尊重调用方自定义传输，回退原生 `fetch`。
 */
export function shouldUseSystemProxyFetch(
  input: Parameters<FetchLike>[0],
  init?: RequestInit
): boolean {
  if (!HTTP_SCHEME_RE.test(extractFetchUrl(input))) return false;
  if (init && typeof init === "object" && "dispatcher" in init && (init as { dispatcher?: unknown }).dispatcher !== undefined) {
    return false;
  }
  return true;
}

function hasExplicitIncludeCredentials(input: Parameters<FetchLike>[0]): boolean {
  return typeof input === "object" && input !== null && "credentials" in input && input.credentials === "include";
}

/**
 * 构造自动跟随操作系统代理（Windows WinINET / PAC / Clash 系统代理 / macOS 系统代理）的 `fetch` 包装。
 *
 * 经 Electron 43.2.0 实机探针验证：
 * - `utilityProcess` 与主进程的 `electron.net.fetch` 走 Chromium 网络栈，自动遵循系统代理、
 *   绕过列表（`localhost`/内网直连）及代理热切换，无需重启应用；
 * - Google `@google/genai`、`openai`、`@anthropic-ai/sdk` 流式 SSE、自定义请求头、
 *   `FormData`、`ReadableStream`、`AbortSignal` 与 `AbortSignal.timeout` 均兼容；
 * - 默认补 `credentials: "omit"` 对齐 Node `fetch` 无状态语义，避免泄漏或污染浏览器 Cookie；
 * - 默认补 `bypassCustomProtocolHandlers: true` 避免误命中应用内自定义协议钩子。
 */
export function createSystemProxyFetch({ netFetch, fallbackFetch }: CreateSystemProxyFetchOptions): FetchLike {
  const wrapped = ((input: Parameters<FetchLike>[0], init?: RequestInit): Promise<Response> => {
    if (!shouldUseSystemProxyFetch(input, init)) {
      return fallbackFetch(input, init);
    }
    const nextInit: ElectronNetFetchInit = init ? { ...init } : {};
    if (nextInit.credentials === undefined && !hasExplicitIncludeCredentials(input)) {
      nextInit.credentials = "omit";
    }
    if (nextInit.bypassCustomProtocolHandlers === undefined) {
      nextInit.bypassCustomProtocolHandlers = true;
    }
    return netFetch(input, nextInit);
  }) as FetchLike & { [INSTALLED_MARKER]?: boolean };
  wrapped[INSTALLED_MARKER] = true;
  return wrapped;
}

function defaultLoadElectron(): ElectronRuntimeLike | undefined {
  try {
    const require = createRequire(import.meta.url);
    return require("electron") as ElectronRuntimeLike;
  } catch {
    return undefined;
  }
}

/**
 * 在当前 Electron 进程安装自动跟随系统代理的全局 `fetch`（幂等，非 Electron 环境静默跳过）。
 *
 * - `utilityProcess`（`pi-runtime.ts`）：模块启动即用，自动走 Chromium 系统网络上下文；
 * - 主进程（`index.ts`）：需在 `app.whenReady()` 之后调用，`app` 未就绪时安全返回 `app-not-ready`。
 */
export function installSystemProxyFetch(options: InstallSystemProxyFetchOptions = {}): InstallSystemProxyFetchResult {
  const target = options.target ?? globalThis;
  const env = options.env ?? process.env;
  if (env[DISABLE_ENV_KEY] === "1") {
    return { installed: false, reason: "disabled", restore: noop };
  }
  const currentFetch = target.fetch as (FetchLike & { [INSTALLED_MARKER]?: boolean }) | undefined;
  if (typeof currentFetch !== "function") {
    return { installed: false, reason: "net-unavailable", restore: noop };
  }
  if (currentFetch[INSTALLED_MARKER]) {
    return { installed: false, reason: "already-installed", restore: noop };
  }
  const inElectron = options.isElectron ?? Boolean(process.versions?.electron);
  if (!inElectron) {
    return { installed: false, reason: "not-electron", restore: noop };
  }
  const electronMod = (options.loadElectron ?? defaultLoadElectron)();
  if (electronMod?.app && typeof electronMod.app.isReady === "function" && !electronMod.app.isReady()) {
    return { installed: false, reason: "app-not-ready", restore: noop };
  }
  const rawNetFetch = electronMod?.net?.fetch;
  if (typeof rawNetFetch !== "function") {
    return { installed: false, reason: "net-unavailable", restore: noop };
  }
  const netObj = electronMod?.net;
  const boundNetFetch: ElectronNetFetch = (input, init) => rawNetFetch.call(netObj, input, init);
  const boundFallbackFetch: FetchLike = (input, init) => currentFetch.call(target, input, init);
  const wrapped = createSystemProxyFetch({
    netFetch: boundNetFetch,
    fallbackFetch: boundFallbackFetch
  });
  target.fetch = wrapped;
  return {
    installed: true,
    restore: () => {
      if (target.fetch === wrapped) {
        target.fetch = currentFetch;
      }
    }
  };
}
