// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SshBatchHostRow, SshBatchSummary } from "../../../shared/ssh-batch";
import { SshBatchBar } from "./SshBatchBar";

/**
 * 批量执行状态栏的状态流转（组件测试）。
 *
 * 钉住五件事：① 无批次时不渲染（不占版面）；② 首帧来自 `ssh.batch.list`；
 * ③ 进行中的计数/百分比跟着 `onSshBatchProgress` 增量帧走（不轮询）；
 * ④ 逐台可展开、按需拉该台输出；⑤ 取消/关闭分别打到 cancel / clear。
 */

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function row(overrides: Partial<SshBatchHostRow> & { hostId: string }): SshBatchHostRow {
  return {
    hostName: overrides.hostId,
    endpoint: `root@10.0.0.1:22`,
    status: "queued",
    exitCode: null,
    stdoutChars: 0,
    stderrChars: 0,
    ...overrides
  };
}

function summary(overrides: Partial<SshBatchSummary> = {}): SshBatchSummary {
  const hosts = overrides.hosts ?? [row({ hostId: "h1", hostName: "生产一" })];
  const done = hosts.filter((host) => host.status !== "queued" && host.status !== "running").length;
  const success = hosts.filter((host) => host.status === "success").length;
  const failed = hosts.filter((host) => host.status === "failed").length;
  const error = hosts.filter((host) => host.status === "error").length;
  return {
    id: "batch-1",
    title: "12:00:00 · 3 台主机",
    command: "uptime",
    status: "running",
    createdAt: 1_000,
    concurrency: 4,
    timeoutMs: 60_000,
    hosts,
    totals: {
      total: hosts.length,
      queued: hosts.filter((host) => host.status === "queued").length,
      running: hosts.filter((host) => host.status === "running").length,
      success,
      failed,
      error,
      canceled: 0,
      notRun: 0,
      done
    },
    ...overrides
  };
}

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

interface HarnessHandlers {
  /** 推一帧增量进度（主进程 ssh:batch-progress）。 */
  emitProgress: (batch: SshBatchSummary) => Promise<void>;
  ssh: ReturnType<typeof vi.fn>;
}

async function renderBar(options: {
  batches: SshBatchSummary[];
  detail?: { stdout: string; stderr: string };
}): Promise<HarnessHandlers> {
  let progress: ((batch: SshBatchSummary) => void) | undefined;
  const ssh = vi.fn(async (command: { type: string; batchId?: string; hostId?: string }) => {
    if (command.type === "ssh.batch.list") return { kind: "ssh-batches", batches: options.batches };
    if (command.type === "ssh.batch.detail") {
      const detail = options.detail ?? { stdout: "up 3 days", stderr: "" };
      return { kind: "ssh-batch-detail", detail: { summary: options.batches[0], hostId: command.hostId, ...detail } };
    }
    if (command.type === "ssh.batch.cancel") return { kind: "ssh-batch", batch: options.batches[0] };
    if (command.type === "ssh.batch.clear") return { kind: "ssh-batch-cleared" };
    return { kind: "void" };
  });
  vi.stubGlobal("window", {
    ...globalThis.window,
    piDesktop: {
      ssh,
      onSshBatchProgress: (listener: (batch: SshBatchSummary) => void) => {
        progress = listener;
        return () => {
          progress = undefined;
        };
      }
    }
  });
  await act(async () => {
    root.render(<SshBatchBar />);
  });
  return {
    ssh,
    emitProgress: async (batch: SshBatchSummary) => {
      await act(async () => {
        progress?.(batch);
      });
    }
  };
}

describe("SshBatchBar", () => {
  it("没有批次时什么都不渲染", async () => {
    await renderBar({ batches: [] });
    expect(container.textContent).toBe("");
  });

  it("首帧来自 ssh.batch.list，汇总行显示进度与成功/失败数", async () => {
    await renderBar({
      batches: [
        summary({
          hosts: [
            row({ hostId: "h1", hostName: "生产一", status: "success", exitCode: 0, durationMs: 1_200 }),
            row({ hostId: "h2", hostName: "生产二", status: "failed", exitCode: 2, error: "退出码 2 · nope" }),
            row({ hostId: "h3", hostName: "生产三", status: "running" })
          ]
        })
      ]
    });
    const text = container.textContent ?? "";
    expect(text).toContain("批量执行");
    expect(text).toContain("进行中");
    expect(text).toContain("2/3 · 成功 1 · 失败 1");
    expect(text).toContain("命令：");
    expect(text).toContain("uptime");
    // 逐台一行（默认展开列表，不展开输出）。
    expect(text).toContain("生产一");
    expect(text).toContain("生产二");
    expect(text).toContain("生产三");
  });

  it("增量进度帧刷新计数，并把旧帧替换掉（不堆历史）", async () => {
    const harness = await renderBar({
      batches: [summary({ hosts: [row({ hostId: "h1", status: "running" }), row({ hostId: "h2" })] })]
    });
    expect(container.textContent).toContain("0/2 · 成功 0 · 失败 0");

    await harness.emitProgress(
      summary({
        hosts: [
          row({ hostId: "h1", hostName: "生产一", status: "success", exitCode: 0, durationMs: 900 }),
          row({ hostId: "h2", hostName: "生产二", status: "success", exitCode: 0, durationMs: 1_100 })
        ],
        status: "finished",
        endedAt: 3_000
      })
    );
    const text = container.textContent ?? "";
    expect(text).toContain("2/2 · 成功 2 · 失败 0");
    expect(text).toContain("已结束");
    // 已结束就不再显示「取消」。
    expect(container.querySelector(".ssh-batch-actions button.danger")).toBeNull();
    // 进度帧是替换不是追加：只应有一个批次选择器/一组行。
    expect(container.querySelectorAll(".ssh-batch-host")).toHaveLength(2);
  });

  it("点开某台才去拉它的输出（列表帧不带正文）", async () => {
    const harness = await renderBar({
      batches: [summary({ hosts: [row({ hostId: "h1", hostName: "生产一", status: "success", exitCode: 0, stdoutChars: 9 })] })],
      detail: { stdout: "up 3 days", stderr: "warn: disk" }
    });
    expect(harness.ssh).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ssh.batch.detail" }));

    const main = container.querySelector(".ssh-batch-host-main");
    expect(main).not.toBeNull();
    await act(async () => {
      (main as HTMLButtonElement).click();
    });

    expect(harness.ssh).toHaveBeenCalledWith({ type: "ssh.batch.detail", batchId: "batch-1", hostId: "h1" });
    const text = container.textContent ?? "";
    expect(text).toContain("up 3 days");
    expect(text).toContain("warn: disk");
    expect(text).toContain("复制该台输出");
  });

  it("复制该台输出写剪贴板", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText }, configurable: true });
    const harness = await renderBar({
      batches: [summary({ hosts: [row({ hostId: "h1", hostName: "生产一", status: "success", exitCode: 0 })], status: "finished", endedAt: 2_000 })],
      detail: { stdout: "hello", stderr: "" }
    });
    await act(async () => {
      (container.querySelector(".ssh-batch-host-main") as HTMLButtonElement).click();
    });
    const copy = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("复制该台输出"));
    expect(copy).toBeDefined();
    await act(async () => {
      (copy as HTMLButtonElement).click();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String(writeText.mock.calls[0]?.[0])).toContain("hello");
    expect(harness.ssh).toHaveBeenCalledWith(expect.objectContaining({ type: "ssh.batch.detail" }));
  });

  it("进行中可取消、结束后可关闭，两者打到不同命令", async () => {
    const harness = await renderBar({ batches: [summary({ hosts: [row({ hostId: "h1", status: "running" })] })] });
    const cancel = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("取消"));
    expect(cancel).toBeDefined();
    await act(async () => {
      (cancel as HTMLButtonElement).click();
    });
    expect(harness.ssh).toHaveBeenCalledWith({ type: "ssh.batch.cancel", batchId: "batch-1" });

    await harness.emitProgress(summary({ hosts: [row({ hostId: "h1", status: "success", exitCode: 0 })], status: "finished", endedAt: 2_000 }));
    const close = container.querySelector('button[aria-label="关闭批次"]');
    expect(close).not.toBeNull();
    await act(async () => {
      (close as HTMLButtonElement).click();
    });
    expect(harness.ssh).toHaveBeenCalledWith({ type: "ssh.batch.clear", batchId: "batch-1" });
  });

  it("折叠后只留一行摘要（最小化不丢批次）", async () => {
    await renderBar({ batches: [summary({ hosts: [row({ hostId: "h1", hostName: "生产一", status: "success", exitCode: 0 })] })] });
    const toggle = container.querySelector(".ssh-batch-toggle") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      toggle.click();
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll(".ssh-batch-host")).toHaveLength(0);
    expect(container.textContent).toContain("批量执行");
  });
});
