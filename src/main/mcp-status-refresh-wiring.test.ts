import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * `/mcp` 注入准入与入站队列生命周期的接线契约（源码级断言）。
 *
 * 为什么必须有：`mcp-status-refresh.test.ts`（纯函数）全绿也证明不了宿主管住了注入点——
 * 把 `refreshMcpCatalog` 的准入删掉、把 `commandsAvailable` 写成恒 true、或者让
 * 桥接控制柄不再回灌，纯逻辑测试全都不会红，而用户看到的是「一条命令不停从飞书
 * 重复进来」再次复发（2026-11-27 现场：personal 主线里 8 条用户消息是 `/mcp`，
 * 用户亲述自己从未发送过）。
 *
 * 源码行尾在本地（LF）与 CI 检出（CRLF）之间不一致：读入即归一化。
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string): string => readFileSync(join(here, relative), "utf8").replace(/\r\n?/gu, "\n");

const runtime = read("pi-runtime.ts");
const gateway = read("im-gateway.ts");
const helper = read("mcp-status-refresh.ts");

/** 取一个函数的源码段（括号配平；async 函数签名是 `): Promise<void>`，不能依赖后缀）。 */
function functionBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) return "";
  const closeParen = source.indexOf(")", source.indexOf("(", start));
  const bodyStart = source.indexOf("{", closeParen);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  return "";
}

describe("refreshMcpCatalog 的准入（根因修复）", () => {
  const body = functionBody(runtime, "async function refreshMcpCatalog(");

  it("注入前必须过 shouldInjectMcpStatusPrompt（没有 /mcp 命令的会话不被注入）", () => {
    expect(body).toContain("shouldInjectMcpStatusPrompt({");
    expect(body).toContain("commandsAvailable: Boolean(record.mcpBridgeControl)");
  });

  it("IM 绑定的会话与忙会话都不注入（后者会排队，前者会镜像到手机）", () => {
    expect(body).toContain("imBound: Boolean(record.im)");
    expect(body).toContain("busy: runActive(record)");
  });

  it("同一会话有节流，且 prompt 只在放行之后", () => {
    expect(body).toContain("mcpStatusRefreshThrottle.take(record.session.sessionId)");
    const guard = body.indexOf("shouldInjectMcpStatusPrompt");
    const prompt = body.indexOf('prompt("/mcp"');
    expect(guard).toBeGreaterThan(-1);
    expect(prompt).toBeGreaterThan(guard);
  });

  it("不放行时退回「按配置重建摘要 + 重推目录」（面板语义不退化）", () => {
    expect(body).toContain("rebuildMcpSummariesFromConfig();");
    expect(body).toContain("emitResourceCatalog();");
  });

  it("调用点仍是 7 处、含每会话 2.5s/9s 双定时器（根因的触发源，靠准入闸拦住而不是删调用）", () => {
    const calls = runtime.match(/void refreshMcpCatalog\(\)|await refreshMcpCatalog\(\)/gu) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(7);
    expect(runtime).toContain("setTimeout(() => void refreshMcpCatalog(), 2500)");
    expect(runtime).toContain("setTimeout(() => void refreshMcpCatalog(), 9000)");
  });
});

describe("判据的前提：桥接控制柄与 /mcp 命令同组装配", () => {
  it("extensionFactories 里桥接与内置 MCP 扩展相邻（控制柄不存在 ⇒ 没有该命令）", () => {
    const start = runtime.indexOf("extensionFactories: [");
    expect(start).toBeGreaterThan(-1);
    const section = runtime.slice(start, start + 2_500);
    expect(section).toContain("createPidesktopMcpBridge(");
    expect(section).toContain("createPiMcpExtensionLayer(");
  });

  it("控制柄由 session_start 经 recordBox 回灌（删了它判据就永远 false）", () => {
    expect(runtime).toContain("recordBox.mcpBridgeControl = control ?? undefined;");
  });

  it("节流实例与模块导入都在（漏一个就变成静默注入）", () => {
    expect(runtime).toContain('from "./mcp-status-refresh.js"');
    expect(runtime).toContain("const mcpStatusRefreshThrottle = new McpStatusRefreshThrottle();");
  });

  it("模块注释写清了为什么不能无条件注入", () => {
    expect(helper).toContain("目标会话没有 `/mcp` 命令");
  });
});

describe("入站侧队列的生命周期（im-gateway）", () => {
  it("ensure 超时会清待发队列（否则旧命令会在下一条消息 ready 时被补发一遍）", () => {
    const body = functionBody(gateway, "private async ensureSession(");
    const clear = body.indexOf("pending.pending = [];");
    const reply = body.indexOf("运行时没有响应");
    expect(clear).toBeGreaterThan(-1);
    expect(reply).toBeGreaterThan(clear);
  });

  it("待发队列有上限（ensure 窗口里 busy 还是 false，不封顶会一次性爆破）", () => {
    expect(gateway).toContain("if (conversation.pending.length >= IM_MAX_QUEUED_MESSAGES) {");
    const body = functionBody(gateway, "private async handleInbound(");
    const cap = body.indexOf("conversation.pending.length >= IM_MAX_QUEUED_MESSAGES");
    const push = body.indexOf("conversation.pending.push(command.text);");
    expect(cap).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(cap);
  });

  it("去重仍在入站的最前段（同一 message_id 重投不执行第二次）", () => {
    const body = functionBody(gateway, "private async handleInbound(");
    const seen = body.indexOf("this.store.hasSeen(channelKey, message.messageId)");
    const allow = body.indexOf("decideInboundAllow(");
    const inbox = body.indexOf("conversation.pending.push(command.text);");
    expect(seen).toBeGreaterThan(-1);
    expect(seen).toBeLessThan(allow);
    expect(seen).toBeLessThan(inbox);
  });

  it("入站处理自带 catch（异步拒绝不能变成 unhandledRejection）", () => {
    const body = functionBody(gateway, "private deliverInbound(");
    expect(body).toContain(".catch((error) => {");
    expect(body).toContain("noteError(channelId");
  });
});
