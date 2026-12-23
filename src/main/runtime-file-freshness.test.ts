import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  clearFileFreshnessTracking,
  createFileFreshnessExtension,
  createFileFreshnessState,
  formatUserEditsReminder,
  injectTailUserNote,
  recordUserFileEdit,
  resolveToolFilePath,
  sameWorkspacePath,
  type FileFreshnessExtensionDeps
} from "./runtime-file-freshness.js";

type Handler = (...args: unknown[]) => unknown;

function bindExtension(deps: FileFreshnessExtensionDeps): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const extension = createFileFreshnessExtension(deps) as { factory: (pi: ExtensionAPI) => void };
  extension.factory({
    on: (event: string, handler: Handler) => {
      handlers.set(event, handler);
    }
  } as unknown as ExtensionAPI);
  return handlers;
}

describe("runtime-file-freshness helpers", () => {
  it("normalizes workspace matching and preserves @-prefixed tool paths", () => {
    expect(sameWorkspacePath("D:\\Work\\Demo\\", "d:/work/demo", "win32")).toBe(true);
    expect(sameWorkspacePath("/tmp/a", "/tmp/b", "linux")).toBe(false);
    const workspace = resolve("D:/work/demo");
    expect(resolveToolFilePath(workspace, "@types/global.d.ts")).toBe(resolve(workspace, "@types/global.d.ts"));
    expect(resolveToolFilePath(workspace, "docs\\plan.md")).toBe(resolve(workspace, "docs/plan.md"));
    expect(resolveToolFilePath(workspace, "")).toBeUndefined();
  });

  it("injectTailUserNote only appends when the last message is a user message (preserves mid-turn KV cache)", () => {
    const reminder = formatUserEditsReminder(["docs/plan.md"])!;
    // 回合中段以 toolResult 结尾：绝不回改历史 user 消息
    const midTurn = [
      { role: "user", content: "改一下文档" },
      { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }] },
      { role: "toolResult", content: [{ type: "text", text: "ok" }] }
    ];
    expect(injectTailUserNote(midTurn, reminder)).toBeUndefined();

    // 新一轮用户提问（数组内容块与纯字符串均支持）
    const stringTail = [{ role: "user", content: "按我刚改的继续" }];
    const injectedString = injectTailUserNote(stringTail, reminder);
    expect(injectedString?.[0]?.content).toContain("docs/plan.md");
    expect(stringTail[0]?.content).toBe("按我刚改的继续"); // 不原地修改

    const blockTail = [{ role: "user", content: [{ type: "text", text: "润色一下" }] }];
    const injectedBlocks = injectTailUserNote(blockTail, reminder);
    const parts = injectedBlocks?.[0]?.content as Array<{ type: string; text: string }>;
    expect(parts[0]?.text).toContain("润色一下");
    expect(parts[0]?.text).toContain("docs/plan.md");
  });
});

describe("createFileFreshnessExtension", () => {
  it("侧边栏用户编辑：下一次新提问尾部一次性提醒，请求失败重试时恢复，且在未 read 前硬拦 write/edit", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-freshness-user-"));
    await mkdir(join(workspace, "docs"), { recursive: true });
    const mdPath = join(workspace, "docs", "spec.md");
    await writeFile(mdPath, "# v2 (edited by user)\n", "utf8");

    const state = createFileFreshnessState();
    const handlers = bindExtension({ workspace: () => workspace, state: () => state });
    const onContext = handlers.get("context")!;
    const onAfterResponse = handlers.get("after_provider_response")!;
    const onToolCall = handlers.get("tool_call")!;
    const onToolResult = handlers.get("tool_result")!;

    recordUserFileEdit(state, workspace, "docs/spec.md");

    // 1. 回合中段（末尾不是 user）不注入、不消耗 pendingUserEdits
    expect(onContext({ messages: [{ role: "user", content: "old" }, { role: "toolResult", content: [] }] })).toBeUndefined();
    expect(state.pendingUserEdits.size).toBe(1);

    // 2. 新提问尾部注入一次；请求 500 失败时恢复待提醒，重试请求再次看到提醒
    const first = onContext({ messages: [{ role: "user", content: "继续" }] }) as { messages: Array<{ content: string }> };
    expect(first.messages[0]?.content).toContain("docs/spec.md");
    expect(state.pendingUserEdits.size).toBe(0);

    onAfterResponse({ status: 500 });
    expect(state.pendingUserEdits.size).toBe(1);

    const retry = onContext({ messages: [{ role: "user", content: "继续" }] }) as { messages: Array<{ content: string }> };
    expect(retry.messages[0]?.content).toContain("docs/spec.md");
    onAfterResponse({ status: 200 });
    // 下次提问不再重复提醒
    expect(onContext({ messages: [{ role: "user", content: "换个话题" }] })).toBeUndefined();

    // 3. 即使软提醒已经消费过，只要模型没 read 过该文件，write / edit 仍被硬门禁拦截
    const blockedWrite = await onToolCall({ toolName: "write", input: { path: "docs/spec.md", content: "old" } });
    expect(blockedWrite).toMatchObject({ block: true, reason: expect.stringContaining("已被用户手动编辑") });
    const blockedEdit = await onToolCall({ toolName: "edit", input: { path: "./docs/spec.md", oldText: "a", newText: "b" } });
    expect(blockedEdit).toMatchObject({ block: true, reason: expect.stringContaining("请先调用 read") });

    // 失败的 read 不解除门禁
    await onToolResult({ toolName: "read", input: { path: "docs/spec.md" }, isError: true });
    expect(await onToolCall({ toolName: "write", input: { path: "docs/spec.md", content: "old" } })).toMatchObject({ block: true });

    // 4. 成功 read 后解除门禁，紧接着 write / edit 放行
    await onToolResult({ toolName: "read", input: { path: "docs/spec.md" }, isError: false });
    expect(await onToolCall({ toolName: "edit", input: { path: "docs/spec.md", oldText: "v2", newText: "v3" } })).toBeUndefined();
  });

  it("外部编辑器修改（非侧边栏）：按 mtime/size 检测过期并拦截，重读后放行；同会话连续 write→edit 不误拦", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-freshness-ext-"));
    const notePath = join(workspace, "notes.md");
    await writeFile(notePath, "initial\n", "utf8");

    const state = createFileFreshnessState();
    const handlers = bindExtension({ workspace: () => workspace, state: () => state });
    const onToolCall = handlers.get("tool_call")!;
    const onToolResult = handlers.get("tool_result")!;

    // 未追踪过的新文件直接 write 放行
    expect(await onToolCall({ toolName: "write", input: { path: "brand-new.md", content: "hi" } })).toBeUndefined();

    // 模型先 read notes.md
    await onToolResult({ toolName: "read", input: { path: "notes.md" }, isError: false });
    // 未变动时直接 edit 放行
    expect(await onToolCall({ toolName: "edit", input: { path: "notes.md", oldText: "initial", newText: "v2" } })).toBeUndefined();
    // 模拟 edit 写盘成功并更新记录，紧接着再次 edit 不误拦
    await writeFile(notePath, "v2\n", "utf8");
    await onToolResult({ toolName: "edit", input: { path: "notes.md" }, isError: false });
    expect(await onToolCall({ toolName: "edit", input: { path: "notes.md", oldText: "v2", newText: "v3" } })).toBeUndefined();

    // 模拟用户在 VS Code 等外部编辑器改写了 notes.md（改内容并推进 mtime）
    await writeFile(notePath, "v2 + external edit by user\n", "utf8");
    const future = new Date(Date.now() + 5_000);
    await utimes(notePath, future, future);

    const blocked = await onToolCall({ toolName: "write", input: { path: "notes.md", content: "stale rewrite" } });
    expect(blocked).toMatchObject({ block: true, reason: expect.stringContaining("在磁盘上已被外部更改") });

    // 重新 read 后恢复放行
    await onToolResult({ toolName: "read", input: { path: "notes.md" }, isError: false });
    expect(await onToolCall({ toolName: "write", input: { path: "notes.md", content: "merged" } })).toBeUndefined();
  });

  it("用户编辑后又把文件删掉，或 checkpoint 回滚删除新建文件时不会死锁写入", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pidesktop-freshness-del-"));
    const target = join(workspace, "temp.md");
    await writeFile(target, "a", "utf8");

    const state = createFileFreshnessState();
    const handlers = bindExtension({ workspace: () => workspace, state: () => state });
    const onToolCall = handlers.get("tool_call")!;

    recordUserFileEdit(state, workspace, "temp.md");
    await rm(target);
    // 磁盘已不存在：允许重新创建
    expect(await onToolCall({ toolName: "write", input: { path: "temp.md", content: "fresh" } })).toBeUndefined();
    expect(state.unreadUserEdits.size).toBe(0);

    recordUserFileEdit(state, workspace, "temp.md");
    clearFileFreshnessTracking(state, workspace, "temp.md");
    expect(state.unreadUserEdits.size).toBe(0);
    expect(state.pendingUserEdits.size).toBe(0);
  });

  it("wiring：主进程保存后通知 utility，utility 扩展排在权限门之前且处理 workspace.fileEdited", () => {
    const mainSource = readFileSync(resolve("src/main/index.ts"), "utf8");
    const runtimeSource = readFileSync(resolve("src/main/pi-runtime.ts"), "utf8");
    expect(mainSource).toContain('type: "workspace.fileEdited"');
    expect(runtimeSource).toContain('case "workspace.fileEdited":');
    const freshnessIdx = runtimeSource.indexOf("createFileFreshnessExtension(");
    const permissionIdx = runtimeSource.indexOf("runtimePermissions.createPermissionExtension(");
    expect(freshnessIdx).toBeGreaterThan(-1);
    expect(permissionIdx).toBeGreaterThan(freshnessIdx);
  });
});
