import { describe, expect, it, vi } from "vitest";
import {
  createSystemProxyFetch,
  extractFetchUrl,
  installSystemProxyFetch,
  shouldUseSystemProxyFetch,
  type ElectronNetFetch,
  type FetchLike
} from "./system-proxy-fetch.js";

describe("system-proxy-fetch", () => {
  it("extractFetchUrl 兼容 string、URL 与 Request", () => {
    expect(extractFetchUrl("https://generativelanguage.googleapis.com/v1beta/models")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models"
    );
    expect(extractFetchUrl(new URL("http://127.0.0.1:8080/v1/models"))).toBe("http://127.0.0.1:8080/v1/models");
    expect(extractFetchUrl(new Request("https://api.openai.com/v1/responses"))).toBe("https://api.openai.com/v1/responses");
    expect(extractFetchUrl({ url: "https://api.anthropic.com/v1/messages" } as Request)).toBe(
      "https://api.anthropic.com/v1/messages"
    );
  });

  it("shouldUseSystemProxyFetch 只拦截无自定义 dispatcher 的 http/https 请求", () => {
    expect(shouldUseSystemProxyFetch("https://generativelanguage.googleapis.com/v1beta")).toBe(true);
    expect(shouldUseSystemProxyFetch("HTTP://EXAMPLE.COM/v1")).toBe(true);
    expect(shouldUseSystemProxyFetch(new URL("https://api.openai.com/v1"))).toBe(true);
    expect(shouldUseSystemProxyFetch(new Request("https://api.anthropic.com/v1"))).toBe(true);

    // Electron net.fetch 不支持 data:/blob:，也不应劫持 file:、自定义协议或相对路径
    expect(shouldUseSystemProxyFetch("data:text/plain;base64,SGVsbG8=")).toBe(false);
    expect(shouldUseSystemProxyFetch("blob:https://gemini.google.com/abc")).toBe(false);
    expect(shouldUseSystemProxyFetch("file:///C:/tmp/a.txt")).toBe(false);
    expect(shouldUseSystemProxyFetch("cat-panel://work/index.html")).toBe(false);
    expect(shouldUseSystemProxyFetch("/relative/path")).toBe(false);

    // 显式指定 undici dispatcher 时尊重调用方传输层
    const initWithDispatcher = { method: "GET", dispatcher: { kind: "custom-agent" } } as unknown as RequestInit;
    expect(shouldUseSystemProxyFetch("https://api.example.com/v1", initWithDispatcher)).toBe(false);
  });

  it("createSystemProxyFetch 路由 http(s) 到 net.fetch，默认隔离 Cookie 且不修改原 init", async () => {
    const netResponse = new Response("via-net", { status: 200 });
    const fallbackResponse = new Response("via-fallback", { status: 200 });
    const netFetch = vi.fn<ElectronNetFetch>(async () => netResponse);
    const fallbackFetch = vi.fn<FetchLike>(async () => fallbackResponse);
    const wrapped = createSystemProxyFetch({ netFetch, fallbackFetch });

    const originalInit: RequestInit = {
      method: "POST",
      headers: { "x-goog-api-key": "test-key" },
      body: "{}"
    };
    const res = await wrapped("https://generativelanguage.googleapis.com/v1beta/models", originalInit);
    expect(res).toBe(netResponse);
    expect(fallbackFetch).not.toHaveBeenCalled();
    expect(netFetch).toHaveBeenCalledTimes(1);
    expect(netFetch).toHaveBeenCalledWith("https://generativelanguage.googleapis.com/v1beta/models", {
      method: "POST",
      headers: { "x-goog-api-key": "test-key" },
      body: "{}",
      credentials: "omit",
      bypassCustomProtocolHandlers: true
    });
    // 原 init 对象不被原地污染
    expect(originalInit).toEqual({
      method: "POST",
      headers: { "x-goog-api-key": "test-key" },
      body: "{}"
    });

    // 非 http(s) 回退原生 fetch
    const dataRes = await wrapped("data:text/plain;base64,SGVsbG8=");
    expect(dataRes).toBe(fallbackResponse);
    expect(fallbackFetch).toHaveBeenCalledWith("data:text/plain;base64,SGVsbG8=", undefined);
  });

  it("createSystemProxyFetch 保留显式 credentials: include 与自定义 bypassCustomProtocolHandlers", async () => {
    const netFetch = vi.fn<ElectronNetFetch>(async () => new Response("ok"));
    const fallbackFetch = vi.fn<FetchLike>(async () => new Response("fb"));
    const wrapped = createSystemProxyFetch({ netFetch, fallbackFetch });

    await wrapped("https://example.com/a", {
      credentials: "include",
      bypassCustomProtocolHandlers: false
    } as RequestInit);
    expect(netFetch).toHaveBeenLastCalledWith("https://example.com/a", {
      credentials: "include",
      bypassCustomProtocolHandlers: false
    });

    const reqWithInclude = new Request("https://example.com/b", { credentials: "include" });
    await wrapped(reqWithInclude);
    expect(netFetch).toHaveBeenLastCalledWith(reqWithInclude, {
      bypassCustomProtocolHandlers: true
    });

    const defaultReq = new Request("https://example.com/c", { method: "POST", body: "hi" });
    await wrapped(defaultReq);
    expect(netFetch).toHaveBeenLastCalledWith(defaultReq, {
      credentials: "omit",
      bypassCustomProtocolHandlers: true
    });
  });

  it("installSystemProxyFetch 在 Electron utilityProcess/主进程就绪时安装，支持幂等与恢复", async () => {
    const origFetch = vi.fn<FetchLike>(async () => new Response("orig"));
    const netFetch = vi.fn<ElectronNetFetch>(async () => new Response("net"));
    const target: { fetch?: FetchLike } = { fetch: origFetch };

    // 非 Electron 环境静默跳过
    expect(installSystemProxyFetch({ target, isElectron: false, env: {} })).toMatchObject({
      installed: false,
      reason: "not-electron"
    });
    expect(target.fetch).toBe(origFetch);

    // 环境变量显式禁用时跳过
    expect(
      installSystemProxyFetch({
        target,
        isElectron: true,
        env: { PIDESKTOP_DISABLE_SYSTEM_PROXY: "1" },
        loadElectron: () => ({ net: { fetch: netFetch } })
      })
    ).toMatchObject({ installed: false, reason: "disabled" });
    expect(target.fetch).toBe(origFetch);

    // 主进程 app 未就绪时安全跳过
    expect(
      installSystemProxyFetch({
        target,
        isElectron: true,
        env: {},
        loadElectron: () => ({ app: { isReady: () => false }, net: { fetch: netFetch } })
      })
    ).toMatchObject({ installed: false, reason: "app-not-ready" });
    expect(target.fetch).toBe(origFetch);

    // utilityProcess（无 app）或主进程 app.isReady() === true 时成功安装
    const handle = installSystemProxyFetch({
      target,
      isElectron: true,
      env: {},
      loadElectron: () => ({ net: { fetch: netFetch } })
    });
    expect(handle.installed).toBe(true);
    expect(target.fetch).not.toBe(origFetch);

    // 重复安装幂等，不二次套壳
    expect(
      installSystemProxyFetch({
        target,
        isElectron: true,
        env: {},
        loadElectron: () => ({ net: { fetch: netFetch } })
      })
    ).toMatchObject({ installed: false, reason: "already-installed" });

    // 验证实际调用路由
    await target.fetch!("https://generativelanguage.googleapis.com/v1beta/models");
    expect(netFetch).toHaveBeenCalledTimes(1);
    await target.fetch!("data:text/plain;base64,SGVsbG8=");
    expect(origFetch).toHaveBeenCalledTimes(1);

    // restore 恢复原 fetch
    handle.restore();
    expect(target.fetch).toBe(origFetch);
  });
});
