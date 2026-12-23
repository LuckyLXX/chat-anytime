import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PANEL_MEASURE_HTML, PanelProtocolRoute, type PanelProtocolEndpoint } from "./panel-protocol.js";
import { panelWorkHost, panelWorkUrl } from "../shared/protocol.js";
import { PANEL_AI_ENDPOINT, PANEL_EVENTS_ENDPOINT, PANEL_MEASURE_PAGE, PANEL_MEMORY_ENDPOINT, PANEL_PUSH_ENDPOINT, PANEL_SDK_ENDPOINT, PANEL_SDK_SOURCE, PANEL_SESSION_ENDPOINT, PANEL_STATE_ENDPOINT, composePanelContextSubmission, parsePanelContextMessage, parsePanelSessionDispatchRequest, type PanelPushRecord, type PanelRequest } from "../shared/panel.js";
import { PanelBridgeError, PanelPushStore } from "./panel-ai-bridge.js";

/**
 * 面板协议路由（2026-10-10 根因修复）。
 *
 * 这是面板「数据不再随重启丢」的落地点：页面、资产、状态端点、数据量测页全部由它
 * 在**固定 origin** 上服务。测试直接打 `handle(Request)`（Electron 的 protocol.handle
 * 收到的就是 Request），不需要起 HTTP 服务，所以跑得快且能断言真实响应。
 */

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pidesktop-panel-"));
  await mkdir(join(root, "canvas", "sub"), { recursive: true });
  await writeFile(join(root, "canvas", "index.html"), "<h1>panel</h1>");
  await writeFile(join(root, "canvas", "style.css"), "body{color:red}");
  await writeFile(join(root, "canvas", "sub", "deep.json"), '{"ok":true}');
  await writeFile(join(root, "secret.txt"), "outside");
  return root;
}

function routeWith(actions: PanelRequest[] = []): PanelProtocolRoute {
  const endpoint: PanelProtocolEndpoint = {
    state: () => ({ sessions: 1 }),
    action: (request) => {
      actions.push(request);
      return true;
    }
  };
  return new PanelProtocolRoute(endpoint);
}

function get(url: string): Promise<Response> {
  return routeWith().handle(new Request(url));
}

describe("PanelProtocolRoute 文件服务", () => {
  it("按固定 origin 提供入口与相对资产，MIME 与缓存头正确", async () => {
    const root = await workspace();
    const route = routeWith();
    const host = route.mount({ appId: "g-0b5c16e7f1e9", workspace: root });

    const page = await route.handle(new Request(panelWorkUrl(host, "canvas/index.html")));
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toBe("<h1>panel</h1>");

    const css = await route.handle(new Request(panelWorkUrl(host, "canvas/style.css")));
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(await css.text()).toBe("body{color:red}");

    const json = await route.handle(new Request(panelWorkUrl(host, "canvas/sub/deep.json")));
    expect(json.headers.get("content-type")).toContain("application/json");
    expect(await json.json()).toEqual({ ok: true });
  });

  it("host 由作品 id 决定（跨启动稳定），不同作品互相隔离", async () => {
    const root = await workspace();
    const route = routeWith();
    const hostA = route.mount({ appId: "g-0b5c16e7f1e9", workspace: root });
    const hostB = route.mount({ appId: "g-ff05d72161ae", workspace: root });
    expect(hostA).toBe(panelWorkHost("g-0b5c16e7f1e9"));
    expect(hostB).not.toBe(hostA);
    // 未挂载的 host（= 别的作品/别的 app 生成过的地址）一律 404，不会串到 A 的工作区
    expect((await route.handle(new Request(panelWorkUrl("w-g-ffffffffffff", "canvas/index.html")))).status).toBe(404);
    route.unmount("g-0b5c16e7f1e9");
    expect(route.has("g-0b5c16e7f1e9")).toBe(false);
    expect((await route.handle(new Request(panelWorkUrl(hostA, "canvas/index.html")))).status).toBe(404);
  });

  it("拒绝越界路径（含 %2F 夹带与跨盘符段）", async () => {
    const root = await workspace();
    const route = routeWith();
    const host = route.mount({ appId: "g-abc", workspace: root });
    // 点段（`..` / `%2e%2e`）在 URL 解析阶段就被规范化掉，结果仍落在挂载根内：
    // 拿到的是工作区里的文件，而不是上级目录——这不是「漏了」，是没有可漏之处。
    const collapsed = await route.handle(new Request(`pidesktop-file://${host}/../secret.txt`));
    expect(collapsed.status).toBe(200);
    expect(await collapsed.text()).toBe("outside");
    // 编码过的分隔符：解析层就拒
    expect((await route.handle(new Request(`pidesktop-file://${host}/canvas%2F..%2F..%2Fsecret.txt`))).status).toBe(404);
    expect((await route.handle(new Request("pidesktop-file://preview/D%3A%2Fws/canvas/index.html"))).status).toBe(404);
    // 盘符段（Windows 特有）：实测 `resolve(root, "C:foo.txt")` 在**同盘**时只贡献相对名（
    // 仍落在挂载根内），换盘符才会跑到根外、由包含校验拦下（跨盘时 relative 返回绝对路径）。
    // 这里钉的是「不会因为盘符段就跑出根」这个结论。
    const driveRelative = await route.handle(new Request(panelWorkUrl(host, "C:foo.txt")));
    expect(driveRelative.status).toBe(404);
  });

  it("不跟随指向工作区外的符号链接", async (context) => {
    const root = await workspace();
    const outside = await mkdtemp(join(tmpdir(), "pidesktop-panel-out-"));
    await writeFile(join(outside, "leak.txt"), "leak");
    try {
      await symlink(join(outside, "leak.txt"), join(root, "canvas", "link.txt"));
    } catch {
      context.skip();
      return;
    }
    const route = routeWith();
    const host = route.mount({ appId: "g-abc", workspace: root });
    expect((await route.handle(new Request(panelWorkUrl(host, "canvas/link.txt")))).status).toBe(403);
  });

  it("目录落到 index.html；未知扩展名 415", async () => {
    const root = await workspace();
    const route = routeWith();
    const host = route.mount({ appId: "g-abc", workspace: root });
    expect(await (await route.handle(new Request(panelWorkUrl(host, "canvas")))).text()).toBe("<h1>panel</h1>");
    await writeFile(join(root, "canvas", "data.bin"), "binary");
    expect((await route.handle(new Request(panelWorkUrl(host, "canvas/data.bin")))).status).toBe(415);
  });
});

describe("PanelProtocolRoute 虚拟端点", () => {
  it("GET 读状态（不缓存），HEAD 无 body", async () => {
    const root = await workspace();
    const route = routeWith();
    const host = route.mount({ appId: "g-abc", workspace: root });
    const url = panelWorkUrl(host, `canvas/${PANEL_STATE_ENDPOINT}`);
    const response = await route.handle(new Request(url));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ sessions: 1 });
    const head = await route.handle(new Request(url, { method: "HEAD" }));
    expect(await head.text()).toBe("");
  });

  it("POST 白名单动作带上作品 id（窗口定位靠它，不靠 Referer）", async () => {
    const root = await workspace();
    const actions: PanelRequest[] = [];
    const route = new PanelProtocolRoute({
      state: () => null,
      action: (request, context) => {
        expect(context.appId).toBe("g-abc");
        actions.push(request);
        return true;
      }
    });
    const host = route.mount({ appId: "g-abc", workspace: root });
    const response = await route.handle(
      new Request(panelWorkUrl(host, "canvas/__pidesktop_state.json"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resize", width: 300, height: 200 })
      })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, action: "resize" });
    expect(actions).toEqual([{ action: "resize", width: 300, height: 200 }]);
  });

  it("非法动作 / 白名单之外 / 拒绝的动作都是 403，超大请求体 413，其它方法 405", async () => {
    const root = await workspace();
    const route = new PanelProtocolRoute({ state: () => null, action: () => false });
    const host = route.mount({ appId: "g-abc", workspace: root });
    const url = panelWorkUrl(host, PANEL_STATE_ENDPOINT);
    const post = (body: string): Promise<Response> =>
      route.handle(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body }));
    expect((await post("{}")).status).toBe(403);
    expect((await post(JSON.stringify({ action: "delete-everything" }))).status).toBe(403);
    expect((await post(JSON.stringify({ action: "close" }))).status).toBe(403);
    expect((await post(`{"action":"close","pad":"${"x".repeat(5000)}"}`)).status).toBe(413);
    expect((await route.handle(new Request(url, { method: "DELETE" }))).status).toBe(405);
  });

  it("量测页是平台自带页面（不读作品文件），且端点优先于同名真实文件", async () => {
    const root = await workspace();
    const route = routeWith();
    const host = route.mount({ appId: "g-abc", workspace: root });
    const measure = await route.handle(new Request(panelWorkUrl(host, `canvas/${PANEL_MEASURE_PAGE}`)));
    expect(measure.status).toBe(200);
    expect(measure.headers.get("content-type")).toContain("text/html");
    expect(await measure.text()).toBe(PANEL_MEASURE_HTML);
    // 作品里真有个同名文件时端点优先（与状态端点同一取舍，记为已知行为）
    await writeFile(join(root, "canvas", PANEL_MEASURE_PAGE), "<p>mine</p>");
    expect(await (await route.handle(new Request(panelWorkUrl(host, `canvas/${PANEL_MEASURE_PAGE}`)))).text()).toBe(PANEL_MEASURE_HTML);
  });
});

describe("PanelProtocolRoute 与 theme / preview 两条既有通路互不干扰", () => {
  it("theme 与 preview 的 URL 一律不被面板路由接管", async () => {
    expect((await get("pidesktop-file://theme/current/a.png")).status).toBe(404);
    expect((await get("pidesktop-file://preview/D%3A%2Fws/a.png")).status).toBe(404);
    // 404 而 500/200 才是关键：说明它既没误挂载也没抛错
  });
});

describe("PanelProtocolRoute Phase 2 底座端点（SDK / SSE / AI / 会话派发）", () => {
  it("提供零依赖 ES Module SDK（./__pidesktop_sdk.js）", async () => {
    const root = await workspace();
    const route = routeWith();
    const host = route.mount({ appId: "g-sdk", workspace: root });
    const res = await route.handle(new Request(panelWorkUrl(host, `sub/${PANEL_SDK_ENDPOINT}`)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(await res.text()).toBe(PANEL_SDK_SOURCE);
  });

  it("SSE 事件流（./__pidesktop_events）首帧推送当前状态，后续实时推送，unmount 自动关闭流", async () => {
    const root = await workspace();
    let emit: ((payload: unknown) => void) | undefined;
    const route = new PanelProtocolRoute({
      state: () => ({ activeSessionId: "s1", pendingPermissions: 0 }),
      action: () => false,
      subscribeState: (listener) => {
        emit = listener;
        return () => { emit = undefined; };
      }
    });
    const host = route.mount({ appId: "g-sse", workspace: root });
    const res = await route.handle(new Request(panelWorkUrl(host, PANEL_EVENTS_ENDPOINT)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    expect(decoder.decode(first.value)).toContain('"activeSessionId":"s1"');
    emit?.({ activeSessionId: "s2", pendingPermissions: 1 });
    const second = await reader.read();
    expect(decoder.decode(second.value)).toContain('"pendingPermissions":1');
    route.unmount("g-sse");
    const ended = await reader.read();
    expect(ended.done).toBe(true);
    expect(emit).toBeUndefined();
  });

  it("AI 与会话派发端点校验请求体并把 PanelBridgeError 转为对应 HTTP 状态码", async () => {
    const root = await workspace();
    const route = new PanelProtocolRoute({
      state: () => null,
      action: () => false,
      aiModels: (ctx) => {
        if (ctx.appId === "g-denied") throw new PanelBridgeError(403, "未授权模型目录");
        return new Response(JSON.stringify({ ok: true, defaultModel: "openai/gpt-5", defaultThinkingLevel: "medium", models: [] }), {
          headers: { "Content-Type": "application/json" }
        });
      },
      aiComplete: async (req, ctx) => {
        if (ctx.appId === "g-denied") throw new PanelBridgeError(403, "未授权");
        return new Response(JSON.stringify({ ok: true, text: `echo:${req.messages[0]!.content}` }), {
          headers: { "Content-Type": "application/json" }
        });
      },
      dispatchSession: (req, ctx) => {
        if (ctx.appId === "g-denied") throw new PanelBridgeError(403, "未授权派发");
        return new Response(JSON.stringify({ ok: true, mode: req.mode }), {
          headers: { "Content-Type": "application/json" }
        });
      }
    });
    const deniedHost = route.mount({ appId: "g-denied", workspace: root });
    const okHost = route.mount({ appId: "g-ok", workspace: root });
    // GET 模型目录：未授权 403 / 正常 200 / HEAD 空 body
    expect((await route.handle(new Request(panelWorkUrl(deniedHost, PANEL_AI_ENDPOINT)))).status).toBe(403);
    const okModels = await route.handle(new Request(panelWorkUrl(okHost, PANEL_AI_ENDPOINT)));
    expect(okModels.status).toBe(200);
    expect(await okModels.json()).toMatchObject({ ok: true, defaultModel: "openai/gpt-5", defaultThinkingLevel: "medium" });
    const headModels = await route.handle(new Request(panelWorkUrl(okHost, PANEL_AI_ENDPOINT), { method: "HEAD" }));
    expect(headModels.status).toBe(200);
    expect(await headModels.text()).toBe("");
    // 非法 JSON → 400
    const badJson = await route.handle(new Request(panelWorkUrl(okHost, PANEL_AI_ENDPOINT), { method: "POST", body: "{oops" }));
    expect(badJson.status).toBe(400);
    // 缺权限 → 403
    const deniedAi = await route.handle(new Request(panelWorkUrl(deniedHost, PANEL_AI_ENDPOINT), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hi" })
    }));
    expect(deniedAi.status).toBe(403);
    // 正常调用 → 200
    const okAi = await route.handle(new Request(panelWorkUrl(okHost, PANEL_AI_ENDPOINT), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hello" })
    }));
    expect(okAi.status).toBe(200);
    expect(await okAi.json()).toEqual({ ok: true, text: "echo:hello" });
    // 会话派发 403 vs 200
    const deniedSession = await route.handle(new Request(panelWorkUrl(deniedHost, PANEL_SESSION_ENDPOINT), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello" })
    }));
    expect(deniedSession.status).toBe(403);
    const okSession = await route.handle(new Request(panelWorkUrl(okHost, PANEL_SESSION_ENDPOINT), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello", mode: "send" })
    }));
    expect(okSession.status).toBe(200);
    expect(await okSession.json()).toEqual({ ok: true, mode: "send" });
  });

  it("记忆桥接端点（__pidesktop_memory.json）与 AI 反向推送（__pidesktop_push.json + SSE push 事件）", async () => {
    const root = await workspace();
    const pushStore = new PanelPushStore();
    const route = new PanelProtocolRoute({
      state: () => ({ activeSessionId: "s1" }),
      action: () => false,
      subscribePush: (appId, listener) => pushStore.subscribe(appId, listener),
      pushedState: (appId) => pushStore.snapshot(appId),
      memoryRequest: async (req) => new Response(JSON.stringify({ ok: true, data: { action: req.action } }), {
        headers: { "Content-Type": "application/json" }
      })
    });
    const host = route.mount({ appId: "g-bidir", workspace: root });
    // 记忆端点
    const memRes = await route.handle(new Request(panelWorkUrl(host, PANEL_MEMORY_ENDPOINT), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "search", query: "架构" })
    }));
    expect(memRes.status).toBe(200);
    expect(await memRes.json()).toEqual({ ok: true, data: { action: "search" } });
    // SSE 监听 event: push
    const sse = await route.handle(new Request(panelWorkUrl(host, PANEL_EVENTS_ENDPOINT)));
    const reader = sse.body!.getReader();
    const decoder = new TextDecoder();
    await reader.read(); // 初始 state 帧
    const pushed: PanelPushRecord = pushStore.push("g-bidir", { channel: "tasks", summary: "新增 2 项", data: ["t1", "t2"] });
    const pushChunk = await reader.read();
    const text = decoder.decode(pushChunk.value);
    expect(text).toContain("event: push");
    expect(text).toContain('"channel":"tasks"');
    expect(text).toContain(`"seq":${pushed.seq}`);
    // 快照端点 GET ./__pidesktop_push.json
    const snapRes = await route.handle(new Request(panelWorkUrl(host, PANEL_PUSH_ENDPOINT)));
    expect(snapRes.status).toBe(200);
    expect(await snapRes.json()).toMatchObject({ ok: true, latest: { channel: "tasks", summary: "新增 2 项" } });
    route.unmount("g-bidir");
  });

  it("解析胶囊元数据并支持上下文胶囊往返与 SDK workspace/composer 能力", () => {
    const parsed = parsePanelSessionDispatchRequest({
      text: "SELECT * FROM orders WHERE status = 'DUP';",
      mode: "insert",
      capsule: {
        title: "ord_99214 · 重复扣款",
        badge: "DB",
        summary: "同一幂等键写入两条流水",
        source: "AI DB Studio",
        workspace: "d:/ws/pay-gateway"
      }
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.request.capsule).toEqual({
        title: "ord_99214 · 重复扣款",
        badge: "DB",
        summary: "同一幂等键写入两条流水",
        source: "AI DB Studio",
        workspace: "d:/ws/pay-gateway"
      });
    }
    const invalidCapsule = parsePanelSessionDispatchRequest({ text: "hello", capsule: { title: "   " } });
    expect(invalidCapsule.ok).toBe(true);
    if (invalidCapsule.ok) expect(invalidCapsule.request.capsule).toBeUndefined();

    const longTitle = parsePanelSessionDispatchRequest({
      text: "body",
      capsule: { title: "T".repeat(200), badge: "B".repeat(50), summary: "S".repeat(400) }
    });
    expect(longTitle.ok).toBe(true);
    if (longTitle.ok) {
      expect(longTitle.request.capsule?.title.length).toBe(120);
      expect(longTitle.request.capsule?.badge?.length).toBe(24);
      expect(longTitle.request.capsule?.summary?.length).toBe(240);
    }

    const composed = composePanelContextSubmission([
      {
        id: "c1",
        appId: "g-db",
        appTitle: "AI DB Studio",
        badge: "DB",
        title: "ord_99214 · 重复扣款",
        summary: "两条 PAID 记录",
        workspace: "d:/ws/pay-gateway",
        text: "SELECT * FROM orders;"
      }
    ], "请定位根因");
    const roundTrip = parsePanelContextMessage(composed);
    expect(roundTrip).toBeDefined();
    expect(roundTrip?.note).toBe("请定位根因");
    expect(roundTrip?.capsules).toEqual([{
      badge: "DB",
      title: "ord_99214 · 重复扣款",
      source: "AI DB Studio",
      summary: "两条 PAID 记录"
    }]);

    expect(PANEL_SDK_SOURCE).toContain("workspace:");
    expect(PANEL_SDK_SOURCE).toContain("onChange(listener)");
    expect(PANEL_SDK_SOURCE).toContain("composer:");
    expect(PANEL_SDK_SOURCE).toContain("insert(input)");
  });
});
