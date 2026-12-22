import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { migrateSettings } from "./settings.js";

/**
 * `DesktopSettings` 顶层全字段迁移与凭证脱敏契约（把 AGENTS.md §2 的文字约束转为可执行回归网）。
 *
 * 解决的历史事故：新增设置字段时只改 protocol.ts、漏改 settings.ts 的 `migrateSettings`，
 * 下一次任意无关设置写入都会把该字段静默抹掉。
 * `appearance-field-contract.test.ts` 覆盖了 AppearanceSettings 子树；本文件把同一门禁推广到
 * `DesktopSettings` 的全部顶层持久化字段，并机械验证敏感密钥字段绝不通过 `migrateSettings` 回写。
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string): string => readFileSync(join(here, relative), "utf8").replace(/\r\n?/gu, "\n");

const protocolSource = read("../shared/protocol.ts");
const settingsSource = read("settings.ts");

/** 运行期由主进程派生或历史废弃的顶层键（不从磁盘原样读回）。 */
const NON_PERSISTED_TOP_LEVEL_KEYS = new Set([
  "version",
  "customProvider",
  "customProviderKeyConfigured",
  "jevKeyConfigured"
]);

function desktopSettingsKeys(): string[] {
  const start = protocolSource.indexOf("export interface DesktopSettings {");
  expect(start, "protocol.ts 中找不到 DesktopSettings").toBeGreaterThan(-1);
  const end = protocolSource.indexOf("\n}", start);
  const body = protocolSource.slice(start, end);
  const stripped = body.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
  return [...stripped.matchAll(/^\s{2}([A-Za-z0-9_]+)\??:/gmu)].map((m) => m[1]!);
}

/** 为每个持久化顶层键提供一份能通过对应 normalize* 校验的非空代表值。 */
const FULL_PERSISTED_SETTINGS: Record<string, unknown> = {
  version: 2,
  shortcuts: { paletteHotkey: "CommandOrControl+Shift+Space" },
  compaction: { enabled: true, mode: "percent", thresholdPercent: 80 },
  pastedTextFold: { enabled: true, charThreshold: 800, lineThreshold: 20 },
  workspace: "/tmp/legacy-ws",
  agentWorkspaces: { default: "/tmp/agent-ws" },
  lastWorkspace: "/tmp/last-ws",
  defaultWorkspace: "/tmp/default-ws",
  model: { provider: "openai", id: "gpt-4o" },
  thinkingLevel: "high",
  accessMode: "workspace",
  providers: [
    {
      id: "openai",
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      models: [{ id: "gpt-4o", name: "GPT-4o", contextWindow: 128000, maxTokens: 16384 }]
    }
  ],
  agents: [{ id: "default", name: "默认助手", systemPrompt: "hi" }],
  currentAgentId: "default",
  appearance: { theme: "dark", themePreset: "default", customCss: "" },
  vision: { enabled: true, providerId: "openai", modelId: "gpt-4o" },
  memory: { enabled: true },
  hooks: { enabled: true },
  browser: { enabled: true },
  jev: { enabled: true },
  intranetStore: { baseUrl: "http://127.0.0.1:8788" },
  galleryMarket: { baseUrl: "http://127.0.0.1:8789" },
  themeMarket: { baseUrl: "http://127.0.0.1:8789/themes" },
  intranetUpdate: { baseUrl: "http://127.0.0.1:9000", autoCheck: true },
  im: { enabled: true, channels: [] },
  remote: { enabled: true, lanPort: 18765, deviceId: "dev-test-1", e2ee: true, relayUrl: "wss://relay.example.com" },
  personal: { enabled: true, channelEnabled: true },
  codex: { enabled: true },
  antigravity: { enabled: true },
  computer: { enabled: true },
  checkpoint: { enabled: true },
  ssh: { enabled: true },
  pinnedSessionPaths: ["/tmp/s1.jsonl"],
  archivedSessionPaths: ["/tmp/s2.jsonl"]
};

describe("DesktopSettings 全字段迁移契约", () => {
  const allKeys = desktopSettingsKeys();
  const persistedKeys = allKeys.filter((k) => !NON_PERSISTED_TOP_LEVEL_KEYS.has(k));

  it("解析出完整顶层字段表，且测试夹具覆盖每一个持久化字段", () => {
    expect(persistedKeys.length).toBeGreaterThan(20);
    const missingFromFixture = persistedKeys.filter((k) => !(k in FULL_PERSISTED_SETTINGS));
    expect(
      missingFromFixture,
      `DesktopSettings 新增了持久化字段但未补入本契约测试夹具与 migrateSettings 核验：${missingFromFixture.join(", ")}`
    ).toEqual([]);
  });

  it("settings.ts 的 migrateSettings 显式读取每一个持久化顶层字段", () => {
    const migStart = settingsSource.indexOf("export function migrateSettings(");
    expect(migStart).toBeGreaterThan(-1);
    const migBody = settingsSource.slice(migStart);
    const missingInSource = persistedKeys.filter((k) => !new RegExp(`source\\.${k}\\b`, "u").test(migBody));
    expect(missingInSource, `migrateSettings 源码未读回：${missingInSource.join(", ")}`).toEqual([]);
  });

  it("带齐所有持久化字段的配置经过 migrateSettings 后逐键保留（不为 undefined）", () => {
    const migrated = migrateSettings(FULL_PERSISTED_SETTINGS).settings as unknown as Record<string, unknown>;
    const dropped = persistedKeys.filter((k) => migrated[k] === undefined);
    expect(dropped, `migrateSettings 静默丢弃了字段：${dropped.join(", ")}`).toEqual([]);
  });

  it("migrateSettings 剥离明文密钥，不把 apiKey/secret/token 写入持久化 DesktopSettings", () => {
    const migrated = migrateSettings({
      ...FULL_PERSISTED_SETTINGS,
      customProviderApiKey: "sk-legacy-secret",
      apiKey: "sk-top-level-secret",
      secret: "top-secret",
      token: "tok-secret"
    });
    expect(migrated.legacyApiKey).toBe("sk-legacy-secret");
    const serialized = JSON.stringify(migrated.settings);
    expect(serialized).not.toContain("sk-legacy-secret");
    expect(serialized).not.toContain("sk-top-level-secret");
    expect(serialized).not.toContain("top-secret");
    expect(serialized).not.toContain("tok-secret");
  });
});
