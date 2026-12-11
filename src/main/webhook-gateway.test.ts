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
});
