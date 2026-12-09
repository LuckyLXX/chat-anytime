// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SshHostSummary } from "../../../shared/protocol";
import type { SshBatchHostRow, SshBatchSummary } from "../../../shared/ssh-batch";
import { SshBatchWorkbench } from "./SshBatchWorkbench";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const hosts: SshHostSummary[] = [
  { id: "h1", name: "prod-01", host: "10.0.0.1", port: 22, username: "root", hasPassword: true, groupId: "g1" },
  { id: "h2", name: "prod-02", host: "10.0.0.2", port: 22, username: "root", hasPassword: true, groupId: "g1" },
  { id: "h3", name: "prod-03", host: "10.0.0.3", port: 22, username: "root", hasPassword: true, groupId: "g1" }
];

function makeRow(overrides: Partial<SshBatchHostRow> & { hostId: string; hostName: string }): SshBatchHostRow {
  return {
    endpoint: `root@10.0.0.1:22`,
    status: "success",
    exitCode: 0,
    stdoutChars: 12,
    stderrChars: 0,
    durationMs: 600,
    preview: "nginx/1.26.2",
    outputHash: "same-hash-01",
    ...overrides
  };
}

function makeBatch(overrides: Partial<SshBatchSummary> = {}): SshBatchSummary {
  const rows = overrides.hosts ?? [
    makeRow({ hostId: "h1", hostName: "prod-01", outputHash: "ok-hash" }),
    makeRow({ hostId: "h2", hostName: "prod-02", outputHash: "ok-hash" }),
    makeRow({ hostId: "h3", hostName: "prod-03", status: "failed", exitCode: 3, error: "退出码 3 · inactive", preview: "inactive", outputHash: "err-hash" })
  ];
  const success = rows.filter((row) => row.status === "success").length;
  const failed = rows.filter((row) => row.status === "failed").length;
  const error = rows.filter((row) => row.status === "error").length;
  const done = rows.filter((row) => row.status !== "queued" && row.status !== "running").length;
  return {
    id: "ssh-batch-1",
    title: "16:20 · 巡检",
    command: "nginx -v && systemctl is-active nginx",
    source: "ai",
    status: "finished",
    createdAt: 1_000,
    endedAt: 3_000,
    concurrency: 4,
    timeoutMs: 60_000,
    hosts: rows,
    totals: { total: rows.length, queued: 0, running: 0, success, failed, error, canceled: 0, notRun: 0, done },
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

async function mountWorkbench(options: {
  batches?: SshBatchSummary[];
  fullscreen?: boolean;
  initialHostIds?: string[];
  onSendToChat?: (prompt: string) => void;
  onToggleFullscreen?: () => void;
} = {}) {
  const batches = options.batches ?? [makeBatch()];
  const ssh = vi.fn(async (command: { type: string; batchId?: string; hostId?: string; hostIds?: string[]; command?: string; confirmDangerous?: boolean }) => {
    if (command.type === "hosts") {
      return { kind: "hosts", hosts, groups: [{ id: "g1", name: "生产集群" }], connectedHostIds: [] };
    }
    if (command.type === "ssh.batch.list") {
      return { kind: "ssh-batches", batches };
    }
    if (command.type === "ssh.batch.detail") {
      const target = batches.find((item) => item.id === command.batchId) ?? batches[0]!;
      const stdout = command.hostId === "h3" ? "inactive" : "nginx/1.26.2\nactive";
      const stderr = command.hostId === "h3" ? "nginx.service dead" : "";
      return { kind: "ssh-batch-detail", detail: { summary: target, hostId: command.hostId, stdout, stderr } };
    }
    if (command.type === "ssh.batch.start") {
      const next = makeBatch({ id: "ssh-batch-new", command: command.command ?? "uptime", source: "manual" });
      return { kind: "ssh-batch", batch: next };
    }
    return { kind: "void" };
  });

  vi.stubGlobal("window", {
    ...globalThis.window,
    piDesktop: {
      ssh,
      onSshHostsChanged: () => () => {},
      onSshBatchProgress: () => () => {}
    }
  });

  await act(async () => {
    root.render(
      <SshBatchWorkbench
        fullscreen={options.fullscreen}
        initialHostIds={options.initialHostIds}
        onSendToChat={options.onSendToChat}
        onToggleFullscreen={options.onToggleFullscreen}
      />
    );
  });
  await act(async () => {});
  return { ssh };
}

describe("SshBatchWorkbench", () => {
  it("默认进入差异归类视图：异常组置顶，同指纹主机合并且每组仅按需拉 1 次详情", async () => {
    const { ssh } = await mountWorkbench();
    const cards = container.querySelectorAll(".ssh-wb-group-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]!.classList.contains("is-problem")).toBe(true);
    expect(cards[0]!.textContent).toContain("prod-03");
    expect(cards[1]!.textContent).toContain("prod-01");
    expect(cards[1]!.textContent).toContain("prod-02");
    expect(cards[1]!.textContent).toContain("2 台一致");

    // 3 台主机归成 2 组 → 只拉 2 次 detail，而不是 3 次！
    const detailCalls = ssh.mock.calls.filter((call) => (call[0] as { type: string }).type === "ssh.batch.detail");
    expect(detailCalls).toHaveLength(2);
  });

  it("手动执行后保留已选目标主机，且可切换瀑布对比与单机详情", async () => {
    const { ssh } = await mountWorkbench({ initialHostIds: ["h1", "h2"] });
    const input = container.querySelector('input[aria-label="批量执行命令"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, "uptime");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = container.querySelector(".ssh-wb-inline-compose") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(ssh).toHaveBeenCalledWith(expect.objectContaining({ type: "ssh.batch.start", hostIds: ["h1", "h2"], command: "uptime" }));
    // 目标主机保留，未清空！
    expect(container.textContent).toContain("目标（2）");

    // 切到单机详情
    const detailBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("单机详情")) as HTMLButtonElement;
    await act(async () => { detailBtn.click(); });
    expect(container.querySelector(".ssh-wb-detail-split")).not.toBeNull();
  });

  it("全屏三栏模式渲染主机树与历史批次，且支持一键把差异摘要带回 AI 对话", async () => {
    const onSendToChat = vi.fn();
    await mountWorkbench({ fullscreen: true, onSendToChat });
    expect(container.querySelector(".ssh-wb-three-col")).not.toBeNull();
    expect(container.textContent).toContain("生产集群");
    expect(container.textContent).toContain("AI");

    const aiBtn = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes("把异常/差异带回 AI 分析")) as HTMLButtonElement;
    expect(aiBtn).toBeDefined();
    await act(async () => { aiBtn.click(); });
    expect(onSendToChat).toHaveBeenCalledTimes(1);
    const prompt = String(onSendToChat.mock.calls[0]?.[0] ?? "");
    expect(prompt).toContain("prod-03");
    expect(prompt).toContain("归类为 2 组");
  });
});
