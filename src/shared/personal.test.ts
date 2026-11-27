import { describe, expect, it } from "vitest";
import {
  effectivePersonalWorkerAccessMode,
  filterPersonalDispatchAgents,
  findPersonalRouteByWorkspace,
  normalizePersonalSettings,
  PERSONAL_BUILTIN_AGENT_ID,
  PERSONAL_DEFAULT_NAME,
  PERSONAL_DEFAULT_TAGLINE,
  PERSONAL_DEFAULT_WORKER_ACCESS_MODE,
  resolvePersonalDisplayName,
  resolvePersonalPrimaryChannel,
  resolvePersonalTagline
} from "./personal.js";
import type { AgentProfile, ImChannelConfig, ImSettings } from "./protocol.js";

const FEISHU: ImChannelConfig = {
  id: "feishu",
  kind: "feishu",
  enabled: true,
  label: "主飞书",
  appId: "cli_123",
  allowFrom: ["ou_owner"],
  accessMode: "workspace"
};

const CUSTOM: ImChannelConfig = {
  id: "custom-ops",
  kind: "custom",
  enabled: true,
  label: "内网桥",
  appId: "",
  host: "127.0.0.1",
  port: 8788,
  allowFrom: ["alice"],
  accessMode: "workspace"
};

describe("shared/personal", () => {
  it("normalizePersonalSettings drops empty shells and strips invalid fields", () => {
    expect(normalizePersonalSettings(undefined)).toBeUndefined();
    expect(normalizePersonalSettings({ enabled: false })).toBeUndefined();
    expect(normalizePersonalSettings({ enabled: true, workerAccessMode: "bogus" })).toEqual({ enabled: true });
    expect(normalizePersonalSettings({
      enabled: true,
      name: "  贾维斯  ",
      tagline: " 我的专属总控 ",
      systemPrompt: " 先给结论再给清单 ",
      defaultModel: { provider: " openai ", id: " gpt-5 " },
      defaultThinkingLevel: "high",
      agentId: "  helper-1 ",
      primaryChannelId: " feishu ",
      workerAccessMode: "workspace",
      mainSessionPath: " D:/sessions/main.jsonl "
    })).toEqual({
      enabled: true,
      name: "贾维斯",
      tagline: "我的专属总控",
      systemPrompt: "先给结论再给清单",
      defaultModel: { provider: "openai", id: "gpt-5" },
      defaultThinkingLevel: "high",
      agentId: "helper-1",
      primaryChannelId: "feishu",
      workerAccessMode: "workspace",
      mainSessionPath: "D:/sessions/main.jsonl"
    });
    expect(normalizePersonalSettings({
      enabled: false,
      name: "  阿福 ",
      defaultModel: { provider: "openai", id: "" },
      defaultThinkingLevel: "invalid",
      routes: [
        { id: "r1", name: " PiDesktop ", aliases: ["插件", " 插件 ", "pi"], workspace: " D:/work/PiDesktop ", agentId: "coder", accessMode: "workspace", note: " 桌面端 " },
        { id: "bad", name: "", workspace: "D:/work/missing" },
        { id: "r2", name: "只读库", aliases: "docs, 文档", workspace: "D:/work/docs", agentId: PERSONAL_BUILTIN_AGENT_ID, accessMode: "bogus" }
      ],
      allowedAgentIds: ["coder", " coder ", PERSONAL_BUILTIN_AGENT_ID, "researcher"]
    })).toEqual({
      enabled: false,
      name: "阿福",
      routes: [
        { id: "r1", name: "PiDesktop", aliases: ["插件", "pi"], workspace: "D:/work/PiDesktop", agentId: "coder", accessMode: "workspace", note: "桌面端" },
        { id: "r2", name: "只读库", aliases: ["docs", "文档"], workspace: "D:/work/docs" }
      ],
      allowedAgentIds: ["coder", "researcher"]
    });
  });

  it("filterPersonalDispatchAgents applies allowedAgentIds whitelist and excludes archived/concierge", () => {
    const mk = (id: string, archived = false): AgentProfile => ({
      id,
      name: id,
      description: "",
      systemPrompt: "",
      divMode: "off",
      defaultThinkingLevel: "medium",
      archived,
      tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
    });
    const list = [mk(PERSONAL_BUILTIN_AGENT_ID), mk("coder"), mk("ops"), mk("old", true)];
    expect(filterPersonalDispatchAgents(list, { enabled: true }).map((a) => a.id)).toEqual(["coder", "ops"]);
    expect(filterPersonalDispatchAgents(list, { enabled: true, allowedAgentIds: ["ops"] }).map((a) => a.id)).toEqual(["ops"]);
  });

  it("findPersonalRouteByWorkspace matches case-insensitively across slash styles", () => {
    const routes = [
      { id: "r1", name: "PiDesktop", aliases: ["插件"], workspace: "D:\\work\\PiDesktop\\", accessMode: "full" as const }
    ];
    expect(findPersonalRouteByWorkspace(routes, "d:/work/pidesktop")?.accessMode).toBe("full");
    expect(findPersonalRouteByWorkspace(routes, "D:/work/other")).toBeUndefined();
  });

  it("resolvePersonalDisplayName and resolvePersonalTagline follow custom > bound agent > default", () => {
    const helper = {
      id: "helper-1",
      name: "开发专家",
      description: "专注工程",
      systemPrompt: "",
      divMode: "off",
      defaultThinkingLevel: "medium",
      tools: { read: true, bash: true, powershell: false, edit: true, write: true, grep: true, find: true, ls: true }
    } as AgentProfile;
    expect(resolvePersonalDisplayName([helper], undefined)).toBe(PERSONAL_DEFAULT_NAME);
    expect(resolvePersonalTagline([helper], undefined)).toBe(PERSONAL_DEFAULT_TAGLINE);
    expect(resolvePersonalDisplayName([helper], { enabled: true, agentId: "helper-1" })).toBe("开发专家");
    expect(resolvePersonalTagline([helper], { enabled: true, agentId: "helper-1" })).toBe("专注工程");
    expect(resolvePersonalDisplayName([helper], { enabled: true, agentId: "helper-1", name: "贾维斯" })).toBe("贾维斯");
    expect(resolvePersonalTagline([helper], { enabled: true, agentId: "helper-1", tagline: "私人总控" })).toBe("私人总控");
  });

  it("effectivePersonalWorkerAccessMode defaults to workspace", () => {
    expect(effectivePersonalWorkerAccessMode(undefined)).toBe(PERSONAL_DEFAULT_WORKER_ACCESS_MODE);
    expect(effectivePersonalWorkerAccessMode({ enabled: true })).toBe("workspace");
    expect(effectivePersonalWorkerAccessMode({ enabled: true, workerAccessMode: "full" })).toBe("full");
  });

  it("resolvePersonalPrimaryChannel converges only when Personal Mode is enabled", () => {
    const im: ImSettings = { enabled: true, channels: [CUSTOM, FEISHU] };
    expect(resolvePersonalPrimaryChannel(im, undefined)).toBeUndefined();
    expect(resolvePersonalPrimaryChannel(im, { enabled: false, primaryChannelId: "custom-ops" })).toBeUndefined();
    // Auto selection prefers enabled Feishu channel.
    expect(resolvePersonalPrimaryChannel(im, { enabled: true })?.id).toBe("feishu");
    // Explicit primaryChannelId overrides auto selection.
    expect(resolvePersonalPrimaryChannel(im, { enabled: true, primaryChannelId: "custom-ops" })?.id).toBe("custom-ops");
    // Missing explicit channel falls back to auto selection.
    expect(resolvePersonalPrimaryChannel(im, { enabled: true, primaryChannelId: "deleted" })?.id).toBe("feishu");
    // Falls back to enabled custom when Feishu is disabled.
    const disabledFeishu: ImSettings = { enabled: true, channels: [{ ...FEISHU, enabled: false }, CUSTOM] };
    expect(resolvePersonalPrimaryChannel(disabledFeishu, { enabled: true })?.id).toBe("custom-ops");
  });
});
