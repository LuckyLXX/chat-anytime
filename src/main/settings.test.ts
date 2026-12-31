import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CUSTOM_PROVIDER_ID, createDefaultAgent, ensureDefaultWorkspaceDir, forgetAgentWorkspace, isPositiveInt, mergeProviderModels, migrateSettings, normalizeAccessMode, normalizeAgent, normalizeAgentWorkspaces, normalizeAppearanceBlur, normalizeBrowser, normalizeCheckpoint, normalizeComputer, normalizeCustomThemes, normalizeDivBubbleMode, normalizeInterfaceTuning, normalizeIntranetStore, normalizeJev, normalizeProvider, normalizeSsh, normalizeThemeAssets, normalizeVision, normalizeWallpaperOpacity, recordAgentWorkspace, resolveDefaultWorkspace, resolveInitialWorkspace, resolveStartupWorkspace } from "./settings.js";
import { mergeBrowserSettings, withBrowserDownloadPrefs } from "./settings.js";

describe("workspace per-agent memory and default workspace (方案 B)", () => {
  it("normalizes agentWorkspaces: keeps non-empty string entries, drops garbage, defaults undefined", () => {
    expect(normalizeAgentWorkspaces({
      default: "D:\\Projects\\a",
      empty: "   ",
      heiyuhe: "D:\\Projects\\b",
      number: 42,
      nul: null
    })).toEqual({ default: "D:\\Projects\\a", heiyuhe: "D:\\Projects\\b" });
    expect(normalizeAgentWorkspaces({ a: "" })).toBeUndefined();
    expect(normalizeAgentWorkspaces(undefined)).toBeUndefined();
    expect(normalizeAgentWorkspaces("junk")).toBeUndefined();
    expect(normalizeAgentWorkspaces([])).toBeUndefined();
  });

  it("reads lastWorkspace and keeps legacy workspace for migration only", () => {
    expect(migrateSettings({ lastWorkspace: " D:/Projects/last " }).settings.lastWorkspace).toBe("D:/Projects/last");
    expect(migrateSettings({ lastWorkspace: "   " }).settings.lastWorkspace).toBeUndefined();
    expect(migrateSettings({ workspace: "D:/Projects/legacy" }).settings.workspace).toBe("D:/Projects/legacy");
  });

  it("migrates agentWorkspaces/defaultWorkspace and drops invalid values", () => {
    const result = migrateSettings({
      agentWorkspaces: { default: " D:\\Projects\\a ", bad: 42, empty: "" },
      defaultWorkspace: "  D:\\Projects\\default  "
    });
    expect(result.settings.agentWorkspaces).toEqual({ default: "D:\\Projects\\a" });
    expect(result.settings.defaultWorkspace).toBe("D:\\Projects\\default");
    // 缺省/空白：两字段均保持 undefined，不产生空对象/空串。
    expect(migrateSettings({}).settings.agentWorkspaces).toBeUndefined();
    expect(migrateSettings({}).settings.defaultWorkspace).toBeUndefined();
    expect(migrateSettings({ defaultWorkspace: "   " }).settings.defaultWorkspace).toBeUndefined();
  });

  it("resolves the default workspace: custom wins, otherwise the built-in directory", () => {
    expect(resolveDefaultWorkspace("C:\\agent", "D:\\Projects\\default")).toBe("D:\\Projects\\default");
    expect(resolveDefaultWorkspace("C:\\agent")).toBe(join("C:\\agent", "workspace-default"));
  });

  it("ensures the default workspace directory idempotently (mkdir recursive)", () => {
    const root = mkdtempSync(join(tmpdir(), "pidesktop-test-"));
    try {
      const custom = join(root, "custom");
      expect(ensureDefaultWorkspaceDir("C:\\agent", custom)).toBe(custom);
      expect(existsSync(custom)).toBe(true);
      // 幂等：重复调用不抛错、不覆盖已有内容。
      expect(() => ensureDefaultWorkspaceDir("C:\\agent", custom)).not.toThrow();
      const builtin = ensureDefaultWorkspaceDir(root);
      expect(builtin).toBe(join(root, "workspace-default"));
      expect(existsSync(builtin)).toBe(true);
      expect(() => ensureDefaultWorkspaceDir(root)).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves the startup workspace by existence: lastWorkspace → map → legacy → default", () => {
    const map = { default: "D:/Projects/a", heiyuhe: "D:/Projects/b" };
    const existing = new Set(["d:/projects/last", "d:/projects/a", "d:/projects/legacy", "d:/projects/default"]);
    const isDirectory = (path: string): boolean => existing.has(path.replaceAll("\\", "/").toLowerCase());
    // lastWorkspace 命中且存在：优先。
    expect(resolveStartupWorkspace({ lastWorkspace: "D:/Projects/last", agentWorkspaces: map, agentId: "default", legacyWorkspace: "D:/Projects/legacy", defaultWorkspace: "D:/Projects/default" }, isDirectory)).toBe(resolve("D:/Projects/last"));
    // lastWorkspace 失效时不能跳过仍有效的 agentWorkspaces[currentAgentId]。
    expect(resolveStartupWorkspace({ lastWorkspace: "D:/Projects/gone", agentWorkspaces: map, agentId: "default", legacyWorkspace: "D:/Projects/legacy", defaultWorkspace: "D:/Projects/default" }, isDirectory)).toBe(resolve("D:/Projects/a"));
    expect(resolveStartupWorkspace({ lastWorkspace: "D:/Projects/gone", agentId: "coder", legacyWorkspace: "D:/Projects/legacy", defaultWorkspace: "D:/Projects/default" }, isDirectory)).toBe(resolve("D:/Projects/legacy"));
    // 前三级全部失效：回落默认工作区（允许尚不存在，由调用方 mkdir）。
    expect(resolveStartupWorkspace({ lastWorkspace: "D:/Projects/gone", agentWorkspaces: map, agentId: "coder", legacyWorkspace: "D:/Projects/gone2", defaultWorkspace: "D:/Projects/default" }, isDirectory)).toBe(resolve("D:/Projects/default"));
    // 默认目录创建失败（undefined）→ landing 极端兜底。
    expect(resolveStartupWorkspace({ agentId: "coder" }, () => false)).toBeUndefined();
    // 兼容旧入口：默认用真实 fs 判断，但语义与新函数一致。
    expect(resolveInitialWorkspace(undefined, "coder", undefined, "D:/Projects/default")).toBe(resolve("D:/Projects/default"));
    // excludeWorkspaces：跳过被污染为 personal-home 的 lastWorkspace，继续走正常回退链。
    const withPersonal = new Set([...existing, "d:/agent/personal-home"]);
    const isDirWithPersonal = (path: string): boolean => withPersonal.has(path.replaceAll("\\", "/").toLowerCase());
    expect(resolveStartupWorkspace({
      lastWorkspace: "D:\\agent\\personal-home",
      agentWorkspaces: map,
      agentId: "default",
      defaultWorkspace: "D:/Projects/default",
      excludeWorkspaces: ["d:/agent/personal-home"]
    }, isDirWithPersonal)).toBe(resolve("D:/Projects/a"));
  });

  it("records a per-agent workspace: overwrite same agent, keep others, resolve to absolute", () => {
    const map = { default: "D:\\Projects\\a", heiyuhe: "D:\\Projects\\b" };
    const next = recordAgentWorkspace(map, "default", "D:\\Projects\\c");
    expect(next).toEqual({ default: "D:\\Projects\\c", heiyuhe: "D:\\Projects\\b" });
    // 原 map 不被就地修改（纯函数）。
    expect(map.default).toBe("D:\\Projects\\a");
    // 相对路径 resolve 规范化。
    expect(recordAgentWorkspace(undefined, "coder", "./x").coder).toBe(join(process.cwd(), "x"));
  });

  it("forgets a per-agent workspace: case-insensitive match only, others untouched", () => {
    const map = { default: "D:\\Projects\\a", heiyuhe: "D:\\Projects\\b" };
    // 大小写不敏感（Windows 风格路径）匹配才删。
    expect(forgetAgentWorkspace(map, "default", "d:\\projects\\A")).toEqual({ heiyuhe: "D:\\Projects\\b" });
    // 不匹配（其他路径/其他助手）不动。
    const unchanged = forgetAgentWorkspace(map, "heiyuhe", "D:\\Projects\\nope");
    expect(unchanged).toEqual(map);
    expect(forgetAgentWorkspace(map, "coder", "D:\\Projects\\a")).toEqual(map);
    // 空 map / 键缺失安全；删空回 undefined。
    expect(forgetAgentWorkspace(undefined, "default", "D:\\Projects\\a")).toBeUndefined();
    expect(forgetAgentWorkspace({ default: "D:\\Projects\\a" }, "default", "D:\\Projects\\a")).toBeUndefined();
    // 剩其他助手键时保留。
    expect(forgetAgentWorkspace({ default: "D:\\Projects\\a", heiyuhe: "D:\\Projects\\b" }, "default", "D:\\Projects\\a")).toEqual({ heiyuhe: "D:\\Projects\\b" });
  });
});

describe("desktop settings migration", () => {
  it("migrates the legacy custom provider without changing its stable id", () => {
    const result = migrateSettings({ customProvider: { name: "中转站", baseUrl: "https://example.com/v1", models: [{ id: "vision-model", name: "Vision" }] }, customProviderApiKey: "secret", thinkingLevel: "high" });
    expect(result.settings.version).toBe(2);
    expect(result.settings.providers[0]).toMatchObject({ id: CUSTOM_PROVIDER_ID, baseUrl: "https://example.com/v1" });
    expect(result.legacyApiKey).toBe("secret");
    expect(result.settings.agents).toHaveLength(1);
  });

  it("keeps interface tuning and drops invalid density/radius values", () => {
    const result = migrateSettings({ appearance: { theme: "dark", tune: { density: "compact", radius: "round", chatStyle: "editorial" } } });
    expect(result.settings.appearance.tune).toEqual({ density: "compact", radius: "round", chatStyle: "editorial" });
    expect(normalizeInterfaceTuning({ density: "huge", radius: "blob", chatStyle: "classic" })).toBeUndefined();
    expect(normalizeInterfaceTuning({ density: "relaxed", radius: "blob", chatStyle: "bubble" })).toEqual({ density: "relaxed", chatStyle: "bubble" });
    expect(normalizeInterfaceTuning(undefined)).toBeUndefined();
    expect(migrateSettings({ appearance: { theme: "system" } }).settings.appearance.tune).toBeUndefined();
  });

  it("keeps the three-state blur preference and drops unknown values", () => {
    // 毛玻璃档位（2026-11-11）：migrateSettings 是唯一读入口，漏读 = 下一次任何设置写入把它抹掉。
    expect(migrateSettings({ appearance: { theme: "dark", blur: "off" } }).settings.appearance.blur).toBe("off");
    expect(migrateSettings({ appearance: { theme: "dark", blur: "auto" } }).settings.appearance.blur).toBe("auto");
    expect(migrateSettings({ appearance: { theme: "dark", blur: "blurry" } }).settings.appearance.blur).toBeUndefined();
    // 缺省不写字段（磁盘上保持干净，语义仍是 auto）。
    expect("blur" in migrateSettings({ appearance: { theme: "system" } }).settings.appearance).toBe(false);
    expect(normalizeAppearanceBlur("on")).toBe("on");
  });

  it("keeps custom agent prompts empty and always provides the default assistant", () => {
    const result = migrateSettings({ agents: [{ id: "coder", name: "代码助手", systemPrompt: "" }] });
    expect(result.settings.agents.find((agent) => agent.id === "coder")?.systemPrompt).toBe("");
    expect(result.settings.agents.find((agent) => agent.id === "coder")?.divMode).toBe("off");
    expect(result.settings.agents.some((agent) => agent.id === "default")).toBe(true);
    expect(createDefaultAgent().id).toBe("default");
  });

  it("persists the Agent-level Div mode switch", () => {
    const result = migrateSettings({ agents: [{ id: "designer", name: "设计助手", divMode: true }] });
    expect(result.settings.agents.find((agent) => agent.id === "designer")).toMatchObject({ divMode: "always" });
    expect(createDefaultAgent().divMode).toBe("auto");
  });

  it("migrates the legacy boolean divMode and keeps valid tri-state values idempotently", () => {
    expect(normalizeDivBubbleMode(true)).toBe("always");
    expect(normalizeDivBubbleMode(false)).toBe("off");
    expect(normalizeDivBubbleMode(undefined)).toBe("off");
    expect(normalizeDivBubbleMode("auto")).toBe("auto");
    expect(normalizeDivBubbleMode("always")).toBe("always");
    expect(normalizeDivBubbleMode("sideways" as unknown as string)).toBe("off");
    // 已迁移的设置再次落盘-读回应原样保留（幂等）。
    const result = migrateSettings({ agents: [{ id: "designer", divMode: "auto" as unknown as boolean }] });
    expect(result.settings.agents.find((agent) => agent.id === "designer")?.divMode).toBe("auto");
  });

  it("preserves only valid Agent-level Skill overrides", () => {
    const agent = normalizeAgent({
      id: "coder",
      skillOverrides: { " skill:review ": false, "skill:notes": true, invalid: true, "skill:bad": "yes" as unknown as boolean }
    });

    expect(agent.skillOverrides).toEqual({ "skill:review": false, "skill:notes": true });
    expect(normalizeAgent({ id: "plain" }).skillOverrides).toBeUndefined();
  });

  it("preserves only valid Agent-level capability tool overrides", () => {
    // 合法键：browser / ssh / mcp:<server>；缺省无字段 = 全启用（存量角色零变化）。
    const agent = normalizeAgent({
      id: "coder",
      toolOverrides: { browser: false, "mcp:exa": false, ssh: true, invalid: false, "mcp": false, "mcp:": false, browser2: false, "ssh:old": "yes" as unknown as boolean }
    });

    expect(agent.toolOverrides).toEqual({ browser: false, "mcp:exa": false, ssh: true });
    // agent.save 不过 normalize 直接落盘——重启后靠这里读回，丢了就是静默丢配置。
    expect(migrateSettings({ agents: [{ id: "coder", toolOverrides: { browser: false, "mcp:exa": false } }] }).settings.agents.find((item) => item.id === "coder")?.toolOverrides).toEqual({ browser: false, "mcp:exa": false });
    expect(normalizeAgent({ id: "plain" }).toolOverrides).toBeUndefined();
    expect(normalizeAgent({ id: "empty", toolOverrides: {} }).toolOverrides).toBeUndefined();
  });

  it("drops the retired workflow tool override on read-back (the capability was removed on 2026-11-23)", () => {
    // 工作流编排已下线：存量 settings.json 里可能还有 toolOverrides.workflow。读回时按
    // 非法键丢弃，下一次无关写盘即把它从磁盘抹掉；其余键不受影响。
    expect(normalizeAgent({ id: "wf-on", toolOverrides: { workflow: true } }).toolOverrides).toBeUndefined();
    expect(migrateSettings({ agents: [{ id: "wf-on", toolOverrides: { workflow: true, browser: false } }] }).settings.agents.find((item) => item.id === "wf-on")?.toolOverrides).toEqual({ browser: false });
    // 原有 browser/ssh/mcp 的语义不变：false = 显式禁用，true 也保留（值保真）。
    expect(normalizeAgent({ id: "legacy", toolOverrides: { browser: false, ssh: true, "mcp:exa": false } }).toolOverrides).toEqual({ browser: false, ssh: true, "mcp:exa": false });
    // 非法值仍然丢弃（不因为白名单变化就放宽类型检查）。
    expect(normalizeAgent({ id: "junk", toolOverrides: { browser: "yes" as unknown as boolean } }).toolOverrides).toBeUndefined();
  });

  it("preserves provider and agent defaults while normalizing invalid current ids", () => {
    const result = migrateSettings({
      providers: [{ id: "proxy", name: "代理", baseUrl: "https://proxy.test/v1", models: [{ id: "vision-model" }] }],
      agents: [{ id: "coder", name: "代码助手", defaultModel: { provider: "proxy", id: "vision-model" }, defaultThinkingLevel: "high", tools: { bash: false } }],
      currentAgentId: "missing"
    });
    expect(result.settings.providers[0]).toMatchObject({ id: "proxy", models: [{ id: "vision-model", name: "vision-model" }] });
    expect(result.settings.currentAgentId).toBe("default");
    expect(result.settings.agents.find((agent) => agent.id === "coder")).toMatchObject({ defaultThinkingLevel: "high", tools: { bash: false, read: true } });
  });

  it("treats powershell as opt-in: absent keys default off, explicit true survives", () => {
    // 存量配置缺 powershell 键 → 默认关闭，其余工具缺省开启语义不变。
    expect(normalizeAgent({ id: "legacy", tools: { bash: false } }).tools).toMatchObject({ bash: false, read: true, powershell: false });
    // 显式开启则保留。
    expect(normalizeAgent({ id: "ps", tools: { powershell: true } }).tools).toMatchObject({ powershell: true, bash: true });
    // 默认 Agent 与新建路径同样默认关闭。
    expect(createDefaultAgent().tools).toMatchObject({ powershell: false, bash: true });
  });

  it("keeps legacy provider models enabled by default", () => {
    const result = migrateSettings({ providers: [{ id: "proxy", name: "代理", baseUrl: "https://proxy.test/v1", models: [{ id: "model-a" }, { id: "model-b", enabled: false }] }] });
    expect(result.settings.providers[0]?.models).toEqual([
      { id: "model-a", name: "model-a", imageInput: undefined, enabled: true },
      { id: "model-b", name: "model-b", imageInput: undefined, enabled: false }
    ]);
  });

  it("preserves built-in provider visibility entries through migration", () => {
    const result = migrateSettings({ providers: [
      { id: "openai", name: "OpenAI", baseUrl: "", models: [{ id: "gpt-4o", name: "GPT-4o", enabled: true }, { id: "gpt-4o-mini", name: "GPT-4o mini", enabled: false }], custom: false },
      { id: "proxy", name: "代理", baseUrl: "https://proxy.test/v1", models: [{ id: "model-a", enabled: false }] }
    ] });
    expect(result.settings.providers).toEqual([
      { id: "openai", name: "OpenAI", baseUrl: "", models: [{ id: "gpt-4o", name: "GPT-4o", imageInput: undefined, enabled: true }, { id: "gpt-4o-mini", name: "GPT-4o mini", imageInput: undefined, enabled: false }], custom: false },
      { id: "proxy", name: "代理", baseUrl: "https://proxy.test/v1", models: [{ id: "model-a", name: "model-a", imageInput: undefined, enabled: false }] }
    ]);
  });

  // —— 2026-12-09：内置服务启用开关（缺省关）——
  it("reads back the built-in service switch and defaults it to off", () => {
    // 显式 true 必须原样读回（漏读 = 下一次任意设置写入把它从磁盘抹掉）。
    const enabled = normalizeProvider({ id: "openai", name: "OpenAI", baseUrl: "", custom: false, enabled: true, models: [] });
    expect(enabled).toMatchObject({ custom: false, enabled: true });
    // 缺省 / false / 脏值 → 不落键（= 停用）。
    expect(normalizeProvider({ id: "openai", name: "OpenAI", baseUrl: "", custom: false, models: [] })).not.toHaveProperty("enabled");
    expect(normalizeProvider({ id: "openai", name: "OpenAI", baseUrl: "", custom: false, enabled: false, models: [] })).not.toHaveProperty("enabled");
    expect(normalizeProvider({ id: "openai", name: "OpenAI", baseUrl: "", custom: false, enabled: "yes" as unknown as boolean, models: [] })).not.toHaveProperty("enabled");
    // 自定义服务商不落这个键（它恒启用）。
    expect(normalizeProvider({ id: "proxy", name: "代理", baseUrl: "https://p.test/v1", enabled: true, models: [] })).not.toHaveProperty("enabled");
    // migrateSettings 同样读回（磁盘上已有的老条目）。
    expect(migrateSettings({ providers: [{ id: "openai", name: "OpenAI", baseUrl: "", custom: false, enabled: true, models: [] }] }).settings.providers[0]).toMatchObject({ enabled: true });
  });

  // —— 2026-12-09 用户拍板：老用户升级后内置服务**一律默认关闭**，自己逐个勾 ——
  // 「已保存 API 密钥」「已勾选模型」都不构成自动启用的理由。这条钉死升级路径：
  // 以后谁为了「兼容老用户」加自动启用（例如按 keyConfigured 推断），这里立刻红。
  it("keeps keyed and fully-checked built-in services disabled after upgrade", () => {
    const legacy = {
      providers: [
        // 老用户最典型的存量形状：密钥已存、模型全勾，但没有 enabled 键（那时还没这功能）。
        { id: "openai", name: "OpenAI", baseUrl: "", custom: false, keyConfigured: true, models: [{ id: "gpt-4o", name: "GPT-4o", enabled: true }] },
        { id: "anthropic", name: "Anthropic", baseUrl: "", custom: false, keyConfigured: true, models: [{ id: "claude", name: "Claude", enabled: true }] }
      ]
    };
    const migrated = migrateSettings(legacy).settings.providers;
    // 升级不等于启用：没有任何一条被自动打开。
    expect(migrated.every((provider) => !("enabled" in provider))).toBe(true);
    // 勾选状态本身不被迁移破坏（用户重新启用服务后勾选还在）。
    expect(migrated[0]?.models[0]).toMatchObject({ id: "gpt-4o", enabled: true });
    // 落盘再读回仍然关闭：迁移 → 持久化 → 重新加载这一圈不产生「写时启用」。
    const roundTrip = migrateSettings({ providers: migrated }).settings.providers;
    expect(roundTrip.every((provider) => !("enabled" in provider))).toBe(true);
    // 显式启用过的那条必须原样保留，不能被迁移顺手清掉（否则用户勾了又白勾）。
    const kept = migrateSettings({ providers: [{ id: "openai", name: "OpenAI", baseUrl: "", custom: false, keyConfigured: true, enabled: true, models: [] }] }).settings.providers[0];
    expect(kept).toMatchObject({ enabled: true });
  });

  it("preserves local model choices when merging an upstream refresh", () => {
    const merged = mergeProviderModels(
      [{ id: "vision", name: "Vision", imageInput: false, enabled: false }],
      [{ id: "vision", name: "Vision upstream", imageInput: true }, { id: "new", name: "New" }]
    );
    expect(merged).toEqual([
      { id: "vision", name: "Vision upstream", imageInput: false, enabled: false },
      { id: "new", name: "New", imageInput: undefined, enabled: false }
    ]);
  });

  it("keeps manually added models through an upstream refresh", () => {
    const merged = mergeProviderModels(
      [
        { id: "kept", name: "手动模型", manual: true, enabled: true },
        { id: "gone", name: "旧拉取结果", enabled: true },
        { id: "shared", name: "Shared", manual: true, contextWindow: 200000, enabled: false }
      ],
      [{ id: "shared", name: "Shared upstream" }, { id: "fresh", name: "Fresh" }]
    );
    expect(merged).toHaveLength(3);
    // 上游命中的手动条目：名称跟上游，标记与本地限额修正保留。
    expect(merged[0]).toMatchObject({ id: "shared", name: "Shared upstream", manual: true, contextWindow: 200000 });
    // 上游没有的手动条目整条保留（拉取是合并手动条目，不是整体替换）。
    expect(merged[2]).toMatchObject({ id: "kept", name: "手动模型", manual: true });
    // 非手动的本地多余条目（上游已下架）仍被丢弃。
    expect(merged.some((model) => model.id === "gone")).toBe(false);
  });

  it("keeps a declared thinking level map through an upstream refresh and normalization", () => {
    // 用户声明不能被「拉取最新模型」冲掉（同限额/图片标记的既有口径）。
    const merged = mergeProviderModels(
      [{ id: "qwen3.8-27b", name: "qwen3.8-27b", thinkingLevelMap: { high: "xhigh", xhigh: "xhigh" }, enabled: true }],
      [{ id: "qwen3.8-27b", name: "qwen3.8-27b upstream" }]
    );
    expect(merged[0]).toMatchObject({ thinkingLevelMap: { high: "xhigh", xhigh: "xhigh" } });
    // 规范化只保留合法档位键与合法取值（非法值 = 该档位回到未声明）。
    const normalized = normalizeProvider({
      id: "p", name: "P", baseUrl: "",
      models: [
        { id: "a", name: "a", thinkingLevelMap: { high: "xhigh", off: null, xhigh: "  xhigh  ", bogus: "x", minimal: 3 } as never },
        { id: "b", name: "b", thinkingLevelMap: { bogus: "x" } as never }
      ]
    });
    expect(normalized.models[0]?.thinkingLevelMap).toEqual({ high: "xhigh", off: null, xhigh: "xhigh" });
    expect(normalized.models[1]).not.toHaveProperty("thinkingLevelMap");
  });

  it("normalizes the manual marker so only true survives", () => {
    const normalized = normalizeProvider({
      id: "p", name: "P", baseUrl: "",
      models: [{ id: "a", name: "a", manual: true }, { id: "b", name: "b", manual: "yes" as never }]
    });
    expect(normalized.models[0]?.manual).toBe(true);
    expect(normalized.models[1]).not.toHaveProperty("manual");
  });

  it("keeps user-corrected token limits through an upstream refresh and normalization", () => {
    // 手动修正的限额不能被「拉取最新模型」冲掉。
    const merged = mergeProviderModels(
      [{ id: "glm-4.6", name: "GLM", contextWindow: 200000, maxTokens: 32000, imageInput: true, enabled: true }],
      [{ id: "glm-4.6", name: "GLM upstream", imageInput: false }]
    );
    expect(merged[0]).toMatchObject({ contextWindow: 200000, maxTokens: 32000 });
    // 非法/缺省值在规范化时被丢弃，不会流入运行时。
    const normalized = normalizeProvider({
      id: "p",
      name: "P",
      baseUrl: "",
      models: [
        { id: "a", name: "a", contextWindow: -5, maxTokens: Number.NaN },
        { id: "b", name: "b", contextWindow: 65536, maxTokens: 8192 }
      ]
    });
    expect(normalized.models[0]).not.toHaveProperty("contextWindow");
    expect(normalized.models[0]).not.toHaveProperty("maxTokens");
    expect(normalized.models[1]).toMatchObject({ contextWindow: 65536, maxTokens: 8192 });
  });

  it("keeps api-mode overrides through normalization and upstream refresh", () => {
    // 审查 P0-2：协议扩展字段必须随持久化链路存活，否则重启/拉取后覆盖静默回退。
    const normalized = normalizeProvider({
      id: "p",
      name: "P",
      baseUrl: "https://api.example.com/v1",
      api: "openai-responses",
      models: [{ id: "m1", name: "M1", api: "openai-completions" }]
    });
    expect(normalized.api).toBe("openai-responses");
    expect(normalized.models[0]?.api).toBe("openai-completions");
    // 非法值丢弃（白名单两档）。
    expect(normalizeProvider({ id: "p", name: "P", baseUrl: "", api: "anthropic-messages" as never, models: [{ id: "m", name: "M", api: "bogus" as never }] }).api).toBeUndefined();
    expect(normalizeProvider({ id: "p", name: "P", baseUrl: "", models: [{ id: "m", name: "M", api: "bogus" as never }] }).models[0]).not.toHaveProperty("api");
    // 拉取合并保留既有 api 覆盖。
    const merged = mergeProviderModels(
      [{ id: "m1", name: "M1", api: "openai-responses", enabled: true }],
      [{ id: "m1", name: "M1 upstream" }]
    );
    expect(merged[0]).toMatchObject({ api: "openai-responses" });
    // 迁移（重启读盘路径）同样保留。
    const migrated = migrateSettings({ providers: [{ id: "p", name: "P", baseUrl: "https://api.example.com/v1", api: "openai-responses", models: [{ id: "m1", name: "M1", api: "openai-completions" }] }] });
    expect(migrated.settings.providers[0]?.api).toBe("openai-responses");
    expect(migrated.settings.providers[0]?.models[0]?.api).toBe("openai-completions");
  });

  it("migrates the live theme controls and custom CSS", () => {
    const result = migrateSettings({ appearance: { theme: "dark", themePreset: "default", customCss: ".message { outline: 1px solid red; }", showThinking: false } });
    expect(result.settings.appearance).toEqual({
      theme: "dark",
      themePreset: "default",
      customCss: ".message { outline: 1px solid red; }",
      customThemes: [],
      motion: true,
      showThinking: false,
      showGalleryWall: true
    });
  });

  it("falls back to safe appearance defaults for unknown theme values", () => {
    const result = migrateSettings({ appearance: { theme: "neon", themePreset: "unknown", customCss: 42 } });
    expect(result.settings.appearance).toEqual({ theme: "system", themePreset: "default", customCss: "", customThemes: [], motion: true, showThinking: true, showGalleryWall: true });
  });

  it("migrates retired built-in preset ids back to default", () => {
    for (const legacy of ["ocean", "rose", "blue-dream"]) {
      expect(migrateSettings({ appearance: { themePreset: legacy } }).settings.appearance.themePreset).toBe("default");
    }
  });

  it("空态作品墙开关：缺省展示，显式 false 重启后仍然是 false", () => {
    // migrateSettings 是**唯一**读入口：这里漏一行，字段就是「磁盘上有、内存里没有」，
    // 下一次任何设置写入会被整个内存副本覆盖掉（不报错、不记日志）。
    expect(migrateSettings({}).settings.appearance.showGalleryWall).toBe(true);
    expect(migrateSettings({ appearance: { showGalleryWall: false } }).settings.appearance.showGalleryWall).toBe(false);
    expect(migrateSettings({ appearance: { showGalleryWall: true } }).settings.appearance.showGalleryWall).toBe(true);
    // 脏值（手改过配置文件）一律按「展示」处理，不让开关意外关掉作品墙。
    expect(migrateSettings({ appearance: { showGalleryWall: "false" } }).settings.appearance.showGalleryWall).toBe(true);
  });

  it("migrates legacy themeOverrides wallpaper opacity and clamps values", () => {
    expect(normalizeWallpaperOpacity({ light: { accent: "#abcdef", wallpaperOpacity: 1.4 }, dark: { wallpaperOpacity: "-0.2" } })).toEqual({ light: 1, dark: 0 });
    expect(normalizeWallpaperOpacity({ light: { wallpaperOpacity: "not-a-number" } })).toBeUndefined();
    expect(migrateSettings({ appearance: { themeOverrides: { dark: { wallpaperOpacity: 0.42 } } } }).settings.appearance.wallpaperOpacity).toEqual({ dark: 0.42 });
    expect(migrateSettings({ appearance: { wallpaperOpacity: { light: 0.24, dark: 0.32 } } }).settings.appearance.wallpaperOpacity).toEqual({ light: 0.24, dark: 0.32 });
  });

  it("defaults unknown access modes to asking and preserves supported modes", () => {
    expect(migrateSettings({}).settings.accessMode).toBe("ask");
    expect(normalizeAccessMode("read-only")).toBe("read-only");
    expect(normalizeAccessMode("workspace")).toBe("workspace");
    expect(normalizeAccessMode("full")).toBe("full");
    expect(normalizeAccessMode("unsafe")).toBe("ask");
  });

  it("normalizes saved custom CSS themes and ignores empty entries", () => {
    expect(normalizeCustomThemes([
      { id: "midnight", name: "  午夜  ", css: " :root { --accent: red; } ", assets: { "./wallpaper.png": "data:image/png;base64,abc" } },
      { id: "midnight", name: "重复", css: ".message { color: blue; }" },
      { id: "empty", name: "空", css: "   " },
      { name: "无 ID", css: ".message { color: green; }" },
      { id: "bad", css: 42 }
    ])).toEqual([
      { id: "midnight", name: "午夜", css: " :root { --accent: red; } ", assets: { "wallpaper.png": "data:image/png;base64,abc" } },
      { id: "midnight-2", name: "重复", css: ".message { color: blue; }" },
      { id: "custom-4", name: "无 ID", css: ".message { color: green; }" }
    ]);
  });

  it("keeps imported image and font data separate from the editable CSS", () => {
    const result = migrateSettings({ appearance: { customCss: ":root { --chat-bg-image: url(wallpaper.png); }", customCssAssets: { "wallpaper.png": "data:image/png;base64,abc", "brand.woff2": "data:font/woff2;base64,def" } } });
    expect(result.settings.appearance.customCss).toContain("url(wallpaper.png)");
    expect(result.settings.appearance.customCss).not.toContain("base64");
    expect(result.settings.appearance.customCssAssets).toEqual({ "wallpaper.png": "data:image/png;base64,abc", "brand.woff2": "data:font/woff2;base64,def" });
    expect(normalizeThemeAssets({ "../wallpaper.png": "data:image/png;base64,abc", bad: "https://example.com/image.png" })).toEqual({ "../wallpaper.png": "data:image/png;base64,abc" });
  });

  it("normalizes the vision fallback config and drops empty ones", () => {
    expect(migrateSettings({ vision: { enabled: true, provider: " proxy ", model: " glm-4v-flash ", prompt: "  " } }).settings.vision).toEqual({ enabled: true, provider: "proxy", model: "glm-4v-flash" });
    expect(migrateSettings({}).settings.vision).toBeUndefined();
    expect(normalizeVision({ enabled: false, provider: "", model: "" })).toBeUndefined();
    expect(normalizeVision({ enabled: false, provider: "proxy", model: "glm-4v-flash", prompt: "详细描述" })).toEqual({ enabled: false, provider: "proxy", model: "glm-4v-flash", prompt: "详细描述" });
    expect(normalizeVision("invalid")).toBeUndefined();
  });

  it("normalizes Jev settings with the switch defaulting to OFF", () => {
    // 与 browser/ssh/computer 刻意相反：未显式 enable 时整条都不该存在（增强选项，
    // 内网环境拿不到 TypeSafe，开着只会白付一份工具描述的前缀成本）。
    expect(normalizeJev({ enabled: false })).toBeUndefined();
    expect(normalizeJev({})).toBeUndefined();
    expect(normalizeJev("invalid")).toBeUndefined();
    expect(normalizeJev(undefined)).toBeUndefined();
    // 开启：非法/缺失字段各自回落默认值，而不是把整条配置丢掉。
    expect(normalizeJev({ enabled: true })).toEqual({
      enabled: true,
      baseUrl: "https://api.typesafe.ai/v1",
      model: "jev-latest",
      textProvider: "",
      textModel: "",
      maxSteps: 30,
      autoPilot: true
    });
  });

  it("clamps Jev base url / model / maxSteps and keeps autoPilot opt-out", () => {
    const normalized = normalizeJev({
      enabled: true,
      baseUrl: "https://gateway.local/typesafe/v1/",
      model: "  jev-1.13.0 ",
      textProvider: " proxy ",
      textModel: " helper ",
      maxSteps: 999,
      autoPilot: false
    })!;
    expect(normalized.baseUrl).toBe("https://gateway.local/typesafe/v1");
    expect(normalized.model).toBe("jev-1.13.0");
    expect(normalized.textProvider).toBe("proxy");
    expect(normalized.textModel).toBe("helper");
    expect(normalized.maxSteps).toBe(100);
    expect(normalized.autoPilot).toBe(false);
    expect(normalizeJev({ enabled: true, maxSteps: 0 })!.maxSteps).toBe(1);
    expect(normalizeJev({ enabled: true, maxSteps: -5 })!.maxSteps).toBe(1);
    expect(normalizeJev({ enabled: true, maxSteps: Number.NaN })!.maxSteps).toBe(30);
    expect(normalizeJev({ enabled: true, maxSteps: 12.6 })!.maxSteps).toBe(13);
  });

  it("keeps Jev settings across a settings round-trip", () => {
    // 与 computer / pinnedSessionPaths 同款回归网：migrateSettings 漏读一个字段，
    // 下一次任何设置写入（persistSettings 整体重写文件）就会把它从磁盘抹掉。
    const jev = { enabled: true, baseUrl: "https://api.typesafe.ai/v1", model: "jev-latest", textProvider: "p", textModel: "m", maxSteps: 20, autoPilot: true };
    expect(migrateSettings({ jev }).settings.jev).toEqual(jev);
    expect(migrateSettings({}).settings.jev).toBeUndefined();
    // 关闭状态的残缺配置不落盘（避免每次保存都往 settings.json 里堆空对象）。
    expect(migrateSettings({ jev: { enabled: false } }).settings.jev).toBeUndefined();
  });

  it("normalizes the checkpoint toggle with default-enabled semantics", () => {
    expect(normalizeCheckpoint({ enabled: false })).toEqual({ enabled: false });
    expect(normalizeCheckpoint({})).toEqual({ enabled: true });
    expect(normalizeCheckpoint("invalid")).toBeUndefined();
    // 缺省视为启用（enabled !== false），落盘读回不漂移。
    expect(migrateSettings({ checkpoint: { enabled: false } }).settings.checkpoint).toEqual({ enabled: false });
    expect(migrateSettings({ checkpoint: { enabled: true } }).settings.checkpoint).toEqual({ enabled: true });
    expect(migrateSettings({}).settings.checkpoint).toBeUndefined();
  });

  it("keeps the computer master switch across a settings round-trip", () => {
    expect(normalizeComputer({ enabled: false })).toEqual({ enabled: false });
    expect(normalizeComputer({})).toEqual({ enabled: true });
    expect(normalizeComputer("invalid")).toBeUndefined();
    // 回归网：migrateSettings 曾漏掉 computer 字段，写进 settings.json 的
    // {enabled:false} 重启即被丢弃，运行时总闸恒为 true（总闸形同虚设）。
    expect(migrateSettings({ computer: { enabled: false } }).settings.computer).toEqual({ enabled: false });
    expect(migrateSettings({ computer: { enabled: true } }).settings.computer).toEqual({ enabled: true });
    expect(migrateSettings({
      computer: { enabled: true, livePreview: false, codeMode: true, groundingVlm: true }
    }).settings.computer).toEqual({ enabled: true, livePreview: false, codeMode: true, groundingVlm: true });
    expect(migrateSettings({
      computer: { enabled: true, livePreview: true, codeMode: false, groundingVlm: false }
    }).settings.computer).toEqual({ enabled: true });
    expect(migrateSettings({}).settings.computer).toBeUndefined();
  });

  it("keeps pinned session paths across a settings round-trip", () => {
    // 回归网（与 computer 同款根因）：migrateSettings 曾经漏掉 pinnedSessionPaths，
    // 磁盘上的置顶记录读不回内存，而 persistSettings 会把整个内存副本写回文件 ——
    // 下一次任何设置写入（session.new / agent.select / workspace.open…）就把置顶
    // 从磁盘一并抹掉：置顶重启即丢且不可恢复。
    expect(migrateSettings({}).settings.pinnedSessionPaths).toBeUndefined();
    expect(migrateSettings({ pinnedSessionPaths: ["C:/pi/sessions/a.jsonl"] }).settings.pinnedSessionPaths).toEqual(["C:/pi/sessions/a.jsonl"]);
    // 同义重复（分隔符/盘符大小写）在读入口就归一，落盘不堆垃圾项。
    expect(migrateSettings({ pinnedSessionPaths: ["C:/pi/sessions/a.jsonl", "c:\\pi\\sessions\\A.jsonl"] }).settings.pinnedSessionPaths)
      .toEqual(["C:/pi/sessions/a.jsonl"]);
    expect(migrateSettings({ pinnedSessionPaths: "junk" }).settings.pinnedSessionPaths).toBeUndefined();
    expect(migrateSettings({ pinnedSessionPaths: ["", 7, null] }).settings.pinnedSessionPaths).toBeUndefined();
  });

  it("keeps archived session paths across a settings round-trip", () => {
    // 与 pinnedSessionPaths 完全同款回归网：归档状态只存在 settings 里，读入口
    // 漏一个字段 = 下一次任何设置写入把它从磁盘一并抹掉（归档的会话「自己回来」）。
    expect(migrateSettings({}).settings.archivedSessionPaths).toBeUndefined();
    expect(migrateSettings({ archivedSessionPaths: ["C:/pi/sessions/a.jsonl"] }).settings.archivedSessionPaths).toEqual(["C:/pi/sessions/a.jsonl"]);
    expect(migrateSettings({ archivedSessionPaths: ["C:/pi/sessions/a.jsonl", "c:\\pi\\sessions\\A.jsonl"] }).settings.archivedSessionPaths)
      .toEqual(["C:/pi/sessions/a.jsonl"]);
    expect(migrateSettings({ archivedSessionPaths: "junk" }).settings.archivedSessionPaths).toBeUndefined();
    expect(migrateSettings({ archivedSessionPaths: ["", 7, null] }).settings.archivedSessionPaths).toBeUndefined();
    // 两个集合互不干扰（归档不能顺手把置顶读丢，反之亦然）
    const both = migrateSettings({ pinnedSessionPaths: ["C:/pi/sessions/p.jsonl"], archivedSessionPaths: ["C:/pi/sessions/a.jsonl"] }).settings;
    expect(both.pinnedSessionPaths).toEqual(["C:/pi/sessions/p.jsonl"]);
    expect(both.archivedSessionPaths).toEqual(["C:/pi/sessions/a.jsonl"]);
  });
});

describe("browser settings: 人工下载偏好（默认目录 / 每次询问）", () => {
  it("reads the download preferences back (migrateSettings round-trip)", () => {
    const result = migrateSettings({ browser: { enabled: false, downloadDir: " D:\\我的下载 ", downloadAsk: false } });
    expect(result.settings.browser).toEqual({ enabled: false, downloadDir: "D:\\我的下载", downloadAsk: false });
    // 坏字段各自丢弃：目录坏不牵连开关，开关坏不牵连目录。
    expect(normalizeBrowser({ downloadDir: 7, downloadAsk: "yes" })).toEqual({ enabled: true });
    expect(normalizeBrowser({ downloadDir: "  ", downloadAsk: true })).toEqual({ enabled: true, downloadAsk: true });
    expect(normalizeBrowser({ downloadDir: "D:\\dl" })).toEqual({ enabled: true, downloadDir: "D:\\dl" });
  });

  it("mergeBrowserSettings keeps the stored download preferences when the settings page saves", () => {
    const stored = { enabled: true, downloadDir: "D:\\dl", downloadAsk: false };
    // 渲染端提交的 browser 对象不含下载偏好（它由主进程单点写入）。
    expect(mergeBrowserSettings({ enabled: true }, stored)).toEqual(stored);
    // 总闸取本次提交；下载偏好永远保留已存的那份。
    expect(mergeBrowserSettings({ enabled: false, downloadDir: "E:\\other", downloadAsk: true }, stored))
      .toEqual({ enabled: false, downloadDir: "D:\\dl", downloadAsk: false });
    expect(mergeBrowserSettings(undefined, stored)).toEqual(stored);
    expect(mergeBrowserSettings({ enabled: true }, undefined)).toEqual({ enabled: true });
    expect(mergeBrowserSettings(undefined, undefined)).toBeUndefined();
  });

  it("withBrowserDownloadPrefs patches single fields and preserves the switch", () => {
    expect(withBrowserDownloadPrefs({ enabled: false, downloadDir: "D:\\dl" }, { ask: false }))
      .toEqual({ enabled: false, downloadDir: "D:\\dl", downloadAsk: false });
    expect(withBrowserDownloadPrefs({ enabled: true, downloadAsk: false }, { dir: " E:\\new " }))
      .toEqual({ enabled: true, downloadDir: "E:\\new", downloadAsk: false });
    // 空目录 = 清除配置（回退系统下载目录）。
    expect(withBrowserDownloadPrefs({ enabled: true, downloadDir: "D:\\dl", downloadAsk: true }, { dir: "" }))
      .toEqual({ enabled: true, downloadAsk: true });
    expect(withBrowserDownloadPrefs(undefined, {})).toEqual({ enabled: true });
  });
});

describe("normalizeSsh（SSH 总闸 + 首连自动信任 + AI 输密码）", () => {
  // normalizeSsh 是这三个字段的**唯一读入口**（migrateSettings 消费）：漏读
  // autoTrustFingerprint / allowAiPassword 就是「保存后重启即丢」，而且下一次任意设置
  // 写入会把它从磁盘一并抹掉——所以两种取值都要钉死。
  it("keeps all fields and defaults to enabled + no auto-trust + no AI password", () => {
    expect(normalizeSsh({ enabled: false, autoTrustFingerprint: true })).toEqual({ enabled: false, autoTrustFingerprint: true, allowAiPassword: false });
    expect(normalizeSsh({})).toEqual({ enabled: true, autoTrustFingerprint: false, allowAiPassword: false });
    expect(normalizeSsh({ autoTrustFingerprint: true })).toEqual({ enabled: true, autoTrustFingerprint: true, allowAiPassword: false });
    // 独立字段：指纹自动信任不影响「允许 AI 输密码」的缺省关闭（反之亦然）。
    expect(normalizeSsh({ allowAiPassword: true })).toEqual({ enabled: true, autoTrustFingerprint: false, allowAiPassword: true });
    // 非布尔真值不当成 true（设置页只可能写布尔，但磁盘可能被人手改坏）。
    expect(normalizeSsh({ autoTrustFingerprint: "yes", allowAiPassword: 1 })).toEqual({ enabled: true, autoTrustFingerprint: false, allowAiPassword: false });
    expect(normalizeSsh(undefined)).toBeUndefined();
    expect(normalizeSsh("junk")).toBeUndefined();
  });

  it("reads the flags back through migrateSettings", () => {
    expect(migrateSettings({ ssh: { autoTrustFingerprint: true } }).settings.ssh).toEqual({ enabled: true, autoTrustFingerprint: true, allowAiPassword: false });
    expect(migrateSettings({ ssh: { allowAiPassword: true } }).settings.ssh).toEqual({ enabled: true, autoTrustFingerprint: false, allowAiPassword: true });
    expect(migrateSettings({}).settings.ssh).toBeUndefined();
  });
});


describe("内网 Skill 商店配置（settings.intranetStore）", () => {
  it("normalizeIntranetStore 只接受 http/https 绝对地址，去尾斜杠、截断名称", () => {
    expect(normalizeIntranetStore({ baseUrl: " http://skills.corp.local:8080/// " })).toEqual({ baseUrl: "http://skills.corp.local:8080" });
    expect(normalizeIntranetStore({ baseUrl: "https://corp.local/store", name: "平台组技能库" })).toEqual({ baseUrl: "https://corp.local/store", name: "平台组技能库" });
    expect(normalizeIntranetStore({ baseUrl: "http://corp.local", name: "x".repeat(200) })?.name).toHaveLength(60);
  });

  it("非法/空值一律丢弃（坏字段不拖垮整条记录）", () => {
    expect(normalizeIntranetStore(undefined)).toBeUndefined();
    expect(normalizeIntranetStore({})).toBeUndefined();
    expect(normalizeIntranetStore({ baseUrl: "" })).toBeUndefined();
    expect(normalizeIntranetStore({ baseUrl: "skills.corp.local:8080" })).toBeUndefined();
    expect(normalizeIntranetStore({ baseUrl: "ftp://corp.local" })).toBeUndefined();
    expect(normalizeIntranetStore({ baseUrl: "http://" })).toBeUndefined();
  });

  it("migrateSettings 必须读回 intranetStore（漏读会被下一次设置写入抹掉）", () => {
    const migrated = migrateSettings({ intranetStore: { baseUrl: "http://corp.local/store/" } });
    expect(migrated.settings.intranetStore).toEqual({ baseUrl: "http://corp.local/store" });
    expect(migrateSettings({}).settings.intranetStore).toBeUndefined();
  });
});

describe("角色头像（AgentProfile.avatar）", () => {
  it("migrateSettings 保留合法 data URL 头像并剔除非法值", () => {
    const valid = "data:image/png;base64,iVBORw0KGgo=";
    const migrated = migrateSettings({
      agents: [
        { id: "default", name: "黑鱼河", avatar: valid },
        { id: "bad", name: "测试", avatar: "javascript:alert(1)" }
      ]
    });
    expect(migrated.settings.agents.find((agent) => agent.id === "default")?.avatar).toBe(valid);
    expect(migrated.settings.agents.find((agent) => agent.id === "bad")?.avatar).toBeUndefined();
  });
});

describe("上下文自动压缩配置（settings.compaction）", () => {
  it("默认态收敛为 undefined，避免污染 settings.json", () => {
    expect(migrateSettings({}).settings.compaction).toBeUndefined();
    expect(migrateSettings({ compaction: { enabled: true, mode: "auto" } }).settings.compaction).toBeUndefined();
  });

  it("保留并钳制 percent / tokens / keepRecentTokens 与关闭态", () => {
    expect(
      migrateSettings({ compaction: { enabled: true, mode: "percent", thresholdPercent: 75, keepRecentTokens: 24000 } }).settings.compaction
    ).toEqual({ enabled: true, mode: "percent", thresholdPercent: 75, keepRecentTokens: 24000 });

    // 超界百分比钳制到 40..95
    expect(
      migrateSettings({ compaction: { enabled: true, mode: "percent", thresholdPercent: 120 } }).settings.compaction
    ).toEqual({ enabled: true, mode: "percent", thresholdPercent: 95 });
    expect(
      migrateSettings({ compaction: { enabled: true, mode: "percent", thresholdPercent: 10 } }).settings.compaction
    ).toEqual({ enabled: true, mode: "percent", thresholdPercent: 40 });

    // 固定预留与关闭态保留已选参数
    expect(
      migrateSettings({ compaction: { enabled: false, mode: "tokens", reserveTokens: 32000 } }).settings.compaction
    ).toEqual({ enabled: false, mode: "tokens", reserveTokens: 32000 });

    // 坏字段各自回落，不抛错
    expect(
      migrateSettings({ compaction: { enabled: true, mode: "tokens", reserveTokens: -5, keepRecentTokens: "bad" } }).settings.compaction
    ).toEqual({ enabled: true, mode: "tokens", reserveTokens: 16384 });
  });
});

describe("长期记忆与无感自动整理配置（settings.memory）", () => {
  it("保留 historySearchEnabled 与 autoOrganize 子配置并钳制冷却小时数", () => {
    const migrated = migrateSettings({
      memory: {
        enabled: true,
        historySearchEnabled: false,
        autoOrganize: {
          enabled: true,
          llmEnabled: true,
          model: { provider: "openai", id: "gpt-4o-mini" },
          cooldownHours: 999
        }
      }
    });
    expect(migrated.settings.memory).toEqual({
      enabled: true,
      historySearchEnabled: false,
      autoOrganize: {
        enabled: true,
        llmEnabled: true,
        model: { provider: "openai", id: "gpt-4o-mini" },
        cooldownHours: 168
      }
    });

    const disabled = migrateSettings({
      memory: {
        enabled: true,
        autoOrganize: { enabled: false, model: { provider: "", id: "bad" }, cooldownHours: 0 }
      }
    });
    expect(disabled.settings.memory).toEqual({
      enabled: true,
      autoOrganize: { enabled: false, cooldownHours: 1 }
    });
  });
});
