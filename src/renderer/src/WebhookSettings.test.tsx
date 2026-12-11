// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeCommand } from "../../shared/protocol";
import { useDesktopStore } from "./store";
import { WebhookSettings } from "./WebhookSettings";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const sent: RuntimeCommand[] = [];
let host: HTMLDivElement | undefined;
let root: Root | undefined;

function seedStore(overrides: Partial<ReturnType<typeof useDesktopStore.getState>> = {}): void {
  sent.length = 0;
  Object.defineProperty(window, "piDesktop", {
    configurable: true,
    value: {
      send: vi.fn((command: RuntimeCommand) => {
        sent.push(command);
        return Promise.resolve();
      }),
      chooseWorkspace: vi.fn(() => Promise.resolve(undefined))
    }
  });
  useDesktopStore.setState({
    settings: {
      ...useDesktopStore.getState().settings,
      personal: {
        enabled: true,
        routes: [{ id: "r1", name: "订单服务", aliases: ["order-svc"], workspace: "D:\\work\\order-svc", agentId: "reviewer" }]
      },
      agents: [
        { id: "reviewer", name: "代码审查专家", description: "", systemPrompt: "" } as never
      ]
    },
    webhookConfig: {
      enabled: true,
      host: "0.0.0.0",
      port: 18790,
      rules: [
        {
          id: "order-svc",
          name: "订单服务 Gitee",
          enabled: true,
          provider: "gitee",
          authMode: "gitee-sign",
          secretConfigured: true,
          events: ["push", "merge_request"],
          branches: ["main"],
          deliveryMode: "personal-main",
          accessMode: "read-only",
          autoFetchWorktree: true,
          debounceSeconds: 10
        }
      ]
    },
    webhookStatus: {
      enabled: true,
      listening: true,
      host: "0.0.0.0",
      port: 18790,
      endpoint: "http://127.0.0.1:18790",
      lanEndpoints: ["http://192.168.1.50:18790"],
      updatedAt: 1,
      ruleCount: 1,
      activeRuleCount: 1,
      recentDeliveryCount: 1
    },
    webhookDeliveries: [
      {
        id: "wh-1",
        ruleId: "order-svc",
        ruleName: "订单服务 Gitee",
        provider: "gitee",
        eventType: "push",
        rawEvent: "Push Hook",
        status: "accepted",
        httpStatus: 202,
        receivedAt: 1_700_000_000_000,
        payloadPath: "D:\\tmp\\wh-1.json",
        summary: "[gitee] pay/order-svc@main 推送 1 个提交"
      }
    ],
    ...overrides
  });
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
  }
  host?.remove();
  host = undefined;
});

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes(text));
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found;
}

describe("WebhookSettings", () => {
  it("展示网关状态、局域网地址、规则与投递历史，并支持新建/模拟/重放命令", async () => {
    seedStore();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<WebhookSettings />);
    });

    expect(sent.some((cmd) => cmd.type === "webhook.status")).toBe(true);
    expect(host.textContent).toContain("监听中 :18790");
    expect(host.textContent).toContain("http://192.168.1.50:18790");
    expect(host.textContent).toContain("订单服务 Gitee");

    // 模拟 Push
    await act(async () => {
      buttonByText(host!, "模拟 Push").click();
    });
    expect(sent.some((cmd) => cmd.type === "webhook.simulate" && cmd.ruleId === "order-svc")).toBe(true);

    // 重放
    await act(async () => {
      buttonByText(host!, "重放").click();
    });
    expect(sent.some((cmd) => cmd.type === "webhook.redeliver" && cmd.deliveryId === "wh-1")).toBe(true);

    // 新建并保存规则
    await act(async () => {
      buttonByText(host!, "新建规则").click();
    });
    expect(host.querySelectorAll("input[type='checkbox'].webhook-switch").length).toBeGreaterThanOrEqual(3);
    expect(host.querySelectorAll(".webhook-event-chip input[type='checkbox']").length).toBe(4);
    await act(async () => {
      buttonByText(host!, "保存规则").click();
    });
    const saveCmd = sent.find((cmd) => cmd.type === "webhook.rule.save");
    expect(saveCmd).toBeDefined();
    if (saveCmd?.type === "webhook.rule.save") {
      expect(saveCmd.rule.provider).toBe("gitee");
      expect(saveCmd.rule.accessMode).toBe("read-only");
      expect(saveCmd.rule.autoFetchWorktree).toBe(true);
    }
  });
});
