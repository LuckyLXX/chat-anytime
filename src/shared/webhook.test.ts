import { describe, expect, it } from "vitest";
import {
  branchMatchesPatterns,
  coalesceWebhookEvents,
  computeWebhookDedupeKey,
  evaluateWebhookFilter,
  formatWebhookPromptForDirectTask,
  formatWebhookPromptForPersonal,
  matchPersonalRouteForWebhook,
  normalizeWebhookConfig,
  normalizeWebhookPayload,
  normalizeWebhookRule,
  summarizeWebhookEvent,
  WEBHOOK_DEFAULT_PORT
} from "./webhook.js";
import type { PersonalDispatchRoute, WebhookRule } from "./protocol.js";

const GITEE_RULE: WebhookRule = {
  id: "order-svc",
  name: "订单服务审查",
  enabled: true,
  provider: "gitee",
  authMode: "gitee-sign",
  secretConfigured: true,
  events: ["push", "merge_request"],
  branches: ["main", "release/*"],
  deliveryMode: "personal-main",
  accessMode: "read-only",
  autoFetchWorktree: true,
  debounceSeconds: 10
};

describe("shared/webhook", () => {
  it("归一化规则与网关配置，过滤非法 id 与越界端口", () => {
    expect(normalizeWebhookRule({ id: "bad/id", name: "x" })).toBeUndefined();
    const cfg = normalizeWebhookConfig({
      enabled: true,
      host: "0.0.0.0",
      port: 80,
      rules: [
        { id: "gitee-cr", provider: "gitee", branches: ["main", "main", "release/*"], debounceSeconds: 999 },
        { id: "gitee-cr", provider: "github" }
      ]
    });
    expect(cfg.host).toBe("0.0.0.0");
    expect(cfg.port).toBe(WEBHOOK_DEFAULT_PORT);
    expect(cfg.rules).toHaveLength(1);
    expect(cfg.rules[0]!.authMode).toBe("gitee-sign");
    expect(cfg.rules[0]!.accessMode).toBe("read-only");
    expect(cfg.rules[0]!.debounceSeconds).toBe(120);
    expect(cfg.rules[0]!.branches).toEqual(["main", "release/*"]);
  });

  it("解析 Gitee Push Hook 并提取仓库、分支、commit 与改动文件", () => {
    const event = normalizeWebhookPayload({
      rule: GITEE_RULE,
      deliveryId: "del-1",
      headers: { "x-gitee-event": "Push Hook" },
      receivedAt: 1000,
      body: {
        ref: "refs/heads/release/1.2",
        before: "1111111111111111111111111111111111111111",
        after: "2222222222222222222222222222222222222222",
        repository: {
          name: "order-svc",
          full_name: "pay/order-svc",
          git_ssh_url: "git@gitee.corp:pay/order-svc.git"
        },
        pusher: { name: "张三" },
        commits: [
          {
            id: "2222222222222222222222222222222222222222",
            message: "feat: 调整订单扣减事务",
            author: { name: "张三" },
            modified: ["src/order.ts"],
            added: ["src/order.test.ts"]
          }
        ]
      }
    });
    expect(event.eventType).toBe("push");
    expect(event.branch).toBe("release/1.2");
    expect(event.repoFullName).toBe("pay/order-svc");
    expect(event.changedFiles).toEqual(["src/order.test.ts", "src/order.ts"]);
    expect(evaluateWebhookFilter(GITEE_RULE, event)).toEqual({ allow: true });
    expect(summarizeWebhookEvent(event)).toContain("pay/order-svc@release/1.2");
  });

  it("识别 Gitee Test Hook / Ping、删分支、关闭 PR 与 [skip review]", () => {
    const ping = normalizeWebhookPayload({
      rule: GITEE_RULE,
      deliveryId: "del-ping",
      headers: { "x-gitee-event": "Test Hook", "x-gitee-ping": "true" },
      receivedAt: 1000,
      body: { hook_name: "test_hooks" }
    });
    expect(ping.eventType).toBe("ping");
    expect(evaluateWebhookFilter(GITEE_RULE, ping).allow).toBe(false);

    const deleteBranch = normalizeWebhookPayload({
      rule: GITEE_RULE,
      deliveryId: "del-del",
      headers: { "x-gitee-event": "Push Hook" },
      receivedAt: 1000,
      body: { ref: "refs/heads/main", after: "0000000000000000000000000000000000000000" }
    });
    expect(evaluateWebhookFilter(GITEE_RULE, deleteBranch).allow).toBe(false);

    const closedPr = normalizeWebhookPayload({
      rule: GITEE_RULE,
      deliveryId: "del-pr",
      headers: { "x-gitee-event": "Merge Request Hook" },
      receivedAt: 1000,
      body: {
        action: "merge",
        pull_request: { number: 12, title: "fix", source_branch: "feat/a", target_branch: "main" }
      }
    });
    expect(evaluateWebhookFilter(GITEE_RULE, closedPr).allow).toBe(false);

    const skipped = normalizeWebhookPayload({
      rule: GITEE_RULE,
      deliveryId: "del-skip",
      headers: { "x-gitee-event": "Push Hook" },
      receivedAt: 1000,
      body: {
        ref: "refs/heads/main",
        after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        commits: [{ id: "aaa", message: "chore: format [skip review]" }]
      }
    });
    expect(evaluateWebhookFilter(GITEE_RULE, skipped).allow).toBe(false);
  });

  it("Gitee PR 命中目标分支即放行，且能按仓库名匹配 PersonalDispatchRoute", () => {
    expect(branchMatchesPatterns("release/v2", ["main", "release/*"])).toBe(true);
    const prEvent = normalizeWebhookPayload({
      rule: GITEE_RULE,
      deliveryId: "del-pr-open",
      headers: { "x-gitee-event": "Merge Request Hook" },
      receivedAt: 2000,
      body: {
        action: "open",
        repository: { name: "order-svc", full_name: "pay/order-svc" },
        pull_request: {
          number: 42,
          title: "优化库存锁定",
          source_branch: "feat/lock",
          target_branch: "main",
          head: { sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
          base: { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
        }
      }
    });
    expect(evaluateWebhookFilter(GITEE_RULE, prEvent)).toEqual({ allow: true });

    const routes: PersonalDispatchRoute[] = [
      { id: "r1", name: "订单服务", aliases: ["order-svc", "pay/order-svc"], workspace: "D:\\work\\order-svc", agentId: "reviewer" }
    ];
    expect(matchPersonalRouteForWebhook(GITEE_RULE, prEvent, routes)?.id).toBe("r1");
  });

  it("防抖合并连续推送时保留最早 beforeSha 与最新 afterSha，并生成隔离提示词", () => {
    const e1 = normalizeWebhookPayload({
      rule: GITEE_RULE,
      deliveryId: "d1",
      headers: { "x-gitee-event": "Push Hook", "x-gitee-delivery": "uuid-1" },
      receivedAt: 1000,
      body: {
        ref: "refs/heads/main",
        before: "1111111111111111111111111111111111111111",
        after: "2222222222222222222222222222222222222222",
        repository: { full_name: "pay/order-svc" },
        commits: [{ id: "222222222222", message: "first", modified: ["a.ts"] }]
      }
    });
    const e2 = normalizeWebhookPayload({
      rule: GITEE_RULE,
      deliveryId: "d2",
      headers: { "x-gitee-event": "Push Hook" },
      receivedAt: 2000,
      body: {
        ref: "refs/heads/main",
        before: "2222222222222222222222222222222222222222",
        after: "3333333333333333333333333333333333333333",
        repository: { full_name: "pay/order-svc" },
        commits: [{ id: "333333333333", message: "second", modified: ["b.ts"] }]
      }
    });
    expect(computeWebhookDedupeKey("order-svc", { "x-gitee-delivery": "uuid-1" }, e1)).toBe("order-svc:hdr:uuid-1");
    const merged = coalesceWebhookEvents([e1, e2]);
    expect(merged.beforeSha).toBe("1111111111111111111111111111111111111111");
    expect(merged.afterSha).toBe("3333333333333333333333333333333333333333");
    expect(merged.coalescedCount).toBe(2);
    expect(merged.changedFiles).toEqual(["a.ts", "b.ts"]);

    const prompt = formatWebhookPromptForPersonal({
      rule: GITEE_RULE,
      event: merged,
      resolvedWorkspace: "D:\\work\\order-svc",
      resolvedAgentId: "reviewer",
      effectiveAccessMode: "read-only"
    });
    expect(prompt).toContain("<untrusted_webhook_data>");
    expect(prompt).toContain("task_dispatch.gitTarget");
    expect(prompt).toContain("3333333333333333333333333333333333333333");

    const directPrompt = formatWebhookPromptForDirectTask({ rule: GITEE_RULE, event: merged });
    expect(directPrompt).toContain("git diff 1111111111111111111111111111111111111111..3333333333333333333333333333333333333333");
  });
});
