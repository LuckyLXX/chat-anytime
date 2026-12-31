import { describe, expect, it } from "vitest";
import {
  branchMatchesPatterns,
  coalesceWebhookEvents,
  computeWebhookDedupeKey,
  computeWebhookFunnelFingerprint,
  evaluateWebhookFilter,
  evaluateWebhookFunnel,
  formatWebhookPromptForDirectTask,
  formatWebhookPromptForPersonal,
  matchPersonalRouteForWebhook,
  normalizeWebhookConfig,
  normalizeWebhookPayload,
  normalizeWebhookRule,
  normalizeWebhookSeverity,
  readJsonDotPath,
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
    expect(merged.deliveryIds).toEqual(["d1", "d2"]);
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

  it("兼容 GitLab 空格事件头、GitLab/GitHub 评论事件及无分支评论不被默认分支过滤误杀", () => {
    const gitlabRule: WebhookRule = {
      ...GITEE_RULE,
      id: "gl-svc",
      provider: "gitlab",
      authMode: "token",
      events: ["push", "merge_request", "note"],
      branches: ["main", "release/*"]
    };
    const mrWithoutObjectKind = normalizeWebhookPayload({
      rule: gitlabRule,
      deliveryId: "gl-mr-1",
      headers: { "x-gitlab-event": "Merge Request Hook" },
      receivedAt: 1000,
      body: {
        project: { name: "order-svc", path_with_namespace: "pay/order-svc" },
        object_attributes: {
          action: "open",
          iid: 7,
          title: "新增对账接口",
          source_branch: "feat/reconcile",
          target_branch: "main",
          last_commit: { id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
        }
      }
    });
    expect(mrWithoutObjectKind.eventType).toBe("merge_request");
    expect(evaluateWebhookFilter(gitlabRule, mrWithoutObjectKind)).toEqual({ allow: true });

    const gitlabNote = normalizeWebhookPayload({
      rule: gitlabRule,
      deliveryId: "gl-note-1",
      headers: { "x-gitlab-event": "Note Hook" },
      receivedAt: 2000,
      body: {
        object_kind: "note",
        project: { name: "order-svc", path_with_namespace: "pay/order-svc" },
        object_attributes: { note: "/review 请重点看事务边界", url: "https://gitlab.local/pay/order-svc/-/merge_requests/7#note_1" },
        merge_request: {
          iid: 7,
          title: "新增对账接口",
          source_branch: "feat/reconcile",
          target_branch: "main",
          last_commit: { id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
        }
      }
    });
    expect(gitlabNote.eventType).toBe("note");
    expect(gitlabNote.commentBody).toContain("/review");
    expect(gitlabNote.prNumber).toBe(7);
    expect(gitlabNote.targetBranch).toBe("main");
    expect(evaluateWebhookFilter(gitlabRule, gitlabNote)).toEqual({ allow: true });

    const githubRule: WebhookRule = {
      ...GITEE_RULE,
      id: "gh-svc",
      provider: "github",
      authMode: "hmac-sha256",
      events: ["push", "merge_request", "note"],
      branches: ["main"]
    };
    const githubIssueComment = normalizeWebhookPayload({
      rule: githubRule,
      deliveryId: "gh-note-1",
      headers: { "x-github-event": "issue_comment" },
      receivedAt: 3000,
      body: {
        action: "created",
        repository: { name: "order-svc", full_name: "pay/order-svc" },
        issue: { number: 15, title: "重构支付回调" },
        comment: { body: "/review", html_url: "https://github.local/pay/order-svc/pull/15#issuecomment-1" }
      }
    });
    expect(githubIssueComment.eventType).toBe("note");
    expect(githubIssueComment.commentBody).toBe("/review");
    expect(githubIssueComment.prNumber).toBe(15);
    expect(evaluateWebhookFilter(githubRule, githubIssueComment)).toEqual({ allow: true });
  });

  it("P3.1 通用 Webhook 解析 Alertmanager / Sentry / 自定义 fieldMap 并阻止原型链访问", () => {
    expect(readJsonDotPath({ alerts: [{ labels: { alertname: "HighCPU" } }] }, "alerts.0.labels.alertname")).toBe("HighCPU");
    expect(readJsonDotPath({ a: 1 }, "__proto__.polluted")).toBeUndefined();
    expect(readJsonDotPath({ a: 1 }, "constructor.prototype")).toBeUndefined();
    expect(normalizeWebhookSeverity("critical")).toBe("p0");
    expect(normalizeWebhookSeverity("P1")).toBe("p1");
    expect(normalizeWebhookSeverity("info")).toBe("info");

    const alertRule = normalizeWebhookRule({
      id: "ops-alerts",
      name: "监控告警",
      provider: "generic",
      events: ["generic"],
      branches: ["main"],
      cooldownSeconds: 300,
      respectQuietHours: true
    })!;
    expect(alertRule.cooldownSeconds).toBe(300);
    expect(alertRule.respectQuietHours).toBe(true);

    const alertEvent = normalizeWebhookPayload({
      rule: alertRule,
      deliveryId: "am-1",
      headers: {},
      receivedAt: 10_000,
      body: {
        status: "firing",
        groupKey: "grp-order-5xx",
        commonLabels: { service: "order-svc", alertname: "Order5xxSpike", severity: "critical" },
        commonAnnotations: { description: "订单接口 5xx 超过 5%" },
        externalURL: "https://alerts.corp/order-5xx"
      }
    });
    expect(alertEvent.eventType).toBe("generic");
    expect(alertEvent.severity).toBe("p0");
    expect(alertEvent.sourceLabel).toBe("order-svc");
    expect(alertEvent.prTitle).toBe("Order5xxSpike");
    expect(alertEvent.fingerprint).toBe("grp-order-5xx");
    // 无分支 generic 告警不被默认分支规则误杀
    expect(evaluateWebhookFilter(alertRule, alertEvent)).toEqual({ allow: true });
    expect(summarizeWebhookEvent(alertEvent)).toContain("[P0]");
    expect(summarizeWebhookEvent(alertEvent)).toContain("order-svc");

    const routes: PersonalDispatchRoute[] = [
      { id: "r1", name: "订单服务", aliases: ["order-svc"], workspace: "D:\\work\\order-svc", agentId: "ops" }
    ];
    expect(matchPersonalRouteForWebhook(alertRule, alertEvent, routes)?.id).toBe("r1");

    const customRule = normalizeWebhookRule({
      id: "custom-ticket",
      name: "工单系统",
      provider: "generic",
      events: ["generic"],
      fieldMap: {
        titlePath: "ticket.subject",
        bodyPath: "ticket.detail",
        severityPath: "ticket.level",
        fingerprintPath: "ticket.key",
        sourcePath: "ticket.system",
        urlPath: "ticket.link"
      }
    })!;
    const ticketEvent = normalizeWebhookPayload({
      rule: customRule,
      deliveryId: "tk-1",
      headers: {},
      receivedAt: 20_000,
      body: {
        ticket: {
          key: "INC-902",
          system: "itsm",
          level: "high",
          subject: "数据库连接池耗尽",
          detail: "主库活跃连接 98%",
          link: "https://itsm.corp/INC-902"
        }
      }
    });
    expect(ticketEvent.fingerprint).toBe("INC-902");
    expect(ticketEvent.severity).toBe("p1");
    expect(ticketEvent.sourceLabel).toBe("itsm");
    expect(ticketEvent.prTitle).toBe("数据库连接池耗尽");
    const prompt = formatWebhookPromptForPersonal({
      rule: customRule,
      event: ticketEvent,
      resolvedWorkspace: "D:\\home",
      effectiveAccessMode: "read-only"
    });
    expect(prompt).toContain("<untrusted_webhook_data>");
    expect(prompt).toContain("外部告警/工单/系统事件");
    expect(prompt).toContain("数据库连接池耗尽");
  });

  it("P3.1 防骚扰漏斗：冷却期内零 Token 抑制、Quiet Hours 降噪且 P0 紧急告警直通", () => {
    const rule = normalizeWebhookRule({
      id: "ops-funnel",
      name: "运维漏斗",
      provider: "generic",
      events: ["generic"],
      cooldownSeconds: 300,
      respectQuietHours: true
    })!;
    const p1Event = normalizeWebhookPayload({
      rule,
      deliveryId: "ev-1",
      headers: {},
      receivedAt: 100_000,
      body: { title: "磁盘 85%", severity: "warning", fingerprint: "disk-85", source: "node-1" }
    });
    const fp = computeWebhookFunnelFingerprint(rule, p1Event);
    expect(fp).toBe("webhook:ops-funnel:disk-85");

    // 冷却期命中 -> suppress
    const suppressed = evaluateWebhookFunnel({
      rule,
      event: p1Event,
      lastEmittedAt: 100_000,
      inQuietHours: false,
      nowMs: 160_000
    });
    expect(suppressed.action).toBe("suppress");

    // 冷却已过 + Quiet Hours + P1 -> downgrade-silent
    const downgraded = evaluateWebhookFunnel({
      rule,
      event: p1Event,
      lastEmittedAt: 100_000,
      inQuietHours: true,
      nowMs: 450_000
    });
    expect(downgraded.action).toBe("downgrade-silent");

    // Quiet Hours + P0 -> pass with urgentBypass
    const p0Event = normalizeWebhookPayload({
      rule,
      deliveryId: "ev-2",
      headers: {},
      receivedAt: 450_000,
      body: { title: "核心交易不可用", severity: "critical", fingerprint: "core-down", source: "pay-core" }
    });
    const urgent = evaluateWebhookFunnel({
      rule,
      event: p0Event,
      inQuietHours: true,
      nowMs: 450_000
    });
    expect(urgent).toMatchObject({ action: "pass", urgentBypass: true });
  });
});
