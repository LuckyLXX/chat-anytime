import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 预览标签「标准标签操作」的接线契约（2026-12-14）。
 *
 * 纯逻辑（关闭范围 / 激活标签接管）由 `src/renderer/src/lib/preview-tabs.test.ts` 覆盖，
 * 菜单交互由 `src/renderer/src/components/ArtifactPreview.tabs.test.tsx` 覆盖；
 * 这里只钉住两件在 vitest 里跑不到、又只能读源码确认的事：
 * ① 批量关闭必须逐项回收原生资源（浏览器视图 / 本地 PTY / SSH 终端），且归属后台
 *    自动化会话的浏览器标签只摘除——这是「关十几个标签后残留 webContents 与幽灵 PTY」
 *    的唯一防线；
 * ② 标签菜单确实接到批量入口上、文件标签的标签操作以 leadingItems 置顶。
 *
 * 源码是 CRLF：读入即归一化，否则多行断言永远匹配不上。
 */
describe("preview tab actions wiring", () => {
  const read = (file: string): string => readFileSync(join(__dirname, file), "utf8").replace(/\r\n?/gu, "\n");
  const app = read("../renderer/src/App.tsx");
  const preview = read("../renderer/src/components/ArtifactPreview.tsx");
  const closeBlock = (): string => app.slice(app.indexOf("function closePreviewTabs(ids: string[]): void {"), app.indexOf("function closePreviewTab(id: string): void {"));

  it("批量关闭逐项回收原生资源（浏览器视图 / 本地终端 / SSH 终端）", () => {
    const block = closeBlock();
    expect(block).toContain('window.piDesktop.browserPreview({ type: "close", tabId: tab.id })');
    expect(block).toContain('window.piDesktop.terminal({ type: "kill", terminalId: tab.id })');
    expect(block).toContain('window.piDesktop.ssh({ type: "kill", terminalId: tab.target.terminalId })');
  });

  it("归属后台自动化会话的浏览器标签只摘除、不杀后台任务", () => {
    const block = closeBlock();
    expect(block).toContain("backgroundBrowserSessionsRef.current.some((entry) => entry.tabId === tab.id)");
    expect(block).toContain("continue;");
  });

  it("批量关闭一次收口激活标签与编辑器快照", () => {
    const block = closeBlock();
    expect(block).toContain("nextActivePreviewTabId(current.tabs, remaining.map((tab) => tab.id), current.activeTabId)");
    expect(block).toContain("setPreviewEditorStates((current) => {");
    expect(block).toContain("delete editorSyncedExecutionsRef.current[id];");
  });

  it("单标签关闭与标签栏都走批量入口", () => {
    expect(app.slice(app.indexOf("function closePreviewTab(id: string): void {")).slice(0, 120)).toContain("closePreviewTabs([id]);");
    expect(app.match(/onCloseTabs=\{closePreviewTabs\}/gu)?.length ?? 0).toBe(4);
  });

  it("标签右键菜单、中键关闭与标签操作按钮都接在纯函数上", () => {
    expect(preview).toContain("previewTabCloseIds(tabIds, referenceId, operation)");
    expect(preview).toContain("previewTabCloseCounts(tabIds, referenceId)");
    expect(preview).toContain("onAuxClick={(event) => handleTabAuxClick(event, tab)}");
    expect(preview).toContain("className=\"preview-tab-more\"");
    expect(preview).toContain("openTabContextMenu(event, tab)");
  });

  it("文件标签的标签操作以 leadingItems 置顶在文件操作之前", () => {
    const menu = read("../renderer/src/lib/use-file-context-menu.ts");
    expect(menu).toContain("leadingItems?: ContextMenuItem[]");
    expect(menu).toContain("if (leadingItems && leadingItems.length > 0) {\n    items.push(...leadingItems);\n  }");
    expect(preview).toContain("leadingItems: [...items, { key: \"tab-close-file-sep\", divider: true }]");
  });
});
