import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WebhookNormalizedEvent, WebhookRule } from "../shared/protocol.js";
import { verifyWebhookAuth, WebhookGateway } from "./webhook-gateway.js";

const tempDirs: string[] = [];
const gateways: WebhookGateway[] = [];

afterEach(async () => {
  while (gateways.length > 0) {
    await gateways.pop()!.dispose();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pidesktop-webhook-test-"));
  tempDirs.push(dir);
  return dir;
}

function giteeSign(timestamp: string, secret: string): string {
  return createHmac("sha256", secret).update(`${timestamp}\n${secret}`, "utf8").digest("base64");
}

describe("WebhookGateway", () => {
  it("verifyWebhookAuth：支持 Gitee 签名模式、时间戳过期拦截与 0.0.0.0 无鉴权拦截", () => {
    const rule: WebhookRule = {
      id: "r1",
      name: "r1",
      enabled: true,
      provider: "gitee",
      authMode: "gitee-sign",
      deliveryMode: "personal-main",
      accessMode: "read-only",
      autoFetchWorktree: true,
      debounceSeconds: 0
    };
    const now = 1_700_000_000_000;
    const ts = String(now);
    const sig = giteeSign(ts, "my-secret");

    expect(
      verifyWebhookAuth({
        rule,
        host: "0.0.0.0",
        secret: "my-secret",
        headers: { "x-gitee-timestamp": ts, "x-gitee-token": encodeURIComponent(sig) },
        url: new URL("http://localhost/webhooks/r1"),
        rawBody: Buffer.from("{}"),
        now
      }).ok
    ).toBe(true);

    // 超出 ±5 分钟拒绝
    expect(
      verifyWebhookAuth({
        rule,
        host: "0.0.0.0",
        secret: "my-secret",
        headers: { "x-gitee-timestamp": String(now - 6 * 60 * 1000), "x-gitee-token": giteeSign(String(now - 6 * 60 * 1000), "my-secret") },
        url: new URL("http://localhost/webhooks/r1"),
        rawBody: Buffer.from("{}"),
        now
      }).ok
    ).toBe(false);

    // 监听 0.0.0.0 时无鉴权模式必须拒绝
    expect(
      verifyWebhookAuth({
        rule: { ...rule, authMode: "none" },
        host: "0.0.0.0",
        headers: {},
        url: new URL("http://localhost/webhooks/r1"),
        rawBody: Buffer.from("{}"),
        now
      }).status
    ).toBe(403);

    // 兼容 10 位 Unix 秒级时间戳（签名仍按原始 timestamp 文本计算）
    const secTs = String(Math.floor(now / 1000));
    expect(
      verifyWebhookAuth({
        rule,
        host: "0.0.0.0",
        secret: "my-secret",
        headers: { "x-gitee-timestamp": secTs, "x-gitee-token": giteeSign(secTs, "my-secret") },
        url: new URL("http://localhost/webhooks/r1"),
        rawBody: Buffer.from("{}"),
        now
      }).ok
    ).toBe(true);
  });

  it("完整 HTTP 闭环：Gitee Test Hook 返回 200、签名 Push 触发 onEvent、重复投递幂等跳过、重放生效", async () => {
    const dir = createTempDir();
    const secrets = new Map<string, string>();
    const received: { rule: WebhookRule; event: WebhookNormalizedEvent }[] = [];
    const now = 1_700_000_000_000;

    const gw = new WebhookGateway({
      userDataDir: dir,
      getSecret: (id) => secrets.get(id),
      saveSecret: (id, secret) => {
        secrets.set(id, secret);
        return true;
      },
      deleteSecret: (id) => {
        secrets.delete(id);
      },
      onEvent: (rule, event) => received.push({ rule, event }),
      now: () => now
    });
    gateways.push(gw);

    const saved = gw.saveRule(
      {
        id: "gitee-cr",
        name: "Gitee 审查",
        enabled: true,
        provider: "gitee",
        authMode: "gitee-sign",
        branches: ["main"],
        deliveryMode: "personal-main",
        accessMode: "read-only",
        autoFetchWorktree: true,
        debounceSeconds: 0
      },
      "top-secret"
    );
    expect(saved.ok).toBe(true);
    expect(saved.rule?.secretConfigured).toBe(true);

    // 启动到随机空闲端口（通过 18890-19990 之间的端口测试）
    const port = 18800 + Math.floor(Math.random() * 1000);
    const startRes = await gw.saveGatewaySettings({ enabled: true, host: "127.0.0.1", port });
    expect(startRes.ok).toBe(true);
    const baseUrl = gw.status().endpoint!;
    expect(baseUrl).toContain(`127.0.0.1:${port}`);

    // 1. 签名错误返回 401
    const badRes = await fetch(`${baseUrl}/webhooks/gitee-cr`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitee-event": "Push Hook",
        "x-gitee-timestamp": String(now),
        "x-gitee-token": "wrong"
      },
      body: JSON.stringify({})
    });
    expect(badRes.status).toBe(401);

    // 2. Test Hook 返回 200 且不触发 onEvent
    const sig = giteeSign(String(now), "top-secret");
    const pingRes = await fetch(`${baseUrl}/webhooks/gitee-cr`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitee-event": "Test Hook",
        "x-gitee-ping": "true",
        "x-gitee-timestamp": String(now),
        "x-gitee-token": sig
      },
      body: JSON.stringify({ hook_name: "test_hooks" })
    });
    expect(pingRes.status).toBe(200);
    expect(received).toHaveLength(0);

    // 3. 合法 Push 返回 202 并触发 onEvent
    const pushBody = JSON.stringify({
      ref: "refs/heads/main",
      before: "1111111111111111111111111111111111111111",
      after: "2222222222222222222222222222222222222222",
      repository: { name: "order-svc", full_name: "team/order-svc" },
      pusher: { name: "李四" },
      commits: [{ id: "222222222222", message: "fix: 修复并发锁", modified: ["src/lock.ts"] }]
    });
    const okRes = await fetch(`${baseUrl}/webhooks/gitee-cr`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitee-event": "Push Hook",
        "x-gitee-delivery": "delivery-001",
        "x-gitee-timestamp": String(now),
        "x-gitee-token": sig
      },
      body: pushBody
    });
    expect(okRes.status).toBe(202);
    expect(received).toHaveLength(1);
    expect(received[0]!.event.branch).toBe("main");
    expect(received[0]!.event.payloadPath).toBeTruthy();

    // 4. 同 deliveryId 重复投递被幂等跳过
    const dupRes = await fetch(`${baseUrl}/webhooks/gitee-cr`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitee-event": "Push Hook",
        "x-gitee-delivery": "delivery-001",
        "x-gitee-timestamp": String(now),
        "x-gitee-token": sig
      },
      body: pushBody
    });
    expect(dupRes.status).toBe(202);
    expect(received).toHaveLength(1);

    // 5. 手动重放历史投递再次触发 onEvent
    const acceptedLog = gw.deliveries().find((d) => d.status === "accepted")!;
    const replay = gw.redeliver(acceptedLog.id);
    expect(replay.ok).toBe(true);
    expect(received).toHaveLength(2);
  });

  it("支持表单 payload= 编码、无交付头短窗口 TTL 去重、结果回写与退出前清理防抖桶", async () => {
    const dir = createTempDir();
    const secrets = new Map<string, string>();
    const received: { rule: WebhookRule; event: WebhookNormalizedEvent }[] = [];
    let currentTime = 1_700_000_000_000;

    const gw = new WebhookGateway({
      userDataDir: dir,
      getSecret: (id) => secrets.get(id),
      saveSecret: (id, secret) => {
        secrets.set(id, secret);
        return true;
      },
      deleteSecret: (id) => {
        secrets.delete(id);
      },
      onEvent: (rule, event) => received.push({ rule, event }),
      now: () => currentTime
    });
    gateways.push(gw);

    gw.saveRule(
      {
        id: "gh-form",
        name: "GitHub 表单规则",
        enabled: true,
        provider: "github",
        authMode: "hmac-sha256",
        events: ["push", "note"],
        branches: ["main"],
        deliveryMode: "direct",
        accessMode: "read-only",
        autoFetchWorktree: true,
        debounceSeconds: 0
      },
      "form-secret"
    );
    gw.saveRule(
      {
        id: "gl-debounced",
        name: "GitLab 防抖规则",
        enabled: true,
        provider: "gitlab",
        authMode: "token",
        events: ["push"],
        branches: ["main"],
        deliveryMode: "direct",
        accessMode: "read-only",
        autoFetchWorktree: true,
        debounceSeconds: 30
      },
      "gl-token"
    );

    const port = 19000 + Math.floor(Math.random() * 900);
    // 并发多次 saveGatewaySettings 应串行化且不产生 EADDRINUSE
    const [r1, r2] = await Promise.all([
      gw.saveGatewaySettings({ enabled: true, host: "127.0.0.1", port }),
      gw.saveGatewaySettings({ enabled: true, host: "127.0.0.1", port })
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const baseUrl = gw.status().endpoint!;

    // 1. application/x-www-form-urlencoded (payload=...) + HMAC-SHA256 验签
    const noteJson = JSON.stringify({
      action: "created",
      repository: { name: "order-svc", full_name: "pay/order-svc" },
      issue: { number: 88, title: "支付优化" },
      comment: { body: "/review" }
    });
    const formBody = `payload=${encodeURIComponent(noteJson)}`;
    const formSig = `sha256=${createHmac("sha256", "form-secret").update(Buffer.from(formBody, "utf8")).digest("hex")}`;
    const formRes1 = await fetch(`${baseUrl}/webhooks/gh-form`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-github-event": "issue_comment",
        "x-hub-signature-256": formSig
      },
      body: formBody
    });
    expect(formRes1.status).toBe(202);
    expect(received).toHaveLength(1);
    expect(received[0]!.event.commentBody).toBe("/review");

    // 2. 无交付头时，10 秒内重复投递会被短窗口去重
    currentTime += 10_000;
    const formResDup = await fetch(`${baseUrl}/webhooks/gh-form`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-github-event": "issue_comment",
        "x-hub-signature-256": formSig
      },
      body: formBody
    });
    expect(formResDup.status).toBe(202);
    expect(received).toHaveLength(1);
    expect(gw.deliveries()[0]!.status).toBe("duplicate");

    // 3. 超过 30 秒退化窗口后，再次发相同 /review 评论必须能重新触发
    currentTime += 31_000;
    const formResAgain = await fetch(`${baseUrl}/webhooks/gh-form`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-github-event": "issue_comment",
        "x-hub-signature-256": formSig
      },
      body: formBody
    });
    expect(formResAgain.status).toBe(202);
    expect(received).toHaveLength(2);

    // 4. 运行时结果回写：更新投递记录状态与原因
    const latestId = received[1]!.event.deliveryId;
    gw.updateDeliveryOutcome([latestId], "error", "直连模式未配置工作区");
    const updated = gw.deliveries().find((d) => d.id === latestId)!;
    expect(updated.status).toBe("error");
    expect(updated.reason).toContain("未配置工作区");

    // 5. 表单载荷保存为标准 JSON，重放应成功
    expect(gw.redeliver(latestId).ok).toBe(true);
    expect(received).toHaveLength(3);

    // 6. 防抖窗口内 dispose()：将未发出的投递标为 error 并清除 seen，避免假成功与永久误去重
    const glPush = JSON.stringify({
      object_kind: "push",
      ref: "refs/heads/main",
      after: "9999999999999999999999999999999999999999",
      project: { name: "order-svc", path_with_namespace: "pay/order-svc" },
      commits: [{ id: "999999999999", message: "fix: test" }]
    });
    const glRes = await fetch(`${baseUrl}/webhooks/gl-debounced`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitlab-event": "Push Hook",
        "x-gitlab-token": "gl-token"
      },
      body: glPush
    });
    expect(glRes.status).toBe(202);
    const pendingDelivery = gw.deliveries()[0]!;
    expect(pendingDelivery.reason).toContain("防抖合并等待中");
    await gw.dispose();
    const afterDispose = gw.deliveries().find((d) => d.id === pendingDelivery.id)!;
    expect(afterDispose.status).toBe("error");
    expect(afterDispose.reason).toContain("应用退出");
  });
});
