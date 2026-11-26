// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SshGroupSummary, SshHostSummary } from "../../../shared/protocol";
import { SshPanel } from "./SshPanel";

/**
 * 结构钩子契约测试（2026-09-27）。
 *
 * 为什么需要：`docs/theme-guide.md` 与 skill 的检查器一直把
 * `data-control="ssh-host-delete"` 写成公开主题控件，但 `SshPanel` 的删除按钮
 * **从来没有**这个属性（只有 `.ghost-button.ghost-icon.danger` 类名）——文档
 * 承诺了不存在的钩子。本轮补齐属性，并用这里钉住「已有 + 新增」两类钩子：
 * 主机列表是异步拉取的（`ssh { type: "hosts" }`），所以必须桩住 IPC 等它落地，
 * 否则删除按钮根本不在 DOM 里（SSR 首屏只有加载骨架）。
 */

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const host: SshHostSummary = {
  id: "host-1",
  name: "测试主机",
  host: "10.0.0.8",
  port: 22,
  username: "root",
  hasPassword: true
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

interface RenderHandlers {
  /** 触发主进程推的「主机清单已变」信号（AI 后台导入时走这条）。 */
  emitHostsChanged(): Promise<void>;
  /** ssh 命令的调用记录（验证刷新是否真的重新拉了一次）。 */
  ssh: ReturnType<typeof vi.fn>;
}

/** happy-dom 的 localStorage 拿不到时（本文件 stub 了 window）自己造一个最小实现。 */
function memoryStorage(seed: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(seed));
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => { map.delete(key); },
    setItem: (key: string, value: string) => { map.set(key, value); }
  } as Storage;
}

async function renderHosts(hosts: SshHostSummary[], groups: SshGroupSummary[] = [], storage?: Storage): Promise<RenderHandlers> {
  let notifyHostsChanged: (() => void) | undefined;
  const ssh = vi.fn(async (command: { type: string }) => {
    // 连接测试走异步入口（主进程握手 + 一条 echo 往返），桩一个固定结果。
    if (command.type === "host.test") {
      return { kind: "host-tested", result: { hostId: hosts[0]?.id ?? "", ok: true, connectMs: 480, roundTripMs: 142 } };
    }
    return { kind: "hosts", hosts, groups, connectedHostIds: [] };
  });
  vi.stubGlobal("window", {
    ...globalThis.window,
    ...(storage ? { localStorage: storage } : {}),
    piDesktop: {
      ssh,
      onSshHostsChanged: (listener: () => void) => {
        notifyHostsChanged = listener;
        return () => { notifyHostsChanged = undefined; };
      }
    }
  });
  await act(async () => {
    root.render(<SshPanel onConnect={() => {}} />);
  });
  // 主机清单落地后再刷一帧，避免断言读到加载骨架
  await act(async () => {});
  return {
    emitHostsChanged: async () => { await act(async () => { notifyHostsChanged?.(); }); },
    ssh
  };
}

describe("SshPanel theme hooks", () => {
  it("carries the public theme hooks of the SSH host panel", async () => {
    await renderHosts([host]);
    expect(container.querySelector("[data-pane=\"ssh\"]")).not.toBeNull();
    // 首屏（列表态）就能看到的钩子
    for (const control of ["ssh-host-create", "ssh-host-connect", "ssh-host-delete", "ssh-host-test", "ssh-group-create"]) {
      expect(container.querySelector(`[data-control="${control}"]`), `${control} 钩子缺失`).not.toBeNull();
    }
  });

  it("keeps the save hook inside the host form (only present while editing)", async () => {
    await renderHosts([host]);
    expect(container.querySelector("[data-control=\"ssh-host-save\"]")).toBeNull();
    const create = container.querySelector("[data-control=\"ssh-host-create\"]") as HTMLButtonElement;
    await act(async () => { create.click(); });
    expect(container.querySelector("[data-control=\"ssh-host-save\"]")).not.toBeNull();
  });

  it("keeps the delete action distinguishable for themes (danger class + aria-label)", async () => {
    await renderHosts([host]);
    const remove = container.querySelector("[data-control=\"ssh-host-delete\"]");
    expect(remove?.getAttribute("aria-label")).toBe(`删除 ${host.name}`);
    expect(remove?.className).toContain("danger");
  });

  it("shows the round-trip latency after testing a host, without touching the terminal", async () => {
    const handlers = await renderHosts([host]);
    const test = container.querySelector("[data-control=\"ssh-host-test\"]") as HTMLButtonElement;
    await act(async () => { test.click(); });
    // 只在面板上显示数字：host.test 走现有连接的一条 exec 通道，不开终端 tab。
    expect(handlers.ssh).toHaveBeenCalledWith({ type: "host.test", hostId: host.id });
    expect(container.textContent).toContain("往返 142ms");
  });

  // AI 在后台导入/改分组后，已打开的面板必须自己跟上（否则用户看不到新主机，
  // 得先切走再切回来）。事件只带「变了」这一个信息，数据仍由面板重新拉。
  it("re-fetches the host list when the main process reports a change", async () => {
    const handlers = await renderHosts([host]);
    expect(handlers.ssh).toHaveBeenCalledTimes(1);
    await handlers.emitHostsChanged();
    expect(handlers.ssh).toHaveBeenCalledTimes(2);
    expect((handlers.ssh.mock.calls[1] as unknown[])[0]).toEqual({ type: "hosts" });
  });
});

/** 在受控输入框里敲字（React 19 的 onChange 走原生 input 事件）。 */
async function typeSearch(text: string): Promise<void> {
  const input = container.querySelector("input[aria-label=\"搜索 SSH 主机\"]") as HTMLInputElement | null;
  expect(input, "搜索输入框缺失").not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, text);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const groupProd: SshGroupSummary = { id: "g-prod", name: "生产环境" };
const groupStage: SshGroupSummary = { id: "g-stage", name: "预发" };
const prodHost: SshHostSummary = { ...host, id: "host-prod", name: "web-01", host: "10.1.1.5", port: 22, groupId: groupProd.id };
const stageHost: SshHostSummary = { ...host, id: "host-stage", name: "cache-02", host: "192.168.7.9", port: 2222, username: "deploy", groupId: groupStage.id };

/**
 * 分组默认折叠 + 面板内搜索（issue #4）。
 * 用户原话：每次打开都全部展开，连接数多时要找很久，希望默认折叠；并希望能按
 * ip / 命名 / 文件夹名搜索。这两条都是纯渲染端行为，不能靠人工点点点验收。
 */
describe("SshPanel group collapse & search", () => {
  it("collapses every group by default and expands on header click", async () => {
    await renderHosts([prodHost, stageHost], [groupProd, groupStage], memoryStorage());
    expect(container.textContent).toContain("生产环境");
    // 默认折叠：主机行不渲染，但分组头与计数在
    expect(container.textContent).not.toContain("web-01");
    const head = container.querySelector(".ssh-group-head") as HTMLElement;
    await act(async () => { head.click(); });
    expect(container.textContent).toContain("web-01");
  });

  it("restores the groups the user expanded last time", async () => {
    // 只钉「展开态跨面板重开保留」：存的是展开键而非折叠键，没记录 = 全折叠。
    await renderHosts([prodHost, stageHost], [groupProd, groupStage], memoryStorage({ "pidesktop.sshExpandedGroups": JSON.stringify([groupStage.id]) }));
    expect(container.textContent).toContain("cache-02");
    expect(container.textContent).not.toContain("web-01");
  });

  it("persists the expanded set when a header is clicked", async () => {
    const storage = memoryStorage();
    await renderHosts([prodHost], [groupProd], storage);
    const head = container.querySelector(".ssh-group-head") as HTMLElement;
    await act(async () => { head.click(); });
    expect(JSON.parse(storage.getItem("pidesktop.sshExpandedGroups") ?? "[]")).toEqual([groupProd.id]);
  });

  it("keeps the single ungrouped bucket expanded (nothing to collapse yet)", async () => {
    // 还没建分组时只有一个「主机」桶，折叠等于把所有主机藏起来——那不是 issue 的诉求。
    await renderHosts([host], [], memoryStorage());
    expect(container.textContent).toContain(host.name);
  });

  it("filters hosts by ip, name, port, username and group name", async () => {
    await renderHosts([prodHost, stageHost], [groupProd, groupStage], memoryStorage());

    await typeSearch("192.168");
    expect(container.textContent).toContain("cache-02");
    expect(container.textContent).not.toContain("web-01");

    await typeSearch("web-01");
    expect(container.textContent).toContain("web-01");
    expect(container.textContent).not.toContain("cache-02");

    await typeSearch("deploy");
    expect(container.textContent).toContain("cache-02");

    // 分组名命中：整组露出，组名与组内主机都在
    await typeSearch("生产");
    expect(container.textContent).toContain("生产环境");
    expect(container.textContent).toContain("web-01");
    expect(container.textContent).not.toContain("预发");
  });

  it("tells the user when nothing matches instead of showing an empty list", async () => {
    await renderHosts([prodHost, stageHost], [groupProd, groupStage], memoryStorage());
    await typeSearch("不存在的机器");
    expect(container.textContent).toContain("没有匹配「不存在的机器」的主机");
    expect(container.querySelector(".ssh-group-list")).toBeNull();
  });

  it("clears the query on Escape", async () => {
    await renderHosts([prodHost, stageHost], [groupProd, groupStage], memoryStorage());
    await typeSearch("192.168");
    expect(container.textContent).not.toContain("web-01");
    const input = container.querySelector("input[aria-label=\"搜索 SSH 主机\"]") as HTMLInputElement;
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(input.value).toBe("");
    expect(container.textContent).toContain("生产环境");
  });
});
