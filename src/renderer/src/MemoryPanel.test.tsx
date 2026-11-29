// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryEntry } from "../../shared/protocol";
import { MemoryPanelContent } from "./MemoryPanel";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  const now = Date.UTC(2026, 10, 29);
  return {
    id: overrides.id ?? "mem_1001",
    scope: overrides.scope ?? "project",
    agentId: overrides.agentId ?? "",
    kind: overrides.kind ?? "decision",
    title: overrides.title ?? "模型下拉统一用 ModelSelect",
    body: overrides.body ?? "所有模型选择器必须复用共享组件，按供应商分组。",
    evidence: overrides.evidence ?? "用户 2026-08-31 明确要求",
    anchors: overrides.anchors ?? ["src/renderer/src/components/ModelSelect.tsx"],
    keywords: overrides.keywords ?? ["ModelSelect"],
    pinned: overrides.pinned ?? true,
    status: overrides.status ?? "active",
    useCount: overrides.useCount ?? 3,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    library: overrides.library ?? "project",
    workspace: overrides.workspace ?? "D:\\repo\\PiDesktop",
    ...overrides
  };
}

const sendMock = vi.fn(async () => undefined);
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sendMock.mockClear();
  (window as unknown as { piDesktop: { send: typeof sendMock } }).piDesktop = { send: sendMock };
  useDesktopStore.setState({
    memory: [
      makeEntry({ id: "mem_1", kind: "decision", title: "决策条目", pinned: true }),
      makeEntry({ id: "mem_2", kind: "pitfall", title: "踩坑条目", pinned: false }),
      makeEntry({ id: "mem_3", kind: "fact", title: "归档条目", status: "archived", pinned: false })
    ],
    snapshot: { ...useDesktopStore.getState().snapshot, workspace: "D:\\repo\\PiDesktop", agentId: "coder" }
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

describe("MemoryPanelContent (v5)", () => {
  it("renders active atomic entries, filters by kind, and opens entry in center", () => {
    const onSelectEntry = vi.fn();
    act(() => {
      root.render(<MemoryPanelContent onSelectEntry={onSelectEntry} />);
    });

    expect(container.textContent).toContain("决策条目");
    expect(container.textContent).toContain("踩坑条目");
    expect(container.textContent).not.toContain("归档条目");

    const pitfallBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("踩坑"))!;
    act(() => { pitfallBtn.click(); });
    expect(container.textContent).not.toContain("决策条目");
    expect(container.textContent).toContain("踩坑条目");

    const cardBtn = container.querySelector(".memory-card-main") as HTMLButtonElement;
    act(() => { cardBtn.click(); });
    expect(onSelectEntry).toHaveBeenCalledWith(expect.objectContaining({ id: "mem_2" }));
  });

  it("toggles archive state via memory.update", async () => {
    act(() => {
      root.render(<MemoryPanelContent onSelectEntry={vi.fn()} />);
    });
    const archiveBtn = container.querySelector('button[aria-label="归档 决策条目"]') as HTMLButtonElement;
    await act(async () => { archiveBtn.click(); });
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "memory.update",
      id: "mem_1",
      status: "archived"
    }));
  });
});
