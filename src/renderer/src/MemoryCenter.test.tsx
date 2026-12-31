// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryEntry, MemoryOverview } from "../../shared/protocol";
import { MemoryCenter } from "./MemoryCenter";
import { useDesktopStore } from "./store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  const now = Date.UTC(2026, 10, 29);
  return {
    id: overrides.id ?? "mem_a1",
    scope: overrides.scope ?? "project",
    agentId: overrides.agentId ?? "",
    kind: overrides.kind ?? "pitfall",
    title: overrides.title ?? "SSH 必须开启 TCP_NODELAY",
    body: overrides.body ?? "否则 Nagle 导致连续输入每包等待 RTT。",
    evidence: overrides.evidence ?? "真机探针 p50 15.8ms -> 0.8ms",
    anchors: overrides.anchors ?? ["src/main/ssh.ts"],
    keywords: overrides.keywords ?? ["Nagle"],
    pinned: overrides.pinned ?? false,
    status: overrides.status ?? "active",
    useCount: overrides.useCount ?? 2,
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

const sampleOverview: MemoryOverview = {
  at: Date.UTC(2026, 10, 29),
  libraries: [
    {
      id: "project:D:\\repo\\PiDesktop",
      name: "项目库 · PiDesktop",
      library: "project",
      workspace: "D:\\repo\\PiDesktop",
      entries: [makeEntry()],
      index: {
        markdown: "[活跃索引]\n- [mem_a1][踩坑] SSH 必须开启 TCP_NODELAY",
        characters: 36,
        budget: 1400,
        entries: [{ id: "mem_a1", title: "SSH 必须开启 TCP_NODELAY", kind: "pitfall", pinned: false, placed: true, chars: 30, omitted: false }],
        omitted: 0,
        compacted: false
      },
      health: {
        total: 1,
        active: 1,
        pinned: 0,
        archived: 0,
        superseded: 0,
        chars: 40,
        byKind: { preference: 0, decision: 0, pitfall: 1, fact: 0, workflow: 0 },
        indexChars: 36,
        indexBudget: 1400,
        issues: [],
        duplicates: [],
        checkedAt: Date.UTC(2026, 10, 29)
      }
    }
  ]
};

beforeEach(() => {
  sendMock.mockClear();
  (window as unknown as { piDesktop: { send: typeof sendMock } }).piDesktop = { send: sendMock };
  useDesktopStore.setState({
    memoryOverview: sampleOverview,
    memoryExport: undefined,
    snapshot: { ...useDesktopStore.getState().snapshot, agentId: "coder" }
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

describe("MemoryCenter (v5)", () => {
  it("loads overview, selects entry, saves edits, and switches to index/health tabs", async () => {
    act(() => {
      root.render(<MemoryCenter onClose={vi.fn()} />);
    });

    expect(sendMock).toHaveBeenCalledWith({ type: "memory.overview" });
    expect(container.textContent).toContain("项目库 · PiDesktop");

    const cardBtn = container.querySelector(".memory-card-main") as HTMLButtonElement;
    await act(async () => { cardBtn.click(); });

    // 默认进入阅读视图，点击编辑后切入编辑表单并保存
    expect(container.textContent).toContain("核心内容");
    const editBtn = container.querySelector('[data-control="memory-center-edit"]') as HTMLButtonElement;
    await act(async () => { editBtn.click(); });

    const saveBtn = container.querySelector('[data-control="memory-center-save"]') as HTMLButtonElement;
    await act(async () => { saveBtn.click(); });

    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "memory.update",
      id: "mem_a1",
      library: "project"
    }));

    const detailTabs = [...container.querySelectorAll('.memory-center-detail-tabs [role="tab"]')];
    expect(detailTabs).toHaveLength(2);
    act(() => { (detailTabs[1] as HTMLButtonElement).click(); });
    expect(container.textContent).toContain("[mem_a1][踩坑]");

    const viewTabs = [...container.querySelectorAll('.memory-center-view-tabs [role="tab"]')];
    expect(viewTabs).toHaveLength(2);
    act(() => { (viewTabs[1] as HTMLButtonElement).click(); });
    expect(container.textContent).toContain("记忆库健康，无需处理");
  });

  it("supports toggling auto-organize/history search, running organize, and undoing a batch in top-level Health view", async () => {
    useDesktopStore.setState({
      memoryOrganizeStatus: {
        running: false,
        lastRunAt: Date.UTC(2026, 11, 31, 9, 0),
        recentBatches: [
          {
            id: "org_batch_1",
            at: Date.UTC(2026, 11, 31, 9, 0),
            source: "idle",
            tier: "l1+l2",
            libraryId: "project:D:\\repo\\PiDesktop",
            libraryName: "项目库 · PiDesktop",
            library: "project",
            workspace: "D:\\repo\\PiDesktop",
            scanned: 6,
            archivedCount: 2,
            supersededCount: 1,
            updatedCount: 0,
            unpinnedCount: 0,
            actions: []
          }
        ]
      }
    });
    act(() => {
      root.render(<MemoryCenter onClose={vi.fn()} />);
    });
    expect(sendMock).toHaveBeenCalledWith({ type: "memory.organize.status" });

    const viewTabs = [...container.querySelectorAll('.memory-center-view-tabs [role="tab"]')];
    act(() => { (viewTabs[1] as HTMLButtonElement).click(); });

    const checkboxes = [...container.querySelectorAll<HTMLInputElement>('.memory-organize-toggle input[type="checkbox"]')];
    expect(checkboxes).toHaveLength(2);
    await act(async () => { checkboxes[1]!.click(); });
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "memory.save",
      memory: expect.objectContaining({ historySearchEnabled: false })
    }));

    const runBtn = container.querySelector(".memory-organize-actions button.primary") as HTMLButtonElement;
    await act(async () => { runBtn.click(); });
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "memory.organize.run",
      library: "project",
      workspace: "D:\\repo\\PiDesktop",
      forceLlm: true
    }));

    const undoBtn = container.querySelector(".memory-organize-batch-meta button") as HTMLButtonElement;
    await act(async () => { undoBtn.click(); });
    expect(sendMock).toHaveBeenCalledWith({ type: "memory.organize.undo", batchId: "org_batch_1" });
  });

  it("filters semantic organize model picker via selectableCatalogModels and groups by provider using ModelSelect", async () => {
    useDesktopStore.setState({
      providers: [
        { id: "openai", name: "OpenAI 官方", configured: true },
        { id: "disabled-prov", name: "停用服务", configured: true }
      ],
      models: [
        { provider: "openai", id: "gpt-4o-mini", name: "GPT-4o Mini", configured: true, enabled: true, providerEnabled: true, input: ["text"], imageInput: false },
        { provider: "openai", id: "unconfigured", name: "未配置模型", configured: false, enabled: true, providerEnabled: true, input: ["text"], imageInput: false },
        { provider: "openai", id: "disabled-model", name: "未勾选模型", configured: true, enabled: false, providerEnabled: true, input: ["text"], imageInput: false },
        { provider: "disabled-prov", id: "hidden-m", name: "停用服务模型", configured: true, enabled: true, providerEnabled: false, input: ["text"], imageInput: false }
      ],
      settings: {
        ...useDesktopStore.getState().settings,
        memory: { enabled: true, autoOrganize: { enabled: true } }
      }
    });

    act(() => {
      root.render(<MemoryCenter onClose={vi.fn()} />);
    });
    const viewTabs = [...container.querySelectorAll('.memory-center-view-tabs [role="tab"]')];
    act(() => { (viewTabs[1] as HTMLButtonElement).click(); });

    const select = container.querySelector(".memory-organize-model-picker select") as HTMLSelectElement;
    expect(select).not.toBeNull();
    const optgroups = [...select.querySelectorAll("optgroup")].map((g) => g.label);
    expect(optgroups).toEqual(["OpenAI 官方"]);
    const optionValues = [...select.querySelectorAll("option")].map((o) => o.value);
    expect(optionValues).toEqual(["", "openai/gpt-4o-mini"]);

    // 选中模型后保存，再点「恢复默认」清空覆盖
    await act(async () => {
      select.value = "openai/gpt-4o-mini";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "memory.save",
      memory: expect.objectContaining({
        autoOrganize: expect.objectContaining({ model: { provider: "openai", id: "gpt-4o-mini" } })
      })
    }));

    const resetBtn = container.querySelector(".memory-organize-model-reset") as HTMLButtonElement;
    expect(resetBtn).not.toBeNull();
    await act(async () => { resetBtn.click(); });
    expect(sendMock).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "memory.save",
      memory: expect.objectContaining({
        autoOrganize: expect.objectContaining({ model: undefined })
      })
    }));
  });
});
