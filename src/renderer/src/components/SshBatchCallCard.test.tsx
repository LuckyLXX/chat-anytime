// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SshBatchSummary } from "../../../shared/ssh-batch";
import { useDesktopStore } from "../store";
import { SshBatchCallCard, parseSshBatchToolArgs } from "./SshBatchCallCard";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  useDesktopStore.setState({ sshBatchOpenSignal: undefined, sshBatchPromptSignal: undefined });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const sampleBatch: SshBatchSummary = {
  id: "ssh-batch-abc123",
  title: "16:20 · 巡检",
  command: "df -h /",
  source: "ai",
  status: "finished",
  createdAt: 1_000,
  endedAt: 2_500,
  concurrency: 4,
  timeoutMs: 60_000,
  hosts: [
    { hostId: "h1", hostName: "prod-01", endpoint: "root@10.0.0.1:22", status: "success", exitCode: 0, stdoutChars: 20, stderrChars: 0, preview: "/ 40%", outputHash: "h-ok" },
    { hostId: "h2", hostName: "prod-02", endpoint: "root@10.0.0.2:22", status: "failed", exitCode: 1, stdoutChars: 0, stderrChars: 18, error: "退出码 1 · no disk", preview: "no disk", outputHash: "h-err" }
  ],
  totals: { total: 2, queued: 0, running: 0, success: 1, failed: 1, error: 0, canceled: 0, notRun: 0, done: 2 }
};

describe("SshBatchCallCard", () => {
  it("有内存批次时只露出异常主机，点按钮能双向触发右侧控制台与 AI 排查信号", async () => {
    vi.stubGlobal("window", {
      ...globalThis.window,
      piDesktop: {
        ssh: vi.fn(async () => ({ kind: "ssh-batch-detail", detail: { summary: sampleBatch } })),
        onSshBatchProgress: () => () => {}
      }
    });

    const parsed = parseSshBatchToolArgs({ action: "run", command: "df -h /", hosts: ["prod-01", "prod-02"] })!;
    await act(async () => {
      root.render(
        <SshBatchCallCard
          call={parsed}
          executionStatus="completed"
          executionOutput="批次 ssh-batch-abc123 · 已结束 · 共 2 台（成功 1 · 失败 1）"
        />
      );
    });
    await act(async () => {});

    // 默认只显示异常主机 prod-02，不撑爆聊天气泡
    expect(container.textContent).toContain("prod-02");
    expect(container.textContent).not.toContain("prod-01");

    // 点击「右侧控制台」发出打开信号
    const openBtn = container.querySelector(".ssh-batch-call-open") as HTMLButtonElement;
    await act(async () => { openBtn.click(); });
    expect(useDesktopStore.getState().sshBatchOpenSignal).toEqual(expect.objectContaining({
      batchId: "ssh-batch-abc123",
      viewMode: "grouped"
    }));

    // 点击「让 AI 排查异常」发出诊断提示信号
    const diagnoseBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("让 AI 排查异常")) as HTMLButtonElement;
    await act(async () => { diagnoseBtn.click(); });
    expect(useDesktopStore.getState().sshBatchPromptSignal?.prompt).toContain("prod-02");
  });

  it("内存批次已清除时优雅降级到回执文本摘要", async () => {
    vi.stubGlobal("window", {
      ...globalThis.window,
      piDesktop: {
        ssh: vi.fn(async () => { throw new Error("批次不存在"); }),
        onSshBatchProgress: () => () => {}
      }
    });
    const parsed = parseSshBatchToolArgs({ action: "run", command: "uptime" })!;
    await act(async () => {
      root.render(
        <SshBatchCallCard
          call={parsed}
          executionStatus="completed"
          executionOutput={"批次 ssh-batch-old · 已结束 · 共 3 台（成功 2 · 失败 1）\n命令：uptime\n- prod-03（root@10.0.0.3:22）· 失败 · 退出码 1"}
        />
      );
    });
    await act(async () => {});
    expect(container.textContent).toContain("已结束 · 3 台");
    expect(container.textContent).toContain("成功 2 · 失败 1");
  });
});
